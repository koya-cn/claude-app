// 全マシンの取りまとめ（I7）。契約: docs/work/herdr-app-resume-mod/design.md「lib/aggregate.js（I7）」
// 期待値は、既存の lib（loadSessions / searchMachine / scanIncomplete など）を同じテストの中で
// マシンごとに呼んで作る。aggregate の責務（連結の順・並べ替え・errors の文言・partial・showMachine）だけを確かめるため。
// lib は各テストの中で importLib する（Red の理由をテストごとに見分けるため）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importLib } from "./helpers/lib.js";
import { makeLocalExec, recordExec } from "./helpers/local-exec.js";
import { HOME_A, HOME_B, SID, PARTIAL_CHUNK_SIZE, copyHomeWithOversizedLine } from "./helpers/fixtures.js";
import { countingPace } from "./helpers/pace.js";

// herdr の machines() と同じ形（herdr.d.ts: { name: string | null; layout }[]）
const machineList = (...names) => names.map((name) => ({ name, layout: "ready" }));

// この PC = home-a、wsl = home-b の 2 台
function twoMachineExec(homeA = HOME_A, homeB = HOME_B) {
  return makeLocalExec({
    machines: {
      "": { home: homeA, kind: "ok" },
      wsl: { home: homeB, kind: "ok" },
    },
  });
}

const TWO_OK = [{ name: null, status: "ok" }, { name: "wsl", status: "ok" }];

// 指定マシンの exec 呼び出しだけを、herdr と同じ文言の timeout で失敗させる exec（machines.test.js と同じ作り）。
// local-exec に短い timeout と、終わらないコマンドを渡して、本物の timeout を起こす。
function withTimeoutOn(baseExec, slowMachine, timeoutMs = 1000) {
  return (cmd, args = [], opts = {}) => {
    if ((opts.on ?? null) !== slowMachine) return baseExec(cmd, args, opts);
    return baseExec("sh", ["-c", "exec sleep 5"], { ...opts, timeout: timeoutMs });
  };
}

// ok・nosh・unreachable・timeout するマシンを混ぜた環境。
// statuses は timeout を起こさない exec で probeMachines して作る（slow は「調べた時点では ok」だったマシン）
async function mixedSetup() {
  const base = makeLocalExec({
    machines: {
      "": { home: null, kind: "nosh" },
      wsl: { home: HOME_A, kind: "ok" },
      remote: { home: null, kind: "unreachable" },
      slow: { home: HOME_B, kind: "ok" },
    },
  });
  const { probeMachines } = await importLib("machines");
  const statuses = await probeMachines(base, machineList(null, "wsl", "remote", "slow"));
  assert.deepEqual(statuses, [
    { name: null, status: "unsupported" },
    { name: "wsl", status: "ok" },
    { name: "remote", status: "unreachable" },
    { name: "slow", status: "ok" },
  ], "前提: probeMachines の結果");
  return { base, exec: withTimeoutOn(base, "slow"), statuses };
}

// statuses の順の machineMessage の文言。timeout の文言は local-exec が herdr に合わせて作るもの（cmd は withTimeoutOn が sh にする）
const MIXED_ERRORS = [
  "この PC（Windows）は対象外です（WSL のみ対応）",
  "remote: 接続できません",
  "slow: `herdr.exec`: sh took longer than 1 s on slow and was stopped",
];

// 完了ファイルを書くテスト用に、フィクスチャのホームを一時フォルダへ複製する（フィクスチャ自体は書き換えない）。後始末は呼び出し側
function copyHome(src) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "claude-resume-aggregate-"));
  fs.cpSync(src, home, { recursive: true });
  return home;
}

const rm = (home) => fs.rmSync(home, { recursive: true, force: true });

// マシンごとに scanAll と同じ手順（loadDoneMap → scanIncomplete strict:false）で候補を取る
async function scanOne(exec, machine, opts = {}) {
  const { scanIncomplete, loadDoneMap } = await importLib("incomplete");
  return scanIncomplete(exec, machine, { ...opts, strict: false, doneMap: await loadDoneMap(exec, machine) });
}

const keyOf = (x) => `${x.machine ?? ""}\t${x.session_id}`;

// ─── R2-2 一覧 ───

