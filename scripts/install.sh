#!/bin/bash
# Copies the mod into a Herdr app home: scripts/install.sh <app home> (default: the lab's)
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
dest=${1:-$HOME/herdr-lab/home/.config/herdr-app}/mods/omp-native
mkdir -p "$dest"
rsync -a --delete --exclude '*.test.*' --exclude jsconfig.json --exclude gpui-kit.d.ts "$here/mods/omp-native/" "$dest/"
echo "installed into $dest"
