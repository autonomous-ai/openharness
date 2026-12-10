// The Needs mode's Talk lists (spec "Talk", mockup v7's talkHome, tabs and agents): Talk (Recents, then Apps), Harness's Tabs, and a
// tab's or an app's agents, each a pick to talk to. Pure black (D1); the Pro draws no alpha, so the fade and an offline member's dimming
// are mixed over what is under them. ph.h has the pixels; B8 pushes the frames and draws the band.
#include <stdio.h>
#include <string.h>

#include "pod/app_icons.h"
#include "pod/home/ph.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
// v7's colours: --ink, --ink2, --ink3 (the mic and ›), --surf (the cards), --surf2 (‹ and the pets' circles), --sep; its orange is the band's.
enum { BG = PH_AGENT_BG, INK = 0xFFFFFF, GREY = PH_NEEDS_GREY, MIC = 0x636366, SURF = PH_NEEDS_SURF, SURF2 = PH_NEEDS_SURF2, SEP = 0x38383A };
enum {
    TITLE_CY = 54, TITLE_W = PH_NEEDS_TITLE_W, LEAD = 44, LEAD_GAP = 14,
    BACK_X = 28, BACK_Y = 24, BACK = 60,
    // a list card's row: v7's .li, 24 px in on the left, 30 on the right, 22 between its parts; the rule between rows from 108 px in
    LIST_X = 32, LIST_W = 656, LIST_R = 34, PAD_L = 24, PAD_R = 30, GAP = 22, SEP_IN = 108, SEP_H = 2,
    // a section label (v7's .sec: 24 px at line-height 1.45) and the 14 px under it, the two a section's head over its card, and the
    // 28 px before a second section
    LABEL_X = 48, LABEL_H = 35, LABEL_GAP = 14, HEAD = LABEL_H + LABEL_GAP, SECTION_GAP = 28, END_PAD = 40,
    // where each list's window begins, and Tabs' card under its label (v7 places both)
    TALK_Y = 100, TABS_Y = 110, TABS_CARD = 42, AGENTS_Y = 106,
    // Talk's and Tabs' rows, then an agents list's; the name and second line centred so v7's two lines (1.45) sit in the middle
    ROW = 100, PET = 64, ICON = 60, NAME_CY = 32, SUB_CY = 74,
    AROW = 112, APET = 80, ANAME_CY = 38, ASUB_CY = 80,
    // the second line's parts, 8 px apart: the dot, the equaliser (PH_EQ_GAP more after it), the 24 px app icon
    SUB_GAP = 8, DOT = 14, SMALL = 24,
    // the right of a row: the mic (v7's 22 px svg), the count 14 px before the ›, the dot 14 px before the count
    MIC_W = 22, MIC_H = 29, RIGHT_GAP = 14, CHEV_UP = 2,
    TILE_R = 16, LEAD_R = 12, FADE_H = 60,
    DIM = 40,   // an offline member: its pet and name kept at 40 % over the card (D22b)
};
enum { ST_NONE, ST_NEEDS, ST_WORKING, ST_DONE };   // a second line's status

// A list's window on the glass: its top (the content's top, under the band when it shows) and the content's y on the glass. Its rows
// rest `pitch` apart, the last at `end` (the shift that meets the content's end with the glass's); `rest` is the frame's row's place.
typedef struct { pod_out_frame_t *f; const pod_model_t *m; int off, top, shift, last, pitch, rest, end; uint32_t now; } list_t;

// Under the band while it shows (ph_band_count): moved down as the room's name is.
static int band_off(const pod_nav_t *nav, const pod_model_t *m)
{
    return ph_band_count(nav, m, NULL) > 0 ? PH_NAME_CY_BAND - PH_NAME_CY : 0;
}

// The window from `top` (+ the band's 20) to the glass's bottom over content `h` px tall: the frame's scroll in rows of `pitch`,
// clamped to the last that still fills the window, and the content's shift up in px (the last row's lands the end on the bottom).
// A dragging finger holds the list nav->drag_px off that row, within the same ends.
static list_t window(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, int top, int h, int pitch, uint32_t now_ms)
{
    list_t l = { f, m, band_off(nav, m), 0, 0, 0, pitch, 0, 0, now_ms };
    l.top = top + l.off;
    const int over = h - (POD_W - l.top);
    l.end = over > 0 ? over : 0;
    l.last = (l.end + pitch - 1) / pitch;
    int row = nav->depth ? nav->stack[nav->depth - 1].scroll : 0;
    row = row < 0 ? 0 : row > l.last ? l.last : row;
    l.rest = row * pitch > l.end ? l.end : row * pitch;
    const int at = l.rest + nav->drag_px;
    l.shift = at < 0 ? 0 : at > l.end ? l.end : at;
    return l;
}
static int at(const list_t *l, int y) { return l->top + y - l->shift; }   // content y -> the glass
static bool shown(const list_t *l, int y, int h) { return at(l, y) < POD_W && at(l, y) + h > l->top; }

