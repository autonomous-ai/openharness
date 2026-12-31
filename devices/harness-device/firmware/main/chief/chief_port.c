// What the Pro's app and cable ask of the Pro's own drivers, as this dial answers it. What is the same in both firmwares by name and by type (the
// settings, cable_link_send, the machine table) is today's, and is not here. What only the Pro's own tasks call (pro_app_start, its render pass,
// pro_cable_start) is not here either: nothing calls those, and the linker drops them.
#include "app/pro_app.h"
#include "audio/audio_capture.h"
#include "board/power.h"
#include "cable/cable_link.h"
#include "sys/config_store.h"
#include "sys/fw_update.h"
#include "sys/last_words.h"

#ifdef ESP_PLATFORM
#include "driver/usb_serial_jtag.h"
#endif

// ---- the cable: one port, one session, which are cable_client.c's ----------------------------------------------
#ifdef ESP_PLATFORM
bool cable_link_host_present(void) { return usb_serial_jtag_is_connected(); }
#endif
bool cable_link_send_update(uint8_t type, const uint8_t *payload, size_t n) { return cable_link_send(type, payload, n); }
bool cable_link_send_voice(uint8_t type, const uint8_t *payload, size_t n) { return cable_link_send(type, payload, n); }
bool cable_link_send_nowait(uint8_t type, const uint8_t *payload, size_t n) { return cable_link_send(type, payload, n); }
void cable_link_counters(uint32_t *corrupt, uint32_t *discarded) { *corrupt = *discarded = 0; }   // a frame that was lost shows in its number
void cable_link_reset_decoder(void) {}
bool cable_link_rx_pending(void) { return true; }   // so the Pro's cable never replugs the port by itself
void cable_link_replug(void) {}
void cable_link_set_log_framing(bool on) { (void)on; }   // the end of Chief's session is not the end of the dial's

// ---- the image, its last words and the settings are today's too ------------------------------------------------
void fw_update_tick(uint32_t now_ms) { (void)now_ms; }
void fw_update_abort(const char *why) { (void)why; }
bool fw_update_offer(const char *version, int size, const char *sha256_hex, bool busy) { (void)version; (void)size; (void)sha256_hex; (void)busy; return false; }
bool fw_update_unconfirmed(void) { return false; }
void fw_confirm_session_up(uint32_t now_ms) { (void)now_ms; }
void fw_confirm_session_down(void) {}
void last_words_report(void) {}
void last_words_phase(lw_task_t task, const char *phase) { (void)task; (void)phase; }
void last_words_rx(uint32_t ms) { (void)ms; }
void power_report(void) {}
void config_store_tick(void) {}
bool config_save_voicelang(const char *lang) { (void)lang; return false; }
void pro_display_set_brightness(uint8_t level) { (void)level; }

#ifdef ESP_PLATFORM
// ---- the speaker: not there yet --------------------------------------------------------------------------------
void audio_beep(void) {}
bool audio_beep_active(void) { return false; }
bool audio_speak(const int16_t *samples, uint32_t count, bool whole) { (void)samples; (void)count; (void)whole; return false; }
void audio_speak_more(uint32_t count, bool whole) { (void)count; (void)whole; }
void audio_speech_volume(unsigned percent) { (void)percent; }
bool audio_speech_ready(void) { return false; }
bool audio_supply(unsigned *mv, unsigned *volume, bool *took_power) { (void)mv; (void)volume; (void)took_power; return false; }
bool audio_speaking(void) { return false; }
bool audio_played(void) { return false; }
bool audio_speech_waits(void) { return false; }
unsigned audio_speech_level(void) { return 0; }
void audio_silence(void) {}
#endif
