import { expect, test } from "bun:test";
import { resolvePane, strayHosts } from "../mods/omp-native/panes.js";

const view = (pane, tab) => ({ pane, tab, mod: "omp-native", terminal: null });
const term = (pane, tab, terminal) => ({ pane, tab, terminal });
const host = (address, id, tab) => ({ address, name: `omp-native-${id}`, labels: { "omp-native": id, ...(tab ? { "herdr.tab": tab } : {}) } });

test("a copy finds its pane by its entry, then its host's tab, then the one pane nobody holds", () => {
  const panes = [view("pA", "tbA"), view("pB", "tbB"), term("pH", "tbB", "t9")];
  // Copies started in tabs that aren't shown must not take the shown tab's pane.
  expect(resolvePane("b", panes, [host("t9", "b", "tbB")], { a: "pA" })).toBe("pB");
  expect(resolvePane("a", panes, [], { a: "pA" })).toBe("pA");
  expect(resolvePane("c", panes, [], {})).toBe(null);
  expect(resolvePane("c", panes, [], { a: "pA" })).toBe("pB");
  // An entry for a pane that went is no claim.
  expect(resolvePane("c", panes, [], { a: "pA", old: "pGone" })).toBe("pB");
  // Several unclaimed panes: the one in the tab being drawn.
  const many = [view("pA", "tbA"), view("pB", "tbB"), view("pC", "tbC")];
  expect(resolvePane("n", many, [], {}, "tbC")).toBe("pC");
  expect(resolvePane("n", many, [], {})).toBe(null);
});

test("a host whose view pane was closed is ended; at a quit (panes kept) nothing is", () => {
  const panes = [view("pA", "tbA"), term("pHa", "tbA", "t1"), term("pHb", "tbB", "t2"), term("pZ", "tbB", "t3")];
  const terms = [host("t1", "a", "tbA"), host("t2", "b", "tbB")];
  expect(strayHosts(panes, terms, { a: "pA" }, {}, 0)).toEqual(["t2"]);
});

test("a host in no tab is ended once no pane has held its session for the grace time", () => {
  const panes = [view("pA", "tbA")];
  const seen = {};
  const terms = [host("t5", "lost"), host("t6", "a")];
  expect(strayHosts(panes, terms, { a: "pA" }, seen, 0, 1000)).toEqual([]);
  expect(strayHosts(panes, terms, { a: "pA" }, seen, 999, 1000)).toEqual([]);
  expect(strayHosts(panes, terms, { a: "pA" }, seen, 1000, 1000)).toEqual(["t5"]);
  // Held again (its view came up): the clock starts over.
  expect(strayHosts(panes, terms, { a: "pA", lost: "pA" }, seen, 2000, 1000)).toEqual([]);
  expect(strayHosts(panes, terms, { a: "pA" }, seen, 2500, 1000)).toEqual([]);
});

test("terminals that merely carry the label, or other programs, are left alone", () => {
  const panes = [term("pX", "tbX", "t7")];
  expect(strayHosts(panes, [{ address: "t7", name: "zsh", labels: { "omp-native": "a" } }], {}, {}, 0, 0)).toEqual([]);
});
