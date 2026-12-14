// Talk's lists in the Inbox mode (#5320, mockup v3): Talk (Recents and Apps side by side), Harness's Tabs, a tab's or an
// app's agents. Their own file beside max_view.c, which draws every other screen. The rules are the Pro's
// ph_needs_talk.c: an offline agent is dimmed with no status, mic or hit (D22b, D29); Harness's row opens its Tabs.
// Where v3 has no room for more, a list turns sideways a page at a time (max_feed_list_turn).
#include <stdio.h>
#include <string.h>

#include "max_app_icons.h"
#include "max_fonts.h"
#include "max_view.h"
#include "pod/home/ph.h"   // ph_text, ph_mix, ph_working_mark, ph_engine_tint, ph_tab_engine, ph_stroke45
#include "pod_apps.h"
#include "pod_draw.h"
#include "pod_pet.h"
#include "pro_canvas.h"

// v3's tokens.
#define INK 0xFFFFFF
#define GREY 0x8E8E93
#define MIC_INK 0x636366
#define SURF 0x1C1C1E      // a list's card
#define SURF2 0x2C2C2E     // a pet's circle, ‹
#define SEP 0x38383A
#define ORANGE 0xFF7A2F
#define GREEN 0x3EE05B
#define TAB_INK 0x1F1A14   // the Needs you tab's words
#define DOT_OFF 0x48484A
#define DIM 40             // an offline agent: its pet and name at 40 % over the card

// Talk's list: the title, then Recents and Apps, each its label over its card of five rows.
#define TITLE_X 40
#define TITLE_CY 68
#define LIST_TOP 44        // the labels' top; under the Needs you tab, TAB_TOP
#define TAB_TOP 64
#define LABEL_H 30
#define LABEL_GAP 6
#define LIST_H 400         // the cards' height at LIST_TOP: they end on the glass's bottom edge
#define CARD_W 780
#define CARD_R 30
#define RECENTS_X 290
#define APPS_X 1100
#define LABEL_IN 10
#define ROW_PAD 20         // the pet or the icon this far in
#define ROW_PET 60
#define ROW_ICON 56
#define ROW_TEXT_IN 102    // the name and the rule from here
#define NAME_DY 28         // the name's and the second line's centres from a row's top
#define SUB_DY 59
#define SUB_GAP 8
#define DOT 14
#define MIC_RIGHT 50       // the mic's left this far from the card's right
#define MIC_HEIGHT 36
#define CHEV_RIGHT 60      // an app's › from here; its count ends 20 px before
#define COUNT_GAP 20

// Tabs and agents: ‹ and the title, then cards three across.
#define BACK_X 28
#define BACK_Y 24
#define BACK 64
#define BACK_HIT 112
#define HEAD_X 116
#define HEAD_CY 56
#define HEAD_ICON 56
#define HEAD_GAP 12
#define TABS_LABEL_CY 123
#define CARDS_X 116
#define CARDS_STEP 600
#define CARD3_W 568
#define TAB_Y 148
#define TAB_H 140
#define TILE 60
#define TILE_R 16
#define AGENT_Y 128
#define AGENT_H 300
#define AGENT_PET 120

// The Needs you tab, hanging from the top edge (v3's needsBand), and the page dots.
#define NTAB_X 835
#define NTAB_W 250
#define NTAB_H 44
#define NTAB_R 18
#define NTAB_HIT_H 64
#define NTAB_CHEV_GAP 8
#define NTAB_CHEV_W 16
#define PDOT 10
#define PDOT_GAP 10
#define PDOT_Y 452

#define C(rgb) ht_rgb(rgb)

static int min_i(int a, int b) { return a < b ? a : b; }

// One part of a second line at x in Regular 24, cut at `right`; the next part's x.
static int part(ht_scene_t *s, int x, int cy, int right, unsigned rgb, const char *t)
{
    if (x >= right) return x;
    const int w = min_i(ht_pro_width(&mx_rg_24, t), right - x);
    ph_text(s, x, cy, w + 2, &mx_rg_24, rgb, t);
    return x + w + SUB_GAP;
}

typedef enum { ST_NONE, ST_NEEDS, ST_WORKING, ST_DONE } status_t;

