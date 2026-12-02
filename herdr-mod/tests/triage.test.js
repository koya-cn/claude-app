// AI トリアージ（spec 4.8、test-plan 42〜45）。契約: docs/work/herdr-app-resume-mod/design.md「lib/triage.js」
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importLib } from "./helpers/lib.js";
import { oracle, hasPython } from "./helpers/oracle.js";
import { makeLocalExec, recordExec } from "./helpers/local-exec.js";
import { HOME_A, HOME_B, FAKE_BIN, NOW_MS } from "./helpers/fixtures.js";

const skip = !hasPython() && "python3 が無い";
const optsA = { home: HOME_A };

function stripMachine({ machine, ...rest }) {
  return rest;
}

// JS 側の候補は machine を持つ。2 台にまたがる形にする
function withMachine(cands) {
  return cands.map((c, i) => ({ ...c, machine: i % 2 ? "machine-b" : null }));
}

async function candidatesA(strict = false) {
  return oracle("scan_incomplete", { strict }, optsA);
}

// ─── 42 プロンプト（対照） ───

for (const strict of [false, true]) {
  test(`[T42] トリアージのプロンプト: home-a の候補（strict=${strict}）で Python 版と一致する`, { skip }, async () => {
    const { buildTriagePrompt } = await importLib("triage");
    const cands = await candidatesA(strict);
    const expected = await oracle("triage_prompt", { candidates: cands }, optsA);
    assert.equal(buildTriagePrompt(withMachine(cands)), expected);
  });
}

test("[T42] トリアージのプロンプト: 候補 0 件、tier の無い候補、改行と 300 文字超の末尾 AI 発話で Python 版と一致する", { skip }, async () => {
  const { buildTriagePrompt } = await importLib("triage");
  const synthetic = [{
    session_id: "e0000001-0000-4000-8000-000000000001",
    project: "/home/demo/work/demo-repo",
    project_name: "demo-repo",
    session_name: "(名前なし)",
    last_ts: NOW_MS,
    signals: ["やり残し表現: 残り", "未対応のチェックリスト項目あり"],
    evidence: [],
    strength: 4,
    last_ai: "  1 行目\n2 行目\n" + "あ🎉".repeat(200) + "\n末尾  ",
    intent: "架空の依頼: 集計処理を見直したい",
  }];
  for (const cands of [[], synthetic]) {
    const expected = await oracle("triage_prompt", { candidates: cands }, optsA);
    assert.equal(buildTriagePrompt(withMachine(cands)), expected, `${cands.length} 件`);
  }
});

// ─── 43 出力の解析（対照） ───

const PARSE_CASES = [
  ["コードフェンス付き", (n) => "```json\n" + JSON.stringify([
    { n: 1, cat: "A", note: "続きの実装" }, { n: 2, cat: "B", note: "PR 作成" },
  ]) + "\n```"],
  ["言語名なしのコードフェンス", () => '```\n[{"n": 3, "cat": "C", "note": "調査のみ"}]\n```'],
  ["前置き文と後書き付き", () => '以下が結果です。\n[{"n": 2, "cat": "C", "note": "  調査のみ  "}]\n以上です。'],
  ["範囲外の番号", (n) => JSON.stringify([
    { n: 0, cat: "A", note: "0" }, { n: n + 1, cat: "A", note: "範囲外" }, { n: -1, cat: "B", note: "負" },
    { n: 1, cat: "A", note: "範囲内" }, { n: n, cat: "B", note: "最後" },
  ])],
  ["A/B/C 以外のカテゴリ", () => JSON.stringify([
    { n: 1, cat: "D", note: "x" }, { n: 2, cat: "", note: "y" }, { n: 3, note: "cat なし" }, { n: 4, cat: "AB", note: "z" },
  ])],
  ["小文字・前後に空白のあるカテゴリ", () => JSON.stringify([{ n: 1, cat: "a", note: "a" }, { n: 2, cat: " b ", note: "b" }, { n: 3, cat: "c" }])],
  ["番号が文字列・数値でない・要素がオブジェクトでない", () => JSON.stringify([
    { n: "2", cat: "A", note: "文字列の番号" }, { n: "x", cat: "A" }, { cat: "A" }, 1, "s", null,
  ])],
  ["配列でない（オブジェクト）", () => '{"n": 1, "cat": "A", "note": "x"}'],
  ["配列でない（括弧の無い文）", () => "該当するセッションはありません。"],
  ["配列でない（オブジェクト内の数値配列）", () => '{"items": [1, 2]}'],
  ["壊れた JSON", () => '[{"n": 1, "cat": "A",]'],
  ["閉じ括弧が開き括弧より前", () => '] 先に閉じて [ あとで開く'],
  ["空の配列", () => "[]"],
  ["空文字列", () => ""],
];

