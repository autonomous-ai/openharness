// The heartbeat (main/app/max_beat.c): its 10 s window, the frame maxima and the `alive` line with the cable, talk and send numbers,
// who turns the strips and how many strips the CPU turned for the PPA.
// Built alone: cc ... -I main/app main/app/max_beat.c this.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cable/cable_link.h"   // CABLE_LOG_LINE_MAX: the cable's cut of a log line
#include "max_beat.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

static void test_window(void)
{
    max_beat_t b = {0};
    CHECK(!max_beat_due(&b, 3000));   // the clock starts
    CHECK(!max_beat_due(&b, 12999));
    CHECK(max_beat_due(&b, 13000));
    CHECK(!max_beat_due(&b, 22999));
    CHECK(max_beat_due(&b, 23000));

    // A late check restarts the clock at now: the next line is 10 s after it, not a catch-up burst.
    max_beat_t late = {0};
    CHECK(!max_beat_due(&late, 0));
    CHECK(max_beat_due(&late, 25000));
    CHECK(!max_beat_due(&late, 25010));
    CHECK(!max_beat_due(&late, 34999));
    CHECK(max_beat_due(&late, 35000));

    // Across the millisecond counter's wrap the beat keeps its 10 s.
    max_beat_t w = {0};
    CHECK(!max_beat_due(&w, UINT32_MAX - 2000));
    CHECK(!max_beat_due(&w, UINT32_MAX));
    CHECK(!max_beat_due(&w, 7998));
    CHECK(max_beat_due(&w, 7999));
    CHECK(!max_beat_due(&w, 17998));
    CHECK(max_beat_due(&w, 17999));
}

