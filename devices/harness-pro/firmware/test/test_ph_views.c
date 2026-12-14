// Pets views and chrome (ph_*.c): the Update bar, Home's equaliser, every screen's layout and the run counter.
#include <assert.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

#include "pod/app_icons.h"
#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pod/pod_nav.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"


static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)
enum { K_TEXT = 1, K_RECT = 2, K_IMAGE = 3, K_RECT_AA = 4, K_RECT_STROKE = 5 };

static ht_scene_t S;
static pod_out_frame_t F;
static void fresh(void) { memset(&F, 0, sizeof F); ht_scene_clear(&S, ht_rgb(PH_GROUND)); F.scene = &S; }
static const ht_run_t *text_run(const char *t) {
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, t)) return &S.runs[i];
    return NULL;
}
static const ht_run_t *text_prefix(const char *p) { for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && !strncmp(S.runs[i].text, p, strlen(p))) return &S.runs[i]; return NULL; }
static const pod_hit_t *nth_hit(pod_action_t a, int n) { for (int i = 0; i < F.hit_count; i++) if (F.hits[i].action == a && n-- == 0) return &F.hits[i]; return NULL; }
static int hits_of(pod_action_t a) { int n = 0; for (int i = 0; i < F.hit_count; i++) n += F.hits[i].action == a; return n; }
static bool has_page(const pod_nav_t *nav, const pod_model_t *m, int page)
{
    int16_t p[POD_HOME_PAGES_MAX];
    const int n = pod_home_pages(nav, m, p, POD_HOME_PAGES_MAX);
    for (int i = 0; i < n; i++) if (p[i] == page) return true;
    return false;
}

// The scene in S, rastered from empty: every below-1x frame marked for baking (a Codex face or recap pet) got its arena entry (none dropped for want of
// room: a dropped one is resampled every frame), and the arena use is exactly those entries' pixels, within BAKE_ARENA_PX (360 K, pod_draw.c).
static void check_baked(void)
{
    static uint16_t shot[720 * 720];
    pod_cell_bake_reset();
    ht_raster(&S, (ht_rect_t){0, 0, 720, 720}, shot);
    unsigned flat = 0, px = 0;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind != POD_CELL || r->text[0] != 1) continue;
        bool again = false;
        for (int j = 0; j < i; j++) {
            const ht_run_t *o = &S.runs[j];
            again |= o->pro_kind == POD_CELL && o->text[0] == 1 && o->bitmap.asset == r->bitmap.asset && o->w == r->w && o->pro_height == r->pro_height &&
                     o->radius == r->radius && o->text[1] == r->text[1] && o->fg == r->fg;
        }
        if (!again) { flat++; px += (unsigned)r->w * (unsigned)r->pro_height; }
    }
    CHECK(flat > 0 && pod_cell_bakes() == flat && pod_cell_bake_px() == px && px <= 360u * 1024u);
}

// The agent room, Recap and Talk draw on the Harness Max's black (#4900), with no floor shadow under the pet (the Max has none).
static const unsigned BLACK = 0x000000;
static int floor_runs(void)   // the old shadow: a 28 px gradient pill in 12 % black over PH_ROOM_BG
{
    int n = 0;
    for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == POD_GRAD && S.runs[i].pro_height == 28 && S.runs[i].fg == ht_rgb(ph_mix(0x000000, PH_ROOM_BG, 12));
    return n;
}
// The thought bubble's 2 px edge (and its dots'), lifted for the black ground (#4900): runs of that colour, and of the old warm edge.
static int rgb_runs(unsigned rgb) { int n = 0; for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == K_RECT_AA && S.runs[i].fg == ht_rgb(rgb); return n; }
// Page dots (a small anti-aliased pill in the bottom band, y >= 660): Pets has none on any page.
static int dot_runs(void) { int n = 0; for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == K_RECT_AA && (S.runs[i].w == 12 || S.runs[i].w == 11 || S.runs[i].w == 32) && S.runs[i].pro_height <= 12 && S.runs[i].y >= 660; return n; }
static bool centred_run(const ht_run_t *r) { return r && r->x + r->w / 2 >= 360 - 2 && r->x + r->w / 2 <= 360 + 2; }

// Home's Tabs | Apps pill: how many runs sit at (x, y, w, h) with this radius and colour.
static int aa_at(int x, int y, int w, int h, int r, unsigned rgb)
{
    int n = 0;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *u = &S.runs[i];
        n += u->pro_kind == K_RECT_AA && u->x == x && u->y == y && u->w == w && u->pro_height == h && u->radius == r && u->fg == ht_rgb(rgb);
    }
    return n;
}
// The pill's label `t` in ph_sb_22 and `rgb`, centred on x cx within 2 px.
static bool pill_label(const char *t, int cx, unsigned rgb)
{
    const ht_run_t *r = text_run(t);
    if (!r || r->pro_font != &ph_sb_22 || r->fg != ht_rgb(rgb)) return false;
    const int mid = r->x + ht_pro_width(&ph_sb_22, t) / 2;
    return mid >= cx - 2 && mid <= cx + 2;
}
static bool pill_hit(pod_action_t a, int x)
{
    const pod_hit_t *h = nth_hit(a, 0);
    return hits_of(a) == 1 && h->x == x && h->y == 624 && h->w == 180 && h->h == 96 && h->arg == 0 && !h->id[0];
}
// The pill's five runs and two hits, the filled cell on Tabs (it shows on level 2 only).
static void check_pill(void)
{
    CHECK(aa_at(234, 640, 252, 46, 23, PH_BORDER) == 1 && aa_at(236, 642, 248, 42, 21, PH_GROUND) == 1);
    CHECK(aa_at(238, 644, 122, 38, 19, PH_TRACK) == 1 && aa_at(360, 644, 122, 38, 19, PH_TRACK) == 0);
    CHECK(pill_label("Tabs", 299, PH_INK) && pill_label("Apps", 421, PH_MUTED));
    CHECK(pill_hit(POD_A_HOME_TABS, 180) && pill_hit(POD_A_HOME_APPS, 360));
    CHECK(ph_runs(&F) <= HT_RUNS);
}
// No pill: no runs, labels or hits of it (level 1's Harness card has a POD_A_HOME_TABS hit of its own, over the card).
static void check_no_pill(void)
{
    CHECK(aa_at(234, 640, 252, 46, 23, PH_BORDER) == 0 && !text_run("Tabs") && !text_run("Apps"));
    CHECK(hits_of(POD_A_HOME_APPS) == 0 && ph_runs(&F) <= HT_RUNS);
    for (int i = 0; i < F.hit_count; i++) CHECK(F.hits[i].y != 624);
}

// A gradient run at (x, y, w, h) carries exactly top -> bottom (RGB565).
static bool grad_at(int x, int y, int w, int h, uint16_t top, uint16_t bottom)
{
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind != POD_GRAD || r->x != x || r->y != y || r->w != w || r->pro_height != h) continue;
        uint16_t g[2];
        memcpy(g, r->text, sizeof g);
        return g[0] == top && g[1] == bottom;
    }
    return false;
}
// App cards: the main card's gradient.
static bool card_grad(uint16_t top, uint16_t bottom) { return grad_at(90, 56, 540, 560, top, bottom); }
// Image runs whose top sits in y0..y1 (the marks band) and the 12 px state dots there.
static int images_in(int y0, int y1) { int n = 0; for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == K_IMAGE && S.runs[i].y >= y0 && S.runs[i].y <= y1; return n; }
static int dots_in(int y0, int y1) { int n = 0; for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == K_RECT_AA && S.runs[i].w == 12 && S.runs[i].pro_height == 12 && S.runs[i].y >= y0 && S.runs[i].y <= y1; return n; }
static bool no_text_has(const char *part) { for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && strstr(S.runs[i].text, part)) return false; return true; }
// The one POD_A_PICK_APP hit, over the whole card.
static bool pick_hit(int arg, const char *id)
{
    const pod_hit_t *h = nth_hit(POD_A_PICK_APP, 0);
    return hits_of(POD_A_PICK_APP) == 1 && h->x == 90 && h->y == 56 && h->w == 540 && h->h == 560 && h->arg == arg && !strcmp(h->id, id);
}
// The app card's name run: the largest-face text at x 134 on the card's top line.
static const ht_run_t *app_name(void)
{
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind == K_TEXT && r->x == 134 && r->y < 56 + 80 && (r->pro_font == &ph_sb_48 || r->pro_font == &ph_sb_34)) return r;
    }
    return NULL;
}
// A Needs you row as the cable hands it to the model.
static ht_need_t need_row(const char *id, const char *agent, const char *name, const char *engine, const char *text, uint8_t kind, uint8_t act)
{
    ht_need_t r;
    memset(&r, 0, sizeof r);
    snprintf(r.id, sizeof r.id, "%s", id);
    snprintf(r.agent, sizeof r.agent, "%s", agent);
    snprintf(r.name, sizeof r.name, "%s", name);
    snprintf(r.engine, sizeof r.engine, "%s", engine);
    snprintf(r.text, sizeof r.text, "%s", text);
    r.kind = kind;
    r.act = act;
    return r;
}
static int count_kind(int kind) { int n = 0; for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == kind; return n; }
static const ht_run_t *fade_run(bool solid_top)
{
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == POD_FADE && (bool)S.runs[i].text[0] == solid_top) return &S.runs[i];
    return NULL;
}
static bool rect_run(int kind, int x, int y, int w, int h, uint16_t fg)
{
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind == kind && r->x == x && r->y == y && r->w == w && r->pro_height == h && r->fg == fg) return true;
    }
    return false;
}
// The recap's text rows (the ph_rg_36 runs) in drawing order; returns how many there are.
static int recap_texts(const ht_run_t **out, int cap)
{
    int n = 0;
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_rg_36) { if (n < cap) out[n] = &S.runs[i]; n++; }
    return n;
}
// A recap that wraps to exactly n rows under either font: n words, each wider than half a row and no wider than a row.
static void recap_rows(char *out, size_t cap, int n)
{
    size_t pos = 0;
    out[0] = 0;
    for (int i = 0; i < n; i++) {
        char w[32];
        snprintf(w, sizeof w, "Row%02d-of-the-long-recap", i + 1);
        CHECK(ht_pro_width(&ph_rg_36, w) > 266 && ht_pro_width(&ph_rg_36, w) <= 532);
        pos += (size_t)snprintf(out + pos, cap - pos, "%s%s", i ? " " : "", w);
        CHECK(pos < cap);
    }
}
// The top of the recap's bubble (the 600 px wide paper at x 60), or -1 when none is drawn.
static int recap_top(void)
{
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind == K_RECT_AA && r->x == 60 && r->w == 600 && (r->fg == ht_rgb(PH_LETTER) || r->fg == ht_rgb(0xF3D9DA))) return r->y;
    }
    return -1;
}
// Where the hit for action a sits in the frame's list (the later one wins a touch), or -1.
static int hit_index(pod_action_t a) { for (int i = 0; i < F.hit_count; i++) if (F.hits[i].action == a) return i; return -1; }
static bool ends_with_ellipsis(const ht_run_t *r) { const size_t n = strlen(r->text); return n >= 3 && !strcmp(r->text + n - 3, "\xe2\x80\xa6"); }

// ---- #4912: the black screens (and Notices since #4949) draw Codex's black twin; the warm ones (Home, Overview) its warm frames ----
// The palettes of Codex's frames: the twin's (small pet, work, send and ask) and the warm ones they stand in for.
static bool twin_palette(const uint16_t *p)
{
    return p == pod_codex_pet_black.cells[0].palette || p == pod_codex_pet_black.working_scene->frames[0].palette || p == pod_codex_ask_black.frames[0].palette;
}
static bool warm_palette(const uint16_t *p)
{
    return p == pod_codex_pet.cells[0].palette || p == pod_codex_pet.working_scene->frames[0].palette || p == pod_codex_ask.frames[0].palette;
}
// The pet's main frame in S: the first cell run that is not the "?" bubble (NULL when there is none).
static const ht_cell_frame_t *pet_frame(void)
{
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == POD_CELL && S.runs[i].bitmap.asset != &pod_ask_bubble) return S.runs[i].bitmap.asset;
    return NULL;
}
static int cells_with(bool (*pick)(const uint16_t *))
{
    int n = 0;
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == POD_CELL) n += pick(((const ht_cell_frame_t *)S.runs[i].bitmap.asset)->palette);
    return n;
}
static bool in_scene(const void *f, const ht_pet_scene_t *e, unsigned levels)
{
    for (unsigned i = 0; i < levels * e->steps; i++) if (f == &e->frames[e->loop[i]]) return true;
    return false;
}
static int cells_of(const ht_pet_scene_t *e, unsigned levels)
{
    int n = 0;
    for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == POD_CELL && in_scene(S.runs[i].bitmap.asset, e, levels);
    return n;
}
// The pet's frame only, with the twin palette and no warm one anywhere on the screen.
#define CHECK_TWIN() do { CHECK(pet_frame() && twin_palette(pet_frame()->palette) && cells_with(warm_palette) == 0); } while (0)
#define CHECK_WARM() do { CHECK(pet_frame() && warm_palette(pet_frame()->palette) && cells_with(twin_palette) == 0); } while (0)

static void views_test_black_screens_twin(void)
{
    static pod_model_t B;
    static pod_nav_t BN;
    const uint32_t t0 = 5000;
    pod_model_reset(&B);
    pod_model_agents_begin(&B);
    static const char *const ids[] = {"w", "q", "o", "x", "b"};
    for (int i = 0; i < 5; i++) pod_model_agent(&B, ids[i], ids[i], "codex", "Mac Studio");
    pod_model_agents_end(&B);
    cable_swarm_t sw[1];
    memset(sw, 0, sizeof sw);
    snprintf(sw[0].id, SWARM_ID_MAX, "t0");
    snprintf(sw[0].name, CABLE_NAME_MAX, "Room");
    sw[0].panes = sw[0].agents = 5;
    const char *const *lists[1] = {ids};
    uint8_t counts[1] = {5};
    pod_model_swarms(&B, sw, lists, counts, 1, "t0", NULL, 0);
    pod_model_link(&B, true);
    pod_model_turn(&B, "w", "started", NULL, 0, t0);
    pod_model_turn(&B, "q", "started", NULL, 0, t0);
    pod_model_question(&B, "q", "Can I delete 14 old test files?");
    ((pod_agent_t *)pod_model_find(&B, "o"))->state = POD_OFFLINE;
    pod_model_turn(&B, "x", "started", NULL, 0, t0);
    pod_model_turn(&B, "x", "error", NULL, 40, t0);
    pod_model_unread_add(&B, "x", "x", "The migration failed on the dev database.", 40, t0);
    pod_model_turn(&B, "b", "started", NULL, 0, t0);
    pod_model_turn(&B, "b", "done", NULL, 252, t0);
    pod_model_recap(&B, "b", "Done! The checkout test is fixed.", false);
    pod_model_clock(&B, t0);
#define BROOM(id, v) do { pod_nav_init(&BN); BN.depth = 3; BN.stack[0].view = POD_V_TABS; BN.stack[1].view = POD_V_TAB; \
        snprintf(BN.stack[1].tab_id, SWARM_ID_MAX, "t0"); BN.stack[2].view = (v); snprintf(BN.stack[2].agent, ID_MAX, "%s", id); } while (0)
    for (uint32_t t = t0; t < t0 + 3000; t += 333) {
        BROOM("w", POD_V_AGENT); fresh(); ph_view_agent(&F, &BN, &B, t); CHECK_TWIN();   // the room: working
        CHECK(ph_room_scene(&B, pod_model_find(&B, "w")) == POD_SCENE_WORK);
        BROOM("q", POD_V_AGENT); fresh(); ph_view_agent(&F, &BN, &B, t); CHECK_TWIN();   // asking, with its "?"
        CHECK(ph_room_scene(&B, pod_model_find(&B, "q")) == POD_SCENE_ASK);
        BROOM("o", POD_V_AGENT); fresh(); ph_view_agent(&F, &BN, &B, t); CHECK_TWIN();   // offline: resting
        fresh(); ph_talk_scene(&F, "codex", "w", true, t0, t); CHECK_TWIN();             // Talk, sending
        BROOM("x", POD_V_RECAP); fresh(); ph_view_recap(&F, &BN, &B, t); CHECK_TWIN();   // the Recap of a failed agent: resting
        // Talk, listening: listen was re-baked over black in place, so it has no twin
        fresh(); ph_talk_scene(&F, "codex", "w", false, t0, t);
        CHECK(cells_with(twin_palette) == 0 && cells_with(warm_palette) == 0);
        CHECK(cells_of(pod_codex_pet.listening_scene, HT_PET_SCENE_LEVELS) == 1);
        BROOM("b", POD_V_RECAP); fresh(); ph_view_recap(&F, &BN, &B, t);                // the Recap of a finished agent: relaxing, the one set
        CHECK(cells_of(pod_codex_pet.relaxing_scene, 1) == 1 && cells_with(twin_palette) == 0 && cells_with(warm_palette) == 0);
    }
    // Notices is black too (#4949): its face is the twin's REST frame. The Home Working card keeps the warm frames.
    pod_nav_init(&BN);
    BN.depth = 2; BN.stack[0].view = POD_V_TABS; BN.stack[1].view = POD_V_INBOX;
    fresh(); ph_view_inbox(&F, &BN, &B, t0); CHECK_TWIN();
    pod_nav_init(&BN);
    BN.stack[0].scroll = POD_HOME_WORKING;
    BN.work_page = 0;
    fresh(); ph_view_home(&F, &BN, &B, t0); CHECK_WARM();
#undef BROOM
}

// PM addition a: the Recap and Notices of one failed Codex agent, back and forth. The Recap bakes the twin's REST frames over black, the Notices
// face (black since #4949) the twin's too, at its own size: they bake apart, and the cache never starts over.
static const ht_cell_frame_t *baked_frame(void)
{
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == POD_CELL && S.runs[i].text[0] == 1) return S.runs[i].bitmap.asset;
    return NULL;
}
static void views_test_recap_notices_bake(void)
{
    static pod_model_t B;
    static pod_nav_t recap, notices;
    static uint16_t shot[720 * 720];
    const uint32_t t0 = 5000;
    pod_model_reset(&B);
    pod_model_agents_begin(&B);
    pod_model_agent(&B, "x", "broken", "codex", "Mac Studio");
    pod_model_agents_end(&B);
    pod_model_link(&B, true);
    pod_model_turn(&B, "x", "started", NULL, 0, t0);
    pod_model_turn(&B, "x", "error", NULL, 40, t0);
    pod_model_unread_add(&B, "x", "broken", "The migration failed on the dev database.", 40, t0);
    pod_model_clock(&B, t0);
    const pod_unread_t *u = pod_model_unread_find(&B, "x");
    CHECK(u && u->kind == POD_UNREAD_FAILED);
    pod_nav_init(&recap);
    recap.depth = 3; recap.stack[0].view = POD_V_TABS; recap.stack[1].view = POD_V_TAB; recap.stack[2].view = POD_V_RECAP;
    snprintf(recap.stack[2].agent, ID_MAX, "x");
    pod_nav_init(&notices);
    notices.depth = 2; notices.stack[0].view = POD_V_TABS; notices.stack[1].view = POD_V_INBOX;
    // t: the REST loop's first step, the frame the Notices face (clock 0) shows
    const ht_pet_t *p = &pod_codex_pet;
    const uint32_t step = p->step_ms[HT_PET_IDLE] < POD_PH_ANIM_MS ? POD_PH_ANIM_MS : p->step_ms[HT_PET_IDLE];
    const uint32_t t = 100u * ht_pet_steps(p) * step;
#define RASTER_RECAP(at) do { fresh(); ph_view_recap(&F, &recap, &B, (at)); ht_raster(&S, (ht_rect_t){0, 0, 720, 720}, shot); } while (0)
#define RASTER_NOTICES(at) do { fresh(); ph_view_inbox(&F, &notices, &B, (at)); ht_raster(&S, (ht_rect_t){0, 0, 720, 720}, shot); } while (0)
    pod_cell_bake_reset();
    RASTER_RECAP(t);
    const ht_cell_frame_t *fr = baked_frame();
    CHECK(pod_cell_bakes() == 1 && fr && fr->palette == pod_codex_pet_black.cells[0].palette);
    RASTER_NOTICES(t);
    const ht_cell_frame_t *fn = baked_frame();
    CHECK(pod_cell_bakes() == 2 && fn && fn->palette == pod_codex_pet_black.cells[0].palette && fn->cells == fr->cells);   // the twin too (#4949), at its own size
    const ht_cell_frame_t *seen[64];
    unsigned distinct = 0, made = 0;
    for (int lap = 0; lap < 3; lap++) {
        for (uint32_t d = 0; d <= 2000; d += 66) {
            RASTER_RECAP(t + d);
            const ht_cell_frame_t *f = baked_frame();
            CHECK(f && f->palette == pod_codex_pet_black.cells[0].palette);
            bool known = false;
            for (unsigned i = 0; i < distinct; i++) known |= seen[i] == f;
            if (!known) { CHECK(distinct < 64); seen[distinct++] = f; }
            RASTER_NOTICES(t + d);
            CHECK(baked_frame() == fn);
        }
        if (lap == 0) made = pod_cell_bakes();
    }
    printf("recap <-> notices: %u baked frames (%u recap + 1 notices), %u px of the %u arena\n", made, distinct, pod_cell_bake_px(), 360u * 1024u);
    CHECK(pod_cell_bakes() == made && made == distinct + 1 && made <= 64 && pod_cell_bake_px() <= 360u * 1024u);
#undef RASTER_RECAP
#undef RASTER_NOTICES
}

// #4949: the Needs you card is on black. Unlinked, its buttons are dimmed: mixed 40 % over that black. A row whose engine has no
// logo gets the ">_" box filled with the black.
static void views_test_need_black(void)
{
    static pod_model_t B;
    static pod_nav_t BN;
    pod_model_reset(&B);
    pod_model_needs_on(&B, true, true);
    const ht_need_t row[] = {need_row("n1", "a1", "billing", "mystery", "Map XBT to BTC tonight?", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY)};
    pod_model_needs(&B, row, 1, 1, 1000);
    CHECK(ht_needs_open(&B.needs, "n1", false, 1000));
    pod_model_link(&B, false);
    pod_nav_init(&BN);
    BN.depth = 1; BN.stack[0].view = POD_V_TABS; BN.card.up = true;
    fresh(); ph_view_need(&F, &BN, &B, 5000);
    CHECK(S.background == ht_rgb(BLACK));
    CHECK(rect_run(K_RECT_AA, 60, 604, 290, 84, ht_rgb(ph_mix(0x3EE05B, BLACK, 40))) && rect_run(K_RECT_AA, 63, 607, 284, 78, ht_rgb(ph_mix(0x1D3320, BLACK, 40))));
    CHECK(rect_run(K_RECT_AA, 370, 604, 290, 84, ht_rgb(ph_mix(PH_BORDER, BLACK, 40))) && rect_run(K_RECT_AA, 372, 606, 286, 80, ht_rgb(ph_mix(PH_RAISED, BLACK, 40))));
    CHECK(text_run("Reply") && text_run("Reply")->fg == ht_rgb(ph_mix(0x3EE05B, BLACK, 40)) && text_run("Clarify")->fg == ht_rgb(ph_mix(PH_INK, BLACK, 40)));
    int boxes = 0;
    for (int i = 0; i < S.count; i++) {
        uint16_t fill;
        memcpy(&fill, S.runs[i].text, sizeof fill);
        boxes += S.runs[i].pro_kind == K_RECT_STROKE && S.runs[i].w == 44 && S.runs[i].pro_height == 44 && fill == ht_rgb(BLACK);
    }
    CHECK(boxes == 1);
}

// ---- The Needs mode's calm screens (ph_needs_calm.c): StandBy and Orbit, while nothing waits ----
static pod_model_t CM;
static pod_nav_t CN;
// Four agents working (Claude, Codex, Muse, Claude), one done, one asking; linked; the wall at 10:42 on Wed 9 Dec (UTC, 24-hour).
static void calm_model(pod_calm_t calm)
{
    pod_model_reset(&CM);
    pod_model_agents_begin(&CM);
    static const char *const id[6] = {"w1", "w2", "w3", "w4", "d1", "a1"}, *const eng[6] = {"claude", "codex", "muse", "claude", "codex", "claude"};
    for (int i = 0; i < 6; i++) pod_model_agent(&CM, id[i], id[i], eng[i], "Mac");
    pod_model_agents_end(&CM);
    for (int i = 0; i < 6; i++) pod_model_turn(&CM, id[i], "activity", "Working", 10, 1000);
    pod_model_turn(&CM, "d1", "done", NULL, 0, 1000);
    pod_model_question(&CM, "a1", "Ship it?");
    pod_model_link(&CM, true);
    pod_model_wall(&CM, 1796812920u, 0, true, 0);
    pod_nav_init(&CN);
    CN.calm = calm;
}
// Orbit with nobody working: Claude asleep.
static void calm_asleep(void)
{
    calm_model(POD_CALM_ORBIT);
    pod_model_question_close(&CM, "a1");
    for (int i = 0; i < CM.agent_count; i++) pod_model_turn(&CM, CM.agents[i].id, "done", NULL, 0, 2000);
}
static void calm_on(ht_scene_t *s, uint32_t now) { memset(&F, 0, sizeof F); ht_scene_clear(s, ht_rgb(PH_GROUND)); F.scene = s; ph_needs_calm(&F, &CN, &CM, now); }
static void calm_at(uint32_t now) { calm_on(&S, now); }
static uint32_t scene_hash(void)
{
    uint32_t h = 2166136261u;
    for (int i = 0; i < S.count; i++)
        for (size_t k = 0; k < sizeof S.runs[i]; k++) h = (h ^ ((const unsigned char *)&S.runs[i])[k]) * 16777619u;
    return h;
}
// A moving calm scene (#5086): it wakes on the 33 ms frame (POD_PET_STEP_MS), never between, and every frame draws something new (a
// motion stepped coarser than the frame, as Orbit's dots once moved in whole degrees, every 67 ms, would gain nothing from it).
// It is drawn from the clock alone, so the scene at a time is the same whatever frames came before it (33 ms apart or 66): the
// faster frame makes it smoother, never faster.
static void calm_moves_every_frame(void)
{
    for (uint32_t t = 1000; t < 1400; t += 7) {
        const uint32_t ms = ph_needs_calm_next_ms(&CN, &CM, t);
        CHECK(ms >= 1 && ms <= POD_PET_STEP_MS && (t + ms) % POD_PET_STEP_MS == 0);
    }
    const uint32_t end = 99 * POD_PH_ANIM_MS;
    uint32_t prev = 0, at_end[2];
    int same = 0;
    for (int cadence = 0; cadence < 2; cadence++) {
        const uint32_t step = cadence ? POD_PH_ANIM_MS : POD_PET_STEP_MS;
        for (uint32_t t = end - 30 * step; t <= end; t += step) {
            calm_at(t);
            const uint32_t h = scene_hash();
            if (!cadence && t > end - 30 * step) same += h == prev;
            prev = h;
        }
        at_end[cadence] = prev;
    }
    CHECK(same <= 1);   // (StandBy's colon alone may hold one frame as its fade turns)
    calm_at(end);
    CHECK(at_end[0] == at_end[1] && at_end[0] == scene_hash());
}
// The text runs drawn in one face, joined in drawing order ("10" ":" "42" reads "10:42").
static const char *face_text(const ht_pro_font_t *f)
{
    static char out[64];
    out[0] = 0;
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == f) strncat(out, S.runs[i].text, sizeof out - strlen(out) - 1);
    return out;
}
static int text_runs(void) { return count_kind(K_TEXT); }
// The full rings (pod_arc runs) centred on (cx, cy): how many, and the largest band radius in px.
static int rings_at(int cx, int cy, int *max_r)
{
    int n = 0;
    if (max_r) *max_r = 0;
    for (int i = 0; i < S.count; i++) {
        if (S.runs[i].pro_kind != POD_ARC) continue;
        int16_t c[2]; uint16_t rw[2];
        memcpy(c, S.runs[i].text, sizeof c);
        memcpy(rw, S.runs[i].text + 4, sizeof rw);
        if (c[0] != cx * 16 || c[1] != cy * 16) continue;
        n++;
        if (max_r && rw[0] / 16 > *max_r) *max_r = rw[0] / 16;
    }
    return n;
}
// Orbit's dots: anti-aliased circles 16..22 px across in an engine's colour, their centres on the outer ring (r 199 +- 2 around (360, 360)).
static int orbit_dots(int *first_x)
{
    int n = 0;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind != K_RECT_AA || r->w != r->pro_height || r->w < 16 || r->w > 22 || r->radius != r->w / 2) continue;
        unsigned c1, c2;
        bool engine = false;
        static const char *const engines[3] = {"claude", "codex", "muse"};
        for (int e = 0; e < 3; e++) { ph_engine_tint(engines[e], &c1, &c2); engine |= r->fg == ht_rgb(c1); }
        const int dx = r->x + r->w / 2 - 360, dy = r->y + r->w / 2 - 360, d2 = dx * dx + dy * dy;
        if (!engine || d2 < 196 * 196 || d2 > 202 * 202) continue;
        if (n++ == 0 && first_x) *first_x = r->x;
    }
    return n;
}
static bool centred_text(const char *t, const ht_pro_font_t *f, unsigned rgb)
{
    const ht_run_t *r = text_run(t);
    return r && r->pro_font == f && r->fg == ht_rgb(rgb) && abs(r->x + ht_pro_width(f, t) / 2 - 360) <= 2;
}
// A text run's cell centred on cy within 2 px of its lowercase band (ph_text's rule).
static bool text_on(const char *t, int cy) { const ht_run_t *r = text_run(t); return r && abs(r->y + r->pro_font->height * 15 / 32 - cy) <= 2; }
// The pet's run (its small pet's frame, one cell run), or NULL.
static const ht_run_t *pet_run(void)
{
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == POD_CELL) return &S.runs[i];
    return NULL;
}
// The "z" drawn in face f, or NULL.
static const ht_run_t *z_in(const ht_pro_font_t *f)
{
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, "z") && S.runs[i].pro_font == f) return &S.runs[i];
    return NULL;
}
static bool inside(ht_rect_t r, int x, int y, int w, int h) { return r.x >= x && r.y >= y && r.x + r.w <= x + w && r.y + r.h <= y + h; }

