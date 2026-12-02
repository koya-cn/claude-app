// Herdr.app で開く・コピー（spec 4.5 / test-plan 25〜30）。
// 契約: docs/work/herdr-app-resume-mod/design.md「lib/launch.js」
// herdr の run() は値を返さない（null）。新しく作った Space の id は spaces() から探し直す。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { importLib } from "./helpers/lib.js";
import { SID, PROJECTS } from "./helpers/fixtures.js";

const GLOBAL = "(Global/No Directory)";

// herdr.d.ts の SpaceInfo と同じ形の架空の Space
function space(id, name, machine, extra = {}) {
  return {
    id, index: 0, name, named: true, folder: "", machine,
    branch: null, active: false, status: null, tabs: [], ...extra,
  };
}

/**
 * run と getSpaces の偽物。
 * - run: 呼ばれた [command, args] を calls に積み、herdr と同じく null を返す
 * - getSpaces: 呼ばれるたびに、その時点の spaces を返す（spaces は差し替えられる）
 * - onSpaceNew: space.new が run されたときに Space を作る（作った Space を返す）。
 *   新しい Space は先頭に入れる（末尾の要素を取るだけの実装を通さないため）
 * - space.new の machine は実機（spike 2026-11-18）と同じに扱う: "" はこの PC（null）、
 *   省くと表示中の Space のマシン（focusedMachine）に作られる
 */
function fakeHerdr(initialSpaces, { newSpaceId = "space-new", focusedMachine = "wsl", appearAfter = 0, neverAppear = false } = {}) {
  // appearAfter: space.new のあと、その回数だけ getSpaces が呼ばれるまで新しい Space を一覧に出さない。
  // WSL の Space は作ってから spaces() に現れるまで時間がかかる（2026-11-30 実機、spec R5-2）。neverAppear なら出さない
  const h = {
    spaces: initialSpaces.map((s) => ({ ...s })),
    calls: [],
    getSpacesCount: 0,
    waits: 0,
    pending: null,
    run(command, args) {
      h.calls.push([command, structuredClone(args)]);
      if (command === "space.new") {
        const created = args.machine === undefined ? focusedMachine : args.machine === "" ? null : args.machine;
        h.pending = { left: appearAfter, space: space(newSpaceId, args.name, created, { folder: args.folder ?? "" }) };
      }
      return null;
    },
    getSpaces() {
      h.getSpacesCount++;
      if (h.pending && !neverAppear) {
        if (h.pending.left <= 0) {
          h.spaces = [h.pending.space, ...h.spaces];
          h.pending = null;
        } else {
          h.pending.left--;
        }
      }
      return h.spaces.map((s) => ({ ...s }));
    },
    async wait() {
      h.waits++;
    },
  };
  h.run = h.run.bind(h);
  h.getSpaces = h.getSpaces.bind(h);
  h.wait = h.wait.bind(h);
  return h;
}

const SID_DEMO = SID.LIST_BASIC;
const TAB = SID_DEMO.slice(0, 8);
const ARGV = ["claude", "--resume", SID_DEMO];

// ─── 25. session_id の検証 ───

test("[T25] isValidSessionId は正しい形を通し、空・129 文字・/・空白・;・日本語・改行を拒否する", async () => {
  const { isValidSessionId } = await importLib("launch");
  for (const ok of [SID.LIST_BASIC, SID.B_ONLY, "a", "A_b-9", "x".repeat(128)]) {
    assert.equal(isValidSessionId(ok), true, JSON.stringify(ok));
  }
  for (const ng of [
    "",
    "x".repeat(129),
    "abc/def",
    "../a0000001",
    "abc def",
    "abc;rm -rf ~",
    "セッション",
    "abc\n", // Python の $ は末尾の改行の前でも一致するが、JS 版は拒否する
    "abc$(id)",
  ]) {
    assert.equal(isValidSessionId(ng), false, JSON.stringify(ng));
  }
});

test("[T25] openSession は不正な session_id のとき run を呼ばずに Error(\"invalid session_id\") を投げる", async () => {
  const { openSession } = await importLib("launch");
  for (const bad of ["", "x".repeat(129), "a/b", "a b", "a;b", "日本語"]) {
    const h = fakeHerdr([space("s1", "demo-repo", "wsl")]);
    await assert.rejects(
      async () => openSession(h.run, h.getSpaces, { machine: "wsl", project: PROJECTS.DEMO, sessionId: bad }),
      (e) => e instanceof Error && e.message === "invalid session_id",
      JSON.stringify(bad),
    );
    assert.deepEqual(h.calls, [], `run は呼ばれない: ${JSON.stringify(bad)}`);
  }
});

