// beep_tone.c: the notification beep's PCM, a quiet lead then three sine tones with soft edges. Host-only, pure.
#include <assert.h>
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

static int period_peak(const int16_t *s)
{
    int peak = 0;
    for (int i = 0; i < 8; i++) if (abs(s[i]) > peak) peak = abs(s[i]);
    return peak;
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
        for (size_t i = 0; i < TONE; i++) assert(abs(s[i]) <= BEEP_AMP);
        assert(s[0] == 0);
        // Soft start and end: the per-period peak only rises over the first 10 ms and only falls over the last.
        for (size_t p = 8; p < RAMP; p += 8) assert(period_peak(s + p) >= period_peak(s + p - 8));
        for (size_t p = TONE - RAMP + 8; p + 8 <= TONE; p += 8) assert(period_peak(s + p) <= period_peak(s + p - 8));
        assert(abs(s[TONE - 1]) <= BEEP_AMP / 16);
        // The middle reaches the full peak, and as a sine: a full-amplitude period holds more than two values.
        const int16_t *mid = s + TONE / 2;
        assert(period_peak(mid) >= BEEP_AMP - 3);
        int distinct = 0;
        for (int i = 0; i < 8; i++) {
            int seen = 0;
            for (int j = 0; j < i; j++) seen |= mid[j] == mid[i];
            distinct += !seen;
        }
        assert(distinct > 2);
    }

    // play_beep renders 20 ms at a time: any block size gives the same beep.
    render_in_blocks(320);
    render_in_blocks(7);
    printf("beep_tone: ok\n");
    return 0;
}
