// 要約・トリアージ・PR 判定の保存（spec R10-18・R8-4・R9-3）。
// 契約: docs/work/herdr-app-resume-mod/design.md「lib/store.js（I7）」
import { test } from "node:test";
import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { importLib } from "./helpers/lib.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 一時フォルダを作って fn に渡し、成否にかかわらず消す（実ファイルを残さないため）
async function withTmp(fn) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "store-test-"));
  try {
    return await fn(dir);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

// メモリ上の偽 backend。files は name -> 文字列。delay があれば read/write に待ちを入れる
function memBackend({ delay = 0, failWriteOnce = false, files = new Map() } = {}) {
  let failed = false;
  return {
    files,
    async read(name) {
      if (delay) await sleep(delay);
      return files.has(name) ? files.get(name) : null;
    },
    async write(name, text) {
      if (delay) await sleep(delay);
      if (failWriteOnce && !failed) {
        failed = true;
        throw new Error("write failed");
      }
      files.set(name, text);
    },
  };
}

const entry = (summary) => ({ summary, message_count: 3, list_msg_count: null, generated_at: "2026-11-20T00:00:00+09:00" });

test("[R10-18] makeFsBackend: 書いたものが読める", async () => {
  const { makeFsBackend } = await importLib("store");
  await withTmp(async (dir) => {
    const b = makeFsBackend(fsp, dir);
    await b.write("a.json", '{"x":1}');
    assert.equal(await b.read("a.json"), '{"x":1}');
  });
});

test("[R10-18] makeFsBackend: 無いファイルは null で、例外を出さない", async () => {
  const { makeFsBackend } = await importLib("store");
  await withTmp(async (dir) => {
    const b = makeFsBackend(fsp, dir);
    assert.equal(await b.read("none.json"), null);
  });
});

test("[R10-18] makeFsBackend: フォルダが無ければ書くときに作る", async () => {
  const { makeFsBackend } = await importLib("store");
  await withTmp(async (dir) => {
    const deep = path.join(dir, "a", "b");
    const b = makeFsBackend(fsp, deep);
    await b.write("n.json", "[]");
    assert.equal(await fsp.readFile(path.join(deep, "n.json"), "utf8"), "[]");
  });
});

test("[R10-18] makeFsBackend: dir がファイルなど書けない場所なら write は reject する", async () => {
  const { makeFsBackend } = await importLib("store");
  await withTmp(async (dir) => {
    const file = path.join(dir, "plain");
    await fsp.writeFile(file, "x");
    const b = makeFsBackend(fsp, file);
    await assert.rejects(() => b.write("n.json", "[]"));
  });
});

test("[R10-18] 要約: putSummary したものが getSummaries で返り、ファイルは {key: entry} で整形 JSON", async () => {
  const { createStore } = await importLib("store");
  const b = memBackend();
  const store = createStore(b);
  assert.deepEqual(await store.getSummaries(), {});
  await store.putSummary("\tS1", entry("a"));
  await store.putSummary("wsl\tS2", entry("b"));
  assert.deepEqual(await store.getSummaries(), { "\tS1": entry("a"), "wsl\tS2": entry("b") });
  const text = b.files.get("summaries.json");
  assert.deepEqual(JSON.parse(text), { "\tS1": entry("a"), "wsl\tS2": entry("b") });
  assert.equal(text, JSON.stringify(JSON.parse(text), null, 2));
});

test("[R10-18] 要約: entry が null なら何も書かない（E-6）", async () => {
  const { createStore } = await importLib("store");
  const b = memBackend();
  const store = createStore(b);
  await store.putSummary("\tS1", null);
  assert.equal(b.files.has("summaries.json"), false);
  assert.deepEqual(await store.getSummaries(), {});
});

for (const [label, broken] of [["JSON でない", "{oops"], ["配列", "[1,2]"], ["数値", "42"]]) {
  test(`[R10-18] ファイルが壊れている（${label}）なら空として扱い、次の書き込みで正しい形に戻る`, async () => {
    const { createStore } = await importLib("store");
    const b = memBackend({ files: new Map([["summaries.json", broken]]) });
    const store = createStore(b);
    assert.deepEqual(await store.getSummaries(), {});
    await store.putSummary("\tS1", entry("a"));
    assert.deepEqual(JSON.parse(b.files.get("summaries.json")), { "\tS1": entry("a") });
  });
}

test("[R10-18] 同じ backend を使う 2 つの store が順に書いても、両方の内容が残る（書く前に読み直す）", async () => {
  const { createStore } = await importLib("store");
  const b = memBackend();
  const tab1 = createStore(b);
  const tab2 = createStore(b);
  // tab1 が先に読み込んだ後で tab2 が書いても、tab1 の書き込みが消してはいけない
  await tab1.getSummaries();
  await tab2.putSummary("\tS2", entry("two"));
  await tab1.putSummary("\tS1", entry("one"));
  assert.deepEqual(Object.keys(await tab2.getSummaries()).sort(), ["\tS1", "\tS2"]);
});

test("[R10-18] 同じ store で 2 件を同時に書いても、両方とも残る（直列化）", async () => {
  const { createStore } = await importLib("store");
  const b = memBackend({ delay: 20 });
  const store = createStore(b);
  await Promise.all([store.putSummary("\tS1", entry("one")), store.putSummary("\tS2", entry("two"))]);
  assert.deepEqual(Object.keys(JSON.parse(b.files.get("summaries.json"))).sort(), ["\tS1", "\tS2"]);
});

test("[R10-18] 書き込みが 1 回失敗しても reject し、その次の書き込みは成功する", async () => {
  const { createStore } = await importLib("store");
  const b = memBackend({ failWriteOnce: true });
  const store = createStore(b);
  await assert.rejects(() => store.putSummary("\tS1", entry("one")), /write failed/);
  await store.putSummary("\tS2", entry("two"));
  assert.deepEqual(await store.getSummaries(), { "\tS2": entry("two") });
});

test("[R8-4] トリアージを保存して読み戻せる（丸ごと置き換え）", async () => {
  const { createStore } = await importLib("store");
  const b = memBackend();
  const store = createStore(b);
  assert.equal(await store.getTriage(), null);
  const t1 = { signature: "sig1", items: [{ cat: "A", sid: "S1" }], raw: "raw1", generated_at: "2026-11-20T00:00:00+09:00" };
  await store.putTriage(t1);
  assert.deepEqual(await store.getTriage(), t1);
  const t2 = { signature: "sig2", items: [], raw: "raw2", generated_at: "2026-11-20T01:00:00+09:00" };
  await store.putTriage(t2);
  assert.deepEqual(await store.getTriage(), t2);
});

test("[R8-4] トリアージ: items が null でも保存して読み戻せる", async () => {
  const { createStore } = await importLib("store");
  const store = createStore(memBackend());
  const t = { signature: "sig", items: null, raw: "解析できない出力", generated_at: "2026-11-20T00:00:00+09:00" };
  await store.putTriage(t);
  assert.deepEqual(await store.getTriage(), t);
});

test("[R9-3] PR の保存はマシンごとに分かれる（null と wsl で同じ session_id のリンクが混ざらない）", async () => {
  const { createStore } = await importLib("store");
  const b = memBackend();
  const store = createStore(b);
  assert.deepEqual(await store.getPrCache(null), { prs: {}, links: {} });
  await store.mergePrCache(null, { "o/r#1": { status: "merged" } }, { S1: "o/r#1" });
  await store.mergePrCache("wsl", { "o/r#2": { status: "open" } }, { S1: "o/r#2" });
  assert.deepEqual(await store.getPrCache(null), { prs: { "o/r#1": { status: "merged" } }, links: { S1: "o/r#1" } });
  assert.deepEqual(await store.getPrCache("wsl"), { prs: { "o/r#2": { status: "open" } }, links: { S1: "o/r#2" } });
  // ファイルの中は {[machine ?? ""]: {prs, links}}
  assert.deepEqual(Object.keys(JSON.parse(b.files.get("prstate.json"))).sort(), ["", "wsl"]);
});

test("[R9-3] PR の保存: 足すときは同じキーを上書きし、ほかのキーは残す", async () => {
  const { createStore } = await importLib("store");
  const store = createStore(memBackend());
  await store.mergePrCache("wsl", { a: 1, b: 2 }, { S1: "a", S2: "b" });
  await store.mergePrCache("wsl", { b: 20, c: 3 }, { S2: "c" });
  assert.deepEqual(await store.getPrCache("wsl"), { prs: { a: 1, b: 20, c: 3 }, links: { S1: "a", S2: "c" } });
});

test("[R9-3] PR の保存: 更新が両方空なら書かない", async () => {
  const { createStore } = await importLib("store");
  const b = memBackend();
  const store = createStore(b);
  await store.mergePrCache("wsl", {}, {});
  assert.equal(b.files.has("prstate.json"), false);
});
