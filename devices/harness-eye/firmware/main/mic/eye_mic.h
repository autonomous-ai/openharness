// The mic: the Watcher's ES7243E on I2S0, recording 16 kHz, 16-bit mono into the buffer of one listen.
#pragma once

#include <stdint.h>

#include "core/eye_post.h"

// The ES7243E's PGA step, 3 dB each (0..14; 10 is 30 dB): the gain #5153's probe heard the Pro's beep with at 0.5 m.
// Set on the bench (Task 20).
#define EYE_MIC_GAIN 10

// After eye_board_boot (its I2C bus). Sets up I2S0 and the mic's task; nothing records until eye_mic_start.
void eye_mic_init(eye_post_fn post);
// Records `bytes` into buf, posting an EV_PCM of `gen` per 4096 B as they fill (the last one shorter), or EV_MIC_FAIL.
// The mic owns buf from here: eye_mic_stop frees it. A NULL buf (its allocation failed) posts EV_MIC_FAIL.
void eye_mic_start(uint32_t gen, uint8_t *buf, uint32_t bytes);
// Returns when the mic's task writes and posts no more, then frees the buffer. Bounded at 500 ms: past it the mic may
// still be recording, so it logs `eye mic stuck` and aborts, and the reboot stops I2S0.
void eye_mic_stop(void);
