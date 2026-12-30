#!/bin/bash
# First start of a candidate's Tim.app on a Mac that never had it. No question of macOS is clicked away.
# bash clean-mac.sh <candidate address> <version> marked|unmarked <folder for the pictures>
set -uo pipefail
address="${1:?}"; version="${2:?}"; mark="${3:?}"; out="${4:?}"; mkdir -p "$out"; bad=0
say() { if [ "$1" = 0 ]; then echo "ok    $2"; else echo "BAD   $2"; bad=1; fi; }
picture() { screencapture -x "$out/$mark-$(uname -m)-$1.png"; say $? "picture: $1"; }
[ "$(uname -m)" = arm64 ] && file=Tim-macos-arm64 || file=Tim-macos
sw_vers; uname -m; [ ! -e /Applications/Tim.app ] && [ ! -e "$HOME/.harness" ]; say $? "this Mac never had Tim"
curl -fsSL --retry 2 -o "$out/../$file.dmg" "$address/$file.dmg" || { say 1 "$file.dmg could not be fetched"; exit 1; }
dmg="$out/../$file.dmg"; shasum -a 256 "$dmg"; quarantine="0081;$(printf %x "$(date +%s)");Safari;$(uuidgen)"
xattr -w com.apple.quarantine "$quarantine" "$dmg"
spctl -a -vv -t open --context context:primary-signature "$dmg"; say $? "Gatekeeper takes the marked disk image"
mount="$(mktemp -d)"; hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mount" "$dmg"; say $? "the disk image opens"
ditto "$mount/Tim.app" /Applications/Tim.app; hdiutil detach -quiet "$mount"
if [ "$mark" = marked ]; then xattr -r -w com.apple.quarantine "$quarantine" /Applications/Tim.app; else xattr -r -d com.apple.quarantine /Applications/Tim.app; fi
codesign --verify --deep --strict /Applications/Tim.app; say $? "the signature verifies"
xcrun stapler validate -q /Applications/Tim.app; say $? "the app carries its notarization ticket"
spctl -a -vv -t exec /Applications/Tim.app; say $? "Gatekeeper takes the app"
[ "$(plutil -extract CFBundleShortVersionString raw /Applications/Tim.app/Contents/Info.plist)" = "$version" ]; say $? "it is $version"
# With the mark, open itself waits until the question is answered.
if [ "$mark" = marked ]; then open /Applications/Tim.app & else open /Applications/Tim.app; say $? "macOS opens it"; fi
running() { pgrep -f '^/Applications/Tim.app/Contents/MacOS/'; }
if [ "$mark" = marked ]; then
  sleep 25; picture first-start
  perl -e 'alarm 20; exec @ARGV' osascript -e 'tell application "System Events" to get value of static texts of windows of process "CoreServicesUIAgent"' || echo "the question's words could not be read; see the picture"
  running && say 1 "it started without the person's answer" || say 0 "it waits for the person's answer"
else
  for _ in $(seq 30); do running >/dev/null && break; sleep 1; done; running >/dev/null; say $? "it runs"
  sleep 45; picture sign-in; running >/dev/null; say $? "it still runs after 45 s"
  osascript -e 'tell application "System Events" to tell (first process whose bundle identifier is "ai.autonomous.harness")' \
    -e 'set frontmost to true' -e 'click (first menu item of menu 1 of menu bar item 2 of menu bar 1 whose name starts with "About")' \
    -e 'end tell' && { sleep 3; picture about; } || echo "About could not be opened; the version above is the app's own"
  find "$HOME/Library/Logs/DiagnosticReports" -name '*arness*' 2>/dev/null | grep . && say 1 "a crash report" || say 0 "no crash report"
fi
[ "$bad" = 0 ] && echo "ALL OK" || { echo "NOT OK"; exit 1; }
