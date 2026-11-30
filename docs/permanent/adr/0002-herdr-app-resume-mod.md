# 0002. claude-resume を Herdr.app mod として JS で再実装する

- Status: accepted
- Date: 2026-11-16
- Decider: 開発者（本人）

## Context

claude-resume は Python 製の CLI で、`--web` を付けるとブラウザ UI が起動する。この UI では、Claude CLI の過去セッション（`~/.claude/projects/**/*.jsonl`）について次のことができる。

- キーワード検索・直近一覧・会話詳細
- Claude による要約
- 未完了の検出と AI トリアージ
- PR マージ状態の判定
- ターミナルや Herdr で会話を開く（ADR 0001）

利用者がデスクトップ版の Herdr.app に移りつつあり、Python 版を使っていない人にも同じ機能を届けたい。Herdr.app には mod の仕組みがあり、`~/.config/herdr-app/mods/<name>/` にフォルダを置くだけで UI 部品を追加できる。herdr.dev/mods を通じた共有もできる。

mod の前提と制約（Herdr.app 同梱の `AGENTS.md` / `herdr.d.ts` より）:

- mod は gpui-kit（ネイティブ GPU UI）を記述する JavaScript で書く。HTML・CSS・WebView・Node API・`setTimeout` は使えない。そのため Web 版の HTML/JS フロントはそのまま流用できない
- `exec(cmd, args, { on: machine })` で、herdr-core 経由で別マシン（WSL 等）のコマンドを実行できる（timeout は最大 10 分）。`readTextFile(path, { on })` と `fetch` も使える
- 会話を開く処理は、mod 内から `run("tab.new" | "space.new", { argv, ... })` を直接呼べる
- 開発者の WSL 環境では `~/.claude/projects` が 747 ファイル・848MB ある（2026-11-16 時点）。mod は Windows 側で動くので、別マシンの全文を毎回取り寄せる方式は重くなるおそれがある

## Decision

1. claude-resume Web 版相当の機能を Herdr.app mod として **JavaScript で全面再実装する**。Python 版の有無に関係なく、Herdr.app だけで導入できることを目的とする
2. 移植範囲は「移植できるところまで全て」とする。対象はキーワード検索、直近一覧、会話詳細、Herdr.app で開く、Claude 要約、未完了検出と AI トリアージ、PR マージ判定
3. 読み込み対象は **接続中の全マシン**（`machines()`）の `~/.claude`。結果は横断して表示し、会話は **そのセッションがあるマシンの Space** で開く
4. 置き場所は当面このリポジトリ内の `herdr-mod/claude-resume/` とする。herdr.dev/mods への公開（公開 GitHub リポジトリ + topic `herdr-mod`）は後で判断する
5. Python 版 claude-resume は残し、併存させる

却下した案:

- **A. 既存 Web 版の HTTP API を mod から `fetch` する** — Python 版とサーバの常駐が前提になり、「Herdr.app だけで導入」という目的を満たさない
- **B. Python CLI に JSON 出力を足し、mod から `exec` で呼ぶ** — サーバ常駐は不要になるが、Python 版のインストールが必須のまま
- **Python 版を凍結する** — 現に使っている CLI・Web 版の利用を止める理由がない

## Consequences

- 検索・未完了判定などのロジックが Python 版と JS 版で二重になる。片方を直したときに、もう片方の挙動がずれることがある
- Web 版の UI は gpui-kit で作り直しになる。画面の作り方は Web 版と一致しない
- 別マシンのセッションを読む方式（`readTextFile` で全文転送するか、`exec` でマシン側の OS 標準ツールを使って絞り込むか）は、spec の段階で試作して速度を測ってから決める。この方式によっては、Windows のみの環境など、マシンごとに使えるツールの差を吸収する必要が出る
- Claude 要約・AI トリアージはマシン上の `claude` CLI に、PR マージ判定は `gh` に依存する。これらが無いマシンでは該当機能だけ使えない
- 開く処理は mod 内の `run()` で完結する。そのため ADR 0001 の `herdr-app.exe` CLI 経由の起動処理は mod 版では使わない（Python 版では引き続き使う）
- 社外へ公開する場合は社内確認を経る。公開時には `RECIPE.md` と `preview.png` を用意する

## Changelog

- 2026-11-16: 初版（accepted）
