// ANSI text (SGR colors, OSC 8 links, \r and \b) as lines of styled runs, for
// the `ansi` and `rows` kinds. Cursor movement other than \r and \b is dropped.

/** xterm 256-colour palette entry 16..255 as #rrggbb. */
function xterm256(n) {
  if (n >= 232) {
    const v = (8 + (n - 232) * 10).toString(16).padStart(2, "0");
    return `#${v}${v}${v}`;
  }
  const i = n - 16;
  const c = [Math.floor(i / 36), Math.floor(i / 6) % 6, i % 6].map((x) => (x ? 55 + x * 40 : 0).toString(16).padStart(2, "0"));
  return `#${c.join("")}`;
}

/** A colour as `{ansi: 0..15}` or `{hex}`. */
function sgrColor(params, i) {
  const mode = params[i + 1];
  if (mode === 5) {
    const n = params[i + 2] ?? 0;
    return { c: n < 16 ? { ansi: n } : { hex: xterm256(n) }, used: 2 };
  }
  if (mode === 2) {
    const [r, g, b] = [params[i + 2] ?? 0, params[i + 3] ?? 0, params[i + 4] ?? 0];
    return { c: { hex: `#${[r, g, b].map((x) => Math.max(0, Math.min(255, x)).toString(16).padStart(2, "0")).join("")}` }, used: 4 };
  }
  return { c: null, used: 0 };
}

function applySgr(style, params) {
  const s = { ...style };
  if (params.length === 0) params = [0];
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (p === 0) {
      for (const k of Object.keys(s)) delete s[k];
    } else if (p === 1) s.bold = true;
    else if (p === 2) s.dim = true;
    else if (p === 3) s.italic = true;
    else if (p === 4) s.underline = true;
    else if (p === 7) s.inverse = true;
    else if (p === 9) s.strike = true;
    else if (p === 22) {
      delete s.bold;
      delete s.dim;
    } else if (p === 23) delete s.italic;
    else if (p === 24) delete s.underline;
    else if (p === 27) delete s.inverse;
    else if (p === 29) delete s.strike;
    else if (p >= 30 && p <= 37) s.fg = { ansi: p - 30 };
    else if (p >= 90 && p <= 97) s.fg = { ansi: p - 90 + 8 };
    else if (p >= 40 && p <= 47) s.bg = { ansi: p - 40 };
    else if (p >= 100 && p <= 107) s.bg = { ansi: p - 100 + 8 };
    else if (p === 39) delete s.fg;
    else if (p === 49) delete s.bg;
    else if (p === 38 || p === 48) {
      const { c, used } = sgrColor(params, i);
      if (c) s[p === 38 ? "fg" : "bg"] = c;
      i += used;
    }
  }
  return s;
}

const sameStyle = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Lines of runs: `[[{text, style}]]`. A run's style has fg/bg ({ansi}|{hex}),
 * bold, dim, italic, underline, inverse, strike, href.
 */
export function parseAnsi(input) {
  const lines = [];
  let cells = []; // the current line as [char, style] pairs, so \r and \b can overwrite
  let col = 0;
  let style = {};
  const endLine = () => {
    lines.push(toRuns(cells));
    cells = [];
    col = 0;
  };
  const s = String(input ?? "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\x1b") {
      const next = s[i + 1];
      if (next === "[") {
        let j = i + 2;
        while (j < s.length && /[0-9;:?<=>]/.test(s[j])) j++;
        const final = s[j];
        if (final === "m") {
          const params = s.slice(i + 2, j).split(/[;:]/).filter((x) => x !== "").map(Number);
          style = applySgr(style, params);
        } else if (final === "K") {
          cells.length = col;
        }
        i = j;
      } else if (next === "]") {
        // OSC: OSC 8 links set href; others are dropped.
        let j = i + 2;
        let end = -1;
        let term = 0;
        for (; j < s.length; j++) {
          if (s[j] === "\x07") {
            end = j;
            term = 1;
            break;
          }
          if (s[j] === "\x1b") {
            if (s[j + 1] === "\\") {
              end = j;
              term = 2;
            }
            // Any other escape cancels the OSC, as in a terminal.
            break;
          }
        }
        if (end < 0) {
          // Cancelled: go on at that escape. Never terminated: the rest is its body, unseen.
          i = j - 1;
          continue;
        }
        const body = s.slice(i + 2, end);
        if (body.startsWith("8;")) {
          const url = body.slice(body.indexOf(";", 2) + 1);
          style = { ...style };
          if (url) style.href = url;
          else delete style.href;
        }
        i = end + term - 1;
      } else {
        // ESC with an intermediate byte takes one more (`ESC ( B` from `tput sgr0`); others are two bytes.
        i += next !== undefined && next >= " " && next <= "/" ? 2 : 1;
      }
      continue;
    }
    if (ch === "\n") {
      endLine();
      continue;
    }
    if (ch === "\r") {
      if (s[i + 1] === "\n") continue;
      col = 0;
      continue;
    }
    if (ch === "\b") {
      col = Math.max(0, col - 1);
      continue;
    }
    if (ch === "\t") {
      const n = 8 - (col % 8);
      for (let k = 0; k < n; k++) cells[col++] = [" ", style];
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) continue;
    cells[col++] = [ch, style];
  }
  if (cells.length || lines.length === 0) endLine();
  // A trailing newline leaves an empty last line: drop it.
  if (lines.length > 1 && lines[lines.length - 1].length === 0 && /\n$/.test(s)) lines.pop();
  return lines;
}

function toRuns(cells) {
  const runs = [];
  for (let i = 0; i < cells.length; i++) {
    const [ch, st] = cells[i] ?? [" ", {}];
    const last = runs[runs.length - 1];
    if (last && (last.style === st || sameStyle(last.style, st))) last.text += ch;
    else runs.push({ text: ch, style: st });
  }
  return runs;
}

/** Text without escapes (for copying). */
export function stripAnsi(s) {
  return parseAnsi(s).map((l) => l.map((r) => r.text).join("")).join("\n");
}

/** Parsed ANSI text per node: a running tool's card redraws twice a second and its output
 *  grows by appends, so the same text is parsed once, and text that grew past a line end
 *  only parses what was added. Oldest entries go past ANSI_MAX. */
const ANSI = new Map();
const ANSI_MAX = 400;
export function ansiOf(id, text) {
  const old = ANSI.get(id);
  if (old && old.text === text) return old.lines;
  let lines;
  if (old && old.text.endsWith("\n") && text.startsWith(old.text)) {
    const more = parseAnsi(text.slice(old.text.length));
    lines = more.length === 1 && more[0].length === 0 ? old.lines : [...old.lines, ...more];
  } else lines = parseAnsi(text);
  ANSI.delete(id);
  ANSI.set(id, { text, lines });
  if (ANSI.size > ANSI_MAX) ANSI.delete(ANSI.keys().next().value);
  return lines;
}
