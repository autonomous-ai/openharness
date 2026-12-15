// boot_guard (#5470): the abnormal boots in a row, counted across resets in RTC memory, and the one action at three.
#include <assert.h>
#include <stdio.h>

#include "boot_guard.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); return 1; } checks++; } while (0)

int main(void)
{
    // A power-on leaves RTC memory as garbage: no valid count, so zero, whatever the bytes say.
    CHECK(bg_next(false, 7, BG_END_ABNORMAL) == 0);
    // A clean end (an OTA restart, esptool's reset, a reflash) clears it; a brownout or usj.reset neither adds nor clears.
    CHECK(bg_next(true, 2, BG_END_CLEAN) == 0);
    CHECK(bg_next(true, 2, BG_END_IGNORED) == 2);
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
        {true,  BG_END_IGNORED,  false, BG_STAY},       // after a usj.reset: still 1
        {true,  BG_END_ABNORMAL, false, BG_STAY},       // 2
        {true,  BG_END_IGNORED,  false, BG_STAY},       // after a brownout: still 2
        {true,  BG_END_ABNORMAL, false, BG_FALLBACK},   // 3: boot.fallback
    };
    uint32_t count = 0x5A5A5A5Au;
    for (unsigned i = 0; i < sizeof boots / sizeof boots[0]; i++) {
        count = bg_next(boots[i].valid, count, boots[i].prev);
        CHECK(bg_act(count, true) == boots[i].want);
        if (boots[i].good) count = 0;   // the boot became good (the confirm rule held): bg_good clears it
    }
    // The fallback's restart is a clean end: the other image starts from zero.
    CHECK(bg_next(true, count, BG_END_CLEAN) == 0);

    printf("test_boot_guard: %d checks ok\n", checks);
    return 0;
}
