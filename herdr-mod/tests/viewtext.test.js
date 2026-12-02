// 画面の文言と集計（spec 4.10、test-plan「viewtext.test.js」）。
// 契約: docs/work/herdr-app-resume-mod/design.md「lib/viewtext.js（I7）」
// 期待値は Python 版 UI（claude-resume.py）の結果を直接書いたもの。対照実行はしない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { importLib } from "./helpers/lib.js";

// 画面側が bulkConfirmText に渡す items のキーは sessionKey(machine, sid)。
// テストでも同じ関数で作り、キーの形の取り違えを防ぐ。
const keyOf = async (machine, sid) => (await importLib("machines")).sessionKey(machine, sid);

const cand = (sid, project, lastTs = "2026-01-01T00:00:00Z", machine = null) => ({
  machine,
  session_id: sid,
  project_name: project,
  last_ts: lastTs,
});

test("[R10-7] machineName: null は「この PC」", async () => {
  const { machineName } = await importLib("viewtext");
  assert.equal(machineName(null), "この PC");
});

test("[R10-7] machineName: wsl はそのまま", async () => {
  const { machineName } = await importLib("viewtext");
  assert.equal(machineName("wsl"), "wsl");
});

test("[E-6・R3-5] 読み飛ばしの文言定数", async () => {
  const { PARTIAL_TEXT, SEARCH_PARTIAL_TEXT } = await importLib("viewtext");
  assert.equal(PARTIAL_TEXT, "一部の行を読み込めませんでした");
  assert.equal(SEARCH_PARTIAL_TEXT, "一致が多いため一部のみ表示しています");
});

test("[R10-16・R6-4] findSession: 同じマシン・session_id のものだけ返す", async () => {
  const { findSession } = await importLib("viewtext");
  const a = { machine: null, session_id: "s1", last_ts: "t-local" };
  const b = { machine: "wsl", session_id: "s1", last_ts: "t-wsl" };
  const sessions = [a, b, { machine: "wsl", session_id: "s2", last_ts: "t2" }];
  // 別マシンの同じ session_id を取り違えると、完了の last_ts が別マシンの値になるため
  assert.equal(findSession(sessions, "wsl", "s1"), b);
  assert.equal(findSession(sessions, null, "s1"), a);
});

test("[R10-16・R6-4] findSession: 無ければ null", async () => {
  const { findSession } = await importLib("viewtext");
  const sessions = [{ machine: null, session_id: "s1" }];
  assert.equal(findSession(sessions, "wsl", "s1"), null);
  assert.equal(findSession(sessions, null, "zzz"), null);
  assert.equal(findSession([], null, "s1"), null);
});

test("[R10-8] incompleteProjects: 件数の降順", async () => {
  const { incompleteProjects } = await importLib("viewtext");
  const cands = [cand("1", "alpha"), cand("2", "beta"), cand("3", "beta"), cand("4", "gamma"), cand("5", "beta"), cand("6", "gamma")];
  assert.deepEqual(incompleteProjects(cands), [
    { name: "beta", count: 3 },
    { name: "gamma", count: 2 },
    { name: "alpha", count: 1 },
  ]);
});

test("[R10-8] incompleteProjects: 同数なら候補の並びで先に出たものが先", async () => {
  const { incompleteProjects } = await importLib("viewtext");
  const cands = [cand("1", "zeta"), cand("2", "alpha"), cand("3", "mid"), cand("4", "alpha"), cand("5", "zeta")];
  // zeta・alpha はともに 2 件。名前順ではなく、先に出た zeta が先（Python 版の安定ソートと同じ）
  assert.deepEqual(incompleteProjects(cands).map((p) => p.name), ["zeta", "alpha", "mid"]);
});

test("[R10-8] incompleteProjects: 候補が空なら空", async () => {
  const { incompleteProjects } = await importLib("viewtext");
  assert.deepEqual(incompleteProjects([]), []);
});

test("[R7-4] filterByProject: all は全部、名前は一致のみ", async () => {
  const { filterByProject } = await importLib("viewtext");
  const cands = [cand("1", "alpha"), cand("2", "beta"), cand("3", "alpha")];
  assert.deepEqual(filterByProject(cands, "all"), cands);
  assert.deepEqual(filterByProject(cands, "alpha").map((c) => c.session_id), ["1", "3"]);
  assert.deepEqual(filterByProject(cands, "none"), []);
});

test("[R10-9] prBadge: merged は「#<番号> <マージ先> にマージ済み」", async () => {
  const { prBadge } = await importLib("viewtext");
  assert.deepEqual(prBadge({ status: "merged", number: 12, base: "main" }), {
    text: "#12 main にマージ済み",
    status: "merged",
  });
});

