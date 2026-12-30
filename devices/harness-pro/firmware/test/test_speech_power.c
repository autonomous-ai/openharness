// How loud the speaker may be (main/audio/speech_power.c): by the supply at rest, by what took the power before, and what the flash is told of it.
#include <stdio.h>
#include <stdlib.h>

#include "audio/speech_power.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

static speech_power_t P;
static uint64_t flash;

// One clip from its first sample to its last, at `mv`. False: it was not a word. `dies`: the loudest that this port bears, and a clip over it ends in a start from nothing.
static unsigned worst;   // writes of the flash
static bool clip(unsigned told, unsigned mv, unsigned bears, unsigned *volume)
{
    const unsigned v = speech_power_volume(&P, told, mv);
    if (volume) *volume = v;
    if (!v) return false;
    if (speech_power_begins(&P, v, mv)) { flash = speech_power_kept(&P); worst++; }
    if (v > bears) {
        speech_power_starts(&P, flash, true);
        flash = speech_power_kept(&P);
        return false;
    }
    if (speech_power_over(&P, mv, true)) { flash = speech_power_kept(&P); worst++; }
    return true;
}

// As loud as told on a good port, softer the less it gives, and never none for that alone.
static void by_the_supply(void)
{
    P = (speech_power_t){0};
    CHECK(speech_power_volume(&P, 60, 4850) == 60 && speech_power_volume(&P, 60, 4685) == 60 && speech_power_volume(&P, 90, 4800) == 60 && speech_power_volume(&P, 40, 4800) == 40);
    CHECK(speech_power_volume(&P, 60, 4640) == 55 && speech_power_volume(&P, 60, 4600) == 50 && speech_power_volume(&P, 60, 4550) == 44 && speech_power_volume(&P, 35, 4600) == 35);
    unsigned was = 60;
    for (unsigned mv = 4800; mv >= 3000; mv--) {
        const unsigned is = speech_power_volume(&P, 60, mv);
        CHECK(is <= was && is >= SPEECH_LEAST);
        was = is;
    }
    CHECK(was == SPEECH_LEAST);
}

// On a good port the flash hears of the first clip after a start, and of no other: a year of talk is a few writes a day.
static void the_flash_lives(void)
{
    speech_power_starts(&P, flash = 0, true);
    worst = 0;
    for (int i = 0; i < 500; i++) CHECK(clip(60, 4800, 100, NULL));
    CHECK(worst == 2 && !(flash & 0xFF));
    for (int i = 0; i < 100; i++) CHECK(clip(45, 4800, 100, NULL));
    CHECK(worst == 2);
    // On a weak one each clip may be the one, and is told of before and after.
    for (int i = 0; i < 10; i++) CHECK(clip(60, 4580, 100, NULL));
    CHECK(worst == 22);
}

// Whatever a port bears, the Pro finds a voice for it, or none, within three restarts, and then restarts no more.
static void it_finds_its_voice(void)
{
    for (unsigned mv = 4400; mv <= 4900; mv += 20) for (unsigned bears = 20; bears <= 60; bears++) {
        speech_power_starts(&P, flash = 0, true);
        int restarts = 0, heard = 0;
        for (int i = 0; i < 25; i++) {
            unsigned v;
            const bool whole = clip(60, mv, bears, &v);
            heard += whole;
            restarts += !whole && v;
            if (i > 3 && mv < SUPPLY_GOOD_MV) CHECK(whole == (bears >= SPEECH_LEAST));
        }
        CHECK(restarts <= (mv < SUPPLY_GOOD_MV ? 3 : 4) && (heard >= 20) == (bears >= SPEECH_LEAST));
    }
}

// The Pro of 30 December: 4.60 V, where 60 took the power every time.
static void as_it_was(void)
{
    speech_power_starts(&P, flash = 0, true);
    unsigned v;
    CHECK(clip(60, 4600, 50, &v) && v == 50);
    // The same with a port that bears even less, and that is a good one again as the other device is gone.
    CHECK(!clip(60, 4600, 40, &v) && v == 50);
    CHECK(!clip(60, 4600, 40, &v) && v == 45);
    CHECK(clip(60, 4600, 40, &v) && v == 30);
    for (int i = 0; i < 50; i++) CHECK(clip(60, 4600, 40, &v) && v == 30);   // it does not try its luck again there
    for (int i = 0; i < 50; i++) CHECK(clip(60, 4800, 100, &v) && v == 60);
    CHECK(clip(60, 4620, 40, &v) && v == 30);   // and remembers, back on it
}

// Pulled out as it spoke, the Pro takes it for the voice: on a good port it is softer for three clips, and no longer.
static void a_plug_is_forgiven(void)
{
    speech_power_starts(&P, flash = 0, true);
    CHECK(clip(60, 4800, 100, NULL));
    for (int time = 0; time < 5; time++) {
        P.proven = 0;   // a start: its first clip is told of
        (void)speech_power_begins(&P, 60, 4800);
        flash = speech_power_kept(&P);
        speech_power_starts(&P, flash, true);
        unsigned v;
        int softer = 0;
        while (clip(60, 4800, 100, &v) && v < 60) { CHECK(v == 45); softer++; }
        CHECK(softer == (time ? 30 : 3));
    }
    // One that ended by a watchdog, or by an update, did not lose its power, and is no reason.
    (void)speech_power_begins(&P, 60, 4800);
    P.proven = 0;
    (void)speech_power_begins(&P, 60, 4800);
    speech_power_starts(&P, speech_power_kept(&P), false);
    CHECK(speech_power_volume(&P, 60, 4800) == 60 && !P.tries);
}

// It falls while it plays, and the Pro still lives: down a step at a time, until the supply is another.
static void it_falls(void)
{
    speech_power_starts(&P, 0, true);
    CHECK(speech_power_begins(&P, 60, 4800));
    CHECK(speech_power_falls(&P, 60, 4800) == 45 && speech_power_falls(&P, 45, 4800) == 30 && speech_power_falls(&P, 30, 4800) == 0);
    CHECK(speech_power_over(&P, 4800, false) && speech_power_volume(&P, 60, 4800) == 0 && speech_power_volume(&P, 60, 4900) == 60);
    speech_power_t q;
    speech_power_starts(&q, speech_power_kept(&P), true);
    CHECK(q.most == P.most && q.mv == P.mv && q.lost == P.lost && speech_power_volume(&q, 60, 4800) == 0);
}

int main(void)
{
    by_the_supply();
    the_flash_lives();
    it_finds_its_voice();
    as_it_was();
    a_plug_is_forgiven();
    it_falls();
    printf("test_speech_power: %d checks passed\n", checks);
    return 0;
}
