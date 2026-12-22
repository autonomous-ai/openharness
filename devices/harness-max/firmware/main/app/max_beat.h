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
// The screens a line's window can name: every name max_screen_name gives (max_feed.c), each once (#5906).
#define MAX_BEAT_SCREENS 9
typedef struct {
    uint32_t frames, raster_max_us, frame_max_us, last_ms;
    bool started;
    // The window's screens, in the order first painted; the first is the one on the glass when it began. Fixed names
    // (max_screen_name), never content.
    const char *shown[MAX_BEAT_SCREENS];
    int shown_n;
    const char *current;   // the last frame's: the next window's first; NULL before the first frame
} max_beat_t;
// What the line reports beside the frames, numbers only.
typedef struct {
    uint32_t up_s, heap_kb, heap_min_kb, psram_kb, psram_min_kb;
    int touch_addr;                                             // < 0: no touch controller
    uint32_t touch_reads, touch_read_timeouts, touch_read_max_ms;   // touch_health_stats() (#5471)
    bool session;                                               // pro_cable_connected()
    uint32_t seq_gaps, corrupt, discarded, isr_rx, ring_drop;   // pro_cable_seq_gaps(), cable_link_stats()
    // Talks from boot: started, sent, cancelled (Cancel, or a tap before the mic opened), cut by the 10 s silence rule,
    // and voice failures (a refused start, a voice error, a notice from pro_voice_tick, a clip lost to a DMA overrun).
    uint32_t talk, sent, cancel, silent, vfail;
    bool ppa;           // max_display_ppa(): the PPA turns the strips; false once the CPU does
    uint32_t ppa_cpu;   // max_display_ppa_cpu(): strips from boot the CPU turned; the PPA could not turn them safely
    uint32_t dropped_logs;   // cable_link_stats(): log lines the busy port dropped, from boot
    // cable_link_sender_max_take(): the longest send call per task since the last line, µs (#5475). The Max has no button.
    uint32_t touch_send_max_us, render_send_max_us, voice_send_max_us, tx_send_max_us;
    bool die_ok;          // the die temperature read (#5473, ram_telemetry_die_tenths): die= on the line, else none
    int32_t die_tenths;   // tenths of a degree, clamped on the line to ±99.9 (sys/ram_telemetry.h die_text)
} max_vitals_t;
// The caller's line buffer: every number at UINT32_MAX and every screen fit, and so does the log's prefix under the
// cable's cut of a log line (cable_link.h CABLE_LOG_LINE_MAX, 512; test_max_beat.c checks it).
#define MAX_BEAT_LINE 492
// A present that pushed pixels: the screen it drew (max_screen_name), its raster and whole-frame times.
void max_beat_frame(max_beat_t *b, const char *screen, uint32_t raster_us, uint32_t frame_us);
// The first call starts the clock; true when MAX_BEAT_MS have passed, which restarts it at now_ms.
bool max_beat_due(max_beat_t *b, uint32_t now_ms);
// The `alive ...` line into out (cap bytes, NUL-terminated); every number at UINT32_MAX fits in MAX_BEAT_LINE. False: it did
// not fit and was cut. The maxima restart either way, and the next window's screens start with the one on the glass.
bool max_beat_line(max_beat_t *b, const max_vitals_t *v, char *out, size_t cap);
// The `sends ...` line logged beside it (#5475): the send times, on their own so neither line passes the cable's cut.
bool max_beat_sends(const max_vitals_t *v, char *out, size_t cap);
// The `reads ...` line beside them (#5471): the touch reads, on their own for the same reason.
bool max_beat_reads(const max_vitals_t *v, char *out, size_t cap);
