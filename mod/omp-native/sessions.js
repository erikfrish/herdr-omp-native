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

/** The session to resume for `file`: a subagent's transcript gives its session (an older
 *  host could have saved one), anything else is itself. */
export function sessionOf(root, file) {
  const base = root.replace(/\/+$/, "");
  if (!file.startsWith(`${base}/`) || !file.endsWith(".jsonl")) return file;
  const rest = file.slice(base.length + 1).split("/");
  return rest.length === 3 && rest.every((s) => s.length > 0) ? `${base}/${rest[0]}/${rest[1]}.jsonl` : file;
}
