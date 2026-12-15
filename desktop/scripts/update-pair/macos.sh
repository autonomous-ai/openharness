#!/usr/bin/env bash
# The update pair on macOS (README.md): an installed Harness.app, in /Applications and in the Dock, updates to the
# bridge and is Tim.app in place.
#
#   bash desktop/scripts/update-pair/macos.sh build <N-1 checkout> <vX.Y.Z_desktop> <out>
#   bash desktop/scripts/update-pair/macos.sh run <N-1 checkout> <out>
#
# build: N-1 from the release tag's checkout, as that release's version, and N from this checkout, the next patch, each
# a release build signed ad hoc (no Apple identity is here); N zipped as the bridge's Harness-macos zip (top level
# Harness.app) and offered on the old keys from 127.0.0.1:8899. Both ask only that manifest (DESKTOP_UPDATE_METADATA_URL).
# run: installs N-1 as a person has it, adds it to the Dock, opens it, has N-1's own updater install N
# (drive_old_updater.dart), and checks what the person has then. Prints `ok:` lines and stops at the first `FAILED:`.
# It changes /Applications, the Dock and ~/.harness, so it runs on a GitHub-hosted runner only.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
desktop="$(dirname "$(dirname "$here")")"
# shellcheck source=desktop/scripts/update-pair/lib.sh
source "$here/lib.sh"

ID=ai.autonomous.harness
APPS=/Applications
HARNESS="$APPS/Harness.app"
TIM="$APPS/Tim.app"
case "$(uname -m)" in
  arm64) arch=arm64 ;;
  x86_64) arch=x64 ;;
  *) echo "macos.sh: $(uname -m) is not a Mac this builds for" >&2 && exit 2 ;;
esac

usage() {
  echo "usage: macos.sh build <N-1 checkout> <vX.Y.Z_desktop> <out> | macos.sh run <N-1 checkout> <out>" >&2
  exit 2
}
[[ "$(uname -s)" == Darwin ]] || usage
if [[ "${GITHUB_ACTIONS:-}" != true ]]; then
  echo "macos.sh: runs on GitHub Actions only (it changes /Applications and the Dock)" >&2
  exit 2
fi

# build_app <desktop folder> <version> <log>: a release build of that folder's Harness.app, signed ad hoc, as
# tool/native_benchmark/prepare.py builds one without the Developer ID identity the Release config names.
build_app() {
  local folder="$1" version="$2" log="$3" plist
  if ! (
    cd "$folder"
    flutter build macos --release --config-only --no-pub --build-name="$version" \
      --build-number="$(build_number "$version")" --dart-define=DESKTOP_UPDATE_METADATA_URL="$METADATA_URL"
    xcodebuild -workspace macos/Runner.xcworkspace -scheme Runner -configuration Release -derivedDataPath build/macos \
      -destination "platform=macOS,arch=$(uname -m)" CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= \
      OTHER_CODE_SIGN_FLAGS= ENABLE_HARDENED_RUNTIME=NO build
  ) >"$log" 2>&1; then
    tail -n 60 "$log" >&2
    fail "the macOS build of $version failed ($(basename "$log"))"
  fi
  built="$folder/build/macos/Build/Products/Release/Harness.app"
  plist="$built/Contents/Info.plist"
  [[ "$(plutil -extract CFBundleShortVersionString raw "$plist")" == "$version" ]] || fail "$built is not $version"
  [[ "$(plutil -extract CFBundleIdentifier raw "$plist")" == "$ID" ]] || fail "$built is not $ID"
  [[ -x "$built/Contents/MacOS/Harness" ]] || fail "$built has no Contents/MacOS/Harness"
}

build() {
  local old="$1" versions
  versions="$(pair versions "$2")" || fail "$2 is not a desktop release tag"
  old_version="$(sed -n 's/^old=//p' <<<"$versions")"
  new_version="$(sed -n 's/^new=//p' <<<"$versions")"
  (cd "$old/desktop" && flutter pub get) >"$logs/pub-n1.log" 2>&1 || fail "flutter pub get failed in N-1's checkout"

  build_app "$old/desktop" "$old_version" "$logs/build-n1.log"
  mkdir -p "$out/n1"
  ditto "$built" "$out/n1/Harness.app"
  ok "N-1 is $2's Harness.app, $old_version"

  build_app "$desktop" "$new_version" "$logs/build-n.log"
  # The bridge's Harness-shaped zip: Harness.app at its top level, as upload-desktop.sh packages it.
  local zip="$out/Harness-macos-$arch.zip"
  (cd "$(dirname "$built")" && ditto -c -k --sequesterRsrc --keepParent Harness.app "$zip")
  pair manifest macos "$arch" "$new_version" "$zip" "$out/serve" "$BASE_URL"
  save_versions "$old_version" "$new_version"
  ok "N is this branch's Harness.app, $new_version, zipped as the bridge's Harness-macos zip"
}

