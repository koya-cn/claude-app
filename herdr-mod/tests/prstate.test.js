// テスト 46〜51: PR マージ判定（spec 4.9）。契約は design.md「lib/prstate.js」。
// 対照テストは Python 版（py_oracle.py の pr_hints / resolve_pr）と比べる。
// 対照テストでは、オラクルを先に呼んでから lib を読み込む。lib が無い Red の段階でも、
// 失敗の理由が「lib が無いこと」だけで、オラクル側は動いていることを同時に確かめるため。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { oracle, hasPython } from "./helpers/oracle.js";
import { importLib } from "./helpers/lib.js";
import { HOME_A, SID, PROJECTS } from "./helpers/fixtures.js";

const skipNoPython = !hasPython() && "python3 が無い";
const optsA = { home: HOME_A };

// 現在時刻（秒）。整数にしておく（Python の isoformat がマイクロ秒を付けないように）
const NOW = 1794800000;
// 候補の last_ts。保存済みリンクの last_ts と一致するかだけが意味を持つ
const LAST_TS = 1794790000000;
const GLOBAL = "(Global/No Directory)";

// ─── フィクスチャの読み込み ───

function sessionFile(home, sid) {
  const projects = path.join(home, ".claude", "projects");
  for (const dir of fs.readdirSync(projects)) {
    const f = path.join(projects, dir, `${sid}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  throw new Error(`フィクスチャに ${sid} が無い`);
}

// JS 側の extractPrHints の入力: parseJsonl 済みの行（design.md の契約）
async function entriesOf(home, sid) {
  const { parseJsonl } = await importLib("jsonl");
  return parseJsonl(fs.readFileSync(sessionFile(home, sid), "utf8"));
}

// ─── gh / git のモック（Python 版と JS 版に同じ応答を与える） ───

const prListArgv = (branch) => ["gh", "pr", "list", "--head", branch, "--state", "all", "--limit", "5",
  "--json", "number,state,mergedAt,baseRefName,headRefName,url,title"];
const REPO_VIEW_ARGV = ["gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"];
const defaultBranchArgv = (cwd) => ["git", "-C", cwd, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"];
const prViewArgv = (repo, n) => ["gh", "api", `repos/${repo}/pulls/${n}`, "--jq",
  "{state: .state, merged_at: .merged_at, base: .base.ref, head: .head.ref, title: .title, url: .html_url}"];

const ok = (argv, out) => ({ argv, ok: true, out, err: "" });
// err は空にしない（Python 版 _run_cmd は失敗時に空でない理由を返す。空だと本物では起きない経路に入る）
const ng = (argv, err) => ({ argv, ok: false, out: "", err });

const DEMO_REPO = "example/demo-repo";
const prUrl = (n) => `https://github.com/${DEMO_REPO}/pull/${n}`;

function prViewOut({ n, state = "closed", merged_at = null, base = "main", head = "feature/pr-demo" }) {
  return JSON.stringify({ state, merged_at, base, head, title: `Demo PR ${n}`, url: prUrl(n) });
}

function prListRow({ n, state = "OPEN", mergedAt = null, base = "main", head = "feature/pr-demo" }) {
  return { number: n, state, mergedAt, baseRefName: base, headRefName: head, url: prUrl(n), title: `Demo PR ${n}` };
}

// Python 版 Path(cwd) の正規化に合わせる（末尾の / を落とす）。フィクスチャのパスはこれで足りる
function normPath(p) {
  return String(p).replace(/\/+$/, "") || "/";
}

// payload（オラクルに渡すもの）から、design.md の deps 契約どおりの JS 用 deps を作る。
// runCmd の戻り値は [ok, out, err]:
//   cmd_table の ok:true  → [true, out, null]   （Python 版 (out, None)）
//   cmd_table の ok:false → [false, "", err]    （Python 版 (None, err)）
//   一致なし               → [false, "", "no mock"]（design.md の op 表どおり）
// 照合は argv の完全一致だけ（cwd / timeout は照合に使わない。オラクルと同じ）
function makeDeps(payload, hints) {
  const calls = [];
  const table = payload.cmd_table ?? [];
  const isdir = payload.isdir ?? {};
  const deps = {
    async runCmd(argv, opts = {}) {
      calls.push({ argv: [...argv], opts: { ...opts } });
      const row = table.find((r) => JSON.stringify(r.argv) === JSON.stringify(argv));
      if (!row) return [false, "", "no mock"];
      return row.ok ? [true, row.out ?? "", null] : [false, "", row.err];
    },
    async isDir(p) {
      return Boolean(isdir[normPath(p)]);
    },
    ghAvailable: payload.gh_available ?? true,
    hints: structuredClone(hints),
    nowSec: payload.now,
  };
  return { deps, calls };
}

// checked_at の表記をそろえる。Python は datetime.isoformat()（"...+00:00"）、JS は toISOString()（"...Z"）
// になりうるので、両方とも Date.parse でエポックミリ秒に直してから比べる（同じ時刻なら同じ数になる）。
function normalizeResolved(r) {
  const c = structuredClone(r);
  if (Array.isArray(c) && Array.isArray(c[2]) && c[2][1] && typeof c[2][1].checked_at === "string") {
    const ms = Date.parse(c[2][1].checked_at);
    assert.ok(Number.isFinite(ms), `checked_at が日時として読めない: ${c[2][1].checked_at}`);
    c[2][1].checked_at = ms;
  }
  return c;
}

function basePayload(candidate, extra = {}) {
  return {
    candidate,
    cache: { version: 2, prs: {}, links: {} },
    refresh: false,
    cmd_table: [],
    isdir: {},
    gh_available: true,
    now: NOW,
    ...extra,
  };
}

const cand = (sid, project, lastTs = LAST_TS) => ({ session_id: sid, last_ts: lastTs, project });

// オラクル（resolve_pr と、JS に渡す hints 用の pr_hints）→ lib の順に呼び、結果を比べる。
// hints は oracle("pr_hints") の結果を使う（extractPrHints の誤りを resolvePrState の比較に混ぜないため）。
async function compareResolve(payload, home = HOME_A) {
  const expected = await oracle("resolve_pr", payload, { home });
  const hints = await oracle("pr_hints", { session_id: payload.candidate.session_id }, { home });
  const { resolvePrState } = await importLib("prstate");
  const { deps, calls } = makeDeps(payload, hints);
  const cache = structuredClone(payload.cache);
  const actual = await resolvePrState(structuredClone(payload.candidate), deps, cache, payload.refresh);
  assert.deepEqual(normalizeResolved(actual), normalizeResolved(expected));
  // Python 版は cache を読み取り専用に扱う（書き込みは呼び出し側でまとめて行う）
  assert.deepEqual(cache, payload.cache);
  return { actual, expected, calls };
}

// ─── 46. extract_pr_hints ───

for (const name of ["PR_BRANCH", "PR_NONE", "PR_NO_BRANCH", "NO_CWD"]) {
  test(`[T46] extractPrHints が Python 版 extract_pr_hints と一致する（${name}）`, { skip: skipNoPython }, async () => {
    const expected = await oracle("pr_hints", { session_id: SID[name] }, optsA);
    const { extractPrHints } = await importLib("prstate");
    const actual = extractPrHints(await entriesOf(HOME_A, SID[name]));
    assert.deepEqual(actual, expected);
  });
}

test("[T46] 行が 0 件（セッションファイルが無い）なら Python 版と同じ空の結果になる", { skip: skipNoPython }, async () => {
  const expected = await oracle("pr_hints", { session_id: "a0ffffff-0000-4000-8000-00000000ffff" }, optsA);
  const { extractPrHints } = await importLib("prstate");
  assert.deepEqual(extractPrHints([]), expected);
});

// フィクスチャに無い組み合わせ（pr-link だけで上限 3 件に達する、番号が文字列・数字でない、
// 既定ブランチ名と空の cwd の除外、JSON でない値の gitBranch / cwd）を一時ホームで補う。全データ架空
test("[T46] pr-link の上限 3 件・番号の型・既定ブランチ名の除外が Python 版と一致する（一時ホーム）", { skip: skipNoPython }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "claude-resume-prhints-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const sid = "a00000f1-0000-4000-8000-0000000000f1";
  const cwd = "/home/demo/work/tmp-repo";
  const projDir = path.join(home, ".claude", "projects", "-home-demo-work-tmp-repo");
  fs.mkdirSync(projDir, { recursive: true });
  const msg = (role, text, branch, c = cwd) => JSON.stringify({
    type: role, message: { role, content: [{ type: "text", text }] },
    timestamp: "2026-11-16T00:00:00.000Z", cwd: c, sessionId: sid, gitBranch: branch,
  });
  const link = (repo, num) => JSON.stringify({ type: "pr-link", sessionId: sid, prNumber: num, prRepository: repo });
  const lines = [
    msg("user", "参考: https://github.com/example/tmp-repo/pull/1 と https://github.com/example/other-tmp/pull/2", "main"),
    msg("assistant", "作業ブランチを作りました", "feature/tmp-work"),
    link("example/tmp-repo", "15"),
    link("example/tmp-repo", "abc"),
    link("", 3),
    link("example/tmp-repo", 0),
    link("example/tmp-repo", 16),
    link("example/tmp-repo", 17),
    link("example/tmp-repo", 16),
    link("example/tmp-repo", 18),
    msg("assistant", "PR: https://github.com/example/tmp-repo/pull/18", "HEAD"),
    msg("user", "戻した", "master", ""),
    msg("assistant", "了解", "", 123),
    JSON.stringify({ type: "user", message: { role: "user", content: "x" }, gitBranch: 42, cwd: null, sessionId: sid }),
  ];
  fs.writeFileSync(path.join(projDir, `${sid}.jsonl`), lines.join("\n") + "\n");

  const expected = await oracle("pr_hints", { session_id: sid }, { home });
  const { extractPrHints } = await importLib("prstate");
  const actual = extractPrHints(await entriesOf(home, sid));
  assert.deepEqual(actual, expected);
});

// ─── 47. resolve_pr_state の各経路 ───

const LINK_12 = {
  repo: DEMO_REPO, number: 12, source: "branch", branch: "feature/pr-demo", cwd: PROJECTS.DEMO, last_ts: LAST_TS,
};
const cachedPr12 = (extra) => ({
  number: 12, state: "merged", merged_at: "2026-11-15T01:00:00Z", base: "main", head: "feature/pr-demo",
  title: "Demo PR 12", url: prUrl(12), checked_at_epoch: NOW - 100_000, checked_at: "2026-11-14T10:00:00+00:00",
  ...extra,
});

test("[T47] 保存済みリンク: マージ済みのキャッシュは期限なしで使い、gh を呼ばない（Python 版と一致）", { skip: skipNoPython }, async () => {
  const payload = basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cache: { version: 2, prs: { [`${DEMO_REPO}#12`]: cachedPr12() }, links: { [SID.PR_BRANCH]: LINK_12 } },
    cmd_table: [ok(defaultBranchArgv(PROJECTS.DEMO), "origin/main")],
  });
  const { actual, calls } = await compareResolve(payload);
  assert.equal(actual[1].status, "merged");
  assert.equal(actual[2], null);
  assert.ok(calls.every((c) => c.argv[0] !== "gh"), "gh を呼んでいる");
});