// Talk's list: Recents (once a recents frame has rows) from its top, then Apps (apps_at), each its label over its card.
static int recents_of(const pod_model_t *m) { return m->talked_known ? m->talked_count : 0; }
// A Recents row whose agent the roster holds as offline (pod_nav's talk_to ignores a pick of it); one outside the ring is not known to be.
static bool talked_off(const pod_model_t *m, const pod_talked_t *r)
{
    const pod_agent_t *a = pod_model_find(m, r->id);
    return a && pod_model_eff(m, a) == POD_OFFLINE;
}
static int apps_at(const pod_model_t *m) { return recents_of(m) ? HEAD + recents_of(m) * ROW + SECTION_GAP : 0; }
static list_t talk_window(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    const int end = m->app_count ? apps_at(m) + HEAD + m->app_count * ROW : recents_of(m) ? HEAD + recents_of(m) * ROW : 0;
    return window(f, nav, m, TALK_Y, end + END_PAD, ROW, now_ms);
}
static list_t tabs_window(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    return window(f, nav, m, TABS_Y, TABS_CARD + m->tab_count * ROW + END_PAD, ROW, now_ms);
}
static list_t agents_window(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, int n, uint32_t now_ms)
{
    return window(f, nav, m, AGENTS_Y, n * AROW + END_PAD, AROW, now_ms);
}

// A hit over a row of the window, cut to it.
static void row_hit(const list_t *l, int y, int h, pod_action_t a, int arg, const char *id)
{
    int y0 = at(l, y), y1 = y0 + h;
    if (y0 < l->top) y0 = l->top;
    if (y1 > POD_W) y1 = POD_W;
    if (y1 > y0) pod_hit_add_id(l->f, LIST_X, y0, LIST_W, y1 - y0, a, arg, id);
}

static void label(const list_t *l, int y, const char *t)
{
    if (shown(l, y, LABEL_H)) ph_text(l->f->scene, LABEL_X, at(l, y) + LABEL_H / 2, ht_pro_width(&ph_sb_22, t) + 2, &ph_sb_22, GREY, t);
}

// A card of n rows at content y, cut short of the glass's edges (its cut corners are off the glass or under the cover), and its rules.
static void card(const list_t *l, int y, int n, int row)
{
    ht_scene_t *s = l->f->scene;
    int y0 = at(l, y), y1 = y0 + n * row;
    if (y0 >= POD_W || y1 <= l->top) return;
    if (y0 < -LIST_R) y0 = -LIST_R;
    if (y1 > POD_W + LIST_R) y1 = POD_W + LIST_R;
    ht_pro_rect_aa(s, LIST_X, y0, LIST_W, y1 - y0, LIST_R, C(SURF));
    for (int k = 1; k < n; k++)
        if (shown(l, y + k * row, SEP_H)) ht_pro_rect(s, LIST_X + SEP_IN, at(l, y + k * row), LIST_W - SEP_IN, SEP_H, 0, C(SEP));
}

// The pet in a #2c2c2e circle z px across at (x, y): its REST face, still; no pet: its 44 px logo, else ">_". Dimmed: mixed over the card.
static void avatar(ht_scene_t *s, int x, int y, int z, const char *engine, bool dim)
{
    ht_pro_rect_aa(s, x, y, z, z, z / 2, C(SURF2));
    if (pod_pet_for(engine)) pod_pet_draw_flat(s, x, y, z, engine, POD_SCENE_REST, 0, 0, SURF2, 8);
    else if (!pod_logo_draw(s, x + (z - LEAD) / 2, y + (z - LEAD) / 2, LEAD, engine)) {
        const int w = ht_pro_width(&ph_mono_26, ">_");
        ph_text(s, x + (z - w) / 2, y + z / 2, w + 2, &ph_mono_26, PH_ROOM_INK, ">_");
    }
    if (dim) pod_veil(s, x, y, z, z, x + z, true, y, z, C(SURF), C(SURF), C(SURF), 255u * (100 - DIM) / 100);
}

