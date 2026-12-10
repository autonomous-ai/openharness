#!/usr/bin/env bash
# flash.sh's checks before it writes, offline: a fake ioreg prints a recorded USB device list (fixtures/usb), and a fake
# harness and esptool log their arguments, under a temp HOME. No board, daemon or real esptool is touched.
set -u
cd "$(dirname "$0")/.." || exit 1
S=scripts/flash.sh
fail=0
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT

mkdir -p "$T/bin" "$T/home" "$T/build/bootloader" "$T/build/partition_table"
for f in bootloader/bootloader.bin partition_table/partition-table.bin ota_data_initial.bin harness_pro.bin; do
    printf 'x' > "$T/build/$f"
done
printf '#!/bin/sh\ncat "$IOREG_FIXTURE"\n' > "$T/bin/ioreg"
printf '#!/bin/sh\necho "$*" >> "%s/harness.log"\n' "$T" > "$T/bin/harness"
# The fake esptool reads a unit that is not one of flash.sh's: the run ends at exit 2 before any write.
ESPTOOL_DIR="$T/home/.harness/flasher/esptool-v5.3.1-macos-amd64/esptool-macos-amd64"
mkdir -p "$ESPTOOL_DIR"
printf '#!/bin/sh\necho "$*" >> "%s/esptool.log"\necho "Chip is ESP32-P4 (revision v3.2)"\necho "MAC: 00:00:00:00:00:01"\n' \
    "$T" > "$ESPTOOL_DIR/esptool"
chmod +x "$T/bin/ioreg" "$T/bin/harness" "$ESPTOOL_DIR/esptool"
export PATH="$T/bin:$PATH" HOME="$T/home" FLASH_PORT=/dev/cu.usbmodem31101

pass() { echo "ok   $1"; }
flunk() { echo "FAIL $1: $2"; fail=1; }

# flash LIST: runs flash.sh against the USB device list LIST, with fresh logs; sets out and rc.
USB="$PWD/test/fixtures/usb"
flash() {
    rm -f "$T/harness.log" "$T/esptool.log"
    out="$(IOREG_FIXTURE="$1" bash "$S" --build-dir "$T/build" 2>&1)"; rc=$?
}

# 1. #5086: the dial (31301) and the Max (31401) share the Pro's hub. Exit 3 naming both; the daemon is never stopped
# (harness never runs), esptool never runs and the flasher flag is never set.
flash "$USB/hub_5086.plist"
if [ "$rc" -eq 3 ] && printf '%s' "$out" | grep -qF "refusing to flash: another Harness board shares this USB hub:" \
    && printf '%s' "$out" | grep -qF "/dev/cu.usbmodem31401" && printf '%s' "$out" | grep -qF "/dev/cu.usbmodem31301" \
    && printf '%s' "$out" | grep -qF "Unplug it first: one board per hub while flashing."
then pass "5086 layout refuses with exit 3 naming the dial and the Max"
else flunk "5086 layout refuses with exit 3 naming the dial and the Max" "rc=$rc: $out"; fi
if [ ! -e "$T/harness.log" ] && [ ! -e "$T/esptool.log" ] && [ ! -e "$HOME/.harness/flasher/flashing" ]
then pass "5086 layout: no harness stop, no esptool, no flasher flag"
else flunk "5086 layout: no harness stop, no esptool, no flasher flag" \
    "harness: $(cat "$T/harness.log" 2>/dev/null); esptool: $(cat "$T/esptool.log" 2>/dev/null)"; fi

# 2. The Pro alone on its hub: the check passes, the daemon stops, chip-id reads the fake's MAC and the run ends at
# exit 2 (wrong unit), unchanged, with the daemon started again and nothing written.
flash "$USB/pro_alone.plist"
if [ "$rc" -eq 2 ] && printf '%s' "$out" | grep -qF "refusing to flash: expected" \
    && [ "$(cat "$T/esptool.log" 2>/dev/null)" = "--port /dev/cu.usbmodem31101 chip-id" ] \
    && [ "$(tr '\n' ' ' 2>/dev/null < "$T/harness.log")" = "stop start " ]
then pass "pro alone reaches chip-id and ends at exit 2"
else flunk "pro alone reaches chip-id and ends at exit 2" \
    "rc=$rc: $out; harness: $(cat "$T/harness.log" 2>/dev/null); esptool: $(cat "$T/esptool.log" 2>/dev/null)"; fi

# 3. Boards under other hubs do not stop the flash.
flash "$USB/other_hubs.plist"
if [ "$rc" -eq 2 ] && [ -e "$T/esptool.log" ]; then pass "boards under other hubs reach chip-id"
else flunk "boards under other hubs reach chip-id" "rc=$rc: $out"; fi

# 4. The check cannot run: a list that is no plist (exit 2), or one it fails on with an uncaught error (exit 1, no board
# named). Neither names a board: exit 1, no refusal naming one, and the daemon is never stopped.
printf 'not a plist' > "$T/garbled.plist"
cat > "$T/crash.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>IORegistryEntryChildren</key><array><string>x</string></array></dict></plist>
PLIST
for list in garbled crash; do
    flash "$T/$list.plist"
    if [ "$rc" -eq 1 ] && ! printf '%s' "$out" | grep -qF "another Harness board" && [ ! -e "$T/harness.log" ] \
        && [ ! -e "$T/esptool.log" ] && [ ! -e "$HOME/.harness/flasher/flashing" ]
    then pass "$list list: exit 1 naming no board, no harness stop"
    else flunk "$list list: exit 1 naming no board, no harness stop" "rc=$rc: $out"; fi
done

exit $fail
