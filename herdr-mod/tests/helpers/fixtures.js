// フィクスチャのパスと session_id の定数、大きなデータの生成関数。
// どのセッションが何のケースかは tests/fixtures/README.md を参照。全データ架空。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const FIXTURES_DIR = path.resolve(HERE, "../fixtures");
export const HOME_A = path.join(FIXTURES_DIR, "home-a");
export const HOME_B = path.join(FIXTURES_DIR, "home-b");
export const HOME_EMPTY = path.join(FIXTURES_DIR, "home-empty");
// 偽の claude を置いたフォルダ。makeLocalExec({ pathPrepend: [FAKE_BIN] }) で使う
export const FAKE_BIN = path.join(FIXTURES_DIR, "bin");

// 「今日」「今週」の絞り込みテストで使う基準時刻（2026-11-16 12:00 JST）
export const NOW_MS = Date.parse("2026-11-16T12:00:00+09:00");

export const PROJECTS = {
  DEMO: "/home/demo/work/demo-repo",
  SAMPLE: "/home/demo/work/sample-app",
  NOTES: "/home/demo/notes",
  CWDONLY: "/home/demo/work/cwdonly-proj",
  QUOTE: "/home/demo/work/it's demo",
  REMOTE: "/home/demo/work/remote-tool",
};

