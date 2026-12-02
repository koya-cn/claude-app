// 会話詳細（spec 4.4 / test-plan 22〜24）。
// 契約: docs/work/herdr-app-resume-mod/design.md「lib/detail.js」
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importLib } from "./helpers/lib.js";
import { makeLocalExec, recordExec } from "./helpers/local-exec.js";
import { oracle, hasPython } from "./helpers/oracle.js";
import {
  HOME_A, HOME_B, HOME_EMPTY, SID, makeBigHome, PARTIAL_CHUNK_SIZE, copyHomeWithOversizedLine,
  BIG_PROJECT, BIG_SESSION_ID, BIG_FIRST_PROMPT, BIG_LAST_AI,
} from "./helpers/fixtures.js";
import { countingPace } from "./helpers/pace.js";

const KiB = 1024;
const MiB = 1024 * 1024;
const MISSING_SID = "f0000000-0000-4000-8000-000000000000";

// "" はこの PC（machine null）
const execAB = () => makeLocalExec({
  machines: {
    "": { home: HOME_A, kind: "ok" },
    "wsl-b": { home: HOME_B, kind: "ok" },
    "empty": { home: HOME_EMPTY, kind: "ok" },
  },
});

function pick(d) {
  return { messages: d.messages, items: d.items };
}

// ─── 22. items と messages が Python 版と一致する（対照） ───

test("[T22] DETAIL の messages と items が Python 版 load_session_detail と一致する", async (t) => {
  const { loadDetail } = await importLib("detail");
  if (!hasPython()) {
    t.skip("python3 が無い");
    return;
  }
  const expected = await oracle("detail", { session_id: SID.DETAIL }, { home: HOME_A });
  // フィクスチャが確かめたい種類を含んでいること（対象: text・文字列 content・thinking・tool_use・tool_result）
  const kinds = new Set(expected.items.map((i) => i.kind));
  for (const k of ["user", "assistant", "thinking", "tool_use", "tool_result"]) assert.ok(kinds.has(k), k);
  assert.ok(expected.items.some((i) => i.kind === "tool_result" && i.is_error === true), "エラーの tool_result");
  assert.ok(expected.items.some((i) => i.kind === "tool_result" && i.text.includes("[image]")), "画像を含む tool_result");
  assert.ok(expected.items.some((i) => i.kind === "tool_use" && i.text === "{}"), "空 input の tool_use");

  const actual = await loadDetail(execAB(), null, SID.DETAIL, {});
  assert.deepEqual(pick(actual), expected);
});

test("[T22] text と tool_use が 1 行に混在するセッション（MIXED_LINE）も Python 版と一致する", async (t) => {
  const { loadDetail } = await importLib("detail");
  if (!hasPython()) {
    t.skip("python3 が無い");
    return;
  }
  const expected = await oracle("detail", { session_id: SID.MIXED_LINE }, { home: HOME_A });
  const actual = await loadDetail(execAB(), null, SID.MIXED_LINE, {});
  assert.deepEqual(pick(actual), expected);
});

test("[T22] tool_use の引数の選び方（優先順位・文字列でない値）を含むセッション（SEARCH）も Python 版と一致する", async (t) => {
  const { loadDetail } = await importLib("detail");
  if (!hasPython()) {
    t.skip("python3 が無い");
    return;
  }
  const expected = await oracle("detail", { session_id: SID.SEARCH }, { home: HOME_A });
  const actual = await loadDetail(execAB(), null, SID.SEARCH, {});
  assert.deepEqual(pick(actual), expected);
});

test("[T22] マシンを指定すると、そのマシンのホームから読む（同じ session_id が 2 台にある LIST_BASIC）", async (t) => {
  const { loadDetail } = await importLib("detail");
  if (!hasPython()) {
    t.skip("python3 が無い");
    return;
  }
  const expectedB = await oracle("detail", { session_id: SID.LIST_BASIC }, { home: HOME_B });
  const expectedA = await oracle("detail", { session_id: SID.LIST_BASIC }, { home: HOME_A });
  // 2 台で本文が違うこと（違わなければ、このテストはマシンの取り違えを検出できない）
  assert.notDeepEqual(expectedA, expectedB);

  const exec = execAB();
  assert.deepEqual(pick(await loadDetail(exec, "wsl-b", SID.LIST_BASIC, {})), expectedB);
  assert.deepEqual(pick(await loadDetail(exec, null, SID.LIST_BASIC, {})), expectedA);
});

