// When the Pro's lit glass goes dark by itself (#5553). Pure C11, every time is the caller's milliseconds of uptime (wrapping): no
// task, no timer, no I/O. pro_app's render loop asks on every pass (it passes at least once a second), so the one loop is the one
// timer.
//
// The glass goes dark when the computer locks (the daemon's `sleep`) or the button is held, never because nobody touched it (Diego,
// 2026-12-16). Lit again while the computer stays locked (a touch, the button, an alert), it goes dark after POD_LOCKED_AWAKE_MS with
// no touch.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#define POD_LOCKED_AWAKE_MS 60000u   // the computer locked: no touch for this long and a lit glass goes dark again

// Whether a lit glass goes dark now: the computer is locked and nothing has touched or lit it since last_activity_ms for
// POD_LOCKED_AWAKE_MS. A stamp after now_ms is no time passed.
bool pod_wake_dark(bool locked, uint32_t now_ms, uint32_t last_activity_ms);

// The awake minutes of each hour of uptime, for the log. Call it a step at a time with whether the glass is lit; it
// returns true, with the closed hour's awake minutes in *minutes, once an hour has passed since the first call.
typedef struct {
    bool started, awake;
    uint32_t hour_start_ms, last_ms, awake_ms;
} pod_wake_hour_t;
bool pod_wake_hour(pod_wake_hour_t *, bool awake, uint32_t now_ms, unsigned *minutes);
