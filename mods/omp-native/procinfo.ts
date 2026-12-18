// Read-only process inspection for the OMP view handoff, over /proc on Linux and libproc/sysctl on macOS.
// Everything is read from kernel structures: argv and environment keep their exact bytes, and nothing
// parses `ps` output. Callers get one platform-neutral view so handoff.ts has a single code path.
import { readFileSync, readdirSync, readlinkSync } from "node:fs";
import { dlopen, FFIType, ptr } from "bun:ffi";

export class ProcessGone extends Error {
  constructor() { super("The process has exited."); }
}

export interface Identity {
  /** Numeric string that is stable for one process lifetime and differs once a pid is reused. */
  started: string;
  ppid: number;
  pgid: number;
}

export interface OpenFile { path: string; writable: boolean }

export interface ProcessTable {
  /** Null once the process is gone or only a zombie remains. */
  identity(pid: number): Identity | null;
  /** Absolute path of the running executable, or null when it cannot be resolved (gone/zombie). */
  exe(pid: number): string | null;
  children(pid: number): number[];
  /** Exact argv (argv[0] first) and `NAME=value` environment entries. Throws ProcessGone. */
  command(pid: number): { argv: string[]; env: string[] };
  /** Throws ProcessGone. */
  cwd(pid: number): string;
  /** Open files whose path passes `accept`. Throws ProcessGone. */
  openFiles(pid: number, accept: (path: string) => boolean): OpenFile[];
}

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;
const goneCode = (e: unknown) => code(e) === "ENOENT" || code(e) === "ESRCH";

function linuxTable(): ProcessTable {
  const fields = (pid: number) => {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  };
  const nulSplit = (text: string) => {
    const parts = text.split("\0");
    if (parts[parts.length - 1] === "") parts.pop();
    return parts;
  };
  const read = <T>(fn: () => T): T => {
    try { return fn(); } catch (e) { if (goneCode(e)) throw new ProcessGone(); throw e; }
  };
  return {
    identity(pid) {
      try {
        const f = fields(pid);
        return f[0] === "Z" ? null : { started: f[19]!, ppid: Number(f[1]), pgid: Number(f[2]) };
      } catch (e) {
        if (goneCode(e)) return null;
        throw e;
      }
    },
    exe(pid) {
      try { return readlinkSync(`/proc/${pid}/exe`); } catch (e) { if (goneCode(e)) return null; throw e; }
    },
    children(pid) {
      try {
        return readFileSync(`/proc/${pid}/task/${pid}/children`, "utf8").trim().split(/\s+/).filter(Boolean).map(Number);
      } catch (e) {
        if (goneCode(e)) return [];
        throw e;
      }
    },
    command(pid) {
      return read(() => ({
        argv: nulSplit(readFileSync(`/proc/${pid}/cmdline`, "utf8")),
        env: nulSplit(readFileSync(`/proc/${pid}/environ`, "utf8")),
      }));
    },
    cwd(pid) {
      return read(() => readlinkSync(`/proc/${pid}/cwd`));
    },
    openFiles(pid, accept) {
      const base = `/proc/${pid}`;
      const out: OpenFile[] = [];
      for (const fd of read(() => readdirSync(`${base}/fd`))) {
        try {
          const path = readlinkSync(`${base}/fd/${fd}`);
          if (!accept(path)) continue;
          const flags = /^flags:\s+([0-7]+)/m.exec(readFileSync(`${base}/fdinfo/${fd}`, "utf8"));
          if (!flags) continue;
          out.push({ path, writable: (parseInt(flags[1]!, 8) & 3) !== 0 });
        } catch (e) {
          if (code(e) !== "ENOENT") throw e;
        }
      }
      return out;
    },
  };
}

