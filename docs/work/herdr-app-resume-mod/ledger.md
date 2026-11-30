# オーケストレーション台帳（Phase 2: Red テスト作成）

| ID | 内容 | 変更してよいファイル | 状態 | 確認結果 |
|---|---|---|---|---|
| T0 | package.json・テスト用ヘルパー（local-exec / oracle.js / lib.js）・design.md | `herdr-mod/package.json`, `herdr-mod/tests/helpers/*` | done（メイン） | — |
| D1 | フィクスチャ・py_oracle.py・oracle の自己確認テスト | `herdr-mod/tests/fixtures/**`, `herdr-mod/tests/oracle/**`, `herdr-mod/tests/helpers/fixtures.js`, `herdr-mod/tests/oracle.selfcheck.test.js` | done | コミットなし・範囲内・selfcheck 15/15 pass・実名なし。生成スクリプトを `tests/fixtures/gen-fixtures.py` に取り込み、再生成で一致を確認（メイン） |
| D2 | テスト 1〜11（マシン・一覧） | `tests/machines.test.js`, `tests/sessions.test.js` | done | 32 件 Red。契約追記: probeMachines は入力順を保つ、fn の例外は status "error" |
| D3 | テスト 12〜21（検索） | `tests/search.test.js` | done | 64 件 Red。契約追記: readChunked は改行単位で区切り {text, partial} を返す。spec R3-5 を修正 |
| D4 | テスト 22〜30（詳細・開く） | `tests/detail.test.js`, `tests/launch.test.js` | done | 23 件 Red。契約追記: space.new の machine は null なら省く、tab.select は呼ばない、クォートの安全文字から ~ を外す |
| D5 | テスト 31〜45（要約・未完了・トリアージ） | `tests/summary.test.js`, `tests/incomplete.test.js`, `tests/triage.test.js` | done | 67 件 Red。契約追記: groupTurns の形、runClaude の既定 60 秒と trim、トリアージ結果に machine。要約の保存は画面側（実機確認） |
| D6 | テスト 46〜55（PR・安全性・check） | `tests/prstate.test.js`, `tests/safety.test.js`, `tests/check-mod.sh` | done | 30 件 Red + T50 をメインで 3 件追加。契約追記: ghAvailableOn / makePrDeps、runCmd の形と単位、items は sessionKey で引く |

受け入れ基準（D2〜D6 共通）:

- 対象のテストが、`lib/*.js` が無いことによって**だけ**失敗する（Red）
- 対照テストの Python 側は動く
- `oracle.selfcheck.test.js` は Green のまま

## 全体監査（2026-11-16、メイン）

- コミットなし。変更は許可範囲内（`herdr-mod/`・`docs/work/herdr-app-resume-mod/`・ADR 0002 のみ）
- `cd herdr-mod && npm test`: 234 件中 pass 15（oracle.selfcheck）、fail 219。fail の理由はすべて `ERR_MODULE_NOT_FOUND`（lib が無い）
- `tests/check-mod.sh`: `mod folder not found` で exit 1（Red）
- テストが実際の `~/.claude` を参照していないことを grep で確認
- 途中で見つけた不備: `node --test tests/` は Node 22 でディレクトリを解釈しないため、package.json の test を glob 指定に修正

# オーケストレーション台帳（Phase 3: 実装 / Green）

共通の受け入れ基準:

- 担当のテストファイルが、テストを変えずにすべて pass する
- `tests/`・フィクスチャ・`design.md` は変更しない（契約を変える必要があれば、変更せずに止まって報告する）
- `lib/*.js` は herdr・gpui-kit・Node 組み込み（`node:*`・`Buffer`・`process`）を使わない純粋な ES モジュール
- 並列中は担当のテストファイルだけを実行する（`npm test` の全体実行はメインが行う）

