# データ取得方式の計測（2026-11-16）

ADR 0002 の Consequences にある未決事項「別マシンのセッションをどう読むか」を決めるため、試作 mod で計測した。試作 mod は計測後に削除済み。

## 環境

- Herdr.app（Windows）+ herdr-core、`machines()` は `null`（この PC = Windows）と `wsl` の 2 台
- WSL の `~/.claude/projects`: JSONL 747 ファイル・約 810MB（うち `subagents/` 配下 284）、トップレベル 463
- サイズ分布: 中央値 約 530KB、90 パーセンタイル 約 2.1MB、最大 約 28MB、1 MiB 超は 191 ファイル
- Windows 側には `~/.claude/projects` が無い

## mod API の制約（`herdr.d.ts`）

- `exec`: 出力最大 8 MiB、timeout 既定 30 秒・最大 10 分、`on` で別マシンで実行（作業フォルダはそのマシンのホーム）
- `readTextFile`: 最大 1 MiB（超えるとエラー `Text file exceeds 1 MiB`）

## mod から WSL への計測結果

| 処理 | 所要 | 結果 |
|---|---|---|
| `exec` 1 往復（`printf "$HOME"`） | 81ms | 往復の固定費は約 80ms |
| `find` でセッション一覧（463 件、mtime・size 付き） | 83ms | 60KB |
| `grep -r -l -i -F` で一致ファイル列挙 | 363ms | — |
| `cat` で 4MB 転送 | 202ms | 毎秒 20〜30MB 程度 |
| `tail -c 200000` | 82ms | — |
| `readTextFile`（470KB） | 84ms | 読めた |
| `readTextFile`（4MB） | — | 1 MiB 超でエラー |
| `grep -o -E '.{0,150}kw.{0,150}'` | 120 秒超 | timeout。長い行への範囲付き正規表現は実用にならない |
| `claude --version` / `gh --version` | 約 90ms | どちらも WSL の PATH にあった（`exec` は利用者の実環境の PATH を使う） |

Windows（`on: null`）では `sh` / `claude` / `gh` のいずれも `program not found`。

## キーワード検索の絞り込み（WSL 内で計測）

キーワード `herdr`（このリポジトリで一致が非常に多い語）の場合:

| 方式 | 出力 | 所要 |
|---|---|---|
| 一致行をそのまま（subagents 除外） | 72MB | 0.1 秒 |
| 構造キーで user / assistant の本文行に絞る | 1,452 行・7.7MB | 0.1 秒 |
| awk で一致前後 150 字を切り出し | 3.3MB | 6.5 秒 |

日本語キーワード `未完了` で構造キー方式: 90 行・0.5MB・0.04 秒。

一致行の内訳（tool_result / tool_use を除いた残り）は、`attachment` が 27.9MB、`api-request-blob` が 10.2MB で大半を占めた。検索対象の user / assistant 本文は合計 2.5MB 程度。

構造キー方式のフィルタ:

```sh
grep -r -i -F --include='*.jsonl' --exclude-dir=subagents "$KW" .claude/projects \
  | grep -F -e '"message":{"role":"user"' -e '"message":{"model"' \
  | grep -v -F -e '"type":"tool_result"' -e '"type":"tool_use"'
```

引用符付きのキー（`"message":{"role":"user"` 等）は、JSON 文字列値の中では `\"` とエスケープされる。そのため、行の構造部分にしか現れない。

## 結論（仕様へ反映する方針）

1. マシン側では `sh` + POSIX ツール（`find` / `grep` / `tail`）で行を絞り、JSON の解析と本文判定は mod 内の JS で行う。`readTextFile` には頼らない
2. 一致が多い語は 8 MiB 上限に近づくため、件数の上限か分割取得が必要
3. 範囲付き正規表現（`.{0,N}`）をマシン側で使わない
4. `sh` が無いマシン（Windows）は今回対象外とし、「未対応」と表示する（2026-11-16 利用者判断）
5. 要約・トリアージ・PR 判定は、そのマシンの `claude` / `gh` を `exec` で呼ぶ

# I7 画面の前提確認（2026-11-18）

`i7-plan.md` の手順 1。試作 mod `cr-spike` を Windows 側の `mods/` に置き、`herdr-app do tab.new '{"mod":"cr-spike","props":{…}}'` で開いて確かめた。結果は `props` で動きを切り替え、保存ファイルと `herdr-app shot` で読んだ。試作 mod・試作データ・試作で作ったタブと Space は確認後に削除済み。

