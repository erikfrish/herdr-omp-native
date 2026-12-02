// Keys from Herdr (GPUI key events) as the bytes a terminal sends a program
// (xterm encoding; the host answers no kitty-keyboard query, so omp reads the
// legacy forms). null: not ours, leave it to Herdr.

const CSI = "\x1b[";
const ARROWS = { up: "A", down: "B", right: "C", left: "D", home: "H", end: "F" };
const TILDE = { insert: 2, delete: 3, pageup: 5, pagedown: 6 };
const F_SS3 = { f1: "P", f2: "Q", f3: "R", f4: "S" };
const F_TILDE = { f5: 15, f6: 17, f7: 18, f8: 19, f9: 20, f10: 21, f11: 23, f12: 24 };
const CTRL_PUNCT = { "[": "\x1b", "\\": "\x1c", "]": "\x1d", "^": "\x1e", "_": "\x1f", "/": "\x1f", "@": "\x00", "2": "\x00", "6": "\x1e", "-": "\x1f" };

/** xterm modifier parameter: 1 + shift + 2·alt + 4·ctrl. */
function modParam(m) {
  return 1 + (m.shift ? 1 : 0) + (m.alt ? 2 : 0) + (m.control ? 4 : 0);
}

export function keyBytes(e) {
  const m = e.modifiers ?? {};
  const key = String(e.key ?? "").toLowerCase();
  if (m.platform) return null; // Super/Cmd chords are the app's
  const mp = modParam(m);
  if (key in ARROWS) {
    const f = ARROWS[key];
    return mp > 1 ? `${CSI}1;${mp}${f}` : `${CSI}${f}`;
  }
  if (key in TILDE) return mp > 1 ? `${CSI}${TILDE[key]};${mp}~` : `${CSI}${TILDE[key]}~`;
  if (key in F_SS3) return mp > 1 ? `${CSI}1;${mp}${F_SS3[key]}` : `\x1bO${F_SS3[key]}`;
  if (key in F_TILDE) return mp > 1 ? `${CSI}${F_TILDE[key]};${mp}~` : `${CSI}${F_TILDE[key]}~`;
  const alt = m.alt ? "\x1b" : "";
  switch (key) {
    case "enter":
      // omp binds shift+enter and ctrl+j to a new line; ctrl+j is the legacy form.
      if (m.shift || m.control) return `${alt}\n`;
      return `${alt}\r`;
    case "tab":
      if (m.shift) return `${CSI}Z`;
      return m.control ? null : `${alt}\t`;
    case "escape":
      return "\x1b";
    case "backspace":
      return m.control ? `${alt}\x08` : `${alt}\x7f`;
    case "space":
      if (m.control) return `${alt}\x00`;
      return `${alt} `;
  }
  if (m.control) {
    if (m.shift && /^[a-z]$/.test(key)) return null; // ctrl+shift+letter: Herdr's (copy, paste, tabs)
    if (/^[a-z]$/.test(key)) return alt + String.fromCharCode(key.charCodeAt(0) - 96);
    if (key in CTRL_PUNCT) return alt + CTRL_PUNCT[key];
    return null;
  }
  const ch = e.key_char;
  if (typeof ch === "string" && ch.length > 0) return alt + ch;
  if (m.alt && key.length === 1) return alt + (m.shift ? key.toUpperCase() : key);
  return null;
}

/** Text pasted as a terminal does with bracketed paste on. */
export function pasteBytes(text) {
  return `\x1b[200~${String(text).replace(/\x1b\[20[01]~/g, "")}\x1b[201~`;
}
