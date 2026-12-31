#include "small_speaker.h"

#include <math.h>

#define RATE 16000.0f
// What is under LOW_HZ moves the cone and is not heard from it: a Butterworth of the fourth order. And a lift where the ear is keen and the consonants are.
#define LOW_HZ 450.0f
#define LIFT_HZ 2500.0f
#define LIFT_DB 6.0f
#define LIFT_WIDTH 1.0f
// The level, all in dB of full scale: the voice comes to LEVEL, slowly; and a word that is off it has 3 dB of each 5 made up, at once.
#define LEVEL -10.0f
#define VOICE_MOST 24.0f
#define VOICE_LEAST -12.0f
#define WORD_MOST 9.0f
#define BEGINS -20.0f      // as loud a voice is taken to be until it is heard
#define SILENCE -45.0f     // no word is under this,
#define UNDER 20.0f        // … nor so much under the loudest lately, which is forgotten by
#define FORGETS 0.03f      // … so much in 10 ms
#define HOLDS 15           // a pause so long, 150 ms, is within the words: the gain stays. In a longer one it goes down, so no hiss comes up,
#define SINKS 1.5f         // … by so much in 10 ms
enum { PART = 160 };       // 10 ms: what is levelled at a time
#define MOST 26029.0f      // 2 dB under full scale: nothing leaves the limiter over this
#define BACK (1 / 960.0f)  // how much of what is missing the gain comes back with each sample: 60 ms

// R. Bristow-Johnson's formulas.
static speaker_stage_t without_lows(float width)
{
    const float w = 2 * (float)M_PI * LOW_HZ / RATE, a = sinf(w) / 2 / width, c = cosf(w), n = 1 + a;
    return (speaker_stage_t){.b0 = (1 + c) / 2 / n, .b1 = -(1 + c) / n, .b2 = (1 + c) / 2 / n, .a1 = -2 * c / n, .a2 = (1 - a) / n};
}
static speaker_stage_t lift(void)
{
    const float up = powf(10, LIFT_DB / 40), w = 2 * (float)M_PI * LIFT_HZ / RATE, a = sinf(w) / 2 / LIFT_WIDTH, c = cosf(w), n = 1 + a / up;
    return (speaker_stage_t){.b0 = (1 + a * up) / n, .b1 = -2 * c / n, .b2 = (1 - a * up) / n, .a1 = -2 * c / n, .a2 = (1 - a / up) / n};
}

static float within(float x, float least, float most) { return x < least ? least : x > most ? most : x; }
static float in_db(float square) { return 10 * log10f(square + 1e-12f); }

static float levels(const small_speaker_t *s)
{
    const float slow = within(LEVEL - in_db(s->voice), VOICE_LEAST, VOICE_MOST);
    const float quick = within((LEVEL - in_db(s->word) - slow) * 0.6f, -WORD_MOST, WORD_MOST);
    return within(slow + quick, VOICE_LEAST, VOICE_MOST);
}

void small_speaker_starts(small_speaker_t *s)
{
    *s = (small_speaker_t){.stage = {without_lows(0.541196f), without_lows(1.306563f), lift()}, .voice = powf(10, BEGINS / 10), .word = powf(10, BEGINS / 10),
                           .most = BEGINS + 6, .least = 1, .gain = 1, .sum = SPEAKER_AHEAD};
    s->up = levels(s);
    for (int i = 0; i < SPEAKER_AHEAD; i++) s->bears[i] = s->turned[i] = 1;
}

static float next_level(small_speaker_t *s, float square)   // the gain at the end of a part that is as loud as this
{
    const float loud = in_db(square);
    s->most = loud > s->most - FORGETS ? loud : s->most - FORGETS;
    if (loud > SILENCE && loud > s->most - UNDER) {
        s->voice += (square - s->voice) * 0.0198f;                          // half a second
        s->word += (square - s->word) * (square > s->word ? 0.632f : 0.1175f);   // up in 10 ms, down in 80
        s->pause = 0;
        return levels(s);
    }
    if (++s->pause <= HOLDS || s->up <= 0) return s->up;
    const float to = within(levels(s), VOICE_LEAST, 0);
    return s->up <= to ? s->up : s->up - SINKS > to ? s->up - SINKS : to;
}

// The gain is the least that any of the last 3 ms bears, let go up slowly, and the mean of that over the next 3 ms: so it is down as the peak comes out, with no step in it.
static float limited(small_speaker_t *s, float x)
{
    const float size = x < 0 ? -x : x, bears = size > MOST ? MOST / size : 1, gone = s->bears[s->at];
    s->bears[s->at] = bears;
    if (bears <= s->least) {
        s->least = bears;
    } else if (gone <= s->least) {
        s->least = 1;
        for (int i = 0; i < SPEAKER_AHEAD; i++) if (s->bears[i] < s->least) s->least = s->bears[i];
    }
    s->gain += (1 - s->gain) * BACK;
    if (s->gain > s->least) s->gain = s->least;
    s->sum += s->gain - s->turned[s->at];
    s->turned[s->at] = s->gain;
    s->late[s->at] = x;
    s->at = (s->at + 1) % SPEAKER_AHEAD;
    if (!s->at) {   // added up anew each round: a float's rests would gather
        s->sum = 0;
        for (int i = 0; i < SPEAKER_AHEAD; i++) s->sum += s->turned[i];
    }
    return s->late[s->at] * s->sum * (1.0f / SPEAKER_AHEAD);
}

void small_speaker(small_speaker_t *s, int16_t *samples, size_t count)
{
    for (size_t from = 0, n; from < count; from += n) {
        float part[PART], square = 0;
        n = count - from < PART ? count - from : PART;
        for (size_t i = 0; i < n; i++) {
            float x = samples[from + i];
            for (speaker_stage_t *k = s->stage; k < s->stage + 3; k++) {
                const float y = k->b0 * x + k->z1;
                k->z1 = k->b1 * x - k->a1 * y + k->z2;
                k->z2 = k->b2 * x - k->a2 * y;
                x = y;
            }
            part[i] = x;
            square += x * x;
        }
        const float was = s->up;
        s->up = next_level(s, square / n / (32768.0f * 32768.0f));
        float gain = powf(10, was / 20);
        const float step = powf(10, (s->up - was) / 20 / n);
        for (size_t i = 0; i < n; i++) {
            gain *= step;
            const float out = limited(s, part[i] * gain);
            samples[from + i] = (int16_t)(out > MOST ? MOST : out < -MOST ? -MOST : out);
        }
    }
}