| ID | 内容 | 変更してよいファイル | 対象テスト | 状態 | 確認結果 |
|---|---|---|---|---|---|
| I1 | 土台: jsonl / remote / machines | `claude-resume/lib/{jsonl,remote,machines}.js` | machines.test.js（sessions を使うもの以外）、safety の T54・readChunked・probeMachines | done | 対象テストすべて pass（T52 readChunked はテスト側の修正後に pass。2026-11-18 に状態を更新） |
| I2 | 一覧 | `lib/sessions.js` | sessions.test.js、machines.test.js の残り | done | sessions 20/20・machines 12/12。sh 1 回で一覧。実データで 411 件の並び・各フィールドが Python 版と一致（msg_count は 95 件で 1〜18 少ない＝差分 3。spec の「稀な行」は実態と合わない）。0.5 秒。awk（POSIX）を使用 |
| I3 | 検索・詳細 | `lib/{search,detail}.js` | search.test.js、detail.test.js | done | search 64/64・detail 8/8。grep -i -F で候補を多めに拾い、最終判定は JS。実データ 6 語で本文 Hit が Python 版と完全一致。`herdr` 1.9 秒。既知の取りこぼし（U+212A 等）はコメントに明記 |
| I4 | 未完了・完了扱い | `lib/incomplete.js` | incomplete.test.js | done（実データ計測済み、下記） | 33/33、safety は T52 readChunked 以外 pass。sh 1 回で各ファイルの本文候補行の先頭・末尾 10 行だけ取得し、判定が決まらないファイルだけ全行を取り直す。done ファイルは一時ファイル＋mv、indent 2・末尾改行なし |
| I5 | PR 判定 | `lib/prstate.js` | prstate.test.js | done | 24/24。既定ブランチのキャッシュなし（判定ごとに git 1 回）。gh 応答が想定外なら throw → 画面側で受け止めが必要 |
| I6 | 要約・トリアージ・開く | `lib/{summary,triage,launch}.js` | summary / triage / launch.test.js | done（sonnet） | 11/11・23/23・15/15、safety T52 runClaude pass。新規 Space が見つからなければ Error。tab.new の表示切り替えは実機確認 |
| I7 | 画面・導入（lib が Green になってから計画） | `claude-resume/{mod.json,main.js,ui/*}`、`install.sh`、`README.md` | check-mod.sh、実機 | pending | — |

第 2 陣の監査（メイン）: コミットなし・lib の範囲内。`npm test` 234 件中 pass 196 / fail 38（incomplete.js 待ちと safety「T52 readChunked」）。`.{0,` と Node 組み込みの使用なし

## 未決（利用者の判断待ち、2026-11-17 に保留）

- safety.test.js「T52 readChunked」がテストと契約の食い違いで fail する（戻り値を文字列として扱っている・改行なし 20,000 バイトの行を読ませている）
  - 案 A（推奨）: テストの `out` を `out.text` に、データを 1,000 バイト × 20 行に直す。目的（分割取得の 2 回目以降も値が位置引数で渡ること）は保つ
  - 案 B: テストを削除する（分割をくり返すときの安全性は他のテストでは見ていない）
  - **決定（2026-11-18）: 案 A。テストだけ直し、実装は変えない。** `out.text` が「1,000 バイトの行 × 20 + 利用者の値」と完全に一致すること、`partial === false` も確かめるようにした。`npm test` 234/234 pass

## 停止時点（2026-11-17、メイン監査）

- コミットなし。lib 11 ファイルが揃い、変更は許可範囲内
- `cd herdr-mod && npm test`: 234 件中 pass 233 / fail 1（safety「T52 readChunked」＝上の未決）
- `tests/check-mod.sh` は未実施（mod.json・main.js が I7 で未作成のため、まだ Red）

## I4 実データ計測（2026-11-18、メイン）

この PC の `~/.claude`（472 ファイル・880MB）で、`scanIncomplete` を `makeLocalExec`（timeout は herdr と同じ既定 30 秒）で動かし、Python 版（py_oracle の `scan_incomplete`）と比べた。完了扱いは両方とも実ファイル（`loadDoneMap`）を使用。会話の中身は記録していない。計測スクリプトはスクラッチパッドに置いたもので、リポジトリには入れていない。

| 項目 | strict=false | strict=true |
|---|---|---|
| JS の所要秒数（一覧の取得を含む） | 2.44 秒 | 2.42 秒 |
| Python 版の所要秒数 | 2.78 秒 | 2.82 秒 |
| 候補件数（JS / Python） | 132 / 132 | 86 / 86 |
| 署名・並び順・tier / strength / last_ts / signals | すべて一致 | すべて一致 |

exec の内訳（strict=false、1 回目の計測）:

- 一覧（loadSessions）1 回: 約 0.45 秒・3.2MB
- 1 回目の取得（先頭・末尾 10 行）: 合計 17.1MB。7MiB で区切るため 3 回に分かれ、各 0.3〜0.7 秒
- 2 回目の取得（全行の取り直し）: 11〜12 ファイル（472 ファイル中）、1 回・2.5MB・約 0.03 秒。件数が回によって違うのは、書き込み中のこのセッションのファイルが入るかどうかの差

