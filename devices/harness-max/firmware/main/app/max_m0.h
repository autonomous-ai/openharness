// Harness Max M0's loop logic: the touch dot, the boot backlight sweep and the heartbeat line. Pure C, no ESP-IDF, so
// the host test checks every decision; app_main.c's render task only polls, presents and logs what these return.
// The dot and the sweep are bring-up aids that M1 removes.
//
// Times are the uint32 millisecond counter, compared wrap-safe: it wraps after 49.7 days of uptime.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "pro_display.h"

// Touch to dot. Zero-initialised: no contact, no dot. `blocked`: a BAD sample (two fingers, a point off the panel)
// cancelled the contact, ignored until every finger is up. The dot stays where it was when the finger lifts.
typedef struct {
    bool down, blocked, has_dot;
    int x, y;
} max_m0_touch_t;
typedef enum { MAX_M0_TOUCH_SAME, MAX_M0_TOUCH_DOWN, MAX_M0_TOUCH_MOVED } max_m0_touch_event_t;
// One poll's sample, (x, y) on the glass for PRO_TOUCH_ONE. DOWN and MOVED move the dot to (x, y); only DOWN is a new
// touch, so a failed read (ERROR) in a drag changes nothing and the drag goes on as MOVED.
max_m0_touch_event_t max_m0_touch(max_m0_touch_t *t, pro_touch_sample_t sample, int x, int y);

// The boot sweep: 20, 128, 255, one step per call, a step at most every 1000 ms from the first call (the first
// frame). True with the level to set in *level; false once the light is at 255 for good. Zero-initialised.
typedef struct {
    uint8_t step;
    uint32_t next_ms;
} max_m0_sweep_t;
bool max_m0_sweep(max_m0_sweep_t *s, uint32_t now_ms, uint8_t *level);

// The heartbeat: a line every MAX_M0_BEAT_MS. Frames count from boot, the maxima from the last line.
// Zero-initialised.
#define MAX_M0_BEAT_MS 10000u
typedef struct {
    uint32_t frames, raster_max_us, frame_max_us, last_ms;
    bool started;
} max_m0_beat_t;
// What the line reports beside the frames, numbers only. touch_addr < 0: no touch controller.
typedef struct {
    uint32_t up_s, heap_kb, heap_min_kb, psram_kb, psram_min_kb;
    int touch_addr;
} max_m0_vitals_t;
// A present that pushed pixels: its raster and whole-frame times.
void max_m0_beat_frame(max_m0_beat_t *b, uint32_t raster_us, uint32_t frame_us);
// The first call starts the clock; true when MAX_M0_BEAT_MS have passed, which restarts it at now_ms.
bool max_m0_beat_due(max_m0_beat_t *b, uint32_t now_ms);
// The `alive ...` line into out (cap bytes, NUL-terminated). False: it did not fit and was cut. The maxima restart
// either way.
bool max_m0_beat_line(max_m0_beat_t *b, const max_m0_vitals_t *v, char *out, size_t cap);
