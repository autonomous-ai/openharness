// The Max's screens (main/app/max_view.c): Not connected, No agents yet, the Overview (the app column, the cells,
// their chips, the hits and the redraw time), an agent's page, Talk, the Needs you card and the Apps page, with the
// bell, the toast and Reply's quoted line, read from the runs of the scene drawn and the glass,
// on the Pro's compositor at the Max glass size. max_view reads only max_feed.h's types, so this links without
// max_feed.c: the screens are built by hand.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "max_app_icons.h"
#include "max_fonts.h"
#include "max_view.h"
#include "pod_pet.h"
#include "pod_view.h"
#include "pod_view_shared.h"   // pod_wrap: a letter with no word too long for a line wraps as M2's text
#include "pro_canvas.h"
#include "toast_lines.h"   // the Pro's test/: the toast lines' widest names

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

#define INK 0xEAEAF0
#define DIM 0xADA6AD
#define LINE 0x16161C
#define LAVENDER 0xC6AAEF
#define FAINT 0x585863
#define DONE 0x0DBC79
#define WAIT 0xE5E510
#define FAIL 0xFF6B6B
#define NEEDS_FILL 0x1D1D05
#define SEPARATOR 0x1D1E25
#define NOW 1000000u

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

// The icon's baked image at (x, y), its own size square: the bitmap itself, never a tile drawn in its place.
static void check_icon(const max_app_icon_t *icon, int x, int y)
{
    CHECK(icon != NULL);
    const ht_run_t *img = NULL;
    for (int i = 0; i < s.count; i++)
        if (same_rect(ht_run_bounds(&s.runs[i]), x, y, icon->size, icon->size)) img = &s.runs[i];
    CHECK(img != NULL && img->bitmap.pixels == icon->rgb565 && img->bitmap.alpha == icon->alpha);
}

// The Harness tile is gone: no "H" is drawn on the glass, in any face.
static void check_no_h_tile(void)
{
    for (int i = 0; i < s.count; i++) CHECK(strcmp(s.runs[i].text, "H"));
}

// The app column is centred as a group on its axis, x 170, half the column's 340 px (#5440): the 104 px icon at x 118,
// each line in the column's 284 px text box (x 28..312) centred on its own width, and the bell's disc at x 134.
static int centred_x(int w) { return 28 + (284 - (w < 284 ? w : 284)) / 2; }

// The app column's name, whole on its own line in the column's 284 px and centred there, and its 2 px line at x 340,
// full height.
static void check_name_and_line(const char *name)
{
    const ht_run_t *n = text_run(&mx_sb_46, name);
    CHECK(n != NULL);
    CHECK(n->x == centred_x(ht_pro_width(&mx_sb_46, name)) && n->y == 232);
    CHECK(n->w <= 284);
    CHECK(n->fg == ht_rgb(INK));
    int lines = 0;
    for (int i = 0; i < s.count; i++)
        if (same_rect(ht_run_bounds(&s.runs[i]), 340, 0, 2, 480) && s.runs[i].fg == ht_rgb(LINE)) lines++;
    CHECK(lines == 1);
    CHECK(at(340, 0) == ht_rgb(LINE) && at(341, 479) == ht_rgb(LINE));
}

// "No agents yet", centred right of the column's line: on the cells' span, x 340..1920.
static void check_no_agents_yet(void)
{
    const ht_run_t *t = text_run(&mx_sb_48, "No agents yet");
    CHECK(t != NULL);
    CHECK(t->fg == ht_rgb(DIM));
    CHECK(t->y == 200);
    const int w = ht_pro_width(&mx_sb_48, "No agents yet");
    CHECK(t->w == w);
    CHECK(t->x == 340 + (1580 - w) / 2);
}

static void test_unlinked(void)
{
    CHECK(HT_WIDTH == 1920 && HT_HEIGHT == 480);
    CHECK(draw(MAX_SCREEN_UNLINKED, "orca", "Orca") == UINT32_MAX);
    CHECK(hits.n == 0);
    CHECK(hits.band_x0 == MAX_BAND_CELLS_X0 && hits.band_x1 == MAX_BAND_CELLS_X1);
    CHECK(s.count == 2);

    // The Harness mark at 104 px, whatever app the screen names, centred with the copy: the screen is about the daemon,
    // so it never draws the Desktop app's icon (Tim's T, the "harness" app's).
    const int w = ht_pro_width(&mx_sb_52, "Not connected");
    const int x0 = (1920 - (104 + 40 + w)) / 2;
    const max_app_icon_t *icon = max_harness_mark(), *app = max_app_icon(POD_APP_HARNESS);
    CHECK(icon != NULL && icon->size == 104 && app != NULL);
    CHECK(icon->rgb565 != app->rgb565 && memcmp(icon->rgb565, app->rgb565, 104 * 104 * sizeof *icon->rgb565));
    CHECK(same_rect(ht_run_bounds(&s.runs[0]), x0, 188, 104, 104));
    CHECK(s.runs[0].bitmap.pixels == icon->rgb565 && s.runs[0].bitmap.alpha == icon->alpha);
    check_no_h_tile();

    // The copy, 40 px right of the icon, its cell centred on the glass.
    const ht_run_t *t = &s.runs[1];
    CHECK(t->pro_font == &mx_sb_52);
    CHECK(!strcmp(t->text, "Not connected"));
    CHECK(t->fg == ht_rgb(DIM));
    CHECK(same_rect(ht_run_bounds(t), x0 + 144, (480 - mx_sb_52.height) / 2, w, mx_sb_52.height));
    CHECK(abs(x0 - (1920 - (t->x + w))) <= 1);
}

static void test_empty_with_an_icon(void)
{
    CHECK(draw(MAX_SCREEN_EMPTY, "orca", "Orca") == UINT32_MAX);
    CHECK(hits.n == 1 && hits.hit[0].kind == MAX_HIT_APPS);   // the app column opens Apps
    // The icon, the name, the line and the copy: no count and no dots.
    CHECK(s.count == 4);

    const max_app_icon_t *icon = max_app_icon("orca");
    CHECK(icon != NULL);
    const ht_run_t *img = &s.runs[0];
    CHECK(same_rect(ht_run_bounds(img), 118, 104, 104, 104));
    CHECK(img->bitmap.pixels == icon->rgb565 && img->bitmap.alpha == icon->alpha);

    check_name_and_line("Orca");
    check_no_agents_yet();
}

// The Harness app draws its real 104 px icon, as any other app.
static void test_empty_harness(void)
{
    CHECK(draw(MAX_SCREEN_EMPTY, POD_APP_HARNESS, "Harness") == UINT32_MAX);
    CHECK(hits.n == 1 && hits.hit[0].kind == MAX_HIT_APPS);
    CHECK(hits.band_x0 == 340 && hits.band_x1 == 1920);
    CHECK(MAX_BAND_CELLS_X0 == 340 && MAX_BAND_CELLS_X1 == 1920);
    check_icon(max_app_icon(POD_APP_HARNESS), 118, 104);
    check_no_h_tile();
    check_name_and_line("Harness");
    check_no_agents_yet();
}

// An app with no baked icon shows its name alone (PM decision 6 on the plan).
static void test_empty_no_icon(void)
{
    CHECK(max_app_icon("zed") == NULL);
    draw(MAX_SCREEN_EMPTY, "zed", "Zed");
    const ht_rect_t box = {118, 104, 104, 104};
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t r = ht_run_bounds(&s.runs[i]);
        CHECK(!(r.x < box.x + box.w && box.x < r.x + r.w && r.y < box.y + box.h && box.y < r.y + r.h));
    }
    for (int y = box.y; y < box.y + box.h; y++)
        for (int x = box.x; x < box.x + box.w; x++) CHECK(at(x, y) == ht_rgb(0x000000));
    check_name_and_line("Zed");
    check_no_agents_yet();
}

// A name wider than the column is cut with an ellipsis inside its 284 px.
static void test_long_app_name(void)
{
    draw(MAX_SCREEN_EMPTY, "orca", "Orca Orca Orca Orca Orc");
    const ht_run_t *n = NULL;
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_font == &mx_sb_46) n = &s.runs[i];
    CHECK(n != NULL);
    CHECK(n->x == 28 && n->y == 232);   // cut to the box's whole width, so its middle is the column's axis
    CHECK(n->w <= 284);
    const size_t len = strlen(n->text);
    CHECK(len > 3 && !strcmp(n->text + len - 3, "..."));
}

// The real apps' names are whole: the column's 284 px hold each, alone on its line, never cut.
static void test_app_names_whole(void)
{
    static const char *const names[] = {"Harness", "Ghostty", "VS Code", "Orca", "Terminal", "WezTerm", "OpenCode",
                                        "Cursor", "Zellij"};
    for (unsigned i = 0; i < sizeof names / sizeof names[0]; i++) {
        draw(MAX_SCREEN_OVERVIEW, "orca", names[i]);
        check_name_and_line(names[i]);
        CHECK(text_run(&mx_sb_46, names[i])->w == ht_pro_width(&mx_sb_46, names[i]));
    }
}

// The count, 1 to 99 agents, centred on the column's axis like the icon and the name above it (#5440).
static void test_counts_centred(void)
{
    static const int ns[] = {1, 2, 9, 10, 32, 99};
    for (unsigned i = 0; i < sizeof ns / sizeof ns[0]; i++) {
        const max_screen_t screen = {.kind = MAX_SCREEN_OVERVIEW, .app_id = "orca", .app_name = "Orca", .agents = ns[i]};
        max_view(&s, &screen, 5000, &hits);
        paint();
        char text[24];
        if (ns[i] == 1) snprintf(text, sizeof text, "1 agent");
        else snprintf(text, sizeof text, "%d agents", ns[i]);
        const ht_run_t *count = text_run(&mx_rg_30, text);
        CHECK(count != NULL && count->y == 296 && count->w == ht_pro_width(&mx_rg_30, text));
        CHECK(count->x == centred_x(count->w));
        CHECK(abs(2 * count->x + count->w - 2 * 170) <= 1);   // its middle on x 170
    }
}

// The Overview draws the same app column (M7 adds its cells).
static void test_overview_app_column(void)
{
    draw(MAX_SCREEN_OVERVIEW, "orca", "Orca");
    CHECK(same_rect(ht_run_bounds(&s.runs[0]), 118, 104, 104, 104));
    CHECK(s.runs[0].bitmap.pixels == max_app_icon("orca")->rgb565);
    check_name_and_line("Orca");
    CHECK(text_run(&mx_sb_48, "No agents yet") == NULL);
}

// ---- the Overview ----------------------------------------------------------------------------------------------

#define MID "\xc2\xb7"   // the chip's middle dot
// Three 516 px cells, 8 px apart, from the app column's line at x 340 to x 1912: no right column.
#define CELL_W 516
static const int CELL_X[MAX_PER_PAGE] = {348, 872, 1396};
static pod_model_t m;
static max_screen_t sc;

static void fresh(void) { memset(&m, 0, sizeof m); }

// Agent i of the model, set by hand: the view reads the model's fields and never the feed.
static pod_agent_t *agent(int i, const char *id, const char *engine, pod_state_t state)
{
    pod_agent_t *a = &m.agents[i];
    memset(a, 0, sizeof *a);
    pod_copy_str(a->id, sizeof a->id, id);
    pod_copy_str(a->name, sizeof a->name, id);
    pod_copy_str(a->engine, sizeof a->engine, engine);
    a->state = state;
    a->event_ms = NOW;
    a->has_event = true;
    if (m.agent_count <= i) m.agent_count = (uint8_t)(i + 1);
    return a;
}

// Recap lines, back to back, as pod_model_recap stores them.
static void recap_n(pod_agent_t *a, int n, const char *const *lines)
{
    size_t at = 0;
    for (int i = 0; i < n; i++) {
        const size_t len = strlen(lines[i]) + 1;
        CHECK(at + len <= sizeof a->recap && i < POD_RECAP_LINES);
        memcpy(a->recap + at, lines[i], len);
        a->line_at[i] = (uint16_t)at;
        at += len;
    }
    a->recap_lines = (uint8_t)n;
}

static void recap(pod_agent_t *a, const char *first, const char *second)
{
    recap_n(a, 2, (const char *const[]){first, second});
}

// One page of the first n agents in these states.
static void overview_page(int n, const max_state_t *states)
{
    memset(&sc, 0, sizeof sc);
    sc.kind = MAX_SCREEN_OVERVIEW;
    sc.model = &m;
    sc.app_id = "orca";
    sc.app_name = "Orca";
    sc.agents = n;
    for (int i = 0; i < n; i++) {
        sc.cell[i] = &m.agents[i];
        sc.cell_state[i] = states[i];
    }
    sc.cells = n;
}

static uint32_t draw_overview(void)
{
    hits.n = 0;
    const uint32_t next = max_view(&s, &sc, NOW, &hits);
    paint();
    return next;
}

static const ht_run_t *find_rect(int x, int y, int w, int h)
{
    for (int i = 0; i < s.count; i++)
        if (same_rect(ht_run_bounds(&s.runs[i]), x, y, w, h)) return &s.runs[i];
    return NULL;
}

// The run drawn with `font` and `text` inside cell c's 516 px, or NULL.
static const ht_run_t *cell_text(int c, const ht_pro_font_t *font, const char *text)
{
    for (int i = 0; i < s.count; i++) {
        const ht_run_t *r = &s.runs[i];
        if (r->pro_font == font && r->x >= CELL_X[c] && r->x < CELL_X[c] + CELL_W && !strcmp(r->text, text)) return r;
    }
    return NULL;
}

// The chip's text run (SemiBold 30) in cell c, or NULL.
static const ht_run_t *chip_run(int c)
{
    for (int i = 0; i < s.count; i++) {
        const ht_run_t *r = &s.runs[i];
        if (r->pro_font == &mx_sb_30 && r->x >= CELL_X[c] && r->x < CELL_X[c] + CELL_W) return r;
    }
    return NULL;
}

// The detail rows (Regular 30) drawn in cell c, top first.
static int detail_rows(int c, const ht_run_t *out[2])
{
    int n = 0;
    for (int i = 0; i < s.count; i++) {
        const ht_run_t *r = &s.runs[i];
        if (r->pro_font != &mx_rg_30 || r->x < CELL_X[c] || r->x >= CELL_X[c] + CELL_W) continue;
        CHECK(n < 2);
        out[n++] = r;
    }
    return n;
}

static int imin_(int a, int b) { return a < b ? a : b; }

// The name: SemiBold 44 ink at y 214, centred in x + 24..x + 492 by the smaller of its width and 468.
static void check_name(int c, const char *name)
{
    const ht_run_t *r = cell_text(c, &mx_sb_44, name);
    CHECK(r != NULL);
    CHECK(r->y == 214 && r->fg == ht_rgb(INK));
    CHECK(r->x == CELL_X[c] + 24 + (468 - imin_(ht_pro_width(&mx_sb_44, name), 468)) / 2);
}

// A one-row detail: Regular 30 dim at y 272, centred in x + 32..x + 484.
static void check_detail(int c, const char *text)
{
    const ht_run_t *rows[2];
    CHECK(detail_rows(c, rows) == 1);
    CHECK(!strcmp(rows[0]->text, text));
    CHECK(rows[0]->y == 272 && rows[0]->fg == ht_rgb(DIM));
    CHECK(rows[0]->x == CELL_X[c] + 32 + (452 - imin_(ht_pro_width(&mx_rg_30, text), 452)) / 2);
}

// The run drawn with `font` and `text` at (x, y), or NULL.
static const ht_run_t *text_at(const ht_pro_font_t *font, const char *text, int x, int y)
{
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_font == font && s.runs[i].x == x && s.runs[i].y == y && !strcmp(s.runs[i].text, text))
            return &s.runs[i];
    return NULL;
}

// The run drawn with `font` from x, whatever its text.
static const ht_run_t *text_run_at_x(const ht_pro_font_t *font, int x)
{
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_font == font && s.runs[i].x == x) return &s.runs[i];
    return NULL;
}

// The chip: its 104 px frame round the words, at most the cell less 24 px a side.
static int chip_w(const char *text) { return 104 + imin_(ht_pro_width(&mx_sb_30, text), 468 - 104); }

// The chip with its left edge at px0 and its top at y: a 60 px pill, its 2 px border the state colour at 0x55 over the
// fill, a 14 px disc 26 px in, then the text 12 px after it.
static void check_chip_at(int px0, int y, unsigned colour, unsigned fill, const char *text)
{
    const int pw = chip_w(text);
    const ht_run_t *border = find_rect(px0, y, pw, 60), *inside = find_rect(px0 + 2, y + 2, pw - 4, 56);
    CHECK(border != NULL && inside != NULL);
    CHECK(border->radius == 30 && border->fg == ht_pro_over(ht_rgb(colour), ht_rgb(fill), 0x55));
    CHECK(inside->radius == 28 && inside->fg == ht_rgb(fill));
    const ht_run_t *disc = find_rect(px0 + 26, y + 23, 14, 14);
    CHECK(disc != NULL && disc->radius == 7 && disc->fg == ht_rgb(colour));
    const ht_run_t *t = text_at(&mx_sb_30, text, px0 + 52, y + (60 - mx_sb_30.height) / 2);
    CHECK(t != NULL && t->fg == ht_rgb(colour));
}

// The cell's chip: at y 372, centred on the cell.
static void check_chip(int c, unsigned colour, unsigned fill, const char *text)
{
    check_chip_at(CELL_X[c] + CELL_W / 2 - chip_w(text) / 2, 372, colour, fill, text);
}

static void check_rail(int c, unsigned colour)
{
    const ht_run_t *r = find_rect(CELL_X[c], 0, CELL_W, 8);
    CHECK(r != NULL && r->fg == ht_rgb(colour));
}

static void check_hit(int c, const char *id)
{
    const max_hit_t *h = &hits.hit[c];
    CHECK(h->x == CELL_X[c] && h->y == 0 && h->w == CELL_W && h->h == 480);
    CHECK(!strcmp(h->agent, id));
}

// The pet over the name: at least the scene's own runs lie in the cell above y 214 (how high it may rise is
// test_tall_pets_clear_the_rail's).
static void check_pet(int c, const char *engine, pod_scene_t scene)
{
    CHECK(pod_pet_ink_h(engine, scene, 112, 16) > 0);
    unsigned inside = 0;
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        if (same_rect(b, CELL_X[c], 0, CELL_W, 8)) continue;   // the rail
        if (b.x >= CELL_X[c] && b.x + b.w <= CELL_X[c] + CELL_W && b.y + b.h <= 214) inside++;
    }
    CHECK(inside >= pod_pet_runs(engine, scene));
}

// v5's page one: two agents that need you and one at work.
static void test_overview_cells(void)
{
    fresh();
    pod_agent_t *q1 = agent(0, "fix-login", "claude", POD_ASKING);
    pod_copy_str(q1->question, sizeof q1->question, "Keep the Safari 15 cookie fallback, or delete it?");
    pod_agent_t *q2 = agent(1, "rate-limiter", "codex", POD_ASKING);
    pod_copy_str(q2->question, sizeof q2->question, "Limit by user or by IP?");
    pod_agent_t *w = agent(2, "auth-refactor", "claude", POD_WORKING);
    w->elapsed_s = 222;
    pod_copy_str(w->verb, sizeof w->verb, "Editing");
    pod_copy_str(w->activity, sizeof w->activity, "session.ts");
    overview_page(3, (const max_state_t[]){MAX_STATE_NEEDS, MAX_STATE_NEEDS, MAX_STATE_WORKING});
    draw_overview();

    check_rail(0, WAIT);
    check_rail(1, WAIT);
    check_rail(2, LAVENDER);
    // No "?" tile: the asking pet's own bubble says it (PM decision 2 on the plan).
    for (int i = 0; i < s.count; i++) {
        CHECK(!(s.runs[i].x == CELL_X[0] + 316 && s.runs[i].y == 40));
        CHECK(!(s.runs[i].x == CELL_X[1] + 316 && s.runs[i].y == 40));
    }
    check_pet(0, "claude", POD_SCENE_ASK);
    check_pet(1, "codex", POD_SCENE_ASK);
    check_pet(2, "claude", POD_SCENE_WORK);

    CHECK(hits.n == 4 && hits.hit[3].kind == MAX_HIT_APPS);   // the cells, then the app column
    check_hit(0, "fix-login");
    check_hit(1, "rate-limiter");
    check_hit(2, "auth-refactor");
    CHECK(!strcmp(max_view_hit(&hits, 400, 240)->agent, "fix-login"));
    CHECK(!strcmp(max_view_hit(&hits, 1911, 240)->agent, "auth-refactor"));
    for (int i = 0; i < 3; i++) CHECK(hits.hit[i].kind == MAX_HIT_CELL);
    CHECK(hits.band_x0 == 340 && hits.band_x1 == 1920);
    CHECK(max_view_hit(&hits, 339, 240)->kind == MAX_HIT_APPS);
    CHECK(max_view_hit(&hits, 1912, 240) == NULL);

    // The separators, centred in the 8 px gaps between the cells; no right column's line.
    const ht_run_t *sep1 = find_rect(867, 32, 2, 416), *sep2 = find_rect(1391, 32, 2, 416);
    CHECK(sep1 && sep1->fg == ht_rgb(SEPARATOR));
    CHECK(sep2 && sep2->fg == ht_rgb(SEPARATOR));
    CHECK(find_rect(1744, 0, 2, 480) == NULL);

    check_name(0, "fix-login");
    check_name(1, "rate-limiter");
    check_name(2, "auth-refactor");

    // The question wider than 452 px wraps on a word into two rows, 38 px apart.
    const ht_run_t *rows[2];
    CHECK(detail_rows(0, rows) == 2);
    CHECK(rows[0]->y == 272 && rows[1]->y == 310);
    char joined[256];
    snprintf(joined, sizeof joined, "%s %s", rows[0]->text, rows[1]->text);
    CHECK(!strcmp(joined, "Keep the Safari 15 cookie fallback, or delete it?"));
    for (int i = 0; i < 2; i++) CHECK(rows[i]->w <= 452 && rows[i]->fg == ht_rgb(DIM));
    check_detail(1, "Limit by user or by IP?");
    check_detail(2, "session.ts");

    check_chip(0, WAIT, NEEDS_FILL, "Needs you");
    check_chip(1, WAIT, NEEDS_FILL, "Needs you");
    check_chip(2, LAVENDER, 0x000000, "Editing " MID " 3:42");

    // The app column: the count under the name, and no agent dots under it.
    const ht_run_t *count = text_run(&mx_rg_30, "3 agents");
    CHECK(count != NULL && count->x == centred_x(ht_pro_width(&mx_rg_30, "3 agents")) && count->y == 296 &&
          count->fg == ht_rgb(DIM) && count->w <= 280);
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        if (b.x < 340) CHECK(b.y + b.h <= 296 + mx_rg_30.height);   // nothing below the count but the column's line
        if (b.x < 340) CHECK(b.w != 16 || b.h != 16);
    }
}

// Done, Resting and Failed: their rails, details and chips.
static void test_overview_states(void)
{
    fresh();
    recap(agent(0, "flaky-e2e", "claude", POD_DONE), "Fixed the flaky login test.", "Second line.");
    agent(1, "docs-pass", "codex", POD_IDLE);
    pod_agent_t *f = agent(2, "migrate-db", "claude", POD_IDLE);
    f->failed = true;
    recap(f, "Migration stopped at step 3.", "Second line.");
    overview_page(3, (const max_state_t[]){MAX_STATE_DONE, MAX_STATE_RESTING, MAX_STATE_FAILED});
    draw_overview();

    check_rail(0, DONE);
    check_rail(1, FAINT);
    check_rail(2, FAIL);
    check_pet(0, "claude", POD_SCENE_RELAX);
    check_pet(1, "codex", POD_SCENE_REST);
    check_pet(2, "claude", POD_SCENE_REST);
    check_detail(0, "Fixed the flaky login test.");
    const ht_run_t *rows[2];
    CHECK(detail_rows(1, rows) == 0);
    check_detail(2, "Migration stopped at step 3.");
    // No activity clock: the word alone.
    check_chip(0, DONE, 0x000000, "Done");
    check_chip(1, FAINT, 0x000000, "Resting");
    check_chip(2, FAIL, 0x000000, "Failed");
}

// v5 stands every pet on y 196 and puts the "?" at top 40: no pet or bubble pixel rises above y 40, so the 8 px rail
// stays whole and black lies between it and the pet. Codex's HD pet (its ask and work scenes) is the tall one; every
// engine and every scene a cell plays is checked, over two seconds of its loop.
#define PET_TOP 40
static void check_clear_of_the_rail(const unsigned *rails)
{
    for (uint32_t t = 0; t < 2000; t += 33) {
        hits.n = 0;
        max_view(&s, &sc, NOW + t, &hits);
        ht_raster(&s, (ht_rect_t){0, 0, HT_WIDTH, PET_TOP}, px);   // the rows above y 40 only
        for (int c = 0; c < 3; c++)
            for (int y = 0; y < PET_TOP; y++)
                for (int x = CELL_X[c]; x < CELL_X[c] + CELL_W; x++)
                    if (at(x, y) != ht_rgb(y < 8 ? rails[c] : 0x000000)) {
                        fprintf(stderr, "%s in cell %d: ink at (%d, %d), %u ms on\n", m.agents[c].engine, c,
                                x - CELL_X[c], y, t);
                        CHECK(0);
                    }
    }
}

static void test_tall_pets_clear_the_rail(void)
{
    // v5's page one: Codex asking beside Claude, and Codex at work.
    fresh();
    agent(0, "rate-limiter", "codex", POD_ASKING);
    agent(1, "fix-login", "claude", POD_ASKING);
    agent(2, "auth-refactor", "codex", POD_WORKING);
    const max_state_t page1[] = {MAX_STATE_NEEDS, MAX_STATE_NEEDS, MAX_STATE_WORKING};
    overview_page(3, page1);
    check_clear_of_the_rail((const unsigned[]){WAIT, WAIT, LAVENDER});

    // Every engine with a pet, in each scene: ASK, WORK and RELAX, then WORK_ALT and REST.
    static const char *const engines[] = {"claude", "codex", "muse", "fo"};
    const max_state_t first[] = {MAX_STATE_NEEDS, MAX_STATE_WORKING, MAX_STATE_DONE},
                      second[] = {MAX_STATE_WORKING, MAX_STATE_RESTING, MAX_STATE_RESTING};
    for (unsigned e = 0; e < sizeof engines / sizeof engines[0]; e++) {
        fresh();
        agent(0, "q", engines[e], POD_ASKING);
        agent(1, "w", engines[e], POD_WORKING);
        agent(2, "d", engines[e], POD_DONE);
        overview_page(3, first);
        check_clear_of_the_rail((const unsigned[]){WAIT, LAVENDER, DONE});
        fresh();
        agent(0, "w", engines[e], POD_WORKING)->work_alt = true;
        agent(1, "r", engines[e], POD_IDLE);
        agent(2, "o", engines[e], POD_OFFLINE);
        overview_page(3, second);
        check_clear_of_the_rail((const unsigned[]){LAVENDER, FAINT, FAINT});
    }
}

static void chip_is(int c, const char *want)
{
    char out[128];
    max_view_chip_text(&sc, c, NOW, out, sizeof out);
    if (strcmp(out, want)) fprintf(stderr, "chip %d: \"%s\", want \"%s\"\n", c, out, want);
    CHECK(!strcmp(out, want));
}

static void test_chip_texts(void)
{
    fresh();
    pod_agent_t *w = agent(0, "w", "claude", POD_WORKING);
    w->elapsed_s = 222;
    pod_copy_str(w->verb, sizeof w->verb, "Editing");
    agent(1, "w2", "claude", POD_WORKING)->elapsed_s = 222;
    pod_agent_t *d = agent(2, "d", "claude", POD_DONE);
    d->has_act = true;
    d->act_ms = NOW - 120000;
    overview_page(3, (const max_state_t[]){MAX_STATE_WORKING, MAX_STATE_WORKING, MAX_STATE_DONE});
    chip_is(0, "Editing " MID " 3:42");
    chip_is(1, "Working " MID " 3:42");   // before the first spinner word
    pod_copy_str(w->verb, sizeof w->verb, "editing");
    chip_is(0, "Editing " MID " 3:42");   // capitalised as the Pro draws it
    pod_copy_str(w->verb, sizeof w->verb, "Editing");
    chip_is(2, "Done " MID " 2m ago");
    d->act_ms = NOW - 30000;
    chip_is(2, "Done");   // the age reads "now"
    d->has_act = false;
    d->act_ms = NOW - 120000;
    chip_is(2, "Done");   // no activity clock

    pod_agent_t *f = agent(2, "f", "claude", POD_IDLE);
    f->failed = true;
    f->has_act = true;
    f->act_ms = NOW - 300000;
    sc.cell_state[2] = MAX_STATE_FAILED;
    chip_is(2, "Failed " MID " 5m ago");
    f->act_ms = NOW - 30000;
    chip_is(2, "Failed");

    agent(0, "q", "claude", POD_ASKING);
    sc.cell_state[0] = MAX_STATE_NEEDS;
    chip_is(0, "Needs you");
    agent(0, "r", "claude", POD_IDLE);
    sc.cell_state[0] = MAX_STATE_RESTING;
    chip_is(0, "Resting");
    agent(1, "o", "claude", POD_OFFLINE);
    sc.cell_state[1] = MAX_STATE_OFFLINE;
    chip_is(1, "Offline");
}

// An engine with no pet and no logo: the Pro's default mark, 72 px, centred on (x + 258, 160), on black.
static void test_default_mark(void)
{
    fresh();
    agent(0, "a0", "zz-unknown", POD_IDLE);
    CHECK(pod_pet_ink_h("zz-unknown", POD_SCENE_REST, 112, 16) == 0);
    CHECK(pod_logo_find("zz-unknown", 72) == NULL);
    overview_page(1, (const max_state_t[]){MAX_STATE_RESTING});
    draw_overview();
    const int mx = CELL_X[0] + CELL_W / 2 - 36;
    const ht_run_t *outline = find_rect(mx, 124, 72, 72), *inside = find_rect(mx + 2, 126, 68, 68);
    CHECK(outline != NULL && outline->fg == ht_rgb(0x9aa09a));
    CHECK(inside != NULL && inside->fg == ht_rgb(0x000000));
    int prompt = 0;
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        if (!strcmp(s.runs[i].text, ">_") && b.x >= mx && b.y >= 124 && b.x + b.w <= mx + 72 && b.y + b.h <= 196)
            prompt++;
    }
    CHECK(prompt == 1);
    check_name(0, "a0");
    CHECK(hits.n == 2);
}

// Nothing is drawn or hit right of the third cell (x 1912), on any page and whether or not the bell shows: no right
// column, no page dots. The glass there stays black.
static void check_nothing_right_of_the_cells(void)
{
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        CHECK(b.x + b.w <= 1912);
    }
    for (int i = 0; i < hits.n; i++) CHECK(hits.hit[i].x + hits.hit[i].w <= 1912);
    for (int y = 0; y < 480; y++)
        for (int x = 1912; x < 1920; x++) {
            CHECK(at(x, y) == ht_rgb(0x000000));
            CHECK(max_view_hit(&hits, x, y) == NULL);
        }
}

