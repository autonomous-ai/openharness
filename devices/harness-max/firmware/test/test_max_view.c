// The Max's screens (main/app/max_view.c): Not connected, No agents yet and the Overview (the app column, the cells,
// their chips, the page dots, the hits and the redraw time), read from the runs of the scene drawn, on the Pro's
// compositor at the Max glass size. max_view reads only max_feed.h's types, so this links without max_feed.c: the
// screens are built by hand.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "max_app_icons.h"
#include "max_fonts.h"
#include "max_view.h"
#include "pod_pet.h"
#include "pod_view.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

#define INK 0xEAEAF0
#define DIM 0xADA6AD
#define LINE 0x16161C
#define LAVENDER 0xC6AAEF
#define TILE_BORDER 0x2A2A32
#define TILE_FILL 0x0B0B0E
#define FAINT 0x585863
#define DONE 0x0DBC79
#define WAIT 0xE5E510
#define FAIL 0xFF6B6B
#define NEEDS_FILL 0x1D1D05
#define SEPARATOR 0x1D1E25
#define OTHER_PAGE 0x3A3A44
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

// ---- the Overview ----------------------------------------------------------------------------------------------

#define MID "\xc2\xb7"   // the chip's middle dot
static const int CELL_X[MAX_PER_PAGE] = {280, 768, 1256};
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

// Two recap lines, back to back, as pod_model_recap stores them.
static void recap(pod_agent_t *a, const char *first, const char *second)
{
    const size_t n = strlen(first) + 1;
    memcpy(a->recap, first, n);
    pod_copy_str(a->recap + n, sizeof a->recap - n, second);
    a->line_at[0] = 0;
    a->line_at[1] = (uint16_t)n;
    a->recap_lines = 2;
}

