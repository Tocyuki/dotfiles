# Pi Agent

macOS で Node.js、npm、Homebrew、Ansible、uv を用意して、リポジトリ直下から実行する。

```sh
make setup-pi
pi --version
pi --list-models local-cli
pi
```

本家の `@earendil-works/pi-coding-agent` 1.10.0 を専用の `~/.local/share/pi-cli` に入れる。
`~/.local/bin` を PATH に含める。拡張は `ansible/files/pi/` から `~/.pi/agent/extensions/` に配置する。
初期モデルは `local-cli/adaptive`。既存のモデル選択は保持し、二重実行を避けるため Pi の標準リトライを無効化する。
認証情報はリポジトリに置かない。認証ファイルの配置は「サービス連携」を参照。

## 起動と再開

Git リポジトリで引数なしの `pi` を対話起動するとワークツリーを作成するか尋ねる。
既定は現在のディレクトリ。y を選ぶと HEAD から `pi/日時-PID` ブランチを作り、
`~/.pi/worktrees/` に移る。未コミットの変更はコピーしない。`PI_WORKTREE=off pi` で確認を省く。
`pi --continue` は直近の会話を再開し、`pi --resume` は履歴から選ぶ。旧環境の会話や実行中だったプロセスは復元しない。

## Jev と並列実行

`~/.zshrc.local` で `TYPESAFE_API_KEY` を export して新しいシェルから起動する。
自動選択では TypeSafe の Jev に依頼の抜粋を送り、推論レベルと並列化の候補を判定する。
`--thinking high` などの明示指定を優先する。並列化の提案を受けて実際にツールを呼ぶのは親モデル。
`task` は最大4件を同じ作業ディレクトリで並列に実行し、すべての結果をまとめて返す。
競合する編集は分ける。子は Pi RPC の独立した一時セッションで、さらに子を起動できない。
全員が完了しても Jev が親の要約を検証できない場合は、再実行せず子の回答を直接表示する。
中断時は子にも停止を要求する。停止後はファイルや外部操作の状態を確認してから再開する。

親が `local-cli` の場合、Jev は子ごとの依頼と共有情報の抜粋を基にモデルを選ぶ。
ユーザーが正確なモデル ID を指定した場合はそれを優先する。Jev の判定失敗時は許可された adaptive を使う。
Qwen の子は Qwen のまま動く。`--no-judge` で Jev への送信を止める。
`--offline` はさらにモデル一覧の再取得を省略する。クラウド CLI の通信を遮断する設定ではない。
`~/.pi/agent/settings.json` またはプロジェクトの `.pi/settings.json` に次の項目を追加して個別に調整できる。

```json
{
  "dotfiles": {
    "models": { "noJudge": false },
    "autoThinking": true,
    "task": { "autoParallel": true, "perCallModel": "on", "semanticReview": true }
  }
}
```

`perCallModel` を `off` にすると子は親のモデル設定を継承する。
`task.perCallModelAllow` には許可する `local-cli/...` の ID を配列で指定できる。

## ローカル Qwen による回答の照合

ローカルの Qwen が使える環境では、次の2段階の照合が既定で有効になる。

1. 子タスクごとに、依頼・直近8件のツール結果・子の回答を比較する。明確な矛盾があれば
   子を `error` とし、元の回答を親に渡さない。ツールを使わない依頼も計算や論理の誤りを調べる。
2. 親の要約を子の回答と比較する。否定の反転、条件・対象・増減・成否の取り違えなどを調べる。
   最後のバッチが全員完了なら矛盾した要約を子の回答に置き換える。その他の矛盾は回答を止める。
   `local-cli` は通常のツール結果を使った回答も表示前に照合する。Pi 標準プロバイダーでは
   子の要約をメッセージ確定時に照合するため、ストリーミング中の文章は修正前のものが見える場合がある。

照合先は `127.0.0.1:55130` の llama.cpp だけ。追加のクラウド API は使わない。
機密情報らしい行をマスクし、長文は前後を抜粋する。ツール結果は1件約2,400文字、子の要約用の抜粋は
1件約3,200文字、回答は約8,000文字まで。画像の中身や省略部分、根拠のない外部の事実は検証できない。
`conflict` は矛盾の疑い、`supported` は裏付けあり、`unclear` は根拠不足、`unavailable` は未導入・通信失敗など。
後者2つだけで回答は破棄しない。モデルによる判定には誤検出と見落としがある。
初回はモデルの読み込みが発生し、1回の照合は最長45秒待つ。ローカル照合だけを止めるには
`dotfiles.task.semanticReview` を `false` にする。`--no-judge` は Jev とローカル照合を両方止める。
`--offline` はローカル照合を維持する。識別番号の機械的な照合はどちらの指定でも動く。

## モデル送信時のマスク

