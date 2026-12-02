// 画面の文言と集計（同期・純粋。spec 4.10）。文言は Python 版 UI（claude-resume.py）に合わせる。
import { isUnsupportedNotice, sessionKey } from "./machines.js";

export const PARTIAL_TEXT = "一部の行を読み込めませんでした";
export const SEARCH_PARTIAL_TEXT = "一致が多いため一部のみ表示しています";

export function machineName(machine) {
  return machine ?? "この PC";
}

// 別マシンの同じ session_id を取り違えないよう、マシンと組で探す
export function findSession(sessions, machine, sid) {
  return sessions.find((s) => (s.machine ?? null) === (machine ?? null) && s.session_id === sid) ?? null;
}

// 件数の降順。Array.prototype.sort は安定なので、同数なら先に出たものが先に残る
export function incompleteProjects(cands) {
  const counts = new Map();
  for (const c of cands) counts.set(c.project_name, (counts.get(c.project_name) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

export function filterByProject(cands, name) {
  return name === "all" ? cands : cands.filter((c) => c.project_name === name);
}

export function prBadge(item) {
  if (!item || item.status === "no_pr") return null;
  const num = item.number ? `#${item.number}` : "PR";
  const text = {
    merged: `${num} ${item.base || "?"} にマージ済み`,
    closed: `${num} クローズ（未マージ）`,
    open: `${num} オープン中`,
    error: "PR 状態を取得できませんでした",
  }[item.status];
  return text === undefined ? null : { text, status: item.status };
}

const BULK_PREVIEW = 5;

export function bulkConfirmText(targets, items) {
  const lines = targets.slice(0, BULK_PREVIEW).map((c) => {
    const number = items[sessionKey(c.machine, c.session_id)]?.number;
    // Python 版は番号が無いと undefined と出る。画面に出さないため「?」にする
    return `・#${number ?? "?"} ${c.project_name}`;
  });
  if (targets.length > BULK_PREVIEW) lines.push(`…ほか${targets.length - BULK_PREVIEW}件`);
  return [`マージ済みの${targets.length}件を完了にします。`, "", ...lines, "", "実行しますか？"].join("\n");
}

const TRIAGE_CATS = [
  ["A", "中断・保留中"],
  ["B", "最終工程が残る"],
  ["C", "未着手"],
];

export function triageView(triage, projectName) {
  const items = triage?.items;
  if (items === null || items === undefined) return { kind: "raw", text: triage?.raw || "（該当なし）" };
  if (items.length === 0) return { kind: "empty", text: "やり残しは検出されませんでした" };
  const shown = projectName && projectName !== "all" ? items.filter((it) => it.project_name === projectName) : items;
  if (shown.length === 0) return { kind: "empty", text: "このプロジェクトに該当するやり残しはありません" };
  const groups = TRIAGE_CATS.map(([cat, label]) => ({ cat, label, items: shown.filter((it) => it.category === cat) }))
    .filter((g) => g.items.length > 0);
  return { kind: "groups", groups };
}

// Python 版 diffStaleSessions と同じ。署名は incompleteSignature の「<件数>|<sid>:<last_ts>|...」で、
// last_ts に「:」を含みうるので最初の「:」で分ける
export function staleSessions(oldSignature, cands) {
  const prev = new Map();
  for (const part of (oldSignature || "").split("|").slice(1)) {
    const idx = part.indexOf(":");
    if (idx > 0) prev.set(part.slice(0, idx), part.slice(idx + 1));
  }
  return (cands || []).filter((c) => {
    const pt = prev.get(c.session_id);
    return pt === undefined || String(pt) !== String(c.last_ts);
  });
}

const STALE_PROJECTS_MAX = 6;

export function staleProjectsText(stale) {
  const names = [...new Set(stale.map((c) => c.project_name))];
  const head = names.slice(0, STALE_PROJECTS_MAX).join(" / ");
  return names.length > STALE_PROJECTS_MAX ? `${head} …` : head;
}

// 上部の帯に出す行（spec R10-6）。空を除き、同じ文言は最初の 1 回だけ残す。対象外のマシンはお知らせ、ほかは警告
export function noticeLines(lines) {
  const seen = new Set();
  const out = [];
  for (const text of lines) {
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push({ text, kind: isUnsupportedNotice(text) ? "info" : "warning" });
  }
  return out;
}
