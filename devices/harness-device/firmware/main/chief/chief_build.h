// How the Pro's files are built for Chief on the round dial: this header comes before each of them (cc -include), in the simulator as in the
// firmware. Nothing else includes it, and today's dial never does.
#pragma once

// ---- sizes ---------------------------------------------------------------------------------------------------
#define HT_WIDTH 466
#define HT_HEIGHT 466
#define POD_AGENTS_MAX 100
#define DEC_ROWS 1            // DECISIONS: one fills the glass
#define DEC_PITCH 466
#define POD_LIVE_BY_APP 1     // LIVE: one app, in the middle
#define POD_LIVE_TOP 0        // … so no line of apps, and pages of six agents, each a whole glass
#define POD_LIVE_COLS 6
#define POD_LIVE_ROWS 1
#define POD_LIVE_STEP 466
#define POD_NOTICE_Y 207      // across the middle: over the app's icon, between the names of two agents and the figures of the next two
#define POD_NOTICE_W 412
#define POD_NOTICE_FONT ph_rg_24    // these two are fonts that the screens have anyway: a font takes 50 to 140 KB of PSRAM here
#define POD_WAITING_FONT ph_sb_24
#define POD_LOGO_MAX 34       // the logo at a decision, and no larger one
#define POD_BOTTOM_Y 401      // as far down as the Pro's 620 of 720
#define BAKE_ARENA_PX (64 * 1024)   // 128 KB of PSRAM, for the Pro's 720. Full, it starts over

#define POD_PETS_DIAL 1       // the pets are today's dial's own (ui/habitat/pets.c): a second set would not fit
#define POD_KEY_ROUND 1       // LIVE's keys: discs (pod_key.h), from this dial's own pod/live_art.h and pod/round_key.h

// ---- memory --------------------------------------------------------------------------------------------------
#define PRO_APP_ROOM 1        // the tables of pro_app.c and pro_cable.c are in the memory of Chief's face (chief_face.c): a dial without him has none
#define PRO_CABLE_ROOM 1

// ---- sound ---------------------------------------------------------------------------------------------------
#define AUDIO_LENT 1          // the speaker and the microphone are today's driver's (chief_codecs.h)
#define SPEECH_MOST 45        // 7.5 dB under the Pro's loudest: this dial cannot see its port weaken (chief_sound.c)

// ---- names ---------------------------------------------------------------------------------------------------
// The two firmwares grew from one, and these are in both. The Chief copy's have a prefix. test_chief_names.py holds the list to what is so.
#define audio_capture_init chief_audio_capture_init
#define audio_capture_overruns chief_audio_capture_overruns
#define audio_capture_read chief_audio_capture_read
#define audio_capture_start chief_audio_capture_start
#define audio_capture_stop chief_audio_capture_stop
#define cable_features_parse chief_cable_features_parse
#define cable_json_guard chief_cable_json_guard
#define cable_link_set_log_framing chief_cable_link_set_log_framing   // from here to last_words_report: chief_port.c says why
#define config_save_voicelang chief_config_save_voicelang
#define fw_update_abort chief_fw_update_abort
#define fw_update_offer chief_fw_update_offer
#define fw_update_tick chief_fw_update_tick
#define last_words_report chief_last_words_report
#define voice_buffer_consume chief_voice_buffer_consume
#define voice_buffer_init chief_voice_buffer_init
#define voice_buffer_peek chief_voice_buffer_peek
#define voice_buffer_used chief_voice_buffer_used
#define voice_buffer_write chief_voice_buffer_write
#define voice_gate_feed chief_voice_gate_feed
#define voice_level_feed chief_voice_level_feed
#define ht_cell_at chief_ht_cell_at
#define ht_damage chief_ht_damage
#define ht_display_text chief_ht_display_text
#define ht_need_proceeds chief_ht_need_proceeds
#define ht_need_texts_due chief_ht_need_texts_due
#define ht_need_texts_forget chief_ht_need_texts_forget
#define ht_need_texts_land chief_ht_need_texts_land
#define ht_need_texts_sync chief_ht_need_texts_sync
#define ht_need_texts_tick chief_ht_need_texts_tick
#define ht_needs_aside chief_ht_needs_aside
#define ht_needs_dead chief_ht_needs_dead
#define ht_needs_due chief_ht_needs_due
#define ht_needs_forget chief_ht_needs_forget
#define ht_needs_next chief_ht_needs_next
#define ht_needs_of chief_ht_needs_of
#define ht_needs_open chief_ht_needs_open
#define ht_needs_page chief_ht_needs_page
#define ht_needs_replace chief_ht_needs_replace
#define ht_needs_result chief_ht_needs_result
#define ht_needs_scroll chief_ht_needs_scroll
#define ht_needs_scroll_end chief_ht_needs_scroll_end
#define ht_needs_scroll_reset chief_ht_needs_scroll_reset
#define ht_needs_send chief_ht_needs_send
#define ht_needs_tick chief_ht_needs_tick
#define ht_needs_turn chief_ht_needs_turn
#define ht_raster chief_ht_raster
#define ht_rgb chief_ht_rgb
#define ht_run_bounds chief_ht_run_bounds
#define ht_scene_clear chief_ht_scene_clear
#define ht_utf8_next chief_ht_utf8_next