test("[T47] 保存済みリンク: 期限切れのキャッシュは gh api で引き直す（Python 版と一致）", { skip: skipNoPython }, async () => {
  const payload = basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cache: {
      version: 2,
      prs: { [`${DEMO_REPO}#12`]: cachedPr12({ state: "open", merged_at: null, checked_at_epoch: NOW - 601 }) },
      links: { [SID.PR_BRANCH]: { ...LINK_12, source: "pr-link" } },
    },
    cmd_table: [
      ok(prViewArgv(DEMO_REPO, 12), prViewOut({ n: 12, state: "closed", merged_at: "2026-11-16T02:00:00Z" })),
      ok(defaultBranchArgv(PROJECTS.DEMO), "origin/main"),
    ],
  });
  const { actual } = await compareResolve(payload);
  assert.equal(actual[1].source, "pr-link");
  assert.ok(Array.isArray(actual[2]));
});

test("[T47] 保存済みリンク: last_ts が変わった・refresh のときはリンクを使わずブランチから引く（Python 版と一致）", { skip: skipNoPython }, async () => {
  const table = [
    ok(prListArgv("feature/pr-demo"), JSON.stringify([prListRow({ n: 12, state: "MERGED", mergedAt: "2026-11-16T01:00:00Z" })])),
    ok(REPO_VIEW_ARGV, DEMO_REPO),
    ok(defaultBranchArgv(PROJECTS.DEMO), "origin/main"),
  ];
  const cache = { version: 2, prs: { [`${DEMO_REPO}#12`]: cachedPr12() }, links: { [SID.PR_BRANCH]: { ...LINK_12, number: 9 } } };
  // last_ts が変わった
  await compareResolve(basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO, LAST_TS + 1), {
    cache, cmd_table: table, isdir: { [PROJECTS.DEMO]: true },
  }));
  // refresh=true（リンクもキャッシュも使わない）
  await compareResolve(basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cache, cmd_table: table, isdir: { [PROJECTS.DEMO]: true }, refresh: true,
  }));
});

