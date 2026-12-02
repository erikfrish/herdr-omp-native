import { describe, expect, test } from "bun:test";
import { TspDoc, mergeProps, pickerRows } from "../mod/omp-native/doc.js";
import { keyBytes, pasteBytes } from "../mod/omp-native/keys.js";
import { parseAnsi, stripAnsi } from "../mod/omp-native/ansi.js";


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
