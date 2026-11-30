// 複数マシンの扱い。どのマシンで sh が動くかを調べ、マシンごとの処理の失敗を他のマシンに広げない。
import { shellCall, classifyExecError } from "./remote.js";

const PROBE = shellCall("printf ok");

// machines は herdr の machines() の形（{ name: string | null, ... }[]）。
// 全マシンを並行に調べるが、返す順は入力の順にそろえる（画面の並びを毎回同じにするため）
export async function probeMachines(exec, machines) {
  return Promise.all(
    machines.map(async ({ name }) => {
      try {
        await exec(PROBE.cmd, PROBE.args, { on: name });
        return { name, status: "ok" };
      } catch (e) {
        return { name, status: classifyExecError(e) === "not_found" ? "unsupported" : "unreachable" };
      }
    }),
  );
}

const STATUS_LABEL = { unsupported: "未対応", unreachable: "接続できません" };

// ok のマシンだけで fn を並行に動かす。1 台の失敗（timeout を含む）は errors に入れ、他の台の結果は返す
export async function collectFromMachines(statuses, fn) {
  const outcomes = await Promise.all(
    statuses.map(async ({ name, status }) => {
      if (status !== "ok") return { error: { machine: name, status, message: STATUS_LABEL[status] ?? status } };
      try {
        return { result: { machine: name, value: await fn(name) } };
      } catch (e) {
        return { error: { machine: name, status: "error", message: String(e?.message ?? e) } };
      }
    }),
  );
  return {
    results: outcomes.filter((o) => o.result).map((o) => o.result),
    errors: outcomes.filter((o) => o.error).map((o) => o.error),
  };
}

// 対象マシンが 1 台だけなら、各行のマシン名は情報にならないので出さない
export function machineLabelVisible(statuses) {
  return statuses.filter((s) => s.status === "ok").length >= 2;
}

export function machineMessage(err) {
  const name = err.machine ?? "この PC";
  const label = STATUS_LABEL[err.status];
  return `${name}: ${label ?? err.message}`;
}

// 同じ session_id が別のマシンにもありうるので、マシンと組にして区別する
export function sessionKey(machine, sessionId) {
  return `${machine ?? ""}\t${sessionId}`;
}
