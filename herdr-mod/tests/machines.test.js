// テスト 1〜5: マシンと読み込み（spec 4.1、E-2、E-4）
// 契約: docs/work/herdr-app-resume-mod/design.md「lib/machines.js」「lib/sessions.js」
// lib は各テストの中で importLib する（Red の理由をテストごとに見分けるため）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { importLib } from "./helpers/lib.js";
import { makeLocalExec } from "./helpers/local-exec.js";
import { HOME_A, HOME_B, HOME_EMPTY, SID } from "./helpers/fixtures.js";

// herdr の machines() と同じ形（herdr.d.ts: { name: string | null; layout }[]）
const machineList = (...names) => names.map((name) => ({ name, layout: "ready" }));

const byMachine = (list, machine) => list.find((e) => e.machine === machine);

// 指定マシンの exec 呼び出しだけを、herdr と同じ文言の timeout で失敗させる exec。
// local-exec に短い timeout と、終わらないコマンドを渡して、本物の timeout を起こす。
function withTimeoutOn(baseExec, slowMachine, timeoutMs = 1000) {
  return (cmd, args = [], opts = {}) => {
    if ((opts.on ?? null) !== slowMachine) return baseExec(cmd, args, opts);
    return baseExec("sh", ["-c", "exec sleep 5"], { ...opts, timeout: timeoutMs });
  };
}

test("[T1] probeMachines: sh が無いマシンは unsupported、拒否されるマシンは unreachable、通るマシンは ok", async () => {
  const exec = makeLocalExec({
    machines: {
      "": { home: null, kind: "nosh" }, // この PC（Windows 相当）
      wsl: { home: HOME_A, kind: "ok" },
      remote: { home: null, kind: "unreachable" },
    },
  });
  const { probeMachines } = await importLib("machines");
  const statuses = await probeMachines(exec, machineList(null, "wsl", "remote"));
  assert.deepEqual(statuses, [
    { name: null, status: "unsupported" },
    { name: "wsl", status: "ok" },
    { name: "remote", status: "unreachable" },
  ]);
});

test("[T1] collectFromMachines: 未対応・接続できないマシンは errors に入り、他のマシンの結果は返る", async () => {
  const exec = makeLocalExec({
    machines: {
      "": { home: null, kind: "nosh" },
      wsl: { home: HOME_A, kind: "ok" },
      remote: { home: null, kind: "unreachable" },
    },
  });
  const { probeMachines, collectFromMachines, machineMessage } = await importLib("machines");
  const { loadSessions } = await importLib("sessions");
  const statuses = await probeMachines(exec, machineList(null, "wsl", "remote"));
  const { results, errors } = await collectFromMachines(statuses, async (m) => (await loadSessions(exec, m)).sessions);

  assert.equal(results.length, 1);
  assert.equal(results[0].machine, "wsl");
  assert.ok(results[0].value.length > 0);
  assert.ok(results[0].value.some((s) => s.session_id === SID.LIST_BASIC));
  assert.ok(results[0].value.every((s) => s.machine === "wsl"));

  assert.equal(errors.length, 2);
  const local = byMachine(errors, null);
  const remote = byMachine(errors, "remote");
  assert.equal(local.status, "unsupported");
  assert.equal(remote.status, "unreachable");
  assert.equal(machineMessage(local), "この PC（Windows）は対象外です（WSL のみ対応）");
  assert.equal(machineMessage(remote), "remote: 接続できません");
});

test("[T1] collectFromMachines: ok 以外のマシンでは fn を呼ばない", async () => {
  const { collectFromMachines } = await importLib("machines");
  const called = [];
  const { results, errors } = await collectFromMachines(
    [
      { name: null, status: "unsupported" },
      { name: "wsl", status: "ok" },
      { name: "remote", status: "unreachable" },
    ],
    async (m) => {
      called.push(m);
      return `value-of-${m}`;
    },
  );
  assert.deepEqual(called, ["wsl"]);
  assert.deepEqual(results, [{ machine: "wsl", value: "value-of-wsl" }]);
  assert.deepEqual(errors.map((e) => [e.machine, e.status]).sort(), [["remote", "unreachable"], [null, "unsupported"]].sort());
});

