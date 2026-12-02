// サイドバーの行を押したときに、専用の Space「過去の会話」で claude-resume を開く（spec L-2）。
// herdr を import しない。run・spaces()・panes()・machines() と待つ関数を引数で受け取り、Node でテストする

const RESUME_MOD = "claude-resume";
const RESUME_TAB = { mod: RESUME_MOD, name: RESUME_MOD };
// 「claude-resume」にしないのは、プロジェクトの無い会話を claude-resume 本体が「claude-resume」という Space に開くため
export const HOME_SPACE = "過去の会話";

const isHome = (s) => s.named && s.name === HOME_SPACE;

// claude-resume のペインを含むタブのうち、index がいちばん小さいもの
function resumeTabIn(space, panes) {
  const ids = new Set(panes.filter((p) => p.mod === RESUME_MOD).map((p) => p.tab));
  return space.tabs.filter((t) => ids.has(t.id)).reduce((min, t) => (min === null || t.index < min.index ? t : min), null);
}

// この PC の履歴は読まないので、履歴を読むマシン（この PC 以外の最初の 1 台）の側に置く。無ければこの PC（""）
function homeMachine(machines) {
  return machines.find((m) => m.name !== null && m.layout !== "unavailable")?.name ?? "";
}

// getSpaces() を最大 attempts 回呼び、match に合う最初の Space を返す。呼ぶ間に wait() を待つ。見つからなければ null。
// 別の mod のファイルは読み込めないため、claude-resume の lib/launch.js の findCreated と同じものをここにも置く
async function findCreated(getSpaces, match, { wait, attempts }) {
  for (let i = 0; i < attempts; i++) {
    const found = (await getSpaces()).find(match);
    if (found) return found;
    if (i < attempts - 1) await wait?.();
  }
  return null;
}

export async function openResumeHome({ run, getSpaces, getPanes, getMachines, wait, attempts = 20 }) {
  const before = await getSpaces();
  const home = before.find(isHome);
  if (home) {
    await run("space.select", { id: home.id });
    const existing = resumeTabIn(home, await getPanes());
    if (existing) await run("tab.select", { id: existing.id });
    else await run("tab.new", { space: home.id, ...RESUME_TAB });
    return;
  }

  // folder を省くと、押したときのターミナルのフォルダを引き継いでサイドバーにリポジトリとブランチが出る。"" はそのマシンのホーム
  await run("space.new", { name: HOME_SPACE, machine: homeMachine(await getMachines()), folder: "" });
  // WSL などの Space は spaces() に現れるまで時間がかかる（2026-11-30 実機）。タブを足す先が要るので、見つからなければエラー
  const knownIds = new Set(before.map((s) => s.id));
  const created = await findCreated(getSpaces, (s) => !knownIds.has(s.id) && isHome(s), { wait, attempts });
  if (!created) throw new Error("created space not found");
  // 先に claude-resume のタブを開いてから、space.new が作ったシェルのタブを閉じる（逆だと最後のタブで Space ごと消える）
  await run("tab.new", { space: created.id, ...RESUME_TAB });
  for (const t of created.tabs) await run("tab.close", { id: t.id, confirmed: true });
}