test("[T47] 保存済みリンク: PR の head が作業ブランチと食い違えば通常の解決に戻る（Python 版と一致）", { skip: skipNoPython }, async () => {
  const payload = basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cache: { version: 2, prs: {}, links: { [SID.PR_BRANCH]: LINK_12 } },
    cmd_table: [
      ok(prViewArgv(DEMO_REPO, 12), prViewOut({ n: 12, head: "feature/someone-else" })),
      ok(prListArgv("feature/pr-demo"), JSON.stringify([prListRow({ n: 13 })])),
      ok(REPO_VIEW_ARGV, DEMO_REPO),
      ok(defaultBranchArgv(PROJECTS.DEMO), "origin/main"),
    ],
    isdir: { [PROJECTS.DEMO]: true },
  });
  const { actual } = await compareResolve(payload);
  assert.equal(actual[1].source, "branch");
  assert.equal(actual[1].number, 13);
});

test("[T47] ブランチからの検索: 番号が最大の PR を採用し、gh はリポジトリのフォルダで実行する（Python 版と一致）", { skip: skipNoPython }, async () => {
  const payload = basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cmd_table: [
      ok(prListArgv("feature/pr-demo"), JSON.stringify([
        prListRow({ n: 10, state: "CLOSED" }),
        prListRow({ n: 12, state: "MERGED", mergedAt: "2026-11-16T01:00:00Z" }),
        prListRow({ n: 11, state: "OPEN" }),
      ])),
      ok(REPO_VIEW_ARGV, DEMO_REPO),
      ok(defaultBranchArgv(PROJECTS.DEMO), "origin/main"),
    ],
    isdir: { [PROJECTS.DEMO]: true },
  });
  const { actual, calls } = await compareResolve(payload);
  assert.equal(actual[1].status, "merged");
  assert.equal(actual[1].merged_to_default, true);
  const list = calls.find((c) => c.argv[1] === "pr" && c.argv[2] === "list");
  assert.equal(list?.opts.cwd, PROJECTS.DEMO);
  const view = calls.find((c) => c.argv[1] === "repo" && c.argv[2] === "view");
  assert.equal(view?.opts.cwd, PROJECTS.DEMO);
});

