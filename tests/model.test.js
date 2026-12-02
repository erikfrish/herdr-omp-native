import { describe, expect, test } from "bun:test";
import { TspDoc, mergeProps, pickerRows } from "../mods/omp-native/doc.js";
import { keyBytes, pasteBytes } from "../mods/omp-native/keys.js";
import { ansiOf, parseAnsi, stripAnsi } from "../mods/omp-native/ansi.js";


const regions = (doc) => doc.applyOps([
  ["add", "main", "s1", null, { id: "main", k: "col" }],
  ["add", "dock", "s1", null, { id: "dock", k: "col" }],
]);

describe("TspDoc", () => {
  test("applies add/set/text/splice/move/del as the spec describes", () => {
    const doc = new TspDoc("s1");
    expect(regions(doc)).toEqual([]);
    expect(doc.applyOps([
      ["add", "m1", "main", null, { id: "m1", k: "md", p: { text: "Checking" } }],
      ["add", "t9", "main", null, { id: "t9", k: "card", p: { head: "cargo", collapsed: true }, c: [{ id: "o9", k: "code", p: { text: "x" } }] }],
      ["add", "m0", "main", "m1", { id: "m0", k: "text", p: { text: "first" } }],
      ["text", "m1", "append", ", then tests."],
      ["set", "t9", { collapsed: false, head: null }],
      ["splice", "o9", 0, 1, "yz"],
      ["move", "m0", "dock", null],
      ["del", "t9"],
    ])).toEqual([]);
    expect(doc.get("main").c.map((n) => n.id)).toEqual(["m1"]);
    expect(doc.get("m1").p.text).toBe("Checking, then tests.");
    expect(doc.get("dock").c.map((n) => n.id)).toEqual(["m0"]);
    expect(doc.get("t9")).toBeNull();
    expect(doc.get("o9")).toBeNull(); // the subtree went with it
  });

  test("a bad op is rejected alone and names its index; the rest still apply", () => {
    const doc = new TspDoc("s1");
    regions(doc);
    const errors = doc.applyOps([
      ["set", "nope", { a: 1 }],
      ["add", "a", "main", null, { id: "a", k: "text" }],
      ["add", "a", "main", null, { id: "a", k: "text" }],
      ["splice", "a", 5, 1, "x"],
      ["move", "main", "main", null],
    ]);
    expect(errors.map((e) => e.op)).toEqual([0, 2, 3, 4]);
    expect(doc.get("main").c.map((n) => n.id)).toEqual(["a"]);
  });

  test("an add whose subtree holds a duplicate id adds nothing", () => {
    const doc = new TspDoc("s1");
    regions(doc);
    doc.applyOps([["add", "x", "main", null, { id: "x", k: "text" }]]);
    const errors = doc.applyOps([["add", "y", "main", null, { id: "y", k: "col", c: [{ id: "z", k: "text" }, { id: "x", k: "text" }] }]]);
    expect(errors).toHaveLength(1);
    expect(doc.get("y")).toBeNull();
    expect(doc.get("z")).toBeNull();
  });

  test("snapshots round-trip, focus included", () => {
    const doc = new TspDoc("s1");
    regions(doc);
    doc.applyOps([["add", "ed", "dock", null, { id: "ed", k: "editor", p: { text: "hi", cursor: 2 } }], ["focus", "ed"]]);
    const back = TspDoc.fromSnapshot("s1", JSON.parse(JSON.stringify(doc.snapshot())));
    expect(back.focus).toBe("ed");
    expect(back.get("ed").p).toEqual({ text: "hi", cursor: 2 });
    expect(back.get("ed").parent.id).toBe("dock");
  });

  test("picker itemsAdd/itemsDel patch items by id", () => {
    const node = { p: { items: [{ id: "a", label: "A" }, { id: "b", label: "B" }] } };
    mergeProps(node, { itemsAdd: [{ id: "b", label: "B2" }, { id: "c", label: "C" }], itemsDel: ["a"] });
    expect(node.p.items).toEqual([{ id: "b", label: "B2" }, { id: "c", label: "C" }]);
    expect(node.p.itemsAdd).toBeUndefined();
  });

  test("picker rows follow `order`, with group heads, and skip unknown ids", () => {
    const rows = pickerRows({ items: [{ id: "a" }, { id: "b" }], order: [{ group: "g", label: "G" }, "b", "zz", "a"] });
    expect(rows.map((r) => r.group?.group ?? r.item.id)).toEqual(["g", "b", "a"]);
  });
});

const k = (key, mods = {}, key_char) => keyBytes({ key, key_char, modifiers: { shift: false, control: false, alt: false, platform: false, ...mods } });

