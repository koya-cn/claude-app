// claude-resume: Claude Code の会話を探して Herdr.app で再開する画面（spec 4.10）。
// 状態と操作はここに置き、表示は ui/*.js、判定と文言は lib/*.js に置く（design §5）。
import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, ScrollHandle, VirtualListScrollHandle } from "gpui-base";
import { appHome, checking, exec, machines, notify, run, spaces, theme } from "herdr";
import * as fs from "fs/promises";
import { listAll, scanAll, searchAll } from "./lib/aggregate.js";
import { loadDetail, withTurns } from "./lib/detail.js";
import { createDoneQueue } from "./lib/donequeue.js";
import { incompleteSignature } from "./lib/incomplete.js";
import { isValidSessionId, openSession, resumeCommand } from "./lib/launch.js";
import { probeMachines, sessionKey } from "./lib/machines.js";
import { checkPrStates } from "./lib/prcheck.js";
import { bulkDoneTargets } from "./lib/prstate.js";
import { filterHits } from "./lib/search.js";
import { filterSessions } from "./lib/sessions.js";
import { createStore, makeFsBackend } from "./lib/store.js";
import { buildSummaryPrompt, makeSummaryEntry, runClaude } from "./lib/summary.js";
import { buildTriagePrompt, parseTriageItems, pickClaudeMachine, triageTimeoutSec } from "./lib/triage.js";
import { PARTIAL_TEXT, SEARCH_PARTIAL_TEXT, bulkConfirmText, filterByProject, findSession } from "./lib/viewtext.js";
import { button, keyOf, noticeBand, projectLabel } from "./ui/common.js";
import { renderDetail } from "./ui/detail.js";
import { renderIncomplete } from "./ui/incomplete.js";
import { renderList } from "./ui/list.js";
import { renderSearch } from "./ui/search.js";

// 一覧・検索・走査は ~/.claude 全体を読むので、exec の既定（30 秒）より長く待つ
const LOAD_TIMEOUT_MS = 120_000;
// 会話詳細と PR の確認は 1 セッションずつ読む
const DETAIL_TIMEOUT_MS = 60_000;
// 読み込みの上限時間（spec R10-4）。exec の timeout に、解析の時間として 30 秒を足す
const LOAD_MARGIN_MS = 30_000;
const TIMED_OUT_TEXT = "読み込みに失敗しました: 時間内に終わりませんでした";
// トリアージの timeout の上限（spec R8-1。exec の上限 600 秒）
const TRIAGE_MAX_SEC = 600;
const NO_CLAUDE_MACHINE = "claude が使えるマシンがありません";
// PR の確認の上限時間。候補ごとに会話を読み、gh を呼ぶので、読み込みより長く待つ
const PR_TIMEOUT_MS = 300_000;
// 新しく作った Space が spaces() に現れるのを待つ間隔（spec R5-2）
const SPACE_WAIT_MS = 100;

// 区切り（spec N-7）。cx.timer.after(0) を待つとホストへ戻る。`await Promise.resolve()` では戻らない
const pauseWith = (cx) => () => new Promise((resolve) => cx.timer.after(0, resolve));
const errText = (e) => e?.message ?? String(e);

const VIEWS = [
  { id: "list", label: "一覧" },
  { id: "search", label: "検索" },
  { id: "incomplete", label: "未完了" },
];

function loadState(extra = {}) {
  return { loading: false, loaded: false, error: null, gen: 0, errors: [], partial: false, showMachine: false, ...extra };
}

