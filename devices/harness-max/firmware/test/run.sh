#!/usr/bin/env bash
# Host tests for the Harness Max firmware's pure C. Needs no arguments and no board. The Pro's compositor, Pod model,
# pets and voice state machine (Talk) are compiled where they are, at the Max glass size; the fonts are baked from the
# Pro's bundled Liberation Sans and the Max's Inter faces into a temp directory.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$here/.." && pwd)"
pro="$(cd "$fw/../../harness-pro/firmware" && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

# -D_DEFAULT_SOURCE: glibc hides POSIX calls under a strict -std=c11; newlib and macOS do not.
# -fno-sanitize-recover=all: a sanitizer report aborts the test; by default UBSan prints it and exits 0.
cflags=(-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}"
        -fno-sanitize-recover=all -DHT_WIDTH=1920 -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12
        # needs.c and the card view agree on the letter (needs.h)
        -DHT_NEEDS_PITCH=48 -DHT_NEEDS_WINDOW=240 -DHT_NEEDS_WINDOW_LINE=192)
python3 "$pro/scripts/gen_fonts.py" --font "$pro/fonts/LiberationSans-Regular.ttf" --out "$out/pro_fonts.c"
python3 "$pro/scripts/gen_fonts.py" --max --out "$out/max_fonts.c"

# Stack guard: max_view.c, max_inbox_view.c and max_beat.c run on the render task, max_gesture.c on the touch task, max_feed.c on the
# render and cable_link tasks and max_talk.c on all three, so their frames are capped as the Pro caps its render-task
# code (a frame over the limit overflows the task's stack on the device). Each is compiled alone: the Pro files they
# link with have frames over the cap of their own.
cc "${cflags[@]}" -Wframe-larger-than=4096 -I"$fw/main/app" -I"$pro/main/display" -I"$pro/main" -I"$pro/main/pod" \
   -c -o "$out/max_view.o" "$fw/main/app/max_view.c"
cc "${cflags[@]}" -Wframe-larger-than=4096 -I"$fw/main/app" -I"$pro/main/display" -I"$pro/main" -I"$pro/main/pod" \
   -c -o "$out/max_inbox_view.o" "$fw/main/app/max_inbox_view.c"
cc "${cflags[@]}" -Wframe-larger-than=4096 -I"$fw/main/app" -c -o "$out/max_beat.o" "$fw/main/app/max_beat.c"
cc "${cflags[@]}" -Wframe-larger-than=4096 -I"$fw/main/app" -I"$pro/main/display" -I"$pro/main" -I"$pro/main/pod" \
   -c -o "$out/max_feed.o" "$fw/main/app/max_feed.c"
cc "${cflags[@]}" -Wframe-larger-than=4096 -I"$fw/main/app" -I"$pro/main/display" \
   -c -o "$out/max_gesture.o" "$fw/main/app/max_gesture.c"
cc "${cflags[@]}" -Wframe-larger-than=4096 -I"$fw/main/app" -I"$pro/main" -I"$pro/main/pod" \
   -c -o "$out/max_talk.o" "$fw/main/app/max_talk.c"

# The turn between the 1920 x 480 glass and the portrait panel, both ways the panel can be mounted. max_turn.c runs
# on the render task too, so it gets the same stack guard.
for flipped in 0 1; do
    cc "${cflags[@]}" -Wframe-larger-than=4096 -DMAX_TURN_FLIPPED="$flipped" -I"$fw/main/display" \
       -o "$out/test_max_turn_$flipped" "$here/test_max_turn.c" "$fw/main/display/max_turn.c"
    "$out/test_max_turn_$flipped"
done

# The wait for an in-flight PPA turn: landed, late in the grace, or lost. It runs on the render task, so the same guard.
cc "${cflags[@]}" -Wframe-larger-than=4096 -I"$fw/main/display" -o "$out/test_max_land" "$here/test_max_land.c" \
   "$fw/main/display/max_land.c"
"$out/test_max_land"

# One finger to tap or swipe, a second finger and a failed touch read in the middle of a gesture.
cc "${cflags[@]}" -I"$fw/main/app" -I"$pro/main/display" -o "$out/test_max_gesture" "$here/test_max_gesture.c" \
   "$out/max_gesture.o"
"$out/test_max_gesture"

# The heartbeat's 10 s window, its frame maxima and the alive line with the cable numbers.
cc "${cflags[@]}" -I"$fw/main/app" -o "$out/test_max_beat" "$here/test_max_beat.c" "$out/max_beat.o"
"$out/test_max_beat"

# The chime's PCM path over a fake output: the Pro's beep in blocks, the recorder's claim, a failed open or write. It
# runs on the chime task, whose stack is the Pro beep task's 4 KB, so it is compiled alone under a 1 KB frame cap.
cc "${cflags[@]}" -Wframe-larger-than=1024 -I"$fw/main" -I"$pro/main" -c -o "$out/max_beep.o" \
   "$fw/main/audio/max_beep.c"
cc "${cflags[@]}" -I"$fw/main" -I"$pro/main" -o "$out/test_max_beep" "$here/test_max_beep.c" "$out/max_beep.o" \
   "$pro/main/audio/beep_tone.c"
"$out/test_max_beep"

# The Pro's Needs you card and app list, each compiled alone under the Pro's 1 KB frame cap: the card runs on the
# Max's cable_link task too, and the app list on its render task (max_feed_screen) and touch task (apps_turn).
cc "${cflags[@]}" -Wframe-larger-than=1024 -I"$pro/main" -I"$pro/main/pod" -c -o "$out/pod_card.o" \
   "$pro/main/pod/pod_card.c"
