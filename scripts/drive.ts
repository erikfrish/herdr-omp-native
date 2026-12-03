// Dev driver: connects to a running host, sends keys from argv steps, dumps the doc.
// bun scripts/drive.ts <state.json> [step...]   step: "type:text" | "key:enter" | "sleep:ms" | "dump" | "ev:{json}"
import * as fs from "node:fs";
import { TspDoc } from "../mods/omp-native/doc.js";
const [statePath, ...steps] = process.argv.slice(2);
const st = JSON.parse(fs.readFileSync(statePath!, "utf8"));
const docs = new Map<string, TspDoc>();
let buf = "";
const { promise: snap, resolve: snapped } = Promise.withResolvers<void>();
const keys: Record<string, string> = { enter: "\r", esc: "\x1b", up: "\x1b[A", down: "\x1b[B", tab: "\t", ctrlc: "\x03", bs: "\x7f" };
const sock = await Bun.connect({ hostname: "127.0.0.1", port: st.port, socket: {
  data(_s, d) { buf += d.toString(); let nl; while ((nl = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1); on(m); } },
}});
function on(m: any) {
  if (m.t === "snap") { for (const s of m.surfaces) docs.set(s.id, TspDoc.fromSnapshot(s.id, s.doc)); snapped(); }
  else if (m.t === "o") docs.set(m.sf.id, TspDoc.fromSnapshot(m.sf.id, m.sf.doc));
  else if (m.t === "f") docs.get(m.sf)?.applyOps(m.ops);
  else if (m.t === "x" && !m.keep) docs.delete(m.id);
  else if (m.t !== "grid") console.error("msg", m.t, JSON.stringify(m).slice(0, 200));
}
const w = (o: unknown) => sock.write(JSON.stringify(o) + "\n");
w({ t: "auth", token: st.token });
// Steps act on the session as it is: the host's snapshot first.
await Promise.race([snap, Bun.sleep(5000)]);
function dump(n: any, d = 0): string {
  const p = { ...n.p }; let txt = p.text ?? ""; delete p.text;
  let line = `${"  ".repeat(d)}${n.k}#${n.id} ${JSON.stringify(p).slice(0, 300)}${txt ? " text=" + JSON.stringify(String(txt).slice(0, 200)) : ""}`;
  return [line, ...n.c.map((c: any) => dump(c, d + 1))].join("\n");
}
for (const s of steps) {
  const [k, ...r] = s.split(":"); const v = r.join(":");
  if (k === "type") w({ t: "in", data: v });
  else if (k === "key") w({ t: "in", data: keys[v] ?? v });
  else if (k === "raw") w({ t: "in", data: JSON.parse(`"${v}"`) });
  else if (k === "sleep") await Bun.sleep(Number(v));
  else if (k === "ev") w({ t: "ev", ev: JSON.parse(v) });
  else if (k === "dump") for (const [id, d] of docs) { const n = v ? d.get(v) : d.root; if (n) console.log(`== surface ${id} focus=${d.focus}\n${dump(n)}`); }
}
await Bun.sleep(200); process.exit(0);
