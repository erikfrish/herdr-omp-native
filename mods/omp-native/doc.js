// A TSP surface document: the node tree a program builds with frame ops.
// Shared by the host (host.ts, under bun) and the view (main.js, in Herdr), so
// both hold the same tree. Written from the public Surface Protocol spec
// (docs.stencil.so/tern/protocol/documents).
//
// A node is { id, k, p, c: node[], parent, rev }. `rev` bumps on every change
// to the node or below it, so the view can memoize what it draws per subtree;
// `seen` is when its props last arrived (ages count from it).

const TEXT_KINDS = new Set(["text", "md", "code", "ansi", "math", "editor", "input", "shimmer", "el"]);

let revClock = 0;

export class TspDoc {
  constructor(id) {
    this.id = id;
    this.root = { id, k: "col", p: {}, c: [], parent: null, rev: ++revClock };
    this.index = new Map([[id, this.root]]);
    this.focus = null;
    /** Latest `reveal`: { id, where, n } (n counts reveals so a repeat is seen). */
    this.reveal = null;
    /** Latest keyboard `scroll`: { id, by, n }. */
    this.scroll = null;
    this.suspended = false;
    this.n = 0;
  }

  get(id) {
    return this.index.get(id) ?? null;
  }

  region(name) {
    return this.index.get(name) ?? null;
  }

  /** Applies a frame's ops in order; returns the errors of rejected ops (the rest still apply). */
  applyOps(ops) {
    const errors = [];
    if (!Array.isArray(ops)) return [{ op: -1, msg: "ops is not an array" }];
    ops.forEach((op, i) => {
      try {
        this.applyOp(op);
      } catch (e) {
        errors.push({ op: i, msg: String(e?.message ?? e) });
      }
    });
    return errors;
  }

  applyOp(op) {
    if (!Array.isArray(op)) throw new Error("op is not an array");
    switch (op[0]) {
      case "add": {
        const [, id, parentId, before, wire] = op;
        if (!wire || wire.id !== id) throw new Error(`add: id ${id} differs from its node`);
        const parent = this.need(parentId);
        const node = this.build(wire, parent);
        this.insert(parent, node, before);
        return;
      }
      case "set": {
        const node = this.need(op[1]);
        mergeProps(node, op[2] ?? {});
        node.seen = Date.now(); // ages (`age`, `stats.age`) count from the frame that carried them
        this.touch(node);
        return;
      }
      case "text": {
        const [, id, mode, text] = op;
        const node = this.need(id);
        if (!TEXT_KINDS.has(node.k)) throw new Error(`text: ${id} is a ${node.k}`);
        const s = String(text ?? "");
        node.p = { ...node.p, text: mode === "append" ? (node.p.text ?? "") + s : s };
        this.touch(node);
        return;
      }
      case "splice": {
        const [, id, at, del, text] = op;
        const node = this.need(id);
        const cur = node.p.text ?? "";
        if (!Number.isInteger(at) || !Number.isInteger(del) || at < 0 || del < 0 || at + del > cur.length) {
          throw new Error(`splice: ${at}+${del} outside ${cur.length}`);
        }
        node.p = { ...node.p, text: cur.slice(0, at) + String(text ?? "") + cur.slice(at + del) };
        this.touch(node);
        return;
      }
      case "move": {
        const [, id, parentId, before] = op;
        const node = this.need(id);
        const parent = this.need(parentId);
        if (node === this.root) throw new Error("move: the root stays");
        for (let p = parent; p; p = p.parent) if (p === node) throw new Error("move: into its own subtree");
        if (before === id) throw new Error("move: before itself");
        this.detach(node);
        this.insert(parent, node, before);
        return;
      }
      case "del": {
        const node = this.need(op[1]);
        if (node === this.root) throw new Error("del: the root stays");
        this.detach(node);
        this.unindex(node);
        return;
      }
      case "focus":
        this.focus = op[1] ?? null;
        this.n++;
        return;
      case "reveal":
        this.need(op[1]);
        this.reveal = { id: op[1], where: op[2] ?? "nearest", n: ++this.n };
        return;
      case "scroll":
        this.need(op[1]);
        this.scroll = { id: op[1], by: op[2], n: ++this.n };
        return;
      case "settle":
        return;
      case "suspend":
        this.suspended = true;
        this.n++;
        return;
      case "resume":
        this.suspended = false;
        this.n++;
        return;
      default:
        throw new Error(`unknown op ${op[0]}`);
    }
  }

  need(id) {
    const node = this.index.get(id);
    if (!node) throw new Error(`unknown id ${id}`);
    return node;
  }

