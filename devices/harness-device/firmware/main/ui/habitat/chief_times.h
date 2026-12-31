// What the log says of Chief's screens: how long the pictures of one took, as it is left, and when to say what memory there is. Pure C11, the render task's.
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

enum { HT_CHIEF_SCREENS = 8, HT_CHIEF_SETTLES_MS = 2000 };
typedef struct {
    const char *screen;   // by pod_ui_screen_name, NULL before the first
    uint32_t since, pictures, raster_max_us, all_max_us;
    uint64_t raster_us, all_us;             // raster: drawing alone. all: from the model to the last point on the glass
    const char *said[HT_CHIEF_SCREENS];     // of these the log has the memory
} ht_chief_times_t;

// The screen that is on now. True: another one was, and `left` has its times.
static inline bool ht_chief_times_on(ht_chief_times_t *t, const char *screen, uint32_t now, ht_chief_times_t *left)
{
    if (t->screen && !strcmp(t->screen, screen)) return false;
    *left = *t;
    t->screen = screen;
    t->since = now;
    t->pictures = t->raster_max_us = t->all_max_us = 0;
    t->raster_us = t->all_us = 0;
    return left->pictures;
}

static inline void ht_chief_times_drew(ht_chief_times_t *t, uint32_t raster_us, uint32_t all_us)
{
    t->pictures++;
    t->raster_us += raster_us;
    t->all_us += all_us;
    if (raster_us > t->raster_max_us) t->raster_max_us = raster_us;
    if (all_us > t->all_max_us) t->all_max_us = all_us;
}

// True once for each screen since the dial's start, as it has been on for a while: by then what it needs is taken. `making`: his light and keys are not there yet.
static inline bool ht_chief_times_settled(ht_chief_times_t *t, uint32_t now, bool making)
{
    if (!t->screen || making || now - t->since < HT_CHIEF_SETTLES_MS) return false;
    for (int i = 0; i < HT_CHIEF_SCREENS; i++) {
        if (!t->said[i]) {
            t->said[i] = t->screen;
            return true;
        }
        if (!strcmp(t->said[i], t->screen)) return false;
    }
    return false;
}
