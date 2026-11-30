// テスト 6〜11: 直近セッション一覧（spec 4.2、差分 3）
// 契約: docs/work/herdr-app-resume-mod/design.md「lib/sessions.js」
// lib は各テストの中で importLib する（Red の理由をテストごとに見分けるため）。
// 対照テストは、オラクル（Python 版）を lib より先に呼ぶ。Red のときに失敗理由が lib の不在だけであれば、
// オラクルは成功していることになる。
// 「今日」の判定は実行環境のローカル時刻に依存するため、TZ=Asia/Tokyo で実行する（package.json の test と同じ）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importLib } from "./helpers/lib.js";
import { makeLocalExec } from "./helpers/local-exec.js";
import { oracle, hasPython } from "./helpers/oracle.js";
import { HOME_A, HOME_B, SID, NOW_MS, PARTIAL_CHUNK_SIZE, copyHomeWithOversizedLine } from "./helpers/fixtures.js";
import { countingPace } from "./helpers/pace.js";

const skipNoPython = !hasPython() && "python3 が無い";
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

const execA = () => makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" } } });

// JS 版の Session から、Python 版に無い machine を取り除く
const withoutMachine = ({ machine, ...rest }) => rest;
const withoutMsgCount = ({ msg_count, ...rest }) => rest;

