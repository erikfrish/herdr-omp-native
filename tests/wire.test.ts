import { expect, test } from "bun:test";
import { OutputParser, STRING_MAX } from "../mods/omp-native/wire.ts";

const texts = (msgs: { type: string; text?: string }[]) => msgs.filter((m) => m.type === "text").map((m) => m.text).join("");

test("a stray ESC _ gives way to the next escape, so the frame after it is parsed", () => {
  const p = new OutputParser();
  expect(texts(p.push("before\x1b_garbage"))).toBe("before");
  const out = p.push(" more\x1b_tsp;f;{}\x1b\\after");
  expect(out.some((m) => m.type === "tsp")).toBe(true);
  expect(texts(out)).toBe("after");
});

test("an unterminated sequence with no escape after it stops swallowing output past the limit", () => {
  const p = new OutputParser();
  p.push("\x1b]0;");
  const out = p.push(`${"y".repeat(STRING_MAX)}tail`);
  expect(texts(out).endsWith("tail")).toBe(true);
});

test("a long TSP frame split over many reads arrives whole", () => {
  const p = new OutputParser();
  const body = JSON.stringify({ sf: "s1", s: 1, ops: [["text", "x", "z".repeat(200000)]] });
  const seq = `\x1b_tsp;f;${body}\x1b\\`;
  const got = [];
  for (let i = 0; i < seq.length; i += 4096) got.push(...p.push(seq.slice(i, i + 4096)));
  const frames = got.filter((m) => m.type === "tsp");
  expect(frames).toHaveLength(1);
  expect(frames[0]).toMatchObject({ verb: "f", body });
});

test("a terminator split between reads still ends the sequence", () => {
  const p = new OutputParser();
  expect(p.push("\x1b]0;title\x1b")).toEqual([]);
  expect(p.push("\\rest")).toEqual([{ type: "title", text: "title" }, { type: "text", text: "rest" }]);
});
