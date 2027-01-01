// A stand-in for omp: probes for TSP exactly as omp does (hello query then
// DA1), and when the hello reply comes first opens an inline surface, sends a
// frame (chunked when large), a blob, and echoes every event it hears back as
// text in the document so a test can see what reached the program.
const out = (s: string) => process.stdout.write(s);
process.stdin.setRawMode?.(true);
out('\x1b_tsp;q;{"q":"hello","v":[1],"app":"fake"}\x1b\\\x1b[c');
let buf = "";
let speaking = false;
let seq = 0;
const frame = (ops: unknown[]) => out(`\x1b_tsp;f;${JSON.stringify({ sf: "s1", s: ++seq, ops })}\x1b\\`);
process.stdin.on("data", (d) => {
  buf += d.toString();
  for (;;) {
    const apc = buf.indexOf("\x1b_tsp;");
    const da1 = buf.indexOf("\x1b[?");
    if (!speaking && da1 >= 0 && (apc < 0 || da1 < apc)) {
      out("NO-TSP\r\n");
      process.exit(3);
    }
    // Plain input before the next escape is typed keys: echo them into the document.
    const esc = buf.indexOf("\x1b");
    if (speaking && esc !== 0 && buf.length) {
      const keys = esc < 0 ? buf : buf.slice(0, esc);
      buf = esc < 0 ? "" : buf.slice(esc);
      frame([["add", `k${seq}`, "main", null, { id: `k${seq}`, k: "text", p: { text: `key:${JSON.stringify(keys)}` } }]]);
      continue;
    }
    if (apc < 0) return;
    const end = buf.indexOf("\x1b\\", apc);
    if (end < 0) return;
    const msg = buf.slice(apc + 6, end);
    buf = buf.slice(end + 2);
    const verb = msg[0];
    const body = JSON.parse(msg.slice(2));
    if (verb === "r" && body.r === "hello") {
      speaking = true;
      out('\x1b_tsp;o;{"id":"s1","mode":"inline","title":"fake"}\x1b\\');
      const big = "x".repeat(70000);
      // Chunked: the receiver joins the bodies.
      const json = JSON.stringify({ sf: "s1", s: ++seq, ops: [["add", "main", "s1", null, { id: "main", k: "col", c: [{ id: "big", k: "text", p: { text: big } }] }]] });
      const half = Math.floor(json.length / 2);
      out(`\x1b_tsp;f;c=7;m=1;${json.slice(0, half)}\x1b\\\x1b_tsp;f;c=7;${json.slice(half)}\x1b\\`);
      frame([["add", "caps", "main", null, { id: "caps", k: "text", p: { text: `caps:${(body.features ?? []).join(",")}` } }]]);
      out(`\x1b_tsp;b;id=deadbeef;mime=image/png;${Buffer.from("PNGDATA").toString("base64")}\x1b\\`);
    } else if (verb === "e" && !(body.ev === "ack" && body.s > 1)) {
      // Echo every event but later acks (echoing those would ack-loop forever).
      frame([["add", `e${seq}`, "main", null, { id: `e${seq}`, k: "text", p: { text: `ev:${body.ev}:${body.s ?? body.act ?? ""}` } }]]);
    }
  }
});
