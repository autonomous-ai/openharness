// beep_tone.c: the notification beep's PCM, a quiet lead then three sine tones with soft edges. Host-only, pure.
#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "audio/beep_tone.h"

#define MS(n) ((size_t)(AUDIO_SAMPLE_RATE / 1000 * (n)))
#define LEAD MS(20)
#define TONE MS(80)
#define GAP MS(60)
#define RAMP MS(10)
#define TOTAL (LEAD + 3 * TONE + 2 * GAP)

static int16_t whole[TOTAL];

static size_t tone_start(int t) { return LEAD + (size_t)t * (TONE + GAP); }

// The tone as specified, in floating point and apart from beep_tone.c's table: a 2 kHz sine of peak BEEP_AMP under a
// linear envelope that is 0 at the tone's first and last sample and full from RAMP samples in to RAMP before the end.
static double spec_tone(size_t i)
{
    const double pi = 3.14159265358979323846;
    size_t edge = i < TONE - 1 - i ? i : TONE - 1 - i;
    double env = edge < RAMP ? (double)edge / RAMP : 1.0;
    return BEEP_AMP * env * sin(2 * pi * 2000 * (double)i / AUDIO_SAMPLE_RATE);
}

static void all_zero(size_t from, size_t n)
{
    for (size_t i = 0; i < n; i++) assert(whole[from + i] == 0);
}

static void render_in_blocks(size_t block)
{
    static int16_t got[TOTAL];
    memset(got, 0x55, sizeof got);
    for (size_t off = 0; off < TOTAL; off += block) {
        size_t n = TOTAL - off < block ? TOTAL - off : block;
        beep_tone_render(got + off, off, n);
    }
    assert(memcmp(got, whole, sizeof whole) == 0);
}

int main(void)
{
    assert(beep_tone_samples() == TOTAL);
    beep_tone_render(whole, 0, TOTAL);

    // The amp settles in silence before the first tone; the gaps are silent.
    all_zero(0, LEAD);
    all_zero(tone_start(0) + TONE, GAP);
    all_zero(tone_start(1) + TONE, GAP);

    for (int t = 0; t < 3; t++) {
        const int16_t *s = whole + tone_start(t);
        // Silent at the first and last sample, never above the peak, and within 2 of the spec at every sample (the
        // table's rounding and the integer division): a hard start or end, another pitch or a square wave fails.
        assert(s[0] == 0 && s[TONE - 1] == 0);
        for (size_t i = 0; i < TONE; i++) {
            assert(abs(s[i]) <= BEEP_AMP);
            assert(fabs(s[i] - spec_tone(i)) <= 2);
        }
    }

    // play_beep renders 20 ms at a time: any block size gives the same beep.
    render_in_blocks(320);
    render_in_blocks(7);

    printf("beep_tone: ok\n");
    return 0;
}