## 結果

| 確かめたこと | 結果 |
|---|---|
| `main.js` から `./lib/a.js`、さらに `lib/a.js` から `./b.js` を import | `herdr-app check` が通り、実機でも読めた。lib は `claude-resume/lib/` のままでよい |
| `localStorage` がタブ（mod のコピー）をまたいで共有されるか | **共有されない**。タブごとに `data/<mod>/store-<hash>.json` ができ、2 つ目のタブでも `count` は 1 から始まった |
| `fs/promises` の書き込み | `~/.config/...` のように `~` を付けると展開されない（`mkdir`・`writeFile` はエラーにならず、`readFile` だけが「見つかりません」で失敗）。`appHome()`（herdr.d.ts。例: `C:\Users\<user>\.config\herdr-app`）を頭に付けた絶対パスなら書けて読めた |
| `tab.new {mod}` で作ったタブに表示が切り替わるか | 切り替わる（`herdr-app status` の `tab` が新しいタブになり、画面にも mod が出た） |
| `space.new` の直後に `spaces()` に新しい Space が見えるか | `run` と同じ同期処理の中では**見えない**。`await Promise.resolve()` を 1 回挟むと見える。launch.js は `await run(...)` の後に `await getSpaces()` を呼ぶので、この点は成り立つ |
| `space.new` で `machine` を省いたとき | mod から呼ぶと**表示中の Space のマシン**（今回は `wsl`）に作られた。この PC に作るには `machine: ""`（空文字）を渡す（`herdr-app commands` の説明とも一致）。launch.js は `machine` が null のとき省いているため、直す必要がある |
| `run(...)` の戻り値 | `null`（id は返らない） |
| ブラウザで URL を開く | `exec("explorer.exe", [url])`（`on` なし）で既定のブラウザに開いた。**成功しても終了コードは 1**（約 1.1 秒）。終了コードでは成否を判断できない |

## 想定外だったこと

- **`localStorage` の書き込み先が別の mod にずれる**。`run("space.new", …)` の直後に `await Promise.resolve()` を挟み、その後で `localStorage.setItem` を呼ぶと、同梱の `tabs` mod の `data/tabs/store.json` に書き込まれた（2 回とも再現。挟まない場合は自分の保存先に入った）。`init` で `const s = localStorage` と掴んだ参照でも、グローバルでも、条件がそろうと起きる可能性がある。launch.js の `await run(...)` はこの条件に当たる
- **ソースを書き換えると、開いているコピーがすべて読み込み直され `init` が再実行される**。試作では、Space を作る `init` が書き換えのたびに全タブで走り、試作 Space が 12 個できた。本番の mod は `init` で副作用（Space やタブを作る、ブラウザを開く等）を起こさない
- `herdr-app check` は mod のフォルダに `gpui-kit.d.ts` と `jsconfig.json` を書き出す

## 画面の設計への反映

1. 保存は `localStorage` を使わず、`fs/promises` で `${appHome()}/data/claude-resume/` の下に JSON で置く（タブをまたいで共有でき、書き込み先のずれも起きない）。`lib/store.js` は `getItem`/`setItem` を持つ保存先を受け取る形のままにして、画面側でファイルに書く保存先を作って渡す
2. launch.js は machine が null のとき `machine: ""` を渡すように直す（spec・design・テストに足して TDD で直す）
3. PR を開く: `exec("explorer.exe", [url])` を使い、reject したときだけ URL のコピーに切り替える（終了コードは見ない）。開けたかどうかは確かめられない
4. `init` では読み込みの開始だけを行い、Space やタブを作る処理はボタン・キーの操作からだけ呼ぶ
5. `install.sh` と `.gitignore` で `gpui-kit.d.ts` と `jsconfig.json` を扱う（check-mod.sh を実行するとリポジトリの `claude-resume/` にも書き出される）

# 一覧が読み込み中のまま終わらない件（2026-11-20）

`i7-plan.md` の手順 4 で一覧画面を実機で開いたところ、「読み込み中…」のまま終わらず、エラーも出なかった。mod の中から `${appHome()}/data/claude-resume/debug-*.json` に区間ごとの記録を書いて切り分けた（記録用のコードと記録ファイルは確認後に削除済み）。

