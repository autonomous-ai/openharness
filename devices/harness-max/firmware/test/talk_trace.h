// A Talk's sound as numbers only (#5448): the peak-to-peak span of each 10 ms read as the recorder takes it, through
// the Pro's own meter (voice_level_feed: its 31/32 release a read), to the envelope Talk samples every 100 ms. No
// audio: the spans are reasoned, until the first flash measures real ones (max_talk_levels_take's log line).
#pragma once
#include <stdint.h>

#include "audio/voice_buffer.h"

typedef struct { uint32_t span; unsigned ms; } talk_run_t;   // a span (0..65534) held for ms, a multiple of 10

// A quiet room: under the meter's benched silence (64).
static const talk_run_t TALK_QUIET[] = {{40, 300}, {70, 200}, {55, 500}, {30, 400}, {62, 600}};
// Speech at arm's length: syllables of 120-260 ms at 1,500-8,800 (the voice gate's 600 mean |x| is about 2,000-5,000
// peak to peak), short gaps between them, and one pause of 1.2 s.
static const talk_run_t TALK_SPEECH[] = {
    {60, 200},  {2600, 180}, {60, 100}, {6200, 220}, {60, 120},  {4100, 160}, {60, 300}, {8800, 200}, {60, 80},
    {3000, 150}, {60, 1200}, {5200, 240}, {60, 140}, {1500, 120}, {60, 200},  {7400, 260}, {60, 400}};
// Loud close speech.
static const talk_run_t TALK_LOUD[] = {{20000, 300}, {60, 100}, {30000, 250}, {60, 100}, {26000, 300}};

// The envelope every 100 ms of `runs`, into out (at most max). Returns how many.
static unsigned talk_envelopes(const talk_run_t *runs, unsigned n, uint32_t *out, unsigned max)
{
    voice_level_t meter = {0};
    unsigned k = 0, t = 0;
    for (unsigned r = 0; r < n; r++)
        for (unsigned ms = 0; ms < runs[r].ms; ms += 10) {
            const int16_t pcm[2] = {(int16_t)-(int32_t)(runs[r].span / 2), (int16_t)(runs[r].span - runs[r].span / 2)};
            (void)voice_level_feed(&meter, pcm, 2);
            t += 10;
            if (t % 100 == 0 && k < max) out[k++] = meter.envelope;
        }
    return k;
}