static void views_test_needs_calm(void)
{
    static const char *const HINT[3] = {NULL, "Check the USB cable.", "Open Harness on your computer."};
    // The hint's two lines live once: NULL without a hint
    CHECK(ph_link_hint_line(POD_HINT_NONE) == NULL);
    CHECK(!strcmp(ph_link_hint_line(POD_HINT_NO_COMPUTER), HINT[1]) && !strcmp(ph_link_hint_line(POD_HINT_OPEN_APP), HINT[2]));

    // standby_text: the time in ph_num_230 (hours, the colon, minutes), the date, the equaliser and "4 working", on black
    calm_model(POD_CALM_STANDBY);
    calm_at(0);
    CHECK(S.background == ht_rgb(0x000000) && F.hit_count == 0 && ph_runs(&F) <= HT_RUNS);
    CHECK(!strcmp(face_text(&ph_num_230), "10:42") && text_run("10") && text_run(":") && text_run("42"));
    CHECK(text_run("10")->fg == ht_rgb(0xFFFFFF) && text_run("42")->fg == ht_rgb(0xFFFFFF));
    {   // the time centred on x 360 and inside y 140..400; the colon between its digits
        const ht_run_t *h = text_run("10"), *c = text_run(":"), *mm = text_run("42");
        const int left = h->x, right = mm->x + ht_pro_width(&ph_num_230, "42");
        CHECK(abs((left + right) / 2 - 360) <= 3 && c->x >= h->x + ht_pro_width(&ph_num_230, "10") - 1 && mm->x >= c->x + ht_pro_width(&ph_num_230, ":") - 1);
        CHECK(h->y + 230 - 167 >= 138 && h->y + 230 <= 400);   // the digits (baseline 230 down the cell, 167 px tall) sit in the slot
    }
    CHECK(centred_text("Wed 9 Dec", &ph_sb_30, 0x8E8E93) && text_on("Wed 9 Dec", 442));
    {   // "4 working" in ph_rg_28 #d1d1d6 after the equaliser (four green bars), the pair centred on x 360 in y 496..536
        const ht_run_t *w = text_run("4 working");
        CHECK(w && w->pro_font == &ph_rg_28 && w->fg == ht_rgb(0xD1D1D6) && text_on("4 working", 516));
        int bars = 0, bx = 999;
        for (int i = 0; i < S.count; i++)
            if (S.runs[i].pro_kind == K_RECT && S.runs[i].fg == ht_rgb(PH_ROOM_GREEN) && S.runs[i].w == 5 && S.runs[i].y >= 496 && S.runs[i].y + S.runs[i].pro_height <= 536) {
                bars++; if (S.runs[i].x < bx) bx = S.runs[i].x;
            }
        CHECK(bars == 4 && bx < w->x && abs((bx + w->x + ht_pro_width(&ph_rg_28, "4 working")) / 2 - 360) <= 3);
    }
    CHECK(!text_run("All clear") && no_text_has("Check") && no_text_has("Open"));
    // the colon breathes: full ink at 0, a quarter over black at 1 s, full again at 2 s
    CHECK(text_run(":")->fg == ht_rgb(0xFFFFFF));
    calm_at(1000); CHECK(text_run(":")->fg == ht_rgb(ph_mix(0xFFFFFF, 0x000000, 25)) && text_run("10")->fg == ht_rgb(0xFFFFFF));
    calm_at(500);  { const uint16_t mid = text_run(":")->fg; CHECK(mid != ht_rgb(0xFFFFFF) && mid != ht_rgb(ph_mix(0xFFFFFF, 0x000000, 25))); }
    calm_at(2000); CHECK(text_run(":")->fg == ht_rgb(0xFFFFFF));
    calm_moves_every_frame();   // the colon breathes, the equaliser beats
    // the clock runs on: 61 s later it reads 10:43; 12-hour time with the offset of Vietnam reads 5:42, no AM or PM
    calm_at(61000); CHECK(!strcmp(face_text(&ph_num_230), "10:43"));
    pod_model_wall(&CM, 1796812920u, 420, false, 0);
    calm_at(0); CHECK(!strcmp(face_text(&ph_num_230), "5:42") && no_text_has("AM") && no_text_has("PM"));
    pod_model_wall(&CM, 1796812920u, 0, true, 0);

    // unlinked_standby_keeps_clock_drops_working (D23): the time and date stay; the hint line takes the working line's place
    for (int h = 0; h < 3; h++) {
        pod_model_link(&CM, false);
        CM.hint = (pod_link_hint_t)h;
        calm_at(0);
        CHECK(!strcmp(face_text(&ph_num_230), "10:42") && text_run("Wed 9 Dec") && no_text_has("working"));
        CHECK(count_kind(K_RECT) == 0);   // no equaliser
        if (HINT[h]) CHECK(centred_text(HINT[h], &ph_rg_28, PH_MUTED) && text_on(HINT[h], 516) && text_runs() == 5);
        else CHECK(text_runs() == 4);
        CHECK(!text_run("All clear"));
    }
    pod_model_link(&CM, true);   // the drop closed a1's question, so a1 works on: five now
    calm_at(0); CHECK(pod_home_working(&CM) == 5 && text_run("5 working") && no_text_has("Check") && no_text_has("Open"));

    // standby_at_zero_working_is_time_and_date (D24): nobody working, linked: only the time and the date, no equaliser, no line, no new words
    for (int i = 0; i < 5; i++) pod_model_turn(&CM, (const char *[]){"w1", "w2", "w3", "w4", "a1"}[i], "done", NULL, 0, 1000);
    calm_at(0);
    CHECK(pod_home_working(&CM) == 0 && CM.linked && !strcmp(face_text(&ph_num_230), "10:42") && text_run("Wed 9 Dec"));
    CHECK(text_runs() == 4 && count_kind(K_RECT) == 0 && no_text_has("working") && F.hit_count == 0 && S.background == ht_rgb(0x000000));
    calm_moves_every_frame();   // the colon still breathes
    // the first working agent brings the line and the equaliser back
    pod_model_turn(&CM, "w2", "started", NULL, 0, 2000);
    calm_at(0);
    CHECK(text_run("1 working") && text_on("1 working", 516) && count_kind(K_RECT) == 4 && text_runs() == 5);

    // orbit_dots_count_working_agents: two rings (400 and 260 across, centred on (360, 360)), a dot per working agent, the count over
    // "working", the pair's ink (y 300..419) centred on the rings' y 360; no "All clear", nothing else
    calm_model(POD_CALM_ORBIT);
    calm_at(0);
    {
        int x0 = 0;
        CHECK(S.background == ht_rgb(0x000000) && F.hit_count == 0 && ph_runs(&F) <= HT_RUNS);
        CHECK(rings_at(360, 360, NULL) == 2 && orbit_dots(&x0) == 4 && pet_run() == NULL);
        CHECK(centred_text("4", &ph_num_96, 0xFFFFFF) && text_run("4")->y + ph_num_96.height * 8 / 11 == 370);   // the count's baseline
        CHECK(centred_text("working", &ph_sb_26, 0x8E8E93) && text_on("working", 404) && text_runs() == 2);
        CHECK(no_text_has("All clear") && no_text_has("z"));
        int arcs[2] = {0, 0}, r = 0;
        for (int i = 0; i < S.count; i++) {
            if (S.runs[i].pro_kind != POD_ARC) continue;
            arcs[0] += S.runs[i].fg == ht_rgb(0x2C2C2E);
            arcs[1] += S.runs[i].fg == ht_rgb(0x1C1C1E);
        }
        CHECK(arcs[0] == 1 && arcs[1] == 1 && rings_at(360, 360, &r) == 2 && r == 199);
        int x1 = 0;
        calm_at(6000);   // a quarter of the 24 s round: the dots have moved on
        CHECK(orbit_dots(&x1) == 4 && x1 != x0);
        calm_moves_every_frame();   // the dots go round
    }
    pod_model_turn(&CM, "w4", "done", NULL, 0, 1000);   // three working: three dots, "3"
    calm_at(0); CHECK(orbit_dots(NULL) == 3 && text_run("3") && !text_run("4") && pet_run() == NULL);

    // asleep_eyes_from_the_art: the eye boxes ph.h names are the frame's eyes, every cell of the face around them the body's colour,
    // the right eye PH_CALM_EYE_GAP further on, each dark in its middle
    {
        const ht_pet_t *p = pod_pet_for("claude");
        const ht_cell_frame_t *fr = &p->cells[p->loops[HT_PET_IDLE][0].frame];
        CHECK(fr->cell == 1);   // a cell is a px at 1x
        const int mid = PH_CALM_EYE_ROW + PH_CALM_EYE_H / 2;
        const uint8_t body = ht_cell_at(fr, PH_CALM_EYE_COL - 1, mid);
        for (int e = 0; e < 2; e++) {
            const int col = PH_CALM_EYE_COL + e * PH_CALM_EYE_GAP;
            int x0 = 999, y0 = 999, x1 = -1, y1 = -1;
            for (int r = PH_CALM_EYE_ROW - 4; r < PH_CALM_EYE_ROW + PH_CALM_EYE_H + 4; r++)
                for (int c = col - 4; c < col + PH_CALM_EYE_W + 4; c++)
                    if (ht_cell_at(fr, c, r) != body) { x0 = c < x0 ? c : x0; y0 = r < y0 ? r : y0; x1 = c > x1 ? c : x1; y1 = r > y1 ? r : y1; }
            CHECK(x0 == col && y0 == PH_CALM_EYE_ROW && x1 == col + PH_CALM_EYE_W - 1 && y1 == PH_CALM_EYE_ROW + PH_CALM_EYE_H - 1);
            const uint16_t eye = pod_palette_rgb(fr->palette[ht_cell_at(fr, col + PH_CALM_EYE_W / 2, mid)]);
            CHECK((eye >> 11) < 8 && ((eye >> 5) & 63) < 16 && (eye & 31) < 8);   // dark: under a quarter of each channel
        }
    }

    // asleep_claude_breathes_with_eyes_shut (nobody working, linked): the rings, the pet at 1x with its ink centred on y 372 and column
    // 359, each eye covered in the body's colour and shut with a 13 x 4 lid 10 rows down; 2 px higher from 2 s to 4 s; no dot, count or
    // words but z's
    calm_asleep();
    CHECK(pod_home_working(&CM) == 0 && CM.linked);
    {
        const ht_pet_t *p = pod_pet_for("claude");
        const ht_cell_frame_t *fr = &p->cells[p->loops[HT_PET_IDLE][0].frame];
        const int mid = PH_CALM_EYE_ROW + PH_CALM_EYE_H / 2;
        const uint16_t body = pod_palette_rgb(fr->palette[ht_cell_at(fr, PH_CALM_EYE_COL - 1, mid)]);
        const uint16_t dark = pod_palette_rgb(fr->palette[ht_cell_at(fr, PH_CALM_EYE_COL + PH_CALM_EYE_W / 2, mid)]);
        static const struct { uint32_t t; int y; } BREATH[6] = {{0, 322}, {1999, 322}, {2000, 320}, {3999, 320}, {4000, 322}, {6500, 320}};
        for (int b = 0; b < 6; b++) {
            calm_at(BREATH[b].t);
            const ht_run_t *pet = pet_run();
            CHECK(pet && pet->x == 287 && pet->y == BREATH[b].y && pet->w == fr->cols && pet->pro_height == fr->rows);
            CHECK(S.background == ht_rgb(0x000000) && F.hit_count == 0 && ph_runs(&F) <= HT_RUNS && rings_at(360, 360, NULL) == 2);
            CHECK(orbit_dots(NULL) == 0 && count_kind(K_RECT_AA) == 0 && no_text_has("working") && no_text_has("All clear"));
            for (int i = 0; i < S.count; i++) CHECK(S.runs[i].pro_kind != K_TEXT || !strcmp(S.runs[i].text, "z"));
            const int y = BREATH[b].y;
            CHECK(rect_run(K_RECT, 324, y + 13, 11, 16, body) && rect_run(K_RECT, 323, y + 23, 13, 4, dark));   // the left eye, shut
            CHECK(rect_run(K_RECT, 384, y + 13, 11, 16, body) && rect_run(K_RECT, 383, y + 23, 13, 4, dark));   // the right one
            CHECK(count_kind(K_RECT) == 4);
        }
        calm_at(0);   // the pet's ink, rows 1..98 and all 145 columns of the frame, is centred on y 372 and column 359
        CHECK(pet_run()->y + 1 + 98 / 2 == 372 && pet_run()->x + fr->cols / 2 == 359);
    }
    // asleep_three_zs_drift_and_fade: z k starts 2k s later, centre (430, 290) -> (464, 226) over 6 s, ink 0 -> 90 % at 1.2 s -> 0; its face
    // ph_sb_22, ph_sb_26, ph_sb_34 by the third of its drift, so they always show small, middle and large from the bottom up
    calm_at(1200);   // z0 at its peak, 1.2 s in (sb_22); z2 3.2 s in (sb_26); z1 5.2 s in (sb_34)
    {
        const ht_run_t *a = z_in(&ph_sb_22), *b = z_in(&ph_sb_26), *c = z_in(&ph_sb_34);
        CHECK(a && b && c && text_runs() == 3);
        CHECK(a->fg == ht_rgb(ph_mix(0x8E8E93, 0x000000, 90)));
        CHECK(abs(a->x + ht_pro_width(&ph_sb_22, "z") / 2 - (430 + 34 * 1200 / 6000)) <= 1 && abs(a->y + a->pro_font->height * 15 / 32 - (290 - 12)) <= 2);
        CHECK(b->fg == ht_rgb(ph_mix(0x8E8E93, 0x000000, 90 * 2800 / 4800)) && c->fg == ht_rgb(ph_mix(0x8E8E93, 0x000000, 90 * 800 / 4800)));
        CHECK(a->y > b->y && b->y > c->y && a->x < b->x && b->x < c->x);   // rising and drifting right with age
    }
    calm_at(0);   // z0 starts at 0 ink: not drawn; the other two are mid-drift
    CHECK(text_runs() == 2 && !z_in(&ph_sb_22) && z_in(&ph_sb_26) && z_in(&ph_sb_34));
    calm_at(5999);   // drawn as its step, 5.8 s: z0 near its end, ink 90 * 200 / 4800: 3 %, still drawn
    CHECK(text_runs() == 3 && z_in(&ph_sb_34)->fg == ht_rgb(ph_mix(0x8E8E93, 0x000000, 90 * 200 / 4800)));
    // asleep_steps_every_200_ms: the next frame is the next 200 ms step, not the 33 ms frame (an asleep frame costs ~0.43 ms on the
    // device); every frame within a step is the same pixels, and the next step moves the z's
    {
        static const uint32_t NOW[7] = {0, 10, 199, 200, 1234, 5999, UINT32_MAX};
        for (int i = 0; i < 7; i++) CHECK(ph_needs_calm_next_ms(&CN, &CM, NOW[i]) == 200 - NOW[i] % 200);
        CHECK(ph_needs_calm_next_ms(&CN, &CM, 200) == 200 && ph_needs_calm_next_ms(&CN, &CM, UINT32_MAX) == 105);
        static uint16_t step[720 * 720], later[720 * 720];
        static const uint32_t T[3] = {1200, 2400, 4600};   // three z's showing in each
        for (int i = 0; i < 3; i++) {
            calm_at(T[i]);
            CHECK(text_runs() == 3);
            ht_raster(&S, (ht_rect_t){0, 0, 720, 720}, step);
            calm_at(T[i] + 199);
            ht_raster(&S, (ht_rect_t){0, 0, 720, 720}, later);
            CHECK(!memcmp(step, later, sizeof step));
            calm_at(T[i] + 200);
            ht_raster(&S, (ht_rect_t){0, 0, 720, 720}, later);
            CHECK(memcmp(step, later, sizeof step) != 0);
        }
    }

    // asleep_redraws_only_its_box: everything but the two rings (runs 0 and 1, the same on every frame) lies in the sleeping box (ph.h:
    // 188 x 218 px at (286, 204)), and the damage between two asleep frames (each beat over 12 s, and frames a second apart) never leaves
    // it: only that box is rasterised
    {
        enum { PH_CALM_SLEEP_X = 286, PH_CALM_SLEEP_Y = 204, PH_CALM_SLEEP_W = 188, PH_CALM_SLEEP_H = 218 };   // x, y, w, h on the glass
        static ht_scene_t A;
        for (uint32_t t = 0; t < 12000; t += 7) {
            calm_at(t);
            CHECK(S.runs[0].pro_kind == POD_ARC && S.runs[1].pro_kind == POD_ARC);
            for (int i = 2; i < S.count; i++) CHECK(inside(ht_run_bounds(&S.runs[i]), PH_CALM_SLEEP_X, PH_CALM_SLEEP_Y, PH_CALM_SLEEP_W, PH_CALM_SLEEP_H));
        }
        uint32_t most = 0;
        for (uint32_t t = 0; t < 12000; t += POD_PH_ANIM_MS) {
            for (uint32_t gap = POD_PH_ANIM_MS; gap <= 1000; gap += 1000 - POD_PH_ANIM_MS) {
                calm_on(&A, t);
                calm_on(&S, t + gap);
                ht_damage_t d;
                ht_damage(&A, &S, &d);
                for (int i = 0; i < d.count; i++) CHECK(inside(d.rect[i], PH_CALM_SLEEP_X, PH_CALM_SLEEP_Y, PH_CALM_SLEEP_W, PH_CALM_SLEEP_H));
                if (gap == POD_PH_ANIM_MS && d.pixels > most) most = d.pixels;
            }
        }
        CHECK(most > 0 && most <= PH_CALM_SLEEP_W * PH_CALM_SLEEP_H);
    }

    // unlinked_draws_rings_and_hint_only (D23): no dot, count or pet (asleep or not), the hint on y 640, or nothing there without one;
    // still until a feed redraws it
    for (int asleep = 0; asleep < 2; asleep++)
        for (int h = 0; h < 3; h++) {
            if (asleep) calm_asleep(); else calm_model(POD_CALM_ORBIT);
            pod_model_link(&CM, false);
            CM.hint = (pod_link_hint_t)h;
            calm_at(1234);
            CHECK(S.background == ht_rgb(0x000000) && F.hit_count == 0 && rings_at(360, 360, NULL) == 2 && S.count == 2 + (HINT[h] != NULL));
            if (HINT[h]) CHECK(centred_text(HINT[h], &ph_rg_28, PH_MUTED) && text_on(HINT[h], 640) && text_runs() == 1);
            CHECK(orbit_dots(NULL) == 0 && pet_run() == NULL && count_kind(K_RECT) == 0 && count_kind(K_RECT_AA) == 0 && no_text_has("working"));
            CHECK(ph_needs_calm_next_ms(&CN, &CM, 10) == 60000);
            // linking brings it back on the next frame
            pod_model_link(&CM, true);
            calm_at(1234);
            CHECK(no_text_has("Check") && no_text_has("Open") && ph_needs_calm_next_ms(&CN, &CM, 10) == (asleep ? 190 : POD_PET_STEP_MS - 10));
            if (asleep) CHECK(pet_run() && orbit_dots(NULL) == 0);
            else CHECK(orbit_dots(NULL) == 5 && text_run("5") && text_run("working") && pet_run() == NULL);   // a1's question closed with the drop: it works on
        }
}

// ---- The Needs mode's Talk, Tabs and agents lists (ph_needs_talk.c) ----
static pod_model_t TM;
static pod_nav_t TN;
enum { T_SURF = 0x1C1C1E, T_GREY = 0x8E8E93, T_MIC = 0x636366, T_ORANGE = PH_LETTER_BADGE };   // D27: one orange, the Needs you band's
// asker asks, worker and coder work, doner is done, idler idles; far is a member whose machine is offline. Tab Leader (s0) holds
// asker, worker, doner, idler and far; Payments (s1) worker and doner. The apps frame lists Harness (one waits) and VS Code, whose
// ring is shown: coder lives in it.
static void talk_model(void)
{
    pod_model_reset(&TM);
    pod_model_agents_begin(&TM);
    static const char *const id[5] = {"a1", "w1", "d1", "i1", "v1"}, *const name[5] = {"asker", "worker", "doner", "idler", "coder"},
                             *const eng[5] = {"claude", "codex", "muse", "claude", "codex"};
    for (int i = 0; i < 5; i++) pod_model_agent(&TM, id[i], name[i], eng[i], "Mac");
    pod_model_agent_app(&TM, "v1", "vscode", POD_CAPS_ALL);
    pod_model_agents_end(&TM);
    pod_model_turn(&TM, "w1", "activity", "Working", 10, 1000);
    pod_model_turn(&TM, "v1", "activity", "Working", 10, 1000);
    pod_model_turn(&TM, "d1", "done", NULL, 0, 1000);
    pod_model_question(&TM, "a1", "Ship it?");
    static cable_swarm_t sw[2];
    memset(sw, 0, sizeof sw);
    snprintf(sw[0].id, SWARM_ID_MAX, "s0"); snprintf(sw[0].name, CABLE_NAME_MAX, "Leader"); sw[0].panes = sw[0].agents = 5;
    snprintf(sw[1].id, SWARM_ID_MAX, "s1"); snprintf(sw[1].name, CABLE_NAME_MAX, "Payments"); sw[1].panes = sw[1].agents = 2;
    static const char *const l0[] = {"a1", "w1", "d1", "i1", "far"}, *const l1[] = {"w1", "d1"};
    static const char *const *lists[2] = {l0, l1};
    static uint8_t counts[2] = {5, 2};
    static pod_member_meta_t meta[2][POD_PANES_MAX];
    memset(meta, 0, sizeof meta);
    meta[0][4] = (pod_member_meta_t){"faraway", "codex", "Other Mac", true, false};
    pod_model_swarms_meta(&TM, sw, lists, counts, 2, "s0", NULL, 0, meta);
    static const pod_app_t apps[2] = {{"harness", "Harness", 5, 1, 1}, {"vscode", "VS Code", 1, 0, 1}};
    pod_model_apps(&TM, apps, 2, "vscode");
    pod_model_link(&TM, true);
    pod_nav_init(&TN);
}
static pod_talked_t talked(const char *id, const char *name, const char *engine, const char *app, pod_talked_state_t st)
{
    pod_talked_t r;
    memset(&r, 0, sizeof r);
    snprintf(r.id, sizeof r.id, "%s", id);
    snprintf(r.name, sizeof r.name, "%s", name);
    snprintf(r.engine, sizeof r.engine, "%s", engine);
    snprintf(r.app, sizeof r.app, "%s", app);
    r.state = st;
    return r;
}
// The top frame: `view`, with the tab (index, or POD_TAB_APP) and its id for an agents list, scrolled `scroll` rows; then the view drawn.
static void talk_at(pod_view_t view, int tab, const char *tab_id, int scroll)
{
    pod_frame_t *f = &TN.stack[0];
    memset(f, 0, sizeof *f);
    TN.depth = 1;
    f->view = view;
    f->tab = (int8_t)tab;
    snprintf(f->tab_id, sizeof f->tab_id, "%s", tab_id ? tab_id : "");
    f->scroll = (int16_t)scroll;
    fresh();
    if (view == POD_V_TALK_LIST) ph_needs_talk_list(&F, &TN, &TM, 0);
    else if (view == POD_V_TABS_LIST) ph_needs_tabs_list(&F, &TN, &TM, 0);
    else ph_needs_agents_list(&F, &TN, &TM, 0);
}
// The one hit of `a` whose id is `id`, or NULL.
static const pod_hit_t *hit_id(pod_action_t a, const char *id)
{
    for (int i = 0; i < F.hit_count; i++) if (F.hits[i].action == a && !strcmp(F.hits[i].id, id)) return &F.hits[i];
    return NULL;
}
// The first hit (the glue's pick) under (x, y), or NULL.
static const pod_hit_t *hit_under(int x, int y)
{
    for (int i = 0; i < F.hit_count; i++) {
        const pod_hit_t *h = &F.hits[i];
        if (x >= h->x && x < h->x + h->w && y >= h->y && y < h->y + h->h) return h;
    }
    return NULL;
}
// Runs of a kind whose top-left lies in the rows y0..y1 (a list row's band).
static int kind_in(int kind, int y0, int y1) { int n = 0; for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == kind && S.runs[i].y >= y0 && S.runs[i].y < y1; return n; }
// The text runs in a row's band, joined in drawing order with "|" between.
static const char *texts_in(int y0, int y1)
{
    static char out[160];
    out[0] = 0;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind != K_TEXT || r->y < y0 || r->y >= y1) continue;
        if (out[0]) strncat(out, "|", sizeof out - strlen(out) - 1);
        strncat(out, r->text, sizeof out - strlen(out) - 1);
    }
    return out;
}
// The grey mic's body (a 9 x 17 capsule) in a row's band, and the app icons of `size` there.
static int mics_in(int y0, int y1)
{
    int n = 0;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        n += r->pro_kind == K_RECT_AA && r->fg == ht_rgb(T_MIC) && r->w == 9 && r->pro_height == 17 && r->y >= y0 && r->y < y1;
    }
    return n;
}
static int icons_in(int size, int y0, int y1)
{
    int n = 0;
    for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == K_IMAGE && S.runs[i].w == size && S.runs[i].y >= y0 && S.runs[i].y < y1;
    return n;
}
// One image run at (x, y) whose pixels are this icon's, at its size.
static bool image_at(int x, int y, const pod_app_icon_t *icon)
{
    int n = 0;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        n += r->pro_kind == K_IMAGE && r->x == x && r->y == y && r->w == icon->size && r->pro_height == icon->size && r->bitmap.pixels == icon->rgb565;
    }
    return n == 1;
}
static int orange_dots(void)
{
    int n = 0;
    for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == K_RECT_AA && S.runs[i].w == 14 && S.runs[i].pro_height == 14 && S.runs[i].fg == ht_rgb(T_ORANGE);
    return n;
}

