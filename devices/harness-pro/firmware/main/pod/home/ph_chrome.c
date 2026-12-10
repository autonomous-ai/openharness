// Pets chrome: the page dots, Home's equaliser, the room's frame and the Needs you band. Sizes and colours are the mockup's.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
// The y that centres a face's lowercase band on cy (the cell's baseline sits at 1/1.375 of its height).
static int ty(const ht_pro_font_t *f, int cy) { return cy - f->height * 15 / 32; }
static void text(ht_scene_t *s, int x, int cy, int w, const ht_pro_font_t *f, unsigned rgb, const char *t)
{
    ht_pro_text(s, x, ty(f, cy), w, f, C(rgb), t);
}

void ph_text(ht_scene_t *s, int x, int cy, int w, const ht_pro_font_t *f, unsigned rgb, const char *t) { text(s, x, cy, w, f, rgb, t); }

// Home's equaliser: four 8 px bars 5 px apart in a 36 px box, each a triangle wave between 40 % and 100 % of its height, 900 ms.
void ph_working_mark_big(ht_scene_t *s, int x, int y, uint32_t now_ms)
{
    static const int phase[4] = {-200, -500, -100, -700};   // the same wave, in the Home line's green
    for (int i = 0; i < 4; i++) {
        int t = ((int)(now_ms % 900u) + phase[i] + 900) % 900, tri = t < 450 ? t : 900 - t;
        int h = 36 * (400 + 600 * tri / 450) / 1000;
        ht_pro_rect(s, x + i * 13, y + 36 - h, 8, h, 3, C(PH_ROOM_GREEN));
    }
}

int ph_runs(const pod_out_frame_t *f) { return f->scene->count; }

unsigned ph_mix(unsigned a, unsigned b, unsigned pct)
{
    unsigned r = 0;
    for (int sh = 0; sh <= 16; sh += 8) r |= ((((a >> sh) & 0xff) * pct + ((b >> sh) & 0xff) * (100 - pct)) / 100) << sh;
    return r;
}

// ---- The room's chrome ------------------------------------------------------------------------------------------------------

bool ph_has_recap(const pod_agent_t *a)
{
    for (int i = 0; i < a->recap_lines; i++)
        if (a->recap[a->line_at[i]]) return true;
    return false;
}

pod_scene_t ph_work_scene(const pod_agent_t *a)
{
    const ht_pet_t *p = pod_pet_for(a->engine);
    return a->work_alt && p && p->working_alt ? POD_SCENE_WORK_ALT : POD_SCENE_WORK;
}
pod_scene_t ph_room_scene(const pod_model_t *m, const pod_agent_t *a)
{
    pod_state_t st = pod_model_eff(m, a);
    if (st == POD_WORKING) return ph_work_scene(a);
    if (st == POD_ASKING) return POD_SCENE_ASK;
    if (st == POD_OFFLINE) return POD_SCENE_REST;
    const pod_unread_t *u = pod_model_unread_find(m, a->id);
    if (a->failed || (u && u->kind == POD_UNREAD_FAILED)) return POD_SCENE_REST;
    return ph_has_recap(a) || (u && u->kind == POD_UNREAD_FINISHED) ? POD_SCENE_RELAX : POD_SCENE_REST;
}

// A title centred on x = 360 and on y = cy (the room's name), cut with an ellipsis at max_w.
void ph_title(ht_scene_t *s, const char *t, int cy, int max_w)
{
    char buf[sizeof((pod_agent_t *)0)->name + 4];
    snprintf(buf, sizeof buf, "%s", t);
    for (char *c = buf; *c; c++) if (*c == '\n' || *c == '\r' || *c == '\t') *c = ' ';
    const ht_pro_font_t *f = &ph_sb_26;
    if (ht_pro_width(f, buf) > max_w) {
        size_t len = strlen(buf);
        do {
            do len--; while (len > 0 && ((unsigned char)buf[len] & 0xC0) == 0x80);
            snprintf(buf + len, sizeof buf - len, "\xe2\x80\xa6");
        } while (len > 0 && ht_pro_width(f, buf) > max_w);
    }
    int w = ht_pro_width(f, buf);
    ph_text(s, (POD_W - w) / 2, cy, w + 2, f, PH_ROOM_INK, buf);
}

