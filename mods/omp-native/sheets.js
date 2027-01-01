// The data-first sheets: `picker` (models, sessions, rewind, …) and `prefs`
// (settings). The program owns their keys and state; these draw what it sends
// and report pointer picks as events (select/activate an item, `action` with
// scope/tab/strip and its value, prefs `change`/`select`/`activate`/`action`).

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { plain, pickerRows } from "./doc.js";
import { mix, onColor } from "./palette.js";

const ROW = 32;
const CARD_ROW = 48;
const GROUP_ROW = 28;

function hl(R, label, hits, size, mono) {
  const text = plain(label);
  if (!hits?.length || typeof label !== "string") {
    const el = R.text(label ?? "", { size, nowrap: true });
    return mono ? el.font_family(R.e.mono) : el;
  }
  const spans = [];
  let at = 0;
  for (const [a, b] of [...hits].sort((x, y) => x[0] - y[0])) {
    if (a > at) spans.push({ t: text.slice(at, a) });
    spans.push({ t: text.slice(a, b), s: "accent strong" });
    at = b;
  }
  if (at < text.length) spans.push({ t: text.slice(at) });
  const el = R.text(spans, { size, nowrap: true });
  return mono ? el.font_family(R.e.mono) : el;
}

function mark(R, m, size = 20) {
  if (!m) return null;
  const t = R.t;
  const seed = [...String(m.seed ?? m.text ?? "")].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const hues = [t.ansi4, t.ansi5, t.ansi6, t.ansi2, t.ansi3, t.ansi1].filter(Boolean);
  const fill = hues[seed % hues.length] ?? t.accent;
  return div().flex_none().w(size).h(size).rounded(5).flex().items_center().justify_center().bg(fill)
    .text_size(size * 0.42).font_semibold().text_color(onColor(fill)).child(String(m.text ?? "").slice(0, 2));
}

function search(R, p, placeholder) {
  const t = R.t;
  const q = p.query;
  if (q === null) return div().flex_1();
  const text = String(q ?? "");
  const cur = Math.max(0, Math.min(text.length, p.cursor ?? text.length));
  const caret = div().flex_none().w(2).h(17).bg(t.accent).rounded(1).loop("opacity", { from: 0.15, to: 1, period: 1000 });
  return h_flex().flex_1().min_w(0).h(32).px(10).gap(6).items_center().rounded(8).bg(t.hover).border_1().border_color(t.border)
    .text_size(14).overflow_hidden().role("search_input").accessibility_label(placeholder ?? p.placeholder ?? `Search ${p.noun ?? ""}`)
    .child(R.icon("search", t.muted, 13))
    .when(!text, (el) => el.child(h_flex().flex_1().min_w(0).items_center().overflow_hidden().child(caret).child(div().pl(2).text_color(t.muted).truncate().child(placeholder ?? p.placeholder ?? `Search ${p.noun ?? ""}…`))))
    .when(!!text, (el) => el.child(h_flex().flex_1().min_w(0).items_center().overflow_hidden()
      .child(div().flex_none().whitespace_nowrap().child(text.slice(0, cur).replace(/ /g, "\u00a0")))
      .child(caret)
      .child(div().flex_shrink(1).min_w(0).truncate().child(text.slice(cur)))));
}

function actionBar(R, n, actions, emit) {
  const t = R.t;
  const btn = (a) => {
    const off = !!a.disabled;
    const primary = !!a.primary && !a.danger;
    const danger = !!a.danger;
    const errFill = R.tone("error");
    const fg = primary ? t.accent_foreground : danger ? onColor(errFill) : null;
    return h_flex().id(`pa-${a.id}`).flex_none().gap(8).items_center().px(12).h(30).rounded(8).text_size(13).font_medium()
      .role("button").accessibility_label(String(a.label ?? a.id)).disabled(off)
      .when(primary, (e) => e.bg(t.accent).text_color(t.accent_foreground))
      .when(danger, (e) => e.bg(errFill).text_color(fg))
      .when(!primary && !danger, (e) => e.border_1().border_color(t.border).text_color(t.foreground))
      .when(!!a.on, (e) => e.bg(t.selected ?? t.hover))
      .when(off, (e) => e.opacity(0.45).cursor_not_allowed())
      .when(!off, (e) => e.cursor_pointer()
        .hover((s) => (primary || danger ? s.opacity(0.88) : s.bg(t.hover)))
        .active((s) => (primary || danger ? s.opacity(0.76) : s.bg(t.selected ?? t.line2)))
        .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "action", id: n.id, act: a.id }); }))
      .when(typeof a.disabled === "string", (e) => e.tooltip(a.disabled))
      .child(a.label)
      .when(!!a.keys?.length, (e) => e.child(R.keycaps(a.keys, 11, fg)));
  };
  const start = actions.filter((a) => !a.end);
  const end = actions.filter((a) => a.end);
  return h_flex().gap(8).items_center().px(16).py(10).border_t(1).border_color(t.border)
    .children(end.map(btn)).child(div().flex_1()).children(start.map(btn));
}