export default class ClaudeResume extends View {
  init(_props, cx) {
    // render は check 中にも 1 回呼ばれるので、状態は guard の前に用意しておく
    this.view = "list";
    this.detail = null; // 開いている会話詳細（null なら一覧などの表示）
    this.statuses = null; // probeMachines の結果。起動時と一覧の「再読み込み」で取り直す
    this.list = loadState({ sessions: [] });
    this.filter = { kind: "all" };
    this.selected = 0;
    this.summaries = {};
    this.search = loadState({ hits: [], keyword: "", role: "all", selected: 0 });
    this.inc = loadState({
      candidates: [],
      project: "all",
      triage: null,
      triageBusy: false,
      triageError: null,
      pr: { items: {}, errors: [], busy: false, error: null, gen: 0 },
      confirm: null, // 一括完了の確認欄 {targets, text}
      bulkBusy: false,
      cardSummary: {}, // sessionKey -> {busy, error}
      doneBusy: {}, // sessionKey -> true
      doneError: {}, // sessionKey -> 文言
      active: null, // トリアージから選んだカードの sessionKey
    });
    this.handle = cx.focus_handle();
    this.listScroll = VirtualListScrollHandle.new();
    this.searchScroll = VirtualListScrollHandle.new();
    this.incScroll = ScrollHandle.new();
    this.searchInput = InputState.new({ placeholder: "キーワードを入力して Enter（空白を含む語も 1 語として探します）" });
    this.searchFocused = false;
    if (checking()) return;

    // localStorage はタブごとに分かれ、await の後で別の mod に書き込まれることがあるため使わない（spec R10-18）
    this.store = createStore(makeFsBackend(fs, `${appHome()}/data/claude-resume`));
    this.queue = createDoneQueue(exec);
    this.searchInput.on("submit", (_e, cx) => this.runSearch(cx));
    this.searchInput.on("focus", () => (this.searchFocused = true));
    this.searchInput.on("blur", () => (this.searchFocused = false));
    this.handle.focus();
    // init では読み込みを始めるだけにする（spec R10-3）
    this.reloadList(cx);
    cx.spawn(async (cx) => {
      this.inc.triage = await this.store.getTriage().catch(() => null);
      cx.notify();
    });
  }

  // ---- 読み込みの共通部分（spec R10-4・N-7） ----

  // work(pause) は、結果を反映する関数 apply(cx) を返す。上限を過ぎたあとに届いた結果は反映しない。
  // cx は持ち続けない約束なので、apply には cx.spawn のコールバックが受け取った cx を渡す
  load(state, timeoutMs, cx, work, errorPrefix = "読み込みに失敗しました") {
    if (state.loading) return;
    const gen = ++state.gen;
    const current = () => state.gen === gen && state.loading;
    state.loading = true;
    state.error = null;
    // Herdr.app に処理を黙って止められると catch も finally も走らないため、読み込み中のまま固まらないよう見張る
    const watchdog = cx.timer.after(timeoutMs + LOAD_MARGIN_MS, (cx) => {
      if (!current()) return;
      state.loading = false;
      state.error = TIMED_OUT_TEXT;
      cx.notify();
    });
    cx.spawn(async (cx) => {
      try {
        const apply = await work(pauseWith(cx));
        if (!current()) return;
        apply?.(cx);
        state.loaded = true;
      } catch (e) {
        if (!current()) return;
        state.error = `${errorPrefix}: ${errText(e)}`;
      }
      state.loading = false;
      watchdog.cancel();
      cx.notify();
    });
    cx.notify();
  }

  async getStatuses() {
    if (!this.statuses) this.statuses = await probeMachines(exec, machines());
    return this.statuses;
  }

  // ---- 一覧 ----

  reloadList(cx) {
    this.load(this.list, LOAD_TIMEOUT_MS, cx, async (pause) => {
      const statuses = await probeMachines(exec, machines());
      const res = await listAll(exec, statuses, { timeout: LOAD_TIMEOUT_MS, pause });
      const summaries = await this.store.getSummaries().catch(() => ({}));
      return () => {
        this.statuses = statuses;
        this.summaries = summaries;
        Object.assign(this.list, res);
        this.clampSelection();
      };
    });
  }

  filteredSessions(nowMs = Date.now()) {
    return filterSessions(this.list.sessions, this.filter, nowMs);
  }

  setFilter(filter, cx) {
    this.filter = filter;
    this.selected = 0;
    this.listScroll.scroll_to_item(0);
    cx.notify();
  }

  clampSelection() {
    const n = this.filteredSessions().length;
    this.selected = Math.max(0, Math.min(this.selected, n - 1));
  }

