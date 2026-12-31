// The Chief half of chief_switch_check.py: built with chief_build.h. What the wire tells of Chief, told to the face, and what its model then says.
#include <string.h>

#include "app/pro_app.h"
#include "app/pro_voice.h"
#include "pro_app_api.h"

extern bool chief_host_mic;
extern char chief_host_voice[16];
void chief_host_run(void);

void model_chief(bool there) { there ? pro_app_chief_ready(true, true) : pro_app_chief_gone(); }
bool model_linked(void) { return pro_app_test_pod()->model.linked; }
bool model_talks(void) { return pro_app_test_pod()->model.chief.talk; }
int model_agents(void) { return pro_app_test_pod()->model.agent_count; }
bool model_key_at(const char *id, int *x, int *y)   // LIVE's key of this agent, as it was drawn last
{
    const pod_out_frame_t *f = &pro_app_test_pod()->frame;
    for (int i = 0; i < f->hit_count; i++) {
        const pod_hit_t *h = &f->hits[i];
        if (h->action != POD_A_FOLLOW || strcmp(h->id, id)) continue;
        *x = h->x + h->w / 2;
        *y = h->y + h->h / 2;
        return true;
    }
    return false;
}
bool model_down(void) { return pro_app_test_pod()->down; }
bool model_there(void) { return pro_app_test_pod()->model.chief.ready; }
// No microphone opens here, so the talk that a tap begins is over with it. That there was one is known by its end.
bool model_tapped(void) { return pro_app_test_pod()->model.chief.ended_at == pro_app_test_pod()->model.clock_ms && pro_app_test_pod()->model.clock_ms; }
void model_talk(bool on) { pro_app_test_pod()->model.chief.talk = on; }   // so it is told of one
extern bool chief_host_lent;
void model_mic(void) { chief_host_mic = chief_host_lent = true; (void)pro_voice_init(); }
// Two apps on the computer with an agent each, a01 and b01, and which is in front.
void model_front(const char *app)
{
    const cable_app_t apps[] = {{.id = "vscode", .name = "VS Code", .count = 1}, {.id = "codex", .name = "ChatGPT", .count = 1}};
    const pro_agent_row_t agents[] = {{.id = "a01", .name = "site", .engine = "claude", .host = "vscode"}, {.id = "b01", .name = "shop", .engine = "codex", .host = "codex"}};
    pro_app_apps(apps, 2, app);
    pro_app_agents(agents, 2, false, true);
}
const char *model_app(void) { return pro_app_test_pod()->nav.app; }
bool model_live(void) { return pro_app_test_pod()->nav.screen == POD_LIVE; }
bool model_key(const char *id, int *x, int *y)   // where the agent's key is on the glass
{
    const pod_out_frame_t *f = &pro_app_test_pod()->frame;
    for (int i = 0; i < f->hit_count; i++)
        if (f->hits[i].action == POD_A_FOLLOW && !strcmp(f->hits[i].id, id)) { *x = f->hits[i].x + f->hits[i].w / 2; *y = f->hits[i].y + f->hits[i].h / 2; return true; }
    return false;
}
// What the computer was sent of the microphone since the last time, once the recorder's tasks have done what they were told: a letter each, of a
// voice.begin, a voice.end and a voice.abort.
const char *model_sent(void)
{
    static char sent[sizeof chief_host_voice];
    chief_host_run();
    memcpy(sent, chief_host_voice, sizeof sent);
    chief_host_voice[0] = 0;
    return sent;
}
