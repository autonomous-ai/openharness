#!/usr/bin/env python3
"""Replay contacts and cable feeds through the Pro's app layer (main/app/pro_app.c, pod_glue.c, pro_touch.c) and Pod.

The production glue, the app layer and the finger task's contact rules are compiled here as they are, with Pod's views, the
Pro canvas and the generated fonts. Below pro_app the host plays the device: a fake clock, a cable and a recorder that write
down what they are told (every send checks that pro_app's mutex is NOT held), and the GT911, whose contacts reach pro_app as
they are. Chief's own frames and his light are walked through as a person does in test_pro_sim.sh, with the real cable and
recorder; here is what needs a hand on the clock or between two tasks.
The panel is not turned: a contact on the controller's axes is that point on the glass (see test_no_turn).
No USB, hardware writes or microphone.
"""
from pathlib import Path
import os
import re
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
FW = HERE.parent
MAIN = FW / "main"
APP = MAIN / "app"
POD = MAIN / "pod"
DISP = MAIN / "display"

code = r'''
#include <assert.h>
#include <pthread.h>
#include <stdarg.h>
#include <setjmp.h>
#include <sys/mman.h>
#include <unistd.h>
#include <sys/wait.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "app/pro_app.h"
#include "app/pro_touch.h"
#include "app/pro_voice.h"
#include "board/power.h"
#include "cable/cable_link.h"
#include "cable/pro_cable.h"
#include "pro_app_api.h"
#include "pro_canvas.h"
#include "sys/config_store.h"
#include "sys/fw_update.h"
#include "sys/ram_telemetry.h"
#include "sys/cpu_load.h"
#include "sys/last_words.h"
#include "pro_display.h"
#include "pro_frame.h"
#include "home/ph.h"
#include "pod/pod_key.h"
#include "pod/pod_wake.h"
#include "toast_lines.h"

#include "esp_heap_caps.h"
#include "esp_random.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

// pro_app owns the one Pod object; the replays read it, and feed the model through the glue where the cable adds nothing.
#define U (*pro_app_test_pod())
static ht_scene_t S;
static uint32_t now = 1000;

#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #c); exit(1); } } while (0)

static void render(void) { ht_scene_clear(&S, ht_rgb(0xffffff)); pod_ui_render(&U, &S, now); }
// ---- the host plays the parts the device has below pro_app ------------------------------------------------------
// The clock is `now`. The GT911 reports a contact on its own axes; pro_display.c's pro_touch_poll() hands it on as
// is, and pro_touch_feed() hands it to pro_app_touch(). The cable and the recorder write down what they are told, and
// every send checks that pro_app's mutex is NOT held (nothing leaves under the lock).
static int LOCK_DEPTH;
struct host_mutex { int unused; };
SemaphoreHandle_t xSemaphoreCreateRecursiveMutex(void) { return calloc(1, sizeof(struct host_mutex)); }
static uint32_t LOCK_WAIT_MS;   // a take waits this long: the field measures' lock wait (#5478)
// Another task that takes the lock first: run once at the next take, before it (a touch landing mid-step).
static void (*BEFORE_TAKE)(void);
BaseType_t xSemaphoreTakeRecursive(SemaphoreHandle_t m, TickType_t w) {
    (void)m; (void)w;
    void (*first)(void) = BEFORE_TAKE;
    BEFORE_TAKE = NULL;
    if (first) first();
    now += LOCK_WAIT_MS; LOCK_DEPTH++; return pdTRUE;
}
// Another task that takes the lock the moment it is free: run once at the next outermost release (a tick landing between a
// step's unlock and what the step does after it).
static void (*AFTER_GIVE)(void);
BaseType_t xSemaphoreGiveRecursive(SemaphoreHandle_t m) {
    (void)m;
    CHECK(LOCK_DEPTH > 0);
    LOCK_DEPTH--;
    void (*next)(void) = LOCK_DEPTH ? NULL : AFTER_GIVE;
    if (next) AFTER_GIVE = NULL;
    if (next) next();
    return pdTRUE;
}
int64_t esp_timer_get_time(void) { return (int64_t)now * 1000; }
// With the log hook on, the log lines' own calls are compiled in: their sources stand in here.
const char *esp_err_to_name(esp_err_t code) { (void)code; return "?"; }
uint32_t pro_cable_seq_gaps(void) { return 0; }
// What pro_app said last of a wake (#5473): the "glass: lit in" line, as the Pro logs it.
static char LIT_LINE[96], LOAD_LINE[200];
void host_esp_logi(const char *tag, const char *fmt, ...)
{
    (void)tag;
    char line[640];
    va_list args;
    va_start(args, fmt);
    vsnprintf(line, sizeof line, fmt, args);
    va_end(args);
    if (!strncmp(line, "glass: lit in ", 14)) snprintf(LIT_LINE, sizeof LIT_LINE, "%s", line);
    if (!strncmp(line, "load ", 5)) snprintf(LOAD_LINE, sizeof LOAD_LINE, "%s", line);
}
// The render task is kept, not run: render_runs() turns its loop a given number of times on the test's clock.
static TaskFunction_t RENDER_TASK;
static int RENDER_PASSES;   // the passes left; the wait after the last one leaves the loop
static jmp_buf RENDER_OUT;
BaseType_t xTaskCreatePinnedToCore(TaskFunction_t f, const char *n, uint32_t s, void *a, unsigned p, TaskHandle_t *o, int core) { (void)s; (void)a; (void)p; (void)o; (void)core; if (!strcmp(n, "pro_render")) RENDER_TASK = f; return pdPASS; }
BaseType_t xTaskNotifyGive(TaskHandle_t t) { (void)t; return pdTRUE; }
void vTaskDelete(TaskHandle_t t) { (void)t; }
uint32_t ulTaskNotifyTake(BaseType_t c, TickType_t w) { (void)c; (void)w; if (RENDER_PASSES && --RENDER_PASSES == 0) longjmp(RENDER_OUT, 1); return 0; }
void vTaskDelay(TickType_t t) { (void)t; }
uint32_t uxTaskGetStackHighWaterMark(TaskHandle_t t) { (void)t; return 0; }
esp_err_t esp_task_wdt_add(void *t) { (void)t; return ESP_OK; }
esp_err_t esp_task_wdt_reset(void) { return ESP_OK; }
static const char *RENDER_PHASE;   // the render task's crumb, as last_words would keep it
void last_words_phase(lw_task_t t, const char *p) { if (t == LW_RENDER) RENDER_PHASE = p; }
size_t heap_caps_get_free_size(unsigned c) { (void)c; return 0; }
size_t heap_caps_get_largest_free_block(unsigned c) { (void)c; return 0; }
uint8_t config_load_brightness(void) { return 220; }
int config_load_pins(char ids[CFG_PINS_MAX][CFG_PIN_BYTES]) { (void)ids; return 0; }
void config_save_pins(const char (*ids)[CFG_PIN_BYTES], int n) { (void)ids; (void)n; }
static bool MUTED = false;   // the Sound setting the beep reads
static int BEEPS;
// The link stayed too busy to take a person's action (cable_link_send's 200 ms, #5475): open, pick, ✕, read and
// needs.text return false.
static bool UNSENT;
bool pro_settings_muted(void) { return MUTED; }
bool audio_speak(const int16_t *samples, uint32_t count, bool whole) { (void)whole; return samples && count; }
void audio_speak_more(uint32_t count, bool whole) { (void)count; (void)whole; }
static int SILENCED;
void audio_silence(void) { SILENCED++; }
void audio_speech_volume(unsigned percent) { (void)percent; }
static bool SPEAKS;   // the speaker still reads the clip
bool audio_speaking(void) { return SPEAKS; }
static bool UNHEARD, FAILED;   // the clip ends unplayed: before its first sample, or in the middle
bool audio_played(void) { return !UNHEARD && !FAILED; }
bool audio_unheard(void) { return UNHEARD; }
bool audio_speech_waits(void) { return false; }
static bool SETTLED = true;   // the supply stands still after the start
bool audio_speech_ready(void) { return SETTLED; }
unsigned audio_speech_level(void) { return 0; }
bool audio_beep_active(void) { return false; }
bool pro_rec_recording(void) { return pro_voice_open() && !pro_voice_waiting(); }
static bool REC_SENDS;   // the recorder has not let go yet
bool pro_rec_active(void) { return REC_SENDS; }
static char TOLD[128];   // what Chief was told, in order
static bool CHIEF_REFUSED;   // the link does not take it
static const char *VOICES_BY = "";
bool pro_cable_chief(const char *op, const char *what) {
    CHECK(LOCK_DEPTH == 0);
    (void)what;
    const size_t n = strlen(TOLD);
    snprintf(TOLD + n, sizeof TOLD - n, "%s ", op);
    if (!strcmp(op, "voices")) VOICES_BY = what;
    return !CHIEF_REFUSED;
}
static char LINE_OP[16], LINE_TO[ID_MAX];   // the last thing said of a line of Live, and whose it is
bool pro_cable_line(const char *op, const char *to) {
    CHECK(LOCK_DEPTH == 0 && to[0]);
    snprintf(LINE_OP, sizeof LINE_OP, "%s", op);
    snprintf(LINE_TO, sizeof LINE_TO, "%s", to);
    return true;
}
void audio_beep(void) { CHECK(LOCK_DEPTH == 0); BEEPS++; }
static bool WAS_UPDATED;   // fw_was_updated: this boot is the first of an update
bool fw_was_updated(char *version, size_t cap) { if (WAS_UPDATED) snprintf(version, cap, "0.1.0"); return WAS_UPDATED; }
static bool UNCONFIRMED;   // fw_update_unconfirmed: a fresh install, not confirmed yet
bool fw_update_unconfirmed(void) { return UNCONFIRMED; }
static int ALIVE_LINES;   // the heartbeat's RAM line with the field measures
void ram_telemetry_periodic(const char *tag, const field_measures_t *m) { CHECK(!strcmp(tag, "alive") && m); ALIVE_LINES++; }
// A snapshot a minute apart, one idle task: enough for the heartbeat's `load` line to be written. CPU_EMPTY: the next
// one could not be taken (n 0).
static bool CPU_EMPTY;
void cpu_load_sample(cpu_snapshot_t *out)
{
    static uint32_t at;
    at += 60000000u;
    memset(out, 0, sizeof *out);
    if (CPU_EMPTY) {
        CPU_EMPTY = false;
        return;
    }
    out->at = at;
    out->n = 1;
    out->task[0] = (cpu_task_t){ .id = 1, .run = at, .core = 0, .name = "IDLE0" };
}
// The supply's minute read (board/power_pro.c, test_power_pins.c): I2C, so outside pro_app's lock, and under its own
// crumb, so a hang in it is not taken for the render's.
static int POWER_READS;
void power_read_supply(void) { CHECK(LOCK_DEPTH == 0 && RENDER_PHASE && !strcmp(RENDER_PHASE, "power.read")); POWER_READS++; }
void pro_frame_init(void) {}
uint32_t pro_frame_present(const ht_scene_t *p, const ht_scene_t *n, uint32_t *px) { (void)p; (void)n; if (px) *px = 1; return 0; }
void pro_display_set_brightness(uint8_t l) { (void)l; }
void pro_display_power(bool on) { (void)on; }
pro_touch_sample_t pro_touch_poll(int *x, int *y) { (void)x; (void)y; return PRO_TOUCH_NONE; }   // the task body only
bool pro_touch_wait(uint32_t timeout_ms) { (void)timeout_ms; return false; }

static struct {   // what the last contact (or call) made the app send
    int opens, begins, end_send, end_abort, lib_fail_next;
    bool abort_was_pending, open_swipe;
    char open_id[ID_MAX];
} R;
static struct { bool open, pending, waiting, hold_pending, refuse; int lost; char agent[ID_MAX], to[ID_MAX], upload[24]; } V;
static struct { int n, offset[64]; uint32_t request[64]; bool ok, supported; } LIB = {.ok = true, .supported = true};

bool pro_cable_send_open(const char *id, const char *row, bool swipe) { CHECK(LOCK_DEPTH == 0); (void)row; R.opens++; R.open_swipe = swipe; snprintf(R.open_id, sizeof R.open_id, "%s", id); return !UNSENT; }
bool pro_cable_request_library(int offset, uint32_t request) {
    CHECK(LOCK_DEPTH == 0);
    if (LIB.n < 64) { LIB.offset[LIB.n] = offset; LIB.request[LIB.n] = request; LIB.n++; }
    return LIB.ok;
}
bool pro_cable_library_supported(void) { return LIB.supported; }
uint32_t esp_random(void) { static uint32_t n = 0x1000; return n++; }
cable_link_stats_t cable_link_stats(void) { return (cable_link_stats_t){0}; }
void cable_link_sender(cable_sender_t who) { (void)who; }
void cable_link_sender_max_take(uint32_t max_us[CABLE_SENDERS]) { memset(max_us, 0, CABLE_SENDERS * sizeof max_us[0]); }
uint32_t cable_link_send_max_take(void) { return 0; }
void pro_cable_counters(uint32_t *bad, uint32_t *unknown) { *bad = 0; *unknown = 0; }
static bool GATE_IN_BEGIN;   // the race: an offer's gate lands while a voice start is between its gate check and its begin
void pro_voice_begin(const char *agent, const char *reply, const char *upload, const char *to) {
    CHECK(LOCK_DEPTH == 0 && !reply);   // the Pro answers no card
    snprintf(V.to, sizeof V.to, "%s", to);
    snprintf(V.upload, sizeof V.upload, "%s", upload ? upload : "");
    if (GATE_IN_BEGIN) (void)pro_app_begin_update_gate();
    R.begins++;
    if (V.refuse) return;
    V.open = true; V.pending = true; V.waiting = false;
    snprintf(V.agent, sizeof V.agent, "%s", agent);
}
static bool TIMED;   // the last note was ended by the clock
void pro_rec_timed(void) { CHECK(LOCK_DEPTH == 0); TIMED = true; }
void pro_voice_end(bool send) {
    CHECK(LOCK_DEPTH == 0);
    if (send) { R.end_send++; V.waiting = true; }
    else { R.end_abort++; R.abort_was_pending = V.pending; V.open = V.pending = V.waiting = false; }
}
bool pro_voice_open(void) { return V.open; }
bool pro_voice_start_pending(void) { return V.pending; }
bool pro_voice_waiting(void) { return V.waiting; }
// TICK_IN_CLOSE: the render task's tick lands right after the voice closes, before the result takes the lock (#4943).
static bool TICK_IN_CLOSE;
void pro_voice_close(void) {
    CHECK(LOCK_DEPTH == 0);
    V.open = V.pending = V.waiting = false;
    if (TICK_IN_CLOSE) { TICK_IN_CLOSE = false; pro_app_tick(); }
}
void pro_voice_link_lost(void) { CHECK(LOCK_DEPTH == 0); V.lost++; V.open = V.pending = V.waiting = false; }
void pro_voice_tick(uint32_t t) { (void)t; }
static bool SPEAKS;
bool pro_rec_speaking(void) { return SPEAKS; }
bool pro_rec_voice(void) { return false; }
void pro_rec_word(void) {}
static unsigned LEVEL, LOUDEST;   // how loud the words in it were, and what is heard now
unsigned pro_rec_level(void) { return LEVEL; }
static unsigned BEHIND, PERSON;
void pro_rec_person(unsigned level) { PERSON = level; }
unsigned pro_rec_near(void) { return LOUDEST && LOUDEST * 2 >= PERSON && LOUDEST * 2 >= BEHIND * 3 ? 0 : 500; }
unsigned pro_rec_since(void) { return 500; }
unsigned pro_rec_loudness(void) { return 0; }
static bool ROOM_TALKS;
bool pro_rec_room(void) { return ROOM_TALKS; }

static pro_touch_t TCH;
// What the app sent, as the effect it performed.
static pod_out_t effect_of(void) {
    pod_out_t o;
    memset(&o, 0, sizeof o);
    if (R.opens) { o.fx = POD_FX_AGENT_OPEN; snprintf(o.agent, sizeof o.agent, "%s", R.open_id); }
    else if (R.begins) { o.fx = POD_FX_VOICE_BEGIN; snprintf(o.agent, sizeof o.agent, "%s", V.agent); }
    else if (R.end_send) { o.fx = POD_FX_VOICE_END; snprintf(o.agent, sizeof o.agent, "%s", V.agent); }
    else if (R.end_abort) { o.fx = R.abort_was_pending ? POD_FX_VOICE_END : POD_FX_VOICE_ABORT; snprintf(o.agent, sizeof o.agent, "%s", V.agent); }
    return o;
}
// A contact on the controller's axes, through the finger task's rules into pro_app. The recorder "starts" (the
// async worker) once the contact returns, unless a test holds it back.
static pod_out_t contact(bool down, int x, int y, bool *changed) {
    now += 16;
    (void)pod_ui_take_changed(&U);
    (void)pro_app_test_take_dirty();
    memset(&R, 0, sizeof R);
    const int ux = x, uy = y;
    // The controller reports no position on a lift, so the task hands Pod the last held point. A replay that names a
    // lift point of its own (to test the tap's hit and slop) goes to pro_app_touch directly.
    if (!down && TCH.prev && (ux != TCH.last_x || uy != TCH.last_y)) {
        CHECK(pro_app_touch(false, ux, uy));
        TCH.prev = false;
        if (!V.hold_pending) V.pending = false;
        *changed = pro_app_test_take_dirty();
        return effect_of();
    }
    pro_touch_feed(&TCH, down ? PRO_TOUCH_ONE : PRO_TOUCH_NONE, ux, uy);
    if (!V.hold_pending) V.pending = false;
    *changed = pro_app_test_take_dirty();
    CHECK(LOCK_DEPTH == 0);
    return effect_of();
}
// A tap on the rendered hit: DOWN and UP at its centre, as the GT911 reports it, then the redraw a change causes.
static pod_out_t tap_at(int x, int y) {
    bool c1 = false, c2 = false;
    pod_out_t d = contact(true, x, y, &c1);
    CHECK(d.fx == POD_FX_NONE);
    pod_out_t u = contact(false, x, y, &c2);
    render();
    return u;
}
// A drag from (x0,y0) to (x1,y1) in n MOVEs of 16 ms each, then the lift. Returns the effect of the lift.
static pod_out_t drag(int x0, int y0, int x1, int y1, int n) {
    bool c = false;
    contact(true, x0, y0, &c);
    for (int i = 1; i <= n; i++) contact(true, x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, &c);
    pod_out_t o = contact(false, x1, y1, &c);
    render();
    return o;
}
static void expect(pod_out_t o, pod_effect_t fx, const char *agent) {
    CHECK(o.fx == fx);
    if (agent) CHECK(!strcmp(o.agent, agent));
}

// Two tabs. Backend holds a1 (working) and a2 (done, with a recap); Frontend holds a3.
static void setup(void) {
    pro_app_test_reset();
    memset(&V, 0, sizeof V);
    memset(&TCH, 0, sizeof TCH);
    memset(&R, 0, sizeof R);
    LIB.n = 0; LIB.ok = true; LIB.supported = true;
    pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Bravo", "codex", "mac", NULL, 0}, {"a3", "Charlie", "claude", "mac", NULL, 0}};
    pod_ui_roster(&U, rows, 3);
    cable_swarm_t sw[2] = {{.agents = 2, .panes = 2}, {.agents = 1, .panes = 1}};
    snprintf(sw[0].id, sizeof sw[0].id, "s0"); snprintf(sw[0].name, sizeof sw[0].name, "Backend");
    snprintf(sw[1].id, sizeof sw[1].id, "s1"); snprintf(sw[1].name, sizeof sw[1].name, "Frontend");
    static cable_swarm_members_t members;
    memset(&members, 0, sizeof members);
    members.count[0] = 2; snprintf(members.id[0][0], ID_MAX, "a1"); snprintf(members.id[0][1], ID_MAX, "a2");
    members.count[1] = 1; snprintf(members.id[1][0], ID_MAX, "a3");
    pod_ui_swarms(&U, sw, 2, &members, "s0", NULL, 0);
    pro_app_link(true, "mac");
    pod_ui_turn(&U, "a1", "started", "", 0, 500);
    pod_ui_turn(&U, "a1", "activity", "Reading files", 3, 600);
    pod_ui_turn(&U, "a2", "done", "", 0, 500);
    pod_ui_recap(&U, "a2", "Fixed the parser. Added two tests.", false);
    pod_ui_recap(&U, "a1", "Earlier it renamed the module.", true);
    render();
}

// "Not sent": a person's action the link was too busy to take (#5475) never goes quietly.
static bool not_sent(void) {
    const bool shown = LOCK_DEPTH == 0 && U.notice_on && !strcmp(U.notice, "Not sent");
    U.notice_on = false;
    return shown;
}
// Where a person goes: Live, a tile, a note on a1, Chief's open microphone.
static void to_live(void) {
    (void)drag(600, 330, 120, 330, 8);
    CHECK(U.nav.screen == POD_LIVE && !strcmp(pod_ui_screen_name(&U), "live"));
}
static const pod_hit_t *tile(const char *id) {
    for (int i = 0; i < U.frame.hit_count; i++)
        if (U.frame.hits[i].action == POD_A_FOLLOW && !strcmp(U.frame.hits[i].id, id)) return &U.frame.hits[i];
    return NULL;
}
static pod_out_t tap_tile(const char *id) {
    render();   // the frame a person sees
    const pod_hit_t *h = tile(id);
    CHECK(h);
    return tap_at(h->x + h->w / 2, h->y + h->h / 2);
}
static bool on_live(void) { return !strcmp(pod_ui_screen_name(&U), "live"); }
static void change_touch(void) {
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, 360, 400);
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
}
// The alert tests' ground: Live on a lit glass, nothing beeped yet.
static void notif_setup(void) {
    setup();
    MUTED = false; BEEPS = 0;
    now = 5300;
    render();
}
static void notif_room(void) { notif_setup(); to_live(); now = 5300; }
static void to_note(void) {   // a1's, recording
    notif_setup();
    to_live();
    expect(tap_tile("a1"), POD_FX_VOICE_BEGIN, "a1");
    CHECK(V.open && pod_ui_talking(&U) && !strcmp(U.model.chief.direct, "a1"));
}
static void to_chief(void) {
    notif_setup();
    pro_app_chief_ready(false, false);
    render();
    expect(tap_at(360, 360), POD_FX_VOICE_BEGIN, "@chief");
    CHECK(V.open && pod_ui_talking(&U) && !strcmp(pod_ui_screen_name(&U), "listen"));
    now += POD_TWICE_MS;   // the next tap is one of its own
}
// The feeds below come in the order the app and the daemon produce them (followApp: the agents list, then `focus`; the app may
// switch its selected tab in the same moment, so a swarms push and roster feeds follow).
static cable_swarm_members_t FM;
static void feed_swarms(const char *selected, const cable_tile_t *tiles, int ntiles) {
    cable_swarm_t sw[2] = {{.agents = 2, .panes = 2}, {.agents = 1, .panes = 1}};
    snprintf(sw[0].id, sizeof sw[0].id, "s0"); snprintf(sw[0].name, sizeof sw[0].name, "Backend");
    snprintf(sw[1].id, sizeof sw[1].id, "s1"); snprintf(sw[1].name, sizeof sw[1].name, "Frontend");
    memset(&FM, 0, sizeof FM);
    FM.count[0] = 2; snprintf(FM.id[0][0], ID_MAX, "a1"); snprintf(FM.id[0][1], ID_MAX, "a2");
    FM.count[1] = 1; snprintf(FM.id[1][0], ID_MAX, "a3");
    pod_ui_swarms(&U, sw, 2, &FM, selected, tiles, ntiles);
}
static void feed_roster_of_tab(int tab) {   // agents.* is the window's tab
    pod_roster_row_t r0[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Bravo", "codex", "mac", NULL, 0}};
    pod_roster_row_t r1[] = {{"a3", "Charlie", "claude", "mac", NULL, 0}};
    if (tab == 0) pod_ui_roster(&U, r0, 2); else pod_ui_roster(&U, r1, 1);
}
static void library_of(int n) {   // the first n of the three, whatever tab the window shows
    pod_library_row_t rows[] = {{"a1", "Alpha", "claude", "mac", "working", 5, NULL, 0}, {"a2", "Bravo", "codex", "mac", "finished", 50, NULL, 0},
                                {"a3", "Charlie", "claude", "mac", "idle", 70, NULL, 0}};
    pod_ui_sweep_begin(&U, now);
    pod_ui_library_page(&U, rows, n, 0, n, now);
}

static bool utf8_ok(const char *s) {
    const unsigned char *p = (const unsigned char *)s;
    while (*p) {
        int n = *p < 0x80 ? 0 : (*p >> 5) == 6 ? 1 : (*p >> 4) == 14 ? 2 : (*p >> 3) == 30 ? 3 : -1;
        if (n < 0) return false;
        p++;
        while (n--) { if ((*p & 0xC0) != 0x80) return false; p++; }
    }
    return true;
}

// LOW: the notice (80 bytes) and the two lines the views build are cut on a codepoint boundary.
static void utf8_cuts(void) {
    setup();
    char long_text[200];
    long_text[0] = 0;
    for (int i = 0; i < 60; i++) strcat(long_text, "\xc4\x91");   // 2-byte codepoints: an odd cut would split one
    pod_ui_notice(&U, long_text, now);
    CHECK(utf8_ok(U.notice) && strlen(U.notice) < sizeof U.notice);
    char sub[96] = "";
    snprintf(sub, sizeof sub, "%s", "ab\xe2\x80\xa2\xe2\x80");
    pod_utf8_trim(sub);
    CHECK(utf8_ok(sub) && !strcmp(sub, "ab\xe2\x80\xa2"));
}

// M7: now_ms wraps. The sweep clock and the elapsed clock use signed differences.
static void clock_wrap(void) {
    setup();
    pod_ui_sweep_begin(&U, 0x10u);
    CHECK(!pod_ui_sweep_due(&U, 0xFFFFFFF0u));            // 0xFFFFFFF0 is before 0x10 on the wrapped clock
    pod_ui_sweep_abort(&U);
    pod_agent_t a;
    memset(&a, 0, sizeof a);
    a.state = POD_WORKING; a.elapsed_s = 5; a.event_ms = 0xFFFFFFF0u;
    CHECK(pod_agent_secs(&a, 0xFFFFFFF0u + 70000u) == 75);
    CHECK(pod_agent_secs(&a, 0xFFFFFFE0u) == 5);          // a clock behind the event: no huge elapsed
}

static void roster_after_swarms_rebuilds_tabs(void) {
    // The swarm frame can land before the roster: the tabs follow when the agents arrive.
    pro_app_test_reset();
    cable_swarm_t sw[1] = {{.agents = 1, .panes = 1}};
    snprintf(sw[0].id, sizeof sw[0].id, "s0"); snprintf(sw[0].name, sizeof sw[0].name, "Backend");
    static cable_swarm_members_t members;
    memset(&members, 0, sizeof members);
    members.count[0] = 1; snprintf(members.id[0][0], ID_MAX, "a1");
    pod_ui_swarms(&U, sw, 1, &members, "s0", NULL, 0);
    CHECK(U.model.tabs[0].agent[0] == -1);
    pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}};
    pod_ui_roster(&U, rows, 1);
    CHECK(U.model.tabs[0].agent[0] == 0);
    // An older daemon: no members at all. The tab still counts its agents.
    pod_ui_swarms(&U, sw, 1, NULL, "s0", NULL, 0);
    CHECK(!U.model.tabs[0].members_known && U.model.tabs[0].count == 1);
    CHECK(pod_ui_take_changed(&U));
    CHECK(!pod_ui_take_changed(&U));
}

// Moving an agent in the window (swap two panes, or hand one to another tab) changes who sits where and nothing else.
// Each frame must reach the model as a change, and the same frame twice must not.
static void moved_agent_reaches_the_model(void) {
    pro_app_test_reset();
    pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Bravo", "codex", "mac", NULL, 0}, {"a3", "Charlie", "claude", "mac", NULL, 0}};
    pod_ui_roster(&U, rows, 3);
    cable_swarm_t sw[2] = {{.agents = 2, .panes = 2}, {.agents = 1, .panes = 1}};
    snprintf(sw[0].id, sizeof sw[0].id, "s0"); snprintf(sw[0].name, sizeof sw[0].name, "Backend");
    snprintf(sw[1].id, sizeof sw[1].id, "s1"); snprintf(sw[1].name, sizeof sw[1].name, "Frontend");
    static cable_swarm_members_t m;
    memset(&m, 0, sizeof m);
    m.count[0] = 2; snprintf(m.id[0][0], ID_MAX, "a1"); snprintf(m.id[0][1], ID_MAX, "a2");
    m.count[1] = 1; snprintf(m.id[1][0], ID_MAX, "a3");
    cable_tile_t t[2] = {{0, 0, 500, 1000, "a1"}, {500, 0, 1000, 1000, "a2"}};
    pod_ui_swarms(&U, sw, 2, &m, "s0", t, 2);
    CHECK(pod_ui_take_changed(&U));
    pod_ui_swarms(&U, sw, 2, &m, "s0", t, 2);
    CHECK(!pod_ui_take_changed(&U));                         // the same frame: nothing to redraw
    // Swap the two panes: same tab, same counts, same rectangles.
    snprintf(t[0].agent_id, ID_MAX, "a2"); snprintf(t[1].agent_id, ID_MAX, "a1");
    snprintf(m.id[0][0], ID_MAX, "a2"); snprintf(m.id[0][1], ID_MAX, "a1");
    uint32_t rev = U.model.revision;
    pod_ui_swarms(&U, sw, 2, &m, "s0", t, 2);
    CHECK(U.model.revision != rev && pod_ui_take_changed(&U));
    CHECK(U.model.tabs[0].agent[0] == 1 && U.model.tabs[0].agent[1] == 0);
    // Move a2 to the other tab: both tabs' members change, the selected tab keeps its count of one.
    m.count[0] = 1; snprintf(m.id[0][0], ID_MAX, "a1");
    m.count[1] = 2; snprintf(m.id[1][0], ID_MAX, "a3"); snprintf(m.id[1][1], ID_MAX, "a2");
    sw[0].agents = sw[0].panes = 1; sw[1].agents = sw[1].panes = 2;
    pod_ui_swarms(&U, sw, 2, &m, "s1", NULL, 0);
    CHECK(pod_ui_take_changed(&U));
    CHECK(U.model.tabs[1].count == 2 && U.model.tabs[0].count == 1);
    // Only the order of a non-selected tab's members changes (no tiles for it): still a change.
    snprintf(m.id[1][0], ID_MAX, "a2"); snprintf(m.id[1][1], ID_MAX, "a3");
    pod_ui_swarms(&U, sw, 2, &m, "s0", t, 1);
    pod_ui_take_changed(&U);
    snprintf(m.id[1][0], ID_MAX, "a3"); snprintf(m.id[1][1], ID_MAX, "a2");
    pod_ui_swarms(&U, sw, 2, &m, "s0", t, 1);
    CHECK(pod_ui_take_changed(&U));
}

static void sweep_schedule(void) {
    pro_app_test_reset();
    CHECK(!pod_ui_sweep_due(&U, 0));                       // not linked
    pod_ui_link(&U, true);
    CHECK(pod_ui_sweep_due(&U, 100));
    pod_ui_sweep_begin(&U, 100);
    pod_library_row_t r[] = {{"a1", "A", "claude", "", "idle", 1, NULL, 0}};
    CHECK(pod_ui_library_page(&U, r, 1, 0, 1, 150) == -1);
    CHECK(!pod_ui_sweep_due(&U, 20000));                   // quiet until 30 s after the start
    CHECK(pod_ui_sweep_due(&U, 100 + POD_SWEEP_MS));
    pod_ui_sweep_begin(&U, 100 + POD_SWEEP_MS);
    CHECK(!pod_ui_sweep_due(&U, 100 + POD_SWEEP_MS + 1));
    CHECK(pod_ui_sweep_due(&U, 100 + 2 * POD_SWEEP_MS + 1));   // a stalled sweep starts over
    pod_ui_link(&U, false);                                // the link drops: abandoned, no end
    CHECK(!pod_ui_sweeping(&U) && !pod_ui_sweep_due(&U, 900000));
    pod_ui_link(&U, true);
    CHECK(pod_ui_sweep_due(&U, 900001));
    pod_ui_sweep_begin(&U, 900001);
    pod_ui_library_page(&U, r, 1, 0, 1, 900002);
    // The swarms changing asks for another.
    cable_swarm_t sw[1] = {{.agents = 1, .panes = 1}};
    snprintf(sw[0].id, sizeof sw[0].id, "s0");
    CHECK(!pod_ui_sweep_due(&U, 900100));
    pod_ui_swarms(&U, sw, 1, NULL, "s0", NULL, 0);
    CHECK(pod_ui_sweep_due(&U, 900200));
    pod_ui_sweep_begin(&U, 900200);
    pod_ui_library_page(&U, r, 1, 0, 1, 900210);
    pod_ui_swarms(&U, sw, 1, NULL, "s0", NULL, 0);        // the same frame again: nothing to look up
    CHECK(!pod_ui_sweep_due(&U, 900300));
    // A page that does not move on ends the walk instead of looping.
    pod_ui_sweep_begin(&U, 910000);
    CHECK(pod_ui_library_page(&U, r, 1, 0, 50, 910001) == 1);
    CHECK(pod_ui_library_page(&U, r, 1, 0, 50, 910002) == -1 && !pod_ui_sweeping(&U));
}

enum { K_TEXT = 1, K_RECT_AA = 4, K_RECT_RIM = 5 };
#define STACK_BYTES 131072   // the smallest stack pthreads accept everywhere (glibc on arm64 refuses less)
#define CABLE_STACK_BUDGET 3584   // of the device's 12 KB: kept at its old, tighter figure (the parser alone is ~7 KB of the rest)
static void *idle_task(void *arg) { (void)arg; return NULL; }
// Run fn on a fresh STACK_BYTES stack painted with 0xA5; return the bytes it touched (the high-water mark).
// The stack is mmap'd with a PROT_NONE page below it, so running past its end faults like the device's guard does.
static size_t stack_used(void *(*fn)(void *)) {
    size_t pg = (size_t)sysconf(_SC_PAGESIZE);
    size_t guard = pg < STACK_BYTES ? STACK_BYTES : pg;
    unsigned char *m = mmap(NULL, guard + STACK_BYTES, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
    CHECK(m != MAP_FAILED);
    CHECK(mprotect(m, guard, PROT_NONE) == 0);
    unsigned char *stk = m + guard;
    memset(stk, 0xA5, STACK_BYTES);
    pthread_attr_t attr;
    CHECK(pthread_attr_init(&attr) == 0);
    CHECK(pthread_attr_setstack(&attr, stk, STACK_BYTES) == 0);
    pthread_t th;
    CHECK(pthread_create(&th, &attr, fn, NULL) == 0);
    CHECK(pthread_join(th, NULL) == 0);
    size_t low = 0;
    while (low < STACK_BYTES && stk[low] == 0xA5) low++;
    munmap(m, guard + STACK_BYTES);
    return STACK_BYTES - low;
}

// ---- what pro_app adds: the app layer's own rules ------------------------------------------------------------------
static const pod_agent_t *agent(const char *id) { return pod_model_find(&U.model, id); }
static pro_library_row_t LP0[6], LP1[2];
static void library_pages(void) {
    static const pro_library_row_t p0[6] = {
        {"a1", "Alpha", "claude", "Mac", "working", 4, NULL, 0}, {"a2", "Bravo", "codex", "Mac", "idle", 90, NULL, 0},
        {"b1", "Delta", "gemini", "Box", "working", 3, NULL, 0}, {"b2", "Echo", "codex", "Box", "question", 8, NULL, 0},
        {"c1", "Other", "claude", "Box", "idle", 500, NULL, 0}, {"c2", "Other2", "claude", "Box", "idle", 600, NULL, 0}};
    static const pro_library_row_t p1[2] = {{"c3", "Other3", "claude", "Box", "idle", 700, NULL, 0}, {"c4", "Other4", "claude", "Box", "idle", 800, NULL, 0}};
    memcpy(LP0, p0, sizeof LP0);
    memcpy(LP1, p1, sizeof LP1);
}

// R3: a started turn, then a pane that is not live: the late read must not revive it (no 25 s expiry either).
static void pro_app_test_turn_gates(void) {
    setup();
    now = 2000;
    // A read before any turn started on a2 says nothing.
    pro_app_turn("a2", "verb", "Reading...", -1);
    pro_app_turn("a2", "activity", "Looking", 1);
    CHECK(agent("a2")->state == POD_DONE && !agent("a2")->verb[0] && !agent("a2")->activity[0]);
    // An agent Pod does not hold is ignored (owner decision 5): nothing is created.
    pro_app_turn("zz", "started", "Thinking", 0);
    CHECK(agent("zz") == NULL);
    // A generic label is liveness, not a word.
    pro_app_turn("a2", "started", "Processing", 0);
    CHECK(agent("a2")->state == POD_WORKING && !agent("a2")->verb[0]);
    pro_app_turn("a2", "verb", "Pondering...", -1);
    CHECK(!strcmp(agent("a2")->verb, "Pondering"));
    // What it does comes from `action`, whitespace collapsed; an absent elapsed keeps the model's.
    now = 5000;
    pro_app_turn("a2", "activity", "  Reading   the\n files ", 7);
    CHECK(!strcmp(agent("a2")->activity, "Reading the files") && agent("a2")->elapsed_s == 7);
    pro_app_turn("a2", "activity", "", -1);
    CHECK(!strcmp(agent("a2")->activity, "Reading the files") && agent("a2")->elapsed_s == 7);
    pro_app_turn("a2", "activity", "", 9);
    CHECK(agent("a2")->elapsed_s == 9);
    // 25 s is not a limit: still working after a minute of silence, and a late read still counts (owner decision 1).
    now += 60000;
    pro_app_turn("a2", "verb", "Still going", -1);
    CHECK(agent("a2")->state == POD_WORKING && !strcmp(agent("a2")->verb, "Still going"));
    // After done, the late reads are dropped.
    pro_app_turn("a2", "done", "", 0);
    CHECK(agent("a2")->state == POD_DONE);
    pro_app_turn("a2", "verb", "Late", -1);
    pro_app_turn("a2", "activity", "Late sentence", 3);
    CHECK(agent("a2")->state == POD_DONE && strcmp(agent("a2")->verb, "Late") && strcmp(agent("a2")->activity, "Late sentence"));
    // error ends it too
    pro_app_turn("a2", "started", "", 0);
    pro_app_turn("a2", "error", "", 0);
    CHECK(agent("a2")->state == POD_IDLE);
}

static void pro_app_test_step_after_done(void) {
    setup();
    now = 2000;
    pro_app_turn("a2", "started", "Thinking", 0);
    pro_app_turn("a2", "step", "Read - pod_model.c", -1);
    CHECK(agent("a2")->state == POD_WORKING && agent("a2")->step_count == 1);
    pro_app_turn("a2", "done", "", 0);
    CHECK(agent("a2")->state == POD_DONE);
    int steps = agent("a2")->step_count;
    pro_app_turn("a2", "step", "Edit - pod_nav.c", -1);
    CHECK(agent("a2")->state == POD_DONE && agent("a2")->step_count == steps);
    // A step into an agent that never started is not a turn either.
    pro_app_turn("a3", "step", "Read - x.c", -1);
    CHECK(agent("a3")->state != POD_WORKING);
}

static void pro_app_test_new_turn_only(void) {
    setup();
    now = 2000;
    pro_app_turn("a2", "started", "Thinking", 0);
    CHECK(agent("a2")->since_ms == 2000 && agent("a2")->elapsed_s == 0 && !strcmp(agent("a2")->verb, "Thinking"));
    now = 9000;
    pro_app_turn("a2", "activity", "Reading", 7);
    pro_app_turn("a2", "started", "Pondering", 0);            // the heartbeat of the same live turn
    CHECK(agent("a2")->since_ms == 2000);                    // the clock was reset once, not again
    CHECK(agent("a2")->elapsed_s == 7 && !strcmp(agent("a2")->activity, "Reading"));   // the sentence survives it
    CHECK(!strcmp(agent("a2")->verb, "Pondering"));          // it only refreshed the word
    pro_app_turn("a2", "done", "", 0);
    now = 12000;
    pro_app_turn("a2", "started", "Again", 0);               // a new turn after done is a new clock
    CHECK(agent("a2")->since_ms == 12000 && agent("a2")->elapsed_s == 0);
    // A link drop ends every turn's liveness: the next started is a new turn.
    now = 13000;
    pro_app_link(false, NULL);
    pro_app_link(true, "mac");
    now = 14000;
    pro_app_turn("a2", "started", "Again", 0);
    CHECK(agent("a2")->since_ms == 14000);
}

static void pro_app_test_summary_and_question(void) {
    setup();
    now = 3000;
    pro_app_turn("a1", "started", "", 0);
    // A live summary ends the turn; `full` wins over `recap`.
    pro_app_summary("a1", "short", "the recap", "the long recap", false, POD_TIER_SILENT);
    CHECK(agent("a1")->state == POD_DONE && strstr(agent("a1")->recap, "the long recap") && !strstr(agent("a1")->recap, "the recap\n"));
    // A restore summary is history: no end of turn.
    pro_app_turn("a2", "started", "", 0);
    pro_app_summary("a2", "old text", NULL, NULL, true, POD_TIER_SILENT);
    CHECK(agent("a2")->state == POD_WORKING);
    // "done" is not a text
    pro_app_summary("a3", "done", NULL, NULL, false, POD_TIER_SILENT);
    CHECK(agent("a3")->recap[0] == 0);
    // Questions: held while open, closed by the daemon; a new turn does not close one.
    pro_app_question("a1", "r1", "Which branch?", false);
    CHECK(pro_app_question_open("a1") && agent("a1")->state == POD_ASKING);
    pro_app_question_close("a1", "r1");
    CHECK(!pro_app_question_open("a1"));
    pro_app_question("a1", "r1", NULL, false);
    CHECK(pro_app_question_open("a1") && !strcmp(agent("a1")->question, "Needs your answer"));
    pro_app_turn("a1", "started", "", 0);
    CHECK(pro_app_question_open("a1") && pod_model_eff(&U.model, agent("a1")) == POD_ASKING);
    CHECK(!strcmp(pod_model_asks(&U.model, agent("a1")), "Needs your answer"));
    pro_app_question("zz", "r1", "ghost?", false);
    CHECK(!pro_app_question_open("zz"));
}

// R14/R15: the sweep is driven from the tick, one request in flight, retried, and it dies with the link.
static void pro_app_test_link_drop(void) {
    setup();
    library_pages();
    now = 1000;
    pro_app_tick();                                           // linked, never swept: due
    CHECK(pod_ui_sweeping(&U) && LIB.n == 1 && LIB.offset[0] == 0);
    uint32_t first = LIB.request[0];
    pro_app_library(LP0, 6, 0, 8);                            // page 0 of 8: the walk goes on to offset 6
    CHECK(pod_ui_sweeping(&U) && LIB.n == 2 && LIB.offset[1] == 6 && LIB.request[1] > first);
    // Sweep in flight, link drops: no sweep, nothing waits forever.
    pro_app_link(false, NULL);
    CHECK(!pod_ui_sweeping(&U));
    int n = LIB.n;
    now = 1500;
    pro_app_tick();
    CHECK(LIB.n == n && !pod_ui_sweeping(&U));                 // unlinked: no request
    pro_app_link(true, "mac");
    now = 2000;
    pro_app_tick();                                            // the next sweep restarts at offset 0
    CHECK(pod_ui_sweeping(&U) && LIB.n == n + 1 && LIB.offset[n] == 0);
    pro_app_library(LP0, 6, 0, 8);
    pro_app_library(LP1, 2, 6, 8);                             // the last page: the sweep is over
    CHECK(!pod_ui_sweeping(&U) && LIB.n == n + 2);
    CHECK(agent("c4") != NULL);
}

// The same computer back inside the 15 s hold (pro_cable's relink): the request the unplug dropped is gone, so the next
// tick asks for the library once, whether a sweep was idle or half-walked, and the app ring stays as it was.
static void pro_app_test_relink(void) {
    setup();
    library_pages();
    static const cable_app_t rows[2] = {{"harness", "Harness", 3, 0, 1}, {"codex", "ChatGPT", 2, 0, 1}};
    pro_app_apps_switch(true);
    pro_app_apps(rows, 2, "codex");
    now = 1000;
    pro_app_tick();
    pro_app_library(LP0, 6, 0, 6);                            // the one page: the sweep is over
    CHECK(!pod_ui_sweeping(&U) && LIB.n == 1);
    now = 3000;
    pro_app_relink();
    pro_app_tick();                                            // at once, not at 31 s
    CHECK(pod_ui_sweeping(&U) && LIB.n == 2 && LIB.offset[1] == 0);
    for (now = 3100; now < 3000 + 3000; now += 100) pro_app_tick();   // unanswered, it is not asked again before its 3 s
    CHECK(LIB.n == 2);
    pro_app_library(LP0, 6, 0, 6);
    for (now = 6000; now < 3000 + POD_SWEEP_MS; now += 500) pro_app_tick();   // answered: quiet until the next sweep
    CHECK(!pod_ui_sweeping(&U) && LIB.n == 2);
    // Unplugged half way through a sweep: its next page is never answered, the walk starts again at 0 on the next tick.
    pro_app_tick();
    CHECK(pod_ui_sweeping(&U) && LIB.n == 3 && LIB.offset[2] == 0);
    pro_app_library(LP0, 6, 0, 8);
    CHECK(LIB.n == 4 && LIB.offset[3] == 6);
    pro_app_relink();
    pro_app_tick();
    CHECK(pod_ui_sweeping(&U) && LIB.n == 5 && LIB.offset[4] == 0);
    // The ring and the roster are as they were.
    CHECK(U.model.app_count == 2 && !strcmp(U.model.app_shown, "codex") && U.model.apps_switch);
    CHECK(agent("a1") != NULL && agent("a3") != NULL);
    CHECK(LOCK_DEPTH == 0);
}

// The same computer back inside the hold, and the turn's turn.done was lost while unplugged: the library page that says it
// finished ends the turn for pro_app too. A late verb does not bring Working back, and the next turn's clock starts at 0.
static void pro_app_test_relink_ends_lost_turn(void) {
    setup();
    now = 2000;
    pro_app_turn("a2", "started", "Thinking", 0);
    now = 756000;
    pro_app_turn("a2", "activity", "Reading", 754);
    pro_app_relink();
    pro_app_tick();
    static const pro_library_row_t page[1] = {{"a2", "Bravo", "codex", "mac", "finished", 5, NULL, 0}};
    pro_app_library(page, 1, 0, 1);
    CHECK(!pod_ui_sweeping(&U) && agent("a2")->state == POD_DONE);
    pro_app_turn("a2", "verb", "Late...", -1);
    CHECK(agent("a2")->state == POD_DONE);
    now = 760000;
    pro_app_turn("a2", "started", "Thinking", 0);
    CHECK(agent("a2")->state == POD_WORKING && agent("a2")->since_ms == 760000 && agent("a2")->elapsed_s == 0);
}

// A page no sweep asked for, by the same rule: one that says the turn runs keeps its clock and sentence, and the heartbeat
// after it refreshes only the word; one that says it finished ends it, so a late read is dropped and the next clock is new.
static void pro_app_test_library_rows_and_the_turn(void) {
    setup();
    now = 2000;
    pro_app_turn("a2", "started", "Thinking", 0);
    now = 9000;
    pro_app_turn("a2", "activity", "Reading", 7);
    static const pro_library_row_t working[1] = {{"a2", "Bravo", "codex", "mac", "working", 1, NULL, 0}};
    pro_app_library(working, 1, 0, 1);
    CHECK(!pod_ui_sweeping(&U) && agent("a2")->state == POD_WORKING);
    pro_app_turn("a2", "started", "Pondering", 0);
    CHECK(agent("a2")->since_ms == 2000 && agent("a2")->elapsed_s == 7 && !strcmp(agent("a2")->activity, "Reading"));
    static const pro_library_row_t finished[1] = {{"a2", "Bravo", "codex", "mac", "finished", 1, NULL, 0}};
    pro_app_library(finished, 1, 0, 1);
    pro_app_turn("a2", "activity", "Late", 9);
    CHECK(agent("a2")->state == POD_DONE && strcmp(agent("a2")->activity, "Late"));
    now = 12000;
    pro_app_turn("a2", "started", "Again", 0);
    CHECK(agent("a2")->state == POD_WORKING && agent("a2")->since_ms == 12000 && agent("a2")->elapsed_s == 0);
}

// Another computer's welcome while the last one's sweep is half walked: the walk starts over for the new computer at the
// next tick, and its first page alone says which library agents stay (none of the last computer's).
static void pro_app_test_other_computer_mid_sweep(void) {
    setup();
    library_pages();
    now = 1000;
    pro_app_tick();
    pro_app_library(LP0, 6, 0, 8);                            // the last computer's page 0; its next page is asked for
    CHECK(pod_ui_sweeping(&U) && LIB.n == 2 && LIB.offset[1] == 6 && agent("c1") != NULL);
    now = 1100;
    pro_app_link(true, "box");                                // the other computer's welcome on the live link
    pro_app_tick();                                            // asked at once, not after the 1 s retry
    CHECK(pod_ui_sweeping(&U) && LIB.n == 3 && LIB.offset[2] == 0);
    static const pro_library_row_t page[1] = {{"d1", "Foxtrot", "claude", "Box", "idle", 30, NULL, 0}};
    pro_app_library(page, 1, 0, 1);
    CHECK(!pod_ui_sweeping(&U) && agent("d1") != NULL);
    CHECK(agent("b1") == NULL && agent("b2") == NULL && agent("c1") == NULL && agent("c2") == NULL);
}

static void pro_app_test_sweep_retries(void) {
    setup();
    library_pages();
    now = 1000;
    LIB.ok = false;                                            // the link is not draining
    pro_app_tick();
    CHECK(pod_ui_sweeping(&U) && LIB.n == 1);
    now = 1500; pro_app_tick(); CHECK(LIB.n == 1);             // not before a second
    now = 2100; LIB.ok = true; pro_app_tick(); CHECK(LIB.n == 2 && LIB.offset[1] == 0);   // the failed one is retried
    now = 4000; pro_app_tick(); CHECK(LIB.n == 2);             // asked at 2100, answered by nobody: wait out 3 s
    now = 5200; pro_app_tick(); CHECK(LIB.n == 3 && LIB.offset[2] == 0 && LIB.request[2] > LIB.request[1]);
    // An older daemon with no library: no sweep, no request
    setup();
    LIB.supported = false;
    now = 1000; pro_app_tick();
    CHECK(LIB.n == 0 && !pod_ui_sweeping(&U));
    // A page nobody asked for feeds rows only
    LIB.supported = true;
    library_pages();
    pro_app_library(LP1, 2, 6, 8);
    CHECK(agent("c3") != NULL && !pod_ui_sweeping(&U));
}

static void pro_app_test_voice_gate(void) {
    setup();
    cable_machine_t m[2];
    memset(m, 0, sizeof m);
    snprintf(m[0].id, sizeof m[0].id, "m-off"); snprintf(m[0].name, sizeof m[0].name, "Box"); snprintf(m[0].state, sizeof m[0].state, "offline");
    snprintf(m[1].id, sizeof m[1].id, "m-link"); snprintf(m[1].name, sizeof m[1].name, "Pc"); snprintf(m[1].state, sizeof m[1].state, "needs-link");
    pro_app_machines(m, 2, "m-off");
    static pro_agent_row_t rows[4];
    rows[0] = (pro_agent_row_t){"a1", "Alpha", "claude", "m-ok", "Mac", NULL, 0};
    rows[1] = (pro_agent_row_t){"a2", "Bravo", "codex", "m-off", "Box", NULL, 0};
    rows[2] = (pro_agent_row_t){"a3", "Charlie", "claude", "m-link", "Pc", NULL, 0};
    rows[3] = (pro_agent_row_t){"a4", "Shell", "terminal", "m-ok", "Mac", NULL, 0};
    pro_app_agents(rows, 4, false, true);
    CHECK(pro_app_test_blocked("a1") == NULL);
    CHECK(!strcmp(pro_app_test_blocked("a2"), "This computer is offline."));
    CHECK(!strcmp(pro_app_test_blocked("a3"), "Link this computer in Harness."));
    CHECK(!strcmp(pro_app_test_blocked("a4"), "Choose an agent pane."));
    CHECK(pro_app_test_blocked("nobody") == NULL);        // unknown: allowed
    pro_app_question("a1", "r1", "Which?", false);
    CHECK(!strcmp(pro_app_test_blocked("a1"), "Answer its question first."));
    pro_app_question_close("a1", "r1");
    CHECK(pro_app_test_blocked("a1") == NULL);
    // Library-only agents are matched by the machine NAME the row carries.
    pro_library_row_t lib[1] = {{"far", "Far", "claude", "Box", "idle", 5, NULL, 0}};
    pro_app_library(lib, 1, 0, 1);
    CHECK(!strcmp(pro_app_test_blocked("far"), "This computer is offline."));
    // The session ends: everything the daemon said is gone, including the machines.
    pro_app_link(false, NULL);
    CHECK(!strcmp(pro_app_test_blocked("a1"), "Not connected"));
    pro_app_link(true, "mac");
    CHECK(pro_app_test_blocked("a2") == NULL);            // the machine list was dropped with the session
}

// L3: a question that arrives with no link is not taken (the cable drops everything but welcome/ping then, and the app
// does not trust a late callback either).
static void question_needs_the_link(void) {
    setup();
    pro_app_link(false, NULL);
    pro_app_question("a1", "r1", "Which one?", false);
    CHECK(!pro_app_question_open("a1"));
    pro_app_link(true, "mac");
    pro_app_question("a1", "r1", "Which one?", false);
    CHECK(pro_app_question_open("a1"));
}

// The daemon re-sends an open question after a link drop: the row returns, but the glass does not wake or beep again.
static void notify_question_resent_after_relink_is_quiet(void) {
    notif_room();
    pro_app_question("a3", "r1", "Which branch?", false);
    CHECK(BEEPS == 1);
    pro_app_link(false, NULL);
    pro_app_link(true, "mac");
    pro_app_sleep(PRO_SLEEP_BUTTON);
    now += 40000;   // past the beep coalescing, so only the repeat check can silence it
    pro_app_question("a3", "r1", "Which branch?", false);
    CHECK(pro_app_question_open("a3") && pod_model_unread_find(&U.model, "a3") && BEEPS == 1 && pro_app_asleep());
    pro_app_question("a3", "r2", "A different one?", false);   // another prompt is news
    CHECK(BEEPS == 2 && !pro_app_asleep());
    pro_app_question_close("a3", "r2");
    now += 40000;
    pro_app_question("a3", "r3", "A different one?", false);   // answered, then asked again: news
    CHECK(BEEPS == 3);
}

// The same prompt under a new request is a new question, even when the close of the last one was lost (Claude
// Code's approvals all read "Do you want to proceed?").
static void notify_question_same_prompt_new_request_beeps(void) {
    notif_room();
    pro_app_question("a3", "r1", "Do you want to proceed?", false);
    CHECK(BEEPS == 1);
    pro_app_link(false, NULL);   // the close of r1 is lost with the link
    pro_app_link(true, "mac");
    now += 40000;
    pro_app_question("a3", "r2", "Do you want to proceed?", false);
    CHECK(BEEPS == 2);
}

// The roster brings each agent's app and caps, and agents.end the view and the tab, into the model under the one lock.
static void agents_carry_app_and_view(void) {
    setup();
    pro_agent_row_t rows[3] = {{.id = "a1", .name = "Alpha", .engine = "claude", .machine = "mac"},
                               {.id = "a2", .name = "Bravo", .engine = "codex", .machine = "mac", .host = "codex",
                                .caps_off = POD_CAP_V | POD_CAP_A},
                               {.id = "a3", .name = "Charlie", .engine = "claude", .machine = "mac", .host = "claude",
                                .caps_off = POD_CAPS_ALL & ~POD_CAP_S}};
    pro_app_agents(rows, 3, true, false);
    CHECK(agent("a1")->caps == POD_CAPS_ALL && !strcmp(agent("a1")->host, ""));
    CHECK(agent("a2")->caps == (POD_CAP_S | POD_CAP_F) && !strcmp(agent("a2")->host, "codex"));
    CHECK(agent("a3")->caps == POD_CAP_S && !strcmp(agent("a3")->host, "claude"));
    CHECK(U.model.machine_view && U.model.has_window);   // setup's swarms listed two tabs
    pro_app_agents(rows, 3, false, true);
    CHECK(!U.model.machine_view && U.model.has_window);
    // A library-only agent never had an `agent` row: everything is allowed.
    now += 1000;
    pro_app_tick();
    static const pro_library_row_t lib[1] = {{"far", "Stylist", "codex", "Box", "idle", 5, NULL, 0}};
    pro_app_library(lib, 1, 0, 1);
    CHECK(agent("far") && agent("far")->caps == POD_CAPS_ALL);
    CHECK(LOCK_DEPTH == 0);
}

// a1 may talk; a2 (ChatGPT) withholds voice and approval; a3 is a plain terminal without voice.
static void no_voice_rows(void) {
    static const pro_agent_row_t rows[3] = {{.id = "a1", .name = "Alpha", .engine = "claude", .machine = "mac"},
                                            {.id = "a2", .name = "Bravo", .engine = "codex", .machine = "mac", .host = "codex",
                                             .caps_off = POD_CAP_V | POD_CAP_A},
                                            {.id = "a3", .name = "Charlie", .engine = "terminal", .machine = "mac", .host = "",
                                             .caps_off = POD_CAP_V}};
    pro_app_agents(rows, 3, false, true);
}

// An agent without voice says where to go before any other per-agent reason; the link checks still come first.
static void voice_needs_the_v_cap(void) {
    setup();
    no_voice_rows();
    CHECK(pro_app_test_blocked("a1") == NULL);
    CHECK(pro_app_test_blocked("a2") == pod_host_see_it("codex"));
    CHECK(!strcmp(pro_app_test_blocked("a2"), "See it in ChatGPT"));
    CHECK(!strcmp(pro_app_test_blocked("a3"), "See it in Terminal"));   // before "Choose an agent pane."
    pro_app_question("a2", "r1", "Which?", false);
    CHECK(!strcmp(pro_app_test_blocked("a2"), "See it in ChatGPT"));
    CHECK(pro_app_test_blocked(NULL) == NULL);   // a start with no agent: the daemon routes it
    now += 1000;
    pro_app_tick();
    static const pro_library_row_t lib[1] = {{"far", "Stylist", "codex", "Box", "idle", 5, NULL, 0}};
    pro_app_library(lib, 1, 0, 1);
    CHECK(agent("far") && pro_app_test_blocked("far") == NULL);   // no `agent` row: voice as today
    pro_app_link(false, NULL);
    CHECK(!strcmp(pro_app_test_blocked("a2"), "Not connected"));
    CHECK(LOCK_DEPTH == 0);
}

// The app list and apps.switch reach the model under the one lock; the same list again costs no redraw; a drop clears them.
static void apps_reach_the_model(void) {
    setup();
    (void)pro_app_test_take_dirty();
    static const cable_app_t rows[2] = {{"codex", "ChatGPT", 3, 1, 2}, {"vscode", "VS Code", 1, 0, 0}};
    pro_app_apps(rows, 2, "codex");
    CHECK(LOCK_DEPTH == 0);
    CHECK(U.model.app_count == 2 && U.model.apps[0].working == 2 && !strcmp(U.model.apps[1].id, "vscode"));
    CHECK(!strcmp(U.model.app_shown, "codex") && pro_app_test_take_dirty());
    pro_app_apps(rows, 2, "codex");
    CHECK(!pro_app_test_take_dirty());
    pro_app_apps_switch(true);
    CHECK(LOCK_DEPTH == 0 && U.model.apps_switch && pro_app_test_take_dirty());
    pro_app_link(false, NULL);
    CHECK(U.model.app_count == 0 && !U.model.apps_switch && !strcmp(U.model.app_shown, ""));
    CHECK(LOCK_DEPTH == 0);
}

// A live link that moves to another computer (a welcome naming another machine: pro_app_link(true) while linked) forgets
// the last one's apps, since an older daemon there sends none to replace them. That welcome's apps.switch, said first, stays.
static void apps_forgotten_on_another_computer(void) {
    setup();
    static const cable_app_t rows[1] = {{"codex", "ChatGPT", 3, 1, 2}};
    pro_app_apps(rows, 1, "codex");
    pro_app_apps_switch(true);
    CHECK(U.model.app_count == 1);
    pro_app_link(true, "box");
    CHECK(U.model.app_count == 0 && U.model.app_shown[0] == 0 && U.model.apps_switch);
    CHECK(LOCK_DEPTH == 0);
}

// Entries expire after 6 h, measured from receipt on the render clock.
static void notify_entries_expire(void) {
    notif_room();
    pro_app_summary("a3", "t", "Old.", NULL, false, POD_TIER_LIST);
    now += POD_UNREAD_TTL_MS - 1; render();
    CHECK(U.model.unread_count == 1);
    now += 1; render();
    CHECK(U.model.unread_count == 0);
}

// ---- the software update screen ----------------------------------------------------------------------------------
static void ota_end(void) { fw_update_ui_failed(); }   // the screen goes; the notice it leaves is checked where it matters

static void ota_keeps_awake(void) {
    setup();
    pro_app_sleep(PRO_SLEEP_BUTTON);
    CHECK(pro_app_asleep());
    fw_update_ui_begin("0.1.2", "0.1.3");
    CHECK(!pro_app_asleep());                       // a dark glass lights for it
    pro_app_host_sleep();                           // the computer locked
    CHECK(!pro_app_asleep());
    pro_app_button_press(); pro_app_button_hold();  // the 0.8 s hold
    CHECK(!pro_app_asleep());
    fw_update_ui_restarting("0.1.3");
    pro_app_sleep(PRO_SLEEP_BUTTON);
    CHECK(!pro_app_asleep());
    ota_end();
    pro_app_sleep(PRO_SLEEP_BUTTON);
    CHECK(pro_app_asleep());                        // over: it may sleep again
}

static void updated_notice(void) {
    setup();
    WAS_UPDATED = false;
    pro_app_note_update();
    CHECK(!U.notice_on);
    // First boot of an update, the cable not up yet: the notice waits for the link.
    pro_app_link(false, NULL);
    WAS_UPDATED = true;
    pro_app_note_update();
    CHECK(!U.notice_on);
    now = 40000;
    pro_app_link(true, "mac");
    render();
    CHECK(U.notice_on && !strcmp(U.notice, "Updated to 0.1.0") && !U.notice_bad);
    now = 42900; render();
    CHECK(U.notice_on);
    now = 43100; render();
    CHECK(!U.notice_on);
    pro_app_link(false, NULL); pro_app_link(true, "mac");   // once only
    CHECK(!U.notice_on);
    // Already linked when it is noticed: shown at once.
    now = 50000;
    pro_app_note_update();
    CHECK(U.notice_on && !strcmp(U.notice, "Updated to 0.1.0"));
    WAS_UPDATED = false;
}

// ---- Needs you rows: the cable's frames through pro_app ----------------------------------------------------------
static ht_need_t need_row(const char *id, const char *agent, uint8_t kind, uint8_t act, bool take, bool ring) {
    ht_need_t r;
    memset(&r, 0, sizeof r);
    snprintf(r.id, sizeof r.id, "%s", id);
    snprintf(r.agent, sizeof r.agent, "%s", agent);
    snprintf(r.name, sizeof r.name, "Bravo");
    snprintf(r.engine, sizeof r.engine, "codex");
    snprintf(r.text, sizeof r.text, "Ship it?");
    r.kind = kind;
    r.act = act;
    r.take = take;
    r.ring = ring;
    return r;
}
// Linked, nothing beeped yet, and a welcome that named needs.
static void needs_setup(void) {
    notif_setup();
    pro_app_needs_on(true, true);
    CHECK(LOCK_DEPTH == 0);
}
static const char *asks_of(const char *agent) { return pod_model_asks(&U.model, pod_model_find(&U.model, agent)); }

// The computer locked (#5553): the daemon's `sleep` darkens a lit glass as the button's hold does, with no beep, counted
// as a lock; a dark glass takes nothing from it; an update being written keeps the glass lit.
static void lock_darkens_quietly(void) {
    needs_setup();
    field_measures_t m;
    pro_app_host_sleep();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && pro_app_asleep() && BEEPS == 0);
    CHECK(m.sleeps_lock == 1 && m.sleeps_button == 0 && m.sleeps_locked == 0);
    pro_app_host_sleep();   // dark already: nothing
    pro_app_field_measures(&m);
    CHECK(pro_app_asleep() && m.sleeps_lock == 1);
    pro_app_host_wake();
    CHECK(!pro_app_asleep());
    fw_update_ui_begin("0.1.2", "0.1.3");
    pro_app_host_sleep();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && !pro_app_asleep() && m.sleeps_lock == 1);
    ota_end();
}

// A new session forgets the lock (#5553): the computer's `sleep` was the last session's word. The welcome that starts
// one, from the same computer after an unplug (pro_app_relink) or from another on the live link (pro_app_link(true)),
// leaves a glass lit again lit; the daemon says the new session's word after it.
static void new_session_forgets_the_lock(void) {
    int lit = 0;
    for (int other = 0; other < 2; other++) {
        notif_setup();
        pro_app_host_sleep();
        CHECK(pro_app_asleep());
        if (other) pro_app_link(true, "box");
        else pro_app_relink();
        pro_touch_feed(&TCH, PRO_TOUCH_ONE, 360, 400);   // the touch that lights it, swallowed
        pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
        CHECK(!pro_app_asleep());
        now += POD_LOCKED_AWAKE_MS;
        pro_app_glass_tick();
        CHECK(LOCK_DEPTH == 0);
        if (pro_app_asleep()) fprintf(stderr, "%s: the lock outlived the session\n", other ? "another computer" : "relink");
        else lit++;
    }
    CHECK(lit == 2);
}

// An alert on a glass already lit while locked starts the minute again (#5553), as one that lights it does: what
// asks gets its minute to be seen.
static void alert_on_a_lit_glass_restarts_the_locked_minute(void) {
    notif_setup();
    pro_app_host_sleep();
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, 360, 400);   // the touch that lights it, swallowed
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    const uint32_t lit = now;
    now = lit + POD_LOCKED_AWAKE_MS - 1000;
    pro_app_question("a3", "r1", "Ship it?", false);
    CHECK(!pro_app_asleep() && BEEPS == 1);
    const uint32_t alerted = now;
    now = lit + POD_LOCKED_AWAKE_MS + 1000;
    pro_app_glass_tick();
    CHECK(LOCK_DEPTH == 0 && !pro_app_asleep());
    now = alerted + POD_LOCKED_AWAKE_MS;
    pro_app_glass_tick();
    CHECK(LOCK_DEPTH == 0 && pro_app_asleep());
}

// A close names its question: one for a card or a wait of the same agent (the daemon closes those too) leaves its pane
// question asking, needs on or off, while its row is not in the frame.
static void close_by_request(void) {
    for (int on = 1; on >= 0; on--) {
        notif_room();
        pro_app_needs_on(on, on);
        pro_app_question("a3", "r1", "Which branch?", false);
        pro_app_question_close("a3", "n-card1");
        CHECK(LOCK_DEPTH == 0 && pro_app_question_open("a3") && asks_of("a3"));
        pro_app_question_close("a3", "r1");
        CHECK(!pro_app_question_open("a3") && !asks_of("a3"));
    }
}

// With needs on, a turn.started forgets the open question's request, as it always has: after the live turn's heartbeat,
// a close of another request (a card's of the same agent) ends the pane question too.
static void needs_turn_forgets_the_request(void) {
    notif_room();
    pro_app_needs_on(true, true);
    pro_app_turn("a3", "started", "", 0);
    pro_app_question("a3", "r1", "Which branch?", false);
    pro_app_turn("a3", "started", "", 0);   // the heartbeat: the same turn
    CHECK(LOCK_DEPTH == 0 && !pro_app_question_open("a3") && asks_of("a3"));
    pro_app_question_close("a3", "n-card1");
    CHECK(!pro_app_question_open("a3") && !asks_of("a3"));
}

// The gate's "Answer its question first." reads who asks: a wait or pane row, or a pane question's words; a card or a
// library status alone is not asking, as on the round dial (Diego, 2026-12-08).
static void gate_reads_rows(void) {
    needs_setup();
    CHECK(pro_app_test_blocked("a1") == NULL);
    ht_need_t c1 = need_row("c1", "a1", HT_NEED_CARD, HT_NEED_VOICE, false, false);
    pro_app_needs(&c1, 1);
    CHECK(pro_app_test_blocked("a1") == NULL);
    ht_need_t w1 = need_row("w1", "a1", HT_NEED_WAIT, 0, false, false);
    pro_app_needs(&w1, 1);
    CHECK(pro_app_test_blocked("a1") && !strcmp(pro_app_test_blocked("a1"), "Answer its question first."));
    pro_app_needs(NULL, 0);
    CHECK(pro_app_test_blocked("a1") == NULL);
    pro_app_question("a1", "r1", "Which?", false);
    CHECK(pro_app_test_blocked("a1") && !strcmp(pro_app_test_blocked("a1"), "Answer its question first."));
    pro_app_question_close("a1", "r1");
    CHECK(pro_app_test_blocked("a1") == NULL);
    pro_library_row_t lib[1] = {{"a2", "Bravo", "codex", "mac", "question", 5, NULL, 0}};
    pro_app_library(lib, 1, 0, 1);
    CHECK(pro_app_test_blocked("a2") == NULL);
}

static bool drawn(const char *t) {
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, t)) return true;
    return false;
}

// The render task's minute heartbeat (#5474): the supply is read once per heartbeat, beside the alive RAM line, and the
// crumb is the render's again after it.
static void render_runs(int passes) {
    RENDER_PASSES = passes;
    if (!setjmp(RENDER_OUT)) RENDER_TASK(NULL);
}

// A wake is timed from the call that lights a dark glass to the first frame out after it, once, with what woke it (#5473).
static void wake_time_logged(void) {
    pro_app_start();
    CHECK(RENDER_TASK);
    setup();
    render_runs(2);
    pro_app_host_sleep();
    render_runs(1);   // dark: the backlight goes off
    CHECK(pro_app_asleep());
    LIT_LINE[0] = 0;
    pro_app_wake(PRO_WAKE_TOUCH);
    now += 7;
    render_runs(1);
    CHECK(!strcmp(LIT_LINE, "glass: lit in 7 ms (touch)"));
    LIT_LINE[0] = 0;
    now += 1000;
    pro_app_turn("a1", "started", "Working", 0);   // a lit frame with no wake before it: no line
    render_runs(1);
    CHECK(!LIT_LINE[0]);
    pro_app_host_sleep();
    render_runs(1);
    pro_app_wake(PRO_WAKE_ALERT);
    now += 12;
    render_runs(1);
    CHECK(!strcmp(LIT_LINE, "glass: lit in 12 ms (alert)") && LOCK_DEPTH == 0);
}

// The minute's `load` line (#5473) says whether the glass was lit, dark or both over that minute.
static void load_line_by_glass(void) {
    pro_app_start();
    CHECK(RENDER_TASK);
    setup();
    render_runs(1);
    now += 60000;
    render_runs(1);   // a heartbeat: the minute before it starts the load's
    now += 60000;
    LOAD_LINE[0] = 0;
    render_runs(1);
    CHECK(!strncmp(LOAD_LINE, "load glass=lit ", 15));
    pro_app_host_sleep();
    render_runs(1);
    now += 60000;
    LOAD_LINE[0] = 0;
    render_runs(1);
    CHECK(!strncmp(LOAD_LINE, "load glass=dark ", 16));
    now += 30000;
    pro_app_wake(PRO_WAKE_TOUCH);
    render_runs(1);
    now += 30000;
    LOAD_LINE[0] = 0;
    render_runs(1);
    CHECK(!strncmp(LOAD_LINE, "load glass=mixed ", 17) && LOCK_DEPTH == 0);
    // A snapshot not taken: neither the minute it ends nor the one it starts has a line, and then the lines come back.
    pro_app_host_wake();   // unlocked: the glass stays lit through the minutes below
    render_runs(1);
    CPU_EMPTY = true;
    now += 60000;
    LOAD_LINE[0] = 0;
    render_runs(1);
    CHECK(!LOAD_LINE[0]);
    now += 60000;
    render_runs(1);
    CHECK(!LOAD_LINE[0]);
    now += 60000;
    render_runs(1);
    CHECK(!strncmp(LOAD_LINE, "load glass=lit ", 15));
}

static void heartbeat_reads_the_supply_once(void) {
    pro_app_start();
    CHECK(RENDER_TASK);
    setup();
    render_runs(2);   // the first pass starts the heartbeat's clock
    CHECK(POWER_READS == 0 && ALIVE_LINES == 0);
    now += 60000;
    render_runs(1);
    CHECK(POWER_READS == 1 && ALIVE_LINES == 1 && !strcmp(RENDER_PHASE, "render"));
    now += 59000;
    render_runs(10);   // under a minute more: no read
    CHECK(POWER_READS == 1 && ALIVE_LINES == 1);
    now += 3 * 60000;  // three minutes away: one heartbeat, one read
    render_runs(1);
    CHECK(POWER_READS == 2 && ALIVE_LINES == 2);
    now += 60000;
    render_runs(1);
    CHECK(POWER_READS == 3 && ALIVE_LINES == 3 && LOCK_DEPTH == 0);
}

// ---- Live, where a person talks to an agent: by touch, with no Chief there ------------------------------------------
// Swipes that are no swipe leave the page, and a lift off the tile taps nothing.
static void live_wants_a_real_swipe(void) {
    setup();
    (void)drag(600, 330, 560, 330, 4);            // short
    (void)drag(600, 200, 400, 560, 8);            // more down than across
    CHECK(U.nav.screen != POD_LIVE);
    bool c;                                        // slow, and at rest as it lifts
    contact(true, 600, 330, &c);
    now += 900; contact(true, 300, 330, &c);
    now += 300; contact(true, 300, 330, &c); contact(false, 300, 330, &c);
    CHECK(U.nav.screen != POD_LIVE);
    to_live();
    const pod_hit_t *h = tile("a1");
    CHECK(h);
    contact(true, h->x + 40, h->y + 40, &c);
    pod_out_t o = contact(false, h->x + h->w + 60, h->y + 40, &c);
    CHECK(o.fx == POD_FX_NONE && !R.begins && !pod_ui_talking(&U));
    (void)drag(120, 330, 600, 330, 8);
    CHECK(U.nav.screen != POD_LIVE && !R.begins);
}

// The list can change between the frame and the lift: the tile that was touched names its agent.
static void a_tile_resolves_by_its_agent(void) {
    setup();
    to_live();
    const pod_hit_t *h = tile("a2");
    CHECK(h);
    const int x = h->x + 40, y = h->y + 40;
    bool c;
    contact(true, x, y, &c);
    pod_roster_row_t rows[] = {{"a3", "Charlie", "claude", "mac", NULL, 0}, {"a2", "Bravo", "codex", "mac", NULL, 0}};
    pod_ui_roster(&U, rows, 2);
    expect(contact(false, x, y, &c), POD_FX_VOICE_BEGIN, "a2");
    pro_app_button_press();
    render();
    now += POD_SAW_MS;   // a1 went, and the others took its place: seen
    render();
    h = tile("a3");
    contact(true, h->x + 40, h->y + 40, &c);
    pod_ui_roster(&U, rows + 1, 1);   // a3 is gone
    CHECK(contact(false, h->x + 40, h->y + 40, &c).fx == POD_FX_NONE && !pod_ui_talking(&U));
}

static void notice_shows_three_seconds(void) {
    setup();
    to_live();
    const int base = S.count;
    pod_ui_notice(&U, "Still sending the last message", now);
    CHECK(pod_ui_take_changed(&U));
    render();
    CHECK(S.count == base + 2 && S.runs[base + 1].pro_kind == K_TEXT);   // the pill and its line
    // Between two rows of keys: over the side of one and the top edge of the next, and over no name and no figure.
    CHECK(S.runs[base].y == POD_NOTICE_Y && S.runs[base].pro_height == 40 && abs(S.runs[base].x * 2 + S.runs[base].w - 720) <= 1);
    now += 2900; render();
    CHECK(S.count == base + 2);
    now += 200; render();
    CHECK(S.count == base);
    // Never on the light, which shows no words.
    (void)drag(120, 330, 600, 330, 8);
    pod_ui_notice(&U, "Still sending the last message", now);
    render();
    for (int i = 0; i < S.count; i++) CHECK(S.runs[i].pro_kind != K_TEXT);
}

// An offline member of a team (the swarms frame's own word for it) is held, and has no tile to talk to.
static void offline_member_through_the_glue(void) {
    setup();
    now += 5000;
    cable_swarm_t sw[1] = {{.agents = 3, .panes = 3}};
    snprintf(sw[0].id, sizeof sw[0].id, "s0"); snprintf(sw[0].name, sizeof sw[0].name, "Thoi trang");
    static cable_swarm_members_t mem;
    memset(&mem, 0, sizeof mem);
    mem.count[0] = 3;
    snprintf(mem.id[0][0], ID_MAX, "a1"); snprintf(mem.id[0][1], ID_MAX, "a2"); snprintf(mem.id[0][2], ID_MAX, "far");
    mem.meta[0][2] = (cable_swarm_member_meta_t){"Stylist", "codex", "Diego's Mac", true, false};
    pod_ui_swarms(&U, sw, 1, &mem, "s0", NULL, 0);
    CHECK(agent("far") && agent("far")->state == POD_OFFLINE);
    // A roster refresh and a library sweep that do not list it do not drop it (the glue rebuilds the tabs from the frame).
    pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Bravo", "codex", "mac", NULL, 0}};
    pod_ui_roster(&U, rows, 2);
    library_of(3);
    CHECK(agent("far"));
    to_live();
    CHECK(tile("a1") && tile("a2") && !tile("far"));
    memset(mem.meta, 0, sizeof mem.meta);   // the daemon stops describing it
    pod_ui_swarms(&U, sw, 1, &mem, "s0", NULL, 0);
    CHECK(!agent("far"));
}

// ---- the glass is the person's --------------------------------------------------------------------------------------------
static void on_live_for_a_while(void) {
    setup();
    to_live();
    now += 6000;
    memset(&R, 0, sizeof R);
    (void)pod_ui_take_changed(&U);
}

// What comes to the front on the computer, an agent, a tab or another app, moves nothing on the Pro: not Live, not the light.
static void the_computer_moves_nothing(void) {
    static const cable_app_t apps[2] = {{"harness", "Harness", 3, 0, 1}, {"codex", "ChatGPT", 2, 0, 1}};
    for (int where = 0; where < 2; where++) {
        on_live_for_a_while();
        if (where) pro_app_button_press();
        static const char *const names[] = {"live", "off"};
        now += 6000;
        library_of(3);
        pro_app_focus("a3");
        feed_swarms("s1", NULL, 0);
        pro_app_apps(apps, 2, "codex");
        feed_swarms("s0", NULL, 0);
        render();
        CHECK(!strcmp(pod_ui_screen_name(&U), names[where]) && !R.opens && LOCK_DEPTH == 0);
    }
}

static const cable_app_t APP_ROWS[3] = {{"harness", "Harness", 3, 0, 1}, {"codex", "ChatGPT", 2, 0, 1}, {"vscode", "VS Code", 1, 0, 0}};
// Harness alone is no other app: Live is the page an apps-less daemon draws.
static void harness_alone_is_no_filter(void) {
    setup();
    to_live();
    const int runs = S.count, hits = U.frame.hit_count;
    static pod_hit_t before[32];
    memcpy(before, U.frame.hits, sizeof before);
    pro_app_apps_switch(true);
    pro_app_apps(APP_ROWS, 1, "harness");
    render();
    CHECK(S.count == runs && U.frame.hit_count == hits && !memcmp(before, U.frame.hits, (size_t)hits * sizeof before[0]));
}

// Tab B's agents are only in the library: the roster (agents.*) holds tab A's.
static void library_fills_other_tabs(void) {
    pro_app_test_reset();
    memset(&TCH, 0, sizeof TCH);
    pro_app_link(true, "mac");
    pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Bravo", "codex", "mac", NULL, 0}};
    pod_ui_roster(&U, rows, 2);
    cable_swarm_t sw[2] = {{.agents = 2, .panes = 2}, {.agents = 2, .panes = 2}};
    snprintf(sw[0].id, sizeof sw[0].id, "s0"); snprintf(sw[0].name, sizeof sw[0].name, "Backend");
    snprintf(sw[1].id, sizeof sw[1].id, "s1"); snprintf(sw[1].name, sizeof sw[1].name, "Frontend");
    static cable_swarm_members_t members;
    memset(&members, 0, sizeof members);
    members.count[0] = 2; snprintf(members.id[0][0], ID_MAX, "a1"); snprintf(members.id[0][1], ID_MAX, "a2");
    members.count[1] = 2; snprintf(members.id[1][0], ID_MAX, "b1"); snprintf(members.id[1][1], ID_MAX, "b2");
    pod_ui_swarms(&U, sw, 2, &members, "s0", NULL, 0);
    now = 1000;
    CHECK(pod_ui_sweep_due(&U, now));                    // link up starts a sweep
    pod_ui_sweep_begin(&U, now);
    CHECK(pod_ui_sweeping(&U) && !pod_ui_sweep_due(&U, now + 1000));
    // 8 sessions, two pages of 6 (the second is clamped to offset 2 by the daemon).
    pod_library_row_t p0[] = {
        {"a1", "Alpha", "claude", "Mac", "working", 4, NULL, 0}, {"a2", "Bravo", "codex", "Mac", "idle", 90, NULL, 0},
        {"b1", "Delta", "gemini", "Box", "working", 3, NULL, 0}, {"b2", "Echo", "codex", "Box", "question", 8, NULL, 0},
        {"c1", "Other", "claude", "Box", "idle", 500, NULL, 0}, {"c2", "Other2", "claude", "Box", "idle", 600, NULL, 0}};
    int next = pod_ui_library_page(&U, p0, 6, 0, 8, now);
    CHECK(next == 6 && pod_ui_sweeping(&U));
    pod_library_row_t p1[] = {
        {"b1", "Delta", "gemini", "Box", "working", 3, NULL, 0}, {"b2", "Echo", "codex", "Box", "question", 8, NULL, 0},
        {"c1", "Other", "claude", "Box", "idle", 500, NULL, 0}, {"c2", "Other2", "claude", "Box", "idle", 600, NULL, 0},
        {"c3", "Other3", "claude", "Box", "idle", 700, NULL, 0}, {"c4", "Other4", "claude", "Box", "idle", 800, NULL, 0}};
    next = pod_ui_library_page(&U, p1, 6, 2, 8, now);
    CHECK(next == -1 && !pod_ui_sweeping(&U));
    // An agent already working at link time reads WORKING after the first page; tab B has its agents.
    CHECK(pod_model_state(&U.model, agent("a1"), now) == POD_WORKING);
    const pod_agent_t *l[8];
    CHECK(pod_model_tab_agents(&U.model, 1, l, 8) == 2);
    CHECK(!strcmp(l[0]->name, "Delta") && !strcmp(l[0]->engine, "gemini") && !strcmp(l[0]->machine, "Box"));
    CHECK(!strcmp(l[1]->name, "Echo") && !strcmp(l[1]->engine, "codex"));
    CHECK(pod_model_state(&U.model, l[0], now) == POD_WORKING && pod_model_state(&U.model, l[1], now) == POD_ASKING);
    // A later sweep that no longer lists b2 drops it, and its tile.
    render();
    to_live();
    CHECK(tile("b2"));
    now = 40000;
    pod_ui_sweep_begin(&U, now);
    next = pod_ui_library_page(&U, p0, 3, 0, 3, now);   // a1, a2, b1 only
    render();
    CHECK(next == -1 && !agent("b2") && !tile("b2") && on_live());
}

// The real cable cadence for a working agent (dial log 2026-10-10 15:08-15:09): every ~5 s the daemon's heartbeat
// sends turn.started(text) then turn.activity(text, action), then at once turn.activity with NO text (no terminal
// footer); between heartbeats an empty turn.activity every ~3 s. pro_cable turns those into pro_app_turn calls
// (verb, activity, step) and pro_app into these pod feeds. What the agent does must not change between them.
static void activity_text_is_stable_through_the_real_cadence(void) {
    notif_room();
    pro_app_turn("a1", "started", "", 0);
    pro_app_turn("a1", "activity", "Reading files", 0);
    for (int beat = 0; beat < 12; beat++) {
        now += 3000 + (beat & 1) * 2000;   // 3 s refresh ticks and 5 s heartbeats
        const pod_agent_t *a = agent("a1");
        if (beat & 1) {   // heartbeat: started text (no new turn), its action, then the empty footer read
            pro_app_turn("a1", "activity", "Reading files", (int)a->elapsed_s);
            pro_app_turn("a1", "activity", "Reading files", (int)a->elapsed_s + 1);
        }
        pro_app_turn("a1", "verb", "", -1);                                 // event(): empty footer text
        pro_app_turn("a1", "activity", "", (int)a->elapsed_s);              // elapsedSeconds only: no action
        CHECK(on_live() && !strcmp(a->activity, "Reading files"));
        render();
        static ht_scene_t again;   // the frame at the same instant, after one more empty read
        memcpy(&again, &S, sizeof again);
        pro_app_turn("a1", "activity", "", (int)a->elapsed_s);
        render();
        CHECK(!memcmp(&again, &S, sizeof again));
    }
}

// The same in its own fine grain: a verb and an activity ~40 ms apart, most of them empty reads.
static void pro_app_test_verb_activity_cadence(void) {
    notif_room();
    now = 10000;
    pro_app_turn("a1", "started", "Reading...", 0);
    pro_app_turn("a1", "activity", "Reading files", 2);
    render();
    char verb[POD_VERB_BYTES], act[POD_ACTIVITY_BYTES];
    snprintf(verb, sizeof verb, "%s", agent("a1")->verb);
    snprintf(act, sizeof act, "%s", agent("a1")->activity);
    CHECK(!strcmp(verb, "Reading") && !strcmp(act, "Reading files"));
    static ht_scene_t before;
    memcpy(&before, &S, sizeof before);
    for (int i = 0; i < 40; i++) {
        now += 40;
        pro_app_turn("a1", "verb", i & 1 ? "" : "Reading...", -1);
        now += 40;
        pro_app_turn("a1", "activity", "", i & 2 ? -1 : 2);   // an empty read, with or without the clock
        CHECK(!strcmp(agent("a1")->verb, verb) && !strcmp(agent("a1")->activity, act));
    }
    now = 10000;
    render();
    CHECK(!memcmp(&before, &S, sizeof before));
}

static void pro_app_test_roster_and_swarms(void) {
    setup();
    static pro_agent_row_t rows[POD_AGENTS_MAX + 4];
    static char ids[POD_AGENTS_MAX + 4][ID_MAX];
    for (int i = 0; i < POD_AGENTS_MAX + 4; i++) { snprintf(ids[i], ID_MAX, "r%d", i); rows[i] = (pro_agent_row_t){ids[i], NULL, "claude", "m", "mac", NULL, 0}; }
    rows[1] = rows[0];                                         // a duplicate id
    rows[2].id = "";                                           // no id
    pro_app_agents(rows, POD_AGENTS_MAX + 4, false, true);
    CHECK(agent("r0") && !strcmp(agent("r0")->name, "r0"));      // the name falls back to the id
    CHECK(agent("r3") != NULL && agent("a1") == NULL);
    int held_n = 0;
    for (int i = 0; i < POD_AGENTS_MAX + 4; i++) held_n += agent(ids[i]) != NULL;
    CHECK(held_n <= POD_AGENTS_MAX);
}

static void ota_screen_and_touch(void) {
    notif_room();
    fw_update_ui_begin("0.1.2", "0.1.3");
    CHECK(pod_ui_updating(&U) && pro_app_test_take_dirty());
    render();
    CHECK(S.count > 0 && S.count <= HT_RUNS);   // the update's own screen
    int runs0 = S.count;
    // Every touch is ignored: the bottom, the middle, a corner, a swipe. Nothing moves, nothing is sent.
    bool changed = false;
    static const int pts[][2] = {{360, 640}, {360, 360}, {30, 27}};
    for (unsigned i = 0; i < 3; i++) {
        pod_out_t d = contact(true, pts[i][0], pts[i][1], &changed);
        CHECK(d.fx == POD_FX_NONE && !changed);
        pod_out_t u = contact(false, pts[i][0], pts[i][1], &changed);
        CHECK(u.fx == POD_FX_NONE && !changed && !R.opens && !R.begins && !R.end_abort);
    }
    contact(true, 600, 360, &changed); contact(true, 100, 365, &changed); contact(false, 100, 365, &changed);
    CHECK(!R.opens && !R.begins && !changed);
    // Progress redraws the same screen (the bar's fill moves; the run count does not shrink) and the button does nothing.
    fw_update_ui_pct(42);
    CHECK(pod_ui_take_changed(&U));
    render();
    CHECK(S.count >= runs0 && S.count <= HT_RUNS && U.ota_pct == 42);
    pro_app_button_press();
    CHECK(pod_ui_updating(&U) && LOCK_DEPTH == 0);
    fw_update_ui_restarting("0.1.3");
    render();
    CHECK(U.ota_restarting && U.ota_pct == 100 && S.count > 0 && S.count <= HT_RUNS);
    // The failed path ends it: what was on the glass is back.
    ota_end();
    render();
    CHECK(!pod_ui_updating(&U) && on_live());
}

// ---- what the computer tells the Pro of ------------------------------------------------------------------------------------
static const pod_hit_t *hit(pod_action_t a, int arg) {
    for (int i = 0; i < U.frame.hit_count; i++)
        if (U.frame.hits[i].action == a && U.frame.hits[i].arg == arg) return &U.frame.hits[i];
    return NULL;
}
// An app in the line over Live: its agents, at once, also where the cable takes nothing, as nothing is asked of the computer. A list of the apps that comes begins a sweep of the library.
static void an_app_shows_its_agents(void) {
    setup();
    now = 1000;
    pro_app_tick();
    static const pro_library_row_t ROWS[] = {{"a1", "Alpha", "claude", "Mac", "working", 4, "", 0}, {"x1", "Launch notes", "codex", "Mac", "idle", 90, "codex", 0},
                                             {"x2", "Release", "claude", "Mac", "idle", 95, "vscode", 0}, {"x3", "Prices", "codex", "Mac", "idle", 99, "codex", 0}};
    pro_app_library(ROWS, 4, 0, 4);
    CHECK(!pod_ui_sweeping(&U));
    pro_app_apps(APP_ROWS, 3, "");
    now += 50;
    const int asked = LIB.n;
    pro_app_tick();
    CHECK(pod_ui_sweeping(&U) && LIB.n == asked + 1);
    pro_app_library(ROWS, 4, 0, 4);
    render();
    to_live();
    static const char *const APPS[] = {"codex", "vscode", "harness", ""}, *const WHO[] = {"x1", "x2", "a1", "x3"}, *const NOT[] = {"x2", "x1", "x1", "far"};
    UNSENT = true;
    for (int k = 0; k < 4; k++) {
        const pod_hit_t *h = NULL;
        for (int i = 0; i < U.frame.hit_count; i++) if (U.frame.hits[i].action == POD_A_PICK_APP && !strcmp(U.frame.hits[i].id, APPS[k])) h = &U.frame.hits[i];
        CHECK(h);
        (void)tap_at(h->x + h->w / 2, h->y + h->h / 2);
        CHECK(!strcmp(U.nav.app, APPS[k]) && !U.notice_on && tile(WHO[k]) && !tile(NOT[k]));
    }
    UNSENT = false;
    CHECK(!R.opens);
}

// A question is an alert; a failed turn files a failed entry as an alert.
static void notify_question_and_error(void) {
    notif_room();
    pro_app_question("a3", "r1", "Which branch?", false);
    CHECK(BEEPS == 1 && pod_model_unread_find(&U.model, "a3"));
    now += 10000;
    pro_app_question("a2", "r1", "Which file?", false);
    CHECK(BEEPS == 1);   // coalesced
    pro_app_question_close("a3", "r1");
    pro_app_question_close("a2", "r1");
    CHECK(U.model.unread_count == 0);   // answered: its entry goes
    pro_app_sleep(PRO_SLEEP_BUTTON);
    now += 40000;
    pro_app_question("a3", "r1", "Again?", false);
    CHECK(!pro_app_asleep() && BEEPS == 2);
    // Presence never quiets a need (#5494).
    notif_room();
    pro_app_question("a1", "r1", "Here?", false);
    CHECK(BEEPS == 1 && U.model.unread_count == 1);
    notif_room();
    pro_app_turn("a3", "error", "Build broke", 0);
    const pod_unread_t *e = pod_model_unread_find(&U.model, "a3");
    CHECK(BEEPS == 1 && e && e->kind == POD_UNREAD_FAILED && !strcmp(e->text, "Build broke"));
}

// A question's entry goes when the question ends: its close or a link drop. A new turn, a finished turn, a summary or a
// sweep leaves the open question asking with its one entry, and its beep does not come again.
static void notify_question_entry_ends_with_question(void) {
    notif_room();
    pro_app_question("a3", "r1", "Which branch?", false);
    CHECK(BEEPS == 1 && U.model.unread_count == 1);
    now += 60000;   // the beep is past its coalescing
    pro_app_turn("a3", "started", "Working", 0);
    pro_app_turn("a3", "done", "", 0);
    pro_app_turn("a3", "started", "Working", 0);
    pro_app_summary("a3", "t", "Done.", NULL, false, POD_TIER_SILENT);
    pro_library_row_t lib[1] = {{"a3", "Charlie", "claude", "mac", "idle", 5, NULL, 0}};
    pro_app_library(lib, 1, 0, 1);
    const pod_unread_t *e = pod_model_unread_find(&U.model, "a3");
    CHECK(BEEPS == 1 && U.model.unread_count == 1 && e && e->ask && !strcmp(e->text, "Which branch?"));
    CHECK(pro_app_question_open("a3") && !strcmp(pod_model_asks(&U.model, agent("a3")), "Which branch?"));
    pro_app_question_close("a3", "r1");
    CHECK(!pod_model_unread_find(&U.model, "a3") && !pod_model_asks(&U.model, agent("a3")));
    pro_app_question("a3", "r2", "Again?", false);
    CHECK(pod_model_unread_find(&U.model, "a3"));
    pro_app_link(false, NULL);
    CHECK(!pod_model_unread_find(&U.model, "a3") && !pod_model_asks(&U.model, agent("a3")));
}

// The tiers: alert = entry + beep + wake; list = entry only; silent = nothing. One beep per 30 s; one entry per agent.
static void notify_tiers(void) {
    notif_room();
    pro_app_summary("a3", "t", "Listed.", NULL, false, POD_TIER_LIST);
    CHECK(BEEPS == 0 && U.model.unread_count == 1);
    pro_app_summary("a2", "t", "Silent.", NULL, false, POD_TIER_SILENT);
    CHECK(BEEPS == 0 && U.model.unread_count == 1 && !pod_model_unread_find(&U.model, "a2"));
    pro_app_summary("a3", "t", "Listed again.", NULL, false, POD_TIER_LIST);
    CHECK(U.model.unread_count == 1 && !strcmp(U.model.unread[0].text, "Listed again."));
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_app_summary("a2", "t", "Dark list.", NULL, false, POD_TIER_LIST);
    CHECK(pro_app_asleep() && BEEPS == 0 && U.model.unread_count == 2);
    pro_app_summary("a2", "t", "Dark alert.", NULL, false, POD_TIER_ALERT);
    CHECK(!pro_app_asleep() && BEEPS == 1 && U.model.unread_count == 2);
    now += 10000;
    pro_app_summary("a3", "t", "Second.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 1);
    now += 21000;   // 31 s after the first beep
    pro_app_summary("a2", "t", "Third.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 2);
}

// A question told again (`tier: "list"`) while the glass is dark: filed as an open question, yet dark and silent.
static void question_list_tier_is_quiet(void) {
    notif_room();
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_app_question("a3", "r1", "Which branch?", true);
    const pod_unread_t *e = pod_model_unread_find(&U.model, "a3");
    CHECK(pro_app_question_open("a3") && agent("a3")->state == POD_ASKING && e && e->ask && BEEPS == 0 && pro_app_asleep());
    CHECK(!strcmp(pro_app_test_blocked("a3"), "Answer its question first."));
    pro_app_question("a2", "r1", "Which file?", false);   // a new one is still an alert
    CHECK(BEEPS == 1 && !pro_app_asleep());
}

// #4851: the first boot of a new image is silent until the image is confirmed (the first beep after one hung the chip);
// the entry still comes. Confirmed, or an ordinary boot, it beeps as before.
static void notify_silent_until_confirmed(void) {
    notif_room();
    UNCONFIRMED = true;
    pro_app_summary("a3", "t", "Shipped the thing.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 0 && U.model.unread_count == 1);
    UNCONFIRMED = false;
    notif_room();
    pro_app_summary("a3", "t", "Shipped the thing.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 1 && U.model.unread_count == 1);
}

// With needs on, a pane question's frame is the stored question alone, and its row is what rings. Without, today's alert.
static void pane_question_quiet(void) {
    notif_room();
    pro_app_needs_on(true, true);
    pro_app_question("a3", "r1", "Which branch?", false);
    CHECK(LOCK_DEPTH == 0 && BEEPS == 0 && U.model.unread_count == 0);
    CHECK(asks_of("a3") && !strcmp(asks_of("a3"), "Which branch?"));
    ht_need_t p = need_row("p1", "a3", HT_NEED_PANE, 0, false, true);
    snprintf(p.text, sizeof p.text, "Pick a branch");
    pro_app_needs(&p, 1);
    CHECK(asks_of("a3") && !strcmp(asks_of("a3"), "Pick a branch") && BEEPS == 1);
}

// A ringing row beeps once and wakes the glass; mute keeps the wake; rings within the coalescing beep once.
static void rows_ring_beep_wake(void) {
    needs_setup();
    ht_need_t c1 = need_row("c1", "a1", HT_NEED_CARD, HT_NEED_VOICE, false, true);
    ht_need_t c2 = need_row("c2", "a3", HT_NEED_CARD, HT_NEED_VOICE, false, true);
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_app_needs(&c1, 1);
    CHECK(LOCK_DEPTH == 0 && BEEPS == 1 && !pro_app_asleep());
    now += 1000;
    pro_app_needs((ht_need_t[]){c2, c1}, 2);
    CHECK(BEEPS == 1);   // coalesced
    c1.ring = c2.ring = false;
    pro_app_sleep(PRO_SLEEP_BUTTON);
    now += POD_BEEP_COALESCE_MS;
    pro_app_needs((ht_need_t[]){c2, c1}, 2);
    CHECK(BEEPS == 1 && pro_app_asleep());
    MUTED = true;
    c1.ring = true;
    pro_app_needs((ht_need_t[]){c2, c1}, 2);
    CHECK(BEEPS == 1 && !pro_app_asleep());
}

// ---- the daemon's toast (cable `toast`, #5364): the notice pill on Live, never over an open note ---------------------
static void toast_shows_as_the_notice(void) {
    notif_room();
    pro_app_toast("Queued for Alpha.");
    CHECK(LOCK_DEPTH == 0 && pro_app_test_take_dirty());
    render();
    CHECK(U.notice_on && !U.notice_bad && drawn("Queued for Alpha."));
    const uint32_t shown = now;
    now = shown + 2999; render();
    CHECK(drawn("Queued for Alpha."));
    now = shown + 3000; render();
    CHECK(!U.notice_on && !drawn("Queued for Alpha."));
}

// An open note holds it, a newer one takes its place, and one that waited past 10 s is dropped.
static void toast_waits_behind_a_note(void) {
    for (int late = 0; late <= 1; late++) {
        notif_setup();
        to_live();
        expect(tap_tile("a1"), POD_FX_VOICE_BEGIN, "a1");
        const uint32_t came = now;
        pro_app_toast("Queued for Alpha.");
        pro_app_toast("Sent to Alpha.");
        pro_app_tick(); render();
        CHECK(pod_ui_talking(&U) && !U.notice_on);
        now = came + 10000 + (uint32_t)late;
        pro_app_button_press();   // the note ends
        CHECK(!pod_ui_talking(&U));
        pro_app_tick(); render();
        CHECK(LOCK_DEPTH == 0 && U.notice_on == !late && drawn("Sent to Alpha.") == !late && !drawn("Queued for Alpha."));
    }
}

// A name ht_pro_24 cannot draw comes out as "[U+XXXX]" a character: the words stop at the notice's 600 px, cut with "...",
// in the widest pill, centred.
static void toast_clips_a_name_it_cannot_draw(void) {
    static const char *const line = "Queued for \xf0\x9f\x98\x80\xf0\x9f\x98\x80\xf0\x9f\x98\x80\xf0\x9f\x98\x80"
                                    "\xf0\x9f\x98\x80\xf0\x9f\x98\x80\xf0\x9f\x98\x80\xf0\x9f\x98\x80\xf0\x9f\x98\x80"
                                    "\xf0\x9f\x98\x80\xf0\x9f\x98\x80\xf0\x9f\x98\x80\xe2\x80\xa6.";   // 12 emoji
    notif_room();
    CHECK(ht_pro_width(&ht_pro_24, line) > 600);
    pro_app_toast(line);
    render();
    CHECK(U.notice_on && !strcmp(U.notice, line));
    const ht_run_t *pill = &S.runs[S.count - 2], *words = &S.runs[S.count - 1];
    const size_t n = strlen(words->text);
    CHECK(words->pro_kind == K_TEXT && n > 3 && !strcmp(words->text + n - 3, "...") &&
          !strncmp(words->text, "Queued for [U+1F600]", 20));
    CHECK(pill->pro_kind == K_RECT_RIM && pill->x == 40 && pill->w == 640 && words->x == 60 && words->w <= 600);
}

// Every line the daemon toasts (test/toast_lines.txt, each at its worst case, written by the CLI's toast test), its cut
// name made of the glyph ht_pro_24 draws widest (toast_lines.h), fits the notice as the Pro draws it: held whole, drawn
// whole, and at most 600 px, the width the pill draws before it clips.
static void toast_lines_fit(void) {
    char glyph[4];
    int wide;
    toast_widest_glyph(&ht_pro_24, glyph, &wide);
    CHECK(wide >= ht_pro_width(&ht_pro_24, "WWWWWWWWWWWW"));
    const char *path = getenv("TOAST_LINES");
    FILE *in = path ? fopen(path, "r") : NULL;
    if (!in) {
        fprintf(stderr, "toast_lines_fit: the fixture %s is missing (the daemon's toast lines, written by cli's test, #5364)\n",
                path ? path : "(TOAST_LINES unset)");
        exit(1);
    }
    char raw[512], line[512];
    int n = 0, over = 0;   // every line that does not fit is named, not just the first
    for (bool first = true; fgets(raw, sizeof raw, in); first = false) {
        raw[strcspn(raw, "\r\n")] = 0;
        if (!raw[0] || (first && raw[0] == '#')) continue;
        n++;
        toast_widest_name(raw, glyph, line, sizeof line);
        setup();
        to_live();
        pro_app_toast(line);
        render();
        const int w = ht_pro_width(&ht_pro_24, line);
        if (!U.notice_on || strcmp(U.notice, line) || w > 600) {
            fprintf(stderr, "toast_lines_fit: \"%s\" (%zu B, %d px) does not fit the notice (%zu B, 600 px)\n", line, strlen(line), w, sizeof U.notice);
            over++;
            continue;
        }
        char shown[HT_TEXT_BYTES * 4];   // the line as the atlas draws it ("…" as "...", say), uncut
        (void)ht_display_text_ex(shown, sizeof shown, line, &ht_pro_24);
        CHECK(drawn(shown));
    }
    fclose(in);
    CHECK(n > 0 && over == 0);
}

// ---- voice, the update and the glass ------------------------------------------------------------------------------------
// An agent whose app takes no voice opens on the computer instead; a person's action the link did not take says so.
static void a_tile_without_voice_opens_its_app(void) {
    setup();
    no_voice_rows();
    to_live();
    expect(tap_tile("a2"), POD_FX_AGENT_OPEN, "a2");
    CHECK(!R.begins && !U.notice_on);
    UNSENT = true;
    expect(tap_tile("a2"), POD_FX_AGENT_OPEN, "a2");
    UNSENT = false;
    CHECK(not_sent());
}

static void voice_refused_while_updating(void) {
    setup();
    to_live();
    CHECK(pro_app_test_blocked("a1") == NULL);
    const pod_hit_t *h = tile("a1");
    const int x = h->x + 40, y = h->y + 40;
    fw_update_ui_begin("0.1.2", "0.1.3");
    CHECK(!strcmp(pro_app_test_blocked("a1"), "Updating"));
    memset(&R, 0, sizeof R);
    bool changed;
    contact(true, x, y, &changed); contact(false, x, y, &changed);
    pro_app_button_press();
    CHECK(R.begins == 0 && !V.open && !pod_ui_talking(&U));
    ota_end();
    render();
    expect(tap_tile("a1"), POD_FX_VOICE_BEGIN, "a1");   // the gate opens again afterwards
}

// The offer's gate: refuses while a voice start or recording is open; otherwise holds voice off WITHOUT a screen, and a
// refusal that left nothing in flight releases it with no screen and no notice.
static void update_gate(void) {
    setup();
    to_live();
    V.open = true;
    CHECK(!pro_app_begin_update_gate() && !pod_ui_updating(&U));
    V.open = false; V.pending = true;
    CHECK(!pro_app_begin_update_gate());
    V.pending = false;
    CHECK(pro_app_test_blocked("a1") == NULL);               // a refused gate holds nothing
    CHECK(pro_app_begin_update_gate() && LOCK_DEPTH == 0);
    CHECK(!pod_ui_updating(&U) && !strcmp(pro_app_test_blocked("a1"), "Updating"));
    pro_app_end_update_gate();                                     // the offer was refused before accept
    CHECK(pro_app_test_blocked("a1") == NULL && !pod_ui_updating(&U) && !U.notice_on && LOCK_DEPTH == 0);
    render();
    // The race: the gate lands inside a start that already passed its own check. The start is cancelled, not recorded.
    memset(&R, 0, sizeof R);
    GATE_IN_BEGIN = true;
    (void)tap_tile("a1");
    GATE_IN_BEGIN = false;
    CHECK(R.begins == 1 && R.end_abort == 1 && !V.open && !pod_ui_talking(&U));
    fw_update_ui_failed();                                         // an accepted transfer that failed also lets go
    CHECK(pro_app_test_blocked("a1") == NULL);
}

static void ota_failed_returns(void) {
    notif_room();
    now = 20000;
    fw_update_ui_begin("0.1.2", "0.1.3");
    fw_update_ui_pct(10);
    now = 21000;
    fw_update_ui_failed();
    CHECK(!pod_ui_updating(&U) && on_live() && pod_ui_take_changed(&U));
    render();
    CHECK(U.notice_on && !strcmp(U.notice, "Update failed \xc2\xb7 trying again later") && U.notice_bad);   // the red pill
    now = 24100; render();
    CHECK(!U.notice_on);
}

// A dark glass builds no scene (#5473): a cable update while dark only marks it, and the first lit pass builds it once.
// The boot's first frame is the one exception: an image that never shows one is rolled back.
static void dark_builds_no_scene(void) {
    static ht_scene_t scene;
    setup();
    pro_app_host_sleep();
    CHECK(pro_app_asleep() && !pro_app_wait_first_frame(0));
    (void)pro_app_render_pass();
    CHECK(pro_app_asleep() && pro_app_wait_first_frame(0));   // painted, on a dark glass
    pro_app_turn("a1", "started", "Working", 0);
    pro_app_turn("a1", "activity", "Editing", 0);
    CHECK(!pro_app_take_scene(&scene));   // dark: nothing built
    pro_app_wake(PRO_WAKE_TOUCH);
    CHECK(pro_app_take_scene(&scene));    // lit: the changes are built, once
    CHECK(!pro_app_take_scene(&scene) && LOCK_DEPTH == 0);
}

// The computer unlocked (#5553): the daemon's `wake` lights a dark glass with no beep, to the light; a lit one stays as it
// is and counts nothing. Unlocked, it never goes dark on its own.
static void unlock_wakes_quietly(void) {
    needs_setup();
    to_live();
    field_measures_t m;
    pro_app_host_sleep();
    CHECK(pro_app_asleep());
    pro_app_host_wake();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && !pro_app_asleep() && !strcmp(pod_ui_screen_name(&U), "live") && BEEPS == 0);   // where they were
    CHECK(m.wakes_unlock == 1 && m.wakes_touch == 0 && m.wakes_alert == 0);
    pro_app_host_wake();
    now += 3600000;   // an hour untouched: lit
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(!pro_app_asleep() && m.wakes_unlock == 1);
}

// Lit while the computer stays locked (#5553): with no touch for POD_LOCKED_AWAKE_MS it goes dark again, counted as
// locked; a touch meanwhile starts the minute again. Once the session ended, it never goes dark on its own.
static void locked_glass_goes_dark_again(void) {
    notif_setup();
    field_measures_t m;
    pro_app_host_sleep();
    change_touch();   // the touch that lights it, swallowed
    CHECK(!pro_app_asleep());
    uint32_t lit = now;
    now = lit + POD_LOCKED_AWAKE_MS - 1;
    pro_app_glass_tick();
    CHECK(!pro_app_asleep());
    now = lit + POD_LOCKED_AWAKE_MS;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && pro_app_asleep() && BEEPS == 0 && m.sleeps_locked == 1 && m.sleeps_lock == 1);
    pro_app_button_press();   // the button lights it; a touch 30 s on starts the minute again
    CHECK(!pro_app_asleep());
    now += 30000;
    change_touch();
    lit = now;
    now = lit + POD_LOCKED_AWAKE_MS - 1;
    pro_app_glass_tick();
    CHECK(!pro_app_asleep());
    now = lit + POD_LOCKED_AWAKE_MS;
    pro_app_glass_tick();
    CHECK(pro_app_asleep());
    pro_app_link(false, NULL);   // the session ends while locked: the Pro forgets the lock
    change_touch();
    now += 3600000;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && !pro_app_asleep() && m.sleeps_locked == 2);
}

// The locked minute decides under the lock: a touch that takes the lock first keeps the glass lit. And a wake starts the
// minute under the lock that lights the glass: a tick that runs the moment it is free never darkens the glass just lit
// by the touch of before it went dark.
static void touch_wins_over_the_locked_minute(void) {
    notif_setup();
    pro_app_host_sleep();
    change_touch();
    now += POD_LOCKED_AWAKE_MS;   // the minute is due
    BEFORE_TAKE = change_touch;
    pro_app_glass_tick();
    CHECK(BEFORE_TAKE == NULL && LOCK_DEPTH == 0 && !pro_app_asleep());
    pro_app_host_sleep();
    now += 2 * POD_LOCKED_AWAKE_MS;   // dark two minutes, then a touch: the tick right after its wake keeps it lit
    AFTER_GIVE = pro_app_glass_tick;
    pro_app_wake(PRO_WAKE_TOUCH);
    CHECK(AFTER_GIVE == NULL && LOCK_DEPTH == 0 && !pro_app_asleep());
}

// The field measures on the RAM line (#5478): the lock's longest wait and its longest outermost hold in the minute, then
// 0 for the next; awake and asleep seconds and the wakes by kind since boot; and on the glass line (#5553) the sleeps by
// kind.
static void field_measures(void) {
    setup();
    field_measures_t m;
    pro_app_field_measures(&m);   // a fresh minute
    LOCK_WAIT_MS = 3;
    pro_app_lock();               // waited 3 ms
    LOCK_WAIT_MS = 0;
    now += 2;
    pro_app_lock();               // a recursive take: no second wait, and the hold runs from the outermost
    now += 5;
    pro_app_unlock();
    pro_app_unlock();             // held 7 ms
    pro_app_lock();
    now += 1;
    pro_app_unlock();             // a shorter hold does not lower the minute's longest
    pro_app_field_measures(&m);
    CHECK(m.lock_wait_max_us == 3000 && m.lock_hold_max_us == 7000);
    pro_app_field_measures(&m);   // the next minute starts from 0
    CHECK(m.lock_wait_max_us == 0 && m.lock_hold_max_us == 0 && m.scene_max_us == 0 && m.send_max_us == 0);
    setup();   // awake 10 s, asleep 20 s, woken by the button, awake 5 s more
    now += 10000;
    pro_app_sleep(PRO_SLEEP_BUTTON);
    now += 20000;
    pro_app_field_measures(&m);   // counted while asleep, without ending the span
    CHECK(pro_app_asleep() && m.awake_s == 10 && m.asleep_s == 20);
    pro_app_wake(PRO_WAKE_BUTTON);
    now += 5000;
    pro_app_wake(PRO_WAKE_TOUCH);   // already awake: no wake to count
    pro_app_field_measures(&m);
    CHECK(m.awake_s == 15 && m.asleep_s == 20 && m.wakes_button == 1 && !m.wakes_touch && !m.wakes_alert && !m.wakes_update);
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_app_button_press();   // its own wake; the hold that belongs to it does nothing
    pro_app_button_hold();
    CHECK(!pro_app_asleep());
    pro_app_button_press();
    pro_app_button_hold();
    pro_app_field_measures(&m);
    CHECK(pro_app_asleep() && m.wakes_button == 2 && m.sleeps_button == 3 && m.sleeps_lock == 0 && m.sleeps_locked == 0);
    pro_app_host_sleep();   // dark already: no count
    pro_app_host_wake();
    pro_app_host_sleep();
    pro_app_wake(PRO_WAKE_TOUCH);
    now += POD_LOCKED_AWAKE_MS;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(pro_app_asleep() && m.sleeps_button == 3 && m.sleeps_lock == 1 && m.sleeps_locked == 1);
    CHECK(m.wakes_unlock == 1 && m.wakes_touch == 1 && LOCK_DEPTH == 0);
}

// ---- a note on Live: one voice at a time, its result, its end ----------------------------------------------------------
// The second tap on its tile sends it, and it stays until its result. No other tile takes a tap meanwhile.
static void a_note_is_sent_and_answered(void) {
    to_note();
    CHECK(tap_tile("a2").fx == POD_FX_NONE && !R.begins && !R.end_send && V.open);
    expect(tap_tile("a1"), POD_FX_VOICE_END, "a1");
    CHECK(R.end_send == 1 && pod_ui_talking(&U) && U.model.chief.sending);
    pro_app_tick();
    CHECK(tap_tile("a1").fx == POD_FX_NONE && !R.end_send && V.open && pod_ui_talking(&U));   // sent once
    pro_app_voice_result(PRO_VOICE_OK, "a1", V.upload);
    CHECK(!V.open && !pod_ui_talking(&U) && U.model.chief.sent_until && !U.notice_on);
    // The daemon's refusal is the notice. One nobody waits for is nothing.
    expect(tap_tile("a1"), POD_FX_VOICE_BEGIN, "a1");
    pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", NULL);
    CHECK(!V.open && !pod_ui_talking(&U) && U.notice_on && U.notice_until && !strcmp(U.notice, "Didn't catch that"));
    U.notice_on = false;
    pro_app_voice_result(PRO_VOICE_ERROR, "stale", NULL);
    CHECK(!U.notice_on);
}

// A recorder that refuses, a gate that does, and a send before the recorder had started: each says so and leaves nothing open.
static void a_note_that_cannot_start_says_why(void) {
    setup();
    to_live();
    V.refuse = true;
    expect(tap_tile("a1"), POD_FX_VOICE_BEGIN, NULL);
    CHECK(!pod_ui_talking(&U) && U.notice_on && !strcmp(U.notice, "Can't talk right now"));
    V.refuse = false;
    pro_app_question("a1", "r1", "Which?", false);
    CHECK(!strcmp(pro_app_test_blocked("a1"), "Answer its question first."));
    (void)tap_tile("a1");
    CHECK(!R.begins && !pod_ui_talking(&U) && !strcmp(U.notice, "Answer its question first."));
    to_note();
    V.hold_pending = V.pending = true;   // the recorder is still starting
    expect(tap_tile("a1"), POD_FX_VOICE_END, "a1");
    CHECK(R.end_abort == 1 && !R.end_send && !pod_ui_talking(&U) && U.notice_on && !strcmp(U.notice, "Not sent"));
}

// The 600 s cap stopped and sent it: the note closes, and a button press does not call it back.
static void the_cap_ends_the_note(void) {
    to_note();
    V.waiting = true;
    pro_app_tick();
    CHECK(!pod_ui_talking(&U) && V.open && !R.end_abort);
}

// The abort of another task landed after the note closed and before the recorder claimed the voice: open, with nothing on
// the glass. The next tick discards it.
static void orphan_recording_is_discarded(void) {
    to_note();
    pod_ui_mic_lost(&U);
    pro_app_tick();
    CHECK(!V.open && R.end_abort == 1 && !R.end_send);
}

// The last note's late result, before this one's begin has gone out and after: it names its own recording, so this one
// stays open (#5666).
static char LATE_A[24];
static int LATE_BEGINS;
static void late_replies_land(void) {
    if (!pod_ui_talking(&U)) { AFTER_GIVE = late_replies_land; return; }   // the first release once the next note is up
    LATE_BEGINS = R.begins;
    pro_app_voice_result(PRO_VOICE_OK, "a1", LATE_A);
    pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", LATE_A);
}
static void a_late_result_leaves_the_next_note_open(void) {
    for (int ends = 0; ends < 3; ends++) {
        to_note();
        snprintf(LATE_A, sizeof LATE_A, "%s", V.upload);
        if (ends == 0) {
            expect(tap_tile("a1"), POD_FX_VOICE_END, "a1");
            pro_app_voice_result(PRO_VOICE_OK, "a1", LATE_A);
        } else if (ends == 1) {
            pro_app_button_press();
            CHECK(R.end_abort == 1);
        } else {
            pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", NULL);
        }
        CHECK(!V.open && !pod_ui_talking(&U));
        U.notice_on = false;
        LATE_BEGINS = -1;
        AFTER_GIVE = late_replies_land;
        expect(tap_tile("a1"), POD_FX_VOICE_BEGIN, "a1");
        CHECK(LATE_BEGINS == 0 && AFTER_GIVE == NULL);
        pro_app_voice_result(PRO_VOICE_OK, "a1", LATE_A);
        pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", LATE_A);
        CHECK(V.open && strcmp(V.upload, LATE_A) && !R.end_abort && !R.end_send && pod_ui_talking(&U) && !U.notice_on);
        pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", V.upload);
        CHECK(!V.open && !pod_ui_talking(&U) && U.notice_on);
    }
}

// The tick lands between the voice's close and its result (#4943): the note ends by its result, not as one that was lost.
static void a_tick_inside_the_result(void) {
    to_note();
    expect(tap_tile("a1"), POD_FX_VOICE_END, "a1");
    TICK_IN_CLOSE = true;
    pro_app_voice_result(PRO_VOICE_OK, "a1", V.upload);
    CHECK(!TICK_IN_CLOSE && !pod_ui_talking(&U) && U.model.chief.sent_until);
}

// The link drops while it records: the recording ends without a word on a dead cable, and the light is back.
static void link_drop_ends_the_note(void) {
    to_note();
    pro_app_link(false, NULL);
    CHECK(V.lost == 1 && !V.open && !pod_ui_talking(&U) && !strcmp(pod_ui_screen_name(&U), "live"));
    pro_app_tick();
    pro_app_link(true, "mac");
    CHECK(!R.end_abort && !strcmp(pod_ui_screen_name(&U), "live"));
}

// The computer locks: a recording is dropped and the glass goes dark at once, one that is still opening too.
static void a_lock_drops_the_recording(void) {
    field_measures_t m;
    to_note();
    pro_app_host_sleep();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && pro_app_asleep() && !V.open && R.end_abort == 1 && !R.end_send && m.sleeps_lock == 1);
    pro_app_tick();
    CHECK(!pod_ui_talking(&U));
    setup();
    to_live();
    const pod_hit_t *h = tile("a1");
    bool c;
    contact(true, h->x + 40, h->y + 40, &c);
    AFTER_GIVE = pro_app_host_sleep;   // the moment the lift's lock is free, before the recorder starts
    contact(false, h->x + 40, h->y + 40, &c);
    pro_app_tick();
    CHECK(AFTER_GIVE == NULL && LOCK_DEPTH == 0 && pro_app_asleep() && !V.open && !R.end_send && !pod_ui_talking(&U));
}

// ---- what the person and the computer do at once ------------------------------------------------------------------------
// The side button. A press lights a dark glass and does no more; lit, it drops a recording, else
// Live gives way to the light. A hold darkens the glass, except the hold of the press that lit it.
static void side_button(void) {
    notif_room();
    pro_app_button_press();
    CHECK(!strcmp(pod_ui_screen_name(&U), "off") && LOCK_DEPTH == 0);
    render();
    to_live();
    pro_app_button_press(); pro_app_button_hold();
    CHECK(pro_app_asleep() && LOCK_DEPTH == 0);
    pro_app_button_press(); pro_app_button_hold();
    CHECK(!pro_app_asleep());
    to_note();
    memset(&R, 0, sizeof R);
    pro_app_button_press();
    CHECK(R.end_abort == 1 && !pod_ui_talking(&U) && !strcmp(pod_ui_screen_name(&U), "live") && LOCK_DEPTH == 0);
    // It lands while the recording is still opening: nothing is left open.
    const pod_hit_t *h = tile("a1");
    bool c;
    contact(true, h->x + 40, h->y + 40, &c);
    AFTER_GIVE = pro_app_button_press;
    contact(false, h->x + 40, h->y + 40, &c);
    CHECK(AFTER_GIVE == NULL && !V.open && !pod_ui_talking(&U) && R.end_abort == R.begins);
}

// The side button, or the computer's unlock, lights a dark glass: what the computer is told of it goes out once the lock is given back, and holds nobody up (the stand-ins of the cable look).
static void a_wake_tells_outside_the_lock(void) {
    for (int way = 0; way < 3; way++) {
        setup();
        pro_app_chief_ready(true, false);
        now += 40000;
        if (way == 2) pro_app_host_sleep(); else pro_app_sleep(PRO_SLEEP_BUTTON);
        TOLD[0] = 0;
        if (way == 0) pro_app_button_press();
        if (way == 1) { pro_app_button_press(); pro_app_button_hold(); }
        if (way == 2) pro_app_host_wake();
        CHECK(!pro_app_asleep() && LOCK_DEPTH == 0 && (way == 2 || strstr(TOLD, "seen")));
    }
}

// The finger rules: a second finger, a lost sample or the touch that lights the glass is never a tap.
static void touch_rules(void) {
    setup();
    to_live();
    const pod_hit_t *h = tile("a1");
    const int x = h->x + 40, y = h->y + 40;
    memset(&R, 0, sizeof R);
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    pro_touch_feed(&TCH, PRO_TOUCH_BAD, x, y);                 // a second finger
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);                 // one left, still the same contact
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    pro_touch_feed(&TCH, PRO_TOUCH_ERROR, 0, 0);               // a failed read is no lift
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);                 // lights the glass, swallowed whole
    CHECK(!pro_app_asleep());
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);                 // dark halfway through: the rest is for nobody
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    pro_app_wake(PRO_WAKE_TOUCH);
    CHECK(!R.begins && !pod_ui_talking(&U));
    pro_touch_feed(&TCH, PRO_TOUCH_ERROR, 0, 0);               // with nothing down it swallows nothing
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    CHECK(R.begins == 1 && pod_ui_talking(&U));
    // None of it ends an open recording.
    V.pending = false;
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    pro_touch_feed(&TCH, PRO_TOUCH_BAD, x, y);
    pro_app_touch_cancel();
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    CHECK(!R.end_abort && !R.end_send && V.open && pod_ui_talking(&U) && LOCK_DEPTH == 0);
}

// A touch that lights the glass while the unlock's quiet wake waits for the lock: the touch's wake stands.
static void touch_wins_over_a_quiet_wake(void) {
    needs_setup();
    field_measures_t m;
    pro_app_host_sleep();
    BEFORE_TAKE = change_touch;
    pro_app_host_wake();
    pro_app_field_measures(&m);
    CHECK(BEFORE_TAKE == NULL && LOCK_DEPTH == 0 && !pro_app_asleep() && BEEPS == 0 && m.wakes_touch == 1 && !m.wakes_unlock);
}

// An update on the glass: what finishes is filed, with no sound, and it chimes again afterwards.
static void an_update_files_quietly(void) {
    notif_room();
    fw_update_ui_begin("0.1.2", "0.1.3");
    pro_app_summary("a3", "t", "Shipped the thing.", NULL, false, POD_TIER_ALERT);
    pro_app_toast("Queued for Alpha.");
    pro_app_tick(); render();
    CHECK(BEEPS == 0 && U.model.unread_count == 1 && pod_ui_updating(&U) && !drawn("Queued for Alpha."));
    ota_end();
    pro_app_summary("a2", "t", "After.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 1 && U.model.unread_count == 2);
}

// A drop forgets the rows and a toast that waits. The resync sends the rows that stood before the greeting with no ring
// (cli/src/cable/needs.ts): no beep, no wake. A new one rings. A welcome without needs forgets them, and a late frame
// brings none back.
static void rows_resent_after_relink_are_quiet(void) {
    to_note();
    pro_app_needs_on(true, true);
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, true);
    pro_app_needs(&c1, 1);
    pro_app_toast("Sent to Bravo.");
    CHECK(BEEPS == 1 && U.model.needs.count == 1);
    pro_app_link(false, NULL);
    CHECK(U.model.needs.count == 0);
    pro_app_link(true, "mac");
    pro_app_needs_on(true, true);
    pro_app_tick();
    CHECK(!U.notice_on);
    now += POD_BEEP_COALESCE_MS;
    pro_app_sleep(PRO_SLEEP_BUTTON);
    c1.ring = c1.take = false;
    pro_app_needs(&c1, 1);
    pro_app_tick();
    CHECK(LOCK_DEPTH == 0 && BEEPS == 1 && pro_app_asleep() && U.model.needs.count == 1);
    ht_need_t c2 = need_row("c2", "a3", HT_NEED_CARD, HT_NEED_VOICE, true, true);
    pro_app_needs((ht_need_t[]){c2, c1}, 2);
    CHECK(BEEPS == 2 && !pro_app_asleep() && U.model.needs.count == 2);
    pro_app_needs_on(false, false);
    pro_app_needs(&c1, 1);
    CHECK(U.model.needs.count == 0);
}

// A row's line is cleaned as the round cleans it: whitespace collapsed, ends trimmed, a cut one's "…" kept (#5498).
static void a_rows_line_is_cleaned(void) {
    needs_setup();
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    snprintf(c1.text, sizeof c1.text, "  Ship\n\n it\t now?  ");
    pro_app_needs(&c1, 1);
    CHECK(!strcmp(U.model.needs.row[0].text, "Ship it now?"));
    snprintf(c1.text, sizeof c1.text, "Waiting \xc2\xb7 Send the logs? \xc2\xb7 Suggest: Ask the user to export logs now, then d\xe2\x80\xa6");
    pro_app_needs(&c1, 1);
    CHECK(!strcmp(U.model.needs.row[0].text + strlen(U.model.needs.row[0].text) - 4, "d\xe2\x80\xa6"));
}

// The computer's list of what is unread replaces the Pro's; read on the window, it goes.
static void notices_replaced_and_seen(void) {
    notif_setup();
    pro_notif_row_t rows[] = {{"a1", "Alpha", "Renamed the module.", "tok_a1"}, {"a2", "Bravo", "Fixed the parser.", "tok_a2"}, {"nobody", "Ghost", "Gone.", "tok_g"}};
    pro_app_notif_replace(rows, 3);
    CHECK(BEEPS == 0 && U.model.unread_count == 3);
    pro_app_notif_replace(rows + 1, 1);
    CHECK(U.model.unread_count == 1 && !strcmp(U.model.unread[0].token, "tok_a2"));
    pro_app_notif_replace(rows, 3);
    pro_app_notif_seen("nobody", NULL);
    pro_app_notif_seen("a1", "other");   // another occurrence of a1
    CHECK(U.model.unread_count == 2);
    pro_app_notif_seen("a1", "tok_a1");
    CHECK(U.model.unread_count == 1);
}

// ---- Chief's light, where two tasks meet (test_pro_sim.sh walks through all of it as a person does) ---------------------
// A tick between the lift that finishes the words and their send does not take them for a recording nobody has.
static void they_spoke(void) { U.model.chief.first_sound = U.model.chief.last_sound = now; U.model.chief.heard_at = now; }

static void a_tick_before_chiefs_words_go(void) {
    to_chief();
    they_spoke();
    bool c;
    contact(true, 360, 360, &c);
    AFTER_GIVE = pro_app_tick;
    contact(false, 360, 360, &c);
    CHECK(AFTER_GIVE == NULL && R.end_send == 1 && !R.end_abort && V.waiting && U.model.chief.thinking);
    TICK_IN_CLOSE = true;
    pro_app_voice_result(PRO_VOICE_OK, "", V.upload);   // Chief has them: the light waits for its answer
    CHECK(!V.open && U.model.chief.thinking && !U.notice_on);
    now += 60000;
    pro_app_tick();
    CHECK(!U.model.chief.thinking && !U.model.chief.talk);
}

// The computer takes the words with an error, or they never left: the light shows no words. After a pause they may say them again;
// after a tap the microphone stays shut.
static void words_chief_did_not_get(void) {
    to_chief();
    they_spoke();
    now += 1050;
    pro_app_tick();
    CHECK(V.waiting && U.model.chief.thinking);
    pro_app_voice_result(PRO_VOICE_ERROR, "Voice failed", V.upload);
    CHECK(!V.open && !U.model.chief.thinking && !U.notice_on && U.model.chief.talk);
    pro_app_tick();
    CHECK(V.open && pod_ui_talking(&U));
    they_spoke();
    expect(tap_at(360, 360), POD_FX_VOICE_END, "@chief");
    pro_app_voice_result(PRO_VOICE_ERROR, "Voice failed", V.upload);
    pro_app_tick();
    CHECK(!V.open && !U.model.chief.thinking && !U.notice_on && !U.model.chief.talk);
    to_chief();
    V.hold_pending = V.pending = true;
    (void)tap_at(360, 360);
    CHECK(R.end_abort == 1 && !R.end_send && !pod_ui_talking(&U) && !U.model.chief.thinking && !V.open);
    to_chief();
    pro_app_button_press();
    CHECK(R.end_abort == 1 && !pod_ui_talking(&U) && !U.model.chief.thinking && !V.open);
}

// The twenty seconds, or a stream that hangs, end what they say in the very tick that a pause in it is due, or a voice after one: the
// computer hears of neither once it is over.
static void no_pause_after_the_end(void) {
    for (int hangs = 0; hangs < 2; hangs++) for (int resumes = 0; resumes < 2; resumes++) {
        to_chief();
        struct pod_chief *c = &U.model.chief;
        they_spoke();
        now += 5000;
        c->last_sound = now - 450;
        c->hushed = resumes;
        if (hangs) c->word_at = now - 4000;
        else c->turn_at = now - POD_LISTEN_MS - 150;
        TOLD[0] = 0;
        SPEAKS = resumes;
        pro_app_tick();
        SPEAKS = false;
        CHECK(V.waiting && c->thinking && !strcmp(TOLD, hangs ? "" : "last "));
    }
}

// The computer's clock runs on here for 60 days with no word of it, the glass dark: longer than ms fit into 32 bits.
static void the_clock_runs_on(void) {
    setup();
    pro_app_wall(1798000000u);
    pro_app_link(false, NULL);
    pro_app_sleep(PRO_SLEEP_BUTTON);
    for (int h = 0; h < 60 * 24; h++) {
        now += 3600000u;
        pro_app_tick();
    }
    now += 61000u;
    const pod_wall_t *w = &U.model.wall;
    CHECK(LOCK_DEPTH == 0 && w->set && w->epoch_s + (now - w->at_ms) / 1000u == 1798000000u + 60u * 86400u + 61u);
}

// The 600 s cap sent what the person said to Chief: the light waits for its answer.
static void the_cap_sends_chief_the_words(void) {
    to_chief();
    V.waiting = true;
    pro_app_tick();
    CHECK(!pod_ui_talking(&U) && U.model.chief.thinking && V.open && !R.end_abort);
}

// A key of Live records: a press sends the note at once, nobody is told of a talk, and nothing the computer says ends it or opens the microphone again.
static void a_note_is_one_recording(void) {
    bool ok;
    const char *over;
    for (int way = 0; way < 5; way++) {   // by a press, by the next key, by a swipe, by the clock, by another app at the microphone
        notif_setup();
        to_live();
        pro_app_chief_ready(true, true);
        render();
        TOLD[0] = LINE_OP[0] = 0;
        TIMED = false;
        expect(tap_tile("a1"), POD_FX_VOICE_BEGIN, "@chief");
        const struct pod_chief *c = &U.model.chief;
        CHECK(!strcmp(V.to, "a1") && c->recording && c->talk && !strcmp(c->line, "a1"));
        V.pending = false;
        for (int i = 0; i < 40; i++) {         // half a minute, in which the computer says all it knows
            now += 750;
            if (i % 8 == 0) pro_app_chief_heard(false, false);
            pro_app_chief_heard(i % 2, !(i % 2));
            pro_app_chief_end("a1", i % 2);
            pro_app_chief_sent("", "a1");
            pro_app_tick();
            CHECK(c->recording && c->talk && !c->thinking && !R.end_send && !R.end_abort && R.begins == 1);
        }
        if (way == 0) (void)tap_tile("a1");
        if (way == 1) (void)tap_tile("a2");
        if (way == 2) (void)drag(120, 330, 600, 330, 8);
        if (way == 3) { now += POD_LISTEN_MS; pro_app_tick(); }
        if (way == 4) pro_app_chief_over();
        CHECK(R.end_send == 1 && !R.end_abort && TIMED == (way >= 3) && !strstr(TOLD, "talk") && !strstr(TOLD, "last") && !strstr(TOLD, "over") && !strstr(TOLD, "pause") && !LINE_OP[0]);
        CHECK(way == 1 ? c->talk && !strcmp(c->line, "a2") : !c->talk && !c->recording);
        CHECK(!pro_app_chief_played(&ok, &over) && !over);
        pro_app_voice_result(PRO_VOICE_OK, "", NULL);
        const int begins = R.begins;
        if (way != 1) for (int i = 0; i < 30; i++) { now += 1000; pro_app_tick(); CHECK(R.begins == begins && !c->talk && !c->recording && !U.notice_on); }
    }
}

// An agent's clip is taken for the press on its green key that waits for it, and for nothing else. It plays, and the key rests.
static void a_clip_comes_where_it_was_asked_for(void) {
    enum { AT_REST, RECORDS, ANOTHER, LATE, NOT_NEW, ASKED, WAYS };
    static const char *const news[] = {"a1", "a2"};
    static uint8_t pcm[4096];
    bool ok;
    const char *over;
    for (int way = 0; way < WAYS; way++) {
        notif_setup();
        to_live();
        pro_app_chief_ready(true, false);
        if (way != RECORDS) pro_app_chief_news(news, 2);
        now += 400;
        pro_app_tick();
        render();
        const struct pod_chief *c = &U.model.chief;
        if (way != AT_REST) (void)tap_tile("a1");
        if (way > RECORDS) CHECK(!strcmp(LINE_OP, "next") && !strcmp(LINE_TO, "a1") && c->fresh && c->thinking && !V.open);
        if (way == LATE) { now += 10000; pro_app_tick(); CHECK(!c->talk && pod_has_news(&U.model, "a1")); }
        if (way == NOT_NEW) { pro_app_chief_news(news + 1, 1); CHECK(!c->talk && !c->recording); }
        pro_app_chief_say(5, true, "", false, way == ANOTHER ? "a2" : "a1");   // `ends` or not, it is one clip
        CHECK(pro_app_chief_audio(5, 0, 4096, pcm, sizeof pcm) == (way == ASKED ? 4096 : -1));
        if (way != ASKED) { CHECK(!pro_app_chief_played(&ok, &over) && !c->speaking && c->recording == (way == RECORDS)); continue; }
        CHECK(!pro_app_chief_played(&ok, &over) && c->speaking && !c->fresh);
        now += 200;
        pro_app_tick();
        CHECK(!c->speaking && !c->talk && pro_app_chief_played(&ok, &over) == 5 && !over);
        now += 3000;
        pro_app_tick();
        CHECK(!c->talk && !c->recording && !R.begins);
    }
}

// How loud they are is what they mostly are, by the last four notes that they ended themselves. One soft "Yes." does not make people farther off near, and one shout does not make
// themselves far, not in the middle of that very note either. A note that nobody ended tells nothing.
static void how_loud_they_mostly_are(void) {
    enum { SOFT, SHOUT, SHOUT_WITHIN, NOBODY_ENDED, SOFT_ON_THE_LIGHT, WAYS };
    for (int way = 0; way < WAYS; way++) {
        notif_setup();
        to_live();
        pro_app_chief_ready(true, true);
        render();
        struct pod_chief *c = &U.model.chief;
        const int notes = way == SHOUT_WITHIN || way == SOFT_ON_THE_LIGHT ? 4 : 5;
        for (int k = 0; k < notes; k++) {
            const bool odd = k == 4;
            LEVEL = odd ? way == SHOUT ? 4000 : 200 : 1000;
            LOUDEST = LEVEL;
            now += 1000;
            (void)tap_tile("a1");
            V.pending = false;
            for (int i = 0; i < 4; i++) { now += 500; pro_app_chief_heard(false, false); pro_app_tick(); }
            if (odd && way == NOBODY_ENDED) { LOUDEST = 0; now += POD_LISTEN_MS; pro_app_tick(); }
            else (void)tap_tile("a1");
            CHECK(!c->talk && c->theirs);
            pro_app_voice_result(PRO_VOICE_OK, "", NULL);
        }
        if (way == SOFT_ON_THE_LIGHT) {
            pro_app_button_press();
            render();
            now += 1000;
            (void)pro_app_touch(true, 360, 330);
            now += 80;
            (void)pro_app_touch(false, 360, 330);
            V.pending = false;
            LEVEL = LOUDEST = 520;
            for (int i = 0; i < 4; i++) { now += 500; pro_app_chief_heard(false, false); pro_app_tick(); }
            pro_app_chief_heard(true, false);
            pro_app_chief_end("", true);
        }
        if (way == SHOUT_WITHIN) {
            now += 1000;
            (void)tap_tile("a1");
            V.pending = false;
            LEVEL = LOUDEST = 4000;
            now += 500;
            pro_app_chief_heard(false, false);
            pro_app_tick();
        }
        CHECK(c->theirs == 1000);
        LEVEL = LOUDEST = 0;
    }
}

// What gives a note its twenty seconds anew: a voice as near as theirs, by the Pro's own ear, and a word that the computer tells of. Nothing farther off does.
static void what_holds_a_note(void) {
    enum { SILENCE, FARTHER, NEAR, A_WORD, NOT_KNOWN, WAYS };
    for (int way = 0; way < WAYS; way++) {
        notif_setup();
        to_live();
        pro_app_chief_ready(true, true);
        render();
        (void)tap_tile("a1");
        V.pending = false;
        struct pod_chief *c = &U.model.chief;
        c->theirs = way == NOT_KNOWN ? 0 : 1000;
        LOUDEST = way == SILENCE || way == A_WORD ? 0 : way == NEAR ? 900 : 400;
        for (int t = 0; t < 30000 && c->talk; t += 250) {
            now += 250;
            if (way == A_WORD && t == 15000) pro_app_chief_heard(false, false);
            pro_app_tick();
            CHECK(c->talk || t >= 19500);
        }
        CHECK(c->talk == (way >= NEAR));
        LOUDEST = 0;
        for (int t = 0; t < 21000; t += 250) { now += 250; pro_app_tick(); }
        CHECK(!c->talk && !c->recording && R.end_send == 1 && !R.end_abort);
    }
}

// The twenty seconds of a talk are over. Whatever the room does, a talk is over with them: only a voice as near as theirs holds it that began before that, until its pause is
// over.
static void nothing_the_room_does_holds_a_talk(void) {
    enum { SILENCE, FAR_WORDS, STEADY, NEAR_NO_WORD, NEAR, NEAR_THEN_ROOM, TOO_LATE, WAYS };
    for (int way = 0; way < WAYS; way++) {
        notif_setup();
        pro_app_chief_ready(true, true);
        render();
        (void)pro_app_touch(true, 360, 330);
        now += 80;
        (void)pro_app_touch(false, 360, 330);
        V.pending = false;
        struct pod_chief *c = &U.model.chief;
        CHECK(c->recording);
        c->theirs = 1000;
        c->pressed = c->led = false;
        const uint32_t end = now + 20000;
        now = end - 1000;
        LOUDEST = way == SILENCE || way == TOO_LATE ? 0 : way == FAR_WORDS ? 400 : 900;
        BEHIND = way == STEADY ? 800 : 0;
        if (LOUDEST) c->heard_at = now;
        for (int t = 0; t < 12000; t += 250) {
            if (way == NEAR_THEN_ROOM && t >= 6000) LOUDEST = 400;
            if (way == NEAR_THEN_ROOM && t >= 8000) break;
            if (way == TOO_LATE && now > end) { LOUDEST = 900; if (!c->heard_at) c->heard_at = now; }
            if (way != SILENCE && way != NEAR_NO_WORD) pro_app_chief_heard(false, false);
            pro_app_tick();
            const bool on = c->talk && !c->thinking;
            const bool held = way == NEAR || way == NEAR_THEN_ROOM || (way == NEAR_NO_WORD && now < end + 1300);
            if (now < end) CHECK(on);
            else if (now >= end + 1600 || way == NEAR || way == NEAR_THEN_ROOM) CHECK(on == held);
            if (!held && now >= end + 1600) break;
            now += 250;
        }
        if (way < NEAR || way == TOO_LATE) {   // over: the computer still looks for a word of theirs
            CHECK(!c->talk || (c->thinking && c->shut_by));
            LOUDEST = BEHIND = 0;
            continue;
        }
        if (way == NEAR_THEN_ROOM) {           // the room's words go on without end, and their turn is over by their own pause
            for (int t = 0; t < 2000; t += 250) { now += 250; pro_app_chief_heard(false, false); pro_app_tick(); }
        } else pro_app_chief_heard(true, false);
        LOUDEST = 0;
        CHECK(c->thinking && R.end_send == 1);
        LOUDEST = BEHIND = 0;
    }
}

// Chief ends while its light listens: nothing is left open, and the light is off.
static void chief_ends_while_it_listens(void) {
    to_chief();
    pro_app_chief_gone();
    pro_app_tick();
    CHECK(!V.open && R.end_abort == 1 && !R.end_send && !pod_ui_talking(&U) && !strcmp(pod_ui_screen_name(&U), "off"));
}

// ---- the cable_link task's stack ----------------------------------------------------------------------------------------
static cable_swarm_t CS[SWARMS_MAX];
static cable_swarm_members_t CM;
static cable_tile_t CT[SWARM_TILES_MAX];
static pro_agent_row_t CA[POD_AGENTS_MAX];
static char CIDS[POD_AGENTS_MAX][ID_MAX];
static ht_need_t CN[HT_NEEDS_MAX];   // pro_cable's parser hands the rows over from its own memory
static void *cable_task(void *arg) {
    (void)arg;
    pro_app_tick();                                          // the sweep begins and asks for offset 0
    pro_library_row_t lib[6] = {
        {"a1", "Alpha", "claude", "mac", "working", 5, NULL, 0}, {"a2", "Bravo", "codex", "mac", "finished", 60, NULL, 0},
        {"a3", "Charlie", "claude", "mac", "question", 9, NULL, 0}, {"a4", "Delta", "codex", "pc", "idle", -1, NULL, 0},
        {"a5", "Echo", "claude", "pc", "failed", 3, NULL, 0}, {"a6", "Foxtrot", "claude", "pc", "paused", 70, NULL, 0},
    };
    pro_app_library(lib, 6, 0, 6);
    pro_app_library(lib, 6, 0, 6);                           // rows outside a sweep
    // Populated: 24 tabs, each with members, and 24 tiles on the selected one; the roster at its cap.
    memset(CS, 0, sizeof CS); memset(&CM, 0, sizeof CM); memset(CT, 0, sizeof CT);
    for (int i = 0; i < SWARMS_MAX; i++) {
        snprintf(CS[i].id, sizeof CS[i].id, "s%d", i); snprintf(CS[i].name, sizeof CS[i].name, "Tab %d", i);
        CS[i].agents = CS[i].panes = 6;
        CM.count[i] = 6;
        for (int k = 0; k < 6; k++) snprintf(CM.id[i][k], ID_MAX, "a%d", k + 1);
    }
    for (int k = 0; k < SWARM_TILES_MAX; k++) { CT[k].x2 = 100; CT[k].y2 = 100; snprintf(CT[k].agent_id, sizeof CT[k].agent_id, "a%d", k % 6 + 1); }
    pro_app_swarms(CS, SWARMS_MAX, &CM, "s3", CT, SWARM_TILES_MAX);
    for (int n = 0; n < POD_AGENTS_MAX; n++) {
        snprintf(CIDS[n], ID_MAX, "a%d", n + 1);
        CA[n] = (pro_agent_row_t){CIDS[n], "Agent", "claude", "m1", "mac", NULL, 0};
    }
    pro_app_agents(CA, POD_AGENTS_MAX, false, true);
    pro_app_turn("a1", "started", "Thinking...", 0);
    pro_app_turn("a1", "verb", "Reading...", -1);
    pro_app_turn("a1", "activity", "Reading files", 3);
    pro_app_turn("a1", "step", "Read - pod_model.c", -1);
    pro_app_question("a3", "r1", "Which branch?", false);
    pro_app_question_close("a3", "r1");
    pro_app_summary("a2", "Fixed the parser.", "Fixed the parser. Added two tests.", "Fixed the parser. Added two tests. Then more.", false, POD_TIER_SILENT);
    pro_app_needs_on(true, true);
    for (int i = 0; i < HT_NEEDS_MAX; i++) {   // every field at its limit
        ht_need_t *r = &CN[i];
        memset(r, 0, sizeof *r);
        memset(r->id, 'r', sizeof r->id - 1);
        r->id[0] = (char)('0' + i);
        memset(r->agent, 'g', sizeof r->agent - 1);
        memset(r->name, 'n', sizeof r->name - 1);
        memset(r->engine, 'e', sizeof r->engine - 1);
        memset(r->text, 't', sizeof r->text - 1);
        memset(r->where, 'w', sizeof r->where - 1);
        r->kind = HT_NEED_CARD;
        r->act = HT_NEED_VOICE | HT_NEED_CLARIFY;
        r->take = r->ring = true;
    }
    pro_app_needs(CN, HT_NEEDS_MAX);
    pro_app_focus("a4");
    pro_app_toast("Queued for Alpha.");
    // Chief's frames, a clip that plays, and the end of Chief and of the link.
    static const char *order[POD_FAMILIAR_MAX];
    for (int n = 0; n < POD_FAMILIAR_MAX; n++) order[n] = CIDS[POD_AGENTS_MAX - 1 - n];
    pro_app_chief_ready(true, false);
    pro_app_chief_keys(order, POD_FAMILIAR_MAX);
    pro_app_chief_news(order, POD_NEWS_MAX);
    static uint8_t pcm[4096];
    bool ok;
    const char *over;
    static decision_t page[12];
    for (int at = 0; at < DEC_MAX; at += 12) {
        const int n = DEC_MAX - at < 12 ? DEC_MAX - at : 12;
        for (int i = 0; i < n; i++) { snprintf(page[i].id, sizeof page[i].id, "d%d", at + i); memset(page[i].topic, 'W', sizeof page[i].topic - 1); }
        pro_app_chief_list(DEC_MAX, at, page, n, "auto");
    }
    pro_app_chief_say(1, false, "d7", false, "");
    CHECK(pro_app_chief_audio(1, 0, sizeof pcm, pcm, sizeof pcm) == (int)sizeof pcm);
    (void)pro_app_chief_played(&ok, &over);
    pro_app_chief_sent("d7", "");
    pro_app_chief_sent("", CIDS[0]);
    pro_app_chief_say(2, false, "", false, CIDS[0]);
    pro_app_chief_end("", true);
    pro_app_chief_over();
    pro_app_chief_gone();
    pro_app_turn("a1", "done", "", 0);
    pro_app_chief_disconnect(false);
    pro_app_agents(NULL, 0, false, true);                    // the look closes with its agent
    pro_app_agents(CA, POD_AGENTS_MAX, false, true);
    pro_app_swarms(NULL, 0, NULL, NULL, NULL, 0);
    pro_app_link(false, NULL);
    return NULL;
}

// Where nothing moves on Live the Pro wakes once a second. While a voice comes in it looks after it at its usual pace, else one that comes slowly would begin a second late.
static void a_slow_voice_on_a_still_live(void) {
    setup();
    to_live();
    pro_app_chief_ready(true, false);
    pod_ui_turn(&U, "a1", "done", "", 0, now);   // nobody works
    struct pod_chief *c = &U.model.chief;
    c->talk = c->thinking = c->fresh = true;     // they pressed its green key, and it waits for its clip
    c->thinks_from = now;
    snprintf(c->line, sizeof c->line, "a1");
    render();
    now += 200;                                  // its green has come
    pro_app_tick();
    render();
    CHECK(pro_app_next_wake_ms() == 1000);
    static uint8_t pcm[4096];
    pro_app_chief_say(1, true, "", true, "a1");
    CHECK(pro_app_next_wake_ms() <= 66);
    CHECK(pro_app_chief_audio(1, 0, 0, pcm, sizeof pcm) == 4096 && pro_app_chief_audio(1, 4096, 0, pcm, sizeof pcm) == 8192);
    now += 60;
    pro_app_tick();
    render();
    CHECK(!c->speaking && pro_app_next_wake_ms() <= 66);
    now += 50;
    pro_app_tick();
    bool ok;
    const char *over;
    (void)pro_app_chief_played(&ok, &over);
    CHECK(c->speaking && !strcmp(c->line, "a1"));
}

// A clip that is there in the first seconds after a start waits until the supply stands still, and is not lost by it.
// Whether people talk near it is told once as it changes, and at each tick until the link takes it.
static void people_near_it_are_told(void) {
    setup();
    pro_app_chief_ready(true, false);
    pro_app_tick();
    TOLD[0] = 0;
    ROOM_TALKS = CHIEF_REFUSED = true;
    for (int i = 0; i < 3; i++) pro_app_tick();
    CHECK(!strcmp(TOLD, "voices voices voices ") && !strcmp(VOICES_BY, "on"));
    CHIEF_REFUSED = false;
    for (int i = 0; i < 3; i++) pro_app_tick();
    CHECK(!strcmp(TOLD, "voices voices voices voices "));
    TOLD[0] = 0;
    ROOM_TALKS = false;
    for (int i = 0; i < 3; i++) pro_app_tick();
    CHECK(!strcmp(TOLD, "voices ") && !strcmp(VOICES_BY, "off"));
}
static void a_voice_waits_for_the_start(void) {
    setup();
    pro_app_chief_ready(true, false);
    static uint8_t pcm[4096];
    bool ok = true;
    const char *over;
    SETTLED = false;
    pro_app_chief_say(1, false, "", true, "");
    CHECK(pro_app_chief_audio(1, 0, 4096, pcm, sizeof pcm) == 4096);
    for (int i = 0; i < 30; i++) {
        now += 100;
        pro_app_tick();
        CHECK(!pro_app_chief_played(&ok, &over) && !U.model.chief.speaking);
    }
    SETTLED = true;
    (void)pro_app_chief_played(&ok, &over);
    CHECK(U.model.chief.speaking);
}

// Nobody answers what they have not heard: after a clip that never left the speaker the talk is over, and no microphone opens. One that ran dry or was stopped in the middle is as any other.
static void an_unheard_clip_asks_nothing(void) {
    static uint8_t pcm[4096];
    enum { HEARD, STOPPED, NOT_HEARD, WAYS };
    for (int way = HEARD; way < WAYS; way++) {
        setup();
        pro_app_chief_ready(true, false);
        struct pod_chief *c = &U.model.chief;
        bool ok = true;
        const char *over;
        pro_app_chief_say(1, false, "", false, "");
        CHECK(pro_app_chief_audio(1, 0, 4096, pcm, sizeof pcm) == 4096);
        (void)pro_app_chief_played(&ok, &over);
        CHECK(c->speaking && c->talk);
        UNHEARD = way == NOT_HEARD;
        FAILED = way == STOPPED;
        now += 100;
        pro_app_tick();
        CHECK(!c->speaking && c->talk == (way != NOT_HEARD) && !c->listen_at == (way == NOT_HEARD));
        CHECK(pro_app_chief_played(&ok, &over) == 1 && ok == (way == HEARD));
        CHECK(way == NOT_HEARD ? over && !strcmp(over, "end") : !over);
        UNHEARD = FAILED = false;
    }
}

static void small_cable_stack(void) {
    on_live_for_a_while();
    size_t base = stack_used(idle_task);   // what the thread itself puts on it (TLS, start frames)
    size_t used = stack_used(cable_task) - base;
    printf("cable_link callbacks used %zu bytes of stack (budget %d)\n", used, CABLE_STACK_BUDGET);
    CHECK(used <= CABLE_STACK_BUDGET);
    render();
    CHECK(S.count <= HT_RUNS);
}

#ifdef PRO_APP_ROOM
// The round dial gives the app its room as Chief comes, and takes it back as he goes: with the next one it is as after a start.
static void a_room_again_is_a_start(void)
{
    pro_app_link(true, "MacBook");
    pro_app_chief_ready(true, false);
    CHECK(pro_app_test_pod()->model.chief.ready);
    void *was = pro_app_test_pod(), *next = calloc(1, pro_app_room_size());
    CHECK(next);
    pro_app_begin(next, NULL);
    CHECK((void *)pro_app_test_pod() != was && !pro_app_test_pod()->model.chief.ready && !pro_app_test_pod()->model.linked);
    free(was);   // the model is the first of the room: nothing looks into the old one any more
    pro_app_link(true, "MacBook");
    pro_app_chief_ready(true, false);
    CHECK(pro_app_test_pod()->model.chief.ready);
}

static void *begun(void)
{
    void *room = calloc(1, pro_app_room_size());
    CHECK(room);
    pro_app_begin(room, NULL);
    pro_app_link(true, "MacBook");
    pro_app_chief_ready(true, false);
    return room;
}
// Every call that another task may still be in, or make. With no room each of them would end the test.
static void every_call(void)
{
    static ht_scene_t scene;
    static const uint8_t pcm[4096];
    static const pro_agent_row_t agent = {.id = "a1", .name = "one"};
    static const ht_need_t need = {.id = "n1"};
    static const decision_t decision = {.id = "d1"};
    const char *const ids[] = {"a1"}, *over;
    bool ok;
    pro_app_link(true, "MacBook"); pro_app_relink(); pro_app_wall(1);
    pro_app_chief_ready(true, true); pro_app_chief_list(1, 0, &decision, 1, NULL); pro_app_chief_keys(ids, 1); pro_app_chief_news(ids, 1);
    pro_app_chief_say(7, false, "", false, "");
    CHECK(pro_app_chief_audio(7, 0, sizeof pcm, pcm, sizeof pcm) == -1);
    CHECK(!pro_app_chief_played(&ok, &over) && !over);
    pro_app_chief_heard(true, false); pro_app_chief_sent("d1", "a1"); pro_app_chief_end("", false); pro_app_chief_over(); pro_app_chief_gone();
    pro_app_chief_disconnect(false);
    pro_app_agents(&agent, 1, false, true); pro_app_swarms(NULL, 0, NULL, "", NULL, 0); pro_app_apps(NULL, 0, ""); pro_app_apps_switch(true);
    pro_app_library(NULL, 0, 0, 0); pro_app_context("a1", "m", "p", "b", "e"); pro_app_machines(NULL, 0, "");
    pro_app_turn("a1", "started", "", 0); pro_app_turn_stats("a1", 1, 0, 0, 0, 0); pro_app_summary("a1", "t", "r", "f", false, 0);
    pro_app_notif_replace(NULL, 0); pro_app_notif_seen("a1", "t"); pro_app_question("a1", "q", "t", false); pro_app_question_close("a1", "q");
    CHECK(!pro_app_question_open("a1"));
    pro_app_needs_on(true, true); pro_app_needs(&need, 1); pro_app_notice("n"); pro_app_toast("t"); pro_app_talk_over();
    V.open = true; pro_app_voice_result(PRO_VOICE_ERROR, "no", NULL); V.open = false;
    CHECK(!pro_app_touch(true, 200, 200)); pro_app_touch_cancel();
    CHECK(!pro_app_sleep(PRO_SLEEP_BUTTON)); pro_app_wake(PRO_WAKE_TOUCH); pro_app_host_sleep(); pro_app_host_wake();
    pro_app_button_press(); pro_app_button_hold();
    pro_app_tick(); pro_app_glass_tick();
    CHECK(pro_app_next_wake_ms() == 1000 && !pro_app_take_scene(&scene));
    CHECK(!strcmp(pro_app_test_blocked("a1"), "Not connected"));
    CHECK(LOCK_DEPTH == 0);
}
// He goes in the middle of a clip, or of a recording, or of both: the room is held until the speaker and the recorder have let go of it.
static void the_room_goes_once_nobody_reads_it(void)
{
    static const uint8_t pcm[4096];
    for (int way = 1; way < 4; way++) {
        void *room = begun();
        bool ok;
        const char *over;
        pro_app_chief_say(1, false, "", false, "");
        CHECK(pro_app_chief_audio(1, 0, sizeof pcm, pcm, sizeof pcm) == (int)sizeof pcm);
        pro_app_chief_played(&ok, &over);
        CHECK(pro_app_test_pod()->model.chief.speaking);
        SPEAKS = way & 1;
        REC_SENDS = way & 2;
        const int silenced = SILENCED, lost = V.lost;
        CHECK(!pro_app_end() && SILENCED > silenced && V.lost == lost + 1);
        every_call();   // refused already, though the room is there: no clip and no recording begins
        CHECK(!pro_app_end() && V.lost == lost + 1 && pro_app_test_pod() == room);
        SPEAKS = false;
        CHECK(pro_app_end() == !(way & 2));
        REC_SENDS = false;
        CHECK(pro_app_end() && pro_app_end());
        memset(room, 0xa5, pro_app_room_size());
        free(room);
        every_call();
    }
    // He is back before the speaker has let go: the same room, and the clip that follows waits for it.
    void *room = begun();
    SPEAKS = true;
    CHECK(!pro_app_end());
    pro_app_begin(room, NULL);
    pro_app_link(true, "MacBook");
    pro_app_chief_ready(true, false);
    pro_app_chief_say(1, false, "", false, "");
    CHECK(pro_app_chief_audio(1, 0, sizeof pcm, pcm, sizeof pcm) == 0);
    SPEAKS = false;
    CHECK(pro_app_chief_audio(1, 0, sizeof pcm, pcm, sizeof pcm) == (int)sizeof pcm);
}
// A list of DECISIONS of which half came is over with its session: the second half of the next one's makes no list with it.
static void half_a_list_stays_with_its_session(void)
{
    static const decision_t row[2] = {{.id = "d1", .topic = "one"}, {.id = "d2", .topic = "two"}};
    for (int again = 0; again < 2; again++) {
        begun();
        pro_app_chief_list(2, 0, &row[0], 1, NULL);
        if (again) begun();
        pro_app_chief_list(2, 1, &row[1], 1, NULL);
        CHECK(pro_app_test_pod()->model.decisions.count == (again ? 0 : 2));
    }
}
#endif

int main(int argc, char **argv) {
#ifdef PRO_APP_ROOM
    pro_app_begin(calloc(1, pro_app_room_size()), NULL);
#endif
    pod_key_unpack();
    static const struct { const char *name; void (*run)(void); } tests[] = {
#ifdef PRO_APP_ROOM
        {"a_room_again_is_a_start", a_room_again_is_a_start},
        {"the_room_goes_once_nobody_reads_it", the_room_goes_once_nobody_reads_it},
        {"half_a_list_stays_with_its_session", half_a_list_stays_with_its_session},
#endif
        {"a_slow_voice_on_a_still_live", a_slow_voice_on_a_still_live},
        {"people_near_it_are_told", people_near_it_are_told},
        {"a_voice_waits_for_the_start", a_voice_waits_for_the_start},
        {"an_unheard_clip_asks_nothing", an_unheard_clip_asks_nothing},
        {"live_wants_a_real_swipe", live_wants_a_real_swipe},
        {"a_tile_resolves_by_its_agent", a_tile_resolves_by_its_agent},
        {"notice_shows_three_seconds", notice_shows_three_seconds},
        {"offline_member_through_the_glue", offline_member_through_the_glue},
        {"the_computer_moves_nothing", the_computer_moves_nothing},
        {"harness_alone_is_no_filter", harness_alone_is_no_filter},
        {"an_app_shows_its_agents", an_app_shows_its_agents},
        {"library_fills_other_tabs", library_fills_other_tabs},
        {"activity_text_is_stable_through_the_real_cadence", activity_text_is_stable_through_the_real_cadence},
        {"pro_app_test_verb_activity_cadence", pro_app_test_verb_activity_cadence},
        {"pro_app_test_roster_and_swarms", pro_app_test_roster_and_swarms},
        {"ota_screen_and_touch", ota_screen_and_touch},
        {"notify_question_and_error", notify_question_and_error},
        {"notify_question_entry_ends_with_question", notify_question_entry_ends_with_question},
        {"notify_tiers", notify_tiers},
        {"question_list_tier_is_quiet", question_list_tier_is_quiet},
        {"notify_silent_until_confirmed", notify_silent_until_confirmed},
        {"pane_question_quiet", pane_question_quiet},
        {"rows_ring_beep_wake", rows_ring_beep_wake},
        {"toast_shows_as_the_notice", toast_shows_as_the_notice},
        {"toast_waits_behind_a_note", toast_waits_behind_a_note},
        {"toast_clips_a_name_it_cannot_draw", toast_clips_a_name_it_cannot_draw},
        {"toast_lines_fit", toast_lines_fit},
        {"a_tile_without_voice_opens_its_app", a_tile_without_voice_opens_its_app},
        {"voice_refused_while_updating", voice_refused_while_updating},
        {"update_gate", update_gate},
        {"ota_failed_returns", ota_failed_returns},
        {"dark_builds_no_scene", dark_builds_no_scene},
        {"unlock_wakes_quietly", unlock_wakes_quietly},
        {"locked_glass_goes_dark_again", locked_glass_goes_dark_again},
        {"touch_wins_over_the_locked_minute", touch_wins_over_the_locked_minute},
        {"field_measures", field_measures},
        {"a_note_is_sent_and_answered", a_note_is_sent_and_answered},
        {"a_note_that_cannot_start_says_why", a_note_that_cannot_start_says_why},
        {"the_cap_ends_the_note", the_cap_ends_the_note},
        {"orphan_recording_is_discarded", orphan_recording_is_discarded},
        {"a_late_result_leaves_the_next_note_open", a_late_result_leaves_the_next_note_open},
        {"a_tick_inside_the_result", a_tick_inside_the_result},
        {"link_drop_ends_the_note", link_drop_ends_the_note},
        {"a_lock_drops_the_recording", a_lock_drops_the_recording},
        {"side_button", side_button},
        {"touch_rules", touch_rules}, {"a_wake_tells_outside_the_lock", a_wake_tells_outside_the_lock},
        {"touch_wins_over_a_quiet_wake", touch_wins_over_a_quiet_wake},
        {"an_update_files_quietly", an_update_files_quietly},
        {"rows_resent_after_relink_are_quiet", rows_resent_after_relink_are_quiet},
        {"a_rows_line_is_cleaned", a_rows_line_is_cleaned},
        {"notices_replaced_and_seen", notices_replaced_and_seen},
        {"a_tick_before_chiefs_words_go", a_tick_before_chiefs_words_go},
        {"words_chief_did_not_get", words_chief_did_not_get}, {"no_pause_after_the_end", no_pause_after_the_end},
        {"the_clock_runs_on", the_clock_runs_on}, {"the_cap_sends_chief_the_words", the_cap_sends_chief_the_words},
        {"chief_ends_while_it_listens", chief_ends_while_it_listens},
        {"a_note_is_one_recording", a_note_is_one_recording},
        {"a_clip_comes_where_it_was_asked_for", a_clip_comes_where_it_was_asked_for},
        {"what_holds_a_note", what_holds_a_note}, {"how_loud_they_mostly_are", how_loud_they_mostly_are},
        {"nothing_the_room_does_holds_a_talk", nothing_the_room_does_holds_a_talk},
        {"small_cable_stack", small_cable_stack},
        
        
        
        
        
        
        
        
        
        
        
        
        
        
        
        {"roster_after_swarms_rebuilds_tabs", roster_after_swarms_rebuilds_tabs},
        {"moved_agent_reaches_the_model", moved_agent_reaches_the_model},
        
        {"sweep_schedule", sweep_schedule},
        
        {"utf8_cuts", utf8_cuts}, {"clock_wrap", clock_wrap}, 
        
        
        
        
        
        
        
        
        
        
        {"pro_app_test_link_drop", pro_app_test_link_drop}, {"pro_app_test_relink", pro_app_test_relink},
        
        
        {"heartbeat_reads_the_supply_once", heartbeat_reads_the_supply_once}, {"wake_time_logged", wake_time_logged}, {"load_line_by_glass", load_line_by_glass},
        {"pro_app_test_relink_ends_lost_turn", pro_app_test_relink_ends_lost_turn},
        {"pro_app_test_library_rows_and_the_turn", pro_app_test_library_rows_and_the_turn},
        {"pro_app_test_other_computer_mid_sweep", pro_app_test_other_computer_mid_sweep}, {"pro_app_test_step_after_done", pro_app_test_step_after_done},
        {"pro_app_test_new_turn_only", pro_app_test_new_turn_only}, 
        {"pro_app_test_turn_gates", pro_app_test_turn_gates}, {"pro_app_test_summary_and_question", pro_app_test_summary_and_question},
        {"pro_app_test_sweep_retries", pro_app_test_sweep_retries}, {"pro_app_test_voice_gate", pro_app_test_voice_gate},
        
        {"question_needs_the_link", question_needs_the_link},
        
        {"notify_entries_expire", notify_entries_expire}, {"notify_question_resent_after_relink_is_quiet", notify_question_resent_after_relink_is_quiet}, {"notify_question_same_prompt_new_request_beeps", notify_question_same_prompt_new_request_beeps}, {"agents_carry_app_and_view", agents_carry_app_and_view}, {"voice_needs_the_v_cap", voice_needs_the_v_cap}, {"apps_reach_the_model", apps_reach_the_model}, {"apps_forgotten_on_another_computer", apps_forgotten_on_another_computer},
        
        
        
        
        
        {"ota_keeps_awake", ota_keeps_awake},
        {"updated_notice", updated_notice},
        
        
        
        {"lock_darkens_quietly", lock_darkens_quietly},
        
        
        
        
        
        
        
        
        
        
        
        {"new_session_forgets_the_lock", new_session_forgets_the_lock},
        {"alert_on_a_lit_glass_restarts_the_locked_minute", alert_on_a_lit_glass_restarts_the_locked_minute},
        
        
        
        {"close_by_request", close_by_request}, {"needs_turn_forgets_the_request", needs_turn_forgets_the_request}, {"gate_reads_rows", gate_reads_rows},
        
        
        
        
        
        
        
        
        
        
        
        
        
        
        
        
        
        
        
        // last: it reads the CLI's fixture, so every replay above runs without it
    };
    if (argc > 1 && !strcmp(argv[1], "--each")) {   // every replay in its own process: which ones fail, not just the first
        int failed = 0;
        for (unsigned i = 0; i < sizeof tests / sizeof tests[0]; i++) {
            fflush(stdout);
            pid_t pid = fork();
            if (pid == 0) { dup2(1, 2); tests[i].run(); _exit(0); }
            int status = 0;
            waitpid(pid, &status, 0);
            if (status) failed++;
            printf("%s %s\n", status ? "FAIL" : "PASS", tests[i].name);
        }
        return failed != 0;
    }
    for (unsigned i = 0; i < sizeof tests / sizeof tests[0]; i++)
        if (argc == 1 || !strcmp(argv[1], tests[i].name)) { tests[i].run(); printf("PASS %s\n", tests[i].name); }
    return 0;
}
'''


