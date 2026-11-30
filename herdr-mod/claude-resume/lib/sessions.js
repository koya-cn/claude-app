// 直近セッション一覧（spec 4.2）。
// 契約: docs/work/herdr-app-resume-mod/design.md「lib/sessions.js」
// 振る舞いの正は Python 版の load_recent_sessions(0) と sessions_to_json_compatible。
import { parseJsonl, parseJsonlAsync, messageOf, pyStrip, isDict, getOr } from "./jsonl.js";
import { readChunked } from "./remote.js";
import { toPacer } from "./pace.js";

const SKIP_CMDS = new Set(["/resume", "/new", "/clear", "/help"]);
const PREVIEW_MAXLEN = 70;
const UNKNOWN_PROJECT = "(不明)";
const NO_NAME = "(名前なし)";
const DAY_MS = 86_400_000;

// 一覧に要るものだけをマシン側で取り出すスクリプト。セッションファイルは合計で 800MB を超えるため、
// 全部は転送せず、ファイルごとに「本文メッセージらしい行の数」と「最初の user 本文らしい行」だけを出す。
// 出力は 1 行ごとに先頭 1 文字で種類を表す:
//   h<行>        history.jsonl の行
//   s            sessions/*.json の 1 ファイルの始まり（json.load はファイル全体を読むため、複数行でも組み直せるようにする）
//   S<行>        そのファイルの行
//   f<数> <path> projects/<dir>/<sid>.jsonl の、本文メッセージらしい行の数（近似。spec の差分 3）
//   u<行>        直前の f のファイルで、最初の user 本文らしい行（preview 用。JS 側で JSON として解析し直す）
// 行の判定（grep と awk の固定文字列。範囲付き正規表現は使わない）:
//   本文らしい行 = "role":"user" か "role":"assistant" を含み、"type":"tool_result" を含まず、
//                  "type":"text" を含むか、"content":" を含んで "type":"tool_use" を含まない
//   tool_result の行は大半を占めるので grep で先に落とし、awk に渡る量を減らす（gawk でも速く済む）。
//   JSON の値の中の引用符は \" になるため、これらの並びは構造部分にしか現れない。
//   ずれるのは、text と tool_result が 1 行に混在する行・text が空の行・壊れた行だけ。
// ホームのパスは埋め込まず、cd してから相対パスで扱う。grep に /dev/null を足すのは、
// ファイルが 1 つでも行頭にファイル名を付けさせるため（-H は POSIX に無い）。
// LC_ALL=C は、GNU grep が UTF-8 として不正なバイトを含むファイルをバイナリ扱いして行を出さなくなるのを防ぎ、
// gawk の文字単位の処理を避けて速くするため。
const LIST_SCRIPT = `cd "$HOME/.claude" 2>/dev/null || exit 0
set --
[ -f history.jsonl ] && set -- history.jsonl
for f in sessions/*.json; do
  [ -f "$f" ] && set -- "$@" "$f"
done
if [ $# -gt 0 ]; then
  LC_ALL=C awk 'FILENAME == "history.jsonl" { print "h" $0; next }
FNR == 1 { print "s" }
{ print "S" $0 }' "$@"
fi
[ -d projects ] || exit 0
LC_ALL=C find projects -path 'projects/*/*' -type d -prune -o -path 'projects/*/*.jsonl' -type f -exec grep -F -e '"role":"user"' -e '"role":"assistant"' /dev/null {} + 2>/dev/null |
  LC_ALL=C grep -v -F '"type":"tool_result"' |
  LC_ALL=C awk 'function flush() {
  if (f != "") {
    print "f" n " " f
    if (u != "") print "u" u
  }
}
{
  p = index($0, ".jsonl:")
  if (!p) next
  path = substr($0, 1, p + 5)
  if (path != f) {
    flush()
    f = path
    n = 0
    u = ""
  }
  if (index($0, "\\"type\\":\\"text\\"") || (index($0, "\\"content\\":\\"") && !index($0, "\\"type\\":\\"tool_use\\""))) {
    n++
    if (u == "" && index($0, "\\"role\\":\\"user\\"")) u = substr($0, p + 7)
  }
}
END { flush() }'
exit 0`;

// Python の Path(p).name（PurePosixPath）。空の部分と "." を除いた最後の部分
function pathName(p) {
  const parts = p.split("/").filter((x) => x !== "" && x !== ".");
  return parts.length ? parts[parts.length - 1] : "";
}