static void test_line(void)
{
    max_beat_t b = {0};
    max_beat_frame(&b, "home", 7600, 9100);
    max_beat_frame(&b, "need", 300, 400);
    max_beat_frame(&b, "home", 500, 9000);

    char line[MAX_BEAT_LINE];
    const max_vitals_t v = {
        .up_s = 13, .heap_kb = 312, .heap_min_kb = 300, .psram_kb = 31000, .psram_min_kb = 30900,
        .touch_addr = 0x14, .touch_reads = 90210, .touch_read_timeouts = 3, .touch_read_max_ms = 5, .session = true,
        .seq_gaps = 0, .corrupt = 2, .discarded = 17, .isr_rx = 123456, .ring_drop = 0,
        .talk = 3, .sent = 2, .cancel = 1, .silent = 1, .vfail = 4, .ppa = true, .ppa_cpu = 5,
        .dropped_logs = 6, .touch_send_max_us = 40, .render_send_max_us = 200000, .voice_send_max_us = 1200,
        .tx_send_max_us = 100000,
    };
    CHECK(max_beat_line(&b, &v, line, sizeof line));
    CHECK(strcmp(line, "alive up=13 frames=3 screen=home,need raster_max_us=7600 frame_max_us=9100 heap=312 "
                       "heap_min=300 psram=31000 "
                       "psram_min=30900 touch=0x14 session=1 seq_gaps=0 corrupt=2 discarded=17 isr_rx=123456 "
                       "ring_drop=0 talk=3 sent=2 cancel=1 silent=1 vfail=4 ppa=1 ppa_cpu=5 link_dropped_logs=6") == 0);
    // The send times on their own line beside it (#5475).
    CHECK(max_beat_sends(&v, line, sizeof line));
    CHECK(strcmp(line, "sends touch_send_max_us=40 render_send_max_us=200000 voice_send_max_us=1200 "
                       "tx_send_max_us=100000") == 0);
    // The touch reads on theirs (#5471).
    CHECK(max_beat_reads(&v, line, sizeof line));
    CHECK(strcmp(line, "reads touch_reads=90210 touch_read_timeouts=3 touch_read_max_ms=5") == 0);

    // Frames count from boot, the maxima from the last line; no touch controller, no session, and the CPU turns.
    max_vitals_t none = v;
    none.touch_addr = -1;
    none.session = false;
    none.ppa = false;
    CHECK(max_beat_line(&b, &none, line, sizeof line));
    CHECK(strcmp(line, "alive up=13 frames=3 screen=home raster_max_us=0 frame_max_us=0 heap=312 heap_min=300 "
                       "psram=31000 "
                       "psram_min=30900 touch=none session=0 seq_gaps=0 corrupt=2 discarded=17 isr_rx=123456 "
                       "ring_drop=0 talk=3 sent=2 cancel=1 silent=1 vfail=4 ppa=0 ppa_cpu=5 link_dropped_logs=6") == 0);

    // The die temperature (#5473), after the rest when the sensor read; none without a reading.
    max_vitals_t warm = v;
    warm.die_ok = true;
    warm.die_tenths = 415;
    CHECK(max_beat_line(&b, &warm, line, sizeof line));
    CHECK(strstr(line, " ppa_cpu=5 link_dropped_logs=6 die=41.5") != NULL);
    CHECK(max_beat_line(&b, &v, line, sizeof line) && strstr(line, " die=") == NULL);

    // No talk and no send yet: the talk numbers and the send times still show, at zero.
    const max_vitals_t empty = {.touch_addr = -1};
    CHECK(max_beat_line(&b, &empty, line, sizeof line));
    const char *tail = " ring_drop=0 talk=0 sent=0 cancel=0 silent=0 vfail=0 ppa=0 ppa_cpu=0 link_dropped_logs=0";
    CHECK(strlen(line) > strlen(tail) && strcmp(line + strlen(line) - strlen(tail), tail) == 0);
    CHECK(max_beat_sends(&empty, line, sizeof line));
    CHECK(!strcmp(line, "sends touch_send_max_us=0 render_send_max_us=0 voice_send_max_us=0 tx_send_max_us=0"));

    // A buffer too small for the line: cut and NUL-terminated, nothing written past it, and the maxima restart.
    char buf[48];
    memset(buf, 'x', sizeof buf);
    max_beat_frame(&b, "need", 42, 43);
    CHECK(!max_beat_line(&b, &v, buf, 40));
    CHECK(strlen(buf) == 39 && strncmp(buf, "alive up=13 frames=4 screen=home,need r", 39) == 0);
    for (size_t i = 40; i < sizeof buf; i++) CHECK(buf[i] == 'x');
    CHECK(max_beat_line(&b, &v, line, sizeof line));
    CHECK(strstr(line, " raster_max_us=0 frame_max_us=0 ") != NULL);
}

// The screens on the glass in the line's window (#5906), so a Needs you card or a done agent's recap shows in the log:
// the one on at the window's start, then each other one painted, in the order first painted, each once.
static void test_screens(void)
{
    max_beat_t b = {0};
    const max_vitals_t v = {.touch_addr = -1};
    char line[MAX_BEAT_LINE];
    CHECK(max_beat_line(&b, &v, line, sizeof line) && strstr(line, " frames=0 screen=none raster_max_us=") != NULL);

    max_beat_frame(&b, "unlinked", 1, 1);
    max_beat_frame(&b, "home", 1, 1);
    max_beat_frame(&b, "need", 1, 1);
    max_beat_frame(&b, "home", 1, 1);
    max_beat_frame(&b, "need", 1, 1);
    CHECK(max_beat_line(&b, &v, line, sizeof line));
    CHECK(strstr(line, " screen=unlinked,home,need raster_max_us=") != NULL);

    // A window with no frame painted: the screen still on the glass.
    CHECK(max_beat_line(&b, &v, line, sizeof line) && strstr(line, " frames=5 screen=need raster_max_us=") != NULL);

    // The next window starts with the screen that was on, then the ones it moves to.
    max_beat_frame(&b, "agent", 1, 1);
    max_beat_frame(&b, "recap", 1, 1);
    CHECK(max_beat_line(&b, &v, line, sizeof line) && strstr(line, " screen=need,agent,recap raster_max_us=") != NULL);
    CHECK(max_beat_line(&b, &v, line, sizeof line) && strstr(line, " screen=recap raster_max_us=") != NULL);
}

