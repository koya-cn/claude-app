// 完了の書き込みを並べるキュー（spec R7-3・R10-14・E-3）。
// saveDone は「読み込み → 変更 → 書き込み」なので、同じマシンで重なると後の書き込みが先の記録を消す。
// そのためマシンごとに 1 件ずつ順に流す。マシンが違えば並んでよい。
import { saveDone } from "./incomplete.js";

export function createDoneQueue(exec) {
  // マシン（null はこの PC）ごとの、最後に並べた書き込みの完了（成否は問わない）
  const tails = new Map();

  function markDone(machine, sid, lastTs) {
    const key = machine ?? "";
    const prev = tails.get(key) ?? Promise.resolve();
    const job = prev.then(() => saveDone(exec, machine, sid, lastTs));
    // 失敗しても次の書き込みを止めないよう、後続がつなぐ先は成否を握りつぶしたものにする
    tails.set(key, job.catch(() => {}));
    return job;
  }

  async function markMany(cands) {
    const done = [];
    const failed = [];
    for (const candidate of cands) {
      try {
        await markDone(candidate.machine ?? null, candidate.session_id, candidate.last_ts);
        done.push(candidate);
      } catch (err) {
        failed.push({ candidate, message: err?.message ?? String(err) });
      }
    }
    return { done, failed };
  }

  return { markDone, markMany };
}