static void views_test_needs_talk(void)
{
    // talk_list_hides_recents_without_a_frame: an old daemon sends no recents; Apps still show, from the top. The title "Talk" in
    // ph_bd_36 centred on y 54, no ‹ at the root, on black.
    talk_model();
    talk_at(POD_V_TALK_LIST, 0, NULL, 0);
    CHECK(S.background == ht_rgb(0x000000) && ph_runs(&F) <= HT_RUNS);
    CHECK(centred_text("Talk", &ph_bd_36, 0xFFFFFF) && text_on("Talk", 54) && hits_of(POD_A_BACK) == 0);
    CHECK(!text_run("Recents") && hits_of(POD_A_TALK_TO) == 0);
    CHECK(text_run("Apps") && text_run("Apps")->pro_font == &ph_sb_22 && text_run("Apps")->fg == ht_rgb(T_GREY) && text_run("Apps")->x == 48 && text_on("Apps", 117));
    // A frame with no rows: an empty list shows nothing
    pod_model_talked(&TM, NULL, 0);
    talk_at(POD_V_TALK_LIST, 0, NULL, 0);
    CHECK(TM.talked_known && !text_run("Recents") && text_on("Apps", 117));
    // Three rows: Recents first (y 117), its card at y 149 with rows 100 tall, then Apps 28 px under it
    const pod_talked_t three[3] = {talked("w1", "worker", "codex", "vscode", POD_TALKED_WORKING), talked("a1", "asker", "claude", "harness", POD_TALKED_NEEDS),
                                   talked("d1", "doner", "muse", "vscode", POD_TALKED_DONE)};
    pod_model_talked(&TM, three, 3);
    talk_at(POD_V_TALK_LIST, 0, NULL, 0);
    CHECK(text_run("Recents") && text_run("Recents")->pro_font == &ph_sb_22 && text_run("Recents")->x == 48 && text_on("Recents", 117));
    CHECK(text_on("Apps", 149 + 300 + 28 + 17));
    CHECK(aa_at(32, 149, 656, 300, 34, T_SURF) == 1);   // the Recents card: x 32, 656 wide, 34 px corners
    // Recents rows: a 64 px pet at x 56, the name in ph_sb_32 white at x 142 (cy 32 down the row), a grey mic at the right, the second line
    // in ph_rg_24 (cy 74 down the row)
    CHECK(text_run("worker") && text_run("worker")->pro_font == &ph_sb_32 && text_run("worker")->x == 142 && text_on("worker", 149 + 32));
    CHECK(mics_in(149, 449) == 3 && text_on("Working", 149 + 74) && text_run("Working")->pro_font == &ph_rg_24);

    // offline_recent_dimmed_without_status_or_hit (D29, as D22b): far (on an offline machine) keeps its place, its pet and name mixed
    // 40 % over the card, the name centred in the row, no second line, no mic and no hit: a tap on it lands on nothing
    {
        const pod_talked_t off[2] = {talked("far", "faraway", "codex", "vscode", POD_TALKED_WORKING), talked("w1", "worker", "codex", "vscode", POD_TALKED_WORKING)};
        pod_model_talked(&TM, off, 2);
        talk_at(POD_V_TALK_LIST, 0, NULL, 0);
        CHECK(pod_model_eff(&TM, pod_model_find(&TM, "far")) == POD_OFFLINE);
        CHECK(!strcmp(texts_in(149, 249), "faraway") && text_run("faraway")->fg == ht_rgb(ph_mix(0xFFFFFF, T_SURF, 40)) && text_on("faraway", 149 + 50));
        CHECK(mics_in(149, 249) == 0 && kind_in(POD_VEIL, 149, 249) == 1 && !hit_id(POD_A_TALK_TO, "far"));
        CHECK(!hit_under(360, 149 + 50));
        CHECK(!strcmp(texts_in(249, 349), "worker|Working|\xc2\xb7|VS Code") && mics_in(249, 349) == 1 && hit_id(POD_A_TALK_TO, "w1")->arg == 1);
        pod_model_talked(&TM, off, 1);   // far alone: no equaliser on the glass, so nothing steps on the beat
        talk_at(POD_V_TALK_LIST, 0, NULL, 0);
        int bars = 0;
        for (int i = 0; i < S.count; i++) bars += S.runs[i].pro_kind == K_RECT && S.runs[i].fg == ht_rgb(PH_ROOM_GREEN);
        CHECK(bars == 0 && ph_needs_list_next_ms(&TN, &TM, 0) == 60000);
    }

    // recents_rows_newest_first_max_10: twelve rows come, ten are kept and listed in the frame's order, newest first
    pod_talked_t twelve[12];
    char nm[12][16];
    for (int i = 0; i < 12; i++) {
        snprintf(nm[i], sizeof nm[i], "recent-%d", i);
        char id[8];
        snprintf(id, sizeof id, "r%d", i);
        twelve[i] = talked(id, nm[i], "claude", "vscode", POD_TALKED_IDLE);
    }
    pod_model_talked(&TM, twelve, 12);
    CHECK(TM.talked_count == 10);
    talk_at(POD_V_TALK_LIST, 0, NULL, 0);
    for (int k = 0; k < 6; k++) {   // rows 0..5 on the glass (row 5 from y 649, cut by the edge)
        const pod_hit_t *h = nth_hit(POD_A_TALK_TO, k);
        char id[8];
        snprintf(id, sizeof id, "r%d", k);
        CHECK(h && h->arg == k && !strcmp(h->id, id) && h->x == 32 && h->w == 656 && h->y == 149 + 100 * k && h->h == (k < 5 ? 100 : 71));
        CHECK(text_run(nm[k]) && text_on(nm[k], 149 + 100 * k + 32));
    }
    CHECK(hits_of(POD_A_TALK_TO) == 6 && !text_run(nm[6]));
    // The content is 1,366 px (49 + 10 rows + 28 + 49 + 2 rows + 40) in a 620 px window from y 100: 8 rows of 100 px scroll it to
    // its end, the window the glue scrolls by (pod_scroll_max). No hit of its own: a drag is the glue's.
    CHECK(hits_of(POD_A_SCROLL) == 0 && pod_scroll_pitch(&TN) == 100 && pod_scroll_max(&TN, &TM) == 8);
    for (int scroll = 8; scroll <= 99; scroll += 91) {   // the end, and past it (clamped to it)
        talk_at(POD_V_TALK_LIST, 0, NULL, scroll);
        const pod_hit_t *h = hit_id(POD_A_TALK_TO, "r9");
        CHECK(h && h->arg == 9 && h->y == 149 + 900 - 746 && text_run("recent-9") && !text_run("recent-10") && !text_run("recent-11"));
        CHECK(text_run("Harness") && text_run("VS Code") && text_run("Talk") && ph_runs(&F) <= HT_RUNS);
    }

    // harness_row_opens_tabs and app_row_hit_carries_the_app: with no Recents, Apps' card from y 149: Harness (one waits: the orange
    // dot), then VS Code; each with its 60 px icon, its name in ph_sb_32 at x 138 and its count in ph_rg_28 grey, and a › in #636366
    talk_model();
    talk_at(POD_V_TALK_LIST, 0, NULL, 0);
    {
        const pod_hit_t *h = nth_hit(POD_A_TABS_LIST, 0);
        CHECK(hits_of(POD_A_TABS_LIST) == 1 && h->x == 32 && h->y == 149 && h->w == 656 && h->h == 100 && !strcmp(h->id, "harness"));
        h = nth_hit(POD_A_TALK_APP, 0);
        CHECK(hits_of(POD_A_TALK_APP) == 1 && h->arg == 1 && !strcmp(h->id, "vscode") && h->y == 249 && h->h == 100);
        CHECK(text_run("Harness")->x == 138 && text_run("Harness")->pro_font == &ph_sb_32 && text_on("Harness", 199) && text_on("VS Code", 299));
        const pod_app_style_t *hs = pod_app_style("harness");   // Harness's own icon (D25), at the Inbox sizes only: no 72 px
        CHECK(hs && hs->icon60 && !hs->icon72 && icons_in(60, 149, 349) == 2 && orange_dots() == 1);
        CHECK(hs && hs->icon60 && image_at(32 + 24, 199 - 30, hs->icon60) && image_at(32 + 24, 299 - 30, pod_app_style("vscode")->icon60));
        CHECK(text_run("5") && text_run("5")->pro_font == &ph_rg_28 && text_run("5")->fg == ht_rgb(T_GREY) && text_run("1"));
        int chev = 0;
        for (int i = 0; i < S.count; i++) chev += S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, "\xe2\x80\xba") && S.runs[i].fg == ht_rgb(T_MIC);
        CHECK(chev == 2 && text_run("5")->x < text_run("\xe2\x80\xba")->x);
    }

    // The Tabs list: ‹ (a 60 px round button at x 28, y 24), the title "Harness" after its 44 px icon, "Tabs", then the tabs: a 60 px
    // tile in the colours of the tab's main engine, the name, an orange dot where one waits, the member count and ›
    talk_at(POD_V_TABS_LIST, 0, NULL, 0);
    {
        const pod_hit_t *b = nth_hit(POD_A_BACK, 0);
        CHECK(hits_of(POD_A_BACK) == 1 && b->x == 28 && b->y == 24 && b->w == 60 && b->h == 60 && aa_at(28, 24, 60, 60, 30, 0x2C2C2E) == 1);
        CHECK(text_run("Harness") && text_run("Harness")->pro_font == &ph_bd_36 && text_run("Harness")->fg == ht_rgb(0xFFFFFF));
        CHECK(text_on("Harness", 54) && icons_in(44, 24, 84) == 1);
        // the icon, a 14 px gap and the title are centred together
        const pod_app_style_t *hs = pod_app_style("harness");
        const int ix = text_run("Harness")->x - 44 - 14;
        CHECK(hs && hs->icon44 && image_at(ix, 54 - 22, hs->icon44) && abs(ix + (44 + 14 + ht_pro_width(&ph_bd_36, "Harness")) / 2 - 360) <= 2);
        CHECK(text_on("Tabs", 127) && text_run("Tabs")->pro_font == &ph_sb_22);
        CHECK(text_on("Leader", 152 + 50) && text_on("Payments", 252 + 50) && text_run("5") && text_run("2") && orange_dots() == 1);
        unsigned c1, c2;
        ph_engine_tint("claude", &c1, &c2);   // Leader: two Claudes and two Codexes, a tie: the first in pane order
        CHECK(grad_at(56, 172, 60, 60, ht_rgb(c1), ht_rgb(c2)));
        ph_engine_tint("codex", &c1, &c2);    // Payments: a Codex and a Muse, a tie: the first
        CHECK(grad_at(56, 272, 60, 60, ht_rgb(c1), ht_rgb(c2)));
        const pod_hit_t *t0 = hit_id(POD_A_TAB_AGENTS, "s0"), *t1 = hit_id(POD_A_TAB_AGENTS, "s1");
        CHECK(hits_of(POD_A_TAB_AGENTS) == 2 && t0->arg == 0 && t0->y == 152 && t0->h == 100 && t1->arg == 1 && t1->y == 252);
        CHECK(ph_runs(&F) <= HT_RUNS && pod_scroll_pitch(&TN) == 100 && pod_scroll_max(&TN, &TM) == 0);   // two tabs fit: no scroll
    }
    // tabs_label_only_with_tabs: an empty list shows nothing, before the swarms frame and when Harness's agents are in no
    // tab: the title and ‹ stay, no "Tabs" and no rows
    for (int frame = 0; frame < 2; frame++) {
        if (frame) {
            talk_model();
            pod_model_swarms(&TM, NULL, NULL, NULL, 0, NULL, NULL, 0);
        } else {
            pod_model_reset(&TM);
            pod_model_link(&TM, true);
        }
        talk_at(POD_V_TABS_LIST, 0, NULL, 0);
        CHECK(TM.tab_count == 0 && text_run("Harness") && hits_of(POD_A_BACK) == 1);
        CHECK(!text_run("Tabs") && hits_of(POD_A_TAB_AGENTS) == 0);
    }
    talk_model();

    // agents_row_status_lines: a tab's agents, rows 112 tall from y 106: an 80 px pet, the name (x 158, cy 38 down the row), and under it
    // Needs you (an orange dot, orange), Working (the equaliser) or Done (done and idle alike), a grey mic at the right
    talk_at(POD_V_AGENTS_LIST, 0, "s0", 0);
    {
        const pod_agent_t *l[8];
        CHECK(pod_nav_list(&TN, &TM, l, 8) == 5 && !strcmp(l[0]->id, "a1") && !strcmp(l[4]->id, "far"));
        CHECK(text_run("Leader") && text_run("Leader")->pro_font == &ph_bd_36 && text_on("Leader", 54) && hits_of(POD_A_BACK) == 1);
        static const char *const want[4] = {"asker|Needs you", "worker|Working", "doner|Done", "idler|Done"};
        for (int k = 0; k < 4; k++) {
            const int top = 106 + 112 * k;
            CHECK(!strcmp(texts_in(top, top + 112), want[k]) && mics_in(top, top + 112) == 1);
            const pod_hit_t *h = nth_hit(POD_A_TALK_TO, k);
            CHECK(h && h->arg == k && !strcmp(h->id, l[k]->id) && h->y == top && h->h == 112);
        }
        CHECK(text_run("asker")->x == 158 && text_on("asker", 106 + 38) && text_on("Needs you", 106 + 80));
        CHECK(text_run("Needs you")->fg == ht_rgb(T_ORANGE) && text_run("Working")->fg == ht_rgb(T_GREY) && orange_dots() == 1);
        int bars = 0;
        for (int i = 0; i < S.count; i++) bars += S.runs[i].pro_kind == K_RECT && S.runs[i].fg == ht_rgb(PH_ROOM_GREEN) && S.runs[i].y >= 218 && S.runs[i].y < 330;
        CHECK(bars == 4);
        // five rows of 112 and the 40 px end in the 614 px window from y 106: no scroll
        CHECK(pod_scroll_pitch(&TN) == 112 && pod_scroll_max(&TN, &TM) == 0);

        // offline_member_dimmed_without_status_or_hit (D22b): far keeps its place, its name mixed 40 % over the row's ground, no second
        // line, no mic and no hit: a tap on it lands on nothing
        const int top = 106 + 112 * 4;
        CHECK(!strcmp(texts_in(top, top + 112), "faraway") && text_run("faraway")->fg == ht_rgb(ph_mix(0xFFFFFF, T_SURF, 40)));
        CHECK(mics_in(top, top + 112) == 0 && kind_in(POD_VEIL, top, top + 112) == 1 && !hit_id(POD_A_TALK_TO, "far"));
        CHECK(!hit_under(360, top + 56) && hits_of(POD_A_TALK_TO) == 4 && ph_runs(&F) <= HT_RUNS);
    }
    // An app's agents: the ring of the app shown, the title its name after its 44 px icon
    talk_at(POD_V_AGENTS_LIST, POD_TAB_APP, "vscode", 0);
    {
        const pod_agent_t *l[8];
        CHECK(pod_nav_list(&TN, &TM, l, 8) == 1 && !strcmp(l[0]->id, "v1"));
        CHECK(text_run("VS Code") && text_run("VS Code")->pro_font == &ph_bd_36 && icons_in(44, 24, 84) == 1);
        CHECK(!strcmp(texts_in(106, 218), "coder|Working") && hit_id(POD_A_TALK_TO, "v1"));
    }

    // recents_row_without_app_name: the app part, its " · " and its icon go when the apps frame does not name the app; with it named,
    // "Working · VS Code" with the 24 px icon before the name; a done or idle row says the app alone
    const pod_talked_t four[4] = {talked("w1", "worker", "codex", "zed", POD_TALKED_WORKING), talked("v1", "coder", "codex", "vscode", POD_TALKED_WORKING),
                                  talked("d1", "doner", "muse", "vscode", POD_TALKED_DONE), talked("a1", "asker", "claude", "harness", POD_TALKED_NEEDS)};
    pod_model_talked(&TM, four, 4);
    talk_at(POD_V_TALK_LIST, 0, NULL, 0);
    CHECK(!strcmp(texts_in(149, 249), "worker|Working") && icons_in(24, 149, 249) == 0);
    CHECK(!strcmp(texts_in(249, 349), "coder|Working|\xc2\xb7|VS Code") && icons_in(24, 249, 349) == 1);
    CHECK(!strcmp(texts_in(349, 449), "doner|VS Code") && icons_in(24, 349, 449) == 1);
    CHECK(!strcmp(texts_in(449, 549), "asker|Needs you|\xc2\xb7|Harness") && text_run("Needs you")->fg == ht_rgb(T_ORANGE));
    // the last 60 px fade to black
    CHECK(kind_in(POD_FADE, 660, 661) == 1);

    // band_moves_content_20: while a Needs you row waits, every list's content sits 20 px lower, clear of the band
    {
        ht_need_t row;
        memset(&row, 0, sizeof row);
        snprintf(row.id, sizeof row.id, "n1");
        snprintf(row.agent, sizeof row.agent, "x9");
        snprintf(row.text, sizeof row.text, "Ship it?");
        row.act = HT_NEED_VOICE;
        pod_model_needs_on(&TM, true, false);
        pod_model_needs(&TM, &row, 1, 1, 0);
        CHECK(ht_needs_waiting(&TM.needs, NULL) == 1);
    }
    talk_at(POD_V_TALK_LIST, 0, NULL, 0);
    CHECK(text_on("Talk", 74) && text_on("Recents", 137) && nth_hit(POD_A_TALK_TO, 0)->y == 169);
    talk_at(POD_V_TABS_LIST, 0, NULL, 0);
    CHECK(text_on("Harness", 74) && text_on("Tabs", 147) && nth_hit(POD_A_BACK, 0)->y == 44 && hit_id(POD_A_TAB_AGENTS, "s0")->y == 172);
    talk_at(POD_V_AGENTS_LIST, 0, "s0", 0);
    CHECK(text_on("Leader", 74) && nth_hit(POD_A_TALK_TO, 0)->y == 126 && text_on("asker", 126 + 38));
    // the same 600 px of content in the band's 594 px window: one row to scroll
    CHECK(pod_scroll_max(&TN, &TM) == 1);
}

// ---- The Needs mode's dispatch (ph_render): listening, else the card's Inbox page, else the top frame's view, then the band ----
static ht_scene_t S_ALONE;
static pod_out_frame_t F_ALONE;
static void keep_alone(void) { memcpy(&S_ALONE, &S, sizeof S); memcpy(&F_ALONE, &F, sizeof F); }
// ph_render drew what the view drew alone (keep_alone): no run differs, and the same hits in the same order.
static bool as_alone(void)
{
    ht_damage_t d;
    ht_damage(&S_ALONE, &S, &d);
    return d.count == 0 && F.hit_count == F_ALONE.hit_count && !memcmp(F.hits, F_ALONE.hits, sizeof F.hits[0] * F.hit_count);
}
static bool band_on_top(int n, const char *first)
{
    char copy[24];
    snprintf(copy, sizeof copy, "Needs you \xc2\xb7 %d", n);
    const pod_hit_t *h = F.hit_count ? &F.hits[F.hit_count - 1] : NULL;
    return text_run(copy) && hits_of(POD_A_NEED_BAND) == 1 && h && h->action == POD_A_NEED_BAND && h->arg == n && !strcmp(h->id, first) &&
           h->x == PH_BAND_X && h->y == 0 && h->w == PH_BAND_W && h->h == PH_BAND_H;
}
static bool no_band(void) { return hits_of(POD_A_NEED_BAND) == 0 && !text_prefix("Needs you \xc2\xb7"); }   // an agents row says "Needs you" itself

static void views_test_needs_render(void)
{
    talk_model();
    pod_model_mode(&TM, POD_MODE_NEEDS);
    pod_model_wall(&TM, 1796812920u, 0, true, 0);
    const pod_talked_t two[2] = {talked("far", "faraway", "codex", "vscode", POD_TALKED_WORKING), talked("w1", "worker", "codex", "vscode", POD_TALKED_IDLE)};
    pod_model_talked(&TM, two, 2);
    // The calm screen: the scene nav->calm names, as ph_needs_calm draws it; then with nobody working (Orbit: Claude asleep)
    for (int asleep = 0; asleep < 2; asleep++) {
        if (asleep) for (int i = 0; i < TM.agent_count; i++) pod_model_turn(&TM, TM.agents[i].id, "done", NULL, 0, 1000);
        CHECK(pod_home_working(&TM) == 0 || !asleep);
        for (int c = POD_CALM_STANDBY; c <= POD_CALM_ORBIT; c++) {
            pod_nav_init_needs(&TN, &TM);
            TN.calm = (pod_calm_t)c;
            fresh(); ph_needs_calm(&F, &TN, &TM, 1234); keep_alone();
            fresh(); ph_render(&F, &TN, &TM, 1234);
            CHECK(as_alone() && S.count > 0);
        }
    }
    talk_model();
    pod_model_mode(&TM, POD_MODE_NEEDS);
    pod_model_wall(&TM, 1796812920u, 0, true, 0);
    pod_model_talked(&TM, two, 2);
    // Talk's lists, each as its view draws it
    static const struct { pod_view_t v; int tab; const char *id; } LISTS[] = {
        {POD_V_TALK_LIST, 0, ""}, {POD_V_TABS_LIST, 0, ""}, {POD_V_AGENTS_LIST, 0, "s0"}, {POD_V_AGENTS_LIST, POD_TAB_APP, "vscode"}};
    for (size_t i = 0; i < sizeof LISTS / sizeof LISTS[0]; i++) {
        talk_at(LISTS[i].v, LISTS[i].tab, LISTS[i].id, 0);
        keep_alone();
        fresh(); ph_render(&F, &TN, &TM, 0);
        CHECK(as_alone() && S.count > 0 && no_band() && ph_band_count(&TN, &TM, NULL) == 0);
    }
    // While a Needs you row waits the band hangs over each Talk list, its hit last (the later hit wins a touch), the list 20 px lower
    ht_need_t row;
    memset(&row, 0, sizeof row);
    snprintf(row.id, sizeof row.id, "n1");
    snprintf(row.agent, sizeof row.agent, "a1");
    snprintf(row.text, sizeof row.text, "Ship it?");
    row.act = HT_NEED_VOICE;
    pod_model_needs_on(&TM, true, false);
    pod_model_needs(&TM, &row, 1, 1, 0);
    static const char *const TITLE[4] = {"Talk", "Harness", "Leader", "VS Code"};
    for (size_t i = 0; i < sizeof LISTS / sizeof LISTS[0]; i++) {
        talk_at(LISTS[i].v, LISTS[i].tab, LISTS[i].id, 0);
        fresh(); ph_render(&F, &TN, &TM, 0);
        CHECK(ph_band_count(&TN, &TM, NULL) == 1 && band_on_top(1, "n1") && text_on(TITLE[i], 54 + 20) && ph_runs(&F) <= HT_RUNS);
    }
    // Not on the calm screen
    pod_nav_init_needs(&TN, &TM);
    TN.calm = POD_CALM_ORBIT;
    fresh(); ph_render(&F, &TN, &TM, 0);
    CHECK(no_band() && ph_band_count(&TN, &TM, NULL) == 0 && text_run("working"));
    // The card up: the Inbox page, as ph_needs_page draws it, and no band
    talk_at(POD_V_TALK_LIST, 0, "", 0);
    CHECK(ht_needs_open(&TM.needs, "n1", false, 0));
    TN.card.up = true;
    fresh(); ph_needs_page(&F, &TN, &TM, 0); keep_alone();
    fresh(); ph_render(&F, &TN, &TM, 0);
    CHECK(as_alone() && S.count > 0 && no_band());
    // The Reply's sent check, over the card and over a list alike; never the band (Talk's frame: views_test_needs_talk_frames)
    for (int card = 1; card >= 0; card--) {
        TN.card.up = card;
        TN.card.sent_check = true;
        TN.card.sent_ms = 1200;
        fresh(); ph_needs_sent(&F); keep_alone();
        fresh(); ph_render(&F, &TN, &TM, 1300);
        CHECK(as_alone() && S.count > 0 && no_band() && ph_band_count(&TN, &TM, NULL) == 0);
    }
    TN.card.sent_check = false;
}

// ---- The Needs mode's Talk frame (#5127): a row's Talk opens Pets' own screens over the list, with the lists' ‹ ----
// The stack Talk leaves: the calm root, Talk's list, then Pets' `view` for `agent` (listening since 500, sending since 950).
static void talk_frame(pod_view_t view, const char *agent, bool sending)
{
    pod_nav_init_needs(&TN, &TM);
    memset(&TN.stack[1], 0, sizeof TN.stack[1] * 2);
    TN.stack[1].view = POD_V_TALK_LIST;
    TN.stack[2].view = view;
    TN.stack[2].tab = POD_TAB_RECENT;
    snprintf(TN.stack[2].agent, sizeof TN.stack[2].agent, "%s", agent);
    TN.depth = 3;
    TN.talk_prev = POD_V_TALK_LIST;   // as talk_to opens it
    TN.talk_started_ms = 500;
    TN.sending = sending;
    TN.send_started_ms = 950;
}
// ph_render drew what Pets' view drew alone (keep_alone) first, its hits in the same order, then (the band's hit, when `band`) the
// lists' ‹: its own runs, and one POD_A_BACK hit last, the 60 px button at (28, back_y).
static bool alone_then_back(bool band, int back_y)
{
    static ht_scene_t head;
    memcpy(&head, &S, sizeof S);
    if (S.count <= S_ALONE.count) return false;
    head.count = S_ALONE.count;
    ht_damage_t d;
    ht_damage(&S_ALONE, &head, &d);
    const int extra = band ? 2 : 1;
    const pod_hit_t *b = F.hit_count ? &F.hits[F.hit_count - 1] : NULL;
    return d.count == 0 && F.hit_count == F_ALONE.hit_count + extra && !memcmp(F.hits, F_ALONE.hits, sizeof F.hits[0] * F_ALONE.hit_count) &&
           (!band || F.hits[F.hit_count - 2].action == POD_A_NEED_BAND) && b->action == POD_A_BACK && b->x == 28 && b->y == back_y &&
           b->w == 60 && b->h == 60 && ph_runs(&F) <= HT_RUNS;
}
static void views_test_needs_talk_frames(void)
{
    talk_model();
    pod_model_mode(&TM, POD_MODE_NEEDS);
    pod_model_wall(&TM, 1796812920u, 0, true, 0);
    pod_model_recap(&TM, "d1", "Shipped it. Tests pass.", false);
    const pod_talked_t three[3] = {talked("far", "faraway", "codex", "vscode", POD_TALKED_WORKING), talked("w1", "worker", "codex", "vscode", POD_TALKED_IDLE),
                                   talked("zz", "zeta", "codex", "", POD_TALKED_IDLE)};
    pod_model_talked(&TM, three, 3);
    CHECK(!pod_model_find(&TM, "zz"));
    // Listening and sending: Pets' Talk screen (its full-screen send hit while listening), then the ‹ over it; never the band
    for (int sending = 0; sending < 2; sending++) {
        talk_frame(POD_V_TALK, "w1", sending);
        fresh(); ph_view_talk(&F, &TN, &TM, 1000); keep_alone();
        fresh(); ph_render(&F, &TN, &TM, 1000);
        CHECK(alone_then_back(false, 24) && hits_of(POD_A_TALK) == !sending && no_band());
        CHECK(pod_view_next_ms(&TN, &TM, 1000) == ph_talk_next_ms(&TN, &TM, 1000));
        // A Recents agent the model does not hold: the same screen for the name and engine its row keeps
        talk_frame(POD_V_TALK, "zz", sending);
        fresh(); ph_talk_scene(&F, "codex", "zeta", sending, sending ? 950 : 500, 1000); keep_alone();
        fresh(); ph_render(&F, &TN, &TM, 1000);
        CHECK(alone_then_back(false, 24) && text_run("zeta") && hits_of(POD_A_TALK) == !sending);
        CHECK(pod_view_next_ms(&TN, &TM, 1000) == ph_talk_scene_next_ms("codex", "zeta", sending, sending ? 950 : 500, 1000));
    }
    // The room while it works, and a recap: Pets' screens, the ‹ over them
    talk_frame(POD_V_AGENT, "w1", false);
    fresh(); ph_view_agent(&F, &TN, &TM, 1000); keep_alone();
    fresh(); ph_render(&F, &TN, &TM, 1000);
    CHECK(alone_then_back(false, 24) && pod_view_next_ms(&TN, &TM, 1000) == ph_room_next_ms(&TN, &TM, 1000));
    talk_frame(POD_V_RECAP, "d1", false);
    fresh(); ph_view_recap(&F, &TN, &TM, 1000); keep_alone();
    fresh(); ph_render(&F, &TN, &TM, 1000);
    CHECK(alone_then_back(false, 24) && pod_view_next_ms(&TN, &TM, 1000) == ph_room_next_ms(&TN, &TM, 1000));
    // While a Needs you row waits: the band over the room and the recap, and the ‹ 20 px lower with the lists' content; not on Talk
    ht_need_t row;
    memset(&row, 0, sizeof row);
    snprintf(row.id, sizeof row.id, "n1");
    snprintf(row.agent, sizeof row.agent, "a1");
    snprintf(row.text, sizeof row.text, "Ship it?");
    row.act = HT_NEED_VOICE;
    pod_model_needs_on(&TM, true, false);
    pod_model_needs(&TM, &row, 1, 1, 0);
    static const pod_view_t ROOM[2] = {POD_V_AGENT, POD_V_RECAP};
    for (int i = 0; i < 2; i++) {
        talk_frame(ROOM[i], i ? "d1" : "w1", false);
        fresh();
        if (i) ph_view_recap(&F, &TN, &TM, 1000); else ph_view_agent(&F, &TN, &TM, 1000);
        keep_alone();
        fresh(); ph_render(&F, &TN, &TM, 1000);
        CHECK(alone_then_back(true, 44) && ph_band_count(&TN, &TM, NULL) == 1);
    }
    talk_frame(POD_V_TALK, "w1", false);
    fresh(); ph_view_talk(&F, &TN, &TM, 1000); keep_alone();
    fresh(); ph_render(&F, &TN, &TM, 1000);
    CHECK(alone_then_back(false, 24) && no_band() && ph_band_count(&TN, &TM, NULL) == 0);
}

// A long name on Talk's frame keeps to the lists' title box, x 110..610, clear of the ‹ (x 28..88), cut with an ellipsis: listening and
// sending (for a Recents agent the model does not hold too) and the room. The recap's name sits in its row beside the pet (x 160..660,
// ph_sb_34), clear of it already. Pets' own screens still cut the top name at 640 px.
static void views_test_needs_talk_frame_long_name(void)
{
    static const char LONG[] = "WORKSHOP MARKETING WEBSITE MIGRATION QA";   // 39 bytes: as long as the cable keeps a name
    CHECK(sizeof LONG <= CABLE_NAME_MAX && ht_pro_width(&ph_sb_26, LONG) > 2 * (360 - 88));   // whole, it would reach under the ‹
    talk_model();
    pod_model_mode(&TM, POD_MODE_NEEDS);
    pod_model_recap(&TM, "d1", "Shipped it. Tests pass.", false);
    for (int i = 0; i < TM.agent_count; i++)
        if (!strcmp(TM.agents[i].id, "w1") || !strcmp(TM.agents[i].id, "d1")) snprintf(TM.agents[i].name, sizeof TM.agents[i].name, "%s", LONG);
    const pod_talked_t row[1] = {talked("zz", LONG, "codex", "", POD_TALKED_IDLE)};
    pod_model_talked(&TM, row, 1);
    static const struct { pod_view_t view; const char *id; bool sending; } at[] = {
        {POD_V_TALK, "w1", false}, {POD_V_TALK, "w1", true}, {POD_V_TALK, "zz", false}, {POD_V_TALK, "zz", true},
        {POD_V_AGENT, "w1", false}, {POD_V_RECAP, "d1", false},
    };
    for (size_t k = 0; k < sizeof at / sizeof at[0]; k++) {
        talk_frame(at[k].view, at[k].id, at[k].sending);
        fresh(); ph_render(&F, &TN, &TM, 1000);
        const ht_run_t *t = text_prefix("WORKSHOP");
        CHECK(t && strstr(t->text, "\xe2\x80\xa6"));
        if (at[k].view == POD_V_RECAP) CHECK(t->pro_font == &ph_sb_34 && t->x == 160 && ht_pro_width(t->pro_font, t->text) <= 500);
        else CHECK(t->pro_font == &ph_sb_26 && t->x >= 110 && t->x + ht_pro_width(t->pro_font, t->text) <= 610);
    }
    pod_model_mode(&TM, POD_MODE_PETS);
    talk_frame(POD_V_AGENT, "w1", false);
    fresh(); ph_view_agent(&F, &TN, &TM, 1000);
    const ht_run_t *t = text_prefix("WORKSHOP");
    CHECK(t && t->pro_font == &ph_sb_26 && t->x < 110 && ht_pro_width(t->pro_font, t->text) > 2 * (360 - 88));
    talk_frame(POD_V_TALK, "w1", false);
    fresh(); ph_view_talk(&F, &TN, &TM, 1000);
    t = text_prefix("WORKSHOP");
    CHECK(t && t->pro_font == &ph_sb_26 && t->x < 110 && ht_pro_width(t->pro_font, t->text) > 2 * (360 - 88));
}

