// Measures a running omp-native host: bun scripts/measure.ts <state.json>
// Connects as a view would, and reports how long the snapshot takes to arrive and how big
// it is, then how many frames and bytes arrive over the next seconds.
import * as fs from "node:fs";

const st = JSON.parse(fs.readFileSync(process.argv[2]!, "utf8"));
const watch = Number(process.argv[3] ?? 0) * 1000;
const t0 = performance.now();
let bytes = 0;
let snapAt = 0;
let snapBytes = 0;
let frames = 0;
let buf = "";
await Bun.connect({
  hostname: "127.0.0.1",
  port: st.port,
  socket: {
    open(s) {
      s.write(`${JSON.stringify({ t: "auth", token: st.token })}\n`);
    },
    data(_s, d) {
      bytes += d.length;
      buf += d.toString();
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!snapAt && line.startsWith('{"t":"snap"')) {
          snapAt = performance.now() - t0;
          snapBytes = line.length;
          const m = JSON.parse(line);
          const count = (n: { c?: unknown[] }): number => 1 + (n.c ?? []).reduce((a: number, c) => a + count(c as { c?: unknown[] }), 0);
          const nodes = m.surfaces.reduce((a: number, s: { doc: { root: { c?: unknown[] } } }) => a + count(s.doc.root), 0);
          console.log(`snapshot ${(snapBytes / 1e6).toFixed(1)} MB, ${nodes} nodes, ${snapAt.toFixed(0)} ms after connect`);
          if (!watch) process.exit(0);
          setTimeout(() => {
            console.log(`then ${frames} frames, ${((bytes - snapBytes) / 1e6).toFixed(2)} MB in ${watch / 1000} s`);
            process.exit(0);
          }, watch);
        } else if (snapAt && line.startsWith('{"t":"f"')) frames++;
      }
    },
  },
});
