// What omp shows of its context and model in the composer, as the labels Herdr's
// Agents list reads (omp-agents' context badge): omp.ctx=<tokens>/<window>/<percent>,
// omp.model=<name>. Pure, so `bun test` covers it; the host labels its terminal.

/** "1M" → 1000000, "272K" → 272000, "128k" → 128000; anything else → null. */
export function parseTokens(s) {
  const m = /^\s*([\d.]+)\s*([kKmM]?)\s*$/.exec(String(s ?? ""));
  if (!m) return null;
  const n = Number(m[1]) * (m[2] === "" ? 1 : /m/i.test(m[2]) ? 1e6 : 1e3);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function spansText(p) {
  if (typeof p?.text === "string") return p.text;
  return Array.isArray(p?.spans) ? p.spans.map((s) => s?.t ?? "").join("") : "";
}

/**
 * From a surface document: the composer's context meter (`omp.composer.context`:
 * `value` 0..1 of `total`) and the composer's model name (the `name` child of
 * `omp.composer.model`). → { "omp.ctx": "…", "omp.model": "…" } with what is known.
 */
export function contextLabels(doc) {
  const out = {};
  for (const n of doc.index.values()) {
    const role = n.p?.role;
    if (role === "omp.composer.context" && n.k === "meter") {
      const window = parseTokens(n.p.total);
      const v = Number(n.p.value);
      if (window && Number.isFinite(v) && v >= 0) out["omp.ctx"] = `${Math.round(v * window)}/${window}/${Math.round(v * 100)}`;
    } else if (role === "omp.composer.model") {
      const name = (n.c ?? []).find((c) => String(c.id).endsWith("/name"));
      const text = name ? spansText(name.p).trim() : "";
      if (text) out["omp.model"] = text;
    }
  }
  return out;
}
