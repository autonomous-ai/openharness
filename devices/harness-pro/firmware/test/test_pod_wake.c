// pod_wake (#5465): the glass sleeps after 5 min with no touch, and every 10 min asleep it wakes by itself for another 5;
// an hour of it, minute by minute, with nobody touching, and the awake minutes each hour.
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

// The glass as pro_app drives it: a step a second, sleep and timed wake as pod_wake_due says. Returns the glass in the
// middle of each minute (one char a minute: '#' awake, '.' asleep; the sleep comes a second past each 5 min, as "more
// than" says, so a minute's edge would read either way), and the timed wakes' minutes.
static void hour(uint32_t start, char marks[61], int wakes[8], int *n_wakes)
{
    bool asleep = false;
    uint32_t last_activity = start, asleep_since = 0;
    *n_wakes = 0;
    for (uint32_t t = start; t <= start + 61 * MIN; t += 1000) {
        switch (pod_wake_due(asleep, t, last_activity, asleep_since)) {
            case POD_WAKE_SLEEP: asleep = true; asleep_since = t; break;
            case POD_WAKE_TIMED:
                asleep = false;
                last_activity = t;   // the 5 min start again (pro_app_wake bumps the activity)
                if (*n_wakes < 8) wakes[(*n_wakes)++] = (int)((t - start) / MIN);
                break;
            case POD_WAKE_STAY: break;
        }
        if ((t - start) % MIN == MIN / 2 && (t - start) / MIN <= 60) marks[(t - start) / MIN] = asleep ? '.' : '#';
    }
}

static void test_an_hour_with_nobody_there(void)
{
    char marks[61];
    int wakes[8], n;
    hour(1000000u, marks, wakes, &n);
    // Awake 0-5, asleep 5-15, awake 15-20, asleep 20-30, awake 30-35, asleep 35-45, awake 45-50, asleep 50-60, awake at 60.
    static const char want[] = "#####..........#####..........#####..........#####..........#";
    for (int i = 0; i <= 60; i++) {
        if (marks[i] != want[i]) {
            fprintf(stderr, "minute %d: %c, want %c\n", i, marks[i], want[i]);
            fails++;
        }
    }
    CHECK(n == 4 && wakes[0] == 15 && wakes[1] == 30 && wakes[2] == 45 && wakes[3] == 60);
}

static void test_the_edges(void)
{
    // Asleep exactly 10 min wakes; a millisecond less does not. Awake 5 min plus a millisecond sleeps; exactly 5 does not
    // (the render loop's own rule: more than IDLE).
    CHECK(pod_wake_due(true, 10 * MIN, 0, 0) == POD_WAKE_TIMED);
    CHECK(pod_wake_due(true, 10 * MIN - 1, 0, 0) == POD_WAKE_STAY);
    CHECK(pod_wake_due(false, 5 * MIN + 1, 0, 0) == POD_WAKE_SLEEP);
    CHECK(pod_wake_due(false, 5 * MIN, 0, 0) == POD_WAKE_STAY);
    // A touch while awake keeps it awake 5 min from the touch.
    CHECK(pod_wake_due(false, 7 * MIN, 3 * MIN, 0) == POD_WAKE_STAY);
    CHECK(pod_wake_due(false, 8 * MIN + 1, 3 * MIN, 0) == POD_WAKE_SLEEP);
    // The uptime counter wraps (49 days): the differences still hold.
    CHECK(pod_wake_due(true, 5 * MIN, 0xFFFFFFFFu - 5 * MIN, 0xFFFFFFFFu - 5 * MIN) == POD_WAKE_TIMED);
}

static void test_the_next_decision(void)
{
    // pro_app's one wait: never longer than the time to the next sleep or timed wake.
    CHECK(pod_wake_next_ms(false, 0, 0, 0) == 5 * MIN + 1);
    CHECK(pod_wake_next_ms(false, 4 * MIN, 0, 0) == MIN + 1);
    CHECK(pod_wake_next_ms(true, 3 * MIN, 0, 0) == 7 * MIN);
    CHECK(pod_wake_next_ms(true, 10 * MIN, 0, 0) == 0);
}

static void test_awake_minutes_an_hour(void)
{
    // The awake minutes each hour, for the log: 20 with the timed wakes (four 5 min turns), where it was 5 before (#5465).
    pod_wake_hour_t h = {0};
    unsigned minutes = 99;
    bool asleep = false;
    uint32_t last_activity = 0, asleep_since = 0;
    int closed = 0;
    for (uint32_t t = 0; t < 2 * 60 * MIN; t += 1000) {
        switch (pod_wake_due(asleep, t, last_activity, asleep_since)) {
            case POD_WAKE_SLEEP: asleep = true; asleep_since = t; break;
            case POD_WAKE_TIMED: asleep = false; last_activity = t; break;
            case POD_WAKE_STAY: break;
        }
        if (pod_wake_hour(&h, !asleep, t, &minutes)) {
            closed++;
            // The first hour: awake 0-5, 15-20, 30-35, 45-50 = 20 min; the second the same, shifted by the wake at 60.
            CHECK(minutes == 20);
        }
    }
    CHECK(closed == 1);
}

int main(void)
{
    test_an_hour_with_nobody_there();
    test_the_edges();
    test_the_next_decision();
    test_awake_minutes_an_hour();
    if (fails) return 1;
    puts("test_pod_wake: ok");
    return 0;
}
