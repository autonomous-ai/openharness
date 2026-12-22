// The Harness Max heartbeat (see max_beat.h).
#include "max_beat.h"

#include <inttypes.h>
#include <stdio.h>
#include <string.h>

#include "sys/ram_telemetry.h"   // die_text

void max_beat_frame(max_beat_t *b, const char *screen, uint32_t raster_us, uint32_t frame_us)
{
    int i = 0;
    while (i < b->shown_n && strcmp(b->shown[i], screen)) i++;
    if (i == b->shown_n && i < MAX_BEAT_SCREENS) b->shown[b->shown_n++] = screen;
    b->current = screen;
    b->frames++;
    if (raster_us > b->raster_max_us) b->raster_max_us = raster_us;
    if (frame_us > b->frame_max_us) b->frame_max_us = frame_us;
}

bool max_beat_due(max_beat_t *b, uint32_t now_ms)
{
    if (!b->started) {
        b->started = true;
        b->last_ms = now_ms;
        return false;
    }
    // Unsigned elapsed time stays right across the counter's wrap.
    if (now_ms - b->last_ms < MAX_BEAT_MS) return false;
    b->last_ms = now_ms;
    return true;
}

bool max_beat_line(max_beat_t *b, const max_vitals_t *v, char *out, size_t cap)
{
    char touch[12] = "none";   // room for any unsigned in hex, so no compiler sees a cut
    if (v->touch_addr >= 0) snprintf(touch, sizeof touch, "0x%02X", (unsigned)v->touch_addr);
    // Each fixed name is at most 8 letters and a comma. Before the first frame: none.
    char screens[MAX_BEAT_SCREENS * 9 + 1] = "none";
    size_t at = 0;
    for (int i = 0; i < b->shown_n; i++) {
        const int w = snprintf(screens + at, sizeof screens - at, "%s%s", i ? "," : "", b->shown[i]);
        if (w < 0 || (size_t)w >= sizeof screens - at) break;
        at += (size_t)w;
    }
    b->shown_n = 0;
    if (b->current) b->shown[b->shown_n++] = b->current;
    const int n = snprintf(out, cap,
                           "alive up=%" PRIu32 " frames=%" PRIu32 " screen=%s raster_max_us=%" PRIu32
                           " frame_max_us=%" PRIu32
                           " heap=%" PRIu32 " heap_min=%" PRIu32 " psram=%" PRIu32 " psram_min=%" PRIu32 " touch=%s"
                           " session=%d seq_gaps=%" PRIu32 " corrupt=%" PRIu32 " discarded=%" PRIu32
                           " isr_rx=%" PRIu32 " ring_drop=%" PRIu32 " talk=%" PRIu32 " sent=%" PRIu32
                           " cancel=%" PRIu32 " silent=%" PRIu32 " vfail=%" PRIu32 " ppa=%d"
                           " ppa_cpu=%" PRIu32 " link_dropped_logs=%" PRIu32,
                           v->up_s, b->frames, screens, b->raster_max_us, b->frame_max_us, v->heap_kb, v->heap_min_kb,
                           v->psram_kb, v->psram_min_kb, touch, v->session ? 1 : 0, v->seq_gaps, v->corrupt,
                           v->discarded, v->isr_rx, v->ring_drop, v->talk, v->sent, v->cancel, v->silent, v->vfail,
                           v->ppa ? 1 : 0, v->ppa_cpu, v->dropped_logs);
    b->raster_max_us = b->frame_max_us = 0;
    if (n < 0 || (size_t)n >= cap || !v->die_ok) return n >= 0 && (size_t)n < cap;
    char die[8];
    die_text(die, sizeof die, v->die_tenths);
    const int more = snprintf(out + n, cap - (size_t)n, " die=%s", die);
    return more >= 0 && (size_t)(n + more) < cap;
}

bool max_beat_sends(const max_vitals_t *v, char *out, size_t cap)
{
    const int n = snprintf(out, cap,
                           "sends touch_send_max_us=%" PRIu32 " render_send_max_us=%" PRIu32 " voice_send_max_us=%" PRIu32
                           " tx_send_max_us=%" PRIu32,
                           v->touch_send_max_us, v->render_send_max_us, v->voice_send_max_us, v->tx_send_max_us);
    return n >= 0 && (size_t)n < cap;
}

bool max_beat_reads(const max_vitals_t *v, char *out, size_t cap)
{
    const int n = snprintf(out, cap,
                           "reads touch_reads=%" PRIu32 " touch_read_timeouts=%" PRIu32 " touch_read_max_ms=%" PRIu32,
                           v->touch_reads, v->touch_read_timeouts, v->touch_read_max_ms);
    return n >= 0 && (size_t)n < cap;
}
