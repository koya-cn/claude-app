# I7 計画: 画面と導入（2026-11-18）

lib（I1〜I6・I8〜I12、259/259 pass）を使って、Herdr.app で動く画面（`mod.json` / `main.js` / `ui/*.js`）と導入（`install.sh` / `README.md`）を作る。計画は利用者の承認済み。

進み具合: 手順 1 は済み（2026-11-18、結果は `spike.md` の「I7 画面の前提確認」）。手順 2 は済み（spec・design・test-plan を利用者が承認。I7 の Red テストを作成し、342 件中 81 件が意図どおり失敗。`ledger.md` の「I7 Phase 2」）。手順 3 は済み（2026-11-20、lib 5 ファイルと launch.js の修正で `npm test` 342/342 pass。`ledger.md` の「I7 Phase 3」）。手順 4 は着手（2026-11-20、`mod.json`・`main.js`・`ui/common.js`・`ui/list.js` を作成。実機で一覧が読み込み中のまま終わらなかったのは、QuickJS 上の処理が約 0.5 秒で黙って止められるためで、lib に区切りを入れる spec N-7 と読み込みの上限時間 R10-4 を TDD で入れて解決。`npm test` 363/363 pass。一覧は実機で表示まで確認済み。`spike.md` の「区切りを入れた後の実機確認」。次は詳細の画面）。手順 1 の結果で、保存は `localStorage` ではなく `fs/promises`（`${appHome()}/data/claude-resume/`）にし、launch.js の machine が null のときの渡し方を直すことになった（手順 2・3 で spec・design・テストに入れる）。

## 決まったこと

利用者の決定:

- 画面の形は「一覧 ⇔ 詳細の切り替え」。Python 版のモーダルと同じ動きで、Enter・クリックで詳細を開き、Esc で戻る。↑↓ は選択だけ
- 一括完了（「マージ済み N 件を完了にする」）の N は、絞り込み後の候補から数える（Python 版と同じ）
- 未完了カードの保存済み要約は、一覧の概数（`isSummaryMarkedInList`）で判定する。spec R6-4 の「カードは実数」を直す（候補に本文の数が無く、実数を得るにはカードごとに会話の取得が要るため）
- PR バッジを押すとブラウザで PR を開く。開けなければ URL をコピーする

計画で決めたもの（Python 版に合わせる。spec に書く）:

- 検索から開いた詳細の「完了にする」は、一覧に同じ `sessionKey` があればその `last_ts` を使い、無ければ押せなくする
- 完了の解除ボタンは作らない（Python 版の画面にも無い）。`strict` の切り替えも作らない（常に false）
- 確認は画面内の確認欄で行う。同梱の `confirm` mod は確定時に herdr コマンドを run するだけで、mod 内の処理を続けられないため
- マシン名は 2 台以上のときだけ出し、null は「この PC」。spec に無い文言（claude が使えるマシンが無い・開けなかった）は Python 版に合わせる
- 開くキーは README で、`keys.json` に `ctrl-shift-r` → `tab.new {mod: "claude-resume"}` を案内する（実機の keys.json で未使用を確認済み）。自動では書き換えない
- `mod.json` は `{"place": "none"}`

## 手順

### 1. 実機の小さな確認（spike）

最小の `main.js` で、次の前提を確かめる。結果は `spike.md` に追記する。

- `main.js` から `./lib/*.js` を import して `herdr-app check` が通るか。サブフォルダからの import は既存 mod に例が無い（同じフォルダの `./x.js` は動いている）。通らなければ lib をフォルダ直下に置く
- `localStorage` がタブ（mod のコピー）をまたいで共有されるか。AGENTS.md には「per mod copy」とあり、実体は `~/.config/herdr-app/data/<mod>/store.json`。共有されなければ `fs/promises`（`~/.config/herdr-app` 配下に書ける）を使う
- `tab.new` で作ったタブに表示が切り替わるか。`space.new` の直後に `spaces()` に新しい Space が見えるか（launch.js の前提）
- ブラウザで URL を開く手段。herdr.d.ts と AGENTS.md の範囲では、URL を開くコマンドは見つからなかった。`exec("explorer.exe", [url])`（`on` を省くとこの PC＝Windows で動く）を試す

