import { Buffer } from "buffer";

/** Text of UTF-8 bytes without Buffer, whose toString() gives "" on Windows (Herdr 0.1.21). */
function utf8(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return decodeURIComponent(escape(s));
}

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
    const text = Buffer.from(head.buffer, head.byteOffset, head.length).toString("utf8") || utf8(head);
    return text.split("\n").filter((l) => l.length);
  }
}
