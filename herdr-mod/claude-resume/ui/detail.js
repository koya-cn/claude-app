// 会話詳細（spec 4.4・4.5・4.6）: 上に操作と要約、下に Turn ごとの会話。
// 会話は長くなるので、高さの違う要素を見えている分だけ描く list を使う。list の要素の中ではハンドラを
// 登録できない（gpui-kit.d.ts）ため、思考・長いツールの開閉はリストの on_item_click で受ける。
import { div, list } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { isValidSessionId, resumeCommand } from "../lib/launch.js";
import { isSummaryFresh } from "../lib/summary.js";
import { machineName } from "../lib/viewtext.js";
import { button, errorLine, keyOf, panel, placeholder, shortTime, spinner } from "./common.js";

// ツールの入力・結果は、これより長ければ畳んで先頭だけ出す
const COLLAPSE_CHARS = 800;
// 開いたときも、これより長い分は描かない（1 要素で数 MB の結果があり、描画が重くなるため）
const EXPANDED_MAX_CHARS = 200_000;

const head = (s, n) => (s.length > n ? s.slice(0, n) : s);

function bodyText(t, text, color = t.foreground) {
  return div().text_size(12.5).text_color(color).child(text);
}

// 畳める要素の本文。畳んでいるときは先頭だけと、残りの文字数を出す
function foldable(t, text, expanded, color) {
  if (text.length <= COLLAPSE_CHARS) return [bodyText(t, text, color)];
  if (!expanded) {
    return [bodyText(t, head(text, COLLAPSE_CHARS), color), div().text_size(11).text_color(t.accent).child(`…（クリックで全文を表示: ${text.length} 文字）`)];
  }
  const out = [bodyText(t, head(text, EXPANDED_MAX_CHARS), color)];
  if (text.length > EXPANDED_MAX_CHARS) out.push(div().text_size(11).text_color(t.dim).child(`…（長いため先頭 ${EXPANDED_MAX_CHARS} 文字のみ表示）`));
  out.push(div().text_size(11).text_color(t.accent).child("（クリックで畳む）"));
  return out;
}

function box(t, label, labelColor, children, { tint = null } = {}) {
  return v_flex()
    .gap(4)
    .px(12)
    .py(8)
    .rounded(8)
    .border_1()
    .border_color(t.border)
    .bg(tint ?? t.surface)
    .child(div().text_size(11).font_semibold().text_color(labelColor).child(label))
    .children(children);
}

function itemElement(t, it, expanded) {
  const wrap = (el) => div().px(16).py(4).child(el);
  switch (it.kind) {
    case "turn":
      return div().px(16).pt(14).pb(4).text_size(11).text_color(t.dim).child(`── Turn ${it.n} ──`);
    case "user":
      return wrap(box(t, "you", t.accent, [bodyText(t, it.text)], { tint: t.raised }));
    case "assistant":
      return wrap(box(t, "claude", t.done, [bodyText(t, it.text)]));
    case "thinking":
      return wrap(
        box(t, expanded ? "💭 思考プロセス ▾" : "💭 思考プロセス ▸（クリックで開く）", t.muted, expanded ? [bodyText(t, it.text, t.dim)] : []),
      );
    case "tool_use":
      return wrap(box(t, `⚙ ${it.name}`, t.working, foldable(t, it.text, expanded, t.muted)));
    case "tool_result":
      return wrap(
        box(t, it.is_error ? "✕ 実行結果（エラー）" : "↳ 実行結果", it.is_error ? t.blocked : t.muted, foldable(t, it.text, expanded, t.dim)),
      );
    default:
      return div();
  }
}