判断:

- N-1 の 60 秒目標は大きく下回る。1 回の exec も最長 0.75 秒で、既定 timeout（30 秒）にも余裕がある
- 全行を取り直すファイルは全体の約 2.5% で、先頭・末尾 10 行と 4KB の値は**変えない**
- 1 回目の取得は 3 回の exec のたびに find / grep / awk を全部やり直している（readChunked の作り）。この PC では合計約 1.6 秒で問題ないが、別マシン（転送が遅い・データが多い）で遅くなったら、まずここを見る

## lib のリファクタ（2026-11-18、メイン）

- 同じ動きの小さな関数を `jsonl.js` の export にまとめた: `isDict`（5 ファイル）・`pyTruthy`（detail / search、prstate の `truthy` は別名 import）・`getOr`（sessions）・`pyInt`（incomplete / triage / prstate）
- session_id の確認は detail.js・incomplete.js も `launch.js` の `isValidSessionId` を使う
- `pyStr` は 3 ファイルで動きが違う（Python の `str()` を、repr・JSON・String と場面ごとに再現）ため、まとめずに残した
- テストは変えていない。前後とも `npm test` 234/234 pass

## spec の見直し（2026-11-18、Codex とのクロスレビュー）

Codex（gpt-6.2-sol、読み取り専用）に spec を実装・計測結果と突き合わせてもらい、指摘 20 件をメインが実物で確かめて振り分けた（記録は `.cross-review/20261118-resume-mod-spec/triage.md`）。採用 14・却下 2・保留 4。採用分は spec に反映済み（spec の Changelog 2026-11-18）。

却下:

- 既定ブランチ不明時の `main` フォールバック → Python 版と同じ（R9-1）
- トリアージの署名にマシンを入れる → 同じ UUID・同じ last_ts が別マシンに入れ替わる場合しか効かない

採用のうち、lib の変更が要るもの（TDD で行う）:

- PR の手がかり: `extractPrHints` に渡す「元の行」を返す lib 関数が無い（`loadDetail` は表示用の messages/items だけ）。I7 より前に追加する
- `resumeCommand` が session_id を検証していない（spec 差分 6「全操作で検証する」と合わない）

保留 → 2026-11-18 に利用者が決定（spec に反映済み）:

- 要約の鮮度判定（R6-4）: 保存時に一覧の概数も記録し、一覧のマークは概数・詳細は実数で判定する
- 7 MiB を超える 1 行の読み飛ばし（E-6）: 一覧・詳細・未完了走査も `partial` を返し、画面に伝える
- 複数の text ブロックをまたぐ語（R3-2）: 直す。絞り込みに使う語（probe）を空白でも区切る（空白を含まない断片は必ず 1 ブロックに収まるため）
- 画面の細部（選択と詳細表示の関係、一括完了の N は絞り込み後か全件か など）→ I7 の計画で決める

`.cross-review/` は `.gitignore` に追加した。

## 次の lib 変更（TDD、I7 より前）

| ID | 内容 | 対象 | 状態 | 確認結果 |
|---|---|---|---|---|
| I8 | 検索の probe を空白でも区切る（複数ブロックをまたぐ語の取りこぼし） | `lib/search.js`、search.test.js、フィクスチャ | done | 下記「I8 の実装と実データ確認」 |
| I9 | `partial` を一覧・詳細・未完了走査の戻り値でも返す（E-6） | `lib/{sessions,detail,incomplete}.js`、各テスト | done | 戻り値は `{sessions, partial}` / `{messages, items, partial}` / `{candidates, partial}`（利用者の決定）。3 関数とも `{chunkSize, timeout}` を受ける。既存テストの呼び出しは受け取り方だけ直した。追加テストは `copyHomeWithOversizedLine`（helpers/fixtures.js）で分割単位を超える行を足したホームを使う |
| I10 | PR の手がかり用に、セッションの JSONL の元の行を返す関数を足す（R9-1） | `lib/detail.js`、detail.test.js | done | `loadSessionEntries(exec, machine, sid, {chunkSize, timeout}) -> {entries, partial}`。`loadDetail` はこの結果から作る。PR 系 4 セッションで `extractPrHints(entries)` が Python 版と一致 |
| I11 | `resumeCommand` で session_id を検証する（差分 6） | `lib/launch.js`、launch.test.js | done | 不正なら `Error("invalid session_id")`（openSession と同じ） |
| I12 | 要約の保存・判定の形を R6-4 に合わせる（概数と実数） | `lib/summary.js`、summary.test.js、design.md | done | 保存の形 `{summary, message_count, list_msg_count, generated_at}`。`makeSummaryEntry`（partial なら null）と `isSummaryMarkedInList`（概数）を追加。`isSummaryFresh`（実数）は変えていない |