Jev のモデル選択・実行確認・UI 差分と、ローカル Qwen の回答照合では、抜粋する前に機密情報らしい行を
除外または `[redacted]` に置換し、送信時にも JSON 内のフィールドと文字列を検査する。
接続先 URL の認証部分、Cookie、AWS の認証情報、署名付き URL、秘密鍵などが対象。
UI 差分に秘密鍵の開始行がある場合は Jev に送信せず、スクリーンショットを必須にする。

`local-cli` が各 CLI に渡すシステム指示と会話履歴にも適用する。通常の質問でキーワードに触れただけで
本文が消えないよう、こちらは代入、認証ヘッダー、既知の形式などを検出する。
秘密情報を示す名前の環境変数は、10文字以上の値の完全一致も置換する。

Pi 標準プロバイダーへの直接送信にも、workspace 拡張の `before_provider_request` で同じ検出処理を適用する。
送信本文のシステム指示、会話、ツール結果、履歴中のツール引数を対象とする。
`node --test tests/pi-provider-mask.test.mjs` で OpenAI Chat Completions・Responses、Anthropic、Gemini の
送信本文をローカル HTTP サーバーで確認できる。

通信に使う認証ヘッダー、ツールの実行引数そのもの、外部サービスへの投稿内容、Pi 本体の保存履歴は変更しない。
画像、署名付きの思考ブロック、ツールの入力スキーマは対象外。workspace 拡張を読み込まない場合や、
送信フックを経由しない通信には適用されない。独自形式、分割・符号化した情報などは検出できない場合がある。
秘密情報をプロンプトやメモに入れず、機密ファイルの読み取りは必要な範囲に限る。

## Jev の実行判定ログ

Pi で `/jev-log` を実行すると、直近10件の実行チェックを表示する。
対象は `local-cli` が回答を表示する前に Jev に依頼した実行確認。モデル選択や UI 変更の判定は含まない。
`--no-judge` などで実行確認を行わなければ記録も増えない。

- `valid` は根拠あり、`missed` は実行漏れや根拠不足の疑い、`unavailable` は通信失敗などを示す。
- 同じ API リクエストで根拠も分類する。追加の入力データは送らない。
  `supported` は裏付けあり、`absent` は証拠なし、`incomplete` は一部のみ、
  `conflict` は回答との矛盾、`failed` は失敗を成功として報告、`unclear` は判断材料不足。
  分類と信頼度は Jev の推定で、実行漏れや誤判定が確定したことを意味しない。
- `conflict` は `valid` より優先する。`valid 0.9 conflict → missed child_results` は、
  Jev の元の判定（`rawDecision`、信頼度 0.9）を Pi が `missed`（`decision`）に変更し、
  親の要約を破棄して完了した子の回答を表示したことを示す。子の一部が失敗・中断していた場合は
  回答を停止する。実行済みのツールは再実行しない。ログを無効にしてもこの判定は有効。
- 最後のツール結果が全員完了した `task` なら、Pi も子の回答と要約をローカルで照合する。
  `ID 123`、`PR #123`、`Issue #123` のように種類を明記した数字を対象に、各子の番号が一意で
  要約との種類別の個数が揃う場合の不一致（`reference_mismatch`）と、`Alpha: ID 123` のように
  担当名を明記した行の取り違え（`assignment_mismatch`）を検出する。
  Jev が `valid / supported` を返した場合や利用できない場合も、不一致なら子の回答を直接表示する。
  番号自体は判定ログに記録しない。日付や件数、番号の省略、自由文の意味や子の回答自体の正しさは
  この照合では検証できない。
- `Qwen=conflict` と `semantic_mismatch` はローカル照合で矛盾が見つかったことを示す。
  `子 done(supported)/error(conflict)` のように各子の検証結果も表示する。
- Pi の処理は `accepted`（回答採用）、`blocked`（その回答を停止）、`child_results`（子の回答を直接表示）、
  `local`（ローカル判定）、`cancelled`（中断）で示す。

詳細は `~/.pi/agent/jev-log/`（0700）内の判定ごとの JSON（0600）。全プロジェクト共通で最新200件を残す。
時刻、プロセス ID、親子関係、プロバイダー種別、判定時間、入力の長さ、ツールの成否、
子ごとの回答の短縮有無を記録する。`read✓=回答` は読み取りが成功し、前後の空白を除いた結果全文が
判定前の回答と一致したことを示す（`replyEqualsOutput`）。対象ファイルの正しさまでは保証しない。
`numbers` と `numbersInReply` は子の回答に出た4桁以上の数字の個数と、
そのうち親の回答にも同じ数字があった個数。日付なども含むため、調査の目安として使う。
数字の値、会話本文、コマンド、子の名前、ツールの出力、エラー本文や API キーはログに残さない。
判定だけを使い記録を止めるには `PI_JEV_LOG=0 pi` で起動する。既存のログは削除されない。

## Herdr

