import { rank, textOnly } from "./benchmarks.mjs";
import { qwenId } from "./qwen.mjs";
import { MissedTool } from "./execution-check.mjs";
// Columns are Codex, Claude Code, Gemini (Antigravity), Devin, and local text (light only).
// Prefer the first available version in each cell of the current CLI catalogs.
export const tiers = {
  light: [
    ["codex-gpt-6-luna", "codex-gpt-5.6-luna"],
    ["claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6"],
    ["gemini-4-neon-low"],
    ["devin-swe-2-1-low"],
    [qwenId],
  ],
  standard: [
    ["codex-gpt-6.2-sol", "codex-gpt-6.1-sol", "codex-gpt-6-sol"],
    ["claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6"],
    ["gemini-4-neon-medium"],
    ["devin-swe-2-1-medium"],
  ],
  advanced: [
    ["codex-gpt-6.3-astra", "codex-gpt-6.2-astra", "codex-gpt-6-astra"],
    ["claude-fable-5-2", "claude-fable-5-1", "claude-fable-5"],
    ["gemini-4-neon-xhigh", "gemini-4-neon-high"],
    ["devin-swe-2-1-xhigh", "devin-swe-2-1-high"],
  ],
};

export function candidates(routes, messages, effort, scores, explicitEffort = false) {
  const user = messages.findLast(m => m.role === "user");
  const text = (typeof user?.content === "string" ? user.content :
    user?.content?.filter(b => b.type === "text").map(b => b.text).join("\n") ?? "").trim();
  const review = /レビュー|監査|review|audit/i.test(text);
  const research = /調査|検索|比較|調べ|research|search|compare/i.test(text);
  const coding = /実装|修正|リファクタ|テスト追加|implement|refactor|fix bug/i.test(text);
  const complex = /セキュリティ|脆弱性|本番障害|根本原因|アーキテクチャ|移行計画|複数ファイル|security|vulnerabilit|production incident|root cause|architecture|multi[- ]file/i.test(text);
  const simple = /要約|一覧|一行|一言|何ですか|どこ|バージョン|翻訳|summari[sz]e|translate|list |version|where is/i.test(text);
  const high = /マージ|\bmerge\b|\bci\b|デプロイ|\bdeploy\b/i.test(text) || review || complex || text.length > 3000 || ["high", "xhigh", "max", "persistent"].includes(effort);
  const localTask = (!effort || (effort === "medium" && !explicitEffort)) && textOnly(text);
  const low = localTask || ["low", "minimal"].includes(effort) || (!effort && text.length < 160 && (simple || research));
  const tier = high ? "advanced" : low ? "light" : "standard";
  const order = review ? [1, 0, 2, 3] : coding ? [3, 0, 1, 2] : research ? [2, 0, 1, 3] : [0, 1, 2, 3];
  const plain = messages.at(-1) === user && (!Array.isArray(user?.content) || user.content.every(b => b.type === "text"));
  if (tier === "light") order.push(4);
  const options = order.map(i => tiers[tier][i].find(id => routes.has(id))).filter(Boolean)
    .map(id => ({ ...routes.get(id), id }));
  const choices = rank(options, tier, text, scores, plain);
  const prior = messages.slice(0, messages.lastIndexOf(user)).findLast(m => m.role === "assistant" && m.stopReason === "stop");
  if (prior && /続き|続け|そのまま|先ほど|上記|マージ|\b(?:merge|continue|ci)\b/i.test(text)) {
    const index = choices.findIndex(r => r.id === prior.model);
    if (index > 0) choices.unshift(...choices.splice(index, 1));
  }
  return choices;
}

const transient = /\b(?:429|502|503|504|RESOURCE_EXHAUSTED|rate_limit_error|overloaded_error)\b|rate[ _-]?limit|(?:usage|credit|spending|request|capacity|weekly|session) limit|quota (?:exceeded|exhausted)|out of credits|overloaded|temporarily unavailable|model (?:is )?(?:unavailable|not found)|利用上限|レート制限/i;

export function createRouter(now = Date.now) {
  const cooldown = new Map();
  return async (choices, run, started, signal) => {
    if (!choices.length) throw Error("No matching CLI models. Refresh catalogs or select a model with /model.");
    const ready = choices.filter(r => !(cooldown.get(r.id) > now()));
    if (!ready.length) throw Error("All matching models are cooling down. Retry in 5 minutes or use /model.");
    let last;
    for (const route of ready) {
      signal?.throwIfAborted();
      try {
        return await run(route);
      } catch (error) {
        if (signal?.aborted || started()) throw error;
        if (error instanceof MissedTool) { last = error; continue; }
        if (!transient.test(error.message)) throw error;
        cooldown.set(route.id, now() + 300000);
        last = error;
      }
    }
    throw last;
  };
}
