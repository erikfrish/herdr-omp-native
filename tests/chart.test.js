import { expect, test } from "bun:test";
import { chartDomain, chartSeries, chartSvg, fmtChartNum, heatLevel } from "../mods/omp-native/chart.js";
import { svgSize } from "../mods/omp-native/svgpicture.js";

test("chartDomain includes marks and respects explicit bounds", () => {
  expect(chartDomain([2, 8, 5], [{ value: 12 }])).toEqual({ min: 0, max: 12, valid: true });
  expect(chartDomain([-3, 4], [], undefined, undefined)).toEqual({ min: -3, max: 4, valid: true });
  expect(chartDomain([1, 2], [], 5, 5).valid).toBe(false);
});

test("heatLevel maps values into 0..4 and -1 for missing", () => {
  expect([null, undefined, NaN, 0, 0.1, 0.5, 0.75, 1].map(heatLevel)).toEqual([-1, -1, -1, 0, 1, 2, 3, 4]);
});

test("fmtChartNum attaches currency, symbols and spaced units", () => {
  expect(fmtChartNum(1200, "$")).toBe("$1.2k");
  expect(fmtChartNum(64, "%")).toBe("64%");
  expect(fmtChartNum(182, "ms")).toBe("182 ms");
  expect(fmtChartNum(-3.14159)).toBe("−3.14");
});

test("chartSeries handles single and multi-series shapes", () => {
  expect(chartSeries({ series: [1, { value: 2, label: "b" }] })[0].values).toHaveLength(2);
  const multi = chartSeries({ series: [{ label: "p50", values: [1, 2] }, { label: "p95", values: [3, 4] }] });
  expect(multi.map((s) => s.label)).toEqual(["p50", "p95"]);
});

test("chartSvg produces valid sized SVGs for line, donut and scatter", () => {
  for (const p of [
    { kind: "line", series: [1, 4, null, 3, 7], marks: [{ value: 5 }] },
    { kind: "donut", unit: "%", series: [{ label: "a", value: 60 }, { label: "b", value: 40 }] },
    { kind: "scatter", xLog: true, points: [{ x: 0.4, y: 48, group: "g1" }, { x: 30, y: 72, size: 60, group: "g2" }] },
  ]) {
    const svg = chartSvg(p, 400);
    expect(svg).toBeTruthy();
    expect(svgSize(svg)).toBeTruthy();
  }
});
