#!/usr/bin/env bash
# Host tests for the parts of the firmware that do not need the board.
#
#   devices/harness-device/firmware/test/run.sh
#
# No ESP-IDF, no flash cycle, no cable: cable_frame.c compiles with a plain compiler on purpose, so the
# framing both halves of the link depend on can be checked in milliseconds. Run it before touching either
# half — the daemon's TypeScript decoder asserts against the same vectors, and a change here that is not
# a change there is a link that opens and then delivers nothing.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT

# The vectors are generated, not written. Regenerating first means a stale file cannot pass as agreement.
python3 "$here/../scripts/gen_cable_vectors.py" --check
python3 "$here/../scripts/gen_pets.py" --check
python3 "$here/../scripts/gen_arc_geometry.py" --check
python3 "$here/../scripts/gen_needs_bubble.py" --check
python3 "$here/../scripts/gen_chief_apps.py" --check
python3 "$here/test_needs_bubble.py"
python3 "$here/test_needs_glow.py"
python3 "$here/test_ring_raster.py"
python3 "$here/test_round_light.py"
python3 "$here/test_pets_layout.py"
python3 "$here/test_pets_golden.py"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -I "$here/../main" -o "$out/test_character" "$here/test_character.c" "$here/../main/pet_store.c" "$here/../main/elapsed.c" \
   "$here/../main/ui/habitat/character.c" "$here/../main/ui/habitat/character_motion.c" \
   "$here/../main/ui/habitat/character_layout.c" \
   "$here/../main/ui/habitat/focus.c" "$here/../main/ui/habitat/lvgl_fonts.c" "$here/../main/ui/habitat/lvgl_icons.c" "$here/../main/ui/habitat/focus_marks.c" "$here/../main/ui/habitat/focus_faces.c" "$here/../main/ui/habitat/pets.c" \
   "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c"
"$out/test_character" "$here/vectors/pet_min.hpet"
# The same source again, only the custom-pet cases, under the address sanitizer: a pack read after it is freed.
cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${PET_SANITIZERS:-address,undefined}" \
   -I "$here/../main" -o "$out/test_character_asan" "$here/test_character.c" "$here/../main/pet_store.c" "$here/../main/elapsed.c" \
   "$here/../main/ui/habitat/character.c" "$here/../main/ui/habitat/character_motion.c" \
   "$here/../main/ui/habitat/character_layout.c" \
   "$here/../main/ui/habitat/focus.c" "$here/../main/ui/habitat/lvgl_fonts.c" "$here/../main/ui/habitat/lvgl_icons.c" "$here/../main/ui/habitat/focus_marks.c" "$here/../main/ui/habitat/focus_faces.c" "$here/../main/ui/habitat/pets.c" \
   "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c" -lm
"$out/test_character_asan" "$here/vectors/pet_min.hpet" --custom-only
python3 "$here/test_character_preferences.py"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -I "$here/../main" -o "$out/test_elapsed" "$here/test_elapsed.c" "$here/../main/elapsed.c"
"$out/test_elapsed"

cc -std=c11 -Wall -Wextra -Werror -O1 \
   -o "$out/test_cable_frame" "$here/test_cable_frame.c" "$here/../main/cable_frame.c"
"$out/test_cable_frame" "$here/vectors/cable_frame.txt"
python3 "$here/test_cable_transport.py"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_cable_json_guard" "$here/test_cable_json_guard.c" "$here/../main/cable_json_guard.c"
"$out/test_cable_json_guard"

cc -std=c11 -Wall -Wextra -Werror -O1 \
   -o "$out/test_cable_machines" "$here/test_cable_machines.c" "$here/../main/cable_machines.c"
"$out/test_cable_machines"

# Which dial this image is on, decided from who answered on the I2C bus. Two boards ship on one image;
# the table that tells them apart is arithmetic on a list of addresses, so it is proved here.
cc -std=c11 -Wall -Wextra -Werror -O1 \
   -o "$out/test_board" "$here/test_board.c" "$here/../main/board/board_table.c"
"$out/test_board"
python3 "$here/test_board_i2c.py"

