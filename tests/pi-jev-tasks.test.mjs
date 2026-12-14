import assert from "node:assert/strict";
import test from "node:test";
import { choicesFor, registerTaskRouting, routeTasks } from "../ansible/files/pi/workspace/jev-tasks.mjs";

const adaptive = "local-cli/adaptive";
const light = "local-cli/gemini-4-neon-low";
const advanced = "local-cli/claude-fable-5-2";
const ids = [adaptive, light, advanced];
const global = { modelRoles: { jevCandidates: ids }, task: { perCallModel: "on" } };
const catalog = choicesFor(ids, global, {});
const answer = choice => ({ answers: { model: { type: "choice", choice } } });

test("Jev routes each item independently, preserving task fields and exact operator pins", async () => {
  const input = { context: "shared\nAPI_KEY=private", tasks: [
    { name: "A", task: "review", model: light, isolated: true },
    { name: "B", steps: ["research"] },
    { name: "C", task: "must stay pinned", model: advanced },
  ] };
  const seen = [];
  const result = await routeTasks(input, "Use " + advanced + " for C", catalog, async ({ state }) => {
    seen.push(state.assignment);
    assert.equal(state.context, "shared");
    return answer(state.assignment === "review" ? "advanced_claude" : "light_gemini");
  });
  assert.deepEqual(seen, ["review", "research"]);
  assert.deepEqual(result.input.tasks.map(x => x.model), [advanced, light, advanced]);
  assert.equal(result.input.tasks[0].isolated, true);
  assert.equal(input.tasks[0].model, light);
  assert.deepEqual(result.decisions.map(x => x.source), ["Jev", "Jev"]);
});

test("only available and permitted models qualify, even on unexpected judge output", async () => {
  const restricted = choicesFor(ids, global, { task: { perCallModelAllow: [light] } });
  assert.equal(restricted.choices.size, 1);
  assert.equal(restricted.fallback, undefined);
  assert.equal(choicesFor([light], global, {}).choices.size, 1);
  assert.equal(choicesFor(ids, {}, global).choices.size, 0);
  const item = { task: "research" };
  assert.equal(await routeTasks(item, "", restricted, async () => answer("advanced_claude")), undefined);
  for (const judge of [undefined, async () => answer("bogus"), async () => { throw Error("offline"); }]) {
    const result = await routeTasks(item, "", catalog, judge);
    assert.equal(result.input.model, adaptive);
    assert.equal(result.decisions[0].source, "fallback");
  }
  const signal = AbortSignal.abort();
  await assert.rejects(routeTasks(item, "", catalog, undefined, signal), { name: "AbortError" });
});

test("task hook honors project opt-outs and ignores other providers", async () => {
  const events = {};
  const pi = { on: (name, handler) => { events[name] = handler; }, appendEntry() {} };
  const project = {};
  const settings = { getGlobalSettings: () => global, getProjectSettings: () => project,
    getModelRole: () => "typesafe/jev-latest" };
  registerTaskRouting(pi, settings, async () => answer("light_gemini"));
  const ctx = { model: { provider: "other" }, modelRegistry: {
    getAvailable: () => ids.map(id => ({ provider: "local-cli", id: id.split("/")[1] })),
  } };
  const run = () => events.tool_call({ toolName: "task", input: { task: "research" } }, ctx);
  assert.equal(await run(), undefined);
  ctx.model.provider = "local-cli";
  project.task = { perCallModel: "off" };
  assert.equal(await run(), undefined);
  project.task = {};
  project.models = { noJudge: true };
  assert.equal(await run(), undefined);
});

test("Jev receives per-task benchmark order and cannot send an operational job to Qwen", async () => {
  const qwen = "local-cli/qwen-3.8-flash-next-iq4-xs";
  const available = [...ids,qwen];
  const options = choicesFor(available,{modelRoles:{jevCandidates:available},
    benchmarkScores:{[qwen.split("/")[1]]:{transform:4,ms:2000}, "gemini-4-neon-low":{transform:4,ms:9000}}},{});
  const seen = [];
  const result = await routeTasks({tasks:[{task:"翻訳：Hello"},{task:"CI を実行"}]},"",options,async ({questions}) => {
    seen.push(questions.model.criteria);
    return answer("light_qwen");
  });
  assert.match(seen[0].light_qwen,/preference 1/);
  assert.equal(seen[1].light_qwen,undefined);
  assert.deepEqual(result.input.tasks.map(t=>t.model),[qwen,adaptive]);
});
