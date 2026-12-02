// Dev stand-in for omp: two sub-agent cards, one unfolded and one folded, each with a task
// hovercard, to check where the hovercard shows (only over a folded card's head).
const out = (s: string) => process.stdout.write(s);
process.stdin.setRawMode?.(true);
out('\x1b_tsp;q;{"q":"hello","v":[1],"app":"fake-agents"}\x1b\\\x1b[c');
const md = "# Target\nhost.ts, wire.ts, doc.js (and how main.js connects to the host).\n\n# Focus\n- Security of the local TCP server\n- TSP conformance\n- Lifecycle\n- Perf";
const agent = (id: string, name: string, collapsed: boolean) => ({
  id, k: "agent",
  p: { name, agent: "reviewer", status: "done", task: md.replace(/\n/g, " "), collapsed, stats: { tools: 43, tokens: 149000, cost: 1.62, took: 463000 }, hovercard: { k: "md", p: { text: md } } },
  c: [{ id: `${id}-md`, k: "md", p: { text: md } }],
});
let buf = "";
let open = false;
process.stdin.on("data", (d) => {
  buf += d.toString();
  if (!open && buf.includes("\x1b_tsp;r;")) {
    open = true;
    out(`\x1b_tsp;o;${JSON.stringify({ id: "s1", mode: "inline", title: "fake" })}\x1b\\`);
    out(`\x1b_tsp;f;${JSON.stringify({ sf: "s1", s: 1, ops: [
      ["add", "main", "s1", null, { id: "main", k: "col", c: [agent("a1", "Expanded", false), agent("a2", "Folded", true)] }],
      ["add", "dock", "s1", null, { id: "dock", k: "col" }],
      ["add", "layer", "s1", null, { id: "layer", k: "col" }],
    ] })}\x1b\\`);
  }
  if (buf.length > 65536) buf = buf.slice(-4096);
});
setInterval(() => {}, 1 << 30);