test("[T1・R1-2] machineMessage: マシン名が null なら「この PC」、名前があればその名前を前に付ける。対象外は「WSL のみ対応」と添える", async () => {
  const { machineMessage } = await importLib("machines");
  assert.equal(machineMessage({ machine: null, status: "unsupported", message: "x" }), "この PC（Windows）は対象外です（WSL のみ対応）");
  assert.equal(machineMessage({ machine: "mac", status: "unsupported", message: "x" }), "mac は対象外です（WSL のみ対応）");
  assert.equal(machineMessage({ machine: null, status: "unreachable", message: "x" }), "この PC: 接続できません");
  assert.equal(machineMessage({ machine: "wsl", status: "unreachable", message: "x" }), "wsl: 接続できません");
});

test("[T2] machineLabelVisible: ok のマシンが 1 台なら false、2 台以上なら true", async () => {
  const { machineLabelVisible } = await importLib("machines");
  assert.equal(machineLabelVisible([{ name: "wsl", status: "ok" }]), false);
  assert.equal(
    machineLabelVisible([
      { name: null, status: "unsupported" },
      { name: "wsl", status: "ok" },
      { name: "remote", status: "unreachable" },
    ]),
    false,
    "ok 以外のマシンは数えない",
  );
  assert.equal(machineLabelVisible([{ name: null, status: "ok" }, { name: "wsl", status: "ok" }]), true);
  assert.equal(machineLabelVisible([]), false);
});

test("[T2] machineLabelVisible: probeMachines の結果（HOME_A と HOME_B の 2 台）では true、1 台では false", async () => {
  const exec = makeLocalExec({
    machines: {
      "": { home: HOME_A, kind: "ok" },
      wsl: { home: HOME_B, kind: "ok" },
      win: { home: null, kind: "nosh" },
    },
  });
  const { probeMachines, machineLabelVisible } = await importLib("machines");
  assert.equal(machineLabelVisible(await probeMachines(exec, machineList(null, "wsl", "win"))), true);
  assert.equal(machineLabelVisible(await probeMachines(exec, machineList("wsl", "win"))), false);
});

test("[T3] loadSessions: .claude が無いホームはエラーにならず 0 件", async () => {
  const exec = makeLocalExec({ machines: { "": { home: HOME_EMPTY, kind: "ok" } } });
  const { loadSessions } = await importLib("sessions");
  assert.deepEqual((await loadSessions(exec, null)).sessions, []);
});

test("[T3] collectFromMachines: .claude が無いマシンは errors ではなく 0 件の結果になる", async () => {
  const exec = makeLocalExec({
    machines: {
      "": { home: HOME_A, kind: "ok" },
      empty: { home: HOME_EMPTY, kind: "ok" },
    },
  });
  const { probeMachines, collectFromMachines } = await importLib("machines");
  const { loadSessions } = await importLib("sessions");
  const statuses = await probeMachines(exec, machineList(null, "empty"));
  assert.deepEqual(statuses, [{ name: null, status: "ok" }, { name: "empty", status: "ok" }]);
  const { results, errors } = await collectFromMachines(statuses, async (m) => (await loadSessions(exec, m)).sessions);
  assert.deepEqual(errors, []);
  assert.deepEqual(byMachine(results, "empty").value, []);
  assert.ok(byMachine(results, null).value.length > 0);
});

