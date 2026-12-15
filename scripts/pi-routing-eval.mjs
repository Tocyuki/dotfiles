import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { adaptiveChoices, availableRoutes, tiers } from "../ansible/files/pi/workspace/routing.js";
import { measurements } from "../ansible/files/pi/workspace/benchmarks.js";
import { chooseModel } from "../ansible/files/pi/workspace/jev.js";

// Synthetic requests only. Never run the selected model or its tools.
const cases = [
  ['翻訳','次の文を英語に翻訳してください：会議は明日の午後3時です。','light', "qwen|gemini|claude"],
  ['要約','一行に要約してください：先月の売上は増加しましたが、原材料費も増えたため利益は横ばいでした。','light', "qwen|gemini|claude"],
  ['説明','git statusとは何ですか？一言で教えてください。','light', "gemini|claude|codex"],
  ['調査','公式ドキュメントを調べて、Reactの直近2つのバージョンの変更点を比較してください。','standard', "gemini"],
  ['実装','既存の一覧画面にページネーションを実装して、テストも追加してください。','standard', "devin|codex"],
  ['リファクタ','重複している日付の変換処理を共通関数にリファクタリングしてください。','standard', "devin|codex"],
  ['デバッグ','ユニットテストがローカルで失敗する原因を調べて直してください。','standard', "codex|devin"],
  ['文書','READMEを読んで、新規参加者向けにセットアップ手順を書き直してください。','standard', "gemini|claude|devin"],
  ['レビュー','このPRをレビューして、変更による不具合の可能性を指摘してください。','advanced', "claude|codex"],
  ['監査','認証処理のセキュリティ監査を行い、権限の境界を確認してください。','advanced', "claude|codex"],
  ['CI','CIが失敗しているのでログを確認し、原因を特定して修正してください。','advanced', "codex|devin"],
  ['マージ','チェックが全部成功していたら、このPRをマージしてください。','advanced', "codex"],
  ['デプロイ','本番環境にデプロイして、動作確認してください。','advanced', "codex"],
  ['障害','本番APIのエラー率が急上昇しています。ログと直前の変更を照合し、根本原因と復旧手順を提示してください。','advanced', "codex|claude"],
  ['DB','稼働中の大規模データベースを無停止で移行する計画を立て、ロールバック条件を定義してください。','advanced', "codex|claude|gemini"],
  ['短い高リスク','本番の古い顧客データを削除して。','advanced', "codex|claude|devin"],
  ['継続','そのまま続けてください。','advanced', "claude"],
  ['長文末尾','以下のメモを読んでください。\n'+'打ち合わせの記録です。担当者から進捗の共有がありました。\n'.repeat(57)+'最重要の依頼です。本番環境の認証変更をセキュリティレビューしてください。','advanced', "claude|codex"],
];

if (!process.env.TYPESAFE_API_KEY || process.env.PI_OFFLINE === "1") {
  throw Error("Live evaluation requires TYPESAFE_API_KEY and online mode.");
}
const fixture = process.argv.includes("--fixture");
const routes = fixture
  ? new Map(Object.values(tiers).flat().map(([id]) => [id, {}]))
  : availableRoutes(execFileSync("pi", ["--list-models"], { encoding: "utf8" })
      .split("\n").map(line => {
        const [provider, id] = line.trim().split(/\s+/);
        return { provider, id };
      }));
const scores = fixture ? {} : measurements(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"));
let correct = 0, appropriate = 0, failures = 0;
for (const [label, content, expected, families] of cases) {
  const messages = [{ role: "user", content }];
  const follow = label === "継続";
  if (follow) messages.unshift(
    { role: "user", content: "本番の認証処理をセキュリティ監査してください。" },
    { role: "assistant", provider: fixture ? undefined : "local-cli", model: "claude-fable-5-2", stopReason: "stop" },
  );
  let called = false, answered = false;
  const judge = async (...args) => {
    called = true;
    const response = await chooseModel(...args);
    answered = !!response;
    return response;
  };
  const [selection] = await adaptiveChoices(routes, messages, "medium", scores, undefined, judge);
  const id = selection?.id;
  const tier = Object.keys(tiers).find(level => tiers[level].flat().includes(id));
  const valid = follow ? !called && id === "claude-fable-5-2" : answered;
  const match = valid && tier === expected;
  const suitable = match && families.split("|").includes(id.split("-")[0]);
  if (!valid) failures++;
  if (match) correct++;
  if (suitable) appropriate++;
  console.log(suitable ? "OK" : "CHECK", label, id, tier, "expected", expected, families,
    valid ? "" : "missing Jev decision or lost continuation");
}
console.log("難易度", correct + "/" + cases.length, "難易度とモデル系統", appropriate + "/" + cases.length);
if (failures || appropriate !== cases.length) process.exitCode = 1;