static void test_no_right_column(void)
{
    fresh();
    for (int i = 0; i < 3; i++) agent(i, i == 0 ? "a" : i == 1 ? "b" : "c", "claude", POD_ASKING);
    const max_state_t asking[] = {MAX_STATE_NEEDS, MAX_STATE_NEEDS, MAX_STATE_NEEDS};
    for (int waiting = 0; waiting <= 12; waiting += 12) {
        overview_page(3, asking);
        sc.agents = 9;
        sc.waiting = waiting;
        draw_overview();
        CHECK(text_run(&mx_rg_30, "9 agents") != NULL);
        check_nothing_right_of_the_cells();
        CHECK(find_rect(1744, 0, 2, 480) == NULL);
        // No page dot (18 px) anywhere.
        for (int i = 0; i < s.count; i++) {
            const ht_rect_t b = ht_run_bounds(&s.runs[i]);
            CHECK(b.w != 18 || b.h != 18);
        }
    }
}

static void test_one_agent(void)
{
    fresh();
    agent(0, "solo", "claude", POD_IDLE);
    overview_page(1, (const max_state_t[]){MAX_STATE_RESTING});
    draw_overview();
    const ht_run_t *count = text_run(&mx_rg_30, "1 agent");
    CHECK(count != NULL && count->x == centred_x(ht_pro_width(&mx_rg_30, "1 agent")) && count->y == 296);
    CHECK(hits.n == 2);
    CHECK(max_view_hit(&hits, 900, 240) == NULL);
    check_nothing_right_of_the_cells();
}

// A hit holds a copy of the id drawn: a list that reorders after the frame still opens that agent.
static void test_hits_after_reorder(void)
{
    fresh();
    agent(0, "first", "claude", POD_IDLE);
    agent(1, "second", "codex", POD_IDLE);
    agent(2, "third", "claude", POD_IDLE);
    const max_state_t rest[] = {MAX_STATE_RESTING, MAX_STATE_RESTING, MAX_STATE_RESTING};
    overview_page(3, rest);
    draw_overview();
    static pod_agent_t swap;
    swap = m.agents[0];
    m.agents[0] = m.agents[1];
    m.agents[1] = swap;
    CHECK(!strcmp(max_view_hit(&hits, 400, 240)->agent, "first"));
    CHECK(!strcmp(max_view_hit(&hits, 900, 240)->agent, "second"));
}

static uint32_t min_u32(uint32_t a, uint32_t b) { return a < b ? a : b; }

static void test_redraw_time(void)
{
    // A working clock 990 ms into its second: the next redraw is at most 10 ms away.
    fresh();
    pod_agent_t *w = agent(0, "w", "claude", POD_WORKING);
    w->elapsed_s = 222;
    w->event_ms = NOW - 990;
    agent(1, "r", "codex", POD_IDLE);
    overview_page(2, (const max_state_t[]){MAX_STATE_WORKING, MAX_STATE_RESTING});
    uint32_t next = draw_overview();
    const uint32_t timer = pod_agent_timer_ms(w, NOW);
    CHECK(timer == 10);
    CHECK(next == min_u32(timer, min_u32(pod_pet_next_beat_ms("claude", POD_SCENE_WORK, NOW, 0),
                                         pod_pet_next_beat_ms("codex", POD_SCENE_REST, NOW, 0))));
    CHECK(next >= 1 && next <= 10);

    // Resting cells: the soonest pet beat.
    fresh();
    agent(0, "a", "claude", POD_IDLE);
    agent(1, "b", "codex", POD_IDLE);
    pod_agent_t *d = agent(2, "c", "claude", POD_DONE);
    d->has_act = true;
    d->act_ms = NOW - 120000;
    overview_page(3, (const max_state_t[]){MAX_STATE_RESTING, MAX_STATE_RESTING, MAX_STATE_DONE});
    next = draw_overview();
    const uint32_t beat = min_u32(min_u32(pod_pet_next_beat_ms("claude", POD_SCENE_REST, NOW, 0),
                                          pod_pet_next_beat_ms("codex", POD_SCENE_REST, NOW, 0)),
                                  pod_pet_next_beat_ms("claude", POD_SCENE_RELAX, NOW, 0));
    CHECK(next == beat);
    CHECK(next >= 1 && next < UINT32_MAX);
}

// A Done or Failed cell with no pet still redraws when its chip's age next steps ("Done" reads "Done · 1m ago" at 60 s).
static void test_redraw_time_of_an_age(void)
{
    fresh();
    pod_agent_t *d = agent(0, "d", "cursor", POD_DONE);
    CHECK(pod_pet_ink_h("cursor", POD_SCENE_RELAX, 112, 16) == 0);
    d->has_act = true;
    d->act_ms = NOW - 59000;
    overview_page(1, (const max_state_t[]){MAX_STATE_DONE});
    CHECK(draw_overview() == 1000);
    d->act_ms = NOW - 61500;   // "1m ago" until 2 m
    CHECK(draw_overview() == 58500);
    d->act_ms = NOW - 3599000;   // "59m ago" until 1 h
    CHECK(draw_overview() == 1000);
    d->act_ms = NOW - 3601000;   // "1h ago" until 2 h
    CHECK(draw_overview() == 3599000);
    d->has_act = false;   // no activity clock: the chip is still
    CHECK(draw_overview() == UINT32_MAX);

    pod_agent_t *f = agent(0, "f", "cursor", POD_IDLE);
    f->failed = true;
    f->has_act = true;
    f->act_ms = NOW - 86405000;   // "1d ago" until 2 d
    sc.cell_state[0] = MAX_STATE_FAILED;
    CHECK(draw_overview() == 86395000);
}

// Cell 0's "?" bubble at now: its width (it pops in from a smaller zoom) and its top below the pet's (it bobs). The
// pet's runs lie between the rail and the bubble, the last run before the name.
static void bubble_at(uint32_t now, int *w, int *dy)
{
    hits.n = 0;
    max_view(&s, &sc, now, &hits);
    int rail = -1, name = -1;
    for (int i = 0; i < s.count; i++) {
        if (rail < 0 && same_rect(ht_run_bounds(&s.runs[i]), CELL_X[0], 0, CELL_W, 8)) rail = i;
        if (name < 0 && s.runs[i].pro_font == &mx_sb_44) name = i;
    }
    CHECK(rail >= 0 && name > rail + 2);
    int top = s.runs[rail + 1].y;
    for (int i = rail + 1; i < name - 1; i++) top = imin_(top, s.runs[i].y);
    const ht_rect_t b = ht_run_bounds(&s.runs[name - 1]);
    *w = b.w;
    *dy = b.y - top;
}

// The bubble still moves after 24.8 days up, when the clock's ms no longer fit an int32.
static void test_bubble_moves_after_weeks_up(void)
{
    fresh();
    agent(0, "q", "claude", POD_ASKING)->event_ms = 0x90000000u;
    overview_page(1, (const max_state_t[]){MAX_STATE_NEEDS});
    int w0, dy0, w1, dy1;
    bubble_at(0x90000000u, &w0, &dy0);
    bubble_at(0x90000000u + 300, &w1, &dy1);
    CHECK(w0 != w1 || dy0 != dy1);
}

// Review Focus 2: text longer than its box is cut with an ellipsis inside it, never past the cell.
static void test_long_texts_stay_in_their_boxes(void)
{
    fresh();
    char name[40];
    memset(name, 'W', 39);
    name[39] = 0;
    char vn[400] = "";
    while (strlen(vn) < 330) strcat(vn, "Gi\xe1\xbb\x9bi h\xe1\xba\xa1n theo ng\xc6\xb0\xe1\xbb\x9di d\xc3\xb9ng hay theo \xc4\x91\xe1\xbb\x8b" "a ch\xe1\xbb\x89 IP? ");
    char verb[64];
    for (int i = 0; i < 63; i++) verb[i] = "Reticulating"[i % 12];
    verb[63] = 0;

    pod_agent_t *q = agent(0, "q", "claude", POD_ASKING);
    pod_copy_str(q->name, sizeof q->name, name);
    pod_copy_str(q->question, sizeof q->question, vn);
    CHECK(strlen(q->name) == 39 && strlen(q->question) >= 316);
    pod_agent_t *w = agent(1, "w", "claude", POD_WORKING);
    pod_copy_str(w->name, sizeof w->name, name);
    pod_copy_str(w->verb, sizeof w->verb, verb);
    pod_copy_str(w->activity, sizeof w->activity, vn);
    CHECK(strlen(w->verb) == 63);
    w->elapsed_s = 86399;
    pod_agent_t *d = agent(2, "d", "codex", POD_DONE);
    pod_copy_str(d->name, sizeof d->name, name);
    recap(d, vn, "Second line.");
    d->has_act = true;
    d->act_ms = NOW - 3600000;
    overview_page(3, (const max_state_t[]){MAX_STATE_NEEDS, MAX_STATE_WORKING, MAX_STATE_DONE});
    sc.app_name = "Orca Orca Orca Orca Orc";
    CHECK(strlen(sc.app_name) == 23);

    char chip[128];
    max_view_chip_text(&sc, 1, NOW, chip, sizeof chip);
    CHECK(strlen(chip) > 7 && !strcmp(chip + strlen(chip) - 7, "23h 59m"));
    draw_overview();
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        if (b.y == 0 && b.h == 8) continue;   // a rail spans its cell
        for (int c = 0; c < 3; c++)
            if (b.x < CELL_X[c] + CELL_W && CELL_X[c] < b.x + b.w) CHECK(b.x >= CELL_X[c] + 24 && b.x + b.w <= CELL_X[c] + CELL_W - 24);
    }
    for (int c = 0; c < 3; c++) {
        const ht_run_t *rows[2];
        CHECK(detail_rows(c, rows) == 2);
        const size_t len = strlen(rows[1]->text);
        CHECK(len > 3 && !strcmp(rows[1]->text + len - 3, "..."));
    }
    for (int i = 0; i < s.count; i++) {
        const ht_run_t *r = &s.runs[i];
        const size_t len = strlen(r->text);
        if (r->pro_font == &mx_sb_46) CHECK(r->x >= 28 && r->x + r->w <= 28 + 284);
        if (r->pro_font == &mx_sb_44) CHECK(len > 3 && !strcmp(r->text + len - 3, "..."));
    }
    // The working chip's long verb is cut, its clock kept.
    const ht_run_t *t = chip_run(1);
    CHECK(t != NULL && strstr(t->text, "... " MID " 23h 59m") != NULL);
    CHECK(!strcmp(t->text + strlen(t->text) - 7, "23h 59m"));
    CHECK(ht_pro_width(&mx_sb_30, t->text) <= 364);
}

// A first word longer than a row's bytes (a long URL) still shows: one row of it, cut inside the detail's box.
static void test_long_first_word_shows(void)
{
    fresh();
    char url[160] = "https://example.com/";
    while (strlen(url) < 153) strcat(url, "a");
    pod_agent_t *q = agent(0, "q", "claude", POD_ASKING);
    snprintf(q->question, sizeof q->question, "%s is this the page?", url);
    CHECK(strcspn(q->question, " ") == 153);
    overview_page(1, (const max_state_t[]){MAX_STATE_NEEDS});
    draw_overview();
    const ht_run_t *rows[2];
    CHECK(detail_rows(0, rows) == 1);
    CHECK(rows[0]->y == 272 && rows[0]->fg == ht_rgb(DIM));
    CHECK(rows[0]->x >= CELL_X[0] + 32 && rows[0]->x + rows[0]->w <= CELL_X[0] + CELL_W - 32);
    CHECK(!strncmp(rows[0]->text, "https://example.com/", 20));
    const size_t len = strlen(rows[0]->text);
    CHECK(len > 3 && !strcmp(rows[0]->text + len - 3, "..."));
}

// A spinner word too long for the chip is cut on a character, with "...", never the clock.
static void test_long_verb_keeps_the_clock(void)
{
    fresh();
    pod_agent_t *w = agent(0, "w", "claude", POD_WORKING);
    w->elapsed_s = 222;
    pod_copy_str(w->verb, sizeof w->verb, "Flibbertigibbeting");
    overview_page(1, (const max_state_t[]){MAX_STATE_WORKING});
    draw_overview();
    const ht_run_t *t = chip_run(0);
    CHECK(t != NULL && !strncmp(t->text, "Flib", 4));
    CHECK(!strcmp(t->text + strlen(t->text) - 4, "3:42"));
    CHECK(ht_pro_width(&mx_sb_30, t->text) <= 364);

    // A word of two-byte letters is cut between them, never inside one.
    char wide[64] = "";
    for (int i = 0; i < 31; i++) strcat(wide, "\xc4\x90");
    pod_copy_str(w->verb, sizeof w->verb, wide);
    draw_overview();
    t = chip_run(0);
    CHECK(t != NULL);
    const char *cut = strstr(t->text, "... " MID " 3:42");
    CHECK(cut != NULL && (cut - t->text) % 2 == 0);
    CHECK(!strcmp(t->text + strlen(t->text) - 4, "3:42"));
    CHECK(ht_pro_width(&mx_sb_30, t->text) <= 364);
}

// Review Focus 3: the worst page drops no run. Every engine (the pets, a logo, the default mark) in every scene a cell
// plays, three to a page with two-row details, beside the Harness icon and the count of 32, over four seconds of its
// loop. With `toast` and `waiting`, the toast (its pet the cells' engine) and the bell over it.
static void worst_pages(ht_need_t *toast, int waiting)
{
    static const char *const engines[] = {"claude", "codex", "muse", "fo", "cursor", "zz-unknown"};
    static const struct {
        pod_state_t pod;
        max_state_t max;
        bool alt, failed;
    } scenes[] = {{POD_ASKING, MAX_STATE_NEEDS, false, false},  {POD_WORKING, MAX_STATE_WORKING, false, false},
                  {POD_WORKING, MAX_STATE_WORKING, true, false}, {POD_DONE, MAX_STATE_DONE, false, false},
                  {POD_IDLE, MAX_STATE_FAILED, false, true},     {POD_IDLE, MAX_STATE_RESTING, false, false},
                  {POD_OFFLINE, MAX_STATE_OFFLINE, false, false}};
    static const char two_rows[] = "Keep the Safari 15 cookie fallback, or delete it?";
    CHECK(pod_logo_find("cursor", 72) != NULL && pod_pet_ink_h("cursor", POD_SCENE_REST, 112, 16) == 0);
    for (unsigned e = 0; e < sizeof engines / sizeof engines[0]; e++)
        for (unsigned k = 0; k < sizeof scenes / sizeof scenes[0]; k++) {
            fresh();
            for (int i = 0; i < POD_AGENTS_MAX; i++) {
                char id[8];
                snprintf(id, sizeof id, "a%02d", i);
                pod_agent_t *a = agent(i, id, engines[e], scenes[k].pod);
                a->work_alt = scenes[k].alt;
                a->failed = scenes[k].failed;
                pod_copy_str(a->question, sizeof a->question, two_rows);
                pod_copy_str(a->activity, sizeof a->activity, two_rows);
                pod_copy_str(a->verb, sizeof a->verb, "Reticulating");
                recap(a, two_rows, "Second line.");
                a->has_act = true;
                a->act_ms = NOW - 120000;
            }
            overview_page(3, (const max_state_t[]){scenes[k].max, scenes[k].max, scenes[k].max});
            sc.app_id = POD_APP_HARNESS;
            sc.app_name = "Harness";
            sc.agents = POD_AGENTS_MAX;
            sc.waiting = waiting;
            if (toast) {
                pod_copy_str(toast->engine, sizeof toast->engine, engines[e]);
                sc.toast = toast;
            }
            for (uint32_t t = 0; t < 4000; t += 33) {
                hits.n = 0;
                max_view(&s, &sc, NOW + t, &hits);
                if (s.count >= HT_RUNS) fprintf(stderr, "%s, scene %u: %d runs at %u ms\n", engines[e], k, s.count, t);
                CHECK(s.count < HT_RUNS);
            }
        }
}

static void test_worst_page_fits_the_runs(void)
{
    worst_pages(NULL, 0);
    paint();
    check_icon(max_app_icon(POD_APP_HARNESS), 118, 104);
    CHECK(text_run(&mx_rg_30, "32 agents") != NULL);
    CHECK(hits.n == 4);
}

// ---- the agent page ------------------------------------------------------------------------------------------------

#define WORDS 0xEFE7DE
#define REST 0x9A9AA6
#define TICK "\xe2\x9c\x93 "   // a step's "✓ "
#define WAIT_WHY "Answer its question first."
static max_talk_t talk;

// #5920: the app column and the pet's room (x 0..560) become one 240 px strip, the pet centred in it with its state word
// under it, whose tap is Back; the header is the app's 44 px logo at x 280 and the name (SemiBold 44) after it, no app
// name; the words run x 280..1880. A settled page's text is Regular 32 in 44 px rows, six from y 104, and the hint row
// sits under the sixth, at y 404. Working draws the stage (working.html A): the pet at 1.75x on a lavender light at the
// left; at the right the spinner word, the clock (Regular 150) with the steps so far, the live step's pill and the
// latest sentence; a light sweeping along the foot.
#define STRIP 240
#define TEXT_X 280
#define PAGE_RIGHT 1880
#define LOGO_Y 32
#define NAME_X 336
#define NAME_Y 24
#define LINE_Y 104
#define ROW 44
#define ROWS 6
#define HINT_Y 404
#define STATE_TOP 338
#define PET_X 120
#define ROW_TEXT mx_rg_32
#define RIGHT_X 960            // Working: the right column, to x 1880
#define VERB_Y 41
#define CLOCK_Y 68
#define COUNT_Y 151
#define PILL_Y 270
#define SAYS_Y 362
#define WORK_HINT_Y 416
#define SWEEP_Y 474
#define LIVE_FILL 0x2A2140
#define TILE_FILL 0x3B2F57
#define SWEEP_TRACK 0x15121D

// The state word under the pet in the strip: SemiBold 36 in the state's colour, centred in x 0..240.
static void check_state_word(const char *text, unsigned colour)
{
    const int w = ht_pro_width(&mx_sb_36, text);
    CHECK(w <= STRIP);
    const ht_run_t *r = text_at(&mx_sb_36, text, (STRIP - w) / 2, STATE_TOP);
    if (!r) fprintf(stderr, "no state word \"%s\" at (%d, %d)\n", text, (STRIP - w) / 2, STATE_TOP);
    CHECK(r != NULL && r->fg == ht_rgb(colour));
}

static void check_page_hit(int i, max_hit_kind_t kind, int x, int w, const char *id)
{
    const max_hit_t *h = &hits.hit[i];
    CHECK(h->kind == kind && h->x == x && h->y == 0 && h->w == w && h->h == 480);
    CHECK(!strcmp(h->agent, id));
}

// The header and the strip on every agent page: the app's 44 px logo at (280, 32), the name from x 336 on y 24, no app
// name and no 72 px icon (no logo: the name from x 280); the strip's hit Back (0, 0, 240, 480), the page's the rest. `icon` NULL: an app with no baked
// icon, its name not shown either. Returns the name's run.
static const ht_run_t *check_header(const max_app_icon_t *icon, const char *app_name, const char *name, const char *id)
{
    if (icon) check_icon(icon, TEXT_X, LOGO_Y);
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        if (s.runs[i].bitmap.pixels && s.runs[i].pro_kind < POD_KIND_BASE && b.y < LINE_Y)
            CHECK(icon && same_rect(b, TEXT_X, LOGO_Y, 44, 44));
        CHECK(strcmp(s.runs[i].text, app_name));
    }
    // With no logo the name starts where the logo would, no gap before it.
    const ht_run_t *n = text_at(&mx_sb_44, name, icon ? NAME_X : TEXT_X, NAME_Y);
    CHECK(n != NULL && n->fg == ht_rgb(INK));
    CHECK(hits.n == 2);
    check_page_hit(0, MAX_HIT_BACK, 0, STRIP, id);
    check_page_hit(1, MAX_HIT_PAGE, STRIP, 1920 - STRIP, id);
    CHECK(hits.band_x0 == STRIP && hits.band_x1 == 1920);
    CHECK(MAX_BAND_PAGE_X0 == STRIP && MAX_BAND_PAGE_X1 == 1920);
    return n;
}

// The age on the name's row at the right: SemiBold 44, dim, ending at x 1880. Returns its x, or 1880 when `text` is NULL.
static int check_age(const char *text)
{
    const ht_run_t *r[4];
    int n = 0;
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_font == &mx_sb_44 && s.runs[i].x > NAME_X) {
            CHECK(n < 4);
            r[n++] = &s.runs[i];
        }
    if (!text) {
        CHECK(n == 0);
        return PAGE_RIGHT;
    }
    CHECK(n == 1 && !strcmp(r[0]->text, text) && r[0]->y == NAME_Y && r[0]->fg == ht_rgb(DIM));
    CHECK(r[0]->x + ht_pro_width(&mx_sb_44, text) == PAGE_RIGHT);
    return r[0]->x;
}

// The page of `shown` (state st) under Orca.
static void page(pod_agent_t *shown, max_state_t st)
{
    memset(&sc, 0, sizeof sc);
    memset(&talk, 0, sizeof talk);
    sc.kind = MAX_SCREEN_AGENT;
    sc.model = &m;
    sc.app_id = "orca";
    sc.app_name = "Orca";
    sc.cell[0] = shown;
    sc.cell_state[0] = st;
    sc.cells = 1;
    sc.talk = &talk;
}

static uint32_t draw_page_at(uint32_t now)
{
    hits.n = 0;
    const uint32_t next = max_view(&s, &sc, now, &hits);
    paint();
    return next;
}

static void set_steps(pod_agent_t *a, int n, const char *const *newest_first)
{
    for (int i = 0; i < n; i++) pod_copy_str(a->steps[i], sizeof a->steps[i], newest_first[i]);
    a->step_count = (uint8_t)n;
}

// The runs drawn with `font`, in drawing order.
static int runs_of(const ht_pro_font_t *font, const ht_run_t *out[], int max)
{
    int n = 0;
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_font == font) {
            CHECK(n < max);
            out[n++] = &s.runs[i];
        }
    return n;
}

static bool ends_with_dots(const char *t)
{
    const size_t len = strlen(t);
    return len > 3 && !strcmp(t + len - 3, "...");
}

static int widest_digit(const ht_pro_font_t *f)
{
    int cell = 0;
    for (char d = '0'; d <= '9'; d++) {
        const char t[2] = {d, 0};
        if (ht_pro_width(f, t) > cell) cell = ht_pro_width(f, t);
    }
    return cell;
}

// A tabular clock in `f`, ink, from x at y: a run a character (none for a space), each digit centred in a cell as wide
// as the face's widest digit. Returns the row's right edge.
static int check_tabular_from(const ht_pro_font_t *f, const char *text, int x, int y, int min_x)
{
    const int cell = widest_digit(f);
    const ht_run_t *r[16];
    int n = 0;
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_font == f && s.runs[i].x >= min_x) {
            CHECK(n < 16);
            r[n++] = &s.runs[i];
        }
    int k = 0;
    for (const char *p = text; *p; p++) {
        const char t[2] = {*p, 0};
        const int w = ht_pro_width(f, t);
        const bool digit = *p >= '0' && *p <= '9';
        if (*p != ' ') {
            CHECK(k < n);
            CHECK(!strcmp(r[k]->text, t));
            CHECK(r[k]->y == y && r[k]->fg == ht_rgb(INK));
            CHECK(r[k]->x == (digit ? x + (cell - w) / 2 : x));
            k++;
        }
        x += digit ? cell : w;
    }
    CHECK(k == n && n > 0);
    return x;
}

static int check_tabular(const ht_pro_font_t *f, const char *text, int x, int y) { return check_tabular_from(f, text, x, y, 0); }

// The working clock: Regular 150 ink, tabular, from x 960 on y 68. Returns its right edge.
static int check_clock(const char *text) { return check_tabular_from(&mx_rg_150, text, RIGHT_X, CLOCK_Y, 0); }

// The spinner word with its "…": SemiBold 30 lavender at the right column's top. Returns the run.
static const ht_run_t *check_spinner_word(const char *text)
{
    const ht_run_t *r = text_run_at_x(&mx_sb_30, RIGHT_X);
    CHECK(r != NULL && r->y == VERB_Y && r->fg == ht_rgb(LAVENDER) && r->x + r->w <= PAGE_RIGHT);
    if (text) {
        char want[80];
        snprintf(want, sizeof want, "%s\xe2\x80\xa6", text);
        CHECK(!strcmp(r->text, want));
    }
    return r;
}

// A stroke on the glass, checked by its pixels: its colour along each segment, black where `clear` lists.
static void check_stroke(const int (*pt)[2], int n, unsigned colour, const int (*clear)[2], int n_clear)
{
    for (int i = 0; i + 1 < n; i++)
        for (int k = 0; k <= 4; k++) {
            const int x = pt[i][0] + (pt[i + 1][0] - pt[i][0]) * k / 4, y = pt[i][1] + (pt[i + 1][1] - pt[i][1]) * k / 4;
            if (at(x, y) != ht_rgb(colour)) fprintf(stderr, "stroke: (%d, %d) is %04x\n", x, y, at(x, y));
            CHECK(at(x, y) == ht_rgb(colour));
        }
    for (int i = 0; i < n_clear; i++) CHECK(at(clear[i][0], clear[i][1]) == ht_rgb(0x000000));
}

// Runs inside the box.
static int runs_in(int x0, int y0, int x1, int y1)
{
    int n = 0;
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        if (b.x >= x0 && b.y >= y0 && b.x + b.w <= x1 && b.y + b.h <= y1) n++;
    }
    return n;
}

// No mic glyph and no "Tap to talk" (#5455): a tap anywhere on the page starts Talk, as it did with the label.
static void check_no_tap_to_talk(void)
{
    CHECK(text_run(&mx_sb_32, "Tap to talk") == NULL);
    for (int i = 0; i < s.count; i++) CHECK(!(s.runs[i].pro_kind == POD_ARC && s.runs[i].fg == ht_rgb(DIM)));
}

static int index_of(const ht_run_t *r) { return (int)(r - s.runs); }

// The settled text's rows (Regular 32), each at x 280, 44 px apart from y 104, inside x 1880. Returns how many.
static int text_rows(const ht_run_t *rows[], int max)
{
    const int n = runs_of(&ROW_TEXT, rows, max);
    for (int k = 0; k < n; k++)
        CHECK(rows[k]->x == TEXT_X && rows[k]->y == LINE_Y + ROW * k && rows[k]->x + rows[k]->w <= PAGE_RIGHT &&
              rows[k]->fg == ht_rgb(WORDS));
    return n;
}

// Nothing in the strip but the pet and its state word: every run that starts left of x 280 ends inside the strip, and
// the glass between the strip and the words is empty.
static void check_strip(void)
{
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        if (b.x >= TEXT_X || b.w <= 0) continue;   // a pet's empty arc keeps its slot with no size
        if (b.x < 0 || b.x + b.w > STRIP)
            fprintf(stderr, "run %d (kind %d) at x %d..%d, y %d: out of the strip\n", i, s.runs[i].pro_kind, b.x, b.x + b.w,
                    b.y);
        CHECK(b.x >= 0 && b.x + b.w <= STRIP);
    }
    for (int y = 0; y < 480; y += 2)
        for (int x = STRIP; x < TEXT_X; x++) CHECK(at(x, y) == ht_rgb(0x000000));
}

// Every settled page (asking, done, failed, resting): the strip and the header, the pet in the strip.
static void test_page_strip_and_header(void)
{
    static const struct { pod_state_t pod; max_state_t max; } states[] = {
        {POD_ASKING, MAX_STATE_NEEDS}, {POD_DONE, MAX_STATE_DONE}, {POD_IDLE, MAX_STATE_FAILED},
        {POD_IDLE, MAX_STATE_RESTING}, {POD_WORKING, MAX_STATE_WORKING}};
    for (unsigned k = 0; k < sizeof states / sizeof states[0]; k++) {
        fresh();
        pod_agent_t *a = agent(0, "flaky-e2e", "claude", states[k].pod);
        pod_copy_str(a->question, sizeof a->question, "Keep it?");
        recap(a, "Fixed the flaky login test.", "Second line.");
        page(a, states[k].max);
        draw_page_at(NOW);
        check_header(max_app_icon_44("orca"), "Orca", "flaky-e2e", "flaky-e2e");
        check_no_tap_to_talk();
        if (states[k].max == MAX_STATE_WORKING) continue;   // the stage: test_stage_*
        check_strip();
        CHECK(runs_in(0, 0, STRIP, 480) >= (int)pod_pet_runs("claude", states[k].max == MAX_STATE_NEEDS ? POD_SCENE_ASK
                                                                   : states[k].max == MAX_STATE_DONE ? POD_SCENE_RELAX
                                                                                                    : POD_SCENE_REST));
        // Its tap is Back, from the glass's edge to x 240, top to foot; right of it the page (Talk).
        for (int y = 0; y < 480; y += 40) {
            for (int x = 0; x < STRIP; x += 10) CHECK(max_view_hit(&hits, x, y)->kind == MAX_HIT_BACK);
            for (int x = STRIP; x < 1920; x += 40) CHECK(max_view_hit(&hits, x, y)->kind == MAX_HIT_PAGE);
        }
    }
}

// The header's logo is the app's 44 px icon, Harness's real one when no app is shown and the drawn `>_` tile for the
// daemon's `terminal`; an app with no baked icon draws none, and the name keeps its place.
static void test_page_logo(void)
{
    fresh();
    page(agent(0, "r", "claude", POD_IDLE), MAX_STATE_RESTING);
    draw_page_at(NOW);
    check_header(max_app_icon_44("orca"), "Orca", "r", "r");
    sc.app_id = POD_APP_HARNESS;
    sc.app_name = "Harness";
    draw_page_at(NOW);
    check_header(max_app_icon_44(POD_APP_HARNESS), "Harness", "r", "r");
    check_no_h_tile();
    sc.app_id = "terminal";
    sc.app_name = "Terminal";
    draw_page_at(NOW);
    check_header(max_app_icon_44("terminal"), "Terminal", "r", "r");
    sc.app_id = "nope";
    sc.app_name = "Nope";
    CHECK(max_app_icon_44("nope") == NULL);
    draw_page_at(NOW);
    check_header(NULL, "Nope", "r", "r");
}

