// The `frames` log line (README, Log lines): the screen on the glass by name (pod_ui_screen_name) and the per-screen
// window of frame stats (app/frame_stats.h) the render task logs. Synthetic times.
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "app/frame_stats.h"
#include "app/pod_glue.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)
#define NAME(s) do { const char *got_ = pod_ui_screen_name(&U); \
    if (strcmp(got_, (s))) { fprintf(stderr, "FAIL line %d: screen %s, want %s\n", __LINE__, got_, (s)); abort(); } checks++; } while (0)

static pod_ui_t U;

static pod_frame_t *top(void) { return &U.nav.stack[U.nav.depth - 1]; }
static void push(pod_view_t v) { U.nav.stack[U.nav.depth] = (pod_frame_t){.view = v}; U.nav.depth++; }

static void fresh(void)
{
    memset(&U, 0, sizeof U);
    pod_ui_init(&U);
    U.model.linked = true;
}

static void pets_names(void)
{
    fresh();
    NAME("tabs");   // Home on Harness's tabs (the zeroed nav, no apps)
    U.model.app_count = 1;
    U.model.apps[0] = (pod_app_t){.id = "chatgpt", .name = "ChatGPT", .count = 2};
    NAME("apps");   // Home's level 1: an app's card
    U.model.app_count = 0;
    push(POD_V_AGENT);
    NAME("agent");
    top()->view = POD_V_RECAP;
    NAME("recap");
    top()->view = POD_V_TALK;
    NAME("talk");
    top()->view = POD_V_INBOX;
    NAME("inbox");
    U.nav.card.up = true;
    NAME("need");   // the card screen over the stack
    pod_ui_ota(&U, "0.1.0", "0.1.1", 40, false);
    NAME("ota");    // the update owns the glass
    pod_ui_ota(&U, "0.1.0", "0.1.1", -1, false);
    NAME("need");
    U.nav.depth = 0;
    U.nav.card.up = false;
    NAME("tabs");   // no frame draws Home
}

static frame_stats_t W, D;

// One painted frame that ended at end_ms, its whole time frame_ms; touch_ms the touch it is the first frame after.
static bool frame(const char *screen, uint32_t end_ms, uint32_t raster_us, uint32_t frame_ms, uint32_t px, uint32_t touch_ms)
{
    return frame_stats_frame(&W, screen, end_ms, raster_us, frame_ms * 1000, px, (frame_touch_t){.ms = touch_ms}, &D);
}

// The same, with the touch's time split (#5491): to the scene pass, the lock wait and the scene build.
static bool touched(const char *screen, uint32_t end_ms, uint32_t frame_ms, uint32_t touch_ms, uint32_t wait_us,
                    uint32_t lock_us, uint32_t build_us)
{
    const frame_touch_t t = {.ms = touch_ms, .wait_us = wait_us, .lock_us = lock_us, .build_us = build_us};
    return frame_stats_frame(&W, screen, end_ms, 1000, frame_ms * 1000, 1000, t, &D);
}

static void line_is(const frame_stats_t *w, const char *want)
{
    char got[FRAME_STATS_LINE_MAX];
    frame_stats_line(w, got, sizeof got);
    if (strcmp(got, want)) { fprintf(stderr, "FAIL line:\n got  %s\n want %s\n", got, want); abort(); }
    checks++;
}

