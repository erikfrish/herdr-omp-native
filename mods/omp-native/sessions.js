// Which of omp's open files is its session. Sessions are `<root>/<cwd dir>/<name>.jsonl`;
// a session's subagents write `<root>/<cwd dir>/<session>/<agent>.jsonl` beside it, and
// resuming one of those would continue the subagent, not the session.

/** `file` is a session transcript directly in a cwd folder of the sessions `root`. */
export function isSessionFile(root, file) {
  const base = root.replace(/\/+$/, "");
  if (!file.startsWith(`${base}/`) || !file.endsWith(".jsonl")) return false;
  const rest = file.slice(base.length + 1).split("/");
  return rest.length === 2 && rest.every((s) => s.length > 0);
}

/** omp's folders under `root` for a cwd's sessions: the path below home (or from /) with
 *  "/" as "-". On Windows "\\" and the drive's ":" are "-" too, and a path outside home is
 *  between "--". */
export function sessionDirs(root, cwd, home) {
  const windows = /^[a-z]:[\\/]/i.test(cwd);
  const clean = (p) => (windows ? p.replaceAll("\\", "/") : p).replace(/\/+$/, "");
  const base = clean(root);
  const abs = clean(cwd) || "/";
  const h = clean(home);
  if (windows) {
    const below = `${abs}/`.toLowerCase().startsWith(`${h}/`.toLowerCase());
    return [`${base}/${below ? `-${abs.slice(h.length + 1).replace(/\//g, "-")}` : `--${abs.replace(/[/:]/g, "-")}--`}`];
  }
  const out = [];
  if (abs === h) out.push("-");
  else if (abs.startsWith(`${h}/`)) out.push(`-${abs.slice(h.length + 1).replace(/\//g, "-")}`);
  out.push(abs.replace(/\//g, "-"));
  return out.map((d) => `${base}/${d}`);
}

/** A session title for a tab or notification: no private-use (Nerd Font) glyphs, spaces
 *  collapsed, at most `max` characters; "" for none. */
export function cleanTitle(title, max = 80) {
  return String(title ?? "").replace(/[\u{e000}-\u{f8ff}\u{f0000}-\u{10ffff}]/gu, "").replace(/\s+/g, " ").trim().slice(0, max);
}
