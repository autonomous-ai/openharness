// The app under its real tasks: the cable's reader, the finger, the render task, the speaker and the recorder each on a
// thread of its own, as on the board, for a few seconds of random days with Chief and Live. ThreadSanitizer watches the
// locks; the clip's bytes are checked while they play; an alarm catches a hang. At the end the threads stop and one plain
// talk must still work. Build and run: test/stress_pro_app.sh [seconds] [seed].
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#include "app/pro_app.h"
#include "app/pro_touch.h"
#include "app/pro_voice.h"
#include "audio/audio_capture.h"
#include "audio/pro_recorder.h"
#include "board/power.h"
#include "cable/cable_link.h"
#include "cable/pro_cable.h"
#include "pro_app_api.h"
#include "pro_canvas.h"
#include "pro_display.h"
#include "pro_frame.h"
#include "sys/config_store.h"
#include "sys/cpu_load.h"
#include "sys/last_words.h"
#include "sys/ram_telemetry.h"

#include "esp_heap_caps.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

enum { SPEED = 20 };   // the board's seconds in one of ours
static _Thread_local int t_depth;   // how often this thread holds the app's lock: nothing leaves the Pro under it
static _Thread_local uint32_t t_rnd;
static const char *_Atomic g_doing = "start";
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } } while (0)

static uint32_t rnd(void) { t_rnd = t_rnd * 1103515245u + 12345u; return t_rnd >> 8; }
static void nap(unsigned us) { usleep(us); }

int64_t esp_timer_get_time(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    static _Atomic int64_t zero;
    const int64_t us = (int64_t)t.tv_sec * 1000000 + t.tv_nsec / 1000;
    int64_t none = 0;
    atomic_compare_exchange_strong(&zero, &none, us - 1000);
    return (us - atomic_load(&zero)) * SPEED;
}

// ---- the lock -------------------------------------------------------------------------------------------------------
SemaphoreHandle_t xSemaphoreCreateRecursiveMutex(void)
{
    pthread_mutex_t *m = malloc(sizeof *m);
    pthread_mutexattr_t a;
    pthread_mutexattr_init(&a);
    pthread_mutexattr_settype(&a, PTHREAD_MUTEX_RECURSIVE);
    pthread_mutex_init(m, &a);
    return (SemaphoreHandle_t)m;
}
BaseType_t xSemaphoreTakeRecursive(SemaphoreHandle_t m, TickType_t w) { (void)w; pthread_mutex_lock((pthread_mutex_t *)m); t_depth++; return pdTRUE; }
BaseType_t xSemaphoreGiveRecursive(SemaphoreHandle_t m) { CHECK(t_depth > 0); t_depth--; pthread_mutex_unlock((pthread_mutex_t *)m); return pdTRUE; }

