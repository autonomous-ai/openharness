// The dial's local date, from the daemon's `clock` frame (cli/src/cable/dialClock.ts). The round dial has no clock of
// its own: no SNTP, no Wi-Fi, no time(). Until a frame has come there is no date, and nothing seasonal is shown.
//
// Pure C11 (civil-date arithmetic, no libc time zone), so the host tests compile it as is. now_ms is the dial's
// monotonic clock in ms, dial_clock_now_ms(), passed in: 64 bits, so it never wraps.
// Set by the cable's reader task and read by the renderer: the whole clock is one atomic value.
#pragma once
#include <stdbool.h>
#include <stdint.h>

typedef struct {
    int     year;
    uint8_t mon;     // 1 for January
    uint8_t mday;    // 1..31
    uint8_t hour;    // 0..23
    uint8_t minute;
} dial_date_t;

// The computer's time at now_ms: seconds since 1970 UTC and its offset east of UTC in minutes, checked by the caller.
void dial_clock_set(uint32_t epoch_s, int offset_min, int64_t now_ms);
// False while no frame has come. The time runs on from the frame by now_ms.
bool dial_clock_local(int64_t now_ms, dial_date_t *out);
// 1 to 25 December, local, both days included. False while there is no date.
bool dial_clock_xmas_season(int64_t now_ms);

// The one ms clock both sides read, a frame's arrival (cable_client.c) and the date now (focus.c), so the two never
// disagree: esp_timer's on the dial. A host build (test/) has none: it reads what dial_clock_test_now set, 0 before.
int64_t dial_clock_now_ms(void);
#ifndef ESP_PLATFORM
void dial_clock_test_now(int64_t now_ms);
#endif
