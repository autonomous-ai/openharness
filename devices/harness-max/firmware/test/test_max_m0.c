// The M0 loop logic (main/app/max_m0.c): the touch dot, the boot backlight sweep and the heartbeat line. Built alone:
// cc ... -DHT_WIDTH=1920 -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12 -I main/app -I <pro>/main/display main/app/max_m0.c this.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "max_m0.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

static void test_touch(void)
{
    max_m0_touch_t t = {0};
    CHECK(max_m0_touch(&t, PRO_TOUCH_NONE, 0, 0) == MAX_M0_TOUCH_SAME && !t.has_dot);
    CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 100, 200) == MAX_M0_TOUCH_DOWN && t.has_dot && t.x == 100 && t.y == 200);
    CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 100, 200) == MAX_M0_TOUCH_SAME);
    CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 110, 205) == MAX_M0_TOUCH_MOVED && t.x == 110 && t.y == 205);
    CHECK(max_m0_touch(&t, PRO_TOUCH_ERROR, 0, 0) == MAX_M0_TOUCH_SAME && t.x == 110);   // a failed read is not a lift
    CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 120, 210) == MAX_M0_TOUCH_MOVED);              // so this is no new touch-down
    CHECK(max_m0_touch(&t, PRO_TOUCH_NONE, 0, 0) == MAX_M0_TOUCH_SAME && t.has_dot && t.x == 120);  // lifted: the dot stays
    CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 5, 6) == MAX_M0_TOUCH_DOWN);
    CHECK(max_m0_touch(&t, PRO_TOUCH_BAD, 0, 0) == MAX_M0_TOUCH_SAME && t.x == 5);   // a second finger cancels
    CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 50, 60) == MAX_M0_TOUCH_SAME && t.x == 5);  // ignored until every finger is up
    CHECK(max_m0_touch(&t, PRO_TOUCH_ERROR, 0, 0) == MAX_M0_TOUCH_SAME);             // a failed read lifts nothing
    CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 50, 60) == MAX_M0_TOUCH_SAME && t.x == 5);
    CHECK(max_m0_touch(&t, PRO_TOUCH_NONE, 0, 0) == MAX_M0_TOUCH_SAME);
    CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 50, 60) == MAX_M0_TOUCH_DOWN && t.x == 50 && t.y == 60);
}

// One call of the sweep: the level it sets, or -1 for none.
static int sweep_at(max_m0_sweep_t *s, uint32_t now_ms)
{
    uint8_t level = 0;
    return max_m0_sweep(s, now_ms, &level) ? level : -1;
}

static void test_sweep(void)
{
    max_m0_sweep_t s = {0};
    CHECK(sweep_at(&s, 5000) == 20);   // the first frame
    CHECK(sweep_at(&s, 5999) == -1);
    CHECK(sweep_at(&s, 6000) == 128);
    CHECK(sweep_at(&s, 7000) == 255);
    for (uint32_t now = 7010; now <= 60000; now += 10) CHECK(sweep_at(&s, now) == -1);   // then it stays at 255

    // A late frame delays the next step a full second from now rather than bursting the overdue ones.
    max_m0_sweep_t late = {0};
    CHECK(sweep_at(&late, 5000) == 20);
    CHECK(sweep_at(&late, 8500) == 128);
    CHECK(sweep_at(&late, 8510) == -1);
    CHECK(sweep_at(&late, 9500) == 255);

    // Across the millisecond counter's wrap: one step a second, neither stalled nor all at once.
    max_m0_sweep_t w = {0};
    CHECK(sweep_at(&w, UINT32_MAX - 500) == 20);
    CHECK(sweep_at(&w, UINT32_MAX) == -1);
    CHECK(sweep_at(&w, 0) == -1);
    CHECK(sweep_at(&w, 498) == -1);
    CHECK(sweep_at(&w, 499) == 128);
    CHECK(sweep_at(&w, 500) == -1);
    CHECK(sweep_at(&w, 1499) == 255);
}

static void test_beat(void)
{
    max_m0_beat_t b = {0};
    CHECK(!max_m0_beat_due(&b, 3000));   // the clock starts
    CHECK(!max_m0_beat_due(&b, 12999));
    max_m0_beat_frame(&b, 7600, 9100);
    max_m0_beat_frame(&b, 300, 400);
    max_m0_beat_frame(&b, 500, 9000);
    CHECK(max_m0_beat_due(&b, 13000));

    char line[160];
    const max_m0_vitals_t v = {13, 312, 300, 31000, 30900, 0x14};
    CHECK(max_m0_beat_line(&b, &v, line, sizeof line));
    CHECK(strcmp(line, "alive up=13 frames=3 raster_max_us=7600 frame_max_us=9100 heap=312 heap_min=300 psram=31000 "
                       "psram_min=30900 touch=0x14") == 0);

    CHECK(!max_m0_beat_due(&b, 22999));
    CHECK(max_m0_beat_due(&b, 23000));
    const max_m0_vitals_t none = {23, 312, 300, 31000, 30900, -1};
    CHECK(max_m0_beat_line(&b, &none, line, sizeof line));   // frames count from boot, the maxima from the last line
    CHECK(strcmp(line, "alive up=23 frames=3 raster_max_us=0 frame_max_us=0 heap=312 heap_min=300 psram=31000 "
                       "psram_min=30900 touch=none") == 0);

    // A buffer too small for the line: cut and NUL-terminated, nothing written past it.
    char buf[24];
    memset(buf, 'x', sizeof buf);
    max_m0_beat_frame(&b, 42, 43);
    CHECK(!max_m0_beat_line(&b, &v, buf, 16));
    CHECK(strlen(buf) == 15 && strncmp(buf, "alive up=13 fra", 15) == 0);
    for (size_t i = 16; i < sizeof buf; i++) CHECK(buf[i] == 'x');
    CHECK(max_m0_beat_line(&b, &v, line, sizeof line));   // the maxima restarted with the cut line too
    CHECK(strstr(line, " raster_max_us=0 frame_max_us=0 ") != NULL);

    // A late check restarts the clock at now: the next line is 10 s after it, not a catch-up burst.
    max_m0_beat_t late = {0};
    CHECK(!max_m0_beat_due(&late, 0));
    CHECK(max_m0_beat_due(&late, 25000));
    CHECK(!max_m0_beat_due(&late, 25010));
    CHECK(!max_m0_beat_due(&late, 34999));
    CHECK(max_m0_beat_due(&late, 35000));

    // Across the millisecond counter's wrap the beat keeps its 10 s.
    max_m0_beat_t w = {0};
    CHECK(!max_m0_beat_due(&w, UINT32_MAX - 2000));
    CHECK(!max_m0_beat_due(&w, UINT32_MAX));
    CHECK(!max_m0_beat_due(&w, 7998));
    CHECK(max_m0_beat_due(&w, 7999));
    CHECK(!max_m0_beat_due(&w, 17998));
    CHECK(max_m0_beat_due(&w, 17999));
}

int main(void)
{
    test_touch();
    test_sweep();
    test_beat();
    printf("test_max_m0: %d checks passed\n", checks);
    return 0;
}
