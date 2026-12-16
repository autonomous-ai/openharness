#pragma once
// The `frames` log line (README, Log lines): frame time and rate by screen, so a slow screen shows by name. The render
// task keeps one window for the screen on the glass: each painted frame adds to it, and the window goes out as a line
// when the screen changes, at the heartbeat and when the glass sleeps. Only the window's screen is ever counted, so it is
// bounded by itself; no allocation, and the formatting is only at a line.
//
// Header-only: every build that compiles pro_app.c (the firmware and the host replays) takes it with no new source.
// Pure C11, no clock: times are passed in. Single-threaded (the render task's).
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

enum { FRAME_STATS_LINE_MAX = 512 };

// The touch a frame is the first after (ms 0: none), and where its time went before the paint (#5491): from the
// touch to the render task asking for the scene (the touch task's own work after it, the tick), the wait for the
// app's lock, and the scene's build.
typedef struct { uint32_t ms, wait_us, lock_us, build_us; } frame_touch_t;

typedef struct {
    const char *screen;           // a fixed name (pod_ui_screen_name, never content); NULL before the first frame
    uint32_t start_ms, end_ms;    // the window; end_ms is set when it is handed back
    uint32_t last_ms;             // the end of its last frame: the gap to the next is the jank a person sees
    uint32_t n, raster_max_us, frame_max_us, gap_max_ms;
    uint64_t raster_sum_us, frame_sum_us, px_sum;
    uint32_t touch_n, touch_sum_ms, touch_max_ms;   // touch to glass: a touch's time to the end of the first frame after it
    uint64_t touch_wait_sum_us, touch_lock_sum_us, touch_build_sum_us;   // the split of those touches (frame_touch_t)
    uint32_t touch_wait_max_us, touch_lock_max_us, touch_build_max_us;
} frame_stats_t;

// The window ends at at_ms: *done gets it if it had frames (true), and the screen's next window starts there.
static inline bool frame_stats_close(frame_stats_t *s, uint32_t at_ms, frame_stats_t *done)
{
    const bool had = s->n > 0;
    if (had) {
        *done = *s;
        done->end_ms = at_ms;
    }
    const char *screen = s->screen;
    memset(s, 0, sizeof *s);
    s->screen = screen;
    s->start_ms = at_ms;
    return had;
}

// A painted frame of `screen` that ended at end_ms after frame_us; touch is the touch it is the first frame after.
// Another screen than the window's closes the window at this frame's start (true: *done has it, as
// frame_stats_close), and this frame begins the next.
static inline bool frame_stats_frame(frame_stats_t *s, const char *screen, uint32_t end_ms, uint32_t raster_us,
                                     uint32_t frame_us, uint32_t px, frame_touch_t touch, frame_stats_t *done)
{
    const uint32_t began = end_ms - frame_us / 1000;
    bool closed = false;
    if (!s->screen || strcmp(s->screen, screen)) {
        closed = frame_stats_close(s, began, done);
        s->screen = screen;
    }
    if (s->n) {
        const uint32_t gap = end_ms - s->last_ms;
        if ((int32_t)gap > 0 && gap > s->gap_max_ms) s->gap_max_ms = gap;
    }
    s->n++;
    s->last_ms = end_ms;
    s->raster_sum_us += raster_us;
    s->frame_sum_us += frame_us;
    s->px_sum += px;
    if (raster_us > s->raster_max_us) s->raster_max_us = raster_us;
    if (frame_us > s->frame_max_us) s->frame_max_us = frame_us;
    if (touch.ms) {
        const int32_t late = (int32_t)(end_ms - touch.ms);
        const uint32_t ms = late > 0 ? (uint32_t)late : 0;
        s->touch_n++;
        s->touch_sum_ms += ms;
        if (ms > s->touch_max_ms) s->touch_max_ms = ms;
        s->touch_wait_sum_us += touch.wait_us;
        s->touch_lock_sum_us += touch.lock_us;
        s->touch_build_sum_us += touch.build_us;
        if (touch.wait_us > s->touch_wait_max_us) s->touch_wait_max_us = touch.wait_us;
        if (touch.lock_us > s->touch_lock_max_us) s->touch_lock_max_us = touch.lock_us;
        if (touch.build_us > s->touch_build_max_us) s->touch_build_max_us = touch.build_us;
    }
    return closed;
}

// The line for a window handed back (n > 0). s is its length and fps n over it, both to a tenth; averages round down.
static inline void frame_stats_line(const frame_stats_t *w, char *buf, size_t size)
{
    uint32_t ms = w->end_ms - w->start_ms;
    if (!ms) ms = 1;   // a window shorter than the clock's step: count it as 1 ms
    const uint32_t n = w->n ? w->n : 1, tn = w->touch_n ? w->touch_n : 1;
    const uint64_t fps10 = ((uint64_t)w->n * 10000u + ms / 2) / ms;
    snprintf(buf, size,
             "frames screen=%s n=%lu s=%lu.%lu fps=%lu.%lu raster_avg_us=%lu raster_max_us=%lu frame_avg_us=%lu frame_max_us=%lu "
             "px_avg=%lu gap_max_ms=%lu touch_n=%lu touch_avg_ms=%lu touch_max_ms=%lu touch_wait_avg_us=%lu "
             "touch_wait_max_us=%lu touch_lock_avg_us=%lu touch_lock_max_us=%lu touch_build_avg_us=%lu "
             "touch_build_max_us=%lu",
             w->screen ? w->screen : "other", (unsigned long)w->n, (unsigned long)((ms + 50) / 100 / 10),
             (unsigned long)((ms + 50) / 100 % 10), (unsigned long)(fps10 / 10), (unsigned long)(fps10 % 10),
             (unsigned long)(w->raster_sum_us / n), (unsigned long)w->raster_max_us, (unsigned long)(w->frame_sum_us / n),
             (unsigned long)w->frame_max_us, (unsigned long)(w->px_sum / n), (unsigned long)w->gap_max_ms,
             (unsigned long)w->touch_n, (unsigned long)(w->touch_n ? w->touch_sum_ms / w->touch_n : 0),
             (unsigned long)w->touch_max_ms, (unsigned long)(w->touch_wait_sum_us / tn),
             (unsigned long)w->touch_wait_max_us, (unsigned long)(w->touch_lock_sum_us / tn),
             (unsigned long)w->touch_lock_max_us, (unsigned long)(w->touch_build_sum_us / tn),
             (unsigned long)w->touch_build_max_us);
}
