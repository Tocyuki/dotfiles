import { chooseModel } from "./jev.js";
import { rank, textOnly, qwenId } from "./benchmarks.js";

// Columns are Codex, Claude Code, Gemini, Devin, and local text (light only).
// Prefer the first available version in each cell of the available Pi models.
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
    ["claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-code"],
    ["gemini-4-neon-medium"],
    ["devin-swe-2-1-medium", "devin-swe-2-1"],
  ],
  advanced: [
    ["codex-gpt-6.3-astra", "codex-gpt-6.2-astra", "codex-gpt-6-astra"],
    ["claude-fable-5-2", "claude-fable-5-1", "claude-fable-5"],
    ["gemini-4-neon-xhigh", "gemini-4-neon-high"],
    ["devin-swe-2-1-xhigh", "devin-swe-2-1-high"],
  ],
};

function requestText(messages) {
  const user = messages.findLast(m => m.role === "user");
  return (typeof user?.content === "string" ? user.content :
    user?.content?.filter(b => b.type === "text").map(b => b.text).join("\n") ?? "").trim();
}

const elevated = /本番|商用環境|削除|消去|全消し|破棄|セキュリティ|脆弱性|認証|認可|権限|アクセス制御|機密情報|個人情報|データを消|初期化|消して|監査|レビュー|デプロイ|マージ|無停止|移行計画|\b(?:prod(?:uction)?|security|vulnerabilit\w*|authentication|authorization|access control|permissions?|destroy|erase|remove data|purging|audit|review|ci|merge|deploy\w*|delet\w*|purge|wipe|truncate|drop\s+(?:table|database))\b/i;
const continuation = /^(?:では[、, ]*)?(?:(?:そのまま|引き続き|作業を|上記を|それを|先ほどの|このまま|その方針で|その方向で|この方針で)\s*)?(?:続き(?:を|も)?|続けて|継続して|進めて|再開して|修正して|直して|実施して|実行して|対応して|お願い|はい)(?:ください|お願いします|します|下さい)?[。！!\s]*$|^(?:please )?(?:continue|keep going|go ahead|proceed|resume|fix it|do it)[.!\s]*$/i;
const highEffort = effort => ["high", "xhigh", "max", "persistent"].includes(effort);
const tierById = new Map(Object.entries(tiers).flatMap(([level, families]) =>
  families.flat().map(id => [id, level])));

function task(text) {
  if (/レビュー|監査|review|audit/i.test(text)) return "review";
  if (/調査|検索|比較|調べ|research|search|compare/i.test(text)) return "research";
  if (/実装|修正|リファクタ|テスト追加|implement|refactor|fix bug/i.test(text)) return "coding";
  if (/デプロイ|マージ|本番|\b(?:ci|deploy|merge|production)\b/i.test(text)) return "operations";
  if (textOnly(text)) return "transform";
  return "general";
}

// Only derived labels leave the machine. Pair each completed answer with its own user turn.
function recentTurns(messages, routes) {
  const recent = [];
  let answer;
  for (let i = messages.findLastIndex(m => m.role === "user") - 1; i >= 0 && recent.length < 2; i--) {
    const m = messages[i];
    if (m.role === "assistant" && m.stopReason === "stop") answer ??= m;
    if (m.role !== "user" || !answer) continue;
    const text = requestText([m]);
    const ids = [...routes].filter(([id, r]) => (r.model?.id ?? id) === answer.model &&
      (!answer.provider || answer.provider === r.model?.provider)).map(([id]) => id);
    const id = (ids.includes(answer.adaptiveChoice) && answer.adaptiveChoice) ||
      ids.find(key => routes.get(key).effort === answer.thinkingLevel) ||
      ids.find(key => tierById.get(key) === "standard") || ids[0];
    const level = tierById.get(id);
    recent.push({ id, level, category: task(text), sensitive: elevated.test(text) });
    answer = undefined;
  }
  return recent;
}

export function candidates(routes, messages, effort, scores, explicitEffort = false, selectedTier) {
  const user = messages.findLast(m => m.role === "user");
  const text = requestText(messages);
  const category = task(text);
  const review = category === "review", research = category === "research", coding = category === "coding";
  const complex = /セキュリティ|脆弱性|本番障害|根本原因|アーキテクチャ|移行計画|複数ファイル|security|vulnerabilit|production incident|root cause|architecture|multi[- ]file/i.test(text);
  const simple = /要約|一覧|一行|一言|何ですか|どこ|バージョン|翻訳|summari[sz]e|translate|list |version|where is/i.test(text);
  const high = elevated.test(text) || complex || text.length > 3000 || highEffort(effort);
  const localTask = (!effort || (effort === "medium" && !explicitEffort)) && textOnly(text);
  const low = localTask || ["low", "minimal"].includes(effort) || (!effort && text.length < 160 && (simple || research));
  const tier = selectedTier ?? (high ? "advanced" : low ? "light" : "standard");
  const order = review ? [1, 0, 2, 3] : coding ? [3, 0, 1, 2] : research ? [2, 0, 1, 3] : [0, 1, 2, 3];
  const plain = messages.at(-1) === user && (!Array.isArray(user?.content) || user.content.every(b => b.type === "text"));
  if (tier === "light") order.push(4);
  const options = order.map(i => tiers[tier][i].find(id => routes.has(id))).filter(Boolean)
    .map(id => ({ ...routes.get(id), id }));
  const choices = rank(options, tier, text, scores, plain);
  const prior = messages.slice(0, messages.lastIndexOf(user)).findLast(m => m.role === "assistant" && m.stopReason === "stop");
  if (prior && /続き|続け|そのまま|先ほど|上記|マージ|\b(?:merge|continue|ci)\b/i.test(text)) {
    const index = choices.findIndex(r => (r.model?.id ?? r.id) === prior.model && (!prior.provider || prior.provider === r.model?.provider));
    if (index > 0) choices.unshift(...choices.splice(index, 1));
  }
  return choices;
}

