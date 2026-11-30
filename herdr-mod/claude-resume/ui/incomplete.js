// 未完了（spec 4.7〜4.9・R10-8〜R10-15）: 左にプロジェクトの絞り込み、右にトリアージ・PR の操作バー・カード。
// カードは操作ボタンを多く持つので、遅延リスト（行の中でハンドラを登録できない）ではなく通常のスクロール領域に並べる。
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { incompleteSignature } from "../lib/incomplete.js";
import { isValidSessionId, resumeCommand } from "../lib/launch.js";
import { relativeTime } from "../lib/sessions.js";
import { isSummaryMarkedInList } from "../lib/summary.js";
import {
  findSession,
  incompleteProjects,
  machineName,
  prBadge,
  staleProjectsText,
  staleSessions,
  triageView,
} from "../lib/viewtext.js";
import { button, chip, errorLine, keyOf, panel, placeholder, shortTime, sideGroup, sideItem, spinner } from "./common.js";

function sidebar(app, t) {
  const inc = app.inc;
  const item = (id, label, count, name) =>
    sideItem(t, id, label, count, inc.project === name, (_e, cx) => app.setIncProject(name, cx));
  return v_flex()
    .id("cr-inc-side")
    .w(200)
    .flex_none()
    .min_h(0)
    .p(6)
    .border_r(1)
    .border_color(t.border)
    .bg(t.chrome)
    .overflow_y_scroll()
    .child(sideGroup(t, "Filters"))
    .child(item("cr-inc-all", "すべて", inc.candidates.length, "all"))
    .child(sideGroup(t, "Projects"))
    .children(incompleteProjects(inc.candidates).map((p, i) => item(`cr-inc-p${i}`, p.name, p.count, p.name)));
}

const busyLine = (t, text) => h_flex().gap(8).items_center().text_size(12).text_color(t.dim).child(spinner(t)).child(text);

function triagePanel(app, t) {
  const inc = app.inc;
  const p = panel(t, "⚡ AI トリアージ");
  if (inc.triageBusy) return p.child(busyLine(t, "分類を生成中…（数十秒かかることがあります）"));
  const triage = inc.triage;
  if (!triage) {
    return p
      .when(Boolean(inc.triageError), (el) => el.child(errorLine(t, inc.triageError)))
      .child(
        h_flex().child(
          button(t, "cr-triage-run", inc.triageError ? "再試行" : "AI でトリアージ", (_e, cx) => app.runTriage(cx), {
            kind: "primary",
            disabled: !inc.candidates.length,
          }),
        ),
      );
  }
  // 署名が今の候補と違えば、結果を消さずに「要再走査」を出す（spec R8-4・R10-12）
  const stale = inc.loaded && triage.signature !== incompleteSignature(inc.candidates);
  const changed = stale ? staleSessions(triage.signature, inc.candidates) : [];
  const view = triageView(triage, inc.project);
  let content;
  if (view.kind !== "groups") content = [div().text_size(12.5).text_color(t.foreground).child(view.text)];
  else {
    content = view.groups.map((g) =>
      v_flex()
        .gap(2)
        .child(div().text_size(11.5).font_semibold().text_color(t.muted).child(`${g.cat}: ${g.label}（${g.items.length}）`))
        .children(
          g.items.map((it, j) =>
            h_flex()
              .id(`cr-tri-${g.cat}-${j}`)
              .gap(8)
              .px(6)
              .py(3)
              .rounded(5)
              .cursor_pointer()
              .text_size(12)
              .when(inc.active === keyOf(it), (el) => el.bg(t.selected))
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => app.jumpToCard(it, cx))
              .child(div().flex_none().max_w(180).truncate().text_color(t.accent).child(it.project_name ?? ""))
              .child(div().flex_1().min_w(0).text_color(t.foreground).child(it.note || "(内容不明)")),
          ),
        ),
    );
  }
  return p
    .when(stale, (el) =>
      el.child(
        v_flex()
          .gap(2)
          .text_size(11.5)
          .text_color(t.blocked)
          .child(`⟳ 前回トリアージ後に ${changed.length} 件のセッションが進行・追加されています。最新の状況を反映するには再走査（再生成）してください。`)
          .when(changed.length > 0, (e2) => e2.child(div().text_color(t.muted).child(staleProjectsText(changed)))),
      ),
    )
    .children(content)
    .when(Boolean(inc.triageError), (el) => el.child(errorLine(t, inc.triageError)))
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .child(div().text_size(11).text_color(t.dim).child(`${shortTime(triage.generated_at)} 生成`))
        .when(stale, (el) => el.child(chip(t, "要再走査", t.blocked)))
        .child(div().flex_1())
        .child(button(t, "cr-triage-redo", "再走査", (_e, cx) => app.runTriage(cx), { disabled: !inc.candidates.length })),
    );
}

