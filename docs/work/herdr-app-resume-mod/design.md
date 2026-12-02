# 設計（API 契約）

- 対象: [spec.md](spec.md) / [test-plan.md](test-plan.md)
- Status: draft（Phase 2 のテスト作成の前提。実装中に変える場合は、この文書とテストを同時に直す）。2026-11-18 に I7 の lib（aggregate / store / donequeue / prcheck / viewtext）・launch.js の `machine` の渡し方・§5 画面の責務を追加。2026-11-20 に lib/pace.js（区切り、spec N-7）と §5 の読み込みの上限時間を追加

テストはこの契約に対して書く。実装（`lib/*.js`）はこの契約を満たすように書く。

## 1. 置き場所

```
herdr-mod/
  package.json                 {"type":"module","private":true,"scripts":{"test":"TZ=Asia/Tokyo node --test \"tests/**/*.test.js\""}}
  claude-resume/
    mod.json  main.js  ui/*.js
    lib/
      jsonl.js  remote.js  machines.js  sessions.js  search.js  detail.js
      launch.js  summary.js  incomplete.js  triage.js  prstate.js
      aggregate.js  store.js  donequeue.js  prcheck.js  viewtext.js   （I7 で追加）
      pace.js                                                       （N-7 で追加）
  tests/
    helpers/local-exec.js      テスト用 exec（実際に sh を動かす）
    helpers/oracle.js          Python 版を呼ぶ
    oracle/py_oracle.py        Python 版の関数を呼んで JSON で返す
    fixtures/                  架空のホーム（home-a / home-b / home-empty）と bin/claude（偽物）
    *.test.js
```

`lib/*.js` は herdr と gpui-kit を import しない。マシンに触る関数は、引数で `exec` を受け取る。

## 2. 共通の型

```js
// herdr の exec と同じ形。テストでは helpers/local-exec.js が渡される
// exec(cmd: string, args: string[], opts: { on?: string|null, timeout?: number, cwd?: string })
//   -> Promise<{ code: number, stdout: string, stderr: string }>
// 起動できない・マシンに届かない・timeout のときは reject（Error.message は herdr の文言に合わせる。下記）
```

`exec` が reject するときの `Error.message`。実機で確認した文言に合わせる。

- プログラムが無い: `` `herdr.exec`: cannot run <cmd>: program not found ``
- timeout: `` `herdr.exec`: <cmd> took longer than <N> s on <machine> and was stopped ``
- マシンに届かない: `` `herdr.exec`: machine <machine> is unreachable ``（この文言は未確認なので、`program not found` と `took longer` 以外は「接続できません」として扱う）

`machine` は `string | null`。`null` はこの PC を指す。

## 3. モジュール別の契約

### lib/jsonl.js（同期・純粋）

| 関数 | 内容 | Python 版の対応 |
|---|---|---|
| `parseJsonl(text) -> object[]` | 行ごとに trim し、`{` で始まらない行と JSON として壊れた行を捨てる | 各所の読み込みループ |
| `messageOf(entry) -> {role, text} \| null` | 一覧・要約・未完了用。`message.role` が user/assistant で、text ブロックを `\n` で連結して trim したものが空でなければ返す | `load_session_messages` |
| `searchTextOf(entry) -> {role, text, session_id, cwd, timestamp} \| null` | 検索用。`type` か `message.role` で役割を決め、text ブロックを `" "` で連結する | `fuzzy_search_prompts` L94-111 |
| `toolUsesOf(entry) -> {name, text}[]` | assistant の tool_use ブロックごとに、`stringifyToolInput` の結果を返す | 追加機能 |
| `stringifyToolInput(name, input) -> string` | | `_stringify_tool_input` |
| `stringifyToolResult(content) -> string` | | `_stringify_tool_result` |
| `isMeta(text) -> boolean` | | `_is_meta` |
| `formatTimestampJst(iso) -> string` | JST の `YYYY-MM-DD HH:MM`。失敗したときは `""`。実行環境の TZ に依存しない | `_format_timestamp` |

文字数は**コードポイント単位**で数える（`[...s].slice(0, n).join("")`）。Python の `len` やスライスに合わせるため。

### lib/remote.js

| 関数 | 内容 |
|---|---|
| `shellCall(script, args) -> {cmd:"sh", args:["-c", script, "_", ...args]}` | 利用者の値は必ず `args` で渡す。`script` に埋め込まない |
| `async readChunked(exec, machine, script, args, {chunkSize = 5*1024*1024, timeout, pause}) -> {text: string, partial: boolean}` | `script` の標準出力を、`tail -c +<offset> \| head -c <chunkSize>` で区切って何度か取得し、連結して返す。offset と chunkSize も位置引数で渡す。詳細は下記。既定の分割単位は 5 MiB（spec N-8。hc exec 経由の出力の上限 6 MiB より小さく） |

`readChunked` の区切り方:

- マシン側は、取得した分（最大 `chunkSize` バイト）を一時ファイル（`mktemp`）に置き、末尾で切れた文字のバイト数 k を UTF-8 の先頭バイトから数える（`tail -c 4 | od | awk`）。1 行目に「取得したバイト数 k」を出し、続けて k バイト手前（文字の境目）までを出す。終わったら一時ファイルを消す（2026-11-20 追加）
  - 出力はいつも正しい UTF-8 になり、JS は取得したバイト数をマシン側の値で知れる。数百万文字の UTF-8 バイト数を JS で数えずに済む（QuickJS では重い。spec N-7）
  - 次の offset はいつも文字の境目にある。採用した部分のバイト数は、取得した分の残り（短い側）だけを JS で数えて求める
  - マシン側に必要なもの: `sh`・`mktemp`・`tail`・`head`・`wc`・`od`・`awk`・`rm`
