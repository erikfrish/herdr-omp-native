// Pure helpers for TSP `chart` nodes: domains, heatmap levels, formatting and
// self-contained SVGs for line / area / donut / scatter (rendered via svgFile).

export function chartDomain(values, marks, minProp, maxProp) {
  const nums = [];
  for (const v of values) if (Number.isFinite(v)) nums.push(v);
  for (const m of marks ?? []) if (Number.isFinite(m?.value)) nums.push(m.value);
  const lo = Number.isFinite(minProp) ? minProp : Math.min(0, ...nums, 0);
  const hi = Number.isFinite(maxProp) ? maxProp : Math.max(...nums, 0);
  return { min: lo, max: hi, valid: Number.isFinite(lo) && Number.isFinite(hi) && hi > lo };
}

export function heatLevel(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return -1;
  if (v <= 0) return 0;
  if (v <= 0.25) return 1;
  if (v <= 0.5) return 2;
  if (v <= 0.75) return 3;
  return 4;
}

export function fmtChartNum(v, unit = "") {
  if (!Number.isFinite(v)) return "";
  const neg = v < 0 ? "−" : "";
  const a = Math.abs(v);
  const num = a >= 1e9 ? `${+(a / 1e9).toPrecision(3)}B`
    : a >= 1e6 ? `${+(a / 1e6).toPrecision(3)}M`
      : a >= 1e3 ? `${+(a / 1e3).toPrecision(3)}k`
        : `${+a.toPrecision(3)}`;
  if (!unit) return `${neg}${num}`;
  if (/^[$€£¥]$/.test(unit)) return `${neg}${unit}${num}`;
  if (/^[%×°]$/.test(unit)) return `${neg}${num}${unit}`;
  return `${neg}${num} ${unit}`;
}

export function chartSeries(p) {
  const raw = Array.isArray(p.series) ? p.series : [];
  const multi = raw.some((s) => s && typeof s === "object" && Array.isArray(s.values));
  if (multi) {
    return raw.filter((s) => Array.isArray(s?.values)).map((s) => ({
      label: s.label ?? "",
      token: s.token ?? null,
      values: s.values.map((v) => (typeof v === "number" ? { value: v } : (v && typeof v === "object" ? v : { value: null }))),
    }));
  }
  return [{
    label: "",
    token: p.token ?? null,
    values: raw.map((v) => (typeof v === "number" ? { value: v } : (v && typeof v === "object" ? v : { value: null }))),
  }];
}

const PALETTE = ["var(--accent)", "var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)", "var(--c6)"];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const colOf = (tok, i, fallback) => (tok ? `var(--${tok}, ${fallback})` : PALETTE[i % PALETTE.length]);

