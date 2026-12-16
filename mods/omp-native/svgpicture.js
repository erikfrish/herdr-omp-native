// ```svg fences in an answer (split out by fences.js), themed and sized so the view can
// draw them as pictures.

/** The answer's colour variables, as the reader's theme names them. */
const VARS = {
  fg: "foreground", muted: "muted", border: "border", surface: "surface", accent: "accent",
  success: "ansi2", warning: "ansi3", error: "ansi1",
  c1: "ansi4", c2: "ansi2", c3: "ansi3", c4: "ansi5", c5: "ansi6", c6: "ansi1",
};

/** The svg with `var(--name[, fallback])` and `currentColor` replaced by theme colours: the
 *  svg renderer knows neither. */
export function themedSvg(src, t) {
  const fg = t.foreground ?? "#cccccc";
  return src
    .replace(/var\(\s*--([a-z0-9-]+)\s*(?:,\s*([^()]*))?\)/gi, (_m, name, fallback) => t[VARS[name]] ?? fallback?.trim() ?? fg)
    .replace(/currentColor/g, fg);
}

/** The picture's size in px: its width/height, else its viewBox. Null when it states neither,
 *  or while it is incomplete (still streaming, no closing `</svg>`). */
export function svgSize(src) {
  if (!/<\/svg>\s*$/i.test(src)) return null;
  const root = /<svg\b[^>]*>/i.exec(src)?.[0];
  if (!root) return null;
  const attr = (name) => new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`, "i").exec(root)?.[1];
  const box = /\sviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i.exec(root);
  const w = Number(attr("width") ?? box?.[1]);
  const h = Number(attr("height") ?? box?.[2]);
  return w > 0 && h > 0 ? { w, h } : null;
}

/** A 53-bit hash of the text as hex, for content-addressed file names. */
export function hashText(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}
