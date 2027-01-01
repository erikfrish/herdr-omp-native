// omp-native host: runs omp on a pty of its own and speaks the Tern Surface
// Protocol to it, so omp describes its UI (surfaces of semantic nodes) instead
// of painting cells. The Herdr view (main.js) connects over a local TCP socket
// and draws those surfaces natively.
//
//   bun host.ts --state <file.json> --blobs <dir> [--appHome <dir>] [--cols N]
//               [--resume <session.jsonl>] [--record <file.jsonl>] -- omp [args...]
//
// pty side (omp):   answers the hello probe before the DA1 reply that follows
//                   it, answers the other probes omp sends (DA1, OSC 11, DSR,
//                   DECRQM), applies frames to its own copy of each surface's
//                   document and acknowledges them, stores blobs as files.
// socket side:      newline-delimited JSON. First line from a client is
//                   {"t":"auth","token"}; it then gets {"t":"snap"} and every
//                   message after. Clients send keys ({"t":"in","data"}),
//                   TSP events ({"t":"ev","ev"}), their width ({"t":"size"}).
//
// The state file ({port, token, pid, session}) is how a view finds a running
// host; it is removed when omp exits.

import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { TspDoc } from "./doc.js";
import { contextLabels } from "./ctx.js";
import { imageExt, imageSize } from "./images.js";
import { svgSize } from "./svgpicture.js";
import { isSessionFile, sessionDirs } from "./sessions.js";
import type { Socket, Subprocess } from "bun";
import { type OutMsg, OutputParser } from "./wire.ts";

// ─── arguments ──────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const dash = argv.indexOf("--");
const opts: Record<string, string> = {};
for (let i = 0; i < (dash < 0 ? argv.length : dash); i += 2) opts[argv[i]!.replace(/^--/, "")] = argv[i + 1]!;
const command = dash < 0 ? ["omp"] : argv.slice(dash + 1);
// --resume <session file>: omp continues it (and the host keeps tracking that file).
const sessionsRoot = path.join(process.env.OMP_NATIVE_HOME || os.homedir(), ".omp", "agent", "sessions");
if (opts.resume) command.push("--resume", opts.resume);
const statePath = opts.state;
// Beside the state file by default; never a directory other users share.
const blobDir = opts.blobs ?? (statePath ? path.join(path.dirname(statePath), "blobs") : path.join(os.tmpdir(), `omp-native-blobs-${process.getuid?.() ?? "u"}`));
const appHome = opts.appHome ?? "";
const recordPath = opts.record || process.env.OMP_NATIVE_RECORD || "";
let cols = Number(opts.cols) || 100;
let rows = 40;
/** A directory only this user can enter (an existing one is narrowed too). */
function privateDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}
/** Writes `file` atomically, readable by this user only: the state file holds the token
 *  that lets a client type into omp. */
function writePrivate(file: string, data: string | Uint8Array) {
  const tmp = `${file}.tmp${process.pid}`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}
privateDir(blobDir);
// Blobs nothing has stored or reused for 30 days go: a program asks which blobs the host
// has (`q blobs`) and sends a missing one again, so pruning loses nothing but disk.
const BLOB_DAYS = 30;
try {
  const old = Date.now() - BLOB_DAYS * 86400000;
  for (const n of fs.readdirSync(blobDir)) {
    const f = path.join(blobDir, n);
    try {
      if (fs.statSync(f).mtimeMs < old) fs.unlinkSync(f);
    } catch {}
  }
} catch {}

/** Kinds the view draws. omp falls back (other kinds or `rows`) for the rest. */
const KINDS = [
  "col", "row", "card", "section", "rule", "spacer", "text", "md", "code", "diff", "ansi", "math",
  "image", "media", "kv", "table", "tree", "json", "badge", "kbd", "icon", "spinner", "shimmer", "elapsed",
  "progress", "rate", "list", "item", "tabs", "editor", "input", "button", "status", "seg", "overlay",
  "toast", "rows", "picker", "prefs", "tool", "checklist", "agent", "chart", "meter", "effort",
];
const FEATURES = ["blobs", "dock", "adopt", "scroll", "aside"];

function record(dir: string, what: unknown) {
  if (!recordPath) return;
  try {
    fs.appendFileSync(recordPath, `${JSON.stringify({ t: Date.now(), dir, ...(what as object) })}\n`);
  } catch {}
}

// ─── omp's theme ────────────────────────────────────────────────────────────
// The view colours the session from omp's own theme tokens (accent, muted, dim,
// statusLine*, syntax*, toolDiff*, …), as Tern does, rather than from Herdr's ANSI
// colours. omp names its themes in config.yml (`theme: {dark, light}`); their files are
// omp's own (`defaults.json`, `dark.json`, `light.json`, ~/.omp/agent/themes/*.json).
type OmpTheme = { name: string; colors: Record<string, string>; export?: Record<string, string> };

function ompThemeDirs(): string[] {
  const dirs = [path.join(ompHomeEarly(), ".omp", "agent", "themes")];
  const roots = [path.join(ompHomeEarly(), ".bun", "install", "global", "node_modules")];
  try {
    let d = path.dirname(fs.realpathSync(Bun.which(command[0] ?? "omp") ?? command[0] ?? ""));
    for (let i = 0; i < 8; i++, d = path.dirname(d)) if (path.basename(d) === "node_modules") roots.unshift(d);
  } catch {}
  for (const r of roots) dirs.push(path.join(r, "@oh-my-pi", "pi-tui", "src", "theme"));
  return dirs;
}

