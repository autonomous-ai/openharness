// The one speaker and the one microphone, between the dial's two faces. They are today's (main/audio_capture.c), which lends them to Chief's driver
// (the Pro's audio/audio_capture.c, built with AUDIO_LENT) for as long as he is there. Whoever has them is alone with them.
#pragma once
#include <stdatomic.h>
#include <stdbool.h>

typedef struct {
    void *rx;               // i2s_chan_handle_t
    void *mic, *spk;        // esp_codec_dev_handle_t, both closed, and to be given back closed
    int amplifier;          // its pin, which opening `spk` raises and closing it lowers
    atomic_uint *overruns;  // counted from the driver's interrupt, also where nobody listens
} audio_codecs_t;
// Both on one task. The first waits for a recording or a chime of today's to be over; a chime that comes later is not heard, and a recording waits.
// False: no speaker or no microphone.
bool audio_codecs_lend(audio_codecs_t *out);
void audio_codecs_back(void);
