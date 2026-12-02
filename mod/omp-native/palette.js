// ─── colours ────────────────────────────────────────────────────────────────
// Tern colours a surface from its own semantic palette, not the terminal's ANSI
// colours. Herdr themes can be monochrome (vantablack: every ANSI colour a grey,
// accent grey), which left every role white on black. The view keeps the theme's
// surfaces and text but takes accent and status colours from a palette of its own
// whenever the theme's are grey.

function rgb(hex) {
  const h = String(hex ?? "").replace("#", "");
  if (h.length < 6) return null;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
}

function hex([r, g, b]) {
  return `#${[r, g, b].map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** HSL saturation of a colour (0 for greys). */
function saturation(c) {
  const v = rgb(c);
  if (!v) return 0;
  const mx = Math.max(...v);
  const mn = Math.min(...v);
  const l = (mx + mn) / 2;
  return mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * l - 1));
}

function luminance(c) {
  const v = rgb(c);
  return v ? 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] : 0;
}

/** `a` mixed over `b` by `k` (0..1). */
export function mix(a, b, k) {
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return a;
  return hex(x.map((v, i) => v * k + y[i] * (1 - k)));
}

const PALETTE = {
  dark: { accent: "#6ea8fe", success: "#5fcf8e", warning: "#e8b55c", error: "#f2777a", info: "#6cc6ea", violet: "#b89cff" },
  light: { accent: "#2f6fd6", success: "#1e9a55", warning: "#b4761a", error: "#d23f45", info: "#1a8bbd", violet: "#7b55d6" },
};

/** The theme with readable semantic colours filled in. */
export function withPalette(theme) {
  if (theme.__omp) return theme;
  const t = { ...theme, __omp: true };
  const dark = luminance(t.background ?? "#000000") < 0.5;
  const p = PALETTE[dark ? "dark" : "light"];
  const fg = t.foreground ?? (dark ? "#e6e6e6" : "#1a1a1a");
  const bg = t.background ?? (dark ? "#000000" : "#ffffff");
  const grey = (c) => saturation(c) < 0.2;
  if (grey(t.accent)) {
    t.accent = p.accent;
    t.accent_foreground = dark ? "#0b1220" : "#ffffff";
  }
  const near = (a, b) => Math.abs(luminance(a) - luminance(b)) < 0.08;
  if (!t.muted || near(t.muted, fg)) t.muted = mix(fg, bg, 0.62);
  if (!t.dim || near(t.dim, fg) || near(t.dim, t.muted)) t.dim = mix(fg, bg, 0.42);
  t.success = p.success;
  t.warning = p.warning;
  t.error = p.error;
  t.info = p.info;
  t.violet = p.violet;
  if (grey(t.working)) t.working = t.accent;
  t.userBubble = mix(t.accent, bg, dark ? 0.16 : 0.1);
  // A grey ANSI palette (a monochrome theme) gets real hues for program output.
  const ansiGrey = [1, 2, 3, 4].every((i) => grey(t[`ansi${i}`]));
  if (ansiGrey) {
    const hues = [null, p.error, p.success, p.warning, p.accent, p.violet, p.info];
    for (let i = 1; i <= 6; i++) {
      t[`ansi${i}`] = hues[i];
      t[`ansi${i + 8}`] = mix(hues[i], "#ffffff", 0.8);
    }
  }
  return t;
}