# app_pid <app>: the app running from that bundle; false when none does.
app_pid() {
  local found
  found="$(pgrep -f "^$1/Contents/MacOS/Harness( |\$)" | head -n 1 || true)"
  [[ -n "$found" ]] && echo "$found"
}
harness_pid() { app_pid "$HARNESS"; }
tim_running() { app_pid "$TIM" >/dev/null; }
moved() { tim_running && [[ ! -e "$HARNESS" && ! -e "$HARNESS.prev" ]]; }

dock_says() { "$out/dock" show "$ID"; }
# What a person sees in the Dock, with the app not running (so no running app's own item stands in for a broken one):
# one record for the app, and the running Dock's one item for it, where this process may read the Dock; else where the
# record's bookmark leads, which the Dock follows when it loads the item.
dock_leads_to() {
  dock_says | python3 -I -c '
import json, sys
report, want = json.load(sys.stdin), sys.argv[1]
shown = report["dock"]
sys.exit(0 if report["items"] == 1 and (shown == [want] if shown is not None else report["bookmark"] == want) else 1)
' "$1"
}
dock_evidence() {
  if dock_says | grep -q '"dock":null'; then echo "the Dock's bookmark for it"; else echo "the running Dock"; fi
}
restart_dock() {
  killall Dock
  waits 30 pgrep -x Dock >/dev/null || fail "the Dock did not start again within 30 s"
}

cleanup() {
  set +e
  pkill -f "^$APPS/(Harness|Tim)\\.app/Contents/MacOS/Harness( |\$)"
  [[ -z "${server_pid:-}" ]] || kill "$server_pid"
  "$out/dock" show "$ID" >"$logs/dock-at-exit.json" 2>&1
  ls -d "$APPS"/Harness* "$APPS"/Tim* "$HOME"/.Trash/Harness* >"$logs/applications-at-exit.txt" 2>&1
  keep_app_logs
}

run() {
  local old="$1" pid shown
  load_versions
  [[ -d "$out/n1/Harness.app" ]] || fail "no N-1 in $out: run build first"
  for path in "$HARNESS" "$TIM"; do
    [[ ! -e "$path" ]] || fail "$path is already here: this runner is not fresh"
  done
  pgrep -x Dock >/dev/null || fail "no Dock runs: this runner has no desktop session"
  swiftc -O "$here/dock.swift" -o "$out/dock" >"$logs/dock-build.log" 2>&1 || fail "dock.swift did not build"
  trap cleanup EXIT

  # --- N-1 as a person has it: in /Applications and in the Dock, opened from there, with settings of its own
  ditto "$out/n1/Harness.app" "$HARNESS"
  "$out/dock" add "$HARNESS" >/dev/null || fail "could not add $HARNESS to the Dock"
  restart_dock
  waits 30 dock_leads_to "$HARNESS" || fail "the Dock's new item does not lead to $HARNESS: $(dock_says)"
  ok "$HARNESS ($old_version) is installed and in the Dock ($(dock_evidence))"
  seed_settings
  serve
  open "$HARNESS"
  waits "$APP_WAIT" harness_pid >/dev/null || fail "N-1 did not start from $HARNESS within $APP_WAIT s"
  pid="$(harness_pid)" || fail "N-1 stopped running from $HARNESS"
  ok "N-1 runs from $HARNESS (pid $pid)"

  # --- the update, by N-1's own updater; N then moves itself
  drive "$old" "$HARNESS" "$pid"
  if ! waits "$MOVE_WAIT" moved; then
    ls -d "$APPS"/Harness* "$APPS"/Tim* >&2 2>/dev/null || true
    fail "within $MOVE_WAIT s of N-1 quitting, Tim did not run from $TIM with no $HARNESS left"
  fi
  ok "Tim runs from $TIM"

  # --- what the person has now
  shown="$(plutil -extract CFBundleShortVersionString raw "$TIM/Contents/Info.plist")"
  [[ "$shown" == "$new_version" ]] || fail "$TIM is $shown, not $new_version"
  ok "$TIM is $new_version"
  ok "no Harness.app or Harness.app.prev is left in $APPS"
  check_logged "moving Harness.app to Tim.app"
  # Quit, as a person quits it, and the Dock started again: its item is then the one the person kept, read from its
  # record, and the settings are on disk.
  pid="$(app_pid "$TIM")" || fail "Tim stopped running from $TIM"
  kill -TERM "$pid"
  waits 30 gone "$pid" || fail "Tim (pid $pid) did not quit within 30 s of TERM"
  restart_dock
  waits 60 dock_leads_to "$TIM" || fail "the Dock's item does not lead to $TIM: $(dock_says)"
  ok "the Dock's item leads to $TIM ($(dock_evidence))"
  check_settings
  echo "update-pair: macOS $old_version -> $new_version passed"
}

[[ $# -ge 1 ]] || usage
command="$1"
shift
case "$command:$#" in
  build:3) out="$3" ;;
  run:2) out="$2" ;;
  *) usage ;;
esac
mkdir -p "$out"
out="$(cd "$out" && pwd)"
logs="$out/logs"
mkdir -p "$logs"
case "$command" in
  build) build "$(cd "$1" && pwd)" "$2" ;;
  run) run "$(cd "$1" && pwd)" ;;
esac
