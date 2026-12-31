// The decisions that wait, three large cards to read at arm's length and hit with a thumb. On each its icon, one of four, and beside
// that from the top: whose it is and how long ago it opened, small; its topic, large, on two lines where one does not hold it; "Advice:" and what they would choose, on two lines too. Nothing ends in dots. At the top right one word: what Chief does with them. Amber is the time
// of an urgent one; the one that is talked about is lit in the light's own blue; a decided one turns green and goes. While Chief is gone
// they are grey: they wait, and nobody can talk about them.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/home/ph_icons.h"
#include "pod/pod_draw.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

enum { LEFT = 24, WIDTH = 672, HEIGHT = DEC_PITCH - 12, PAD = 30, ICON = 72, TOP = DEC_TOP, END = TOP + DEC_ROWS * DEC_PITCH, SOFT = 20 };
static const char ADVICE[] = "Advice: ";   // the colour alone does not say what that line is (owner, 2026-12-31)
enum { WORDS_MAX = sizeof ADVICE - 1 + DEC_PICK_MAX };

static bool sign(char c) { return c && strchr(" -./_", c); }
static bool breaks(const char *t, size_t i) { return !t[i] || t[i] == ' ' || (sign(t[i - 1]) && !sign(t[i])); }   // a line may end before i

static int wide(const ht_pro_font_t *face, const char *t, size_t n)
{
    char line[WORDS_MAX];
    memcpy(line, t, n);
    line[n] = 0;
    return ht_pro_width(face, line);
}

// As many whole words of it as have room; where that is less than half of the room, as many letters: "shop-4f2a91c7" is no "shop". No dots (owner, 2026-12-30). Returns where the rest begins.
size_t ph_fit_words(char *out, const char *t, const ht_pro_font_t *face, int w)
{
    size_t best = 0, all = strlen(t);
    for (size_t i = 1; i <= all; i++) if (breaks(t, i) && wide(face, t, i) <= w) best = i;
    if (best < all && wide(face, t, best) < w / 2) for (const char *p = t; *p;) {
        (void)ht_utf8_next(&p);
        if (wide(face, t, (size_t)(p - t)) > w) break;
        best = (size_t)(p - t);
    }
    size_t n = best, next = best;
    while (t[next] == ' ') next++;
    if (next < all) while (n && strchr(" ,;:-./_", t[n - 1])) n--;   // nothing hangs at the cut
    memcpy(out, t, n);
    out[n] = 0;
    return next;
}

// In two lines, the longer one as short as can be; what two do not hold ends with its last whole word.
void ph_two_lines(char *up, char *low, const char *t, const ht_pro_font_t *face, int w)
{
    const size_t all = strlen(t);
    size_t best = 0, from = 0;
    int least = w + 1;
    for (size_t i = 1; i < all; i++) {
        if (!breaks(t, i)) continue;
        const size_t next = i + (t[i] == ' ');
        const int a = wide(face, t, i), b = wide(face, t + next, all - next), longer = a > b ? a : b;
        if (longer < least) { least = longer; best = i; from = next; }
    }
    if (best) {
        memcpy(up, t, best);
        up[best] = 0;
        strcpy(low, t + from);
    } else ph_fit_words(low, t + ph_fit_words(up, t, face, w), face, w);
}

void ph_plain(char *t) { for (; *t; t++) if (*t == '\n' || *t == '\r' || *t == '\t') *t = ' '; }

// The run's ink where its mask says.
static void icon_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
    for (int y = r->y < clip.y ? clip.y : r->y; y < r->y + r->pro_height && y < clip.y + clip.h; y++) {
        for (int x = r->x < clip.x ? clip.x : r->x; x < r->x + r->w && x < clip.x + clip.w; x++) {
            const unsigned a = r->bitmap.alpha[(y - r->y) * r->w + x - r->x];
            uint16_t *px = &out[(y - clip.y) * clip.w + x - clip.x];
            if (a) *px = ht_pro_over(r->fg, *px, a);
        }
    }
}
static void draw_icon(ht_scene_t *s, dec_icon_t icon, int x, int cy, unsigned ink)
{
    static const pod_own_t MASK = {icon_raster};
    ht_run_t *r = pod_own(s, x - PH_ICON_LEFT, cy - PH_ICON / 2, PH_ICON, PH_ICON, &MASK);
    if (!r) return;
    r->bitmap.alpha = ph_icon[icon];
    r->fg = ht_rgb(ink);
}

