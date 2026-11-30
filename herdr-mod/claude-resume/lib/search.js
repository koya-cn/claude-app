// キーワード検索（spec 4.3）。振る舞いの正は Python 版 fuzzy_search_prompts（return_data=True）。
// 本文の一致に加えて、assistant の tool_use の引数（実行コマンド）も検索する（spec 差分 1）。
//
// マシン側では grep で「一致しうる行」を多めに拾うだけにし、最終的な一致判定は JS 側で Python 版と同じ規則
// （keyword.lower() in text.lower()）で行う。grep の大文字小文字の扱いや JSON のエスケープは Python 版の
// 判定と一致しないため、grep の結果をそのまま一致とすると取りこぼしや誤ヒットが出る。
import { readChunked } from "./remote.js";
import { parseJsonlAsync, searchTextOf, toolUsesOf, formatTimestampJst, pyStrip, pyTruthy } from "./jsonl.js";
import { toPacer } from "./pace.js";

const NO_DIRECTORY = "(Global/No Directory)";
const SNIPPET_MAX = 80;

// $1 $2 ... = 絞り込み用の語（probe。長い順）。値は位置引数で受け、本体には埋め込まない。
// - narrow: $1 で grep した結果を、残りの語で順に grep する（すべての語を含む行だけが残る）。
//   最初の grep は最も長い語で行い、候補をなるべく早く減らす
// - LC_ALL=C: grep -i を ASCII だけの大文字小文字無視にし、UTF-8 として不正なバイトで grep が
//   「Binary file matches」に切り替わるのを防ぐ（probe は ASCII 以外では大文字小文字の無い文字だけにしている）
// - find -exec grep -h: ファイル名を出さない。session_id・cwd は行の JSON から取る（Python 版も行の sessionId を使う）。
//   列挙順はディレクトリの読み出し順で、木が変わらなければ毎回同じ（readChunked は取得のたびに再実行する）
// - awk: 本文や tool_use になりえない行を落とす。どれも「Python 版で一致しうる行を落とさない」条件だけにする
//   - "message" が無い行は本文が空（attachment など）
//   - 値 "user" / "assistant" が無い行は役割が決まらない
//   - :"tool_result" があって "text" が無い行は、tool_result だけの行（本文の text ブロックを持たない）
const SEARCH_SCRIPT = `cd "\${HOME:-.}" 2>/dev/null || exit 0
LC_ALL=C
export LC_ALL
narrow() {
  if [ "$#" -eq 0 ]; then
    cat
    return
  fi
  p=$1
  shift
  grep -i -F -e "$p" | narrow "$@"
}
first=$1
shift
find .claude/projects -type f -name '*.jsonl' -exec grep -h -i -F -e "$first" {} + 2>/dev/null |
narrow "$@" |
awk 'index($0, "\\"message\\"") && (index($0, "\\"user\\"") || index($0, "\\"assistant\\"")) && (!index($0, ":\\"tool_result\\"") || index($0, "\\"text\\""))'`;

// grep に渡す語として使ってよい文字か。JSON の行に「そのままの形で」現れ、grep -i（C ロケール）と
// Python の lower() で大文字小文字の扱いがずれない文字だけを許す。
// - " と \ と制御文字は JSON 上でエスケープされるので、そのままでは行に現れない
// - ASCII 以外で大文字小文字のある文字（Ä など）は、C ロケールの grep -i では同一視されない
// - 例外として、U+212A（ケルビン記号）と U+0130 は Python の lower() で k / i を含む文字になるが、
//   ここでは扱わない（k と i を外すと、ほとんどの語で絞り込みが効かなくなるため）
function isProbeChar(ch) {
  const cp = ch.codePointAt(0);
  if (cp < 0x80) return cp >= 0x20 && cp !== 0x7f && ch !== '"' && ch !== "\\";
  if (cp >= 0xd800 && cp <= 0xdfff) return false; // 対になっていないサロゲート
  return ch.toLowerCase() === ch && ch.toUpperCase() === ch;
}