function ompHomeEarly(): string {
  return process.env.OMP_NATIVE_HOME || os.homedir();
}

function resolveTheme(raw: { name?: string; vars?: Record<string, unknown>; colors?: Record<string, unknown>; export?: Record<string, string> }, name: string): OmpTheme {
  const vars = raw.vars ?? {};
  const colors: Record<string, string> = {};
  // Values are "#rrggbb", a var or colour name, "" (the terminal default) or a 256-colour index.
  const val = (v: unknown, depth = 0): string => {
    if (typeof v !== "string" || !v) return "";
    if (v.startsWith("#")) return v;
    if (depth > 4) return "";
    return val(vars[v] ?? raw.colors?.[v], depth + 1);
  };
  for (const [k, v] of Object.entries(raw.colors ?? {})) {
    const c = val(v);
    if (c) colors[k] = c;
  }
  return { name, colors, export: raw.export };
}

function loadOmpTheme(name: string): OmpTheme | null {
  for (const dir of ompThemeDirs()) {
    try {
      const own = path.join(dir, `${name}.json`);
      if (fs.existsSync(own)) return resolveTheme(JSON.parse(fs.readFileSync(own, "utf8")), name);
      const all = path.join(dir, "defaults.json");
      if (fs.existsSync(all)) {
        const t = JSON.parse(fs.readFileSync(all, "utf8"))[name];
        if (t) return resolveTheme(t, name);
      }
    } catch {}
  }
  return null;
}