// ---- The Needs mode's pacing (pod_view_next_ms): when what ph_render draws there next changes ----
static void views_test_needs_pacing(void)
{
    talk_model();
    pod_model_mode(&TM, POD_MODE_NEEDS);
    pod_model_wall(&TM, 1796812920u, 0, true, 0);
    // Talk's list: the beat while a Recents row it shows works (its equaliser), else Notices' minute edge (a feed redraws a still
    // list); a working row scrolled away does not count
    pod_talked_t ten[10];
    for (int i = 0; i < 10; i++) {
        char id[12];
        snprintf(id, sizeof id, "r%d", i);
        ten[i] = talked(id, id, "codex", "vscode", POD_TALKED_IDLE);
    }
    pod_model_talked(&TM, ten, 10);
    talk_at(POD_V_TALK_LIST, 0, "", 0);
    CHECK(pod_view_next_ms(&TN, &TM, 0) == 60000);
    ten[0].state = POD_TALKED_WORKING;
    pod_model_talked(&TM, ten, 10);
    talk_at(POD_V_TALK_LIST, 0, "", 0);
    CHECK(text_run("r0") && pod_view_next_ms(&TN, &TM, 0) == POD_PH_ANIM_MS);
    talk_at(POD_V_TALK_LIST, 0, "", 8);
    CHECK(!text_run("r0") && text_run("r9") && pod_view_next_ms(&TN, &TM, 0) == 60000);
    // Tabs' rows hold no equaliser, though worker works
    talk_at(POD_V_TABS_LIST, 0, "", 0);
    CHECK(pod_view_next_ms(&TN, &TM, 0) == 60000);
    // A tab's agents: the beat while worker works, the minute edge after
    talk_at(POD_V_AGENTS_LIST, 0, "s0", 0);
    CHECK(pod_view_next_ms(&TN, &TM, 0) == POD_PH_ANIM_MS);
    pod_model_turn(&TM, "w1", "done", NULL, 0, 2000);
    talk_at(POD_V_AGENTS_LIST, 0, "s0", 0);
    CHECK(pod_view_next_ms(&TN, &TM, 0) == 60000);
    // The Reply's sent check holds still (Talk's frame: views_test_needs_talk_frames)
    TN.card.sent_check = true;
    TN.card.sent_ms = 1000;
    CHECK(pod_view_next_ms(&TN, &TM, 1100) == 1000);
    TN.card.sent_check = false;
    // The Inbox page: its pet's beat (ph_needs_page_next_ms) or the header's age's next minute, whichever comes first. No pet: 125 s
    // old when it came at 1000, so 128.5 s at 4500, "2m" until 180 s.
    ht_need_t row;
    memset(&row, 0, sizeof row);
    snprintf(row.id, sizeof row.id, "n1");
    snprintf(row.agent, sizeof row.agent, "a1");
    snprintf(row.engine, sizeof row.engine, "nopet");
    snprintf(row.text, sizeof row.text, "Ship it?");
    row.act = HT_NEED_VOICE;
    row.age_s = 125;
    row.got_ms = 1000;
    pod_model_needs_on(&TM, true, false);
    pod_model_needs(&TM, &row, 1, 1, 1000);
    CHECK(ht_needs_open(&TM.needs, "n1", false, 1000));
    TN.card.up = true;
    CHECK(ph_needs_page_next_ms(&TN, &TM, 4500) == 60000 && pod_view_next_ms(&TN, &TM, 4500) == 51500);
    snprintf(TM.needs.row[TM.needs.index].engine, sizeof row.engine, "claude");   // a pet: its beat, sooner
    CHECK(pod_view_next_ms(&TN, &TM, 4500) == ph_needs_page_next_ms(&TN, &TM, 4500) && pod_view_next_ms(&TN, &TM, 4500) < 51500);
    // Replying: the listening scene alone, no age on the glass, so not its minute (a millisecond away at 55999)
    TN.card.replying = true;
    TN.card.reply_ms = 55000;
    snprintf(TN.card.reply_engine, sizeof TN.card.reply_engine, "codex");
    snprintf(TN.card.reply_name, sizeof TN.card.reply_name, "asker");
    CHECK(pod_view_next_ms(&TN, &TM, 55999) == ph_needs_page_next_ms(&TN, &TM, 55999) && pod_view_next_ms(&TN, &TM, 55999) > 1);
    memset(&TN.card, 0, sizeof TN.card);
    // The calm screen: its scene's (ph_needs_calm_next_ms); an unlinked Orbit holds still to the minute edge
    pod_nav_init_needs(&TN, &TM);
    for (int c = POD_CALM_STANDBY; c <= POD_CALM_ORBIT; c++) {
        TN.calm = (pod_calm_t)c;
        CHECK(pod_view_next_ms(&TN, &TM, 1234) == ph_needs_calm_next_ms(&TN, &TM, 1234) && pod_view_next_ms(&TN, &TM, 1234) <= POD_PH_ANIM_MS);
    }
    pod_model_link(&TM, false);
    CHECK(pod_view_next_ms(&TN, &TM, 1234) == 60000);
}

int main(void) {
    views_test_needs_calm();
    views_test_needs_talk();
    views_test_needs_render();
    views_test_needs_talk_frames();
    views_test_needs_talk_frame_long_name();
    views_test_needs_pacing();
    views_test_black_screens_twin();
    views_test_recap_notices_bake();
    views_test_need_black();
    {   // Home's equaliser: four 8 px bars 5 px apart, anchored at the bottom of a 36 px box, 40..100 % tall, moving with the clock
        int hmin = 99, hmax = 0;
        for (uint32_t t = 0; t < 1800; t += 30) {
            fresh();
            ph_working_mark_big(&S, 100, 200, t);
            CHECK(S.count == 4);
            for (int i = 0; i < 4; i++) {
                const ht_run_t *r = &S.runs[i];
                CHECK(r->pro_kind == K_RECT && r->w == 8 && r->x == 100 + i * 13 && r->fg == ht_rgb(PH_ROOM_GREEN));
                CHECK(r->y + r->pro_height == 236 && r->pro_height >= 14 && r->pro_height <= 36);
                if (r->pro_height < hmin) hmin = r->pro_height;
                if (r->pro_height > hmax) hmax = r->pro_height;
            }
        }
        CHECK(hmin >= 14 && hmin <= 15 && hmax >= 35);
        fresh(); ph_working_mark_big(&S, 0, 0, 0);
        int h0[4]; for (int i = 0; i < 4; i++) h0[i] = S.runs[i].pro_height;
        fresh(); ph_working_mark_big(&S, 0, 0, 450);
        int moved = 0; for (int i = 0; i < 4; i++) moved += S.runs[i].pro_height != h0[i];
        CHECK(moved >= 3);
    }
    CHECK(ph_runs(&F) == S.count);

    // ---- Home cover cards (the owner's mockup): gradient per main engine, name, count, pills, engine icons, neighbours ----
    {
        enum { K_IMAGE = 3 };
        static pod_model_t M;
        static pod_nav_t N;
        static cable_swarm_t sw[POD_TABS_MAX];
        static const char *const *lists[POD_TABS_MAX];
        static uint8_t counts[POD_TABS_MAX];
        pod_model_reset(&M);
        pod_model_agents_begin(&M);
        static const char *const eng[8] = {"codex", "codex", "claude", "claude", "muse", "gemini", "kilo", "cursor"};
        static const char *const aid[8] = {"x1", "x2", "x3", "x4", "x5", "x6", "x7", "x8"};
        for (int i = 0; i < 8; i++) pod_model_agent(&M, aid[i], aid[i], eng[i], "Mac");
        pod_model_agents_end(&M);
        memset(sw, 0, sizeof sw);
        // 0 codex (x1 x2 work, x3 idle); 1 claude, all done; 2 tie muse/claude -> muse (pane order); 3 one gemini; 4 seven agents (+3); 5 x8 asks; 6 kilo
        static const char *const l0[] = {"x1", "x2", "x3"}, *const l1[] = {"x3", "x4"}, *const l2[] = {"x5", "x3"}, *const l3[] = {"x6"},
                                 *const l4[] = {"x1", "x2", "x3", "x4", "x5", "x6", "x7"}, *const l5[] = {"x8"}, *const l6[] = {"x7"};
        const char *const *ls[] = {l0, l1, l2, l3, l4, l5, l6};
        const uint8_t cn[] = {3, 2, 2, 1, 7, 1, 1};
        const char *const nm[] = {"Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"};
        for (int i = 0; i < 7; i++) { snprintf(sw[i].id, SWARM_ID_MAX, "w%d", i); snprintf(sw[i].name, CABLE_NAME_MAX, "%s", nm[i]); sw[i].panes = sw[i].agents = cn[i]; lists[i] = ls[i]; counts[i] = cn[i]; }
        pod_model_swarms(&M, sw, lists, counts, 7, "w0", NULL, 0);
        pod_model_link(&M, true);
        const uint32_t now = 100000u;
        pod_model_turn(&M, "x1", "started", NULL, 0, now);   // x1, x2 work
        pod_model_turn(&M, "x2", "started", NULL, 0, now);
        pod_model_question(&M, "x8", "ok?");                 // x8 asks
        pod_model_clock(&M, now);
        pod_nav_init(&N);
        CHECK(pod_tabs_pages_of(&N, &M) == 9);   // seven tabs, the Notices card (x8 asks) and the Working card (x1, x2)
        static const unsigned want[7][2] = {{PH_TINT_CODEX1, PH_TINT_CODEX2}, {PH_TINT_CLAUDE1, PH_TINT_CLAUDE2}, {PH_TINT_MUSE1, PH_TINT_MUSE2},
                                            {PH_TINT_OTHER1, PH_TINT_OTHER2}, {PH_TINT_CODEX1, PH_TINT_CODEX2}, {PH_TINT_OTHER1, PH_TINT_OTHER2},
                                            {PH_TINT_KILO1, PH_TINT_KILO2}};
        for (int t = 0; t < 7; t++) {
            N.stack[0].scroll = t;
            fresh();
            ph_view_home(&F, &N, &M, now);
            CHECK(S.background == ht_rgb(PH_HOME_BG));
            int cards = 0, grads = 0, icons = 0, dots11 = 0;
            for (int i = 0; i < S.count; i++) {
                const ht_run_t *r = &S.runs[i];
                if (r->pro_kind == POD_GRAD) {
                    grads++;
                    uint16_t g[2];
                    memcpy(g, r->text, sizeof g);
                    if (r->w == 540) {
                        CHECK(r->x == 90 && r->y == 56 && r->pro_height == 560 && r->radius == 48);
                        CHECK(g[0] == ht_rgb(want[t][0]) && g[1] == ht_rgb(want[t][1]));
                        cards++;
                    } else {   // a neighbour: 86 %, ~500 px away, faded 45 % toward the ground
                        CHECK(r->w == 464 && r->pro_height == 481 && (r->x == 628 || r->x == -372));
                        CHECK(g[0] != ht_rgb(want[t][0]));
                    }
                }
                icons += r->pro_kind == K_IMAGE;
                dots11 += r->pro_kind == K_RECT_AA && r->pro_height == 11 && r->y >= 660;
            }
            CHECK(cards == 1 && grads == 2 + (t < 6));   // the neighbours peek: a tab's left one is always a gradient card (tab 0's is the Working card, behind the Notices letter)
            CHECK(dots11 == 0 && dot_runs() == 0);                  // no page dots
            CHECK(hits_of(POD_A_ENTER_TAB) == 1 && F.hit_count == 1);
            const pod_hit_t *h = nth_hit(POD_A_ENTER_TAB, 0);
            CHECK(h->arg == t && h->x == 90 && h->y == 56 && h->w == 540 && h->h == 560 && !strcmp(h->id, sw[t].id));
            const int shown = cn[t] > 5 ? 4 : cn[t];
            CHECK(icons <= shown);   // engine logos (an engine without one draws the >_ outline instead)
            CHECK(ph_runs(&F) <= HT_RUNS);
            // inside the glass
            for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && S.runs[i].x >= 90 && S.runs[i].x < 630) CHECK(S.runs[i].x + S.runs[i].w <= 630);
            printf("runs home-tab%d %d\n", t, ph_runs(&F));
        }
        // tab 0: the name at (134, ~96), the count 3 in ph_num_230 at x 128, "agents" 16 px right of it, pills, icons
        N.stack[0].scroll = 0; fresh(); ph_view_home(&F, &N, &M, now);
        {
            const ht_run_t *nm0 = text_run("Alpha"), *num = text_run("3"), *lab = text_run("agents"), *wk = text_run("2 working");
            CHECK(nm0 && num && lab && wk && nm0->pro_font == &ph_sb_48 && nm0->x == 134 && nm0->fg == ht_rgb(PH_CARD_INK));
            CHECK(num->pro_font == &ph_num_230 && num->x == 128 && num->y == 56 + 61 && lab->pro_font == &ph_sb_26 && lab->x == 128 + ht_pro_width(&ph_num_230, "3") + 16);
            CHECK(wk->pro_font == &ph_sb_22 && wk->fg == ht_rgb(PH_PILL_WORK) && wk->y > 56 + 345 && wk->y < 56 + 345 + 46);
            CHECK(!text_run("\xe2\x9c\x93 All done") && !text_prefix("0 asking"));
            int pills = 0, bars = 0, ico = 0;
            for (int i = 0; i < S.count; i++) {
                pills += S.runs[i].pro_kind == K_RECT_AA && S.runs[i].pro_height == 46 && S.runs[i].radius == 23;
                bars += S.runs[i].pro_kind == K_RECT && S.runs[i].w == 5 && S.runs[i].fg == ht_rgb(PH_PILL_WORK);
                ico += (S.runs[i].pro_kind == K_RECT_AA && S.runs[i].w == 12 && S.runs[i].pro_height == 12) ? 1 : 0;   // the state dots
            }
            CHECK(pills == 1 && bars == 4 && ico == 3);   // one pill (working), the 4-bar equaliser, one dot per agent
            // the equaliser moves with the clock; the wake is the 66 ms beat
            int h0[4], k = 0, moved = 0;
            for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_RECT && S.runs[i].w == 5) h0[k++] = S.runs[i].pro_height;
            fresh(); ph_view_home(&F, &N, &M, now + 450);
            k = 0;
            for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_RECT && S.runs[i].w == 5) moved += S.runs[i].pro_height != h0[k++];
            CHECK(moved >= 3);
            CHECK(ph_home_moves(&N, &M) && pod_view_next_ms(&N, &M, now) <= POD_PH_ANIM_MS && pod_view_next_ms(&N, &M, now) >= 1);
        }
        // tab 1: nobody works or asks: "All done", a still screen
        N.stack[0].scroll = 1; fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(text_run("\xe2\x9c\x93 All done") && text_run("2") && text_run("agents") && !text_prefix("0 working"));
        for (int i = 0; i < S.count; i++) CHECK(S.runs[i].pro_kind != K_TEXT || (!strstr(S.runs[i].text, "working") && !strstr(S.runs[i].text, "asking")));
        CHECK(!ph_home_moves(&N, &M) && pod_view_next_ms(&N, &M, now) == 1000);
        // tab 4: seven agents show four icons and "+3"; two working (x1 x2) and no asking
        N.stack[0].scroll = 4; fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(text_run("+3") && text_run("+3")->pro_font == &ph_sb_32 && text_run("7") && text_run("2 working"));
        { int dots12 = 0; for (int i = 0; i < S.count; i++) dots12 += S.runs[i].pro_kind == K_RECT_AA && S.runs[i].w == 12 && S.runs[i].pro_height == 12; CHECK(dots12 == 4); }
        // tab 5: one asking agent: "1 asking" in its tint, a pulsing dot, the single "agent"
        N.stack[0].scroll = 5; fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(text_run("1 asking") && text_run("1 asking")->fg == ht_rgb(PH_PILL_ASK) && text_run("agent") && !text_run("agents") && text_run("1") && !text_run("\xe2\x9c\x93 All done"));
        CHECK(ph_home_moves(&N, &M) && pod_view_next_ms(&N, &M, now) <= POD_PH_ANIM_MS);
        // tab 3: a single gemini agent
        N.stack[0].scroll = 3; fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(text_run("agent") && text_run("1") && text_run("\xe2\x9c\x93 All done") && hits_of(POD_A_ENTER_TAB) == 1);
        // unlinked (the screen's 15 s hold is over) with tabs: the first screen, the wordmark and the hint line, never the cards, as the
        // round dial's Home while not connected; linked again, the same card at once, and no hint line even with one set
        pod_model_link(&M, false);
        M.hint = POD_HINT_NO_COMPUTER;
        fresh(); ph_view_home(&F, &N, &M, now);
        {
            int texts = 0; for (int i = 0; i < S.count; i++) texts += S.runs[i].pro_kind == K_TEXT;
            const ht_run_t *r = text_run("Check the USB cable.");
            CHECK(ph_home_brand(&N, &M) && texts == 8 && text_run("H") && r && centred_run(r) && !text_run("Delta") && F.hit_count == 0);
        }
        pod_model_link(&M, true);
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(!ph_home_brand(&N, &M) && text_run("Delta") && hits_of(POD_A_ENTER_TAB) == 1 && !text_run("Check the USB cable."));
        M.hint = POD_HINT_NONE;
        pod_model_question(&M, "x8", "ok?");   // the drop closed x8's question
        // a page past the end is the last
        N.stack[0].scroll = 99; fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(text_run("Golf"));
        // a tab with no agents: "0 agents", nothing to tap into
        {
            static const uint8_t zero[1] = {0};
            cable_swarm_t e0[1];
            memset(e0, 0, sizeof e0);
            snprintf(e0[0].id, SWARM_ID_MAX, "z"); snprintf(e0[0].name, CABLE_NAME_MAX, "empty-one"); e0[0].agents = 1;
            pod_model_swarms(&M, e0, NULL, zero, 1, "z", NULL, 0);
            N.stack[0].scroll = 0; fresh(); ph_view_home(&F, &N, &M, now);
            CHECK(text_run("empty-one") && text_run("0") && text_run("agents") && hits_of(POD_A_ENTER_TAB) == 0 && F.hit_count == 0);
        }
        // names: one line, cut with an ellipsis inside the card; a character the 48 px face lacks falls to the 34 px face; empty is Untitled
        {
            cable_swarm_t e1[1];
            memset(e1, 0, sizeof e1);
            snprintf(e1[0].id, SWARM_ID_MAX, "l"); e1[0].panes = e1[0].agents = 1;
            const char *const one[] = {"x1"}, *const *ol[1] = {one};
            uint8_t c1[1] = {1};
            char longname[CABLE_NAME_MAX];
            memset(longname, 'm', sizeof longname - 1); longname[sizeof longname - 1] = 0;   // 39 characters, one word
            snprintf(e1[0].name, CABLE_NAME_MAX, "%s", longname);
            pod_model_swarms(&M, e1, ol, c1, 1, "l", NULL, 0);
            fresh(); ph_view_home(&F, &N, &M, now);
            const ht_run_t *r = NULL;
            int rows = 0;
            for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_sb_48) { r = &S.runs[i]; rows++; }
            CHECK(rows == 1 && r && !strcmp(r->text + strlen(r->text) - 3, "\xe2\x80\xa6") && strlen(r->text) < sizeof longname - 1);
            CHECK(ht_pro_width(r->pro_font, r->text) <= 452 && r->w <= 452 && r->x == 134);
            snprintf(e1[0].name, CABLE_NAME_MAX, "alpha beta gamma delta epsilon zeta eta");   // spaces do not wrap: still one line, cut
            pod_model_swarms(&M, e1, ol, c1, 1, "l", NULL, 0);
            fresh(); ph_view_home(&F, &N, &M, now);
            rows = 0;
            for (int i = 0; i < S.count; i++) rows += S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_sb_48;
            CHECK(rows == 1);
            snprintf(e1[0].name, CABLE_NAME_MAX, "D\xe1\xbb\xb1 \xc3\xa1n & co");
            pod_model_swarms(&M, e1, ol, c1, 1, "l", NULL, 0);
            fresh(); ph_view_home(&F, &N, &M, now);
            CHECK(text_run("D\xe1\xbb\xb1 \xc3\xa1n & co") && text_run("D\xe1\xbb\xb1 \xc3\xa1n & co")->pro_font == &ph_sb_34);
            e1[0].name[0] = 0;
            pod_model_swarms(&M, e1, ol, c1, 1, "l", NULL, 0);
            fresh(); ph_view_home(&F, &N, &M, now);
            CHECK(text_run("Untitled") && hits_of(POD_A_ENTER_TAB) == 1);
        }
        // no tabs at all: with a notice (x8 asks) the Notices card alone, else the "Harness" wordmark
        pod_model_swarms(&M, sw, lists, counts, 0, "", NULL, 0);
        pod_model_turn(&M, "x1", "done", NULL, 0, now); pod_model_turn(&M, "x2", "done", NULL, 0, now);   // nobody works: no Working card
        N.stack[0].scroll = 0; fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(text_run("Notices") && text_run("1") && text_run("Tap to read") && hits_of(POD_A_INBOX) == 1 && F.hit_count == 1 && pod_tabs_pages_of(&N, &M) == 1);
        pod_model_question_close(&M, "x8");
        pod_model_turn(&M, "x8", "done", NULL, 0, now);
        fresh(); ph_view_home(&F, &N, &M, now);
        {   // the first screen while unlinked (waiting for the computer): "Harness" as seven letter runs in Inter Bold 84 (the only text), centred on
            // x 360 within 2 px, baseline 373, on the navy ground, a 200x6 track at (260, 430) with a clipped pill, no hits; the light sweeps left to right
            static const char *const L[] = {"H", "a", "r", "n", "e", "s", "s"};
            pod_model_link(&M, false);
            CHECK(ph_home_moves(&N, &M) && ph_home_brand(&N, &M) && ph_home_next_ms(&N, &M, now) <= POD_PH_ANIM_MS);
            int left = 0, right = 0, bright_at[3] = {0};
            const uint32_t times[3] = {600, 800, 1000};   // the band centre at 0.25, 0.5 and 0.75 word widths of the 2.4 s sweep (-0.5 .. 2.5)
            for (int ti = 0; ti < 3; ti++) {
                fresh(); ph_view_home(&F, &N, &M, times[ti]);
                int texts = 0, order = 0; for (int i = 0; i < S.count; i++) texts += S.runs[i].pro_kind == K_TEXT;
                CHECK(texts == 7 && S.background == ht_rgb(0x0E1B2C) && F.hit_count == 0 && dot_runs() == 0 && !text_run("Notices") && !text_run("No tabs yet"));
                int best = -1; unsigned bestr = 31;   // the letter nearest the highlight: the lowest red channel (ink F2 -> 30, highlight 9C -> 19)
                for (int i = 0; i < S.count; i++) {
                    if (S.runs[i].pro_kind != K_TEXT) continue;
                    CHECK(!strcmp(S.runs[i].text, L[order]) && S.runs[i].pro_font == &ph_bd_84);
                    CHECK(S.runs[i].y == 373 - ph_bd_84.height * 8 / 11);
                    if (!order) left = S.runs[i].x;
                    right = S.runs[i].x + S.runs[i].w - 2;
                    unsigned r = S.runs[i].fg >> 11;
                    if (r < 30 && r < bestr) { bestr = r; best = order; }
                    order++;
                }
                bright_at[ti] = best;
                if (ti == 1) { CHECK(left + (right - left) / 2 >= 360 - 14 && left + (right - left) / 2 <= 360 + 14); }
            }
            CHECK(bright_at[0] >= 0 && bright_at[2] <= 6);
            CHECK(bright_at[1] > bright_at[0] && bright_at[2] > bright_at[1]);   // later: further right
            fresh(); ph_view_home(&F, &N, &M, 0);
            int track = 0, pill = 0;
            for (int i = 0; i < S.count; i++) {
                if (S.runs[i].pro_kind != K_RECT_AA) continue;
                track += S.runs[i].x == 260 && S.runs[i].y == 430 && S.runs[i].w == 200 && S.runs[i].pro_height == 6;
                pill += S.runs[i].x >= 260 && S.runs[i].x + S.runs[i].w <= 460 && S.runs[i].y == 430 && S.runs[i].w < 200;
            }
            CHECK(track == 1 && pill <= 1);
            // unlinked with a hint (pro_cable's: no USB host, or a host no daemon answers): exactly that line as one more run, in ph_rg_28 and
            // the muted ink, centred on x 360 under the track (its foot at y 436) and above the Tabs | Apps pill (y 640)
            static const struct { pod_link_hint_t hint; const char *text; } H[] = {
                {POD_HINT_NO_COMPUTER, "Check the USB cable."}, {POD_HINT_OPEN_APP, "Open Harness on your computer."}};
            for (int h = 0; h < 2; h++) {
                M.hint = H[h].hint;
                fresh(); ph_view_home(&F, &N, &M, 0);
                int texts = 0; for (int i = 0; i < S.count; i++) texts += S.runs[i].pro_kind == K_TEXT;
                const ht_run_t *r = text_run(H[h].text);
                CHECK(texts == 8 && r && r->pro_font == &ph_rg_28 && r->fg == ht_rgb(PH_MUTED) && centred_run(r));
                CHECK(r->y > 436 && r->y + ph_rg_28.height < 640 && !text_run(H[1 - h].text) && F.hit_count == 0);
            }
            // linked with nothing to show: the same seven letters, still, in the plain ink; no track, no pill, no hint line even with one
            // set; Home wakes once a second
            pod_model_link(&M, true);
            CHECK(ph_home_brand(&N, &M) && !ph_home_moves(&N, &M) && ph_home_next_ms(&N, &M, now) == 1000);
            for (int ti = 0; ti < 3; ti++) {
                fresh(); ph_view_home(&F, &N, &M, times[ti]);
                int order = 0, bar = 0;
                for (int i = 0; i < S.count; i++) {
                    if (S.runs[i].pro_kind == K_TEXT) {
                        CHECK(order < 7 && !strcmp(S.runs[i].text, L[order]) && S.runs[i].pro_font == &ph_bd_84 && S.runs[i].fg == ht_rgb(0xF2F7FC));
                        order++;
                    }
                    bar += S.runs[i].pro_kind == K_RECT_AA && (S.runs[i].fg == ht_rgb(0x1B2A3D) || S.runs[i].fg == ht_rgb(0x5F8FD6));
                }
                CHECK(order == 7 && bar == 0 && S.background == ht_rgb(0x0E1B2C) && F.hit_count == 0);
            }
            M.hint = POD_HINT_NONE;
        }
        // 24 tabs: still one card, two neighbours, no dots
        for (int i = 0; i < POD_TABS_MAX; i++) {
            snprintf(sw[i].id, SWARM_ID_MAX, "t%d", i); snprintf(sw[i].name, CABLE_NAME_MAX, "tab-%d", i);
            sw[i].panes = sw[i].agents = 1; lists[i] = l3; counts[i] = 1;
        }
        pod_model_swarms(&M, sw, lists, counts, POD_TABS_MAX, "t0", NULL, 0);
        for (int at = 0; at < POD_TABS_MAX; at += 7) {
            N.stack[0].scroll = at;
            fresh(); ph_view_home(&F, &N, &M, now);
            CHECK(dot_runs() == 0 && hits_of(POD_A_ENTER_TAB) == 1 && nth_hit(POD_A_ENTER_TAB, 0)->arg == at && ph_runs(&F) <= HT_RUNS);
        }
    }

    // ---- Home's Notices card (the owner's mockup harness-pro-notices-card.html, option A "a letter"): first before every tab, a light paper card with two
    // sheets behind, an envelope, "Notices" and the count in a round badge, up to three rows (the agent's name over the text) ruled apart, a foot line,
    // one POD_A_INBOX hit ----
    {
        static pod_model_t M;
        static pod_nav_t N;
        static cable_swarm_t sw[2];
        static const char *const *lists[2];
        static uint8_t counts[2];
        const uint32_t now = 500000u;
        pod_model_reset(&M);
        pod_model_agents_begin(&M);
        pod_model_agent(&M, "c", "claude-one", "claude", "Mac");
        pod_model_agent(&M, "x", "codex-one", "codex", "Mac");
        pod_model_agent(&M, "m", "muse-one", "muse", "Mac");
        pod_model_agent(&M, "g", "mystery", "nope", "Mac");   // an engine with no logo: the >_ outline
        pod_model_agent(&M, "q", "asker", "claude", "Mac");
        pod_model_agents_end(&M);
        static const char *const l0[] = {"c", "x"}, *const l1[] = {"m", "g", "q"};
        lists[0] = l0; lists[1] = l1; counts[0] = 2; counts[1] = 3;
        snprintf(sw[0].id, SWARM_ID_MAX, "n0"); snprintf(sw[0].name, CABLE_NAME_MAX, "Alpha"); sw[0].panes = sw[0].agents = 2;
        snprintf(sw[1].id, SWARM_ID_MAX, "n1"); snprintf(sw[1].name, CABLE_NAME_MAX, "Bravo"); sw[1].panes = sw[1].agents = 3;
        pod_model_swarms(&M, sw, lists, counts, 2, "n0", NULL, 0);
        pod_model_link(&M, true);
        pod_nav_init(&N);
        // no notices: no card, the pages are the tabs, Home never rests on a card that is not there
        N.stack[0].scroll = -1; fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(pod_notice_count(&M) == 0 && pod_tabs_pages_of(&N, &M) == 2 && !text_run("Notices") && text_run("Alpha") && hits_of(POD_A_ENTER_TAB) == 1);
        // one entry: the card first, 1 new, one row
        pod_model_unread_add(&M, "c", "claude-one", "Fixed the cable resync. Tests pass on the host.", 40, now - 5000);
        CHECK(pod_notice_count(&M) == 1 && pod_tabs_pages_of(&N, &M) == 3);
        N.stack[0].scroll = -2; fresh(); ph_view_home(&F, &N, &M, now);
        {
            int paper = 0, mid = 0, back = 0, grads = 0, logos = 0, badge = 0;
            for (int i = 0; i < S.count; i++) {
                const ht_run_t *r = &S.runs[i];
                if (r->pro_kind == K_RECT_AA && r->w == 540 && r->pro_height == 560 && r->radius == 48 && r->fg == ht_rgb(PH_LETTER)) { paper++; CHECK(r->x == 90 && r->y == 56); }
                // a sheet 12 (24) px down-right: three rounded 96 px corners and two straight slivers, all inside its own box
                if ((r->pro_kind == K_RECT_AA || r->pro_kind == K_RECT) && r->fg == ht_rgb(PH_LETTER_MID)) {
                    mid++; CHECK(r->x >= 90 + 12 && r->y >= 56 + 12 && r->x + r->w <= 90 + 540 + 12 && r->y + r->pro_height <= 56 + 560 + 12);
                }
                if ((r->pro_kind == K_RECT_AA || r->pro_kind == K_RECT) && r->fg == ht_rgb(PH_LETTER_BACK)) {
                    back++; CHECK(r->x >= 90 + 24 && r->y >= 56 + 24 && r->x + r->w <= 90 + 540 + 24 && r->y + r->pro_height <= 56 + 560 + 24);
                }
                if (r->pro_kind == K_RECT_AA && r->fg == ht_rgb(PH_LETTER_BADGE)) { badge++; CHECK(r->w == 76 && r->pro_height == 76 && r->x + r->w == 90 + 540 - 44); }
                grads += r->pro_kind == POD_GRAD;
                logos += r->pro_kind == K_IMAGE && r->w == 44;
            }
            CHECK(paper == 1 && mid == 5 && back == 5 && badge == 1 && grads == 1 && logos == 1);   // the letter, its two sheets, the badge; tab 0 peeking on the right
            const ht_run_t *nm = text_run("Notices"), *num = text_run("1"), *who = text_run("claude-one"), *row = text_run("Fixed the cable resync."), *foot = text_run("Tap to read");
            CHECK(nm && nm->pro_font == &ph_sb_48 && nm->x == 90 + 44 + 46 + 16 && nm->fg == ht_rgb(PH_LETTER_INK));
            CHECK(num && num->pro_font == &ph_sb_48 && num->fg == ht_rgb(0xFFFFFF) && !text_run("new"));
            CHECK(who && who->pro_font == &ph_sb_22 && who->fg == ht_rgb(PH_LETTER_WHO) && who->x == 90 + 44 + 44 + 18);
            CHECK(row && row->pro_font == &ph_rg_24 && row->fg == ht_rgb(PH_LETTER_INK) && row->x == 90 + 44 + 44 + 18 && row->y > who->y && row->y < 56 + 140 + 112);
            CHECK(foot && foot->fg == ht_rgb(PH_LETTER_MORE));
            CHECK(hits_of(POD_A_INBOX) == 1 && F.hit_count == 1 && !hits_of(POD_A_ENTER_TAB));
            const pod_hit_t *h = nth_hit(POD_A_INBOX, 0);
            CHECK(h->x == 90 && h->y == 56 && h->w == 540 && h->h == 560);
            CHECK(!ph_home_moves(&N, &M) && pod_view_next_ms(&N, &M, now) == 1000);   // nothing on the card moves
            CHECK(ph_runs(&F) <= HT_RUNS && dot_runs() == 0);
        }
        // five notices: the asking agent first, then the newest entries; three rows 112 px apart, two rules, the logos 44 px (an engine with none: the >_
        // outline), long text cut, "+2 more"
        pod_model_question(&M, "q", "Run the migration on the dev database now, or wait?");
        pod_model_unread_add(&M, "x", "codex-one", "Added the retry queue.", 12, now - 4000);
        pod_model_unread_add(&M, "g", "mystery", "Bumped the SDK and regenerated the client. Nothing else changed in this run.", 41, now - 3000);
        pod_model_unread_add(&M, "m", "muse-one", "Done!", 7, now - 2000);
        CHECK(pod_notice_count(&M) == 5 && pod_tabs_pages_of(&N, &M) == 3);
        N.stack[0].scroll = -2; fresh(); ph_view_home(&F, &N, &M, now);
        {
            CHECK(text_run("5") && text_run("+2 more \xc2\xb7 tap to read") && text_run("asker"));
            int rows = 0, logos = 0, outlines = 0, rules = 0;
            int ys[3] = {0, 0, 0};
            for (int i = 0; i < S.count; i++) {
                const ht_run_t *r = &S.runs[i];
                if (r->pro_kind == K_TEXT && r->pro_font == &ph_rg_24 && r->x == 90 + 44 + 44 + 18) { CHECK(rows < 3); ys[rows++] = r->y; }
                logos += r->pro_kind == K_IMAGE && r->w == 44;
                outlines += r->pro_kind == K_RECT_STROKE && r->w == 44 && r->pro_height == 44;
                rules += r->pro_kind == K_RECT && r->pro_height == 2 && r->fg == ht_rgb(PH_LETTER_RULE);
                if (r->pro_kind == K_TEXT && r->pro_font == &ph_rg_24) CHECK(r->x + r->w <= 90 + 540 - 44 + 2);   // inside the card
            }
            CHECK(rows == 3 && ys[1] - ys[0] == 112 && ys[2] - ys[1] == 112 && logos + outlines == 3 && rules == 2);
            const ht_run_t *first = text_prefix("Run the migration");   // the asking agent's question leads
            CHECK(first && first->y == ys[0]);
            CHECK(!text_run("Added the retry queue.") || text_run("Added the retry queue.")->y > ys[0]);
            const ht_run_t *cut = text_prefix("Bumped the SDK");
            CHECK(cut == NULL || ht_pro_width(&ph_rg_24, cut->text) > 0);   // drawn (the run clips with an ellipsis), or fell below the third row
            CHECK(ph_runs(&F) <= HT_RUNS);
        }
        // the card's neighbours: with tab 0 selected the Notices card peeks on the left, behind the card; tab 1's on the right
        N.stack[0].scroll = 0; fresh(); ph_view_home(&F, &N, &M, now);
        {
            int left = 0, right = 0, full = 0;
            for (int i = 0; i < S.count; i++)
                if (S.runs[i].pro_kind == POD_GRAD) {
                    uint16_t g[2]; memcpy(g, S.runs[i].text, sizeof g);
                    if (S.runs[i].w == 540) full++;
                    else if (S.runs[i].x < 0) left++;
                    else right++;
                } else if (S.runs[i].pro_kind == K_RECT_AA && S.runs[i].x < 0 && S.runs[i].w == 464) {   // the letter peeking, faded 45 % toward the ground
                    left++;
                    CHECK(S.runs[i].fg != ht_rgb(PH_LETTER) && S.runs[i].fg != ht_rgb(PH_HOME_BG));
                }
            CHECK(full == 1 && left == 1 && right == 1 && !text_run("Notices") && text_run("Alpha") && text_run("Bravo"));   // the left card's name is off the glass
            CHECK(hits_of(POD_A_ENTER_TAB) == 1 && !hits_of(POD_A_INBOX) && nth_hit(POD_A_ENTER_TAB, 0)->arg == 0);
        }
        // paging order: the Notices card, tab 0, tab 1; the Notices card is the left neighbour of tab 0 only
        N.stack[0].scroll = 1; fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(!text_run("Notices") && text_run("Bravo") && nth_hit(POD_A_ENTER_TAB, 0)->arg == 1);
        // a long count and a notice with no text read "Done" / "Failed"
        pod_model_unread_add(&M, "c", "claude-one", "", 1, now);
        ((pod_unread_t *)pod_model_unread_find(&M, "c"))->kind = POD_UNREAD_FAILED;
        N.stack[0].scroll = -2; fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(text_run("Failed") && text_run("Failed")->x == 90 + 44 + 44 + 18);
        // an unknown engine in the first row (an entry of an agent that left the roster): the outline
        pod_model_unread_add(&M, "gone", "ghost", "Left the roster.", 1, now + 1);
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(text_run("Left the roster.") != NULL);
        // line helper
        {
            ph_notice_line_t line[3];
            CHECK(ph_notices_top(&M, 3, line) == 3 && !strncmp(line[0].text, "Run the migration", 17) && line[0].engine && !strcmp(line[0].engine, "claude"));
            CHECK(ph_notices_top(&M, 0, line) == 0);
        }
        // the card is a still page: the beat does not run while it shows, even with a working agent on tab 0
        pod_model_turn(&M, "c", "started", NULL, 0, now);
        N.stack[0].scroll = -2;
        CHECK(!ph_home_moves(&N, &M));
        N.stack[0].scroll = 0;
        CHECK(ph_home_moves(&N, &M));
    }

    // ---- The notice toast (ph_toast.c): card, logo, name, message, a bar that runs out, one POD_A_BANNER hit ----
    {
        static pod_model_t M;
        pod_model_reset(&M);
        pod_model_agents_begin(&M);
        pod_model_agent(&M, "b", "backend", "codex", "Mac");
        pod_model_agent(&M, "z", "weird", "zzz", "Mac");
        pod_model_agents_end(&M);
        pod_model_link(&M, true);
        const uint32_t t0 = 300000u;
        pod_model_unread_add(&M, "b", "backend", "Fixed the cable resync. Tests pass on the host and the device.", 134, t0);
        const pod_unread_t *u = pod_model_unread_find(&M, "b");
        // at rest (after the slide): the card at (40, 24), 640 x 118, radius 30, edge 2 px
        fresh();
        CHECK(ph_toast(&F, &M, u, t0, t0 + 1000) == 118);
        CHECK(S.count <= 9 && ph_runs(&F) == S.count);
        {
            const ht_run_t *edge = &S.runs[0], *fill = &S.runs[1];
            CHECK(edge->pro_kind == K_RECT_AA && edge->x == 40 && edge->y == 24 && edge->w == 640 && edge->pro_height == 118 && edge->radius == 30 && edge->fg == ht_rgb(PH_TOAST_EDGE));
            CHECK(fill->pro_kind == K_RECT_AA && fill->x == 42 && fill->y == 26 && fill->w == 636 && fill->pro_height == 114 && fill->fg == ht_rgb(PH_TOAST_FILL));
            const ht_run_t *nm = text_run("backend"), *msg = text_run("Fixed the cable resync.");
            CHECK(nm && nm->pro_font == &ph_sb_26 && nm->fg == ht_rgb(PH_TOAST_NAME) && nm->x == 40 + 26 + 56 + 18);
            CHECK(msg && msg->pro_font == &ph_rg_28 && msg->fg == ht_rgb(PH_TOAST_INK) && msg->x == nm->x && msg->y > nm->y && msg->w <= 640 - 26 - 56 - 18 - 26 + 2);
            int logos = 0;
            for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_IMAGE) { logos++; CHECK(S.runs[i].w == 44 && S.runs[i].x == 40 + 26 + 6 && S.runs[i].y == 24 + (118 - 44) / 2); }
            CHECK(logos == 1);
            CHECK(hits_of(POD_A_BANNER) == 1 && F.hit_count == 1);
            const pod_hit_t *h = nth_hit(POD_A_BANNER, 0);
            CHECK(h->x == 40 && h->y == 24 && h->w == 640 && h->h == 118 && !strcmp(h->id, "b"));
        }
        // the bar: a 7 px track, the fill from full at the start to nothing at 5 s, shrinking with time
        int last = 1 << 20;
        for (uint32_t age = POD_TOAST_SLIDE_MS; age <= POD_TOAST_MS + 200; age += 250) {
            fresh();
            ph_toast(&F, &M, u, t0, t0 + age);
            int track = -1, fillw = 0;
            for (int i = 0; i < S.count; i++) {
                if (S.runs[i].pro_kind == K_RECT && S.runs[i].pro_height == 7) {
                    if (S.runs[i].fg == ht_rgb(PH_TOAST_BAR)) fillw = S.runs[i].w; else track = S.runs[i].w;
                }
            }
            CHECK(track == 588);
            CHECK(fillw <= last);
            const int want = age >= POD_TOAST_MS ? 0 : (int)(588 * (POD_TOAST_MS - age) / POD_TOAST_MS);
            CHECK(fillw == want);
            last = fillw;
        }
        fresh(); ph_toast(&F, &M, u, t0, t0 + 2500);
        for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_RECT && S.runs[i].fg == ht_rgb(PH_TOAST_BAR)) CHECK(S.runs[i].w == 294);   // half the time: half the bar
        // the slide: from y -170 at the start to 24 by 450 ms, monotonically, fast first
        int prev_y = -1000;
        for (uint32_t age = 0; age <= POD_TOAST_SLIDE_MS + 100; age += 30) {
            fresh(); ph_toast(&F, &M, u, t0, t0 + age);
            const int y = S.runs[0].y;
            CHECK(y >= prev_y && y <= 24 && y >= -170);
            if (age == 0) CHECK(y == -170);
            if (age >= POD_TOAST_SLIDE_MS) CHECK(y == 24);
            prev_y = y;
        }
        {   // ease out: the first 100 ms cover more ground than the last 100
            fresh(); ph_toast(&F, &M, u, t0, t0 + 100);
            const int y100 = S.runs[0].y;
            fresh(); ph_toast(&F, &M, u, t0, t0 + 350);
            const int y350 = S.runs[0].y;
            CHECK(y100 + 170 > 24 - y350);
        }
        // a clock before the start reads as the start; an entry with no text says Done / Failed; an engine with no logo draws the outline
        fresh(); ph_toast(&F, &M, u, t0, t0 - 50);
        CHECK(S.runs[0].y == -170);
        pod_model_unread_add(&M, "z", "weird", "", 1, t0);
        u = pod_model_unread_find(&M, "z");
        fresh(); ph_toast(&F, &M, u, t0, t0 + 1000);
        CHECK(text_run("Done") && text_run("weird") && S.count <= 10);
        { int outl = 0; for (int i = 0; i < S.count; i++) outl += S.runs[i].pro_kind == K_RECT_STROKE && S.runs[i].w == 44; CHECK(outl == 1); }
        ((pod_unread_t *)pod_model_unread_find(&M, "z"))->kind = POD_UNREAD_FAILED;
        fresh(); ph_toast(&F, &M, pod_model_unread_find(&M, "z"), t0, t0 + 1000);
        CHECK(text_run("Failed"));
        // a long name and message are cut inside the card (one line each)
        pod_model_unread_add(&M, "b", "backend", "A very long sentence without any stop that keeps going and going well past the right edge of the toast card and the glass besides", 1, t0);
        snprintf(M.agents[0].name, sizeof M.agents[0].name, "%s", "an-agent-name-that-is-far-too-long-for-the-toast-to-hold-on-one-line");
        fresh(); ph_toast(&F, &M, pod_model_unread_find(&M, "b"), t0, t0 + 1000);
        for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT) CHECK(S.runs[i].x + S.runs[i].w <= 640 + 40 - 26 + 2);
    }

    // ---- Agent, Recap, Talk, Inbox, Toast, Update (Task 10) ----
    {
        static pod_model_t M;
        static pod_nav_t N;
        const uint32_t t0 = 1000, now = 200000;
        pod_model_reset(&M);
        pod_model_agents_begin(&M);
        pod_model_agent(&M, "w", "landing", "claude", "Mac Studio");
        pod_model_agent(&M, "q", "harness-cli", "codex", "MacBook Pro");
        pod_model_agent(&M, "d", "desktop", "claude", "Mac Studio");
        pod_model_agent(&M, "f", "api-retry", "codex", "MacBook Pro");
        pod_model_agents_end(&M);
        cable_swarm_t sw[1];
        memset(sw, 0, sizeof sw);
        snprintf(sw[0].id, SWARM_ID_MAX, "t0");
        snprintf(sw[0].name, CABLE_NAME_MAX, "Desktop");
        sw[0].panes = sw[0].agents = 4;
        const char *ids[] = {"w", "q", "d", "f"};
        const char *const *lists[1] = {ids};
        uint8_t cnt[1] = {4};
        pod_model_swarms(&M, sw, lists, cnt, 1, "t0", NULL, 0);
        pod_model_link(&M, true);
        pod_model_turn(&M, "w", "started", NULL, 0, t0);
        for (int i = 0; i < 6; i++) { char t[24]; snprintf(t, sizeof t, "step %d", i); pod_model_turn(&M, "w", "step", t, 10 + i, t0 + 1000u * (unsigned)i); }
        pod_model_turn(&M, "w", "activity", "src/hero.tsx", 20, t0 + 9000);
        pod_model_turn(&M, "q", "started", NULL, 0, t0);
        pod_model_question(&M, "q", "Run the migration on the dev database now?");
        {   // pod_model_question clears steps[] (and ignores later ones while ASKING), so give the asking agent its lead-up directly
            pod_agent_t *qa = (pod_agent_t *)pod_model_find(&M, "q");
            const char *lead[] = {"Read migrations/0042.sql", "Ran the migration on a copy", "A third step"};
            for (int i = 0; i < 3; i++) { snprintf(qa->steps[i], sizeof qa->steps[i], "%s", lead[i]); qa->step_at_s[i] = (uint16_t)(12 + i * 18); }
            qa->step_count = 3;
        }
        pod_model_turn(&M, "d", "started", NULL, 0, t0);
        for (int i = 0; i < 8; i++) { char t[24]; snprintf(t, sizeof t, "dstep %d", i); pod_model_turn(&M, "d", "step", t, 10 + i, t0 + 100u * (unsigned)i); }
        pod_model_turn(&M, "d", "activity", "Wrapping up", 252, t0 + 1500);   // the turn's length comes with an activity
        pod_model_turn(&M, "d", "done", NULL, 252, t0 + 2000);
        static char recap[2100];
        for (int i = 0; i < 35; i++) strcat(recap, "The Relaxing chip now follows Rest until you pick a row. ");
        pod_model_recap(&M, "d", recap, false);
        pod_model_turn_stats(&M, "d", 54, 0, 0, -1, -1);
        pod_model_turn(&M, "f", "started", NULL, 0, t0);
        pod_model_turn(&M, "f", "error", NULL, 40, t0 + 40000);
        pod_model_clock(&M, now);
#define OPEN(id, v) do { pod_nav_init(&N); N.depth = 3; N.stack[0].view = POD_V_TABS; N.stack[1].view = POD_V_TAB; \
        snprintf(N.stack[1].tab_id, SWARM_ID_MAX, "t0"); N.stack[2].view = (v); snprintf(N.stack[2].agent, ID_MAX, "%s", id); } while (0)

        // ---- The room (Task 5): Agent and Recap draw one pet in its room; no bar, no tiles ----
        {
            static pod_model_t R;
            static pod_nav_t RN;
            const uint32_t r0 = 5000;
            pod_model_reset(&R);
            pod_model_agents_begin(&R);
            pod_model_agent(&R, "p", "payments", "claude", "Mac Studio");
            pod_model_agent(&R, "b", "backend", "codex", "MacBook Pro");
            pod_model_agent(&R, "d", "docs", "muse", "Mac Studio");
            pod_model_agent(&R, "q", "asker", "codex", "Mac Studio");
            pod_model_agent(&R, "f", "flaky", "claude", "Mac Studio");
            pod_model_agent(&R, "o", "away", "codex", "Mac Studio");
            pod_model_agent(&R, "n", "nopet", "gemini", "Mac Studio");
            pod_model_agents_end(&R);
            cable_swarm_t rsw[1];
            memset(rsw, 0, sizeof rsw);
            snprintf(rsw[0].id, SWARM_ID_MAX, "t0");
            snprintf(rsw[0].name, CABLE_NAME_MAX, "Room");
            rsw[0].panes = rsw[0].agents = 3;
            const char *rids[] = {"p", "b", "d"};
            const char *const *rlists[1] = {rids};
            uint8_t rcnt[1] = {3};
            pod_model_swarms(&R, rsw, rlists, rcnt, 1, "t0", NULL, 0);
            pod_model_link(&R, true);
            pod_model_turn(&R, "p", "started", NULL, 0, r0);
            pod_model_turn(&R, "p", "verb", "Cooking", 34, r0);
            pod_model_turn(&R, "p", "activity", "Simmering the payments refactor", 34, r0);
            pod_model_turn(&R, "b", "started", NULL, 0, r0);
            pod_model_turn(&R, "b", "done", NULL, 252, r0);
            pod_model_recap(&R, "b", "Done! The checkout test is fixed. I also tidied the fixtures.", false);
            pod_model_unread_add(&R, "b", "backend", "Done! The checkout test is fixed. I also tidied the fixtures.", 252, r0);
            pod_model_turn(&R, "f", "started", NULL, 0, r0);
            pod_model_turn(&R, "f", "error", NULL, 40, r0);
            pod_model_unread_add(&R, "f", "flaky", "The migration failed on the dev database.", 40, r0);
            pod_model_turn(&R, "q", "started", NULL, 0, r0);
            pod_model_question(&R, "q", "Can I delete 14 old test files?");
            ((pod_agent_t *)pod_model_find(&R, "o"))->state = POD_OFFLINE;
            pod_model_clock(&R, r0);
#define ROOM(id, v) do { pod_nav_init(&RN); RN.depth = 3; RN.stack[0].view = POD_V_TABS; RN.stack[1].view = POD_V_TAB; \
            snprintf(RN.stack[1].tab_id, SWARM_ID_MAX, "t0"); RN.stack[2].view = (v); snprintf(RN.stack[2].agent, ID_MAX, "%s", id); } while (0)
            // texts of the runs in a screen band, joined by spaces (a bubble wraps its sentence over rows)
