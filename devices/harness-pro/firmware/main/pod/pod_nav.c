#include "pod/pod_nav.h"

#include <string.h>

#include "pod/pod_apps.h"

void pod_nav_size(pod_nav_t *n)
{
    const int cols = pod_live_cols(n);
    int *offset = n->team_id[0] ? &n->members_y : &n->live_y;
    const int first = *offset / pod_live_step(cols) * cols;
    n->live_cols = (uint8_t)(cols == 1 ? 3 : cols - 1);
    *offset = first / n->live_cols * pod_live_step(n->live_cols);
    if (n->team_id[0]) n->live_y = 0;
}

void pod_nav_sync(pod_nav_t *n, const pod_model_t *m)
{
    if (n->agent[0] && !pod_model_find(m, n->agent)) n->agent[0] = 0;
    const int most = pod_live_max(n, pod_home_keys(m));
    if (n->live_y > most) n->live_y = most;
    if (!n->team_id[0]) return;
    const int count = pod_members(n, m, NULL);
    // The apps list arrives before the matching agents. Keep the selected filter during that gap.
    bool present = count > 0;
    for (int i = 0; n->team_app && !present && i < m->app_count; i++) present = m->apps[i].count && !strcmp(n->team_id, m->apps[i].id);
    if (!present) { n->team_id[0] = 0; n->team_app = false; }
    if (n->members_y > pod_live_max(n, count)) n->members_y = pod_live_max(n, count);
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
        if (rows) rows[n] = POD_TEAM_APP + i;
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
