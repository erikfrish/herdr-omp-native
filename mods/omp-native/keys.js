// Keys from Herdr (GPUI key events) as the bytes a terminal sends a program
// (xterm encoding; the host answers no kitty-keyboard query, so omp reads the
// legacy forms). null: not ours, leave it to Herdr.

const CSI = "\x1b[";
const ARROWS = { up: "A", down: "B", right: "C", left: "D", home: "H", end: "F" };
const TILDE = { insert: 2, delete: 3, pageup: 5, pagedown: 6 };
const F_SS3 = { f1: "P", f2: "Q", f3: "R", f4: "S" };
const F_TILDE = { f5: 15, f6: 17, f7: 18, f8: 19, f9: 20, f10: 21, f11: 23, f12: 24 };
const CTRL_PUNCT = { "[": "\x1b", "\\": "\x1c", "]": "\x1d", "^": "\x1e", "_": "\x1f", "/": "\x1f", "@": "\x00", "2": "\x00", "6": "\x1e", "-": "\x1f" };
/** ЙЦУКЕН letters → the QWERTY key they sit on (Ukrainian and Belarusian ones too): with
 *  Ctrl or Alt held a terminal sends the key's Latin chord, whatever the layout types. */
const CYRILLIC = Object.fromEntries([..."йцукенгшщзхъфывапролджэячсмитьбюё"].map((c, i) => [c, "qwertyuiop[]asdfghjkl;'zxcvbnm,.`"[i]])
  .concat([["і", "s"], ["ї", "]"], ["є", "'"], ["ў", "o"], ["ґ", "`"]]));

/** The key's name as chords see it: lower case, and on a Cyrillic layout with Ctrl or Alt
 *  held, the QWERTY letter of the same key (Ctrl+С is Ctrl+C). */
export function chordKey(e) {
  const key = String(e.key ?? "").toLowerCase();
  const m = e.modifiers ?? {};
  return (m.control || m.alt) && key in CYRILLIC ? CYRILLIC[key] : key;
}

/** xterm modifier parameter: 1 + shift + 2·alt + 4·ctrl. */
function modParam(m) {
  return 1 + (m.shift ? 1 : 0) + (m.alt ? 2 : 0) + (m.control ? 4 : 0);
}

/**
 * `kitty`: the program's kitty keyboard flags. With flag 1 (disambiguate) Esc and
 * modified keys become `CSI code ; mods u`, so Ctrl+Enter, Shift+Enter, Alt+letter and
 * Esc are distinct; cursor and function keys keep their xterm forms.
 */
export function keyBytes(e, kitty = 0) {
  const m = e.modifiers ?? {};
  const key = chordKey(e);
  const mapped = key !== String(e.key ?? "").toLowerCase();
  if (m.platform) return null; // Super/Cmd chords are the app's
  const mp = modParam(m);
  if (kitty & 1) {
    const k = kittyBytes(key, e.key_char, m, mp);
    if (k !== undefined) return k;
  }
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
  // Alt+letter on a Cyrillic layout is omp's Alt+P etc., not ESC and a Cyrillic letter.
  if (m.alt && mapped) return alt + (m.shift ? key.toUpperCase() : key);
  if (typeof ch === "string" && ch.length > 0) return alt + ch;
  if (m.alt && key.length === 1) return alt + (m.shift ? key.toUpperCase() : key);
  return null;
}

const KITTY_CODE = { escape: 27, enter: 13, tab: 9, backspace: 127, space: 32 };

/** The flag-1 kitty form of a key, or undefined to use the legacy one. */
function kittyBytes(key, ch, m, mp) {
  if (key === "escape") return mp > 1 ? `${CSI}27;${mp}u` : `${CSI}27u`;
  if (key in KITTY_CODE) {
    if (mp === 1) return undefined; // plain Enter, Tab, Backspace, Space stay as typed
    if (m.control && m.shift && key !== "enter" && key !== "tab") return null;
    return `${CSI}${KITTY_CODE[key]};${mp}u`;
  }
  if (!(m.control || m.alt)) return undefined; // text (Shift included) is sent as text
  if (key.length !== 1) return undefined; // cursor and function keys: xterm forms
  if (m.control && m.shift && /^[a-z]$/.test(key)) return null; // Herdr's chords
  return `${CSI}${key.codePointAt(0)};${mp}u`;
}

/** Text pasted as a terminal does with bracketed paste on. */
export function pasteBytes(text) {
  return `\x1b[200~${String(text).replace(/\x1b\[20[01]~/g, "")}\x1b[201~`;
}
