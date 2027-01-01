import { expect, test } from "bun:test";
import { TspDoc } from "../mods/omp-native/doc.js";
import { collectWorkChanges, diffStatOf, groupTranscript, mergeReplyThoughts, nodeText } from "../mods/omp-native/work.js";

function docOf(children) {
  const d = new TspDoc("sf1");
  d.applyOps([["add", "main", "sf1", null, { id: "main", k: "col", c: children }]]);
  return d.get("main").c;
}

test("groupTranscript folds consecutive tools and chains finished thoughts", () => {
  const items = docOf([
    { id: "u1", k: "card", p: { role: "omp.user" } },
    { id: "th1", k: "col", p: { role: "omp.assistant" }, c: [{ id: "s1", k: "section", p: { role: "omp.thinking", took: 1200 }, c: [{ id: "m1", k: "md", p: { text: "first" } }] }] },
    { id: "th2", k: "col", p: { role: "omp.assistant" }, c: [{ id: "s2", k: "section", p: { role: "omp.thinking", took: 800 }, c: [{ id: "m2", k: "md", p: { text: "second" } }] }] },
    { id: "t1", k: "tool", p: { name: "read", title: "Read", took: 400, at: 1000 } },
    { id: "n1", k: "row", p: { role: "omp.usage.turn" } },
    { id: "t2", k: "tool", p: { name: "edit", title: "Edit", took: 1500, at: 1500, meta: ["+12", "−4"] } },
    { id: "a1", k: "col", p: { role: "omp.assistant" }, c: [{ id: "ans", k: "md", p: { text: "Done" } }] },
  ]);
  const grouped = groupTranscript(items);
  expect(grouped.map((g) => g.kind)).toEqual(["node", "run", "node"]);
  const run = grouped[1];
  expect(run.steps.map((s) => s.kind)).toEqual(["thought", "tool", "tool"]);
  expect(run.steps[0].sections).toHaveLength(2);
  expect(run.steps[0].took).toBe(2000);
  expect(run.stat).toEqual({ added: 12, removed: 4 });
  expect(run.durationMs).toBe(2000);
  expect(run.running).toBe(false);
});

test("groupTranscript leaves a standalone thought reply unfolded and flags running tool", () => {
  const items = docOf([
    { id: "th1", k: "section", p: { role: "omp.thinking", took: 500 } },
    { id: "u2", k: "card", p: { role: "omp.user" } },
    { id: "t1", k: "tool", p: { name: "bash", status: "running" } },
  ]);
  const grouped = groupTranscript(items);
  expect(grouped.map((g) => g.kind)).toEqual(["node", "node", "run"]);
  expect(grouped[2].running).toBe(true);
});

test("mergeReplyThoughts chains adjacent finished thoughts inside an assistant reply", () => {
  const [reply] = docOf([
    { id: "a1", k: "col", p: { role: "omp.assistant" }, c: [
      { id: "s1", k: "section", p: { role: "omp.thinking", took: 1000 } },
      { id: "s2", k: "section", p: { role: "omp.thinking", took: 2500 } },
      { id: "m1", k: "md", p: { text: "Answer" } },
    ] },
  ]);
  const merged = mergeReplyThoughts(reply.c);
  expect(merged.map((m) => m.kind)).toEqual(["thoughts", "node"]);
  expect(merged[0].sections).toHaveLength(2);
  expect(merged[0].took).toBe(3500);
});

test("collectWorkChanges merges patches per path and falls back to tool diff stats", () => {
  const items = docOf([
    { id: "t1", k: "tool", p: { name: "edit", target: "src/a.js:10-20", targetKind: "path", meta: ["+2", "−1"] }, c: [
      { id: "d1", k: "diff", p: { path: "src/a.js", text: "@@ -1 +1 @@\n-old\n+new1\n+new2" } },
    ] },
    { id: "t2", k: "tool", p: { name: "edit", target: "src/a.js", targetKind: "path", meta: ["+1"] }, c: [
      { id: "d2", k: "diff", p: { path: "src/a.js", hunks: [{ oldStart: 9, newStart: 10, lines: ["+extra"] }] } },
    ] },
    { id: "t3", k: "tool", p: { name: "write", target: "src/b.js", targetKind: "path", meta: ["+5"] } },
  ]);
  const [run] = groupTranscript(items);
  expect(diffStatOf(items[0])).toEqual({ added: 2, removed: 1 });
  const files = collectWorkChanges(run);
  expect(files.map((f) => [f.path, f.change, f.added, f.removed])).toEqual([
    ["src/a.js", "M", 3, 1],
    ["src/b.js", "A", 5, 0],
  ]);
  expect(files[0].lines.some((l) => l === "+extra")).toBe(true);
});

test("nodeText joins what a thought shows and skips hidden nodes", () => {
  const [thought] = docOf([
    { id: "s1", k: "col", c: [
      { id: "m1", k: "md", p: { text: "first" } },
      { id: "m2", k: "text", p: { spans: ["sec", { t: "ond" }] } },
      { id: "m3", k: "md", p: { text: "secret", hidden: true } },
    ] },
  ]);
  expect(nodeText(thought)).toBe("first\nsecond");
});
