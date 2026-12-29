// pod_render: the one entry point. It draws the Pets screens (home/ph_view.c) and answers how the top screen scrolls and animates.

#include <string.h>
#include "pod_view.h"
#include "pro_canvas.h"
#include "pod/home/ph.h"

void pod_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    ph_render(f, nav, m, now_ms);
}

uint32_t pod_view_next_ms(const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    (void)nav;
    // A light that is off does not move, but for its small "no".
    const struct pod_chief *c = &m->chief;
    if (!c->team && !c->ready && !(c->refused_at && now_ms - c->refused_at < CHIEF_NO_MS)) return 1000;
    return POD_PH_ANIM_MS - now_ms % POD_PH_ANIM_MS;
}

// Harness tabs first, then the other apps. Skip empty tabs, including terminal-only work.
int pod_teams(const pod_model_t *m, int *rows)
{
    int n = 0;
    for (int i = 0; i < m->tab_count; i++) {
        const pod_tab_t *t = &m->tabs[i];
        for (int j = 0; j < t->count && j < POD_PANES_MAX; j++) {
            const int k = t->agent[j];
            if (k < 0 || k >= m->agent_count || !pod_home_key(m, &m->agents[k])) continue;
            if (rows) rows[n] = i;
            n++;
            break;
        }
    }
    for (int i = 0; i < m->app_count; i++) {
        if (!m->apps[i].count || !strcmp(m->apps[i].id, POD_APP_HARNESS)) continue;
        if (rows) rows[n] = POD_HOME_APP0 + i;
        n++;
    }
    return n;
}

int pod_members(const pod_nav_t *nav, const pod_model_t *m, const pod_agent_t **out)
{
    int n = 0;
    if (!nav->team_id[0]) {
        for (int i = 0; i < m->agent_count; i++) {
            if (!pod_home_key(m,&m->agents[i])) continue;
            if (out) out[n] = &m->agents[i];
            n++;
        }
    } else if (nav->team_app) {
        n = pod_app_agents(m,nav->team_id,out,POD_AGENTS_MAX);
    } else {
        for (int i = 0; i < m->tab_count; i++) {
            if (strcmp(nav->team_id,m->tabs[i].id)) continue;
            const pod_agent_t *people[POD_PANES_MAX];
            const int count = pod_model_tab_agents(m,i,people,POD_PANES_MAX);
            for (int k = 0; k < count; k++) {
                if (!pod_home_key(m,people[k])) continue;
                if (out) out[n] = people[k];
                n++;
            }
            break;
        }
    }
    // Keep personal order inside each group, including tabs and app filters.
    if (out) for (int i = 1; i < n; i++) {
        const pod_agent_t *a = out[i];
        int j = i;
        while (j) {
            const pod_agent_t *b = out[j-1];
            if (a->live_question != b->live_question ? !a->live_question :
                !a->live_order || (b->live_order && b->live_order <= a->live_order)) break;
            out[j--] = b;
        }
        out[j] = a;
    }
    return n;
}

bool pod_home_apps(const pod_nav_t *nav, const pod_model_t *m)
{
    if (!m->has_window) return pod_home_app_cards(m, NULL, 0) > 0;
    return pod_home_switch(m) && !nav->home_tabs;
}
// The list's first page and its end: the tabs, or the app cards, led on level 1 by the Harness card (the page just before them).
static int list_end(const pod_nav_t *nav, const pod_model_t *m, int *first)
{
    if (!pod_home_apps(nav, m)) { *first = 0; return m->tab_count; }
    *first = m->has_window && (!m->chief.team || m->tab_count) ? POD_HOME_HARNESS : POD_HOME_APP0;
    return POD_HOME_APP0 + pod_home_app_cards(m, NULL, 0);
}
static void put(int16_t *out, int cap, int *n, int page) { if (out && *n < cap) out[*n] = (int16_t)page; (*n)++; }
// Unlinked, Home has no page: it shows the first screen (the wordmark and the hint) as the round dial's Home does while not
// connected, never cards that no daemon stands behind. The model keeps its tabs, so the link back shows them at once.
int pod_home_pages(const pod_nav_t *nav, const pod_model_t *m, int16_t *out, int cap)
{
    if (!m->linked) return 0;
    int n = 0, first;
    const int end = list_end(nav, m, &first);
    if (pod_notice_count(m) > 0) put(out, cap, &n, POD_HOME_NOTICES);
    // Live stays pinned when the last worker finishes. An empty team browser still offers its Apps switch.
    if ((nav->depth && nav->stack[0].scroll == POD_HOME_WORKING) || pod_home_working(m))
        put(out, cap, &n, POD_HOME_WORKING);
    for (int p = first; p < end; p++) put(out, cap, &n, p);
    return n;
}
int pod_home_clamp(const pod_nav_t *nav, const pod_model_t *m, int s)
{
    if (!m->linked) return s;   // no page to clamp to: Home keeps the one it is on for the link back
    int16_t pg[POD_HOME_PAGES_MAX];
    const int n = pod_home_pages(nav, m, pg, POD_HOME_PAGES_MAX);
    for (int i = 0; i < n; i++) if (pg[i] >= s) return pg[i];
    return n > 0 ? pg[n - 1] : 0;
}
int pod_tabs_pages_of(const pod_nav_t *nav, const pod_model_t *m)
{
    return pod_home_pages(nav, m, NULL, 0);
}

int pod_scroll_pitch(const pod_nav_t *nav)
{
    const pod_frame_t *top = nav->depth ? &nav->stack[nav->depth - 1] : NULL;
    switch (top ? top->view : POD_V_TABS) {   // Home pages with a swipe and a recap is the host's pane: no device scroll
    default: return 0;
    }
}
int pod_scroll_max(const pod_nav_t *nav, const pod_model_t *m)
{
    const pod_frame_t *top = nav->depth ? &nav->stack[nav->depth - 1] : NULL;
    if (!top) return 0;
    if (top->view == POD_V_TABS) return m->tab_count > 0 ? m->tab_count - 1 : 0;   // Home's scroll is the tab index
    return 0;
}