// ---- what the app needs of the device ----------------------------------------------------------------------------------
BaseType_t xTaskCreatePinnedToCore(TaskFunction_t f, const char *n, uint32_t s, void *a, unsigned p, TaskHandle_t *o, int core) { if (!strcmp(n, "live_art")) f(a); (void)s; (void)p; (void)o; (void)core; return pdPASS; }
BaseType_t xTaskNotifyGive(TaskHandle_t t) { (void)t; return pdTRUE; }
void vTaskDelete(TaskHandle_t t) { (void)t; }
uint32_t ulTaskNotifyTake(BaseType_t c, TickType_t w) { (void)c; (void)w; return 0; }
void vTaskDelay(TickType_t t) { nap(t * 1000 / SPEED + 1); }
uint32_t uxTaskGetStackHighWaterMark(TaskHandle_t t) { (void)t; return 0; }
esp_err_t esp_task_wdt_add(void *t) { (void)t; return ESP_OK; }
esp_err_t esp_task_wdt_reset(void) { return ESP_OK; }
void last_words_phase(lw_task_t t, const char *p) { (void)t; (void)p; }
size_t heap_caps_get_free_size(unsigned c) { (void)c; return 0; }
size_t heap_caps_get_largest_free_block(unsigned c) { (void)c; return 0; }
uint8_t config_load_columns(void) { return 3; }
bool config_save_columns(uint8_t n) { return n >= 1 && n <= 3; }
uint8_t config_load_brightness(void) { return 220; }
void config_load_voicelang(char *out, size_t cap) { snprintf(out, cap, "en"); }
bool pro_settings_muted(void) { return false; }
void ram_telemetry_periodic(const char *tag, const field_measures_t *m) { (void)tag; (void)m; }
void cpu_load_sample(cpu_snapshot_t *out) { memset(out, 0, sizeof *out); }
void power_read_supply(void) {}
bool fw_was_updated(char *version, size_t cap) { (void)version; (void)cap; return false; }
bool fw_update_unconfirmed(void) { return false; }
void pro_frame_init(void) {}
static uint16_t g_px[720 * 24];
uint32_t pro_frame_present(const ht_scene_t *p, const ht_scene_t *n, uint32_t *px)
{
    (void)p;
    for (int y = 0; y < 720; y += 240) ht_raster(n, (ht_rect_t){0, (int16_t)y, 720, 24}, g_px);
    if (px) *px = 1;
    return 0;
}
void pro_display_set_brightness(uint8_t l) { (void)l; }
void pro_display_power(bool on) { (void)on; }
pro_touch_sample_t pro_touch_poll(int *x, int *y) { (void)x; (void)y; return PRO_TOUCH_NONE; }
bool pro_touch_wait(uint32_t timeout_ms) { (void)timeout_ms; return false; }
uint32_t esp_random(void) { static atomic_uint n; return atomic_fetch_add(&n, 1); }
cable_link_stats_t cable_link_stats(void) { return (cable_link_stats_t){0}; }
void cable_link_sender(cable_sender_t who) { (void)who; }
void cable_link_sender_max_take(uint32_t max_us[CABLE_SENDERS]) { memset(max_us, 0, CABLE_SENDERS * sizeof max_us[0]); }
uint32_t cable_link_send_max_take(void) { return 0; }
uint32_t pro_cable_seq_gaps(void) { return 0; }
void pro_cable_counters(uint32_t *bad, uint32_t *unknown) { *bad = *unknown = 0; }

// ---- the cable: what leaves the Pro. Now and then the link takes nothing. ------------------------------------------------
static bool leaves(void) { CHECK(t_depth == 0); return rnd() % 32 != 0; }
static atomic_int g_next, g_library = -1;
static atomic_uint g_library_id;
bool pro_cable_chief(const char *op, const char *what) { (void)what; if (!strcmp(op, "next")) atomic_store(&g_next, 1); return leaves(); }
static pthread_mutex_t g_line_lock = PTHREAD_MUTEX_INITIALIZER;
static char g_line[ID_MAX];   // the agent whose tile they pressed last
bool pro_cable_line(const char *op, const char *to)
{
    CHECK(to[0] && strcmp(op, "over"));
    pthread_mutex_lock(&g_line_lock);
    snprintf(g_line, sizeof g_line, "%s", to);
    pthread_mutex_unlock(&g_line_lock);
    return pro_cable_chief(op, to);
}
bool pro_cable_connected(void) { return true; }
bool pro_cable_send_open(const char *id, const char *row, bool swipe) { (void)id; (void)row; (void)swipe; return leaves(); }
bool pro_cable_send_notif_read(const char *a, const char *t) { (void)a; (void)t; return leaves(); }
bool pro_cable_request_library(int offset, uint32_t request) { atomic_store(&g_library_id, request); atomic_store(&g_library, offset); return leaves(); }
bool pro_cable_library_supported(void) { return true; }
bool pro_cable_needs_text(const char *id) { (void)id; return leaves(); }
bool pro_cable_needs_ignore_supported(void) { return true; }
bool pro_cable_needs_ignore(const char *id) { (void)id; return leaves(); }
bool pro_cable_needs_pick(const char *id, const char *key) { (void)id; (void)key; return leaves(); }
bool pro_cable_clarify(const char *id, const char *request) { (void)id; (void)request; return leaves(); }