// home-a のセッションファイル（projects/<dir>/<sid>.jsonl。subagents は含まない）
function sessionFile(home, sid) {
  const projects = path.join(home, ".claude", "projects");
  for (const dir of fs.readdirSync(projects)) {
    const f = path.join(projects, dir, `${sid}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  throw new Error(`fixture not found: ${sid}`);
}

// 差分 3 の「1 行にテキストとツールブロックが混在する行」を数える。
// text ブロック（tool_result の中の text も含む）と tool_use / tool_result ブロックが同じ行にあるものを混在行とする。
function countMixedLines(file) {
  let n = 0;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    const blocks = content.filter((b) => b && typeof b === "object");
    const hasTool = blocks.some((b) => b.type === "tool_use" || b.type === "tool_result");
    const hasText = blocks.some(
      (b) => b.type === "text" || (b.type === "tool_result" && Array.isArray(b.content) && b.content.some((c) => c?.type === "text")),
    );
    if (hasTool && hasText) n++;
  }
  return n;
}

// テスト用の Session（純粋関数のテストで使う。値は架空）
function fakeSession(id, lastTs, projectName = "demo-repo", machine = null) {
  return {
    machine,
    session_id: id,
    project: `/home/demo/work/${projectName}`,
    project_name: projectName,
    session_name: id,
    first_ts: lastTs,
    last_ts: lastTs,
    msg_count: 2,
    preview: id,
  };
}

// ─── テスト 6: 一覧が Python 版と一致する ───

test("[T6] home-a の一覧の件数・並び・各フィールドが Python 版 load_recent_sessions(0) と一致する（msg_count はテスト 8）", { skip: skipNoPython }, async () => {
  const expected = await oracle("recent_sessions", {}, { home: HOME_A });
  const { loadSessions } = await importLib("sessions");
  const actual = (await loadSessions(execA(), null)).sessions;
  assert.ok(actual.every((s) => s.machine === null), "machine は null（この PC）");
  assert.deepEqual(actual.map(withoutMachine).map(withoutMsgCount), expected.map(withoutMsgCount));
});

test("[T6] Session の各フィールドが契約どおりそろっていて、machine は渡したマシン名になる", async () => {
  const exec = makeLocalExec({ machines: { wsl: { home: HOME_A, kind: "ok" } } });
  const { loadSessions } = await importLib("sessions");
  const list = (await loadSessions(exec, "wsl")).sessions;
  assert.ok(list.length > 0);
  for (const s of list) {
    assert.deepEqual(
      Object.keys(s).sort(),
      ["machine", "session_id", "project", "project_name", "session_name", "first_ts", "last_ts", "msg_count", "preview"].sort(),
    );
    assert.equal(s.machine, "wsl");
  }
});

for (const [label, sid] of [
  ["history.jsonl に無いセッションは sessions/*.json から補う", SID.SESSIONS_ONLY],
  ["history と sessions/*.json の両方にあるときは history を優先する", SID.HISTORY_AND_SESSIONS],
  ["/clear だけのセッションは除く", SID.CLEAR_ONLY],
  ["本文メッセージが 0 件のセッションは除く", SID.NO_BODY],
  ["最初の行の display が空なら (名前なし) になり、project は最後の history の値", SID.EMPTY_DISPLAY],
]) {
  test(`[T6] ${label}（Python 版と同じ）`, { skip: skipNoPython }, async () => {
    const expected = (await oracle("recent_sessions", {}, { home: HOME_A })).find((s) => s.session_id === sid);
    const { loadSessions } = await importLib("sessions");
    const actual = (await loadSessions(execA(), null)).sessions.find((s) => s.session_id === sid);
    assert.deepEqual(actual && withoutMsgCount(withoutMachine(actual)), expected && withoutMsgCount(expected));
  });
}

// ─── テスト 7: preview ───

for (const [label, sid] of [
  ["絵文字・結合文字を含み、70 コードポイント目が ZWJ 絵文字の途中", SID.EMOJI_PREVIEW],
  ["70 文字超で、タブ・連続空白・改行を含む", SID.LONG_PREVIEW],
  ["最初の user 本文がメタ（<local-command-caveat>）", SID.HISTORY_AND_SESSIONS],
]) {
  test(`[T7] preview が Python 版と一致する: ${label}`, { skip: skipNoPython }, async () => {
    const expected = (await oracle("recent_sessions", {}, { home: HOME_A })).find((s) => s.session_id === sid);
    assert.ok(expected, "オラクルの一覧にある");
    const { loadSessions } = await importLib("sessions");
    const actual = (await loadSessions(execA(), null)).sessions.find((s) => s.session_id === sid);
    assert.ok(actual, "JS 版の一覧にある");
    assert.equal(actual.preview, expected.preview);
    assert.ok([...actual.preview].length <= 70, "コードポイント単位で 70 以下");
  });
}

// ─── テスト 8: メッセージ数（差分 3） ───

test("[T8] テキストだけの通常セッション（LIST_BASIC）のメッセージ数は Python 版と一致する", { skip: skipNoPython }, async () => {
  const expected = (await oracle("recent_sessions", {}, { home: HOME_A })).find((s) => s.session_id === SID.LIST_BASIC);
  assert.equal(countMixedLines(sessionFile(HOME_A, SID.LIST_BASIC)), 0, "前提: 混在行が無い");
  const { loadSessions } = await importLib("sessions");
  const actual = (await loadSessions(execA(), null)).sessions.find((s) => s.session_id === SID.LIST_BASIC);
  assert.equal(actual.msg_count, expected.msg_count);
});

test("[T8] 混在行の無いセッションは、すべてメッセージ数が Python 版と一致する", { skip: skipNoPython }, async () => {
  const expected = await oracle("recent_sessions", {}, { home: HOME_A });
  const plain = expected.filter((s) => countMixedLines(sessionFile(HOME_A, s.session_id)) === 0);
  assert.ok(plain.length > 0);
  const { loadSessions } = await importLib("sessions");
  const actual = (await loadSessions(execA(), null)).sessions;
  const countOf = new Map(actual.map((s) => [s.session_id, s.msg_count]));
  assert.deepEqual(
    plain.map((s) => [s.session_id, countOf.get(s.session_id)]),
    plain.map((s) => [s.session_id, s.msg_count]),
  );
});

test("[T8] 混在行を含むセッション（MIXED_LINE ほか）のメッセージ数の差は、混在行の数以内に収まる（差分 3）", { skip: skipNoPython }, async () => {
  const expected = await oracle("recent_sessions", {}, { home: HOME_A });
  const mixed = expected
    .map((s) => ({ s, mixedLines: countMixedLines(sessionFile(HOME_A, s.session_id)) }))
    .filter((x) => x.mixedLines > 0);
  assert.ok(mixed.some((x) => x.s.session_id === SID.MIXED_LINE), "前提: MIXED_LINE に混在行がある");
  const { loadSessions } = await importLib("sessions");
  const actual = (await loadSessions(execA(), null)).sessions;
  for (const { s, mixedLines } of mixed) {
    const a = actual.find((x) => x.session_id === s.session_id);
    assert.ok(a, `${s.session_id} が JS 版の一覧にある`);
    assert.ok(Number.isInteger(a.msg_count) && a.msg_count >= 0, `${s.session_id}: msg_count は 0 以上の整数`);
    assert.ok(
      Math.abs(a.msg_count - s.msg_count) <= mixedLines,
      `${s.session_id}: JS ${a.msg_count} / Python ${s.msg_count} / 混在行 ${mixedLines}`,
    );
  }
});

// ─── テスト 9: 複数マシンの統合 ───

test("[T9] 2 台分（HOME_A と HOME_B）をまとめた一覧は、全件を含み last_ts の降順になる", async () => {
  const exec = makeLocalExec({
    machines: {
      "": { home: HOME_A, kind: "ok" },
      wsl: { home: HOME_B, kind: "ok" },
    },
  });
  const { loadSessions, mergeSessions } = await importLib("sessions");
  const a = (await loadSessions(exec, null)).sessions;
  const b = (await loadSessions(exec, "wsl")).sessions;
  const merged = mergeSessions([a, b]);

  assert.equal(merged.length, a.length + b.length);
  for (let i = 1; i < merged.length; i++) {
    assert.ok(merged[i - 1].last_ts >= merged[i].last_ts, `${i - 1} と ${i} の並び`);
  }
  const bOnly = merged.find((s) => s.session_id === SID.B_ONLY);
  assert.equal(bOnly.machine, "wsl");
  assert.equal(merged.filter((s) => s.machine === "wsl").length, b.length);
  assert.equal(merged.filter((s) => s.machine === null).length, a.length);
});

test("[T9] mergeSessions: 同じ last_ts は元の順（リストの順、リスト内の順）を保つ", async () => {
  const { mergeSessions } = await importLib("sessions");
  const x1 = fakeSession("x1", 100, "demo-repo", null);
  const x2 = fakeSession("x2", 50, "demo-repo", null);
  const x3 = fakeSession("x3", 100, "demo-repo", null);
  const y1 = fakeSession("y1", 100, "demo-repo", "wsl");
  const y2 = fakeSession("y2", 70, "demo-repo", "wsl");
  const merged = mergeSessions([[x1, x2, x3], [y1, y2]]);
  assert.deepEqual(merged.map((s) => s.session_id), ["x1", "x3", "y1", "y2", "x2"]);
  assert.deepEqual(mergeSessions([]), []);
  assert.deepEqual(mergeSessions([[], []]), []);
});

// ─── テスト 10: 絞り込みと件数 ───

// home-a の last_ts（history の最後の時刻）から、NOW_MS = 2026-11-16 12:00 JST を基準に手で数えた期待値
const TODAY_IDS = [SID.SEARCH, SID.PR_BRANCH, SID.LIST_BASIC, SID.INC_NO_REPLY];
const WEEK_IDS = [
  SID.SEARCH, SID.PR_BRANCH, SID.LIST_BASIC, SID.INC_NO_REPLY,
  SID.SESSIONS_ONLY, SID.INC_CONFIRM, SID.INC_CHECKBOX, SID.INC_LEFTOVER,
  SID.INC_MENU, SID.INC_CLOSING_Q, SID.INC_COMPLETION, SID.HISTORY_AND_SESSIONS,
  SID.INC_COURTESY, SID.INC_DONE_OVERRIDE, SID.INC_NOISE, SID.INC_META_ONLY,
  SID.INC_INTERRUPT, SID.INC_WEAK, SID.INC_SHORT_INTENT, SID.EMPTY_DISPLAY,
  SID.MIXED_LINE, SID.DONE_STALE, SID.DONE_CURRENT, SID.STRUCT_ONLY,
];
const PROJECT_COUNTS = [
  { name: "sample-app", count: 10 },
  { name: "demo-repo", count: 11 },
  { name: "notes", count: 8 },
  { name: "notes-v2", count: 1 },
  { name: "cwdonly-proj", count: 1 },
  { name: "(不明)", count: 1 },
  { name: "it's demo", count: 1 },
];

test("[T10] filterCounts: home-a の件数（すべて・今日・今週）と、プロジェクト別の件数（初出順）", async () => {
  const { loadSessions, filterCounts } = await importLib("sessions");
  const list = (await loadSessions(execA(), null)).sessions;
  assert.deepEqual(filterCounts(list, NOW_MS), {
    all: 33,
    today: TODAY_IDS.length,
    week: WEEK_IDS.length,
    projects: PROJECT_COUNTS,
  });
});

test("[T10] filterSessions: すべて・今日・今週（7 日境界の内外: STRUCT_ONLY は内側、SPECIAL_CHARS は外側）", async () => {
  const { loadSessions, filterSessions } = await importLib("sessions");
  const list = (await loadSessions(execA(), null)).sessions;
  assert.deepEqual(filterSessions(list, { kind: "all" }, NOW_MS), list);
  assert.deepEqual(filterSessions(list, { kind: "today" }, NOW_MS).map((s) => s.session_id), TODAY_IDS);
  const week = filterSessions(list, { kind: "week" }, NOW_MS).map((s) => s.session_id);
  assert.deepEqual(week, WEEK_IDS);
  assert.ok(week.includes(SID.STRUCT_ONLY));
  assert.ok(!week.includes(SID.SPECIAL_CHARS));
});

test("[T10] filterSessions: プロジェクト別は project_name が一致するものを元の順で返す", async () => {
  const { loadSessions, filterSessions } = await importLib("sessions");
  const list = (await loadSessions(execA(), null)).sessions;
  const notes = filterSessions(list, { kind: "project", name: "notes" }, NOW_MS);
  assert.equal(notes.length, 8);
  assert.deepEqual(notes, list.filter((s) => s.project_name === "notes"));
  assert.deepEqual(filterSessions(list, { kind: "project", name: "(不明)" }, NOW_MS).map((s) => s.session_id), [SID.NO_CWD]);
  assert.deepEqual(filterSessions(list, { kind: "project", name: "no-such-project" }, NOW_MS), []);
});

test("[T10] 今日・今週の境界値: 今日 0 時（ローカル時刻）ちょうどは今日、1ms 前は外。now - 7 日ちょうどは今週、1ms 前は外", async () => {
  const { filterSessions, filterCounts } = await importLib("sessions");
  const todayStart = new Date(NOW_MS).setHours(0, 0, 0, 0);
  const weekStart = NOW_MS - 7 * DAY;
  const list = [
    fakeSession("today-start", todayStart),
    fakeSession("before-today", todayStart - 1, "sample-app"),
    fakeSession("week-start", weekStart),
    fakeSession("before-week", weekStart - 1, "notes"),
  ];
  assert.deepEqual(filterSessions(list, { kind: "today" }, NOW_MS).map((s) => s.session_id), ["today-start"]);
  assert.deepEqual(
    filterSessions(list, { kind: "week" }, NOW_MS).map((s) => s.session_id),
    ["today-start", "before-today", "week-start"],
  );
  assert.deepEqual(filterCounts(list, NOW_MS), {
    all: 4,
    today: 1,
    week: 3,
    projects: [
      { name: "demo-repo", count: 2 },
      { name: "sample-app", count: 1 },
      { name: "notes", count: 1 },
    ],
  });
  assert.deepEqual(filterCounts([], NOW_MS), { all: 0, today: 0, week: 0, projects: [] });
});

// ─── テスト 11: 相対時刻 ───

test("[T11] relativeTime: Python 版 UI の relTime と同じ表記と境界", async () => {
  const { relativeTime } = await importLib("sessions");
  const cases = [
    [0, "たった今"],
    [-5 * MIN, "たった今"], // 未来の時刻（d < 0）も Python 版 UI と同じく「たった今」
    [MIN - 1, "たった今"],
    [MIN, "1分前"],
    [59 * MIN + 59_999, "59分前"],
    [HOUR, "1時間前"],
    [DAY - 1, "23時間前"],
    [DAY, "昨日"],
    [2 * DAY - 1, "昨日"],
    [2 * DAY, "2日前"],
    [30 * DAY, "30日前"],
  ];
  for (const [ago, want] of cases) {
    assert.equal(relativeTime(NOW_MS - ago, NOW_MS), want, `${ago}ms 前`);
  }
});

// ─── E-6 分割単位を超える行の読み飛ばし ───

test("[E-6] loadSessions: 分割単位を超える行を読み飛ばすと partial が true になり、ほかのセッションは変わらない", async () => {
  const { loadSessions } = await importLib("sessions");
  const opts = { chunkSize: PARTIAL_CHUNK_SIZE };
  const base = await loadSessions(execA(), null, opts);
  assert.equal(base.partial, false, "長い行が無ければ partial は false");

  const home = copyHomeWithOversizedLine("history");
  try {
    const got = await loadSessions(makeLocalExec({ machines: { "": { home, kind: "ok" } } }), null, opts);
    assert.equal(got.partial, true);
    assert.deepEqual(got.sessions, base.sessions);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ─── 区切り（spec N-7） ───

test("[N-7] loadSessions: pause を渡しても結果は同じで、返したセッションの件数以上区切る", async () => {
  const { loadSessions } = await importLib("sessions");
  const base = await loadSessions(execA(), null);
  assert.ok(base.sessions.length > 0, "フィクスチャの前提");
  const { pace, count } = await countingPace();
  assert.deepEqual(await loadSessions(execA(), null, { pause: pace }), base);
  assert.ok(count() >= base.sessions.length, `区切りの回数が少ない: ${count()}`);
});

test("[N-7] loadSessions: 行を読み飛ばす場合も、pause を渡した結果は同じ", async () => {
  const { loadSessions } = await importLib("sessions");
  const home = copyHomeWithOversizedLine("history");
  try {
    const exec = makeLocalExec({ machines: { "": { home, kind: "ok" } } });
    const opts = { chunkSize: PARTIAL_CHUNK_SIZE };
    const base = await loadSessions(exec, null, opts);
    assert.equal(base.partial, true);
    const { pace } = await countingPace();
    assert.deepEqual(await loadSessions(exec, null, { ...opts, pause: pace }), base);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
