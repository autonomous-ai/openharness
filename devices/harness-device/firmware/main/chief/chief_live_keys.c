// The agents of an app round it, six a page: a stroke up or down is the next page. Each is a key as on the Pro, black, or green with news, and the one that
// records or plays has its pet or the ring (ph_overview.c). A page further, their news is the green of its dot.
#include <math.h>
#include <string.h>

#include "chief_live.h"
#include "chief_views.h"
#include "pod/pod_key.h"

enum { MIDDLE = POD_W / 2, AROUND = 151, PAGE = POD_LIVE_COLS, EDGE = POD_KEY_H / 2 };   // AROUND: six keys of 150 touch neither each other nor the edge

// The middle of key `i` of the `n` on a page at rest. paged: the app has more pages than one, and their dots stand at the right.
static void place(int n, bool paged, int i, int *x, int *y)
{
    // From the top, clockwise. Four and five would have a key where the dots are: they are turned until the dots stand between two.
    const float turn = 6.2831853f, from = paged && n == 4 ? -turn / 8 : paged && n == 5 ? -turn * .3f : -turn / 4;
    const float at = from + turn * (float)i / (float)n;
    *x = MIDDLE + (int)lroundf(AROUND * cosf(at));
    *y = MIDDLE + (int)lroundf(AROUND * sinf(at));
}

static void hit(pod_out_frame_t *f, const pod_model_t *m, const pod_agent_t *a, int x, int y)
{
    enum { TO_NEXT = 65, OUT = POD_KEY_W / 2, HIGH = POD_KEY_H };   // two that stand side by side are 131 apart: no finger means both
    const int left = x - (x < MIDDLE ? OUT : TO_NEXT), right = x + (x > MIDDLE ? OUT : TO_NEXT);
    pod_hit_add_id(f, left, y - HIGH / 2, right - left, HIGH, POD_A_FOLLOW, (int)(a - m->agents), a->id);
}

typedef struct { int offset, scroll; } rests_t;   // where the list rests, and where it is drawn: it may be past an end, by a little
static rests_t rests(const pod_nav_t *nav, int n)
{
    const int limit = pod_live_max(n), offset = nav->app[0] ? nav->app_y : nav->live_y, at = offset > limit ? limit : offset;
    return (rests_t){at, at + nav->away};
}

static void stands(int n, int i, int scroll, int *x, int *y)   // where key `i` of all `n` is, on whatever page
{
    const int page = i / PAGE, of = n - page * PAGE < PAGE ? n - page * PAGE : PAGE;
    place(of, n > PAGE, i % PAGE, x, y);
    *y += page * POD_LIVE_STEP - scroll;
}

int chief_live_seen(const pod_nav_t *nav, const pod_model_t *m, uint32_t now, chief_live_key_t out[CHIEF_LIVE_SEEN])
{
    const pod_agent_t *list[POD_AGENTS_MAX];
    const int n = pod_members(nav, m, list), scroll = rests(nav, n).scroll;
    int count = 0;
    const uint32_t since = now - nav->slides_at;
    bool slides = nav->slides_at && since < POD_SLIDE_MS && scroll % POD_LIVE_STEP == 0;
    const float t = (float)since / POD_SLIDE_MS, part = t * t * (3 - 2 * t);
    int pass = 0;
    for (int i = 0; i < n && slides; i++) {   // each straight to its new place, from another page too
        const int was = list[i]->live_was && list[i]->live_was <= n ? list[i]->live_was - 1 : i;   // some may have left since, and their places with them
        int x0, y0, x1, y1;
        stands(n, was, scroll, &x0, &y0);
        stands(n, i, scroll, &x1, &y1);
        if ((y0 <= -EDGE && y1 <= -EDGE) || (y0 >= HT_HEIGHT + EDGE && y1 >= HT_HEIGHT + EDGE)) continue;
        if (++pass > CHIEF_LIVE_SEEN) slides = false;   // more come by than can be drawn: they stand at their new places in one picture
        const int x = x0 + (int)lroundf((float)(x1 - x0) * part), y = y0 + (int)lroundf((float)(y1 - y0) * part);
        if (slides && y > -EDGE && y < HT_HEIGHT + EDGE) out[count++] = (chief_live_key_t){list[i], x, y, was == i ? 0 : was < i ? 1 : 2};
    }
    if (slides) return count;
    count = 0;
    const int first = scroll < 0 ? 0 : scroll / POD_LIVE_STEP * PAGE, end = (scroll + 2 * POD_LIVE_STEP - 1) / POD_LIVE_STEP * PAGE;   // of the one page, or of the two that are seen under a stroke
    for (int i = first; i < n && i < end; i++) {
        chief_live_key_t *k = &out[count++];
        *k = (chief_live_key_t){.a = list[i]};
        stands(n, i, scroll, &k->x, &k->y);
    }
    return count;
}

void chief_live_keys(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, uint32_t now)
{
    if (!pod_key_ready()) return;   // the first moment after Chief came: chief_face.c draws anew once they are
    const pod_agent_t *list[POD_AGENTS_MAX];
    chief_live_key_t seen[CHIEF_LIVE_SEEN];
    const int n = pod_members(nav, m, list), pages = (n + PAGE - 1) / PAGE, count = chief_live_seen(nav, m, now, seen);
    const rests_t at = rests(nav, n);
    for (size_t k = 0; k < sizeof f->keys / sizeof f->keys[0]; k++) {
        bool there = false;
        for (int i = 0; i < count; i++) there |= !strcmp(f->keys[k].id, seen[i].a->id);
        if (!there) f->keys[k].id[0] = 0;
    }
    int order[CHIEF_LIVE_SEEN];   // who comes up lies over the others; and the upper ones first: a key's shadow falls on what was drawn before it
    for (int i = 0; i < count; i++) {
        int to = i;
        for (; to; to--) {
            const chief_live_key_t *before = &seen[order[to - 1]];
            if (before->way < seen[i].way || (before->way == seen[i].way && before->y <= seen[i].y)) break;
            order[to] = order[to - 1];
        }
        order[to] = i;
    }
    pod_key_plate(f->scene, 0, POD_W, 0);
    ph_pet_at_t pets[2] = {{0}};   // who listens, and who sends
    for (int i = 0; i < count; i++) {
        const chief_live_key_t *k = &seen[order[i]];
        ph_live_key(f, m, k->a, k->x - POD_KEY_W / 2, k->y - POD_KEY_H / 2, k->way != 0, now, pets);
    }
    if (at.offset % POD_LIVE_STEP == 0 && nav->away <= POD_NEARLY && nav->away >= -POD_NEARLY) {
        const int first = at.offset / POD_LIVE_STEP * PAGE;
        for (int i = first; i < n && i < first + PAGE; i++) {
            int x, y;
            stands(n, i, at.offset, &x, &y);
            hit(f, m, list[i], x, y);
        }
    }
    ph_live_pets(f->scene, m, pets, now);
    uint32_t news = 0;   // a bit for each page
    for (int i = 0; i < n; i++) if (pod_is_green(m, list[i])) news |= 1u << i / PAGE;
    const int near = (at.scroll + POD_LIVE_STEP / 2) / POD_LIVE_STEP, page = near < pages ? near : pages - 1;
    if (pages) chief_dots(f->scene, pages, page, m->linked, CHIEF_DOTS_LIVE, news & ~(1u << page));   // what is green on this one they see
}
