// The data-first sheets: `picker` (models, sessions, rewind, …) and `prefs`
// (settings). The program owns their keys and state; these draw what it sends
// and report pointer picks as events (select/activate an item, `action` with
// scope/tab/strip and its value, prefs `change`/`select`/`activate`/`action`).

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { plain } from "./doc.js";

const ROW = 32;
const CARD_ROW = 48;
const GROUP_ROW = 28;

/** The rows a picker shows, in order: item ids and group headers. */
export function pickerRows(p) {
  const items = new Map((p.items ?? []).map((it) => [it.id, it]));
  const order = Array.isArray(p.order) ? p.order : (p.items ?? []).map((it) => it.id);
  const rows = [];
  for (const o of order) {
    if (typeof o === "string") {
      const it = items.get(o);
      if (it) rows.push({ item: it });
    } else if (o && typeof o === "object" && o.group != null) rows.push({ group: o });
  }
  return rows;
}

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
  return div().flex_none().w(size).h(size).rounded(5).flex().items_center().justify_center().bg(hues[seed % hues.length] ?? t.accent)
    .text_size(size * 0.42).font_semibold().text_color(t.background).child(String(m.text ?? "").slice(0, 2));
}

function search(R, p, placeholder) {
  const t = R.t;
  const q = p.query;
  if (q === null) return div().flex_1();
  const text = String(q ?? "");
  const cur = Math.max(0, Math.min(text.length, p.cursor ?? text.length));
  const caret = div().flex_none().w(2).h(18).bg(t.accent).rounded(1).loop("opacity", { from: 0.15, to: 1, period: 1000 });
  return h_flex().flex_1().min_w(0).h(30).items_center().text_size(15).overflow_hidden()
    .when(!text, (el) => el.child(caret).child(div().text_color(t.dim).truncate().child(placeholder ?? p.placeholder ?? `Search ${p.noun ?? ""}…`)))
    .when(!!text, (el) => el.child(div().flex_none().whitespace_nowrap().child(text.slice(0, cur).replace(/ /g, "\u00a0"))).child(caret)
      .child(div().flex_shrink(1).min_w(0).truncate().child(text.slice(cur))));
}

function actionBar(R, n, actions, emit) {
  const t = R.t;
  const btn = (a) => {
    const off = !!a.disabled;
    return h_flex().id(`pa-${a.id}`).flex_none().gap(6).items_center().px(12).h(30).rounded(8).text_size(13)
      .when(!!a.primary && !a.danger, (e) => e.bg(t.solid ?? t.accent).text_color(t.solid_foreground ?? t.background))
      .when(!!a.danger, (e) => e.bg(R.tone("error")).text_color(t.background))
      .when(!a.primary && !a.danger, (e) => e.border_1().border_color(t.border).text_color(t.foreground))
      .when(!!a.on, (e) => e.bg(t.selected ?? t.hover))
      .when(off, (e) => e.opacity(0.45))
      .when(!off, (e) => e.cursor_pointer().hover((s) => (a.primary || a.danger ? s.opacity(0.88) : s.bg(t.hover))).on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "action", id: n.id, act: a.id }); }))
      .when(typeof a.disabled === "string", (e) => e.tooltip(a.disabled))
      .child(a.label)
      .when(!!a.keys?.length, (e) => e.child(R.keycaps(a.keys, 10).opacity(0.75)));
  };
  const start = actions.filter((a) => !a.end);
  const end = actions.filter((a) => a.end);
  return h_flex().gap(8).items_center().px(14).py(10).border_t(1).border_color(t.border)
    .children(end.map(btn)).child(div().flex_1()).children(start.map(btn));
}

