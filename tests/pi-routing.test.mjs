import { qwenId } from "../ansible/files/pi/workspace/qwen.mjs";
import { rank } from "../ansible/files/pi/workspace/benchmarks.mjs";

import assert from "node:assert/strict";
import test from "node:test";
import { candidates, createRouter } from "../ansible/files/pi/workspace/routing.mjs";

const routes = new Map([
  "codex-gpt-6-luna", "claude-sonnet-5-5", "gemini-4-neon-low", "devin-swe-2-1-low",
  "codex-gpt-6.2-sol", "claude-opus-5-5", "gemini-4-neon-medium", "devin-swe-2-1-medium",
  "codex-gpt-6.3-astra", "claude-fable-5-2", "gemini-4-neon-xhigh", "devin-swe-2-1-xhigh",
].map(id => [id, {}]));
const pick = (text, effort) => candidates(routes, [
  { role: "user", content: "review" }, { role: "user", content: [{ type: "text", text }] },
  { role: "toolResult", content: "review" },
], effort);

test("adaptive selection uses the latest request and reasoning level", () => {
  assert.equal(pick("バージョン一覧")[0].id, "gemini-4-neon-low");
  assert.equal(pick("軽い調査", "low")[0].id, "gemini-4-neon-low");
  assert.equal(pick("機能を実装", "medium")[0].id, "gemini-4-neon-medium");
  assert.equal(pick("計画を作成", "high")[0].id, "codex-gpt-6.3-astra");
  assert.deepEqual(pick("セキュリティレビュー", "low").map(r => r.id),
    ["claude-fable-5-2", "codex-gpt-6.3-astra", "gemini-4-neon-xhigh", "devin-swe-2-1-xhigh"]);
});

test("fallback stays in tier, skips unavailable routes and expires cooldown", async () => {
  let time = 0;
  const run = createRouter(() => time);
  const calls = [];
  const attempt = async route => {
    calls.push(route.id);
    if (calls.length === 1) throw Error("429 rate limit");
    return route.id;
  };
  const invoke = () => run(pick("review"), attempt, () => false);
  assert.equal(await invoke(), "codex-gpt-6.3-astra");
  assert.equal(await invoke(), "codex-gpt-6.3-astra");
  time += 300001;
  assert.equal(await invoke(), "claude-fable-5-2");
});

test("do not switch after partial output, permission failure or abort", async () => {
  for (const [started, error, abort] of [[true, "429"], [false, "access denied"], [false, "503", true]]) {
    let calls = 0;
    const controller = new AbortController();
    await assert.rejects(createRouter()(pick("review"), async () => {
      calls++;
      if (abort) controller.abort();
      throw Error(error);
    }, () => started, controller.signal), new RegExp(error));
    assert.equal(calls, 1);
  }
});

test("CI and merge follow-ups prefer the previous model only within the advanced tier", () => {
  const follow = model => candidates(routes, [
    { role: "assistant", model, stopReason: "stop" },
    { role: "user", content: "CIが通ったらマージしてください。" },
  ], "low")[0].id;
  assert.equal(follow("codex-gpt-6-luna"), "codex-gpt-6.3-astra");
  assert.equal(follow("claude-fable-5-2"), "claude-fable-5-2");
});

test("Claude tiers prefer Sonnet, Opus and Fable and stay in family on older catalogs", () => {
  for (const [effort, preferred, older] of [
    ["low", "claude-sonnet-5-5", "claude-sonnet-5"],
    ["medium", "claude-opus-5-5", "claude-opus-5"],
    ["high", "claude-fable-5-2", "claude-fable-5-1"],
  ]) {
    assert.equal(pick("計画を作成", effort).find(r => r.id.startsWith("claude-")).id, preferred);
    const catalog = new Map([[older, {}], ["claude-haiku-5-5", {}]]);
    assert.deepEqual(candidates(catalog, [], effort).map(r => r.id), [older]);
  }
});

test("measured local Qwen is only eligible for self-contained light transformations", () => {
  const catalog = new Map([...routes, [qwenId,{}]]);
  const scores = { [qwenId]:{transform:4,ms:1800}, "claude-sonnet-5-5":{transform:4,ms:6000} };
  const request = "次の文章を要約してください：本日は晴天です。";
  const pick = (content, effort="low", data=scores) =>
    candidates(catalog,[{role:"user",content}],effort,data).map(r => r.id);
  assert.equal(pick(request)[0],qwenId);
  assert.equal(pick(request,"high").includes(qwenId),false);
  for (const input of ["ファイルを要約：docs/pi.md","レビューして要約：変更点","検索して翻訳：FAQ",
    [{type:"text",text:request},{type:"image"}]]) assert.ok(!pick(input).includes(qwenId));
  assert.ok(!pick(request,"low",{}).includes(qwenId));
  scores[qwenId].ms = 8000;
  assert.equal(pick(request)[0],"claude-sonnet-5-5");
  scores[qwenId].transform = 3;
  assert.ok(!pick(request).includes(qwenId));
});

test("benchmark preference depends on the task, not an unrelated model release", () => {
  const options = ["claude-fable-5-1","codex-gpt-6.3-astra","claude-fable-5-2"].map(id => ({id}));
  assert.equal(rank(options,"advanced","code review")[0].id,"claude-fable-5-2");
  assert.equal(rank(options,"advanced","CI deploy")[0].id,"codex-gpt-6.3-astra");
});
