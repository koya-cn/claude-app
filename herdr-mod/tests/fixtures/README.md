# テスト用フィクスチャ

claude-resume（Herdr.app mod 版）のテストで使う、**架空の** Claude Code データ。実際の `~/.claude` の内容は含まない。人名・社名・リポジトリ名はすべて架空（`example/demo-repo`、`/home/demo/...` など）。PR の URL は Python 版の正規表現が `https://github.com/<owner>/<repo>/pull/<n>` の形しか拾わないため `github.com` を使っているが、owner と repo は架空。

- テストからは `tests/helpers/fixtures.js` の定数（`HOME_A` / `HOME_B` / `HOME_EMPTY` / `FAKE_BIN` / `SID.*` / `PROJECTS.*` / `NOW_MS`）で参照する
- 期待値を手で書かず、`oracle(op, payload, { home })`（Python 版）と比べるのが基本。下の表の「Python 版の結果」は 2026-11-16 時点の確認値で、テストの期待値の代わりにはしない
- 「今日」「今週」の絞り込みは `NOW_MS`（2026-11-16 12:00 JST）を基準にする前提で日時を配置した
- 1 MiB 超のセッションや 8 MiB 超の一致データは置かない。`makeBigHome()` で実行時に作る（下記）
- `home-a` / `home-b` / `home-empty` は `gen-fixtures.py` で決定的に生成している。手で直さず、スクリプトを直してから作り直す: `python3 -I tests/fixtures/gen-fixtures.py tests/fixtures`（herdr-mod から実行）

## 構成

```
home-a/                    主要なケースを一通り含む（1 台目）
  .claude/history.jsonl    壊れた行と空行を 1 行ずつ含む
  .claude/sessions/*.json  40102 / 40103 は有効、40199 は壊れた JSON
  .claude/projects/<dir>/<sid>.jsonl
  .claude/projects/-home-demo-work-sample-app/<SEARCH>/subagents/agent-a1b2c3d4e5f6.jsonl
  .claude-resume-done.json Python 版と同じ形式（{"done": {...}}、indent 2）
home-b/                    2 台目。LIST_BASIC と同じ session_id を 1 件と、B_ONLY を 1 件
home-empty/                .claude が無いホーム（.gitkeep のみ）
bin/claude                 偽の claude（下記）
```

session_id は `a0000NNN-0000-4000-8000-000000000NNN` の形（NN は下表の 16 進番号）。`SID.<名前>` で引ける。

## home-a のセッション