// A row's second line (v3's stLine): Needs you after its dot, Working after the equaliser, Done; then " · " and the
// app the apps frame names. Returns whether it moves (the equaliser).
static bool second_line(ht_scene_t *s, const pod_model_t *m, int x, int cy, int right, status_t st, const char *app_id,
                        uint32_t now_ms)
{
    if (st == ST_NEEDS) {
        ht_pro_rect_aa(s, x, cy - DOT / 2, DOT, DOT, DOT / 2, C(ORANGE));
        x = part(s, x + DOT + SUB_GAP, cy, right, ORANGE, "Needs you");
    } else if (st == ST_WORKING) {
        ph_working_mark(s, x, cy + PH_EQ_H / 2, GREEN, now_ms);
        x = part(s, x + PH_EQ_W + PH_EQ_GAP, cy, right, GREEN, "Working");
    } else if (st == ST_DONE) {
        x = part(s, x, cy, right, GREY, "Done");
    }
    const char *app = app_id ? pod_model_app_name(m, app_id) : NULL;
    if (app && app[0]) {
        if (st != ST_NONE) x = part(s, x, cy, right, GREY, "\xc2\xb7");
        part(s, x, cy, right, GREY, app);
    }
    return st == ST_WORKING;
}

// The pet resting in a circle z px across at (x, y); no pet: its logo, else ">_". Dimmed: veiled over the card. Its
// rim when it asks (v3's agents' cards).
static void avatar(ht_scene_t *s, int x, int y, int z, const char *engine, bool dim, bool rim)
{
    ht_pro_rect_aa(s, x, y, z, z, z / 2, C(SURF2));
    const int logo = z * 44 / 60;
    // 1x in both circles: the player zooms in whole steps, and 2x overflows a card's 120 px circle
    if (pod_pet_for(engine)) pod_pet_draw_flat(s, x, y, z, engine, POD_SCENE_REST, 0, 0, SURF2, 8);
    else if (!pod_logo_draw(s, x + (z - logo) / 2, y + (z - logo) / 2, logo, engine)) {
        const int w = ht_pro_width(&mx_sb_28, ">_");
        ph_text(s, x + (z - w) / 2, y + z / 2, w + 2, &mx_sb_28, INK, ">_");
    }
    if (dim) pod_veil(s, x, y, z, z, x + z, true, y, z, C(SURF), C(SURF), C(SURF), 255u * (100 - DIM) / 100);
    if (rim) pod_arc(s, (x + z / 2) * 16, (y + z / 2) * 16, (z + 3) * 8, 3 * 16, 90, 180, C(ORANGE));
}

static void icon_at(ht_scene_t *s, int x, int y, const max_app_icon_t *i)
{
    if (!i) return;
    const ht_pro_bitmap_t b = {i->rgb565, i->alpha, i->size, i->size, 0, NULL};
    ht_pro_image(s, x, y, &b);
}

// › in Regular 36, its left at x, centred on cy.
static void more(ht_scene_t *s, int x, int cy)
{
    static const char gt[] = "\xe2\x80\xba";
    ph_text(s, x, cy - 2, ht_pro_width(&mx_rg_36, gt) + 2, &mx_rg_36, MIC_INK, gt);
}

// ‹ in its circle (the Pro's ph_needs_back at v3's size), and its hit.
static void back(ht_scene_t *s, max_hits_t *hits)
{
    ht_pro_rect_aa(s, BACK_X, BACK_Y, BACK, BACK, BACK / 2, C(SURF2));
    enum { ARM = 13, STROKE = 4, TIP_X = BACK_X + (BACK - ARM) / 2 - 1 };
    const int cy = BACK_Y + BACK / 2, tx = TIP_X * 16, ty = cy * 16, ex = (TIP_X + ARM) * 16,
              o = STROKE * 16 * 707 / 2000;
    ph_stroke45(s, ex, ty - ARM * 16, tx, ty, o, C(INK));
    ph_stroke45(s, tx, ty, ex, ty + ARM * 16, o, C(INK));
    const int pts[3][2] = {{TIP_X + ARM, cy - ARM}, {TIP_X, cy}, {TIP_X + ARM, cy + ARM}};
    for (int i = 0; i < 3; i++)
        ht_pro_rect_aa(s, pts[i][0] - STROKE / 2, pts[i][1] - STROKE / 2, STROKE, STROKE, STROKE / 2, C(INK));
    max_view_add_hit(hits, MAX_HIT_BACK, 0, 0, BACK_HIT, BACK_HIT, "", 0);
}

