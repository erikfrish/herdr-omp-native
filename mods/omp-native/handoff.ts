import { openSync, closeSync, readSync, readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { ProcessGone, processTable } from "./procinfo.ts";

const [operation, targetPid, nativeState, expectedPid, expectedStart, expectedSession] = process.argv.slice(2);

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
  const table = processTable();
  const isOmp = (pid: number) => {
    const exe = table.exe(pid);
    return exe !== null && basename(exe) === "omp";
  };
  if (operation === "wait") {
    if (!targetPid || !/^[1-9]\d*$/.test(targetPid) || !nativeState || !/^\d+$/.test(nativeState)) throw new Error("Invalid previous OMP process.");
    const until = Date.now() + 10000;
    while (table.identity(Number(targetPid))?.started === nativeState) {
      if (Date.now() >= until) throw new Error("The previous OMP process is still running; session not reopened.");
      await Bun.sleep(50);
    }
    process.exit(0);
  }
  if (operation !== "inspect" && operation !== "stop") throw new Error("Unknown handoff operation.");
  if (!targetPid || !/^[1-9]\d*$/.test(targetPid)) throw new Error("No running OMP process.");
  let pid = Number(targetPid);
  if (nativeState) {
    const host = JSON.parse(readFileSync(nativeState, "utf8"));
    if (host.pid !== pid || !Number.isSafeInteger(host.omp) || host.omp <= 0) throw new Error("The native OMP host changed. Try again.");
    pid = host.omp;
    if (table.identity(pid)?.ppid !== host.pid) throw new Error("The native host no longer owns this OMP process.");
  } else if (!isOmp(pid)) {
    // An interactive shell may remain the foreground group leader while OMP is its child.
    const leader = table.identity(pid);
    if (!leader) throw new Error("The foreground terminal does not own a single OMP process.");
    const omps = table.children(pid).filter(p => isOmp(p) && table.identity(p)?.pgid === leader.pgid);
    if (omps.length !== 1) throw new Error("The foreground terminal does not own a single OMP process.");
    pid = omps[0]!;
  }
  const ident = table.identity(pid);
  const omp = table.exe(pid);
  if (!ident || !omp || basename(omp) !== "omp") throw new Error("The pane is no longer running OMP.");
  const started = ident.started;
  const sessions = new Set<string>();
  for (const file of table.openFiles(pid, path => path.endsWith(".jsonl"))) {
    if (!file.writable) continue;
    try {
      if (!statSync(file.path).isFile() || !sessionHeader(file.path)) continue;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
    sessions.add(file.path);
  }
  if (sessions.size !== 1) throw new Error("Cannot identify a single saved OMP session. The current view was not closed.");
  const command = table.command(pid);
  const env = command.env.filter((s) => /^(HOME|OMP_PROFILE|PI_PROFILE|PI_CODING_AGENT_DIR)=/.test(s));
  const args: string[] = [];
  for (let i = 1; i < command.argv.length && command.argv[i] !== "--"; i++) {
    const a = command.argv[i]!;
    if (a === "--profile" || a === "--session-dir") {
      if (i + 1 >= command.argv.length) throw new Error(`OMP was started with ${a} but no value.`);
      args.push(a, command.argv[++i]!);
    } else if (/^--(?:profile|session-dir)=/.test(a) || a === "--no-extensions") args.push(a);
  }
  const cwd = table.cwd(pid);
  const session = sessions.values().next().value;
  if (table.identity(pid)?.started !== started) throw new Error("OMP exited before switching views.");
  if (operation === "stop") {
    if (String(pid) !== expectedPid || started !== expectedStart || !sessions.has(expectedSession ?? "")) throw new Error("OMP changed sessions before switching. No process was stopped.");
    // The identity check and the signal are separate syscalls; re-check immediately before signalling a reusable pid.
    if (table.identity(pid)?.started !== started) throw new Error("OMP exited before switching views.");
    process.kill(pid, "SIGTERM"); // omp flushes its draft and closes its session on SIGTERM.
    const until = Date.now() + 8000;
    while (table.identity(pid)?.started === started) {
      if (Date.now() >= until) throw new Error("OMP did not exit cleanly; no second process was started.");
      await Bun.sleep(50);
    }
  }
  console.log(JSON.stringify({ session, cwd, omp, args, env, pid: String(pid), started }));
} catch (e) {
  console.error(e instanceof ProcessGone ? "OMP exited before switching views." : e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