test("[T22] ファイルが無いセッションと .claude が無いホームは、messages と items が両方とも空配列", async () => {
  const { loadDetail } = await importLib("detail");
  const exec = execAB();
  assert.deepEqual(pick(await loadDetail(exec, null, MISSING_SID, {})), { messages: [], items: [] });
  assert.deepEqual(pick(await loadDetail(exec, "empty", SID.DETAIL, {})), { messages: [], items: [] });
});

// ─── 23. 1 MiB 超のセッションファイル（生成フィクスチャ） ───

test("[T23] 1 MiB を超えるセッションファイルも、分割して最後まで取得できる", async (t) => {
  const { loadDetail } = await importLib("detail");
  const home = makeBigHome({ sessionBytes: 1.2 * MiB });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));

  const file = path.join(home, ".claude", "projects", BIG_PROJECT.replace(/[^A-Za-z0-9]/g, "-"), `${BIG_SESSION_ID}.jsonl`);
  const size = fs.statSync(file).size;
  const lines = fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim() !== "");

  // 1 回の exec では取れない大きさにする（maxOutput を超えると local-exec が reject する）
  const maxOutput = 256 * KiB;
  const chunkSize = 128 * KiB;
  assert.ok(size > 1 * MiB, `生成ファイルが 1 MiB を超えている (${size})`);
  assert.ok(size > maxOutput * 2, "分割しないと取れない大きさ");

  const exec = makeLocalExec({ machines: { "": { home, kind: "ok" } }, maxOutput });
  const d = await loadDetail(exec, null, BIG_SESSION_ID, { chunkSize });

  // 生成データは 1 行に 1 つの text だけを持つので、行数と件数が一致する
  assert.equal(d.items.length, lines.length);
  assert.equal(d.messages.length, lines.length);
  assert.deepEqual(d.items[0], { kind: "user", text: BIG_FIRST_PROMPT });
  assert.deepEqual(d.items.at(-1), { kind: "assistant", text: BIG_LAST_AI });
  assert.deepEqual(d.messages[0], ["user", BIG_FIRST_PROMPT]);
  assert.deepEqual(d.messages.at(-1), ["assistant", BIG_LAST_AI]);
  // チャンクの継ぎ目で行が壊れていない（壊れた行は読み飛ばされ、件数が減るか本文が欠ける）
  for (const it of d.items.slice(1, -2)) {
    assert.match(it.text, /^filler \d{6} x{4000}$/);
  }
});

// ─── 24. Turn の区切り ───

test("[T24] withTurns は kind が user の要素ごとに、その前へ {kind:\"turn\", n} を入れる（n は 1 から）", async () => {
  const { withTurns } = await importLib("detail");
  const u1 = { kind: "user", text: "最初の依頼" };
  const a1 = { kind: "assistant", text: "了解" };
  const th = { kind: "thinking", text: "考える" };
  const tu = { kind: "tool_use", name: "Bash", text: "ls" };
  const tr = { kind: "tool_result", text: "ok", is_error: false };
  const u2 = { kind: "user", text: "次の依頼" };
  const u3 = { kind: "user", text: "続けて送った依頼" };
  const a2 = { kind: "assistant", text: "対応しました" };

  assert.deepEqual(withTurns([u1, th, a1, tu, tr, u2, u3, a2]), [
    { kind: "turn", n: 1 }, u1, th, a1, tu, tr,
    { kind: "turn", n: 2 }, u2,
    { kind: "turn", n: 3 }, u3, a2,
  ]);
  // user で始まらない場合、最初の user までは区切りを入れない
  assert.deepEqual(withTurns([a1, tr, u1, a2]), [a1, tr, { kind: "turn", n: 1 }, u1, a2]);
  // tool_result（role は user でも kind は tool_result）は区切りにならない
  assert.deepEqual(withTurns([tr, tu, tr]), [tr, tu, tr]);
  assert.deepEqual(withTurns([]), []);
});