// ─── 26. 同名・同マシンの Space があれば tab.new ───

test("[T26] 同名・同マシンの Space があれば、その Space に tab.new する（タブ名は先頭 8 文字、argv と folder を渡す）", async () => {
  const { openSession } = await importLib("launch");
  const h = fakeHerdr([
    space("s-other", "sample-app", "wsl"),
    space("s-demo", "demo-repo", "wsl"),
  ]);
  await openSession(h.run, h.getSpaces, { machine: "wsl", project: PROJECTS.DEMO, sessionId: SID_DEMO });
  assert.deepEqual(h.calls, [
    ["space.select", { id: "s-demo" }],
    ["tab.new", { space: "s-demo", name: TAB, folder: PROJECTS.DEMO, argv: ARGV }],
  ]);
});

test("[T26] この PC（machine が null）の同名 Space にも tab.new する", async () => {
  const { openSession } = await importLib("launch");
  const h = fakeHerdr([space("s-local", "demo-repo", null)]);
  await openSession(h.run, h.getSpaces, { machine: null, project: PROJECTS.DEMO, sessionId: SID_DEMO });
  assert.deepEqual(h.calls, [
    ["space.select", { id: "s-local" }],
    ["tab.new", { space: "s-local", name: TAB, folder: PROJECTS.DEMO, argv: ARGV }],
  ]);
});

test("[T26] 同名・同マシンの Space が複数あれば最初のものを使う。folder は空白や ' を含んでもクォートせずそのまま渡す", async () => {
  const { openSession } = await importLib("launch");
  const sid = SID.QUOTE_PATH;
  const h = fakeHerdr([
    space("s-q1", "it's demo", "wsl"),
    space("s-q2", "it's demo", "wsl"),
  ]);
  await openSession(h.run, h.getSpaces, { machine: "wsl", project: PROJECTS.QUOTE, sessionId: sid });
  assert.deepEqual(h.calls, [
    ["space.select", { id: "s-q1" }],
    ["tab.new", { space: "s-q1", name: sid.slice(0, 8), folder: PROJECTS.QUOTE, argv: ["claude", "--resume", sid] }],
  ]);
});

// ─── 27. 同名でも別マシンの Space は使わない ───

test("[T27] 同名でも別マシンの Space は使わず、space.new に machine を渡す", async () => {
  const { openSession } = await importLib("launch");
  const h = fakeHerdr([
    space("s-b", "demo-repo", "wsl-b"),
    space("s-local", "demo-repo", null),
  ]);
  await openSession(h.run, h.getSpaces, { machine: "wsl", project: PROJECTS.DEMO, sessionId: SID_DEMO });
  assert.deepEqual(h.calls[0], [
    "space.new",
    { name: "demo-repo", tab: TAB, machine: "wsl", folder: PROJECTS.DEMO, argv: ARGV },
  ]);
  assert.ok(!h.calls.some(([c]) => c === "tab.new"), "tab.new は呼ばれない");
  assert.ok(!h.calls.some(([c, a]) => c === "space.select" && (a.id === "s-b" || a.id === "s-local")), "別マシンの Space を選ばない");
});

test("[T27] この PC 向けに開くとき、別マシンにある同名 Space は使わない", async () => {
  const { openSession } = await importLib("launch");
  const h = fakeHerdr([space("s-wsl", "demo-repo", "wsl")]);
  await openSession(h.run, h.getSpaces, { machine: null, project: PROJECTS.DEMO, sessionId: SID_DEMO });
  const [cmd, args] = h.calls[0];
  assert.equal(cmd, "space.new");
  assert.ok(!h.calls.some(([c, a]) => c === "space.select" && a.id === "s-wsl"), "別マシンの Space を選ばない");
});

test("[R5-2] この PC（machine が null）の新しい Space は space.new に machine: \"\" を渡して作り、その Space を選ぶ", async () => {
  const { openSession } = await importLib("launch");
  // machine を省くと、mod から呼んだときは表示中の Space のマシン（ここでは wsl）に作られてしまう（spike 2026-11-18）
  const h = fakeHerdr([space("s-wsl", "demo-repo", "wsl")], { newSpaceId: "s-created", focusedMachine: "wsl" });
  await openSession(h.run, h.getSpaces, { machine: null, project: PROJECTS.DEMO, sessionId: SID_DEMO });
  assert.deepEqual(h.calls, [
    ["space.new", { name: "demo-repo", tab: TAB, machine: "", folder: PROJECTS.DEMO, argv: ARGV }],
    ["space.select", { id: "s-created" }],
  ]);
});