// Every engine's pet in every settled scene stays in the strip, clear of its state word and of the glass's top edge, over
// four seconds of its loop (Fo's asking and resting pets reach 7 px past their feet).
static void test_page_pets_in_the_strip(void)
{
    static const char *const engines[] = {"claude", "codex", "muse", "fo", "cursor", "zz-unknown"};
    static const struct { pod_state_t pod; max_state_t max; } scenes[] = {
        {POD_ASKING, MAX_STATE_NEEDS}, {POD_DONE, MAX_STATE_DONE}, {POD_IDLE, MAX_STATE_RESTING}};
    for (unsigned e = 0; e < sizeof engines / sizeof engines[0]; e++)
        for (unsigned k = 0; k < sizeof scenes / sizeof scenes[0]; k++) {
            fresh();
            page(agent(0, "a", engines[e], scenes[k].pod), scenes[k].max);
            for (uint32_t t = 0; t < 4000; t += 250) {
                draw_page_at(NOW + t);
                check_strip();
                bool over = false;
                for (int x = 0; x < STRIP; x++) {
                    for (int y = 0; y < 8; y++) CHECK(at(x, y) == ht_rgb(0x000000));
                    for (int y = STATE_TOP - 12; y < STATE_TOP; y++) over |= at(x, y) != ht_rgb(0x000000);
                }
                if (over) fprintf(stderr, "%s scene %u: drawn over the state word at %u ms\n", engines[e], k, t);
                CHECK(!over);
            }
        }
}

static void test_page_done(void)
{
    fresh();
    pod_agent_t *d = agent(0, "flaky-e2e", "claude", POD_DONE);
    d->has_act = true;
    d->act_ms = NOW - 120000;
    static const char first[] = "The flaky login test waited on a cookie that Safari 15 sets late, so it now waits for "
                                "it to be set, and fifty runs in a row pass on every browser.";
    static const char *const lines[] = {first, "Second line.", "Third line.", "Fourth line.", "Fifth line.",
                                        "Sixth line."};
    recap_n(d, 6, lines);
    CHECK(ht_pro_width(&ROW_TEXT, lines[0]) > 1600 && ht_pro_width(&ROW_TEXT, lines[0]) < 3000);   // two rows
    page(d, MAX_STATE_DONE);
    draw_page_at(NOW);

    const ht_run_t *name = check_header(max_app_icon_44("orca"), "Orca", "flaky-e2e", "flaky-e2e");
    // No word under the pet on a Done page (#5455): the turn's age on the name's row and the recap say it; no chip.
    CHECK(text_run(&mx_sb_36, "Done") == NULL);
    CHECK(name->x + name->w <= check_age("2m ago") - 40);
    const ht_run_t *chip[1];
    CHECK(runs_of(&mx_sb_30, chip, 1) == 0);

    // Frame 07 draws the recap as one paragraph: its sentences joined with a space, wrapped on words, so the five
    // short ones run on in the long one's second row rather than each starting a row.
    const ht_run_t *rows[ROWS];
    const int n = text_rows(rows, ROWS);
    CHECK(n == 2 && hits.recap_rows == 2);
    char drawn[512] = "", joined[512];
    for (int k = 0; k < n; k++) {
        if (k) strcat(drawn, " ");
        strcat(drawn, rows[k]->text);
    }
    snprintf(joined, sizeof joined, "%s %s %s %s %s %s", lines[0], lines[1], lines[2], lines[3], lines[4], lines[5]);
    CHECK(!strcmp(drawn, joined));
    const char *second = strstr(rows[1]->text, "Second line.");
    CHECK(second != NULL && second > rows[1]->text);   // after the long sentence's end, in the same row
    check_no_tap_to_talk();

    // A recap the model cut (its source ended "…", or it ran out of room) ends with dots too, as the Pro's recap does,
    // also when its sentences fit the six rows.
    recap(d, "Fixed the flaky login test.", "Second line.");
    d->recap_cut = true;
    draw_page_at(NOW);
    CHECK(text_rows(rows, ROWS) == 1 && hits.recap_rows == 1);
    CHECK(!strncmp(rows[0]->text, "Fixed the flaky login test. Second line.", 40) && ends_with_dots(rows[0]->text));
}

static void page_age_is(uint32_t secs, const char *want)
{
    m.agents[0].act_ms = NOW - secs * 1000;
    char out[128];
    max_view_page_age(&sc, NOW, out, sizeof out);
    if (strcmp(out, want)) fprintf(stderr, "page age at %us: \"%s\", want \"%s\"\n", (unsigned)secs, out, want);
    CHECK(!strcmp(out, want));
}

// A Done or Failed page names its turn's age from its first second, on the name's row; other pages name none.
static void test_page_ages(void)
{
    fresh();
    pod_agent_t *d = agent(0, "flaky-e2e", "claude", POD_DONE);
    d->has_act = true;
    page(d, MAX_STATE_DONE);
    page_age_is(0, "now");
    page_age_is(59, "now");
    page_age_is(60, "1m ago");
    page_age_is(3540, "59m ago");
    page_age_is(3600, "1h ago");
    page_age_is(86400, "1d ago");
    // "now" turns to "1m ago" 30 s after a turn done 30 s ago.
    d->act_ms = NOW - 30000;
    CHECK(draw_page_at(NOW) <= 30000);

    pod_agent_t *f = agent(0, "migrate-db", "codex", POD_IDLE);
    f->failed = true;
    f->has_act = true;
    page(f, MAX_STATE_FAILED);
    page_age_is(30, "now");
    page_age_is(120, "2m ago");
    draw_page_at(NOW);
    check_state_word("Failed", FAIL);
    check_age("2m ago");

    // No turn's age: none on a Done page either; and none on a page that asks, rests or works.
    f->has_act = false;
    page_age_is(120, "");
    pod_agent_t *q = agent(0, "q", "claude", POD_ASKING);
    q->has_act = true;
    page(q, MAX_STATE_NEEDS);
    page_age_is(120, "");
    page(q, MAX_STATE_RESTING);
    page_age_is(120, "");
}

// Sentence i (from 1) of ten_rows' recap: one word, "Line<i>-xx...x.", at least 560 px wide, so two share a row and a
// third does not fit beside them.
static void row_word(char out[64], int i)
{
    int len = snprintf(out, 64, "Line%d-", i);
    while (ht_pro_width(&ROW_TEXT, out) < 560 && len < 60) {
        out[len++] = 'x';
        out[len] = 0;
    }
    strcat(out, ".");
    const int w = ht_pro_width(&ROW_TEXT, out), space = ht_pro_width(&ROW_TEXT, " ");
    CHECK(2 * w + space <= 1600 && 3 * w + 2 * space > 1600);
}

// Row r (from 1) of ten_rows' recap: its two sentences, one space apart.
static void row_text(char out[128], int r)
{
    char a[64], b[64];
    row_word(a, 2 * r - 1);
    row_word(b, 2 * r);
    snprintf(out, 128, "%s %s", a, b);
}

// A Done agent with a recap of twenty one-word sentences, two to a row: ten rows, its page open.
static pod_agent_t *ten_rows(void)
{
    fresh();
    pod_agent_t *d = agent(0, "flaky-e2e", "claude", POD_DONE);
    d->has_act = true;
    d->act_ms = NOW - 120000;
    char text[20][64];
    const char *lines[20];
    for (int i = 0; i < 20; i++) {
        row_word(text[i], i + 1);
        lines[i] = text[i];
    }
    recap_n(d, 20, lines);
    page(d, MAX_STATE_DONE);
    return d;
}

// The six rows drawn are ten_rows' rows from `first` on, at x 280 and 44 px apart from y 104; none ends in dots but the
// sixth when `dots_last` is set.
static void check_recap_rows(int first, bool dots_last)
{
    const ht_run_t *rows[ROWS + 1];
    CHECK(text_rows(rows, ROWS + 1) == ROWS);
    for (int k = 0; k < ROWS; k++) {
        char want[128];
        row_text(want, first + k);
        if (k == ROWS - 1 && dots_last) CHECK(!strncmp(rows[k]->text, want, strlen(want)) && ends_with_dots(rows[k]->text));
        else CHECK(!strcmp(rows[k]->text, want));
    }
}

// The recap scrolls by whole rows; only the last stored row of a recap the model cut ends with dots, and only while it
// is drawn.
static void test_recap_scrolls(void)
{
    pod_agent_t *d = ten_rows();
    sc.recap_scroll = 3;
    draw_page_at(NOW);
    check_recap_rows(4, false);
    CHECK(hits.recap_rows == 10);
    CHECK(MAX_RECAP_PITCH == ROW && MAX_RECAP_ROWS == ROWS);   // max_feed_recap_drag's rows are these

    d->recap_cut = true;
    sc.recap_scroll = 4;
    draw_page_at(NOW);
    check_recap_rows(5, true);
    sc.recap_scroll = 0;
    draw_page_at(NOW);
    check_recap_rows(1, false);
}

// A scroll past the end (a stale one, after a shorter recap) shows the last six rows, never blank ones.
static void test_recap_scroll_clamps(void)
{
    ten_rows();
    sc.recap_scroll = 99;
    draw_page_at(NOW);
    check_recap_rows(5, false);
}

// A vertical drag scrolls the text box of a recap longer than six rows, x 280..1880 and y 104..368, and nothing else.
static void test_recap_touch(void)
{
    ten_rows();
    draw_page_at(NOW);
    const max_touch_t t = max_view_touch(&hits, 600, 200);
    CHECK(t.hit != NULL && t.hit->kind == MAX_HIT_PAGE && t.drag_ok);
    CHECK(max_view_touch(&hits, TEXT_X, LINE_Y).drag_ok);
    CHECK(max_view_touch(&hits, PAGE_RIGHT - 1, LINE_Y + ROWS * ROW - 1).drag_ok);   // the sixth row's foot
    CHECK(!max_view_touch(&hits, 600, LINE_Y + ROWS * ROW).drag_ok);                 // under the box
    CHECK(!max_view_touch(&hits, 600, LINE_Y - 1).drag_ok);                          // the name's row
    CHECK(!max_view_touch(&hits, PAGE_RIGHT, 200).drag_ok);                          // right of the box, still the page
    CHECK(!max_view_touch(&hits, TEXT_X - 1, 200).drag_ok);
    const max_touch_t strip = max_view_touch(&hits, 120, 200);
    CHECK(strip.hit->kind == MAX_HIT_BACK && !strip.drag_ok);

    // Three short sentences share one row: nothing to scroll.
    recap_n(&m.agents[0], 3, (const char *const[]){"Line 1.", "Line 2.", "Line 3."});
    draw_page_at(NOW);
    CHECK(hits.recap_rows == 1);
    for (int y = 0; y < 480; y += 40)
        for (int x = 0; x < 1920; x += 40) CHECK(!max_view_touch(&hits, x, y).drag_ok);

    // A page that is not Done holds no recap rows, though the last frame did.
    ten_rows();
    draw_page_at(NOW);
    CHECK(hits.recap_rows == 10);
    sc.cell_state[0] = MAX_STATE_RESTING;
    draw_page_at(NOW);
    CHECK(hits.recap_rows == 0 && !max_view_touch(&hits, 600, 200).drag_ok);
}

static void test_page_needs(void)
{
    fresh();
    pod_agent_t *q = agent(0, "fix-login", "claude", POD_ASKING);
    pod_copy_str(q->question, sizeof q->question, "Keep the Safari 15 cookie fallback, or delete it?");
    page(q, MAX_STATE_NEEDS);
    sc.why = WAIT_WHY;
    draw_page_at(NOW);
    check_header(max_app_icon_44("orca"), "Orca", "fix-login", "fix-login");
    check_state_word("Needs you", WAIT);
    check_age(NULL);
    const ht_run_t *rows[ROWS];
    CHECK(text_rows(rows, ROWS) == 1 && !strcmp(rows[0]->text, q->question));
    const ht_run_t *why = text_at(&mx_sb_32, WAIT_WHY, TEXT_X, HINT_Y);
    CHECK(why != NULL && why->fg == ht_rgb(DIM));
    check_no_tap_to_talk();
}

// A word longer than a row's bytes after the first (a long URL mid-question): the rows before it, then it cut with
// "...", on the page and in the cell.
static void test_long_word_after_the_first_shows(void)
{
    char hex[65];
    for (int i = 0; i < 64; i++) hex[i] = "0123456789abcdef"[i % 16];
    hex[64] = 0;
    char url[160];
    snprintf(url, sizeof url, "https://github.com/example-org/example-repo/pull/4801/files#diff-%s", hex);
    CHECK(strlen(url) >= HT_TEXT_BYTES);   // pod_wrap's row bytes
    fresh();
    pod_agent_t *q = agent(0, "q", "claude", POD_ASKING);
    snprintf(q->question, sizeof q->question, "Should I merge %s now, or wait for CI?", url);

    page(q, MAX_STATE_NEEDS);
    draw_page_at(NOW);
    const ht_run_t *rows[ROWS];
    const int n = text_rows(rows, ROWS);
    CHECK(n >= 2 && !strcmp(rows[0]->text, "Should I merge"));
    CHECK(!strncmp(rows[1]->text, "https://github.com/", 19));
    const char *end = "wait for CI?";
    const size_t last = strlen(rows[n - 1]->text);
    CHECK(ends_with_dots(rows[n - 1]->text) ||
          (last >= strlen(end) && !strcmp(rows[n - 1]->text + last - strlen(end), end)));

    overview_page(1, (const max_state_t[]){MAX_STATE_NEEDS});
    draw_overview();
    const ht_run_t *cell[2];
    CHECK(detail_rows(0, cell) == 2);
    CHECK(!strcmp(cell[0]->text, "Should I merge"));
    CHECK(!strncmp(cell[1]->text, "https://github.com/", 19) && ends_with_dots(cell[1]->text));
}

// No row of words under the name: no question, recap, latest line or stop.
static void check_no_text(void)
{
    for (int i = 0; i < s.count; i++) CHECK(s.runs[i].pro_font != &ROW_TEXT && s.runs[i].pro_font != &mx_rg_30);
}

static void test_page_resting(void)
{
    fresh();
    pod_agent_t *r = agent(0, "docs-pass", "codex", POD_IDLE);
    recap(r, "Rewrote the setup guide.", "Second line.");
    page(r, MAX_STATE_RESTING);
    draw_page_at(NOW);
    const ht_run_t *rows[ROWS];
    CHECK(text_rows(rows, ROWS) == 2);
    CHECK(!strcmp(rows[0]->text, "Rewrote the setup guide.") && !strcmp(rows[1]->text, "Second line."));
    check_state_word("Resting", FAINT);
    check_age(NULL);

    r->recap_lines = 0;
    draw_page_at(NOW);
    check_no_text();
    agent(0, "away", "codex", POD_OFFLINE);
    page(&m.agents[0], MAX_STATE_OFFLINE);
    draw_page_at(NOW);
    check_no_text();
    check_state_word("Offline", FAINT);
}

// The hint row, under the sixth row (on Working under the right column's sentence): the reason the agent cannot talk
// (dim), or a notice for its 3 s (ink) over it.
static void test_hint_row(void)
{
    for (int k = 0; k < 2; k++) {
        fresh();
        pod_agent_t *a = agent(0, "r", "claude", k ? POD_WORKING : POD_IDLE);
        set_steps(a, 3, (const char *const[]){"Edit " MID " token.ts", "Bash " MID " npm test", "Read " MID " session.ts"});
        page(a, k ? MAX_STATE_WORKING : MAX_STATE_RESTING);
        draw_page_at(NOW);
        check_no_tap_to_talk();
        const int x = k ? RIGHT_X : TEXT_X, y = k ? WORK_HINT_Y : HINT_Y;

        sc.why = "See it in ChatGPT";
        draw_page_at(NOW);
        const ht_run_t *why = text_at(&mx_sb_32, "See it in ChatGPT", x, y);
        CHECK(why != NULL && why->fg == ht_rgb(DIM) && why->x + why->w <= PAGE_RIGHT);
        // Under the sixth row; on Working under the right column's sentence.
        CHECK(HINT_Y >= LINE_Y + ROWS * ROW && WORK_HINT_Y >= SAYS_Y + 44 && WORK_HINT_Y + 44 <= SWEEP_Y);

        // A notice takes the row for 3 s, in ink, over the reason.
        max_talk_notice(&talk, "Voice failed", NOW);
        for (uint32_t t = 0; t < 3000; t += 2999) {
            draw_page_at(NOW + t);
            const ht_run_t *n = text_at(&mx_sb_32, "Voice failed", x, y);
            CHECK(n != NULL && n->fg == ht_rgb(INK));
            CHECK(text_at(&mx_sb_32, "See it in ChatGPT", x, y) == NULL);
        }
        draw_page_at(NOW + 3000);
        CHECK(text_at(&mx_sb_32, "Voice failed", x, y) == NULL);
        CHECK(text_at(&mx_sb_32, "See it in ChatGPT", x, y) != NULL);
    }
}

// No next column and no rail: nothing reaches past the words' x 1880 but Working's sweep along the foot, and the page
// takes the taps there.
static void test_page_no_next_column(void)
{
    for (int k = 0; k < 2; k++) {
        fresh();
        pod_agent_t *a = agent(0, "solo", "claude", k ? POD_WORKING : POD_IDLE);
        set_steps(a, 1, (const char *const[]){"Bash " MID " npm test -- src/recap.test.ts --runInBand --reporter=dot "
                                              "--testNamePattern keeps six rows"});
        page(a, k ? MAX_STATE_WORKING : MAX_STATE_RESTING);
        draw_page_at(NOW);
        for (int i = 0; i < s.count; i++) {
            const ht_rect_t b = ht_run_bounds(&s.runs[i]);
            CHECK(b.x + b.w <= PAGE_RIGHT || b.y >= SWEEP_Y);
        }
        CHECK(max_view_hit(&hits, 1900, 240)->kind == MAX_HIT_PAGE);
        for (int y = 0; y < SWEEP_Y; y += 3)
            for (int x = PAGE_RIGHT + 1; x < 1920; x++) CHECK(at(x, y) == ht_rgb(0x000000));
    }
}

// A Failed or Resting recap of eight lines: six rows, each line its own, the sixth ending with dots.
static void test_settled_recap_takes_six_rows(void)
{
    static const char *const eight[] = {"One.", "Two.", "Three.", "Four.", "Five.", "Six.", "Seven.", "Eight."};
    for (int k = 0; k < 2; k++) {
        fresh();
        pod_agent_t *a = agent(0, "a", "codex", POD_IDLE);
        a->failed = k == 0;
        recap_n(a, 8, eight);
        page(a, k == 0 ? MAX_STATE_FAILED : MAX_STATE_RESTING);
        draw_page_at(NOW);
        const ht_run_t *rows[ROWS + 1];
        CHECK(text_rows(rows, ROWS + 1) == ROWS);
        for (int r = 0; r < ROWS - 1; r++) CHECK(!strcmp(rows[r]->text, eight[r]));
        CHECK(!strncmp(rows[ROWS - 1]->text, "Six.", 4) && ends_with_dots(rows[ROWS - 1]->text));
    }
}

// With no rail and no word on Done (#5455), each state is still told apart on its page: Working by its spinner word,
// clock and stage, Needs you by its yellow word and the reason it cannot talk yet, Done by its age and recap with no
// word, Failed and Resting by their own words. Nothing is drawn on the rail's old row.
static void test_states_told_apart_without_the_rail(void)
{
    static const struct { pod_state_t pod; max_state_t max; const char *word; unsigned colour; } states[] = {
        {POD_WORKING, MAX_STATE_WORKING, NULL, 0}, {POD_ASKING, MAX_STATE_NEEDS, "Needs you", WAIT},
        {POD_DONE, MAX_STATE_DONE, NULL, 0}, {POD_IDLE, MAX_STATE_FAILED, "Failed", FAIL},
        {POD_IDLE, MAX_STATE_RESTING, "Resting", FAINT}, {POD_OFFLINE, MAX_STATE_OFFLINE, "Offline", FAINT}};
    for (unsigned k = 0; k < sizeof states / sizeof states[0]; k++) {
        fresh();
        pod_agent_t *a = agent(0, "a", "claude", states[k].pod);
        pod_copy_str(a->verb, sizeof a->verb, "editing");
        a->elapsed_s = 222;
        a->failed = states[k].max == MAX_STATE_FAILED;
        a->has_act = true;
        a->act_ms = NOW - 120000;
        recap(a, "Fixed the flaky login test.", "Second line.");
        page(a, states[k].max);
        if (states[k].max == MAX_STATE_NEEDS) sc.why = WAIT_WHY;
        draw_page_at(NOW);
        for (int i = 0; i < s.count; i++) CHECK(!same_rect(ht_run_bounds(&s.runs[i]), STRIP, 0, 1920 - STRIP, 8));
        if (states[k].word) check_state_word(states[k].word, states[k].colour);
        else CHECK(text_run(&mx_sb_36, "Done") == NULL && text_run(&mx_sb_36, "Working") == NULL);
        switch (states[k].max) {
        case MAX_STATE_WORKING: check_spinner_word("Editing"); check_clock("3:42"); break;
        case MAX_STATE_NEEDS: CHECK(text_at(&mx_sb_32, WAIT_WHY, TEXT_X, HINT_Y) != NULL); break;
        case MAX_STATE_DONE:
        case MAX_STATE_FAILED: check_age("2m ago"); break;
        default: check_age(NULL); break;
        }
    }
    // A Done page with no turn's time: no word and no age; its relaxed pet and its recap say it.
    fresh();
    pod_agent_t *d = agent(0, "d", "claude", POD_DONE);
    recap(d, "Fixed the flaky login test.", "Second line.");
    page(d, MAX_STATE_DONE);
    draw_page_at(NOW);
    check_age(NULL);
    CHECK(text_run(&mx_sb_36, "Done") == NULL);
    CHECK(text_at(&ROW_TEXT, "Fixed the flaky login test. Second line.", TEXT_X, LINE_Y) != NULL);
    CHECK(runs_in(0, 8, STRIP, 480) >= (int)pod_pet_runs("claude", POD_SCENE_RELAX));
}

// Talk starts as it always has, with no label to say so (#5455): a tap anywhere on the page right of the strip is the
// page's hit, which max_app.c's tap() turns into start_talk (MAX_HIT_PAGE).
static void test_a_tap_anywhere_on_the_page_is_talk(void)
{
    fresh();
    page(agent(0, "a", "claude", POD_IDLE), MAX_STATE_RESTING);
    draw_page_at(NOW);
    for (int y = 0; y < 480; y += 16)
        for (int x = STRIP; x < 1920; x += 16) {
            const max_hit_t *h = max_view_hit(&hits, x, y);
            CHECK(h != NULL && h->kind == MAX_HIT_PAGE && !strcmp(h->agent, "a"));
        }
}

// ---- Working: the stage (working.html A) ----------------------------------------------------------------------------

// The working page of auth-refactor, Claude (its builder: work_alt), with these steps, `total` so far this turn.
static pod_agent_t *working(int n, const char *const *newest_first, int total)
{
    fresh();
    pod_agent_t *w = agent(0, "auth-refactor", "claude", POD_WORKING);
    w->elapsed_s = 259;
    w->work_alt = true;
    w->step_total = (int16_t)total;
    pod_copy_str(w->verb, sizeof w->verb, "Moonwalking");
    pod_copy_str(w->activity, sizeof w->activity, "Running the recap tests before the fix goes in");
    set_steps(w, n, newest_first);
    page(w, MAX_STATE_WORKING);
    draw_page_at(NOW);
    return w;
}

static const char *const STEPS[] = {"Bash " MID " npm test src/recap.test.ts", "Edit " MID " src/recap.ts",
                                    "Read " MID " src/recap.ts"};   // newest first

// A colour's brightness, as RGB565 holds it.
static int bright(uint16_t c) { return 2 * (c >> 11) + ((c >> 5) & 63) + 2 * (c & 31); }

// The right column: the spinner word, the clock (Regular 150, tabular) with "N steps" 32 px after it, the latest
// sentence one dim row; the name stops 40 px short of the column.
static void test_stage_right_column(void)
{
    working(3, STEPS, 12);
    const ht_run_t *name = check_header(max_app_icon_44("orca"), "Orca", "auth-refactor", "auth-refactor");
    CHECK(name->x + name->w <= RIGHT_X - 40);
    check_spinner_word("Moonwalking");
    const int clock_end = check_clock("4:19");
    const ht_run_t *count = text_at(&mx_rg_30, "12 steps", clock_end + 32, COUNT_Y);
    CHECK(count != NULL && count->fg == ht_rgb(REST));
    const ht_run_t *says[2];
    CHECK(runs_of(&ROW_TEXT, says, 2) == 1);
    CHECK(says[0]->x == RIGHT_X && says[0]->y == SAYS_Y && says[0]->fg == ht_rgb(DIM) && says[0]->x + says[0]->w <= PAGE_RIGHT);
    CHECK(!strcmp(says[0]->text, "Running the recap tests before the fix goes in"));
    // No state word under a pet, and no app name.
    CHECK(text_run(&mx_sb_36, "Moonwalking") == NULL && text_run(&mx_sb_36, "Working") == NULL);

    // Tabular: 3:11 ends where 3:42 does; one step is "1 step"; none, or none known, draws no count.
    m.agents[0].elapsed_s = 222;
    draw_page_at(NOW);
    const int at342 = check_clock("3:42");
    m.agents[0].elapsed_s = 191;
    draw_page_at(NOW);
    CHECK(check_clock("3:11") == at342);
    m.agents[0].step_total = 1;
    draw_page_at(NOW);
    CHECK(text_at(&mx_rg_30, "1 step", at342 + 32, COUNT_Y) != NULL);
    for (int total = -1; total <= 0; total++) {
        m.agents[0].step_total = (int16_t)total;
        draw_page_at(NOW);
        for (int i = 0; i < s.count; i++) CHECK(!(s.runs[i].pro_font == &mx_rg_30 && s.runs[i].y == COUNT_Y));
    }
    // No verb: "Working…".
    m.agents[0].verb[0] = 0;
    draw_page_at(NOW);
    check_spinner_word("Working");
}

// The live step (the newest the Max holds) in its pill: the rim and the fill, the spinner (two arcs), the tool's tile
// (">_" for Bash, else the tool's first letter), the tool in ink and its target dim. No step: no pill.
static void test_stage_live_step(void)
{
    working(3, STEPS, 3);
    const ht_run_t *rim = NULL;
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        if (!s.runs[i].pro_font && s.runs[i].pro_kind < POD_KIND_BASE && b.x == RIGHT_X && b.y == PILL_Y && b.h == 64) rim = &s.runs[i];
    }
    CHECK(rim != NULL && rim->fg == ht_rgb(LAVENDER) && rim->radius == 32 && rim->x + rim->w <= PAGE_RIGHT);
    const ht_run_t *fill = find_rect(RIGHT_X + 2, PILL_Y + 2, rim->w - 4, 60);
    CHECK(fill != NULL && fill->fg == ht_rgb(LIVE_FILL));
    int arcs = 0;
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_kind == POD_ARC) {
            const ht_rect_t b = ht_run_bounds(&s.runs[i]);
            CHECK(b.x >= RIGHT_X + 24 - 2 && b.x + b.w <= RIGHT_X + 50 + 2 && b.y >= PILL_Y && b.y + b.h <= PILL_Y + 64);
            arcs++;
        }
    CHECK(arcs == 2);
    const ht_run_t *tile = find_rect(RIGHT_X + 64, PILL_Y + 12, 40, 40);
    CHECK(tile != NULL && tile->fg == ht_rgb(TILE_FILL));
    CHECK(text_run(&mx_sb_28, ">_") != NULL);
    const ht_run_t *tool = text_at(&mx_sb_30, "Bash", RIGHT_X + 118, PILL_Y + 32 - mx_sb_30.height / 2);
    CHECK(tool != NULL && tool->fg == ht_rgb(INK));
    const ht_run_t *target = text_at(&mx_rg_30, "npm test src/recap.test.ts", tool->x + tool->w + 14, PILL_Y + 32 - mx_rg_30.height / 2);
    CHECK(target != NULL && target->fg == ht_rgb(DIM) && target->x + target->w + 24 == rim->x + rim->w);
    // Only the live step: the done ones are not listed (the count says how many).
    CHECK(text_run(&mx_rg_30, "src/recap.ts") == NULL && text_run(&mx_sb_30, "Edit") == NULL);

    // Another tool: its first letter in the tile.
    working(1, (const char *const[]){"Read " MID " src/recap.ts"}, 1);
    CHECK(text_run(&mx_sb_28, "R") != NULL && text_run(&mx_sb_30, "Read") != NULL);

    // The model also files the sentence the agent moved on from as a step (pod_model.c, turn.activity): the pill is the
    // newest step that is a tool ("Tool · target", a tool before the dot), never a sentence.
    working(3, (const char *const[]){"Running the recap tests before the fix goes in", "Bash " MID " npm test",
                                     "Read " MID " src/recap.ts"}, 3);
    CHECK(text_run(&mx_sb_28, ">_") != NULL && text_run(&mx_sb_30, "Bash") != NULL && text_run(&mx_rg_30, "npm test"));
    CHECK(text_run(&mx_sb_28, "R") == NULL && text_run(&mx_sb_30, "Running the recap tests before the fix goes in") == NULL);
    // A dot with no tool before it is no tool: the next one is the pill.
    working(2, (const char *const[]){" " MID " npm test", "Edit " MID " src/recap.ts"}, 2);
    CHECK(text_run(&mx_sb_30, "Edit") != NULL && text_run(&mx_rg_30, "src/recap.ts") != NULL);
    CHECK(text_run(&mx_rg_30, "npm test") == NULL);

    // No step, only sentences, or a dot with nothing before it: no pill, no spinner.
    static const char *const none[][2] = {{"Thinking it over", "Reading the tests"}, {" " MID " npm test", ""}};
    for (int k = 0; k < 3; k++) {
        if (k < 2) working(none[k][1][0] ? 2 : 1, none[k], 2);
        else working(0, STEPS, 0);
        for (int i = 0; i < s.count; i++) {
            CHECK(s.runs[i].pro_kind != POD_ARC);
            CHECK(ht_run_bounds(&s.runs[i]).y != PILL_Y);
        }
    }
}

// The light is baked once at boot (max_view_bake, on the render task before its loop and outside the model's lock), never
// by a frame: a Working page drawn first shows the light unbaked (black), and max_view_bake fills it. Its time is
// logged for the record (host).
static void test_stage_light_baked_at_boot(void)
{
    working(3, STEPS, 3);
    const ht_run_t *light = NULL;
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].bitmap.pixels && same_rect(ht_run_bounds(&s.runs[i]), 60, 120, 820, 360)) light = &s.runs[i];
    CHECK(light != NULL);
    const uint16_t *px0 = light->bitmap.pixels;
    for (int i = 0; i < 820 * 360; i++) CHECK(px0[i] == 0);
    struct timespec a, b;
    clock_gettime(CLOCK_MONOTONIC, &a);
    max_view_bake();
    clock_gettime(CLOCK_MONOTONIC, &b);
    fprintf(stderr, "max_view_bake: %.1f ms on this host\n", (b.tv_sec - a.tv_sec) * 1e3 + (b.tv_nsec - a.tv_nsec) / 1e6);
    CHECK(px0[(310 - 120) * 820 + 410] != 0);
}

