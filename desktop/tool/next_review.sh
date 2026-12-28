#!/usr/bin/env bash
# Throwaway: build the review app of this checkout and run it with a home of its own. macOS and Linux.
#   bash desktop/tool/next_review.sh <a new folder>
set -euo pipefail
OUT="${1:?a new folder}"; [[ ! -e "$OUT" ]] || { echo "$OUT is there already" >&2; exit 1; }
cd "$(dirname "${BASH_SOURCE[0]}")/.."
flutter pub get
mkdir -p "$OUT/home"
if [[ "$(uname -s)" == Darwin ]]; then
  bash scripts/build-macos-debug.sh --no-pub --target tool/next_preview.dart --dart-define=HARNESS_TEST=true
  APP="$OUT/Next Review.app"
  ditto build/macos/Build/Products/Debug/Harness.app "$APP"
  # Not the installed app's name to macOS, so none of its settings are read or written.
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier ai.autonomous.harness.next-review.$(basename "$OUT")" "$APP/Contents/Info.plist"
  for f in "$APP/Contents/Info.plist" "$APP"/Contents/Resources/*.lproj/InfoPlist.strings; do
    [[ -f "$f" ]] || continue
    plutil -convert binary1 "$f"
    plutil -replace CFBundleName -string 'Next Review' "$f"
    plutil -replace CFBundleDisplayName -string 'Next Review' "$f"
  done
  /usr/libexec/PlistBuddy -c 'Delete :CFBundleURLTypes' "$APP/Contents/Info.plist"
  codesign --force --sign - --preserve-metadata=entitlements,requirements,flags,runtime "$APP"
  RUN="$APP/Contents/MacOS/$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP/Contents/Info.plist")"
else
  flutter build linux --no-pub --debug --target tool/next_preview.dart --dart-define=HARNESS_TEST=true
  cp -R "$(dirname "$(find "$PWD/build/linux" -path '*debug/bundle/lib' -type d | head -1)")" "$OUT/bundle"
  RUN="$(find "$OUT/bundle" -maxdepth 1 -type f -perm -u+x | head -1)"
fi
echo "run it: env HOME='$OUT/home' '$RUN'"