## 結果

| 確かめたこと | 結果 |
|---|---|
| どこで止まるか | `probeMachines` は 0.1 秒、一覧の取得（exec 1 回、約 297 万文字）は 0.7 秒で返る。その後の解析（`loadSessions` の同期処理）の途中で止まる。止まる位置は、解析を速くすると後ろへずれた（history の分割 → 121 件目の preview） |
| 同じ処理を Node で動かすと | 取得を含めて 0.6 秒、うち JS の処理は 40ms ほど（432 件） |
| Herdr.app の JS エンジン | QuickJS（`herdr-app.exe` の文字列で確認）。解析は Node よりかなり遅い（130 万文字を 1 文字ずつ読むループで 136ms） |
| await の後に同期処理を続けたとき | 50・100・200・400ms は完走。**500ms 以上は黙って打ち切られる**（例外にならず `catch` にも `finally` にも来ない。`herdr-app status` の `errors` も空） |
| `await Promise.resolve()`（microtask）で区切る | 区切りにならない。200ms × 3 回目（合計 600ms 前後）で打ち切られた |
| `cx.timer.after(0, …)` を await して区切る | 区切りになる。200ms × 5 回（合計 1 秒）が完走した。`fs.writeFile` などホストの非同期処理を await しても区切りになる |

## 分かったこと

- Herdr.app は、`cx.spawn` の処理がホストへ戻らずに JS を約 0.5 秒以上走らせると、その処理を黙って止める（AGENTS.md・herdr.d.ts には書かれていない）
- 一覧の解析は、Node では速くても QuickJS では 0.5 秒を超える。データ量（`~/.claude/projects` 931MB、セッション 432 件）が増えればさらに長くなる。検索・会話詳細・未完了の走査・PR の確認も、大きな出力を同期で解析するので同じことが起きうる
- 打ち切られると `loading` が戻らず、再読み込みも押せなくなる

## 対応の方向（2026-11-20 に利用者が決定し、spec N-7・R10-4 として実装済み）

- lib の重い処理（`readChunked` の UTF-8 バイト数の計算、`parseJsonl`、一覧・検索・詳細・未完了の解析ループ）が、一定時間ごとに呼び出し側から渡された「区切り」（mod では `cx.timer.after(0)` を await する関数）を待つようにする。lib は herdr を import しないままにする
- 画面側は、打ち切られても `loading` のまま固まらないよう、読み込みに上限時間を設けて「読み込みに失敗しました」を出す

# 区切りを入れた後の実機確認（2026-11-20）

lib に区切り（spec N-7）、画面に読み込みの上限時間（R10-4）を入れたあと、作業中の Space を避けて確認用の Space（`space.new` に `focus: false`）を作り、そこへ `tab.new {mod, focus: false}` で開いて確かめた。撮影のときだけ表示を切り替え、すぐ元の Space とタブに戻した。確認後に Space は閉じた。

| 確かめたこと | 結果 |
|---|---|
| 一覧の読み込み | 読み込み中のまま止まらずに終わった。434 件、今日 12・今週 39、プロジェクト別の件数、上部に「⚠ この PC: 未対応」。ソースの入れ替えで読み込み直したときも、裏のタブのまま 8 秒以内に終わっていた（N-1 の正式な計測はまだ） |
| 一覧の行 | 最初は 1 行も出なかった。`v_virtual_list` の行の描画の中で `on_click` を呼ぶと例外になるため（gpui-kit.d.ts に明記。例外は `status` の `errors` にも出ない）。クリックはリストの `on_item_click(key, cx)`（key は `get_key` の値）で受けるように直して出た |
| 改行を含むセッション名 | 2 行に折り返して隣の行に重なった。表示では改行を空白にするように直した |
| 読み込みの上限時間 | インストール先のコピーだけ上限を 300ms にして確かめた。「⚠ 読み込みに失敗しました: 時間内に終わりませんでした」が出て、再読み込みが押せる。10 秒後も件数は 0 のままで、後から届いた結果は捨てられた。確認後に元のコードへ戻した |

まだ確かめていないもの: 検索・会話詳細・未完了走査・PR の確認での区切り（画面ができてから確かめる）、N-1 の計測。


# 残りの画面の実機確認（2026-11-20 夜）