test("[T47] ブランチからの検索: 既定ブランチ以外へのマージ・既定ブランチが引けない・リポジトリ名が引けない（Python 版と一致）", { skip: skipNoPython }, async () => {
  const merged = ok(prListArgv("feature/pr-demo"), JSON.stringify([prListRow({ n: 12, state: "MERGED", mergedAt: "2026-11-16T01:00:00Z", base: "main" })]));
  const isdir = { [PROJECTS.DEMO]: true };
  // 既定ブランチが develop（main へのマージは既定ブランチへのマージではない）
  await compareResolve(basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cmd_table: [merged, ok(REPO_VIEW_ARGV, DEMO_REPO), ok(defaultBranchArgv(PROJECTS.DEMO), "origin/develop")], isdir,
  }));
  // git が失敗したら既定ブランチは main
  await compareResolve(basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cmd_table: [merged, ok(REPO_VIEW_ARGV, DEMO_REPO), ng(defaultBranchArgv(PROJECTS.DEMO), "fatal: ref refs/remotes/origin/HEAD is not a symbolic ref")], isdir,
  }));
  // gh repo view が失敗したら repo は null、保存する PR エントリも無い
  const { actual } = await compareResolve(basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cmd_table: [merged, ng(REPO_VIEW_ARGV, "gh: not a git repository"), ok(defaultBranchArgv(PROJECTS.DEMO), "origin/main")], isdir,
  }));
  assert.equal(actual[1].repo, null);
  assert.equal(actual[2], null);
});

