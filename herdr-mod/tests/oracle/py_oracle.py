"""Python 版 claude-resume.py の関数を呼び、結果を JSON で返すオラクル。

契約: docs/work/herdr-app-resume-mod/design.md「helpers/oracle.js と oracle/py_oracle.py」

呼び方:
    HOME=<フィクスチャのホーム> python3 -I py_oracle.py
    stdin:  {"op": "<op>", "payload": {...}}
    stdout: JSON 1 個（json.dumps(ensure_ascii=False)。タプルはリストになる）
    未知の op・不正な入力は exit 2（理由は stderr）

CONFIG_FILE / DONE_FILE / PR_STATE_FILE は import 時に Path.home() で決まるため、
呼び出し側が HOME を設定しておけばフィクスチャのホームを向く。

op ごとの返り値（design.md の op 表どおり。補足が必要なものだけ書く）:
    detail         {"messages": [[role, text], ...], "items": [...]}（/api/session と同じ）
    is_marked_done bool
    summary_error  {"error": str | null, "text": str | null}
                   summarize_with_claude の戻り値 (text, error) をこの形に正規化したもの。
                   payload: {kind: "missing"|"exit"|"timeout"|"ok", rc?=1, stderr?="", stdout?="",
                             timeout?=60, prompt?="dummy"}
    pr_hints       {"branch", "cwd", "pr_candidates": [[repo, number, source], ...]}
    resolve_pr     [sid, item, pr_entry | null, link_entry | null]
                   pr_entry は [key, entry]。
                   payload の補足:
                   - cmd_table: [{argv, ok, out, err}] を argv の完全一致で引く。
                     ok=true なら (out, None)、ok=false なら (None, err) を返す（Python 版 _run_cmd の形）。
                     どれにも一致しなければ (None, "no mock")。cwd / timeout は照合に使わない
                   - isdir: {path: bool}。Python 版は os.path.isdir ではなく Path(cwd).is_dir() で
                     判定しているため、モジュールの Path を差し替えて引く。キーは pathlib で正規化した
                     文字列（末尾の / は落ちる）と比べる。キーに無ければ False
                   - now: time.time() の値（秒）。checked_at（datetime.now(timezone.utc).isoformat()）も
                     この時刻にそろえる。省略時は実時刻のまま
                   - gh_available: _gh_available() の戻り値
                   - cache: 省略時は {"version": 2, "prs": {}, "links": {}}
"""
import contextlib
import importlib.util
import json
import subprocess
import sys
import types
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[3] / "claude-resume" / "claude-resume.py"


class BadRequest(Exception):
    pass


