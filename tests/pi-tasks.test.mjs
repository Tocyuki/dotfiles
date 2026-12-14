import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runChild } from "../ansible/files/pi/workspace/tasks.mjs";

test("Pi RPC children wait for settlement, accept steering and propagate cancellation", { timeout: 6000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-rpc-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const binary = join(cwd, "rpc");
  writeFileSync(binary, `#!/usr/bin/env node
const send = value => console.log(JSON.stringify(value));
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const e = JSON.parse(line);
  if (process.env.PI_TASK_CHILD !== "1" || !process.argv.includes("--no-session")) process.exit(2);
  if (e.type === "prompt") {
    send({type:"agent_end"});
    send({type:"tool_execution_start", toolName:"read"});
  }
  if (e.type === "steer") {
    send({type:"message_end",message:{role:"assistant",content:[{type:"text",text:e.message}],stopReason:"stop"}});
    send({type:"agent_settled"});
  }
  if (e.type === "abort") send({type:"agent_settled",aborted:true});
});`, { mode: 0o700 });
  const abort = new AbortController();
  const board = { start: ({ id, control }) => (_, tool) => {
    if (tool === "read") {
      if (id === "cancel") abort.abort();
      else control("send", "ok");
    }
  } };
  const results = await Promise.all(["steer","cancel"].map(name => runChild({
    name, model: "local-cli/adaptive", cwd, task: "fixture", tools: ["read"], board, flags: [],
    signal: name === "cancel" ? abort.signal : undefined,
  }, binary)));
  assert.equal(results[0].output, "ok");
  assert.deepEqual(results.map(r => r.state), ["done","stopped"]);
});

test("a child contradicted by RPC evidence is withheld before returning to the parent", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-check-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const binary = join(cwd, "rpc");
  writeFileSync(binary, `#!/usr/bin/env node
const send = value => console.log(JSON.stringify(value));
process.stdin.once("data", () => {
  send({type:"tool_execution_end",toolName:"read",result:{content:[{type:"text",text:"Admins only"}]}});
  send({type:"message_end",message:{role:"assistant",content:[{type:"text",text:"Everyone allowed"}],stopReason:"stop"}});
  send({type:"agent_settled"});
});`, { mode: 0o700 });
  const row = await runChild({
    name:"Alpha",model:"local-cli/demo",task:"access",cwd,tools:["read"],flags:[],
    reviewer: async ({evidence,answer}) => {
      assert.equal(evidence[0].result,"Admins only");
      assert.equal(answer,"Everyone allowed");
      return "conflict";
    },
  }, binary);
  assert.equal(row.state, "error");
  assert.equal(row.verification, "conflict");
  assert.doesNotMatch(JSON.stringify(row), /Everyone allowed|Admins only/);
});
