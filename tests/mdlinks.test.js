import { expect, test } from "bun:test";
import { formatQuote, isShellLang, linkifyMarkdown, parseFileRef, shellProgram } from "../mods/omp-native/mdlinks.js";

test("parseFileRef recognizes relative, home, absolute and path:line references", () => {
  expect(parseFileRef("src/foo.ts:42")).toEqual({ path: "src/foo.ts", line: 42, endLine: null });
  expect(parseFileRef("src/foo.ts:10-25")).toEqual({ path: "src/foo.ts", line: 10, endLine: 25 });
  expect(parseFileRef("/etc/hosts")).toEqual({ path: "/etc/hosts", line: null, endLine: null });
  expect(parseFileRef("~/notes.md:3")).toEqual({ path: "~/notes.md", line: 3, endLine: null });
  expect(parseFileRef("main.js:12")).toEqual({ path: "main.js", line: 12, endLine: null });
  expect(parseFileRef("https://example.com/a.js")).toBeNull();
  expect(parseFileRef("1.2.3")).toBeNull();
  expect(parseFileRef("plainIdentifier")).toBeNull();
});

test("linkifyMarkdown turns file refs into omp-file and inline code into omp-copy without touching existing links", () => {
  const out = linkifyMarkdown("See `src/app.ts:18`, run `bun test`, and [`keep`](https://x.test).");
  expect(out).toBe("See [`src/app.ts:18`](omp-file://src%2Fapp.ts:18), run [`bun test`](omp-copy://bun%20test), and [`keep`](https://x.test).");
});

test("formatQuote prefixes every line and appends a blank line", () => {
  expect(formatQuote("line 1\n\nline 2\n")).toBe("> line 1\n>\n> line 2\n\n");
  expect(formatQuote("   ")).toBe("");
});

test("shellProgram matches runnable shell fence languages", () => {
  expect(isShellLang("bash")).toBe(true);
  expect(isShellLang("SH")).toBe(true);
  expect(isShellLang("python")).toBe(false);
  expect(shellProgram("shell")).toBe("sh");
  expect(shellProgram("zsh")).toBe("zsh");
  expect(shellProgram("js")).toBeNull();
});
