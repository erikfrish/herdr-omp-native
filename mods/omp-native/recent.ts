// recent.ts <cwd>: that folder's five newest omp sessions as JSON [{ path, title, at }].
// Run by the view with bun, as omp's home may differ from the app's (OMP_NATIVE_HOME).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanTitle, sessionDirs } from "./sessions.js";

const home = process.env.OMP_NATIVE_HOME || os.homedir();
const head = Buffer.alloc(4000);
let out: { path: string; title: string; at: string }[] = [];
for (const dir of sessionDirs(path.join(home, ".omp", "agent", "sessions"), process.argv[2] ?? home, home)) {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".jsonl")).sort().reverse().slice(0, 5);
  } catch {
    continue;
  }
  out = names.map((n) => {
    const file = path.join(dir, n);
    let title = "";
    try {
      const fd = fs.openSync(file, "r");
      try {
        for (const line of head.toString("utf8", 0, fs.readSync(fd, head, 0, head.length, 0)).split("\n")) {
          try {
            const j = JSON.parse(line);
            if (j.type === "title" && j.title) title = j.title;
          } catch {}
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch {}
    const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)/.exec(n);
    return { path: file, title: cleanTitle(title), at: m ? `${m[1]} ${m[2]}:${m[3]}` : "" };
  });
  if (out.length) break;
}
console.log(JSON.stringify(out));
