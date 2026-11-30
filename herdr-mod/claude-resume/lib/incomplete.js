// 未完了検出と完了扱い（spec 4.7）。契約: docs/work/herdr-app-resume-mod/design.md「lib/incomplete.js」
// 振る舞いの正は Python 版 detect_incomplete / scan_incomplete_sessions / load_done_map /
// save_done_entry / remove_done_entry / _is_marked_done / incomplete_signature。
import { parseJsonl, messageOf, isMeta, pyStrip, isDict, pyInt } from "./jsonl.js";
import { toPacer } from "./pace.js";
import { isValidSessionId } from "./launch.js";
import { shellCall, readChunked } from "./remote.js";
import { loadSessions } from "./sessions.js";

// ─── 判定に使う語（Python 版の定数と同じ並び） ───

const LEFTOVER_PHRASES = [
  "あとで", "後で", "残り", "残っ", "未実装", "未対応", "未完了", "未着手",
  "次は", "次に", "TODO", "todo", "保留", "一旦", "ひとまず", "とりあえず",
  "続き", "中断", "お願いします", "確認してください", "直して", "修正が必要",
  "対応待ち", "返答待ち", "確認待ち", "承認待ち", "結果待ち", "回答待ち",
  "問い合わせ中", "ペンディング", "待っている間",
  "次のステップ", "次のフェーズ", "次セッション", "未処理",
];
const COURTESY_LEFTOVER_PHRASES = new Set(["お願いします", "確認してください"]);
const QUESTION_TAILS = [
  "?", "？", "ますか", "でしょうか", "どちら", "よろしい",
  "進めて", "いいですか", "どうし", "教えてください",
];
const COMPLETION_PHRASES = [
  "完了しました", "完了です", "完了！", "できました", "成功しました",
  "マージしました", "マージ済み", "マージ完了", "デプロイしました",
  "完成しました", "解決しました", "対応しました", "終わりました",
  "問題ありません", "問題ないです", "正常に", "✅",
  "コミットしました", "コミット完了", "プッシュしました", "プッシュ完了",
  "コミット・プッシュ", "PRを作成しました", "PR作成完了", "PRを出しました",
  "プルリクを作成", "プルリクエストを作成", "PR を作成しました",
];
const CLOSING_QUESTION_PHRASES = [
  "解決しましたか", "うまくいきましたか", "うまくいったでしょうか",
  "大丈夫ですか", "大丈夫でしょうか", "大丈夫でした",
  "問題ないですか", "問題ありませんか", "問題なさそうですか", "問題なかったでしょうか",
  "何をしますか", "どうしますか", "どうされますか", "どうしましょう",
  "いかがしますか", "いかがでしょうか", "いかがですか",
  "よろしいですか", "よろしいでしょうか",
  "次は何", "他に何か", "他にご要望", "他に対応", "ほかに",
  "どれにしますか", "どれを", "どちらにしますか",
  "お手伝いしましょうか", "お手伝いできること", "お手伝いします",
  "何かありますか", "何かあれば",
];
const DONE_OVERRIDE_PHRASES = [
  "特に作業はありません", "特にやることはありません", "特に対応は不要",
  "残作業はありません", "やり残しはありません", "対応不要です",
  "もう用済み", "このセッションは終了", "すべて完了しました", "全て完了しました",
];
const CLOSING_COURTESY_PHRASES = [
  "お知らせください", "ご連絡ください", "お申し付けください",
  "必要であれば", "必要でしたら", "必要に応じて", "必要なら",
  "あればお知らせ", "あれば教えて", "ご要望があれば",
  "気軽に", "遠慮なく",
];
const INTERRUPT_PREFIX = "[Request interrupted";
const NOISE_PREFIXES = [
  "# Observer Start", "# Instinct", "# Evolve", "# Usage Report",
  "# Team", "# Code Review Workflow", "# Promote", "# Daily",
  "/instinct", "/observer", "/evolve", "/usage-report", "/team-",
  "IMPORTANT: You are running in non-interactive",
];