#define BAND(buf, y0, y1) do { buf[0] = 0; for (int i_ = 0; i_ < S.count; i_++) if (S.runs[i_].pro_kind == K_TEXT && S.runs[i_].y >= (y0) && S.runs[i_].y < (y1)) { \
                if (buf[0]) strcat(buf, " "); strcat(buf, S.runs[i_].text); } } while (0)

            // working: the name, the activity in a thought, the green status line, 3 dots with the first on
            ROOM("p", POD_V_AGENT);
            fresh();
            ph_view_agent(&F, &RN, &R, r0);
            { const ht_run_t *n = text_run("payments"); CHECK(n && centred_run(n) && n->y >= 24 && n->y <= 40 && n->fg == ht_rgb(PH_ROOM_INK)); }
            { char band[400]; BAND(band, 96, 330); CHECK(strstr(band, "Simmering the payments refactor") != NULL); }
            { const ht_run_t *st = text_run("Cooking\xe2\x80\xa6 0:34"); CHECK(st && st->fg == ht_rgb(PH_ROOM_GREEN) && st->y > 590 && st->y < 640); }
            CHECK(S.background == ht_rgb(BLACK) && floor_runs() == 0);
            CHECK(rgb_runs(0x6A625B) == 3 && rgb_runs(0x47413C) == 0);   // the thought's edge and its two dots' edges
            CHECK(ph_room_scene(&R, pod_model_find(&R, "p")) == POD_SCENE_WORK);
            CHECK(!text_run("NOW") && !text_run("Running") && !text_run("Mac Studio"));   // no header, no bar
            CHECK(hits_of(POD_A_BACK) == 0 && hits_of(POD_A_INBOX) == 0);
            CHECK(ph_runs(&F) <= HT_RUNS);
            printf("runs room-working %d\n", ph_runs(&F));
            fresh();
            ph_view_agent(&F, &RN, &R, r0 + 3000);   // the status line moves with the clock
            CHECK(text_run("Cooking\xe2\x80\xa6 0:37"));
            // no activity: the thought shows the verb
            ((pod_agent_t *)pod_model_find(&R, "p"))->activity[0] = 0;
            fresh();
            ph_view_agent(&F, &RN, &R, r0);
            { char band[400]; BAND(band, 96, 330); CHECK(!strstr(band, "Simmering") && strstr(band, "Cooking") != NULL); }
            pod_model_turn(&R, "p", "activity", "Simmering the payments refactor", 34, r0);

            // no dots at the foot of a room
            {
                ROOM("b", POD_V_RECAP);
                fresh();
                ph_view_recap(&F, &RN, &R, r0);
                CHECK(dot_runs() == 0);
            }
            // a long name beside the recap's pet is cut with an ellipsis before x 660
            {
                pod_agent_t *lb = (pod_agent_t *)pod_model_find(&R, "b");
                char keep[sizeof lb->name];
                memcpy(keep, lb->name, sizeof keep);
                memset(lb->name, 'W', sizeof lb->name - 1); lb->name[sizeof lb->name - 1] = 0;
                ROOM("b", POD_V_RECAP);
                fresh();
                ph_view_recap(&F, &RN, &R, r0);
                const ht_run_t *n = NULL;
                for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_sb_34 && S.runs[i].y > 300) n = &S.runs[i];
                CHECK(n && n->x == 160 && n->x + n->w <= 660 + 2 && !strcmp(n->text + strlen(n->text) - 3, "\xe2\x80\xa6"));
                memcpy(lb->name, keep, sizeof keep);
            }

            // finished (unread FINISHED): straight to the recap (the Story): the whole recap in a large bubble, the numbers on one line, the pet
            // small, no hit (a vertical drag scrolls the host's pane, a tap does nothing), no collapsed bubble, no "tap to hear how"
            ROOM("b", POD_V_RECAP);
            CHECK(ph_room_scene(&R, pod_model_find(&R, "b")) == POD_SCENE_RELAX);
            {
                for (int v = 0; v < 2; v++) {   // a RECAP frame, and an Agent frame of an idle agent with a recap (a render before the nav's flip)
                    ROOM("b", v ? POD_V_AGENT : POD_V_RECAP);
                    fresh();
                    if (v) ph_view_agent(&F, &RN, &R, r0); else ph_view_recap(&F, &RN, &R, r0);
                    { char band[900]; BAND(band, 40, 560); CHECK(strstr(band, "Done! The checkout test is fixed.") && strstr(band, "I also tidied the fixtures.")); }
                    CHECK(F.scene->background == ht_rgb(BLACK) && text_run("backend"));   // the Max's black ground, the agent's name beside the pet, no stats line, no title on top
                    { int top = 0; for (int i = 0; i < S.count; i++) top += S.runs[i].pro_kind == K_TEXT && S.runs[i].y < 40; CHECK(top == 0); }
                    CHECK(!text_run("tap to hear how") && !text_run("z z z") && F.hit_count == 0);
                    { int bad = 0, blue = 0; for (int i = 0; i < S.count; i++) { bad += S.runs[i].pro_kind == K_RECT_AA && S.runs[i].fg == ht_rgb(0xF3D9DA); blue += S.runs[i].pro_kind == K_RECT_AA && S.runs[i].fg == ht_rgb(PH_LETTER); } CHECK(bad == 0 && blue >= 1); }
                    CHECK(!text_prefix("Cooking"));   // no status line
                    CHECK(ph_runs(&F) <= HT_RUNS);
                    if (!v) printf("runs recap %d\n", ph_runs(&F));
                }
                ROOM("b", POD_V_RECAP);   // Codex's Recap pet (HD, below 1x): baked, inside the arena
                fresh(); ph_view_recap(&F, &RN, &R, r0);
                check_baked();
                CHECK(pod_scroll_max(&RN, &R) == 0 && pod_scroll_pitch(&RN) == 0);
                // a long recap keeps the full bubble and scrolls inside it: row 8 whole, a bottom fade, the bubble's drag hit (no nav scroll)
                char big[1000];
                big[0] = 0;
                for (int i = 0; strlen(big) < 900; i++) { char t[40]; snprintf(t, sizeof t, "Sentence %d is here. ", i + 1); strcat(big, t); }
                pod_model_recap(&R, "b", big, false);
                CHECK(pod_scroll_max(&RN, &R) == 0 && pod_scroll_pitch(&RN) == 0);
                fresh();
                ph_view_recap(&F, &RN, &R, r0);
                {
                    int rows = 0;
                    const ht_run_t *last = NULL;
                    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_rg_36) { rows++; last = &S.runs[i]; }
                    CHECK(rows == 8 && last && last->w <= 532 + 2 && last->fg == ht_rgb(PH_LETTER_INK) && !ends_with_ellipsis(last));
                    CHECK(count_kind(POD_FADE) == 1 && fade_run(false) && hits_of(POD_A_RECAP_TEXT) == 1 && F.hit_count == 1);
                    CHECK(text_prefix("Sentence 1 ") && !text_prefix("Sentence 40") && ph_runs(&F) <= HT_RUNS);
                    printf("runs recap-long %d\n", ph_runs(&F));
                }
                // a short recap is not cut
                pod_model_recap(&R, "b", "A short one.", false);
                fresh();
                ph_view_recap(&F, &RN, &R, r0);
                CHECK(text_prefix("A short one.") && !text_prefix("A short one.\xe2\x80\xa6"));
                {   // malformed text (stray continuation bytes, an over-long word): rows are never empty, the layout ends
                    char bad[400];
                    memset(bad, 'W', sizeof bad); bad[sizeof bad - 1] = 0;
                    bad[0] = (char)0xbf; bad[1] = (char)0x80; bad[5] = ' '; bad[6] = (char)0xe2; bad[7] = (char)0x82;
                    pod_model_recap(&R, "b", bad, false);
                    fresh();
                    ph_view_recap(&F, &RN, &R, r0);
                    int rows = 0;
                    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_rg_36) { CHECK(S.runs[i].text[0]); rows++; }
                    CHECK(rows >= 1 && ph_runs(&F) <= HT_RUNS);
                }
                pod_model_recap(&R, "b", "Done! The checkout test is fixed. I also tidied the fixtures.", false);
            }
            // read or unread, the recap shows the same (the bell lives in Notices)
            pod_model_unread_read(&R, "b");
            ROOM("b", POD_V_RECAP);
            fresh();
            ph_view_recap(&F, &RN, &R, r0);
            { char band[900]; BAND(band, 40, 560); CHECK(strstr(band, "Done! The checkout test is fixed.") != NULL); }
            { int bell = 0; for (int i = 0; i < S.count; i++) bell += S.runs[i].pro_kind == K_TEXT && S.runs[i].fg == ht_rgb(0x006FFF); CHECK(bell == 0); }
            // an Agent room with no recap and nothing unread rests with the thought
            {
                pod_agent_t *rb = (pod_agent_t *)pod_model_find(&R, "b");
                const int lines = rb->recap_lines;
                rb->recap_lines = 0;
                CHECK(ph_room_scene(&R, rb) == POD_SCENE_REST);
                ROOM("b", POD_V_AGENT);
                fresh();
                ph_view_agent(&F, &RN, &R, r0);
                CHECK(text_run("z z z") && !text_run("tap to hear how") && F.hit_count == 0);
                CHECK(ph_runs(&F) <= HT_RUNS);
                printf("runs room-resting %d\n", ph_runs(&F));
                rb->recap_lines = lines;
            }

            // the group (bubble + tail + who row) is as tall as the text and centred; the who row follows the bubble
            {
                char big[1200];
                big[0] = 0;
                for (int i = 0; strlen(big) < 1000; i++) { char t2[40]; snprintf(t2, sizeof t2, "Sentence %d is here. ", i + 1); strcat(big, t2); }
                const char *txt[3] = {"A short one.",
                    "Fixed the checkout test and tidied the fixtures. I also renamed two helpers.", big};
                int prev_h = 0;
                for (int c = 0; c < 3; c++) {
                    pod_model_recap(&R, "b", txt[c], false);
                    ROOM("b", POD_V_RECAP);
                    fresh();
                    ph_view_recap(&F, &RN, &R, r0);
                    int rows = 0, bx = -1, by = 0, bw = 0, bh = 0;
                    for (int i = 0; i < S.count; i++) {
                        const ht_run_t *r = &S.runs[i];
                        if (r->pro_kind == K_TEXT && r->pro_font == &ph_rg_36) rows++;
                        if (r->pro_kind == K_RECT_AA && r->fg == ht_rgb(PH_LETTER)) { bx = r->x; by = r->y; bw = r->w; bh = r->pro_height; }
                    }
                    CHECK(bx == 60 && bw == 600 && bh == 56 + rows * 46 && rows >= 1 && rows <= 8);
                    if (c == 0) CHECK(rows == 1);
                    if (c == 1) CHECK(rows >= 2 && rows <= 3);
                    if (c == 2) CHECK(rows == 8);
                    CHECK(bh > prev_h);
                    prev_h = bh;
                    const int gh = bh + 18 + 122, top = by, bottom = 720 - (by + gh);
                    CHECK(top >= 40 && bottom >= 40 && top - bottom <= 2 && bottom - top <= 2);
                    const ht_run_t *nm = text_run("backend");
                    CHECK(nm && nm->x == 160 && nm->fg == ht_rgb(PH_ROOM_INK));
                    CHECK(nm->y > by + bh + 18 && nm->y < by + gh);
                    CHECK(!text_prefix("\xe2\x9c\x93") && !text_prefix("\xc3\x97") && ph_runs(&F) <= HT_RUNS);
                    CHECK(F.hit_count == (c == 2) && hits_of(POD_A_RECAP_TEXT) == (c == 2));   // only the long recap scrolls in its bubble
                    const ht_run_t *last = NULL;
                    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_rg_36) last = &S.runs[i];
                    CHECK(last && last->fg == ht_rgb(PH_LETTER_INK) && !ends_with_ellipsis(last));
                }
                pod_model_recap(&R, "b", "Done! The checkout test is fixed. I also tidied the fixtures.", false);
            }

            // failed (unread FAILED): the recap on the failed bubble (#F3D9DA), the REST pet
            ROOM("f", POD_V_RECAP);
            CHECK(ph_room_scene(&R, pod_model_find(&R, "f")) == POD_SCENE_REST);
            fresh();
            ph_view_recap(&F, &RN, &R, r0);
            { int bad = 0; for (int i = 0; i < S.count; i++) bad += S.runs[i].pro_kind == K_RECT_AA && S.runs[i].fg == ht_rgb(0xF3D9DA); CHECK(bad >= 1); }
            { char band[600]; BAND(band, 40, 560); CHECK(strstr(band, "The migration failed on the dev database.") != NULL); }
            CHECK(!text_run("tap to hear how") && F.hit_count == 0);
            CHECK(!text_prefix("\xc3\x97"));
            CHECK(ph_runs(&F) <= HT_RUNS);
            printf("runs recap-failed %d\n", ph_runs(&F));

            // a recap of more than 8 rows: up to 16 kept, a window of 8 scrolled by the frame's px, fades at the edges with more, the
            // bubble's drag hit carrying the scroll end. The view's wrap cache lives across this whole binary: a case that presets an
            // offset renders its text at 0 first (a changed text of the same agent starts at row 1, A2).
