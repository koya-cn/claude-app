// JSONL の 1 行（Claude Code の会話ログ）から、一覧・検索・詳細で使う値を取り出す。
// 振る舞いの正は Python 版 claude-resume.py。Python の str() / strip() / json.dumps() と
// 結果をそろえるため、JS の標準関数をそのまま使わず、同じ規則の小さな関数を自前で持つ。
// mod 実行環境（gpui-kit）でも動くよう、Node 組み込みや Unicode プロパティ正規表現（\p{}）は使わない。

import { toPacer } from "./pace.js";

// Python の str.isspace() が真になる文字。JS の trim() は U+FEFF を落とし U+001C〜U+001F と U+0085 を
// 落とさないため、そのままでは Python の strip() と結果がずれる
const PY_SPACE = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
]);

// 引数なしの Python str.strip() と同じ。後続モジュール（未完了検出など）も Python の strip() を移すときに使う
export function pyStrip(s) {
  let start = 0;
  let end = s.length;
  while (start < end && PY_SPACE.has(s.charCodeAt(start))) start += 1;
  while (end > start && PY_SPACE.has(s.charCodeAt(end - 1))) end -= 1;
  return s.slice(start, end);
}

// 以下の isDict / getOr / pyTruthy / pyInt は、Python の値の扱いを移すときに lib の各モジュールが共通で使う