// Python の re の \s（str.isspace() と同じ文字）と \d（Unicode の Nd）に合わせる。JS の \s・\d とは文字の集合が違う
const PY_WS = "[\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const MENU_LINE_RE = new RegExp(`^${PY_WS}*\\p{Nd}+${PY_WS}*[.)、）:：]`, "u");

const SNIPPET_MAXLEN = 110;

// ─── Python の文字列操作（コードポイント単位） ───

const cps = (s) => [...s];

function headCp(s, n) {
  return cps(s).slice(0, n).join("");
}

function tailCp(s, n) {
  const a = cps(s);
  return a.slice(Math.max(0, a.length - n)).join("");
}

function truncate(s, maxlen) {
  const a = cps(s);
  return a.length > maxlen ? a.slice(0, maxlen).join("") + "…" : s;
}

// Python の str の大小比較（コードポイント順）。JS の < は UTF-16 の単位で比べるため、サロゲートが絡むと順序がずれる
function compareCp(a, b) {
  const x = cps(a);
  const y = cps(b);
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i += 1) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d) return d;
  }
  return x.length - y.length;
}

// str.find のコードポイント位置
function findCp(text, needle) {
  const i = text.indexOf(needle);
  return i < 0 ? -1 : cps(text.slice(0, i)).length;
}

function firstLine(text, maxlen = SNIPPET_MAXLEN) {
  for (const line of text.split("\n")) {
    const s = pyStrip(line);
    if (s) return truncate(s, maxlen);
  }
  return "";
}

function lastLine(text, maxlen = SNIPPET_MAXLEN) {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const s = pyStrip(lines[i]);
    if (s) return truncate(s, maxlen);
  }
  return "";
}

function snippetWith(text, needle, maxlen = SNIPPET_MAXLEN) {
  if (!needle) return firstLine(text, maxlen);
  for (const line of text.split("\n")) {
    if (line.includes(needle)) return truncate(pyStrip(line), maxlen);
  }
  const idx = findCp(text, needle);
  if (idx >= 0) {
    const start = Math.max(0, idx - 25);
    const s = pyStrip(cps(text).slice(start, idx + maxlen).join("")).replaceAll("\n", " ");
    return (start > 0 ? "…" : "") + s;
  }
  return "";
}

function hasMenu(text) {
  return text.split("\n").filter((ln) => MENU_LINE_RE.test(ln)).length >= 2;
}

// [出現位置, 一致語, その行] を Python のタプル比較と同じ順に並べる
function leftoverHits(lastAi, skipMenuLines) {
  const hits = [];
  for (const line of lastAi.split("\n")) {
    if (skipMenuLines && MENU_LINE_RE.test(line)) continue;
    for (const w of LEFTOVER_PHRASES) {
      const pos = findCp(line, w);
      if (pos >= 0) hits.push([pos, w, pyStrip(line)]);
    }
  }
  hits.sort((a, b) => a[0] - b[0] || compareCp(a[1], b[1]) || compareCp(a[2], b[2]));
  return hits;
}

const emptyResult = () => ({
  is_candidate: false, tier: "", signals: [], evidence: [], strength: 0, last_ai: "", intent: "",
});

// ─── 判定 ───

