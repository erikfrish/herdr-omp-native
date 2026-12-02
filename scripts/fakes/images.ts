// Dev stand-in for omp: pictures sent without w/h (a tall and a wide PNG beside this file),
// to check that they take their own shape and fit the pane.
import * as fs from "node:fs";
import * as path from "node:path";
const out = (s: string) => process.stdout.write(s);
process.stdin.setRawMode?.(true);
out('\x1b_tsp;q;{"q":"hello","v":[1],"app":"fake-img"}\x1b\\\x1b[c');
let buf = ""; let open = false;
process.stdin.on("data", (d) => {
  buf += d.toString();
  if (!open && buf.includes("\x1b_tsp;r;")) {
    open = true;
    out(`\x1b_tsp;o;${JSON.stringify({ id: "s1", mode: "inline", title: "fake" })}\x1b\\`);
    for (const id of ["tall", "wide"]) out(`\x1b_tsp;b;id=${id};mime=image/png;${fs.readFileSync(path.join(import.meta.dir, `${id}.png`)).toString("base64")}\x1b\\`);
    out(`\x1b_tsp;f;${JSON.stringify({ sf: "s1", s: 1, ops: [
      ["add", "main", "s1", null, { id: "main", k: "col", c: [
        { id: "t1", k: "text", p: { text: "tall, no size:" } }, { id: "i1", k: "image", p: { blob: "tall" } },
        { id: "t2", k: "text", p: { text: "wide, no size:" } }, { id: "i2", k: "image", p: { blob: "wide" } },
      ] }],
      ["add", "dock", "s1", null, { id: "dock", k: "col" }], ["add", "layer", "s1", null, { id: "layer", k: "col" }],
    ] })}\x1b\\`);
  }
  if (buf.length > 65536) buf = buf.slice(-4096);
});
setInterval(() => {}, 1 << 30);
