// herdr TUI-style prefix. keys.json opens this popup on ctrl-space; the next key
// runs one command, then it closes. Mirrors the TUI's default prefix keymap.
// space = last pane: focus history is recorded into shared("prefix.focus") by the always-shown
// herdr-glass-status mod, since this popup only lives while open. Another layout needs the same.
// ponytail: no cycle/resize/scrollback modes.
import { View, div } from "gpui-kit";
import { run, closeOverlay, props, theme, shared } from "herdr";

const go = (direction) => ["pane.go", { direction }];
const swap = (direction) => ["pane.swap", { direction }];
// Keyed by the typed character, so shift+n is "N".
const KEYS = {
  "?": ["app.help"], s: ["app.settings"], q: ["app.hide"],
  w: ["mod.open", { name: "picker" }], g: ["mod.open", { name: "picker" }],
  N: ["space.new"], W: ["space.rename"], D: ["space.close"],
  c: ["tab.new"], T: ["tab.rename"], p: ["tab.prev"], n: ["tab.next"], X: ["tab.close"],
  P: ["pane.rename"], x: ["pane.close"], z: ["pane.zoom"],
  h: go("left"), j: go("down"), k: go("up"), l: go("right"),
  H: swap("left"), J: swap("down"), K: swap("up"), L: swap("right"),
  v: ["pane.split", { direction: "right" }], "-": ["pane.split", { direction: "down" }],
  b: ["layout.toggle", { id: "sidebar" }],
  "[": ["mod.open", { name: "copy-mode" }],
};
for (let i = 1; i <= 9; i++) KEYS[String(i)] = ["tab.select", { index: i }];
// The pane focused before the current one, across tabs and spaces.
const last = () => { const p = (shared("prefix.focus") ?? [])[1]; return p && ["pane.focus", p]; };

export default class Prefix extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(50, () => this.handle.focus());
  }

  render() {
    const t = theme();
    return div()
      .id("prefix")
      .track_focus(this.handle)
      .size_full()
      .px(14)
      .py(12)
      .bg(t.popover)
      .text_size(12)
      .text_color(t.dim)
      .on_key_down((e, cx) => {
        cx.stop_propagation();
        const m = e.modifiers;
        const k = e.key === "space" ? " " : e.key_char ?? e.key;
        const action = m.control || m.alt || m.platform ? null : k === " " ? last() : KEYS[k];
        closeOverlay(props().overlay);
        if (action) run(action[0], action[1] ?? {});
      })
      .child("prefix  space  h j k l  v -  x z  c n p 1-9  w  [ copy  ?   (Esc cancels)");
  }
}
