// PR の状態をまとめて確かめる（spec R9-1〜R9-3、R10-15）。契約は design.md「lib/prcheck.js（I7）」。
// lib は各テストの中で importLib する（Red の理由をテストごとに見分けるため）。
//
// gh と git は本物を呼ばない（ネットワークに出ない・結果が実環境に左右されない）。
// テストごとに一時フォルダへ偽の gh / git（シェルスクリプト）を作り、makeLocalExec の pathPrepend で
// 本物より先に見せる。偽物は「呼ばれた名前と引数の組」を応答表のファイルで引き、決まった出力を返す。
// セッションの JSONL も一時フォルダに架空のホームとして作る（PR 番号や作業ブランチを候補ごとに変えたいため。全データ架空）。
// セッションの cwd は存在しないフォルダにしておき、resolvePrState の「ブランチから検索」（cwd がフォルダのときだけ）
// を通らず、「保存済みリンク」と「JSONL 内の PR リンク（gh api）」の経路だけで判定が決まるようにする。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importLib } from "./helpers/lib.js";
import { makeLocalExec, recordExec } from "./helpers/local-exec.js";
import { countingPace } from "./helpers/pace.js";

// 現在時刻（秒）と候補の last_ts。prstate.test.js と同じ値（保存済みリンクの last_ts と一致するかだけが意味を持つ）
const NOW = 1794800000;
const LAST_TS = 1794790000000;
const REPO = "example/demo-repo";
const GH_MISSING = "gh が見つからないため確認できません";

// 判定結果の辞書のキー（design.md の sessionKey と同じ形）。lib の関数を使わずに書き、期待値を独立させる
const keyOf = (machine, sid) => `${machine ?? ""}\t${sid}`;
const sid = (n) => `e0000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

// ─── resolvePrState が runCmd に渡す argv（prstate.js / prstate.test.js と同じ） ───

const prViewArgv = (repo, n) => ["gh", "api", `repos/${repo}/pulls/${n}`, "--jq",
  "{state: .state, merged_at: .merged_at, base: .base.ref, head: .head.ref, title: .title, url: .html_url}"];
const defaultBranchArgv = (cwd) => ["git", "-C", cwd, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"];

const prUrl = (n) => `https://github.com/${REPO}/pull/${n}`;
function prViewOut({ n, head, state = "open", merged_at = null, base = "main" }) {
  return JSON.stringify({ state, merged_at, base, head, title: `Demo PR ${n}`, url: prUrl(n) });
}

// ─── 偽の gh / git ───

// 応答表は <table>/entry-NNN.{key,out,err,code,sleep}。key は「名前と各引数のあとに \x1f」を連ねたもの。
// 呼ばれるたびに key を calls.log に、応答の前後に start / end を events.log に追記する
// （同時に走った数を数えるため。短い追記は O_APPEND で行が混ざらない）。表に無い呼び出しは "no mock" で失敗する
const fakeScript = (table) => `#!/bin/sh
T='${table}'
name=\${0##*/}
key=$(printf '%s\\037' "$name" "$@")
printf '%s\\n' "$key" >> "$T/calls.log"
for f in "$T"/entry-*.key; do
  [ -f "$f" ] || continue
  IFS= read -r k < "$f"
  [ "$k" = "$key" ] || continue
  b=\${f%.key}
  printf 'start %s %s\\n' "$name" "$$" >> "$T/events.log"
  if [ -s "$b.sleep" ]; then sleep "$(cat "$b.sleep")"; fi
  printf 'end %s %s\\n' "$name" "$$" >> "$T/events.log"
  cat "$b.err" >&2
  cat "$b.out"
  exit "$(cat "$b.code")"
done
echo "no mock" >&2
exit 1
`;