  // 一覧のクリックは sessionKey で届く（v_virtual_list の on_item_click）
  openFromListKey(key, cx) {
    const index = this.filteredSessions().findIndex((s) => keyOf(s) === key);
    if (index >= 0) this.openFromList(index, cx);
  }

  openFromList(index, cx) {
    const s = this.filteredSessions()[index];
    if (!s) return;
    this.selected = index;
    this.openDetail(s, "list", cx);
  }

  // ---- 検索 ----

  runSearch(cx) {
    const keyword = this.searchInput.value();
    this.search.keyword = keyword;
    this.search.selected = 0;
    this.load(
      this.search,
      LOAD_TIMEOUT_MS,
      cx,
      async (pause) => {
        const statuses = await this.getStatuses();
        const res = await searchAll(exec, statuses, keyword, { timeout: LOAD_TIMEOUT_MS, pause });
        return () => Object.assign(this.search, res);
      },
      "検索に失敗しました",
    );
  }

  shownHits() {
    return filterHits(this.search.hits, this.search.role);
  }

  setSearchRole(role, cx) {
    this.search.role = role;
    this.search.selected = 0;
    this.searchScroll.scroll_to_item(0);
    cx.notify();
  }

  openHitKey(key, cx) {
    const index = Number(key);
    const hit = this.shownHits()[index];
    if (!hit) return;
    this.search.selected = index;
    this.openHit(hit, cx);
  }

  // session_id が無い・形が合わない結果は開かない（spec R3-7）
  openHit(hit, cx) {
    if (!isValidSessionId(hit.session_id)) return;
    const listed = findSession(this.list.sessions, hit.machine, hit.session_id);
    const session = listed ?? {
      machine: hit.machine ?? null,
      session_id: hit.session_id,
      project: hit.project,
      project_name: projectLabel(hit.project),
      session_name: hit.prompt,
      last_ts: null,
    };
    this.openDetail(session, "search", cx);
  }

  // ---- 未完了 ----

  scanIncomplete(cx) {
    this.inc.confirm = null;
    this.load(
      this.inc,
      LOAD_TIMEOUT_MS,
      cx,
      async (pause) => {
        const statuses = await this.getStatuses();
        const res = await scanAll(exec, statuses, { timeout: LOAD_TIMEOUT_MS, pause });
        return (cx) => {
          Object.assign(this.inc, res);
          this.inc.pr = { items: {}, errors: [], busy: false, error: null, gen: this.inc.pr.gen + 1 };
          this.inc.doneError = {};
          this.inc.active = null;
          // Python 版と同じく、走査のあとに PR の状態を確かめる
          this.checkPr(false, cx);
        };
      },
      "走査に失敗しました",
    );
  }

  shownCandidates() {
    return filterByProject(this.inc.candidates, this.inc.project);
  }

  setIncProject(name, cx) {
    this.inc.project = name;
    this.inc.confirm = null;
    this.incScroll.scroll_to_item(0);
    cx.notify();
  }

  checkPr(refresh, cx) {
    const pr = this.inc.pr;
    const cands = this.inc.candidates;
    if (pr.busy || !cands.length) return;
    pr.busy = true;
    pr.error = null;
    const gen = ++pr.gen;
    const current = () => pr.gen === gen && pr.busy && this.inc.pr === pr;
    // 読み込みと同じく、黙って止められても「確認中」のまま固まらないよう見張る（spec R10-4）
    const watchdog = cx.timer.after(PR_TIMEOUT_MS, (cx) => {
      if (!current()) return;
      pr.busy = false;
      pr.error = "PR の状態を確認できませんでした: 時間内に終わりませんでした";
      cx.notify();
    });
    cx.spawn(async (cx) => {
      try {
        const statuses = await this.getStatuses();
        const caches = {};
        for (const m of new Set(cands.map((c) => c.machine ?? null))) caches[m ?? ""] = await this.store.getPrCache(m);
        const res = await checkPrStates(exec, statuses, cands, {
          caches,
          refresh,
          nowSec: Date.now() / 1000,
          timeout: DETAIL_TIMEOUT_MS,
          pause: pauseWith(cx),
        });
        if (!current()) return;
        pr.items = res.items;
        pr.errors = res.errors;
        for (const [m, u] of Object.entries(res.updates)) {
          await this.store.mergePrCache(m === "" ? null : m, u.prs, u.links).catch((e) => {
            notify({ title: "PR の判定を保存できませんでした", body: errText(e), level: "warning" });
          });
        }
      } catch (e) {
        if (!current()) return;
        pr.error = `PR の状態を確認できませんでした: ${errText(e)}`;
      }
      pr.busy = false;
      watchdog.cancel();
      cx.notify();
    });
    cx.notify();
  }

