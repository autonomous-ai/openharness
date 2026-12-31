#!/bin/bash
# The real app of <address> on a Mac of its own, beside a second computer of a made-up account: choosing a folder there.
# bash folder-mac.sh <address> <version> <released version before it> <folder for the pictures>
set -uo pipefail
address="${1:?}"; version="${2:?}"; before="${3:?}"; out="${4:?}"; mkdir -p "$out"; bad=0; n=0; work="$out/.."
say() { if [ "$1" = 0 ]; then echo "ok    $2"; else echo "BAD   $2"; bad=1; fi; }
swiftc -O -o "$work/look" .github/try/look.swift || exit 1
L="$work/look"
see() { n=$((n+1)); shot="$out/$(printf %02d $n)-$1.png"; screencapture -x -R 0,0,1024,768 "$shot"; "$L" words "$shot" 2>/dev/null >"$work/words"; echo "--- $(basename "$shot")"; cut -d' ' -f3- "$work/words" | tr '\n' '|' | cut -c1-1200; echo; }
has() { grep -qi -- "$1" "$work/words"; }
want() { has "$1"; say $? "$2"; }
# The word's own line first, a line that holds it after that; [2] counts from 1, or last.
tap() {
  screencapture -x -R 0,0,1024,768 "$work/now.png"; "$L" words "$work/now.png" 2>/dev/null >"$work/words"
  local all; all="$(awk -v w="$1" '{t=$0; sub(/^[0-9-]+ [0-9-]+ /,"",t); if (tolower(t)==tolower(w)) print}' "$work/words")"
  [ -n "$all" ] || all="$(grep -iF -- "$1" "$work/words")"
  [ -n "$all" ] || { echo "note  no \"$1\" to click"; return 1; }
  local one; if [ "${2:-1}" = last ]; then one="$(tail -1 <<<"$all")"; else one="$(sed -n "${2:-1}p" <<<"$all")"; fi
  read -r x y _ <<<"$one"; "$L" click "$x" "$y"; sleep "${3:-1.5}"
}
path() { tap "Folder path" 1 .3; read -r x y _ <<<"$(grep -iF 'Folder path' "$work/words" | head -1)"; "$L" click $((x + 60)) $((y + 32)); "$L" key 0 cmd; "$L" type "$1"; "$L" key 36; sleep 2; }
[ "$(uname -m)" = arm64 ] && file=Tim-macos-arm64 || file=Tim-macos
install() { # address version
  local mount; mount="$(mktemp -d)"
  curl -fsSL --retry 2 -o "$work/$2.dmg" "$1/$file.dmg" || { say 1 "$2 could not be fetched"; exit 1; }
  shasum -a 256 "$work/$2.dmg"; hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mount" "$work/$2.dmg"
  rm -rf /Applications/Tim.app; ditto "$mount/Tim.app" /Applications/Tim.app; hdiutil detach -quiet "$mount"
  [ "$(plutil -extract CFBundleShortVersionString raw /Applications/Tim.app/Contents/Info.plist)" = "$2" ]; say $? "installed: $2"
}
quit() {
  osascript -e 'quit app id "ai.autonomous.harness"'; for _ in $(seq 20); do pgrep -f '^/Applications/Tim.app/Contents/MacOS/' >/dev/null || break; sleep 1; done
  ! pgrep -f '^/Applications/Tim.app/Contents/MacOS/' >/dev/null; say $? "it quits"
}
install "https://cdn.autonomous.ai/harness/desktop/$before" "$before"
# The other computer's folders outside its home.
E=/Users/Shared/elsewhere; mkdir -p "$E/work/src" "$E/locked"; echo '# Work' >"$E/work/README.md"
git -C "$E/work" init -q -b trunk; git -C "$E/work" add .; git -C "$E/work" -c user.name=A -c user.email=a@example.invalid commit -q -m first; chmod 000 "$E/locked"
schema="$(sed -nE 's/.*schemaVersion = ([0-9]+).*/\1/p' desktop/lib/core/harness_file_store_native.dart | head -1)"
(cd cli && exec node --import tsx scripts/try-two-macs.mts "$(cd "$work" && pwd)" "$schema") >"$work/stack.log" 2>&1 &
stack=$!; for _ in $(seq 90); do grep -q '^ready' "$work/stack.log" && break; kill -0 $stack 2>/dev/null || break; sleep 1; done
grep -q '^ready' "$work/stack.log"; say $? "the three computers run"
[ "$bad" = 0 ] || { tail -30 "$work/stack.log"; exit 1; }
curl -s 127.0.0.1:19564/up; echo
begin() {
python3 -I - "$work" <<'PY'
import json, subprocess, sys
env = {k: str(v) for k, v in json.load(open(sys.argv[1] + '/app-env.json')).items()}
env.pop('FLUTTER_TEST', None)
subprocess.Popen(['/Applications/Tim.app/Contents/MacOS/Harness'], env=env, stdout=open(sys.argv[1] + '/app.log', 'a'), stderr=subprocess.STDOUT, start_new_session=True)
PY
sleep 12; osascript -e 'tell application "System Events" to set frontmost of (first process whose bundle identifier is "ai.autonomous.harness") to true'
osascript -e 'tell application "System Events" to tell (first process whose bundle identifier is "ai.autonomous.harness")' -e 'set position of window 1 to {0, 25}' -e 'set size of window 1 to {1024, 710}' -e 'get size of window 1' -e 'end tell'
sleep 5
}
. .github/try/steps.sh
echo "=== the app"; grep -n -i -E 'exception|error|fatal' "$work/app.log" | head -12 | cut -c1-300; echo ...; tail -25 "$work/app.log" | cut -c1-300; echo "=== the computers"; for m in a; do curl -s "127.0.0.1:19564/log?m=$m" | tail -25 | cut -c1-240; echo ---; done
find "$HOME/Library/Logs/DiagnosticReports" -name '*arness*' 2>/dev/null | grep . && say 1 "a crash report" || say 0 "no crash report"
[ "$bad" = 0 ] && echo "ALL OK" || { echo "NOT OK"; exit 1; }
