import { expect, test } from "bun:test";
import { splitFences } from "../mods/omp-native/fences.js";

test("returns null when markdown has no fenced code blocks", () => {
  expect(splitFences("plain text with `inline` and ```inline``` code")).toBeNull();
  expect(splitFences("")).toBeNull();
});

test("splits prose and fenced code blocks preserving language and body", () => {
  const md = "Intro\n\n```ts title=\"a.ts\"\nconst x = 1;\nconsole.log(x);\n```\n\nOutro";
  expect(splitFences(md)).toEqual([
    { kind: "md", text: "Intro" },
    { kind: "code", lang: "ts", text: "const x = 1;\nconsole.log(x);" },
    { kind: "md", text: "Outro" },
  ]);
});

test("handles nested shorter backticks inside a 4-backtick fence and tilde fences", () => {
  const md = "````md\n```js\na()\n```\n````\n~~~\nraw\n~~~";
  expect(splitFences(md)).toEqual([
    { kind: "code", lang: "md", text: "```js\na()\n```" },
    { kind: "code", lang: "", text: "raw" },
  ]);
});

test("emits an unclosed fence while streaming and normalises CRLF", () => {
  expect(splitFences("Hi\r\n```bash\r\necho 1\r\necho 2")).toEqual([
    { kind: "md", text: "Hi" },
    { kind: "code", lang: "bash", text: "echo 1\necho 2" },
  ]);
});
