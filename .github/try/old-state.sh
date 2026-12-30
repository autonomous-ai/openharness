#!/bin/bash
# A candidate's first start beside what a released version left on the Mac: its folder, signed out, with one setting chosen.
# bash old-state.sh <candidate address> <version> <released version> <folder for the pictures>
set -uo pipefail
address="${1:?}"; version="${2:?}"; before="${3:?}"; out="${4:?}"; mkdir -p "$out"; bad=0
say() { if [ "$1" = 0 ]; then echo "ok    $2"; else echo "BAD   $2"; bad=1; fi; }
picture() { screencapture -x "$out/old-state-$(uname -m)-$1.png"; say $? "picture: $1"; }
running() { pgrep -f '^/Applications/Tim.app/Contents/MacOS/'; }
[ "$(uname -m)" = arm64 ] && file=Tim-macos-arm64 || file=Tim-macos
state="$HOME/.harness/desktop-app-v2/state.json"
install() { # address version
  local dmg="$out/../$2-$file.dmg" mount; mount="$(mktemp -d)"
  curl -fsSL --retry 2 -o "$dmg" "$1/$file.dmg" && hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mount" "$dmg" || { say 1 "$2 could not be fetched or opened"; exit 1; }
  shasum -a 256 "$dmg"
  rm -rf /Applications/Tim.app; ditto "$mount/Tim.app" /Applications/Tim.app; hdiutil detach -quiet "$mount"
  xattr -r -d com.apple.quarantine /Applications/Tim.app 2>/dev/null
  [ "$(plutil -extract CFBundleShortVersionString raw /Applications/Tim.app/Contents/Info.plist)" = "$2" ]; say $? "installed: $2"
}
start() { open /Applications/Tim.app; sleep 45; running >/dev/null; say $? "$1 runs after 45 s"; }
quit() {
  osascript -e 'quit app id "ai.autonomous.harness"'
  for _ in $(seq 20); do running >/dev/null || break; sleep 1; done; ! running >/dev/null; say $? "$1 quits"
}
# Names and a hash of each saved value; never the value.
keys() { python3 -I -c 'import hashlib,json,sys
for k,v in sorted(json.load(open(sys.argv[1]))["values"].items()): print(k, hashlib.sha256(v.encode()).hexdigest()[:12])' "$state"; }
files() { (cd "$HOME/.harness" && find . -type f \( -path './logs/*' -o -path './run/*' -o -path './runtime/*' -o -name '*.tmp' \) -prune -o -type f -print | sort); }
[ ! -e /Applications/Tim.app ] && [ ! -e "$HOME/.harness" ]; say $? "this Mac never had Tim"
install "https://cdn.autonomous.ai/harness/desktop/$before" "$before"
start "$before"; quit "$before"
[ -f "$state" ] || { say 1 "$before left no state"; files; exit 1; }
python3 -I - "$state" <<'PY'
import json, sys
path = sys.argv[1]
with open(path) as f: document = json.load(f)
document["values"]["app_theme_mode"] = "light"
with open(path, "w") as f: json.dump(document, f, indent=2)
PY
start "$before, set to Light,"; picture "$before"; quit "$before"
keys >"$out/../keys.before"; files >"$out/../files.before"
echo "what $before left: $(wc -l <"$out/../keys.before") saved values, $(wc -l <"$out/../files.before") files"; cut -d' ' -f1 "$out/../keys.before"; grep -v '/lean/' "$out/../files.before" | head -40
install "$address" "$version"
start "$version, beside the folder of $before,"; picture "$version"
# Does a broken first frame mend itself: again 5 s later, and after a resize of the window.
sleep 5; picture "$version-5s"
# A resize that asks for a permission is not clicked away: it is left after 10 s, and the picture is taken all the same.
osascript -e 'tell application "System Events" to tell (first process whose bundle identifier is "ai.autonomous.harness") to set size of front window to {900, 640}' &
resizer=$!; for _ in $(seq 10); do kill -0 "$resizer" 2>/dev/null || break; sleep 1; done
if kill -0 "$resizer" 2>/dev/null; then kill "$resizer"; echo "note  resize did not answer"; elif wait "$resizer"; then echo "ok    resized"; else echo "note  resize refused"; fi
sleep 3; picture "$version-resized"
# Which graphics the app drew with: the Mac's display device and what the app's own process logged about its renderer.
system_profiler SPDisplaysDataType 2>/dev/null | grep -E 'Chipset Model|Metal|Vendor' | sed 's/^ */gpu   /'
log show --last 3m --style compact --predicate 'process == "Tim"' 2>/dev/null | grep -i -E 'impeller|metal|skia|gpu|paravirtual' | head -15 | sed 's/^/log   /'
keys >"$out/../keys.after"; files >"$out/../files.after"
gone="$(comm -23 <(cut -d' ' -f1 "$out/../keys.before") <(cut -d' ' -f1 "$out/../keys.after"))"; [ -z "$gone" ]; say $? "no saved value is gone $gone"
echo "values written anew: $(comm -13 "$out/../keys.before" "$out/../keys.after" | cut -d' ' -f1 | tr '\n' ' ')"
grep -qxF "$(grep '^app_theme_mode ' "$out/../keys.before")" "$out/../keys.after"; say $? "the chosen setting is kept"
gone="$(comm -23 "$out/../files.before" "$out/../files.after")"; [ -z "$gone" ]; say $? "no file is gone $gone"
! ls "$HOME/.harness/desktop-app-v2/" | grep -q corrupt; say $? "the state was not set aside as unreadable"
[ "$(stat -f %Lp "$state")" = 600 ]; say $? "the state is the person's alone"
quit "$version"
find "$HOME/Library/Logs/DiagnosticReports" -name '*arness*' 2>/dev/null | grep . && say 1 "a crash report" || say 0 "no crash report"
[ "$bad" = 0 ] && echo "ALL OK" || { echo "NOT OK"; exit 1; }
