// boot_guard (#5470): the abnormal boots in a row, counted across resets in RTC memory, and the one action at three.
#include <assert.h>
#include <stdio.h>

#include "fw_update.h"   // the guard's pure half

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); return 1; } checks++; } while (0)

int main(void)
{
    // A power-on leaves RTC memory as garbage: no valid count, so zero, whatever the bytes say.
    CHECK(bg_next(false, 7, BG_END_ABNORMAL) == 0);
    // A clean end (an OTA restart, esptool's reset, a reflash) clears it; a brownout or usj.reset neither adds nor clears.
    CHECK(bg_next(true, 2, BG_END_CLEAN) == 0);
    CHECK(bg_next(true, 2, BG_END_BROWNOUT) == 2);
    CHECK(bg_next(true, 2, BG_END_USJ) == 2);
    // An OTA is never blocked: its restart is a clean end, whatever the count was.
    CHECK(bg_next(true, BG_LIMIT - 1, BG_END_CLEAN) == 0 && bg_act(bg_next(true, BG_LIMIT - 1, BG_END_CLEAN), true) == BG_STAY);
    CHECK(bg_next(true, 2, BG_END_ABNORMAL) == 3);
    CHECK(bg_next(true, 0xFFFFFFFFu, BG_END_ABNORMAL) == 0xFFFFFFFFu);   // saturates

    // The action: nothing below three; at three the other slot if it holds a valid image, else the hold.
    CHECK(bg_act(2, true) == BG_STAY);
    CHECK(bg_act(3, true) == BG_FALLBACK);
    CHECK(bg_act(3, false) == BG_HOLD);
    CHECK(bg_act(9, false) == BG_HOLD);

    // A forced loop, boot by boot, each row how the boot before it ended: a power-on boot that becomes good (that clears
    // the count) and then panics, then boots that panic before they are ever good. The third falls back; a usj.reset and
    // a brownout on the way change nothing.
    static const struct { bool valid; bg_end_t prev; bool good; bg_act_t want; } boots[] = {
        {false, BG_END_ABNORMAL, true,  BG_STAY},       // power-on (RTC garbage); good, then a panic
        {true,  BG_END_ABNORMAL, false, BG_STAY},       // 1
        {true,  BG_END_USJ,      false, BG_STAY},       // after a usj.reset: still 1
        {true,  BG_END_ABNORMAL, false, BG_STAY},       // 2
        {true,  BG_END_BROWNOUT, false, BG_STAY},       // after a brownout: still 2
        {true,  BG_END_ABNORMAL, false, BG_FALLBACK},   // 3: boot.fallback
    };
    uint32_t count = 0x5A5A5A5Au;
    for (unsigned i = 0; i < sizeof boots / sizeof boots[0]; i++) {
        count = bg_next(boots[i].valid, count, boots[i].prev);
        CHECK(bg_act(count, true) == boots[i].want);
        if (boots[i].good) count = 0;   // the boot became good (the confirm rule held): bg_good clears it
    }
    // A streak of usj.resets (#4851) never falls back, however long: it is the USB block on every image. Three or more in
    // a row before a good boot are their own kind in the boot line; a good boot, a clean or an abnormal end clear it, a
    // brownout leaves it.
    count = 0;
    uint32_t streak = 0;
    for (int i = 0; i < 6; i++) {
        count = bg_next(true, count, BG_END_USJ);
        streak = bg_usj_next(true, streak, BG_END_USJ);
        CHECK(bg_act(count, true) == BG_STAY && bg_act(count, false) == BG_STAY);
    }
    CHECK(count == 0 && streak == 6 && bg_usj_streak(streak) && !bg_usj_streak(2));
    CHECK(bg_usj_next(true, 4, BG_END_BROWNOUT) == 4);
    CHECK(bg_usj_next(true, 4, BG_END_CLEAN) == 0 && bg_usj_next(true, 4, BG_END_ABNORMAL) == 0);
    CHECK(bg_usj_next(false, 4, BG_END_USJ) == 1);   // a power-on's garbage, then a usj.reset: the first of a streak

    // The cable's hold after usj.reset (#4851's wedge): none without a streak, then 1 s doubling per usj.reset in a row, at
    // most 30 s, so a fault that each reopen's burst sets off again comes back slower and slower, never in a storm of
    // re-enumerations a Mac stops serving.
    CHECK(bg_usj_hold_ms(0) == 0);
    CHECK(bg_usj_hold_ms(1) == 1000 && bg_usj_hold_ms(2) == 2000 && bg_usj_hold_ms(3) == 4000);
    CHECK(bg_usj_hold_ms(4) == 6000 && bg_usj_hold_ms(40) == 6000 && bg_usj_hold_ms(UINT32_MAX) == 6000);
    // A restart on purpose waits as after the first usj.reset, and never less than after several.
    CHECK(bg_cable_hold_ms(false, 0) == 0 && bg_cable_hold_ms(true, 0) == 1000);
    CHECK(bg_cable_hold_ms(true, 1) == 1000 && bg_cable_hold_ms(true, 3) == 4000 && bg_cable_hold_ms(false, 2) == 2000);
    // Never near the daemon's silent-Pro rule (cli cableSession.ts: a new session that hears nothing from a known Pro for
    // 20 s resets it; silent again in the next, it asks for a replug and never reopens the port): the longest hold plus
    // the boot to the cable's start stays within BG_USJ_QUIET_BUDGET_MS, half the daemon's 20 s.
    for (uint32_t streak = 0; streak < 64; streak++)
        CHECK(bg_usj_hold_ms(streak) + PRO_BOOT_TO_CABLE_MAX_MS <= BG_USJ_QUIET_BUDGET_MS);
    CHECK(BG_USJ_QUIET_BUDGET_MS * 2 <= DAEMON_SILENT_PRO_MS);

    // The fallback's restart is a clean end: the other image starts from zero.
    CHECK(bg_next(true, count, BG_END_CLEAN) == 0);

    printf("test_boot_guard: %d checks ok\n", checks);
    return 0;
}
