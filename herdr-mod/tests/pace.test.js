// 区切り（spec N-7）。契約: docs/work/herdr-app-resume-mod/design.md「lib/pace.js」
// Herdr.app はホストへ戻らない JS が約 0.5 秒続くと処理を黙って止めるため、lib の重い処理は
// 呼び出し側から受け取った区切り（pause）を一定時間ごとに await する。時刻は偽の時計で進める。
// lib は各テストの中で importLib する（Red の理由をテストごとに見分けるため）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importLib } from "./helpers/lib.js";
import { countingPace } from "./helpers/pace.js";
import { HOME_A, SID } from "./helpers/fixtures.js";

function fakeClock(start = 1000) {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
}

// ─── createPacer / toPacer ───

test("[N-7] createPacer: sliceMs 経つまでは undefined を返して pause を呼ばず、経つと 1 回呼んでそこから数え直す", async () => {
  const { createPacer } = await importLib("pace");
  const clock = fakeClock();
  let calls = 0;
  const pace = createPacer(async () => {
    calls += 1;
  }, { sliceMs: 100, now: clock.now });

  assert.equal(pace(), undefined);
  clock.advance(99);
  assert.equal(pace(), undefined);
  assert.equal(calls, 0);

  clock.advance(1);
  const p = pace();
  assert.ok(p instanceof Promise, "sliceMs 経ったのに Promise を返さない");
  await p;
  assert.equal(calls, 1);
  // 区切りが終わった時刻から数え直す
  assert.equal(pace(), undefined);
  clock.advance(99);
  assert.equal(pace(), undefined);
  clock.advance(1);
  await pace();
  assert.equal(calls, 2);
});

test("[N-7] createPacer: pause が終わるまでの間に呼んだ pace() も区切りになり、時刻は pause が終わったときに記録し直す", async () => {
  const { createPacer } = await importLib("pace");
  const clock = fakeClock();
  const pending = [];
  const pace = createPacer(() => new Promise((resolve) => pending.push(resolve)), { sliceMs: 100, now: clock.now });

  clock.advance(100);
  const p1 = pace();
  const p2 = pace();
  assert.ok(p1 instanceof Promise);
  assert.ok(p2 instanceof Promise, "pause の途中に呼んだ pace() が区切りにならない");
  clock.advance(50); // pause の間に時間が経つ
  for (const r of pending) r();
  await Promise.all([p1, p2]);
  // 記録し直したのは pause が終わった時刻（作成から 150ms）。そこから 99ms では区切らない
  clock.advance(99);
  assert.equal(pace(), undefined);
  clock.advance(1);
  assert.ok(pace() instanceof Promise);
  for (const r of pending) r();
});

test("[N-7] createPacer: pause が関数でないときは、時刻が進んでも常に undefined", async () => {
  const { createPacer } = await importLib("pace");
  const clock = fakeClock();
  for (const pause of [undefined, null, "x"]) {
    const pace = createPacer(pause, { sliceMs: 100, now: clock.now });
    clock.advance(1_000_000);
    assert.equal(pace(), undefined);
  }
  const pace = createPacer();
  assert.equal(pace(), undefined);
});

test("[N-7] createPacer: pause が reject すると、pace() の Promise も同じ理由で reject する", async () => {
  const { createPacer } = await importLib("pace");
  const pace = createPacer(async () => {
    throw new Error("timer failed");
  }, { sliceMs: 0 });
  await assert.rejects(pace(), /timer failed/);
});

test("[N-7] toPacer: createPacer の戻り値はそのまま返し、関数を渡すと新しい pace を返す", async () => {
  const { createPacer, toPacer } = await importLib("pace");
  const pause = async () => {};
  const pace = createPacer(pause);
  assert.equal(toPacer(pace), pace);
  const fromFn = toPacer(pause);
  assert.equal(typeof fromFn, "function");
  assert.notEqual(fromFn, pause);
  assert.equal(toPacer(fromFn), fromFn);
  assert.equal(toPacer(undefined)(), undefined);
});

// ─── 非同期版の解析 ───

test("[N-7] parseJsonlAsync: parseJsonl と同じ結果で、1 行ごとに区切る", async () => {
  const { parseJsonl, parseJsonlAsync } = await importLib("jsonl");
  const text = [
    "",
    '{"a":1}',
    "  {\"b\":2}  ",
    "{broken",
    "not json",
    '[1,2]',
    '{"c":"日本語"}\r\n{"d":4}\r{"e":5}',
    "",
  ].join("\n");
  const { pace, count } = await countingPace();
  const got = await parseJsonlAsync(text, pace);
  assert.deepEqual(got, parseJsonl(text));
  assert.ok(count() >= text.split(/\r\n|\r|\n/).length, `区切りの回数が行数より少ない: ${count()}`);
  // 区切りを渡さなくても同じ
  assert.deepEqual(await parseJsonlAsync(text), parseJsonl(text));
  assert.deepEqual(await parseJsonlAsync(""), []);
});

function sessionFile(home, sid) {
  const projects = path.join(home, ".claude", "projects");
  for (const dir of fs.readdirSync(projects)) {
    const f = path.join(projects, dir, `${sid}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  throw new Error(`フィクスチャに ${sid} が無い`);
}

for (const name of ["PR_BRANCH", "PR_NONE", "PR_NO_BRANCH", "NO_CWD"]) {
  test(`[N-7] extractPrHintsAsync: extractPrHints と同じ結果で、1 行ごとに区切る（${name}）`, async () => {
    const { parseJsonl } = await importLib("jsonl");
    const { extractPrHints, extractPrHintsAsync } = await importLib("prstate");
    const entries = parseJsonl(fs.readFileSync(sessionFile(HOME_A, SID[name]), "utf8"));
    assert.ok(entries.length > 0, "フィクスチャの前提");
    const { pace, count } = await countingPace();
    assert.deepEqual(await extractPrHintsAsync(entries, pace), extractPrHints(entries));
    assert.ok(count() >= entries.length, `区切りの回数が行数より少ない: ${count()}`);
    assert.deepEqual(await extractPrHintsAsync(entries), extractPrHints(entries));
  });
}

test("[N-7] extractPrHintsAsync: 行が 0 件なら extractPrHints と同じ空の結果", async () => {
  const { extractPrHints, extractPrHintsAsync } = await importLib("prstate");
  assert.deepEqual(await extractPrHintsAsync([]), extractPrHints([]));
});