export function drawPicker(n, R, env) {
  const t = R.t;
  const p = n.p;
  const emit = (ev) => env.emit(ev);
  const rawRows = pickerRows(p);
  const flowUp = p.flow === "up";
  const rows = flowUp ? [...rawRows].reverse() : rawRows;
  const cards = p.layout === "cards";
  const current = new Set(p.current ?? []);
  // Narrow sheets keep the higher-priority fact columns only.
  const wide = p.size === "lg" || p.size === "screen";
  // A side preview takes a third of a wide sheet: then the four most important columns fit.
  const cols = [...(p.columns ?? [])].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)).slice(0, wide ? (p.preview === "side" ? 4 : 6) : 2)
    .sort((a, b) => (p.columns ?? []).indexOf(a) - (p.columns ?? []).indexOf(b));
  const selIndex = rows.findIndex((r) => r.item?.id === p.selected);
  // A fact as text (null: drawn otherwise, a bar, or not a number).
  const fmt = (c, v) => typeof v !== "number" || c.format === "bar" ? null
    : c.format === "elapsed" || c.format === "time" ? ago(v)
    : c.format === "price" ? `$${v < 1 ? v.toFixed(3) : v.toFixed(2)}`
    : v >= 1e6 ? `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}K` : String(v);
  // Fact columns have fixed widths, the widest value's (or head's), so a header row
  // (columns[].head) lines up with them.
  const items = rows.filter((r) => r.item).map((r) => r.item);
  const widths = new Map(cols.map((c) => {
    if (c.format === "bar") return [c.id, 78];
    const len = (v) => (v == null ? 0 : (fmt(c, v) ?? (typeof v === "string" ? v : "")).length);
    const chars = Math.max(c.min ?? 3, String(c.head ?? "").length, ...items.map((it) => len(it.facts?.[c.id])));
    return [c.id, Math.min(160, Math.ceil(chars * 7.6) + 8)];
  }));
  const colW = (c) => widths.get(c.id);
  const fact = (c, v) => {
    const box = div().flex_none().w(colW(c));
    if (v == null) return box;
    if (c.format === "bar" && typeof v === "number") {
      const clamped = Math.max(0, Math.min(1, v));
      const pct = Math.round(clamped * 100);
      const fill = clamped >= 0.9 ? R.tone("error") : clamped >= 0.7 ? R.tone("warning") : t.accent;
      return h_flex().flex_none().w(colW(c)).gap(6).items_center().justify_end().tooltip(`${pct}%`)
        .child(div().w(40).h(5).rounded(3).bg(t.line4).overflow_hidden()
          .child(div().h_full().w(clamped > 0 ? Math.max(3, Math.round(clamped * 40)) : 0).rounded(3).bg(fill)))
        .child(div().flex_none().w(30).flex().justify_end().font_family(R.e.mono).text_size(11.5).text_color(t.muted).child(`${pct}%`));
    }
    const s = fmt(c, v);
    const el = s != null ? div().child(s) : R.text(v, { size: 12, nowrap: true });
    return box.overflow_hidden().flex().justify_end().font_family(R.e.mono).text_size(12).text_color(c.format === "dim" ? t.dim : t.muted).child(el);
  };
  const heads = !cards && cols.some((c) => c.head)
    ? h_flex().flex_none().mx(6).px(8).gap(10).h(24).items_center().text_size(11.5).text_color(t.muted)
      .child(div().flex_1())
      .children(cols.map((c) => div().flex_none().w(colW(c)).flex().justify_end().child(String(c.head ?? ""))))
    : null;
  // Tree pickers draw elbow connectors per depth level before an item; timeline pickers a
  // rail with a dot at the item's own level (items carry `depth`).
  const tree = p.layout === "tree";
  const timeline = p.layout === "timeline";
  const rowH = cards ? CARD_ROW : ROW;
  const rail = (mode, key) => {
    const mid = Math.floor(rowH / 2);
    if (mode === "elbow") {
      return div().id(key).flex_none().w(14).h(rowH).relative()
        .child(div().absolute().left(6).top(0).w(1).h(mid + 1).bg(t.line4))
        .child(div().absolute().left(6).top(mid).w(7).h(1).bg(t.line4));
    }
    if (mode === "tee") {
      return div().id(key).flex_none().w(14).h(rowH).relative()
        .child(div().absolute().left(6).top(0).w(1).h_full().bg(t.line4))
        .child(div().absolute().left(6).top(mid).w(7).h(1).bg(t.line4));
    }
    return div().id(key).flex_none().w(14).h(rowH).relative().flex().justify_center()
      .child(div().w(1).h_full().bg(t.line4))
      .when(mode === "dot", (el) => el.child(div().absolute().top(mid - 4).w(8).h(8).rounded(4).border_1().border_color(t.muted).bg(t.sheetBg ?? t.popover ?? t.surface)));
  };
  const nextDepth = (idx) => {
    for (let j = idx + 1; j < rows.length; j++) if (rows[j].item) return Math.max(0, Math.floor(rows[j].item.depth ?? 0));
    return -1;
  };
  const hasSiblingAfter = (idx, d) => {
    for (let j = idx + 1; j < rows.length; j++) {
      if (!rows[j].item) continue;
      const jd = Math.max(0, Math.floor(rows[j].item.depth ?? 0));
      if (jd < d) return false;
      if (jd === d) return true;
    }
    return false;
  };
  const guides = (it, idx) => {
    const depth = Math.max(0, Math.floor(it.depth ?? 0));
    if (tree) {
      if (!depth) return [];
      const out = [];
      for (let k = 0; k < depth - 1; k++) {
        out.push(hasSiblingAfter(idx, k + 1) ? rail("line", `g${k}`) : div().id(`g${k}`).flex_none().w(14).h(rowH));
      }
      out.push(rail(hasSiblingAfter(idx, depth) || nextDepth(idx) > depth ? "tee" : "elbow", `ge${depth}`));
      return out;
    }
    if (timeline) return [...Array.from({ length: depth }, (_v, k) => rail("line", `g${k}`)), rail("dot", "gd")];
    return [];
  };
  const totalItems = items.length;
  const row = (r, i) => {
    if (r.group) {
      return h_flex().id(`pg-${i}`).flex_none().h(GROUP_ROW).min_h(GROUP_ROW).items_end().px(12).pb(4).gap(6).text_size(11.5).text_color(t.muted)
        .child(R.text(r.group.label ?? r.group.group, { size: 11.5, nowrap: true }).text_color(t.muted))
        .when(r.group.count != null, (el) => el.child(div().font_family(R.e.mono).child(String(r.group.count))));
    }
    const it = r.item;
    const sel = it.id === p.selected;
    const off = !!it.disabled;
    const rowGuides = tree || timeline ? guides(it, i) : [];
    const lead = h_flex().flex_1().min_w(0).gap(8).items_center().overflow_hidden()
      .when(rowGuides.length > 0, (el) => el.child(h_flex().flex_none().gap(0).items_center().children(rowGuides)))
      .when(!!it.dot, (el) => el.child(div().flex_none().w(7).h(7).rounded(4).bg(R.tone(it.dot)).tooltip(String(it.dot))))
      .when(!!it.mark, (el) => el.child(mark(R, it.mark, cards ? 26 : 20)))
      .when(!it.mark && !!it.icon, (el) => el.child(R.icon(it.icon, t.muted)))
      // Label + bounded/ellipsized chips & badges; inline detail uses the remaining space.
      .child(v_flex().min_w(80).overflow_hidden().gap(1)
        .when(cards || it.detail == null, (el) => el.flex_1())
        .when(!cards && it.detail != null, (el) => el.flex_shrink(1).max_w("68%"))
        .child(h_flex().gap(6).items_center().min_w(0)
          .child(div().flex_none().child(hl(R, it.label, p.hits?.[it.id] ?? it.hits, 13.5, it.mono)))
          .children((it.chips ?? []).map((c, ci) => {
            const cc = c.on ? t.accent : t.secondary;
            return div().id(`chip${ci}`).flex_shrink(1).min_w(0).max_w(136).px(7).h(20).rounded(10).text_size(11.5).flex().items_center()
              .bg(mix(cc, t.background, 0.12)).border_1().border_color(mix(cc, t.background, 0.28)).text_color(cc).tooltip(String(c.text ?? ""))
              .child(div().truncate().child(String(c.text ?? "")));
          }))
          .children((it.badges ?? []).map((b, bi) => R.k_badge({ id: `${it.id}-b${bi}`, p: { text: b.text, tone: b.tone, title: b.title } })))
          .when(current.has(it.id), (el) => el.child(div().flex_none().text_size(11.5).text_color(R.tone("success")).child("● current"))))
        .when(it.detail != null && cards, (el) => el.child(R.text(it.detail, { size: 12, nowrap: true }).text_color(t.muted))))
      .when(it.detail != null && !cards, (el) => el.child(div().flex_1().min_w(0).overflow_hidden()
        .child(R.text(it.detail, { size: 12, nowrap: true }).text_color(t.muted))));
    return h_flex().id(`pi-${it.id}`).flex_none().relative().h(rowH).min_h(rowH).mx(6).px(8).gap(10).items_center().rounded(7).min_w(0).overflow_hidden()
      .role("list_box_option").aria_selected(sel).when(sel, (el) => el.aria_active_descendant())
      .disabled(off)
      .when(sel, (el) => el.bg(t.line3).child(div().absolute().left(0).top(4).bottom(4).w(2).rounded(1).bg(t.accent)))
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(sel ? t.line3 : t.hover)).active((s) => s.bg(t.selected ?? t.line2)))
      .when(off, (el) => el.opacity(0.45).cursor_not_allowed())
      .when(typeof it.disabled === "string", (el) => el.tooltip(it.disabled))
      .when(!!it.title && typeof it.title === "string", (el) => el.tooltip(it.title))
      .child(lead)
      .children(cols.map((c) => fact(c, it.facts?.[c.id])))
      .when(!off, (el) => el.on_click((e, cx) => { cx.stop_propagation(); emit({ ev: e.click_count >= 2 ? "activate" : "select", id: n.id, item: it.id }); }));
  };
  env.pickerSelected(n.id, selIndex, p.selected, rows.length);
  const list = rows.length
    ? v_flex().id(`pl-${n.id}`).flex_1().min_h(0).overflow_y_scroll().track_scroll(env.pickerScroll).role("list_box")
      .children(rows.map((r, k) => row(r, k)))
    : v_flex().flex_1().items_center().justify_center().gap(10).text_color(t.muted).text_size(13)
      .child(p.state === "loading" ? div().frames(["◜", "◠", "◝", "◞", "◡", "◟"], 90) : div())
      .child(R.text(p.message ?? p.empty ?? (p.query ? `No ${p.noun ?? "items"} match “${p.query}”` : `No ${p.noun ?? "items"}`), { size: 13 }).text_color(t.muted));
  const scopes = p.scopes?.length
    ? v_flex().flex_none().w(wide ? 210 : 180).py(6).gap(1).border_r(1).border_color(t.border).overflow_y_scroll()
      .when(p.focus === "scopes", (el) => el.bg(t.hover))
      .children(scopeRows(R, n, p, emit))
    : null;
  const tabs = p.tabs?.length
    ? h_flex().gap(4).px(12).py(6).border_b(1).border_color(t.border).overflow_x_scroll().role("tab_list")
      .children(p.tabs.map((tb, ti) => {
        const on = tb.id === p.tab;
        return h_flex().id(`pt-${tb.id}`).flex_none().gap(5).items_center().px(10).h(26).rounded(13).text_size(12.5).cursor_pointer()
          .role("tab").aria_selected(on).set_position(ti + 1, p.tabs.length)
          .when(on, (el) => el.bg(t.selected ?? t.hover).text_color(t.foreground).font_medium())
          .when(!on, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover)))
          .active((s) => s.bg(t.line3))
          .child(R.text(tb.label, { size: 12.5, nowrap: true }))
          .when(tb.count != null, (el) => el.child(div().font_family(R.e.mono).text_size(11.5).text_color(t.muted).child(String(tb.count))))
          .on_click((_e, cx) => emit({ ev: "action", id: n.id, act: "tab", value: tb.id }));
      }))
    : null;
  const preview = n.c.filter((c) => !c.p.hidden);
  const side = p.preview !== "none" && preview.length > 0 && (wide || p.preview === "below");
  const drawPreviewNode = (c) => {
    if (c.k === "text" && typeof c.p.text === "string" && c.p.text.includes("\n")) {
      const [first, ...rest] = c.p.text.split("\n");
      const body = rest.join("\n").trim();
      return v_flex().gap(10).min_w(0)
        .child(div().pb(8).border_b(1).border_color(t.line2).text_size(14).font_semibold().text_color(t.foreground).child(first))
        .when(!!body, (el) => el.child(div().text_size(13).line_height(1.5).text_color(t.secondary).child(body)));
    }
    return R.node(c);
  };
  const previewEl = side ? v_flex().gap(10).p(16).min_w(0).overflow_y_scroll().children(preview.map(drawPreviewNode)) : null;
  const strip = p.strip?.items?.length
    ? h_flex().gap(6).px(16).py(8).border_t(1).border_color(t.border).flex_wrap()
      .when(p.strip.label != null, (el) => el.child(R.text(p.strip.label, { size: 12 }).text_color(t.muted)))
      .children(p.strip.items.map((s) => h_flex().id(`ps-${s.id}`).gap(5).px(10).h(24).rounded(12).items_center().text_size(12).cursor_pointer()
        .role("button").aria_selected(!!s.on)
        .border_1().border_color(s.id === p.strip.selected ? t.accent : t.border).when(!!s.on, (el) => el.bg(t.selected ?? t.hover))
        .hover((x) => x.bg(t.hover)).active((x) => x.bg(t.line3))
        .when(!!s.dot, (el) => el.child(div().w(6).h(6).rounded(3).bg(R.spanStyle(s.dot).color ?? t.accent)))
        .child(R.text(s.label, { size: 12, nowrap: true }))
        .on_click((_e, cx) => emit({ ev: "action", id: n.id, act: "strip", value: s.id }))))
    : null;
  const errFill = R.tone("error");
  const confirm = p.confirm
    ? h_flex().gap(8).items_center().px(16).py(8).bg(t.hover).border_t(1).border_color(t.border)
      .child(div().flex_1().min_w(0).child(R.text(p.confirm.text, { size: 13 })))
      .child(div().id(`pcx-${n.id}`).px(12).h(28).flex().items_center().rounded(7).border_1().border_color(t.border).text_color(t.foreground).text_size(13).cursor_pointer()
        .role("button").accessibility_label("Cancel").hover((s) => s.bg(t.hover)).active((s) => s.bg(t.line3))
        .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "action", id: n.id, act: "cancel" }); }).child("Cancel"))
      .child(div().id(`pc-${n.id}`).px(12).h(28).flex().items_center().rounded(7).bg(errFill).text_color(onColor(errFill)).text_size(13).font_medium().cursor_pointer()
        .role("button").accessibility_label(String(p.confirm.label ?? "Confirm")).hover((s) => s.opacity(0.88)).active((s) => s.opacity(0.76))
        .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "action", id: n.id, act: p.confirm.act }); }).child(p.confirm.label ?? "Confirm"))
    : null;
  const count = p.total != null
    ? (totalItems === p.total ? `${totalItems} ${p.noun ?? "items"}` : `${totalItems} of ${p.total.toLocaleString?.() ?? p.total}`)
    : null;
  const searchBar = h_flex().gap(12).items_center().px(16).py(flowUp ? 8 : 12)
    .when(!flowUp, (el) => el.border_b(1).border_color(t.border))
    .when(flowUp, (el) => el.border_t(1).border_color(t.border))
    .when(!!p.icon, (el) => el.child(R.icon(p.icon, t.muted, 15)))
    .when(!!p.title, (el) => el.child(v_flex().flex_none().max_w(320).gap(1)
      .child(div().text_size(15).font_semibold().truncate().child(p.title))
      .when(p.subtitle != null, (x) => x.child(R.text(p.subtitle, { size: 12, nowrap: true }).text_color(t.muted)))))
    .when(!!p.title && p.query !== null, (el) => el.child(div().w(1).h(20).bg(t.border)))
    .child(search(R, p))
    .when(!!count, (el) => el.child(div().flex_none().font_family(R.e.mono).text_size(11.5).text_color(t.muted).child(count)));
  return v_flex().id(`pk-${n.id}`).size_full().min_w(0).bg(t.sheetBg ?? t.popover ?? t.surface).rounded(14).border_1().border_color(t.line4).shadow_lg().overflow_hidden()
    .role("dialog").accessibility_label(String(p.title ?? p.noun ?? "Picker"))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .when(!flowUp, (el) => el.child(searchBar))
    .when(!!tabs, (el) => el.child(tabs))
    .child(h_flex().flex_1().min_h(0).items_stretch()
      .when(!!scopes, (el) => el.child(scopes))
      .child(v_flex().flex_1().min_w(0).py(4).when(!!heads, (el) => el.child(heads)).child(list))
      .when(side && p.preview !== "below", (el) => el.child(v_flex().flex_none().w("34%").max_w(360).border_l(1).border_color(t.border).child(previewEl))))
    .when(side && p.preview === "below", (el) => el.child(v_flex().flex_none().max_h("40%").border_t(1).border_color(t.border).child(previewEl)))
    .when(flowUp, (el) => el.child(searchBar))
    .when(!!strip, (el) => el.child(strip))
    .when(!!confirm, (el) => el.child(confirm))
    .when(!!p.actions?.length, (el) => el.child(actionBar(R, n, p.actions, emit)));
}

