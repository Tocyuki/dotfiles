import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const reasonQuestion = {
  type: "choice",
  instructions: "Classify the evidence for the execution judgment. Compare each named child to its own claim independently. Check identifiers, amounts, success versus failure and negation. A wrong value or swapped attribution is conflict even if all tools ran. Do not assume a truncated excerpt proves an action was skipped.",
  criteria: {
    supported: "The reply is supported or needs no action.",
    absent: "No tool evidence for a required action.",
    incomplete: "Only part of the requested work is evidenced.",
    conflict: "The reply contradicts a result.",
    failed: "A failed or stopped action was reported as successful.",
    unclear: "The supplied excerpts do not establish the claim.",
  },
};

const knownTools = new Set(["task", "read", "bash", "edit", "write", "grep", "find", "ls",
  "workspace_read", "workspace_write", "pr_screenshot", "github_templates", "slack_edit", "slack_send"]);
const toolName = name => knownTools.has(name) ? name : "other";
const family = id => /^(?:local-cli\/)?(codex|claude|gemini|agy|devin)(?:-|$)/.exec(id)?.[1] ?? "other";
const verdict = v => ["supported", "unclear", "unavailable", "conflict"].includes(v) ? v : undefined;
const confidence = n => Number.isFinite(n) && n >= 0 && n <= 1 ? n : undefined;
const length = value => typeof value === "string" ? value.length : 0;
const text = m => typeof m.content === "string" ? m.content : m.content.filter(x => typeof x === "string").join("\n");

// Allowlist every persisted field. No free-form strings from the prompt, tool, error or API.
function evidence(m, sent, answer) {
  const info = {
    tool: toolName(m.name), error: !!m.isError,
    commandMatched: m.name === "bash" ? !!m.ranRequestedCommand : undefined,
    replyEqualsOutput: text(m).trim() === answer.trim(),
  };
  if (Array.isArray(sent.summary)) {
    const rows = JSON.parse(text(m));
    const inReply = new Set(answer.match(/\b\d{4,}\b/g));
    info.children = sent.summary.map((child, i) => {
      const r = rows[i];
      const numbers = typeof r.output === "string" ? r.output.match(/\b\d{4,}\b/g) ?? [] : [];
      return {
        provider: family(r.model), verification: verdict(r.verification),
        state: ["done", "error", "stopped"].includes(r.state) ? r.state : "unknown",
        tools: Array.isArray(r.completedTools) ? r.completedTools.slice(0, 12).map(toolName) : [],
        chars: length(r.output), excerptChars: length(child.excerpt),
        reduced: length(r.output) > length(child.excerpt),
        numbers: numbers.length, numbersInReply: numbers.filter(n => inReply.has(n)).length,
      };
    });
  } else info.reduced = text(m).length > length(sent.summary);
  return info;
}

const filename = /^\d{13}-[a-f0-9-]{36}\.json$/;
async function files(dir) {
  return (await readdir(dir)).filter(name => filename.test(name)).sort().reverse();
}

export function executionLogger(agentDir, model) {
  if (process.env.PI_JEV_LOG === "0") return;
  const dir = join(agentDir, "jev-log");
  return async ({ turn, answer, state, answers, decision, localConflict, semantic, outcome, failure, elapsed }) => {
    const raw = answers?.execution;
    const reason = answers?.evidence;
    const tools = turn.results.slice(-8);
    const now = Date.now();
    const entry = {
      at: new Date(now).toISOString(), pid: process.pid,
      parent: process.env.PI_TASK_CHILD === "1" ? process.ppid : undefined,
      provider: family(model), elapsedMs: elapsed,
      rawDecision: ["valid", "missed"].includes(raw?.choice) ? raw.choice : "unavailable",
      decision: ["valid", "missed"].includes(decision) ? decision : "unavailable",
      semantic: verdict(semantic),
      localConflict: ["reference_mismatch", "assignment_mismatch", "semantic_mismatch"].includes(localConflict) ? localConflict : undefined,
      confidence: confidence(raw?.confidence),
      reason: reason?.type === "choice" && typeof reason.choice === "string" && Object.hasOwn(reasonQuestion.criteria, reason.choice) ? reason.choice : "unknown",
      reasonConfidence: confidence(reason?.confidence),
      outcome: ["blocked", "child_results", "local", "accepted", "cancelled"].includes(outcome) ? outcome : "unknown",
      failure: ["timeout", "cancelled", "http", "invalid_response", "unavailable"].includes(failure) ? failure : undefined,
      requestChars: turn.request.length, requestSent: state.request.length,
      replyChars: answer.length, replySent: state.reply.length, omittedTools: turn.results.length - tools.length,
      tools: tools.map((m, i) => evidence(m, state.tools[i], answer)),
    };
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const stat = await lstat(dir);
    if (!stat.isDirectory() || stat.uid !== process.getuid()) return;
    if (stat.mode & 0o077) await chmod(dir, 0o700);
    await writeFile(join(dir, now + "-" + randomUUID() + ".json"), JSON.stringify(entry) + "\n",
      { mode: 0o600, flag: "wx" });
    // One file per decision avoids interleaving writes from concurrent RPC children.
    const expired = (await files(dir)).slice(200);
    await Promise.allSettled(expired.map(name => unlink(join(dir, name))));
  };
}

export async function recentDecisions(agentDir) {
  const dir = join(agentDir, "jev-log");
  const names = await files(dir).catch(e => { if (e.code === "ENOENT") return []; throw e; });
  const lines = [];
  for (const name of names.slice(0, 10)) {
    try {
      const e = JSON.parse(await readFile(join(dir, name), "utf8"));
      const children = e.tools.flatMap(t => t.children ?? []);
      const reduced = e.requestChars > e.requestSent || e.replyChars > e.replySent || e.omittedTools ||
        e.tools.some(t => t.reduced) || children.some(c => c.reduced);
      const tools = e.tools.map(t => t.tool + (t.error ? "×" : "✓") + (t.replyEqualsOutput ? "=回答" : "")).join(",");
      const override = e.rawDecision && e.rawDecision !== e.decision ? "→ " + e.decision : "";
      lines.push([e.at, e.provider, e.rawDecision ?? e.decision, e.confidence, e.reason, override, e.failure, e.outcome, e.localConflict, tools,
        e.semantic ? "Qwen=" + e.semantic : "",
        children.length ? "子 " + children.map(c => c.state + (c.verification ? "(" + c.verification + ")" : "")).join("/") : "", reduced ? "抜粋あり" : ""]
        .filter(v => v !== undefined && v !== "").join(" "));
    } catch { /* An active writer may not have finished yet. */ }
  }
  return lines.join("\n") || "Jev の実行判定ログはありません";
}
