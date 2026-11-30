// py_oracle.py とフィクスチャが単独で動くことの確認。JS 実装（lib/*.js）には依存しない。
// 対照テストが失敗したとき、原因が JS 版だけにあると言えるようにするための土台。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { oracle, hasPython } from "./helpers/oracle.js";
import {
  HOME_A, HOME_B, HOME_EMPTY, FAKE_BIN, SID, PROJECTS, makeBigHome, BIG_KEYWORD,
} from "./helpers/fixtures.js";

const skip = !hasPython() && "python3 が無い";
const optsA = { home: HOME_A };

async function sessionsA() {
  return oracle("recent_sessions", {}, optsA);
}

async function messagesOf(sid) {
  return (await oracle("detail", { session_id: sid }, optsA)).messages;
}

test("フィクスチャ: ホームと偽の claude がある", () => {
  assert.ok(fs.existsSync(path.join(HOME_A, ".claude", "history.jsonl")));
  assert.ok(fs.existsSync(path.join(HOME_B, ".claude", "history.jsonl")));
  assert.ok(fs.existsSync(HOME_EMPTY));
  assert.ok(!fs.existsSync(path.join(HOME_EMPTY, ".claude")));
  fs.accessSync(path.join(FAKE_BIN, "claude"), fs.constants.X_OK);
});

test("recent_sessions: home-a は一覧が返り、除外対象は含まれない", { skip }, async () => {
  const list = await sessionsA();
  assert.ok(Array.isArray(list) && list.length > 0);
  const ids = list.map((s) => s.session_id);
  assert.ok(ids.includes(SID.LIST_BASIC));
  assert.ok(ids.includes(SID.SESSIONS_ONLY));
  assert.ok(!ids.includes(SID.CLEAR_ONLY));
  assert.ok(!ids.includes(SID.NO_BODY));
  for (const k of ["session_id", "project", "project_name", "session_name", "first_ts", "last_ts", "msg_count", "preview"]) {
    assert.ok(k in list[0], k);
  }
  assert.equal(list.find((s) => s.session_id === SID.EMPTY_DISPLAY).session_name, "(名前なし)");
  assert.equal(list.find((s) => s.session_id === SID.HISTORY_AND_SESSIONS).project, PROJECTS.NOTES);
});

test("recent_sessions: home-b と home-empty", { skip }, async () => {
  const b = await oracle("recent_sessions", {}, { home: HOME_B });
  assert.deepEqual(b.map((s) => s.session_id).sort(), [SID.LIST_BASIC, SID.B_ONLY].sort());
  // .claude が無くても、Python 版の print が JSON を汚さずに空配列が返る
  assert.deepEqual(await oracle("recent_sessions", {}, { home: HOME_EMPTY }), []);
});

test("search: 本文と subagents がヒットし、tool_result だけの語はヒットしない", { skip }, async () => {
  const hits = await oracle("search", { keyword: "LOGINFORM" }, optsA);
  assert.equal(hits.length, 1);
  assert.deepEqual(Object.keys(hits[0]).sort(), ["project", "prompt", "role", "session_id", "timestamp"]);
  assert.equal(hits[0].session_id, SID.SEARCH);
  assert.equal((await oracle("search", { keyword: "subagent-answer-token" }, optsA)).length, 1);
  assert.equal((await oracle("search", { keyword: "resultonly-token" }, optsA)).length, 0);
});

test("detail: messages と items が返る", { skip }, async () => {
  const d = await oracle("detail", { session_id: SID.DETAIL }, optsA);
  assert.ok(d.messages.length > 0);
  const kinds = new Set(d.items.map((i) => i.kind));
  for (const k of ["user", "assistant", "thinking", "tool_use", "tool_result"]) assert.ok(kinds.has(k), k);
  assert.ok(d.items.some((i) => i.kind === "tool_result" && i.is_error === true));
  assert.deepEqual(await oracle("detail", { session_id: "f0000000-0000-4000-8000-000000000000" }, optsA), { messages: [], items: [] });
});

