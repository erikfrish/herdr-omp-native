// Draws TSP nodes as GPUI elements, after the look Tern gives omp: a centered
// transcript of plain prose, the user's turns as tinted bubbles, tool calls as
// a head line over a framed body, a composer card docked at the bottom, and
// overlays (pickers, completions, dialogs) floating over both.
//
// Everything here is the view's own reading of the public element reference
// (docs.stencil.so/tern/elements); no Tern code. One Renderer per frame:
// `new Renderer(env).node(n)`.

import { div, image } from "gpui-kit";
import { v_flex, h_flex, TextView, HoverCard } from "gpui-base";
import { ansiOf, parseAnsi } from "./ansi.js";
import { chartDomain, chartSeries, chartSvg, fmtChartNum, heatLevel } from "./chart.js";
import { plain } from "./doc.js";
import { RECENT_STEPS, mergeReplyThoughts, nodeText } from "./work.js";
import { isShellLang, linkifyMarkdown, shellProgram } from "./mdlinks.js";
import { splitFences } from "./fences.js";
import { highlightLine } from "./highlight.js";
import { withPalette, mix, contrast } from "./palette.js";
import { swipeWay } from "./swipe.js";
import { SPIN, EFFORT, iconGlyph, toolGlyph, keycap } from "./glyphs.js";

export { withPalette };

const COLUMN_W = 800;
const PUA = /[\u{e000}-\u{f8ff}\u{f0000}-\u{10ffff}]/u;
const PUA_SPLIT = /([\u{e000}-\u{f8ff}\u{f0000}-\u{10ffff}]+)/u;
const GAP = { none: 0, xs: 2, sm: 6, md: 10, lg: 16 };
/** Drags on swipe-deck cards in progress: card id → { x, y, dx, dy } (renderers are rebuilt
 *  every frame, the drag outlives them). */
const SWIPES = new Map();
/** Each editor's caret line and line count when last drawn (the caret is scrolled to on a change). */
const EDITOR_SCROLL = new Map();
/** A word longer than this is drawn in pieces, so a long URL or path wraps in the composer. */
const WORD_MAX = 24;
function wordChunks(w) {
  if (w.length <= WORD_MAX) return [w];
  const out = [];
  for (let i = 0; i < w.length; ) {
    let j = Math.min(w.length, i + WORD_MAX);
    if (j < w.length && /[\udc00-\udfff]/.test(w[j])) j--;
    out.push(w.slice(i, j));
    i = j;
  }
  return out;
}
/** A code or output line longer than this (characters) wraps instead of running out of its
 *  block: about the column's width in the mono face. */
const WRAP_AT = 96;
/** A run of text cut where a long line may wrap: at spaces, and every WORD_MAX characters
 *  of a long word (JSON, a URL, a path). */
function wrapPieces(text) {
  return String(text).split(/( +)/).filter(Boolean).flatMap((w) => (w[0] === " " ? [w] : wordChunks(w)));
}

export class Renderer {
  /**
   * env: { t (theme), mono (font), nerd (icon font or null), sf, doc, emit(ev),
   *        copy(text, cx), open(url, cx), folds (Map), toggle(id, collapsed), blob(id),
   *        focused (the view has the keyboard), now, logo, notify(),
   *        menu, openMenu(node, items) }
   */
  constructor(env) {
    this.e = env;
    this.t = withPalette(env.t, env.omp);
  }

  // ─── colours and text ────────────────────────────────────────────────────

  tone(tone, fallback) {
    const t = this.t;
    switch (tone) {
      case "accent": case "user": return t.accent;
      case "info": return t.info;
      case "success": return t.success;
      case "warning": return t.warning;
      case "error": return t.error;
      case "pending": return t.working ?? t.accent;
      case "muted": return t.muted;
      default: return fallback ?? t.foreground;
    }
  }

  /** A span's semantic tokens → style. */
  spanStyle(s) {
    const t = this.t;
    const st = {};
    for (const tok of String(s ?? "").split(/\s+/)) {
      if (!tok) continue;
      switch (tok) {
        case "muted": st.color = t.muted; break;
        case "dim": st.color = t.dim; break;
        case "strong": st.bold = true; break;
        case "em": st.italic = true; break;
        case "accent": case "link": st.color = t.accent; if (tok === "link") st.underline = true; break;
        case "success": case "ins": st.color = this.tone("success"); break;
        case "warning": st.color = this.tone("warning"); break;
        case "error": case "del": st.color = this.tone("error"); if (tok === "del") st.strike = true; break;
        case "info": st.color = this.tone("info"); break;
        case "code": st.mono = true; st.code = true; st.color = t.codeInline; break;
        case "mono": case "path": case "key": case "num": st.mono = true; break;
        case "mark": st.bg = t.selection ?? t.selected; break;
        case "typo": st.underline = true; break;
        case "icon": st.icon = true; break;
        case "hide": st.hide = true; break;
        default: {
          // omp theme tokens (statusLineGitDirty, thinkingText, toolTitle, …): their colour.
          if (t.omp?.[tok]) {
            st.color = t.omp[tok];
            if (tok === "thinkingText") st.italic = true;
            break;
          }
          const k = tok.toLowerCase();
          if (/dirty|warn|pending|modified/.test(k)) st.color = this.tone("warning");
          else if (/untracked|info|cyan/.test(k)) st.color = this.tone("info");
          else if (/error|fail|deleted|removed/.test(k)) st.color = this.tone("error");
          else if (/success|clean|added|ok/.test(k)) st.color = this.tone("success");
          else if (/model|accent|title|tool/.test(k)) st.color = t.accent;
          else if (/thinking/.test(k)) { st.color = t.muted; st.italic = true; }
          else if (/cost|muted|dim|path|cwd|time/.test(k)) st.color = t.muted;
        }
      }
    }
    return st;
  }

  styled(el, st, size) {
    if (st.color) el = el.text_color(st.color);
    if (st.bold) el = el.font_semibold();
    if (st.italic) el = el.italic();
    if (st.underline) el = el.underline();
    if (st.strike) el = el.line_through();
    if (st.bg) el = el.bg(st.bg);
    if (st.mono) el = el.font_family(this.e.mono).text_size((size ?? 14) - 1);
    if (st.code) el = el.bg(this.t.raised ?? this.t.hover).rounded(3).px(3);
    if (st.icon && this.e.nerd) el = el.font_family(this.e.nerd);
    return el;
  }

  /** A TspText (string or spans) as one wrapping run of styled words. */
  text(spans, opts = {}) {
    // Private-use glyphs (Nerd Font icons in titles and tips) draw in the icon face,
    // as their own runs, so they neither show as boxes nor overlap the text after them.
    const list = (typeof spans === "string" ? [{ t: spans }] : Array.isArray(spans) ? spans : []).flatMap((sp) => {
      if (!sp?.t || !PUA.test(sp.t)) return [sp];
      return sp.t.split(PUA_SPLIT).filter(Boolean).map((t) => (PUA.test(t) ? { ...sp, t: `${t}\u00a0`, s: `${sp.s ?? ""} icon` } : { ...sp, t }));
    });
    const size = opts.size ?? 14;
    const shown = list.filter((s) => s && s.t && !String(s.s ?? "").split(/\s+/).includes("hide"));
    const one = (s) => {
      const st = this.spanStyle(s.s);
      if (s.href) { st.underline = true; st.color = st.color ?? this.t.accent; }
      return st;
    };
    if (opts.nowrap) {
      return h_flex().min_w(0).overflow_hidden().whitespace_nowrap().text_size(size)
        .children(shown.map((s, i) => this.styled(div().flex_none().child(s.t), one(s), size)
          .when(i === shown.length - 1, (el) => el.flex_shrink(1).min_w(0).truncate())));
    }
    if (shown.length === 1 && !shown[0].t.includes("\n") && !one(shown[0]).code) {
      return this.styled(div().text_size(size).min_w(0), one(shown[0]), size).child(shown[0].t);
    }
    // Several styles: words as flex items, so the run wraps between them.
    const lines = [[]];
    for (const s of shown) {
      const st = one(s);
      const parts = String(s.t).split("\n");
      parts.forEach((part, pi) => {
        if (pi > 0) lines.push([]);
        const words = st.code ? [part] : part.match(/\S+\s*|\s+/g) ?? [];
        for (const w of words) lines[lines.length - 1].push({ w, st });
      });
    }
    const line = (words, li) => h_flex().flex_wrap().items_baseline().min_w(0).text_size(size)
      .children(words.map(({ w, st }) => this.styled(div().flex_none().whitespace_nowrap(), st, size).child(w.replace(/ /g, "\u00a0"))))
      .when(words.length === 0, (el) => el.h(size * 1.3));
    return lines.length === 1 ? line(lines[0], 0) : v_flex().min_w(0).children(lines.map(line));
  }

  icon(name, color, size = 13) {
    const g = iconGlyph(name);
    return div().flex_none().text_size(size).text_color(color ?? this.t.muted).child(g);
  }

  keycaps(keys, size = 11, color = null) {
    // `color`: on a filled (accent) button the caps take its text colour; muted would vanish.
    return h_flex().flex_none().gap(3).children((keys ?? []).map((k, i) => div().id(`kc-${i}`).flex_none().px(5).h(size + 7)
      .flex().items_center().rounded(4).border_1().border_color(color ? mix(color, this.t.accent, 0.5) : this.t.border).text_size(size).font_family(this.e.mono)
      .text_color(color ?? this.t.muted).child(keycap(k))));
  }

  // ─── events ──────────────────────────────────────────────────────────────

  /** Wires a node's `actions` (click, dblclick, menu/hold) and tooltip onto `el`. */
  act(n, el, extra = {}) {
    const a = n.p.actions;
    // A hovercard replaces the title tooltip (node() wraps the element in it).
    const tip = n.p.title && typeof n.p.title === "string" && !n.p.hovercard ? n.p.title : "";
    if (tip && n.k !== "tool" && n.k !== "picker") el = el.tooltip(tip);
    if (!a && !extra.click) return el;
    const click = extra.click ?? (a?.click ? (cx, e) => this.run(n, a.click, e, cx) : null);
    const dbl = a?.dblclick ? (cx, e) => this.run(n, a.dblclick, e, cx) : null;
    const menu = [...(Array.isArray(a?.menu) ? a.menu : []), ...(Array.isArray(a?.hold) ? a.hold : [])];
    el = el.id(`a-${n.id}`);
    if (click || dbl) {
      el = el.cursor_pointer().on_click((e, cx) => {
        cx.stop_propagation();
        if (dbl && e.click_count >= 2) dbl(cx, e);
        else if (click) click(cx, e);
      });
    }
    if (menu.length) {
      el = el.on_mouse_down("right", (e, cx) => {
        cx.stop_propagation();
        this.e.openMenu(n, menu);
        cx.notify();
      });
    }
    return el;
  }

  mods(e) {
    const m = e?.modifiers;
    if (!m) return undefined;
    const out = [];
    if (m.shift) out.push("shift");
    if (m.control) out.push("ctrl");
    if (m.alt) out.push("alt");
    if (m.platform) out.push("meta");
    return out.length ? out : undefined;
  }

  /** Runs one action name on node n (Tern-side ones locally, the rest as events). */
  run(n, action, e, cx) {
    const env = this.e;
    const name = typeof action === "string" ? action : action?.id;
    if (!name) return;
    if (name === "toggle") {
      const collapsed = !this.collapsed(n);
      env.toggle(n.id, collapsed, n.p.collapsed, cx);
      env.emit({ ev: "toggle", id: n.id, collapsed, ...(n.p.key ? { key: n.p.key } : {}) });
      return;
    }
    if (name === "copy") {
      env.copy(n.p.href ?? (n.p.text != null ? String(n.p.text) : plain(n.p.spans ?? n.p.label ?? "")), cx);
      return;
    }
    if (name === "open") {
      if (n.p.href) env.open(n.p.href, cx);
      return;
    }
    if (name === "select" || name === "activate") {
      env.emit({ ev: name, id: n.id, item: n.id });
      return;
    }
    const eq = name.indexOf("=");
    env.emit({ ev: "action", id: n.id, act: eq < 0 ? name : name.slice(0, eq), ...(eq < 0 ? {} : { value: name.slice(eq + 1) }), ...(this.mods(e) ? { mods: this.mods(e) } : {}) });
  }

  collapsed(n) {
    const f = this.e.folds.get(n.id);
    if (f && f.base === n.p.collapsed) return f.value;
    return !!n.p.collapsed;
  }

  // ─── nodes ───────────────────────────────────────────────────────────────

  children(n) {
    return n.c.filter((c) => !c.p.hidden).map((c) => this.node(c));
  }

  node(n) {
    if (n.p.hidden) return div();
    const fn = this[`k_${n.k}`];
    let el;
    try {
      el = fn ? fn.call(this, n) : this.k_unknown(n);
    } catch (e) {
      el = div().text_size(11).text_color(this.tone("error")).child(`${n.k}#${n.id}: ${e?.message ?? e}`);
    }
    if (n.p.grow) el = el.flex_grow(Number(n.p.grow) || 1);
    // An agent places its own (on its head, while its task isn't shown below it).
    if (n.p.hovercard && typeof n.p.hovercard === "object" && n.k !== "agent") el = this.hovercard(n, el);
    if (n.p.mark === "drop") el = el.opacity(0.45);
    if (n.p.mark === "pick") el = el.bg(this.t.selection ?? this.t.selected).rounded(4);
    return el;
  }