- 1 回の取得結果は**最後の改行まで**を採用し、次の offset は採用した部分の UTF-8 バイト数だけ進める。改行は 1 バイト文字なので、ここで切れば文字の途中で切れない
- 取得したバイト数（1 行目の値）が `chunkSize` 未満なら、それが最後の取得なので、改行が無い末尾も含めて全部採用して終わる
- `chunkSize` ちょうど取れたのに改行が 1 つも無い場合は、1 行が `chunkSize` より長い。その行は捨て、`partial = true` にして、次の改行の直後から読み直す
- `partial` が true になるのはこの場合だけ。1 ファイルが大きいだけでは true にならない

### lib/pace.js（N-7、2026-11-20 追加）

Herdr.app は、ホストへ戻らずに JS が約 0.5 秒続く処理を黙って止める（spec N-7）。lib の重い処理は、呼び出し側から受け取った「区切り」を一定時間ごとに await してホストへ戻す。lib は herdr を import しないので、区切りの中身（mod では `cx.timer.after(0)` を await する）は呼び出し側が決める。

```js
createPacer(pause?, { sliceMs = 100, now = () => Date.now() }) -> pace
// pace(): 前の区切りが終わったとき（初回は createPacer を呼んだとき）から sliceMs 以上経っていれば、
//         pause() を await してから時刻を記録し直す Promise を返す。経っていなければ undefined を返す
//         呼び出し側は `await pace()` と書く（undefined の await は microtask 1 回で済む）
// pause が関数でないとき: 常に undefined を返す pace
toPacer(x) -> pace
// x が createPacer の戻り値ならそのまま返す（同じ時計を共有する）。それ以外は createPacer(x)
```

