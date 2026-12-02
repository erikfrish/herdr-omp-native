import { expect, test } from "bun:test";
import { TspDoc } from "../mods/omp-native/doc.js";
import { contextLabels, parseTokens } from "../mods/omp-native/ctx.js";

// Node shapes as omp 19 sends them (its frames as the host logs them with --record).
const composer = (meter) => [
  ["add", "dock", "s1", null, { id: "dock", k: "col" }],
  ["add", "dock/composer/0", "dock", null, { id: "dock/composer/0", k: "col", c: [
    { id: "dock/composer/0/context", k: "meter", p: { role: "omp.composer.context", style: "bar", total: "1M", ...meter } },
    { id: "dock/composer/0/bar/model", k: "row", p: { role: "omp.composer.model" }, c: [
      { id: "dock/composer/0/bar/model/effort", k: "effort", p: { level: "auto" } },
      { id: "dock/composer/0/bar/model/name", k: "text", p: { spans: [{ t: "dia-proxy/claude-opus-5-5", s: "accent" }] } },
    ] },
  ] }],
];

test("composer meter and model name become omp.ctx and omp.model labels", () => {
  const doc = new TspDoc("s1");
  doc.applyOps(composer({ value: 0.026148, label: "3%" }));
  expect(contextLabels(doc)).toEqual({ "omp.ctx": "26148/1000000/3", "omp.model": "dia-proxy/claude-opus-5-5" });
  doc.applyOps([["set", "dock/composer/0/context", { value: 0.72 }]]);
  expect(contextLabels(doc)["omp.ctx"]).toBe("720000/1000000/72");
});

test("a meter whose usage is unknown (no value yet) gives no omp.ctx", () => {
  const doc = new TspDoc("s1");
  doc.applyOps(composer({}));
  expect(contextLabels(doc)).toEqual({ "omp.model": "dia-proxy/claude-opus-5-5" });
});

test("token totals parse with K/M suffixes", () => {
  expect([parseTokens("1M"), parseTokens("272K"), parseTokens("128k"), parseTokens("2.5M"), parseTokens("?")]).toEqual([1e6, 272000, 128000, 2.5e6, null]);
});