def test_no_turn():
    """The panel is not turned: nothing under main/ turns the picture or a contact."""
    for source in (FW / "main").rglob("*.[ch]"):
        text = source.read_text()
        assert "pro_turn" not in text and "pod_turn_coord" not in text and "POD_PANEL_TURN" not in text, f"{source.name} turns the glass"


test_no_turn()


def widest(fmt, flags=" TOUCH-DEAD asleep"):
    """The format at its widest: every number at its longest, the two flags on."""
    return len(fmt.replace("%lu", "4294967295").replace("%u", "4294967295").replace("%d", "-2147483648")
               .replace("%s%s", flags))


def test_heartbeat_lines_fit():
    """#5475: the send times go on their own `sends` line beside `alive`, which keeps its width from before them (584 at its
    widest), and the `sends` line fits the cable's cut of a log line (cable_link.h) with the log's prefix. #5471: the
    touch reads on their own `reads` line, which fits the cut too."""
    app = (APP / "pro_app.c").read_text()
    cut = int(re.search(r"#define CABLE_LOG_LINE_MAX (\d+)", (MAIN / "cable" / "cable_link.h").read_text()).group(1))
    prefix = len("I (4294967295) pro: ")
    alive = re.search(r'ESP_LOGI\(TAG, "(alive [^"]*)"', app).group(1)
    sends = re.search(r'ESP_LOGI\(TAG, "(sends [^"]*)"', app)
    assert "send_max_us" not in alive and widest(alive) <= 584, f"the alive line grew: {widest(alive)} at its widest"
    assert sends and prefix + widest(sends.group(1)) < cut, "the sends line is missing or passes the cable's cut"
    for task in ("touch", "render", "button", "voice", "tx"):
        assert f" {task}_send_max_us=%lu" in sends.group(1), f"the sends line has no {task} time"
    # #5471: the touch reads go on their own `reads` line in the same way.
    reads = re.search(r'ESP_LOGI\(TAG, "(reads [^"]*)"', app)
    assert "touch_read" not in alive, "the touch reads are on the alive line"
    assert reads and prefix + widest(reads.group(1)) < cut, "the reads line is missing or passes the cable's cut"
    for field in ("touch_reads", "touch_read_timeouts", "touch_read_max_ms"):
        assert f" {field}=%lu" in reads.group(1), f"the reads line has no {field}"