// The stage's light: one opaque image from (60, 120) to the glass's foot, 820 px wide, drawn before the pet; lavender
// at its brightest in its middle, fading to black at its edge, and brighter again on the floor's glow.
static void test_stage_light(void)
{
    working(3, STEPS, 3);
    const ht_run_t *light = NULL;
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].bitmap.pixels && same_rect(ht_run_bounds(&s.runs[i]), 60, 120, 820, 360)) light = &s.runs[i];
    CHECK(light != NULL && light->bitmap.alpha == NULL);
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_kind == POD_CELL) CHECK(index_of(light) < i);
    const ht_pro_bitmap_t *b = &light->bitmap;
    const uint16_t mid = b->pixels[(310 - 120) * 820 + 410], edge = b->pixels[(130 - 120) * 820 + 20];
    const uint16_t floor = b->pixels[(417 - 120) * 820 + 410], above = b->pixels[(395 - 120) * 820 + 410];
    CHECK(bright(mid) > bright(above) / 2 && bright(edge) == 0 && bright(floor) > bright(above));
    CHECK(bright(mid) < bright(ht_rgb(LAVENDER)) / 2);   // 30 % at most, and the floor 35 %
    // Lavender: its blue over its green, as LAVENDER's.
    CHECK((mid & 31) * 2 > ((mid >> 5) & 63));
}

// The pet on the stage: Claude's builder at 1.75x, 440 x 247, where the mockup puts it (x 244..684, y 180..427), under
// the header, and every engine's working pet, both scenes, on the light's box (x 60..880), clear of the right column.
static void test_stage_pet(void)
{
    working(3, STEPS, 3);
    int x0 = 1920, x1 = 0, y0 = 480, y1 = 0;
    for (int i = 0; i < s.count; i++) {
        if (s.runs[i].pro_kind != POD_CELL) continue;
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        if (b.x < x0) x0 = b.x;
        if (b.x + b.w > x1) x1 = b.x + b.w;
        if (b.y < y0) y0 = b.y;
        if (b.y + b.h > y1) y1 = b.y + b.h;
    }
    if (abs(x0 - 244) > 2 || abs(x1 - 684) > 2 || abs(y0 - 180) > 2 || abs(y1 - 427) > 2)
        fprintf(stderr, "the builder at x %d..%d, y %d..%d\n", x0, x1, y0, y1);
    CHECK(abs(x0 - 244) <= 2 && abs(x1 - 684) <= 2 && abs(y0 - 180) <= 2 && abs(y1 - 427) <= 2);

    static const char *const engines[] = {"claude", "codex", "muse", "fo", "cursor", "zz-unknown"};
    for (unsigned e = 0; e < sizeof engines / sizeof engines[0]; e++)
        for (int alt = 0; alt < 2; alt++) {
            fresh();
            pod_agent_t *w = agent(0, "w", engines[e], POD_WORKING);
            w->work_alt = alt;
            page(w, MAX_STATE_WORKING);
            for (uint32_t t = 0; t < 4000; t += 250) {
                draw_page_at(NOW + t);
                for (int i = 0; i < s.count; i++) {
                    if (s.runs[i].pro_kind != POD_CELL && !(s.runs[i].bitmap.pixels && ht_run_bounds(&s.runs[i]).y == 430 - 72)) continue;
                    const ht_rect_t b = ht_run_bounds(&s.runs[i]);
                    if (b.w <= 0) continue;
                    if (b.x < 60 || b.x + b.w > 880 || b.y < 100 || b.y + b.h > SWEEP_Y)
                        fprintf(stderr, "%s alt %d: a pet run at (%d, %d) %d x %d\n", engines[e], alt, b.x, b.y, b.w, b.h);
                    CHECK(b.x >= 60 && b.x + b.w <= 880 && b.y >= 100 && b.y + b.h <= SWEEP_Y);
                }
            }
        }
}

// The sweep along the foot: its 6 px track across the glass, and the 672 px beam on each of its rows, cut to the glass,
// one pass every 2.4 s, moving on the beat.
static void test_stage_sweep(void)
{
    working(3, STEPS, 3);
    const ht_run_t *track = find_rect(0, SWEEP_Y, 1920, 6);
    CHECK(track != NULL && track->fg == ht_rgb(SWEEP_TRACK));
    for (uint32_t t = 0; t < 2400; t += 100) {
        const uint32_t now = NOW - NOW % 2400 + t;
        draw_page_at(now);
        const int x = -268 + (int)(t * 3 * 672 / 2400), x0 = x < 0 ? 0 : x, x1 = x + 672 > 1920 ? 1920 : x + 672;
        int rows = 0;
        for (int i = 0; i < s.count; i++) {
            const ht_rect_t b = ht_run_bounds(&s.runs[i]);
            if (!s.runs[i].bitmap.pixels || b.y < SWEEP_Y || b.h != 1) continue;
            CHECK(b.x == x0 && b.x + b.w == x1 && b.y == SWEEP_Y + rows);
            rows++;
        }
        CHECK(rows == (x1 > x0 ? 6 : 0));
        paint();
        if (x0 < 960 && x + 336 > 0 && x + 336 < 1920) CHECK(bright(at(x + 336, SWEEP_Y)) > bright(ht_rgb(SWEEP_TRACK)) * 4);
    }
    // The spinner and the sweep move on the 66 ms beat.
    const uint32_t next = draw_page_at(NOW);
    CHECK(next >= 1 && next <= POD_PH_ANIM_MS - NOW % POD_PH_ANIM_MS);
}

// The spinner turns on the beat: the arc moves.
static void test_stage_spinner_turns(void)
{
    working(2, STEPS, 2);
    ht_run_t before = {0};
    int arcs = 0;
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_kind == POD_ARC && s.runs[i].fg == ht_rgb(LAVENDER)) {
            before = s.runs[i];
            arcs++;
        }
    CHECK(arcs == 1);
    draw_page_at(NOW + POD_PH_ANIM_MS);
    const ht_rect_t was = ht_run_bounds(&before);
    bool moved = false;
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_kind == POD_ARC && s.runs[i].fg == ht_rgb(LAVENDER))
            moved = memcmp(s.runs[i].text, before.text, sizeof before.text) ||
                    !same_rect(ht_run_bounds(&s.runs[i]), was.x, was.y, was.w, was.h);
    CHECK(moved);
}

// A Vietnamese text at least `min` bytes long (and below `cap`).
static void vietnamese(char *out, size_t cap, size_t min)
{
    static const char sentence[] = "Gi\xe1\xbb\x9bi h\xe1\xba\xa1n theo ng\xc6\xb0\xe1\xbb\x9di d\xc3\xb9ng hay theo "
                                   "\xc4\x91\xe1\xbb\x8b" "a ch\xe1\xbb\x89 IP? ";
    out[0] = 0;
    while (strlen(out) < min && strlen(out) + sizeof sentence < cap) strcat(out, sentence);
    CHECK(strlen(out) >= min);
}

// Each text longer than its box stays inside it, cut with an ellipsis.
static void test_page_long_texts(void)
{
    char name[40];
    memset(name, 'W', 39);
    name[39] = 0;

    // A 39-byte name beside the age "59m ago", and a 2 KB recap of many lines.
    fresh();
    pod_agent_t *d = agent(0, "d", "claude", POD_DONE);
    pod_copy_str(d->name, sizeof d->name, name);
    d->has_act = true;
    d->act_ms = NOW - 3540000;
    static char many[POD_RECAP_LINES][64];
    const char *lines[POD_RECAP_LINES];
    int n = 0;
    size_t bytes = 0;
    while (n < POD_RECAP_LINES && bytes + 60 < POD_RECAP_BYTES) {
        vietnamese(many[n], sizeof many[n], 40);
        lines[n] = many[n];
        bytes += strlen(many[n]) + 1;
        n++;
    }
    recap_n(d, n, lines);
    CHECK(bytes > 1900);
    page(d, MAX_STATE_DONE);
    draw_page_at(NOW);
    const ht_run_t *nm = text_run_at_x(&mx_sb_44, NAME_X);
    CHECK(nm != NULL && ends_with_dots(nm->text));
    CHECK(nm->x + nm->w <= check_age("59m ago") - 40);
    const ht_run_t *rows[ROWS + 1];
    CHECK(text_rows(rows, ROWS + 1) == ROWS);

    // A 320-byte Vietnamese question: its rows inside the box, at most six, the last cut or holding the question's end.
    fresh();
    pod_agent_t *q = agent(0, "q", "claude", POD_ASKING);
    char big[1200];
    vietnamese(big, sizeof big, 1100);
    pod_copy_str(q->question, sizeof q->question, big);
    CHECK(strlen(q->question) >= 316);
    page(q, MAX_STATE_NEEDS);
    draw_page_at(NOW);
    const int asked = text_rows(rows, ROWS + 1);
    CHECK(asked >= 3 && asked <= ROWS);
    size_t end = strlen(q->question);
    while (end && q->question[end - 1] == ' ') end--;
    const size_t last = strlen(rows[asked - 1]->text);
    CHECK(ends_with_dots(rows[asked - 1]->text) ||
          (end >= last && !strncmp(q->question + end - last, rows[asked - 1]->text, last)));

    // The widest question the model holds (319 bytes of wide words) fits the six rows whole: no row is cut.
    char wide[400] = "";
    while (strlen(wide) + 5 < sizeof wide - 1) strcat(wide, "WWWW ");
    pod_copy_str(q->question, sizeof q->question, wide);
    draw_page_at(NOW);
    const int wide_rows = text_rows(rows, ROWS + 1);
    CHECK(wide_rows >= 5 && wide_rows <= ROWS);
    for (int k = 0; k < wide_rows; k++) CHECK(!ends_with_dots(rows[k]->text));

    // A 63-byte spinner word, a 511-byte activity, a 159-byte step, the clock at 23h 59m, 32767 steps, a 127-byte notice:
    // each inside the right column.
    fresh();
    pod_agent_t *w = agent(0, "w", "codex", POD_WORKING);
    pod_copy_str(w->name, sizeof w->name, name);
    for (int i = 0; i < 63; i++) w->verb[i] = "Reticulating"[i % 12];
    w->verb[63] = 0;
    pod_copy_str(w->activity, sizeof w->activity, big);
    CHECK(strlen(w->activity) >= 500);
    char step[160] = "Bash " MID " ";
    vietnamese(step + strlen(step), sizeof step - strlen(step), 100);
    memset(step + strlen(step), 'x', 159 - strlen(step));
    step[159] = 0;
    set_steps(w, 6, (const char *const[]){step, step, step, step, step, step});
    w->elapsed_s = 86399;
    w->step_total = 32767;
    page(w, MAX_STATE_WORKING);
    char notice[128];
    memset(notice, 'N', 127);
    notice[127] = 0;
    max_talk_notice(&talk, notice, NOW);
    CHECK(strlen(talk.notice) == 127);
    draw_page_at(NOW);
    for (int i = 0; i < s.count; i++) {
        const ht_run_t *r = &s.runs[i];
        if (r->pro_font == &ROW_TEXT || r->pro_font == &mx_sb_32 || (r->pro_font == &mx_rg_30 && r->y != COUNT_Y))
            CHECK(r->x >= RIGHT_X && r->x + r->w <= PAGE_RIGHT && ends_with_dots(r->text));
        if (r->pro_font && r->x >= RIGHT_X) CHECK(r->x + r->w <= PAGE_RIGHT);
    }
    CHECK(ends_with_dots(check_spinner_word(NULL)->text));
    const ht_run_t *nw = text_run_at_x(&mx_sb_44, NAME_X);
    CHECK(nw != NULL && ends_with_dots(nw->text) && nw->x + nw->w <= RIGHT_X - 40);
    const int clock_end = check_clock("23h 59m");
    const ht_run_t *count = text_at(&mx_rg_30, "32767 steps", clock_end + 32, COUNT_Y);
    CHECK(count != NULL && count->x + count->w <= PAGE_RIGHT);
}

// Review Focus 5: the busiest pages keep within the scene's runs over four seconds of their loops.
static void check_budget(void)
{
    for (uint32_t t = 0; t < 4000; t += 33) {
        hits.n = 0;
        max_view(&s, &sc, NOW + t, &hits);
        if (s.count >= HT_RUNS) fprintf(stderr, "page: %d runs at %u ms\n", s.count, t);
        CHECK(s.count < HT_RUNS);
    }
}

static void test_page_run_budget(void)
{
    char vn[400];
    vietnamese(vn, sizeof vn, 300);

    // An asking Claude (its bubble), six rows of question, the state word, a reason, the Harness icon.
    fresh();
    pod_agent_t *q = agent(0, "q", "claude", POD_ASKING);
    pod_copy_str(q->question, sizeof q->question, vn);
    set_steps(q, 3, STEPS);
    page(q, MAX_STATE_NEEDS);
    sc.app_id = POD_APP_HARNESS;
    sc.why = WAIT_WHY;
    check_budget();

    // Codex and Claude's builder at work: the live step, the clock at 23h 59m and the count, a notice, the sweep.
    for (int k = 0; k < 2; k++) {
    fresh();
    pod_agent_t *w = agent(0, "w", k ? "claude" : "codex", POD_WORKING);
    w->work_alt = k;
    w->step_total = 999;
    pod_copy_str(w->verb, sizeof w->verb, "Reticulating");
    pod_copy_str(w->activity, sizeof w->activity, vn);
    set_steps(w, 3, STEPS);
    w->elapsed_s = 86399;
    page(w, MAX_STATE_WORKING);
    max_talk_notice(&talk, "Can't talk right now", NOW);
    check_budget();
    }
}

static void test_page_redraw(void)
{
    // A working clock 990 ms into its second: the clock, the pet's beat or the spinner's and the sweep's, whichever comes
    // first.
    fresh();
    pod_agent_t *w = agent(0, "w", "claude", POD_WORKING);
    w->elapsed_s = 222;
    w->event_ms = NOW - 990;
    page(w, MAX_STATE_WORKING);
    const uint32_t next = draw_page_at(NOW);
    CHECK(next == min_u32(min_u32(10, pod_pet_next_beat_ms("claude", POD_SCENE_WORK, NOW, 0)),
                          POD_PH_ANIM_MS - NOW % POD_PH_ANIM_MS));
    CHECK(next >= 1 && next <= 10);

    // No pets (Cursor has a logo): nothing moves, but a notice's end and a Done page's age.
    fresh();
    agent(0, "c", "cursor", POD_IDLE);
    page(&m.agents[0], MAX_STATE_RESTING);
    CHECK(draw_page_at(NOW) == UINT32_MAX);
    max_talk_notice(&talk, "Voice failed", NOW - 1000);
    CHECK(draw_page_at(NOW) == 2000);
    CHECK(draw_page_at(NOW + 2000) == UINT32_MAX);

    pod_agent_t *d = agent(0, "d", "cursor", POD_DONE);
    d->has_act = true;
    d->act_ms = NOW - 59000;
    page(d, MAX_STATE_DONE);
    CHECK(draw_page_at(NOW) == 1000);
}

// ---- Talk -----------------------------------------------------------------------------------------------------------

#define VOICE 0x00FF2F
#define BOX_FILL 0x061A0B
#define BOX_BORDER 0x0E4A1C
#define CARD 0x1C1E26
#define RIM 0x3D3F47

// Talk for `a`, through max_talk's own rules: started and begun, the mic opened at `mic`.
static void listen_from(const pod_agent_t *a, uint32_t mic)
{
    memset(&talk, 0, sizeof talk);
    CHECK(max_talk_start(&talk, a, false, mic - 50) == MAX_TALK_DO_BEGIN);
    max_talk_begun(&talk, true, mic - 50);
    const max_voice_t v = {.open = true};
    max_talk_tick(&talk, &v, mic);
    CHECK(talk.phase == MAX_TALK_LISTENING);
}

// The least envelope at `level` (max_talk_level_of): 64 x 2^(level/2), rounded up; 0 for level 0.
static uint32_t at_level(unsigned level)
{
    static const uint32_t start[] = {0,    91,   128,  182,  256,  363,  512,  725,
                                     1024, 1449, 2048, 2897, 4096, 5793, 8192, 11586};
    return start[level];
}

// One wave sample, speech heard.
static void push(uint32_t envelope, uint32_t now)
{
    const max_voice_t v = {.open = true, .heard = true, .envelope = envelope};
    CHECK(max_talk_tick(&talk, &v, now) == MAX_TALK_DO_NOTHING);
}

// The Talk screen: no cells, the frame read from `talk` alone.
static void talk_screen(void)
{
    memset(&sc, 0, sizeof sc);
    sc.kind = MAX_SCREEN_TALK;
    sc.model = &m;
    sc.app_id = "orca";
    sc.app_name = "Orca";
    sc.talk = &talk;
}

// Bar k (0..39, the newest on the right): 12 px wide on a 17.5 px pitch from x 760, 16 px tall at level 0 and 200 at
// level 15 in even steps (16 + 184 x level / 15), centred on y 322, voice green, radius 3.
static void check_bar(int k, unsigned level)
{
    const int h = 16 + 184 * (int)level / 15;
    const ht_run_t *r = find_rect(760 + k * 35 / 2, 322 - h / 2, 12, h);
    if (!r) fprintf(stderr, "bar %d: no %d px rect\n", k, h);
    CHECK(r != NULL && r->radius == 3 && r->fg == ht_rgb(VOICE));
}

// The ✕: a 96 px disc, its 2 px rim, and two 4 px ink strokes crossing on its centre with round caps.
static void check_close(void)
{
    const ht_run_t *rim = find_rect(1800, 24, 96, 96), *card = find_rect(1802, 26, 92, 92);
    CHECK(rim != NULL && rim->radius == 48 && rim->fg == ht_rgb(RIM));
    CHECK(card != NULL && card->radius == 46 && card->fg == ht_rgb(CARD));
    static const int a[][2] = {{1838, 62}, {1858, 82}}, b[][2] = {{1858, 62}, {1838, 82}};
    check_stroke(a, 2, INK, NULL, 0);
    check_stroke(b, 2, INK, NULL, 0);
    // Between the arms, and past an end beyond its cap: the card.
    CHECK(at(1848, 62) == ht_rgb(CARD) && at(1848, 82) == ht_rgb(CARD) && at(1838, 72) == ht_rgb(CARD));
    CHECK(at(1835, 59) == ht_rgb(CARD));
    CHECK(at(1801, 72) == ht_rgb(RIM) && at(1803, 72) == ht_rgb(CARD));
}

// The card's ✕ (#5458), 70 % of Talk's: a 68 px disc at (1834, 22), its 2 px rim, two 3 px strokes 14 px long crossing
// on its centre (1868, 56); none of Talk's 96 px ✕.
static void check_card_close(void)
{
    const ht_run_t *rim = find_rect(1834, 22, 68, 68), *card = find_rect(1836, 24, 64, 64);
    CHECK(rim != NULL && rim->radius == 34 && rim->fg == ht_rgb(RIM));
    CHECK(card != NULL && card->radius == 32 && card->fg == ht_rgb(CARD));
    CHECK(find_rect(1800, 24, 96, 96) == NULL);
    static const int a[][2] = {{1861, 49}, {1875, 63}}, b[][2] = {{1875, 49}, {1861, 63}};
    check_stroke(a, 2, INK, NULL, 0);
    check_stroke(b, 2, INK, NULL, 0);
    CHECK(at(1868, 49) == ht_rgb(CARD) && at(1868, 63) == ht_rgb(CARD) && at(1861, 56) == ht_rgb(CARD));
    CHECK(at(1835, 56) == ht_rgb(RIM) && at(1837, 56) == ht_rgb(CARD));
}

// What every Talk frame holds: the rail, the pet in `scene` over x 0..420 with its feet on y 400, the name, the box, the
// dot, the state word, the clock and the ✕.
static void check_talk_frame(const char *engine, pod_scene_t scene, const char *name, const char *word, const char *clock)
{
    const ht_run_t *rail = find_rect(0, 0, 1920, 8);
    CHECK(rail != NULL && rail->fg == ht_rgb(VOICE));

    CHECK(runs_in(0, 8, 420, 480) >= (int)pod_pet_runs(engine, scene));
    bool feet = false;
    for (int y = 8; y < 480; y++)
        for (int x = 0; x < 420; x++) {
            if (at(x, y) == ht_rgb(0x000000)) continue;
            CHECK(y < 402);
            if (y >= 380) feet = true;
        }
    CHECK(feet);

    const ht_run_t *n = text_at(&mx_sb_44, name, 420, 36);
    CHECK(n != NULL && n->fg == ht_rgb(INK) && n->w <= 900);

    const ht_run_t *border = find_rect(420, 176, 1350, 272), *fill = find_rect(422, 178, 1346, 268);
    CHECK(border != NULL && border->radius == 28 && border->fg == ht_rgb(BOX_BORDER));
    CHECK(fill != NULL && fill->radius == 26 && fill->fg == ht_rgb(BOX_FILL));
    CHECK(index_of(border) < index_of(fill));
    CHECK(at(420, 312) == ht_rgb(BOX_BORDER) && at(421, 312) == ht_rgb(BOX_BORDER) && at(422, 312) == ht_rgb(BOX_FILL));

    const ht_run_t *dot = find_rect(460, 226, 20, 20);
    CHECK(dot != NULL && dot->radius == 10 && dot->fg == ht_rgb(VOICE));
    const ht_run_t *w = text_at(&mx_sb_36, word, 496, 214);
    CHECK(w != NULL && w->fg == ht_rgb(VOICE));
    check_tabular(&mx_sb_80, clock, 460, 290);
    check_close();
}

// The hits, CLOSE first: both carry the talk's agent, and nothing swipes.
static void check_talk_hits(const char *id)
{
    CHECK(hits.n == 2);
    const max_hit_t *c = &hits.hit[0], *t = &hits.hit[1];
    CHECK(c->kind == MAX_HIT_CLOSE && c->x == 1784 && c->y == 0 && c->w == 136 && c->h == 144 && !strcmp(c->agent, id));
    CHECK(t->kind == MAX_HIT_SEND && t->x == 0 && t->y == 0 && t->w == 1920 && t->h == 480 && !strcmp(t->agent, id));
    CHECK(max_view_hit(&hits, 1850, 50)->kind == MAX_HIT_CLOSE);
    CHECK(max_view_hit(&hits, 900, 300)->kind == MAX_HIT_SEND);
    CHECK(max_view_hit(&hits, 1850, 200)->kind == MAX_HIT_SEND);
    CHECK(hits.band_x0 == 0 && hits.band_x1 == 0);
}

static void test_talk_listening(void)
{
    fresh();
    const pod_agent_t *a = agent(0, "auth-refactor", "claude", POD_WORKING);
    const uint32_t mic = NOW - 7000;
    listen_from(a, mic);
    for (unsigned l = 0; l < MAX_TALK_LEVELS; l++) push(at_level(l), mic + 100 * (l + 1));
    talk_screen();
    const uint32_t next = draw_page_at(NOW);

    // Every one of the 16 levels, the newest on the right.
    check_talk_frame("claude", POD_SCENE_LISTEN, "auth-refactor", "Listening", "0:07");
    for (int k = 0; k < 40; k++) check_bar(k, k >= 24 ? (unsigned)(k - 24) : 0);
    const ht_run_t *send = text_at(&mx_sb_34, "Tap to send", 1500, 290);
    CHECK(send != NULL && send->fg == ht_rgb(VOICE) && send->x + send->w <= 1770);
    check_talk_hits("auth-refactor");
    CHECK(next >= 1 && next <= 100);
    // With no pet, the wave alone: its next sample, 100 ms after the last.
    pod_copy_str(talk.engine, sizeof talk.engine, "cursor");
    push(at_level(1), NOW);
    CHECK(talk.wave_ms == NOW);
    CHECK(draw_page_at(NOW) == 100);
    // Woken 60 ms after a sample (a pet's beat, a feed notice): the next is 40 ms away, not 100.
    CHECK(draw_page_at(NOW + 60) == 40);
    // Late past a sample's time: 1 ms, at least.
    CHECK(draw_page_at(NOW + 340) == 1);
    // The pet's waves keep the 66 ms Pets beat, on it (the Pro's listening alone redraws every 33 ms, #5086: a Max frame costs
    // up to ~50 ms): the wake is that beat or the wave's next sample (the pet-less draw's), whichever comes first.
    for (uint32_t t = NOW; t < NOW + 400; t += 7) {
        pod_copy_str(talk.engine, sizeof talk.engine, "cursor");
        const uint32_t wave = draw_page_at(t), beat = POD_PH_ANIM_MS - t % POD_PH_ANIM_MS;
        pod_copy_str(talk.engine, sizeof talk.engine, "claude");
        CHECK(draw_page_at(t) == (beat < wave ? beat : wave));
    }
}

static void test_talk_sending(void)
{
    fresh();
    const pod_agent_t *a = agent(0, "auth-refactor", "claude", POD_WORKING);
    const uint32_t mic = NOW - 20000;
    listen_from(a, mic);
    for (unsigned l = 0; l < MAX_TALK_LEVELS; l++) push(at_level(l), mic + 100 * (l + 1));
    CHECK(max_talk_tap(&talk, false, false, mic + 7400) == MAX_TALK_DO_SEND);
    talk_screen();
    const uint32_t next = draw_page_at(NOW);

    check_talk_frame("claude", POD_SCENE_SEND, "auth-refactor", "Sending", "0:07");
    CHECK(text_run(&mx_sb_36, "Listening") == NULL);
    for (int k = 0; k < 40; k++) check_bar(k, 0);
    CHECK(text_run(&mx_sb_34, "Tap to send") == NULL);
    check_talk_hits("auth-refactor");
    // Only the pet's frames move: Claude's SEND beat, and nothing for an engine with no pet (Cursor's logo is still).
    CHECK(next == pod_pet_next_beat_ms("claude", POD_SCENE_SEND, NOW, 0));
    pod_copy_str(talk.engine, sizeof talk.engine, "cursor");
    CHECK(pod_pet_ink_h("cursor", POD_SCENE_SEND, 150, 16) == 0);
    CHECK(draw_page_at(NOW) > 100);
}

// Before the mic opens, Talk draws as listening: the clock at 0:00 and a flat wave.
static void test_talk_starting(void)
{
    fresh();
    const pod_agent_t *a = agent(0, "auth-refactor", "claude", POD_WORKING);
    memset(&talk, 0, sizeof talk);
    CHECK(max_talk_start(&talk, a, false, NOW) == MAX_TALK_DO_BEGIN);
    max_talk_begun(&talk, true, NOW);
    CHECK(talk.phase == MAX_TALK_STARTING);
    talk_screen();
    const uint32_t next = draw_page_at(NOW + 400);
    check_talk_frame("claude", POD_SCENE_LISTEN, "auth-refactor", "Listening", "0:00");
    for (int k = 0; k < 40; k++) check_bar(k, 0);
    CHECK(text_at(&mx_sb_34, "Tap to send", 1500, 290) != NULL);
    check_talk_hits("auth-refactor");
    CHECK(next >= 1 && next <= 100);
}

// The agent left the list mid-talk: Talk draws the name copied at the start.
static void test_talk_agent_gone(void)
{
    fresh();
    pod_agent_t *a = agent(0, "fix-login", "codex", POD_WORKING);
    pod_copy_str(a->name, sizeof a->name, "Fix the login");
    listen_from(a, NOW - 3000);
    fresh();
    talk_screen();
    CHECK(sc.cells == 0 && sc.cell[0] == NULL && m.agent_count == 0);
    draw_page_at(NOW);
    check_talk_frame("codex", POD_SCENE_LISTEN, "Fix the login", "Listening", "0:03");
    check_talk_hits("fix-login");
}

static void test_talk_cap_clock(void)
{
    fresh();
    listen_from(agent(0, "a", "claude", POD_WORKING), NOW - 700000);
    talk_screen();
    draw_page_at(NOW);
    check_talk_frame("claude", POD_SCENE_LISTEN, "a", "Listening", "10:00");
}

// Review Focus 5: 40 bars at the top level, Codex's tall pet and the clock at 10:00 keep within the scene's runs.
static void test_talk_run_budget(void)
{
    fresh();
    CHECK(pod_pet_ink_h("codex", POD_SCENE_LISTEN, 150, 16) > 0);
    const uint32_t mic = NOW - 700000;
    listen_from(agent(0, "a", "codex", POD_WORKING), mic);
    for (int i = 0; i < 40; i++) push(65535, mic + 100 * (uint32_t)(i + 1));
    talk_screen();
    check_budget();
    draw_page_at(NOW);
    for (int k = 0; k < 40; k++) check_bar(k, 15);
    check_tabular(&mx_sb_80, "10:00", 460, 290);
}

// A hit holds its own copy of the id; its box is half open.
static void test_hit(void)
{
    max_hits_t h = {.n = 0};
    CHECK(max_view_hit(&h, 300, 240) == NULL);
    h.hit[0] = (max_hit_t){.x = 280, .y = 0, .w = 480, .h = 480};
    strcpy(h.hit[0].agent, "a1");
    h.n = 1;
    CHECK(max_view_hit(&h, 300, 240) == &h.hit[0] && !strcmp(max_view_hit(&h, 300, 240)->agent, "a1"));
    CHECK(!strcmp(max_view_hit(&h, 280, 0)->agent, "a1"));
    CHECK(!strcmp(max_view_hit(&h, 759, 479)->agent, "a1"));
    CHECK(max_view_hit(&h, 279, 240) == NULL);
    CHECK(max_view_hit(&h, 760, 240) == NULL);
    CHECK(max_view_hit(&h, 300, 480) == NULL);
}

// #4912: the Max's glass is black, so Codex draws its black twin there (no warm rim): the twin's palette in every cell, relax (re-baked over black in
// place, no twin) on a done agent's page, and never a warm small-pet, work or ask frame.
static bool codex_twin_palette(const uint16_t *p)
{
    return p == pod_codex_pet_black.cells[0].palette || p == pod_codex_pet_black.working_scene->frames[0].palette ||
           p == pod_codex_ask_black.frames[0].palette;
}
static int codex_warm_cells(void)
{
    int n = 0;
    for (int i = 0; i < s.count; i++) {
        if (s.runs[i].pro_kind != POD_CELL) continue;
        const uint16_t *p = ((const ht_cell_frame_t *)s.runs[i].bitmap.asset)->palette;
        n += p == pod_codex_pet.cells[0].palette || p == pod_codex_pet.working_scene->frames[0].palette || p == pod_codex_ask.frames[0].palette;
    }
    return n;
}
static void test_codex_black_twin(void)
{
    fresh();
    pod_agent_t *q = agent(0, "rate-limiter", "codex", POD_ASKING);
    pod_copy_str(q->question, sizeof q->question, "Limit by user or by IP?");
    pod_agent_t *w = agent(1, "migrate-db", "codex", POD_WORKING);
    pod_copy_str(w->verb, sizeof w->verb, "Editing");
    agent(2, "docs-pass", "codex", POD_IDLE);
    overview_page(3, (const max_state_t[]){MAX_STATE_NEEDS, MAX_STATE_WORKING, MAX_STATE_RESTING});
    draw_overview();
    for (int c = 0; c < 3; c++) {
        unsigned pets = 0;
        for (int i = 0; i < s.count; i++) {
            const ht_run_t *r = &s.runs[i];
            if (r->pro_kind != POD_CELL || r->bitmap.asset == &pod_ask_bubble || r->x < CELL_X[c] || r->x >= CELL_X[c] + CELL_W) continue;
            CHECK(codex_twin_palette(((const ht_cell_frame_t *)r->bitmap.asset)->palette));
            pets++;
        }
        CHECK(pets >= 1);
    }
    CHECK(codex_warm_cells() == 0);

    fresh();
    pod_agent_t *d = agent(0, "rate-limiter", "codex", POD_DONE);
    recap(d, "Limited by user.", "Second line.");
    page(d, MAX_STATE_DONE);
    const ht_pet_scene_t *relax = pod_codex_pet.relaxing_scene;
    for (uint32_t t = NOW; t < NOW + 3000; t += 333) {
        draw_page_at(t);
        unsigned in_relax = 0;
        for (int i = 0; i < s.count; i++)
            for (unsigned k = 0; k < relax->steps; k++) in_relax += s.runs[i].bitmap.asset == &relax->frames[relax->loop[k]];
        CHECK(in_relax >= 1 && codex_warm_cells() == 0);
    }
    for (int k = 0; k < 2; k++) {   // the page's own pet, asking and working
        pod_agent_t *a = agent(0, "rate-limiter", "codex", k ? POD_WORKING : POD_ASKING);
        if (!k) pod_copy_str(a->question, sizeof a->question, "Limit by user or by IP?");
        page(a, k ? MAX_STATE_WORKING : MAX_STATE_NEEDS);
        draw_page_at(NOW);
        CHECK(codex_warm_cells() == 0);
        int twin = 0;
        for (int i = 0; i < s.count; i++)
            twin += s.runs[i].pro_kind == POD_CELL && codex_twin_palette(((const ht_cell_frame_t *)s.runs[i].bitmap.asset)->palette);
        CHECK(twin >= 1);
    }
}

