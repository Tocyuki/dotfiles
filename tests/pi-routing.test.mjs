import { qwenId, rank } from "../ansible/files/pi/workspace/benchmarks.js";

import assert from "node:assert/strict";
import test from "node:test";
import { createFailover, adaptiveChoices, candidates, availableRoutes } from "../ansible/files/pi/workspace/routing.js";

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

test("Jev selects a model across tiers once per request, without receiving tool results", async t => {
  const saved = { ...process.env };
  process.env.TYPESAFE_API_KEY = "test-key-only";
  delete process.env.PI_OFFLINE;
  t.after(() => { process.env = saved; });
  const messages = [{role:"user", content:"old-private"}, {role:"user", content:"調査して\nAPI_KEY=private-value"}];
  const choose = signal => adaptiveChoices(routes, messages, "medium", {}, signal);
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json({
    answers:{model:{type:"choice",choice:"advanced_devin"}},
  }));
  const choices = await choose();
  assert.equal(choices[0].id, "devin-swe-2-1-xhigh");
  assert.equal(choices.length, 4);
  const body = JSON.parse(mock.mock.calls[0].arguments[1].body);
  assert.deepEqual(body.state, {assignment:"調査して",effort:"medium"});
  assert.deepEqual(Object.keys(body.questions), ["model"]);
  messages.push({role:"assistant",model:choices[0].id}, {role:"toolResult",content:"private"});
  assert.deepEqual(await choose(), [choices[0]]);
  assert.equal(mock.mock.callCount(), 1);
  messages.push({role:"user",content:"一般的な質問"});
  const fallback = candidates(routes, messages, "medium", {});
  assert.equal((await choose())[0].id, choices[0].id);
  mock.mock.mockImplementation(async () => Response.json({answers:{model:{type:"choice",choice:"other"}}}));
  assert.deepEqual(await choose(), fallback);
  mock.mock.mockImplementation(async () => { throw Error("offline"); });
  assert.deepEqual(await choose(), fallback);
  await assert.rejects(choose(AbortSignal.abort()), {name:"AbortError"});
  process.env.PI_OFFLINE = "1";
  assert.deepEqual(await choose(), fallback);
  delete process.env.PI_OFFLINE;
  delete process.env.TYPESAFE_API_KEY;
  assert.deepEqual(await choose(), fallback);
  assert.equal(mock.mock.callCount(), 4);
});

test("adaptive maps benchmark keys to available physical providers only", () => {
  const models = [
    ["openai-codex", "gpt-6.3-astra"], ["google-ai-ultra", "gemini-4-neon"],
    ["google", "gemini-4-neon"], ["llama-local", "Qwen3.8-Flash-Next-UD-IQ4_XS"],
    ["local-cli", "claude-sonnet-5-5"], ["local-cli", "devin-swe-2-1-medium"],
  ].map(([provider, id]) => ({ provider, id }));
  const catalog = availableRoutes(models);
  assert.equal(catalog.get("codex-gpt-6.3-astra").model, models[0]);
  assert.deepEqual(catalog.get("gemini-4-neon-xhigh"), { model: models[1], effort:"xhigh" });
  assert.equal(availableRoutes([models[2]]).get("gemini-4-neon-low").model, models[2]);
  assert.equal(catalog.get(qwenId).model, models[3]);
  for (const m of models.slice(4)) assert.equal(catalog.get(m.id).model, m);
  assert.equal(availableRoutes([
    { provider:"local-cli", id:"codex-gpt-6.3-astra" },
    { provider:"local-cli", id:"gemini-4-neon-low" },
    { provider:"local-cli", id:qwenId },
    { provider:"local-cli", id:"adaptive", api:"pi-virtual" },
  ]).size, 0);
});

const choices = ["claude", "codex", "gemini"].map(provider => ({model:{provider,id:"test"}}));
const failure = errorMessage => ({type:"error",reason:"error",error:{content:[],errorMessage}});
const done = {type:"done"};

test("adaptive skips limited models for five minutes and stops after the last candidate", async () => {
  let time = 0;
  const run = createFailover(() => time);
  const calls = [], emitted = [];
  const attempt = choice => {
    calls.push(choice);
    return [{type:"start"}, choice === choices[0] ? failure("You've hit your usage limit") :
      choice === choices[1] ? failure("RESOURCE_EXHAUSTED") : done];
  };
  await run(choices, attempt, e => emitted.push(e));
  assert.deepEqual(calls, choices);
  assert.deepEqual(emitted, [{type:"start"}, done]);
  await run(choices, attempt, () => {});
  assert.deepEqual(calls.slice(3), [choices[2]]);
  time = 300000;
  await run(choices.slice(0,2), attempt, e => emitted.push(e));
  assert.deepEqual(calls.slice(4), choices.slice(0,2));
  assert.deepEqual(emitted.at(-1), failure("RESOURCE_EXHAUSTED"));
  await assert.rejects(run(choices.slice(0,2), attempt, () => {}), /cooling down/);
});