export function isDict(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// Python では dict.get(key, default) が「キーが無いとき」だけ既定値を返す（値が null なら None を返す）
export function getOr(obj, key, fallback) {
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : fallback;
}

// Python の真偽値（空の list / dict / 文字列、0、None は偽）。JSON から来る値を対象にする
export function pyTruthy(v) {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

// Python の int(v)。変換できなければ null（Python 版の TypeError / ValueError を握りつぶす箇所に合わせる）
export function pyInt(v) {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") return Number.isFinite(v) ? Math.trunc(v) : null;
  if (typeof v !== "string") return null;
  const s = pyStrip(v);
  return /^[+-]?[0-9]+(?:_[0-9]+)*$/.test(s) ? Number(s.replaceAll("_", "")) : null;
}

// Python の float の repr。指数表記に切り替わる範囲（1e-4 未満、1e16 以上）と、指数の書き方（e-05）が JS と違う。
// JSON を JS で読むと 1 と 1.0 の区別が消えるため、整数値は int として扱う（1.0 は "1" になる）
function pyNumber(n) {
  if (Number.isNaN(n)) return "nan";
  if (n === Infinity) return "inf";
  if (n === -Infinity) return "-inf";
  if (Number.isInteger(n) && Math.abs(n) < 1e21) return String(n);
  const [mantissa, expText] = n.toExponential().split("e");
  const exp = Number(expText);
  if (exp >= -4 && exp < 16) return String(n);
  const sign = exp < 0 ? "-" : "+";
  return `${mantissa}e${sign}${String(Math.abs(exp)).padStart(2, "0")}`;
}

// Python の repr(str) で \x / \u にされる文字の近似。Unicode カテゴリ（Cc・Cf・Zs など）を引けないため、
// 実際に出てきそうな範囲だけを並べている
function isNonPrintable(cp) {
  return (
    cp < 0x20 ||
    (cp >= 0x7f && cp <= 0xa0) ||
    cp === 0xad ||
    cp === 0x1680 ||
    (cp >= 0x2000 && cp <= 0x200f) ||
    (cp >= 0x2028 && cp <= 0x202f) ||
    (cp >= 0x205f && cp <= 0x206f) ||
    cp === 0x3000 ||
    (cp >= 0xd800 && cp <= 0xf8ff) ||
    cp === 0xfeff ||
    (cp >= 0xfff9 && cp <= 0xfffb)
  );
}

function pyStrRepr(s) {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (ch === "\\") out += "\\\\";
    else if (ch === quote) out += `\\${quote}`;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (isNonPrintable(cp)) {
      const hex = cp.toString(16);
      if (cp < 0x100) out += `\\x${hex.padStart(2, "0")}`;
      else if (cp < 0x10000) out += `\\u${hex.padStart(4, "0")}`;
      else out += `\\U${hex.padStart(8, "0")}`;
    } else out += ch;
  }
  return out + quote;
}

// Python の repr()。str(dict) や str(list) の結果を合わせるために使う
function pyRepr(v) {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (typeof v === "number") return pyNumber(v);
  if (typeof v === "string") return pyStrRepr(v);
  if (Array.isArray(v)) return `[${v.map(pyRepr).join(", ")}]`;
  return `{${Object.keys(v).map((k) => `${pyStrRepr(k)}: ${pyRepr(v[k])}`).join(", ")}}`;
}

// Python の str()。undefined は「キーが無いので dict.get() が None を返した」場合として扱う
function pyStr(v) {
  return typeof v === "string" ? v : pyRepr(v);
}

// Python の json.dumps(v, ensure_ascii=False)。区切りが ", " と ": " なので JSON.stringify とは違う。
// 文字列のエスケープ規則は JSON.stringify と同じ（制御文字・" ・\ だけを逃がす）なので流用する
function pyJsonDumps(v) {
  if (v === null || v === undefined) return "null";
  if (v === true) return "true";
  if (v === false) return "false";
  if (typeof v === "number") return pyNumber(v);
  if (typeof v === "string") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(pyJsonDumps).join(", ")}]`;
  return `{${Object.keys(v).map((k) => `${JSON.stringify(k)}: ${pyJsonDumps(v[k])}`).join(", ")}}`;
}

// text ブロックの "text"。Python 版は文字列以外だと join で例外になり処理全体が止まるが、
// mod では 1 行のために全体を止めないよう空文字として扱う
function blockText(block) {
  const t = getOr(block, "text", "");
  return typeof t === "string" ? t : "";
}

// Python の `for line in f`（テキストモード）は \r\n と単独の \r も行末として扱うので、それに合わせて分ける
// 正規表現での分割は、Herdr.app の QuickJS では数 MB の文字列で 0.5 秒を超えるため、文字列の split で分ける（spec N-7）。
// "\n" で分けたあと、"\r\n" の名残（"\n" の直前の "\r" 1 つ）を落とし、残りの "\r" でさらに分ける
function splitLines(text) {
  const out = [];
  const parts = text.split("\n");
  parts.forEach((part, i) => {
    if (!part.includes("\r")) {
      out.push(part);
      return;
    }
    // 次に "\n" が続く部分（最後以外）の末尾の "\r" は "\r\n" の一部
    const body = i < parts.length - 1 && part.endsWith("\r") ? part.slice(0, -1) : part;
    for (const p of body.split("\r")) out.push(p);
  });
  return out;
}

// 1 行分。読めた行は out に足す
function parseLineInto(raw, out) {
  const line = pyStrip(raw);
  if (!line.startsWith("{")) return;
  try {
    out.push(JSON.parse(line));
  } catch {
    // 壊れた行は読み飛ばす（Python 版の json.JSONDecodeError と同じ扱い）
  }
}

export function parseJsonl(text) {
  const out = [];
  for (const raw of splitLines(text)) parseLineInto(raw, out);
  return out;
}

// parseJsonl と同じ結果。1 行ごとに区切りを確かめる（spec N-7。pause は lib/pace.js の契約）
export async function parseJsonlAsync(text, pause) {
  const pace = toPacer(pause);
  const out = [];
  for (const raw of splitLines(text)) {
    await pace();
    parseLineInto(raw, out);
  }
  return out;
}

// load_session_messages の 1 行分。content が文字列以外・配列以外のときは Python と同じく str() したものを本文にする
export function messageOf(entry) {
  if (!isDict(entry)) return null;
  const msg = getOr(entry, "message", {});
  // Python 版は message が dict 以外だと例外で止まる。mod では本文なしとして扱う
  if (!isDict(msg) || Object.keys(msg).length === 0) return null;
  const role = msg.role;
  const content = getOr(msg, "content", "");
  let text;
  if (Array.isArray(content)) {
    text = content.filter((c) => isDict(c) && c.type === "text").map(blockText).join("\n");
  } else {
    text = pyStr(content);
  }
  text = pyStrip(text);
  if ((role === "user" || role === "assistant") && text) return { role, text };
  return null;
}

// fuzzy_search_prompts の 1 行分。役割は type を優先して決め、本文は text ブロックを " " で連結する（trim しない）。
// 役割が決まらない行だけ null。本文が空でも返す（一致判定は呼び出し側）
export function searchTextOf(entry) {
  if (!isDict(entry)) return null;
  const msg = entry.message;
  let role = null;
  if (entry.type === "user" || (isDict(msg) && msg.role === "user")) role = "user";
  else if (entry.type === "assistant" || (isDict(msg) && msg.role === "assistant")) role = "assistant";
  if (!role) return null;

  let text = "";
  if (isDict(msg) && Object.prototype.hasOwnProperty.call(msg, "content")) {
    const raw = msg.content;
    if (typeof raw === "string") text = raw;
    else if (Array.isArray(raw)) text = raw.filter((c) => isDict(c) && c.type === "text").map(blockText).join(" ");
  }
  return {
    role,
    text,
    session_id: getOr(entry, "sessionId", null),
    cwd: getOr(entry, "cwd", ""),
    timestamp: getOr(entry, "timestamp", ""),
  };
}

// 検索用の追加機能。役割の決め方は searchTextOf と同じにし、本文と同じ行の tool_use を拾う。
// name と text の作り方は load_session_detail の tool_use 項目と同じ
export function toolUsesOf(entry) {
  const st = searchTextOf(entry);
  if (!st || st.role !== "assistant") return [];
  const content = isDict(entry.message) ? entry.message.content : undefined;
  if (!Array.isArray(content)) return [];
  const out = [];
  for (const block of content) {
    if (!isDict(block) || block.type !== "tool_use") continue;
    const name = getOr(block, "name", "tool");
    out.push({ name, text: stringifyToolInput(name, block.input) });
  }
  return out;
}

const TOOL_INPUT_KEYS = ["command", "file_path", "path", "pattern", "query", "url"];

// _stringify_tool_input。input が無い（undefined）ときは Python の block.get('input') と同じく "None"
export function stringifyToolInput(name, input) {
  if (!isDict(input)) return pyStr(input);
  for (const key of TOOL_INPUT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(input, key) && typeof input[key] === "string") return input[key];
  }
  return pyJsonDumps(input);
}

// _stringify_tool_result。content が無い（undefined）ときは、Python 版の呼び出し側
// block.get('content', '') と同じく空文字を返す。null は str(None) と同じく "None"
export function stringifyToolResult(content) {
  if (content === undefined) return "";
  if (typeof content === "string") return pyStrip(content);
  if (Array.isArray(content)) {
    const parts = [];
    for (const b of content) {
      if (isDict(b)) {
        if (b.type === "text") parts.push(blockText(b));
        else if (b.type === "image") parts.push("[image]");
      } else if (typeof b === "string") {
        parts.push(b);
      }
    }
    return pyStrip(parts.join("\n"));
  }
  return pyStrip(pyStr(content));
}

// メタメッセージ（コマンド展開・caveat・system-reminder 等）の先頭マーカー。Python 版 _META_PREFIXES と同じ
const META_PREFIXES = [
  "<command-message>",
  "<command-name>",
  "<command-args>",
  "<local-command-",
  "<bash-",
  "<system-reminder>",
  "<task-notification>",
  "Caveat: The messages below",
];

export function isMeta(text) {
  const t = pyStrip(text);
  return !t || META_PREFIXES.some((p) => t.startsWith(p));
}

// Python 3.10 の datetime.fromisoformat が受け付ける形（日付は YYYY-MM-DD 固定、区切りは任意の 1 文字、
// 秒の小数は 3 桁か 6 桁、オフセットは ±HH:MM[:SS[.ffffff]]）。u フラグで区切りをコードポイント単位にする
const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[\s\S](\d{2})(?::(\d{2})(?::(\d{2})(?:\.(\d{3}|\d{6}))?)?)?(?:([+-])(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{6}))?)?)?)?$/u;

const JST_OFFSET_SEC = 9 * 3600;

function daysInMonth(y, m) {
  if (m === 2) return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}

// 1970-01-01 からの日数（先発グレゴリオ暦）。Date.UTC は 0〜99 年を 1900 年代に読み替えるので使わない
function daysFromCivil(y, m, d) {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(z) {
  const zz = z + 719468;
  const era = Math.floor(zz / 146097);
  const doe = zz - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [era * 400 + yoe + (m <= 2 ? 1 : 0), m, d];
}

const pad2 = (n) => String(n).padStart(2, "0");

// _format_timestamp。実行環境の TZ に依存させないため、Date のローカル時刻を使わず秒数で +9 時間する。
// オフセットの無い時刻は、Python 版では実行環境のローカル時刻として読まれる。Python 版を使う環境
// （JST）に合わせて JST として扱う
export function formatTimestampJst(iso) {
  if (!iso || typeof iso !== "string") return "";
  const m = ISO_RE.exec(iso.split("Z").join("+00:00"));
  if (!m) return "";
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const [hh, mi, ss] = [Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)];
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return "";
  if (hh > 23 || mi > 59 || ss > 59) return "";
  const micro = m[7] ? Number(m[7].padEnd(6, "0")) : 0;

  let offSec = JST_OFFSET_SEC;
  let offMicro = 0;
  if (m[8]) {
    const sign = m[8] === "-" ? -1 : 1;
    // Python は各桁の範囲を調べず、合計が ±24 時間未満かだけを調べる
    offSec = sign * (Number(m[9]) * 3600 + Number(m[10]) * 60 + Number(m[11] ?? 0));
    offMicro = sign * (m[12] ? Number(m[12]) : 0);
    if (Math.abs(offSec * 1e6 + offMicro) >= 24 * 3600 * 1e6) return "";
  }

  // 秒は整数のまま、マイクロ秒の差（±1 秒未満）だけを繰り下げて、分の切り捨てを Python と合わせる
  const localSec = daysFromCivil(y, mo, d) * 86400 + hh * 3600 + mi * 60 + ss;
  const utcSec = localSec - offSec + Math.floor((micro - offMicro) / 1e6);
  const jstSec = utcSec + JST_OFFSET_SEC;
  const days = Math.floor(jstSec / 86400);
  const secOfDay = jstSec - days * 86400;
  const [jy, jm, jd] = civilFromDays(days);
  // Python 版は、UTC に直した途中の時刻か JST の時刻が 1〜9999 年の外に出ると例外になる。
  // mod では表示できない時刻として空文字を返す
  const [uy] = civilFromDays(Math.floor(utcSec / 86400));
  if (uy < 1 || uy > 9999 || jy < 1 || jy > 9999) return "";
  const hour = Math.floor(secOfDay / 3600);
  const minute = Math.floor((secOfDay % 3600) / 60);
  return `${jy}-${pad2(jm)}-${pad2(jd)} ${pad2(hour)}:${pad2(minute)}`;
}