// 区切りの性質: 区切りを除くと元の並びに戻り、各区切りの直後は user で、n は 1 から連番
function assertTurnLayout(items, out, expectedTurns) {
  const turns = out.filter((x) => x.kind === "turn");
  assert.equal(turns.length, expectedTurns);
  assert.deepEqual(turns.map((x) => x.n), Array.from({ length: expectedTurns }, (_, i) => i + 1));
  assert.deepEqual(out.filter((x) => x.kind !== "turn"), items);
  out.forEach((x, i) => {
    if (x.kind === "turn") assert.equal(out[i + 1]?.kind, "user", `区切り ${x.n} の直後は user`);
    if (x.kind === "user") assert.equal(out[i - 1]?.kind, "turn", "user の直前は区切り");
  });
}

test("[T24] DETAIL と LIST_BASIC の詳細で、user 本文ごとに Turn の区切りが入る", async () => {
  const { loadDetail, withTurns } = await importLib("detail");
  const exec = execAB();

  const detail = await loadDetail(exec, null, SID.DETAIL, {});
  assertTurnLayout(detail.items, withTurns(detail.items), 2);

  const basic = await loadDetail(exec, null, SID.LIST_BASIC, {});
  assertTurnLayout(basic.items, withTurns(basic.items), 3);
});

// ─── E-6 分割単位を超える行の読み飛ばし ───

