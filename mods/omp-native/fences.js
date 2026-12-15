// Splits Markdown text into alternating prose and fenced code blocks (``` or ~~~)
// so code blocks can render with a header bar and Copy button while prose stays in TextView.

/**
 * Splits `text` into `{ kind: "md", text }` and `{ kind: "code", lang, text }` parts.
 * Returns `null` when there are no fenced code blocks (caller renders one TextView as before).
 * Unclosed fences (e.g. mid-stream) still emit a code part so the block does not jump on close.
 *
 * @param {string} text
 * @returns {Array<{ kind: "md", text: string } | { kind: "code", lang: string, text: string }> | null}
 */
export function splitFences(text) {
  if (!text || (!text.includes("```") && !text.includes("~~~"))) return null;
  const lines = text.split(/\r?\n/);
  const parts = [];
  let prose = [];
  let fence = null; // { ch, len, lang, lines }

  const flushProse = () => {
    const joined = prose.join("\n").trim();
    prose = [];
    if (joined) parts.push({ kind: "md", text: joined });
  };

  for (const line of lines) {
    if (!fence) {
      const m = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\n]*)$/.exec(line);
      // Backtick info strings cannot contain backticks (CommonMark §4.5); avoids matching inline ```foo```.
      if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
        flushProse();
        const lang = m[2].trim().split(/\s+/)[0] ?? "";
        fence = { ch: m[1][0], len: m[1].length, lang, lines: [] };
        continue;
      }
      prose.push(line);
    } else {
      const close = new RegExp(`^ {0,3}${fence.ch}{${fence.len},}[ \\t]*$`);
      if (close.test(line)) {
        parts.push({ kind: "code", lang: fence.lang, text: fence.lines.join("\n") });
        fence = null;
      } else {
        fence.lines.push(line);
      }
    }
  }

  if (fence) parts.push({ kind: "code", lang: fence.lang, text: fence.lines.join("\n") });
  else flushProse();

  return parts.some((p) => p.kind === "code") ? parts : null;
}
