"""The hello cadence: a host arrival greets at once and every 250 ms for 3 s, never faster, never inside a session."""
from pathlib import Path
import os
import subprocess
import tempfile

main = Path(__file__).resolve().parent / '../main'

code = r'''
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include "hello_pace.h"

static hello_pace_t p;
static unsigned says;
static int failures;

#define CHECK(cond, ...) do { if (!(cond)) { \
    fprintf(stderr, "FAIL %s:%d: ", __func__, __LINE__); fprintf(stderr, __VA_ARGS__); fputc('\n', stderr); \
    failures++; } } while (0)

static bool due(int64_t t_ms, bool host, bool session) { return hello_pace_due(&p, t_ms * 1000, host, session, says); }

// Calls on the hello task's 250 ms grid over [from, to]; returns how many were due and when.
static int span(int64_t from, int64_t to, bool host, bool session, int64_t *dues, int cap) {
    int n = 0;
    for (int64_t t = from; t <= to; t += 250)
        if (due(t, host, session) && n < cap) dues[n++] = t;
    return n;
}

// The dues are exactly first, first + step, ... (count of them).
static void every(const char *what, const int64_t *got, int n, int64_t first, int64_t step, int count) {
    CHECK(n == count, "%s: %d dues, want %d", what, n, count);
    for (int i = 0; i < n && i < count; i++)
        CHECK(got[i] == first + i * step, "%s: due %d at %lld, want %lld", what, i, (long long)got[i],
              (long long)(first + i * step));
}

static void boot_without_host(void) {
    int64_t d[128];
    p = (hello_pace_t){0};
    every("charge-only cable", d, span(0, 20000, false, false, d, 128), 0, 2000, 11);
}

static void arrival_bursts_for_three_seconds(void) {
    int64_t d[128];
    p = (hello_pace_t){0};
    every("before the host", d, span(0, 2000, false, false, d, 128), 0, 2000, 2);
    every("the burst", d, span(2250, 5250, true, false, d, 128), 2250, 250, 13);
    CHECK(span(5500, 7000, true, false, d, 128) == 0, "a hello after the burst before 2 s");
    CHECK(due(7250, true, false), "no hello 2 s after the burst");
    // A second arrival after the burst ended starts another.
    CHECK(!due(7500, false, false), "a hello on the host going");
    every("the second burst", d, span(7750, 10750, true, false, d, 128), 7750, 250, 13);
    CHECK(span(11000, 12500, true, false, d, 128) == 0, "a hello after the second burst before 2 s");
    CHECK(due(12750, true, false), "no hello 2 s after the second burst");
}

static void session_ends_the_burst(void) {
    int64_t d[128];
    p = (hello_pace_t){0};
    CHECK(due(0, false, false), "no boot hello");
    CHECK(!due(250, false, false), "a hello 250 ms after boot with no host");
    CHECK(due(500, true, false), "no hello on the arrival");
    CHECK(due(750, true, false), "no burst hello");
    CHECK(span(1000, 15500, true, true, d, 128) == 0, "a burst hello inside a session");
    // In a session with the host steady: a keepalive every 15 s.
    every("keepalive", d, span(15750, 45750, true, true, d, 128), 15750, 15000, 3);
    // The session ends with the host still there: 2 s after the last hello, not 15.
    every("alone again", d, span(46000, 51750, true, false, d, 128), 47750, 2000, 3);
}

static void host_at_boot_is_an_arrival(void) {
    int64_t d[128];
    p = (hello_pace_t){0};
    every("boot burst", d, span(0, 3000, true, false, d, 128), 0, 250, 13);
    CHECK(span(3250, 4750, true, false, d, 128) == 0, "a hello after the boot burst before 2 s");
    CHECK(due(5000, true, false), "no hello 2 s after the boot burst");
}

// What the hello says has changed: it is said at once, once, and the keepalive counts from there.
static void news_is_said_at_once(void) {
    int64_t d[128];
    p = (hello_pace_t){0};
    CHECK(due(0, false, false), "no boot hello");
    CHECK(span(250, 1000, true, true, d, 128) == 0, "a hello as the session began");
    says = 1;
    every("the news, then the keepalive", d, span(1250, 31250, true, true, d, 128), 1250, 15000, 3);
    says = 0;
    CHECK(due(31500, true, true) && !due(31750, true, true), "the news that it is as before is not said once");
}

static void flapping_host_never_beats_250ms(void) {
    p = (hello_pace_t){0};
    int64_t last = -1;
    int n = 0;
    for (int64_t t = 0; t <= 10000; t += 10) {
        if (!due(t, (t / 10) % 2 == 1, false)) continue;
        CHECK(last < 0 || t - last >= 250, "hellos at %lld and %lld", (long long)last, (long long)t);
        last = t;
        n++;
    }
    CHECK(n > 1, "a flapping host got %d hellos", n);
}

static void arrival_in_a_session_adds_nothing(void) {
    int64_t d[128];
    p = (hello_pace_t){0};
    CHECK(due(0, true, true), "no boot hello");
    CHECK(!due(250, false, true), "a hello on the host going");
    CHECK(span(500, 14750, true, true, d, 128) == 0, "an arrival in a session greeted");
    CHECK(due(15000, true, true), "no keepalive 15 s after the last hello");
}

int main(void) {
    boot_without_host();
    arrival_bursts_for_three_seconds();
    session_ends_the_burst();
    host_at_boot_is_an_arrival();
    news_is_said_at_once();
    flapping_host_never_beats_250ms();
    arrival_in_a_session_adds_nothing();
    if (failures) return 1;
    puts("hello pace: PASS");
    return 0;
}
'''
with tempfile.TemporaryDirectory(prefix='harness-hello-pace-') as folder:
    out = Path(folder)
    (out / 'pace.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
                    '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'),
                    '-I', str(main), str(out / 'pace.c'), str(main / 'hello_pace.c'),
                    '-o', str(out / 'pace')], check=True)
    subprocess.run([str(out / 'pace')], check=True)