`herdr` 内で Pi を起動すると、最初の子タスクで右ペインにモデル・実行ツール・経過時間が表示される。
`send 1 追加の指示` で指示を送り、`stop 1` で中断する。`q` で表示を閉じ、親の `/herdr-agents` で再表示する。
手動表示だけにするには `PI_HERDR_AUTO=0 pi` を使う。Herdr の外でも並列実行は利用できる。

## モデルの自動選択

`/model` で `local-cli/adaptive` を選ぶ。既定のモデル選択は再デプロイしても保持される。
推論レベルと直近のユーザー依頼を合わせて選択する。
日本語・英語のキーワードと推論レベルで難易度を決め、同じ行でベンチマークに基づいて順位付けする。
レビューやセキュリティ関連、長文に加えて CI・マージ・デプロイは低い推論設定でも上位モデルを使う。
継続依頼や CI・マージでは、直前に回答を完了したモデルが同じ行の候補にあれば優先する。

| 難易度 | Codex | Claude Code | Gemini | Devin | Qwen（ローカル） |
|---|---|---|---|---|---|
| 軽量 | GPT-6 Luna | Sonnet 5.5 | Neon Low | SWE-2.1 Low | 3.8 Flash Next UD-IQ4_XS（本文の変換のみ） |
| 通常 | GPT-6.2 Sol | Opus 5.5 | Neon Medium | SWE-2.1 Medium | — |
| 高度 | GPT-6.3 Astra | Fable 5.2 | Neon XHigh | SWE-2.1 XHigh | — |

### ベンチマークの更新と選択基準

