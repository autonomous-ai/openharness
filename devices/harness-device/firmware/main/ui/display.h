// Display bring-up: CO5300 AMOLED over QSPI + LVGL v9 port.
#pragma once

#include <stdbool.h>
#include <stdint.h>

// Initialize the QSPI bus, CO5300 panel and LVGL, add the PSRAM object pool,
// allocate internal-DMA draw buffers, and spawn the handler task.
void display_init(void);

// Set the AMOLED brightness (CO5300 DCS 0x51): 0x00 = dimmest, 0xFF = max. Applied live.
void display_set_brightness(uint8_t level);

// Lock/unlock the display mutex. ANY code that touches UI state from outside
// the render task (e.g. the cable tasks via ui_habitat.c) must hold this.
// `display_lock()` carries the caller's name so a wait past 2s can be logged with who is waiting and
// who is holding — see display_lock_at. The macro keeps every call site as it was.
void display_lock_at(const char *who);
#define display_lock() display_lock_at(__func__)
void display_unlock(void);

// Turn the AMOLED panel off / back on. `display_wake()` repaints the current screen and counts as activity. When the
// glass goes dark by itself is ui_habitat.c's to say (glass.h).
void display_sleep(void);
void display_wake(void);
bool display_is_asleep(void);
// Register a power hook: cb(false) fires on sleep, cb(true) on wake. Used by the UI screen-lock to arm
// re-lock on sleep and show the unlock overlay on wake. Runs under display_lock (recursive).
void display_set_power_cb(void (*cb)(bool on));
// Activity without a touch: a voice turn recording, uploading or processing, and an update.
void display_bump_activity(void);
// Milliseconds since the last activity: a touch, a wake or a bump.
uint32_t display_idle_ms(void);
// The resting clock's light (#6433): the panel at DISPLAY_REST_PERCENT, or lower where the person set it lower.
#define DISPLAY_REST_PERCENT 15
void display_dim(bool on);
