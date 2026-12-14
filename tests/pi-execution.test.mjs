import assert from "node:assert/strict";
import test from "node:test";
import { openBridge, toolRequest } from "../ansible/files/pi/workspace/native-tools.mjs";
import { executionContext, MissedTool, verifyExecution } from "../ansible/files/pi/workspace/execution-check.mjs";
import { createRouter } from "../ansible/files/pi/workspace/routing.mjs";

test("Jev can match a successful Pi bash call to its assignment without receiving additional commands", async () => {
  const turn = executionContext([{ role: "user", content: "run cat Alpha.txt" },
    { role: "assistant", content: [{ name: "bash", id: "1", arguments: { command: "cat Alpha.txt" } }] },
    { role: "toolResult", name: "bash", toolCallId: "1", content: ["123"] }]);
  assert.equal(turn.results[0].ranRequestedCommand, true);
});

test("MCP accepts a single declared call and rejects invalid requests", async t => {
  const tools = [{ name: "bash", parameters: { type: "object", required: ["command"] } }];
  const calls = [];
  const bridge = await openBridge(tools, call => calls.push(call));
  t.after(() => bridge.close());
  const rpc = (method, params, headers) => fetch(bridge.url, {
    method: "POST", headers, body: JSON.stringify({ id: 1, method, params }),
  });
  assert.equal((await rpc("tools/list", {}, { origin: "https://example.org" })).status, 403);
  assert.equal((await (await rpc("initialize", { protocolVersion: "test" })).json()).result.protocolVersion, "test");
  assert.equal((await (await rpc("tools/list")).json()).result.tools[0].name, "pi_bash");
  assert.throws(() => toolRequest(tools, "pi_unknown", {}));
  assert.equal((await rpc("tools/call", { name: "pi_bash" })).status, 400);
  const params = { name: "pi_bash", arguments: { command: "pwd" } };
  assert.equal((await rpc("tools/call", params)).status, 200);
  assert.equal((await rpc("tools/call", params)).status, 409);
  assert.deepEqual(calls, [{ name: "bash", arguments: params.arguments }]);
});

const user = { role: "user", content: ["CIが通ったらマージしてください。\nAPI_KEY=example"] };
const call = { name: "bash", arguments: { command: "gh pr merge 1" } };
const result = { role: "toolResult", name: "bash", content: ["ok"] };
test("Pi prevents repeating identical actions", () => {
  for (const name of ["task", "bash", "workspace_write"]) {
    const request = { name, arguments: {} };
    const turn = executionContext([user, { role: "assistant", content: [request] }, { ...result, name }]);
    assert.equal(turn.duplicate(request), true);
  }
});
test("only current-turn results count, including for duplicate prevention", async () => {
  const turn = executionContext([result, user]);
  assert.equal(turn.operational, true);
  await assert.rejects(verifyExecution(turn, "I can’t access the Pi workspace."), MissedTool);
  await assert.rejects(verifyExecution(turn, "マージしました。"), MissedTool);
  await verifyExecution(turn, "Which PR?");
  const done = executionContext([user, { role: "assistant", content: [call] }, result]);
  assert.ok(done.duplicate(call));
  assert.ok(!done.duplicate({ name: "bash", arguments: { command: "gh pr view" } }));
  await verifyExecution(done, "マージしました。");
});

test("Jev can flag missed actions before output but cannot trigger a replay", async () => {
  const judge = async ({ state }) => {
    assert.doesNotMatch(state.request, /API_KEY/);
    return { answers: { execution: { choice: "missed" } } };
  };
  for (const history of [[user], [user, result]]) {
    const turn = executionContext(history);
    const attempts = [];
    const run = createRouter()(["a", "b"], async id => {
      attempts.push(id);
      if (id === "a") await verifyExecution(turn, "Will do", judge);
      return id;
    }, () => turn.results.length > 0);
    if (turn.results.length) {
      await assert.rejects(run, MissedTool);
      assert.deepEqual(attempts, ["a"]);
    } else assert.equal(await run, "b");
  }
});

test("disputed summaries retain completed RPC answers without repeating work", async () => {
  const items = ["a", "b", "c"].map(name => ({ name, state: "done", model: "demo",
    completedTools: ["bash"], output: name.repeat(400) }));
  const batch = () => executionContext([user, { ...result, name: "task", content: [JSON.stringify(items)] }]);
  let summaries;
  const judge = async ({ state }) => {
    summaries = state.tools[0].summary;
    return { answers: { execution: { choice: "missed" } } };
  };
  const response = await verifyExecution(batch(), "unverified", judge);
  assert.deepEqual(summaries.map(r => r.name), ["a","b","c"]);
  assert.doesNotMatch(response, /unverified/);
  for (const item of items) assert.ok(response.includes(item.output));
  items[0].state = "error";
  await assert.rejects(verifyExecution(batch(), "unverified", judge), MissedTool);
});
