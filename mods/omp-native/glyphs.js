// Glyphs for omp's names (icons, spinners, effort levels, keys): characters every UI
// font has, so nothing depends on a Nerd Font being installed.

export const SPIN = {
  dots: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
  braille: ["⣾", "⣽", "⣻", "⢿", "⡿", "⣟", "⣯", "⣷"],
  starburst: ["✶", "✸", "✹", "✺", "✹", "✸"],
  orbit: ["◜", "◠", "◝", "◞", "◡", "◟"],
};

export const EFFORT = { off: "○", minimal: "◔", low: "◔", medium: "◑", high: "◕", xhigh: "●", max: "✹" };

/** Every icon name omp 19.4 sends (tools, settings pages, HUD, context marks).
 *  Emoji-capable codepoints carry U+FE0E (text variation selector) so color emoji fonts
 *  never hijack monochrome UI chrome; obscure blocks (OCR fork, squared key) are avoided. */
const ICONS = {
  copy: "❐", edit: "✎", refresh: "↻", rewind: "↺︎", branch: "⎇", chev: "⌄", "chev-down": "⌄", "chev-right": "›", "chev-up": "⌃",
  lightbulb: "✦", model: "◇", cpu: "◇", swap: "⇄", rocket: "↗", advisor: "◎", agents: "◎", users: "◎", wave: "∿", plan: "☰", history: "↺︎",
  loop: "↻", fast: "»", extension: "⬡", todo: "☑︎", cart: "⊞", sparkles: "✦", list: "☰", search: "⌕", close: "✕", x: "✕",
  check: "✓", "check-circle": "✓", warning: "⚠︎", alert: "⚠︎", error: "✕", info: "ⓘ", folder: "▸", file: "≡", gear: "⚙︎",
  settings: "⚙︎", key: "◇", lock: "◇", user: "◉", clock: "◷", time: "◷", play: "▶︎", stop: "■", pause: "❚❚", trash: "⌫",
  plus: "+", minus: "−", dot: "•", star: "★", link: "↗", external: "↗", terminal: "❯", "context.compaction": "↘",
  bash: "❯", shell: "❯", read: "≡", write: "✚", grep: "⌕", glob: "⌕", find: "⌕", web_search: "◎", fetch: "◎", browser: "◎",
  task: "◎", eval: "λ", lsp: "{}", ask: "?", ast_grep: "⌕", ast_edit: "✎", debug: "⚑", image: "▣", diff: "±", git: "⎇",
  thinking: "∴", memory: "◈", mcp: "⬡", hub: "▣", queue: "≡", attach: "↗", mic: "◖", send: "↵", enter: "↵", up: "↑", down: "↓",
  brain: "◈", broadcast: "◉", bug: "⚑", clipboard: "❐", compass: "◎", compress: "↘", computer: "▭", context: "◔",
  "context.speculation": "◔", database: "≡", doc: "≡", download: "↓", eraser: "⌫", expand: "↗", export: "↗", gauge: "◔",
  ghost: "◌", "git-branch": "⎇", globe: "◎", goal: "◎", hammer: "⚒︎", handoff: "⇥", home: "⌂", host: "▭", inbox: "▣",
  ink: "✎", job: "◷", jobs: "◷", "key-round": "◇", keyboard: "⌨︎", "log-in": "→", message: "▣", news: "≡",
  "octagon-alert": "⚠︎", open: "↗", output: "≡", package: "▣", pen: "✎", pencil: "✎", pending: "◌", pin: "◆",
  plugins: "⬡", power: "◉", prewalk: "»", question: "?", redo: "↷", repeat: "↻", restart: "↻", review: "◎", rule: "─",
  session: "▣", share: "↗", shield: "◇", "shield-alert": "⚠︎", skill: "✦", sliders: "☰", stats: "≡", stethoscope: "✚",
  success: "✓", throughput: "»", tools: "⚒︎", tree: "⎇", vibrate: "∿", voice: "◖", wand: "✦", warn: "⚠︎", wrench: "⚒︎",
  "x-circle": "✕", wait: "◷", appearance: "◐", interaction: "⌨︎", files: "≡", tasks: "☑︎", providers: "◆",
  "tab.appearance": "◐", "tab.context": "◔", "tab.files": "≡", "tab.interaction": "⌨︎", "tab.memory": "◈", "tab.model": "◇",
  "tab.providers": "◆", "tab.shell": "❯", "tab.tasks": "☑︎", "tab.tools": "⚒︎",
};

// `↵` (U+21B5) renders in every sans/mono font, unlike `⏎` (U+23CE) which draws tofu/blank in Inter/DejaVu.
const KEYCAP = { enter: "↵", return: "↵", "\n": "↵", "⏎": "↵", escape: "esc", esc: "esc", tab: "⇥", shift: "⇧", ctrl: "ctrl", alt: "alt", up: "↑", down: "↓", left: "←", right: "→", backspace: "⌫", space: "space", cmd: "⌘", meta: "⌘" };

/** An icon name's glyph; `provider:*` (model providers) share one, unknown names a dot. */
export function iconGlyph(name) {
  return ICONS[name] ?? (String(name ?? "").startsWith("provider:") ? "◆" : "•");
}

/** A tool's glyph by its name; MCP tools share one, unknown tools a diamond. */
export function toolGlyph(name) {
  return ICONS[name] ?? (String(name).startsWith("mcp__") ? "⬡" : "◇");
}

/** A key's cap: symbols for the named keys, the key itself otherwise. */
export function keycap(key) {
  const s = String(key ?? "").trim();
  if (!s) return "↵";
  return KEYCAP[s.toLowerCase()] ?? s;
}
