# 0004. claude-resume mod の保存は localStorage を使わず appHome 配下の JSON ファイルにする

- Status: accepted
- Date: 2026-11-18
- Decider: 開発者（本人）

## Context

claude-resume mod は、AI 要約・AI トリアージの結果と PR の判定結果を保存し、次に開いたときに再表示する。Python 版では、これらをブラウザの `localStorage` と `~/.claude-resume-prstate.json` に置いていた。

Herdr.app の mod には、Web Storage 互換の `localStorage` がある。2026-11-18 に試作の mod で確かめると、次のことが分かった（作業記録 `docs/work/herdr-app-resume-mod/spike.md`「I7 画面の前提確認」）。

- `localStorage` は、mod を開いたタブごとに別の保存先になる。同じ mod を 2 つのタブで開くと、内容が共有されない
- `run("space.new", …)` の後に `await` を挟んでから `localStorage` に書くと、同梱の別の mod の保存先に書き込まれた（2 回とも再現）。会話を開く処理はこの条件に当たる
- `fs/promises` は、`appHome()` を頭に付けた絶対パスなら読み書きできる（`~` は展開されない）

## Decision

1. 要約・トリアージ・PR 判定は、`fs/promises` で `<appHome()>/data/claude-resume/` の下に JSON ファイルで保存する。`localStorage` は使わない
2. 保存の lib（`lib/store.js`）は herdr を import せず、`getItem` / `setItem` を持つ保存先を引数で受け取る。ファイルに書く保存先は画面側で作って渡す
3. 書き込みは「読み込み → 変更 → 書き込み」で行い、同じタブの中では 1 件ずつ順に行う。ファイルが無い・壊れているときは空として扱う
4. Python 版と共有するのは完了の記録（`~/.claude-resume-done.json`、各マシンの上）だけとする。要約などの保存先は共有しない

却下した案:

- **`localStorage`**: タブをまたいで共有されず、別の mod の保存先に書き込まれる不具合がある
- **`shared(key)` / `setShared`**: 書くたびにすべての mod が描き直される
- **Python 版と同じファイルを共有する**: 要約などは Herdr.app 側（この PC）に置くほうが単純で、共有する利点が小さい

## Consequences

- 同じ mod を複数のタブで開いても、保存した内容は共有される。タブをまたいで同時に書いた場合の整合は保証しない（後に書いたほうが勝つことがある）
- 要約などは Python 版の画面には出ない
- 保存先は Herdr.app の設定フォルダの下にあるので、Herdr.app を入れ直すときは残るかどうかに注意する

## Changelog

- 2026-11-30: 初版。2026-12-02 に accepted。作業記録の spike・i7-plan・spec R10-18 から起こした
