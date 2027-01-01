// Pure helpers for interactive Markdown in omp-native:
// - clickable file paths (`src/foo.ts:42`) and copyable inline code spans
// - Reply with Selection blockquote formatting
// - runnable shell fence language detection

const FILE_REF = /^(?:(?:~|\.{1,2})?\/[\w./-]+|[\w.-]+\/[\w./-]+|[\w-]+\.[A-Za-z0-9]{1,8}(?=:\d))(?::(\d+)(?:-(\d+))?)?$/;
const SHELL_LANGS = new Set(["sh", "shell", "bash", "zsh"]);

export function isShellLang(lang) {
  return SHELL_LANGS.has(String(lang ?? "").trim().toLowerCase());
}

export function shellProgram(lang) {
  const l = String(lang ?? "").trim().toLowerCase();
  if (l === "bash") return "bash";
  if (l === "zsh") return "zsh";
  if (l === "sh" || l === "shell") return "sh";
  return null;
}

/** Parses a file reference like `src/foo.ts:42` or `/abs/a.js:10-20`, or returns null. */
export function parseFileRef(raw) {
  const s = String(raw ?? "").trim();
  if (!s || s.includes("://") || s.length > 260) return null;
  const m = FILE_REF.exec(s);
  if (!m) return null;
  const colon = s.search(/:\d+(?:-\d+)?$/);
  const file = colon >= 0 ? s.slice(0, colon) : s;
  // Reject bare version-like strings (e.g. 1.2.3) or trailing slash dirs.
  if (file.endsWith("/") || /^\d+(?:\.\d+)+$/.test(file)) return null;
  const line = m[1] ? Number(m[1]) : null;
  const endLine = m[2] ? Number(m[2]) : null;
  return { path: file, line, endLine };
}

/**
 * Rewrites inline code spans in a prose Markdown chunk (already split outside fenced blocks)
 * into clickable links handled by `open(url)`:
 *   - file path / `path:line` -> `omp-file://...`
 *   - other inline code       -> `omp-copy://...`
 * Inline code already inside `[...](...)` markdown links is left untouched.
 */
export function linkifyMarkdown(src) {
  if (!src || !src.includes("`")) return src;
  let out = "";
  let i = 0;
  let inLinkLabel = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length) {
      out += src.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === "[") { inLinkLabel++; out += ch; i++; continue; }
    if (ch === "]" && inLinkLabel > 0) { inLinkLabel--; out += ch; i++; continue; }
    if (ch === "`") {
      let ticks = 0;
      while (i + ticks < src.length && src[i + ticks] === "`") ticks++;
      const delim = "`".repeat(ticks);
      const end = src.indexOf(delim, i + ticks);
      if (end < 0) { out += src.slice(i); break; }
      const rawSpan = src.slice(i, end + ticks);
      const inner = src.slice(i + ticks, end);
      const trimmed = inner.trim();
      // Skip spans already inside a markdown link `[...](...)`, empty spans, or multiline spans.
      if (inLinkLabel > 0 || !trimmed || inner.includes("\n") || trimmed.length > 512) {
        out += rawSpan;
      } else {
        const ref = parseFileRef(trimmed);
        const href = ref
          ? `omp-file://${encodeURIComponent(ref.path)}${ref.line ? `:${ref.line}` : ""}`
          : `omp-copy://${encodeURIComponent(trimmed)}`;
        out += `[${rawSpan}](${href})`;
      }
      i = end + ticks;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Formats a transcript selection as a Markdown blockquote for the composer. */
export function formatQuote(selection) {
  const clean = String(selection ?? "").replace(/\r\n/g, "\n").trim();
  if (!clean) return "";
  return `${clean.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n")}\n\n`;
}
