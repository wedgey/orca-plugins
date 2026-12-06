#!/usr/bin/env bash
# Shoots every scenario in src/panel.check.ts (mock data only: no real repos, runs or agents) at 350 and 220 px, dark and light,
# into plugins/session-activity/.orca/shots/proof/ with an index.html, then the catalog listing screenshots into assets/screenshots/.
# Needs no Node: dist/ is committed, and JSON is read with macOS JavaScript (osascript -l JavaScript).
# Copy the plugin folder without node_modules; rebuild dist/ elsewhere only if you changed src/.
# macOS only: hides Orca while it shoots (scenario shots refuse a visible window) and pads with `sips`.
# You can run it from Orca's own terminal. macOS may ask once to let your terminal control System Events.
# Usage: scripts/capture-screenshots.sh [scenario-regex (grep -E)]   e.g. 'start-|reply-'
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROOF="$ROOT/.orca/shots/proof"
OUT="$ROOT/assets/screenshots"
FILTER="${1:-.}"
command -v orca >/dev/null || { echo "orca CLI not on PATH" >&2; exit 1; }
rm -rf "$PROOF"
mkdir -p "$PROOF" "$OUT"

# JXA's run() returns its result on stdout; a throw exits 1 with the message on stderr.
jxa() { osascript -l JavaScript -e "function run(a) { $1 }" "${@:2}"; }

echo "Reading the scenario list from orca plugin check..."
orca plugin check "$ROOT" --json > "$PROOF/.check.json" || { cat "$PROOF/.check.json" >&2; echo "orca plugin check failed" >&2; exit 1; }
LIST="$(jxa 'ObjC.import("Foundation"); const r = JSON.parse($.NSString.stringWithContentsOfFileEncodingError(a[0], $.NSUTF8StringEncoding, null).js).result
  if (!r.valid) throw new Error(JSON.stringify(r.errors))
  return Array.from(new Set(r.panels.map(function (p) { return p.scenario }))).join("\n")' "$PROOF/.check.json")" \
  || { echo "Could not read the scenario list (see above)" >&2; exit 1; }
if printf '%s\n' "$LIST" | grep -vE '^([a-z0-9-]+)?$' >/dev/null; then echo "Unsafe scenario name in: $LIST" >&2; exit 1; fi
LIST="$(printf '%s\n' "$LIST" | grep -E -- "$FILTER" || true)"
SCENARIOS=()
while IFS= read -r s; do [ -n "$s" ] && SCENARIOS+=("$s"); done <<< "$LIST"
[ "${#SCENARIOS[@]}" -gt 0 ] || { echo "No scenario matches '$FILTER'" >&2; exit 1; }
echo "${#SCENARIOS[@]} scenarios, 4 shots each."

APP="${ORCA_APP_NAME:-Orca}"
orca_visible() { osascript -e "tell application \"System Events\" to set visible of process \"$APP\" to $1" >/dev/null; }
trap 'orca_visible true' EXIT
orca_visible false
sleep 1

FAILED=()
ERR="$PROOF/.shot.err"
shot() { # scenario theme width out [height]
  local res
  rm -f "$4"
  if ! res="$(orca plugin shot "$ROOT" --scenario "$1" --theme "$2" --width "$3" ${5:+--height "$5"} --out "$4" --json 2>"$ERR")"; then
    FAILED+=("$1 $2 $3"); echo "   FAILED: $res $(cat "$ERR")" >&2; return 0
  fi
  if [ "$(jxa 'const r = JSON.parse(a[0]), x = r.result || r
    return r.ok === false || (x.errors && x.errors.length) || x.settled === false ? "bad" : "ok"' "$res")" != ok ]; then
    FAILED+=("$1 $2 $3 (errors or not settled)"); echo "   ERRORS: $res" >&2
  fi
}

{
  echo '<!doctype html><meta charset="utf-8"><title>Session Activity scenarios</title>'
  echo '<style>body{font:13px system-ui;background:#888;margin:16px}section{margin:0 0 32px}h2{margin:0 0 8px}div{display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap}figure{margin:0}figcaption{font-size:12px}</style>'
} > "$PROOF/index.html"

for s in "${SCENARIOS[@]}"; do
  echo "-> $s"
  echo "<section><h2>$s</h2><div>" >> "$PROOF/index.html"
  for theme in dark light; do
    for w in 350 220; do
      f="$s.$theme.$w.png"
      shot "$s" "$theme" "$w" "$PROOF/$f"
      echo "<figure><img src=\"$f\" width=\"$w\"><figcaption>$theme $w</figcaption></figure>" >> "$PROOF/index.html"
    done
  done
  echo "</div></section>" >> "$PROOF/index.html"
done

# Catalog listing screenshots must be at least 1280x800, so the panel sits centred on a 1920x1200 canvas.
listing() { # scenario theme bg
  local panel="$PROOF/listing-panel-$1-$2.png" out="$OUT/listing-$1-$2.png"
  shot "$1" "$2" 560 "$panel" 940
  [ -f "$panel" ] || return 0
  sips --padToHeightWidth 1200 1920 --padColor "$3" "$panel" --out "$out" >/dev/null || FAILED+=("listing $1 $2 (sips)")
}
if [ "$FILTER" = "." ]; then
  echo "-> listing screenshots"
  listing shell-real-model dark 1E1E22
  listing shell-real-model light F4F4F5
  listing row-needs-you dark 1E1E22
  listing start-card dark 1E1E22
  listing end-all-merged dark 1E1E22
fi

echo
echo "Proof shots: $PROOF (open index.html)"
if [ "$FILTER" = "." ]; then
  echo "Listing shots: $OUT (each listing-*.png must be at most 1536 KB)"
  ls -l "$OUT"/listing-*.png || true
fi
open "$PROOF/index.html" 2>/dev/null || true
if [ "${#FAILED[@]}" -gt 0 ]; then
  echo; echo "${#FAILED[@]} shots failed:" >&2; printf '  %s\n' "${FAILED[@]}" >&2; exit 1
fi
