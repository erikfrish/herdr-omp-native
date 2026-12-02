// Which pane shows which omp-native session, and which hosts nothing shows any more.
// Mod panes carry no id Herdr hands back, so copies keep a map session id -> pane id
// (pane ids survive restarts) and learn new entries from the host's tab or by
// elimination. Pure: callers pass panes(), terminals() and the stored map.

export const MOD = "omp-native";

const local = (id) => String(id ?? "").split("/").pop();
const hostName = (id) => `omp-native-${id}`.slice(0, 32);

/** Map entries whose pane is still an omp-native pane. */
export function liveMap(map, panes) {
  const mine = new Set(panes.filter((p) => p.mod === MOD).map((p) => p.pane));
  return Object.fromEntries(Object.entries(map ?? {}).filter(([, pane]) => mine.has(pane)));
}

/**
 * The pane of session `id`, or null while it can't be told: the stored entry; else the
 * one free omp-native pane of the tab its host terminal joined; else of `shownTab`, the
 * tab on screen while this copy draws (a copy draws only when shown); else the one
 * omp-native pane no other session holds.
 */
export function resolvePane(id, panes, terminals, map, shownTab = null) {
  const live = liveMap(map, panes);
  if (live[id]) return live[id];
  const taken = new Set(Object.values(live));
  const free = panes.filter((p) => p.mod === MOD && !taken.has(p.pane));
  const one = (tab) => {
    const inTab = tab ? free.filter((p) => local(p.tab) === local(tab)) : [];
    return inTab.length === 1 ? inTab[0].pane : null;
  };
  return one(terminals.find((t) => t.name === hostName(id))?.labels?.["herdr.tab"]) ?? one(shownTab) ?? (free.length === 1 ? free[0].pane : null);
}

/**
 * Host terminals to end: one in a tab with no omp-native pane left (its pane was closed
 * and it shows raw output), and one in no tab whose session no pane holds once it has
 * been so for `graceMs` (`seen` keeps when each was first found so; pass the same object
 * on every call).
 */
export function strayHosts(panes, terminals, map, seen, now, graceMs = 120000) {
  const live = liveMap(map, panes);
  const held = new Set(Object.keys(live));
  const viewTabs = new Set(panes.filter((p) => p.mod === MOD).map((p) => local(p.tab)));
  const paneOf = new Map(panes.filter((p) => p.terminal).map((p) => [p.terminal, p]));
  const out = [];
  const still = new Set();
  for (const t of terminals) {
    const id = t.labels?.[MOD];
    if (!id || t.name !== hostName(id)) continue;
    const pane = paneOf.get(t.address);
    if (pane) {
      if (!viewTabs.has(local(pane.tab))) out.push(t.address);
      continue;
    }
    if (held.has(id)) continue;
    still.add(t.address);
    seen[t.address] ??= now;
    if (now - seen[t.address] >= graceMs) out.push(t.address);
  }
  for (const a of Object.keys(seen)) if (!still.has(a)) delete seen[a];
  return out;
}