// ---- the Needs you card (spec Part (b); v5's needs, choices and permission frames) ---------------------------------

// Diego's edits (#5458): Reply and Clarify in the right column under the ✕, the ✕ at 70 %, its touch box ending 24 px
// above Reply's; the app on the name's line; the letter from y 120, a line longer, to x 1410.
#define BTN_X 1450
#define BTN_W 440
#define REPLY_TOP 136
#define REPLY_ALONE_TOP 208
#define CLARIFY_TOP 280
#define ASIDE_X 1792
#define ASIDE_H 112
#define OPEN_TOP 110
// #5480, Diego's pick: seven lines of Regular 36 in 48 px rows from y 120 (six under the daemon's line), run to x 1476,
// 40 px before the buttons drawn 70 % of #5464's, 308 x 84 with SemiBold 28 labels, centred in their unchanged 440 x 120
// touch boxes.
#define L_TOP 120
#define PITCH 48
#define L_WIN 336
#define L_WIN_LINE 288
#define L_W 1136    // to x 1476, 40 px before the drawn buttons
#define COL_X (BTN_X + (BTN_W - BTN_DRAWN_W) / 2)   // the drawn buttons' column, where Answer in, Tap to open and k/N centre
#define COL_W BTN_DRAWN_W
#define L_FONT mx_rg_36
#define BTN_DRAWN_W 308
#define BTN_DRAWN_H 84
#define BTN_R 20
#define BTN_FONT mx_sb_28
// Each case is named after test_ph_need.c's, at the Max's coordinates.

#define WORDS 0xEFE7DE
#define REPLY_FILL 0x0B2410
#define GROUND 0x000000
#define TAP "Tap to open"
static ht_need_t R[HT_NEEDS_MAX];
static const char *const LONG_TEXT =
    "Before I migrate the billing tables I need to know whether the old invoices should keep their original currency or "
    "move to the new one with the rest. The migration touches every row written since March and it cannot be undone "
    "without the nightly backup, so I would rather ask first than guess and redo it all. The reports team reads those "
    "totals every Monday, and a mixed table would show them two currencies side by side. The finance export runs at six "
    "and reads the same rows, so a half-done migration would also leave tomorrow's export in two currencies, which the "
    "auditors flagged last quarter. I can run it tonight after the export, or tomorrow morning before it, whichever you "
    "prefer, and I will post the row counts before and after so the change can be checked. Tell me which and I go on.";

static ht_need_t row_of(const char *id, const char *agent_id, const char *name, const char *engine, uint8_t act,
                        uint8_t kind, const char *where, const char *text)
{
    ht_need_t r;
    memset(&r, 0, sizeof r);
    pod_copy_str(r.id, sizeof r.id, id);
    pod_copy_str(r.agent, sizeof r.agent, agent_id);
    pod_copy_str(r.name, sizeof r.name, name);
    pod_copy_str(r.engine, sizeof r.engine, engine);
    pod_copy_str(r.where, sizeof r.where, where);
    pod_copy_str(r.text, sizeof r.text, text);
    r.act = act;
    r.kind = kind;
    return r;
}

// The card over a model holding R[0..count) with `total`, its page R[index], linked, with no Talk notice. The model is
// built by hand (the view reads it and never the feed); the agents it holds are the test's, set before.
static void card_screen(int count, int index)
{
    pod_model_needs_on(&m, false, false);   // a fresh list: no send, Again, line or text left from the last check
    pod_model_needs_on(&m, true, true);
    pod_model_needs(&m, R, count, 1000);
    CHECK(ht_needs_open(&m.needs, R[index].id, false, 1000) && m.needs.index == index);
    pod_model_link(&m, true);
    memset(&sc, 0, sizeof sc);
    memset(&talk, 0, sizeof talk);
    sc.kind = MAX_SCREEN_CARD;
    sc.model = &m;
    sc.talk = &talk;
}

// The page's whole text landed in its slot.
static void land(const char *id, const char *text)
{
    char ask[2][16];
    CHECK(ht_need_texts_sync(&m.texts, &m.needs, true, 2000, ask) >= 1);
    CHECK(ht_need_texts_land(&m.texts, id, text) != NULL);
}

static uint32_t draw_card(uint32_t now)
{
    hits.n = MAX_VIEW_HITS;   // stale hits from a frame before: the view replaces them
    hits.kind = MAX_SCREEN_TALK;
    hits.letter_lines = -1;
    const uint32_t next = max_view(&s, &sc, now, &hits);
    paint();
    return next;
}

static void check_card_hit(int i, max_hit_kind_t kind, int x, int y, int w, int h, const char *id)
{
    CHECK(i < hits.n);
    const max_hit_t *t = &hits.hit[i];
    CHECK(t->kind == kind && t->x == x && t->y == y && t->w == w && t->h == h && !strcmp(t->agent, id));
}

// The letter's lines sit in PITCH px rows, the face's cell centred in one.
static int lead(void) { return (PITCH - L_FONT.height) / 2; }

// rgb at 40 % over the ground: a dimmed button (ph_need.c's DIM_PCT).
static unsigned dim40(unsigned rgb)
{
    unsigned r = 0;
    for (int sh = 0; sh <= 16; sh += 8) r |= (((rgb >> sh) & 0xff) * 40 / 100) << sh;
    return r;
}

// The button drawn in the touch box at y, 70 % of it in its middle (#5480), or NULL.
static const ht_run_t *drawn_button(int y)
{
    return find_rect(BTN_X + (BTN_W - BTN_DRAWN_W) / 2, y + (120 - BTN_DRAWN_H) / 2, BTN_DRAWN_W, BTN_DRAWN_H);
}

// A 440 x 120 button at (BTN_X, y), radius 28: its rim, its fill inset by `edge`, and `label` in SemiBold 34 centred in
// it, after the mic glyph (30 px, then 14) when `mic`. Off: every colour at 40 % over the ground.
static void check_button(int y, unsigned rim, unsigned fill, int edge, unsigned ink, const char *label, bool mic, bool on)
{
    if (!on) {
        rim = dim40(rim);
        fill = dim40(fill);
        ink = dim40(ink);
    }
    // Drawn 70 % of #5464's, centred in the touch box (BTN_X, y, BTN_W, 120), which keeps its size (#5480).
    const int dx = BTN_X + (BTN_W - BTN_DRAWN_W) / 2, dy = y + (120 - BTN_DRAWN_H) / 2;
    const ht_run_t *r = find_rect(dx, dy, BTN_DRAWN_W, BTN_DRAWN_H);
    const ht_run_t *f = find_rect(dx + edge, dy + edge, BTN_DRAWN_W - 2 * edge, BTN_DRAWN_H - 2 * edge);
    CHECK(r != NULL && r->radius == BTN_R && r->fg == ht_rgb(rim));
    CHECK(f != NULL && f->radius == BTN_R - edge && f->fg == ht_rgb(fill));
    CHECK(index_of(r) < index_of(f));
    CHECK(find_rect(BTN_X, y, BTN_W, 120) == NULL);
    const int tw = ht_pro_width(&BTN_FONT, label), x = BTN_X + (BTN_W - (mic ? 44 : 0) - tw) / 2;
    const ht_run_t *t = text_at(&BTN_FONT, label, x + (mic ? 44 : 0), y + (120 - BTN_FONT.height) / 2);
    CHECK(t != NULL && t->fg == ht_rgb(ink) && t->w == tw);
    if (!mic) return;
    // M2's mic, centred on the button's height.
    const ht_run_t *capsule = find_rect(x + 9, y + 42 + 2, 12, 20), *stand = find_rect(x + 14, y + 42 + 28, 3, 6);
    CHECK(capsule != NULL && capsule->radius == 6 && capsule->fg == ht_rgb(ink));
    CHECK(stand != NULL && stand->fg == ht_rgb(ink));
}

static void check_no_buttons(void)
{
    CHECK(drawn_button(REPLY_TOP) == NULL && drawn_button(REPLY_ALONE_TOP) == NULL && drawn_button(CLARIFY_TOP) == NULL);
    static const char *const labels[] = {"Reply", "Again", "Clarify", "Sending"};
    for (int i = 0; i < 4; i++) CHECK(text_run(&BTN_FONT, labels[i]) == NULL);
    for (int i = 0; i < hits.n; i++)
        CHECK(hits.hit[i].kind != MAX_HIT_NEED_REPLY && hits.hit[i].kind != MAX_HIT_NEED_CLARIFY);
}

// The text run in `font` centred in the drawn buttons' column (COL_X..COL_X + COL_W) at y, or NULL.
static const ht_run_t *right_column(const ht_pro_font_t *font, const char *text, int y)
{
    const int w = ht_pro_width(font, text);
    return text_at(font, text, COL_X + (COL_W - (w < COL_W ? w : COL_W)) / 2, y);
}

// The letter's runs, in drawing order: Regular 36 at the letter's x.
static int letter_runs(const ht_run_t *out[], int max)
{
    const ht_run_t *all[24];
    const int n = runs_of(&L_FONT, all, 24);
    int k = 0;
    for (int i = 0; i < n && k < max; i++)
        if (all[i]->x == 340) out[k++] = all[i];
    return k;
}

// The fade whose solid edge is at the top (true) or the bottom, or NULL.
static const ht_run_t *fade_run(bool solid_top)
{
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_kind == POD_FADE && (bool)s.runs[i].text[0] == solid_top) return &s.runs[i];
    return NULL;
}

// The two buttons' row, a question on one line, one row: no k/N.
static void two_buttons_row(void)
{
    R[0] = row_of("n1", "a1", "fix-login", "claude", HT_NEED_VOICE | HT_NEED_CLARIFY, HT_NEED_CARD, "Orca",
                  "Keep the Safari 15 cookie fallback, or delete it?");
}

static void test_card_two_buttons(void)
{
    fresh();
    two_buttons_row();
    card_screen(1, 0);
    draw_card(NOW);
    CHECK(s.background == ht_rgb(GROUND));

    check_button(REPLY_TOP, VOICE, REPLY_FILL, 3, VOICE, "Reply", true, true);
    check_button(CLARIFY_TOP, RIM, CARD, 2, INK, "Clarify", false, true);
    check_card_close();

    // The hits, in order: ✕, Reply, Clarify, then the text.
    CHECK(hits.n == 4);
    check_card_hit(0, MAX_HIT_NEED_ASIDE, ASIDE_X, 0, 1920 - ASIDE_X, ASIDE_H, "n1");
    check_card_hit(1, MAX_HIT_NEED_REPLY, BTN_X, REPLY_TOP, BTN_W, 120, "n1");
    check_card_hit(2, MAX_HIT_NEED_CLARIFY, BTN_X, CLARIFY_TOP, BTN_W, 120, "n1");
    check_card_hit(3, MAX_HIT_NEED_OPEN, 330, OPEN_TOP, 1090, 370, "n1");
    CHECK(max_view_hit(&hits, 1850, 50)->kind == MAX_HIT_NEED_ASIDE);
    CHECK(max_view_hit(&hits, 1500, 200)->kind == MAX_HIT_NEED_REPLY);
    CHECK(max_view_hit(&hits, 1500, 350)->kind == MAX_HIT_NEED_CLARIFY);
    CHECK(max_view_hit(&hits, 600, 300)->kind == MAX_HIT_NEED_OPEN);
    CHECK(max_view_hit(&hits, 1430, 300) == NULL);
    // Under the letter's last row, to the glass's foot, a tap and a drag still take the letter (#5480).
    CHECK(max_view_hit(&hits, 600, 460)->kind == MAX_HIT_NEED_OPEN && max_view_hit(&hits, 600, 479)->kind == MAX_HIT_NEED_OPEN);
    CHECK(max_view_hit(&hits, 1500, 440) == NULL);
    CHECK(hits.kind == MAX_SCREEN_CARD && hits.band_x0 == 0 && hits.band_x1 == 1920);
    CHECK(hits.letter_lines == 1);

    // No k/N for one row.
    for (int i = 0; i < s.count; i++) CHECK(s.runs[i].pro_font != &mx_sb_30);

    // The name, the app after it on its line at its size (no icon: a1 is not held), and the letter from y 120.
    const ht_run_t *name = text_at(&mx_sb_44, "fix-login", 340, 40);
    CHECK(name != NULL && name->fg == ht_rgb(INK));
    const ht_run_t *app = text_at(&mx_sb_44, "Orca", 340 + name->w + 24, 40);
    CHECK(app != NULL && app->fg == ht_rgb(DIM));
    const ht_run_t *q = text_at(&L_FONT, R[0].text, 340, L_TOP + lead());
    CHECK(q != NULL && q->fg == ht_rgb(WORDS));

    // The pet, asking: its 224 px square centred on x 168, its feet on y 360.
    CHECK(runs_in(0, 8, 330, 480) >= (int)pod_pet_runs("claude", POD_SCENE_ASK));
    int left = 480, right = 0, low = 0;
    for (int y = 0; y < 480; y++)
        for (int x = 0; x < 330; x++) {
            if (at(x, y) == ht_rgb(GROUND)) continue;
            if (x < left) left = x;
            if (x > right) right = x;
            if (y > low) low = y;
        }
    CHECK(low >= 340 && low < 362);
    CHECK(left >= 168 - 112 && right < 168 + 112);

    // Every other screen says what it is, with no letter.
    fresh();
    overview_page(1, (const max_state_t[]){MAX_STATE_RESTING});
    agent(0, "r", "claude", POD_IDLE);
    hits.kind = MAX_SCREEN_CARD;
    hits.letter_lines = 5;
    draw_overview();
    CHECK(hits.kind == MAX_SCREEN_OVERVIEW && hits.letter_lines == 0);
}

// A near miss never hits ✕ (#5458): its touch box, x 1792..1919 × y 0..111, ends 24 px above Reply's (y 136) and
// takes in no button; the box keeps the old 96 px ✕'s height and more, though the disc is 68 px. Each edge tap lands
// on its side of the line, and the 24 px between ✕ and Reply, and between Reply and Clarify, take no tap at all.
static void test_card_close_near_miss(void)
{
    fresh();
    two_buttons_row();
    card_screen(1, 0);
    draw_card(NOW);
    CHECK(ASIDE_H >= 96 && 1920 - ASIDE_X >= 96);
    // ✕'s edges, in and out.
    CHECK(max_view_hit(&hits, 1792, 0)->kind == MAX_HIT_NEED_ASIDE && max_view_hit(&hits, 1919, 111)->kind == MAX_HIT_NEED_ASIDE);
    CHECK(max_view_hit(&hits, 1792, 111)->kind == MAX_HIT_NEED_ASIDE);
    CHECK(max_view_hit(&hits, 1791, 50) == NULL);
    // Between ✕ and Reply: nothing, at every x either covers.
    for (int x = BTN_X; x < 1920; x += 8)
        for (int y = ASIDE_H; y < REPLY_TOP; y++) CHECK(max_view_hit(&hits, x, y) == NULL);
    CHECK(REPLY_TOP - ASIDE_H == 24);
    // Reply's top and right edges, Clarify's top: each its own button, never ✕.
    CHECK(max_view_hit(&hits, 1850, REPLY_TOP)->kind == MAX_HIT_NEED_REPLY);
    CHECK(max_view_hit(&hits, BTN_X + BTN_W - 1, REPLY_TOP)->kind == MAX_HIT_NEED_REPLY);
    CHECK(max_view_hit(&hits, BTN_X + BTN_W, REPLY_TOP + 60) == NULL);
    CHECK(max_view_hit(&hits, BTN_X, REPLY_TOP + 119)->kind == MAX_HIT_NEED_REPLY);
    for (int y = REPLY_TOP + 120; y < CLARIFY_TOP; y++) CHECK(max_view_hit(&hits, 1600, y) == NULL);
    CHECK(max_view_hit(&hits, 1600, CLARIFY_TOP)->kind == MAX_HIT_NEED_CLARIFY);
    // The text's right edge, short of the buttons.
    CHECK(max_view_hit(&hits, 1419, 300)->kind == MAX_HIT_NEED_OPEN && max_view_hit(&hits, BTN_X - 1, 200) == NULL);
    // With no buttons the whole card opens the app, still short of ✕.
    fresh();
    R[0] = row_of("n3", "a1", "fix-login", "claude", 0, HT_NEED_CARD, "Orca", "Proceed?");
    card_screen(1, 0);
    draw_card(NOW);
    // The column under ✕ opens it too, where a long `Answer in <app>` ends: from y 136, 24 px under ✕'s box.
    CHECK(max_view_hit(&hits, 1779, 200)->kind == MAX_HIT_NEED_OPEN && max_view_hit(&hits, 1780, 200)->kind == MAX_HIT_NEED_OPEN);
    CHECK(max_view_hit(&hits, 1919, 230)->kind == MAX_HIT_NEED_OPEN && max_view_hit(&hits, 1919, 439)->kind == MAX_HIT_NEED_OPEN);
    CHECK(max_view_hit(&hits, 1792, 111)->kind == MAX_HIT_NEED_ASIDE);
    for (int x = 1780; x < 1920; x += 4)
        for (int y = ASIDE_H; y < 136; y++) CHECK(max_view_hit(&hits, x, y) == NULL);
    CHECK(max_view_hit(&hits, 1850, 136)->kind == MAX_HIT_NEED_OPEN);

    // A sideways swipe anywhere on the card turns k/N: on Reply's and Clarify's right ends under ✕ too.
    two_buttons_row();
    card_screen(1, 0);
    draw_card(NOW);
    CHECK(hits.band_x0 == 0 && hits.band_x1 == 1920);
    static const int from[][2] = {{1850, 200}, {1880, 340}, {1600, 200}, {600, 300}};
    for (int i = 0; i < 4; i++) {
        const max_touch_t t = max_view_touch(&hits, from[i][0], from[i][1]);
        CHECK(t.band_x0 <= from[i][0] && from[i][0] < t.band_x1);
    }
}

static void test_card_reply_alone(void)
{
    fresh();
    R[0] = row_of("n2", "a2", "rate-limiter", "codex", HT_NEED_VOICE, HT_NEED_CARD, "Orca", "Limit by user or by IP?");
    card_screen(1, 0);
    draw_card(NOW);
    check_button(REPLY_ALONE_TOP, VOICE, REPLY_FILL, 3, VOICE, "Reply", true, true);
    CHECK(drawn_button(REPLY_TOP) == NULL && drawn_button(CLARIFY_TOP) == NULL);
    CHECK(text_run(&BTN_FONT, "Clarify") == NULL);
    CHECK(hits.n == 3);
    check_card_hit(0, MAX_HIT_NEED_ASIDE, ASIDE_X, 0, 1920 - ASIDE_X, ASIDE_H, "n2");
    check_card_hit(1, MAX_HIT_NEED_REPLY, BTN_X, REPLY_ALONE_TOP, BTN_W, 120, "n2");
    check_card_hit(2, MAX_HIT_NEED_OPEN, 330, OPEN_TOP, 1090, 370, "n2");

    // Clarify alone keeps its place.
    R[0].act = HT_NEED_CLARIFY;
    card_screen(1, 0);
    draw_card(NOW);
    check_button(CLARIFY_TOP, RIM, CARD, 2, INK, "Clarify", false, true);
    CHECK(text_run(&BTN_FONT, "Reply") == NULL && drawn_button(REPLY_ALONE_TOP) == NULL);
    CHECK(hits.n == 3);
    check_card_hit(1, MAX_HIT_NEED_CLARIFY, BTN_X, CLARIFY_TOP, BTN_W, 120, "n2");
}

static void test_card_answer_in(void)
{
    fresh();
    R[0] = row_of("n3", "a3", "landing-hero", "claude", 0, HT_NEED_CARD, "Orca", "Claude needs your permission to use Bash");
    card_screen(1, 0);
    draw_card(NOW);
    const ht_run_t *answer = right_column(&mx_sb_34, "Answer in Orca", 210), *tap = right_column(&mx_rg_30, TAP, 264);
    CHECK(answer != NULL && answer->fg == ht_rgb(INK));
    CHECK(tap != NULL && tap->fg == ht_rgb(REST));
    check_no_buttons();
    // ✕, then the whole card.
    CHECK(hits.n == 3);
    check_card_hit(0, MAX_HIT_NEED_ASIDE, ASIDE_X, 0, 1920 - ASIDE_X, ASIDE_H, "n3");
    check_card_hit(1, MAX_HIT_NEED_OPEN, 330, OPEN_TOP, 1450, 370, "n3");
    check_card_hit(2, MAX_HIT_NEED_OPEN, 1780, 136, 140, 304, "n3");
    CHECK(max_view_hit(&hits, 1500, 250)->kind == MAX_HIT_NEED_OPEN);
    CHECK(max_view_hit(&hits, 1850, 50)->kind == MAX_HIT_NEED_ASIDE);

    // A long app name stays in the column.
    pod_copy_str(R[0].where, sizeof R[0].where, "WWWWWWWWWWWWWWWWWWWWWWW");
    card_screen(1, 0);
    draw_card(NOW);
    int answers = 0;
    for (int i = 0; i < s.count; i++) {
        const ht_run_t *r = &s.runs[i];
        if (r->pro_font != &mx_sb_34) continue;
        CHECK(!strncmp(r->text, "Answer in W", 11) && ends_with_dots(r->text));
        CHECK(r->x >= COL_X && r->x + r->w <= COL_X + COL_W && r->y == 210);
        answers++;
    }
    CHECK(answers == 1);
}

static void test_card_tap_to_open(void)
{
    fresh();
    R[0] = row_of("n4", "h4", "harness-pane", "claude", 0, HT_NEED_PANE, "Harness", "Which branch should I base it on?");
    card_screen(1, 0);
    draw_card(NOW);
    const ht_run_t *tap = right_column(&mx_rg_30, TAP, 264);
    CHECK(tap != NULL && tap->fg == ht_rgb(REST));
    CHECK(text_run(&mx_sb_34, "Answer in Harness") == NULL);
    check_no_buttons();
    CHECK(hits.n == 3);
    check_card_hit(1, MAX_HIT_NEED_OPEN, 330, OPEN_TOP, 1450, 370, "n4");
    check_card_hit(2, MAX_HIT_NEED_OPEN, 1780, 136, 140, 304, "n4");
}

// Claude Code's usage-limit menu (#5326), as the daemon words it (cli limitMenu.ts): its line, its three choices.
#define CHOICE_X 340
#define CHOICE_Y 224
#define CHOICE_W 680
#define CHOICE_H 72
#define CHOICE_STEP 84
static void menu_row(const char *text, const char *wait_label)
{
    R[0] = row_of("u1", "u1a", "firmware-pro", "claude", HT_NEED_PICK, HT_NEED_PANE, "", text);
    const char *const labels[] = {"Stop and wait", wait_label, "Upgrade"};
    for (int i = 0; i < 3; i++) {
        R[0].opt[i].key = (uint8_t)i;
        pod_copy_str(R[0].opt[i].label, sizeof R[0].opt[i].label, labels[i]);
    }
    R[0].opts = 3;
}

// A choice's shape at (CHOICE_X, y) as check_button's, its label in SemiBold 28 centred in it.
static void check_choice(int i, unsigned rim, unsigned fill, int edge, unsigned ink, bool on)
{
    if (!on) {
        rim = dim40(rim);
        fill = dim40(fill);
        ink = dim40(ink);
    }
    const int y = CHOICE_Y + i * CHOICE_STEP;
    const ht_run_t *r = find_rect(CHOICE_X, y, CHOICE_W, CHOICE_H);
    const ht_run_t *f = find_rect(CHOICE_X + edge, y + edge, CHOICE_W - 2 * edge, CHOICE_H - 2 * edge);
    CHECK(r != NULL && r->radius == BTN_R && r->fg == ht_rgb(rim));
    CHECK(f != NULL && f->radius == BTN_R - edge && f->fg == ht_rgb(fill) && index_of(r) < index_of(f));
    const char *label = R[0].opt[i].label;
    const int tw = ht_pro_width(&BTN_FONT, label);
    const ht_run_t *t = text_at(&BTN_FONT, label, CHOICE_X + 40 + (600 - tw) / 2, y + (CHOICE_H - BTN_FONT.height) / 2);
    CHECK(t != NULL && t->fg == ht_rgb(ink) && t->w == tw);
}

// The menu's card: its line, the choices down the letter's column, Send alone in the right column, dimmed until a
// choice is picked. Their hits: ✕, the choices (each with its index), Send once on, then the letter above the choices.
static void test_card_menu(void)
{
    fresh();
    menu_row("Usage limit reached \xc2\xb7 Resets Dec 17 12:50 PM", "Wait, then continue at Dec 17 12:50 PM");
    card_screen(1, 0);
    draw_card(NOW);
    CHECK(text_at(&L_FONT, R[0].text, 340, L_TOP + lead()) != NULL && hits.letter_lines == 1);
    for (int i = 0; i < 3; i++) check_choice(i, RIM, CARD, 2, INK, true);
    check_button(REPLY_ALONE_TOP, VOICE, REPLY_FILL, 3, VOICE, "Send", false, false);
    CHECK(text_run(&BTN_FONT, "Reply") == NULL && text_run(&BTN_FONT, "Clarify") == NULL && !text_run(&mx_rg_30, TAP));
    CHECK(hits.n == 5);
    check_card_hit(0, MAX_HIT_NEED_ASIDE, ASIDE_X, 0, 1920 - ASIDE_X, ASIDE_H, "u1");
    for (int i = 0; i < 3; i++) {
        check_card_hit(1 + i, MAX_HIT_NEED_PICK, CHOICE_X, CHOICE_Y + i * CHOICE_STEP, CHOICE_W, CHOICE_H, "u1");
        CHECK(hits.hit[1 + i].opt == i);
    }
    check_card_hit(4, MAX_HIT_NEED_OPEN, 330, OPEN_TOP, 1090, CHOICE_Y - OPEN_TOP, "u1");
    CHECK(max_view_hit(&hits, 600, 150)->kind == MAX_HIT_NEED_OPEN);
    CHECK(max_view_hit(&hits, 600, 330)->kind == MAX_HIT_NEED_PICK && max_view_hit(&hits, 600, 330)->opt == 1);
    CHECK(max_view_hit(&hits, 1500, 260) == NULL);   // Send takes no tap until a pick

    // Wait picked: it as Reply, Send on.
    CHECK(ht_needs_pick(&m.needs, "u1", 1));
    draw_card(NOW);
    check_choice(0, RIM, CARD, 2, INK, true);
    check_choice(1, VOICE, REPLY_FILL, 3, VOICE, true);
    check_choice(2, RIM, CARD, 2, INK, true);
    check_button(REPLY_ALONE_TOP, VOICE, REPLY_FILL, 3, VOICE, "Send", false, true);
    CHECK(hits.n == 6);
    check_card_hit(4, MAX_HIT_NEED_SEND, BTN_X, REPLY_ALONE_TOP, BTN_W, 120, "u1");
    CHECK(max_view_hit(&hits, 1500, 260)->kind == MAX_HIT_NEED_SEND);

    // On its way: Sending, every one dimmed, no choice or Send hit.
    CHECK(ht_needs_send(&m.needs, "u1", HT_NEED_PICK, "", 2000));
    draw_card(NOW);
    check_choice(1, VOICE, REPLY_FILL, 3, VOICE, false);
    check_choice(2, RIM, CARD, 2, INK, false);
    check_button(REPLY_ALONE_TOP, VOICE, REPLY_FILL, 3, VOICE, "Sending", false, false);
    CHECK(text_run(&BTN_FONT, "Send") == NULL && hits.n == 2 && hits.hit[1].kind == MAX_HIT_NEED_OPEN);

    // The answer, after its frame went, words the row; the pick is gone. Unlinked: dimmed, no choice hit.
    CHECK(ht_needs_pick_sent(&m.needs, "u1", true));
    menu_row("Not sent: the menu closed on your computer.", "Wait, then continue at Dec 17 12:50 PM");
    pod_model_needs(&m, R, 1, 3000);
    CHECK(!m.needs.sending[0] && m.needs.row[0].pick == 0);
    draw_card(NOW);
    CHECK(text_at(&L_FONT, R[0].text, 340, L_TOP + lead()) != NULL && hits.letter_lines == 1 && hits.n == 5);
    pod_model_link(&m, false);
    draw_card(NOW);
    check_choice(0, RIM, CARD, 2, INK, false);
    CHECK(hits.n == 2 && hits.hit[1].kind == MAX_HIT_NEED_OPEN);
}

