// Whether somebody speaks (voice_buffer.c voice_activity_*), at the levels a Pro meets on a desk: a voice of 950 to 4,200 rms in
// rooms of 60 to 473. Heard within a quarter of a second, over within a third, and noise alone is nobody.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "audio/voice_buffer.h"
#include "desk.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d (room %d, voice %d): %s\n", __LINE__, room_rms, voice_rms, #c); abort(); } checks++; } while (0)
static int room_rms, voice_rms;
static unsigned learnt;
static voice_activity_t V;
static double hum;
static int t;
static bool feed(double (*sound)(int), double level)   // 10 ms of the room, and of that in it
{
    int16_t pcm[BLOCK];
    for (int i = 0; i < BLOCK; i++, t++) pcm[i] = desk_sample(desk_room(t) * room_rms + (sound ? sound(t) * level : 0) + hum);
    return voice_activity_feed(&V, pcm, BLOCK);
}
static bool block(bool speaks) { return feed(speaks ? desk_voice : NULL, voice_rms); }
static double knock(int at) { return desk_knock(at % FS, 60); }   // one a second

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
        CHECK(!V.heard);
        stop();
        for (unsigned v = 0; v < 3; v++) {
            voice_rms = voices[v];
            for (int quiet = 0; quiet < 80; quiet += 40) {   // they speak at once, or after a moment
                start();
                for (int i = 0; i < quiet; i++) CHECK(!block(false));
                t = 0;
                int first = -1, last = -1;
                for (int i = 0; i < 300; i++) if (block(true)) { if (first < 0) first = i; else CHECK(i - last < 80); last = i; }   // no gap that would end their words
                CHECK(first >= 0 && first <= 35 && V.heard);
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
    CHECK(heard && V.heard);
    // The desk of 2026-12-29: a room of 134 to 144 as the Pro measures it, and what is in it is as loud as who sits there.
    // Knocks and keys are nobody, however many; a "Hi." is somebody.
    room_rms = 300; learnt = 0;
    start();
    for (int i = 0; i < 300; i++) (void)block(false);
    stop();
    CHECK(learnt / 16 >= 125 && learnt / 16 <= 155);
    for (int level = 1000; level <= 12000; level += 1000) {
        start(); t = 0;
        for (int i = 0; i < 2000; i++) { (void)feed(knock, level); CHECK(!V.heard); }
        start(); t = 0;
        for (int i = 0; i < 2000; i++) { (void)feed(desk_keys, level); CHECK(!V.heard); }
    }
    for (voice_rms = 470; voice_rms <= 670; voice_rms += 50) {
        start();
        for (int i = 0; i < 100; i++) (void)block(false);
        t = 0;
        for (int i = 0; i < 25; i++) (void)block(true);   // one syllable, 250 ms
        CHECK(V.heard);
        start();
        CHECK(!V.heard);   // the next recording is another
    }
    // An offset of the converter is no sound.
    room_rms = 60; hum = 900;
    start();
    for (int i = 0; i < 400; i++) (void)block(false);
    for (int i = 0; i < 100; i++) CHECK(!block(false));
    hum = 0;
    int16_t none[BLOCK + 1] = {0};
    CHECK(!voice_activity_feed(&V, none, 0) && !voice_activity_feed(&V, none, BLOCK + 1));

    // The microphone's own start: full scale for 64 or 77 ms, wherever in its first tenth of a second. That, what came before it
    // and 20 ms after it are forgotten; without it nothing is, nor for a voice that is too loud.
    for (int samples = 1020; samples <= 1232; samples += 212) {
        for (int at = 0; at <= 1600; at += 80) {
            voice_start_t begin = {0};
            int forgot = 0;
            for (int n = 0; n < 60; n++) {
                int16_t pcm[BLOCK];
                for (int i = 0; i < BLOCK; i++) { const int k = n * BLOCK + i; pcm[i] = k >= at && k < at + samples ? (k / 40 % 2 ? 32767 : -32768) : (int16_t)(300 * desk_noise()); }
                if (voice_start_feed(&begin, pcm, BLOCK)) forgot = n + 1;
            }
            CHECK(begin.over && forgot * BLOCK >= at + samples + 320 && forgot * BLOCK <= at + samples + 480);
            CHECK(begin.first == at + 1 && begin.last == at + samples && (int)begin.seen == forgot * BLOCK);
        }
    }
    for (int loud = 0; loud < 2; loud++) {
        voice_start_t begin = {0};
        for (int n = 0; n < 60; n++) {
            int16_t pcm[BLOCK];
            for (int i = 0; i < BLOCK; i++) pcm[i] = desk_sample(desk_voice(n * BLOCK + i) * (loud ? 14000 : 3000));
            CHECK(!voice_start_feed(&begin, pcm, BLOCK) && begin.over == (n >= 24));
        }
        CHECK(loud == (begin.last > 0));
    }
    voice_start_t broken = {0};   // a microphone that gives nothing else: after a second it is taken as it is
    int16_t full[BLOCK];
    for (int i = 0; i < BLOCK; i++) full[i] = 32767;
    for (int n = 0; n < 200; n++) CHECK(voice_start_feed(&broken, full, BLOCK) == (n < 100));
    printf("test_voice_activity: %d checks passed\n", checks);
    return 0;
}
