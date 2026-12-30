// The computer's wall clock, from the daemon's `clock` frame (cli/src/cable/dialClock.ts), for the resting glass (#6433).
// The round dial has no clock of its own: no SNTP, no Wi-Fi, no time(). Pure C11 (civil-date arithmetic, no libc time
// zone); now_ms is the dial's monotonic clock in ms, 64 bits so it never wraps. Set by the cable's reader task and read
// by the renderer, both under the display lock.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct {
    uint8_t mon, mday, wday;   // 1 for January, 1..31, 0 for Sunday
    uint8_t hour, minute;
    uint32_t minutes;          // since 1970, local: another at each minute
} dial_date_t;

// The computer's time at now_ms: seconds since 1970 UTC and its offset east of UTC in minutes, checked by the caller.
void dial_clock_set(uint32_t epoch_s, int offset_min, int64_t now_ms);
// False while no frame has come. The time runs on from the frame by now_ms.
bool dial_clock_local(int64_t now_ms, dial_date_t *out);
// The Pro's two lines (pod_clock.h): "09:05", 24-hour; "Wed 9 Dec".
void dial_clock_time_text(const dial_date_t *, char out[6]);
void dial_clock_date_text(const dial_date_t *, char *out, size_t n);
