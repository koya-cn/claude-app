// 全マシンの一覧・検索・未完了走査を取りまとめる（spec R1-2・R1-3・E-2・E-6）。
// statuses は probeMachines の戻り値。調べ直すかどうかは画面が決める。
import { collectFromMachines, machineLabelVisible, machineMessage } from "./machines.js";
import { loadSessions, mergeSessions } from "./sessions.js";
import { searchMachine, sortHits } from "./search.js";
import { loadDoneMap, scanIncomplete, sortCandidates } from "./incomplete.js";
import { toPacer } from "./pace.js";

// fn(machine) は {<field>: 配列, partial} を返す。結果は statuses の順に連結する
async function collect(statuses, field, fn) {
  const { results, errors } = await collectFromMachines(statuses, fn);
  return {
    lists: results.map((r) => r.value[field]),
    errors: errors.map(machineMessage),
    partial: results.some((r) => r.value.partial === true),
    showMachine: machineLabelVisible(statuses),
  };
}

// 区切り（spec N-7）は全マシンで 1 つの時計を共有する。pause を渡しても結果は変わらない
const withPacer = (opts) => ({ ...opts, pause: toPacer(opts.pause) });

export async function listAll(exec, statuses, opts = {}) {
  opts = withPacer(opts);
  const { lists, ...rest } = await collect(statuses, "sessions", (m) => loadSessions(exec, m, opts));
  return { sessions: mergeSessions(lists), ...rest };
}

export async function searchAll(exec, statuses, keyword, opts = {}) {
  if (!keyword) return { hits: [], errors: [], partial: false, showMachine: machineLabelVisible(statuses) };
  opts = withPacer(opts);
  const { lists, ...rest } = await collect(statuses, "results", (m) => searchMachine(exec, m, keyword, opts));
  return { hits: sortHits(lists.flat()), ...rest };
}

export async function scanAll(exec, statuses, opts = {}) {
  opts = withPacer(opts);
  const { lists, ...rest } = await collect(statuses, "candidates", async (m) => {
    // 完了ファイルの読み込みの失敗も、そのマシンのエラーとして扱う（spec E-3）
    const doneMap = await loadDoneMap(exec, m);
    return scanIncomplete(exec, m, { ...opts, strict: false, doneMap });
  });
  return { candidates: sortCandidates(lists.flat()), ...rest };
}
