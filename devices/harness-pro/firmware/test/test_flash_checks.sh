#!/usr/bin/env bash
# flash.sh's checks before it writes, offline: a fake ioreg prints a recorded USB device list (fixtures/usb), a fake
# uname names the machine, and a fake harness and esptool log their arguments, under a temp HOME. The esptool is the
# one Harness's flasher picks for the machine (flash-circle.sh --esptool-path, #5111), from a temp cache; its mirror
# and release are an unreachable local port, so a cache miss fails at once. No board, daemon, network or real esptool
# is touched.
set -u
cd "$(dirname "$0")/.." || exit 1
S=scripts/flash.sh
FLASHER=../../../website/src/app/flash-circle.sh/flash-circle.sh
fail=0
# Physical (cd -P): the flasher prints its esptool's path with symlinks resolved, and macOS's temp folder is one.
T="$(cd -P "$(mktemp -d)" && pwd)"; trap 'rm -rf "$T"' EXIT

mkdir -p "$T/bin" "$T/home" "$T/build/bootloader" "$T/build/partition_table"
for f in bootloader/bootloader.bin partition_table/partition-table.bin ota_data_initial.bin harness_pro.bin; do
    printf 'x' > "$T/build/$f"
done
printf '#!/bin/sh\ncat "$IOREG_FIXTURE"\n' > "$T/bin/ioreg"
printf '#!/bin/sh\necho "$*" >> "%s/harness.log"\n' "$T" > "$T/bin/harness"
# The machine: an Apple Silicon Mac unless a case says otherwise. Anything but -s and -m is the real uname's.
printf '#!/bin/sh\ncase "$*" in -s) echo "$FAKE_OS" ;; -m) echo "$FAKE_ARCH" ;; *) exec /usr/bin/uname "$@" ;; esac\n' \
    > "$T/bin/uname"
# One fake esptool per build the flasher can pick, each logging which it is. It reads a unit that is not one of
# flash.sh's: the run ends at exit 2 before any write. Each is cached as the flasher keeps it, as the vendor's archive,
# which the flasher checks against its pin and unpacks afresh on every run (#5167). No archive made here has the
# vendor's sha256, so the shasum on PATH reports each build's pin for its own archive, and every other file's real one.
REAL_SHASUM="$(command -v shasum)"
for build in macos-arm64 macos-amd64 linux-aarch64; do
    mkdir -p "$T/tarsrc-$build/esptool-$build" "$T/cache"
    printf '#!/bin/sh\necho "%s $*" >> "%s/esptool.log"\necho "Chip is ESP32-P4 (revision v3.2)"\necho "MAC: 00:00:00:00:00:01"\n' \
        "$build" "$T" > "$T/tarsrc-$build/esptool-$build/esptool"
    chmod +x "$T/tarsrc-$build/esptool-$build/esptool"
    tar -czf "$T/cache/esptool-v5.3.1-$build.tar.gz" -C "$T/tarsrc-$build" "esptool-$build"
    printf '%s %s\n' "$("$REAL_SHASUM" -a 256 "$T/cache/esptool-v5.3.1-$build.tar.gz" | awk '{print $1}')" \
        "$(sed -n "s/.*esptool-v5\.3\.1-$build\.tar\.gz) *echo \([0-9a-f]\{64\}\).*/\1/p" "$FLASHER")" >> "$T/pins"
done
cat > "$T/bin/shasum" <<SH
#!/bin/sh
"$REAL_SHASUM" "\$@" | awk 'NR == FNR { pin[\$1] = \$2; next } \$1 in pin { \$1 = pin[\$1] } { print }' "$T/pins" -
SH
# An ESPTOOL a shell happens to export: never run.
printf '#!/bin/sh\necho "$*" >> "%s/exported.log"\n' "$T" > "$T/bin/exported-esptool"
mkdir "$T/empty"
chmod +x "$T/bin/ioreg" "$T/bin/harness" "$T/bin/uname" "$T/bin/exported-esptool" "$T/bin/shasum"
unset ESPTOOL_VERSION GCS_BUCKET GCS_PUBLIC_BASE_URL FLASHER_BASE   # a maintainer's shell may export them
export PATH="$T/bin:$PATH" HOME="$T/home" FLASH_PORT=/dev/cu.usbmodem31101 FAKE_OS=Darwin FAKE_ARCH=arm64 \
    HARNESS_FLASHER_CACHE="$T/cache" FLASHER_BASE=http://127.0.0.1:9 ESPTOOL_RELEASE_BASE=http://127.0.0.1:9

pass() { echo "ok   $1"; }
flunk() { echo "FAIL $1: $2"; fail=1; }

# 0. The flasher's --esptool-path prints, alone on stdout, the build for the machine from the cache, and runs nothing.
# With an empty cache and no network it fails with the reason on stderr and prints nothing.
for row in "Darwin arm64 macos-arm64" "Darwin x86_64 macos-amd64" "Linux aarch64 linux-aarch64"; do
    read -r os arch build <<<"$row"
    rm -f "$T/esptool.log"
    got="$(FAKE_OS="$os" FAKE_ARCH="$arch" bash "$FLASHER" --esptool-path 2>"$T/stderr")"; rc=$?
    want="$T/cache/esptool-v5.3.1-$build/esptool-$build/esptool"
    if [ "$rc" -eq 0 ] && [ "$got" = "$want" ] && [ ! -e "$T/esptool.log" ]; then pass "--esptool-path on $os $arch: $build"
    else flunk "--esptool-path on $os $arch: $build" "rc=$rc, got '$got', want '$want': $(cat "$T/stderr")"; fi
