// 未完了検出と完了扱い（spec 4.7、test-plan 35〜41）。契約: docs/work/herdr-app-resume-mod/design.md「lib/incomplete.js」
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importLib } from "./helpers/lib.js";
import { oracle, hasPython } from "./helpers/oracle.js";
import { makeLocalExec } from "./helpers/local-exec.js";
import { countingPace } from "./helpers/pace.js";
import {
  HOME_A, HOME_EMPTY, SID, makeBigHome, BIG_SESSION_ID, BIG_FIRST_PROMPT, BIG_LAST_AI,
  PARTIAL_CHUNK_SIZE, copyHomeWithOversizedLine,
} from "./helpers/fixtures.js";

const skip = !hasPython() && "python3 が無い";
const optsA = { home: HOME_A };
const DONE_FILE = ".claude-resume-done.json";

function localExec(home) {
  return makeLocalExec({ machines: { "": { home, kind: "ok" } } });
}

function stripMachine({ machine, ...rest }) {
  return rest;
}

function readDoneMap(home) {
  return JSON.parse(fs.readFileSync(path.join(home, DONE_FILE), "utf8")).done;
}

async function messagesOf(sid) {
  return (await oracle("detail", { session_id: sid }, optsA)).messages;
}

// home-a を書き換えるテスト用に一時ディレクトリへ複製する。後始末は呼び出し側
function copyHomeA() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "claude-resume-done-"));
  fs.cpSync(HOME_A, home, { recursive: true });
  return home;
}

function emptyTmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "claude-resume-done-"));
}

// ─── 35 detectIncomplete（対照） ───

// README の「Python 版の結果」の tier。フィクスチャが各ケースを通っていることの前提確認に使う
const DETECT_CASES = [
  ["INC_NO_REPLY", "AI 未応答", "strong"],
  ["INC_LEFTOVER", "やり残し表現", "strong"],
  ["INC_CHECKBOX", "未チェック項目", "strong"],
  ["INC_CONFIRM", "確認待ち", "strong"],
  ["INC_COMPLETION", "完了報告", ""],
  ["INC_CLOSING_Q", "締めの質問", ""],
  ["INC_MENU", "番号付きメニュー", ""],
  ["INC_DONE_OVERRIDE", "完了を明言", ""],
  ["INC_COURTESY", "締めの丁寧表現", ""],
  ["INC_INTERRUPT", "中断（[Request interrupted）", ""],
  ["INC_META_ONLY", "メタだけ", ""],
  ["INC_NOISE", "ノイズ intent", ""],
  ["INC_SHORT_INTENT", "intent が 8 文字未満", ""],
  ["INC_WEAK", "weak", "weak"],
  ["DONE_CURRENT", "完了記録あり（detect では判定のみ）", "strong"],
  ["DONE_STALE", "完了記録が古い（detect では判定のみ）", "strong"],
];

for (const [name, label, tier] of DETECT_CASES) {
  test(`[T35] detectIncomplete: ${label}（${name}）の結果が Python 版と一致する`, { skip }, async () => {
    const { detectIncomplete } = await importLib("incomplete");
    const messages = await messagesOf(SID[name]);
    const expected = await oracle("detect_incomplete", { messages }, optsA);
    assert.equal(expected.tier, tier, "フィクスチャの前提");
    assert.deepEqual(detectIncomplete(messages), expected);
  });
}

test("[T35] detectIncomplete: メッセージが空なら Python 版と同じ空の結果になる", { skip }, async () => {
  const { detectIncomplete } = await importLib("incomplete");
  const expected = await oracle("detect_incomplete", { messages: [] }, optsA);
  assert.deepEqual(detectIncomplete([]), expected);
});

// ─── 36 全件走査（対照） ───

for (const strict of [false, true]) {
  test(`[T36] scanIncomplete: home-a の全件走査（strict=${strict}）の並びと内容が Python 版と一致する`, { skip }, async () => {
    const { scanIncomplete } = await importLib("incomplete");
    const expected = await oracle("scan_incomplete", { strict }, optsA);
    // 完了記録の扱いの前提: 記録時点から進んでいない DONE_CURRENT は除外、進んだ DONE_STALE は残る
    const ids = expected.map((c) => c.session_id);
    assert.ok(!ids.includes(SID.DONE_CURRENT));
    assert.ok(ids.includes(SID.DONE_STALE));

    const got = (await scanIncomplete(localExec(HOME_A), null, { strict, doneMap: readDoneMap(HOME_A) })).candidates;
    for (const c of got) assert.equal(c.machine, null);
    assert.deepEqual(got.map(stripMachine), expected);
  });
}