// カードの上の PR の操作バー（Python 版 renderPrBar と同じ構成）
function prBar(app, t) {
  const inc = app.inc;
  const bar = h_flex().flex_none().gap(8).items_center().text_size(11.5).text_color(t.dim);
  if (inc.pr.busy) return bar.child(busyLine(t, "PR のマージ状態を確認中…"));
  const targets = app.bulkTargets();
  return bar
    .child(
      targets.length
        ? button(t, "cr-bulk", inc.bulkBusy ? "完了にしています…" : `✓ マージ済み ${targets.length}件を完了にする`, (_e, cx) => app.askBulkDone(cx), {
            disabled: inc.bulkBusy || Boolean(inc.confirm),
            busy: inc.bulkBusy,
          })
        : div().child("マージ済みの候補はありません"),
    )
    .child(button(t, "cr-pr-recheck", "マージ状態を再確認", (_e, cx) => app.checkPr(true, cx)));
}

// 一括完了の確認欄（spec R10-5・R10-13）
function confirmPanel(app, t) {
  const c = app.inc.confirm;
  return panel(t, "確認", { accent: true })
    .children(c.text.split("\n").map((line) => div().text_size(12.5).text_color(t.foreground).child(line || " ")))
    .child(
      h_flex()
        .gap(8)
        .child(button(t, "cr-bulk-yes", "実行する", (_e, cx) => app.runBulkDone(cx), { kind: "primary" }))
        .child(
          button(t, "cr-bulk-no", "やめる", (_e, cx) => {
            app.inc.confirm = null;
            cx.notify();
          }),
        ),
    );
}

function prBadgeElement(app, t, c) {
  const item = app.inc.pr.items[keyOf(c)];
  const badge = prBadge(item);
  if (!badge) return null;
  const color = { merged: t.done, closed: t.dim, open: t.working, error: t.blocked }[badge.status] ?? t.muted;
  const el = h_flex()
    .id(`cr-pr-${keyOf(c)}`)
    .flex_none()
    .px(6)
    .py(1)
    .rounded(4)
    .border_1()
    .border_color(color)
    .text_size(10.5)
    .text_color(color)
    .child(badge.text);
  if (!item?.url) return el;
  return el
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => app.openPr(item.url, cx));
}

function cardSummary(app, t, c, key) {
  const st = app.inc.cardSummary[key] ?? {};
  const listed = findSession(app.list.sessions, c.machine, c.session_id);
  const entry = app.summaries[key];
  // カードは一覧の概数で判定する（spec R6-4）。いまカードで作った要約はその場で出す
  const text = st.text ?? (isSummaryMarkedInList(entry, listed?.msg_count) ? entry.summary : null);
  if (text) {
    return v_flex()
      .gap(4)
      .p(8)
      .rounded(6)
      .bg(t.raised)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().flex_1().text_size(11).font_semibold().text_color(t.muted).child("⚡ AI 要約"))
          .child(button(t, `cr-cs-redo-${key}`, st.busy ? "要約生成中…" : "再生成", (_e, cx) => app.summarizeCard(c, cx), { disabled: st.busy, busy: st.busy })),
      )
      .child(div().text_size(12).text_color(t.foreground).child(text));
  }
  return v_flex()
    .gap(4)
    .child(
      h_flex().child(
        button(t, `cr-cs-${key}`, st.busy ? "要約生成中…" : st.error ? "⚡ 再試行" : "⚡ このセッションを要約", (_e, cx) => app.summarizeCard(c, cx), {
          disabled: st.busy,
          busy: st.busy,
        }),
      ),
    )
    .when(Boolean(st.error), (el) => el.child(errorLine(t, st.error)));
}