#define RECAP_AT(off) do { RN.stack[2].scroll = (int16_t)(off); fresh(); ph_view_recap(&F, &RN, &R, r0); } while (0)
            {
                static char lr[1200];
                static pod_agent_t was_d, was_f;   // d and f get long recaps below; the later cases see them as they were
                was_d = *pod_model_find(&R, "d");
                was_f = *pod_model_find(&R, "f");
                const ht_run_t *t[24];
                const uint16_t paper = ht_rgb(PH_LETTER), ground = ht_rgb(BLACK);

                // 8 rows: as today, no fade, no hit, the last row whole
                recap_rows(lr, sizeof lr, 8);
                pod_model_recap(&R, "b", lr, false);
                ROOM("b", POD_V_RECAP);
                RECAP_AT(0);
                CHECK(rect_run(K_RECT_AA, 60, 78, 600, 424, paper) && recap_texts(t, 24) == 8 && count_kind(POD_FADE) == 0);
                CHECK(hits_of(POD_A_RECAP_TEXT) == 0 && F.hit_count == 0 && t[7]->fg == ht_rgb(PH_LETTER_INK) && !ends_with_ellipsis(t[7]));

                // 12 rows at 0: rows 1..8, row 8 whole in ink, the bottom fade, the hit over the bubble, end (12 - 8) * 46
                recap_rows(lr, sizeof lr, 12);
                pod_model_recap(&R, "b", lr, false);
                RECAP_AT(0);
                CHECK(rect_run(K_RECT_AA, 60, 78, 600, 424, paper) && recap_texts(t, 24) == 8);
                CHECK(!strcmp(t[0]->text, "Row01-of-the-long-recap") && !strcmp(t[7]->text, "Row08-of-the-long-recap") && t[7]->fg == ht_rgb(PH_LETTER_INK));
                CHECK(count_kind(POD_FADE) == 1 && fade_run(false) && fade_run(false)->x == 94 && fade_run(false)->y == 446 && fade_run(false)->w == 532 && fade_run(false)->pro_height == 28);
                {
                    const pod_hit_t *h = nth_hit(POD_A_RECAP_TEXT, 0);
                    CHECK(F.hit_count == 1 && h && h->x == 60 && h->y == 78 && h->w == 600 && h->h == 424 && h->arg == 184);
                }
                CHECK(ph_runs(&F) <= HT_RUNS);

                // 12 rows at 69: rows 2..10 (a row shows once 4 px of it are in the window), both fades, the overflow covered
                RECAP_AT(69);
                CHECK(recap_texts(t, 24) == 9 && !strcmp(t[0]->text, "Row02-of-the-long-recap") && !strcmp(t[8]->text, "Row10-of-the-long-recap"));
                CHECK(count_kind(POD_FADE) == 2 && fade_run(true)->y == 106 && fade_run(false)->y == 446);
                CHECK(rect_run(K_RECT, 94, 60, 532, 18, ground) && rect_run(K_RECT, 94, 78, 532, 28, paper));
                CHECK(rect_run(K_RECT, 94, 474, 532, 28, paper) && rect_run(K_RECT, 94, 502, 532, 18, ground));
                printf("runs recap-scroll %d\n", ph_runs(&F));
                CHECK(ph_runs(&F) <= HT_RUNS);

                // the end and past it: rows 5..12 with the top fade only; below 0 draws as 0
                const int ends[2] = {184, 9999};
                for (int k = 0; k < 2; k++) {
                    RECAP_AT(ends[k]);
                    CHECK(recap_texts(t, 24) == 8 && !strcmp(t[0]->text, "Row05-of-the-long-recap") && !strcmp(t[7]->text, "Row12-of-the-long-recap"));
                    CHECK(count_kind(POD_FADE) == 1 && fade_run(true) && hits_of(POD_A_RECAP_TEXT) == 1 && nth_hit(POD_A_RECAP_TEXT, 0)->arg == 184);
                }
                RECAP_AT(-40);
                CHECK(recap_texts(t, 24) == 8 && !strcmp(t[0]->text, "Row01-of-the-long-recap") && count_kind(POD_FADE) == 1 && fade_run(false));

                // 20 rows: 16 kept, end 368; row 16 lighter and cut with an ellipsis, row 17 never drawn
                recap_rows(lr, sizeof lr, 20);
                pod_model_recap(&R, "b", lr, false);
                RECAP_AT(0);
                CHECK(nth_hit(POD_A_RECAP_TEXT, 0) && nth_hit(POD_A_RECAP_TEXT, 0)->arg == 368);
                CHECK(recap_texts(t, 24) == 8 && !strcmp(t[7]->text, "Row08-of-the-long-recap") && t[7]->fg == ht_rgb(PH_LETTER_INK));
                RECAP_AT(368);
                {
                    const int n = recap_texts(t, 24);
                    CHECK(n == 8 && !strncmp(t[n - 1]->text, "Row16", 5) && ends_with_ellipsis(t[n - 1]) && t[n - 1]->fg == ht_rgb(PH_LETTER_MORE));
                    CHECK(!text_prefix("Row17") && count_kind(POD_FADE) == 1 && fade_run(true) && ph_runs(&F) <= HT_RUNS);
                }

                // A2: the same text keeps its place; a new text of the same agent starts at row 1. The hit's id names the text's wrap:
                // the same while the text stays, another for a new text or another agent's (the glue's drag stops on it)
                char wrap[ID_MAX];
                recap_rows(lr, sizeof lr, 12);
                pod_model_recap(&R, "b", lr, false);
                RECAP_AT(0);
                snprintf(wrap, sizeof wrap, "%s", nth_hit(POD_A_RECAP_TEXT, 0)->id);
                RECAP_AT(100);
                CHECK(RN.stack[2].scroll == 100 && recap_texts(t, 24) >= 1 && !strcmp(t[0]->text, "Row03-of-the-long-recap"));
                CHECK(wrap[0] && !strcmp(nth_hit(POD_A_RECAP_TEXT, 0)->id, wrap));
                recap_rows(lr, sizeof lr, 14);
                pod_model_recap(&R, "b", lr, false);
                fresh(); ph_view_recap(&F, &RN, &R, r0);
                CHECK(RN.stack[2].scroll == 0 && recap_texts(t, 24) == 8 && !strcmp(t[0]->text, "Row01-of-the-long-recap"));
                CHECK(strcmp(nth_hit(POD_A_RECAP_TEXT, 0)->id, wrap));
                snprintf(wrap, sizeof wrap, "%s", nth_hit(POD_A_RECAP_TEXT, 0)->id);
                // another agent's recap, its frame preset: its first render keeps the offset
                pod_model_recap(&R, "d", lr, false);
                ROOM("d", POD_V_RECAP);
                RECAP_AT(100);
                CHECK(RN.stack[2].scroll == 100 && recap_texts(t, 24) >= 1 && !strcmp(t[0]->text, "Row03-of-the-long-recap"));
                CHECK(strcmp(nth_hit(POD_A_RECAP_TEXT, 0)->id, wrap));
                *(pod_agent_t *)pod_model_find(&R, "d") = was_d;

                // the Agent frame of an idle agent with a long recap (a render before the nav's flip): the same rows and hit
                recap_rows(lr, sizeof lr, 12);
                pod_model_recap(&R, "b", lr, false);
                ROOM("b", POD_V_AGENT);
                fresh(); ph_view_agent(&F, &RN, &R, r0);
                CHECK(recap_texts(t, 24) == 8 && !strcmp(t[0]->text, "Row01-of-the-long-recap") && count_kind(POD_FADE) == 1);
                CHECK(F.hit_count == 1 && nth_hit(POD_A_RECAP_TEXT, 0) && nth_hit(POD_A_RECAP_TEXT, 0)->y == 78 && nth_hit(POD_A_RECAP_TEXT, 0)->arg == 184);

                // failed and long: the covers and both fades in the pink fill, never the blue letter's
                pod_model_recap(&R, "f", lr, false);
                ROOM("f", POD_V_RECAP);
                RECAP_AT(0);
                RECAP_AT(69);
                {
                    const uint16_t pink = ht_rgb(0xF3D9DA);
                    CHECK(count_kind(POD_FADE) == 2 && fade_run(true)->fg == pink && fade_run(false)->fg == pink);
                    CHECK(rect_run(K_RECT, 94, 78, 532, 28, pink) && rect_run(K_RECT, 94, 474, 532, 28, pink));
                    for (int i = 0; i < S.count; i++) CHECK(S.runs[i].fg != paper || S.runs[i].pro_kind == K_TEXT);
                }
                *(pod_agent_t *)pod_model_find(&R, "f") = was_f;

                // malformed text far over 16 rows (stray continuation bytes, words wider than a row): rows never empty, end 368
                {
                    static char bad[2001];
                    char part[400];
                    memset(part, 'W', sizeof part);
                    part[0] = (char)0xbf; part[1] = (char)0x80; part[5] = ' '; part[6] = (char)0xe2; part[7] = (char)0x82;
                    for (int k = 0; k < 5; k++) memcpy(bad + k * 400, part, 400);
                    bad[2000] = 0;
                    pod_model_recap(&R, "b", bad, false);
                    ROOM("b", POD_V_RECAP);
                    RECAP_AT(0);
                    const int offs[3] = {0, 100, 368};
                    for (int k = 0; k < 3; k++) {
                        RECAP_AT(offs[k]);
                        for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT) CHECK(S.runs[i].text[0]);
                        CHECK(nth_hit(POD_A_RECAP_TEXT, 0) && nth_hit(POD_A_RECAP_TEXT, 0)->arg == 368 && ph_runs(&F) <= HT_RUNS);
                    }
                }
                pod_model_recap(&R, "b", "Done! The checkout test is fixed. I also tidied the fixtures.", false);
            }
