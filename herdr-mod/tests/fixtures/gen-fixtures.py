"""herdr-mod/tests/fixtures を決定的に生成する（全データ架空）。

使い方: python3 -I gen-fixtures.py <fixtures_dir>
"""
import json
import os
import shutil
import sys
import uuid
from datetime import datetime, timedelta, timezone

JST = timezone(timedelta(hours=9))
NS = uuid.UUID("12345678-1234-5678-1234-567812345678")

DEMO = "/home/demo/work/demo-repo"
SAMPLE = "/home/demo/work/sample-app"
NOTES = "/home/demo/notes"
CWDONLY = "/home/demo/work/cwdonly-proj"
QUOTE = "/home/demo/work/it's demo"
REMOTE = "/home/demo/work/remote-tool"


def enc_dir(cwd):
    # Claude Code はパスの英数字以外を "-" にしてディレクトリ名にする
    return "".join(c if c.isalnum() else "-" for c in cwd) if cwd else "-home-demo"


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def ms(dt):
    return int(dt.timestamp() * 1000)


def dumps(o):
    return json.dumps(o, ensure_ascii=False, separators=(",", ":"))


class Session:
    def __init__(self, home, sid, cwd, start, branch="main", jsonl_dir=None):
        self.home = home
        self.sid = sid
        self.cwd = cwd
        self.t = start
        self.branch = branch
        self.lines = []
        self.history = []
        self.parent = None
        self.n = 0
        self.dir = jsonl_dir or enc_dir(cwd)
        home.sessions.append(self)

    def _uuid(self, explicit=None):
        self.n += 1
        return explicit or str(uuid.uuid5(NS, f"{self.sid}:{self.n}"))

    def tick(self, minutes=1):
        self.t = self.t + timedelta(minutes=minutes)

    def _common_tail(self, d, u):
        d["uuid"] = u
        d["timestamp"] = iso(self.t)
        if self.cwd is not None:
            d["cwd"] = self.cwd
        d["sessionId"] = self.sid
        d["gitBranch"] = self.branch
        return d

    def user(self, content, history=None, uid=None, minutes=1, sidechain=False):
        """history: None=文字列 content なら履歴にも書く / False=書かない / str=表示文字列を指定"""
        self.tick(minutes)
        u = self._uuid(uid)
        d = {"parentUuid": self.parent, "isSidechain": sidechain, "type": "user",
             "message": {"role": "user", "content": content}}
        self.lines.append(dumps(self._common_tail(d, u)))
        self.parent = u
        if history is None and isinstance(content, str):
            history = content
        if isinstance(history, str):
            self.hist(history)
        return u

    def hist(self, display, project=None):
        self.history.append({"display": display, "pastedContents": {}, "timestamp": ms(self.t),
                             "project": self.cwd if project is None else project,
                             "sessionId": self.sid})

    def assistant(self, content, uid=None, minutes=1, sidechain=False):
        self.tick(minutes)
        if isinstance(content, str):
            content = [{"type": "text", "text": content}]
        u = self._uuid(uid)
        d = {"parentUuid": self.parent, "isSidechain": sidechain,
             "message": {"model": "claude-x", "id": f"msg_demo{self.sid[:8]}{self.n:03d}",
                         "type": "message", "role": "assistant", "content": content},
             "type": "assistant"}
        self.lines.append(dumps(self._common_tail(d, u)))
        self.parent = u
        return u

    def tool_use(self, name, inp, text_before=None, text_after=None):
        tid = f"toolu_demo{self.sid[:8]}{self.n + 1:03d}"
        blocks = []
        if text_before:
            blocks.append({"type": "text", "text": text_before})
        blocks.append({"type": "tool_use", "id": tid, "name": name, "input": inp})
        if text_after:
            blocks.append({"type": "text", "text": text_after})
        self.assistant(blocks)
        return tid

    def tool_result(self, tid, content, is_error=False):
        self.user([{"type": "tool_result", "tool_use_id": tid, "content": content, "is_error": is_error}],
                  history=False)

    def raw(self, d):
        self.lines.append(dumps(d))

    def raw_text(self, s):
        self.lines.append(s)

    def snapshot(self):
        mid = self._uuid()
        self.raw({"type": "file-history-snapshot", "messageId": mid,
                  "snapshot": {"messageId": mid, "trackedFileBackups": {}, "timestamp": iso(self.t)},
                  "isSnapshotUpdate": False})

    def attachment(self, text="作業ディレクトリ情報"):
        u = self._uuid()
        d = {"parentUuid": self.parent, "isSidechain": False,
             "attachment": {"type": "environment", "snapshot": {"workingDirectory": self.cwd or "/home/demo",
                                                                "isGitRepo": True, "platform": "linux"}},
             "type": "attachment", "uuid": u, "timestamp": iso(self.t),
             "rendered": [{"content": text}], "renderedRole": "user"}
        if self.cwd is not None:
            d["cwd"] = self.cwd
        d["sessionId"] = self.sid
        d["gitBranch"] = self.branch
        self.raw(d)

    def queue_op(self, content):
        self.raw({"type": "queue-operation", "operation": "enqueue", "timestamp": iso(self.t),
                  "sessionId": self.sid, "content": content})

    def last_prompt(self, text):
        self.raw({"type": "last-prompt", "lastPrompt": text, "leafUuid": self.parent, "sessionId": self.sid})

    def ai_title(self, text):
        self.raw({"type": "ai-title", "aiTitle": text, "sessionId": self.sid})

    def pr_link(self, repo, number):
        self.raw({"type": "pr-link", "sessionId": self.sid, "prNumber": number,
                  "prUrl": f"https://github.com/{repo}/pull/{number}", "prRepository": repo,
                  "timestamp": iso(self.t)})