- `ansible/files/pi/workspace/benchmarks.mjs` の公開値は 2026-12-14 のスナップショット。
  一般タスクは [Artificial Analysis Intelligence Index](https://artificialanalysis.ai/embed/llm-performance-leaderboard)
  の low / medium / high（Neon 高度は xhigh）を参照。高度なコード作業・レビューは FrontierCode-AA 2.0、
  CI・マージ・デプロイは Terminal-Bench 4.1、計画・企画は Vals Index v2.3 の
  [公開比較表](https://openai.com/index/introducing-gpt-6-3-astra/) を使う。
  CLI の推論設定や実行環境と異なるため参考値。異なる指標を足さず、未掲載のモデルには他の版の値を流用しない。
- dotfiles で `node scripts/pi-benchmark.mjs` を実行すると有効な契約・利用枠を使い、各行の先頭バージョンに
  同じ合成問題（変換・推論・コードの出力予測を各4問、計12問を一括）を送信する。実データは不要。
  `node scripts/pi-benchmark.mjs qwen-3.8-flash-next-iq4-xs` でローカルだけ再測定可能。
  結果は `~/.pi/agent/benchmarks.json` に保存し30日間使用する。フル測定は全体を置換、個別測定は成功分を更新。
  1回のバッチ所要時間は CLI 起動、同時負荷やモデルのロードも含む。定期的な有料測定は行わない。
- 本文付きの短い要約・翻訳・整形・抽出・分類、軽量および通常のコード作業は、同じ行に実測値が2件以上あれば
  該当分野の正答数、次に所要時間を優先。それ以外は公開値、次に実測正答数を比較。欠測はその指標で後順位とし、
  同点なら得意分野を考慮する。小規模な合成問題は実案件の正確性や翻訳品質を保証しない。
- 自動選択の Qwen は変換4問全問正解かつバッチ15秒以内が条件。テキストのみ、3,000文字以内の入力に限定。
  ツール操作や外部参照を示す語句がある場合は除外する。判定はヒューリスティック。
  [Qwen の公開スコア](https://huggingface.co/Qwen/Qwen3.8-Flash-Next) は手元の量子化版には転用しない。
  `local-cli/qwen-3.8-flash-next-iq4-xs` はテキスト専用。ツール利用や画像には従来の
  `llama-local/Qwen3.8-Flash-Next-UD-IQ4_XS` を明示指定する。
- 並列タスクでは候補の順位を Jev に渡し、割当ての難易度と必要な機能を合わせて選択する。
  共有コンテキスト付きの子タスクはローカル自動選択から外す。自動選択では Jev やクラウドへの送信があり得る。
  ローカル限定の内容は自動選択に渡さない。モデルの固定指定はベンチマークより優先する。

### フォールバック

利用上限、過負荷などで応答開始前に失敗した場合、同じ行の別サービスを順に試す。
各モデルは1回のリクエストにつき1回まで。利用上限や過負荷のモデルは同じプロセス内で5分間候補から外す。
空回答やツール未実行の検出時は、待機時間を設けず同じ行の次の候補へ進む。
中断、権限エラー、出力開始後や今回のツール結果受信後の失敗では切り替えない。全候補の失敗時はエラーを返す。
重複実行を避けるため Pi 標準の再試行は無効にしている。

自動選択時には会話履歴、メモ、ツール結果が選択先や再試行先へ送られ、各サービスの利用枠を消費する。
送信先を限定するには新しいセッションで `/model` から個別モデルを選び、必要に応じて `--no-judge` も使う。
`node --test tests/pi-routing.test.mjs tests/pi-cli-models.test.mjs` で外部に送信せずに選択と切り替えを確認できる。

## 画像・動画の編集

`make setup-pi` は Homebrew で ImageMagick と FFmpeg（ffprobe を含む）を導入する。
Pi を再起動し、素材のあるディレクトリで次のように依頼する。

- 「image_edit で photo.jpg の左上から横 800、縦 600 を切り抜き、幅 400 の cover.webp にして」
- 「video_edit で movie.mov の 10 秒目から 15 秒間を切り出し、音声なしの幅 1280 の clip.mp4 にして」

既存のファイルには上書きしない。出力先は既存のディレクトリで新しいファイル名を指定する。
メディア処理はローカルで行う。クラウドモデルを選ぶと、依頼文やファイル名、ツールの結果は
そのモデルに渡る。ツールは素材のバイナリをモデルに返さない。定期ジョブでは利用できない。

- `image_edit` は JPEG、PNG、WebP、HEIC、AVIF、TIFF の先頭画像を扱う。
  切り抜き、時計回りの回転、縦横比を維持したリサイズの順に適用する。出力形式は拡張子で指定する。
- `video_edit` は MP4、MOV、M4V、MKV、WebM を読み込み、MP4、MOV、MKV に書き出す。
  先頭の映像を H.264、音声は先頭の 1 トラックを AAC に再エンコードする。寸法は偶数で指定する。
  `crf` は既定値 23。数値を下げると画質が上がる。1 回の処理上限は 30 分。

`node --test tests/pi-media.test.mjs` でテスト素材を生成し、変換結果と上書き防止を確認できる。

## 画像・動画のローカル生成

Apple Silicon Mac で aqua の uv を用意してから `make setup-pi` を実行し、Pi を再起動する。
Ansible が `~/.local/share/pi-media` に専用 Python 環境と [Apple MLX の Wan 実装](https://github.com/ml-explore/mlx-examples/tree/main/video/wan2.1) を配置する。
モデルは各ツール初回使用時に Hugging Face から `~/.cache/huggingface/hub` に取得する。合計約24 GB の空き容量に加え、実行時のメモリに余裕が必要。

- `image_generate` は Z-Image Turbo 4bit で PNG を生成する。既定は 1024×1024、9 ステップ。
- `video_generate` は Wan 2.1 T2V 1.3B で無音 MP4 を生成する。既定は 832×480、16 fps、49 フレーム、30 ステップ。

例「夕焼けの海を sunset.png に生成して」「海の波が動く短い動画を waves.mp4 に生成して」。
幅と高さは16の倍数、動画のフレーム数は 4n+1 で指定する。既存ファイルは上書きしない。
生成処理はローカルで行う。Pi の会話には選択中のモデルが使われる。


## ローカルの Qwen

Homebrew 版 llama.cpp を使う。モデルは自動ダウンロードしない。
次の構成で GGUF を配置して `make setup-pi` を実行する。

```text
~/.local/share/llama.cpp/models/
├── Qwen3.8-Flash-Next-UD-IQ4_XS-00001-of-00003.gguf
├── Qwen3.8-Flash-Next-UD-IQ4_XS-00002-of-00003.gguf
├── Qwen3.8-Flash-Next-UD-IQ4_XS-00003-of-00003.gguf
└── assets/
    ├── mmproj-Qwen3.8-Flash-Next-BF16.gguf
    └── mtp-Qwen3.8-Flash-Next-ggml-org-Q8_0.gguf
```

5 ファイルが揃うと、macOS の LaunchAgent `local.pi.qwen` がログイン時に
`127.0.0.1:55130` でルーターを起動する。モデルは最初のリクエストで読み込む。
メモリ使用量が大きいため、マシンに合わせてコンテキスト長とプリセットを調整する。
API キーは初回に `~/.local/share/llama.cpp/api-key` に生成し、Pi が実行時に読み込む。
ローカルモデルを用意しない場合は、下記の CLI を指定して起動する。

```sh
launchctl print "gui/$(id -u)/local.pi.qwen"
pi --model llama-local/Qwen3.8-Flash-Next-UD-IQ4_XS --no-session --no-tools -p 'OK とだけ返して'
tail ~/.local/share/llama.cpp/server.log
```

## 各 CLI の利用

使いたいサービスの公式 CLI をインストールし、各 CLI でログインしておく。
Pi の `/model` で選択するか、起動時に指定する。

```sh
pi --model local-cli/claude-code
pi --model local-cli/codex
pi --model local-cli/devin-swe-2-1
pi --model local-cli/gemini-4-neon-high
```

Devin は `devin models list --format json` の全系列・全バリエーションに対応する。
Pi ではモデル ID の先頭に `devin-` を付ける。従来の `devin-swe-2-1` も引き続き使える。
推論の強さや速度、Fusion の組み合わせはモデル ID で選ぶ。

Antigravity CLI の `agy models` にある Gemini 系はそのままの ID で選択する。
同じ一覧にある Claude 系などは、Claude Code と区別するため `agy-` を付ける。

```sh
pi --list-models devin-swe
pi --model local-cli/devin-swe-2-1-low
pi --model local-cli/gemini-4-carbon-low
pi --model local-cli/agy-claude-sonnet-5-5-medium
```

各 CLI のモデルには有料の選択肢も含まれる。利用前に各サービスの料金と契約を確認する。

`local-cli/claude-code` と `local-cli/codex` は各 CLI の既定モデルを使う。
個別モデルは `pi --list-models local-cli` で確認できる。例えば以下のように指定する。

```sh
pi --model local-cli/claude-sonnet-5-5
pi --model local-cli/codex-gpt-6.2-sol
```

Claude Code の初期化応答、Codex の `model/list`、Devin と Antigravity のモデル一覧を取得し、各一覧を1時間キャッシュする。
ログイン先を変更したら `PI_REFRESH_MODELS=1 pi --list-models local-cli` を実行し、Pi で `/reload` する。
取得に失敗した場合やオフライン時には前回の一覧を使う。
Codex の非表示モデルは表示名に `(hidden)` が付く。用途限定モデルを含むため、
一覧にあっても会話に使えるとは限らない。Devin がコンテキスト上限を返す場合はその値を使い、その他は128Kを使う。
モデル一覧への登録だけではログイン状態は確認できない。

各ターンで Pi のシステム指示、会話履歴、ツール定義と実行結果が選択したサービスに送られる。
ローカルの会話を送信したくない場合は、新規セッションでモデルを選ぶ。
認証と利用枠、履歴の保存は各 CLI の設定に従う。Pi の料金表示は実際の課金額を表さない。

CLI は一時ディレクトリで起動する。Codex は app-server の dynamicTools を使う。
Claude Code は stream-json、Devin と Antigravity は ACP 経由で、一時的なローカル MCP
サーバーに接続する。サーバーは登録済みツールのリクエストを1件だけ受け取り、承認と実行を Pi に渡す。
直前と同一の呼び出しは停止するため、再確認が必要な場合は結果を確認して新しい依頼を送る。

通常の回答は冒頭を短く保留してからストリーミングする。ツール有効時に操作依頼と判定した回答は
検証が終わってから表示する。ツール結果のない完了報告やアクセス不能の回答をローカルで検出する。
Jev 有効時は直近の依頼、回答、最大8件のツール結果の抜粋を判定用に送信する。
秘密情報らしい行を除外するが、機密情報を完全に検出できる保証はない。
`--no-judge`、オフライン、キー未設定、判定タイムアウト時はローカル判定のみ。
判定には誤検知や見落としがあり、手動指定したモデルでは自動切り替えを行わない。

動作確認には、空のディレクトリにテスト用のファイルを作り、
各モデルで `pi --no-session --model local-cli/codex --tools read -p 'read で test.txt を読み、中身だけ返して'`
のモデル名を切り替えて内容を照合する。


## pi-autoresearch

`make setup-pi` はロックファイルで固定した pi-autoresearch と関連スキルをインストールする。
作業ツリーがクリーンな検証用リポジトリで `/autoresearch help` を確認し、
`/autoresearch:create` で測定指標、検査、反復上限を設定する。
`/autoresearch 改善する内容` は変更と計測を繰り返し、改善した変更を Git に記録して悪化した変更を戻す。
`/autoresearch pause` で停止、`/autoresearch resume` で再開する。結果を確認し `/autoresearch:finalize` でまとめる。
未保存の編集があるディレクトリでは実行しない。

## 長期記憶と教訓

- `/remember 内容` で現在の作業ディレクトリにメモを保存する。
- `/notes` で一覧を確認し、`/forget ID` で削除する。
- Pi が訂正や試行錯誤から得た教訓を `learn_lesson` で提案したら、保存前に内容を確認する。
  モデルの重みは変更しない。

メモは `~/.pi/agent/memory/` に平文で保存され、同じディレクトリで最新20件が
毎回のシステム指示に追加される。クラウドモデルにも渡るので、秘密情報は保存しない。

## サービス連携

`workspace_read` ツールを指定し、「Gmail で is:unread を検索」「明日のカレンダーを確認」
のように依頼する。検索結果は先頭ページのみで、長い本文は途中で切り詰める。
認証ファイルは `~/.pi/agent/private/`（ディレクトリ 0700、ファイル 0600）に保管し、
リポジトリには含めない。

| サービス | 対応範囲 | 認証 |
|---|---|---|
| Notion | 共有済みページのタイトル検索、子ブロックの取得 | `NOTION_API_KEY` または `notion-token` |
| Gmail | 検索、メッセージのテキスト取得 | `google.json` |
| Calendar | 期間・キーワードによる予定一覧 | `google.json` |
| Drive | ファイル名検索、メタデータと Google Docs の本文取得 | `google.json` |
| GitHub | Issue・PR 検索と本文取得 | `gh auth login` |
| Slack | チャンネル一覧、履歴、ユーザートークンでの検索、確認後の投稿・本人のメッセージ編集 | `SLACK_BOT_TOKEN`、`SLACK_USER_TOKEN` または `slack-token` |

`google.json` は Google OAuth の `client_id`、`client_secret`、`refresh_token`
を含む JSON。Gmail、Calendar、Drive、Docs の操作に応じた OAuth 権限が必要。
定期実行にはファイル認証を推奨する。

### Slack のユーザー OAuth

1. [Slack Apps](https://api.slack.com/apps) で対象ワークスペースのアプリを作成し、OAuth & Permissions の **User Token Scopes** に必要な権限を追加する。公開チャンネルの一覧には `channels:read`、履歴には `channels:history`、検索には `search:read`、投稿・編集には `chat:write` が必要。非公開チャンネルの履歴には `groups:history` も必要。
2. Install to Workspace（権限変更後は再インストール）で承認する。管理者の承認が必要な場合がある。
3. User OAuth Token を `~/.zshrc.local` の `SLACK_USER_TOKEN` として export するか、`~/.pi/agent/private/slack-token` に保存する。ファイルは権限 600 にし、リポジトリやチャットには貼らない。
4. 新しいターミナルで Pi を起動し、`/slack-status` で接続先とユーザーを確認する。`workspace_read` で検索し、対象のチャンネル ID とメッセージの ts を指定して `slack_edit` で本文を置き換える。確認画面で承認するまで変更しない。

検索・編集はユーザー、投稿は Bot の環境変数を優先し、ファイルは両方の環境変数が未設定の場合に使用する。
[編集できるのは認証した本人または Bot 自身の投稿のみ](https://docs.slack.dev/reference/methods/chat.update/)。トークンの自動更新は行わない。
外部データをクラウドモデルに渡したくない場合は、新しい Qwen セッションを使う。

### GitHub の Issue・PR テンプレート

作成を依頼すると、Pi は `github_templates` で対象リポジトリの GitHub 上のテンプレートを調べ、
`workspace_write` で作成する。複数ある場合は用途に合うファイル名を `template` に指定する。
作成直前にも再取得し、Markdown の見出しとチェック項目が元の順番で残っているかを検証する。
チェック状態は変更できる。見出しもチェック項目もない場合は元の本文の各行を照合する。
取得失敗、未選択、本文がひな形のままの場合は送信しない。テンプレートがない場合は自由形式で作成できる。
YAML の Issue Forms は GitHub の画面を利用する。

検証の対象は GitHub API が返すテンプレートと `.github/ISSUE_TEMPLATE` のフォーム。
記入内容の正確性は確認画面で確認する。Pi の bash で一般的な `gh issue create` と
`gh pr create` も抑止するが、外部の CLI、別の MCP や直接の API 呼び出しまでは強制できない。
`node --test tests/pi-templates.test.mjs` は実際に投稿せずに検証する。

### GitHub の画像添付

Issue・PR の作成、本文編集、コメントへの新しい画像は `workspace_write` の `attachments` にローカルファイルのパスを指定する。
確認画面には送信するファイルの絶対パスが表示され、承認後に GitHub CLI の `--attach` で送信する。
PNG、JPEG、GIF、WebP を1回50枚まで指定できる。パスに `#` を含むファイルとシンボリックリンクは使用できない。

本文の該当箇所に `![変更後](./after.png)` を置き、`attachments` に `./after.png` を含めると、
GitHub CLI がアップロード先に置換する。指定位置がない場合は末尾に追加する。
既存の本文に追記だけするには `github_update_issue` に `repo`、`id`、`attachments` を渡し、`text` を省略する。
Issue と PR は自動判別する。明示的にコメントを依頼された場合は `github_comment` を使う。

外部画像の新規埋め込みは拒否する。既存画像の参照は変更せず保持できる。
`--attach` に対応する gh が必要で、失敗時に別の方法で再送しない。部分成功の場合は投稿先を確認してから不足分だけを追加する。
`node --test tests/pi-github-images.test.mjs` で模擬 CLI に対する動作を確認できる。
この制御は Pi の専用ツールに適用され、別ツールや外部からの直接投稿には適用されない。

### UI 変更のスクリーンショット

UI が変わる場合は変更後のアプリを起動し、対象画面ごとに `pr_screenshot` を実行する。
ローカルのプレビュー URL を渡すと Chrome が一時プロファイルで撮影する。認証が必要な画面や
デスクトップアプリでは URL を省略し、macOS の範囲選択で撮影する。画面収録の許可が必要な場合がある。
画像は OS の一時ディレクトリに保存される。表示内容と機密情報の写り込みを確認してから、
`uiChanged: true`、撮影したファイルの絶対パスを `attachments` に指定し、
返された Markdown を PR 本文の該当箇所に入れる。コメントや外部リンクでは代用できない。

作成時に GitHub で base と head を比較する。UI 関連のパスや描画コードを検出した場合、
差分一覧が取得上限に達した場合、または `uiChanged: true` の場合は、同じセッション・作業ディレクトリで
撮影した未変更の画像を本文に最低1枚必要とする。取得エラー時は送信しない。本文編集では既存の
添付画像を維持できる。撮影した画像の送信後は GitHub から本文を読み直し、画像の埋め込みを検査する。
確認に失敗した場合は既存 PR を調べ、作成し直さない。

既存ルールと `uiChanged` で UI 変更が確定しない場合、`typesafe/jev-latest` にも判定を依頼する。
サーバー側の表示文言や並び順などの変更を補足するため、ファイル名と追加・削除行を TypeSafe に送信する。
認証情報を含みそうな行は伏せるが、すべての機密情報の除去は保証できない。
送信を避ける場合は `pi --no-judge` を使う。外部判定を無効化した場合、オフライン時は、既存のルールだけで判定する。

Jev は既存ルールで必須になった撮影を解除できない。Jev 有効時に API キーがない場合、
通信エラー、不正な回答、機密ファイル、パッチの欠落、送信対象が24,000文字を超えた場合も撮影を必須とする。
判定には誤りがあり、
画像が該当画面かどうかや全画面の網羅性は機械的には保証できない。
`node --test tests/pi-screenshots.test.mjs` で検証できる。

### 書き込み

Pi に `workspace_write` で操作するよう依頼する。実行前に対象と内容を確認し、承認した場合だけ
リクエストを送る。確認画面のない実行環境や定期ジョブでは使えない。
一覧のアクションは外部サービスの権限がある範囲で利用できる。

| サービス | アクション |
|---|---|
| Notion | 子ページ作成 `notion_create`、段落追記 `notion_append`、段落置換 `notion_update_paragraph` |
| Gmail | プレーンテキストの下書き `gmail_draft`、送信 `gmail_send` |
| Calendar | 予定作成 `calendar_create`、更新 `calendar_update`。開始・終了はタイムゾーン付き RFC3339 |
| Drive | テキスト作成 `drive_create_text`、フォルダ作成 `drive_create_folder`、名前変更 `drive_rename`、Google Docs 追記 `docs_append` |
| GitHub | Issue 作成 `github_create_issue`、Issue・PR のタイトル・本文更新 `github_update_issue`、コメント `github_comment`、PR 作成 `github_create_pr` |

削除やマージは含めない。通信が途切れた場合は重複送信を避けるため、再試行前に反映状況を確認する。
外部への書き込みを伴わないテストは `node --test tests/pi-workspace.test.mjs` で実行する。

## Automation（Webhook・Cron）

`ansible/files/pi/automation/config.json` を編集し、`make setup-pi` で反映する。
macOS のログイン中は LaunchAgent `local.pi.automation` が常駐する。Pi の画面を開いておく必要はない。
起動中の Pi では初回のみ `/reload` する。既存の `/schedule` は別管理で、同じ予定を両方に登録すると二重に動く。

```text
/automation list
/automation run ping
/automation history
/automation history summarize
/automation result 実行ID
/automation retry 実行ID
```

初期状態では `ping`（疎通確認）と `summarize`（JSON の日本語要約）が有効。いずれもローカル Qwen を使う。
以下をターミナルで実行し、返された `id` を Pi の `/automation result` に渡す。

```sh
printf 'Authorization: Bearer %s\n' "$(cat ~/.pi/agent/automation/token)" |
  curl -fsS -H @- -H 'Content-Type: application/json' \
    --data '{"text":"次の打ち合わせは木曜日の午前10時に変更されました。"}' \
    http://127.0.0.1:55131/hooks/summarize
```

- `POST /hooks/イベント名` はループバック限定。初回に自動生成する共通 Bearer トークンは Git 管理外。
  JSON は 32 KiB まで。受理は 202、認証失敗は 401、未登録・無効は 404、満杯は 429。
  外部 SaaS から直接は届かない。外部イベントには送信元の署名検証を行う中継が必要。
- `events` に小文字英数字・ハイフン・下線の名前で追加する。必須項目は `model`（Pi の provider/model）と
  `prompt`。`webhook: true` と `cron` は併用可能。時刻は Mac のローカル時刻で、Croner（MIT）の5フィールド式。
  `agenda` は平日 08:30 の例で、Google の認証とモデルを確認してから `enabled` を true にする。
  スリープ・ログアウト中の予定の遡及実行は保証しない。launchd は `~/.zshrc.local` を読み込まない。
- 実行ごとに独立した Pi プロセスを `--no-session` で起動し、会話は引き継がない。
  `skills: ["example"]` で `~/.pi/agent/skills/example/SKILL.md` の本文を指示に含める。
  付属スクリプトは自動実行しない。`workspaceRead: true` で `workspace_read` を許可する。
  `mcp: ["mcp__demo__lookup"]` で Pi のユーザー設定 `~/.pi/agent/mcp.json` を共用する。
  対象ツールは `exposure: "direct"` にする。MCP 有効時は Pi が他の有効なサーバーにも接続し得るが、
  呼び出しは列挙したツールに限定する。無人実行には読み取り専用ツールを推奨。書き込みは再試行で重複し得る。
- `concurrency` は全イベント合計で 1〜8（初期値2）、実行中を含め最大50件。1回の制限は15分。
  `retries` は追加試行 0〜5 回（省略時0）。10秒、20秒、40秒と待機を延ばす。
  再起動時には未着手・再試行待ちを復元する。実行中だったものは `interrupted` とし、
  `failed` と同様に手動で再試行できる。定義が変わった場合は以前のデータを再送しない。
- `~/.pi/agent/automation/runs.json` に終了済み100件と未完了分を保存し、履歴表示は直近20件。
  入力 JSON はマスク後に保存し、成功時に削除する。結果はマスク後の先頭16,000文字。
  検出できない機密情報を含む場合があるので、秘密情報をイベントに入れない。

検証は `npm ci --prefix ansible/files/pi/automation --ignore-scripts` の後に
`node --test tests/pi-automation.test.mjs` を実行する。Pi CLI を使用し、モデルと MCP はローカルのテスト用サーバーに接続する。

## 毎日の定期実行

Pi の対話画面から操作する。時刻は Mac のローカル時刻。ログイン中の launchd が
ローカル Qwen を起動し、完了時に macOS に通知する。対話セッションの記憶や履歴は含めない。
ジョブは `workspace_read` のみ利用でき、シェルやファイル編集は利用できない。

```text
/schedule add agenda 08:30 今日のカレンダーを確認して要約して
/schedule list
/schedule run agenda
/schedule result agenda
/schedule remove agenda
```

登録時に時刻の後ろに `--slack C12345678` を付けると、そのチャンネルに結果の先頭3900文字を
毎回自動投稿する。機密情報の扱いと宛先を確認してから登録する。通常はローカル保存のみ。
ジョブ定義と最新の結果は `~/.pi/agent/jobs/` に保存する。ジョブを削除しても最新結果の
テキストファイルは残る。過去に停止したジョブは復元しない。

## ステータス行

`make setup-pi` を実行して `pi` を再起動すると、入力欄の上にモデル、
推論レベル、作業ディレクトリ、Git ブランチ、コンテキスト使用量、キャッシュ読み取り、
料金が並ぶ。アイコンには Nerd Font を使う。Git の件数はステージ済み、未ステージ、
未追跡の順。Git 管理外ではブランチを省略する。


モデル名の先頭には接続先のアイコンを表示する。`/model` で切り替えると、Claude Code は
Claude、Codex は OpenAI、Gemini / Antigravity は星、Devin とローカル Qwen は
それぞれの単色ロゴに変わる。Devin 経由の Claude は Devin のロゴになる。未登録の接続先はチップで表示する。
Claude と OpenAI のロゴには両方のグリフを収録した Nerd Font が必要。

`make setup-pi` で macOS の `~/Library/Fonts/` に補助フォント Pi Provider Logos を入れる。
[LobeHub の Devin](https://lobehub.com/icons/devin) と [Qwen](https://lobehub.com/icons/qwen)
の SVG から生成した 2 文字（U+F6F0、U+F6F1）だけを含む。ライセンスは
[MIT](../ansible/files/pi/icons/LICENSE)。文字が□になる場合はターミナルを再起動する。
Ghostty での確認には次のコマンドを使う。両方に Pi Provider Logos と表示されればよい。

```sh
/Applications/Ghostty.app/Contents/MacOS/ghostty +show-face --string=$'\uf6f0\uf6f1'
```

フォントの再生成が必要な場合のみ、リポジトリのルートから以下を実行する。

```sh
cd ansible/files/pi/icons
tmp=$(mktemp -d)
cp build.py LICENSE "$tmp/"
(
  cd "$tmp" || exit 1
  npm pack --ignore-scripts @lobehub/icons-static-svg@1.107.0
  tar xzf lobehub-icons-static-svg-1.107.0.tgz
  uv run --no-project --with fonttools==4.69.1 --with skia-pathops==0.9.2 python build.py
) && cp "$tmp/PiProviderLogos.ttf" .
```

## 検証

```sh
node --test tests/pi-*.test.mjs
actionlint
ansible-playbook -i localhost, -c local ansible/main.yml --tags pi --check
```

空のディレクトリで数値を書いたファイルを用意し、モデルごとに read で値を確認する。
並列実行は別々のファイルを子に読ませ、Herdr と親の結果を照合する。外部への書き込みテストは不要。