test("[R10-9] prBadge: closed は「#<番号> クローズ（未マージ）」", async () => {
  const { prBadge } = await importLib("viewtext");
  assert.deepEqual(prBadge({ status: "closed", number: 7 }), {
    text: "#7 クローズ（未マージ）",
    status: "closed",
  });
});

test("[R10-9] prBadge: open は「#<番号> オープン中」", async () => {
  const { prBadge } = await importLib("viewtext");
  assert.deepEqual(prBadge({ status: "open", number: 3 }), {
    text: "#3 オープン中",
    status: "open",
  });
});

test("[R10-9] prBadge: error は「PR 状態を取得できませんでした」", async () => {
  const { prBadge } = await importLib("viewtext");
  assert.deepEqual(prBadge({ status: "error", error: "判定に失敗: boom" }), {
    text: "PR 状態を取得できませんでした",
    status: "error",
  });
});

test("[R10-9] prBadge: 番号が無ければ「PR」", async () => {
  const { prBadge } = await importLib("viewtext");
  assert.equal(prBadge({ status: "open", number: null }).text, "PR オープン中");
  assert.equal(prBadge({ status: "closed" }).text, "PR クローズ（未マージ）");
  assert.equal(prBadge({ status: "merged", base: "main" }).text, "PR main にマージ済み");
});

test("[R10-9] prBadge: マージ先が無ければ「?」", async () => {
  const { prBadge } = await importLib("viewtext");
  assert.equal(prBadge({ status: "merged", number: 5 }).text, "#5 ? にマージ済み");
  assert.equal(prBadge({ status: "merged", number: 5, base: "" }).text, "#5 ? にマージ済み");
});

test("[R10-9] prBadge: no_pr と未確認は null", async () => {
  const { prBadge } = await importLib("viewtext");
  assert.equal(prBadge({ status: "no_pr" }), null);
  assert.equal(prBadge(undefined), null);
  assert.equal(prBadge(null), null);
});

// bulkConfirmText 用: N 件の対象と、番号つきの items を作る
async function bulkFixture(n, { withoutNumberIdx = [] } = {}) {
  const targets = [];
  const items = {};
  for (let i = 1; i <= n; i++) {
    const c = cand(`sid${i}`, `proj${i}`, "2026-01-01T00:00:00Z", i % 2 ? null : "wsl");
    targets.push(c);
    items[await keyOf(c.machine, c.session_id)] = withoutNumberIdx.includes(i)
      ? { status: "merged", base: "main" }
      : { status: "merged", number: 100 + i, base: "main" };
  }
  return { targets, items };
}

test("[R10-13] bulkConfirmText: 1 件", async () => {
  const { bulkConfirmText } = await importLib("viewtext");
  const { targets, items } = await bulkFixture(1);
  assert.equal(
    bulkConfirmText(targets, items),
    "マージ済みの1件を完了にします。\n\n・#101 proj1\n\n実行しますか？",
  );
});

test("[R10-13] bulkConfirmText: 5 件は「ほか」を出さない", async () => {
  const { bulkConfirmText } = await importLib("viewtext");
  const { targets, items } = await bulkFixture(5);
  const lines = ["・#101 proj1", "・#102 proj2", "・#103 proj3", "・#104 proj4", "・#105 proj5"];
  assert.equal(
    bulkConfirmText(targets, items),
    `マージ済みの5件を完了にします。\n\n${lines.join("\n")}\n\n実行しますか？`,
  );
});

test("[R10-13] bulkConfirmText: 6 件は先頭 5 件と「…ほか1件」", async () => {
  const { bulkConfirmText } = await importLib("viewtext");
  const { targets, items } = await bulkFixture(6);
  const lines = ["・#101 proj1", "・#102 proj2", "・#103 proj3", "・#104 proj4", "・#105 proj5"];
  assert.equal(
    bulkConfirmText(targets, items),
    `マージ済みの6件を完了にします。\n\n${lines.join("\n")}\n…ほか1件\n\n実行しますか？`,
  );
});

test("[R10-13] bulkConfirmText: 12 件は先頭 5 件と「…ほか7件」", async () => {
  const { bulkConfirmText } = await importLib("viewtext");
  const { targets, items } = await bulkFixture(12);
  const lines = ["・#101 proj1", "・#102 proj2", "・#103 proj3", "・#104 proj4", "・#105 proj5"];
  assert.equal(
    bulkConfirmText(targets, items),
    `マージ済みの12件を完了にします。\n\n${lines.join("\n")}\n…ほか7件\n\n実行しますか？`,
  );
});

