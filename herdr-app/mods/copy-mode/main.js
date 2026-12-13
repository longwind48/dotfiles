// Vim-style copy mode, replacing the herdr TUI's copy_mode. Opened from prefix `[`.
// The popup holds the keyboard; keys move a cursor drawn as a one-cell selection
// on the terminal underneath. v / V start a char / line selection, y copies it,
// o opens the selection (or the word under the cursor) in nvim (open.js, shared with link.js).
// shortcut: cell index is used as column, so motions drift on rows with wide (CJK/emoji) chars.
import { View, div } from "gpui-kit";
import { run, closeOverlay, props, theme, focused, terminalRows, checking, notify } from "herdr";
import { openInNvim } from "./open.js";

const HALF_PAGE = 15; // shortcut: fixed half page, terminal height isn't exposed to mods
const blank = (c) => !c || c.text === "" || c.text === " ";
const FLIP = { f: "F", F: "f", t: "T", T: "t" };

export default class CopyMode extends View {
  init(_props, cx) {
    this.t = focused()?.terminal;
    this.cwd = focused()?.cwd;
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(50, () => this.handle.focus());
    if (checking()) return;
    if (!this.t) return closeOverlay(props().overlay);
    this.mode = null; // null = moving cursor, "cell" = v, "line" = V
    this.anchor = null;
    const total = terminalRows(this.t, 0, 1)?.total ?? 1;
    this.cur = { row: total - 1, col: 0 };
    run("terminal.select", { terminal: this.t, at: "cursor" });
    // Selection state lands asynchronously; adopt the program's cursor once it does.
    cx.timer.after(30, () => {
      const end = focused()?.selection?.end;
      if (end) this.cur = { ...end };
      this.paint();
    });
  }

  cells(row) { return terminalRows(this.t, row, 1)?.rows[0]?.cells ?? []; }
  total() { return terminalRows(this.t, 0, 1)?.total ?? 1; }
  lastCol(row) { const c = this.cells(row); let i = c.length - 1; while (i > 0 && blank(c[i])) i--; return Math.max(i, 0); }
  firstCol(row) { const c = this.cells(row); const i = c.findIndex((x) => !blank(x)); return i < 0 ? 0 : i; }

  moveRow(d) {
    this.cur.row = Math.min(Math.max(this.cur.row + d, 0), this.total() - 1);
    this.cur.col = Math.min(this.cur.col, Math.max(this.cells(this.cur.row).length - 1, 0));
  }

  // Next / previous word start on the current row.
  word(dir) {
    const c = this.cells(this.cur.row);
    let i = this.cur.col;
    if (dir > 0) {
      while (i < c.length && !blank(c[i])) i++;
      while (i < c.length && blank(c[i])) i++;
      this.cur.col = i < c.length ? i : this.lastCol(this.cur.row);
    } else {
      i--;
      while (i > 0 && blank(c[i])) i--;
      while (i > 0 && !blank(c[i - 1])) i--;
      this.cur.col = Math.max(i, 0);
    }
  }

  // Selected text, or the non-blank run under the cursor with no selection.
  text() {
    if (!this.mode) {
      const c = this.cells(this.cur.row);
      let a = this.cur.col, b = this.cur.col;
      while (a > 0 && !blank(c[a - 1])) a--;
      while (b < c.length - 1 && !blank(c[b + 1])) b++;
      return c.slice(a, b + 1).map((x) => x.text).join("");
    }
    const [s, e] = [this.anchor, this.cur].sort((x, y) => x.row - y.row || x.col - y.col);
    const rows = terminalRows(this.t, s.row, Math.min(e.row - s.row + 1, 128))?.rows ?? [];
    return rows.map((r, i) => {
      const from = this.mode === "line" || i > 0 ? 0 : s.col;
      const to = this.mode === "line" || i < rows.length - 1 ? r.cells.length : e.col + 1;
      return r.cells.slice(from, to).map((x) => x.text || " ").join("") + (r.wrapped ? "" : "\n");
    }).join("");
  }

