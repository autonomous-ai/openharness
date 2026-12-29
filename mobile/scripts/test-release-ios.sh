#!/usr/bin/env bash
# Tests for release-ios.sh's look for a locked screen: `bash mobile/scripts/test-release-ios.sh`
# (macOS: plutil).
#
# Each case runs the real script in a throwaway mobile/ and reads which build tools it called: none
# when Xcode's account must sign behind a locked screen, and the whole upload otherwise.
#
# Nothing here can reach Apple. The script runs with a throwaway HOME, a team that does not exist and
# a PATH of one folder: stand-ins for xcodebuild, xcrun, flutter and ioreg, and links to the few system
# tools it needs. With a stand-in missing, the command is not found; the real one never runs.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAILED=0
BIN="$WORK/bin"
RUN=""       # the folder of the last run: what it printed and the calls it made
MOBILE=""    # the throwaway mobile/ it ran in
mkdir -p "$BIN" "$WORK/tmp" "$WORK/runs"

# -- the only commands the script can find --------------------------------------------------------
for tool in /bin/{cat,ls,mkdir,rm} /usr/bin/{dirname,head,id,mktemp,plutil,sed,unzip}; do
  ln -s "$tool" "$BIN/"
done

stand_in() {   # $1 = command; its script on stdin
  cat > "$BIN/$1"
  chmod +x "$BIN/$1"
}

stand_in flutter <<'EOF'
#!/bin/bash
echo flutter >> "$RUN/calls"
EOF

# A cut of what a Mac says of who is signed in to it. An open screen has no key for the lock.
stand_in ioreg <<'EOF'
#!/bin/bash
[[ "$*" == "-n Root -d1 -a" ]] || exit 2
[[ "$SCREENS" != unknown ]] || exit 1
cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>IOConsoleUsers</key>
  <array>
PLIST
for screen in $SCREENS; do
  user="$(id -u)"
  [[ "$screen" == my-* ]] || user=$((user + 1))
  echo "    <dict>"
  [[ "$screen" != *-locked ]] || echo "      <key>CGSSessionScreenIsLocked</key><true/>"
  echo "      <key>kCGSSessionUserIDKey</key><integer>$user</integer>"
  echo "      <key>kCGSSessionUserNameKey</key><string>$screen</string>"
  echo "    </dict>"
done
cat <<PLIST
  </array>
</dict>
</plist>
PLIST
EOF

stand_in xcrun <<'EOF'
#!/bin/bash
[[ "$1" == altool ]] || exit 2
echo "$2" >> "$RUN/calls"
EOF

# An archive leaves its Info.plist and an export its ipa, both empty: the script looks for them, and
# goes on without what it can't read in them. An export is written down by its destination.
stand_in xcodebuild <<'EOF'
#!/bin/bash
set -euo pipefail
action="" archive="" options="" out=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    archive | -exportArchive) action="$1" ;;
    -archivePath)        archive="$2"; shift ;;
    -exportOptionsPlist) options="$2"; shift ;;
    -exportPath)         out="$2"; shift ;;
  esac
  shift
done
if [[ "$action" == archive ]]; then
  echo archive >> "$RUN/calls"
  mkdir -p "$archive"
  : > "$archive/Info.plist"
  exit 0
fi
[[ "$action" == -exportArchive && -f "$archive/Info.plist" ]]
destination="$(plutil -extract destination raw -o - "$options")"
echo "$destination" >> "$RUN/calls"
if [[ "$destination" == export ]]; then
  mkdir -p "$out"
  : > "$out/Runner.ipa"
fi
EOF

# How the script signs in, by the home it runs in: nothing there (the account in Xcode), an App
# Store Connect key, or an app-specific password. None of them is real.
mkdir -p "$WORK/home/xcode" "$WORK/home/key/.appstoreconnect/private_keys" \
  "$WORK/home/password/.appstoreconnect"
echo "not a key" > "$WORK/home/key/.appstoreconnect/private_keys/AuthKey_TESTKEY.p8"
cat > "$WORK/home/key/.appstoreconnect/harness-release.env" <<'EOF'
export ASC_KEY_ID=TESTKEY ASC_ISSUER_ID=test-issuer
EOF
cat > "$WORK/home/password/.appstoreconnect/harness-release.env" <<'EOF'
export ASC_USERNAME=nobody@example.invalid ASC_APP_PASSWORD=not-a-password
EOF

