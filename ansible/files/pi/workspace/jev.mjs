import { modelJSON } from "./redact.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { measurements } from "./benchmarks.mjs";
import { tiers } from "./routing.mjs";

function options(dir) {
  try { return JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).dotfiles ?? {}; }
  catch { return {}; }
}
export function routingSettings(agentDir) {
  const global = options(agentDir);
  const candidates = ["adaptive", ...Object.values(tiers).flat(2)].map(id => "local-cli/" + id);
  return {
    getModelRole: () => "typesafe/jev-latest",
    getGlobalSettings: () => ({
      ...global, benchmarkScores: measurements(agentDir), modelRoles: { jevCandidates: candidates },
      task: { perCallModel: "on", ...global.task },
    }),
    getProjectSettings: () => options(join(process.cwd(), ".pi")),
  };
}

// Only send selected fields to TypeSafe. Never forward provider credentials or the full transcript.
export async function judge({ state, questions }, { signal } = {}) {
  const key = process.env.TYPESAFE_API_KEY;
  if (!key) throw Error("Missing Jev key");
  const timeout = AbortSignal.timeout(10000);
  const response = await fetch("https://api.typesafe.ai/v1/systemone", {
    method: "POST", redirect: "error",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: modelJSON({ state, questions, model: "jev-latest" }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw Error("Jev HTTP " + response.status);
  const result = await response.json();
  for (const [id, question] of Object.entries(questions)) {
    // Keep the primary answer usable if the optional evidence category is missing.
    if (id === "evidence" && questions.execution) continue;
    const answer = result.answers?.[id];
    if (answer?.type !== "choice" || !Object.hasOwn(question.criteria, answer.choice)) throw Error("Invalid Jev response");
  }
  return result;
}
