// Chief's words for the round dial's small speaker (main/chief/small_speaker.c): what it cannot play goes, nothing is cut off, each voice is as loud, and it is
// the same in blocks of 10 ms or 20.
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "small_speaker.h"

#define CHECK(c) do { if (!(c)) { printf("%s:%d: %s\n", __FILE__, __LINE__, #c); return 1; } } while (0)
enum { RATE = 16000, N = RATE, TOP = 26029 };   // 2 dB under full scale
static int16_t in[N], out[N], other[N];

static void plays(int16_t *to, size_t block)
{
    small_speaker_t s;
    small_speaker_starts(&s);
    memcpy(to, in, sizeof in);
    for (size_t at = 0; at < N; at += block) small_speaker(&s, to + at, at + block < N ? block : N - at);
}
static void tone(double hz, double size) { for (int i = 0; i < N; i++) in[i] = (int16_t)lrint(size * sin(2 * M_PI * hz * i / RATE)); }
static double rms(const int16_t *of, int from) { double sum = 0; for (int i = from; i < N; i++) sum += (double)of[i] * of[i]; return sqrt(sum / (N - from)); }
static double db(double hz, double size)   // what a tone comes out as
{
    tone(hz, size);
    plays(out, 320);
    return 20 * log10(rms(out, N / 2) / rms(in, N / 2));
}
static int highest(void) { int most = 0; for (int i = 0; i < N; i++) if (abs(out[i]) > most) most = abs(out[i]); return most; }

int main(void)
{
    // What is too quiet to be a word is not levelled: there the stages alone are heard.
    const double at_1k = db(1000, 60);
    CHECK(fabs(at_1k) < 1 && db(225, 60) < at_1k - 20 && fabs(db(450, 60) - at_1k + 3.3) < 1 && fabs(db(2500, 60) - at_1k - 5.6) < 1);
    // A voice comes to 10 dB under full scale, a quiet one too.
    CHECK(fabs(db(1000, 32768 * 0.1 * M_SQRT2) - 10) < 1);
    const double quiet = db(1000, 32768 * 0.0316 * M_SQRT2);
    CHECK(quiet > 14 && quiet < 21);
    // The loudest there is: held, and still a tone. What is left when the tone is taken out is its distortion.
    for (int hz = 400; hz < 8000; hz += 371) {
        tone(hz, 32767);
        plays(out, 320);
        CHECK(highest() <= TOP);
        double a = 0, b = 0, rest = 0;
        for (int i = N / 2; i < N; i++) { a += out[i] * sin(2 * M_PI * hz * i / RATE); b += out[i] * cos(2 * M_PI * hz * i / RATE); }
        a /= N / 4, b /= N / 4;
        for (int i = N / 2; i < N; i++) { const double d = out[i] - a * sin(2 * M_PI * hz * i / RATE) - b * cos(2 * M_PI * hz * i / RATE); rest += d * d; }
        CHECK(sqrt(rest / (N / 2)) < 0.02 * rms(out, N / 2));
    }
    // A peak out of nowhere is turned down before it comes, and no sample jumps.
    tone(1000, 2000);
    for (int i = 0; i < 40; i++) in[8000 + i] = (int16_t)(in[8000 + i] * 16);
    plays(out, 320);
    CHECK(highest() <= TOP && highest() > 20000);
    // Noise at full scale, in blocks of 10 ms or more of them: the same.
    srand(1);
    for (int i = 0; i < N; i++) in[i] = (int16_t)(rand() % 65536 - 32768);
    plays(out, 320);
    CHECK(highest() <= TOP);
    for (size_t block = 160; block < 1000; block += 160) { plays(other, block); CHECK(!memcmp(out, other, sizeof out)); }
    // Silence stays silence, and after a loud second too.
    memset(in + N / 2, 0, sizeof in / 2);
    plays(out, 320);
    for (int i = N * 3 / 4; i < N; i++) CHECK(abs(out[i]) <= 1);
    puts("small speaker: PASS (no lows, a lift where the ear is keen, a quiet voice as loud as another, never over the top)");
    return 0;
}
