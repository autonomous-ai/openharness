// Harness Max M0's loop logic (see max_m0.h).
#include "max_m0.h"

#include <inttypes.h>
#include <stdio.h>

max_m0_touch_event_t max_m0_touch(max_m0_touch_t *t, pro_touch_sample_t sample, int x, int y)
{
    switch (sample) {
    case PRO_TOUCH_ONE:
        if (t->blocked) return MAX_M0_TOUCH_SAME;
        if (!t->down) {
            t->down = t->has_dot = true;
            t->x = x;
            t->y = y;
            return MAX_M0_TOUCH_DOWN;
        }
        if (x == t->x && y == t->y) return MAX_M0_TOUCH_SAME;
        t->x = x;
        t->y = y;
        return MAX_M0_TOUCH_MOVED;
    case PRO_TOUCH_NONE:
        t->down = t->blocked = false;
        return MAX_M0_TOUCH_SAME;
    case PRO_TOUCH_BAD:
        t->blocked = true;
        t->down = false;
        return MAX_M0_TOUCH_SAME;
    case PRO_TOUCH_ERROR:
        // A lost sample is not a lift: the contact stays as it was.
        return MAX_M0_TOUCH_SAME;
    }
    return MAX_M0_TOUCH_SAME;
}

bool max_m0_sweep(max_m0_sweep_t *s, uint32_t now_ms, uint8_t *level)
{
    static const uint8_t levels[] = {20, 128, 255};
    if (s->step >= sizeof levels) return false;
    if (s->step > 0 && (int32_t)(now_ms - s->next_ms) < 0) return false;
    *level = levels[s->step++];
    // From now, not from the last due time: a late frame delays the next step rather than bursting two at once.
    s->next_ms = now_ms + 1000u;
    return true;
}

void max_m0_beat_frame(max_m0_beat_t *b, uint32_t raster_us, uint32_t frame_us)
{
    b->frames++;
    if (raster_us > b->raster_max_us) b->raster_max_us = raster_us;
    if (frame_us > b->frame_max_us) b->frame_max_us = frame_us;
}

bool max_m0_beat_due(max_m0_beat_t *b, uint32_t now_ms)
{
    if (!b->started) {
        b->started = true;
        b->last_ms = now_ms;
        return false;
    }
    // Unsigned elapsed time stays right across the counter's wrap.
    if (now_ms - b->last_ms < MAX_M0_BEAT_MS) return false;
    b->last_ms = now_ms;
    return true;
}

bool max_m0_beat_line(max_m0_beat_t *b, const max_m0_vitals_t *v, char *out, size_t cap)
{
    char touch[12] = "none";   // room for any unsigned in hex, so no compiler sees a cut
    if (v->touch_addr >= 0) snprintf(touch, sizeof touch, "0x%02X", (unsigned)v->touch_addr);
    const int n = snprintf(out, cap,
                           "alive up=%" PRIu32 " frames=%" PRIu32 " raster_max_us=%" PRIu32 " frame_max_us=%" PRIu32
                           " heap=%" PRIu32 " heap_min=%" PRIu32 " psram=%" PRIu32 " psram_min=%" PRIu32 " touch=%s",
                           v->up_s, b->frames, b->raster_max_us, b->frame_max_us, v->heap_kb, v->heap_min_kb,
                           v->psram_kb, v->psram_min_kb, touch);
    b->raster_max_us = b->frame_max_us = 0;
    return n >= 0 && (size_t)n < cap;
}
