#!/usr/bin/env python3
"""Replay Chief and Live through the production voice path: pro_app.c's gate and effects, pod_glue.c, and
the real state machine in audio/pro_voice.c, with the recorder (pro_recorder.h), the cable and the clock as host fakes.

What a person does goes through rendered touch targets; what another task does lands at each step of a recording's start.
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
#include "pod/pod_key.h"
#include "pod/home/ph.h"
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

#define U (*pro_app_test_pod())
static ht_scene_t S;
static uint32_t now = 1000;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: %s: %s\n", __FILE__, __LINE__, __func__, #c); exit(1); } } while (0)

static void render(void) { ht_scene_clear(&S, ht_rgb(0xffffff)); pod_ui_render(&U, &S, now); }
static const char *KEY = "";   // whose key they press
static bool on(const char *screen) { return !strcmp(pod_ui_screen_name(&U), screen); }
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
void vTaskDelete(TaskHandle_t t) { (void)t; }
uint32_t ulTaskNotifyTake(BaseType_t c, TickType_t w) { (void)c; (void)w; return 0; }
void vTaskDelay(TickType_t t) { (void)t; }
uint32_t uxTaskGetStackHighWaterMark(TaskHandle_t t) { (void)t; return 0; }
esp_err_t esp_task_wdt_add(void *t) { (void)t; return ESP_OK; }
esp_err_t esp_task_wdt_reset(void) { return ESP_OK; }
void last_words_phase(lw_task_t t, const char *p) { (void)t; (void)p; }
void last_words_rx(uint32_t ms) { (void)ms; }
size_t heap_caps_get_free_size(unsigned c) { (void)c; return 0; }
size_t heap_caps_get_largest_free_block(unsigned c) { (void)c; return 0; }
uint8_t config_load_brightness(void) { return 220; }
int config_load_pins(char ids[CFG_PINS_MAX][CFG_PIN_BYTES]) { (void)ids; return 0; }
void config_save_pins(const char (*ids)[CFG_PIN_BYTES], int n) { (void)ids; (void)n; }
bool config_load_muted(void) { return true; }
bool pro_settings_muted(void) { return true; }
bool audio_speak(const int16_t *samples, uint32_t count, bool whole) { (void)whole; return samples && count; }
void audio_speak_more(uint32_t count, bool whole) { (void)count; (void)whole; }
void audio_silence(void) {}
void audio_speech_volume(unsigned percent) { (void)percent; }
bool audio_speaking(void) { return false; }
bool audio_beep_active(void) { return false; }
bool audio_played(void) { return true; }
bool audio_unheard(void) { return false; }
bool audio_speech_waits(void) { return false; }
bool audio_speech_ready(void) { return true; }
unsigned audio_speech_level(void) { return 0; }
void audio_beep(void) {}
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
    int cancels, controls;
    char cancel_id[24];
    bool dead;
    char wire[256];
} CAB;
bool pro_cable_chief(const char *op, const char *what) {
    CHECK(LOCK_DEPTH == 0 && op); (void)what;
    CAB.controls++;
    return true;
}
bool pro_cable_line(const char *op, const char *to) {
    CHECK(LOCK_DEPTH == 0 && op && to[0]);
    CAB.controls++;
    return true;
}
static void on_wire(const char *what, const char *id) {
    const size_t n = strlen(CAB.wire);
    snprintf(CAB.wire + n, sizeof CAB.wire - n, "%s %s;", what, id);
}
bool pro_cable_send_open(const char *id, const char *row, bool swipe) { CHECK(LOCK_DEPTH == 0); (void)id; (void)row; (void)swipe; return true; }
bool pro_cable_request_library(int offset, uint32_t request) { CHECK(LOCK_DEPTH == 0); (void)offset; (void)request; return true; }
bool pro_cable_library_supported(void) { return false; }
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
    bool abort, quiet, ended, timed;   // what the sender decides on, and whether its voice.end went
    int starts, stops, aborts, aborts_quiet;
    char agent[ID_MAX], to[ID_MAX], lang[CFG_VLANG_MAX], upload[24], reply[16];
} REC;
bool pro_rec_init(void) { return REC.init_ok; }
bool pro_rec_start(const char *agent, const char *lang, const char *upload, const char *reply, const char *to) {
    CHECK(LOCK_DEPTH == 0);
    if (REC.refuse || REC.active) return false;
    REC.starts++;
    REC.active = REC.recording = true;
    REC.mic_tried = REC.speaking = REC.abort = REC.quiet = REC.ended = REC.timed = false;
    snprintf(REC.agent, sizeof REC.agent, "%s", agent);
    snprintf(REC.to, sizeof REC.to, "%s", to ? to : "");
    snprintf(REC.reply, sizeof REC.reply, "%s", reply ? reply : "");
    snprintf(REC.lang, sizeof REC.lang, "%s", lang);
    snprintf(REC.upload, sizeof REC.upload, "%s", upload);
    on_wire("begin", upload);   // the sender's first message
    if (REC.tick_inside) pro_voice_tick(now + 20000);   // the render task, mid-start
    if (pro_test_in_start) pro_test_in_start();
    return true;
}
void pro_rec_timed(void) { CHECK(LOCK_DEPTH == 0); REC.timed = true; }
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
bool pro_rec_voice(void) { return REC.speaking; }
bool pro_rec_speaking(void) { return REC.speaking; }
void pro_rec_word(void) {}
unsigned pro_rec_level(void) { return 0; }
void pro_rec_person(unsigned level) { (void)level; }
unsigned pro_rec_near(void) { return 500; }
unsigned pro_rec_since(void) { return 500; }
unsigned pro_rec_loudness(void) { return 0; }
bool pro_rec_room(void) { return false; }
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
    pro_app_chief_ready(false, false);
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
    if (U.nav.screen == POD_LIVE) {   // the last session left them there
        render();
        CHECK(on("live"));
        return;
    }
    CHECK(hit(POD_A_CHIEF, 0));
    swipe_to("live", false);
}
static void to_agent(int n) {
    live();
    KEY = ROWS[n].id;
    CHECK(!REC.active);
}
static void press(void) {
    const pod_agent_t *agent = pod_model_find(&U.model, KEY);
    CHECK(on("live") && agent);
    tap(POD_A_FOLLOW, (int)(agent - U.model.agents));
}
static bool on_key(bool down) {   // a finger on their key, or off it, where it stood as the finger came down
    static int x, y;
    const pod_agent_t *agent = pod_model_find(&U.model, KEY);
    const pod_hit_t *key = agent ? hit(POD_A_FOLLOW, (int)(agent - U.model.agents)) : NULL;
    if (down) { CHECK(key); x = key->x + key->w / 2; y = key->y + key->h / 2; }
    return pro_app_touch(down, x, y);
}
static bool note(bool sending) {
    const struct pod_chief *c = &U.model.chief;
    return on("live") && c->recording && c->sending == sending && !strcmp(c->direct, REC.agent) && !strcmp(KEY, REC.agent);
}
static bool shows(const char *text) {
    enum { K_TEXT = 1 };   // PRO_TEXT in pro_canvas.c
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, text)) return true;
    return false;
}
static bool recording_for(const char *id) { return REC.active && REC.recording && !strcmp(REC.agent, id); }

// ---- the replays ------------------------------------------------------------
static void in_roster(void) {
    situation(); to_agent(1);
    press();
    CHECK(recording_for("a2") && pro_voice_open() && pro_voice_start_pending());
    CHECK(note(false) && !U.notice_on && !REC.reply[0]);
    CHECK(!strcmp(REC.lang, "vi") && strlen(REC.upload) == 16);   // the language setting travels with the clip
}
// The caller's id (#5666): pro_app opens a recording with its upload id, and the recorder and the wire's voice.begin
// carry exactly it. With none, the recorder makes one.
static void begin_takes_the_callers_id(void) {
    situation();
    pro_voice_begin("a1", NULL, "0123456789abcdef", NULL);
    CHECK(pro_voice_open() && !strcmp(REC.upload, "0123456789abcdef") && wire_is("begin"));
    CHECK(!strcmp(CAB.wire, "begin 0123456789abcdef;"));
    pro_voice_end(false); sender_done(); pro_voice_close();
    situation(); to_agent(1);
    press();   // through pro_app: the id it opened the note with is the one recorded, so a result naming it is this note's
    CHECK(recording_for("a2") && strlen(REC.upload) == 16 && strcmp(REC.upload, "0123456789abcdef"));
    pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", REC.upload);
    CHECK(!pro_voice_open());
}
static void library_only(void) {   // an agent only the library lists: no pane, no roster row
    situation();
    pro_library_row_t lib[1] = {{"lib-7", "Library", "claude", "Mac", "idle", 5, NULL, 0}};
    pro_app_library(lib, 1, 0, 1);
    live();
    KEY = "lib-7";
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
    CHECK(on_key(true));
    pro_app_question("a2", "r1", "Which one?", false);
    render();
    now += 80;
    CHECK(on_key(false));
    CHECK(!REC.active && REC.starts == 0 && on("live"));
    CHECK(U.notice_on && !strcmp(U.notice, "Answer its question first."));
}
static void offline_machine_says_why(void) {
    situation(); to_agent(1);
    machines("offline", "online");
    press();
    CHECK(!REC.active && REC.starts == 0 && on("live"));
    CHECK(U.notice_on && !strcmp(U.notice, "This computer is offline."));
}
static void busy_cable_says_why(void) {
    situation(); to_agent(0);
    press();
    mic_opens();
    press();
    CHECK(pro_voice_waiting() && note(true) && !shows("Sending"));   // nothing says that it is on its way
    press();
    CHECK(REC.starts == 1 && REC.stops == 1 && note(true) && !U.notice_on);
    now += POD_SENT_WAIT_MS; pro_app_tick(); render();
    press();
    CHECK(REC.starts == 1 && REC.stops == 1 && note(true) && pro_voice_waiting());
    // The gate must also explain a send that became busy between DOWN and UP.
    situation(); to_agent(0);
    CHECK(on_key(true));
    pro_voice_begin("a2", NULL, NULL, NULL);
    mic_opens();
    pro_voice_end(true);
    now += 80;
    CHECK(on_key(false));
    CHECK(REC.starts == 1 && !U.notice_on);   // it may let go in a moment
    now += 1000; pro_app_tick();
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
    CHECK(on("live") && !U.model.chief.sending && !pod_ui_talking(&U) && !U.notice_on && !shows("Sent"));
    CHECK(CAB.cancels == 0 && wire_is("begin end"));
    now += 70000; pro_app_tick(); render();
    CHECK(!U.notice_on && CAB.cancels == 0 && on("live"));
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
    CHECK(LOCK_DEPTH == 0 && !pro_voice_open() && on("live") && !U.notice_on);
    CHECK(!pod_model_find(&U.model, "a1")->sent);
    pro_app_voice_result(PRO_VOICE_ERROR, "Voice failed", NULL);
    CHECK(LOCK_DEPTH == 0 && !pro_voice_open() && on("live") && !U.notice_on);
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
static void a_notice_strands_nothing(void) {   // a notice on the glass strands nothing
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
    CHECK(!strcmp(pro_app_test_blocked("a2"), "Not connected"));
    CHECK(!REC.active);
}

// ---- the rest of the lifecycle ----------------------------------------------------------------------------------
// A start that the recorder refuses: the note closes and a notice says so.
static void refused_start(void) {
    situation(); to_agent(0);
    REC.refuse = true;
    press();
    CHECK(on("live") && !pro_voice_open() && U.notice_on && !strcmp(U.notice, "Can't talk right now"));
}
// The recipient's tile shows the receipt. Only the worker's actual turn makes it Working.
static void send_and_result(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    CHECK(!pro_voice_start_pending());
    press();
    CHECK(REC.stops == 1 && pro_voice_waiting() && pro_voice_open() && note(true));
    sender_done();
    pro_app_voice_result(PRO_VOICE_OK, "a1", REC.upload);
    CHECK(!pro_voice_open() && !pro_voice_waiting() && CAB.cancels == 0 && wire_is("begin end"));
    const pod_agent_t *sent = pod_model_find(&U.model, "a1");
    CHECK(sent && !sent->sent && pod_model_eff(&U.model, sent) != POD_WORKING);
    pro_app_tick(); render();
    CHECK(on("live") && !pod_ui_talking(&U) && !U.model.chief.sending && !shows("Sent") && !shows("Sending"));
    pro_app_turn("a1", "started", "", 0);
    CHECK(on("live") && pod_model_eff(&U.model, sent) == POD_WORKING);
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
    CHECK(!pro_voice_open() && U.notice_on && !strcmp(U.notice, "Didn't catch that") && on("live"));
    CHECK(!pod_model_find(&U.model, "a1")->sent);   // nothing was sent: the state is the daemon's
}
// An error that arrives while the mic is still open ends the recording; nothing goes back to the daemon.
static void error_mid_recording(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    pro_app_voice_result(PRO_VOICE_ERROR, "Quota", NULL);
    CHECK(!pro_voice_open() && REC.aborts == 1 && REC.aborts_quiet == 1 && on("live") && U.notice_on);
}
// R12: stopped before the recorder ever started = nothing recorded, "Not sent".
static void unsend(void) {
    situation(); to_agent(0);
    press();
    CHECK(pro_voice_start_pending());
    press();
    CHECK(!pro_voice_open() && REC.aborts == 1 && CAB.cancels == 0);
    pro_app_tick(); render();
    CHECK(on("live") && !pod_ui_talking(&U) && shows("Not sent") && !shows("Sending"));
    sender_done();
    CHECK(wire_is("begin abort"));   // the daemon is told once, by the recorder
}
// The side button while recording: discard and tell the daemon, once.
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
    CHECK(REC.stops == 1 && pro_voice_waiting() && on("live") && !pod_ui_talking(&U) && !U.model.chief.sending);
    sender_done();
    CHECK(wire_is("begin end"));
}
static void cap_and_result_wait(void) {
    // Once the tile has closed, a receipt still marks the worker as Working until its own turn arrives.
    capped_note();
    pro_app_voice_result(PRO_VOICE_OK, "a1", REC.upload);
    CHECK(!pro_voice_open() && !pro_voice_waiting() && CAB.cancels == 0 && wire_is("begin end"));
    const pod_agent_t *sent = pod_model_find(&U.model, "a1");
    CHECK(sent && sent->sent && pod_model_eff(&U.model, sent) == POD_WORKING);
    pro_app_turn("a1", "started", "", 0);
    CHECK(on("live") && !sent->sent && pod_model_eff(&U.model, sent) == POD_WORKING);

    capped_note();
    now += 64000; pro_app_tick();
    CHECK(pro_voice_open() && !U.notice_on);
    now += 1000; pro_app_tick();
    CHECK(!pro_voice_open() && CAB.cancels == 1 && U.notice_on && !strcmp(U.notice, "No response yet. Check Harness on your computer."));
    CHECK(wire_is("begin end cancel"));   // the clip went: one cancel names it
}
// At the cap there is no active tile, but the old upload still owns its 65 s wait.
static void capped_note_changes_host(void) {
    capped_note();
    pro_app_chief_disconnect(false);
    pro_app_link(true, "other");
    pro_app_chief_ready(false, false);
    CHECK(!pro_voice_open() && !pro_voice_waiting());
    now += 65000; pro_app_tick(); render();
    CHECK(!U.notice_on && CAB.cancels == 0 && wire_is("begin end"));
    pro_app_button_press(); render();   // to the light
    tap(POD_A_CHIEF, 0);
    CHECK(REC.starts == 2 && recording_for("@chief"));
}
// R13: a recorder that stopped by itself (mic failed, DMA overrun) is aborted with a notice, not left open.
static void recorder_died(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    REC.abort = true; sender_done();       // the capture task gave up and the sender finalised the abort
    now += 300; pro_app_tick();            // not yet: the 700 ms rule
    CHECK(pro_voice_open());
    now += 500; pro_app_tick();
    CHECK(!pro_voice_open() && CAB.cancels == 0 && wire_is("begin abort") && on("live"));   // told once, by the sender
    CHECK(U.notice_on && !strcmp(U.notice, "Recording stopped. Please try again."));
}
// The mic never opens: the start guard gives up instead of waiting for ever.
static void mic_never_opens(void) {
    situation(); to_agent(0);
    press();
    now += 5100; pro_app_tick();
    CHECK(!pro_voice_open() && REC.aborts == 1 && on("live") && U.notice_on);
}
// Review Focus 3: the link dropping while a Live note is recording.
static void voice_link_drop_ends_the_note(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    CHECK(note(false));
    int cancels = CAB.cancels;
    pro_app_link(false, NULL);
    pro_app_tick();
    CHECK(on("live") && !pod_ui_talking(&U));        // the light, as nobody is there
    CHECK(!pro_voice_open() && !pro_voice_waiting());          // nothing waits for ever
    CHECK(REC.aborts == 1 && REC.aborts_quiet == 1);           // the recorder is told, and sends nothing (the cable is dead)
    CHECK(CAB.cancels == cancels);                             // and no voice.abort goes to a dead link
    // Reconnect: the next recording starts clean.
    sender_done();
    pro_app_link(true, "mac");
    pro_app_agents(ROWS, 3, false, true);
    machines("online", "online");
    pro_app_chief_ready(false, false);
    render();
    to_agent(0);
    press();
    CHECK(recording_for("a1"));
}
// The same while a clip waits for its result.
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
// which holds the agent for the new daemon's welcome. The note ends at the next tick, the mic closed with nothing sent and
// no notice; a clip waiting for its result leaves no stale timeout.
static void restart_lost(void) { CAB.dead = true; pro_voice_link_lost(); }   // the link only: pro_app stays linked
static void restart_ends_the_note(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    CHECK(note(false));
    restart_lost();
    pro_app_tick();
    CHECK(on("live") && !pod_ui_talking(&U) && !U.notice_on);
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
    CHECK(CAB.cancels == 0 && !U.notice_on && on("live"));
}
// A note on the glass with the recorder gone (a drop that came without a link_lost) closes at the next step.
static void talk_over_in_tick(void) {
    situation(); to_agent(0);
    press(); mic_opens();
    CHECK(recording_for("a1") && note(false));
    pro_voice_close();
    pro_app_tick();
    CHECK(on("live") && !pod_ui_talking(&U));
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
    pro_voice_begin("a1", NULL, NULL, NULL);
    HOOK_ON = false; REC.tick_inside = false;
    CHECK(STEPS_SEEN == 0x3e);                         // steps 1..5 all interleaved
    CHECK(pro_voice_open() && REC.active && REC.recording && !strcmp(REC.agent, "a1"));
    CHECK(CAB.cancels == 0 && REC.aborts == 0 && !U.notice_on);
    // A start the recorder refuses, ticked the same way, closes cleanly and the next begin is not blocked.
    pro_voice_close(); sender_done();
    REC.aborts = REC.aborts_quiet = 0; REC.refuse = true; STEPS_SEEN = 0; HOOK_ON = true;
    pro_voice_begin("a1", NULL, NULL, NULL);
    HOOK_ON = false;
    CHECK(!pro_voice_open() && !REC.active && REC.starts == 1);
    REC.refuse = false;
    pro_voice_begin("a1", NULL, NULL, NULL);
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
    pro_voice_begin("a1", NULL, NULL, NULL);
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
        pro_voice_begin("a1", NULL, NULL, NULL);
        STEP_AT = 0;
        sender_done();
        CHECK(!pro_voice_open() && REC.starts == 2 && wire_is("begin abort"));
    }
    situation();
    STEP_AT = 4; STEP_DO = cable_drops;
    pro_voice_begin("a1", NULL, NULL, NULL);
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
        pro_voice_begin("a1", NULL, NULL, NULL);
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
    tap(POD_A_CHIEF, 0);
    CHECK(!pro_voice_open() && !REC.starts && !pod_ui_talking(&U) && !U.model.chief.talk);   // the light shows no words
    pro_app_end_update_gate();
    now += POD_TWICE_MS;   // a tap right after the one before, or after the end of a talk, would still mean that one
    tap(POD_A_CHIEF, 0);
    CHECK(recording_for("@chief") && !pro_app_begin_update_gate());
    mic_opens();
    CHECK(!pro_app_begin_update_gate());
    situation();
    STEP_AT = 1; STEP_DO = offer_update;
    tap(POD_A_CHIEF, 0);
    STEP_AT = 0;
    sender_done();
    CHECK(!pro_voice_open() && !pod_ui_talking(&U) && REC.starts == 1 && wire_is("begin abort"));
    pro_app_end_update_gate();
}

// A session change at any point in voice.begin must close the mic before the next tap.
static void link_gone(void) { pro_app_chief_disconnect(false); }
static void chief_interrupted_start(void) {
    for (int lock = 0; lock <= 1; lock++) {
        for (int step = 1; step <= 5; step++) {
            situation();
            STEP_AT = step; STEP_DO = lock ? pro_app_host_sleep : link_gone;
            tap(POD_A_CHIEF, 0);
            STEP_AT = 0;
            CHECK(!pro_voice_open() && !REC.recording && !U.model.chief.recording && !U.notice_on);
            sender_done();
            CHECK(!REC.stops && !CAB.cancels && (!CAB.wire[0] || wire_is("begin") || (lock && wire_is("begin abort"))));
            CHECK(lock ? pro_app_asleep() : !U.model.chief.ready);
            if (lock) pro_app_host_wake();
            else { pro_app_relink(); pro_app_chief_ready(false, false); }   // the next session: its welcome, then Chief
            render();
            now += POD_TWICE_MS;
            tap(POD_A_CHIEF, 0);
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
        pro_app_button_press();   // Live to the light
        now += 3001; pro_app_tick(); render();   // the old error has expired
        CHECK(!strcmp(pod_ui_screen_name(&U), "chief") && !U.notice_on);
        CAB.wire[0] = 0;
        STEP_AT = 2; STEP_DO = late_replies;
        tap(POD_A_CHIEF, 0);
        CHECK(STEP_AT == 0);
        CHECK(recording_for("@chief") && REC.starts == 2 && !REC.reply[0] && strcmp(REC.upload, previous_upload));
        mic_opens();
        late_replies();
        CHECK(recording_for("@chief") && wire_is("begin"));
        now += POD_TWICE_MS;
        U.model.chief.first_sound = U.model.chief.last_sound = now;   // they say something
        U.model.chief.heard_at = now;
        tap(POD_A_CHIEF, 0); sender_done();
        CHECK(pro_voice_waiting() && wire_is("begin end"));
        pro_app_voice_result(PRO_VOICE_OK, "", REC.upload);
        CHECK(!pro_voice_open() && !pod_ui_talking(&U) && U.model.chief.thinking && !U.notice_on);
    }
}

// The side button can land before pro_voice_begin claims the mic, or after the recorder has started.
// On Live a press on another key sends the note of the one before whole, however long the recorder still needs for it, and the next one's begins after that. Nothing comes back for a
// note: its voice is over once it is sent, and nobody waits for a word on it.
static void next_note_loses_nothing(void) {
    situation();
    pro_app_chief_ready(true, false);
    live();
    CAB.wire[0] = 0;
    tap(POD_A_FOLLOW, 0);
    mic_opens();
    CHECK(REC.starts == 1 && !strcmp(REC.agent, "@chief") && !strcmp(REC.to, "a1"));
    char first[24], wire[128];
    snprintf(first, sizeof first, "%s", REC.upload);
    REC.speaking = true;
    now += 800;
    pro_app_tick();
    render();
    tap(POD_A_FOLLOW, 1);   // with a word on their lips
    CHECK(REC.stops == 1 && !REC.aborts && REC.starts == 1);
    for (int i = 0; i < 20; i++) { now += 33; pro_app_tick(); }   // the last of it is still on its way
    CHECK(REC.starts == 1 && !REC.aborts && pod_ui_talking(&U));
    sender_done();
    REC.speaking = false;
    now += 33;
    pro_app_tick();
    CHECK(REC.starts == 2 && !strcmp(REC.to, "a2"));
    mic_opens();
    now += 100;
    pro_app_tick();
    snprintf(wire, sizeof wire, "begin %s;end %s;begin %s;", first, first, REC.upload);
    CHECK(!strcmp(CAB.wire, wire) && pod_ui_talking(&U) && pro_voice_open() && !REC.timed);
    now += 800;
    tap(POD_A_FOLLOW, 1);
    CHECK(REC.stops == 2 && pro_voice_open() && !pod_ui_talking(&U));
    sender_done();
    now += 33;
    pro_app_tick();
    CHECK(!pro_voice_open());
    now += 70000;
    pro_app_tick();
    render();
    CHECK(!U.notice_on && !CAB.cancels);
}
// Its ten minutes are full: it is sent as a press sends it, by the clock, and the key rests.
static void a_full_note_goes(void) {
    situation();
    pro_app_chief_ready(true, false);
    live();
    tap(POD_A_FOLLOW, 0);
    mic_opens();
    REC.speaking = true;
    for (int i = 0; i < 599; i++) { now += 1000; pro_app_chief_heard(false, false); pro_app_tick(); }
    CHECK(pod_ui_talking(&U) && !REC.stops);
    now += 1100;
    pro_app_tick();
    CHECK(REC.stops == 1 && REC.timed && !REC.aborts && !pod_ui_talking(&U) && !U.model.chief.talk);
    sender_done();
    pro_app_tick();
    CHECK(!pro_voice_open() && REC.starts == 1 && !U.notice_on);
}
static void back_at_start(void) {
    CHECK(LOCK_DEPTH == 0 && pod_ui_talking(&U));
    STEP_AT = 0;
    pro_app_button_press();
}
static void button_during_start(void) {
    enum { TALK, LIVE };
    static const char *const names[] = {"Chief", "Live"};
    for (int path = TALK; path <= LIVE; path++) {
        for (int step = 1; step <= 5; step++) {
            fprintf(stderr, "Side button during %s startup, step %d\n", names[path], step);
            situation();
            if (path == LIVE) live();
            STEP_AT = step; STEP_DO = back_at_start;
            if (path == TALK) tap(POD_A_CHIEF, 0);
            if (path == LIVE) tap(POD_A_FOLLOW, 0);
            CHECK(!STEP_AT && !LOCK_DEPTH && !U.notice_on && !pod_ui_talking(&U) && !U.model.chief.sending);
            CHECK(REC.starts == 1 && !strcmp(REC.agent, path == TALK ? "@chief" : "a1"));
            CHECK(!REC.reply[0]);
            CHECK(!pro_voice_open() && !pro_voice_waiting() && !pro_voice_start_pending() && !REC.recording);
            // Check before sender_done can close the mic. Only the sender counts aborts on the wire.
            CHECK(REC.abort && !REC.quiet && !REC.stops && !CAB.cancels);
            sender_done();
            pro_app_tick(); render();
            CHECK(wire_is("begin abort") && !U.voice_out && !U.notice_on);
            now += 65000; pro_app_tick(); render();
            CHECK(!pro_voice_open() && !pod_ui_talking(&U) && !REC.active && !U.notice_on && wire_is("begin abort"));
        }
    }
}

// The link dropping while the recorder starts (the cable_link task against the touch task's begin) ends the note, unsaid.
static void drop_link(void) { pro_app_link(false, NULL); }
static void link_drop_mid_start_no_pill(void) {
    situation(); to_agent(0);
    pro_test_in_start = drop_link;
    press();
    pro_test_in_start = NULL;
    CHECK(REC.starts == 1 && !pro_voice_open() && !REC.recording && !pod_ui_talking(&U) && !U.notice_on);
}
static void tick_before_begin(void) {
    situation(); to_agent(0);
    STEP_AT = 1; STEP_DO = pro_app_tick;
    press();
    STEP_AT = 0;
    CHECK(recording_for("a1") && note(false) && REC.aborts == 0);
}

int main(int argc, char **argv) {
    pod_key_unpack();
    typedef struct { const char *name; void (*run)(void); } replay_t;
    static const replay_t tests[] = {
        {"in_roster", in_roster}, {"library_only", library_only}, {"roster_not_yet_refreshed", roster_not_yet_refreshed},
        {"booting", booting}, {"question_agent_says_why", question_agent_says_why},
        {"offline_machine_says_why", offline_machine_says_why}, {"busy_cable_says_why", busy_cable_says_why},
        {"a_notice_strands_nothing", a_notice_strands_nothing}, {"not_connected", not_connected},
        {"refused_start", refused_start}, {"send_and_result", send_and_result}, {"error_is_a_notice", error_is_a_notice},
        {"error_mid_recording", error_mid_recording}, {"unsend", unsend}, {"back_discards", back_discards},
        {"cap_and_result_wait", cap_and_result_wait}, {"recorder_died", recorder_died}, {"mic_never_opens", mic_never_opens},
        {"voice_link_drop_ends_the_note", voice_link_drop_ends_the_note},
        {"voice_link_drop_while_waiting", voice_link_drop_while_waiting}, {"talk_over_in_tick", talk_over_in_tick},
        {"restart_ends_the_note", restart_ends_the_note}, {"restart_while_waiting", restart_while_waiting},
        {"begin_is_atomic_to_the_tick", begin_is_atomic_to_the_tick}, {"begin_takes_the_callers_id", begin_takes_the_callers_id},
        {"link_lost_mid_start_leaves_no_stream", link_lost_mid_start_leaves_no_stream},
        {"link_drop_mid_start_no_pill", link_drop_mid_start_no_pill},
        {"discard_mid_begin", discard_mid_begin}, {"pending_mid_begin", pending_mid_begin},
        {"tick_before_begin", tick_before_begin}, {"no_turn_start_still_times_out", no_turn_start_still_times_out},
        {"turn_start_ends_lost_result", turn_start_ends_lost_result},
        {"late_result_after_turn_start", late_result_after_turn_start},
        {"chief_after_note", chief_after_note}, {"chief_update_gate", chief_update_gate},
        {"chief_interrupted_start", chief_interrupted_start}, {"capped_note_changes_host", capped_note_changes_host},
        {"button_during_start", button_during_start}, {"next_note_loses_nothing", next_note_loses_nothing}, {"a_full_note_goes", a_full_note_goes},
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
    modules = sorted(POD.glob("*.c")) + sorted(POD.glob("*/*.c")) + [APP / "pod_glue.c", APP / "pro_app.c", APP / "pro_touch.c", AUDIO / "pro_voice.c",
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
