// The Max's screens (main/app/max_view.c): Not connected, No agents yet and the app column, read from the runs of the
// scene drawn, on the Pro's compositor at the Max glass size. max_view reads only max_feed.h's types, so this links
// without max_feed.c.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "max_app_icons.h"
#include "max_fonts.h"
#include "max_view.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

#define INK 0xEAEAF0
#define DIM 0xADA6AD
#define LINE 0x16161C
#define LAVENDER 0xC6AAEF
#define TILE_BORDER 0x2A2A32
#define TILE_FILL 0x0B0B0E

static ht_scene_t s;
static uint16_t px[HT_WIDTH * HT_HEIGHT];
static max_hits_t hits;

static int same_rect(ht_rect_t r, int x, int y, int w, int h) { return r.x == x && r.y == y && r.w == w && r.h == h; }
static uint16_t at(int x, int y) { return px[y * HT_WIDTH + x]; }

// The whole glass painted, so UBSan sees every run's raster.
static void paint(void) { ht_raster(&s, (ht_rect_t){0, 0, HT_WIDTH, HT_HEIGHT}, px); }

static uint32_t draw(max_screen_kind_t kind, const char *app_id, const char *app_name)
{
    const max_screen_t screen = {.kind = kind, .app_id = app_id, .app_name = app_name};
    hits.n = MAX_VIEW_HITS;   // stale hits from a frame before: the view replaces them
    const uint32_t next = max_view(&s, &screen, 5000, &hits);
    CHECK(s.background == ht_rgb(0x000000));
    paint();
    return next;
}

// The text run drawn with `font` and `text`, or NULL.
static const ht_run_t *text_run(const ht_pro_font_t *font, const char *text)
{
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_font == font && !strcmp(s.runs[i].text, text)) return &s.runs[i];
    return NULL;
}

// The Harness tile at (x, y), side S: a border rect, the fill inset 2 px and the "H" cell centred in it.
static void check_tile(int first, int x, int y, int S, int radius, const ht_pro_font_t *h_face)
{
    const ht_run_t *border = &s.runs[first], *fill = &s.runs[first + 1], *h = &s.runs[first + 2];
    CHECK(same_rect(ht_run_bounds(border), x, y, S, S));
    CHECK(border->fg == ht_rgb(TILE_BORDER));
    CHECK(border->radius == radius);
    CHECK(same_rect(ht_run_bounds(fill), x + 2, y + 2, S - 4, S - 4));
    CHECK(fill->fg == ht_rgb(TILE_FILL));
    CHECK(fill->radius == radius - 2);
    CHECK(h->pro_font == h_face);
    CHECK(!strcmp(h->text, "H"));
    CHECK(h->fg == ht_rgb(LAVENDER));
    const ht_rect_t hb = ht_run_bounds(h);
    const int left = hb.x - x, right = x + S - (hb.x + hb.w), top = hb.y - y, bottom = y + S - (hb.y + hb.h);
    CHECK(abs(left - right) <= 1);
    CHECK(abs(top - bottom) <= 1);
    // On the glass: the 2 px border on the mid left edge, then the fill.
    CHECK(at(x, y + S / 2) == ht_rgb(TILE_BORDER));
    CHECK(at(x + 1, y + S / 2) == ht_rgb(TILE_BORDER));
    CHECK(at(x + 2, y + S / 2) == ht_rgb(TILE_FILL));
    CHECK(at(x - 1, y + S / 2) == ht_rgb(0x000000));
}

// The app column's name and its 2 px line at x 272, full height.
static void check_name_and_line(const char *name)
{
    const ht_run_t *n = text_run(&mx_sb_46, name);
    CHECK(n != NULL);
    CHECK(n->x == 40 && n->y == 232);
    CHECK(n->w <= 220);
    CHECK(n->fg == ht_rgb(INK));
    int lines = 0;
    for (int i = 0; i < s.count; i++)
        if (same_rect(ht_run_bounds(&s.runs[i]), 272, 0, 2, 480) && s.runs[i].fg == ht_rgb(LINE)) lines++;
    CHECK(lines == 1);
    CHECK(at(272, 0) == ht_rgb(LINE) && at(273, 479) == ht_rgb(LINE));
}

static void check_no_agents_yet(void)
{
    const ht_run_t *t = text_run(&mx_sb_48, "No agents yet");
    CHECK(t != NULL);
    CHECK(t->fg == ht_rgb(DIM));
    CHECK(t->y == 200);
    const int w = ht_pro_width(&mx_sb_48, "No agents yet");
    CHECK(t->w == w);
    CHECK(t->x == 272 + (1472 - w) / 2);
}

