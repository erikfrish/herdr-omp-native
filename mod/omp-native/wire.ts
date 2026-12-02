// What omp writes to its pty, split into the messages the host acts on: TSP
// APC strings (chunks joined), the probes it must answer (DA1, DA2, OSC 10/11,
// DSR, DECRQM), titles, OSC 7501 status, OSC 52 clipboard and stray grid
// text. Everything else (SGR, cursor moves, mode switches) is dropped.

export type OutMsg =
  | { type: "tsp"; verb: string; params: Record<string, string>; body: string }
  | { type: "da1" }
  | { type: "da2" }
  | { type: "osc10" }
  | { type: "osc11" }
  | { type: "dsr" }
  | { type: "decrqm"; mode: string }
  | { type: "kitty"; op: "query" | "push" | "pop" | "set"; flags: number; mode: number }
  | { type: "title"; text: string }
  | { type: "status"; text: string }
  | { type: "clipboard"; text: string }
  | { type: "text"; text: string };

const PARAM = /^[A-Za-z0-9_-]+=[\x21-\x3a\x3c-\x7e]*$/;

/** Splits an APC body after `tsp;` into verb, `k=v` params and body. */
export function splitTsp(inner: string): { verb: string; params: Record<string, string>; body: string } | null {
  let semi = inner.indexOf(";");
  if (semi < 0) return inner ? { verb: inner, params: {}, body: "" } : null;
  const verb = inner.slice(0, semi);
  const params: Record<string, string> = {};
  let pos = semi + 1;
  for (;;) {
    semi = inner.indexOf(";", pos);
    if (semi < 0) break;
    const seg = inner.slice(pos, semi);
    if (!PARAM.test(seg)) break;
    const eq = seg.indexOf("=");
    params[seg.slice(0, eq)] = seg.slice(eq + 1);
    pos = semi + 1;
  }
  return { verb, params, body: inner.slice(pos) };
}

export class OutputParser {
  #decoder = new TextDecoder();
  #rest = "";
  #chunks = new Map<string, { params: Record<string, string>; body: string }>();

  push(data: Uint8Array | string): OutMsg[] {
    const s = this.#rest + (typeof data === "string" ? data : this.#decoder.decode(data, { stream: true }));
    this.#rest = "";
    const out: OutMsg[] = [];
    let text = "";
    const flush = () => {
      if (text) out.push({ type: "text", text });
      text = "";
    };
    let i = 0;
    while (i < s.length) {
      const ch = s.charCodeAt(i);
      if (ch !== 0x1b) {
        const next = s.indexOf("\x1b", i);
        const end = next < 0 ? s.length : next;
        text += s.slice(i, end).replace(/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/g, "");
        i = end;
        continue;
      }
      if (i + 1 >= s.length) {
        this.#rest = s.slice(i);
        break;
      }
      const kind = s[i + 1];
      if (kind === "_" || kind === "]" || kind === "P" || kind === "^") {
        // String sequences end at ST (ESC \) or, for OSC, BEL.
        let end = -1;
        let termLen = 2;
        for (let j = i + 2; j < s.length; j++) {
          const c = s.charCodeAt(j);
          if (c === 0x07 && kind === "]") {
            end = j;
            termLen = 1;
            break;
          }
          if (c === 0x1b && j + 1 < s.length && s[j + 1] === "\\") {
            end = j;
            break;
          }
          if (c === 0x1b && j + 1 >= s.length) break;
        }
        if (end < 0) {
          this.#rest = s.slice(i);
          break;
        }
        flush();
        const inner = s.slice(i + 2, end);
        i = end + termLen;
        if (kind === "_") this.#apc(inner, out);
        else if (kind === "]") this.#osc(inner, out);
        continue;
      }
      if (kind === "[") {
        let j = i + 2;
        while (j < s.length && s.charCodeAt(j) >= 0x20 && s.charCodeAt(j) <= 0x3f) j++;
        while (j < s.length && s.charCodeAt(j) >= 0x20 && s.charCodeAt(j) <= 0x2f) j++;
        if (j >= s.length) {
          this.#rest = s.slice(i);
          break;
        }
        const params = s.slice(i + 2, j);
        const final = s[j];
        i = j + 1;
        if (final === "c" && (params === "" || params === "0")) {
          flush();
          out.push({ type: "da1" });
        } else if (final === "c" && params.startsWith(">")) {
          flush();
          out.push({ type: "da2" });
        } else if (final === "n" && params === "6") {
          flush();
          out.push({ type: "dsr" });
        } else if (final === "p" && /^\?\d+\$$/.test(params)) {
          flush();
          out.push({ type: "decrqm", mode: params.slice(1, -1) });
        } else if (final === "u" && /^[?><=]/.test(params)) {
          // kitty keyboard protocol: `?u` query, `>Nu` push, `<Nu` pop, `=N;Mu` set.
          flush();
          const [a, b] = params.slice(1).split(";").map((x) => Number(x) || 0);
          const op = params[0] === "?" ? "query" : params[0] === ">" ? "push" : params[0] === "<" ? "pop" : "set";
          out.push({ type: "kitty", op, flags: a ?? 0, mode: b || 1 });
        } else if (final === "H" || final === "J" || final === "K") {
          // Cursor homing and erases separate grid lines.
          if (text && !text.endsWith("\n")) text += "\n";
        }
        continue;
      }
      // Two-byte escapes (ESC 7, ESC =, ESC ( B …).
      i += kind === "(" || kind === ")" || kind === "#" ? 3 : 2;
    }
    flush();
    return out;
  }

  #apc(inner: string, out: OutMsg[]) {
    if (!inner.startsWith("tsp;")) return;
    const m = splitTsp(inner.slice(4));
    if (!m) return;
    const id = m.params.c;
    if (id === undefined) {
      out.push({ type: "tsp", ...m });
      return;
    }
    const acc = this.#chunks.get(id) ?? { params: m.params, body: "" };
    acc.body += m.body;
    if (m.params.m === "1") {
      this.#chunks.set(id, acc);
      return;
    }
    this.#chunks.delete(id);
    const params = { ...acc.params };
    delete params.c;
    delete params.m;
    out.push({ type: "tsp", verb: m.verb, params, body: acc.body });
  }

  #osc(inner: string, out: OutMsg[]) {
    const semi = inner.indexOf(";");
    const code = semi < 0 ? inner : inner.slice(0, semi);
    const rest = semi < 0 ? "" : inner.slice(semi + 1);
    if (code === "11" && rest === "?") out.push({ type: "osc11" });
    else if (code === "10" && rest === "?") out.push({ type: "osc10" });
    else if (code === "0" || code === "2") out.push({ type: "title", text: rest });
    else if (code === "7501") out.push({ type: "status", text: rest });
    else if (code === "52") {
      const data = rest.slice(rest.indexOf(";") + 1);
      if (data && data !== "?") {
        try {
          out.push({ type: "clipboard", text: Buffer.from(data, "base64").toString("utf8") });
        } catch {}
      }
    }
  }
}