いずれも design.md の契約を先に直してから、テスト（Red）→ 実装の順で行った（2026-11-18、メイン）。`npm test` 259/259 pass。lib に Node 組み込み・`.{0,` が無いことを grep で確認。

### I8 の実装と実データ確認（2026-11-18）

- フィクスチャ: SEARCH に 2 つの text ブロックにまたがる行を 1 行追加（`gen-fixtures.py`。後ろの行の時刻を変えないよう、前の行と同じ時刻）
- 最初は「空白で区切った断片のうち最長のもの」で grep したが、実データで `pull request` が 30 秒かかった（`request` を含む候補行が 268MB）。そのため、**断片すべてを含む行だけ**を拾う形にした（最長の断片で grep → 残りで順に grep）。転送量を見るテスト（exec の回数）を追加
- 実データ（この PC の `~/.claude`）の 10 語で、本文の Hit が Python 版と完全に一致（`herdr`・`README`・`テスト`・`設定`・`npm test`・`git status`・`pull request`・`を確認`・`the spec`・`Phase 3`）。会話の中身は記録していない
- 所要秒数（lib 単体）: 1 語は 2.6〜3.9 秒、`pull request` 3.2 秒・`git status` 7.8 秒・`npm test` 12.3 秒・`the spec` 18.1 秒。よく使う語の組み合わせは断片すべてで絞っても 64〜93MB になる。句全体を含む行と、複数ブロックの行だけに絞る案は、試算では半分から 6 分の 1 に減るが判定が複雑なため見送った（利用者の決定。spec R3-2 の既知の制約に記載）
- `npm test` と `the spec` は `partial=true`（7 MiB を超える候補行が 2〜3 行）。Python 版との一致には影響なし

## 明日の再開手順

