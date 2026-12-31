#!/usr/bin/env bash
# Host tests for the Harness Pro firmware's pure C (main/pod and the compositor in main/display).
# Needs no arguments and no board. Fonts are generated into a temp directory: set PRO_FONT=/path/to/font.ttf
# to override the generator's default (macOS Helvetica when present, else the bundled Liberation Sans).
# Every part runs, whatever went before it: a command that fails is a red, and the end names them all and exits 1.
set -Euo pipefail
reds=()
out=""
red() {   # red <line> <what>, with the loops' names filled in
    local what="${2%%$'\n'*}" v
    for v in name build variant src; do what="${what//\$$v/${!v:-}}"; done
    reds+=("line $1: $what")
}
finish() {
    local rc=$?
    trap - ERR
    [[ -z "$out" ]] || rm -rf "$out"
    [[ ${#reds[@]} -eq 0 ]] || { printf 'run.sh: red: %s\n' "${reds[@]}" >&2; exit 1; }
    exit "$rc"
}
trap finish EXIT
trap 'red "$LINENO" "$BASH_COMMAND"' ERR
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fw="$(cd "$here/.." && pwd)"
out="$(mktemp -d)" || exit 1
disp="$fw/main/display"
pod="$fw/main/pod"
IDF_PATH="${IDF_PATH:-$HOME/esp/esp-idf-5.5.4}"
cjson="$IDF_PATH/components/json/cJSON"
if [[ ! -f "$cjson/cJSON.c" ]]; then
    echo "run.sh: cJSON not found at $cjson (set IDF_PATH to an ESP-IDF checkout that has components/json)" >&2
    exit 1
fi

# Plain python3 with Pillow, not the ESP-IDF virtualenv (it has none): the generator needs PIL.
font_args=()
if [[ -n "${PRO_FONT:-}" ]]; then
    case "$PRO_FONT" in /*) ;; *) PRO_FONT="$fw/$PRO_FONT" ;; esac
    font_args=(--font "$PRO_FONT")
fi
python3 "$fw/scripts/gen_fonts.py" ${font_args[@]+"${font_args[@]}"} --out "$out/pro_fonts.c" ||
    { red "$LINENO" "scripts/gen_fonts.py: no letters, and nothing draws without them"; exit 1; }
python3 "$here/test_checks.py"   # this script and golden.sh themselves
python3 "$fw/scripts/gen_pro_codex.py" --check
python3 "$here/test_cjson_hooks.py"   # cJSON's PSRAM allocator installed at boot (#5476)
python3 "$here/test_pro_codex.py"
python3 "$fw/scripts/gen_pro_ask.py" --check   # the asking look: the "?" bubble and Claude's raised hand
python3 "$here/test_pro_ask.py"
python3 "$fw/scripts/gen_live_art.py" --check   # Live's keys and the figures on them, which are cut from the pets
python3 "$here/test_pod_inflate.py"   # ... and what unpacks them
python3 "$here/codex_size.py"   # Codex's on-screen size against the pre-change baseline
python3 "$here/test_sanitize_recover.py"   # every sanitizer build here aborts on a report
python3 "$here/test_no_inbox_mode.py"   # the Inbox mode is gone: no firmware source reads or names what only it used

# Stack guard. Pod's model, nav, Needs you card and glue run on the cable_link task (STACK_CABLE_LINK, 12 KB, under
# pro_app_lock); the render task (24 KB) draws. A frame over the limit overflows the stack on the device ("Stack
# protection fault"), so every function frame is capped at compile time: -Wframe-larger-than with -Werror fails the
# suite. The caps (1 KB for the cable task's code) predate the 12 KB stack and are kept: a tighter cap than the stack
# needs is only margin.
# -D_DEFAULT_SOURCE: glibc hides POSIX calls (strnlen, strcasecmp) under a strict -std=c11; newlib and macOS do not.
# -fno-sanitize-recover=all: a sanitizer report aborts the test; by default UBSan prints it and exits 0.
cflags=(-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}"
        -fno-sanitize-recover=all -I"$disp" -I"$fw/main")
objs=()
build_obj() {   # build_obj <limit-bytes> <source>...
    local limit="$1"; shift
    local src o
    for src in "$@"; do
        o="$out/$(basename "$src" .c).o"
        cc "${cflags[@]}" -Wframe-larger-than="$limit" -c -o "$o" "$src"
        objs+=("$o")
    done
}
cable_task=("$pod/pod_model.c" "$pod/pod_nav.c" "$pod/decisions.c" "$pod/needs.c" "$pod/pod_card.c" "$pod/pod_apps.c")
cable_task+=("$fw/main/app/pod_glue.c")
render_task=("$pod/pod_draw.c" "$pod/pod_key.c" "$pod/pod_pet.c" "$pod/pod_shared.c" "$pod/pod_time.c" "$pod"/home/*.c)
other=()
for f in "$pod"/*.c; do
    case " ${cable_task[*]} ${render_task[*]} " in *" $f "*) ;; *) other+=("$f") ;; esac
done
build_obj 1024 "${cable_task[@]}"
build_obj 4096 "${render_task[@]}"
build_obj 100000 "${other[@]}" "$disp/touch_edge.c" "$disp/pro_canvas.c" "$disp/terminal.c" "$out/pro_fonts.c"

shopt -s nullglob
for t in "$here"/test_pod_*.c; do
    name="$(basename "$t" .c)"
    cc "${cflags[@]}" -o "$out/$name" "$t" "${objs[@]}"
    "$out/$name"
done

cc "${cflags[@]}" -o "$out/test_ph_views" "$here/test_ph_views.c" "${objs[@]}"
"$out/test_ph_views"
cc "${cflags[@]}" -o "$out/test_ph_glue" "$here/test_ph_glue.c" "${objs[@]}"
"$out/test_ph_glue"
# The `frames` log line: the screen's name and the per-screen window of frame stats the render task logs.
cc "${cflags[@]}" -o "$out/test_frame_stats" "$here/test_frame_stats.c" "${objs[@]}"
"$out/test_frame_stats"
cc "${cflags[@]}" -o "$out/test_needs" "$here/test_needs.c" "${objs[@]}"
"$out/test_needs"
# What the round dial shares (devices/harness-device), at sizes that are not the Pro's: each of them is a build's to set.
round=(-DHT_WIDTH=466 -DHT_HEIGHT=466 -DPOD_AGENTS_MAX=100 -DPOD_LIVE_TOP=0 -DPOD_LIVE_COLS=6 -DPOD_LIVE_ROWS=1 -DPOD_LIVE_STEP=466
       -DDEC_ROWS=1 -DDEC_PITCH=466 -DPOD_NOTICE_Y=207 -DPOD_NOTICE_W=412 -DPOD_BOTTOM_Y=401 -DBAKE_ARENA_PX=65536)
cc "${cflags[@]}" "${round[@]}" -o "$out/test_sizes" "$here/test_sizes.c" "$fw/main/app/pod_glue.c" "$pod"/{pod_model,pod_nav,decisions,needs}.c \
   "$pod"/{pod_apps,pod_time,pod_shared,pod_draw,pod_pet,pets,pets_ask,pets_codex,engine_logos}.c "$pod"/home/{ph_chief,ph_light,ph_ink}.c \
   "$disp/terminal.c" "$disp/pro_canvas.c" "$out/pro_fonts.c" -lm
"$out/test_sizes"
# touch_edge.c (#5567): the GT911's edge stretch on the Pro's module undone, for its measured config alone.
cc "${cflags[@]}" -o "$out/test_touch_edge" "$here/test_touch_edge.c" "${objs[@]}"
"$out/test_touch_edge"

# The light paints the whole canvas its night (#03060B); pod_render is the entry the golden uses.
cc "${cflags[@]}" -o "$out/pod_render" "$here/pod_render.c" "${objs[@]}"
"$out/pod_render" chief "$out/light.ppm" >/dev/null
px="$(dd if="$out/light.ppm" bs=1 skip=$(( 15 + (690 * 720 + 10) * 3 )) count=3 2>/dev/null | od -An -tx1 | tr -d ' \n')"
# #03060B through RGB565 and back to the PPM's 8 bits is 000408.
if [[ "$px" == "000408" ]]; then echo "the light: pixel (10,690) = #03060B"
else red "$LINENO" "the light's pixel (10,690) is $px, want 000408 (#03060B in RGB565)"; fi

# Pets render time: every screen within 85% of its pre-change host time (test_ph_perf.sh; opt-in: runs only with PH_PERF=1, since absolute host microseconds are flaky on CI machines).
bash "$here/test_ph_perf.sh"

# pro_frame: the strip math against a fake 720 x 720 panel. Same objects
# as the Pod tests (terminal.c, pro_canvas.c, the fonts).
cc "${cflags[@]}" -Wframe-larger-than=2048 -I"$fw/test/host_esp" -c -o "$out/pro_frame.o" "$disp/pro_frame.c"
cc "${cflags[@]}" -I"$fw/test/host_esp" -o "$out/test_pro_frame" "$fw/test/test_pro_frame.c" "$out/pro_frame.o" "${objs[@]}"
"$out/test_pro_frame"
# pro_frame at a glass that is not square: Harness Max's 1920 x 480 and 12-row strips, its own objects (the ones above
# are built for 720 x 720).
wide=(-DHT_WIDTH=1920 -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12 -I"$fw/test/host_esp")
cc "${cflags[@]}" "${wide[@]}" -Wframe-larger-than=2048 -c -o "$out/pro_frame_wide.o" "$disp/pro_frame.c"
cc "${cflags[@]}" "${wide[@]}" -o "$out/test_pro_frame_wide" "$fw/test/test_pro_frame.c" "$out/pro_frame_wide.o" \
   "$disp/terminal.c" "$disp/pro_canvas.c" "$pod/pod_draw.c"
"$out/test_pro_frame_wide"
# ... and at Harness Eye's 412 x 412 round glass, whose SPD2010 takes writes 4 columns aligned.
eye=(-DHT_WIDTH=412 -DHT_HEIGHT=412 -DPRO_X_ALIGN=4 -I"$fw/test/host_esp")
cc "${cflags[@]}" "${eye[@]}" -Wframe-larger-than=2048 -c -o "$out/pro_frame_eye.o" "$disp/pro_frame.c"
cc "${cflags[@]}" "${eye[@]}" -o "$out/test_pro_frame_eye" "$fw/test/test_pro_frame.c" "$out/pro_frame_eye.o" \
   "$disp/terminal.c" "$disp/pro_canvas.c" "$pod/pod_draw.c"
"$out/test_pro_frame_eye"

# pro_cable: the daemon's JSON in, pro_app_* out. Real cJSON from the ESP-IDF checkout (CI has the sparse one at
# $IDF_PATH), a recording stub of pro_app_api.h and a stub cable_link (test_pro_cable.c). HOST_ESP_LOG_HOOK hands the
# cable objects' ESP_LOGI lines to the test, which reads its `session up <N> ms after host` measure.
cable="$fw/main/cable"
cc_flags=(-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}"
          -fno-sanitize-recover=all -I"$fw/main" -I"$cable" -I"$here/host_esp" -I"$cjson")
cobjs=()
cable_obj() {   # cable_obj <limit-bytes> <source>...  (every frame capped at 1 KB, as the cable_link task's stack wants)
    local limit="$1"; shift
    local src o
    for src in "$@"; do
        o="$out/cable_$(basename "$src" .c).o"
        cc "${cc_flags[@]}" -DHOST_ESP_LOG_HOOK -Wframe-larger-than="$limit" -c -o "$o" "$src"
        cobjs+=("$o")
    done
}
cable_obj 1024 "$cable/cable_json_guard.c" "$cable/cable_features.c" "$cable/cable_machines.c" \
               "$cable/cable_frame.c" "$cable/hello_pace.c"
cc -std=c11 -D_DEFAULT_SOURCE -w -O1 -g -c -o "$out/cJSON.o" "$cjson/cJSON.c"
# Three times: as the Pro builds pro_cable.c, as the Max does (its CMakeLists' two: board max and the update path), and as
# the round dial does, which gives it its tables as Chief comes (pro_cable_room.h). With
# needs.c, whose menu keys (ht_need_keys) the cable reads and writes (#5326).
for build in pro max round; do
    modes=()
    if [[ "$build" == round ]]; then modes=(-DPRO_CABLE_ROOM -DPOD_AGENTS_MAX=100); fi
    if [[ "$build" == max ]]; then modes=(-DCABLE_BOARD=\"max\" -DCABLE_HELLO_OTA=1 -DPOD_AGENTS_MAX=100); fi
    cc "${cc_flags[@]}" ${modes[@]+"${modes[@]}"} -DHOST_ESP_LOG_HOOK -Wframe-larger-than=1024 -c \
       -o "$out/pro_cable_$build.o" "$cable/pro_cable.c"
    cc "${cc_flags[@]}" ${modes[@]+"${modes[@]}"} -DHOST_ESP_LOG_HOOK -o "$out/test_pro_cable_$build" \
       "$here/test_pro_cable.c" "$out/pro_cable_$build.o" "${cobjs[@]}" "$out/cJSON.o" "$pod/needs.c" -lpthread -lm
    "$out/test_pro_cable_$build"
done
# hello_pace: when the hello task greets (on a host arrival, alone, in a session), on a fake clock.
cc "${cc_flags[@]}" -o "$out/test_hello_pace" "$here/test_hello_pace.c" "$out/cable_hello_pace.o"
"$out/test_hello_pace"
# config_store: the settings held in RAM and their NVS commits coalesced, on a fake NVS that counts them (#5477).
# Its fake NVS is in host_nvs/, not host_esp/: the Eye's builds take host_esp/ for theirs, and read no NVS.
cc "${cc_flags[@]}" -I"$here/host_nvs" -I"$fw/main/sys" -o "$out/test_config_store" "$here/test_config_store.c" "$fw/main/sys/config_store.c"
"$out/test_config_store"
# start_box: the steps of a start, each said and kept before it begins, and what the next start tells of one that was cut.
cc "${cc_flags[@]}" -DHOST_ESP_LOG_HOOK -I"$here/host_nvs" -I"$fw/main/sys" -I"$fw/main/board" -o "$out/test_start_box" "$here/test_start_box.c"
"$out/test_start_box"

# cable_link: the reader's partial-frame timeout and counters. The test includes cable_link.c (to drive its static
# reader step on a fake clock) with the USB driver and FreeRTOS as stubs; the file itself is also built stack-capped.
cc "${cc_flags[@]}" -I"$fw/main/sys" -Wframe-larger-than=1024 -c -o "$out/cable_link.o" "$cable/cable_link.c"
cc "${cc_flags[@]}" -I"$fw/main/sys" -o "$out/test_cable_link" "$here/test_cable_link.c" "$cable/cable_frame.c"
"$out/test_cable_link"
# usj_fifo.h: a send leaves a received packet that still waits whole (#5191).
cc "${cc_flags[@]}" -I"$fw/components/esp_driver_usb_serial_jtag/src" -o "$out/test_usj_fifo" "$here/test_usj_fifo.c"
"$out/test_usj_fifo"
# A driver copied again from IDF brings back the functions that read EP1 before each byte sent.
if grep -nE 'usb_serial_jtag_ll_(write_txfifo|read_rxfifo)' "$fw/components/esp_driver_usb_serial_jtag/src/"*.c; then
    red "$LINENO" "the USB driver uses IDF's FIFO functions again: call usj_fifo_write and usj_fifo_read (usj_fifo.h, #5191)"
fi
python3 "$here/test_usj_flood.py"   # the bench flood's lost-byte count and rate
# The RAM line and its field measures: each saturates and the longest line fits the cable's log line bound (#5478).
cc "${cc_flags[@]}" -o "$out/test_ram_line" "$here/test_ram_line.c"
"$out/test_ram_line"

# fw_update: the OTA receiver over an in-memory partition (host_esp has the esp_ota_ops / partition / sha256 stand-ins;
# the cable and UI hooks are recorded by the test). Stack-capped like the rest of the cable task's code.
cc "${cc_flags[@]}" -DFW_UPDATE_HOST_TEST -Wframe-larger-than=1024 -c -o "$out/fw_update.o" "$fw/main/sys/fw_update.c"
cc "${cc_flags[@]}" -I"$fw/main/sys" -o "$out/test_fw_update" "$here/test_fw_update.c" "$out/fw_update.o"
"$out/test_fw_update"

# crash_record: the RTC breadcrumb record's phases and text (the pure half of last_words.c).
cc "${cc_flags[@]}" -Wframe-larger-than=1024 -c -o "$out/crash_record.o" "$fw/main/sys/crash_record.c"
cc "${cc_flags[@]}" -I"$fw/main/sys" -o "$out/test_crash_record" "$here/test_crash_record.c" "$out/crash_record.o"
"$out/test_crash_record"

# boot_guard: the boot-loop guard's count and action (#5470), a forced loop boot by boot.
cc "${cc_flags[@]}" -I"$fw/main/sys" -o "$out/test_boot_guard" "$here/test_boot_guard.c"
"$out/test_boot_guard"
# wdt_pc: the bootloader hook that saves each core's PC and SP after a watchdog reset, on a fake register file.
cc "${cc_flags[@]}" -I"$fw/main/sys" -o "$out/test_wdt_pc_hook" "$here/test_wdt_pc_hook.c" "$fw/bootloader_components/wdt_pc/wdt_pc.c"
"$out/test_wdt_pc_hook"

# Board V3. axp2101: the AXP2101's chargers switched off, its input limits set, its supply read and the supply's minute
# line, on a fake register file.
cc "${cc_flags[@]}" -I"$fw/main/board" -o "$out/test_axp2101" "$here/test_axp2101.c" "$fw/main/board/axp2101.c"
"$out/test_axp2101"
# gt911.c (#5471): the touch report read with every transfer bounded, for the Pro and the Max.
cc "${cc_flags[@]}" -o "$out/test_gt911" "$here/test_gt911.c" "$fw/main/display/gt911.c"
"$out/test_gt911"
# touch_health.c (#5471): the reads counted, and a stuck bus logged once with its count.
cc "${cc_flags[@]}" -DHOST_ESP_LOG_HOOK -o "$out/test_touch_health" "$here/test_touch_health.c" \
   "$fw/main/display/touch_health.c"
"$out/test_touch_health"
# touch_gt911.c (#5471): every open, a reopen after a stuck bus too, redoes the INT strap: the GT911 is at 0x5D. A chip
# with no config gets the shipped block, once a boot (#5697).
cc "${cc_flags[@]}" -DHOST_ESP_LOG_HOOK -I"$fw/main/board" -o "$out/test_touch_open" "$here/test_touch_open.c" \
   "$fw/main/display/touch_gt911.c" "$fw/main/display/gt911_config.c"
"$out/test_touch_open"
# sys/cpu_load.h (#5473): the CPU's minute from two run-time snapshots, its wrap and its line's bound.
cc "${cc_flags[@]}" -o "$out/test_cpu_load" "$here/test_cpu_load.c"
"$out/test_cpu_load"
# Every log format printable ASCII (#5697): the daemon drops a dial's whole plain-text log line (boot, the `last:` replay)
# at any other byte.
python3 -I "$here/test_log_ascii.py" "$fw/main" "$fw/components" "$fw/bootloader_components"
# gt911_config.c (#5613): the hardware team's sensitivity, on the block the module ships with (docs/gt911-config-shipped.txt).
cc "${cc_flags[@]}" -o "$out/test_gt911_config" "$here/test_gt911_config.c" "$fw/main/display/gt911_config.c"
"$out/test_gt911_config" "$fw/../docs/gt911-config-shipped.txt"
# app/pro_touch.c (#5491): the task reads on the GT911's INT, and a lost INT is caught by the safety poll.
cc "${cc_flags[@]}" -I"$fw/main/app" -I"$fw/main/display" -o "$out/test_pro_touch_wake" "$here/test_pro_touch_wake.c" \
   "$fw/main/app/pro_touch.c" "$fw/main/display/touch_health.c"
"$out/test_pro_touch_wake"
# beep_tone: the notification beep's PCM (a quiet lead, sine tones with soft edges) against the spec's sine, block by block.
cc "${cc_flags[@]}" -o "$out/test_beep_tone" "$here/test_beep_tone.c" "$fw/main/audio/beep_tone.c" -lm
"$out/test_beep_tone"
# audio_capture.c's speaker path (#4851): the amplifier pin low before it is an output, the codec given none, and the pin
# high only between the codec's open and close on every path, each step's crumb before the step. And Chief's words: their
# volume, the fade in, and the lines that say what they drew.
cc "${cc_flags[@]}" -DHOST_ESP_LOG_HOOK -I"$fw/main/board" -o "$out/test_audio_beep" "$here/test_audio_beep.c" "$fw/main/audio/beep_tone.c" "$fw/main/audio/speech_power.c" "$fw/main/audio/port_usual.c" -lm
"$out/test_audio_beep"
# speech_power.c: how loud a port lets Chief be, and what the flash is told so that a clip that took the power does not again.
cc "${cc_flags[@]}" -o "$out/test_speech_power" "$here/test_speech_power.c" "$fw/main/audio/speech_power.c"
"$out/test_speech_power"
# port_usual.c: under what this port mostly gives, and for an hour after a fall, he is softer.
cc "${cc_flags[@]}" -o "$out/test_port_usual" "$here/test_port_usual.c" "$fw/main/audio/port_usual.c"
"$out/test_port_usual"
# pro_button_filter.h: the side button's active level, then the debounce.
cc "${cc_flags[@]}" -o "$out/test_pro_button" "$here/test_pro_button.c"
"$out/test_pro_button"
# The V3 pin map and the board table.
cc "${cc_flags[@]}" -I"$fw/main/board" -o "$out/test_board_v3" "$here/test_board_v3.c" "$fw/main/board/board_pro.c"
"$out/test_board_v3"
# power_pro.c: the pins it touches (never GPIO1 as an output), the chargers off, the limits and the supply's minute line
# through the real I2C adapter. Three times: as the board answers with one limit refused, as it answers with every limit
# held (limits_set=1 on the minute line), and with another chip's id (0x00) at the AXP2101's address, which is never
# written and never read for the supply.
for variant in "" clean id0x00; do
    flags=()
    case "$variant" in
        clean) flags=(-DAXP_TEST_CLEAN) ;;
        id0x00) flags=(-DAXP_TEST_ID=0x00) ;;
    esac
    cc "${cc_flags[@]}" ${flags[@]+"${flags[@]}"} -DHOST_ESP_LOG_HOOK -I"$fw/main/board" \
       -o "$out/test_power_pins$variant" "$here/test_power_pins.c" "$fw/main/board/power_pro.c" \
       "$fw/main/board/axp2101.c"
    "$out/test_power_pins$variant"
done
# c5_hold: the bootloader hook that holds the ESP32-C5 in reset, on recording pad stubs.
cc "${cc_flags[@]}" -o "$out/test_c5_hold" "$here/test_c5_hold.c" "$fw/bootloader_components/c5_hold/c5_hold.c"
"$out/test_c5_hold"

# The app layer: pro_app.c, pod_glue.c and pro_touch.c with the cable, the recorder and the clock as host stubs,
# replayed. It builds its own fonts and objects.
python3 "$here/test_pro_app.py"

python3 "$here/test_pro_hello.py"
# The upload script's checks, merge, version and plan for both boards, offline on synthetic apps.
bash "$here/test_upload_checks.sh"
# The factory image: flash_args checks and the merge at 0x0, offline on synthetic parts.
python3 -I "$here/test_factory_image.py"
# One board per USB hub while flashing (#5115): the hub check and flash.sh's refusal, offline on recorded device lists.
python3 -I "$here/test_usb_neighbours.py"
bash "$here/test_flash_checks.sh"

python3 "$here/test_logos.py"
python3 "$here/test_app_icons.py"

# The voice path: pro_app's gate and effects over the real audio/pro_voice.c state machine, with the recorder, the
# cable and the clock as host fakes (the 9 replays of the round firmware plus the link-drop and timer cases).
python3 "$here/test_pro_voice_gate.py"
# The recorder under it, with its real capture and sender threads: one voice.abort per discard, in order.
python3 "$here/test_pro_recorder.py"
cc "${cflags[@]}" -o "$out/test_voice_activity" "$here/test_voice_activity.c" "$fw/main/audio/voice_buffer.c" -lm
"$out/test_voice_activity"
# The same code on its real tasks at once, with ThreadSanitizer: no race, no hang, and it still takes a note afterwards.
bash "$here/stress_pro_app.sh" 6 1
bash "$here/test_pro_sim.sh"   # the Pro sim: the firmware for the host, driven over JSON lines as the dial eval drives it
# Ten minutes of a person and a computer at random, by the same rules; an hour of it, and other seeds, by hand.
python3 "$here/soak_pro_sim.py" 10 1