for (const [label, makeRaw] of PARSE_CASES) {
  test(`[T43] parseTriageItems: ${label}の出力が Python 版と一致する`, { skip }, async () => {
    const { parseTriageItems } = await importLib("triage");
    const cands = await candidatesA(false);
    assert.ok(cands.length >= 4, "フィクスチャの前提");
    const raw = makeRaw(cands.length);
    const expected = await oracle("parse_triage", { raw, candidates: cands }, optsA);
    const got = parseTriageItems(raw, withMachine(cands));
    assert.deepEqual(got === null ? null : got.map(stripMachine), expected);
  });
}

test("[T43] parseTriageItems: raw が null なら Python 版と同じく null", { skip }, async () => {
  const { parseTriageItems } = await importLib("triage");
  const cands = await candidatesA(false);
  const expected = await oracle("parse_triage", { raw: null, candidates: cands }, optsA);
  assert.equal(expected, null);
  assert.equal(parseTriageItems(null, withMachine(cands)), null);
});

// ─── 44 timeout（単体） ───

test("[T44] triageTimeoutSec: 90 + 2 × 候補数 秒", async () => {
  const { triageTimeoutSec } = await importLib("triage");
  assert.equal(triageTimeoutSec(0), 90);
  assert.equal(triageTimeoutSec(1), 92);
  assert.equal(triageTimeoutSec(21), 132);
  assert.equal(triageTimeoutSec(100), 290);
});

// ─── 45 実行マシンの選び方（単体） ───

// process.env を一時的に書き換える。local-exec は呼び出し時の process.env を子に渡す
async function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// 本物の claude が見つからない PATH（claude を含むフォルダを抜く）
function pathWithoutClaude() {
  return (process.env.PATH ?? "")
    .split(":")
    .filter((d) => d && !fs.existsSync(path.join(d, "claude")))
    .join(":");
}

const MACHINES = {
  "": { home: HOME_A, kind: "ok" },
  "machine-a": { home: HOME_A, kind: "ok" },
  "machine-b": { home: HOME_B, kind: "ok" },
  "machine-c": { home: HOME_B, kind: "ok" },
};

// claudeOn に入れたマシン（null はこの PC）にだけ偽の claude がある exec
function execWithClaudeOn(claudeOn) {
  const withClaude = makeLocalExec({ machines: MACHINES, pathPrepend: [FAKE_BIN] });
  const without = makeLocalExec({ machines: MACHINES });
  const has = new Set(claudeOn.map((m) => m ?? ""));
  return recordExec((cmd, args, opts = {}) => (has.has(opts.on ?? "") ? withClaude : without)(cmd, args, opts));
}

async function pick(statuses, claudeOn) {
  const { pickClaudeMachine } = await importLib("triage");
  return withEnv({ PATH: pathWithoutClaude() }, async () => {
    const rec = execWithClaudeOn(claudeOn);
    const machine = await pickClaudeMachine(rec.exec, statuses);
    return { machine, calls: rec.calls };
  });
}

test("[T45] pickClaudeMachine: 最初の対象マシンに claude があればそのマシンを使う", async () => {
  const statuses = [{ name: "machine-a", status: "ok" }, { name: "machine-b", status: "ok" }];
  const { machine } = await pick(statuses, ["machine-a", "machine-b"]);
  assert.equal(machine, "machine-a");
});

test("[T45] pickClaudeMachine: 最初の対象マシンに claude が無ければ次のマシンを使う", async () => {
  const statuses = [{ name: "machine-a", status: "ok" }, { name: "machine-b", status: "ok" }, { name: "machine-c", status: "ok" }];
  const { machine } = await pick(statuses, ["machine-b", "machine-c"]);
  assert.equal(machine, "machine-b");
});

test("[T45] pickClaudeMachine: この PC（null）が選ばれたときは undefined ではなく null を返す", async () => {
  const statuses = [{ name: null, status: "ok" }, { name: "machine-b", status: "ok" }];
  const { machine } = await pick(statuses, [null, "machine-b"]);
  assert.equal(machine, null);
});

test("[T45] pickClaudeMachine: ok でないマシンは調べず、どのマシンにも claude が無ければ undefined", async () => {
  const statuses = [
    { name: "machine-a", status: "unreachable" },
    { name: "machine-b", status: "unsupported" },
    { name: "machine-c", status: "ok" },
    { name: null, status: "ok" },
  ];
  // machine-a・machine-b には claude があるが、ok でないので使わない
  const { machine, calls } = await pick(statuses, ["machine-a", "machine-b"]);
  assert.equal(machine, undefined);
  for (const c of calls) assert.ok(["machine-c", null, undefined].includes(c.opts.on), `ok でないマシン ${c.opts.on} を調べた`);
});