test("[R10-13] bulkConfirmText: 番号が無い候補は「#?」", async () => {
  const { bulkConfirmText } = await importLib("viewtext");
  const { targets, items } = await bulkFixture(2, { withoutNumberIdx: [2] });
  // Python 版は undefined と出る。画面に出さないため「?」にする（design.md）
  assert.equal(
    bulkConfirmText(targets, items),
    "マージ済みの2件を完了にします。\n\n・#101 proj1\n・#? proj2\n\n実行しますか？",
  );
  // items にキー自体が無い場合も同じ
  assert.equal(
    bulkConfirmText([cand("lost", "projX")], {}),
    "マージ済みの1件を完了にします。\n\n・#? projX\n\n実行しますか？",
  );
});

test("[R10-13] bulkConfirmText: 番号はマシンごとのキーで引く", async () => {
  const { bulkConfirmText } = await importLib("viewtext");
  const local = cand("same", "projL", "t", null);
  const wsl = cand("same", "projW", "t", "wsl");
  const items = {
    [await keyOf(null, "same")]: { status: "merged", number: 1, base: "main" },
    [await keyOf("wsl", "same")]: { status: "merged", number: 2, base: "main" },
  };
  // 同じ session_id でもマシンが違えば別の PR。取り違えると別の PR 番号を確認欄に出してしまう
  assert.equal(
    bulkConfirmText([local, wsl], items),
    "マージ済みの2件を完了にします。\n\n・#1 projL\n・#2 projW\n\n実行しますか？",
  );
});

const tItem = (cat, project, sid, note = "メモ") => ({
  category: cat,
  project_name: project,
  session_id: sid,
  note,
});

test("[R8-3・R10-11] triageView: items が null なら raw", async () => {
  const { triageView } = await importLib("viewtext");
  assert.deepEqual(triageView({ items: null, raw: "解析できなかった本文" }, "all"), {
    kind: "raw",
    text: "解析できなかった本文",
  });
});

test("[R8-3・R10-11] triageView: raw が空なら「（該当なし）」", async () => {
  const { triageView } = await importLib("viewtext");
  assert.deepEqual(triageView({ items: null, raw: "" }, "all"), { kind: "raw", text: "（該当なし）" });
  assert.deepEqual(triageView({ items: null }, "all"), { kind: "raw", text: "（該当なし）" });
});

test("[R8-3・R10-11] triageView: 0 件は「やり残しは検出されませんでした」", async () => {
  const { triageView } = await importLib("viewtext");
  assert.deepEqual(triageView({ items: [] }, "all"), {
    kind: "empty",
    text: "やり残しは検出されませんでした",
  });
});

test("[R8-3・R10-11] triageView: プロジェクトで絞って 0 件", async () => {
  const { triageView } = await importLib("viewtext");
  const triage = { items: [tItem("A", "alpha", "s1")] };
  assert.deepEqual(triageView(triage, "beta"), {
    kind: "empty",
    text: "このプロジェクトに該当するやり残しはありません",
  });
});

test("[R8-3・R10-11] triageView: A・B・C の順で、空の分類を除く", async () => {
  const { triageView } = await importLib("viewtext");
  const a1 = tItem("A", "alpha", "s1");
  const c1 = tItem("C", "alpha", "s2");
  const a2 = tItem("A", "beta", "s3");
  const c2 = tItem("C", "beta", "s4");
  // 入力は C・A の順。B は 0 件
  const view = triageView({ items: [c1, a1, c2, a2] }, "all");
  assert.equal(view.kind, "groups");
  assert.deepEqual(view.groups, [
    { cat: "A", label: "中断・保留中", items: [a1, a2] },
    { cat: "C", label: "未着手", items: [c1, c2] },
  ]);
});

test("[R8-3・R10-11] triageView: B の分類名は「最終工程が残る」", async () => {
  const { triageView } = await importLib("viewtext");
  const b1 = tItem("B", "alpha", "s1");
  const view = triageView({ items: [b1] }, "all");
  assert.deepEqual(view, {
    kind: "groups",
    groups: [{ cat: "B", label: "最終工程が残る", items: [b1] }],
  });
});

test("[R8-3・R10-11] triageView: プロジェクトで絞ると該当だけの分類になる", async () => {
  const { triageView } = await importLib("viewtext");
  const a1 = tItem("A", "alpha", "s1");
  const b1 = tItem("B", "beta", "s2");
  const view = triageView({ items: [a1, b1] }, "beta");
  assert.deepEqual(view, {
    kind: "groups",
    groups: [{ cat: "B", label: "最終工程が残る", items: [b1] }],
  });
});

