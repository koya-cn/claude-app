# claude-resume mod（Herdr.app）開発リファレンス

Herdr.app 用の mod `herdr-mod/claude-resume/` を直す・足すときに知っておくべき構成、Herdr.app の制約、確かめ方をまとめる。導入・使い方・Python 版との違いは `herdr-mod/README.md` を参照。

- 決定: [0002](../adr/0002-herdr-app-resume-mod.md)（JS で再実装）・[0003](../adr/0003-herdr-mod-remote-fetch-via-exec.md)（exec で取得）・[0004](../adr/0004-herdr-mod-store-in-app-data-files.md)（保存先）・[0005](../adr/0005-herdr-mod-yield-to-host.md)（区切りと上限時間）
- 開発時の仕様・設計・テスト計画・計測の記録: `docs/work/herdr-app-resume-mod/`（spec.md・design.md・test-plan.md・spike.md。2026-11-30 で完了）

## 構成

```
herdr-mod/
  install.sh                Windows 側の mods/ へ 2 つの mod をコピー（レイアウトは書き換えない）
  package.json              npm test（node:test、TZ=Asia/Tokyo）
  claude-resume/
    mod.json                {"place": "none"}（開くキーは README で案内）
    main.js                 状態・キー操作・読み込み（cx.spawn）
    ui/                     画面ごとの描画（list / search / detail / incomplete / common）
    lib/                    herdr・gpui を import しない純粋な ES モジュール
  claude-resume-button/     左サイドバーの「過去の会話」の行（押すと claude-resume を開く）
    mod.json  main.js
    lib/launcher.js         専用の Space「過去の会話」で開く手順（herdr を import せず、run などを引数で受け取る）
  tests/
    *.test.js               lib のテスト
    helpers/local-exec.js   実際に sh を動かすテスト用 exec
    oracle/py_oracle.py     Python 版の関数を呼び、結果を突き合わせる
    fixtures/               架空のホーム（home-a / home-b / home-empty）と偽の claude
    check-mod.sh            herdr-app check で 2 つの mod を 1 回ずつ読み込む
```

- lib のうち、マシンに触る関数は引数で `exec` を受け取る。重い関数はオプションで `pause` を受け取る（ADR 0005）
- 画面（`main.js`・`ui/`）は自動テストの対象外で、実機で確かめる
- 開く入口は、`keys.json` のキーと、左サイドバーの行（`claude-resume-button`）。行はレイアウトの `sidebar` に足したときだけ出る（手順は `herdr-mod/README.md`）。行を押すと、専用の Space「過去の会話」（無ければ、この PC 以外の最初のマシンに作る）へ移って claude-resume を表示する。名前を「claude-resume」にしないのは、プロジェクトの無い会話を開くときに本体がその名前の Space を使うため

| lib | 役割 |
|---|---|
| `remote.js` | 固定スクリプトの実行と、5 MiB ずつの分割取得（`readChunked`） |
| `machines.js` | マシンの probe、`sessionKey` |
| `sessions.js`・`search.js`・`detail.js` | 一覧・検索・会話詳細の取得と解析 |
| `incomplete.js`・`triage.js`・`prstate.js` | 未完了の検出、AI トリアージ、PR のマージ判定 |
| `summary.js` | AI 要約（`claude` を一時ファイル経由で呼ぶ） |
| `launch.js` | Herdr.app で開く（`run("tab.new" / "space.new")`） |
| `aggregate.js`・`prcheck.js` | 全マシン分の取りまとめ、PR の確認 |
| `store.js`・`donequeue.js` | 保存（ADR 0004）、完了の書き込みの直列化 |
| `pace.js`・`jsonl.js`・`viewtext.js` | 区切り、JSONL の解析、表示の文言と集計 |

## Herdr.app の制約と落とし穴

どれも 2026-11 の実測で、Herdr.app に同梱の `AGENTS.md`・`herdr.d.ts` には書かれていないものを含む。

### JS の実行

- JS エンジンは QuickJS で、Node より大幅に遅い。Node のテストが速くても、実機で遅いことがある
- `cx.spawn` の処理がホストへ戻らずに JS を約 0.5 秒続けると、黙って止められる（例外にならず、`catch`・`finally` も走らない）。重い処理は `cx.timer.after(0)` を await して区切る（`await Promise.resolve()` では区切れない）。ADR 0005
- 正規表現は、数 MB の文字列で 0.5 秒を超える。大きな文字列は `split` で分けてから扱う
- `setTimeout` は無い。タイマーは `cx.timer.after` / `every`
- `cx` は持ち続けない。コールバックごとに渡されたものを使う

### 別マシンへの exec（hc exec 経由）

- 出力は base64 で受け渡される。元の大きさで約 6 MiB を超えると「`herdr.exec`: hc exec: 」で失敗する
- 引数の合計が約 32,000 文字を超えると「os error 206」で失敗する
- 1 往復に約 80ms かかる
- 対応は ADR 0003（5 MiB ずつ取得、長い prompt は一時ファイル経由）