function scopeRows(R, n, p, emit) {
  const t = R.t;
  const out = [];
  let group = null;
  for (const s of p.scopes) {
    if (s.group && s.group !== group) {
      group = s.group;
      out.push(div().id(`sg-${out.length}`).px(14).pt(10).pb(3).text_size(11).text_color(t.dim).child(s.group));
    }
    const on = s.id === p.scope;
    const off = !!s.disabled;
    out.push(h_flex().id(`sc-${s.id}`).mx(6).px(8).h(28).gap(8).items_center().rounded(6).text_size(13)
      .when(on, (el) => el.bg(t.selected ?? t.hover).text_color(t.foreground)).when(!on, (el) => el.text_color(t.muted))
      .when(!off, (el) => el.cursor_pointer().hover((x) => x.bg(t.hover)).on_click((_e, cx) => emit({ ev: "action", id: n.id, act: "scope", value: s.id })))
      .when(off, (el) => el.opacity(0.45))
      .when(!!s.mark, (el) => el.child(mark(R, s.mark, 18)))
      .when(!s.mark && !!s.icon, (el) => el.child(R.icon(s.icon, t.muted)))
      .child(div().flex_1().min_w(0).child(R.text(s.label, { size: 13, nowrap: true })))
      .when(!!s.dot, (el) => el.child(div().w(6).h(6).rounded(3).bg(R.tone(s.dot))))
      .when(s.count != null, (el) => el.child(div().font_family(R.e.mono).text_size(11).text_color(t.dim).child(String(s.count)))));
  }
  return out;
}

