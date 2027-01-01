import { afterAll, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { TspDoc } from "../mods/omp-native/doc.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-native-test-"));
const state = path.join(dir, "state.json");
const host = Bun.spawn(["bun", path.join(import.meta.dir, "../mods/omp-native/host.ts"), "--state", state, "--blobs", path.join(dir, "blobs"), "--", "bun", path.join(import.meta.dir, "fake-tsp.ts")], {
  stdout: "ignore",
  stderr: "inherit",
});
afterAll(() => {
  host.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});

// Polls for a condition another process produces (the host and the fake program are real
// subprocesses talking over a pty and a socket): no fake clock reaches them.
async function until<T>(get: () => T | undefined | null | false, what = "condition", ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

test("the host answers the probe, mirrors frames, stores blobs and carries keys and events", async () => {
  const st = await until(() => fs.existsSync(state) && JSON.parse(fs.readFileSync(state, "utf8")));
  const docs = new Map<string, TspDoc>();
  const blobs = new Map<string, string>();
  let buf = "";
  const sock = await Bun.connect({
    hostname: "127.0.0.1",
    port: st.port,
    socket: {
      data(_s, d) {
        buf += d.toString();
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const m = JSON.parse(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
          if (m.t === "snap") {
            for (const s of m.surfaces) docs.set(s.id, TspDoc.fromSnapshot(s.id, s.doc));
            for (const [id, p] of Object.entries(m.blobs)) blobs.set(id, p as string);
          }
          if (m.t === "o") docs.set(m.sf.id, TspDoc.fromSnapshot(m.sf.id, m.sf.doc));
          if (m.t === "f") docs.get(m.sf)?.applyOps(m.ops);
          if (m.t === "blob") blobs.set(m.id, m.path);
        }
      },
    },
  });
  const texts = () => (docs.get("s1")?.get("main")?.c ?? []).map((n: { p: { text?: string } }) => String(n.p.text ?? ""));
  sock.write(`${JSON.stringify({ t: "auth", token: st.token })}\n`);
  // The chunked first frame arrived whole and was acknowledged (the fake echoes the ack).
  await until(() => texts().some((t) => t.length === 70000), "the chunked frame");
  await until(() => texts().includes("ev:ack:1"), "the ack echo");
  await until(() => texts().some((t) => t.startsWith("caps:") && t.includes("aside") && t.endsWith("|true:true")), "aside/chart/media capabilities");
  await until(() => texts().includes("have:1"), "TERN_BLOB_DIR admission reply");
  // The blob is a file named by its content hash; its program-side id maps to it too.
  const file = await until(() => blobs.get("deadbeef"), "the blob");
  expect(fs.readFileSync(file, "utf8")).toBe("PNGDATA");
  expect(path.basename(file)).toMatch(/^[0-9a-f]{64}\.png$/);
  // Keys reach the program's input; events come framed as TSP.
  sock.write(`${JSON.stringify({ t: "in", data: "z" })}\n`);
  await until(() => texts().includes('key:"z"'), `the key echo (${JSON.stringify(texts().map((t) => t.slice(0, 30)))})`);
  sock.write(`${JSON.stringify({ t: "ev", ev: { ev: "action", sf: "s1", id: "x", act: "submit" } })}\n`);
  await until(() => texts().includes("ev:action:submit"), "the action echo");
  sock.end();
}, 30000);

test("a client with a wrong token is dropped", async () => {
  const st = JSON.parse(fs.readFileSync(state, "utf8"));
  let got = "";
  let closed = false;
  const sock = await Bun.connect({
    hostname: "127.0.0.1",
    port: st.port,
    socket: { data(_s, d) { got += d.toString(); }, close() { closed = true; } },
  });
  sock.write(`${JSON.stringify({ t: "auth", token: "nope" })}\n`);
  await until(() => closed);
  expect(got).toBe("");
}, 30000);

async function connectRaw(port: number) {
  const s = { got: "", closed: false };
  const sock = await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: { data(_x, d) { s.got += d.toString(); }, close() { s.closed = true; } },
  });
  return { sock, s };
}

test("a client that never authenticates, or floods before it does, is dropped", async () => {
  const st = JSON.parse(fs.readFileSync(state, "utf8"));
  const silent = await connectRaw(st.port);
  const flood = await connectRaw(st.port);
  flood.sock.write("x".repeat(64 * 1024));
  await until(() => flood.s.closed, "the flood dropped", 2500);
  await until(() => silent.s.closed, "the silent client dropped", 6000);
  expect(silent.s.got + flood.s.got).toBe("");
}, 30000);

