#!/usr/bin/env bash
# Flash the Harness Pro (board PCB_LCD_ESP32P4_V3, ESP32-P4 rev v3.2, MAC e8:f6:0a:ef:2f:ce) over its USB port.
#
#   scripts/flash.sh [--build-dir DIR]     (default: build)
#
# The daemon holds the port, so it is stopped for the flash and started again afterwards, and the flasher
# flag tells it the port is busy on purpose. The chip and MAC are checked first: a different unit or
# silicon revision gets exit status 2 and nothing is written.
# Another Harness board on the same USB hub gets exit status 3 before the daemon is stopped (one board per hub, #5086).
set -u

BUILD_DIR=build
while [ $# -gt 0 ]; do
    case "$1" in
        --build-dir) BUILD_DIR="${2:?--build-dir needs a directory}"; shift 2 ;;
        *) echo "usage: $0 [--build-dir DIR]" >&2; exit 64 ;;
    esac
done

PORT=${FLASH_PORT:-/dev/cu.usbmodem21101}   # another unit: FLASH_PORT=/dev/cu.usbmodemXXXX scripts/flash.sh
FLAG="$HOME/.harness/flasher/flashing"
WANT_CHIP="ESP32-P4 (revision v3.2)"
WANT_MACS="e8:f6:0a:ef:2f:ce"   # the V3 units; a new one is added here after its chip-id is read (an IP5306 unit never: this image breaks its mic and button)

cd "$(dirname "$0")/.." || exit 1
APP=$(ls "$BUILD_DIR"/harness_pro.bin 2>/dev/null | head -n 1)
for f in "$BUILD_DIR/bootloader/bootloader.bin" "$BUILD_DIR/partition_table/partition-table.bin" \
         "$BUILD_DIR/ota_data_initial.bin" "$APP"; do
    if [ -z "$f" ] || [ ! -f "$f" ]; then
        echo "missing build output: ${f:-$BUILD_DIR/harness_pro.bin} (build first)" >&2
        exit 1
    fi
done

# The esptool Harness's flasher picks for this machine and pins (#5111): an Apple Silicon Mac gets the arm64 build, so
# it runs without Rosetta. Resolved with the other things this script needs, before it looks at the boards and stops the
# daemon, so a failed install leaves the daemon running and the port untouched.
ESPTOOL=$(bash ../../../website/src/app/flash-circle.sh/flash-circle.sh --esptool-path) || {
    echo "error: no esptool for this Mac ($(uname -s)-$(uname -m)): Harness's flasher could not install its pinned" \
         "esptool (the reason is above). Connect to the network once and re-run." >&2
    exit 1
}

# Checked before anything stops or writes. The script names each board on stdout (exit 1) or says why it cannot read
# the USB device list on stderr (exit 2). An uncaught error exits 1 too, naming no board: a failed check, not a refusal.
neighbours=$(python3 -I scripts/usb_neighbours.py --port "$PORT"); rc=$?
if [ "$rc" -eq 1 ] && [ -n "$neighbours" ]; then
    echo "refusing to flash: another Harness board shares this USB hub: ${neighbours//$'\n'/; }. Unplug it first: one board per hub while flashing." >&2
    exit 3
elif [ "$rc" -ne 0 ]; then
    exit 1
fi

mkdir -p "$(dirname "$FLAG")"
date +%s > "$FLAG"

status=0
finish() {
    rm -f "$FLAG"
    harness start
    exit "$status"
}

harness stop

info=$("$ESPTOOL" --port "$PORT" chip-id 2>&1)
echo "$info"
mac=$(printf '%s\n' "$info" | tr '[:upper:]' '[:lower:]' | grep -o 'mac: *[0-9a-f:]*' | head -n 1 | sed 's/mac: *//')
if ! printf '%s\n' "$info" | grep -qF "$WANT_CHIP" || ! printf ' %s ' "$WANT_MACS" | grep -qF " ${mac:-none} "; then
    echo "refusing to flash: expected $WANT_CHIP with a MAC in [$WANT_MACS], got MAC '${mac:-none}'" >&2
    status=2
    finish
fi

"$ESPTOOL" --chip esp32p4 --port "$PORT" -b 921600 write-flash \
    --flash-mode dio --flash-freq 80m --flash-size 16MB \
    0x2000 "$BUILD_DIR/bootloader/bootloader.bin" \
    0x8000 "$BUILD_DIR/partition_table/partition-table.bin" \
    0xf000 "$BUILD_DIR/ota_data_initial.bin" \
    0x20000 "$APP"
status=$?
finish
