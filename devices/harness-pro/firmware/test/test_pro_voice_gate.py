#!/usr/bin/env python3
"""Replay Chief and Live through the production voice path: pro_app.c's gate and effects, pod_glue.c, and
the real state machine in audio/pro_voice.c, with the recorder (pro_recorder.h), the cable and the clock as host fakes.

Screen replays use rendered touch targets. The shared card controller's direct replies are tested at its effect boundary.
No USB, hardware writes or microphone.
"""
from pathlib import Path
import os
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
FW = HERE.parent
MAIN = FW / "main"
APP = MAIN / "app"
POD = MAIN / "pod"
DISP = MAIN / "display"
AUDIO = MAIN / "audio"

code = r'''
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "app/pro_app.h"
#include "app/pro_voice.h"
#include "audio/audio_capture.h"
#include "audio/pro_recorder.h"
#include "board/power.h"
#include "cable/cable_link.h"
#include "cable/pro_cable.h"
#include "pod/home/ph.h"
#include "pod/pod_card.h"
#include "pro_app_api.h"
#include "pro_canvas.h"
#include "sys/config_store.h"
#include "sys/ram_telemetry.h"
#include "sys/cpu_load.h"
#include "sys/last_words.h"
#include "app/pro_touch.h"
#include "pro_display.h"
#include "pro_frame.h"

#include "esp_heap_caps.h"
#include "esp_random.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

// Decisions routes through Chief. To also test the shared card controller's agent replies, feed its effects
// through pro_app's own settle/leave queue, including the upload ID, pending-start guard and lock handoff.
#include "app/pro_app.c"

// Pod's "plain voice to a named agent" is A_VOICE value 9 in the round firmware; here it is POD_FX_VOICE_BEGIN. Value 9
// skips the Player-1 pane gates, so the replays below must pass for any agent the library lists.
enum { A_VOICE = 9 };
#define U (*pro_app_test_pod())
static ht_scene_t S;
static uint32_t now = 1000;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: %s: %s\n", __FILE__, __LINE__, __func__, #c); exit(1); } } while (0)

static void render(void) { ht_scene_clear(&S, ht_rgb(0xffffff)); pod_ui_render(&U, &S, now); }
static pod_view_t top(void) { return U.nav.stack[U.nav.depth - 1].view; }
static const pod_hit_t *hit(pod_action_t a, int arg) {
    for (int i = 0; i < U.frame.hit_count; i++)
        if (U.frame.hits[i].action == a && U.frame.hits[i].arg == arg) return &U.frame.hits[i];
    return NULL;
}

// ---- the host plays what the device has below pro_app ----------------------------------------------------------
// pro_app's mutex, depth-counted: nothing may leave the app (cable, recorder) while it is held, and no voice call
// may be made under it (app/pro_voice.h).
static int LOCK_DEPTH;
struct host_mutex { int unused; };
SemaphoreHandle_t xSemaphoreCreateRecursiveMutex(void) { return calloc(1, sizeof(struct host_mutex)); }
BaseType_t xSemaphoreTakeRecursive(SemaphoreHandle_t m, TickType_t w) { (void)m; (void)w; LOCK_DEPTH++; return pdTRUE; }
BaseType_t xSemaphoreGiveRecursive(SemaphoreHandle_t m) { (void)m; CHECK(LOCK_DEPTH > 0); LOCK_DEPTH--; return pdTRUE; }
int64_t esp_timer_get_time(void) { return (int64_t)now * 1000; }
BaseType_t xTaskCreatePinnedToCore(TaskFunction_t f, const char *n, uint32_t s, void *a, unsigned p, TaskHandle_t *o, int core) { (void)f; (void)n; (void)s; (void)a; (void)p; (void)o; (void)core; return pdPASS; }
BaseType_t xTaskNotifyGive(TaskHandle_t t) { (void)t; return pdTRUE; }
uint32_t ulTaskNotifyTake(BaseType_t c, TickType_t w) { (void)c; (void)w; return 0; }
void vTaskDelay(TickType_t t) { (void)t; }
uint32_t uxTaskGetStackHighWaterMark(TaskHandle_t t) { (void)t; return 0; }
esp_err_t esp_task_wdt_add(void *t) { (void)t; return ESP_OK; }
esp_err_t esp_task_wdt_reset(void) { return ESP_OK; }
void last_words_phase(lw_task_t t, const char *p) { (void)t; (void)p; }
void last_words_rx(uint32_t ms) { (void)ms; }
size_t heap_caps_get_free_size(unsigned c) { (void)c; return 0; }
size_t heap_caps_get_largest_free_block(unsigned c) { (void)c; return 0; }
uint8_t config_load_columns(void) { return 3; }
bool config_save_columns(uint8_t n) { return n>=1 && n<=3; }
uint8_t config_load_brightness(void) { return 220; }
bool config_load_muted(void) { return true; }
bool pro_settings_muted(void) { return true; }
bool audio_speak(const int16_t *samples, uint32_t count, bool whole) { (void)whole; return samples && count; }
void audio_speak_more(uint32_t count, bool whole) { (void)count; (void)whole; }
void audio_silence(void) {}
void audio_speech_volume(unsigned percent) { (void)percent; }
bool audio_speaking(void) { return false; }
bool audio_played(void) { return true; }
unsigned audio_speech_level(void) { return 0; }
void audio_beep(void) {}
bool pro_cable_send_notif_read(const char *a, const char *t) { (void)a; (void)t; return true; }
void config_load_voicelang(char *out, size_t cap) { snprintf(out, cap, "vi"); }
void ram_telemetry_periodic(const char *tag, const field_measures_t *m) { (void)tag; (void)m; }
void cpu_load_sample(cpu_snapshot_t *out) { memset(out, 0, sizeof *out); }
void power_read_supply(void) {}
bool fw_was_updated(char *version, size_t cap) { (void)version; (void)cap; return false; }
bool fw_update_unconfirmed(void) { return false; }
void pro_frame_init(void) {}
uint32_t pro_frame_present(const ht_scene_t *p, const ht_scene_t *n, uint32_t *px) { (void)p; (void)n; if (px) *px = 1; return 0; }
void pro_display_set_brightness(uint8_t l) { (void)l; }
void pro_display_power(bool on) { (void)on; }
uint32_t esp_random(void) { static uint32_t n = 0x1000; return n++; }
bool audio_capture_init(void) { return true; }
pro_touch_sample_t pro_touch_poll(int *x, int *y) { (void)x; (void)y; return PRO_TOUCH_NONE; }
bool pro_touch_wait(uint32_t timeout_ms) { (void)timeout_ms; return false; }

// The cable: what pro_app and pro_voice send. `wire` is what the daemon hears about clips, in order.
static struct {
    int opens, cancels, asks, questions, confirms;
    uint32_t confirmed;
    char cancel_id[24], question[16];
    bool dead;
    char wire[256];
} CAB;
bool pro_cable_chief(const char *op, uint32_t id) {
    CHECK(LOCK_DEPTH == 0);
    if (!strcmp(op, "confirm")) { CAB.confirms++; CAB.confirmed = id; }
    return true;
}
bool pro_cable_chief_question(const char *row) {
    CHECK(LOCK_DEPTH == 0);
    CAB.questions++;
    snprintf(CAB.question, sizeof CAB.question, "%s", row);
    return true;
}
static void on_wire(const char *what, const char *id) {
    const size_t n = strlen(CAB.wire);
    snprintf(CAB.wire + n, sizeof CAB.wire - n, "%s %s;", what, id);
}
bool pro_cable_send_open(const char *id, const char *row, bool swipe) { CHECK(LOCK_DEPTH == 0); (void)id; (void)row; (void)swipe; CAB.opens++; return true; }
bool pro_cable_send_app_pick(const char *app) { CHECK(LOCK_DEPTH == 0); (void)app; return true; }
bool pro_cable_send_scroll(pro_scroll_phase_t p, int dy, int v) { CHECK(LOCK_DEPTH == 0); (void)p; (void)dy; (void)v; return true; }
bool pro_cable_request_library(int offset, uint32_t request) { CHECK(LOCK_DEPTH == 0); (void)offset; (void)request; return true; }
bool pro_cable_library_supported(void) { return false; }
bool pro_cable_needs_text(const char *id) { CHECK(LOCK_DEPTH == 0); (void)id; return true; }
bool pro_cable_needs_ignore_supported(void) { return false; }
bool pro_cable_needs_ignore(const char *id) { CHECK(LOCK_DEPTH == 0); (void)id; return true; }
bool pro_cable_needs_pick(const char *id, const char *key) { CHECK(LOCK_DEPTH == 0); (void)id; (void)key; return true; }
bool pro_cable_clarify(const char *id, const char *request) { CHECK(LOCK_DEPTH == 0); (void)id; (void)request; return true; }
bool pro_cable_ask(const char *agent, const char *ask) { CHECK(LOCK_DEPTH == 0); (void)agent; (void)ask; CAB.asks++; return true; }
cable_link_stats_t cable_link_stats(void) { return (cable_link_stats_t){0}; }
void cable_link_sender(cable_sender_t who) { (void)who; }
void cable_link_sender_max_take(uint32_t max_us[CABLE_SENDERS]) { memset(max_us, 0, CABLE_SENDERS * sizeof max_us[0]); }
uint32_t cable_link_send_max_take(void) { return 0; }
void pro_cable_counters(uint32_t *bad, uint32_t *unknown) { *bad = 0; *unknown = 0; }
bool pro_cable_voice_cancel(const char *id) { CHECK(LOCK_DEPTH == 0); CAB.cancels++; snprintf(CAB.cancel_id, sizeof CAB.cancel_id, "%s", id); on_wire("cancel", id); return true; }
bool pro_cable_connected(void) { return !CAB.dead; }

// The recorder: the capture and sender tasks are replaced by flags the test flips.
void (*pro_test_in_start)(void);
static struct {
    bool tick_inside;   // the render task ticks while the recorder is starting (the stream is already live)
    bool init_ok, refuse, active, recording, mic_tried, speaking, finalising;
    bool abort, quiet, ended;   // what the sender decides on, and whether its voice.end went
    int starts, stops, aborts, aborts_quiet;
    char agent[ID_MAX], lang[CFG_VLANG_MAX], upload[24], reply[16];
} REC;
bool pro_rec_init(void) { return REC.init_ok; }
bool pro_rec_start(const char *agent, const char *lang, const char *upload, const char *reply) {
    CHECK(LOCK_DEPTH == 0);
    if (REC.refuse || REC.active) return false;
    REC.starts++;
    REC.active = REC.recording = true;
    REC.mic_tried = REC.speaking = REC.abort = REC.quiet = REC.ended = false;
    snprintf(REC.agent, sizeof REC.agent, "%s", agent);
    snprintf(REC.reply, sizeof REC.reply, "%s", reply ? reply : "");
    snprintf(REC.lang, sizeof REC.lang, "%s", lang);
    snprintf(REC.upload, sizeof REC.upload, "%s", upload);
    on_wire("begin", upload);   // the sender's first message
    if (REC.tick_inside) pro_voice_tick(now + 20000);   // the render task, mid-start
    if (pro_test_in_start) pro_test_in_start();
    return true;
}
void pro_rec_stop(void) { CHECK(LOCK_DEPTH == 0); REC.stops++; REC.recording = false; }   // the sender then finalises
void pro_rec_abort(bool quiet) {
    CHECK(LOCK_DEPTH == 0);
    if (!REC.active) return;
    REC.aborts++;
    if (quiet) REC.aborts_quiet++;
    REC.abort = true;
    REC.quiet = REC.quiet || quiet;
    REC.recording = false;
}
// The recorder's rule: before the sender decides, the discard is its own voice.abort; after voice.end, one cancel.
void pro_rec_cancel(const char *upload) {
    CHECK(LOCK_DEPTH == 0);
    if (!upload[0] || strcmp(upload, REC.upload)) return;
    if (REC.active) {
        REC.aborts++;
        REC.abort = true;
        REC.recording = false;
    } else if (REC.ended) {
        REC.ended = false;
        pro_cable_voice_cancel(upload);
    }
}
bool pro_rec_active(void) { return REC.active; }
bool pro_rec_recording(void) { return REC.recording; }
bool pro_rec_mic_tried(void) { return REC.mic_tried; }
bool pro_rec_heard(void) { return false; }
bool pro_rec_speaking(void) { return REC.speaking; }
unsigned pro_rec_level(void) { return 0; }
// The capture task opened the mic, and (later) the sender finished with the clip.
static void mic_opens(void) { REC.mic_tried = true; }
static void sender_done(void) {
    if (REC.active && !REC.abort) { REC.ended = true; on_wire("end", REC.upload); }
    else if (REC.active && !REC.quiet) on_wire("abort", REC.upload);
    REC.active = REC.recording = false;
}
// The daemon heard exactly `kinds` about the clip the recorder last started: "begin abort" is "begin <id>;abort <id>;".
static bool wire_is(const char *kinds) {
    char expect[sizeof CAB.wire] = "", kind[16];
    for (int at = 0, n; sscanf(kinds + at, "%15s%n", kind, &n) == 1; at += n) {
        const size_t len = strlen(expect);
        snprintf(expect + len, sizeof expect - len, "%s %s;", kind, REC.upload);
    }
    return !strcmp(CAB.wire, expect);
}

// ---- the app ----------------------------------------------------------------------------------------------------
static void tap(pod_action_t a, int arg) {
    const pod_hit_t *h = hit(a, arg);
    CHECK(h);
    const int x = h->x + h->w / 2, y = h->y + h->h / 2;
    now += 16;
    CHECK(pro_app_touch(true, x, y));
    now += 16;
    CHECK(pro_app_touch(false, x, y));
    CHECK(LOCK_DEPTH == 0);
    render();
}

static pro_agent_row_t ROWS[4];
static void machines(const char *a, const char *b) {   // a: the machine "m-a" (Mac), b: "m-b" (Box); "" = none
    cable_machine_t m[2];
    memset(m, 0, sizeof m);
    int n = 0;
    if (a[0]) { snprintf(m[n].id, sizeof m[n].id, "m-a"); snprintf(m[n].name, sizeof m[n].name, "Mac"); snprintf(m[n].state, sizeof m[n].state, "%s", a); n++; }
    if (b[0]) { snprintf(m[n].id, sizeof m[n].id, "m-b"); snprintf(m[n].name, sizeof m[n].name, "Box"); snprintf(m[n].state, sizeof m[n].state, "%s", b); n++; }
    pro_app_machines(m, n, "m-a");
}
// One tab holding a1 and a2, a3 on another computer. A roster by itself cannot enable touch.
static void situation(void) {
    pro_app_test_reset();
    memset(&REC, 0, sizeof REC); REC.init_ok = true;
    memset(&CAB, 0, sizeof CAB);
    pro_voice_close(); pro_voice_link_lost();   // the real state machine starts clean, like a fresh boot
    memset(&REC, 0, sizeof REC); REC.init_ok = true;
    LOCK_DEPTH = 0;
    pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "Mac", NULL, 0}, {"a2", "Bravo", "codex", "Mac", NULL, 0}, {"a3", "Charlie", "claude", "Box", NULL, 0}};
    pod_ui_roster(&U, rows, 3);
    cable_swarm_t sw[1] = {{.agents = 2, .panes = 2}};
    snprintf(sw[0].id, sizeof sw[0].id, "s0"); snprintf(sw[0].name, sizeof sw[0].name, "Backend");
    static cable_swarm_members_t members;
    memset(&members, 0, sizeof members);
    members.count[0] = 2; snprintf(members.id[0][0], ID_MAX, "a1"); snprintf(members.id[0][1], ID_MAX, "a2");
    pod_ui_swarms(&U, sw, 1, &members, "s0", NULL, 0);
    pro_app_link(true, "mac");
    ROWS[0] = (pro_agent_row_t){"a1", "Alpha", "claude", "m-a", "Mac", NULL, 0};
    ROWS[1] = (pro_agent_row_t){"a2", "Bravo", "codex", "m-a", "Mac", NULL, 0};
    ROWS[2] = (pro_agent_row_t){"a3", "Charlie", "claude", "m-b", "Box", NULL, 0};
    pro_app_agents(ROWS, 3, false, true);
    machines("online", "online");
    pro_app_chief_ready();
    render();
}
static void swipe_to(const char *screen, bool right) {
    const int starts = REC.starts;
    CHECK(pro_app_touch(true, right ? 110 : 610, 330));
    now += 80;
    CHECK(pro_app_touch(true, 360, 330));
    now += 80;
    CHECK(pro_app_touch(false, right ? 610 : 110, 330));
    render();
    CHECK(!strcmp(pod_ui_screen_name(&U), screen) && REC.starts == starts && LOCK_DEPTH == 0);
}
static void live(void) {
    CHECK(hit(POD_A_CHIEF, CHIEF_TALK));
    swipe_to("live", false);
}
// A hold focuses this worker. Both taps of the voice note must land on that same worker.
static void focus_key(const char *id) {
    const pod_agent_t *agent = pod_model_find(&U.model, id);
    CHECK(agent);
    const pod_hit_t *key = hit(POD_A_FOLLOW, (int)(agent - U.model.agents));
    CHECK(key && !strcmp(key->id, id));
    CHECK(pro_app_touch(true, key->x + 40, key->y + 40));
    now += 600;
    CHECK(pro_app_touch(false, key->x + 40, key->y + 40));
    render();
    CHECK(top() == POD_V_AGENT && !strcmp(U.nav.stack[U.nav.depth - 1].agent, id) && !REC.active);
}
static void to_agent(int n) {
    live();
    focus_key(ROWS[n].id);
}
static void press(void) {
    const char *id = U.nav.stack[U.nav.depth - 1].agent;
    CHECK(top() == POD_V_AGENT && U.frame.hit_count == 1);
    const pod_hit_t *key = &U.frame.hits[0];
    CHECK(key->action == POD_A_FOLLOW && !strcmp(key->id, id));
    tap(POD_A_FOLLOW, key->arg);
}
static bool note(bool sending) {
    const struct pod_chief *c = &U.model.chief;
    return top() == POD_V_AGENT && c->team && c->recording && c->sending == sending &&
           !strcmp(c->direct, REC.agent) && !strcmp(U.nav.stack[U.nav.depth - 1].agent, REC.agent);
}
static bool shows(const char *text) {
    enum { K_TEXT = 1 };   // PRO_TEXT in pro_canvas.c
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, text)) return true;
    return false;
}
static_assert(A_VOICE == 9, "A_VOICE value 9 is Pod's plain voice");
static bool recording_for(const char *id) { return REC.active && REC.recording && !strcmp(REC.agent, id); }

// ---- the replays (names from test_pod_voice_gate.py) ------------------------------------------------------------
static void in_roster(void) {
    situation(); to_agent(1);
    press();
    CHECK(recording_for("a2") && pro_voice_open() && pro_voice_start_pending());
    CHECK(note(false) && !U.notice_on && !REC.reply[0]);
    CHECK(!strcmp(REC.lang, "vi") && strlen(REC.upload) == 16);   // the language setting travels with the clip
}
// The caller's id (#5666): pro_app opens Talk with the recording's upload id, and the recorder and the wire's voice.begin
// carry exactly it. With none, the recorder makes one.
static void begin_takes_the_callers_id(void) {
    situation();
    pro_voice_begin("a1", NULL, "0123456789abcdef");
    CHECK(pro_voice_open() && !strcmp(REC.upload, "0123456789abcdef") && wire_is("begin"));
    CHECK(!strcmp(CAB.wire, "begin 0123456789abcdef;"));
    pro_voice_end(false); sender_done(); pro_voice_close();
    situation(); to_agent(1);
    press();   // through pro_app: the id it opened Talk with is the one recorded, so a reply naming it is this Talk's
    CHECK(recording_for("a2") && strlen(REC.upload) == 16 && strcmp(REC.upload, "0123456789abcdef"));
    pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", REC.upload);
    CHECK(!pro_voice_open());
}
static void library_only(void) {   // an agent only the library lists: no pane, no roster row
    situation();
    pro_library_row_t lib[1] = {{"lib-7", "Library", "claude", "Mac", "idle", 5}};
    pro_app_library(lib, 1, 0, 1);
    pro_app_focus("lib-7");
    render();
    CHECK(top() == POD_V_TABS && !strcmp(U.nav.selected_key, "lib-7"));
    live();
    focus_key("lib-7");
    press();
    CHECK(recording_for("lib-7") && !U.notice_on);
}
static void roster_not_yet_refreshed(void) {   // the reconnect's agent list has not arrived: still allowed
    situation(); to_agent(0);
    pro_app_link(true, "other");           // another computer's hello; its agent list has not come yet
    render();
    press();
    CHECK(recording_for("a1") && !U.notice_on);
}
static void booting(void) {   // no machines.end yet: the gate does not wait for it
    situation(); to_agent(0);
    machines("", "");
    press();
    CHECK(recording_for("a1") && !U.notice_on);
}
static void question_agent_says_why(void) {
    situation(); to_agent(1);
    // A question arrives between DOWN and UP on the focused key.
    CHECK(pro_app_touch(true, 360, 400));
    pro_app_question("a2", "r1", "Which one?", false);
    render();
    CHECK(!hit(POD_A_TALK, 0));
    now += 80;
    CHECK(pro_app_touch(false, 360, 400));
    CHECK(!REC.active && REC.starts == 0 && top() == POD_V_AGENT);
    CHECK(U.notice_on && !strcmp(U.notice, "Answer its question first."));
}
static void offline_machine_says_why(void) {
    situation(); to_agent(1);
    machines("offline", "online");
    press();
    CHECK(!REC.active && REC.starts == 0 && top() == POD_V_AGENT);
    CHECK(U.notice_on && !strcmp(U.notice, "This computer is offline."));
}
static void busy_cable_says_why(void) {
    situation(); to_agent(0);
    press();
    mic_opens();
    press();
    CHECK(pro_voice_waiting() && note(true) && shows("Sending"));
    press();
    CHECK(REC.starts == 1 && REC.stops == 1 && note(true) && !U.notice_on);
    now += POD_SENT_WAIT_MS; pro_app_tick(); render();
    press();
    CHECK(REC.starts == 1 && REC.stops == 1 && note(true) && pro_voice_waiting() && shows("Sending"));
    // The gate must also explain a send that became busy between DOWN and UP.
    situation(); to_agent(0);
    CHECK(pro_app_touch(true, 360, 400));
    pro_voice_begin("a2", NULL, NULL);
    mic_opens();
    pro_voice_end(true);
    now += 80;
    CHECK(pro_app_touch(false, 360, 400));
    CHECK(REC.starts == 1 && !strcmp(REC.agent, "a2") && pro_voice_waiting() && !pod_ui_talking(&U));
    CHECK(U.notice_on && !strcmp(U.notice, "Still sending the last message"));
}
// #5173: the voice result is lost on the link, but the agent's turn begins after the send: its words reached it. The voice
// ends there, quietly, with nothing sent back: the Agent screen, a next press records, and no "No response yet" ever.
static void turn_start_ends_lost_result(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    press(); sender_done();
    CHECK(pro_voice_waiting() && note(true));
    pro_app_turn("a1", "started", "", 0); // the turn begins; the result never comes
    CHECK(LOCK_DEPTH == 0 && !pro_voice_open() && !pro_voice_waiting());
    render();
    CHECK(top() == POD_V_AGENT && !U.model.chief.sending && !pod_ui_talking(&U) && !U.notice_on && shows("Sent"));
    CHECK(CAB.cancels == 0 && wire_is("begin end"));
    now += 70000; pro_app_tick(); render();
    CHECK(!U.notice_on && CAB.cancels == 0 && top() == POD_V_AGENT);
    press();                              // the next press starts a new voice
    CHECK(REC.starts == 2 && recording_for("a1") && pro_voice_open() && !U.notice_on);
}
// The lost result arriving after all, after that quiet end, changes nothing: no Working of its own, no notice, no voice.
static void late_result_after_turn_start(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    press(); sender_done();
    CHECK(pro_voice_waiting() && note(true) && wire_is("begin end"));
    pro_app_turn("a1", "started", "", 0);
    pro_app_voice_result(PRO_VOICE_OK, "a1", NULL);
    CHECK(LOCK_DEPTH == 0 && !pro_voice_open() && top() == POD_V_AGENT && !U.notice_on);
    CHECK(!pod_model_find(&U.model, "a1")->sent);
    pro_app_voice_result(PRO_VOICE_ERROR, "Voice failed", NULL);
    CHECK(LOCK_DEPTH == 0 && !pro_voice_open() && top() == POD_V_AGENT && !U.notice_on);
}
// No turn of the voice's agent after the send: another agent's turn, or a heartbeat of a turn that was running before the
// press, is not its words arriving. The 65 s wait still says so.
static void no_turn_start_still_times_out(void) {
    situation(); to_agent(0);
    pro_app_turn("a1", "started", "", 0);   // a1 was already working
    render();
    press(); mic_opens();
    press(); sender_done();
    CHECK(pro_voice_waiting());
    pro_app_turn("a1", "started", "", 0);   // the running turn's heartbeat
    pro_app_turn("a2", "started", "", 0);   // another agent
    CHECK(LOCK_DEPTH == 0 && pro_voice_open() && pro_voice_waiting());
    now += 64000; pro_app_tick();
    CHECK(pro_voice_open() && !U.notice_on);
    now += 1000; pro_app_tick();
    CHECK(!pro_voice_open() && CAB.cancels == 1 && U.notice_on && !strcmp(U.notice, "No response yet. Check Harness on your computer."));
}
static void library_only_after_message_view(void) {   // a notice on screen (the old MESSAGE view) strands nothing
    situation(); to_agent(0);
    pro_app_notice("Something else");
    CHECK(U.notice_on);
    press();
    CHECK(recording_for("a1"));
}
static void not_connected(void) {
    situation(); to_agent(1);
    pro_app_link(false, NULL);
    render();
    pro_app_link(true, "mac");            // the link is back but the session's machine and agent data are gone
    pro_app_link(false, NULL);
    CHECK(!strcmp(pro_app_voice_block_reason("a2"), "Not connected"));
    CHECK(!REC.active);
}

// ---- the rest of the lifecycle ----------------------------------------------------------------------------------
// A start that the recorder refuses: Talk is left and a notice says so.
static void refused_start(void) {
    situation(); to_agent(0);
    REC.refuse = true;
    press();
    CHECK(top() == POD_V_AGENT && !pro_voice_open() && U.notice_on && !strcmp(U.notice, "Can't talk right now"));
}
// The recipient's tile shows the receipt. Only the worker's actual turn makes it Working.
static void send_and_reply(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    CHECK(!pro_voice_start_pending());
    press();
    CHECK(REC.stops == 1 && pro_voice_waiting() && pro_voice_open() && note(true) && shows("Sending"));
    sender_done();
    pro_app_voice_result(PRO_VOICE_OK, "a1", REC.upload);
    CHECK(!pro_voice_open() && !pro_voice_waiting() && CAB.cancels == 0 && wire_is("begin end"));
    const pod_agent_t *sent = pod_model_find(&U.model, "a1");
    CHECK(sent && !sent->sent && pod_model_eff(&U.model, sent) != POD_WORKING);
    pro_app_tick(); render();
    CHECK(top() == POD_V_AGENT && !pod_ui_talking(&U) && !U.model.chief.sending && shows("Sent") && !shows("Sending"));
    pro_app_turn("a1", "started", "", 0);
    CHECK(top() == POD_V_AGENT && pod_model_eff(&U.model, sent) == POD_WORKING);
    render();
    press();                               // the next recording starts
    CHECK(REC.starts == 2 && recording_for("a1"));
}
// A voice.error becomes a notice (owner decision 2) and frees the next start.
static void error_is_a_notice(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    press(); sender_done();
    pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", NULL);
    CHECK(!pro_voice_open() && U.notice_on && !strcmp(U.notice, "Didn't catch that") && top() == POD_V_AGENT);
    CHECK(!pod_model_find(&U.model, "a1")->sent);   // nothing was sent: the state is the daemon's
}
// An error that arrives while the mic is still open ends the recording; nothing goes back to the daemon.
static void error_mid_recording(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    pro_app_voice_result(PRO_VOICE_ERROR, "Quota", NULL);
    CHECK(!pro_voice_open() && REC.aborts == 1 && REC.aborts_quiet == 1 && top() == POD_V_AGENT && U.notice_on);
}
// R12: stopped before the recorder ever started = nothing recorded, "Not sent".
static void unsend(void) {
    situation(); to_agent(0);
    press();
    CHECK(pro_voice_start_pending());
    press();
    CHECK(!pro_voice_open() && REC.aborts == 1 && CAB.cancels == 0);
    pro_app_tick(); render();
    CHECK(top() == POD_V_AGENT && !pod_ui_talking(&U) && shows("Not sent") && !shows("Sending"));
    sender_done();
    CHECK(wire_is("begin abort"));   // the daemon is told once, by the recorder
}
// Back out of Talk while recording: discard and tell the daemon, once.
static void back_discards(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    pro_app_button_press();
    CHECK(!pro_voice_open() && REC.aborts == 1 && CAB.cancels == 0 && !pod_ui_talking(&U));
    sender_done();
    CHECK(wire_is("begin abort"));
}
// R13: the 600 s cap ends the recording and leaves the tile while its result is in flight.
static void capped_note(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    uint32_t t0 = now;
    now = t0 + 599000; pro_app_tick();
    CHECK(pro_voice_open() && !pro_voice_waiting() && note(false));
    now = t0 + 600000; pro_app_tick();
    CHECK(REC.stops == 1 && pro_voice_waiting() && top() == POD_V_AGENT && !pod_ui_talking(&U) && !U.model.chief.sending);
    sender_done();
    CHECK(wire_is("begin end"));
}
// #5643: Chief now takes questions. The cap releases the worker's screen while its receipt is outstanding.
// A tap on the light must not start a question under the old upload's 65 s timeout.
static void no_ask_while_the_reply_waits(void) {
    capped_note();
    const uint32_t sent = now;
    pro_app_asks_on(true);
    render();
    CHECK(U.voice_out && !hit(POD_A_PET, 0) && U.frame.asks == POD_ASKS_OFF);
    swipe_to("live", true);
    swipe_to("chief", true);
    const uint32_t waits[] = {POD_SENT_WAIT_MS, 64000};
    for (unsigned i = 0; i < 2; i++) {
        now = sent + waits[i]; pro_app_tick(); render();
        tap(POD_A_CHIEF, CHIEF_TALK);
        CHECK(pro_voice_waiting() && U.voice_out && !pod_ui_talking(&U) && !U.model.chief.thinking);
        CHECK(REC.starts == 1 && !CAB.asks && !CAB.questions && !U.notice_on && wire_is("begin end"));
    }
    now = sent + 65000; pro_app_tick(); render();
    CHECK(!pro_voice_open() && !U.voice_out && U.notice_on && !strcmp(U.notice, "No response yet. Check Harness on your computer."));
    CHECK(CAB.cancels == 1 && wire_is("begin end cancel"));
    tap(POD_A_CHIEF, CHIEF_TALK);
    CHECK(REC.starts == 2 && recording_for("@chief") && !REC.reply[0]);
}
static void cap_and_reply_wait(void) {
    // Once the tile has closed, a receipt still marks the worker as Working until its own turn arrives.
    capped_note();
    pro_app_voice_result(PRO_VOICE_OK, "a1", REC.upload);
    CHECK(!pro_voice_open() && !pro_voice_waiting() && CAB.cancels == 0 && wire_is("begin end"));
    const pod_agent_t *sent = pod_model_find(&U.model, "a1");
    CHECK(sent && sent->sent && pod_model_eff(&U.model, sent) == POD_WORKING);
    pro_app_turn("a1", "started", "", 0);
    CHECK(top() == POD_V_AGENT && !sent->sent && pod_model_eff(&U.model, sent) == POD_WORKING);

    capped_note();
    now += 64000; pro_app_tick();
    CHECK(pro_voice_open() && !U.notice_on);
    now += 1000; pro_app_tick();
    CHECK(!pro_voice_open() && CAB.cancels == 1 && U.notice_on && !strcmp(U.notice, "No response yet. Check Harness on your computer."));
    CHECK(wire_is("begin end cancel"));   // the clip went: one cancel names it
}
// At the cap there is no active tile, but the old upload still owns a 65 s reply timer.
static void capped_note_changes_host(void) {
    capped_note();
    pro_app_chief_disconnect();
    pro_app_link(true, "other");
    pro_app_chief_ready();
    CHECK(!pro_voice_open() && !pro_voice_waiting());
    now += 65000; pro_app_tick(); render();
    CHECK(!U.notice_on && CAB.cancels == 0 && wire_is("begin end"));
    tap(POD_A_CHIEF, CHIEF_TALK);
    CHECK(REC.starts == 2 && recording_for("@chief"));
}
// R13: a recorder that stopped by itself (mic failed, DMA overrun) is aborted with a notice, not left on Talk.
static void recorder_died(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    REC.abort = true; sender_done();       // the capture task gave up and the sender finalised the abort
    now += 300; pro_app_tick();            // not yet: the 700 ms rule
    CHECK(pro_voice_open());
    now += 500; pro_app_tick();
    CHECK(!pro_voice_open() && CAB.cancels == 0 && wire_is("begin abort") && top() == POD_V_AGENT);   // told once, by the sender
    CHECK(U.notice_on && !strcmp(U.notice, "Recording stopped. Please try again."));
}
// The mic never opens: the start guard gives up instead of waiting for ever.
static void mic_never_opens(void) {
    situation(); to_agent(0);
    press();
    now += 5100; pro_app_tick();
    CHECK(!pro_voice_open() && REC.aborts == 1 && top() == POD_V_AGENT && U.notice_on);
}
// Review Focus 3: the link dropping while a Live note is recording.
static void voice_link_drop_ends_talk(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    CHECK(note(false));
    int cancels = CAB.cancels;
    pro_app_link(false, NULL);
    pro_app_tick();
    CHECK(top() == POD_V_TABS && !pod_ui_talking(&U));        // Home, as the round dial while not connected
    CHECK(!pro_voice_open() && !pro_voice_waiting());          // nothing waits for ever
    CHECK(REC.aborts == 1 && REC.aborts_quiet == 1);           // the recorder is told, and sends nothing (the cable is dead)
    CHECK(CAB.cancels == cancels);                             // and no voice.abort goes to a dead link
    // Reconnect: the next recording starts clean.
    sender_done();
    pro_app_link(true, "mac");
    pro_app_agents(ROWS, 3, false, true);
    machines("online", "online");
    pro_app_chief_ready();
    render();
    to_agent(0);
    press();
    CHECK(recording_for("a1"));
}
// The same while a clip is waiting for its reply.
static void voice_link_drop_while_waiting(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    press(); sender_done();
    CHECK(pro_voice_waiting());
    pro_app_link(false, NULL);
    CHECK(!pro_voice_open() && !pro_voice_waiting());
    now += 70000; pro_app_tick();
    CHECK(CAB.cancels == 0 && !U.notice_on);                   // no stale 65 s timeout fires afterwards
}
// The devices restarted under a voice: pro_cable ends its link and the voice (pro_voice_link_lost) but not the screen,
// which holds the agent for the new daemon's welcome. Talk ends at the next tick, back on the agent, the mic closed with
// nothing sent and no notice; a clip waiting for its reply leaves no stale timeout; a card's Reply ends on its page.
static void restart_lost(void) { CAB.dead = true; pro_voice_link_lost(); }   // the link only: pro_app stays linked
static void restart_ends_talk(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    CHECK(note(false));
    restart_lost();
    pro_app_tick();
    CHECK(top() == POD_V_AGENT && !pod_ui_talking(&U) && !U.notice_on);
    CHECK(!pro_voice_open() && REC.aborts == 1 && REC.aborts_quiet == 1 && CAB.cancels == 0);
    sender_done();
    CAB.dead = false;   // the new daemon's welcome: the next recording starts clean
    press();
    CHECK(recording_for("a1"));
}
static void restart_while_waiting(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    press(); sender_done();
    CHECK(pro_voice_waiting());
    restart_lost();
    CHECK(!pro_voice_open() && !pro_voice_waiting());
    CAB.dead = false;
    now += 70000; pro_app_tick(); render();
    CHECK(CAB.cancels == 0 && !U.notice_on && top() == POD_V_AGENT);
}
// Talk on screen with the recorder gone (a drop that came without a link_lost) leaves Talk at the next step.
static void talk_over_in_tick(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    CHECK(recording_for("a1") && note(false));
    pro_voice_close();
    pro_app_tick();
    CHECK(top() == POD_V_AGENT && !pod_ui_talking(&U));
}

// M2: the render task's tick lands between every step of pro_voice_begin (a hook inside pro_voice.c). The tick is far
// past every limit (so any step it judged would discard), yet a begin in flight is never discarded and never orphaned.
static int STEPS_SEEN;
static bool HOOK_ON;
static int STEP_AT;              // another task acts at this step of pro_voice_begin: STEP_DO
static void (*STEP_DO)(void);
void pro_voice_test_step(int step) {
    if (step == STEP_AT) STEP_DO();
    if (!HOOK_ON) return;
    STEPS_SEEN |= 1 << step;
    pro_voice_tick(now + 20000);
    CHECK(CAB.cancels == 0 && REC.aborts == 0);   // no discard mid-begin
}
static void begin_is_atomic_to_the_tick(void) {
    situation();
    STEPS_SEEN = 0; HOOK_ON = true; REC.tick_inside = true;
    pro_voice_begin("a1", NULL, NULL);
    HOOK_ON = false; REC.tick_inside = false;
    CHECK(STEPS_SEEN == 0x3e);                         // steps 1..5 all interleaved
    CHECK(pro_voice_open() && REC.active && REC.recording && !strcmp(REC.agent, "a1"));
    CHECK(CAB.cancels == 0 && REC.aborts == 0 && !U.notice_on);
    // A start the recorder refuses, ticked the same way, closes cleanly and the next begin is not blocked.
    pro_voice_close(); sender_done();
    REC.aborts = REC.aborts_quiet = 0; REC.refuse = true; STEPS_SEEN = 0; HOOK_ON = true;
    pro_voice_begin("a1", NULL, NULL);
    HOOK_ON = false;
    CHECK(!pro_voice_open() && !REC.active && REC.starts == 1);
    REC.refuse = false;
    pro_voice_begin("a1", NULL, NULL);
    CHECK(pro_voice_open() && REC.active && REC.starts == 2);
    // A link drop that lands while the recorder is starting must not leave the microphone streaming.
    pro_voice_close(); sender_done();
}
static void link_lost_mid_start_leaves_no_stream(void) {
    situation();
    HOOK_ON = false;
    REC.tick_inside = false;
    // Drop the link from inside pro_rec_start (the cable_link task against the touch task's begin).
    pro_test_in_start = pro_voice_link_lost;
    pro_voice_begin("a1", NULL, NULL);
    pro_test_in_start = NULL;
    CHECK(!pro_voice_open());
    CHECK(!REC.recording && REC.aborts >= 1);          // the stream that began mid-drop was aborted afterwards
}
static void button_discards(void) { pro_voice_end(false); }
static void cable_drops(void) { CAB.dead = true; pro_voice_link_lost(); }   // pro_cable ends its session, then tells pro_app
// After a clip that went and was answered, the side button lands at each step of the next begin: the daemon hears one
// voice.abort, for the new clip, and nothing about the one before. A cable that drops instead hears nothing more.
static void discard_mid_begin(void) {
    for (int step = 2; step <= 5; step++) {
        situation(); to_agent(0);
        press(); mic_opens(); press(); sender_done();
        CHECK(note(true) && wire_is("begin end"));
        pro_app_voice_result(PRO_VOICE_OK, "a1", NULL);
        CAB.wire[0] = 0;
        STEP_AT = step; STEP_DO = button_discards;
        pro_voice_begin("a1", NULL, NULL);
        STEP_AT = 0;
        sender_done();
        CHECK(!pro_voice_open() && REC.starts == 2 && wire_is("begin abort"));
    }
    situation();
    STEP_AT = 4; STEP_DO = cable_drops;
    pro_voice_begin("a1", NULL, NULL);
    STEP_AT = 0;
    sender_done();
    CHECK(!pro_voice_open() && REC.starts == 1 && wire_is("begin"));
}
// After a clip that went and was answered, the recorder still says its microphone opened: a begin still being assembled
// reads as pending at each of its steps, and after it returns until the new clip's microphone opens.
static void pending_now(void) { CHECK(pro_voice_start_pending()); }
static void pending_mid_begin(void) {
    for (int step = 2; step <= 4; step++) {
        situation(); to_agent(0);
        press(); mic_opens(); press(); sender_done();
        CHECK(note(true) && wire_is("begin end"));
        pro_app_voice_result(PRO_VOICE_OK, "a1", NULL);
        CHECK(REC.mic_tried);
        STEP_AT = step; STEP_DO = pending_now;
        pro_voice_begin("a1", NULL, NULL);
        STEP_AT = 0;
        CHECK(pro_voice_open() && pro_voice_start_pending());
        mic_opens();
        CHECK(!pro_voice_start_pending());
    }
}

// An update and voice must exclude each other, even if the offer wins mid-start.
static void offer_update(void) { CHECK(pro_app_begin_update_gate()); }
static void chief_update_gate(void) {
    situation();
    offer_update();
    const char *reason = pro_app_voice_block_reason("@chief");
    CHECK(!pod_ui_updating(&U) && reason && !strcmp(reason, "Updating"));
    tap(POD_A_CHIEF, CHIEF_TALK);
    CHECK(!pro_voice_open() && !REC.starts && !pod_ui_talking(&U) && U.notice_on && !strcmp(U.notice, "Updating"));
    pro_app_end_update_gate();
    now += 3001; pro_app_tick(); render();
    CHECK(!pro_app_voice_block_reason("@chief") && !U.notice_on);
    tap(POD_A_CHIEF, CHIEF_TALK);
    CHECK(recording_for("@chief") && !pro_app_begin_update_gate());
    mic_opens();
    CHECK(!pro_app_begin_update_gate() && !pro_app_voice_block_reason("@chief"));
    situation();
    STEP_AT = 1; STEP_DO = offer_update;
    tap(POD_A_CHIEF, CHIEF_TALK);
    STEP_AT = 0;
    sender_done();
    CHECK(!pro_voice_open() && !pod_ui_talking(&U) && REC.starts == 1 && wire_is("begin abort"));
    pro_app_end_update_gate();
}

// A session change at any point in voice.begin must close the mic before the next tap.
static void chief_interrupted_start(void) {
    for (int lock = 0; lock <= 1; lock++) {
        for (int step = 1; step <= 5; step++) {
            situation();
            STEP_AT = step; STEP_DO = lock ? pro_app_host_sleep : pro_app_chief_disconnect;
            tap(POD_A_CHIEF, CHIEF_TALK);
            STEP_AT = 0;
            CHECK(!pro_voice_open() && !REC.recording && !U.model.chief.recording && !U.notice_on);
            sender_done();
            CHECK(!REC.stops && !CAB.cancels && (!CAB.wire[0] || wire_is("begin") || (lock && wire_is("begin abort"))));
            CHECK(lock ? pro_app_asleep() : !U.model.chief.enabled);
            if (lock) pro_app_host_wake();
            else pro_app_chief_ready();
            render();
            tap(POD_A_CHIEF, CHIEF_TALK);
            CHECK(recording_for("@chief") && pro_voice_start_pending() && U.model.chief.recording);
        }
    }
}

// The cable can still name the previous upload while the next recorder starts (#5666, #5804).
// Exercise the app's own guard before the new voice.begin reaches the wire, then during recording.
static char previous_upload[24];
static void late_replies(void) {
    CHECK(pro_voice_open() && U.model.chief.recording);
    if (STEP_AT) {
        CHECK(REC.starts == 1 && !CAB.wire[0]);
        STEP_AT = 0;
    }
    pro_app_voice_result(PRO_VOICE_OK, "a1", previous_upload);
    pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", previous_upload);
    CHECK(pro_voice_open() && U.model.chief.recording && !U.model.chief.thinking && !U.notice_on);
}
static void chief_after_note(void) {
    enum { REACHED, CANCELLED, REFUSED };
    for (int end = REACHED; end <= REFUSED; end++) {
        situation(); to_agent(0);
        press(); mic_opens();
        CHECK(recording_for("a1") && note(false));
        snprintf(previous_upload, sizeof previous_upload, "%s", REC.upload);
        if (end == REACHED) {
            press(); sender_done();
            pro_app_turn("a1", "started", "", 0);
            CHECK(wire_is("begin end"));
        } else {
            if (end == CANCELLED) pro_app_button_press();
            else pro_app_voice_result(PRO_VOICE_ERROR, "Quota", previous_upload);
            sender_done();
            CHECK(wire_is(end == CANCELLED ? "begin abort" : "begin"));
        }
        CHECK(!pro_voice_open() && !pod_ui_talking(&U));
        pro_app_button_press();   // focused worker to Live
        pro_app_button_press();   // Live to Chief
        now += 3001; pro_app_tick(); render();   // the old error has expired
        CHECK(!strcmp(pod_ui_screen_name(&U), "chief") && !U.notice_on);
        CAB.wire[0] = 0;
        STEP_AT = 2; STEP_DO = late_replies;
        tap(POD_A_CHIEF, CHIEF_TALK);
        CHECK(STEP_AT == 0);
        CHECK(recording_for("@chief") && REC.starts == 2 && !REC.reply[0] && strcmp(REC.upload, previous_upload));
        mic_opens();
        late_replies();
        CHECK(recording_for("@chief") && wire_is("begin"));
        tap(POD_A_CHIEF, CHIEF_SEND); sender_done();
        CHECK(pro_voice_waiting() && wire_is("begin end"));
        pro_app_voice_result(PRO_VOICE_OK, "", REC.upload);
        CHECK(!pro_voice_open() && !pod_ui_talking(&U) && U.model.chief.thinking && !U.notice_on);
    }
}

static void request_for(const char *agent) {
    pro_app_needs_on(true, true);
    const pod_agent_t *a = pod_model_find(&U.model, agent);
    ht_need_t r = {.id = "c1", .text = "Ship it?", .kind = HT_NEED_CARD, .act = HT_NEED_VOICE, .take = true};
    snprintf(r.agent, sizeof r.agent, "%s", agent);
    snprintf(r.name, sizeof r.name, "%s", a ? a->name : "Zulu");
    snprintf(r.engine, sizeof r.engine, "%s", a ? a->engine : "codex");
    pro_app_needs(&r, 1);
}

// ---- Decisions and the question badge in Live ------------------------------------------------------------------
// Selecting a row asks Chief to read that question. Only completed playback can invite spoken dictation.
static void spoken_decision(void) {
    for (int from_live = 0; from_live <= 1; from_live++) {
        situation();
        request_for("a2");
        if (from_live) live();
        else swipe_to("decisions", true);
        const pod_hit_t *row = hit(POD_A_NEED, 0);
        CHECK(row && !strcmp(row->id, "c1") && !pod_ui_card_up(&U) && !REC.starts);
        CHECK(from_live ? shows("?") : shows("Bravo") && shows("Ship it?"));
        tap(POD_A_NEED, 0);
        CHECK(CAB.questions == 1 && !strcmp(CAB.question, "c1") && !CAB.opens && !CAB.confirms);
        CHECK(U.model.chief.thinking && !strcmp(pod_ui_screen_name(&U), "chief") && !REC.starts);
        pro_app_chief("chief.answer", 91, "Bravo asks, Ship it?", "", "", "", "", 1, "Bravo", "Ship it?", false);
        const uint8_t pcm[4] = {0};
        CHECK(pro_app_chief_audio(91, 0, 4, pcm, 2) == 2);
        now += 500; pro_app_tick();
        CHECK(!REC.starts && !pro_voice_open());
        CHECK(pro_app_chief_audio(91, 2, 4, pcm + 2, 2) == 4);
        pro_app_tick();
        now += 179; pro_app_tick();
        CHECK(!REC.starts && !pro_voice_open());
        now++; pro_app_tick(); render();
        CHECK(REC.starts == 1 && recording_for("@chief") && !REC.reply[0] && wire_is("begin"));
        CHECK(!strcmp(U.model.chief.asker, "Bravo") && !strcmp(U.model.chief.question, "Ship it?"));
        mic_opens();
        pro_app_needs(NULL, 0);
        now += 1000; pro_app_tick(); render();
        CHECK(recording_for("@chief") && !REC.aborts && !CAB.confirms);
        tap(POD_A_CHIEF, CHIEF_SEND);
        sender_done();
        CHECK(REC.stops == 1 && pro_voice_waiting() && U.model.chief.sending && wire_is("begin end"));
        // A worker starting on its own is never a receipt for a question directed to Chief.
        pro_app_turn("a2", "started", "", 0);
        now += 1000; pro_app_tick();
        CHECK(pro_voice_waiting() && !CAB.cancels && !CAB.confirms && !U.notice_on);
        pro_app_voice_result(PRO_VOICE_OK, "", REC.upload);
        CHECK(!pro_voice_open() && U.model.chief.thinking && !CAB.confirms);
    }
}

// A muted priority with no list entry can be read and replied to directly from Decisions.
static void read_priority(void) {
    swipe_to("decisions", true);
    CHECK(shows("Bravo") && shows("Ship it?"));
    tap(POD_A_CHIEF, CHIEF_REVIEW);
    CHECK(U.model.chief.reading && shows("Bravo") && shows("Ship it?") && hit(POD_A_CHIEF, CHIEF_REPLY));
    CHECK(!pro_voice_open() && !CAB.questions && !CAB.confirms && !CAB.opens);
}
static void pinned_question(void) {
    situation();
    CHECK(pro_app_touch(true, 360, 330));
    now += 600;
    CHECK(pro_app_touch(false, 360, 330));
    CHECK(U.model.chief.quiet && !REC.starts);
    pro_app_chief_focus(23, "question", "Bravo", "Ship it?", "c1", true, 1, 0, 0, 0);
    render();
    read_priority();
}
static void dictate(void) {
    tap(POD_A_CHIEF, CHIEF_REPLY);
    CHECK(recording_for("@chief") && !strcmp(REC.reply, "23") && !CAB.confirms && !U.notice_on);
    CHECK(!strcmp(U.model.chief.asker, "Bravo") && !strcmp(U.model.chief.question, "Ship it?"));
    mic_opens();
    REC.speaking = true;
    now += 100; pro_app_tick();
    REC.speaking = false;
}
// The cap closes Live before the host acknowledges the note. A second question would
// otherwise be accepted and the answer discarded by the still-open upload.
static void decision_during_upload(void) {
    for (int from_live = 0; from_live <= 1; from_live++) {
        capped_note();
        request_for("a2");
        render();
        swipe_to("live", true);
        if (!from_live) {
            swipe_to("chief", true);
            swipe_to("decisions", true);
        }
        tap(POD_A_NEED, 0);
        CHECK(!CAB.questions && !U.model.chief.thinking && pro_voice_waiting() && U.notice_on);
        CHECK(!strcmp(U.notice, "Still sending") && !CAB.cancels && wire_is("begin end"));
        pro_app_voice_result(PRO_VOICE_OK, "a1", REC.upload);
        now = U.notice_until; pro_app_tick(); render();
        CHECK(!pro_voice_open() && !U.notice_on);
        tap(POD_A_NEED, 0);
        CHECK(CAB.questions == 1 && !strcmp(CAB.question, "c1") && U.model.chief.thinking);
        pro_app_chief("chief.answer", 93, "Bravo asks, Ship it?", "", "", "", "", 1, "Bravo", "Ship it?", false);
        CHECK(!U.model.chief.thinking && !strcmp(U.model.chief.question, "Ship it?"));
    }
}

static void withdraw_decisions(void) { pro_app_needs_on(false, false); }
static void decision_access_lost(void) {
    for (int step = 1; step <= 5; step++) {
        pinned_question();
        pro_app_needs_on(true, true);
        STEP_AT = step; STEP_DO = withdraw_decisions;
        tap(POD_A_CHIEF, CHIEF_REPLY);
        STEP_AT = 0;
        CHECK(!pro_voice_open() && !REC.recording && !U.model.chief.recording && !U.notice_on);
        sender_done();
        CHECK(wire_is("begin abort") && !U.model.chief.question[0] && !CAB.confirms);
    }

    pinned_question();
    pro_app_needs_on(true, true);
    dictate();
    pro_app_needs_on(false, false);
    pro_app_tick(); render();
    CHECK(!REC.recording && !pro_voice_open() && !pod_ui_talking(&U));
    CHECK(!U.model.chief.focus.id && !U.model.chief.question[0] && !U.model.chief.asker[0]);
    sender_done();
    CHECK(!CAB.confirms && !REC.stops && wire_is("begin abort"));

    pinned_question();
    pro_app_needs_on(true, true);
    dictate();
    tap(POD_A_CHIEF, CHIEF_SEND);
    sender_done();
    pro_app_voice_result(PRO_VOICE_OK, "", REC.upload);
    pro_app_chief("chief.answer", 94, "Hold off.", "Bravo", "", "", "", 1, "", "", true);
    render();
    CHECK(U.model.chief.proposal == 94 && hit(POD_A_CHIEF, CHIEF_CONFIRM));
    withdraw_decisions();
    render();
    CHECK(!U.model.chief.proposal && !hit(POD_A_CHIEF, CHIEF_CONFIRM) && !CAB.confirms);
    CHECK(!U.model.chief.voice_reply && !U.model.chief.text[0] && U.model.chief.quiet);

    // Turning off decisions must leave an ordinary voice note alone.
    situation();
    pro_app_needs_on(true, true);
    to_agent(0);
    press(); mic_opens();
    pro_app_needs_on(false, false);
    pro_app_tick();
    CHECK(recording_for("a1") && !REC.aborts);
}

static void pinned_reply_review(void) {
    pinned_question();
    STEP_AT = 1; STEP_DO = pro_app_tick;
    dictate();
    STEP_AT = 0;
    pro_app_chief_focus(24, "question", "Alpha", "Wait?", "c2", true, 1, 0, 0, 0);
    now += 1000; pro_app_tick(); render();
    CHECK(recording_for("@chief") && !strcmp(REC.reply, "23") && !REC.aborts && !CAB.confirms);
    CHECK(!strcmp(U.model.chief.asker, "Bravo") && !strcmp(U.model.chief.question, "Ship it?"));
    tap(POD_A_CHIEF, CHIEF_SEND);
    sender_done();
    CHECK(pro_voice_waiting() && REC.stops == 1 && wire_is("begin end") && !CAB.confirms);
    pro_app_voice_result(PRO_VOICE_OK, "", REC.upload);
    CHECK(!pro_voice_open() && !pod_ui_talking(&U) && U.model.chief.thinking && !U.notice_on);
    pro_app_chief("chief.answer", 92, "Ship today.", "Bravo", "", "", "", 1, "", "", false);
    render();
    CHECK(shows("Bravo") && shows("Ship today.") && shows("Send") && !shows("Alpha") && !CAB.confirms);
    CHECK(!pod_model_find(&U.model, "a2")->sent);
    tap(POD_A_CHIEF, CHIEF_CONFIRM);
    CHECK(CAB.confirms == 1 && CAB.confirmed == 92 && !CAB.opens && !hit(POD_A_CHIEF, CHIEF_CONFIRM));
}
static void pinned_reply_retry(void) {
    static const char *const errors[] = {"Didn't catch that", "Quota"};
    for (unsigned i = 0; i < 2; i++) {
        pinned_question();
        dictate();
        tap(POD_A_CHIEF, CHIEF_SEND);
        sender_done();
        CHECK(pro_voice_waiting() && wire_is("begin end"));
        pro_app_voice_result(PRO_VOICE_ERROR, errors[i], REC.upload);
        render();
        CHECK(!pro_voice_open() && !pod_ui_talking(&U) && !U.model.chief.thinking && !CAB.confirms);
        CHECK(U.notice_on && !strcmp(U.notice, errors[i]) && U.notice_until == now + 3000 && shows(errors[i]));
        now += 3000; pro_app_tick(); render();
        CHECK(!U.notice_on);
        read_priority();
        dictate();
        CHECK(REC.starts == 2 && !CAB.cancels && !CAB.confirms);
    }
}
static void pinned_reply_cancel(void) {
    pinned_question();
    dictate();
    pro_app_button_press();
    CHECK(!pro_voice_open() && !pod_ui_talking(&U) && !REC.recording && !U.notice_on);
    sender_done();
    CHECK(!REC.stops && !CAB.cancels && wire_is("begin abort"));
    render();
    read_priority();
    dictate();
    CHECK(REC.starts == 2 && !CAB.confirms);
}

// The side button can land before pro_voice_begin claims the mic, or after the recorder has started.
static void back_at_start(void) {
    CHECK(LOCK_DEPTH == 0 && pod_ui_talking(&U));
    STEP_AT = 0;
    pro_app_button_press();
}
static void button_during_start(void) {
    enum { TALK, DECISION, LIVE, FOCUSED };
    static const char *const names[] = {"Chief", "Decisions", "Live", "focused worker"};
    for (int path = TALK; path <= FOCUSED; path++) {
        for (int step = 1; step <= 5; step++) {
            fprintf(stderr, "Side button during %s startup, step %d\n", names[path], step);
            if (path == DECISION) pinned_question();
            else {
                situation();
                if (path == LIVE) live();
                if (path == FOCUSED) to_agent(0);
            }
            STEP_AT = step; STEP_DO = back_at_start;
            if (path == TALK) tap(POD_A_CHIEF, CHIEF_TALK);
            if (path == DECISION) tap(POD_A_CHIEF, CHIEF_REPLY);
            if (path == LIVE) tap(POD_A_FOLLOW, 0);
            if (path == FOCUSED) press();
            CHECK(!STEP_AT && !LOCK_DEPTH && !U.notice_on && !pod_ui_talking(&U) && !U.model.chief.sending);
            CHECK(REC.starts == 1 && !strcmp(REC.agent, path == LIVE || path == FOCUSED ? "a1" : "@chief"));
            CHECK(!strcmp(REC.reply, path == DECISION ? "23" : ""));
            CHECK(!pro_voice_open() && !pro_voice_waiting() && !pro_voice_start_pending() && !REC.recording);
            // Check before sender_done can close the mic. Only the sender counts aborts on the wire.
            CHECK(REC.abort && !REC.quiet && !REC.stops && !CAB.cancels && !CAB.confirms);
            sender_done();
            pro_app_tick(); render();
            CHECK(wire_is("begin abort") && !U.voice_out && !U.notice_on);
            now += 65000; pro_app_tick(); render();
            CHECK(!pro_voice_open() && !pod_ui_talking(&U) && !REC.active && !U.notice_on && wire_is("begin abort"));
        }
    }
}

// ---- Direct replies from the shared card controller (#4725) -----------------------------------------------------
// Pro no longer renders the card. Exercise the real controller and gate without inventing touch targets.
static void card_for(const char *agent) {
    request_for(agent);
    pod_card_res_t result;
    const ht_needs_guard_t guard = pod_card_guard(&U.model, U.ota, pod_ui_talking(&U), U.down, U.touched, U.last_touch_ms, now);
    CHECK(pod_card_take(&U.model, &U.nav.card, &guard, now, &result));
    CHECK(pod_ui_card_up(&U));
    now += HT_NEEDS_DEAD_MS;
    CHECK(!ht_needs_dead(&U.model.needs, now, now));
}
static const char *page_id(void) { const ht_need_t *p = ht_needs_page(&U.model.needs); return p ? p->id : ""; }
// c1 is available again, no Reply and no send out.
static bool on_page(void) { return pod_ui_card_up(&U) && !pod_ui_replying(&U) && !strcmp(page_id(), "c1") && !U.model.needs.sending[0]; }
static void card_action(pod_action_t action, pod_effect_t expected) {
    pod_card_res_t result;
    pro_app_lock();
    CHECK(pod_card_act(&U.model, &U.nav.card, action, "c1", now, &result));
    CHECK(result.out.fx == expected);
    settle(result.out);
    leave();
    CHECK(LOCK_DEPTH == 0);
}
static void reply(void) { card_action(POD_A_NEED_REPLY, POD_FX_VOICE_BEGIN); }
static void send_reply(void) { card_action(POD_A_TALK, POD_FX_VOICE_END); }
static void reply_sent(const char *agent) {
    live();
    now += HT_NEEDS_QUIET_MS;
    card_for(agent);
    reply();
    CHECK(recording_for(agent) && !strcmp(REC.reply, "c1"));
    mic_opens();
    send_reply();
    sender_done();
    CHECK(pro_voice_waiting() && wire_is("begin end"));
}

static void reply_gate(void) {
    // A row allowing voice can take a reply even when the corresponding plain message would be refused.
    static const char *const started[] = {"a2", "a4", "a5", "zz"};
    static const char *const blocked[] = {"Answer its question first.", "Choose an agent pane.", "See it in ChatGPT", NULL};
    for (unsigned i = 0; i < 4; i++) {
        situation();
        pro_agent_row_t rows[5] = {ROWS[0], ROWS[1], ROWS[2], {"a4", "Delta", "terminal", "m-a", "Mac", NULL, 0},
                                   {"a5", "Echo", "codex", "m-a", "Mac", "codex", POD_CAP_V}};
        pro_app_agents(rows, 5, false, true);
        card_for(started[i]);
        pro_app_question("a2", "r1", "Ship it?", true);
        const char *reason = pro_app_voice_block_reason(started[i]);
        CHECK(blocked[i] ? reason && !strcmp(reason, blocked[i]) : !reason);
        reply();
        CHECK(recording_for(started[i]) && !strcmp(REC.reply, "c1") && pod_ui_replying(&U) && !U.notice_on);
    }
    // Refused only for the link, an update and the computer: back on the page, the reason in the pill. The link's has no
    // pill: the unlinked Home says so, as the round dial's does.
    static const char *const why[] = {NULL, "Updating", "This computer is offline.", "Link this computer in Harness."};
    for (unsigned i = 0; i < 4; i++) {
        situation();
        card_for("a2");
        // The cable drops between the tap's lift and the gate. The drop closes the card, so it is put back to reach the
        // gate, which refuses on pro_app's own link.
        if (i == 0) { pro_app_link(false, NULL); U.model.linked = true; card_for("a2"); }
        if (i == 1) CHECK(pro_app_begin_update_gate());
        if (i == 2) machines("offline", "online");
        if (i == 3) machines("needs-link", "online");
        reply();
        CHECK(!REC.active && REC.starts == 0 && !pro_voice_open() && on_page());
        CHECK(why[i] ? U.notice_on && !strcmp(U.notice, why[i]) : !U.notice_on);
    }
}
// Review Focus 2: the tick's R11 and orphan checks know Talk. Neither ends a card's Reply while its voice is out,
// recording or sending, and a list without its row does not either.
static void reply_survives_tick(void) {
    situation();
    card_for("zz");
    reply();
    mic_opens();
    pro_app_needs(NULL, 0);
    now += 1000;
    pro_app_tick();
    CHECK(recording_for("zz") && REC.aborts == 0 && pod_ui_replying(&U) && pod_ui_card_up(&U));
    send_reply();
    CHECK(REC.stops == 1 && pro_voice_waiting() && U.nav.card.reply_sending);
    sender_done();
    now += 1000;
    pro_app_tick();
    CHECK(pro_voice_open() && pod_ui_replying(&U) && pod_ui_card_up(&U) && CAB.cancels == 0 && wire_is("begin end"));
}
// The link dropping under a Reply leaves no voice behind it, and the card and the Reply end with the drop, as the round's
// session_down closes its card: the tick finds nothing left to end.
static void reply_link_drop(void) {
    situation();
    card_for("zz");
    reply();
    mic_opens();
    pro_app_link(false, NULL);
    pro_app_tick();
    CHECK(!pro_voice_open() && REC.aborts_quiet == 1 && CAB.cancels == 0 && !pod_ui_card_up(&U) && !pod_ui_replying(&U));
}
// The devices restarting under a Reply end its voice but keep the link pro_app shows: the Reply ends at the next tick,
// back on its page, nothing sent and no notice.
static void restart_ends_reply(void) {
    situation();
    card_for("zz");
    reply();
    mic_opens();
    restart_lost();
    pro_app_tick();
    CHECK(!pro_voice_open() && REC.aborts_quiet == 1 && CAB.cancels == 0 && on_page() && !U.notice_on);
}
// The link dropping while the recorder starts (the cable_link task against the touch task's begin) ends Talk and a Reply
// with no pill: the unlinked Home says so, as the round dial's does.
static void drop_link(void) { pro_app_link(false, NULL); }
static void link_drop_mid_start_no_pill(void) {
    situation(); to_agent(0);
    pro_test_in_start = drop_link;
    press();
    pro_test_in_start = NULL;
    CHECK(REC.starts == 1 && !pro_voice_open() && !REC.recording && !pod_ui_talking(&U) && !U.notice_on);
}
static void reply_link_drop_mid_start_no_pill(void) {
    situation();
    card_for("a2");
    pro_test_in_start = drop_link;
    reply();
    pro_test_in_start = NULL;
    CHECK(!pro_voice_open() && !REC.recording && !pod_ui_replying(&U) && !pod_ui_card_up(&U) && !U.notice_on);
}
// A welcome without needs closes the card under a Reply's recording: the voice is discarded at the next tick (the
// daemon hears one voice.abort), and the tick after ends the Reply.
static void reply_needs_off(void) {
    situation();
    card_for("zz");
    reply();
    mic_opens();
    pro_app_needs_on(false, false);
    pro_app_tick();
    CHECK(!pro_voice_open() && REC.aborts == 1 && !pod_ui_card_up(&U));
    pro_app_tick();
    CHECK(!pod_ui_replying(&U) && !pod_ui_card_up(&U));
    sender_done();
    CHECK(wire_is("begin abort"));
}
// Reached: its agent's screen, and no Working of Talk's for it.
static void reply_reached(void) {
    situation();
    reply_sent("a2");
    pro_app_voice_result(PRO_VOICE_OK, "a2", NULL);
    CHECK(!pro_voice_open() && !pod_ui_replying(&U) && !pod_ui_card_up(&U) && !pod_ui_talking(&U));
    CHECK(!strcmp(U.nav.stack[U.nav.depth - 1].agent, "a2") && !pod_model_find(&U.model, "a2")->sent);
}
// #5173 for a card's Reply: its result lost on the link, its agent's turn begins after the send. The Reply ends as reached,
// quietly, and nothing waits on: no "No response yet", and the next press records.
static void reply_turn_start_ends_lost_result(void) {
    situation();
    reply_sent("a2");
    CHECK(pro_voice_waiting() && pod_ui_replying(&U));
    pro_app_turn("a2", "started", "", 0);
    CHECK(LOCK_DEPTH == 0 && !pro_voice_open() && !pod_ui_replying(&U) && !pod_ui_card_up(&U) && !pod_ui_talking(&U));
    CHECK(top() == POD_V_AGENT && !strcmp(U.nav.stack[U.nav.depth - 1].agent, "a2") && !U.notice_on);
    CHECK(CAB.cancels == 0 && wire_is("begin end"));
    now += 70000; pro_app_tick(); render();
    CHECK(!U.notice_on && CAB.cancels == 0);
    press();
    CHECK(REC.starts == 2 && recording_for("a2") && !U.notice_on);
}
// The daemon's "Didn't catch that": the page, its Reply reads Again, and no pill.
static void reply_unheard(void) {
    situation();
    reply_sent("a2");
    pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", NULL);
    CHECK(!pro_voice_open() && on_page() && !strcmp(U.model.needs.again, "c1") && !U.notice_on);
}
// Any other error: the page, and its words in the pill for 3 s.
static void reply_error(void) {
    situation();
    reply_sent("a2");
    pro_app_voice_result(PRO_VOICE_ERROR, "Quota", NULL);
    CHECK(!pro_voice_open() && on_page() && !U.model.needs.again[0]);
    CHECK(U.notice_on && !strcmp(U.notice, "Quota") && U.notice_until == now + 3000);
}
// The side button cancels once. Try recording another reply to the same row after the guard interval.
static void button_cancels_reply(void) {
    situation();
    card_for("zz");
    reply();
    mic_opens();
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && !pro_voice_open() && REC.aborts == 1 && CAB.cancels == 0 && on_page());
    sender_done();
    CHECK(wire_is("begin abort"));
    now += HT_NEEDS_DEAD_MS;
    CHECK(!ht_needs_dead(&U.model.needs, now, now));
    reply();
    CHECK(REC.starts == 2 && recording_for("zz") && !strcmp(REC.reply, "c1"));
}
// The side button while a Reply starts, its voice not open yet, ends it as one whose voice is open: back on the page, and
// the voice that opens after is an orphan the next tick discards.
static void aside_under_reply(void) {
    situation();
    card_for("zz");
    STEP_AT = 1; STEP_DO = pro_app_button_press;
    reply();
    STEP_AT = 0;
    CHECK(LOCK_DEPTH == 0 && on_page());
    pro_app_tick();
    CHECK(!pro_voice_open() && REC.aborts == 1 && on_page());
    sender_done();
    CHECK(wire_is("begin abort"));
}
// A tick between the tap that starts a voice and pro_voice_begin opening it finds no voice yet, which is not none: neither a
// Reply nor Talk ends there.
static void tick_before_reply_begin(void) {
    situation();
    card_for("zz");
    STEP_AT = 1; STEP_DO = pro_app_tick;
    reply();
    STEP_AT = 0;
    CHECK(recording_for("zz") && pod_ui_replying(&U) && pod_ui_card_up(&U) && REC.aborts == 0);
    now += 1000;
    pro_app_tick();
    CHECK(recording_for("zz") && pod_ui_replying(&U) && pod_ui_card_up(&U) && REC.aborts == 0);
}
static void tick_before_begin(void) {
    situation(); to_agent(0);
    STEP_AT = 1; STEP_DO = pro_app_tick;
    press();
    STEP_AT = 0;
    CHECK(recording_for("a1") && note(false) && REC.aborts == 0);
}

int main(int argc, char **argv) {
    typedef struct { const char *name; void (*run)(void); } replay_t;
    static const replay_t tests[] = {
        {"in_roster", in_roster}, {"library_only", library_only}, {"roster_not_yet_refreshed", roster_not_yet_refreshed},
        {"booting", booting}, {"question_agent_says_why", question_agent_says_why},
        {"offline_machine_says_why", offline_machine_says_why}, {"busy_cable_says_why", busy_cable_says_why},
        {"library_only_after_message_view", library_only_after_message_view}, {"not_connected", not_connected},
        {"refused_start", refused_start}, {"send_and_reply", send_and_reply}, {"error_is_a_notice", error_is_a_notice},
        {"error_mid_recording", error_mid_recording}, {"unsend", unsend}, {"back_discards", back_discards},
        {"cap_and_reply_wait", cap_and_reply_wait}, {"recorder_died", recorder_died}, {"mic_never_opens", mic_never_opens},
        {"voice_link_drop_ends_talk", voice_link_drop_ends_talk},
        {"voice_link_drop_while_waiting", voice_link_drop_while_waiting}, {"talk_over_in_tick", talk_over_in_tick},
        {"restart_ends_talk", restart_ends_talk}, {"restart_while_waiting", restart_while_waiting},
        {"begin_is_atomic_to_the_tick", begin_is_atomic_to_the_tick}, {"begin_takes_the_callers_id", begin_takes_the_callers_id},
        {"link_lost_mid_start_leaves_no_stream", link_lost_mid_start_leaves_no_stream},
        {"link_drop_mid_start_no_pill", link_drop_mid_start_no_pill},
        {"discard_mid_begin", discard_mid_begin}, {"pending_mid_begin", pending_mid_begin},
        {"tick_before_begin", tick_before_begin}, {"no_turn_start_still_times_out", no_turn_start_still_times_out},
        {"turn_start_ends_lost_result", turn_start_ends_lost_result},
        {"late_result_after_turn_start", late_result_after_turn_start},
        {"chief_after_note", chief_after_note}, {"chief_update_gate", chief_update_gate},
        {"chief_interrupted_start", chief_interrupted_start}, {"capped_note_changes_host", capped_note_changes_host},
        {"spoken_decision", spoken_decision}, {"pinned_reply_review", pinned_reply_review},
        {"pinned_reply_retry", pinned_reply_retry}, {"pinned_reply_cancel", pinned_reply_cancel},
        {"reply_link_drop_mid_start_no_pill", reply_link_drop_mid_start_no_pill},
        {"reply_gate", reply_gate}, {"reply_survives_tick", reply_survives_tick}, {"reply_link_drop", reply_link_drop},
        {"restart_ends_reply", restart_ends_reply},
        {"reply_needs_off", reply_needs_off},
        {"reply_reached", reply_reached}, {"reply_unheard", reply_unheard}, {"reply_error", reply_error},
        {"button_cancels_reply", button_cancels_reply}, {"aside_under_reply", aside_under_reply},
        {"tick_before_reply_begin", tick_before_reply_begin},
        {"no_ask_while_the_reply_waits", no_ask_while_the_reply_waits},
        {"reply_turn_start_ends_lost_result", reply_turn_start_ends_lost_result},
        {"button_during_start", button_during_start},
        {"decision_during_upload", decision_during_upload}, {"decision_access_lost", decision_access_lost},
    };
    CHECK(argc <= 2);
    int ran = 0;
    for (unsigned i = 0; i < sizeof tests / sizeof tests[0]; i++)
        if (argc == 1 || !strcmp(argv[1], tests[i].name)) { tests[i].run(); printf("PASS %s\n", tests[i].name); ran++; }
    CHECK(ran > 0);
    return 0;
}
'''