test("[T47] PR リンクや URL: リポジトリが手元に無ければ候補を head 一致で検証する（Python 版と一致）", { skip: skipNoPython }, async () => {
  // #12（pr-link）は head が別、#9 は取得失敗、#8（pr-url）が一致
  const { actual } = await compareResolve(basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cmd_table: [
      ok(prViewArgv(DEMO_REPO, 12), prViewOut({ n: 12, head: "feature/other" })),
      ng(prViewArgv(DEMO_REPO, 9), "HTTP 404: Not Found"),
      ok(prViewArgv(DEMO_REPO, 8), prViewOut({ n: 8, state: "open" })),
      ok(defaultBranchArgv(PROJECTS.DEMO), "origin/main"),
    ],
  }));
  assert.equal(actual[1].source, "pr-url");
  // pr-link が一致する場合
  await compareResolve(basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cmd_table: [
      ok(prViewArgv(DEMO_REPO, 12), prViewOut({ n: 12, merged_at: "2026-11-16T01:00:00Z" })),
      ok(defaultBranchArgv(PROJECTS.DEMO), "origin/main"),
    ],
  }));
  // ブランチからの検索が失敗した場合も候補へ進む
  await compareResolve(basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cmd_table: [
      ng(prListArgv("feature/pr-demo"), "gh: authentication required"),
      ok(prViewArgv(DEMO_REPO, 12), prViewOut({ n: 12, state: "open" })),
      ok(defaultBranchArgv(PROJECTS.DEMO), "origin/main"),
    ],
    isdir: { [PROJECTS.DEMO]: true },
  }));
});

test("[T47] PR なし: ブランチに対応する PR が無ければ no_pr（Python 版と一致）", { skip: skipNoPython }, async () => {
  const isdir = { [PROJECTS.SAMPLE]: true };
  const { actual } = await compareResolve(basePayload(cand(SID.PR_NONE, PROJECTS.SAMPLE), {
    cmd_table: [ok(prListArgv("feature/no-pr-yet"), "[]")], isdir,
  }));
  assert.equal(actual[1].status, "no_pr");
  // gh の出力が空でも同じ
  await compareResolve(basePayload(cand(SID.PR_NONE, PROJECTS.SAMPLE), {
    cmd_table: [ok(prListArgv("feature/no-pr-yet"), "")], isdir,
  }));
});

test("[T47] 特定できない: どの候補も head が合わない・応答がない・応答が壊れているときは error（Python 版と一致）", { skip: skipNoPython }, async () => {
  const mismatch = await compareResolve(basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cmd_table: [12, 9, 8].map((n) => ok(prViewArgv(DEMO_REPO, n), prViewOut({ n, head: "feature/other" }))),
  }));
  assert.equal(mismatch.actual[1].status, "error");
  // モックが無い（gh が何も返さない）
  await compareResolve(basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO)));
  // gh の応答が JSON として読めない
  await compareResolve(basePayload(cand(SID.PR_BRANCH, PROJECTS.DEMO), {
    cmd_table: [
      ok(prListArgv("feature/pr-demo"), "not json"),
      ...[12, 9, 8].map((n) => ok(prViewArgv(DEMO_REPO, n), "{not json")),
    ],
    isdir: { [PROJECTS.DEMO]: true },
  }));
});

test("[T47] cwd が無い: 本文の URL だけで判定し、既定ブランチは main とみなす（Python 版と一致）", { skip: skipNoPython }, async () => {
  for (const project of [GLOBAL, ""]) {
    const { actual } = await compareResolve(basePayload(cand(SID.NO_CWD, project), {
      cmd_table: [ok(prViewArgv(DEMO_REPO, 21), prViewOut({ n: 21, head: "feature/no-cwd", merged_at: "2026-11-16T01:00:00Z" }))],
    }));
    assert.equal(actual[1].merged_to_default, true);
    // 候補の取得にも失敗すれば error
    await compareResolve(basePayload(cand(SID.NO_CWD, project)));
  }
});

test("[T47] cwd が無い: 候補の project があれば、それを cwd として使う（Python 版と一致）", { skip: skipNoPython }, async () => {
  await compareResolve(basePayload(cand(SID.NO_CWD, PROJECTS.DEMO), {
    cmd_table: [ok(prListArgv("feature/no-cwd"), "[]")],
    isdir: { [PROJECTS.DEMO]: true },
  }));
});

