#!/usr/bin/env bash
# Put your released Harness, and your Harness Pro's released firmware, back after chief-try.sh.
#
#   devices/harness-pro/scripts/chief-leave.sh
#   devices/harness-pro/scripts/chief-leave.sh --cli-only      leave the Pro as it is
#
# The Pro's part is not an update: a test image's version is above every 0.1 release's, so Harness offers it none of them.
# The release is written over it by the rules of firmware/scripts/flash.sh: this Pro and no other by its MAC, its chip, one
# board to a USB hub. Its settings stay. Your agents keep running, and what Chief wrote stays until you delete it.
set -uo pipefail
. "$(dirname "$0")/chief-common.sh"

CLI_ONLY=0
case "$*" in "") ;; --cli-only) CLI_ONLY=1 ;; *) usage ;; esac
WANT_CHIP="ESP32-P4 (revision v3.2)"
MANIFEST="${CABLE_FW_MANIFEST_URL:-https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/esp32/ota/metadata.json}"

# The image Harness offers every Pro, as it is checked before an offer (cli/src/cable/fwPush.ts loadImage).
fetch_release() {
    local version url sha size
    read -r version url sha size <<<"$(curl -q -fsSL --max-time 20 "$MANIFEST" | python3 -I -c '
import json, sys
e = json.load(sys.stdin)["harness-pro"]
print(e["version"], e["url"], e["sha256"], e["size"])' 2>/dev/null)"
    [ -n "${size:-}" ] || { refuse "the released firmware's list could not be read: check the network"; return; }
    [ -z "$PRO_VERSION" ] || newer "$PRO_VERSION" "$version" || { say "Your Pro runs a release already: $PRO_VERSION."; WRITE=0; return; }
    curl -q -fsSL --max-time 300 -o "$WORK/app.bin" "$url" || { refuse "the released firmware could not be downloaded"; return; }
    [ "$(shasum -a 256 "$WORK/app.bin" | awk '{print $1}') $(wc -c < "$WORK/app.bin" | tr -d ' ')" = "$sha $size" ] || { refuse "the released firmware did not arrive whole: run this again"; return; }
    read_image "$WORK/app.bin"
}

# The port of the board whose MAC is PRO_MAC: PORT. Harness holds none of them by now. FLASH_PORT, as flash.sh has it.
find_port() {
    local port said
    PORT=""
    for port in ${FLASH_PORT:-/dev/cu.usbmodem*}; do
        said="$("$ESPTOOL" --port "$port" chip-id 2>&1 | tr '[:upper:]' '[:lower:]')"
        printf '%s\n' "$said" | grep -qE "mac: *$PRO_MAC" || continue
        printf '%s\n' "$said" | grep -qF "$(printf '%s' "$WANT_CHIP" | tr '[:upper:]' '[:lower:]')" || { say "refused: your Pro's chip is not $WANT_CHIP" >&2; return 1; }
        PORT="$port"; return 0
    done
    say "refused: your Pro is on no USB port of this Mac: plug it in and run this again" >&2; return 1
}

check_harness
WORK="$(mktemp -d)"; STOPPED=0; WRITE=1
finish() {
    local code=$?
    trap - EXIT
    rm -rf "$FLAG" "$WORK"
    [ "$STOPPED" -eq 0 ] || "$LAUNCHER" start >/dev/null 2>&1 || say "Harness did not start: harness start" >&2
    exit "$code"
}
trap finish EXIT
trap 'exit 130' INT TERM

[ "$CLI_ONLY" -eq 0 ] || WRITE=0
if [ "$WRITE" -eq 1 ]; then
    find_pro
    [ -n "${PRO_MAC:-}" ] || read -r PRO_MAC 2>/dev/null < "$TRIED"
    printf '%s' "${PRO_MAC:-}" | grep -qE '^([0-9a-f]{2}:){5}[0-9a-f]{2}$' || refuse "Harness sees no Harness Pro: plug it into this Mac"
    ESPTOOL="$(bash "$ROOT/website/src/app/flash-circle.sh/flash-circle.sh" --esptool-path)" || refuse "no esptool for this Mac: the reason is above"
    stop_if_refused
    fetch_release
    stop_if_refused
fi

hold_daemon
STOPPED=1
"$LAUNCHER" stop >/dev/null || { say "refused: Harness did not stop" >&2; exit 1; }
if [ "$WRITE" -eq 1 ]; then
    find_port || exit 2
    neighbours="$(python3 -I "$FIRMWARE/scripts/usb_neighbours.py" --port "$PORT")" \
        || { say "refused: another Harness board may share the Pro's USB hub: leave the Pro alone on it. ${neighbours//$'\n'/; }" >&2; exit 3; }
    # The app alone, so its settings stay. With the slot choice erased, the first slot runs: the one written here.
    "$ESPTOOL" --chip esp32p4 --port "$PORT" erase-region 0xf000 0x2000 \
        && "$ESPTOOL" --chip esp32p4 --port "$PORT" -b 921600 write-flash --flash-mode dio --flash-freq 80m --flash-size 16MB 0x20000 "$WORK/app.bin" \
        || { say "Your Pro was not written whole. Leave it plugged in and run this again." >&2; exit 1; }
    rm -f "$TRIED"
fi
"$LAUNCHER" update --force || { say "Your released Harness did not go in: curl -fsSL https://harness.autonomous.ai/cli/install.sh | bash" >&2; exit 1; }
say "You are back on the release. To forget what Chief kept: rm -r '${ADAPTER_DATA_DIR:-$CLI_DIR/data}/chief'"
