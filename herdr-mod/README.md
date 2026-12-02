# claude-resume（Herdr.app mod）

過去の Claude Code の会話を探して、Herdr.app の中で再開するための mod です。Python 版 `claude-resume/`（ブラウザで開く Web UI）を、Herdr.app の画面として作り直したものです。

できること:

- **一覧**: 直近のセッションを新しい順に表示します。左で「今日」「今週」やプロジェクトで絞り込めます
- **検索**: 会話の本文と、実行したコマンド（`tool_use` の主な引数）をキーワードで探します。役割（User / AI / Tool）で絞り込めます
- **会話詳細**: Turn ごとの会話・思考・ツールの入出力を表示し、AI 要約を作れます
- **未完了**: やり残しの疑いがあるセッションを検出します。AI トリアージ（A: 中断・保留中 / B: 最終工程が残る / C: 未着手）と、PR のマージ状態の確認・一括完了ができます
- **開く・コピー**: そのセッションがあるマシンの Space で `claude --resume <session_id>` を起動するか、コマンドをコピーします

Herdr.app に接続しているマシン（WSL など）の `~/.claude` をそれぞれのマシン上で読みます。完了の記録（`~/.claude-resume-done.json`）は Python 版と共有します。

> 同梱の mod `hc-claude-resume`（hc の端末を復元したときに会話を再開する機能）とは別物です。

## 導入

WSL から実行します。Herdr.app を一度起動して、`~/.config/herdr-app/mods` ができている必要があります。

```sh
cd herdr-mod
sh install.sh
```

Windows 側の `C:\Users\<ユーザー>\.config\herdr-app\mods\claude-resume\` にコピーされます。開いている claude-resume のタブは、閉じて開き直すと新しい版になります。

### 開くキーの割り当て

mod は自動では開きません（`mod.json` の `place` は `none`）。`C:\Users\<ユーザー>\.config\herdr-app\keys.json` の `global` に、次の 1 行を足してください。

```json
"ctrl-shift-r": {"command": "tab.new", "args": {"mod": "claude-resume"}}
```

- `ctrl-shift-r` は、2026-11-18 時点の既定の `keys.json` では使われていません。ほかのキーにしてもかまいません
- `keys.json` を一度でも編集すると、以後の Herdr.app の更新で既定のキーが自動では足されなくなります（新しい既定のキーは手で足す必要があります）
- `keys.json` はこの mod が自動で書き換えることはありません

### サイドバーから開く（任意）

`install.sh` は、左サイドバーに「過去の会話」の 1 行を出す mod `claude-resume-button` も入れます。押すと、専用の Space「過去の会話」へ移って claude-resume を表示します。専用の Space が無ければ、WSL など（この PC 以外）の最初のマシンに作ります。どの Space から押しても同じ場所に開くので、claude-resume のタブがあちこちに増えることはありません。

行はレイアウトに足したときだけ出ます。`install.sh` はレイアウトを書き換えないので、使っているレイアウト（`C:\Users\<ユーザー>\.config\herdr-app\layouts\` の中。例: `main-edited.json`）を開き、`"id": "sidebar"` の `children` で、`"id": "sidebar-footer"` の前に次の 1 項目を足してください。保存するとすぐ出ます。

```json
{ "id": "claude-resume-button", "type": "block", "content": { "mod": "claude-resume-button" }, "size": { "px": 34 } }
```

- 同梱のレイアウト（`main.json` など）に足しても、Herdr.app の起動時に元へ戻ります。設定画面でレイアウトを複製した自分のレイアウトに足してください
- サイドバーの構成が違うレイアウトでは、`sidebar` の中の好きな位置に足してかまいません

## 使い方

| 操作 | キー・ボタン |
|---|---|
| 表示の切り替え | 上部の「一覧」「検索」「未完了」 |
| 選択を動かす | ↑ ↓ |
| 会話詳細を開く | Enter またはクリック |
| 詳細から戻る | Esc または「← 戻る」 |
| 検索する | 入力欄で Enter（入力欄から一覧の選択に戻るときは Esc） |

- 未完了の表示は、初めて開いたときに走査します。右上の「再走査」でやり直せます
- 思考と長いツールの入出力は畳まれています。クリックで開閉します
- マシンが 2 台以上あるときは、マシン名を表示します（この PC は「この PC」）

## Python 版との違い

| 項目 | Python 版 | この mod |
|---|---|---|
| 検索対象 | 本文だけ | 本文に加えて、実行したコマンドも探す |
| 読み込むフォルダ | `~/.claude-resume.json` の `dirs` | 各マシンの `~/.claude` 固定（各マシン上で読む） |
| メッセージ数 | 全行を解析して数える | マシン側で数えた概数 |
| 要約・トリアージ・PR 判定の保存先 | ブラウザの localStorage など | この PC の `.config\herdr-app\data\claude-resume\` |
| 開く手段 | ターミナル / Herdr / Herdr.app | Herdr.app とコピーだけ |
| 完了の解除・`--strict` | 解除は画面に無い。`--strict` は起動時の指定 | どちらも画面に無い（`strict` は常に false） |

詳しくは `docs/work/herdr-app-resume-mod/spec.md` の §5 を参照してください（作業記録として残しています）。

## 制約

- この PC（Windows）の履歴は読みません（上部に灰色で「この PC（Windows）は対象外です（WSL のみ対応）」と出ます）。WSL のほか、Herdr.app につないだ Linux・macOS のマシンも読めます
- Herdr.app の制約に合わせて、次のようにしています（詳しくは spec の N-7・N-8）
  - Herdr.app は、mod の処理がホストへ戻らずに約 0.5 秒続くと黙って止めます。重い処理は約 0.1 秒ごとに区切り、読み込みには上限時間を設けています
  - WSL などのマシンへのコマンドは、出力が 1 回 6 MiB まで、引数が合計約 32,000 文字までです。取得は 5 MiB ずつに分け、長いプロンプトはマシン側の一時ファイルを経由して `claude` に渡します

## 開発

```sh
cd herdr-mod
npm test                 # lib の自動テスト（Node の node:test）
sh tests/check-mod.sh    # herdr-app check で mod を 1 回読み込む
```

- `claude-resume/lib/` は herdr・gpui を import しない純粋な ES モジュールで、Node でテストします。画面（`main.js`・`ui/`）は実機で確かめます
- 構成・Herdr.app の制約・実機での確かめ方は `docs/permanent/reference/herdr-app-resume-mod.md` にまとめています。設計判断は `docs/permanent/adr/` の 0002〜0005 です
- 開発時の仕様・設計・テスト計画は `docs/work/herdr-app-resume-mod/`（作業記録）にあります