describe("keyBytes", () => {
  test("typed characters and the editing keys", () => {
    expect(k("a", {}, "a")).toBe("a");
    expect(k("a", { shift: true }, "A")).toBe("A");
    expect(k("enter")).toBe("\r");
    expect(k("enter", { shift: true })).toBe("\n"); // omp's newline (ctrl+j)
    expect(k("backspace")).toBe("\x7f");
    expect(k("escape")).toBe("\x1b");
    expect(k("tab", { shift: true })).toBe("\x1b[Z");
    expect(k("space", {}, " ")).toBe(" ");
  });

  test("control, alt and xterm-modified cursor keys", () => {
    expect(k("c", { control: true })).toBe("\x03");
    expect(k("p", { alt: true }, "p")).toBe("\x1bp");
    expect(k("up")).toBe("\x1b[A");
    expect(k("left", { control: true })).toBe("\x1b[1;5D");
    expect(k("pagedown")).toBe("\x1b[6~");
    expect(k("delete", { shift: true })).toBe("\x1b[3;2~");
    expect(k("f5")).toBe("\x1b[15~");
  });

  test("chords the app owns stay the app's", () => {
    expect(k("t", { control: true, shift: true })).toBeNull();
    expect(k("s", { platform: true })).toBeNull();
  });

  test("paste is bracketed and cannot close the bracket early", () => {
    expect(pasteBytes("a\x1b[201~b")).toBe("\x1b[200~ab\x1b[201~");
  });
});

describe("parseAnsi", () => {
  test("SGR colours and resets become runs", () => {
    const [line] = parseAnsi("\x1b[31mred\x1b[0m plain \x1b[1;38;5;196mbold\x1b[m");
    expect(line.map((r) => r.text)).toEqual(["red", " plain ", "bold"]);
    expect(line[0].style.fg).toEqual({ ansi: 1 });
    expect(line[1].style).toEqual({});
    expect(line[2].style).toEqual({ bold: true, fg: { hex: "#ff0000" } });
  });

  test("carriage return overwrites, backspace steps back, tabs expand", () => {
    expect(stripAnsi("50%\r100%")).toBe("100%");
    expect(stripAnsi("ab\bc")).toBe("ac");
    expect(stripAnsi("a\tb")).toBe("a       b");
  });

  test("OSC 8 links mark their text; a trailing newline adds no empty line", () => {
    const lines = parseAnsi("\x1b]8;;https://x.y\x1b\\link\x1b]8;;\x1b\\ after\n");
    expect(lines).toHaveLength(1);
    expect(lines[0][0]).toEqual({ text: "link", style: { href: "https://x.y" } });
    expect(lines[0][1].style.href).toBeUndefined();
  });

  test("ESC ( B leaves no B; an OSC cut by another escape or never ended hides no later text", () => {
    expect(stripAnsi("\x1b(Bok\x1b[0m")).toBe("ok");
    expect(parseAnsi("a\x1b]0;t\x1b[31mred").flat().map((r) => r.text).join("")).toBe("ared");
    expect(parseAnsi("before\x1b]0;never ended").flat().map((r) => r.text).join("")).toBe("before");
  });

  test("cached parsing of growing output matches parsing it whole", () => {
    const parts = ["\x1b[32mok\x1b[0m line 1\n", "line 2\n", "part", "ial 3\x1b[1m!\x1b[0m\n", "\r50%\r100%\n"];
    let text = "";
    for (const p of parts) {
      text += p;
      expect(ansiOf("node-1", text)).toEqual(parseAnsi(text));
    }
    expect(ansiOf("node-1", "replaced\n")).toEqual(parseAnsi("replaced\n"));
  });
});

describe("keyBytes with the kitty protocol (flag 1)", () => {
  const kk = (key, mods = {}, key_char) => keyBytes({ key, key_char, modifiers: { shift: false, control: false, alt: false, platform: false, ...mods } }, 1);
  test("modified keys and Esc are disambiguated", () => {
    expect(kk("escape")).toBe("\x1b[27u");
    expect(kk("enter", { shift: true })).toBe("\x1b[13;2u");
    expect(kk("enter", { control: true })).toBe("\x1b[13;5u");
    expect(kk("c", { control: true })).toBe("\x1b[99;5u");
    expect(kk("p", { alt: true }, "p")).toBe("\x1b[112;3u");
    expect(kk("tab", { shift: true })).toBe("\x1b[9;2u");
    expect(kk("backspace", { control: true })).toBe("\x1b[127;5u");
  });
  test("text, plain editing keys and cursor keys keep their forms", () => {
    expect(kk("a", { shift: true }, "A")).toBe("A");
    expect(kk("enter")).toBe("\r");
    expect(kk("up", { control: true })).toBe("\x1b[1;5A");
    expect(kk("t", { control: true, shift: true })).toBeNull();
  });
});

