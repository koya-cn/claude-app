# claude-resume を開くサイドバーの行 仕様

- Status: approved（2026-11-30）
- Date: 2026-11-30

## 1. 目的と範囲

今の claude-resume mod は、`keys.json` に足したキー（`ctrl-shift-r`）でしか開けない。導入したあと、Herdr.app の画面からマウスでいつでも開けるように、左サイドバーに「過去の会話」の 1 行を足す。

決定の経緯（2026-11-30、利用者）:

- 入口の候補は、コマンドパレットの項目・画面の端に浮かぶボタン（floating block）・左サイドバーの行・ステータスバーのボタン・右パネル
- 浮かぶボタンを試作で表示したあと、ターミナルに重ならない形として、左サイドバーの行を試作で確かめて選んだ
- コマンドパレットの項目は足さない（パレットもキーで開くので、既存のキーで足りる）

範囲外: コマンドパレット、浮かぶボタン、ステータスバー、右パネル、タブの「+」メニューやサイドバー下部のメニュー（同梱の mod で、変えても起動時に元へ戻る）、`keys.json` の変更。

## 2. 要件

### 行の mod

- L-1 行用の mod `claude-resume-button` を新しく足す（`herdr-mod/claude-resume-button/`）。`mod.json` は `{"place": "none"}`（実機）
- L-2 行を押すと、専用の Space「過去の会話」で claude-resume を開く。作業中の Space ごとに claude-resume のタブが増えないようにするため（2026-11-30 利用者の決定。自動: 呼ぶコマンドの順を偽の herdr でテストする。実機: 押したときの動き）
  - 専用の Space は、名前が「過去の会話」で、名前を付けた（`named` が true）Space。マシンは問わない。複数あれば `spaces()` の順で最初のもの
  - 専用の Space があるとき: `space.select` でそこへ移る。その Space に claude-resume のタブ（`mod` が `"claude-resume"` のペインを含むタブ）があれば、`index` がいちばん小さいものを `tab.select` する。無ければ `tab.new {space, mod: "claude-resume", name: "claude-resume"}` で開く
  - 専用の Space が無いとき: `space.new {name: "過去の会話", machine, folder: ""}` で作る。`folder` を省くと、押したときに表示していたターミナルのフォルダを引き継ぎ、サイドバーにそのリポジトリとブランチが出てしまう。空文字はそのマシンのホーム（2026-11-30 実機。`~` は展開されずシェルが起動しない）。`machine` は、`machines()` のうち「この PC」（`null`）以外で `layout` が `unavailable` でない最初のマシン（この PC の履歴は読まないので、履歴を読むマシンの側に置く。2026-11-30 利用者の要望）。そういうマシンが無ければ `""`（この PC）
  - 作った Space は `spaces()` に遅れて現れることがあるので、少し待ちながら探し直す（呼ぶ前に無かった、名前が「過去の会話」で named の Space）。決めた回数探しても見つからなければ `Error("created space not found")` を投げる（タブを足す先が分からないため）
  - 作った Space には `tab.new {space, mod: "claude-resume", name: "claude-resume"}` で claude-resume のタブを開き、そのあと、作ったときにあったタブ（`space.new` が作るシェルのタブ）を `tab.close {id, confirmed: true}` で閉じる。順を逆にすると、最後のタブを閉じて Space ごと消えるため
  - 名前を「claude-resume」にしないのは、プロジェクトの無い会話を開くときに claude-resume 本体が「claude-resume」という Space を使うため（claude-resume の spec R5-2・T29）。同じ名前だと、その会話が専用の Space に開いてしまう
- L-3 見た目: 時計のアイコンと「過去の会話」。サイドバーの幅いっぱいの 1 行で、文字は普段 `muted`、マウスを乗せると背景が `hover`・文字が `foreground` になる。色は `theme()` のものだけを使い、ライト・ダークの両方で読める。サイドバーを細くしたときは、文字が省略される（実機）
- L-4 `tab.select` / `tab.new` が例外を投げたときは、`notify` で「claude-resume を開けませんでした」と理由を出す。行はそのまま使える（実機）
- L-5 `checking()` の間は何もしない（init で副作用を起こさない）（実機）

