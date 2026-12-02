# omp (native)

omp's own interface in a Herdr tab instead of its terminal UI. Each session is a tab:
a centered transcript of your turns, the model's answers, tool cards and sub-agent cards,
with omp's composer docked at the bottom and its pickers, forms and settings floating over
it, all drawn as native Herdr elements in your theme. The session appears in Herdr's Agents
list with its status, and keeps running when Herdr quits.

![omp (native)](preview.png)

## What you see

One pane, the session view, on the theme's `background`, UI text 13 px, prose 14 px:

- **Transcript** (scrolls; the newest 160 top-level entries, older ones behind a
  "Show N earlier" pill): a centered column 880 px wide at most, 16 px side padding.
  - Your turns: right-aligned bubbles, max 540 px, radius 18 with a 6 px bottom-right
    corner, a neutral fill (`line2`: the foreground mixed into the background), padding 16×10.
  - Answers: markdown, selectable, links underlined in `accent`.
  - Tool cards: a head row (tool glyph, name, intent, duration) and a framed body:
    ANSI output in the mono face 12.5 px, code with line numbers and light highlighting,
    diffs. Running tools show a spinner and a ticking clock.
  - Sub-agent cards: status mark (✓ `success`, ✕ `error`, spinner while running), name
    13.5 px semibold, role badge, task in `muted`, facts in mono 11.5 px
    (`43 tools · 149K tok · $1.62 · 7m 43s`); click folds and unfolds the body; while
    folded, resting on the head shows the task in a hovercard.
  - Ask forms: a card with options as rows; a yes/no deck shows one card at a time.
- **Dock** (bottom, 736 px wide at most, padding 16/8/10): omp's composer with a context
  meter, the model chip (`Alt+P`), thinking effort, and send/stop.
- **Sheets** over the transcript, on a dim backdrop: pickers (agents hub, models,
  sessions: rows 32 px, cards 48 px, fact columns with heads, tree guides, a side preview)
  and settings (`prefs`); in a pane 1000 px or wider, settings dock beside the transcript.
- **Toasts** at the bottom of the transcript, centered.
- **Launcher**: opening a new session in a folder that has omp sessions shows a 520 px
  dialog: "New session" (highlighted) and the five newest sessions of that folder.

## How it behaves

- **Status:** omp's own report (working, blocked, done, idle) reaches Herdr through the
  host's terminal, so the Agents list and the tab show it like any agent. A finished turn
  turns idle once you look at the tab. The terminal also carries `omp.ctx`
  (`tokens/window/percent`) and `omp.model` labels.
- **Keys:** go to omp as a terminal would send them (xterm or kitty encoding, as omp asks).
  Enter sends, Shift+Enter is a new line, Esc stops, Tab completes, Shift+Tab cycles
  thinking, `/` opens commands, PgUp/PgDn page the transcript. Ctrl+V is omp's own paste
  (images too), Ctrl+Shift+V pastes text, Ctrl+C copies a transcript selection (else goes
  to omp), Ctrl+Z is an undo step in the composer, Ctrl+G opens `$EDITOR` in a window.
  Ctrl and Alt chords on a Cyrillic layout are sent as the QWERTY key.
- **Mouse:** click places omp's caret in the composer; drag selects (past a line's end and
  across lines), double-click selects a word; typing, Backspace, cut and paste replace the
  selection. Right-click a turn for omp's menu (plus Copy). Drag a deck card right (yes),
  left (no) or up (skip). Links open http(s) only. Files dropped on the view are pasted as
  their paths.
- **`!` commands and `$EDITOR`:** while omp hands its pane to a terminal program, that
  program runs in a separate Herdr window showing the host's terminal; it closes when the
  program ends.
- **Lifetime:** closing the tab ends omp (the session is on disk and offered again by the
  launcher); quitting Herdr does not, and the view reconnects at the next start. A host
  left without its view is ended by any other session view within seconds.
- **Theme:** colours come from omp's own theme files (read by the host), neutral scales
  from Herdr's foreground and background; a light Herdr theme tells omp to pick light colours.

## Built from

- `mods/omp-native/`, `place: none`, opened as a tab (`tab.new {mod: "omp-native", props:
  {id, cwd, resume?, args?}}`) or from the palette entry "omp (native): new session"
  (`mod.open`, which shows the launcher).
- `host.ts` (bun) runs `omp` on a pty, answers its terminal probes (DA1/DA2, OSC 10/11,
  DSR, DECRQM, kitty keyboard), speaks TSP with it (hello `v: 1`, kinds `col row card
  section rule spacer text md code diff ansi math image kv table tree json badge kbd icon
  spinner shimmer elapsed progress rate list item tabs editor input button status seg
  overlay toast rows picker prefs tool checklist agent meter effort`, features `blobs
  dock adopt scroll`), mirrors each surface's document (`doc.js`), stores blobs, and serves
  views on a 127.0.0.1 socket with a token from a 0600 state file in
  `data/omp-native/<id>.json`. It tracks omp's session file to resume it.
- The view (`main.js`, `render.js`, `sheets.js`) connects, applies snapshots and frames,
  and draws each node; input goes back as bytes and TSP events.
- Herdr: `panes`, `terminals`, `focused`, `spaces`, `theme`, `settings`, `openOverlay`,
  `closeOverlay`, `localStorage`, `nextCommand`; commands `tab.new`, `tab.rename`,
  `pane.focus`, `pane.zoom`; `hc run/get/label/kill/ls`.
- Programs: `bun`, `omp`, `hc`, `ps`, `sh`.

## Watch out

- Mod panes have no id in their props: a copy learns its pane from a stored map, its
  host's tab, or the tab on screen while it draws, never from whichever tab has focus at
  start (copies start in background tabs).
- `pane.zoom` toggles; ask at most once per few seconds and check `zoomed`.
- `close()` also runs when Herdr quits: killing omp there would end every session at quit.
- Herdr focuses the host's terminal for `agent.next` and notifications; the view (and the
  Agents list) must hand the focus back to the view's pane.
- `image()` paths resolve against the app home: blobs are passed as paths relative to it.
- No IME composition: Herdr gives mods no input-method handler. Tern-only parts of omp
  (the browser's picture-in-picture, plugin blocks, program stylesheets) are not drawn.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/omp-native` passes and `bun test tests` passes.
- A new session in a folder starts omp, the tab is renamed after omp's session title, and
  the Agents list shows it working, then done, then idle once looked at.
- Typing a prompt and Enter gets an answer; a `!echo hi` command shows its output and the
  composer comes back; an ask deck answered by dragging reaches the model.
- Closing the tab ends the host (`hc ls` no longer lists `omp-native-<id>`); quitting and
  reopening Herdr shows the same session, still running.