export function detectIncomplete(messages) {
  if (!messages || messages.length === 0) return emptyResult();

  const cleaned = messages.filter(([, t]) => !isMeta(t));
  if (cleaned.length === 0) return emptyResult();

  let intent = "";
  for (const [role, text] of cleaned) {
    if (role === "user" && pyStrip(text)) {
      intent = pyStrip(text);
      break;
    }
  }

  if (NOISE_PREFIXES.some((p) => intent.startsWith(p))) return { ...emptyResult(), intent };

  const [lastRole, lastText] = cleaned[cleaned.length - 1];
  let lastAi = "";
  for (const [role, text] of cleaned) {
    if (role === "assistant" && pyStrip(text)) lastAi = text;
  }

  const result = {
    last_ai: pyStrip(tailCp(lastAi, 300)),
    intent: headCp(intent, 160),
  };

  if (lastRole === "user" && pyStrip(lastText).startsWith(INTERRUPT_PREFIX)) return { ...emptyResult(), ...result };
  if (DONE_OVERRIDE_PHRASES.some((p) => lastAi.includes(p))) return { ...emptyResult(), ...result };

  const completionHit = COMPLETION_PHRASES.find((p) => lastAi.includes(p)) ?? null;
  const closingZone = tailCp(pyStrip(lastAi), 150);
  const isClosingQ = CLOSING_QUESTION_PHRASES.some((p) => closingZone.includes(p));
  const hasCourtesy = CLOSING_COURTESY_PHRASES.some((p) => closingZone.includes(p));

  const tail = tailCp(pyStrip(lastAi), 40);
  const endsQ = lastRole === "assistant"
    && (tail.endsWith("?") || tail.endsWith("？") || QUESTION_TAILS.some((q) => tail.includes(q)));
  const isIdleMenu = endsQ && hasMenu(lastAi);

  const signals = [];
  const evidence = [];
  let strength = 0;

  if (lastRole === "user" && pyStrip(lastText)) {
    signals.push("AI未応答で終了");
    evidence.push({ label: "未応答のまま終了した発言", text: snippetWith(lastText, "") });
    strength += 3;
  }

  let hits = leftoverHits(lastAi, isIdleMenu);
  if (completionHit) hits = hits.filter((h) => !COURTESY_LEFTOVER_PHRASES.has(h[1]));
  if (hits.length) {
    const hitWords = hits.map((h) => h[1]);
    const uniq = [...new Set(hitWords)].sort(compareCp).slice(0, 5);
    signals.push("やり残し表現: " + uniq.join(", "));
    evidence.push({ label: "一致した行", text: snippetWith(lastAi, hitWords[0]) });
    strength += 2;
  }

  if (lastAi.includes("[ ]")) {
    signals.push("未対応のチェックリスト項目あり");
    evidence.push({ label: "未チェック項目", text: snippetWith(lastAi, "[ ]") });
    strength += 2;
  }

  if (endsQ && !(isClosingQ || isIdleMenu || completionHit)) {
    signals.push("確認/承認待ち");
    evidence.push({ label: "末尾の問いかけ", text: lastLine(lastAi) });
    strength += 1;
  }

  if (signals.length) {
    return { ...result, is_candidate: true, tier: "strong", signals, evidence, strength };
  }

  if (completionHit || isClosingQ || isIdleMenu || hasCourtesy) return { ...emptyResult(), ...result };
  if (cps(pyStrip(intent)).length < 8) return { ...emptyResult(), ...result };

  return {
    ...result,
    is_candidate: true,
    tier: "weak",
    signals: ["完了報告なし"],
    evidence: [{ label: "末尾AI発話", text: lastLine(lastAi) }],
    strength: 0,
  };
}

// ─── 全件走査 ───

// detect_incomplete が使うのは「最初の本文の user 発話」「最後の本文の発話」「最後の本文の AI 発話」だけ。
// セッションファイルは合計で 800MB を超え、本文の行だけでも数十 MB になるため、全部は転送しない。
// マシン側では各ファイルの「先頭 HEAD_LINES 行」と「末尾 TAIL_LINES 行」だけを本文ごと出し、
// それ以外の行は中身を出さずに印（x）だけを出す。JS 側で、印に邪魔されずに 3 つが確定できたファイルは
// それで判定し、確定できなかったファイルだけ 2 回目の取得（FULL_SCRIPT）で全行を読み直す。
// これにより結果は全行を読んだ場合（Python 版）と同じになる。
//
// 出力は 1 行ごとに先頭 1 文字で種類を表す:
//   f<path>  ファイルの始まり（projects からの相対パス）
//   m<行>    中身を出した行
//   x        中身を出していない行（本文かもしれない）
// 対象にする行（本文になりうる行。Python 版で本文になる行を落とさない条件だけにする）:
//   "role":"user" か "role":"assistant" を含み、"type":"text" か "content":" を含む行、
//   または content が文字列・配列以外（null など。Python 版は str() で本文にする）の行。
//   JSON の値の中の引用符は \" になるため、これらの並びは構造部分にしか現れない。
// tool_result / tool_use を含む行は、ツールの出力や引数で大きくなりやすいので、SMALL_LINE バイトを超えたら
// 先頭・末尾の範囲でも印にする（本文の text ブロックと同居していれば、2 回目の取得で拾う）。
// LC_ALL=C は、GNU grep が UTF-8 として不正なバイトを含むファイルをバイナリ扱いしないようにし、
// awk の length をバイト数にするため。grep に /dev/null を足すのは、行頭にファイル名を付けさせるため。
const HEAD_LINES = 10;
const TAIL_LINES = 10;
const SMALL_LINE = 4096;

