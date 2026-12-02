// サイドバーの行（claude-resume-button）を押したときの動き: 専用の Space「過去の会話」で claude-resume を開く。
// 仕様: docs/work/herdr-app-resume-launcher/spec.md L-2、テスト計画: 同 test-plan.md
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// claude-resume の lib とは別の mod なので、helpers/lib.js の importLib は使わない。
// 静的 import にしないのは helpers/lib.js と同じ理由（モジュールが無いときに 1 件ずつ Red にするため）
const LAUNCHER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../claude-resume-button/lib/launcher.js");
const openResumeHome = async (deps) => (await import(pathToFileURL(LAUNCHER).href)).openResumeHome(deps);

const HOME = "過去の会話";
const MOD = { mod: "claude-resume", name: "claude-resume" };

// herdr の SpaceInfo / TabInfo / PaneInfo のうち、判定に使う項目だけを持つ架空の値
const tab = (id, index, extra = {}) => ({ id, index, name: String(index), active: false, settled: false, ...extra });
const space = (id, name, machine, tabs, extra = {}) => ({ id, index: 1, name, named: true, active: false, machine, tabs, ...extra });
const termPane = (pane, tabId) => ({ pane, terminal: `t-${pane}`, tab: tabId, title: "zsh" });
const resumePane = (pane, tabId) => ({ pane, terminal: null, mod: "claude-resume", tab: tabId, title: "claude-resume" });
const ready = (name) => ({ name, layout: "ready" });

/**
 * herdr の偽物。run は呼び出しを calls に積み、null を返す（herdr の run と同じ）。
 * - space.new: シェルのタブ 1 つを持つ Space を作る。appearAfter 回 getSpaces が呼ばれるまでは一覧に出さない
 *   （WSL の Space は作ってから spaces() に現れるまで時間がかかる。2026-11-30 実機）。neverAppear なら出さない
 * - tab.new: 指定の Space に、mod のペインを 1 つ持つタブを足す
 * - tab.close: そのタブを消す
 */
function fakeHerdr({ spaces = [], panes = [], machines = [ready(null), ready("wsl")], appearAfter = 0, neverAppear = false } = {}) {
  const h = { spaces: structuredClone(spaces), panes: structuredClone(panes), calls: [], getSpacesCount: 0, waits: 0, pending: null, seq: 0 };
  h.run = (command, args) => {
    h.calls.push([command, structuredClone(args)]);
    if (command === "space.new") {
      const id = `s-new${++h.seq}`;
      const shell = `tb-shell${h.seq}`;
      h.pending = { left: appearAfter, space: space(id, args.name, args.machine === "" ? null : args.machine, [tab(shell, 1, { active: true })], { active: true }) };
      h.panes.push(termPane(`p-shell${h.seq}`, shell));
    } else if (command === "tab.new") {
      const target = h.spaces.find((s) => s.id === args.space);
      const id = `tb-mod${++h.seq}`;
      target.tabs.push(tab(id, target.tabs.length + 1));
      h.panes.push({ pane: `p-mod${h.seq}`, terminal: null, mod: args.mod, tab: id, title: args.mod });
    } else if (command === "tab.close") {
      for (const s of h.spaces) s.tabs = s.tabs.filter((t) => t.id !== args.id);
    }
    return null;
  };
  h.getSpaces = () => {
    h.getSpacesCount++;
    if (h.pending && !neverAppear) {
      if (h.pending.left <= 0) {
        h.spaces = [...h.spaces, h.pending.space];
        h.pending = null;
      } else {
        h.pending.left--;
      }
    }
    return structuredClone(h.spaces);
  };
  h.deps = (extra = {}) => ({
    run: h.run,
    getSpaces: h.getSpaces,
    getPanes: () => structuredClone(h.panes),
    getMachines: () => structuredClone(machines),
    wait: async () => {
      h.waits++;
    },
    ...extra,
  });
  return h;
}

test("[L-2] 専用の Space に claude-resume のタブがあれば、その Space へ移ってタブを選ぶ", async () => {
  const h = fakeHerdr({
    spaces: [space("s-work", "claude-app", "wsl", [tab("tb-w", 1)], { active: true }), space("s-home", HOME, "wsl", [tab("tb-sh", 1), tab("tb-cr", 2)])],
    panes: [termPane("p1", "tb-w"), termPane("p2", "tb-sh"), resumePane("p3", "tb-cr")],
  });
  await openResumeHome(h.deps());
  assert.deepEqual(h.calls, [
    ["space.select", { id: "s-home" }],
    ["tab.select", { id: "tb-cr" }],
  ]);
});

test("[L-2] 専用の Space に claude-resume のタブが無ければ、その Space に新しく開く", async () => {
  const h = fakeHerdr({
    spaces: [space("s-home", HOME, "wsl", [tab("tb-sh", 1)])],
    panes: [termPane("p1", "tb-sh")],
  });
  await openResumeHome(h.deps());
  assert.deepEqual(h.calls, [
    ["space.select", { id: "s-home" }],
    ["tab.new", { space: "s-home", ...MOD }],
  ]);
});