test("[T4] 同じ session_id が 2 台にあっても、マシンと session_id の組で別のセッションになる", async () => {
  const exec = makeLocalExec({
    machines: {
      "": { home: HOME_A, kind: "ok" },
      wsl: { home: HOME_B, kind: "ok" },
    },
  });
  const { sessionKey } = await importLib("machines");
  const { loadSessions, mergeSessions } = await importLib("sessions");
  const merged = mergeSessions([(await loadSessions(exec, null)).sessions, (await loadSessions(exec, "wsl")).sessions]);

  const same = merged.filter((s) => s.session_id === SID.LIST_BASIC);
  assert.equal(same.length, 2, "両方のマシンの LIST_BASIC が残る");
  assert.deepEqual(same.map((s) => s.machine).sort(), ["wsl", null].sort());
  assert.notEqual(same[0].last_ts, same[1].last_ts, "home-a と home-b で時刻が違う（別のセッションとして読まれている）");

  const keys = merged.map((s) => sessionKey(s.machine, s.session_id));
  assert.equal(new Set(keys).size, merged.length, "マシンと session_id の組は一意");
});

test("[T4] sessionKey: machine が null なら空文字、タブで session_id とつなぐ", async () => {
  const { sessionKey } = await importLib("machines");
  assert.equal(sessionKey(null, SID.LIST_BASIC), `\t${SID.LIST_BASIC}`);
  assert.equal(sessionKey("wsl", SID.LIST_BASIC), `wsl\t${SID.LIST_BASIC}`);
  assert.notEqual(sessionKey(null, SID.LIST_BASIC), sessionKey("wsl", SID.LIST_BASIC));
});

test("[T5] あるマシンの exec が timeout しても、そのマシンだけがエラーになり、他のマシンの結果は返る", async () => {
  const base = makeLocalExec({
    machines: {
      "": { home: HOME_A, kind: "ok" },
      slow: { home: HOME_A, kind: "ok" },
    },
  });
  const exec = withTimeoutOn(base, "slow");
  const { collectFromMachines, machineMessage } = await importLib("machines");
  const { loadSessions } = await importLib("sessions");
  const statuses = [{ name: null, status: "ok" }, { name: "slow", status: "ok" }];
  const { results, errors } = await collectFromMachines(statuses, async (m) => (await loadSessions(exec, m)).sessions);

  assert.equal(results.length, 1);
  assert.equal(results[0].machine, null);
  assert.ok(results[0].value.some((s) => s.session_id === SID.LIST_BASIC));

  assert.equal(errors.length, 1);
  assert.equal(errors[0].machine, "slow");
  assert.match(errors[0].message, /took longer than/);
  assert.equal(machineMessage(errors[0]), `slow: ${errors[0].message}`);
});

test("[T5] collectFromMachines: fn が例外を投げたマシンだけが errors に入り、他のマシンの結果は返る", async () => {
  const { collectFromMachines, machineMessage } = await importLib("machines");
  const { results, errors } = await collectFromMachines(
    [{ name: null, status: "ok" }, { name: "wsl", status: "ok" }],
    async (m) => {
      if (m === "wsl") throw new Error("boom");
      return "fine";
    },
  );
  assert.deepEqual(results, [{ machine: null, value: "fine" }]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].machine, "wsl");
  assert.equal(errors[0].message, "boom");
  assert.equal(machineMessage(errors[0]), "wsl: boom");
});

test("[R1-2・R10-6] isUnsupportedNotice: machineMessage が対象外のときに作る文言だけ true", async () => {
  const { isUnsupportedNotice, machineMessage } = await importLib("machines");
  assert.equal(isUnsupportedNotice(machineMessage({ machine: null, status: "unsupported", message: "" })), true);
  assert.equal(isUnsupportedNotice(machineMessage({ machine: "mac", status: "unsupported", message: "" })), true);
  assert.equal(isUnsupportedNotice(machineMessage({ machine: "wsl", status: "unreachable", message: "" })), false);
  assert.equal(isUnsupportedNotice(machineMessage({ machine: "wsl", status: "error", message: "timeout" })), false);
  assert.equal(isUnsupportedNotice("wsl: gh が見つからないため確認できません"), false);
  assert.equal(isUnsupportedNotice(""), false);
  assert.equal(isUnsupportedNotice(null), false);
});