| 番号 | SID の名前 | プロジェクト | 目的・内容 | Python 版の結果（参考） |
|---|---|---|---|---|
| 01 | LIST_BASIC | demo-repo | テキスト行だけの通常セッション（3 ターン）。file-history-snapshot / ai-title / last-prompt 行あり。home-b にも同じ session_id | 一覧に出る。msg_count 6 |
| 02 | SESSIONS_ONLY | sample-app | `sessions/40102.json` にだけあり history.jsonl に無い（補完） | session_name `(名前なし)` |
| 03 | HISTORY_AND_SESSIONS | notes | history と `sessions/40103.json`（cwd と時刻が違う）の両方にある。最初の user 行が `<local-command-caveat>` のメタ | history 側が優先され project は notes。preview はメタの文 |
| 04 | CLEAR_ONLY | demo-repo | history の display が `/clear` だけ | 一覧から除外 |
| 05 | NO_BODY | sample-app | tool_use と tool_result だけで本文 0 件 | 一覧から除外 |
| 06 | EMPTY_DISPLAY | notes → notes-v2 | 最初の history の display が空。最後の history で project が `/home/demo/notes-v2` に変わる | session_name `(名前なし)`、project_name `notes-v2` |
| 07 | EMOJI_PREVIEW | demo-repo | 最初の発話に 🎉、濁点の結合文字（か + U+3099）、e + U+0301、改行と連続空白。70 コードポイント目が ZWJ 家族絵文字の途中 | preview はコードポイント 70 個（絵文字が途中で切れる） |
| 08 | LONG_PREVIEW | sample-app | 70 文字超の最初の発話（タブ・連続空白・改行） | preview は空白を詰めた先頭 70 文字 |
| 09 | MIXED_LINE | demo-repo | assistant の 1 行に text と tool_use が混在する行を 2 行（text が前・後ろ）、tool_use だけの行も含む | msg_count 4（差分 3 の確認用） |
| 10 | SEARCH | sample-app | 検索用（下の「検索語」）。subagents に本文 2 行 | |
| 11 | STRUCT_ONLY | cwdonly-proj | 語が構造部分だけにある: cwd `cwdonly`、uuid `c0ffee`、gitBranch `branchonly-token`、queue-operation `queueonly-token`、attachment `attachonly-token`、ai-title `titleonly-token` | どれも検索 0 件 |
| 12 | SPECIAL_CHARS | sample-app | 本文に `"double-quoted"`、`C:\demo\dir\file.txt`、`it's`、`$(echo injected)`、`*.txt`／`* char`、`` `uname` ``、`[a-z]+ (x\|y) a.b ^start end$`、`%s` `%d` | 各語で 1 件 |
| 13 | DETAIL | demo-repo | 詳細用: 文字列 content、list の text、thinking（空の thinking も）、tool_use（Bash・Read・空 input の ExitPlanMode）、tool_result（文字列・text+image のリスト・is_error・空文字列）。空行・`not json at all`・`{"broken": `・空白だけの行を含む | items 12 件 |
| 14 | NO_CWD | （無し） | 全行に cwd が無い。history の project は空。gitBranch `feature/no-cwd`、本文に PR URL（#21）と `nocwd-token` | project_name `(不明)`、検索の project は `(Global/No Directory)` |
| 15 | QUOTE_PATH | `it's demo` | パスに空白と `'` を含むプロジェクト。本文に `quotepath-token` | |
| 16 | SUMMARY_LONG | demo-repo | 15 ターン。ターン 3 の発話が 500 文字超 | 要約プロンプトに `(中略)` |
| 20 | INC_NO_REPLY | notes | 末尾がユーザー発言 | strong 3「AI未応答で終了」 |
| 21 | INC_LEFTOVER | demo-repo | 末尾 AI に「残り」 | strong 2「やり残し表現: 残り」 |
| 22 | INC_CHECKBOX | sample-app | 末尾 AI に `- [ ]` | strong 2「未対応のチェックリスト項目あり」 |
| 23 | INC_CONFIRM | notes | 「この方針で進めてよいですか？」 | strong 1「確認/承認待ち」 |
| 24 | INC_COMPLETION | demo-repo | 「完了しました。動作確認をお願いします。」 | 候補外（完了報告で「お願いします」を抑制） |
| 25 | INC_CLOSING_Q | sample-app | 「うまくいきましたか？」 | 候補外（締めの質問） |
| 26 | INC_MENU | notes | 番号付きメニュー 2 行（「2. 続きの調査」を含む）＋「どれから着手しますか？」 | 候補外（メニュー待機） |
| 27 | INC_DONE_OVERRIDE | demo-repo | 「続きは…」＋「残作業はありません」 | 候補外（完了を明言） |
| 28 | INC_COURTESY | sample-app | 「必要であればお知らせください」 | 候補外（締めの丁寧表現） |
| 29 | INC_INTERRUPT | notes | 末尾が `[Request interrupted by user for tool use]` | 候補外（中断） |
| 2a | INC_META_ONLY | demo-repo | user 発話がメタ（`<command-message>` / `<local-command-stdout>`）だけ | 候補外、intent 空 |
| 2b | INC_NOISE | sample-app | 最初の発話が `# Daily Report` | 候補外（ノイズ） |
| 2c | INC_SHORT_INTENT | notes | intent「こんにちは」（8 文字未満） | 候補外 |
| 2d | INC_WEAK | demo-repo | 明確なシグナルも完了報告も無い | weak 0「完了報告なし」 |
| 2e | DONE_CURRENT | sample-app | 「未対応」あり。done ファイルに last_ts と同じ値 | detect では strong、scan では除外 |
| 2f | DONE_STALE | notes | 「後で」「残り」あり。done ファイルに last_ts − 1 時間 | scan に残る |
| 30 | PR_BRANCH | demo-repo | gitBranch が main → feature/pr-demo → main。pr-link 行（#12）、本文 URL（other-repo#3、demo-repo#7・#8・#9・#12） | branch `feature/pr-demo`、候補は #12(pr-link)・#9・#8 の 3 件 |
| 31 | PR_NONE | sample-app | gitBranch `feature/no-pr-yet`、PR の手がかり無し | 候補 0 件 |
| 32 | PR_NO_BRANCH | notes | gitBranch が main だけ | branch null |

done ファイルには、存在しない session_id（`f0000000-0000-4000-8000-00000000dead`）も 1 件入っている。

### 検索語（SEARCH・SPECIAL_CHARS ほか）

