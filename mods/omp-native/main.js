// omp-native: omp's own native UI (the Tern Surface Protocol surfaces it
// describes) drawn in a Herdr tab.
//
//   mod.open / palette "omp (native): new session"  → opens a tab whose pane is
//                                                    this mod, then closes itself
//   a pane with props { id, cwd }                    → that session
//
// The session lives in a host process (host.ts under bun, a background
// herdr-core terminal) that runs omp on its own pty, answers its TSP probe and
// keeps its surfaces. This view connects to the host over a local TCP socket,
// mirrors the documents and sends keys and pointer events back.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, Textarea } from "gpui-base";
import { hc, exec, run, theme, props, openOverlay, closeOverlay, appHome, home, focused, spaces, panes, terminals, readTextFile, writeTextFile, settings, checking, shared, setShared, notify, playSound, window as appWindow, nextCommand, fonts } from "herdr";
import { switchCandidate, switchView } from "./switch-view.js";
import { hashText, svgSize, themedSvg } from "./svgpicture.js";
import net from "net";
import { fps_monitor } from "gpui-fps";
import { TspDoc, plain } from "./doc.js";
import { chordKey, keyBytes, pasteBytes } from "./keys.js";
import { parseAnsi } from "./ansi.js";
import { Renderer, withPalette } from "./render.js";
import { isDark } from "./palette.js";
import { MOD, resolvePane, strayHosts, liveMap } from "./panes.js";
import { drawPicker, drawPrefs } from "./sheets.js";
import { Lines } from "./lines.js";
import { MARGIN, MEASURE, MOUNT_AHEAD, guessOf, heightsOf, pageTarget, windowOf } from "./virtual.js";
import { cleanTitle } from "./sessions.js";
import { Composer } from "./composer.js";
import { collectWorkChanges, groupTranscript } from "./work.js";
import { formatQuote } from "./mdlinks.js";

/** Session id → pane id for every copy (localStorage is shared and kept across restarts). */
const readPaneMap = () => {
  try {
    return JSON.parse(localStorage.getItem("panes") ?? "{}") ?? {};
  } catch {
    return {};
  }
};
const writePaneMap = (map) => {
  const text = JSON.stringify(map);
  if (localStorage.getItem("panes") !== text) localStorage.setItem("panes", text);
};
/** bun's and omp's paths, once found (tools()). */
let TOOLS = null;
/** The Tab chords go into Herdr's keymap once, not once per copy. */
let KEYS_BOUND = false;
/** When a copy last swept the pane map and stray hosts (shared by all copies). */
let SWEPT = 0;
/** Hosts seen without a view, by address → first seen (strayHosts), whichever copy swept. */
const STRAYS = {};
const LOGO = `mods/${MOD}/logo.svg`;
/** Tern's reader measure: the max width of floating cards and the suspended-program card. */
const COLUMN = 880;
/** Chat width, as Tern's setting: the transcript's measure and the composer's (144 px inside
 *  it); full is the pane's. Shared by every copy and kept across restarts. */
const WIDTHS = { normal: [880, 736], wide: [1000, 856], full: [Infinity, Infinity] };
const WIDTH_KEY = "omp-native.width";
const widthName = () => (Object.hasOwn(WIDTHS, shared(WIDTH_KEY)) ? shared(WIDTH_KEY) : "normal");
const measure = () => WIDTHS[widthName()];
/** A column `w` px at most, centred; an infinite one fills the row. */
const capped = (el, w) => (Number.isFinite(w) ? el.max_w(w) : el);
/** Chords GPUI would use for focus traversal, sent to omp as the bytes a terminal sends. */
const TAB_KEYS = [["tab", "omp_native_tab", "\t"], ["shift-tab", "omp_native_backtab", "\x1b[Z"]];
/** Keys the composer's text area would take for itself that are omp's (send, stop, complete,
 *  history, paste, paging): bound over its own bindings, as [chord, action, context, bytes].
 *  `hist`: completions are open or the draft is empty (Up/Down are omp's then); `nosel`: no
 *  selection to copy (Ctrl+C stops omp). Bytes null: handled here (paging). */
const IN_COMPOSER = "OmpComposer > Input";
const COMPOSER_KEYS = [
  ["enter", "omp_native_enter", IN_COMPOSER, "\r"],
  ["escape", "omp_native_escape", IN_COMPOSER, "\x1b"],
  ["tab", "omp_native_tab", IN_COMPOSER, "\t"],
  ["shift-tab", "omp_native_backtab", IN_COMPOSER, "\x1b[Z"],
  ["ctrl-v", "omp_native_paste", IN_COMPOSER, "\x16"],
  ["ctrl-c", "omp_native_stop", `(OmpComposer && nosel) > Input`, "\x03"],
  ["up", "omp_native_up", `(OmpComposer && hist) > Input`, "\x1b[A"],
  ["down", "omp_native_down", `(OmpComposer && hist) > Input`, "\x1b[B"],
  ["pageup", "omp_native_pageup", IN_COMPOSER, null],
  ["pagedown", "omp_native_pagedown", IN_COMPOSER, null],
];

const home_ = () => appHome().replace(/\/+$/, "");
const WINDOWS = () => /^[a-z]:/i.test(appHome());
const dataDir = () => `${home_()}/data/${MOD}`;

/** omp's composer: the editor in the dock's composer line. */
function composerNode(doc) {
  const find = (n) => {
    if (n.k === "editor" && n.parent?.p.role === "omp.composer.line") return n;
    for (const c of n.c ?? []) {
      const f = find(c);
      if (f) return f;
    }
    return null;
  };
  const dock = doc.region("dock");
  return dock ? find(dock) : null;
}

/** Counters of the `perf` command's log (render timing, key echo and draw latency). */
function newPerf() {
  return { renders: 0, renderMs: 0, entries: 0, entryMs: 0, since: Date.now(), keyAt: 0, notifiedAt: 0, echo: [], draw: [], spans: 0, dock: [] };
}

/** `title`: a resumed session's title, the tab's name until omp sends one (it doesn't on resume). */
function openSession(cwd, resume, title = null) {
  const name = cleanTitle(title, 40) || "omp";
  run("tab.new", { name, mod: MOD, props: { id: Date.now().toString(36), cwd, ...(resume ? { resume, title: name } : {}) } });
}

/** bun and omp on Windows: the PATH, then ~/.bun/bin. Nulls for what is missing. */
async function windowsTools(names) {
  const dir = `${home().replaceAll("\\", "/")}/.bun/bin`;
  return Promise.all(names.map(async (n) => {
    const where = await exec("where.exe", [`$PATH:${n}.exe`, `${dir}:${n}.exe`], { timeout: 5000 }).catch(() => null);
    return (where?.stdout ?? "").split(/\r?\n/).find((l) => l.trim())?.trim() ?? null;
  }));
}

/** Absolute paths of bun and omp: the app's PATH and ~/.bun/bin first (quick, any shell),
 *  then the person's interactive shell, where tools such as ~/.bun/bin often are only.
 *  Windows has no such shell. The first answer is kept for the session of the app. */
async function tools() {
  if (TOOLS) return TOOLS;
  const names = ["bun", "omp"];
  let found;
  if (WINDOWS()) found = await windowsTools(names);
  else {
    const pick = (out) => {
      const lines = (out ?? "").split("\n").map((l) => l.trim());
      return names.map((n) => lines.findLast((l) => l.startsWith("/") && l.endsWith(`/${n}`)) ?? null);
    };
    const quick = await exec("sh", ["-c", 'for n in "$@"; do command -v "$n" || { [ -x "$HOME/.bun/bin/$n" ] && echo "$HOME/.bun/bin/$n"; }; done', "sh", ...names], { timeout: 5000 }).catch(() => null);
    found = pick(quick?.stdout);
    if (found.includes(null)) {
      const r = await exec("sh", ["-c", `exec "\${SHELL:-sh}" -ic 'command -v ${names.join("; command -v ")}' </dev/null`], { timeout: 15000 }).catch(() => null);
      const more = pick(r?.stdout);
      found = found.map((f, i) => f ?? more[i]);
    }
  }
  const missing = names.filter((_n, i) => !found[i]);
  if (missing.length) throw new Error(`${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not on your PATH${WINDOWS() ? " or in .bun\\bin" : " or your shell's"}`);
  TOOLS = found;
  return found;
}

/** This folder's five newest omp sessions: { path, title, at }. */
async function recentSessions(cwd) {
  const [bun] = await tools();
  return JSON.parse((await exec(bun, [`${home_()}/mods/${MOD}/recent.ts`, cwd], { timeout: 5000 })).stdout);
}

/**
 * One transcript entry as a retained child view. The session view rebuilds an entry
 * only when its node changed (its `rev`) or while it shows a running clock, so a
 * streaming answer redraws one entry rather than the whole transcript.
 */
const ENTRIES = new Map(); // key → { view, id }
class Entry extends View {
  init(p) {
    this.key = p?.key;
  }
  update(p) {
    this.key = p?.key ?? this.key;
  }
  render(cx) {
    const e = ENTRIES.get(this.key);
    return e ? e.view.drawEntry(e.id) : div();
  }
}

