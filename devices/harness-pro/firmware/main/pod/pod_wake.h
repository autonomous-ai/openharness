// When the Pro's glass sleeps and when it wakes by itself (#5465). Pure C11, every time is the caller's milliseconds of
// uptime (wrapping): no task, no timer, no I/O. pro_app's render loop asks pod_wake_due once a step and waits at most
// pod_wake_next_ms, so the one loop is the one wake timer.
//
// No touch for POD_SLEEP_AFTER_MS and the glass sleeps; asleep POD_WAKE_EVERY_MS and it wakes by itself, showing the open
// Needs you card or else the rest screen (pod_glue's pod_ui_timed_wake), with no beep; its 5 min then start again. A touch,
// the button and an alert wake it as before.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#define POD_SLEEP_AFTER_MS 300000u   // no touch for this long and the screen sleeps (R / P25)
#define POD_WAKE_EVERY_MS 600000u    // asleep this long and it wakes by itself

typedef enum { POD_WAKE_STAY, POD_WAKE_SLEEP, POD_WAKE_TIMED } pod_wake_do_t;

// What the glass does now: asleep at least POD_WAKE_EVERY_MS since asleep_since_ms wakes; awake more than
// POD_SLEEP_AFTER_MS since last_activity_ms sleeps.
pod_wake_do_t pod_wake_due(bool asleep, uint32_t now_ms, uint32_t last_activity_ms, uint32_t asleep_since_ms);
// Milliseconds until pod_wake_due next says something other than STAY (0: now).
uint32_t pod_wake_next_ms(bool asleep, uint32_t now_ms, uint32_t last_activity_ms, uint32_t asleep_since_ms);

// The awake minutes of each hour of uptime, for the log. Call it a step at a time with whether the glass is lit; it
// returns true, with the closed hour's awake minutes in *minutes, once an hour has passed since the first call.
typedef struct {
    bool started, awake;
    uint32_t hour_start_ms, last_ms, awake_ms;
} pod_wake_hour_t;
bool pod_wake_hour(pod_wake_hour_t *, bool awake, uint32_t now_ms, unsigned *minutes);