test("detect_incomplete: シグナルの有無が判定される", { skip }, async () => {
  const strong = await oracle("detect_incomplete", { messages: await messagesOf(SID.INC_NO_REPLY) }, optsA);
  assert.equal(strong.tier, "strong");
  assert.deepEqual(strong.signals, ["AI未応答で終了"]);
  const weak = await oracle("detect_incomplete", { messages: await messagesOf(SID.INC_WEAK) }, optsA);
  assert.equal(weak.tier, "weak");
  const none = await oracle("detect_incomplete", { messages: await messagesOf(SID.INC_COMPLETION) }, optsA);
  assert.equal(none.is_candidate, false);
});

test("scan_incomplete / signature / triage_prompt / parse_triage", { skip }, async () => {
  const all = await oracle("scan_incomplete", { strict: false }, optsA);
  const strict = await oracle("scan_incomplete", { strict: true }, optsA);
  assert.ok(all.length > strict.length && strict.length > 0);
  assert.ok(strict.every((c) => c.tier === "strong"));
  const ids = all.map((c) => c.session_id);
  assert.ok(!ids.includes(SID.DONE_CURRENT), "完了扱いで、その後に進行が無いものは除外");
  assert.ok(ids.includes(SID.DONE_STALE), "完了扱いの後に進行があるものは残る");

  const sig = await oracle("signature", { candidates: all }, optsA);
  assert.equal(typeof sig, "string");
  assert.ok(sig.startsWith(`${all.length}|`));

  const prompt = await oracle("triage_prompt", { candidates: strict }, optsA);
  assert.match(prompt, /Session 1 \(/);

  const items = await oracle("parse_triage", { raw: '```json\n[{"n":1,"cat":"b","note":"x"},{"n":99,"cat":"A"}]\n```', candidates: strict }, optsA);
  assert.equal(items.length, 1);
  assert.equal(items[0].category, "B");
  assert.equal(items[0].session_id, strict[0].session_id);
  assert.equal(await oracle("parse_triage", { raw: "not json", candidates: strict }, optsA), null);
});

test("is_marked_done: done ファイルを読んで判定する", { skip }, async () => {
  const list = await sessionsA();
  const ts = (sid) => list.find((s) => s.session_id === sid).last_ts;
  assert.equal(await oracle("is_marked_done", { session_id: SID.DONE_CURRENT, last_ts: ts(SID.DONE_CURRENT) }, optsA), true);
  assert.equal(await oracle("is_marked_done", { session_id: SID.DONE_STALE, last_ts: ts(SID.DONE_STALE) }, optsA), false);
  assert.equal(await oracle("is_marked_done", { session_id: SID.LIST_BASIC, last_ts: ts(SID.LIST_BASIC) }, optsA), false);
});

test("summary_prompt: 14 ターン以上は中略が入る", { skip }, async () => {
  const long = await oracle("summary_prompt", { messages: await messagesOf(SID.SUMMARY_LONG) }, optsA);
  assert.match(long, /\(中略\)/);
  const short = await oracle("summary_prompt", { messages: await messagesOf(SID.LIST_BASIC) }, optsA);
  assert.doesNotMatch(short, /\(中略\)/);
  assert.match(short, /── Turn 1 ──/);
});

test("summary_error: missing / exit / timeout の文言が返る", { skip }, async () => {
  const missing = await oracle("summary_error", { kind: "missing" }, optsA);
  assert.equal(missing.text, null);
  assert.match(missing.error, /`claude` コマンドが見つかりません/);
  const exit = await oracle("summary_error", { kind: "exit", rc: 2, stderr: "boom" }, optsA);
  assert.equal(exit.error, "Claude 実行に失敗しました (exit 2): boom");
  const timeout = await oracle("summary_error", { kind: "timeout", timeout: 60 }, optsA);
  assert.match(timeout.error, /タイムアウトしました（60秒）/);
});

test("pr_hints: ブランチと候補（上限 3 件）", { skip }, async () => {
  const h = await oracle("pr_hints", { session_id: SID.PR_BRANCH }, optsA);
  assert.equal(h.branch, "feature/pr-demo");
  assert.equal(h.cwd, PROJECTS.DEMO);
  assert.equal(h.pr_candidates.length, 3);
  assert.deepEqual(h.pr_candidates[0], ["example/demo-repo", 12, "pr-link"]);
  const none = await oracle("pr_hints", { session_id: SID.PR_NO_BRANCH }, optsA);
  assert.equal(none.branch, null);
});

const PR_LIST_ARGV = ["gh", "pr", "list", "--head", "feature/pr-demo", "--state", "all", "--limit", "5",
  "--json", "number,state,mergedAt,baseRefName,headRefName,url,title"];
const REPO_VIEW_ARGV = ["gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"];
const DEFAULT_BRANCH_ARGV = ["git", "-C", PROJECTS.DEMO, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"];
const PR_VIEW_12_ARGV = ["gh", "api", "repos/example/demo-repo/pulls/12", "--jq",
  "{state: .state, merged_at: .merged_at, base: .base.ref, head: .head.ref, title: .title, url: .html_url}"];

test("resolve_pr: ブランチからの検索（モック）", { skip }, async () => {
  const now = 1794800000;
  const [sid, item, prEntry, link] = await oracle("resolve_pr", {
    candidate: { session_id: SID.PR_BRANCH, last_ts: 1, project: PROJECTS.DEMO },
    cache: { version: 2, prs: {}, links: {} },
    refresh: false,
    cmd_table: [
      { argv: PR_LIST_ARGV, ok: true, err: "", out: JSON.stringify([{ number: 12, state: "MERGED", mergedAt: "2026-11-16T01:00:00Z",
        baseRefName: "main", headRefName: "feature/pr-demo", url: "https://github.com/example/demo-repo/pull/12", title: "Demo PR" }]) },
      { argv: REPO_VIEW_ARGV, ok: true, out: "example/demo-repo", err: "" },
      { argv: DEFAULT_BRANCH_ARGV, ok: true, out: "origin/main", err: "" },
    ],
    isdir: { [PROJECTS.DEMO]: true },
    gh_available: true,
    now,
  }, optsA);
  assert.equal(sid, SID.PR_BRANCH);
  assert.equal(item.status, "merged");
  assert.equal(item.merged_to_default, true);
  assert.equal(item.source, "branch");
  assert.equal(prEntry[0], "example/demo-repo#12");
  assert.equal(prEntry[1].checked_at_epoch, now);
  assert.equal(link.number, 12);
});

test("resolve_pr: リポジトリが無ければ PR リンクを head 一致で検証、何も無ければ error", { skip }, async () => {
  const base = {
    candidate: { session_id: SID.PR_BRANCH, last_ts: 1, project: PROJECTS.DEMO },
    refresh: false, isdir: {}, gh_available: true, now: 1794800000,
  };
  const [, item] = await oracle("resolve_pr", {
    ...base,
    cmd_table: [{ argv: PR_VIEW_12_ARGV, ok: true, err: "", out: JSON.stringify({ state: "closed", merged_at: null,
      base: "main", head: "feature/pr-demo", title: "Demo PR", url: "https://github.com/example/demo-repo/pull/12" }) }],
  }, optsA);
  assert.equal(item.status, "closed");
  assert.equal(item.source, "pr-link");

  const [, err] = await oracle("resolve_pr", { ...base, cmd_table: [] }, optsA);
  assert.equal(err.status, "error");
  assert.equal(err.error, "no mock");
});

test("未知の op は exit 2", { skip }, async () => {
  await assert.rejects(oracle("relative_time", {}, optsA), /exit 2/);
  await assert.rejects(oracle("no_such_op", {}, optsA), /exit 2/);
});

test("makeBigHome: 指定サイズ以上のホームを作り、Python 版でも読める", { skip }, async (t) => {
  const home = makeBigHome({ sessionBytes: 1.1 * 1024 * 1024, matchBytes: 64 * 1024, matchFileBytes: 16 * 1024 });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const manifest = JSON.parse(fs.readFileSync(path.join(home, "big-manifest.json"), "utf8"));
  const projDir = path.join(home, ".claude", "projects", "-home-demo-work-big-repo");
  assert.ok(fs.statSync(path.join(projDir, `${manifest.sessionId}.jsonl`)).size > 1024 * 1024);
  assert.ok(manifest.matchBytes >= 64 * 1024);
  assert.ok(manifest.matchSessionIds.length > 1);
  const hits = await oracle("search", { keyword: BIG_KEYWORD }, { home });
  assert.equal(hits.length, manifest.matchLines);
  const d = await oracle("detail", { session_id: manifest.sessionId }, { home });
  const inc = await oracle("detect_incomplete", { messages: d.messages }, { home });
  assert.equal(inc.tier, "strong");
  assert.match(inc.intent, /^大きなセッションの最初の依頼/);
});