static void row(pod_out_frame_t *f, const decision_t *told, const char *ago, bool green, bool lit, bool there, bool advice, int x, int y)
{
    static const char DOT[] = " \xc2\xb7 ";
    ht_scene_t *s = f->scene;
    decision_t own = *told;
    const decision_t *const d = &own;
    ph_plain(own.topic);
    ph_plain(own.agent);
    ph_plain(own.pick);
    const unsigned rim = green ? 0x7DE6B0 : 0x88E7FF, fill = green ? 0x12332A : lit ? 0x19313F : there ? 0x101926 : 0x10121C;
    const int border = green || lit ? 3 : 0, left = x + PAD + ICON, w = WIDTH - 2 * PAD - ICON;
    if (border) ht_pro_rect_aa(s, x, y, WIDTH, HEIGHT, 28, ht_rgb(rim));
    ht_pro_rect_aa(s, x + border, y + border, WIDTH - 2 * border, HEIGHT - 2 * border, 28 - border, ht_rgb(fill));
    const bool pick = d->pick[0] && there && advice && !green;
    const ht_pro_font_t *face = ht_pro_width(&ph_sb_40, d->topic) <= w ? &ph_sb_40 : &ph_sb_34;
    char when[DEC_TEXT_MAX], line[WORDS_MAX], low[WORDS_MAX], theirs[WORDS_MAX];
    snprintf(theirs, sizeof theirs, "%s%s", ADVICE, d->pick);
    const bool two = ht_pro_width(face, d->topic) > w, more = pick && !two && ht_pro_width(&ph_rg_30, theirs) > w;
    // Whose it is and how long ago. An urgent one has its time before the name (chief.list): that stands for how long ago, in amber.
    const unsigned grey = green ? rim : there ? 0x8794A4 : 0x55606C;
    const char *dot = d->urgent ? strstr(d->agent, DOT) : NULL, *whose = dot ? dot + strlen(DOT) : d->agent;
    if (dot) snprintf(when, sizeof when, "%.*s", (int)(dot - d->agent), d->agent);
    else snprintf(when, sizeof when, "%s", ago);
    const char *between = whose[0] && when[0] ? DOT : "";
    const int behind = ht_pro_width(&ph_rg_24, between) + ht_pro_width(&ph_rg_24, when), cy = y + (more ? 28 : two ? pick ? 32 : 47 : pick ? 43 : 64);
    (void)ph_fit_words(line, whose, &ph_rg_24, w - behind);
    strcat(line, between);
    if (dot) ph_text(s, left + ht_pro_width(&ph_rg_24, line), cy, w, &ph_rg_24, there && !green ? PH_NOTICE1 : grey, when);
    else strcat(line, when);
    if (line[0]) ph_text(s, left, cy, w + 2, &ph_rg_24, grey, line);
    const unsigned ink = there ? 0xF2F7FF : 0x7C8794;
    draw_icon(s, d->icon, x + PAD, y + HEIGHT / 2, green ? rim : there ? 0xC9D6E8 : ink);
    if (two) {
        ph_two_lines(line, low, d->topic, &ph_sb_32, w);
        ph_text(s, left, cy + 40, w + 2, &ph_sb_32, ink, line);
        ph_text(s, left, cy + 76, w + 2, &ph_sb_32, ink, low);
    } else ph_text(s, left, cy + (more ? 43 : 46), w + 2, face, ink, d->topic);
    if (!pick) return;
    enum { BLUE = 0x8FD9EE };
    if (more) {
        ph_two_lines(line, low, theirs, &ph_rg_30, w);
        ph_text(s, left, cy + 121, w + 2, &ph_rg_30, BLUE, low);
    } else (void)ph_fit_words(line, theirs, &ph_rg_30, w);
    ph_text(s, left, cy + (more ? 86 : two ? 118 : 93), w + 2, &ph_rg_30, BLUE, line);
}

// "9m", "1h", "2d"; nothing while the Pro knows no time.
void ph_ago(char out[8], const pod_wall_t *wall, const decision_t *d, uint32_t now)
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
    int over = 0, under = 0;   // how much of a card is behind the title, and behind the line below
    for (int i = 0; i < l->rows; i++) {
        const decision_row_t *r = &l->row[i];
        const int y = TOP + decisions_y(l, i, now), seen = TOP + decisions_y(l, i, now - DEC_SEEN_MS);
        if (y < TOP && y + HEIGHT > TOP) over = TOP - y;
        if (y < END && y + HEIGHT > END) under = y + HEIGHT - END;
        char since[8];
        ph_ago(since, &m->wall, &r->d, now);
        if (y > TOP - DEC_PITCH && y < END) row(f, &r->d, since, r->green_ms, !strcmp(r->d.id, l->lit), c->ready, advice, LEFT + (no && !strcmp(r->d.id, c->refused) ? no : 0), y);
        const int from = seen < TOP ? TOP : seen, to = seen + HEIGHT < END ? seen + HEIGHT : END;   // what of it is in sight
        if (!r->green_ms && to - from > HEIGHT / 3) pod_hit_add_id(f, LEFT, from, WIDTH, to - from, POD_A_DECISION, i, r->d.id);
    }
    // A card goes into the dark there, and is not cut. As it stands whole there is nothing over it.
    pod_fade(s, 0, TOP, POD_W, over < SOFT ? over : SOFT, true, s->background);
    pod_fade(s, 0, END - (under < SOFT ? under : SOFT), POD_W, under < SOFT ? under : SOFT, false, s->background);
    ht_pro_rect(s, 0, END, POD_W, POD_W - END, 0, s->background);
    const int below = (decisions_max(l) - l->offset + DEC_PITCH / 2) / DEC_PITCH;
    if (below) {
        char more[24];
        snprintf(more, sizeof more, "%d more", below);
        middle(s, END + 24, &ph_sb_26, c->ready ? 0xA3B0C2 : 0x55606C, more);
    }
    if (!l->rows && l->known && c->ready) {   // a dark glass does not say that all is done
        middle(s, 332, &ph_sb_40, PH_ROOM_INK, "Well done");
        middle(s, 384, &ph_sb_26, PH_MUTED, "No outstanding decisions");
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