test("[R10-12] staleSessions: 署名に無い候補と last_ts が変わった候補を返す", async () => {
  const { staleSessions } = await importLib("viewtext");
  const same = cand("s1", "alpha", "100");
  const moved = cand("s2", "alpha", "250");
  const added = cand("s3", "beta", "300");
  // 署名の形は incompleteSignature と同じ「<件数>|<sid>:<last_ts>|...」
  const sig = "2|s1:100|s2:200";
  assert.deepEqual(staleSessions(sig, [same, moved, added]), [moved, added]);
});

test("[R10-12] staleSessions: 変わらない候補は返さない", async () => {
  const { staleSessions } = await importLib("viewtext");
  const cands = [cand("s1", "alpha", "100"), cand("s2", "beta", "200")];
  assert.deepEqual(staleSessions("2|s1:100|s2:200", cands), []);
});

test("[R10-12] staleSessions: 署名が空・null なら全候補、候補が null なら空", async () => {
  const { staleSessions } = await importLib("viewtext");
  const cands = [cand("s1", "alpha", "100")];
  assert.deepEqual(staleSessions("", cands), cands);
  assert.deepEqual(staleSessions(null, cands), cands);
  assert.deepEqual(staleSessions("1|s1:100", null), []);
});

test("[R10-12] staleSessions: last_ts は文字列として比べる（数値と文字列の違いで誤検知しない）", async () => {
  const { staleSessions } = await importLib("viewtext");
  // Python 版は String(pt) !== String(c.last_ts)。署名は常に文字列、候補は数値のこともある
  assert.deepEqual(staleSessions("1|s1:100", [cand("s1", "alpha", 100)]), []);
});

test("[R10-12] staleSessions: 時刻に「:」を含む署名でも session_id と時刻を分ける", async () => {
  const { staleSessions } = await importLib("viewtext");
  const ts = "2026-01-01T00:00:00Z";
  assert.deepEqual(staleSessions(`1|s1:${ts}`, [cand("s1", "alpha", ts)]), []);
});

test("[R10-12] staleProjectsText: 重複を除く", async () => {
  const { staleProjectsText } = await importLib("viewtext");
  const stale = [cand("1", "alpha"), cand("2", "beta"), cand("3", "alpha")];
  assert.equal(staleProjectsText(stale), "alpha / beta");
});

test("[R10-12] staleProjectsText: 6 件まではそのまま", async () => {
  const { staleProjectsText } = await importLib("viewtext");
  const stale = ["p1", "p2", "p3", "p4", "p5", "p6"].map((p, i) => cand(String(i), p));
  assert.equal(staleProjectsText(stale), "p1 / p2 / p3 / p4 / p5 / p6");
});

test("[R10-12] staleProjectsText: 7 件以上は 6 件で切って末尾に「 …」", async () => {
  const { staleProjectsText } = await importLib("viewtext");
  const stale = ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"].map((p, i) => cand(String(i), p));
  assert.equal(staleProjectsText(stale), "p1 / p2 / p3 / p4 / p5 / p6 …");
});

test("[R10-12] staleProjectsText: 重複を除いた後で数える", async () => {
  const { staleProjectsText } = await importLib("viewtext");
  // 8 件だがプロジェクトは 6 種。省略記号は付けない
  const names = ["p1", "p1", "p2", "p3", "p4", "p5", "p6", "p6"];
  const stale = names.map((p, i) => cand(String(i), p));
  assert.equal(staleProjectsText(stale), "p1 / p2 / p3 / p4 / p5 / p6");
});

test("[R10-6] noticeLines: 空を除き、同じ文言は最初の 1 回だけ残し、対象外の文言は info・ほかは warning", async () => {
  const { noticeLines } = await importLib("viewtext");
  const { machineMessage } = await importLib("machines");
  const unsupported = machineMessage({ machine: null, status: "unsupported", message: "" });
  const unreachable = machineMessage({ machine: "wsl", status: "unreachable", message: "" });
  const lines = [null, unsupported, "", "読み込みに失敗しました: x", undefined, unreachable, unsupported, "読み込みに失敗しました: x"];
  assert.deepEqual(noticeLines(lines), [
    { text: unsupported, kind: "info" },
    { text: "読み込みに失敗しました: x", kind: "warning" },
    { text: unreachable, kind: "warning" },
  ]);
});

test("[R10-6] noticeLines: 何も無ければ空の配列", async () => {
  const { noticeLines } = await importLib("viewtext");
  assert.deepEqual(noticeLines([]), []);
  assert.deepEqual(noticeLines([null, "", undefined]), []);
});
