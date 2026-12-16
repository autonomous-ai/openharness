// What the touch reads did, for the Pro and the Max (#5471): counted for the `alive` line, and a stuck bus told once.
//
// A read is one gt911_read on the touch task. TOUCH_STUCK_AFTER failed reads in a row are a stuck bus: one warning
// with the error's kind, then none while it lasts, and one line with its count and length when a read works again.
// Recovery is the board's reopen, which this does not run: while the bus is stuck its controller is closed and
// nothing here is read.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "esp_err.h"

#define TOUCH_STUCK_AFTER 8
// The touch loop not seen to pass for this long is silent: told by another task once, since it cannot tell itself.
// Far above a pass's worst (a reopen: the strap's 70 ms and two 50 ms probes), far below a person's patience.
#define TOUCH_SILENT_MS 2000
// A controller closed for failed reads opens again after TOUCH_REOPEN_US the first time, then every TOUCH_RETRY_US
// until a read works. Each reopen clears the shared bus, which may cut the codec's transfer in flight: one that answers
// the probe but fails every read must not do that ten times a second.
#define TOUCH_REOPEN_US 100000
#define TOUCH_RETRY_US 5000000

typedef struct {
    uint32_t reads;          // gt911_read calls
    uint32_t timeouts;       // of them, ended by GT911_I2C_TIMEOUT_MS
    uint32_t read_max_ms;    // the longest, since boot
    bool stuck;
    // Press to read (#5491): a finger's first contact, from the INT edge of its report to the read that saw it.
    uint32_t press_n, press_sum_us, press_max_us;
    // Reads while a finger was down, and the time between them: held_n * 1e6 / held_sum_us is their rate per second.
    uint32_t held_n, held_sum_us;
} touch_health_stats_t;

// One read: its result, how long it took and when it ended. Called from the touch task alone.
void touch_health_read(esp_err_t err, uint32_t took_ms, uint32_t now_ms);
// Safe from any task.
void touch_health_stats(touch_health_stats_t *out);
// How long a controller just closed for failed reads stays closed. reopened: it was closed for failed reads before,
// and no read has worked since.
int64_t touch_health_reopen_us(bool reopened);
// The touch loop, at each pass.
void touch_health_pass(uint32_t now_ms);
// Another task (the heartbeat), now and then: a loop silent past TOUCH_SILENT_MS is told once, and once when it passes
// again. One caller task.
void touch_health_watch(uint32_t now_ms);

// The controller's INT edge, from its ISR (IRAM, no lock): only the first edge since the last take is kept.
void touch_health_edge(uint32_t now_us);
// The touch task, before a read: that first edge's time (never 0), or 0 when none came; the next edge starts afresh.
uint32_t touch_health_edge_take(void);
// A read at read_us saw a finger land, its report's edge taken at edge_us before the read (0, no edge: not counted).
void touch_health_press(uint32_t edge_us, uint32_t read_us);
// A read while a finger was down at the read before it, gap_us after that one. The touch task alone.
void touch_health_held(uint32_t gap_us);
