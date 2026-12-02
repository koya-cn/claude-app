// AI 要約（spec 4.6、test-plan 31〜34）。契約: docs/work/herdr-app-resume-mod/design.md「lib/summary.js」
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { importLib } from "./helpers/lib.js";
import { oracle, hasPython } from "./helpers/oracle.js";
import { makeLocalExec, recordExec } from "./helpers/local-exec.js";
import { HOME_A, HOME_B, FAKE_BIN, SID } from "./helpers/fixtures.js";

const skip = !hasPython() && "python3 が無い";
const optsA = { home: HOME_A };

// Python 版 summarize_with_claude の argv（先頭の claude 本体を除く）
const CLAUDE_ARGV = ["-p", "--model", "claude-haiku-5-5", "--no-session-persistence"];
// 位置引数 1 個あたりの上限（コードポイント数）
const CHUNK_LIMIT = 32_000;

async function messagesOf(sid) {
  return (await oracle("detail", { session_id: sid }, optsA)).messages;
}

// process.env を一時的に書き換える。local-exec は呼び出し時の process.env を子に渡す
async function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = String(v);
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

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "claude-resume-summary-"));
}

// claude を起動した exec 呼び出し（位置引数に prompt が入っているもの）を探す
function claudeCall(calls, prompt) {
  return calls.find((c) => c.args.slice(3).join("").includes(prompt));
}

function turns(n, { unansweredAt = -1 } = {}) {
  const msgs = [];
  for (let i = 1; i <= n; i++) {
    msgs.push(["user", `質問 ${i}: 手順を確認したい`]);
    if (i !== unansweredAt) msgs.push(["assistant", `回答 ${i}: 手順はこうです`]);
  }
  return msgs;
}

// ─── 31 プロンプト（対照） ───

test("[T31] 要約プロンプト: 13 ターン以下のセッション（LIST_BASIC）が Python 版と一致する", { skip }, async () => {
  const { buildSummaryPrompt } = await importLib("summary");
  const messages = await messagesOf(SID.LIST_BASIC);
  const expected = await oracle("summary_prompt", { messages }, optsA);
  assert.equal(buildSummaryPrompt(messages), expected);
});

test("[T31] 要約プロンプト: 14 ターン以上で 500 文字超の発話を含むセッション（SUMMARY_LONG）が Python 版と一致する", { skip }, async () => {
  const { buildSummaryPrompt } = await importLib("summary");
  const messages = await messagesOf(SID.SUMMARY_LONG);
  const expected = await oracle("summary_prompt", { messages }, optsA);
  // フィクスチャが中略と切り詰めの両方を通ることの前提確認
  assert.ok(expected.includes("(中略)"));
  assert.ok(expected.includes("..."));
  assert.equal(buildSummaryPrompt(messages), expected);
});

test("[T31] 要約プロンプト: ターン数の境界（0・1・13・14 ターン）と未応答のターンが Python 版と一致する", { skip }, async () => {
  const { buildSummaryPrompt } = await importLib("summary");
  const cases = [
    [],
    turns(1),
    turns(13),
    turns(14),
    turns(14, { unansweredAt: 9 }),
    // 先頭が assistant、user が連続する並び（_group_turns の読み飛ばし）
    [["assistant", "先頭の AI 発話"], ["user", "依頼 A"], ["user", "依頼 B"], ["assistant", "回答 B"]],
  ];
  for (const messages of cases) {
    const expected = await oracle("summary_prompt", { messages }, optsA);
    assert.equal(buildSummaryPrompt(messages), expected, `${messages.length} messages`);
  }
});

test("[T31] 要約プロンプト: 500 文字の切り詰めがコードポイント単位で Python 版と一致する（絵文字・結合文字・前後の空白）", { skip }, async () => {
  const { buildSummaryPrompt } = await importLib("summary");
  const messages = [
    ["user", "　 " + "🎉".repeat(499) + "あいう \n"],
    ["assistant", "が".repeat(300)],
    ["user", "👨‍👩‍👧".repeat(120)],
    ["assistant", "é".repeat(250) + "末尾"],
  ];
  const expected = await oracle("summary_prompt", { messages }, optsA);
  assert.equal(buildSummaryPrompt(messages), expected);
});

