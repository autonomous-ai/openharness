// The decisions that wait, three large cards to read at arm's length and hit with a thumb. On each, from the top: the logo of its agent's engine,
// whose it is and how long ago it opened, small; its topic, large; what they would choose. At the top right one word: what Chief does with them. Amber is the time
// of an urgent one; the one that is talked about is lit in the light's own blue; a decided one turns green and goes. While Chief is gone
// they are grey: they wait, and nobody can talk about them.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_pet.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

enum { LEFT = 24, WIDTH = 672, HEIGHT = DEC_PITCH - 12, PAD = 30, LOGO = 34, TOP = DEC_TOP, END = TOP + DEC_ROWS * DEC_PITCH };

// Cut between two words where it does not fit, as the computer cuts it: the last one that has room, and what stands behind it no more.
static void fit_words(char *out, size_t cap, const char *t, const ht_pro_font_t *face, int w)
{
    ph_fit(out, cap, t, face, w);
    if (!strcmp(out, t)) return;
    size_t n = strlen(out) - strlen("\xe2\x80\xa6");
    if (t[n] != ' ') while (n && out[n - 1] != ' ') n--;
    while (n && strchr(" ,;:-", out[n - 1])) n--;
    if (n) strcpy(out + n, "\xe2\x80\xa6");   // one long word is cut where it ends
}

static void row(pod_out_frame_t *f, const decision_t *d, const char *ago, bool green, bool lit, bool there, bool advice, int x, int y)
{
    static const char DOT[] = " \xc2\xb7 ";
    ht_scene_t *s = f->scene;
    const unsigned rim = green ? 0x7DE6B0 : 0x88E7FF, fill = green ? 0x12332A : lit ? 0x19313F : there ? 0x101926 : 0x10121C;
    const int border = green || lit ? 3 : 0, left = x + PAD, w = WIDTH - 2 * PAD, logo = pod_logo_find(d->engine, LOGO) ? LOGO + 12 : 0;
    if (border) ht_pro_rect_aa(s, x, y, WIDTH, HEIGHT, 28, ht_rgb(rim));
    ht_pro_rect_aa(s, x + border, y + border, WIDTH - 2 * border, HEIGHT - 2 * border, 28 - border, ht_rgb(fill));
    const bool pick = d->pick[0] && there && advice && !green;
    // Whose it is and how long ago. An urgent one has its time before the name (chief.list): that stands for how long ago, in amber.
    const unsigned grey = green ? rim : there ? 0x8794A4 : 0x55606C;
    const char *dot = d->urgent ? strstr(d->agent, DOT) : NULL, *whose = dot ? dot + strlen(DOT) : d->agent;
    char when[DEC_TEXT_MAX], line[DEC_TEXT_MAX + 32];
    if (dot) snprintf(when, sizeof when, "%.*s", (int)(dot - d->agent), d->agent);
    else snprintf(when, sizeof when, "%s", ago);
    const char *between = whose[0] && when[0] ? DOT : "";
    const int behind = ht_pro_width(&ph_rg_24, between) + ht_pro_width(&ph_rg_24, when), cy = y + (pick ? 43 : 64);
    if (logo) pod_logo_draw_faded(s, left, cy - LOGO / 2, LOGO, d->engine, there ? 255 : 110);
    ph_fit(line, DEC_TEXT_MAX + 4, whose, &ph_rg_24, w - logo - behind);
    strcat(line, between);
    if (dot) ph_text(s, left + logo + ht_pro_width(&ph_rg_24, line), cy, w, &ph_rg_24, there && !green ? PH_NOTICE1 : grey, when);
    else strcat(line, when);
    if (line[0]) ph_text(s, left + logo, cy, w + 2, &ph_rg_24, grey, line);
    const ht_pro_font_t *face = ht_pro_width(&ph_sb_40, d->topic) <= w ? &ph_sb_40 : &ph_sb_34;
    ph_fit(line, sizeof line, d->topic, face, w);
    ph_text(s, left, cy + 46, w + 2, face, there ? 0xF2F7FF : 0x7C8794, line);
    if (!pick) return;
    char theirs[DEC_PICK_MAX + 4];
    fit_words(theirs, sizeof theirs, d->pick, &ph_rg_30, w);
    ph_text(s, left, cy + 93, w + 2, &ph_rg_30, 0x8FD9EE, theirs);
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
    const struct pod_chief *c = &m->chief;
    const int no = c->refused_at ? ph_no(now - c->refused_at) * 3 / 4 : 0;   // within the glass
    const bool advice = l->mode == DEC_MODE_ADVICE || l->mode == DEC_MODE_AUTO;   // in Ask nobody is told what they would choose
    for (int i = 0; i < l->rows; i++) {
        const decision_row_t *r = &l->row[i];
        const int y = TOP + decisions_y(l, i, now), seen = TOP + decisions_y(l, i, now - DEC_SEEN_MS);
        char since[8];
        ago(since, &m->wall, &r->d, now);
        if (y > TOP - DEC_PITCH && y < END) row(f, &r->d, since, r->green_ms, !strcmp(r->d.id, l->lit), c->ready, advice, LEFT + (no && !strcmp(r->d.id, c->refused) ? no : 0), y);
        const int from = seen < TOP ? TOP : seen, to = seen + HEIGHT < END ? seen + HEIGHT : END;   // what of it is in sight
        if (!r->green_ms && to - from > HEIGHT / 3) pod_hit_add_id(f, LEFT, from, WIDTH, to - from, POD_A_DECISION, i, r->d.id);
    }
    ht_pro_rect(s, 0, END, POD_W, POD_W - END, 0, s->background);
    const int below = (decisions_max(l) - l->offset + DEC_PITCH / 2) / DEC_PITCH;
    if (below) {
        char more[24];
        snprintf(more, sizeof more, "%d more", below);
        middle(s, END + 24, &ph_sb_26, 0xA3B0C2, more);
    }
    if (!l->rows && l->known && c->ready) {   // a dark glass does not say that all is done
        middle(s, 346, &ph_sb_40, PH_ROOM_INK, "Well done");
        middle(s, 398, &ph_sb_26, PH_MUTED, "No outstanding decisions");
    }
    ht_pro_rect(s, 0, 0, POD_W, TOP, 0, s->background);
    ph_text(s, LEFT + PAD, 42, WIDTH - 2 * PAD, &ph_sb_34, PH_ROOM_INK, "Decisions");
    static const char *const MODE[] = {[DEC_MODE_NONE] = "", [DEC_MODE_ADVICE] = "Advice", [DEC_MODE_AUTO] = "Auto", [DEC_MODE_ASK] = "Ask"};
    if (l->mode == DEC_MODE_NONE) return;
    // In Auto he acts by himself, in the blue that says he is at it. A tap anywhere in that corner goes to the next.
    const int wide = ht_pro_width(&ph_sb_34, MODE[l->mode]), at = LEFT + WIDTH - PAD - wide + (strcmp(c->refused, "mode") ? 0 : no);
    ph_text(s, at, 42, wide + 2, &ph_sb_34, !c->ready ? 0x55606C : l->mode == DEC_MODE_AUTO ? 0x88E7FF : PH_MUTED, MODE[l->mode]);
    pod_hit_add(f, POD_W / 2, 0, POD_W - POD_W / 2, TOP, POD_A_MODE, l->mode);
}
