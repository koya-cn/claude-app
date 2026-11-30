// キーワード検索（spec 4.3 / test-plan 12〜21）のテスト。
// 契約: docs/work/herdr-app-resume-mod/design.md「lib/search.js」
// 対照テストは、Python 版の結果を先に取ってから lib を読み込む。
// こうすると Red の段階でも、オラクルとフィクスチャが動くことを同じ実行で確かめられる。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importLib } from "./helpers/lib.js";
import { makeLocalExec, recordExec } from "./helpers/local-exec.js";
import { oracle, hasPython } from "./helpers/oracle.js";
import {
  HOME_A, HOME_B, SID, PROJECTS, makeBigHome, BIG_KEYWORD,
} from "./helpers/fixtures.js";
import { countingPace } from "./helpers/pace.js";

const KiB = 1024;
const MiB = 1024 * KiB;
const NO_PYTHON = "python3 が無い";
const HIT_KEYS = ["machine", "project", "prompt", "role", "session_id", "timestamp", "tool_name"].sort();

function execFor(home, opts = {}) {
  return makeLocalExec({ machines: { "": { home, kind: "ok" } }, ...opts });
}

// 対照用: 本文の Hit だけを残し、Python 版に無い machine / tool_name を外す
function bodyOnly(hits) {
  return hits.filter((h) => h.role !== "tool").map(({ machine, tool_name, ...rest }) => rest);
}

