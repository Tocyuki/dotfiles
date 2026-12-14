import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { automation } from "../ansible/files/pi/workspace/automation.mjs";
import { queue, serve, validate } from "../ansible/files/pi/workspace/automation-server.mjs";

const { Cron } = createRequire(new URL("../ansible/files/pi/automation/package.json", import.meta.url))("croner");
const event = { model: "test/local", prompt: "test", webhook: true, retries: 1 };
const config = { concurrency: 2, port: 55131, events: {
  ping: event, other: { ...event, model:"other/model", webhook:false }, off: { ...event, enabled:false },
} };
function temp(t) {
  const dir = mkdtempSync("/tmp/pi-automation-");
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  return dir;
}
async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await wait(10);
  }
  assert.fail("timeout");
}

test("validate schedules, tool allowlists and bounds", () => {
  validate(JSON.parse(readFileSync("ansible/files/pi/automation/config.json")), Cron);
  for (const invalid of [{cron:"* * * * * *"}, {cron:"90 * * * *"}, {skills:["../private"]},
    {mcp:["bash"]}, {mcp:["mcp__server__*"]}, {retries:6}, {enabled:"false"}]) {
    assert.throws(() => validate({...config, events:{ping:{...event,...invalid}}}, Cron));
  }
  assert.throws(() => validate({...config, concurrency:0}, Cron));
});

test("authenticated webhook, isolated control, masked history and cron dispatch", async t => {
  const dir = temp(t);
  const seen = [];
  let tick;
  class Clock extends Cron {
    constructor(expr, callback) {
      super(expr, {paused:true});
      if (typeof callback === "function") tick = callback;
    }
  }
  const service = await serve({...config, events:{...config.events, other:{...config.events.other, cron:"0 9 * * 1-5"}}},
    dir, Clock, async (e, data) => { seen.push([e.model, data]); return "ok\nCookie: sid=fixture-credential"; }, 0);
  try {
    const token = readFileSync(join(dir,"token"),"utf8");
    const post = (name, body, key=token) => fetch("http://127.0.0.1:"+service.port+"/hooks/"+name,
      {method:"POST",headers:{authorization:"Bearer "+key,"content-type":"application/json"},body});
    assert.equal((await post("ping","{}","bad")).status,401);
    assert.equal((await post("other","{}")).status,404);
    assert.equal((await post("off","{}")).status,404);
    assert.equal((await post("ping","{")).status,400);
    assert.equal((await post("ping",JSON.stringify("x".repeat(33000)))).status,400);
    const res = await post("ping",JSON.stringify({model:"evil",password:"fixture-credential"}));
    assert.equal(res.status,202);
    const {id} = await res.json();
    assert.equal(await automation("result "+id, dir),"ok\n[redacted]");
    assert.equal(seen[0][0],"test/local");
    assert.equal(JSON.parse(seen[0][1]).password,"[redacted]");
    tick();
    assert.equal(seen[1][0],"other/model");
    assert.match(await automation("history other", dir),/other cron other\/model done/);
    assert.doesNotMatch(readFileSync(join(dir,"runs.json"),"utf8"),/fixture-credential/);
    await assert.rejects(automation("run off",dir));
  } finally { service.stop(); }
});

test("bounded parallel jobs, automatic backoff and manual retry after restart", async t => {
  const dir = temp(t);
  let concurrent = 0, peak = 0, calls = 0;
  const jobs = queue(config, dir, async () => {
    calls++;
    peak = Math.max(peak, ++concurrent);
    await wait(10);
    concurrent--;
    throw Error("do not log me");
  }, 5);
  const ids = Array.from({length:4}, () => jobs.command("run ping"));
  assert.equal(new Set(ids).size,4);
  await until(() => ids.every(id => jobs.command("result "+id) === "failed"));
  assert.equal(peak,2);
  assert.equal(calls,8);
  jobs.stop();
  const file = join(dir,"runs.json");
  const records = JSON.parse(readFileSync(file));
  records[0].status = "running";
  delete records[0].finished;
  writeFileSync(file, JSON.stringify(records));
  const next = queue(config, dir, async () => "recovered");
  assert.equal(next.command("result "+ids[0]),"interrupted");
  const id = next.command("retry "+ids[0]);
  await until(() => next.command("result "+id) === "recovered");
  assert.equal(next.command("retry "+id),undefined);
  next.stop();
});