// <sys/proc_info.h> / <libproc.h> layouts on arm64 and x86_64 macOS.
const PROC_PIDLISTFDS = 1;
const PROC_PIDVNODEPATHINFO = 9;
const PROC_PIDFDVNODEPATHINFO = 2;
const PROX_FDTYPE_VNODE = 1;
const SZOMB = 5;
// sysctl kern.proc.pid returns one struct kinfo_proc (648 bytes). Unlike proc_pidinfo, which fails for a zombie
// its parent has not reaped yet, it still answers for one, with p_stat == SZOMB.
const KERN_PROC_PID_MIB = [1, 14, 1];
const KINFO_PROC_SIZE = 648;
const KP_STARTTIME_SEC = 0; // extern_proc.p_starttime: int64 tv_sec, int32 tv_usec at 8.
const KP_STARTTIME_USEC = 8;
const KP_STAT = 36; // extern_proc.p_stat (uint8)
const KP_PID = 40; // extern_proc.p_pid
const KP_PPID = 560; // eproc.e_ppid
const KP_PGID = 564; // eproc.e_pgid
const FWRITE = 2; // kernel open flags (FREAD=1, FWRITE=2), not O_* values.
const FDINFO_SIZE = 8; // proc_fdinfo { int32 fd; uint32 fdtype; }
const VNODE_PATHINFO_SIZE = 2352; // proc_vnodepathinfo: cdir then rdir, each 152 bytes of vnode_info + 1024 path.
const VNODE_PATH_OFFSET = 152;
const FD_VNODE_SIZE = 1200; // proc_fileinfo (24) + vnode_info (152) + 1024 path.
const FD_VNODE_PATH_OFFSET = 176;
const MAXPATHLEN = 1024;
const KERN_ARGMAX = [1, 8];
const KERN_PROCARGS2 = 49;

