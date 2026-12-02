// Herdr.app で開く・コピー（spec 4.5）。契約: docs/work/herdr-app-resume-mod/design.md「lib/launch.js」
// exec は使わない。herdr の run() は値を返さないため、新しい Space の id は getSpaces() から探し直す。

const NO_PROJECT = "(Global/No Directory)";
const SID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// POSIX シェルでクォート不要な文字（Python の shlex.quote と同じ。~ は含めない）
const SAFE_RE = /^[A-Za-z0-9_@%+=:,./-]+$/;

// JS の $ は末尾の改行の前では一致しないので、Python 版より厳密に拒否される
export function isValidSessionId(sid) {
  return typeof sid === "string" && SID_RE.test(sid);
}

function hasProject(project) {
  return Boolean(project) && project !== NO_PROJECT;
}

function shQuote(s) {
  if (SAFE_RE.test(s)) return s;
  return `'${s.split("'").join("'\\''")}'`;
}

// 利用者がそのままシェルに貼る文字列なので、session_id も openSession と同じく検証する（spec 差分 6）
export function resumeCommand(project, sid) {
  if (!isValidSessionId(sid)) throw new Error("invalid session_id");
  if (!hasProject(project)) return `claude --resume ${sid}`;
  return `cd ${shQuote(project)} && claude --resume ${sid}`;
}

export function spaceNameFor(project) {
  if (!hasProject(project)) return "claude-resume";
  const trimmed = project.replace(/\/+$/, "");
  const name = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  return name || "claude-resume";
}

const sameMachine = (a, b) => (a ?? null) === (b ?? null);

export async function openSession(run, getSpaces, { machine, project, sessionId }, { wait, attempts = 20 } = {}) {
  if (!isValidSessionId(sessionId)) throw new Error("invalid session_id");
  const name = spaceNameFor(project);
  const tab = sessionId.slice(0, 8);
  const argv = ["claude", "--resume", sessionId];
  const folder = hasProject(project) ? { folder: project } : {};

  const before = await getSpaces();
  const existing = before.find((s) => s.name === name && sameMachine(s.machine, machine));
  if (existing) {
    await run("space.select", { id: existing.id });
    await run("tab.new", { space: existing.id, name: tab, ...folder, argv });
    return;
  }

  // この PC は空文字で指定する。省くと mod からは表示中の Space のマシンに作られる（spike 2026-11-18）
  await run("space.new", { name, tab, machine: machine ?? "", ...folder, argv });
  // 呼ぶ前に無かった同名・同マシンの Space が、いま作った Space。
  // WSL などの Space は spaces() に現れるまで時間がかかるので、待ちながら探し直す（spec R5-2、2026-11-30 実機）。
  // 見つからなくても space.new が作った Space を表示するので、エラーにはしない
  const knownIds = new Set(before.map((s) => s.id));
  const created = await findCreated(getSpaces, (s) => !knownIds.has(s.id) && s.name === name && sameMachine(s.machine, machine), { wait, attempts });
  if (created) await run("space.select", { id: created.id });
}

// getSpaces() を最大 attempts 回呼び、match に合う最初の Space を返す。呼ぶ間に wait() を待つ。見つからなければ null
export async function findCreated(getSpaces, match, { wait, attempts = 20 } = {}) {
  for (let i = 0; i < attempts; i++) {
    const found = (await getSpaces()).find(match);
    if (found) return found;
    if (i < attempts - 1) await wait?.();
  }
  return null;
}
