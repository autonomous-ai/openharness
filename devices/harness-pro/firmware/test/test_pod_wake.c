// pod_wake (#5553): the glass never goes dark because nobody touched it; lit while the computer is locked it goes dark again after a
// minute with no touch. And the awake minutes each hour.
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

static void test_the_locked_minute(void)
{
    // Unlocked: never dark on its own, a day untouched too.
    CHECK(!pod_wake_dark(false, MIN, 0) && !pod_wake_dark(false, 24 * 60 * MIN, 0));
    // Locked: dark at exactly a minute with no touch; a touch starts the minute again.
    CHECK(pod_wake_dark(true, MIN, 0) && !pod_wake_dark(true, MIN - 1, 0));
    CHECK(pod_wake_dark(true, 90000, 30000) && !pod_wake_dark(true, 90000, 30001));
    // The uptime counter wraps (49 days): the difference still holds.
    CHECK(pod_wake_dark(true, 30000, 0xFFFFFFFFu - 30000) && !pod_wake_dark(true, 29000, 0xFFFFFFFFu - 30000));
    // A stamp a millisecond after the clock was read (a touch's bump between the read and the call): no time has passed, never 49
    // days, so the glass stays lit under the finger.
    CHECK(!pod_wake_dark(true, 1000, 1001));
}

static void test_awake_minutes_an_hour(void)
{
    // For the log: 60 with nobody there.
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
    test_the_locked_minute();
    test_awake_minutes_an_hour();
    if (fails) return 1;
    puts("test_pod_wake: ok");
    return 0;
}