詳細・検索・未完了・PR の画面を作り、前回と同じやり方（確認用の Space に `focus: false` で開き、撮影のときだけ切り替える）で表示を確かめた。インストール先だけに一時修正（`// TEST-ONLY`）を入れて表示を切り替え、終わったら `sh install.sh` で正式な版に戻した。確認用 Space は閉じた。

## 表示を確かめたもの

| 画面 | 結果 |
|---|---|
| 一覧 | 表示まで確認（前回と同じ） |
| 未完了 | 137〜140 件の候補とカード。PR の確認は 17 秒で終わり、バッジと一括完了のバーが出た |
| 会話詳細 | いちばん重い会話を開けた（分割単位を 5 MiB にした後） |
| 検索 | `herdr` で 4,198 件 |

## 分かったこと（Herdr.app の制約。AGENTS.md・herdr.d.ts には書かれていない）

| 確かめたこと | 結果 | 対応 |
|---|---|---|
| WSL などへの exec の出力 | hc exec は stdout を常に base64 で返す。base64 で 8 MiB を超えると「`herdr.exec`: hc exec: 」で失敗する（元の大きさで 6,200,000 バイトは成功、6,400,000 バイトは失敗） | 分割単位を 7 MiB → 5 MiB（spec N-8）。マシン側で文字の境目で切り、取得したバイト数を返す |
| exec の引数の長さ | 合計が約 32,000 文字を超えると「cannot run hc: ファイル名または拡張子が長すぎます。(os error 206)」 | AI 要約・トリアージの長い prompt は、マシン側の一時ファイルに分けて書き足してから claude に渡し、終わったら消す（spec N-8） |
| 正規表現 | QuickJS の正規表現は数 MB の文字列で 0.5 秒を超え、PR の確認が止まった | 行の分割は `split`、PR の URL の正規表現は含みうる行にだけ当てる（spec N-7） |
| `focus: false` で作ったタブ | 最初に表示されるまで init が走らない | 確認のときは一度表示してから元に戻す |
| mod のファイルの書き換え | 書き換えで読み込み直されるとは限らない | 確かめるときはタブを閉じて開き直す |

まだ確かめていないもの: クリックが要る操作（test-plan.md「進み具合」の残り）、N-1 の計測。

# N-1 の計測とクリックの確認（2026-11-27）

## クリックが要る操作

利用者が実機で確かめ、すべて問題なかった（2026-11-27）。対象は `keys.json` の `ctrl-shift-r` で開く、↑↓・Enter・Esc、コピー、開く（既存 Space・新しい Space）、AI 要約、完了にする、AI トリアージ、PR バッジでブラウザ、一括完了、ライト・ダーク。

## N-1 の計測

インストール先の `main.js` だけに一時的な計測コード（`// TEST-ONLY`）を入れた。確認用の Space に `focus: false` で開き、一度だけ表示して元に戻した。終わったら `sh install.sh` で正式な版に戻し（ソースと一致）、Space は閉じた。

- 規模: `~/.claude/projects` の直下の `*.jsonl` 529 件、`subagents/` 327 件、計 1,091,067,724 バイト（約 1.09 GB）
- 一覧は、init から一覧の結果を画面の状態に反映するまでを測った。検索と走査は、画面と同じ関数（`searchAll`・`scanAll`。区切りは画面と同じ `cx.timer.after(0)`）を mod の中で順に呼んで測った。描画の時間は含まない
- 1 回だけの計測

| 項目 | 目標 | 結果 | 件数 |
|---|---|---|---|
| 一覧の初期表示 | 5 秒以内 | 0.96 秒 | 467 件 |
| 検索 `未完了` | 3 秒以内 | 1.08 秒 | 303 件（partial なし） |
| 検索 `herdr` | 10 秒以内 | 5.20 秒 | 4,401 件（partial なし） |
| 未完了の全件走査 | 60 秒以内 | 5.18 秒 | 候補 158 件（partial なし） |

すべて目標内。

## そのほか

- インストール先の `gpui-kit.d.ts`・`jsconfig.json`: `install.sh` はコピーしないが、Herdr.app が mod を読み込むときに mod のフォルダへ書き出す（`gpui-kit.d.ts` の更新日時が、利用者が mod を開いた時刻に変わった。同梱の `hc-claude-resume` にもある）。test-plan の「入らない」は、`install.sh` が持ち込まないことを確かめる項目として満たす