function ompThemes(): { dark: OmpTheme | null; light: OmpTheme | null } {
  let dark = "dark";
  let light = "light";
  try {
    const cfg = fs.readFileSync(path.join(ompHomeEarly(), ".omp", "agent", "config.yml"), "utf8");
    const block = /^theme:\s*\n((?:[ \t]+\S.*\n?)+)/m.exec(cfg)?.[1] ?? "";
    dark = /^\s*dark:\s*["']?([\w.-]+)/m.exec(block)?.[1] ?? dark;
    light = /^\s*light:\s*["']?([\w.-]+)/m.exec(block)?.[1] ?? light;
    const single = /^theme:\s*["']?([\w.-]+)["']?\s*$/m.exec(cfg)?.[1];
    if (single) dark = light = single;
  } catch {}
  return { dark: loadOmpTheme(dark) ?? loadOmpTheme("dark"), light: loadOmpTheme(light) ?? loadOmpTheme("light") };
}

let ompTheme = ompThemes();
let ompThemeKey = JSON.stringify(ompTheme);
let themeReloadTimer: ReturnType<typeof setTimeout> | null = null;
const themeWatchers: fs.FSWatcher[] = [];

function reloadOmpTheme() {
  const next = ompThemes();
  const key = JSON.stringify(next);
  if (key === ompThemeKey) return;
  ompTheme = next;
  ompThemeKey = key;
  broadcast({ t: "omp_theme", ompTheme });
}

function scheduleThemeReload() {
  if (themeReloadTimer) clearTimeout(themeReloadTimer);
  themeReloadTimer = setTimeout(() => {
    themeReloadTimer = null;
    reloadOmpTheme();
  }, 80);
}

function watchOmpTheme() {
  const agentDir = path.join(ompHomeEarly(), ".omp", "agent");
  for (const dir of [agentDir, path.join(agentDir, "themes")]) {
    try {
      if (!fs.existsSync(dir)) continue;
      const w = fs.watch(dir, (_ev, name) => {
        if (dir === agentDir && name && String(name) !== "config.yml") return;
        scheduleThemeReload();
      });
      w.on("error", () => {});
      themeWatchers.push(w);
    } catch {}
  }
}

// The view's look: dark or light and its background and text colours, which omp asks
// for (hello's `dark`, OSC 10/11) to pick its own. `--dark 0|1` at start, `theme` from
// the view after; a change reaches omp as a TSP `theme` event.
const look = { dark: opts.dark !== "0", bg: "rgb:1c1c/1e1e/2424", fg: "rgb:dada/dcdc/e0e0" };
/** "#rrggbb" as an xterm colour reply ("rgb:rrrr/gggg/bbbb"), or null. */
function xtermRgb(hex: unknown): string | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(String(hex ?? ""));
  return m ? `rgb:${m.slice(1, 4).map((c) => c + c).join("/")}` : null;
}

// ─── surfaces ───────────────────────────────────────────────────────────────
interface Surface {
  id: string;
  mode: string;
  title?: string;
  role?: string;
  open: boolean;
  doc: TspDoc;
  seq: number;
}
const surfaces = new Map<string, Surface>();
/** Blob id → file path relative to appHome (or absolute when appHome is unknown). */
const blobs = new Map<string, string>();
let title = "omp";
let status = ""; // OSC 7501 state
let exited: number | null = null;
let surfacesSeen = false;

const MIME_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg" };

/** Blob id → its pixel size, when its format tells (images omp sends without w/h). */
const blobSizes = new Map<string, { w: number; h: number }>();
for (const f of fs.readdirSync(blobDir)) {
  const m = /^([0-9a-f]{64})\.(\w+)$/.exec(f);
  if (!m) continue;
  const file = path.join(blobDir, f);
  blobs.set(m[1]!, blobRef(file));
  try {
    // The header is near the start; a JPEG's frame can follow tens of KB of metadata.
    const head = Buffer.alloc(m[2] === "jpg" ? 65536 : 64);
    const fd = fs.openSync(file, "r");
    const n = fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);
    const size = imageSize(head.subarray(0, n));
    if (size) blobSizes.set(m[1]!, size);
  } catch {}
}

function blobRef(abs: string): string {
  const home = appHome.replace(/\/+$/, "");
  return home && abs.startsWith(`${home}/`) ? abs.slice(home.length + 1) : abs;
}

// ─── the program ────────────────────────────────────────────────────────────
const parser = new OutputParser();
const env = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", TERN_BLOB_DIR: blobDir } as Record<string, string>;
delete env.TERM_PROGRAM; // not Tern: no optimistic start, omp waits for the real hello reply
delete env.OMPCODE;
// The Herdr lab runs its core under a scratch HOME; omp keeps the real one (auth, sessions).
const ompHome = process.env.OMP_NATIVE_HOME || os.homedir();
env.HOME = ompHome;
delete env.OMP_NATIVE_HOME;
// A Windows pty passes no TSP: conpty.ts, loaded into omp, wraps it. The quotes go around the
// whole option, the one form Bun takes for a path with spaces.
if (process.platform === "win32") {
  const shim = path.join(import.meta.dir, "conpty.ts").replaceAll("\\", "/");
  env.BUN_OPTIONS = `${env.BUN_OPTIONS ?? ""} "--preload=${shim}"`.trim();
}
const proc = Bun.spawn(command, {
  cwd: process.cwd(),
  env,
  terminal: {
    cols,
    rows,
    data(_term, data) {
      // While a terminal program owns the pane, its bytes go to our own terminal as they are.
      if (passthrough) process.stdout.write(data);
      for (const m of parser.push(data)) onOutput(m);
    },
  },
});

function toPty(s: string) {
  if (exited !== null) return;
  proc.terminal!.write(s);
}

// ─── passthrough ────────────────────────────────────────────────────────────
// When omp hands its pane to a terminal program (a `suspend`, or no open surface while
// omp runs: `!` interactive commands, Ctrl+G $EDITOR), that program needs a real
// terminal. Ours is one: herdr-core's terminal running this host. Its output goes there
// raw, its keys come back from there, and the view shows that terminal meanwhile.
let passthrough = false;
const ownTerminal = process.env.HC_TERMINAL_ID ?? null;

// omp's context fill and model, as shown in its composer, on our terminal's labels:
// Herdr's Agents list draws them (a context badge) like any omp agent's.
let labelKey = "";
let labeling = false;
function publishLabels(doc: TspDoc) {
  if (!ownTerminal || labeling) return;
  const args = Object.entries(contextLabels(doc)).map(([k, v]) => `${k}=${v}`);
  const key = args.join(" ");
  if (!args.length || key === labelKey) return;
  labelKey = key;
  labeling = true;
  const p = Bun.spawn(["hc", "label", ownTerminal, ...args], { stdout: "ignore", stderr: "ignore" });
  p.exited.then((code) => {
    labeling = false;
    if (code !== 0) labelKey = "";
  });
}

function gridOwned(): boolean {
  if (!surfacesSeen || exited !== null) return false;
  const live = [...surfaces.values()].filter((s) => s.open);
  return live.length === 0 || live.some((s) => s.doc.suspended);
}

let passthroughTimer: ReturnType<typeof setTimeout> | null = null;

/** Grid ownership settles before the view is told: omp closes its surface just before it
 *  exits, and an external editor's window should not flash open for that. */
function updatePassthrough() {
  if (gridOwned() === passthrough) return;
  if (passthroughTimer) return;
  passthroughTimer = setTimeout(() => {
    passthroughTimer = null;
    applyPassthrough();
  }, passthrough ? 0 : 400);
}

function applyPassthrough() {
  const on = gridOwned();
  if (on === passthrough) return;
  passthrough = on;
  if (on) {
    process.stdout.write("\x1b[2J\x1b[H");
    const c = process.stdout.columns || cols;
    const r = process.stdout.rows || rows;
    proc.terminal?.resize(c, r);
  } else {
    proc.terminal?.resize(cols, rows);
    process.stdout.write("\x1b[2J\x1b[H");
  }
  broadcast({ t: "passthrough", on, terminal: ownTerminal });
}

if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
  process.stdin.on("data", (d: Buffer) => {
    if (passthrough) toPty(d.toString("utf8"));
  });
  // Not SIGWINCH: its listeners can run before stdout has the new size.
  process.stdout.on("resize", () => {
    if (passthrough) proc.terminal?.resize(process.stdout.columns || cols, process.stdout.rows || rows);
  });
}

function sendEvent(ev: Record<string, unknown>) {
  record("in", { verb: "e", body: ev });
  toPty(`\x1b_tsp;e;${JSON.stringify(ev)}\x1b\\`);
}