test("[R2-2] listAll: 2 台の結果が、各マシンの loadSessions を statuses の順に mergeSessions したものと同じ。showMachine は true", async () => {
  const exec = twoMachineExec();
  const { listAll } = await importLib("aggregate");
  const { loadSessions, mergeSessions } = await importLib("sessions");

  const got = await listAll(exec, TWO_OK, {});
  const expected = mergeSessions([(await loadSessions(exec, null)).sessions, (await loadSessions(exec, "wsl")).sessions]);

  assert.ok(expected.some((s) => s.machine === null) && expected.some((s) => s.machine === "wsl"), "前提: 両方のマシンにセッションがある");
  assert.deepEqual(got, { sessions: expected, errors: [], partial: false, showMachine: true });
});

// ─── R1-3 マシン名の表示 ───

test("[R1-3] ok のマシンが 1 台だけなら、3 つの関数とも showMachine は false", async () => {
  const exec = makeLocalExec({
    machines: {
      "": { home: HOME_A, kind: "ok" },
      win: { home: null, kind: "nosh" },
    },
  });
  const { probeMachines } = await importLib("machines");
  const { listAll, searchAll, scanAll } = await importLib("aggregate");
  const statuses = await probeMachines(exec, machineList(null, "win"));
  assert.deepEqual(statuses, [{ name: null, status: "ok" }, { name: "win", status: "unsupported" }], "前提");

  // ok 以外のマシンは数えない（errors には入るが、行のマシン名は出さない）
  assert.equal((await listAll(exec, statuses, {})).showMachine, false);
  assert.equal((await searchAll(exec, statuses, "token", {})).showMachine, false);
  assert.equal((await scanAll(exec, statuses, {})).showMachine, false);
  // 空の検索語で早く返す場合も、showMachine は statuses から決める
  assert.equal((await searchAll(exec, statuses, "", {})).showMachine, false);
});

// ─── R1-2・E-2 失敗するマシンの混在 ───

// 3 つの関数それぞれで、失敗するマシンが ok のマシンの結果に影響しないことを確かめる
const MIXED_CASES = [
  {
    name: "listAll",
    run: (agg, exec, statuses) => agg.listAll(exec, statuses, {}),
    expected: async (exec) => {
      const { loadSessions, mergeSessions } = await importLib("sessions");
      return { sessions: mergeSessions([(await loadSessions(exec, "wsl")).sessions]) };
    },
  },
  {
    name: "searchAll",
    run: (agg, exec, statuses) => agg.searchAll(exec, statuses, "demo", {}),
    expected: async (exec) => {
      const { searchMachine, sortHits } = await importLib("search");
      return { hits: sortHits((await searchMachine(exec, "wsl", "demo")).results) };
    },
  },
  {
    name: "scanAll",
    run: (agg, exec, statuses) => agg.scanAll(exec, statuses, {}),
    expected: async (exec) => {
      const { sortCandidates } = await importLib("incomplete");
      return { candidates: sortCandidates((await scanOne(exec, "wsl")).candidates) };
    },
  },
];

for (const c of MIXED_CASES) {
  test(`[R1-2・E-2] ${c.name}: ok・nosh・unreachable・timeout のマシンを混ぜると、errors は statuses の順の machineMessage の文言になり、ok のマシンの結果は返る`, async () => {
    const { base, exec, statuses } = await mixedSetup();
    const agg = await importLib("aggregate");

    const got = await c.run(agg, exec, statuses);
    // ok のマシン（wsl）の期待値は、timeout を起こさない exec で単独に取ったもの
    const expected = await c.expected(base);
    const [field] = Object.keys(expected);
    assert.ok(expected[field].length > 0, "前提: wsl（home-a）に結果がある");

    assert.deepEqual(got.errors, MIXED_ERRORS);
    assert.deepEqual(got[field], expected[field]);
    assert.ok(got[field].every((x) => x.machine === "wsl"), "失敗したマシンの結果は混ざらない");
    assert.equal(got.partial, false);
    // showMachine は statuses だけで決まる（slow は調べた時点で ok なので 2 台と数える）
    assert.equal(got.showMachine, true);
  });
}

// ─── R3-4・R3-2 検索 ───

test("[R3-4] searchAll: 2 台分の Hit を、statuses の順に連結して sortHits で並べた順で返す", async () => {
  const exec = twoMachineExec();
  const { searchAll } = await importLib("aggregate");
  const { searchMachine, sortHits } = await importLib("search");

  // "token" は home-a・home-b の両方に一致する（home-b は machine-b-token）
  const a = (await searchMachine(exec, null, "token")).results;
  const b = (await searchMachine(exec, "wsl", "token")).results;
  assert.ok(a.length > 0 && b.length > 0, "前提: 両方のマシンに一致がある");

  const got = await searchAll(exec, TWO_OK, "token", {});
  assert.deepEqual(got, { hits: sortHits([...a, ...b]), errors: [], partial: false, showMachine: true });
});

