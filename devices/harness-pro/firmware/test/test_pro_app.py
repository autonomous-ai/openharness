#!/usr/bin/env python3
"""Replay contacts and cable feeds through the Pro's app layer (main/app/pro_app.c, pod_glue.c, pro_touch.c) and Pod.

Ported from the round firmware's test_pod_touch_ui.py (every test keeps its name). The production glue, the app layer
and the finger task's contact rules are compiled here as they are, with Pod's views, the Pro canvas and the generated
fonts. Below pro_app the host plays the device: a fake clock, the cable and the recorder as recorders (every send
checks that pro_app's mutex is NOT held), and the GT911, whose contacts reach pro_app as they are. The effects Pod
returns are performed by pro_app and read back from those recorders.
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
#include "pod/pod_card.h"
#include "pod/pod_clock.h"
#include "pod/pod_wake.h"
#include "toast_lines.h"

#include "esp_heap_caps.h"
#include "esp_random.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

// pro_app owns the one Pod object; the replays read and feed it directly where SRC's did.
#define U (*pro_app_test_pod())
static ht_scene_t S;
static uint32_t now = 1000;

#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #c); exit(1); } } while (0)

static void render(void) { ht_scene_clear(&S, ht_rgb(0xffffff)); pod_ui_render(&U, &S, now); }
static pod_view_t top(void) { return U.nav.stack[U.nav.depth - 1].view; }
static const pod_hit_t *hit(pod_action_t a, int arg) {
    for (int i = 0; i < U.frame.hit_count; i++)
        if (U.frame.hits[i].action == a && U.frame.hits[i].arg == arg) return &U.frame.hits[i];
    return NULL;
}
// ---- the host plays the parts the device has below pro_app ------------------------------------------------------
// The clock is `now`. The GT911 reports a contact on its own axes; pro_display.c's pro_touch_poll() hands it on as
// is, and pro_touch_feed() hands it to pro_app_touch(). The cable and the
// recorder are recorders, and every send checks that pro_app's mutex is NOT held (nothing leaves under the lock).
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
// The asks' lines (#5643), in order, the level's "W: " included.
static struct { int n; char line[8][64]; } LOGS;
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
    if (strstr(line, "ask") && LOGS.n < 8) snprintf(LOGS.line[LOGS.n++], sizeof LOGS.line[0], "%s", line);
}
// The render task is kept, not run: render_runs() turns its loop a given number of times on the test's clock.
static TaskFunction_t RENDER_TASK;
static int RENDER_PASSES;   // the passes left; the wait after the last one leaves the loop
static jmp_buf RENDER_OUT;
BaseType_t xTaskCreatePinnedToCore(TaskFunction_t f, const char *n, uint32_t s, void *a, unsigned p, TaskHandle_t *o, int core) { (void)s; (void)a; (void)p; (void)o; (void)core; if (!strcmp(n, "pro_render")) RENDER_TASK = f; return pdPASS; }
BaseType_t xTaskNotifyGive(TaskHandle_t t) { (void)t; return pdTRUE; }
uint32_t ulTaskNotifyTake(BaseType_t c, TickType_t w) { (void)c; (void)w; if (RENDER_PASSES && --RENDER_PASSES == 0) longjmp(RENDER_OUT, 1); return 0; }
void vTaskDelay(TickType_t t) { (void)t; }
uint32_t uxTaskGetStackHighWaterMark(TaskHandle_t t) { (void)t; return 0; }
esp_err_t esp_task_wdt_add(void *t) { (void)t; return ESP_OK; }
esp_err_t esp_task_wdt_reset(void) { return ESP_OK; }
static const char *RENDER_PHASE;   // the render task's crumb, as last_words would keep it
void last_words_phase(lw_task_t t, const char *p) { if (t == LW_RENDER) RENDER_PHASE = p; }
void last_words_rx(uint32_t ms) { (void)ms; }
size_t heap_caps_get_free_size(unsigned c) { (void)c; return 0; }
size_t heap_caps_get_largest_free_block(unsigned c) { (void)c; return 0; }
uint8_t config_load_columns(void) { return 3; }
bool config_save_columns(uint8_t n) { return n>=1 && n<=3; }
uint8_t config_load_brightness(void) { return 220; }
bool config_load_muted(void) { return true; }
static bool MUTED = false;   // the Sound setting the beep reads
static int BEEPS, READS;
static char READ_AGENT[ID_MAX], READ_TOKEN[64];
// The link stayed too busy to take a person's action (cable_link_send's 200 ms, #5475): open, pick, ✕, read and
// needs.text return false.
static bool UNSENT;
bool pro_settings_muted(void) { return MUTED; }
bool audio_speak(const int16_t *samples, uint32_t count, bool whole) { (void)whole; return samples && count; }
void audio_speak_more(uint32_t count, bool whole) { (void)count; (void)whole; }
void audio_silence(void) {}
void audio_speech_volume(unsigned percent) { (void)percent; }
bool audio_speaking(void) { return false; }
bool audio_played(void) { return true; }
unsigned audio_speech_level(void) { return 0; }
bool pro_cable_chief(const char *op, uint32_t id, const char *agent) { (void)op; (void)id; (void)agent; return true; }
void audio_beep(void) { CHECK(LOCK_DEPTH == 0); BEEPS++; }
bool pro_cable_send_notif_read(const char *a, const char *t) { CHECK(LOCK_DEPTH == 0); READS++; snprintf(READ_AGENT, sizeof READ_AGENT, "%s", a); snprintf(READ_TOKEN, sizeof READ_TOKEN, "%s", t); return !UNSENT; }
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
    int opens, begins, end_send, end_abort, lib_fail_next, picks;
    bool abort_was_pending, open_swipe;
    char open_id[ID_MAX], pick_app[CABLE_APP_ID_MAX];
} R;
static struct { bool open, pending, waiting, hold_pending, refuse; int lost; char agent[ID_MAX], reply[16], upload[24]; } V;
static struct { int n, offset[64]; uint32_t request[64]; bool ok, supported; } LIB = {.ok = true, .supported = true};
static struct { int n; ht_scroll_phase_t phase[64]; int dy[64], v[64]; } SC;

bool pro_cable_send_open(const char *id, const char *row, bool swipe) { CHECK(LOCK_DEPTH == 0); (void)row; R.opens++; R.open_swipe = swipe; snprintf(R.open_id, sizeof R.open_id, "%s", id); return !UNSENT; }
bool pro_cable_send_app_pick(const char *app) { CHECK(LOCK_DEPTH == 0); R.picks++; snprintf(R.pick_app, sizeof R.pick_app, "%s", app); return !UNSENT; }
bool pro_cable_send_scroll(pro_scroll_phase_t phase, int dy, int velocity) {
    CHECK(LOCK_DEPTH == 0);
    if (SC.n < 64) { SC.phase[SC.n] = (ht_scroll_phase_t)phase; SC.dy[SC.n] = dy; SC.v[SC.n] = velocity; SC.n++; }
    return true;
}
bool pro_cable_request_library(int offset, uint32_t request) {
    CHECK(LOCK_DEPTH == 0);
    if (LIB.n < 64) { LIB.offset[LIB.n] = offset; LIB.request[LIB.n] = request; LIB.n++; }
    return LIB.ok;
}
bool pro_cable_library_supported(void) { return LIB.supported; }
static struct { int n; char id[8][16]; } NT;   // the needs.text asks, in order
bool pro_cable_needs_text(const char *id) {
    CHECK(LOCK_DEPTH == 0);
    if (NT.n < 8) snprintf(NT.id[NT.n], sizeof NT.id[0], "%s", id);
    NT.n++;
    return !UNSENT;
}
// needs.ignore: whether the welcome named it, and the sends in order.
static struct { bool supported; int n; char id[8][16]; } IG;
bool pro_cable_needs_ignore_supported(void) { return IG.supported; }
bool pro_cable_needs_ignore(const char *id) {
    CHECK(LOCK_DEPTH == 0);
    if (IG.n < 8) snprintf(IG.id[IG.n], sizeof IG.id[0], "%s", id);
    IG.n++;
    return !UNSENT;
}
// needs.pick: the menu's Sends in order (#5326).
// during: a list the daemon sends while the frame waits on the busy link (review L1), fed before the send returns.
static struct { int n; char id[8][16], key[8][8]; const ht_need_t *during; } PK;
void pro_app_needs(const ht_need_t *rows, int count);
bool pro_cable_needs_pick(const char *id, const char *key) {
    CHECK(LOCK_DEPTH == 0);
    if (PK.n < 8) {
        snprintf(PK.id[PK.n], sizeof PK.id[0], "%s", id);
        snprintf(PK.key[PK.n], sizeof PK.key[0], "%s", key);
    }
    PK.n++;
    if (PK.during) pro_app_needs(PK.during, 1);
    return !UNSENT;
}
// The clarify sends; `fail`: the next does not go; `answer`: the daemon's ok lands before the send returns (the cable_link
// task against the touch task).
static struct { int n; bool fail, answer; char id[16], request[24]; } CL;
bool pro_cable_clarify(const char *id, const char *request) {
    CHECK(LOCK_DEPTH == 0);
    CL.n++;
    snprintf(CL.id, sizeof CL.id, "%s", id);
    snprintf(CL.request, sizeof CL.request, "%s", request);
    if (CL.answer) pro_app_clarify_result(id, request, true, NULL);
    return !CL.fail;
}
// The pet's asks sent (#5643), in order; `fail`: the next does not go.
static struct { int n; bool fail; char agent[ID_MAX], ask[8]; } AK;
bool pro_cable_ask(const char *agent, const char *ask) {
    CHECK(LOCK_DEPTH == 0);
    AK.n++;
    snprintf(AK.agent, sizeof AK.agent, "%s", agent);
    snprintf(AK.ask, sizeof AK.ask, "%s", ask);
    return !AK.fail;
}
uint32_t esp_random(void) { static uint32_t n = 0x1000; return n++; }
cable_link_stats_t cable_link_stats(void) { return (cable_link_stats_t){0}; }
void cable_link_sender(cable_sender_t who) { (void)who; }
void cable_link_sender_max_take(uint32_t max_us[CABLE_SENDERS]) { memset(max_us, 0, CABLE_SENDERS * sizeof max_us[0]); }
uint32_t cable_link_send_max_take(void) { return 0; }
void pro_cable_counters(uint32_t *bad, uint32_t *unknown) { *bad = 0; *unknown = 0; }
static bool GATE_IN_BEGIN;   // the race: an offer's gate lands while a voice start is between its gate check and its begin
void pro_voice_begin(const char *agent, const char *reply, const char *upload) {
    CHECK(LOCK_DEPTH == 0);
    snprintf(V.upload, sizeof V.upload, "%s", upload ? upload : "");
    if (GATE_IN_BEGIN) (void)pro_app_begin_update_gate();
    R.begins++;
    if (V.refuse) return;
    V.open = true; V.pending = true; V.waiting = false;
    snprintf(V.agent, sizeof V.agent, "%s", agent);
    snprintf(V.reply, sizeof V.reply, "%s", reply ? reply : "");
}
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
bool pro_rec_speaking(void) { return false; }
unsigned pro_rec_level(void) { return 0; }

static pro_touch_t TCH;
// What a performed effect looks like as the pod_out_t SRC's replays compare.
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
    // The controller reports no position on a lift, so the task hands Pod the last held point. SRC's replays name a
    // lift point of their own (to test the tap's hit and slop), so those go to pro_app_touch directly.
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
// A tab's agent list is not drawn any more (Home enters a tab on its first agent), so OPEN_TAB and OPEN_AGENT have no hit to touch:
// these walk the same nav actions a tap on one would, and perform the AGENT_OPEN effect as the touch path does.
static pod_out_t tap_by_nav(pod_action_t a, int arg) {
    memset(&R, 0, sizeof R);
    pod_out_t o = pod_nav_act(&U.nav, &U.model, a, arg, now);
    if (o.fx == POD_FX_AGENT_OPEN) pro_cable_send_open(o.agent, o.row, o.swipe);
    render();
    return effect_of();
}
// No screen draws a Talk button: a tap on an agent or its recap starts the recording (hands free; the next tap sends).
static pod_out_t tap_talk(void) {
    bool c = false;
    CHECK(contact(true, 360, 400, &c).fx == POD_FX_NONE);
    pod_out_t o = contact(false, 360, 400, &c);
    render();
    return o;
}
static pod_out_t nav_act(pod_action_t a);
static pod_out_t tap(pod_action_t a, int arg) {
    const pod_hit_t *h = hit(a, arg);
    if (!h && (a == POD_A_BACK || a == POD_A_TABS || a == POD_A_PANES || a == POD_A_PREV || a == POD_A_NEXT)) return nav_act(a);   // the side button's path
    if (!h && (a == POD_A_OPEN_TAB || a == POD_A_OPEN_AGENT)) return tap_by_nav(a, arg);
    if (!h && a == POD_A_TALK && (top() == POD_V_AGENT || top() == POD_V_RECAP)) return tap_talk();
    CHECK(h);
    CHECK(h->w >= 1 && h->h >= 1);
    return tap_at(h->x + h->w / 2, h->y + h->h / 2);
}
// The nav actions with no drawn hit (TABS, PANES, PREV, NEXT): the side button's path, or a stale hit or host effect.
static pod_out_t nav_act(pod_action_t a) {
    pod_out_t o = pod_nav_act(&U.nav, &U.model, a, 0, now);
    render();
    return o;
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
// PREV and NEXT are drawn nowhere: the horizontal swipe (finger left = next) is the touch way.
static pod_out_t swipe_next(void) { return drag(500, 300, 300, 305, 8); }
static pod_out_t swipe_prev(void) { return drag(200, 300, 520, 295, 8); }
// No Talk button is drawn; a stale TALK hit, drawn before the agent could not be talked to, still reaches the glue and
// the app's gates, which is what these replays check.
static pod_out_t tap_stale_talk(void) {
    CHECK(U.frame.hit_count < 32);
    U.frame.hits[U.frame.hit_count++] = (pod_hit_t){0, 0, POD_W, POD_W, POD_A_TALK, 0, {0}};
    return tap(POD_A_TALK, 0);
}
static void expect(pod_out_t o, pod_effect_t fx, const char *agent) {
    CHECK(o.fx == fx);
    if (agent) CHECK(!strcmp(o.agent, agent));
}

// Two tabs. Backend holds a1 (working) and a2 (done, with a recap); Frontend holds a3.
static const char *IDS0[] = {"a1", "a2"}, *IDS1[] = {"a3"};
static void setup(void) {
    pro_app_test_reset();
    memset(&V, 0, sizeof V);
    memset(&TCH, 0, sizeof TCH);
    memset(&R, 0, sizeof R);
    memset(&SC, 0, sizeof SC);
    memset(&IG, 0, sizeof IG);
    memset(&AK, 0, sizeof AK);
    memset(&LOGS, 0, sizeof LOGS);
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
    (void)IDS0; (void)IDS1;
    pod_ui_swarms(&U, sw, 2, &members, "s0", NULL, 0);
    pro_app_link(true, "mac");
    pod_ui_turn(&U, "a1", "started", "", 0, 500);
    pod_ui_turn(&U, "a1", "activity", "Reading files", 3, 600);
    pod_ui_turn(&U, "a2", "done", "", 0, 500);
    pod_ui_recap(&U, "a2", "Fixed the parser. Added two tests.", false);
    pod_ui_recap(&U, "a1", "Earlier it renamed the module.", true);
    render();
    // The journeys below start in Teams with the first tab selected.
    U.nav.stack[0].scroll = 0;
    render();
}

// From Home: a tab's room, Talk and its send, a swipe to the next agent, back out.
static void journey_from_home(void) {
    CHECK(top() == POD_V_TABS);
    CHECK(U.frame.hit_count > 0 && U.frame.hit_count <= 32);
    // Backend is tab 0.
    CHECK(!strcmp(U.model.tabs[0].name, "Backend"));
    expect(tap(POD_A_OPEN_TAB, 0), POD_FX_NONE, NULL);
    CHECK(top() == POD_V_TAB);
    // Row 1: the working agent, a1 (it opens on its Agent screen).
    expect(tap(POD_A_OPEN_AGENT, 0), POD_FX_AGENT_OPEN, "a1");
    CHECK(top() == POD_V_AGENT && !strcmp(U.nav.stack[U.nav.depth - 1].agent, "a1"));
    CHECK(U.nav.depth == 3);
    CHECK(!pod_ui_talking(&U));
    // The triangle: begin a recording for a1.
    expect(tap(POD_A_TALK, 0), POD_FX_VOICE_BEGIN, "a1");
    CHECK(top() == POD_V_TALK && pod_ui_talking(&U));
    // The square: send it; the voice screen stays up, sending, until the agent's turn begins.
    expect(tap(POD_A_TALK, 0), POD_FX_VOICE_END, "a1");
    CHECK(top() == POD_V_TALK && U.nav.sending);
    pod_model_turn(&U.model, "a1", "started", NULL, 0, now);   // after the stop tap, whenever the journey runs
    pod_nav_sync(&U.nav, &U.model);
    CHECK(top() == POD_V_AGENT && !pod_ui_talking(&U));
    // NEXT steps to a2, which is done and opens on its Recap.
    expect(swipe_next(), POD_FX_AGENT_OPEN, "a2");
    CHECK(top() == POD_V_RECAP);
    // Back out: a room's back is Home (the tab's list is never drawn); at the root it does nothing.
    expect(tap(POD_A_BACK, 0), POD_FX_NONE, NULL);
    CHECK(top() == POD_V_TABS && U.nav.depth == 1);
    expect(tap(POD_A_BACK, 0), POD_FX_NONE, NULL);
    CHECK(top() == POD_V_TABS && U.nav.depth == 1);
    // Nothing was left recording, and a sync after all this has nothing to abort.
    pod_out_t again = pod_ui_link(&U, true);
    CHECK(again.fx == POD_FX_NONE);
}
static void journey(void) {
    setup();
    journey_from_home();
}


static void to_talk(void) {
    setup();
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 0);
    expect(tap(POD_A_TALK, 0), POD_FX_VOICE_BEGIN, "a1");
    CHECK(top() == POD_V_TALK);
}

// The orphan window: an abort landed after the touch task left Talk but before pro_voice_begin claimed the recording.
// The voice is open with no Talk screen and nothing sent: the next tick discards it, sending nothing.
static void orphan_recording_is_discarded(void) {
    to_talk();
    pod_ui_talk_over(&U, now);
    CHECK(!pod_ui_talking(&U));
    const int aborts = R.end_abort, sends = R.end_send;
    V.open = true; V.pending = false; V.waiting = false;
    pro_app_tick();
    CHECK(!V.open && R.end_abort == aborts + 1 && R.end_send == sends);
}

static void tabs_button_from_everywhere(void) {
    to_talk();
    expect(nav_act(POD_A_TABS), POD_FX_VOICE_ABORT, "a1");     // from Talking (the side button's path; Voice draws no TABS button): abort, then the root
    CHECK(top() == POD_V_TABS && U.nav.depth == 1 && !pod_ui_talking(&U));
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 1);                                   // a2: done, opens on its Recap
    CHECK(top() == POD_V_RECAP);
    expect(nav_act(POD_A_PANES), POD_FX_NONE, NULL);          // PANES: back out of the room (no button: the side button's path)
    CHECK(top() == POD_V_TABS && U.nav.depth == 1);
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 0);
    expect(nav_act(POD_A_TABS), POD_FX_NONE, NULL);           // TABS from an Agent screen (no button: the side button)
    CHECK(top() == POD_V_TABS && U.nav.depth == 1);
    CHECK(hit(POD_A_RECAP, 0) == NULL);
    // PANES from Talking aborts and lands on Home
    tap(POD_A_OPEN_TAB, 0); tap(POD_A_OPEN_AGENT, 0); tap(POD_A_TALK, 0);
    expect(nav_act(POD_A_PANES), POD_FX_VOICE_ABORT, "a1");
    CHECK(top() == POD_V_TABS && U.nav.depth == 1);
}

// ---- the horizontal swipe steps panes (swipe left = next, right = previous, as the round dial) -------------------------
static const char *cur(void) { return U.nav.stack[U.nav.depth - 1].agent; }
static void to_agent(int row) {
    setup();
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, row);
}
static void swipe_steps_panes(void) {
    to_agent(0);
    CHECK(top() == POD_V_AGENT && !strcmp(cur(), "a1"));
    // each swipe's open names itself a swipe on the cable, so the daemon counts it as no tap
    expect(drag(500, 300, 300, 310, 8), POD_FX_AGENT_OPEN, "a2");      // finger right-to-left: next
    CHECK(R.open_swipe && !strcmp(cur(), "a2") && U.nav.depth == 3);
    expect(drag(200, 300, 520, 290, 8), POD_FX_AGENT_OPEN, "a1");      // left-to-right: previous
    CHECK(R.open_swipe && !strcmp(cur(), "a1") && top() == POD_V_AGENT);
    // a Recap steps too, and a quick flick shorter in time counts
    swipe_next();
    CHECK(R.open_swipe && top() == POD_V_RECAP);
    expect(drag(520, 400, 300, 400, 3), POD_FX_AGENT_OPEN, "a1");
    CHECK(R.open_swipe);
}
static void swipe_slow_does_nothing(void) {
    to_agent(0);
    expect(drag(520, 300, 300, 300, 60), POD_FX_NONE, NULL);           // ~1 s and slow all along
    CHECK(!strcmp(cur(), "a1"));
    // a quick swipe still works
    expect(swipe_next(), POD_FX_AGENT_OPEN, "a2");
}
static void swipe_short_and_diagonal(void) {
    to_agent(0);
    expect(drag(500, 300, 450, 300, 4), POD_FX_NONE, NULL);
    expect(drag(500, 300, 360, 420, 6), POD_FX_NONE, NULL);
    expect(drag(500, 200, 400, 340, 6), POD_FX_NONE, NULL);
    CHECK(!strcmp(cur(), "a1") && top() == POD_V_AGENT);
    expect(drag(500, 300, 300, 300, 8), POD_FX_AGENT_OPEN, "a2");      // the same gesture, wide enough
}
static void swipe_on_tabs_and_tab_does_nothing(void) {
    setup();
    expect(drag(560, 300, 160, 300, 8), POD_FX_NONE, NULL);
    CHECK(top() == POD_V_TABS && U.nav.depth == 1);
    tap(POD_A_OPEN_TAB, 0);
    expect(drag(560, 300, 160, 300, 8), POD_FX_NONE, NULL);
    CHECK(top() == POD_V_TAB && U.nav.depth == 2);
}
static void next_from_talking_aborts(void) {
    to_talk();
    pod_out_t o = nav_act(POD_A_NEXT);
    expect(o, POD_FX_VOICE_ABORT, "a1");          // never VOICE_END, and not AGENT_OPEN
    CHECK(top() == POD_V_AGENT || top() == POD_V_RECAP);
    CHECK(!strcmp(U.nav.stack[U.nav.depth - 1].agent, "a2"));
    CHECK(!pod_ui_talking(&U));
    // Exactly once: nothing else asks for it afterwards.
    CHECK(pod_ui_link(&U, true).fx == POD_FX_NONE);
}

static void prev_and_back_from_talking_abort(void) {
    to_talk();
    expect(nav_act(POD_A_PREV), POD_FX_VOICE_ABORT, "a1");
    CHECK(!pod_ui_talking(&U));
    to_talk();
    expect(tap(POD_A_BACK, 0), POD_FX_VOICE_ABORT, "a1");
    CHECK(top() == POD_V_TABS && U.nav.depth == 1);
    to_talk();
    // The agent leaves the roster while talking: sync pops Talking and asks for the abort, once.
    pod_roster_row_t rows[] = {{"a2", "Bravo", "codex", "mac", NULL, 0}, {"a3", "Charlie", "claude", "mac", NULL, 0}};
    expect(pod_ui_roster(&U, rows, 2), POD_FX_VOICE_ABORT, "a1");
    CHECK(!pod_ui_talking(&U));
    CHECK(pod_ui_link(&U, true).fx == POD_FX_NONE);
}

static void talk_over_leaves_quietly(void) {
    to_talk();
    pod_ui_talk_over(&U, now);            // a refused start or an ended recording
    CHECK(!pod_ui_talking(&U) && top() == POD_V_AGENT && U.nav.depth == 3);   // M10: back on the Agent screen
    CHECK(pod_ui_link(&U, true).fx == POD_FX_NONE);
    expect(tap(POD_A_BACK, 0), POD_FX_NONE, NULL);        // a later back is an ordinary back (Home): no abort
    CHECK(top() == POD_V_TABS && U.nav.depth == 1);
}

// M10: the link drops while talking (the screen's 15 s hold is over): the recording is over (the app ends it without a cancel
// on a dead cable) and Talk closes for Home, as the round dial's view goes HOME. The link back lands on Home, not in the room.
// The first screen's hint alone, linked, moves nothing.
static void link_drop_lands_home(void) {
    to_talk();
    CHECK(V.open);
    pro_app_link_hint(POD_HINT_NO_COMPUTER);
    CHECK(pod_ui_talking(&U) && U.nav.depth == 3);
    pro_app_link(false, NULL);
    CHECK(V.lost == 1 && !V.open && U.nav.depth == 1 && top() == POD_V_TABS && !pod_ui_talking(&U));
    pro_app_tick();
    CHECK(U.nav.depth == 1 && R.end_abort == 0);
    pro_app_link(true, "mac");
    CHECK(U.nav.depth == 1 && top() == POD_V_TABS);
}

// M11a: SEND while the recorder was still starting sends nothing: no send scene, "Not sent", on the Agent screen.
// pro_app performs the VOICE_END itself: it cancels the start and tells Pod.
static void send_before_recorder_started(void) {
    to_talk();
    V.hold_pending = true; V.pending = true;               // the recorder is still starting
    expect(tap(POD_A_TALK, 0), POD_FX_VOICE_END, "a1");
    CHECK(R.end_abort == 1 && R.end_send == 0);            // the start was cancelled, nothing was sent
    CHECK(U.nav.sent_agent[0] == 0 && !U.nav.sending);
    CHECK(top() == POD_V_AGENT && U.notice_on && !strcmp(U.notice, "Not sent"));
    render();
    CHECK(S.count <= HT_RUNS);
}

// M11b: the 600 s cap stops the recording and the message is on its way: Talking is left for the Agent screen,
// so a later back is a plain back (no abort of the message already sent).
static void cap_leaves_talking(void) {
    to_talk();
    pod_ui_talk_over(&U, now);
    CHECK(top() == POD_V_AGENT);
    CHECK(top() == POD_V_AGENT && U.nav.depth == 3 && !pod_ui_talking(&U));
}

// LOW: a hit names its agent; the list may have reordered before the tap lands.
static void tap_resolves_by_id(void) {
    setup();
    const pod_hit_t *h = hit(POD_A_ENTER_TAB, 0);           // Backend's card
    CHECK(h && !strcmp(h->id, "s0"));
    int cx = h->x + h->w / 2, cy = h->y + h->h / 2;
    bool c;
    contact(true, cx, cy, &c);
    static cable_swarm_t sw[2];                             // the tabs swap places before the finger lifts
    memset(sw, 0, sizeof sw);
    snprintf(sw[0].id, sizeof sw[0].id, "s1"); snprintf(sw[0].name, sizeof sw[0].name, "Frontend"); sw[0].panes = sw[0].agents = 1;
    snprintf(sw[1].id, sizeof sw[1].id, "s0"); snprintf(sw[1].name, sizeof sw[1].name, "Backend"); sw[1].panes = sw[1].agents = 2;
    static cable_swarm_members_t mem;
    memset(&mem, 0, sizeof mem);
    mem.count[0] = 1; snprintf(mem.id[0][0], ID_MAX, "a3");
    mem.count[1] = 2; snprintf(mem.id[1][0], ID_MAX, "a1"); snprintf(mem.id[1][1], ID_MAX, "a2");
    pod_ui_swarms(&U, sw, 2, &mem, "s0", NULL, 0);
    pod_out_t o = contact(false, cx, cy, &c);
    expect(o, POD_FX_AGENT_OPEN, "a1");                     // Backend's first agent: the card is found by its id, not its old place
    // and a tab that is gone opens nothing
    setup();
    render();
    h = hit(POD_A_ENTER_TAB, 0);
    CHECK(h && !strcmp(h->id, "s0"));
    cx = h->x + h->w / 2; cy = h->y + h->h / 2;
    contact(true, cx, cy, &c);
    static cable_swarm_t only[1];
    memset(only, 0, sizeof only);
    snprintf(only[0].id, sizeof only[0].id, "s1"); snprintf(only[0].name, sizeof only[0].name, "Frontend"); only[0].panes = only[0].agents = 1;
    static cable_swarm_members_t mem1;
    memset(&mem1, 0, sizeof mem1);
    mem1.count[0] = 1; snprintf(mem1.id[0][0], ID_MAX, "a3");
    pod_ui_swarms(&U, only, 1, &mem1, "s1", NULL, 0);       // Backend closes
    o = contact(false, cx, cy, &c);
    CHECK(o.fx == POD_FX_NONE && top() == POD_V_TABS && U.nav.depth == 1);
    render();
    h = hit(POD_A_ENTER_TAB, 0);
    CHECK(h && !strcmp(h->id, "s1"));                       // the card is the tab that is left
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

// Eight tabs: nine covers in the grid (three rows of three, offsets 0..1), the selected tab t0 the second.
static void many_tabs(void) {
    setup();
    static cable_swarm_t sw[8];
    memset(sw, 0, sizeof sw);
    for (int i = 0; i < 8; i++) { snprintf(sw[i].id, sizeof sw[i].id, "t%d", i); snprintf(sw[i].name, sizeof sw[i].name, "Tab %d", i); sw[i].panes = 1; sw[i].agents = 1; }
    pod_ui_swarms(&U, sw, 8, NULL, "t0", NULL, 0);
    render();
}

static void release_off_the_hit_cancels(void) {
    setup();
    bool c;
    const pod_hit_t *h = hit(POD_A_ENTER_TAB, 0);
    CHECK(h);
    contact(true, h->x + 5, h->y + h->h - 5, &c);
    pod_out_t o = contact(false, h->x + 5, h->y + h->h + 3, &c);   // inside the slop, outside the hit
    CHECK(o.fx == POD_FX_NONE && top() == POD_V_TABS);
    pro_app_touch_cancel();
    contact(true, h->x + 5, h->y + 5, &c);
    pro_app_touch_cancel();
    o = contact(false, h->x + 5, h->y + 5, &c);
    CHECK(o.fx == POD_FX_NONE && top() == POD_V_TABS);        // a cancelled contact never taps
}

static void panel_turn(void) {
    setup();
    const pod_hit_t *h = hit(POD_A_ENTER_TAB, 0);   // Home's tab card, (90, 56) 540 x 560 
    CHECK(h && h->x == 90 && h->y == 56 && h->y + h->h == 616);
    // No turn: the raw contact (619, 649) is below the card on the glass and misses it; the raw (100, 70) is inside.
    bool c;
    contact(true, 619, 649, &c);
    contact(false, 619, 649, &c);
    CHECK(top() == POD_V_TABS);
    contact(true, 100, 70, &c);
    contact(false, 100, 70, &c);
    CHECK(top() != POD_V_TABS);
}

// The first feed paints the board without opening any agent on either screen.
static void pets_start_on_link(void) {
    pro_app_test_reset();
    memset(&R, 0, sizeof R);
    pro_app_link(true, "mac");
    pro_agent_row_t rows[3] = {{.id = "a1", .name = "Alpha", .engine = "claude", .machine = "mac"},
                               {.id = "a2", .name = "Bravo", .engine = "codex", .machine = "mac"},
                               {.id = "a3", .name = "Charlie", .engine = "claude", .machine = "mac"}};
    pro_app_agents(rows, 3, false, true);
    CHECK(U.nav.depth == 1 && R.opens == 0);            // no tabs yet: nothing to enter
    cable_swarm_t sw[2] = {{.agents = 2, .panes = 2}, {.agents = 1, .panes = 1}};
    snprintf(sw[0].id, sizeof sw[0].id, "s0"); snprintf(sw[0].name, sizeof sw[0].name, "Backend");
    snprintf(sw[1].id, sizeof sw[1].id, "s1"); snprintf(sw[1].name, sizeof sw[1].name, "Frontend");
    static cable_swarm_members_t members;
    memset(&members, 0, sizeof members);
    members.count[0] = 2; snprintf(members.id[0][0], ID_MAX, "a1"); snprintf(members.id[0][1], ID_MAX, "a2");
    members.count[1] = 1; snprintf(members.id[1][0], ID_MAX, "a3");
    pro_app_swarms(sw, 2, &members, "s0", NULL, 0);
    CHECK(U.nav.depth == 1 && U.nav.stack[0].scroll == POD_HOME_WORKING && R.opens == 0);
    render();
    CHECK(hit(POD_A_FOLLOW, 0));
    pro_app_swarms(sw, 2, &members, "s0", NULL, 0);
    CHECK(R.opens == 0 && U.nav.depth == 1);
    pod_nav_act(&U.nav, &U.model, POD_A_TABS, 0, 3000);  // the person goes Home; a new link-up starts again
    pro_app_link(false, "mac");
    pro_app_link(true, "mac");
    CHECK(U.nav.depth == 1);                            // the last link's roster is not acted on
    pro_app_swarms(sw, 2, &members, "s0", NULL, 0);
    CHECK(U.nav.depth == 1 && U.nav.stack[0].scroll == POD_HOME_WORKING && R.opens == 0);
    pro_app_turn("a2", "started", "Working", 0);
    pro_app_host_sleep();
    CHECK(pro_app_asleep());
    pro_app_host_wake();
    render();
    CHECK(!pro_app_asleep() && !pod_ui_resting(&U) && !strcmp(pod_ui_screen_name(&U), "live"));
    CHECK(hit(POD_A_FOLLOW, 1) && R.opens == 0);
    // Unlocking after the last turn should still show the chat keys, with no clock to dismiss.
    pro_app_host_sleep();
    pro_app_turn("a2", "done", "", 0);
    pro_app_host_wake();
    render();
    CHECK(!pro_app_asleep() && !pod_ui_resting(&U) && !strcmp(pod_ui_screen_name(&U), "live"));
    CHECK(hit(POD_A_FOLLOW, 0) && hit(POD_A_FOLLOW, 2) && R.opens == 0);
}

static void pet_clock(void) {
    setup();
    CHECK(pod_ui_pet_on_screen(&U));                         // Home: a1 is working, its tab's equaliser moves
    CHECK(pod_ui_wake_ms(&U, 1250) >= 1 && pod_ui_wake_ms(&U, 1250) <= POD_PH_ANIM_MS);
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 0);
    CHECK(pod_ui_pet_on_screen(&U));
    CHECK(pod_ui_wake_ms(&U, 1250) >= 1 && pod_ui_wake_ms(&U, 1250) <= POD_PH_ANIM_MS);   // a1 works: the room's pet and its seconds
    CHECK(pod_ui_clock_tick(&U, 5000));
    CHECK(!pod_ui_clock_tick(&U, 5001));
    uint32_t w = pod_ui_wake_ms(&U, 5000);
    CHECK(!pod_ui_clock_tick(&U, 5000 + w - 1));
    CHECK(pod_ui_clock_tick(&U, 5000 + w));
    pod_ui_link(&U, false);
    CHECK(!pod_ui_pet_on_screen(&U));                       // "Connecting…" has no pet
}

// Wake at the pet's next step, but never later than another animation on the screen needs.
static void pet_wakes_at_next_step(void) {
    pro_app_test_reset();
    pod_roster_row_t rows[] = {{"m1", "Muse", "muse", "mac", NULL, 0}, {"c1", "Codex", "codex", "mac", NULL, 0}, {"x1", "Cursor", "cursor", "mac", NULL, 0}};
    pod_ui_roster(&U, rows, 3);
    pro_app_link(true, "mac");
    now = 5000;
    CHECK(tap_by_nav(POD_A_FOLLOW, 0).fx == POD_FX_AGENT_OPEN);
    CHECK(top() == POD_V_AGENT && pod_ui_pet_on_screen(&U));
    render();
    for (uint32_t t = now; t < now + 600; t += 7) {              // an idle muse rests: a step is 46-217 ms, not every frame
        uint32_t w = pod_ui_wake_ms(&U, t);
        CHECK(w >= 1 && w <= 217);
    }
    CHECK(pod_ui_wake_ms(&U, now) > POD_PET_STEP_MS || pod_ui_wake_ms(&U, now + 50) > POD_PET_STEP_MS);
    for (uint32_t t = now; t < now + 3000; t += 11) {            // the wake is the redraw: due exactly at t + wake, not before
        uint32_t w = pod_ui_wake_ms(&U, t);
        (void)pod_ui_clock_tick(&U, t);
        CHECK(!pod_ui_clock_tick(&U, t + w - 1));
        CHECK(pod_ui_clock_tick(&U, t + w));
        t += w;
    }
    pod_ui_turn(&U, "m1", "started", "", 0, now);                // working: the equaliser and the spinner step at 66 ms
    for (uint32_t t = now + 1; t < now + 800; t += 5) CHECK(pod_ui_wake_ms(&U, t) >= 1 && pod_ui_wake_ms(&U, t) <= 217);   // the pet's own step, and the seconds
    pod_ui_turn(&U, "m1", "done", "", 0, now + 900);
    pod_ui_focus(&U, "c1", now + 1000);                          // Codex listening: every 33 ms frame, on it (its waves are drawn from the clock)
    expect(pod_nav_act(&U.nav, &U.model, POD_A_TALK, 0, now + 1000), POD_FX_VOICE_BEGIN, "c1");
    CHECK(top() == POD_V_TALK);
    CHECK(pod_ui_wake_ms(&U, now + 1234) <= POD_PET_STEP_MS);
    for (uint32_t t = now + 1100; t < now + 1400; t += 3) CHECK(pod_ui_wake_ms(&U, t) <= POD_PET_STEP_MS && (t + pod_ui_wake_ms(&U, t)) % POD_PET_STEP_MS == 0);
    pod_ui_talk_over(&U, now);
    pod_ui_focus(&U, "x1", now + 3000);                          // an engine with no pet, idle: a still logo, the second beat
    CHECK(pod_ui_wake_ms(&U, now + 3001) == 1000);   // idle, no timer: pod_pet_next_step_ms's 1 s for a still logo, not phased to the clock
    pod_ui_notice(&U, "Not sent", now + 3500);                   // a notice clears on time, not at the next beat
    CHECK(pod_ui_wake_ms(&U, now + 3500 + 2950) == 50);
    pod_ui_focus(&U, "m1", now + 9000);                          // and on a pet screen too
    pod_ui_notice(&U, "Not sent", now + 9000);
    CHECK(pod_ui_wake_ms(&U, now + 9000 + 2995) <= 5);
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


// Glue replay: an agent open on its Recap that starts working is on its Agent screen after the feed, and the render's
// own flip call (every frame) does not undo it. Same stack depth, no effect.
static void recap_flips_to_agent_when_work_starts(void) {
    setup();
    expect(tap(POD_A_OPEN_TAB, 0), POD_FX_NONE, NULL);
    expect(tap(POD_A_OPEN_AGENT, 1), POD_FX_AGENT_OPEN, "a2");     // done, with a recap
    CHECK(top() == POD_V_RECAP && U.nav.depth == 3);
    pod_out_t o = pod_ui_turn(&U, "a2", "started", "", 0, now + 100);
    CHECK(o.fx == POD_FX_NONE && top() == POD_V_AGENT && U.nav.depth == 3);
    render();
    CHECK(top() == POD_V_AGENT && U.nav.depth == 3);
    pod_ui_turn(&U, "a2", "done", "", 0, now + 200);
    render();
    CHECK(top() == POD_V_RECAP);                                    // and back when it finishes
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

// Tab B's agents are only in the library: the roster (agents.*) holds tab A's.
static void library_fills_other_tabs(void) {
    pro_app_test_reset();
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
    pod_ui_link(&U, true);
    CHECK(pod_ui_sweep_due(&U, 1000));                   // link up starts a sweep
    pod_ui_sweep_begin(&U, 1000);
    CHECK(pod_ui_sweeping(&U) && !pod_ui_sweep_due(&U, 2000));
    // 8 sessions, two pages of 6 (the second is clamped to offset 2 by the daemon).
    pod_library_row_t p0[] = {
        {"a1", "Alpha", "claude", "Mac", "working", 4}, {"a2", "Bravo", "codex", "Mac", "idle", 90},
        {"b1", "Delta", "gemini", "Box", "working", 3}, {"b2", "Echo", "codex", "Box", "question", 8},
        {"c1", "Other", "claude", "Box", "idle", 500}, {"c2", "Other2", "claude", "Box", "idle", 600}};
    pod_out_t fx;
    int next = pod_ui_library_page(&U, p0, 6, 0, 8, 2000, &fx);
    CHECK(next == 6 && fx.fx == POD_FX_NONE && pod_ui_sweeping(&U));
    pod_library_row_t p1[] = {
        {"b1", "Delta", "gemini", "Box", "working", 3}, {"b2", "Echo", "codex", "Box", "question", 8},
        {"c1", "Other", "claude", "Box", "idle", 500}, {"c2", "Other2", "claude", "Box", "idle", 600},
        {"c3", "Other3", "claude", "Box", "idle", 700}, {"c4", "Other4", "claude", "Box", "idle", 800}};
    next = pod_ui_library_page(&U, p1, 6, 2, 8, 2100, &fx);
    CHECK(next == -1 && !pod_ui_sweeping(&U));
    // The agent already working at link time reads WORKING after the first page; tab B lists its agents.
    CHECK(pod_model_state(&U.model, pod_model_find(&U.model, "a1"), 2100) == POD_WORKING);
    render();
    tap(POD_A_OPEN_TAB, 1);                              // Frontend
    CHECK(top() == POD_V_TAB);
    const pod_agent_t *l[8];
    int n = pod_nav_list(&U.nav, &U.model, l, 8);
    CHECK(n == 2);
    CHECK(!strcmp(l[0]->name, "Delta") && !strcmp(l[0]->engine, "gemini") && !strcmp(l[0]->machine, "Box"));
    CHECK(!strcmp(l[1]->name, "Echo") && !strcmp(l[1]->engine, "codex"));
    CHECK(pod_model_state(&U.model, l[0], 2200) == POD_WORKING && pod_model_state(&U.model, l[1], 2200) == POD_ASKING);
    expect(tap(POD_A_OPEN_AGENT, 1), POD_FX_AGENT_OPEN, "b2");
    // A later sweep that no longer lists b2 drops it, and the open agent's screen pops to Home.
    pod_ui_sweep_begin(&U, 40000);
    pod_out_t gone;
    next = pod_ui_library_page(&U, p0, 3, 0, 3, 40100, &gone);   // a1, a2, b1 only
    CHECK(next == -1 && !pod_model_find(&U.model, "b2") && top() == POD_V_TABS && U.nav.depth == 1);
    CHECK(gone.fx == POD_FX_NONE);
}

static void sweep_schedule(void) {
    pro_app_test_reset();
    CHECK(!pod_ui_sweep_due(&U, 0));                       // not linked
    pod_ui_link(&U, true);
    CHECK(pod_ui_sweep_due(&U, 100));
    pod_ui_sweep_begin(&U, 100);
    pod_library_row_t r[] = {{"a1", "A", "claude", "", "idle", 1}};
    pod_out_t fx;
    CHECK(pod_ui_library_page(&U, r, 1, 0, 1, 150, &fx) == -1);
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
    pod_ui_library_page(&U, r, 1, 0, 1, 900002, &fx);
    // The swarms changing asks for another.
    cable_swarm_t sw[1] = {{.agents = 1, .panes = 1}};
    snprintf(sw[0].id, sizeof sw[0].id, "s0");
    CHECK(!pod_ui_sweep_due(&U, 900100));
    pod_ui_swarms(&U, sw, 1, NULL, "s0", NULL, 0);
    CHECK(pod_ui_sweep_due(&U, 900200));
    pod_ui_sweep_begin(&U, 900200);
    pod_ui_library_page(&U, r, 1, 0, 1, 900210, &fx);
    pod_ui_swarms(&U, sw, 1, NULL, "s0", NULL, 0);        // the same frame again: nothing to look up
    CHECK(!pod_ui_sweep_due(&U, 900300));
    // A page that does not move on ends the walk instead of looping.
    pod_ui_sweep_begin(&U, 910000);
    CHECK(pod_ui_library_page(&U, r, 1, 0, 50, 910001, &fx) == 1);
    CHECK(pod_ui_library_page(&U, r, 1, 0, 50, 910002, &fx) == -1 && !pod_ui_sweeping(&U));
}

enum { K_TEXT = 1, K_RECT = 2, K_RECT_AA = 4 };
static void notice_shows_three_seconds(void) {
    setup();
    int base;
    render();
    base = S.count;
    pod_ui_notice(&U, "Still sending the last message", now);
    CHECK(pod_ui_take_changed(&U));
    render();
    CHECK(S.count == base + 2);                           // the pill and its line
    // The pill sits just above POD_TRANSPORT_Y, centred: it never covers the agent's name or the art above y = 300.
    const int ty = POD_TRANSPORT_Y;
    for (int i = base; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        int h = r->pro_kind == K_TEXT ? ht_pro_24.height : 40;
        CHECK(r->y >= 300 && r->y + h <= ty);
    }
    CHECK(S.runs[base].pro_kind == K_RECT && S.runs[base].y + 40 == ty - 8 && abs(S.runs[base].x * 2 + S.runs[base].w - 720) <= 1);
    now += 2900; render();
    CHECK(S.count == base + 2);
    now += 200; render();
    CHECK(S.count == base);                               // gone after 3 s
    CHECK(S.count <= HT_RUNS);
}

// Every pro_app callback runs on the device's cable_link task: a 12 KB stack. The render task has 24 KB. This runs the
// exact on-device sequence (link up, empty roster, empty swarms, library pages, then populated feeds) through the real
// callbacks on a small painted stack with a guard below it, and fails if they touch more than the budget (a ~10 KB local
// also faults on the guard, as the device did: "Stack protection fault"). The draw then runs on the main stack, as the
// render task does.
static cable_swarm_t CS[SWARMS_MAX];
static cable_swarm_members_t CM;
static cable_tile_t CT[SWARM_TILES_MAX];
static pro_agent_row_t CA[POD_AGENTS_MAX];
static char CIDS[POD_AGENTS_MAX][ID_MAX];
static ht_need_t CN[HT_NEEDS_MAX];            // pro_cable's parser hands the rows over from its own memory
static char CNT[HT_NEEDS_TEXT_BYTES];
#define CN_REQUEST "c-0000100000001001"
static void *cable_task(void *arg) {
    (void)arg;
    pro_app_test_reset();
    pro_app_link(true, "mac");
    pro_app_agents(NULL, 0, false, true);
    pro_app_swarms(NULL, 0, NULL, NULL, NULL, 0);
    pro_app_tick();                                          // the sweep begins and asks for offset 0
    pro_library_row_t lib[6] = {
        {"a1", "Alpha", "claude", "mac", "working", 5}, {"a2", "Bravo", "codex", "mac", "finished", 60},
        {"a3", "Charlie", "claude", "mac", "question", 9}, {"a4", "Delta", "codex", "pc", "idle", -1},
        {"a5", "Echo", "claude", "pc", "failed", 3}, {"a6", "Foxtrot", "claude", "pc", "paused", 70},
    };
    pro_app_library(lib, 6, 0, 6);
    pro_app_library(lib, 6, 0, 6);                           // rows outside a sweep
    // Populated: 24 tabs, each with members, and 24 tiles on the selected one.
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
    pro_app_agents(NULL, 0, false, true);
    pro_app_agents(CA, POD_AGENTS_MAX, false, true);
    pro_app_turn("a1", "started", "Thinking...", 0);
    pro_app_turn("a1", "verb", "Reading...", -1);
    pro_app_turn("a1", "activity", "Reading files", 3);
    pro_app_turn("a1", "step", "Read - pod_model.c", -1);
    pro_app_question("a3", "r1", "Which branch?", false);
    pro_app_question_close("a3", "r1");
    pro_app_summary("a2", "Fixed the parser.", "Fixed the parser. Added two tests.", "Fixed the parser. Added two tests. Then more.", false, POD_TIER_SILENT);
    // Needs you: the welcome, eight ringing rows with every field at its limit (the first for a2, which takes the
    // screen), the page's whole 959 B text and the next one's, and a Clarify answer that opens a2's screen. The press is
    // the touch task's (clarify_effect), marked here as it marks it.
    pro_app_needs_on(true, true);
    for (int i = 0; i < HT_NEEDS_MAX; i++) {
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
    snprintf(CN[0].agent, sizeof CN[0].agent, "a2");
    // Exercise the automatic card on the cable stack from an agent detail. Live shows its preview in place.
    CHECK(pod_nav_act(&U.nav, &U.model, POD_A_ENTER_TAB, 0, now).fx == POD_FX_AGENT_OPEN);
    pro_app_needs(CN, HT_NEEDS_MAX);
    CHECK(pod_ui_card_up(&U) && !strcmp(ht_needs_page(&U.model.needs)->id, CN[0].id));
    memset(CNT, 'w', sizeof CNT - 1);
    for (size_t i = 5; i < sizeof CNT - 1; i += 6) CNT[i] = ' ';
    CNT[sizeof CNT - 1] = 0;
    pro_app_needs_text(CN[0].id, CNT);
    pro_app_needs_text(CN[1].id, CNT);
    pro_app_lock();
    CHECK(pod_ui_clarify(&U, CN[0].id, "a2", CN_REQUEST, now));
    pro_app_unlock();
    pro_app_clarify_result(CN[0].id, CN_REQUEST, true, NULL);
    CHECK(!pod_ui_card_up(&U) && !strcmp(U.nav.stack[U.nav.depth - 1].agent, "a2"));
    pro_app_focus("a4");
    pro_app_toast("Queued for Alpha.");
    pro_app_turn("a1", "done", "", 0);
    pro_app_swarms(NULL, 0, NULL, NULL, NULL, 0);
    (void)pro_app_voice_block_reason("a1");
    return NULL;
}

#define STACK_BYTES 16384   // the smallest stack pthreads accept everywhere (macOS refuses less)
#define CABLE_STACK_BUDGET 3584   // of the device's 12 KB: kept at its old, tighter figure (the parser alone is ~7 KB of the rest)
static void *idle_task(void *arg) { (void)arg; return NULL; }
// Run fn on a fresh STACK_BYTES stack painted with 0xA5; return the bytes it touched (the high-water mark).
// The stack is mmap'd with a PROT_NONE page below it, so running past the 16 KB faults like the device's guard does.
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

static void small_cable_stack(void) {
    size_t base = stack_used(idle_task);   // what the thread itself puts on it (TLS, start frames)
    size_t used = stack_used(cable_task) - base;
    printf("cable_link callbacks used %zu bytes of stack (budget %d)\n", used, CABLE_STACK_BUDGET);
    CHECK(used <= CABLE_STACK_BUDGET);
    render();
    CHECK(S.count <= HT_RUNS);
}

// ---- following the host's focus -------------------------------------------------------------------------------
static const pod_frame_t *frame_at(int i) { return &U.nav.stack[i]; }

static void follow_from_tabs(void) {
    setup();
    CHECK(!pod_ui_take_changed(&U));
    pod_out_t o = pod_ui_focus(&U, "a2", now);
    CHECK(o.fx == POD_FX_NONE);
    CHECK(pod_ui_take_changed(&U));
    CHECK(U.nav.depth == 3 && frame_at(0)->view == POD_V_TABS && frame_at(1)->view == POD_V_TAB && frame_at(1)->tab == 0);
    CHECK(top() == POD_V_RECAP && !strcmp(frame_at(2)->agent, "a2"));   // done, with a recap
    render();
    CHECK(top() == POD_V_RECAP && U.nav.depth == 3);
    // Back goes Home (the tab's list is never drawn).
    tap(POD_A_BACK, 0);
    CHECK(top() == POD_V_TABS && U.nav.depth == 1);
    // The working agent opens on its Agent screen, in the other tab's list.
    now += 10000;
    pod_ui_focus(&U, "a3", now);
    CHECK(U.nav.depth == 3 && frame_at(1)->tab == 1 && !strcmp(frame_at(1)->tab_id, "s1") && !strcmp(frame_at(2)->agent, "a3"));
    pod_ui_focus(&U, "a1", now);
    CHECK(top() == POD_V_AGENT && frame_at(1)->tab == 0);
}

// The real cable cadence for a working agent (dial log 2026-10-10 15:08-15:09): every ~5 s the daemon's heartbeat
// sends turn.started(text) then turn.activity(text, action), then at once turn.activity with NO text (no terminal
// footer); between heartbeats an empty turn.activity every ~3 s. pro_cable turns those into pro_app_turn calls
// (verb, activity, step) and pro_app into these pod feeds. The Agent screen's body must not change between them.
static void activity_text_is_stable_through_the_real_cadence(void) {
    setup();
    const uint32_t saved_now = now;
    now = 10000;
    pod_ui_focus(&U, "a1", now);
    CHECK(top() == POD_V_AGENT);
    pro_app_turn("a1", "started", "", 0);
    pro_app_turn("a1", "activity", "Reading files", 0);
    render();
    static ht_scene_t base;
    memcpy(&base, &S, sizeof base);
    for (int beat = 0; beat < 12; beat++) {
        now += 3000 + (beat & 1) * 2000;   // 3 s refresh ticks and 5 s heartbeats
        const pod_agent_t *a = pod_model_find(&U.model, "a1");
        if (beat & 1) {   // heartbeat: started text (no new turn), its action, then the empty footer read
            pro_app_turn("a1", "activity", "Reading files", (int)a->elapsed_s);
            pro_app_turn("a1", "activity", "Reading files", (int)a->elapsed_s + 1);
        }
        pro_app_turn("a1", "verb", "", -1);                                 // event(): empty footer text
        pro_app_turn("a1", "activity", "", (int)a->elapsed_s);              // elapsedSeconds only: no action
        CHECK(top() == POD_V_AGENT && !strcmp(a->activity, "Reading files"));
        render();
        // Same clock: the text runs are the same pixels. (The LCD time and equaliser change with `now`, so compare
        // the frame at the same instant against a frame of the earlier feeds.)
        static ht_scene_t again;
        memcpy(&again, &S, sizeof again);
        pro_app_turn("a1", "activity", "", (int)a->elapsed_s);
        render();
        CHECK(!memcmp(&again, &S, sizeof again));
    }
    (void)base;
    now = saved_now;
}

static void follow_from_another_agent(void) {
    setup();
    tap(POD_A_OPEN_TAB, 0);
    expect(tap(POD_A_OPEN_AGENT, 0), POD_FX_AGENT_OPEN, "a1");
    CHECK(!strcmp(frame_at(2)->agent, "a1"));
    now += 5000;
    pod_out_t o = pod_ui_focus(&U, "a2", now);
    CHECK(o.fx == POD_FX_NONE && U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a2") && top() == POD_V_RECAP);
    CHECK(!pod_ui_talking(&U));
}

static void follow_same_agent_is_a_no_op(void) {
    setup();
    pod_ui_focus(&U, "a1", now);
    CHECK(pod_ui_take_changed(&U) && top() == POD_V_AGENT);
    pod_ui_focus(&U, "a1", now + 50);
    CHECK(!pod_ui_take_changed(&U) && U.nav.depth == 3);
    // An open Recap on a working agent still flips by the usual rules.
    pod_ui_focus(&U, "a2", now + 100);
    CHECK(top() == POD_V_RECAP);
    (void)pod_ui_take_changed(&U);
    pod_ui_focus(&U, "a2", now + 150);
    CHECK(!pod_ui_take_changed(&U));
    pod_ui_turn(&U, "a2", "started", "", 0, now + 200);
    CHECK(top() == POD_V_AGENT && U.nav.depth == 3);
}

static void follow_ignored_while_talking(void) {
    setup();
    now += 5000;
    pod_ui_focus(&U, "a1", now);
    pod_out_t o = pod_nav_act(&U.nav, &U.model, POD_A_TALK, 0, now);
    expect(o, POD_FX_VOICE_BEGIN, "a1");
    CHECK(pod_ui_talking(&U));
    (void)pod_ui_take_changed(&U);
    o = pod_ui_focus(&U, "a2", now + 100);
    CHECK(o.fx == POD_FX_NONE && pod_ui_talking(&U) && !strcmp(frame_at(2)->agent, "a1") && !pod_ui_take_changed(&U));
    pod_ui_talk_over(&U, now);
    now += 6000;
    pod_ui_focus(&U, "a2", now);   // it was dropped, not kept: only a new focus moves it
    CHECK(top() == POD_V_RECAP && !strcmp(frame_at(2)->agent, "a2"));
}

static void follow_waits_out_the_users_touch(void) {
    setup();
    now += 5000;
    tap(POD_A_ENTER_TAB, 0);                           // a touch: Backend opens on a1
    CHECK(R.opens == 1 && !R.open_swipe);              // a tap, not a swipe
    CHECK(top() == POD_V_AGENT && !strcmp(frame_at(2)->agent, "a1"));
    (void)pod_ui_take_changed(&U);
    pod_out_t o = pod_ui_focus(&U, "a2", now + 100);   // 4 s have not passed since the touch
    CHECK(o.fx == POD_FX_NONE && top() == POD_V_AGENT && U.nav.depth == 3 && !pod_ui_take_changed(&U));
    o = pod_ui_focus(&U, "a2", now + 3900);
    CHECK(top() == POD_V_AGENT && !strcmp(frame_at(2)->agent, "a1"));
    now += 4200;
    pod_ui_focus(&U, "a2", now);
    CHECK(top() == POD_V_RECAP && U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a2"));
    // A finger that is still down is driving too.
    bool c;
    now += 10000;
    contact(true, 360, 360, &c);
    now += 5000;
    pod_ui_focus(&U, "a1", now);
    CHECK(!strcmp(frame_at(2)->agent, "a2"));
    pro_app_touch_cancel();
}

static void follow_pends_until_the_agent_arrives(void) {
    setup();
    now += 5000;
    pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Bravo", "codex", "mac", NULL, 0}, {"a3", "Charlie", "claude", "mac", NULL, 0},
                               {"a9", "Zeta", "codex", "mac", NULL, 0}};
    pod_ui_focus(&U, "a9", now);
    CHECK(U.nav.depth == 1 && !pod_ui_take_changed(&U));
    pod_ui_turn(&U, "a1", "activity", "x", 1, now + 2000);    // other feeds do not apply it
    CHECK(U.nav.depth == 1);
    pod_out_t o = pod_ui_roster(&U, rows, 4);                 // arrives within 5 s
    CHECK(o.fx == POD_FX_NONE && U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a9") && frame_at(1)->tab == POD_TAB_RECENT);
    // One that arrives too late is dropped.
    pod_ui_roster(&U, rows, 3);
    CHECK(U.nav.depth == 1);        // the agent went: back on Home
    now += 10000;
    pod_ui_focus(&U, "a9", now);
    pod_ui_turn(&U, "a1", "activity", "y", 2, now + 6000);
    pod_ui_roster(&U, rows, 4);
    CHECK(!pod_ui_take_changed(&U) || strcmp(U.nav.stack[U.nav.depth - 1].agent, "a9"));
    CHECK(U.nav.depth < 3 || strcmp(U.nav.stack[U.nav.depth - 1].agent, "a9"));
}


// ---- item 6: ONE focus from the desktop app on the Tabs screen must move the device --------------------------
// The replays below put the real feeds in the order the app/daemon produce them (followApp: agents list, then
// `focus`; the app may switch its selected tab in the same moment, so a swarms push and roster feeds follow).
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
static void library_all(void) {
    pod_library_row_t rows[] = {{"a1", "Alpha", "claude", "mac", "working", 5}, {"a2", "Bravo", "codex", "mac", "finished", 50},
                                {"a3", "Charlie", "claude", "mac", "idle", 70}};
    pod_ui_sweep_begin(&U, now);
    pod_ui_library_page(&U, rows, 3, 0, 3, now, NULL);
}

// The user got to the Tabs screen with a tap (two Backs) and went to the desktop app: the focus that
// follows a few seconds later is not "the user driving the device".
static void follow_first_focus_after_opening_tabs_by_tap(void) {
    setup();
    now += 5000;
    tap(POD_A_ENTER_TAB, 0);
    CHECK(U.nav.depth == 3);
    tap(POD_A_BACK, 0);                            // the room, Home
    CHECK(top() == POD_V_TABS && U.nav.depth == 1);
    now += 1500;                                  // the hand moved to the mouse
    pod_ui_focus(&U, "a2", now);
    CHECK(U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a2"));
}
// The same while a finger is on the glass or the grid is being dragged: that still waits.
static void follow_waits_for_a_finger_on_tabs(void) {
    setup();
    now += 5000;
    bool c;
    contact(true, 360, 360, &c);
    pod_ui_focus(&U, "a2", now + 100);
    CHECK(U.nav.depth == 1);
    pro_app_touch_cancel();
}
// A focus for an agent of a tab that is not the window's: the app then switches tab (swarms, roster) right after.
static void follow_other_tab_then_the_app_switches(void) {
    setup();
    library_all();
    now += 5000;
    pod_ui_focus(&U, "a3", now);
    CHECK(U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a3") && frame_at(1)->tab == 1);
    // the app's tab switch: swarms with s1 selected (tiles absent, then present), the roster of s1
    feed_swarms("s1", NULL, 0);
    CHECK(U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a3"));
    feed_roster_of_tab(1);
    CHECK(U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a3"));
    cable_tile_t t[1] = {{.x1 = 0, .y1 = 0, .x2 = 1000, .y2 = 1000}};
    snprintf(t[0].agent_id, sizeof t[0].agent_id, "a3");
    feed_swarms("s1", t, 1);
    CHECK(U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a3"));
    render();
    CHECK(U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a3"));
}
// The same without the library having listed the agent first: the roster feed brings it.
static void follow_other_tab_agent_only_in_the_new_roster(void) {
    setup();
    now += 5000;
    pod_ui_focus(&U, "a3", now);                  // unknown: pending
    feed_swarms("s1", NULL, 0);
    feed_roster_of_tab(1);                        // the window's tab is now s1: a3 arrives (a1, a2 leave the roster)
    CHECK(U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a3"));
    cable_tile_t t[1] = {{.x1 = 0, .y1 = 0, .x2 = 1000, .y2 = 1000}};
    snprintf(t[0].agent_id, sizeof t[0].agent_id, "a3");
    feed_swarms("s1", t, 1);
    CHECK(U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a3"));
}
// The selected tab switches first (swarms), then the focus for an agent of the new tab.
static void follow_after_the_switch(void) {
    setup();
    library_all();
    now += 5000;
    feed_swarms("s1", NULL, 0);
    feed_roster_of_tab(1);
    pod_ui_focus(&U, "a3", now);
    CHECK(U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a3") && frame_at(1)->tab == 1);
    // and back to an agent of s0, whose roster is a library row now
    now += 6000;
    pod_ui_focus(&U, "a1", now);
    CHECK(U.nav.depth == 3 && !strcmp(frame_at(2)->agent, "a1") && frame_at(1)->tab == 0);
}

// ---- item 8: a Recap drag also scrolls the agent's pane in the desktop app, as the round dial does ----------------
static void open_recap_for_scroll(bool reversed) {
    setup();
    now += 5000;
    memset(&SC, 0, sizeof SC);
    (void)reversed;   // the Pro has no reversed-scroll setting: the sink is always natural
    tap(POD_A_OPEN_TAB, 0);
    SC.n = 0;
    expect(tap(POD_A_OPEN_AGENT, 1), POD_FX_AGENT_OPEN, "a2");   // the host is told which agent (agent.open) as it opens
    CHECK(top() == POD_V_RECAP);
    CHECK(SC.n == 0);     // taps send no scroll
    (void)hit;
}
static void recap_drag_scrolls_the_host(void) {
    open_recap_for_scroll(false);
    bool c;
    contact(true, 360, 300, &c);
    CHECK(SC.n == 0);                      // a finger that only landed is not yet a scroll
    for (int y = 300; y >= 120; y -= 20) { now += 16; contact(true, 360, y, &c); }   // up the glass
    now += 16;
    contact(false, 360, 120, &c);
    CHECK(SC.n >= 4 && SC.phase[0] == HT_SCROLL_DOWN && SC.phase[SC.n - 1] == HT_SCROLL_UP);
    int total = 0;
    for (int i = 0; i < SC.n; i++) {
        if (SC.phase[i] == HT_SCROLL_MOVE) CHECK(SC.dy[i] < 0 && SC.v[i] == 0);   // the finger went up: negative
        if (SC.phase[i] != HT_SCROLL_DOWN) total += SC.dy[i];
    }
    CHECK(total == -180);                                   // every pixel of travel reaches the host
    CHECK(SC.v[SC.n - 1] < -100);                           // the fling carries the speed, signed with the finger
    // Down the glass is positive (the Pro has no reversed setting).
    open_recap_for_scroll(false);
    contact(true, 360, 150, &c);
    for (int y = 150; y <= 330; y += 20) { now += 16; contact(true, 360, y, &c); }
    now += 16; contact(false, 360, 330, &c);
    total = 0;
    for (int i = 0; i < SC.n; i++) if (SC.phase[i] != HT_SCROLL_DOWN) total += SC.dy[i];
    CHECK(total == 180 && SC.v[SC.n - 1] > 100);
    // A tap, or a cancelled contact, closes cleanly: nothing for a tap (it talks); a cancelled drag ends with a zero UP.
    open_recap_for_scroll(false);
    contact(true, 360, 300, &c); now += 40; contact(false, 360, 300, &c);
    CHECK(SC.n == 0 && pod_ui_talking(&U));
    open_recap_for_scroll(false);
    contact(true, 360, 300, &c);
    for (int y = 300; y >= 220; y -= 20) { now += 16; contact(true, 360, y, &c); }
    pro_app_touch_cancel();
    CHECK(SC.n >= 3 && SC.phase[SC.n - 1] == HT_SCROLL_UP && SC.dy[SC.n - 1] == 0 && SC.v[SC.n - 1] == 0);
}

// Pets, through the real pro_app_touch (which sets the scroll sink before every contact): a mid-screen vertical drag on the finished agent's
// recap (a2) and on the working agent's room (a1) reaches the host as DOWN .. MOVE .. UP and leaves the screen and its scroll alone; from the bottom
// zone a swipe up is Home and sends nothing. The recap has no collapsed state and no row scroll of its own.
static void pets_recap_and_agent_drag_scrolls_the_host(void) {
    for (int k = 0; k < 2; k++) {
        setup();
        now += 5000;
        pod_ui_focus(&U, k ? "a2" : "a1", now);
        render();
        const pod_view_t want = k ? POD_V_RECAP : POD_V_AGENT;
        CHECK(top() == want && U.nav.depth >= 2);
        const int depth = U.nav.depth;
        CHECK(pod_scroll_pitch(&U.nav) == 0 && pod_scroll_max(&U.nav, &U.model) == 0);
        SC.n = 0;
        bool c;
        contact(true, 360, 520, &c);
        CHECK(SC.n == 0);
        for (int y = 520; y >= 240; y -= 20) { now += 16; contact(true, 360, y, &c); }
        now += 16;
        contact(false, 360, 240, &c);
        CHECK(SC.n >= 4 && SC.phase[0] == HT_SCROLL_DOWN && SC.phase[SC.n - 1] == HT_SCROLL_UP);
        int total = 0;
        for (int i = 0; i < SC.n; i++) if (SC.phase[i] != HT_SCROLL_DOWN) total += SC.dy[i];
        CHECK(total == -280);
        CHECK(top() == want && U.nav.depth == depth && U.nav.stack[U.nav.depth - 1].scroll == 0);
        // and the drag down
        SC.n = 0;
        contact(true, 360, 240, &c);
        for (int y = 240; y <= 500; y += 20) { now += 16; contact(true, 360, y, &c); }
        now += 16;
        contact(false, 360, 500, &c);
        CHECK(SC.n >= 4 && SC.phase[SC.n - 1] == HT_SCROLL_UP && top() == want && U.nav.depth == depth);
        // a swipe up from the bottom zone: Home, nothing sent
        SC.n = 0;
        contact(true, 360, 690, &c);
        for (int y = 690; y >= 500; y -= 20) { now += 16; contact(true, 360, y, &c); }
        now += 16;
        contact(false, 360, 500, &c);
        CHECK(SC.n == 0 && U.nav.depth == 1 && top() == POD_V_TABS);
    }
}

// A pane swipe on the Recap sends the desktop nothing (only the agent.open for the neighbour); the vertical drag still does.
static void swipe_sends_no_host_scroll(void) {
    open_recap_for_scroll(false);
    bool c;
    contact(true, 520, 300, &c);
    for (int x = 520; x >= 300; x -= 20) { now += 16; contact(true, x, 300 + (520 - x) / 10, &c); }
    now += 16;
    pod_out_t o = contact(false, 300, 322, &c);
    CHECK(SC.n == 0);
    CHECK(o.fx == POD_FX_AGENT_OPEN);
    open_recap_for_scroll(false);
    contact(true, 360, 300, &c);
    for (int y = 300; y >= 120; y -= 20) { now += 16; contact(true, 360, y, &c); }
    now += 16;
    o = contact(false, 360, 120, &c);
    CHECK(SC.n >= 4 && SC.phase[SC.n - 1] == HT_SCROLL_UP && o.fx == POD_FX_NONE);   // A_SCROLL path intact
}
// Only Recap reports: a drag on the Tab list moves that list, not the host.
static void tab_drag_does_not_scroll_the_host(void) {
    setup();
    now += 5000;
    memset(&SC, 0, sizeof SC);
    tap(POD_A_OPEN_TAB, 0);
    bool c;
    contact(true, 360, 400, &c);
    for (int y = 400; y >= 200; y -= 20) { now += 16; contact(true, 360, y, &c); }
    contact(false, 360, 200, &c);
    CHECK(SC.n == 0);
}

// ---- item 7 through the glue: an offline member from the swarms frame, and the play button's notice ------------------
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
    const pod_agent_t *far = pod_model_find(&U.model, "far");
    CHECK(far && far->state == POD_OFFLINE);
    // A roster refresh and a library sweep that do not list it do not drop it (the glue rebuilds the tabs from the retained frame).
    pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Bravo", "codex", "mac", NULL, 0}};
    pod_ui_roster(&U, rows, 2);
    library_all();
    CHECK(pod_model_find(&U.model, "far") != NULL);
    render();
    tap(POD_A_OPEN_TAB, 0);
    CHECK(top() == POD_V_TAB);
    pod_out_t o = tap(POD_A_OPEN_AGENT, 2);
    expect(o, POD_FX_AGENT_OPEN, "far");
    CHECK(top() == POD_V_AGENT && !strcmp(frame_at(2)->agent, "far"));
    // The Talk button is dimmed with no hit (the screen says why): a tap there records nothing.
    CHECK(hit(POD_A_TALK, 0) == NULL);
    o = tap_at(360, 668);
    CHECK(o.fx == POD_FX_NONE && top() == POD_V_AGENT && !pod_ui_talking(&U) && R.begins == 0);
    // A stale TALK hit (drawn before the machine went away) still meets the glue's guard: no recording, a notice instead.
    o = tap_stale_talk();
    CHECK(o.fx == POD_FX_NONE && top() == POD_V_AGENT && !pod_ui_talking(&U) && R.begins == 0);
    CHECK(U.notice_on && !strcmp(U.notice, "That machine is offline"));
    // The daemon stops describing it: the screen falls back to Home.
    memset(mem.meta, 0, sizeof mem.meta);
    pod_ui_swarms(&U, sw, 1, &mem, "s0", NULL, 0);
    CHECK(top() == POD_V_TABS && pod_model_find(&U.model, "far") == NULL);
}


// ---- what pro_app adds: the app layer's own rules ------------------------------------------------------------------
static const pod_agent_t *agent(const char *id) { return pod_model_find(&U.model, id); }
static pro_library_row_t LP0[6], LP1[2];
static void library_pages(void) {
    static const pro_library_row_t p0[6] = {
        {"a1", "Alpha", "claude", "Mac", "working", 4}, {"a2", "Bravo", "codex", "Mac", "idle", 90},
        {"b1", "Delta", "gemini", "Box", "working", 3}, {"b2", "Echo", "codex", "Box", "question", 8},
        {"c1", "Other", "claude", "Box", "idle", 500}, {"c2", "Other2", "claude", "Box", "idle", 600}};
    static const pro_library_row_t p1[2] = {{"c3", "Other3", "claude", "Box", "idle", 700}, {"c4", "Other4", "claude", "Box", "idle", 800}};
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
    // The sentence under the pet comes from `action`, whitespace collapsed; an absent elapsed keeps the model's.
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

// The real cadence, in its own fine grain: a verb and an activity ~40 ms apart, most of them empty reads.
static void pro_app_test_verb_activity_cadence(void) {
    setup();
    now = 10000;
    pod_ui_focus(&U, "a1", now);
    pro_app_turn("a1", "started", "Reading...", 0);
    pro_app_turn("a1", "activity", "Reading files", 2);
    render();
    char verb[POD_VERB_BYTES], act[POD_ACTIVITY_BYTES];
    snprintf(verb, sizeof verb, "%s", agent("a1")->verb);
    snprintf(act, sizeof act, "%s", agent("a1")->activity);
    CHECK(!strcmp(verb, "Reading") && !strcmp(act, "Reading files"));
    static ht_scene_t before, after;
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
    memcpy(&after, &S, sizeof after);
    CHECK(!memcmp(&before, &after, sizeof before));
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
    static const pro_library_row_t page[1] = {{"a2", "Bravo", "codex", "mac", "finished", 5}};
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
    static const pro_library_row_t working[1] = {{"a2", "Bravo", "codex", "mac", "working", 1}};
    pro_app_library(working, 1, 0, 1);
    CHECK(!pod_ui_sweeping(&U) && agent("a2")->state == POD_WORKING);
    pro_app_turn("a2", "started", "Pondering", 0);
    CHECK(agent("a2")->since_ms == 2000 && agent("a2")->elapsed_s == 7 && !strcmp(agent("a2")->activity, "Reading"));
    static const pro_library_row_t finished[1] = {{"a2", "Bravo", "codex", "mac", "finished", 1}};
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
    static const pro_library_row_t page[1] = {{"d1", "Foxtrot", "claude", "Box", "idle", 30}};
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
    CHECK(pro_app_voice_block_reason("a1") == NULL);
    CHECK(!strcmp(pro_app_voice_block_reason("a2"), "This computer is offline."));
    CHECK(!strcmp(pro_app_voice_block_reason("a3"), "Link this computer in Harness."));
    CHECK(!strcmp(pro_app_voice_block_reason("a4"), "Choose an agent pane."));
    CHECK(pro_app_voice_block_reason("nobody") == NULL);        // unknown: allowed
    pro_app_question("a1", "r1", "Which?", false);
    CHECK(!strcmp(pro_app_voice_block_reason("a1"), "Answer its question first."));
    pro_app_question_close("a1", "r1");
    CHECK(pro_app_voice_block_reason("a1") == NULL);
    // Library-only agents are matched by the machine NAME the row carries.
    pro_library_row_t lib[1] = {{"far", "Far", "claude", "Box", "idle", 5}};
    pro_app_library(lib, 1, 0, 1);
    CHECK(!strcmp(pro_app_voice_block_reason("far"), "This computer is offline."));
    // The session ends: everything the daemon said is gone, including the machines.
    pro_app_link(false, NULL);
    CHECK(!strcmp(pro_app_voice_block_reason("a1"), "Not connected"));
    pro_app_link(true, "mac");
    CHECK(pro_app_voice_block_reason("a2") == NULL);            // the machine list was dropped with the session
}

// A refused start leaves Talk and says why; a reply ends the voice state.
static void pro_app_test_voice_paths(void) {
    to_talk();
    CHECK(top() == POD_V_TALK && V.open);
    pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", NULL);
    CHECK(!V.open && top() == POD_V_AGENT && U.notice_on && !strcmp(U.notice, "Didn't catch that"));
    // A reply nobody waits for changes nothing
    pro_app_notice("x"); U.notice_on = false;
    pro_app_voice_result(PRO_VOICE_ERROR, "stale", NULL);
    CHECK(!U.notice_on);
    // A refused recorder: Talk is left, a notice says so
    setup();
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 0);
    V.refuse = true;
    pod_out_t o = tap(POD_A_TALK, 0);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && R.begins == 1);
    CHECK(top() == POD_V_AGENT && !pod_ui_talking(&U) && U.notice_on && !strcmp(U.notice, "Can't talk right now"));
    // A gate refusal never reaches the recorder
    V.refuse = false;
    pro_app_question("a1", "r1", "Which?", false);
    render();
    CHECK(hit(POD_A_TALK, 0) == NULL);                         // no screen draws a Talk button; the gate still meets a stale hit
    tap_stale_talk();
    CHECK(R.begins == 0 && !pod_ui_talking(&U) && !strcmp(U.notice, "Answer its question first."));
    pro_app_question_close("a1", "r1");
    R.begins = 0;
    // The tick: Talk with no recording behind it ends; a sent one (waiting) ends too
    render();
    tap(POD_A_TALK, 0);
    CHECK(pod_ui_talking(&U));
    V.waiting = true;                                          // the 600 s cap stopped and sent it
    pro_app_tick();
    CHECK(!pod_ui_talking(&U) && top() == POD_V_AGENT);
}

// The last turn's late voice.transcript or voice.error on the next Talk (#5666 review): turn A ended with no abort (its
// turn began: voice_reached), so the cable still holds A's id until B's voice.begin goes out. A's reply then names A: B's
// voice stays open and Talk stays up. B's own reply ends it.
static void late_result_of_the_last_turn(void) {
    for (int kind = 0; kind < 2; kind++) {
        to_talk();
        char a[24];
        snprintf(a, sizeof a, "%s", V.upload);
        expect(tap(POD_A_TALK, 0), POD_FX_VOICE_END, "a1");
        pro_app_turn("a1", "started", "Reading", 0);   // A's words reached it: the voice ends quietly, no abort
        CHECK(!V.open && top() == POD_V_AGENT);
        expect(tap(POD_A_TALK, 0), POD_FX_VOICE_BEGIN, "a1");   // Talk B, recording
        CHECK(V.open && top() == POD_V_TALK && strcmp(V.upload, a));
        pro_app_voice_result(kind ? PRO_VOICE_ERROR : PRO_VOICE_OK, kind ? "Didn't catch that" : "a1", a);
        CHECK(V.open && top() == POD_V_TALK && !U.notice_on);
        pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", V.upload);
        CHECK(!V.open && top() == POD_V_AGENT && U.notice_on);
    }
}

// The last turn's late reply as the next Talk opens (#5804 review): turn A is answered (its turn began), abandoned (the side
// button) or ends on its own error. Talk B opens; A's voice.transcript with words and its voice.error, naming A's upload, land
// in the gap before B's voice.begin goes out, then again once B records. Each is dropped: B stays open and listening, and
// nothing of A shows (no sent scene, no notice). B's own reply ends it.
static char LATE_A[24];
static int LATE_BEGINS = -1;
static void late_replies_land(void) {
    if (!pod_ui_talking(&U)) { AFTER_GIVE = late_replies_land; return; }   // the first release once Talk B is up
    LATE_BEGINS = R.begins;
    pro_app_voice_result(PRO_VOICE_OK, "a1", LATE_A);
    pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", LATE_A);
}
static void late_reply_leaves_the_next_talk_open(void) {
    for (int ends = 0; ends < 3; ends++) {
        to_talk();
        snprintf(LATE_A, sizeof LATE_A, "%s", V.upload);
        if (ends == 0) {
            expect(tap(POD_A_TALK, 0), POD_FX_VOICE_END, "a1");
            pro_app_turn("a1", "started", "Reading", 0);   // answered: the voice ends quietly
        } else if (ends == 1) {
            pro_app_button_press();                          // abandoned: the recording is discarded
            CHECK(R.end_abort == 1);
        } else {
            pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", NULL);
        }
        CHECK(!V.open && top() == POD_V_AGENT && !pod_ui_talking(&U));
        U.notice_on = false;
        memset(&R, 0, sizeof R);
        LATE_BEGINS = -1;
        AFTER_GIVE = late_replies_land;
        expect(tap(POD_A_TALK, 0), POD_FX_VOICE_BEGIN, "a1");   // Talk B
        CHECK(LATE_BEGINS == 0 && AFTER_GIVE == NULL);          // they landed before B's begin
        CHECK(V.open && strcmp(V.upload, LATE_A) && R.end_abort == 0 && R.end_send == 0);
        CHECK(top() == POD_V_TALK && pod_ui_talking(&U) && !U.nav.sending && !U.notice_on);
        pro_app_voice_result(PRO_VOICE_OK, "a1", LATE_A);
        pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", LATE_A);
        CHECK(V.open && R.end_abort == 0 && R.end_send == 0);
        CHECK(top() == POD_V_TALK && pod_ui_talking(&U) && !U.nav.sending && !U.notice_on);
        pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that", V.upload);
        CHECK(!V.open && top() == POD_V_AGENT && U.notice_on);
    }
}

// The finger rules: a second finger, a lost sample or the touch that wakes the screen is never a tap.
static void pro_app_test_touch_rules(void) {
    setup();
    render();
    const pod_hit_t *h = hit(POD_A_ENTER_TAB, 0);
    CHECK(h);
    int x = h->x + h->w / 2, y = h->y + h->h / 2;
    bool c;
    // a second finger lands mid-contact: cancel, and the first finger's lift is not a tap
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    pro_touch_feed(&TCH, PRO_TOUCH_BAD, x, y);
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);                 // one finger left, still the same contact
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    CHECK(top() == POD_V_TABS && U.nav.depth == 1);
    // and the next contact works again
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    CHECK(top() == POD_V_AGENT && U.nav.depth == 3);   // the card entered Backend on its first agent
    render();
    tap(POD_A_BACK, 0);
    // a failed read mid-contact is not a lift
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    pro_touch_feed(&TCH, PRO_TOUCH_ERROR, 0, 0);
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    CHECK(top() == POD_V_TABS);
    // a failed read with nothing down swallows nothing
    pro_touch_feed(&TCH, PRO_TOUCH_ERROR, 0, 0);
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    CHECK(top() == POD_V_AGENT && U.nav.depth == 3);   // the card entered Backend on its first agent
    render();
    tap(POD_A_BACK, 0);
    // the touch that wakes a sleeping screen is swallowed, whole
    pro_app_sleep(PRO_SLEEP_BUTTON);
    CHECK(pro_app_asleep());
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    CHECK(!pro_app_asleep());
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    CHECK(top() == POD_V_TABS);
    (void)c;
    // the screen sleeps halfway through a contact: the rest of it is consumed
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    CHECK(top() == POD_V_TABS);
    pro_app_wake(PRO_WAKE_TOUCH);
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, x, y);
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    CHECK(top() == POD_V_AGENT && U.nav.depth == 3);   // the card entered Backend on its first agent
}

// The turn lives in pro_display.c, once. Nothing above it may turn a contact again.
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
    // focus: the glue's timers, with an id of the wrong size dropped
    now = 20000;
    pro_app_focus("r0");
    CHECK(top() == POD_V_AGENT || top() == POD_V_RECAP);
    char big[ID_MAX + 8];
    memset(big, 'x', sizeof big); big[sizeof big - 1] = 0;
    pro_app_focus(big);
}

// M1: the side button. A press wakes a sleeping screen and does nothing else; awake it abandons a recording, else goes
// home; a hold sleeps the screen, except the hold of the press that woke it.
static void side_button(void) {
    setup();
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 0);
    CHECK(top() == POD_V_AGENT && !pro_app_asleep());
    // Awake, on an agent: a press goes home to Tabs.
    pro_app_button_press();
    CHECK(top() == POD_V_TABS && U.nav.depth == 1 && LOCK_DEPTH == 0);
    render();
    // A hold sleeps the screen; the next press wakes it and does not navigate.
    tap(POD_A_OPEN_TAB, 0);
    CHECK(top() == POD_V_TAB);
    pro_app_button_press(); pro_app_button_hold();
    CHECK(pro_app_asleep() && LOCK_DEPTH == 0);
    pro_app_button_press();
    CHECK(!pro_app_asleep() && top() == POD_V_TABS);   // the press that slept it went home first; the waking one did not move
    pro_app_button_hold();                         // the same press held on: it woke the screen, so no sleep
    CHECK(!pro_app_asleep());
    render();
    tap(POD_A_OPEN_TAB, 0);
    // Recording: a press abandons it, leaves Talk, and goes no further.
    tap(POD_A_OPEN_AGENT, 0);
    memset(&R, 0, sizeof R);
    expect(tap(POD_A_TALK, 0), POD_FX_VOICE_BEGIN, "a1");
    CHECK(top() == POD_V_TALK);
    memset(&R, 0, sizeof R);
    pro_app_button_press();
    CHECK(R.end_abort == 1 && top() == POD_V_AGENT && !pod_ui_talking(&U) && LOCK_DEPTH == 0);
    // The idle screen: a hold from a fresh press sleeps it again.
    pro_app_button_press(); pro_app_button_hold();
    CHECK(pro_app_asleep());
    pro_app_wake(PRO_WAKE_TOUCH);
}

// The side button steps out from a room to the keys, then toggles Notices. A recording is still discarded.
static void side_button_console(void) {
    setup();
    render();
    tap(POD_A_ENTER_TAB, 0);
    CHECK(top() == POD_V_AGENT && U.nav.depth == 3);
    pro_app_button_press();
    CHECK(top() == POD_V_TABS && U.nav.depth == 1 && LOCK_DEPTH == 0);
    pro_app_button_press();
    CHECK(top() == POD_V_INBOX && U.nav.depth == 2 && LOCK_DEPTH == 0 && U.started);
    pro_app_button_press();
    CHECK(top() == POD_V_TABS && U.nav.depth == 1 && U.nav.stack[0].scroll == POD_HOME_WORKING);
}

// Pets hands free: a tap opens the recording, a cancel keeps it, the side button discards it.
static void side_button_discards_hands_free(void) {
    setup();
    render();
    tap(POD_A_ENTER_TAB, 0);   // Pets Home: a tap on the tab walks straight to its first agent
    bool c;
    contact(true, 360, 400, &c);
    expect(contact(false, 360, 400, &c), POD_FX_VOICE_BEGIN, "a1");   // the lift talks
    CHECK(top() == POD_V_TALK && R.end_abort == 0 && R.end_send == 0);
    contact(true, 360, 400, &c);                                // a second contact, cancelled: still recording
    pro_app_touch_cancel();
    CHECK(top() == POD_V_TALK);
    memset(&R, 0, sizeof R);
    pro_app_button_press();
    CHECK(R.end_abort == 1 && top() != POD_V_TALK && !pod_ui_talking(&U) && !U.hands_free && LOCK_DEPTH == 0);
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

// ---- notifications: the banner, the bell, the Inbox, the beep ----------------------------------------------------
static void notif_setup(void) {
    setup();
    MUTED = false; BEEPS = 0; READS = 0;
    now = 5300;
    render();
}
static const pod_hit_t *banner(void) { return hit(POD_A_BANNER, 0); }
// The glass's 10 minutes to the rest screen start now: a touch on the lit glass, through the wake a touch makes (a
// change).
static void changed_now(void) { pro_app_wake(PRO_WAKE_TOUCH); }

// The toast shows over a room: a1's room is where these start.
static void notif_room(void) {
    notif_setup();
    pod_ui_focus(&U, "a1", now);
    render();
    CHECK(top() == POD_V_AGENT && !strcmp(U.nav.stack[U.nav.depth - 1].agent, "a1"));
}

static void notify_banner_beep_and_expiry(void) {
    notif_room();
    // A plain live summary: an unread entry, the toast, one beep.
    pro_app_summary("a3", "t", "Shipped the thing. Tests pass.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 1 && U.model.unread_count == 1 && !strcmp(U.model.unread[0].agent, "a3"));
    CHECK(pod_ui_take_changed(&U));
    render();
    const pod_hit_t *b = banner();
    CHECK(b && !strcmp(b->id, "a3") && b->x == 40 && b->y == 24 + 0 && S.count <= HT_RUNS);
    CHECK(U.frame.hits[U.frame.hit_count - 1].action == POD_A_BANNER);   // on top
    // Visible 5 s: the clock wakes for the expiry (200 ms left at 10100, though the second ticks at 900; the toast's timer line caps the wake at 66 ms), then it is gone.
    now = 10100; render();
    CHECK(banner() && pod_ui_wake_ms(&U, now) == 66);
    uint32_t stamp_before = U.clock_stamp;
    CHECK(pod_ui_clock_tick(&U, now) || stamp_before != U.clock_stamp);
    now = 10299; render();
    CHECK(banner() != NULL);
    now = 10300; render();
    CHECK(banner() == NULL && U.model.unread_count == 1);   // it stays unread in the Inbox
    // A newer one replaces the shown one, and moves to the top of the list.
    now = 20000;
    pro_app_summary("a2", "t", "Renamed the module.", NULL, false, POD_TIER_ALERT);
    render();
    CHECK(BEEPS == 1 && U.model.unread_count == 2 && !strcmp(U.model.unread[0].agent, "a2") && banner() && !strcmp(banner()->id, "a2"));   // 15 s after the beep: coalesced
    now = 22000;
    pro_app_summary("a3", "t", "And again.", NULL, false, POD_TIER_ALERT);
    render();
    CHECK(BEEPS == 1 && U.model.unread_count == 2 && !strcmp(banner()->id, "a3") && !strcmp(U.model.unread[0].agent, "a3"));
    // Muted: the entry and the toast come, the beep does not.
    MUTED = true;
    now = 40000;
    pro_app_summary("a2", "t", "Muted one.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 1 && U.model.unread_count == 2);
    MUTED = false;
    // quiet / silent / restore (notify false): no entry, no beep, no toast; a restore also leaves the turn state alone.
    notif_room();
    now = 6000;
    pro_app_summary("a3", "t", "quiet", NULL, false, POD_TIER_SILENT);
    pro_app_summary("a3", "t", "restored", NULL, true, POD_TIER_SILENT);
    CHECK(BEEPS == 0 && U.model.unread_count == 0);
    render();
    CHECK(banner() == NULL);
    // A restore that claims to notify still does not (the cable never sends that; the app does not trust it).
    pro_app_summary("a3", "t", "restored", NULL, true, POD_TIER_ALERT);
    CHECK(BEEPS == 0 && U.model.unread_count == 0);
    // An agent the roster does not hold: nothing.
    pro_app_summary("zz", "t", "ghost", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 0 && U.model.unread_count == 0);
    // Awake on that agent's own screen, presence never quiets a need (#5494, Ken's rule #5489): one beep, no toast, the
    // entry read at once as it shows in place. Dark on it: news, the glass lights, and it beeps (past the coalescing).
    notif_setup();
    now = 40000;
    pod_ui_focus(&U, "a3", now);
    CHECK(top() == POD_V_AGENT || top() == POD_V_RECAP);
    pro_app_summary("a3", "t", "Looked at.", NULL, false, POD_TIER_ALERT);
    render();
    CHECK(BEEPS == 1 && banner() == NULL && U.model.unread_count == 0);   // its recap is on screen: a beep, read at once
    now += POD_BEEP_COALESCE_MS + 1000;
    pro_app_sleep(PRO_SLEEP_BUTTON);
    CHECK(pro_app_asleep());
    pro_app_summary("a3", "t", "In the dark.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 2 && U.model.unread_count == 1 && !pro_app_asleep());
    // The rest screen makes no sound (#5465, #5553): 10 min unchanged, the clock shows by itself and nothing beeps. An
    // alert then still beeps (#5494) and ends the rest screen.
    notif_setup();
    now = 40000;
    changed_now();
    now += POD_REST_AFTER_MS;
    pro_app_glass_tick();
    CHECK(!pro_app_asleep() && pod_ui_resting(&U) && BEEPS == 0);
    pro_app_summary("a1", "t", "Done.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 1 && !pod_ui_resting(&U));
    // A question for the agent on screen beeps once; the same one told again (re-sent after a relink) does not, past the
    // coalescing too; another agent's question still beeps.
    notif_setup();
    now = 40000;
    pod_ui_focus(&U, "a3", now);
    pro_app_question("a3", "r9", "Ship it?", false);
    CHECK(BEEPS == 1);
    now += POD_BEEP_COALESCE_MS + 1000;
    pro_app_question("a3", "r9", "Ship it?", false);
    CHECK(BEEPS == 1);
    now += POD_BEEP_COALESCE_MS + 1000;
    pro_app_question("a1", "r10", "Merge it?", false);
    CHECK(BEEPS == 2);
}


// The tiers: alert = entry + toast + beep + wake; list = entry only; silent = nothing. One beep per 30 s; one entry per agent.
static void notify_tiers(void) {
    notif_room();   // a1's room, now = 5300
    pro_app_summary("a3", "t", "Listed.", NULL, false, POD_TIER_LIST);
    render();
    CHECK(BEEPS == 0 && U.model.unread_count == 1 && banner() == NULL && !U.ban_on);
    pro_app_summary("a2", "t", "Silent.", NULL, false, POD_TIER_SILENT);
    CHECK(BEEPS == 0 && U.model.unread_count == 1 && !pod_model_unread_find(&U.model, "a2"));
    // A newer entry of the same agent replaces the older one.
    pro_app_summary("a3", "t", "Listed again.", NULL, false, POD_TIER_LIST);
    CHECK(U.model.unread_count == 1 && !strcmp(U.model.unread[0].text, "Listed again."));
    // An asleep device receiving a list entry stays asleep; an alert wakes it.
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_app_summary("a2", "t", "Dark list.", NULL, false, POD_TIER_LIST);
    CHECK(pro_app_asleep() && BEEPS == 0 && U.model.unread_count == 2);
    pro_app_summary("a2", "t", "Dark alert.", NULL, false, POD_TIER_ALERT);
    CHECK(!pro_app_asleep() && BEEPS == 1 && U.model.unread_count == 2);
    // Alerts 10 s apart beep once; 31 s after the beep, again. A coalesced alert still wakes and toasts.
    now += 10000;
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_app_summary("a3", "t", "Second.", NULL, false, POD_TIER_ALERT);
    render();
    CHECK(BEEPS == 1 && !pro_app_asleep() && banner() && !strcmp(banner()->id, "a3"));
    now += 21000;   // 31 s after the first beep
    pro_app_summary("a2", "t", "Third.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 2);
}

// A question is an alert; a failed turn files a failed entry as an alert.
static void notify_question_and_error(void) {
    notif_room();   // a1's room, now = 5300
    pro_app_question("a3", "r1", "Which branch?", false);
    render();
    CHECK(BEEPS == 1 && banner() && !strcmp(banner()->id, "a3") && pod_model_unread_find(&U.model, "a3"));
    now += 10000;
    pro_app_question("a2", "r1", "Which file?", false);
    CHECK(BEEPS == 1);   // coalesced
    pro_app_question_close("a3", "r1");
    pro_app_question_close("a2", "r1");
    CHECK(U.model.unread_count == 0);   // answered: its entry goes
    // Asleep: the question wakes the glass.
    pro_app_sleep(PRO_SLEEP_BUTTON);
    now += 40000;
    pro_app_question("a3", "r1", "Again?", false);
    CHECK(!pro_app_asleep() && BEEPS == 2);
    // Its own room: a beep (#5494: presence never quiets a need), nothing filed, as it shows in place.
    pro_app_question_close("a3", "r1");
    notif_setup();
    pod_ui_focus(&U, "a3", now);
    pro_app_question("a3", "r1", "Here?", false);
    CHECK(BEEPS == 1 && U.model.unread_count == 0);
    // turn.error: a failed entry, an alert.
    notif_room();
    pro_app_turn("a3", "error", "Build broke", 0);
    render();
    const pod_unread_t *e = pod_model_unread_find(&U.model, "a3");
    CHECK(BEEPS == 1 && e && e->kind == POD_UNREAD_FAILED && !strcmp(e->text, "Build broke") && banner());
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

// A question told again (`tier: "list"`) while the glass is dark: filed as an open question, yet dark and silent.
static void question_list_tier_is_quiet(void) {
    notif_room();
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_app_question("a3", "r1", "Which branch?", true);
    render();
    const pod_unread_t *e = pod_model_unread_find(&U.model, "a3");
    CHECK(pro_app_question_open("a3") && agent("a3")->state == POD_ASKING && e && e->ask);
    CHECK(BEEPS == 0 && pro_app_asleep() && !U.ban_on);
    CHECK(!strcmp(pro_app_voice_block_reason("a3"), "Answer its question first."));
    pro_app_question("a2", "r1", "Which file?", false);   // a new one is still an alert
    CHECK(BEEPS == 1 && !pro_app_asleep());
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
    static const pro_library_row_t lib[1] = {{"far", "Stylist", "codex", "Box", "idle", 5}};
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
    CHECK(pro_app_voice_block_reason("a1") == NULL);
    CHECK(pro_app_voice_block_reason("a2") == pod_host_see_it("codex"));
    CHECK(!strcmp(pro_app_voice_block_reason("a2"), "See it in ChatGPT"));
    CHECK(!strcmp(pro_app_voice_block_reason("a3"), "See it in Terminal"));   // before "Choose an agent pane."
    pro_app_question("a2", "r1", "Which?", false);
    CHECK(!strcmp(pro_app_voice_block_reason("a2"), "See it in ChatGPT"));
    CHECK(pro_app_voice_block_reason(NULL) == NULL);   // a start with no agent: the daemon routes it
    now += 1000;
    pro_app_tick();
    static const pro_library_row_t lib[1] = {{"far", "Stylist", "codex", "Box", "idle", 5}};
    pro_app_library(lib, 1, 0, 1);
    CHECK(agent("far") && pro_app_voice_block_reason("far") == NULL);   // no `agent` row: voice as today
    pro_app_link(false, NULL);
    CHECK(!strcmp(pro_app_voice_block_reason("a2"), "Not connected"));
    CHECK(LOCK_DEPTH == 0);
}

// A tap on an agent without voice never reaches the recorder and says "See it in <App>" for 2 s; other refusals keep 3 s.
static void see_it_notice_lasts_two_seconds(void) {
    setup();
    no_voice_rows();
    render();
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 1);
    CHECK(top() == POD_V_RECAP && !strcmp(cur(), "a2"));   // done, with a recap: a tap there talks too
    tap(POD_A_TALK, 0);
    CHECK(R.begins == 0 && !V.open && !pod_ui_talking(&U));
    CHECK(U.notice_on && !strcmp(U.notice, "See it in ChatGPT"));
    const int32_t left = (int32_t)(U.notice_until - now);
    CHECK(left > 0 && left <= 2000);
    now = U.notice_until - 1; render();
    CHECK(U.notice_on);
    now = U.notice_until; render();
    CHECK(!U.notice_on);
    setup();
    no_voice_rows();
    render();
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 0);
    CHECK(top() == POD_V_AGENT && !strcmp(cur(), "a1"));
    pro_app_question("a1", "r1", "Which?", false);
    render();
    tap_stale_talk();
    CHECK(R.begins == 0 && !strcmp(U.notice, "Answer its question first."));
    CHECK((int32_t)(U.notice_until - now) > 2000);
    pro_app_question_close("a1", "r1");
    render();
    tap(POD_A_TALK, 0);
    CHECK(R.begins == 1);   // all caps: it records as before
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

// pro_cable's first-screen hint reaches the model under the one lock and redraws; the same hint again costs no redraw.
static void link_hint_reaches_the_model(void) {
    setup();
    pro_app_link(false, NULL);
    (void)pro_app_test_take_dirty();
    pro_app_link_hint(POD_HINT_OPEN_APP);
    CHECK(LOCK_DEPTH == 0 && U.model.hint == POD_HINT_OPEN_APP && pro_app_test_take_dirty());
    pro_app_link_hint(POD_HINT_OPEN_APP);
    CHECK(LOCK_DEPTH == 0 && !pro_app_test_take_dirty());
    pro_app_link_hint(POD_HINT_NO_COMPUTER);
    CHECK(LOCK_DEPTH == 0 && U.model.hint == POD_HINT_NO_COMPUTER && pro_app_test_take_dirty());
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

// ---- the Apps screen, fed through the wire entries as the daemon feeds them ----------------------------------------
static const cable_app_t APP_ROWS[3] = {{"harness", "Harness", 3, 0, 1}, {"codex", "ChatGPT", 2, 0, 1}, {"vscode", "VS Code", 1, 0, 0}};
// setup()'s three agents, and with `ring` ChatGPT's two threads a5 and a6 (voice and approval withheld: caps "sf").
static void feed_agents(bool ring, bool machine_view, bool tab_open) {
    static const pro_agent_row_t rows[5] = {
        {.id = "a1", .name = "Alpha", .engine = "claude", .machine = "mac"}, {.id = "a2", .name = "Bravo", .engine = "codex", .machine = "mac"},
        {.id = "a3", .name = "Charlie", .engine = "claude", .machine = "mac"},
        {.id = "a5", .name = "Thread one", .engine = "codex", .machine = "mac", .host = "codex", .caps_off = POD_CAP_V | POD_CAP_A},
        {.id = "a6", .name = "Thread two", .engine = "codex", .machine = "mac", .host = "codex", .caps_off = POD_CAP_V | POD_CAP_A}};
    pro_app_agents(rows, ring ? 5 : 3, machine_view, tab_open);
}
static bool text_in(const char *t, uint32_t rgb) {
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, t)) return S.runs[i].fg == ht_rgb(rgb);
    return false;
}
static int frame_tab(void) { return U.nav.stack[U.nav.depth - 1].tab; }
// setup() with apps.switch and the app list, Harness shown; a swipe from the Harness card to ChatGPT's card, then picked.
static void pick_codex(void) {
    setup();
    pro_app_apps_switch(true);
    pro_app_apps(APP_ROWS, 3, "harness");
    render();
    swipe_next();
    tap(POD_A_PICK_APP, 1);
    CHECK(R.picks == 1 && !strcmp(R.pick_app, "codex") && U.nav.depth == 1 && !strcmp(U.landing, "codex"));
}

static void apps_click_through(void) {
    setup();
    pro_app_apps_switch(true);
    pro_app_apps(APP_ROWS, 3, "harness");
    render();
    // level 1: the Harness card, no pill
    CHECK(hit(POD_A_HOME_TABS, 0) && !strcmp(hit(POD_A_HOME_TABS, 0)->id, "harness") && !hit(POD_A_HOME_APPS, 0) && !text_in("Tabs", PH_INK));
    swipe_next();
    CHECK(U.nav.depth == 1 && !U.nav.home_tabs && U.nav.stack[0].scroll == POD_HOME_APP0 && hit(POD_A_PICK_APP, 1));
    swipe_next();
    CHECK(U.nav.depth == 1 && !strcmp(U.nav.home_app, "vscode") && hit(POD_A_PICK_APP, 2));
    swipe_prev();
    CHECK(U.nav.depth == 1 && !strcmp(U.nav.home_app, "codex") && hit(POD_A_PICK_APP, 1));
    tap(POD_A_PICK_APP, 1);
    CHECK(R.picks == 1 && !strcmp(R.pick_app, "codex") && R.opens == 0 && U.nav.depth == 1);
    // The daemon's answer: the Mac shows ChatGPT, then its agents. The landing sends no agent.open: the pick turned the ring.
    pro_app_apps(APP_ROWS, 3, "codex");
    feed_agents(true, false, true);
    render();
    CHECK(U.nav.depth == 3 && !strcmp(cur(), "a5") && frame_tab() == POD_TAB_APP && R.opens == 0 && R.picks == 1);
    swipe_next();
    CHECK(!strcmp(cur(), "a6") && frame_tab() == POD_TAB_APP && R.opens == 1 && !strcmp(R.open_id, "a6") && R.picks == 0);
    swipe_next();
    CHECK(!strcmp(cur(), "a5") && R.picks == 0);
    drag(360, 700, 360, 560, 8);   // the same gesture from every app returns to Live
    CHECK(U.nav.depth == 1 && !U.nav.home_tabs && U.nav.stack[0].scroll == POD_HOME_WORKING && R.picks == 0);
    U.model.selected = 1;   // the window's tab is Frontend (a swarms feed saying so would follow it into the tab)
    render();
    tap(POD_A_SCROLL, POD_HOME_HARNESS - POD_HOME_WORKING);
    CHECK(U.nav.stack[0].scroll == POD_HOME_HARNESS);
    tap(POD_A_HOME_TABS, 0);   // the Harness card: level 2, on the selected tab
    CHECK(U.nav.home_tabs && U.nav.stack[0].scroll == 1 && R.picks == 0);
    render();
    CHECK(hit(POD_A_HOME_APPS, 0) && text_in("Tabs", PH_INK) && text_in("Apps", PH_MUTED));
    tap(POD_A_HOME_APPS, 0);
    CHECK(!U.nav.home_tabs && U.nav.stack[0].scroll == POD_HOME_HARNESS && R.picks == 0);
    // The agents first (Harness still shown), the apps frame second: the room opens on the apps frame.
    pick_codex();
    feed_agents(true, false, true);
    CHECK(U.nav.depth == 1 && !strcmp(U.landing, "codex"));
    pro_app_apps(APP_ROWS, 3, "codex");
    CHECK(U.nav.depth == 3 && !strcmp(cur(), "a5") && frame_tab() == POD_TAB_APP && !U.landing[0]);
    CHECK(LOCK_DEPTH == 0);
}

// No window (no tab, the machine view): Home is the app cards, Harness's among them, and no pill.
static void apps_without_a_window(void) {
    setup();
    static cable_swarm_members_t none;
    pro_app_swarms(NULL, 0, &none, "", NULL, 0);
    feed_agents(false, true, false);
    pro_app_apps_switch(true);
    pro_app_apps(APP_ROWS, 3, "harness");
    render();
    CHECK(!U.model.has_window && U.nav.stack[0].scroll == POD_HOME_WORKING);   // a1 works: Home stays on that card
    tap(POD_A_SCROLL, POD_HOME_APP0 - POD_HOME_WORKING);
    CHECK(U.nav.depth == 1 && U.nav.stack[0].scroll == POD_HOME_APP0 && hit(POD_A_PICK_APP, 0));
    CHECK(!hit(POD_A_HOME_TABS, 0) && !hit(POD_A_HOME_APPS, 0) && !text_in("Tabs", PH_INK) && !text_in("Tabs", PH_MUTED));
    CHECK(LOCK_DEPTH == 0);
}

// The view is set before the roster's nav sync: a window that shuts (tab_open alone said it was open) turns Home to the app
// cards on that agents.end, with no apps frame after it.
static void window_shut_lists_apps_at_once(void) {
    setup();
    static cable_swarm_members_t none;
    pro_app_swarms(NULL, 0, &none, "", NULL, 0);
    pro_app_turn("a1", "done", "", -1);   // nobody works: the list is Home's only page
    feed_agents(false, false, true);
    pro_app_apps_switch(true);
    pro_app_apps(APP_ROWS, 3, "harness");
    render();
    if (U.nav.stack[0].scroll == POD_HOME_WORKING) tap(POD_A_SCROLL, POD_HOME_HARNESS - POD_HOME_WORKING);
    CHECK(U.model.has_window && U.nav.depth == 1 && U.nav.stack[0].scroll == POD_HOME_HARNESS);   // level 1 with the window
    feed_agents(false, false, false);
    CHECK(!U.model.has_window && U.nav.depth == 1 && U.nav.stack[0].scroll == POD_HOME_APP0 && !strcmp(U.nav.home_app, "harness"));
    CHECK(LOCK_DEPTH == 0);
}

// Harness alone is no other app: the frame is the one an apps-less daemon draws.
static void no_other_app_no_pill(void) {
    setup();
    pro_app_apps_switch(true);
    render();
    const int runs = S.count, hits = U.frame.hit_count;
    static pod_hit_t before[32];
    memcpy(before, U.frame.hits, sizeof before);
    pro_app_apps(APP_ROWS, 1, "harness");
    render();
    CHECK(!hit(POD_A_HOME_TABS, 0) && !hit(POD_A_HOME_APPS, 0));
    CHECK(S.count == runs && U.frame.hit_count == hits && !memcmp(before, U.frame.hits, (size_t)hits * sizeof before[0]));
}

// A ChatGPT thread's room: a tap there never reaches the recorder and says where to see it.
static void no_voice_room_says_where(void) {
    pick_codex();
    pro_app_apps(APP_ROWS, 3, "codex");
    feed_agents(true, false, true);
    render();
    CHECK(U.nav.depth == 3 && !strcmp(cur(), "a5"));
    tap_talk();
    CHECK(R.begins == 0 && !V.open && U.notice_on && !strcmp(U.notice, "See it in ChatGPT"));
}

// The link moving to another computer forgets the last one's apps through the glue: a pick waiting there ends, and the new
// computer showing an app of the same id opens nothing.
static void another_computer_ends_the_landing(void) {
    pick_codex();
    pro_app_link(true, "box");
    CHECK(U.model.app_count == 0 && !U.landing[0]);
    pro_app_apps(APP_ROWS, 3, "codex");
    feed_agents(true, false, true);
    CHECK(U.nav.depth == 1 && R.opens == 0);
    CHECK(LOCK_DEPTH == 0);
}

// The wait is timed on the clock of the feed that brings the ring: agents 5 s after the pick open nothing, with no redraw
// between (the glass dark) to move the clock.
static void ring_after_the_wait_opens_nothing(void) {
    pick_codex();
    pro_app_apps(APP_ROWS, 3, "codex");
    now += POD_LANDING_MS;
    feed_agents(true, false, true);
    CHECK(U.nav.depth == 1 && !U.landing[0] && LOCK_DEPTH == 0);
}

// A question's entry goes when the question ends: its close or a link drop. A new turn, a finished turn, a summary or a
// sweep leaves the open question asking with its one entry, and its toast and beep do not come again.
static void notify_question_entry_ends_with_question(void) {
    notif_room();
    pro_app_question("a3", "r1", "Which branch?", false);
    render();
    CHECK(BEEPS == 1 && banner() && U.model.unread_count == 1);
    now += 60000;   // the toast is gone and the beep is past its coalescing
    render();
    CHECK(!banner());
    pro_app_turn("a3", "started", "Working", 0);
    pro_app_turn("a3", "done", "", 0);
    pro_app_turn("a3", "started", "Working", 0);
    pro_app_summary("a3", "t", "Done.", NULL, false, POD_TIER_SILENT);
    pro_library_row_t lib[1] = {{"a3", "Charlie", "claude", "mac", "idle", 5}};
    pro_app_library(lib, 1, 0, 1);
    render();
    const pod_unread_t *e = pod_model_unread_find(&U.model, "a3");
    CHECK(BEEPS == 1 && !banner() && U.model.unread_count == 1 && e && e->ask && !strcmp(e->text, "Which branch?"));
    CHECK(pro_app_question_open("a3") && !strcmp(pod_model_asks(&U.model, agent("a3")), "Which branch?"));
    pro_app_question_close("a3", "r1");
    CHECK(!pod_model_unread_find(&U.model, "a3") && !pod_model_asks(&U.model, agent("a3")));
    pro_app_question("a3", "r2", "Again?", false);
    CHECK(pod_model_unread_find(&U.model, "a3"));
    pro_app_link(false, NULL);
    CHECK(!pod_model_unread_find(&U.model, "a3") && !pod_model_asks(&U.model, agent("a3")));
    pro_app_link(true, "mac");
    CHECK(!pod_model_unread_find(&U.model, "a3"));
}

// The host gives an open notice card back as a held drawer row after its agent's turn events, for older firmware that
// dropped the question there (cableSession.ts reholdNotice). The kept question is listed once, by its words, with no
// second beep or toast, and its close still ends it.
static void notify_question_kept_under_held_row(void) {
    notif_room();
    pro_app_question("a3", "n-card1", "Ship it?", false);
    render();
    CHECK(BEEPS == 1 && banner());
    now += 60000;   // the toast is gone and the beep is past its coalescing
    render();
    pro_app_turn("a3", "started", "Working", 0);
    pro_notif_row_t held[] = {{"a3", "Charlie", "Ship it?", ""}};
    pro_app_notif_replace(held, 1);
    render();
    CHECK(BEEPS == 1 && !banner() && pod_notice_count(&U.model) == 1 && !strcmp(pod_model_asks(&U.model, agent("a3")), "Ship it?"));
    pro_app_question_close("a3", "n-card1");
    CHECK(!pro_app_question_open("a3") && !pod_model_asks(&U.model, agent("a3")));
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

static void notify_tap_opens_and_swipe_dismisses(void) {
    notif_room();
    // A tap on the toast opens Notices, which lists the entry.
    now = 6000;
    pro_app_summary("a3", "t", "Shipped the thing. Tests pass.", NULL, false, POD_TIER_ALERT);
    render();
    const pod_hit_t *b = banner();
    CHECK(b);
    int cx = b->x + b->w / 2, cy = b->y + b->h / 2;
    pod_out_t o = tap_at(cx, cy);
    expect(o, POD_FX_NONE, NULL);
    CHECK(top() == POD_V_INBOX && banner() == NULL && U.model.unread_count == 1);
    // A swipe up dismisses; the entry stays unread and nothing opens.
    notif_room();
    now = 7000;
    pro_app_summary("a3", "t", "Again.", NULL, false, POD_TIER_ALERT);
    render();
    b = banner();
    CHECK(b);
    cx = b->x + b->w / 2; cy = b->y + b->h / 2;
    bool c;
    CHECK(contact(true, cx, cy, &c).fx == POD_FX_NONE);
    contact(true, cx, cy - 30, &c); contact(true, cx, cy - 60, &c);
    pod_out_t up = contact(false, cx, cy - 60, &c);
    render();
    CHECK(up.fx == POD_FX_NONE && banner() == NULL && U.model.unread_count == 1 && top() == POD_V_AGENT);
    // A drag down or sideways on the toast is neither a tap nor a dismissal.
    now = 8000;
    pro_app_summary("a2", "t", "Third.", NULL, false, POD_TIER_ALERT);
    render();
    b = banner();
    cx = b->x + b->w / 2; cy = b->y + b->h / 2;
    contact(true, cx, cy, &c); contact(true, cx, cy + 60, &c);
    up = contact(false, cx, cy + 60, &c);
    render();
    CHECK(up.fx == POD_FX_NONE && banner() != NULL && top() == POD_V_AGENT);
}

static void notify_never_over_talk(void) {
    notif_room();
    expect(tap(POD_A_TALK, 0), POD_FX_VOICE_BEGIN, "a1");
    CHECK(pod_ui_talking(&U));
    now = 6000;
    pro_app_summary("a3", "t", "Done while talking.", NULL, false, POD_TIER_ALERT);
    render();
    CHECK(banner() == NULL && U.model.unread_count == 1);   // in the Inbox; no toast over a recording
    now = 7000; render();
    CHECK(banner() == NULL);
    // The talk ends within the 5 s: the toast does not pop up late.
    pod_ui_talk_over(&U, now);
    now = 8000; render();
    CHECK(banner() == NULL);
    // No cable: no toast. The drop closed the room (Home has none, the entry waits in Notices) and ended the toast, so a
    // room opened while unlinked has none, nor does the link back show it there.
    notif_room();
    now = 6000;
    pro_app_summary("a3", "t", "x", NULL, false, POD_TIER_ALERT);
    pro_app_link(false, NULL);
    render();
    CHECK(banner() == NULL && top() == POD_V_TABS && U.model.unread_count == 1);
    pod_ui_focus(&U, "a1", now);
    render();
    CHECK(top() == POD_V_AGENT && banner() == NULL);
    pro_app_link(true, "mac");
    render();
    CHECK(top() == POD_V_AGENT && banner() == NULL && U.model.unread_count == 1);
}

// A tap on the Notices row of an agent (the rows are told apart by the id their hit carries).
static pod_out_t tap_notif(const char *id) {
    for (int i = 0; i < U.frame.hit_count; i++) {
        const pod_hit_t *h = &U.frame.hits[i];
        if (h->action == POD_A_OPEN_NOTIF && !strcmp(h->id, id)) return tap_at(h->x + h->w / 2, h->y + h->h / 2);
    }
    CHECK(!"no such notice row");
    return (pod_out_t){0};
}
static void notify_replace_seen_and_read(void) {
    notif_setup();
    pro_notif_row_t rows[] = {{"a1", "Alpha", "Renamed the module.", "tok_a1"}, {"a2", "Bravo", "Fixed the parser.", ""}, {"nobody", "Ghost", "Gone.", "tok_g"}};
    pro_app_notif_replace(rows, 3);
    render();
    CHECK(BEEPS == 0 && banner() == NULL && U.model.unread_count == 3);   // the whole list; no beep, no toast
    pro_notif_row_t one[] = {{"a2", "Bravo", "Fixed the parser.", "tok_a2"}};
    pro_app_notif_replace(one, 1);                                                                 // replaces, not adds
    CHECK(U.model.unread_count == 1 && !strcmp(U.model.unread[0].token, "tok_a2"));
    pro_app_notif_replace(rows, 3);
    pro_app_notif_seen("a2", NULL);                                                                // read on the window
    CHECK(U.model.unread_count == 2 && READS == 0);
    pro_app_notif_seen("a1", "other");                                                             // another occurrence of a1
    CHECK(U.model.unread_count == 2);
    pro_app_notif_seen("a1", "tok_a1");
    CHECK(U.model.unread_count == 1);
    pro_app_notif_replace(rows, 3);
    // Notices: Home's card before the first tab opens it; a row opens the agent. A recap on screen reads its entry and sends
    // notif.read with the token; a working agent's room has no recap to show, so its entry waits.
    pod_nav_act(&U.nav, &U.model, POD_A_SCROLL, POD_HOME_NOTICES, now);
    render();
    expect(tap(POD_A_INBOX, 0), POD_FX_NONE, NULL);
    CHECK(top() == POD_V_INBOX);
    const pod_hit_t *r = hit(POD_A_OPEN_NOTIF, 0);
    CHECK(r && r->y >= 96 && r->y < 628);
    pod_out_t o = tap_notif("a1");
    expect(o, POD_FX_AGENT_OPEN, "a1");
    CHECK(READS == 0 && U.model.unread_count == 3 && top() == POD_V_AGENT);                       // a1 works: its entry waits
    expect(tap(POD_A_BACK, 0), POD_FX_NONE, NULL);
    CHECK(top() == POD_V_INBOX);
    expect(tap_notif("a2"), POD_FX_AGENT_OPEN, "a2");                                              // done, with a recap: read; no token, nothing to report
    CHECK(READS == 0 && U.model.unread_count == 2 && top() == POD_V_RECAP);
    expect(tap(POD_A_BACK, 0), POD_FX_NONE, NULL);
    expect(tap_notif("nobody"), POD_FX_NONE, NULL);                                                // not on the roster: read, nothing to open
    CHECK(READS == 1 && !strcmp(READ_TOKEN, "tok_g") && U.model.unread_count == 1 && top() == POD_V_INBOX);
    // And the host focusing an agent whose recap shows reads its entry too.
    pro_app_notif_replace(rows, 3);
    pro_app_focus("a2");
    CHECK(U.model.unread_count == 2 || U.pending_focus[0] == 0);
}

// ---- the software update screen ----------------------------------------------------------------------------------
static void ota_end(void) { fw_update_ui_failed(); }   // the screen goes; the notice it leaves is checked where it matters

static void ota_screen_and_touch(void) {
    setup();
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 0);
    CHECK(top() == POD_V_AGENT && U.nav.depth == 3);
    render();
    const int depth = U.nav.depth;
    fw_update_ui_begin("0.1.2", "0.1.3");
    CHECK(pod_ui_updating(&U) && pod_ui_take_changed(&U));
    render();
    CHECK(S.count > 0 && S.count <= HT_RUNS);   // the update's own screen
    int runs0 = S.count;
    // Every touch is ignored: the bottom, the middle, the back corner, a swipe. Nothing moves, nothing is sent.
    memset(&R, 0, sizeof R);
    bool changed = false;
    static const int pts[][2] = {{360, 640}, {360, 360}, {30, 27}};
    for (unsigned i = 0; i < 3; i++) {
        pod_out_t d = contact(true, pts[i][0], pts[i][1], &changed);
        CHECK(d.fx == POD_FX_NONE && !changed);
        pod_out_t u = contact(false, pts[i][0], pts[i][1], &changed);
        CHECK(u.fx == POD_FX_NONE && !changed);
    }
    contact(true, 600, 360, &changed); contact(true, 100, 365, &changed); contact(false, 100, 365, &changed);
    CHECK(R.opens == 0 && R.begins == 0 && R.end_abort == 0 && top() == POD_V_AGENT && U.nav.depth == depth && !changed);
    // Progress redraws the same screen (the bar's fill moves; the run count does not shrink) and the button does not go home.
    fw_update_ui_pct(42);
    CHECK(pod_ui_take_changed(&U));
    render();
    CHECK(S.count >= runs0 && S.count <= HT_RUNS && U.ota_pct == 42);   // the fill moves
    pro_app_button_press();
    CHECK(U.nav.depth == depth && pod_ui_updating(&U) && LOCK_DEPTH == 0);
    fw_update_ui_restarting("0.1.3");
    render();
    CHECK(U.ota_restarting && U.ota_pct == 100 && S.count > 0 && S.count <= HT_RUNS);
    // The failed path ends it: the stack comes back as it was.
    ota_end();
    render();
    CHECK(!pod_ui_updating(&U) && U.nav.depth == depth && top() == POD_V_AGENT);
}

static void voice_refused_while_updating(void) {
    setup();
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 0);
    CHECK(pro_app_voice_block_reason("a1") == NULL);
    const int tx = 360, ty = 400;
    fw_update_ui_begin("0.1.2", "0.1.3");
    CHECK(!strcmp(pro_app_voice_block_reason("a1"), "Updating"));
    // A tap where it would record, and the side button: no recording starts and none is left open.
    memset(&R, 0, sizeof R);
    bool changed;
    contact(true, tx, ty, &changed); contact(false, tx, ty, &changed);
    pro_app_button_press();
    CHECK(R.begins == 0 && !V.open && !pod_ui_talking(&U) && top() == POD_V_AGENT);
    // A start that was already on its way (Pod returned the effect before the update began) is refused at the gate.
    ota_end();
    CHECK(pro_app_voice_block_reason("a1") == NULL);
    render();
    expect(tap(POD_A_TALK, 0), POD_FX_VOICE_BEGIN, "a1");   // and the gate opens again afterwards
}

// The offer's gate: refuses while a voice start or recording is open; otherwise holds voice off WITHOUT a screen, and a
// refusal that left nothing in flight releases it with no screen and no notice.
static void update_gate(void) {
    setup();
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 0);
    render();
    V.open = true;
    CHECK(!pro_app_begin_update_gate() && !pod_ui_updating(&U));
    V.open = false; V.pending = true;
    CHECK(!pro_app_begin_update_gate());
    V.pending = false;
    CHECK(pro_app_voice_block_reason("a1") == NULL);               // a refused gate holds nothing
    CHECK(pro_app_begin_update_gate() && LOCK_DEPTH == 0);
    CHECK(!pod_ui_updating(&U) && !strcmp(pro_app_voice_block_reason("a1"), "Updating"));
    pro_app_end_update_gate();                                     // the offer was refused before accept
    CHECK(pro_app_voice_block_reason("a1") == NULL && !pod_ui_updating(&U) && !U.notice_on && LOCK_DEPTH == 0);
    render();
    CHECK(!U.notice_on);
    // The race: the gate lands inside a start that already passed its own check. The start is cancelled, not recorded.
    memset(&R, 0, sizeof R);
    GATE_IN_BEGIN = true;
    (void)tap_talk();
    GATE_IN_BEGIN = false;
    CHECK(R.begins == 1 && R.end_abort == 1 && !V.open && !pod_ui_talking(&U));
    fw_update_ui_failed();                                         // an accepted transfer that failed also lets go
    CHECK(pro_app_voice_block_reason("a1") == NULL);
}

static void ota_failed_returns(void) {
    setup();
    tap(POD_A_ENTER_TAB, 0);
    render();
    const int depth = U.nav.depth;
    now = 20000;
    fw_update_ui_begin("0.1.2", "0.1.3");
    fw_update_ui_pct(10);
    now = 21000;
    fw_update_ui_failed();
    CHECK(!pod_ui_updating(&U) && U.nav.depth == depth && top() == POD_V_AGENT);
    CHECK(pod_ui_take_changed(&U));
    render();
    CHECK(U.notice_on);
    CHECK(!strcmp(U.notice, "Update failed \xc2\xb7 trying again later") && U.notice_bad);   // the red pill
    now = 23900; render();
    CHECK(U.notice_on);
    now = 24100; render();
    CHECK(!U.notice_on);
}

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

static void ota_notifications_quiet(void) {
    notif_room();
    const int depth = U.nav.depth;
    fw_update_ui_begin("0.1.2", "0.1.3");
    now += 100;
    pro_app_summary("a3", "t", "Shipped the thing.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 0 && U.model.unread_count == 1 && !U.ban_on);   // in Notices, no beep, no toast
    render();
    CHECK(banner() == NULL && !U.frame.banner);
    pro_app_summary("a2", "t", "Another.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 0 && U.model.unread_count == 2);
    ota_end();
    CHECK(U.nav.depth == depth);
    now += 100; render();
    CHECK(banner() == NULL);   // Notices has them; the toast never came
    // Back to normal afterwards.
    pro_app_summary("a2", "t", "After.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 1 && U.ban_on);
}

// #4851: the first boot of a new image is silent until the image is confirmed (the first beep after one hung the chip);
// the entry and the toast still come. Confirmed, or an ordinary boot, it beeps as before.
static void notify_silent_until_confirmed(void) {
    notif_room();
    UNCONFIRMED = true;
    pro_app_summary("a3", "t", "Shipped the thing.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 0 && U.model.unread_count == 1);
    render();
    CHECK(banner() && !strcmp(banner()->id, "a3"));
    UNCONFIRMED = false;
    notif_room();
    pro_app_summary("a3", "t", "Shipped the thing.", NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 1 && U.model.unread_count == 1);
}

static void updated_notice(void) {
    setup();
    WAS_UPDATED = false;
    pro_app_note_update();
    CHECK(!U.notice_on);
    // First boot of an update, the cable not up yet: nothing to see on "Connecting", the notice waits for the link.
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

// The Pets tap to talk runs on the touch path: the lift begins the recording (no render, no tick), so the begin and
// the end or abort share the touch task; a later contact's cancel leaves the recording open.
static void console_agent_for_talk(void) {
    setup();
    render();
    tap(POD_A_ENTER_TAB, 0);
    CHECK(top() == POD_V_AGENT && !pod_ui_talking(&U));
}
static void console_tap_talks_on_the_touch_path(void) {
    console_agent_for_talk();
    bool c;
    contact(true, 360, 400, &c);
    for (int i = 0; i < 60; i++) contact(true, 360, 400, &c);   // a long still press: nothing until the lift
    CHECK(R.begins == 0 && !V.open && top() == POD_V_AGENT);
    contact(false, 360, 400, &c);                                // the lift talks, with no pro_app_tick and no render between
    CHECK(R.begins == 1 && V.open && !strcmp(V.agent, "a1") && pod_ui_talking(&U) && LOCK_DEPTH == 0);
    render();                                                    // the Talk frame, whose full-screen hit is topmost
    contact(true, 20, 20, &c);                                  // a new tap anywhere (here over the bar) sends
    contact(false, 20, 20, &c);
    CHECK(R.end_send == 1 && V.waiting);
    // A drag is not a tap: it never starts it.
    console_agent_for_talk();
    contact(true, 360, 400, &c);
    contact(true, 360, 480, &c);
    contact(false, 360, 480, &c);
    pro_app_tick();
    CHECK(R.begins == 0 && !V.open && top() == POD_V_AGENT);
}
// A contact cancel never ends a hands-free recording; the side button / tap end it.
static void console_cancel_keeps_the_recording(void) {
    console_agent_for_talk();
    CHECK(tap_talk().fx == POD_FX_VOICE_BEGIN && V.open);
    memset(&R, 0, sizeof R);
    bool c;
    contact(true, 360, 400, &c);
    pro_app_touch_cancel();   // a second finger, an untrusted sample, the glass turning or sleep
    CHECK(R.end_abort == 0 && R.end_send == 0 && V.open && pod_ui_talking(&U) && LOCK_DEPTH == 0);
    // The finger task's own rule: an untrusted sample mid-contact.
    console_agent_for_talk();
    CHECK(tap_talk().fx == POD_FX_VOICE_BEGIN && V.open);
    memset(&R, 0, sizeof R);
    contact(true, 360, 400, &c);
    pro_touch_feed(&TCH, PRO_TOUCH_BAD, 360, 400);
    CHECK(R.end_abort == 0 && V.open && pod_ui_talking(&U));
}
// Tap to talk is the agent screens' own: a long still press on Home never asks the recorder, and its lift
// walks into the tab as a tap does.
static void console_tile_long_press_is_a_tap(void) {
    setup();
    render();
    const pod_hit_t *tile = NULL;
    for (int i = 0; i < U.frame.hit_count; i++) if (U.frame.hits[i].action == POD_A_ENTER_TAB) { tile = &U.frame.hits[i]; break; }
    CHECK(tile);
    const int x = tile->x + tile->w / 2, y = tile->y + tile->h / 2;
    bool c;
    contact(true, x, y, &c);
    for (int i = 0; i < 60; i++) contact(true, x, y, &c);
    CHECK(R.begins == 0 && !V.open && top() == POD_V_TABS && !pod_ui_talking(&U) && !U.notice_on);
    contact(false, x, y, &c);
    CHECK(top() == POD_V_AGENT && R.begins == 0 && !pod_ui_talking(&U));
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
// Home, linked, nothing beeped yet, and a welcome that named needs and needsText.
static void needs_setup(void) {
    notif_setup();
    memset(&NT, 0, sizeof NT);
    pro_app_needs_on(true, true);
    CHECK(LOCK_DEPTH == 0);
}
static const char *asks_of(const char *agent) { return pod_model_asks(&U.model, pod_model_find(&U.model, agent)); }

// A ringing row beeps once and wakes the glass; mute keeps the wake; rings within the coalescing beep once.
static void rows_ring_beep_wake(void) {
    needs_setup();
    ht_need_t c1 = need_row("c1", "a1", HT_NEED_CARD, HT_NEED_VOICE, false, true);
    ht_need_t c2 = need_row("c2", "a3", HT_NEED_CARD, HT_NEED_VOICE, false, true);
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_app_needs(&c1, 1);
    CHECK(LOCK_DEPTH == 0 && BEEPS == 1 && !pro_app_asleep() && !pod_ui_card_up(&U));
    now += 1000;
    pro_app_needs((ht_need_t[]){c2, c1}, 2);
    CHECK(BEEPS == 1);   // coalesced
    // The same rows without a ring: no beep, no wake.
    c1.ring = c2.ring = false;
    pro_app_sleep(PRO_SLEEP_BUTTON);
    now += POD_BEEP_COALESCE_MS;
    pro_app_needs((ht_need_t[]){c2, c1}, 2);
    CHECK(BEEPS == 1 && pro_app_asleep());
    // Muted: the wake, no beep.
    MUTED = true;
    c1.ring = true;
    pro_app_needs((ht_need_t[]){c2, c1}, 2);
    CHECK(BEEPS == 1 && !pro_app_asleep());
}

// The drop forgets the rows and closes the card. The link back's resync sends the rows that stood before the greeting
// with no ring and no take (cli/src/cable/needs.ts): no beep, no wake, no card, also at the tick. A row new since the
// greeting rings and takes.
static void rows_resent_after_relink_are_quiet(void) {
    needs_setup();
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, true);
    pro_app_needs(&c1, 1);
    CHECK(BEEPS == 1 && pod_ui_card_up(&U));
    pro_app_link(false, NULL);
    CHECK(!pod_ui_card_up(&U) && U.model.needs.count == 0);
    pro_app_link(true, "mac");
    pro_app_needs_on(true, true);
    now += POD_BEEP_COALESCE_MS;
    pro_app_sleep(PRO_SLEEP_BUTTON);
    c1.ring = c1.take = false;
    pro_app_needs(&c1, 1);
    pro_app_tick();
    CHECK(LOCK_DEPTH == 0 && BEEPS == 1 && pro_app_asleep() && !pod_ui_card_up(&U) && U.model.needs.count == 1);
    ht_need_t c2 = need_row("c2", "a3", HT_NEED_CARD, HT_NEED_VOICE, true, true);
    pro_app_needs((ht_need_t[]){c2, c1}, 2);
    CHECK(BEEPS == 2 && !pro_app_asleep() && !pod_ui_card_up(&U));
    render();
    CHECK(hit(POD_A_NEED, 0) && !strcmp(hit(POD_A_NEED, 0)->id, "c2"));
}

// The computer unlocked (#5553): the daemon's `wake` lights a dark glass with no beep, to the rest screen or the card
// that is up, counted as an unlock and as a rest screen shown; a lit glass, on the rest screen too, stays as it is and
// counts nothing. Unlocked, it never goes dark on its own.
static void unlock_wakes_quietly(void) {
    needs_setup();
    field_measures_t m;
    pro_app_host_sleep();
    pro_app_host_wake();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && !pro_app_asleep() && pod_ui_resting(&U) && BEEPS == 0);
    CHECK(m.wakes_unlock == 1 && m.wakes_touch == 0 && m.wakes_alert == 0 && m.rests == 1);
    pro_app_host_wake();   // lit, on the rest screen: no count
    pro_app_field_measures(&m);
    CHECK(pod_ui_resting(&U) && m.wakes_unlock == 1 && m.rests == 1 && BEEPS == 0);
    pro_app_button_press();   // a press ends the rest screen
    CHECK(!pod_ui_resting(&U));
    pro_app_host_wake();   // lit, no rest screen: no count
    pro_app_field_measures(&m);
    CHECK(!pro_app_asleep() && !pod_ui_resting(&U) && m.wakes_unlock == 1);
    now += 3600000;   // an hour untouched: lit
    pro_app_glass_tick();
    CHECK(!pro_app_asleep());
    // A card up when the glass went dark: the unlock lights it to the card, not the rest screen.
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    pro_app_needs(&c1, 1);
    CHECK(pod_ui_card_up(&U));
    pro_app_host_sleep();
    pro_app_host_wake();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && !pro_app_asleep() && pod_ui_card_up(&U) && !pod_ui_resting(&U) && BEEPS == 0);
    CHECK(m.wakes_unlock == 2);
}

// A touch that lights the glass while the unlock's quiet wake waits for the lock: the touch's wake stands, with no rest
// screen over it and no unlock counted.
static void touch_wakes(void) { pro_app_wake(PRO_WAKE_TOUCH); }
static void touch_wins_over_a_quiet_wake(void) {
    needs_setup();
    field_measures_t m;
    pro_app_host_sleep();
    BEFORE_TAKE = touch_wakes;
    pro_app_host_wake();
    CHECK(BEFORE_TAKE == NULL);   // the quiet wake took the lock, after the touch
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && !pro_app_asleep() && !pod_ui_resting(&U) && BEEPS == 0);
    CHECK(m.wakes_touch == 1 && m.wakes_unlock == 0 && m.rests == 0);
}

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

// Diego's glass rule (#5553): lit with nothing new for 10 min, the glass shows the rest screen (the clock), with no beep,
// counted once; unlocked, it never goes dark on its own.
static void rest_after_ten_minutes_unchanged(void) {
    notif_setup();
    field_measures_t m;
    changed_now();
    const uint32_t start = now;
    now = start + POD_REST_AFTER_MS - 1;
    pro_app_glass_tick();
    CHECK(!pod_ui_resting(&U));
    (void)pro_app_test_take_dirty();
    now = start + POD_REST_AFTER_MS;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && pod_ui_resting(&U) && !pro_app_asleep() && BEEPS == 0 && m.rests == 1);
    CHECK(pro_app_test_take_dirty());
    now += 24u * 3600000u;   // a day on, untouched: lit, on the rest screen, counted once
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(!pro_app_asleep() && pod_ui_resting(&U) && m.rests == 1 && m.sleeps_locked == 0);
}

// What counts as a change (#5553, Diego's rule, named in pro_app.c's noticed()): a new Needs you row, a card taking the
// screen, an alert, a turn starting or ending, a touch, the button. Each starts the 10 minutes again and ends a rest
// screen that is up. An activity line, a step or a verb ticking inside a running turn is none.
static ht_need_t ROW;
static int ROW_N;
static void card_setup(void) {   // a row in Notices that may take the screen later; it waits on nobody, so the clock shows over it
    needs_setup();
    ROW = need_row("c1", "a2", HT_NEED_CARD, 0, false, false);
    pro_app_needs(&ROW, 1);
}
static void turn_setup(void) {   // a1 in a running turn
    notif_setup();
    pro_app_turn("a1", "started", "", 0);
}
static void change_row(void) {   // a new row, which neither rings nor takes the screen; it waits on the person
    ht_need_t r = need_row("", "a2", HT_NEED_CARD, HT_NEED_VOICE, false, false);
    snprintf(r.id, sizeof r.id, "n%d", ++ROW_N);
    pro_app_needs(&r, 1);
    CHECK(BEEPS == 0);
}
static void change_card(void) {   // the row in Notices takes the screen, with no ring; then its row goes, which is no change
    ROW.take = true;
    pro_app_needs(&ROW, 1);
    CHECK(pod_ui_card_up(&U) && BEEPS == 0);
    pro_app_needs(NULL, 0);
    CHECK(!pod_ui_card_up(&U));
}
static void change_alert(void) {   // a question, filed as an alert (needs off)
    pro_app_question("a3", "r1", "Ship it?", false);
    CHECK(BEEPS == 1);
}
static void change_turn_start(void) { pro_app_turn("a3", "started", "", 0); }
static void change_turn_end(void) { pro_app_turn("a1", "done", "", 0); }
static void change_touch(void) {   // a contact the glass cancels: a touch, which taps nothing
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, 360, 400);
    pro_touch_feed(&TCH, PRO_TOUCH_BAD, 360, 400);
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    CHECK(!pod_ui_talking(&U) && !pod_ui_card_up(&U));
}
static void change_button(void) { pro_app_button_press(); }
static void turn_ticks(void) {   // a1's turn ticks along: none of these is a change
    pro_app_turn("a1", "activity", "Reading the parser", 300);
    pro_app_turn("a1", "step", "Read \xc2\xb7 parser.c", -1);
    pro_app_turn("a1", "verb", "Thinking", -1);
    pro_app_turn("a1", "started", "Working", -1);   // the turn's heartbeat, not a new turn
}
// waits: a Needs you waits after the change, so the rest due shows its card in the clock's place (Diego, 2026-12-17).
static const struct { const char *name; void (*setup)(void), (*change)(void); bool waits; } CHANGES[] = {
    {"row", needs_setup, change_row, true}, {"card", card_setup, change_card, false}, {"alert", notif_setup, change_alert, false},
    {"turn start", notif_setup, change_turn_start, false}, {"turn end", turn_setup, change_turn_end, false},
    {"touch", notif_setup, change_touch, false}, {"button", notif_setup, change_button, false},
};
static void each_change_starts_the_ten_minutes_again(void) {
    for (unsigned i = 0; i < sizeof CHANGES / sizeof CHANGES[0]; i++) {
        CHANGES[i].setup();
        changed_now();
        const uint32_t start = now;
        now = start + 9 * 60000;
        CHANGES[i].change();
        const uint32_t changed = now;
        now = start + POD_REST_AFTER_MS;
        pro_app_glass_tick();
        if (pod_ui_resting(&U)) fprintf(stderr, "%s: no change\n", CHANGES[i].name);
        CHECK(!pod_ui_resting(&U) && !pod_ui_card_up(&U) && !pro_app_asleep());
        now = changed + POD_REST_AFTER_MS;
        pro_app_glass_tick();
        if (CHANGES[i].change == change_button) {   // the shortcut opened Live, which stays visible while work runs
            CHECK(!pod_ui_resting(&U) && top() == POD_V_TABS && U.nav.stack[0].scroll == POD_HOME_WORKING);
            continue;
        }
        if (pod_ui_resting(&U) == CHANGES[i].waits) fprintf(stderr, "%s: the wrong rest\n", CHANGES[i].name);
        CHECK(LOCK_DEPTH == 0 && pod_ui_resting(&U) != CHANGES[i].waits && pod_ui_card_up(&U) == CHANGES[i].waits);
        CHECK(!pro_app_asleep());
    }
    // The ticks of a running turn change nothing: the clock shows 10 min after the turn started.
    turn_setup();
    changed_now();
    const uint32_t start = now;
    now = start + 9 * 60000;
    turn_ticks();
    now = start + POD_REST_AFTER_MS;
    pro_app_glass_tick();
    CHECK(LOCK_DEPTH == 0 && pod_ui_resting(&U));
}
static void each_change_ends_the_rest_screen(void) {
    for (unsigned i = 0; i < sizeof CHANGES / sizeof CHANGES[0]; i++) {
        CHANGES[i].setup();
        changed_now();
        now += POD_REST_AFTER_MS;
        pro_app_glass_tick();
        CHECK(pod_ui_resting(&U));
        now += 1000;
        CHANGES[i].change();
        if (pod_ui_resting(&U)) fprintf(stderr, "%s: the clock stays\n", CHANGES[i].name);
        CHECK(LOCK_DEPTH == 0 && !pod_ui_resting(&U));
        // What shows: a row that waits on the person has its card in the clock's place (Diego, 2026-12-17), the newest.
        if (pod_ui_card_up(&U) != CHANGES[i].waits) fprintf(stderr, "%s: the wrong screen\n", CHANGES[i].name);
        CHECK(pod_ui_card_up(&U) == CHANGES[i].waits);
        char newest[8];
        snprintf(newest, sizeof newest, "n%d", ROW_N);
        CHECK(!CHANGES[i].waits || !strcmp(ht_needs_page(&U.model.needs)->id, newest));
    }
    turn_setup();
    changed_now();
    now += POD_REST_AFTER_MS;
    pro_app_glass_tick();
    turn_ticks();
    CHECK(LOCK_DEPTH == 0 && pod_ui_resting(&U));
}

// A Needs you card that is up stays over the clock (#5553): it still waits on the person, however long it is up.
static void card_stays_over_the_clock(void) {
    needs_setup();
    field_measures_t m;
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    pro_app_needs(&c1, 1);
    CHECK(pod_ui_card_up(&U));
    const uint32_t start = now;
    now = start + POD_REST_AFTER_MS;
    pro_app_glass_tick();
    now = start + 3 * POD_REST_AFTER_MS;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !pod_ui_resting(&U) && !pro_app_asleep() && m.rests == 0);
}

// The button pressed on the clock is the tap on it (#5553, test_ph_glue's rest_tap_shows_the_waiting_card): a Needs you
// card that waits shows, never hidden behind the clock, and the press does nothing more (the card stays up, its hold
// keeps the glass lit). None waiting: the screen under the clock. The rest itself shows a card that waits in the clock's
// place (rest_due_shows_the_waiting_card), and so does a row held there that comes to wait on the person
// (row_that_comes_to_wait_replaces_the_clock): one waits under the clock only while a touch under 2 s old holds it back.
static void rest_on(void) {
    changed_now();
    now += POD_REST_AFTER_MS;
    pro_app_glass_tick();
    CHECK(pod_ui_resting(&U) && !pro_app_asleep());
}
static void button_on_the_clock_shows_the_waiting_card(void) {
    needs_setup();
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, 0, false, false);   // in Notices: it never took the screen
    pro_app_needs(&c1, 1);
    rest_on();
    U.touched = true;
    U.last_touch_ms = now;
    c1.act = HT_NEED_VOICE;
    pro_app_needs(&c1, 1);
    CHECK(!pod_ui_card_up(&U) && pod_ui_resting(&U));
    pro_app_button_press();
    pro_app_button_hold();
    CHECK(LOCK_DEPTH == 0 && !pod_ui_resting(&U) && !pro_app_asleep() && pod_ui_card_up(&U));
    CHECK(!strcmp(ht_needs_page(&U.model.needs)->id, "c1"));
    pro_app_button_press();   // the person asked for it: the next press sets it aside at once
    CHECK(LOCK_DEPTH == 0 && !pod_ui_card_up(&U));
    // None waiting: the room under the clock, as it was.
    notif_room();
    const int depth = U.nav.depth;
    rest_on();
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && !pod_ui_resting(&U) && !pro_app_asleep() && !pod_ui_card_up(&U));
    CHECK(U.nav.depth == depth && top() == POD_V_AGENT && !strcmp(U.nav.stack[U.nav.depth - 1].agent, "a1"));
}

// An alert or a card taking the screen ends the rest screen under the lock that brings it (#5553), at its frame or at
// the tick that lets a held card take the screen: a touch that takes the lock the moment it is free never lands on a
// clock still flagged over the card or the alert.
static bool RESTING_AFTER;
static void note_resting(void) { RESTING_AFTER = pod_ui_resting(&U); }
static void alert_ends_the_rest_screen_under_its_lock(void) {
    int ended = 0;
    // A card that takes the screen at its frame.
    card_setup();
    rest_on();
    ROW.take = true;
    AFTER_GIVE = note_resting;
    pro_app_needs(&ROW, 1);
    CHECK(AFTER_GIVE == NULL && LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !pod_ui_resting(&U));
    if (RESTING_AFTER) fprintf(stderr, "card: the clock outlived its lock\n");
    else ended++;
    // An alert.
    notif_setup();
    rest_on();
    AFTER_GIVE = note_resting;
    pro_app_question("a3", "r1", "Ship it?", false);
    CHECK(AFTER_GIVE == NULL && LOCK_DEPTH == 0 && BEEPS == 1 && !pod_ui_resting(&U));
    if (RESTING_AFTER) fprintf(stderr, "alert: the clock outlived its lock\n");
    else ended++;
    // A card held back by a touch under 2 s old, which takes the screen at the tick that clears it.
    card_setup();
    rest_on();
    U.touched = true;
    U.last_touch_ms = now;
    ROW.take = true;
    pro_app_needs(&ROW, 1);
    CHECK(!pod_ui_card_up(&U) && pod_ui_resting(&U));
    now += HT_NEEDS_QUIET_MS;
    AFTER_GIVE = note_resting;
    pro_app_tick();
    CHECK(AFTER_GIVE == NULL && LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !pod_ui_resting(&U));
    if (RESTING_AFTER) fprintf(stderr, "held card: the clock outlived its lock\n");
    else ended++;
    CHECK(ended == 3);
}

// Diego's rule (2026-12-17, #5553): a Needs you that waits is always shown, over the rest screen too. The rest due with
// a card set aside (the button, the swipe up from the bottom) or one that never took the screen: the first waiting card
// comes up in the clock's place by itself, as a row that takes the screen (its first 0.7 s take no press), drawn at once
// and its whole text asked at the render task's next pass; no rest screen is counted.
static void card_aside_c1(void) {   // c1 took the screen by itself, then the button set it aside once its 0.7 s were over
    needs_setup();
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    pro_app_needs(&c1, 1);
    CHECK(pod_ui_card_up(&U));
    now += HT_NEEDS_DEAD_MS;
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && !pod_ui_card_up(&U) && U.model.needs.row[0].state == HT_NEED_ASIDE);
}
static const char *page(void) { const ht_need_t *p = ht_needs_page(&U.model.needs); return p ? p->id : ""; }
static void rest_due_shows_the_waiting_card(void) {
    field_measures_t m;
    card_aside_c1();
    const uint32_t aside = now;   // the press is a change: the 10 min count from it
    now = aside + POD_REST_AFTER_MS - 1;
    pro_app_glass_tick();
    CHECK(!pod_ui_card_up(&U) && !pod_ui_resting(&U));
    (void)pro_app_test_take_dirty();
    pro_app_tick();
    const int asked = NT.n;
    now = aside + POD_REST_AFTER_MS;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !pod_ui_resting(&U) && !strcmp(page(), "c1"));
    CHECK(!pro_app_asleep() && BEEPS == 0 && m.rests == 0 && pro_app_test_take_dirty());
    pro_app_tick();   // the render task's next pass, which the redraw wakes
    CHECK(LOCK_DEPTH == 0 && asked < 8 && NT.n == asked + 1 && !strcmp(NT.id[asked], "c1"));
    const uint32_t came = now;
    now = came + HT_NEEDS_DEAD_MS - 1;
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U));
    now = came + HT_NEEDS_DEAD_MS;
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && !pod_ui_card_up(&U));
    // One that never took the screen, in Notices, comes the same way.
    needs_setup();
    ht_need_t c2 = need_row("c2", "a3", HT_NEED_CARD, HT_NEED_VOICE, false, false);
    pro_app_needs(&c2, 1);
    changed_now();
    now += POD_REST_AFTER_MS;
    pro_app_glass_tick();
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !pod_ui_resting(&U) && !strcmp(page(), "c2"));
}

// The swipe up from the bottom sets the card aside and shows the screen under it; 10 min with nothing new, the card
// comes back, never the clock.
static void swipe_aside_then_rest_shows_the_card(void) {
    needs_setup();
    const int depth = U.nav.depth;
    const pod_view_t view = top();
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    pro_app_needs(&c1, 1);
    render();
    CHECK(pod_ui_card_up(&U));
    now += HT_NEEDS_DEAD_MS;
    drag(205, 650, 205, 520, 4);
    CHECK(LOCK_DEPTH == 0 && !pod_ui_card_up(&U) && U.nav.depth == depth && top() == view && !pod_ui_resting(&U));
    const uint32_t lifted = now;
    now = lifted + POD_REST_AFTER_MS - 1;
    pro_app_glass_tick();
    CHECK(!pod_ui_card_up(&U) && !pod_ui_resting(&U));
    now = lifted + POD_REST_AFTER_MS;
    pro_app_glass_tick();
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !pod_ui_resting(&U) && !strcmp(page(), "c1") && !pro_app_asleep());
}

// Locked and dark with a card set aside: the unlock lights the glass onto that card, not the clock, counted as an unlock
// and no rest screen, with no beep; nobody asked for it, so its first 0.7 s take no press. A touch under 2 s old holds it
// back, as it holds a row that takes the screen: the clock, and the card at the tick that clears it.
static void unlock_lights_onto_the_waiting_card(void) {
    field_measures_t m;
    card_aside_c1();
    now += HT_NEEDS_QUIET_MS;   // the computer locks later than the press's quiet
    pro_app_host_sleep();
    CHECK(pro_app_asleep());
    pro_app_host_wake();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && !pro_app_asleep() && pod_ui_card_up(&U) && !pod_ui_resting(&U) && !strcmp(page(), "c1"));
    CHECK(m.wakes_unlock == 1 && m.rests == 0 && BEEPS == 0);
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U));
    now += HT_NEEDS_DEAD_MS;
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && !pod_ui_card_up(&U));
    change_touch();
    const uint32_t touched = now;
    pro_app_host_sleep();
    pro_app_host_wake();
    CHECK(LOCK_DEPTH == 0 && !pro_app_asleep() && pod_ui_resting(&U) && !pod_ui_card_up(&U));
    now = touched + HT_NEEDS_QUIET_MS - 1;
    pro_app_tick();
    CHECK(LOCK_DEPTH == 0 && pod_ui_resting(&U) && !pod_ui_card_up(&U));
    now = touched + HT_NEEDS_QUIET_MS;
    pro_app_tick();
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !pod_ui_resting(&U) && !strcmp(page(), "c1") && !pro_app_asleep());
}

// Nothing waiting on the person, a row that waits on nobody included: the clock, as before, counted once.
static void rest_due_with_nothing_waiting_shows_the_clock(void) {
    field_measures_t m;
    needs_setup();
    ht_need_t told = need_row("c6", "a2", HT_NEED_CARD, 0, false, false);
    pro_app_needs(&told, 1);
    rest_on();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && pod_ui_resting(&U) && !pod_ui_card_up(&U) && m.rests == 1);
}

// Diego's rule (2026-12-17, #5553): a row held under the clock that comes to wait on the person (the daemon gives it a
// button: no new row, so no change by itself) replaces the clock as a row that takes the screen does: at its frame or,
// held back by a touch under 2 s old, at the tick that clears it; by itself (its first 0.7 s take no press), with no
// beep. The clock up when the computer locked: the dark glass stays dark, and the unlock lights it onto the card.
static void row_that_comes_to_wait_replaces_the_clock(void) {
    needs_setup();
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, 0, false, false);   // waits on nobody: the clock shows over it
    pro_app_needs(&c1, 1);
    rest_on();
    (void)pro_app_test_take_dirty();
    c1.act = HT_NEED_VOICE;
    pro_app_needs(&c1, 1);
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !pod_ui_resting(&U) && !strcmp(page(), "c1"));
    CHECK(!pro_app_asleep() && BEEPS == 0 && pro_app_test_take_dirty());
    const uint32_t came = now;
    now = came + HT_NEEDS_DEAD_MS - 1;
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U));
    now = came + HT_NEEDS_DEAD_MS;
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && !pod_ui_card_up(&U));
    // A touch, then the computer locked and unlocked onto the clock within 2 s: held back, the clock stays until the tick
    // that clears the quiet.
    needs_setup();
    c1.act = 0;
    pro_app_needs(&c1, 1);
    change_touch();
    const uint32_t touched = now;
    pro_app_host_sleep();
    pro_app_host_wake();
    CHECK(LOCK_DEPTH == 0 && pod_ui_resting(&U) && !pro_app_asleep());
    c1.act = HT_NEED_VOICE;
    pro_app_needs(&c1, 1);
    CHECK(LOCK_DEPTH == 0 && pod_ui_resting(&U) && !pod_ui_card_up(&U));
    now = touched + HT_NEEDS_QUIET_MS - 1;
    pro_app_tick();
    CHECK(LOCK_DEPTH == 0 && pod_ui_resting(&U) && !pod_ui_card_up(&U));
    now = touched + HT_NEEDS_QUIET_MS;
    pro_app_tick();
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !pod_ui_resting(&U) && !strcmp(page(), "c1") && !pro_app_asleep());
    // Dark with the clock: nothing lights it but the unlock.
    needs_setup();
    c1.act = 0;
    pro_app_needs(&c1, 1);
    rest_on();
    pro_app_host_sleep();
    c1.act = HT_NEED_VOICE;
    pro_app_needs(&c1, 1);
    pro_app_tick();
    CHECK(LOCK_DEPTH == 0 && pro_app_asleep() && !pod_ui_card_up(&U) && BEEPS == 0);
    pro_app_host_wake();
    CHECK(LOCK_DEPTH == 0 && !pro_app_asleep() && pod_ui_card_up(&U) && !pod_ui_resting(&U) && !strcmp(page(), "c1"));
}

// Diego's rule (2026-12-17, #5553): a new row that waits on the person replaces the clock at its frame, one that does
// not take the screen too (every row a resync sends again after a daemon restart, a replug or another computer): the
// change the new row is, or its ring, ends the clock only after the take has put its card in the clock's place. By
// itself (its first 0.7 s take no press), with no beep; one that rings beeps as a ring does.
static void new_row_replaces_the_clock(void) {
    for (int ring = 0; ring < 2; ring++) {
        needs_setup();
        rest_on();
        (void)pro_app_test_take_dirty();
        ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, false, ring);
        pro_app_needs(&c1, 1);
        if (!pod_ui_card_up(&U)) fprintf(stderr, "ring %d: no card\n", ring);
        CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !pod_ui_resting(&U) && !strcmp(page(), "c1"));
        CHECK(!pro_app_asleep() && BEEPS == ring && pro_app_test_take_dirty());
        const uint32_t came = now;
        now = came + HT_NEEDS_DEAD_MS - 1;
        pro_app_button_press();
        CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U));
        now = came + HT_NEEDS_DEAD_MS;
        pro_app_button_press();
        CHECK(LOCK_DEPTH == 0 && !pod_ui_card_up(&U));
    }
}

// The glass going dark ends the clock (#5553) and marks the scene stale: the wake that lights it again draws the screen
// under the clock at once, never the clock's last frame until its next tick.
static void dark_ends_the_clock_with_a_fresh_frame(void) {
    notif_setup();
    rest_on();
    (void)pro_app_test_take_dirty();
    CHECK(pro_app_sleep(PRO_SLEEP_BUTTON));
    CHECK(LOCK_DEPTH == 0 && !pod_ui_resting(&U) && pro_app_test_take_dirty());
}

// Lit while the computer stays locked (#5553): a touch, the button or an alert lights the dark glass, and with no touch
// for POD_LOCKED_AWAKE_MS it goes dark again, counted as locked; a touch meanwhile starts the minute again. Unlocked, or
// once the session ended, it never goes dark on its own.
static void locked_glass_goes_dark_again(void) {
    notif_setup();
    field_measures_t m;
    pro_app_host_sleep();
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, 360, 400);   // the touch that lights it, swallowed
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    CHECK(!pro_app_asleep());
    uint32_t lit = now;
    now = lit + POD_LOCKED_AWAKE_MS - 1;
    pro_app_glass_tick();
    CHECK(!pro_app_asleep());
    now = lit + POD_LOCKED_AWAKE_MS;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && pro_app_asleep() && BEEPS == 0 && m.sleeps_locked == 1 && m.sleeps_lock == 1);
    // The button lights it; a touch 30 s on starts the minute again.
    pro_app_button_press();
    CHECK(!pro_app_asleep());
    now += 30000;
    change_touch();
    lit = now;
    now = lit + POD_LOCKED_AWAKE_MS - 1;
    pro_app_glass_tick();
    CHECK(!pro_app_asleep());
    now = lit + POD_LOCKED_AWAKE_MS;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(pro_app_asleep() && m.sleeps_locked == 2);
    // An alert lights it, and the minute counts from the alert.
    pro_app_question("a3", "r1", "Ship it?", false);
    CHECK(!pro_app_asleep() && BEEPS == 1);
    lit = now;
    now = lit + POD_LOCKED_AWAKE_MS - 1;
    pro_app_glass_tick();
    CHECK(!pro_app_asleep());
    now = lit + POD_LOCKED_AWAKE_MS;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(pro_app_asleep() && m.sleeps_locked == 3);
    // Unlocked: lit, and never dark on its own.
    pro_app_host_wake();
    now += 3600000;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(!pro_app_asleep() && m.sleeps_locked == 3);
    // The session ends while locked: the Pro forgets the lock, and a touch lights the glass for good.
    pro_app_host_sleep();
    pro_app_link(false, NULL);
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, 360, 400);
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    now += 3600000;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && !pro_app_asleep() && m.sleeps_locked == 3);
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

// An alert on a glass already lit while locked starts the minute again (#5553), as one that lights it does: its banner
// gets its minute to be seen.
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

// A recording keeps the glass lit through the computer's lock (#5553): dark with the mic on, the next tap would be
// swallowed as the wake tap. The `sleep` counts as deferred and the lock stands: the glass goes dark a minute after the
// voice ends. A Talk still opening its recording (the computer locks between the lift that puts Talk up and the
// recorder's start) is the same.
static void lock_waits_for_the_recording(void) {
    field_measures_t m;
    to_talk();   // a1's Talk, recording
    CHECK(V.open && pod_ui_talking(&U));
    pro_app_host_sleep();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && !pro_app_asleep() && pod_ui_talking(&U) && m.sleeps_lock == 0 && m.sleeps_deferred == 1);
    for (int i = 0; i < 3; i++) {   // recording past the minute: its ticks keep the glass lit
        now += 30000;
        pro_app_tick();
        pro_app_glass_tick();
        CHECK(!pro_app_asleep());
    }
    const uint32_t ended = now;
    V.open = V.pending = V.waiting = false;   // the voice closes by itself (the cap's send answered, say)
    pro_app_tick();                           // and Talk with it
    CHECK(!pod_ui_talking(&U));
    now = ended + POD_LOCKED_AWAKE_MS - 1;
    pro_app_glass_tick();
    CHECK(!pro_app_asleep());
    now = ended + POD_LOCKED_AWAKE_MS;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && pro_app_asleep() && m.sleeps_locked == 1 && m.sleeps_lock == 0 && m.sleeps_deferred == 1);
}
static void lock_waits_for_a_recording_opening(void) {
    field_measures_t m;
    setup();
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 0);
    bool c;
    contact(true, 360, 400, &c);
    AFTER_GIVE = pro_app_host_sleep;                   // the computer locks the moment the lift's lock is free
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 360, 400);   // the lift that puts Talk up, straight to the finger task
    pro_app_field_measures(&m);
    CHECK(AFTER_GIVE == NULL && LOCK_DEPTH == 0 && V.open && pod_ui_talking(&U) && !pro_app_asleep());
    CHECK(m.sleeps_lock == 0 && m.sleeps_deferred == 1);
}

// The locked minute decides under the lock: a touch that takes the lock first keeps the glass lit. And a wake starts the
// minute under the lock that lights the glass: a tick that runs the moment it is free never darkens the glass just lit
// by the touch of before it went dark.
static void touch_keeps_it_lit(void) { change_touch(); }
static void touch_wins_over_the_locked_minute(void) {
    notif_setup();
    pro_app_host_sleep();
    pro_touch_feed(&TCH, PRO_TOUCH_ONE, 360, 400);
    pro_touch_feed(&TCH, PRO_TOUCH_NONE, 0, 0);
    now += POD_LOCKED_AWAKE_MS;   // the minute is due
    BEFORE_TAKE = touch_keeps_it_lit;
    pro_app_glass_tick();
    CHECK(BEFORE_TAKE == NULL && LOCK_DEPTH == 0 && !pro_app_asleep());
    // Dark two minutes, then a touch: the tick right after its wake keeps it lit.
    pro_app_host_sleep();
    now += 2 * POD_LOCKED_AWAKE_MS;
    AFTER_GIVE = pro_app_glass_tick;
    pro_app_wake(PRO_WAKE_TOUCH);
    CHECK(AFTER_GIVE == NULL && LOCK_DEPTH == 0 && !pro_app_asleep());
}

// A row that may take the screen takes it and lights a dark glass, at its frame or, held back, at the tick that clears it.
static void take_wakes_asleep(void) {
    needs_setup();
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_app_needs(&c1, 1);
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !pro_app_asleep() && BEEPS == 0);
    // A touch under 2 s old holds the next one back; the glass sleeps meanwhile and the tick still takes it.
    needs_setup();
    U.touched = true;
    U.last_touch_ms = now;
    const uint32_t touched = now;
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_app_needs(&c1, 1);
    CHECK(!pod_ui_card_up(&U) && pro_app_asleep());
    now = touched + HT_NEEDS_QUIET_MS - 1;
    pro_app_tick();
    CHECK(!pod_ui_card_up(&U) && pro_app_asleep());
    now = touched + HT_NEEDS_QUIET_MS;
    pro_app_tick();
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !pro_app_asleep() && pro_app_test_take_dirty());
}

// The page's whole text and the next card's are asked after the unlock; one retry a second later, the glass asleep or not.
static void text_asks_sent(void) {
    needs_setup();
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    ht_need_t c2 = need_row("c2", "a3", HT_NEED_CARD, HT_NEED_VOICE, false, false);
    pro_app_needs((ht_need_t[]){c1, c2}, 2);
    CHECK(pod_ui_card_up(&U) && NT.n == 2 && !strcmp(NT.id[0], "c1") && !strcmp(NT.id[1], "c2"));
    pro_app_needs_text("c1", "The whole text.");
    pro_app_sleep(PRO_SLEEP_BUTTON);
    now += HT_NEEDS_TEXT_RETRY_MS - 1;
    pro_app_tick();
    CHECK(NT.n == 2);
    now += 1;
    pro_app_tick();
    CHECK(NT.n == 3 && !strcmp(NT.id[2], "c2"));   // the landed one is not asked again
    now += 5000;
    pro_app_tick();
    CHECK(NT.n == 3);
}

// A row's line and a whole text are cleaned as the round cleans them: whitespace collapsed, ends trimmed.
static void text_cleaned(void) {
    needs_setup();
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    snprintf(c1.text, sizeof c1.text, "  Ship\n\n it\t now?  ");
    pro_app_needs(&c1, 1);
    CHECK(!strcmp(U.model.needs.row[0].text, "Ship it now?"));
    pro_app_needs_text("c1", "The\n whole   text.\n");
    const ht_need_text_t *t = &U.model.texts.slot[0];   // the page's slot
    CHECK(t->held && !strcmp(t->id, "c1") && !strcmp(t->text, "The whole text."));
}

// Q1: with needs on, a pane question's frame is the stored question alone: the face asks with its words at once, its
// row's line once the row lands, and the row is what rings. Without needs, today's alert.
static void pane_question_quiet(void) {
    notif_room();
    memset(&NT, 0, sizeof NT);
    pro_app_needs_on(true, true);
    pro_app_question("a3", "r1", "Which branch?", false);
    render();
    CHECK(LOCK_DEPTH == 0 && BEEPS == 0 && !banner() && !pod_model_unread_find(&U.model, "a3") && U.model.unread_count == 0);
    CHECK(asks_of("a3") && !strcmp(asks_of("a3"), "Which branch?"));
    ht_need_t p = need_row("p1", "a3", HT_NEED_PANE, 0, false, true);
    snprintf(p.text, sizeof p.text, "Pick a branch");
    pro_app_needs(&p, 1);
    CHECK(asks_of("a3") && !strcmp(asks_of("a3"), "Pick a branch") && BEEPS == 1);
    notif_room();
    pro_app_question("a3", "r1", "Which branch?", false);
    render();
    CHECK(BEEPS == 1 && banner() && pod_model_unread_find(&U.model, "a3"));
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
    CHECK(pro_app_voice_block_reason("a1") == NULL);
    ht_need_t c1 = need_row("c1", "a1", HT_NEED_CARD, HT_NEED_VOICE, false, false);
    pro_app_needs(&c1, 1);
    CHECK(pro_app_voice_block_reason("a1") == NULL);
    ht_need_t w1 = need_row("w1", "a1", HT_NEED_WAIT, 0, false, false);
    pro_app_needs(&w1, 1);
    CHECK(pro_app_voice_block_reason("a1") && !strcmp(pro_app_voice_block_reason("a1"), "Answer its question first."));
    pro_app_needs(NULL, 0);
    CHECK(pro_app_voice_block_reason("a1") == NULL);
    pro_app_question("a1", "r1", "Which?", false);
    CHECK(pro_app_voice_block_reason("a1") && !strcmp(pro_app_voice_block_reason("a1"), "Answer its question first."));
    pro_app_question_close("a1", "r1");
    CHECK(pro_app_voice_block_reason("a1") == NULL);
    pro_library_row_t lib[1] = {{"a2", "Bravo", "codex", "mac", "question", 5}};
    pro_app_library(lib, 1, 0, 1);
    CHECK(pro_app_voice_block_reason("a2") == NULL);
}

// A needs text cut by the daemon ends in "…", and the card shows it so: not the recap's " +" (#5498).
static void needs_text_keeps_its_ellipsis(void) {
    needs_setup();
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    snprintf(c1.text, sizeof c1.text, "%s", "Waiting \xc2\xb7 Send the logs? \xc2\xb7 Suggest: Ask the user to export logs now, then d\xe2\x80\xa6");
    pro_app_needs(&c1, 1);
    CHECK(!strcmp(U.model.needs.row[0].text + strlen(U.model.needs.row[0].text) - 4, "d\xe2\x80\xa6"));
    pro_app_needs_text("c1", "Waiting \xc2\xb7 Send the logs? \xc2\xb7 Suggest: Ask the user to export logs now, then drop them\xe2\x80\xa6");
    bool landed = false;
    for (size_t i = 0; i < sizeof U.model.texts.slot / sizeof U.model.texts.slot[0]; i++) {
        const ht_need_text_t *s = &U.model.texts.slot[i];
        if (!s->held || strcmp(s->id, "c1")) continue;
        landed = true;
        CHECK(!strcmp(s->text + strlen(s->text) - 4, "m\xe2\x80\xa6") && !strstr(s->text, " +"));
    }
    CHECK(landed);
}

// The card's letter scrolls with a vertical drag; a drag that starts on Reply, Clarify or ✕ fires nothing and scrolls
// nothing; a tap on the letter opens the agent, and one on Reply still begins (#5498, the PM's term).
static void card_drag_never_fires_a_button(void) {
    needs_setup();
    IG.supported = true;
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true, false);
    pro_app_needs(&c1, 1);
    static char whole[900];
    whole[0] = 0;
    for (int i = 0; i < 30; i++) snprintf(whole + strlen(whole), sizeof whole - strlen(whole), "Line %02d of the long notice. ", i);
    pro_app_needs_text("c1", whole);
    now += 1000;   // past the 0.7 s a card that came by itself takes no touch
    render();
    CHECK(pod_ui_card_up(&U) && U.model.needs_lines > 9);
    memset(&R, 0, sizeof R);
    memset(&CL, 0, sizeof CL);
    IG.n = 0;
    // From the buttons' upper part (above the bottom zone's y 620) and from ✕: nothing fires, nothing scrolls.
    drag(515, 612, 515, 412, 8);   // up from Reply
    drag(205, 612, 205, 412, 8);   // up from Clarify
    drag(654, 52, 654, 252, 8);    // down from ✕
    CHECK(pod_ui_card_up(&U) && ht_needs_page(&U.model.needs)->scroll == 0);
    CHECK(R.begins == 0 && CL.n == 0 && IG.n == 0 && R.opens == 0 && LOCK_DEPTH == 0);
    drag(360, 450, 360, 250, 8);   // up on the letter: it scrolls, and opens nothing
    CHECK(ht_needs_page(&U.model.needs)->scroll > 0 && R.opens == 0 && R.begins == 0);
    bool c = false;
    contact(true, 360, 300, &c);   // a tap on the letter opens the agent
    contact(false, 360, 300, &c);
    render();
    CHECK(R.opens == 1 && !strcmp(R.open_id, "a2"));
    // From Reply's lower part, in the bottom zone: the screen's own swipe up home, as anywhere there; still no Reply.
    pro_app_needs(&c1, 1);
    now += 1000;
    render();
    memset(&R, 0, sizeof R);
    CL.n = 0;
    drag(515, 660, 515, 460, 8);
    CHECK(R.begins == 0 && CL.n == 0 && LOCK_DEPTH == 0);
}

// A welcome without needs: the rows and the screen go, and a late frame brings none back.
static void welcome_without_needs(void) {
    needs_setup();
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    pro_app_needs(&c1, 1);
    CHECK(pod_ui_card_up(&U) && U.model.needs.count == 1);
    (void)pro_app_test_take_dirty();
    pro_app_needs_on(false, false);
    CHECK(LOCK_DEPTH == 0 && !pod_ui_card_up(&U) && U.model.needs.count == 0 && pro_app_test_take_dirty());
    pro_app_needs(&c1, 1);
    CHECK(!pod_ui_card_up(&U) && U.model.needs.count == 0);
}

// a1's room under c1's page (Reply and Clarify), which came by itself now.
static void card_c1(void) {
    notif_room();
    memset(&NT, 0, sizeof NT);
    memset(&CL, 0, sizeof CL);
    pro_app_needs_on(true, true);
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true, false);
    pro_app_needs(&c1, 1);
    CHECK(pod_ui_card_up(&U) && U.model.needs.by_itself);
    render();
}
static bool drawn(const char *t) {
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, t)) return true;
    return false;
}

// The side button with the card up sets it aside, but not within 700 ms of a page that came by itself; with none, today's back.
static void button_sets_aside(void) {
    card_c1();
    const uint32_t came = now;
    now = came + HT_NEEDS_DEAD_MS - 1;
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U) && top() == POD_V_AGENT && !strcmp(cur(), "a1"));
    now = came + HT_NEEDS_DEAD_MS;
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && pro_app_test_take_dirty() && !pod_ui_card_up(&U) && top() == POD_V_AGENT && !strcmp(cur(), "a1"));
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && top() == POD_V_TABS && U.nav.depth == 1);
}

// ---- the daemon's toast (cable `toast`, #5364): the notice pill, never over a Needs you card or Talk -------------------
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

// A card up holds it, drawn nowhere; the render task's tick after the card closes shows it for its 3 s.
static void toast_waits_behind_a_card(void) {
    card_c1();
    const uint32_t came = now;
    pro_app_toast("Sent to Bravo.");
    CHECK(LOCK_DEPTH == 0);
    pro_app_tick(); render();
    CHECK(!U.notice_on && !drawn("Sent to Bravo."));
    now = came + HT_NEEDS_DEAD_MS;
    pro_app_button_press();   // the card set aside
    CHECK(!pod_ui_card_up(&U));
    (void)pro_app_test_take_dirty();
    pro_app_tick();
    CHECK(LOCK_DEPTH == 0 && pro_app_test_take_dirty());
    render();
    CHECK(U.notice_on && drawn("Sent to Bravo.") && U.notice_until == now + 3000);
}

// Talk holds it the same way, until Talk is over.
static void toast_waits_behind_talk(void) {
    notif_room();
    tap_talk();
    CHECK(pod_ui_talking(&U) && V.open);
    pro_app_toast("Queued for Alpha.");
    pro_app_tick(); render();
    CHECK(!U.notice_on && !drawn("Queued for Alpha."));
    pro_app_button_press();   // Talk ends
    CHECK(!pod_ui_talking(&U));
    pro_app_tick(); render();
    CHECK(LOCK_DEPTH == 0 && U.notice_on && drawn("Queued for Alpha."));
}

// One slot: a newer toast replaces the one waiting, which never shows. One that waited past 10 s is dropped.
static void toast_newest_waits_and_stale_goes(void) {
    card_c1();
    uint32_t came = now;
    pro_app_toast("Queued for Alpha.");
    pro_app_toast("Sent to Alpha.");
    now = came + HT_NEEDS_DEAD_MS;
    pro_app_button_press();
    pro_app_tick(); render();
    CHECK(drawn("Sent to Alpha.") && !drawn("Queued for Alpha."));
    now += 3000;
    pro_app_tick(); render();
    CHECK(!U.notice_on && !drawn("Queued for Alpha."));
    card_c1();
    came = now;
    pro_app_toast("Sent to Bravo.");
    now = came + 10000;   // ten seconds waiting: still shown
    pro_app_button_press();
    pro_app_tick(); render();
    CHECK(U.notice_on && drawn("Sent to Bravo."));
    card_c1();
    came = now;
    pro_app_toast("Sent to Bravo.");
    now = came + 10001;   // past it: dropped
    pro_app_button_press();
    CHECK(!pod_ui_card_up(&U));
    pro_app_tick(); render();
    CHECK(LOCK_DEPTH == 0 && !U.notice_on && !drawn("Sent to Bravo."));
    now += 1000;
    pro_app_tick(); render();
    CHECK(!U.notice_on);
}

// The update screen owns the glass: no pill over it. A link drop forgets a toast still waiting, as it ends the pill.
static void toast_not_over_the_update_nor_after_a_drop(void) {
    notif_room();
    fw_update_ui_begin("0.1.2", "0.1.3");
    pro_app_toast("Queued for Alpha.");
    pro_app_tick(); render();
    CHECK(pod_ui_updating(&U) && !drawn("Queued for Alpha."));
    card_c1();
    pro_app_toast("Sent to Bravo.");
    pro_app_link(false, NULL);
    pro_app_link(true, "mac");
    CHECK(!pod_ui_card_up(&U));
    pro_app_tick(); render();
    CHECK(LOCK_DEPTH == 0 && !U.notice_on && !drawn("Sent to Bravo."));
}

// A toast already in the pill ends when a card or Talk takes the glass after it; an update's notice stays over them.
static void toast_in_the_pill_ends_under_a_card_or_talk(void) {
    notif_room();
    pro_app_needs_on(true, true);
    pro_app_toast("Queued for Alpha.");
    render();
    CHECK(drawn("Queued for Alpha."));
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    pro_app_needs(&c1, 1);
    CHECK(pod_ui_card_up(&U));
    render();
    CHECK(LOCK_DEPTH == 0 && !U.notice_on && !drawn("Queued for Alpha."));
    notif_room();
    pro_app_toast("Queued for Alpha.");
    render();
    CHECK(drawn("Queued for Alpha."));
    tap_talk();
    CHECK(pod_ui_talking(&U) && !U.notice_on && !drawn("Queued for Alpha."));
    notif_room();
    pro_app_needs_on(true, true);
    fw_update_ui_failed();
    pro_app_needs(&c1, 1);
    CHECK(pod_ui_card_up(&U));
    render();
    CHECK(U.notice_on && U.notice_bad && drawn("Update failed \xc2\xb7 trying again later"));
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
    CHECK(pill->pro_kind == K_RECT && pill->x == 40 && pill->w == 640 && words->x == 60 && words->w <= 600);
}

// Every line the daemon toasts (test/toast_lines.txt, each at its worst case, written by the CLI's toast test), its cut
// name made of the glyph ht_pro_24 draws widest (toast_lines.h), fits the notice as the Pro draws it: held whole, drawn
// whole, and at most 600 px, the width the pill draws before it clips. ht_pro_width measures the line after the atlas's
// fallbacks, as ht_pro_text draws it: ht_pro_24 has no "…", so a cut name's "…" is measured and drawn as "...".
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
        pro_app_toast(line);
        render();
        if (!U.notice_on || strcmp(U.notice, line)) {
            fprintf(stderr, "toast_lines_fit: \"%s\" (%zu B) is not held whole by the notice (%zu B)\n", line, strlen(line), sizeof U.notice);
            over++;
            continue;
        }
        const int w = ht_pro_width(&ht_pro_24, line);
        if (w > 600) {
            fprintf(stderr, "toast_lines_fit: \"%s\" is %d px in ht_pro_24, over the notice's 600\n", line, w);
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

// With a queue, putting a card aside goes to Notices. The next card waits for a tap even after the quiet.
static void button_starts_quiet(void) {
    card_c1();
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true, false);
    ht_need_t c3 = need_row("c3", "a3", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    pro_app_needs((ht_need_t[]){c3, c1}, 2);
    CHECK(pod_ui_card_up(&U) && !strcmp(ht_needs_page(&U.model.needs)->id, "c1"));
    now += HT_NEEDS_DEAD_MS;
    const uint32_t pressed = now;
    pro_app_button_press();
    CHECK(LOCK_DEPTH == 0 && !pod_ui_card_up(&U));
    now = pressed + 1;
    pro_app_tick();
    CHECK(!pod_ui_card_up(&U));
    now = pressed + HT_NEEDS_QUIET_MS - 1;
    pro_app_tick();
    CHECK(!pod_ui_card_up(&U));
    now = pressed + HT_NEEDS_QUIET_MS;
    pro_app_tick();
    CHECK(LOCK_DEPTH == 0 && !pod_ui_card_up(&U) && top() == POD_V_INBOX && U.model.needs.count == 2);
    render();
    tap(POD_A_NEED, 0);
    CHECK(LOCK_DEPTH == 0 && pod_ui_card_up(&U) && !strcmp(ht_needs_page(&U.model.needs)->id, "c3"));
}

// To a welcome that names needsIgnore, the ✕ sends needs.ignore once for the page's row, after the unlock, and the next
// page follows with no beep. A keepalive welcome without it: the next ✕ sets aside and sends nothing.
static void x_sends_ignore(void) {
    card_c1();
    IG.supported = true;
    pro_app_needs_on(true, true);
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true, false);
    ht_need_t c3 = need_row("c3", "a3", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    pro_app_needs((ht_need_t[]){c1, c3}, 2);
    now += HT_NEEDS_DEAD_MS;
    render();
    tap(POD_A_NEED_IGNORE, 0);
    CHECK(LOCK_DEPTH == 0 && IG.n == 1 && !strcmp(IG.id[0], "c1") && BEEPS == 0);
    CHECK(pod_ui_card_up(&U) && !strcmp(ht_needs_page(&U.model.needs)->id, "c3") && U.model.needs.count == 1);
    IG.supported = false;
    pro_app_needs_on(true, true);
    now += HT_NEEDS_DEAD_MS;
    render();
    tap(POD_A_NEED_IGNORE, 0);
    CHECK(LOCK_DEPTH == 0 && IG.n == 1 && !pod_ui_card_up(&U) && U.model.needs.count == 1 && !strcmp(cur(), "a1"));
}

// Claude Code's usage-limit menu (#5326): a choice's tap sends nothing; Send sends needs.pick once, after the unlock, for
// the row and the key picked, and the list that answers it frees Send. One that did not go says "Not sent", leaves
// nothing on its way and keeps the pick.
static bool not_sent(void);
static void menu_send_perform(void) {
    static const char *const labels[] = {"Stop and wait", "Wait, then continue at Dec 17 12:50 PM", "Upgrade"};
    card_c1();
    ht_need_t u = need_row("u1", "a2", HT_NEED_PANE, HT_NEED_PICK, true, false);
    for (int i = 0; i < 3; i++) {
        u.opt[i].key = (uint8_t)i;
        snprintf(u.opt[i].label, sizeof u.opt[i].label, "%s", labels[i]);
    }
    u.opts = 3;
    pro_app_needs(&u, 1);
    CHECK(pod_ui_card_up(&U) && !strcmp(ht_needs_page(&U.model.needs)->id, "u1"));
    now += HT_NEEDS_DEAD_MS;
    render();
    memset(&PK, 0, sizeof PK);
    tap(POD_A_NEED_PICK, 1);
    render();
    CHECK(LOCK_DEPTH == 0 && PK.n == 0 && U.model.needs.row[0].pick == 2 && !U.model.needs.sending[0]);
    tap(POD_A_NEED_SEND, 0);
    CHECK(LOCK_DEPTH == 0 && PK.n == 1 && !strcmp(PK.id[0], "u1") && !strcmp(PK.key[0], "wait"));
    CHECK(!strcmp(U.model.needs.sending, "u1") && !U.notice_on);
    pro_app_needs(&u, 1);   // the daemon's answer
    CHECK(LOCK_DEPTH == 0 && !U.model.needs.sending[0] && pod_ui_card_up(&U));
    render();
    tap(POD_A_NEED_PICK, 2);
    render();
    UNSENT = true;
    tap(POD_A_NEED_SEND, 0);
    UNSENT = false;
    CHECK(PK.n == 2 && !strcmp(PK.key[1], "upgrade") && !U.model.needs.sending[0] && U.model.needs.row[0].pick == 3);
    CHECK(not_sent());
    // Review L1, in this order: marked, a list comes while the frame waits on the busy link, the send fails. The list
    // was not its answer: the pick stays, Send is on again, and the pill says Not sent.
    now += 4000;
    render();
    PK.during = &u;
    UNSENT = true;
    tap(POD_A_NEED_SEND, 0);
    UNSENT = false;
    PK.during = NULL;
    CHECK(LOCK_DEPTH == 0 && PK.n == 3 && !U.model.needs.sending[0] && U.model.needs.row[0].pick == 3 && not_sent());
    // Sent, with the same list during the send: Sending stays until the list after it.
    now += 4000;
    render();
    PK.during = &u;
    tap(POD_A_NEED_SEND, 0);
    PK.during = NULL;
    CHECK(PK.n == 4 && !strcmp(U.model.needs.sending, "u1") && U.model.needs.row[0].pick == 3);
    pro_app_needs(&u, 1);
    CHECK(!U.model.needs.sending[0] && !U.model.needs.row[0].pick);
}

// Clarify: one clarify a press, each with a fresh 18 B "c-" request, then Sending; a send that does not go marks nothing.
static void clarify_perform(void) {
    card_c1();
    now += HT_NEEDS_DEAD_MS;
    CL.fail = true;
    tap(POD_A_NEED_CLARIFY, 0);
    CHECK(LOCK_DEPTH == 0 && CL.n == 1 && !strcmp(CL.id, "c1") && strlen(CL.request) == 18 && !strncmp(CL.request, "c-", 2));
    CHECK(!U.model.needs.sending[0] && !U.nav.card.clarify_request[0] && !U.model.needs.line_id[0]);
    render();
    CHECK(drawn("Clarify") && hit(POD_A_NEED_CLARIFY, 0));
    char first[24];
    snprintf(first, sizeof first, "%s", CL.request);
    CL.fail = false;
    tap(POD_A_NEED_CLARIFY, 0);
    CHECK(LOCK_DEPTH == 0 && CL.n == 2 && !strcmp(CL.id, "c1") && strlen(CL.request) == 18 && !strncmp(CL.request, "c-", 2));
    CHECK(strcmp(CL.request, first) && !strcmp(U.model.needs.sending, "c1") && !strcmp(U.model.needs.request, CL.request));
    CHECK(!strcmp(U.nav.card.clarify_request, CL.request) && !strcmp(U.nav.card.clarify_agent, "a2"));
    CHECK(pod_ui_card_up(&U) && drawn("Sending") && !hit(POD_A_NEED_CLARIFY, 0));
}

// clarify.result: not ok, the daemon's words above the letter and the buttons back; ok for the press, its agent's screen.
static void clarify_result_face(void) {
    card_c1();
    now += HT_NEEDS_DEAD_MS;
    tap(POD_A_NEED_CLARIFY, 0);
    CHECK(CL.n == 1 && !strcmp(U.model.needs.sending, "c1"));
    pro_app_clarify_result("c1", CL.request, false, "Codex is busy.");
    CHECK(LOCK_DEPTH == 0 && pro_app_test_take_dirty() && pod_ui_card_up(&U) && !U.model.needs.sending[0]);
    CHECK(!strcmp(U.model.needs.line_id, "c1") && !strcmp(U.model.needs.line, "Codex is busy."));
    render();
    tap(POD_A_NEED_CLARIFY, 0);
    CHECK(CL.n == 2 && !strcmp(U.model.needs.sending, "c1"));
    pro_app_clarify_result("c1", CL.request, true, NULL);
    CHECK(LOCK_DEPTH == 0 && pro_app_test_take_dirty() && !pod_ui_card_up(&U) && !strcmp(cur(), "a2") && !pod_ui_talking(&U));
}

// An answer that lands before the send returns finds the press already marked: its agent's screen.
static void clarify_fast_answer(void) {
    card_c1();
    now += HT_NEEDS_DEAD_MS;
    CL.answer = true;
    tap(POD_A_NEED_CLARIFY, 0);
    CL.answer = false;
    CHECK(LOCK_DEPTH == 0 && CL.n == 1 && !pod_ui_card_up(&U) && !strcmp(cur(), "a2"));
    CHECK(!U.model.needs.sending[0] && !U.nav.card.clarify_request[0]);
}

// #4943: a voice result closes the voice (no lock held, as pro_voice.h says) before it takes the lock to apply itself.
// The render task's tick in that gap must not end the card's Reply as "voice closed"; the result ends it.
static bool on_c1(void) {
    const ht_need_t *p = ht_needs_page(&U.model.needs);
    return pod_ui_card_up(&U) && !pod_ui_replying(&U) && p && !strcmp(p->id, "c1");
}
// c1's Reply recorded and sent (the scene's tap), its result awaited.
static void reply_sent(void) {
    tap(POD_A_NEED_REPLY, 0);
    CHECK(pod_ui_replying(&U) && V.open);
    tap(POD_A_TALK, 0);
    CHECK(LOCK_DEPTH == 0 && R.end_send == 1 && V.waiting && pod_ui_replying(&U));
}
static void result_in_the_gap(int kind, const char *text) {
    TICK_IN_CLOSE = true;
    pro_app_voice_result(kind, text, NULL);
    CHECK(LOCK_DEPTH == 0 && !TICK_IN_CLOSE && !V.open);   // the tick ran in the gap
}
// Reached: the agent's page, not c1 back with Reply.
static void reply_reached_over_a_gap_tick(void) {
    card_c1();
    now += HT_NEEDS_DEAD_MS;
    reply_sent();
    result_in_the_gap(PRO_VOICE_OK, "a2");
    CHECK(!pod_ui_replying(&U) && !pod_ui_card_up(&U) && !pod_ui_talking(&U) && !strcmp(cur(), "a2"));
}
// "Didn't catch that": Again on c1, no 3 s notice.
static void reply_unheard_over_a_gap_tick(void) {
    card_c1();
    now += HT_NEEDS_DEAD_MS;
    reply_sent();
    result_in_the_gap(PRO_VOICE_ERROR, "Didn't catch that");
    CHECK(on_c1() && !strcmp(U.model.needs.again, "c1") && !U.notice_on);
}
// Any other error through the gap: c1 back with the words for 3 s, and nothing stays held off: the next Reply whose voice
// closes with no result (the devices restarting under it) ends at the next tick, as without the gap.
static void reply_error_over_a_gap_tick(void) {
    card_c1();
    now += HT_NEEDS_DEAD_MS;
    reply_sent();
    result_in_the_gap(PRO_VOICE_ERROR, "Quota");
    CHECK(on_c1() && !U.model.needs.again[0] && U.notice_on && !strcmp(U.notice, "Quota"));
    now += HT_NEEDS_DEAD_MS;   // the page that came back has its dead time too
    render();
    tap(POD_A_NEED_REPLY, 0);
    CHECK(pod_ui_replying(&U) && V.open);
    V.open = V.pending = V.waiting = false;
    pro_app_tick();
    CHECK(LOCK_DEPTH == 0 && on_c1());
}

// The wall clock runs on while the glass sleeps, unlinked, as the rest screen shows it on waking: 60 days asleep with no
// draw and no clock frame, past the 49.7 days after which the device's ms since the frame no longer fit 32 bits, it wakes
// on the true time and date. The render task's tick runs all along, as it does while the glass sleeps.
static void wall_runs_on_while_asleep(void) {
    setup();
    pro_app_wall(1796812920u, 0);   // Wed 9 Dec 2026, 10:42 UTC
    pro_app_link(false, NULL);
    pro_app_sleep(PRO_SLEEP_BUTTON);
    for (int h = 0; h < 60 * 24; h++) {
        now += 3600000u;
        pro_app_tick();
    }
    now += 61000u;
    pro_app_wake(PRO_WAKE_TOUCH);
    render();
    pod_local_t l;
    CHECK(LOCK_DEPTH == 0 && pod_clock_local(&U.model.wall, now, &l));
    CHECK(l.hour == 10 && l.minute == 43 && l.wday == 0 && l.mday == 7 && l.mon == 1);   // Sun 7 Feb
}

// Boot lands on Pets' Home. A Pro updated from the Inbox mode may still hold the old `screen` byte in NVS, but nothing reads
// it: this test cannot store one, as the config_load_screen stub is gone. The real guard is test_no_inbox_mode.py with that
// missing stub (a reader would not link here).
static void boot_lands_on_pets_home(void) {
    pro_app_test_reset();
    pro_app_start();
    CHECK(LOCK_DEPTH == 0 && top() == POD_V_TABS && U.nav.depth == 1);
}

// #5475: a person's action the link was too busy to take (its send returned false) says "Not sent", never goes quietly:
// a tap's agent.open, an app's pick, the card's ✕. A card's whole text asked and a notice's read receipt are no action:
// the queue drops them when full (the text is asked again), and nothing is said.
static bool not_sent(void) {
    const bool shown = LOCK_DEPTH == 0 && U.notice_on && !strcmp(U.notice, "Not sent");
    U.notice_on = false;
    return shown;
}

// ---- the pet's two asks (#5643), through the finger task, the app and the cable ---------------------------------------
// A still finger on (x, y), read every 16 ms as the touch task reads a held one, for `ms`, then lifted where it is.
static void hold_still(int x, int y, uint32_t ms) {
    bool c = false;
    CHECK(contact(true, x, y, &c).fx == POD_FX_NONE);
    const uint32_t from = now;
    while (now - from < ms) CHECK(contact(true, x, y, &c).fx == POD_FX_NONE && R.begins == 0);
    contact(false, x, y, &c);
    render();
}
// A 1 s hold on the pet the glass shows: the two open, and nothing records.
static void hold_pet(void) {
    render();
    const pod_hit_t *pet = hit(POD_A_PET, 0);
    CHECK(pet);
    hold_still(pet->x + pet->w / 2, pet->y + pet->h / 2, POD_ASK_HOLD_MS);
    CHECK(U.ask_open && hit(POD_A_ASK, 0) && hit(POD_A_ASK, 1) && !hit(POD_A_PET, 0));
    CHECK(R.begins == 0 && !V.open && top() == POD_V_AGENT);
}
// The welcome's `ask` and a1's room (a1 works), then the hold on its pet.
static void asks_open_on_a1(void) {
    to_agent(0);
    pro_app_asks_on(true);
    CHECK(top() == POD_V_AGENT && !strcmp(cur(), "a1"));
    hold_pet();
    CHECK(AK.n == 0);
}

// The hold opens the two and records nothing; a tap on Status sends `ask` for a1 through the cable, after the lock, and
// Talk's sending screen shows; Needs me sends "needs".
static void ask_hold_then_tap_sends(void) {
    asks_open_on_a1();
    tap(POD_A_ASK, 0);
    CHECK(AK.n == 1 && !strcmp(AK.agent, "a1") && !strcmp(AK.ask, "status") && R.begins == 0 && !V.open);
    CHECK(top() == POD_V_TALK && U.nav.sending && !U.ask_open && !U.notice_on);
    asks_open_on_a1();
    tap(POD_A_ASK, 1);
    CHECK(AK.n == 1 && !strcmp(AK.agent, "a1") && !strcmp(AK.ask, "needs") && top() == POD_V_TALK && U.nav.sending);
}

// Without `ask` in the welcome (an older daemon) the pet draws no hit, and a 1 s hold on it then its lift talks, as before.
static void asks_off_hold_talks(void) {
    to_agent(0);
    render();
    CHECK(!hit(POD_A_PET, 0) && U.frame.asks == POD_ASKS_OFF);
    bool c = false;
    contact(true, 380, 420, &c);
    const uint32_t from = now;
    while (now - from < POD_ASK_HOLD_MS) contact(true, 380, 420, &c);
    expect(contact(false, 380, 420, &c), POD_FX_VOICE_BEGIN, "a1");
    CHECK(top() == POD_V_TALK && !U.ask_open && AK.n == 0);
    // A welcome that drops `ask` closes the two that are open.
    asks_open_on_a1();
    pro_app_asks_on(false);
    render();
    CHECK(!U.ask_open && !hit(POD_A_ASK, 0) && !hit(POD_A_PET, 0));
}

// The daemon refuses the ask (`ask.done` ok false): the sending screen goes and "Not sent" says so. One that did not go
// out says the same, and so does one with no answer within POD_ASK_ANSWER_MS. ok: the sending screen stays until the
// agent's turn begins.
static void ask_refused_says_not_sent(void) {
    asks_open_on_a1();
    tap(POD_A_ASK, 1);
    CHECK(AK.n == 1 && top() == POD_V_TALK);
    pro_app_ask_done("a1", "status", false);   // another ask's answer: nothing
    CHECK(top() == POD_V_TALK && U.nav.sending && !U.notice_on);
    pro_app_ask_done("a1", "needs", false);
    render();
    CHECK(LOCK_DEPTH == 0 && top() == POD_V_AGENT && !U.nav.sending && not_sent());
    asks_open_on_a1();
    AK.fail = true;
    tap(POD_A_ASK, 0);
    CHECK(AK.n == 1 && top() == POD_V_AGENT && !U.nav.sending && not_sent());
    AK.fail = false;
    asks_open_on_a1();
    tap(POD_A_ASK, 1);
    now += POD_ASK_ANSWER_MS - 20;
    pro_app_tick();
    CHECK(top() == POD_V_TALK && U.nav.sending && !U.notice_on);
    now += 20;
    pro_app_tick();
    render();
    CHECK(LOCK_DEPTH == 0 && top() == POD_V_AGENT && !U.nav.sending && not_sent());
    asks_open_on_a1();
    tap(POD_A_ASK, 0);
    pro_app_ask_done("a1", "status", true);
    now += POD_ASK_ANSWER_MS;
    pro_app_tick();
    render();
    CHECK(top() == POD_V_TALK && U.nav.sending && !U.notice_on);
}

// The glass going dark closes the two; a tap elsewhere closes them and does nothing more; five seconds untouched close
// them. Each close with no ask sent counts on the glass line beside the asks sent by kind.
static void asks_close_and_count(void) {
    asks_open_on_a1();
    CHECK(pro_app_sleep(PRO_SLEEP_BUTTON) && !U.ask_open);
    pro_app_wake(PRO_WAKE_BUTTON);
    hold_pet();
    bool c = false;
    contact(true, 640, 600, &c);
    CHECK(contact(false, 640, 600, &c).fx == POD_FX_NONE && !U.ask_open && top() == POD_V_AGENT && R.begins == 0);
    hold_pet();
    now += POD_ASK_IDLE_MS;
    pro_app_tick();
    CHECK(!U.ask_open && pro_app_test_take_dirty());
    hold_pet();
    tap(POD_A_ASK, 0);
    pro_app_ask_done("a1", "status", true);   // one ask at a time: the next hold waits for this answer
    pod_ui_talk_over(&U, now);
    hold_pet();
    tap(POD_A_ASK, 1);
    field_measures_t m;
    pro_app_field_measures(&m);
    CHECK(m.asks_status == 1 && m.asks_needs == 1 && m.asks_closed == 3);
}

// The glass line counts an ask as sent once the cable took it, by kind, and each that failed: the daemon's ok false, a
// send the link refused, no answer within POD_ASK_ANSWER_MS. Each failure logs one warning that names no agent; an
// answer to another ask, a late one, or an ok is none.
static void asks_count_failures(void) {
    asks_open_on_a1();
    AK.fail = true;
    tap(POD_A_ASK, 0);   // the link refused it
    AK.fail = false;
    hold_pet();
    tap(POD_A_ASK, 1);
    pro_app_ask_done("a1", "status", false);   // another ask's
    pro_app_ask_done("a1", "needs", false);    // the daemon refused it
    hold_pet();
    tap(POD_A_ASK, 0);
    now += POD_ASK_ANSWER_MS;
    pro_app_tick();   // no answer
    pro_app_ask_done("a1", "status", false);   // too late
    hold_pet();
    tap(POD_A_ASK, 1);
    pro_app_ask_done("a1", "needs", true);
    field_measures_t m;
    pro_app_field_measures(&m);
    CHECK(AK.n == 4 && m.asks_status == 1 && m.asks_needs == 2 && m.asks_failed == 3 && m.asks_closed == 0);
    CHECK(LOGS.n == 3 && !strcmp(LOGS.line[0], "W: ask: failed (not sent)") && !strcmp(LOGS.line[1], "W: ask: failed (refused)") &&
          !strcmp(LOGS.line[2], "W: ask: failed (no answer)"));
}

// The link going down while an ask waits for its answer counts it as failed, with its own warning and no id, once;
// a drop with no ask out counts none.
static void asks_link_drop_counts(void) {
    asks_open_on_a1();
    tap(POD_A_ASK, 1);
    CHECK(AK.n == 1 && top() == POD_V_TALK && U.nav.sending);
    pro_app_link(false, NULL);
    field_measures_t m;
    pro_app_field_measures(&m);
    CHECK(LOCK_DEPTH == 0 && m.asks_failed == 1 && m.asks_needs == 1);
    CHECK(LOGS.n == 1 && !strcmp(LOGS.line[0], "W: ask: failed (link)"));
    pro_app_link(true, "mac");
    pro_app_link(false, NULL);
    pro_app_field_measures(&m);
    CHECK(m.asks_failed == 1 && LOGS.n == 1);
}

// No ask while a voice is out: a sent voice whose screen went (POD_SENT_WAIT_MS) still waits for its result, and the pet
// takes no hold until that comes, so the voice's result is never over an ask's screen. Its result, an error too, offers
// the hold again.
static void no_ask_while_a_voice_waits(void) {
    to_agent(0);   // a1 works
    pro_app_asks_on(true);
    expect(tap(POD_A_TALK, 0), POD_FX_VOICE_BEGIN, "a1");
    expect(tap(POD_A_TALK, 0), POD_FX_VOICE_END, "a1");
    now += POD_SENT_WAIT_MS;   // no turn: the voice screen goes, its result still to come
    render();
    CHECK(top() == POD_V_AGENT && V.open && V.waiting);
    CHECK(!hit(POD_A_PET, 0) && U.frame.asks == POD_ASKS_OFF);
    pro_app_voice_result(PRO_VOICE_ERROR, "Voice failed", NULL);
    render();
    CHECK(LOCK_DEPTH == 0 && !V.open && top() == POD_V_AGENT && U.notice_on && !strcmp(U.notice, "Voice failed"));
    CHECK(hit(POD_A_PET, 0) && U.frame.asks == POD_ASKS_ON);
    hold_pet();
    tap(POD_A_ASK, 0);
    CHECK(AK.n == 1 && top() == POD_V_TALK && U.nav.sending);
}

// The hold follows every refusal of the voice gate (block_reason), the app's own as the glue's: none on a terminal pane
// nor on an agent whose computer is to be linked, where a tap records nothing and says why.
static void asks_follow_the_voice_gate(void) {
    setup();
    cable_machine_t m[1];
    memset(m, 0, sizeof m);
    snprintf(m[0].id, sizeof m[0].id, "m-link"); snprintf(m[0].name, sizeof m[0].name, "Pc"); snprintf(m[0].state, sizeof m[0].state, "needs-link");
    pro_app_machines(m, 1, "m-link");
    static pro_agent_row_t rows[3];
    rows[0] = (pro_agent_row_t){"a1", "Alpha", "claude", "m-ok", "Mac", NULL, 0};
    rows[1] = (pro_agent_row_t){"a2", "Bravo", "terminal", "m-ok", "Mac", NULL, 0};
    rows[2] = (pro_agent_row_t){"a3", "Charlie", "claude", "m-link", "Pc", NULL, 0};
    pro_app_agents(rows, 3, false, true);
    pro_app_asks_on(true);
    tap(POD_A_OPEN_TAB, 0);
    tap(POD_A_OPEN_AGENT, 0);
    CHECK(top() == POD_V_AGENT && !strcmp(cur(), "a1") && hit(POD_A_PET, 0) && U.frame.asks == POD_ASKS_ON);
    expect(swipe_next(), POD_FX_AGENT_OPEN, "a2");
    CHECK(!strcmp(cur(), "a2") && !strcmp(pro_app_voice_block_reason("a2"), "Choose an agent pane."));
    CHECK(!hit(POD_A_PET, 0) && U.frame.asks == POD_ASKS_OFF);
    nav_act(POD_A_TABS);
    tap(POD_A_OPEN_TAB, 1);
    tap(POD_A_OPEN_AGENT, 0);
    CHECK(!strcmp(cur(), "a3") && !strcmp(pro_app_voice_block_reason("a3"), "Link this computer in Harness."));
    CHECK(!hit(POD_A_PET, 0) && U.frame.asks == POD_ASKS_OFF);
}

static void actions_not_sent_say_so(void) {
    setup();
    now += 5000;
    UNSENT = true;
    tap(POD_A_ENTER_TAB, 0);
    CHECK(R.opens == 1 && not_sent());
    UNSENT = false;
    setup();
    pro_app_apps_switch(true);
    pro_app_apps(APP_ROWS, 3, "harness");
    render();
    swipe_next();
    UNSENT = true;
    tap(POD_A_PICK_APP, 1);
    CHECK(R.picks == 1 && not_sent());
    UNSENT = false;
    card_c1();
    IG.supported = true;
    pro_app_needs_on(true, true);
    ht_need_t c1 = need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true, false);
    ht_need_t c3 = need_row("c3", "a3", HT_NEED_CARD, HT_NEED_VOICE, true, false);
    pro_app_needs((ht_need_t[]){c1, c3}, 2);
    now += HT_NEEDS_DEAD_MS;
    render();
    UNSENT = true;
    const int ignores = IG.n;
    tap(POD_A_NEED_IGNORE, 0);
    CHECK(IG.n == ignores + 1 && not_sent());
    UNSENT = false;
    // A Clarify that did not go: its buttons come back, and it says so.
    card_c1();
    now += HT_NEEDS_DEAD_MS;
    CL.fail = true;
    tap(POD_A_NEED_CLARIFY, 0);
    CHECK(CL.n == 1 && !U.nav.card.clarify_request[0] && not_sent());
    CL.fail = false;
    needs_setup();
    UNSENT = true;
    pro_app_needs((ht_need_t[]){need_row("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true, false)}, 1);
    CHECK(pod_ui_card_up(&U) && NT.n == 1 && !U.notice_on);
    UNSENT = false;
    notif_setup();
    pro_notif_row_t rows[] = {{"nobody", "Ghost", "Gone.", "tok_g"}};
    pro_app_notif_replace(rows, 1);
    pod_nav_act(&U.nav, &U.model, POD_A_SCROLL, POD_HOME_NOTICES, now);
    render();
    tap(POD_A_INBOX, 0);
    UNSENT = true;
    const int reads = READS;
    tap_notif("nobody");
    CHECK(READS == reads + 1 && !U.notice_on);
    UNSENT = false;
    // One that went says nothing.
    setup();
    now += 5000;
    tap(POD_A_ENTER_TAB, 0);
    CHECK(R.opens == 1 && !U.notice_on);
}

// The field measures on the RAM line (#5478): the lock's longest wait and its longest outermost hold in the minute, then
// 0 for the next; awake and asleep seconds and the wakes by kind since boot; and on the glass line (#5553) the sleeps by
// kind and the rest screens shown.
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
    // Awake 10 s, asleep 20 s, woken by the button, awake 5 s more.
    setup();
    now += 10000;
    pro_app_sleep(PRO_SLEEP_BUTTON);
    CHECK(pro_app_asleep());
    now += 20000;
    pro_app_field_measures(&m);   // counted while asleep, without ending the span
    CHECK(m.awake_s == 10 && m.asleep_s == 20);
    pro_app_wake(PRO_WAKE_BUTTON);
    now += 5000;
    pro_app_field_measures(&m);
    CHECK(m.awake_s == 15 && m.asleep_s == 20);
    CHECK(m.wakes_button == 1 && m.wakes_touch == 0 && m.wakes_alert == 0 && m.wakes_update == 0);
    pro_app_wake(PRO_WAKE_TOUCH);   // already awake: no wake to count
    pro_app_field_measures(&m);
    CHECK(m.wakes_touch == 0);
    // The side button's own path counts its wake as the button's; the measures read under the lock and leave it free.
    pro_app_sleep(PRO_SLEEP_BUTTON);
    pro_app_button_press();
    pro_app_field_measures(&m);
    CHECK(!pro_app_asleep() && m.wakes_button == 2 && LOCK_DEPTH == 0);
    // The rest screen, 10 min unchanged, is a rest shown and no wake; a press then ends it on a glass already lit: no wake
    // to count.
    now += POD_REST_AFTER_MS;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(!pro_app_asleep() && pod_ui_resting(&U) && m.rests == 1 && m.wakes_button == 2 && LOCK_DEPTH == 0);
    pro_app_button_press();
    pro_app_field_measures(&m);
    CHECK(!pod_ui_resting(&U) && m.wakes_button == 2);
    // What darkened it, by kind (#5553): the button's hold (twice above), the computer's lock, the locked minute. The
    // press above woke the rest screen, so its hold does nothing; the next press and its hold darken the glass.
    pro_app_button_hold();
    CHECK(!pro_app_asleep());
    pro_app_button_press();
    pro_app_button_hold();
    pro_app_field_measures(&m);
    CHECK(pro_app_asleep() && m.sleeps_button == 3 && m.sleeps_lock == 0 && m.sleeps_locked == 0);
    pro_app_host_sleep();   // dark already: no count
    pro_app_host_wake();
    pro_app_host_sleep();
    pro_app_wake(PRO_WAKE_TOUCH);
    now += POD_LOCKED_AWAKE_MS;
    pro_app_glass_tick();
    pro_app_field_measures(&m);
    CHECK(pro_app_asleep() && m.sleeps_button == 3 && m.sleeps_lock == 1 && m.sleeps_locked == 1 && m.rests == 1);   // unlock leaves the busy board visible
    CHECK(m.wakes_unlock == 1 && m.wakes_touch == 1 && LOCK_DEPTH == 0);
}

// The render task's minute heartbeat (#5474): the supply is read once per heartbeat, beside the alive RAM line, and the
// crumb is the render's again after it.
static void render_runs(int passes) {
    RENDER_PASSES = passes;
    if (!setjmp(RENDER_OUT)) RENDER_TASK(NULL);
}

// A dark glass builds no scene (#5473): a cable update while dark only marks it, and the first lit pass builds it once.
static void dark_builds_no_scene(void) {
    static ht_scene_t scene;
    setup();
    pro_app_take_scene(&scene);   // whatever setup left
    pro_app_host_sleep();
    CHECK(pro_app_asleep());
    pro_app_take_scene(&scene);   // the sleep's own change, if any
    pro_app_turn("a1", "started", "Working", 0);
    pro_app_turn("a1", "activity", "Editing", 0);
    CHECK(!pro_app_take_scene(&scene));   // dark: nothing built
    CHECK(!pro_app_take_scene(&scene));
    pro_app_wake(PRO_WAKE_TOUCH);
    CHECK(pro_app_take_scene(&scene));    // lit: the changes are built, once
    CHECK(!pro_app_take_scene(&scene) && LOCK_DEPTH == 0);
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

int main(int argc, char **argv) {
    static const struct { const char *name; void (*run)(void); } tests[] = {
        {"journey", journey}, {"tabs_button_from_everywhere", tabs_button_from_everywhere}, 
        {"swipe_steps_panes", swipe_steps_panes}, {"swipe_slow_does_nothing", swipe_slow_does_nothing},
        {"swipe_short_and_diagonal", swipe_short_and_diagonal}, 
        
        {"swipe_on_tabs_and_tab_does_nothing", swipe_on_tabs_and_tab_does_nothing}, 
        {"swipe_sends_no_host_scroll", swipe_sends_no_host_scroll},
        {"next_from_talking_aborts", next_from_talking_aborts},
        {"prev_and_back_from_talking_abort", prev_and_back_from_talking_abort},
        {"talk_over_leaves_quietly", talk_over_leaves_quietly},
        
        
        
        
        {"release_off_the_hit_cancels", release_off_the_hit_cancels},
        {"panel_turn", panel_turn}, {"pets_start_on_link", pets_start_on_link}, {"pet_clock", pet_clock}, {"pet_wakes_at_next_step", pet_wakes_at_next_step}, 
        {"roster_after_swarms_rebuilds_tabs", roster_after_swarms_rebuilds_tabs},
        {"moved_agent_reaches_the_model", moved_agent_reaches_the_model},
        {"recap_flips_to_agent_when_work_starts", recap_flips_to_agent_when_work_starts},
        {"library_fills_other_tabs", library_fills_other_tabs}, {"sweep_schedule", sweep_schedule},
        {"notice_shows_three_seconds", notice_shows_three_seconds}, {"link_drop_lands_home", link_drop_lands_home}, {"orphan_recording_is_discarded", orphan_recording_is_discarded}, {"side_button_discards_hands_free", side_button_discards_hands_free},
        {"send_before_recorder_started", send_before_recorder_started}, {"cap_leaves_talking", cap_leaves_talking}, {"tap_resolves_by_id", tap_resolves_by_id}, {"utf8_cuts", utf8_cuts}, {"clock_wrap", clock_wrap}, {"small_cable_stack", small_cable_stack},
        {"activity_text_is_stable_through_the_real_cadence", activity_text_is_stable_through_the_real_cadence},
        {"follow_from_tabs", follow_from_tabs}, {"follow_from_another_agent", follow_from_another_agent}, {"follow_same_agent_is_a_no_op", follow_same_agent_is_a_no_op},
        {"follow_ignored_while_talking", follow_ignored_while_talking}, {"follow_waits_out_the_users_touch", follow_waits_out_the_users_touch},
        {"follow_pends_until_the_agent_arrives", follow_pends_until_the_agent_arrives},
        {"follow_first_focus_after_opening_tabs_by_tap", follow_first_focus_after_opening_tabs_by_tap},
        {"follow_waits_for_a_finger_on_tabs", follow_waits_for_a_finger_on_tabs},
        {"follow_other_tab_then_the_app_switches", follow_other_tab_then_the_app_switches},
        {"follow_other_tab_agent_only_in_the_new_roster", follow_other_tab_agent_only_in_the_new_roster},
        {"follow_after_the_switch", follow_after_the_switch}, {"offline_member_through_the_glue", offline_member_through_the_glue},
        {"recap_drag_scrolls_the_host", recap_drag_scrolls_the_host}, {"pets_recap_and_agent_drag_scrolls_the_host", pets_recap_and_agent_drag_scrolls_the_host}, {"tab_drag_does_not_scroll_the_host", tab_drag_does_not_scroll_the_host},
        {"pro_app_test_link_drop", pro_app_test_link_drop}, {"pro_app_test_relink", pro_app_test_relink},
        {"card_drag_never_fires_a_button", card_drag_never_fires_a_button},
        {"needs_text_keeps_its_ellipsis", needs_text_keeps_its_ellipsis},
        {"field_measures", field_measures}, {"dark_builds_no_scene", dark_builds_no_scene}, {"heartbeat_reads_the_supply_once", heartbeat_reads_the_supply_once}, {"wake_time_logged", wake_time_logged}, {"load_line_by_glass", load_line_by_glass},
        {"pro_app_test_relink_ends_lost_turn", pro_app_test_relink_ends_lost_turn},
        {"pro_app_test_library_rows_and_the_turn", pro_app_test_library_rows_and_the_turn},
        {"pro_app_test_other_computer_mid_sweep", pro_app_test_other_computer_mid_sweep}, {"pro_app_test_step_after_done", pro_app_test_step_after_done},
        {"pro_app_test_new_turn_only", pro_app_test_new_turn_only}, {"pro_app_test_verb_activity_cadence", pro_app_test_verb_activity_cadence},
        {"pro_app_test_turn_gates", pro_app_test_turn_gates}, {"pro_app_test_summary_and_question", pro_app_test_summary_and_question},
        {"pro_app_test_sweep_retries", pro_app_test_sweep_retries}, {"pro_app_test_voice_gate", pro_app_test_voice_gate},
        {"pro_app_test_voice_paths", pro_app_test_voice_paths}, {"late_result_of_the_last_turn", late_result_of_the_last_turn}, {"late_reply_leaves_the_next_talk_open", late_reply_leaves_the_next_talk_open}, {"pro_app_test_touch_rules", pro_app_test_touch_rules},
        {"pro_app_test_roster_and_swarms", pro_app_test_roster_and_swarms}, {"side_button", side_button}, {"side_button_console", side_button_console}, {"question_needs_the_link", question_needs_the_link},
        {"notify_banner_beep_and_expiry", notify_banner_beep_and_expiry}, {"notify_tap_opens_and_swipe_dismisses", notify_tap_opens_and_swipe_dismisses},
        {"notify_never_over_talk", notify_never_over_talk}, {"notify_tiers", notify_tiers}, {"notify_question_and_error", notify_question_and_error}, {"notify_entries_expire", notify_entries_expire}, {"notify_question_entry_ends_with_question", notify_question_entry_ends_with_question}, {"notify_question_kept_under_held_row", notify_question_kept_under_held_row}, {"notify_question_resent_after_relink_is_quiet", notify_question_resent_after_relink_is_quiet}, {"notify_question_same_prompt_new_request_beeps", notify_question_same_prompt_new_request_beeps}, {"question_list_tier_is_quiet", question_list_tier_is_quiet}, {"agents_carry_app_and_view", agents_carry_app_and_view}, {"voice_needs_the_v_cap", voice_needs_the_v_cap}, {"see_it_notice_lasts_two_seconds", see_it_notice_lasts_two_seconds}, {"apps_reach_the_model", apps_reach_the_model}, {"link_hint_reaches_the_model", link_hint_reaches_the_model}, {"apps_forgotten_on_another_computer", apps_forgotten_on_another_computer},
        {"apps_click_through", apps_click_through}, {"apps_without_a_window", apps_without_a_window}, {"window_shut_lists_apps_at_once", window_shut_lists_apps_at_once}, {"no_other_app_no_pill", no_other_app_no_pill},
        {"no_voice_room_says_where", no_voice_room_says_where}, {"another_computer_ends_the_landing", another_computer_ends_the_landing},
        {"ring_after_the_wait_opens_nothing", ring_after_the_wait_opens_nothing},
        {"notify_replace_seen_and_read", notify_replace_seen_and_read},
        {"ota_screen_and_touch", ota_screen_and_touch}, {"voice_refused_while_updating", voice_refused_while_updating},
        {"update_gate", update_gate}, {"ota_failed_returns", ota_failed_returns}, {"ota_keeps_awake", ota_keeps_awake},
        {"ota_notifications_quiet", ota_notifications_quiet}, {"notify_silent_until_confirmed", notify_silent_until_confirmed}, {"updated_notice", updated_notice},
        {"console_tap_talks_on_the_touch_path", console_tap_talks_on_the_touch_path}, {"console_cancel_keeps_the_recording", console_cancel_keeps_the_recording},
        {"console_tile_long_press_is_a_tap", console_tile_long_press_is_a_tap},
        {"rows_ring_beep_wake", rows_ring_beep_wake}, {"rows_resent_after_relink_are_quiet", rows_resent_after_relink_are_quiet}, {"take_wakes_asleep", take_wakes_asleep}, {"unlock_wakes_quietly", unlock_wakes_quietly},
        {"touch_wins_over_a_quiet_wake", touch_wins_over_a_quiet_wake}, {"lock_darkens_quietly", lock_darkens_quietly},
        {"rest_after_ten_minutes_unchanged", rest_after_ten_minutes_unchanged},
        {"each_change_starts_the_ten_minutes_again", each_change_starts_the_ten_minutes_again},
        {"each_change_ends_the_rest_screen", each_change_ends_the_rest_screen}, {"card_stays_over_the_clock", card_stays_over_the_clock},
        {"button_on_the_clock_shows_the_waiting_card", button_on_the_clock_shows_the_waiting_card},
        {"alert_ends_the_rest_screen_under_its_lock", alert_ends_the_rest_screen_under_its_lock},
        {"rest_due_shows_the_waiting_card", rest_due_shows_the_waiting_card},
        {"swipe_aside_then_rest_shows_the_card", swipe_aside_then_rest_shows_the_card},
        {"unlock_lights_onto_the_waiting_card", unlock_lights_onto_the_waiting_card},
        {"rest_due_with_nothing_waiting_shows_the_clock", rest_due_with_nothing_waiting_shows_the_clock},
        {"row_that_comes_to_wait_replaces_the_clock", row_that_comes_to_wait_replaces_the_clock}, {"new_row_replaces_the_clock", new_row_replaces_the_clock},
        {"dark_ends_the_clock_with_a_fresh_frame", dark_ends_the_clock_with_a_fresh_frame},
        {"locked_glass_goes_dark_again", locked_glass_goes_dark_again}, {"new_session_forgets_the_lock", new_session_forgets_the_lock},
        {"alert_on_a_lit_glass_restarts_the_locked_minute", alert_on_a_lit_glass_restarts_the_locked_minute},
        {"lock_waits_for_the_recording", lock_waits_for_the_recording},
        {"lock_waits_for_a_recording_opening", lock_waits_for_a_recording_opening},
        {"touch_wins_over_the_locked_minute", touch_wins_over_the_locked_minute}, {"text_asks_sent", text_asks_sent},
        {"text_cleaned", text_cleaned}, {"pane_question_quiet", pane_question_quiet}, {"close_by_request", close_by_request}, {"needs_turn_forgets_the_request", needs_turn_forgets_the_request}, {"gate_reads_rows", gate_reads_rows},
        {"welcome_without_needs", welcome_without_needs}, {"button_sets_aside", button_sets_aside},
        {"toast_shows_as_the_notice", toast_shows_as_the_notice}, {"toast_waits_behind_a_card", toast_waits_behind_a_card},
        {"toast_waits_behind_talk", toast_waits_behind_talk}, {"toast_newest_waits_and_stale_goes", toast_newest_waits_and_stale_goes},
        {"toast_not_over_the_update_nor_after_a_drop", toast_not_over_the_update_nor_after_a_drop},
        {"toast_in_the_pill_ends_under_a_card_or_talk", toast_in_the_pill_ends_under_a_card_or_talk},
        {"toast_clips_a_name_it_cannot_draw", toast_clips_a_name_it_cannot_draw},
        {"clarify_perform", clarify_perform}, {"clarify_result_face", clarify_result_face},
        {"button_starts_quiet", button_starts_quiet}, {"clarify_fast_answer", clarify_fast_answer}, {"x_sends_ignore", x_sends_ignore},
        {"menu_send_perform", menu_send_perform},
        {"reply_reached_over_a_gap_tick", reply_reached_over_a_gap_tick},
        {"reply_unheard_over_a_gap_tick", reply_unheard_over_a_gap_tick},
        {"reply_error_over_a_gap_tick", reply_error_over_a_gap_tick},
        {"wall_runs_on_while_asleep", wall_runs_on_while_asleep},
        {"boot_lands_on_pets_home", boot_lands_on_pets_home},
        {"actions_not_sent_say_so", actions_not_sent_say_so},
        {"ask_hold_then_tap_sends", ask_hold_then_tap_sends}, {"asks_off_hold_talks", asks_off_hold_talks},
        {"ask_refused_says_not_sent", ask_refused_says_not_sent}, {"asks_close_and_count", asks_close_and_count},
        {"no_ask_while_a_voice_waits", no_ask_while_a_voice_waits},
        {"asks_follow_the_voice_gate", asks_follow_the_voice_gate},
        {"asks_link_drop_counts", asks_link_drop_counts}, {"asks_count_failures", asks_count_failures},
        {"toast_lines_fit", toast_lines_fit},   // last: it reads the CLI's fixture, so every replay above runs without it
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
    modules = sorted(POD.glob("*.c")) + sorted(POD.glob("*/*.c")) + [APP / "pod_glue.c", APP / "pro_app.c", APP / "pro_touch.c", DISP / "scroll.c",
                                         DISP / "touch_health.c", DISP / "pro_canvas.c", DISP / "terminal.c", fonts]
    for label, extra in (("upright", []),):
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