// Python 版の並びはファイルシステムの列挙順なので、両方を同じキーで並べてから比べる
function byKey(hits) {
  const key = (h) => JSON.stringify([h.session_id, h.timestamp, h.role, h.prompt, h.project]);
  return [...hits].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

function assertHitShape(hits, machine) {
  for (const h of hits) {
    assert.deepEqual(Object.keys(h).sort(), HIT_KEYS);
    assert.equal(h.machine, machine);
    if (h.role === "tool") assert.equal(typeof h.tool_name, "string");
    else assert.equal(h.tool_name, null);
  }
}

// keyword の本文 Hit が Python 版と一致することを確かめる。
// expectHits: Python 版の件数についてのフィクスチャ前提（"some" = 1 件以上、数値 = その件数）
async function assertSameAsOracle(t, keyword, { home = HOME_A, machine = null, expectHits = "some", chunkSize } = {}) {
  if (!hasPython()) {
    t.skip(NO_PYTHON);
    return null;
  }
  const expected = await oracle("search", { keyword }, { home });
  if (expectHits === "some") assert.ok(expected.length >= 1, `フィクスチャ前提: Python 版で「${keyword}」が 1 件以上`);
  else assert.equal(expected.length, expectHits, `フィクスチャ前提: Python 版で「${keyword}」が ${expectHits} 件`);

  const { searchMachine } = await importLib("search");
  const machines = { [machine ?? ""]: { home, kind: "ok" } };
  const exec = makeLocalExec({ machines });
  const res = await searchMachine(exec, machine, keyword, chunkSize === undefined ? {} : { chunkSize });
  assert.equal(res.partial, false);
  assertHitShape(res.results, machine);
  assert.deepEqual(byKey(bodyOnly(res.results)), byKey(expected));
  return res;
}

// 生の grep の出力が maxOutput を超えること（分割しなければ exec が reject されること）の前提確認
async function assertRawGrepRejected(home, keyword, maxOutput) {
  const exec = execFor(home, { maxOutput });
  const script = "grep -r -i -F --include='*.jsonl' -e \"$1\" .claude/projects";
  await assert.rejects(exec("sh", ["-c", script, "_", keyword], { on: null }), /exceeds/);
}

function readManifest(home) {
  return JSON.parse(fs.readFileSync(path.join(home, "big-manifest.json"), "utf8"));
}

// makeBigHome の一致行は「<keyword> match <n> yyyy...」。全件が 1 回ずつ取れたかを n で確かめる
function assertAllBigMatches(results, manifest) {
  assert.equal(results.length, manifest.matchLines);
  const seen = new Set();
  for (const h of results) {
    assert.equal(h.role, "assistant");
    assert.ok(manifest.matchSessionIds.includes(h.session_id), h.session_id);
    const m = h.prompt.match(new RegExp(`^${BIG_KEYWORD} match (\\d+) `));
    assert.ok(m, h.prompt);
    seen.add(Number(m[1]));
  }
  assert.equal(seen.size, manifest.matchLines);
  for (let i = 0; i < manifest.matchLines; i++) assert.ok(seen.has(i), `match ${i} が無い`);
}

// ─── 12. 本文メッセージの一致（対照） ───

const T12_WORDS = [
  "LoginForm", "loginform", "LOGINFORM", // 英字の大文字小文字違い
  "設定ファイル", // 日本語
  "word phrase", // 空白を含む語
  "needle-line3", // 一致が 1 行目以外
  "longline-token", // 80 文字を超える行
  "nocwd-token", // cwd が無い → (Global/No Directory)
  "quotepath-token", // パスに空白と ' を含むプロジェクト
  "crossblock-left crossblock-right", // 2 つの text ブロックにまたがる語（R3-2）
  "CROSSBLOCK-LEFT CROSSBLOCK-RIGHT", // 同上・大文字
];

for (const kw of T12_WORDS) {
  test(`[T12] 本文の一致が Python 版と同じになる「${kw}」`, async (t) => {
    await assertSameAsOracle(t, kw);
  });
}

test("[T12] 2 台目のマシンでも本文の一致が Python 版と同じになり、machine にマシン名が入る", async (t) => {
  await assertSameAsOracle(t, "machine-b-token", { home: HOME_B, machine: "wsl-b", expectHits: 1 });
});

// ─── 13. subagents（対照） ───

for (const kw of ["subagent-answer-token", "subagent-task-token"]) {
  test(`[T13] subagents/ 配下の本文もヒットし、Python 版と同じになる「${kw}」`, async (t) => {
    const res = await assertSameAsOracle(t, kw, { expectHits: 1 });
    if (res) assert.equal(res.results.filter((h) => h.role !== "tool")[0].session_id, SID.SEARCH);
  });
}

// ─── 14. tool_use の引数（単体） ───

const TODO_JSON = '{"todos": [{"content": "tooljson-token を確認", "status": "pending", "activeForm": "確認中"}]}';
const T14_HITS = [
  // [検索語, ツール名, スニペット, ISO 時刻の JST 表記]
  ["toolcmd-token", "Bash", "grep -rn toolcmd-token src/", "2026-11-16 10:06"],
  ["TOOLCMD-TOKEN", "Bash", "grep -rn toolcmd-token src/", "2026-11-16 10:06"],
  ["toolpath-token", "Read", "/home/demo/work/sample-app/src/toolpath-token.ts", "2026-11-16 10:08"],
  ["prio-path-token", "Grep", "src/prio-path-token", "2026-11-16 10:10"], // path は pattern より優先
  ["toolpattern-token", "Glob", "**/toolpattern-token*.ts", "2026-11-16 10:12"],
  ["toolquery-token", "WebSearch", "toolquery-token latest", "2026-11-16 10:14"],
  ["toolurl-token", "WebFetch", "https://example.com/toolurl-token", "2026-11-16 10:16"],
  // 代表キーが無い → Python の json.dumps(ensure_ascii=False) と同じ文字列。80 文字超なので切る
  ["tooljson-token", "TodoWrite", [...TODO_JSON].slice(0, 80).join("") + "...", "2026-11-16 10:18"],
  ["prio-command-token", "mcp__demo__run", "prio-command-token", "2026-11-16 10:20"], // command は file_path より優先
  ["nonstr-url-token", "mcp__demo__fetch", "https://example.com/nonstr-url-token", "2026-11-16 10:22"],
];

for (const [kw, toolName, prompt, ts] of T14_HITS) {
  test(`[T14] tool_use の引数がヒットし、役割は tool・ツール名は ${toolName} になる「${kw}」`, async () => {
    const { searchMachine } = await importLib("search");
    const res = await searchMachine(execFor(HOME_A), null, kw, {});
    assert.equal(res.partial, false);
    assertHitShape(res.results, null);
    assert.deepEqual(res.results, [{
      machine: null,
      project: PROJECTS.SAMPLE,
      role: "tool",
      tool_name: toolName,
      prompt,
      session_id: SID.SEARCH,
      timestamp: ts,
    }]);
  });
}

// 優先順位で選ばれなかった引数・代表キー以外の引数・tool_use の id は対象外
const T14_MISSES = [
  "prio-pattern-token", // Grep の pattern（path が優先）
  "prio-file-token", // file_path（command が優先）
  "nonstr-command-token", // command が配列（文字列でないので url が使われる）
  "Search source", // Bash の description
  "toolu_demoa0000010006", // tool_use ブロックの id
];

for (const kw of T14_MISSES) {
  test(`[T14] 優先順位で選ばれない引数や tool_use の構造部分はヒットしない「${kw}」`, async () => {
    const { searchMachine } = await importLib("search");
    const res = await searchMachine(execFor(HOME_A), null, kw, {});
    assert.deepEqual(res, { results: [], partial: false });
  });
}

// ─── 15. tool_result（単体） ───

test("[T15] tool_result の中身だけにある語はヒットしない", async () => {
  const { searchMachine } = await importLib("search");
  const res = await searchMachine(execFor(HOME_A), null, "resultonly-token", {});
  assert.deepEqual(res, { results: [], partial: false });
});

// ─── 16. JSON の構造部分（単体） ───

const T16_WORDS = [
  "cwdonly", // cwd とプロジェクトのフォルダ名
  "c0ffee", // uuid / parentUuid
  "branchonly", // gitBranch
  "queueonly", // queue-operation の content
  "attachonly", // attachment
  "titleonly", // ai-title
  "isSidechain", // キー名
];

for (const kw of T16_WORDS) {
  test(`[T16] JSON の構造部分だけにある語はヒットしない「${kw}」`, async () => {
    const { searchMachine } = await importLib("search");
    const res = await searchMachine(execFor(HOME_A), null, kw, {});
    assert.deepEqual(res, { results: [], partial: false });
  });
}

// ─── 17. 特殊文字（対照＋単体） ───

const T17_HITS = [
  '"double-quoted"',
  "C:\\demo\\dir",
  "it's",
  "$(echo injected)",
  "* char",
  "*.txt",
  "`uname`",
  "[a-z]+",
  "(x|y)",
  "^start",
  "end$",
  "%s",
  "%d",
  "-line3", // 先頭が - の語（grep のオプションとして解釈されない）
  "前の行\n改行後", // 改行を含む語（スニペットは先頭行）
];

for (const kw of T17_HITS) {
  test(`[T17] 特殊文字を含む語も取りこぼさず Python 版と同じになる ${JSON.stringify(kw)}`, async (t) => {
    await assertSameAsOracle(t, kw);
  });
}

// JSON 上のエスケープや正規表現として読むと一致してしまうが、本文の文字列としては一致しない語
const T17_MISSES = [
  '\\"double-quoted\\"', // JSON 上の \"
  "C:\\\\demo", // JSON 上の \\
  "d.uble-quoted", // 正規表現なら一致
  "double|quoted", // 正規表現なら一致
  "end$\\nprintf", // JSON 上の改行エスケープ \n（本文では実際の改行）
];

for (const kw of T17_MISSES) {
  test(`[T17] エスケープや正規表現の解釈で誤ヒットしない ${JSON.stringify(kw)}`, async (t) => {
    const res = await assertSameAsOracle(t, kw, { expectHits: 0 });
    if (res) assert.deepEqual(res.results, []);
  });
}

test("[T17] 検索語がマシン側でコマンドとして解釈されない", async () => {
  const { searchMachine } = await importLib("search");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "claude-resume-search-inject-"));
  try {
    const marker = (n) => path.join(tmp, `pwned-${n}`);
    const keywords = [
      `$(touch ${marker(1)})`,
      `\`touch ${marker(2)}\``,
      `'; touch ${marker(3)}; echo '`,
      `"; touch ${marker(4)}; echo "`,
      `x\ntouch ${marker(5)}`,
      `x; touch ${marker(6)}`,
      `-e x --include=$(touch ${marker(7)})`,
    ];
    for (const kw of keywords) {
      const res = await searchMachine(execFor(HOME_A), null, kw, {});
      assert.deepEqual(res, { results: [], partial: false }, JSON.stringify(kw));
    }
    for (let n = 1; n <= keywords.length; n++) {
      assert.ok(!fs.existsSync(marker(n)), `pwned-${n} が作られた`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─── 18. 空の検索語（単体） ───

test("[T18] 空の検索語は 0 件で、exec を呼ばない", async () => {
  const { searchMachine } = await importLib("search");
  const rec = recordExec(execFor(HOME_A));
  const res = await searchMachine(rec.exec, null, "", {});
  assert.deepEqual(res, { results: [], partial: false });
  assert.equal(rec.calls.length, 0);
});

// ─── 19. 並びと役割の絞り込み（単体） ───

function hit(id, role, timestamp) {
  return {
    machine: null, project: PROJECTS.DEMO, role, tool_name: role === "tool" ? "Bash" : null,
    prompt: id, session_id: SID.LIST_BASIC, timestamp,
  };
}

test("[T19] sortHits は timestamp の降順で、同じ値なら元の順を保つ", async () => {
  const { sortHits } = await importLib("search");
  const input = [
    hit("a", "user", "2026-11-15 09:00"),
    hit("b", "assistant", "2026-11-16 10:01"),
    hit("c", "tool", ""),
    hit("d", "user", "2026-11-16 10:01"),
    hit("e", "assistant", "2026-11-16 10:02"),
    hit("f", "tool", "2026-11-15 09:00"),
  ];
  const sorted = sortHits([...input]);
  assert.deepEqual(sorted.map((h) => h.prompt), ["e", "b", "d", "a", "f", "c"]);
});

test("[T19] filterHits は役割で絞り込める", async () => {
  const { filterHits } = await importLib("search");
  const input = [hit("u", "user", "1"), hit("a", "assistant", "2"), hit("t", "tool", "3"), hit("u2", "user", "4")];
  assert.deepEqual(filterHits(input, "all").map((h) => h.prompt), ["u", "a", "t", "u2"]);
  assert.deepEqual(filterHits(input, "user").map((h) => h.prompt), ["u", "u2"]);
  assert.deepEqual(filterHits(input, "assistant").map((h) => h.prompt), ["a"]);
  assert.deepEqual(filterHits(input, "tool").map((h) => h.prompt), ["t"]);
});

test("[T19] home-a の検索結果を日時の降順に並べ、役割ごとに絞り込める", async () => {
  const { searchMachine, sortHits, filterHits } = await importLib("search");
  const res = await searchMachine(execFor(HOME_A), null, "token", {});
  const sorted = sortHits(res.results);
  assert.equal(sorted.length, res.results.length);
  for (let i = 1; i < sorted.length; i++) {
    assert.ok(sorted[i - 1].timestamp >= sorted[i].timestamp, `${sorted[i - 1].timestamp} < ${sorted[i].timestamp}`);
  }
  const counts = {};
  for (const role of ["user", "assistant", "tool"]) {
    const sub = filterHits(sorted, role);
    assert.ok(sub.length >= 1, `${role} の Hit が無い`);
    assert.ok(sub.every((h) => h.role === role), role);
    counts[role] = sub.length;
  }
  assert.equal(counts.user + counts.assistant + counts.tool, sorted.length);
  assert.deepEqual(filterHits(sorted, "all"), sorted);
});

// ─── 20. 8 MiB を超える一致データ（生成フィクスチャ） ───

test("[T20] 一致データが 8 MiB を超えても、分割して全件を取得する", async () => {
  const home = makeBigHome({ matchBytes: 9 * MiB });
  try {
    const manifest = readManifest(home);
    assert.ok(manifest.matchBytes > 8 * MiB);
    await assertRawGrepRejected(home, BIG_KEYWORD, 8 * MiB);

    const { searchMachine } = await importLib("search");
    const rec = recordExec(execFor(home));
    const res = await searchMachine(rec.exec, null, BIG_KEYWORD, {});
    assert.equal(res.partial, false);
    assertAllBigMatches(res.results, manifest);
    assert.ok(rec.calls.length >= 2, "分割して複数回 exec していない");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("[T20] 一致データが exec の上限を超え、複数ファイルにまたがっても全件を取得する（上限と分割単位を小さくして確認）", async () => {
  const home = makeBigHome({ matchBytes: 256 * KiB, matchFileBytes: 32 * KiB });
  try {
    const manifest = readManifest(home);
    assert.ok(manifest.matchSessionIds.length >= 4);
    const maxOutput = 48 * KiB;
    await assertRawGrepRejected(home, BIG_KEYWORD, maxOutput);

    const { searchMachine } = await importLib("search");
    const exec = execFor(home, { maxOutput });
    const res = await searchMachine(exec, null, BIG_KEYWORD, { chunkSize: 16 * KiB });
    assert.equal(res.partial, false);
    assertAllBigMatches(res.results, manifest);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ─── 21. 1 ファイルだけで分割単位を超える（単体） ───

test("[T21] 1 ファイルだけで一致データが分割単位を超えても、全件を取得し partial は false", async () => {
  const home = makeBigHome({ matchBytes: 256 * KiB, matchFileBytes: 1024 * MiB });
  try {
    const manifest = readManifest(home);
    assert.equal(manifest.matchSessionIds.length, 1);
    const maxOutput = 48 * KiB;
    await assertRawGrepRejected(home, BIG_KEYWORD, maxOutput);

    const { searchMachine } = await importLib("search");
    const exec = execFor(home, { maxOutput });
    const res = await searchMachine(exec, null, BIG_KEYWORD, { chunkSize: 16 * KiB });
    assert.equal(res.partial, false);
    assertAllBigMatches(res.results, manifest);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("[T21] 日本語を含む home-a の結果を小さい分割単位で取っても、分割しない場合と同じで本文は Python 版と一致する", async (t) => {
  // 2000 バイトは一致行 1 行（最大でも 1 KiB 未満）より大きく、一致データ全体より小さい。
  // 分割位置が UTF-8 の文字の途中に来ても、文字化けや取りこぼしが無いことを確かめる
  const res = await assertSameAsOracle(t, "token", { chunkSize: 2000 });
  if (!res) return;
  const { searchMachine } = await importLib("search");
  const whole = await searchMachine(execFor(HOME_A), null, "token", {});
  assert.deepEqual(byKey(res.results), byKey(whole.results));
  assert.ok(res.results.every((h) => !h.prompt.includes("\uFFFD")), "文字化けした Hit がある");
});

// ─── R3-2 空白を含む語の絞り込み（転送量） ───

// 空白で区切った断片の 1 つだけで絞り込むと、短い断片（"test" など）を含む行をすべて転送してしまう。
// Python 版で一致する行には、空白を含まない断片がすべてそのまま現れるので、全部を含む行だけを拾えば足りる
test("[R3-2] 空白を含む語は、すべての断片を含む行だけをマシンから取得する（片方だけを含む行は転送しない）", async () => {
  const { searchMachine } = await importLib("search");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "claude-resume-search-probe-"));
  try {
    const dir = path.join(home, ".claude", "projects", "-home-demo-work-probe");
    fs.mkdirSync(dir, { recursive: true });
    const sid = "e0000001-0000-4000-8000-000000000001";
    const line = (n, blocks) => JSON.stringify({
      type: "assistant", sessionId: sid, cwd: "/home/demo/work/probe",
      timestamp: `2026-11-16T01:${String(n % 60).padStart(2, "0")}:00.000Z`,
      message: { role: "assistant", content: blocks.map((text) => ({ type: "text", text })) },
    });
    const filler = "f".repeat(200);
    const lines = [];
    // 長い方の断片（commonword）だけを含む行。1 行 300 バイト前後 × 400 行 ≒ 120 KiB
    for (let i = 0; i < 400; i++) lines.push(line(i, [`commonword ${i} ${filler}`]));
    // 短い方の断片（rare）だけを含む行
    for (let i = 0; i < 400; i++) lines.push(line(i, [`rare ${i} ${filler}`]));
    // 両方を含み、2 つの text ブロックにまたがって一致する行
    lines.push(line(1, ["前半 commonword", "rare 後半"]));
    fs.writeFileSync(path.join(dir, `${sid}.jsonl`), `${lines.join("\n")}\n`);

    const rec = recordExec(execFor(home));
    const res = await searchMachine(rec.exec, null, "commonword rare", { chunkSize: 4 * KiB });
    assert.equal(res.partial, false);
    assert.equal(res.results.length, 1);
    assert.equal(res.results[0].prompt, "前半 commonword rare 後半");
    // 一致する 1 行（1 KiB 未満）だけを取得するので、4 KiB の分割単位で 1 回の exec に収まる
    assert.equal(rec.calls.length, 1, `exec の回数: ${rec.calls.length}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ─── 区切り（spec N-7） ───

test("[N-7] searchMachine: pause を渡しても結果は同じで、返した Hit の件数以上区切る", async () => {
  const { searchMachine } = await importLib("search");
  for (const kw of ["の", "LOGINFORM", "toolcmd-token"]) {
    const base = await searchMachine(execFor(HOME_A), null, kw, {});
    assert.ok(base.results.length > 0, `フィクスチャの前提: ${kw}`);
    const { pace, count } = await countingPace();
    assert.deepEqual(await searchMachine(execFor(HOME_A), null, kw, { pause: pace }), base, kw);
    assert.ok(count() >= base.results.length, `区切りの回数が少ない（${kw}）: ${count()}`);
  }
});
