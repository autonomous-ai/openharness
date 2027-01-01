// The device's own settings, in NVS.
//
// Local display, sound and voice-language preferences. Everything this file
// used to hold — the WiFi networks, the backend URL, the device
// token, the SDS provisioning blob, the E2EE identity and its pinned peers, the last-selected machine —
// existed so the device could find a network and prove who it was to a backend. A cable answers both, and
// the account lives on the computer at the other end of it.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define CFG_VLANG_MAX 8    // "en" / "vi" + nul, with room

// Open NVS and read the settings into RAM. Call once, early — everything below is a no-op until it has run. The loads
// below read RAM, never NVS; a save writes NVS only when the value changed (#5477).
void config_store_init(void);

// A brightness slider drag saves many levels a second: at most one brightness commit a second, the last level written
// by config_store_tick once its second is up. A power cut or a fault reset within that second keeps the level before.
#define CONFIG_BRIGHT_COMMIT_MS 1000
// The brightness held back by the bound, committed once its second is up. The cable reader's tick calls it.
void config_store_tick(void);
// What is held back, committed now. Every planned restart calls it first (the update's, the rollback's).
void config_store_flush(void);

// Screen brightness, 0..100. The dim overlay is applied by the UI; this only remembers the level.
uint8_t config_load_brightness(void);
void    config_save_brightness(uint8_t level);

// Starts muted. The saved preference survives firmware updates.
bool config_load_muted(void);
bool config_save_muted(bool muted);

// What the speaker knows of the port (audio/speech_power.h), as it packs it.
uint64_t config_load_speech(void);
void     config_save_speech(uint64_t kept);

// The agents that are pinned on Live, in their order: ids with their nul. Loaded once, as the app starts; anything odd in the store is no pins. A save
// waits for nothing: config_store_tick writes it, on the cable reader's task, or config_store_flush. One that failed is tried again once a second.
#define CFG_PINS_MAX 32   // 1.5 KB of the 20 KB that the store has for all
#define CFG_PIN_BYTES 48
int  config_load_pins(char ids[CFG_PINS_MAX][CFG_PIN_BYTES]);
void config_save_pins(const char (*ids)[CFG_PIN_BYTES], int n);

// The voice language the device captures in. The daemon PROPOSES one from the computer's locale on every
// `welcome`; once the user has picked here, this wins — the person holding the device may well speak
// something other than the laptop is set to.
void config_load_voicelang(char *out, size_t cap);
// Pro uses the same en/vi choice for its built-in interface. False means the
// preference was not durably saved; leave a retry available in the picker.
bool config_save_voicelang(const char *lang);