// Every line and choice the daemon words for the menu (limitMenu.ts, quotaStop.ts: each reset time it can name) fits:
// a choice in SemiBold 28 within the Pro's 600 px line, a line on the letter's one line, and Send and Sending in the
// drawn button.
static void test_card_menu_copy_fits(void)
{
    static const char *const months[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
    static const char *const days[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
    static const char *const times[] = {"12:58 PM", "10:00 AM", "23:58", "8:00 AM"};
    char when[64][24];
    int nwhen = 0;
    for (int t = 0; t < 4; t++) {
        snprintf(when[nwhen++], sizeof when[0], "%s", times[t]);
        for (int d = 0; d < 7; d++) snprintf(when[nwhen++], sizeof when[0], "%s %s", days[d], times[t]);
    }
    for (int mo = 0; mo < 12; mo++) snprintf(when[nwhen++], sizeof when[0], "%s 28 12:58 PM", months[mo]);
    int widest = 0, widest_line = 0;
    char label[64], line[96];
    for (int i = 0; i < nwhen + 4; i++) {
        if (i < nwhen) snprintf(label, sizeof label, "Wait, then continue at %s", when[i]);
        else snprintf(label, sizeof label, "%s", (const char *[]){"Stop and wait", "Wait, then continue", "Upgrade", "Upgrade"}[i - nwhen]);
        const int w = ht_pro_width(&BTN_FONT, label);
        CHECK(strlen(label) <= 41 && w <= 600);
        if (w > widest) widest = w;
        if (i < nwhen) snprintf(line, sizeof line, "Usage limit reached \xc2\xb7 Resets %s", when[i]);
        else snprintf(line, sizeof line, "%s", (const char *[]){"Usage limit reached", "Upgrade on your computer.",
                                                                 "Not sent: the menu closed on your computer.",
                                                                 "No answer. Check your computer."}[i - nwhen]);
        fresh();
        menu_row(line, label);
        card_screen(1, 0);
        draw_card(NOW);
        CHECK(hits.letter_lines == 1);
        const int lw = ht_pro_width(&L_FONT, line);
        if (lw > widest_line) widest_line = lw;
    }
    CHECK(ht_pro_width(&BTN_FONT, "Send") <= BTN_DRAWN_W - 40 && ht_pro_width(&BTN_FONT, "Sending") <= BTN_DRAWN_W - 40);
    printf("menu copy: widest label %d px of 600 (mx_sb_28), widest line %d px of the letter's %d (mx_rg_36)\n", widest,
           widest_line, L_W);
}

static void test_card_proceeding(void)
{
    fresh();
    R[0] = row_of("n5", "a5", "night-build", "claude", 0, HT_NEED_CARD, "", "Going on with the build; nothing to answer.");
    card_screen(1, 0);
    CHECK(ht_need_proceeds(&m.needs.row[0]));
    draw_card(NOW);
    check_no_buttons();
    CHECK(text_run(&mx_rg_30, TAP) == NULL);
    for (int i = 0; i < s.count; i++) CHECK(strncmp(s.runs[i].text, "Answer in", 9));
    CHECK(hits.n == 3);
    check_card_hit(0, MAX_HIT_NEED_ASIDE, ASIDE_X, 0, 1920 - ASIDE_X, ASIDE_H, "n5");
    check_card_hit(1, MAX_HIT_NEED_OPEN, 330, OPEN_TOP, 1450, 370, "n5");
    check_card_hit(2, MAX_HIT_NEED_OPEN, 1780, 136, 140, 304, "n5");
}

static void test_card_total(void)
{
    fresh();
    for (int i = 0; i < 3; i++) {
        char id[8], agent_id[8];
        snprintf(id, sizeof id, "r%d", i);
        snprintf(agent_id, sizeof agent_id, "a%d", i);
        R[i] = row_of(id, agent_id, agent_id, "claude", HT_NEED_VOICE, HT_NEED_CARD, "Orca", "A question");
    }
    card_screen(3, 1);
    draw_card(NOW);
    const ht_run_t *kn = right_column(&mx_sb_30, "2/3", 424);
    CHECK(kn != NULL && kn->fg == ht_rgb(DIM));
    check_card_hit(1, MAX_HIT_NEED_REPLY, BTN_X, REPLY_ALONE_TOP, BTN_W, 120, "r1");
    // The last of the most it holds, which is all a swipe reaches (#5826).
    for (int i = 0; i < HT_NEEDS_MAX; i++) {
        char id[8];
        snprintf(id, sizeof id, "r%d", i);
        R[i] = row_of(id, id, id, "claude", HT_NEED_VOICE, HT_NEED_CARD, "Orca", "A question");
    }
    card_screen(HT_NEEDS_MAX, HT_NEEDS_MAX - 1);
    draw_card(NOW);
    CHECK(right_column(&mx_sb_30, "20/20", 424) != NULL);
    // One row: none.
    card_screen(1, 0);
    draw_card(NOW);
    for (int i = 0; i < s.count; i++) CHECK(s.runs[i].pro_font != &mx_sb_30);
}

static void page_rows(void)
{
    R[0] = row_of("n1", "a1", "billing-migrate", "claude", HT_NEED_VOICE | HT_NEED_CLARIFY, HT_NEED_CARD, "Orca",
                  "Map XBT to BTC tonight?");
    R[1] = row_of("n2", "a2", "api-client", "codex", HT_NEED_VOICE, HT_NEED_CARD, "VS Code", "Mark it flaky and merge?");
}

static void test_card_line(void)
{
    fresh();
    page_rows();
    card_screen(2, 0);
    land("n1", LONG_TEXT);
    draw_card(NOW);
    const ht_run_t *rows[12];
    CHECK(hits.letter_lines > 7);
    CHECK(letter_runs(rows, 12) == 7 && rows[0]->y == L_TOP + lead());   // no line: the letter from y 120, seven lines
    CHECK(fade_run(false) != NULL && fade_run(false)->y == L_TOP + L_WIN - 28);

    pod_copy_str(m.needs.line_id, sizeof m.needs.line_id, "n1");
    pod_copy_str(m.needs.line, sizeof m.needs.line, "Not sent. Try again.");
    draw_card(NOW);
    const ht_run_t *said = text_at(&mx_sb_32, "Not sent. Try again.", 340, L_TOP);
    CHECK(said != NULL && said->fg == ht_rgb(INK));
    // The letter one line lower in the shorter window: six lines.
    CHECK(letter_runs(rows, 12) == 6 && rows[0]->y == L_TOP + PITCH + lead());
    CHECK(fade_run(false) != NULL && fade_run(false)->y == L_TOP + PITCH + L_WIN_LINE - 28);
    // Drawn after the letter, whose cover reaches above the window.
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_kind == POD_FADE || (s.runs[i].fg == ht_rgb(GROUND) && s.runs[i].w == L_W))
            CHECK(i < index_of(said));
    int ink = 0;
    for (int y = L_TOP; y < L_TOP + 44; y++)
        for (int x = 340; x < 340 + L_W; x++) ink += at(x, y) != ht_rgb(GROUND);
    CHECK(ink > 0);
    CHECK(max_view_hit(&hits, 600, 300)->kind == MAX_HIT_NEED_OPEN);

    // A line wider than the column is cut with an ellipsis.
    pod_copy_str(m.needs.line, sizeof m.needs.line,
                 "Not sent: the computer said something much longer than this card can hold on a single line of its own, "
                 "and more");
    draw_card(NOW);
    int lines = 0;
    for (int i = 0; i < s.count; i++) {
        const ht_run_t *r = &s.runs[i];
        if (r->pro_font != &mx_sb_32) continue;
        CHECK(!strncmp(r->text, "Not sent: the computer", 22) && ends_with_dots(r->text) && r->w <= L_W);
        CHECK(r->x == 340 && r->y == L_TOP);
        lines++;
    }
    CHECK(lines == 1);

    // Another row's line: this page has none.
    pod_copy_str(m.needs.line_id, sizeof m.needs.line_id, "n2");
    draw_card(NOW);
    CHECK(text_run(&mx_sb_32, "Not sent. Try again.") == NULL);
    CHECK(letter_runs(rows, 12) == 7 && rows[0]->y == L_TOP + lead());
}

// Decision 10: the notice of a Talk that was this row's Reply shows in the line's place for its 3 s.
static void test_card_talk_notice(void)
{
    fresh();
    two_buttons_row();
    card_screen(1, 0);
    pod_copy_str(talk.reply, sizeof talk.reply, "n1");   // n1's Reply, refused: its Talk keeps the row
    max_talk_notice(&talk, "Can't talk right now", NOW);
    const uint32_t next = draw_card(NOW);
    const ht_run_t *notice = text_at(&mx_sb_32, "Can't talk right now", 340, L_TOP);
    CHECK(notice != NULL && notice->fg == ht_rgb(INK));
    CHECK(text_at(&L_FONT, R[0].text, 340, L_TOP + PITCH + lead()) != NULL);
    CHECK(next == min_u32(3000, pod_pet_next_beat_ms("claude", POD_SCENE_ASK, NOW, 0)));
    draw_card(NOW + 2999);
    CHECK(text_at(&mx_sb_32, "Can't talk right now", 340, L_TOP) != NULL);
    draw_card(NOW + 3000);
    CHECK(text_run(&mx_sb_32, "Can't talk right now") == NULL);
    CHECK(text_at(&L_FONT, R[0].text, 340, L_TOP + lead()) != NULL);

    // The daemon's line wins over a notice.
    max_talk_notice(&talk, "Can't talk right now", NOW);
    pod_copy_str(m.needs.line_id, sizeof m.needs.line_id, "n1");
    pod_copy_str(m.needs.line, sizeof m.needs.line, "Not sent. Try again.");
    draw_card(NOW);
    CHECK(text_at(&mx_sb_32, "Not sent. Try again.", 340, L_TOP) != NULL);
    CHECK(text_run(&mx_sb_32, "Can't talk right now") == NULL);

    // A page Talk's notice ("Session ended" as its voice closed), with a card taking the glass right after: the page's
    // words, never this card's line, and no notice's end to wake for.
    m.needs.line_id[0] = 0;
    max_talk_notice(&talk, "Session ended", NOW);
    talk.reply[0] = 0;
    CHECK(draw_card(NOW) == pod_pet_next_beat_ms("claude", POD_SCENE_ASK, NOW, 0));
    CHECK(text_run(&mx_sb_32, "Session ended") == NULL && text_at(&L_FONT, R[0].text, 340, L_TOP + lead()) != NULL);
    // Another row's Reply: not this card's either.
    pod_copy_str(talk.reply, sizeof talk.reply, "n2");
    draw_card(NOW);
    CHECK(text_run(&mx_sb_32, "Session ended") == NULL && text_at(&L_FONT, R[0].text, 340, L_TOP + lead()) != NULL);

    // No Talk at all: no notice.
    sc.talk = NULL;
    draw_card(NOW);
    CHECK(text_at(&L_FONT, R[0].text, 340, L_TOP + lead()) != NULL);
}

static void test_card_again_sending(void)
{
    fresh();
    page_rows();
    card_screen(2, 0);
    pod_copy_str(m.needs.again, sizeof m.needs.again, "n1");
    draw_card(NOW);
    check_button(REPLY_TOP, VOICE, REPLY_FILL, 3, VOICE, "Again", true, true);
    CHECK(text_run(&BTN_FONT, "Reply") == NULL);
    check_card_hit(1, MAX_HIT_NEED_REPLY, BTN_X, REPLY_TOP, BTN_W, 120, "n1");
    pod_copy_str(m.needs.again, sizeof m.needs.again, "n2");
    draw_card(NOW);
    check_button(REPLY_TOP, VOICE, REPLY_FILL, 3, VOICE, "Reply", true, true);
    CHECK(text_run(&BTN_FONT, "Again") == NULL);
    m.needs.again[0] = 0;

    // A Clarify on its way: Sending, both dimmed, no button hit.
    CHECK(ht_needs_send(&m.needs, "n1", HT_NEED_CLARIFY, "c-0000000100000002", 2000));
    draw_card(NOW);
    check_button(REPLY_TOP, VOICE, REPLY_FILL, 3, VOICE, "Reply", true, false);
    check_button(CLARIFY_TOP, RIM, CARD, 2, INK, "Sending", false, false);
    CHECK(text_run(&BTN_FONT, "Clarify") == NULL);
    CHECK(hits.n == 2);
    check_card_hit(0, MAX_HIT_NEED_ASIDE, ASIDE_X, 0, 1920 - ASIDE_X, ASIDE_H, "n1");
    check_card_hit(1, MAX_HIT_NEED_OPEN, 330, OPEN_TOP, 1090, 370, "n1");
    // A Voice of this row on its way says Clarify, still dimmed.
    CHECK(ht_needs_result(&m.needs, "n1", "c-0000000100000002", true, NULL));
    CHECK(ht_needs_send(&m.needs, "n1", HT_NEED_VOICE, NULL, 3000));
    draw_card(NOW);
    check_button(CLARIFY_TOP, RIM, CARD, 2, INK, "Clarify", false, false);
    CHECK(text_run(&BTN_FONT, "Sending") == NULL && hits.n == 2);

    // Unlinked: dimmed, no button hit.
    card_screen(2, 0);
    pod_model_link(&m, false);
    draw_card(NOW);
    check_button(REPLY_TOP, VOICE, REPLY_FILL, 3, VOICE, "Reply", true, false);
    check_button(CLARIFY_TOP, RIM, CARD, 2, INK, "Clarify", false, false);
    CHECK(hits.n == 2 && hits.hit[1].kind == MAX_HIT_NEED_OPEN);
}

static void test_card_whole_text(void)
{
    fresh();
    page_rows();
    card_screen(2, 0);
    draw_card(NOW);
    CHECK(hits.letter_lines == 1 && text_at(&L_FONT, "Map XBT to BTC tonight?", 340, L_TOP + lead()) != NULL);
    land("n1", LONG_TEXT);
    draw_card(NOW);
    static char want[HT_NEEDS_TEXT_LINES][POD_ROW_MAX];
    const int n = pod_wrap(LONG_TEXT, &L_FONT, L_W, HT_NEEDS_TEXT_LINES, want);
    CHECK(n > 7 && hits.letter_lines == n);
    CHECK(text_run(&L_FONT, "Map XBT to BTC tonight?") == NULL);
    const ht_run_t *rows[12];
    CHECK(letter_runs(rows, 12) == 7);
    for (int i = 0; i < 7; i++) {
        CHECK(!strcmp(rows[i]->text, want[i]) && rows[i]->x == 340 && rows[i]->y == L_TOP + PITCH * i + lead());
        CHECK(rows[i]->w <= L_W && rows[i]->fg == ht_rgb(WORDS));
    }
    // The other page has no whole text yet: its row's.
    CHECK(ht_needs_turn(&m.needs, 1));
    draw_card(NOW);
    CHECK(hits.letter_lines == 1 && text_at(&L_FONT, "Mark it flaky and merge?", 340, L_TOP + lead()) != NULL);
}

// The glass in x 340..340 + L_W, rows y0..y1, holds nothing but the ground.
static bool clear_rows(int y0, int y1)
{
    static uint16_t strip[L_W * 80];
    CHECK(y1 - y0 <= 80);
    ht_raster(&s, (ht_rect_t){340, (int16_t)y0, L_W, (int16_t)(y1 - y0)}, strip);
    for (int i = 0; i < L_W * (y1 - y0); i++)
        if (strip[i] != ht_rgb(GROUND)) return false;
    return true;
}

// Twenty short lines: 960 px of letter, past either window (#5480: seven lines, six under a line).
static const char TWENTY[] = "Line 00\nLine 01\nLine 02\nLine 03\nLine 04\nLine 05\nLine 06\nLine 07\nLine 08\nLine 09\n"
                             "Line 10\nLine 11\nLine 12\nLine 13\nLine 14\nLine 15\nLine 16\nLine 17\nLine 18\nLine 19";

static void test_card_letter_fades(void)
{
    fresh();
    R[0] = row_of("n1", "a1", "fix-login", "claude", HT_NEED_VOICE | HT_NEED_CLARIFY, HT_NEED_CARD, "Orca", TWENTY);
    card_screen(1, 0);
    const int end = 20 * PITCH - L_WIN;
    const ht_run_t *rows[12];

    draw_card(NOW);
    CHECK(hits.letter_lines == 20);
    CHECK(fade_run(false) && !fade_run(true));
    const ht_run_t *b = fade_run(false);
    CHECK(b->x == 340 && b->w == L_W && b->y == L_TOP + L_WIN - 28 && b->pro_height == 28 && b->fg == ht_rgb(GROUND));
    CHECK(letter_runs(rows, 12) == 7 && !strcmp(rows[0]->text, "Line 00") && rows[0]->y == L_TOP + lead());

    m.needs.row[0].scroll = (uint16_t)(end / 2);
    draw_card(NOW);
    CHECK(fade_run(false) && fade_run(true));
    letter_runs(rows, 12);
    CHECK(!strcmp(rows[0]->text, "Line 06") && rows[0]->y == L_TOP + 6 * PITCH - end / 2 + lead());

    m.needs.row[0].scroll = (uint16_t)end;
    draw_card(NOW);
    CHECK(fade_run(true) && !fade_run(false));
    const ht_run_t *t = fade_run(true);
    CHECK(t->x == 340 && t->w == L_W && t->y == L_TOP && t->pro_height == 28 && t->fg == ht_rgb(GROUND));
    CHECK(letter_runs(rows, 12) == 7 && !strcmp(rows[0]->text, "Line 13") && rows[0]->y == L_TOP + lead());
    m.needs.row[0].scroll = (uint16_t)(end + 500);   // held to the end
    draw_card(NOW);
    CHECK(letter_runs(rows, 12) == 7 && !strcmp(rows[0]->text, "Line 13") && fade_run(true) && !fade_run(false));

    // At every scroll, nothing of the letter shows outside its window: under it, and over it up to the name's line
    // or the daemon's line.
    for (int said = 0; said < 2; said++) {
        pod_copy_str(m.needs.line_id, sizeof m.needs.line_id, said ? "n1" : "");
        pod_copy_str(m.needs.line, sizeof m.needs.line, said ? "Not sent. Try again." : "");
        const int top = said ? L_TOP + PITCH : L_TOP, window = said ? L_WIN_LINE : L_WIN;
        for (int scroll = 0; scroll <= 20 * PITCH - window; scroll++) {
            m.needs.row[0].scroll = (uint16_t)scroll;
            hits.n = 0;
            max_view(&s, &sc, NOW, &hits);
            CHECK(clear_rows(top + window, 480 - (top + window) > 80 ? top + window + 80 : 480));
            CHECK(clear_rows(said ? L_TOP + mx_sb_32.height : 40 + mx_sb_44.height, top));
            CHECK(letter_runs(rows, 12) <= 8);
        }
    }
}

// Under its Reply's notice the letter has the 288 px window from y 168, as under the daemon's line: 20 lines scroll to
// 672, the last line at the window's foot (the drag's clamp, max_feed_card_drag, is the same).
static void test_card_reply_notice_window(void)
{
    fresh();
    R[0] = row_of("n1", "a1", "fix-login", "claude", HT_NEED_VOICE | HT_NEED_CLARIFY, HT_NEED_CARD, "Orca", TWENTY);
    card_screen(1, 0);
    pod_copy_str(talk.reply, sizeof talk.reply, "n1");
    max_talk_notice(&talk, "Can't talk right now", NOW);
    const ht_run_t *rows[12];
    m.needs.row[0].scroll = 672;
    draw_card(NOW);
    CHECK(hits.letter_lines == 20 && text_at(&mx_sb_32, "Can't talk right now", 340, L_TOP) != NULL);
    CHECK(letter_runs(rows, 12) == 6 && !strcmp(rows[0]->text, "Line 14") && rows[0]->y == L_TOP + PITCH + lead());
    CHECK(!strcmp(rows[5]->text, "Line 19") && rows[5]->y == L_TOP + PITCH + 5 * PITCH + lead());
    CHECK(fade_run(true) && !fade_run(false));
    // A page Talk's notice: the 336 px window from y 120, its end at 624.
    talk.reply[0] = 0;
    draw_card(NOW);
    CHECK(letter_runs(rows, 12) == 7 && !strcmp(rows[0]->text, "Line 13") && rows[0]->y == L_TOP + lead());
}

// Every line of the page's letter as drawn, read at a scroll a pitch apart (line k at the window's top, or as near as
// the end lets it come). Returns the lines.
static int letter_drawn(char rows[][HT_TEXT_BYTES], int max)
{
    ht_need_t *row = &m.needs.row[m.needs.index];
    draw_card(NOW);
    const int n = hits.letter_lines, end = n * PITCH > L_WIN ? n * PITCH - L_WIN : 0;
    CHECK(n <= max);
    for (int k = 0; k < n; k++) {
        const int scroll = PITCH * k < end ? PITCH * k : end;
        row->scroll = (uint16_t)scroll;
        draw_card(NOW);
        const ht_run_t *rs[12], *r = NULL;
        for (int i = letter_runs(rs, 12) - 1; i >= 0; i--)
            if (rs[i]->x == 340 && rs[i]->y == L_TOP + PITCH * k - scroll + lead()) r = rs[i];
        CHECK(r != NULL && r->fg == ht_rgb(WORDS));
        pod_copy_str(rows[k], HT_TEXT_BYTES, r->text);
    }
    row->scroll = 0;
    return n;
}

// The lines are the text, every byte in order, broken at its spaces and newlines or inside a word: none cut, none
// with an ellipsis, each at most L_W px and 127 B. A line that ends inside a word ends there by width or by bytes.
static void check_whole(const char *text, char rows[][HT_TEXT_BYTES], int n)
{
    const char *p = text;
    for (int i = 0; i < n; i++) {
        const size_t len = strlen(rows[i]);
        CHECK(len > 0 && len <= 127 && ht_pro_width(&L_FONT, rows[i]) <= L_W);
        p += strspn(p, " \n");
        CHECK(!strncmp(p, rows[i], len));
        p += len;
        if (*p && *p != ' ' && *p != '\n') {   // broken inside a word: its next letter would not have fit
            char more[HT_TEXT_BYTES + 4];
            size_t next = len + 1;
            while (((unsigned char)p[next - len] & 0xc0) == 0x80) next++;
            memcpy(more, rows[i], len);
            memcpy(more + len, p, next - len);
            more[next] = 0;
            CHECK(next > 127 || ht_pro_width(&L_FONT, more) > L_W);
        }
    }
    CHECK(!p[strspn(p, " \n")]);
}

// Decision 12, as the Pro's layout_long_word: a word too wide for a line, or longer than its 127 B (a URL), is broken
// by width a whole letter at a time, and nothing of the text is lost, the words after it too.
static void test_card_long_word(void)
{
    static char url[320], text[HT_NEEDS_TEXT_BYTES], rows[HT_NEEDS_TEXT_LINES][HT_TEXT_BYTES];
    pod_copy_str(url, sizeof url, "https://harness.example/");
    while (strlen(url) < 300) strcat(url, "abcdefghij");
    url[300] = 0;
    fresh();
    two_buttons_row();
    card_screen(1, 0);
    land("n1", url);
    int n = letter_drawn(rows, HT_NEEDS_TEXT_LINES);
    CHECK(n >= 3);
    check_whole(url, rows, n);

    // The words after it draw, scrolled to.
    snprintf(text, sizeof text, "Open %s and tell me which and I go on.", url);
    card_screen(1, 0);
    land("n1", text);
    n = letter_drawn(rows, HT_NEEDS_TEXT_LINES);
    CHECK(n >= 4 && !strcmp(rows[0], "Open"));
    check_whole(text, rows, n);
    CHECK(strstr(rows[n - 1], "I go on.") != NULL);

    // A 90 letter URL, under a line's bytes but wider than its L_W px, wraps across lines; the row's own text.
    url[90] = 0;
    CHECK(strlen(url) == 90 && ht_pro_width(&L_FONT, url) > L_W);
    snprintf(R[0].text, sizeof R[0].text, "The log is at %s if you want it.", url);
    card_screen(1, 0);
    n = letter_drawn(rows, HT_NEEDS_TEXT_LINES);
    CHECK(n >= 3 && !strcmp(rows[0], "The log is at"));
    check_whole(R[0].text, rows, n);
    for (int i = 0; i < n; i++) CHECK(strlen(rows[i]) < 90);

    // Letters of three bytes, no space: the 127 B bind before the width, and a line never ends inside a letter.
    text[0] = 0;
    for (int i = 0; i < 200; i++) strcat(text, "\xe1\xba\xbf");   // ế
    card_screen(1, 0);
    land("n1", text);
    n = letter_drawn(rows, HT_NEEDS_TEXT_LINES);
    CHECK(n >= 4 && strlen(rows[0]) == 126);
    check_whole(text, rows, n);

    // A run of stray continuation bytes longer than a line is skipped; the words round it draw.
    snprintf(text, sizeof text, "ok ");
    memset(text + 3, 0x80, 200);
    snprintf(text + 203, sizeof text - 203, " done");
    card_screen(1, 0);
    land("n1", text);
    n = letter_drawn(rows, HT_NEEDS_TEXT_LINES);
    CHECK(n == 2 && !strcmp(rows[0], "ok") && !strcmp(rows[1], "done"));
}

// Where the app starts on the card's name line (#5458): 24 px after the drawn name; its 44 px icon, if any, then 12 px.
#define ICON_Y (40 + (mx_sb_44.height - 44) / 2)
static int app_x(const char *name)
{
    const ht_run_t *r = text_run(&mx_sb_44, name);
    CHECK(r != NULL && r->x == 340);
    return 340 + (r ? r->w : 0) + 24;
}

static void test_card_who_icon_app(void)
{
    // No name and no engine on the row: the held agent's (pod_model_need_who); its host gives the icon and the app.
    fresh();
    pod_agent_t *a = agent(0, "a1", "codex", POD_ASKING);
    pod_copy_str(a->name, sizeof a->name, "billing");
    pod_copy_str(a->host, sizeof a->host, "orca");
    R[0] = row_of("n1", "a1", "", "", HT_NEED_VOICE, HT_NEED_CARD, "", "Map XBT to BTC tonight?");
    card_screen(1, 0);
    draw_card(NOW);
    CHECK(text_at(&mx_sb_44, "billing", 340, 40) != NULL);
    CHECK(runs_in(0, 8, 330, 480) >= (int)pod_pet_runs("codex", POD_SCENE_ASK));
    // The icon and the app's name on the name's line, 24 px after it, the name at the name's size (#5458).
    const max_app_icon_t *icon = max_app_icon_44("orca");
    const ht_run_t *img = find_rect(app_x("billing"), ICON_Y, 44, 44);
    CHECK(icon != NULL && img != NULL && img->bitmap.pixels == icon->rgb565 && img->bitmap.alpha == icon->alpha);
    const ht_run_t *app = text_at(&mx_sb_44, "Orca", app_x("billing") + 56, 40);
    CHECK(app != NULL && app->fg == ht_rgb(DIM) && app->x + app->w <= 1410);
    // The app's name alone (decision 8: no age), and nothing in the old app line's face.
    const ht_run_t *thirty[4];
    CHECK(runs_of(&mx_sb_44, thirty, 4) == 2 && runs_of(&mx_rg_30, thirty, 4) == 0);

    // A terminal-host agent (the daemon's `terminal`) draws the drawn `>_` tile where other apps' icons go.
    pod_copy_str(a->host, sizeof a->host, "terminal");
    card_screen(1, 0);
    draw_card(NOW);
    const max_app_icon_t *term = max_app_icon_44("terminal");
    const ht_run_t *term_img = find_rect(app_x("billing"), ICON_Y, 44, 44);
    CHECK(term != NULL && term_img != NULL && term_img->bitmap.pixels == term->rgb565
          && term_img->bitmap.alpha == term->alpha);
    CHECK(text_at(&mx_sb_44, "Terminal", app_x("billing") + 56, 40) != NULL);
    // A Harness tab's agent: Harness's real 44 px icon.
    pod_copy_str(a->host, sizeof a->host, POD_APP_HARNESS);
    card_screen(1, 0);
    draw_card(NOW);
    check_icon(max_app_icon_44(POD_APP_HARNESS), app_x("billing"), ICON_Y);
    check_no_h_tile();
    pod_copy_str(a->host, sizeof a->host, "orca");

    // The host names the app beside its icon, whatever the row's `where` says: the daemon's "the app" for a card that
    // names who asks (cli/src/cable/needs.ts), or another app.
    static const char *const wheres[] = {"the app", "Cursor"};
    for (int i = 0; i < 2; i++) {
        pod_copy_str(R[0].where, sizeof R[0].where, wheres[i]);
        card_screen(1, 0);
        draw_card(NOW);
        CHECK(text_at(&mx_sb_44, "Orca", app_x("billing") + 56, 40) != NULL);
        CHECK(find_rect(app_x("billing"), ICON_Y, 44, 44) != NULL && runs_of(&mx_sb_44, thirty, 4) == 2);
    }

    // The row's own name and engine win.
    pod_copy_str(R[0].name, sizeof R[0].name, "fix-login");
    pod_copy_str(R[0].engine, sizeof R[0].engine, "claude");
    card_screen(1, 0);
    draw_card(NOW);
    CHECK(text_at(&mx_sb_44, "fix-login", 340, 40) != NULL && text_run(&mx_sb_44, "billing") == NULL);
    CHECK(runs_in(0, 8, 330, 480) >= (int)pod_pet_runs("claude", POD_SCENE_ASK));

    // A long name stays in its 620 px, and the app follows what of it is drawn, within the line.
    memset(R[0].name, 'W', sizeof R[0].name - 1);
    R[0].name[sizeof R[0].name - 1] = 0;
    card_screen(1, 0);
    draw_card(NOW);
    const ht_run_t *names[3];
    CHECK(runs_of(&mx_sb_44, names, 3) == 2 && names[0]->x == 340 && names[0]->y == 40);
    CHECK(names[0]->w <= 620 && ends_with_dots(names[0]->text));
    CHECK(find_rect(340 + names[0]->w + 24, ICON_Y, 44, 44) != NULL);
    CHECK(!strcmp(names[1]->text, "Orca") && names[1]->x == 340 + names[0]->w + 24 + 56 && names[1]->x + names[1]->w <= 1410);

    // An agent the model does not hold: its id, no icon, and its where 24 px after the name; with no where, nothing.
    R[0] = row_of("n1", "zz", "", "", HT_NEED_VOICE, HT_NEED_CARD, "Cursor", "Map XBT to BTC tonight?");
    card_screen(1, 0);
    draw_card(NOW);
    CHECK(text_at(&mx_sb_44, "zz", 340, 40) != NULL);
    CHECK(find_rect(app_x("zz"), ICON_Y, 44, 44) == NULL);
    CHECK(text_at(&mx_sb_44, "Cursor", app_x("zz"), 40) != NULL);
    R[0].where[0] = 0;
    card_screen(1, 0);
    draw_card(NOW);
    CHECK(runs_of(&mx_sb_44, thirty, 4) == 1);

    // A held agent with no host: no icon, and no app; the row's `where`, when it names one, 24 px after the name.
    a->host[0] = 0;
    pod_copy_str(R[0].agent, sizeof R[0].agent, "a1");
    card_screen(1, 0);
    draw_card(NOW);
    CHECK(find_rect(app_x("billing"), ICON_Y, 44, 44) == NULL && runs_of(&mx_sb_44, thirty, 4) == 1);
    pod_copy_str(R[0].where, sizeof R[0].where, "Cursor");
    card_screen(1, 0);
    draw_card(NOW);
    CHECK(find_rect(app_x("billing"), ICON_Y, 44, 44) == NULL && text_at(&mx_sb_44, "Cursor", app_x("billing"), 40) != NULL);
}

// Decision 12: the Pro's 959 B and 48 lines. The busiest card keeps within the scene's runs at every scroll.
static void test_card_run_budget(void)
{
    static char big[1100], vn[HT_NEEDS_TEXT_BYTES];
    vietnamese(big, sizeof big, 1000);
    pod_copy_str(vn, sizeof vn, big);   // 959 B at most, cut on a letter
    CHECK(strlen(vn) >= 957);
    fresh();
    for (int i = 0; i < 3; i++) {
        char id[8];
        snprintf(id, sizeof id, "n%d", i);
        R[i] = row_of(id, "a1", "fix-login", "codex", HT_NEED_VOICE | HT_NEED_CLARIFY, HT_NEED_CARD, "Orca", "?");
    }
    card_screen(3, 0);
    land("n0", vn);
    pod_copy_str(m.needs.line_id, sizeof m.needs.line_id, "n0");
    pod_copy_str(m.needs.line, sizeof m.needs.line, "Not sent. Try again.");
    draw_card(NOW);
    const int lines = hits.letter_lines, end = lines * PITCH - L_WIN_LINE;
    CHECK(lines > 5 && lines <= HT_NEEDS_TEXT_LINES && end > 0);
    CHECK(text_run(&mx_sb_30, "1/3") != NULL && text_run(&BTN_FONT, "Reply") && text_run(&BTN_FONT, "Clarify"));
    for (int scroll = 0; scroll <= end + 11; scroll += 12) {
        m.needs.row[0].scroll = (uint16_t)scroll;
        hits.n = 0;
        max_view(&s, &sc, NOW, &hits);
        if (s.count >= HT_RUNS) fprintf(stderr, "card: %d runs at scroll %d\n", s.count, scroll);
        CHECK(s.count < HT_RUNS);
    }
    m.needs.row[0].scroll = (uint16_t)(end / 2);
    check_budget();
}

static void test_card_next_ms(void)
{
    fresh();
    two_buttons_row();
    card_screen(1, 0);
    const uint32_t next = draw_card(NOW);
    CHECK(next == pod_pet_next_beat_ms("claude", POD_SCENE_ASK, NOW, 0) && next < UINT32_MAX && next >= 1);
    // An engine with no pet (Cursor's logo): nothing on the card moves.
    pod_copy_str(R[0].engine, sizeof R[0].engine, "cursor");
    card_screen(1, 0);
    CHECK(draw_card(NOW) == UINT32_MAX);
    // But the end of its Reply's notice.
    pod_copy_str(talk.reply, sizeof talk.reply, "n1");
    max_talk_notice(&talk, "Can't talk right now", NOW - 1000);
    CHECK(draw_card(NOW) == 2000);
    CHECK(draw_card(NOW + 2000) == UINT32_MAX);
}

// ---- the bell, the toast, Reply's quoted line and a needing cell (v5's toast, talking and empty-agents frames, the
// bell in the app column as #5353's placement C) ---------------------------------------------------------------------

// test_overview_cells' page: fix-login and rate-limiter need you, auth-refactor works.
static void three_cells(void)
{
    fresh();
    pod_agent_t *q1 = agent(0, "fix-login", "claude", POD_ASKING);
    pod_copy_str(q1->question, sizeof q1->question, "Keep the Safari 15 cookie fallback, or delete it?");
    pod_agent_t *q2 = agent(1, "rate-limiter", "codex", POD_ASKING);
    pod_copy_str(q2->question, sizeof q2->question, "Limit by user or by IP?");
    pod_agent_t *w = agent(2, "auth-refactor", "claude", POD_WORKING);
    w->elapsed_s = 222;
    pod_copy_str(w->verb, sizeof w->verb, "Editing");
    pod_copy_str(w->activity, sizeof w->activity, "session.ts");
    overview_page(3, (const max_state_t[]){MAX_STATE_NEEDS, MAX_STATE_NEEDS, MAX_STATE_WORKING});
}

// The bell (placement C), at the foot of the app column and level with the cells' chips, centred on the column's axis
// (#5440): the 72 px disc at (134, 372), a 2 px rim round the card; v5's bell outline inside it, hollow, its 52-unit
// viewBox at 48 px from (146, 384); and the count's badge over the disc's top right, 40 px wide for one digit and 52
// for two, 40 high, its left 0.6 of its width in from the disc's right edge, its top 10 px over the disc's. Its hit, a
// 112 px box round the disc and the badge, is the one a touch there finds: it comes before the app column's Apps, which
// keeps the rest of the column.
static void check_bell(const char *count)
{
    enum { X = 134 };   // the disc's left: its centre, X + 36, is the column's axis
    const int bw = strlen(count) > 1 ? 52 : 40, bx = X + 72 - (3 * bw + 2) / 5;
    const ht_run_t *rim = find_rect(X, 372, 72, 72), *disc = find_rect(X + 2, 374, 68, 68),
                   *badge = find_rect(bx, 362, bw, 40);
    CHECK(rim != NULL && rim->radius == 36 && rim->fg == ht_rgb(RIM));
    CHECK(disc != NULL && disc->radius == 34 && disc->fg == ht_rgb(CARD));
    CHECK(badge != NULL && badge->radius == 20 && badge->fg == ht_rgb(WAIT));
    CHECK(index_of(rim) < index_of(disc) && index_of(disc) < index_of(badge));
    // The crown, both sides, the lip, the clapper's foot and its left end; inside the outline, the card.
    static const int ink[][2] = {{36, 390}, {24, 407}, {48, 407}, {36, 417}, {36, 426}, {31, 421}};
    for (int i = 0; i < 6; i++) CHECK(at(X + ink[i][0], ink[i][1]) == ht_rgb(INK));
    CHECK(at(X + 36, 404) == ht_rgb(CARD) && at(X + 36, 421) == ht_rgb(CARD) && at(X + 16, 386) == ht_rgb(CARD));
    // Round the disc (a pixel past its edge, for the edge's ramp) and the badge, the glass is black: the bell's ink
    // stays on its disc.
    for (int y = 340; y < 470; y++)
        for (int x = X - 20; x < X + 110; x++) {
            const int dx = 2 * x + 1 - 2 * (X + 36), dy = 2 * y + 1 - 816;   // twice the offset from (X + 36, 408)
            if (dx * dx + dy * dy > 4 * 37 * 37 && !(x >= bx - 1 && x <= bx + bw && y >= 361 && y <= 402))
                CHECK(at(x, y) == ht_rgb(GROUND));
        }
    const int w = ht_pro_width(&mx_bd_28, count);
    CHECK(w <= bw - 12);
    const ht_run_t *n = text_at(&mx_bd_28, count, bx + (bw - w) / 2, 362 + (40 - mx_bd_28.height) / 2);
    CHECK(n != NULL && n->fg == ht_rgb(GROUND) && index_of(n) > index_of(badge));

    const max_hit_t *bell = NULL, *apps = NULL;
    for (int i = 0; i < hits.n; i++) {
        if (hits.hit[i].kind == MAX_HIT_BELL) {
            CHECK(bell == NULL);
            bell = &hits.hit[i];
        }
        if (hits.hit[i].kind == MAX_HIT_APPS) {
            CHECK(apps == NULL);
            apps = &hits.hit[i];
        }
    }
    CHECK(bell != NULL && apps != NULL && bell < apps);
    CHECK(bell->x == X - 16 && bell->y == 352 && bell->w == 112 && bell->h == 112 && !bell->agent[0]);
    static const int in[][2] = {{-16, 352}, {95, 463}, {36, 408}, {0, 372}, {71, 443}, {90, 365}};
    for (int i = 0; i < 6; i++) CHECK(max_view_hit(&hits, X + in[i][0], in[i][1]) == bell);
    CHECK(max_view_hit(&hits, bx + bw / 2, 380) == bell);
    static const int out[][2] = {{X - 17, 400}, {X + 96, 400}, {X + 36, 351}, {X + 36, 464}, {100, 100}, {300, 470},
                                 {339, 400}, {20, 400}};
    for (int i = 0; i < 8; i++) CHECK(max_view_hit(&hits, out[i][0], out[i][1]) == apps);
}

// Nothing drawn in the bell's place, and the column's Apps there.
static void check_no_bell(void)
{
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        CHECK(!(b.x < 136 && 24 < b.x + b.w && b.y < 464 && 352 < b.y + b.h));
    }
    for (int i = 0; i < hits.n; i++) CHECK(hits.hit[i].kind != MAX_HIT_BELL);
    CHECK(max_view_hit(&hits, 76, 408)->kind == MAX_HIT_APPS);
}