export function drawPicker(n, R, env) {
  const t = R.t;
  const p = n.p;
  const emit = (ev) => env.emit(ev);
  const rows = pickerRows(p);
  const cards = p.layout === "cards";
  const current = new Set(p.current ?? []);
  // Narrow sheets keep the higher-priority fact columns only.
  const wide = p.size === "lg" || p.size === "screen";
  const cols = [...(p.columns ?? [])].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)).slice(0, wide ? 6 : 2)
    .sort((a, b) => (p.columns ?? []).indexOf(a) - (p.columns ?? []).indexOf(b));
  const selIndex = rows.findIndex((r) => r.item?.id === p.selected);
  const fact = (c, v) => {
    if (v == null) return div().flex_none().w((c.min ?? 6) * 8);
    if (c.format === "bar" && typeof v === "number") {
      return div().flex_none().w(48).h(4).rounded(2).bg(t.hover).child(div().h_full().w(`${Math.round(v * 100)}%`).rounded(2).bg(t.accent));
    }
    let s = typeof v === "number" ? (c.format === "elapsed" || c.format === "time" ? ago(v) : v >= 1e6 ? `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}K` : String(v)) : null;
    const el = s != null ? div().child(s) : R.text(v, { size: 12, nowrap: true });
    return div().flex_none().min_w((c.min ?? 5) * 7.5).flex().justify_end().font_family(R.e.mono).text_size(12).text_color(c.format === "dim" ? t.dim : t.muted).child(el);
  };
  const row = (r, i) => {
    if (r.group) {
      return h_flex().id(`pg-${i}`).h(GROUP_ROW).items_end().px(12).pb(4).gap(6).text_size(11.5).text_color(t.dim)
        .child(R.text(r.group.label ?? r.group.group, { size: 11.5, nowrap: true }).text_color(t.dim))
        .when(r.group.count != null, (el) => el.child(div().font_family(R.e.mono).child(String(r.group.count))));
    }
    const it = r.item;
    const sel = it.id === p.selected;
    const off = !!it.disabled;
    return h_flex().id(`pi-${it.id}`).h(cards ? CARD_ROW : ROW).mx(6).px(8).gap(10).items_center().rounded(7).min_w(0)
      .when(sel, (el) => el.bg(t.selected ?? t.hover))
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(sel ? t.selected ?? t.hover : t.hover)))
      .when(off, (el) => el.opacity(0.45))
      .when(typeof it.disabled === "string", (el) => el.tooltip(it.disabled))
      .when(!!it.title && typeof it.title === "string", (el) => el.tooltip(it.title))
      .when(!!it.dot, (el) => el.child(div().flex_none().w(7).h(7).rounded(4).bg(R.tone(it.dot))))
      .when(!!it.mark, (el) => el.child(mark(R, it.mark, cards ? 26 : 20)))
      .when(!it.mark && !!it.icon, (el) => el.child(R.icon(it.icon, t.muted)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(6).items_center().min_w(0)
          .child(div().flex_shrink(1).min_w(0).overflow_hidden().child(hl(R, it.label, p.hits?.[it.id] ?? it.hits, 13.5, it.mono)))
          .children((it.chips ?? []).map((c, ci) => div().id(`chip${ci}`).flex_none().px(6).h(17).rounded(9).text_size(10.5).flex().items_center()
            .border_1().border_color(c.on ? t.accent : t.border).text_color(c.on ? t.accent : t.dim).child(c.text)))
          .children((it.badges ?? []).map((b, bi) => R.k_badge({ id: `${it.id}-b${bi}`, p: { text: b.text, tone: b.tone, title: b.title } })))
          .when(current.has(it.id), (el) => el.child(div().flex_none().text_size(11).text_color(R.tone("success")).child("● current"))))
        .when(it.detail != null && cards, (el) => el.child(R.text(it.detail, { size: 12, nowrap: true }).text_color(t.muted))))
      .when(it.detail != null && !cards, (el) => el.child(div().flex_none().max_w("40%").child(R.text(it.detail, { size: 12, nowrap: true }).text_color(t.dim))))
      .children(cols.map((c) => fact(c, it.facts?.[c.id])))
      .when(!off, (el) => el.on_click((e, cx) => { cx.stop_propagation(); emit({ ev: e.click_count >= 2 ? "activate" : "select", id: n.id, item: it.id }); }));
  };
  // A window of rows around the selection (the program moves the selection with
  // its keys); plain layout, so it needs no definite height.
  const SPAN = 120;
  const from = Math.max(0, Math.min(rows.length - SPAN, (selIndex < 0 ? 0 : selIndex) - SPAN / 2));
  const windowed = rows.slice(from, from + SPAN);
  env.pickerSelected(n.id, selIndex - from + (from > 0 ? 1 : 0), p.selected);
  const list = rows.length
    ? v_flex().id(`pl-${n.id}`).flex_1().min_h(0).overflow_y_scroll().track_scroll(env.pickerScroll)
      .when(from > 0, (el) => el.child(div().px(14).py(4).text_size(11.5).text_color(t.dim).child(`${from} above`)))
      .children(windowed.map((r, k) => row(r, from + k)))
      .when(from + SPAN < rows.length, (el) => el.child(div().px(14).py(4).text_size(11.5).text_color(t.dim).child(`${rows.length - from - SPAN} more`)))
    : v_flex().flex_1().items_center().justify_center().gap(10).text_color(t.muted).text_size(13)
      .child(p.state === "loading" ? div().frames(["◜", "◠", "◝", "◞", "◡", "◟"], 90) : div())
      .child(R.text(p.message ?? p.empty ?? (p.query ? `No ${p.noun ?? "items"} match “${p.query}”` : `No ${p.noun ?? "items"}`), { size: 13 }).text_color(t.muted));
  const scopes = p.scopes?.length
    ? v_flex().flex_none().w(wide ? 210 : 180).py(6).gap(1).border_r(1).border_color(t.border).overflow_y_scroll()
      .when(p.focus === "scopes", (el) => el.bg(t.hover))
      .children(scopeRows(R, n, p, emit))
    : null;
  const tabs = p.tabs?.length
    ? h_flex().gap(4).px(12).py(6).border_b(1).border_color(t.border).overflow_x_scroll()
      .children(p.tabs.map((tb) => {
        const on = tb.id === p.tab;
        return h_flex().id(`pt-${tb.id}`).flex_none().gap(5).items_center().px(10).h(26).rounded(13).text_size(12.5).cursor_pointer()
          .when(on, (el) => el.bg(t.selected ?? t.hover).text_color(t.foreground)).when(!on, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover)))
          .child(R.text(tb.label, { size: 12.5, nowrap: true }))
          .when(tb.count != null, (el) => el.child(div().font_family(R.e.mono).text_size(11).text_color(t.dim).child(String(tb.count))))
          .on_click((_e, cx) => emit({ ev: "action", id: n.id, act: "tab", value: tb.id }));
      }))
    : null;
  const preview = n.c.filter((c) => !c.p.hidden);
  const side = p.preview !== "none" && preview.length > 0 && (wide || p.preview === "below");
  const previewEl = side ? v_flex().gap(10).p(16).min_w(0).overflow_y_scroll().children(preview.map((c) => R.node(c))) : null;
  const strip = p.strip?.items?.length
    ? h_flex().gap(6).px(14).py(8).border_t(1).border_color(t.border).flex_wrap()
      .when(p.strip.label != null, (el) => el.child(R.text(p.strip.label, { size: 12 }).text_color(t.muted)))
      .children(p.strip.items.map((s) => h_flex().id(`ps-${s.id}`).gap(5).px(9).h(24).rounded(12).items_center().text_size(12).cursor_pointer()
        .border_1().border_color(s.id === p.strip.selected ? t.accent : t.border).when(!!s.on, (el) => el.bg(t.selected ?? t.hover))
        .when(!!s.dot, (el) => el.child(div().w(6).h(6).rounded(3).bg(R.spanStyle(s.dot).color ?? t.accent)))
        .child(R.text(s.label, { size: 12, nowrap: true }))
        .on_click((_e, cx) => emit({ ev: "action", id: n.id, act: "strip", value: s.id }))))
    : null;
  const confirm = p.confirm
    ? h_flex().gap(10).items_center().px(14).py(8).bg(t.hover).border_t(1).border_color(t.border)
      .child(div().flex_1().min_w(0).child(R.text(p.confirm.text, { size: 13 })))
      .child(div().id(`pc-${n.id}`).px(12).h(28).flex().items_center().rounded(7).bg(R.tone("error")).text_color(t.background).text_size(13).cursor_pointer()
        .on_click((_e, cx) => emit({ ev: "action", id: n.id, act: p.confirm.act })).child(p.confirm.label ?? "Confirm"))
    : null;
  const count = p.total != null ? `${rows.filter((r) => r.item).length} of ${p.total.toLocaleString?.() ?? p.total}` : null;
  return v_flex().id(`pk-${n.id}`).size_full().min_w(0).bg(t.popover ?? t.surface).rounded(14).border_1().border_color(t.border).shadow_lg().overflow_hidden()
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .child(h_flex().gap(12).items_center().px(16).py(12).border_b(1).border_color(t.border)
      .when(!!p.icon, (el) => el.child(R.icon(p.icon, t.muted, 15)))
      .when(!!p.title, (el) => el.child(v_flex().flex_none().max_w(320).gap(1)
        .child(div().text_size(15).font_semibold().truncate().child(p.title))
        .when(p.subtitle != null, (x) => x.child(R.text(p.subtitle, { size: 12, nowrap: true }).text_color(t.muted)))))
      .when(!!p.title && p.query !== null, (el) => el.child(div().w(1).h(28).bg(t.border)))
      .child(search(R, p))
      .when(!!count, (el) => el.child(div().flex_none().font_family(R.e.mono).text_size(11.5).text_color(t.dim).child(count))))
    .when(!!tabs, (el) => el.child(tabs))
    .child(h_flex().flex_1().min_h(0).items_stretch()
      .when(!!scopes, (el) => el.child(scopes))
      .child(v_flex().flex_1().min_w(0).py(4).child(list))
      .when(side && p.preview !== "below", (el) => el.child(v_flex().flex_none().w("34%").max_w(360).border_l(1).border_color(t.border).child(previewEl))))
    .when(side && p.preview === "below", (el) => el.child(v_flex().flex_none().max_h("40%").border_t(1).border_color(t.border).child(previewEl)))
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
  const pages = v_flex().flex_none().w(200).py(8).gap(1).border_r(1).border_color(t.border).overflow_y_scroll()
    .children((p.pages ?? []).map((pg) => {
      const on = pg.id === p.page;
      return h_flex().id(`pp-${pg.id}`).mx(6).px(8).h(28).gap(8).items_center().rounded(6).text_size(13)
        .when(on, (el) => el.bg(t.selected ?? t.hover)).when(!on, (el) => el.text_color(t.muted))
        .when(!pg.disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => emit({ ev: "action", act: "page", value: pg.id })))
        .when(!!pg.icon, (el) => el.child(R.icon(pg.icon, t.muted)))
        .child(div().flex_1().truncate().child(pg.label))
        .when(!!pg.changed, (el) => el.child(div().font_family(R.e.mono).text_size(11).text_color(t.accent).child(String(pg.changed))));
    }));
  const control = (row) => {
    const c = row.control ?? {};
    const editing = p.editing?.row === row.id ? p.editing : null;
    switch (c.k) {
      case "switch":
        return div().id(`sw-${row.id}`).flex_none().w(34).h(20).rounded(10).relative().cursor_pointer().bg(c.on ? t.accent : t.hover ?? t.border)
          .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "change", item: row.id, value: !c.on }); })
          .child(div().absolute().top(2).left(c.on ? 16 : 2).w(16).h(16).rounded(8).bg(t.background));
      case "choice": {
        const opts = c.options ?? [];
        if ((c.style === "segmented" || (c.style !== "menu" && opts.length <= 4)) && !editing) {
          return h_flex().flex_none().p(2).gap(2).rounded(7).bg(t.hover ?? t.raised).children(opts.map((o) => div().id(`o-${row.id}-${o.value}`)
            .px(8).h(22).flex().items_center().rounded(5).text_size(12).cursor_pointer()
            .when(o.value === c.value, (el) => el.bg(t.background).text_color(t.foreground)).when(o.value !== c.value, (el) => el.text_color(t.muted))
            .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "change", item: row.id, value: o.value }); }).child(o.label)));
        }
        const cur = opts.find((o) => o.value === c.value);
        if (editing) {
          return v_flex().flex_none().min_w(200).max_h(240).overflow_y_scroll().rounded(8).border_1().border_color(t.border).p(4)
            .children(opts.map((o) => h_flex().id(`om-${row.id}-${o.value}`).px(8).h(26).items_center().rounded(5).text_size(12.5).cursor_pointer()
              .when(o.value === (editing.option ?? c.value), (el) => el.bg(t.selected ?? t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "change", item: row.id, value: o.value }); })
              .child(div().flex_1().child(o.label)).when(!!o.detail, (el) => el.child(div().text_color(t.dim).child(o.detail)))));
        }
        return h_flex().id(`ch-${row.id}`).flex_none().gap(6).px(10).h(26).items_center().rounded(6).border_1().border_color(t.border).text_size(12.5).cursor_pointer()
          .when(!!c.mono, (el) => el.font_family(R.e.mono))
          .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "action", act: "edit", value: row.id }); })
          .child(cur?.label ?? c.value ?? "").child(div().text_color(t.dim).child("⌄"));
      }
      case "number":
        return h_flex().flex_none().gap(6).items_center().text_size(12.5).font_family(R.e.mono)
          .child(div().id(`dec-${row.id}`).px(6).rounded(4).border_1().border_color(t.border).cursor_pointer().child("−")
            .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "change", item: row.id, value: Math.max(c.min ?? -Infinity, c.value - (c.step ?? 1)) }); }))
          .child(div().child(`${c.labels?.[String(c.value)] ?? c.value}${c.unit ? ` ${c.unit}` : ""}`))
          .child(div().id(`inc-${row.id}`).px(6).rounded(4).border_1().border_color(t.border).cursor_pointer().child("+")
            .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "change", item: row.id, value: Math.min(c.max ?? Infinity, c.value + (c.step ?? 1)) }); }));
      case "text": {
        const v = editing ? editing.draft ?? c.value : c.value;
        const shown = c.secret && !editing ? "•".repeat(Math.min(12, String(v ?? "").length)) : String(v ?? "");
        return div().id(`tx-${row.id}`).flex_none().min_w(160).max_w(320).px(8).h(26).flex().items_center().rounded(6).border_1()
          .border_color(editing ? t.accent : t.border).text_size(12.5).truncate().cursor_text().when(!!c.mono, (el) => el.font_family(R.e.mono))
          .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "action", act: "edit", value: row.id }); })
          .child(shown || (c.placeholder ?? ""));
      }
      case "keys":
        return h_flex().flex_none().gap(6).children((c.keys ?? []).map((ks, i) => R.keycaps(ks).id(`ks-${row.id}-${i}`)));
      case "multi":
        return h_flex().flex_wrap().gap(4).max_w(360).children((c.options ?? []).map((o) => {
          const on = (c.values ?? []).includes(o.value);
          return div().id(`mu-${row.id}-${o.value}`).px(8).h(22).flex().items_center().rounded(11).text_size(12).cursor_pointer()
            .border_1().border_color(on ? t.accent : t.border).text_color(on ? t.foreground : t.muted)
            .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "change", item: row.id, value: on ? c.values.filter((x) => x !== o.value) : [...(c.values ?? []), o.value] }); })
            .child(o.label);
        }));
      case "action":
        return div().id(`ac-${row.id}`).flex_none().px(10).h(26).flex().items_center().rounded(6).border_1().border_color(t.border).text_size(12.5).cursor_pointer()
          .on_click((_e, cx) => { cx.stop_propagation(); emit({ ev: "action", act: c.act ?? "click", value: row.id }); }).child(c.label);
      default:
        return div();
    }
  };
  const sections = v_flex().flex_1().min_w(0).p(18).gap(18).overflow_y_scroll()
    .when(!!p.lead, (el) => el.child(div().text_size(13).text_color(t.muted).child(p.lead)))
    .children((p.sections ?? []).map((sec) => v_flex().id(`psec-${sec.id}`).gap(2)
      .child(div().pb(4).text_size(12).font_semibold().text_color(t.muted).child(sec.title))
      .children((sec.rows ?? []).map((row) => {
        const focus = p.focus === row.id;
        return h_flex().id(`pr-${row.id}`).gap(14).items_center().px(10).py(8).rounded(8).min_w(0)
          .when(focus, (el) => el.bg(t.selected ?? t.hover))
          .when(!row.disabled, (el) => el.cursor_pointer().hover((s) => s.bg(focus ? t.selected ?? t.hover : t.hover))
            .on_click((e, cx) => emit({ ev: e.click_count >= 2 ? "activate" : "select", item: row.id })))
          .when(!!row.disabled, (el) => el.opacity(0.5).tooltip(row.disabled))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(h_flex().gap(6).items_center().child(div().text_size(13.5).child(row.label))
              .when(!!row.changed, (x) => x.child(div().w(6).h(6).rounded(3).bg(t.accent).tooltip(row.defaultLabel ? `Default: ${row.defaultLabel}` : "Changed"))))
            .when(!!row.hint, (x) => x.child(div().text_size(12).text_color(t.muted).child(row.hint)))
            .when(!!row.warning, (x) => x.child(div().text_size(12).text_color(R.tone("warning")).child(row.warning))))
          .child(control(row));
      }))));
  return v_flex().id(`pf-${n.id}`).size_full().min_w(0).bg(t.popover ?? t.surface).rounded(14).border_1().border_color(t.border).shadow_lg().overflow_hidden()
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .child(h_flex().gap(12).items_center().px(16).py(12).border_b(1).border_color(t.border)
      .child(div().flex_none().text_size(15).font_semibold().child(p.title ?? "Settings"))
      .child(div().w(1).h(24).bg(t.border))
      .child(search(R, { query: p.query ?? "", cursor: p.cursor ?? (p.query ? undefined : -1) }, "Search settings…"))
      .child(div().id(`pfx-${n.id}`).flex_none().px(8).h(26).flex().items_center().rounded(6).text_size(12).text_color(t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => emit({ ev: "action", act: "close" })).child("✕")))
    .child(h_flex().flex_1().min_h(0).items_stretch().child(pages).child(sections))
    .children(n.c.filter((c) => !c.p.hidden).map((c) => div().px(16).py(8).border_t(1).border_color(t.border).child(R.node(c))));
}