class Home:
    def __init__(self, root):
        self.root = root
        self.sessions = []
        self.win_sessions = []  # (filename, dict or raw str)
        self.subagents = []     # (session, agent_id, lines)
        self.history_extra = []  # 壊れた行など

    def write(self):
        claude = os.path.join(self.root, ".claude")
        os.makedirs(claude, exist_ok=True)
        hist = []
        for s in self.sessions:
            hist.extend(s.history)
        hist.sort(key=lambda h: h["timestamp"])
        lines = [dumps(h) for h in hist]
        for pos, raw in self.history_extra:
            lines.insert(pos, raw)
        with open(os.path.join(claude, "history.jsonl"), "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        for s in self.sessions:
            d = os.path.join(claude, "projects", s.dir)
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, f"{s.sid}.jsonl"), "w", encoding="utf-8") as f:
                f.write("\n".join(s.lines) + "\n")
        for s, agent_id, lines in self.subagents:
            d = os.path.join(claude, "projects", s.dir, s.sid, "subagents")
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, f"agent-{agent_id}.jsonl"), "w", encoding="utf-8") as f:
                f.write("\n".join(lines) + "\n")
        if self.win_sessions:
            d = os.path.join(claude, "sessions")
            os.makedirs(d, exist_ok=True)
            for name, body in self.win_sessions:
                with open(os.path.join(d, name), "w", encoding="utf-8") as f:
                    f.write(body if isinstance(body, str) else dumps(body))


def jst(y, mo, d, h, mi=0):
    return datetime(y, mo, d, h, mi, tzinfo=JST)


def sid(prefix, n):
    return f"{prefix}{n:06x}-0000-4000-8000-{n:012x}"


def win_session(pid, s_id, cwd, started, name):
    return {"pid": pid, "sessionId": s_id, "cwd": cwd, "startedAt": ms(started), "version": "2.0.0",
            "kind": "interactive", "entrypoint": "cli", "name": name, "status": "idle",
            "updatedAt": ms(started)}


