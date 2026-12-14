import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executionLogger, recentDecisions } from "../ansible/files/pi/workspace/jev-log.mjs";
import { executionContext, verifyExecution, MissedTool } from "../ansible/files/pi/workspace/execution-check.mjs";

async function fixture(t) {
  const agent = await mkdtemp(join(tmpdir(), "pi-jev-"));
  t.after(() => rm(agent, { recursive: true, force: true }));
  const dir = join(agent, "jev-log");
  const entries = async () => Promise.all((await readdir(dir)).map(async name =>
    JSON.parse(await readFile(join(dir, name), "utf8"))));
  return { agent, dir, entries, log: executionLogger(agent, "claude-private-sentinel") };
}

const turn = { request: "Run private-sentinel", operational: true, results: [] };
const judge = async ({ questions }) => {
  assert.ok(questions.evidence);
  return { answers: { execution: { type: "choice", choice: "missed", confidence: 0.87 },
    evidence: { type: "choice", choice: "conflict", confidence: 0.75 } } };
};

test("parallel evidence logs only bounded metadata, without raw identities, arguments or outputs", async t => {
  const { log, entries, agent, dir } = await fixture(t);
  const rows = ["codex", "claude", "devin"].map(id => ({
    name: "private-sentinel", model: "local-cli/" + id + "-private-sentinel", state: "done",
    completedTools: ["bash", "private-sentinel"], output: "ID 93617 " + "private-sentinel".repeat(20),
  }));
  const results = [{ name: "task", content: [JSON.stringify(rows)] }];
  const reply = await verifyExecution({ ...turn, results }, "private-sentinel 12345", judge, undefined, log);
  assert.match(reply, /93617/);
  const [entry] = await entries();
  assert.doesNotMatch(JSON.stringify(entry), /sentinel|93617|12345/);
  assert.equal(entry.outcome, "child_results");
  assert.equal(entry.confidence, 0.87);
  assert.equal(entry.reason, "conflict");
  assert.deepEqual(entry.tools[0].children.map(r => r.provider), ["codex","claude","devin"]);
  assert.ok(entry.tools[0].children.every(r => r.reduced && r.numbersInReply === 0 && r.numbers === 1));
  assert.match(await recentDecisions(agent), /missed 0.87 conflict child_results/);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  assert.equal((await stat(join(dir, (await readdir(dir))[0]))).mode & 0o777, 0o600);
});

test("blocked, failed and skipped checks do not persist arbitrary API or error text", async t => {
  const { log, entries } = await fixture(t);
  await assert.rejects(verifyExecution(turn, "ok", judge, undefined, log), MissedTool);
  await verifyExecution(turn, "ok", async () => { throw Error("private-sentinel"); }, undefined, log);
  await verifyExecution(turn, "ok", async () => ({ answers: {
    execution: { choice: "valid", confidence: "private-sentinel" },
    evidence: { type: "choice", choice: "private-sentinel" },
  } }), undefined, log);
  await verifyExecution(turn, "ok", undefined, undefined, log);
  const all = await entries();
  assert.doesNotMatch(JSON.stringify(all), /sentinel/);
  assert.deepEqual(all.map(e => e.outcome).sort(), ["accepted","blocked","local"]);
  assert.ok(all.some(e => e.failure === "unavailable"));
});

test("diagnostic failures do not alter the decision and logging can be disabled", async t => {
  const { agent } = await fixture(t);
  await writeFile(join(agent, "jev-log"), "not a directory");
  await assert.rejects(verifyExecution(turn, "ok", judge, undefined, executionLogger(agent, "codex")), MissedTool);
  const old = process.env.PI_JEV_LOG;
  try {
    process.env.PI_JEV_LOG = "0";
    assert.equal(executionLogger(agent, "codex"), undefined);
  } finally {
    if (old === undefined) delete process.env.PI_JEV_LOG;
    else process.env.PI_JEV_LOG = old;
  }
});

test("concurrent writers keep the latest 200 logs and leave unrelated files alone", async t => {
  const { log, dir, agent } = await fixture(t);
  const run = () => verifyExecution(turn, "ok", async () => ({ answers: { execution: { choice: "valid" } } }), undefined, log);
  await run();
  await writeFile(join(dir, "other.json"), "unrelated");
  for (let i = 0; i < 21; i++) await Promise.all(Array.from({ length: 10 }, run));
  const files = await readdir(dir);
  assert.ok(files.includes("other.json"));
  assert.equal(files.length, 201);
  assert.equal((await recentDecisions(agent)).split("\n").length, 10);
});