// v7's mic (a 20 x 26 svg at 22 px): the 9 x 17 body, the cup's lower half (radius 8.8, 2.6 px) and the stem, centred on cy.
static void mic(ht_scene_t *s, int cy)
{
    const int x = LIST_X + LIST_W - PAD_R - MIC_W, y = cy - MIC_H / 2;
    ht_pro_rect_aa(s, x + 7, y + 1, 9, 17, 4, C(MIC));
    pod_arc(s, (x + 11) * 16, (y + 13) * 16 + 3, 141, 42, 270, 90, C(MIC));
    ht_pro_rect(s, x + 10, y + 22, 3, 6, 0, C(MIC));
}

static void name(ht_scene_t *s, int x, int cy, int right, unsigned rgb, const char *t)
{
    char fit[CABLE_NAME_MAX + 4];
    ph_fit(fit, sizeof fit, t, &ph_sb_32, right - x);
    ph_text(s, x, cy, ht_pro_width(&ph_sb_32, fit) + 2, &ph_sb_32, rgb, fit);
}

// One part of the second line at x, the next part's x returned.
static int part(ht_scene_t *s, int x, int cy, int right, unsigned rgb, const char *t)
{
    char fit[48];
    ph_fit(fit, sizeof fit, t, &ph_rg_24, right - x);
    const int w = ht_pro_width(&ph_rg_24, fit);
    ph_text(s, x, cy, w + 2, &ph_rg_24, rgb, fit);
    return x + w + SUB_GAP;
}

// The second line: the status (Needs you after its dot, Working after the equaliser, Done), then the app the apps frame names, with
// " · " after a status and its 24 px icon before its name; an app it does not name: no app part at all.
static void second_line(const list_t *l, int x, int cy, int right, int status, const char *app_id)
{
    ht_scene_t *s = l->f->scene;
    if (status == ST_NEEDS) {
        ht_pro_rect_aa(s, x, cy - DOT / 2, DOT, DOT, DOT / 2, C(PH_LETTER_BADGE));
        x = part(s, x + DOT + SUB_GAP, cy, right, PH_LETTER_BADGE, "Needs you");
    } else if (status == ST_WORKING) {
        ph_working_mark(s, x, cy + PH_EQ_H / 2, PH_ROOM_GREEN, l->now);
        x = part(s, x + PH_EQ_W + PH_EQ_GAP + SUB_GAP, cy, right, GREY, "Working");
    } else if (status == ST_DONE) {
        part(s, x, cy, right, GREY, "Done");
    }
    const char *app = app_id ? pod_model_app_name(l->m, app_id) : NULL;
    if (!app || !app[0]) return;
    if (status != ST_NONE) x = part(s, x, cy, right, GREY, "\xc2\xb7");
    const pod_app_style_t *style = pod_app_style(app_id);
    if (style && style->icon24) {
        const pod_app_icon_t *i = style->icon24;
        const ht_pro_bitmap_t b = { i->rgb565, i->alpha, i->size, i->size, 0, NULL };
        ht_pro_image(s, x, cy - SMALL / 2, &b);
        x += SMALL + SUB_GAP;
    }
    part(s, x, cy, right, GREY, app);
}

// A row's right: the › 30 px in, the count before it, an orange dot before that where one waits. Returns where it begins.
static int count_and_more(ht_scene_t *s, int cy, int count, bool waits)
{
    static const char more[] = "\xe2\x80\xba";
    int x = LIST_X + LIST_W - PAD_R - ht_pro_width(&ph_rg_36, more);
    ph_text(s, x, cy - CHEV_UP, ht_pro_width(&ph_rg_36, more) + 2, &ph_rg_36, MIC, more);
    char n[8];
    snprintf(n, sizeof n, "%d", count);
    x -= RIGHT_GAP + ht_pro_width(&ph_rg_28, n);
    ph_text(s, x, cy, ht_pro_width(&ph_rg_28, n) + 2, &ph_rg_28, GREY, n);
    if (waits) {
        x -= RIGHT_GAP + DOT;
        ht_pro_rect_aa(s, x, cy - DOT / 2, DOT, DOT, DOT / 2, C(PH_LETTER_BADGE));
    }
    return x;
}