// ─── 28. select の順序と、新規 Space の id の探し直し ───

test("[T28] 既存 Space のときは space.select のあとに tab.new が呼ばれる", async () => {
  const { openSession } = await importLib("launch");
  const h = fakeHerdr([space("s-demo", "demo-repo", "wsl")]);
  await openSession(h.run, h.getSpaces, { machine: "wsl", project: PROJECTS.DEMO, sessionId: SID_DEMO });
  assert.deepEqual(h.calls.map(([c]) => c), ["space.select", "tab.new"]);
  assert.ok(!h.calls.some(([c]) => c === "space.new"), "space.new は呼ばれない");
});

test("[T28] 新規のときは space.new のあと、spaces() から探し直した新しい Space の id で space.select する", async () => {
  const { openSession } = await importLib("launch");
  // 同名・別マシンの Space を先に置き、名前だけで探す実装を通さない。新しい Space は先頭に入る
  const h = fakeHerdr([
    space("s-b", "demo-repo", "wsl-b"),
    space("s-other", "sample-app", "wsl"),
  ], { newSpaceId: "s-created" });
  await openSession(h.run, h.getSpaces, { machine: "wsl", project: PROJECTS.DEMO, sessionId: SID_DEMO });
  assert.deepEqual(h.calls, [
    ["space.new", { name: "demo-repo", tab: TAB, machine: "wsl", folder: PROJECTS.DEMO, argv: ARGV }],
    ["space.select", { id: "s-created" }],
  ]);
  // 呼ぶ前の一覧と、space.new のあとの一覧の 2 回以上
  assert.ok(h.getSpacesCount >= 2, `getSpaces の呼び出し回数: ${h.getSpacesCount}`);
});

test("[R5-2] 新しい Space が遅れて現れても、待ちながら探し直してその Space を選ぶ", async () => {
  const { openSession } = await importLib("launch");
  const h = fakeHerdr([space("s-other", "sample-app", "wsl")], { newSpaceId: "s-created", appearAfter: 2 });
  await openSession(h.run, h.getSpaces, { machine: "wsl", project: PROJECTS.DEMO, sessionId: SID_DEMO }, { wait: h.wait });
  assert.deepEqual(h.calls, [
    ["space.new", { name: "demo-repo", tab: TAB, machine: "wsl", folder: PROJECTS.DEMO, argv: ARGV }],
    ["space.select", { id: "s-created" }],
  ]);
  assert.equal(h.waits, 2);
});

test("[R5-2] 新しい Space が決めた回数探しても現れなければ、エラーにせず space.select も呼ばない", async () => {
  const { openSession } = await importLib("launch");
  const h = fakeHerdr([], { neverAppear: true });
  await openSession(h.run, h.getSpaces, { machine: "wsl", project: PROJECTS.DEMO, sessionId: SID_DEMO }, { wait: h.wait, attempts: 3 });
  assert.deepEqual(h.calls.map(([c]) => c), ["space.new"]);
  assert.equal(h.getSpacesCount, 4, "呼ぶ前の 1 回と、探し直しの 3 回");
  assert.equal(h.waits, 2, "探し直しの間だけ待つ");
});

// ─── 29. プロジェクトが無いとき ───

test("[T29] spaceNameFor はパスの basename（末尾の / は落とす）。空や (Global/No Directory) は claude-resume", async () => {
  const { spaceNameFor } = await importLib("launch");
  assert.equal(spaceNameFor(PROJECTS.DEMO), "demo-repo");
  assert.equal(spaceNameFor(PROJECTS.DEMO + "/"), "demo-repo");
  assert.equal(spaceNameFor(PROJECTS.QUOTE), "it's demo");
  assert.equal(spaceNameFor(GLOBAL), "claude-resume");
  assert.equal(spaceNameFor(""), "claude-resume");
});

test("[T29] プロジェクトが無いときのコピー文字列は claude --resume <id> だけ", async () => {
  const { resumeCommand } = await importLib("launch");
  assert.equal(resumeCommand(GLOBAL, SID_DEMO), `claude --resume ${SID_DEMO}`);
  assert.equal(resumeCommand("", SID_DEMO), `claude --resume ${SID_DEMO}`);
});