static void window_by_screen(void)
{
    memset(&W, 0, sizeof W);
    // Notices from 10,000 ms (its first frame's start): three frames, the second after a touch at 10,050.
    CHECK(!frame("inbox", 10040, 30000, 40, 518400, 0));
    CHECK(!frame("inbox", 10140, 20000, 30, 100000, 10050));
    CHECK(!frame("inbox", 10440, 10000, 20, 50000, 0));
    // The screen changes at 10,480 (the next frame's start): the window just left is handed back, 480 ms long.
    CHECK(frame("talk", 10500, 5000, 20, 1000, 10470));
    CHECK(!strcmp(D.screen, "inbox") && D.n == 3 && D.start_ms == 10000 && D.end_ms == 10480);
    CHECK(D.raster_max_us == 30000 && D.raster_sum_us == 60000 && D.frame_max_us == 40000 && D.frame_sum_us == 90000);
    CHECK(D.px_sum == 668400 && D.gap_max_ms == 300);   // 10,140 -> 10,440
    CHECK(D.touch_n == 1 && D.touch_sum_ms == 90 && D.touch_max_ms == 90);
    line_is(&D, "frames screen=inbox n=3 s=0.5 fps=6.3 raster_avg_us=20000 raster_max_us=30000 frame_avg_us=30000 "
                "frame_max_us=40000 px_avg=222800 gap_max_ms=300 touch_n=1 touch_avg_ms=90 touch_max_ms=90 "
                "touch_wait_avg_us=0 touch_wait_max_us=0 touch_lock_avg_us=0 touch_lock_max_us=0 touch_build_avg_us=0 "
                "touch_build_max_us=0");
    // The new window began at that frame's start and holds it, its touch too.
    CHECK(!strcmp(W.screen, "talk") && W.n == 1 && W.start_ms == 10480 && W.touch_n == 1 && W.touch_max_ms == 30);
    CHECK(W.gap_max_ms == 0);   // one frame: no gap
}

static void heartbeat_close(void)
{
    memset(&W, 0, sizeof W);
    CHECK(!frame_stats_close(&W, 500, &D));   // nothing painted yet: no line
    for (uint32_t t = 1066; t <= 10000; t += 66) CHECK(!frame("agent", t, 12000, 15, 230000, 0));
    // The heartbeat at 10,000: the window (1,051 .. 10,000) is handed back and the screen's next window starts there.
    CHECK(frame_stats_close(&W, 10000, &D));
    CHECK(!strcmp(D.screen, "agent") && D.n == 136 && D.start_ms == 1051 && D.end_ms == 10000);
    line_is(&D, "frames screen=agent n=136 s=8.9 fps=15.2 raster_avg_us=12000 raster_max_us=12000 frame_avg_us=15000 "
                "frame_max_us=15000 px_avg=230000 gap_max_ms=66 touch_n=0 touch_avg_ms=0 touch_max_ms=0 "
                "touch_wait_avg_us=0 touch_wait_max_us=0 touch_lock_avg_us=0 touch_lock_max_us=0 touch_build_avg_us=0 "
                "touch_build_max_us=0");
    CHECK(!strcmp(W.screen, "agent") && W.n == 0 && W.start_ms == 10000);
    // The first frame after it has no gap across the line, and the same screen opens no new line.
    CHECK(!frame("agent", 12000, 12000, 15, 230000, 0));
    CHECK(W.n == 1 && W.gap_max_ms == 0 && W.start_ms == 10000);
    // Asleep at 13,000: its window goes out; nothing is painted until the wake at 400,000, whose close only restarts it.
    CHECK(frame_stats_close(&W, 13000, &D) && D.n == 1 && D.end_ms == 13000);
    CHECK(!frame_stats_close(&W, 400000, &D));
    CHECK(W.start_ms == 400000 && W.n == 0);
    // A window that left with no frames (closed, then the screen changed) gives no line.
    CHECK(!frame("tabs", 400100, 9000, 20, 1000, 0));
    CHECK(W.start_ms == 400080 && W.n == 1);
}