// ---- the recorder (pro_recorder.h) and the speaker, each with the task that does its work ----------------------------------
static pthread_mutex_t g_rec_lock = PTHREAD_MUTEX_INITIALIZER;
static char g_upload[24], g_agent[ID_MAX];
static atomic_bool g_rec_active, g_recording, g_rec_stop, g_mic, g_mic_tried, g_speaking_now;
static atomic_int g_replies;   // clips sent whole, waiting for the computer's word on them
bool pro_rec_init(void) { return true; }
bool pro_rec_start(const char *agent, const char *lang, const char *upload, const char *reply, const char *to)
{
    (void)lang; (void)reply; (void)to;
    CHECK(t_depth == 0);
    if (atomic_load(&g_rec_active)) return false;
    pthread_mutex_lock(&g_rec_lock);
    snprintf(g_upload, sizeof g_upload, "%s", upload);
    snprintf(g_agent, sizeof g_agent, "%s", agent);
    pthread_mutex_unlock(&g_rec_lock);
    atomic_store(&g_mic_tried, false);
    atomic_store(&g_rec_stop, false);
    atomic_store(&g_recording, true);
    atomic_store(&g_rec_active, true);
    return true;
}
bool pro_rec_next(const char *upload)
{
    CHECK(t_depth == 0);
    if (!atomic_load(&g_recording) || atomic_load(&g_rec_stop)) return false;
    pthread_mutex_lock(&g_rec_lock);
    snprintf(g_upload, sizeof g_upload, "%s", upload);
    pthread_mutex_unlock(&g_rec_lock);
    return true;
}
bool pro_rec_turns(void) { return false; }
void pro_rec_stop(void) { atomic_fetch_add(&g_replies, 1); atomic_store(&g_rec_stop, true); }
void pro_rec_abort(bool quiet) { (void)quiet; atomic_store(&g_rec_stop, true); }
void pro_rec_cancel(const char *upload) { (void)upload; CHECK(t_depth == 0); atomic_store(&g_rec_stop, true); }
bool pro_rec_active(void) { return atomic_load(&g_rec_active); }
bool pro_rec_recording(void) { return atomic_load(&g_recording); }
bool pro_rec_mic_tried(void) { return atomic_load(&g_mic_tried); }
bool pro_rec_speaking(void) { return atomic_load(&g_speaking_now); }
bool pro_rec_voice(void) { return atomic_load(&g_speaking_now); }
void pro_rec_word(void) {}
unsigned pro_rec_level(void) { return atomic_load(&g_speaking_now) ? 900 : 0; }
void pro_rec_person(unsigned level) { (void)level; }
unsigned pro_rec_near(void) { return atomic_load(&g_speaking_now) ? 0 : 500; }
unsigned pro_rec_since(void) { return 500; }
unsigned pro_rec_loudness(void) { return 60; }
bool audio_capture_init(void) { return true; }

static atomic_bool g_stop;
static void *recorder(void *seed)
{
    t_rnd = (uint32_t)(uintptr_t)seed;
    while (!atomic_load(&g_stop)) {
        if (!atomic_load(&g_rec_active)) { nap(200); continue; }
        nap(300 + rnd() % 1500);   // the codec opens
        atomic_store(&g_mic, true);
        atomic_store(&g_mic_tried, true);
        while (!atomic_load(&g_rec_stop) && !atomic_load(&g_stop)) {
            atomic_store(&g_speaking_now, rnd() % 3 == 0);
            nap(500 + rnd() % 4000);
        }
        atomic_store(&g_speaking_now, false);
        nap(rnd() % 1000);
        atomic_store(&g_mic, false);
        atomic_store(&g_recording, false);
        atomic_store(&g_rec_active, false);
    }
    return NULL;
}

