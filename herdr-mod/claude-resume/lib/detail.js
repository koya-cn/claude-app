// 会話詳細（spec 4.4）。振る舞いの正は Python 版 load_session_messages と load_session_detail。
import { readChunked } from "./remote.js";
import { parseJsonlAsync, messageOf, stringifyToolInput, stringifyToolResult, pyStrip, isDict, pyTruthy } from "./jsonl.js";
import { isValidSessionId } from "./launch.js";
import { toPacer } from "./pace.js";

// session_id はマシン側のファイル名に使うため、位置引数で渡すだけでなく、
// / や .. を含む値は isValidSessionId で弾いてそもそも送らない

// $1 = session_id。Python 版と同じく projects/ 直下の各フォルダから <sid>.jsonl を探し、最初の 1 件を出す。
// glob の展開順は毎回同じなので、readChunked が取得のたびに再実行しても同じ出力になる
const DETAIL_SCRIPT = `cd "\${HOME:-.}" 2>/dev/null || exit 0
for f in .claude/projects/*/"$1".jsonl; do
  if [ -f "$f" ]; then
    cat "$f"
    exit 0
  fi
done`;



// Python の (block.get('text') or '').strip()。文字列以外は Python 版では例外で止まるので、mod では空として扱う
function strippedOrEmpty(v) {
  return typeof v === "string" ? pyStrip(v) : "";
}

// load_session_detail の 1 行分
function itemsOf(entry) {
  if (!isDict(entry)) return [];
  const msg = Object.prototype.hasOwnProperty.call(entry, "message") ? entry.message : {};
  // Python 版は message が dict 以外（真）だと例外で止まる。mod では項目なしとして扱う
  if (!pyTruthy(msg) || !isDict(msg)) return [];
  const role = msg.role;
  if (role !== "user" && role !== "assistant") return [];
  const content = Object.prototype.hasOwnProperty.call(msg, "content") ? msg.content : "";
  if (!Array.isArray(content)) {
    // 文字列などの content は str(content).strip()。messageOf と同じ作り方
    const m = messageOf(entry);
    return m ? [{ kind: role, text: m.text }] : [];
  }
  const items = [];
  for (const block of content) {
    if (!isDict(block)) continue;
    const btype = block.type;
    if (btype === "text") {
      const text = strippedOrEmpty(pyTruthy(block.text) ? block.text : "");
      if (text) items.push({ kind: role, text });
    } else if (btype === "thinking") {
      const raw = pyTruthy(block.thinking) ? block.thinking : pyTruthy(block.text) ? block.text : "";
      const text = strippedOrEmpty(raw);
      if (text) items.push({ kind: "thinking", text });
    } else if (btype === "tool_use") {
      const name = Object.prototype.hasOwnProperty.call(block, "name") ? block.name : "tool";
      items.push({ kind: "tool_use", name, text: stringifyToolInput(name, block.input) });
    } else if (btype === "tool_result") {
      const text = stringifyToolResult(block.content);
      if (text) items.push({ kind: "tool_result", text, is_error: pyTruthy(block.is_error) });
    }
  }
  return items;
}

// セッションの JSONL の各行を parse したもの（表示用に加工しない）。PR の手がかり（extractPrHints）の入力に使う。
// Python 版 extract_pr_hints も load_session_messages と同じく projects/*/<sid>.jsonl の最初の 1 件を読む
// pause は区切り（spec N-7、lib/pace.js）。渡しても結果は変わらない
export async function loadSessionEntries(exec, machine, sessionId, { chunkSize, timeout, pause } = {}) {
  if (!isValidSessionId(sessionId)) return { entries: [], partial: false };
  const pace = toPacer(pause);
  const { text, partial } = await readChunked(exec, machine, DETAIL_SCRIPT, [sessionId], { chunkSize, timeout, pause: pace });
  return { entries: await parseJsonlAsync(text, pace), partial };
}

export async function loadDetail(exec, machine, sessionId, opts = {}) {
  const pace = toPacer(opts.pause);
  const { entries, partial } = await loadSessionEntries(exec, machine, sessionId, { ...opts, pause: pace });
  const result = { messages: [], items: [], partial };
  for (const entry of entries) {
    await pace();
    const m = messageOf(entry);
    if (m) result.messages.push([m.role, m.text]);
    result.items.push(...itemsOf(entry));
  }
  return result;
}

// kind が user の要素の前に Turn の区切りを入れる。tool_result は role が user でも kind が違うので区切らない
export function withTurns(items) {
  const out = [];
  let n = 0;
  for (const item of items) {
    if (item.kind === "user") {
      n += 1;
      out.push({ kind: "turn", n });
    }
    out.push(item);
  }
  return out;
}