#undef RECAP_AT

            // question: the ASK scene, the question in a speech bubble, no answers, no mic, no YOU bubble
            ROOM("q", POD_V_AGENT);
            CHECK(ph_room_scene(&R, pod_model_find(&R, "q")) == POD_SCENE_ASK);
            fresh();
            ph_view_agent(&F, &RN, &R, r0);
            { char band[600]; BAND(band, 96, 400); CHECK(strstr(band, "Can I delete 14 old test files?") != NULL); }
            for (int i = 0; i < S.count; i++) {
                CHECK(!(S.runs[i].pro_kind == K_RECT_AA && S.runs[i].fg == ht_rgb(0xC6AAEF)));
                CHECK(S.runs[i].pro_kind != K_TEXT || !strstr(S.runs[i].text, "Answer"));
            }
            CHECK(hits_of(POD_A_TALK) == 0);
            CHECK(S.background == ht_rgb(BLACK) && floor_runs() == 0);
            CHECK(ph_runs(&F) <= HT_RUNS);
            printf("runs room-question %d\n", ph_runs(&F));

            // offline: REST and the thought
            ROOM("o", POD_V_AGENT);
            CHECK(ph_room_scene(&R, pod_model_find(&R, "o")) == POD_SCENE_REST);
            fresh();
            ph_view_agent(&F, &RN, &R, r0);
            { char band[300]; BAND(band, 96, 400); CHECK(strstr(band, "My machine is offline.") != NULL); }
            CHECK(S.background == ht_rgb(BLACK) && floor_runs() == 0);
            CHECK(ph_runs(&F) <= HT_RUNS);

            // an engine with no pet: its logo or the ">_" outline, and the same thought
            ROOM("n", POD_V_AGENT);
            fresh();
            ph_view_agent(&F, &RN, &R, r0);
            CHECK(text_run("nopet") && text_run("z z z") && text_run(">_"));
            CHECK(S.background == ht_rgb(BLACK) && floor_runs() == 0);
            {   // the ">_" box is filled with the black ground (the stroke run keeps its fill in text)
                int boxes = 0;
                for (int i = 0; i < S.count; i++) {
                    if (S.runs[i].pro_kind != K_RECT_STROKE) continue;
                    uint16_t fill;
                    memcpy(&fill, S.runs[i].text, sizeof fill);
                    CHECK(fill == ht_rgb(BLACK));
                    boxes++;
                }
                CHECK(boxes == 1);
            }
            CHECK(ph_runs(&F) <= HT_RUNS);

            // the idle agent of a room rests: the REST scene
            ROOM("d", POD_V_AGENT);
            CHECK(ph_room_scene(&R, pod_model_find(&R, "d")) == POD_SCENE_REST);
            CHECK(ph_runs(&F) <= HT_RUNS);

            // the longest sentences stay inside the run budget
            {
                pod_agent_t *pa = (pod_agent_t *)pod_model_find(&R, "p");
                for (int i = 0; i < 30; i++) strcat(pa->activity, " alpha beta");
                ROOM("p", POD_V_AGENT);
                fresh();
                ph_view_agent(&F, &RN, &R, r0);
                CHECK(ph_runs(&F) <= HT_RUNS);
                int rows = 0;
                for (int i = 0; i < S.count; i++) rows += S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_sb_32;
                CHECK(rows <= 2);
            }
            CHECK(pod_scroll_max(&RN, &R) == 0);
        }

        // Talk (Pets): only the pet and the name. Listening = LISTEN scene, sending = SEND scene; no bubbles, wave, dots or "Sent".
        OPEN("w", POD_V_TALK);
        N.talk_started_ms = now - 3000;
        for (int k = 0; k < 2; k++) {
            fresh();
            F.mic_level = k ? 4 : 0;
            N.sending = k == 1;
            N.send_started_ms = now - 500;
            ph_view_talk(&F, &N, &M, now);
            int bars = 0, bubbles = 0;
            for (int i = 0; i < S.count; i++) {
                bars += S.runs[i].pro_kind == K_RECT && S.runs[i].w == 9;
                bubbles += S.runs[i].pro_kind == K_RECT_AA && (S.runs[i].fg == ht_rgb(0xC6AAEF) || S.runs[i].fg == ht_rgb(0x2C2826));
            }
            CHECK(bars == 0 && bubbles == 0 && dot_runs() == 0);
            CHECK(S.background == ht_rgb(BLACK) && floor_runs() == 0 && text_run("landing") && centred_run(text_run("landing")));
            CHECK(!text_run("Sent") && !text_run("Tap anywhere to send") && !text_run("Sending\xe2\x80\xa6") && !text_run("To landing"));
            for (int i = 0; i < S.count; i++) CHECK(S.runs[i].pro_kind != K_TEXT || S.runs[i].pro_font != &ph_sb_22);
            if (!k) CHECK(F.hit_count && F.hits[F.hit_count - 1].action == POD_A_TALK && F.hits[F.hit_count - 1].w == POD_W);   // topmost: the whole screen sends
            CHECK(ph_runs(&F) <= HT_RUNS);
            printf("runs talk-%s %d\n", k ? "send" : "listen", ph_runs(&F));
        }
        // the SEND scene plays once from the stop tap: renders at send_started + 0 and + a few steps differ, and the clock asks for its next step soon
        {
            const char *ids[] = {"w", "b"};
            for (int e = 0; e < 2; e++) {
                OPEN(ids[e], POD_V_TALK);
                const pod_agent_t *ta = pod_model_find(&M, ids[e]);
                if (!ta) continue;
                CHECK(pod_pet_has(ta->engine, POD_SCENE_SEND));
                N.sending = true;
                N.send_started_ms = now - 100000u;
                uint32_t hashes[5];
                static ht_run_t first[HT_RUNS];
                int cnt0 = 0;
                const uint32_t at[5] = {0, 300, 600, 900, 1200};
                for (int j = 0; j < 5; j++) {
                    N.send_started_ms = now - at[j];
                    fresh();
                    ph_view_talk(&F, &N, &M, now);
                    uint32_t h = 2166136261u;
                    for (int i = 0; i < S.count; i++) {
                        const unsigned char *b = (const unsigned char *)&S.runs[i];
                        for (size_t k = 0; k < sizeof S.runs[i]; k++) h = (h ^ b[k]) * 16777619u;
                    }
                    hashes[j] = h;
                    if (!j) { cnt0 = S.count; memcpy(first, S.runs, sizeof(ht_run_t) * (size_t)S.count); }
                }
                (void)cnt0; (void)first;
                { bool differ = false; for (int j = 1; j < 5; j++) differ |= hashes[j] != hashes[0]; CHECK(differ); }   // the scene advances with its start time
                N.send_started_ms = now;
                CHECK(pod_view_next_ms(&N, &M, now) < 1000);
                N.sending = false;
            }
        }
        // the clock follows the pet's own animation: listening's waves and bars are drawn from the clock, so every 33 ms frame
        // (#5086: the scene costs about 3 ms on the device), and always ON that frame so the pet's 66 ms steps are drawn in turn
        N.sending = false;
        {
            const char *ids[] = {"w", "b"};
            for (int e = 0; e < 2; e++) {
                OPEN(ids[e], POD_V_TALK);
                const pod_agent_t *ta = pod_model_find(&M, ids[e]);
                if (!ta) continue;
                N.talk_started_ms = now - 3000;
                for (int sending = 0; sending < 2; sending++) {
                    N.sending = sending;
                    N.send_started_ms = now - 100000u;   // long played: SEND holds its last step
                    for (uint32_t t = now; t < now + 400; t += 7) {
                        const uint32_t ms = pod_view_next_ms(&N, &M, t);
                        CHECK(ms == ph_talk_next_ms(&N, &M, t) && ms >= 1 && (!sending || ms <= 1000));
                        if (!sending) CHECK(ms <= POD_PET_STEP_MS && (t + ms) % POD_PET_STEP_MS == 0);   // listening: every frame, never between
                    }
                }
                N.sending = false;
            }
        }
        N.sending = false;

        // Notices: asking agents first (model order), then unread entries newest first. A row = face, bubble, name + age, text.
        {
            pod_model_unread_clear(&M);
            pod_model_question(&M, "q", "Delete 14 old files?");
            pod_model_unread_add(&M, "f", "api-retry", "Picked the blue hero image. Then it shipped.", 40, now - 300000u);   // 5m, the older
            pod_model_unread_add(&M, "d", "desktop", "Fixed the checkout test. All green.", 40, now - 120000u);              // 2m, the newer
            pod_model_clock(&M, now);
            pod_nav_init(&N);
            N.depth = 2; N.stack[0].view = POD_V_TABS; N.stack[1].view = POD_V_INBOX;
            fresh();
            ph_view_inbox(&F, &N, &M, now);
            const ht_run_t *rq = text_prefix("Delete 14 old files?"), *rd = text_prefix("Fixed the checkout test."), *rf = text_prefix("Picked the blue hero");
            CHECK(rq && rd && rf && rq->y < rd->y && rd->y < rf->y);   // notices_order
            CHECK(rq->pro_font == &ph_sb_32 && rq->x == 216);
            CHECK(text_run("Notices") && text_run("Notices")->x == 60 && text_run("Notices")->y == 40 && text_run("Notices")->fg == ht_rgb(PH_ROOM_INK) && !centred_run(text_run("Notices")));
            CHECK(text_run("3 new") && text_run("3 new")->fg == ht_rgb(PH_ROOM_MUTED) && text_run("3 new")->x > text_run("Notices")->x + text_run("Notices")->w);   // N = the rows on the list
            CHECK(dot_runs() == 0 && text_run("asks") && text_run("2m") && text_run("5m"));
            CHECK(hits_of(POD_A_OPEN_NOTIF) == 2 && hits_of(POD_A_FOLLOW) == 1 && F.hit_count == 3);
            const pod_hit_t *h0 = &F.hits[0], *h1 = &F.hits[1], *h2 = &F.hits[2];
            CHECK(h0->action == POD_A_FOLLOW && !strcmp(h0->id, "q") && !strcmp(M.agents[h0->arg].id, "q"));
            CHECK(h1->action == POD_A_OPEN_NOTIF && !strcmp(h1->id, "d") && h2->action == POD_A_OPEN_NOTIF && !strcmp(h2->id, "f"));
            CHECK(h0->y < h1->y && h1->y < h2->y && h1->y - h0->y == 170 && h0->y <= 120);
            int speech = 0, faces = 0, tails = 0;
            for (int i = 0; i < S.count; i++) {
                speech += S.runs[i].pro_kind == K_RECT_AA && S.runs[i].fg == ht_rgb(PH_LETTER) && S.runs[i].w == 470;
                faces += S.runs[i].pro_kind == K_RECT_AA && S.runs[i].fg == ht_rgb(BLACK) && S.runs[i].w == 110;   // the box melts into the black (#4949)
                tails += S.runs[i].pro_kind != K_RECT_AA && S.runs[i].pro_kind != K_TEXT && S.runs[i].fg == ht_rgb(PH_LETTER);
            }
            CHECK(speech == 3 && faces == 3 && tails >= 3);   // a bubble, an avatar box and a tail each
            CHECK(rq->y >= 120 && S.background == ht_rgb(BLACK));   // Notices is on black, as the agent room (#4949)
            CHECK(!text_run("NEEDS YOU") && !text_run("FINISHED") && !text_run("FAILED"));
            pod_nav_act(&N, &M, h0->action, h0->arg, now);   // an asking agent opens by FOLLOW
            CHECK(N.stack[N.depth - 1].view == POD_V_AGENT && !strcmp(N.stack[N.depth - 1].agent, "q"));
            N.depth = 2; N.stack[1].view = POD_V_INBOX;
            CHECK(pod_scroll_pitch(&N) == 170 && pod_scroll_max(&N, &M) == 0);

            // notices_runs: long texts stay inside the budget (at most two rows, the second cut with an ellipsis); three rows show, more scroll by rows
            pod_model_unread_clear(&M);
            pod_model_question_close(&M, "q");
            const char *eng[] = {"w", "q", "d", "f"};
            const char *longmsg = "The Relaxing chip now follows Rest until you pick a row for it, and every one of the fifty four pet settings tests passes on all of the targets we ship";
            for (int i = 0; i < 4; i++) pod_model_unread_add(&M, eng[i], "someone", longmsg, 40, now - 60000u * (unsigned)(i + 1));
            fresh();
            ph_view_inbox(&F, &N, &M, now);
            CHECK(hits_of(POD_A_OPEN_NOTIF) == 3 && ph_runs(&F) <= HT_RUNS && text_run("4 new"));
            for (int i = 0; i < F.hit_count; i++) CHECK(F.hits[i].y + F.hits[i].h <= POD_W);
            {
                int msgrows = 0, cut = 0;
                for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_sb_32) {
                    msgrows++;
                    cut += !strcmp(S.runs[i].text + strlen(S.runs[i].text) - 3, "\xe2\x80\xa6");
                }
                CHECK(msgrows == 6 && cut == 3);   // two rows each, the second cut
            }
            printf("runs notices-3 %d\n", ph_runs(&F));
            CHECK(pod_scroll_max(&N, &M) == 1);
            pod_model_question(&M, "q", "Delete 14 old files?");
            // an asking agent's own unread entry is not listed twice: its question row says it
            fresh();
            ph_view_inbox(&F, &N, &M, now);
            CHECK(hits_of(POD_A_FOLLOW) == 1 && hits_of(POD_A_OPEN_NOTIF) == 2 && pod_scroll_max(&N, &M) == 1);
            for (int i = 0; i < F.hit_count; i++) CHECK(F.hits[i].action != POD_A_OPEN_NOTIF || strcmp(F.hits[i].id, "q"));
            pod_model_unread_add(&M, "x", "someone", longmsg, 40, now - 600000u);
            CHECK(pod_scroll_max(&N, &M) == 2);
            N.stack[1].scroll = 1;
            fresh();
            ph_view_inbox(&F, &N, &M, now);
            CHECK(hits_of(POD_A_FOLLOW) == 0 && hits_of(POD_A_OPEN_NOTIF) == 3 && ph_runs(&F) <= HT_RUNS);
            N.stack[1].scroll = 0;
        }
        // Notices wakes only when a visible age text turns over ("now", minutes, hours, days), not on a beat: a quiet list is neither redrawn nor rebuilt
        {
            pod_model_unread_clear(&M);
            pod_model_question_close(&M, "q");
            pod_model_unread_add(&M, "f", "api-retry", "Picked the blue hero image.", 40, now - 130000u);   // 2m10s old
            pod_model_clock(&M, now);
            pod_nav_init(&N);
            N.depth = 2; N.stack[0].view = POD_V_TABS; N.stack[1].view = POD_V_INBOX;
            CHECK(pod_view_next_ms(&N, &M, now) == 50000u && ph_inbox_next_ms(&N, &M, now) == 50000u);   // the 3m mark
            fresh(); pod_model_clock(&M, now + 49999u); ph_view_inbox(&F, &N, &M, now + 49999u);
            CHECK(text_run("2m") && !text_run("3m"));
            fresh(); pod_model_clock(&M, now + 50000u); ph_view_inbox(&F, &N, &M, now + 50000u);
            CHECK(text_run("3m") && !text_run("2m"));
            pod_model_unread_clear(&M);
            pod_model_unread_add(&M, "f", "api-retry", "Picked the blue hero image.", 40, now - 20000u);   // "now" for 40 more seconds
            CHECK(ph_inbox_next_ms(&N, &M, now) == 40000u);
            pod_model_unread_clear(&M);
            pod_model_unread_add(&M, "f", "api-retry", "Picked the blue hero image.", 40, now - 3500000u);   // 58m20s: "59m" in 40 s
            CHECK(ph_inbox_next_ms(&N, &M, now) == 40000u);
            pod_model_unread_clear(&M);
            CHECK(ph_inbox_next_ms(&N, &M, now) == 60000u);   // nothing aged on screen: the model's own changes redraw it
            pod_model_question(&M, "q", "Delete 14 old files?");
            CHECK(ph_inbox_next_ms(&N, &M, now) == 60000u);   // an asking row says "asks": no clock
            pod_model_question_close(&M, "q");
            CHECK(pod_view_next_ms(&N, &M, now) == 60000u);
        }

        // Notices faces are resampled once (baked): a second raster adds nothing, and a row of another engine adds its own
        {
            static uint16_t shot[720 * 720];
            pod_model_unread_clear(&M);
            pod_model_unread_add(&M, "w", "someone", "Fixed the test.", 40, now - 60000u);
            pod_cell_bake_reset();
            fresh(); ph_view_inbox(&F, &N, &M, now);
            ht_raster(&S, (ht_rect_t){0, 0, 720, 720}, shot);
            const unsigned one = pod_cell_bakes();
            const pod_agent_t *wa = pod_model_find(&M, "w");
            CHECK(wa && one == (pod_pet_for(wa->engine) ? 1u : 0u));
            fresh(); ph_view_inbox(&F, &N, &M, now);
            ht_raster(&S, (ht_rect_t){0, 0, 720, 720}, shot);
            CHECK(pod_cell_bakes() == one);
            const char *other = NULL;
            for (int i = 0; i < M.agent_count && !other; i++)
                if (pod_pet_for(M.agents[i].engine) && wa && strcmp(M.agents[i].engine, wa->engine)) other = M.agents[i].id;
            if (other) {
                pod_model_unread_add(&M, other, "else", "Another engine's face.", 40, now - 90000u);
                fresh(); ph_view_inbox(&F, &N, &M, now);
                ht_raster(&S, (ht_rect_t){0, 0, 720, 720}, shot);
                CHECK(pod_cell_bakes() == one + 1);   // the new engine's face, the first one found again
            }
            pod_model_unread_clear(&M);
        }

        // Codex's Inbox faces (HD, below 1x): all baked, inside the arena
        pod_model_unread_clear(&M);
        pod_model_unread_add(&M, "q", "harness-cli", "Asked about the retry.", 40, now - 60000u);
        pod_model_unread_add(&M, "f", "api-retry", "Picked the blue hero image.", 40, now - 90000u);
        fresh(); ph_view_inbox(&F, &N, &M, now);
        check_baked();
        pod_model_unread_clear(&M);

        // notices_empty
        pod_model_unread_clear(&M);
        pod_model_question_close(&M, "q");
        fresh();
        ph_view_inbox(&F, &N, &M, now);
        CHECK(text_run("Nothing new") && text_run("Nothing new")->fg == ht_rgb(PH_ROOM_MUTED) && F.hit_count == 0 && text_run("Notices") && !text_prefix("0 new") && !strstr(S.runs[0].text, "new"));
        pod_model_unread_add(&M, "d", "desktop", "The Relaxing chip now follows Rest.", 252, now - 1000u);
        pod_model_question(&M, "q", "Run the migration on the dev database now?");
        struct { const char *name; pod_view_t v; int tab; } scr[] = {
            {"tabs", POD_V_TABS, 0}, {"agent-w", POD_V_AGENT, 0}, {"agent-q", POD_V_AGENT, 1}, {"recap", POD_V_RECAP, 0},
            {"talk", POD_V_TALK, 0}, {"inbox", POD_V_INBOX, 0}};
        for (unsigned i = 0; i < sizeof scr / sizeof scr[0]; i++) {
            const char *aid = scr[i].tab == 1 ? "q" : scr[i].v == POD_V_RECAP ? "d" : "w";
            pod_nav_init(&N);
            if (scr[i].v == POD_V_TABS) { }
            else if (scr[i].v == POD_V_INBOX) { N.depth = 2; N.stack[0].view = POD_V_TABS; N.stack[1].view = POD_V_INBOX; }
            else OPEN(aid, scr[i].v);
            N.talk_started_ms = now - 3000;
            fresh();
            F.mic_level = 3;
            ph_render(&F, &N, &M, now);
            printf("runs %s %d\n", scr[i].name, ph_runs(&F));
            CHECK(ph_runs(&F) <= HT_RUNS);
        }

        // Update (option B, "Harness ring"): black ground (#4949), "Harness", a ring with the percent, the target version and one status line; no hits
        fresh();
        ph_view_ota(&F, "0.1.1", "0.1.2", 62, false);
        CHECK(S.runs[0].pro_kind == K_RECT && S.runs[0].x == 0 && S.runs[0].y == 0 && S.runs[0].w == 720 && S.runs[0].pro_height == 720);
        CHECK(S.runs[0].fg == ht_rgb(BLACK) && F.hit_count == 0);
        CHECK(text_run("Harness") && text_run("62") && text_run("62")->pro_font == &ph_bd_84 && text_run("%") && text_run("%")->x > text_run("62")->x);
        CHECK(text_run("Updating to 0.1.2") && text_prefix("Writing the new firmware") && !text_run("0.1.1"));
        int arcs = 0;
        for (int i = 0; i < S.count; i++) arcs += S.runs[i].pro_kind == POD_ARC;
        CHECK(arcs == 2 && ph_runs(&F) <= 24);   // the track and the done part
        printf("runs ota %d\n", ph_runs(&F));
        fresh();
        ph_view_ota(&F, "0.1.1", "0.1.2", 0, false);
        arcs = 0;
        for (int i = 0; i < S.count; i++) arcs += S.runs[i].pro_kind == POD_ARC;
        CHECK(arcs == 1 && text_run("0"));   // nothing done yet: the track alone
        fresh();
        ph_view_ota(&F, "0.1.1", "0.1.2", 100, false);
        CHECK(text_run("100") && text_prefix("Checking the new firmware"));
        fresh();
        ph_view_ota(&F, "0.1.1", "0.1.2", 40, true);
        CHECK(text_run("100") && text_run("Restarting into 0.1.2") && text_run("Almost there"));
    }
    // Bubbles
    {   // malformed UTF-8 from the host (a lead byte, then a run of continuation bytes, past the cache's bypass length) stays in its rows
        static char bad[520];
        bad[0] = (char)0xC3; memset(bad + 1, 0x80, 500); bad[501] = 0;
        fresh();
        CHECK(ph_bubble_height(&ph_sb_34, 640, bad, 3, false) > 0);
        (void)ph_bubble(&S, PH_SPEECH, 40, 100, 640, 100, 0, &ph_sb_34, bad, 3, NULL);
        for (int i = 0; i < S.count; i++) CHECK(memchr(S.runs[i].text, 0, sizeof S.runs[i].text) != NULL);
        bad[200] = 0;   // and the cached path
        fresh();
        (void)ph_bubble(&S, PH_SPEECH, 40, 100, 640, 100, 0, &ph_sb_34, bad, 3, NULL);
        for (int i = 0; i < S.count; i++) CHECK(memchr(S.runs[i].text, 0, sizeof S.runs[i].text) != NULL);
    }
    {   // a layout is worked out once per text: the height and the bubble of one frame share it, and so does every beat after it
        const char *q = "Run the migration on the dev database now, or do you want me to wait until the retry queue drains and the nightly backup has finished?";
        (void)ph_bubble_height(&ph_sb_34, 640, q, 3, false);
        const unsigned l0 = ph_bubble_layouts();
        for (int i = 0; i < 5; i++) { fresh(); (void)ph_bubble_height(&ph_sb_34, 640, q, 3, false); (void)ph_bubble(&S, PH_SPEECH, 40, 100, 640, 100, 0, &ph_sb_34, q, 3, NULL); }
        CHECK(ph_bubble_layouts() == l0);
        const int rows = ph_bubble_rows(&ph_sb_34, 640, q, 3);
        CHECK(rows >= 2 && rows <= 3 && ph_bubble_layouts() == l0);
        (void)ph_bubble_height(&ph_sb_34, 600, q, 3, false);   // another width, face, budget or text is its own layout
        CHECK(ph_bubble_layouts() == l0 + 1);
        (void)ph_bubble_height(&ph_sb_32, 640, q, 3, false);
        (void)ph_bubble_height(&ph_sb_34, 640, q, 2, false);
        (void)ph_bubble_height(&ph_sb_34, 640, "Another question?", 3, false);
        CHECK(ph_bubble_layouts() == l0 + 4);
        fresh();   // the cached rows are the ones laid out afresh: the same runs and height as the first time, after the slots have been reused
        const int h1 = ph_bubble(&S, PH_SPEECH, 40, 100, 640, 100, 0, &ph_sb_34, q, 3, NULL);
        static ht_run_t keep[HT_RUNS]; const int n1 = S.count; memcpy(keep, S.runs, sizeof(ht_run_t) * (size_t)n1);
        for (int i = 0; i < 8; i++) { char other[64]; snprintf(other, sizeof other, "filler %d", i); (void)ph_bubble_height(&ph_sb_34, 640, other, 3, false); }
        fresh();
        const int h2 = ph_bubble(&S, PH_SPEECH, 40, 100, 640, 100, 0, &ph_sb_34, q, 3, NULL);
        CHECK(h1 == h2 && S.count == n1 && !memcmp(keep, S.runs, sizeof(ht_run_t) * (size_t)n1));
    }
    {
        const char *long120 = "Fixed the flaky login test by waiting for the session cookie before asserting, then reran the whole suite twice to be sure it holds";
        fresh();
        int h2 = ph_bubble(&S, PH_SPEECH, 20, 100, 440, 120, 0, &ph_sb_32, long120, 2, NULL);
        int nt = 0; const ht_run_t *last = NULL;
        for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT) { nt++; last = &S.runs[i]; }
        CHECK(nt == 2);
        { size_t n = strlen(last->text); CHECK(n >= 3 && !strcmp(last->text + n - 3, "\xe2\x80\xa6")); }
        CHECK(h2 == 44 + 2 * ph_sb_32.height);
        // kinds: the body's fill is the first rect run of that colour
        struct { ph_bubble_kind_t k; unsigned rgb; } kinds[] = {{PH_SPEECH, 0xF7F2EA}, {PH_THOUGHT, 0x2C2826}, {PH_YOU, 0xC6AAEF}, {PH_SPEECH_BAD, 0xF3D9DA}};
        for (int k = 0; k < 4; k++) {
            fresh();
            ph_bubble(&S, kinds[k].k, 20, 100, 440, 120, 0, &ph_sb_32, "Hello", 2, NULL);
            int found = 0, edge = 0;
            for (int i = 0; i < S.count; i++) {
                if (S.runs[i].pro_kind == K_RECT_AA && S.runs[i].fg == ht_rgb(kinds[k].rgb) && S.runs[i].w == (kinds[k].k == PH_THOUGHT ? 436 : 440)) found++;
                if (S.runs[i].pro_kind == K_RECT_AA && S.runs[i].fg == ht_rgb(0x6A625B)) edge++;
            }
            CHECK(found == 1);
            CHECK(edge == (kinds[k].k == PH_THOUGHT ? 1 : 0));
        }
        // runs: 2 rows plus a muted row
        fresh();
        ph_bubble(&S, PH_SPEECH, 20, 100, 440, 120, 0, &ph_sb_32, long120, 2, "Tests 24 passed");
        printf("runs bubble 2 rows + muted %d\n", ph_runs(&F));
        CHECK(S.count <= 8 && text_run("Tests 24 passed")->fg == ht_rgb(0x7B746C));
        fresh();
        ph_bubble(&S, PH_THOUGHT, 20, 100, 440, 120, 1, &ph_sb_32, long120, 2, "Tests 24 passed");
        CHECK(S.count <= 8);
        // height grows with rows
        fresh();
        int h1 = ph_bubble(&S, PH_YOU, 20, 100, 440, 120, 0, &ph_sb_32, "Hi", 2, NULL);
        CHECK(h1 < h2);
        fresh();
        ph_thought_dots(&S, 100, 100, 130, 70);
        CHECK(S.count == 4 && rgb_runs(0x6A625B) == 2 && rgb_runs(0x2C2826) == 2);
        fresh();
        ph_bell(&S, 40, 40, 3);
        CHECK(text_run("3") && text_run("3")->fg == ht_rgb(0x006FFF));        // newlines, returns and tabs read as spaces (ht_pro_text would stop at a newline)
        fresh();
        ph_bubble(&S, PH_SPEECH, 20, 100, 640, 120, 0, &ph_sb_32, "line one\nline two\r\n\tline three", 2, "tab\there");
        CHECK(text_run("line one line two   line three") && text_run("tab here"));
        for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT) CHECK(!strpbrk(S.runs[i].text, "\n\r\t"));
        // the measure is the draw: the height and rows ph_bubble returns/uses are what ph_bubble_height/_rows say, for every kind of text
        {
            const char *const texts_[] = {"Hi", "line one\nline two", long120, "Superlongunbrokenwordthatcannotpossiblyfitinsidetheinnerwidthofabubbleatall and more",
                "caf\xc3\xa9 \xe2\x80\x94 \xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac\xe2\x82\xac", ""};
            for (unsigned t = 0; t < sizeof texts_ / sizeof *texts_; t++)
                for (int w = 200; w <= 640; w += 220)
                    for (int mr = 1; mr <= 3; mr++)
                        for (int mu = 0; mu < 2; mu++) {
                            fresh();
                            int h = ph_bubble(&S, PH_SPEECH, 20, 100, w, 0, 0, &ph_sb_34, texts_[t], mr, mu ? "muted" : NULL), nt = 0;
                            CHECK(h == ph_bubble_height(&ph_sb_34, w, texts_[t], mr, mu));
                            for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT) nt++;
                            CHECK(nt - mu == ph_bubble_rows(&ph_sb_34, w, texts_[t], mr));
                            for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT) {   // whole code points only
                                const char *c = S.runs[i].text;
                                for (; *c; c++) if (((unsigned char)*c & 0xc0) == 0x80) CHECK(c > S.runs[i].text);
                                CHECK(S.runs[i].w <= w - 56 + 1);
                                size_t n = strlen(S.runs[i].text);
                                for (size_t k = 0; k < n;) {   // valid UTF-8, nothing cut in half
                                    unsigned char b = (unsigned char)S.runs[i].text[k];
                                    size_t l = b < 0x80 ? 1 : b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : 2;
                                    CHECK(b < 0x80 || b >= 0xc0);
                                    CHECK(k + l <= n);
                                    for (size_t j = 1; j < l; j++) CHECK(((unsigned char)S.runs[i].text[k + j] & 0xc0) == 0x80);
                                    k += l;
                                }
                            }
                        }
        }
        {   // one first_sentence for the room and Notices
            char o[128];
            ph_first_sentence(o, sizeof o, "Fixed the flaky login test. Then shipped it.");
            CHECK(!strcmp(o, "Fixed the flaky login test."));
            ph_first_sentence(o, sizeof o, "Done! The checkout test is fixed. More.");
            CHECK(!strcmp(o, "Done! The checkout test is fixed."));   // a short opener takes the next sentence
            ph_first_sentence(o, sizeof o, "no end\nof line");
            CHECK(!strcmp(o, "no end of line"));
            snprintf(o, sizeof o, "A. B\nC.");
            ph_first_sentence(o, sizeof o, o);   // in place
            CHECK(!strcmp(o, "A. B C."));
        }
    }
    {   // Home's Working card (option D): the working agents newest first, three to a page, a tap on a pet, the colour of one engine
        static pod_model_t M;
        static pod_nav_t N;
        static cable_swarm_t sw[1];
        static const char *const *lists[1];
        static uint8_t counts[1] = {1};
        static const char *const w0[] = {"w1"};
        static const char *const eng[5] = {"claude", "codex", "muse", "kilo", "cursor"}, *const id[5] = {"w1", "w2", "w3", "w4", "w5"};
        static const uint32_t since[5] = {10000, 50000, 30000, 40000, 20000};   // turn starts, ms: the elapsed times are 90, 50, 70, 60, 80 s
        pod_model_reset(&M);
        pod_model_agents_begin(&M);
        for (int i = 0; i < 5; i++) pod_model_agent(&M, id[i], id[i], eng[i], "Mac");
        pod_model_agents_end(&M);
        snprintf(sw[0].id, SWARM_ID_MAX, "w"); snprintf(sw[0].name, CABLE_NAME_MAX, "Solo"); sw[0].panes = sw[0].agents = 1; lists[0] = w0;
        pod_model_swarms(&M, sw, lists, counts, 1, "w", NULL, 0);
        pod_model_link(&M, true);
        const uint32_t now = 100000u;
        for (int i = 0; i < 5; i++) pod_model_turn(&M, id[i], "started", NULL, 0, since[i]);
        pod_model_clock(&M, now);
        pod_nav_init(&N);
        N.stack[0].scroll = POD_HOME_WORKING;
        CHECK(pod_home_working(&M) == 5 && pod_tabs_pages_of(&N, &M) == 2 && ph_home_moves(&N, &M));
        const pod_agent_t *list[8];
        CHECK(ph_working_list(&M, list, 8, now) == 5);
        static const char *const order[5] = {"w2", "w4", "w3", "w5", "w1"};
        for (int i = 0; i < 5; i++) CHECK(!strcmp(list[i]->id, order[i]));
        for (int i = 0; i < 5; i++) CHECK(pod_pet_ink_h(eng[i], POD_SCENE_WORK, 134, 8) <= 128);   // the card's square keeps every pet within 128 px
        N.work_page = 0; fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(text_run("Working") && text_run("5") && text_run("w2") && text_run("w4") && text_run("w3") && !text_run("w5"));
        CHECK(text_run("Working")->x == 90 + 44 && text_run("5")->x + text_run("5")->w == 90 + 496);
        CHECK(hits_of(POD_A_FOLLOW) == 3 && F.hit_count == 3);
        for (int k = 0; k < 3; k++) {
            const pod_hit_t *h = nth_hit(POD_A_FOLLOW, k);
            CHECK(h->x == 90 + 105 + k * 165 - 75 && h->y == 56 + 200 && h->w == 150 && h->h == 280);
            CHECK(!strcmp(h->id, order[k]) && !strcmp(M.agents[h->arg].id, order[k]));
        }
        unsigned c1, c2, e1, e2;
        ph_working_tint(&M, &c1, &c2);
        ph_engine_tint("codex", &e1, &e2);
        CHECK(c1 == e1 && c2 == e2);   // Codex's blue
        {   // the card's gradient is that colour, and the same on every frame
            unsigned d1 = 0, d2 = 0;
            for (uint32_t t = 0; t < 3000; t += 700) {
                fresh(); ph_view_home(&F, &N, &M, now + t);
                for (int i = 0; i < S.count; i++)
                    if (S.runs[i].pro_kind == POD_GRAD && S.runs[i].w == 540) {
                        uint16_t g[2]; memcpy(g, S.runs[i].text, sizeof g);
                        CHECK(!d1 || (d1 == g[0] && d2 == g[1]));
                        d1 = g[0]; d2 = g[1];
                    }
                unsigned t1, t2; ph_working_tint(&M, &t1, &t2);
                CHECK(t1 == c1 && t2 == c2);
            }
            CHECK(d1 == ht_rgb(c1) && d2 == ht_rgb(c2));
        }
        N.work_page = 1; fresh(); ph_view_home(&F, &N, &M, now);   // w5 (Cursor: no pet, its logo) and w1
        CHECK(text_run("w5") && text_run("w1") && !text_run("w2") && hits_of(POD_A_FOLLOW) == 2 && F.hit_count == 2);
        CHECK(!strcmp(nth_hit(POD_A_FOLLOW, 0)->id, "w5") && nth_hit(POD_A_FOLLOW, 0)->arg == 4 && !strcmp(nth_hit(POD_A_FOLLOW, 1)->id, "w1") && nth_hit(POD_A_FOLLOW, 1)->arg == 0);
        CHECK(nth_hit(POD_A_FOLLOW, 0)->x == 90 + 188 - 75 && nth_hit(POD_A_FOLLOW, 1)->x == 90 + 352 - 75);   // two on a page sit in the middle
        {
            int logos = 0;
            for (int i = 0; i < S.count; i++)
                if (S.runs[i].pro_kind == K_IMAGE && S.runs[i].x >= 90 + 188 - 75 && S.runs[i].x + S.runs[i].w <= 90 + 188 + 75 && S.runs[i].y > 256 && S.runs[i].y < 456) logos++;   // two pets: centred, the first at 270 - 82
            CHECK(logos >= 1);
        }
        {   // the worst case, two Codex pets and a Muse on page 0: every frame of a 2 s loop is baked once and the next loop bakes nothing, inside the arena
            static uint16_t shot[540 * 560];
            snprintf(M.agents[3].engine, sizeof M.agents[3].engine, "codex");   // w4
            N.work_page = 0; pod_cell_bake_reset();
            unsigned made = 0;
            for (int lap = 0; lap < 3; lap++) {
                for (uint32_t d = 0; d < 2000; d += 66) { fresh(); ph_view_home(&F, &N, &M, now + d); ht_raster(&S, (ht_rect_t){90, 56, 540, 560}, shot); }
                if (lap == 1) made = pod_cell_bakes();
            }
            printf("working card: %u baked frames, %u px of the %u arena\n", made, pod_cell_bake_px(), 360u * 1024u);
            CHECK(made > 0 && pod_cell_bakes() == made && pod_cell_bake_px() <= 360u * 1024u);
        }
        N.work_page = 9; fresh(); ph_view_home(&F, &N, &M, now);   // past the last page: the last
        CHECK(text_run("w5") && hits_of(POD_A_FOLLOW) == 2);
        N.work_page = 0; N.stack[0].scroll = 0; fresh(); ph_view_home(&F, &N, &M, now);   // tab 0 with Working as its left neighbour: no hits of its own
        CHECK(!text_run("w2") && hits_of(POD_A_FOLLOW) == 0 && ph_home_moves(&N, &M));
        for (int i = 0; i < 5; i++) pod_model_turn(&M, id[i], "done", NULL, 0, 200000);   // nobody works: no Working page, scroll -1 is tab 0
        N.stack[0].scroll = POD_HOME_WORKING;
        CHECK(pod_home_working(&M) == 0 && !has_page(&N, &M, POD_HOME_WORKING) && pod_tabs_pages_of(&N, &M) == 1);
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(!text_run("Working") && text_run("Solo") && hits_of(POD_A_FOLLOW) == 0);
    }

    // ---- Home's two levels (#4813): level 1 the Harness card then the other apps, no pill; level 2 Harness's tabs with the Tabs | Apps pill ----
    {
        static pod_model_t M;
        static pod_nav_t N;
        const uint32_t now = 100000u;
        pod_model_reset(&M);
        pod_model_agents_begin(&M);
        static const char *const aid[3] = {"p1", "p2", "p3"};
        for (int i = 0; i < 3; i++) pod_model_agent(&M, aid[i], aid[i], "claude", "Mac");
        pod_model_agents_end(&M);
        cable_swarm_t sw[2];
        memset(sw, 0, sizeof sw);
        static const char *const l0[] = {"p1", "p2"}, *const l1[] = {"p3", "p1"};   // p1 in both tabs
        const char *const *ls[2] = {l0, l1};
        uint8_t cn[2] = {2, 2};
        for (int i = 0; i < 2; i++) { snprintf(sw[i].id, SWARM_ID_MAX, "s%d", i); snprintf(sw[i].name, CABLE_NAME_MAX, "Tab%d", i); sw[i].panes = sw[i].agents = cn[i]; }
        pod_model_swarms(&M, sw, ls, cn, 2, "s0", NULL, 0);
        pod_model_link(&M, true);
        pod_model_clock(&M, now);
        pod_model_apps_switch(&M, true);
        static const pod_app_t harness_only[1] = {{"harness", "Harness", 4, 1, 1}};
        static const pod_app_t apps[3] = {{"harness", "Harness", 4, 1, 1}, {"codex", "ChatGPT", 2, 0, 1}, {"vscode", "VS Code", 3, 1, 0}};
        pod_model_apps(&M, apps, 3, "harness");
        // The same model with apps.switch off: what Home draws without the pill.
        int base, base_hits;
#define BASE() do { pod_model_apps_switch(&M, false); fresh(); ph_view_home(&F, &N, &M, now); base = S.count; base_hits = F.hit_count; pod_model_apps_switch(&M, true); } while (0)

        // level 1: the Harness card; every tab agent once; the Pro's dark; no icon, marks, "All done" or pill
        pod_nav_init(&N); pod_nav_sync(&N, &M);
        CHECK(N.stack[0].scroll == POD_HOME_HARNESS);
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(card_grad(ht_rgb(PH_RAISED), ht_rgb(PH_GROUND)) && app_name() && !strcmp(app_name()->text, "Harness"));
        CHECK(text_run("3") && text_run("agents") && !text_prefix("\xe2\x9c\x93") && images_in(0, 720) == 0 && dots_in(480, 600) == 0);
        const pod_hit_t *h = nth_hit(POD_A_HOME_TABS, 0);
        CHECK(hits_of(POD_A_HOME_TABS) == 1 && h->x == 90 && h->y == 56 && h->w == 540 && h->h == 560 && h->arg == 0 && !strcmp(h->id, "harness"));
        check_no_pill();
        CHECK(text_run("ChatGPT") && text_run("ChatGPT")->pro_font == &ph_sb_34 && text_run("ChatGPT")->x >= 628);   // ChatGPT peeks right
        CHECK(!ph_home_moves(&N, &M));
        // p1 works and p3 asks: once each, p1 in both tabs
        pod_model_turn(&M, "p1", "started", NULL, 0, now); pod_model_question(&M, "p3", "ok?");
        N.stack[0].scroll = POD_HOME_HARNESS;
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(text_run("3") && text_run("1 working") && text_run("1 asking") && ph_home_moves(&N, &M));
        CHECK(ph_runs(&F) + 2 <= HT_RUNS && F.hit_count <= 32);   // the Working card left, ChatGPT right, the glue's notice pill on top
        // the Working card: the Harness card peeks right, its gradient and name
        N.stack[0].scroll = POD_HOME_WORKING;
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(text_run("Harness") && text_run("Harness")->pro_font == &ph_sb_34 && text_run("Harness")->x >= 628);
        // ChatGPT's card: the Harness card's gradient peeks left (its name is off the glass); no pill
        N.stack[0].scroll = POD_HOME_APP0;
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(grad_at(-372, 96, 464, 481, ht_rgb(ph_mix(PH_RAISED, PH_HOME_BG, 45)), ht_rgb(ph_mix(PH_GROUND, PH_HOME_BG, 45))));
        CHECK(pick_hit(1, "codex") && F.hit_count == 1);
        check_no_pill();

        // level 2, on the selected tab: the pill, Tabs filled
        pod_nav_act(&N, &M, POD_A_HOME_TABS, 0, now);
        CHECK(N.home_tabs && N.stack[0].scroll == 0);
        BASE();
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(S.count == base + 5 && F.hit_count == base_hits + 2 && text_run("Tab0"));
        check_pill();

        // the Notices card (p3 asks) and the Working card (p1 works) carry it too
        const int pages[2] = {POD_HOME_NOTICES, POD_HOME_WORKING};
        for (int k = 0; k < 2; k++) {
            N.stack[0].scroll = pages[k];
            BASE();
            fresh(); ph_view_home(&F, &N, &M, now);
            CHECK(S.count == base + 5 && F.hit_count == base_hits + 2);
            CHECK(text_run(k ? "Working" : "Notices"));
            check_pill();
        }
        pod_model_question_close(&M, "p3");
        pod_model_turn(&M, "p3", "done", NULL, 0, now);
        pod_model_turn(&M, "p1", "done", NULL, 0, now);

        // over the wordmark on level 2: nobody works or asks and the window's one tab holds no agent (no tab kept, still a window)
        cable_swarm_t empty[1];
        memset(empty, 0, sizeof empty);
        snprintf(empty[0].id, SWARM_ID_MAX, "e");
        uint8_t zero[1] = {0};
        pod_model_swarms(&M, empty, NULL, zero, 1, "e", NULL, 0);
        pod_model_apps(&M, apps + 1, 1, "harness");   // codex alone
        CHECK(M.tab_count == 0 && M.has_window && pod_home_switch(&M) && N.home_tabs);
        N.stack[0].scroll = 0;
        BASE();
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(S.background == ht_rgb(0x0E1B2C) && S.count == base + 5 && F.hit_count == base_hits + 2);
        check_pill();

        // Apps: back to level 1, on the Harness card, which shows also with 0 agents
        pod_nav_act(&N, &M, POD_A_HOME_APPS, 0, now);
        CHECK(!N.home_tabs && N.stack[0].scroll == POD_HOME_HARNESS);
        fresh(); ph_view_home(&F, &N, &M, now);
        h = nth_hit(POD_A_HOME_TABS, 0);
        CHECK(text_run("0") && text_run("agents") && hits_of(POD_A_HOME_TABS) == 1 && !strcmp(h->id, "harness"));
        check_no_pill();

        // only Harness has agents: no other app, no pill
        pod_model_swarms(&M, sw, ls, cn, 2, "s0", NULL, 0);
        pod_model_apps(&M, harness_only, 1, "harness");
        pod_nav_sync(&N, &M);
        BASE();
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(S.count == base && F.hit_count == base_hits);
        check_no_pill();

        // no window: Home lists the apps itself, no pill
        pod_model_apps(&M, apps, 3, "harness");
        pod_model_swarms(&M, NULL, NULL, NULL, 0, "", NULL, 0);
        pod_model_view(&M, true, false);
        CHECK(!M.has_window);
        pod_nav_sync(&N, &M);
        fresh(); ph_view_home(&F, &N, &M, now);
        check_no_pill();
#undef BASE
    }
    // ---- App cards: the tab card's body from an apps row, in the app's own colours with its icon; marks only for the app shown ----
    {
        static pod_model_t M;
        static pod_nav_t N;
        const uint32_t now = 100000u;
        pod_model_reset(&M);
        pod_model_agents_begin(&M);
        static const char *const aid[11] = {"a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", "a10", "a11"};
        for (int i = 0; i < 11; i++) pod_model_agent(&M, aid[i], aid[i], i < 4 ? "claude" : "codex", "Mac");
        pod_model_agents_end(&M);
        cable_swarm_t sw[2];
        memset(sw, 0, sizeof sw);
        static const char *const l0[] = {"a1", "a2"}, *const l1[] = {"a3", "a4"};
        const char *const *ls[2] = {l0, l1};
        uint8_t cn[2] = {2, 2};
        for (int i = 0; i < 2; i++) { snprintf(sw[i].id, SWARM_ID_MAX, "s%d", i); snprintf(sw[i].name, CABLE_NAME_MAX, "Tab%d", i); sw[i].panes = sw[i].agents = cn[i]; }
        pod_model_swarms(&M, sw, ls, cn, 2, "s0", NULL, 0);
        pod_model_link(&M, true);
        pod_model_clock(&M, now);
        pod_model_apps_switch(&M, true);
        pod_model_agent_app(&M, "a5", "codex", POD_CAPS_ALL);
        pod_model_agent_app(&M, "a6", "codex", POD_CAPS_ALL);
        pod_model_turn(&M, "a5", "started", NULL, 0, now);   // a5 works, a6 is idle
        static const pod_app_t apps[3] = {{"harness", "Harness", 4, 1, 1}, {"codex", "ChatGPT", 2, 0, 1}, {"vscode", "VS Code", 3, 1, 1}};
        pod_model_apps(&M, apps, 3, "codex");
        pod_nav_init(&N);
        pod_nav_sync(&N, &M);
        N.stack[0].scroll = POD_HOME_APP0;
        CHECK(!N.home_tabs && pod_home_apps(&N, &M));
        const pod_app_style_t *cx = pod_app_style("codex");
        CHECK(cx && cx->icon72);

        // the codex card: its colours, its icon at the top right, the name left of it, the row's numbers, a5 and a6 as marks, one pick
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(card_grad(cx->card_top, cx->card_bottom));
        {
            int at = 0;
            for (int i = 0; i < S.count; i++) {
                const ht_run_t *r = &S.runs[i];
                if (r->pro_kind == K_IMAGE && r->x == 514 && r->y == 96) {
                    at++;
                    CHECK(r->w == 72 && r->pro_height == 72 && r->bitmap.pixels == cx->icon72->rgb565);
                }
            }
            CHECK(at == 1);
        }
        const ht_run_t *nm = app_name();
        CHECK(nm && !strcmp(nm->text, "ChatGPT") && nm->x + nm->w <= 498);
        CHECK(text_run("2") && text_run("agents") && text_run("1 working") && no_text_has("asking") && !text_prefix("\xe2\x9c\x93"));
        CHECK(images_in(480, 600) == 2 && dots_in(480, 600) == 2);   // a5 (working) and a6 (done)
        CHECK(pick_hit(1, "codex") && F.hit_count == 1);   // the pick: level 1 has no pill
        CHECK(ph_home_moves(&N, &M));
        // its neighbours: the Harness card left, vscode's gradient and name right (ph_sb_34), no icon outside the main card
        CHECK(text_run("VS Code") && text_run("VS Code")->pro_font == &ph_sb_34 && text_run("VS Code")->x >= 628);
        for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_IMAGE) CHECK(S.runs[i].x >= 90 && S.runs[i].x < 630);
        CHECK(!text_run("Harness"));   // the Harness card peeks left; its name is off the glass
        CHECK(ph_runs(&F) <= HT_RUNS);

        // the vscode card (not the app shown): its numbers, no "All done", no marks
        N.stack[0].scroll = POD_HOME_APP0 + 1;
        fresh(); ph_view_home(&F, &N, &M, now);
        const pod_app_style_t *vs = pod_app_style("vscode");
        CHECK(vs && card_grad(vs->card_top, vs->card_bottom));
        CHECK(text_run("1 working") && text_run("1 asking") && no_text_has("All done") && text_run("3"));
        CHECK(images_in(480, 600) == 0 && dots_in(480, 600) == 0);
        CHECK(pick_hit(2, "vscode") && !text_run("Harness"));

        // an app with no style (the daemon's `terminal`, an app it cannot name): the Pro's own dark, no icon, the name at the
        // full width. Rex has its icon since #5345.
        static const pod_app_t plain[3] = {{"harness", "Harness", 4, 1, 1}, {"terminal", "Terminal mmmmmmmmmmmmmm", 1, 0, 0}, {"vscode", "VS Code", 3, 1, 0}};
        CHECK(!pod_app_style("terminal") && pod_app_style("rex"));
        pod_model_apps(&M, plain, 3, "codex");
        N.stack[0].scroll = POD_HOME_APP0;
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(card_grad(ht_rgb(PH_RAISED), ht_rgb(PH_GROUND)) && images_in(0, 720) == 0);
        nm = app_name();
        CHECK(nm && !strncmp(nm->text, "Terminal m", 10) && ht_pro_width(nm->pro_font, nm->text) > 364 && nm->w <= 452 && pick_hit(1, "terminal"));   // past where an icon would start
        CHECK(!text_prefix("\xe2\x9c\x93"));   // 0 working, 0 asking, and still no "All done" on an app card
        CHECK(!ph_home_moves(&N, &M));   // 0 working, 0 asking: still
        N.stack[0].scroll = POD_HOME_APP0 + 1;
        CHECK(ph_home_moves(&N, &M));    // vscode: only asking
        N.stack[0].scroll = POD_HOME_APP0;

        // an older daemon sends no `working`: the row says 0/0 while a5, a ring agent of the app shown, works, so its mark moves
        static const pod_app_t stale[2] = {{"harness", "Harness", 4, 1, 1}, {"codex", "ChatGPT", 2, 0, 0}};
        pod_model_apps(&M, stale, 2, "codex");
        CHECK(ph_home_moves(&N, &M));

        // a long name and a Vietnamese one beside the icon: cut between letters with an ellipsis, never under the icon; 34 px for letters 48 lacks
        static pod_app_t named[2] = {{"harness", "Harness", 4, 1, 1}, {"codex", "", 2, 0, 1}};
        memset(named[1].name, 'm', sizeof named[1].name - 1);   // the row's longest: 23 letters
        pod_model_apps(&M, named, 2, "codex");
        fresh(); ph_view_home(&F, &N, &M, now);
        nm = app_name();
        CHECK(nm && !strcmp(nm->text + strlen(nm->text) - 3, "\xe2\x80\xa6") && nm->x + nm->w <= 498 && ht_pro_width(nm->pro_font, nm->text) <= 364);
        snprintf(named[1].name, sizeof named[1].name, "\xe1\xbb\xa8ng d\xe1\xbb\xa5ng");
        pod_model_apps(&M, named, 2, "codex");
        fresh(); ph_view_home(&F, &N, &M, now);
        nm = app_name();
        CHECK(nm && !strcmp(nm->text, "\xe1\xbb\xa8ng d\xe1\xbb\xa5ng") && nm->pro_font == &ph_sb_34 && nm->x + nm->w <= 498);

        // budget, worst case: the codex card with its icon and seven agents (4 marks and "+3"), the Harness card left, vscode right,
        // and the glue's 2-run notice pill on top
        for (int i = 6; i < 11; i++) pod_model_agent_app(&M, aid[i], "codex", POD_CAPS_ALL);
        pod_model_turn(&M, "a5", "done", NULL, 0, now);
        pod_model_question(&M, "a7", "ok?");   // a notice: the Notices card, and nobody works (no Working card)
        static const pod_app_t worst[3] = {{"harness", "Harness", 4, 1, 1}, {"codex", "ChatGPT", 7, 1, 1}, {"vscode", "VS Code", 3, 1, 1}};
        pod_model_apps(&M, worst, 3, "codex");
        pod_nav_sync(&N, &M);
        N.stack[0].scroll = POD_HOME_APP0;
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(text_run("+3") && text_run("7") && text_run("1 working") && text_run("1 asking") && text_run("VS Code"));
        CHECK(aa_at(-372, 96, 464, 481, 41, ph_mix(PH_LETTER, PH_HOME_BG, 45)) == 0);   // the Notices letter is two pages left
        CHECK(grad_at(-372, 96, 464, 481, ht_rgb(ph_mix(PH_RAISED, PH_HOME_BG, 45)), ht_rgb(ph_mix(PH_GROUND, PH_HOME_BG, 45))));   // the Harness card peeks left
        CHECK(images_in(480, 600) == 4 && dots_in(480, 600) == 4 && pick_hit(1, "codex"));
        CHECK(ph_runs(&F) + 2 <= HT_RUNS && F.hit_count <= 32);
        printf("runs home-app-worst %d\n", ph_runs(&F));

        // the 16th card of sixteen apps, the same worst case
        {
            static const char *const ids[16] = {"orca", "herdr", "zellij", "tmux", "kitty", "wezterm", "iterm", "terminal-app", "ghostty", "cmux",
                                                "vscode", "cursor", "warp", "claude", "opencode", "codex"};
            static pod_app_t many[16];
            for (int i = 0; i < 16; i++) {
                memset(&many[i], 0, sizeof many[i]);
                snprintf(many[i].id, sizeof many[i].id, "%s", ids[i]);
                snprintf(many[i].name, sizeof many[i].name, "App %d", i);
                many[i].count = 1;
            }
            many[15].count = 7; many[15].waiting = 1; many[15].working = 1;
            pod_model_apps(&M, many, 16, "codex");
            pod_nav_sync(&N, &M);
            N.stack[0].scroll = POD_HOME_APP0 + 15;
            CHECK(pod_tabs_pages_of(&N, &M) == 18);   // Notices, the Harness card and sixteen app cards
            fresh(); ph_view_home(&F, &N, &M, now);
            CHECK(text_run("App 15") && text_run("+3") && pick_hit(15, "codex"));
            CHECK(ph_runs(&F) + 2 <= HT_RUNS && F.hit_count <= 32);
            printf("runs home-app-16th %d\n", ph_runs(&F));
        }

        // no window: no pill, Harness is a card too, on the Pro's own dark
        pod_model_question_close(&M, "a7");
        pod_model_turn(&M, "a7", "done", NULL, 0, now);
        pod_model_apps(&M, apps, 3, "codex");
        pod_model_swarms(&M, NULL, NULL, NULL, 0, "", NULL, 0);
        pod_model_view(&M, true, false);
        CHECK(!M.has_window);
        pod_nav_sync(&N, &M);
        N.stack[0].scroll = POD_HOME_APP0;
        CHECK(pod_tabs_pages_of(&N, &M) == 3);   // harness, codex, vscode
        fresh(); ph_view_home(&F, &N, &M, now);
        check_no_pill();
        CHECK(card_grad(ht_rgb(PH_RAISED), ht_rgb(PH_GROUND)) && app_name() && !strcmp(app_name()->text, "Harness") && pick_hit(0, "harness"));
        CHECK(text_run("ChatGPT") && text_run("ChatGPT")->pro_font == &ph_sb_34 && text_run("ChatGPT")->x >= 628);   // codex peeks right
        N.stack[0].scroll = POD_HOME_APP0 + 2;
        fresh(); ph_view_home(&F, &N, &M, now);
        CHECK(pick_hit(2, "vscode") && text_run("VS Code"));
    }

    // ---- Needs you rows (needs on): Notices lists them first, Home's lines follow it, the asking face reads who asks ----
    {
        static pod_model_t M;
        static pod_nav_t N;
        const uint32_t now = 300000u;
        pod_model_reset(&M);
        pod_model_agents_begin(&M);
        pod_model_agent(&M, "a1", "alpha", "claude", "Mac");
        pod_model_agent(&M, "a2", "bravo", "codex", "Mac");
        pod_model_agent(&M, "h3", "harness", "claude", "Mac");
        pod_model_agent(&M, "cur", "current", "codex", "Mac");
        pod_model_agents_end(&M);
        cable_swarm_t sw[1];
        memset(sw, 0, sizeof sw);
        snprintf(sw[0].id, SWARM_ID_MAX, "t0");
        snprintf(sw[0].name, CABLE_NAME_MAX, "Needs");
        sw[0].panes = sw[0].agents = 4;
        const char *ids[] = {"a1", "a2", "h3", "cur"};
        const char *const *lists[1] = {ids};
        uint8_t cnt[1] = {4};
        pod_model_swarms(&M, sw, lists, cnt, 1, "t0", NULL, 0);
        pod_model_link(&M, true);
        pod_model_clock(&M, now);
        pod_model_unread_add(&M, "a1", "alpha", "Fixed the login.", 40, now - 60000u);
        pod_model_unread_add(&M, "cur", "current", "Shipped the docs.", 40, now - 120000u);

        {   // inbox_needs_off: today's rows, an asking agent's FOLLOW
            pod_model_question(&M, "a2", "Which branch?");
            pod_nav_init(&N); N.depth = 2; N.stack[0].view = POD_V_TABS; N.stack[1].view = POD_V_INBOX;
            fresh(); ph_view_inbox(&F, &N, &M, now);
            CHECK(!M.needs_on && text_run("3 new") && text_run("Which branch?") && F.hit_count == 3);
            CHECK(hits_of(POD_A_NEED) == 0 && hits_of(POD_A_FOLLOW) == 1 && hits_of(POD_A_OPEN_NOTIF) == 2 && !strcmp(nth_hit(POD_A_FOLLOW, 0)->id, "a2"));
            pod_model_question_close(&M, "a2");
        }

        pod_model_needs_on(&M, true, true);
        const ht_need_t rows[] = {
            need_row("r1", "a1", "alpha", "codex", "Ship the release now?", HT_NEED_CARD, HT_NEED_VOICE),   // the row's engine, not its held agent's (claude)
            need_row("r2", "a2", "bravo", "codex", "Waiting on the deploy.", HT_NEED_WAIT, 0),
            need_row("r3", "h3", "harness", "claude", "Allow edits to main.c?", HT_NEED_PANE, 0)};
        pod_model_needs(&M, rows, 3, 3, now);
        {   // inbox_rows: the rows first in the frame's order, then the entries of agents that hold no row (a1's waits)
            pod_nav_init(&N); N.depth = 2; N.stack[0].view = POD_V_TABS; N.stack[1].view = POD_V_INBOX;
            fresh(); ph_view_inbox(&F, &N, &M, now);
            CHECK(text_run("4 new") && pod_notice_count(&M) == 4);
            CHECK(hits_of(POD_A_NEED) == 3 && F.hit_count == 3 && F.hits[1].y - F.hits[0].y == 170);
            for (int k = 0; k < 3; k++) CHECK(F.hits[k].action == POD_A_NEED && F.hits[k].arg == k && !strcmp(F.hits[k].id, rows[k].id));
            const ht_run_t *t1 = text_run("Ship the release now?"), *t2 = text_run("Waiting on the deploy."), *t3 = text_run("Allow edits to main.c?");
            CHECK(t1 && t2 && t3 && t1->y < t2->y && t2->y < t3->y && t1->pro_font == &ph_sb_32);
            CHECK(text_run("alpha") && text_run("bravo") && text_run("harness") && !text_run("Fixed the login."));
            { int asks = 0; for (int i = 0; i < S.count; i++) asks += S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, "asks"); CHECK(asks == 3); }
            CHECK(pod_scroll_max(&N, &M) == 1);
            N.stack[1].scroll = 1;
            fresh(); ph_view_inbox(&F, &N, &M, now);
            CHECK(hits_of(POD_A_NEED) == 2 && nth_hit(POD_A_NEED, 0)->arg == 1 && hits_of(POD_A_OPEN_NOTIF) == 1 && !strcmp(nth_hit(POD_A_OPEN_NOTIF, 0)->id, "cur"));
            CHECK(text_run("Shipped the docs.") && !text_run("Fixed the login."));
        }
        {   // home_lines_rows: Home's lines are Notices' order, and its count is Notices' N
            ph_notice_line_t line[8];
            CHECK(ph_notices_top(&M, 8, line) == 4 && pod_notice_count(&M) == 4);
            CHECK(!strcmp(line[0].text, "Ship the release now?") && !strcmp(line[0].name, "alpha") && line[0].engine && !strcmp(line[0].engine, "codex"));
            CHECK(!strcmp(line[1].text, "Waiting on the deploy.") && !strcmp(line[2].text, "Allow edits to main.c?") && !strcmp(line[2].name, "harness"));
            CHECK(!strcmp(line[3].text, "Shipped the docs.") && !strcmp(line[3].name, "current"));
        }
        {   // inbox_row_pet: a row's pet is its own engine's, not its held agent's: r1's avatar is that of a codex row whose agent the Pro does not hold
            static uint16_t held[720 * 720], gone[720 * 720];
            pod_nav_init(&N); N.depth = 2; N.stack[0].view = POD_V_TABS; N.stack[1].view = POD_V_INBOX;
            fresh(); ph_view_inbox(&F, &N, &M, now);
            ht_raster(&S, (ht_rect_t){0, 0, 720, 720}, held);
            const ht_need_t off[] = {need_row("r1", "gone", "alpha", "codex", "Ship the release now?", HT_NEED_CARD, HT_NEED_VOICE)};
            pod_model_needs(&M, off, 1, 1, now);
            fresh(); ph_view_inbox(&F, &N, &M, now);
            ht_raster(&S, (ht_rect_t){0, 0, 720, 720}, gone);
            bool same = true;
            for (int y = 128; y < 238; y++) same = same && !memcmp(&held[y * 720 + 60], &gone[y * 720 + 60], 110 * sizeof held[0]);   // the first avatar box
            CHECK(same);
        }
        {   // nameless_row: a row with no name reads the same in Notices, on Home and on its page: its held agent's name, else its agent id
            const ht_need_t bare[] = {
                need_row("r1", "a1", "", "claude", "Ship the release now?", HT_NEED_CARD, HT_NEED_VOICE),
                need_row("r9", "gone", "", "codex", "Pick a colour?", HT_NEED_CARD, HT_NEED_VOICE)};
            pod_model_needs(&M, bare, 2, 2, now);
            pod_nav_init(&N); N.depth = 2; N.stack[0].view = POD_V_TABS; N.stack[1].view = POD_V_INBOX;
            fresh(); ph_view_inbox(&F, &N, &M, now);
            CHECK(text_run("alpha") && text_run("gone") && !text_run("Agent"));
            ph_notice_line_t line[8];
            CHECK(ph_notices_top(&M, 2, line) == 2 && !strcmp(line[0].name, "alpha") && !strcmp(line[1].name, "gone"));
            for (int k = 0; k < 2; k++) {
                CHECK(ht_needs_open(&M.needs, bare[k].id, false, now));
                fresh(); ph_view_need(&F, &N, &M, now);
                CHECK(text_run(line[k].name));
            }
        }
        {   // inbox_row_of_unknown_agent: the row's own name and engine
            const ht_need_t ghost[] = {need_row("r9", "gone", "ghost", "codex", "Pick a colour?", HT_NEED_CARD, HT_NEED_VOICE)};
            pod_model_needs(&M, ghost, 1, 1, now);
            pod_nav_init(&N); N.depth = 2; N.stack[0].view = POD_V_TABS; N.stack[1].view = POD_V_INBOX;
            fresh(); ph_view_inbox(&F, &N, &M, now);
            CHECK(text_run("3 new") && text_run("ghost") && text_run("Pick a colour?") && hits_of(POD_A_NEED) == 1);
            CHECK(nth_hit(POD_A_NEED, 0)->arg == 0 && !strcmp(nth_hit(POD_A_NEED, 0)->id, "r9"));
            ph_notice_line_t line[8];
            CHECK(ph_notices_top(&M, 1, line) == 1 && !strcmp(line[0].name, "ghost") && line[0].engine && !strcmp(line[0].engine, "codex"));
        }
        {   // face_from_row: the bubble holds the newest wait or pane row's line, never a card's (it is in Notices and on its
            // own page, as on the round dial: Diego, 2026-12-08); a proceeding card asks nothing (A2); Q1's stored words
            const ht_need_t two[] = {
                need_row("r5", "a1", "alpha", "claude", "Merge the branch?", HT_NEED_CARD, HT_NEED_VOICE),
                need_row("r6", "a1", "alpha", "claude", "Older ask?", HT_NEED_WAIT, 0),
                need_row("r7", "a2", "bravo", "codex", "Going ahead", HT_NEED_CARD, 0)};
            pod_model_needs(&M, two, 3, 3, now);
            char band[2000];
            OPEN("a1", POD_V_AGENT);
            fresh(); ph_view_agent(&F, &N, &M, now);
            BAND(band, 0, 720);
            CHECK(ph_room_scene(&M, pod_model_find(&M, "a1")) == POD_SCENE_ASK && strstr(band, "Older ask?") && !strstr(band, "Merge the branch?"));
            OPEN("a2", POD_V_AGENT);
            fresh(); ph_view_agent(&F, &N, &M, now);
            BAND(band, 0, 720);
            CHECK(ph_room_scene(&M, pod_model_find(&M, "a2")) != POD_SCENE_ASK && !strstr(band, "Going ahead"));
            pod_model_question(&M, "h3", "Allow it?");   // a pane question's frame, its row not here yet
            OPEN("h3", POD_V_AGENT);
            fresh(); ph_view_agent(&F, &N, &M, now);
            BAND(band, 0, 720);
            CHECK(ph_room_scene(&M, pod_model_find(&M, "h3")) == POD_SCENE_ASK && strstr(band, "Allow it?"));
            pod_model_library_status(&M, "cur", "question", now);   // a library status alone has no words
            OPEN("cur", POD_V_AGENT);
            fresh(); ph_view_agent(&F, &N, &M, now);
            CHECK(ph_room_scene(&M, pod_model_find(&M, "cur")) != POD_SCENE_ASK && pod_model_eff(&M, pod_model_find(&M, "cur")) == POD_WORKING);
        }
        {   // needs_band: `Needs you · N` hangs from the top edge on the agent screen and Overview while N rows wait (#4816)
            pod_model_needs(&M, rows, 3, 3, now);   // r1 card, r2 wait, r3 pane, all BEHIND
            const pod_agent_t *alpha = pod_model_find(&M, "a1");   // holds only a card: it does not ask, and has no recap
            CHECK(alpha && !pod_model_asks(&M, alpha) && !pod_model_opens_on_recap(&M, alpha));
            const int text_y = 22 - ph_sb_22.height * 15 / 32;   // ph_text's top for a line centred on y 22
            // The band on this frame: its orange rect (bottom corners rounded 22, top corners squared), the copy centred with
            // the chevron on x 360 and on y 22, the chevron's triangles in its 16 x 10 box, one hit carrying N and the first
            // waiting row. Returns the text run.
            #define CHECK_BAND(n_, id_) do { \
                    char copy_[32]; snprintf(copy_, sizeof copy_, "Needs you \xc2\xb7 %d", (n_)); \
                    const ht_run_t *t_ = text_run(copy_); \
                    CHECK(t_ && t_->pro_font == &ph_sb_22 && t_->fg == ht_rgb(PH_LETTER_INK) && t_->y == text_y); \
                    const int tw_ = ht_pro_width(&ph_sb_22, copy_), mid_ = t_->x + (tw_ + 8 + 16) / 2; \
                    CHECK(mid_ >= 359 && mid_ <= 361); \
                    CHECK(rect_run(K_RECT_AA, 235, 0, 250, 44, ht_rgb(PH_LETTER_BADGE)) && rect_run(K_RECT, 235, 0, 250, 22, ht_rgb(PH_LETTER_BADGE))); \
                    const int cx_ = t_->x + tw_ + 8; int tris_ = 0; \
                    for (int i_ = 0; i_ < S.count; i_++) { \
                        const ht_run_t *r_ = &S.runs[i_]; \
                        if (r_->pro_kind != POD_TRI || r_->y > 40) continue; \
                        CHECK(r_->fg == ht_rgb(PH_LETTER_INK) && r_->x >= cx_ - 2 && r_->x + r_->w <= cx_ + 16 + 2 && r_->y >= 17 - 2 && r_->y + r_->pro_height <= 27 + 2); \
                        tris_++; \
                    } \
                    CHECK(tris_ >= 2); \
                    const pod_hit_t *h_ = nth_hit(POD_A_NEED_BAND, 0); \
                    CHECK(hits_of(POD_A_NEED_BAND) == 1 && h_->x == 235 && h_->y == 0 && h_->w == 250 && h_->h == 44); \
                    CHECK(h_->arg == (n_) && !strcmp(h_->id, (id_))); \
                    CHECK(ph_runs(&F) <= HT_RUNS); \
                } while (0)
            #define CHECK_NO_BAND() CHECK(hits_of(POD_A_NEED_BAND) == 0 && no_text_has("Needs you"))
            // The copy fits: the middle dot is in the face, and the widest N (8 rows held) leaves the band's 12 px margins.
            CHECK(ht_pro_width(&ph_sb_22, "\xc2\xb7") > 0 && ht_pro_width(&ph_sb_22, "Needs you \xc2\xb7 8") + 24 <= 250);

            // The agent screen: the band, and the name 20 px lower than without it
            OPEN("a1", POD_V_AGENT);
            fresh(); ph_render(&F, &N, &M, now);
            CHECK_BAND(3, "r1");
            const ht_run_t *name = text_run("alpha");
            CHECK(name && centred_run(name));
            const int name_band_y = name->y;
            // Overview: the same band and hit, the tab's card where it was
            pod_nav_init(&N); N.depth = 1; N.stack[0].view = POD_V_TABS;
            fresh(); ph_render(&F, &N, &M, now);
            CHECK_BAND(3, "r1");
            CHECK(hits_of(POD_A_ENTER_TAB) == 1 && nth_hit(POD_A_ENTER_TAB, 0)->y == 56);
            // Recap too (#4933): the same band and hit; none on Talk (its name where it always is) or Notices
            OPEN("a1", POD_V_RECAP);
            fresh(); ph_render(&F, &N, &M, now);
            CHECK_BAND(3, "r1");
            OPEN("a1", POD_V_TALK);
            fresh(); ph_render(&F, &N, &M, now);
            CHECK_NO_BAND();
            CHECK(text_run("alpha"));
            const int talk_y = text_run("alpha")->y;
            pod_nav_init(&N); N.depth = 2; N.stack[0].view = POD_V_TABS; N.stack[1].view = POD_V_INBOX;
            fresh(); ph_render(&F, &N, &M, now);
            CHECK_NO_BAND();
            // None under the card; set aside, its row counts again (ASIDE), the first in the frame
            OPEN("a1", POD_V_AGENT);
            CHECK(ht_needs_open(&M.needs, "r1", false, now));
            N.card.up = true;
            fresh(); ph_render(&F, &N, &M, now);
            CHECK(hits_of(POD_A_NEED_BAND) == 0 && !text_prefix("Needs you \xc2\xb7"));
            ht_needs_aside(&M.needs);
            N.card.up = false;
            fresh(); ph_render(&F, &N, &M, now);
            CHECK_BAND(3, "r1");
            // A progress-only row first: N leaves it out and the hit names the first row that waits
            const ht_need_t ahead[] = {
                need_row("p0", "cur", "current", "codex", "Going ahead", HT_NEED_CARD, 0),
                rows[0], rows[1], rows[2]};
            CHECK(ht_need_proceeds(&ahead[0]));
            pod_model_needs(&M, ahead, 4, 4, now);
            fresh(); ph_render(&F, &N, &M, now);
            CHECK_BAND(3, "r1");
            // Only progress-only rows: N 0, no band
            pod_model_needs(&M, ahead, 1, 1, now);
            fresh(); ph_render(&F, &N, &M, now);
            CHECK_NO_BAND();
            // Needs off: no band, the name back at its place, Talk's where Talk always had it, Overview's card where it was
            pod_model_needs(&M, rows, 3, 3, now);
            pod_model_needs_on(&M, false, false);
            fresh(); ph_render(&F, &N, &M, now);
            CHECK_NO_BAND();
            CHECK(text_run("alpha") && name_band_y - text_run("alpha")->y == 20 && text_run("alpha")->y == talk_y);
            OPEN("a1", POD_V_TALK);
            fresh(); ph_render(&F, &N, &M, now);
            CHECK(text_run("alpha") && text_run("alpha")->y == talk_y);
            pod_nav_init(&N); N.depth = 1; N.stack[0].view = POD_V_TABS;
            fresh(); ph_render(&F, &N, &M, now);
            CHECK_NO_BAND();
            CHECK(hits_of(POD_A_ENTER_TAB) == 1 && nth_hit(POD_A_ENTER_TAB, 0)->y == 56);
            // An AGENT frame whose agent opens on its recap draws the recap before the nav flips it: the band too, as on Recap (#4933)
            pod_model_needs_on(&M, true, true);
            pod_model_needs(&M, rows, 3, 3, now);
            pod_model_recap(&M, "a1", "Shipped the release.", false);
            CHECK(pod_model_opens_on_recap(&M, pod_model_find(&M, "a1")));
            OPEN("a1", POD_V_AGENT);
            fresh(); ph_render(&F, &N, &M, now);
            CHECK_BAND(3, "r1");
            CHECK(recap_top() > 0 && text_run("Shipped the release."));
            // The recap's group (bubble, tail, who row) clears the band and the header it moves (#4933): its top at least 98 while
            // the band shows (the header's bottom, POD_BAR_H 72 + 20, and 6 px, as 78 is under the plain 72), else 40. A short recap
            // is centred lower already and does not move; an 8-row one (the group 564 px tall) moves from 78 to 98 and ends at 662,
            // 58 px clear of the bottom; a longer one's window and drag hit move with it, and the band's hit comes after the drag hit
            // (the later hit wins a touch). The same on a Recap frame and on an AGENT frame drawing it.
            {
                static char lr[1200];
                for (int c = 0; c < 3; c++) {
                    if (c == 0) snprintf(lr, sizeof lr, "Shipped the release.");
                    else recap_rows(lr, sizeof lr, c == 1 ? 8 : 12);
                    pod_model_recap(&M, "a1", lr, false);
                    for (int v = 0; v < 2; v++) {
                        OPEN("a1", v ? POD_V_AGENT : POD_V_RECAP);
                        pod_model_needs_on(&M, false, false);
                        fresh(); ph_render(&F, &N, &M, now);
                        CHECK_NO_BAND();
                        const int plain = recap_top();
                        pod_model_needs_on(&M, true, true);
                        pod_model_needs(&M, rows, 3, 3, now);
                        fresh(); ph_render(&F, &N, &M, now);
                        CHECK_BAND(3, "r1");
                        const int with = recap_top();
                        CHECK(plain >= 40 && with >= 98);
                        if (c == 0) CHECK(with == plain);
                        else CHECK(plain == 78 && with == 98 && with + 424 + 18 + 122 == 662);
                        const ht_run_t *who = text_run("alpha");
                        CHECK(who && who->x == 160 && who->y > with + (c ? 424 : 102));   // under the bubble (1 row: 102 px, 8: 424)
                        const ht_run_t *t[24];
                        CHECK(recap_texts(t, 24) >= 1 && t[0]->y > with);
                        if (c == 2) {
                            const pod_hit_t *h = nth_hit(POD_A_RECAP_TEXT, 0);
                            CHECK(h && h->y == 98 && h->h == 424 && hit_index(POD_A_RECAP_TEXT) < hit_index(POD_A_NEED_BAND));
                        }
                    }
                }
                pod_model_recap(&M, "a1", "Shipped the release.", false);
            }
            #undef CHECK_BAND
            #undef CHECK_NO_BAND
        }
    }
    printf("test_ph_views: %d checks ok\n", checks);
    return 0;
}