### 画面（gpui）

- `v_virtual_list` の行の描画の中では `on_click` などを登録できない。登録すると例外になり、行が 1 つも出ない（`herdr-app status` の errors にも出ない）。クリックはリストの `on_item_click(key, cx)` で受ける。行の中で `InputState.new` なども作れない
- 改行を含む文字列は折り返して隣の行に重なる。一覧の行では改行を空白にする
- `checking()` が true の間（`herdr-app check` 中）も init と exec は動く。init の最初で `if (checking()) return;` と守る
- ソースを書き換えると、開いているタブが読み込み直されて init が再実行されることがある。init では読み込みを始めるだけにし、Space やタブを作る処理はボタン・キーの操作からだけ呼ぶ。ただし、読み込み直しは当てにならないので、確かめるときはタブを閉じて開き直す

### 保存・タブ・その他

- `localStorage` はタブごとに分かれ、`await` の後で別の mod の保存先に書き込まれることがある。使わない（ADR 0004）
- `fs/promises` のパスは `~` が展開されない。`appHome()` を頭に付ける
- `space.new` で `machine` を省くと、表示中の Space のマシンに作られる。この PC に作るには `machine: ""` を渡す
- `run(...)` は同期で `null` を返す（id は返らない）。作った Space は `spaces()` から探し直す。この PC の Space は `await` を 1 回挟めば見えるが、WSL などの Space は現れるまで時間がかかるので、`cx.timer.after` で待ちながら何度か探す（2026-11-30 実機）
- `space.new` は、シェルのタブを 1 つ持つ Space を作る。mod のタブだけにしたいときは、`tab.new {space, mod}` で足してから最初のタブを `tab.close {id, confirmed: true}` で閉じる
- WSL 側からファイルを書き換えても、開いているタブや新しいタブが読み込み直さないことがある。Windows 側から日時を更新する（`cmd.exe /c "copy /b main.js +,,"` をそのフォルダで実行）と読み込み直す
- `tab.new {focus: false}` で作ったタブの mod は、最初に表示されるまで init が走らない
- ブラウザで URL を開くには `exec("explorer.exe", [url])`（`on` なし）を使う。成功しても終了コードは 1 なので、reject したときだけ失敗とみなす
- 同梱のレイアウト（`main.json` など）や同梱の mod（タブの「+」メニューの `new-menu` など）に手を入れても、起動時に元へ戻る。自作の部品は、自分のレイアウト（複製したもの）にブロックとして足す
- `herdr-app check` や Herdr.app の読み込みは、mod のフォルダに `gpui-kit.d.ts`・`jsconfig.json` を書き出す（`gpui-kit.d.ts` は `ui/` などのサブフォルダにも）。リポジトリでは `.gitignore` で除外し、`install.sh` はコピーしない

## 確かめ方

```sh
cd herdr-mod
npm test                 # lib のテスト。Python 版との対照テストは Python 版が無いと skip
sh tests/check-mod.sh    # skip: ではなく exit 0 になること
sh install.sh            # Windows 側へ入れる。開いているタブは閉じて開き直す
```

実機で確かめるときは、作業中の Space を乱さないようにする。

1. 確認用の Space を `herdr-app do space.new '{"name":"…","focus":false}'` で作る
2. `tab.new {space, mod: "claude-resume", focus: false}` で開く
3. `space.select` → `tab.select` で一度だけ表示して init を走らせ、すぐ元の Space・タブに戻す
4. 表示を切り替えたい・時間を測りたいときは、インストール先の `main.js` だけに `// TEST-ONLY` の一時コードを入れる。結果は `${appHome()}/data/claude-resume/` にファイルで書かせる
5. 終わったら `space.close {id, confirmed: true}` で閉じ、`sh install.sh` で正式な版に戻す（`grep TEST-ONLY` が 0 件であること）

## 性能の基準（spec N-1）

| 項目 | 目標 | 2026-11-27 の計測 |
|---|---|---|
| 一覧の初期表示 | 5 秒以内 | 0.96 秒（467 件） |
| 検索 `未完了` | 3 秒以内 | 1.08 秒（303 件） |
| 検索 `herdr` | 10 秒以内 | 5.20 秒（4,401 件） |
| 未完了の全件走査 | 60 秒以内 | 5.18 秒（候補 158 件） |

- 計測時の `~/.claude/projects` は、直下の `*.jsonl` 529 件・`subagents/` 327 件・約 1.09GB。1 回だけの計測
- 検索と走査は、画面と同じ関数を mod の中で呼んだ時間で、描画は含まない
- 空白で区切ったよく使う語の組み合わせ（`the spec` など）の検索は、断片すべてで絞るため目標を超えうる（既知の制約）

## Changelog

- 2026-11-30: 初版。`docs/work/herdr-app-resume-mod/` から promote。左サイドバーから開く行（`claude-resume-button`、`docs/work/herdr-app-resume-launcher/`）を含む