# New direct compositor: fuzz partial redraws against a fresh frame under UB/bounds sanitizers.
# SANITIZERS=address,undefined also enables ASan on hosts with a compatible ASan runtime.
cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_terminal" "$here/test_terminal.c" \
   "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c"
"$out/test_terminal"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_arc_pixels" "$here/test_arc_pixels.c" \
   "$here/../main/ui/habitat/focus_faces.c" "$here/../main/ui/habitat/lvgl_fonts.c" \
   "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c"
"$out/test_arc_pixels"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -I "$here/../main/ui/habitat" -o "$out/test_arc_storage" "$here/test_arc_storage.c" \
   "$here/reference79/terminal_ref.c" "$here/../main/ui/habitat/fonts.c" \
   "$here/../main/ui/habitat/focus_faces.c" "$here/../main/ui/habitat/lvgl_fonts.c"
"$out/test_arc_storage"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" -DDEVICE_LAYOUT_BENCH=1 \
   -o "$out/test_arc_bounds" "$here/test_arc_bounds.c" \
   "$here/../main/ui/habitat/focus_faces.c" "$here/../main/ui/habitat/lvgl_fonts.c" \
   "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c"
"$out/test_arc_bounds"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_arc_inner" "$here/test_arc_inner.c" \
   "$here/../main/ui/habitat/focus_faces.c" "$here/../main/ui/habitat/lvgl_fonts.c" "$here/../main/ui/habitat/fonts.c"
"$out/test_arc_inner"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -I "$here/../main/ui/habitat" -o "$out/test_arc_ring" "$here/test_arc_ring.c" \
   "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c" -lm
"$out/test_arc_ring"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -I "$here/../main/ui/habitat" -o "$out/test_cell_zoom" "$here/test_cell_zoom.c" \
   "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c" -lm
"$out/test_cell_zoom"

# Custom pets: the pack parser and store, on the daemon's own vector (cli/src/cable/pets/pack.ts). Address sanitizer
# where the host has it, so a read past a pack or a use after the dropped pack's frame is an error, not a guess.
cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${PET_SANITIZERS:-address,undefined}" \
   -I "$here/../main" -o "$out/test_pet_store" "$here/test_pet_store.c" \
   "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c" -lm
"$out/test_pet_store" "$here/vectors/pet_min.hpet" "$here/vectors/pet_min_v2.hpet"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_voice_buffer" "$here/test_voice_buffer.c" "$here/../main/voice_buffer.c"
"$out/test_voice_buffer"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" -pthread \
   -o "$out/test_voice_buffer_threads" "$here/test_voice_buffer_threads.c" "$here/../main/voice_buffer.c"
"$out/test_voice_buffer_threads"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_scroll" "$here/test_scroll.c" "$here/../main/ui/habitat/scroll.c" -lm
"$out/test_scroll"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_gestures" "$here/test_gestures.c" "$here/../main/ui/habitat/gestures.c"
"$out/test_gestures"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_workspace" "$here/test_workspace.c" "$here/../main/ui/habitat/workspace.c"
"$out/test_workspace"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" -DDEVICE_LAYOUT_BENCH=1 \
   -o "$out/test_ascii_scene" "$here/test_ascii_scene.c" "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c"
"$out/test_ascii_scene"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_glyph_cache" "$here/test_glyph_cache.c" "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c"
"$out/test_glyph_cache"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -DDEVICE_LAYOUT_BENCH=1 -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_raster_ascii" "$here/test_raster_ascii.c" "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c"
"$out/test_raster_ascii"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -DDEVICE_LAYOUT_BENCH=1 -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_damage_delta" "$here/test_damage_delta.c" "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c"
"$out/test_damage_delta"

# Real Focus faces (several recaps, moods, engines, pet frames): ht_damage()'s rectangles alone rebuild the next frame.
cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -I "$here/../main" -o "$out/test_damage_focus" "$here/test_damage_focus.c" "$here/../main/pet_store.c" "$here/../main/elapsed.c" \
   "$here/../main/ui/habitat/character.c" "$here/../main/ui/habitat/character_motion.c" \
   "$here/../main/ui/habitat/character_layout.c" \
   "$here/../main/ui/habitat/focus.c" "$here/../main/ui/habitat/lvgl_fonts.c" "$here/../main/ui/habitat/lvgl_icons.c" "$here/../main/ui/habitat/focus_marks.c" "$here/../main/ui/habitat/focus_faces.c" "$here/../main/ui/habitat/pets.c" \
   "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c" -lm