function reply(r: Record<string, unknown>) {
  record("in", { verb: "r", body: r });
  toPty(`\x1b_tsp;r;${JSON.stringify(r)}\x1b\\`);
}

type Json = Record<string, unknown>;

const PROBES = new Set(["da1", "da2", "osc10", "osc11", "dsr", "decrqm", "kitty"]);

// The kitty keyboard protocol's flag stack. The view encodes keys for flag 1
// (disambiguate escape codes) only, so that is all a push can turn on.
const kittyStack: number[] = [];
const kittyFlags = () => kittyStack[kittyStack.length - 1] ?? 0;

function onOutput(m: OutMsg) {
  // In passthrough our terminal (herdr-core) answers the program's probes itself.
  if (passthrough && PROBES.has(m.type) && !(m.type === "da1" && m.omp)) return;
  switch (m.type) {
    case "tsp":
      onTsp(m.verb, m.params, m.body);
      return;
    case "da1":
      toPty("\x1b[?62;22;52c");
      return;
    case "da2":
      toPty("\x1b[>1;10;0c");
      return;
    case "osc11":
      toPty(`\x1b]11;${look.bg}\x1b\\`);
      return;
    case "osc10":
      toPty(`\x1b]10;${look.fg}\x1b\\`);
      return;
    case "dsr":
      toPty(`\x1b[${rows};1R`);
      return;
    case "decrqm":
      toPty(`\x1b[?${m.mode};0$y`);
      return;
    case "kitty": {
      if (m.op === "query") {
        toPty(`\x1b[?${kittyFlags()}u`);
        return;
      }
      if (m.op === "push") kittyStack.push(m.flags & 1);
      else if (m.op === "pop") kittyStack.splice(Math.max(0, kittyStack.length - Math.max(1, m.flags)));
      else {
        const cur = kittyFlags();
        const want = m.flags & 1;
        const next = m.mode === 2 ? cur | want : m.mode === 3 ? cur & ~want : want;
        if (kittyStack.length) kittyStack[kittyStack.length - 1] = next;
        else kittyStack.push(next);
      }
      broadcast({ t: "keys", kitty: kittyFlags() });
      return;
    }
    case "title":
      title = m.text;
      // Pass it on to our own terminal (herdr-core), so its title shows omp's.
      process.stdout.write(`\x1b]2;${m.text}\x1b\\`);
      broadcast({ t: "title", title });
      return;
    case "status":
      status = m.text;
      // OSC 7501 as omp sent it: herdr-core reads the agent's state (working/blocked/idle) from it.
      process.stdout.write(`\x1b]7501;${m.text}\x1b\\`);
      broadcast({ t: "status", status });
      return;
    case "clipboard":
      broadcast({ t: "clipboard", text: m.text });
      return;
    case "text":
      broadcast({ t: "grid", text: m.text });
      return;
  }
}

function onTsp(verb: string, params: Record<string, string>, body: string) {
  if (verb === "b") {
    onBlob(params, body);
    return;
  }
  let value: Json;
  try {
    value = asJson(JSON.parse(body));
  } catch (e) {
    sendEvent({ ev: "error", msg: `malformed ${verb} body: ${String(e)}` });
    return;
  }
  record("out", { verb, body: value });
  switch (verb) {
    case "q":
      // Only for a protocol version both speak; silence leaves the program a plain terminal.
      if (value.q === "hello" && (!Array.isArray(value.v) || value.v.includes(1))) {
        reply({
          r: "hello", v: 1, term: "herdr-omp-native", ver: "0.2.0", kinds: KINDS, features: FEATURES,
          apc: 65536, credits: 4, cols, cell: { w: 8, h: 17 }, dark: look.dark, reduceMotion: false, hour12: false,
        });
      } else if (value.q === "blobs") {
        const ids: string[] = Array.isArray(value.ids) ? value.ids : [];
        reply({ r: "blobs", have: ids.filter((id) => admitCachedBlob(String(id))) });
      }
      return;
    case "o": {
      const id = String(value.id ?? "");
      if (!id) return sendEvent({ ev: "error", msg: "o without id" });
      const old = surfaces.get(id);
      if (value.adopt) {
        if (!old) return sendEvent({ ev: "gone", ids: [id] });
        // Adopting the live one does nothing; otherwise it takes over like a new surface.
        if (old.open) return;
        replaceLive(old.mode, id);
        old.open = true;
        if (typeof value.title === "string") old.title = value.title;
        if (typeof value.role === "string") old.role = value.role;
        broadcast({ t: "o", sf: surfaceWire(old) });
        updatePassthrough();
        return;
      }
      if (value.mode != null && value.mode !== "inline" && value.mode !== "screen") {
        return sendEvent({ ev: "error", sf: id, msg: `unknown surface mode ${JSON.stringify(value.mode)}` });
      }
      const mode = value.mode === "screen" ? "screen" : "inline";
      replaceLive(mode, id);
      const s: Surface = { id, mode, title: value.title as string | undefined, role: value.role as string | undefined, open: true, doc: new TspDoc(id), seq: 0 };
      surfaces.set(id, s);
      surfacesSeen = true;
      broadcast({ t: "o", sf: surfaceWire(s) });
      sendEvent({ ev: "resize", sf: id, cols, cell: { w: 8, h: 17 }, visible: true });
      updatePassthrough();
      return;
    }
    case "x": {
      const s = surfaces.get(String(value.id));
      if (s) closeSurface(s, value.keep !== false);
      updatePassthrough();
      return;
    }
    case "f": {
      const s = surfaces.get(String(value.sf));
      if (!s || !s.open) return sendEvent({ ev: "error", sf: value.sf, s: value.s, msg: "unknown or closed surface" });
      const seq = Number(value.s) || 0;
      const errors = s.doc.applyOps(value.ops);
      publishLabels(s.doc);
      // (applyOps reports a non-array `ops` as one error)
      for (const e of errors) sendEvent({ ev: "error", sf: s.id, s: value.s, op: e.op, msg: e.msg });
      s.seq = seq;
      broadcast({ t: "f", sf: s.id, s: seq, ops: value.ops });
      sendEvent({ ev: "ack", sf: s.id, s: seq });
      updatePassthrough();
      return;
    }
    default:
      return;
  }
}

