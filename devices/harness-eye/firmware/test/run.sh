#!/usr/bin/env bash
# Host tests for the Harness Eye firmware's pure C (main/core) and its generators. Needs no board.
#
#   IDF_PATH=$HOME/esp/esp-idf-5.5.4 bash devices/harness-eye/firmware/test/run.sh
#
# cJSON comes from the ESP-IDF checkout at $IDF_PATH (CI has the sparse one). python3 needs Pillow: the Eye's faces
# are baked here by the Pro's gen_fonts.py, and the art and font tests read them.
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
# The Eye's faces from the Pro's text font, as the Pro bakes its own: a build artifact, never committed.
python3 "$pro/scripts/gen_fonts.py" --eye --out "$out/eye_fonts.c"

# -D_DEFAULT_SOURCE: glibc hides POSIX calls under a strict -std=c11; newlib and macOS do not.
# -fno-sanitize-recover=all: a sanitizer report aborts the test; by default UBSan prints it and exits 0.
# The Eye's glass (412 x 412) and the SPD2010's 4-column writes, for the Pro's compositor sources.
cflags=(-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}"
        -fno-sanitize-recover=all -DHT_WIDTH=412 -DHT_HEIGHT=412 -DPRO_X_ALIGN=4
        -I"$fw/main" -I"$dial/main" -I"$pro/main" -I"$pro/main/display" -I"$pro/test/host_esp" -I"$cjson")
# Every Eye object is stack-capped: a frame over 2 KB would overflow a device task's stack.
shopt -s nullglob
objs=()
for src in "$fw"/main/core/*.c "$fw"/main/screens/*.c "$dial/main/cable_json_guard.c" "$dial/main/hello_pace.c" \
           "$dial/main/cable_frame.c"; do
    o="$out/$(basename "$src" .c).o"
    cc "${cflags[@]}" -Wframe-larger-than=2048 -c -o "$o" "$src"
    objs+=("$o")
done
# The Pro's compositor and the baked faces with no cap, as the Pro's run.sh builds them: they are the Pro's code, and
# ht_pro_width's 4 KB measuring buffer is over the Eye's cap by design.
for src in "$pro/main/display/terminal.c" "$pro/main/display/pro_canvas.c" "$pro/main/pod/pod_draw.c" "$out/eye_fonts.c"; do
    o="$out/$(basename "$src" .c).o"
    cc "${cflags[@]}" -c -o "$o" "$src"
    objs+=("$o")
done
cc -std=c11 -D_DEFAULT_SOURCE -w -O1 -g -c -o "$out/cJSON.o" "$cjson/cJSON.c"
objs+=("$out/cJSON.o")

# The dial's frame vectors: CI's firmware-checks runs only the dial's Python tests, so they run here.
cc "${cflags[@]}" -o "$out/test_cable_frame" "$dial/test/test_cable_frame.c" "$out/cable_frame.o"
"$out/test_cable_frame" "$dial/test/vectors/cable_frame.txt"

for t in "$here"/test_*.c; do
    name="$(basename "$t" .c)"
    [[ "$name" == test_eye_board_boot ]] && continue
    cc "${cflags[@]}" -o "$out/$name" "$t" "${objs[@]}"
    "$out/$name" "$here/vectors/eye_wire.txt"
done
# The board's safe boot alone, over the recording stand-ins of its drivers (host_esp/, ahead of the Pro's).
cc -I"$here/host_esp" "${cflags[@]}" -Wframe-larger-than=2048 -o "$out/test_eye_board_boot" \
   "$here/test_eye_board_boot.c" "$fw/main/board/eye_board_boot.c"
"$out/test_eye_board_boot"
for t in "$here"/test_*.py; do
    python3 -I "$t"
done