describe("chords on a Cyrillic layout", () => {
  const k = (key, mods = {}, key_char, kitty = 0) => keyBytes({ key, key_char, modifiers: { shift: false, control: false, alt: false, platform: false, ...mods } }, kitty);
  test("Ctrl and Alt with a Cyrillic letter send the QWERTY key's chord; plain typing stays Cyrillic", () => {
    expect(k("с", { control: true })).toBe("\x03");
    expect(k("ц", { control: true })).toBe("\x17");
    expect(k("з", { alt: true }, "з")).toBe("\x1bp");
    expect(k("с", { control: true }, undefined, 1)).toBe("\x1b[99;5u");
    expect(k("с", { control: true, shift: true })).toBeNull();
    expect(k("с", {}, "с")).toBe("с");
  });
});

import { swipeWay } from "../mods/omp-native/swipe.js";

test("a swipe-deck drag answers by its way once it is long enough; down answers nothing", () => {
  expect([swipeWay(80, 10), swipeWay(-80, 10), swipeWay(5, -90), swipeWay(5, 90), swipeWay(30, 20)]).toEqual(["right", "left", "up", null, null]);
});

import { highlightLine } from "../mods/omp-native/highlight.js";
import { withPalette } from "../mods/omp-native/palette.js";

describe("highlightLine", () => {
  const kinds = (line, lang) => highlightLine(line, lang).filter((t) => t.k).map((t) => `${t.k}:${t.t}`);
  test("keywords, strings, numbers, calls and comments", () => {
    expect(kinds('const x = foo("a", 42); // note', "ts")).toEqual(["kw:const", "fn:foo", 'str:"a"', "num:42", "com:// note"]);
    expect(kinds("def run(): # go", "py")).toEqual(["kw:def", "fn:run", "com:# go"]);
  });
  test("block comments carry across lines", () => {
    const st = {};
    expect(highlightLine("a /* b", "c", null, st).at(-1)).toEqual({ t: "/* b", k: "com" });
    expect(highlightLine("c */ d", "c", null, st)[0]).toEqual({ t: "c */", k: "com" });
  });
  test("an unknown language guesses no comments or strings", () => {
    expect(kinds("see https://x.y/z and don't stop", "")).not.toContainEqual(expect.stringMatching(/^(com|str):/));
    expect(kinds("see https://x.y/z", "md")).toEqual([]);
  });
});

describe("withPalette", () => {
  test("a monochrome theme (vantablack) gets readable accent and status colours", () => {
    const grey = { background: "#000000", foreground: "#ffffff", accent: "#8d8d8d", muted: "#ffffff", ansi1: "#a4a4a4", ansi2: "#b6b6b6", ansi3: "#cecece", ansi4: "#8d8d8d" };
    const t = withPalette(grey);
    expect(t.accent).not.toBe("#8d8d8d");
    expect(t.muted).not.toBe("#ffffff");
    expect(t.ansi1).not.toBe("#a4a4a4");
    expect(new Set([t.success, t.error, t.warning, t.accent]).size).toBe(4);
  });
  test("a coloured theme keeps its own accent and ANSI colours", () => {
    const t = withPalette({ background: "#1e1e2e", foreground: "#cdd6f4", accent: "#89b4fa", ansi1: "#f38ba8", ansi2: "#a6e3a1", ansi3: "#f9e2af", ansi4: "#89b4fa" });
    expect(t.accent).toBe("#89b4fa");
    expect(t.ansi1).toBe("#f38ba8");
  });
});

test("a snapshot carries ages as of now, so a reconnect doesn't wind running clocks back", () => {
  const doc = new TspDoc("s1");
  regions(doc);
  doc.applyOps([["add", "t", "main", null, { id: "t", k: "tool", p: { age: 1000, stats: { age: 500, tools: 3 } } }]]);
  doc.get("t").seen -= 4000; // its frame arrived 4 s ago
  const back = TspDoc.fromSnapshot("s1", doc.snapshot()).get("t");
  expect(back.p.age).toBeGreaterThanOrEqual(5000);
  expect(back.p.age).toBeLessThan(5500);
  expect(back.p.stats).toMatchObject({ tools: 3 });
  expect(back.p.stats.age).toBeGreaterThanOrEqual(4500);
  // The live document keeps its own props untouched.
  expect(doc.get("t").p.age).toBe(1000);
});
