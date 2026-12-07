// hello_pace.c: when the hello task greets, on a host arrival, alone and in a session. Host-only, pure; times in ms.
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "hello_pace.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

static bool due(hello_pace_t *p, int64_t ms, bool host, bool session)
{
    return hello_pace_due(p, ms * 1000, host, session);
}

// Calls on the hello task's 250 ms grid from `from` to `to` inclusive; returns how many were due.
static int dues(hello_pace_t *p, int64_t from, int64_t to, bool host, bool session)
{
    int n = 0;
    for (int64_t t = from; t <= to; t += 250) n += due(p, t, host, session);
    return n;
}

// A charge-only cable: no host ever, the 2 s alone cadence.
static void boot_no_host(void)
{
    hello_pace_t p = {0};
    CHECK(due(&p, 0, false, false));
    CHECK(dues(&p, 250, 1750, false, false) == 0);
    CHECK(due(&p, 2000, false, false));

    hello_pace_t q = {0};
    CHECK(dues(&q, 0, 20000, false, false) == 11);
}

// The host appears: a hello at once and every 250 ms through 3 s after it, then 2 s alone. A second arrival after the
// burst ended starts another.
static void arrival(void)
{
    hello_pace_t p = {0};
    CHECK(dues(&p, 0, 2000, false, false) == 2);           // hellos at 0 and 2000
    CHECK(due(&p, 2250, true, false));
    CHECK(dues(&p, 2500, 5250, true, false) == 12);         // 13 from the arrival, 2250 through 5250
    CHECK(dues(&p, 5500, 7000, true, false) == 0);
    CHECK(due(&p, 7250, true, false));                      // 2 s after the burst's last

    CHECK(!due(&p, 7500, false, false));                    // unplugged
    CHECK(dues(&p, 7750, 10750, true, false) == 13);        // plugged again: the burst again
    CHECK(dues(&p, 11000, 12500, true, false) == 0);
    CHECK(due(&p, 12750, true, false));
}

// A welcome ends the burst: the next hello is the session's keepalive, 15 s after the last.
static void session_ends_burst(void)
{
    hello_pace_t p = {0};
    CHECK(due(&p, 0, false, false));
    CHECK(due(&p, 1000, true, false));
    CHECK(due(&p, 1250, true, false));
    CHECK(dues(&p, 1500, 16000, true, true) == 0);
    CHECK(due(&p, 16250, true, true));
}

// In a session with the host steady: every 15 s. When the session ends (host still there, no arrival): 2 s after the
// last hello.
static void session_steady_then_ends(void)
{
    hello_pace_t p = {0};
    CHECK(dues(&p, 0, 45000, true, true) == 4);             // 0, 15000, 30000, 45000
    CHECK(!due(&p, 45250, true, false));
    CHECK(dues(&p, 45500, 46750, true, false) == 0);
    CHECK(due(&p, 47000, true, false));
}

// A host already there at the first call is an arrival: the boot hello, then every 250 ms for 3 s.
static void host_at_boot(void)
{
    hello_pace_t p = {0};
    CHECK(dues(&p, 0, 3000, true, false) == 13);
    CHECK(dues(&p, 3250, 4750, true, false) == 0);
    CHECK(due(&p, 5000, true, false));
}

// A flapping host (an arrival every other call, every 10 ms) never gives two hellos closer than 250 ms.
static void flapping(void)
{
    hello_pace_t p = {0};
    int64_t last = -1;
    int n = 0;
    for (int64_t t = 0; t <= 10000; t += 10) {
        if (!due(&p, t, (t / 10) % 2 == 1, false)) continue;
        if (last >= 0) CHECK(t - last >= 250);
        last = t;
        n++;
    }
    CHECK(n > 0);
}

// A host arrival with a session up gives no extra hello: the next stays 15 s after the last.
static void arrival_in_session(void)
{
    hello_pace_t p = {0};
    CHECK(due(&p, 0, true, true));
    CHECK(!due(&p, 1000, false, true));
    CHECK(dues(&p, 1250, 14750, true, true) == 0);
    CHECK(due(&p, 15000, true, true));
}

int main(void)
{
    boot_no_host();
    arrival();
    session_ends_burst();
    session_steady_then_ends();
    host_at_boot();
    flapping();
    arrival_in_session();
    printf("test_hello_pace: %d checks passed\n", checks);
    return 0;
}
