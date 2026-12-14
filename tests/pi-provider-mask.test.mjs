import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import test from "node:test";
import assert from "node:assert/strict";
import { maskProviderPayload, registerProviderMask } from "../ansible/files/pi/workspace/redact.mjs";

const privateText = "Cookie: sid=private-sentinel";
const args = { headers: { "X-Api-Key": "private-sentinel" }, command: "pwd" };
const safe = value => assert.ok(!JSON.stringify(value).includes("private-sentinel"));

test("native provider bodies hide prompts, tool results and nested calls while preserving wire formats", () => {
  const schema = { type: "object", properties: { token: { type: "string" } } };
  const signed = { type: "thinking", thinking: "signed", signature: "opaque" };
  const binary = new Uint8Array([1, 2]);
  const payload = {
    model: "example", max_tokens: 500, system: [{ text: privateText }], instructions: privateText,
    tools: [{ name:"demo", input_schema:schema }],
    messages: [
      { role:"user", content: privateText },
      { role:"assistant", content: [signed, { type:"tool_use", input:args }] },
      { role:"assistant", tool_calls:[{function:{name:"demo", arguments:JSON.stringify(args)}}] },
      { role:"tool", tool_call_id:"id", content: privateText },
      { role:"user", content:[{toolResult:{content:[{json:args}]}},{image:{source:{bytes:binary}}}] },
    ],
    input: [{type:"function_call_output", output:privateText}, {type:"function_call", arguments:JSON.stringify(args)}],
    contents: [{parts:[{text:privateText},{functionCall:{args}},{functionResponse:{response:args}}]}],
    config: {systemInstruction:privateText, maxOutputTokens:1000},
  };
  const masked = maskProviderPayload(payload);
  safe(masked);
  assert.equal(masked.max_tokens, 500);
  assert.equal(masked.config.maxOutputTokens, 1000);
  assert.deepEqual(masked.tools[0].input_schema, schema);
  assert.deepEqual(masked.messages[1].content[0], signed);
  assert.equal(masked.messages[4].content[1].image.source.bytes,binary);
  assert.equal(JSON.parse(masked.messages[2].tool_calls[0].function.arguments).command, "pwd");
  assert.equal(JSON.parse(masked.input[1].arguments).headers["X-Api-Key"], "[redacted]");
  assert.equal(payload.messages[0].content, privateText);
  assert.equal(args.headers["X-Api-Key"], "private-sentinel");
});

test("the hook filters native requests even offline and does not change the CLI bridge", () => {
  let hook;
  registerProviderMask({ on(name, handler) { assert.equal(name,"before_provider_request"); hook = handler; } });
  const invoke = (payload, provider) => hook({payload},{model:{provider}});
  assert.equal(invoke({ history:[] }, "local-cli"), undefined);
  safe(invoke({messages:[{content:privateText}]}, "llama-local"));
  const bad = {get text(){throw Error("bad payload");}};
  assert.deepEqual(invoke(bad, "anthropic"), {});
});

test("Pi sends masked native requests to a loopback endpoint with transport auth intact", {timeout:40000}, async t => {
  const cwd = await mkdtemp(join(tmpdir(),"pi-wire-"));
  t.after(() => rm(cwd,{ recursive:true, force:true }));
  const requests = [];
  const server = createServer(async (req,res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({body,headers:req.headers});
    if (req.url.endsWith("/chat/completions")) {
      const first = requests.length === 1;
      const delta = first ? { role: "assistant", tool_calls: [{ index:0, id:"call_test", type:"function",
        function:{name:"read",arguments:JSON.stringify({path:"sample.txt"})} }] }
        : { role:"assistant",content:"fixture complete" };
      res.writeHead(200, {"content-type":"text/event-stream"});
      const chunk = {id:"test", object:"chat.completion.chunk", model:"demo",
        choices:[{index:0, delta, finish_reason:first ? "tool_calls" : "stop"}]};
      res.end("data: "+JSON.stringify(chunk)+"\n\ndata: [DONE]\n\n");
      return;
    }
    // Stop at the HTTP boundary. No upstream provider is contacted.
    res.writeHead(400, {"content-type":"application/json"});
    res.end(JSON.stringify({ error: { message:"fixture stop",type:"invalid_request_error" } }));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(() => server.close());
  const baseUrl = "http://127.0.0.1:" + server.address().port + "/v1";
  const apis = ["openai-completions","openai-responses","anthropic-messages","google-generative-ai"];
  const providers = Object.fromEntries(apis.map(api => ["mock-"+api, {
    api, baseUrl, apiKey:"transport-fixture",models:[{ id:"demo", name:"demo" }],
  }]));
  await writeFile(join(cwd,"models.json"),JSON.stringify({providers}));
  await writeFile(join(cwd,"settings.json"),JSON.stringify({retry:{enabled:false}}));
  await writeFile(join(cwd,"sample.txt"),"RESULT_KEEP\nSet-Cookie: sid=private-sentinel");
  for (const api of apis) {
    requests.length=0;
    const child = promisify(execFile)("pi",["--no-session","--no-extensions","-e",resolve("ansible/files/pi/workspace/index.js"),
      "--tools","read","--no-skills","--no-mcp","--no-context-files","--model","mock-"+api+"/demo",
      "--system-prompt","SYSTEM_KEEP\nAWS_SESSION_TOKEN=private-sentinel",
      "-p","USER_KEEP\n"+privateText+"\npostgres://user:private-sentinel@host.invalid/db"],
    {cwd,timeout:8000,env:{HOME:cwd,PATH:process.env.PATH,PI_CODING_AGENT_DIR:cwd,PI_OFFLINE:"1",PI_SCHEDULED:api === "openai-completions" ? "0" : "1"}});
    child.child.stdin.end();
    const status=await child.then(()=>0,e=>e.code);
    if (api === "openai-completions") {
      assert.equal(status,0);
      assert.equal(requests.length,2);
      safe(requests[1].body);
      assert.ok(requests[1].body.includes("RESULT_KEEP"));
      const tool = JSON.parse(requests[1].body).messages.find(m => m.role === "tool");
      assert.ok(JSON.stringify(tool).includes("[redacted]"));
    } else assert.equal(requests.length,1,api+" HTTP request missing, status "+status);
    const {body,headers} = requests[0];
    safe(body);
    assert.ok(body.includes("SYSTEM_KEEP") && body.includes("USER_KEEP"),api);
    assert.ok(body.includes("[redacted]"),api);
    assert.ok(Object.values(headers).some(v=>v.includes("transport-fixture")),api+" authentication");
  }
});
