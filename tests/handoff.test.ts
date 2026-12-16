import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { processTable } from "../mods/omp-native/procinfo.ts";

// Every process here is a disposable fixture: a copy of the bun binary named `omp` (the handoff keys on the
// executable's name) running a script that holds session files open. No real OMP session is ever touched.
setDefaultTimeout(30000);

const HANDOFF = path.join(import.meta.dir, "../mods/omp-native/handoff.ts");
// A space in the root exercises every path the handoff reports or opens.
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "omp handoff ")));
const fixtureOmp = path.join(root, "bin dir", "omp");
const fixtureScript = path.join(root, "fixture.ts");
const shellScript = path.join(root, "shell.ts");
const table = processTable();

beforeAll(() => {
  fs.mkdirSync(path.dirname(fixtureOmp), { recursive: true });
  fs.copyFileSync(process.execPath, fixtureOmp);
  fs.chmodSync(fixtureOmp, 0o755);
  fs.writeFileSync(fixtureScript, `
import { openSync } from "node:fs";
for (const [file, flag] of JSON.parse(process.env.FIXTURE_SPEC ?? "[]")) openSync(file, flag);
console.log("ready " + process.pid);
setInterval(() => {}, 1 << 30);
`);
  // Stands in for an interactive shell: a foreground-group leader whose children are the fixtures.
  fs.writeFileSync(shellScript, `
const [omp, fixture, kids] = [process.argv[2]!, process.argv[3]!, JSON.parse(process.argv[4]!)];
for (const detached of kids) Bun.spawn([omp, fixture], { detached, stdout: "inherit", env: process.env });
console.log("shell " + process.pid);
// A parent that never reaps leaves its exited children as zombies.
if (process.argv[5] === "freeze") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
setInterval(() => {}, 1 << 30);
`);
});