function summaryPanel(app, t, d) {
  const entry = app.summaries[keyOf(d.session)];
  const fresh = isSummaryFresh(entry, d.messages.length);
  const text = d.unsavedSummary ?? (fresh ? entry.summary : null);
  const p = panel(t, "⚡ AI 要約");
  if (d.summaryBusy) return p.child(h_flex().gap(8).items_center().text_size(12).text_color(t.dim).child(spinner(t)).child("要約を生成中…"));
  if (text) {
    const note = d.unsavedSummary ? "一部の行を読み込めなかったため、この要約は保存しません" : `${shortTime(entry?.generated_at)} 生成`;
    return p
      .child(div().id("cr-summary-text").max_h(180).overflow_y_scroll().text_size(12.5).text_color(t.foreground).child(text))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().flex_1().text_size(11).text_color(t.dim).child(note))
          .child(button(t, "cr-summary-redo", "再生成", (_e, cx) => app.summarizeDetail(cx))),
      );
  }
  return p
    .when(Boolean(d.summaryError), (el) => el.child(errorLine(t, d.summaryError)))
    .child(
      h_flex().child(
        button(t, "cr-summary-make", d.summaryError ? "再試行" : "AI 要約を生成", (_e, cx) => app.summarizeDetail(cx), {
          kind: "primary",
          disabled: !d.messages.length,
        }),
      ),
    );
}

function header(app, t, d) {
  const s = d.session;
  const valid = isValidSessionId(s.session_id);
  let cmd = "";
  try {
    cmd = resumeCommand(s.project, s.session_id);
  } catch {
    cmd = "（session_id が不正なため、開く・コピーはできません）";
  }
  const doneTs = app.detailDoneTs();
  const meta = [
    s.project || "—",
    s.machine !== undefined && app.list.showMachine ? machineName(s.machine) : null,
    d.loaded ? `${d.messages.length} msgs` : s.msg_count !== undefined ? `${s.msg_count} msgs` : null,
    shortTime(s.last_ts),
  ].filter(Boolean);
  return v_flex()
    .flex_none()
    .gap(8)
    .px(14)
    .py(10)
    .border_b(1)
    .border_color(t.border)
    .bg(t.chrome)
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .child(button(t, "cr-back", "← 戻る", (_e, cx) => app.closeDetail(cx)))
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(13.5).child(s.session_name || "(名前なし)"))
        .child(
          button(t, "cr-detail-done", d.doneBusy ? "完了にしています…" : "✓ 完了にする", (_e, cx) => app.markDetailDone(cx), {
            disabled: doneTs === null || d.doneBusy,
            busy: d.doneBusy,
          }),
        )
        .child(button(t, "cr-detail-open", "Herdr.appで開く", (_e, cx) => app.openInHerdr(s, cx), { kind: "primary", disabled: !valid }))
        .child(button(t, "cr-detail-copy", "コピー", (_e, cx) => app.copyCommand(s, cx), { disabled: !valid })),
    )
    .child(div().text_size(11.5).text_color(t.muted).truncate().child(meta.join(" · ")))
    .child(div().text_size(11.5).text_color(t.dim).truncate().child(cmd))
    .when(d.from === "search" && doneTs === null && valid, (el) =>
      el.child(div().text_size(11).text_color(t.dim).child("一覧に無いセッションは、ここから完了にできません")),
    )
    .when(Boolean(d.doneError), (el) => el.child(errorLine(t, d.doneError)))
    .when(d.loaded, (el) => el.child(summaryPanel(app, t, d)));
}

export function renderDetail(app, t) {
  const d = app.detail;
  let body;
  if (d.loading && !d.loaded) body = placeholder(t, "読み込み中…", { busy: true });
  else if (!d.items.length) body = placeholder(t, d.error ? "読み込めませんでした" : "メッセージがありません");
  else {
    const items = d.items;
    body = div()
      .flex_1()
      .min_h(0)
      .relative()
      .child(
        list(
          "cr-detail",
          items.length,
          (i) => String(i),
          (i) => itemElement(t, items[i], d.expanded.has(i)),
        )
          .on_item_click((key, cx) => app.toggleDetailItem(key, cx))
          .size_full(),
      )
      .child(Scrollbar.vertical("cr-detail").absolute().inset_0());
  }
  return v_flex().flex_1().min_h(0).child(header(app, t, d)).child(body);
}
