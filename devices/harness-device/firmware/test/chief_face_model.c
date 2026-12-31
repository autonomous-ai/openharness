// The Chief half of chief_switch_check.py: built with chief_build.h. What the wire tells of Chief, told to the face, and what its model then says.
#include <string.h>

#include "app/pro_app.h"
#include "app/pro_voice.h"
#include "pod/pod_draw.h"
#include "pro_app_api.h"

extern bool chief_host_mic;
extern char chief_host_voice[16];
void chief_host_run(void);

void model_chief(bool there) { there ? pro_app_chief_ready(true, true) : pro_app_chief_gone(); }
bool model_linked(void) { return pro_app_test_pod()->model.linked; }
bool model_talks(void) { return pro_app_test_pod()->model.chief.talk; }
int model_agents(void) { return pro_app_test_pod()->model.agent_count; }
bool model_down(void) { return pro_app_test_pod()->down; }
bool model_there(void) { return pro_app_test_pod()->model.chief.ready; }
// No microphone opens here, so the talk that a tap begins is over with it. That there was one is known by its end.
bool model_tapped(void) { return pro_app_test_pod()->model.chief.ended_at == pro_app_test_pod()->model.clock_ms && pro_app_test_pod()->model.clock_ms; }
void model_talk(bool on) { pro_app_test_pod()->model.chief.talk = on; }   // so it is told of one
void model_mic(void) { chief_host_mic = true; (void)pro_voice_init(); }
void model_agent(void)
{
    pro_app_apps(&(cable_app_t){.id = "vscode", .name = "VS Code", .count = 1}, 1, "vscode");
    pro_app_agents(&(pro_agent_row_t){.id = "a01", .name = "site", .engine = "claude", .host = "vscode"}, 1, false, true);
}
// Where chief_live_keys.c will have the agent's key: until it draws them, what a finger hits of one is laid here, for the next touch.
void model_key(int x, int y) { pod_hit_add_id(&pro_app_test_pod()->frame, x - 40, y - 40, 80, 80, POD_A_FOLLOW, 0, "a01"); }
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
