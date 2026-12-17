// When the Pro's lit glass rests or goes dark by itself (#5465, #5553). Pure C11, every time is the caller's
// milliseconds of uptime (wrapping): no task, no timer, no I/O. pro_app's render loop asks pod_wake_due on every pass
// (it passes at least once a second), so the one loop is the one timer.
//
// The glass goes dark when the computer locks (the daemon's `sleep`) or the button is held, never because nobody
// touched it (Diego, 2026-12-16). Lit with nothing new for POD_REST_AFTER_MS, it shows the rest screen (the clock), or
// the Needs you card that waits in its place (Diego, 2026-12-17: pod_glue.h's pod_ui_rest_begin). Lit again while the
// computer stays locked (a touch, the button, an alert), it goes dark after POD_LOCKED_AWAKE_MS with no touch.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#define POD_REST_AFTER_MS 600000u    // no change (pro_app's noticed()) for this long and the lit glass shows the clock
#define POD_LOCKED_AWAKE_MS 60000u   // the computer locked: no touch for this long and a lit glass goes dark again

typedef enum { POD_WAKE_STAY, POD_WAKE_REST, POD_WAKE_SLEEP } pod_wake_do_t;

// What a lit glass does now: dark when the computer is locked and nothing has touched or lit it since last_activity_ms
// for POD_LOCKED_AWAKE_MS; else the rest screen when nothing has changed since last_change_ms for POD_REST_AFTER_MS. A
// dark glass asks nothing: a touch, the button, an alert, the update or the computer lights it. A stamp after now_ms is
// no time passed.
pod_wake_do_t pod_wake_due(bool locked, uint32_t now_ms, uint32_t last_change_ms, uint32_t last_activity_ms);

// The awake minutes of each hour of uptime, for the log. Call it a step at a time with whether the glass is lit; it
// returns true, with the closed hour's awake minutes in *minutes, once an hour has passed since the first call.
typedef struct {
    bool started, awake;
    uint32_t hour_start_ms, last_ms, awake_ms;
} pod_wake_hour_t;
bool pod_wake_hour(pod_wake_hour_t *, bool awake, uint32_t now_ms, unsigned *minutes);
