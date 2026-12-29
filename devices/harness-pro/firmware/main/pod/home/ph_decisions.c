// The decisions that wait, to read at arm's length and hit with a thumb: a topic large, whose it is small under it, and at the
// right how long ago it opened. Amber is urgent; the one that is talked about is lit in the light's own blue; a decided one turns green and goes. While Chief is gone
// they are grey: they wait, and nobody can talk about them.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

enum { LEFT = 24, WIDTH = 672, HEIGHT = DEC_PITCH - 12, PAD = 30, TOP = POD_LIVE_TOP, END = TOP + DEC_ROWS * DEC_PITCH };

static void row(pod_out_frame_t *f, const decision_t *d, const char *ago, bool green, bool lit, bool there, int x, int y)
{
    ht_scene_t *s = f->scene;
    const bool urgent = d->urgent && there;
    const unsigned rim = green ? 0x7DE6B0 : lit ? 0x88E7FF : urgent ? PH_NOTICE1 : 0x141E2C;
    const unsigned fill = green ? 0x12332A : lit ? 0x19313F : urgent ? 0x2E2014 : there ? 0x101926 : 0x10121C;
    const int border = green || lit || urgent ? 3 : 1;
    ht_pro_rect_aa(s, x, y, WIDTH, HEIGHT, 28, ht_rgb(rim));
    ht_pro_rect_aa(s, x + border, y + border, WIDTH - 2 * border, HEIGHT - 2 * border, 28 - border, ht_rgb(fill));
    char line[DEC_TEXT_MAX + 4];
    const int at = x + WIDTH - PAD - ht_pro_width(&ph_sb_26, ago), w = at - (ago[0] ? 24 : 0) - (x + PAD);
    const ht_pro_font_t *face = ht_pro_width(&ph_sb_40, d->topic) <= w ? &ph_sb_40 : &ph_sb_34;
    ph_fit(line, sizeof line, d->topic, face, w);
    ph_text(s, x + PAD, y + 41, w + 2, face, there ? 0xF2F7FF : 0x7C8794, line);
    ph_fit(line, sizeof line, d->agent, &ph_sb_26, w);
    ph_text(s, x + PAD, y + 84, w + 2, &ph_sb_26, border > 1 ? rim : there ? PH_MUTED : 0x55606C, line);
    if (ago[0]) ph_text(s, at, y + HEIGHT / 2, x + WIDTH - PAD - at + 2, &ph_sb_26, there ? PH_MUTED : 0x55606C, ago);
}

// "9m", "1h", "2d"; nothing while the Pro knows no time.
static void ago(char out[8], const pod_wall_t *wall, const decision_t *d, uint32_t now)
{
    const int64_t secs = (int64_t)wall->epoch_s + (now - wall->at_ms) / 1000u - d->since;
    out[0] = 0;
    if (wall->set && d->since) pod_fmt_age(out, 8, secs > 0 ? (uint32_t)secs : 0);
}

static void middle(ht_scene_t *s, int cy, const ht_pro_font_t *face, unsigned ink, const char *line)
{
    const int w = ht_pro_width(face, line);
    ph_text(s, 360 - w / 2, cy, w + 2, face, ink, line);
}

void ph_decisions(pod_out_frame_t *f, const pod_model_t *m, uint32_t now)
{
    ht_scene_t *s = f->scene;
    const decisions_t *l = &m->decisions;
    // Four rows and how many are below them. At the end of the list that line makes way for the last row.
    const int left = decisions_max(l) - l->offset;
    const struct pod_chief *c = &m->chief;
    const int no = c->refused_at ? ph_no(now - c->refused_at) * 3 / 4 : 0;   // within the glass
    const int end = left <= 0 ? POD_W : left >= DEC_PITCH ? END - DEC_PITCH : END - left;
    for (int i = 0; i < l->rows; i++) {
        const decision_row_t *r = &l->row[i];
        const int y = TOP + decisions_y(l, i, now), seen = TOP + decisions_y(l, i, now - DEC_SEEN_MS);
        char since[8];
        ago(since, &m->wall, &r->d, now);
        if (y > TOP - DEC_PITCH && y < end) row(f, &r->d, since, r->green_ms, !strcmp(r->d.id, l->lit), c->ready, LEFT + (no && !strcmp(r->d.id, c->refused) ? no : 0), y);
        const int from = seen < TOP ? TOP : seen, to = seen + HEIGHT < end ? seen + HEIGHT : end;   // what of it is in sight
        if (!r->green_ms && to - from > HEIGHT / 3) pod_hit_add_id(f, LEFT, from, WIDTH, to - from, POD_A_DECISION, i, r->d.id);
    }
    if (left > 0) {
        char more[24];
        snprintf(more, sizeof more, "%d more", (left + DEC_PITCH / 2) / DEC_PITCH + 1);
        ht_pro_rect(s, 0, end, POD_W, POD_W - end, 0, s->background);
        middle(s, end + 58, &ph_sb_26, 0xA3B0C2, more);
    }
    if (!l->rows && l->known && c->ready) {   // a dark glass does not say that all is done
        middle(s, 346, &ph_sb_40, PH_ROOM_INK, "Well done");
        middle(s, 398, &ph_sb_26, PH_MUTED, "No outstanding decisions");
    }
    ht_pro_rect(s, 0, 0, POD_W, TOP, 0, s->background);
    ph_text(s, LEFT + PAD, 42, WIDTH - 2 * PAD, &ph_sb_34, PH_ROOM_INK, "Decisions");
    ph_chief_dot(f, m, now);
}