test("input split inside a UTF-8 character reaches the program whole", async () => {
  const st = JSON.parse(fs.readFileSync(state, "utf8"));
  const { sock, s } = await connectRaw(st.port);
  sock.write(`${JSON.stringify({ t: "auth", token: st.token })}\n`);
  await until(() => s.got.includes('"t":"snap"'), "the snapshot");
  const bytes = Buffer.from(`${JSON.stringify({ t: "in", data: "жё" })}\n`);
  const cut = bytes.indexOf(Buffer.from("ж")) + 1;
  sock.write(bytes.subarray(0, cut));
  // A real pause between writes so the host reads two TCP chunks (the host is another
  // process; no fake clock decides how the kernel splits a socket's bytes).
  await Bun.sleep(50);
  sock.write(bytes.subarray(cut));
  // The fake program echoes keys as `key:"…"` text in its document.
  await until(() => s.got.includes('key:\\"жё\\"'), "the echo of the whole characters");
  expect(s.got.includes("\ufffd")).toBe(false);
  sock.end();
}, 30000);

test("a switch to a light theme reaches the program as one TSP theme event", async () => {
  const st = JSON.parse(fs.readFileSync(state, "utf8"));
  const { sock, s } = await connectRaw(st.port);
  sock.write(`${JSON.stringify({ t: "auth", token: st.token })}\n`);
  await until(() => s.got.includes('"t":"snap"'), "the snapshot");
  const light = `${JSON.stringify({ t: "theme", dark: false, bg: "#eff1f5", fg: "#4c4f69" })}\n`;
  sock.write(light + light);
  // The fake program echoes each event it hears as `ev:<name>:` text.
  await until(() => s.got.includes("ev:theme:"), "the theme event");
  sock.write(`${JSON.stringify({ t: "in", data: "q" })}\n`);
  await until(() => s.got.includes('key:\\"q\\"'), "a later key, so a second theme event would have arrived");
  expect(s.got.split("ev:theme:").length - 1).toBe(1);
  sock.end();
}, 30000);

test("host broadcasts omp_theme live when config.yml changes", async () => {
  const homeDir = path.join(dir, "omp-home");
  const agentDir = path.join(homeDir, ".omp", "agent");
  const themesDir = path.join(agentDir, "themes");
  fs.mkdirSync(themesDir, { recursive: true });
  fs.writeFileSync(path.join(themesDir, "t1.json"), JSON.stringify({ colors: { accent: "#112233" } }));
  fs.writeFileSync(path.join(themesDir, "t2.json"), JSON.stringify({ colors: { accent: "#445566" } }));
  fs.writeFileSync(path.join(agentDir, "config.yml"), "theme:\n  dark: t1\n  light: t1\n");
  const themeState = path.join(dir, "theme-state.json");
  const themeHost = Bun.spawn([
    "bun", path.join(import.meta.dir, "../mods/omp-native/host.ts"),
    "--state", themeState, "--blobs", path.join(dir, "theme-blobs"),
    "--", "bun", path.join(import.meta.dir, "fake-tsp.ts"),
  ], { stdout: "ignore", stderr: "inherit", env: { ...process.env, OMP_NATIVE_HOME: homeDir } });
  try {
    const st = await until(() => fs.existsSync(themeState) && JSON.parse(fs.readFileSync(themeState, "utf8")), "theme host state");
    const s = { got: "" };
    const sock = await Bun.connect({
      hostname: "127.0.0.1",
      port: st.port,
      socket: {
        open(k) { k.write(`${JSON.stringify({ t: "auth", token: st.token })}\n`); },
        data(_k, b) { s.got += Buffer.from(b).toString("utf8"); },
      },
    });
    await until(() => s.got.includes('"t":"snap"'), "initial snap");
    expect(s.got).toContain("#112233");
    fs.writeFileSync(path.join(agentDir, "config.yml"), "theme:\n  dark: t2\n  light: t1\n");
    await until(() => s.got.includes('"t":"omp_theme"') && s.got.includes("#445566"), "live omp_theme broadcast", 8000);
    sock.end();
  } finally {
    themeHost.kill();
    await themeHost.exited;
  }
}, 30000);
