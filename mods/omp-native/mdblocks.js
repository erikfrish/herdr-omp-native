// Markdown split into top-level blocks, so a streaming answer re-parses only its last block.

/**
 * `text` cut at blank lines outside fenced code: each block is whole (a paragraph, a list
 * with no blank line in it, a table, a fence). Joined back with "\n\n" they render as the
 * text does, but for lists and quotes whose items are separated by blank lines.
 */
export function mdBlocks(text) {
  const out = [];
  let cur = [];
  let fence = null;
  for (const line of String(text).split("\n")) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (m) {
      if (!fence) fence = m[1][0];
      else if (m[1][0] === fence) fence = null;
    }
    if (!fence && !m && line.trim() === "") {
      if (cur.length) out.push(cur.join("\n"));
      cur = [];
      continue;
    }
    cur.push(line);
  }
  if (cur.length) out.push(cur.join("\n"));
  return out;
}
