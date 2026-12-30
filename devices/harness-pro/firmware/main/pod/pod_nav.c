#include "pod/pod_nav.h"

#include <string.h>

#include "pod/pod_apps.h"

void pod_nav_sync(pod_nav_t *n, const pod_model_t *m)
{
    if (n->agent[0] && !pod_model_find(m, n->agent)) n->agent[0] = 0;
    const int most = pod_live_max(pod_home_keys(m));
    if (n->live_y > most) n->live_y = most;
    if (!n->app[0]) return;
    // The line comes before the agents of a new app: what is in it stays chosen, whoever of them is there yet.
    uint8_t rows[POD_APPS_MAX];
    bool listed = false;
    for (int i = pod_line(m, rows) - 1; i >= 0; i--) listed |= !strcmp(n->app, m->apps[rows[i]].id);
    if (!listed) n->app[0] = 0;
    const int last = pod_live_max(pod_members(n, m, NULL));
    if (n->app_y > last) n->app_y = last;
}

int pod_line(const pod_model_t *m, uint8_t rows[POD_APPS_MAX])
{
    const int n = pod_apps_cards(m, rows, POD_APPS_MAX);
    return n > 1 ? n : 0;
}

int pod_members(const pod_nav_t *nav, const pod_model_t *m, const pod_agent_t **out)
{
    int n = 0;
    for (int i = 0; i < m->agent_count; i++) {
        const pod_agent_t *a = &m->agents[i];
        if (!pod_home_key(m, a) || (nav->app[0] && !pod_in_app(a, nav->app))) continue;
        if (out) out[n] = a;
        n++;
    }
    // The personal order, also inside an app.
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