static const int16_t *_Atomic g_clip;
static atomic_uint g_have, g_heard, g_volume;
static atomic_bool g_speaking, g_whole, g_silenced, g_played, g_chime, g_busy;
bool audio_speaking(void) { return atomic_load(&g_speaking); }
bool audio_played(void) { return !audio_speaking() && atomic_load(&g_played); }
void audio_silence(void) { atomic_store(&g_silenced, true); }
void audio_speech_volume(unsigned percent) { if (percent > 100) abort(); atomic_store(&g_volume, percent); }
bool audio_beep_active(void) { return atomic_load(&g_busy); }
void audio_beep(void) { if (!audio_speaking()) atomic_store(&g_chime, true); }
void audio_chime(void) { audio_beep(); }
unsigned audio_speech_level(void) { return 40; }
bool audio_speech_waits(void) { return rnd() % 8 == 0; }
bool audio_speech_ready(void) { return rnd() % 8 != 0; }
void audio_speak_more(uint32_t count, bool whole) { atomic_store(&g_have, count); atomic_store(&g_whole, whole); }
bool audio_speak(const int16_t *samples, uint32_t count, bool whole)
{
    if (atomic_load(&g_mic) || audio_speaking() || audio_beep_active()) return false;
    atomic_store(&g_clip, samples);
    atomic_store(&g_played, false);
    atomic_store(&g_silenced, false);
    audio_speak_more(count, whole);
    atomic_store(&g_speaking, true);
    return true;
}
// audio_capture.c's play_words, but for the sound: the clip may still be coming as it plays.
static bool speak(void)
{
    const int16_t *clip = atomic_load(&g_clip);
    unsigned at = 0, dry = 0;
    while (!atomic_load(&g_silenced) && !atomic_load(&g_mic)) {
        const bool whole = atomic_load(&g_whole);
        const unsigned have = atomic_load(&g_have);
        if (whole && at == have) return true;
        if (!whole && have - at < 320) {
            if (dry >= SPEECH_DRY_MS) return false;
            dry += 10;
            nap(10 * 1000 / SPEED);
            continue;
        }
        dry = 0;
        const unsigned to = have - at < 320 ? have : at + 320;
        for (; at < to; at++) CHECK(clip[at] == clip[0]);   // one clip, whole: the next one waits for the buffer
        nap(20 * 1000 / SPEED);
    }
    return false;
}
static void *speaker(void *seed)
{
    t_rnd = (uint32_t)(uintptr_t)seed;
    while (!atomic_load(&g_stop)) {
        const bool words = audio_speaking();
        if (!words && !atomic_exchange(&g_chime, false)) { nap(100); continue; }
        atomic_store(&g_busy, true);
        if (!words) {
            nap(380 * 1000 / SPEED);
        } else {
            const bool played = speak();
            atomic_fetch_add(&g_heard, played);
            atomic_store(&g_played, played);
            atomic_store(&g_speaking, false);
        }
        atomic_store(&g_busy, false);
    }
    return NULL;
}

// ---- the render task ---------------------------------------------------------------------------------------------------
static atomic_uint g_passes;
static void *render(void *seed)
{
    t_rnd = (uint32_t)(uintptr_t)seed;
    while (!atomic_load(&g_stop)) {
        const uint32_t wake = pro_app_render_pass();
        CHECK(t_depth == 0 && wake >= 1 && wake <= 1000);
        atomic_fetch_add(&g_passes, 1);
        nap((wake > 40 ? 40 : wake) * 1000 / SPEED);
    }
    return NULL;
}