# The gate's copy is the screen's: fixed here so a reword in pro_app.c shows up as a failing test, not a silent change.
COPY = {"offline_machine": "This computer is offline.", "busy_cable": "Still sending the last message",
        "not_connected": "Not connected", "library_only": "Link this computer in Harness."}


def check_sources():
    app = (APP / "pro_app.c").read_text()
    for key, text in COPY.items():
        assert f'"{text}"' in app, f"voice gate copy for {key} changed: {text!r}"
    src = (AUDIO / "pro_voice.c").read_text()
    assert "pro_app_lock" not in src and "pro_app_unlock" not in src, "pro_voice.c must never take pro_app's lock"


check_sources()
cc = os.environ.get("CC", "cc")
sanitize = "-fsanitize=" + os.environ.get("SANITIZERS", "undefined,bounds")
recover = "-fno-sanitize-recover=all"   # a sanitizer report aborts the test; by default UBSan prints it and exits 0
include = ["-I", str(APP), "-I", str(MAIN), "-I", str(DISP), "-I", str(HERE / "host_esp"),
           "-I", str(POD)]
failures = []
with tempfile.TemporaryDirectory(prefix="harness-pro-voice-") as directory:
    directory = Path(directory)
    fonts = directory / "pro_fonts.c"
    font_args = []
    if os.environ.get("PRO_FONT"):
        font = Path(os.environ["PRO_FONT"])
        font_args = ["--font", str(font if font.is_absolute() else FW / font)]
    subprocess.run([sys.executable, str(FW / "scripts" / "gen_fonts.py"), *font_args, "--out", str(fonts)], check=True)
    source = directory / "pro_voice_test.c"
    source.write_text(code)
    modules = sorted(POD.glob("*.c")) + sorted(POD.glob("*/*.c")) + [APP / "pod_glue.c", APP / "pro_touch.c", AUDIO / "pro_voice.c", DISP / "scroll.c",
                                         DISP / "touch_health.c", DISP / "pro_canvas.c", DISP / "terminal.c", fonts]
    # The voice state machine runs on the touch, render and cable_link tasks: no frame past 1 KB.
    subprocess.run([cc, "-std=c11", "-D_DEFAULT_SOURCE", "-Wall", "-Wextra", "-Werror", "-Wframe-larger-than=1024", "-O1",
                    "-DPRO_VOICE_TEST_HOOK", *include, "-c", str(AUDIO / "pro_voice.c"), "-o", os.devnull], check=True)
    executable = directory / "pro_voice_gate"
    subprocess.run([cc, "-std=c11", "-D_DEFAULT_SOURCE", "-Wall", "-Wextra", "-Werror", "-O1", "-g", sanitize, recover,
                    "-DPRO_VOICE_TEST_HOOK", *include, str(source), *map(str, modules), "-lpthread", "-o", str(executable)],
                   check=True)
    result = subprocess.run([str(executable), *sys.argv[1:]], text=True, capture_output=True)
    print(result.stdout.strip())
    if result.returncode:
        failures.append("voice gate")
        print(f"FAIL: {result.stderr.strip()}")
assert not failures, f"Pro voice regressions: {', '.join(failures)}"
print("Pro voice: production-handler replays passed")
