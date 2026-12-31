// The files that the round dial shares with the Pro, built at its sizes (run.sh): a glass of 466, one decision a screen, and Live in pages of
// six. Its screens are its own, so this test draws the least of them that a finger needs. The Pro's sizes are every other test's.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "app/pod_glue.h"
#include "pod/home/ph.h"
#include "pod/pod_key.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

enum { SIDE = 466, PAGE = 6 };
static pod_ui_t U;
static ht_scene_t S;
static uint32_t now = 10000;
static struct pod_chief *const C = &U.model.chief;

// What the glue draws with. Live: the agents of the page that is in sight, over the whole glass, two in a row.
void ph_render(pod_out_frame_t *f, const pod_nav_t *n, pod_model_t *m, uint32_t now_ms)
{
    f->hit_count = 0;
    if (n->screen == POD_LIGHT) ph_chief(f, m, now_ms);
    if (n->screen != POD_LIVE) return;
    static const pod_agent_t *list[POD_AGENTS_MAX];
    const int count = pod_members(n, m, list), first = n->live_y / POD_LIVE_STEP * PAGE;
    for (int i = first; i < count && i < first + PAGE; i++)
        pod_hit_add_id(f, (i - first) % 2 * SIDE / 2, (i - first) / 2 * SIDE / 3, SIDE / 2, SIDE / 3, POD_A_FOLLOW, 0, list[i]->id);
}
void ph_view_ota(pod_out_frame_t *f, const char *from, const char *to, int pct, bool restarting) { (void)f; (void)from; (void)to; (void)pct; (void)restarting; abort(); }
uint32_t ph_blink_ms(uint32_t now_ms) { (void)now_ms; abort(); }
void pod_key_light(ht_scene_t *s, int cx, int cy, const ht_pro_bitmap_t *picture, unsigned much) { (void)s; (void)cx; (void)cy; (void)picture; (void)much; abort(); }

static void render(void) { ht_scene_clear(&S, 0); pod_ui_render(&U, &S, now); }
static void touch(bool down, int x, int y) { bool changed; now += 16; pod_ui_touch(&U, down, x, y, now, &changed); }
static void drag(int y0, int y1)   // slowly, and the finger rests before it leaves
{
    touch(true, SIDE / 2, y0);
    for (int i = 1; i <= 8; i++) touch(true, SIDE / 2, y0 + (y1 - y0) * i / 8);
    now += 90;
    touch(true, SIDE / 2, y1);
    touch(false, SIDE / 2, y1);
    render();
    now += 1000;
    pod_ui_clock_tick(&U, now);
    render();
}

static void feed(int agents)
{
    static char id[POD_AGENTS_MAX][8];
    pod_roster_row_t rows[POD_AGENTS_MAX];
    for (int i = 0; i < agents; i++) {
        snprintf(id[i], sizeof id[i], "a%02d", i);
        rows[i] = (pod_roster_row_t){.id = id[i], .name = id[i], .engine = "claude", .machine = "Mac"};
    }
    pod_ui_init(&U);
    pod_ui_link(&U, true);
    pod_ui_roster(&U, rows, agents);
    C->ready = C->lines = true;
}

static void live_in_pages(void)
{
    static const int LIMIT[][2] = {{0, 0}, {1, 0}, {6, 0}, {7, 1}, {12, 1}, {13, 2}, {100, 16}};
    for (size_t i = 0; i < sizeof LIMIT / sizeof LIMIT[0]; i++) CHECK(pod_live_max(LIMIT[i][0]) == LIMIT[i][1] * SIDE);
    feed(13);
    U.nav.screen = POD_LIVE;
    render();
    CHECK(U.frame.hit_count == 6);
    drag(300, 200);
    CHECK(U.nav.live_y == SIDE && U.frame.hit_count == 6);   // a stroke of 100 px goes on by a whole page
    drag(300, 200);
    CHECK(U.nav.live_y == 2 * SIDE && U.frame.hit_count == 1);
    drag(300, 200);
    CHECK(U.nav.live_y == 2 * SIDE);
    drag(20, 120);   // the first row of the glass is a key's, and no line of apps
    CHECK(U.nav.live_y == SIDE);
    // The key of a line comes into sight, on whatever page it is.
    C->talk = true;
    for (int i = 0; i < 13; i++) {
        const char *id = U.model.agents[i].id;
        snprintf(C->line, sizeof C->line, "%s", id);
        render();
        bool seen = false;
        for (int k = 0; k < U.frame.hit_count; k++) seen |= !strcmp(U.frame.hits[k].id, id);
        CHECK(seen && U.nav.live_y % SIDE == 0);
    }
}

