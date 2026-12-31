// The approved table of #6433, a function for each row, on the dial's own rule file.
#include "../main/ui/habitat/glass.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define MIN 60000u
static ht_glass_t linked_dial(uint32_t now) {
    ht_glass_t g = {0};
    ht_glass_link(&g, true, now);
    ht_glass_session(&g, now);
    return g;
}
static ht_glass_t unlocked(uint32_t now) {
    ht_glass_t g = linked_dial(now);
    ht_glass_wake(&g, false);
    g.news = now;
    return g;
}
// Asked once a second as the render loop does, with no touch since `from`: the first second it says other than stay.
static uint32_t until(ht_glass_t *g, uint32_t from, uint32_t max, ht_glass_due_t want) {
    for (uint32_t t = 0; t <= max; t += 1000) {
        ht_glass_due_t due = ht_glass_due(g, from + t, t, false);
        if (due != HT_GLASS_STAY) { assert(due == want); return t; }
    }
    return UINT32_MAX;
}
static void unlocked_stays_lit(void) {
    ht_glass_t g = unlocked(1000);
    g.rest = true;   // the clock is up: nothing turns it dark, for a day
    assert(until(&g, 1000, 24 * 60 * MIN, HT_GLASS_SLEEP) == UINT32_MAX);
}
static void chief_never_rests(void) {
    ht_glass_t g = unlocked(1000);
    g.chief = true;
    assert(until(&g, 1000, 24 * 60 * MIN, HT_GLASS_REST) == UINT32_MAX);
    ht_glass_lock(&g);   // the lock turns it dark as ever
    assert(until(&g, 1000, 20 * MIN, HT_GLASS_SLEEP) != UINT32_MAX);
}
static void ten_minutes_rest(void) {
    ht_glass_t g = unlocked(1000);
    assert(until(&g, 1000, 20 * MIN, HT_GLASS_REST) == 10 * MIN);
    // Something new, or a touch, starts the ten minutes again.
    g.news = 1000 + 9 * MIN;
    assert(ht_glass_due(&g, 1000 + 10 * MIN, 10 * MIN, false) == HT_GLASS_STAY);
    assert(ht_glass_due(&g, 1000 + 19 * MIN, 5 * MIN, false) == HT_GLASS_STAY);
    assert(ht_glass_due(&g, 1000 + 19 * MIN, 19 * MIN, false) == HT_GLASS_REST);
}
static void locked_minute(void) {
    ht_glass_t g = unlocked(1000);
    g.off = true;
    ht_glass_lock(&g);
    assert(g.locked && g.heard && !g.off);   // so the unlock lights it
    // Lit by an alert or a touch: a minute, from the last of either. A new turn is no alert.
    ht_glass_alert(&g, 5000);
    assert(until(&g, 5000, 5 * MIN, HT_GLASS_SLEEP) == MIN);
    ht_glass_alert(&g, 5000 + 50000);
    g.news = 5000 + 100000;
    assert(ht_glass_due(&g, 5000 + 100000, 100000, false) == HT_GLASS_STAY);
    assert(ht_glass_due(&g, 5000 + 110000, 110000, false) == HT_GLASS_SLEEP);
    assert(ht_glass_due(&g, 5000 + 110000, 10000, false) == HT_GLASS_STAY);
    assert(ht_glass_due(&g, 5000 + 110000, 110000, true) == HT_GLASS_STAY);   // dark already
}
static void unlock_lights(void) {
    ht_glass_t g = unlocked(1000);
    ht_glass_lock(&g);
    assert(ht_glass_wake(&g, true) && !g.locked);
    assert(!ht_glass_wake(&g, false));   // lit: nothing to do
    // The computer slept while locked, so the unlock is heard as the new session's first word.
    ht_glass_lock(&g);
    ht_glass_session(&g, 9000);
    assert(ht_glass_wake(&g, true));
}
static void button_off(void) {
    ht_glass_t g = unlocked(1000);
    g.off = true;
    // A link that blinked says the state again. Nobody unlocked anything.
    ht_glass_session(&g, 2000);
    assert(!ht_glass_wake(&g, true) && g.heard);
    // A second one in the session is an unlock.
    assert(ht_glass_wake(&g, true));
}
static void computer_gone(void) {
    ht_glass_t g = unlocked(1000);
    uint32_t at = 1000 + 60 * MIN;
    g.rest = true;
    ht_glass_link(&g, false, at);   // an hour untouched: five minutes from here, not at once
    assert(ht_glass_due(&g, at, 60 * MIN, false) == HT_GLASS_STAY);
    assert(ht_glass_due(&g, at + 5 * MIN, 65 * MIN, false) == HT_GLASS_STAY);
    assert(ht_glass_due(&g, at + 5 * MIN + 1, 65 * MIN, false) == HT_GLASS_SLEEP);
    // Back: the daemon's first word lights it, or keeps it dark.
    ht_glass_t locked = g;
    ht_glass_link(&g, true, at + 8 * MIN); ht_glass_session(&g, at + 8 * MIN);
    assert(ht_glass_wake(&g, true));
    ht_glass_link(&locked, true, at + 8 * MIN); ht_glass_session(&locked, at + 8 * MIN);
    ht_glass_lock(&locked);
    assert(ht_glass_due(&locked, at + 9 * MIN, 69 * MIN, true) == HT_GLASS_STAY);
    // Off by the button, then the computer gone past five minutes: it lights with the link, as any other.
    g = unlocked(1000); g.off = true;
    ht_glass_link(&g, false, 2000);
    ht_glass_due(&g, 2000 + 5 * MIN, 5 * MIN, true); assert(g.off);
    ht_glass_due(&g, 2001 + 5 * MIN, 5 * MIN, true); assert(!g.off);
}
static void never_heard(void) {
    // No app tells of a lock: the 5-minute sleep there always was, linked or not, alert or not, and no clock.
    ht_glass_t g = linked_dial(1000);
    assert(ht_glass_due(&g, 1000 + 5 * MIN, 5 * MIN, false) == HT_GLASS_STAY);
    assert(ht_glass_due(&g, 1001 + 5 * MIN, 5 * MIN + 1, false) == HT_GLASS_SLEEP);
    ht_glass_alert(&g, 1000 + 4 * MIN);
    assert(ht_glass_due(&g, 1001 + 5 * MIN, 5 * MIN + 1, false) == HT_GLASS_SLEEP);
    ht_glass_link(&g, false, 1000 + 4 * MIN);
    assert(ht_glass_due(&g, 1001 + 5 * MIN, 5 * MIN + 1, false) == HT_GLASS_SLEEP);
    // Its first word starts the table.
    g = linked_dial(1000);
    assert(ht_glass_wake(&g, true));
    assert(ht_glass_due(&g, 1000 + 9 * MIN, 9 * MIN, false) == HT_GLASS_STAY);
    // The daemon started again under a glass lit for hours: five minutes for the word to come, not dark at once.
    ht_glass_session(&g, 1000 + 120 * MIN);
    assert(!g.heard && ht_glass_due(&g, 1000 + 121 * MIN, 121 * MIN, false) == HT_GLASS_STAY);
    assert(ht_glass_due(&g, 1001 + 125 * MIN, 125 * MIN, false) == HT_GLASS_SLEEP);
}
static void clock_wraps(void) {
    const uint32_t at = UINT32_MAX - 2 * MIN;   // the 49.7 days pass inside each wait
    ht_glass_t g = unlocked(at);
    assert(until(&g, at, 20 * MIN, HT_GLASS_REST) == 10 * MIN);
    ht_glass_lock(&g); ht_glass_alert(&g, UINT32_MAX - 1000);
    assert(until(&g, UINT32_MAX - 1000, 5 * MIN, HT_GLASS_SLEEP) == MIN);
}
static void clock_moves(void) {
    // Every minute somewhere else, within 12 px, and over a night no place for more than a few minutes.
    static uint16_t at[25][25];
    memset(at, 0, sizeof at);
    int px = 99, py = 99;
    for (uint32_t m = 0; m < 600; m++) {
        int x, y; ht_glass_shift(m, &x, &y);
        assert(abs(x) <= 12 && abs(y) <= 12 && (x != px || y != py));
        assert(++at[x + 12][y + 12] <= 2);
        px = x; py = y;
    }
}
int main(void) {
    unlocked_stays_lit(); ten_minutes_rest(); chief_never_rests(); locked_minute(); unlock_lights(); button_off(); computer_gone();
    never_heard(); clock_wraps(); clock_moves();
    puts("glass: PASS (unlocked, rest, locked, unlock, button, computer gone, lock never heard, wrap, clock shift)");
}
