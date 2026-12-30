// pod_apps: the daemon's app list read off the model (pod_apps.h).

#include <string.h>

#include "pod/pod_apps.h"

static bool other_app(const pod_app_t *a) { return a->count > 0 && strcmp(a->id, POD_APP_HARNESS); }

bool pod_in_app(const pod_agent_t *a, const char *app_id) { return !strcmp(a->host[0] ? a->host : POD_APP_HARNESS, app_id); }

int pod_apps_cards(const pod_model_t *m, uint8_t *out, int cap)
{
    int n = 0;
    for (int i = 0; i < m->app_count; i++)   // two passes: the harness row wherever the daemon put it, then the rest in its order
        if (m->apps[i].count > 0 && !strcmp(m->apps[i].id, POD_APP_HARNESS)) { if (out && n < cap) out[n] = (uint8_t)i; n++; }
    for (int i = 0; i < m->app_count; i++)
        if (other_app(&m->apps[i])) { if (out && n < cap) out[n] = (uint8_t)i; n++; }
    return n;
}
