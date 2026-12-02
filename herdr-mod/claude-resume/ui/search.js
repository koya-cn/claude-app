// キーワード検索（spec 4.3）: 上に入力欄と役割の絞り込み、中に結果、下に選択中の結果の操作。
// 結果の行の中ではハンドラを登録できない（gpui-kit.d.ts）ため、行のクリックはリストの on_item_click で受け、
// 「Herdr.app で開く」「コピー」は選択中の結果に対する操作として下の帯に置く（spec R3-7）。
import { div } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Input, Scrollbar } from "gpui-base";
import { isValidSessionId, resumeCommand } from "../lib/launch.js";
import { machineName } from "../lib/viewtext.js";
import { button, chip, oneLine, placeholder, projectLabel } from "./common.js";

const ROW_HEIGHT = 50;

const ROLES = [
  { id: "all", label: "すべて" },
  { id: "user", label: "User" },
  { id: "assistant", label: "AI" },
  { id: "tool", label: "Tool" },
];

function roleLabel(hit) {
  if (hit.role === "user") return "User";
  if (hit.role === "tool") return `Tool: ${hit.tool_name ?? ""}`;
  return "AI";
}

function roleColor(t, hit) {
  if (hit.role === "user") return t.accent;
  if (hit.role === "tool") return t.working;
  return t.done;
}

function row(app, t, hit, index, selected) {
  const valid = isValidSessionId(hit.session_id);
  return v_flex()
    .id(`cr-hit-${index}`)
    .h(ROW_HEIGHT)
    .px(14)
    .py(6)
    .gap(3)
    .justify_center()
    .cursor_pointer()
    .border_b(1)
    .border_color(t.border)
    .when(selected, (el) => el.bg(t.selected))
    .hover((st) => st.bg(t.hover))
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .text_size(11)
        .child(chip(t, roleLabel(hit), roleColor(t, hit)))
        .child(div().flex_none().text_color(t.muted).child(hit.timestamp || ""))
        .child(div().flex_none().max_w(220).truncate().text_color(t.accent).child(projectLabel(hit.project)))
        .when(app.search.showMachine, (el) => el.child(div().flex_none().text_color(t.muted).child(machineName(hit.machine))))
        .when(!valid, (el) => el.child(div().text_color(t.dim).child("（session_id が無いため開けません）"))),
    )
    .child(div().truncate().text_size(12.5).text_color(valid ? t.foreground : t.dim).child(oneLine(hit.prompt)));
}

function roleTabs(app, t) {
  return h_flex()
    .gap(4)
    .children(
      ROLES.map((r) =>
        h_flex()
          .id(`cr-role-${r.id}`)
          .h(24)
          .px(10)
          .items_center()
          .rounded(6)
          .text_size(11.5)
          .cursor_pointer()
          .text_color(app.search.role === r.id ? t.foreground : t.muted)
          .when(app.search.role === r.id, (el) => el.bg(t.selected).font_semibold())
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => app.setSearchRole(r.id, cx))
          .child(r.label),
      ),
    );
}

// 選択中の結果に対する操作（spec R3-7）
function actionBar(app, t, hit) {
  const valid = hit && isValidSessionId(hit.session_id);
  let cmd = "";
  if (valid) cmd = resumeCommand(hit.project, hit.session_id);
  return h_flex()
    .flex_none()
    .h(44)
    .px(14)
    .gap(8)
    .items_center()
    .border_t(1)
    .border_color(t.border)
    .bg(t.chrome)
    .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(valid ? cmd : hit ? "選択中の結果は開けません" : ""))
    .child(button(t, "cr-hit-detail", "全文表示", (_e, cx) => app.openHit(hit, cx), { kind: "primary", disabled: !valid }))
    .child(button(t, "cr-hit-open", "Herdr.appで開く", (_e, cx) => app.openInHerdr(hit, cx), { disabled: !valid }))
    .child(button(t, "cr-hit-copy", "コピー", (_e, cx) => app.copyCommand(hit, cx), { disabled: !valid }));
}

export function renderSearch(app, t) {
  const s = app.search;
  const hits = app.shownHits();
  const input = h_flex()
    .flex_none()
    .h(34)
    .px(10)
    .gap(8)
    .items_center()
    .rounded(8)
    .border_1()
    .border_color(t.input)
    .bg(t.surface)
    .child(Input.new(app.searchInput).flex_1().h_full().text_size(12.8).text_color(t.foreground))
    .child(button(t, "cr-search-run", s.loading ? "検索中…" : "検索", (_e, cx) => app.runSearch(cx), { disabled: s.loading, busy: s.loading }));

  let body;
  if (s.loading) body = placeholder(t, "検索中…", { busy: true });
  else if (!s.loaded) body = placeholder(t, "検索語を入力して Enter で検索します（↑↓ で選択、Enter で全文表示）");
  else if (!hits.length) body = placeholder(t, "結果が見つかりませんでした");
  else {
    body = div()
      .flex_1()
      .min_h(0)
      .relative()
      .child(
        v_virtual_list(
          "cr-search",
          hits.length,
          ROW_HEIGHT,
          (i) => String(i),
          (range) => hits.slice(range.start, range.end).map((h, k) => row(app, t, h, range.start + k, range.start + k === s.selected)),
        )
          .on_item_click((key, cx) => app.openHitKey(key, cx))
          .track_scroll(app.searchScroll)
          .size_full(),
      )
      .child(Scrollbar.vertical("cr-search").absolute().inset_0());
  }

  const countText = s.loaded && !s.loading ? `検索結果: ${hits.length}件（日時降順）` : "";
  return v_flex()
    .flex_1()
    .min_h(0)
    .child(
      v_flex()
        .flex_none()
        .gap(8)
        .px(14)
        .py(10)
        .border_b(1)
        .border_color(t.border)
        .child(input)
        .child(h_flex().gap(10).items_center().child(roleTabs(app, t)).child(div().text_size(11.5).text_color(t.dim).child(countText))),
    )
    .child(body)
    .when(s.loaded && hits.length > 0, (el) => el.child(actionBar(app, t, hits[s.selected])));
}
