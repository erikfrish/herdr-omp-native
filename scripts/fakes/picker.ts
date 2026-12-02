// Dev stand-in for omp that opens one surface with a floating `picker` shaped like
// omp's agent hub (rows with dots, mono labels, model chips, badges, long task
// details, fact columns), to look at how the view lays it out:
//   bun mods/omp-native/host.ts --state <state.json> --blobs <dir> -- bun scripts/fakes/picker.ts
// then open a tab with props {"id": <state name>} so the view adopts that host.
// FAKE_LAYOUT=tree or timeline nests the items (depths 0, 1, 2).
const layout = process.env.FAKE_LAYOUT ?? "rows";
const out = (s: string) => process.stdout.write(s);
process.stdin.setRawMode?.(true);
out('\x1b_tsp;q;{"q":"hello","v":[1],"app":"fake-picker"}\x1b\\\x1b[c');
const task = "# Target host.ts, wire.ts, doc.js (and how main.js connects to the host: state file, token, reconnect, `hc run` spawn args). # Focus - Security of the local TCP server";
const item = (id: string, model: string, detail: string, cost: string, tok: number, depth = 0) => ({
  id, label: id, mono: true, dot: "warning", detail, ...(layout === "rows" ? {} : { depth }),
  chips: [{ text: model, dot: "accent" }],
  badges: [{ text: "SLOW", title: "Model role" }],
  facts: { cost, time: "33s", req: 4, tools: 6, tok, ctx: 0.03 },
  title: `Context ${tok} / 1M`,
});
const picker = {
  id: "hub", k: "picker",
  c: [{ id: "pv", k: "text", p: { text: `reviewer — running\nTask ${task} ${task}`, wrap: "word" } }],
  p: {
    title: "Agents", noun: "agents", layout, preview: "side", size: "lg", placeholder: "Filter agents…",
    columns: [
      { id: "cost", head: "Cost", format: "price", priority: 6 },
      { id: "time", head: "Time", format: "elapsed", priority: 5 },
      { id: "req", head: "Req", format: "num", priority: 2 },
      { id: "tools", head: "Tools", format: "num", priority: 1 },
      { id: "tok", head: "Tok", format: "num", priority: 3 },
      { id: "ctx", head: "Ctx", format: "bar", priority: 4 },
    ],
    items: [
      item("reviewer", "dia-proxy/claude-opus-5-5", task, "$0.182", 31000, 0),
      item("reviewer-security", "dia-proxy/claude-opus-5-5", "Check the socket token and blob paths", "$0.218", 38000, 1),
      item("a", "gpt", "short", "$0.01", 900, 2),
    ],
    selected: "reviewer", total: 3, state: "ready",
    actions: [{ id: "open", label: "Open transcript", keys: ["enter"], primary: true }, { id: "close", label: "Close", keys: ["escape"], end: true }],
    focus: "list",
  },
};
let buf = "";
let open = false;
process.stdin.on("data", (d) => {
  buf += d.toString();
  if (!open && buf.includes("\x1b_tsp;r;")) {
    open = true;
    out(`\x1b_tsp;o;${JSON.stringify({ id: "s1", mode: "inline", title: "fake" })}\x1b\\`);
    out(`\x1b_tsp;f;${JSON.stringify({ sf: "s1", s: 1, ops: [
      ["add", "main", "s1", null, { id: "main", k: "col", c: [{ id: "t", k: "text", p: { text: "transcript under the sheet" } }] }],
      ["add", "dock", "s1", null, { id: "dock", k: "col" }],
      ["add", "layer", "s1", null, { id: "layer", k: "col", c: [picker] }],
    ] })}\x1b\\`);
  }
  if (buf.length > 65536) buf = buf.slice(-4096);
});
setInterval(() => {}, 1 << 30);