cc "${cflags[@]}" -Wframe-larger-than=1024 -I"$pro/main" -I"$pro/main/pod" -c -o "$out/pod_apps.o" \
   "$pro/main/pod/pod_apps.c"

# The cable's callbacks into the Pod model, the order by need, the pages and the library sweep. pod_card.o is linked
# with the Pod model and needs.c alone, all it may use; M3's card drives it.
cc "${cflags[@]}" -I"$fw/main/app" -I"$pro/main/display" -I"$pro/main" -I"$pro/main/pod" -o "$out/test_max_feed" \
   "$here/test_max_feed.c" "$out/max_feed.o" "$out/max_talk.o" "$out/pod_card.o" "$out/pod_apps.o" \
   "$pro/main/pod/pod_model.c" "$pro/main/pod/needs.c"
"$out/test_max_feed"

# Talk's rules alone: start, the mic opening, silence, send, cancel, the reply and orphans.
cc "${cflags[@]}" -I"$fw/main/app" -I"$pro/main" -I"$pro/main/pod" -o "$out/test_max_talk" "$here/test_max_talk.c" \
   "$out/max_talk.o" "$pro/main/pod/pod_model.c" "$pro/main/pod/needs.c"
"$out/test_max_talk"

# Talk's rules over the Pro's real pro_voice.c, with the recorder, the cable and the clock as host fakes. pro_voice.c
# runs on the touch, render and cable_link tasks, so it is compiled alone under the Pro gate's 1 KB frame cap first.
voice_inc=(-I"$fw/main/app" -I"$pro/main" -I"$pro/main/app" -I"$pro/main/display" -I"$pro/main/pod"
           -I"$pro/test/host_esp")
cc "${cflags[@]}" -DPRO_VOICE_TEST_HOOK -Wframe-larger-than=1024 "${voice_inc[@]}" -c -o "$out/pro_voice.o" \
   "$pro/main/audio/pro_voice.c"
cc "${cflags[@]}" -DPRO_VOICE_TEST_HOOK "${voice_inc[@]}" -o "$out/test_max_talk_voice" "$here/test_max_talk_voice.c" \
   "$out/max_talk.o" "$out/max_feed.o" "$out/pro_voice.o" "$out/pod_card.o" "$out/pod_apps.o" \
   "$pro/main/pod/pod_model.c" "$pro/main/pod/needs.c" -lpthread
"$out/test_max_talk_voice"

# The update over the cable: the Pro's fw_update.c and its host test, where they are, built with the Max's flags. Its
# rows include the Max refusing a Pro image and the Pro a Max one. fw_update.c runs on the cable_link task, so it is
# compiled alone under the Pro's 1 KB frame cap first.
fwu_inc=(-I"$pro/main" -I"$pro/main/sys" -I"$pro/test/host_esp")
cc "${cflags[@]}" -DFW_UPDATE_HOST_TEST -Wframe-larger-than=1024 "${fwu_inc[@]}" -c -o "$out/fw_update.o" \
   "$pro/main/sys/fw_update.c"
cc "${cflags[@]}" "${fwu_inc[@]}" -o "$out/test_fw_update" "$pro/test/test_fw_update.c" "$out/fw_update.o"
"$out/test_fw_update"

# Not connected, No agents yet, the Overview, an agent's page and Talk on the Pro's compositor, with the Pro's pets. It
# links without max_feed.c: the screens are built by hand. It also measures every line the daemon toasts in the notice's
# pill, from the fixture the CLI's test writes.
cc "${cflags[@]}" -I"$fw/main/app" -I"$pro/main/display" -I"$pro/main" -I"$pro/main/pod" -I"$pro/test" -o "$out/test_max_view" \
   "$here/test_max_view.c" "$out/max_view.o" "$out/max_inbox_view.o" "$out/max_talk.o" \
   "$fw/main/app/max_app_icons.c" "$out/max_fonts.c" "$out/pro_fonts.c" "$pro/main/pod/pod_apps.c" \
   "$pro/main/display/terminal.c" "$pro/main/display/pro_canvas.c" "$pro/main/pod/pod_draw.c" \
   "$pro/main/pod/pod_pet.c" "$pro/main/pod/pets.c" "$pro/main/pod/pets_ask.c" "$pro/main/pod/pets_codex.c" \
   "$pro/main/pod/pets_xmas.c" \
   "$pro/main/pod/engine_logos.c" "$pro/main/pod/pod_shared.c" "$pro/main/pod/pod_time.c" \
   "$pro/main/pod/pod_model.c" "$pro/main/pod/needs.c" "$pro/main/pod/pod_calm.c" "$pro/main/pod/pod_clock.c" \
   "$pro/main/pod/home/ph_ink.c"
"$out/test_max_view" "$pro/test/toast_lines.txt"

# The Max's faces from the Pro's baker, and its committed 104, 44 and 72 px app icons (gen_app_icons.py --max --check).
python3 "$here/test_max_fonts.py"
python3 "$here/test_max_icons.py"

# The coprocessor hold and the board lines, on the Pro's host_esp stubs.
cc "${cflags[@]}" -DHOST_ESP_LOG_HOOK -I"$fw/main/board" -I"$pro/test/host_esp" -o "$out/test_board_max" \
   "$here/test_board_max.c" "$fw/main/board/board_max.c"
"$out/test_board_max"