- `pause()` が reject すると、`pace()` の Promise も同じ理由で reject する
- 区切りを受け取る関数は、オプションの `pause`（生の関数か、`createPacer` の戻り値）を受け取り、`toPacer` してから下の関数へ渡す。取りまとめ（`listAll` など）の中で 1 つの pace を共有するので、複数のマシン・候補を並行して処理しても、区切りの間隔は 1 つの時計で数える
- `pause` を受け取る関数: `readChunked`・`loadSessions`・`searchMachine`・`loadSessionEntries`・`loadDetail`・`scanIncomplete`・`listAll`・`searchAll`・`scanAll`・`checkPrStates`。戻り値は `pause` が無いときと同じ
- 区切りを確かめる場所（どれも 1 件・1 行ごと。ただし UTF-8 バイト数の計算は 16,384 文字ごと）
  - `readChunked`: 取得結果ごとの UTF-8 バイト数の計算
  - `parseJsonlAsync(text, pause) -> Promise<object[]>`（jsonl.js に追加）: `parseJsonl` と同じ結果。1 行ごと
  - `loadSessions`: 出力の分割、history の解析、sessions/*.json の解析、行の組み立て（`previewOf`）
  - `searchMachine`: 1 行ごとの一致の判定
  - `loadSessionEntries`・`loadDetail`: JSONL の解析と表示用の要素への変換
  - `scanIncomplete`: 出力の分割、`resolveMessages`、`detectIncomplete`
  - `checkPrStates`: `extractPrHintsAsync(entries, pause)`（prstate.js に追加。`extractPrHints` と同じ結果）で 1 行ごと
- 同期の `parseJsonl`・`extractPrHints` は残す（Python 版との対照テストと、小さい入力の呼び出し元が使う）。1 行分の処理は同期版と非同期版で共有し、結果がずれないようにする

### lib/machines.js

| 関数 | 内容 |
|---|---|
| `async probeMachines(exec, machines) -> {name, status}[]` | `machines` は herdr `machines()` の形。各マシンで `sh -c 'printf ok'` を実行する。成功すれば `"ok"`、`program not found` なら `"unsupported"`、それ以外の reject なら `"unreachable"`。返す配列は入力の順を保つ |
| `async collectFromMachines(statuses, fn) -> {results: {machine, value}[], errors: {machine, status, message}[]}` | `status=="ok"` のマシンだけ `fn(machine)` を呼ぶ。マシンごとに例外を受け止める。`unsupported`/`unreachable` のマシンも errors に入れる。`fn` が投げた例外（timeout を含む）は `status: "error"`、`message` は例外の message |
| `machineLabelVisible(statuses) -> boolean` | `ok` が 2 台以上なら true |
| `machineMessage(err) -> string` | unsupported: `"<名前> は対象外です（WSL のみ対応）"`（名前が null なら `"この PC（Windows）"`）。unreachable: `"<名前>: 接続できません"`。それ以外: `"<名前>: <message>"`（名前が null なら `"この PC"`） |
| `isUnsupportedNotice(text) -> boolean` | `machineMessage` が unsupported のときに作る文言かどうか |
| `sessionKey(machine, sessionId) -> string` | `${machine ?? ""}\t${sessionId}` |

### lib/sessions.js

| 関数 | 内容 |
|---|---|
| `async loadSessions(exec, machine, {chunkSize, timeout}) -> {sessions: Session[], partial: boolean}` | `sessions` は Python 版 `load_recent_sessions(count=0)` と `sessions_to_json_compatible` を合わせた結果（並び・フィールド）に `machine` を足したもの。`partial` は下記 |
| `mergeSessions(lists: Session[][]) -> Session[]` | 連結して `last_ts` の降順に並べる（安定ソート） |
| `filterCounts(sessions, nowMs) -> {all, today, week, projects: {name, count}[]}` | projects は `project_name` の初出順 |
| `filterSessions(sessions, filter, nowMs) -> Session[]` | `filter`: `{kind:"all"}` / `{kind:"today"}`（`last_ts >=` 実行環境のローカル時刻で今日の 0 時）/ `{kind:"week"}`（`last_ts >= now - 7日`）/ `{kind:"project", name}` |
| `relativeTime(tsMs, nowMs) -> string` | Python 版 UI の `relTime`（claude-resume.py L2337）と同じ |

`Session = {machine, session_id, project, project_name, session_name, first_ts, last_ts, msg_count, preview}`

`msg_count` はマシン側で数えた近似値（spec の差分 3）。

`partial`（spec E-6）: 一覧・会話詳細・未完了走査は、取得に使った `readChunked` のどれかが `partial: true` を返したら `partial: true` を返す（1 行が分割単位を超えて読み飛ばされた）。読み飛ばした行以外の結果はそのまま返す。`chunkSize` と `timeout` は `readChunked` にそのまま渡す（省略時は `readChunked` の既定）

### lib/search.js

| 関数 | 内容 |
|---|---|
| `async searchMachine(exec, machine, keyword, {chunkSize}) -> {results: Hit[], partial: boolean}` | 空の keyword は exec を呼ばずに `{results:[], partial:false}` を返す |
| `sortHits(hits) -> Hit[]` | `timestamp` 文字列の降順（Python 版 UI の `localeCompare` 降順と同じ）。同じ値なら元の順を保つ |
| `filterHits(hits, role) -> Hit[]` | `role`: `"all"` / `"user"` / `"assistant"` / `"tool"` |

`Hit = {machine, project, role: "user"|"assistant"|"tool", tool_name: string|null, prompt, session_id, timestamp}`

- `project` は cwd。無ければ `"(Global/No Directory)"`
- `prompt` はスニペット
- `timestamp` は `formatTimestampJst`
- 本文の Hit は Python 版の要素と同じ値になる（Python 版の結果に `machine` と `tool_name: null` を足したもの）
- 読む範囲は `~/.claude/projects` 配下の `*.jsonl` 全部（`subagents/` を含む）
- マシン側の絞り込みに使う語（probe）は、keyword を空白（U+0020）と grep に使えない文字（`"`・`\`・制御文字・ASCII 以外で大文字小文字のある文字）で区切った断片**すべて**（重複を除き、長い順）。マシン側では、すべての断片を含む行だけを拾う（最長の断片で grep したあと、残りの断片で順に grep する）。Python 版は text ブロックを空白でつないでから照合するため、空白を含む語はブロックをまたいで一致しうるが、空白を含まない断片なら必ず 1 つのブロックの中にそのまま現れる。最長の断片だけで絞ると、短い断片（`test` など）を含む行をすべて転送してしまうため、全部で絞る（spec R3-2）。断片が 1 つも無いとき（keyword が `"` だけなど）は空文字 1 つを渡し、全行を拾う

### lib/detail.js

| 関数 | 内容 |
|---|---|
| `async loadDetail(exec, machine, sessionId, {chunkSize, timeout}) -> {messages: [role, text][], items: Item[], partial: boolean}` | Python 版 `load_session_messages` + `load_session_detail` と同じ。ファイルは `~/.claude/projects/*/<sid>.jsonl`。無ければ両方とも空配列。session_id が不正なら exec を呼ばずに空配列と `partial: false`。`partial` は lib/sessions.js の節を参照 |
| `async loadSessionEntries(exec, machine, sessionId, {chunkSize, timeout}) -> {entries: object[], partial: boolean}` | `loadDetail` と同じファイルを読み、各行を `parseJsonl` したもの（表示用に加工しない）を返す。PR の手がかり（`extractPrHints`）の入力に使う（spec R9-1）。ファイルが無ければ `entries: []`。session_id が不正なら exec を呼ばずに `{entries: [], partial: false}`。`loadDetail` はこの結果から作る |
| `withTurns(items) -> (Item \| {kind:"turn", n})[]` | `kind=="user"` の要素の前に `{kind:"turn", n}` を入れる（n は 1 から） |

### lib/launch.js

| 関数 | 内容 |
|---|---|
| `isValidSessionId(sid) -> boolean` | `^[A-Za-z0-9_-]{1,128}$` |
| `resumeCommand(project, sid) -> string` | `sid` が `isValidSessionId` に合わなければ `Error("invalid session_id")` を throw する（spec 差分 6。コピーした文字列をそのままシェルに貼っても、session_id の部分が別のコマンドにならないようにする）。project が空か `"(Global/No Directory)"` なら `claude --resume <sid>`。それ以外は `cd <quoted project> && claude --resume <sid>`。クォートは POSIX 方式で、`^[A-Za-z0-9_@%+=:,./-]+$` に合えばそのまま（Python の `shlex.quote` と同じ安全文字。`~` は含めない）、合わなければ `'...'` で囲み、`'` は `'\''` にする |
| `spaceNameFor(project) -> string` | 末尾の `/` を落とした basename。空か `"(Global/No Directory)"` なら `"claude-resume"` |
| `openSession(run, getSpaces, {machine, project, sessionId}, {wait?, attempts = 20}) -> void` | 下記の手順。`sessionId` が不正なら、`run` を呼ばずに `Error("invalid session_id")` を throw する。`wait` は探し直しの間に待つ関数（mod では `cx.timer.after(100)` を待つ） |

`openSession` の手順:

1. `getSpaces()` から、`name == spaceNameFor(project)` かつ `machine == machine` の最初の Space を探す
2. あった場合:
   - `run("space.select", {id})`
   - `run("tab.new", {space: id, name: sid.slice(0, 8), folder?, argv: ["claude", "--resume", sid]})`
3. 無かった場合:
   - `run("space.new", {name, tab: sid.slice(0, 8), machine, folder?, argv})`
   - そのあと `getSpaces()` を呼び直し、呼ぶ前に無かった同名・同マシンの Space の id で `run("space.select", {id})`
   - 見つからなければ `wait()` を待ってから探し直す。`getSpaces()` は合わせて最大 `attempts` 回（呼ぶ前の 1 回を除く）。それでも見つからなければ、`space.select` を呼ばずに正常に終える（2026-11-30、spec R5-2。`wait` が無ければ待たずに探し直す）
4. `folder` は project が空か `"(Global/No Directory)"` のときは付けない
5. `space.new` の `machine` は、`machine` が null（この PC）のときは `""`（空文字）を渡す。省くと、mod から呼んだときは表示中の Space のマシンに作られる（spike 2026-11-18、spec R5-2）。`getSpaces()` が返す Space の `machine` は、この PC なら null のまま
6. `tab.select` は呼ばない。`tab.new` は作ったタブに表示が切り替わる（2026-11-11 の CLI での実測と、2026-11-18 の mod の `run()` での実測）。`openSession` は async で実装してよい
7. `run("space.new")` の直後、同じ同期処理の中の `spaces()` には新しい Space がまだ無い。`await` を 1 回挟むと見える（spike 2026-11-18）。手順 3 は `await run(...)` のあとに `getSpaces()` を呼ぶので、この順を変えない

### lib/summary.js

| 関数 | 内容 |
|---|---|
| `groupTurns(messages) -> [userMsg, aiMsg\|null][]` | `_group_turns` と同じ。各要素の中身は `[role, text]` |
| `buildSummaryPrompt(messages) -> string` | `build_single_session_summary_prompt` と同じ文字列 |
| `async runClaude(exec, machine, prompt, {timeoutSec = 60}) -> {ok:true, text} \| {ok:false, error}` | 下記。成功時の `text` は標準出力を trim したもの（Python 版と同じ） |
| `isSummaryFresh(entry, msgCount) -> boolean` | `entry?.message_count === msgCount`。会話詳細・カードでの再表示に使う。`msgCount` は会話詳細の本文メッセージの数（実数） |
| `isSummaryMarkedInList(entry, listMsgCount) -> boolean` | `entry.list_msg_count` が整数で、`listMsgCount`（一覧の `msg_count`＝概数）と同じときだけ true。一覧の要約済みマークに使う（spec R6-4） |
| `makeSummaryEntry({summary, messageCount, listMsgCount, generatedAt, partial}) -> entry \| null` | 保存用の値 `{summary, message_count: messageCount, list_msg_count, generated_at: generatedAt}` を返す。`list_msg_count` は `listMsgCount` が整数ならその値、それ以外（一覧から開いていないなど）は null。`partial` が true なら null（行が欠けた本文で作った要約は保存しない。spec E-6）。`generatedAt` は呼び出し側が渡す ISO 文字列（Python 版と同じ形） |

要約の保存（`makeSummaryEntry` の値を lib/store.js で保存する）は画面側が呼ぶ。保存の読み書きそのものは lib/store.js のテストで確かめる。

`runClaude` の動き:

- `claude -p --model claude-haiku-5-5 --no-session-persistence` を実行し、`prompt` を標準入力に流す
- `exec` には標準入力が無い。そのため prompt を 10,000 文字（UTF-16。サロゲートペアは割らない）以下ずつに分けて渡す（spec N-8: 1 回の `exec` の引数の合計を、引用符の逃がしで倍になっても約 32,000 文字に収める）
  - 1 つに収まるとき: 位置引数で渡し、マシン側で `printf '%s' "$@"` してパイプする（従来どおり 1 回の `exec`）
  - 収まらないとき: 1 回目に `mktemp` で一時ファイルを作って最初の分を書き、そのパスを受け取る。2 回目以降はそのファイルに書き足す。最後に `claude ... < <file>` で実行し、終了コードを保ったままファイルを消す。書き足しに失敗したら、ファイルを消してから「Claude 呼び出しでエラー: 一時ファイル…」を返す。timeout で止められたときは一時ファイルが残りうる
- エラーの文言は Python 版 `summarize_with_claude` と同じにする:
  - `claude` が無い: マシン側の `command -v claude` が失敗したとき
  - 終了コードが 0 以外
  - timeout: `exec` の timeout による reject
- `exec` の timeout は `timeoutSec * 1000` にする

### lib/incomplete.js

| 関数 | 内容 |
|---|---|
| `detectIncomplete(messages) -> object` | `detect_incomplete` と同じ |
| `async scanIncomplete(exec, machine, {strict, doneMap, chunkSize, timeout}) -> {candidates: Candidate[], partial: boolean}` | `candidates` は `scan_incomplete_sessions(limit=None, strict)` と同じ結果に `machine` を足したもの。`doneMap` は `loadDoneMap` の値。`partial` は一覧・先頭末尾の取得・全行の取り直しのどれかで行を読み飛ばしたら true（lib/sessions.js の節を参照） |
| `sortCandidates(cands) -> Candidate[]` | `(strength, last_ts)` の降順 |
| `incompleteSignature(cands) -> string` | `incomplete_signature` と同じ。複数マシンの場合は `machine` を含めない（Python 版と同じ文字列） |
| `async loadDoneMap(exec, machine) -> object` | `~/.claude-resume-done.json` の `done`。無い・壊れているときは `{}` |
| `async saveDone(exec, machine, sid, lastTs) -> void` / `async removeDone(exec, machine, sid) -> void` | 読み込み → 変更 → 書き込み。形式は Python 版と同じ（`{"done": {...}}`、indent 2、`ensure_ascii=False` 相当）。失敗したら throw する |
| `isMarkedDone(doneMap, sid, lastTs) -> boolean` | `_is_marked_done` と同じ |

### lib/triage.js

| 関数 | 内容 |
|---|---|
| `buildTriagePrompt(cands) -> string` | `build_incomplete_triage_prompt` と同じ |
| `parseTriageItems(raw, cands) -> object[] \| null` | `parse_triage_items` と同じ。各要素には、元の候補の `machine` も付ける（開くときに使う） |
| `triageTimeoutSec(n) -> number` | `90 + 2 * n` |
| `async pickClaudeMachine(exec, statuses) -> string \| null \| undefined` | `ok` のマシンを順に `command -v claude` で調べ、最初に通ったマシンを返す。どれも無ければ `undefined` |

### lib/prstate.js

| 関数 | 内容 |
|---|---|
| `extractPrHints(entries) -> {branch, cwd, pr_candidates: [repo, number, source][]}` | `extract_pr_hints` と同じ（入力は `parseJsonl` 済みの行） |
| `async resolvePrState(candidate, deps, cache, refresh) -> [sid, item, prEntry\|null, linkEntry\|null]` | `resolve_pr_state` と同じ |
| `classifyPr(pr, defaultBranch) -> {status, merged_to_default}` | `_classify_pr` 相当 |
| `isPrCacheFresh(entry, nowSec) -> boolean` | `_pr_cache_fresh` と同じ（TTL 600 秒、merged は無期限） |
| `bulkDoneTargets(cands, items) -> Candidate[]` | `status=="merged" && merged_to_default` のもの |

追加の関数（マシンに触る）:

| 関数 | 内容 |
|---|---|
| `async ghAvailableOn(exec, machine) -> boolean` | マシン側で `command -v gh` が通れば true。`exec` が reject した場合（`program not found` など）も false |
| `makePrDeps(exec, machine) -> {runCmd, isDir}` | `exec` から `deps` の `runCmd` と `isDir` を作る。argv と cwd はスクリプトに埋め込まず、位置引数で渡す |

`deps` に入れるもの:

- `runCmd(argv, {cwd, timeout}) -> Promise<[ok, out, err]>`（`timeout` は秒。既定 15 秒）。Python 版 `_run_cmd` の `(stdout, None)` / `(None, err)` を JS の形に置き換えたもの
  - 成功: `[true, stdout.trim(), null]`
  - 失敗: `[false, "", err]`。`err` は Python 版と同じで、`stderr.trim().slice(0, 300)`、空なら `exit <code>`
  - timeout: `[false, "", "<argv[0]> がタイムアウトしました（<秒>秒）"]`
  - 例外を外に出さない
- `ghAvailable: boolean`（`ghAvailableOn` の結果）
- `isDir(path) -> Promise<boolean>`
- `hints`: `extractPrHints` の結果。入力は、そのセッションがあるマシンで `loadSessionEntries` が返した `entries`
- `nowSec`: 数値（関数ではない）

戻り値の `prEntry` は、Python 版と同じ `[key, entry]` の形。`bulkDoneTargets(cands, items)` の `items` は、`sessionKey(machine, sid)` をキーにした辞書。

Python 版との小さな差: `extractPrHints` はパース済みの行を受け取る。そのため、JSON として壊れた行の中にある PR URL は拾わない（Python 版は生の行に正規表現を当てるので拾う）。実害が小さいので、この差は受け入れる。

### lib/aggregate.js（I7）

全マシンの結果を取りまとめる。`statuses` は `probeMachines` の戻り値をそのまま渡す（調べ直すかどうかは画面が決める）。

| 関数 | 内容 |
|---|---|
| `async listAll(exec, statuses, {chunkSize, timeout}) -> {sessions, errors, partial, showMachine}` | `collectFromMachines(statuses, (m) => loadSessions(exec, m, opts))` の結果を、`statuses` の順に連結して `mergeSessions` で並べる |
| `async searchAll(exec, statuses, keyword, {chunkSize, timeout}) -> {hits, errors, partial, showMachine}` | 各マシンで `searchMachine` を呼び、`statuses` の順に連結して `sortHits` で並べる。空の keyword は exec を呼ばずに `{hits: [], errors: [], partial: false, showMachine}` を返す |
| `async scanAll(exec, statuses, {chunkSize, timeout}) -> {candidates, errors, partial, showMachine}` | 各マシンで `loadDoneMap` → `scanIncomplete(exec, m, {strict: false, doneMap, ...})` の順に呼び、連結して `sortCandidates` で並べる。`loadDoneMap` の reject もそのマシンのエラーになる |

3 つに共通:

- `errors` は `collectFromMachines` の `errors` を `machineMessage` で文字列にしたもの（`statuses` の順）
- `partial` はどれかのマシンの結果が `partial: true` なら true
- `showMachine` は `machineLabelVisible(statuses)`
- あるマシンの失敗は、他のマシンの結果に影響しない（spec E-2）

### lib/store.js（I7）

要約・トリアージ・PR の判定を保存する（spec R10-18）。ファイルの読み書きは `backend` に任せ、lib は herdr を import しない。

```js
// backend: { read(name) -> Promise<string|null>, write(name, text) -> Promise<void> }
makeFsBackend(fs, dir) -> backend
createStore(backend) -> store
```

`makeFsBackend(fs, dir)`:

- `fs` は `fs/promises` と同じ形のもの（mod では Herdr の `fs/promises`、テストでは Node の `node:fs/promises`）。使うのは `readFile(path, "utf8")`・`writeFile`・`mkdir(dir, {recursive: true})` だけ
- `read` は `${dir}/${name}` を読む。読めない（無いなど）ときは null を返し、例外を外に出さない
- `write` は `dir` を作ってから書く。失敗したら reject する
- mod では `dir` に `${appHome()}/data/claude-resume` を渡す（`~` は展開されないため。spike 2026-11-18）

`createStore(backend)` が返すもの:

| メソッド | ファイル | 内容 |
|---|---|---|
| `getSummaries() -> Promise<{[key]: entry}>` | `summaries.json` | 全部の要約。キーは `sessionKey(machine, sid)` |
| `putSummary(key, entry) -> Promise<void>` | 同上 | `entry` は `makeSummaryEntry` の値。null なら書かない（spec E-6） |
| `getTriage() -> Promise<triage \| null>` | `triage.json` | `triage = {signature, items, raw, generated_at}`。`items` は `parseTriageItems` の値（null もありうる）、`raw` は claude の出力 |
| `putTriage(triage) -> Promise<void>` | 同上 | 丸ごと置き換える |
| `getPrCache(machine) -> Promise<{prs, links}>` | `prstate.json` | そのマシンの分。無ければ `{prs: {}, links: {}}`。ファイルの中は `{[machine ?? ""]: {prs, links}}`（spec R9-3） |
| `mergePrCache(machine, prUpdates, linkUpdates) -> Promise<void>` | 同上 | そのマシンの `prs`・`links` に足す（同じキーは上書き）。両方とも空なら書かない |

- ファイルが無い、JSON として壊れている、形が違う（オブジェクトでない）ときは空として扱う
- 書き込みは毎回ファイルを読み直してから行う（ほかのタブで書いた分を消さないため）。同じ `store` の書き込みは 1 件ずつ順に行う。書き込みに失敗したら reject し、次の書き込みは続けられる
- JSON は `JSON.stringify(value, null, 2)` で書く

### lib/donequeue.js（I7）

完了の書き込みを並べる（spec R7-3・R10-14）。

| 関数 | 内容 |
|---|---|
| `createDoneQueue(exec) -> queue` | |
| `queue.markDone(machine, sid, lastTs) -> Promise<void>` | `saveDone(exec, machine, sid, lastTs)` を、同じマシンの前の書き込みが終わってから呼ぶ。失敗したら reject する。失敗しても、そのあとの書き込みは続く |
| `queue.markMany(cands) -> Promise<{done: Candidate[], failed: {candidate, message}[]}>` | `cands` を渡された順に 1 件ずつ `markDone` する。1 件の失敗で止めない。`message` は例外の message |

- マシンが違えば、書き込みは並んでよい
- 同じマシンについては、ある書き込みの exec（読み込みと書き込み）が終わるまで、次の書き込みの exec を始めない

### lib/prcheck.js（I7）

候補の PR の状態をまとめて確かめる（spec R9・R10-15）。Python 版 `check_pr_states` を、マシンごとに分けたもの。

```js
async checkPrStates(exec, statuses, candidates, { caches, refresh = false, nowSec, concurrency = 6, chunkSize, timeout })
  -> { items: {[sessionKey]: item}, updates: {[machine ?? ""]: {prs, links}}, errors: string[] }