| 語 | 置き場所 | Python 版 |
|---|---|---|
| `LoginForm`（`loginform` / `LOGINFORM` で検索） | SEARCH の user | 1 件 |
| `設定ファイル` | SEARCH の assistant | 1 件 |
| `word phrase` | SEARCH の user（空白を含む語） | 1 件 |
| `needle-line3` | SEARCH の assistant の 3 行目 | 1 件（スニペットは 3 行目） |
| `longline-token` | SEARCH の 80 文字超の行（日本語） | 1 件（80 文字 + `...`） |
| `crossblock-left crossblock-right` | SEARCH の assistant 行。2 つの text ブロック（`…crossblock-left` と `crossblock-right…`）にまたがる。時刻は前の行と同じ | 1 件（ブロックを空白でつないだ文字列から作ったスニペット） |
| `前の行\n改行後` | SEARCH の「改行前の行\n改行後の行」 | 1 件（スニペットは 1 行目） |
| `subagent-task-token` / `subagent-answer-token` | SEARCH の subagents | 各 1 件 |
| `resultonly-token` | SEARCH の tool_result だけ | 0 件 |
| `toolcmd-token` | Bash の `command` | 0 件（Python 版は tool_use を見ない） |
| `toolpath-token` | Read の `file_path` | 0 件 |
| `prio-path-token` / `prio-pattern-token` | Grep の `path` と `pattern`（`path` が優先） | 0 件 |
| `toolpattern-token` | Glob の `pattern` だけ | 0 件 |
| `toolquery-token` | WebSearch の `query` | 0 件 |
| `toolurl-token` | WebFetch の `url` | 0 件 |
| `tooljson-token` | TodoWrite（代表キー無し → JSON 文字列） | 0 件 |
| `prio-command-token` / `prio-file-token` | 同じ input に `command` と `file_path`（`command` が優先） | 0 件 |
| `nonstr-command-token` / `nonstr-url-token` | `command` が配列（文字列でないので `url` が使われる） | 0 件 |
| `cwdonly` `c0ffee` `branchonly` `queueonly` `attachonly` `titleonly` | STRUCT_ONLY の構造部分 | 0 件 |
| `"double-quoted"` `C:\demo\dir` `it's` `$(echo injected)` `* char` `[a-z]+` `%s` | SPECIAL_CHARS | 各 1 件 |
| `nocwd-token` | NO_CWD | 1 件（project `(Global/No Directory)`） |
| `quotepath-token` | QUOTE_PATH | 1 件 |
| `machine-b-token` | home-b の B_ONLY | home-a では 0 件、home-b では 1 件 |

Python 版の検索結果は rglob の順（ファイルシステム依存）でまとめられるため、対照テストでは並びを揃えてから比べること。

## home-b のセッション

| SID の名前 | プロジェクト | 内容 |
|---|---|---|
| LIST_BASIC | demo-repo | home-a と同じ session_id。本文と時刻は別（2026-11-14） |
| B_ONLY | remote-tool | 本文に `machine-b-token`。2026-11-16 11:00 JST |

## bin/claude（偽の claude）

標準入力を `FAKE-CLAUDE:` を前置して標準出力に返す。環境変数で動きを変える。

| 変数 | 動き |
|---|---|
| `FAKE_CLAUDE_ARGS_FILE` | 引数を 1 行ずつこのファイルに書く（上書き） |
| `FAKE_CLAUDE_EXIT` | 標準入力を読み捨て、stderr に `fake failure` を出してこの終了コードで終わる |
| `FAKE_CLAUDE_SLEEP` | 応答の前にこの秒数だけ待つ（timeout の確認用） |

`makeLocalExec({ pathPrepend: [FAKE_BIN] })` で PATH の先頭に入る。

## makeBigHome（実行時に生成）

`makeBigHome({ tmpRoot, sessionBytes, matchBytes, keyword, matchFileBytes })` は、`os.tmpdir()` 配下に一時ホームを作って絶対パスを返す。後始末は呼び出し側で `fs.rmSync(home, { recursive: true, force: true })`。

- `sessionBytes`: `BIG_SESSION_ID` のファイルをこのバイト数以上にする。1 行目は `BIG_FIRST_PROMPT`、最後の assistant 行は `BIG_LAST_AI`（「残り」を含む）、間はフィラー
- `matchBytes`: `keyword`（既定 `BIG_KEYWORD`）を含む約 1 KiB の assistant 行を、合計がこのバイト数以上になるまで書く。1 ファイルが `matchFileBytes`（既定 2 MiB）を超えたら次のセッションに分ける。1 ファイルに集めたいときは `matchFileBytes` を大きくする
- 生成結果は `<home>/big-manifest.json`（`.claude` の外）に `{sessionId, matchSessionIds, matchLines, matchBytes}` で書く

## テスト番号から引く

