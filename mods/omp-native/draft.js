// How the native composer's text and omp's draft are kept the same (composer.js).

/** The change from `a` to `b` as one replacement: `[from, to)` of `a` becomes `text`. */
export function diffEdit(a, b) {
  let from = 0;
  const max = Math.min(a.length, b.length);
  while (from < max && a[from] === b[from]) from++;
  let ea = a.length;
  let eb = b.length;
  while (ea > from && eb > from && a[ea - 1] === b[eb - 1]) {
    ea--;
    eb--;
  }
  return { from, to: ea, text: b.slice(from, eb) };
}

/**
 * omp's draft `text` against the drafts sent and not yet seen back (`pending`, oldest
 * first) and the text area's `value`. `ack`: how many pending drafts this one confirms
 * (omp echoes them in order); `write`: omp changed the draft itself, so the text area
 * takes `text`.
 */
export function reconcile(text, pending, value) {
  const i = pending.indexOf(text);
  if (i >= 0) return { ack: i + 1, write: false };
  if (text === value) return { ack: pending.length, write: false };
  return { ack: pending.length, write: true };
}