function projectNameOf(p) {
  return typeof p === "string" && p ? pathName(p) : UNKNOWN_PROJECT;
}

// Python の " ".join(text.split()) の先頭 maxLen 文字（コードポイント）。空白の判定は str.isspace() と同じ文字
// （pyStrip が落とす文字）にそろえる。結果は後ろへ足されていくだけなので、maxLen 文字そろった時点で打ち切っても
// 全体を詰めてから切った場合と同じになる。巨大な本文の 1 件で 0.5 秒を超えないよう、全体は見ない（spec N-7）
function collapsedPrefix(text, maxLen) {
  const out = []; // コードポイントの列
  let pendingSpace = false;
  for (const ch of text) {
    if (pyStrip(ch) === "") {
      // 語と語の間だけに 1 つ入れる（先頭・末尾の空白は捨てる）
      if (out.length) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      out.push(" ");
      pendingSpace = false;
    }
    out.push(ch);
    if (out.length >= maxLen) break;
  }
  return out.slice(0, maxLen).join("");
}

function previewOf(line) {
  if (!line) return "";
  for (const entry of parseJsonl(line)) {
    const m = messageOf(entry);
    if (m && m.role === "user") return collapsedPrefix(m.text, PREVIEW_MAXLEN);
  }
  return "";
}

// マシン側の出力を、history の行・sessions/*.json の中身・セッションファイルごとの要約に分ける
async function parseListOutput(text, pace) {
  const historyLines = [];
  const sessionFiles = [];
  const files = new Map(); // sid -> {count, firstUser}
  let current = null;
  for (const line of text.split("\n")) {
    await pace();
    const kind = line[0];
    const rest = line.slice(1);
    if (kind === "h") {
      historyLines.push(rest);
    } else if (kind === "s") {
      sessionFiles.push([]);
    } else if (kind === "S") {
      if (sessionFiles.length) sessionFiles[sessionFiles.length - 1].push(rest);
    } else if (kind === "f") {
      const sp = rest.indexOf(" ");
      const path = rest.slice(sp + 1);
      const base = path.slice(path.lastIndexOf("/") + 1);
      const sid = base.slice(0, -".jsonl".length);
      current = { count: Number.parseInt(rest.slice(0, sp), 10) || 0, firstUser: "" };
      // 同じ session_id が複数のプロジェクトにあるとき、Python 版は iterdir の順で最初のものを使う。
      // その順は再現できないので、マシン側で最初に出てきたものを使う
      if (!files.has(sid)) files.set(sid, current);
    } else if (kind === "u") {
      if (current) current.firstUser = rest;
    }
  }
  return { historyLines, sessionFiles, files };
}

async function collectFromHistory(lines, sessions, pace) {
  for (const entry of await parseJsonlAsync(lines.join("\n"), pace)) {
    await pace();
    if (!isDict(entry)) continue;
    const sid = entry.sessionId;
    if (!sid) continue;
    const rawDisplay = getOr(entry, "display", "");
    const display = typeof rawDisplay === "string" ? pyStrip(rawDisplay) : "";
    const timestamp = getOr(entry, "timestamp", 0);
    const project = getOr(entry, "project", "");

    if (!sessions.has(sid)) {
      sessions.set(sid, {
        session_id: sid,
        project,
        project_name: projectNameOf(project),
        session_name: display || NO_NAME,
        first_ts: timestamp,
        last_ts: timestamp,
        prompts: [],
      });
    }
    const sess = sessions.get(sid);
    if (timestamp < sess.first_ts) sess.first_ts = timestamp;
    if (timestamp > sess.last_ts) {
      sess.last_ts = timestamp;
      sess.project = project;
      sess.project_name = projectNameOf(project);
    }
    if (display) sess.prompts.push(display);
  }
}