"$out/test_damage_focus"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -DDEVICE_LAYOUT_BENCH=1 -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_damage_bands" "$here/test_damage_bands.c" "$here/../main/ui/habitat/terminal.c" "$here/../main/ui/habitat/fonts.c"
"$out/test_damage_bands"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_selection" "$here/test_selection.c" "$here/../main/ui/habitat/selection.c"
"$out/test_selection"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_carry" "$here/test_carry.c" "$here/../main/ui/habitat/carry.c"
"$out/test_carry"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_visit" "$here/test_visit.c" "$here/../main/ui/habitat/visit.c"
"$out/test_visit"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_form" "$here/test_form.c" "$here/../main/ui/habitat/form.c"
"$out/test_form"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_draft" "$here/test_draft.c" "$here/../main/ui/habitat/draft.c"
"$out/test_draft"

# The needs rows with no renderer and no RTOS beside them; again under the address sanitizer, as each list is copied over
# the rows the page, a send and the bell point at.
cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_needs" "$here/test_needs.c" "$here/../main/ui/habitat/needs.c"
"$out/test_needs"
cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${PET_SANITIZERS:-address,undefined}" \
   -o "$out/test_needs_asan" "$here/test_needs.c" "$here/../main/ui/habitat/needs.c"
"$out/test_needs_asan"

# When the glass rests or goes dark (#6433).
cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_glass" "$here/test_glass.c" "$here/../main/ui/habitat/glass.c"
"$out/test_glass"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" -I "$here/../main/ui/habitat" -o "$out/test_chief_times" "$here/test_chief_times.c"
"$out/test_chief_times"
python3 "$here/test_ram_telemetry_tasks.py"

cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
   -o "$out/test_faces" "$here/test_faces.c" "$here/../main/ui/habitat/faces.c" "$here/../main/hello_pace.c"
"$out/test_faces"

# Chief on this dial (main/chief): the Pro's own files at this glass, driven by touch and a clock of their own.
bash "$here/chief_sim.sh" "$out" "$here/chief_beside.c" "$here/chief_face_model.c"
python3 "$here/test_chief_sim.py" "$out/chief_sim"
mv "$out"/chief/{chief_beside,chief_face_model}.o "$out"
# LIVE's keys: round pictures of its own under the Pro's pod_key.c.
python3 "$here/../../../harness-pro/firmware/scripts/gen_live_art.py" --round --check
cc -std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" -include "$here/../main/chief/chief_build.h" \
   -I "$here/../main/chief" -I "$here/../../../harness-pro/firmware/main/display" -I "$here/../../../harness-pro/firmware/main" \
   -o "$out/test_round_key" "$here/test_round_key.c" "$out"/chief/*.o "$out"/chief_{host,cjson}.o "$out/pets.o" -lm