  /** A wire node tree carried in a prop (a hovercard, a table cell) as nodes this renderer
   *  draws; ids under `owner`, ages from its frame. */
  mount(owner, wire, tag) {
    let i = 0;
    const mount = (w, parent) => {
      const node = { id: `${owner.id}~${tag}${i++}`, k: String(w.k), p: w.p ?? {}, c: [], parent, seen: owner.seen };
      node.c = (w.c ?? []).map((c) => mount(c, node));
      return node;
    };
    return mount(wire, null);
  }

  /** A floating card shown while the pointer rests on the node: the prop's node tree, drawn here. */
  hovercard(n, el) {
    const root = this.mount(n, n.p.hovercard, "hc");
    const wide = root.k === "md";
    return HoverCard.new(`hc-${n.id}`).anchor("top_left").open_delay(350).trigger(el)
      .content(v_flex().id(`hcc-${n.id}`).w(wide ? 520 : 340).max_h(420).overflow_y_scroll().p(12).gap(8).rounded(10)
        .bg(this.t.popover ?? this.t.surface).border_1().border_color(this.t.border).shadow_lg().child(this.node(root)));
  }

  k_unknown(n) {
    if (n.c.length) return v_flex().gap(4).min_w(0).children(this.children(n));
    if (n.p.text) return div().font_family(this.e.mono).text_size(12).child(String(n.p.text));
    return div();
  }

