#!/usr/bin/env bash
# Host tests for the Harness Eye firmware's pure C (main/core) and its generators. Needs no board.
#
#   IDF_PATH=$HOME/esp/esp-idf-5.5.4 bash devices/harness-eye/firmware/test/run.sh
#
# cJSON comes from the ESP-IDF checkout at $IDF_PATH (CI has the sparse one). python3 needs Pillow for the font
# tests that later tasks add.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$here/.." && pwd)"
devices="$(cd "$fw/../.." && pwd)"
dial="$devices/harness-device/firmware"
pro="$devices/harness-pro/firmware"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

IDF_PATH="${IDF_PATH:-$HOME/esp/esp-idf-5.5.4}"
cjson="$IDF_PATH/components/json/cJSON"
if [[ ! -f "$cjson/cJSON.c" ]]; then
    echo "run.sh: cJSON not found at $cjson (set IDF_PATH to an ESP-IDF checkout that has components/json)" >&2
    exit 1
fi

# The vectors are generated, not written: a stale file cannot pass as agreement.
python3 "$dial/scripts/gen_cable_vectors.py" --check
python3 "$fw/scripts/gen_eye_vectors.py" --check

# -D_DEFAULT_SOURCE: glibc hides POSIX calls under a strict -std=c11; newlib and macOS do not.
# -fno-sanitize-recover=all: a sanitizer report aborts the test; by default UBSan prints it and exits 0.
# The Eye's glass (412 x 412) and the SPD2010's 4-column writes, for the Pro's compositor sources later tasks add.
cflags=(-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}"
        -fno-sanitize-recover=all -DHT_WIDTH=412 -DHT_HEIGHT=412 -DPRO_X_ALIGN=4
        -I"$fw/main" -I"$dial/main" -I"$pro/main" -I"$pro/main/display" -I"$pro/test/host_esp" -I"$cjson")
# Every Eye object is stack-capped: a frame over 2 KB would overflow a device task's stack.
shopt -s nullglob
objs=()
for src in "$fw"/main/core/*.c "$dial/main/cable_json_guard.c" "$dial/main/hello_pace.c" "$dial/main/cable_frame.c"; do
    o="$out/$(basename "$src" .c).o"
    cc "${cflags[@]}" -Wframe-larger-than=2048 -c -o "$o" "$src"
    objs+=("$o")
done
cc -std=c11 -D_DEFAULT_SOURCE -w -O1 -g -c -o "$out/cJSON.o" "$cjson/cJSON.c"
objs+=("$out/cJSON.o")

# The dial's frame vectors: CI's firmware-checks runs only the dial's Python tests, so they run here.
cc "${cflags[@]}" -o "$out/test_cable_frame" "$dial/test/test_cable_frame.c" "$out/cable_frame.o"
"$out/test_cable_frame" "$dial/test/vectors/cable_frame.txt"

for t in "$here"/test_*.c; do
    name="$(basename "$t" .c)"
    cc "${cflags[@]}" -o "$out/$name" "$t" "${objs[@]}"
    "$out/$name" "$here/vectors/eye_wire.txt"
done
for t in "$here"/test_*.py; do
    python3 -I "$t"
done