const running: Bun.Subprocess[] = [];
// Fixture omps started by a shell fixture are not children of this test, so they are killed by pid.
const orphans: number[] = [];
afterEach(() => {
  for (const p of running.splice(0)) p.kill("SIGKILL");
  for (const pid of orphans.splice(0)) {
    try { process.kill(pid, "SIGKILL"); } catch {}
  }
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

let counter = 0;
function session(name = `s${++counter}`, header = true) {
  const dir = path.join(root, `sessions ${name}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `ünï ${name}.jsonl`);
  fs.writeFileSync(file, (header ? `${JSON.stringify({ type: "session", id: name })}\n` : "") + `${JSON.stringify({ type: "message" })}\n`);
  return file;
}

async function firstLines(proc: Bun.Subprocess<"ignore", "pipe", "inherit">, count: number, prefix: string) {
  const out: string[] = [];
  let buffered = "";
  for await (const chunk of proc.stdout) {
    buffered += Buffer.from(chunk).toString();
    for (let nl = buffered.indexOf("\n"); nl >= 0; nl = buffered.indexOf("\n")) {
      const line = buffered.slice(0, nl);
      buffered = buffered.slice(nl + 1);
      if (line.startsWith(prefix)) out.push(line.slice(prefix.length));
      if (out.length === count) return out;
    }
  }
  throw new Error(`fixture exited before printing ${count} "${prefix}" lines`);
}

interface Opts { opens?: [string, string][]; args?: string[]; env?: Record<string, string>; cwd?: string }
async function spawnOmp(o: Opts = {}) {
  const cwd = o.cwd ?? fs.mkdtempSync(path.join(root, "cwd "));
  const proc = Bun.spawn([fixtureOmp, fixtureScript, ...(o.args ?? [])], {
    cwd, stdout: "pipe", stderr: "inherit", stdin: "ignore",
    env: { PATH: process.env.PATH!, FIXTURE_SPEC: JSON.stringify(o.opens ?? []), ...o.env },
  });
  running.push(proc);
  const [pid] = await firstLines(proc, 1, "ready ");
  expect(Number(pid)).toBe(proc.pid);
  return { proc, pid: proc.pid, cwd: fs.realpathSync(cwd) };
}

async function spawnShell(kids: boolean[], opens: [string, string][], freeze = false) {
  const proc = Bun.spawn([process.execPath, shellScript, fixtureOmp, fixtureScript, JSON.stringify(kids), ...(freeze ? ["freeze"] : [])], {
    stdout: "pipe", stderr: "inherit", stdin: "ignore",
    env: { PATH: process.env.PATH!, FIXTURE_SPEC: JSON.stringify(opens) },
  });
  running.push(proc);
  const lines = await firstLines(proc, kids.length + 1, "");
  for (const line of lines) if (line.startsWith("ready ")) orphans.push(Number(line.slice(6)));
  return proc;
}

async function handoff(...argv: (string | number)[]) {
  const p = Bun.spawn([process.execPath, HANDOFF, ...argv.map(String)], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, stdout, stderr, json: code === 0 && stdout ? JSON.parse(stdout) : null };
}

const alive = (p: Bun.Subprocess) => p.exitCode === null && p.signalCode === null;
async function stillAlive(p: Bun.Subprocess) {
  await Bun.sleep(150);
  return alive(p);
}

test("inspect reports the one writable session, cwd, exact flags and only allowlisted environment", async () => {
  const file = session();
  const env = { HOME: "/home/some one", OMP_PROFILE: "work=prod", PI_PROFILE: "", PI_CODING_AGENT_DIR: "/agent dir/ü", SECRET_TOKEN: "must-not-leak", FIXTURE_NOISE: "x" };
  const { pid, cwd } = await spawnOmp({
    opens: [[file, "a"]],
    args: ["--profile", "my profile", "--model", "not preserved", "--session-dir", "/x y/z", "--no-extensions", "--profile=eq val", "--", "--profile", "after-separator"],
    env,
  });
  const r = await handoff("inspect", pid, "");
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  expect(r.json.session).toBe(file);
  expect(r.json.cwd).toBe(cwd);
  expect(r.json.omp).toBe(fixtureOmp);
  expect(r.json.pid).toBe(String(pid));
  expect(r.json.started).toMatch(/^\d+$/);
  expect(r.json.args).toEqual(["--profile", "my profile", "--session-dir", "/x y/z", "--no-extensions", "--profile=eq val"]);
  expect([...r.json.env].sort()).toEqual(["HOME=/home/some one", "OMP_PROFILE=work=prod", "PI_CODING_AGENT_DIR=/agent dir/ü", "PI_PROFILE="]);
});

test("a read-only session, a non-session .jsonl and non-jsonl files are ignored beside the writable session", async () => {
  const live = session();
  const readOnly = session();
  const headerless = session("nohdr", false);
  const plain = path.join(root, "notes.txt");
  fs.writeFileSync(plain, "x");
  const { pid } = await spawnOmp({ opens: [[readOnly, "r"], [headerless, "a"], [plain, "a"], [live, "r+"], [live, "a"]] });
  const r = await handoff("inspect", pid, "");
  expect(r.code).toBe(0);
  expect(r.json.session).toBe(live);
});

test("no writable session refuses", async () => {
  const { pid, proc } = await spawnOmp({ opens: [[session(), "r"], [session("nohdr", false), "a"]] });
  const r = await handoff("inspect", pid, "");
  expect(r.code).toBe(1);
  expect(r.stderr).toContain("Cannot identify a single saved OMP session");
  expect(alive(proc)).toBe(true);
});

test("two writable sessions refuse, and stop does not signal either", async () => {
  const { pid, proc } = await spawnOmp({ opens: [[session("a"), "a"], [session("b"), "r+"]] });
  expect((await handoff("inspect", pid, "")).code).toBe(1);
  const stop = await handoff("stop", pid, "", pid, "1", session("a"));
  expect(stop.code).toBe(1);
  expect(await stillAlive(proc)).toBe(true);
});

test("a process that is not named omp is refused", async () => {
  const file = session();
  const proc = Bun.spawn([process.execPath, fixtureScript], { stdout: "pipe", stderr: "inherit", stdin: "ignore", env: { PATH: process.env.PATH!, FIXTURE_SPEC: JSON.stringify([[file, "a"]]) } });
  running.push(proc);
  await firstLines(proc, 1, "ready ");
  const r = await handoff("inspect", proc.pid, "");
  expect(r.code).toBe(1);
  expect(r.stderr).toContain("does not own a single OMP process");
});

test("a dangling flag value in the saved arguments refuses instead of resuming with a hole", async () => {
  const { pid } = await spawnOmp({ opens: [[session(), "a"]], args: ["--session-dir"] });
  const r = await handoff("inspect", pid, "");
  expect(r.code).toBe(1);
  expect(r.stderr).toContain("--session-dir");
});

test("stop terminates the verified process, waits for it to exit and reports the inspected identity", async () => {
  const file = session();
  const { pid, proc } = await spawnOmp({ opens: [[file, "a"]], args: ["--profile", "p"] });
  const inspected = (await handoff("inspect", pid, "")).json;
  const r = await handoff("stop", pid, "", inspected.pid, inspected.started, inspected.session);
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  expect(r.json).toEqual(inspected);
  // Handoff only returns once the identity is gone, so the exit must already be observable.
  expect(table.identity(pid)).toBeNull();
  await proc.exited;
  expect(proc.signalCode).toBe("SIGTERM");
});

test("stop refuses and signals nothing when the expected pid, start or session differ", async () => {
  const file = session();
  const { pid, proc } = await spawnOmp({ opens: [[file, "a"]] });
  const good = (await handoff("inspect", pid, "")).json;
  const cases: [string, string[]][] = [
    ["pid", ["1", good.started, good.session]],
    ["start", [good.pid, String(BigInt(good.started) + 1n), good.session]],
    ["session", [good.pid, good.started, session("other")]],
    ["empty session", [good.pid, good.started, ""]],
    ["missing expectations", []],
  ];
  for (const [what, expected] of cases) {
    const r = await handoff("stop", pid, "", ...expected);
    expect([what, r.code, r.stderr.includes("No process was stopped")]).toEqual([what, 1, true]);
    expect(await stillAlive(proc)).toBe(true);
  }
});

test("stop with a reused-pid style start token refuses even when pid and session match", async () => {
  const file = session();
  const { pid, proc } = await spawnOmp({ opens: [[file, "a"]] });
  const r = await handoff("stop", pid, "", pid, "123", file);
  expect(r.code).toBe(1);
  expect(await stillAlive(proc)).toBe(true);
});

test("wait returns at once for a different start token and blocks until the same process exits", async () => {
  const { pid, proc } = await spawnOmp({ opens: [[session(), "a"]] });
  const started = table.identity(pid)!.started;
  const other = await handoff("wait", pid, String(BigInt(started) + 1n));
  expect([other.code, other.stderr]).toEqual([0, ""]);

  const waiting = handoff("wait", pid, started);
  const early = await Promise.race([waiting.then(() => "returned"), Bun.sleep(600).then(() => "blocked")]);
  expect(early).toBe("blocked");
  proc.kill("SIGKILL");
  expect((await waiting).code).toBe(0);
});

test("wait for a process that is already gone succeeds, and malformed arguments are rejected", async () => {
  const { pid, proc } = await spawnOmp({ opens: [[session(), "a"]] });
  const started = table.identity(pid)!.started;
  proc.kill("SIGKILL");
  await proc.exited;
  expect((await handoff("wait", pid, started)).code).toBe(0);
  expect((await handoff("wait", "0", started)).code).toBe(1);
  expect((await handoff("wait", pid, "not-a-number")).code).toBe(1);
  expect((await handoff("wait", pid, "")).code).toBe(1);
});

function writeHost(host: number, omp: number) {
  const file = path.join(root, `host ${++counter}.json`);
  fs.writeFileSync(file, JSON.stringify({ pid: host, omp }));
  return file;
}

test("a native host resolves to its own child omp", async () => {
  const file = session();
  const { pid } = await spawnOmp({ opens: [[file, "a"]] });
  // The test process spawned the fixture, so it is the stand-in host.
  const r = await handoff("inspect", process.pid, writeHost(process.pid, pid));
  expect(r.stderr).toBe("");
  expect(r.json).toMatchObject({ session: file, pid: String(pid) });
});

test("a native host that is not the parent of the recorded omp refuses without stopping it", async () => {
  const file = session();
  const { pid, proc } = await spawnOmp({ opens: [[file, "a"]] });
  const stranger = Bun.spawn([process.execPath, "-e", "setInterval(() => {}, 1 << 30)"], { stdout: "ignore", stderr: "ignore" });
  running.push(stranger);
  const state = writeHost(stranger.pid, pid);
  for (const op of ["inspect", "stop"]) {
    const r = await handoff(op, stranger.pid, state, pid, table.identity(pid)!.started, file);
    expect([op, r.code, r.stderr.includes("no longer owns")]).toEqual([op, 1, true]);
  }
  // The recorded host pid must also be the one the pane reported.
  const mismatch = await handoff("inspect", process.pid, writeHost(stranger.pid, pid));
  expect(mismatch.code).toBe(1);
  expect(await stillAlive(proc)).toBe(true);
});

test("a native host state naming a vanished omp refuses", async () => {
  const { pid, proc } = await spawnOmp({ opens: [[session(), "a"]] });
  const state = writeHost(process.pid, pid);
  proc.kill("SIGKILL");
  await proc.exited;
  expect((await handoff("inspect", process.pid, state)).code).toBe(1);
});

test("a shell leading the foreground group resolves to its single omp child", async () => {
  const file = session();
  const shell = await spawnShell([false], [[file, "a"]]);
  const r = await handoff("inspect", shell.pid, "");
  expect(r.stderr).toBe("");
  expect(r.json.session).toBe(file);
  expect(r.json.omp).toBe(fixtureOmp);
  expect(Number(r.json.pid)).not.toBe(shell.pid);
  const stopped = await handoff("stop", shell.pid, "", r.json.pid, r.json.started, file);
  expect(stopped.code).toBe(0);
  expect(alive(shell)).toBe(true);
});

test("a shell with two omp children, or whose omp is in another process group, refuses", async () => {
  const two = await spawnShell([false, false], [[session(), "a"]]);
  const r = await handoff("inspect", two.pid, "");
  expect([r.code, r.stderr.includes("single OMP process")]).toEqual([1, true]);

  const elsewhere = await spawnShell([true], [[session(), "a"]]);
  const background = await handoff("inspect", elsewhere.pid, "");
  expect([background.code, background.stderr.includes("single OMP process")]).toEqual([1, true]);
});

const exists = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
};

test("an exited omp whose parent has not reaped it is gone: wait returns, inspect refuses cleanly", async () => {
  const file = session();
  const shell = await spawnShell([false], [[file, "a"]], true);
  const inspected = (await handoff("inspect", shell.pid, "")).json;
  const pid = Number(inspected.pid);
  process.kill(pid, "SIGKILL");
  const deadline = Date.now() + 5000;
  while (table.identity(pid) !== null && Date.now() < deadline) await Bun.sleep(25);
  // The frozen parent cannot reap it, so the zombie is still in the process table.
  expect(exists(pid)).toBe(true);
  expect(table.identity(pid)).toBeNull();
  expect(table.exe(pid)).toBeNull();
  const waited = await handoff("wait", pid, inspected.started);
  expect([waited.code, waited.stderr]).toEqual([0, ""]);
  const again = await handoff("inspect", pid, "");
  expect(again.code).toBe(1);
  expect(again.stderr).not.toContain("Cannot inspect");
});

test("stop succeeds when the stopped omp lingers as an unreaped zombie", async () => {
  const file = session();
  const shell = await spawnShell([false], [[file, "a"]], true);
  const inspected = (await handoff("inspect", shell.pid, "")).json;
  const r = await handoff("stop", shell.pid, "", inspected.pid, inspected.started, file);
  expect([r.code, r.stderr]).toEqual([0, ""]);
  expect(exists(Number(inspected.pid))).toBe(true);
  expect(table.identity(Number(inspected.pid))).toBeNull();
});

test("inspect of a pid that no longer exists refuses", async () => {
  const { pid, proc } = await spawnOmp({ opens: [[session(), "a"]] });
  proc.kill("SIGKILL");
  await proc.exited;
  expect((await handoff("inspect", pid, "")).code).toBe(1);
  expect((await handoff("inspect", "0", "")).code).toBe(1);
  expect((await handoff("bogus", pid, "")).code).toBe(1);
});

test("the process table reports a numeric start token, parentage and exact open files", async () => {
  const file = session();
  const { pid, proc } = await spawnOmp({ opens: [[file, "a"], [session("ro"), "r"]] });
  const id = table.identity(pid)!;
  expect(id.started).toMatch(/^\d+$/);
  expect(id.ppid).toBe(process.pid);
  expect(table.identity(pid)!.started).toBe(id.started);
  expect(table.children(process.pid)).toContain(pid);
  expect(table.exe(pid)).toBe(fixtureOmp);
  const files = table.openFiles(pid, (p) => p.endsWith(".jsonl"));
  expect(files).toHaveLength(2);
  expect(files.find((f) => f.path === file)?.writable).toBe(true);
  expect(files.filter((f) => !f.writable)).toHaveLength(1);
  proc.kill("SIGKILL");
  await proc.exited;
  expect(table.identity(pid)).toBeNull();
});

test("argv and environment round-trip exactly, including spaces, empty values and empty arguments", async () => {
  const { pid } = await spawnOmp({ args: ["a b", "", "--flag=x y", "é"], env: { EMPTY: "", SPACED: " a  b ", EQ: "k=v=w" } });
  const { argv, env } = table.command(pid);
  expect(argv).toEqual([fixtureOmp, fixtureScript, "a b", "", "--flag=x y", "é"]);
  for (const entry of ["EMPTY=", "SPACED= a  b ", "EQ=k=v=w"]) expect(env).toContain(entry);
});