// A stroke at 45 degrees from (x0, y0) to (x1, y1), in 16ths of a px, o 16ths to each side along each axis: two triangles sharing an
// inner diagonal (ph_check's way).
static void stroke45(ht_scene_t *s, int x0, int y0, int x1, int y1, int o, uint16_t ink)
{
    const int nx = (y1 > y0 ? 1 : -1) * o, ny = (x1 > x0 ? -1 : 1) * o;
    pod_tri_inner(s, x0 + nx, y0 + ny, x1 + nx, y1 + ny, x1 - nx, y1 - ny, ink, 1u << 2);
    pod_tri_inner(s, x0 + nx, y0 + ny, x1 - nx, y1 - ny, x0 - nx, y0 - ny, ink, 1u << 0);
}

// The header: ‹ (not at the root), and the title after its lead (an app's 44 px icon, or a tab's tile in c[0] -> c[1]), the two centred.
static void header(const list_t *l, bool back, const char *title, const pod_app_icon_t *icon, const unsigned *tile)
{
    ht_scene_t *s = l->f->scene;
    const int cy = TITLE_CY + l->off, lead = icon || tile ? LEAD + LEAD_GAP : 0;
    char fit[CABLE_NAME_MAX + 4];
    ph_fit(fit, sizeof fit, title, &ph_bd_36, TITLE_W - lead);
    const int w = ht_pro_width(&ph_bd_36, fit), x = (POD_W - lead - w) / 2;
    if (icon) {
        const ht_pro_bitmap_t b = { icon->rgb565, icon->alpha, icon->size, icon->size, 0, NULL };
        ht_pro_image(s, x, cy - LEAD / 2, &b);
    } else if (tile) {
        pod_grad_aa(s, x, cy - LEAD / 2, LEAD, LEAD, LEAD_R, C(tile[0]), C(tile[1]));
    }
    ph_text(s, x + lead, cy, w + 2, &ph_bd_36, INK, fit);
    if (back) ph_needs_back(l->f, l->off);
}

void ph_needs_back(pod_out_frame_t *f, int off)
{
    ht_scene_t *s = f->scene;
    const int by = BACK_Y + off;
    ht_pro_rect_aa(s, BACK_X, by, BACK, BACK, BACK / 2, C(SURF2));
    // v7's ‹: M10 2 L2 10 l8 8 in a 12 x 20 box shown 20 x 32, a 2.6-unit stroke with round ends: 13 px arms, 4 px wide, its tip 23 px in.
    enum { TIP_X = BACK_X + 23, ARM = 13, STROKE = 4 };
    const int tx = TIP_X * 16, ty = (by + BACK / 2) * 16, ex = (TIP_X + ARM) * 16, o = STROKE * 16 * 707 / 2000;
    stroke45(s, ex, ty - ARM * 16, tx, ty, o, C(INK));
    stroke45(s, tx, ty, ex, ty + ARM * 16, o, C(INK));
    const int pts[3][2] = { { TIP_X + ARM, by + BACK / 2 - ARM }, { TIP_X, by + BACK / 2 }, { TIP_X + ARM, by + BACK / 2 + ARM } };
    for (int i = 0; i < 3; i++) ht_pro_rect_aa(s, pts[i][0] - STROKE / 2, pts[i][1] - STROKE / 2, STROKE, STROKE, STROKE / 2, C(INK));
    pod_hit_add(f, BACK_X, by, BACK, BACK, POD_A_BACK, 0);
}

// What frames the list: the content that scrolled under the header covered, and the last 60 px faded.
static void frame(const list_t *l)
{
    ht_scene_t *s = l->f->scene;
    if (l->shift > 0) ht_pro_rect(s, 0, 0, POD_W, l->top, 0, C(BG));
    pod_fade(s, 0, POD_W - FADE_H, POD_W, FADE_H, false, C(BG));
}

static bool tab_waits(const pod_model_t *m, const pod_tab_t *t)
{
    for (int k = 0; k < t->count && k < POD_PANES_MAX; k++)
        if (t->agent[k] >= 0 && t->agent[k] < m->agent_count && pod_model_eff(m, &m->agents[t->agent[k]]) == POD_ASKING) return true;
    return false;
}