// The Needs you tab while a row waits: its count and ⌄; its tap goes back to the Inbox.
static void needs_tab(ht_scene_t *s, int waiting, max_hits_t *hits)
{
    if (waiting <= 0) return;
    ht_pro_rect_aa(s, NTAB_X, -NTAB_R, NTAB_W, NTAB_H + NTAB_R, NTAB_R, C(ORANGE));   // its top corners off the glass
    char t[24];
    snprintf(t, sizeof t, "Needs you \xc2\xb7 %d", waiting);
    const int tw = ht_pro_width(&mx_sb_26, t), x = NTAB_X + (NTAB_W - (tw + NTAB_CHEV_GAP + NTAB_CHEV_W)) / 2;
    ph_text(s, x, NTAB_H / 2, tw + 2, &mx_sb_26, TAB_INK, t);
    max_view_chevron_down(s, x + tw + NTAB_CHEV_GAP, NTAB_H / 2 - 4);
    max_view_add_hit(hits, MAX_HIT_NEEDS_TAB, NTAB_X, 0, NTAB_W, NTAB_HIT_H, "", 0);
}

// The page dots centred on cx, when there is more than one page. A sideways swipe anywhere on a list turns them, and a
// right swipe on its first page is Back (max_view_talk_list sets the band).
static void page_dots(ht_scene_t *s, const max_screen_t *screen, int cx, int cy)
{
    const int n = screen->list_pages;
    if (n < 2) return;
    for (int i = 0, x = cx - (n * (PDOT + PDOT_GAP) - PDOT_GAP) / 2; i < n; i++, x += PDOT + PDOT_GAP)
        ht_pro_rect_aa(s, x, cy - PDOT / 2, PDOT, PDOT, PDOT / 2, C(i == screen->list_page ? INK : DOT_OFF));
}

static void title(ht_scene_t *s, int x, const ht_pro_font_t *f, const char *t)
{
    ph_text(s, x, HEAD_CY, HT_WIDTH / 2 - x, f, INK, t);
}