// One page of the first n agents in these states: the app column's dots are theirs, one page.
static void overview_page(int n, const max_state_t *states)
{
    memset(&sc, 0, sizeof sc);
    sc.kind = MAX_SCREEN_OVERVIEW;
    sc.model = &m;
    sc.app_id = "orca";
    sc.app_name = "Orca";
    sc.agents = n;
    sc.pages = 1;
    for (int i = 0; i < n; i++) {
        sc.cell[i] = &m.agents[i];
        sc.cell_state[i] = states[i];
        sc.dot[i] = states[i];
    }
    sc.cells = sc.dots = n;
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

// The run drawn with `font` and `text` inside cell c's 480 px, or NULL.
static const ht_run_t *cell_text(int c, const ht_pro_font_t *font, const char *text)
{
    for (int i = 0; i < s.count; i++) {
        const ht_run_t *r = &s.runs[i];
        if (r->pro_font == font && r->x >= CELL_X[c] && r->x < CELL_X[c] + 480 && !strcmp(r->text, text)) return r;
    }
    return NULL;
}

// The chip's text run (SemiBold 30) in cell c, or NULL.
static const ht_run_t *chip_run(int c)
{
    for (int i = 0; i < s.count; i++) {
        const ht_run_t *r = &s.runs[i];
        if (r->pro_font == &mx_sb_30 && r->x >= CELL_X[c] && r->x < CELL_X[c] + 480) return r;
    }
    return NULL;
}

// The detail rows (Regular 30) drawn in cell c, top first.
static int detail_rows(int c, const ht_run_t *out[2])
{
    int n = 0;
    for (int i = 0; i < s.count; i++) {
        const ht_run_t *r = &s.runs[i];
        if (r->pro_font != &mx_rg_30 || r->x < CELL_X[c] || r->x >= CELL_X[c] + 480) continue;
        CHECK(n < 2);
        out[n++] = r;
    }
    return n;
}

static int imin_(int a, int b) { return a < b ? a : b; }

// The name: SemiBold 44 ink at y 214, centred in x + 24..x + 456 by the smaller of its width and 432.
static void check_name(int c, const char *name)
{
    const ht_run_t *r = cell_text(c, &mx_sb_44, name);
    CHECK(r != NULL);
    CHECK(r->y == 214 && r->fg == ht_rgb(INK));
    CHECK(r->x == CELL_X[c] + 24 + (432 - imin_(ht_pro_width(&mx_sb_44, name), 432)) / 2);
}

// A one-row detail: Regular 30 dim at y 272, centred in x + 32..x + 448.
static void check_detail(int c, const char *text)
{
    const ht_run_t *rows[2];
    CHECK(detail_rows(c, rows) == 1);
    CHECK(!strcmp(rows[0]->text, text));
    CHECK(rows[0]->y == 272 && rows[0]->fg == ht_rgb(DIM));
    CHECK(rows[0]->x == CELL_X[c] + 32 + (416 - imin_(ht_pro_width(&mx_rg_30, text), 416)) / 2);
}

// The chip: a 60 px pill at y 372 centred on the cell, its 2 px border the state colour at 0x55 over the fill, a 14 px
// disc 26 px in, then the text 12 px after it.
static void check_chip(int c, unsigned colour, unsigned fill, const char *text)
{
    const int tw = imin_(ht_pro_width(&mx_sb_30, text), 432 - 104), pw = 104 + tw, px0 = CELL_X[c] + 240 - pw / 2;
    const ht_run_t *border = find_rect(px0, 372, pw, 60), *inside = find_rect(px0 + 2, 374, pw - 4, 56);
    CHECK(border != NULL && inside != NULL);
    CHECK(border->radius == 30 && border->fg == ht_pro_over(ht_rgb(colour), ht_rgb(fill), 0x55));
    CHECK(inside->radius == 28 && inside->fg == ht_rgb(fill));
    const ht_run_t *disc = find_rect(px0 + 26, 395, 14, 14);
    CHECK(disc != NULL && disc->radius == 7 && disc->fg == ht_rgb(colour));
    const ht_run_t *t = cell_text(c, &mx_sb_30, text);
    CHECK(t != NULL);
    CHECK(t->x == px0 + 52 && t->y == 372 + (60 - mx_sb_30.height) / 2 && t->fg == ht_rgb(colour));
}

static void check_rail(int c, unsigned colour)
{
    const ht_run_t *r = find_rect(CELL_X[c], 0, 480, 8);
    CHECK(r != NULL && r->fg == ht_rgb(colour));
}

static void check_hit(int c, const char *id)
{
    const max_hit_t *h = &hits.hit[c];
    CHECK(h->x == CELL_X[c] && h->y == 0 && h->w == 480 && h->h == 480);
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
        if (same_rect(b, CELL_X[c], 0, 480, 8)) continue;   // the rail
        if (b.x >= CELL_X[c] && b.x + b.w <= CELL_X[c] + 480 && b.y + b.h <= 214) inside++;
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
        CHECK(!(s.runs[i].x == 596 && s.runs[i].y == 40));
        CHECK(!(s.runs[i].x == 1084 && s.runs[i].y == 40));
    }
    check_pet(0, "claude", POD_SCENE_ASK);
    check_pet(1, "codex", POD_SCENE_ASK);
    check_pet(2, "claude", POD_SCENE_WORK);

    CHECK(hits.n == 3);
    check_hit(0, "fix-login");
    check_hit(1, "rate-limiter");
    check_hit(2, "auth-refactor");
    CHECK(!strcmp(max_view_hit(&hits, 300, 240), "fix-login"));
    CHECK(max_view_hit(&hits, 270, 240) == NULL);
    CHECK(max_view_hit(&hits, 1800, 240) == NULL);

    // The separators between the cells and the right column's line.
    const ht_run_t *sep1 = find_rect(763, 32, 2, 416), *sep2 = find_rect(1251, 32, 2, 416), *right = find_rect(1744, 0, 2, 480);
    CHECK(sep1 && sep1->fg == ht_rgb(SEPARATOR));
    CHECK(sep2 && sep2->fg == ht_rgb(SEPARATOR));
    CHECK(right && right->fg == ht_rgb(LINE));

    check_name(0, "fix-login");
    check_name(1, "rate-limiter");
    check_name(2, "auth-refactor");

    // The question wider than 416 px wraps on a word into two rows, 38 px apart.
    const ht_run_t *rows[2];
    CHECK(detail_rows(0, rows) == 2);
    CHECK(rows[0]->y == 272 && rows[1]->y == 310);
    char joined[256];
    snprintf(joined, sizeof joined, "%s %s", rows[0]->text, rows[1]->text);
    CHECK(!strcmp(joined, "Keep the Safari 15 cookie fallback, or delete it?"));
    for (int i = 0; i < 2; i++) CHECK(rows[i]->w <= 416 && rows[i]->fg == ht_rgb(DIM));
    check_detail(1, "Limit by user or by IP?");
    check_detail(2, "session.ts");

    check_chip(0, WAIT, NEEDS_FILL, "Needs you");
    check_chip(1, WAIT, NEEDS_FILL, "Needs you");
    check_chip(2, LAVENDER, 0x000000, "Editing " MID " 3:42");

    // The app column: the count and a dot per agent in its state colour.
    const ht_run_t *count = text_run(&mx_rg_30, "3 agents");
    CHECK(count != NULL && count->x == 40 && count->y == 296 && count->fg == ht_rgb(DIM));
    const unsigned dot_colour[] = {WAIT, WAIT, LAVENDER};
    for (int i = 0; i < 3; i++) {
        const ht_run_t *d = find_rect(40 + 26 * i, 356, 16, 16);
        CHECK(d != NULL && d->radius == 8 && d->fg == ht_rgb(dot_colour[i]));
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
                for (int x = CELL_X[c]; x < CELL_X[c] + 480; x++)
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

// An engine with no pet and no logo: the Pro's default mark, 72 px, centred on (x + 240, 160), on black.
static void test_default_mark(void)
{
    fresh();
    agent(0, "a0", "zz-unknown", POD_IDLE);
    CHECK(pod_pet_ink_h("zz-unknown", POD_SCENE_REST, 112, 16) == 0);
    CHECK(pod_logo_find("zz-unknown", 72) == NULL);
    overview_page(1, (const max_state_t[]){MAX_STATE_RESTING});
    draw_overview();
    const ht_run_t *outline = find_rect(280 + 204, 124, 72, 72), *inside = find_rect(280 + 206, 126, 68, 68);
    CHECK(outline != NULL && outline->fg == ht_rgb(0x9aa09a));
    CHECK(inside != NULL && inside->fg == ht_rgb(0x000000));
    int prompt = 0;
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        if (!strcmp(s.runs[i].text, ">_") && b.x >= 484 && b.y >= 124 && b.x + b.w <= 556 && b.y + b.h <= 196) prompt++;
    }
    CHECK(prompt == 1);
    check_name(0, "a0");
    CHECK(hits.n == 1);
}

static void test_page_dots(void)
{
    fresh();
    for (int i = 0; i < 3; i++) agent(i, i == 0 ? "a" : i == 1 ? "b" : "c", "claude", POD_IDLE);
    const max_state_t rest[] = {MAX_STATE_RESTING, MAX_STATE_RESTING, MAX_STATE_RESTING};
    overview_page(3, rest);
    sc.agents = 9;
    sc.pages = 3;
    sc.page = 1;
    sc.asking_pages = 1;
    draw_overview();
    CHECK(text_run(&mx_rg_30, "9 agents") != NULL);
    // 18 px dots, 36 px apart, centred on y 240: the current page ink, the others #3A3A44.
    const int top = 240 - (36 * 2 + 18) / 2;
    for (int i = 0; i < 3; i++) {
        const ht_run_t *d = find_rect(1822, top + 36 * i, 18, 18);
        CHECK(d != NULL && d->radius == 9);
        CHECK(d->fg == ht_rgb(i == 1 ? INK : OTHER_PAGE));
    }
    // Page 0 holds an agent that needs you: a 3 px wait ring, radius 13 to 16, black between.
    const ht_run_t *ring = find_rect(1822 - 7, top - 7, 32, 32), *gap = find_rect(1822 - 4, top - 4, 26, 26);
    CHECK(ring != NULL && ring->radius == 16 && ring->fg == ht_rgb(WAIT));
    CHECK(gap != NULL && gap->radius == 13 && gap->fg == ht_rgb(0x000000));
    CHECK(find_rect(1822 - 7, top + 36 - 7, 32, 32) == NULL);
    CHECK(find_rect(1822 - 7, top + 72 - 7, 32, 32) == NULL);
    CHECK(at(1830, top - 6) == ht_rgb(WAIT));
    CHECK(at(1830, top - 3) == ht_rgb(0x000000));
    CHECK(at(1830, top + 9) == ht_rgb(OTHER_PAGE));

    // One page: no dots.
    overview_page(3, rest);
    draw_overview();
    for (int i = 0; i < s.count; i++) CHECK(s.runs[i].x <= 1746);
}

static void test_one_agent(void)
{
    fresh();
    agent(0, "solo", "claude", POD_IDLE);
    overview_page(1, (const max_state_t[]){MAX_STATE_RESTING});
    draw_overview();
    const ht_run_t *count = text_run(&mx_rg_30, "1 agent");
    CHECK(count != NULL && count->x == 40 && count->y == 296);
    CHECK(hits.n == 1);
    CHECK(max_view_hit(&hits, 800, 240) == NULL);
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
    CHECK(!strcmp(max_view_hit(&hits, 300, 240), "first"));
    CHECK(!strcmp(max_view_hit(&hits, 800, 240), "second"));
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
        if (rail < 0 && same_rect(ht_run_bounds(&s.runs[i]), CELL_X[0], 0, 480, 8)) rail = i;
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
            if (b.x < CELL_X[c] + 480 && CELL_X[c] < b.x + b.w) CHECK(b.x >= CELL_X[c] + 24 && b.x + b.w <= CELL_X[c] + 456);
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
        if (r->pro_font == &mx_sb_46) CHECK(r->x >= 40 && r->x + r->w <= 260);
        if (r->pro_font == &mx_sb_44) CHECK(len > 3 && !strcmp(r->text + len - 3, "..."));
    }
    // The working chip's long verb is cut, its clock kept.
    const ht_run_t *t = chip_run(1);
    CHECK(t != NULL && strstr(t->text, "... " MID " 23h 59m") != NULL);
    CHECK(!strcmp(t->text + strlen(t->text) - 7, "23h 59m"));
    CHECK(ht_pro_width(&mx_sb_30, t->text) <= 328);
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
    CHECK(rows[0]->x >= CELL_X[0] + 32 && rows[0]->x + rows[0]->w <= CELL_X[0] + 448);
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
    CHECK(ht_pro_width(&mx_sb_30, t->text) <= 328);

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
    CHECK(ht_pro_width(&mx_sb_30, t->text) <= 328);
}

