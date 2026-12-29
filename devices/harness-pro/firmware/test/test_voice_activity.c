// Whether somebody speaks (voice_buffer.c voice_activity_*), at the levels a Pro meets on a desk: a voice of 950 to 4,200 rms in
// rooms of 60 to 473. Heard within a quarter of a second, over within a third, and noise alone is nobody.
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "audio/voice_buffer.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d (room %d, voice %d): %s\n", __LINE__, room_rms, voice_rms, #c); abort(); } checks++; } while (0)
enum { FS = 16000, BLOCK = 160 };

static int room_rms, voice_rms;
static uint32_t seed = 11;
static double noise(void)   // about normal, deviation 1
{
    double sum = 0;
    for (int i = 0; i < 12; i++) { seed = seed * 1103515245u + 12345u; sum += (seed >> 8) / 16777216.0; }
    return sum - 6;
}

static unsigned learnt;
static voice_activity_t V;
static double hum, rumble;
static int t;
static bool block(bool speaks)   // 10 ms of the room, with or without somebody in it
{
    int16_t pcm[BLOCK];
    for (int i = 0; i < BLOCK; i++, t++) {
        rumble = rumble * .97 + noise() * .24;   // most of an office is low
        const double s = (double)t / FS, room = .5 * noise() + .6 * rumble + .4 * sin(6.2832 * 50 * s);
        const double syllable = .5 - .5 * cos(6.2832 * 4 * s);   // four a second, silent between them
        const double voice = (sin(6.2832 * 140 * s) + .7 * sin(6.2832 * 420 * s + 1) + .5 * sin(6.2832 * 1260 * s) + .3 * noise()) * syllable * 1.3;
        const double x = room * room_rms / 1.02 + (speaks ? voice * voice_rms : 0) + hum;
        pcm[i] = (int16_t)(x > 32767 ? 32767 : x < -32768 ? -32768 : x);
    }
    return voice_activity_feed(&V, pcm, BLOCK);
}
static void start(void) { voice_activity_start(&V, learnt); }
static void stop(void) { learnt = V.room; }

int main(void)
{
    static const int rooms[] = {60, 150, 237, 335, 473}, voices[] = {950, 1700, 4200};
    for (unsigned r = 0; r < 5; r++) {
        room_rms = rooms[r];
        voice_rms = 0;
        start();   // it was another room before, or none: it is learnt within a few seconds
        for (int i = 0; i < 600; i++) (void)block(false);
        for (int i = 0; i < 6000; i++) CHECK(!block(false));   // a minute of it
        stop();
        for (unsigned v = 0; v < 3; v++) {
            voice_rms = voices[v];
            for (int quiet = 0; quiet < 80; quiet += 40) {   // they speak at once, or after a moment
                start();
                for (int i = 0; i < quiet; i++) CHECK(!block(false));
                t = 0;
                int first = -1, last = -1;
                for (int i = 0; i < 300; i++) if (block(true)) { if (first < 0) first = i; else CHECK(i - last < 80); last = i; }   // no gap that would end their words
                CHECK(first >= 0 && first <= 35);
                for (int i = 0; i < 200; i++) if (block(false)) last = 300 + i;
                CHECK(last >= 230 && last < 334);   // the end of their words is known neither long before nor long after
                stop();
            }
        }
    }
    // Low words in a quiet room, that a threshold for an office missed.
    room_rms = 60; voice_rms = 330; learnt = 0;
    start();
    for (int i = 0; i < 100; i++) (void)block(false);
    int heard = 0;
    for (int i = 0; i < 100; i++) heard += block(true);
    CHECK(heard > 30);
    // An offset of the converter is no sound, and the finger's knock as the microphone opens is no word.
    room_rms = 60; hum = 900;
    start();
    for (int i = 0; i < 400; i++) (void)block(false);
    for (int i = 0; i < 100; i++) CHECK(!block(false));
    hum = 0;
    start();
    int16_t knock[BLOCK];
    for (int i = 0; i < BLOCK; i++) knock[i] = i % 16 < 8 ? 32767 : -32768;
    for (int i = 0; i < 12; i++) CHECK(!voice_activity_feed(&V, knock, BLOCK));
    for (int i = 0; i < 100; i++) CHECK(!block(false));
    CHECK(!voice_activity_feed(&V, knock, 0) && !voice_activity_feed(&V, knock, BLOCK + 1));
    printf("test_voice_activity: %d checks passed\n", checks);
    return 0;
}