```

- `caches` は `{[machine ?? ""]: {prs, links}}`（`store.getPrCache` の値を集めたもの）。無いマシンは空として扱う
- 候補のあるマシンを、`statuses` の順に調べる
  - `status` が `ok` でない（`statuses` に無いマシンは `unreachable` とみなす）: そのマシンの候補は判定しない。`errors` に `machineMessage` の文言を入れる
  - `ok` だが `ghAvailableOn` が false: そのマシンの候補は判定しない。`errors` に「<マシン名>: gh が見つからないため確認できません」を入れる（マシン名は `null` なら「この PC」）
- 判定するマシンの候補ごとに:
  1. `loadSessionEntries(exec, m, sid, {chunkSize, timeout})`
  2. `extractPrHints(entries)`
  3. `deps = {...makePrDeps(exec, m), ghAvailable: true, hints, nowSec}`
  4. `resolvePrState(candidate, deps, caches[m], refresh)` の結果の `item` を `items[sessionKey(m, sid)]` に入れる。`prEntry` は `updates[m].prs[prEntry[0]] = prEntry[1]`、`linkEntry` は `updates[m].links[sid]` に入れる
- 1〜4 のどこかで例外が出た候補は、Python 版と同じ形の error の item（`status: "error"`、`error: "判定に失敗: <message>"`、ほかは空・null・false）にして、その候補の `updates` は作らない。残りの候補は続ける（spec R9-1）
- 候補の判定は、全マシンをあわせて同時に `concurrency` 件まで走らせる
- `updates` には、更新があったマシンだけを入れる
- 判定しなかった候補は `items` に入れない

### lib/viewtext.js（I7）

画面の文言と集計（同期・純粋）。

- `noticeLines(lines) -> {text, kind}[]`（2026-11-30 追加。spec R10-6）: 上部の帯に出す行。空（null・undefined・空文字）を除き、同じ文言は最初の 1 回だけ残す（順は保つ）。`isUnsupportedNotice` が true の文言は `kind: "info"`、ほかは `"warning"`

| 関数・定数 | 内容 |
|---|---|
| `machineName(machine) -> string` | null なら「この PC」、それ以外はそのまま（spec R10-7） |
| `PARTIAL_TEXT` / `SEARCH_PARTIAL_TEXT` | 「一部の行を読み込めませんでした」（E-6）/「一致が多いため一部のみ表示しています」（R3-5） |
| `findSession(sessions, machine, sid) -> Session \| null` | 同じマシン・session_id のセッション。検索から開いた詳細の「完了にする」の `last_ts`（R10-16）と、カードの要約の概数（R6-4）に使う |
| `incompleteProjects(cands) -> {name, count}[]` | `project_name` ごとの件数。件数の降順、同数なら候補の並びで先に出たもの（R10-8） |
| `filterByProject(cands, name) -> Candidate[]` | `name` が `"all"` なら全部 |
| `prBadge(item) -> {text, status} \| null` | spec R10-9 の文言。`item` が無い、または `status` が `no_pr` なら null |
| `bulkConfirmText(targets, items) -> string` | spec R10-13 の文面（行は `\n` でつなぐ）。番号は `items[sessionKey(...)].number`。番号が無いときは「?」（Python 版は `undefined` と出るが、直す） |
| `triageView(triage, projectName) -> {kind: "raw", text} \| {kind: "empty", text} \| {kind: "groups", groups: {cat, label, items}[]}` | spec R8-3・R10-11。`triage.items` が null なら `raw`（`text` は `triage.raw`、空なら「（該当なし）」）。0 件なら `empty`「やり残しは検出されませんでした」。`projectName`（`"all"` 以外）で絞って 0 件なら `empty`「このプロジェクトに該当するやり残しはありません」。`groups` は A・B・C の順で、空の分類を除く |
| `staleSessions(oldSignature, cands) -> Candidate[]` | Python 版 `diffStaleSessions` と同じ（spec R10-12） |
| `staleProjectsText(stale) -> string` | `project_name` の重複を除いて最大 6 件を「 / 」でつなぎ、7 件以上なら末尾に「 …」 |

## 4. テスト用ヘルパーの契約

### helpers/local-exec.js

```js
makeLocalExec({
  machines: { "<name or '' for null>": { home: "/abs/path" | null, kind: "ok" | "nosh" | "unreachable" } },
  maxOutput = 8 * 1024 * 1024,   // これを超える stdout は reject（実装が分割取得していることを確かめる）
  pathPrepend = [],              // 偽の claude などを置いたフォルダ
  invalidUtf8 = "replace",       // "reject": stdout が UTF-8 として不正なら reject（文字の境目で切っていることを確かめるテスト用）
}) -> exec
recordExec(exec) -> { exec, calls: {cmd, args, opts}[] }
```

- `kind:"ok"`: `HOME=home`、`cwd=home`（`opts.cwd` が無いとき）で実際に spawn する
- `kind:"nosh"`: `` `herdr.exec`: cannot run <cmd>: program not found `` で reject する
- `kind:"unreachable"`: `` `herdr.exec`: machine <name> is unreachable `` で reject する
- timeout は `opts.timeout`（既定 30,000ms）で kill し、herdr の文言で reject する
- stdout が UTF-8 として不正なときは、既定では herdr の exec と同じく U+FFFD に置き換える（2026-11-20 実機で確認）

### helpers/oracle.js と oracle/py_oracle.py

```js
oracle(op, payload, { home }) -> Promise<any>   // python3 -I py_oracle.py を HOME=home で実行し、stdin に {op, payload}、stdout の JSON を返す
hasPython() -> boolean                            // 無ければ対照テストは skip
```

`py_oracle.py` が受ける `op` の一覧:

| op | payload | 返すもの |
|---|---|---|
| `recent_sessions` | `{}` | `sessions_to_json_compatible(load_recent_sessions(0))` |
| `search` | `{keyword}` | `fuzzy_search_prompts(keyword, [HOME/.claude], return_data=True)` |
| `detail` | `{session_id}` | `{messages, items}`（`/api/session` と同じ） |
| `detect_incomplete` | `{messages}` | `detect_incomplete(messages)` |
| `scan_incomplete` | `{strict}` | `scan_incomplete_sessions(None, strict)` |
| `signature` | `{candidates}` | `incomplete_signature(candidates)` |
| `is_marked_done` | `{session_id, last_ts}` | HOME の done ファイルを `load_done_map()` で読んだうえでの `_is_marked_done` |
| `summary_prompt` | `{messages}` | `build_single_session_summary_prompt(messages)` |
| `summary_error` | `{kind: "missing"\|"exit"\|"timeout", rc?, stderr?, timeout?}` | `summarize_with_claude` がその状況で返すエラー文字列（`shutil.which` / `subprocess.run` をモックする） |
| `triage_prompt` | `{candidates}` | `build_incomplete_triage_prompt(candidates)` |
| `parse_triage` | `{raw, candidates}` | `parse_triage_items(raw, candidates)` |
| `pr_hints` | `{session_id}` | `extract_pr_hints(session_id, [HOME/.claude])`（タプルはリストになる） |
| `resolve_pr` | `{candidate, cache, refresh, cmd_table, isdir, gh_available, now}` | `resolve_pr_state(...)` の戻り値。`_run_cmd` は `cmd_table`（`{argv, ok, out, err}[]`。argv の完全一致で引く。無ければ `[false, "", "no mock"]`）でモックする。`os.path.isdir` は `isdir` の辞書で、`time.time` は `now` でモックする。`_default_branch` のプロセス内キャッシュは呼ぶたびに消す |
| `relative_time` | — | 使わない（JS 側で直接期待値を書く） |

## 5. 画面の責務（I7、自動テストの対象外）

画面（`main.js`・`ui/*.js`）は lib を呼んで表示するだけにし、判定や文言は lib に置く。画面が受け持つのは次のとおり。

- 起動: `init` の最初に `if (checking()) return;`。`init` では読み込みを `cx.spawn` で始めるだけにする（spec R10-3）。`probeMachines` は起動時と、一覧の「再読み込み」で呼ぶ
- 保存: ``createStore(makeFsBackend(fs, `${appHome()}/data/claude-resume`))``。`localStorage` は使わない（spec R10-18）
- 渡す値
  - `exec`・`run` は herdr のもの。`openSession` の `getSpaces` は `async () => spaces()`
  - トリアージの timeout は `Math.min(triageTimeoutSec(n), 600)` 秒（spec R8-1）。`pickClaudeMachine` が `undefined` なら claude を呼ばない
  - 要約は `makeSummaryEntry` で作る。`listMsgCount` には、一覧から開いたときだけその行の `msg_count` を渡す。`partial` は `loadDetail` の値
  - トリアージを保存するときの `signature` は、実行に使った候補の `incompleteSignature`
  - PR の確認結果は、`updates` をマシンごとに `store.mergePrCache` へ渡す
- 例外の受け止め（どれも画面を止めず、文言を出して状態を変えない）
  - `openSession` / `resumeCommand` の `invalid session_id`: 「Herdr.appで開けませんでした: <message>」（`created space not found` は 2026-11-30 に投げないことにした）
  - `queue.markDone` の reject、`markMany` の `failed`: 候補を残し、理由を出す（spec E-3）
  - `store` の書き込みの reject: 通知を出す。画面の表示はそのまま
  - `exec("explorer.exe", [url])` の reject: URL をコピーして通知（spec R10-10）
- 色は `theme()` のものだけを使う（spec N-5）
- 区切り（spec N-7）: lib の重い処理には `pause: () => new Promise((r) => cx.timer.after(0, r))` を渡す。`cx` は `cx.spawn` のコールバックに渡されたものを使う
- 読み込みの上限時間（spec R10-4）: 読み込みを始めるたびに世代番号を 1 つ進め、`cx.timer.after(上限, …)` で見張る。上限を過ぎても同じ世代が読み込み中なら、`loading` を戻して「読み込みに失敗しました: 時間内に終わりませんでした」を出す。結果を反映する前に世代番号を比べ、古い世代の結果は捨てる。上限は exec の timeout に 30 秒を足したもの（一覧・検索・走査は 120 + 30 = 150 秒、会話詳細は 60 + 30 = 90 秒）。PR の確認は 5 分
  - 一覧・検索・走査・詳細は `main.js` の `load(state, timeoutMs, cx, work)` で共通にする。`work(pause)` は反映する関数 `apply(cx)` を返し、`apply` には `cx.spawn` のコールバックが受け取った `cx` を渡す（`cx` は持ち続けない）
- 開いているタブを閉じるときに止める処理は無い（`close` は作らない）

### 画面の構成（2026-11-20 追加）

| ファイル | 内容 |
|---|---|
| `main.js` | 状態（一覧・検索・未完了・詳細）と操作、上部のタブと帯、キー操作 |
| `ui/common.js` | ボタン・読み込み中・上部の帯・絞り込みの項目・欄・札などの部品と、`keyOf`・`projectLabel`・`shortTime`・`oneLine` |
| `ui/list.js` | 一覧（`v_virtual_list`） |
| `ui/search.js` | 検索の入力欄・役割の絞り込み・結果（`v_virtual_list`）・選択中の結果の操作の帯 |
| `ui/detail.js` | 詳細の見出し・操作・要約の欄と、会話（高さの違う要素を見えている分だけ描く `list`） |
| `ui/incomplete.js` | 未完了の絞り込み・トリアージ・PR の操作バー・一括完了の確認欄・カード（通常のスクロール領域） |

gpui-kit の制約から決めたこと:

- 遅延リスト（`v_virtual_list`・`list`）の要素の描画の中では、`on_click` などのハンドラを登録できない（例外になり、行が 1 つも出ない。エラー表示にも出ない）。クリックはリストの `on_item_click(key, cx)` で受ける
  - 一覧・検索: 行のクリックで詳細を開く。検索の「Herdr.app で開く」「コピー」は、選択中の結果に対する操作として下の帯に置く（spec R3-7）
  - 詳細: 思考と長いツールの入出力（800 文字超）は畳み、クリックで開閉する。開いても 200,000 文字までしか描かない
  - 未完了のカードはボタンが多いので、遅延リストではなく通常のスクロール領域（`overflow_y_scrollbar` と `ScrollHandle`）に並べる。トリアージの項目からカードへ移るときは、描画のときに記録したカードの位置（スクロール領域の子の番号）を使う
- 改行を含むセッション名・スニペットは、1 行で出すところでは改行を空白にする（行の高さを超えて折り返すため）
