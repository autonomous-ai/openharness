// The Needs mode's Inbox page (spec "The Inbox pages", mockup v7): v5's header row over the Needs you card's body, its
// letter full size (D2); and the sent check that follows a Reply or a Talk send (D18).
#include <stdio.h>
#include <string.h>

#include "pod/app_icons.h"
#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
enum { AV_X = 28, AV_Y = 20, AV = 72, RIM = 3, LOGO = 44, NAME_X = 118, NAME_CY = 38, HEAD_END = 692, LINE_CY = 76, ICON = 26,
       ICON_GAP = 10, SENT_X = 280, SENT = 160, CHECK = 90 };
// v7's colours: the circle (--surf2), the name (--ink) and the second line (--ink2); the rim is the Needs you band's orange (D27).
enum { AV_FILL = PH_NEEDS_SURF2, NAME_RGB = 0xFFFFFF, LINE_RGB = PH_NEEDS_GREY };

// The pet's asking loop from the clock, as v7's moves, centred in the circle's square at 1x: the asking arts go no smaller.
// Claude's raised hand reaches past the circle, where v7 clips it: the rim is a ring drawn over the pet, so it stays whole.
// The circle reaches 1 px under the ring, so the ring's inner edge blends into the circle, not the ground. No pet: the
// engine's logo, else ">_".
static void avatar(ht_scene_t *s, const char *engine, uint32_t now_ms)
{
    const int cx = AV_X + AV / 2, cy = AV_Y + AV / 2;
    ht_pro_rect_aa(s, AV_X - 1, AV_Y - 1, AV + 2, AV + 2, AV / 2 + 1, C(AV_FILL));
    if (pod_pet_for(engine)) {
        pod_pet_draw_flat(s, AV_X, AV_Y, AV, engine, POD_SCENE_ASK, now_ms, 0, AV_FILL, 8);
    } else if (!pod_logo_draw(s, cx - LOGO / 2, cy - LOGO / 2, LOGO, engine)) {
        const int w = ht_pro_width(&ph_mono_26, ">_");
        ph_text(s, cx - w / 2, cy, w + 2, &ph_mono_26, PH_ROOM_INK, ">_");
    }
    pod_arc(s, cx * 16, cy * 16, (AV + RIM) * 8, RIM * 16, 90, 180, C(PH_LETTER_BADGE));
}

// "app · place · age" (D15): the app's name when the apps frame gives one, the place unless it repeats it, the age
// counted on from the frame's arrival; an empty part and its " · " left out. Returns whether the app is named.
static bool where_line(char *out, size_t cap, const pod_model_t *m, const ht_need_t *row, uint32_t now_ms)
{
    const char *app = pod_model_app_name(m, row->app);
    const bool named = app && app[0];
    char age[16];
    pod_fmt_age(age, sizeof age, row->age_s + (now_ms - row->got_ms) / 1000u);
    const char *part[3] = { named ? app : "", named && !strcmp(row->where, app) ? "" : row->where, age };
    size_t len = 0;
    out[0] = 0;
    for (int i = 0; i < 3 && len < cap; i++)
        if (part[i][0]) len += (size_t)snprintf(out + len, cap - len, "%s%s", len ? " \xc2\xb7 " : "", part[i]);
    return named;
}

