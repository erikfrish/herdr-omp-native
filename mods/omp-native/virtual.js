// Which transcript entries to draw. GPUI lays out every element it is given on every
// frame, so the view draws only the entries near the viewport and stands spacers of their
// known (or estimated) heights in for the rest.

/** How far beyond the viewport, above and below, entries are drawn (px). 1500 (as Zed's 2048)
 *  measured slower in the big session: more entries laid out on every frame. */
export const MARGIN = 600;

/** Entries measured out of sight per redraw (twice a second while any are left). */
export const MEASURE = 4;

/** Entries beyond the viewport mounted per frame while scrolling (each costs its layout). */
export const MOUNT_AHEAD = 3;

/**
 * The entries to draw for a scroll position. `heights`: each entry's height in px (measured,
 * or an estimate), in order; `offset`/`viewport`: the scroll area's position and visible
 * height, `pad` the space above the first entry. `follow`: the newest end is on screen.
 * `anchor`: an entry index that must be drawn (paging moves to it), near the top.
 * `above`/`below`: how far beyond the viewport to draw on each side (more where it scrolls).
 * `keep`: last frame's `{ from, to }` (same entries at those indices), kept while it still
 * covers the viewport and half the margins and isn't far more: an entry whose height settles
 * a frame after it is drawn would otherwise move the boundary back and forth, and the
 * entries at it would be mounted and dropped every frame (a flicker).
 * Returns `from`/`to` (half-open), the spacer heights `top` and `bottom`, and the scroll
 * offsets `[lo, hi]` within which this choice still covers the viewport and half the margin.
 */
export function windowOf(heights, { offset = 0, viewport = 0, pad = 0, follow = false, anchor = null, above = MARGIN, below = MARGIN, keep = null }) {
  const n = heights.length;
  if (!n) return { from: 0, to: 0, top: 0, bottom: 0, lo: 0, hi: Infinity };
  const starts = new Array(n);
  let y = pad;
  for (let i = 0; i < n; i++) {
    starts[i] = y;
    y += heights[i];
  }
  const end = y;
  let from;
  let to;
  const kept = keep && keep.from >= 0 && keep.from < keep.to && keep.to <= n ? keep : null;
  const spanOf = (f, t) => (t < n ? starts[t] : end) - starts[f];
  if (follow) {
    to = n;
    const covers = (f) => end - starts[f] >= viewport + above / 2 || f === 0;
    if (kept && covers(kept.from) && end - starts[kept.from] <= viewport + above * 6) from = kept.from;
    else {
      from = n - 1;
      while (from > 0 && end - starts[from] < viewport + above) from--;
    }
  } else if (anchor == null && kept && (kept.from === 0 || starts[kept.from] <= offset - above / 2)
    && (kept.to === n || starts[kept.to] >= offset + viewport + below / 2)
    && spanOf(kept.from, kept.to) <= viewport + 4 * (above + below)) {
    ({ from, to } = kept);
  } else {
    const at = anchor != null && anchor >= 0 && anchor < n ? Math.max(pad, starts[anchor] - viewport / 3) : offset;
    const lo = at - above;
    const hi = at + viewport + below;
    from = 0;
    while (from < n - 1 && starts[from] + heights[from] <= lo) from++;
    to = from;
    while (to < n && starts[to] < hi) to++;
    if (anchor != null && anchor >= 0 && anchor < n) {
      from = Math.min(from, anchor);
      to = Math.max(to, anchor + 1);
    }
  }
  const top = starts[from] - pad;
  const bottom = end - (to < n ? starts[to] : end);
  // Still enough while the viewport and half the margin stay inside the drawn span.
  const spanLo = starts[from];
  const spanHi = to < n ? starts[to] : end;
  const lo = from === 0 ? -Infinity : spanLo + above / 2;
  const hi = to === n ? Infinity : spanHi - viewport - below / 2;
  return { from, to, top, bottom, lo, hi };
}

/** The height an entry not measured yet is taken to have: the measured average (or
 *  `fallback` before anything is measured). */
export function guessOf(ids, measured, fallback = 160) {
  let sum = 0;
  let count = 0;
  for (const id of ids) {
    const h = measured.get(id);
    if (h != null) {
      sum += h;
      count++;
    }
  }
  return count ? sum / count : fallback;
}

/** Heights in px for `ids`: measured ones as they are, the rest `guess`. */
export function heightsOf(ids, measured, guess = guessOf(ids, measured)) {
  return ids.map((id) => measured.get(id) ?? guess);
}

/** Where a page key scrolls, from a scroll position: 85% of the viewport up or down, as an
 *  offset `y`, with `at` the entry there (it must be drawn). Pixel-exact, so an entry taller
 *  than the view pages through, not stuck on it. `tail`: room below the last entry.
 *  `null`: past the newest, back to following the end. */
export function pageTarget(heights, { offset = 0, viewport = 0, pad = 0, tail = 0, up }) {
  const n = heights.length;
  if (!n) return null;
  const step = viewport * 0.85;
  let total = pad;
  for (const h of heights) total += h;
  const max = Math.max(0, total + tail - viewport);
  const y = up ? Math.max(0, offset - step) : offset + step;
  if (!up && y >= max - 1) return null;
  let at = 0;
  let start = pad;
  for (let i = 0; i < n; i++) {
    if (start > y) break;
    at = i;
    start += heights[i];
  }
  return { y: Math.min(y, max), at };
}