  async open() {
    // Open before closing: closing the popup ends this copy, and the split goes right of the pane under it.
    const raw = this.text();
    const ok = raw.trim() && (await openInNvim({ raw, cwd: this.cwd }));
    if (!ok) notify({ title: "No such file or folder", body: raw.trim().slice(0, 120), level: "warning" });
    this.quit(false);
  }

  // f F t T: jump onto (f) or just before (t) the next / previous ch on the row.
  // again = a ; or , repeat, so t doesn't stick right before the match it found last time.
  find(op, ch, again) {
    const step = op === "f" || op === "t" ? 1 : -1, till = op === "t" || op === "T";
    const c = this.cells(this.cur.row);
    for (let i = this.cur.col + step * (till && again ? 2 : 1); i >= 0 && i < c.length; i += step)
      if (c[i].text === ch) { this.cur.col = till ? i - step : i; return; }
  }

  paint() {
    run("terminal.select", { terminal: this.t, at: this.anchor ?? this.cur, to: this.cur, mode: this.mode === "line" ? "line" : "cell" });
  }

  quit(copy) {
    if (copy) run("terminal.copy");
    run("terminal.clear_selection", { terminal: this.t });
    run("terminal.scroll", { terminal: this.t, to: "bottom" });
    closeOverlay(props().overlay);
  }

  toggle(mode) {
    if (this.mode === mode) { this.mode = null; this.anchor = null; return; }
    this.anchor ??= { ...this.cur };
    this.mode = mode;
  }

  key(e) {
    const m = e.modifiers;
    const k = e.key_char ?? e.key;
    if (this.pending) {
      if (e.key === "escape") { this.pending = null; return; }
      if (!e.key_char) return;
      this.last = [this.pending, e.key_char];
      this.pending = null;
      this.find(...this.last, false);
      return this.paint();
    }
    if (e.key === "escape" || k === "q" || (m.control && e.key === "c")) return this.quit(false);
    if (m.control && e.key === "u") { this.moveRow(-HALF_PAGE); return this.paint(); }
    if (m.control && e.key === "d") { this.moveRow(HALF_PAGE); return this.paint(); }
    if (m.control || m.alt || m.platform) return;
    switch (e.key === "enter" ? "y" : k) {
      case "h": case "left": this.cur.col = Math.max(this.cur.col - 1, 0); break;
      case "l": case "right": this.cur.col = Math.min(this.cur.col + 1, Math.max(this.cells(this.cur.row).length - 1, 0)); break;
      case "j": case "down": this.moveRow(1); break;
      case "k": case "up": this.moveRow(-1); break;
      case "w": this.word(1); break;
      case "b": this.word(-1); break;
      case "0": this.cur.col = 0; break;
      case "^": this.cur.col = this.firstCol(this.cur.row); break;
      case "$": this.cur.col = this.lastCol(this.cur.row); break;
      case "g": this.cur = { row: 0, col: 0 }; break;
      case "G": this.cur = { row: this.total() - 1, col: 0 }; break;
      case "f": case "F": case "t": case "T": this.pending = k; return;
      case ";": case ",": if (this.last) this.find(k === ";" ? this.last[0] : FLIP[this.last[0]], this.last[1], true); break;
      case "v": this.toggle("cell"); break;
      case "V": this.toggle("line"); break;
      case "o": return this.open();
      case "y":
        // y with nothing selected yanks the cursor's line, like vim's yy.
        if (!this.mode) { this.anchor = { ...this.cur }; this.mode = "line"; this.paint(); }
        return this.quit(true);
      default: return;
    }
    this.paint();
  }

  render() {
    const t = theme();
    const label = (this.mode === "line" ? "VISUAL LINE" : this.mode ? "VISUAL" : "COPY") + (this.pending ? ` ${this.pending}_` : "");
    return div()
      .id("copy-mode")
      .track_focus(this.handle)
      .size_full()
      .px(14)
      .py(12)
      .bg(t.popover)
      .text_size(12)
      .text_color(t.dim)
      .on_key_down((e, cx) => {
        cx.stop_propagation();
        this.key(e);
        cx.notify();
      })
      .child(`${label}   hjkl w b 0 ^ $ f F t T ; , g G ^u ^d   v V   y/Enter yank   o open in nvim   q/Esc quit`);
  }
}