// The bell at 1, 2 and 12 waiting, beside the cells on the Overview: the cells' hits, the bell's, then Apps.
static void test_bell(void)
{
    static const struct { int waiting; const char *count; } cases[] = {{1, "1"}, {2, "2"}, {12, "12"}};
    for (unsigned c = 0; c < sizeof cases / sizeof cases[0]; c++) {
        three_cells();
        sc.agents = 5;
        sc.waiting = cases[c].waiting;
        draw_overview();
        check_bell(cases[c].count);
        // Level with the cells' chips.
        check_chip(0, WAIT, NEEDS_FILL, "Needs you");
        CHECK(hits.n == 5 && hits.hit[3].kind == MAX_HIT_BELL && hits.hit[4].kind == MAX_HIT_APPS);
        for (int i = 0; i < 3; i++) CHECK(hits.hit[i].kind == MAX_HIT_CELL && hits.hit[i].x == CELL_X[i]);
        CHECK(hits.band_x0 == 340 && hits.band_x1 == 1920);
        // The name and the count keep their places.
        check_name_and_line("Orca");
        CHECK(text_at(&mx_rg_30, "5 agents", centred_x(ht_pro_width(&mx_rg_30, "5 agents")), 296) != NULL);
        check_nothing_right_of_the_cells();
    }
}

// Review Focus 5: nothing waits, no bell: the column's foot is empty and opens Apps.
static void test_no_bell_when_none_waits(void)
{
    three_cells();
    sc.waiting = 0;
    draw_overview();
    check_no_bell();
    for (int y = 352; y < 464; y++)
        for (int x = 24; x < 136; x++) CHECK(at(x, y) == ht_rgb(GROUND));
    CHECK(hits.n == 4);
    for (int i = 0; i < 3; i++) CHECK(hits.hit[i].kind == MAX_HIT_CELL);
    check_nothing_right_of_the_cells();
}

static void test_bell_on_empty(void)
{
    fresh();
    memset(&sc, 0, sizeof sc);
    sc.kind = MAX_SCREEN_EMPTY;
    sc.model = &m;
    sc.app_id = "orca";
    sc.app_name = "Orca";
    sc.waiting = 1;
    draw_overview();
    check_name_and_line("Orca");
    check_no_agents_yet();
    check_bell("1");
    CHECK(hits.n == 2 && hits.hit[0].kind == MAX_HIT_BELL && hits.hit[1].kind == MAX_HIT_APPS);
    CHECK(hits.band_x0 == 340 && hits.band_x1 == 1920);
    check_nothing_right_of_the_cells();
    // None waits: no bell.
    sc.waiting = 0;
    draw_overview();
    CHECK(hits.n == 1);
    check_no_bell();
}

static ht_need_t toast_row;

// The toast for rate-limiter (Codex): its row, as the feed gives it.
static void toast_on(void)
{
    toast_row = row_of("t1", "rate-limiter", "rate-limiter", "codex", HT_NEED_VOICE | HT_NEED_CLARIFY, HT_NEED_CARD,
                       "Orca", "Limit by user or by IP?");
    sc.toast = &toast_row;
}

// The toast: a 760 x 124 box at (960, 332), its 3 px wait border round the card; the pet asking in a 96 px black box;
// the name; the "Needs you" chip, with no fill of its own (v5): the card inside its border, the wait at 0x55 over the
// card; the question's first line. Drawn last, all inside the box.
static void check_toast(const char *name, const char *question, const char *engine)
{
    const ht_run_t *border = find_rect(960, 332, 760, 124), *fill = find_rect(963, 335, 754, 118),
                   *box = find_rect(974, 346, 96, 96);
    CHECK(border != NULL && border->radius == 28 && border->fg == ht_rgb(WAIT));
    CHECK(fill != NULL && fill->radius == 25 && fill->fg == ht_rgb(CARD));
    CHECK(box != NULL && box->radius == 24 && box->fg == ht_rgb(GROUND));
    CHECK(index_of(border) < index_of(fill) && index_of(fill) < index_of(box));
    for (int i = index_of(border); i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        CHECK(b.x >= 960 && b.y >= 332 && b.x + b.w <= 1720 && b.y + b.h <= 456);
    }
    // The pet, asking, inside its box.
    CHECK(runs_in(974, 346, 1070, 442) >= (int)pod_pet_runs(engine, POD_SCENE_ASK));

    if (name) {
        const ht_run_t *n = text_at(&mx_sb_34, name, 1090, 348);
        CHECK(n != NULL && n->fg == ht_rgb(INK) && n->w <= 380);
    }
    const int tw = ht_pro_width(&mx_sb_26, "Needs you"), cw = 60 + tw;
    const ht_run_t *chip = find_rect(1478, 350, cw, 46), *inside = find_rect(1480, 352, cw - 4, 42),
                   *disc = find_rect(1478 + 18, 350 + 17, 12, 12);
    CHECK(chip != NULL && chip->radius == 23 && chip->fg == ht_pro_over(ht_rgb(WAIT), ht_rgb(CARD), 0x55));
    CHECK(inside != NULL && inside->radius == 21 && inside->fg == ht_rgb(CARD));
    CHECK(disc != NULL && disc->radius == 6 && disc->fg == ht_rgb(WAIT));
    const ht_run_t *word = text_at(&mx_sb_26, "Needs you", 1478 + 42, 350 + (46 - mx_sb_26.height) / 2);
    CHECK(word != NULL && word->fg == ht_rgb(WAIT) && word->w == tw);
    if (question) {
        const ht_run_t *q = text_at(&mx_rg_30, question, 1090, 400);
        CHECK(q != NULL && q->fg == ht_rgb(DIM) && q->w <= 610);
    }
}

static void check_toast_hit(const char *id)
{
    CHECK(hits.n >= 1 && hits.n <= MAX_VIEW_HITS);
    const max_hit_t *h = &hits.hit[0];
    CHECK(h->kind == MAX_HIT_TOAST && h->x == 960 && h->y == 332 && h->w == 760 && h->h == 124 && !strcmp(h->agent, id));
    CHECK(max_view_hit(&hits, 1000, 400) == h && max_view_hit(&hits, 1000, 300) != h);
}

static void test_toast_over_overview(void)
{
    three_cells();
    toast_on();
    draw_overview();
    check_toast("rate-limiter", "Limit by user or by IP?", "codex");
    check_toast_hit("t1");
    CHECK(hits.n == 5 && hits.hit[4].kind == MAX_HIT_APPS);
    for (int i = 0; i < 3; i++) CHECK(hits.hit[i + 1].kind == MAX_HIT_CELL && hits.hit[i + 1].x == CELL_X[i]);
    CHECK(!strcmp(hits.hit[2].agent, "rate-limiter"));
    CHECK(max_view_hit(&hits, 1000, 300)->kind == MAX_HIT_CELL);

    // With the bell: six hits, the toast first, then the cells, the bell and the app column.
    sc.waiting = 2;
    draw_overview();
    check_toast("rate-limiter", "Limit by user or by IP?", "codex");
    check_bell("2");
    CHECK(hits.n == 6 && hits.hit[0].kind == MAX_HIT_TOAST && hits.hit[4].kind == MAX_HIT_BELL &&
          hits.hit[5].kind == MAX_HIT_APPS);

    // Over No agents yet.
    memset(&sc, 0, sizeof sc);
    sc.kind = MAX_SCREEN_EMPTY;
    sc.model = &m;
    sc.app_id = "orca";
    sc.app_name = "Orca";
    toast_on();
    draw_overview();
    check_toast("rate-limiter", "Limit by user or by IP?", "codex");
    check_toast_hit("t1");
    CHECK(hits.n == 2);

    // Not over Not connected or the card.
    sc.kind = MAX_SCREEN_UNLINKED;
    draw_overview();
    CHECK(find_rect(960, 332, 760, 124) == NULL && hits.n == 0);
    R[0] = toast_row;
    card_screen(1, 0);
    sc.toast = &toast_row;
    draw_card(NOW);
    CHECK(find_rect(960, 332, 760, 124) == NULL && hits.hit[0].kind == MAX_HIT_NEED_ASIDE);
}

static void test_toast_over_page(void)
{
    fresh();
    pod_agent_t *w = agent(0, "auth-refactor", "claude", POD_WORKING);
    w->elapsed_s = 222;
    agent(1, "rate-limiter", "codex", POD_ASKING);
    page(w, MAX_STATE_WORKING);
    toast_on();
    draw_page_at(NOW);
    check_toast("rate-limiter", "Limit by user or by IP?", "codex");
    check_toast_hit("t1");
    CHECK(hits.n == 3);
    CHECK(hits.hit[1].kind == MAX_HIT_BACK && hits.hit[2].kind == MAX_HIT_PAGE);
    CHECK(max_view_hit(&hits, 1000, 200)->kind == MAX_HIT_PAGE);
    CHECK(hits.band_x0 == MAX_BAND_PAGE_X0 && hits.band_x1 == MAX_BAND_PAGE_X1);
    // The name falls back on the held agent's when the row has none (pod_model_need_who).
    toast_row.name[0] = 0;
    pod_copy_str(m.agents[1].name, sizeof m.agents[1].name, "Rate limiter");
    draw_page_at(NOW);
    check_toast("Rate limiter", NULL, "codex");
}

// "A tap there sends": over Talk the toast only shows.
static void test_toast_over_talk_has_no_hit(void)
{
    fresh();
    listen_from(agent(0, "auth-refactor", "claude", POD_WORKING), NOW - 3000);
    talk_screen();
    toast_on();
    draw_page_at(NOW);
    check_toast("rate-limiter", "Limit by user or by IP?", "codex");
    check_talk_hits("auth-refactor");
    CHECK(max_view_hit(&hits, 1000, 400)->kind == MAX_HIT_SEND);
}

// A contact on the frame drawn: its hit, the swipe band it may page in and whether it drags the card's letter.
static bool touch_is(int x, int y, max_hit_kind_t kind, int band_x0, int band_x1, bool drag_ok)
{
    const max_touch_t t = max_view_touch(&hits, x, y);
    return t.hit == max_view_hit(&hits, x, y) && t.hit && t.hit->kind == kind && t.band_x0 == band_x0 &&
           t.band_x1 == band_x1 && t.drag_ok == drag_ok;
}

// The agent page's touch: a tap on the pet's strip is Back (the Overview); a swipe pages between agents from anywhere
// right of it, to the glass's right edge where the next column was.
static void test_page_touch(void)
{
    fresh();
    page(agent(0, "a", "claude", POD_IDLE), MAX_STATE_RESTING);
    draw_page_at(NOW);
    CHECK(touch_is(80, 240, MAX_HIT_BACK, 240, 1920, false));
    CHECK(touch_is(0, 0, MAX_HIT_BACK, 240, 1920, false));
    CHECK(touch_is(239, 479, MAX_HIT_BACK, 240, 1920, false));
    CHECK(touch_is(240, 0, MAX_HIT_PAGE, 240, 1920, false));
    CHECK(touch_is(600, 240, MAX_HIT_PAGE, 240, 1920, false));
    CHECK(touch_is(1919, 479, MAX_HIT_PAGE, 240, 1920, false));
}

// As the Pro's toast: a contact that starts on the toast belongs to it. It taps (the card opens), and its swipe or
// drag reaches nothing: neither the Overview's page of cells nor an agent's next agent moves under it. Off the toast,
// the frame's own band and hits as before.
static void test_toast_takes_the_contact(void)
{
    three_cells();
    toast_on();
    draw_overview();
    CHECK(touch_is(1000, 400, MAX_HIT_TOAST, 0, 0, false));
    CHECK(touch_is(1700, 340, MAX_HIT_TOAST, 0, 0, false));
    CHECK(touch_is(1000, 200, MAX_HIT_CELL, MAX_BAND_CELLS_X0, MAX_BAND_CELLS_X1, false));
    max_touch_t t = max_view_touch(&hits, 100, 470);   // the app column: Apps, the cells' band
    CHECK(t.hit && t.hit->kind == MAX_HIT_APPS && t.band_x0 == MAX_BAND_CELLS_X0 && t.band_x1 == MAX_BAND_CELLS_X1 &&
          !t.drag_ok);
    sc.toast = NULL;
    draw_overview();
    CHECK(touch_is(1000, 400, MAX_HIT_CELL, MAX_BAND_CELLS_X0, MAX_BAND_CELLS_X1, false));

    fresh();
    pod_agent_t *w = agent(0, "auth-refactor", "claude", POD_WORKING);
    agent(1, "rate-limiter", "codex", POD_ASKING);
    page(w, MAX_STATE_WORKING);
    toast_on();
    draw_page_at(NOW);
    CHECK(touch_is(1000, 400, MAX_HIT_TOAST, 0, 0, false));
    CHECK(touch_is(1000, 200, MAX_HIT_PAGE, MAX_BAND_PAGE_X0, MAX_BAND_PAGE_X1, false));

    // Over Talk the toast has no hit: a tap there sends, as anywhere.
    fresh();
    listen_from(agent(0, "auth-refactor", "claude", POD_WORKING), NOW - 3000);
    talk_screen();
    toast_on();
    draw_page_at(NOW);
    CHECK(touch_is(1000, 400, MAX_HIT_SEND, hits.band_x0, hits.band_x1, false));

    // The card: its letter drags, its other hits do not; both turn k/N in the card's band.
    R[0] = toast_row;
    card_screen(1, 0);
    draw_card(NOW);
    for (int i = 0; i < hits.n; i++) {
        const max_hit_t *h = &hits.hit[i];
        const int x = h->x + h->w / 2, y = h->y + h->h / 2;
        if (max_view_hit(&hits, x, y) != h) continue;
        CHECK(touch_is(x, y, h->kind, MAX_BAND_CARD_X0, MAX_BAND_CARD_X1, h->kind == MAX_HIT_NEED_OPEN));
    }
}

// The toast's pet shows its face, as in v5's toast frame. The Agent room's "?" bubble is drawn at its own size,
// clamped into the pet's square: in the toast's 96 px box it lands on the pet's face. Whatever the toast draws, the
// pet's own pixels are the same with every "?" bubble taken out of the scene.
static void test_toast_pet_face_shows(void)
{
    static uint16_t with[HT_WIDTH * HT_HEIGHT];
    static const char *const engines[] = {"claude", "codex"};
    for (int e = 0; e < 2; e++) {
        three_cells();
        toast_on();
        pod_copy_str(toast_row.engine, sizeof toast_row.engine, engines[e]);
        draw_overview();
        const ht_run_t *box = find_rect(974, 346, 96, 96), *name = text_at(&mx_sb_34, "rate-limiter", 1090, 348);
        CHECK(box != NULL && name != NULL && index_of(box) < index_of(name));
        // The pet: the runs between its box and the name, the bubble's left out.
        int x0 = HT_WIDTH, y0 = HT_HEIGHT, x1 = 0, y1 = 0, pet = 0;
        for (int i = index_of(box) + 1; i < index_of(name); i++) {
            if (s.runs[i].bitmap.asset == &pod_ask_bubble) continue;
            const ht_rect_t b = ht_run_bounds(&s.runs[i]);
            x0 = imin_(x0, b.x), y0 = imin_(y0, b.y), x1 = b.x + b.w > x1 ? b.x + b.w : x1;
            y1 = b.y + b.h > y1 ? b.y + b.h : y1;
            pet++;
        }
        CHECK(pet >= (int)pod_pet_runs(engines[e], POD_SCENE_ASK));
        paint();
        memcpy(with, px, sizeof px);
        int n = 0;
        for (int i = 0; i < s.count; i++)
            if (s.runs[i].bitmap.asset != &pod_ask_bubble) s.runs[n++] = s.runs[i];
        s.count = (uint8_t)n;
        paint();
        int covered = 0;
        for (int y = y0; y < y1; y++)
            for (int x = x0; x < x1; x++) covered += with[y * HT_WIDTH + x] != at(x, y);
        CHECK(covered == 0);
    }
}

static void test_toast_long_texts_stay_in_the_box(void)
{
    char vn[400];
    vietnamese(vn, sizeof vn, 230);
    three_cells();
    toast_on();
    memset(toast_row.name, 'W', sizeof toast_row.name - 1);
    toast_row.name[sizeof toast_row.name - 1] = 0;
    pod_copy_str(toast_row.text, sizeof toast_row.text, vn);
    draw_overview();
    check_toast(NULL, NULL, "codex");   // NULL name: checked below
    const ht_run_t *names[2], *thirty[8];
    CHECK(runs_of(&mx_sb_34, names, 2) == 1 && names[0]->x == 1090 && names[0]->w <= 380 && ends_with_dots(names[0]->text));
    // The question: one line, cut inside 610 px. The cells' details are Regular 30 too: the toast's is at x 1090.
    const ht_run_t *q = NULL;
    for (int i = 0, n = runs_of(&mx_rg_30, thirty, 8); i < n; i++)
        if (thirty[i]->x == 1090) {
            CHECK(q == NULL);
            q = thirty[i];
        }
    CHECK(q != NULL && q->y == 400 && q->w <= 610 && ends_with_dots(q->text));

    // A question of two lines shows its first, with the dots for the rest.
    pod_copy_str(toast_row.text, sizeof toast_row.text, "Limit by user or by IP?\nOr by both?");
    draw_overview();
    q = text_at(&mx_rg_30, "Limit by user or by IP?...", 1090, 400);
    CHECK(q != NULL && strchr(q->text, '\n') == NULL);
}

static void test_reply_talk_quote(void)
{
    fresh();
    listen_from(agent(0, "fix-login", "claude", POD_ASKING), NOW - 7000);
    pod_copy_str(talk.reply, sizeof talk.reply, "n1");
    pod_copy_str(talk.quote, sizeof talk.quote, "Keep the Safari 15 cookie fallback, or delete it?");
    talk_screen();
    draw_page_at(NOW);
    check_talk_frame("claude", POD_SCENE_LISTEN, "fix-login", "Listening", "0:07");
    const ht_run_t *q = text_at(&mx_rg_30, "\xe2\x86\xb3 Keep the Safari 15 cookie fallback, or delete it?", 420, 100);
    CHECK(q != NULL && q->fg == ht_rgb(REST) && q->w <= 1300);
    check_talk_hits("fix-login");

    // A long quote of several lines: one line, cut with an ellipsis inside its 1300 px.
    char quote[sizeof talk.quote] = "First line\n";
    vietnamese(quote + 11, sizeof quote - 11, 150);
    pod_copy_str(talk.quote, sizeof talk.quote, quote);
    draw_page_at(NOW);
    const ht_run_t *rows[2];
    CHECK(runs_of(&mx_rg_30, rows, 2) == 1);
    CHECK(rows[0]->x == 420 && rows[0]->y == 100 && rows[0]->w <= 1300 && ends_with_dots(rows[0]->text));
    CHECK(!strncmp(rows[0]->text, "\xe2\x86\xb3 First line ", 15) && strchr(rows[0]->text, '\n') == NULL);
    check_talk_hits("fix-login");

    // Talk from the page: no quote.
    talk.reply[0] = 0;
    draw_page_at(NOW);
    CHECK(runs_of(&mx_rg_30, rows, 2) == 0);
}

static void test_overview_run_budget_with_bell_and_toast(void)
{
    char vn[400];
    vietnamese(vn, sizeof vn, 230);
    ht_need_t t = row_of("t1", "a00", "", "", HT_NEED_VOICE, HT_NEED_CARD, "Orca", vn);
    memset(t.name, 'W', sizeof t.name - 1);
    worst_pages(&t, 99);
    paint();
    check_bell("99");
    check_toast_hit("t1");
    CHECK(hits.n == 6);   // the toast, three cells, the bell and the app column
}

// Decision 11: a cell that needs you publishes its card's row; the others their agent. Nothing drawn changes.
static void test_needing_cell_hit(void)
{
    static uint16_t plain[HT_WIDTH * HT_HEIGHT];
    three_cells();
    draw_overview();
    const int runs = s.count;
    memcpy(plain, px, sizeof px);

    R[0] = row_of("w1", "fix-login", "fix-login", "claude", HT_NEED_VOICE, HT_NEED_CARD, "Orca", "Keep it?");
    sc.cell_need[0] = &R[0];
    sc.cell_need[1] = NULL;   // rate-limiter asks by its stored question alone
    draw_overview();
    CHECK(s.count == runs && !memcmp(plain, px, sizeof px));
    CHECK(hits.n == 4);
    CHECK(hits.hit[0].kind == MAX_HIT_NEED_CELL && !strcmp(hits.hit[0].agent, "w1"));
    CHECK(hits.hit[1].kind == MAX_HIT_CELL && !strcmp(hits.hit[1].agent, "rate-limiter"));
    CHECK(hits.hit[2].kind == MAX_HIT_CELL && !strcmp(hits.hit[2].agent, "auth-refactor"));
    for (int i = 0; i < 3; i++) {
        const max_hit_t *h = &hits.hit[i];
        CHECK(h->x == CELL_X[i] && h->y == 0 && h->w == CELL_W && h->h == 480);
    }
    CHECK(max_view_hit(&hits, 400, 240) == &hits.hit[0]);
    CHECK(hits.band_x0 == 340 && hits.band_x1 == 1920);
}

// ---- the update (M5) ------------------------------------------------------------------------------------------------

// The mockup's update frame (max-update-m5.html, C1): the headline and status from x 200, the percent right-aligned to
// x 1720 (the digits end 6 px before the 52 px face's "%"), one bar across 200..1720 under them.
#define UPD_X0 200
#define UPD_X1 1720
#define UPD_HEAD_Y 135
#define UPD_STATUS_Y 211
#define UPD_PCT_Y 131
#define UPD_SIGN_Y 191
#define UPD_BAR_Y 315
#define UPD_BAR_H 16
#define WRITING "Writing the new firmware \xc2\xb7 keep the cable in"
#define CHECKING "Checking the new firmware \xc2\xb7 keep the cable in"
static max_update_t up;

// The update screen, built by hand: the view reads only screen->update.
static void update_screen(const char *to, int pct, bool restarting)
{
    memset(&sc, 0, sizeof sc);
    memset(&up, 0, sizeof up);
    up.held = up.on = true;
    pod_copy_str(up.to, sizeof up.to, to);
    up.pct = pct;
    up.restarting = restarting;
    sc.kind = MAX_SCREEN_UPDATE;
    sc.model = &m;
    sc.update = &up;
}

static uint32_t draw_update(void)
{
    hits.n = MAX_VIEW_HITS;   // stale hits from a frame before: the view replaces them
    hits.band_x0 = 1;
    hits.band_x1 = 2;
    const uint32_t next = max_view(&s, &sc, NOW, &hits);
    paint();
    return next;
}

static int text_runs(void)
{
    int n = 0;
    for (int i = 0; i < s.count; i++) n += s.runs[i].pro_font != NULL;
    return n;
}

