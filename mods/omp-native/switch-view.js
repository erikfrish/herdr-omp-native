import { randomUUID } from "crypto";
import { appHome, exec, hc, panes, run, spaces, terminals } from "herdr";
import { MOD } from "./panes.js";

const activeSwitches = new Map();

async function terminal(address) {
  const r = await hc(["get", address, "--json"]);
  return r.code === 0 ? JSON.parse(r.stdout) : null;
}

async function handoff(bun, operation, pid, state, expected = []) {
  const r = await exec(bun, [`${appHome()}/mods/${MOD}/handoff.ts`, operation, String(pid), state ?? "", ...expected], { timeout: 10000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not hand off the OMP session.");
  return JSON.parse(r.stdout);
}

export function switchCandidate(tab, pane, list = panes(), hosts = terminals()) {
  if (!spaces().some(s => !s.machine && s.tabs.some(t => t.id === tab))) return null;
  const matching = list.filter(p => p.tab === tab && (p.mod === MOD
    || (p.terminal && p.program?.key === "omp" && !hosts.some(t => t.address === p.terminal && t.labels?.[MOD]))));
  return pane ? matching.find(p => p.pane === pane) ?? null
    : matching.find(p => p.focused) ?? matching.find(p => p.mod === MOD) ?? (matching.length === 1 ? matching[0] : null);
}

export async function switchView(tab, pane, bun, paneMap, cx) {
  // A reload can cancel the task before its finally block runs.
  if ((activeSwitches.get(tab) ?? 0) > Date.now()) throw new Error("An OMP view switch is already running.");
  activeSwitches.set(tab, Date.now() + 25000);
  try {
    const space = spaces().find(s => s.tabs.some(t => t.id === tab));
    if (!space || space.machine) throw new Error("Select a local OMP tab.");
    const list = panes().filter(p => p.tab === tab);
    const hosts = terminals().filter(t => t.labels?.[MOD]);
    const previous = switchCandidate(tab, pane, list, hosts);
    if (!previous) throw new Error("Select the OMP pane you want to switch.");
    const native = previous.mod === MOD;

    const hostId = native && Object.keys(paneMap).find(id => paneMap[id] === previous.pane);
    const tabHosts = native ? hosts.filter(t => list.some(p => p.terminal === t.address) || t.labels["herdr.tab"] === tab) : [];
    const host = hosts.find(t => t.labels[MOD] === hostId) ?? (tabHosts.length === 1 ? tabHosts[0] : null);
    const id = host?.labels[MOD] ?? hostId;
    if (native && !id) throw new Error("Cannot identify the native OMP host for this pane.");
    const current = await terminal(native ? host?.address ?? `omp-native-${id}`.slice(0, 32) : previous.terminal);
    const pid = native ? current?.pid : current?.foreground?.pid;
    if (!pid || !["idle", "done"].includes(current.status?.state)) throw new Error("Wait for OMP to finish the current turn before switching.");
    const state = native ? `${appHome()}/data/${MOD}/${id}.json` : null;
    const { session, cwd, omp, args, env, pid: owner, started } = await handoff(bun, "inspect", pid, state);
    const stop = () => handoff(bun, "stop", pid, state, [owner, started, session]);
    run("tab.select", { id: tab });

    if (native) {
      await stop();
      const r = await hc(["run", "--bg", "--json", "--no-parent", "--cwd", cwd,
        "--label", `herdr.space=${space.id}`, "--label", `herdr.tab=${tab}`,
        "--", "sh", "-c", '"$@"; exec "${SHELL:-sh}" -i', "sh", "env", ...env, omp, ...args, "--resume", session]);
      if (r.code !== 0) throw new Error(`OMP stopped safely, but the terminal could not start: ${r.stderr.trim()}`);
      const address = JSON.parse(r.stdout).address;
      await waitForPane(cx, tab, p => p.terminal === address && p.status != null);
    } else {
      const id = randomUUID().slice(0, 16);
      run("pane.split", { pane: previous.pane, direction: "right", mod: MOD,
        props: { id, cwd, resume: session, args, launch: { omp, env, owner, started } } });
      await waitForPane(cx, tab, p => p.mod === MOD && !list.some(old => old.pane === p.pane));
      await stop();
      await waitForPane(cx, tab, p => p.mod === MOD && !list.some(old => old.pane === p.pane)
        && terminals().some(t => t.labels?.[MOD] === id && ["idle", "done", "working", "blocked"].includes(t.status)));
    }
    if (panes().some(p => p.pane === previous.pane)) run("pane.close", { pane: previous.pane });
  } finally {
    activeSwitches.delete(tab);
  }
}

async function waitForPane(cx, tab, predicate) {
  for (let i = 0; i < 100; i++) {
    if (panes().some(p => p.tab === tab && predicate(p))) return;
    await cx.sleep(100);
  }
  throw new Error("The new OMP view did not come up. The old pane was left in place.");
}