| テスト | 使うもの |
|---|---|
| 1 | HOME_A・HOME_B と `kind: "nosh"` / `"unreachable"` のマシン |
| 2 | HOME_A・HOME_B（マシン数） |
| 3 | HOME_EMPTY |
| 4 | LIST_BASIC（home-a と home-b） |
| 5 | HOME_A と timeout するマシン（local-exec の timeout） |
| 6 | HOME_A 全体。特に SESSIONS_ONLY・HISTORY_AND_SESSIONS・CLEAR_ONLY・NO_BODY・EMPTY_DISPLAY |
| 7 | EMOJI_PREVIEW・LONG_PREVIEW・HISTORY_AND_SESSIONS（メタの preview） |
| 8 | LIST_BASIC（一致）、MIXED_LINE（差分 3） |
| 9 | HOME_A + HOME_B |
| 10 | HOME_A と `NOW_MS`（今日: SEARCH・PR_BRANCH・LIST_BASIC・INC_NO_REPLY。今週の境界 2026-11-09 12:00 JST の前後に SPECIAL_CHARS（11:01、外側）と STRUCT_ONLY（13:01、内側）。last_ts は history の最後の時刻） |
| 11 | フィクスチャ不要 |
| 12 | SEARCH（`LOGINFORM`・`設定ファイル`・`word phrase`・`needle-line3`・`longline-token`・`crossblock-left crossblock-right`） |
| 13 | SEARCH の subagents（`subagent-answer-token`） |
| 14 | SEARCH の tool_use（`toolcmd-token` ほか上の表） |
| 15 | SEARCH（`resultonly-token`） |
| 16 | STRUCT_ONLY（`cwdonly`・`c0ffee` ほか） |
| 17 | SPECIAL_CHARS、SEARCH（改行を含む語） |
| 18 | フィクスチャ不要（HOME_A で exec が呼ばれないこと） |
| 19 | HOME_A の検索結果（共通語の例: `の`） |
| 20 | `makeBigHome({ matchBytes: 9 MiB })` |
| 21 | `makeBigHome({ matchBytes, matchFileBytes: 大 })` を小さい chunkSize で。または SEARCH を小さい chunkSize で |
| 22 | DETAIL（ほかに MIXED_LINE・SEARCH） |
| 23 | `makeBigHome({ sessionBytes: 1.1 MiB 以上 })` |
| 24 | DETAIL・LIST_BASIC |
| 25〜30 | フィクスチャ不要（QUOTE_PATH の project をクォートの例に使ってよい） |
| 31 | LIST_BASIC（13 ターン以下）、SUMMARY_LONG（14 ターン以上・500 文字超） |
| 32・33 | FAKE_BIN（`FAKE_CLAUDE_ARGS_FILE` / `FAKE_CLAUDE_EXIT` / `FAKE_CLAUDE_SLEEP`）。33 の期待値は `oracle("summary_error", ...)` |
| 34 | フィクスチャ不要（msg_count は LIST_BASIC など） |
| 35 | INC_NO_REPLY〜INC_WEAK（20〜2d）、DONE_CURRENT・DONE_STALE |
| 36 | HOME_A 全体（`scan_incomplete` strict true/false） |
| 37 | `makeBigHome({ sessionBytes })`（`BIG_FIRST_PROMPT` / `BIG_LAST_AI`） |
| 38 | HOME_A の `.claude-resume-done.json` を一時ディレクトリへコピーして書き込み、`oracle("is_marked_done", ...)` で確認 |
| 39 | DONE_CURRENT・DONE_STALE（コピーしたホームで） |
| 40 | HOME_EMPTY（done ファイル無し）、壊れた done ファイルは一時ホームで作る |
| 41 | HOME_A の `scan_incomplete` の結果 |
| 42・43 | HOME_A の `scan_incomplete` の結果を候補として使う |
| 44・45 | フィクスチャ不要（45 は FAKE_BIN の有無をマシンごとに変える） |
| 46 | PR_BRANCH・PR_NONE・PR_NO_BRANCH・NO_CWD |
| 47 | 保存済みリンク・ブランチ・PR リンク/URL・特定できない → PR_BRANCH（cache / cmd_table / isdir を変える）、PR なし → PR_NONE、cwd なし → NO_CWD、ブランチなし → PR_NO_BRANCH |
| 48〜51 | フィクスチャ不要 |
| 52 | SPECIAL_CHARS の語、QUOTE_PATH の project、HOME_A の session_id |
| 53 | フィクスチャ不要 |
| 54 | DETAIL（空行・`not json at all`・`{"broken": `）、HOME_A の history.jsonl の壊れた行、`sessions/40199.json` |
| 55 | フィクスチャ不要 |

home-a のデータを書き換えるテスト（38〜40 など）は、ホームを一時ディレクトリへコピーしてから使うこと。