# Set before a run, for that run only: SIGN_IN (xcode, key, password) and SCREENS (unknown, or one
# word for each person signed in to the Mac: my-open, my-locked, other-open, other-locked).
sandbox() {
  env -i HOME="$WORK/home/${SIGN_IN:-xcode}" PATH="$BIN" TMPDIR="$WORK/tmp" RUN="$RUN" \
    SCREENS="${SCREENS:-my-open}" "$@"
}

for tool in xcodebuild xcrun flutter ioreg; do
  # shellcheck disable=SC2016  # $1 is the inner shell's
  found="$(sandbox /bin/bash -c 'command -v "$1"' _ "$tool" || true)"
  if [[ "$found" != "$BIN/$tool" ]]; then
    echo "stopped before the first case: $tool is '$found', not this test's stand-in" >&2
    exit 1
  fi
done

# -- one run --------------------------------------------------------------------------------------
# The project names no entitlements: test-ios-entitlements.sh covers those.
new_mobile() {   # $1 = name
  MOBILE="$WORK/mobile-$1"
  mkdir -p "$MOBILE/scripts" "$MOBILE/ios/Runner.xcodeproj"
  cp "$HERE/release-ios.sh" "$HERE/ios-entitlements.sh" "$MOBILE/scripts/"
  echo "version: 1.0.0+3" > "$MOBILE/pubspec.yaml"
  echo "DEVELOPMENT_TEAM = TESTTEAM01;" > "$MOBILE/ios/Runner.xcodeproj/project.pbxproj"
}

run() {   # $1 = name; the rest: the script's arguments
  RUN="$WORK/runs/$1"
  shift
  mkdir "$RUN"
  : > "$RUN/calls"
  STATUS=0
  sandbox /bin/bash "$MOBILE/scripts/release-ios.sh" "$@" > "$RUN/out" 2>&1 || STATUS=$?
}

# -- what a run did -------------------------------------------------------------------------------
same() {   # $1 = name, $2 = wanted, $3 = got
  if [[ "$3" == "$2" ]]; then
    echo "ok   $1"
  else
    echo "FAIL $1: wanted '$2', got '$3'"
    FAILED=1
  fi
}

calls() {   # $1 = name, $2 = the calls wanted, in order
  same "$1" "$2" "$(tr '\n' ' ' < "$RUN/calls" | sed 's/ $//')"
}

ends() {   # $1 = name, $2 = well|badly
  if [[ "$STATUS" == 0 ]]; then same "$1" "$2" well; else same "$1" "$2" badly; fi
}

stopped_first() {   # $1 = name
  calls "$1: nothing built, nothing asked of Xcode" ""
  same "$1: says why" 1 "$(grep -cF "this Mac's screen is locked" "$RUN/out" || true)"
  ends "$1: fails" badly
}

WITH_XCODE="flutter archive export upload"
WITH_ALTOOL="flutter archive export --validate-app --upload-app"

# -- the account in Xcode -------------------------------------------------------------------------
new_mobile open
run open
calls "open: builds, then uploads" "$WITH_XCODE"
ends "open: succeeds" well
SCREENS=my-locked run locked-skip-build --skip-build
stopped_first "locked, --skip-build with an archive there"

new_mobile locked
SCREENS=my-locked run locked
stopped_first "locked"
SCREENS="other-open my-locked" run locked-beside-open
stopped_first "locked, another person's open"

# Only this person's own screen, and only a clear answer, stops it.
for screens in unknown other-locked; do
  new_mobile "$screens"
  SCREENS="$screens" run "$screens"
  calls "screen $screens: uploads" "$WITH_XCODE"
  same "screen $screens: says nothing of it" "" \
    "$(grep -iE 'ioreg|plutil|extract|screen is' "$RUN/out" || true)"
  ends "screen $screens: succeeds" well
done

# -- an app-specific password: it uploads, and only a build needs the account in Xcode ------------
new_mobile password
SCREENS=my-locked SIGN_IN=password run locked-password
stopped_first "locked, with a password"
SIGN_IN=password run password --validate-only
SCREENS=my-locked SIGN_IN=password run locked-password-skip-build --skip-build
calls "locked, with a password, --skip-build: uploads what is there" "--validate-app --upload-app"
ends "locked, with a password, --skip-build: succeeds" well

# -- a key: it signs too --------------------------------------------------------------------------
new_mobile key
SCREENS=my-locked SIGN_IN=key run locked-key
calls "locked, with a key: uploads" "$WITH_ALTOOL"
ends "locked, with a key: succeeds" well

if [[ "$FAILED" == 0 ]]; then
  echo "all passed"
else
  exit 1
fi
