// Work fold, thought chaining and turn diff collection for the transcript.
// Pure functions over TspDoc nodes so bun tests cover every grouping rule.

import { plain } from "./doc.js";

/** The text a node and its visible children show, for Copy. */
export function nodeText(n) {
  if (isHidden(n)) return "";
  const own = n.p?.text != null ? String(n.p.text) : plain(n.p?.spans ?? "");
  return [own, ...(n.c ?? []).map(nodeText)].filter(Boolean).join("\n");
}

/** Steps kept visible above the live/last step before earlier ones collapse into "+N". */
export const RECENT_STEPS = 4;

const isHidden = (n) => !n || !!n.p?.hidden;
const roleOf = (n) => String(n?.p?.role ?? "");

export function isThinkingSection(n) {
  return !!n && n.k === "section" && roleOf(n).includes("thinking");
}

export function isThinkingLive(n) {
  if (!isThinkingSection(n)) return false;
  const r = roleOf(n);
  if (r.includes("live")) return true;
  if (n.p.took != null) return false;
  return n.c.some((c) => !isHidden(c) && (c.k === "spinner" || c.k === "shimmer" || roleOf(c).includes("live")));
}

export function isQuietNote(n) {
  if (!n) return false;
  const r = roleOf(n);
  return r === "omp.usage.turn" || r === "omp.turn.usage" || r === "omp.tool.spotlight" || r.startsWith("omp.notice.");
}

/** Visible thinking sections inside a thought-only block, or null if the block carries prose/other UI. */
export function thoughtSectionsOf(n) {
  if (!n || isHidden(n)) return null;
  if (isThinkingSection(n)) return [n];
  if (n.k !== "col") return null;
  const r = roleOf(n);
  if (r && r !== "omp.assistant" && r !== "omp.think" && r !== "omp.thinking") return null;
  const kids = n.c.filter((c) => !isHidden(c));
  if (!kids.length) return null;
  const out = [];
  for (const k of kids) {
    if (isThinkingSection(k)) out.push(k);
    else if (isQuietNote(k)) continue;
    else return null;
  }
  return out.length ? out : null;
}

export function isToolRunning(n) {
  const s = n?.p?.status;
  return s === "running" || s === "pending";
}

/** Parses `+N` / `−M` diff counts from a node's meta spans (and nested tools). */
export function diffStatOf(n) {
  let added = 0;
  let removed = 0;
  const walk = (x) => {
    if (!x || isHidden(x)) return;
    if (x.k === "tool") {
      for (const m of x.p?.meta ?? []) {
        const s = plain(m).trim();
        const a = /^\+(\d+)$/.exec(s);
        const d = /^[−-](\d+)$/.exec(s);
        if (a) added += Number(a[1]);
        if (d) removed += Number(d[1]);
      }
    }
    for (const c of x.c ?? []) walk(c);
  };
  walk(n);
  return { added, removed };
}

/** Sums `took` ms across thinking sections or a tool node. */
function tookOf(nodes) {
  let total = 0;
  let any = false;
  for (const n of nodes) {
    const t = Number(n?.p?.took);
    if (Number.isFinite(t) && t >= 0) { total += t; any = true; }
  }
  return any ? total : null;
}

/**
 * Groups top-level transcript blocks (`main.c` filtered) into plain entries and work runs.
 * A run folds consecutive tool calls and thought-only replies (plus quiet notes between them),
 * merging back-to-back finished thoughts into a single thought chain step.
 * Runs with only a single lone thought or single tool still stay concise; we fold runs with
 * at least 2 steps (or any run with ≥ 1 tool call) so single standalone thoughts inside an
 * answer stay lightweight while tool sequences always get a "Worked for …" header.
 */