const WINDOW_SCRIPT = `cd "$HOME/.claude/projects" 2>/dev/null || exit 0
LC_ALL=C
export LC_ALL
find . -path './*/*' -type d -prune -o -path './*/*.jsonl' -type f -exec grep -F -e '"role":"user"' -e '"role":"assistant"' /dev/null {} + 2>/dev/null |
awk -v H=${HEAD_LINES} -v T=${TAIL_LINES} -v S=${SMALL_LINE} 'function flush(  i) {
  if (f == "") return
  for (i = (c > T ? c - T + 1 : 1); i <= c; i++) print r[i % T]
}
{
  p = index($0, ".jsonl:")
  if (!p) next
  path = substr($0, 1, p + 5)
  line = substr($0, p + 7)
  if (path != f) {
    flush()
    f = path
    n = 0
    c = 0
    print "f" path
  }
  if (!(index(line, "\\"type\\":\\"text\\"") || index(line, "\\"content\\":\\"") || match(line, /"content":[^"[]/))) next
  if ((index(line, "\\"type\\":\\"tool_result\\"") || index(line, "\\"type\\":\\"tool_use\\"")) && length(line) > S) e = "x"
  else e = "m" line
  n++
  if (n <= H) {
    print e
    next
  }
  c++
  if (c > T) print "x"
  r[c % T] = e
}
END { flush() }'
exit 0`;

// $1 以降 = WINDOW_SCRIPT が出したファイルのパス（projects からの相対）。対象の行をすべて中身ごと出す
const FULL_SCRIPT = `cd "$HOME/.claude/projects" 2>/dev/null || exit 0
LC_ALL=C
export LC_ALL
for f in "$@"; do
  [ -f "$f" ] || continue
  printf 'f%s\\n' "$f"
  grep -F -e '"role":"user"' -e '"role":"assistant"' "$f" 2>/dev/null | awk '{ print "m" $0 }'
done
exit 0`;

// 出力を、ファイルごとの行の並び（{known, msgs}）に分ける。session_id はファイル名から取る
async function parseWindowOutput(text, pace) {
  const files = new Map(); // path -> rows
  const firstPathOf = new Map(); // sid -> path
  let rows = null;
  for (const line of text.split("\n")) {
    await pace();
    const kind = line[0];
    if (kind === "f") {
      const p = line.slice(1);
      rows = [];
      files.set(p, rows);
      const base = p.slice(p.lastIndexOf("/") + 1);
      const sid = base.slice(0, -".jsonl".length);
      // 同じ session_id が複数のプロジェクトにあるときは、sessions.js と同じく最初に出てきたものを使う
      if (!firstPathOf.has(sid)) firstPathOf.set(sid, p);
    } else if (kind === "m" && rows) {
      const msgs = [];
      for (const entry of parseJsonl(line.slice(1))) {
        const m = messageOf(entry);
        if (m) msgs.push([m.role, m.text]);
      }
      rows.push({ known: true, msgs });
    } else if (kind === "x" && rows) {
      rows.push({ known: false, msgs: [] });
    }
  }
  return { files, firstPathOf };
}