function card(app, t, c, nowMs) {
  const key = keyOf(c);
  const inc = app.inc;
  const valid = isValidSessionId(c.session_id);
  const doneBusy = Boolean(inc.doneBusy[key]);
  const badge = prBadgeElement(app, t, c);
  let cmd = "";
  if (valid) cmd = resumeCommand(c.project, c.session_id);
  return v_flex()
    .id(`cr-card-${key}`)
    .flex_none()
    .gap(6)
    .p(12)
    .rounded(8)
    .border_1()
    .border_color(inc.active === key ? t.accent : t.border)
    .bg(t.surface)
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .text_size(11.5)
        .child(div().flex_none().max_w(260).truncate().text_color(t.accent).font_semibold().child(c.project_name ?? ""))
        .child(div().flex_none().text_color(t.muted).child(relativeTime(c.last_ts, nowMs)))
        .child(chip(t, `強度 ${c.strength}`, c.tier === "strong" ? t.blocked : t.muted))
        .when(inc.showMachine, (el) => el.child(div().flex_none().text_color(t.muted).child(machineName(c.machine))))
        .when(Boolean(badge), (el) => el.child(badge)),
    )
    .child(
      div()
        .id(`cr-intent-${key}`)
        .text_size(12.5)
        .text_color(t.foreground)
        .cursor_pointer()
        .hover((s) => s.text_color(t.accent))
        .on_click((_e, cx) => app.openCard(c, cx))
        .child(c.intent || "(依頼文なし)"),
    )
    .when((c.signals ?? []).length > 0, (el) => el.child(h_flex().flex_wrap().gap(4).children(c.signals.map((s) => chip(t, s)))))
    .children(
      (c.evidence ?? [])
        .filter((ev) => ev.text)
        .map((ev) => h_flex().gap(6).text_size(11.5).child(div().flex_none().text_color(t.muted).child(`${ev.label}:`)).child(div().flex_1().min_w(0).text_color(t.dim).child(ev.text))),
    )
    .when(Boolean(inc.doneError[key]), (el) => el.child(errorLine(t, inc.doneError[key])))
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(button(t, `cr-done-${key}`, doneBusy ? "完了にしています…" : "✓ 完了にする", (_e, cx) => app.markCardDone(c, cx), { disabled: doneBusy || !valid, busy: doneBusy }))
        .child(button(t, `cr-detail-${key}`, "詳細", (_e, cx) => app.openCard(c, cx), { disabled: !valid }))
        .child(button(t, `cr-open-${key}`, "Herdr.appで開く", (_e, cx) => app.openInHerdr(c, cx), { kind: "primary", disabled: !valid }))
        .child(button(t, `cr-copy-${key}`, "コピー", (_e, cx) => app.copyCommand(c, cx), { disabled: !valid }))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(cmd)),
    )
    .child(cardSummary(app, t, c, key));
}

const groupHeader = (t, text) => div().flex_none().pt(6).text_size(11.5).font_semibold().text_color(t.muted).child(text);

export function renderIncomplete(app, t) {
  const inc = app.inc;
  const nowMs = Date.now();
  const children = [];
  const cardIndex = new Map();
  const push = (el) => children.push(el);

  push(
    div()
      .flex_none()
      .text_size(11.5)
      .text_color(t.dim)
      .child(
        "過去の Claude セッションを走査し、「やり残し」の疑いがある作業を検出します（AI 未応答で終了・やり残し表現・確認待ちなどを手がかりに抽出）。" +
          "「AI でトリアージ」を押すと、ノイズを除外し A:中断/保留・B:最終工程残り・C:未着手 に分類した要約を生成します。結果は保存され、次回は即表示されます。",
      ),
  );
  push(triagePanel(app, t));

  const cands = app.shownCandidates();
  if (inc.loading) push(placeholder(t, "セッションを走査中…", { busy: true }));
  else if (!inc.loaded) push(placeholder(t, inc.error ? "走査できませんでした。右上の「再走査」で走査し直せます" : ""));
  else if (!inc.candidates.length) push(placeholder(t, "未完了の候補は見つかりませんでした 🎉"));
  else if (!cands.length) push(placeholder(t, "このプロジェクトに未完了の候補はありません"));
  else {
    const order = app.incOrder();
    const triaged = order !== cands;
    const projectNote = inc.project !== "all" ? `（${inc.project}）` : "";
    push(groupHeader(t, `未完了の候補: ${cands.length}件${projectNote}・${triaged ? "トリアージ順" : "優先度順"}`));
    push(prBar(app, t));
    if (inc.confirm) push(confirmPanel(app, t));
    const hitKeys = new Set((inc.triage?.items ?? []).map((it) => keyOf(it)));
    const hitCount = triaged ? order.filter((c) => hitKeys.has(keyOf(c))).length : 0;
    order.forEach((c, i) => {
      if (triaged && i === 0 && hitCount > 0) push(groupHeader(t, `★ トリアージ該当（${hitCount}件）`));
      if (triaged && i === hitCount && hitCount < order.length) push(groupHeader(t, `その他の候補（${order.length - hitCount}件）`));
      cardIndex.set(keyOf(c), children.length);
      push(card(app, t, c, nowMs));
    });
  }
  // トリアージの項目から、そのカードの位置（スクロール領域の子の番号）へ移るため
  app.incCardIndex = cardIndex;

  return h_flex()
    .flex_1()
    .min_h(0)
    .items_stretch()
    .child(sidebar(app, t))
    .child(
      v_flex()
        .id("cr-inc-scroll")
        .flex_1()
        .min_w(0)
        .min_h(0)
        .p(14)
        .gap(10)
        .overflow_y_scrollbar()
        .track_scroll(app.incScroll)
        .children(children),
    );
}