function makeFakeTools(root) {
  const bin = path.join(root, "fake-bin");
  const table = path.join(root, "fake-table");
  fs.mkdirSync(bin);
  fs.mkdirSync(table);
  // 一時フォルダの名前に ' が入ると、スクリプトの T='...' が壊れる
  assert.ok(!table.includes("'"), `一時フォルダの名前に ' がある: ${table}`);
  for (const name of ["gh", "git"]) {
    fs.writeFileSync(path.join(bin, name), fakeScript(table), { mode: 0o755 });
  }
  let n = 0;
  const keyFor = (argv) => {
    assert.ok(argv.every((a) => !a.includes("\n") && !a.includes("\x1f")), "応答表の引数に改行や \\x1f は使えない");
    return argv.map((a) => `${a}\x1f`).join("");
  };
  const readLines = (file) => {
    const p = path.join(table, file);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8").split("\n").filter(Boolean) : [];
  };
  return {
    bin,
    // argv は ["gh", ...] のように、呼ばれる名前から書く
    on(argv, { out = "", err = "", code = 0, sleep = 0 } = {}) {
      n += 1;
      const b = path.join(table, `entry-${String(n).padStart(3, "0")}`);
      fs.writeFileSync(`${b}.key`, `${keyFor(argv)}\n`);
      fs.writeFileSync(`${b}.out`, out);
      fs.writeFileSync(`${b}.err`, err);
      fs.writeFileSync(`${b}.code`, String(code));
      fs.writeFileSync(`${b}.sleep`, sleep ? String(sleep) : "");
    },
    // 呼ばれた argv の一覧（呼ばれた順）
    calls() {
      return readLines("calls.log").map((l) => l.split("\x1f").slice(0, -1));
    },
    // 応答の途中にいた偽物の数の最大値
    maxConcurrent() {
      let cur = 0;
      let max = 0;
      for (const l of readLines("events.log")) {
        cur += l.startsWith("start ") ? 1 : -1;
        max = Math.max(max, cur);
      }
      return max;
    },
    reset() {
      for (const f of ["calls.log", "events.log"]) fs.rmSync(path.join(table, f), { force: true });
    },
  };
}

// ─── 架空のホームと候補 ───

