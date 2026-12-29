// The finger: reads the GT911 when its INT reports (pro_display.c turns the contact upright, once) and hands single
// trusted contacts to pro_app_touch(). Everything else is cancelled and swallowed until every finger is up, so a
// second finger, a lost sample or a touch that woke the screen never becomes a tap.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#include "pro_display.h"

typedef struct {
    bool prev;       // the previous sample was a trusted finger
    bool swallow;    // the rest of this contact is not for Pod
    int last_x, last_y;
    int64_t read_us;   // when the task last read the controller (0 before its first read)
} pro_touch_t;

typedef struct {
    uint32_t presses, last_press_ms_ago, read_failures;
    bool controller_ok, held_now;
} pro_touch_stats_t;

// The touch task waits for the GT911's INT (#5491). A lost INT costs at most this long: the safety poll reads the
// controller anyway, every TOUCH_SAFETY_MS with no finger down and every TOUCH_HELD_MS after any other sample (a
// finger, fingers to ignore, a failed read), so a lost lift report delays a tap by at most TOUCH_HELD_MS and a stuck
// bus is told as soon as before. While a finger is down the INT comes with each report (about 10 ms).
#define TOUCH_SAFETY_MS 200
#define TOUCH_HELD_MS 20

// Start the touch task (10 KB stack, core 1, priority 7). Call after pro_app_start().
void pro_touch_start(void);

// One turn of the task: read the controller, feed the sample, then wait for the INT or the safety poll.
void pro_touch_step(pro_touch_t *t);

// One sample (and its position on ONE) through the contact rules; the host tests call it with a fake clock.
void pro_touch_feed(pro_touch_t *t, pro_touch_sample_t sample, int x, int y);

void pro_touch_stats(pro_touch_stats_t *out);
