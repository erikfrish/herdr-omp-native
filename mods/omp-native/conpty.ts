// Loaded into omp on Windows (BUN_OPTIONS=--preload, see host.ts). The pty there is a
// ConPTY: it drops APC strings, which TSP messages are, and answers DA1 itself, ahead of
// the host's hello, so omp would take the host for a plain terminal. OSC strings do pass,
// so what omp writes to its terminal goes out with both as OSC 877, which wire.ts reads.
import { createRequire } from "node:module";

// Not an import: that would fix the module's named exports before they are replaced here.
const fs = createRequire(import.meta.url)("node:fs");

// For this process only: programs omp starts must not load it.
const rest = (process.env.BUN_OPTIONS ?? "").replace(/"--preload=[^"]*\/conpty\.ts"/, "").trim();
if (rest) process.env.BUN_OPTIONS = rest;
else delete process.env.BUN_OPTIONS;

const TSP = "\x1b_tsp;";
const DA1 = "\x1b[c";
const wrap = (s: string) => s.replaceAll(TSP, "\x1b]877;tsp;").replaceAll(DA1, "\x1b]877;da1\x1b\\");
/** `b` rewritten, or null when it holds neither. latin1 keeps every byte as it is. */
function wrapBytes(b: Uint8Array): Buffer | null {
  const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  return buf.includes(TSP) || buf.includes(DA1) ? Buffer.from(wrap(buf.toString("latin1")), "latin1") : null;
}
const slice = (data: Uint8Array, offset = 0, length = data.byteLength - offset) => data.subarray(offset, offset + length);

if (process.stdout.isTTY) {
  const { write, writeSync } = fs;
  // Callers count their own bytes: a rewritten buffer goes out whole and reports theirs.
  fs.write = (...a: any[]) => {
    const [fd, data, offset, length] = a;
    const done = a[a.length - 1];
    const part = fd === 1 && data instanceof Uint8Array && a.length === 6 ? slice(data, offset, length) : null;
    const bytes = part && wrapBytes(part);
    if (!bytes) return write(...a);
    const next = (at: number) => write(fd, bytes, at, bytes.byteLength - at, null, (err: Error | null, n: number) => {
      if (err) done(err, 0, data);
      else if (at + n < bytes.byteLength) next(at + n);
      else done(null, part.byteLength, data);
    });
    next(0);
  };
  fs.writeSync = (...a: any[]) => {
    const [fd, data, offset, length] = a;
    const part = fd === 1 && data instanceof Uint8Array ? slice(data, offset, length) : null;
    const bytes = part && wrapBytes(part);
    if (!bytes) return writeSync(...a);
    for (let at = 0; at < bytes.byteLength; ) at += writeSync(fd, bytes, at, bytes.byteLength - at, null);
    return part.byteLength;
  };
  const stdoutWrite = process.stdout.write.bind(process.stdout) as (...a: any[]) => boolean;
  process.stdout.write = (data: any, ...more: any[]) =>
    stdoutWrite(typeof data === "string" ? wrap(data) : wrapBytes(data) ?? data, ...more);
}
