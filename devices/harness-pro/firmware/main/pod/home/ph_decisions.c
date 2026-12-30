// The decisions that wait, to read at arm's length and hit with a thumb: a topic large, small under it whose it is and what they would
// choose, and at the right how long ago it opened. At the top right one word: what Chief does with them. Amber is urgent; the one that is
// talked about is lit in the light's own blue; a decided one turns green and goes. While Chief is gone they are grey: they wait, and
// nobody can talk about them.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

enum { LEFT = 24, WIDTH = 672, HEIGHT = DEC_PITCH - 12, PAD = 30, TOP = DEC_TOP, END = TOP + DEC_ROWS * DEC_PITCH, SOFT = 20 };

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
    ht_scene_t *s = f->scene;
    const bool urgent = d->urgent && there;
    const unsigned rim = green ? 0x7DE6B0 : lit ? 0x88E7FF : urgent ? PH_NOTICE1 : 0x141E2C;
    const unsigned fill = green ? 0x12332A : lit ? 0x19313F : urgent ? 0x312010 : there ? 0x101926 : 0x10141C;
    const int border = green || lit || urgent ? 3 : 1;
    ht_pro_rect_aa(s, x, y, WIDTH, HEIGHT, 28, ht_rgb(rim));
    ht_pro_rect_aa(s, x + border, y + border, WIDTH - 2 * border, HEIGHT - 2 * border, 28 - border, ht_rgb(fill));
    char line[DEC_TEXT_MAX + 4];
    const int at = x + WIDTH - PAD - ht_pro_width(&ph_sb_26, ago), w = at - (ago[0] ? 24 : 0) - (x + PAD);
    const ht_pro_font_t *face = ht_pro_width(&ph_sb_40, d->topic) <= w ? &ph_sb_40 : &ph_sb_34;
    ph_fit(line, sizeof line, d->topic, face, w);
    ph_text(s, x + PAD, y + 38, w + 2, face, there ? 0xF2F7FF : 0x7C8794, line);
    // Whose it is, and behind that what they would choose. Of a long name half the line is left for it.
    const bool pick = d->pick[0] && there && advice && !green;
    ph_fit(line, sizeof line, d->agent, &ph_sb_26, pick ? w / 2 : w);
    ph_text(s, x + PAD, y + 81, w + 2, &ph_sb_26, green || urgent || (lit && !pick) ? rim : there ? PH_MUTED : 0x55606C, line);
    if (pick) {
        char theirs[DEC_PICK_MAX + 4];
        const int from = ht_pro_width(&ph_sb_26, line) + 26;
        fit_words(theirs, sizeof theirs, d->pick, &ph_sb_26, w - from);
        ph_text(s, x + PAD + from, y + 81, w - from + 2, &ph_sb_26, 0x88E7FF, theirs);
    }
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
    const bool advice = l->mode == DEC_MODE_ADVICE || l->mode == DEC_MODE_AUTO;   // in Ask nobody is told what they would choose
    const int end = left <= 0 ? POD_W : left >= DEC_PITCH ? END - DEC_PITCH : END - left;
    int over = 0, under = 0;   // how much of a row is behind the title, and behind the line below
    for (int i = 0; i < l->rows; i++) {
        const decision_row_t *r = &l->row[i];
        const int y = TOP + decisions_y(l, i, now), seen = TOP + decisions_y(l, i, now - DEC_SEEN_MS);
        if (y < TOP && y + HEIGHT > TOP) over = TOP - y;
        if (y < end && y + HEIGHT > end) under = y + HEIGHT - end;
        char since[8];
        ago(since, &m->wall, &r->d, now);
        if (y > TOP - DEC_PITCH && y < end) row(f, &r->d, since, r->green_ms, !strcmp(r->d.id, l->lit), c->ready, advice, LEFT + (no && !strcmp(r->d.id, c->refused) ? no : 0), y);
        const int from = seen < TOP ? TOP : seen, to = seen + HEIGHT < end ? seen + HEIGHT : end;   // what of it is in sight
        if (!r->green_ms && to - from > HEIGHT / 3) pod_hit_add_id(f, LEFT, from, WIDTH, to - from, POD_A_DECISION, i, r->d.id);
    }
    // A row goes into the dark there, and is not cut. As it stands whole there is nothing over it.
    pod_fade(s, 0, TOP, POD_W, over < SOFT ? over : SOFT, true, s->background);
    if (left > 0) pod_fade(s, 0, end - (under < SOFT ? under : SOFT), POD_W, under < SOFT ? under : SOFT, false, s->background);
    if (left > 0) {
        char more[24];
        snprintf(more, sizeof more, "%d more", (left + DEC_PITCH / 2) / DEC_PITCH + 1);
        ht_pro_rect(s, 0, end, POD_W, POD_W - end, 0, s->background);
        middle(s, end + 58, &ph_sb_26, c->ready ? PH_MUTED : 0x55606C, more);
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
