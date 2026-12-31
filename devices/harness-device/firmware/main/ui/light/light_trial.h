#pragma once
// A trial image alone (idf.py -DDEVICE_LIGHT_TRIAL=1): Chief's light on the glass from the start on, going through all it can do by itself, with what each costs in the log.
// A touch, the side button or ten minutes end it, and the dial is as it always is until its next start.
// Put in over the cable it never confirms itself (fw_update.c): unplugged and plugged in again, the dial has the image before it.
#include <stdbool.h>
#include <stdint.h>

void light_trial_start(void);   // before anything else takes the chip's own memory
bool light_trial_on(void);
bool light_trial_end(void);     // true where it was on until now
void light_trial_ask(uint32_t now_ms);   // the light as it is now. Render task
void light_trial_count(uint32_t raster_us, uint32_t frame_us, uint32_t misses);   // a picture went out