### 2. 仕様と契約（SDD）

- `spec.md`: 「画面」の節を足す（上の決定・画面の構成・各ボタン・空表示や進行中の文言）。R6-4 のカードの判定を直す。Changelog に書く
- `design.md`: 下の新しい lib モジュールの契約と、画面の責務の一覧（保存キー、timeout の上限、例外の受け止め、partial の表示）
- `test-plan.md`: 新しい lib モジュールのテストと、実機の確認項目の一覧
- ここで利用者の確認をもらう（s-t-dev の Phase 1・2 の承認）

### 3. Herdr に依存しない lib の追加（TDD）

どれも引数で `exec` や `storage` を受け取り、herdr・gpui は import しない。テストは `herdr-mod/tests/` に足し、Red を確かめてから実装する。

| モジュール | 役割 | 使う既存の関数 |
|---|---|---|
| `lib/aggregate.js` | 全マシンの一覧・未完了走査・検索を取りまとめる（probe → 各マシンの取得 → マージ）。返す値は `{sessions/candidates/hits, errors, partial, showMachine}`。マシンごとのエラー文は `machineMessage` のもの | `probeMachines`・`collectFromMachines`・`machineLabelVisible`・`mergeSessions`・`sortCandidates`・`sortHits` |
| `lib/store.js` | `getItem`/`setItem` を持つ保存先を受け取り、要約（`sessionKey` ごと）・トリアージ（署名つき）・PR の保存（マシンごとの `{prs, links}`）を読み書きする。壊れた JSON は空として扱う | `makeSummaryEntry`・`sessionKey` |
| `lib/donequeue.js` | 同じマシンへの完了の書き込みを 1 件ずつ並べる（R7-3）。一括完了は候補ごとの成否を返し、成功したものだけ消せるようにする（E-3） | `saveDone`・`removeDone` |
| `lib/prcheck.js` | マシンごとに「probe が ok → `ghAvailableOn`」の順に確かめる。候補ごとに `loadSessionEntries` → `extractPrHints` → `resolvePrState` を呼ぶ。1 候補の例外は `status: "error"`・「判定に失敗: <文言>」にして残りを続け、その候補の保存は更新しない（R9-1）。同時に走らせる数に上限を付ける（Python 版は 6 並列） | `loadSessionEntries`・`extractPrHints`・`makePrDeps`・`ghAvailableOn`・`resolvePrState`・`isPrCacheFresh` |
| `lib/viewtext.js` | 表示の文言と集計: 一括完了の確認文（最大 5 行 + 「…ほかN件」）、PR バッジの文言、未完了のプロジェクト別件数（件数の多い順、R7-4）、トリアージの A/B/C への振り分けと「要再走査」、partial の文言 | `bulkDoneTargets`・`incompleteSignature`・`parseTriageItems` |

### 4. 画面（gpui）

- `herdr-mod/claude-resume/mod.json` と `main.js`。`main.js` は状態とキー操作を持ち、`checking()` の間は exec しない。読み込みは `cx.spawn` で行い、色は `theme()` のものだけを使う
- `ui/list.js`（左のフィルタ + 一覧）、`ui/search.js`、`ui/detail.js`（Turn の区切り・思考の折りたたみ・要約欄・操作ボタン）、`ui/incomplete.js`（カード・PR の操作バー・確認欄）、`ui/triage.js`、`ui/common.js`（行・ボタン・読み込み中・エラー帯）
- 1 画面ずつ作り、そのたびに `tests/check-mod.sh` と実機で確かめる（一覧 → 詳細 → 検索 → 未完了 → トリアージ → PR）

### 5. 導入