export function groupTranscript(items) {
  const out = [];
  let cur = null;

  const flush = () => {
    if (!cur) return;
    const toolCount = cur.steps.filter((s) => s.kind === "tool").length;
    const thoughtChains = cur.steps.filter((s) => s.kind === "thought" && s.sections.length > 1).length;
    if (cur.steps.length >= 2 || toolCount >= 1 || thoughtChains >= 1) {
      let added = 0; let removed = 0; let tookSum = 0; let hasTook = false;
      let minAt = Infinity; let maxEnd = -Infinity;
      let running = false;
      for (const st of cur.steps) {
        added += st.stat.added;
        removed += st.stat.removed;
        if (st.running) running = true;
        if (st.took != null) { tookSum += st.took; hasTook = true; }
        for (const n of st.nodes) {
          const at = Number(n.p?.at);
          if (Number.isFinite(at)) {
            if (at < minAt) minAt = at;
            const end = at + (Number.isFinite(Number(n.p?.took)) ? Number(n.p.took) : 0);
            if (end > maxEnd) maxEnd = end;
          }
        }
      }
      const durationMs = maxEnd > minAt ? maxEnd - minAt : (hasTook ? tookSum : null);
      const rev = cur.raw.reduce((a, n) => a + (n.rev ?? 0), 0) + cur.raw.length;
      out.push({
        kind: "run",
        id: `run:${cur.raw[0].id}`,
        rev,
        steps: cur.steps,
        notes: cur.notes,
        stat: { added, removed },
        durationMs,
        running,
        raw: cur.raw,
      });
    } else {
      for (const n of cur.raw) out.push({ kind: "node", id: n.id, rev: n.rev ?? 0, node: n });
    }
    cur = null;
  };

  const ensureRun = () => (cur ??= { steps: [], notes: [], raw: [] });

  for (const n of items) {
    if (n.k === "tool") {
      const r = ensureRun();
      const stat = diffStatOf(n);
      r.steps.push({
        kind: "tool",
        id: n.id,
        node: n,
        nodes: [n],
        stat,
        took: Number.isFinite(Number(n.p?.took)) ? Number(n.p.took) : null,
        running: isToolRunning(n),
      });
      r.raw.push(n);
      continue;
    }
    const thoughts = thoughtSectionsOf(n);
    if (thoughts) {
      const r = ensureRun();
      const live = thoughts.some(isThinkingLive);
      const prev = r.steps[r.steps.length - 1];
      if (prev && prev.kind === "thought" && !prev.running && !live) {
        prev.sections.push(...thoughts);
        prev.nodes.push(n);
        prev.took = tookOf(prev.sections);
      } else {
        r.steps.push({
          kind: "thought",
          id: thoughts[0].id,
          sections: [...thoughts],
          nodes: [n],
          stat: { added: 0, removed: 0 },
          took: tookOf(thoughts),
          running: live,
        });
      }
      r.raw.push(n);
      continue;
    }
    if (cur && isQuietNote(n)) {
      cur.notes.push(n);
      cur.raw.push(n);
      continue;
    }
    flush();
    out.push({ kind: "node", id: n.id, rev: n.rev ?? 0, node: n });
  }
  flush();
  return out;
}

/**
 * Merges consecutive finished thinking sections inside a single assistant reply
 * into `{ kind: "thoughts", sections, took }` entries while keeping all other children intact.
 */
export function mergeReplyThoughts(children) {
  const out = [];
  for (const c of children) {
    if (isHidden(c)) continue;
    if (isThinkingSection(c) && !isThinkingLive(c)) {
      const prev = out[out.length - 1];
      if (prev && prev.kind === "thoughts") {
        prev.sections.push(c);
        prev.took = tookOf(prev.sections);
      } else {
        out.push({ kind: "thoughts", id: c.id, sections: [c], took: tookOf([c]) });
      }
    } else {
      out.push({ kind: "node", id: c.id, node: c });
    }
  }
  return out;
}

/** Extracts diff lines from a `diff` node (either structured hunks or unified text). */
function diffNodeLines(n) {
  if (Array.isArray(n.p?.hunks)) {
    const lines = [];
    for (const h of n.p.hunks) {
      lines.push(`@@ -${h.oldStart} +${h.newStart} @@`);
      lines.push(...(h.lines ?? []));
    }
    return lines;
  }
  return String(n.p?.text ?? "").replace(/\n$/, "").split("\n");
}

/**
 * Collects all recorded file diffs across a work run's tool calls (read-only snapshot from
 * the transcript's `diff` nodes and edit/write tool metadata) for the turn diff review modal.
 */
export function collectWorkChanges(run) {
  const byPath = new Map();
  const addFile = (filePath, lines, lang, addedHint, removedHint, change) => {
    const key = filePath || "(patch)";
    let f = byPath.get(key);
    if (!f) {
      f = { path: key, lang: lang || null, added: 0, removed: 0, lines: [], change: change || "M" };
      byPath.set(key, f);
    }
    if (lines.length) {
      if (f.lines.length) f.lines.push("");
      f.lines.push(...lines);
      for (const l of lines) {
        if (l.startsWith("+") && !l.startsWith("+++ ")) f.added++;
        else if (l.startsWith("-") && !l.startsWith("--- ")) f.removed++;
      }
    } else {
      f.added += addedHint;
      f.removed += removedHint;
    }
    if (change === "A" && f.change === "M") f.change = "A";
    if (change === "D") f.change = "D";
  };

  const walk = (n, tool) => {
    if (!n || isHidden(n)) return false;
    const curTool = n.k === "tool" ? n : tool;
    if (n.k === "diff") {
      const lines = diffNodeLines(n);
      const p = n.p?.path || (curTool?.p?.targetKind === "path" ? plain(curTool.p.target).replace(/:\d+(?:-\d+)?$/, "") : "");
      const name = String(curTool?.p?.name ?? "").toLowerCase();
      const change = name === "write" ? "A" : "M";
      addFile(p, lines, n.p?.lang, 0, 0, change);
      return true;
    }
    let found = false;
    for (const c of n.c ?? []) if (walk(c, curTool)) found = true;
    return found;
  };

  for (const st of run.steps) {
    if (st.kind !== "tool") continue;
    const sawDiff = walk(st.node, st.node);
    // Tool reported +N/-M without an embedded diff node (e.g. collapsed write/edit).
    if (!sawDiff && (st.stat.added > 0 || st.stat.removed > 0)) {
      const p = st.node.p?.targetKind === "path" ? plain(st.node.p.target).replace(/:\d+(?:-\d+)?$/, "") : plain(st.node.p?.target) || st.node.p?.name;
      addFile(p, [], st.node.p?.lang, st.stat.added, st.stat.removed, st.node.p?.name === "write" ? "A" : "M");
    }
  }
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}