void ph_room_chrome(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, const pod_agent_t *a)
{
    f->scene->background = C(PH_AGENT_BG);
    // In the Inbox mode a room or a recap is Talk's frame, the lists' ‹ over its top left: the name keeps to their title box
    const int w = m->mode == POD_MODE_NEEDS ? PH_NEEDS_TITLE_W : PH_TITLE_W;
    ph_title(f->scene, a->name, ph_band_count(nav, m, NULL) > 0 ? PH_NAME_CY_BAND : PH_NAME_CY, w);
}

// ---- The Needs you band ------------------------------------------------------------------------------------------------------

int ph_band_count(const pod_nav_t *nav, const pod_model_t *m, int *first)
{
    if (first) *first = -1;
    if (!m->needs_on || nav->card.up || nav->card.sent_check) return 0;   // listening is a TALK frame: none, below
    const pod_frame_t *top = nav->depth ? &nav->stack[nav->depth - 1] : NULL;
    const bool home = !top || top->view == POD_V_TABS || top->view == POD_V_TAB;
    // The agent's own screens: the room and its recap (#4933), so also an AGENT frame that draws the recap before the nav flips it.
    const bool room = top && (top->view == POD_V_AGENT || top->view == POD_V_RECAP);
    // The Needs mode's Talk lists: the way back to the Inbox.
    const bool talk = top && (top->view == POD_V_TALK_LIST || top->view == POD_V_TABS_LIST || top->view == POD_V_AGENTS_LIST);
    return home || room || talk ? ht_needs_waiting(&m->needs, first) : 0;
}

enum { BAND_CY = PH_BAND_H / 2, CHEV_GAP = 8, CHEV_W = 16, CHEV_H = 10 };

// The mockup's chevron, the path M2 2 l6 6 6-6 in a 16 x 10 box stroked 3 px with round caps and join, as one outline in sixteenths
// of a px (17 ~ 1.5 / sqrt 2 px, 34 ~ 1.5 * sqrt 2): the caps cut at 45 degrees, the join's bottom 1.5 px under the corner. The
// outline is star-shaped from that bottom point, so it fans from there; the fan's own edges are inner (no seam between triangles).
static void chevron(ht_scene_t *s, int x, int y, uint16_t ink)
{
    static const int16_t P[][2] = {
        {111, 145}, {15, 49}, {15, 15}, {49, 15}, {128, 94}, {207, 15}, {241, 15}, {241, 49}, {145, 145},
    };
    enum { HUB_X = 128, HUB_Y = 152, N = sizeof P / sizeof P[0] };
    const int ox = x * 16, oy = y * 16;
    for (int i = 0; i + 1 < N; i++) {
        // Edge 0 (hub -> P[i]) and edge 2 (P[i+1] -> hub) are inside the outline, but for its first and last.
        const unsigned inner = (i ? 1u : 0u) | (i + 2 < N ? 4u : 0u);
        pod_tri_inner(s, ox + HUB_X, oy + HUB_Y, ox + P[i][0], oy + P[i][1], ox + P[i + 1][0], oy + P[i + 1][1], ink, inner);
    }
}

void ph_band(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m)
{
    int first;
    const int n = ph_band_count(nav, m, &first);
    if (n <= 0) return;
    ht_scene_t *s = f->scene;
    const uint16_t fill = C(PH_LETTER_BADGE);
    ht_pro_rect_aa(s, PH_BAND_X, 0, PH_BAND_W, PH_BAND_H, PH_BAND_H / 2, fill);
    ht_pro_rect(s, PH_BAND_X, 0, PH_BAND_W, PH_BAND_H / 2, 0, fill);   // squares the top corners: the band hangs from the edge
    char t[24];
    snprintf(t, sizeof t, "Needs you \xc2\xb7 %d", n);
    const int tw = ht_pro_width(&ph_sb_22, t), x = (POD_W - (tw + CHEV_GAP + CHEV_W)) / 2;
    text(s, x, BAND_CY, tw + 2, &ph_sb_22, PH_LETTER_INK, t);
    chevron(s, x + tw + CHEV_GAP, BAND_CY - CHEV_H / 2, C(PH_LETTER_INK));
    pod_hit_add_id(f, PH_BAND_X, 0, PH_BAND_W, PH_BAND_H, POD_A_NEED_BAND, n, m->needs.row[first].id);
}