done
got="$(HARNESS_FLASHER_CACHE="$T/empty" bash "$FLASHER" --esptool-path 2>"$T/stderr")"; rc=$?
if [ "$rc" -ne 0 ] && [ -z "$got" ] \
    && grep -qF "error: no esptool for this machine (esptool-v5.3.1-macos-arm64)" "$T/stderr"
then pass "--esptool-path with an empty cache and no network fails with the reason"
else flunk "--esptool-path with an empty cache and no network fails with the reason" \
    "rc=$rc, stdout '$got': $(cat "$T/stderr")"; fi

# 0b. The pin wins over the mirror. A mirror (a folder, over file://) serves for 5.3.1 and for 9.9.9 a tarball that is
# not the vendor's, with its own .sha256 matching it. 5.3.1 is refused on the pin; 9.9.9 has no pin and is refused
# outright. Either way nothing is printed on stdout and nothing lands in the cache.
mkdir -p "$T/tarsrc/esptool-macos-arm64"
printf '#!/bin/sh\necho mirror\n' > "$T/tarsrc/esptool-macos-arm64/esptool"
chmod +x "$T/tarsrc/esptool-macos-arm64/esptool"
for ver in 5.3.1 9.9.9; do
    d="$T/mirror/esptool/$ver"; mkdir -p "$d" "$T/cache-$ver"
    tar -czf "$d/esptool-v$ver-macos-arm64.tar.gz" -C "$T/tarsrc" esptool-macos-arm64
    shasum -a 256 "$d/esptool-v$ver-macos-arm64.tar.gz" | awk '{print $1}' > "$d/esptool-v$ver-macos-arm64.tar.gz.sha256"
done
for row in "5.3.1|error: no esptool for this machine (esptool-v5.3.1-macos-arm64)" \
           "9.9.9|error: esptool 9.9.9 has no pinned sha256"; do
    ver="${row%%|*}"; want="${row#*|}"
    got="$(ESPTOOL_VERSION="$ver" FLASHER_BASE="file://$T/mirror" HARNESS_FLASHER_CACHE="$T/cache-$ver" \
        bash "$FLASHER" --esptool-path 2>"$T/stderr")"; rc=$?
    if [ "$rc" -ne 0 ] && [ -z "$got" ] && grep -qF "$want" "$T/stderr" \
        && [ -z "$(find "$T/cache-$ver" -name esptool 2>/dev/null)" ]
    then pass "--esptool-path refuses the mirror's own sha256 for esptool $ver"
    else flunk "--esptool-path refuses the mirror's own sha256 for esptool $ver" \
        "rc=$rc, stdout '$got': $(cat "$T/stderr")"; fi
done

# flash LIST: runs flash.sh against the USB device list LIST, with fresh logs; sets out and rc.
USB="$PWD/test/fixtures/usb"
flash() {
    rm -f "$T/harness.log" "$T/esptool.log" "$T/exported.log"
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

# 2. The Pro alone on its hub: the check passes, the daemon stops, chip-id reads the fake's MAC with the Apple Silicon
# build (#5111: never the Intel one) and the run ends at exit 2 (wrong unit), unchanged, with the daemon started again
# and nothing written. An ESPTOOL the shell exports is not run.
ESPTOOL="$T/bin/exported-esptool" flash "$USB/pro_alone.plist"
if [ "$rc" -eq 2 ] && printf '%s' "$out" | grep -qF "refusing to flash: expected" \
    && [ "$(cat "$T/esptool.log" 2>/dev/null)" = "macos-arm64 --port /dev/cu.usbmodem31101 chip-id" ] \
    && [ "$(tr '\n' ' ' 2>/dev/null < "$T/harness.log")" = "stop start " ] && [ ! -e "$T/exported.log" ]
then pass "pro alone reaches chip-id with the arm64 esptool and ends at exit 2"
else flunk "pro alone reaches chip-id with the arm64 esptool and ends at exit 2" \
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

# 5. No esptool for this Mac (an empty cache, no network): exit 1 with the flasher's reason and then what failed, with no
# second guess at the cause, before the daemon is stopped or the flasher flag set.
HARNESS_FLASHER_CACHE="$T/empty" flash "$USB/pro_alone.plist"
if [ "$rc" -eq 1 ] && printf '%s' "$out" | grep -qxF "error: no esptool for this Mac (Darwin-arm64)" \
    && printf '%s' "$out" | grep -qF "error: no esptool for this machine (esptool-v5.3.1-macos-arm64)" \
    && [ "$(printf '%s' "$out" | grep -c "error:")" -eq 2 ] \
    && [ ! -e "$T/harness.log" ] && [ ! -e "$T/esptool.log" ] && [ ! -e "$HOME/.harness/flasher/flashing" ]
then pass "no esptool: exit 1 with the reason, no harness stop"
else flunk "no esptool: exit 1 with the reason, no harness stop" \
    "rc=$rc: $out; harness: $(cat "$T/harness.log" 2>/dev/null)"; fi

exit $fail