- `herdr-mod/install.sh`: `claude-resume/` を Windows 側の `mods/claude-resume/` にコピーする。ユーザー名は `check-mod.sh` と同じく exe の glob から決める。テスト用のファイル（package.json など）は入れない
- `herdr-mod/README.md`: 導入方法、キーの割り当て例、Python 版との違い（spec の差分）、既存の mod `hc-claude-resume`（hc の端末を復元したときに会話を再開する別機能）とは別物であること

### 6. 実機の確認と記録

- test-plan の「自動化しないもの」と spec の実機要件を 1 つずつ確かめる（ライト・ダークの両方）
- N-1 を画面で計測し、`~/.claude/projects` の規模と一緒に `spike.md` に書く
- `ledger.md` の I7 を done にし、README の Status を更新する。作業フォルダの扱い（promote / archive）を利用者に提案する

確認の基準:

- `cd herdr-mod && npm test` が全件 pass
- `tests/check-mod.sh` が `skip:` ではなく exit 0
- 実機で、一覧 → 検索 → 詳細 → 開く・コピー・要約 → 未完了の走査 → トリアージ → PR 確認と一括完了までを通す

## Herdr.app の mod API の要点（2026-11-18 調査）

出典は `/mnt/c/Users/<user>/.config/herdr-app/` の `herdr.d.ts`・`gpui-kit.d.ts`・`AGENTS.md` と、既存の `mods/*`。

- 形: `mods/<name>/main.js` だけが必須。`export default class X extends View` で、`init(props, cx)` は 1 回、`render(cx)` は `cx.notify()` のたびと Herdr の live data が変わったときに呼ばれる。`async close(cx)` は任意（上限 250ms）
- `cx` は持ち続けない（コールバックごとに渡されたものを使う）。`InputState.new` / `cx.focus_handle()` は init かイベントの中で作る（render の中では作れない）
- `checking()` が true の間（`herdr-app check` 中）も init と exec は実際に動くので、最初に `if (checking()) return;` で守る（例: `mods/hc-claude-resume/main.js`）
- `exec(command, args?, {cwd?, on?, timeout?}) -> Promise<{code, stdout, stderr}>`。出力は 8 MiB まで。timeout はミリ秒で、既定 30,000・上限 600,000。起動できないときと timeout で reject する。`on` を省くとこの PC（Windows）で動く
- `machines() -> {name, layout}[]`、`spaces() -> SpaceInfo[]`、`run(name, args) -> null`（同期で、id は返らない）
- クリップボードは `cx.write_to_clipboard(text)`、通知は `notify({title, body?, level?, timeout?})`
- タイマーは `cx.timer.after/every`。`setTimeout` は無い。非同期処理は `cx.spawn(async (cx) => …)` で行い、トップレベルの await はできない
- 保存は `localStorage`（Web Storage 互換 + `flush()`）。mod をまたいで共有するなら `shared(key)` / `setShared`（全 mod が再描画される）か `fs/promises`
- UI の部品
  - `"gpui-kit"` から: `div` / `svg` / `list` など
  - `"gpui-base"` から: `h_flex` / `v_flex` / `InputState` / `Input` / `Button` / `Tabs` / `Collapsible` / `v_virtual_list` / `ScrollHandle` / `TextView`。見た目は付いていないので、自分でスタイルを付ける
  - 読み込み中の表示はネイティブのアニメーション（`.spin(ms)` や `.frames([...], ms)`）で行い、タイマーで描き直さない
- 参考になる既存の mod
  - 入力欄と行: `mods/commander-board/main.js`
  - ↑↓・Enter・Esc: `mods/picker/main.js` の 236〜248 行目あたり
  - 読み込み中フラグと `cx.spawn`: `mods/changes/main.js` の 63〜113 行目あたり
  - コピー: `mods/machine-add/main.js` の 173 行目あたり