// ─── 32 claude の呼び方（単体） ───

test("[T32] runClaude: claude の引数・標準入力・timeout 60 秒・実行マシンが Python 版と同じ", async () => {
  const { runClaude } = await importLib("summary");
  const dir = tmpDir();
  const argsFile = path.join(dir, "args.txt");
  try {
    await withEnv({ FAKE_CLAUDE_ARGS_FILE: argsFile, FAKE_CLAUDE_EXIT: undefined, FAKE_CLAUDE_SLEEP: undefined }, async () => {
      // この PC は届かないマシンにして、セッションのあるマシン（machine-b）で動くことを確かめる
      const rec = recordExec(makeLocalExec({
        machines: { "": { home: null, kind: "unreachable" }, "machine-b": { home: HOME_B, kind: "ok" } },
        pathPrepend: [FAKE_BIN],
      }));
      const prompt = "要約してください\n- \"double\" 'single' $(echo injected) `uname` %s %d \\ *.txt\n最後の行";
      const result = await runClaude(rec.exec, "machine-b", prompt, { timeoutSec: 60 });

      assert.deepEqual(result, { ok: true, text: "FAKE-CLAUDE:" + prompt });
      const argv = fs.readFileSync(argsFile, "utf8").split("\n").slice(0, -1);
      assert.deepEqual(argv, CLAUDE_ARGV);

      assert.ok(rec.calls.length >= 1);
      for (const c of rec.calls) assert.equal(c.opts.on, "machine-b");
      const call = claudeCall(rec.calls, prompt);
      assert.ok(call, "prompt が位置引数で渡されていない");
      assert.equal(call.cmd, "sh");
      assert.equal(call.args[0], "-c");
      assert.ok(!call.args[1].includes(prompt), "prompt がスクリプト本体に埋め込まれている");
      assert.equal(call.opts.timeout, 60_000);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// WSL などのマシンへの exec は、Windows 側で hc をコマンドラインで起動する。引数の合計が約 32,000 文字を超えると
// 「ファイル名または拡張子が長すぎます。(os error 206)」で失敗する（2026-11-20 実機。spec N-8）。
// 引用符の逃がしで膨らんでも収まるよう、1 回の exec の引数は合計 24,000 文字（UTF-16）以下にする
const ARGS_BUDGET = 24_000;
const argsChars = (c) => c.args.reduce((n, a) => n + a.length, 0);

test("[T32・N-8] runClaude: 長い prompt（200KB 超）は、どの exec も引数の合計が上限以下で、内容が欠けずに標準入力へ届き、一時ファイルを残さない", async () => {
  const { runClaude } = await importLib("summary");
  // 分割の境目でサロゲートペアが割れうる位置に絵文字を置く
  const body = Array.from({ length: 12_000 }, (_, i) => `${i}:あ🎉が '"$\\%s\n`).join("");
  const prompt = "x".repeat(CHUNK_LIMIT - 1) + "🎉" + body + "END";
  assert.ok(Buffer.byteLength(prompt) > 200 * 1024);
  const tmp = tmpDir();
  try {
    await withEnv({ FAKE_CLAUDE_ARGS_FILE: undefined, FAKE_CLAUDE_EXIT: undefined, FAKE_CLAUDE_SLEEP: undefined, TMPDIR: tmp }, async () => {
      const rec = recordExec(makeLocalExec({
        machines: { "": { home: HOME_A, kind: "ok" } },
        pathPrepend: [FAKE_BIN],
      }));
      const result = await runClaude(rec.exec, null, prompt, { timeoutSec: 60 });
      assert.equal(result.ok, true);
      assert.equal(result.text, "FAKE-CLAUDE:" + prompt);
      assert.ok(rec.calls.length >= 2, "分けて渡していない");
      for (const c of rec.calls) {
        assert.ok(argsChars(c) <= ARGS_BUDGET, `1 回の exec の引数が ${argsChars(c)} 文字`);
        assert.ok(!c.args[1].includes(prompt.slice(0, 100)), "prompt がスクリプト本体に埋め込まれている");
      }
    });
    assert.deepEqual(fs.readdirSync(tmp), [], "一時ファイルが残っている");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("[T33・N-8] runClaude: 長い prompt でも、claude が無い・終了コードが 0 以外のときは Python 版と同じ文言になり、一時ファイルを残さない", async () => {
  const { runClaude } = await importLib("summary");
  const prompt = "長い依頼。".repeat(10_000);
  const tmp = tmpDir();
  try {
    // claude が無い
    await withEnv({ PATH: pathWithoutClaude(), TMPDIR: tmp }, async () => {
      const exec = makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" } } });
      const r = await runClaude(exec, null, prompt, { timeoutSec: 60 });
      assert.deepEqual(r, { ok: false, error: "`claude` コマンドが見つかりません（PATH 未設定の可能性）。Claude CLI を確認してください。" });
    });
    // 終了コードが 0 以外
    await withEnv({ FAKE_CLAUDE_ARGS_FILE: undefined, FAKE_CLAUDE_EXIT: "3", FAKE_CLAUDE_SLEEP: undefined, TMPDIR: tmp }, async () => {
      const exec = makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" } }, pathPrepend: [FAKE_BIN] });
      const r = await runClaude(exec, null, prompt, { timeoutSec: 60 });
      assert.deepEqual(r, { ok: false, error: "Claude 実行に失敗しました (exit 3): fake failure" });
    });
    assert.deepEqual(fs.readdirSync(tmp), [], "一時ファイルが残っている");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ─── 33 エラー文言（単体。期待値は Python 版の文字列） ───

test("[T33] runClaude: claude が無いマシンでは Python 版と同じ文言のエラーになる", { skip }, async () => {
  const { runClaude } = await importLib("summary");
  const expected = (await oracle("summary_error", { kind: "missing" }, optsA)).error;
  await withEnv({ PATH: pathWithoutClaude() }, async () => {
    const exec = makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" } } });
    const result = await runClaude(exec, null, "要約して", { timeoutSec: 60 });
    assert.deepEqual(result, { ok: false, error: expected });
  });
});

test("[T33] runClaude: 終了コードが 0 以外なら Python 版と同じ文言のエラーになる", { skip }, async () => {
  const { runClaude } = await importLib("summary");
  // 偽の claude は stderr に "fake failure" を出す
  const expected = (await oracle("summary_error", { kind: "exit", rc: 3, stderr: "fake failure\n" }, optsA)).error;
  await withEnv({ FAKE_CLAUDE_EXIT: "3", FAKE_CLAUDE_SLEEP: undefined, FAKE_CLAUDE_ARGS_FILE: undefined }, async () => {
    const exec = makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" } }, pathPrepend: [FAKE_BIN] });
    const result = await runClaude(exec, null, "要約して", { timeoutSec: 60 });
    assert.deepEqual(result, { ok: false, error: expected });
  });
});

test("[T33] runClaude: exec の timeout で止まったら Python 版と同じ文言のエラーになる", { skip }, async () => {
  const { runClaude } = await importLib("summary");
  const expected = (await oracle("summary_error", { kind: "timeout", timeout: 1 }, optsA)).error;
  await withEnv({ FAKE_CLAUDE_SLEEP: "3", FAKE_CLAUDE_EXIT: undefined, FAKE_CLAUDE_ARGS_FILE: undefined }, async () => {
    const rec = recordExec(makeLocalExec({ machines: { "": { home: HOME_A, kind: "ok" } }, pathPrepend: [FAKE_BIN] }));
    const result = await runClaude(rec.exec, null, "要約して", { timeoutSec: 1 });
    assert.deepEqual(result, { ok: false, error: expected });
    assert.equal(claudeCall(rec.calls, "要約して").opts.timeout, 1_000);
  });
});

// ─── 34 要約の有効判定（単体） ───

test("[T34] isSummaryFresh: メッセージ数が同じなら有効、変われば無効", async () => {
  const { isSummaryFresh } = await importLib("summary");
  // LIST_BASIC のメッセージ数（6）を例に使う
  const entry = { summary: "- 一覧画面の不具合を調べた", message_count: 6, generated_at: "2026-11-16T03:00:00.000Z" };
  assert.equal(isSummaryFresh(entry, 6), true);
  assert.equal(isSummaryFresh(entry, 7), false);
  assert.equal(isSummaryFresh(entry, 5), false);
});

test("[T34] isSummaryFresh: 保存が無い・message_count が無い・型が違うときは無効", async () => {
  const { isSummaryFresh } = await importLib("summary");
  assert.equal(isSummaryFresh(undefined, 6), false);
  assert.equal(isSummaryFresh(null, 6), false);
  assert.equal(isSummaryFresh({ summary: "- 要約" }, 6), false);
  assert.equal(isSummaryFresh({ summary: "- 要約", message_count: "6" }, 6), false);
});

// ─── R6-4 要約の保存の形と、一覧のマーク（概数）・詳細の再表示（実数）の判定 ───

const GEN_AT = "2026-11-18T03:00:00.000Z";

test("[R6-4] makeSummaryEntry: 実数・一覧の概数・生成時刻をまとめた保存用の値を返す", async () => {
  const { makeSummaryEntry } = await importLib("summary");
  assert.deepEqual(
    makeSummaryEntry({ summary: "- 要約", messageCount: 6, listMsgCount: 5, generatedAt: GEN_AT, partial: false }),
    { summary: "- 要約", message_count: 6, list_msg_count: 5, generated_at: GEN_AT },
  );
});

test("[R6-4] makeSummaryEntry: 一覧の概数が無いとき（検索結果から開いた詳細など）は list_msg_count を null にする", async () => {
  const { makeSummaryEntry } = await importLib("summary");
  for (const listMsgCount of [undefined, null, "5", Number.NaN]) {
    const e = makeSummaryEntry({ summary: "- 要約", messageCount: 6, listMsgCount, generatedAt: GEN_AT, partial: false });
    assert.equal(e.list_msg_count, null, String(listMsgCount));
    assert.equal(e.message_count, 6);
  }
});

test("[R6-4] makeSummaryEntry: 行が欠けた本文（partial）で作った要約は保存しない（null を返す）", async () => {
  const { makeSummaryEntry } = await importLib("summary");
  assert.equal(makeSummaryEntry({ summary: "- 要約", messageCount: 6, listMsgCount: 5, generatedAt: GEN_AT, partial: true }), null);
});

test("[R6-4] isSummaryMarkedInList: 一覧の概数が保存時と同じときだけ要約済みのマークを付ける", async () => {
  const { isSummaryMarkedInList } = await importLib("summary");
  const entry = { summary: "- 要約", message_count: 6, list_msg_count: 5, generated_at: GEN_AT };
  assert.equal(isSummaryMarkedInList(entry, 5), true);
  assert.equal(isSummaryMarkedInList(entry, 6), false, "実数と同じでも、概数が違えば付けない");
  assert.equal(isSummaryMarkedInList(entry, 4), false);
});

test("[R6-4] isSummaryMarkedInList: 概数を記録していない・保存が無い・型が違うときは付けない", async () => {
  const { isSummaryMarkedInList } = await importLib("summary");
  const base = { summary: "- 要約", message_count: 6, generated_at: GEN_AT };
  assert.equal(isSummaryMarkedInList({ ...base, list_msg_count: null }, 6), false);
  assert.equal(isSummaryMarkedInList(base, 6), false, "list_msg_count が無い（以前の形）");
  assert.equal(isSummaryMarkedInList({ ...base, list_msg_count: "5" }, 5), false);
  assert.equal(isSummaryMarkedInList(undefined, 5), false);
  assert.equal(isSummaryMarkedInList(null, 5), false);
});

test("[R6-4] 詳細の再表示（isSummaryFresh）は実数だけで判定し、一覧の概数には左右されない", async () => {
  const { isSummaryFresh, makeSummaryEntry } = await importLib("summary");
  const withList = makeSummaryEntry({ summary: "- 要約", messageCount: 6, listMsgCount: 5, generatedAt: GEN_AT, partial: false });
  const noList = makeSummaryEntry({ summary: "- 要約", messageCount: 6, listMsgCount: null, generatedAt: GEN_AT, partial: false });
  for (const e of [withList, noList]) {
    assert.equal(isSummaryFresh(e, 6), true);
    assert.equal(isSummaryFresh(e, 5), false);
  }
});