// sessions: { sid, branch, pr }[]。どのセッションも、作業ブランチ branch と、pr-link 行（REPO の #pr）を持つ。
// cwd は存在しないフォルダ（ブランチからの検索を通らないようにするため）
function writeHome(root, name, cwd, sessions) {
  const home = path.join(root, `home-${name}`);
  const projDir = path.join(home, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  fs.mkdirSync(projDir, { recursive: true });
  for (const s of sessions) {
    const msg = (role, text, branch, ts) => JSON.stringify({
      type: role, message: { role, content: [{ type: "text", text }] },
      timestamp: ts, cwd, sessionId: s.sid, gitBranch: branch,
    });
    const lines = [
      msg("user", "デモの機能を追加して", "main", "2026-11-16T01:00:00.000Z"),
      msg("assistant", "作業ブランチで実装し、PR を作りました", s.branch, "2026-11-16T01:05:00.000Z"),
      JSON.stringify({ type: "pr-link", sessionId: s.sid, prNumber: s.pr, prRepository: REPO, timestamp: "2026-11-16T01:06:00.000Z" }),
    ];
    fs.writeFileSync(path.join(projDir, `${s.sid}.jsonl`), lines.join("\n") + "\n");
  }
  return home;
}

function setupWorld(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cr-prcheck-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // 作らないフォルダ（isDir が false になる）
  const cwd = path.join(root, "missing-repo");
  const fake = makeFakeTools(root);
  // 既定ブランチは main（merged_to_default を確かめるため）
  fake.on(defaultBranchArgv(cwd), { out: "origin/main\n" });
  return {
    root,
    cwd,
    fake,
    home: (name, sessions) => writeHome(root, name, cwd, sessions),
    cand: (machine, s) => ({ machine, session_id: s.sid, last_ts: LAST_TS, project: cwd, project_name: "missing-repo" }),
    // PR の応答（head は作業ブランチと一致させる。一致しないと採用されない）
    pr: (s, fields = {}, opts = {}) => fake.on(prViewArgv(REPO, s.pr), { out: prViewOut({ n: s.pr, head: s.branch, ...fields }), ...opts }),
  };
}

const MERGED = { state: "closed", merged_at: "2026-11-16T02:00:00Z" };
const CLOSED = { state: "closed" };
const OPEN = { state: "open" };

const ok = (name) => ({ name, status: "ok" });

// 契約の 1〜4（loadSessionEntries → extractPrHints → makePrDeps → resolvePrState）を、既存の lib で直接たどる。
// checkPrStates の期待値と、偽の gh / git が狙いどおりの経路を通すことの前提確認に使う
async function resolveByContract(exec, candidate, cache = { prs: {}, links: {} }, refresh = false) {
  const { loadSessionEntries } = await importLib("detail");
  const { extractPrHints, makePrDeps, resolvePrState } = await importLib("prstate");
  const m = candidate.machine ?? null;
  const { entries } = await loadSessionEntries(exec, m, candidate.session_id, {});
  const deps = { ...makePrDeps(exec, m), ghAvailable: true, hints: extractPrHints(entries), nowSec: NOW };
  return resolvePrState(structuredClone(candidate), deps, structuredClone(cache), refresh);
}

// 1 候補が例外になったときの item（Python 版 check_pr_states の work() と同じ形）。error は別に確かめる
const ERROR_ITEM_REST = {
  status: "error", repo: null, number: null, url: "", title: "", base: "", head: "",
  merged_to_default: false, source: "", branch: null,
};

// gh を PATH から消すため、必要なコマンドだけを置いたフォルダを作る（WSL には本物の gh が /usr/bin にある）。
// sh は exec の起動、cat / head / tail は loadSessionEntries、mktemp / wc / od / awk / rm は readChunked の区切り
// （文字の途中で切らないための処理）、cat / sleep は偽の gh が使う
function makeToolsOnlyPath(root) {
  const dir = path.join(root, "tools-only");
  fs.mkdirSync(dir);
  for (const name of ["sh", "cat", "head", "tail", "sleep", "mktemp", "wc", "od", "awk", "rm"]) {
    const found = process.env.PATH.split(":").map((d) => path.join(d, name)).find((p) => fs.existsSync(p));
    assert.ok(found, `${name} が PATH に無い`);
    fs.symlinkSync(found, path.join(dir, name));
  }
  return dir;
}

// makeLocalExec は呼ばれた時点の process.env.PATH を後ろにつなぐので、テストの間だけ差し替える（prstate.test.js の T50 と同じ）
async function withPath(dir, fn) {
  const saved = process.env.PATH;
  process.env.PATH = dir;
  try {
    return await fn();
  } finally {
    process.env.PATH = saved;
  }
}

// マシンごとに別の exec を使う（gh を置くマシンと置かないマシンを 1 回の呼び出しに混ぜるため）
function execByMachine(table) {
  return (cmd, args = [], opts = {}) => table[opts.on ?? ""](cmd, args, opts);
}

// ─── 前提確認（既存の lib だけで動く。偽の gh / git と測り方が正しいことを示す） ───

test("[R9-1] 前提: 偽の gh / git は応答表のとおりに返し、表に無い呼び出しは失敗する。呼び出しは記録される", async (t) => {
  const w = setupWorld(t);
  const s = { sid: sid(1), branch: "feature/merged", pr: 101 };
  w.pr(s, MERGED);
  w.fake.on(["gh", "api", "repos/example/demo-repo/pulls/999"], { err: "HTTP 404: Not Found", code: 1 });
  const exec = makeLocalExec({ machines: { "": { home: w.home("a", [s]), kind: "ok" } }, pathPrepend: [w.fake.bin] });
  const { makePrDeps, ghAvailableOn } = await importLib("prstate");
  const { runCmd } = makePrDeps(exec, null);

  assert.deepEqual(await runCmd(prViewArgv(REPO, 101), {}), [true, prViewOut({ n: 101, head: s.branch, ...MERGED }), null]);
  assert.deepEqual(await runCmd(defaultBranchArgv(w.cwd), { timeout: 5 }), [true, "origin/main", null]);
  assert.deepEqual(await runCmd(["gh", "api", "repos/example/demo-repo/pulls/999"], {}), [false, "", "HTTP 404: Not Found"]);
  assert.deepEqual(await runCmd(["gh", "pr", "list"], {}), [false, "", "no mock"]);
  assert.deepEqual(w.fake.calls(), [
    prViewArgv(REPO, 101), defaultBranchArgv(w.cwd), ["gh", "api", "repos/example/demo-repo/pulls/999"], ["gh", "pr", "list"],
  ]);

  // gh の有無: 偽の gh を置けば true、置かずに PATH を絞れば false（本物の gh は見えない）
  const tools = makeToolsOnlyPath(w.root);
  const noGh = makeLocalExec({ machines: { "": { home: w.root, kind: "ok" } } });
  assert.equal(await withPath(tools, () => ghAvailableOn(exec, null)), true);
  assert.equal(await withPath(tools, () => ghAvailableOn(noGh, null)), false);
});

test("[R9-1] 前提: 契約の手順を既存の lib でたどると、偽の gh の応答どおり merged / closed / open・例外・保存済みの値になる", async (t) => {
  const w = setupWorld(t);
  const merged = { sid: sid(1), branch: "feature/merged", pr: 101 };
  const closed = { sid: sid(2), branch: "feature/closed", pr: 102 };
  const open = { sid: sid(3), branch: "feature/open", pr: 103 };
  const broken = { sid: sid(4), branch: "feature/broken", pr: 901 };
  w.pr(merged, MERGED);
  w.pr(closed, CLOSED);
  w.pr(open, OPEN);
  // JSON としては読めるが PR の形でない応答。resolvePrState は例外を投げる（判定に失敗の経路）
  w.fake.on(prViewArgv(REPO, broken.pr), { out: "[1, 2]" });
  const exec = makeLocalExec({
    machines: { "": { home: w.home("a", [merged, closed, open, broken]), kind: "ok" } }, pathPrepend: [w.fake.bin],
  });

  const r1 = await resolveByContract(exec, w.cand(null, merged));
  assert.equal(r1[1].status, "merged");
  assert.equal(r1[1].merged_to_default, true);
  assert.equal(r1[1].source, "pr-link");
  assert.equal(r1[2][0], `${REPO}#101`);
  assert.equal((await resolveByContract(exec, w.cand(null, closed)))[1].status, "closed");
  assert.equal((await resolveByContract(exec, w.cand(null, open)))[1].status, "open");
  await assert.rejects(resolveByContract(exec, w.cand(null, broken)), TypeError);

  // 保存済みリンクとマージ済みの PR があれば、gh を呼ばずにその値を使う
  w.fake.reset();
  const cache = {
    prs: { [`${REPO}#101`]: { number: 101, ...MERGED, base: "main", head: merged.branch, checked_at_epoch: NOW - 100_000 } },
    links: { [merged.sid]: { repo: REPO, number: 101, source: "pr-link", branch: merged.branch, cwd: w.cwd, last_ts: LAST_TS } },
  };
  const r2 = await resolveByContract(exec, w.cand(null, merged), cache, false);
  assert.equal(r2[1].status, "merged");
  assert.equal(r2[2], null);
  assert.deepEqual(w.fake.calls().filter((a) => a[0] === "gh"), []);
});

test("[R10-15] 前提: 偽の gh に待ちを入れると、同時に走った数を数えられる", async (t) => {
  const w = setupWorld(t);
  w.fake.on(["gh", "slow"], { out: "done", sleep: 0.3 });
  const exec = makeLocalExec({ machines: { "": { home: w.root, kind: "ok" } }, pathPrepend: [w.fake.bin] });
  const { makePrDeps } = await importLib("prstate");
  const { runCmd } = makePrDeps(exec, null);

  await Promise.all([1, 2, 3].map(() => runCmd(["gh", "slow"], {})));
  assert.equal(w.fake.maxConcurrent(), 3);
  w.fake.reset();
  await runCmd(["gh", "slow"], {});
  await runCmd(["gh", "slow"], {});
  assert.equal(w.fake.maxConcurrent(), 1);
});

// ─── checkPrStates ───

test("[R9-1] PR リンクのある候補が、偽の gh の応答に応じて merged / closed / open になる。items のキーは sessionKey", async (t) => {
  const { checkPrStates } = await importLib("prcheck");
  const w = setupWorld(t);
  const merged = { sid: sid(1), branch: "feature/merged", pr: 101 };
  const closed = { sid: sid(2), branch: "feature/closed", pr: 102 };
  // 同じ session_id が 2 台にある（spec E-4）。マシンごとに別の PR に結び付くので、キーが混ざれば値が食い違う
  const sharedA = { sid: sid(3), branch: "feature/shared-a", pr: 103 };
  const sharedB = { sid: sid(3), branch: "feature/shared-b", pr: 201 };
  w.pr(merged, MERGED);
  w.pr(closed, CLOSED);
  w.pr(sharedA, OPEN);
  w.pr(sharedB, MERGED);
  const exec = makeLocalExec({
    machines: {
      "": { home: w.home("a", [merged, closed, sharedA]), kind: "ok" },
      wsl: { home: w.home("b", [sharedB]), kind: "ok" },
    },
    pathPrepend: [w.fake.bin],
  });
  const cands = [w.cand(null, merged), w.cand(null, closed), w.cand(null, sharedA), w.cand("wsl", sharedB)];

  const r = await checkPrStates(exec, [ok(null), ok("wsl")], cands, { caches: {}, nowSec: NOW });

  assert.deepEqual(r.errors, []);
  assert.deepEqual(Object.keys(r.items).sort(), [
    keyOf(null, merged.sid), keyOf(null, closed.sid), keyOf(null, sharedA.sid), keyOf("wsl", sharedB.sid),
  ].sort());
  const at = (m, s) => r.items[keyOf(m, s.sid)];
  assert.equal(at(null, merged).status, "merged");
  assert.equal(at(null, merged).merged_to_default, true);
  assert.equal(at(null, closed).status, "closed");
  assert.equal(at(null, sharedA).status, "open");
  assert.equal(at(null, sharedA).number, 103);
  assert.equal(at("wsl", sharedB).status, "merged");
  assert.equal(at("wsl", sharedB).number, 201);
  // item の中身は、契約の手順（resolvePrState）の結果そのもの
  for (const c of cands) {
    const [, item] = await resolveByContract(exec, c);
    assert.deepEqual(r.items[keyOf(c.machine, c.session_id)], item, keyOf(c.machine, c.session_id));
  }
});

test("[R9-3] 判定で得た PR とリンクが、そのマシンの updates に入る。更新の無いマシンは updates に入らない", async (t) => {
  const { checkPrStates } = await importLib("prcheck");
  const w = setupWorld(t);
  const a1 = { sid: sid(1), branch: "feature/merged", pr: 101 };
  const b1 = { sid: sid(2), branch: "feature/open", pr: 201 };
  // このマシンの候補は例外になるだけなので、更新は 1 件も無い
  const x1 = { sid: sid(3), branch: "feature/broken", pr: 901 };
  w.pr(a1, MERGED);
  w.pr(b1, OPEN);
  w.fake.on(prViewArgv(REPO, x1.pr), { out: "[1, 2]" });
  const exec = makeLocalExec({
    machines: {
      "": { home: w.home("a", [a1]), kind: "ok" },
      wsl: { home: w.home("b", [b1]), kind: "ok" },
      broken: { home: w.home("x", [x1]), kind: "ok" },
      down: { home: null, kind: "unreachable" },
    },
    pathPrepend: [w.fake.bin],
  });
  const statuses = [ok(null), ok("wsl"), ok("broken"), { name: "down", status: "unreachable" }];
  const cands = [w.cand(null, a1), w.cand("wsl", b1), w.cand("broken", x1), w.cand("down", { ...a1, sid: sid(4) })];

  const r = await checkPrStates(exec, statuses, cands, { caches: {}, nowSec: NOW });

  // この PC のキーは ""（store の prstate.json と同じ。spec R9-3）
  assert.deepEqual(Object.keys(r.updates).sort(), ["", "wsl"]);
  const [, , prA, linkA] = await resolveByContract(exec, w.cand(null, a1));
  const [, , prB, linkB] = await resolveByContract(exec, w.cand("wsl", b1));
  assert.deepEqual(r.updates[""], { prs: { [prA[0]]: prA[1] }, links: { [a1.sid]: linkA } });
  assert.deepEqual(r.updates.wsl, { prs: { [prB[0]]: prB[1] }, links: { [b1.sid]: linkB } });
  // 中身の要点（期待値を作った手順が壊れていても気づけるように、直接も確かめる）
  assert.equal(prA[0], `${REPO}#101`);
  assert.equal(r.updates[""].prs[`${REPO}#101`].checked_at_epoch, NOW);
  assert.deepEqual(r.updates[""].links[a1.sid], {
    repo: REPO, number: 101, source: "pr-link", branch: a1.branch, cwd: w.cwd, last_ts: LAST_TS,
  });
});

test("[R9-1] 1 候補だけ例外になると、その候補は status: \"error\"・「判定に失敗: 」で始まる理由になり、updates に入らない。ほかの候補は判定される", async (t) => {
  const { checkPrStates } = await importLib("prcheck");
  const w = setupWorld(t);
  const good1 = { sid: sid(1), branch: "feature/merged", pr: 101 };
  const bad = { sid: sid(2), branch: "feature/broken", pr: 901 };
  const good2 = { sid: sid(3), branch: "feature/closed", pr: 102 };
  w.pr(good1, MERGED);
  w.pr(good2, CLOSED);
  // gh の応答が想定外の形（JSON の配列）。resolvePrState が例外を投げる（前提確認のテストを参照）
  w.fake.on(prViewArgv(REPO, bad.pr), { out: "[1, 2]" });
  const exec = makeLocalExec({
    machines: { "": { home: w.home("a", [good1, bad, good2]), kind: "ok" } }, pathPrepend: [w.fake.bin],
  });
  const cands = [w.cand(null, good1), w.cand(null, bad), w.cand(null, good2)];

  const r = await checkPrStates(exec, [ok(null)], cands, { caches: {}, nowSec: NOW });

  const { error, ...rest } = r.items[keyOf(null, bad.sid)];
  assert.deepEqual(rest, ERROR_ITEM_REST);
  assert.equal(typeof error, "string");
  assert.ok(error.startsWith("判定に失敗: ") && error.length > "判定に失敗: ".length, error);
  assert.equal(r.items[keyOf(null, good1.sid)].status, "merged");
  assert.equal(r.items[keyOf(null, good2.sid)].status, "closed");
  // 例外になった候補の PR・リンクは保存しない（Python 版と同じ。spec R9-1）
  assert.deepEqual(Object.keys(r.updates[""].links).sort(), [good1.sid, good2.sid].sort());
  assert.ok(!Object.hasOwn(r.updates[""].prs, `${REPO}#901`));
  assert.deepEqual(r.errors, []);
});

test("[R9-2] gh が無いマシンの候補は判定せず、errors に「<マシン名>: gh が見つからないため確認できません」が入る（この PC は「この PC」）", async (t) => {
  const { checkPrStates } = await importLib("prcheck");
  const w = setupWorld(t);
  const s = { sid: sid(1), branch: "feature/merged", pr: 101 };
  w.pr(s, MERGED);
  const home = w.home("a", [s]);
  // gh を置くのは wsl だけ。PATH を絞って本物の gh も見えなくする
  const rec = recordExec(execByMachine({
    "": makeLocalExec({ machines: { "": { home, kind: "ok" } } }),
    nogh: makeLocalExec({ machines: { nogh: { home, kind: "ok" } } }),
    wsl: makeLocalExec({ machines: { wsl: { home, kind: "ok" } }, pathPrepend: [w.fake.bin] }),
  }));
  const statuses = [ok(null), ok("wsl"), ok("nogh")];
  const cands = [w.cand(null, s), w.cand("nogh", s), w.cand("wsl", s)];

  const r = await withPath(makeToolsOnlyPath(w.root), () => checkPrStates(rec.exec, statuses, cands, { caches: {}, nowSec: NOW }));

  // errors は statuses の順
  assert.deepEqual(r.errors, [`この PC: ${GH_MISSING}`, `nogh: ${GH_MISSING}`]);
  assert.deepEqual(Object.keys(r.items), [keyOf("wsl", s.sid)]);
  assert.equal(r.items[keyOf("wsl", s.sid)].status, "merged");
  assert.deepEqual(Object.keys(r.updates), ["wsl"]);
  // gh が無いマシンでは、gh の有無を調べる以外のこと（JSONL の読み込みなど）をしない
  for (const c of rec.calls.filter((c) => c.opts.on === null || c.opts.on === undefined || c.opts.on === "nogh")) {
    assert.ok(c.cmd === "sh" && c.args[0] === "-c" && c.args[1].includes("command -v gh"), JSON.stringify(c));
  }
});

test("[R9-2] nosh・unreachable のマシンの候補は判定せず、gh の有無も調べない。errors は machineMessage の文言", async (t) => {
  const { checkPrStates } = await importLib("prcheck");
  const w = setupWorld(t);
  const s = { sid: sid(1), branch: "feature/merged", pr: 101 };
  w.pr(s, MERGED);
  const home = w.home("a", [s]);
  const rec = recordExec(makeLocalExec({
    machines: {
      "": { home, kind: "ok" },
      "nosh-m": { home: null, kind: "nosh" },
      down: { home: null, kind: "unreachable" },
      idle: { home, kind: "ok" },
    },
    pathPrepend: [w.fake.bin],
  }));
  // idle は ok だが候補が無い（候補のあるマシンだけを調べる）
  const statuses = [ok(null), { name: "nosh-m", status: "unsupported" }, { name: "down", status: "unreachable" }, ok("idle")];
  const cands = [w.cand("down", s), w.cand("nosh-m", s), w.cand(null, s)];

  const r = await checkPrStates(rec.exec, statuses, cands, { caches: {}, nowSec: NOW });

  // errors は候補の順ではなく statuses の順
  assert.deepEqual(r.errors, ["nosh-m は対象外です（WSL のみ対応）", "down: 接続できません"]);
  assert.deepEqual(Object.keys(r.items), [keyOf(null, s.sid)]);
  assert.deepEqual(Object.keys(r.updates), [""]);
  assert.deepEqual(rec.calls.filter((c) => ["nosh-m", "down", "idle"].includes(c.opts.on)), []);

  // statuses に無いマシンは unreachable とみなす
  const rec2 = recordExec(makeLocalExec({ machines: { ghost: { home, kind: "ok" } }, pathPrepend: [w.fake.bin] }));
  const r2 = await checkPrStates(rec2.exec, [], [w.cand("ghost", s)], { caches: {}, nowSec: NOW });
  assert.deepEqual(r2, { items: {}, updates: {}, errors: ["ghost: 接続できません"] });
  assert.deepEqual(rec2.calls, []);
});

test("[R9-3] 保存済みのマージ済み PR があり refresh が false なら、gh を呼ばずにその値を使う", async (t) => {
  const { checkPrStates } = await importLib("prcheck");
  const w = setupWorld(t);
  const s = { sid: sid(1), branch: "feature/merged", pr: 101 };
  // gh に聞けば open と答える。保存済みの値（merged）が使われたことを区別するため
  w.pr(s, OPEN);
  const exec = makeLocalExec({ machines: { wsl: { home: w.home("b", [s]), kind: "ok" } }, pathPrepend: [w.fake.bin] });
  // マージ済みは期限なし（checked_at_epoch が古くても使う）
  const savedPr = {
    number: 101, ...MERGED, base: "main", head: s.branch, title: "Demo PR 101", url: prUrl(101),
    checked_at_epoch: NOW - 100_000, checked_at: "2026-11-14T10:00:00+00:00",
  };
  const caches = {
    wsl: {
      prs: { [`${REPO}#101`]: savedPr },
      links: { [s.sid]: { repo: REPO, number: 101, source: "pr-link", branch: s.branch, cwd: w.cwd, last_ts: LAST_TS } },
    },
  };

  const r = await checkPrStates(exec, [ok("wsl")], [w.cand("wsl", s)], { caches, refresh: false, nowSec: NOW });

  assert.equal(r.items[keyOf("wsl", s.sid)].status, "merged");
  assert.equal(r.items[keyOf("wsl", s.sid)].merged_to_default, true);
  assert.deepEqual(w.fake.calls().filter((a) => a[0] === "gh"), []);
  // gh から新しく得た PR は無い
  assert.deepEqual(r.updates.wsl.prs, {});

  // refresh が true なら保存済みの値を使わず、gh に聞き直す
  w.fake.reset();
  const r2 = await checkPrStates(exec, [ok("wsl")], [w.cand("wsl", s)], { caches, refresh: true, nowSec: NOW });
  assert.equal(r2.items[keyOf("wsl", s.sid)].status, "open");
  assert.deepEqual(w.fake.calls().filter((a) => a[0] === "gh"), [prViewArgv(REPO, 101)]);
  assert.equal(r2.updates.wsl.prs[`${REPO}#101`].state, "open");
});

test("[R10-15] 候補が 10 件でも、同時に走る判定は全マシンをあわせて concurrency（既定 6）件まで", async (t) => {
  const { checkPrStates } = await importLib("prcheck");
  const w = setupWorld(t);
  // 2 台に 5 件ずつ。マシンごとに 6 件まで走らせる実装だと 10 件が同時に走り、この上限を超える
  const sessA = [1, 2, 3, 4, 5].map((i) => ({ sid: sid(i), branch: `feature/a${i}`, pr: 300 + i }));
  const sessB = [6, 7, 8, 9, 10].map((i) => ({ sid: sid(i), branch: `feature/b${i}`, pr: 300 + i }));
  // 1 候補の判定のあいだ偽の gh が止まっているので、同時に走った判定の数が、同時に応答中の偽物の数として見える
  for (const s of [...sessA, ...sessB]) w.pr(s, OPEN, { sleep: 0.5 });
  const exec = makeLocalExec({
    machines: { "": { home: w.home("a", sessA), kind: "ok" }, wsl: { home: w.home("b", sessB), kind: "ok" } },
    pathPrepend: [w.fake.bin],
  });
  const cands = [...sessA.map((s) => w.cand(null, s)), ...sessB.map((s) => w.cand("wsl", s))];
  const statuses = [ok(null), ok("wsl")];

  const r = await checkPrStates(exec, statuses, cands, { caches: {}, nowSec: NOW });
  assert.equal(Object.keys(r.items).length, 10);
  assert.ok(Object.values(r.items).every((it) => it.status === "open"));
  const max = w.fake.maxConcurrent();
  assert.ok(max <= 6, `同時に ${max} 件走った`);
  // 1 件ずつ順に判定する実装ではない（Python 版も並行に判定する）
  assert.ok(max >= 2, `同時に ${max} 件しか走っていない`);

  // concurrency を指定すれば、その数まで
  w.fake.reset();
  const r2 = await checkPrStates(exec, statuses, cands, { caches: {}, nowSec: NOW, concurrency: 2 });
  assert.equal(Object.keys(r2.items).length, 10);
  assert.ok(w.fake.maxConcurrent() <= 2, `同時に ${w.fake.maxConcurrent()} 件走った`);
});

// ─── 区切り（spec N-7） ───

test("[N-7] checkPrStates: pause を渡しても items・updates・errors は同じで、区切りが呼ばれる", async (t) => {
  const { checkPrStates } = await importLib("prcheck");
  const w = setupWorld(t);
  const merged = { sid: sid(1), branch: "feature/merged", pr: 101 };
  const open = { sid: sid(2), branch: "feature/open", pr: 102 };
  const broken = { sid: sid(3), branch: "feature/broken", pr: 901 };
  w.pr(merged, MERGED);
  w.pr(open, OPEN);
  w.fake.on(prViewArgv(REPO, broken.pr), { out: "[1, 2]" });
  const exec = makeLocalExec({
    machines: { "": { home: w.home("a", [merged, open, broken]), kind: "ok" } }, pathPrepend: [w.fake.bin],
  });
  const cands = [merged, open, broken].map((s) => w.cand(null, s));
  const run = (opts) => checkPrStates(exec, [ok(null)], cands, { nowSec: NOW, ...opts });

  const base = await run({});
  assert.equal(Object.keys(base.items).length, 3, "前提: 3 候補とも判定される");
  const { pace, count } = await countingPace();
  assert.deepEqual(await run({ pause: pace }), base);
  assert.ok(count() > 0, "区切りが呼ばれない");
});