static void one_decision_a_screen(void)
{
    static decision_t list[DEC_MAX];
    for (int i = 0; i < DEC_MAX; i++) snprintf(list[i].id, sizeof list[i].id, "d%02d", i);
    feed(1);
    decisions_t *l = &U.model.decisions;
    decisions_set(l, list, 4);
    U.nav.screen = POD_DECISIONS;
    pod_ui_clock_tick(&U, now);
    render();
    CHECK(l->rows == 4 && decisions_max(l) == 3 * SIDE);
    drag(300, 200);
    CHECK(l->offset == SIDE && decisions_y(l, 1, now) == 0);
    drag(200, 300);
    CHECK(l->offset == 0);
    decisions_light(l, "d02");
    now += 1000;
    pod_ui_clock_tick(&U, now);
    now += 1000;
    CHECK(decisions_y(l, 2, now) == 0);
    CHECK((DEC_MAX + 8) * DEC_PITCH <= INT16_MAX);   // a row slides from the last place to the first
}

static bool lies_in_glass(int x, int y, int w, int h)   // all four corners of it
{
    for (int i = 0; i < 4; i++) {
        const int dx = 2 * (i & 1 ? x + w : x) - SIDE, dy = 2 * (i & 2 ? y + h : y) - SIDE;
        if (dx * dx + dy * dy > SIDE * SIDE) return false;
    }
    return true;
}

static void places(void)
{
    feed(6);
    render();
    CHECK(U.frame.hit_count == 1);
    const pod_hit_t *h = &U.frame.hits[0];
    CHECK(h->action == POD_A_CHIEF && h->x == 0 && h->w == SIDE && h->y > 0 && h->y + h->h < SIDE && h->h > SIDE / 2);
    U.nav.screen = POD_LIVE;
    pod_ui_notice(&U, "A notice of so many words that no glass of this size has the room for all of them", now);
    render();
    CHECK(S.count == 2);
    const ht_run_t *pill = &S.runs[0], *line = &S.runs[1];
    CHECK(lies_in_glass(pill->x, pill->y, pill->w, pill->pro_height));
    CHECK(line->x >= pill->x + 20 && line->x + line->w <= pill->x + pill->w - 20);
    ht_scene_clear(&S, 0);
    ph_chief_sleep(&S);
    CHECK(S.count == 1 && abs(2 * S.runs[0].x + S.runs[0].w - SIDE) <= 3 && lies_in_glass(S.runs[0].x, S.runs[0].y, S.runs[0].w, S.runs[0].pro_height));
}

static void small_arena(void)   // more pets than it holds: it starts over, and never runs past its end
{
    static uint16_t px[SIDE * SIDE];
    static uint16_t arena[BAKE_ARENA_PX];   // a build that sets its size gives it too. Until then nothing is baked
    static uint16_t plain[SIDE * SIDE];
    ht_scene_clear(&S, ht_rgb(0x03060B));
    CHECK(pod_cell_flat(&S, 10, 10, &ht_pets[0].cells[0], 5, S.background));
    ht_raster(&S, (ht_rect_t){0, 0, SIDE, SIDE}, plain);
    CHECK(pod_cell_bakes() == 0);
    pod_cell_bake_into(arena);
    ht_raster(&S, (ht_rect_t){0, 0, SIDE, SIDE}, px);
    CHECK(pod_cell_bakes() == 1 && !memcmp(px, plain, sizeof px));
    for (unsigned i = 0; i < ht_pet_count; i++) {
        for (unsigned zoom = 5; zoom < 8; zoom++) {
            ht_scene_clear(&S, ht_rgb(0x03060B));
            CHECK(pod_cell_flat(&S, 10, 10, &ht_pets[i].cells[0], zoom, S.background));
            ht_raster(&S, (ht_rect_t){0, 0, SIDE, SIDE}, px);
            CHECK(pod_cell_bake_px() <= BAKE_ARENA_PX);
        }
    }
    CHECK(pod_cell_bakes() > 0);
}

int main(void)
{
    live_in_pages();
    one_decision_a_screen();
    places();
    small_arena();
    printf("test_sizes: %d checks passed\n", checks);
    return 0;
}