function asJson(v: unknown): Json {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object");
  return v as Json;
}

function closeSurface(s: Surface, keep: boolean) {
  s.open = false;
  if (!keep || s.mode === "screen") surfaces.delete(s.id);
  else for (const r of ["dock", "layer"]) if (s.doc.get(r)) s.doc.applyOp(["del", r]);
  broadcast({ t: "x", id: s.id, keep: keep && s.mode !== "screen" });
  // Kept surfaces wait for an adopt; only the newest few are worth their memory.
  const kept = [...surfaces.values()].filter((x) => !x.open);
  for (const x of kept.slice(0, Math.max(0, kept.length - KEPT_MAX))) {
    surfaces.delete(x.id);
    broadcast({ t: "x", id: x.id, keep: false });
  }
}

/** A surface of `mode` takes the screen: the live one of that mode closes (an inline one
 *  kept, as TSP says), and a new inline one also drops a live screen surface. */
function replaceLive(mode: string, id: string) {
  for (const s of [...surfaces.values()]) {
    if (!s.open || s.id === id) continue;
    if (s.mode === mode || (mode === "inline" && s.mode === "screen")) closeSurface(s, s.mode !== "screen");
  }
}
const KEPT_MAX = 2;

const BLOB_MAX = 16 * 1024 * 1024;

function storeBlob(bytes: Buffer, extHint?: string | null, aliasId?: string) {
  const id = createHash("sha256").update(bytes).digest("hex");
  const ext = extHint || imageExt(bytes) || "bin";
  const file = path.join(blobDir, `${id}.${ext}`);
  if (!fs.existsSync(file)) writePrivate(file, bytes);
  else fs.utimesSync(file, new Date(), new Date()); // sent again: in use, not pruned
  const ref = blobRef(file);
  blobs.set(id, ref);
  if (aliasId && aliasId !== id) blobs.set(aliasId, ref);
  const size = ext === "svg" ? svgSize(bytes.toString("utf8")) : imageSize(bytes);
  if (size) {
    blobSizes.set(id, size);
    if (aliasId && aliasId !== id) blobSizes.set(aliasId, size);
  }
  broadcast({ t: "blob", id, path: ref, size });
  if (aliasId && aliasId !== id) broadcast({ t: "blob", id: aliasId, path: ref, size });
  return { id, path: ref, size };
}

/** Verifies a blob the program wrote directly into TERN_BLOB_DIR/<sha256>, admits it into
 *  the typed blob cache and notifies connected views. */
function admitCachedBlob(id: string): boolean {
  if (blobs.has(id)) return true;
  if (!/^[0-9a-f]{64}$/.test(id)) return false;
  const raw = path.join(blobDir, id);
  try {
    const st = fs.statSync(raw);
    if (!st.isFile() || st.size > BLOB_MAX) return false;
    const bytes = fs.readFileSync(raw);
    if (createHash("sha256").update(bytes).digest("hex") !== id) return false;
    storeBlob(bytes);
    try { fs.unlinkSync(raw); } catch {}
    return true;
  } catch {
    return false;
  }
}

function onBlob(params: Record<string, string>, body: string) {
  const bytes = Buffer.from(body, "base64");
  try {
    storeBlob(bytes, MIME_EXT[params.mime ?? ""] ?? null, params.id);
  } catch (e) {
    console.error("blob write failed", e);
    return;
  }
  record("out", { verb: "b", params, bytes: bytes.length });
}

/** Resolves a `media` node's path (working tree, or a git `rev`) into a displayable image
 *  cached in blobDir, or reports why it can't be previewed inline. */
