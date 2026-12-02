import { Buffer } from "buffer";

/** Splits a byte stream into lines (ASCII "\n" never sits inside a UTF-8 sequence). Chunks
 *  without a newline are held as they are and joined once, when one comes: a snapshot of a
 *  long session is one line of tens of MB, read 256 KB at a time. */
export class Lines {
  constructor() {
    this.held = [];
    this.size = 0;
  }

  push(chunk) {
    const last = chunk.lastIndexOf(10);
    if (last < 0) {
      this.held.push(chunk);
      this.size += chunk.length;
      return [];
    }
    let head = chunk.subarray(0, last);
    if (this.held.length) {
      const buf = new Uint8Array(this.size + last);
      let at = 0;
      for (const h of this.held) {
        buf.set(h, at);
        at += h.length;
      }
      buf.set(head, at);
      head = buf;
    }
    const rest = chunk.slice(last + 1);
    this.held = rest.length ? [rest] : [];
    this.size = rest.length;
    return Buffer.from(head.buffer, head.byteOffset, head.length).toString("utf8").split("\n").filter((l) => l.length);
  }
}
