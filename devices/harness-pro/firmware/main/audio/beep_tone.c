// A gentle beep. Board V3 lost all power ~175 ms into a full-scale square beep that started at full amplitude
// (2026-12-07): the amp's current peaks with square edges and a hard start. So the amp gets a silent lead to settle,
// and each tone is a sine that ramps in and out.
#include "audio/beep_tone.h"

#define MS(n) (AUDIO_SAMPLE_RATE / 1000 * (n))
#define LEAD_SAMPLES MS(20)
#define TONE_SAMPLES MS(80)
#define GAP_SAMPLES MS(60)
#define RAMP_SAMPLES MS(10)
#define TONE_COUNT 3

// One period of a 2 kHz sine at 16 kHz: 8 samples, BEEP_AMP * sin(k * 45 degrees).
_Static_assert(AUDIO_SAMPLE_RATE == 16000, "the sine table is one 2 kHz period at 16 kHz");
#define SIN45 ((BEEP_AMP * 7071 + 5000) / 10000)   // BEEP_AMP * sin(45 degrees), rounded
static const int16_t k_sine[8] = {0, SIN45, BEEP_AMP, SIN45, 0, -SIN45, -BEEP_AMP, -SIN45};

size_t beep_tone_samples(void)
{
    return LEAD_SAMPLES + TONE_COUNT * TONE_SAMPLES + (TONE_COUNT - 1) * GAP_SAMPLES;
}

static int16_t sample_at(size_t n)
{
    if (n < LEAD_SAMPLES) return 0;
    size_t i = (n - LEAD_SAMPLES) % (TONE_SAMPLES + GAP_SAMPLES);
    if (i >= TONE_SAMPLES) return 0;
    // Linear envelope: 0 at the tone's first and last sample, full after RAMP_SAMPLES.
    size_t env = i < TONE_SAMPLES - 1 - i ? i : TONE_SAMPLES - 1 - i;
    if (env > RAMP_SAMPLES) env = RAMP_SAMPLES;
    return (int16_t)((int32_t)k_sine[i % 8] * (int32_t)env / RAMP_SAMPLES);
}

void beep_tone_render(int16_t *out, size_t offset, size_t count)
{
    for (size_t i = 0; i < count; i++) out[i] = sample_at(offset + i);
}

// One period of a 1 kHz sine: 16 samples, CHIME_AMP * sin(k * 22.5 degrees).
#define CHIME_AMP (BEEP_AMP / 2)
#define CHIME_SAMPLES MS(500)
#define PART(n) ((CHIME_AMP * (n) + 5000) / 10000)
static const int16_t k_chime[16] = {0, PART(3827), PART(7071), PART(9239), CHIME_AMP, PART(9239), PART(7071), PART(3827),
                                    0, -PART(3827), -PART(7071), -PART(9239), -CHIME_AMP, -PART(9239), -PART(7071), -PART(3827)};

size_t chime_tone_samples(void) { return LEAD_SAMPLES + CHIME_SAMPLES; }

static int16_t chime_at(size_t n)
{
    if (n < LEAD_SAMPLES || n >= LEAD_SAMPLES + CHIME_SAMPLES) return 0;
    const int64_t i = (int64_t)(n - LEAD_SAMPLES), left = CHIME_SAMPLES - 1 - i;
    const int64_t in = i < RAMP_SAMPLES ? i : RAMP_SAMPLES;   // it swells, and falls as a bell does: fast at first
    return (int16_t)(k_chime[i % 16] * in * left * left / ((int64_t)RAMP_SAMPLES * CHIME_SAMPLES * CHIME_SAMPLES));
}

void chime_tone_render(int16_t *out, size_t offset, size_t count)
{
    for (size_t i = 0; i < count; i++) out[i] = chime_at(offset + i);
}
