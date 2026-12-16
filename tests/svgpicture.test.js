import { expect, test } from "bun:test";
import { hashText, svgSize, themedSvg } from "../mods/omp-native/svgpicture.js";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="156" viewBox="0 0 720 156"><text fill="var(--muted)">x</text></svg>';

test("theme variables, fallbacks and currentColor become theme colours", () => {
  const t = { foreground: "#eeeeee", muted: "#888888", ansi4: "#5599ff" };
  const out = themedSvg('<g fill="var(--muted)" stroke="var(--c1)"><path fill="var(--surface, #123456)" stroke="currentColor"/><text fill="var(--nope)"/></g>', t);
  expect(out).toBe('<g fill="#888888" stroke="#5599ff"><path fill="#123456" stroke="#eeeeee"/><text fill="#eeeeee"/></g>');
});

test("size comes from width and height, else the viewBox", () => {
  expect(svgSize(svg)).toEqual({ w: 720, h: 156 });
  expect(svgSize('<svg viewBox="0 0 400 120"><g/></svg>')).toEqual({ w: 400, h: 120 });
  expect(svgSize('<svg width="100%" viewBox="0,0,300,90"><g/></svg>')).toEqual({ w: 300, h: 90 });
  expect(svgSize("<svg><g/></svg>")).toBeNull();
});

test("a picture still streaming has no size, so it stays a code block", () => {
  expect(svgSize('<svg width="720" height="156"><text>x</te')).toBeNull();
  expect(svgSize(`${svg}\n`)).toEqual({ w: 720, h: 156 });
});

test("hash is stable and content-sensitive", () => {
  expect(hashText("a")).toBe(hashText("a"));
  expect(hashText("a")).not.toBe(hashText("b"));
});