// 中身の分かっている行だけで detect_incomplete が全行の場合と同じ結果になるかを確かめ、
// なるならその本文の列を、ならないなら null を返す
function resolveMessages(rows) {
  // 最初の本文の user 発話（intent）までに、中身の分からない行が無いこと
  let headOk = true;
  scanHead: for (const row of rows) {
    if (!row.known) {
      headOk = false;
      break;
    }
    for (const [role, text] of row.msgs) {
      if (role === "user" && !isMeta(text)) break scanHead;
    }
  }
  if (!headOk) return null;

  // 最後の本文の AI 発話（last_ai）から末尾までに、中身の分からない行が無いこと。
  // 最後の本文の発話（末尾の役割）はその範囲に含まれる
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (!row.known) return null;
    if (row.msgs.some(([role, text]) => role === "assistant" && !isMeta(text))) break;
  }
  return rows.flatMap((row) => row.msgs);
}

function toCandidate(sess, info, machine) {
  return {
    machine,
    session_id: sess.session_id,
    project: sess.project,
    project_name: sess.project_name,
    session_name: sess.session_name,
    last_ts: sess.last_ts,
    tier: info.tier,
    signals: info.signals,
    evidence: info.evidence,
    strength: info.strength,
    last_ai: info.last_ai,
    intent: info.intent,
  };
}

// partial: 一覧・先頭末尾の取得・全行の取り直しのどれかで、1 行が分割単位を超えて読み飛ばされた（spec E-6）
// pause は区切り（spec N-7、lib/pace.js）。渡しても結果は変わらない
export async function scanIncomplete(exec, machine, { strict = false, doneMap = {}, chunkSize, timeout, pause } = {}) {
  const pace = toPacer(pause);
  const chunkOpts = { chunkSize, timeout, pause: pace };
  const list = await loadSessions(exec, machine, chunkOpts);
  const { sessions } = list;
  const windowed = await readChunked(exec, machine, WINDOW_SCRIPT, [], chunkOpts);
  let partial = list.partial || windowed.partial;
  const { files, firstPathOf } = await parseWindowOutput(windowed.text, pace);

  const messagesOf = new Map(); // path -> [role, text][]
  const unresolved = new Set();
  for (const sess of sessions) {
    await pace();
    const p = firstPathOf.get(String(sess.session_id));
    if (p === undefined || messagesOf.has(p) || unresolved.has(p)) continue;
    const msgs = resolveMessages(files.get(p));
    if (msgs) messagesOf.set(p, msgs);
    else unresolved.add(p);
  }
  if (unresolved.size) {
    const full = await readChunked(exec, machine, FULL_SCRIPT, [...unresolved], chunkOpts);
    partial ||= full.partial;
    for (const [p, rows] of (await parseWindowOutput(full.text, pace)).files) {
      messagesOf.set(p, rows.flatMap((row) => row.msgs));
    }
  }

  const candidates = [];
  for (const sess of sessions) {
    await pace();
    const p = firstPathOf.get(String(sess.session_id));
    const messages = (p !== undefined && messagesOf.get(p)) || [];
    if (messages.length === 0) continue;
    const info = detectIncomplete(messages);
    if (!info.is_candidate) continue;
    if (strict && info.tier !== "strong") continue;
    if (isMarkedDone(doneMap, sess.session_id, sess.last_ts)) continue;
    candidates.push(toCandidate(sess, info, machine));
  }
  return { candidates: sortCandidates(candidates), partial };
}

export function sortCandidates(cands) {
  // Python の sort(reverse=True) と同じく、等しい要素は元の順を保つ（Array.prototype.sort は安定）
  const desc = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
  return cands.slice().sort((a, b) => desc(a.strength, b.strength) || desc(a.last_ts, b.last_ts));
}

export function incompleteSignature(cands) {
  const parts = cands.map((c) => `${c.session_id}:${c.last_ts}`).sort(compareCp);
  return `${cands.length}|` + parts.join("|");
}

// ─── 完了扱い ───