/** Builds a themed SVG string for line, area, donut or scatter charts. */
export function chartSvg(p, width = 560) {
  const kind = p.kind;
  const size = p.size === "sm" ? "sm" : p.size === "lg" ? "lg" : "md";
  const w = Math.max(160, Math.round(width));
  if (kind === "line" || kind === "area") {
    const h = size === "sm" ? 64 : size === "lg" ? 176 : 112;
    const list = chartSeries(p);
    const all = list.flatMap((s) => s.values.map((v) => v.value));
    const dom = chartDomain(all, p.marks, p.min, p.max);
    const count = Math.max(1, ...list.map((s) => s.values.length));
    const padX = 8; const padY = 8; const pw = w - padX * 2; const ph = h - padY * 2;
    const xAt = (i) => (count <= 1 ? padX + pw / 2 : padX + (i / (count - 1)) * pw);
    const yAt = (v) => (dom.valid ? padY + (1 - Math.max(0, Math.min(1, (v - dom.min) / (dom.max - dom.min)))) * ph : padY + ph);
    const parts = [];
    for (const frac of [0.25, 0.5, 0.75]) {
      const y = (padY + frac * ph).toFixed(1);
      parts.push(`<line x1="${padX}" y1="${y}" x2="${w - padX}" y2="${y}" stroke="var(--border)" stroke-opacity="0.45" stroke-width="1"/>`);
    }
    for (const mk of p.marks ?? []) {
      if (!Number.isFinite(mk?.value) || !dom.valid) continue;
      const y = yAt(mk.value).toFixed(1);
      parts.push(`<line x1="${padX}" y1="${y}" x2="${w - padX}" y2="${y}" stroke="var(--muted)" stroke-dasharray="4 3" stroke-width="1"/>`);
    }
    list.forEach((s, si) => {
      const c = colOf(s.token, si, "var(--accent)");
      let d = ""; let area = ""; let segStart = null; let lastPt = null;
      const closeArea = () => {
        if (segStart && lastPt && (kind === "area" || list.length === 1)) {
          area += ` L ${lastPt[0].toFixed(1)} ${(padY + ph).toFixed(1)} L ${segStart[0].toFixed(1)} ${(padY + ph).toFixed(1)} Z`;
        }
        segStart = null;
      };
      s.values.forEach((pt, i) => {
        if (!Number.isFinite(pt?.value)) { closeArea(); return; }
        const x = xAt(i); const y = yAt(pt.value);
        if (!segStart) { segStart = [x, y]; d += ` M ${x.toFixed(1)} ${y.toFixed(1)}`; area += ` M ${x.toFixed(1)} ${y.toFixed(1)}`; }
        else { d += ` L ${x.toFixed(1)} ${y.toFixed(1)}`; area += ` L ${x.toFixed(1)} ${y.toFixed(1)}`; }
        lastPt = [x, y];
      });
      closeArea();
      if (area) parts.push(`<path d="${area.trim()}" fill="${c}" fill-opacity="${kind === "area" ? "0.22" : "0.12"}"/>`);
      if (d) parts.push(`<path d="${d.trim()}" fill="none" stroke="${c}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`);
      if (lastPt) parts.push(`<circle cx="${lastPt[0].toFixed(1)}" cy="${lastPt[1].toFixed(1)}" r="3" fill="${c}"/>`);
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${parts.join("")}</svg>`;
  }
  if (kind === "donut") {
    const sz = size === "sm" ? 76 : size === "lg" ? 152 : 112;
    const cx = sz / 2; const cy = sz / 2; const r = sz * 0.38; const sw = Math.max(8, sz * 0.13);
    const circ = 2 * Math.PI * r;
    const items = (Array.isArray(p.series) ? p.series : []).map((v) => (typeof v === "number" ? { value: v } : v ?? {}));
    const tot = items.reduce((a, b) => a + (Number.isFinite(b.value) && b.value > 0 ? b.value : 0), 0);
    const parts = [`<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--border)" stroke-width="${sw}"/>`];
    let off = 0;
    items.forEach((it, i) => {
      if (!Number.isFinite(it.value) || it.value <= 0 || tot <= 0) return;
      const frac = it.value / tot;
      const len = Math.max(1, frac * circ - (items.length > 1 ? 2 : 0));
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${colOf(it.token, i, "var(--accent)")}" stroke-width="${sw}" stroke-dasharray="${len.toFixed(1)} ${circ.toFixed(1)}" stroke-dashoffset="${(-off).toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>`);
      off += frac * circ;
    });
    const center = typeof p.total === "string" ? p.total : fmtChartNum(tot, p.unit);
    parts.push(`<text x="${cx}" y="${cy + 4}" text-anchor="middle" font-size="${Math.round(sz * 0.14)}" fill="var(--fg)">${esc(center)}</text>`);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${sz}" height="${sz}" viewBox="0 0 ${sz} ${sz}">${parts.join("")}</svg>`;
  }
  if (kind === "scatter") {
    const h = size === "sm" ? 80 : size === "lg" ? 180 : 124;
    const pts = (Array.isArray(p.points) ? p.points : []).filter((pt) => Number.isFinite(pt?.x) && Number.isFinite(pt?.y) && (!p.xLog || pt.x > 0));
    if (!pts.length) return null;
    const xs = pts.map((pt) => (p.xLog ? Math.log10(pt.x) : pt.x));
    const ys = pts.map((pt) => pt.y);
    const x0 = Math.min(...xs); const x1 = Math.max(...xs); const y0 = Math.min(...ys); const y1 = Math.max(...ys);
    const pad = 16; const pw = w - pad * 2; const ph = h - pad * 2;
    const mx = (v) => (x1 === x0 ? pad + pw / 2 : pad + ((v - x0) / (x1 - x0)) * pw);
    const my = (v) => (y1 === y0 ? pad + ph / 2 : pad + (1 - (v - y0) / (y1 - y0)) * ph);
    const groups = new Map();
    const maxSz = Math.max(0, ...pts.map((pt) => (Number.isFinite(pt.size) && pt.size > 0 ? pt.size : 0)));
    const parts = [`<rect x="${pad}" y="${pad}" width="${pw}" height="${ph}" fill="none" stroke="var(--border)" stroke-opacity="0.4"/>`];
    pts.forEach((pt, i) => {
      const g = pt.group ?? "";
      if (!groups.has(g)) groups.set(g, groups.size);
      const c = colOf(pt.tone, groups.get(g), "var(--accent)");
      const r = maxSz > 0 && pt.size > 0 ? 3 + 5 * Math.sqrt(pt.size / maxSz) : 3.5;
      const cx = mx(xs[i]); const cy = my(ys[i]);
      parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${c}" fill-opacity="0.85"/>`);
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${parts.join("")}</svg>`;
  }
  return null;
}
