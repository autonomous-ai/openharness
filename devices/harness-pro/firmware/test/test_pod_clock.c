// pod_clock: the wall clock the daemon's `clock` frame sets (pod_model_wall), read as local time between frames.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/pod_clock.h"
#include "pod/pod_model.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); exit(1); } checks++; } while (0)

static pod_model_t M;

static pod_local_t local_at(uint32_t epoch_s, int offset_min, uint32_t at_ms, uint32_t now_ms) {
    pod_model_reset(&M);
    pod_model_wall(&M, epoch_s, offset_min, true, at_ms);
    pod_local_t l;
    memset(&l, 0xAA, sizeof l);
    CHECK(pod_clock_local(&M.wall, now_ms, &l));
    return l;
}

static void wall_unset(void) {
    pod_model_reset(&M);
    pod_local_t l;
    CHECK(!M.wall.set && !pod_clock_local(&M.wall, 1000, &l));
}

static void wall_10_42_wed_9_dec(void) {
    pod_local_t l = local_at(1796812920u, 0, 5000, 5000);
    CHECK(l.hour == 10 && l.minute == 42 && l.wday == 3 && l.mday == 9 && l.mon == 11);   // Wed 9 Dec
}

static void wall_vietnam(void) {
    pod_local_t l = local_at(1796812920u, 420, 5000, 5000);
    CHECK(l.hour == 17 && l.minute == 42 && l.wday == 3 && l.mday == 9 && l.mon == 11);   // Wed 9 Dec
}

static void wall_previous_day(void) {
    pod_local_t l = local_at(1796785200u, -300, 0, 0);
    CHECK(l.hour == 22 && l.minute == 0 && l.wday == 2 && l.mday == 8 && l.mon == 11);   // Tue 8 Dec
}

static void wall_runs_between_frames(void) {
    pod_local_t l = local_at(1796812920u, 0, 5000, 5000 + 59999);
    CHECK(l.hour == 10 && l.minute == 42);
    l = local_at(1796812920u, 0, 5000, 5000 + 61000);
    CHECK(l.hour == 10 && l.minute == 43);
}

static void wall_survives_ms_wrap(void) {
    // 0x1000 ms before the wrap, then 61 s past the frame on the far side of it.
    pod_local_t l = local_at(1796812920u, 0, 0xFFFFF000u, 0xFFFFF000u + 61000u);
    CHECK(l.hour == 10 && l.minute == 43);
}

// 60 days with no `clock` frame, the screen drawn every hour (each draw advances the model's clock): the time runs on
// past the 49.7 days after which the device's ms since the frame no longer fit 32 bits.
static void wall_runs_past_49_days(void) {
    pod_model_reset(&M);
    pod_model_wall(&M, 1796812920u, 0, true, 5000);
    uint32_t now = 5000;
    for (int h = 0; h < 60 * 24; h++) {
        now += 3600000u;
        pod_model_clock(&M, now);
    }
    now += 61000u;
    pod_local_t l;
    CHECK(pod_clock_local(&M.wall, now, &l));
    CHECK(l.hour == 10 && l.minute == 43 && l.wday == 0 && l.mday == 7 && l.mon == 1);   // Sun 7 Feb
}

static void wall_year_and_month_edges(void) {
    // 2028-02-29 23:59:30 UTC (a leap day), and 2027-01-01 00:00 local in UTC+14.
    pod_local_t l = local_at(1835481570u, 0, 0, 0);
    CHECK(l.mon == 1 && l.mday == 29 && l.wday == 2 && l.hour == 23 && l.minute == 59);   // Tue 29 Feb
    l = local_at(1798711200u, 840, 0, 0);
    CHECK(l.mon == 0 && l.mday == 1 && l.wday == 5 && l.hour == 0 && l.minute == 0);   // Fri 1 Jan
}

// The holiday look's window (#5141): 1 to 25 December by the device's local date, at the first and last second of its edges.
static bool xmas_at(uint32_t epoch_s, int offset_min) {
    pod_model_reset(&M);
    pod_model_wall(&M, epoch_s, offset_min, true, 7000);
    return pod_xmas_on(&M.wall, 7000);
}
static void xmas_window(void) {
    CHECK(!xmas_at(1796083199u, 0));   // 30 Nov 2026 23:59:59
    CHECK(xmas_at(1796083200u, 0));    // 1 Dec 00:00:00
    CHECK(xmas_at(1797163200u, 0));    // 13 Dec, mid-December
    CHECK(xmas_at(1798243199u, 0));    // 25 Dec 23:59:59
    CHECK(!xmas_at(1798243200u, 0));   // 26 Dec 00:00:00
    CHECK(!xmas_at(1798761600u, 0));   // 1 Jan 2027
    // By the local date, not UTC's: 25 Dec 20:00 UTC is 26 Dec 03:00 in Vietnam; 1 Dec 00:00 UTC is still 30 Nov in New York.
    CHECK(xmas_at(1798228800u, 0) && !xmas_at(1798228800u, 420));
    CHECK(!xmas_at(1796083200u, -300));
    // No date yet: the wall clock is unset.
    pod_model_reset(&M);
    CHECK(!pod_xmas_on(&M.wall, 7000));
    // It runs on between `clock` frames: 30 Nov 23:59:59 becomes 1 Dec a second later.
    pod_model_wall(&M, 1796083199u, 0, true, 7000);
    CHECK(!pod_xmas_on(&M.wall, 7999) && pod_xmas_on(&M.wall, 8000));
}

int main(void) {
    xmas_window();
    wall_unset();
    wall_10_42_wed_9_dec();
    wall_vietnam();
    wall_previous_day();
    wall_runs_between_frames();
    wall_survives_ms_wrap();
    wall_runs_past_49_days();
    wall_year_and_month_edges();
    printf("Pod clock: PASS (%d checks)\n", checks);
    return 0;
}
