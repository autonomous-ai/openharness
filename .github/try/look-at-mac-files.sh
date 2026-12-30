#!/bin/bash
# Compares a Desktop candidate's four macOS files with a released version's. It only reads: no install, no start.
# bash look-at-mac-files.sh <candidate address, without the last slash> [released version, 1.5.2 by default]
set -uo pipefail
new="${1:?the address the candidate names, https://.../harness/desktop-candidates/<run>}"; old="https://cdn.autonomous.ai/harness/desktop/${2:-1.5.2}"
work="$(mktemp -d "${TMPDIR:-/tmp}/mac-files.XXXXXX")"; echo "folder: $work (it stays)"; bad=0
say() { if [ "$1" = 0 ]; then echo "ok    $2"; else echo "BAD   $2"; bad=1; fi; }
facts() { # app -> what macOS knows it by
  codesign -d -r- "$1" 2>/dev/null; codesign -d --entitlements - --xml "$1" 2>/dev/null | plutil -convert xml1 -o - -
  codesign -dvv "$1" 2>&1 | grep -E '^(Identifier|TeamIdentifier|Authority)=|flags=' | sed -E 's/.*(flags=[^ ]*).*/\1/'
  (cd "$1" && find . -name '*.framework' -prune -print | sort); lipo -archs "$1/Contents/MacOS/Harness" | tr ' ' '\n' | sort
}
for file in Tim-macos Tim-macos-arm64; do
  for side in old new; do
    mkdir -p "$work/$side/$file"
    for kind in zip dmg; do curl -fsSL --retry 2 -o "$work/$side/$file.$kind" "${!side}/$file.$kind" || { say 1 "$side $file.$kind could not be fetched"; exit 1; }; done
    ditto -x -k "$work/$side/$file.zip" "$work/$side/$file"; facts "$work/$side/$file/Tim.app" >"$work/$side/$file.facts"
  done
  diff "$work/old/$file.facts" "$work/new/$file.facts"; say $? "$file: requirement, entitlements, team, hardened runtime, frameworks and architectures as before"
  app="$work/new/$file/Tim.app"
  codesign --verify --deep --strict "$app"; say $? "$file: the signature verifies"
  xcrun stapler validate -q "$app"; say $? "$file.zip: the app carries its notarization ticket"
  spctl -a -t exec "$app"; say $? "$file.zip: Gatekeeper takes the app"
  xcrun stapler validate -q "$work/new/$file.dmg"; say $? "$file.dmg: the disk image carries its ticket"
  spctl -a -t open --context context:primary-signature "$work/new/$file.dmg"; say $? "$file.dmg: Gatekeeper takes the disk image"
  mkdir "$work/new/$file.mount"
  if hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/new/$file.mount" "$work/new/$file.dmg"; then
    diff <(facts "$app") <(facts "$work/new/$file.mount/Tim.app"); say $? "$file.dmg: the same app as in the zip"
    hdiutil detach -quiet "$work/new/$file.mount"
  else say 1 "$file.dmg did not open"; fi
  echo "      version $(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist") build $(plutil -extract CFBundleVersion raw "$app/Contents/Info.plist")"
done
(cd "$work/new" && shasum -a 256 ./*/*.zip ./*/*.dmg)
[ "$bad" = 0 ] && echo "ALL OK" || { echo "NOT OK"; exit 1; }