  // 一括完了の対象は、プロジェクトで絞り込んだ後の候補から数える（spec R10-13）
  bulkTargets() {
    return bulkDoneTargets(this.shownCandidates(), this.inc.pr.items);
  }

  askBulkDone(cx) {
    const targets = this.bulkTargets();
    if (!targets.length) return;
    this.inc.confirm = { targets, text: bulkConfirmText(targets, this.inc.pr.items) };
    this.incScroll.scroll_to_item(0);
    cx.notify();
  }

  runBulkDone(cx) {
    const confirm = this.inc.confirm;
    if (!confirm || this.inc.bulkBusy) return;
    this.inc.confirm = null;
    this.inc.bulkBusy = true;
    cx.spawn(async (cx) => {
      // 1 件ずつ書き、成功した候補だけを除く。失敗した候補は理由とともに残す（spec R10-14）
      const { done, failed } = await this.queue.markMany(confirm.targets);
      this.removeCandidates(done);
      for (const f of failed) this.inc.doneError[keyOf(f.candidate)] = `完了にできませんでした: ${f.message}`;
      this.inc.bulkBusy = false;
      notify({
        title: `${done.length}件を完了にしました`,
        body: failed.length ? `${failed.length}件は失敗しました` : undefined,
        level: failed.length ? "warning" : "success",
      });
      cx.notify();
    });
    cx.notify();
  }

  removeCandidates(cands) {
    const keys = new Set(cands.map(keyOf));
    this.inc.candidates = this.inc.candidates.filter((c) => !keys.has(keyOf(c)));
  }

  // 完了にする（カード・詳細の両方から呼ぶ）。成功したら true
  async markDone(session, lastTs) {
    const key = keyOf(session);
    this.inc.doneBusy[key] = true;
    delete this.inc.doneError[key];
    try {
      await this.queue.markDone(session.machine ?? null, session.session_id, lastTs);
      this.removeCandidates([session]);
      return true;
    } catch (e) {
      this.inc.doneError[key] = `完了にできませんでした: ${errText(e)}`;
      return false;
    } finally {
      delete this.inc.doneBusy[key];
    }
  }

  markCardDone(c, cx) {
    cx.spawn(async (cx) => {
      await this.markDone(c, c.last_ts);
      cx.notify();
    });
    cx.notify();
  }

  openCard(c, cx) {
    const listed = findSession(this.list.sessions, c.machine, c.session_id);
    const session = {
      ...c,
      session_name: c.session_name || (c.intent || "").slice(0, 60) || "(未完了セッション)",
      msg_count: listed?.msg_count,
    };
    this.openDetail(session, "incomplete", cx);
  }

  // カードの要約: 本文を読み、要約して保存する。一覧の概数があれば記録し、カードで再表示できるようにする（spec R6-4）
  summarizeCard(c, cx) {
    const key = keyOf(c);
    if (this.inc.cardSummary[key]?.busy) return;
    const st = (this.inc.cardSummary[key] = { busy: true, error: null });
    cx.spawn(async (cx) => {
      try {
        const d = await loadDetail(exec, c.machine ?? null, c.session_id, { timeout: DETAIL_TIMEOUT_MS, pause: pauseWith(cx) });
        const listed = findSession(this.list.sessions, c.machine, c.session_id);
        st.error = await this.summarize(c, d.messages, d.partial, listed?.msg_count);
        // 一覧に無いセッションは概数が無く、カードでの再表示の条件に合わないので、作った要約はその場で出す
        if (!st.error) st.text = this.summaries[key]?.summary ?? null;
      } catch (e) {
        st.error = `要約取得に失敗: ${errText(e)}`;
      }
      st.busy = false;
      cx.notify();
    });
    cx.notify();
  }