// ---- the finger ----------------------------------------------------------------------------------------------------------
static void contact(int x0, int y0, int x1, int y1, unsigned ms)
{
    enum { STEPS = 6 };
    for (int i = 0; i < STEPS; i++) {
        if (!pro_app_touch(true, x0 + (x1 - x0) * i / (STEPS - 1), y0 + (y1 - y0) * i / (STEPS - 1))) return;   // it only woke the glass
        nap(ms * 1000 / SPEED / STEPS);
    }
    (void)pro_app_touch(false, x1, y1);
}
static void *finger(void *seed)
{
    t_rnd = (uint32_t)(uintptr_t)seed;
    while (!atomic_load(&g_stop)) {
        const int x = (int)(rnd() % 720), y = (int)(rnd() % 720);
        if (pro_app_asleep()) pro_app_wake(PRO_WAKE_TOUCH);
        switch (rnd() % 10) {
        case 0: contact(610, 330, 110, 330, 160); break;            // to the screen on the right
        case 1: contact(110, 330, 610, 330, 160); break;            // to the one on the left
        case 2: contact(360, 480, 366, 300, 180); break;            // a stroke up
        case 3: contact(360, 350, 362, 352, 1300); break;           // a hold
        case 4: contact(330, 560, 330, 120, 160); break;            // a scroll, of the tiles or of the decisions
        case 5: contact(630, 45, 120, 45, 160); break;              // the names above the grid
        case 6: contact(x, y, x, y, 80); break;
        case 7: contact(360, 330, 360, 330, 80); break;
        case 8: contact(664, 42, 664, 42, 80); break;               // a name over Live
        case 9: if (rnd() % 4 == 0) pro_app_button_press(); else if (rnd() % 8 == 0) pro_app_button_hold(); else pro_app_touch_cancel(); break;
        }
        CHECK(t_depth == 0);
        nap(rnd() % 3 ? 1000 + rnd() % 20000 : rnd() % 300000);   // a burst of touches, then up to six seconds of the board's
    }
    return NULL;
}

