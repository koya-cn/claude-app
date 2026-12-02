// 画面の共通部品（行・ボタン・読み込み中・上部の帯）。色は theme() のものだけを使う（spec N-5）。
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { sessionKey } from "../lib/machines.js";
import { noticeLines } from "../lib/viewtext.js";

// 同梱の workspace-chrome mod のスピナー。読み込み中はネイティブのアニメーションで回す
const SPINNER = "mods/workspace-chrome/spinner.svg";

export function spinner(t, size = 12) {
  return svg(SPINNER).size(size).flex_none().text_color(t.working).spin(900);
}

// kind: "plain"（枠だけ）/ "primary"（塗り）。disabled のときは押せず、色を落とす
export function button(t, id, label, onClick, { disabled = false, kind = "plain", busy = false } = {}) {
  const primary = kind === "primary" && !disabled;
  return h_flex()
    .id(id)
    .flex_none()
    .h(26)
    .px(10)
    .gap(6)
    .items_center()
    .rounded(6)
    .text_size(12)
    .border_1()
    .border_color(primary ? t.solid : t.border)
    .bg(primary ? t.solid : t.raised)
    .text_color(disabled ? t.dim : primary ? t.solid_foreground : t.foreground)
    .when(!disabled, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(primary ? t.solid : t.hover))
        .on_click((e, cx) => onClick(e, cx)),
    )
    .when(busy, (el) => el.child(spinner(t, 11)))
    .child(label);
}

// 読み込み中・空のときに一覧の代わりに出す 1 行
export function placeholder(t, text, { busy = false } = {}) {
  return h_flex()
    .flex_1()
    .min_h(0)
    .justify_center()
    .items_center()
    .gap(8)
    .text_size(13)
    .text_color(t.dim)
    .when(busy, (el) => el.child(spinner(t)))
    .child(text);
}

// マシンごとのエラーや読み飛ばしの文言を、表示の上部に 1 行ずつ出す（spec R10-6）
// 上部の帯（spec R10-6）。対象外のマシンは灰色のお知らせ、ほかは赤い警告。同じ文言は 1 回だけ
export function noticeBand(t, lines) {
  const shown = noticeLines(lines);
  if (!shown.length) return null;
  return v_flex()
    .flex_none()
    .px(14)
    .py(6)
    .gap(2)
    .border_b(1)
    .border_color(t.border)
    .bg(t.surface)
    .children(
      shown.map(({ text, kind }) =>
        div()
          .text_size(11.5)
          .text_color(kind === "info" ? t.muted : t.blocked)
          .truncate()
          .child(kind === "info" ? text : `⚠ ${text}`),
      ),
    );
}

// 左の絞り込みの 1 項目
export function sideItem(t, id, label, count, active, onClick) {
  return h_flex()
    .id(id)
    .flex_none()
    .h(26)
    .px(10)
    .gap(8)
    .items_center()
    .rounded(6)
    .text_size(12)
    .cursor_pointer()
    .text_color(active ? t.foreground : t.muted)
    .when(active, (el) => el.bg(t.selected).font_semibold())
    .hover((s) => s.bg(t.hover))
    .on_click((e, cx) => onClick(e, cx))
    .child(div().flex_1().min_w(0).truncate().child(label))
    .child(div().flex_none().text_size(11).text_color(t.dim).child(String(count)));
}

export function sideGroup(t, label) {
  return div().flex_none().px(10).pt(10).pb(4).text_size(10.5).font_semibold().text_color(t.dim).child(label);
}

// 候補・セッション・検索結果に共通のキー（マシンと session_id の組。spec E-4）
export const keyOf = (s) => sessionKey(s.machine ?? null, s.session_id);

const NO_PROJECT = "(Global/No Directory)";

// 検索結果のプロジェクト（フルパス）を、一覧と同じ名前（basename）で出す
export function projectLabel(project) {
  if (!project || project === NO_PROJECT) return project || "";
  const parts = project.split("/").filter((x) => x && x !== ".");
  return parts.length ? parts[parts.length - 1] : project;
}

// 「MM/DD HH:MM」。ミリ秒か ISO 文字列を受け取る。読めなければ空
export function shortTime(value) {
  if (value === null || value === undefined || value === "") return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 改行を含む名前・プレビューは行の高さを超えて折り返すので、1 行で出すところでは空白にする
export const oneLine = (text) => String(text ?? "").replace(/[\r\n]+/g, " ");

// 枠で囲んだ欄（要約・トリアージ・確認欄など）
export function panel(t, title, { accent = false } = {}) {
  return v_flex()
    .flex_none()
    .gap(6)
    .p(10)
    .rounded(8)
    .border_1()
    .border_color(accent ? t.accent : t.border)
    .bg(t.surface)
    .when(Boolean(title), (el) => el.child(div().text_size(11.5).font_semibold().text_color(t.muted).child(title)));
}

// 小さな札（役割・強度・signals など）
export function chip(t, text, color = t.muted) {
  return div().flex_none().px(6).py(1).rounded(4).border_1().border_color(t.border).text_size(10.5).text_color(color).child(text);
}

// 失敗の 1 行
export function errorLine(t, text) {
  return div().text_size(11.5).text_color(t.blocked).child(`⚠ ${text}`);
}
