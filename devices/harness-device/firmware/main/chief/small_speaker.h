// Chief's words for the round dial's small speaker. Pure: a clip's samples in the order they are played.
#pragma once

#include <stddef.h>
#include <stdint.h>

enum { SPEAKER_AHEAD = 49 };   // a sample comes out 48 later, 3 ms at 16 kHz: so long before a peak it is turned down

typedef struct { float b0, b1, b2, a1, a2, z1, z2; } speaker_stage_t;
typedef struct {
    speaker_stage_t stage[3];
    float voice, word;   // how loud, as mean squares: the voice of the last half second, and the word that is said
    float most;          // the loudest 10 ms lately, in dB
    float up;            // the gain that levels it, in dB
    unsigned pause;      // tens of ms without a word
    float late[SPEAKER_AHEAD], bears[SPEAKER_AHEAD], turned[SPEAKER_AHEAD];   // the last samples; the gain each bears; and the gain that was let go up slowly
    float least, gain, sum;
    unsigned at;
} small_speaker_t;

void small_speaker_starts(small_speaker_t *);
void small_speaker(small_speaker_t *, int16_t *samples, size_t count);