  // 要約を作って保存する。失敗したら文言を返す
  async summarize(session, messages, partial, listMsgCount) {
    if (!messages.length) return "メッセージがありません";
    const r = await runClaude(exec, session.machine ?? null, buildSummaryPrompt(messages));
    if (!r.ok) return r.error;
    const key = keyOf(session);
    const entry = makeSummaryEntry({
      summary: r.text,
      messageCount: messages.length,
      listMsgCount,
      generatedAt: new Date().toISOString(),
      partial,
    });
    if (!entry) {
      // 行が欠けた本文の要約は保存せず、その場だけ出す（spec E-6）
      if (this.detail && keyOf(this.detail.session) === key) this.detail.unsavedSummary = r.text;
      return null;
    }
    this.summaries = { ...this.summaries, [key]: entry };
    await this.store.putSummary(key, entry).catch((e) => {
      notify({ title: "要約を保存できませんでした", body: errText(e), level: "warning" });
    });
    return null;
  }

  runTriage(cx) {
    const inc = this.inc;
    const cands = inc.candidates;
    if (inc.triageBusy || !cands.length) return;
    inc.triageBusy = true;
    inc.triageError = null;
    cx.spawn(async (cx) => {
      try {
        const m = await pickClaudeMachine(exec, await this.getStatuses());
        if (m === undefined) {
          inc.triageError = NO_CLAUDE_MACHINE;
        } else {
          const timeoutSec = Math.min(triageTimeoutSec(cands.length), TRIAGE_MAX_SEC);
          const r = await runClaude(exec, m, buildTriagePrompt(cands), { timeoutSec });
          if (!r.ok) {
            inc.triageError = r.error;
          } else {
            inc.triage = {
              signature: incompleteSignature(cands),
              items: parseTriageItems(r.text, cands),
              raw: r.text,
              generated_at: new Date().toISOString(),
            };
            await this.store.putTriage(inc.triage).catch((e) => {
              notify({ title: "トリアージを保存できませんでした", body: errText(e), level: "warning" });
            });
          }
        }
      } catch (e) {
        inc.triageError = `トリアージの取得に失敗しました: ${errText(e)}`;
      }
      inc.triageBusy = false;
      cx.notify();
    });
    cx.notify();
  }

  // トリアージの項目から、該当するカードを選んで表示する（spec R10-11）
  jumpToCard(item, cx) {
    const key = keyOf(item);
    this.inc.active = key;
    // カードの位置（スクロール領域の子の番号）は、描画のときに ui/incomplete.js が記録する
    const index = this.incCardIndex?.get(key);
    if (index !== undefined) this.incScroll.scroll_to_item(index);
    cx.notify();
  }

  // カードの並び。トリアージ済みなら、トリアージに挙がった候補を先にする（Python 版と同じ）
  incOrder() {
    const cands = this.shownCandidates();
    const items = this.inc.triage?.items;
    if (!items?.length) return cands;
    const hit = new Set(items.map((it) => sessionKey(it.machine ?? null, it.session_id)));
    return [...cands.filter((c) => hit.has(keyOf(c))), ...cands.filter((c) => !hit.has(keyOf(c)))];
  }

  // ---- 会話詳細 ----

  openDetail(session, from, cx) {
    const d = (this.detail = {
      ...loadState(),
      session,
      from,
      items: [],
      messages: [],
      expanded: new Set(),
      summaryBusy: false,
      summaryError: null,
      unsavedSummary: null,
      doneBusy: false,
      doneError: null,
    });
    this.handle.focus();
    this.load(d, DETAIL_TIMEOUT_MS, cx, async (pause) => {
      const r = await loadDetail(exec, session.machine ?? null, session.session_id, { timeout: DETAIL_TIMEOUT_MS, pause });
      return () => {
        d.items = withTurns(r.items);
        d.messages = r.messages;
        d.partial = r.partial;
      };
    });
  }