static void bounds(void)
{
    memset(&W, 0, sizeof W);
    // A frame that ends at its start (0 ms) and the clock's wrap: no division by zero, no wrapped gap or latency.
    CHECK(!frame("talk", 0xFFFFFFF0u, 100, 0, 1, 0xFFFFFFE0u));
    CHECK(!frame("talk", 0x00000010u, 100, 0, 1, 0));
    CHECK(W.gap_max_ms == 32 && W.touch_max_ms == 16);
    CHECK(frame_stats_close(&W, 0x00000010u, &D));
    line_is(&D, "frames screen=talk n=2 s=0.0 fps=62.5 raster_avg_us=100 raster_max_us=100 frame_avg_us=0 frame_max_us=0 "
                "px_avg=1 gap_max_ms=32 touch_n=1 touch_avg_ms=16 touch_max_ms=16 "
                "touch_wait_avg_us=0 touch_wait_max_us=0 touch_lock_avg_us=0 touch_lock_max_us=0 touch_build_avg_us=0 "
                "touch_build_max_us=0");
    memset(&D, 0, sizeof D);
    D.screen = "other";
    D.n = 1;
    line_is(&D, "frames screen=other n=1 s=0.0 fps=1000.0 raster_avg_us=0 raster_max_us=0 frame_avg_us=0 frame_max_us=0 "
                "px_avg=0 gap_max_ms=0 touch_n=0 touch_avg_ms=0 touch_max_ms=0 "
                "touch_wait_avg_us=0 touch_wait_max_us=0 touch_lock_avg_us=0 touch_lock_max_us=0 touch_build_avg_us=0 "
                "touch_build_max_us=0");
}

// Where a touch's time went (#5491): each touched frame adds its wait, lock and build; untouched frames add nothing.
static void touch_split(void)
{
    memset(&W, 0, sizeof W);
    CHECK(!touched("tabs", 20030, 2, 20000, 21000, 3000, 4000));
    CHECK(!frame("tabs", 20050, 1000, 2, 1000, 0));
    CHECK(!touched("tabs", 20110, 2, 20090, 9000, 500, 6000));
    CHECK(W.touch_n == 2 && W.touch_wait_max_us == 21000);
    CHECK(W.touch_lock_max_us == 3000 && W.touch_build_max_us == 6000);
    CHECK(frame_stats_close(&W, 20200, &D));
    line_is(&D, "frames screen=tabs n=3 s=0.2 fps=17.4 raster_avg_us=1000 raster_max_us=1000 frame_avg_us=2000 "
                "frame_max_us=2000 px_avg=1000 gap_max_ms=60 touch_n=2 touch_avg_ms=25 touch_max_ms=30 "
                "touch_wait_avg_us=15000 touch_wait_max_us=21000 touch_lock_avg_us=1750 touch_lock_max_us=3000 "
                "touch_build_avg_us=5000 touch_build_max_us=6000");
}

// The longest line, every number at its widest, fits FRAME_STATS_LINE_MAX.
static void longest(void)
{
    frame_stats_t w = {.screen = "inbox", .start_ms = 0, .end_ms = 1, .n = UINT32_MAX, .raster_max_us = UINT32_MAX,
                       .frame_max_us = UINT32_MAX, .gap_max_ms = UINT32_MAX, .raster_sum_us = UINT64_MAX,
                       .frame_sum_us = UINT64_MAX, .px_sum = UINT64_MAX, .touch_n = 1, .touch_sum_ms = UINT32_MAX,
                       .touch_max_ms = UINT32_MAX, .touch_wait_sum_us = UINT32_MAX, .touch_wait_max_us = UINT32_MAX,
                       .touch_lock_sum_us = UINT32_MAX, .touch_lock_max_us = UINT32_MAX,
                       .touch_build_sum_us = UINT32_MAX, .touch_build_max_us = UINT32_MAX};
    char line[FRAME_STATS_LINE_MAX + 64];
    frame_stats_line(&w, line, sizeof line);
    CHECK(strlen(line) < FRAME_STATS_LINE_MAX);
    CHECK(strstr(line, " touch_build_max_us=4294967295") != NULL);
}

int main(void)
{
    pets_names();
    window_by_screen();
    heartbeat_close();
    bounds();
    touch_split();
    longest();
    printf("test_frame_stats: %d checks passed\n", checks);
    return 0;
}
