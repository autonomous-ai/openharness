// One cable, two faces: today's cable_client.c whole, and behind it Chief's cable, rules, voice and recorder (the Pro's), against what a computer sends.
// Without him every frame is today's, as before. With him each frame has one that answers it, a talk goes from the tap to his last word, and as he goes
// in the middle of one his memory is held until the speaker has let go.
// What today's face is told is only noted, by name (test_chief_wire.py makes those functions).
#define MALLOC_CAP_8BIT 0
#define heap_caps_calloc(n, size, caps) calloc(n, size)
#include "../main/cable_client.c"
#include "chief_face.h"

#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: %s\n  today: %s\n  wire: %s\n", __FILE__, __LINE__, #c, today_log, chief_host_all); abort(); } } while (0)
#include <stdio.h>

char today_log[8192];
void today(const char *name)
{
    if (!strcmp(name, "fw_update_tick")) return;   // each of the reader's
    strncat(today_log, name, sizeof today_log - strlen(today_log) - 2);
    strcat(today_log, " ");
}
extern char chief_host_all[16384];
extern uint32_t chief_host_ms;
extern bool chief_host_here, chief_host_mic, chief_host_speaker, chief_host_speaks, chief_host_played, chief_host_lent;
extern unsigned chief_host_samples;
void chief_host_run(void);
extern void (*chief_face_test_later)(void *);
bool model_talks(void), model_linked(void), model_there(void);
int model_agents(void);
bool model_key_at(const char *id, int *x, int *y);
bool chief_audio_speaking(void);

bool usb_serial_jtag_is_connected(void) { return chief_host_here; }

void ui_settings_read(ui_settings_t *out) { *out = (ui_settings_t){.brightness = 80}; }
bool ui_settings_apply(const ui_settings_t *want, uint32_t fields, char *error, size_t cap) { (void)want; (void)fields; (void)error; (void)cap; today("ui_settings_apply"); return true; }

// ---- the glass: what ui_habitat.c does with a welcome, without its locks (chief_switch_check.py has its own) ----
static void *s_room;
static bool s_face_on, s_may = true;
bool ui_chief_welcome(bool chief, bool fresh, bool moved)
{
    (void)fresh;
    if (chief && !s_face_on) {
        if (!s_room) s_room = calloc(1, chief_face_size());
        chief_face_begin(s_room);
        chief_face_link(true);
    } else if (!chief && s_face_on) {
        chief_face_end();
    } else if (chief && moved) {
        chief_face_link(false);
        chief_face_link(true);
    } else if (chief) {
        chief_face_link(true);
    }
    s_face_on = chief;
    return false;
}
bool ui_chief_here(void) { return s_face_on; }
void ui_chief_unlinked(void) { if (s_face_on) chief_face_link(false); }
bool ui_chief_may_name(bool session) { (void)session; return s_may; }
bool ui_custom_pets(void) { return true; }
static bool let_go(void)   // the render task's
{
    if (!s_room || s_face_on || !chief_face_ended()) return false;
    memset(s_room, 0xa5, chief_face_size());
    free(s_room);
    s_room = NULL;
    return true;
}

static void clear(void) { chief_host_all[0] = today_log[0] = 0; }
static void computer(const char *json) { on_frame(CABLE_PROTO_VERSION, CABLE_TYPE_JSON, (const uint8_t *)json, strlen(json), NULL); }
static int seq;
static void numbered(const char *json)   // as to a dial with Chief: each frame has a number
{
    char b[2048];
    snprintf(b, sizeof b, "{\"seq\":%d,%s", ++seq, json + 1);
    computer(b);
}
static int times(const char *what)
{
    int n = 0;
    for (const char *at = chief_host_all; (at = strstr(at, what)); at += strlen(what)) n++;
    return n;
}
static int told(const char *name)
{
    int n = 0;
    for (const char *at = today_log; (at = strstr(at, name)); at += strlen(name)) n++;
    return n;
}
static void passes(unsigned ms)   // the reader, the render task and the recorder
{
    for (unsigned end = chief_host_ms + ms; chief_host_ms < end;) {
        chief_host_ms += 20;
        if (s_face_on) (void)chief_face_take(chief_host_ms, false);
        chief_host_run();
        session_tick(NULL);
    }
}
static void clip(uint32_t id, uint32_t offset, uint32_t total)
{
    uint8_t b[12 + 4096] = {0};
    const uint32_t head[3] = {id, offset, total};
    memcpy(b, head, sizeof head);
    on_frame(CABLE_PROTO_VERSION, CABLE_TYPE_PCM, b, sizeof b, NULL);
}
static void tap(int x, int y)
{
    chief_host_ms += 1000; chief_face_touch(true, x, y, chief_host_ms);
    chief_host_ms += 40; chief_face_touch(false, x, y, chief_host_ms);
}
#define WELCOME(features) "{\"t\":\"welcome\",\"proto\":3,\"features\":[" features "],\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"}}"
#define WITH "\"resync\",\"needs\",\"chief\""
static void ready(void) { numbered("{\"t\":\"chief.ready\",\"lines\":true,\"overs\":true}"); }

