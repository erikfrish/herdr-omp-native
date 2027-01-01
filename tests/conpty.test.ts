import { expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { type OutMsg, OutputParser } from "../mods/omp-native/wire.ts";

// A program with conpty.ts loaded, on a pty: every way omp writes to its terminal arrives
// as the same messages, with no APC or bare DA1 left for a Windows pty to take.
test("TSP and DA1 written through conpty.ts arrive whole, and its children do not load it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp native "));
  try {
    fs.copyFileSync(path.join(import.meta.dir, "../mods/omp-native/conpty.ts"), path.join(dir, "conpty.ts"));
    fs.writeFileSync(path.join(dir, "program.ts"), `
      import * as fs from "node:fs";
      const msg = (n) => Buffer.from('\\x1b_tsp;f;{"n":' + n + ',"s":"Ж😀"}\\x1b\\\\');
      process.stdout.write('\\x1b_tsp;q;{"q":"hello"}\\x1b\\\\\\x1b[c');
      const padded = Buffer.concat([Buffer.from("zz"), msg(1), Buffer.from("zz")]);
      const counts = [fs.writeSync(1, padded, 2, padded.length - 4, null) === padded.length - 4];
      fs.write(1, msg(2), 0, msg(2).length, null, (err, n) => {
        counts.push(!err && n === msg(2).length);
        process.stdout.write("\\x1b]0;" + JSON.stringify([counts, process.env.BUN_OPTIONS ?? null]) + "\\x07");
      });`);
    let raw = "";
    const parser = new OutputParser();
    const got: OutMsg[] = [];
    // A Windows console sends a title of its own first.
    const isReport = (m: OutMsg) => m.type === "title" && m.text.startsWith("[[");
    const p = Bun.spawn([process.execPath, path.join(dir, "program.ts")], {
      env: { ...process.env, BUN_OPTIONS: `"--preload=${path.join(dir, "conpty.ts").replaceAll("\\", "/")}"` },
      terminal: { cols: 80, rows: 24, data(_t, d) { raw += Buffer.from(d).toString("latin1"); got.push(...parser.push(d)); } },
    });
    await p.exited;
    for (let i = 0; i < 200 && !got.some(isReport); i++) await Bun.sleep(10);
    expect(got.filter((m) => m.type !== "text" && (m.type !== "title" || isReport(m)))).toEqual([
      { type: "tsp", verb: "q", params: {}, body: '{"q":"hello"}' },
      { type: "da1", omp: true },
      { type: "tsp", verb: "f", params: {}, body: '{"n":1,"s":"Ж😀"}' },
      { type: "tsp", verb: "f", params: {}, body: '{"n":2,"s":"Ж😀"}' },
      { type: "title", text: "[[true,true],null]" },
    ]);
    expect(raw).not.toContain("\x1b_");
    expect(raw).not.toContain("\x1b[c");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
