#!/usr/bin/env bash
# What chief-try.sh refuses, and how chief-leave.sh writes a Pro, with no board, network, Harness or esptool: each is a
# fake that logs what it was asked, under a temp HOME. macOS alone, as the scripts are. The whole install, with a real
# daemon and a Pro on a fake cable, is cli/e2e/chiefInstall.e2e.ts.
set -u
cd "$(dirname "$0")" || exit 1
FIRMWARE=../firmware
FLASHER=../../../website/src/app/flash-circle.sh/flash-circle.sh
fail=0
T="$(cd -P "$(mktemp -d)" && pwd)"; trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/home/.local/bin" "$T/home/.harness/cli/data" "$T/home/.config/harness"
KEY="$T/home/.config/harness/pro-relay.key"

# The Mac: Harness signed in, with what FAKE_PROS says on its cable; Claude Code, npm and Apple's tools there.
cat > "$T/home/.local/bin/harness" <<'SH'
#!/bin/sh
echo "harness $*" >> "$LOG"
case "$1" in
    auth) echo '{"loggedIn":true,"machineId":"m1"}' ;;
    hardware) echo '{"hosts":[{"machineId":"m2","status":{"attached":true,"board":"pro","mac":"FF:FF:FF:FF:FF:FF","fw":"0.1.9"}},{"machineId":"m1","status":{"attached":true,"devices":['"$FAKE_PROS"']}}]}' ;;
    version) echo 0.8.5 ;;
esac
SH
touch "$T/home/.harness/cli/cli.js"
for tool in claude npm; do printf '#!/bin/sh\nexit 0\n' > "$T/bin/$tool"; done
printf '#!/bin/sh\ncat "%s/$IOREG"\n' "$PWD/$FIRMWARE/test/fixtures/usb" > "$T/bin/ioreg"
# esptool as the flasher keeps it: its archive is held to the vendor's pin, which this shasum reports for the fake one.
build=macos-arm64; [ "$(uname -m)" = arm64 ] || build=macos-amd64
mkdir -p "$T/src/esptool-$build" "$T/cache"
cat > "$T/src/esptool-$build/esptool" <<'SH'
#!/bin/sh
case "$*" in *chip-id*) echo "Chip is $FAKE_CHIP"; echo "MAC: $FAKE_MAC" ;; esac
echo "esptool $*" >> "$LOG"
SH
chmod +x "$T/bin/"* "$T/home/.local/bin/harness" "$T/src/esptool-$build/esptool"
tar -czf "$T/cache/esptool-v5.3.1-$build.tar.gz" -C "$T/src" "esptool-$build"
REAL_SHASUM="$(command -v shasum)"
printf '%s %s\n' "$("$REAL_SHASUM" -a 256 "$T/cache/esptool-v5.3.1-$build.tar.gz" | awk '{print $1}')" \
    "$(sed -n "s/.*esptool-v5\.3\.1-$build\.tar\.gz) *echo \([0-9a-f]\{64\}\).*/\1/p" "$FLASHER")" > "$T/pins"
printf '#!/bin/sh\n"%s" "$@" | awk '"'"'NR == FNR { pin[$1] = $2; next } $1 in pin { $1 = pin[$1] } { print }'"'"' "%s/pins" -\n' "$REAL_SHASUM" "$T" > "$T/bin/shasum"
chmod +x "$T/bin/shasum"

# app FILE VERSION [WORDS] [PROJECT] [CHIP]: an app image that says what it is, an ESP32-P4's (18) Harness Pro app.
app() {
    python3 -I - "$1" "$2" "${3:-}" "${4:-harness_pro}" "${5:-18}" <<'PY'
import sys
b = bytearray(0x200)
b[0], b[12] = 0xE9, int(sys.argv[5])
b[0x20:0x24] = bytes.fromhex("3254cdab")
for at, text in ((0x30, sys.argv[2]), (0x50, sys.argv[4]), (0x100, sys.argv[3])): b[at:at + len(text)] = text.encode()
open(sys.argv[1], "wb").write(b)
PY
}
app "$T/release.bin" 0.1.63
app "$T/chief.bin" 0.1.6401 chief.say
app "$T/other.bin" 0.1.6401
app "$T/old.bin" 0.1.62 chief.say
app "$T/dial.bin" 0.1.6401 chief.say harness_dial 9
app "$T/max.bin" 0.1.6401 chief.say harness_max
app "$T/dev.bin" 0.0.99-pod chief.say
published() { printf '{"harness-pro":{"version":"0.1.63","url":"file://%s","sha256":"%s","size":%s}}' "$T/release.bin" "${1:-$("$REAL_SHASUM" -a 256 "$T/release.bin" | awk '{print $1}')}" 512 > "$T/metadata.json"; }

unset ADAPTER_CLI_DIR ADAPTER_DATA_DIR HARNESS_BIN_DIR ESPTOOL_VERSION GCS_BUCKET GCS_PUBLIC_BASE_URL
export HOME="$T/home" PATH="$T/bin:/usr/bin:/bin:/usr/sbin:/sbin" LOG="$T/log" HARNESS_FLASHER_CACHE="$T/cache" \
    FLASHER_BASE=http://127.0.0.1:9 ESPTOOL_RELEASE_BASE=http://127.0.0.1:9 CABLE_FW_MANIFEST_URL="file://$T/metadata.json" \
    FLASH_PORT=/dev/cu.usbmodem31101 IOREG=pro_alone.plist FAKE_CHIP="ESP32-P4 (revision v3.2)" FAKE_MAC=aa:bb:cc:00:00:01
