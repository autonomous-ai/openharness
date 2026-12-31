// The decisions that wait, one at a time, each the whole glass: a stroke up or down is the next. In its middle, from the top: the logo of its agent's
// engine, whose it is and how long ago it opened, small; its topic, large; what they would choose. Over it the title, under it what Chief does with them,
// and at the right a dot for each. What the inks mean, what is a tap and what a list that changes does are the Pro's (ph_decisions.c, decisions.c).
#include <stdio.h>
#include <string.h>

#include "chief_views.h"
#include "pod/pod_draw.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

// The round leaves a line 350 px at the top and the bottom of the highest card there can be, 294 px, and 374 where nothing is so long.
enum { MIDDLE = POD_W / 2, WIDE = 374, LONG = 350, LINES = 4, LOGO = 34, TOP = 70, END = 396, SOFT = 20 };

typedef struct { const ht_pro_font_t *face; int step, count; char line[LINES][DEC_PICK_MAX]; } lines_t;

// As many whole words on each line as have room. What the last one has no room for is left out, without dots. Returns what is left of it.
static const char *fill(lines_t *l, const char *t, int w, int most)
{
    for (l->count = 0; *t && l->count < most; l->count++) {
        char *to = l->line[l->count];
        size_t n = ph_fit_words(to, t, l->face, w);
        const char *const rest = t + n;
        if (l->count + 1 < most) {   // it goes on below, so a comma or a slash at its end stays
            while (n && t[n - 1] == ' ') n--;
            memcpy(to, t, n);
            to[n] = 0;
        }
        t = rest;
    }
    return t;
}

// Large on one line or on two of about one length, else small on up to `most`.
static void lay(lines_t *l, const char *t, const ht_pro_font_t *large, int large_step, const ht_pro_font_t *small, int small_step, int most)
{
    l->face = large;
    l->step = large_step;
    if (!*fill(l, t, WIDE, 2)) {
        if (l->count == 2) ph_two_lines(l->line[0], l->line[1], t, large, WIDE);
        return;
    }
    l->face = small;
    l->step = small_step;
    if (*fill(l, t, LONG, most)) return;
    enum { ROOM = 40 };
    const int even = ht_pro_width(small, t) / l->count + ROOM, count = l->count;   // of about one length too, so no word stands alone on the last
    if (even < LONG && *fill(l, t, even, count)) fill(l, t, LONG, most);
}

static int draw(ht_scene_t *s, const lines_t *l, int x, int y, unsigned ink)   // from y down; returns where it ends
{
    for (int i = 0; i < l->count; i++, y += l->step) chief_middle(s, x, y + l->step / 2, l->face, ink, l->line[i]);
    return y;
}

// Whose it is and how long ago. An urgent one has its time before the name (chief.list): that stands for how long ago, in amber.
static void whose(ht_scene_t *s, const decision_t *d, const char *ago, unsigned ink, bool amber, bool there, int x, int cy)
{
    static const char DOT[] = " \xc2\xb7 ";
    const char *dot = d->urgent ? strstr(d->agent, DOT) : NULL, *name = dot ? dot + strlen(DOT) : d->agent;
    char when[DEC_TEXT_MAX], line[DEC_TEXT_MAX + sizeof DOT];
    if (dot) snprintf(when, sizeof when, "%.*s", (int)(dot - d->agent), d->agent);
    else snprintf(when, sizeof when, "%s", ago);
    const char *between = name[0] && when[0] ? DOT : "";
    const int logo = pod_logo_find(d->engine, LOGO) ? LOGO + 10 : 0, behind = ht_pro_width(&ph_rg_24, when);
    (void)ph_fit_words(line, name, &ph_rg_24, LONG - logo - behind - ht_pro_width(&ph_rg_24, between));
    strcat(line, between);
    const int before = ht_pro_width(&ph_rg_24, line), left = x - (logo + before + behind) / 2;
    if (logo) pod_logo_draw_faded(s, left, cy - LOGO / 2, LOGO, d->engine, there ? 255 : 110);
    if (line[0]) ph_text(s, left + logo, cy, before + 2, &ph_rg_24, ink, line);
    if (when[0]) ph_text(s, left + logo + before, cy, behind + 2, &ph_rg_24, amber ? PH_NOTICE1 : ink, when);
}