test("[T29] プロジェクトが無いときは claude-resume という名前の Space を作り、folder を渡さない", async () => {
  const { openSession } = await importLib("launch");
  for (const project of [GLOBAL, ""]) {
    const h = fakeHerdr([space("s-demo", "demo-repo", "wsl")], { newSpaceId: "s-cr" });
    await openSession(h.run, h.getSpaces, { machine: "wsl", project, sessionId: SID_DEMO });
    assert.deepEqual(h.calls, [
      ["space.new", { name: "claude-resume", tab: TAB, machine: "wsl", argv: ARGV }],
      ["space.select", { id: "s-cr" }],
    ], JSON.stringify(project));
  }
});

test("[T29] プロジェクトが無く、claude-resume の Space が同じマシンにあれば、folder を付けずに tab.new する", async () => {
  const { openSession } = await importLib("launch");
  const h = fakeHerdr([space("s-cr", "claude-resume", "wsl")]);
  await openSession(h.run, h.getSpaces, { machine: "wsl", project: GLOBAL, sessionId: SID_DEMO });
  assert.deepEqual(h.calls, [
    ["space.select", { id: "s-cr" }],
    ["tab.new", { space: "s-cr", name: TAB, argv: ARGV }],
  ]);
});

// ─── 30. コピー文字列のクォート ───

// クォートした部分を実際の sh で解釈し、元のパスに戻ることを確かめる
function shWord(quoted) {
  const r = spawnSync("sh", ["-c", 'eval "set -- $1"; printf %s "$1"', "_", quoted], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

function quotedPartOf(cmd, sid) {
  const m = cmd.match(new RegExp(`^cd (.+) && claude --resume ${sid}$`, "s"));
  assert.ok(m, `形が cd <project> && claude --resume <id> でない: ${cmd}`);
  return m[1];
}

test("[T30] コピー文字列は cd <project> && claude --resume <id>。安全な文字だけのパスはクォートしない", async () => {
  const { resumeCommand } = await importLib("launch");
  assert.equal(resumeCommand(PROJECTS.DEMO, SID_DEMO), `cd /home/demo/work/demo-repo && claude --resume ${SID_DEMO}`);
  assert.equal(
    resumeCommand("/home/demo/a_b-c.d/e@f%g+h=i:j,k", SID_DEMO),
    `cd /home/demo/a_b-c.d/e@f%g+h=i:j,k && claude --resume ${SID_DEMO}`,
  );
});

test("[T30] パスに空白や ' があれば POSIX 方式でクォートし、sh で元のパスに戻る", async () => {
  const { resumeCommand } = await importLib("launch");
  const cases = [
    [PROJECTS.QUOTE, `'/home/demo/work/it'\\''s demo'`],
    ["/home/demo/my project", `'/home/demo/my project'`],
    ["/home/demo/日本語フォルダ", `'/home/demo/日本語フォルダ'`],
    ["/home/demo/a;b", `'/home/demo/a;b'`],
    ["/home/demo/$(echo injected)", `'/home/demo/$(echo injected)'`],
    ['/home/demo/"dq"', `'/home/demo/"dq"'`],
    ["/home/demo/back`tick`", "'/home/demo/back`tick`'"],
    ["/home/demo/''", `'/home/demo/'\\'''\\'''`],
  ];
  for (const [project, quoted] of cases) {
    const cmd = resumeCommand(project, SID_DEMO);
    assert.equal(cmd, `cd ${quoted} && claude --resume ${SID_DEMO}`, project);
    assert.equal(shWord(quotedPartOf(cmd, SID_DEMO)), project, `sh で元に戻る: ${project}`);
  }
});

// ─── 差分 6: コピー文字列でも session_id を検証する ───

test("[差分6] resumeCommand は不正な session_id のとき Error(\"invalid session_id\") を投げる（プロジェクトの有無によらない）", async () => {
  const { resumeCommand } = await importLib("launch");
  const bad = ["../x", "a b", "a;rm -rf ~", "$(id)", "", undefined, null, 123, "a".repeat(129), `${SID_DEMO}\n`];
  for (const sid of bad) {
    for (const project of [PROJECTS.DEMO, GLOBAL]) {
      assert.throws(
        () => resumeCommand(project, sid),
        (e) => e instanceof Error && e.message === "invalid session_id",
        `${JSON.stringify(sid)} / ${project}`,
      );
    }
  }
});

test("[差分6] resumeCommand は 128 文字ちょうどの session_id は受け付ける", async () => {
  const { resumeCommand } = await importLib("launch");
  const sid = "a".repeat(128);
  assert.equal(resumeCommand(GLOBAL, sid), `claude --resume ${sid}`);
});