  /** Indexes a wire subtree; nothing is indexed when any node of it is bad. */
  build(wire, parent) {
    const fresh = [];
    const seen = new Set();
    const make = (w, up) => {
      if (!w || typeof w.id !== "string" || !w.id) throw new Error("node without id");
      if (typeof w.k !== "string") throw new Error(`node ${w.id} without kind`);
      if (this.index.has(w.id) || seen.has(w.id)) throw new Error(`duplicate id ${w.id}`);
      seen.add(w.id);
      const node = { id: w.id, k: w.k, p: {}, c: [], parent: up, rev: ++revClock, seen: Date.now() };
      mergeProps(node, w.p ?? {});
      fresh.push(node);
      if (Array.isArray(w.c)) for (const cw of w.c) node.c.push(make(cw, node));
      return node;
    };
    const node = make(wire, parent);
    for (const n of fresh) this.index.set(n.id, n);
    return node;
  }

  insert(parent, node, before) {
    node.parent = parent;
    let at = parent.c.length;
    if (before != null) {
      at = parent.c.findIndex((c) => c.id === before);
      if (at < 0) {
        // Keep the subtree reachable: an unknown `before` appends.
        at = parent.c.length;
      }
    }
    parent.c.splice(at, 0, node);
    this.touch(parent);
  }

  detach(node) {
    const parent = node.parent;
    if (!parent) return;
    const at = parent.c.indexOf(node);
    if (at >= 0) parent.c.splice(at, 1);
    node.parent = null;
    this.touch(parent);
  }

  unindex(node) {
    this.index.delete(node.id);
    if (this.focus === node.id) this.focus = null;
    for (const c of node.c) this.unindex(c);
  }

  touch(node) {
    const rev = ++revClock;
    for (let n = node; n; n = n.parent) n.rev = rev;
  }

  /** The tree as wire nodes (for a client that connects late). */
  snapshot() {
    // Ages count from the frame that carried them; a snapshot rebuilds nodes as new, so it
    // carries the age as of now (TSP's Persistence), or running clocks would jump back.
    const now = Date.now();
    const aged = (n) => {
      const p = n.p;
      const since = now - (n.seen ?? now);
      const age = typeof p.age === "number" ? { age: p.age + since } : null;
      const stats = typeof p.stats?.age === "number" ? { stats: { ...p.stats, age: p.stats.age + since } } : null;
      return age || stats ? { ...p, ...age, ...stats } : p;
    };
    const wire = (n) => {
      const w = { id: n.id, k: n.k };
      if (Object.keys(n.p).length) w.p = aged(n);
      if (n.c.length) w.c = n.c.map(wire);
      return w;
    };
    return { root: wire(this.root), focus: this.focus, suspended: this.suspended };
  }

  /** Rebuilds from a snapshot. */
  static fromSnapshot(id, snap) {
    const doc = new TspDoc(id);
    for (const w of snap?.root?.c ?? []) doc.insert(doc.root, doc.build(w, doc.root), null);
    doc.focus = snap?.focus ?? null;
    doc.suspended = !!snap?.suspended;
    return doc;
  }
}

/**
 * Shallow prop merge: each key replaces the prop whole, `null` deletes it.
 * A picker's `itemsAdd` / `itemsDel` patch its `items` by id instead of
 * staying as props.
 */
export function mergeProps(node, patch) {
  const p = { ...node.p };
  for (const key of Object.keys(patch)) {
    const v = patch[key];
    if (key === "itemsAdd" || key === "itemsDel") continue;
    if (v === null || v === undefined) delete p[key];
    else p[key] = v;
  }
  if (Array.isArray(patch.itemsAdd) || Array.isArray(patch.itemsDel)) {
    const items = Array.isArray(p.items) ? p.items.slice() : [];
    const at = new Map(items.map((it, i) => [it.id, i]));
    for (const it of patch.itemsAdd ?? []) {
      const i = at.get(it.id);
      if (i === undefined) {
        at.set(it.id, items.length);
        items.push(it);
      } else items[i] = it;
    }
    const gone = new Set(patch.itemsDel ?? []);
    p.items = gone.size ? items.filter((it) => !gone.has(it.id)) : items;
  }
  node.p = p;
}

/** The text of a TspText (string or spans). */
export function plain(t) {
  if (t == null) return "";
  if (typeof t === "string") return t;
  if (Array.isArray(t)) return t.map((s) => (typeof s === "string" ? s : s?.t ?? "")).join("");
  return String(t);
}

/** The rows a picker shows, in order: item ids and group headers. */
export function pickerRows(p) {
  const items = new Map((p.items ?? []).map((it) => [it.id, it]));
  const order = Array.isArray(p.order) ? p.order : (p.items ?? []).map((it) => it.id);
  const rows = [];
  for (const o of order) {
    if (typeof o === "string") {
      const it = items.get(o);
      if (it) rows.push({ item: it });
    } else if (o && typeof o === "object" && o.group != null) rows.push({ group: o });
  }
  return rows;
}