test("adaptive never replays partial output, tool calls, cancellation or unrelated errors", async () => {
  for (const events of [
    [{type:"text_delta"}, failure("429")], [{type:"toolcall_start"}, failure("quota exceeded")],
    [failure("401 unauthorized")], [failure("503 unavailable")],
    [{...failure("429"),reason:"aborted"}],
  ]) {
    const emitted = [], calls = [];
    await createFailover()(choices, choice => { calls.push(choice); return events; }, e => emitted.push(e));
    assert.deepEqual(calls, [choices[0]]);
    assert.deepEqual(emitted, events);
  }
  await assert.rejects(createFailover()(choices, () => assert.fail(), () => {}, AbortSignal.abort()), {name:"AbortError"});
});

test("high-risk work never reaches a lower tier, including on judge failure", async t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.TYPESAFE_API_KEY = "test-key-only";
  delete process.env.PI_OFFLINE;
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json({
    answers:{model:{type:"choice",choice:"light_gemini"}},
  }));
  const prompts = ["本番の古い顧客データを削除して。", "delete old records", "認証を変更して",
    "変更をデプロイ", "PRをマージ", "CIを調べて", "x".repeat(1900) + "セキュリティ監査" + "z".repeat(1900)];
  for (const content of prompts) {
    const result = await adaptiveChoices(routes, [{role:"user",content}], "low", {});
    const body = JSON.parse(mock.mock.calls.at(-1).arguments[1].body);
    assert.deepEqual(Object.keys(body.questions.model.criteria).sort(),
      ["advanced_claude","advanced_codex","advanced_devin","advanced_gemini"]);
    assert.deepEqual(result.map(r => r.id).sort(), pick("review").map(r => r.id).sort());
  }
  const messages = [{role:"user",content:"本番データを削除して"}];
  mock.mock.mockImplementation(async () => { throw Error("offline"); });
  assert.equal((await adaptiveChoices(routes, messages, "medium", {}))[0].id, "claude-fable-5-2");
  process.env.PI_OFFLINE = "1";
  await assert.rejects(adaptiveChoices(new Map([["claude-sonnet-5-5",{}]]), messages, "low", {}), /advanced/);
});

test("Jev receives sanitized ends, task scores and only derived recent context", async t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.TYPESAFE_API_KEY = "test-key-only";
  delete process.env.PI_OFFLINE;
  const mock = t.mock.method(globalThis, "fetch", async () => Response.json({
    answers:{model:{type:"choice",choice:"advanced_claude"}},
  }));
  const messages = [
    {role:"user",content:"機能を実装 private-old"},
    {role:"assistant",model:"devin-swe-2-1-medium",stopReason:"stop",content:"private-answer"},
    {role:"user",content:"調査 private-new"}, {role:"toolResult",content:"private-tool"},
    {role:"assistant",model:"gemini-4-neon-medium",stopReason:"stop"},
    {role:"user",content:"開始\nAPI_KEY=private-key\n" + "A".repeat(2000) + "\nレビューしてください\nTOKEN=private-token"},
  ];
  await adaptiveChoices(routes, messages, "medium", {"claude-fable-5-2":{coding:4,ms:1300}});
  const raw = mock.mock.calls[0].arguments[1].body;
  assert.doesNotMatch(raw, /private-/);
  const {state, questions} = JSON.parse(raw);
  assert.ok(state.assignment.length <= 1600);
  assert.match(state.assignment, /^開始.*レビューしてください$/s);
  assert.deepEqual(state.recent.map(r => r.category), ["research","coding"]);
  assert.match(questions.model.criteria.advanced_claude, /frontier=48.8.*coding=4\/4.*1300ms/);
  assert.doesNotMatch(questions.model.criteria.advanced_devin, /frontier=|latency=/);
});

test("short follow-ups keep the actual model and tier, including native Gemini", async t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  process.env.TYPESAFE_API_KEY = "test-key-only";
  delete process.env.PI_OFFLINE;
  const mock = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected"); });
  const native = availableRoutes([
    {provider:"google-ai-ultra",id:"gemini-4-neon"},
    {provider:"openai-codex",id:"gpt-6.3-astra"},
    {provider:"local-cli",id:"claude-fable-5-2"},
  ]);
  for (const content of ["そのまま続けてください。", "修正して", "続き", "continue"]) {
    const messages = [
      {role:"user",content:"設計を考えて"},
      {role:"assistant",provider:"google-ai-ultra",model:"gemini-4-neon",stopReason:"stop",thinkingLevel:"medium",adaptiveChoice:"gemini-4-neon-xhigh"},
      {role:"user",content},
    ];
    const result = await adaptiveChoices(native, messages, "medium", {});
    assert.equal(result[0].effort, "xhigh");
    assert.equal(result.length, 3);
  }
  assert.equal(mock.mock.callCount(), 0);
  const result = await adaptiveChoices(routes, [
    {role:"user",content:"簡単な説明"}, {role:"assistant",model:"claude-sonnet-5-5",stopReason:"stop"},
    {role:"user",content:"そのまま本番にデプロイして"},
  ], "medium", {});
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(result[0].id,"codex-gpt-6.3-astra");
});
