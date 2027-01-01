import { expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// The program a pane is handed to (an $EDITOR) draws to the size of the host's terminal,
// also after that terminal is resized.
test("a terminal program follows the size of the host's terminal", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-native-size-"));
  fs.writeFileSync(path.join(dir, "program.ts"), `
    const out = (s) => process.stdout.write(s);
    process.stdin.setRawMode(true);
    process.stdin.once("data", () => {
      out('\\x1b_tsp;o;{"id":"s1","mode":"inline"}\\x1b\\\\\\x1b_tsp;x;{"id":"s1"}\\x1b\\\\');
      setInterval(() => out("size " + process.stdout.columns + "x" + process.stdout.rows + ";"), 50);
    });
    out('\\x1b_tsp;q;{"q":"hello","v":[1]}\\x1b\\\\');`);
  let seen = "";
  const host = Bun.spawn([process.execPath, path.join(import.meta.dir, "../mods/omp-native/host.ts"), "--state", path.join(dir, "state.json"), "--", process.execPath, path.join(dir, "program.ts")], {
    terminal: { cols: 61, rows: 34, data(_t, d) { seen += Buffer.from(d).toString("latin1"); } },
  });
  const shows = async (size: string) => {
    for (let i = 0; i < 200 && !seen.includes(`size ${size};`); i++) await Bun.sleep(50);
    expect(seen).toContain(`size ${size};`);
  };
  try {
    await shows("61x34");
    host.terminal!.resize(110, 27);
    await shows("110x27");
  } finally {
    host.kill();
    await host.exited;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 25000);
