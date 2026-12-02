// 左サイドバーに置く「過去の会話」の 1 行。押すと専用の Space「過去の会話」で claude-resume を開く
// （docs/work/herdr-app-resume-launcher/spec.md）。サイドバーへの追加はレイアウトで行う（herdr-mod/README.md）
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, machines, notify, panes, run, spaces, theme } from "herdr";
import { openResumeHome } from "./lib/launcher.js";

// 作った Space が spaces() に現れるのを待つ間隔
const WAIT_MS = 100;

export default class ClaudeResumeButton extends View {
  init(_props, _cx) {
    // herdr-app check の間は副作用を起こさない（spec L-5）。この mod は init で何もしないが、足すときの目印に残す
    if (checking()) return;
  }

  // spec L-2・L-4
  open(cx) {
    cx.spawn(async (cx) => {
      try {
        await openResumeHome({
          run,
          getSpaces: async () => spaces(),
          getPanes: async () => panes(),
          getMachines: async () => machines(),
          wait: () => new Promise((resolve) => cx.timer.after(WAIT_MS, resolve)),
        });
      } catch (e) {
        notify({ title: "claude-resume を開けませんでした", body: String(e?.message ?? e), level: "error" });
      }
    });
  }

  // spec L-3: サイドバーの幅いっぱいの 1 行。色は theme() のものだけ
  render(_cx) {
    const t = theme();
    return div().size_full().px(8).py(2).child(
      h_flex().id("claude-resume-button").w_full().h(30).px(8).gap(8).rounded(6).items_center()
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.open(cx))
        .child(svg("mods/workspace-chrome/clock.svg").size(14).flex_none())
        .child(div().text_size(13).truncate().child("過去の会話")),
    );
  }
}
