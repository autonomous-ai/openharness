// pod_apps: the daemon's app list read off the model (pod_apps.h).

#include <string.h>

#include "pod/pod_apps.h"

static bool other_app(const pod_app_t *a) { return a->count > 0 && strcmp(a->id, POD_APP_HARNESS); }
bool pod_home_switch(const pod_model_t *m)
{
    if (!m->has_window || !m->apps_switch) return false;
    for (int i = 0; i < m->app_count; i++) if (other_app(&m->apps[i])) return true;
    return false;
}
int pod_home_app_cards(const pod_model_t *m, uint8_t *out, int cap)
{
    const bool pill = pod_home_switch(m);
    int n = 0;
    for (int i = 0; i < m->app_count; i++)
        if (pill ? other_app(&m->apps[i]) : m->apps[i].count > 0) { if (out && n < cap) out[n] = (uint8_t)i; n++; }
    return n;
}
int pod_app_agents(const pod_model_t *m, const char *app_id, const pod_agent_t *out[], int max)
{
    if (!app_id || !app_id[0] || strcmp(app_id, m->app_shown)) return 0;
    const pod_agent_t *ring[POD_AGENTS_MAX];   // insertion-sorted by ring_at (unique on one list)
    int n = 0;
    for (int i = 0; i < m->agent_count; i++) {
        const pod_agent_t *a = &m->agents[i];
        if (!a->seen || strcmp(a->host, app_id)) continue;
        int k = n++;
        for (; k > 0 && ring[k - 1]->ring_at > a->ring_at; k--) ring[k] = ring[k - 1];
        ring[k] = a;
    }
    int got = 0;
    for (; got < n && got < max; got++) if (out) out[got] = ring[got];
    return got;
}
int pod_apps_cards(const pod_model_t *m, uint8_t *out, int cap)
{
    int n = 0;
    for (int i = 0; i < m->app_count; i++)   // two passes: the harness row wherever the daemon put it, then the rest in its order
        if (m->apps[i].count > 0 && !strcmp(m->apps[i].id, POD_APP_HARNESS)) { if (out && n < cap) out[n] = (uint8_t)i; n++; }
    for (int i = 0; i < m->app_count; i++)
        if (other_app(&m->apps[i])) { if (out && n < cap) out[n] = (uint8_t)i; n++; }
    return n;
}
