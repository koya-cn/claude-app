# テスト計画

- 対象: [spec.md](spec.md)（approved）
- Status: approved（2026-11-16）。末尾の「I7 で追加するテスト」と「I7 の実機確認」は 2026-11-18 に追加し、利用者の確認待ち
- API 契約: [design.md](design.md)

## 方針

### 何を自動テストにするか

mod を次の 3 層に分け、上の 2 層を自動テストにする。

| 層 | 置き場所 | 依存 | テスト |
|---|---|---|---|
| ロジック | `herdr-mod/claude-resume/lib/*.js` | なし（純粋な ES モジュール） | `node --test` で直接呼ぶ |
| マシン側コマンド | 同上（`sh -c` に渡すスクリプトと引数を組み立てる関数） | `exec` を引数で受け取る | テスト用の `exec` が WSL 上で実際に `sh` を実行する。フィクスチャを `HOME` にして本物の `grep` や `find` を通す |
| 画面 | `main.js` / `ui/*.js` | gpui-kit / herdr | 自動化しない。`herdr-app check` と実機確認（spec の「実機」項目） |

`exec` を引数で受け取る形にするのは、mod では herdr の `exec` を、テストでは Node の `child_process` を渡すためである。テスト用の `exec` は、8 MiB の上限と `on`（マシン名）も再現する。

### Python 版との対照テスト

spec で「Python 版と同じ」とした項目は、期待値を手で書かない。同じフィクスチャを Python 版の関数にも通し、JS 版の結果と突き合わせる。

- `herdr-mod/tests/oracle/py_oracle.py` が `claude-resume.py` を importlib で読み込む。読み込み方は既存の `tests/test_herdr_app.py` と同じ
- フィクスチャの home を `HOME` 環境変数に設定して Python 版を呼び、結果を JSON で出す
- Node のテストはこれを `python3 -I` で呼んで比べる。`python3` が無い環境では、対照テストだけを skip する
- 比べる関数: `load_recent_sessions` / `fuzzy_search_prompts`（本文分のみ）/ `load_session_detail` / `detect_incomplete` / `scan_incomplete_sessions` / `build_single_session_summary_prompt` / `build_incomplete_triage_prompt` / `parse_triage_items` / `extract_pr_hints` / `resolve_pr_state`（gh と git はモック）

### フィクスチャ

`herdr-mod/tests/fixtures/` に、**架空の** JSONL と `history.jsonl`、`sessions/*.json` を置く。実際のセッション履歴は使わない。実在の人名・社名・リポジトリ名は入れず、`example/demo-repo` のような明らかに架空の名前を使う。

マシンごとの home を用意する。

- `home-a/.claude/` — 主要なケースを一通り含む
- `home-b/.claude/` — 2 台目のマシン用。home-a と同じ session_id を 1 件含む（E-4 用）
- `home-empty/` — `.claude` が無い（R1-4 用）

1 MiB を超えるファイルや、8 MiB を超える一致データは、リポジトリに置かずテスト実行時に生成する。

### 実行方法

```sh
cd herdr-mod && npm test               # 全テスト（TZ=Asia/Tokyo node --test "tests/**/*.test.js"）
herdr-mod/tests/check-mod.sh            # herdr-app check（herdr-app.exe が無ければ skip）
```

## テストケース

各テストは spec の要件に対応させる。（対照）は Python 版との対照テスト、（単体）は期待値を直接書くテストを示す。

### マシンと読み込み（spec 4.1）

1. `sh` が使えないマシンは「未対応」、`exec` が拒否されるマシンは「接続できません」になり、他のマシンの結果は返る（単体）
2. 対象マシンが 1 台なら行にマシン名を出さず、2 台以上なら出す（単体）
3. `.claude` が無い home は、エラーにせず 0 件になる（単体）
4. 2 台に同じ session_id があっても、マシンと session_id の組で別のセッションになる（単体）
5. あるマシンの `exec` が timeout しても、その分だけエラーになり、他のマシンは結果が返る（単体）

### 直近セッション一覧（spec 4.2）

