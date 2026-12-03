import { expect, test } from "bun:test";
import { diffEdit, reconcile } from "../mods/omp-native/draft.js";

test("an edit is the one replaced span between the old draft and the new", () => {
  expect(diffEdit("hello", "hello world")).toEqual({ from: 5, to: 5, text: " world" });
  expect(diffEdit("hello world", "hello")).toEqual({ from: 5, to: 11, text: "" });
  expect(diffEdit("say hi now", "say hello now")).toEqual({ from: 5, to: 6, text: "ello" });
  expect(diffEdit("aaa", "aaaa")).toEqual({ from: 3, to: 3, text: "a" });
  expect(diffEdit("abc", "")).toEqual({ from: 0, to: 3, text: "" });
  expect(diffEdit("привет", "приветик")).toEqual({ from: 6, to: 6, text: "ик" });
});

test("omp's echo of drafts typed ahead confirms them and leaves the text alone", () => {
  // Typed a, ab, abc; omp has seen up to "ab": nothing is written back over "abc".
  expect(reconcile("ab", ["a", "ab", "abc"], "abc")).toEqual({ ack: 2, write: false });
  expect(reconcile("abc", ["abc"], "abc")).toEqual({ ack: 1, write: false });
});

test("a draft omp changed itself (history, a completion, the clear after sending) is written", () => {
  expect(reconcile("", [], "say hi")).toEqual({ ack: 0, write: true });
  expect(reconcile("@src/main.js ", ["@src/m"], "@src/m")).toEqual({ ack: 1, write: true });
  expect(reconcile("same", [], "same")).toEqual({ ack: 0, write: false });
});
