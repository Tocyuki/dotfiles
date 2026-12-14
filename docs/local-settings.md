# Git と Claude Code のローカル設定

端末専用の情報はホームディレクトリに保存する。以下のファイルはリポジトリへのリンクにしない。
新しい Mac では必要なものだけ別途移行する。ローカル設定がなくても共通設定だけで動作する。

## Git

共通の `.gitconfig` は `~/.gitconfig.local` を読み込む。ディレクトリ別にアドレスを切り替える例。

```gitconfig
[includeIf "gitdir:~/work/example/"]
  path = ~/.config/git/work.inc
```

`~/.config/git/work.inc` に `[user]` と `email = user@example.invalid` を設定する。
両ファイルは所有者だけが読み書きできるようにする。対象のリポジトリと対象外のリポジトリで
`git config --show-origin user.email` を確認する。

## Claude Code

共通の `.claude/settings.json` に `~/.config/dotfiles/claude.local.json` の値を再帰的にマージし、
`~/.claude/settings.json` を所有者のみ読み書き可能な通常ファイルとして生成する。
例えばローカルに追加するプラグインだけを指定できる。

```json
{
  "enabledPlugins": {
    "example@example-marketplace": true
  }
}
```

配列は置換し、最上位のキーに `null` を指定するとそのキーを除外する。
Claude Code が書き換えた内容のうち今後も残したい値は、再配置前にローカル設定へ転記する。
生成ファイルを変更する際は Ansible が以前のファイルをバックアップする。

`make dotfiles` で両方を反映する。Claude の設定だけを更新する場合は以下を実行する。

```sh
ansible-playbook -i localhost, -c local ansible/main.yml --tags local-settings
```