  /** The deck's current card. A drag past SWIPE_PX right, left or up sends the card's
   *  `actions.swipe` verdict for that way; its stamp (Yes, No, Skip) shows while dragging. */
  swipeCard(n) {
    const t = this.t;
    const ways = n.p.actions?.swipe ?? {};
    const d = SWIPES.get(n.id);
    const way = d ? swipeWay(d.dx, d.dy) : null;
    const stamps = n.c.filter((c) => c.p.role === "omp.swipe.stamp");
    // The stamps come yes, no, skip: right, left, up.
    const stamp = way ? stamps[{ right: 0, left: 1, up: 2 }[way]] : null;
    const tone = stamp ? this.tone(stamp.p.tone, t.accent) : null;
    const end = (e, cx) => {
      const s = SWIPES.get(n.id);
      if (!s) return;
      SWIPES.delete(n.id);
      const w = swipeWay(s.dx, s.dy);
      if (w && ways[w]) this.e.emit({ ev: "action", id: n.id, act: ways[w] });
      cx.notify();
    };
    return v_flex().id(`sw-${n.id}`).w_full().gap(10).p(16).rounded(14).border_1()
      .border_color(tone ?? t.border).bg(t.surface ?? t.background).cursor_grab()
      .children(n.c.filter((c) => c.p.role !== "omp.swipe.stamp").map((c) => this.node(c)))
      .when(!!stamp, (el) => el.child(div().text_size(15).font_semibold().text_color(tone).child(String(stamp.p.text ?? ""))))
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        SWIPES.set(n.id, { x: e.position.x, y: e.position.y, dx: 0, dy: 0 });
      })
      .on_mouse_move((e, cx) => {
        const s = SWIPES.get(n.id);
        if (!s) return;
        // Released outside the card: no verdict.
        if (e.pressed_button !== "left") {
          SWIPES.delete(n.id);
          return cx.notify();
        }
        const w0 = swipeWay(s.dx, s.dy);
        s.dx = e.position.x - s.x;
        s.dy = e.position.y - s.y;
        if (swipeWay(s.dx, s.dy) !== w0) cx.notify();
      })
      .on_mouse_up("left", end);
  }

  k_col(n) {
    const role = n.p.role ?? "";
    if (role === "omp.assistant") return this.assistant(n);
    if (role === "omp.editor") return this.composer(n);
    if (role === "omp.ask.card") return this.askCard(n);
    // omp's swipe deck (ask with a <booldeck>): the next card and the one leaving are
    // Tern's animation layers; here only the current card shows, and dragging answers it.
    if (role === "omp.swipe.next" || role === "omp.swipe.gone") return div();
    if (role === "omp.swipe.card") return this.swipeCard(n);
    if (role === "omp.tray" || role === "omp.toast.status") return v_flex().children(this.children(n));
    if (role.startsWith("omp.editor.ask")) {
      // A question the composer asks (tool approval, …): a card over the composer.
      return v_flex().id(`eq-${n.id}`).w_full().gap(10).px(16).py(14).rounded(14).border_1().border_color(this.t.accent)
        .bg(this.t.surface ?? this.t.background).shadow_md().children(this.children(n));
    }
    let el = v_flex().min_w(0).gap(GAP[n.p.gap] ?? (role ? 4 : 6));
    if (n.p.align === "center") el = el.items_center();
    else if (n.p.align === "end") el = el.items_end();
    else if (n.p.align === "start") el = el.items_start();
    return this.act(n, el.children(this.children(n)));
  }

  k_row(n) {
    const role = n.p.role ?? "";
    if (role === "omp.usage.turn" || role === "omp.turn.usage") {
      // One dim mono row under each response; the rate in the secondary text colour.
      return this.act(n, h_flex().id(`ut-${n.id}`).gap(role === "omp.turn.usage" ? 5 : 0).items_baseline().font_family(this.e.mono).text_size(11).text_color(this.t.dim)
        .children(n.c.map((c) => (c.k === "text" ? this.text(c.p.spans ?? c.p.text ?? "", { size: 11, nowrap: true }).text_color(this.t.dim) : this.node(c).text_color(this.t.secondary)))));
    }
    if (role === "omp.recap") {
      // omp's "while you were away" recap: an aside under the answer, not part of it.
      return this.act(n, h_flex().id(`rc-${n.id}`).gap(8).items_start().text_size(13).text_color(this.t.muted)
        .when(n.p.title != null, (el) => el.tooltip(String(n.p.title)))
        .children(n.c.map((c) => (c.k === "text" ? div().flex_1().min_w(0).child(this.text(c.p.spans ?? c.p.text ?? "", { size: 13 }).text_color(this.t.muted)) : this.node(c)))));
    }
    if (role === "omp.composer.model") {
      return this.act(n, h_flex().id(`m-${n.id}`).flex_none().gap(6).items_center().h(28).px(10).rounded(14).border_1().border_color(this.t.border)
        .hover((s) => s.bg(this.t.hover)).children(this.children(n)));
    }
    if (role === "omp.working.stop") {
      return this.act(n, h_flex().id(`st-${n.id}`).flex_none().gap(4).items_center().px(6).h(22).rounded(5).text_size(12).text_color(this.t.muted)
        .hover((s) => s.bg(this.t.hover)).children(this.children(n)));
    }
    if (n.p.actions?.click && /\.action$/.test(role)) {
      return this.act(n, h_flex().id(`ra-${n.id}`).flex_none().gap(6).items_center().px(10).h(26).rounded(6).border_1().border_color(this.t.border)
        .text_size(12.5).hover((s) => s.bg(this.t.hover)).children(this.children(n)));
    }
    let el = h_flex().min_w(0).gap(GAP[n.p.gap] ?? 6);
    const al = n.p.align;
    el = al === "start" ? el.items_start() : al === "end" ? el.items_end() : al === "baseline" ? el.items_baseline() : al === "stretch" ? el : el.items_center();
    if (n.p.justify === "between") el = el.justify_between();
    else if (n.p.justify === "end") el = el.justify_end();
    if (n.p.wrap) el = el.flex_wrap();
    if (role === "omp.hud.activity") el = el.w_full().px(4);
    return this.act(n, el.children(this.children(n)));
  }

  k_card(n) {
    const role = n.p.role ?? "";
    if (role === "omp.user") return this.userTurn(n);
    if (role === "omp.error") return this.errorCard(n);
    if (role === "omp.welcome") return this.welcome(n);
    const t = this.t;
    const collapsed = this.collapsed(n);
    // A head that names a child node draws that node as the head.
    const headNode = typeof n.p.head === "string" ? n.c.find((c) => c.id === n.p.head) : null;
    const head = headNode ? this.node(headNode) : n.p.head != null ? this.text(n.p.head, { size: 13 }) : null;
    const body = n.c.filter((c) => c !== headNode && !c.p.hidden).map((c) => this.node(c));
    let el = v_flex().min_w(0);
    if (n.p.variant !== "bare") {
      el = el.rounded(8).border_1().border_color(n.p.selected ? t.accent : n.p.tone ? this.tone(n.p.tone, t.border) : t.border)
        .bg(t.surface ?? t.background).overflow_hidden();
    }
    if (head || n.p.status || n.p.collapsible) {
      el = el.child(this.act(n, h_flex().id(`ch-${n.id}`).gap(8).items_center().px(n.p.variant === "bare" ? 0 : 12).py(7)
        .when(!!n.p.collapsible, (h) => h.cursor_pointer().hover((s) => s.bg(t.hover)))
        .when(!!n.p.collapsible, (h) => h.child(div().w(10).text_size(11).text_color(t.dim).child(collapsed ? "›" : "⌄")))
        .when(!!head, (h) => h.child(div().flex_1().min_w(0).child(head)))
        .when(!!n.p.status, (h) => h.child(this.statusChip(n.p.status))),
        n.p.collapsible ? { click: (cx) => this.run(n, "toggle", null, cx) } : {}));
    }
    if (!collapsed || n.p.preview) {
      const inner = v_flex().gap(6).min_w(0).px(n.p.variant === "bare" ? 0 : n.p.inset ? 16 : 12).pb(10).pt(head ? 0 : 10).children(body);
      el = el.child(collapsed && n.p.preview?.lines ? inner.max_h(n.p.preview.lines * 19).overflow_hidden() : inner);
    }
    return el;
  }

  k_section(n) {
    const t = this.t;
    const collapsible = n.p.collapsible !== false && (n.p.collapsible || n.p.head != null);
    const collapsed = this.collapsed(n);
    const thinking = String(n.p.role ?? "").includes("thinking");
    // A head that names a child node draws that node (omp's thinking "Thought for 4s"),
    // not the id; the body is the other children.
    const headNode = typeof n.p.head === "string" ? n.c.find((c) => c.id === n.p.head) : null;
    const head = h_flex().id(`sh-${n.id}`).gap(6).items_center().text_size(13).text_color(thinking ? t.muted : t.foreground)
      .when(collapsible, (h) => h.cursor_pointer().child(div().w(10).text_size(11).text_color(t.dim).child(collapsed ? "›" : "⌄")))
      .when(!!headNode, (h) => h.child(this.node(headNode)))
      .when(!headNode && n.p.head != null, (h) => h.child(this.text(n.p.head ?? "", { size: 13 })))
      .when(n.p.took != null && !headNode, (h) => h.child(div().text_size(11.5).font_family(this.e.mono).text_color(t.dim).child(dur(n.p.took))));
    const body = n.c.filter((c) => c !== headNode && !c.p.hidden).map((c) => this.node(c));
    return v_flex().gap(4).min_w(0)
      .child(collapsible ? this.act(n, head, { click: (cx) => this.run(n, "toggle", null, cx) }) : head)
      .when(!collapsed, (el) => el.child(v_flex().gap(6).min_w(0).pl(thinking ? 16 : 0).when(thinking, (b) => b.text_color(t.muted).italic()).children(body)));
  }

  k_rule(n) {
    const line = () => div().flex_1().h(1).bg(this.t.border);
    if (n.p.label == null) return div().w_full().h(1).my(4).bg(this.t.border);
    return h_flex().w_full().gap(8).items_center().my(4).child(line()).child(this.text(n.p.label, { size: 11.5 }).text_color(this.t.dim)).child(line());
  }

  k_spacer(n) {
    return div().flex_none().h({ none: 0, xs: 2, sm: 6, md: 12, lg: 20 }[n.p.size] ?? 8);
  }

  k_text(n) {
    const p = n.p;
    const spans = p.spans ?? (p.text != null ? [{ t: String(p.text) }] : []);
    const role = p.role ?? "";
    let el;
    if (role === "omp.composer.usage") {
      el = this.text(spans, { size: 12, nowrap: true }).font_family(this.e.mono).text_color(this.t.muted);
    } else if (role === "omp.composer.stop") {
      el = div().id(`stop-${n.id}`).flex_none().w(30).h(30).rounded(15).flex().items_center().justify_center()
        .bg(this.t.foreground).text_color(this.t.background).text_size(11).hover((s) => s.opacity(0.85)).child("■");
    } else {
      el = this.text(spans, { size: 14, nowrap: p.wrap === "none" || !!p.truncate });
    }
    if (p.tone) el = el.text_color(this.tone(p.tone));
    if (p.lines) el = el.max_h(p.lines * 20).overflow_hidden();
    return this.act(n, el);
  }

  k_md(n) {
    const text = String(n.p.text ?? "");
    if (!text) return div();
    const parts = splitFences(text);
    const runnable = n.p.run !== false && !n.p.streaming;
    const cwd = typeof n.p.cwd === "string" ? n.p.cwd : null;
    const mdEl = (id, src) => TextView.markdown(id, linkifyMarkdown(src)).selectable(true).text_size(14).w_full()
      .on_link_click((url, cx) => this.e.open(url, cx))
      .on_selection_change((sel, cx) => this.e.selectText(sel?.text ?? null, n.id));
    if (!parts) return mdEl(`md-${n.id}`, text);
    return v_flex().w_full().min_w(0).gap(8).children(parts.map((p, i) => (
      p.kind === "md" ? mdEl(`md-${n.id}-${i}`, p.text)
        : p.lang === "svg" ? this.svgFence(`${n.id}-f${i}`, p.text)
          : this.fenceBlock(`${n.id}-f${i}`, p.text, p.lang, { runnable, cwd })
    )));
  }

  /** An ```svg fence drawn as its picture, fitted to the column; the code block until the
   *  picture's file is written (and while the fence is still streaming). */
  svgFence(id, text) {
    const f = this.e.svgFile?.(text);
    if (!f?.ready) return this.fenceBlock(id, text, "svg");
    const k = Math.min(1, (this.e.width ?? COLUMN_W) / f.w);
    return div().id(`svg-${id}`).flex_none().child(image(f.path).w(Math.round(f.w * k)).h(Math.round(f.h * k)));
  }

  /** Copy button with a short "Copied" confirmation (backed by `env.copied` / `env.markCopied`). */
  copyBtn(key, text) {
    const t = this.t;
    const done = this.e.isCopied?.(key);
    if (done) this.e.ticking = true;
    return h_flex().id(`cp-${key}`).flex_none().gap(4).items_center().h(22).px(8).rounded(6)
      .text_size(12).text_color(done ? t.success : t.muted).cursor_pointer()
      .hover((s) => s.bg(t.line1).text_color(done ? t.success : t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.e.copy(text, cx);
        this.e.markCopied?.(key, cx);
      })
      .child(div().text_size(12).child(done ? "✓" : iconGlyph("copy")))
      .child(done ? "Copied" : "Copy");
  }

  /** Markdown fenced code block: 32 px head (language + optional Run/Stop + Copy) over
   *  highlighted code and, once run, a tailing output panel. */
  fenceBlock(id, text, lang, opts = {}) {
    const t = this.t;
    const lines = text.split("\n");
    const canRun = opts.runnable !== false && isShellLang(lang) && !!this.e.runCode;
    const st = canRun ? this.e.codeRun?.(id) : null;
    const running = !!st?.running;
    if (running) this.e.ticking = true;
    const runBtn = canRun
      ? h_flex().id(`rn-${id}`).flex_none().gap(4).items_center().h(22).px(8).rounded(6)
        .text_size(12).text_color(running ? t.error : t.muted).cursor_pointer()
        .hover((s) => s.bg(t.line1).text_color(running ? t.error : t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (running) this.e.stopCode?.(id, cx);
          else this.e.runCode?.(id, shellProgram(lang), text, opts.cwd ?? null, cx);
        })
        .child(div().text_size(11).child(running ? "■" : "▶"))
        .child(running ? "Stop" : "Run")
      : null;
    let outEl = null;
    if (st) {
      const rawLines = st.output ? st.output.replace(/\r?\n$/, "").split(/\r?\n/) : [];
      const foldKey = `run-all:${id}`;
      const showAll = !!this.e.folds.get(foldKey)?.value;
      const PREVIEW = 16;
      const cut = !showAll && rawLines.length > PREVIEW;
      const shown = cut ? rawLines.slice(-PREVIEW) : rawLines;
      const elapsed = running ? Math.max(0, this.e.now - st.started) : st.took;
      const failed = !running && st.code !== 0;
      const statusText = running ? "Running…" : st.code === 0 ? "Done" : `exit ${st.code}`;
      outEl = v_flex().id(`ro-${id}`).min_w(0).border_t(1).border_color(t.line1).bg(t.background)
        .when(cut, (el) => el.child(div().id(`rm-${id}`).px(14).pt(6).text_size(11.5).text_color(t.muted).cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.e.toggle(foldKey, true, undefined, cx); })
          .child(`${rawLines.length - PREVIEW} earlier lines`)))
        .when(shown.length > 0, (el) => el.child(div().px(14).py(8).child(this.ansiLines(`ro-${id}`, shown.map((l, i) => ansiOf(`ro-${id}#${i}`, l)[0] ?? []), t.muted, true))))
        .child(h_flex().h(26).px(14).gap(8).items_center().border_t(1).border_color(t.line1).text_size(11.5)
          .child(div().font_medium().text_color(running ? t.working : failed ? t.error : t.success).child(statusText))
          .when(elapsed != null, (el) => el.child(div().font_family(this.e.mono).text_color(t.dim).child(dur(elapsed))))
          .child(div().flex_1())
          .when(!running, (el) => el.child(div().id(`rc-${id}`).px(6).rounded(5).text_color(t.dim).cursor_pointer()
            .hover((s) => s.bg(t.line1).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); this.e.clearCode?.(id, cx); }).child("Clear"))));
    }
    return v_flex().id(`fb-${id}`).w_full().min_w(0).rounded(12).bg(t.codeFill).border_1().border_color(t.line2).overflow_hidden()
      .child(h_flex().h(32).px(14).gap(4).items_center().border_b(1).border_color(t.line1)
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(lang || ""))
        .when(!!runBtn, (el) => el.child(runBtn))
        .child(this.copyBtn(id, text)))
      .child(div().min_w(0).px(14).py(12).child(this.codeBlock(id, lines, { lang })))
      .when(!!outEl, (el) => el.child(outEl));
  }

  k_math(n) {
    return div().font_family(this.e.mono).text_size(13).child(String(n.p.text ?? ""));
  }

  codeBlock(id, lines, opts = {}) {
    const t = this.t;
    const start = opts.start ?? 1;
    const nums = Array.isArray(opts.nums) && opts.nums.length === lines.length ? opts.nums : null;
    const marks = new Map((opts.marks ?? []).map((m) => [m.line, m.tone]));
    const width = String((nums ? nums[nums.length - 1] : start + lines.length - 1) ?? 1).length;
    const hl = {}; // block-comment state across lines
    return v_flex().min_w(0).font_family(this.e.mono).text_size(12.5).overflow_x_scroll()
      .children(lines.map((line, i) => {
        const no = nums ? nums[i] : start + i;
        const tone = marks.get(no);
        return h_flex().id(`${id}-${i}`).gap(10).min_w(0).when(!!tone, (el) => el.bg(mix(this.tone(tone), t.background, 0.18)))
          .when(opts.numbers !== false && opts.numbered, (el) => el.child(div().flex_none().w(width * 8 + 2).text_color(t.dim).child(String(no))))
          .child(this.codeLine(line.replace(/\t/g, "  "), opts.lang, opts.path, hl, opts.color));
      }));
  }

  /** One line of code, coloured by token kind. A long one wraps (see wrapPieces). */
  codeLine(line, lang, path, state, color) {
    const t = this.t;
    const kind = { kw: t.violet, str: t.string, com: t.comment, num: t.number, fn: t.fn, type: t.info };
    if (!line) return div().flex_none().child(" ");
    const wrap = line.length > WRAP_AT;
    const toks = highlightLine(line, lang, path, state);
    const parts = wrap ? toks.flatMap((tok) => wrapPieces(tok.t).map((s) => ({ ...tok, t: s }))) : toks;
    return (wrap ? h_flex().flex_1().min_w(0).flex_wrap() : h_flex().flex_none().whitespace_nowrap()).text_color(color ?? t.foreground)
      .children(parts.map((tok, i) => {
        let el = div().id(`k${i}`).flex_none().child(tok.t.replace(/ /g, "\u00a0"));
        if (tok.k && kind[tok.k]) el = el.text_color(kind[tok.k]);
        if (tok.k === "com") el = el.italic();
        return el;
      }));
  }

  /** `preview: {lines}` clamps under an "N more lines" / "Show less" toggle. */
  clamp(n, lines, render, tail = false) {
    const lim = n.p.preview?.lines ?? n.p.preview?.tail;
    if (!lim || lines.length <= lim) return render(lines, 0);
    const open = !!this.e.folds.get(`more:${n.id}`)?.value;
    if (open) {
      const less = div().id(`less-${n.id}`).text_size(11.5).text_color(this.t.muted).cursor_pointer().hover((s) => s.text_color(this.t.foreground))
        .child("Show less")
        .on_click((_e, cx) => { cx.stop_propagation(); this.e.toggle(`more:${n.id}`, false, undefined, cx); });
      return v_flex().gap(4).min_w(0).when(tail, (el) => el.child(less)).child(render(lines, 0)).when(!tail, (el) => el.child(less));
    }
    const shown = tail ? lines.slice(-lim) : lines.slice(0, lim);
    const more = div().id(`more-${n.id}`).text_size(11.5).text_color(this.t.muted).cursor_pointer().hover((s) => s.text_color(this.t.foreground))
      .child(tail ? `${lines.length - lim} earlier lines` : `${lines.length - lim} more lines`)
      .on_click((_e, cx) => { cx.stop_propagation(); this.e.toggle(`more:${n.id}`, true, undefined, cx); });
    return v_flex().gap(4).min_w(0).when(tail, (el) => el.child(more)).child(render(shown, tail ? lines.length - lim : 0)).when(!tail, (el) => el.child(more));
  }

  k_code(n) {
    const text = String(n.p.text ?? "").replace(/\n$/, "");
    const lines = text.split("\n");
    const body = this.clamp(n, lines, (ls, off) => this.codeBlock(n.id, ls, { start: (n.p.start ?? 1) + off, nums: n.p.nums?.slice(off, off + ls.length), numbered: !!n.p.numbers || n.p.start != null, marks: n.p.marks, lang: n.p.lang, path: n.p.path }));
    const inTool = this.inTool(n);
    const label = !inTool ? (n.p.path || n.p.lang || "") : "";
    return this.act(n, v_flex().min_w(0).rounded(12).bg(this.t.codeFill).border_1().border_color(this.t.line2).overflow_hidden()
      .when(!inTool, (el) => el.child(h_flex().h(32).px(14).items_center().border_b(1).border_color(this.t.line1)
        .child(div().flex_1().min_w(0).truncate().text_size(12).when(!!n.p.path, (x) => x.font_family(this.e.mono)).text_color(this.t.muted).child(label))
        .child(this.copyBtn(`code-${n.id}`, text))))
      .child(div().min_w(0).px(14).py(12).child(body)));
  }

  inTool(n) {
    for (let p = n.parent; p; p = p.parent) if (p.k === "tool") return true;
    return false;
  }

  diffLinesEl(id, lines, lang, filePath) {
    const t = this.t;
    const isHdr = (l) => /^(\+\+\+|---) /.test(l);
    const color = (l) => l.startsWith("+") && !isHdr(l) ? t.diffAdd : l.startsWith("-") && !isHdr(l) ? t.diffDel : l.startsWith("@@") ? t.accent : t.foreground;
    const bg = (l) => l.startsWith("+") && !isHdr(l) ? `${t.diffAdd}22` : l.startsWith("-") && !isHdr(l) ? `${t.diffDel}22` : null;
    const hl = {};
    return v_flex().min_w(0).rounded(12).bg(t.codeFill).border_1().border_color(t.line2).py(8).font_family(this.e.mono).text_size(12.5).overflow_x_scroll()
      .children(lines.map((l, i) => {
        const code = /^[-+ ]/.test(l) && !isHdr(l);
        return h_flex().id(`d-${id}-${i}`).px(12).whitespace_nowrap().text_color(color(l)).when(!!bg(l), (el) => el.bg(bg(l)))
          .child(code ? h_flex().child(div().flex_none().w(14).child(l[0] === " " ? "\u00a0" : l[0])).child(this.codeLine(l.slice(1), lang, filePath, hl, t.foreground)) : div().child(l || " "));
      }));
  }

  k_diff(n) {
    let lines = [];
    if (Array.isArray(n.p.hunks)) {
      for (const h of n.p.hunks) {
        lines.push(`@@ -${h.oldStart} +${h.newStart} @@`);
        lines.push(...h.lines);
      }
    } else lines = String(n.p.text ?? "").replace(/\n$/, "").split("\n");
    return this.diffLinesEl(n.id, lines, n.p.lang, n.p.path);
  }

  ansiColor(c, fallback) {
    if (!c) return fallback;
    if (c.hex) return c.hex;
    return this.t[`ansi${c.ansi}`] ?? fallback;
  }

  /** Lines of styled runs; `wrap`: a long line wraps (tool output), instead of running out. */
  ansiLines(id, lines, base, wrap = false) {
    const t = this.t;
    return v_flex().min_w(0).font_family(this.e.mono).text_size(12.5).overflow_x_scroll()
      .children(lines.map((runs0, i) => {
        const long = wrap && runs0.reduce((n, r) => n + r.text.length, 0) > WRAP_AT;
        const runs = long ? runs0.flatMap((r) => wrapPieces(r.text).map((text) => ({ ...r, text }))) : runs0;
        return (long ? h_flex().id(`${id}-${i}`).min_w(0).flex_wrap() : h_flex().id(`${id}-${i}`).min_w(0).whitespace_nowrap())
        .when(runs.length === 0, (el) => el.h(17))
        .children(runs.map((r, j) => {
          const s = r.style;
          let fg = this.ansiColor(s.fg, base ?? t.foreground);
          // omp bakes 24-bit colours for the appearance it started in (grey output for a dark
          // pane); after a switch to a light theme they would fade into the background.
          if (s.fg?.hex && !s.bg && !s.inverse && contrast(fg, t.background) < 2.5) fg = t.muted;
          let bg = this.ansiColor(s.bg, null);
          if (s.inverse) [fg, bg] = [bg ?? t.background, fg];
          let el = div().id(`r${j}`).flex_none().text_color(fg).child(r.text.replace(/ /g, "\u00a0"));
          if (bg) el = el.bg(bg);
          if (s.bold) el = el.font_semibold();
          if (s.dim) el = el.opacity(0.6);
          if (s.italic) el = el.italic();
          if (s.underline || s.href) el = el.underline();
          if (s.strike) el = el.line_through();
          if (s.href) el = el.cursor_pointer().on_click((_e, cx) => this.e.open(s.href, cx));
          return el;
        }));
      }));
  }

  k_ansi(n) {
    const lines = ansiOf(n.id, String(n.p.text ?? ""));
    if (lines.length === 1 && lines[0].length === 0) return div();
    const inTool = this.inTool(n);
    return this.act(n, v_flex().min_w(0).when(!inTool, (el) => el.rounded(6).bg(this.t.raised ?? this.t.surface).px(12).py(8))
      .child(this.clamp(n, lines, (ls, off) => this.ansiLines(n.id, ls, inTool ? this.t.omp?.toolOutput ?? this.t.muted : undefined, true), n.p.follow !== false)));
  }

  k_rows(n) {
    return this.ansiLines(n.id, (n.p.lines ?? []).map((l, i) => ansiOf(`${n.id}#${i}`, String(l))[0] ?? []));
  }

  k_image(n) {
    const p = n.p;
    if (p.builtin === "omp") return this.e.logo(p.w ? Math.min(64, p.w / 2) : 48);
    const path = p.blob ? this.e.blob(p.blob) : null;
    if (!path) return div().text_size(12).text_color(this.t.dim).child(p.alt ?? "image");
    // `w`/`h` are the picture's own pixels (from the node, else read from the blob by the
    // host): fit them in the column, thumbnails smaller; unknown, a box the image fits into.
    const thumb = String(p.role ?? "").includes("reads");
    // In your own bubble (540 px, 16 px padding) a picture fits the bubble, not the column;
    // in the dock/composer, attachments stay compact thumbnails so the input field stays visible.
    let inBubble = false;
    let inDock = false;
    for (let a = n.parent; a; a = a.parent) {
      if (a.p?.role === "omp.user") inBubble = true;
      if (a.id === "dock" || String(a.p?.role ?? "").startsWith("omp.composer")) inDock = true;
    }
    const [mw, mh] = inDock ? [180, 96] : thumb ? [360, 200] : [Math.min(inBubble ? 508 : COLUMN_W, this.e.width ?? COLUMN_W), 480];
    const own = !p.w || !p.h ? this.e.blobSize?.(p.blob) : null;
    const w = p.w || own?.w || mw;
    const h = p.h || own?.h || mh;
    const k = Math.min(1, mw / w, mh / h);
    const caption = n.c.filter((c) => !c.p.hidden);
    const img = image(path).rounded(6).w(Math.round(w * k)).h(Math.round(h * k));
    const el = v_flex().id(`img-${n.id}`).flex_none().gap(4).child(img)
      .when(caption.length > 0, (x) => x.child(div().text_size(11.5).text_color(this.t.dim).children(caption.map((c) => this.node(c)))));
    return this.act(n, p.href ? el.cursor_pointer() : el, p.href ? { click: (cx) => this.e.open(p.href, cx) } : {});
  }

  k_media(n) {
    const t = this.t;
    const p = n.p;
    const raw = String(p.path ?? "");
    if (!raw) return div();
    const rev = p.rev ? String(p.rev) : null;
    const name = raw.split("/").pop() || raw;
    const res = this.e.media?.(raw, rev);
    const head = h_flex().h(28).px(10).gap(8).items_center().border_b(1).border_color(t.line1).text_size(12)
      .child(div().flex_1().min_w(0).truncate().font_family(this.e.mono).text_color(t.secondary).child(name))
      .when(!!rev, (el) => el.child(div().flex_none().px(5).rounded(4).bg(t.line1).font_family(this.e.mono).text_size(11).text_color(t.muted).child(rev)));
    let body;
    if (!res || res.state === "loading") {
      body = div().px(12).py(16).text_size(12).text_color(t.dim).child("Loading preview…");
    } else if (res.ok && res.path) {
      const maxLines = /^(\d+)lines$/.exec(String(p.max?.h ?? ""))?.[1];
      const mh = maxLines ? Math.max(64, Number(maxLines) * 18) : 360;
      const mw = Math.min(COLUMN_W - 24, this.e.width ?? COLUMN_W);
      const w = res.size?.w || mw;
      const h = res.size?.h || mh;
      const k = Math.min(1, mw / w, mh / h);
      body = div().p(8).flex().justify_center().child(image(res.path).rounded(4).w(Math.round(w * k)).h(Math.round(h * k)));
    } else {
      body = h_flex().px(12).py(10).gap(8).items_center().text_size(12).text_color(t.dim)
        .child(div().child("▧"))
        .child(div().text_color(t.muted).child(res.reason || "No preview"))
        .child(div().flex_1().min_w(0).truncate().font_family(this.e.mono).child(raw));
    }
    return this.act(n, v_flex().id(`med-${n.id}`).w_full().min_w(0).rounded(8).bg(t.codeFill).border_1().border_color(t.line2).overflow_hidden().child(head).child(body));
  }

  k_kv(n) {
    const t = this.t;
    const items = n.p.items ?? [];
    if (n.p.layout === "inline") {
      return h_flex().flex_wrap().gap(12).children(items.map((it, i) => h_flex().id(`kv${i}`).gap(4)
        .child(this.text(it.k, { size: 12.5 }).text_color(t.muted)).child(this.text(it.v, { size: 12.5 }))));
    }
    return v_flex().gap(3).min_w(0).children(items.map((it, i) => h_flex().id(`kv${i}`).gap(12).items_start()
      .child(div().flex_none().w(120).child(this.text(it.k, { size: 12.5 }).text_color(t.muted)))
      .child(div().flex_1().min_w(0).child(this.text(it.v, { size: 12.5 })))));
  }

  k_table(n) {
    const t = this.t;
    const cols = n.p.cols ?? [];
    // A cell is text, or an element (badge, button, meter, sparkline …) drawn as a node.
    const cell = (c, v, head, key) => div().flex_1().min_w(0).px(8).py(5).when(c.align === "end", (el) => el.flex().justify_end())
      .child(v && typeof v === "object" && !Array.isArray(v) && v.k
        ? this.node(this.mount(n, v, `cell${key}-`))
        : this.text(v ?? "", { size: 13, nowrap: true }).when(head, (el) => el.text_color(t.muted).font_semibold()));
    return v_flex().min_w(0).rounded(6).border_1().border_color(t.border).overflow_hidden()
      .child(h_flex().bg(t.raised ?? t.surface).children(cols.map((c) => cell(c, c.head ?? c.id, true))))
      .children((n.p.rows ?? []).map((r, i) => h_flex().id(`tr-${n.id}-${i}`).border_t(1).border_color(t.border)
        .when(!!n.p.selectable, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((e, cx) => this.e.emit({ ev: e.click_count >= 2 ? "activate" : "select", id: n.id, item: r.id })))
        .children(cols.map((c) => cell(c, r.cells?.[c.id], false, `${i}.${c.id}`)))));
  }

  k_tree(n) {
    const t = this.t;
    const rows = [];
    const walk = (nodes, depth) => {
      for (const it of nodes ?? []) {
        const key = `tree:${n.id}:${it.id}`;
        const f = this.e.folds.get(key);
        const open = f ? f.value : it.open !== false;
        const kids = it.children?.length;
        rows.push(h_flex().id(`tn-${it.id}`).gap(6).pl(depth * 16).items_center().text_size(13)
          .when(!!kids, (el) => el.cursor_pointer().on_click((_e, cx) => {
            this.e.toggle(key, !open, undefined, cx);
            this.e.emit({ ev: "toggle", id: n.id, key: it.id, collapsed: open });
          }))
          .child(div().w(10).text_size(11).text_color(t.dim).child(kids ? (open ? "⌄" : "›") : ""))
          .when(!!it.icon, (el) => el.child(this.icon(it.icon)))
          .child(this.text(it.label, { size: 13, nowrap: true })));
        if (kids && open) walk(it.children, depth + 1);
      }
    };
    walk(n.p.nodes, 0);
    return v_flex().gap(1).min_w(0).children(rows);
  }

  k_json(n) {
    let text;
    try {
      text = JSON.stringify(n.p.value ?? null, null, 2);
    } catch {
      text = String(n.p.value);
    }
    const lines = text.split("\n");
    return v_flex().rounded(6).bg(this.t.raised ?? this.t.surface).px(12).py(8)
      .child(this.clamp({ ...n, p: { ...n.p, preview: { lines: 24 } } }, lines, (ls) => this.codeBlock(n.id, ls, {})));
  }

  k_badge(n) {
    const c = n.p.tone ? this.tone(n.p.tone) : this.t.muted;
    return this.act(n, div().flex_none().px(6).h(18).flex().items_center().rounded(9).border_1().border_color(c).text_size(11).text_color(c)
      .child(String(n.p.text ?? "")));
  }

  k_kbd(n) {
    if (n.p.role === "omp.composer.send") {
      const t = this.t;
      return this.act(n, div().id(`send-${n.id}`).flex_none().w(30).h(30).rounded(15).flex().items_center().justify_center()
        .bg(t.hover ?? t.raised).text_color(t.muted).text_size(13).hover((s) => s.bg(t.selected ?? t.raised).text_color(t.foreground)).child("⏎"));
    }
    return this.act(n, this.keycaps(n.p.keys));
  }

  k_icon(n) {
    const role = n.p.role ?? "";
    const color = n.p.tone ? this.tone(n.p.tone) : role.includes("tool") ? this.t.dim : this.t.muted;
    let el = this.icon(n.p.name, color, 13);
    if (n.p.actions?.click) el = el.px(2).rounded(4).hover((s) => s.bg(this.t.hover).text_color(this.t.foreground));
    return this.act(n, el);
  }

  k_spinner(n) {
    const frames = SPIN[n.p.style] ?? SPIN.dots;
    return h_flex().flex_none().gap(6).items_center()
      .child(div().flex_none().text_size(13).text_color(this.tone(n.p.tone, this.t.working ?? this.t.accent)).frames(frames, n.p.style === "starburst" ? 120 : 80))
      .when(n.p.label != null, (el) => el.child(this.text(n.p.label, { size: 13 }).text_color(this.t.muted)));
  }

  k_shimmer(n) {
    const spans = n.p.spans ?? [{ t: String(n.p.text ?? "") }];
    return this.text(spans, { size: 13, nowrap: true }).loop("opacity", { from: 0.5, to: 1, period: 1400 });
  }

  age(n, age, stopped) {
    if (stopped != null) return stopped;
    return (age ?? 0) + (this.e.now - (n.seen ?? this.e.now));
  }

  k_elapsed(n) {
    this.e.ticking = this.e.ticking || n.p.stopped == null;
    const ms = this.age(n, n.p.age, n.p.stopped);
    return div().flex_none().font_family(this.e.mono).text_size(11.5).text_color(this.t.dim).child(n.p.format === "clock" ? clock(ms) : dur(ms));
  }

  k_progress(n) {
    const t = this.t;
    const v = n.p.value;
    return v_flex().gap(3).min_w(0)
      .when(n.p.label != null, (el) => el.child(this.text(n.p.label, { size: 12 }).text_color(t.muted)))
      .child(div().h(4).w_full().rounded(2).bg(t.hover ?? t.border).overflow_hidden()
        .child(v == null ? div().h_full().w(60).bg(t.accent).loop("left", { from: 0, to: 300, period: 1600 }) : div().h_full().w(`${Math.round(Math.max(0, Math.min(1, v)) * 100)}%`).bg(t.accent)));
  }

  k_rate(n) {
    const v = Number(n.p.value ?? 0);
    return this.act(n, div().flex_none().font_family(this.e.mono).text_size(11.5).text_color(this.t.muted).child(`${v >= 100 ? Math.round(v) : v.toFixed(1)} ${n.p.unit ?? ""}`.trim()));
  }

  k_list(n) {
    const t = this.t;
    const items = n.c.filter((c) => !c.p.hidden);
    const max = typeof n.p.max === "number" ? n.p.max : n.p.max?.lines;
    if (!items.length) return n.p.empty != null ? this.text(n.p.empty, { size: 13 }).text_color(t.muted).p(8) : div();
    const sel = n.p.selected;
    let shown = items;
    if (max && items.length > max && items.every((c) => c.k === "item")) {
      const at = Math.max(0, items.findIndex((c) => c.id === sel));
      const from = Math.max(0, Math.min(items.length - max, at - Math.floor(max / 2)));
      shown = items.slice(from, from + max);
    }
    // A list may hold any node (a scrolling details column), not only items.
    return v_flex().gap(1).min_w(0).when(!!max, (el) => el.max_h(max * 21).overflow_y_scroll())
      .children(shown.map((c) => (c.k === "item" ? this.item(c, n, c.id === sel) : this.node(c))));
  }

  item(c, list, selected) {
    const t = this.t;
    const p = c.p;
    const ask = p.role === "omp.ask.option";
    // Ask options: 37px rows, radius 12; the selected one gets a fill and a 2px accent bar.
    return this.act(c, h_flex().id(`it-${c.id}`).relative().gap(10).items_center().px(ask ? 12 : 10).py(ask ? 8 : 3).min_h(ask ? 37 : 24).rounded(ask ? 12 : 6).min_w(0).overflow_hidden()
      .when(selected, (el) => el.bg(t.line2))
      .when(selected && ask, (el) => el.child(div().absolute().left(0).top(0).bottom(0).w(2).bg(t.accent)))
      .when(!p.disabled, (el) => el.cursor_pointer().hover((s) => s.bg(selected ? t.line2 : t.line1)))
      .when(!!p.disabled, (el) => el.opacity(0.5))
      .when(ask, (el) => el.child(div().flex_none().w(18).h(18).rounded(9).border_1().border_color(selected ? t.foreground : t.line4).flex().items_center().justify_center()
        .when(selected, (x) => x.bg(t.foreground).child(div().w(6).h(6).rounded(3).bg(t.background)))))
      .when(!!p.icon, (el) => el.child(this.icon(p.icon, selected ? t.foreground : t.muted)))
      // A label alone on its row (ask and approval choices) wraps over the whole row;
      // beside a detail it keeps one line.
      .when(p.detail == null, (el) => el.child(div().flex_1().min_w(0).child(this.text(p.label ?? "", { size: ask ? 14 : 13 }).when(ask, (x) => x.font_medium()).when(p.tone === "error", (x) => x.text_color(this.tone("error"))))))
      .when(p.detail != null, (el) => el.child(div().flex_none().max_w("60%").child(this.text(p.label ?? "", { size: 13, nowrap: true }).when(p.tone === "error", (x) => x.text_color(this.tone("error")))))
        .child(div().flex_1().min_w(0).child(this.text(p.detail, { size: 12.5, nowrap: true }).text_color(t.muted))))
      .when(p.value != null, (el) => el.child(div().flex_none().max_w("35%").child(this.text(p.value, { size: 12, nowrap: true }).text_color(t.dim))))
      .when(!!p.hint, (el) => el.child(this.keycaps(p.hint))),
      { click: (cx, e) => { if (!p.disabled) this.e.emit({ ev: e?.click_count >= 2 ? "activate" : "select", id: list.id, item: c.id }); } });
  }

  k_item(n) {
    return this.item(n, n.parent ?? n, false);
  }

  k_tabs(n) {
    const t = this.t;
    const seg = n.p.variant === "segmented";
    return h_flex().gap(seg ? 2 : 14).items_center().when(seg, (el) => el.p(2).rounded(7).bg(t.hover ?? t.raised))
      .when(!seg, (el) => el.border_b(1).border_color(t.border))
      .children((n.p.items ?? []).map((it) => {
        const on = it.id === n.p.active;
        return div().id(`tab-${n.id}-${it.id}`).cursor_pointer().text_size(13).text_color(on ? t.foreground : t.muted)
          .when(seg, (el) => el.px(10).py(3).rounded(5).when(on, (x) => x.bg(t.background)))
          .when(!seg, (el) => el.py(6).when(on, (x) => x.border_b(2).border_color(t.accent)))
          .on_click((_e, cx) => this.e.emit({ ev: "select", id: n.id, item: it.id }))
          .child(this.text(it.label, { size: 13, nowrap: true }));
      }));
  }

  // ─── editors ─────────────────────────────────────────────────────────────

  k_editor(n) {
    return this.editor(n, false);
  }

  k_input(n) {
    return this.editor(n, true);
  }

  editor(n, single) {
    const native = single ? null : this.e.nativeEditor?.(n);
    if (native) return native;
    const t = this.t;
    const p = n.p;
    const text = String(p.text ?? "");
    const focused = this.e.doc.focus === n.id;
    const live = focused && this.e.focused;
    const cursor = Math.max(0, Math.min(text.length, p.cursor ?? text.length));
    const anchor = p.anchor == null ? null : Math.max(0, Math.min(text.length, p.anchor));
    // A selection made here (double click, shift+click) wins over the program's anchor while
    // the text is unchanged.
    const local = this.e.selection?.(n.id, text.length);
    const [selA, selB] = local ? [local.from, local.to] : anchor == null || anchor === cursor ? [cursor, cursor] : [Math.min(anchor, cursor), Math.max(anchor, cursor)];
    const caret = () => div().flex_none().w(2).h(18).bg(t.accent).rounded(1).loop("opacity", { from: 0.15, to: 1, period: 1000 });
    const size = 14.5;
    const mono = !!p.lang || !!p.mode;
    // Words of [from, to) with a style; the caret goes between pieces.
    const empty = text.length === 0;
    const pieces = [];
    const push = (from, to, sel) => {
      if (to <= from) return;
      const seg = text.slice(from, to);
      for (const part of seg.split(/(\n)/)) {
        if (part === "\n") pieces.push({ nl: true });
        else for (const w of part.match(/\S+\s*|\s+/g) ?? []) for (const c of wordChunks(w)) pieces.push({ w: c, sel, at: from });
      }
    };
    push(0, selA, false);
    push(selA, selB, true);
    if (live && selA === selB) pieces.splice(pieces.length, 0, { caret: true });
    else if (live) pieces.push({ caret: true });
    push(selB, text.length, false);
    // Decorations as colours over their words (approximate: by word start).
    const decor = (p.decor ?? []).map((d) => ({ ...d, st: this.spanStyle(d.s) }));
    let offset = 0;
    const lines = [[]];
    // Offsets where each logical line starts and ends (its newline), for presses and drags
    // that land past a line's last word.
    const spans = [{ from: 0, to: 0 }];
    const editable = focused && !p.readonly;
    // A press at `to`: double click selects the word in [word.from, word.to), shift extends,
    // else the caret goes there and a drag may start.
    const press = (e, cx, to, word) => {
      this.e.focusView();
      cx.stop_propagation();
      this.e.drag(null);
      if (e.click_count >= 2 && word) {
        if (word.to > word.from) this.e.select(n.id, word.from, word.to, text.length, cx);
        return;
      }
      if (e.modifiers?.shift) {
        this.e.select(n.id, Math.min(cursor, to), Math.max(cursor, to), text.length, cx);
        return;
      }
      this.e.select(null, 0, 0, 0, cx);
      this.e.drag(n.id, to, text.length);
      if (to !== cursor || anchor != null) this.e.emit({ ev: "edit", id: n.id, from: to, to, text: "", cursor: to, len: text.length });
    };
    // The held button moved over `to`: select from where the press was.
    const dragTo = (e, cx, to) => {
      if (e.pressed_button !== "left") return;
      const d = this.e.dragging(n.id, text.length);
      if (!d) return;
      cx.stop_propagation();
      const from = Math.min(d.at, to);
      const end = Math.max(d.at, to);
      const cur = this.e.selection?.(n.id, text.length);
      if (cur?.from === from && cur?.to === end) return;
      this.e.select(n.id, from, end, text.length, cx);
    };
    let caretLine = -1;
    for (const pc of pieces) {
      if (pc.nl) {
        spans[spans.length - 1].to = offset;
        lines.push([]);
        offset += 1;
        spans.push({ from: offset, to: offset });
        continue;
      }
      if (pc.caret) {
        lines[lines.length - 1].push(caret());
        caretLine = lines.length - 1;
        continue;
      }
      const at = offset;
      offset += pc.w.length;
      const d = decor.find((x) => at >= x.from && at < x.to);
      let el = div().id(`w${at}`).flex_none().whitespace_nowrap().child(pc.w.replace(/ /g, "\u00a0"));
      // A click in the focused field places omp's caret there (an `edit` event that only
      // moves it): the nearest character boundary, by where in the word the press landed.
      // A drag from there selects to the boundary under the pointer, word by word.
      if (editable) {
        const word = pc.w;
        const posIn = (e) => {
          const w = e.bounds?.width || 1;
          const frac = Math.max(0, Math.min(1, (e.local_position?.x ?? 0) / w));
          let to = at + Math.round(frac * word.length);
          if (to > at && to < at + word.length && /[\udc00-\udfff]/.test(text[to])) to--;
          return to;
        };
        el = el.on_mouse_down("left", (e, cx) => press(e, cx, posIn(e), { from: at, to: at + word.replace(/\s+$/, "").length }))
          .on_mouse_move((e, cx) => dragTo(e, cx, posIn(e)));
      }
      if (d) el = this.styled(el, d.st, size);
      if (pc.sel) el = el.bg(t.selection ?? t.selected);
      lines[lines.length - 1].push(el);
    }
    spans[spans.length - 1].to = offset;
    if (p.ghost && lines.length && !empty) lines[lines.length - 1].push(div().flex_none().text_color(t.dim).child(p.ghost));
    const hint = p.placeholder ?? "";
    const maxLines = p.maxLines ?? (single ? 1 : 12);
    const rows = lines.map((ws, i) => {
      const row = h_flex().flex_wrap().items_center().min_h(20).min_w(0).children(ws);
      if (!editable) return row;
      // Past a line's last word (or on an empty line): its end. Words stop these events.
      const end = spans[i].to;
      return row.id(`ln${i}`).on_mouse_down("left", (e, cx) => press(e, cx, end, null)).on_mouse_move((e, cx) => dragTo(e, cx, end));
    });
    // A draft taller than the box scrolls; the focused editor keeps the caret's line in view
    // (the view makes the one scroll handle: GPUI makes none during a render).
    const handle = focused ? this.e.editorScroll : null;
    const seen = EDITOR_SCROLL.get(n.id) ?? { line: -1, count: 0 };
    if (handle && caretLine >= 0 && (caretLine !== seen.line || lines.length !== seen.count)) handle.scroll_to_item(caretLine);
    EDITOR_SCROLL.set(n.id, { line: caretLine, count: lines.length });
    const box = empty
      ? div().flex_1().min_w(0).child(h_flex().items_center().min_h(21).min_w(0).when(live, (el) => el.child(caret()))
        .when(!!p.ghost, (el) => el.child(div().flex_shrink(1).min_w(0).truncate().text_color(t.dim).child(p.ghost)))
        .when(!p.ghost, (el) => el.child(this.text(hint, { size, nowrap: true }).text_color(t.dim))))
      : v_flex().id(`eds-${n.id}`).flex_1().min_w(0).max_h(maxLines * 21).overflow_y_scroll().when(!!handle, (el) => el.track_scroll(handle)).children(rows)
        // Below the last line: the end of the text.
        .when(editable, (el) => el.on_mouse_move((e, cx) => dragTo(e, cx, text.length)));
    return h_flex().id(`ed-${n.id}`).flex_1().min_w(0).gap(6).items_start().text_size(size).cursor_text()
      .when(mono, (el) => el.font_family(this.e.mono))
      .when(p.prompt != null, (el) => el.child(this.text(p.prompt, { size, nowrap: true }).text_color(t.muted)))
      .when(!!p.mode, (el) => el.child(div().flex_none().px(5).rounded(4).bg(t.hover).text_size(11).text_color(t.muted).child(p.mode)))
      .child(box)
      .when(!!p.readonly, (el) => el.opacity(0.7))
      .on_mouse_down("left", (_e, cx) => {
        this.e.focusView();
        if (!focused) this.e.emit({ ev: "focus", id: n.id });
      });
  }

  // ─── controls ────────────────────────────────────────────────────────────

  k_button(n) {
    const t = this.t;
    const p = n.p;
    const v = p.variant ?? "default";
    const disabled = !!p.disabled || !!p.busy;
    const primary = v === "primary";
    const danger = v === "danger";
    const label = String(p.text ?? "");
    // omp's action buttons (`omp.btn`) are 30px pills; primary = accent fill, danger = error tint.
    const pill = p.role === "omp.btn";
    const errTone = danger || p.tone === "error";
    let el = h_flex().id(`b-${n.id}`).flex_none().gap(6).items_center().px(label ? (pill ? 14 : 12) : 6).h(p.size === "sm" ? 24 : 30)
      .rounded(pill ? 15 : p.size === "sm" ? 6 : 8).text_size(pill ? 12.5 : 13).font_medium()
      .when(primary, (e) => e.bg(t.accent).text_color(t.accent_foreground))
      .when(!primary && errTone, (e) => e.bg(mix(t.error, t.background, 0.08)).border_1().border_color(mix(t.error, t.background, 0.22)).text_color(t.error))
      .when(!primary && !errTone && v !== "quiet", (e) => e.border_1().border_color(t.line2).text_color(t.secondary))
      .when(v === "quiet", (e) => e.text_color(t.muted))
      .when(!!p.on, (e) => e.bg(t.selected ?? t.hover))
      .when(disabled, (e) => e.opacity(0.5))
      .when(!disabled, (e) => e.cursor_pointer().hover((s) => (primary || errTone ? s.opacity(0.9) : s.bg(t.line1).border_color(t.line3))))
      .when(!!p.busy, (e) => e.child(div().text_color(t.muted).frames(SPIN.orbit, 90)))
      .when(!!p.icon && !p.busy, (e) => e.child(this.icon(p.icon, null, 13)))
      .when(!!label, (e) => e.child(label))
      .when(!!p.keys?.length, (e) => e.child(this.keycaps(p.keys, 10, primary ? t.accent_foreground : null).opacity(0.8)));
    if (typeof p.disabled === "string") el = el.tooltip(p.disabled);
    if (disabled) return el;
    return this.act(n, el, { click: (cx, e) => this.run(n, p.actions?.click ?? "click", e, cx) });
  }

  k_status(n) {
    const kids = n.c.filter((c) => !c.p.hidden);
    const left = kids.filter((c) => c.p.side !== "right");
    const right = kids.filter((c) => c.p.side === "right");
    return h_flex().min_w(0).gap(12).items_center().overflow_hidden()
      .when(!n.p.transparent, (el) => el.px(10).py(4).bg(this.t.chrome ?? this.t.surface).border_t(1).border_color(this.t.border))
      .children(left.map((c) => this.node(c))).child(div().flex_1()).children(right.map((c) => this.node(c)));
  }

  k_seg(n) {
    const p = n.p;
    const spans = p.spans ?? (p.text != null ? [{ t: String(p.text) }] : []);
    const color = p.tone ? this.tone(p.tone) : this.t.muted;
    return this.act(n, h_flex().id(`seg-${n.id}`).flex_none().gap(4).items_center().font_family(this.e.mono).text_size(12)
      .when(!!p.icon, (el) => el.child(this.icon(p.icon, color, 12)))
      .child(this.text(spans, { size: 12, nowrap: true }))
      .when(!!p.actions?.click, (el) => el.px(4).rounded(4).hover((s) => s.bg(this.t.hover))));
  }

  k_toast(n) {
    const t = this.t;
    const p = n.p;
    // One with an action (Undo after a rewind) has no ttl: omp keeps it until another status
    // replaces it. Its action is a button, and ✕ closes it here.
    const label = p.action ? String(p.label ?? String(p.action).replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase())) : null;
    const body = v_flex().gap(2).min_w(0)
      .child(div().text_size(13).child(String(p.text ?? "")))
      .when(!!p.sub, (el) => el.child(div().text_size(12).text_color(t.muted).child(String(p.sub))));
    return h_flex().gap(10).items_center().px(14).py(10).rounded(10).bg(t.popover ?? t.surface).border_1().border_color(this.tone(p.tone, t.border)).shadow_md().max_w(420)
      .child(body)
      .children(this.children(n))
      .when(!!label, (el) => el.child(div().id(`ta-${n.id}`).flex_none().px(8).py(2).rounded(6).text_size(12.5).font_semibold().text_color(t.accent).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click((e, cx) => { cx.stop_propagation(); this.run(n, p.action, e, cx); }).child(label)))
      .when(!p.ttl, (el) => el.child(div().id(`tx-${n.id}`).flex_none().px(4).text_size(12).text_color(t.dim).cursor_pointer()
        .hover((s) => s.text_color(t.foreground)).tooltip("Close").on_click((_e, cx) => { cx.stop_propagation(); this.e.closeToast(n, cx); }).child("✕")));
  }

  /** Overlays are placed by the view (layer); here only their card. */
  k_overlay(n) {
    const t = this.t;
    const caret = n.p.anchor && typeof n.p.anchor === "object" && n.p.anchor.caret;
    return v_flex().id(`ov-${n.id}`).min_w(0).max_h("100%").rounded(caret ? 10 : 12).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_lg()
      .p(caret ? 4 : 14).gap(10).overflow_hidden()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .when(n.p.head != null, (el) => el.child(this.text(n.p.head, { size: 14 }).font_semibold()))
      .child(v_flex().min_w(0).gap(8).overflow_y_scroll().children(this.children(n)));
  }

  k_meter(n) {
    const t = this.t;
    const p = n.p;
    const v = p.value == null ? 0 : Math.max(0, Math.min(1, p.value));
    const tone = p.thresholds?.bad != null && v >= p.thresholds.bad ? "error" : p.thresholds?.warn != null && v >= p.thresholds.warn ? "warning" : null;
    const color = tone ? this.tone(tone) : t.accent;
    if (p.style === "ring" || p.style === "blocks") {
      const steps = p.steps ?? 8;
      const on = Math.round(v * steps);
      return this.act(n, h_flex().flex_none().gap(4).items_center().text_size(11.5).font_family(this.e.mono).text_color(t.muted)
        .child(div().text_color(color).child("▰".repeat(on) + "▱".repeat(Math.max(0, steps - on))))
        .when(p.label != null, (el) => el.child(this.text(p.label, { size: 11.5, nowrap: true }))));
    }
    if (p.role === "omp.composer.context") {
      return this.act(n, v_flex().id(`mt-${n.id}`).w_full().gap(2).px(14)
        .child(h_flex().w_full().font_family(this.e.mono).text_size(10.5).text_color(t.dim)
          .child(this.text(p.label ?? "", { size: 10.5, nowrap: true })).child(div().flex_1()).child(this.text(p.total ?? "", { size: 10.5, nowrap: true })))
        .child(div().relative().h(2).w_full().rounded(1).bg(t.hover ?? t.border)
          .child(div().absolute().left(0).top(0).h_full().w(`${(v * 100).toFixed(1)}%`).rounded(1).bg(color))
          .children((p.marks ?? []).map((m, i) => div().id(`mk${i}`).absolute().top(-2).h(6).w(1).left(`${(m.at * 100).toFixed(1)}%`).bg(t.dim)))));
    }
    return this.act(n, h_flex().flex_none().gap(6).items_center().text_size(11.5).font_family(this.e.mono).text_color(t.muted)
      .child(div().relative().h(4).w(p.size === "lg" ? 160 : p.size === "sm" ? 48 : 90).rounded(2).bg(t.hover ?? t.border).overflow_hidden()
        .child(div().absolute().left(0).top(0).h_full().w(`${(v * 100).toFixed(1)}%`).bg(color)))
      .when(p.label != null, (el) => el.child(this.text(p.label, { size: 11.5, nowrap: true })))
      .when(p.total != null, (el) => el.child(this.text(p.total, { size: 11.5, nowrap: true }).text_color(t.dim))));
  }

  k_chart(n) {
    const t = this.t;
    const p = n.p;
    const kind = ["bars", "spark", "line", "area", "donut", "scatter", "heatmap"].includes(p.kind) ? p.kind : "heatmap";
    const size = p.size === "sm" ? "sm" : p.size === "lg" ? "lg" : "md";
    const baseColor = p.token ? this.tone(p.token, t.accent) : t.accent;
    const sum = p.summary != null ? div().pt(4).text_size(11.5).text_color(t.dim).child(this.text(p.summary, { size: 11.5 })) : null;
    let body;
    if (kind === "heatmap") {
      const cellPx = size === "sm" ? 8 : size === "lg" ? 13 : 11;
      const cells = Array.isArray(p.cells) ? p.cells : [];
      const tips = Array.isArray(p.tips) ? p.tips : [];
      const rows = Array.isArray(p.rows) ? p.rows : [];
      const cols = Math.max(0, ...cells.map((r) => (Array.isArray(r) ? r.length : 0)));
      const alphas = [0, 0.25, 0.45, 0.7, 1];
      const colLabels = new Map((Array.isArray(p.cols) ? p.cols : []).filter((c) => c && Number.isInteger(c.at) && c.label).map((c) => [c.at, String(c.label)]));
      const rowLabels = rows.some(Boolean);
      const grid = v_flex().gap(2).min_w(0).overflow_x_scroll()
        .when(colLabels.size > 0, (el) => el.child(h_flex().gap(2).when(rowLabels, (r) => r.pl(32))
          .children(Array.from({ length: cols }, (_, ci) => div().id(`hmc-${ci}`).flex_none().w(cellPx).text_size(9.5).text_color(t.dim).whitespace_nowrap().child(colLabels.get(ci) ?? "")))))
        .children(cells.map((row, ri) => h_flex().id(`hmr-${ri}`).gap(2).items_center()
          .when(rowLabels, (el) => el.child(div().flex_none().w(28).text_size(10).text_color(t.dim).truncate().child(String(rows[ri] ?? ""))))
          .children(Array.from({ length: cols }, (_, ci) => {
            const lvl = heatLevel(row?.[ci]);
            const tip = tips?.[ri]?.[ci];
            const bg = lvl < 0 ? null : lvl === 0 ? t.line1 : mix(baseColor, t.background, alphas[lvl]);
            let c = div().id(`hm-${ri}-${ci}`).flex_none().w(cellPx).h(cellPx).rounded(2);
            if (bg) c = c.bg(bg);
            if (tip) c = c.tooltip(String(tip));
            return c;
          }))));
      body = grid;
    } else if (kind === "bars" || kind === "spark") {
      const list = chartSeries(p);
      const multi = list.length > 1;
      const barH = kind === "spark" ? 16 : size === "sm" ? 34 : size === "lg" ? 120 : 68;
      const count = Math.max(0, ...list.map((s) => s.values.length));
      const vals = p.stacked && multi
        ? Array.from({ length: count }, (_, i) => list.reduce((a, s) => a + Math.max(0, Number(s.values[i]?.value) || 0), 0))
        : list.flatMap((s) => s.values.map((v) => v.value));
      const dom = chartDomain(vals, p.marks, p.min, p.max);
      const palette = [baseColor, t.info, t.success, t.warning, t.violet, t.error];
      const hOf = (v) => (!dom.valid || !Number.isFinite(v) || v <= dom.min ? 1 : Math.max(1, Math.round(Math.min(1, (v - dom.min) / (dom.max - dom.min)) * barH)));
      const labels = Array.isArray(p.labels) ? p.labels : (!multi ? list[0].values.map((v) => v.label ?? "") : []);
      const hasLbl = kind === "bars" && labels.some(Boolean);
      const cellW = kind === "spark" ? 4 : hasLbl ? 64 : 24; // a label is as wide as its bar
      const plot = h_flex().id(`chb-${n.id}`).w_full().min_w(0).h(barH).gap(kind === "spark" ? 1 : 3).items_end()
        .children(Array.from({ length: count }, (_, i) => {
          if (!multi) {
            const pt = list[0].values[i] ?? {};
            const c = pt.tone ? this.tone(pt.tone) : baseColor;
            const tip = pt.title ?? (pt.label != null ? `${pt.label}: ${fmtChartNum(pt.value, p.unit)}` : (Number.isFinite(pt.value) ? fmtChartNum(pt.value, p.unit) : ""));
            let b = div().id(`b-${i}`).flex_1().min_w(2).max_w(cellW).h(hOf(pt.value)).rounded_t(kind === "spark" ? 1 : 3).bg(c);
            if (tip) b = b.tooltip(String(tip));
            return b;
          }
          if (p.stacked) {
            return v_flex().id(`bs-${i}`).flex_1().min_w(4).max_w(cellW).justify_end()
              .children([...list].reverse().map((s, rj) => {
                const si = list.length - 1 - rj;
                const v = s.values[i]?.value;
                const c = s.token ? this.tone(s.token) : palette[si % palette.length];
                return div().id(`bs-${i}-${si}`).w_full().h(Number.isFinite(v) && v > 0 ? hOf(v) : 0).bg(c);
              }));
          }
          return h_flex().id(`bg-${i}`).flex_1().min_w(4).max_w(cellW * list.length).gap(1).items_end()
            .children(list.map((s, si) => {
              const v = s.values[i]?.value;
              const c = s.token ? this.tone(s.token) : palette[si % palette.length];
              return div().id(`bg-${i}-${si}`).flex_1().min_w(2).max_w(16).h(hOf(v)).rounded_t(2).bg(c);
            }));
        }));
      body = v_flex().w_full().min_w(0).gap(3).child(plot)
        .when(hasLbl, (el) => el.child(h_flex().w_full().gap(3).children(labels.slice(0, count).map((l, i) => div().id(`bl-${i}`).flex_1().min_w(0).max_w(multi && !p.stacked ? cellW * list.length : cellW).truncate().text_size(10).text_color(t.dim).child(String(l || ""))))));
    } else {
      const mw = Math.min(COLUMN_W - 24, this.e.width ?? COLUMN_W);
      const src = chartSvg(p, mw);
      const f = src ? this.e.svgFile?.(src) : null;
      if (f?.ready) {
        const k = Math.min(1, mw / f.w);
        body = image(f.path).w(Math.round(f.w * k)).h(Math.round(f.h * k));
      } else {
        body = div().text_size(11.5).text_color(t.dim).child(`${kind} chart`);
      }
    }
    return this.act(n, v_flex().id(`ch-${n.id}`).w_full().min_w(0).gap(2).child(body).when(!!sum, (el) => el.child(sum)));
  }

  k_effort(n) {
    const lvl = String(n.p.level ?? "");
    const g = EFFORT[lvl] ?? "◌";
    const color = lvl === "max" ? this.tone("warning") : lvl in EFFORT ? this.t.accent : this.t.dim;
    return this.act(n, div().id(`ef-${n.id}`).flex_none().text_size(12).text_color(color).child(g));
  }

  // ─── omp's work kinds ────────────────────────────────────────────────────

  statusChip(status, opts = {}) {
    const t = this.t;
    if (status === "running" || status === "pending") {
      return div().flex_none().text_size(12).text_color(t.working ?? t.accent).frames(SPIN.orbit, 90);
    }
    if (status === "error") return div().flex_none().text_size(12).text_color(this.tone("error")).child("✕");
    if (status === "cancelled") return div().flex_none().text_size(12).text_color(t.dim).child("⊘");
    if (opts.done) return div().flex_none().text_size(12).text_color(this.tone("success")).child("✓");
    return div();
  }

  toolTarget(p) {
    const t = this.t;
    const tgt = p.target;
    if (tgt == null) return null;
    const s = plain(tgt);
    const mono = this.e.mono;
    switch (p.targetKind) {
      case "path": {
        // dir/ in muted, the file name weight 550, :lines muted.
        const m = /^(.*?)(:\d+(?:-\d+)?)?$/.exec(s);
        const path = m?.[1] ?? s;
        const cut = path.lastIndexOf("/") + 1;
        return h_flex().min_w(0).flex_shrink(1).overflow_hidden().font_family(mono).text_size(12.5).items_baseline()
          .child(div().flex_shrink(1).min_w(0).truncate().text_color(t.muted).child(path.slice(0, cut)))
          .child(div().flex_none().font_weight(550).text_color(t.foreground).child(path.slice(cut)))
          .when(!!m?.[2], (el) => el.child(div().flex_none().text_color(t.muted).child(m[2])));
      }
      case "command": {
        const line = s.split("\n")[0];
        return h_flex().min_w(0).flex_shrink(1).overflow_hidden().font_family(mono).text_size(12.5).child(this.codeLine(line, p.lang ?? "bash", null, {}, t.foreground));
      }
      case "pattern": case "query":
        return div().min_w(0).flex_shrink(1).truncate().text_size(13).text_color(t.accent).child(s);
      default:
        return typeof tgt === "string"
          ? div().min_w(0).flex_shrink(1).truncate().text_size(13).text_color(t.secondary).child(s)
          : this.text(tgt, { size: 13, nowrap: true }).text_color(t.secondary);
    }
  }

  k_tool(n) {
    const t = this.t;
    const p = n.p;
    const collapsed = this.collapsed(n);
    const running = p.status === "running" || p.status === "pending";
    const error = p.status === "error" || (p.exit != null && p.exit !== 0);
    const asking = running && /ask|approval/.test(String(p.role ?? p.name));
    const kids = n.c.filter((c) => !c.p.hidden);
    const ms = running ? this.age(n, p.age) : p.took;
    if (running) this.e.ticking = true;
    const iconColor = error ? t.error : asking ? t.warning : running ? t.working : t.muted;
    const meta = (m, i) => {
      const s = plain(m);
      const c = /^\+\d/.test(s) ? t.diffAdd : /^[−-]\d/.test(s) ? t.diffDel : t.dim;
      return this.text(m, { size: 11.5, nowrap: true }).font_family(this.e.mono).text_color(c);
    };
    // Head: 24px, unframed; its hover fill bleeds 6px past the text edge.
    const head = h_flex().id(`th-${n.id}`).h(24).mx(-6).px(6).rounded(7).gap(8).items_center().min_w(0)
      .when(!!p.collapsible, (h) => h.cursor_pointer().hover((x) => x.bg(t.line1)))
      .child(div().flex_none().w(14).text_size(13).text_color(iconColor).when(running && !asking, (x) => x.loop("opacity", { from: 0.45, to: 1, period: 1200 })).child(toolGlyph(p.name)))
      .child(div().flex_none().text_size(13).font_medium().text_color(t.omp?.toolTitle ?? t.foreground).child(plain(p.title) || p.name))
      .when(p.target != null, (h) => h.child(this.toolTarget(p)))
      .children((p.badges ?? []).map((b, i) => div().id(`tb-${i}`).flex_none().h(20).px(8).flex().items_center().rounded(10).border_1().border_color(t.line2).bg(t.line1)
        .text_size(11.5).font_medium().text_color(b.tone ? this.tone(b.tone) : t.secondary).child(b.text)))
      .children((p.meta ?? []).map(meta))
      .when(p.exit != null && p.exit !== 0, (h) => h.child(div().px(5).rounded(4).bg(`${t.error}33`).text_color(t.error).text_size(11).font_family(this.e.mono).child(`exit ${p.exit}`)))
      .when(p.note != null, (h) => h.child(this.text(p.note, { size: 12, nowrap: true }).text_color(t.dim)))
      .child(div().flex_1())
      // Fast calls (under a second) show no time.
      .when(ms != null && (running || ms >= 1000), (h) => h.child(div().flex_none().font_family(this.e.mono).text_size(11.5).text_color(running ? t.secondary : t.dim).child(dur(ms))))
      .when(!!p.collapsible && kids.length > 0, (h) => h.child(div().flex_none().w(12).text_size(11).text_color(t.dim).child(collapsed ? "›" : "⌄")));
    const tipped = p.intent ? head.tooltip(p.intent) : head;
    const headEl = p.collapsible ? this.act(n, tipped, { click: (cx) => this.run(n, "toggle", null, cx) }) : this.act(n, tipped);
    const prev = p.preview;
    let body = null;
    if (kids.length && (!collapsed || (prev && prev !== "none"))) {
      let inner = v_flex().min_w(0).gap(0).children(kids.map((c, i) => this.toolPart(c, n, i)));
      // A collapsed preview of N lines: clamped only when the body is longer (a line count,
      // not pixels), with a row that opens the rest, so a cut is never silent.
      const total = collapsed && prev?.lines ? kids.reduce((s, c) => s + lineCount(c), 0) : 0;
      const cut = total > prev?.lines + 1;
      if (cut) inner = inner.max_h(prev.lines * 17 + 24).overflow_hidden();
      // Body: one frame, radius 12, code fill, 1px ring; an error ring at 45%.
      body = v_flex().min_w(0).rounded(12).border_1().border_color(error ? mix(t.error, t.background, 0.45) : t.line2).bg(t.codeFill).overflow_hidden().child(inner)
        .when(cut, (el) => el.child(this.act(n, h_flex().id(`tm-${n.id}`).h(26).px(14).items_center().border_t(1).border_color(t.line1).text_size(11.5)
          .text_color(t.muted).hover((s) => s.text_color(t.foreground)).child(`Show all  ·  ${total - prev.lines} more lines`), { click: (cx) => this.run(n, "toggle", null, cx) })));
    }
    return v_flex().min_w(0).gap(6).child(headEl).when(!!body, (el) => el.child(body));
  }

  /** One part of a tool body: sections of 10px 14px with 1px dividers between them. */
  toolPart(c, tool, i) {
    const t = this.t;
    const role = c.p.role ?? "";
    const section = (el) => div().min_w(0).px(14).py(10).when(i > 0, (x) => x.border_t(1).border_color(t.line1)).child(el);
    if (c.k === "shell" || role.endsWith(".command")) {
      const cmd = tool.p.command ?? plain(tool.p.target);
      return section(v_flex().min_w(0).font_family(this.e.mono).text_size(13).children(String(cmd).split("\n").map((l, k) => this.codeLine(l, tool.p.lang ?? "bash", null, {}, t.foreground))));
    }
    if (role === "omp.run") {
      return v_flex().min_w(0).children(c.c.filter((x) => !x.p.hidden).map((x, k) => this.toolPart(x, tool, i + k)));
    }
    if (role === "omp.run.foot") {
      return h_flex().h(30).gap(8).items_center().px(14).border_t(1).border_color(t.line1).text_size(12.5).children(this.children(c));
    }
    if (c.k === "ansi") return section(div().min_w(0).text_color(t.omp?.toolOutput ?? t.muted).child(this.k_ansi(c)));
    return section(this.node(c));
  }

  k_checklist(n) {
    const t = this.t;
    const p = n.p;
    const phases = p.phases ?? [];
    const items = phases.flatMap((ph) => ph.items ?? []);
    const done = items.filter((i) => i.status === "done" || i.status === "dropped").length;
    const glyph = (s) => ({ done: ["✓", this.tone("success")], active: ["◐", t.accent], dropped: ["⊘", t.dim], blocked: ["!", this.tone("warning")] }[s] ?? ["○", t.dim]);
    if (p.mode === "hud") {
      const active = items.find((i) => i.status === "active");
      const all = done === items.length;
      return this.act(n, h_flex().id(`hud-${n.id}`).flex_none().gap(6).items_center().px(10).h(26).rounded(13).text_size(12.5)
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .child(div().text_color(all ? this.tone("success") : t.accent).child(all ? "✓" : "◐"))
        .child(div().text_color(t.muted).max_w(320).truncate().child(all ? "All done" : plain(active?.text ?? "Todo")))
        .child(div().font_family(this.e.mono).text_size(11.5).text_color(t.dim).child(`${done}/${items.length}`)),
        { click: () => this.e.emit({ ev: "activate", id: n.id, item: "hud" }) });
    }
    return v_flex().gap(6).min_w(0)
      .when(p.mode === "reminder" && p.note != null, (el) => el.child(this.text(p.note, { size: 12 }).text_color(t.dim)))
      .children(phases.map((ph) => {
        const key = `ph:${n.id}:${ph.id}`;
        const f = this.e.folds.get(key);
        const pd = (ph.items ?? []).filter((i) => i.status === "done" || i.status === "dropped").length;
        const folded = f ? f.value : !!ph.collapsed;
        return v_flex().gap(3).min_w(0)
          .child(h_flex().id(`phh-${ph.id}`).gap(8).items_center().cursor_pointer().on_click((_e, cx) => this.e.toggle(key, !folded, undefined, cx))
            .child(div().text_size(13).text_color(pd === ph.items?.length ? this.tone("success") : t.accent).child(pd === ph.items?.length ? "✓" : "◐"))
            .child(div().flex_1().min_w(0).child(this.text(ph.title, { size: 13.5 }).text_color(t.muted)))
            .child(div().font_family(this.e.mono).text_size(11.5).text_color(t.dim).child(`${pd}/${ph.items?.length ?? 0}`)))
          .when(!folded, (el) => el.children((ph.items ?? []).map((it) => {
            const [g, c] = glyph(it.status);
            return v_flex().id(`ci-${it.id}`).pl(22).gap(1)
              .child(h_flex().gap(8).items_start()
                .child(div().flex_none().w(12).text_size(12.5).text_color(c).child(g))
                .child(div().flex_1().min_w(0).child(this.text(it.text, { size: 13.5 }).when(it.status === "done" || it.status === "dropped", (x) => x.text_color(t.muted)).when(it.status === "dropped", (x) => x.line_through()))))
              .when(it.note != null, (x) => x.child(div().pl(20).child(this.text(it.note, { size: 12 }).text_color(it.status === "blocked" ? this.tone("warning") : t.dim))));
          })));
      }));
  }

  k_agent(n) {
    const t = this.t;
    const p = n.p;
    const running = p.status === "running" || p.status === "pending";
    const failed = p.status === "failed" || p.status === "aborted";
    const collapsed = this.collapsed(n);
    const st = p.stats ?? {};
    if (running) this.e.ticking = true;
    const facts = [];
    if (st.tools != null) facts.push(`${st.tools} tools`);
    if (st.tokens != null) facts.push(`${tok(st.tokens)} tok`);
    if (st.cost != null) facts.push(`$${Number(st.cost).toFixed(2)}`);
    const ms = running && st.age != null ? this.age(n, st.age) : st.took;
    if (ms != null) facts.push(dur(ms));
    const head = h_flex().id(`ag-${n.id}`).gap(8).items_center().min_w(0).pl((p.depth ?? 0) * 16)
      .when(p.collapsible !== false && n.c.length > 0, (h) => h.cursor_pointer())
      .child(running ? this.statusChip("running") : div().flex_none().text_size(12).text_color(failed ? this.tone("error") : p.status === "done" ? this.tone("success") : t.dim).child(failed ? "✕" : p.status === "done" ? "✓" : "○"))
      .child(div().flex_none().text_size(13.5).font_semibold().child(p.name ?? ""))
      .when(!!p.agent, (h) => h.child(this.k_badge({ id: `${n.id}-t`, p: { text: p.agent } })))
      .when(p.task != null, (h) => h.child(div().flex_1().min_w(0).child(this.text(p.task, { size: 13, nowrap: true }).text_color(t.muted))))
      .when(p.task == null, (h) => h.child(div().flex_1()))
      .child(div().flex_none().font_family(this.e.mono).text_size(11.5).text_color(t.dim).child(facts.join(" · ")));
    // The task as a hovercard over the head only while the card is folded: unfolded, the
    // task is right there, and a card over the whole body covered what was being read.
    let top = n.c.length ? this.act(n, head, { click: (cx) => this.run(n, "toggle", null, cx) }) : this.act(n, head);
    if (p.hovercard && typeof p.hovercard === "object" && (collapsed || n.c.length === 0)) top = this.hovercard(n, top);
    return v_flex().gap(3).min_w(0)
      .child(top)
      .when(!!p.tool, (el) => el.child(h_flex().gap(6).pl(24 + (p.depth ?? 0) * 16).text_size(12.5).text_color(t.dim)
        .child(div().child(toolGlyph(p.tool.name))).child(div().child(p.tool.name)).when(p.tool.intent != null, (x) => x.child(this.text(p.tool.intent, { size: 12.5, nowrap: true }).text_color(t.dim)))))
      .when(!collapsed && n.c.length > 0, (el) => el.child(v_flex().gap(6).pl(24).children(this.children(n))));
  }

  // ─── picker and prefs (data-first sheets) ────────────────────────────────

  k_picker(n) {
    return this.e.picker(n, this);
  }

  k_prefs(n) {
    return this.e.prefs(n, this);
  }

  // ─── omp roles ───────────────────────────────────────────────────────────

  userTurn(n) {
    const t = this.t;
    const tools = n.c.find((c) => c.p.role === "omp.user.tools");
    const body = n.c.filter((c) => c !== tools && !c.p.hidden);
    return v_flex().w_full().items_end().gap(4).py(4)
      .child(this.act(n, v_flex().id(`u-${n.id}`).max_w(540).px(16).py(10).rounded_tl(18).rounded_tr(18).rounded_bl(18).rounded_br(6).bg(t.userBubble).gap(8).children(body.map((c) => this.node(c)))))
      .when(!!tools, (el) => el.child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.dim).opacity(0.8).child(this.node(tools))));
  }

  /** Renders a chain of one or more finished thinking sections as one disclosure with Copy. */
  thoughtChain(sections, key, took) {
    const t = this.t;
    if (sections.length === 1) return this.k_section(sections[0]);
    const lead = sections[0];
    const f = this.e.folds.get(key);
    const collapsed = f ? f.value : this.collapsed(lead);
    const label = took != null ? `Thought for ${dur(took)}` : "Thought";
    const bodyNodes = [];
    const copyParts = [];
    for (const s of sections) {
      const headNode = typeof s.p.head === "string" ? s.c.find((c) => c.id === s.p.head) : null;
      for (const c of s.c) {
        if (c === headNode || c.p.hidden) continue;
        bodyNodes.push(c);
        const txt = nodeText(c);
        if (txt) copyParts.push(txt);
      }
    }
    const head = h_flex().id(`tc-${key}`).gap(6).items_center().text_size(13).text_color(t.muted).cursor_pointer()
      .on_click((_e, cx) => { cx.stop_propagation(); this.e.toggle(key, !collapsed, undefined, cx); })
      .child(div().w(10).text_size(11).text_color(t.dim).child(collapsed ? "›" : "⌄"))
      .child(div().child(label))
      .child(div().text_size(11).text_color(t.dim).child(`(${sections.length})`))
      .child(div().flex_1())
      .when(copyParts.length > 0, (el) => el.child(this.copyBtn(`tc-${key}`, copyParts.join("\n\n"))));
    return v_flex().gap(4).min_w(0).child(head)
      .when(!collapsed, (el) => el.child(v_flex().gap(6).min_w(0).pl(16).text_color(t.muted).italic().children(bodyNodes.map((c) => this.node(c)))));
  }

  /** Renders a grouped work run (consecutive tool calls and thinking blocks) under one
   *  "Worked for …" header with diff stats (+N −M) and compact collapsible step rows. */
  workRun(run) {
    const t = this.t;
    if (run.running) this.e.ticking = true;
    const allKey = `wr:${run.id}`;
    const allOpen = !!this.e.folds.get(allKey)?.value;
    const steps = run.steps;
    const keep = RECENT_STEPS + 1;
    const heldCount = !allOpen && steps.length > keep + 1 ? steps.length - keep : 0;
    const shown = heldCount > 0 ? steps.slice(heldCount) : steps;
    const label = run.running
      ? "Working…"
      : run.durationMs != null && run.durationMs >= 100
        ? `Worked for ${dur(run.durationMs)}`
        : `Worked · ${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
    const hasDiff = run.stat.added > 0 || run.stat.removed > 0;
    const head = h_flex().id(`wrh-${run.id}`).h(26).mx(-6).px(6).rounded(7).gap(8).items_center().min_w(0)
      .cursor_pointer().hover((s) => s.bg(t.line1))
      .on_click((_e, cx) => { cx.stop_propagation(); this.e.toggle(allKey, !allOpen, undefined, cx); })
      .child(div().flex_none().w(12).text_size(11).text_color(t.dim).child(allOpen || heldCount === 0 ? "⌄" : "›"))
      .child(div().flex_none().text_size(12.5).font_medium().text_color(run.running ? t.working : t.muted)
        .when(run.running, (el) => el.loop("opacity", { from: 0.45, to: 1, period: 1200 })).child(label))
      .when(hasDiff, (el) => el.child(h_flex().id(`wrd-${run.id}`).flex_none().gap(5).px(6).h(20).items_center().rounded(6)
        .font_family(this.e.mono).text_size(11.5).bg(t.line1).cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip("Review changes in this turn")
        .on_click((_e, cx) => { cx.stop_propagation(); this.e.openWorkReview?.(run); })
        .when(run.stat.added > 0, (x) => x.child(div().text_color(t.diffAdd).child(`+${run.stat.added}`)))
        .when(run.stat.removed > 0, (x) => x.child(div().text_color(t.diffDel).child(`−${run.stat.removed}`)))))
      .child(div().flex_1())
      .when(steps.length > 1, (el) => el.child(div().flex_none().font_family(this.e.mono).text_size(11).text_color(t.dim).child(`${steps.length} steps`)));

    const heldRow = heldCount > 0
      ? (() => {
        const heldSteps = steps.slice(0, heldCount);
        const icons = [...new Set(heldSteps.map((s) => (s.kind === "tool" ? toolGlyph(s.node.p.name) : "◈")))].slice(0, 5);
        return h_flex().id(`wrm-${run.id}`).h(22).mx(-6).px(6).pl(22).rounded(6).gap(6).items_center()
          .text_size(12).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.line1).text_color(t.muted))
          .on_click((_e, cx) => { cx.stop_propagation(); this.e.toggle(allKey, true, undefined, cx); })
          .children(icons.map((ic, i) => div().id(`wri-${i}`).text_size(11.5).child(ic)))
          .child(div().font_family(this.e.mono).text_size(11.5).child(`+${heldCount} earlier`));
      })()
      : null;

    const stepEl = (st, idx) => {
      const isLast = idx === shown.length - 1;
      const liveFull = run.running && isLast;
      const skey = `ws:${run.id}:${st.id}`;
      const stepOpen = !!this.e.folds.get(skey)?.value;
      if (st.kind === "thought") {
        if (liveFull || st.running) return v_flex().pl(16).gap(4).children(st.sections.map((s) => this.k_section(s)));
        return div().pl(16).child(this.thoughtChain(st.sections, skey, st.took));
      }
      const n = st.node;
      if (liveFull || stepOpen) {
        return v_flex().id(`wse-${st.id}`).pl(16).gap(4)
          .when(stepOpen && !liveFull, (el) => el.child(h_flex().id(`wsc-${st.id}`).h(20).items_center().text_size(11).text_color(t.dim).cursor_pointer()
            .hover((s) => s.text_color(t.muted))
            .on_click((_e, cx) => { cx.stop_propagation(); this.e.toggle(skey, false, undefined, cx); })
            .child("⌄ Collapse step")))
          .child(this.k_tool(n));
      }
      const p = n.p;
      const err = p.status === "error" || (p.exit != null && p.exit !== 0);
      const title = p.intent || plain(p.title) || p.name;
      const ms = st.took;
      return h_flex().id(`wsl-${st.id}`).h(24).mx(-6).px(6).pl(22).rounded(6).gap(8).items_center().min_w(0)
        .cursor_pointer().hover((s) => s.bg(t.line1))
        .on_click((_e, cx) => { cx.stop_propagation(); this.e.toggle(skey, true, undefined, cx); })
        .child(div().flex_none().w(14).text_size(12.5).text_color(err ? t.error : t.muted).child(toolGlyph(p.name)))
        .child(div().flex_none().text_size(12.5).text_color(err ? t.error : t.secondary).child(title))
        .when(p.target != null && !p.intent, (el) => el.child(this.toolTarget(p)))
        .when(st.stat.added > 0, (el) => el.child(div().flex_none().font_family(this.e.mono).text_size(11).text_color(t.diffAdd).child(`+${st.stat.added}`)))
        .when(st.stat.removed > 0, (el) => el.child(div().flex_none().font_family(this.e.mono).text_size(11).text_color(t.diffDel).child(`−${st.stat.removed}`)))
        .when(p.exit != null && p.exit !== 0, (el) => el.child(div().px(4).rounded(4).bg(`${t.error}33`).text_color(t.error).text_size(10.5).font_family(this.e.mono).child(`exit ${p.exit}`)))
        .child(div().flex_1())
        .when(ms != null && ms >= 1000, (el) => el.child(div().flex_none().font_family(this.e.mono).text_size(11).text_color(t.dim).child(dur(ms))));
    };

    return v_flex().id(`wr-${run.id}`).w_full().min_w(0).gap(2)
      .child(head)
      .when(!!heldRow, (el) => el.child(heldRow))
      .children(shown.map(stepEl));
  }

  assistant(n) {
    const merged = mergeReplyThoughts(n.c);
    return this.act(n, v_flex().w_full().min_w(0).gap(8).children(merged.map((g) => (
      g.kind === "thoughts" ? this.thoughtChain(g.sections, `th:${n.id}:${g.id}`, g.took) : this.node(g.node)
    ))));
  }

  welcome(n) {
    const lockup = n.c.find((c) => c.p.role === "omp.welcome.lockup");
    const rest = n.c.filter((c) => c !== lockup && !c.p.hidden);
    const t = this.t;
    return v_flex().w_full().items_center().gap(18).py(36)
      .when(!!lockup, (el) => el.child(h_flex().gap(14).items_center().children(lockup.c.map((c) => {
        if (c.k === "image") return this.e.logo(56);
        return v_flex().gap(0).children(c.c.map((x) => x.p.role === "omp.welcome.wordmark"
          ? div().text_size(40).font_family(this.e.mono).text_color(t.foreground).child(plain(x.p.spans ?? x.p.text))
          : div().text_size(12).font_family(this.e.mono).text_color(t.dim).child(plain(x.p.spans ?? x.p.text))));
      }))))
      .children(rest.map((c) => c.p.role === "omp.welcome.tip"
        ? h_flex().gap(8).items_center().max_w(560).text_color(t.muted).children(c.c.map((x) => x.k === "icon" ? this.icon(x.p.name, t.dim) : this.text(x.p.spans ?? String(x.p.text ?? ""), { size: 13 }).text_color(t.muted)))
        : this.node(c)));
  }

  composer(n) {
    const t = this.t;
    const meter = n.c.find((c) => c.p.role === "omp.composer.context");
    const rest = n.c.filter((c) => c !== meter && !c.p.hidden);
    const tone = n.p.tone ? this.tone(n.p.tone, t.border) : null;
    const hasImg = (x) => x && !x.p?.hidden && (x.k === "image" || (x.c ?? []).some(hasImg));
    return v_flex().w_full().gap(4)
      .when(!!meter && !meter.p.hidden, (el) => el.child(this.node(meter)))
      .child(v_flex().id(`cmp-${n.id}`).w_full().gap(10).px(16).pt(14).pb(10).rounded(22).bg(t.raisedFill)
        .border_1().border_color(tone ?? t.line2).shadow_md()
        .on_mouse_down("left", () => this.e.focusView())
        .children(rest.map((c) => hasImg(c)
          ? h_flex().id(`cmp-att-${c.id}`).w_full().gap(8).items_center().overflow_x_scroll()
            .children((c.c ?? []).filter((x) => !x.p?.hidden).map((x) => div().flex_none().child(this.node(x))))
          : this.node(c))));
  }

  /** Ask card: 5% accent fill, a ~28% accent ring, radius 12. */
  askCard(n) {
    const t = this.t;
    return v_flex().w_full().gap(10).px(16).py(14).rounded(12).border_1().border_color(mix(t.accent, t.background, 0.28)).bg(mix(t.accent, t.background, 0.05))
      .children(this.children(n));
  }

  /** Error card: error at 6% fill, a 14% ring and a 2px error bar on the left edge. */
  errorCard(n) {
    const t = this.t;
    const headNode = typeof n.p.head === "string" ? n.c.find((c) => c.id === n.p.head) : null;
    const body = n.c.filter((c) => c !== headNode && !c.p.hidden);
    return h_flex().w_full().rounded(12).overflow_hidden().border_1().border_color(mix(t.error, t.background, 0.14)).bg(mix(t.error, t.background, 0.06))
      .child(div().w(2).h_full().flex_none().bg(t.error).self_stretch())
      .child(v_flex().flex_1().min_w(0).gap(6).pl(12).pr(12).pt(10).pb(10)
        .child(h_flex().gap(8).items_center().child(div().text_size(13).text_color(t.error).child("⚠"))
          .child(headNode ? this.node(headNode) : this.text(n.p.head ?? "", { size: 13 }).font_weight(550)))
        .child(v_flex().pl(22).gap(8).text_color(t.secondary).children(body.map((c) => this.node(c)))));
  }
}

/** About how many text lines a node draws: blocks of text count theirs (a node with its own
 *  preview at most that many, plus its "more" row), a row is one line, others add up. */
function lineCount(n) {
  if (!n || n.p.hidden) return 0;
  if (n.k === "text") return 1;
  if (n.k === "ansi" || n.k === "code" || n.k === "md" || n.k === "diff") {
    const lines = n.k === "diff" && Array.isArray(n.p.hunks) ? n.p.hunks.reduce((s, h) => s + (h.lines?.length ?? 0) + 1, 0) : String(n.p.text ?? "").replace(/\n$/, "").split("\n").length;
    const lim = n.p.preview?.lines ?? n.p.preview?.tail;
    return lim && lines > lim ? lim + 1 : lines;
  }
  if (n.k === "row" || n.k === "seg" || n.k === "button" || n.k === "kbd" || n.k === "badge") return 1;
  return (n.c ?? []).reduce((s, c) => s + lineCount(c), 0);
}

export function dur(ms) {
  if (ms == null || !Number.isFinite(ms)) return "";
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.floor(ms / 1000);
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, "0")}m`;
}

function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor(s / 60) % 60).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function tok(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(n);
}