1. ~~上の「未決」（T52 readChunked のテスト修正）を決める~~ → 2026-11-18 済み（案 A）
2. ~~I4 の残り~~ → 2026-11-18 済み（上の「I4 実データ計測」）: この PC の `~/.claude` で `scanIncomplete` の所要秒数を計測（N-1 の 60 秒目標）。2 回目の取得になったファイル数・1 回目の出力バイト数も記録し、先頭・末尾 10 行と 4KB の値を調整するか決める。Python 版と候補件数・署名を突き合わせる（会話の中身は記録しない）
3. ~~lib 全体のリファクタ判断~~ → 2026-11-18 済み（上の「lib のリファクタ」）:（重複している pyTruthy・session_id 検証の正規表現などを jsonl.js / launch.js に寄せるか）
4. ~~spec の見直し~~ → 2026-11-18 済み（上の「spec の見直し」。保留 4 件と lib の残作業 2 件あり）: 差分 3 の「稀な行」は実データで 411 件中 95 件に差が出たため文言を直すか。gh 応答が想定外のとき prstate が throw する点を画面側で受け止める
5. ~~I7 の計画~~ → 2026-11-18 済み（`i7-plan.md`。利用者の承認済み）。**次はここから: `i7-plan.md` の手順 1（実機の小さな確認）**。元の計画メモ: `herdr.d.ts`（`/mnt/c/Users/<user>/.config/herdr-app/herdr.d.ts`）と同じフォルダの既存 mods を参考に、mod.json / main.js / ui/*.js、install.sh、README.md を作り、check-mod.sh と実機で確認

# オーケストレーション台帳（I7 Phase 2: Red テスト作成、2026-11-20）

テスト計画は test-plan.md「I7 で追加するテスト」、契約は design.md の I7 の節（利用者の承認済み）。

共通の受け入れ基準:

- 担当のテストファイルが、`lib/<name>.js` が無いこと（`ERR_MODULE_NOT_FOUND`）によって**だけ**失敗する（Red）
- lib の実装は書かない。`tests/helpers/`・フィクスチャ・design.md・既存テストは変えない
- 実際の `~/.claude` や Herdr.app の設定フォルダを読まない・書かない（一時フォルダを使う）
- 並列中は担当のテストファイルだけを実行する（`npm test` の全体実行はメインが行う）

| ID | 内容 | 変更してよいファイル | 状態 | 確認結果 |
|---|---|---|---|---|
| R0 | launch.test.js の直し（`machine: ""`） | `tests/launch.test.js` | done（メイン） | 偽の `run` を実機に合わせた（`""` はこの PC、省くと表示中の Space のマシン）。この PC 向けの 2 件が `created space not found` で Red、ほか 16 件 pass |
| R1 | aggregate のテスト | `tests/aggregate.test.js` | done | 14 件 Red（ERR_MODULE_NOT_FOUND のみ）。契約どおりの仮実装で 14/14 pass を担当が確認（リポジトリ外、削除済み）。timeout するマシンは調べた時点では ok として `showMachine` に数える |
| R2 | store のテスト | `tests/store.test.js` | done | 17 件 Red（ERR_MODULE_NOT_FOUND のみ）。キーは加工しない、`JSON.stringify(v, null, 2)` の末尾に改行を付けない前提 |
| R3 | donequeue のテスト | `tests/donequeue.test.js` | done | 3 件 Red（ERR_MODULE_NOT_FOUND のみ）。キューの無い仮実装で重なり検出のテストが落ちることを担当が確認 |
| R4 | prcheck のテスト | `tests/prcheck.test.js` | done | 7 件 Red（ERR_MODULE_NOT_FOUND のみ）+ 偽の gh/git の前提確認 3 件 pass。例外の経路は「想定外の形の JSON」で通す（test-plan の文言を直した）。候補の無いマシンは exec も errors も無し、statuses に無いマシンは「接続できません」 |
| R5 | viewtext のテスト | `tests/viewtext.test.js` | done | 38 件 Red（ERR_MODULE_NOT_FOUND のみ）。`groups[].label` は分類名だけ（見出しは画面で組み立てる）、項目は元の形のまま入力順、絵文字なし |

全体監査（2026-11-20、メイン）:

- コミットなし。作業開始後に変わったファイルは、上の 6 つのテストファイルと i7-plan.md・ledger.md・test-plan.md だけ
- `cd herdr-mod && npm test`: 342 件中 pass 261・fail 81。fail の内訳は、新しい 5 ファイルの 79 件がすべて `ERR_MODULE_NOT_FOUND`（aggregate 14・store 17・donequeue 3・prcheck 7・viewtext 38）、launch の 2 件が `created space not found`（この PC の Space の作り方の不具合）。それ以外の既存テストは pass のまま
- 新しいテストが実際の `~/.claude` を読まないことを grep で確認（prcheck の `.claude` は一時ホームの中）

# I7 Phase 3: lib の実装 / Green（2026-11-20、メイン）

5 ファイルは合計で小さく、互いに独立していたため、分けて任せずにメインで順に実装した。テスト・フィクスチャ・design.md は変えていない。

| 対象 | 変更したファイル | 結果 | 実装の要点 |
|---|---|---|---|
| launch の `machine: ""` | `lib/launch.js` | launch 18/18 | `space.new` に `machine: machine ?? ""` を渡す（design.md 手順 5） |
| store | `lib/store.js` | 17/17 | 書き込みは store ごとに 1 本の Promise の列で直列化し、毎回読み直す。`getTriage` は無い・壊れている・空オブジェクトなら null |
| donequeue | `lib/donequeue.js` | 3/3 | マシンごとの Promise の列。失敗は後続に伝えない（列の末尾は `catch` 済みのものにつなぐ） |
| aggregate | `lib/aggregate.js` | 14/14 | 3 関数とも `collectFromMachines` → statuses の順に連結 → 既存の並べ替え。`loadDoneMap` は fn の中で呼ぶので、reject はそのマシンのエラーになる |
| prcheck | `lib/prcheck.js` | 10/10 | gh の有無はマシンごとに並行に調べ、errors は statuses の順。statuses に無いマシンは後ろに unreachable として足す。判定は全マシン共通のワーカー `concurrency` 本で回す |
| viewtext | `lib/viewtext.js` | 38/38 | `diffStaleSessions` は Python 版 UI のコードをそのまま移植（最初の「:」で分ける） |

Refactor: prcheck の「この PC」表示を viewtext の `machineName` に寄せた。それ以外は、既存 lib の関数を組み合わせるだけの薄い層なので変更不要と判断した。リンターはこのリポジトリに設定が無い。

監査:

- `cd herdr-mod && npm test`: 342/342 pass
- 新しい lib に Node 組み込み・`.{0,`・herdr / gpui の import が無いことを grep で確認（store.js のコメントの `node:fs/promises` だけ）
- コミットなし

# 区切り（spec N-7）: Red → Green → Refactor（2026-11-20、メイン）

実機で一覧が読み込み中のまま終わらなかった件（spike.md「一覧が読み込み中のまま終わらない件」）への対応。spec・design・test-plan の差分は利用者が承認。

- Red: `pace.test.js`（新規）と、safety / sessions / search / detail / incomplete / aggregate / prcheck の各テストに `[N-7]` を 21 件追加。既存 342 件は pass のまま、21 件が `lib/pace.js` と `extractPrHintsAsync` が無いことで失敗するのを確認
- Green（1 件ずつ）: `lib/pace.js` → `parseJsonlAsync`・`extractPrHintsAsync`（1 行分の処理を同期版と共有）→ `readChunked`（UTF-8 のバイト数の計算を 16,384 文字ごとに区切る）→ `loadSessions` → `searchMachine`・`loadSessionEntries`・`loadDetail` → `scanIncomplete` → `checkPrStates`・`listAll`/`searchAll`/`scanAll`（1 つの pace を共有）
- Refactor: 一覧の preview は先頭 70 文字しか使わないのに、本文全体の空白を 1 文字ずつ詰めていた（実機で止まった位置）。必要な文字数がそろった時点で打ち切る `collapsedPrefix` に置き換えた。旧実装との一致をランダムな入力 2 万件 × 6 通りの長さで確認（不一致 0）
- 画面: `main.js` で区切り（`cx.timer.after(0)` を待つ）を渡し、読み込みの上限時間（世代番号で見張る）を入れた

監査:

- `cd herdr-mod && npm test`: 363/363 pass
- `tests/check-mod.sh`: exit 0（check passed）
- 変更した lib に Node 組み込み・`.{0,`・herdr / gpui の import が無いことを grep で確認
- 実機の結果は spike.md「区切りを入れた後の実機確認（2026-11-20）」
- コミットなし


# I7 手順 4・5: 画面と導入（2026-11-20、メイン）

画面は 1 つずつ作り、そのたびに `tests/check-mod.sh` と実機で表示を確かめた（実機の結果は spike.md「区切りを入れた後の実機確認」「残りの画面の実機確認（2026-11-20 夜）」）。

| 対象 | ファイル |
|---|---|
| 画面 | `claude-resume/mod.json`・`main.js`・`ui/common.js`・`ui/list.js`・`ui/search.js`・`ui/detail.js`・`ui/incomplete.js` |
| 導入 | `install.sh`・`README.md` |

実機で見つかり、TDD で直した lib の不具合（test-plan.md「残りの画面の実機確認で追加したテスト」）:

- 分割単位 7 MiB → 5 MiB（hc exec 経由の出力上限 6 MiB）。取得はマシン側で文字の境目で切り、バイト数を返す
- 長い prompt を一時ファイル経由で claude に渡す（引数の上限約 32,000 文字）
- 行の分割を正規表現から `split` に、PR の URL の正規表現を含みうる行にだけ当てる

spec（N-7 追記・N-8 追加・R3-5・E-6・R10-4）と design（§3 の remote / summary・§4・§5）は更新済み。spec の変更は利用者の「一気にやっていい」の指示のもとで行ったもので、事後の確認が要る。

監査:

- `cd herdr-mod && npm test`: 367/367 pass（2026-11-27 に再実行して確認）
- `tests/check-mod.sh`: exit 0（check passed）
- インストール先は正式な版（一時修正なし）
- コミットなし

残り: クリックが要る実機確認（利用者に依頼）、N-1 の計測、作業フォルダの扱い（promote / archive）の提案。

# I7 手順 6: 実機の確認と記録（2026-11-27、メイン）

- クリックが要る操作を利用者が確認し、すべて問題なし
- N-1 を画面で計測し、すべて目標内（一覧 0.96 秒・検索 `未完了` 1.08 秒・`herdr` 5.20 秒・未完了走査 5.18 秒、約 1.09 GB）。spike.md「N-1 の計測とクリックの確認（2026-11-27）」
- インストール先は正式な版に戻した（main.js がソースと一致）
- `npm test` 367/367 pass、`tests/check-mod.sh` exit 0
- コミットなし

I7: done。