test_heartbeat_lines_fit()

cc = os.environ.get("CC", "cc")
sanitize = "-fsanitize=" + os.environ.get("SANITIZERS", "undefined,bounds")
recover = "-fno-sanitize-recover=all"   # a sanitizer report aborts the test; by default UBSan prints it and exits 0
include = ["-I", str(APP), "-I", str(MAIN), "-I", str(DISP), "-I", str(HERE / "host_esp"),
           "-I", str(POD), "-I", str(HERE)]   # HERE: toast_lines.h
failures = []
with tempfile.TemporaryDirectory(prefix="harness-pro-app-") as directory:
    directory = Path(directory)
    fonts = directory / "pro_fonts.c"
    font_args = []
    if os.environ.get("PRO_FONT"):
        font = Path(os.environ["PRO_FONT"])
        font_args = ["--font", str(font if font.is_absolute() else FW / font)]
    subprocess.run([sys.executable, str(FW / "scripts" / "gen_fonts.py"), *font_args, "--out", str(fonts)], check=True)
    source = directory / "pro_app_test.c"
    source.write_text(code)
    modules = sorted(POD.glob("*.c")) + sorted(POD.glob("*/*.c")) + [APP / "pod_glue.c", APP / "pro_app.c", APP / "pro_touch.c",
                                         DISP / "touch_health.c", DISP / "pro_canvas.c", DISP / "terminal.c", fonts]
    for label, extra in (("upright", []), ("room", ["-DPRO_APP_ROOM"])):   # room: as the round dial has it (app/pro_app_room.h)
        # The callbacks run on the cable_link task's 12 KB stack, the touch task's contact path on 10 KB: no frame of
        # pro_app.c, pro_touch.c or the glue may pass 1 KB.
        for guarded in (APP / "pod_glue.c", APP / "pro_app.c", APP / "pro_touch.c"):
            subprocess.run([cc, "-std=c11", "-D_DEFAULT_SOURCE", "-DHOST_ESP_LOG_HOOK", "-Wall", "-Wextra", "-Werror", "-Wframe-larger-than=1024", "-O1",
                            *extra, *include, "-c", str(guarded), "-o", os.devnull], check=True)
        executable = directory / ("pro_app_" + label.split()[0])
        command = [cc, "-std=c11", "-D_DEFAULT_SOURCE", "-DHOST_ESP_LOG_HOOK", "-Wall", "-Wextra", "-Werror", "-Wno-unused-function", "-O1", "-g", sanitize, recover,
                   *extra, *include, str(source), *map(str, modules), "-lpthread", "-o", str(executable)]
        subprocess.run(command, check=True)
        only = [os.environ["PRO_APP_TEST"]] if os.environ.get("PRO_APP_TEST") else []   # one replay by name, for debugging
        # toast_lines_fit reads the daemon's toast lines from the fixture the CLI's test writes (#5364).
        env = {**os.environ, "TOAST_LINES": str(HERE / "toast_lines.txt")}
        result = subprocess.run([str(executable), *only], text=True, capture_output=True, env=env)
        print(f"[{label}]")
        print(result.stdout.strip())
        if result.returncode:
            failures.append(label)
            print(f"FAIL {label}: {result.stderr.strip()}")
assert not failures, f"pro_app regressions: {', '.join(failures)}"
print("pro_app: production-glue replays passed (panel not turned)")