async function resolveMedia(mediaPath: string, rev: string | null) {
  const abs = path.isAbsolute(mediaPath) ? mediaPath : path.resolve(process.cwd(), mediaPath);
  let bytes: Buffer;
  if (rev) {
    const dir = path.dirname(abs);
    const top = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    if (top.exitCode !== 0) return { ok: false, reason: "Not in a git repository", abs };
    const root = top.stdout.toString("utf8").trim();
    const rel = path.relative(root, abs).split(path.sep).join("/");
    // The rev is the program's: never an option of git's.
    const r = Bun.spawnSync(["git", "show", "--end-of-options", `${rev}:${rel}`], { cwd: root, stdout: "pipe", stderr: "pipe" });
    if (r.exitCode !== 0) return { ok: false, reason: `Not found at ${rev}`, abs };
    if (r.stdout.byteLength > BLOB_MAX) return { ok: false, reason: "Too large", abs };
    bytes = Buffer.from(r.stdout);
  } else {
    let st: fs.Stats;
    try { st = fs.statSync(abs); } catch { return { ok: false, reason: "Not found", abs }; }
    if (!st.isFile()) return { ok: false, reason: "Not a file", abs };
    if (st.size > BLOB_MAX) return { ok: false, reason: "Too large", abs };
    try { bytes = fs.readFileSync(abs); } catch { return { ok: false, reason: "Can't read file", abs }; }
  }
  const ext = imageExt(bytes);
  if (!ext) return { ok: false, reason: "No preview", abs };
  const stored = storeBlob(bytes, ext);
  return { ok: true, kind: "image", path: stored.path, size: stored.size, abs };
}

function surfaceWire(s: Surface) {
  return { id: s.id, mode: s.mode, title: s.title, role: s.role, open: s.open, seq: s.seq, doc: s.doc.snapshot() };
}

// ─── clients ────────────────────────────────────────────────────────────────
const token = randomBytes(16).toString("hex");
interface ClientData {
  authed: boolean;
  /** Decodes across chunk edges, so a character split between two reads stays whole. */
  dec: TextDecoder;
  buf: string;
  /** Where the next newline search starts in `buf` (everything before has none). */
  scan: number;
  /** Bytes the socket hasn't taken yet, in order, and their total. */
  pending: Uint8Array[];
  queued: number;
}
/** A client that hasn't authenticated gets this long and this many bytes. */
const AUTH_MS = 3000;
const AUTH_BYTES = 4096;
/** An authenticated client's longest line (a big paste), and the most output it may leave
 *  unread: past that it is dropped, and reconnecting gives it a fresh snapshot. */
const LINE_MAX = 32 << 20;
const QUEUE_MAX = 64 << 20;
const clients = new Set<Socket<ClientData>>();

function snapshot() {
  return {
    t: "snap",
    surfaces: [...surfaces.values()].map(surfaceWire),
    blobs: Object.fromEntries(blobs),
    sizes: Object.fromEntries(blobSizes),
    title,
    status,
    exited,
    cols,
    grid: gridTail,
    passthrough,
    terminal: ownTerminal,
    kitty: kittyFlags(),
    ompTheme,
  };
}

/** Sends one message (an object, or a broadcast's bytes made once for every client). */
function send(sock: Socket<ClientData>, msg: unknown) {
  const bytes = msg instanceof Uint8Array ? msg : Buffer.from(`${JSON.stringify(msg)}\n`);
  const d = sock.data;
  const n = d.pending.length ? 0 : Math.max(0, sock.write(bytes));
  if (n >= bytes.length) return;
  d.pending.push(n ? bytes.subarray(n) : bytes);
  d.queued += bytes.length - n;
  if (d.queued > QUEUE_MAX) {
    d.pending = [];
    d.queued = 0;
    sock.end();
  }
}

let gridTail = "";
function broadcast(msg: { t: string; [k: string]: unknown }) {
  if (msg.t === "grid") {
    gridTail = (gridTail + String(msg.text)).slice(-8000);
    if (surfacesSeen && [...surfaces.values()].some((s) => s.open && !s.doc.suspended)) return;
  }
  let bytes: Uint8Array | null = null;
  for (const c of clients) if (c.data.authed) send(c, (bytes ??= Buffer.from(`${JSON.stringify(msg)}\n`)));
}