const a = (n) => `a0${n.toString(16).padStart(6, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

// home-a のセッション（README の表と同じ名前）
export const SID = {
  LIST_BASIC: a(0x01), // home-b にも同じ session_id がある
  SESSIONS_ONLY: a(0x02),
  HISTORY_AND_SESSIONS: a(0x03),
  CLEAR_ONLY: a(0x04),
  NO_BODY: a(0x05),
  EMPTY_DISPLAY: a(0x06),
  EMOJI_PREVIEW: a(0x07),
  LONG_PREVIEW: a(0x08),
  MIXED_LINE: a(0x09),
  SEARCH: a(0x10),
  STRUCT_ONLY: a(0x11),
  SPECIAL_CHARS: a(0x12),
  DETAIL: a(0x13),
  NO_CWD: a(0x14),
  QUOTE_PATH: a(0x15),
  SUMMARY_LONG: a(0x16),
  INC_NO_REPLY: a(0x20),
  INC_LEFTOVER: a(0x21),
  INC_CHECKBOX: a(0x22),
  INC_CONFIRM: a(0x23),
  INC_COMPLETION: a(0x24),
  INC_CLOSING_Q: a(0x25),
  INC_MENU: a(0x26),
  INC_DONE_OVERRIDE: a(0x27),
  INC_COURTESY: a(0x28),
  INC_INTERRUPT: a(0x29),
  INC_META_ONLY: a(0x2a),
  INC_NOISE: a(0x2b),
  INC_SHORT_INTENT: a(0x2c),
  INC_WEAK: a(0x2d),
  DONE_CURRENT: a(0x2e),
  DONE_STALE: a(0x2f),
  PR_BRANCH: a(0x30),
  PR_NONE: a(0x31),
  PR_NO_BRANCH: a(0x32),
  // home-b にだけある
  B_ONLY: "b0000001-0000-4000-8000-000000000001",
};

// ─── 大きなデータの生成（リポジトリには置かない） ───

export const BIG_SESSION_ID = "c0000001-0000-4000-8000-000000000001";
export const BIG_PROJECT = "/home/demo/work/big-repo";
export const BIG_KEYWORD = "bigmatch-token";
export const BIG_FIRST_PROMPT = "大きなセッションの最初の依頼: ログ集計を高速化したい";
export const BIG_LAST_AI = "集計処理の前半を高速化しました。残りは次回対応します。";

const KiB = 1024;
const MiB = 1024 * KiB;
const BASE_MS = Date.parse("2026-11-16T00:00:00Z");

function encodeDir(cwd) {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

function lineFor(role, sid, i, text) {
  const ts = new Date(BASE_MS + i * 1000).toISOString();
  const uuid = `d0000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`;
  if (role === "user") {
    return JSON.stringify({
      parentUuid: null, isSidechain: false, type: "user",
      message: { role: "user", content: text },
      uuid, timestamp: ts, cwd: BIG_PROJECT, sessionId: sid, gitBranch: "main",
    });
  }
  return JSON.stringify({
    parentUuid: null, isSidechain: false,
    message: { model: "claude-x", id: `msg_big${i}`, type: "message", role: "assistant", content: [{ type: "text", text }] },
    type: "assistant",
    uuid, timestamp: ts, cwd: BIG_PROJECT, sessionId: sid, gitBranch: "main",
  });
}

function historyLine(sid, display, i) {
  return JSON.stringify({ display, pastedContents: {}, timestamp: BASE_MS + i * 1000, project: BIG_PROJECT, sessionId: sid });
}

/**
 * 大きなホームを os.tmpdir() 配下（tmpRoot）に作り、その絶対パスを返す。後始末は呼び出し側で fs.rmSync する。
 * - sessionBytes > 0: BIG_SESSION_ID のファイルを sessionBytes 以上にする。
 *   1 行目が BIG_FIRST_PROMPT（intent）、最後の assistant 行が BIG_LAST_AI（やり残し表現「残り」を含む）、
 *   間はキーワードを含まないフィラー
 * - matchBytes > 0: keyword を含む assistant 行（約 1 KiB）を、行の合計バイト数が matchBytes 以上になるまで書く。
 *   1 ファイルが matchFileBytes を超えないように複数セッションへ分ける（1 ファイルに集めたいときは大きくする）
 * 生成した内容は <home>/big-manifest.json（.claude の外）に書く: {sessionId, matchSessionIds, matchLines, matchBytes}
 */
export function makeBigHome({
  tmpRoot = os.tmpdir(),
  sessionBytes = 0,
  matchBytes = 0,
  keyword = BIG_KEYWORD,
  matchFileBytes = 2 * MiB,
} = {}) {
  const home = fs.mkdtempSync(path.join(tmpRoot, "claude-resume-big-"));
  const projDir = path.join(home, ".claude", "projects", encodeDir(BIG_PROJECT));
  fs.mkdirSync(projDir, { recursive: true });
  const history = [];
  const manifest = { sessionId: null, matchSessionIds: [], matchLines: 0, matchBytes: 0 };
  let seq = 1;

  if (sessionBytes > 0) {
    const lines = [lineFor("user", BIG_SESSION_ID, seq++, BIG_FIRST_PROMPT)];
    history.push(historyLine(BIG_SESSION_ID, BIG_FIRST_PROMPT, seq));
    let size = Buffer.byteLength(lines[0]) + 1;
    let n = 0;
    while (size < sessionBytes) {
      const role = n % 2 === 0 ? "assistant" : "user";
      const text = `filler ${String(n).padStart(6, "0")} ` + "x".repeat(4000);
      const l = lineFor(role, BIG_SESSION_ID, seq++, text);
      lines.push(l);
      size += Buffer.byteLength(l) + 1;
      n++;
    }
    lines.push(lineFor("user", BIG_SESSION_ID, seq++, "最後の依頼: 集計結果を確認して"));
    history.push(historyLine(BIG_SESSION_ID, "最後の依頼: 集計結果を確認して", seq));
    lines.push(lineFor("assistant", BIG_SESSION_ID, seq++, BIG_LAST_AI));
    fs.writeFileSync(path.join(projDir, `${BIG_SESSION_ID}.jsonl`), lines.join("\n") + "\n");
    manifest.sessionId = BIG_SESSION_ID;
  }

  if (matchBytes > 0) {
    let fileIdx = 0;
    let lines = [];
    let fileSize = 0;
    let sid = null;
    const flush = () => {
      if (lines.length) fs.writeFileSync(path.join(projDir, `${sid}.jsonl`), lines.join("\n") + "\n");
      lines = [];
      fileSize = 0;
    };
    while (manifest.matchBytes < matchBytes) {
      if (sid === null || fileSize >= matchFileBytes) {
        flush();
        fileIdx++;
        sid = `c1${fileIdx.toString(16).padStart(6, "0")}-0000-4000-8000-${fileIdx.toString(16).padStart(12, "0")}`;
        manifest.matchSessionIds.push(sid);
        const first = `一致データ用のセッション ${fileIdx}`;
        const l0 = lineFor("user", sid, seq++, first);
        history.push(historyLine(sid, first, seq));
        lines.push(l0);
        fileSize += Buffer.byteLength(l0) + 1;
      }
      const text = `${keyword} match ${manifest.matchLines} ` + "y".repeat(900);
      const l = lineFor("assistant", sid, seq++, text);
      lines.push(l);
      const bytes = Buffer.byteLength(l) + 1;
      fileSize += bytes;
      manifest.matchBytes += bytes;
      manifest.matchLines++;
    }
    flush();
  }

  fs.writeFileSync(path.join(home, ".claude", "history.jsonl"), history.join("\n") + (history.length ? "\n" : ""));
  fs.writeFileSync(path.join(home, "big-manifest.json"), JSON.stringify(manifest, null, 2));
  return home;
}

// ─── 分割単位（chunkSize）を超える 1 行（spec E-6 の partial 確認用） ───

// テストで渡す分割単位と、それを確実に超える行の大きさ。home-a のほかの出力行は分割単位より十分短い
export const PARTIAL_CHUNK_SIZE = 16 * KiB;
const OVERSIZED_TEXT_BYTES = 64 * KiB;

/**
 * HOME_A を os.tmpdir() 配下に複製し、分割単位を超える 1 行を足したホームの絶対パスを返す。後始末は呼び出し側で fs.rmSync する。
 * - where = "history": history.jsonl の末尾に、どのセッションにも属さない session_id の長い行を足す（一覧の取得で読み飛ばされる）
 * - where = "session": LIST_BASIC の .jsonl の 3 行目の後ろに、長い本文の assistant 行を差し込む
 *   （会話詳細・未完了走査の取得で読み飛ばされる。一覧のマシン側の件数には数えられる）
 * 読み飛ばされる行以外は HOME_A と同じなので、partial 以外の結果は HOME_A と同じになる
 */
export function copyHomeWithOversizedLine(where) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "claude-resume-partial-"));
  fs.cpSync(HOME_A, home, { recursive: true });
  const long = "x".repeat(OVERSIZED_TEXT_BYTES);
  if (where === "history") {
    const line = JSON.stringify({
      display: long, pastedContents: {}, timestamp: Date.parse("2026-11-16T11:00:00+09:00"),
      project: "/home/demo/work/oversized", sessionId: "d0000001-0000-4000-8000-000000000001",
    });
    fs.appendFileSync(path.join(home, ".claude", "history.jsonl"), `${line}\n`);
  } else if (where === "session") {
    const projects = path.join(home, ".claude", "projects");
    const dir = fs.readdirSync(projects).find((d) => fs.existsSync(path.join(projects, d, `${SID.LIST_BASIC}.jsonl`)));
    const file = path.join(projects, dir, `${SID.LIST_BASIC}.jsonl`);
    const lines = fs.readFileSync(file, "utf8").split("\n");
    const line = JSON.stringify({
      type: "assistant", sessionId: SID.LIST_BASIC, timestamp: "2026-11-16T01:00:30.000Z",
      message: { role: "assistant", content: [{ type: "text", text: long }] },
    });
    lines.splice(3, 0, line);
    fs.writeFileSync(file, lines.join("\n"));
  } else {
    throw new Error(`unknown where: ${where}`);
  }
  return home;
}