void ph_needs_talk_list(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    ht_scene_t *s = f->scene;
    s->background = C(BG);
    const int recents = recents_of(m), apps_y = apps_at(m);
    const list_t l = talk_window(f, nav, m, now_ms);
    if (recents) {
        label(&l, 0, "Recents");
        card(&l, HEAD, recents, ROW);
        for (int i = 0; i < recents; i++) {
            const pod_talked_t *r = &m->talked[i];
            const int y = HEAD + i * ROW;
            if (!shown(&l, y, ROW)) continue;
            const int top = at(&l, y), right = LIST_X + LIST_W - PAD_R - MIC_W - GAP, x = LIST_X + PAD_L + PET + GAP;
            const bool off = talked_off(m, r);
            avatar(s, LIST_X + PAD_L, top + (ROW - PET) / 2, PET, r->engine, off);
            name(s, x, top + (off ? ROW / 2 : NAME_CY), right, off ? ph_mix(INK, SURF, DIM) : INK, r->name);
            if (off) continue;   // D29, as D22b: no status, no mic, no hit
            const int st = r->state == POD_TALKED_NEEDS ? ST_NEEDS : r->state == POD_TALKED_WORKING ? ST_WORKING : ST_NONE;
            second_line(&l, x, top + SUB_CY, right, st, r->app);
            mic(s, top + ROW / 2);
            row_hit(&l, y, ROW, POD_A_TALK_TO, i, r->id);
        }
    }
    if (m->app_count) {
        label(&l, apps_y, "Apps");
        card(&l, apps_y + HEAD, m->app_count, ROW);
        for (int i = 0; i < m->app_count; i++) {
            const pod_app_t *a = &m->apps[i];
            const int y = apps_y + HEAD + i * ROW;
            if (!shown(&l, y, ROW)) continue;
            const int top = at(&l, y), cy = top + ROW / 2;
            const pod_app_style_t *style = pod_app_style(a->id);
            if (style && style->icon60) {
                const pod_app_icon_t *i60 = style->icon60;
                const ht_pro_bitmap_t b = { i60->rgb565, i60->alpha, i60->size, i60->size, 0, NULL };
                ht_pro_image(s, LIST_X + PAD_L, cy - ICON / 2, &b);
            }
            const int right = count_and_more(s, cy, a->count, a->waiting > 0);
            name(s, LIST_X + PAD_L + ICON + GAP, cy, right - GAP, INK, a->name);
            row_hit(&l, y, ROW, strcmp(a->id, POD_APP_HARNESS) ? POD_A_TALK_APP : POD_A_TABS_LIST, i, a->id);
        }
    }
    frame(&l);
    header(&l, false, "Talk", NULL, NULL);
}

void ph_needs_tabs_list(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    ht_scene_t *s = f->scene;
    s->background = C(BG);
    const list_t l = tabs_window(f, nav, m, now_ms);
    if (m->tab_count) label(&l, 0, "Tabs");   // an empty list shows nothing (before the swarms frame, or no agent in a tab)
    card(&l, TABS_CARD, m->tab_count, ROW);
    for (int t = 0; t < m->tab_count; t++) {
        const pod_tab_t *tab = &m->tabs[t];
        const int y = TABS_CARD + t * ROW;
        if (!shown(&l, y, ROW)) continue;
        const int cy = at(&l, y) + ROW / 2;
        unsigned c[2];
        ph_engine_tint(ph_tab_engine(m, tab), &c[0], &c[1]);
        pod_grad_aa(s, LIST_X + PAD_L, cy - ICON / 2, ICON, ICON, TILE_R, C(c[0]), C(c[1]));
        const int right = count_and_more(s, cy, tab->count, tab_waits(m, tab));
        name(s, LIST_X + PAD_L + ICON + GAP, cy, right - GAP, INK, tab->name);
        row_hit(&l, y, ROW, POD_A_TAB_AGENTS, t, tab->id);
    }
    frame(&l);
    const pod_app_style_t *style = pod_app_style(POD_APP_HARNESS);
    const char *title = pod_model_app_name(m, POD_APP_HARNESS);
    header(&l, true, title ? title : "Harness", style ? style->icon44 : NULL, NULL);
}

