# Pi Agent

Node.js、npm、Ansible を用意し、リポジトリ直下で実行する。

```sh
make setup-pi
pi --version
pi list
pi
```

`@earendil-works/pi-coding-agent` 1.10.0 を `~/.local/share/pi-cli` にインストールし、
`~/.local/bin/pi` から直接起動する。`~/.local/bin` を PATH に含める。

## `pi install` で導入したプラグイン

2026-12-15 にリポジトリ直下で `pi list` を実行し、個人設定とこのリポジトリの設定を確認した。

| 対象 | 導入元（バージョン指定を含む） | 用途 | 再インストールコマンド |
|---|---|---|---|
| 個人 | `npm:@bytetrue/pi-web-search@0.6.1` | Web 検索・公開ページの本文取得 | `pi install npm:@bytetrue/pi-web-search@0.6.1` |
| このリポジトリ | なし | — | — |

`pi install`、`pi remove`、バージョン指定の変更後は、リポジトリ直下で `pi list` を実行し、
確認日と表を手動で更新する。パッケージごとに1行使い、このリポジトリ限定のコマンドには
`--local` も記載する。認証情報や端末固有の絶対パスは記録しない。

### Web 検索とページ取得

別の端末では `make setup-pi` の後に表の再インストールコマンドを実行する。
起動中の Pi では `/reload` で読み込む。パッケージ本体は個人環境にインストールされる。

- `web_search` は既定で Exa MCP の無料枠を使う。API キーは不要。検索語は外部に送信されるため、機密情報を含めない。
- `web_fetch` は公開 HTTP(S) ページを直接取得して本文を抽出する。
- `/web` で検索サービスを変更できる。`/web --show` で現在の設定を確認できる。

動作確認には「`web_search` で Pi の拡張機能の公式ドキュメントを検索し、
`web_fetch` でそのページを読んでタイトルを教えて」と依頼する。

### 独自拡張

以下の独自拡張は `make setup-pi` で配置するため、上の一覧には含めない。

- `pi-cli.js` は Claude Code と Devin の CLI に接続する。各 CLI にログインしておく。
- `pi-adaptive.js` は 自動選択モデル `local-cli/adaptive` を登録し、Jev で接続先を選ぶ。
- `pi-status.js` はステータス行を表示する。

## モデル

初期選択は `local-cli/adaptive`。Codex と Gemini は Pi 内でそれぞれ
`/login openai-codex` と `/login google-ai-ultra` を実行する。
ローカル Qwen は Pi 標準の `models.json` で接続する。これら3つは `pi-cli.js` なしでも使える。
Claude と Devin は各 CLI のログイン先の利用条件・上限が適用される。Devin Teams の共有クレジットなど、
契約によっては追加料金が発生する。

`pi --list-models` で一覧を確認し、`/model` で固定できる。
Claude と Devin の一覧取得に失敗した場合はキャッシュを使う。再取得するには `PI_REFRESH_MODELS=1 pi` を実行する。

```sh
pi --model local-cli/claude-code
pi --model local-cli/devin-swe-2-1
pi --model openai-codex/gpt-6.2-sol
pi --model google-ai-ultra/gemini-4-neon
pi --model llama-local/Qwen3.8-Flash-Next-UD-IQ4_XS
```

## 自動選択の判断

`~/.zshrc.local` などで `TYPESAFE_API_KEY` を export する。
Jev は依頼の難易度と作業の種類から候補を選ぶ。判定には次の情報を使う。

- 最新の依頼から機密情報らしい行を取り除き、1,600文字を超える場合は先頭と末尾を約800文字ずつ送る。
- 直近の完了した2ターンから、作業の種類、難易度、上位モデル限定のキーワードの有無を端末内で抽出する。
  過去の依頼本文、回答、ツール結果は判定に送らない。
- 推論レベル、候補の得意分野と順位、作業に対応する公開スコア、過去30日以内のローカル計測値（4点満点の正答数と所要時間）を送る。
  測定値のない項目は省略する。公開スコアは `workspace/benchmarks.js` の固定値で、別バージョンには流用しない。

「そのまま続けて」「修正して」などの短い継続依頼は、直前のモデルと難易度を維持する。
直前のモデルが利用できない場合やローカル Qwen の対象外になる場合は再選択する。
同じモデル名で複数の難易度があるため、応答には選択した候補の ID も記録する。
ツール実行後は同じモデルで続ける。

本番操作、削除、認証・権限、セキュリティ、レビュー、CI、マージ、デプロイなどは、
省略前の依頼全文からキーワードを検出し、候補を上位モデルに限定する。
上位候補がなければエラーを返す。キーワード判定は操作の許可や安全性の確認を行うものではない。

キー未設定、判定失敗、10秒のタイムアウト、`--no-judge` または `--offline` の場合は
ローカルのルールで選択する。固定モデルでは Jev を呼ばない。
`--offline` はモデル一覧の更新も省略するが、クラウド CLI との通信は止めない。

`adaptive` で応答開始前に利用上限（HTTP 429、クレジット不足など）に達すると、
同じ難易度の別サービスに順番に切り替える。上限に達したモデルは同じ Pi プロセスで5分間候補から外す。
切り替え時は Jev に再問い合わせせず、全候補が失敗したらエラーを返す。
固定モデル、認証失敗、中断、回答やツール呼び出しの出力開始後は切り替えない。
会話履歴やツール結果は選択先に送られる。選択先への独自の機密情報マスクや回答の照合は行わない。
新規セッションでは Pi 標準の `read`、`bash`、`edit`、`write` に加え、
`defaultTools` で `grep`、`find`、`ls` を有効にする。既存の個人設定に `defaultTools` があればそちらを優先する。

macOS で llama.cpp と Qwen のモデル一式が配置済みの場合は `local.pi.qwen` を起動する。
ローカルに限定する場合は新しいセッションで
`pi --model llama-local/Qwen3.8-Flash-Next-UD-IQ4_XS` を使う。
自動選択で Qwen を候補にするのは、計測条件を満たした短い翻訳や要約などに限る。

## ローカルでの選択精度の検証

`node --test tests/pi-routing.test.mjs` で外部通信なしの回帰テストを実行する。
`make eval-pi-routing` は現在のモデル一覧と計測値を使い、合成した日本語の依頼18件を評価する。
Jev の API を利用する。選択先のモデルやツールは実行しない。
難易度と許容するモデル系統を [評価スクリプト](../scripts/pi-routing-eval.mjs) に記載した。
不一致、Jev の判定失敗、継続時の不要な再判定は失敗扱いとする。回答品質は別途評価する。

## ステータス行

`make setup-pi` を実行して `pi` を再起動すると、入力欄の上にモデル、
推論レベル、作業ディレクトリ、Git ブランチ、コンテキスト使用量、キャッシュ読み取り、
料金が並ぶ。アイコンには Nerd Font を使う。Git の件数はステージ済み、未ステージ、
未追跡の順。Git 管理外ではブランチを省略する。

自動選択中は選択前に `Adaptive`、選択後に `Adaptive (gemini-4-neon)` のように表示する。
利用上限で切り替わると括弧内も更新する。固定時はモデル名だけを表示する。
モデル名の先頭には接続先のアイコンを表示する。未登録の接続先にはチップのアイコンを使う。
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

`pi --version` でバージョンを、`pi list` で追加パッケージを確認する。
次のコマンドで再適用時に変更がないことを確認する。

```sh
ansible-playbook -i localhost, -c local ansible/main.yml --tags pi --check -e "ansible_python_interpreter=$(command -v python3)"
```