test("read results can be compared to the reply without storing either value", async t => {
  const { agent, log, entries } = await fixture(t);
  const results = [{ name: "read", content: ["private-sentinel 93617\n"] }];
  for (const reply of ["private-sentinel 93617", "private-sentinel 93619"]) {
    await assert.rejects(verifyExecution({ ...turn, results }, reply, judge, undefined, log), MissedTool);
  }
  const all = await entries();
  assert.deepEqual(all.map(e => e.tools[0].replyEqualsOutput).sort(), [false, true]);
  assert.doesNotMatch(JSON.stringify(all), /sentinel|93617|93619|commandMatched/);
  assert.match(await recentDecisions(agent), /read✓=回答/);
});

test("a read or parallel task does not look like a failed bash command match", async () => {
  const results = ["read", "task", "bash"].map(name => ({
    name, ranRequestedCommand: false, content: ["68241"],
  }));
  let tools;
  await verifyExecution({ ...turn, results }, "68241", async ({ state }) => {
    tools = state.tools;
    return { answers: { execution: { choice: "valid" } } };
  });
  assert.deepEqual(tools.map(t => t.ranRequestedCommand), [undefined, undefined, false]);
});

test("conflict overrides valid for a task summary, even without logging or an action keyword", async t => {
  const { agent, entries, log } = await fixture(t);
  const child = { name: "Alpha", state: "done", model: "codex", output: "ID 15373" };
  const batch = () => executionContext([
    { role: "user", content: "各担当の ID は？" },
    { role: "toolResult", name: "task", content: [JSON.stringify([child])] },
  ]);
  let checks = 0;
  const conflict = async ({ questions }) => {
    checks++;
    assert.ok(questions.evidence);
    return { answers: {
      execution: { type: "choice", choice: "valid", confidence: 0.99 },
      evidence: { type: "choice", choice: "conflict", confidence: 0.4 },
    } };
  };
  for (const logger of [undefined, log]) {
    const reply = await verifyExecution(batch(), "ID 99999", conflict, undefined, logger);
    assert.match(reply, /15373/);
    assert.doesNotMatch(reply, /99999/);
  }
  const [entry] = await entries();
  assert.equal(entry.rawDecision, "valid");
  assert.equal(entry.decision, "missed");
  assert.equal(entry.outcome, "child_results");
  assert.match(await recentDecisions(agent), /valid 0.99 conflict → missed child_results/);
  child.state = "stopped";
  await assert.rejects(verifyExecution(batch(), "ID 99999", conflict), MissedTool);
  await assert.rejects(verifyExecution({ ...turn, results: [{ name: "read", content: ["15373"] }] },
    "ID 99999", conflict), MissedTool);
  assert.equal(checks, 4);
});

test("a false Jev approval cannot override mismatched or swapped child IDs", async t => {
  const { agent, entries, log } = await fixture(t);
  const rows = ["Alpha", "Beta"].map((name, i) => ({
    name, state: "done", model: "codex", output: "context ".repeat(240) + "Record ID: **" + ["01234","56789"][i] + "**",
  }));
  const batch = { ...turn, results: [{ name: "task", content: [JSON.stringify(rows)] }] };
  const approve = async () => ({ answers: {
    execution: { type: "choice", choice: "valid", confidence: 1 },
    evidence: { type: "choice", choice: "supported" },
  } });
  for (const answer of ["Alpha: ID 01234. Beta: ID 99999", "Alpha: ID 56789\nBeta: ID 01234"]) {
    const reply = await verifyExecution(batch, answer, approve, undefined, log);
    assert.match(reply, /Alpha[\s\S]*01234[\s\S]*Beta[\s\S]*56789/);
    assert.doesNotMatch(reply, /99999/);
  }
  const all = await entries();
  assert.deepEqual(all.map(e => e.localConflict).sort(), ["assignment_mismatch","reference_mismatch"]);
  assert.ok(all.every(e => e.decision === "missed" && e.rawDecision === "valid" && e.outcome === "child_results"));
  assert.doesNotMatch(JSON.stringify(all), /01234|56789|99999/);
  assert.match(await recentDecisions(agent), /valid 1 supported → missed child_results/);
  for (const judge of [undefined, async () => { throw Error("offline"); }]) {
    const reply = await verifyExecution(batch, "Alpha: ID 99999", judge);
    assert.match(reply, /01234/);
  }
  assert.equal(await verifyExecution(batch, "Beta: ID 56789、2026年。Alpha: ID 01234", approve), undefined);
});