6. home-a の一覧は、件数・並び・各フィールドが Python 版 `load_recent_sessions(count=0)` と一致する（対照）。フィクスチャで確かめる点:
   - history.jsonl を優先し、sessions/*.json は補完だけ
   - `/clear` だけのセッションは除く
   - 本文 0 件は除く
   - 最初の行の display が空なら `(名前なし)` になる
7. preview が Python 版の preview と一致する（空白をつめて先頭 70 文字、絵文字や結合文字を含む）（対照）
8. メッセージ数は、ツールとテキストが混在しない通常の行だけのセッションで Python 版と一致する。混在行を含むセッションでの差は、spec の差分 3 の範囲に収まる（対照）
9. 2 台分をまとめた一覧が `last_ts` の降順になる（単体）
10. 絞り込み「今日」「今週」「プロジェクト別」と、それぞれの件数（現在時刻は固定して渡す）（単体）
11. 相対時刻の表記（たった今 / N分前 / N時間前 / 昨日 / N日前）の境界値（単体）

### キーワード検索（spec 4.3）

12. 本文メッセージの一致結果（役割・スニペット・時刻・プロジェクト・session_id）が、Python 版 `fuzzy_search_prompts(return_data=True)` と一致する（対照）。確かめる語:
    - 英字の大文字小文字違い
    - 日本語
    - 空白を含む語
    - 一致が 1 行目以外にある本文
    - 80 文字を超える行
13. `subagents/` 配下の本文もヒットする（対照）
14. tool_use の `command` / `file_path` / `pattern` などがヒットし、役割は `Tool: <ツール名>` になる。引数の優先順位を確かめる（単体）
15. tool_result の中身だけにある語はヒットしない（単体）
16. JSON の構造部分だけにある語（cwd のパスや uuid など）は、本文にも引数にも無ければヒットしない（単体）
17. 検索語に `"`、`\`、`'`、`$(...)`、`*`、改行を含んでも、取りこぼしも誤ヒットもせず、マシン側でコマンドとして解釈されない（単体）
18. 空の検索語は 0 件で、マシン側コマンドを実行しない（単体）
19. 結果は日時の降順で、役割で絞り込める（単体）
20. 一致データが 8 MiB を超えても、分割して全件を取得する（生成フィクスチャ）（単体）
21. 1 ファイルだけで一致データが分割単位を超える場合も、分割して全件を取得し、`partial` は false になる（分割単位を小さくして確かめる）（単体）

### 会話詳細（spec 4.4）

22. `items` が Python 版 `load_session_detail` と一致する（対照）。対象: text、文字列 content、thinking、tool_use（引数の選び方と空の場合）、tool_result（文字列、リスト、画像、エラー）
23. 1 MiB を超えるセッションファイルでも、詳細を最後まで取得できる（生成フィクスチャ）（単体）
24. Turn の区切り位置（user 本文ごと）（単体）

### Herdr.app で開く・コピー（spec 4.5）

25. session_id の検証で、正しい形は通り、空・129 文字・`/`・空白・`;`・日本語は拒否される（単体）
26. 同名・同マシンの Space があれば、そこに `tab.new` する。タブ名は先頭 8 文字、`argv` と `folder` を渡す（単体）
27. 同名でも別マシンの Space は使わず、`space.new` に `machine` を渡す（単体）
28. 既存 Space のときは `space.select` のあとに `tab.new` が呼ばれる。新規のときは `space.new` のあと、作られた Space の id で `space.select` が呼ばれる（`run()` は値を返さないため、`spaces()` から探し直す）（単体）
29. プロジェクトが無い（`(Global/No Directory)`）ときの Space 名とコピー文字列（単体）
30. コピー文字列が `cd <project> && claude --resume <id>` で、パスに空白や `'` があっても正しくクォートされる（単体）

### AI 要約（spec 4.6）

31. プロンプトの文字列が Python 版 `build_single_session_summary_prompt` と一致する。13 ターン以下と 14 ターン以上（中略あり）、500 文字超の発話を含む（対照）
32. `claude` の `argv`、プロンプトの渡し方、timeout 60 秒、実行マシンを確かめる（単体）
33. `claude` が無い・終了コードが 0 以外・timeout のときのエラー文言が Python 版と一致する（単体。期待値は Python 版の文字列から取る）
34. 要約の有効判定（メッセージ数が同じなら有効、変われば無効）（単体）。保存そのものは画面側の責務なので、実機で確認する

### 未完了検出と完了扱い（spec 4.7）

35. `detect_incomplete` の結果（tier・signals・evidence・strength・intent・last_ai）が Python 版と一致する。シグナルとノイズ除外ごとに 1 セッション以上のフィクスチャを用意する（対照）:
    - AI 未応答
    - やり残し表現
    - 未チェック項目
    - 確認待ち
    - 完了報告
    - 締めの質問
    - 番号付きメニュー
    - 完了を明言
    - 締めの丁寧表現
    - 中断（`[Request interrupted`）
    - メタだけ
    - ノイズ intent
    - intent が 8 文字未満
    - weak
36. 全件走査の並び（strength、last_ts の降順）と、strict の場合が Python 版 `scan_incomplete_sessions` と一致する（対照）
37. 末尾の AI 発話が大きなファイルの奥にある場合も、`last_ai` と `intent` が正しく取れる（生成フィクスチャ）（単体）
38. 完了扱いを書いたファイルが Python 版の形式どおりで、Python 版 `_is_marked_done` からも完了と判定される（対照）
39. 完了後に `last_ts` が進むと候補に戻る。undo で記録が消える（単体）
40. 完了ファイルが無い・壊れている場合は空として扱う。書き込みに失敗した場合は状態を変えずにエラーを返す（単体）
41. 署名の文字列が Python 版 `incomplete_signature` と一致する（対照）

### AI トリアージ（spec 4.8）

42. プロンプトの文字列が Python 版 `build_incomplete_triage_prompt` と一致する（対照）
43. 出力の解析が Python 版 `parse_triage_items` と一致する（対照）。入力のパターン:
    - コードフェンス付き
    - 前置き文付き
    - 範囲外の番号
    - A/B/C 以外のカテゴリ
    - 小文字のカテゴリ
    - 配列でない
    - 壊れた JSON
44. timeout が `90 + 2 × 候補数` 秒になる（単体）
45. 実行マシンの選び方：最初の対象マシンを使い、`claude` が無ければ次のマシンを使う（単体）

### PR マージ判定（spec 4.9）

46. `extract_pr_hints`（ブランチ、cwd、pr-link と URL の候補、上限 3 件）が Python 版と一致する（対照）
47. `resolve_pr_state` の各経路が、gh と git のモックに同じ応答を与えたとき Python 版と一致する（対照）:
    - 保存済みリンク
    - ブランチからの検索
    - PR リンクや URL
    - PR なし
    - 特定できない
    - cwd が無い
48. merged / closed / open の分類と、既定ブランチへのマージ判定（単体）
49. 判定結果の保存の有効期限：マージ済みは無期限、それ以外は 600 秒（現在時刻を固定）（単体）
50. `gh` が無いマシンでは `gh_available=false` になる（単体）
51. 一括完了の対象は、既定ブランチへマージ済みのものだけ（単体）

### 安全性・境界（spec 6・7）

52. 組み立てた `sh -c` のスクリプト本体に、検索語・パス・session_id が一切含まれない。すべて位置引数で渡される（単体）
53. マシン側スクリプトに `.{0,` の形の範囲付き正規表現が含まれない（単体）
54. 壊れた行・空行・`{` で始まらない行は読み飛ばす（単体）
55. `herdr-app check herdr-mod/claude-resume` が通る（check-mod.sh、herdr-app.exe が無ければ skip）

## 自動化しないもの（実機で確認）

- spec の「実機」項目（画面の見た目、キー操作、Space の切り替え、ライト・ダーク）。一覧は末尾の「I7 の実機確認」
- 性能目標（N-1）。実装後に開発者の WSL 環境で計測し、結果を spike.md に追記する

## Red の確認

テストを書いた時点では `lib/*.js` が無いので、全テストが import エラーか未実装で失敗する。対照テストのうち、Python 版側（`py_oracle.py`）は単独で動くことを確かめておく。そのため、失敗の原因が JS 版の未実装だけであることを確認できる。

## 追加したテスト（2026-11-18、spec 見直し後の lib 変更 I8〜I12）

テスト名の先頭は番号ではなく、対応する spec の項目（`[R3-2]` など）にした。

| spec | テストファイル | 確かめること |
|---|---|---|
| R3-2 | search.test.js | 2 つの text ブロックにまたがる語（`crossblock-left crossblock-right`、大文字も）の本文 Hit が Python 版と一致する。空白を含む語は、すべての断片を含む行だけを取得する（片方だけを含む行を多く置いたホームで、exec が 1 回で済む） |
| E-6 | sessions / detail / incomplete.test.js | 分割単位を超える 1 行を読み飛ばすと `partial` が true になり、ほかの結果は元のホームと同じ。長い行が無ければ false。未完了走査は一覧側・先頭末尾の取得側の両方で確かめる |
| R9-1 | detail.test.js | `loadSessionEntries` が JSONL の各行を加工せずに返す（壊れた行は入らない）。マシンを指定するとそのマシンのファイルを読む。`extractPrHints` に渡した結果が Python 版と一致する（PR 系 4 セッション）。ファイルが無い・session_id が不正なとき（exec を呼ばない）・`partial` |
| 差分 6 | launch.test.js | `resumeCommand` が不正な session_id で `Error("invalid session_id")` を投げる。128 文字ちょうどは受け付ける |
| R6-4 | summary.test.js | `makeSummaryEntry` の保存の形（概数が無ければ null、partial なら保存しない）。`isSummaryMarkedInList` は概数が一致したときだけ true。`isSummaryFresh` は概数に左右されない |

## I7 で追加するテスト（2026-11-18）

画面から呼ぶ lib（design.md の aggregate / store / donequeue / prcheck / viewtext）と、launch.js の直し。テスト名の先頭は、対応する spec の項目（`[R10-13]` など）にする。どれも、lib を書く前に失敗すること（Red）を確かめる。

### launch.test.js（直す）

- [R5-2] この PC（`machine` が null）の新しい Space は、`space.new` に `machine: ""` を渡す。今の「省くか null を渡すかはどちらも許す」テストを、`""` だけを許す形に直す。テスト用の偽の `run` は、`machine: ""` で作った Space の `machine` を null にする（実機と同じ）
- [R5-2] null のマシンの Space を作ったあと、`getSpaces()` から探し直して `space.select` を呼ぶ（`""` と null を同じマシンとみなす）

### aggregate.test.js（新規）

- [R2-2] 2 台（home-a / home-b）の `listAll` が、各マシンの `loadSessions` を `mergeSessions` したものと同じ。`showMachine` は true
- [R1-3] `ok` が 1 台だけなら `showMachine` は false
- [R1-2・E-2] `ok`・`nosh`・`unreachable`・timeout するマシンを混ぜると、`errors` は `statuses` の順に `machineMessage` の文言になり、`ok` のマシンの結果は返る（3 つの関数それぞれ）
- [R3-4] `searchAll` は 2 台分の Hit を `sortHits` の順で返す
- [R3-2] 空の検索語では exec を 1 回も呼ばない
- [R7-2・R7-3] `scanAll` は 2 台分の候補を `sortCandidates` の順で返す。片方のマシンの完了ファイルに書いた候補は入らない
- [E-3] 完了ファイルの読み込みが reject するマシンは、そのマシンだけがエラーになる
- [E-6] どれかのマシンで行を読み飛ばすと `partial` が true（分割単位を小さくして確かめる）。読み飛ばしが無ければ false

### store.test.js（新規）

- [R10-18] `makeFsBackend`（Node の `node:fs/promises` と一時フォルダ）: 書いたものが読める。無いファイルは null。フォルダが無ければ作る。書けない場所（`dir` がファイル）なら reject
- [R10-18] 要約: `putSummary` したものが `getSummaries` で返る。`entry` が null なら何も書かない
- [R10-18] ファイルが壊れている（JSON でない・配列・数値）ときは空として扱い、次の書き込みで正しい形に戻る
- [R10-18] 同じ backend を使う 2 つの `store`（2 つのタブに当たる）が順に書いても、両方の内容が残る（書く前に読み直している）
- [R10-18] 同じ `store` で 2 件を同時に書いても、両方とも残る（読み書きに時間のかかる偽の backend で確かめる）
- [R10-18] 書き込みが 1 回失敗しても reject し、その次の書き込みは成功する
- [R8-4] トリアージを保存して読み戻せる（`items` が null の場合も）
- [R9-3] PR の保存はマシンごとに分かれる（null と `wsl` で同じ session_id のリンクが混ざらない）。足すときは同じキーを上書きし、ほかのキーは残す。更新が空なら書かない

### donequeue.test.js（新規）

- [R7-3] 同じマシンに 2 件の `markDone` を同時に呼んでも、exec が重ならない（同時に走る exec を数える包みで確かめる）。完了ファイルには 2 件とも残る
- [R7-3] ある書き込みが失敗すると、その `markDone` は reject し、同じマシンの次の書き込みは成功する（1 回目だけ失敗させる exec の包みで確かめる）
- [R10-14・E-3] `markMany` に 3 件を渡し、2 件目だけ失敗させると、`done` は 1・3 件目、`failed` は 2 件目と理由。書き込みは渡した順

### prcheck.test.js（新規）

偽の `gh` と `git`（テスト実行時に一時フォルダへ作るシェルスクリプト。引数に応じて決まった JSON を返す）を `pathPrepend` で使う。

- [R9-1] PR リンクのある候補が、偽の gh の応答に応じて merged / closed / open になる。`items` のキーは `sessionKey`
- [R9-3] 判定で得た PR とリンクが、そのマシンの `updates` に入る。更新の無いマシンは `updates` に入らない
- [R9-1] 1 候補だけ例外になる（偽の gh が想定外の形の JSON、たとえば配列を返す。壊れた JSON は prstate.js が例外にせず「gh の応答を解釈できませんでした」で返すため、この経路を通らない）と、その候補は `status: "error"`・「判定に失敗: 」で始まる理由になり、`updates` に入らない。ほかの候補は判定される
- [R9-2] `gh` が無いマシンの候補は判定せず、`errors` に「<マシン名>: gh が見つからないため確認できません」が入る（この PC は「この PC」）
- [R9-2] `nosh`・`unreachable` のマシンの候補は判定せず、`gh` の有無も調べない（exec の記録で確かめる）。`errors` は `machineMessage` の文言
- [R9-3] 保存済みのマージ済み PR があり `refresh` が false なら、gh を呼ばずにその値を使う
- [R10-15] 候補が 10 件でも、同時に走る判定は `concurrency`（既定 6）件まで（偽の gh に待ちを入れ、同時に走った数を記録して確かめる）

### viewtext.test.js（新規）

- [R10-7] `machineName`: null は「この PC」、`wsl` はそのまま
- [R10-16・R6-4] `findSession`: 同じマシン・session_id のものだけ返す（別マシンの同じ session_id は返さない）。無ければ null
- [R10-8] `incompleteProjects`: 件数の降順、同数なら候補の並びで先に出たもの
- [R10-9] `prBadge`: merged / closed / open / error の文言、番号が無いときの「PR」、マージ先が無いときの「?」、`no_pr` と未確認は null
- [R10-13] `bulkConfirmText`: 1 件・5 件・6 件（「…ほか1件」）・12 件の文面。番号が無い候補は「#?」
- [R8-3・R10-11] `triageView`: `items` が null なら raw（空なら「（該当なし）」）、0 件、プロジェクトで絞って 0 件、A・B・C の順で空の分類を除く
- [R10-12] `staleSessions`: 署名に無い候補と `last_ts` が変わった候補を返し、変わらない候補は返さない。Python 版 UI の `diffStaleSessions` と同じ入出力の例で確かめる（JS 同士なので期待値は直接書く）
- [R10-12] `staleProjectsText`: 重複を除く、6 件まで、7 件以上で「 …」

## 区切り（spec N-7）で追加するテスト（2026-11-20）

design.md「lib/pace.js」の契約に対して書く。テスト名の先頭は `[N-7]`。lib を書く前に失敗すること（Red）を確かめる。

時刻は `now` に偽の時計を渡して進める。各関数のテストでは `createPacer(spy, { sliceMs: 0 })` を `pause` に渡し、確かめる場所ごとに必ず区切りが呼ばれるようにする（呼ばれた回数で、ループの中で区切りを確かめていることを見る）。

### pace.test.js（新規）

- `createPacer`: `sliceMs` 経つまでは `pace()` が undefined を返し、`pause` を呼ばない。経つと `pause` を 1 回呼び、そこから数え直す（直後の `pace()` は undefined）
- `pause` が終わるまでの間に呼んだ `pace()` も区切りになる（時刻は `pause` が終わったときに記録し直すため）
- `pause` が関数でないときは、時刻が進んでも常に undefined
- `pause` が reject すると、`pace()` の Promise も同じ理由で reject する
- `toPacer`: `createPacer` の戻り値はそのまま返す。関数を渡すと新しい pace を返す
- `parseJsonlAsync`: 空・壊れた行・`\r\n` と `\r` の行末・`{` で始まらない行を含む入力で、`parseJsonl` と同じ結果。区切りは 1 行ごとに呼ばれる（行数以上）
- `extractPrHintsAsync`: prstate.test.js の手がかりの入力（pr-link・本文中の URL・ブランチ・cwd）で `extractPrHints` と同じ結果。区切りは 1 行ごとに呼ばれる

### 各関数の区切り（既存のテストファイルに足す）

どれも「`pause` を渡しても結果は渡さないときと同じ」「区切りが、解析した件数以上の回数呼ばれる」を確かめる。フィクスチャは既存のもの（home-a / home-b）を使う。

- safety.test.js（既存の readChunked のテストがあるファイル）: `readChunked` は、取得した文字数 ÷ 65,536 回以上区切る（UTF-8 バイト数の計算を 16,384 文字ごとに区切るため、余裕を持たせた下限）。分割単位を小さくした読み飛ばし（partial）の場合も結果が同じ
- sessions.test.js: `loadSessions` は、返したセッションの件数以上区切る
- search.test.js: `searchMachine` は、返した Hit の件数以上区切る
- detail.test.js: `loadDetail` は、解析した行の件数（`loadSessionEntries` の `entries.length`）以上区切る。`loadSessionEntries` も同じ
- incomplete.test.js: `scanIncomplete` は、走査したセッションの件数以上区切る
- aggregate.test.js: `listAll`・`searchAll`・`scanAll` に `pause` を渡しても、2 台分をまとめた結果が同じで、区切りが呼ばれる。2 台で 1 つの時計を共有することは、`toPacer` が `createPacer` の戻り値をそのまま返すこと（pace.test.js）で守り、ここでは確かめない
- prcheck.test.js: `checkPrStates` に `pause` を渡しても `items`・`updates`・`errors` が同じで、区切りが呼ばれる

## 残りの画面の実機確認で追加したテスト（2026-11-20 夜、spec N-8）

画面を実機で動かして見つかった上限（spike.md「残りの画面の実機確認（2026-11-20 夜）」）に対して書いた。どれも lib を直す前に失敗することを確かめた。`npm test` は 363 → 367 件で全件 pass。

- safety.test.js（`readChunked`）
  - `[R3-5・E-6]` 区切りが文字の途中に当たっても、各回の出力は正しい UTF-8 で、連結すると元の出力と同じ（各回の出力を UTF-8 として厳しく検証する exec で確かめる）
  - `[R3-5・E-6]` 多バイト文字の長い行を読み飛ばすときも、各回の出力は正しい UTF-8 で、残りの行は返る
  - `[R3-5・E-6]` 既定の分割単位は、hc exec 経由の出力の上限（6 MiB）より小さい（7 MiB → 5 MiB）
- summary.test.js（`runClaude`）
  - `[T32・N-8]` 長い prompt（200KB 超、分割の境目にサロゲートペアを置く）でも、どの exec も引数の合計が上限以下で、内容が欠けずに標準入力へ届き、一時ファイルを残さない
  - `[T33・N-8]` 長い prompt でも、claude が無い・終了コードが 0 以外のときは Python 版と同じ文言になり、一時ファイルを残さない

テストを足さずに直したもの（結果を変えない性能の修正。既存のテストで結果が同じことを確かめた）:

- 行の分割を正規表現から文字列の `split("\n")` に変えた（spec N-7）
- PR の URL を探す正規表現を、`https://github.com/` を含む行にだけ当てる（`lib/prstate.js` の `scanHintEntry`。spec N-7）

## I7 の実機確認（2026-11-18）

画面ができたら、ライト・ダークの両方で 1 つずつ確かめ、結果を spike.md に書く。

- 起動と読み込み
  - `tests/check-mod.sh` が `skip:` ではなく exit 0
  - `install.sh` で Windows 側に入り、`gpui-kit.d.ts`・`jsconfig.json`・テスト用のファイルが入らない
  - README のとおり `keys.json` に足したキーで開ける
  - 開いたときに一覧が出る。読み込み中の表示が出る（R10-4）
  - mod のソースを入れ替えても、Space やタブが勝手に増えない（R10-3）
- 一覧（R2-3・R2-5・R2-6）
  - 各行の項目、絞り込みと件数、要約済みマーク
  - ↑↓ で選択だけ動き、Enter とクリックで詳細が開き、Esc で戻る。戻ったとき選択と絞り込みが残る（R10-1・R10-2）
- 検索（R3-4・R3-7）
  - 結果の項目と並び、役割の絞り込み
  - 一致の多い語で「一致が多いため一部のみ表示しています」が出る場合の見た目（出せる語があれば）
  - session_id の無い行で操作が押せない
- 詳細（R4-2・R4-4）
  - Turn の区切り、思考の折りたたみ
  - 開く: 既存 Space へのタブ追加と、新しい Space の作成。どちらも表示が切り替わる。WSL のセッションが WSL の Space に開く
  - コピー、要約（生成・再表示・エラー）
  - 検索から開いた詳細で、一覧にあるセッションは「完了にする」が押せ、無いものは押せない（R10-16）
- 未完了（R7-4・R7-5）
  - 走査、カードの項目、プロジェクトの絞り込み（件数の多い順）
  - 完了にする（成功・失敗）。失敗はマシンの完了ファイルを書けなくして確かめる
  - カードの要約の再表示（一覧から開いて要約したものだけ出る）
- トリアージ（R8-3・R10-11・R10-12）
  - 生成中の表示、A/B/C の表示、項目からカードへの移動
  - 1 件完了にしたあと「要再走査」と進行・追加の件数が出る
- PR（R9・R10-9・R10-10・R10-13〜R10-15）
  - バッジの文言、押すとブラウザで開く
  - 一括完了: 確認欄の文面、実行、成功した候補だけ消える
- マシン（R1-2・R1-3・R10-6）
  - 2 台以上でマシン名が出る（この PC は「この PC」）。この PC（Windows）は「未対応」と上部に出る
- 性能（N-1）: 一覧・検索（`未完了`・`herdr`）・未完了走査を画面で計測し、`~/.claude/projects` の規模と一緒に spike.md に書く
- 区切り（N-7・R10-4、2026-11-20 追加）
  - 一覧・検索（`herdr`）・大きな会話の詳細・未完了走査・PR の確認が、読み込み中のまま止まらずに終わる
  - 読み込みの上限時間: 上限を一時的に短くした版で、上限を過ぎると「読み込みに失敗しました: 時間内に終わりませんでした」が出て、再読み込みを押せる。その後に届いた古い結果で表示が上書きされない

### 進み具合（2026-11-20 夜時点）

結果は spike.md「区切りを入れた後の実機確認」「残りの画面の実機確認（2026-11-20 夜）」。

- 済み: `check-mod.sh` が exit 0、`install.sh` で入る、一覧の表示と読み込み中・上限時間、未完了の走査とカード、PR の確認（バッジと一括完了のバー）、いちばん重い会話の詳細、検索（`herdr`）。区切り（N-7）で一覧・検索・大きな会話の詳細・未完了走査・PR の確認が止まらずに終わる
- 2026-11-27 に済み: クリックが要る操作（利用者が確認、すべて問題なし）、N-1 の計測（すべて目標内）。spike.md「N-1 の計測とクリックの確認（2026-11-27）」
- これで I7 の実機確認はすべて済み