test("[R3-2] searchAll: 空の検索語では exec を 1 回も呼ばず、空の結果を返す", async () => {
  const rec = recordExec(twoMachineExec());
  const { searchAll } = await importLib("aggregate");

  const got = await searchAll(rec.exec, TWO_OK, "", {});
  assert.equal(rec.calls.length, 0, JSON.stringify(rec.calls.map((x) => x.opts)));
  assert.deepEqual(got, { hits: [], errors: [], partial: false, showMachine: true });
});

// ─── R7-2・R7-3 未完了 ───

test("[R7-2] scanAll: 2 台分の候補を、各マシンの loadDoneMap → scanIncomplete の結果を連結して sortCandidates で並べた順で返す", async () => {
  const exec = twoMachineExec();
  const { scanAll } = await importLib("aggregate");
  const { sortCandidates } = await importLib("incomplete");

  const a = (await scanOne(exec, null)).candidates;
  const b = (await scanOne(exec, "wsl")).candidates;
  assert.ok(a.length > 0 && b.length > 0, "前提: 両方のマシンに候補がある");
  // home-a の完了ファイルが効いていること（DONE_CURRENT は完了扱いで除外）を前提として確かめる
  assert.ok(!a.some((x) => x.session_id === SID.DONE_CURRENT), "前提: home-a の完了ファイルが読まれている");

  const got = await scanAll(exec, TWO_OK, {});
  assert.deepEqual(got, { candidates: sortCandidates([...a, ...b]), errors: [], partial: false, showMachine: true });
});

test("[R7-3] scanAll: 片方のマシンの完了ファイルに書いた候補は入らず、もう片方のマシンの同じ session_id は残る", async () => {
  const homeB = copyHome(HOME_B);
  try {
    const exec = twoMachineExec(HOME_A, homeB);
    const { scanAll } = await importLib("aggregate");
    const { saveDone } = await importLib("incomplete");

    // LIST_BASIC は両方のマシンにある。wsl 側だけを完了にする
    const before = (await scanOne(exec, "wsl")).candidates.find((x) => x.session_id === SID.LIST_BASIC);
    assert.ok(before, "前提: wsl の LIST_BASIC が候補にある");
    await saveDone(exec, "wsl", SID.LIST_BASIC, before.last_ts);

    const got = await scanAll(exec, TWO_OK, {});
    const keys = got.candidates.map(keyOf);
    assert.ok(!keys.includes(`wsl\t${SID.LIST_BASIC}`), "完了にした wsl の LIST_BASIC は入らない");
    assert.ok(keys.includes(`\t${SID.LIST_BASIC}`), "この PC の LIST_BASIC は残る（完了ファイルはマシンごと）");
    assert.ok(keys.includes(`wsl\t${SID.B_ONLY}`), "wsl のほかの候補は残る");
    assert.deepEqual(got.errors, []);
  } finally {
    rm(homeB);
  }
});

// ─── E-3 完了ファイルの読み込みの失敗 ───

test("[E-3] scanAll: 完了ファイルの読み込みが reject するマシンは、そのマシンだけがエラーになる", async () => {
  const base = twoMachineExec();
  const DONE_READ_ERROR = "`herdr.exec`: done file read failed (test)";
  // wsl で完了ファイル（.claude-resume-done.json）を読む呼び出しだけを reject する。
  // scanAll の中で完了ファイルを読むのは loadDoneMap だけ（書き込みはしない）
  const exec = (cmd, args = [], opts = {}) => {
    if ((opts.on ?? null) === "wsl" && args.some((a) => String(a).includes(".claude-resume-done.json"))) {
      return Promise.reject(new Error(DONE_READ_ERROR));
    }
    return base(cmd, args, opts);
  };
  const { scanAll } = await importLib("aggregate");
  const { sortCandidates } = await importLib("incomplete");

  const got = await scanAll(exec, TWO_OK, {});
  assert.deepEqual(got.errors, [`wsl: ${DONE_READ_ERROR}`]);
  assert.deepEqual(got.candidates, sortCandidates((await scanOne(base, null)).candidates));
  assert.ok(got.candidates.every((x) => x.machine === null), "失敗したマシンの候補は混ざらない");
  assert.equal(got.partial, false);
  assert.equal(got.showMachine, true);
});

// ─── E-6 分割単位を超える行の読み飛ばし ───

