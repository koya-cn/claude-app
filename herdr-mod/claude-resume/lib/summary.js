// AI 要約（spec 4.6）。契約: docs/work/herdr-app-resume-mod/design.md「lib/summary.js」
import { pyStrip } from "./jsonl.js";
import { shellCall, classifyExecError } from "./remote.js";

// 先頭 8 ターン + 末尾 5 ターンに絞る（Python 版 build_single_session_summary_prompt と同じ）
const HEAD_TURNS = 8;
const TAIL_TURNS = 5;
const MAX_MESSAGE_CHARS = 500;

// exec の位置引数 1 個あたりの上限（コードポイント数）。
// 1 引数の上限（Linux は 128KiB）に、1 文字 4 バイトでも収まる大きさにする
// 1 回の exec に渡す prompt の文字数（UTF-16）。WSL などのマシンへの exec は Windows 側で hc をコマンドラインで起動し、
// 引数の合計が約 32,000 文字を超えると失敗する（2026-11-20 実機。spec N-8）。引用符の逃がしで倍になっても収まる大きさ
const ARG_CHUNK_CHARS = 10_000;

const CLAUDE_MISSING_MARKER = "claude-resume: claude not found";

// マシン側で動かす固定スクリプト。prompt は位置引数で受け、標準入力に流す。
// exec には標準入力が無いため。値を本体に埋め込まないので、引用符や $(...) は解釈されない
const RUN_CLAUDE_SCRIPT = `command -v claude >/dev/null 2>&1 || { echo "${CLAUDE_MISSING_MARKER}" >&2; exit 127; }
printf '%s' "$@" | claude -p --model claude-haiku-5-5 --no-session-persistence`;

// 長い prompt は、マシン側の一時ファイルに何回かに分けて書き足し、最後にそのファイルを claude の標準入力に渡す。
// 1 回目: 一時ファイルを作って書き、そのパスを返す / 2 回目以降: $1 のファイルに $2 を足す / 最後: 実行して消す
const STAGE_START_SCRIPT = `f=$(mktemp) || exit 1
printf '%s' "$1" > "$f" || { rm -f "$f"; exit 1; }
printf '%s' "$f"`;
const STAGE_APPEND_SCRIPT = `printf '%s' "$2" >> "$1"`;
const RUN_CLAUDE_FILE_SCRIPT = `command -v claude >/dev/null 2>&1 || { rm -f "$1"; echo "${CLAUDE_MISSING_MARKER}" >&2; exit 127; }
claude -p --model claude-haiku-5-5 --no-session-persistence < "$1"
rc=$?
rm -f "$1"
exit $rc`;
const REMOVE_SCRIPT = `rm -f "$1"`;

// messages([role, text][]) を (user, ai|null) のターンにまとめる。user が連続する場合の ai は null
export function groupTurns(messages) {
  const turns = [];
  let i = 0;
  while (i < messages.length) {
    if (messages[i][0] === "user") {
      const userMsg = messages[i];
      let aiMsg = null;
      if (i + 1 < messages.length && messages[i + 1][0] === "assistant") {
        aiMsg = messages[i + 1];
        i += 2;
      } else {
        i += 1;
      }
      turns.push([userMsg, aiMsg]);
    } else {
      i += 1;
    }
  }
  return turns;
}

export function buildSummaryPrompt(messages) {
  const turns = groupTurns(messages);
  let selected;
  let elided;
  if (turns.length <= HEAD_TURNS + TAIL_TURNS) {
    selected = turns.map((t, idx) => [idx + 1, t]);
    elided = false;
  } else {
    const head = [];
    for (let idx = 0; idx < HEAD_TURNS; idx += 1) head.push([idx + 1, turns[idx]]);
    const tail = [];
    for (let idx = 0; idx < TAIL_TURNS; idx += 1) {
      const k = turns.length - TAIL_TURNS + idx;
      tail.push([k + 1, turns[k]]);
    }
    selected = head.concat(tail);
    elided = true;
  }

  const roleLabel = { user: "User", assistant: "AI" };
  const lines = [
    "以下は Claude CLI セッションの会話ログです。",
    "セッション全体を通じて何をしていたかを、主要なトピックが複数ある場合はそれぞれ含めて、",
    "日本語で 3〜5 行の箇条書きに簡潔にまとめてください。",
    "前置きや締めの文は不要、箇条書きのみ出力してください。",
    "",
  ];

  let lastIdx = null;
  for (const [turnIdx, [userMsg, aiMsg]] of selected) {
    if (elided && lastIdx !== null && turnIdx !== lastIdx + 1) lines.push("(中略)");
    lines.push(`── Turn ${turnIdx} ──`);
    for (const msg of [userMsg, aiMsg]) {
      if (!msg) continue;
      const label = Object.hasOwn(roleLabel, msg[0]) ? roleLabel[msg[0]] : msg[0];
      let text = pyStrip(msg[1]);
      // Python の len / スライスに合わせ、コードポイント単位で切る
      const cps = [...text];
      if (cps.length > MAX_MESSAGE_CHARS) text = cps.slice(0, MAX_MESSAGE_CHARS).join("") + "...";
      lines.push(`[${label}] ${text}`);
    }
    lines.push("");
    lastIdx = turnIdx;
  }
  return lines.join("\n");
}