function ago(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

// ─── prefs ─────────────────────────────────────────────────────────────────

export function drawPrefs(n, R, env) {
  const t = R.t;
  const p = n.p;
  const emit = (ev) => env.emit({ id: n.id, ...ev });
  const pages = v_flex().id(`pf-pages-${n.id}`).flex_none().w(168).py(8).gap(1).border_r(1).border_color(t.border).overflow_y_scroll()
    .children((p.pages ?? []).map((pg) => {
      const on = pg.id === p.page;
      return h_flex().id(`pp-${pg.id}`).mx(6).px(8).h(28).gap(8).items_center().rounded(6).text_size(13)
        .when(on, (el) => el.bg(t.selected ?? t.hover)).when(!on, (el) => el.text_color(t.muted))
        .when(!pg.disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => emit({ ev: "action", act: "page", value: pg.id })))
        .when(!!pg.icon, (el) => el.child(div().flex_none().w(16).flex().justify_center().child(R.icon(pg.icon, t.muted))))
        .child(div().flex_1().truncate().child(pg.label))
        .when(!!pg.changed, (el) => el.child(div().font_family(R.e.mono).text_size(11).text_color(t.accent).child(String(pg.changed))));
    }));
  const control = (row) => {
    const c = row.control ?? {};
    const off = !!row.disabled;
    const editing = !off && p.editing?.row === row.id ? p.editing : null;
    switch (c.k) {
      case "switch":
        return div().id(`sw-${row.id}`).flex_none().w(38).h(22).rounded(11).relative().bg(c.on ? t.accent : t.line4 ?? t.border)
          .role("switch").checked(!!c.on).accessibility_label(String(row.label ?? row.id)).disabled(off)
          .when(off, (el) => el.cursor_not_allowed())
          .when(!off, (el) => el.cursor_pointer().hover((s) => s.opacity(0.9)).active((s) => s.opacity(0.78))
            .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "change", item: row.id, value: !c.on }); }))
          .child(div().absolute().top(2).left(c.on ? 18 : 2).w(18).h(18).rounded(9).bg(c.on ? t.accent_foreground : t.secondary ?? t.foreground));
      case "choice": {
        const opts = c.options ?? [];
        if ((c.style === "segmented" || (c.style !== "menu" && opts.length <= 4)) && !editing) {
          return h_flex().flex_none().p(2).gap(2).rounded(8).bg(t.hover ?? t.raised).border_1().border_color(t.line2).role("radio_group")
            .children(opts.map((o) => {
              const on = o.value === c.value;
              return div().id(`o-${row.id}-${o.value}`).px(8).h(24).flex().items_center().rounded(6).text_size(12)
                .role("radio_button").aria_selected(on).disabled(off)
                .when(on, (el) => el.bg(t.background).border_1().border_color(t.line4).text_color(t.foreground).font_medium().shadow_xs())
                .when(!on, (el) => el.text_color(t.muted))
                .when(off, (el) => el.cursor_not_allowed())
                .when(!off, (el) => el.cursor_pointer().hover((s) => (on ? s : s.bg(t.line2).text_color(t.foreground)))
                  .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "change", item: row.id, value: o.value }); }))
                .child(o.label);
            }));
        }
        const cur = opts.find((o) => o.value === c.value);
        if (editing) {
          // Wrapper stops wheel propagation after the inner list scrolls (Herdr settings pattern),
          // so scrolling the open menu does not also scroll the prefs page behind it.
          return div().flex_none().rounded(8).border_1().border_color(t.border).bg(t.background)
            .on_scroll_wheel((_e, cx) => cx.stop_propagation())
            .child(v_flex().id(`cm-${row.id}`).min_w(200).max_h(240).overflow_y_scroll().p(4).role("list_box")
              .children(opts.map((o) => {
                const on = o.value === (editing.option ?? c.value);
                return h_flex().id(`om-${row.id}-${o.value}`).px(8).h(26).items_center().rounded(5).text_size(12.5).cursor_pointer()
                  .role("list_box_option").aria_selected(on)
                  .when(on, (el) => el.bg(t.selected ?? t.hover))
                  .hover((s) => s.bg(on ? t.selected ?? t.hover : t.hover))
                  .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "change", item: row.id, value: o.value }); })
                  .child(div().flex_1().child(o.label)).when(!!o.detail, (el) => el.child(div().text_color(t.muted).child(o.detail)));
              })));
        }
        return h_flex().id(`ch-${row.id}`).flex_none().gap(6).px(10).h(26).items_center().rounded(6).border_1().border_color(t.border).text_size(12.5)
          .role("button").accessibility_label(String(row.label ?? row.id)).disabled(off)
          .when(!!c.mono, (el) => el.font_family(R.e.mono))
          .when(off, (el) => el.cursor_not_allowed())
          .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).active((s) => s.bg(t.selected ?? t.line2))
            .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "action", act: "edit", value: row.id }); }))
          .child(cur?.label ?? c.value ?? "").child(div().text_color(t.muted).child("⌄"));
      }
      case "number": {
        const atMin = off || (c.min != null && c.value <= c.min);
        const atMax = off || (c.max != null && c.value >= c.max);
        return h_flex().flex_none().gap(6).items_center().text_size(12.5).font_family(R.e.mono)
          .child(div().id(`dec-${row.id}`).w(24).h(24).flex().items_center().justify_center().rounded(5).border_1().border_color(t.border)
            .role("button").accessibility_label(`Decrease ${row.label ?? row.id}`).disabled(atMin)
            .when(atMin, (el) => el.opacity(0.4).cursor_not_allowed())
            .when(!atMin, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).active((s) => s.bg(t.line3))
              .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "change", item: row.id, value: Math.max(c.min ?? -Infinity, c.value - (c.step ?? 1)) }); }))
            .child("−"))
          .child(div().min_w(28).flex().justify_center().child(`${c.labels?.[String(c.value)] ?? c.value}${c.unit ? ` ${c.unit}` : ""}`))
          .child(div().id(`inc-${row.id}`).w(24).h(24).flex().items_center().justify_center().rounded(5).border_1().border_color(t.border)
            .role("button").accessibility_label(`Increase ${row.label ?? row.id}`).disabled(atMax)
            .when(atMax, (el) => el.opacity(0.4).cursor_not_allowed())
            .when(!atMax, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).active((s) => s.bg(t.line3))
              .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "change", item: row.id, value: Math.min(c.max ?? Infinity, c.value + (c.step ?? 1)) }); }))
            .child("+"));
      }
      case "text": {
        const v = editing ? editing.draft ?? c.value : c.value;
        const raw = String(v ?? "");
        const shown = c.secret ? "•".repeat(Math.min(editing ? 24 : 12, raw.length)) : raw;
        const caret = editing ? div().flex_none().w(1.5).h(14).bg(t.accent).rounded(1).loop("opacity", { from: 0.15, to: 1, period: 1000 }) : null;
        return h_flex().id(`tx-${row.id}`).flex_none().min_w(160).max_w(320).px(8).h(26).items_center().rounded(6).border_1()
          .border_color(editing ? t.accent : t.border).text_size(12.5).overflow_hidden().disabled(off)
          .when(!!c.mono, (el) => el.font_family(R.e.mono))
          .when(off, (el) => el.cursor_not_allowed())
          .when(!off, (el) => el.cursor_text().hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "action", act: "edit", value: row.id }); }))
          .child(div().truncate().child(shown || (editing ? "" : (c.placeholder ?? ""))))
          .when(!!caret, (el) => el.child(caret));
      }
      case "keys":
        return h_flex().flex_none().gap(6).children((c.keys ?? []).map((ks, i) => R.keycaps(ks).id(`ks-${row.id}-${i}`)));
      case "multi":
        return h_flex().flex_wrap().gap(4).max_w(360).children((c.options ?? []).map((o) => {
          const on = (c.values ?? []).includes(o.value);
          return div().id(`mu-${row.id}-${o.value}`).px(8).h(24).flex().items_center().rounded(12).text_size(12)
            .role("button").aria_selected(on).disabled(off)
            .border_1().border_color(on ? t.accent : t.border).text_color(on ? t.foreground : t.muted)
            .when(on, (el) => el.bg(mix(t.accent, t.background, 0.14)))
            .when(off, (el) => el.cursor_not_allowed())
            .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).active((s) => s.bg(t.line3))
              .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "change", item: row.id, value: on ? c.values.filter((x) => x !== o.value) : [...(c.values ?? []), o.value] }); }))
            .child(o.label);
        }));
      case "action":
        return div().id(`ac-${row.id}`).flex_none().px(10).h(26).flex().items_center().rounded(6).border_1().border_color(t.border).text_size(12.5)
          .role("button").accessibility_label(String(c.label ?? row.label ?? row.id)).disabled(off)
          .when(off, (el) => el.cursor_not_allowed())
          .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).active((s) => s.bg(t.selected ?? t.line2))
            .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "action", act: c.act ?? "click", value: row.id }); }))
          .child(c.label);
      default:
        return div();
    }
  };
  const sections = v_flex().id(`pf-sec-${n.id}`).flex_1().min_w(0).p(18).gap(18).overflow_y_scroll()
    .when(!!p.lead, (el) => el.child(div().text_size(13).text_color(t.muted).child(p.lead)))
    .children((p.sections ?? []).map((sec) => v_flex().id(`psec-${sec.id}`).gap(2)
      .child(div().pb(4).text_size(12.5).font_semibold().text_color(t.secondary).child(sec.title))
      .children((sec.rows ?? []).map((row) => {
        const focus = p.focus === row.id;
        return h_flex().id(`pr-${row.id}`).flex_wrap().justify_between().gap(14).items_center().px(10).py(8).rounded(8).min_w(0)
          .when(focus, (el) => el.bg(t.selected ?? t.hover))
          .when(!row.disabled, (el) => el.cursor_pointer().hover((s) => s.bg(focus ? t.selected ?? t.hover : t.hover))
            .on_click((e, cx) => emit({ ev: e.click_count >= 2 ? "activate" : "select", item: row.id })))
          .when(!!row.disabled, (el) => el.opacity(0.5).disabled(true).tooltip(row.disabled))
          .child(v_flex().flex_1().min_w(180).gap(1)
            .child(h_flex().gap(6).items_center().child(div().text_size(13.5).child(row.label))
              .when(!!row.changed, (x) => x.child(div().w(6).h(6).rounded(3).bg(t.accent).tooltip(row.defaultLabel ? `Default: ${row.defaultLabel}` : "Changed"))))
            .when(!!row.hint, (x) => x.child(div().text_size(12).text_color(t.muted).child(row.hint)))
            .when(!!row.warning, (x) => x.child(div().text_size(12).text_color(R.tone("warning")).child(row.warning))))
          .child(control(row));
      }))));
  return v_flex().id(`pf-${n.id}`).size_full().min_w(0).bg(t.sheetBg ?? t.popover ?? t.surface).rounded(14).border_1().border_color(t.line4).shadow_lg().overflow_hidden()
    .role("dialog").accessibility_label(String(p.title ?? "Settings"))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .child(h_flex().gap(12).items_center().px(16).py(12).border_b(1).border_color(t.border)
      .child(div().flex_none().text_size(15).font_semibold().child(p.title ?? "Settings"))
      .child(div().w(1).h(20).bg(t.border))
      .child(search(R, { query: p.query ?? "", cursor: p.cursor ?? (p.query ? undefined : -1) }, "Search settings…"))
      .child(div().id(`pfx-${n.id}`).flex_none().w(26).h(26).flex().items_center().justify_center().rounded(6).text_size(12).text_color(t.muted).cursor_pointer()
        .role("button").accessibility_label("Close settings").tooltip("Close  esc")
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).active((s) => s.bg(t.line3))
        .on_click((_e, cx) => emit({ ev: "action", act: "close" })).child("✕")))
    .child(h_flex().flex_1().min_h(0).items_stretch().child(pages).child(sections))
    .children(n.c.filter((c) => !c.p.hidden).map((c) => div().px(16).py(8).border_t(1).border_color(t.border).child(R.node(c))));
}
