// PR マージ判定（spec 4.9）。Python 版 extract_pr_hints / resolve_pr_state と同じ手順で、
// 未完了候補の作業ブランチに対応する PR を特定し、既定ブランチへマージ済みかを判定する。
// gh / git の実行とフォルダの確認は deps 経由にし、セッションがあるマシンで動かす（R9-2）。
import { pyStrip, isDict, pyTruthy as truthy, pyInt } from "./jsonl.js";
import { shellCall, classifyExecError } from "./remote.js";
import { sessionKey } from "./machines.js";
import { toPacer } from "./pace.js";

const PR_URL_RE = /https:\/\/github\.com\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)\/pull\/(\d+)/g;

// gitBranch がこれらのときは「作業ブランチ」とみなさない（detached HEAD や既定ブランチ）
const NON_FEATURE_BRANCHES = new Set(["", "main", "master", "HEAD"]);

// 本文には無関係な PR URL が大量に出るため、新しいものから数件だけ head ブランチの一致を確かめる
const PR_CANDIDATE_LIMIT = 3;

// マージ済み PR は終局状態なので無期限。それ以外は状態が変わりうるので期限を付ける（R9-3）
const PR_STATE_TTL = 600;
const GH_TIMEOUT = 15;
const GLOBAL_PROJECT = "(Global/No Directory)";

const GH_PR_LIST_FIELDS = "number,state,mergedAt,baseRefName,headRefName,url,title";
const GH_PR_VIEW_JQ = "{state: .state, merged_at: .merged_at, base: .base.ref, "
  + "head: .head.ref, title: .title, url: .html_url}";
const UNPARSABLE = "gh の応答を解釈できませんでした";
const NO_REPO_DIR = "リポジトリのディレクトリが見つかりません";

// ─── Python の値の扱いに合わせる小道具 ───

