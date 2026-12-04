import { expect, test } from "bun:test";
import { heightsOf, pageTarget, windowOf } from "../mods/omp-native/virtual.js";

const hs = Array(100).fill(100); // 100 entries of 100 px: 10 000 px of transcript

test("at the newest end only the entries within the viewport and the margin are drawn", () => {
  const w = windowOf(hs, { viewport: 800, follow: true });
  expect(w.to).toBe(100);
  expect(w.from).toBe(86); // 1400 px from the end
  expect(w.top).toBe(8600);
  expect(w.bottom).toBe(0);
  expect(w.hi).toBe(Infinity);
});

test("scrolled into the middle: the viewport plus a margin each side, spacers for the rest", () => {
  const w = windowOf(hs, { offset: 5000, viewport: 800 });
  expect([w.from, w.to]).toEqual([44, 64]); // 4400 … 6400 px
  expect(w.top + (w.to - w.from) * 100 + w.bottom).toBe(10000);
  // Scrolling within half a margin keeps this choice; further asks for another.
  expect(w.lo).toBeLessThanOrEqual(5000);
  expect(w.hi).toBeGreaterThanOrEqual(5000);
  expect(w.lo).toBe(4700);
  expect(w.hi).toBe(5300);
});

test("the top padding counts before the first entry", () => {
  const w = windowOf(hs, { offset: 0, viewport: 800, pad: 24 });
  expect(w.from).toBe(0);
  expect(w.top).toBe(0);
  expect(w.lo).toBe(-Infinity);
  expect(w.to).toBe(14);
});

test("a paging anchor is always drawn, near the top of the view", () => {
  const w = windowOf(hs, { offset: 9000, viewport: 800, anchor: 10 });
  expect(w.from).toBeLessThanOrEqual(10);
  expect(w.to).toBeGreaterThan(10);
  expect(w.to).toBeLessThan(30);
});

test("unmeasured entries take the average of the measured ones", () => {
  const m = new Map([["a", 100], ["c", 300]]);
  expect(heightsOf(["a", "b", "c"], m)).toEqual([100, 200, 300]);
  expect(heightsOf(["x"], new Map(), 160)).toEqual([160]);
});

test("scrolling up draws further ahead above than below", () => {
  const w = windowOf(hs, { offset: 5000, viewport: 800, above: 1600, below: 400 });
  expect([w.from, w.to]).toEqual([34, 62]); // 3400 … 6200 px
});

test("last frame's span is kept while it covers, so a settling height doesn't move the edge", () => {
  const a = windowOf(hs, { viewport: 800, follow: true });
  // The entry at the edge reports a little more on its next frame: the same span stays.
  const grown = hs.slice();
  grown[a.from] = 140;
  const b = windowOf(grown, { viewport: 800, follow: true, keep: a });
  expect([b.from, b.to]).toEqual([a.from, a.to]);
  // Scrolled well away, it no longer covers and a new span is chosen.
  const c = windowOf(hs, { offset: 2000, viewport: 800, keep: a });
  expect(c.from).toBeLessThan(a.from);
});

test("page keys move 85% of the viewport, to an offset, with the entry there", () => {
  // Viewport 1000 at 5000 (100 px entries): up to 4150, in entry 41; down to 5850, entry 58.
  expect(pageTarget(hs, { offset: 5000, viewport: 1000, up: true })).toEqual({ y: 4150, at: 41 });
  expect(pageTarget(hs, { offset: 5000, viewport: 1000, up: false })).toEqual({ y: 5850, at: 58 });
  expect(pageTarget(hs, { offset: 200, viewport: 1000, up: true })).toEqual({ y: 0, at: 0 });
  // A page down that reaches the newest end goes back to following it.
  expect(pageTarget(hs, { offset: 8500, viewport: 1000, up: false })).toBe(null);
});

test("page down moves through an entry taller than the view", () => {
  // One 5000 px entry between two short ones: each page lands inside it, further down.
  const tall = [100, 5000, 100];
  const a = pageTarget(tall, { offset: 0, viewport: 1000, up: false });
  const b = pageTarget(tall, { offset: a.y, viewport: 1000, up: false });
  expect([a, b]).toEqual([{ y: 850, at: 1 }, { y: 1700, at: 1 }]);
});