test("[T36] scanIncomplete: 名前付きマシンでは候補に machine が入り、内容は Python 版と一致する", { skip }, async () => {
  const { scanIncomplete } = await importLib("incomplete");
  const expected = await oracle("scan_incomplete", { strict: false }, optsA);
  const exec = makeLocalExec({ machines: { "machine-a": { home: HOME_A, kind: "ok" } } });
  const got = (await scanIncomplete(exec, "machine-a", { strict: false, doneMap: readDoneMap(HOME_A) })).candidates;
  for (const c of got) assert.equal(c.machine, "machine-a");
  assert.deepEqual(got.map(stripMachine), expected);
});

test("[T36] scanIncomplete: doneMap が空なら完了記録のあるセッションも Python 版と同じく候補に出る", { skip }, async () => {
  const { scanIncomplete } = await importLib("incomplete");
  const home = copyHomeA();
  try {
    fs.rmSync(path.join(home, DONE_FILE));
    const expected = await oracle("scan_incomplete", { strict: false }, { home });
    assert.ok(expected.some((c) => c.session_id === SID.DONE_CURRENT), "フィクスチャの前提");
    const got = (await scanIncomplete(localExec(home), null, { strict: false, doneMap: {} })).candidates;
    assert.deepEqual(got.map(stripMachine), expected);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("[T36] sortCandidates: (strength, last_ts) の降順に並べる", { skip }, async () => {
  const { sortCandidates } = await importLib("incomplete");
  const expected = await oracle("scan_incomplete", { strict: false }, optsA);
  // 2 台分が混ざった状態を作る（偶数番目を別マシン扱いにして逆順に並べる）
  const mixed = expected.map((c, i) => ({ ...c, machine: i % 2 ? "machine-b" : null })).reverse();
  const key = (c) => `${c.strength}:${c.last_ts}`;
  assert.deepEqual(sortCandidates(mixed).map(key), expected.map(key));
});

// ─── 37 大きなファイル（単体） ───

test("[T37] scanIncomplete: 末尾の AI 発話が 1 MiB 超のファイルの奥にあっても last_ai と intent が取れる", async () => {
  const { scanIncomplete } = await importLib("incomplete");
  const home = makeBigHome({ sessionBytes: 1.5 * 1024 * 1024 });
  try {
    const cands = (await scanIncomplete(localExec(home), null, { strict: false, doneMap: {} })).candidates;
    const big = cands.find((c) => c.session_id === BIG_SESSION_ID);
    assert.ok(big, "大きなセッションが候補に無い");
    assert.equal(big.last_ai, BIG_LAST_AI);
    assert.equal(big.intent, BIG_FIRST_PROMPT);
    assert.equal(big.tier, "strong");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ─── 38 完了ファイルの書き込み（対照） ───

test("[T38] saveDone: 書いた完了ファイルが Python 版の形式どおりで、Python 版 _is_marked_done も完了と判定する", { skip }, async () => {
  const { saveDone } = await importLib("incomplete");
  const sessions = await oracle("recent_sessions", {}, optsA);
  const sid = SID.INC_LEFTOVER;
  const lastTs = sessions.find((s) => s.session_id === sid).last_ts;
  const home = copyHomeA();
  try {
    const before = readDoneMap(home);
    assert.ok(!(sid in before), "フィクスチャの前提");
    await saveDone(localExec(home), null, sid, lastTs);

    // json.dump(..., ensure_ascii=False, indent=2) と同じ文字列。既存の記録は順序ごと残る
    const text = fs.readFileSync(path.join(home, DONE_FILE), "utf8");
    assert.equal(text, JSON.stringify({ done: { ...before, [sid]: lastTs } }, null, 2));

    assert.equal(await oracle("is_marked_done", { session_id: sid, last_ts: lastTs }, { home }), true);
    assert.equal(await oracle("is_marked_done", { session_id: sid, last_ts: lastTs + 1 }, { home }), false);
    // 既存の記録も Python 版から読める
    assert.equal(await oracle("is_marked_done", { session_id: SID.DONE_CURRENT, last_ts: before[SID.DONE_CURRENT] }, { home }), true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("[T38] saveDone: 完了ファイルが無いホームでは新しく作り、Python 版からも完了と判定される", { skip }, async () => {
  const { saveDone } = await importLib("incomplete");
  const home = emptyTmpHome();
  const sid = SID.INC_CONFIRM;
  const lastTs = 1794708060000;
  try {
    await saveDone(localExec(home), null, sid, lastTs);
    const text = fs.readFileSync(path.join(home, DONE_FILE), "utf8");
    assert.equal(text, JSON.stringify({ done: { [sid]: lastTs } }, null, 2));
    assert.equal(await oracle("is_marked_done", { session_id: sid, last_ts: lastTs }, { home }), true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ─── 39 完了後の進行と undo（単体） ───

test("[T39] isMarkedDone: 記録した last_ts 以降に進んでいなければ完了、進んでいれば未完了（_is_marked_done と同じ）", async () => {
  const { isMarkedDone } = await importLib("incomplete");
  const done = { s1: 1000, s2: "1000", s3: "abc", s4: null };
  assert.equal(isMarkedDone(done, "s1", 1000), true);
  assert.equal(isMarkedDone(done, "s1", 999), true);
  assert.equal(isMarkedDone(done, "s1", 1001), false);
  assert.equal(isMarkedDone(done, "none", 1000), false);
  assert.equal(isMarkedDone({}, "s1", 1000), false);
  // 数値に変換できる文字列は数値として比べ、変換できない値は完了扱い（Python 版の int() と except）
  assert.equal(isMarkedDone(done, "s2", 1000), true);
  assert.equal(isMarkedDone(done, "s2", 1001), false);
  assert.equal(isMarkedDone(done, "s3", 1000), true);
  assert.equal(isMarkedDone(done, "s4", 1000), true);
});

test("[T39] 完了にしたセッションは候補から消え、last_ts が進むと候補に戻り、undo で記録が消える", async () => {
  const { scanIncomplete, loadDoneMap, saveDone, removeDone } = await importLib("incomplete");
  const home = copyHomeA();
  try {
    const exec = localExec(home);
    const scan = async () => (await scanIncomplete(exec, null, { strict: false, doneMap: await loadDoneMap(exec, null) })).candidates;
    const ids = (cands) => cands.map((c) => c.session_id);

    // 既存の記録: DONE_CURRENT は記録時点のまま（除外）、DONE_STALE は記録後に進んだ（残る）
    const first = await scan();
    assert.ok(!ids(first).includes(SID.DONE_CURRENT));
    assert.ok(ids(first).includes(SID.DONE_STALE));

    const sid = SID.INC_LEFTOVER;
    const target = first.find((c) => c.session_id === sid);
    assert.ok(target, "INC_LEFTOVER が候補に無い");

    // 完了にする → 候補から消える
    await saveDone(exec, null, sid, target.last_ts);
    assert.equal((await loadDoneMap(exec, null))[sid], target.last_ts);
    assert.ok(!ids(await scan()).includes(sid));

    // history に新しい発言を足して last_ts を進める → 候補に戻る
    const history = path.join(home, ".claude", "history.jsonl");
    const newTs = target.last_ts + 60_000;
    fs.appendFileSync(history, "\n" + JSON.stringify({
      display: "続きをお願い", pastedContents: {}, timestamp: newTs, project: target.project, sessionId: sid,
    }) + "\n");
    const resumed = (await scan()).find((c) => c.session_id === sid);
    assert.ok(resumed, "last_ts が進んだのに候補に戻らない");
    assert.equal(resumed.last_ts, newTs);

    // undo → 記録が消える。他の記録は残る
    await saveDone(exec, null, sid, newTs);
    assert.ok(!ids(await scan()).includes(sid));
    await removeDone(exec, null, sid);
    const after = await loadDoneMap(exec, null);
    assert.ok(!(sid in after));
    assert.ok(SID.DONE_CURRENT in after);
    assert.ok(ids(await scan()).includes(sid));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ─── 40 完了ファイルが無い・壊れている・書けない（単体） ───

test("[T40] loadDoneMap: 完了ファイルが無いホームでは空として扱う", async () => {
  const { loadDoneMap } = await importLib("incomplete");
  assert.deepEqual(await loadDoneMap(localExec(HOME_EMPTY), null), {});
});

test("[T40] loadDoneMap: home-a の完了ファイルは done の中身をそのまま返す", async () => {
  const { loadDoneMap } = await importLib("incomplete");
  assert.deepEqual(await loadDoneMap(localExec(HOME_A), null), readDoneMap(HOME_A));
});

test("[T40] loadDoneMap: 壊れた JSON・done がオブジェクトでない・done が無いときは空として扱う", async () => {
  const { loadDoneMap } = await importLib("incomplete");
  const home = emptyTmpHome();
  try {
    const exec = localExec(home);
    for (const content of ["{broken", "", '{"done": [1, 2]}', '{"done": "x"}', '{"other": {}}']) {
      fs.writeFileSync(path.join(home, DONE_FILE), content);
      assert.deepEqual(await loadDoneMap(exec, null), {}, JSON.stringify(content));
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("[T40] saveDone / removeDone: 書き込みに失敗したら throw し、完了ファイルは変わらない",
  { skip: process.getuid?.() === 0 && "root では書き込み禁止を再現できない" },
  async () => {
    const { saveDone, removeDone, loadDoneMap } = await importLib("incomplete");
    const home = copyHomeA();
    const file = path.join(home, DONE_FILE);
    const original = fs.readFileSync(file, "utf8");
    try {
      // ファイルもホームも書き込み禁止にする（直接の上書きも、一時ファイル経由の置き換えも失敗する）
      fs.chmodSync(file, 0o444);
      fs.chmodSync(home, 0o555);
      const exec = localExec(home);
      await assert.rejects(saveDone(exec, null, SID.INC_LEFTOVER, 1794700860000));
      await assert.rejects(removeDone(exec, null, SID.DONE_CURRENT));
      assert.equal(fs.readFileSync(file, "utf8"), original);
      assert.deepEqual(await loadDoneMap(exec, null), JSON.parse(original).done);
    } finally {
      fs.chmodSync(home, 0o755);
      fs.chmodSync(file, 0o644);
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

// ─── 41 署名（対照） ───

test("[T41] incompleteSignature: home-a の候補の署名が Python 版と一致する（machine は署名に含めない）", { skip }, async () => {
  const { incompleteSignature } = await importLib("incomplete");
  for (const strict of [false, true]) {
    const cands = await oracle("scan_incomplete", { strict }, optsA);
    const expected = await oracle("signature", { candidates: cands }, optsA);
    // 複数マシンにまたがる候補でも Python 版と同じ文字列
    const withMachine = cands.map((c, i) => ({ ...c, machine: i % 2 ? "machine-b" : null }));
    assert.equal(incompleteSignature(withMachine), expected, `strict=${strict}`);
  }
});

test("[T41] incompleteSignature: 候補が 0 件のときも Python 版と一致する", { skip }, async () => {
  const { incompleteSignature } = await importLib("incomplete");
  assert.equal(incompleteSignature([]), await oracle("signature", { candidates: [] }, optsA));
});

// ─── E-6 分割単位を超える行の読み飛ばし ───

// 一覧の取得（history）と、先頭・末尾の取得（session）のどちらで読み飛ばしても partial が true になる
for (const where of ["history", "session"]) {
  test(`[E-6] scanIncomplete: 分割単位を超える行を読み飛ばすと partial が true になり、候補は変わらない（${where}）`, async () => {
    const { scanIncomplete } = await importLib("incomplete");
    const opts = { strict: false, doneMap: readDoneMap(HOME_A), chunkSize: PARTIAL_CHUNK_SIZE };
    const base = await scanIncomplete(localExec(HOME_A), null, opts);
    assert.equal(base.partial, false, "長い行が無ければ partial は false");
    assert.ok(base.candidates.length > 0, "フィクスチャの前提");

    const home = copyHomeWithOversizedLine(where);
    try {
      const got = await scanIncomplete(localExec(home), null, opts);
      assert.equal(got.partial, true);
      assert.deepEqual(got.candidates, base.candidates);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
}

// ─── 区切り（spec N-7） ───

test("[N-7] scanIncomplete: pause を渡しても結果は同じで、走査したセッションの件数以上区切る", async () => {
  const { scanIncomplete } = await importLib("incomplete");
  const { loadSessions } = await importLib("sessions");
  const { sessions } = await loadSessions(localExec(HOME_A), null);
  for (const strict of [false, true]) {
    const opts = { strict, doneMap: readDoneMap(HOME_A) };
    const base = await scanIncomplete(localExec(HOME_A), null, opts);
    assert.ok(base.candidates.length > 0, "フィクスチャの前提");
    const { pace, count } = await countingPace();
    assert.deepEqual(await scanIncomplete(localExec(HOME_A), null, { ...opts, pause: pace }), base);
    assert.ok(count() >= sessions.length, `区切りの回数が少ない: ${count()}`);
  }
});
