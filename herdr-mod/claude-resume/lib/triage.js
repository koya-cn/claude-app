// AI トリアージ（spec 4.8）。契約: docs/work/herdr-app-resume-mod/design.md「lib/triage.js」
import { pyStrip, pyInt } from "./jsonl.js";
import { shellCall } from "./remote.js";

const JST_OFFSET_MS = 9 * 3600 * 1000;
const pad2 = (n) => String(n).padStart(2, "0");

// Python 版 format_timestamp(ts_ms)（"%m/%d %H:%M"、JST）
function formatTsMs(tsMs) {
  const d = new Date(Math.floor(tsMs) + JST_OFFSET_MS);
  return `${pad2(d.getUTCMonth() + 1)}/${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

const cut = (s, n) => [...s].slice(0, n).join("");

export function buildTriagePrompt(cands) {
  const lines = [
    "以下は Claude CLI のセッションのうち、未完了の疑いがあるものの一覧です。",
    "各セッションが本当に「やり残し」かを判断し、ノイズ（会話の自然な終了・",
    "質問への回答済み・既に完了）は除外してください。",
    "残ったものを次の3カテゴリに分類してください。",
    "  A: 中断・保留中（再開待ち）",
    "  B: ほぼ完了・最終工程が残る（PR作成 / マージ / 実機確認 など）",
    "  C: 議論・調査のみで未着手",
    "",
    "【除外（配列に含めない）の判断基準】次のいずれかに当てはまれば「完了」とみなす:",
    "  ・末尾AIが作業完了を報告している（できました / 完了 / マージ・コミット・プッシュ済み等）",
    "  ・AIの回答や成果物提示でユーザーが納得し、自然に会話が終わっている",
    "  ・末尾が締めの確認/提案質問（解決しましたか? / 何をしますか? / 必要ならお知らせください 等）",
    "  ・AIが番号付きの選択肢メニューを出して次の指示を待っているだけ",
    "  ・残作業は別セッションへ引き継ぎ済み、または「特に作業はありません」と明言",
    "逆に A/B/C に残すのは、タスク続行の明確な承認待ち・実装/対応のやり残し・",
    "外部待ち(blocked)・未対応のチェックリスト項目が実際に残っている場合に限る。",
    "signals が「完了報告なし」のみの候補は確信度が低い。迷ったら除外してよい。",
    "",
    "出力は JSON 配列のみ。前置き・説明・コードフェンス(```)は一切付けないこと。",
    '各要素の形式: {"n": セッション番号(整数), "cat": "A" | "B" | "C", "note": "残作業を簡潔に(日本語・60字以内)"}',
    "優先度（やり残しの確度・重要度）の高い順に並べること。",
    "",
  ];
  cands.forEach((c, k) => {
    const tier = c.tier ?? "";
    lines.push(`Session ${k + 1} (${c.project_name}, ${formatTsMs(c.last_ts)}, tier=${tier}):`);
    lines.push(`  intent: ${c.intent}`);
    lines.push(`  signals: ${c.signals.join(", ")}`);
    const lastAi = pyStrip(String(c.last_ai).split("\n").join(" "));
    lines.push(`  末尾AI: ${cut(lastAi, 300)}`);
    lines.push("");
  });
  return lines.join("\n");
}

// Python の str(x)（None / True / False の表記を合わせる）
function pyStr(v) {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  return String(v);
}

export function parseTriageItems(raw, cands) {
  if (!raw) return null;
  let text = pyStrip(raw);
  // コードフェンスが付いた場合に備えて除去
  if (text.startsWith("```")) {
    text = text.replace(/^```[a-zA-Z]*\n?/, "");
    text = pyStrip(text.replace(/\n?```$/, ""));
  }
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return null;
  let arr;
  try {
    arr = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(arr)) return null;
  const items = [];
  for (const obj of arr) {
    if (obj === null || typeof obj !== "object" || Array.isArray(obj)) continue;
    const n = pyInt(obj.n);
    if (n === null) continue;
    const idx = n - 1;
    if (idx < 0 || idx >= cands.length) continue;
    const c = cands[idx];
    let cat = pyStrip(pyStr(Object.hasOwn(obj, "cat") ? obj.cat : "")).toUpperCase();
    if (!["A", "B", "C"].includes(cat)) cat = "C";
    items.push({
      session_id: c.session_id,
      project: c.project,
      project_name: c.project_name,
      category: cat,
      note: pyStrip(pyStr(Object.hasOwn(obj, "note") ? obj.note : "")),
      machine: c.machine,
    });
  }
  return items;
}

export function triageTimeoutSec(n) {
  return 90 + 2 * n;
}

// ok のマシンを順に調べ、最初に claude があるマシンを返す。この PC は null、どれも無ければ undefined
export async function pickClaudeMachine(exec, statuses) {
  const call = shellCall("command -v claude >/dev/null 2>&1");
  for (const s of statuses) {
    if (s.status !== "ok") continue;
    const machine = s.name ?? null;
    try {
      const r = await exec(call.cmd, call.args, { on: machine });
      if (r.code === 0) return machine;
    } catch {
      // 届かないマシンは候補から外す
    }
  }
  return undefined;
}