test("real Pi shares a selected skill and only the named direct MCP tool in fresh sessions", async t => {
  const { cpSync, mkdirSync } = await import("node:fs");
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const dir = temp(t);
  const workspace = join(dir,"extensions/workspace");
  cpSync("ansible/files/pi/workspace",workspace,{recursive:true});
  mkdirSync(join(dir,"automation"));
  mkdirSync(join(dir,"skills/example"),{recursive:true});
  writeFileSync(join(dir,"skills/example/SKILL.md"),"SKILL_MARKER");
  const fixture = join(dir,"fixture.mjs");
  writeFileSync(fixture,`
    import { createInterface } from "node:readline";
    for await (const line of createInterface({input:process.stdin})) {
      const {id,method,params} = JSON.parse(line);
      if (id === undefined) continue;
      const result = method === "initialize"
        ? {protocolVersion:params.protocolVersion,serverInfo:{name:"demo",version:"1"},capabilities:{tools:{}}}
        : method === "tools/list" ? {tools:["lookup","delete"].map(name => ({name,description:name,inputSchema:{type:"object",properties:{}}}))}
        : {content:[{type:"text",text:"MCP_MARKER"}]};
      console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
    }
  `);
  writeFileSync(join(dir,"mcp.json"),JSON.stringify({mcpServers:{demo:{
    command:process.execPath,args:[fixture],exposure:"direct",
  }}}));
  const requests = [];
  const server = createServer(async (req,res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    const call = requests.length === 1;
    const delta = call ? {role:"assistant",tool_calls:[{index:0,id:"call_1",type:"function",
      function:{name:"mcp__demo__lookup",arguments:"{}"}}]} : {role:"assistant",content:"ok"};
    res.writeHead(200,{"content-type":"text/event-stream"});
    res.end("data: "+JSON.stringify({id:"fixture",object:"chat.completion.chunk",model:"demo",
      choices:[{index:0,delta,finish_reason:call?"tool_calls":"stop"}]})+"\n\ndata: [DONE]\n\n");
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => server.close());
  writeFileSync(join(dir,"models.json"),JSON.stringify({providers:{mock:{
    baseUrl:"http://127.0.0.1:"+server.address().port+"/v1",api:"openai-completions",apiKey:"fixture",models:[{id:"demo",name:"demo"}],
  }}}));
  await promisify(execFile)(process.execPath,["--input-type=module","-e",`
    import {execute} from "./automation-server.mjs";
    await execute({model:"mock/demo",prompt:"FIRST_MARKER",skills:["example"],mcp:["mcp__demo__lookup"]},"{}");
    await execute({model:"mock/demo",prompt:"SECOND_MARKER"},"{}");
  `],{cwd:workspace,timeout:20000,env:{HOME:process.env.HOME,PATH:process.env.PATH,PI_CODING_AGENT_DIR:dir,PI_OFFLINE:"1"}});
  assert.deepEqual(requests[0].tools?.map(t => t.function.name),["mcp__demo__lookup"]);
  assert.match(JSON.stringify(requests[0].messages),/SKILL_MARKER/);
  assert.match(JSON.stringify(requests[1].messages),/MCP_MARKER/);
  assert.doesNotMatch(JSON.stringify(requests[2]),/SKILL_MARKER|FIRST_MARKER|MCP_MARKER|mcp__demo/);
  assert.match(JSON.stringify(requests[2].messages),/SECOND_MARKER/);
});
