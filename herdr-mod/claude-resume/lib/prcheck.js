// 候補の PR の状態をまとめて確かめる（spec R9・R10-15）。
// Python 版 check_pr_states を、マシンごとに分けたもの（gh の有無・保存先・JSONL の場所はマシンごとに違う）。
import { machineMessage, sessionKey } from "./machines.js";
import { loadSessionEntries } from "./detail.js";
import { extractPrHintsAsync, ghAvailableOn, makePrDeps, resolvePrState } from "./prstate.js";
import { toPacer } from "./pace.js";
import { machineName } from "./viewtext.js";

const EMPTY_CACHE = { prs: {}, links: {} };

// Python 版 check_pr_states の work() が返す error の item と同じ形
function errorItem(err) {
  return {
    status: "error", repo: null, number: null, url: "", title: "",
    base: "", head: "", merged_to_default: false, source: "",
    branch: null, error: `判定に失敗: ${err?.message ?? String(err)}`,
  };
}

// tasks（引数なしの async 関数）を同時に limit 件まで走らせる。結果は渡した順
async function runLimited(tasks, limit) {
  const results = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await tasks[i]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), tasks.length) }, worker));
  return results;
}

// 候補のあるマシンを statuses の順に並べる。statuses に無いマシンは unreachable とみなし、候補の順で後ろに足す
function machinesToCheck(statuses, candidates) {
  const withCands = new Set(candidates.map((c) => c.machine ?? null));
  const listed = statuses.filter((s) => withCands.has(s.name ?? null)).map((s) => ({ name: s.name ?? null, status: s.status }));
  const known = new Set(statuses.map((s) => s.name ?? null));
  const extra = [...withCands].filter((m) => !known.has(m)).map((name) => ({ name, status: "unreachable" }));
  return [...listed, ...extra];
}

export async function checkPrStates(
  exec,
  statuses,
  candidates,
  { caches = {}, refresh = false, nowSec, concurrency = 6, chunkSize, timeout, pause } = {},
) {
  // 並行する候補の判定で 1 つの時計を共有する（spec N-7）
  const pace = toPacer(pause);
  const errors = [];
  const targets = machinesToCheck(statuses, candidates);
  // gh の有無はマシンごとに並行に調べ、errors は statuses の順にそろえる
  const ghResults = await Promise.all(
    targets.map((t) => (t.status === "ok" ? ghAvailableOn(exec, t.name) : Promise.resolve(false))),
  );
  const checkable = new Set();
  targets.forEach((t, i) => {
    if (t.status !== "ok") errors.push(machineMessage({ machine: t.name, status: t.status, message: "" }));
    else if (!ghResults[i]) errors.push(`${machineName(t.name)}: gh が見つからないため確認できません`);
    else checkable.add(t.name);
  });

  const items = {};
  const updates = {};
  const tasks = candidates
    .filter((c) => checkable.has(c.machine ?? null))
    .map((c) => async () => {
      const m = c.machine ?? null;
      const key = sessionKey(m, c.session_id);
      try {
        const { entries } = await loadSessionEntries(exec, m, c.session_id, { chunkSize, timeout, pause: pace });
        const hints = await extractPrHintsAsync(entries, pace);
        const deps = { ...makePrDeps(exec, m), ghAvailable: true, hints, nowSec };
        const [, item, prEntry, linkEntry] = await resolvePrState(c, deps, caches[m ?? ""] ?? EMPTY_CACHE, refresh);
        items[key] = item;
        if (prEntry || linkEntry) {
          const u = (updates[m ?? ""] ??= { prs: {}, links: {} });
          if (prEntry) u.prs[prEntry[0]] = prEntry[1];
          if (linkEntry) u.links[c.session_id] = linkEntry;
        }
      } catch (err) {
        // 1 候補の失敗で残りを止めない。その候補の保存は更新しない（spec R9-1）
        items[key] = errorItem(err);
      }
    });
  await runLimited(tasks, concurrency);
  return { items, updates, errors };
}