void ph_needs_agents_list(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    ht_scene_t *s = f->scene;
    s->background = C(BG);
    const pod_agent_t *list[POD_AGENTS_MAX];
    const int n = pod_nav_list(nav, m, list, POD_AGENTS_MAX);
    const list_t l = agents_window(f, nav, m, n, now_ms);
    card(&l, 0, n, AROW);
    for (int i = 0; i < n; i++) {
        const pod_agent_t *a = list[i];
        const int y = i * AROW;
        if (!shown(&l, y, AROW)) continue;
        const int top = at(&l, y), right = LIST_X + LIST_W - PAD_R - MIC_W - GAP, x = LIST_X + PAD_L + APET + GAP;
        const pod_state_t st = pod_model_eff(m, a);
        const bool off = st == POD_OFFLINE;
        avatar(s, LIST_X + PAD_L, top + (AROW - APET) / 2, APET, a->engine, off);
        name(s, x, top + (off ? AROW / 2 : ANAME_CY), right, off ? ph_mix(INK, SURF, DIM) : INK, a->name);
        if (off) continue;   // D22b: no status, no mic, no hit
        second_line(&l, x, top + ASUB_CY, right, st == POD_ASKING ? ST_NEEDS : st == POD_WORKING ? ST_WORKING : ST_DONE, NULL);
        mic(s, top + AROW / 2);
        row_hit(&l, y, AROW, POD_A_TALK_TO, i, a->id);
    }
    frame(&l);
    const pod_frame_t *top = nav->depth ? &nav->stack[nav->depth - 1] : NULL;
    if (top && top->tab == POD_TAB_APP) {
        const pod_app_style_t *style = pod_app_style(top->tab_id);
        // Always named: pod_nav's sync pops an app's list once the apps frame no longer names the app.
        header(&l, true, pod_model_app_name(m, top->tab_id), style ? style->icon44 : NULL, NULL);
    } else if (top && top->tab >= 0 && top->tab < m->tab_count) {
        unsigned c[2];
        ph_engine_tint(ph_tab_engine(m, &m->tabs[top->tab]), &c[0], &c[1]);
        header(&l, true, m->tabs[top->tab].name, NULL, c);
    }
}

int ph_needs_list_pitch(pod_view_t v)
{
    return v == POD_V_AGENTS_LIST ? AROW : v == POD_V_TALK_LIST || v == POD_V_TABS_LIST ? ROW : 0;
}

// The top list's window, its rows unplaced (no frame); any other view: none (pitch 0).
static list_t top_window(const pod_nav_t *nav, const pod_model_t *m)
{
    const pod_view_t v = nav->depth ? nav->stack[nav->depth - 1].view : POD_V_CALM;
    if (v == POD_V_TALK_LIST) return talk_window(NULL, nav, m, 0);
    if (v == POD_V_TABS_LIST) return tabs_window(NULL, nav, m, 0);
    if (v == POD_V_AGENTS_LIST) {
        const pod_agent_t *list[POD_AGENTS_MAX];
        return agents_window(NULL, nav, m, pod_nav_list(nav, m, list, POD_AGENTS_MAX), 0);
    }
    const list_t none = { 0 };
    return none;
}

int ph_needs_list_max(const pod_nav_t *nav, const pod_model_t *m)
{
    return top_window(nav, m).last;
}

int ph_needs_list_drag(const pod_nav_t *nav, const pod_model_t *m, int px)
{
    const list_t l = top_window(nav, m);
    const int at = l.rest + px;
    return (at < 0 ? 0 : at > l.end ? l.end : at) - l.rest;
}

int ph_needs_list_rest(const pod_nav_t *nav, const pod_model_t *m)
{
    const list_t l = top_window(nav, m);
    if (l.pitch <= 0) return 0;
    const int row = l.shift / l.pitch < l.last ? l.shift / l.pitch : l.last;   // its place is at or above the shift, the next's below
    if (row == l.last) return row;
    const int above = row * l.pitch, below = (row + 1) * l.pitch < l.end ? (row + 1) * l.pitch : l.end;
    return 2 * l.shift >= above + below ? row + 1 : row;
}

uint32_t ph_needs_list_next_ms(const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    const pod_view_t v = nav->depth ? nav->stack[nav->depth - 1].view : POD_V_CALM;
    bool moves = false;   // a working row on the glass: its equaliser steps
    if (v == POD_V_TALK_LIST) {
        const list_t l = talk_window(NULL, nav, m, now_ms);
        for (int i = 0; i < recents_of(m) && !moves; i++)
            moves = m->talked[i].state == POD_TALKED_WORKING && !talked_off(m, &m->talked[i]) && shown(&l, HEAD + i * ROW, ROW);
    } else if (v == POD_V_AGENTS_LIST) {
        const pod_agent_t *list[POD_AGENTS_MAX];
        const int n = pod_nav_list(nav, m, list, POD_AGENTS_MAX);
        const list_t l = agents_window(NULL, nav, m, n, now_ms);
        for (int i = 0; i < n && !moves; i++) moves = pod_model_eff(m, list[i]) == POD_WORKING && shown(&l, i * AROW, AROW);
    }
    return moves ? POD_PH_ANIM_MS : 60000;   // still: every change comes by a feed, which redraws (Notices' edge)
}