  closeDetail(cx) {
    // 選択位置・絞り込み・検索語はそのまま残す（spec R10-1）
    this.detail = null;
    if (this.view === "list") this.listScroll.scroll_to_item(this.selected);
    if (this.view === "search") this.searchScroll.scroll_to_item(this.search.selected);
    this.handle.focus();
    cx.notify();
  }

  toggleDetailItem(key, cx) {
    const d = this.detail;
    if (!d) return;
    const i = Number(key);
    if (d.expanded.has(i)) d.expanded.delete(i);
    else d.expanded.add(i);
    cx.notify();
  }

  // 完了にするときの last_ts。検索から開いたときは、一覧に同じセッションがあるときだけ（spec R10-16）
  detailDoneTs() {
    const d = this.detail;
    if (!d || !isValidSessionId(d.session.session_id)) return null;
    if (d.from === "search") return findSession(this.list.sessions, d.session.machine, d.session.session_id)?.last_ts ?? null;
    return d.session.last_ts ?? null;
  }

  markDetailDone(cx) {
    const d = this.detail;
    const ts = this.detailDoneTs();
    if (!d || ts === null || d.doneBusy) return;
    d.doneBusy = true;
    d.doneError = null;
    cx.spawn(async (cx) => {
      const ok = await this.markDone(d.session, ts);
      d.doneBusy = false;
      if (ok) {
        notify({ title: "完了にしました", body: d.session.project_name, level: "success" });
        if (this.detail === d) this.closeDetail(cx);
      } else {
        d.doneError = this.inc.doneError[keyOf(d.session)];
      }
      cx.notify();
    });
    cx.notify();
  }

  summarizeDetail(cx) {
    const d = this.detail;
    if (!d || d.summaryBusy || !d.loaded) return;
    d.summaryBusy = true;
    d.summaryError = null;
    d.unsavedSummary = null;
    // 一覧の概数は、一覧から開いたときだけ記録する（spec R6-4）
    const listMsgCount = d.from === "list" ? d.session.msg_count : undefined;
    cx.spawn(async (cx) => {
      try {
        d.summaryError = await this.summarize(d.session, d.messages, d.partial, listMsgCount);
      } catch (e) {
        d.summaryError = `要約取得に失敗: ${errText(e)}`;
      }
      d.summaryBusy = false;
      cx.notify();
    });
    cx.notify();
  }

  // ---- 開く・コピー（spec R5） ----

  openInHerdr(session, cx) {
    cx.spawn(async (cx) => {
      try {
        // WSL などの新しい Space は spaces() に現れるまで時間がかかるので、待ちながら探し直す（spec R5-2）
        const wait = () => new Promise((resolve) => cx.timer.after(SPACE_WAIT_MS, resolve));
        await openSession(run, async () => spaces(), {
          machine: session.machine ?? null,
          project: session.project,
          sessionId: session.session_id,
        }, { wait });
      } catch (e) {
        notify({ title: "Herdr.appで開けませんでした", body: errText(e), level: "error" });
      }
    });
  }

  copyCommand(session, cx) {
    try {
      cx.write_to_clipboard(resumeCommand(session.project, session.session_id));
      notify({ title: "コマンドをコピーしました", level: "success", timeout: 2000 });
    } catch (e) {
      notify({ title: "コピーできませんでした", body: errText(e), level: "error" });
    }
  }

  // PR を既定のブラウザで開く。起動できなければ URL をコピーする（spec R10-10）
  openPr(url, cx) {
    if (!url) return;
    cx.spawn(async (cx) => {
      try {
        // explorer.exe は開けたときも終了コード 1 を返すので、終了コードは見ない
        await exec("explorer.exe", [url]);
      } catch {
        cx.write_to_clipboard(url);
        notify({ title: "ブラウザを開けなかったため、PR の URL をコピーしました", body: url, level: "warning" });
      }
    });
  }

  // ---- キー操作（spec R10-2: ↑↓ は選択だけ、Enter で開く、Esc で戻る） ----