export async function adaptiveChoices(routes, messages, effort, scores, signal, judge = chooseModel) {
  signal?.throwIfAborted();
  const explicit = process.argv.some(a => a === "--thinking" || a.startsWith("--thinking="));
  const text = requestText(messages);
  const recent = recentTurns(messages, routes);
  const previous = recent[0];
  const follow = continuation.test(text);
  const related = follow || /上記|前述|先ほど|それを|このまま|そのまま|引き続き|その件|その変更|\b(?:previous|above|that change)\b/i.test(text);
  const strict = highEffort(effort) || elevated.test(text) ||
    (related && (previous?.sensitive || previous?.level === "advanced"));
  const levels = strict ? ["advanced"] : Object.keys(tiers);
  const groups = Object.fromEntries(levels.map(level =>
    [level, candidates(routes, messages, effort, scores, explicit, level)]));
  if (strict && !groups.advanced.length) throw Error("No available advanced models. Check /login and /model.");
  const fallback = () => strict ? groups.advanced :
    candidates(routes, messages, effort, scores, explicit);
  const turn = messages.slice(messages.findLastIndex(m => m.role === "user") + 1);
  if (turn.some(m => m.role === "toolResult")) {
    const id = turn.findLast(m => m.role === "assistant")?.model;
    return id && id !== "adaptive" && routes.has(id) ? [{ ...routes.get(id), id }] : fallback();
  }
  if (follow && previous?.id && previous.id !== qwenId && groups[previous.level]) {
    const sameTier = groups[previous.level];
    const family = previous.id.split("-")[0];
    return [{ ...routes.get(previous.id), id: previous.id },
      ...sameTier.filter(r => r.id.split("-")[0] !== family)];
  }
  if (!process.env.TYPESAFE_API_KEY || process.env.PI_OFFLINE === "1" ||
      process.argv.includes("--offline") || process.argv.includes("--no-judge")) return fallback();
  try {
    const context = recent.map(({ category, level, sensitive }) => ({ category, level, sensitive }));
    const selected = await judge(text, groups, effort, signal, scores, context);
    signal?.throwIfAborted();
    if (selected) return selected;
  } catch {
    signal?.throwIfAborted();
  }
  return fallback();
}

// Benchmark keys are stable even when Pi uses a different native model ID.
export function availableRoutes(models) {
  const available = new Map(models.filter(m => m.api !== "pi-virtual").map(m => [m.provider + "/" + m.id, m]));
  const routes = new Map();
  for (const id of Object.values(tiers).flat(2)) {
    let model, effort;
    if (id.startsWith("codex-")) {
      model = available.get("openai-codex/" + id.slice(6));
    } else if (id.startsWith("gemini-")) {
      const base = id.slice(0, id.lastIndexOf("-"));
      model = available.get("google-ai-ultra/" + base) ?? available.get("google/" + base);
      effort = id.split("-").at(-1);
    } else if (id === qwenId) {
      model = available.get("llama-local/Qwen3.8-Flash-Next-UD-IQ4_XS");
    } else {
      model = available.get("local-cli/" + id);
    }
    if (model) routes.set(id, { model, effort });
  }
  return routes;
}

const usageLimit = /\b(?:429|RESOURCE_EXHAUSTED|rate_limit_error|usage_limit_reached|insufficient_quota)\b|rate[ _-]?limit|(?:usage|credit|spending|request|capacity|weekly|session|claude|plan)[ _-]limit|quota (?:exceeded|exhausted)|out of credits|(?:reached|hit) (?:your |the )?(?:\w+ )?limit|利用上限|レート制限/i;

export function createFailover(now = Date.now) {
  const cooldown = new Map();
  const key = ({ model }) => model.provider + "/" + model.id;
  return async (choices, start, emit, signal) => {
    let last;
    for (const choice of choices) {
      signal?.throwIfAborted();
      if (cooldown.get(key(choice)) > now()) continue;
      let pending = [];
      for await (const event of start(choice)) {
        // A start event alone carries no output. Never replay a partial response.
        if (pending && event.type === "start") {
          pending.push(event);
          continue;
        }
        if (pending && event.type === "error" && event.reason === "error" &&
            !event.error.content?.length && usageLimit.test(event.error.errorMessage)) {
          signal?.throwIfAborted();
          cooldown.set(key(choice), now() + 300000);
          last = event;
          break;
        }
        if (pending) {
          for (const initial of pending) emit(initial);
          pending = undefined;
        }
        emit(event);
        if (event.type === "done" || event.type === "error") return;
      }
      if (!pending) throw Error("Incomplete model stream");
    }
    if (last) return emit(last);
    throw Error("All matching models are cooling down. Retry in 5 minutes or use /model.");
  };
}