// Talk's list: five Recents (once a recents frame has rows) and a page of apps, side by side; with no Recents, the
// apps alone in their place.
static uint32_t talk_list(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    const pod_model_t *m = screen->model;
    const int top = screen->waiting > 0 ? TAB_TOP : LIST_TOP, card_y = top + LABEL_H + LABEL_GAP;
    const int card_h = LIST_H - (top - LIST_TOP), rh = card_h / MAX_LIST_TALK_ROWS;
    const int recents = m->talked_known ? min_i(m->talked_count, MAX_LIST_TALK_ROWS) : 0;
    const int apps_x = recents ? APPS_X : RECENTS_X;
    bool moves = false;
    ph_text(s, TITLE_X, TITLE_CY, RECENTS_X - TITLE_X, &mx_sb_44, INK, "Talk");
    if (recents) {
        ph_text(s, RECENTS_X + LABEL_IN, top + LABEL_H / 2, CARD_W, &mx_sb_26, GREY, "Recents");
        ht_pro_rect_aa(s, RECENTS_X, card_y, CARD_W, card_h, CARD_R, C(SURF));
    }
    for (int i = 0; i < recents; i++) {
        const pod_talked_t *r = &m->talked[i];
        const int y = card_y + i * rh, x = RECENTS_X + ROW_TEXT_IN, right = RECENTS_X + CARD_W - MIC_RIGHT - SUB_GAP;
        if (i) ht_pro_rect(s, x, y, CARD_W - ROW_TEXT_IN, 2, 0, C(SEP));
        // Off the roster, as offline: nothing here can talk to it (max_feed_list_pick, D22b).
        const bool off = !pod_model_find(m, r->id) || pod_model_talked_off(m, r);
        avatar(s, RECENTS_X + ROW_PAD, y + (rh - ROW_PET) / 2, ROW_PET, r->engine, off, false);
        ph_text(s, x, y + (off ? rh / 2 : NAME_DY), right - x, &mx_sb_30, off ? ph_mix(INK, SURF, DIM) : INK, r->name);
        if (off) continue;   // D29, as D22b: no status, no mic, no hit
        const status_t st = r->state == POD_TALKED_NEEDS     ? ST_NEEDS
                            : r->state == POD_TALKED_WORKING ? ST_WORKING
                            : r->state == POD_TALKED_DONE    ? ST_DONE
                                                             : ST_NONE;
        moves |= second_line(s, m, x, y + SUB_DY, right, st, r->app, now_ms);
        max_view_mic(s, RECENTS_X + CARD_W - MIC_RIGHT, y + (rh - MIC_HEIGHT) / 2, C(MIC_INK));
        max_view_add_hit(hits, MAX_HIT_RECENT, RECENTS_X, y, CARD_W, rh, r->id, i);
    }
    if (m->app_count) {
        ph_text(s, apps_x + LABEL_IN, top + LABEL_H / 2, CARD_W, &mx_sb_26, GREY, "Apps");
        ht_pro_rect_aa(s, apps_x, card_y, CARD_W, card_h, CARD_R, C(SURF));
        page_dots(s, screen, apps_x + CARD_W - 2 * CARD_R, top + LABEL_H / 2);
    }
    const int first = screen->list_page * MAX_LIST_TALK_ROWS, last = min_i(m->app_count, first + MAX_LIST_TALK_ROWS);
    for (int i = first; i < last; i++) {
        const pod_app_t *a = &m->apps[i];
        const int y = card_y + (i - first) * rh, cy = y + rh / 2, x = apps_x + ROW_TEXT_IN;
        if (i > first) ht_pro_rect(s, x, y, CARD_W - ROW_TEXT_IN, 2, 0, C(SEP));
        icon_at(s, apps_x + ROW_PAD, cy - ROW_ICON / 2, max_app_icon_56(a->id));
        const int chev = apps_x + CARD_W - CHEV_RIGHT;
        more(s, chev, cy);
        char n[8];
        snprintf(n, sizeof n, "%d", a->count);
        int right = chev - COUNT_GAP;
        if (a->waiting) {
            right -= DOT;
            ht_pro_rect_aa(s, right, cy - DOT / 2, DOT, DOT, DOT / 2, C(ORANGE));
            right -= SUB_GAP;
        }
        right -= ht_pro_width(&mx_rg_24, n);
        ph_text(s, right, cy, ht_pro_width(&mx_rg_24, n) + 2, &mx_rg_24, GREY, n);
        ph_text(s, x, cy, right - COUNT_GAP - x, &mx_sb_30, INK, a->name);
        max_view_add_hit(hits, MAX_HIT_LIST_APP, apps_x, y, CARD_W, rh, a->id, i);
    }
    return moves ? POD_PH_ANIM_MS : UINT32_MAX;
}

// Harness's tabs, three cards a page: the tile in the tab's engine's colours, the name, its agents, a dot where one
// asks, ›.
static void tabs_list(ht_scene_t *s, const max_screen_t *screen, max_hits_t *hits)
{
    const pod_model_t *m = screen->model;
    icon_at(s, HEAD_X, HEAD_CY - HEAD_ICON / 2, max_app_icon_56(POD_APP_HARNESS));
    const char *name = pod_model_app_name(m, POD_APP_HARNESS);
    title(s, HEAD_X + HEAD_ICON + HEAD_GAP, &mx_sb_36, name && name[0] ? name : "Harness");
    if (!m->tab_count) return;   // an empty list shows nothing
    ph_text(s, HEAD_X, TABS_LABEL_CY, CARD3_W, &mx_sb_26, GREY, "Tabs");
    const int first = screen->list_page * MAX_LIST_CARDS, last = min_i(m->tab_count, first + MAX_LIST_CARDS);
    for (int t = first; t < last; t++) {
        const pod_tab_t *tab = &m->tabs[t];
        const int x = CARDS_X + (t - first) * CARDS_STEP, cy = TAB_Y + TAB_H / 2;
        ht_pro_rect_aa(s, x, TAB_Y, CARD3_W, TAB_H, CARD_R, C(SURF));
        unsigned c[2];
        ph_engine_tint(ph_tab_engine(m, tab), &c[0], &c[1]);
        pod_grad_aa(s, x + 28, cy - TILE / 2, TILE, TILE, TILE_R, C(c[0]), C(c[1]));
        more(s, x + CARD3_W - 68, cy);
        if (pod_model_tab_waits(m, tab)) ht_pro_rect_aa(s, x + 432, cy - DOT / 2, DOT, DOT, DOT / 2, C(ORANGE));
        ph_text(s, x + 112, cy - 18, 300, &mx_sb_32, INK, tab->name);
        char n[16];
        snprintf(n, sizeof n, "%d agent%s", tab->count, tab->count == 1 ? "" : "s");
        ph_text(s, x + 112, cy + 19, 300, &mx_rg_24, GREY, n);
        max_view_add_hit(hits, MAX_HIT_TAB, x, TAB_Y, CARD3_W, TAB_H, tab->id, t);
    }
    page_dots(s, screen, HT_WIDTH / 2, PDOT_Y);
}