test("[T47] 作業ブランチが無いセッションは判定対象外（no_pr）（Python 版と一致）", { skip: skipNoPython }, async () => {
  const { actual } = await compareResolve(basePayload(cand(SID.PR_NO_BRANCH, PROJECTS.NOTES), {
    isdir: { [PROJECTS.NOTES]: true },
  }));
  assert.equal(actual[1].status, "no_pr");
  assert.equal(actual[2], null);
});

// ─── 48. 分類 ───

test("[T48] classifyPr: merged / closed / open と、既定ブランチへのマージ判定", async () => {
  const { classifyPr } = await importLib("prstate");
  const cases = [
    // [pr, defaultBranch, status, merged_to_default]
    [{ state: "closed", merged_at: "2026-11-16T01:00:00Z", base: "main" }, "main", "merged", true],
    [{ state: "merged", merged_at: "2026-11-16T01:00:00Z", base: "main" }, "main", "merged", true],
    [{ state: "closed", merged_at: "2026-11-16T01:00:00Z", base: "develop" }, "main", "merged", false],
    [{ state: "closed", merged_at: "2026-11-16T01:00:00Z", base: "develop" }, "develop", "merged", true],
    [{ state: "closed", merged_at: "2026-11-16T01:00:00Z" }, "main", "merged", false],
    [{ state: "closed", merged_at: null, base: "main" }, "main", "closed", false],
    [{ state: "CLOSED", merged_at: null, base: "main" }, "main", "closed", false],
    [{ state: "open", merged_at: null, base: "main" }, "main", "open", false],
    [{ state: "OPEN", base: "main" }, "main", "open", false],
    [{ base: "main" }, "main", "open", false],
    [{ state: "closed", merged_at: "", base: "main" }, "main", "closed", false],
  ];
  for (const [pr, def, status, toDefault] of cases) {
    const r = classifyPr(pr, def);
    assert.equal(r.status, status, JSON.stringify(pr));
    assert.equal(r.merged_to_default, toDefault, JSON.stringify(pr));
  }
});

// ─── 49. 保存の有効期限 ───

test("[T49] isPrCacheFresh: マージ済みは無期限、それ以外は 600 秒（現在時刻を固定）", async () => {
  const { isPrCacheFresh } = await importLib("prstate");
  const open = (age) => ({ state: "open", merged_at: null, checked_at_epoch: NOW - age });
  assert.equal(isPrCacheFresh(open(0), NOW), true);
  assert.equal(isPrCacheFresh(open(599), NOW), true);
  assert.equal(isPrCacheFresh(open(600), NOW), false);
  assert.equal(isPrCacheFresh(open(601), NOW), false);
  assert.equal(isPrCacheFresh(open(-10), NOW), true);
  // マージ済みは何秒たっても有効。checked_at_epoch が無くてもよい
  assert.equal(isPrCacheFresh({ merged_at: "2026-01-01T00:00:00Z", checked_at_epoch: NOW - 10 * 365 * 86400 }, NOW), true);
  assert.equal(isPrCacheFresh({ merged_at: "2026-01-01T00:00:00Z" }, NOW), true);
  // checked_at_epoch が無い・数値として読めないものは無効。数字の文字列は数として扱う（Python 版 float() と同じ）
  assert.equal(isPrCacheFresh({ state: "open" }, NOW), false);
  assert.equal(isPrCacheFresh({ state: "open", checked_at_epoch: "abc" }, NOW), false);
  assert.equal(isPrCacheFresh({ state: "open", checked_at_epoch: String(NOW - 100) }, NOW), true);
  // merged_at が空文字列なら期限付き
  assert.equal(isPrCacheFresh({ merged_at: "", checked_at_epoch: NOW - 601 }, NOW), false);
  // オブジェクトでないものは無効
  for (const v of [null, undefined, "x", 1, []]) {
    assert.equal(isPrCacheFresh(v, NOW), false, JSON.stringify(v));
  }
});

// ─── 50. gh が無いマシン ───

// gh の有無と、exec から作る runCmd / isDir（design.md「追加の関数」）。
// gh が「無い」状態は、sh だけを置いた一時フォルダを PATH にして作る（WSL には本物の gh が入っているため）。
function makeShOnlyPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cr-shonly-"));
  fs.symlinkSync("/bin/sh", path.join(dir, "sh"));
  return dir;
}

