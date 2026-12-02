# テスト計画

- Status: approved（2026-11-30）
- 対象: `spec.md`

## 自動テスト

`herdr-mod/tests/launcher.test.js`（新規）。`claude-resume-button/lib/launcher.js` の次の関数を、偽の herdr（`run` の呼び出しを記録し、`space.new`・`tab.new` で Space とタブを増やす）でテストする。

```js
openResumeHome({ run, getSpaces, getPanes, getMachines, wait?, attempts = 20 }) -> Promise<void>
```

| # | 状況 | 期待する `run` の呼び出し | spec |
|---|---|---|---|
| 1 | 専用の Space があり、claude-resume のタブもある | `space.select` → そのタブの `tab.select` | L-2 |
| 2 | 専用の Space があり、claude-resume のタブが無い | `space.select` → `tab.new {space, mod, name}` | L-2 |
| 3 | 専用の Space に claude-resume のタブが 2 つ（`index` 3 と 2、配列の順は 3 が先） | `index` 2 の `tab.select` | L-2 |
| 4 | 専用の Space がこの PC（machine null）にある | そこへ `space.select`（マシンは問わない） | L-2 |
| 5 | 「過去の会話」という名前でも `named` が false の Space、「claude-resume」という Space だけがある | 専用の Space は無いとみなして `space.new` | L-2 |
| 6 | 専用の Space が無く、マシンがこの PC と wsl | `space.new {name: "過去の会話", machine: "wsl", folder: ""}` → `tab.new {space: 新しい Space, mod, name}` → 最初からあったシェルのタブの `tab.close {id, confirmed: true}`（この順） | L-2 |
| 7 | マシンが wsl（unavailable）と mac（loading） | `machine: "mac"` | L-2 |
| 8 | マシンがこの PC だけ | `machine: ""` | L-2 |
| 9 | 作った Space が 3 回目の `getSpaces` で現れる | `wait` を待ちながら探し直し、6 と同じ呼び出しになる | L-2 |
| 10 | 作った Space が現れない（`attempts: 3`） | `Error("created space not found")`。`getSpaces` は呼ぶ前の 1 回 + 3 回、`wait` は 2 回。`tab.new` は呼ばない | L-2 |
| 11 | ほかの Space に claude-resume のタブがあり、専用の Space には無い | 専用の Space に `tab.new`（ほかの Space のタブは使わない） | L-2 |

claude-resume 本体の `herdr-mod/tests/launch.test.js` に足す（claude-resume の spec R5-2）:

| # | 状況 | 期待 |
|---|---|---|
| 12 | `openSession` で作った Space が 3 回目の `getSpaces` で現れる | その id で `space.select`。`wait` は 2 回 |
| 13 | 作った Space が現れない（`attempts: 3`） | throw しない。`space.select` を呼ばない。`getSpaces` は 1 + 3 回、`wait` は 2 回 |

## 自動化しないもの（実機で確認）

- `tests/check-mod.sh` が 2 つの mod を読み込んで exit 0（L-8）
- `git check-ignore` で `claude-resume-button/gpui-kit.d.ts`・`jsconfig.json` が除外される（L-9）
- `install.sh` で 2 つの mod が入り、`gpui-kit.d.ts`・`jsconfig.json` は入らない（L-6）
- 行の見た目（ライト・ダーク、サイドバーを細くしたとき）、押したときの動き、例外時の通知（L-3〜L-5）。spec の「5. 実機での確認」

## 実機確認の結果（2026-11-30〜12-02、利用者）

- 左サイドバーに「過去の会話」の行が出る（`main-edited.json` の `sidebar` に足した）
- 押すと、WSL の上に専用の Space「過去の会話」ができ、claude-resume のタブだけになる。フォルダはホームで、サイドバーにリポジトリ・ブランチが出ない
- 別の Space から押すと、新しく作らずに専用の Space へ戻る
- 専用の Space から WSL の会話を「Herdr.appで開く」と、WSL の Space で開き、エラーの通知は出ない（「created space not found」が出なくなった）
- 上部の帯は、灰色の「この PC（Windows）は対象外です（WSL のみ対応）」になる
