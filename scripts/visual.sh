#!/bin/bash
# Visual check of the view against the fakes in scripts/fakes, in the lab window on the
# hidden X server (scripts/xlab):
#   scripts/visual.sh           compare each scenario with its baseline in .visual/
#   scripts/visual.sh --update  write the baselines (after looking at them)
# A scenario starts a host running one fake, opens a tab on it, captures the window and
# crops the main area (CROP, ImageMagick geometry; the lab's sidebar is left out). Prints
# how many pixels differ from the baseline (more than FUZZ% colour distance).
set -uo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
lab="$here/scripts/xlab"
out="$here/.visual"
crop=${CROP:-771x1290+497+76}
fuzz=${FUZZ:-3}
update=${1:-}
mkdir -p "$out"
"$lab" herdr-app status >/dev/null 2>&1 || { echo "no lab window: start it with scripts/xlab herdr-app" >&2; exit 1; }
app=$("$lab" sh -c 'printf %s "$HERDR_APP_HOME"')
data="$app/data/omp-native"
space=$("$lab" herdr-app ls | jq -r '[.spaces[] | .id][0]')

scenario() { # name, fake, env
  local name=$1 fake=$2 env=${3:-}
  local id="v-$name" # host names are at most 32 characters
  "$lab" hc kill "omp-native-$id" >/dev/null 2>&1
  rm -f "$data/$id.json"
  "$lab" hc run --bg --name "omp-native-$id" --cwd /tmp -- env $env bun "$here/mods/omp-native/host.ts" \
    --state "$data/$id.json" --blobs "$data/blobs" --appHome "$app" -- bun "$here/scripts/fakes/$fake" >/dev/null
  for _ in $(seq 40); do [ -s "$data/$id.json" ] && break; sleep 0.25; done
  "$lab" herdr-app do tab.new "{\"name\":\"$name\",\"space\":\"$space\",\"mod\":\"omp-native\",\"focus\":true,\"props\":{\"id\":\"$id\",\"cwd\":\"/tmp\"}}" >/dev/null
  # Captured once the view is zoomed over its host's terminal (view.json keeps the tab's
  # zoomed pane) and its frame has drawn.
  local tab=""
  for _ in $(seq 60); do
    tab=$("$lab" herdr-app status | jq -r .tab)
    z=$(jq -r --arg t "$tab" '.tabs[$t].zoomed // empty' "$app/view.json" 2>/dev/null)
    [ -n "$z" ] && "$lab" herdr-app ls | jq -e --arg t "$tab" '[.spaces[].tabs[] | select(.id==$t) | .terminals[]] | length == 1' >/dev/null && break
    sleep 0.25
  done
  sleep 2
  rm -f "$out/$name.now.png"
  if ! "$lab" herdr-app shot "$out/$name.full.png" >/dev/null || ! magick "$out/$name.full.png" -crop "$crop" +repage "$out/$name.now.png"; then
    echo "$name: no capture" >&2
    return 1
  fi
  rm -f "$out/$name.full.png"
  tab=$("$lab" herdr-app status | jq -r .tab)
  "$lab" herdr-app do tab.close "{\"id\":\"$tab\",\"confirmed\":true}" >/dev/null
  "$lab" hc kill "omp-native-$id" >/dev/null 2>&1
  if [ "$update" = "--update" ] || [ ! -f "$out/$name.png" ]; then
    mv "$out/$name.now.png" "$out/$name.png"
    echo "$name: baseline written ($out/$name.png)"
    return
  fi
  local diff; diff=$(magick compare -metric AE -fuzz "$fuzz%" "$out/$name.png" "$out/$name.now.png" "$out/$name.diff.png" 2>&1 >/dev/null)
  echo "$name: ${diff%% *} pixels differ (now: $out/$name.now.png, diff: $out/$name.diff.png)"
}

scenario picker picker.ts
scenario tree picker.ts FAKE_LAYOUT=tree
scenario timeline picker.ts FAKE_LAYOUT=timeline
scenario agents agents.ts
scenario images images.ts