def load_module():
    # 本体リポジトリに __pycache__ を作らない
    sys.dont_write_bytecode = True
    # ファイル名にハイフンを含むため import 文では読めない（tests/test_herdr_app.py と同じ読み方）
    spec = importlib.util.spec_from_file_location("claude_resume", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@contextlib.contextmanager
def patch_attr(obj, name, value):
    old = getattr(obj, name)
    setattr(obj, name, value)
    try:
        yield
    finally:
        setattr(obj, name, old)


def target_dirs():
    return [Path.home() / ".claude"]


def as_messages(raw):
    # JSON ではタプルがリストになるので、Python 版が想定する (role, text) に戻す
    return [(m[0], m[1]) for m in (raw or [])]


def op_recent_sessions(mod, p):
    return mod.sessions_to_json_compatible(mod.load_recent_sessions(0))


def op_search(mod, p):
    return mod.fuzzy_search_prompts(p["keyword"], target_dirs(), return_data=True)


def op_detail(mod, p):
    sid = p["session_id"]
    messages = mod.load_session_messages(sid, target_dirs())
    items = mod.load_session_detail(sid, target_dirs())
    return {"messages": [[r, t] for r, t in messages], "items": items}


def op_detect_incomplete(mod, p):
    return mod.detect_incomplete(as_messages(p.get("messages")))


def op_scan_incomplete(mod, p):
    return mod.scan_incomplete_sessions(None, bool(p.get("strict")))


def op_signature(mod, p):
    return mod.incomplete_signature(p["candidates"])


def op_is_marked_done(mod, p):
    return mod._is_marked_done(mod.load_done_map(), p["session_id"], p["last_ts"])


def op_summary_prompt(mod, p):
    return mod.build_single_session_summary_prompt(as_messages(p.get("messages")))


def op_summary_error(mod, p):
    kind = p.get("kind")
    if kind not in ("missing", "exit", "timeout", "ok"):
        raise BadRequest(f"unknown summary_error kind: {kind!r}")
    timeout = p.get("timeout", 60)

    def fake_which(name, *args, **kwargs):
        return None if kind == "missing" else "/fake/bin/" + name

    def fake_run(argv, *args, **kwargs):
        if kind == "timeout":
            raise subprocess.TimeoutExpired(argv, kwargs.get("timeout"))
        rc = 0 if kind == "ok" else p.get("rc", 1)
        return subprocess.CompletedProcess(argv, rc, stdout=p.get("stdout", ""), stderr=p.get("stderr", ""))

    with patch_attr(mod.shutil, "which", fake_which), patch_attr(mod.subprocess, "run", fake_run):
        text, err = mod.summarize_with_claude(p.get("prompt", "dummy"), timeout=timeout)
    return {"error": err, "text": text}


def op_triage_prompt(mod, p):
    return mod.build_incomplete_triage_prompt(p["candidates"])


def op_parse_triage(mod, p):
    return mod.parse_triage_items(p.get("raw"), p.get("candidates") or [])


def op_pr_hints(mod, p):
    return mod.extract_pr_hints(p["session_id"], target_dirs())


def op_resolve_pr(mod, p):
    table = p.get("cmd_table") or []
    isdir = p.get("isdir") or {}
    cache = p.get("cache") or {}
    cache.setdefault("version", mod.PR_STATE_VERSION)
    cache.setdefault("prs", {})
    cache.setdefault("links", {})

    def fake_run_cmd(argv, cwd=None, timeout=None):
        for row in table:
            if list(row.get("argv") or []) == list(argv):
                if row.get("ok"):
                    return row.get("out", ""), None
                return None, row.get("err", "")
        return None, "no mock"

    class FakePath(type(Path())):
        def is_dir(self):
            return bool(isdir.get(str(self), False))

    # extract_pr_hints が使う target_dirs は差し替え前の Path で作るので、フィクスチャは実際に読める
    dirs = target_dirs()
    mod._default_branch_cache.clear()
    with contextlib.ExitStack() as stack:
        stack.enter_context(patch_attr(mod, "_run_cmd", fake_run_cmd))
        stack.enter_context(patch_attr(mod, "Path", FakePath))
        stack.enter_context(patch_attr(mod, "_gh_available", lambda: bool(p.get("gh_available", True))))
        now = p.get("now")
        if now is not None:
            real_dt = mod.datetime

            class FakeDatetime(real_dt):
                @classmethod
                def now(cls, tz=None):
                    return real_dt.fromtimestamp(now, tz)

            stack.enter_context(patch_attr(mod, "time", types.SimpleNamespace(time=lambda: now)))
            stack.enter_context(patch_attr(mod, "datetime", FakeDatetime))
        result = mod.resolve_pr_state(p["candidate"], dirs, cache, bool(p.get("refresh")))
    return list(result)


OPS = {
    "recent_sessions": op_recent_sessions,
    "search": op_search,
    "detail": op_detail,
    "detect_incomplete": op_detect_incomplete,
    "scan_incomplete": op_scan_incomplete,
    "signature": op_signature,
    "is_marked_done": op_is_marked_done,
    "summary_prompt": op_summary_prompt,
    "summary_error": op_summary_error,
    "triage_prompt": op_triage_prompt,
    "parse_triage": op_parse_triage,
    "pr_hints": op_pr_hints,
    "resolve_pr": op_resolve_pr,
}


def main():
    try:
        req = json.loads(sys.stdin.read())
        op = req["op"]
        payload = req.get("payload") or {}
    except (ValueError, KeyError, TypeError) as e:
        print(f"py_oracle: bad request: {e}", file=sys.stderr)
        return 2
    fn = OPS.get(op)
    if fn is None:
        print(f"py_oracle: unknown op: {op!r}", file=sys.stderr)
        return 2
    mod = load_module()
    try:
        # Python 版は空のときや失敗時に stdout へメッセージを print する。結果の JSON を汚さないよう stderr へ逃がす
        with contextlib.redirect_stdout(sys.stderr):
            result = fn(mod, payload)
    except (BadRequest, KeyError) as e:
        print(f"py_oracle: bad payload for {op}: {e}", file=sys.stderr)
        return 2
    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