async function withPath(dir, fn) {
  const saved = process.env.PATH;
  process.env.PATH = dir;
  try {
    return await fn();
  } finally {
    process.env.PATH = saved;
  }
}

test("[T50] gh が無いマシンでは ghAvailableOn が false、sh が無いマシンでも false", async () => {
  const { makeLocalExec } = await import("./helpers/local-exec.js");
  const dir = makeShOnlyPath();
  try {
    const exec = makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" }, nosh: { home: null, kind: "nosh" } } });
    const { ghAvailableOn } = await importLib("prstate");
    assert.equal(await withPath(dir, () => ghAvailableOn(exec, null)), false);
    assert.equal(await ghAvailableOn(exec, "nosh"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[T50] gh があるマシンでは ghAvailableOn が true", async () => {
  const { makeLocalExec } = await import("./helpers/local-exec.js");
  const dir = makeShOnlyPath();
  fs.writeFileSync(path.join(dir, "gh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  try {
    const exec = makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" } } });
    const { ghAvailableOn } = await importLib("prstate");
    assert.equal(await withPath(dir, () => ghAvailableOn(exec, null)), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("[T50] makePrDeps の runCmd は成功・失敗・timeout を [ok, out, err] で返し、cwd をスクリプトに埋め込まない", async () => {
  const { makeLocalExec, recordExec } = await import("./helpers/local-exec.js");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cr-prdeps-"));
  const cwd = path.join(tmp, "dir with 'quote' $(touch pwned)");
  fs.mkdirSync(cwd);
  try {
    const rec = recordExec(makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" } } }));
    const { makePrDeps } = await importLib("prstate");
    const { runCmd, isDir } = makePrDeps(rec.exec, null);

    assert.deepEqual(await runCmd(["pwd"], { cwd, timeout: 5 }), [true, cwd, null]);
    assert.deepEqual(await runCmd(["sh", "-c", "echo boom >&2; exit 3"], { cwd, timeout: 5 }), [false, "", "boom"]);
    assert.deepEqual(await runCmd(["sh", "-c", "exit 4"], { cwd, timeout: 5 }), [false, "", "exit 4"]);
    assert.deepEqual(await runCmd(["sleep", "5"], { cwd, timeout: 1 }), [false, "", "sleep がタイムアウトしました（1秒）"]);

    assert.equal(await isDir(cwd), true);
    assert.equal(await isDir(path.join(tmp, "missing")), false);

    for (const c of rec.calls.filter((c) => c.cmd === "sh" && c.args[0] === "-c")) {
      assert.ok(!c.args[1].includes(cwd), "cwd がスクリプト本体に埋め込まれている");
    }
    assert.equal(fs.existsSync(path.join(cwd, "pwned")), false);
    assert.equal(fs.existsSync("pwned"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─── 51. 一括完了の対象 ───

test("[T51] bulkDoneTargets: 既定ブランチへマージ済みの候補だけを、候補の順で返す", async () => {
  const { bulkDoneTargets } = await importLib("prstate");
  const sid = (n) => `a00000b${n}-0000-4000-8000-0000000000b${n}`;
  const c = (n, machine) => ({ machine, session_id: sid(n), project: PROJECTS.DEMO, last_ts: LAST_TS + n });
  const cands = [c(1, null), c(2, "wsl"), c(3, null), c(4, "wsl"), c(5, null), c(6, null), c(7, "wsl"), c(8, "wsl")];
  const item = (status, mergedToDefault) => ({ status, merged_to_default: mergedToDefault, number: 1, base: "main" });
  const byIndex = {
    1: item("merged", true),
    2: item("merged", false),
    3: item("closed", false),
    4: item("open", true),
    5: item("error", false),
    // 6 は判定結果なし
    7: item("no_pr", false),
    8: item("merged", true),
  };
  // items のキーが session_id か sessionKey(machine, session_id) かは design.md に書かれていないため、両方のキーで同じ値を入れる
  const items = {};
  for (const [n, v] of Object.entries(byIndex)) {
    const cc = cands[Number(n) - 1];
    items[cc.session_id] = v;
    items[`${cc.machine ?? ""}\t${cc.session_id}`] = v;
  }
  assert.deepEqual(bulkDoneTargets(cands, items), [cands[0], cands[7]]);
  assert.deepEqual(bulkDoneTargets(cands, {}), []);
  assert.deepEqual(bulkDoneTargets([], items), []);
});