pro() { printf '{"attached":true,"board":"pro","mac":"AA:BB:CC:00:00:0%s","fw":"%s"}' "$1" "$2"; }
GOOD='{"key":"zzzzzzzzzzzzzzzzzzzzzzzz","url":"https://relay.example"}'
key() { printf '%s' "$1" > "$KEY"; chmod "$2" "$KEY"; }

# check NAME WANTED_CODE WANTED_WORDS SCRIPT ARGS...: runs it on a fresh log. No case leaves the flasher's flag behind.
check() {
    local name="$1" code="$2" words="$3" out rc; shift 3
    rm -f "$LOG"; touch "$LOG"
    out="$(/bin/bash "$@" 2>&1)"; rc=$?
    if [ "$rc" -eq "$code" ] && printf '%s' "$out" | grep -qF "$words" && [ ! -e "$T/cache/flashing" ]; then echo "ok   $name"
    else echo "FAIL $name: exit $rc: $out"; fail=1; fi
}
# did NAME LINES: what was asked of Harness and esptool, reading apart.
did() {
    local got; got="$(grep -vE '^harness (auth|hardware|version)' "$LOG" | sed "s#$T/home/.*app.bin#APP#; s# [^ ]*/app\.bin# APP#")"
    [ "$got" = "$2" ] && echo "ok   $1" || { echo "FAIL $1: $got"; fail=1; }
}
untouched() { did "$1: nothing was touched" ""; }

published
export FAKE_PROS="$(pro 1 0.1.63)"
TRY="chief-try.sh --firmware $T/chief.bin"
check "no key of their own" 1 "refused: you have no ~/.config/harness/pro-relay.key" $TRY; untouched "no key"
key '' 600; check "an empty key file" 1 'does not read {"key"' $TRY
key '{"key":"zzzzzzzzzzzzzzzzzzzzzzzz","url":"http://relay.example"}' 600; check "a relay with no TLS" 1 'does not read {"key"' $TRY
key "$GOOD" 644; check "a key others can read" 1 "refused: others can read your key" $TRY; untouched "a readable key"
key "$GOOD" 600
check "no such image" 1 "refused: no such file" chief-try.sh --firmware "$T/none.bin"
for other in dial max dev; do check "the $other image" 1 "refused: $other.bin is no Harness Pro update" chief-try.sh --firmware "$T/$other.bin"; done
check "a file that is no image" 1 "is no Harness Pro update" chief-try.sh --firmware chief-try.sh
check "an image with no Chief" 1 "refused: other.bin has no Chief of this version" chief-try.sh --firmware "$T/other.bin"
check "an image older than the Pro's" 1 "refused: your Pro runs 0.1.63, which 0.1.62 would not replace" chief-try.sh --firmware "$T/old.bin"
FAKE_PROS= check "no Pro on the cable" 1 "refused: Harness sees no Harness Pro" $TRY
FAKE_PROS="$(pro 1 0.1.63),$(pro 2 0.1.63)" check "two Pros" 1 "refused: two Harness Pros are plugged in" $TRY; untouched "two Pros"
mkdir -p "$HOME/Library/LaunchAgents"; touch "$HOME/Library/LaunchAgents/ai.autonomous.harness.harnessd.plist"
check "Harness run by launchd" 1 "refused: Harness runs as a service here" $TRY; untouched "launchd"
rm -r "$HOME/Library"
check "no arguments" 64 "chief-try.sh --firmware harness_pro.bin" chief-try.sh

WROTE="harness stop
esptool --port /dev/cu.usbmodem31101 chip-id
esptool --chip esp32p4 --port /dev/cu.usbmodem31101 erase-region 0xf000 0x2000
esptool --chip esp32p4 --port /dev/cu.usbmodem31101 -b 921600 write-flash --flash-mode dio --flash-freq 80m --flash-size 16MB 0x20000 APP
harness update --force
harness start"
LOOKED="harness stop
esptool --port /dev/cu.usbmodem31101 chip-id
harness start"
export FAKE_PROS="$(pro 1 0.1.6401)"
check "a Pro on a test image" 0 "You are back on the release" chief-leave.sh; did "it is written with Harness stopped, then Harness goes back" "$WROTE"
printf 'aa:bb:cc:00:00:01\n' > "$HOME/.harness/chief-pro"
FAKE_PROS= check "a Pro that cannot greet Harness, tried before" 0 "You are back on the release" chief-leave.sh; did "it is known by its MAC" "$WROTE"
FAKE_PROS= check "no Pro, none tried" 1 "refused: Harness sees no Harness Pro" chief-leave.sh; untouched "no Pro"
FAKE_MAC=aa:bb:cc:00:00:09 check "another board on the port" 2 "refused: your Pro is on no USB port" chief-leave.sh; did "another board is not written" "$LOOKED"
FAKE_CHIP="ESP32-P4 (revision v1.0)" check "another chip" 2 "refused: your Pro's chip is not" chief-leave.sh; did "another chip is not written" "$LOOKED"
IOREG=hub_5086.plist check "a dial on the same hub" 3 "may share the Pro's USB hub" chief-leave.sh; did "with a dial on its hub it is not written" "$LOOKED"
FAKE_PROS="$(pro 1 0.1.63)" check "a Pro on a release" 0 "Your Pro runs a release already: 0.1.63." chief-leave.sh
did "only Harness goes back" "harness stop
harness update --force
harness start"
published 00; check "a release that did not arrive whole" 1 "refused: the released firmware did not arrive whole" chief-leave.sh; untouched "a broken download"
rm "$T/metadata.json"; check "no network" 1 "refused: the released firmware's list could not be read" chief-leave.sh; untouched "no network"
exit $fail
