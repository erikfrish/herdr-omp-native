import { expect, test } from "bun:test";
import { Lines } from "../mods/omp-native/lines.js";

const enc = (s) => new TextEncoder().encode(s);

test("lines split across reads, and a character split across reads, come out whole", () => {
  const l = new Lines();
  const bytes = enc('{"a":"жё"}\n{"b":1}\n{"c"');
  const cut = bytes.indexOf(0xd0) + 1;
  expect(l.push(bytes.subarray(0, cut))).toEqual([]);
  expect(l.push(bytes.subarray(cut, cut + 3))).toEqual([]);
  expect(l.push(bytes.subarray(cut + 3))).toEqual(['{"a":"жё"}', '{"b":1}']);
  expect(l.push(enc(":2}\n"))).toEqual(['{"c":2}']);
});

test("a line of many reads is joined once", () => {
  const l = new Lines();
  const part = enc("x".repeat(1000));
  for (let i = 0; i < 500; i++) expect(l.push(part)).toEqual([]);
  const [line] = l.push(enc("y\n"));
  expect(line.length).toBe(500001);
});

test("lines arrive where Buffer's toString() gives nothing", () => {
  const { toString } = Buffer.prototype;
  Buffer.prototype.toString = () => "";
  let lines;
  try {
    lines = new Lines().push(enc(`${"x".repeat(8191)}ж✔😀\n\n%41\n`));
  } finally {
    Buffer.prototype.toString = toString;
  }
  expect(lines).toEqual([`${"x".repeat(8191)}ж✔😀`, "%41"]);
});