function darwinTable(): ProcessTable {
  const { symbols: c } = dlopen("/usr/lib/libSystem.B.dylib", {
    proc_pidinfo: { args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    proc_pidfdinfo: { args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    proc_pidpath: { args: [FFIType.i32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    proc_listchildpids: { args: [FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    sysctl: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
  });
  const cstr = (buf: Buffer, offset: number, max: number) => {
    const end = buf.indexOf(0, offset);
    return buf.toString("utf8", offset, end < 0 || end > offset + max ? offset + max : end);
  };
  // Null once the pid is not in the process table at all (reaped).
  const kinfo = (pid: number) => {
    const buf = Buffer.alloc(KINFO_PROC_SIZE);
    const len = new BigUint64Array([BigInt(buf.length)]);
    if (c.sysctl(ptr(new Int32Array([...KERN_PROC_PID_MIB, pid])), 4, ptr(buf), ptr(len), null, 0n) !== 0) throw new Error(`Cannot inspect process ${pid}.`);
    if (len[0] === 0n) return null;
    if (len[0] !== BigInt(KINFO_PROC_SIZE) || buf.readInt32LE(KP_PID) !== pid) throw new Error(`Unexpected process record for ${pid}.`);
    return {
      zombie: buf.readUInt8(KP_STAT) === SZOMB,
      ppid: buf.readInt32LE(KP_PPID),
      pgid: buf.readInt32LE(KP_PGID),
      started: (buf.readBigInt64LE(KP_STARTTIME_SEC) * 1000000n + BigInt(buf.readInt32LE(KP_STARTTIME_USEC))).toString(),
    };
  };
  const identity = (pid: number): Identity | null => {
    const info = kinfo(pid);
    return !info || info.zombie ? null : { started: info.started, ppid: info.ppid, pgid: info.pgid };
  };
  const gone = (pid: number, what: string): never => {
    if (!identity(pid)) throw new ProcessGone();
    throw new Error(`Cannot read ${what} of process ${pid}.`);
  };
  return {
    identity,
    exe(pid) {
      const buf = Buffer.alloc(4096);
      const n = c.proc_pidpath(pid, ptr(buf), buf.length);
      return n > 0 ? buf.toString("utf8", 0, n) : null;
    },
    children(pid) {
      for (let cap = 256; ; cap *= 4) {
        const ids = new Int32Array(cap);
        const n = c.proc_listchildpids(pid, ptr(ids), cap * 4);
        if (n < 0) return [];
        if (n < cap) return [...ids.subarray(0, n)];
      }
    },
    command(pid) {
      const max = new Int32Array(1);
      const maxLen = new BigUint64Array([4n]);
      if (c.sysctl(ptr(new Int32Array(KERN_ARGMAX)), 2, ptr(max), ptr(maxLen), null, 0n) !== 0 || max[0]! <= 0) throw new Error("Cannot size process arguments.");
      const buf = Buffer.alloc(max[0]!);
      const len = new BigUint64Array([BigInt(buf.length)]);
      if (c.sysctl(ptr(new Int32Array([1, KERN_PROCARGS2, pid])), 3, ptr(buf), ptr(len), null, 0n) !== 0) gone(pid, "arguments");
      const data = buf.subarray(0, Number(len[0]));
      if (data.length < 4) throw new Error(`Malformed arguments for process ${pid}.`);
      // argc, NUL-terminated executable path, NUL padding, argc argv strings, then environment strings.
      const argc = data.readInt32LE(0);
      let o = data.indexOf(0, 4);
      if (argc < 0 || o < 0) throw new Error(`Malformed arguments for process ${pid}.`);
      while (o < data.length && data[o] === 0) o++;
      const take = () => {
        let end = data.indexOf(0, o);
        if (end < 0) end = data.length;
        const s = data.toString("utf8", o, end);
        o = end + 1;
        return s;
      };
      const argv: string[] = [];
      for (let i = 0; i < argc; i++) {
        if (o >= data.length) throw new Error(`Malformed arguments for process ${pid}.`);
        argv.push(take());
      }
      const env: string[] = [];
      while (o < data.length && data[o] !== 0) env.push(take());
      // Hardened (platform) binaries have their environment withheld; an omp that shows none cannot be relaunched faithfully.
      if (!env.length) throw new Error(`Cannot read the environment of process ${pid}.`);
      return { argv, env };
    },
    cwd(pid) {
      const buf = Buffer.alloc(VNODE_PATHINFO_SIZE);
      if (c.proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0n, ptr(buf), buf.length) !== VNODE_PATHINFO_SIZE) gone(pid, "working directory");
      const path = cstr(buf, VNODE_PATH_OFFSET, MAXPATHLEN);
      if (!path) throw new Error(`Process ${pid} has no working directory.`);
      return path;
    },
    openFiles(pid, accept) {
      let list = Buffer.alloc(0);
      let n = 0;
      for (let cap = 64 * FDINFO_SIZE; ; cap *= 4) {
        list = Buffer.alloc(cap);
        n = c.proc_pidinfo(pid, PROC_PIDLISTFDS, 0n, ptr(list), cap);
        if (n <= 0) gone(pid, "open files");
        if (n < cap) break;
      }
      const out: OpenFile[] = [];
      const buf = Buffer.alloc(FD_VNODE_SIZE);
      for (let o = 0; o + FDINFO_SIZE <= n; o += FDINFO_SIZE) {
        if (list.readUInt32LE(o + 4) !== PROX_FDTYPE_VNODE) continue;
        buf.fill(0);
        // A descriptor closed since the listing simply is not open any more.
        if (c.proc_pidfdinfo(pid, list.readInt32LE(o), PROC_PIDFDVNODEPATHINFO, ptr(buf), FD_VNODE_SIZE) !== FD_VNODE_SIZE) continue;
        const path = cstr(buf, FD_VNODE_PATH_OFFSET, MAXPATHLEN);
        if (path && accept(path)) out.push({ path, writable: (buf.readUInt32LE(0) & FWRITE) !== 0 });
      }
      return out;
    },
  };
}

export function processTable(platform: string = process.platform): ProcessTable {
  if (platform === "linux") return linuxTable();
  if (platform === "darwin") return darwinTable();
  throw new Error("Switching OMP views requires a local Linux or macOS terminal.");
}
