// 直近セッション一覧（spec 4.2）: 左に絞り込み、右に一覧。行の判定・文言は lib のものを使う。
import { div } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar } from "gpui-base";
import { sessionKey } from "../lib/machines.js";
import { filterCounts, relativeTime } from "../lib/sessions.js";
import { isSummaryMarkedInList } from "../lib/summary.js";
import { machineName } from "../lib/viewtext.js";
import { oneLine, placeholder, sideGroup, sideItem } from "./common.js";

export const ROW_HEIGHT = 30;

const sameFilter = (a, b) => a.kind === b.kind && (a.kind !== "project" || a.name === b.name);

function sidebar(app, t, nowMs) {
  const counts = filterCounts(app.list.sessions, nowMs);
  const item = (id, label, count, filter) =>
    sideItem(t, id, label, count, sameFilter(app.filter, filter), (_e, cx) => app.setFilter(filter, cx));
  return v_flex()
    .id("cr-list-side")
    .w(200)
    .flex_none()
    .min_h(0)
    .p(6)
    .border_r(1)
    .border_color(t.border)
    .bg(t.chrome)
    .overflow_y_scroll()
    .child(sideGroup(t, "Filters"))
    .child(item("cr-f-all", "すべて", counts.all, { kind: "all" }))
    .child(item("cr-f-today", "今日", counts.today, { kind: "today" }))
    .child(item("cr-f-week", "今週", counts.week, { kind: "week" }))
    .child(sideGroup(t, "Projects"))
    .children(counts.projects.map((p, i) => item(`cr-f-p${i}`, p.name, p.count, { kind: "project", name: p.name })));
}

function header(t, showMachine) {
  const cell = (w, text, right = false) => div().w(w).flex_none().when(right, (el) => el.text_right()).child(text);
  return h_flex()
    .flex_none()
    .h(26)
    .px(12)
    .gap(10)
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .text_size(10.5)
    .font_semibold()
    .text_color(t.dim)
    .child(div().w(10).flex_none())
    .child(cell(150, "Project"))
    .child(div().flex_1().min_w(0).child("Session"))
    .when(showMachine, (el) => el.child(cell(90, "Machine")))
    .child(cell(44, "Msgs", true))
    .child(cell(64, "Time", true));
}

function row(app, t, s, index, selected, nowMs) {
  const marked = isSummaryMarkedInList(app.summaries[sessionKey(s.machine, s.session_id)], s.msg_count);
  return h_flex()
    .id(`cr-row-${index}`)
    .h(ROW_HEIGHT)
    .px(12)
    .gap(10)
    .items_center()
    .text_size(12.5)
    .cursor_pointer()
    .when(selected, (el) => el.bg(t.selected))
    .hover((st) => st.bg(t.hover))
    .child(div().w(10).flex_none().text_size(9).text_color(marked ? t.done : t.dim).child(marked ? "●" : "○"))
    .child(div().w(150).flex_none().truncate().text_color(t.accent).child(s.project_name ?? ""))
    .child(
      h_flex()
        .flex_1()
        .min_w(0)
        .gap(8)
        .child(div().flex_none().max_w(260).truncate().text_color(t.foreground).child(oneLine(s.session_name) || "(名前なし)"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(oneLine(s.preview))),
    )
    .when(app.list.showMachine, (el) => el.child(div().w(90).flex_none().truncate().text_size(11).text_color(t.muted).child(machineName(s.machine))))
    .child(div().w(44).flex_none().text_right().text_size(11.5).text_color(t.muted).child(String(s.msg_count)))
    .child(div().w(64).flex_none().text_right().text_size(11.5).text_color(t.muted).child(relativeTime(s.last_ts, nowMs)));
}

export function renderList(app, t) {
  const nowMs = Date.now();
  const rows = app.filteredSessions(nowMs);
  let body;
  if (app.list.loading && !app.list.loaded) body = placeholder(t, "読み込み中…", { busy: true });
  else if (!rows.length) body = placeholder(t, "セッションが見つかりません");
  else {
    body = div()
      .flex_1()
      .min_h(0)
      .relative()
      .child(
        v_virtual_list(
          "cr-list",
          rows.length,
          ROW_HEIGHT,
          (i) => sessionKey(rows[i].machine, rows[i].session_id),
          (range) => rows.slice(range.start, range.end).map((s, k) => row(app, t, s, range.start + k, range.start + k === app.selected, nowMs)),
        )
          // 行の描画の中で on_click を呼ぶと例外になり、行が 1 つも出ない（gpui-kit.d.ts）。クリックはリストで受ける
          .on_item_click((key, cx) => app.openFromListKey(key, cx))
          .track_scroll(app.listScroll)
          .size_full(),
      )
      .child(Scrollbar.vertical("cr-list").absolute().inset_0());
  }
  return h_flex()
    .flex_1()
    .min_h(0)
    .items_stretch()
    .child(sidebar(app, t, nowMs))
    .child(v_flex().flex_1().min_w(0).min_h(0).child(header(t, app.list.showMachine)).child(body));
}
