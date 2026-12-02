// 完了の書き込みを並べるキュー（spec R7-3・R10-14・E-3、test-plan「donequeue.test.js」）。
// 契約: docs/work/herdr-app-resume-mod/design.md「lib/donequeue.js（I7）」
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { importLib } from "./helpers/lib.js";
import { makeLocalExec } from "./helpers/local-exec.js";
import { HOME_A, SID } from "./helpers/fixtures.js";

const DONE_FILE = ".claude-resume-done.json";
// 失敗させた書き込みの理由。markMany の failed[].message にそのまま入ることを確かめるため、ほかと紛れない文言にする
const FAIL_MESSAGE = "`herdr.exec`: テスト用に書き込みを失敗させました";

// 完了ファイルを書き換えるので、home-a の完了ファイルだけを一時フォルダへ複製する（フィクスチャも実際の ~ も触らない）。
// 既存の記録を入れておくのは、キューを通した書き込みで既存の記録が消えないことも同時に確かめるため。後始末は呼び出し側
function makeTempHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "claude-resume-donequeue-"));
  fs.copyFileSync(path.join(HOME_A, DONE_FILE), path.join(home, DONE_FILE));
  return home;
}

function readDoneMap(home) {
  return JSON.parse(fs.readFileSync(path.join(home, DONE_FILE), "utf8")).done;
}

function localExec(home) {
  return makeLocalExec({ machines: { "": { home, kind: "ok" } } });
}

// 同じマシン（opts.on）の exec が同時に何本走っているかの最大値を記録する包み。
// 中で少し待つのは、キューが無い実装（saveDone を 2 本同時に呼ぶ）で 2 本が確実に重なるようにするため
function trackOverlap(exec, { delayMs = 30 } = {}) {
  const active = new Map();
  const maxActive = new Map();
  let calls = 0;
  return {
    maxActive,
    get calls() {
      return calls;
    },
    async exec(cmd, args = [], opts = {}) {
      const key = opts.on ?? "";
      calls++;
      active.set(key, (active.get(key) ?? 0) + 1);
      maxActive.set(key, Math.max(maxActive.get(key) ?? 0, active.get(key)));
      try {
        await sleep(delayMs);
        return await exec(cmd, args, opts);
      } finally {
        active.set(key, active.get(key) - 1);
      }
    },
  };
}

// 完了ファイルへの書き込みの exec なら、書こうとしている done を返す。それ以外（読み込み）は null。
// incomplete.js の saveDone は shellCall で ["-c", script, ARG0, ...JSON を分割したもの] を渡し、
// 読み込みは位置引数を持たないので、4 番目以降の引数を連結して {"done": {...}} になるものを書き込みとみなす
function writePayload(cmd, args) {
  if (cmd !== "sh" || args[0] !== "-c" || args.length <= 3) return null;
  try {
    const data = JSON.parse(args.slice(3).join(""));
    return data && typeof data.done === "object" && data.done !== null ? data.done : null;
  } catch {
    return null;
  }
}

// 書き込みの exec だけを記録し、shouldFail(done, 何回目の書き込みか) が true のものは実行せずに reject する包み。
// 実行しないので、失敗した書き込みは完了ファイルに残らない
function failWrites(exec, shouldFail) {
  const writes = [];
  return {
    writes,
    async exec(cmd, args = [], opts = {}) {
      const done = writePayload(cmd, args);
      if (done !== null) {
        const index = writes.length;
        writes.push(done);
        if (shouldFail(done, index)) throw new Error(FAIL_MESSAGE);
      }
      return exec(cmd, args, opts);
    },
  };
}

// 書き込みの記録から、各 session_id が初めて書かれた順を返す（「書き込みは渡した順」を確かめる）
function firstWriteOrder(writes, sids) {
  const seen = [];
  for (const done of writes) {
    for (const sid of sids) {
      if (Object.prototype.hasOwnProperty.call(done, sid) && !seen.includes(sid)) seen.push(sid);
    }
  }
  return seen;
}

// home-a の完了ファイルに無い session_id を使う（既存の記録と区別するため）
const S1 = SID.INC_NO_REPLY;
const S2 = SID.INC_LEFTOVER;
const S3 = SID.INC_CHECKBOX;
const T1 = 1794700860000;
const T2 = 1794700920000;
const T3 = 1794700980000;