// ---- the computer ----------------------------------------------------------------------------------------------------------
static char g_ids[120][ID_MAX];
static uint32_t g_clip_id;
static uint8_t g_bytes[4096];
// In pieces, as the voice makes them: late now and then, at times too late, and the end said with its last sound or alone.
static void say(bool answer, const char *to)   // to: the agent whose line of Live it is, "" for Chief
{
    const uint32_t id = ++g_clip_id, length = 2u * (1 + rnd() % 24000);
    const bool alone = rnd() % 2;
    char about[8];
    snprintf(about, sizeof about, "d%u", (unsigned)(rnd() % 60));
    pro_app_chief_say(id, answer, about, !to[0] && rnd() % 4 == 0, to);
    const int16_t tone = (int16_t)(id % 30000);
    for (int i = 0; i < 2048; i++) memcpy(g_bytes + i * 2, &tone, 2);
    for (uint32_t at = 0; !atomic_load(&g_stop);) {
        const unsigned n = length - at < sizeof g_bytes ? length - at : (unsigned)sizeof g_bytes;
        const bool last = at + n == length && (!alone || !n);
        if (last) pro_app_chief_say(id, answer, about, !to[0] && rnd() % 4 == 0, to);
        const int held = pro_app_chief_audio(id, at, last ? length : 0, g_bytes, n);
        CHECK(held == -1 || (held >= 0 && held <= (int)length && held % 2 == 0));
        if (held < 0 || (last && held == (int)length)) return;
        if ((uint32_t)held == at) nap(500);   // the clip before it still leaves the speaker: the same bytes again
        at = (uint32_t)held;
        if (rnd() % 4 == 0) nap(rnd() % 1500);
        if (rnd() % 12 == 0) nap(rnd() % (4500 * 1000 / SPEED));
        if (rnd() % 60 == 0) nap(26000 * 1000 / SPEED);   // too late
    }
}
static void somebody_says(bool answer)   // Chief, mostly the agent whose line they are on, now and then another
{
    char to[ID_MAX] = "";
    const uint32_t whose = rnd() % 8;
    if (whose == 7) snprintf(to, sizeof to, "%s", g_ids[rnd() % 120]);
    else if (whose > 2) {
        pthread_mutex_lock(&g_line_lock);
        snprintf(to, sizeof to, "%s", g_line);
        pthread_mutex_unlock(&g_line_lock);
    }
    say(answer, to);
}
static void turn_was(void)   // for the agent whose line it was on, or of the light
{
    char to[ID_MAX];
    pthread_mutex_lock(&g_line_lock);
    snprintf(to, sizeof to, "%s", rnd() % 3 ? g_line : "");
    pthread_mutex_unlock(&g_line_lock);
    pro_app_chief_end(to, rnd() % 2);
}
static void roster(void)
{
    static pro_agent_row_t rows[40];
    const int n = 1 + (int)(rnd() % 40), first = (int)(rnd() % 80);
    for (int i = 0; i < n; i++)
        rows[i] = (pro_agent_row_t){g_ids[first + i], g_ids[first + i], i % 3 ? "codex" : "claude", "m", "Mac", "harness", rnd() % 9 ? 0 : POD_CAP_V};
    pro_app_agents(rows, n, false, true);
    static cable_swarm_t tabs[4];
    static cable_swarm_members_t members;
    memset(tabs, 0, sizeof tabs);
    memset(&members, 0, sizeof members);
    for (int t = 0; t < 4; t++) {
        snprintf(tabs[t].id, SWARM_ID_MAX, "tab-%d", t);
        snprintf(tabs[t].name, CABLE_NAME_MAX, "Team %d", t);
        members.count[t] = (uint8_t)(rnd() % 12);
        for (int k = 0; k < members.count[t]; k++) snprintf(members.id[t][k], ID_MAX, "%s", g_ids[(first + t * 9 + k) % 120]);
        tabs[t].agents = tabs[t].panes = members.count[t];
    }
    pro_app_swarms(tabs, (int)(rnd() % 5), &members, "tab-1", NULL, 0);
    static const cable_app_t line[] = {{"harness", "Harness", 9, 0, 0}, {"codex", "Codex", 3, 0, 0}, {"orca", "Orca", 1, 0, 0}};
    pro_app_apps(line, (int)(rnd() % 4), "");
}
static void decide(void)   // a list as long as it may be, in pages, some of it new, some of it gone, in another order
{
    static decision_t rows[12];
    const int total = (int)(rnd() % (DEC_MAX + 1)), first = (int)(rnd() % 12);
    for (int at = 0; at == 0 || at < total; at += 12) {
        const int n = total - at < 12 ? total - at : 12;
        for (int i = 0; i < n; i++) {
            memset(&rows[i], 0, sizeof rows[i]);
            snprintf(rows[i].id, sizeof rows[i].id, "d%d", (first + (at + i) * 7) % 60);
            snprintf(rows[i].topic, sizeof rows[i].topic, "Topic %d", at + i);
            snprintf(rows[i].agent, sizeof rows[i].agent, "Agent %d", i);
            rows[i].urgent = rnd() % 5 == 0;
        }
        static const char *const mode[] = {"advice", "auto", "ask", NULL};
        if (rnd() % 20) pro_app_chief_list(total, at, rows, n, mode[rnd() % 4]);   // now and then one is lost
    }
}
static void questions(void)
{
    static ht_need_t rows[4];
    memset(rows, 0, sizeof rows);
    const int n = (int)(rnd() % 5);
    for (int i = 0; i < n; i++) {
        snprintf(rows[i].id, sizeof rows[i].id, "n%d", i);
        snprintf(rows[i].agent, sizeof rows[i].agent, "%s", g_ids[rnd() % 120]);
        snprintf(rows[i].text, sizeof rows[i].text, "Ship it?");
        rows[i].kind = rnd() % 2 ? HT_NEED_CARD : HT_NEED_PANE;
        rows[i].act = HT_NEED_VOICE;
        rows[i].ring = rnd() % 4 == 0;
    }
    pro_app_needs(rows, n);
}
static void welcome(void)
{
    pro_app_needs_on(true, false);
    if (rnd() % 4) (void)pro_app_chief_ready(rnd() % 4, rnd() % 2);
    roster();
}
static void *computer(void *seed)
{
    t_rnd = (uint32_t)(uintptr_t)seed;
    while (!atomic_load(&g_stop)) {
        bool ok = false;
        const char *over;
        (void)pro_app_chief_played(&ok, &over);   // every turn of the reader
        const char *id = g_ids[rnd() % 120];
        switch (rnd() % 26) {
        case 0: decide(); break;
        case 1: case 2: somebody_says(false); break;
        case 3: case 4: case 5: somebody_says(true); break;
        case 6: if (rnd() % 2) pro_app_chief_heard(rnd() % 4 == 0, rnd() % 3 == 0); else turn_was(); break;
        case 7: {
            char took[8];
            snprintf(took, sizeof took, "d%u", (unsigned)(rnd() % 60));
            pro_app_chief_sent(rnd() % 2 ? took : "", rnd() % 2 ? "" : id);
            pro_app_chief_volume((int)(rnd() % 101));
            if (rnd() % 8 == 0) pro_app_chief_over();
            break;
        }
        case 8: { const char *order[] = {id, g_ids[3], g_ids[9]}; pro_app_chief_keys(order, 3); break; }
        case 24: case 25: { const char *green[] = {id, g_ids[5], g_ids[rnd() % 120]}; pro_app_chief_news(green, (int)(rnd() % 4)); break; }
        case 9: if (rnd() % 6 == 0) pro_app_chief_gone(); else (void)pro_app_chief_ready(rnd() % 4, rnd() % 2); break;
        case 10: case 11: case 12:
            if (atomic_exchange(&g_replies, 0)) pro_app_voice_result(rnd() % 6 ? PRO_VOICE_OK : PRO_VOICE_ERROR, rnd() % 2 ? "" : id, NULL);
            break;
        case 13: roster(); break;
        case 14: questions(); break;
        case 15: { static const char *const kinds[] = {"started", "activity", "step", "done", "error"}; pro_app_turn(id, kinds[rnd() % 5], "Reading files", -1); break; }
        case 16: pro_app_summary(id, "done", "All 41 tests pass.", NULL, rnd() % 2, (pod_tier_t)(rnd() % 3)); break;
        case 17: pro_app_question(id, "r1", "Run the migration?", rnd() % 2); break;
        case 18: pro_app_question_close(id, "r1"); break;
        case 19: pro_app_focus(id); break;
        case 20: {
            const int at = atomic_exchange(&g_library, -1);
            static const char *const apps[] = {"", "codex", "orca", NULL};
            pro_library_row_t row = {id, "Lib", "claude", "Mac", "working", 30, apps[rnd() % 4], rnd() % 9 ? 0 : POD_CAP_V};
            if (at >= 0) pro_app_library(&row, 1, at, at + 1);
            break;
        }
        case 21: if (rnd() % 3 == 0) { pro_app_host_sleep(); nap(rnd() % 4000); pro_app_host_wake(); } break;
        case 22: if (rnd() % 8 == 0) { pro_app_chief_disconnect(rnd() % 2); nap(rnd() % 3000); if (rnd() % 2) pro_app_relink(); else { pro_app_link(false, NULL); pro_app_link(true, "Mac"); } welcome(); } break;
        case 23: if (rnd() % 16 == 0 && pro_app_begin_update_gate()) { nap(rnd() % 3000); pro_app_end_update_gate(); } break;
        }
        CHECK(t_depth == 0);
        nap(rnd() % 4000);
    }
    return NULL;
}

