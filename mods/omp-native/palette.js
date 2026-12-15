// ─── colours ────────────────────────────────────────────────────────────────
// Colours come from omp's own theme (the host reads the theme omp's config names),
// as Tern resolves every token from it, never from the terminal's ANSI colours. The
// neutral scale (secondary text, rings, fills) is derived from the foreground over the
// pane's background. Without an omp theme, a fixed fallback palette stands in.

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

/** A background dark enough that text on it is light. */
export function isDark(bg) {
  return luminance(bg) < 0.5;
}

/** `a` mixed over `b` by `k` (0..1). */
export function mix(a, b, k) {
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return a;
  return hex(x.map((v, i) => v * k + y[i] * (1 - k)));
}

/** WCAG contrast ratio of two colours (1..21). */
export function contrast(a, b) {
  const lin = (v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const rel = (c) => {
    const v = rgb(c);
    return v ? 0.2126 * lin(v[0]) + 0.7152 * lin(v[1]) + 0.0722 * lin(v[2]) : 0;
  };
  const [x, y] = [rel(a), rel(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Higher-contrast text colour (#0b0d12 or #ffffff) on a filled background. */
export function onColor(bg) {
  return contrast("#0b0d12", bg) >= contrast("#ffffff", bg) ? "#0b0d12" : "#ffffff";
}

/** Ensures `c` meets `min` contrast against `bg` by nudging it toward `fg` (binary search). */
function ensureContrast(c, fg, bg, min) {
  if (c && rgb(c) && contrast(c, bg) >= min) return c;
  const base = c && rgb(c) ? c : bg;
  if (contrast(fg, bg) < min) return fg;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 8; i++) {
    const mid = (lo + hi) / 2;
    if (contrast(mix(fg, base, mid), bg) >= min) hi = mid;
    else lo = mid;
  }
  return mix(fg, base, hi);
}

/** Used when no omp theme is known. Every light colour clears WCAG AA (4.5:1) on #f5f5f7. */
const FALLBACK = {
  dark: { accent: "#5a8cff", success: "#3ecf8e", warning: "#f5a524", error: "#ff6166", info: "#35c7e6", violet: "#b89cff", number: "#f5b54a" },
  light: { accent: "#1d4ed8", success: "#15803d", warning: "#a16207", error: "#c81e1e", info: "#0e7490", violet: "#6d28d9", number: "#9a3412" },
};

/**
 * The Herdr theme with omp's semantic colours on it. `omp` is `{dark, light}` of
 * `{name, colors}` as the host sends them; the one matching the pane's appearance applies.
 * `t.omp` keeps every omp token for span tokens that name one (statusLineGitDirty, …).
 */
export function withPalette(theme, omp) {
  if (theme.__omp) return theme;
  const t = { ...theme, __omp: true };
  const bg = t.background ?? "#000000";
  const dark = luminance(bg) < 0.5;
  const tokens = (dark ? omp?.dark : omp?.light)?.colors ?? null;
  const f = FALLBACK[dark ? "dark" : "light"];
  const pick = (name, fallback) => (tokens?.[name] && rgb(tokens[name]) ? tokens[name] : fallback);
  const fg = pick("text", t.foreground ?? (dark ? "#ededed" : "#1b1c20"));
  t.foreground = fg;
  const greyAccent = saturation(t.accent) < 0.2;
  t.accent = pick("accent", greyAccent ? f.accent : t.accent);
  t.accent_foreground = onColor(t.accent);
  // Primary CTA solid fill follows accent so monochrome themes never draw a grey "disabled" primary button.
  if (saturation(t.solid) < 0.2) {
    t.solid = t.accent;
    t.solid_foreground = t.accent_foreground;
  } else {
    t.solid_foreground = onColor(t.solid);
  }
  t.success = pick("success", f.success);
  t.warning = pick("warning", f.warning);
  t.error = pick("error", f.error);
  t.info = pick("syntaxType", f.info);
  t.violet = pick("syntaxKeyword", f.violet);
  t.number = pick("syntaxNumber", f.number);
  t.string = pick("syntaxString", t.success);
  t.comment = pick("syntaxComment", null);
  t.fn = pick("syntaxFunction", t.accent);
  t.diffAdd = pick("toolDiffAdded", t.success);
  t.diffDel = pick("toolDiffRemoved", t.error);
  t.heading = pick("mdHeading", t.accent);
  t.codeInline = pick("mdCode", t.success);
  t.thinking = pick("thinkingText", null);
  // Surface fills & hairline rings: tuned so OLED black and crisp white keep readable separation.
  t.line1 = mix(fg, bg, dark ? 0.07 : 0.05);
  t.line2 = mix(fg, bg, dark ? 0.11 : 0.09);
  t.line3 = mix(fg, bg, dark ? 0.17 : 0.15);
  t.line4 = mix(fg, bg, dark ? 0.30 : 0.28);
  t.codeFill = mix(fg, bg, dark ? 0.05 : 0.035);
  t.raisedFill = mix(fg, bg, dark ? 0.075 : 0.05);
  t.sheetBg = mix(fg, bg, dark ? 0.055 : 0.02);
  t.scrim = dark ? "#00000088" : "#00000040";
  // The neutral text scale: every text tier clears WCAG AA over surfaces; `faint` is for
  // decorative guides/ticks only.
  t.secondary = ensureContrast(mix(fg, bg, 0.76), fg, t.raisedFill, 7.0);
  const near = (a, b) => !a || Math.abs(luminance(a) - luminance(b)) < 0.08;
  const rawMuted = pick("muted", near(t.muted, fg) ? mix(fg, bg, dark ? 0.65 : 0.68) : t.muted);
  t.muted = ensureContrast(near(rawMuted, fg) ? mix(fg, bg, dark ? 0.65 : 0.68) : rawMuted, fg, t.raisedFill, 5.2);
  const rawDim = pick("dim", near(t.dim, fg) || near(t.dim, t.muted) ? mix(fg, bg, dark ? 0.56 : 0.62) : t.dim);
  t.dim = ensureContrast(near(rawDim, fg) ? mix(fg, bg, dark ? 0.56 : 0.62) : rawDim, fg, t.raisedFill, 4.5);
  t.faint = mix(fg, bg, 0.42);
  t.thinking = t.thinking ?? t.muted;
  t.comment = t.comment ?? t.muted;
  t.border = t.line3;
  t.hover = t.line1;
  t.selected = t.line2;
  t.selection = mix(t.accent, bg, dark ? 0.34 : 0.22);
  t.userBubble = t.line2;
  if (saturation(t.working) < 0.2) t.working = t.accent;
  // A grey ANSI palette (a monochrome theme) gets real hues for program output.
  if ([1, 2, 3, 4].every((i) => saturation(t[`ansi${i}`]) < 0.2)) {
    const hues = [null, t.error, t.success, t.warning, t.accent, t.violet, t.info];
    const brightTarget = dark ? "#ffffff" : "#000000";
    for (let i = 1; i <= 6; i++) {
      t[`ansi${i}`] = hues[i];
      t[`ansi${i + 8}`] = mix(hues[i], brightTarget, 0.8);
    }
  }
  t.omp = tokens ?? {};
  return t;
}
