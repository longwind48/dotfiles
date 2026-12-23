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
const WORD = /^[\p{L}\p{N}_]/u;
const FLIP = { f: "F", F: "f", t: "T", T: "t" };

export default class CopyMode extends View {
  init(_props, cx) {
    this.cache = new Map();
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

  // Rows are cached for one key press: word and paragraph motions read the same rows many times.
  rowAt(row) {
    let r = this.cache.get(row);
    if (!r) this.cache.set(row, (r = terminalRows(this.t, row, 1)?.rows[0] ?? { cells: [], wrapped: false }));
    return r;
  }
  cells(row) { return this.rowAt(row).cells; }
  total() { return terminalRows(this.t, 0, 1)?.total ?? 1; }
  lastCol(row) { const c = this.cells(row); let i = c.length - 1; while (i > 0 && blank(c[i])) i--; return Math.max(i, 0); }
  firstCol(row) { const c = this.cells(row); const i = c.findIndex((x) => !blank(x)); return i < 0 ? 0 : i; }

  moveRow(d) {
    this.cur.row = Math.min(Math.max(this.cur.row + d, 0), this.total() - 1);
    this.cur.col = Math.min(this.cur.col, Math.max(this.cells(this.cur.row).length - 1, 0));
  }

  // One cell forward / back across rows. col == row length is a virtual blank for the line
  // break, except on soft-wrapped rows, so a word split by a wrap stays one word.
  step({ row, col }, d) {
    const end = (r) => this.cells(r).length - (this.rowAt(r).wrapped ? 1 : 0);
    col += d;
    if (col < 0) { if (--row < 0) return null; col = end(row); }
    else if (col > end(row)) { if (++row >= this.total()) return null; col = 0; }
    return { row, col };
  }

  // Vim word classes: 0 blank, 1 word chars, 2 punctuation. A WORD (big) is any non-blank run.
  cls(p, big) { const c = this.cells(p.row)[p.col]; return blank(c) ? 0 : big || WORD.test(c.text) ? 1 : 2; }

  // w e b / W E B, crossing rows like vim.
  wordMove(k) {
    const big = k === k.toUpperCase(), d = k === "b" || k === "B" ? -1 : 1, toStart = k === "w" || k === "W";
    let p = this.cur, q, c;
    if (toStart && (c = this.cls(p, big))) while ((q = this.step(p, 1)) && this.cls(q, big) === c) p = q; // leave this word
    while ((q = this.step(p, d))) { p = q; if (this.cls(p, big)) break; } // to the next non-blank
    if (!toStart && (c = this.cls(p, big))) while ((q = this.step(p, d)) && this.cls(q, big) === c) p = q; // to its far edge
    this.cur = { row: p.row, col: Math.min(p.col, Math.max(this.cells(p.row).length - 1, 0)) };
  }

  // { }: the blank row before / after the current paragraph.
  para(d) {
    const last = this.total() - 1, empty = (r) => this.cells(r).every(blank), ok = (r) => r >= 0 && r <= last;
    let r = this.cur.row;
    if (empty(r)) while (ok(r + d) && empty(r + d)) r += d; // on a blank row: past the blank run first
    while (ok(r + d) && !empty(r + d)) r += d;
    if (ok(r + d)) r += d;
    this.cur = { row: r, col: 0 };
  }

  // iw / aw (iW / aW) in visual mode: select the word under the cursor; aw adds the blanks
  // up to the next word on the row.
  obj(around, big) {
    const c = this.cls(this.cur, big);
    const same = (q, k) => q && q.row === this.cur.row && q.col < this.cells(q.row).length && this.cls(q, big) === k;
    let a = this.cur, b = this.cur, q;
    while (same((q = this.step(a, -1)), c)) a = q;
    while (same((q = this.step(b, 1)), c)) b = q;
    if (around) while (same((q = this.step(b, 1)), 0) && q.col <= this.lastCol(q.row)) b = q;
    this.anchor = { ...a };
    this.cur = { ...b };
    this.mode = "cell";
  }

  // i" / a" (and ' `): the quoted string around the cursor, else the next one on the row.
  // Quotes pair up from the row start and \" doesn't count, like vim.
  quote(around, q) {
    const row = this.cur.row, c = this.cells(row), at = [];
    c.forEach((x, i) => { if (x.text === q && c[i - 1]?.text !== "\\") at.push(i); });
    for (let i = 0; i + 1 < at.length; i += 2) {
      const [s, e] = [at[i], at[i + 1]];
      if (e < this.cur.col) continue;
      if (!around && e - s < 2) return; // "" has nothing inside
      this.anchor = { row, col: around ? s : s + 1 };
      this.cur = { row, col: around ? e : e - 1 };
      this.mode = "cell";
      return;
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
    this.cache = new Map();
    const m = e.modifiers;
    const k = e.key_char ?? e.key;
    if (this.pending) {
      if (e.key === "escape") { this.pending = null; return; }
      if (!e.key_char) return;
      const op = this.pending;
      this.pending = null;
      if (op === "g") { if (k === "g") this.cur = { row: 0, col: 0 }; return this.paint(); }
      if (op === "i" || op === "a") {
        if (k === "w" || k === "W") this.obj(op === "a", k === "W");
        else if (k === '"' || k === "'" || k === "`") this.quote(op === "a", k);
        return this.paint();
      }
      this.last = [op, k];
      for (let i = 0; i < this.n; i++) this.find(op, k, i > 0);
      return this.paint();
    }
    if (e.key === "escape" || k === "q" || (m.control && e.key === "c")) return this.quit(false);
    if (m.control && e.key === "u") { this.moveRow(-HALF_PAGE); return this.paint(); }
    if (m.control && e.key === "d") { this.moveRow(HALF_PAGE); return this.paint(); }
    if (m.control || m.alt || m.platform) return;
    if (/^[1-9]$/.test(k) || (k === "0" && this.count)) { this.count = (this.count ?? "") + k; return; }
    if (!e.key_char && !/^(left|right|up|down|enter)$/.test(e.key)) return; // a bare modifier keeps the count
    const n = Math.min(Number(this.count ?? 1), 999);
    this.count = null;
    switch (e.key === "enter" ? "y" : k) {
      case "h": case "left": this.cur.col = Math.max(this.cur.col - n, 0); break;
      case "l": case "right": this.cur.col = Math.min(this.cur.col + n, Math.max(this.cells(this.cur.row).length - 1, 0)); break;
      case "j": case "down": this.moveRow(n); break;
      case "k": case "up": this.moveRow(-n); break;
      case "w": case "b": case "e": case "W": case "B": case "E": for (let i = 0; i < n; i++) this.wordMove(k); break;
      case "{": case "}": for (let i = 0; i < n; i++) this.para(k === "}" ? 1 : -1); break;
      case "0": this.cur.col = 0; break;
      case "^": this.cur.col = this.firstCol(this.cur.row); break;
      case "$": this.cur.col = this.lastCol(this.cur.row); break;
      case "g": this.pending = k; return;
      case "G": this.cur = { row: this.total() - 1, col: 0 }; break;
      case "i": case "a": if (this.mode) this.pending = k; return;
      case "f": case "F": case "t": case "T": this.pending = k; this.n = n; return;
      case ";": case ",": if (this.last) for (let i = 0; i < n; i++) this.find(k === ";" ? this.last[0] : FLIP[this.last[0]], this.last[1], true); break;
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
    const label = (this.mode === "line" ? "VISUAL LINE" : this.mode ? "VISUAL" : "COPY") + (this.count ? ` ${this.count}` : "") + (this.pending ? ` ${this.pending}_` : "");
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
      .child(`${label}   hjkl w b e W B E 0 ^ $ f t ; , gg G { } ^u ^d 5j   v V iw aw i" a"   y yank   o nvim   q quit`);
  }
}