# ─────────────────────────────── home-a ───────────────────────────────

def build_home_a(root):
    h = Home(root)
    A = lambda n: sid("a0", n)  # noqa: E731

    # 01 一覧の基本（テキスト行だけ）。home-b にも同じ session_id がある
    s = Session(h, A(0x01), DEMO, jst(2026, 11, 16, 8, 50))
    s.snapshot()
    s.user("README の構成を見直したい")
    s.assistant("現在の README は 4 つの節で構成されています。")
    s.user("インストール手順の節を先頭に移して")
    s.assistant("インストール手順を先頭に移しました。")
    s.user("ありがとう。目次も更新して")
    s.assistant("目次を更新しました。")
    s.ai_title("README の構成見直し")
    s.last_prompt("ありがとう。目次も更新して")

    # 02 sessions/*.json にだけある（history.jsonl に無い）
    s = Session(h, A(0x02), SAMPLE, jst(2026, 11, 15, 20, 0))
    s.user("sessions だけにあるセッションの依頼", history=False)
    s.assistant("sessions/*.json からだけ見つかるセッションです。")
    h.win_sessions.append(("40102.json", win_session(40102, A(0x02), SAMPLE, jst(2026, 11, 15, 20, 0), "only-sessions")))

    # 03 history と sessions/*.json の両方にある（history 側を優先）。最初の user 行がメタ
    s = Session(h, A(0x03), NOTES, jst(2026, 11, 14, 9, 0))
    s.user("<local-command-caveat>Caveat: The messages below were generated by the user while running local "
           "commands. DO NOT respond to these messages or otherwise consider them in your response unless "
           "the user explicitly asks you to.</local-command-caveat>", history=False)
    s.user("メモの見出しを整理したい")
    s.assistant("見出しを 3 段階に整理しました。")
    h.win_sessions.append(("40103.json", win_session(40103, A(0x03), "/home/demo/work/other-place",
                                                     jst(2026, 11, 16, 11, 0), "both-sources")))

    # 04 /clear だけ（一覧から除外）
    s = Session(h, A(0x04), DEMO, jst(2026, 11, 13, 10, 0))
    s.user("<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>",
           history="/clear")
    s.user("<local-command-stdout></local-command-stdout>", history=False)
    s.hist("/clear")

    # 05 本文 0 件（ツールだけ。一覧から除外）
    s = Session(h, A(0x05), SAMPLE, jst(2026, 11, 12, 10, 0))
    s.hist("ツールだけのセッション")
    s.snapshot()
    t = s.tool_use("Bash", {"command": "ls", "description": "List files"})
    s.tool_result(t, "a.txt\nb.txt")

    # 06 最初の display が空（(名前なし)）。後の履歴でプロジェクトが変わる
    s = Session(h, A(0x06), NOTES, jst(2026, 11, 11, 9, 0))
    s.tick()
    s.hist("")
    s.user("あとから入力した依頼: メモを週ごとにまとめて")
    s.assistant("週ごとの見出しを付けました。")
    s.tick()
    s.hist("続きの依頼: 月ごとにもまとめて", project="/home/demo/notes-v2")
    s.user("続きの依頼: 月ごとにもまとめて", history=False)
    s.assistant("月ごとの見出しも付けました。")

    # 07 preview に絵文字・結合文字（70 コードポイント目が ZWJ 絵文字の途中）
    s = Session(h, A(0x07), DEMO, jst(2026, 10, 20, 9, 0))
    family = "\U0001F468\u200D\U0001F469\u200D\U0001F467\u200D\U0001F466"
    text = ("表示確認\U0001F389\n\n  か\u3099e\u0301   " + "あ" * 55 + family + " 後半の説明が続きます。")
    s.user(text, history="表示確認🎉 絵文字の依頼")
    s.assistant("絵文字を含む依頼を受け付けました。")

    # 08 preview が 70 文字超（空白・改行・タブの圧縮）
    s = Session(h, A(0x08), SAMPLE, jst(2026, 10, 21, 9, 0))
    s.user("一覧のプレビューが長い場合の確認です。\tタブと  連続した空白と\n改行を含みます。"
           "This sentence keeps going so that the preview is clearly longer than seventy characters.")
    s.assistant("長いプレビューを確認しました。")

    # 09 混在行（1 行の assistant content に text と tool_use）
    s = Session(h, A(0x09), DEMO, jst(2026, 11, 10, 15, 0))
    s.user("混在行のテスト: ファイル一覧を確認して")
    t = s.tool_use("Bash", {"command": "ls src", "description": "List src"}, text_before="ファイルを確認します。")
    s.tool_result(t, "index.js\nutil.js")
    t = s.tool_use("Read", {"file_path": DEMO + "/src/index.js"})
    s.tool_result(t, "export default 1;")
    s.assistant("確認できました。")
    t = s.tool_use("Edit", {"file_path": DEMO + "/src/util.js", "old_string": "a", "new_string": "b"},
                   text_after="編集しました。")
    s.tool_result(t, "ok")

    # 10 検索（大文字小文字・日本語・空白・2 行目以降・80 文字超・tool_use 各種・tool_result だけ）
    s = Session(h, A(0x10), SAMPLE, jst(2026, 11, 16, 10, 0))
    s.user("Please review the LoginForm component.")
    s.assistant("設定ファイルを読み込む処理を確認しました。")
    s.user("Add a multi word phrase to the README.")
    s.assistant("一行目の説明\n二行目の説明\n三行目に needle-line3 があります")
    s.assistant("longline-token " + "あいうえおかきくけこ" * 10)
    # 2 つの text ブロックにまたがる語（Python 版はブロックを空白でつないでから照合する）。
    # 後ろの行の時刻を変えないよう、前の行と同じ時刻にする
    s.assistant([{"type": "text", "text": "前半の説明 crossblock-left"},
                 {"type": "text", "text": "crossblock-right 後半の説明"}], minutes=0)
    t = s.tool_use("Bash", {"command": "grep -rn toolcmd-token src/", "description": "Search source"})
    s.tool_result(t, "src/a.ts:1: resultonly-token")
    t = s.tool_use("Read", {"file_path": SAMPLE + "/src/toolpath-token.ts"})
    s.tool_result(t, [{"type": "text", "text": "export const a = 1;"}])
    t = s.tool_use("Grep", {"pattern": "prio-pattern-token", "path": "src/prio-path-token"})
    s.tool_result(t, "No matches found")
    t = s.tool_use("Glob", {"pattern": "**/toolpattern-token*.ts"})
    s.tool_result(t, "No files found")
    t = s.tool_use("WebSearch", {"query": "toolquery-token latest"})
    s.tool_result(t, "no results")
    t = s.tool_use("WebFetch", {"url": "https://example.com/toolurl-token", "prompt": "summarize"})
    s.tool_result(t, "fetched")
    t = s.tool_use("TodoWrite", {"todos": [{"content": "tooljson-token を確認", "status": "pending",
                                            "activeForm": "確認中"}]})
    s.tool_result(t, "Todos have been modified successfully")
    t = s.tool_use("mcp__demo__run", {"file_path": "/tmp/prio-file-token", "command": "prio-command-token"})
    s.tool_result(t, "done")
    t = s.tool_use("mcp__demo__fetch", {"command": ["nonstr-command-token"], "url": "https://example.com/nonstr-url-token"})
    s.tool_result(t, "done")
    s.assistant("改行前の行\n改行後の行")
    s.assistant("検索用セッションの確認が終わりました。")
    sub = []
    sp = None
    for i, (role, text) in enumerate([("user", "subagent-task-token を調べて"),
                                      ("assistant", "subagent-answer-token が見つかりました")]):
        u = str(uuid.uuid5(NS, f"{s.sid}:sub:{i}"))
        t_ = iso(jst(2026, 11, 16, 10, 5 + i))
        if role == "user":
            d = {"parentUuid": sp, "isSidechain": True, "type": "user",
                 "message": {"role": "user", "content": text}}
        else:
            d = {"parentUuid": sp, "isSidechain": True,
                 "message": {"model": "claude-x", "id": f"msg_demosub{i}", "type": "message", "role": "assistant",
                             "content": [{"type": "text", "text": text}]},
                 "type": "assistant"}
        d.update({"uuid": u, "timestamp": t_, "cwd": SAMPLE, "sessionId": s.sid, "gitBranch": "main",
                  "agentId": "a1b2c3d4e5f6"})
        sub.append(dumps(d))
        sp = u
    h.subagents.append((s, "a1b2c3d4e5f6", sub))

    # 11 構造部分だけに語がある（cwd・uuid・gitBranch・queue-operation・ai-title・attachment）
    s = Session(h, A(0x11), CWDONLY, jst(2026, 11, 9, 13, 0), branch="branchonly-token")
    s.queue_op("queueonly-token の依頼")
    s.user("構造だけに語がある場合の確認", uid="c0ffee00-1111-4222-8333-444455556666")
    s.attachment("attachonly-token")
    s.assistant("了解しました。構造の確認を始めます。")
    s.ai_title("titleonly-token")

    # 12 特殊文字（" \ ' $( * ` 正規表現記号 % 改行）
    s = Session(h, A(0x12), SAMPLE, jst(2026, 11, 9, 11, 0))
    s.user("特殊文字を含む本文の確認")
    s.assistant('He said "double-quoted" here\n'
                "Windows path C:\\demo\\dir\\file.txt\n"
                "it's a single-quote test\n"
                "command substitution $(echo injected) should stay literal\n"
                "glob star *.txt and a lone * char\n"
                "backtick `uname` text\n"
                "regex chars: [a-z]+ (x|y) a.b ^start end$\n"
                "printf format %s and %d stay literal")

    # 13 詳細（text・文字列 content・thinking・tool_use・tool_result 各種）と壊れた行
    s = Session(h, A(0x13), DEMO, jst(2026, 11, 8, 14, 0))
    s.raw_text("")
    s.raw_text("not json at all")
    s.user("詳細表示のテスト用セッションです。")
    s.raw_text('{"broken": ')
    s.assistant([{"type": "thinking", "thinking": "まず構成を確認する。", "signature": "sig-demo-1"},
                 {"type": "text", "text": "構成を確認します。"}])
    t = s.tool_use("Bash", {"command": "ls -la src", "description": "List source files"})
    s.tool_result(t, "README.md\nsrc\n")
    t = s.tool_use("Read", {"file_path": DEMO + "/README.md"})
    s.tool_result(t, [{"type": "text", "text": "# Demo Repo"},
                      {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "iVBORw0KGgo="}}])
    t = s.tool_use("ExitPlanMode", {})
    s.tool_result(t, "Exit code 1\nerror: not found", is_error=True)
    t = s.tool_use("Bash", {"command": "true", "description": "No output"})
    s.tool_result(t, "")
    s.user([{"type": "text", "text": "リスト形式のユーザー発話です。"}], history="リスト形式のユーザー発話です。")
    s.assistant([{"type": "thinking", "thinking": "", "signature": "sig-demo-2"},
                 {"type": "text", "text": "詳細表示の確認が終わりました。"}])
    s.raw_text("   ")

    # 14 cwd が無い（Global/No Directory。PR の cwd なし経路）
    s = Session(h, A(0x14), None, jst(2026, 11, 7, 10, 0), branch="feature/no-cwd")
    s.hist("cwd の無いセッション", project="")
    s.user("cwd の無いセッション", history=False)
    s.assistant("参照: https://github.com/example/demo-repo/pull/21 を確認しました。nocwd-token")

    # 15 パスに空白と ' を含むプロジェクト
    s = Session(h, A(0x15), QUOTE, jst(2026, 11, 6, 10, 0))
    s.user("クォートが必要なパスのセッション quotepath-token")
    s.assistant("パスに空白と引用符があります。")

    # 16 要約: 15 ターン・500 文字超の発話あり（中略が入る）
    s = Session(h, A(0x16), DEMO, jst(2026, 11, 5, 9, 0))
    for i in range(1, 16):
        if i == 3:
            s.user("長い依頼です。" + "仕様の詳細を説明します。" * 50)
        else:
            s.user(f"ターン {i} の依頼です")
        s.assistant(f"ターン {i} の回答です")

    # ── 未完了検出（test 35） ──
    def inc(n, cwd, start, user_text, ai_text, extra=None):
        ss = Session(h, A(n), cwd, start)
        ss.user(user_text)
        if ai_text is not None:
            ss.assistant(ai_text)
        if extra:
            extra(ss)
        return ss

    inc(0x20, NOTES, jst(2026, 11, 16, 7, 0), "ログ出力の書式を統一したい", "書式を統一しました。",
        lambda ss: ss.user("テストも追加して"))
    inc(0x21, DEMO, jst(2026, 11, 15, 9, 0), "検索画面のページングを実装して",
        "ページングの前半を実装しました。残りは明日対応します。")
    inc(0x22, SAMPLE, jst(2026, 11, 15, 10, 0), "リリース前の作業を整理して",
        "作業状況です。\n- [x] 変更点の洗い出し\n- [ ] リリースノート作成")
    inc(0x23, NOTES, jst(2026, 11, 15, 11, 0), "設定画面のレイアウトを変えたい",
        "二段組みに変更する案を用意しました。この方針で進めてよいですか？")
    inc(0x24, DEMO, jst(2026, 11, 14, 10, 0), "通知メールの文面を修正して",
        "文面の修正が完了しました。動作確認をお願いします。")
    inc(0x25, SAMPLE, jst(2026, 11, 14, 11, 0), "ビルド警告を消したい",
        "警告の原因だった不要な import を削除しました。うまくいきましたか？")
    inc(0x26, NOTES, jst(2026, 11, 14, 12, 0), "次にやることを提案して",
        "次の候補があります。\n1. ドキュメントを更新する\n2. 続きの調査をする\nどれから着手しますか？")
    inc(0x27, DEMO, jst(2026, 11, 13, 11, 0), "引き継ぎ内容をまとめて",
        "続きは別のセッションで扱います。このセッションの残作業はありません。")
    inc(0x28, SAMPLE, jst(2026, 11, 13, 12, 0), "ログの出力形式を整えて",
        "ログの出力形式を整えました。追加の調整が必要であればお知らせください。")

    def interrupt(ss):
        t_ = ss.tool_use("Bash", {"command": "convert-all --dry-run", "description": "Convert files"})
        ss.tool_result(t_, "[Request interrupted by user for tool use]", is_error=True)
        ss.user([{"type": "text", "text": "[Request interrupted by user for tool use]"}], history=False)
    inc(0x29, NOTES, jst(2026, 11, 12, 11, 0), "大量のファイルを一括で変換して", None, interrupt)

    s = Session(h, A(0x2a), DEMO, jst(2026, 11, 12, 12, 0))
    s.user("<command-message>demo-skill</command-message>\n<command-name>/demo-skill</command-name>",
           history="/demo-skill")
    s.user("<local-command-stdout>完了</local-command-stdout>", history=False)

    inc(0x2b, SAMPLE, jst(2026, 11, 12, 13, 0), "# Daily Report\n今日の作業をまとめる", "今日の作業をまとめました。")
    inc(0x2c, NOTES, jst(2026, 11, 11, 11, 0), "こんにちは", "こんにちは。準備はできています。")
    inc(0x2d, DEMO, jst(2026, 11, 11, 12, 0), "データ移行スクリプトの性能を測定したい",
        "測定結果は次のとおりです。\n平均 120ms、最大 340ms でした。")
    done_current = inc(0x2e, SAMPLE, jst(2026, 11, 10, 11, 0), "API のエラー処理を見直したい",
                       "例外の分類を見直しました。未対応のケースが 2 件あります。")
    done_stale = inc(0x2f, NOTES, jst(2026, 11, 10, 12, 0), "キャッシュの有効期限を調整したい",
                     "TTL を 10 分に変更しました。残りの画面は後で対応します。")

    # ── PR（test 46・47） ──
    s = Session(h, A(0x30), DEMO, jst(2026, 11, 16, 9, 30), branch="main")
    s.user("PR 判定用のセッション。参考: https://github.com/example/other-repo/pull/3")
    s.assistant("参考 PR を確認しました。関連: https://github.com/example/demo-repo/pull/7 と "
                "https://github.com/example/demo-repo/pull/8")
    s.branch = "feature/pr-demo"
    s.user("feature/pr-demo ブランチで実装して")
    t = s.tool_use("Bash", {"command": "gh pr create --fill", "description": "Create PR"})
    s.tool_result(t, "https://github.com/example/demo-repo/pull/12")
    s.pr_link("example/demo-repo", 12)
    s.assistant("PR を作成しました: https://github.com/example/demo-repo/pull/12 。"
                "以前の https://github.com/example/demo-repo/pull/9 も参考にしました。")
    s.branch = "main"
    s.user("main に戻った")
    s.assistant("main に切り替えました。")

    s = Session(h, A(0x31), SAMPLE, jst(2026, 11, 8, 10, 0), branch="feature/no-pr-yet")
    s.user("まだ PR を作っていないブランチ")
    s.assistant("ブランチ上で作業を進めました。")

    s = Session(h, A(0x32), NOTES, jst(2026, 11, 8, 11, 0), branch="main")
    s.user("main だけで作業したセッション")
    s.assistant("main 上で作業しました。")

    # history.jsonl の壊れた行・空行（読み飛ばす）
    h.history_extra = [(0, "{broken history line"), (3, "")]
    # 壊れた sessions/*.json（読み飛ばす）
    h.win_sessions.append(("40199.json", "{not valid json"))

    h.write()
    done = {
        done_current.sid: done_current.history[-1]["timestamp"],
        done_stale.sid: done_stale.history[-1]["timestamp"] - 3600 * 1000,
        "f0000000-0000-4000-8000-00000000dead": 1700000000000,
    }
    with open(os.path.join(root, ".claude-resume-done.json"), "w", encoding="utf-8") as f:
        json.dump({"done": done}, f, ensure_ascii=False, indent=2)


# ─────────────────────────────── home-b ───────────────────────────────

def build_home_b(root):
    h = Home(root)
    s = Session(h, sid("a0", 0x01), DEMO, jst(2026, 11, 14, 15, 0))
    s.user("2 台目でも同じ session_id のセッション")
    s.assistant("2 台目のマシンで作業しました。")
    s = Session(h, sid("b0", 0x01), REMOTE, jst(2026, 11, 16, 11, 0))
    s.user("リモートの設定を確認して machine-b-token")
    s.assistant("リモートの設定を確認しました。")
    h.write()


def main():
    out = sys.argv[1]
    for name in ("home-a", "home-b", "home-empty"):
        p = os.path.join(out, name)
        if os.path.exists(p):
            shutil.rmtree(p)
    build_home_a(os.path.join(out, "home-a"))
    build_home_b(os.path.join(out, "home-b"))
    os.makedirs(os.path.join(out, "home-empty"))
    open(os.path.join(out, "home-empty", ".gitkeep"), "w").close()


if __name__ == "__main__":
    main()
