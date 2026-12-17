#!/usr/bin/env bash
# Flash the STT test image onto the one round dial it is for (#5617, test only), or put the dial back.
#
#   bash flash.sh [--build-dir DIR]     the test image (default build folder: /private/tmp/claude-501/b5617)
#   bash flash.sh --restore             the dial's first 128 KB as the first run saved them; then `harness flash`
#                                       puts the released commander back in its app slot
#
# The daemon holds the port, so it is stopped for the flash and started again on every way out, with the
# flasher flag telling it the port is busy on purpose. Keep that stop short: tell the leader before running
# this, so Diego is warned. The chip is checked first: anything but an ESP32-S3 whose MAC ends d8:68 gets
# exit status 2 and nothing is written. Another Harness board on the same USB hub gets exit status 3 before
# the daemon is stopped (one board per hub while flashing, #5086).
#
# The first run saves the dial's first 128 KB (bootloader, partition table, NVS with its pairing and settings,
# otadata) to $HOME/.config/dial-stt/backup-d868-head.bin before it writes anything: seconds, where the whole
# 16 MB took minutes with the daemon stopped. This image writes no NVS, and `harness flash` puts the released
# commander back, so those 128 KB are all a way home needs.
set -u

BUILD_DIR=/private/tmp/claude-501/b5617
RESTORE=0
while [ $# -gt 0 ]; do
    case "$1" in
        --build-dir) BUILD_DIR="${2:?--build-dir needs a directory}"; shift 2 ;;
        --restore) RESTORE=1; shift ;;
        *) echo "usage: $0 [--build-dir DIR] | --restore" >&2; exit 64 ;;
    esac
done

PORT=${FLASH_PORT:-/dev/cu.usbmodem31101}
FLAG="$HOME/.harness/flasher/flashing"
WANT_CHIP="ESP32-S3"
WANT_MAC_END="d8:68"
BACKUP="$HOME/.config/dial-stt/backup-d868-head.bin"
FLASH_BYTES=131072   # 0x20000: everything before the first app slot (partitions.csv)

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"

size_of() { stat -f %z "$1" 2>/dev/null || stat -c %s "$1" 2>/dev/null || echo 0; }

# Everything this needs is checked before it looks at the boards or stops the daemon.
args=()
if [ "$RESTORE" -eq 1 ]; then
    if [ ! -f "$BACKUP" ] || [ "$(size_of "$BACKUP")" -ne "$FLASH_BYTES" ]; then
        echo "no backup at $BACKUP: nothing to restore (harness flash puts the released commander back)" >&2
        exit 1
    fi
else
    [ -f "$BUILD_DIR/flash_args" ] || { echo "missing $BUILD_DIR/flash_args (build first)" >&2; exit 1; }
    # flash_args: the first line is the flash options, then "<offset> <file>" per image.
    opts=$(head -n 1 "$BUILD_DIR/flash_args" | sed 's/--flash_/--flash-/g')
    while read -r offset file; do
        [ -n "$offset" ] || continue
        [ -f "$BUILD_DIR/$file" ] || { echo "missing build output: $BUILD_DIR/$file" >&2; exit 1; }
        args+=("$offset" "$BUILD_DIR/$file")
    done < <(tail -n +2 "$BUILD_DIR/flash_args")
    [ "${#args[@]}" -ge 6 ] || { echo "flash_args names too few images" >&2; exit 1; }
fi

# The esptool Harness's flasher pins for this machine (#5111).
ESPTOOL=$(bash "$root/website/src/app/flash-circle.sh/flash-circle.sh" --esptool-path) || {
    echo "error: no esptool for this Mac ($(uname -s)-$(uname -m))" >&2
    exit 1
}

neighbours=$(python3 -I "$root/devices/harness-pro/firmware/scripts/usb_neighbours.py" --port "$PORT"); rc=$?
if [ "$rc" -eq 1 ] && [ -n "$neighbours" ]; then
    echo "refusing to flash: another Harness board shares this USB hub: ${neighbours//$'\n'/; }. Unplug it first." >&2
    exit 3
elif [ "$rc" -ne 0 ]; then
    exit 1
fi

mkdir -p "$(dirname "$FLAG")"
date +%s > "$FLAG"
finish() {
    rm -f "$FLAG"
    harness start
}
trap finish EXIT
trap 'exit 130' INT TERM

harness stop

info=$("$ESPTOOL" --port "$PORT" chip-id 2>&1)
echo "$info"
mac=$(printf '%s\n' "$info" | tr '[:upper:]' '[:lower:]' | grep -o 'mac: *[0-9a-f:]*' | head -n 1 | sed 's/mac: *//')
if ! printf '%s\n' "$info" | grep -qF "$WANT_CHIP"; then
    echo "refusing to flash: expected an $WANT_CHIP, got MAC '${mac:-none}'" >&2
    exit 2
fi
case "$mac" in
    *:"$WANT_MAC_END") ;;
    *) echo "refusing to flash: expected the dial whose MAC ends $WANT_MAC_END, got '${mac:-none}'" >&2; exit 2 ;;
esac

if [ "$RESTORE" -eq 1 ]; then
    "$ESPTOOL" --chip esp32s3 --port "$PORT" -b 921600 write-flash 0x0 "$BACKUP"
    exit $?
fi

if [ ! -f "$BACKUP" ]; then
    mkdir -p "$(dirname "$BACKUP")"
    part="$BACKUP.part"
    rm -f "$part"
    echo ">> saving the dial's first 128 KB to $BACKUP (first run only)"
    # Without the stub: its fast read stops part way over the dial's native USB ("Serial data stream stopped").
    ok=0
    for try in 1 2 3; do
        rm -f "$part"
        if "$ESPTOOL" --chip esp32s3 --port "$PORT" --no-stub read-flash 0 "$FLASH_BYTES" "$part" >/dev/null 2>&1 \
            && [ "$(size_of "$part")" -eq "$FLASH_BYTES" ]; then ok=1; break; fi
        echo "   backup try $try failed" >&2
    done
    [ "$ok" -eq 1 ] || { rm -f "$part"; echo "backup failed: nothing written to the dial" >&2; exit 1; }
    chmod 600 "$part"
    mv "$part" "$BACKUP"
fi

# shellcheck disable=SC2086  # opts is the flash options, one word each
"$ESPTOOL" --chip esp32s3 --port "$PORT" -b 921600 write-flash $opts "${args[@]}"
