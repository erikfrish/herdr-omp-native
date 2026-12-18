import { beforeEach, expect, mock, test } from "bun:test";

let model: any[], hosts: any[], local: boolean, status: string;
let fail: string | null;
let actions: any[], executions: any[];
const saved = { session: "/tmp/session with spaces.jsonl", cwd: "/tmp/work folder", omp: "/tmp/bin/omp",
  args: ["--profile", "work profile"], env: ["HOME=/tmp/home folder"], pid: "456", started: "123456789" };
mock.module("herdr", () => ({
  appHome: () => "/tmp/herdr home",
  spaces: () => [{ id: "space", machine: local ? null : "remote", tabs: [{ id: "tab" }] }],
  panes: () => model,
  terminals: () => hosts,
  exec: async (_bin: string, argv: string[]) => {
    executions.push(argv);
    return argv[1] === fail ? { code: 1, stderr: "handoff refused" }
      : { code: 0, stdout: JSON.stringify(saved) };
  },
  hc: async (argv: string[]) => {
    if (argv[0] === "get") return { code: 0, stdout: JSON.stringify({ pid: 123, foreground: { pid: 456 }, status: { state: status } }) };
    actions.push(argv);
    model.push({ tab: "tab", pane: "new-terminal", terminal: "new-host", status: "idle" });
    return { code: 0, stdout: JSON.stringify({ address: "new-host" }) };
  },
  run: (command: string, args: any) => {
    actions.push([command, args]);
    if (command === "pane.split") {
      model.push({ tab: "tab", pane: "new-native", mod: "omp-native" });
      hosts.push({ address: "native-host", labels: { "omp-native": args.props.id }, status: "idle" });
    }
  },
}));
const { switchCandidate, switchView } = await import("../mods/omp-native/switch-view.js");
beforeEach(() => {
  local = true; status = "idle"; fail = null; actions = []; executions = [];
  model = [{ tab: "tab", pane: "old", mod: "omp-native", focused: true }];
  hosts = [{ address: "host", labels: { "omp-native": "session", "herdr.tab": "tab" } }];
});
const invoke = () => switchView("tab", "old", "/bin/bun", { session: "old" }, { sleep: async () => {} });
test("native to TUI preserves exact argv, environment and session before closing old pane", async () => {
  await invoke();
  const spawn = actions.find(a => a[0] === "run");
  expect(spawn).toContain(saved.cwd);
  expect(spawn.slice(spawn.indexOf("env"))).toEqual(["env", ...saved.env, saved.omp, ...saved.args, "--resume", saved.session]);
  expect(executions[1].slice(-3)).toEqual([saved.pid, saved.started, saved.session]);
  expect(actions.at(-1)).toEqual(["pane.close", { pane: "old" }]);
});
test("TUI to native carries identity gate and exact launch context", async () => {
  model = [{ tab: "tab", pane: "old", terminal: "tui", program: { key: "omp" }, focused: true }];
  hosts = [];
  await invoke();
  const split = actions.find(a => a[0] === "pane.split")[1];
  expect(split.props).toMatchObject({ cwd: saved.cwd, resume: saved.session, args: saved.args,
    launch: { omp: saved.omp, env: saved.env, owner: saved.pid, started: saved.started } });
  expect(executions.map(a => a[1])).toEqual(["inspect", "stop"]);
  expect(actions.at(-1)).toEqual(["pane.close", { pane: "old" }]);
});
test("working session is never inspected or stopped", async () => {
  status = "working";
  await expect(invoke()).rejects.toThrow("finish the current turn");
  expect(executions).toEqual([]);
  expect(actions).toEqual([]);
});
test("remote target cannot switch", async () => {
  local = false;
  expect(switchCandidate("tab", "old")).toBeNull();
  await expect(invoke()).rejects.toThrow("local OMP tab");
  expect(executions).toEqual([]);
});
for (const operation of ["inspect", "stop"]) test(`${operation} refusal never replaces or closes original native pane`, async () => {
  fail = operation;
  await expect(invoke()).rejects.toThrow("handoff refused");
  expect(actions.some(a => ["run", "pane.close", "pane.split"].includes(a[0]))).toBe(false);
});
test("candidate excludes host terminals, other tabs and ambiguous unfocused TUI panes", () => {
  model = [{ tab: "tab", pane: "a", terminal: "a", program: { key: "omp" } },
    { tab: "tab", pane: "b", terminal: "b", program: { key: "omp" } },
    { tab: "elsewhere", pane: "foreign", mod: "omp-native" }];
  expect(switchCandidate("tab")).toBeNull();
  expect(switchCandidate("tab", "a")?.pane).toBe("a");
  hosts = [{ address: "a", labels: { "omp-native": "session" } }];
  expect(switchCandidate("tab", "a")).toBeNull();
  expect(switchCandidate("tab")?.pane).toBe("b");
});
