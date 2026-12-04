import { expect, test } from "bun:test";
import { mdBlocks } from "../mods/omp-native/mdblocks.js";

test("blocks are cut at blank lines", () => {
  expect(mdBlocks("# Title\n\nFirst para\nstill first.\n\n- a\n- b\n")).toEqual(["# Title", "First para\nstill first.", "- a\n- b"]);
});

test("a fenced block with blank lines inside stays whole, and so does an open one", () => {
  const t = "Before\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter";
  expect(mdBlocks(t)).toEqual(["Before", "```js\nconst a = 1;\n\nconst b = 2;\n```", "After"]);
  // Mid-stream: the fence has not closed yet.
  expect(mdBlocks("Intro\n\n~~~\nline\n\nmore")).toEqual(["Intro", "~~~\nline\n\nmore"]);
});

test("runs of blank lines make no empty blocks", () => {
  expect(mdBlocks("a\n\n\n\nb")).toEqual(["a", "b"]);
  expect(mdBlocks("")).toEqual([]);
});