function onClientLine(sock: Socket<ClientData>, line: string) {
  let msg: Json;
  try {
    msg = asJson(JSON.parse(line));
  } catch {
    return;
  }
  if (!sock.data.authed) {
    if (msg?.t !== "auth" || msg.token !== token) {
      sock.end();
      return;
    }
    sock.data.authed = true;
    send(sock, snapshot());
    return;
  }
  switch (msg.t) {
    case "in":
      if (typeof msg.data === "string") toPty(msg.data);
      return;
    case "ev":
      if (msg.ev && typeof msg.ev === "object" && typeof (msg.ev as Json).ev === "string") sendEvent(msg.ev as Json);
      return;
    case "theme": {
      const bg = xtermRgb(msg.bg);
      const fg = xtermRgb(msg.fg);
      if (bg) look.bg = bg;
      if (fg) look.fg = fg;
      const dark = msg.dark !== false;
      if (dark === look.dark) return;
      look.dark = dark;
      sendEvent({ ev: "theme", dark });
      return;
    }
    case "size": {
      const c = Math.max(20, Math.min(400, Math.floor(Number(msg.cols) || cols)));
      const r = Math.max(5, Math.min(200, Math.floor(Number(msg.rows) || rows)));
      if (c === cols && r === rows) return;
      cols = c;
      rows = r;
      if (!passthrough) proc.terminal!.resize(cols, rows);
      for (const s of surfaces.values()) if (s.open) sendEvent({ ev: "resize", sf: s.id, cols, cell: { w: 8, h: 17 }, visible: true });
      return;
    }
    case "kill":
      proc.kill("SIGTERM");
      setTimeout(() => proc.kill("SIGKILL"), 3000).unref();
      return;
    case "media": {
      const key = typeof msg.key === "string" ? msg.key : "";
      const p = typeof msg.path === "string" ? msg.path : "";
      const rev = typeof msg.rev === "string" && msg.rev ? msg.rev : null;
      if (!key || !p) return;
      resolveMedia(p, rev).then((res) => send(sock, { t: "media", key, ...res })).catch(() => send(sock, { t: "media", key, ok: false, reason: "Can't read file" }));
      return;
    }
    case "run_code": {
      const id = typeof msg.id === "string" ? msg.id : "";
      const shell = typeof msg.shell === "string" && ["sh", "bash", "zsh"].includes(msg.shell) ? msg.shell : "bash";
      const code = typeof msg.code === "string" ? msg.code : "";
      if (!id || !code) return;
      startSnippet(id, shell, code, typeof msg.cwd === "string" ? msg.cwd : null);
      return;
    }
    case "stop_code": {
      const child = snippets.get(typeof msg.id === "string" ? msg.id : "");
      if (child) stopSnippet(child);
      return;
    }
    // A prompt from another client (Herdline on a phone): omp's own atomic `send`, which keeps a
    // displaced draft for recall, to the live composer. With images, which only omp's paste
    // attaches, into an empty composer only: each image path and the text pasted as the
    // terminal would paste them, then Enter, which omp queues behind its pending image reads.
    // Answered with whether it went to omp.
    case "prompt":
    case "stop":
    case "state": {
      const id = typeof msg.id === "string" ? msg.id : "";
      if (msg.t === "state") {
        send(sock, { t: "state", id, ok: true, status, idle: /(^|:)state=(idle|done)(:|$)/.test(status) });
        return;
      }
      const text = typeof msg.text === "string" ? msg.text : "";
      const images = Array.isArray(msg.images) ? msg.images.filter((p): p is string => typeof p === "string" && path.isAbsolute(p)) : [];
      const editor = liveEditor();
      const prompt = msg.t === "prompt";
      const why = !editor
        ? "no_composer"
        : prompt && !text.trim() && images.length === 0
          ? "empty"
          : prompt && editor.node.p.sendable !== true
            ? "not_sendable"
            : prompt && images.length > 0 && String(editor.node.p.text ?? "") !== ""
              ? "draft"
              : null;
      if (why || !editor) {
        send(sock, { t: msg.t, id, ok: false, reason: why });
        return;
      }
      if (!prompt) sendEvent({ ev: "action", sf: editor.sf, id: editor.node.id, act: "interrupt" });
      else if (images.length === 0) sendEvent({ ev: "send", sf: editor.sf, id: editor.node.id, text });
      else {
        for (const pasted of [...images, ...(text ? [text] : [])]) toPty(`\x1b[200~${pasted}\x1b[201~`);
        toPty("\r");
      }
      send(sock, { t: msg.t, id, ok: true, status });
      return;
    }
  }
}

const snippets = new Map<string, Subprocess>();
const SNIPPET_MAX = 256 * 1024;

/** Ends a snippet with everything it started (it leads its own process group). */
function stopSnippet(child: Subprocess) {
  const signal = (sig: NodeJS.Signals) => {
    try {
      if (process.platform === "win32") child.kill(sig);
      else process.kill(-child.pid, sig);
    } catch {}
  };
  signal("SIGTERM");
  setTimeout(() => signal("SIGKILL"), 1500).unref();
}

function startSnippet(id: string, shell: string, code: string, relCwd: string | null) {
  const prev = snippets.get(id);
  if (prev) { snippets.delete(id); stopSnippet(prev); }
  const cwd = relCwd ? (path.isAbsolute(relCwd) ? relCwd : path.resolve(process.cwd(), relCwd)) : process.cwd();
  const startedAt = Date.now();
  let child: Subprocess;
  try {
    child = Bun.spawn([shell, "-c", code], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: process.platform !== "win32" });
  } catch (e) {
    broadcast({ t: "code_done", id, code: 1, took: 0, error: String(e) });
    return;
  }
  snippets.set(id, child);
  let kept = 0;
  const pump = async (stream: ReadableStream<Uint8Array> | null | number | undefined) => {
    if (!stream || typeof stream === "number") return;
    const reader = stream.getReader();
    const dec = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const text = dec.decode(value, { stream: true });
        if (!text) continue;
        kept += text.length;
        if (kept <= SNIPPET_MAX && snippets.get(id) === child) broadcast({ t: "code_out", id, text });
      }
    } catch {}
  };
  Promise.all([pump(child.stdout), pump(child.stderr), child.exited]).then(([, , exitCode]) => {
    if (snippets.get(id) !== child) return; // run again meanwhile: the new run reports
    snippets.delete(id);
    broadcast({ t: "code_done", id, code: exitCode ?? 0, took: Date.now() - startedAt });
  });
}

/** omp's composer editor on an open, live surface: the node a `send` addresses. */
function liveEditor(): { sf: string; node: { id: string; p: Record<string, unknown> } } | null {
  if (exited !== null) return null;
  for (const s of surfaces.values()) {
    if (!s.open || s.doc.suspended) continue;
    for (const node of s.doc.index.values()) if (node.k === "editor" && "sendable" in node.p) return { sf: s.id, node };
  }
  return null;
}