// keyword から、grep で絞り込むための部分文字列を選ぶ。使えない文字と空白で区切った断片すべて（重複を除き、長い順）。
// 空白で区切るのは、検索対象の文字列が行の JSON にそのまま並んでいるとは限らないため:
// - Python 版は複数の text ブロックを " " でつないでから照合する。空白を含む語はブロックをまたいで一致しうる
// - tool_use の入力が代表キーを持たない場合、検索対象は Python の json.dumps の形（区切りが ", " と ": "）だが、
//   行の JSON は区切りに空白を入れない
// 空白を含まない断片なら、どちらの場合も行のどこかにそのまま現れる。一致しうる行は断片をすべて含むので、
// 全部で絞り込む（最長の断片だけだと、短い断片を含む行をすべて転送してしまう）。
// 断片が無いとき（keyword が " だけ等）は [""] を返し、grep -e "" で全行を拾う（遅いが取りこぼさない）。
// 前提: 行の JSON は ASCII 以外を \uXXXX にせずそのまま書く（Claude Code の JSONL はそうなっている）
function probesOf(keyword) {
  const fragments = [];
  let cur = "";
  const flush = () => {
    if (cur) fragments.push(cur);
    cur = "";
  };
  for (const ch of keyword) {
    if (ch !== " " && isProbeChar(ch)) cur += ch;
    else flush();
  }
  flush();
  if (fragments.length === 0) return [""];
  const codePoints = (s) => [...s].length;
  // Array.prototype.sort は安定なので、同じ長さなら keyword 内の順のまま
  return [...new Set(fragments)].sort((a, b) => codePoints(b) - codePoints(a));
}

// Python 版のスニペット: 改行で分け、語を含む最初の行を strip して使う。無ければ（strip で空になった場合も）
// 先頭行をそのまま使う。80 文字（コードポイント）を超えたら 80 文字 + "..."
function snippetOf(text, kwLower) {
  const lines = text.split("\n");
  let hitLine = "";
  for (const line of lines) {
    if (line.toLowerCase().includes(kwLower)) {
      hitLine = pyStrip(line);
      break;
    }
  }
  const display = hitLine || lines[0];
  const chars = [...display];
  return chars.length > SNIPPET_MAX ? chars.slice(0, SNIPPET_MAX).join("") + "..." : display;
}

// 1 エントリ分の Hit。本文 → tool_use の順（同じ行の中での並び）
function hitsOf(entry, machine, kwLower) {
  const st = searchTextOf(entry);
  if (!st) return [];
  const base = {
    machine,
    project: pyTruthy(st.cwd) ? st.cwd : NO_DIRECTORY,
    session_id: st.session_id,
    timestamp: formatTimestampJst(st.timestamp),
  };
  const out = [];
  if (st.text.toLowerCase().includes(kwLower)) {
    out.push({ ...base, role: st.role, tool_name: null, prompt: snippetOf(st.text, kwLower) });
  }
  for (const tu of toolUsesOf(entry)) {
    if (tu.text.toLowerCase().includes(kwLower)) {
      out.push({ ...base, role: "tool", tool_name: tu.name, prompt: snippetOf(tu.text, kwLower) });
    }
  }
  return out;
}

// pause は区切り（spec N-7、lib/pace.js）。渡しても結果は変わらない
export async function searchMachine(exec, machine, keyword, { chunkSize, timeout, pause } = {}) {
  if (!keyword) return { results: [], partial: false };
  const pace = toPacer(pause);
  const { text, partial } = await readChunked(exec, machine, SEARCH_SCRIPT, probesOf(keyword), { chunkSize, timeout, pause: pace });

  const kwLower = keyword.toLowerCase();
  const results = [];
  for (const entry of await parseJsonlAsync(text, pace)) {
    await pace();
    results.push(...hitsOf(entry, machine, kwLower));
  }
  return { results, partial };
}

// timestamp（"YYYY-MM-DD HH:MM" か ""）の降順。Array.prototype.sort は安定なので、同じ値は元の順のまま
export function sortHits(hits) {
  return [...hits].sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
}

export function filterHits(hits, role) {
  if (role === "all") return [...hits];
  return hits.filter((h) => h.role === role);
}