// Review Focus 3: the worst page drops no run. Every engine (the pets, a logo, the default mark) in every scene a cell
// plays, three to a page with two-row details, beside the Harness tile, 8 app dots and 11 ringed page dots, over four
// seconds of its loop.
static void test_worst_page_fits_the_runs(void)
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
            sc.app_id = "";
            sc.app_name = "Harness";
            sc.agents = POD_AGENTS_MAX;
            sc.dots = MAX_DOTS_MAX;
            for (int i = 0; i < MAX_DOTS_MAX; i++) sc.dot[i] = MAX_STATE_NEEDS;
            sc.pages = MAX_PAGES_MAX;
            sc.asking_pages = (1u << MAX_PAGES_MAX) - 1;
            for (uint32_t t = 0; t < 4000; t += 33) {
                hits.n = 0;
                max_view(&s, &sc, NOW + t, &hits);
                if (s.count >= HT_RUNS) fprintf(stderr, "%s, scene %u: %d runs at %u ms\n", engines[e], k, s.count, t);
                CHECK(s.count < HT_RUNS);
            }
        }
    int rings = 0, app_dots = 0;
    for (int i = 0; i < s.count; i++) {
        const ht_rect_t b = ht_run_bounds(&s.runs[i]);
        if (b.x == 1815 && b.w == 32 && s.runs[i].fg == ht_rgb(WAIT)) rings++;
        if (b.y == 356 && b.w == 16) app_dots++;
    }
    CHECK(rings == MAX_PAGES_MAX);
    CHECK(app_dots == MAX_DOTS_MAX);
    CHECK(hits.n == 3);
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
    test_overview_cells();
    test_overview_states();
    test_tall_pets_clear_the_rail();
    test_chip_texts();
    test_default_mark();
    test_page_dots();
    test_one_agent();
    test_hits_after_reorder();
    test_redraw_time();
    test_redraw_time_of_an_age();
    test_bubble_moves_after_weeks_up();
    test_long_texts_stay_in_their_boxes();
    test_long_verb_keeps_the_clock();
    test_long_first_word_shows();
    test_worst_page_fits_the_runs();
    test_hit();
    printf("test_max_view: %d checks passed\n", checks);
    return 0;
}