const server = Bun.listen<ClientData>({
  hostname: "127.0.0.1",
  port: 0,
  socket: {
    open(sock) {
      sock.data = { authed: false, dec: new TextDecoder(), buf: "", scan: 0, pending: [], queued: 0 };
      clients.add(sock);
      setTimeout(() => {
        if (!sock.data.authed) sock.end();
      }, AUTH_MS).unref();
    },
    data(sock, data) {
      const d = sock.data;
      d.buf += d.dec.decode(data, { stream: true });
      let nl: number;
      while ((nl = d.buf.indexOf("\n", d.scan)) >= 0) {
        const line = d.buf.slice(0, nl);
        d.buf = d.buf.slice(nl + 1);
        d.scan = 0;
        if (line.trim()) onClientLine(sock, line);
        if (!clients.has(sock)) return;
      }
      d.scan = d.buf.length;
      if (d.buf.length > (d.authed ? LINE_MAX : AUTH_BYTES)) sock.end();
    },
    drain(sock) {
      const d = sock.data;
      while (d.pending.length) {
        const bytes = d.pending[0]!;
        const n = Math.max(0, sock.write(bytes));
        d.queued -= n;
        if (n < bytes.length) {
          d.pending[0] = bytes.subarray(n);
          return;
        }
        d.pending.shift();
      }
    },
    close(sock) {
      clients.delete(sock);
    },
    error(sock) {
      clients.delete(sock);
    },
  },
});

// ─── state file and session tracking ───────────────────────────────────────
const started = Date.now();
let session: string | null = opts.resume || null;

function writeState() {
  if (!statePath) return;
  const st = { port: server.port, token, pid: process.pid, omp: proc.pid, session, cwd: process.cwd(), started };
  privateDir(path.dirname(statePath));
  writePrivate(statePath, JSON.stringify(st));
  // Outlives the host: the next host for this pane resumes it.
  if (session) writePrivate(`${statePath}.session`, session);
}
writeState();
console.log(`omp-native host on 127.0.0.1:${server.port}, omp pid ${proc.pid}`);
console.log("This terminal carries the omp session drawn in the omp-native pane of this tab.");
console.log("It sits under that pane so Herdr can show omp's status; closing it ends the session.");

/** omp's session file: the .jsonl directly in a cwd folder of ~/.omp/agent/sessions/ that
 *  omp holds open (Linux /proc; it follows /resume and /new inside omp; its subagents'
 *  transcripts one folder deeper are not it). Without /proc (macOS, Windows): while none is known
 *  yet, the newest one created since we started in this cwd's folders. */
function findSession(): string | null {
  const root = sessionsRoot;
  if (fs.existsSync("/proc/self/fd")) {
    const pids = [String(proc.pid)];
    try {
      for (const d of fs.readdirSync("/proc")) {
        if (!/^\d+$/.test(d)) continue;
        const stat = fs.readFileSync(`/proc/${d}/stat`, "utf8");
        const ppid = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1];
        if (ppid === String(proc.pid)) pids.push(d);
      }
    } catch {}
    for (const pid of pids) {
      try {
        for (const fd of fs.readdirSync(`/proc/${pid}/fd`)) {
          const target = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
          if (isSessionFile(root, target)) return target;
        }
      } catch {}
    }
    // Between writes omp may hold none open: keep the one we know.
    return null;
  }
  if (session) return null;
  let best: { f: string; m: number } | null = null;
  const head = Buffer.alloc(4096);
  for (const dir of sessionDirs(root, process.cwd(), ompHome)) {
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue;
      const f = path.join(dir, n);
      try {
        const st = fs.statSync(f);
        // Ours: created after omp started (another omp in this folder may be writing its own).
        if (st.birthtimeMs < started - 2000) continue;
        // The session header (after a title line) names its cwd.
        const fd = fs.openSync(f, "r");
        const len = fs.readSync(fd, head, 0, head.length, 0);
        fs.closeSync(fd);
        if (!head.toString("utf8", 0, len).includes(`"cwd":${JSON.stringify(process.cwd())}`)) continue;
        if (!best || st.mtimeMs > best.m) best = { f, m: st.mtimeMs };
      } catch {}
    }
  }
  return best?.f ?? null;
}

watchOmpTheme();

const sessionTimer = setInterval(() => {
  const f = findSession();
  if (f && f !== session) {
    session = f;
    writeState();
  }
}, 5000);

proc.exited.then((code) => {
  exited = code ?? 0;
  if (passthrough) {
    passthrough = false;
    broadcast({ t: "passthrough", on: false, terminal: ownTerminal });
  }
  clearInterval(sessionTimer);
  if (themeReloadTimer) clearTimeout(themeReloadTimer);
  for (const w of themeWatchers) { try { w.close(); } catch {} }
  themeWatchers.length = 0;
  for (const child of snippets.values()) stopSnippet(child);
  snippets.clear();
  broadcast({ t: "exit", code: exited });
  try {
    if (statePath) fs.unlinkSync(statePath);
  } catch {}
  setTimeout(() => process.exit(0), 300);
});

for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(sig, () => {
    proc.kill("SIGTERM");
    setTimeout(() => proc.kill("SIGKILL"), 3000);
  });
}