export default class OmpNative extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.switchTab) {
      this.switching = true;
      if (!checking()) cx.spawn(async (cx) => {
        try {
          await cx.sleep(100); // Let the menu that opened this dialog finish closing.
          const [bun] = await tools();
          await switchView(p.switchTab, p.pane, bun, readPaneMap(), cx);
          closeOverlay(p.overlay);
        } catch (err) {
          this.switchError = String(err?.message ?? err);
          console.warn(`omp-native: switch: ${this.switchError}`);
          cx.notify();
        }
      });
      return;
    }
    if (p.bar) {
      this.bar = String(p.title ?? "");
      return;
    }
    if (p.chooser) {
      // The launcher's dialog: a new session, or one of this folder's recent ones.
      this.chooser = p.chooser;
      this.fh = cx.focus_handle();
      if (!checking()) cx.spawn(async (cx) => { await cx.sleep(30); this.fh.focus(); });
      return;
    }
    if (!p.id) {
      this.launcher = true;
      if (checking()) return;
      const cwd = focused()?.cwd || spaces().find((s) => s.active)?.folder || home();
      const candidate = switchCandidate(focused()?.tab, focused()?.pane);
      const switchTarget = candidate ? { tab: candidate.tab, pane: candidate.pane, native: candidate.mod === MOD } : null;
      cx.spawn(async () => {
        const recent = await recentSessions(cwd).catch(() => []);
        if (recent.length || switchTarget) {
          openOverlay({ mod: MOD, kind: "dialog", width: 520, height: 150 + Math.min(5, recent.length) * 46 + (switchTarget ? 46 : 0), props: { chooser: { cwd, recent, switchTarget } } });
        } else openSession(cwd, null);
        if (p.overlay) closeOverlay(p.overlay);
      });
      return;
    }
    this.id = String(p.id);
    this.cwd = p.cwd || home();
    /** A session file to continue (the launcher's "continue" choice). */
    this.resume = typeof p.resume === "string" ? p.resume : null;
    /** The tab's name given at opening (a resumed session's title): still ours to rename. */
    this.tabName = typeof p.title === "string" ? p.title : undefined;
    /** Extra omp arguments from the pane's props (`args`: ["--approval-mode", "always-ask"]). */
    this.ompArgs = Array.isArray(p.args) ? p.args.map(String) : [];
    this.launch = p.launch;
    this.surfaces = new Map(); // id → { id, mode, role, title, open, doc }
    this.blobs = new Map();
    this.title = "omp";
    this.status = "";
    this.grid = "";
    this.phase = "connecting"; // connecting | starting | live | exited | lost
    this.error = null;
    this.exitCode = null;
    this.folds = new Map();
    /** Recently copied code blocks: key → expiry timestamp (ms), for the "Copied" label. */
    this.copied = new Map();
    /** Toasts closed here, by id and text (omp keeps one with an action, e.g. Undo, until another replaces it). */
    this.closedToasts = new Set();
    this.menu = null;
    this.selection = null;
    this.outbox = [];
    this.writing = false;
    /** Each transcript entry's drawn height (px, its 20 px gap included), by node id. */
    this.heights = new Map();
    /** When each drawn entry was mounted (its first size report may be partial). */
    this.mountedAt = new Map();
    /** The entries drawn last frame and the scroll offsets they still cover (virtual.js). */
    this.range = null;
    this.follow = true;
    this.size = null;
    this.sentSize = null;
    this.ticking = false;
    this.pickerSel = new Map();
    this.fh = cx.focus_handle();
    this.mainScroll = ScrollHandle.new();
    this.pickerScroll = ScrollHandle.new();
    this.editorScroll = ScrollHandle.new();
    /** omp's composer as a native text area; edits go to omp, omp's own changes come back. */
    this.composer = checking() ? null : new Composer((ev) => { const sf = this.active(); if (sf) this.emit(sf, ev); });
    const nerd = fonts().find((f) => /^Symbols Nerd Font/.test(f)) ?? fonts().find((f) => /Nerd Font Mono$/.test(f)) ?? fonts().find((f) => /Nerd Font/.test(f));
    this.nerd = nerd ?? null;
    if (checking()) return;
    // Which pane shows this session is learned in the timer below (resolvePane) or when the
    // view takes the keyboard (claimPane): a copy can start in a tab that isn't shown.
    this.sweepTick = 0;
    // Tab and Shift+Tab move GPUI's focus before a key handler sees them; inside this
    // view they are omp's (completion, thinking level), so bind them to actions here.
    if (!KEYS_BOUND) {
      KEYS_BOUND = true;
      cx.bind_keys([
        ...TAB_KEYS.map(([keystroke, action]) => ({ keystroke, action, context: "OmpNative" })),
        ...COMPOSER_KEYS.map(([keystroke, action, context]) => ({ keystroke, action, context })),
      ]);
    }
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        try {
          if (c === "focus") this.takeKeyboard();
          else if (c === "perf") this.perf = this.perf ? null : newPerf();
          // Herdr's window has no ShellRoot, so the window-wide HUD is refused: the view
          // draws the monitor in its own corner instead.
          else if (c === "fps") this.fps = !this.fps;
          else if (c.startsWith("width-") && Object.hasOwn(WIDTHS, c.slice(6))) setShared(WIDTH_KEY, c.slice(6));
          else if (c === "restart" && this.phase !== "live" && this.phase !== "connecting" && this.phase !== "starting") this.restart(cx);
        } catch (e) {
          console.warn(`omp-native: command ${c}:`, String(e?.message ?? e));
        }
        cx.notify();
      }
    });
    this.entries = new Map(); // node id → { entity, rev, ticking }
    this.entryTick = 0;
    cx.timer.every(500, (cx) => {
      if (this.ticking || this.measuring) cx.notify();
      if (!this.pane) this.findPane();
      if (this.adoptLater) {
        this.adoptLater = false;
        this.nameTab();
        cx.spawn(async (cx) => this.adoptHost(cx));
      }
      if (++this.sweepTick % 10 === 0) this.sweep();
      // A host just added shows beside the view until zoomed: checked every tick (keepZoomed
      // itself asks at most every 3 s, as zooming toggles).
      this.keepZoomed();
      this.checkSeen(cx);
      // Running clocks inside entries; a theme switch redraws every entry once.
      const themeKey = JSON.stringify([theme().background, theme().foreground, theme().accent]);
      const all = themeKey !== this.themeKey;
      this.themeKey = themeKey;
      if (all) this.sendLook();
      this.entryTick++;
      if (this.perf && Date.now() - this.perf.since > 3000) {
        const p = this.perf;
        const sec = (Date.now() - p.since) / 1000;
        const avg = (xs) => (xs.length ? (xs.reduce((s, x) => s + x, 0) / xs.length).toFixed(0) : "-");
        const max = (xs) => (xs.length ? Math.max(...xs).toFixed(0) : "-");
        // echo: a key sent → omp's frame for it read and applied; draw: that frame → the render
        // it asked for (GPUI busy with the window in between); rows: transcript rows drawn.
        const line = `${new Date().toISOString().slice(11, 19)} renders/s ${(p.renders / sec).toFixed(1)} avg ${(p.renderMs / Math.max(1, p.renders)).toFixed(1)}ms entries/s ${(p.entries / sec).toFixed(1)} avg ${(p.entryMs / Math.max(1, p.entries)).toFixed(1)}ms`
          + ` | keys ${p.echo.length} echo avg ${avg(p.echo)} max ${max(p.echo)}ms draw avg ${avg(p.draw)} max ${max(p.draw)}ms | rows ${this.rowCount ?? 0} of ${this.layout?.ids.length ?? 0}, span changes ${p.spans}`
          + (p.dock.length ? ` | dock ${p.dock.join(" ")}` : "");
        this.perfLog = [...(this.perfLog ?? []).slice(-40), line];
        writeTextFile(`${dataDir()}/perf-${this.id}.log`, this.perfLog.join("\n"), this.perfText ?? null).then(() => { this.perfText = this.perfLog.join("\n"); }).catch(() => { this.perfText = undefined; });
        this.perf = newPerf();
      }
      for (const [id, e] of this.entries) if (all || e.ticking) e.entity.set_props({ key: `${this.id}:${id}`, rev: e.rev, tick: this.entryTick });
    });
    // Herdr focuses the host's terminal when its agent is picked (Agents list, agent.next,
    // a notification): that pane sits under this one and shows raw host output. Hand the
    // focus straight back to the session view.
    cx.timer.every(100, (cx) => {
      this.reclaimFocus();
      // Scrolled past what was drawn (wheel, a jump): draw the entries there. Scrolled back to
      // the newest end: follow it again.
      const r = this.range;
      if (r && !this.follow) {
        if (this.backAtEnd()) this.follow = true;
        const y = this.mainScroll.offset().y;
        if (y < r.lo || y > r.hi) cx.notify();
      }
    });
    cx.spawn(async (cx) => this.connect(cx));
  }

  get statePath() {
    return `${dataDir()}/${this.id}.json`;
  }

  /** Process `pid` runs host.ts with this session's state file. */
  async hostAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    const r = await (WINDOWS()
      ? exec("powershell.exe", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`])
      : exec("ps", ["-o", "args=", "-p", String(pid)])).catch(() => null);
    const args = r?.stdout ?? "";
    return args.includes("host.ts") && args.includes(this.statePath);
  }

  async readJson(path) {
    try {
      const t = await readTextFile(path);
      return t ? JSON.parse(t) : null;
    } catch {
      return null;
    }
  }

  async startHost(cx) {
    this.phase = "starting";
    cx.notify();
    const session = (await readTextFile(`${this.statePath}.session`).catch(() => null))?.trim() || this.resume;
    const [bun, omp] = await tools();
    if (this.launch?.owner) {
      const r = await exec(bun, [`${home_()}/mods/${MOD}/handoff.ts`, "wait", this.launch.owner, this.launch.started], { timeout: 12000 });
      if (r.code !== 0) throw new Error(r.stderr.trim());
    }
    const name = `omp-native-${this.id}`.slice(0, 32);
    // Only called once this session's host is gone: a terminal still under its name holds
    // an omp whose host was killed hard. End it, or two omps would write one session file.
    if ((await hc(["get", name, "--json"]).catch(() => ({ code: 1 }))).code === 0) {
      await hc(["kill", name]).catch(() => {});
      for (let i = 0; i < 20 && (await hc(["get", name, "--json"]).catch(() => ({ code: 1 }))).code === 0; i++) await cx.sleep(150);
    }
    const args = ["run", "--bg", "--json", "--no-parent", "--rm", "--name", name, "--cwd", this.cwd, "--label", `omp-native=${this.id}`,
      "--", bun, `${home_()}/mods/${MOD}/host.ts`, "--state", this.statePath, "--blobs", `${dataDir()}/blobs`, "--appHome", home_(),
      "--dark", isDark(theme().background) ? "1" : "0",
      ...(session ? ["--resume", session] : []), "--", ...(this.launch ? ["env", ...this.launch.env, this.launch.omp] : [omp]), ...this.ompArgs];
    const r = await hc(args);
    if (r.code !== 0) throw new Error(r.stderr?.trim() || r.stdout?.trim() || "could not start the omp host");
    for (let i = 0; i < 120; i++) {
      await cx.sleep(250);
      const st = await this.readJson(this.statePath);
      if (st?.port) return st;
      // A host that died before writing its state is gone (--rm): stop waiting for it.
      if (i % 8 === 7 && (await hc(["get", name, "--json"])).code !== 0) throw new Error("the omp host exited while starting");
    }
    throw new Error("the omp host did not come up in 30 s");
  }

  async connect(cx) {
    // One connection chain at a time: a newer one (Reconnect during a retry's wait) makes
    // this one stop at its next step, so two hosts never start on one session file.
    const gen = this.gen = (this.gen ?? 0) + 1;
    const stale = () => gen !== this.gen;
    this.phase = "connecting";
    this.error = null;
    cx.notify();
    try {
      let st = await this.readJson(this.statePath);
      // A host killed hard leaves its state file; its port may be someone else's by now, and
      // they would get the token. Only connect while that pid still runs this session's host.
      if (st?.port && !(await this.hostAlive(st.pid))) st = null;
      let sock = st?.port ? await net.connect("127.0.0.1", st.port).catch(() => null) : null;
      if (stale()) return sock?.close();
      if (!sock) {
        st = await this.startHost(cx);
        sock = await net.connect("127.0.0.1", st.port);
      }
      if (stale()) return sock.close();
      await sock.write(`${JSON.stringify({ t: "auth", token: st.token })}\n`);
      this.outbox = [];
      this.writing = false;
      this.sock = sock;
      this.phase = "live";
      this.retries = 0;
      this.sentSize = null;
      this.sendSize();
      this.sendLook();
      cx.notify();
      const lines = new Lines();
      for (;;) {
        let chunk;
        try {
          chunk = await sock.read(262144);
        } catch (e) {
          if (/timed out/i.test(String(e?.message ?? e))) continue;
          throw e;
        }
        if (chunk === null || stale()) break;
        const atEnd = this.backAtEnd();
        for (const line of lines.push(chunk)) {
          try {
            this.onMessage(JSON.parse(line), cx);
          } catch (e) {
            console.warn("omp-native: bad message", String(e));
          }
        }
        if (atEnd) this.follow = true;
        this.syncEntries(cx);
        this.syncComposer();
        if (this.perf?.keyAt) {
          this.perf.echo.push(Date.now() - this.perf.keyAt);
          this.perf.keyAt = 0;
          this.perf.notifiedAt = Date.now();
        }
        cx.notify();
      }
      if (stale()) return sock.close();
      if (this.phase === "live") this.phase = "lost";
    } catch (e) {
      if (stale()) return;
      this.error = String(e?.message ?? e);
      // A host that could not start shows why at once; a dropped live one is started again.
      if (this.phase !== "live") this.retries = 3;
      this.phase = "lost";
    }
    if (stale()) return;
    this.sock = null;
    this.setPassthrough(false);
    cx.notify();
    // The host went away without omp exiting (killed, a reboot): start another, which
    // resumes the session, a few times before leaving it to the Reconnect button.
    if (this.phase === "lost" && (this.retries = (this.retries ?? 0) + 1) <= 3) {
      await cx.sleep(1000 * this.retries);
      if (stale()) return;
      this.surfaces.clear();
      return this.connect(cx);
    }
  }

  atEnd() {
    const h = this.mainScroll;
    const off = h.offset().y;
    const view = h.viewport_size().height;
    const content = h.content_size().height;
    return content <= 0 || off + view >= content - 48;
  }

  /** Scrolled back down to the newest end (not still at it right after the wheel's first
   *  turn up, which leaves following there): the transcript follows the end again. */
  backAtEnd() {
    return !this.follow && !this.pageScroll && !(this.wheel?.dir < 0) && this.atEnd();
  }

  onMessage(m, cx) {
    switch (m.t) {
      case "snap":
        this.dropEntries();
        this.surfaces.clear();
        for (const s of m.surfaces ?? []) this.addSurface(s);
        this.blobs = new Map(Object.entries(m.blobs ?? {}));
        this.blobSizes = new Map(Object.entries(m.sizes ?? {}));
        this.title = m.title ?? this.title;
        this.status = m.status ?? "";
        this.grid = m.grid ?? "";
        this.setPassthrough(!!m.passthrough, m.terminal);
        this.hostTerminal = m.terminal ?? null;
        cx.spawn(async (cx) => this.adoptHost(cx));
        this.kitty = m.kitty ?? 0;
        this.ompTheme = m.ompTheme ?? null;
        if (m.exited != null) {
          this.phase = "exited";
          this.exitCode = m.exited;
        }
        return;
      case "o":
        this.addSurface(m.sf);
        return;
      case "x": {
        const s = this.surfaces.get(m.id);
        if (!s) return;
        if (!m.keep) this.surfaces.delete(m.id);
        else s.open = false;
        return;
      }
      case "f": {
        const s = this.surfaces.get(m.sf);
        if (s) s.doc.applyOps(m.ops);
        return;
      }
      case "blob":
        this.blobs.set(m.id, m.path);
        if (m.size) (this.blobSizes ??= new Map()).set(m.id, m.size);
        return;
      case "omp_theme":
        this.ompTheme = m.ompTheme ?? null;
        this.themeKey = null;
        this.redrawEntries();
        return;
      case "media":
        (this.mediaCache ??= new Map()).set(m.key, { state: m.ok ? "ok" : "err", ok: !!m.ok, path: m.path ?? null, size: m.size ?? null, reason: m.reason ?? null, abs: m.abs ?? null });
        this.redrawEntries();
        return;
      case "code_out": {
        const r = this.codeRuns?.get(m.id);
        if (r) { r.output = (r.output + String(m.text ?? "")).slice(-256 * 1024); this.redrawEntries(); }
        return;
      }
      case "code_done": {
        const r = this.codeRuns?.get(m.id);
        if (r) {
          r.running = false;
          r.code = m.code ?? 0;
          r.took = m.took ?? (Date.now() - r.started);
          if (m.error) r.output = (r.output ? `${r.output}\n` : "") + String(m.error);
          this.redrawEntries();
        }
        return;
      }
      case "title":
        this.title = m.title;
        this.nameTab();
        return;
      case "status": {
        const before = /state=(\w+)/.exec(this.status ?? "")?.[1];
        this.status = m.status;
        this.statusAt = Date.now();
        const state = /state=(\w+)/.exec(m.status ?? "")?.[1];
        if (state !== before && (state === "blocked" || state === "done")) this.alert(state);
        return;
      }
      case "grid":
        this.grid = (this.grid + m.text).slice(-8000);
        return;
      case "clipboard":
        cx.write_to_clipboard(m.text);
        return;
      case "keys":
        this.kitty = m.kitty ?? 0;
        return;
      case "passthrough":
        this.setPassthrough(m.on, m.terminal);
        return;
      case "exit":
        this.setPassthrough(false);
        this.phase = "exited";
        this.exitCode = m.code;
        return;
    }
  }

  /** Transcript entries with consecutive work blocks folded into runs (inline mode only). */
  groupedItems(sf) {
    const main = sf?.doc.region("main");
    const empty = (c) => (c.k === "col" || c.k === "row") && !c.c.some((k) => !k.p.hidden);
    const raw = (main?.c ?? []).filter((c) => !c.p.hidden && c.k !== "toast" && !empty(c));
    if (sf?.mode === "screen") return raw.map((n) => ({ kind: "node", id: n.id, rev: n.rev ?? 0, node: n }));
    return groupTranscript(raw);
  }

  /** Creates, refreshes and drops the retained entry views for the inline transcript. */
  syncEntries(cx) {
    const sf = this.active();
    const items = this.groupedItems(sf);
    this.groupedMap = new Map(items.map((g) => [g.id, g]));
    const live = new Set();
    for (const g of items) {
      live.add(g.id);
      const key = `${this.id}:${g.id}`;
      const e = this.entries.get(g.id);
      if (!e) {
        ENTRIES.set(key, { view: this, id: g.id });
        this.entries.set(g.id, { entity: cx.new(Entry, { key, rev: g.rev }), rev: g.rev, ticking: false });
      } else if (e.rev !== g.rev) {
        e.rev = g.rev;
        e.entity.set_props({ key, rev: g.rev });
      }
    }
    for (const [id, e] of this.entries) {
      if (live.has(id)) continue;
      e.entity.release();
      ENTRIES.delete(`${this.id}:${id}`);
      this.entries.delete(id);
      this.heights.delete(id);
      this.mountedAt.delete(id);
    }
  }

  /** Immediately repaints the mounted retained entries. */
  redrawEntries() {
    this.entryTick = (this.entryTick ?? 0) + 1;
    for (const [id, e] of this.entries ?? []) {
      if (!this.drawn || this.drawn.has(id)) e.entity.set_props({ key: `${this.id}:${id}`, rev: e.rev, tick: this.entryTick });
    }
  }

  /** Draws one transcript entry (called from its retained view). */
  drawEntry(id) {
    const t0 = this.perf ? Date.now() : 0;
    const el = this.drawEntry_(id);
    if (this.perf) {
      this.perf.entries++;
      this.perf.entryMs += Date.now() - t0;
    }
    return el;
  }

  drawEntry_(id) {
    const sf = this.active();
    const g = this.groupedMap?.get(id);
    const n = g ? (g.kind === "node" ? g.node : null) : sf?.doc.get(id);
    if (!g && !n) return div();
    const t = withPalette(theme(), this.ompTheme);
    const env = this.env(sf, t);
    const R = new Renderer(env);
    const el = g?.kind === "run" ? R.workRun(g) : R.node(n);
    const e = this.entries.get(id);
    if (e) e.ticking = env.ticking;
    return h_flex().w_full().justify_center().px(16).child(capped(v_flex().w_full().min_w(0), measure()[0]).child(el));
  }

  chooserEl(t) {
    const { cwd, recent, switchTarget } = this.chooser;
    const close = () => closeOverlay(props().overlay);
    // New session, recent sessions, then the optional current-session view switch.
    const count = 1 + recent.length + (switchTarget ? 1 : 0);
    const at = Math.max(0, Math.min(count - 1, this.choice ?? 0));
    const open = (i) => {
      if (switchTarget && i === recent.length + 1) {
        openOverlay({ mod: MOD, kind: "dialog", width: 360, height: 120,
          props: { switchTab: switchTarget.tab, pane: switchTarget.pane } });
      } else openSession(cwd, i === 0 ? null : recent[i - 1].path, i === 0 ? null : recent[i - 1].title);
      close();
    };
    const row = (i, title, detail) => {
      const on = i === at;
      return h_flex().id(`ch${i}`).gap(10).px(12).h(40).items_center().rounded(8).cursor_pointer()
        .when(on, (el) => el.bg(t.solid ?? t.accent).text_color(t.solid_foreground ?? t.background))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click(() => open(i))
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).child(title))
        .when(!!detail, (el) => el.child(div().flex_none().text_size(11.5).font_family(settings().font_family || "JetBrains Mono").text_color(on ? (t.solid_foreground ?? t.background) : t.dim).child(detail)));
    };
    return v_flex().id("chooser").size_full().p(14).gap(6).bg(t.popover ?? t.surface).text_color(t.foreground)
      .track_focus(this.fh)
      .on_key_down((e, cx) => {
        const k = String(e.key).toLowerCase();
        if (k === "enter") return open(at);
        if (k === "escape") return close();
        if (k === "down" || k === "up") {
          this.choice = (at + (k === "down" ? 1 : count - 1)) % count;
          cx.stop_propagation();
          cx.notify();
        }
      })
      .child(h_flex().gap(8).items_center().pb(4).child(this.logo(16)).child(div().text_size(14).font_semibold().child("omp (native)"))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(cwd)))
      .child(row(0, "New session", at === 0 ? "⏎" : ""))
      .child(div().pt(6).text_size(11.5).text_color(t.dim).child("Continue a recent session in this folder  ↑↓"))
      .children(recent.map((r, i) => row(i + 1, r.title || "(untitled)", at === i + 1 ? `${r.at}  ⏎` : r.at)))
      .when(!!switchTarget, el => el.child(row(recent.length + 1,
        `Switch current session to OMP (${switchTarget.native ? "TUI" : "native"})`, at === recent.length + 1 ? "⏎" : "")));
  }

  /** A terminal program owns omp's pane: show the host's terminal (it carries the program) in a window. */
  setPassthrough(on, terminal) {
    // A window opened by an earlier build of this view (a reload drops `ptWindow`) is found
    // again through localStorage, so it never outlives the program it shows.
    const kept = localStorage.getItem(`pt:${this.id}`);
    if (!this.ptWindow && kept && !on) {
      closeOverlay(kept);
      localStorage.removeItem(`pt:${this.id}`);
    }
    if (on && terminal && !this.ptWindow) {
      this.ptWindow = openOverlay({
        kind: "window", key: `omp-native-pt-${this.id}`, width: 900, height: 560,
        layout: { type: "column", children: [
          { type: "block", size: { px: 30 }, content: { mod: MOD, props: { bar: true, title: "omp handed the pane to a terminal program; it ends when the program does" } } },
          { type: "block", content: { terminal } },
        ] },
      });
      localStorage.setItem(`pt:${this.id}`, this.ptWindow);
    } else if (!on && this.ptWindow) {
      closeOverlay(this.ptWindow);
      localStorage.removeItem(`pt:${this.id}`);
      this.ptWindow = null;
      this.takeKeyboard();
    }
  }

  /** The pane showing this view, learned when it takes the keyboard (mod panes have no id in props). */
  claimPane() {
    const f = focused();
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane && p.mod === MOD) : null;
    if (pane && pane.pane !== this.pane) this.setPane(pane.pane);
  }

  /** Before the keyboard comes here: the stored entry, the host's tab, the tab being drawn
   *  (`shownTab`, from render), or the one unclaimed pane. */
  findPane(shownTab = null) {
    const pane = resolvePane(this.id, panes(), terminals(), readPaneMap(), shownTab);
    if (pane) this.setPane(pane);
  }

  /** Learned which pane is this copy's: kept for the other copies and the next start; the
   *  timer names the tab and adopts the host (this can run inside render). */
  setPane(pane) {
    this.pane = pane;
    writePaneMap({ ...readPaneMap(), [this.id]: pane });
    this.adoptLater = true;
  }

  /** Ends hosts nothing shows any more: one whose pane was closed (it would sit raw in the
   *  tab), or one in no tab whose session no pane holds. One copy does it every few
   *  seconds; ending one twice is harmless. At quit nothing runs, so sessions go on. */
  sweep() {
    if (checking()) return;
    if (Date.now() - SWEPT < 4000) return;
    SWEPT = Date.now();
    const all = panes();
    writePaneMap(liveMap(readPaneMap(), all));
    for (const address of strayHosts(all, terminals().filter((t) => !String(t.address).includes("/")), readPaneMap(), STRAYS, Date.now())) {
      hc(["kill", address]).catch(() => {});
    }
  }

  /**
   * Herdr lists an agent, and lights its tab, only for terminals in a tab. The host's
   * terminal carries omp's status (OSC 7501), so it joins this pane's tab as a second
   * pane, and this pane is zoomed over it: the session shows, the Agents list and the
   * tab show omp working, blocked or done.
   */
  async adoptHost(cx) {
    if (checking() || !this.pane || this.adopting) return;
    // A host started before it reported its terminal is found by its name.
    if (!this.hostTerminal && this.id) {
      const r = await hc(["ls", "--json"]).catch(() => null);
      try {
        this.hostTerminal = JSON.parse(r?.stdout ?? "{}").terminals?.find((x) => x.name === `omp-native-${this.id}`)?.address ?? null;
      } catch {}
    }
    if (!this.hostTerminal) return;
    const mine = panes().find((p) => p.pane === this.pane);
    if (!mine) return;
    if (panes().some((p) => p.terminal === this.hostTerminal)) return;
    const space = spaces().find((s) => (s.tabs ?? []).some((t) => t.id === mine.tab));
    if (!space || space.machine) return; // the host runs here; a remote space's tab can't adopt it
    this.adopting = true;
    try {
      const local = (id) => String(id).split("/").pop();
      await hc(["label", this.hostTerminal, `herdr.space=${local(space.id)}`, `herdr.tab=${local(mine.tab)}`]);
      for (let i = 0; i < 20 && !panes().some((p) => p.terminal === this.hostTerminal); i++) await cx.sleep(150);
      this.keepZoomed();
    } catch (e) {
      console.warn("omp-native: could not add the host to the tab", String(e));
    }
    this.adopting = false;
  }

  /** In a tab of just this view and its host, the view is zoomed so the host never shows
   *  (adoption can land before Herdr has laid the new pane out, and zooming is a toggle). */
  keepZoomed() {
    if (checking() || !this.pane) return;
    const all = panes();
    const mine = all.find((p) => p.pane === this.pane);
    if (!mine || mine.zoomed) return;
    // Zooming toggles, and `zoomed` may lag the request: never ask twice within 3 s.
    if (Date.now() - (this.zoomAt ?? 0) < 3000) return;
    // The host's terminal by its name too: a tab shown after Herdr restarts is split until
    // the host's snapshot names it, which takes seconds while omp starts.
    const host = this.hostTerminal ?? terminals().find((x) => x.name === `omp-native-${this.id}`)?.address;
    if (!host) return;
    const tab = all.filter((p) => p.tab === mine.tab);
    if (tab.length === 2 && tab.some((p) => p.terminal === host)) {
      this.zoomAt = Date.now();
      run("pane.zoom", { pane: this.pane });
    }
  }

  /** A modal sheet (picker, prefs, non-caret overlay) is open over the view. */
  sheetOpen(doc) {
    const layer = doc?.region("layer");
    return (layer?.c ?? []).some((c) => !c.p.hidden && (
      (c.k === "picker" && c.p.modal !== false && !(c.p.anchor && typeof c.p.anchor === "object" && c.p.anchor.caret)) ||
      c.k === "prefs" ||
      (c.k === "overlay" && !(c.p.anchor && typeof c.p.anchor === "object" && c.p.anchor.caret))
    ));
  }

  /** The view takes the keyboard: into the composer while omp's focus is there, else the
   *  view itself (pickers, forms and other surfaces read keys through it). */
  takeKeyboard() {
    const sf = this.active();
    if (this.composer?.id && sf?.doc.focus === this.composer.id && !this.sheetOpen(sf.doc)) this.composer.focus();
    else this.fh.focus();
  }

  /** omp's composer node after frames: the text area takes omp's own changes, and the
   *  keyboard follows omp's focus into and out of the composer. */
  syncComposer() {
    const sf = this.active();
    if (!this.composer || !sf) return;
    const node = composerNode(sf.doc);
    if (!node) return;
    this.composer.sync(node);
    const mine = sf.doc.focus === node.id && !this.sheetOpen(sf.doc);
    // The text area reports no focus of its own: in this pane and not in the view's handle,
    // the keyboard is in it.
    const inComposer = focused()?.pane === this.pane && !this.fh.is_focused();
    if (inComposer && !mine) this.fh.focus();
    else if (!inComposer && mine && this.fh.is_focused()) this.composer.focus();
  }

  /** omp's completion list (overlay or non-modal caret picker) is open over the composer
   *  (Up, Down, Tab and Enter are its, while typing still goes to the composer). */
  completionOpen() {
    const layer = this.active()?.doc.region("layer");
    return (layer?.c ?? []).some((c) => !c.p.hidden && (c.k === "overlay" || c.k === "picker") && c.p.anchor && typeof c.p.anchor === "object" && c.p.anchor.caret);
  }

  /** Keys in the composer that go to omp; the rest are the text area's. */
  composerForwards(e) {
    const m = e.modifiers ?? {};
    const key = chordKey(e);
    const r = this.composer.state.selected_range();
    const v = this.composer.value();
    if (key === "enter") return !m.shift; // Shift+Enter: a new line in the draft
    if (key === "tab" || key === "escape" || key === "pageup" || key === "pagedown") return true;
    if (key === "up" || key === "down") {
      if (m.shift || m.control || m.alt) return false;
      // Completions, or history at the first (last) line, are omp's; moving between lines is here.
      if (this.completionOpen()) return true;
      return key === "up" ? !v.slice(0, r.start).includes("\n") : !v.slice(r.end).includes("\n");
    }
    if (m.platform) return false;
    if (m.control && !m.alt) {
      // A text field's own chords: select all, undo/redo, cut, copy of a selection, plain-text
      // paste, and moving/deleting by words.
      if (["a", "z", "y", "x", "left", "right", "backspace", "delete", "home", "end"].includes(key)) return false;
      if (key === "c" && r.start !== r.end) return false;
      if (key === "v" && m.shift) return false;
      return true; // Ctrl+C (stop), Ctrl+V (omp's smart paste), Ctrl+G, …
    }
    return !!m.alt; // Alt+P and the like
  }

  /** The flags COMPOSER_KEYS' contexts read: Up/Down are omp's with completions open or no
   *  draft; Ctrl+C stops omp unless there is a selection to copy. */
  composerContext() {
    const r = this.composer.state.selected_range();
    const empty = this.composer.value().length === 0;
    return `OmpComposer${this.completionOpen() || empty ? " hist" : ""}${r.start === r.end ? " nosel" : ""}`;
  }

  /** The composer: omp's prompt and mode marks, the native text area, omp's placeholder. */
  composerEl(n, t) {
    const p = n.p;
    const empty = this.composer.value().length === 0;
    const ctx = this.composerContext();
    this.composerCtx = ctx;
    // The text area draws itself; the view redraws only when the flags or the placeholder change.
    const settle = (cx) => {
      this.composer.caretMoved();
      if (this.composerContext() !== this.composerCtx || (this.composer.value().length === 0) !== empty) cx.notify();
    };
    const hint = typeof p.placeholder === "string" ? p.placeholder : plain(p.placeholder ?? "");
    return h_flex().id(`ed-${n.id}`).flex_1().min_w(0).gap(6).items_start().text_size(14.5)
      .when(p.prompt != null, (el) => el.child(div().flex_none().text_color(t.muted).child(plain(p.prompt))))
      .when(!!p.mode, (el) => el.child(div().flex_none().px(5).rounded(4).bg(t.hover).text_size(11).text_color(t.muted).child(p.mode)))
      .child(div().id("composer-text").relative().flex_1().min_w(0).key_context(ctx)
        .on_key_up((_e, cx) => settle(cx))
        .on_mouse_up("left", (_e, cx) => settle(cx))
        .child(Textarea.new(this.composer.state).w_full().text_size(14.5).text_color(t.foreground))
        .when(empty && !!hint, (el) => el.child(div().absolute().top(0).left(0).right(0).truncate().text_color(t.dim)
          .child(cleanTitle(hint)))));
  }

  /** The focus is on the host's terminal pane: put it back on this view's pane. And when
   *  Herdr moves the focus onto this pane (a new tab, a tab switch, the launcher closing),
   *  the keyboard follows: Herdr focuses the pane, not the view inside it. Only on that
   *  change, so a palette or dialog opened over the pane keeps its keys. */
  reclaimFocus() {
    if (checking() || !this.pane) return;
    const f = focused();
    const was = this.focusedPane;
    this.focusedPane = f?.pane ?? null;
    if (!f?.pane) return;
    if (f.pane === this.pane) {
      if (was !== this.pane) this.takeKeyboard();
      return;
    }
    if (!this.hostTerminal || !panes().some((p) => p.pane === f.pane && p.terminal === this.hostTerminal)) return;
    run("pane.focus", { pane: this.pane });
    this.takeKeyboard();
  }

  /** The person has this pane's tab on screen in the focused window. */
  looking() {
    const pane = this.pane ? panes().find((p) => p.pane === this.pane) : null;
    return !!appWindow()?.active && !!pane && focused()?.tab === pane.tab;
  }

  /** Marks a finished turn seen once the person has the pane on screen: runs on every
   *  render (a tab switch draws the view at once) and on the half-second tick. */
  checkSeen(cx) {
    // Once per finished turn looked at (the status passes through working between turns).
    const finished = /state=(idle|done)/.test(this.status ?? "");
    const seenKey = finished && this.looking() ? this.status : null;
    if (seenKey && seenKey !== this.seenKey) cx.spawn(async (cx) => this.markSeen(cx));
    this.seenKey = seenKey;
  }

  /**
   * The host's terminal sits zoomed under this pane, so Herdr never shows it and never
   * counts a finished turn as seen: its "done" dot would stay in the Agents list for good.
   * Looking at this pane is looking at that terminal, so mark it as Herdr does when a
   * terminal is shown: label `herdr.seen` with the turn it finished (Herdr reads done as
   * idle once `herdr.seen` equals `turn`). Undocumented by Herdr; observed on core 0.1.23.
   */
  async markSeen(cx) {
    if (checking() || !this.hostTerminal) return;
    // The host forwards omp's status to herdr-core and to this view at once: right after
    // a change, give the core a moment to count the finished turn before reading it.
    const fresh = Date.now() - (this.statusAt ?? 0);
    if (fresh < 400) await cx.sleep(400 - fresh);
    try {
      const r = await hc(["get", this.hostTerminal, "--json"]);
      const t = JSON.parse(r?.stdout ?? "{}");
      if (Number.isInteger(t.turn) && String(t.turn) !== t.labels?.["herdr.seen"]) await hc(["label", this.hostTerminal, `herdr.seen=${t.turn}`]);
    } catch (e) {
      console.warn("omp-native: could not mark the session seen", String(e));
    }
  }

  /** omp needs the person, or finished, while they are not looking at this tab: a toast
   *  that brings them here, and Herdr's attention sound. Only while the host's terminal is
   *  not in this tab: once it is, Herdr treats it as any agent (its own attention sound and
   *  toast, the Agents list, desktop notifications), and a second toast would repeat it. */
  alert(state) {
    if (checking()) return;
    if (this.looking()) return;
    if (this.hostTerminal && panes().some((p) => p.terminal === this.hostTerminal)) return;
    const pane = this.pane ? panes().find((p) => p.pane === this.pane) : null;
    const title = cleanTitle(this.title) || "omp";
    notify({
      title: state === "blocked" ? `omp needs you: ${title}` : `omp finished: ${title}`,
      body: state === "blocked" ? "Waiting for an answer or an approval." : undefined,
      level: state === "blocked" ? "warning" : "success",
      ...(pane ? { action: { name: "tab.select", args: { id: pane.tab } } } : {}),
    });
    playSound(state === "blocked" ? "blocked" : "done");
  }

  /** Names the tab after omp's session title, unless someone gave the tab a name of their own. */
  nameTab() {
    if (!this.pane || !this.title || checking()) return;
    const pane = panes().find((p) => p.pane === this.pane);
    const tab = pane && spaces().flatMap((s) => s.tabs ?? []).find((x) => x.id === pane.tab);
    if (!tab) return;
    const name = cleanTitle(this.title, 40);
    if (!name || name === tab.name) return;
    const ours = tab.name === "omp" || tab.name === this.tabName || !tab.name || /^\d+$/.test(tab.name);
    if (!ours) return;
    this.tabName = name;
    run("tab.rename", { id: tab.id, name });
  }

  addSurface(s) {
    this.surfaces.set(s.id, { id: s.id, mode: s.mode, role: s.role, title: s.title, open: s.open !== false, doc: TspDoc.fromSnapshot(s.id, s.doc) });
  }

  /** The surface on screen: an open screen surface covers the inline one. */
  active() {
    let inline = null;
    for (const s of this.surfaces.values()) {
      if (s.open && s.mode === "screen") return s;
      if (s.open && s.mode === "inline") inline = s;
    }
    return inline ?? [...this.surfaces.values()].pop() ?? null;
  }

  /** Writes go out one at a time, in order: concurrent socket writes can overtake each
   *  other, which scrambles fast typing ("hello" arriving as "hlelo"). Lines queued while
   *  a write is in flight leave together in the next one. */
  send(msg) {
    if (!this.sock) return;
    this.outbox.push(`${JSON.stringify(msg)}\n`);
    if (this.writing) return;
    this.writing = true;
    const sock = this.sock;
    const pump = () => {
      if (!this.outbox.length || sock !== this.sock) {
        this.writing = false;
        return;
      }
      const chunk = this.outbox.join("");
      this.outbox = [];
      sock.write(chunk).then(pump, () => { this.writing = false; });
    };
    pump();
  }

  emit(sf, ev) {
    this.send({ t: "ev", ev: { sf: sf.id, ...ev } });
  }

  sendSize() {
    if (!this.size || !this.sock) return;
    const zoom = Number(settings().zoom) || 1;
    const w = Math.min(this.size.width / zoom, measure()[0]) - 32;
    const cols = Math.max(40, Math.floor(w / 7.8));
    const rows = Math.max(10, Math.floor(this.size.height / zoom / 18));
    if (this.sentSize?.cols === cols && this.sentSize?.rows === rows) return;
    this.sentSize = { cols, rows };
    this.send({ t: "size", cols, rows });
  }

  /** Light or dark and the colours, so omp picks its own palette (ANSI, highlighting) for
   *  this background; the host passes a change on as a TSP `theme` event. */
  sendLook() {
    const th = theme();
    this.send({ t: "theme", dark: isDark(th.background), bg: th.background, fg: th.foreground });
  }

  async close() {
    if (this.ptWindow) closeOverlay(this.ptWindow);
    // Nothing more: close() also runs when Herdr quits, and omp should go on like a
    // terminal program does. A closed tab closes the host's terminal with it; a host left
    // without its pane is ended by another copy's sweep().
  }

  // ─── input ───────────────────────────────────────────────────────────────

  onKey(e, cx) {
    if (this.phase !== "live") {
      if (this.phase === "exited" && e.key === "enter") this.restart(cx);
      return;
    }
    if (this.filePreview && chordKey(e) === "escape") {
      this.filePreview = null;
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if (this.workReview) {
      const k = chordKey(e);
      const n = this.workReview.files.length;
      if (k === "escape") {
        this.workReview = null;
        cx.stop_propagation();
        cx.notify();
        return;
      }
      if ((k === "up" || k === "down") && n > 1) {
        this.workReview.sel = (this.workReview.sel + (k === "down" ? 1 : -1) + n) % n;
        cx.stop_propagation();
        cx.notify();
        return;
      }
    }
    if (this.menu) {
      const k = chordKey(e);
      const actionable = this.menu.items.filter((it) => it !== "-");
      if (k === "escape") {
        this.menu = null;
        cx.stop_propagation();
        cx.notify();
        return;
      }
      if ((k === "up" || k === "down") && actionable.length) {
        const cur = this.menu.sel ?? 0;
        this.menu.sel = (cur + (k === "down" ? 1 : -1) + actionable.length) % actionable.length;
        cx.stop_propagation();
        cx.notify();
        return;
      }
      if (k === "enter" && actionable.length) {
        const it = actionable[this.menu.sel ?? 0];
        const o = typeof it === "string" ? { id: it } : it;
        const sf = this.surfaces.get(this.menu.sf) ?? this.active();
        const node = this.menu.node;
        this.menu = null;
        if (o.id === "reply-selection") {
          if (o.text && this.composer) this.composer.insertQuote(formatQuote(o.text));
        } else if (o.id === "switch-view") {
          const tab = panes().find(p => p.pane === this.pane)?.tab;
          if (tab) openOverlay({ mod: MOD, kind: "dialog", modal: true, width: 280, height: 84, props: { switchTab: tab, pane: this.pane } });
        } else if (sf) new Renderer(this.env(sf, withPalette(theme(), this.ompTheme))).run(node, o.id, e, cx);
        cx.stop_propagation();
        cx.notify();
        return;
      }
    }
    // The native composer has the keyboard (a key here with the view's own handle unfocused
    // comes from inside it): what a text field does stays its own, the key goes on to it;
    // omp's keys (send, completion, history, chords) go to omp as before.
    if (this.composer && !this.fh.is_focused() && !this.composerForwards(e)) return;
    const m = e.modifiers ?? {};
    const key = chordKey(e);
    if (this.edSel && this.editSelectionKey(e, cx)) return;
    // Ctrl+A in omp's editor selects all its text, as in a GUI text field (in omp's terminal
    // UI it is line start; Home does that here). Typing, deletion, cut and copy then act on it.
    if (m.control && !m.alt && !m.shift && key === "a") {
      const sf = this.active();
      const id = sf?.doc.focus;
      const node = id ? sf.doc.get(id) : null;
      const len = String(node?.p.text ?? "").length;
      if (node && ["editor", "input"].includes(node.k) && !node.p.readonly && len > 0) {
        this.edSel = { id, from: 0, to: len, len };
        cx.stop_propagation();
        cx.notify();
        return;
      }
    }
    // With text selected in the transcript, ctrl+c (and ctrl+shift+c) copies it, as in a GUI.
    if (m.control && !m.alt && key === "c" && this.liveSelection()) {
      cx.write_to_clipboard(this.selection.text);
      cx.stop_propagation();
      return;
    }
    if (m.control && !m.alt && key === "v") {
      // Ctrl+V is omp's own smart paste: it reads this machine's clipboard itself (an image
      // attaches, text pastes). Ctrl+Shift+V pastes the clipboard's text as a terminal would.
      const text = m.shift ? cx.read_from_clipboard() : null;
      if (m.shift && !text) return;
      this.send({ t: "in", data: m.shift ? pasteBytes(text) : "\x16" });
      cx.stop_propagation();
      return;
    }
    // PgUp/PgDn page the transcript while the composer has the caret and nothing floats
    // over it (a chat's message field pages its history, as in Tern).
    if ((key === "pageup" || key === "pagedown") && !m.control && !m.alt && !m.shift && this.pageTranscript(key === "pageup", cx)) {
      cx.stop_propagation();
      return;
    }
    // Ctrl+Z in omp's editor is an undo step (omp applies `undo` events); as a key it
    // would be job control and stop omp on its pty.
    if (m.control && !m.alt && !m.shift && key === "z") {
      const sf = this.active();
      const focus = sf?.doc.focus;
      if (focus && ["editor", "input"].includes(sf.doc.get(focus)?.k)) this.emit(sf, { ev: "undo", id: focus });
      cx.stop_propagation();
      return;
    }
    const bytes = keyBytes(e, this.kitty);
    if (bytes == null) return;
    this.send({ t: "in", data: bytes });
    if (this.perf && !this.perf.keyAt) this.perf.keyAt = Date.now();
    cx.stop_propagation();
  }

  dropEntries() {
    for (const [id, e] of this.entries ?? []) {
      e.entity.release();
      ENTRIES.delete(`${this.id}:${id}`);
    }
    this.entries?.clear();
    this.selection = null;
  }

  /** What a right-click adds for selected transcript text. */
  replyItems() {
    const text = this.liveSelection()?.text;
    return text ? [{ id: "reply-selection", label: "Reply with Selection", text }, "-"] : [];
  }

  /** The transcript selection, while the text it was made in is still there: a selection
   *  in a node that went (a snapshot, /clear, a restart) must not keep taking Ctrl+C. */
  liveSelection() {
    const s = this.selection;
    if (s && this.surfaces.get(s.sf)?.doc.get(s.node)) return s;
    this.selection = null;
    return null;
  }

  /** Keys over a selection in omp's editor: typing, deletion, cut and copy replace or read
   *  it through `edit` events; other keys drop it and go on as usual. */
  editSelectionKey(e, cx) {
    const sel = this.edSel;
    const sf = this.active();
    const node = sf?.doc.get(sel.id);
    const text = String(node?.p.text ?? "");
    if (!node || sf?.doc.focus !== sel.id || node.p.readonly || text.length !== sel.len) {
      this.edSel = null;
      return false;
    }
    const m = e.modifiers ?? {};
    const key = chordKey(e);
    const replace = (s) => {
      this.emit(sf, { ev: "edit", id: sel.id, from: sel.from, to: sel.to, text: s, cursor: sel.from + s.length, len: text.length });
      this.edSel = null;
      cx.stop_propagation();
      cx.notify();
      return true;
    };
    if (m.control && !m.alt && (key === "c" || key === "x")) {
      cx.write_to_clipboard(text.slice(sel.from, sel.to));
      if (key === "x") return replace("");
      cx.stop_propagation();
      return true;
    }
    if (!m.control && !m.alt && (key === "backspace" || key === "delete")) return replace("");
    // Ctrl+V (or Ctrl+Shift+V) over a selection: it goes, then the paste goes on as usual
    // at the caret it leaves (the edit and the paste reach omp in that order).
    if (m.control && !m.alt && key === "v") {
      if (m.shift) {
        const clip = cx.read_from_clipboard();
        if (!clip) { cx.stop_propagation(); return true; }
        return replace(clip);
      }
      this.emit(sf, { ev: "edit", id: sel.id, from: sel.from, to: sel.to, text: "", cursor: sel.from, len: text.length });
      this.edSel = null;
      return false;
    }
    if (!m.control && !m.alt && !m.platform && typeof e.key_char === "string" && e.key_char.length && key !== "enter" && key !== "tab" && key !== "escape") {
      return replace(e.key_char);
    }
    this.edSel = null;
    cx.notify();
    return false;
  }

  pageTranscript(up, cx) {
    const sf = this.active();
    const doc = sf?.doc;
    const focus = doc?.focus ? doc.get(doc.focus) : null;
    let inDock = false;
    for (let p = focus; p; p = p.parent) if (p.id === "dock") inDock = true;
    if (!inDock || (doc.region("layer")?.c ?? []).some((c) => !c.p.hidden)) return false;
    // 85% of the viewport, to an exact offset (an entry taller than the view pages through).
    const lay = this.layout;
    if (!lay?.ids.length) return true;
    const scroll = this.mainScroll;
    const target = pageTarget(heightsOf(lay.ids, this.heights, this.guessH ?? undefined), { offset: scroll.offset().y, viewport: lay.viewport, pad: lay.pad, tail: 44, up });
    if (target == null) this.follow = true;
    else {
      // From the end, the scrolling column takes over this frame; the step goes the next one
      // (revealed in the same frame as the hand-over, the mark was placed by stale bounds and
      // the first page up went a viewport too far).
      const wait = this.follow;
      this.follow = false;
      // Held until the scroll has moved (or 600 ms): the target must stay drawn till then.
      this.pageScroll = { at: target.at, y: target.y, up, wait, off: scroll.offset().y, until: Date.now() + 600 };
    }
    cx.notify();
    return true;
  }

  restart(cx) {
    // A press while it is already starting (Enter's auto-repeat, a double click) is that one.
    if (this.phase === "connecting" || this.phase === "starting") return;
    this.phase = "connecting";
    this.dropEntries();
    this.surfaces.clear();
    this.exitCode = null;
    this.grid = "";
    cx.spawn(async (cx) => this.connect(cx));
  }

  // ─── drawing ─────────────────────────────────────────────────────────────

  logo(size) {
    const t = withPalette(theme(), this.ompTheme);
    return svg(LOGO).size(size).flex_none().text_color(t.foreground);
  }

  /** Resolves a TSP `media` node via the host (cached per path+rev). */
  mediaOf(p, rev) {
    const key = `${rev ?? ""}\u0000${p}`;
    this.mediaCache ??= new Map();
    const hit = this.mediaCache.get(key);
    if (hit) return hit;
    const entry = { state: "loading", ok: false };
    this.mediaCache.set(key, entry);
    this.send({ t: "media", key, path: p, rev });
    return entry;
  }

  /** An ```svg fence's picture, themed, as a file: `{ path, w, h, ready }`, or null when the
   *  svg is incomplete or states no size. Written once per content; entries redraw when ready. */
  svgFile(src, t) {
    const size = svgSize(src);
    if (!size) return null;
    const text = themedSvg(src, t);
    // image() resolves an svg only relative to the app home (as mods' own icons are).
    const name = `data/${MOD}/svg-${hashText(text)}.svg`;
    this.svgs ??= new Map();
    let f = this.svgs.get(name);
    if (f) return f;
    f = { path: name, ...size, ready: false };
    this.svgs.set(name, f);
    // A forced theme check redraws every retained entry on the next tick.
    const done = () => { f.ready = true; this.themeKey = null; };
    const path = `${home_()}/${name}`;
    writeTextFile(path, text, null).then(done, () => readTextFile(path).then((old) => { if (old === text) done(); }, () => {}));
    return f;
  }

  env(sf, t) {
    const view = this;
    return {
      t,
      mono: settings().font_family || "JetBrains Mono",
      nerd: this.nerd,
      sf,
      // The column's width in px (the pane's, less the transcript's padding), for pictures.
      width: view.size ? Math.min(measure()[0], (view.size.width / (Number(settings().zoom) || 1)) - 64) : COLUMN,
      doc: sf.doc,
      now: Date.now(),
      focused: this.fh.is_focused(),
      folds: this.folds,
      omp: this.ompTheme,
      ticking: false,
      cellScale: 1,
      emit: (ev) => view.emit(sf, ev),
      copy: (text, cx) => cx?.write_to_clipboard(text),
      svgFile: (src) => view.svgFile(src, t),
      isCopied: (key) => {
        const until = view.copied.get(key);
        if (!until) return false;
        if (Date.now() < until) return true;
        view.copied.delete(key);
        return false;
      },
      markCopied: (key, cx) => {
        view.copied.set(key, Date.now() + 1500);
        cx?.notify();
        cx?.timer.after(1550, (cx) => cx.notify());
      },
      // Handles custom interactive links (`omp-file://`, `omp-copy://`) plus http(s) URLs.
      open: (url, cx) => {
        const s = String(url ?? "");
        if (s.startsWith("omp-copy://")) {
          const txt = decodeURIComponent(s.slice("omp-copy://".length));
          cx?.write_to_clipboard(txt);
          notify({ title: "Copied", body: txt.length > 80 ? `${txt.slice(0, 80)}…` : txt, level: "info", timeout: 1400 });
          return;
        }
        if (s.startsWith("omp-file://")) {
          const rest = s.slice("omp-file://".length);
          const m = /^(.*?)(?::(\d+))?$/.exec(rest);
          const rel = decodeURIComponent(m?.[1] ?? rest);
          const line = m?.[2] ? Number(m[2]) : null;
          view.openFileRef(rel, line, cx);
          return;
        }
        try {
          cx?.open_url(s);
        } catch {}
      },
      codeRun: (id) => view.codeRuns?.get(id) ?? null,
      runCode: (id, shell, code, cwd, cx) => {
        (view.codeRuns ??= new Map()).set(id, { running: true, output: "", code: null, started: Date.now(), took: null });
        view.send({ t: "run_code", id, shell, code, cwd });
        view.redrawEntries();
        cx?.notify();
      },
      stopCode: (id, cx) => {
        view.send({ t: "stop_code", id });
        cx?.notify();
      },
      clearCode: (id, cx) => {
        view.codeRuns?.delete(id);
        view.redrawEntries();
        cx?.notify();
      },
      toggle: (id, value, base, cx) => { view.folds.set(id, { value, base }); cx?.notify(); },
      closeToast: (n, cx) => { view.closedToasts.add(`${n.id}\u0000${n.p.text ?? ""}`); cx?.notify(); },
      openWorkReview: (run) => {
        const files = collectWorkChanges(run);
        if (!files.length) return;
        view.workReview = { sf: sf.id, files, sel: 0 };
        setShared("omp-native.review", Date.now());
      },
      blob: (id) => view.blobs.get(id) ?? null,
      blobSize: (id) => view.blobSizes?.get(id) ?? null,
      media: (p, rev) => view.mediaOf(p, rev),
      logo: (size) => view.logo(size),
      focusView: () => view.takeKeyboard(),
      // omp's composer is drawn as a native text area (composer.js); other editors as words.
      nativeEditor: (n) => (view.composer && n.id === view.composer.id ? view.composerEl(n, t) : null),
      // Opened from inside a retained entry, whose cx redraws only that entry: a shared
      // value change redraws the session view too.
      // A menu's items run like the node's own actions (copy, open, toggle, name=value);
      // Copy is always there for a node with text, as in Tern.
      openMenu: (node, items) => {
        const copyable = node.p.href ?? node.p.text ?? node.p.spans ?? node.p.label;
        const all = copyable && !items.some((it) => (typeof it === "string" ? it : it?.id) === "copy") ? [...items, "-", { id: "copy", label: "Copy" }] : items;
        view.menu = { sf: sf.id, id: node.id, node, items: [...view.replyItems(), ...all, { id: "switch-view", label: "Switch to OMP (TUI)" }], at: view.pointer };
        setShared("omp-native.menu", Date.now());
      },
      // Two selections: transcript text (`selectText`, from markdown) and a range in omp's editor.
      selectText: (text, node) => {
        view.selection = text ? { text, sf: sf.id, node } : null;
      },
      select: (id, from, to, len, cx) => {
        view.edSel = id && to > from ? { id, from, to, len } : null;
        cx?.notify();
      },
      selection: (id, len) => (view.edSel && view.edSel.id === id && view.edSel.len === len ? view.edSel : null),
      // A press in omp's editor that may become a drag selection: where it started.
      drag: (id, at, len) => { view.edDrag = id ? { id, at, len } : null; },
      dragging: (id, len) => (view.edDrag && view.edDrag.id === id && view.edDrag.len === len ? view.edDrag : null),
      picker: (n, R) => drawPicker(n, R, this.sheetEnv(R)),
      editorScroll: view.editorScroll,
      prefs: (n, R) => drawPrefs(n, R, this.sheetEnv(R)),
    };
  }

  sheetEnv(R) {
    return {
      emit: (ev) => R.e.emit(ev),
      pickerScroll: this.pickerScroll,
      pickerSelected: (id, index, item, total) => {
        if (index < 0) return;
        const key = `${item ?? ""}\u0000${index}\u0000${total ?? 0}`;
        if (this.pickerSel.get(id) !== key) {
          this.pickerSel.set(id, key);
          this.pickerScroll.scroll_to_item(index);
        }
      },
    };
  }

  render(cx) {
    if (!this.perf) return this.render_(cx);
    const t0 = Date.now();
    if (this.perf.notifiedAt) {
      this.perf.draw.push(t0 - this.perf.notifiedAt);
      this.perf.notifiedAt = 0;
    }
    const el = this.render_(cx);
    this.perf.renders++;
    this.perf.renderMs += Date.now() - t0;
    return el;
  }

  render_(cx) {
    this.checkSeen(cx);
    // A new chat width lays every entry out again, as a new pane width does.
    const width = widthName();
    if (this.width !== width) {
      if (this.width) { this.themeKey = null; this.heights.clear(); this.sendSize(); }
      this.width = width;
    }
    // Drawing means its tab is on screen: the one free omp-native pane there is this copy's.
    if (this.id && !this.pane && !checking()) this.findPane(focused()?.tab);
    const t = withPalette(theme(), this.ompTheme);
    if (this.launcher) return div();
    if (this.switching) return v_flex().size_full().justify_center().gap(8).px(12)
      .child(div().child(this.switchError ?? "Switching OMP view…"))
      .when(!!this.switchError, el => el.child(div().cursor_pointer().text_color(t.accent).child("Close").on_click(() => closeOverlay(props().overlay))));
    if (this.chooser) return this.chooserEl(t);
    if (this.bar != null) {
      return h_flex().size_full().px(12).items_center().gap(8).bg(t.chrome ?? t.surface).border_b(1).border_color(t.border).text_size(12).text_color(t.muted)
        .child(this.logo(14)).child(div().truncate().child(this.bar));
    }
    let root = v_flex().id("root").size_full().relative().bg(t.background).text_color(t.foreground)
      .track_focus(this.fh)
      .key_context("OmpNative")
      .on_key_down((e, cx) => this.onKey(e, cx))
      .on_mouse_down("left", (_e, cx) => { if (this.fh.is_focused() || focused()?.pane !== this.pane) this.takeKeyboard(); this.claimPane(); if (this.menu) { this.menu = null; cx.notify(); } })
      .on_mouse_down("right", (_e, cx) => {
        const sf = this.active();
        if (!sf || this.phase !== "live" || !this.pane) return;
        cx.stop_propagation();
        this.menu = { sf: sf.id, items: [...this.replyItems(), { id: "switch-view", label: "Switch to OMP (TUI)" }], at: this.pointer };
        cx.notify();
      })
      // Where the pointer is, in this view's px: context menus open there.
      .on_mouse_move((e) => { const z = Number(settings().zoom) || 1; this.pointer = { x: e.local_position.x / z, y: e.local_position.y / z }; })
      // A new width refits pictures in retained entries: the timer redraws them all once.
      .on_size_change((size, cx) => { if (this.size?.width !== size.width) { this.themeKey = null; this.heights.clear(); } this.size = size; this.sendSize(); cx.notify(); })
      // Files dropped from outside go to omp as their paths, pasted as a terminal does
      // (omp attaches an image path it is given).
      .on_drop((e, cx) => {
        const sf = this.active();
        if (this.phase !== "live" || !e.paths?.length || !sf || sf.doc.suspended || this.sheetOpen(sf.doc)) return;
        const quote = (p) => (/[\s'"\\]/.test(p) ? `'${p.replace(/'/g, "'\\''")}'` : p);
        this.send({ t: "in", data: pasteBytes(e.paths.map(quote).join(" ")) });
        this.takeKeyboard();
        cx.stop_propagation();
      });
    for (const [, action, bytes] of TAB_KEYS) {
      root = root.on_action(action, (_e, cx) => { if (this.phase === "live") this.send({ t: "in", data: bytes }); cx.stop_propagation(); });
    }
    for (const [, action, , bytes] of COMPOSER_KEYS) {
      if (action === "omp_native_tab" || action === "omp_native_backtab") continue; // above
      root = root.on_action(action, (_e, cx) => {
        cx.stop_propagation();
        if (this.phase !== "live") return;
        if (this.menu || this.workReview || this.filePreview) return;
        if (bytes === "\x03" && this.liveSelection()) {
          cx.write_to_clipboard(this.selection.text);
          return;
        }
        if (bytes == null) {
          const up = action === "omp_native_pageup";
          if (!this.pageTranscript(up, cx)) {
            const pg = keyBytes({ key: up ? "pageup" : "pagedown", modifiers: {} }, this.kitty);
            if (pg) this.send({ t: "in", data: pg });
          }
          return;
        }
        // Esc in omp's kitty mode is CSI 27 u, as the key handler sends it.
        this.send({ t: "in", data: action === "omp_native_escape" ? keyBytes({ key: "escape", modifiers: {} }, this.kitty) : bytes });
        // Enter sends the draft (unless it picks a completion): typing on starts the next one,
        // and the transcript shows its end, as in any chat, even after paging up.
        if (action === "omp_native_enter" && !this.completionOpen()) {
          if (this.composer?.value().trim()) {
            this.follow = true;
            this.pageScroll = null;
            cx.notify();
          }
          this.composer?.clearForSend();
        }
      });
    }
    const sf = this.active();
    if (!sf || this.phase !== "live" && this.phase !== "exited" || sf.doc.root.c.length === 0) {
      return root.child(this.placeholder(t));
    }
    const env = this.env(sf, t);
    const R = new Renderer(env);
    const doc = sf.doc;
    const main = doc.region("main");
    const dock = doc.region("dock");
    const layer = doc.region("layer");
    // Toasts float above the dock rather than flow with the transcript; default TTL matches Tern (2.2s success, 5.2s other).
    const toastAlive = (c) => {
      if (this.closedToasts.has(`${c.id}\u0000${c.p.text ?? ""}`)) return false;
      const ttl = c.p.ttl ?? (c.p.tone === "success" ? 2200 : c.p.actions?.length ? 6000 : 5200);
      return ttl <= 0 || env.now - c.seen <= ttl;
    };
    const toasts = (main?.c ?? []).filter((c) => c.k === "toast" && !c.p.hidden && toastAlive(c));
    if (toasts.length > 0) env.ticking = true;
    const items = this.groupedItems(sf);
    this.groupedMap = new Map(items.map((g) => [g.id, g]));
    const screen = sf.mode === "screen";
    const pad = screen ? 12 : 24;
    const zoom = Number(settings().zoom) || 1;
    const [columnW, dockW] = measure();
    const center = (el, key) => h_flex().id(key).w_full().justify_center().px(16).child(capped(v_flex().w_full().min_w(0), columnW).child(el));
    // Each entry sits in a wrapper that reports its height (its 20 px gap below included), so
    // the entries not drawn can be stood in for by spacers of their height. A text view lays
    // its text out a frame after it is mounted: a just-mounted entry first reports a fraction
    // of its height, which would shrink its spacer and shift the view; that is ignored.
    const now = Date.now();
    const drawn = new Set();
    const wrap = (g) => {
      const e = this.entries.get(g.id);
      if (!this.drawn?.has(g.id)) this.mountedAt.set(g.id, now);
      drawn.add(g.id);
      return div().id(`w-${g.id}`).w_full().pb(20).flex_none()
        .on_size_change((s) => {
          const h = s.height / zoom;
          const old = this.heights.get(g.id);
          if (old != null && h < old && Date.now() - (this.mountedAt.get(g.id) ?? 0) < 400) return;
          this.heights.set(g.id, h);
        })
        .child(e ? e.entity : center(g.kind === "run" ? R.workRun(g) : R.node(g.node), `row-${g.id}`));
    };
    const ids = items.map((c) => c.id);
    const scroll = this.mainScroll;
    const viewport = scroll.viewport_size().height || (this.size?.height ?? 800 * zoom) / zoom;
    // Following the newest end: the entries there, held at the end every frame (until the
    // wheel scrolls up or a page key moves). A page step: its entry, until the scroll lands.
    const offset = scroll.offset().y;
    const page = this.pageScroll && Date.now() < this.pageScroll.until && Math.abs(offset - this.pageScroll.off) < 1 ? this.pageScroll : null;
    if (!page) this.pageScroll = null;
    // While the wheel turns, draw far ahead in its direction (2.5 viewports), so entries are
    // laid out before they scroll in rather than as they do.
    const wheel = this.wheel && Date.now() - this.wheel.at < 400 ? this.wheel.dir : 0;
    const ahead = Math.max(MARGIN, viewport * 2.5);
    // Last frame's span, if those indices still hold the same entries (one was added or went).
    const last = this.range;
    const keep = last && ids[last.from] === last.fromId && ids[last.to - 1] === last.toId ? last : null;
    // The height taken for entries not measured yet. Scrolled up, it stays as it was: an
    // average moving with each measurement resized every unmeasured spacer above the view,
    // and the transcript under a fixed offset jumped (and remounted what came on screen).
    if (this.follow || this.guessH == null) this.guessH = guessOf(ids, this.heights);
    const hs = heightsOf(ids, this.heights, this.guessH);
    const w = windowOf(hs, {
      offset, viewport, pad, follow: this.follow, anchor: page?.at ?? null, keep,
      above: wheel < 0 ? ahead : wheel > 0 ? MARGIN / 2 : MARGIN,
      below: wheel > 0 ? ahead : wheel < 0 ? MARGIN / 2 : MARGIN,
    });
    w.fromId = ids[w.from];
    w.toId = ids[w.to - 1];
    if (this.perf && (w.from !== last?.from || w.to !== last?.to)) this.perf.spans++;
    this.range = w;
    this.layout = { ids, viewport, pad };
    // Following the end, the entries are laid out bottom-up in a plain clipped column over
    // the scrolling one: anything above that grows or shrinks (a text laid out a frame after
    // it mounts, a measured height replacing its estimate, a recap coming or going) moves only
    // what is out of sight. Held at the end by scroll_to_item, the scrolling column caught up
    // a frame late, and the whole transcript jumped for that frame. Under the end column it
    // stays mounted, one spacer as tall as the entries, kept at its end: a wheel turn up
    // scrolls it and it takes over from there, with no frame elsewhere.
    const follow = this.follow;
    const rows = follow ? [] : [div().id("row-top").flex_none().h(w.top)];
    // Entries mounted this frame cost their whole layout (markdown, text shaping) at once: a
    // fast wheel turn into a stretch not drawn before mounted 2.5 viewports of them in one
    // frame and stalled for 200-350 ms. On screen they mount at once; beyond it, at most
    // MOUNT_AHEAD new ones a frame, nearest first, the rest stood in for by spacers of their
    // height (the layout is the same) and mounted on the next frames.
    let held = null;
    if (!follow) {
      const fresh = [];
      let y = pad + w.top;
      for (let i = w.from; i < w.to; i++) {
        const top = y;
        y += hs[i];
        if (this.drawn?.has(ids[i]) || (y > offset && top < offset + viewport)) continue;
        fresh.push([i, top > offset ? top - offset - viewport : offset - y]);
      }
      if (fresh.length > MOUNT_AHEAD) {
        fresh.sort((a, b) => a[1] - b[1]);
        held = new Set(fresh.slice(MOUNT_AHEAD).map(([i]) => i));
      }
      for (let i = w.from; i < w.to; i++) rows.push(held?.has(i) ? div().id(`sp-${ids[i]}`).flex_none().h(hs[i]) : wrap(items[i]));
    } else for (let i = w.from; i < w.to; i++) rows.push(wrap(items[i]));
    if (held) cx.spawn(async (cx) => { await cx.sleep(16); cx.notify(); });
    if (!follow) rows.push(div().id("row-bottom").flex_none().h(w.bottom));
    // A page step lands on an exact offset: a 1 px mark there (its top for up, the view's
    // bottom edge for down), revealed with the least scroll. An entry's own reveal stays put
    // once any of it shows, so a page down inside an entry taller than the view did nothing.
    let mark = -1;
    if (page && !follow && page.wait) {
      page.wait = false;
      cx.spawn(async (cx) => { await cx.sleep(16); cx.notify(); });
    } else if (page && !follow) {
      mark = rows.length;
      rows.push(div().id("page-mark").absolute().left(0).w(1).h(1).top(page.up ? page.y : page.y + viewport - 1));
    }
    // Below the last entry: room for omp's status rows, which float there (see hudEl), so the
    // newest text is never under them and the end doesn't move when they come and go.
    const endRow = () => div().id("row-end").flex_none().h(screen ? 12 : 44);
    // Leaving the end, the entries move from the end column into the scrolling one and their
    // text views lay out a frame late, first at a fraction of their height: the content
    // shrank, its offset was clamped to the new end and the view landed a viewport or two up
    // (a page key or the wheel's first turn went too far). Room below holds the offset while
    // they settle.
    if (this.wasFollow && !follow) this.holdUntil = Date.now() + 200;
    this.wasFollow = follow;
    if (!follow && Date.now() < (this.holdUntil ?? 0)) {
      rows.push(div().id("row-hold").flex_none().h(viewport * 4));
      cx.spawn(async (cx) => { await cx.sleep(60); cx.notify(); });
    }
    rows.push(endRow());
    this.rowCount = w.to - w.from;
    const onWheel = (e, cx) => {
      const dir = e.delta.y > 0 ? -1 : e.delta.y < 0 ? 1 : 0;
      if (dir < 0) this.follow = false;
      if (dir) this.wheel = { dir, at: Date.now() };
      cx.notify();
    };
    const total = follow ? w.top + hs.slice(w.from).reduce((s, h) => s + h, 0) : 0;
    const scroller = v_flex().id("main").absolute().top(0).left(0).right(0).bottom(0).pt(pad).overflow_y_scroll().track_scroll(scroll)
      .on_scroll_wheel(onWheel)
      .children(follow ? [div().id("row-top").flex_none().h(total), endRow()] : rows);
    // A short transcript still starts at the top: the inner column is at least as tall as the
    // view, and only a taller one overflows (upwards, clipped).
    const mainEl = v_flex().relative().flex_1().min_h(0).w_full().child(scroller)
      .when(follow, (el) => el.child(v_flex().id("main-tail").absolute().top(0).left(0).right(0).bottom(0).overflow_hidden().justify_end()
        .child(v_flex().id("main-end").flex_none().w_full().min_h("100%").pt(pad).children(rows))));
    // The hidden scroller is held at its end only when it isn't there: a request left from the
    // last frame at the end outlived the hand-over to the scrolling column and moved it to its
    // second child (an entry), a viewport or two from where a page key or the wheel started.
    if (follow && offset + viewport < pad + total + (screen ? 12 : 44) - 1) scroll.scroll_to_item(1);
    else if (mark >= 0) scroll.scroll_to_item(mark);
    // Entries never drawn yet are measured a few at a time out of sight (below the
    // transcript, clipped), nearest first, so scrolling to them doesn't shift the view. Not
    // while the wheel or a page key is moving it (each measurement frame cost a layout and the
    // wheel stalled), and above the view only while following the end, where a height
    // changing above moves nothing on screen.
    const unmeasured = [];
    const settled = !wheel && !page;
    if (settled && follow) for (let i = w.from - 1; i >= 0 && unmeasured.length < MEASURE; i--) if (!this.heights.has(ids[i])) unmeasured.push(items[i]);
    if (settled) for (let i = w.to; i < items.length && unmeasured.length < MEASURE; i++) if (!this.heights.has(ids[i])) unmeasured.push(items[i]);
    this.measuring = unmeasured.length > 0 || (!settled && this.heights.size < ids.length);
    // Mounted this frame: the entries drawn and those being measured (wrap marks them).
    const measureEls = unmeasured.map(wrap);
    this.drawn = drawn;
    // Overlays: caret-anchored ones (completions) sit on the composer; sheets and
    // dialogs float over everything.
    const floating = [];
    const docked = [];
    const activePickers = new Set();
    let aside = null;
    for (const c of layer?.c ?? []) {
      if (c.p.hidden || (c.k === "toast" && !toastAlive(c))) continue;
      if (c.k === "toast") env.ticking = true;
      if (c.k === "picker") activePickers.add(c.id);
      // A settings sheet docks beside the session (Tern's aside): the transcript stays usable.
      if (c.k === "prefs" && c.p.size !== "screen" && !aside && (this.size?.width ?? 0) / (Number(settings().zoom) || 1) >= 1000) {
        aside = c;
        continue;
      }
      if ((c.k === "overlay" || c.k === "picker") && c.p.anchor && typeof c.p.anchor === "object" && c.p.anchor.caret) docked.push(c);
      else floating.push(c);
    }
    for (const id of this.pickerSel.keys()) {
      if (!activePickers.has(id)) this.pickerSel.delete(id);
    }
    // omp's status rows above the composer (the working line, the HUD pills) come and go with
    // every turn: in the dock they changed its height, and the transcript above jumped by it.
    // They float over the transcript's bottom margin instead; empty slots take no room.
    const filled = (c) => !c.p.hidden && ((c.k !== "col" && c.k !== "row") || c.c.some(filled));
    const hudKids = (dock?.c ?? []).filter((c) => filled(c) && String(c.p.role ?? "").startsWith("omp.hud"));
    const dockKids = (dock?.c ?? []).filter((c) => filled(c) && !hudKids.includes(c));
    const dockEl = dockKids.length || docked.length
      ? h_flex().id("dock").w_full().justify_center().px(16).pb(10).pt(8)
        .on_size_change((s) => {
          const h = Math.round(s.height / zoom);
          if (this.perf && h !== this.dockH) this.perf.dock.push(`${h}[${dockKids.map((c) => c.p.role ?? c.k).join(",")}]`);
          this.dockH = h;
        })
        .child(capped(v_flex().w_full().min_w(0).gap(6), dockW)
          .children(docked.map((c) => {
            if (c.k !== "picker") return div().w_full().max_h(320).child(R.node(c));
            const nRows = (c.p.order?.length ?? 0) || Object.keys(c.p.items ?? {}).length;
            const rowH = c.p.layout === "cards" ? 48 : 32;
            const h = Math.min(380, Math.max(120, nRows * rowH + 64));
            return v_flex().w_full().h(h).child(R.node(c));
          }))
          .children(dockKids.map((c) => R.node(c))))
      : null;
    // Toasts float at the bottom of the transcript, just above the composer however tall it
    // is, and above omp's status rows when those show.
    const hudEl = hudKids.length
      ? h_flex().id("hud").absolute().left(0).right(0).bottom(4).justify_center().px(16)
        .child(capped(v_flex().w_full().min_w(0).gap(4), dockW).children(hudKids.map((c) => R.node(c))))
      : null;
    const transcript = v_flex().relative().flex_1().min_h(0).min_w(0).overflow_hidden().child(mainEl)
      .when(measureEls.length > 0, (el) => el.child(div().id("measure").absolute().left(0).right(0).top("100%").children(measureEls)))
      .when(!!hudEl, (el) => el.child(hudEl))
      .when(toasts.length > 0, (el) => el.child(div().id("toasts").absolute().left(0).right(0).bottom(hudEl ? 40 : 12).flex().justify_center()
        .child(v_flex().gap(6).items_center().children(toasts.map((c) => R.node(c))))));
    let session = v_flex().flex_1().min_w(0).h_full().child(transcript);
    if (doc.suspended && !this.ptWindow) session = session.child(this.suspendedEl(t));
    session = session.when(!!dockEl, (r) => r.child(dockEl));
    let el = aside
      ? root.child(h_flex().size_full().min_h(0).child(session)
        .child(v_flex().id("aside").flex_none().w("44%").min_w(540).max_w(680).h_full().p(10)
          .on_scroll_wheel((_e, cx) => cx.stop_propagation())
          .child(R.node(aside))))
      : root.child(session);
    for (const c of floating) el = el.child(this.floating(R, c, t));
    if (this.workReview && this.workReview.sf === sf.id) el = el.child(this.workReviewEl(R, t));
    if (this.filePreview) el = el.child(this.filePreviewEl(R, t));
    if (this.menu && this.menu.sf === sf.id) el = el.child(this.menuEl(sf, t));
    if (this.phase === "exited") el = el.child(this.exitBar(t));
    if (this.fps) el = el.child(fps_monitor());
    this.ticking = env.ticking;
    return el;
  }

  floating(R, c, t) {
    const p = c.p;
    if (c.k === "picker" || c.k === "prefs") {
      const size = p.size ?? "lg";
      const w = size === "screen" ? "100%" : size === "md" ? 820 : 1040;
      // A press on the dim backdrop closes the sheet as Esc does in omp (Tern's click-away);
      // presses inside the sheet stop here and never reach the backdrop.
      return div().id(`fl-${c.id}`).absolute().inset_0().flex().items_center().justify_center().p(size === "screen" ? 0 : 28).bg("#00000033")
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.dismissSheet(); })
        .on_scroll_wheel((_e, cx) => cx.stop_propagation())
        .child(v_flex().w(w).max_w("100%").h(size === "md" ? "70%" : "86%")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(R.node(c)));
    }
    if (c.k === "toast") return div().id(`fl-${c.id}`).absolute().top(16).right(16).child(R.node(c));
    if (c.k === "overlay") {
      const anchor = typeof p.anchor === "string" ? p.anchor : "center";
      const w = p.size === "sm" ? 380 : p.size === "lg" ? 860 : p.size === "full" ? "100%" : 600;
      let box = div().id(`fl-${c.id}`).absolute().inset_0().flex().justify_center().p(24)
        .when(anchor === "top", (b) => b.items_start().pt(48)).when(anchor === "bottom", (b) => b.items_end().pb(140)).when(anchor === "center", (b) => b.items_center())
        .when(!!p.modal || p.size === "full", (b) => b.bg("#00000040").on_scroll_wheel((_e, cx) => cx.stop_propagation()));
      return box.child(v_flex().w(w).max_w("100%").max_h("88%").on_scroll_wheel((_e, cx) => cx.stop_propagation()).child(R.node(c)));
    }
    return div().id(`fl-${c.id}`).absolute().inset_0().flex().items_center().justify_center().child(v_flex().max_w(COLUMN).child(R.node(c)));
  }

  /** Opens a clickable `path:line` reference: in `file-editor` if installed, else in a
   *  built-in read-only modal centred around `line`. */
  openFileRef(raw, line, cx) {
    const base = this.cwd || home();
    const abs = raw.startsWith("~/") ? `${home()}/${raw.slice(2)}` : raw.startsWith("/") ? raw : `${base.replace(/\/+$/, "")}/${raw.replace(/^\.\//, "")}`;
    this.filePreview = { path: raw, abs, line, loading: true, text: null, error: null };
    setShared("omp-native.preview", Date.now());
    readTextFile(`${home_()}/mods/file-editor/mod.json`).then((hasEditor) => {
      if (hasEditor != null) {
        this.filePreview = null;
        const name = abs.split("/").pop() || raw;
        run("tab.new", { name, mod: "file-editor", props: { folder: base, file: abs, ...(line ? { line } : {}) } });
        setShared("omp-native.preview", Date.now());
        return;
      }
      return readTextFile(abs).then((text) => {
        if (!this.filePreview || this.filePreview.abs !== abs) return;
        if (text == null) this.filePreview = { ...this.filePreview, loading: false, error: "File not found" };
        else if (text.includes("\0")) this.filePreview = { ...this.filePreview, loading: false, error: "Binary file" };
        else this.filePreview = { ...this.filePreview, loading: false, text };
        setShared("omp-native.preview", Date.now());
      }, (err) => {
        if (!this.filePreview || this.filePreview.abs !== abs) return;
        this.filePreview = { ...this.filePreview, loading: false, error: String(err?.message ?? err) };
        setShared("omp-native.preview", Date.now());
      });
    });
  }

  /** Read-only file preview modal for clickable `path:line` references when no editor mod is installed. */
  filePreviewEl(R, t) {
    const fp = this.filePreview;
    const close = (_e, cx) => { cx.stop_propagation(); this.filePreview = null; cx.notify(); };
    const mono = settings().font_family || "JetBrains Mono";
    let body;
    if (fp.loading) body = div().p(16).text_size(12.5).text_color(t.dim).child("Loading…");
    else if (fp.error) body = div().p(16).text_size(12.5).text_color(t.error).child(`${fp.error}: ${fp.abs}`);
    else {
      const all = String(fp.text ?? "").split(/\r?\n/);
      const start = fp.line ? Math.max(1, fp.line - 10) : 1; // the line is in view without scrolling
      const end = Math.min(all.length, start + 180);
      const slice = all.slice(start - 1, end);
      const marks = fp.line ? [{ line: fp.line, tone: "accent" }] : [];
      body = v_flex().id("fp-code").flex_1().min_h(0).p(14).overflow_y_scroll()
        .child(R.codeBlock("fp", slice, { start, numbered: true, marks, path: fp.abs }));
    }
    return div().id("fp-veil").absolute().inset_0().flex().items_center().justify_center().p(28).bg("#00000055")
      .on_mouse_down("left", close)
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(v_flex().id("fp-card").w(920).max_w("100%").h("80%").rounded(12).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_lg().overflow_hidden()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(h_flex().h(40).px(14).gap(8).items_center().border_b(1).border_color(t.border)
          .child(div().flex_1().min_w(0).truncate().font_family(mono).text_size(12.5).text_color(t.foreground).child(`${fp.path}${fp.line ? `:${fp.line}` : ""}`))
          .child(R.copyBtn("fp-path", `${fp.abs}${fp.line ? `:${fp.line}` : ""}`))
          .child(div().id("fp-close").px(8).py(3).rounded(6).text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(close).child("✕")))
        .child(body));
  }

  /** Read-only review modal of file patches collected from one folded work run. */
  workReviewEl(R, t) {
    const wr = this.workReview;
    const files = wr.files;
    const sel = Math.max(0, Math.min(files.length - 1, wr.sel ?? 0));
    const cur = files[sel];
    const totAdd = files.reduce((a, f) => a + f.added, 0);
    const totDel = files.reduce((a, f) => a + f.removed, 0);
    const close = (_e, cx) => { cx.stop_propagation(); this.workReview = null; cx.notify(); };
    const mono = settings().font_family || "JetBrains Mono";
    const list = v_flex().id("wr-files").flex_none().w(260).h_full().border_r(1).border_color(t.border).p(8).gap(2).overflow_y_scroll()
      .children(files.map((f, i) => {
        const on = i === sel;
        const name = f.path.split("/").pop() || f.path;
        const dir = f.path.slice(0, Math.max(0, f.path.length - name.length));
        return h_flex().id(`wrf-${i}`).flex_none().px(8).py(6).gap(6).items_center().rounded(6).cursor_pointer()
          .when(on, (el) => el.bg(t.hover))
          .when(!on, (el) => el.hover((s) => s.bg(t.line1)))
          .on_click((_e, cx) => { cx.stop_propagation(); wr.sel = i; cx.notify(); })
          .child(div().flex_none().w(14).font_family(mono).text_size(11).text_color(f.change === "A" ? t.diffAdd : f.change === "D" ? t.diffDel : t.accent).child(f.change))
          .child(v_flex().flex_1().min_w(0)
            .child(div().text_size(12.5).font_medium().truncate().text_color(t.foreground).child(name))
            .when(!!dir, (el) => el.child(div().text_size(10.5).font_family(mono).truncate().text_color(t.dim).child(dir))))
          .child(h_flex().flex_none().gap(4).font_family(mono).text_size(11)
            .when(f.added > 0, (el) => el.child(div().text_color(t.diffAdd).child(`+${f.added}`)))
            .when(f.removed > 0, (el) => el.child(div().text_color(t.diffDel).child(`−${f.removed}`))));
      }));
    const patch = v_flex().id("wr-patch").flex_1().min_w(0).h_full().p(14).gap(10).overflow_y_scroll()
      .when(!!cur, (el) => el
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().font_family(mono).text_size(12.5).text_color(t.secondary).child(cur.path))
          .when(cur.added > 0, (x) => x.child(div().font_family(mono).text_size(12).text_color(t.diffAdd).child(`+${cur.added}`)))
          .when(cur.removed > 0, (x) => x.child(div().font_family(mono).text_size(12).text_color(t.diffDel).child(`−${cur.removed}`)))
          .child(R.copyBtn(`wrp-${sel}`, cur.lines.join("\n"))))
        .child(cur.lines.length ? R.diffLinesEl(`wr-${sel}`, cur.lines, cur.lang, cur.path) : div().text_size(12.5).text_color(t.dim).child("No patch lines recorded in transcript.")));
    return div().id("wr-veil").absolute().inset_0().flex().items_center().justify_center().p(28).bg("#00000055")
      .on_mouse_down("left", close)
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(v_flex().id("wr-card").w(1040).max_w("100%").h("84%").rounded(12).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_lg().overflow_hidden()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(h_flex().h(42).px(14).gap(10).items_center().border_b(1).border_color(t.border)
          .child(div().text_size(14).font_semibold().child("Turn changes"))
          .child(div().font_family(mono).text_size(12).text_color(t.muted).child(`${files.length} ${files.length === 1 ? "file" : "files"}`))
          .when(totAdd > 0, (el) => el.child(div().font_family(mono).text_size(12).text_color(t.diffAdd).child(`+${totAdd}`)))
          .when(totDel > 0, (el) => el.child(div().font_family(mono).text_size(12).text_color(t.diffDel).child(`−${totDel}`)))
          .child(div().flex_1())
          .child(div().id("wr-close").px(8).py(3).rounded(6).text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(close).child("✕")))
        .child(h_flex().flex_1().min_h(0).w_full().child(list).child(patch)));
  }

  /** Esc to omp, the way its pickers and settings sheets close. */
  dismissSheet() {
    if (this.phase !== "live") return;
    const bytes = keyBytes({ key: "escape", modifiers: {} }, this.kitty);
    if (bytes) this.send({ t: "in", data: bytes });
  }

  menuEl(sf, t) {
    const items = this.menu.items;
    const zoom = Number(settings().zoom) || 1;
    const w = (this.size?.width ?? 800) / zoom;
    const h = (this.size?.height ?? 600) / zoom;
    const at = this.menu.at ?? { x: w / 2 - 110, y: h / 3 };
    const x = Math.max(8, Math.min(at.x, w - 240));
    const y = Math.max(8, Math.min(at.y, h - (items.length * 28 + 16)));
    return div().id("menu-veil").absolute().inset_0()
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.menu = null; cx.notify(); })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.menu = null; cx.notify(); })
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(v_flex().id("menu").absolute().left(x).top(y).min_w(220).max_h(320).overflow_y_scroll().p(4).rounded(10).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_lg()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .children((() => {
          let actIdx = 0;
          return items.map((it, i) => {
            if (it === "-") return div().id(`msep-${i}`).h(1).my(3).mx(6).bg(t.border);
            const idx = actIdx++;
            const sel = (this.menu.sel ?? 0) === idx;
            const o = typeof it === "string" ? { id: it, label: it.replace(/[-_]/g, " ").replace(/^./, (c) => c.toUpperCase()) } : it;
            return h_flex().id(`mi-${i}`).flex_none().gap(8).px(10).h(28).items_center().rounded(6).text_size(13).cursor_pointer()
              .when(sel, (el) => el.bg(t.hover))
              .when(!!o.danger, (el) => el.text_color(t.ansi1 ?? t.blocked)).hover((s) => s.bg(t.hover))
              .child(div().flex_1().child(o.label ?? o.id)).when(!!o.detail, (el) => el.child(div().text_size(11.5).text_color(t.dim).child(o.detail)))
              .on_click((e, cx) => {
                cx.stop_propagation();
                const node = this.menu.node;
                this.menu = null;
                if (o.id === "reply-selection") {
                  if (o.text && this.composer) this.composer.insertQuote(formatQuote(o.text));
                } else if (o.id === "switch-view") {
                  const tab = panes().find(p => p.pane === this.pane)?.tab;
                  if (tab) openOverlay({ mod: MOD, kind: "dialog", modal: true, width: 280, height: 84, props: { switchTab: tab, pane: this.pane } });
                } else new Renderer(this.env(sf, t)).run(node, o.id, e, cx);
                cx.notify();
              });
          });
        })()));
  }

  /** omp handed its pane to a terminal program (an interactive command, $EDITOR): show its output. */
  suspendedEl(t) {
    const lines = parseAnsi(this.grid).slice(-14);
    return h_flex().id("suspended").w_full().justify_center().px(24)
      .child(v_flex().w_full().max_w(COLUMN).gap(6).p(12).rounded(10).border_1().border_color(t.border).bg(t.surface)
        .child(div().text_size(12).text_color(t.muted).child("omp is running a terminal program; its output (input goes to it as typed):"))
        .child(v_flex().font_family(settings().font_family || "JetBrains Mono").text_size(12)
          .children(lines.map((runs, i) => div().id(`sg${i}`).whitespace_nowrap().child(runs.map((r) => r.text).join("") || " ")))));
  }

  exitBar(t) {
    return div().absolute().bottom(16).left(0).right(0).flex().justify_center()
      .child(h_flex().id("exited").gap(10).items_center().px(14).py(8).rounded(10).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_md().text_size(13)
        .child(div().text_color(t.muted).child(`omp exited${this.exitCode ? ` (${this.exitCode})` : ""}`))
        .child(div().id("restart").px(10).h(26).flex().items_center().rounded(6).bg(t.solid ?? t.accent).text_color(t.solid_foreground ?? t.background).cursor_pointer()
          .on_click((_e, cx) => this.restart(cx)).child("Start again")));
  }

  placeholder(t) {
    const label = { connecting: "Connecting…", starting: "Starting omp…", live: "Waiting for omp…", lost: "Lost the omp host", exited: "omp exited" }[this.phase] ?? "";
    const grid = this.grid.trim() ? parseAnsi(this.grid).slice(-30) : [];
    return v_flex().size_full().items_center().justify_center().gap(16)
      .child(h_flex().gap(14).items_center().child(this.logo(44)).child(div().text_size(32).font_family(settings().font_family || "JetBrains Mono").child("omp")))
      .child(h_flex().gap(8).items_center().text_size(13).text_color(t.muted)
        .when(this.phase === "connecting" || this.phase === "starting" || this.phase === "live", (el) => el.child(div().frames(["◜", "◠", "◝", "◞", "◡", "◟"], 90)))
        .child(label))
      .when(!!this.error, (el) => el.child(div().max_w(640).text_size(12).text_color(t.ansi1 ?? t.blocked).child(this.error)))
      .when(grid.length > 0, (el) => el.child(v_flex().max_w(760).max_h(300).overflow_y_scroll().p(10).rounded(8).bg(t.surface).font_family(settings().font_family || "JetBrains Mono").text_size(12)
        .children(grid.map((runs, i) => div().id(`g${i}`).whitespace_nowrap().child(runs.map((r) => r.text).join("") || " ")))))
      .when(this.phase === "lost" || this.phase === "exited", (el) => el.child(div().id("retry").px(12).h(28).flex().items_center().rounded(7).bg(t.solid ?? t.accent)
        .text_color(t.solid_foreground ?? t.background).text_size(13).cursor_pointer().on_click((_e, cx) => this.restart(cx)).child(this.phase === "lost" ? "Reconnect" : "Start again")));
  }
}