- 導入はフォルダを `mods/` に置くだけ。`installed.json` は同梱ファイルの台帳で、自作 mod は載らない
- できないこと: HTML・CSS・Node API・`setTimeout`。`fetch` と限定版の `fs/promises` などは使える
- `cx.spawn` の処理がホストへ戻らずに JS を約 0.5 秒続けると、黙って止められる（2026-11-20 実測。QuickJS で Node より大幅に遅い）。重い処理は `cx.timer.after(0)` を await して区切る（`await Promise.resolve()` では区切れない）。lib には `pause` で渡す（design.md「lib/pace.js」）
- `v_virtual_list` の行の描画の中では `on_click` などのハンドラを登録できない（例外になり、行が出ない）。クリックはリストの `on_item_click(key, cx)` で受ける。行の中で状態（`InputState.new` 等）も作れない

## 画面で受け止める例外と保存（調査で拾ったもの）

- `resolvePrState` の throw（R9-1）、`openSession` / `resumeCommand` の `invalid session_id` と `created space not found`、`saveDone` / `removeDone` の throw（E-3）、`loadDoneMap` の exec reject
- トリアージの timeout は `Math.min(triageTimeoutSec(n), 600)` 秒（R8-1）
- 要約の保存は `makeSummaryEntry`（partial なら null で保存しない）。一覧から開いたときだけ `listMsgCount` に `msg_count` を渡す
- PR の保存はマシンごとに分ける（R9-3）。error になった候補は保存しない

## 次のセッションの再開手順（2026-11-20 夜、手順 4・5 の実装まで完了時点。PC を落とす前に記録）

状態:

- 画面はすべて作成済み（`main.js`・`ui/common.js`・`ui/list.js`・`ui/search.js`・`ui/detail.js`・`ui/incomplete.js`）。`install.sh`・`herdr-mod/README.md` も作成済み
- `npm test` 367/367 pass、`tests/check-mod.sh` exit 0。インストール先は正式な版（一時修正なし）で、確認用 Space は閉じた
- 実機で表示を確かめたもの: 一覧・未完了（137〜140 件、PR の確認 17 秒で完了、バッジと一括完了のバー）・会話詳細（いちばん重い会話）・検索（`herdr` 4,198 件）
- 途中で直した lib の不具合（TDD 済み）: 分割単位 7 MiB → 5 MiB（hc exec 経由の出力上限 6 MiB）、取得を文字の境目で切りバイト数をマシン側で返す、長い prompt を一時ファイル経由で claude に渡す（引数の上限約 32,000 文字）、正規表現の行分割を文字列の split に、PR の URL 探しの事前判定。spec N-8・N-7 追記、design §3（remote / summary）・§4・§5 は更新済み

残り（2026-11-27 に 1〜4 と 5 の N-1 の計測まで済み。結果は spike.md「N-1 の計測とクリックの確認」。残りは作業フォルダの扱いの提案だけ）:

1. test-plan.md に、今回足したテスト（safety の文字の境目・分割単位の上限、summary の T32・T33 の N-8）と実機確認の結果を追記する
2. spike.md に「残りの画面の実機確認（2026-11-20 夜）」を書く: hc exec は stdout を常に base64 で返す・出力 6 MiB 上限・引数 os error 206・正規表現が重い・`focus:false` で作ったタブは最初に表示されるまで init が走らない・ファイルの書き換えでの読み込み直しは当てにならない（タブを閉じて開き直す）
3. ledger.md に I7 手順 4・5 の記録、README の Status を更新
4. 利用者にクリックが要る確認を頼む: 開く（既存 Space・新規 Space）・コピー・完了にする・AI 要約・AI トリアージ（59,000 文字の prompt で一時ファイル経由）・一括完了・PR バッジでブラウザ・↑↓/Enter/Esc・ライト/ダーク
5. N-1 の計測と、作業フォルダの扱い（promote / archive）の提案

実機確認のやり方: 確認用 Space を `space.new {focus:false}` で作り、`tab.new {space, mod, focus:false}` で開いてから一度表示して処理を始めさせる。撮影はスクラッチの peek スクリプトと同じく、撮るときだけ切り替えてすぐ元の Space とタブに戻す。インストール先だけに一時修正（`// TEST-ONLY`）を入れて表示を切り替え、終わったら `sh install.sh` で正式な版に戻す