test("[R7-3] 同じマシンに 2 件の markDone を同時に呼んでも exec が重ならず、完了ファイルに 2 件とも残る", async () => {
  const { createDoneQueue } = await importLib("donequeue");
  const home = makeTempHome();
  try {
    const before = readDoneMap(home);
    assert.ok(!(S1 in before) && !(S2 in before), "フィクスチャの前提");
    const tracked = trackOverlap(localExec(home));
    const queue = createDoneQueue(tracked.exec);

    const results = await Promise.allSettled([
      queue.markDone(null, S1, T1),
      queue.markDone(null, S2, T2),
    ]);
    assert.deepEqual(results.map((r) => r.status), ["fulfilled", "fulfilled"]);

    // 包みが素通りされていないこと（1 件あたり読み込みと書き込みで 2 回）を先に確かめる
    assert.ok(tracked.calls >= 4, `exec の呼び出しが少なすぎる: ${tracked.calls}`);
    assert.equal(tracked.maxActive.get(""), 1, "同じマシンの exec が重なった");

    // 読み込み → 書き込みが重なると後の書き込みが先の記録を消すので、2 件と既存の記録がすべて残ることを確かめる
    assert.deepEqual(readDoneMap(home), { ...before, [S1]: T1, [S2]: T2 });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("[R7-3] ある書き込みが失敗するとその markDone は reject し、同じマシンの次の書き込みは成功する", async () => {
  const { createDoneQueue } = await importLib("donequeue");
  const home = makeTempHome();
  try {
    const before = readDoneMap(home);
    const failing = failWrites(localExec(home), (_done, index) => index === 0);
    const queue = createDoneQueue(failing.exec);

    // 2 件を同時に渡す。失敗した書き込みの後ろに並んだ書き込みが、キューごと止まらないことを確かめるため
    const [first, second] = await Promise.allSettled([
      queue.markDone(null, S1, T1),
      queue.markDone(null, S2, T2),
    ]);
    assert.equal(first.status, "rejected");
    assert.equal(first.reason?.message, FAIL_MESSAGE);
    assert.equal(second.status, "fulfilled");

    assert.equal(failing.writes.length, 2, "書き込みの exec が 2 回呼ばれていない");
    assert.ok(S1 in failing.writes[0], "1 回目の書き込みが S1 ではない");
    assert.ok(S2 in failing.writes[1] && !(S1 in failing.writes[1]), "2 回目の書き込みに失敗した S1 が混ざっている");

    assert.deepEqual(readDoneMap(home), { ...before, [S2]: T2 });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("[R10-14・E-3] markMany に 3 件を渡し 2 件目だけ失敗させると、done は 1・3 件目、failed は 2 件目と理由で、書き込みは渡した順", async () => {
  const { createDoneQueue } = await importLib("donequeue");
  const home = makeTempHome();
  try {
    const before = readDoneMap(home);
    // 候補は scanIncomplete の候補と同じキーを持つ。done / failed には渡した候補がそのまま返ることを確かめる
    const cand = (sid, lastTs, project) => ({
      machine: null, session_id: sid, last_ts: lastTs, project, strength: "strong",
    });
    const c1 = cand(S1, T1, "/home/demo/work/demo-repo");
    const c2 = cand(S2, T2, "/home/demo/work/sample-app");
    const c3 = cand(S3, T3, "/home/demo/notes");
    // 2 件目の候補を含む書き込みだけを失敗させる（3 件目の書き込みには 2 件目が入らないので、3 件目は成功する）
    const failing = failWrites(localExec(home), (done) => Object.prototype.hasOwnProperty.call(done, S2));
    const queue = createDoneQueue(failing.exec);

    const result = await queue.markMany([c1, c2, c3]);

    assert.deepEqual(result.done, [c1, c3]);
    assert.deepEqual(result.failed, [{ candidate: c2, message: FAIL_MESSAGE }]);

    // 1 件の失敗で止めず、3 件とも書き込みを試みる。順番は渡した順
    assert.equal(failing.writes.length, 3, "書き込みの exec が 3 回呼ばれていない");
    assert.deepEqual(firstWriteOrder(failing.writes, [S1, S2, S3]), [S1, S2, S3]);

    assert.deepEqual(readDoneMap(home), { ...before, [S1]: T1, [S3]: T3 });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
