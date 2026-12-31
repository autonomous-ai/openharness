// Whether somebody speaks (voice_buffer.c voice_activity_*), at the levels a Pro meets on a desk: a voice of 950 to 4,200 rms in
// rooms of 60 to 473. Heard within a quarter of a second, over within a third, and noise alone is nobody.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "audio/voice_buffer.h"
#include "desk.h"

static double desk_crowd(int t)   // of rms 1: seven people at once, each at a pitch and a pace of their own. It hums, and is never quiet
{
    static const double pitch[] = {98, 117, 131, 152, 176, 203, 221}, pace[] = {3.3, 4.1, 3.7, 4.6, 3.1, 4.9, 4.3};
    const double s = (double)t / FS;
    double sum = 0;
    for (int i = 0; i < 7; i++) {
        const double p = pitch[i] * s - .8 * cos(6.2832 * (1.1 + .1 * i) * s);
        sum += (.5 - .5 * cos(6.2832 * pace[i] * s + i)) * (sin(6.2832 * p) + .7 * sin(6.2832 * 3 * p + 1) + .5 * sin(6.2832 * 7 * p));
    }
    return sum / 1.51;
}

static int checks;
static bool near_them(const voice_activity_t *v, unsigned near) { return voice_activity_near(v, near) < 500; }
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d (room %d, voice %d): %s\n", __LINE__, room_rms, voice_rms, #c); abort(); } checks++; } while (0)
static int room_rms, voice_rms, crowd_rms;
static unsigned learnt;
static voice_activity_t V;
static double hum;
static int t;
static bool feed(double (*sound)(int), double level)   // 10 ms of the room, and of that in it
{
    int16_t pcm[BLOCK];
    for (int i = 0; i < BLOCK; i++, t++) pcm[i] = desk_sample(desk_room(t) * room_rms + (crowd_rms ? desk_crowd(t) * crowd_rms : 0) + (sound ? sound(t) * level : 0) + hum);
    return voice_activity_feed(&V, pcm, BLOCK);
}
static bool block(bool speaks) { return feed(speaks ? desk_voice : NULL, voice_rms); }
static double knock(int at) { return desk_knock(at % FS, 60); }   // one a second

static void start(void) { voice_activity_start(&V, learnt); }
static void stop(void) { learnt = V.room; }

// ---- whether people talk near the Pro while nobody records ----
static voice_room_t R;
static unsigned person;
static bool room(double (*sound)(int), double level)   // 10 ms, as the capture task feeds them
{
    (void)feed(sound, level);
    return voice_room_feed(&R, &V, voice_activity_near(&V, person) < 100);
}
static int room_for(double (*sound)(int), double level, int ms, bool until)   // after how many ms it is `until`; -1: never
{
    for (int i = 0; i < ms / 10; i++) if (room(sound, level) == until) return i * 10;
    return -1;
}
static void room_starts(void) { learnt = 0; person = 0; start(); R = (voice_room_t){0}; (void)room_for(NULL, 0, 6000, true); }
static double paper(int at) { return at % (FS / 2) < FS / 5 ? desk_noise() : 0; }
static double fan(int at) { return desk_noise() * .6 + .4 * sin(6.2832 * 95 * at / FS); }
static double turns;
static double sings(double hz)   // a tone of so many hertz just now, and what rings with it
{
    turns += hz / FS;
    return .9 * sin(6.2832 * turns) + .7 * sin(6.2832 * 2 * turns + 1) + .5 * sin(6.2832 * 3 * turns + 2) + .3 * desk_noise();
}
static double talker(int at)   // of rms 1: who speaks holds no tone: up and down by a seventh, nearly twice a second
{
    const double s = (double)at / FS;
    return sings(150 + 22 * sin(6.2832 * 1.7 * s)) * (1 - cos(6.2832 * 4 * s)) * .88;
}
static double compressor(int at) { const double s = (double)at / FS; return sings(99.6 * (1 - exp(-s / .35))) * (s < .3 ? 1.6 : 1 + .12 * sin(6.2832 * 1.4 * s)); }
static double pump(int at) { return sings(100) * (1 - cos(6.2832 * 3.1 * at / FS)) * .8; }
static double two_motors(int at) { return .6 * sings(98) * (1 + cos(6.2832 * 1.3 * at / FS)); }
static double lift(int at) { const double s = (double)at / FS; return sings(80 + 170 * (s < 8 ? s / 8 : 1)); }
static double tune(int at) { static const double notes[] = {131, 165, 196, 262, 220, 175}; return sings(notes[at / (FS / 4) % 6]); }