void ph_needs_page(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    const pod_card_t *c = &nav->card;
    if (c->replying) {
        ph_talk_scene(f, c->reply_engine, c->reply_name, c->reply_sending, c->reply_ms, now_ms);
        return;
    }
    ht_scene_t *s = f->scene;
    s->background = C(PH_AGENT_BG);
    ph_need_body(f, m, true);   // first: the letter's covers paint the ground 18 px above it, where the header's second line ends
    const ht_need_t *row = ht_needs_page(&m->needs);
    if (row) {
        const char *who, *engine;
        pod_model_need_who(m, row, &who, &engine);
        avatar(s, engine, now_ms);
        char name[64];
        ph_fit(name, sizeof name, who, &ph_sb_32, HEAD_END - NAME_X);
        ph_text(s, NAME_X, NAME_CY, ht_pro_width(&ph_sb_32, name) + 2, &ph_sb_32, NAME_RGB, name);

        char line[sizeof row->where + 64], fitted[sizeof line + 4];
        const pod_app_style_t *style = where_line(line, sizeof line, m, row, now_ms) ? pod_app_style(row->app) : NULL;
        int x = NAME_X;
        if (style && style->icon26) {
            const pod_app_icon_t *icon = style->icon26;
            const ht_pro_bitmap_t b = { icon->rgb565, icon->alpha, icon->size, icon->size, 0, NULL };
            ht_pro_image(s, x, LINE_CY - ICON / 2, &b);
            x += ICON + ICON_GAP;
        }
        ph_fit(fitted, sizeof fitted, line, &ph_rg_24, HEAD_END - x);
        ph_text(s, x, LINE_CY, ht_pro_width(&ph_rg_24, fitted) + 2, &ph_rg_24, LINE_RGB, fitted);
    }
}

uint32_t ph_needs_page_next_ms(const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    const pod_card_t *c = &nav->card;
    if (c->replying) return ph_talk_scene_next_ms(c->reply_engine, c->reply_name, c->reply_sending, c->reply_ms, now_ms);
    const ht_need_t *row = ht_needs_page(&m->needs);
    if (!row) return 60000;
    const char *who, *engine;
    pod_model_need_who(m, row, &who, &engine);
    return pod_pet_for(engine) ? pod_pet_next_beat_ms(engine, POD_SCENE_ASK, now_ms, 0) : 60000;
}

// v7's check (checkSvg), `size` px across, centred on (cx, cy), in rgb: four triangles and three dots.
static void ph_check(ht_scene_t *s, int cx, int cy, int size, unsigned rgb)
{
    const uint16_t ink = C(rgb);
    // The path's points in 16ths of a px, from tenths of the box's 24 units.
    const int x0 = cx * 16 - size * 8, y0 = cy * 16 - size * 8;
#define U(t) ((t) * size * 16 / 240)
    const int ax = x0 + U(50), ay = y0 + U(125), bx = x0 + U(95), by = y0 + U(170), qx = x0 + U(190), qy = y0 + U(75);
#undef U
    // Both strokes run at 45 degrees, so half the 2.8-unit stroke is 1.4 / sqrt 2 = 0.99 units along each axis.
    const int o = size * 16 * 99 / 2400;
    // A -> B runs down and right: its sides lie (+o, -o) and (-o, +o) off it. Two triangles share the diagonal, marked inner.
    pod_tri_inner(s, ax + o, ay - o, bx + o, by - o, bx - o, by + o, ink, 1u << 2);
    pod_tri_inner(s, ax + o, ay - o, bx - o, by + o, ax - o, ay + o, ink, 1u << 0);
    // B -> C runs up and right: its sides lie (+o, +o) and (-o, -o) off it.
    pod_tri_inner(s, bx - o, by - o, qx - o, qy - o, qx + o, qy + o, ink, 1u << 2);
    pod_tri_inner(s, bx - o, by - o, qx + o, qy + o, bx + o, by + o, ink, 1u << 0);
    // The round caps and join: a dot the stroke's width across on each point.
    const int d = size * 28 / 240;
    const int pts[3][2] = {{ax, ay}, {bx, by}, {qx, qy}};
    for (int i = 0; i < 3; i++) ht_pro_rect_aa(s, (pts[i][0] - d * 8 + 8) >> 4, (pts[i][1] - d * 8 + 8) >> 4, d, d, d / 2, ink);
}

void ph_needs_sent(pod_out_frame_t *f)
{
    ht_scene_t *s = f->scene;
    s->background = C(PH_AGENT_BG);
    ht_pro_rect_aa(s, SENT_X, SENT_X, SENT, SENT, SENT / 2, C(0xFFFFFF));
    ph_check(s, SENT_X + SENT / 2, SENT_X + SENT / 2, CHECK, 0x000000);
}