static void test_unlinked(void)
{
    CHECK(HT_WIDTH == 1920 && HT_HEIGHT == 480);
    CHECK(draw(MAX_SCREEN_UNLINKED, "orca", "Orca") == UINT32_MAX);
    CHECK(hits.n == 0);
    CHECK(s.count == 4);

    const int w = ht_pro_width(&mx_sb_52, "Not connected");
    const int x0 = (1920 - (120 + 40 + w)) / 2;
    check_tile(0, x0, 180, 120, 29, &mx_bd_50);

    // The copy, 40 px right of the tile, its cell centred on the glass.
    const ht_run_t *t = &s.runs[3];
    CHECK(t->pro_font == &mx_sb_52);
    CHECK(!strcmp(t->text, "Not connected"));
    CHECK(t->fg == ht_rgb(DIM));
    CHECK(same_rect(ht_run_bounds(t), x0 + 160, (480 - mx_sb_52.height) / 2, w, mx_sb_52.height));
    CHECK(abs(x0 - (1920 - (t->x + w))) <= 1);
}

static void test_empty_with_an_icon(void)
{
    CHECK(draw(MAX_SCREEN_EMPTY, "orca", "Orca") == UINT32_MAX);
    CHECK(hits.n == 0);
    // The icon, the name, the line and the copy: no count and no dots.
    CHECK(s.count == 4);

    const max_app_icon_t *icon = max_app_icon("orca");
    CHECK(icon != NULL);
    const ht_run_t *img = &s.runs[0];
    CHECK(same_rect(ht_run_bounds(img), 40, 104, 104, 104));
    CHECK(img->bitmap.pixels == icon->rgb565 && img->bitmap.alpha == icon->alpha);

    check_name_and_line("Orca");
    check_no_agents_yet();
}

static void test_empty_harness(void)
{
    CHECK(draw(MAX_SCREEN_EMPTY, "", "Harness") == UINT32_MAX);
    CHECK(hits.n == 0);
    check_tile(0, 40, 104, 104, 25, &mx_bd_44);
    check_name_and_line("Harness");
    check_no_agents_yet();
}

// An app with no baked icon shows its name alone (PM decision 6 on the plan).
static void test_empty_no_icon(void)
{
    CHECK(max_app_icon("zed") == NULL);
    draw(MAX_SCREEN_EMPTY, "zed", "Zed");
    const ht_rect_t box = {40, 104, 104, 104};
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t r = ht_run_bounds(&s.runs[i]);
        CHECK(!(r.x < box.x + box.w && box.x < r.x + r.w && r.y < box.y + box.h && box.y < r.y + r.h));
    }
    for (int y = box.y; y < box.y + box.h; y++)
        for (int x = box.x; x < box.x + box.w; x++) CHECK(at(x, y) == ht_rgb(0x000000));
    check_name_and_line("Zed");
    check_no_agents_yet();
}

// A name wider than the column is cut with an ellipsis inside its 220 px.
static void test_long_app_name(void)
{
    draw(MAX_SCREEN_EMPTY, "orca", "Orca Orca Orca Orca Orc");
    const ht_run_t *n = NULL;
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_font == &mx_sb_46) n = &s.runs[i];
    CHECK(n != NULL);
    CHECK(n->x == 40 && n->y == 232);
    CHECK(n->w <= 220);
    const size_t len = strlen(n->text);
    CHECK(len > 3 && !strcmp(n->text + len - 3, "..."));
}

// The Overview draws the same app column (M7 adds its cells).
static void test_overview_app_column(void)
{
    draw(MAX_SCREEN_OVERVIEW, "orca", "Orca");
    CHECK(same_rect(ht_run_bounds(&s.runs[0]), 40, 104, 104, 104));
    CHECK(s.runs[0].bitmap.pixels == max_app_icon("orca")->rgb565);
    check_name_and_line("Orca");
    CHECK(text_run(&mx_sb_48, "No agents yet") == NULL);
}

// A hit holds its own copy of the id; its box is half open.
static void test_hit(void)
{
    max_hits_t h = {.n = 0};
    CHECK(max_view_hit(&h, 300, 240) == NULL);
    h.hit[0] = (max_hit_t){.x = 280, .y = 0, .w = 480, .h = 480};
    strcpy(h.hit[0].agent, "a1");
    h.n = 1;
    CHECK(max_view_hit(&h, 300, 240) != NULL && !strcmp(max_view_hit(&h, 300, 240), "a1"));
    CHECK(!strcmp(max_view_hit(&h, 280, 0), "a1"));
    CHECK(!strcmp(max_view_hit(&h, 759, 479), "a1"));
    CHECK(max_view_hit(&h, 279, 240) == NULL);
    CHECK(max_view_hit(&h, 760, 240) == NULL);
    CHECK(max_view_hit(&h, 300, 480) == NULL);
}

int main(void)
{
    test_unlinked();
    test_empty_with_an_icon();
    test_empty_harness();
    test_empty_no_icon();
    test_long_app_name();
    test_overview_app_column();
    test_hit();
    printf("test_max_view: %d checks passed\n", checks);
    return 0;
}