async function collectFromSessionFiles(files, pace) {
  const winSessions = new Map();
  for (const lines of files) {
    await pace();
    let entry;
    try {
      entry = JSON.parse(lines.join("\n"));
    } catch {
      continue; // 壊れた JSON は読み飛ばす（Python 版の JSONDecodeError と同じ）
    }
    if (!isDict(entry)) continue;
    const sid = entry.sessionId;
    if (!sid) continue;
    const timestamp = getOr(entry, "startedAt", 0);
    const cwd = getOr(entry, "cwd", "");
    const projectName = projectNameOf(cwd);
    const w = winSessions.get(sid);
    if (!w) {
      winSessions.set(sid, {
        session_id: sid,
        project: cwd,
        project_name: projectName,
        session_name: NO_NAME,
        first_ts: timestamp,
        last_ts: timestamp,
        prompts: [],
      });
    } else {
      if (timestamp < w.first_ts) w.first_ts = timestamp;
      if (timestamp > w.last_ts) {
        w.last_ts = timestamp;
        w.project = cwd;
        w.project_name = projectName;
      }
    }
  }
  return winSessions;
}

// last_ts の降順。同じ値は 0 を返して元の順を保つ
const byLastTsDesc = (a, b) => (a.last_ts < b.last_ts ? 1 : a.last_ts > b.last_ts ? -1 : 0);

function isSlashOnly(sess) {
  return sess.prompts.length > 0 && sess.prompts.every((d) => SKIP_CMDS.has(d));
}

// partial: 1 行が分割単位を超えて読み飛ばされた（spec E-6）。読み飛ばした行以外の結果はそのまま返す
// pause は区切り（spec N-7、lib/pace.js）。渡しても結果は変わらない
export async function loadSessions(exec, machine, { chunkSize, timeout, pause } = {}) {
  const pace = toPacer(pause);
  const { text, partial } = await readChunked(exec, machine, LIST_SCRIPT, [], { chunkSize, timeout, pause: pace });
  const { historyLines, sessionFiles, files } = await parseListOutput(text, pace);

  const sessions = new Map();
  await collectFromHistory(historyLines, sessions, pace);
  // history.jsonl 側を優先し、sessions/*.json は history に無いものだけ補う
  for (const [sid, entry] of await collectFromSessionFiles(sessionFiles, pace)) {
    if (!sessions.has(sid)) sessions.set(sid, entry);
  }

  const sorted = [...sessions.values()].filter((s) => !isSlashOnly(s));
  // Python の sorted(reverse=True) と同じく、同じ last_ts は元の順を保つ（Array.prototype.sort は安定）
  sorted.sort(byLastTsDesc);

  const result = [];
  for (const s of sorted) {
    await pace();
    const file = files.get(String(s.session_id));
    if (!file || file.count <= 0) continue; // 本文メッセージが 0 件のセッションは除く
    result.push({
      machine,
      session_id: s.session_id,
      project: s.project,
      project_name: s.project_name,
      session_name: s.session_name,
      first_ts: s.first_ts,
      last_ts: s.last_ts,
      msg_count: file.count,
      preview: previewOf(file.firstUser),
    });
  }
  return { sessions: result, partial };
}

export function mergeSessions(lists) {
  return lists.flat().sort(byLastTsDesc);
}

function todayStartOf(nowMs) {
  return new Date(nowMs).setHours(0, 0, 0, 0);
}

export function filterSessions(sessions, filter, nowMs) {
  switch (filter?.kind) {
    case "today": {
      const start = todayStartOf(nowMs);
      return sessions.filter((s) => s.last_ts >= start);
    }
    case "week": {
      const start = nowMs - 7 * DAY_MS;
      return sessions.filter((s) => s.last_ts >= start);
    }
    case "project":
      return sessions.filter((s) => s.project_name === filter.name);
    default:
      return sessions.slice();
  }
}

export function filterCounts(sessions, nowMs) {
  const counts = new Map(); // Map は挿入順を保つので、そのまま初出順になる
  for (const s of sessions) counts.set(s.project_name, (counts.get(s.project_name) ?? 0) + 1);
  return {
    all: sessions.length,
    today: filterSessions(sessions, { kind: "today" }, nowMs).length,
    week: filterSessions(sessions, { kind: "week" }, nowMs).length,
    projects: [...counts].map(([name, count]) => ({ name, count })),
  };
}

// Python 版 UI の relTime と同じ。未来の時刻（差が負）は「たった今」になる
export function relativeTime(tsMs, nowMs) {
  const d = nowMs - tsMs;
  const m = Math.floor(d / 60_000);
  const h = Math.floor(d / 3_600_000);
  const dy = Math.floor(d / DAY_MS);
  if (m < 1) return "たった今";
  if (m < 60) return `${m}分前`;
  if (h < 24) return `${h}時間前`;
  if (dy === 1) return "昨日";
  return `${dy}日前`;
}