test("[E-6] loadDetail: 分割単位を超える行を読み飛ばすと partial が true になり、残りの行は返る", async () => {
  const { loadDetail } = await importLib("detail");
  const opts = { chunkSize: PARTIAL_CHUNK_SIZE };
  const base = await loadDetail(execAB(), null, SID.LIST_BASIC, opts);
  assert.equal(base.partial, false, "長い行が無ければ partial は false");
  assert.ok(base.messages.length > 0, "フィクスチャの前提");

  const home = copyHomeWithOversizedLine("session");
  try {
    const got = await loadDetail(makeLocalExec({ machines: { "": { home, kind: "ok" } } }), null, SID.LIST_BASIC, opts);
    assert.equal(got.partial, true);
    assert.deepEqual(pick(got), pick(base));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("[E-6] loadDetail: session_id が不正なときも partial は false", async () => {
  const { loadDetail } = await importLib("detail");
  const d = await loadDetail(execAB(), null, "../x", {});
  assert.deepEqual(d, { messages: [], items: [], partial: false });
});

// ─── R9-1 PR の手がかり用に、JSONL の元の行を返す ───

// <home>/.claude/projects/*/<sid>.jsonl の最初の 1 件（Python 版 extract_pr_hints と同じ探し方）
function sessionFile(home, sid) {
  const projects = path.join(home, ".claude", "projects");
  for (const dir of fs.readdirSync(projects)) {
    const f = path.join(projects, dir, `${sid}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  throw new Error(`フィクスチャに ${sid} が無い`);
}

async function parsedFile(home, sid) {
  const { parseJsonl } = await importLib("jsonl");
  return parseJsonl(fs.readFileSync(sessionFile(home, sid), "utf8"));
}

test("[R9-1] loadSessionEntries: そのセッションの JSONL の各行を parse したものを、加工せずに返す", async () => {
  const { loadSessionEntries } = await importLib("detail");
  // DETAIL は壊れた行・空行・空白だけの行を含む（どれも entries に入らない）
  for (const sid of [SID.DETAIL, SID.PR_BRANCH, SID.LIST_BASIC]) {
    const got = await loadSessionEntries(execAB(), null, sid, {});
    assert.equal(got.partial, false);
    assert.deepEqual(got.entries, await parsedFile(HOME_A, sid), sid);
  }
});

test("[R9-1] loadSessionEntries: マシンを指定すると、そのマシンのファイルを読む（同じ session_id が 2 台にある LIST_BASIC）", async () => {
  const { loadSessionEntries } = await importLib("detail");
  const a = await loadSessionEntries(execAB(), null, SID.LIST_BASIC, {});
  const b = await loadSessionEntries(execAB(), "wsl-b", SID.LIST_BASIC, {});
  assert.deepEqual(b.entries, await parsedFile(HOME_B, SID.LIST_BASIC));
  assert.notDeepEqual(a.entries, b.entries, "フィクスチャの前提: 2 台で中身が違う");
});

for (const name of ["PR_BRANCH", "PR_NONE", "PR_NO_BRANCH", "NO_CWD"]) {
  test(`[R9-1] loadSessionEntries の結果を extractPrHints に渡すと、Python 版 extract_pr_hints と一致する（${name}）`, async (t) => {
    if (!hasPython()) {
      t.skip("python3 が無い");
      return;
    }
    const expected = await oracle("pr_hints", { session_id: SID[name] }, { home: HOME_A });
    const { loadSessionEntries } = await importLib("detail");
    const { extractPrHints } = await importLib("prstate");
    const { entries } = await loadSessionEntries(execAB(), null, SID[name], {});
    assert.deepEqual(extractPrHints(entries), expected);
  });
}

test("[R9-1] loadSessionEntries: ファイルが無い・.claude が無いときは空", async () => {
  const { loadSessionEntries } = await importLib("detail");
  assert.deepEqual(await loadSessionEntries(execAB(), null, MISSING_SID, {}), { entries: [], partial: false });
  assert.deepEqual(await loadSessionEntries(execAB(), "empty", SID.DETAIL, {}), { entries: [], partial: false });
});

test("[R9-1] loadSessionEntries: session_id が不正なら exec を呼ばずに空を返す", async () => {
  const { loadSessionEntries } = await importLib("detail");
  for (const sid of ["../x", "a b", "a;rm", "", undefined, "a".repeat(129)]) {
    const rec = recordExec(execAB());
    assert.deepEqual(await loadSessionEntries(rec.exec, null, sid, {}), { entries: [], partial: false }, String(sid));
    assert.equal(rec.calls.length, 0, String(sid));
  }
});

test("[R9-1] loadSessionEntries: 分割単位を超える行を読み飛ばすと partial が true になり、残りの行は返る", async () => {
  const { loadSessionEntries } = await importLib("detail");
  const opts = { chunkSize: PARTIAL_CHUNK_SIZE };
  const base = await loadSessionEntries(execAB(), null, SID.LIST_BASIC, opts);
  assert.equal(base.partial, false);
  const home = copyHomeWithOversizedLine("session");
  try {
    const got = await loadSessionEntries(makeLocalExec({ machines: { "": { home, kind: "ok" } } }), null, SID.LIST_BASIC, opts);
    assert.equal(got.partial, true);
    assert.deepEqual(got.entries, base.entries);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ─── 区切り（spec N-7） ───

test("[N-7] loadSessionEntries・loadDetail: pause を渡しても結果は同じで、解析した行の件数以上区切る", async () => {
  const { loadSessionEntries, loadDetail } = await importLib("detail");
  for (const sid of [SID.DETAIL, SID.MIXED_LINE, SID.SEARCH]) {
    const entries = await loadSessionEntries(execAB(), null, sid, {});
    assert.ok(entries.entries.length > 0, "フィクスチャの前提");
    const n = entries.entries.length;

    const e = await countingPace();
    assert.deepEqual(await loadSessionEntries(execAB(), null, sid, { pause: e.pace }), entries);
    assert.ok(e.count() >= n, `loadSessionEntries の区切りの回数が少ない: ${e.count()}`);

    const base = await loadDetail(execAB(), null, sid, {});
    const d = await countingPace();
    assert.deepEqual(await loadDetail(execAB(), null, sid, { pause: d.pace }), base);
    assert.ok(d.count() >= n, `loadDetail の区切りの回数が少ない: ${d.count()}`);
  }
});

test("[N-7] loadDetail: 行を読み飛ばす場合も、pause を渡した結果は同じ", async () => {
  const { loadDetail } = await importLib("detail");
  const home = copyHomeWithOversizedLine("session");
  try {
    const exec = makeLocalExec({ machines: { "": { home, kind: "ok" } } });
    const opts = { chunkSize: PARTIAL_CHUNK_SIZE };
    const base = await loadDetail(exec, null, SID.LIST_BASIC, opts);
    assert.equal(base.partial, true);
    const { pace } = await countingPace();
    assert.deepEqual(await loadDetail(exec, null, SID.LIST_BASIC, { ...opts, pause: pace }), base);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
