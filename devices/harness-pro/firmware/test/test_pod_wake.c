// pod_wake (#5465, #5553): the glass never goes dark because nobody touched it. Lit with nothing new for 10 min it shows
// the rest screen; lit while the computer is locked it goes dark again after a minute with no touch. An hour, minute by
// minute, with nobody there, and the awake minutes each hour.
#include <stdio.h>
#include <stdlib.h>

#include "pod/pod_wake.h"

static int fails;
#define CHECK(c)                                                                         \
    do {                                                                                 \
        if (!(c)) {                                                                      \
            fprintf(stderr, "%s:%d: CHECK(%s)\n", __FILE__, __LINE__, #c);               \
            fails++;                                                                     \
        }                                                                                \
    } while (0)

#define MIN 60000u

// The glass as pro_app drives it: a step a second, pod_wake_due asked while it is lit, from a touch at `start`. The rest
// screen starts the 10 minutes again (pro_app_glass_tick), so it is asked again 10 min on, not at every step. Each
// minute's middle: '#' lit, 'r' the rest screen, '.' dark.
static void hour(bool locked, uint32_t start, char marks[60], int *rests)
{
    bool dark = false, rest = false;
    uint32_t change = start;
    const uint32_t activity = start;
    *rests = 0;
    for (uint32_t t = start; t < start + 60 * MIN; t += 1000) {
        if (!dark) {
            switch (pod_wake_due(locked, t, change, activity)) {
                case POD_WAKE_SLEEP: dark = true; break;
                case POD_WAKE_REST:
                    *rests += !rest;
                    rest = true;
                    change = t;
                    break;
                case POD_WAKE_STAY: break;
            }
        }
        if ((t - start) % MIN == MIN / 2) marks[(t - start) / MIN] = dark ? '.' : rest ? 'r' : '#';
    }
}

// The first `minutes` marks are `first`, the rest `then`.
static void check_marks(const char *what, const char marks[60], int minutes, char first, char then)
{
    for (int i = 0; i < 60; i++) {
        const char want = i < minutes ? first : then;
        if (marks[i] != want) {
            fprintf(stderr, "%s, minute %d: %c, want %c\n", what, i, marks[i], want);
            fails++;
        }
    }
}

static void test_an_hour_with_nobody_there(void)
{
    char marks[60];
    int rests;
    // Unlocked: lit all hour, the rest screen from minute 10, shown once.
    hour(false, 1000000u, marks, &rests);
    check_marks("unlocked", marks, 10, '#', 'r');
    CHECK(rests == 1);
    // Locked, lit by a touch: dark again a minute on, and dark the rest of the hour.
    hour(true, 1000000u, marks, &rests);
    check_marks("locked", marks, 1, '#', '.');
    CHECK(rests == 0);
}

static void test_the_edges(void)
{
    // Unlocked: never dark on its own, a day untouched too; the rest screen at exactly 10 min unchanged, not a
    // millisecond before.
    CHECK(pod_wake_due(false, 10 * MIN, 0, 0) == POD_WAKE_REST);
    CHECK(pod_wake_due(false, 10 * MIN - 1, 0, 0) == POD_WAKE_STAY);
    CHECK(pod_wake_due(false, 24 * 60 * MIN, 24 * 60 * MIN - 1000, 0) == POD_WAKE_STAY);
    // Locked: dark at exactly a minute with no touch; a touch starts the minute again; the dark comes before the rest.
    CHECK(pod_wake_due(true, MIN, 0, 0) == POD_WAKE_SLEEP);
    CHECK(pod_wake_due(true, MIN - 1, 0, 0) == POD_WAKE_STAY);
    CHECK(pod_wake_due(true, 90000, 0, 30001) == POD_WAKE_STAY);
    CHECK(pod_wake_due(true, 90000, 0, 30000) == POD_WAKE_SLEEP);
    CHECK(pod_wake_due(true, 10 * MIN, 0, 0) == POD_WAKE_SLEEP);
    // The uptime counter wraps (49 days): the differences still hold.
    CHECK(pod_wake_due(false, 5 * MIN, 0xFFFFFFFFu - 5 * MIN, 5 * MIN) == POD_WAKE_REST);
    CHECK(pod_wake_due(true, 30000, 30000, 0xFFFFFFFFu - 30000) == POD_WAKE_SLEEP);
    // A stamp a millisecond after the clock was read (a touch's bump between the read and the call): no time has passed,
    // never 49 days, so the glass stays lit under the finger.
    CHECK(pod_wake_due(true, 1000, 1000, 1001) == POD_WAKE_STAY);
    CHECK(pod_wake_due(false, 1000, 1001, 1000) == POD_WAKE_STAY);
}

static void test_awake_minutes_an_hour(void)
{
    // The awake minutes each hour, for the log: 60 with nobody there (#5553), the rest screen is lit; it was 20 with the
    // timed wakes (#5465).
    pod_wake_hour_t h = {0};
    unsigned minutes = 99;
    int closed = 0;
    for (uint32_t t = 0; t < 2 * 60 * MIN; t += 1000) {
        if (pod_wake_hour(&h, true, t, &minutes)) {
            closed++;
            CHECK(minutes == 60);
        }
    }
    CHECK(closed == 1);
}

int main(void)
{
    test_an_hour_with_nobody_there();
    test_the_edges();
    test_awake_minutes_an_hour();
    if (fails) return 1;
    puts("test_pod_wake: ok");
    return 0;
}