// session_id は完了ファイルのキーになるだけだが、マシンに送る値は不正なものを最初から送らない（isValidSessionId）
// exec の位置引数 1 つの長さの上限（Linux は 128KiB）に余裕を持たせた分割単位。summary.js と同じ
const ARG_CHUNK_CHARS = 32_000;

const DONE_READ_SCRIPT = `f="$HOME/.claude-resume-done.json"
[ -f "$f" ] || exit 0
cat "$f"`;

// $1 以降 = 書き込む JSON を分割したもの（連結して書く）。
// Python 版は open(w) で上書きするので、書き込めないファイルなら失敗にする。
// 途中で壊れないよう、同じフォルダの一時ファイルに書いてから mv で置き換える。既存ファイルの権限は cp -p で引き継ぐ。
// シンボリックリンクは、Python 版と同じくリンク先に書く（mv で置き換えるとリンクが消えるため）
const DONE_WRITE_SCRIPT = `f="$HOME/.claude-resume-done.json"
if [ -e "$f" ] && [ ! -w "$f" ]; then
  echo "not writable: .claude-resume-done.json" >&2
  exit 1
fi
if [ -L "$f" ]; then
  printf '%s' "$@" > "$f" || exit 1
  exit 0
fi
t="$f.tmp.$$"
if [ -f "$f" ]; then
  cp -p "$f" "$t" || { rm -f "$t"; exit 1; }
fi
if printf '%s' "$@" > "$t" && mv -f "$t" "$f"; then
  exit 0
fi
rm -f "$t"
exit 1`;

function splitArg(s) {
  const a = cps(s);
  const out = [];
  for (let i = 0; i < a.length; i += ARG_CHUNK_CHARS) out.push(a.slice(i, i + ARG_CHUNK_CHARS).join(""));
  return out.length ? out : [""];
}

export async function loadDoneMap(exec, machine) {
  const call = shellCall(DONE_READ_SCRIPT, []);
  const r = await exec(call.cmd, call.args, { on: machine });
  if (r.code !== 0) return {}; // 読めない（Python 版の OSError）は空
  try {
    const data = JSON.parse(r.stdout);
    const done = isDict(data) && Object.prototype.hasOwnProperty.call(data, "done") ? data.done : {};
    return isDict(done) ? done : {};
  } catch {
    return {};
  }
}

async function writeDoneMap(exec, machine, done) {
  // json.dump(..., ensure_ascii=False, indent=2) と同じ文字列（末尾の改行なし）
  const call = shellCall(DONE_WRITE_SCRIPT, splitArg(JSON.stringify({ done }, null, 2)));
  const r = await exec(call.cmd, call.args, { on: machine });
  if (r.code !== 0) {
    throw new Error(`完了ファイルに書き込めませんでした: exit ${r.code}: ${String(r.stderr ?? "").trim()}`);
  }
}

function assertSessionId(sid) {
  if (!isValidSessionId(sid)) throw new Error("invalid session_id");
}

export async function saveDone(exec, machine, sid, lastTs) {
  assertSessionId(sid);
  const done = await loadDoneMap(exec, machine);
  const n = pyInt(lastTs);
  // "__proto__" も正しい session_id の形なので、代入ではなくプロパティとして定義する（既存のキーは位置を保つ）
  Object.defineProperty(done, sid, { value: n === null ? lastTs : n, writable: true, enumerable: true, configurable: true });
  await writeDoneMap(exec, machine, done);
}

export async function removeDone(exec, machine, sid) {
  assertSessionId(sid);
  const done = await loadDoneMap(exec, machine);
  if (!Object.prototype.hasOwnProperty.call(done, sid)) return;
  delete done[sid];
  await writeDoneMap(exec, machine, done);
}

export function isMarkedDone(doneMap, sid, lastTs) {
  if (!isDict(doneMap) || !Object.prototype.hasOwnProperty.call(doneMap, sid)) return false;
  const recorded = pyInt(doneMap[sid]);
  const current = pyInt(lastTs);
  if (recorded === null || current === null) return true;
  return recorded >= current;
}