const PARTIAL_OPTS = { chunkSize: PARTIAL_CHUNK_SIZE };

test("[E-6] 読み飛ばしが無ければ、分割単位を小さくしても 3 つの関数とも partial は false", async () => {
  const exec = twoMachineExec();
  const { listAll, searchAll, scanAll } = await importLib("aggregate");
  assert.equal((await listAll(exec, TWO_OK, PARTIAL_OPTS)).partial, false);
  assert.equal((await searchAll(exec, TWO_OK, "x", PARTIAL_OPTS)).partial, false);
  assert.equal((await scanAll(exec, TWO_OK, PARTIAL_OPTS)).partial, false);
});

test("[E-6] listAll: 片方のマシンで一覧の行を読み飛ばすと partial が true、結果は各マシンの loadSessions と同じ", async () => {
  // 一覧の取得で読み飛ばされるのは history.jsonl の長い行
  const over = copyHomeWithOversizedLine("history");
  try {
    const exec = twoMachineExec(HOME_B, over);
    const { listAll } = await importLib("aggregate");
    const { loadSessions, mergeSessions } = await importLib("sessions");

    const a = await loadSessions(exec, null, PARTIAL_OPTS);
    const b = await loadSessions(exec, "wsl", PARTIAL_OPTS);
    assert.deepEqual([a.partial, b.partial], [false, true], "前提: wsl だけで読み飛ばしが起きる");

    const got = await listAll(exec, TWO_OK, PARTIAL_OPTS);
    assert.deepEqual(got, { sessions: mergeSessions([a.sessions, b.sessions]), errors: [], partial: true, showMachine: true });
  } finally {
    rm(over);
  }
});

test("[E-6] searchAll: 片方のマシンで一致行を読み飛ばすと partial が true、結果は各マシンの searchMachine と同じ", async () => {
  // セッションファイルの長い行（本文は x の連続）が "x" に一致し、分割単位を超えるので読み飛ばされる
  const over = copyHomeWithOversizedLine("session");
  try {
    const exec = twoMachineExec(HOME_B, over);
    const { searchAll } = await importLib("aggregate");
    const { searchMachine, sortHits } = await importLib("search");

    const a = await searchMachine(exec, null, "x", PARTIAL_OPTS);
    const b = await searchMachine(exec, "wsl", "x", PARTIAL_OPTS);
    assert.deepEqual([a.partial, b.partial], [false, true], "前提: wsl だけで読み飛ばしが起きる");

    const got = await searchAll(exec, TWO_OK, "x", PARTIAL_OPTS);
    assert.deepEqual(got, { hits: sortHits([...a.results, ...b.results]), errors: [], partial: true, showMachine: true });
  } finally {
    rm(over);
  }
});

test("[E-6] scanAll: 片方のマシンで先頭末尾の取得の行を読み飛ばすと partial が true、結果は各マシンの scanIncomplete と同じ", async () => {
  const over = copyHomeWithOversizedLine("session");
  try {
    const exec = twoMachineExec(HOME_B, over);
    const { scanAll } = await importLib("aggregate");
    const { sortCandidates } = await importLib("incomplete");

    const a = await scanOne(exec, null, PARTIAL_OPTS);
    const b = await scanOne(exec, "wsl", PARTIAL_OPTS);
    assert.deepEqual([a.partial, b.partial], [false, true], "前提: wsl だけで読み飛ばしが起きる");

    const got = await scanAll(exec, TWO_OK, PARTIAL_OPTS);
    assert.deepEqual(got, { candidates: sortCandidates([...a.candidates, ...b.candidates]), errors: [], partial: true, showMachine: true });
  } finally {
    rm(over);
  }
});

// ─── 区切り（spec N-7） ───

test("[N-7] listAll・searchAll・scanAll: pause を渡しても 2 台分の結果は同じで、区切りが呼ばれる", async () => {
  const { listAll, searchAll, scanAll } = await importLib("aggregate");
  const calls = [
    ["listAll", (opts) => listAll(twoMachineExec(), TWO_OK, opts)],
    ["searchAll", (opts) => searchAll(twoMachineExec(), TWO_OK, "の", opts)],
    ["scanAll", (opts) => scanAll(twoMachineExec(), TWO_OK, opts)],
  ];
  for (const [name, call] of calls) {
    const base = await call({});
    const { pace, count } = await countingPace();
    assert.deepEqual(await call({ pause: pace }), base, name);
    assert.ok(count() > 0, `${name}: 区切りが呼ばれない`);
  }
});
