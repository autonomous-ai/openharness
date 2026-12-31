// The agents of an app round it, six a page: a stroke up or down is the next page. Each is a key as on the Pro, black, or green with news, and the one that
// records or plays has its pet or the ring (ph_overview.c). A page further, their news is the green of its dot.
#include <math.h>
#include <string.h>

#include "chief_live.h"
#include "chief_views.h"
#include "pod/pod_key.h"

enum { MIDDLE = POD_W / 2, AROUND = 151, PAGE = POD_LIVE_COLS };   // AROUND: six keys of 150 touch neither each other nor the edge

void chief_live_place(int n, bool paged, int i, int *x, int *y)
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

void chief_live_keys(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, uint32_t now)
{
    if (!pod_key_ready()) {   // the first moment after Chief came
        f->moves = true;
        return;
    }
    const pod_agent_t *list[POD_AGENTS_MAX];
    const int n = pod_members(nav, m, list), pages = (n + PAGE - 1) / PAGE, limit = pod_live_max(n), offset = nav->app[0] ? nav->app_y : nav->live_y;
    const int rests = offset > limit ? limit : offset, scroll = rests + nav->away;   // it may be past an end, by a little
    const int first = scroll < 0 ? 0 : scroll / POD_LIVE_STEP, last = (scroll + POD_LIVE_STEP - 1) / POD_LIVE_STEP;
    const int begin = first * PAGE, end = (last + 1) * PAGE < n ? (last + 1) * PAGE : n;
    for (size_t k = 0; k < sizeof f->keys / sizeof f->keys[0]; k++) {
        bool there = false;
        for (int i = begin; i < end; i++) there |= !strcmp(f->keys[k].id, list[i]->id);
        if (!there) f->keys[k].id[0] = 0;
    }
    pod_key_plate(f->scene, 0, POD_W, 0);
    const bool still = rests % POD_LIVE_STEP == 0 && nav->away <= POD_NEARLY && nav->away >= -POD_NEARLY;
    ph_pet_at_t pets[2] = {{0}};   // who listens, and who sends
    for (int p = first; p <= last && p < pages; p++) {
        const int of = n - p * PAGE < PAGE ? n - p * PAGE : PAGE, top = p * POD_LIVE_STEP - scroll;
        int x[PAGE], y[PAGE], order[PAGE];
        for (int i = 0; i < of; i++) {   // the upper ones first: a key's shadow falls on what was drawn before it
            chief_live_place(of, pages > 1, i, &x[i], &y[i]);
            int at = i;
            for (; at && y[order[at - 1]] > y[i]; at--) order[at] = order[at - 1];
            order[at] = i;
        }
        for (int k = 0; k < of; k++) {
            const int i = order[k];
            const pod_agent_t *a = list[p * PAGE + i];
            ph_live_key(f, m, a, x[i] - POD_KEY_W / 2, top + y[i] - POD_KEY_H / 2, false, now, pets);
            if (still && p == rests / POD_LIVE_STEP) hit(f, m, a, x[i], y[i]);
        }
    }
    ph_live_pets(f->scene, m, pets, now);
    uint32_t news = 0;   // a bit for each page
    for (int i = 0; i < n; i++) if (pod_is_green(m, list[i])) news |= 1u << i / PAGE;
    const int near = (scroll + POD_LIVE_STEP / 2) / POD_LIVE_STEP, at = near < pages ? near : pages - 1;
    if (pages) chief_dots(f->scene, pages, at, m->linked, CHIEF_DOTS_LIVE, news & ~(1u << at));   // what is green on this one they see
}