// サロゲートペアを割らずに ARG_CHUNK_CHARS 文字（UTF-16）以下ずつに分ける
function splitPrompt(prompt) {
  const chunks = [];
  let i = 0;
  while (i < prompt.length) {
    let end = Math.min(i + ARG_CHUNK_CHARS, prompt.length);
    const last = prompt.charCodeAt(end - 1);
    if (end < prompt.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    chunks.push(prompt.slice(i, end));
    i = end;
  }
  return chunks.length ? chunks : [""];
}

// 長い prompt をマシン側の一時ファイルに書く。書けなければ throw する（exec の reject はそのまま投げる）
async function stagePrompt(exec, chunks, opts) {
  const first = shellCall(STAGE_START_SCRIPT, [chunks[0]]);
  const r = await exec(first.cmd, first.args, opts);
  const file = String(r.stdout ?? "");
  if (r.code !== 0 || !file) throw new Error(`一時ファイルを作れませんでした (exit ${r.code})`);
  try {
    for (const chunk of chunks.slice(1)) {
      const c = shellCall(STAGE_APPEND_SCRIPT, [file, chunk]);
      const a = await exec(c.cmd, c.args, opts);
      if (a.code !== 0) throw new Error(`一時ファイルに書けませんでした (exit ${a.code})`);
    }
  } catch (err) {
    const rm = shellCall(REMOVE_SCRIPT, [file]);
    await exec(rm.cmd, rm.args, opts).catch(() => {});
    throw err;
  }
  return file;
}

// 文言は Python 版 summarize_with_claude と同じ
export async function runClaude(exec, machine, prompt, { timeoutSec = 60 } = {}) {
  const chunks = splitPrompt(prompt);
  const opts = { on: machine, timeout: timeoutSec * 1000 };
  let r;
  try {
    if (chunks.length === 1) {
      const call = shellCall(RUN_CLAUDE_SCRIPT, chunks);
      r = await exec(call.cmd, call.args, opts);
    } else {
      const file = await stagePrompt(exec, chunks, opts);
      const call = shellCall(RUN_CLAUDE_FILE_SCRIPT, [file]);
      r = await exec(call.cmd, call.args, opts);
    }
  } catch (err) {
    if (classifyExecError(err) === "timeout") {
      return {
        ok: false,
        error: `Claude の応答がタイムアウトしました（${timeoutSec}秒）。候補が多い場合は --strict で件数を絞ってください。`,
      };
    }
    return { ok: false, error: `Claude 呼び出しでエラー: ${err?.message ?? err}` };
  }
  const stderr = String(r.stderr ?? "");
  if (r.code === 127 && stderr.includes(CLAUDE_MISSING_MARKER)) {
    return { ok: false, error: "`claude` コマンドが見つかりません（PATH 未設定の可能性）。Claude CLI を確認してください。" };
  }
  if (r.code !== 0) {
    const err = [...pyStrip(stderr)].slice(0, 300).join("");
    return { ok: false, error: `Claude 実行に失敗しました (exit ${r.code}): ${err}` };
  }
  return { ok: true, text: pyStrip(String(r.stdout ?? "")) };
}

// 要約の保存（localStorage）は画面側の責務。ここでは保存する値の形と、再利用できるかの判定だけを持つ（spec R6-4）。
// 一覧の msg_count はマシン側で数えた概数（spec 差分 3）で、要約に使った本文の数（実数）とずれることがある。
// そのため両方を記録し、会話詳細・カードは実数、一覧のマークは概数で判定する

// 会話詳細・カードでの再表示: 要約に使った本文の数（実数）が変わっていなければ再利用できる
export function isSummaryFresh(entry, msgCount) {
  return entry?.message_count === msgCount;
}

// 一覧の要約済みマーク: 保存時に一覧の概数を記録していて、それが今の一覧の値と同じときだけ付ける
export function isSummaryMarkedInList(entry, listMsgCount) {
  return Number.isInteger(entry?.list_msg_count) && entry.list_msg_count === listMsgCount;
}

// 保存する値。行が欠けた本文（partial）で作った要約は、完全なものとして再表示しないよう保存しない（spec E-6）
export function makeSummaryEntry({ summary, messageCount, listMsgCount, generatedAt, partial }) {
  if (partial) return null;
  return {
    summary,
    message_count: messageCount,
    list_msg_count: Number.isInteger(listMsgCount) ? listMsgCount : null,
    generated_at: generatedAt,
  };
}