// A tab's or an app's agents, three cards a page: the pet (its rim when it asks), the name, its status, the mic.
static uint32_t agents_list(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    const pod_model_t *m = screen->model;
    const pod_agent_t *list[POD_AGENTS_MAX];
    int n;
    if (screen->list == MAX_LIST_APP_AGENTS) {
        icon_at(s, HEAD_X, HEAD_CY - HEAD_ICON / 2, max_app_icon_56(screen->list_app));
        const char *name = pod_model_app_name(m, screen->list_app);
        title(s, HEAD_X + HEAD_ICON + HEAD_GAP, &mx_sb_36, name ? name : "");
        n = pod_app_agents(m, screen->list_app, list, POD_AGENTS_MAX);
    } else {
        if (screen->list_tab >= 0 && screen->list_tab < m->tab_count)
            title(s, HEAD_X, &mx_sb_36, m->tabs[screen->list_tab].name);
        n = pod_model_tab_agents(m, screen->list_tab, list, POD_AGENTS_MAX);
    }
    bool moves = false;
    const int first = screen->list_page * MAX_LIST_CARDS, last = min_i(n, first + MAX_LIST_CARDS);
    for (int i = first; i < last; i++) {
        const pod_agent_t *a = list[i];
        const int x = CARDS_X + (i - first) * CARDS_STEP, tx = x + 176, right = x + CARD3_W - 28;
        const pod_state_t st = pod_model_eff(m, a);
        const bool off = st == POD_OFFLINE;
        ht_pro_rect_aa(s, x, AGENT_Y, CARD3_W, AGENT_H, CARD_R, C(SURF));
        avatar(s, x + 28, AGENT_Y + 32, AGENT_PET, a->engine, off, st == POD_ASKING);
        ph_text(s, tx, AGENT_Y + (off ? 92 : 65), right - tx, &mx_sb_36, off ? ph_mix(INK, SURF, DIM) : INK, a->name);
        if (off) continue;   // D22b: no status, no mic, no hit
        const status_t ss = st == POD_ASKING ? ST_NEEDS : st == POD_WORKING ? ST_WORKING : st == POD_DONE ? ST_DONE
                                                                                                         : ST_NONE;
        moves |= second_line(s, m, tx, AGENT_Y + 109, right, ss, NULL, now_ms);
        max_view_mic(s, x + CARD3_W - 70, AGENT_Y + AGENT_H - 28 - MIC_HEIGHT, C(MIC_INK));
        max_view_add_hit(hits, MAX_HIT_LIST_AGENT, x, AGENT_Y, CARD3_W, AGENT_H, a->id, i);
    }
    page_dots(s, screen, HT_WIDTH / 2, PDOT_Y);
    return moves ? POD_PH_ANIM_MS : UINT32_MAX;
}

uint32_t max_view_talk_list(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    uint32_t next = UINT32_MAX;
    hits->band_x0 = 0;   // the whole glass: pages sideways, and Back by a right swipe on the first
    hits->band_x1 = HT_WIDTH;
    switch (screen->list) {
    case MAX_LIST_TALK: next = talk_list(s, screen, now_ms, hits); break;
    case MAX_LIST_TABS: tabs_list(s, screen, hits); break;
    case MAX_LIST_TAB_AGENTS:
    case MAX_LIST_APP_AGENTS: next = agents_list(s, screen, now_ms, hits); break;
    }
    if (screen->list_depth > 1) back(s, hits);
    needs_tab(s, screen->waiting, hits);
    return next;
}