### 導入

- L-6 `install.sh` は `claude-resume` と `claude-resume-button` の両方を Windows 側の `mods/` に入れる。`gpui-kit.d.ts`・`jsconfig.json` はどちらもコピーしない（実機）
- L-7 行は、レイアウトに足したときだけ画面に出る。`install.sh` はレイアウトを書き換えない（`keys.json` を書き換えないのと同じ方針）。`herdr-mod/README.md` に、使っているレイアウト（例: `layouts/main-edited.json`）の `sidebar` の `children` で、`sidebar-footer` の前に次を足す手順を書く。同梱のレイアウト（`main.json` など）は起動時に元へ戻るので、自分のレイアウトに足すことも書く（実機）

  ```json
  { "id": "claude-resume-button", "type": "block", "content": { "mod": "claude-resume-button" }, "size": { "px": 34 } }
  ```

- L-8 `tests/check-mod.sh` は両方の mod を `herdr-app check` で読み込み、両方が通れば exit 0（自動）
- L-9 `.gitignore` は、`claude-resume-button` の下に Herdr.app が書き出す `gpui-kit.d.ts`・`jsconfig.json` も除外する（自動: `git check-ignore`）

## 3. エッジケース・エラー

| 状況 | 動き |
|---|---|
| 専用の Space が無い | WSL など（この PC 以外）の最初のマシンに作り、claude-resume のタブだけにする |
| この PC 以外のマシンが無い・どれも unavailable | この PC に作る |
| 専用の Space がある（どのマシンでも） | そこへ移る |
| 専用の Space に claude-resume のタブが無い（閉じた） | そこに新しく開く |
| 専用の Space に claude-resume のタブが 2 つ以上ある | `index` がいちばん小さいタブへ切り替える |
| 専用の Space の名前を変えた | 別物として、新しく作る |
| 名前は同じだが、名前を付けていない Space（フォルダ名から付いた名前） | 専用の Space とみなさない |
| 作った Space が一覧に現れない | 探し直しても見つからなければ通知を出す |
| ほかの Space にある claude-resume のタブ | 触らない（自動では閉じない） |
| `run` が例外を投げる | 通知を出し、行はそのまま使える |
| 同梱レイアウトに行を足した | 起動時に戻って消える（README で注意） |

## 4. 既存のコードへの影響

- `claude-resume/` は変えない
- 新規: `claude-resume-button/`（`mod.json`・`main.js`・`lib/launcher.js`）。`lib/launcher.js` は herdr を import しない純粋な関数で、`herdr-mod/tests/` から Node でテストする。アイコンは同梱の `mods/workspace-chrome/clock.svg` を使う（自前の svg は持たない）
- `install.sh`・`tests/check-mod.sh`・`herdr-mod/README.md`・`.gitignore`
- 開発リファレンス（`docs/permanent/reference/herdr-app-resume-mod.md`）の構成と開き方を更新する

## 5. 実機での確認と、今回の導入

試作（`cr-button-spike`）は、利用者のレイアウト（`main-edited.json`）の `sidebar` に差し込んで表示を確かめた（2026-11-30）。正式な mod ができたら、試作の mod を消し、レイアウトの行を `claude-resume-button` に差し替える。確認すること:

- 行で開ける。もう一度押すと、新しいタブを作らずに同じタブへ切り替わる
- ほかの Space に移ってから押すと、その Space に新しく開く
- サイドバーを細くしたときの見た目
- ライト・ダークの見た目

## Changelog

- 2026-11-30: 初版（draft）。試作を見て、浮かぶボタンとパレットをやめ、サイドバーの行に絞った
- 2026-11-30: L-2 を「表示中の Space で開く」から「専用の Space『過去の会話』で開く」に変更（利用者の要望。専用の Space は WSL など履歴を読むマシンの側に作る）
