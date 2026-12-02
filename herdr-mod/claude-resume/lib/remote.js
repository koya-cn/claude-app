// マシン側でコマンドを動かすための共通部品。
// 利用者の値（検索語・パス・session_id など）をスクリプト本体に埋め込むと、引用符や $(...) が
// マシン側でコマンドとして解釈される。そのため本体は固定の文字列にし、値は必ず sh の位置引数で渡す。

import { toPacer } from "./pace.js";

// sh -c の $0 に入る名前。位置引数は $1 から始まるようにするための埋め草
const ARG0 = "_";

export function shellCall(script, args = []) {
  return { cmd: "sh", args: ["-c", script, ARG0, ...args.map(String)] };
}

// exec が reject したときの Error.message を分類する（文言は herdr の実機に合わせたもの。design.md §2）。
// "not_found": sh などのプログラムが無い / "timeout": 時間切れで止められた /
// "unreachable": それ以外（マシンの切断など。文言が未確認なので、残りはすべてここに入れる）
export function classifyExecError(err) {
  const message = String(err?.message ?? err ?? "");
  if (message.includes("program not found")) return "not_found";
  if (message.includes("took longer")) return "timeout";
  return "unreachable";
}

// UTF-8 のバイト数を数えるとき、区切りを確かめる間隔（文字数）。Date.now() を毎文字呼ばないため
const PACE_EVERY_CHARS = 16_384;

// 文字列を UTF-8 にしたときのバイト数。mod 実行環境で TextEncoder が使えるか分からないため自前で数える。
// 対になっていないサロゲートは、エンコード時の置換文字（U+FFFD、3 バイト）として数える。
// 数百万文字になると Herdr.app（QuickJS）では 0.5 秒を超えるので、一定の文字数ごとに区切る（spec N-7）
async function utf8Length(s, pace) {
  let n = 0;
  for (let i = 0; i < s.length; i += 1) {
    if (i % PACE_EVERY_CHARS === 0) await pace();
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        n += 4;
        i += 1;
      } else {
        n += 3;
      }
    } else n += 3;
  }
  return n;
}

// script の標準出力の、offset バイト目（1 始まり）から chunkSize バイトを返すスクリプト。
// offset と chunkSize は $1 $2 で受け、残りの位置引数は shift して script にそのまま渡す。
// script は利用者の値を含まない固定の文字列なので、ここで本体に入れてよい。
//
// 出力は文字の途中で切らない。WSL などのマシンへの exec は hc exec を通り、出力が UTF-8 として正しくないと
// exec が失敗するため（2026-11-20 実機）。取得した分を一時ファイルに置き、末尾で切れた文字のバイト数 k を
// UTF-8 の先頭バイトから数え、その手前までを出す。1 行目には「取得したバイト数 k」を出す
function chunkScript(script) {
  return `o=$1
n=$2
shift 2
f=$(mktemp) || exit 1
trap 'rm -f "$f"' EXIT
{
${script}
} | tail -c "+$o" | head -c "$n" > "$f"
s=$(($(wc -c < "$f")))
k=$(tail -c 4 "$f" | od -An -v -tu1 | awk '{ for (i = 1; i <= NF; i++) b[++m] = $i }
END {
  k = 0
  for (i = m; i >= 1; i--) {
    c = b[i]
    if (c >= 128 && c < 192) continue
    need = c < 128 ? 1 : c >= 240 ? 4 : c >= 224 ? 3 : c >= 192 ? 2 : 1
    if (m - i + 1 < need) k = m - i + 1
    break
  }
  print k
}')
printf '%s %s\\n' "$s" "$k"
head -c $((s - k)) "$f"`;
}

// 1 行目の「取得したバイト数 末尾で切れたバイト数」と、本体（文字の境目までの出力）に分ける
function parseChunk(stdout) {
  const nl = stdout.indexOf("\n");
  const m = /^(\d+) (\d+)$/.exec(nl < 0 ? stdout : stdout.slice(0, nl));
  if (!m) throw new Error("readChunked: マシン側の出力の形が想定と違います");
  const size = Number(m[1]);
  const cut = Number(m[2]);
  return { size, bytes: size - cut, out: stdout.slice(nl + 1) };
}

// out（bytes バイト）の先頭 idx 文字分のバイト数。短い側だけを数える（QuickJS では数百万文字の計算が重いため）
async function prefixBytes(out, bytes, idx, pace) {
  if (idx <= out.length - idx) return utf8Length(out.slice(0, idx), pace);
  return bytes - (await utf8Length(out.slice(idx), pace));
}

// script の出力を、exec の出力上限（8 MiB）に収まる大きさに区切って何度か取得し、連結して返す。
// 区切り方は design.md「lib/remote.js」のとおり。行の途中で区切らないので、呼び出し側は行単位で読める。
// 前提: マシン側の出力が正しい UTF-8 であること
// 1 回の取得の大きさ。WSL などのマシンへの exec は hc exec を通り、出力は base64 で受け渡される。base64 にして
// 8 MiB（元の大きさで 6 MiB）を超えると exec が失敗するので、余裕を持たせて 5 MiB にする（2026-11-20 実機）
export const DEFAULT_CHUNK_SIZE = 5 * 1024 * 1024;

export async function readChunked(exec, machine, script, args = [], { chunkSize = DEFAULT_CHUNK_SIZE, timeout, pause } = {}) {
  const pace = toPacer(pause);
  const body = chunkScript(script);
  const opts = { on: machine };
  if (timeout !== undefined) opts.timeout = timeout;

  let pos = 0; // 採用済みのバイト数（0 始まり）。いつも文字の境目にある
  let text = "";
  let partial = false;
  let skipping = false; // chunkSize より長い 1 行を読み飛ばしている途中

  for (;;) {
    const call = shellCall(body, [pos + 1, chunkSize, ...args]);
    const r = await exec(call.cmd, call.args, opts);
    if (r.code !== 0) {
      // script 自体の失敗（grep の 0 件など）はここに来ない。一時ファイルを作れないときなどに来る
      throw new Error(`readChunked: exit ${r.code}: ${String(r.stderr ?? "").trim()}`);
    }
    const { size, bytes, out } = parseChunk(r.stdout);
    const isLast = size < chunkSize;

    if (skipping) {
      const nl = out.indexOf("\n");
      if (nl < 0) {
        if (isLast) break;
        pos += bytes || chunkSize;
        continue;
      }
      if (isLast) {
        text += out.slice(nl + 1);
        break;
      }
      pos += await prefixBytes(out, bytes, nl + 1, pace);
      skipping = false;
      continue;
    }

    if (isLast) {
      text += out;
      break;
    }
    const lastNl = out.lastIndexOf("\n");
    if (lastNl < 0) {
      // 1 行が chunkSize より長い。その行は捨て、次の改行の直後から読み直す
      partial = true;
      skipping = true;
      pos += bytes || chunkSize;
      continue;
    }
    text += out.slice(0, lastNl + 1);
    pos += await prefixBytes(out, bytes, lastNl + 1, pace);
  }
  return { text, partial };
}
