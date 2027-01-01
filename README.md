# omp (native) — a Herdr mod

[omp](https://github.com/can1357/oh-my-pi)'s own interface in a Herdr tab instead of its
terminal UI. omp speaks TSP (the protocol Stencil's Tern draws it with); this mod is a
TSP terminal for Herdr: the transcript, tool cards, sub-agents, ask forms, pickers,
settings sheets and the composer are drawn as native Herdr elements in your theme.

![omp (native)](preview.png)

## Install

Ask the agent in your Herdr window:

> Add the mod github.com/erikfrish/herdr-omp-native

Or copy it yourself:

```sh
git clone https://github.com/erikfrish/herdr-omp-native
cp -R herdr-omp-native/mods/omp-native ~/.config/herdr-app/mods/
herdr-app check ~/.config/herdr-app/mods/omp-native
```

Needs `bun` and `omp` (19.4 or later) on your PATH, in `~/.bun/bin`, or on your
interactive shell's PATH. [RECIPE.md](RECIPE.md) describes it for an agent to rebuild.

## Screenshots

| | |
|---|---|
| ![A turn: thinking, read, edit with its diff, a check](screenshots/session.png) | ![An ask deck answered by dragging the cards](screenshots/ask-deck.png) |
| ![The agents hub over the transcript](screenshots/agents-hub.png) | ![Sub-agent cards, unfolded and folded](screenshots/subagents.png) |

## Use

- **Open a session:** the command palette's **omp (native): new session**, or
  `herdr-app do mod.open '{"name":"omp-native"}'`. It opens in the focused terminal's
  folder; if that folder has omp sessions, you choose a new one or one of the five most
  recent (↑↓, Enter).
- **A session for a given folder:**
  `herdr-app do tab.new --name omp --mod omp-native --props '{"id":"work1","cwd":"/path"}'`
  (`"args": [...]` in props adds omp arguments).
- **Switch an existing session:** on Linux and macOS, right-click the native view and
  choose **Switch to OMP (TUI)**, or open the launcher in a tab with an OMP session and
  choose **Switch current session**. Layouts that integrate the switch can also offer it
  in the command palette and in tab or terminal menus. It restarts OMP in the same tab
  with the same saved session; wait for the current turn to finish first.
- **Composer:** a real text field: type, select with the mouse, double-click a word, Ctrl+A,
  Ctrl+Z, cut, copy and paste as anywhere else; omp still completes, recalls and sends.
- **Keys:** Enter sends, Shift+Enter is a new line, Esc stops, Alt+P models, Tab
  completes, Shift+Tab the thinking level, `/` commands, Up recalls the last message (with
  an empty composer), Ctrl+V pastes an image or text (Ctrl+Shift+V text only), Ctrl+C
  copies a selection or stops omp, Ctrl+G edits the prompt in `$EDITOR`. Ctrl and Alt
  chords work on Cyrillic layouts too.
- **Work:** consecutive tool calls and thoughts fold under one "Worked for …" row; click a
  step to open it, or the row's `+N −M` to review the files changed.
- **Links:** click a path such as `src/foo.ts:42` in an answer to open the file, or other
  inline code to copy it. Right-click selected text for **Reply with Selection**.
- **Run:** a shell code block in an answer has a Run button. It runs the block at once, as
  you, in the session's folder, and shows the output below; Stop ends it.
- **Chat width:** the palette's **omp (native): chat width normal**, **wide** or **full**, as
  Tern's setting: an 880 px column, 1000 px, or the pane's width. It is one choice for every
  session, kept across restarts.
- **Mouse:** right-click a turn for its menu; drag an ask card right, left or up to answer
  it; drop files to paste their paths.
- **Agents list:** each session is an agent in Herdr's list with its status, and the
  `omp.ctx` / `omp.model` labels on its terminal give its context fill and model.
- `omp-native.focus` and `omp-native.restart` are mod commands you can bind in
  `keys.json`.

## How it runs

A small host process (`host.ts` under bun) runs omp on a pty, speaks TSP with it, and
serves the view over a local socket with a token. The host's terminal sits in the
session's tab under the view (zoomed over it), so Herdr shows omp's status.

- Quitting Herdr leaves the session running, as a terminal program would; the view
  reconnects when Herdr starts again. Closing the tab ends it; the session is saved by
  omp and can be continued from the next tab in that folder.
- State lives in `~/.config/herdr-app/data/omp-native/`: one state file per session
  (port and token, readable only by you), the session file to resume, and the images omp
  sent (`blobs/`, pruned after 30 days unused).

## What it runs

- `bun` with `host.ts`, which runs `omp` in your session's folder.
- `hc` (Herdr's core CLI) to start the host terminal, label it and add it to the tab.
- `ps` (PowerShell on Windows) to check that a saved host is still this session's.
- `sh -c 'command -v …'`, and if that fails your `$SHELL -ic`, once, to find bun and omp;
  on Windows `where.exe`, which looks on your PATH and in `.bun\bin`.
- `sh`, `bash` or `zsh` with a code block's text, only when you click its Run button.
- `git show`, when omp asks for a picture as it was at a git revision.
- `bun` with `recent.ts`, to list the folder's recent sessions.

No network access of its own; omp does what omp does.

## Not supported

- Switching a session between the native view and the TUI on Windows.
- Tern-only parts of omp: the browser tool's picture-in-picture block and Tern plugin
  blocks (omp's browser opens its own window with `browser.headless: false`), program
  stylesheets.

## Development

`bun test tests`, `bunx tsc --noEmit -p .`, `scripts/install.sh [app home]`.
`scripts/drive.ts <state.json> type:… key:enter sleep:… dump:<id>` drives a running host
and prints its document. `scripts/fakes/` are stand-ins for omp that draw one thing each
(an agent hub picker, `FAKE_LAYOUT=tree|timeline`; sub-agent cards; pictures without
sizes); `scripts/visual.sh` runs them in a lab window and compares each capture with a
baseline in `.visual/` (`--update` writes them). `scripts/measure.ts <state.json> [seconds]`
reports a running host's snapshot size and the frames that follow; the palette's
**omp (native): FPS monitor on/off** draws a frame-time HUD in the view, and
**render timing log on/off** logs render, key-echo and draw times to
`data/omp-native/perf-<id>.log`. `scripts/xlab` and
`scripts/xin` drive a Herdr window on a hidden Xwayland with real input (the lab is
`HERDR_LAB`, default `~/herdr-lab`, with an `env.sh` setting its HOME and runtime dir).

## License

MIT, see [LICENSE](LICENSE).