int main(void)
{
    s_agents = calloc(CABLE_MAX_AGENTS, sizeof *s_agents);
    s_agents_lock = xSemaphoreCreateMutex();
    chief_host_ms = 60000;
    chief_host_mic = chief_host_speaker = true;

    // The hello: he may be shown here, unless there was no memory for it.
    send_hello();
    CHECK(times("\"chief\":\"v5\"") == 1 && times("\"lines\":\"v4\"") == 1 && !strstr(chief_host_all, "\"board\""));
    clear(); s_may = false; send_hello(); s_may = true;
    CHECK(times("\"t\":\"hello\"") == 1 && !strstr(chief_host_all, "\"chief\"") && !strstr(chief_host_all, "\"lines\""));

    // A computer without him: today's.
    clear();
    computer(WELCOME("\"needs\""));
    CHECK(times("machines.list") == 1 && times("agents.list") == 1 && !chief_host_lent && !s_room);
    clear();
    computer("{\"t\":\"ping\"}"); computer("{\"t\":\"hello\"}"); computer("{\"t\":\"clock\",\"now\":1}"); computer("{\"t\":\"focus\",\"agentId\":\"a1\"}"); computer("{\"t\":\"wake\"}");
    clip(1, 0, 4096);
    CHECK(!strcmp(chief_host_all, "{\"t\":\"pong\"}\n") && told("ui_focus_project") == 1 && told("ui_glass_wake") == 1);

    // He comes. Both know the welcome, and the lists are asked for once.
    clear();
    numbered(WELCOME(WITH));
    CHECK(s_face_on && !chief_host_lent && model_linked() && times("machines.list") == 1 && times("agents.list") == 1);
    CHECK(chief_face_test_later);
    chief_face_test_later(NULL);   // his light and LIVE's keys are made
    clear();
    ready();
    numbered("{\"t\":\"apps\",\"shown\":\"vscode\",\"apps\":[{\"id\":\"vscode\",\"name\":\"VS Code\",\"count\":1}]}");
    numbered("{\"t\":\"agents.begin\"}");
    numbered("{\"t\":\"agent\",\"id\":\"a1\",\"name\":\"site\",\"engine\":\"claude\",\"host\":\"vscode\"}");
    numbered("{\"t\":\"agents.end\"}");
    CHECK(model_there() && model_agents() == 1 && !today_log[0]);
    // Codecs that open take the USB port's clock for a moment (#4851): so not while the lists come in, and a tap until then is over within a second.
    for (int i = 0; i < 10; i++) {
        numbered("{\"t\":\"clock\",\"now\":1700000000,\"offset\":0}");
        passes(100);
        CHECK(!chief_host_lent);
    }
    clear();
    tap(233, 233);
    for (int i = 0; i < 10; i++) { numbered("{\"t\":\"clock\",\"now\":1700000000,\"offset\":0}"); passes(100); }
    CHECK(!model_talks() && times("voice.begin") == times("voice.abort") && !chief_face_busy() && !chief_host_lent);
    passes(400);
    CHECK(chief_host_lent);
    clear();
    numbered("{\"t\":\"turn.started\",\"agentId\":\"a1\",\"text\":\"x\"}");
    numbered("{\"t\":\"summary\",\"agentId\":\"a1\",\"text\":\"x\",\"tier\":\"alert\"}");
    CHECK(!today_log[0]);
    // What the dial answers itself it answers once, and none of it is missing from Chief's count.
    clear();
    numbered("{\"t\":\"ping\"}");
    CHECK(!strcmp(chief_host_all, "{\"t\":\"pong\"}\n"));
    clear();
    numbered("{\"t\":\"settings.set\",\"brightness\":50}");
    CHECK(times("settings.state") == 1 && strstr(chief_host_all, "\"ok\":true") && told("ui_settings_apply") == 1);
    clear();
    numbered("{\"t\":\"hello\"}");
    CHECK(times("\"t\":\"hello\"") == 1 && times("\"chief\":\"v5\"") == 1);
    clear();
    numbered("{\"t\":\"pet.drop\",\"id\":\"p\"}");
    numbered("{\"t\":\"sleep\"}"); numbered("{\"t\":\"wake\"}");
    CHECK(told("pet_store_drop") == 1 && told("ui_glass_sleep") == 1 && told("ui_glass_wake") == 1);
    clear();
    numbered("{\"t\":\"fw.offer\",\"version\":\"9.9.9\",\"size\":5,\"sha256\":\"x\"}");
    CHECK(told("fw_update_offer") == 1 && !chief_host_all[0]);
    // A keepalive changes nothing and asks for nothing.
    clear();
    numbered(WELCOME(WITH));
    CHECK(!times("agents.list") && model_agents() == 1);
    passes(3000);
    CHECK(!times("resync"));

    // A whole talk: the tap, what they say, his answer, its end.
    clear();
    tap(233, 233);
    CHECK(model_talks());
    passes(1200);
    CHECK(times("voice.begin") == 1 && strstr(chief_host_all, "\"agentId\":\"@chief\""));
    clear();
    numbered("{\"t\":\"fw.offer\",\"version\":\"9.9.9\",\"size\":5,\"sha256\":\"x\"}");
    CHECK(!told("fw_update_offer"));   // not while they talk: it comes again with a later hello
    numbered("{\"t\":\"chief.heard\"}");
    passes(600);
    numbered("{\"t\":\"chief.heard\",\"over\":true}");   // they have ended, by the computer's ear
    passes(200);
    CHECK(times("voice.end") == 1 && !times("voice.abort") && model_talks());
    clear();
    numbered("{\"t\":\"chief.say\",\"id\":4,\"answer\":true}");
    clip(4, 0, 0);
    CHECK(times("\"t\":\"chief.ack\",\"id\":4,\"offset\":4096") == 1);
    clip(4, 4096, 8192);
    CHECK(times("\"offset\":8192") == 1);
    passes(100);
    CHECK(chief_host_speaks && chief_host_samples == 4096 && !times("chief.played"));
    chief_host_speaks = false; chief_host_played = true;
    passes(100);
    CHECK(times("\"t\":\"chief.played\",\"id\":4,\"ok\":true") == 1);
    passes(400);
    if (model_talks()) tap(233, 233);   // he listens again: enough
    passes(1500);
    CHECK(!model_talks());

    // An agent's note, on its own line: the key turns green, a press asks for it, and it is played.
    for (int x = 380; x >= 120; x -= 52) { chief_host_ms += 16; chief_face_touch(true, x, 233, chief_host_ms); }
    chief_host_ms += 16; chief_face_touch(false, 120, 233, chief_host_ms);
    numbered("{\"t\":\"chief.news\",\"ids\":[\"a1\"]}");
    passes(2000);
    int x, y;
    CHECK(model_key_at("a1", &x, &y));
    clear();
    tap(x, y);
    passes(40);
    CHECK(times("\"t\":\"chief.control\"") == 1 && strstr(chief_host_all, "\"op\":\"next\"") && strstr(chief_host_all, "\"to\":\"a1\"") && !times("voice.begin"));
    clear();
    numbered("{\"t\":\"chief.say\",\"id\":5,\"to\":\"a1\"}");
    clip(5, 0, 4096);
    CHECK(times("\"t\":\"chief.ack\",\"id\":5,\"offset\":4096") == 1);
    passes(100);
    CHECK(chief_host_speaks);
    chief_host_speaks = false; chief_host_played = true;
    passes(100);
    CHECK(times("\"t\":\"chief.played\",\"id\":5,\"ok\":true") == 1 && !times("resync"));

    // The glass turns dark as he speaks: his clip is over then, the computer is told so, and lit again he is there.
    for (int at = 120; at <= 380; at += 52) { chief_host_ms += 16; chief_face_touch(true, at, 233, chief_host_ms); }
    chief_host_ms += 16; chief_face_touch(false, 380, 233, chief_host_ms);
    passes(2000);
    clear();
    numbered("{\"t\":\"chief.say\",\"id\":6}");
    clip(6, 0, 4096);
    passes(40);
    CHECK(chief_host_speaks && chief_face_busy());
    chief_host_ms += 20; (void)chief_face_dark();
    chief_host_speaks = false; chief_host_played = false;
    chief_host_ms += 20; (void)chief_face_dark();
    session_tick(NULL);
    CHECK(times("\"t\":\"chief.played\",\"id\":6") == 1 && !chief_face_busy());
    passes(100);
    numbered("{\"t\":\"chief.say\",\"id\":8}");
    clip(8, 0, 4096);
    CHECK(times("\"t\":\"chief.ack\",\"id\":8,\"offset\":4096") == 1);
    passes(40);
    chief_host_speaks = false; chief_host_played = true;
    passes(1000);

    // A frame is lost: he asks for it, once.
    clear();
    seq += 2;
    numbered("{\"t\":\"clock\",\"now\":1700000000,\"offset\":0}");
    passes(3000);
    CHECK(times("\"t\":\"resync\"") == 1 && strstr(chief_host_all, "\"lost\":["));

    // He goes in the middle of a clip: his memory stays until the speaker has let go of it, and the frames are today's at once.
    numbered("{\"t\":\"chief.say\",\"id\":7}");
    clip(7, 0, 4096);
    passes(60);
    CHECK(chief_host_speaks);
    clear();
    computer(WELCOME("\"needs\""));
    CHECK(!s_face_on && !let_go() && chief_host_lent);
    computer("{\"t\":\"focus\",\"agentId\":\"a1\"}"); computer("{\"t\":\"ping\"}");
    clip(7, 4096, 8192);
    session_tick(NULL);
    CHECK(told("ui_focus_project") == 1 && times("pong") == 1 && !times("chief."));
    chief_host_speaks = false;
    CHECK(let_go() && !chief_host_lent);
    session_tick(NULL);

    // … and with the microphone open: it is shut, and the computer hears no more of it.
    seq = 0;
    numbered(WELCOME(WITH)); ready();
    numbered("{\"t\":\"agents.begin\"}"); numbered("{\"t\":\"agents.end\"}");
    passes(1500);
    tap(233, 233);
    passes(300);
    CHECK(model_talks());
    clear();
    computer(WELCOME("\"needs\""));
    for (int i = 0; i < 20 && !let_go(); i++) { chief_host_ms += 20; chief_host_run(); }
    CHECK(!s_room && !chief_host_lent && !times("voice."));

    // The cable is pulled, and another computer greets within the 15 s: with his face still on, it is a new start for both.
    seq = 0;
    numbered(WELCOME(WITH)); ready();
    passes(1000);   // a computer that is still reading what it will tell
    CHECK(!chief_host_lent);
    for (int i = 0; i < 35; i++) { numbered("{\"t\":\"clock\",\"now\":1700000000,\"offset\":0}"); passes(100); }
    CHECK(!chief_host_lent);
    for (int i = 0; i < 10; i++) { numbered("{\"t\":\"clock\",\"now\":1700000000,\"offset\":0}"); passes(100); }
    CHECK(chief_host_lent);   // a computer that sends no list, or is never quiet: 5 s, and no longer
    chief_host_here = false;
    passes(600);
    CHECK(!s_session);
    chief_host_here = true;
    clear();
    seq = 0;
    numbered("{\"t\":\"welcome\",\"proto\":3,\"features\":[" WITH "],\"machine\":{\"id\":\"m2\",\"name\":\"Other\"}}");
    CHECK(s_face_on && model_linked() && !model_there() && times("agents.list") == 1 && times("machines.list") == 1);
    puts("chief wire: PASS (each frame has one that answers it; a whole talk, an agent's note, a lost frame, the end in the middle of a clip and of a recording)");
    return 0;
}