static void on_alarm(int sig) { (void)sig; const char m[] = "stress_pro_app: HANG\n"; (void)!write(2, m, sizeof m - 1); abort(); }

// ---- one plain talk, after all that ---------------------------------------------------------------------------------------
static bool until(bool (*met)(void), const char *what)
{
    for (int i = 0; i < 500; i++) {
        bool ok;
        const char *over;
        (void)pro_app_chief_played(&ok, &over);
        (void)pro_app_render_pass();
        if (met()) return true;
        nap(1000);
    }
    const struct pod_chief *c = &pro_app_test_pod()->model.chief;
    fprintf(stderr, "stress_pro_app: after the storm: %s (ready %d quiet %d talk %d recording %d thinking %d speaking %d heard %d, voice %d waiting %d, screen %d, mic %d)\n",
            what, c->ready, c->quiet, c->talk, c->recording, c->thinking, c->speaking, c->heard_at != 0, pro_voice_open(), pro_voice_waiting(),
            pro_app_test_pod()->nav.screen, atomic_load(&g_mic));
    return false;
}
// Long enough after the one before to be one of its own; no sleep between the two: on a busy machine it could last long enough to be a hold.
static void tap(void) { nap(POD_TWICE_MS * 1100 / SPEED); (void)pro_app_touch(true, 360, 330); (void)pro_app_touch(false, 360, 330); }
#define C (pro_app_test_pod()->model.chief)
static bool rests(void) { return C.ready && pro_app_test_pod()->nav.screen == POD_LIGHT && pro_app_test_pod()->back == POD_LIGHT && !C.talk && !C.recording && !C.thinking && !C.speaking && !pro_voice_open() && !atomic_load(&g_mic) && !audio_beep_active(); }
static bool listens(void) { return C.recording && atomic_load(&g_mic); }
static bool hears(void) { return C.heard_at || C.thinking; }
static bool thinks(void) { return C.thinking && pro_voice_waiting(); }
static bool speaks(void) { return C.speaking; }