static void card(ht_scene_t *s, const decision_t *told, const char *ago, bool green, bool lit, bool there, bool advice, int x, int y)
{
    enum { OVER = 12, APART = 14, DONE = 0x7DE6B0 };
    decision_t d = *told;
    ph_plain(d.topic);
    ph_plain(d.agent);
    ph_plain(d.pick);
    const bool pick = d.pick[0] && there && advice;
    lines_t topic, theirs = {0};
    lay(&topic, d.topic, &ph_sb_40, 46, &ph_sb_32, 38, 3);
    if (pick) lay(&theirs, d.pick, &ph_rg_30, 36, &ph_rg_24, 30, LINES);
    y += (POD_W - LOGO - OVER - topic.count * topic.step - (pick ? APART + theirs.count * theirs.step : 0)) / 2;
    whose(s, &d, ago, green ? DONE : there ? PH_MUTED : 0x55606C, d.urgent && there && !green, there, x, y + LOGO / 2);
    y = draw(s, &topic, x, y + LOGO + OVER, green ? DONE : !there ? 0x7C8794 : lit ? PH_LIGHT_INK : PH_ROOM_INK);
    if (!green) draw(s, &theirs, x, y + APART, 0x8FD9EE);   // they may have settled it otherwise. Its place stays, so the topic does not jump
}

void chief_decisions(pod_out_frame_t *f, const pod_model_t *m, uint32_t now)
{
    ht_scene_t *s = f->scene;
    const decisions_t *l = &m->decisions;
    const struct pod_chief *c = &m->chief;
    const int no = c->refused_at ? ph_no(now - c->refused_at) * 3 / 4 : 0;
    const bool advice = l->mode == DEC_MODE_ADVICE || l->mode == DEC_MODE_AUTO;   // in Ask nobody is told what they would choose
    int moved = 0;
    for (int i = 0; i < l->rows; i++) {
        const decision_row_t *r = &l->row[i];
        const int y = decisions_y(l, i, now), seen = decisions_y(l, i, now - DEC_SEEN_MS);
        if (y > -POD_W && y < POD_W) {
            char since[8];
            ph_ago(since, &m->wall, &r->d, now);
            card(s, &r->d, since, r->green_ms, !strcmp(r->d.id, l->lit), c->ready, advice, MIDDLE + (strcmp(r->d.id, c->refused) ? 0 : no), y);
            if (y) moved = y < 0 ? -y : y;
        }
        const int from = seen < 0 ? 0 : seen, to = seen < 0 ? seen + POD_W : POD_W;   // what of it is in sight
        if (!r->green_ms && to - from > POD_W / 3) pod_hit_add_id(f, 0, from, POD_W, to - from, POD_A_DECISION, i, r->d.id);
    }
    // Under a stroke a card goes into the dark before the title and the mode. As it stands there is nothing over it.
    const int soft = moved < SOFT ? moved : SOFT;
    pod_fade(s, 0, TOP, POD_W, soft, true, s->background);
    pod_fade(s, 0, END - soft, POD_W, soft, false, s->background);
    ht_pro_rect(s, 0, 0, POD_W, TOP, 0, s->background);
    ht_pro_rect(s, 0, END, POD_W, POD_W - END, 0, s->background);
    if (!l->rows && l->known && c->ready) {   // a dark glass does not say that all is done
        chief_middle(s, MIDDLE, 215, &ph_sb_40, PH_ROOM_INK, "Well done");
        chief_middle(s, MIDDLE, 261, &ph_rg_24, PH_MUTED, "No outstanding decisions");
    }
    chief_dots(s, l->rows, (l->offset + DEC_PITCH / 2) / DEC_PITCH, c->ready, CHIEF_DOTS, 0);
    chief_middle(s, MIDDLE, 49, &ph_sb_24, PH_ROOM_INK, "Decisions");
    static const char *const MODE[] = {[DEC_MODE_NONE] = "", [DEC_MODE_ADVICE] = "Advice", [DEC_MODE_AUTO] = "Auto", [DEC_MODE_ASK] = "Ask"};
    if (l->mode == DEC_MODE_NONE) return;
    // In Auto he acts by himself, in the blue that says he is at it. A tap anywhere down there goes to the next.
    chief_middle(s, MIDDLE + (strcmp(c->refused, "mode") ? 0 : no), 418, &ph_sb_24, !c->ready ? 0x55606C : l->mode == DEC_MODE_AUTO ? PH_LIGHT_INK : PH_MUTED, MODE[l->mode]);
    pod_hit_add(f, MIDDLE - 120, END, 240, POD_W - END, POD_A_MODE, l->mode);
}
