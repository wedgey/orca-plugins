#!/usr/bin/env bash
# Captures listing screenshots from the mock scenarios in src/panel/panel.check.ts (no real hosts, repos or runs).
# macOS only: hides Orca while it shoots (scenario shots refuse a visible window) and pads with `sips`.
# You can run it from Orca's own terminal. macOS may ask once to let your terminal control System Events.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/assets/screenshots"
mkdir -p "$OUT"
command -v orca >/dev/null || { echo "orca CLI not on PATH" >&2; exit 1; }

APP="${ORCA_APP_NAME:-Orca}"
orca_visible() { osascript -e "tell application \"System Events\" to set visible of process \"$APP\" to $1" >/dev/null; }
trap 'orca_visible true' EXIT
orca_visible false
sleep 1

shoot() {
  local scenario="$1" theme="$2" bg="$3"
  local panel="$OUT/panel-$scenario.png" listing="$OUT/listing-$scenario.png"
  echo "-> $scenario"
  orca plugin shot "$ROOT" --scenario "$scenario" --theme "$theme" --width 560 --height 940 --out "$panel" --json
  # Listing screenshots must be at least 1280x800, so the panel sits centred on a 1920x1200 canvas.
  sips --padToHeightWidth 1200 1920 --padColor "$bg" "$panel" --out "$listing" >/dev/null
  sips -g pixelWidth -g pixelHeight "$listing" | tail -2
}

shoot queue dark 1E1E22
shoot queue-light light F4F4F5
shoot priority dark 1E1E22
shoot hosts dark 1E1E22
shoot settings dark 1E1E22

echo
echo "Saved to $OUT. Each listing-*.png must be at most 1536 KB:"
ls -l "$OUT"/listing-*.png
