// The v5 Not connected scene on the 1920 x 480 glass (main/app/max_m0_scene.c): the tile, its "H" and the copy as one
// centred row, and the touch dot kept whole on the glass. Built at the Max glass size with the Pro's compositor and
// baked fonts: cc ... -DHT_WIDTH=1920 -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12 -I main/app -I <pro>/main/display
// -I <pro>/main this main/app/max_m0_scene.c <pro>/main/display/terminal.c <pro>/main/display/pro_canvas.c
// <pro>/main/pod/pod_draw.c pro_fonts.c.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "max_m0_scene.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

static ht_scene_t s;
static uint16_t px[HT_WIDTH * HT_HEIGHT];

static int same_rect(ht_rect_t r, int x, int y, int w, int h) { return r.x == x && r.y == y && r.w == w && r.h == h; }

// The whole glass painted, so UBSan sees every run's raster.
static void paint(void) { ht_raster(&s, (ht_rect_t){0, 0, HT_WIDTH, HT_HEIGHT}, px); }

static int x0;   // the tile's left edge, from the layout

static void test_plain(void)
{
    CHECK(HT_WIDTH == 1920 && HT_HEIGHT == 480);
    max_m0_scene(&s, NULL);
    CHECK(s.background == ht_rgb(0x000000));
    CHECK(s.count == 3);

    const int tw = ht_pro_width(&ph_sb_48, "Not connected");
    x0 = (HT_WIDTH - (72 + 40 + tw)) / 2;

    // The tile: its border colour and radius (the fill is private to pro_canvas.c, so it is checked on pixels).
    CHECK(same_rect(ht_run_bounds(&s.runs[0]), x0, 204, 72, 72));
    CHECK(s.runs[0].fg == ht_rgb(0x2A2A32));
    CHECK(s.runs[0].radius == 17);

    // The "H", centred in the tile to a pixel either way.
    const ht_run_t *h = &s.runs[1];
    CHECK(h->pro_font == &ph_sb_34);
    CHECK(strcmp(h->text, "H") == 0);
    CHECK(h->fg == ht_rgb(0xC6AAEF));
    const ht_rect_t hb = ht_run_bounds(h);
    const int left = hb.x - x0, right = x0 + 72 - (hb.x + hb.w), top = hb.y - 204, bottom = 204 + 72 - (hb.y + hb.h);
    CHECK(left > 0 && right > 0 && top > 0 && bottom > 0);
    CHECK(abs(left - right) <= 1);
    CHECK(abs(top - bottom) <= 1);

    // The copy, 40 px right of the tile, its cell centred on the glass.
    const ht_run_t *t = &s.runs[2];
    CHECK(t->pro_font == &ph_sb_48);
    CHECK(strcmp(t->text, "Not connected") == 0);
    CHECK(t->fg == ht_rgb(0xADA6AD));
    CHECK(same_rect(ht_run_bounds(t), x0 + 112, (HT_HEIGHT - ph_sb_48.height) / 2, tw, ph_sb_48.height));

    // The row as a whole is centred.
    CHECK(abs(x0 - (HT_WIDTH - (t->x + tw))) <= 1);

    paint();
    CHECK(px[240 * HT_WIDTH + x0] == ht_rgb(0x2A2A32));       // the border, mid left edge
    CHECK(px[240 * HT_WIDTH + x0 + 4] == ht_rgb(0x0B0B0E));   // the fill, left of the "H"
    CHECK(px[240 * HT_WIDTH + x0 - 1] == ht_rgb(0x000000));   // the ground
}

// A finger anywhere, even at a corner or off the glass, shows the whole disc, moved in from the edge.
static void test_dot(void)
{
    max_m0_scene(&s, NULL);
    const int n = s.count;
    const struct { max_m0_dot_t dot; int x, y; } cases[] = {
        {{960, 240}, 948, 228},
        {{0, 0}, 0, 0},
        {{1919, 479}, 1896, 456},
        {{-50, 1000}, 0, 456},
        {{2500, -3}, 1896, 0},
    };
    for (size_t i = 0; i < sizeof cases / sizeof cases[0]; i++) {
        max_m0_scene(&s, &cases[i].dot);
        CHECK(s.count == n + 1);
        const ht_run_t *d = &s.runs[n];
        CHECK(same_rect(ht_run_bounds(d), cases[i].x, cases[i].y, MAX_M0_DOT_PX, MAX_M0_DOT_PX));
        CHECK(d->fg == ht_rgb(0xC6AAEF));
        paint();
    }
}

int main(void)
{
    test_plain();
    test_dot();
    printf("test_max_m0_scene: %d checks passed\n", checks);
    return 0;
}