int main(int argc, char **argv)
{
    const unsigned seconds = argc > 1 ? (unsigned)atoi(argv[1]) : 4, seed = argc > 2 ? (unsigned)atoi(argv[2]) : 1;
    signal(SIGALRM, on_alarm);
    alarm(seconds + 40);
    t_rnd = seed;
    for (int i = 0; i < 120; i++) snprintf(g_ids[i], ID_MAX, "%08x-22d4-49d5-8fd6-%012x", 0xb4bf0000u + (unsigned)i, i * 7919);
    CHECK(pro_voice_init());
    pro_app_start();
    pro_app_link(true, "Mac");
    welcome();
    void *(*const tasks[])(void *) = {computer, finger, render, speaker, recorder};
    pthread_t t[5];
    for (unsigned i = 0; i < 5; i++) CHECK(!pthread_create(&t[i], NULL, tasks[i], (void *)(uintptr_t)(seed * 31 + i + 1)));
    sleep(seconds);
    // The person cuts most clips off, and by chance all of so few seconds' (3 of 18 runs of 6 s): on until one was heard to its end.
    for (int i = 0; i < 30 && !atomic_load(&g_heard); i++) sleep(1);
    atomic_store(&g_stop, true);
    for (int i = 0; i < 3; i++) pthread_join(t[i], NULL);
    pthread_join(t[3], NULL);
    pthread_join(t[4], NULL);
    printf("stress_pro_app: %u s with 5 tasks, %u passes, %u clips heard whole\n", seconds, atomic_load(&g_passes), atomic_load(&g_heard));
    CHECK(atomic_load(&g_passes) > 20 && atomic_load(&g_heard) > 0);

    atomic_store(&g_stop, false);
    for (int i = 3; i < 5; i++) CHECK(!pthread_create(&t[i], NULL, tasks[i], (void *)(uintptr_t)(seed + i)));
    pro_app_link(false, NULL);
    pro_app_link(true, "Mac");
    if (pro_app_asleep()) pro_app_wake(PRO_WAKE_TOUCH);
    (void)pro_app_chief_ready(true, true);
    if (C.quiet) contact(360, 350, 360, 350, 1400);
    // From wherever they are to the light; a talk is over by it, and then the glass goes back to where that began.
    for (int i = 0; i < 6 && !rests(); i++) {
        pro_app_button_press();
        for (int k = 0; k < 700 && !rests(); k++) { (void)pro_app_render_pass(); nap(1000); }
    }
    CHECK(until(rests, "the light does not rest"));
    tap();
    CHECK(until(listens, "a tap does not open the microphone"));
    CHECK(until(hears, "it does not hear them"));
    if (C.recording) tap();   // unless a pause did it
    CHECK(until(thinks, "a second tap does not end the words"));
    pro_app_voice_result(PRO_VOICE_OK, "", NULL);
    g_clip_id = 900000;
    say(true, "");
    CHECK(until(speaks, "the answer is not spoken"));
    atomic_store(&g_stop, true);
    for (int i = 3; i < 5; i++) pthread_join(t[i], NULL);
    puts("stress_pro_app: and a plain talk works after it");
    return 0;
}
