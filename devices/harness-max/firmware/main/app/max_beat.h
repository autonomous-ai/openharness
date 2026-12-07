// The Harness Max heartbeat: a numbers-only `alive` line every MAX_BEAT_MS. Pure C, no ESP-IDF, so the host test
// checks every decision; max_app.c only gathers the vitals and logs the line.
//
// Times are the uint32 millisecond counter, compared wrap-safe: it wraps after 49.7 days of uptime.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Frames count from boot, the maxima from the last line. Zero-initialised.
#define MAX_BEAT_MS 10000u
typedef struct {
    uint32_t frames, raster_max_us, frame_max_us, last_ms;
    bool started;
} max_beat_t;
// What the line reports beside the frames, numbers only.
typedef struct {
    uint32_t up_s, heap_kb, heap_min_kb, psram_kb, psram_min_kb;
    int touch_addr;                                             // < 0: no touch controller
    bool session;                                               // pro_cable_connected()
    uint32_t seq_gaps, corrupt, discarded, isr_rx, ring_drop;   // pro_cable_seq_gaps(), cable_link_stats()
} max_vitals_t;
// A present that pushed pixels: its raster and whole-frame times.
void max_beat_frame(max_beat_t *b, uint32_t raster_us, uint32_t frame_us);
// The first call starts the clock; true when MAX_BEAT_MS have passed, which restarts it at now_ms.
bool max_beat_due(max_beat_t *b, uint32_t now_ms);
// The `alive ...` line into out (cap bytes, NUL-terminated); every number at UINT32_MAX fits in 320. False: it did
// not fit and was cut. The maxima restart either way.
bool max_beat_line(max_beat_t *b, const max_vitals_t *v, char *out, size_t cap);