  onKey(e, cx) {
    const k = e.key;
    if (this.detail) {
      if (k !== "escape") return;
      this.closeDetail(cx);
    } else if (this.view === "list") {
      const n = this.filteredSessions().length;
      if (k === "down" && n) this.selected = Math.min(this.selected + 1, n - 1);
      else if (k === "up" && n) this.selected = Math.max(this.selected - 1, 0);
      else if (k === "enter") return this.openFromList(this.selected, cx), cx.stop_propagation();
      else return;
      this.listScroll.scroll_to_item(this.selected);
    } else if (this.view === "search") {
      const hits = this.shownHits();
      const n = hits.length;
      if (k === "down" && n) this.search.selected = Math.min(this.search.selected + 1, n - 1);
      else if (k === "up" && n) this.search.selected = Math.max(this.search.selected - 1, 0);
      // 入力欄の Enter は検索（submit）なので、ここでは開かない
      else if (k === "enter" && !this.searchFocused && hits[this.search.selected]) {
        this.openHit(hits[this.search.selected], cx);
        return cx.stop_propagation();
      } else if (k === "escape" && this.searchFocused) {
        this.handle.focus();
      } else return;
      this.searchScroll.scroll_to_item(this.search.selected);
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  setView(view, cx) {
    this.detail = null;
    this.view = view;
    if (view === "search") this.searchInput.focus();
    else this.handle.focus();
    // 未完了は、初めて開いたときに走査する
    if (view === "incomplete" && !this.inc.loaded && !this.inc.loading) this.scanIncomplete(cx);
    cx.notify();
  }

  // ---- 描画 ----

  topBar(t) {
    const tab = (v) => {
      const active = this.view === v.id && !this.detail;
      return h_flex()
        .id(`cr-tab-${v.id}`)
        .h(28)
        .px(12)
        .items_center()
        .rounded(6)
        .text_size(12.5)
        .cursor_pointer()
        .text_color(active ? t.foreground : t.muted)
        .when(active, (el) => el.bg(t.selected).font_semibold())
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.setView(v.id, cx))
        .child(v.label);
    };
    let right = null;
    if (!this.detail && this.view === "list") {
      right = button(t, "cr-reload", this.list.loading ? "読み込み中…" : "再読み込み", (_e, cx) => this.reloadList(cx), {
        disabled: this.list.loading,
        busy: this.list.loading,
      });
    } else if (!this.detail && this.view === "incomplete") {
      right = button(t, "cr-rescan", this.inc.loading ? "走査中…" : "再走査", (_e, cx) => this.scanIncomplete(cx), {
        disabled: this.inc.loading,
        busy: this.inc.loading,
      });
    }
    return h_flex()
      .flex_none()
      .h(44)
      .px(14)
      .gap(6)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .bg(t.chrome)
      .child(div().font_semibold().text_size(13.5).text_color(t.foreground).mr(10).child("Claude Resume"))
      .children(VIEWS.map(tab))
      .child(div().flex_1())
      .when(Boolean(right), (el) => el.child(right));
  }

  // 上部の帯に出す文言（spec R10-6）
  notices() {
    if (this.detail) {
      const d = this.detail;
      return [d.error, d.partial ? PARTIAL_TEXT : null];
    }
    if (this.view === "list") return [this.list.error, ...this.list.errors, this.list.partial ? PARTIAL_TEXT : null];
    if (this.view === "search") {
      const s = this.search;
      return [s.error, ...s.errors, s.partial ? SEARCH_PARTIAL_TEXT : null];
    }
    const inc = this.inc;
    return [inc.error, ...inc.errors, inc.partial ? PARTIAL_TEXT : null, inc.pr.error, ...inc.pr.errors];
  }

  body(t) {
    if (this.detail) return renderDetail(this, t);
    if (this.view === "list") return renderList(this, t);
    if (this.view === "search") return renderSearch(this, t);
    return renderIncomplete(this, t);
  }

  render() {
    const t = theme();
    const band = noticeBand(t, this.notices());
    return v_flex()
      .id("claude-resume")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .child(this.topBar(t))
      .when(Boolean(band), (el) => el.child(band))
      .child(this.body(t));
  }
}
