// The chime's PCM path, pure (no ESP-IDF): the Pro's beep (beep_tone.c) in 20 ms blocks through the caller's output,
// so the host tests drive it with a fake. max_audio.c gives it the ES8311's DAC half and the amplifier.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "audio/audio_capture.h"

#define MAX_BEEP_BLOCK (AUDIO_SAMPLE_RATE / 50)   // 20 ms, as the Pro's TONE_BLOCK_SAMPLES

typedef struct {
    void *ctx;
    bool (*open)(void *ctx);                                // the DAC half and the amp on; false: no chime
    bool (*write)(void *ctx, const int16_t *pcm, size_t n); // one block, blocking; false: stop
    void (*close)(void *ctx);                               // the amp off, the DAC half closed
    bool (*mic_wants)(void *ctx);                           // the recorder has claimed the chip
} max_beep_io_t;

// Plays the beep through io: nothing at all when the recorder has claimed the chip or open fails; else it stops
// within one block of a claim or at a failed write, and closes once. block is the caller's scratch (off the stack).
// Returns the samples written.
size_t max_beep_play(const max_beep_io_t *io, int16_t block[MAX_BEEP_BLOCK]);
