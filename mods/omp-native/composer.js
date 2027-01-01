// The composer as a native GPUI text area. omp owns the draft (completions, history, the
// submit), so every change here goes to omp as an `edit` event, and omp's own changes to the
// draft (a recalled message, an accepted completion, the clear after sending) are written
// back. Typing, the caret, selection, the mouse, the clipboard and IME are the text area's.

import { TextareaState } from "gpui-base";
import { diffEdit, reconcile } from "./draft.js";

export class Composer {
  /** `emit(ev)` sends a TSP event to omp. Needs a live host call (init or a handler). */
  constructor(emit, { maxRows = 12, onFocusChange = null } = {}) {
    this.emit = emit;
    this.state = TextareaState.new({ rows: 1 });
    this.state.set_auto_grow(1, maxRows);
    this.state.set_soft_wrap(true);
    /** omp's editor node id, and the draft omp has (or will have, once `pending` lands). */
    this.id = null;
    this.known = "";
    this.pending = [];
    this.cursor = 0;
    this.focused = false;
    this.state.on("change", () => this.changed());
    this.state.on("focus", (_e, cx) => { this.focused = true; onFocusChange?.(true, cx); });
    this.state.on("blur", (_e, cx) => { this.focused = false; onFocusChange?.(false, cx); });
  }

  /** The text area changed (typing, a paste, an undo): tell omp. */
  changed() {
    const value = this.state.value();
    if (!this.id || value === this.known) return;
    const e = diffEdit(this.known, value);
    const cursor = this.state.selected_range().end;
    this.emit({ ev: "edit", id: this.id, ...e, cursor, len: this.known.length });
    this.pending.push(value);
    if (this.pending.length > 64) this.pending.shift();
    this.known = value;
    this.cursor = cursor;
  }

  /** The caret moved without the text changing (arrows, a click): omp's completions read it. */
  caretMoved() {
    if (!this.id) return;
    const r = this.state.selected_range();
    if (r.start !== r.end || r.end === this.cursor) return;
    this.cursor = r.end;
    this.emit({ ev: "edit", id: this.id, from: r.end, to: r.end, text: "", cursor: r.end, len: this.known.length });
  }

  /** omp's editor node after a frame: take what omp changed on its own. */
  sync(node) {
    this.id = node.id;
    const text = String(node.p.text ?? "");
    // After a send the draft was cleared here at once; omp's frames may still show it.
    if (this.sent != null) {
      if (text === this.sent && Date.now() - this.sentAt < 1500) return;
      this.sent = null;
    }
    const r = reconcile(text, this.pending, this.state.value());
    this.pending.splice(0, r.ack);
    if (!r.write) return;
    const cursor = Math.max(0, Math.min(text.length, node.p.cursor ?? text.length));
    this.known = text;
    this.cursor = cursor;
    this.state.set_value(text);
    this.state.set_selected_range({ start: cursor, end: cursor });
  }

  /** Enter sent the draft: clear it now, as omp will, so typing on starts a new one. If omp
   *  keeps the draft (nothing to send), its next frame writes it back. */
  clearForSend() {
    const text = this.state.value();
    if (!text) return;
    this.sent = text;
    this.sentAt = Date.now();
    this.known = "";
    this.pending = [];
    this.cursor = 0;
    this.state.set_value("");
  }

  /** Prepends/appends text (e.g. a quoted selection) into the composer and focuses it. */
  insertQuote(quote) {
    if (!quote) return;
    const cur = this.state.value();
    const sep = cur && !cur.endsWith("\n") ? "\n\n" : "";
    const next = `${cur}${sep}${quote}`;
    this.state.set_value(next);
    this.state.set_selected_range({ start: next.length, end: next.length });
    this.changed();
    this.state.focus();
  }

  value() {
    return this.state.value();
  }

  focus() {
    this.state.focus();
  }

  release() {
    this.state.release();
  }
}