// dict.get と同じ。プロトタイプ上の名前（"constructor" など）を値として拾わないよう、自前のキーだけを見る
function get(obj, key) {
  return isDict(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

// Python の == と同じく、None（JS では null と undefined の両方）同士を等しいとみなす
function pyEq(a, b) {
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  return a === b;
}

// Python の str() / f-string での表記。キャッシュのキー（"repo#12"）を Python 版とそろえるため
function pyStr(v) {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  return JSON.stringify(v);
}

const DIGITS = String.raw`\d(?:_?\d)*`;
const FLOAT_RE = new RegExp(String.raw`^[+-]?(?:${DIGITS}(?:\.(?:${DIGITS})?)?|\.${DIGITS})(?:[eE][+-]?${DIGITS})?$`);

// Python の float()。読めないときは NaN を返す（呼び出し側では比較が偽になり、Python 版の except と同じ結果になる）
function pyFloat(v) {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v !== "string") return NaN;
  const s = pyStrip(v);
  const m = /^([+-]?)(inf|infinity|nan)$/i.exec(s);
  if (m) return m[2].toLowerCase() === "nan" ? NaN : (m[1] === "-" ? -Infinity : Infinity);
  return FLOAT_RE.test(s) ? Number(s.replace(/_/g, "")) : NaN;
}

// datetime.fromtimestamp(sec, timezone.utc).isoformat() と同じ表記
function pyIsoUtc(sec) {
  let whole = Math.floor(sec);
  let micro = Math.round((sec - whole) * 1e6);
  if (micro >= 1e6) {
    whole += 1;
    micro = 0;
  }
  const base = new Date(whole * 1000).toISOString().slice(0, 19);
  return `${base}${micro ? `.${String(micro).padStart(6, "0")}` : ""}+00:00`;
}

// ─── 手がかりの抽出 ───

// 入力は parseJsonl 済みの行。PR URL は行全体（本文・ツール出力のどこでも）から拾うため、
// 行を JSON 文字列に戻して正規表現を当てる。壊れた行の URL は拾えない（design.md で受け入れた差分）
// 1 行分。acc（prLinks / prTexts / branch / cwd）を更新する
function scanHintEntry(entry, acc) {
  const line = JSON.stringify(entry);
  // 正規表現は、含みうる行にだけ当てる（QuickJS の正規表現は 1 MB 級の行で重いため。spec N-7）
  if (line.includes("https://github.com/")) {
    for (const m of line.matchAll(PR_URL_RE)) acc.prTexts.push([m[1], Number(m[2])]);
  }
  if (!isDict(entry)) return;
  if (get(entry, "type") === "pr-link") {
    const repo = get(entry, "prRepository");
    const num = get(entry, "prNumber");
    if (truthy(repo) && truthy(num)) {
      const n = pyInt(num);
      if (n !== null) acc.prLinks.push([pyStr(repo), n]);
    }
  }
  const b = get(entry, "gitBranch");
  if (typeof b === "string" && !NON_FEATURE_BRANCHES.has(b)) acc.branch = b;
  const c = get(entry, "cwd");
  if (typeof c === "string" && c) acc.cwd = c;
}

const newHintAcc = () => ({ prLinks: [], prTexts: [], branch: null, cwd: null });

export function extractPrHints(entries) {
  const acc = newHintAcc();
  for (const entry of entries) scanHintEntry(entry, acc);
  return finishHints(acc);
}

// extractPrHints と同じ結果。1 行ごとに区切りを確かめる（spec N-7）
export async function extractPrHintsAsync(entries, pause) {
  const pace = toPacer(pause);
  const acc = newHintAcc();
  for (const entry of entries) {
    await pace();
    scanHintEntry(entry, acc);
  }
  return finishHints(acc);
}

function finishHints({ prLinks, prTexts, branch, cwd }) {
  // 新しいものから、pr-link を優先して重複を除いた候補列を作る
  const candidates = [];
  const seen = new Set();
  for (const [src, pairs] of [["pr-link", prLinks], ["pr-url", prTexts]]) {
    for (const [repo, num] of [...pairs].reverse()) {
      const key = JSON.stringify([repo, num]);
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push([repo, num, src]);
      if (candidates.length >= PR_CANDIDATE_LIMIT) break;
    }
    if (candidates.length >= PR_CANDIDATE_LIMIT) break;
  }
  return { branch, cwd, pr_candidates: candidates };
}

// ─── 分類と保存の有効期限 ───

export function classifyPr(pr, defaultBranch) {
  const base = get(pr, "base") || "";
  const mergedAt = get(pr, "merged_at");
  const state = get(pr, "state");
  let status;
  if (truthy(mergedAt)) status = "merged";
  else if (String(state || "").toLowerCase() === "closed") status = "closed";
  else status = "open";
  return {
    status,
    number: get(pr, "number") ?? null,
    base,
    title: get(pr, "title") || "",
    url: get(pr, "url") || "",
    merged_at: mergedAt ?? null,
    merged_to_default: status === "merged" && base === defaultBranch,
  };
}

export function isPrCacheFresh(entry, nowSec) {
  if (!isDict(entry)) return false;
  if (truthy(get(entry, "merged_at"))) return true;
  const raw = Object.hasOwn(entry, "checked_at_epoch") ? entry.checked_at_epoch : 0;
  return nowSec - pyFloat(raw) < PR_STATE_TTL;
}

// ─── gh / git の呼び出し（Python 版の (stdout, None) / (None, err) の形に直して扱う） ───

async function run(deps, argv, opts) {
  const [ok, out, err] = await deps.runCmd(argv, opts);
  return ok ? { out, err: null } : { out: null, err };
}

async function defaultBranchOf(deps, cwd) {
  if (!cwd) return "main";
  // origin/HEAD をローカルで引くだけなのでネットワーク不要
  const { out } = await run(deps, ["git", "-C", cwd, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { timeout: 5 });
  if (!truthy(out)) return "main";
  // "origin/main" の形で返るので最後の要素を取る
  return out.split("/").at(-1) || "main";
}

function parseJson(out) {
  if (typeof out !== "string") return { ok: false };
  try {
    return { ok: true, value: JSON.parse(out) };
  } catch {
    return { ok: false };
  }
}

async function ghPrView(deps, repo, number) {
  const { out, err } = await run(deps, ["gh", "api", `repos/${repo}/pulls/${number}`, "--jq", GH_PR_VIEW_JQ], {});
  if (truthy(err)) return [null, err];
  const parsed = parseJson(out);
  if (!parsed.ok) return [null, UNPARSABLE];
  return [parsed.value, null];
}

// 同名ブランチの PR が複数あれば最新（番号最大）を採用する。cwd がフォルダであることは呼び出し側で確かめ済み
async function ghPrByBranch(deps, cwd, branch) {
  const { out, err } = await run(deps, ["gh", "pr", "list", "--head", branch, "--state", "all", "--limit", "5",
    "--json", GH_PR_LIST_FIELDS], { cwd });
  if (truthy(err)) return [null, err];
  let rows = [];
  if (truthy(out)) {
    const parsed = parseJson(out);
    if (!parsed.ok) return [null, UNPARSABLE];
    rows = parsed.value;
  }
  if (!truthy(rows)) return [null, null]; // PR 自体が無い（エラーではない）
  if (!Array.isArray(rows) || !rows.every(isDict)) {
    // Python 版は AttributeError で落ち、呼び出し側（check_pr_states）が「判定に失敗」にする
    throw new TypeError(UNPARSABLE);
  }
  let row = rows[0];
  for (const r of rows.slice(1)) {
    if ((get(r, "number") || 0) > (get(row, "number") || 0)) row = r;
  }
  return [{
    number: get(row, "number") ?? null,
    state: String(get(row, "state") || "").toLowerCase(),
    merged_at: get(row, "mergedAt") ?? null,
    base: get(row, "baseRefName") ?? null,
    head: get(row, "headRefName") || branch,
    title: get(row, "title") ?? null,
    url: get(row, "url") ?? null,
  }, null];
}

function prCacheEntry(pr, nowSec) {
  return { ...pr, checked_at_epoch: nowSec, checked_at: pyIsoUtc(nowSec) };
}

// キャッシュ優先で PR 情報を取得する。戻りは [pr, err, cacheEntry|null]
async function fetchPr(deps, repo, number, cache, refresh) {
  const key = `${pyStr(repo)}#${pyStr(number)}`;
  const cached = get(cache.prs, key);
  if (!refresh && isPrCacheFresh(cached, deps.nowSec)) return [cached, null, null];
  const [pr, err] = await ghPrView(deps, repo, number);
  if (truthy(err) || !truthy(pr)) return [null, err || "PR 情報を取得できませんでした", null];
  if (!isDict(pr)) {
    // Python 版は pr["number"] への代入で TypeError になる。同じく例外にして呼び出し側に任せる
    throw new TypeError(UNPARSABLE);
  }
  const fetched = { ...pr, number };
  return [fetched, null, [key, prCacheEntry(fetched, deps.nowSec)]];
}

// ─── 1 候補の判定 ───

// 作業ブランチと PR の head ブランチが一致することを必須条件にする。本文には他人の PR や
// 過去の PR の URL が頻繁に出るため、それを採用すると無関係な PR のマージで「完了」と誤判定する。
// cache は読み取り専用。書き込みは呼び出し側でまとめて行う（Python 版と同じ）
export async function resolvePrState(candidate, deps, cache, refresh) {
  const sid = candidate.session_id;
  const lastTs = get(candidate, "last_ts");
  const project = get(candidate, "project");
  const link = refresh ? undefined : get(cache.links, sid);
  let hints;
  let resolved = null;
  if (truthy(link) && pyEq(get(link, "last_ts"), lastTs)) {
    hints = {
      branch: get(link, "branch") ?? null,
      cwd: get(link, "cwd") || project || null,
      pr_candidates: [],
    };
    resolved = [get(link, "repo"), get(link, "number"), get(link, "source") || ""];
  } else {
    // deps.hints は呼び出し側の持ち物なので書き換えない
    hints = { ...deps.hints };
    if (!truthy(hints.cwd) && truthy(project) && project !== GLOBAL_PROJECT) hints.cwd = project;
  }

  const branch = hints.branch ?? null;
  const cwd = hints.cwd ?? null;
  const baseItem = {
    status: "no_pr",
    repo: null,
    number: null,
    url: "",
    title: "",
    base: "",
    head: "",
    merged_to_default: false,
    source: "",
    branch,
    error: "",
  };
  const newLink = { repo: null, number: null, source: "", branch, cwd, last_ts: lastTs ?? null };

  // 作業ブランチが判らないセッションは、どの PR が成果物なのか特定できない
  if (!truthy(branch)) return [sid, baseItem, null, newLink];

  const finalize = async (pr, source, repo, prEntry) => {
    const item = { ...baseItem, ...classifyPr(pr, await defaultBranchOf(deps, cwd)) };
    item.repo = repo;
    item.head = get(pr, "head") || branch;
    item.source = source;
    Object.assign(newLink, { repo, number: get(pr, "number") ?? null, source });
    return [sid, item, prEntry, newLink];
  };

  // 0) 前回すでに紐付けが確定している場合は、その PR だけを引き直す
  if (resolved && truthy(resolved[0]) && truthy(resolved[1])) {
    const [pr, , prEntry] = await fetchPr(deps, resolved[0], resolved[1], cache, refresh);
    if (truthy(pr) && (get(pr, "head") || branch) === branch) {
      return finalize(pr, resolved[2] || "link", resolved[0], prEntry);
    }
    // head が食い違う・取得できない場合は下の通常解決に戻る
  }

  // 1) 作業ブランチから PR を引く（head 一致が自明なので最も信頼できる）
  let branchErr;
  if (truthy(cwd) && await deps.isDir(cwd)) {
    const [pr, err] = await ghPrByBranch(deps, cwd, branch);
    if (truthy(pr)) {
      const { out: repoOut } = await run(deps,
        ["gh", "repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], { cwd, timeout: 10 });
      const repo = repoOut || null;
      const prEntry = repo ? [`${repo}#${pyStr(pr.number)}`, prCacheEntry(pr, deps.nowSec)] : null;
      return finalize(pr, "branch", repo, prEntry);
    }
    // ブランチに対応する PR が無い（＝まだ PR を作っていない）
    if (!truthy(err)) return [sid, baseItem, null, newLink];
    branchErr = err;
  } else {
    branchErr = NO_REPO_DIR;
  }

  // 2) リポジトリが手元に無い場合のみ、本文中の PR 候補を head 一致で検証する
  let lastErr = branchErr;
  for (const [repo, number, source] of hints.pr_candidates ?? []) {
    const [pr, err, prEntry] = await fetchPr(deps, repo, number, cache, refresh);
    if (truthy(err)) {
      lastErr = err;
      continue;
    }
    if ((get(pr, "head") || "") === branch) return finalize(pr, source, repo, prEntry);
  }

  return [sid, { ...baseItem, status: "error", error: lastErr || "PR を特定できませんでした" }, null, newLink];
}

// 「マージ済み N 件を完了にする」の対象（R9-4）。別マシンに同じ session_id があっても取り違えないよう、
// items は sessionKey(machine, session_id) で引く
export function bulkDoneTargets(cands, items) {
  return cands.filter((c) => {
    const item = get(items, sessionKey(c.machine ?? null, c.session_id));
    return isDict(item) && item.status === "merged" && truthy(item.merged_to_default);
  });
}

// ─── マシンに触る関数 ───

export async function ghAvailableOn(exec, machine) {
  const { cmd, args } = shellCall("command -v gh >/dev/null 2>&1");
  try {
    const r = await exec(cmd, args, { on: machine });
    return r.code === 0;
  } catch {
    return false;
  }
}

// argv と cwd は位置引数で渡す。本体は固定なので、パスに引用符や $(...) があってもコマンドとして解釈されない
const RUN_IN_DIR = 'cd -- "$1" && shift && exec "$@"';
const RUN_HERE = 'exec "$@"';
const IS_DIR = '[ -d "$1" ]';

export function makePrDeps(exec, machine) {
  // Python 版 _run_cmd と同じく、成功は [true, stdout, null]、失敗は [false, "", 理由] にし、例外を外に出さない
  async function runCmd(argv, { cwd, timeout = GH_TIMEOUT } = {}) {
    const name = argv[0];
    const call = cwd ? shellCall(RUN_IN_DIR, [cwd, ...argv]) : shellCall(RUN_HERE, argv);
    let r;
    try {
      r = await exec(call.cmd, call.args, { on: machine, timeout: timeout * 1000 });
    } catch (e) {
      if (classifyExecError(e) === "timeout") return [false, "", `${name} がタイムアウトしました（${timeout}秒）`];
      return [false, "", `${name} の実行に失敗: ${e?.message ?? e}`];
    }
    if (r.code !== 0) {
      const msg = [...pyStrip(r.stderr ?? "")].slice(0, 300).join("");
      return [false, "", msg || `exit ${r.code}`];
    }
    return [true, pyStrip(r.stdout ?? ""), null];
  }

  async function isDir(p) {
    const { cmd, args } = shellCall(IS_DIR, [p]);
    try {
      const r = await exec(cmd, args, { on: machine });
      return r.code === 0;
    } catch {
      return false;
    }
  }

  return { runCmd, isDir };
}
