// The notification beep's PCM at AUDIO_SAMPLE_RATE, mono 16-bit: 20 ms of silence, then 3 tones of 80 ms at 2 kHz
// with 60 ms gaps. Pure (no ESP-IDF), so the host tests render it.
#pragma once

#include <stddef.h>
#include <stdint.h>

#include "audio/audio_capture.h"

// The tones' peak sample; the speaker volume sets how loud it plays.
#define BEEP_AMP 6000

// The whole beep's length in samples.
size_t beep_tone_samples(void);

// Writes samples [offset, offset + count) of the beep into out; any split into blocks gives the same beep.
void beep_tone_render(int16_t *out, size_t offset, size_t count);