static void people_near(void)
{
    static const int rooms[] = {60, 150, 237, 335, 473}, voices[] = {950, 1700, 4200};
    crowd_rms = 0;
    for (unsigned r = 0; r < 5; r++) {
        room_rms = rooms[r];
        room_starts();
        CHECK(!R.talk && room_for(NULL, 0, 60000, true) < 0);   // a minute of an empty room
        static double (*const nobody[])(int) = {knock, desk_keys, paper, fan};
        for (int n = 0; n < 4; n++) for (int level = 1000; level <= 7000; level += 3000) {
            room_starts();
            CHECK(room_for(nobody[n], level, 60000, true) < 0);
        }
        // A machine that starts hums as a voice does until the room is learnt anew. Its pitch stands, or moves in one direction and slowly; a tune's jumps.
        static double (*const starts[])(int) = {compressor, pump, two_motors, lift, tune};
        for (int n = 0; n < 5; n++) for (int level = 700; level <= 4900; level += 2100) {
            room_starts();
            t = 0;
            CHECK(room_for(starts[n], level, 20000, true) < 0 && room_for(NULL, 0, 12000, true) < 0);
        }
        for (unsigned v = 0; v < 3; v++) {
            voice_rms = voices[v];
            room_starts();
            for (int hi = 0; hi < 4; hi++) CHECK(room_for(talker, voice_rms, 400, true) < 0 && room_for(NULL, 0, 8000, true) < 0);   // a "Hi." now and then
            room_starts();
            const int on = room_for(talker, voice_rms, 10000, true);
            CHECK(on >= 600);
            if (voice_rms < room_rms * 5 / 2) continue;   // hardly over the room: heard, and no more is asked
            CHECK(on < 4000);
            CHECK(room_for(talker, voice_rms, 10000 - on, false) < 0);
            CHECK(room_for(NULL, 0, 6000, false) < 0);              // a pause between two sentences
            CHECK(room_for(talker, voice_rms, 2000, false) < 0);
            const int off = room_for(NULL, 0, 15000, false);
            CHECK(off >= 9900 && off < 10500);
        }
    }
    // Others in a full office: with how loud they are known, those are none, and they themselves are.
    static const int crowds[] = {300, 800, 1190};
    for (unsigned c = 0; c < 3; c++) {
        room_rms = 100; voice_rms = 3150;
        room_starts();
        (void)room_for(talker, voice_rms, 1000, true);
        voice_activity_word(&V);
        person = V.theirs;
        CHECK(person);
        crowd_rms = crowds[c];
        R = (voice_room_t){0};
        voice_activity_start(&V, V.room);
        CHECK(room_for(NULL, 0, 60000, true) < 0);
        const int on = room_for(talker, voice_rms, 10000, true);
        CHECK(on >= 0 && on < 4000);
        crowd_rms = 0;
    }
}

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
    // A full office, as loud as the owner's (2026-12-29: 1,189 rms of it, 3,350 with a sentence in it): the ear hears no end of the
    // words until it knows whose they are. The computer makes them out a second's at a time, 0.25 s behind.
    for (int knows = 0; knows < 2; knows++) {
        static const int crowds[] = {300, 800, 1190};
        for (unsigned c = 0; c < 3; c++) {
            room_rms = 100; voice_rms = 3150; learnt = 0;
            start();
            crowd_rms = crowds[c]; t = 0;
            for (int i = 0; i < 500; i++) (void)block(false);
            int last = 0, longest = 0;
            for (int i = 0; i < 900; i++) {   // three seconds of theirs, and six of the others
                if (knows && i % 100 == 25 && i >= 100 && i <= 400) voice_activity_word(&V);
                if (block(i < 300)) { if (i < 300 && i > 130 && i - last > longest) longest = i - last; last = i; }
            }
            if (knows) CHECK(longest < 80 && last >= 270 && last < 340);   // no gap in their words, and their end is known at once
            else if (crowds[c] > 1000) CHECK(last > 850);                   // or never
            crowd_rms = 0;
        }
    }
    // In a quiet room they may go on as low as they like.
    room_rms = 60; voice_rms = 2600; learnt = 0;
    start();
    for (int i = 0; i < 200; i++) (void)block(false);
    for (int i = 0; i < 150; i++) (void)block(true);
    voice_activity_word(&V);
    voice_rms = 500;
    for (int i = 0, last = 0; i < 300; i++) if (block(true)) { CHECK(i - last < 80); last = i; } else CHECK(i - last < 80);
    // How long ago their voice was heard last, were a word made out now: a low one counts there, and half a second is the most.
    start();
    CHECK(voice_activity_since(&V) == 500);
    for (int i = 0; i < 200; i++) (void)block(false);
    for (int i = 0; i < 100; i++) (void)block(true);
    CHECK(voice_activity_since(&V) < 250);
    const unsigned since = voice_activity_since(&V);
    for (int i = 0; i < 20; i++) (void)block(false);
    CHECK(voice_activity_since(&V) >= 200 && voice_activity_since(&V) <= since + 200);
    for (int i = 0; i < 60; i++) (void)block(false);
    CHECK(voice_activity_since(&V) == 500);
    // Whose voice it is on an open line, by how loud their own first words were: somebody at a quarter of that is no voice of theirs however long they talk, and
    // their own is one within a fifth of a second, and its end is known at once.
    static const int ROOMS[] = {60, 250}, NEAR[] = {900, 2600, 7000};
    for (int r = 0; r < 2; r++) for (int n = 0; n < 3; n++) {
        room_rms = ROOMS[r]; voice_rms = NEAR[n]; learnt = 0;
        start();
        for (int i = 0; i < 150; i++) (void)block(false);
        for (int i = 0; i < 100; i++) (void)block(true);
        voice_activity_word(&V);
        const unsigned near = V.theirs;
        CHECK(near && near_them(&V, near));
        stop();
        start();                                 // the next recording: it knows nothing by itself
        CHECK(!near_them(&V, near));
        voice_rms = NEAR[n] / 4;
        for (int i = 0; i < 1000; i++) {
            (void)block(true);
            CHECK(!near_them(&V, near));
        }
        voice_rms = NEAR[n];
        int since = 0, after = 0;
        while (!near_them(&V, near)) { (void)block(true); CHECK(++since < 30); }
        for (int i = 0; i < 100; i++) (void)block(true);
        while (near_them(&V, near)) { (void)block(false); CHECK(++after < 60); }
        CHECK(after >= 45);
    }
    // Others go on behind their last word, and their words are made out one after the other. That teaches it nothing about how loud they are: no far voice becomes a near one by it.
    room_rms = 100; voice_rms = 3000; learnt = 0;
    start();
    for (int i = 0; i < 300; i++) { (void)block(true); if (i % 40 == 39) voice_activity_word(&V); }
    const unsigned they = V.theirs;
    voice_rms = 900;
    for (int i = 0; i < 1000; i++) {
        (void)block(true);
        if (i % 30 == 29) voice_activity_word(&V);
        if (i > 200) CHECK(V.theirs * 4 >= they * 3 && voice_activity_near(&V, V.theirs) == 500);
    }
    // Somebody who gets a little lower is still they, and is known as that.
    voice_rms = 2100;
    for (int i = 0; i < 400; i++) { (void)block(true); if (i % 30 == 29) voice_activity_word(&V); }
    CHECK(V.theirs < they * 9 / 10 && V.theirs * 2 > they && voice_activity_near(&V, V.theirs) < 500);
    people_near();
    printf("test_voice_activity: %d checks passed\n", checks);
    return 0;
}
