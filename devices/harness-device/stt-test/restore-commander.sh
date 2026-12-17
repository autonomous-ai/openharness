#!/usr/bin/env bash
# Put the round dial ...D8:68 back on its normal firmware (#5617), in one daemon stop:
#   1. the chip and MAC are checked (an ESP32-S3 whose MAC ends d8:68, else exit 2 and nothing written);
#   2. its own first 128 KB go back (bootloader, partition table, NVS, otadata), as flash.sh saved them, since the
#      test flash wrote its own bootloader and the released artifact carries none;
#   3. flash-circle.sh writes the released commander (--version, default 0.1.16) to ota_0 and blanks otadata.
# The daemon is started again on every way out. Tell the leader before running this (the daemon stops).
set -u

VERSION=${1:-0.1.16}
PORT=${FLASH_PORT:-/dev/cu.usbmodem31101}
FLAG="$HOME/.harness/flasher/flashing"
BACKUP="$HOME/.config/dial-stt/backup-d868-head.bin"
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
CIRCLE="$root/website/src/app/flash-circle.sh/flash-circle.sh"

[ "$(stat -f %z "$BACKUP" 2>/dev/null || echo 0)" -eq 131072 ] || { echo "no 128 KB backup at $BACKUP" >&2; exit 1; }
[ -e "$PORT" ] || { echo "no port $PORT: is the dial plugged in?" >&2; exit 1; }
ESPTOOL=$(bash "$CIRCLE" --esptool-path) || { echo "error: no esptool for this Mac" >&2; exit 1; }

mkdir -p "$(dirname "$FLAG")"
date +%s > "$FLAG"
finish() { rm -f "$FLAG"; harness start; }
trap finish EXIT
trap 'exit 130' INT TERM

harness stop
info=$("$ESPTOOL" --port "$PORT" chip-id 2>&1)
mac=$(printf '%s\n' "$info" | tr '[:upper:]' '[:lower:]' | grep -o 'mac: *[0-9a-f:]*' | head -n 1 | sed 's/mac: *//')
printf '%s\n' "$info" | grep -qF "ESP32-S3" || { echo "refusing: not an ESP32-S3 (MAC '${mac:-none}')" >&2; exit 2; }
case "$mac" in *:d8:68) ;; *) echo "refusing: expected the dial whose MAC ends d8:68, got '${mac:-none}'" >&2; exit 2 ;; esac
echo "chip ok: ESP32-S3, MAC ...d8:68"

"$ESPTOOL" --chip esp32s3 --port "$PORT" -b 921600 write-flash 0x0 "$BACKUP" || { echo "writing the 128 KB back failed" >&2; exit 1; }
bash "$CIRCLE" --version "$VERSION" --port "$PORT" --yes
