#!/usr/bin/env bash
# Host tests for the Harness Max firmware's pure C. Needs no arguments and no board. The Pro's compositor is compiled
# where it is, at the Max glass size; the fonts are baked from the Pro's bundled Liberation Sans into a temp directory.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$here/.." && pwd)"
pro="$(cd "$fw/../../harness-pro/firmware" && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

# -D_DEFAULT_SOURCE: glibc hides POSIX calls under a strict -std=c11; newlib and macOS do not.
# -fno-sanitize-recover=all: a sanitizer report aborts the test; by default UBSan prints it and exits 0.
cflags=(-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}"
        -fno-sanitize-recover=all -DHT_WIDTH=1920 -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12)
python3 "$pro/scripts/gen_fonts.py" --font "$pro/fonts/LiberationSans-Regular.ttf" --out "$out/pro_fonts.c"

# Stack guard: max_m0.c and max_m0_scene.c run on the render task, so their frames are capped as the Pro caps its
# render-task code (a frame over the limit overflows the task's stack on the device).
cc "${cflags[@]}" -Wframe-larger-than=4096 -I"$pro/main/display" -c -o "$out/max_m0.o" "$fw/main/app/max_m0.c"
cc "${cflags[@]}" -Wframe-larger-than=4096 -I"$pro/main/display" -I"$pro/main" -c -o "$out/max_m0_scene.o" \
   "$fw/main/app/max_m0_scene.c"

# The turn between the 1920 x 480 glass and the portrait panel, both ways the panel can be mounted. max_turn.c runs
# on the render task too, so it gets the same stack guard.
for flipped in 0 1; do
    cc "${cflags[@]}" -Wframe-larger-than=4096 -DMAX_TURN_FLIPPED="$flipped" -I"$fw/main/display" \
       -o "$out/test_max_turn_$flipped" "$here/test_max_turn.c" "$fw/main/display/max_turn.c"
    "$out/test_max_turn_$flipped"
done

# The M0 loop logic: the touch dot, the boot backlight sweep and the heartbeat line.
cc "${cflags[@]}" -I"$fw/main/app" -I"$pro/main/display" -o "$out/test_max_m0" "$here/test_max_m0.c" "$out/max_m0.o"
"$out/test_max_m0"

# The Not connected scene on the Pro's compositor.
cc "${cflags[@]}" -I"$fw/main/app" -I"$pro/main/display" -I"$pro/main" -o "$out/test_max_m0_scene" \
   "$here/test_max_m0_scene.c" "$out/max_m0_scene.o" "$pro/main/display/terminal.c" \
   "$pro/main/display/pro_canvas.c" "$pro/main/pod/pod_draw.c" "$out/pro_fonts.c"
"$out/test_max_m0_scene"

# The coprocessor hold and the board lines, on the Pro's host_esp stubs.
cc "${cflags[@]}" -DHOST_ESP_LOG_HOOK -I"$fw/main/board" -I"$pro/test/host_esp" -o "$out/test_board_max" \
   "$here/test_board_max.c" "$fw/main/board/board_max.c"
"$out/test_board_max"