"$out/test_round_key"
python3 "$here/test_chief_names.py" "$out"/chief/*.o "$out"/chief_sound/*.o
python3 "$here/test_chief_wire.py" "$out"/chief/*.o "$out"/chief_{host,cjson}.o "$out/pets.o" "$out/chief_face_model.o"
python3 "$here/chief_switch_check.py" "$out"/chief/*.o "$out"/chief_{host,cjson}.o "$out/pets.o" "$out/chief_face_model.o"
# Today's pictures and Needs you rows, alone and with that copy in the same program: they are the same.
today=("$here/test_chief_beside.c" "$here/../main/pet_store.c" "$here/../main/elapsed.c"
       "$here"/../main/ui/habitat/{character,character_motion,character_layout,focus,lvgl_fonts,lvgl_icons,focus_marks,focus_faces,pets,needs,terminal,fonts}.c)
cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" -I "$here/../main" -o "$out/test_chief_alone" "${today[@]}" -lm
cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" -I "$here/../main" -DCHIEF -o "$out/test_chief_beside" "${today[@]}" "$out"/chief/*.o "$out"/chief_{host,cjson}.o "$out/chief_beside.o" -lm
"$out/test_chief_alone" > "$out/alone.bin"
"$out/test_chief_beside" > "$out/beside.bin"
cmp "$out/alone.bin" "$out/beside.bin"

python3 "$here/test_search_ui.py"
python3 "$here/test_draft_ui.py"
python3 "$here/test_question_ui.py"
python3 "$here/test_voice_ui.py"
python3 "$here/test_no_inbox.py"
python3 "$here/test_touch_ui.py"
python3 "$here/test_brightness_ui.py"
# The preferences the desktop app now owns, driven through the device's own read/apply/worker path.
python3 "$here/test_device_settings.py"
python3 "$here/test_touch_driver.py"
python3 "$here/test_ptt.py"
python3 "$here/test_render_guard.py"
python3 "$here/test_display_power.py"
python3 "$here/test_machine_ui.py"
python3 "$here/test_reload_threads.py"
python3 "$here/test_agent_snapshot.py"
python3 "$here/test_cable_session.py"
python3 "$here/test_hello_pace.py"
python3 "$here/test_cable_idle.py"
python3 "$here/test_fw_update.py"
python3 "$here/test_cable_logging.py"
# Chief's sound beside today's, on one set of codecs.
snd=(-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" -I "$here/../../../harness-pro/firmware/test/host_esp"
     -I "${IDF_PATH:-$HOME/esp/esp-idf-5.5.4}/components/json/cJSON")
pro="$here/../../../harness-pro/firmware/main"
chief=("${snd[@]}" -include "$here/../main/chief/chief_build.h" -I "$here/../main/chief" -I "$pro" -I "$pro/board" -I "$pro/sys")
cc "${snd[@]}" -I "$here/../main" -I "$here/../main/board" -I "$here/../main/chief" -c -o "$out/chief_sound_today.o" "$here/chief_sound_today.c"
cc "${chief[@]}" -o "$out/test_chief_sound" "$here/test_chief_sound.c" "$here/../main/chief/chief_sound.c" "$here/../main/chief/small_speaker.c" "$out"/chief_sound_today.o "$out"/chief_sound/{beep_tone,speech_power}.o
"$out/test_chief_sound"
cc "${snd[@]}" -I "$here/../main/chief" -o "$out/test_small_speaker" "$here/test_small_speaker.c" "$here/../main/chief/small_speaker.c" -lm
"$out/test_small_speaker"
python3 "$here/test_audio_notify.py"
python3 "$here/test_audio_init.py"
python3 "$here/test_audio_stream.py"
python3 "$here/test_audio_threads.py"

# These exercise the exact cJSON version linked into the board, when its SDK is
# available. The rest of the suite remains independent of ESP-IDF.
if [[ -n "${IDF_PATH:-}" ]]; then
    python3 "$here/test_cable_crc.py"
    cc -std=c11 -Wall -Wextra -Werror -Wno-deprecated-declarations -O1 -g -fsanitize="${SANITIZERS:-undefined,bounds}" \
        -I "$here/../main" -I "$IDF_PATH/components/json/cJSON" \
        -o "$out/test_cable_features" "$here/test_cable_features.c" \
        "$here/../main/cable_features.c" "$IDF_PATH/components/json/cJSON/cJSON.c"
    "$out/test_cable_features"
    cc -std=c11 -Wall -Wextra -Werror -Wno-deprecated-declarations -O1 -g -pthread -fsanitize="${SANITIZERS:-undefined,bounds}" \
        -I "$here/../main" -I "$IDF_PATH/components/json/cJSON" \
        -o "$out/test_cable_scroll" "$here/test_cable_scroll.c" \
        "$here/../main/cable_scroll.c" "$IDF_PATH/components/json/cJSON/cJSON.c"
    "$out/test_cable_scroll"
    python3 "$here/test_cable_json_parse.py"
    python3 "$here/test_cable_identity.py"
    python3 "$here/test_cable_models.py"
    python3 "$here/test_cable_outbound.py"
    python3 "$here/test_cable_needs.py"
    python3 "$here/test_dial_clock.py"
fi

