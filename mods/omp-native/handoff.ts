import { openSync, closeSync, readSync, readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { basename } from "node:path";

const [operation, targetPid, nativeState, expectedPid, expectedStart, expectedSession] = process.argv.slice(2);

function identity(base: string) {
  try {
    const stat = readFileSync(`${base}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return fields[0] === "Z" ? null : fields[19];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

function sessionHeader(file: string) {
  const fd = openSync(file, "r");
  const buf = Buffer.alloc(16384);
  try {
    const text = buf.toString("utf8", 0, readSync(fd, buf));
    for (const line of text.split("\n", 3)) {
      try { if (JSON.parse(line)?.type === "session") return true; } catch {}
    }
    return false;
  } finally {
    closeSync(fd);
  }
}

try {
  if (operation === "wait") {
    if (!targetPid || !/^[1-9]\d*$/.test(targetPid) || !nativeState || !/^\d+$/.test(nativeState)) throw new Error("Invalid previous OMP process.");
    const until = Date.now() + 10000;
    while (identity(`/proc/${targetPid}`) === nativeState) {
      if (Date.now() >= until) throw new Error("The previous OMP process is still running; session not reopened.");
      await Bun.sleep(50);
    }
    process.exit(0);
  }
  if (process.platform !== "linux") throw new Error("Switching OMP views currently requires a local Linux terminal.");
  if (!targetPid || !/^[1-9]\d*$/.test(targetPid)) throw new Error("No running OMP process.");
  let pid = targetPid;
  if (nativeState) {
    const host = JSON.parse(readFileSync(nativeState, "utf8"));
    if (host.pid !== Number(targetPid) || !Number.isSafeInteger(host.omp) || host.omp <= 0) throw new Error("The native OMP host changed. Try again.");
    pid = String(host.omp);
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    if (stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1] !== targetPid) throw new Error("The native host no longer owns this OMP process.");
  } else if (basename(readlinkSync(`/proc/${pid}/exe`)) !== "omp") {
    // An interactive shell may remain the foreground group leader while OMP is its child.
    const fields = (p: string) => {
      const stat = readFileSync(`/proc/${p}/stat`, "utf8");
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    };
    const group = fields(pid)[2];
    const children = readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(/\s+/);
    const omps = children.filter(p => {
      try { return basename(readlinkSync(`/proc/${p}/exe`)) === "omp" && fields(p)[2] === group; }
      catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; }
    });
    if (omps.length !== 1) throw new Error("The foreground terminal does not own a single OMP process.");
    pid = omps[0]!;
  }
  const base = `/proc/${pid}`;
  const started = identity(base);
  const omp = readlinkSync(`${base}/exe`);
  if (!started || basename(omp) !== "omp") throw new Error("The pane is no longer running OMP.");
  const sessions = new Set<string>();
  for (const fd of readdirSync(`${base}/fd`)) {
    try {
      const file = readlinkSync(`${base}/fd/${fd}`);
      if (!file.endsWith(".jsonl")) continue;
      const flags = /^flags:\s+([0-7]+)/m.exec(readFileSync(`${base}/fdinfo/${fd}`, "utf8"));
      if (!flags || !(parseInt(flags[1]!, 8) & 3) || !statSync(file).isFile() || !sessionHeader(file)) continue;
      sessions.add(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
  }
  if (sessions.size !== 1) throw new Error("Cannot identify a single saved OMP session. The current view was not closed.");
  const env = readFileSync(`${base}/environ`, "utf8").split("\0").filter((s) => /^(HOME|OMP_PROFILE|PI_PROFILE|PI_CODING_AGENT_DIR)=/.test(s));
  const argv = readFileSync(`${base}/cmdline`, "utf8").split("\0");
  const args: string[] = [];
  for (let i = 1; i < argv.length && argv[i] !== "--"; i++) {
    const a = argv[i]!;
    if (a === "--profile" || a === "--session-dir") args.push(a, argv[++i]!);
    else if (/^--(?:profile|session-dir)=/.test(a) || a === "--no-extensions") args.push(a);
  }
  const cwd = readlinkSync(`${base}/cwd`);
  if (identity(base) !== started) throw new Error("OMP exited before switching views.");
  if (operation === "stop") {
    if (pid !== expectedPid || started !== expectedStart || !sessions.has(expectedSession ?? "")) throw new Error("OMP changed sessions before switching. No process was stopped.");
    process.kill(Number(pid), "SIGTERM"); // omp flushes its draft and closes its session on SIGTERM.
    const until = Date.now() + 8000;
    while (identity(base) === started) {
      if (Date.now() >= until) throw new Error("OMP did not exit cleanly; no second process was started.");
      await Bun.sleep(50);
    }
  } else if (operation !== "inspect") throw new Error("Unknown handoff operation.");
  console.log(JSON.stringify({ session: sessions.values().next().value, cwd, omp, args, env, pid, started }));
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
