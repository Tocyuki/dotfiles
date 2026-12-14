import assert from "node:assert/strict";
import test from "node:test";
import { checkChild, excerpt, reviewEnabled, toolEvidence } from "../ansible/files/pi/workspace/semantic-review.mjs";
import { verifyExecution, MissedTool } from "../ansible/files/pi/workspace/execution-check.mjs";
import { registerTasks } from "../ansible/files/pi/workspace/tasks.mjs";

const child = { name: "Access", model: "demo", state: "done", output: "管理者だけが使えます。" };
const turn = { request: "利用条件は？", operational: true, results: [{ name: "task", content: [JSON.stringify([child])] }] };
const supported = async () => ({ answers: { execution: { choice: "valid" }, evidence: { choice: "supported" } } });

test("a semantic contradiction vetoes a false approval, even with Jev unavailable", async () => {
  let log;
  const review = async ({ evidence, answer }) => {
    assert.equal(evidence[0].result, child.output);
    assert.equal(answer, "全員利用可能です。");
    return "conflict";
  };
  for (const judge of [supported, undefined, async () => { throw Error("unavailable"); }]) {
    const result = await verifyExecution(turn, "全員利用可能です。", judge, undefined, row => { log = row; }, review);
    assert.ok(result.includes(child.output));
    assert.ok(!result.includes("全員"));
    if (judge) assert.equal(log.localConflict, "semantic_mismatch");
  }
  const direct = { ...turn, results: [{ name: "read", content: [child.output] }] };
  await assert.rejects(verifyExecution(direct, "全員利用可能です。", supported, undefined, undefined, review), MissedTool);
});

test("insufficient evidence and reviewer outages do not fabricate contradictions", async () => {
  for (const status of ["unclear", "unavailable", "supported"]) {
    const result = await checkChild(child, turn.request, [], async () => status);
    assert.equal(result.output, child.output);
    assert.equal(result.verification, status);
    assert.equal(await verifyExecution(turn, child.output, supported, undefined, undefined, async () => status), undefined);
  }
  assert.equal(reviewEnabled({getGlobalSettings: () => ({ task: { semanticReview: false } }), getProjectSettings: () => ({})}), false);
});

test("only bounded text evidence reaches the local verifier", () => {
  const source = "first\nAPI_KEY=private-sentinel\n" + "x".repeat(5000) + "\nlast";
  const evidence = toolEvidence("read", [{type:"text", text:source}, {type:"image", data:"private-sentinel"}], true);
  assert.ok(evidence.failed);
  assert.doesNotMatch(JSON.stringify(evidence), /sentinel/);
  assert.match(evidence.result, /^first[\s\S]*truncated[\s\S]*last$/);
  assert.doesNotMatch(excerpt("-----BEGIN PRIVATE KEY-----\nsecret-content\n-----END PRIVATE KEY-----", 80), /secret-content/);
});

test("native parent messages replace mismatched summaries and reset between requests", async () => {
  const handlers = {};
  const pi = { on: (n, f) => { handlers[n] = f; }, registerTool() {} };
  const type = new Proxy({}, { get: () => () => ({}) });
  registerTasks(pi, type, () => {}, {getGlobalSettings: () => ({ models: {noJudge: true} }), getProjectSettings: () => ({})});
  const emit = message => handlers.message_end({message}, {});
  const prompt = {role:"user", content:"各担当の ID は？"};
  await emit(prompt);
  await emit({role:"toolResult",toolName:"task",content:[{type:"text", text:JSON.stringify([{...child,output:"ID 12345"}])}]});
  const message = {role:"assistant",provider:"llama-local",stopReason:"stop",content:[{type:"text", text:"ID 99999"}]};
  const result = await emit(message);
  assert.match(result.message.content[0].text, /12345/);
  await emit(prompt);
  assert.equal(await emit(message), undefined);
});

test("local checks on ordinary read answers do not widen external disclosure", async () => {
  let called = false;
  const judge = async () => { called = true; return supported(); };
  const read = { request: "誰が利用可能？", operational: false, results: [{ name: "read", content: ["管理者限定"] }] };
  await assert.rejects(verifyExecution(read, "全員", judge, undefined, undefined, async () => "conflict"), MissedTool);
  assert.equal(called, false);
});