test("[L-2] 専用の Space に claude-resume のタブが 2 つあれば、index の小さいほうを選ぶ（配列の順によらない）", async () => {
  const h = fakeHerdr({
    spaces: [space("s-home", HOME, "wsl", [tab("tb-3", 3), tab("tb-2", 2)])],
    panes: [resumePane("p3", "tb-3"), resumePane("p2", "tb-2")],
  });
  await openResumeHome(h.deps());
  assert.deepEqual(h.calls[1], ["tab.select", { id: "tb-2" }]);
});

test("[L-2] 専用の Space がこの PC にあっても、マシンを問わずそこへ移る", async () => {
  const h = fakeHerdr({
    spaces: [space("s-home", HOME, null, [tab("tb-cr", 1)])],
    panes: [resumePane("p1", "tb-cr")],
  });
  await openResumeHome(h.deps());
  assert.deepEqual(h.calls, [
    ["space.select", { id: "s-home" }],
    ["tab.select", { id: "tb-cr" }],
  ]);
});

test("[L-2] 名前を付けていない「過去の会話」や、「claude-resume」という Space は専用の Space とみなさない", async () => {
  const h = fakeHerdr({
    spaces: [
      space("s-unnamed", HOME, "wsl", [tab("tb-a", 1)], { named: false }),
      space("s-cr", "claude-resume", "wsl", [tab("tb-b", 1)]),
    ],
    panes: [resumePane("p1", "tb-a"), resumePane("p2", "tb-b")],
  });
  await openResumeHome(h.deps());
  assert.deepEqual(h.calls[0], ["space.new", { name: HOME, machine: "wsl", folder: "" }]);
});

test("[L-2] 専用の Space が無ければ、この PC 以外の最初のマシンに作り、claude-resume のタブを開いてからシェルのタブを閉じる", async () => {
  const h = fakeHerdr({
    spaces: [space("s-work", "claude-app", "wsl", [tab("tb-w", 1)], { active: true })],
    panes: [termPane("p1", "tb-w")],
    machines: [ready(null), ready("wsl")],
  });
  await openResumeHome(h.deps());
  assert.deepEqual(h.calls, [
    ["space.new", { name: HOME, machine: "wsl", folder: "" }],
    ["tab.new", { space: "s-new1", ...MOD }],
    ["tab.close", { id: "tb-shell1", confirmed: true }],
  ]);
  // 作った Space には claude-resume のタブだけが残る
  const home = h.spaces.find((s) => s.id === "s-new1");
  assert.deepEqual(home.tabs.map((t) => t.id), ["tb-mod2"]);
});

test("[L-2] unavailable のマシンは飛ばし、次のマシン（loading でもよい）に作る", async () => {
  const h = fakeHerdr({ machines: [ready(null), { name: "wsl", layout: "unavailable" }, { name: "mac", layout: "loading" }] });
  await openResumeHome(h.deps());
  assert.deepEqual(h.calls[0], ["space.new", { name: HOME, machine: "mac", folder: "" }]);
});

test("[L-2] この PC 以外のマシンが無ければ、この PC（machine: \"\"）に作る", async () => {
  const h = fakeHerdr({ machines: [ready(null)] });
  await openResumeHome(h.deps());
  assert.deepEqual(h.calls[0], ["space.new", { name: HOME, machine: "", folder: "" }]);
  assert.deepEqual(h.calls[1], ["tab.new", { space: "s-new1", ...MOD }]);
});

test("[L-2] 作った Space が遅れて現れても、待ちながら探し直して claude-resume のタブを開く", async () => {
  const h = fakeHerdr({ appearAfter: 2 });
  await openResumeHome(h.deps());
  assert.deepEqual(h.calls, [
    ["space.new", { name: HOME, machine: "wsl", folder: "" }],
    ["tab.new", { space: "s-new1", ...MOD }],
    ["tab.close", { id: "tb-shell1", confirmed: true }],
  ]);
  assert.equal(h.waits, 2);
});

test("[L-2] 作った Space が決めた回数探しても現れなければ、Error(\"created space not found\") を投げ、タブは足さない", async () => {
  const h = fakeHerdr({ neverAppear: true });
  await assert.rejects(openResumeHome(h.deps({ attempts: 3 })), { message: "created space not found" });
  assert.deepEqual(h.calls.map(([c]) => c), ["space.new"]);
  assert.equal(h.getSpacesCount, 4, "呼ぶ前の 1 回と、探し直しの 3 回");
  assert.equal(h.waits, 2, "探し直しの間だけ待つ");
});

test("[L-2] ほかの Space にある claude-resume のタブは使わず、専用の Space に開く", async () => {
  const h = fakeHerdr({
    spaces: [space("s-work", "claude-app", "wsl", [tab("tb-w", 1)], { active: true }), space("s-home", HOME, "wsl", [tab("tb-sh", 1)])],
    panes: [resumePane("p1", "tb-w"), termPane("p2", "tb-sh")],
  });
  await openResumeHome(h.deps());
  assert.deepEqual(h.calls, [
    ["space.select", { id: "s-home" }],
    ["tab.new", { space: "s-home", ...MOD }],
  ]);
});