// The frame's four text runs where the mockup puts them, and the bar: the RIM track, the INK fill floor(1520 x pct /
// 100) wide, none at 0.
static void check_update(const char *head, const char *status, const char *digits, int pct)
{
    const ht_run_t *h = text_run(&mx_sb_52, head), *st = text_run(&mx_sb_32, status), *d = text_run(&mx_sb_112, digits),
                   *sign = text_run(&mx_sb_52, "%");
    CHECK(h && st && d && sign);
    CHECK(text_runs() == 4);
    CHECK(h->x == UPD_X0 && h->y == UPD_HEAD_Y && h->fg == ht_rgb(INK));
    CHECK(st->x == UPD_X0 && st->y == UPD_STATUS_Y && st->fg == ht_rgb(DIM));
    CHECK(sign->x + sign->w == UPD_X1 && sign->y == UPD_SIGN_Y && sign->fg == ht_rgb(INK));
    CHECK(d->x + d->w == sign->x - 6 && d->y == UPD_PCT_Y && d->fg == ht_rgb(INK));
    for (int i = 0; i < s.count; i++) {
        if (!s.runs[i].pro_font) continue;
        CHECK(strstr(s.runs[i].text, "\xe2\x86\x92") == NULL);
        CHECK(s.runs[i].x >= 0 && s.runs[i].x + s.runs[i].w <= HT_WIDTH);
    }
    const int fill = (UPD_X1 - UPD_X0) * pct / 100;
    int tracks = 0, fills = 0;
    for (int i = 0; i < s.count; i++) {
        const ht_run_t *r = &s.runs[i];
        if (r->pro_font || ht_run_bounds(r).y != UPD_BAR_Y) continue;
        if (r->fg == ht_rgb(RIM)) {
            CHECK(same_rect(ht_run_bounds(r), UPD_X0, UPD_BAR_Y, UPD_X1 - UPD_X0, UPD_BAR_H) &&
                  r->radius == UPD_BAR_H / 2);
            tracks++;
        } else {
            CHECK(r->fg == ht_rgb(INK) && same_rect(ht_run_bounds(r), UPD_X0, UPD_BAR_Y, fill, UPD_BAR_H));
            fills++;
        }
    }
    CHECK(tracks == 1 && fills == (fill ? 1 : 0));
    CHECK(at(UPD_X0 + 20, UPD_BAR_Y + UPD_BAR_H / 2) == ht_rgb(fill > 20 ? INK : RIM));
}

static void test_update_writing(void)
{
    fresh();
    update_screen("0.1.4", 42, false);
    CHECK(draw_update() == UINT32_MAX);
    check_update("Updating to 0.1.4", WRITING, "42", 42);
    // Only the Pro's words: the version once, in the headline; no running version, no "<from> -> <to>" line.
    int versions = 0;
    for (int i = 0; i < s.count; i++) versions += s.runs[i].pro_font && strstr(s.runs[i].text, "0.1.4");
    CHECK(versions == 1);
}

static void test_update_frame_has_no_hits(void)
{
    fresh();
    update_screen("0.1.4", 42, false);
    toast_row = row_of("t1", "fix-login", "fix-login", "claude", HT_NEED_VOICE, HT_NEED_CARD, "Orca", "Keep it?");
    sc.toast = &toast_row;   // the feed sends none over the update; the view draws none either
    draw_update();
    CHECK(hits.n == 0);
    CHECK(hits.band_x0 == 0 && hits.band_x1 == 0);
    CHECK(hits.kind == MAX_SCREEN_UPDATE);
    CHECK(text_run(&mx_sb_34, "fix-login") == NULL && !find_rect(960, 332, 760, 124));
    CHECK(max_view_hit(&hits, 960, 240) == NULL);
    const max_touch_t t = max_view_touch(&hits, 960, 240);
    CHECK(!t.hit && !t.drag_ok && t.band_x0 == 0 && t.band_x1 == 0);
}

static void test_update_zero(void)
{
    fresh();
    update_screen("0.1.4", 0, false);
    draw_update();
    check_update("Updating to 0.1.4", WRITING, "0", 0);
}

static void test_update_checking(void)
{
    fresh();
    update_screen("0.1.4", 100, false);
    draw_update();
    check_update("Updating to 0.1.4", CHECKING, "100", 100);
}

static void test_update_restarting(void)
{
    fresh();
    update_screen("0.1.4", 100, true);
    draw_update();
    check_update("Restarting into 0.1.4", "Almost there", "100", 100);
}

// ph_ota.c's %.20s: the headline stays on the glass, left of the percent.
static void test_update_long_version(void)
{
    fresh();
    update_screen("8888888888888888888888888888888", 7, false);
    CHECK(strlen(up.to) == 31);
    draw_update();
    const ht_run_t *h = text_run(&mx_sb_52, "Updating to 88888888888888888888");
    CHECK(h != NULL);
    CHECK(h->x >= 0 && h->x + h->w <= 1920);
    CHECK(h->x + h->w < text_run(&mx_sb_112, "7")->x);
    update_screen("8888888888888888888888888888888", 100, true);
    draw_update();
    CHECK(text_run(&mx_sb_52, "Restarting into 88888888888888888888") != NULL);
}

// The notice's pill as the mockup's C4 draws it, on the middle cell over the chips' row: centred on its x 1130,
// y 368..440, at least 476 wide so the widest chip (468) cannot peek out round it, a 2 px rim (FAIL for the failure,
// else RIM) round the CARD fill, the words centred in it (FAIL, else INK), drawn last.
static void check_notice(const char *text, bool bad)
{
    const int cx = CELL_X[1] + CELL_W / 2;
    CHECK(cx == 1130);
    const int tw = ht_pro_width(&mx_sb_32, text), w = tw + 72 > 476 ? tw + 72 : 476, x = cx - w / 2;
    CHECK(x < cx - 468 / 2 && x + w > cx + 468 / 2);
    const ht_run_t *words = text_run(&mx_sb_32, text), *rim = find_rect(x, 368, w, 72),
                   *fill = find_rect(x + 2, 370, w - 4, 68);
    CHECK(words && rim && fill);
    CHECK(words->fg == ht_rgb(bad ? FAIL : INK));
    CHECK(words->x == cx - tw / 2 && words->y == 368 + (72 - mx_sb_32.height) / 2);
    CHECK(rim->fg == ht_rgb(bad ? FAIL : RIM) && rim->radius == 36);
    CHECK(fill->fg == ht_rgb(CARD) && fill->radius == 34);
    CHECK(rim == &s.runs[s.count - 3] && fill == &s.runs[s.count - 2] && words == &s.runs[s.count - 1]);
}

// The page-1 Overview drawn without and then with the notice: the hits are the same, box for box.
static void notice_over_the_overview(const char *text, bool bad)
{
    max_hits_t plain;
    three_cells();
    draw_overview();
    plain = hits;
    CHECK(text_run(&mx_sb_32, text) == NULL);
    sc.notice = text;
    sc.notice_bad = bad;
    draw_overview();
    check_notice(text, bad);
    CHECK(hits.n == plain.n && hits.band_x0 == plain.band_x0 && hits.band_x1 == plain.band_x1);
    for (int i = 0; i < hits.n; i++) {
        const max_hit_t *a = &hits.hit[i], *b = &plain.hit[i];
        CHECK(a->kind == b->kind && a->x == b->x && a->y == b->y && a->w == b->w && a->h == b->h &&
              !strcmp(a->agent, b->agent));
    }
}

static void test_failed_notice_over_the_overview(void)
{
    notice_over_the_overview(MAX_UPDATE_FAILED, true);
}

static void test_updated_notice_over_the_overview(void)
{
    notice_over_the_overview("Updated to 0.1.4", false);
    CHECK(text_run(&mx_sb_32, "Updated to 0.1.4")->fg != ht_rgb(FAIL));
}

// Every line the daemon toasts (the Pro's test/toast_lines.txt, each at its worst case, written by the CLI's toast test,
// #5364), its cut name made of the Max's widest glyph, fits the notice as the Max draws it: held whole by the feed's
// notice, drawn whole (not cut by the pill's cap), and its pill inside the glass with its padding and rim.
static void test_toast_lines_fit_the_pill(const char *path)
{
    char glyph[4];
    int wide;
    toast_widest_glyph(&mx_sb_32, glyph, &wide);
    CHECK(wide >= ht_pro_width(&mx_sb_32, "WWWWWWWWWWWW"));
    FILE *in = path ? fopen(path, "r") : NULL;
    if (!in) {
        fprintf(stderr, "FAIL test_toast_lines_fit_the_pill: the fixture %s is missing (the daemon's toast lines, written "
                        "by cli's test, #5364)\n", path ? path : "(no path given)");
        abort();
    }
    char raw[512], line[512];
    int n = 0, over = 0;   // every line that does not fit is named, not just the first
    for (bool first = true; fgets(raw, sizeof raw, in); first = false) {
        raw[strcspn(raw, "\r\n")] = 0;
        if (!raw[0] || (first && raw[0] == '#')) continue;
        n++;
        toast_widest_name(raw, glyph, line, sizeof line);
        if (strlen(line) >= sizeof ((max_notice_t){0}).text) {
            fprintf(stderr, "FAIL toast line \"%s\" (%zu B) is not held whole by the notice\n", line, strlen(line));
            over++;
            continue;
        }
        three_cells();
        sc.notice = line;
        sc.notice_bad = false;
        draw_overview();
        // As drawn: the pill is sized by ht_pro_width, which measures the line after the atlas's fallbacks (a mark
        // mx_sb_32 lacks, "…" say, as "..."), and its words are that line whole.
        const ht_run_t *rim = &s.runs[s.count - 3], *words = &s.runs[s.count - 1];
        char shown[HT_TEXT_BYTES * 4];
        (void)ht_display_text_ex(shown, sizeof shown, line, &mx_sb_32);
        if (words->pro_font != &mx_sb_32 || strcmp(words->text, shown)) {
            fprintf(stderr, "FAIL toast line \"%s\" is drawn cut: \"%s\"\n", line, words->text);
            over++;
        } else if (rim->x < 0 || rim->x + rim->w > HT_WIDTH) {
            fprintf(stderr, "FAIL toast line \"%s\": its pill spans x %d..%d, off the %d px glass\n", line, rim->x,
                    rim->x + rim->w, HT_WIDTH);
            over++;
        }
    }
    fclose(in);
    CHECK(n > 0 && over == 0);
}

// A name mx_sb_32 cannot draw comes out as "[U+XXXX]" a character: the pill stops at the glass's right edge, its padding
// kept, and the words are cut to fit with "...", as ht_pro_text cuts every line on the Max.
static void test_notice_pill_capped_to_the_glass(void)
{
    static const char *const line = "Queued for \xf0\x9f\x98\x80\xf0\x9f\x98\x80\xf0\x9f\x98\x80\xf0\x9f\x98\x80"
                                    "\xf0\x9f\x98\x80\xf0\x9f\x98\x80\xf0\x9f\x98\x80\xf0\x9f\x98\x80\xf0\x9f\x98\x80"
                                    "\xf0\x9f\x98\x80\xf0\x9f\x98\x80\xf0\x9f\x98\x80\xe2\x80\xa6.";   // 12 emoji
    CHECK(ht_pro_width(&mx_sb_32, line) > HT_WIDTH);
    three_cells();
    sc.notice = line;
    sc.notice_bad = false;
    draw_overview();
    const ht_run_t *rim = &s.runs[s.count - 3], *fill = &s.runs[s.count - 2], *words = &s.runs[s.count - 1];
    const int cx = CELL_X[1] + CELL_W / 2;
    CHECK(rim->x + rim->w == HT_WIDTH && rim->x == cx - (HT_WIDTH - cx) && rim->y == 368 && rim->pro_height == 72);
    CHECK(fill->x == rim->x + 2 && fill->w == rim->w - 4);
    const size_t n = strlen(words->text);
    CHECK(words->pro_font == &mx_sb_32 && n > 3 && !strcmp(words->text + n - 3, "..."));
    CHECK(!strncmp(words->text, "Queued for [U+1F600]", 20));
    CHECK(words->x >= rim->x + 36 && words->x + words->w <= rim->x + rim->w - 36);   // the padding kept
}

static void six_apps(void);   // the Apps page's fixture, below

static void test_notice_over_each_linked_screen(void)
{
    // No agents yet.
    fresh();
    memset(&sc, 0, sizeof sc);
    sc.kind = MAX_SCREEN_EMPTY;
    sc.model = &m;
    sc.app_id = "orca";
    sc.app_name = "Orca";
    sc.notice = MAX_UPDATE_FAILED;
    sc.notice_bad = true;
    draw_overview();
    check_notice(MAX_UPDATE_FAILED, true);

    // An agent's page, with the toast over it: the notice is drawn over the toast.
    fresh();
    pod_agent_t *a = agent(0, "flaky-e2e", "claude", POD_DONE);
    page(a, MAX_STATE_DONE);
    toast_row = row_of("t1", "fix-login", "fix-login", "claude", HT_NEED_VOICE, HT_NEED_CARD, "Orca", "Keep it?");
    sc.toast = &toast_row;
    sc.notice = "Updated to 0.1.4";
    draw_page_at(NOW);
    CHECK(text_run(&mx_sb_34, "fix-login") != NULL);
    check_notice("Updated to 0.1.4", false);

    // Talk.
    fresh();
    a = agent(0, "auth-refactor", "claude", POD_WORKING);
    listen_from(a, NOW - 1000);
    talk_screen();
    sc.notice = MAX_UPDATE_FAILED;
    sc.notice_bad = true;
    draw_page_at(NOW);
    check_notice(MAX_UPDATE_FAILED, true);

    // The card.
    fresh();
    agent(0, "fix-login", "claude", POD_ASKING);
    R[0] = row_of("w1", "fix-login", "fix-login", "claude", HT_NEED_VOICE, HT_NEED_CARD, "Orca", "Keep it?");
    card_screen(1, 0);
    sc.notice = MAX_UPDATE_FAILED;
    sc.notice_bad = true;
    draw_card(NOW);
    check_notice(MAX_UPDATE_FAILED, true);

    // Apps.
    six_apps();
    sc.notice = MAX_UPDATE_FAILED;
    sc.notice_bad = true;
    draw_overview();
    CHECK(hits.kind == MAX_SCREEN_APPS);
    check_notice(MAX_UPDATE_FAILED, true);
}

// ---- the Apps page (frame 09) ---------------------------------------------------------------------------------------

// The app column (frames 01 and 11): one 340 x 480 hit that opens Apps, on the Overview and on No agents yet. Nothing
// drawn changes, and the cells keep their swipe band.
static void check_apps_column_hit(void)
{
    const max_hit_t *h = NULL;
    for (int i = 0; i < hits.n; i++)
        if (hits.hit[i].kind == MAX_HIT_APPS) {
            CHECK(h == NULL);
            h = &hits.hit[i];
        }
    CHECK(h != NULL && h->x == 0 && h->y == 0 && h->w == 340 && h->h == 480);
    const max_touch_t t = max_view_touch(&hits, 100, 200);
    CHECK(t.hit == h && t.band_x0 == 340 && t.band_x1 == 1920 && !t.drag_ok);
    CHECK(max_view_hit(&hits, 339, 479) == h && max_view_hit(&hits, 340, 10) != h);
}

static void test_app_column_opens_apps(void)
{
    three_cells();
    draw_overview();
    check_apps_column_hit();
    CHECK(hits.n == 4);

    fresh();
    memset(&sc, 0, sizeof sc);
    sc.kind = MAX_SCREEN_EMPTY;
    sc.model = &m;
    sc.app_id = "orca";
    sc.app_name = "Orca";
    draw_overview();
    check_apps_column_hit();
    CHECK(hits.n == 1);

    // Not on Not connected: no column there.
    sc.kind = MAX_SCREEN_UNLINKED;
    draw_overview();
    CHECK(hits.n == 0);
}

// v5's six apps, as pod_apps_cards orders them: the harness row first, then the daemon's order.
static pod_app_t apps_rows[MAX_APPS_PER_PAGE];

static void app_row(int i, const char *id, const char *name, int count, int waiting, int working)
{
    pod_app_t *a = &apps_rows[i];
    memset(a, 0, sizeof *a);
    pod_copy_str(a->id, sizeof a->id, id);
    pod_copy_str(a->name, sizeof a->name, name);
    a->count = (uint8_t)count;
    a->waiting = (uint8_t)waiting;
    a->working = (uint8_t)working;
}

static void apps_screen(int cards, int shown)
{
    memset(&sc, 0, sizeof sc);
    sc.kind = MAX_SCREEN_APPS;
    sc.model = &m;
    for (int i = 0; i < cards; i++) sc.app_card[i] = &apps_rows[i];
    sc.app_cards = cards;
    sc.app_shown_card = shown;
}

static void six_apps(void)
{
    fresh();
    app_row(0, "harness", "Harness", 2, 0, 1);
    app_row(1, "orca", "Orca", 5, 2, 1);
    app_row(2, "vscode", "VS Code", 2, 0, 1);
    app_row(3, "terminal", "Terminal", 1, 0, 0);
    app_row(4, "claude", "Claude", 1, 1, 0);
    app_row(5, "codex", "Codex", 3, 0, 2);
    apps_screen(6, 1);
}

static int card_x(int i) { return 256 + 276 * i; }

// The 16 px dots of the card at x, at y 300, 10 apart and centred on the card: their colours, left to right.
static void check_card_dots(int x, const unsigned *colours, int n)
{
    const int first = x + (264 - (26 * n - 10)) / 2;
    int dots = 0;
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        if (b.y == 300 && b.w == 16 && b.h == 16 && b.x >= x && b.x < x + 264) dots++;
    }
    CHECK(dots == n);
    for (int i = 0; i < n; i++) {
        const ht_run_t *d = find_rect(first + 26 * i, 300, 16, 16);
        CHECK(d != NULL && d->radius == 8 && d->fg == ht_rgb(colours[i]));
    }
}

// The run with `font` drawn inside the card at x, or NULL.
static const ht_run_t *card_run(int x, const ht_pro_font_t *font)
{
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_font == font && s.runs[i].x >= x && s.runs[i].x < x + 264) return &s.runs[i];
    return NULL;
}

// "Apps" at (40, 40), the 2 px line at x 238 and Back's chevron, baked at v5's (60, 180).
static void check_apps_header(void)
{
    const ht_run_t *t = text_at(&mx_sb_46, "Apps", 40, 40);
    CHECK(t != NULL && t->fg == ht_rgb(INK));
    const ht_run_t *line = find_rect(238, 0, 2, 480);
    CHECK(line != NULL && line->fg == ht_rgb(LINE));
    CHECK(at(238, 0) == ht_rgb(LINE) && at(239, 479) == ht_rgb(LINE));
    CHECK(find_rect(68, 184, 38, 72) != NULL);
    static const int ink[][2] = {{102, 188}, {72, 220}, {102, 252}, {87, 204}};
    for (int i = 0; i < 4; i++) CHECK(at(ink[i][0], ink[i][1]) == ht_rgb(INK));
    CHECK(at(102, 220) == ht_rgb(GROUND));
}

static void test_apps_page(void)
{
    six_apps();
    CHECK(draw_overview() == UINT32_MAX);   // nothing on it moves
    check_apps_header();
    CHECK(hits.kind == MAX_SCREEN_APPS);
    CHECK(hits.band_x0 == MAX_BAND_APPS_X0 && hits.band_x1 == MAX_BAND_APPS_X1);
    CHECK(MAX_BAND_APPS_X0 == 240 && MAX_BAND_APPS_X1 == 1920);

    CHECK(hits.n == 7);
    const max_hit_t *back = &hits.hit[0];
    CHECK(back->kind == MAX_HIT_BACK && back->x == 0 && back->y == 0 && back->w == 238 && back->h == 480);
    for (int i = 0; i < 6; i++) {
        const max_hit_t *h = &hits.hit[1 + i];
        CHECK(h->kind == MAX_HIT_APP && h->x == card_x(i) && h->y == 32 && h->w == 264 && h->h == 416);
        CHECK(!strcmp(h->agent, apps_rows[i].id));
    }

    static const int counts[] = {2, 5, 2, 1, 1, 3};
    for (int i = 0; i < 6; i++) {
        const int x = card_x(i);
        // The card: its border, lavender on the shown app, the ground inside it.
        const ht_run_t *border = find_rect(x, 32, 264, 416), *inside = find_rect(x + 2, 34, 260, 412);
        CHECK(border != NULL && border->radius == 28 && border->fg == ht_rgb(i == 1 ? LAVENDER : SEPARATOR));
        CHECK(inside != NULL && inside->radius == 26 && inside->fg == ht_rgb(GROUND));
        CHECK(index_of(border) < index_of(inside));
        // The name, centred in the card's 232 px inside its 16 px inset, at y 190.
        const char *name = apps_rows[i].name;
        const int nw = ht_pro_width(&mx_sb_36, name);
        const ht_run_t *n = text_at(&mx_sb_36, name, x + 16 + (232 - imin_(nw, 232)) / 2, 190);
        CHECK(n != NULL && n->fg == ht_rgb(INK));
        // The count, dim, at y 242.
        char count[16];
        if (counts[i] == 1) snprintf(count, sizeof count, "1 agent");
        else snprintf(count, sizeof count, "%d agents", counts[i]);
        const int cw = ht_pro_width(&mx_rg_30, count);
        const ht_run_t *c = text_at(&mx_rg_30, count, x + 16 + (232 - imin_(cw, 232)) / 2, 242);
        CHECK(c != NULL && c->fg == ht_rgb(DIM));
    }
    CHECK(text_run(&mx_rg_30, "2 agents") && text_run(&mx_rg_30, "5 agents") && text_run(&mx_rg_30, "1 agent"));

    // The icons: orca's 104 px image at (612, 64); the harness card draws Harness's real icon at (336, 64).
    const ht_run_t *orca = find_rect(612, 64, 104, 104);
    CHECK(orca != NULL && orca->bitmap.pixels == max_app_icon("orca")->rgb565);
    // Terminal's card (the daemon's `terminal`) draws its baked `>_` tile at (card_x(3) + 80, 64).
    const max_app_icon_t *term_icon = max_app_icon("terminal");
    const ht_run_t *term = find_rect(card_x(3) + 80, 64, 104, 104);
    CHECK(term_icon != NULL && term != NULL && term->bitmap.pixels == term_icon->rgb565);
    check_icon(max_app_icon(POD_APP_HARNESS), card_x(0) + 80, 64);
    check_no_h_tile();

    // Orca's dots: its two waiting, its one working, then the rest faint.
    check_card_dots(card_x(1), (const unsigned[]){WAIT, WAIT, LAVENDER, FAINT, FAINT}, 5);
    check_card_dots(card_x(0), (const unsigned[]){LAVENDER, FAINT}, 2);
    check_card_dots(card_x(4), (const unsigned[]){WAIT}, 1);

    // Shown: one 52 px pill on orca's card, centred, a 2 px lavender border at 0x55 over the ground, no disc.
    int shown = 0;
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].pro_font == &mx_sb_28 && !strcmp(s.runs[i].text, "Shown")) shown++;
    CHECK(shown == 1);
    const int tw = ht_pro_width(&mx_sb_28, "Shown"), pw = tw + 52, px0 = card_x(1) + (264 - pw) / 2;
    const ht_run_t *pill = find_rect(px0, 360, pw, 52), *fill = find_rect(px0 + 2, 362, pw - 4, 48);
    CHECK(pill != NULL && pill->radius == 26 && pill->fg == ht_pro_over(ht_rgb(LAVENDER), ht_rgb(GROUND), 0x55));
    CHECK(fill != NULL && fill->radius == 24 && fill->fg == ht_rgb(GROUND));
    const ht_run_t *word = text_at(&mx_sb_28, "Shown", px0 + 26, 360 + (52 - mx_sb_28.height) / 2);
    CHECK(word != NULL && word->fg == ht_rgb(LAVENDER) && word->w == tw);
    for (int i = 0; i < 6; i++)
        if (i != 1) CHECK(card_run(card_x(i), &mx_sb_28) == NULL);
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        CHECK(!(b.y == 360 + (52 - 14) / 2 && b.w == 14));   // no chip disc
    }

    // No Shown card on this page: no pill.
    sc.app_shown_card = -1;
    draw_overview();
    CHECK(text_run(&mx_sb_28, "Shown") == NULL);
    CHECK(find_rect(card_x(1), 32, 264, 416)->fg == ht_rgb(SEPARATOR));
}

// Review Focus 1: counts that disagree, or too many. Yellow first, then lavender, then faint; never more than the
// count or 8.
static void test_apps_dots_clamp(void)
{
    fresh();
    app_row(0, "orca", "Orca", 3, 9, 9);
    app_row(1, "vscode", "VS Code", 12, 0, 2);
    app_row(2, "terminal", "Terminal", 1, 0, 0);
    apps_screen(3, -1);
    draw_overview();
    check_card_dots(card_x(0), (const unsigned[]){WAIT, WAIT, WAIT}, 3);
    check_card_dots(card_x(1), (const unsigned[]){LAVENDER, LAVENDER, FAINT, FAINT, FAINT, FAINT, FAINT, FAINT}, 8);
    check_card_dots(card_x(2), (const unsigned[]){FAINT}, 1);
    CHECK(text_run(&mx_rg_30, "12 agents") != NULL);
}

// Review Focus 3: a long name is cut on a character to the card's 232 px.
static void test_apps_long_name(void)
{
    static const char name[] = "A very long application name";
    fresh();
    app_row(0, "zed", name, 1, 0, 0);
    apps_screen(1, 0);
    draw_overview();
    const ht_run_t *n = card_run(card_x(0), &mx_sb_36);
    CHECK(n != NULL && n->y == 190 && n->w <= 232);
    CHECK(n->x >= card_x(0) + 16 && n->x + n->w <= card_x(0) + 16 + 232);
    size_t len = strlen(n->text);
    if (strcmp(n->text, name)) {
        CHECK(len > 3 && !strcmp(n->text + len - 3, "..."));
        len -= 3;
        CHECK(len < sizeof name - 1 && !strncmp(n->text, name, len));
        CHECK(((unsigned char)name[len] & 0xc0) != 0x80);
    }
    // No icon for an app the Max has none for: the card's ground shows there.
    CHECK(max_app_icon("zed") == NULL);
    for (int y = 64; y < 168; y += 8)
        for (int x = card_x(0) + 80; x < card_x(0) + 184; x += 8) CHECK(at(x, y) == ht_rgb(GROUND));
}

// No app with agents: the header, the line and Back alone.
static void test_apps_none(void)
{
    fresh();
    apps_screen(0, -1);
    draw_overview();
    check_apps_header();
    CHECK(hits.n == 1 && hits.hit[0].kind == MAX_HIT_BACK);
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        CHECK(b.x + b.w <= 240);
    }
}

// The toast over Apps (decision 6): its hit first, then Back and the six cards, and the page stays inside its runs.
static void test_apps_toast_hits(void)
{
    six_apps();
    for (int i = 0; i < 6; i++) apps_rows[i].count = 8;
    toast_on();
    sc.kind = MAX_SCREEN_APPS;
    draw_overview();
    check_toast("rate-limiter", "Limit by user or by IP?", "codex");
    check_toast_hit("t1");
    CHECK(MAX_VIEW_HITS == 8 && hits.n == 8);
    CHECK(hits.hit[1].kind == MAX_HIT_BACK);
    for (int i = 0; i < 6; i++) CHECK(hits.hit[2 + i].kind == MAX_HIT_APP);
    CHECK(s.count < HT_RUNS);
}

// A contact on Apps: a card taps and swipes the pages in 240..1920, never drags; Back taps.
static void test_apps_touch(void)
{
    six_apps();
    draw_overview();
    max_touch_t t = max_view_touch(&hits, 400, 200);
    CHECK(t.hit != NULL && t.hit->kind == MAX_HIT_APP && !strcmp(t.hit->agent, "harness"));
    CHECK(t.band_x0 == 240 && t.band_x1 == 1920 && !t.drag_ok);
    t = max_view_touch(&hits, 100, 200);
    CHECK(t.hit != NULL && t.hit->kind == MAX_HIT_BACK && !t.drag_ok);
}

// argv[1]: the daemon's toast lines (run.sh passes the Pro's test/toast_lines.txt).
int main(int argc, char **argv)
{
    test_stage_light_baked_at_boot();   // first: every other test draws after the boot's bake
    test_unlinked();
    test_empty_with_an_icon();
    test_empty_harness();
    test_empty_no_icon();
    test_long_app_name();
    test_app_names_whole();
    test_overview_app_column();
    test_overview_cells();
    test_overview_states();
    test_tall_pets_clear_the_rail();
    test_chip_texts();
    test_default_mark();
    test_no_right_column();
    test_one_agent();
    test_counts_centred();
    test_hits_after_reorder();
    test_redraw_time();
    test_redraw_time_of_an_age();
    test_bubble_moves_after_weeks_up();
    test_long_texts_stay_in_their_boxes();
    test_long_verb_keeps_the_clock();
    test_long_first_word_shows();
    test_worst_page_fits_the_runs();
    test_hit();
    test_page_strip_and_header();
    test_page_logo();
    test_page_pets_in_the_strip();
    test_page_done();
    test_page_ages();
    test_recap_scrolls();
    test_recap_scroll_clamps();
    test_recap_touch();
    test_page_needs();
    test_long_word_after_the_first_shows();
    test_page_resting();
    test_hint_row();
    test_page_no_next_column();
    test_settled_recap_takes_six_rows();
    test_states_told_apart_without_the_rail();
    test_a_tap_anywhere_on_the_page_is_talk();
    test_stage_right_column();
    test_stage_live_step();
    test_stage_light();
    test_stage_pet();
    test_stage_sweep();
    test_stage_spinner_turns();
    test_page_long_texts();
    test_page_run_budget();
    test_page_redraw();
    test_talk_listening();
    test_talk_sending();
    test_talk_starting();
    test_talk_agent_gone();
    test_talk_cap_clock();
    test_talk_run_budget();
    test_codex_black_twin();
    test_card_two_buttons();
    test_card_close_near_miss();
    test_card_reply_alone();
    test_card_answer_in();
    test_card_tap_to_open();
    test_card_menu();
    test_card_menu_copy_fits();
    test_card_proceeding();
    test_card_total();
    test_card_line();
    test_card_talk_notice();
    test_card_again_sending();
    test_card_whole_text();
    test_card_letter_fades();
    test_card_reply_notice_window();
    test_card_long_word();
    test_card_who_icon_app();
    test_card_run_budget();
    test_card_next_ms();
    test_bell();
    test_no_bell_when_none_waits();
    test_bell_on_empty();
    test_toast_over_overview();
    test_toast_over_page();
    test_toast_over_talk_has_no_hit();
    test_toast_pet_face_shows();
    test_page_touch();
    test_toast_takes_the_contact();
    test_toast_long_texts_stay_in_the_box();
    test_reply_talk_quote();
    test_overview_run_budget_with_bell_and_toast();
    test_needing_cell_hit();
    test_update_writing();
    test_update_frame_has_no_hits();
    test_update_zero();
    test_update_checking();
    test_update_restarting();
    test_update_long_version();
    test_failed_notice_over_the_overview();
    test_updated_notice_over_the_overview();
    test_notice_over_each_linked_screen();
    test_notice_pill_capped_to_the_glass();
    test_toast_lines_fit_the_pill(argc > 1 ? argv[1] : NULL);
    test_app_column_opens_apps();
    test_apps_page();
    test_apps_dots_clamp();
    test_apps_long_name();
    test_apps_none();
    test_apps_toast_hits();
    test_apps_touch();
    printf("test_max_view: %d checks passed\n", checks);
    return 0;
}
