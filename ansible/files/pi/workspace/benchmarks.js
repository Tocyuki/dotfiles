import { readFileSync } from "node:fs";
import { join } from "node:path";
export const qwenId = "qwen-3.8-flash-next-iq4-xs";

// Snapshot 2026-12-14. Compare only within a column, never substitute a different release.
// https://artificialanalysis.ai/embed/llm-performance-leaderboard (low / medium / high, Neon xhigh)
// https://openai.com/index/introducing-gpt-6-3-astra/ (published comparison, not CLI measurements)
const published = {
  "codex-gpt-6-luna": { intelligence:10 },
  "claude-sonnet-5-5": { intelligence:26 },
  "gemini-4-neon-low": { intelligence:44 },
  "codex-gpt-6.2-sol": { intelligence:52 },
  "claude-opus-5-5": { intelligence:48 },
  "gemini-4-neon-medium": { intelligence:55 },
  "codex-gpt-6.3-astra": { intelligence:61, terminal:67.3, frontier:48.4, professional:71.7 },
  "claude-fable-5-2": { intelligence:62, terminal:65.8, frontier:48.8, professional:70.4 },
  "gemini-4-neon-xhigh": { intelligence:62, terminal:61.2, frontier:44.4, professional:69.8 },
};

export function measurements(dir, now = Date.now()) {
  try {
    const file = JSON.parse(readFileSync(join(dir,"benchmarks.json"),"utf8"));
    if (file.version !== 1) return {};
    return Object.fromEntries(Object.entries(file.scores).filter(([,row]) =>
      Number.isFinite(row.measured) && row.measured <= now && now - row.measured < 30 * 86400000 &&
      Number.isFinite(row.ms) && row.ms > 0 &&
      ["transform","coding","reasoning"].every(k => Number.isInteger(row[k]) && row[k] >= 0 && row[k] <= 4)));
  } catch { return {}; }
}

export function textOnly(text) {
  return text.length <= 3000 && /要約|翻訳|訳して|整形|抽出|分類|summari[sz]e|translate|extract|classify/i.test(text) &&
    /[:：\n「『]/.test(text) &&
    !/https?:|ファイル|検索|調査|実装|修正|レビュー|確認して|実行|削除|送信|保存|投稿|読み込|読んで|書き込|開いて|リポジトリ|取得|添付|ツール|コミット|メール|コード|差分|マージ|デプロイ|セキュリティ|\b(?:files?|read|run|check|code|diff|repo|commit|email|url|pr|issue|git|fetch|search|audit|review|security|deploy|merge|ci|github|slack|notion|bash|tool|write|edit|send|post)\b/i.test(text);
}

function dimensions(tier, text, allowLocal) {
  const transform = tier === "light" && allowLocal && textOnly(text);
  const code = /実装|修正|レビュー|監査|コード|デバッグ|リファクタ|implement|refactor|debug|code|review|audit/i.test(text);
  const terminal = /マージ|デプロイ|ターミナル|シェル|\b(?:ci|merge|deploy|terminal|shell)\b/i.test(text);
  const metric = tier !== "advanced" ? "intelligence" : terminal ? "terminal" : code ? "frontier" :
    /計画|企画|資料|plan|business/i.test(text) ? "professional" : "intelligence";
  const section = transform ? "transform" : code || terminal ? "coding" : "reasoning";
  return { transform, code, metric, section };
}

export function benchmarkDetails(id, tier, text, scores) {
  const { metric, section } = dimensions(tier, text, true);
  const external = published[id]?.[metric];
  const row = scores[id];
  return [
    external != null && metric + "=" + external,
    row && "local " + section + "=" + row[section] + "/4",
    row && "local latency=" + Math.round(row.ms) + "ms",
  ].filter(Boolean).join(", ");
}

export function rank(choices, tier, text, scores = {}, allowLocal = true) {
  const { transform, code, metric, section } = dimensions(tier, text, allowLocal);
  const eligible = choices.filter(({id}) => id !== qwenId ||
    (transform && scores[id]?.transform === 4 && scores[id].ms <= 15000));
  const measuredFirst = (transform || (tier !== "advanced" && code)) &&
    eligible.filter(c => scores[c.id]).length >= 2;
  // Unmeasured entries remain fallbacks. Preserve specialty order on ties.
  const keys = ({id}) => {
    const row = scores[id];
    const external = published[id]?.[metric] ?? -1;
    const correct = row?.[section] ?? -1;
    const speed = row ? -row.ms : -Number.MAX_VALUE;
    return measuredFirst ? [correct, speed, external] : [external, correct];
  };
  return eligible.sort((a,b) => {
    const left = keys(a), right = keys(b);
    for (let i=0; i<left.length; i++) if (left[i] !== right[i]) return right[i] - left[i];
    return 0;
  });
}