// The longest lines, every number at UINT32_MAX, fit the MAX_BEAT_LINE bytes the caller gives them, and the cable's cut
// with the log's own prefix: cable_link.c frames a log line of at most CABLE_LOG_LINE_MAX - 1 bytes and cuts the rest.
#define LOG_PREFIX_MAX (sizeof "I (4294967295) max: " - 1)
static void test_longest(void)
{
    max_beat_t b = {.frames = UINT32_MAX - MAX_BEAT_SCREENS};
    // Every screen max_screen_name names (max_feed.c), all in one window: the longest list.
    const char *every[MAX_BEAT_SCREENS] = {"unlinked", "empty", "home", "agent", "recap", "talk", "need", "update",
                                           "apps"};
    for (int i = 0; i < MAX_BEAT_SCREENS; i++) max_beat_frame(&b, every[i], UINT32_MAX, UINT32_MAX);
    const max_vitals_t v = {
        .up_s = UINT32_MAX, .heap_kb = UINT32_MAX, .heap_min_kb = UINT32_MAX, .psram_kb = UINT32_MAX,
        .psram_min_kb = UINT32_MAX, .touch_addr = 0x5D, .touch_reads = UINT32_MAX, .touch_read_timeouts = UINT32_MAX,
        .touch_read_max_ms = UINT32_MAX, .session = true, .seq_gaps = UINT32_MAX,
        .corrupt = UINT32_MAX, .discarded = UINT32_MAX, .isr_rx = UINT32_MAX, .ring_drop = UINT32_MAX,
        .talk = UINT32_MAX, .sent = UINT32_MAX, .cancel = UINT32_MAX, .silent = UINT32_MAX, .vfail = UINT32_MAX,
        .ppa = true, .ppa_cpu = UINT32_MAX, .dropped_logs = UINT32_MAX, .touch_send_max_us = UINT32_MAX,
        .render_send_max_us = UINT32_MAX, .voice_send_max_us = UINT32_MAX, .tx_send_max_us = UINT32_MAX,
        .die_ok = true, .die_tenths = INT32_MIN,
    };
    char line[MAX_BEAT_LINE];
    CHECK(max_beat_line(&b, &v, line, sizeof line));
    CHECK(strstr(line, " frames=4294967295 screen=unlinked,empty,home,agent,recap,talk,need,update,apps "
                       "raster_max_us=4294967295 ") != NULL);
    CHECK(strstr(line, " touch=0x5D session=1 seq_gaps=4294967295 ") != NULL);
    CHECK(strstr(line, " ring_drop=4294967295 ") != NULL);
    // The die clamped, last.
    CHECK(strstr(line, " vfail=4294967295 ppa=1 ppa_cpu=4294967295 link_dropped_logs=4294967295 die=-99.9") != NULL);
    CHECK(strlen(line) < MAX_BEAT_LINE && LOG_PREFIX_MAX + strlen(line) < CABLE_LOG_LINE_MAX);
    CHECK(max_beat_sends(&v, line, sizeof line));
    CHECK(strstr(line, " voice_send_max_us=4294967295 tx_send_max_us=4294967295") != NULL);
    CHECK(strlen(line) < MAX_BEAT_LINE && LOG_PREFIX_MAX + strlen(line) < CABLE_LOG_LINE_MAX);
    CHECK(max_beat_reads(&v, line, sizeof line));
    CHECK(strcmp(line, "reads touch_reads=4294967295 touch_read_timeouts=4294967295 touch_read_max_ms=4294967295") == 0);
    CHECK(strlen(line) < MAX_BEAT_LINE && LOG_PREFIX_MAX + strlen(line) < CABLE_LOG_LINE_MAX);
    CHECK(MAX_BEAT_LINE + LOG_PREFIX_MAX <= CABLE_LOG_LINE_MAX);   // no line the buffer holds can pass the cut
}

int main(void)
{
    test_window();
    test_line();
    test_screens();
    test_longest();
    printf("test_max_beat: %d checks passed\n", checks);
    return 0;
}
