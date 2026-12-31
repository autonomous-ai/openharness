// Host test for pro_cable (main/cable/pro_cable.c): framed JSON in, pro_app_* calls out. Built against the real
// cJSON from $IDF_PATH/components/json/cJSON, the real cable_json_guard, cable_features, cable_machines and
// a recording stub of pro_app_api.h and a stub cable_link (see run.sh for the flags).
#define _GNU_SOURCE
#include <assert.h>
#include <limits.h>
#include <pthread.h>
#include <setjmp.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "cable/pro_cable.h"
#include "cJSON.h"
#include "cable_features.h"
#include "cable_frame.h"
#include "cable_json_guard.h"
#include "cable_link.h"
#include "esp_app_desc.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "pod/pod_model.h"
#include "pro_app_api.h"
#include "sys/device_mac.h"
#include "task_stacks.h"
#include "sys/last_words.h"
#include "esp_task_wdt.h"
#include "board/board.h"
#include "board/power.h"
#include "sys/config_store.h"
#include "sys/fw_update.h"

// run.sh builds this test twice: as the Pro builds pro_cable.c, and as the Max does (CABLE_BOARD "max").
#ifndef CABLE_BOARD
#define CABLE_BOARD "pro"
#endif

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

// ---- the recorder --------------------------------------------------------------------------------------
enum { EV_STATS, EV_LINK, EV_AGENTS, EV_SWARMS, EV_LIBRARY, EV_CONTEXT, EV_TURN, EV_SUMMARY, EV_QUESTION, EV_QCLOSE, EV_FOCUS,
       EV_VOICE, EV_MACHINES, EV_NREPLACE, EV_NSEEN, EV_APPS, EV_NEEDS, EV_NTEXT, EV_CLARIFY, EV_RELINK, EV_TOAST, EV_WAKE, EV_SLEEP,
       EV_CHIEF };
typedef struct { int kind; char id[64]; char a[2400], b[2400], c[2400], d[128]; long n1, n2, n3, n4, n5; } ev_t;
#define EV_MAX 64
static ev_t evs[EV_MAX];
static int nev;
static cable_swarm_t rec_swarms[SWARMS_MAX];
static cable_swarm_members_t rec_members;
static cable_tile_t rec_tiles[SWARM_TILES_MAX];
static char rec_agent_ids[POD_AGENTS_MAX][ID_MAX];
static char rec_agent_hosts[POD_AGENTS_MAX][16];
static uint8_t rec_agent_caps_off[POD_AGENTS_MAX];
static cable_app_t rec_apps[CABLE_APPS_MAX];

static ev_t *add(int kind, const char *id)
{
    CHECK(nev < EV_MAX);
    ev_t *e = &evs[nev++];
    memset(e, 0, sizeof *e);
    e->kind = kind;
    snprintf(e->id, sizeof e->id, "%s", id ? id : "<null>");
    return e;
}
static void put(char *dst, const char *s) { snprintf(dst, 2400, "%s", s ? s : "<null>"); }

void pro_app_link(bool up, const char *machine) { ev_t *e = add(EV_LINK, NULL); e->n1 = up; put(e->a, machine); }
void pro_app_relink(void) { add(EV_RELINK, NULL); }
void pro_app_agents(const pro_agent_row_t *rows, int n, bool machine_view, bool tab_open)
{
    ev_t *e = add(EV_AGENTS, NULL);
    e->n1 = n; e->n2 = machine_view; e->n3 = tab_open;
    for (int i = 0; i < n && i < POD_AGENTS_MAX; i++) {
        snprintf(rec_agent_ids[i], ID_MAX, "%s", rows[i].id);
        snprintf(rec_agent_hosts[i], sizeof rec_agent_hosts[i], "%s", rows[i].host ? rows[i].host : "");
        rec_agent_caps_off[i] = rows[i].caps_off;
    }
    if (n > 0) { put(e->a, rows[0].name); put(e->b, rows[0].machine); put(e->c, rows[0].engine); }
}
void pro_app_swarms(const cable_swarm_t *items, int n, const cable_swarm_members_t *members, const char *selected,
                    const cable_tile_t *tiles, int tile_n)
{
    ev_t *e = add(EV_SWARMS, NULL);
    e->n1 = n; e->n2 = members != NULL; e->n3 = tile_n;
    put(e->a, selected);
    memcpy(rec_swarms, items, (size_t)n * sizeof *items);
    if (members) memcpy(&rec_members, members, sizeof rec_members);
    memcpy(rec_tiles, tiles, (size_t)tile_n * sizeof *tiles);
}
static struct { unsigned mv, volume; bool took; } port;   // what the speaker says of it; mv 0: it does not know yet
bool audio_supply(unsigned *mv, unsigned *volume, bool *took_power) { *mv = port.mv; *volume = port.volume; *took_power = port.took; return port.mv != 0; }
static char lib_app[12][16];
static uint8_t lib_off[12];
void pro_app_library(const pro_library_row_t *rows, int count, int offset, int total)
{
    ev_t *e = add(EV_LIBRARY, NULL);
    e->n1 = count; e->n2 = offset; e->n3 = total;
    if (count > 0) { put(e->a, rows[0].name); put(e->b, rows[0].machine); put(e->c, rows[0].status); e->n4 = rows[0].age_s; }
    for (int i = 0; i < count && i < 12; i++) { snprintf(lib_app[i], sizeof lib_app[i], "%s", rows[i].app); lib_off[i] = rows[i].caps_off; }
}
void pro_app_context(const char *id, const char *machine, const char *project, const char *branch, const char *engine)
{
    ev_t *e = add(EV_CONTEXT, id); put(e->a, machine); put(e->b, project); put(e->c, branch); (void)engine;
}
void pro_app_turn(const char *id, const char *kind, const char *text, int elapsed_s)
{
    ev_t *e = add(EV_TURN, id); put(e->a, kind); put(e->b, text); e->n1 = elapsed_s;
}
void pro_app_turn_stats(const char *id, int passed, int failed, int commits, int tokens_in, int tokens_out)
{
    ev_t *e = add(EV_STATS, id); e->n1 = passed; e->n2 = failed; e->n3 = commits; e->n4 = tokens_in; e->n5 = tokens_out;
}
void pro_app_summary(const char *id, const char *text, const char *recap, const char *full, bool restore, pod_tier_t tier)
{
    ev_t *e = add(EV_SUMMARY, id); put(e->a, text); put(e->b, recap); put(e->c, full); e->n1 = restore; e->n2 = tier;
}
void pro_app_notif_replace(const pro_notif_row_t *rows, int n)
{
    ev_t *e = add(EV_NREPLACE, NULL); e->n1 = n;
    if (n > 0) { put(e->a, rows[0].agent_id); put(e->b, rows[0].summary); put(e->c, rows[0].token); }
    if (n > 1) snprintf(e->d, sizeof e->d, "%s", rows[n - 1].token);
}
void pro_app_notif_seen(const char *id, const char *token)
{
    ev_t *e = add(EV_NSEEN, id); put(e->a, token ? token : "(none)");
}
void pro_app_question(const char *id, const char *request, const char *text, bool list)
{
    ev_t *e = add(EV_QUESTION, id); (void)request; put(e->a, text); e->n1 = list;
}
void pro_app_question_close(const char *id, const char *request) { ev_t *e = add(EV_QCLOSE, id); put(e->a, request); }
void pro_app_focus(const char *id) { add(EV_FOCUS, id); }
void pro_app_voice_result(int kind, const char *text, const char *upload_id)
{
    ev_t *e = add(EV_VOICE, upload_id); e->n1 = kind; put(e->a, text);
}
void pro_app_toast(const char *text) { ev_t *e = add(EV_TOAST, NULL); put(e->a, text); }
void pro_app_machines(const cable_machine_t *rows, int count, const char *selected)
{
    ev_t *e = add(EV_MACHINES, NULL); e->n1 = count; put(e->a, selected);
    if (count > 0) put(e->b, rows[0].name);
}
void pro_app_apps(const cable_app_t *rows, int n, const char *shown)
{
    ev_t *e = add(EV_APPS, NULL); e->n1 = n; put(e->a, shown);
    memcpy(rec_apps, rows, (size_t)n * sizeof *rows);
}
// Outside evs[]: every welcome calls it, and the checks that a welcome makes one EV_LINK stay as they are.
static int apps_switch_calls, apps_switch_at;
static bool apps_switch_on;
void pro_app_apps_switch(bool on) { apps_switch_calls++; apps_switch_on = on; apps_switch_at = nev; }
// The same for needs_on, which every welcome calls too.
static int needs_on_calls, needs_on_at;
static bool needs_on_needs, needs_on_text;
void pro_app_needs_on(bool needs, bool text) { needs_on_calls++; needs_on_needs = needs; needs_on_text = text; needs_on_at = nev; }
// The first screen's hint, outside evs[] as well: any reader tick may change it.
static int hint_calls;
static pod_link_hint_t hint_now;
void pro_app_link_hint(pod_link_hint_t hint) { hint_calls++; hint_now = hint; }
static ht_need_t rec_needs[HT_NEEDS_MAX];
void pro_app_needs(const ht_need_t *rows, int count)
{
    ev_t *e = add(EV_NEEDS, NULL); e->n1 = count;
    CHECK(count >= 0 && count <= HT_NEEDS_MAX);
    memcpy(rec_needs, rows, (size_t)count * sizeof *rows);
}
void pro_app_needs_text(const char *id, const char *text) { ev_t *e = add(EV_NTEXT, id); put(e->a, text); }
void pro_app_clarify_result(const char *id, const char *request, bool ok, const char *message)
{
    ev_t *e = add(EV_CLARIFY, id); put(e->a, request); put(e->b, message); e->n1 = ok;
}
// Chief (chief.md), in evs[] by the frame's name; what the app answers is the test's to set.
static int chief_next = 4096;
static struct { uint32_t id; bool ok; const char *by; } chief_over;   // a clip that ended on the speaker, told at the next tick, and a talk with it
static ev_t *chief(const char *what) { return add(EV_CHIEF, what); }
void pro_app_chief_ready(bool lines, bool overs) { chief("ready")->n1 = lines + 2 * overs; }
void pro_app_chief_gone(void) { chief("gone"); }
static char chief_about[32], chief_took[32], chief_to[ID_MAX];   // chief_to: whose line of Live
void pro_app_chief_say(uint32_t id, bool answer, const char *about, bool ends, const char *to)
{
    ev_t *e = chief("say"); e->n1 = id; e->n2 = answer; e->n3 = ends;
    snprintf(chief_about, sizeof chief_about, "%s", about);
    snprintf(chief_to, sizeof chief_to, "%s", to);
}
void pro_app_chief_end(const char *to, bool renews) { ev_t *e = chief("end"); e->n1 = renews; snprintf(e->a, sizeof e->a, "%s", to); }
void pro_app_chief_heard(bool over, bool hold) { chief(over ? "heard over" : hold ? "heard hold" : "heard"); }
void pro_app_chief_sent(const char *decision, const char *to)
{
    chief("sent");
    snprintf(chief_took, sizeof chief_took, "%s", decision);
    snprintf(chief_to, sizeof chief_to, "%s", to);
}
void pro_app_chief_over(void) { chief("over"); }
static decision_t chief_rows[12];
static char chief_mode[12];
void pro_app_wall(uint32_t epoch_s) { chief("clock")->n1 = epoch_s; }
void pro_app_chief_list(int total, int at, const decision_t *rows, int n, const char *mode)
{
    ev_t *e = chief("list"); e->n1 = total; e->n2 = at; e->n3 = n;
    snprintf(chief_mode, sizeof chief_mode, "%s", mode ? mode : "-");
    memcpy(chief_rows, rows, (size_t)n * sizeof *rows);
}
void pro_app_chief_volume(int percent) { chief("volume")->n1 = percent; }
static void chief_ids(const char *what, const char *const ids[], int n)
{
    ev_t *e = chief(what); e->n1 = n;
    if (n) { put(e->a, ids[0]); put(e->b, ids[n - 1]); }
}
void pro_app_chief_keys(const char *const ids[], int n) { chief_ids("keys", ids, n); }
void pro_app_chief_news(const char *const ids[], int n) { chief_ids("news", ids, n); }
int pro_app_chief_audio(uint32_t id, uint32_t offset, uint32_t total, const uint8_t *pcm, unsigned bytes)
{
    ev_t *e = chief("audio"); e->n1 = id; e->n2 = offset; e->n3 = total; e->n4 = bytes; e->n5 = bytes ? pcm[0] << 8 | pcm[bytes - 1] : 0;
    return chief_next;
}
uint32_t pro_app_chief_played(bool *ok, const char **over)
{
    const uint32_t id = chief_over.id;
    *ok = chief_over.ok; *over = chief_over.by;
    chief_over.id = 0; chief_over.by = NULL;
    return id;
}
static const bool PRO = sizeof CABLE_BOARD == sizeof "pro" && CABLE_BOARD[0] == 'p';
static int chief_drops, chief_restarts;   // outside evs[]: every end of a link calls it, and says whether another Harness is there already
void pro_app_chief_disconnect(bool restarted) { chief_drops++; chief_restarts += restarted; }
void pro_app_host_wake(void) { add(EV_WAKE, NULL); }
void pro_app_host_sleep(void) { add(EV_SLEEP, NULL); }

// ---- the hello task on a script (hello_run), on the kernel's own delay (1 ms ticks): a wake comes on the tick `t`
// after the one the task called in, a few µs late by an amount that varies wake to wake, as on the chip. Each wake
// applies the steps due by then and runs a reader tick, as the link's own task would between the hello task's wakes ----
typedef struct { int at_ms; int host; const char *frame; } hello_step_t;   // host: 1 there, 0 gone, -1 as it was
static int64_t now_us = 1000000;   // esp_timer_get_time
static TaskFunction_t hello_fn;
static jmp_buf hello_out;
static const hello_step_t *hello_script;
static int hello_steps, hello_next, hello_end_ms;
static int64_t hello_start_us;
static bool hello_running;
#define HELLOS_MAX 64
#define WAKES_MAX 128
// µs into the run: each hello sent (beside sent[], which holds 16), and each wake after the run's start (itself 0).
static int64_t hellos[HELLOS_MAX], wakes[WAKES_MAX];
static int nhellos, nwakes;

// ---- stubs for everything below pro_cable ---------------------------------------------------------------
static char sent[16][8192];
static int nsent;
bool cable_link_send(uint8_t type, const uint8_t *payload, size_t len)
{
    static const char hello_head[] = "{\"t\":\"hello\",";
    if (hello_running && type == CABLE_TYPE_JSON && len >= sizeof hello_head - 1 &&
        !memcmp(payload, hello_head, sizeof hello_head - 1) && nhellos < HELLOS_MAX)
        hellos[nhellos++] = now_us - hello_start_us;
    if (type == CABLE_TYPE_JSON && nsent < 16 && len < sizeof sent[0]) { memcpy(sent[nsent], payload, len); sent[nsent++][len] = 0; }
    return true;
}
static uint32_t link_corrupt;
void cable_link_counters(uint32_t *c, uint32_t *d) { *c = link_corrupt; *d = 0; }
static int updates_sent;   // re-asks the reader's send queue may shed (#5472)
bool cable_link_send_update(uint8_t type, const uint8_t *payload, size_t len)
{
    updates_sent++;
    return cable_link_send(type, payload, len);
}
static int nowait_sent;
bool cable_link_send_nowait(uint8_t type, const uint8_t *payload, size_t len)
{
    nowait_sent++;
    return cable_link_send(type, payload, len);
}
static int voice_sent;   // the voice sender's own path: its JSON and PCM in its order (#5475)
bool cable_link_send_voice(uint8_t type, const uint8_t *payload, size_t len)
{
    voice_sent++;
    return cable_link_send(type, payload, len);
}
bool cable_link_start(cable_frame_cb cb, cable_tick_cb tick, void *ctx) { (void)cb; (void)tick; (void)ctx; return true; }
void cable_link_set_log_framing(bool on) { (void)on; }
static int decoder_resets;
void cable_link_reset_decoder(void) { decoder_resets++; }
static bool host_present = true;   // the host is there unless a test unplugs it
bool cable_link_host_present(void) { return host_present; }
static int replugs;
void cable_link_replug(void) { replugs++; }
static bool rx_pending;     // part of a frame is in (test_cable_link covers when the real reader says so)
bool cable_link_rx_pending(void) { return rx_pending; }
int64_t esp_timer_get_time(void) { return now_us; }
const esp_app_desc_t *esp_app_get_description(void) { static const esp_app_desc_t d = { .version = "0.0.0" }; return &d; }
const board_t *board(void) { static const board_t b = { .name = "stub" }; return &b; }
bool device_mac_str(char *o, size_t n) { snprintf(o, n, "aa"); return true; }
void last_words_report(void) {}
static int power_reports;
void power_report(void) { power_reports++; }
void last_words_phase(lw_task_t t, const char *p) { (void)t; (void)p; }
void last_words_rx(uint32_t ms) { (void)ms; }
esp_err_t esp_task_wdt_add(void *t) { (void)t; return ESP_OK; }
esp_err_t esp_task_wdt_reset(void) { return ESP_OK; }
struct host_mutex { pthread_mutex_t m; };
SemaphoreHandle_t xSemaphoreCreateMutex(void) { struct host_mutex *m = malloc(sizeof *m); pthread_mutex_init(&m->m, NULL); return m; }
BaseType_t xSemaphoreTake(SemaphoreHandle_t m, TickType_t w) { (void)w; pthread_mutex_lock(&m->m); return pdTRUE; }
BaseType_t xSemaphoreGive(SemaphoreHandle_t m) { pthread_mutex_unlock(&m->m); return pdTRUE; }
BaseType_t xTaskCreate(TaskFunction_t f, const char *n, uint32_t s, void *a, unsigned p, TaskHandle_t *o)
{ hello_fn = f; (void)n; (void)s; (void)a; (void)p; (void)o; return pdPASS; }   // pro_cable creates one task: hello
void vTaskDelete(TaskHandle_t t) { (void)t; }
void vTaskDelay(TickType_t t)
{
    static const int64_t late_us[] = {9, 2, 6, 1};
    if (!hello_running) return;
    if (now_us - hello_start_us >= (int64_t)hello_end_ms * 1000) longjmp(hello_out, 1);   // the wake at end_ms has run
    CHECK(nwakes < WAKES_MAX);
    now_us = (now_us / 1000 + (int64_t)t) * 1000 + late_us[nwakes % 4];
    wakes[nwakes++] = now_us - hello_start_us;
    const int64_t ms = (now_us - hello_start_us) / 1000;
    for (; hello_next < hello_steps && hello_script[hello_next].at_ms <= ms; hello_next++) {
        const hello_step_t *s = &hello_script[hello_next];
        if (s->host >= 0) host_present = s->host;
        if (s->frame) pro_cable_on_frame(CABLE_FRAME_VERSION, CABLE_TYPE_JSON, (const uint8_t *)s->frame, strlen(s->frame), NULL);
    }
    pro_cable_tick(NULL);
}
uint32_t ulTaskNotifyTake(BaseType_t c, TickType_t w) { (void)c; (void)w; return 0; }
BaseType_t xTaskNotifyGive(TaskHandle_t t) { (void)t; return pdPASS; }

// ---- settings: an in-memory config_store and the panel ----
static uint8_t cfg_bright = 220, panel_level;
static bool cfg_muted = true;
static char cfg_lang[CFG_VLANG_MAX] = "en";
uint8_t config_load_brightness(void) { return cfg_bright; }
void config_save_brightness(uint8_t l) { cfg_bright = l; }
bool config_load_muted(void) { return cfg_muted; }
bool config_save_muted(bool m) { cfg_muted = m; return true; }
void config_load_voicelang(char *o, size_t n) { snprintf(o, n, "%s", cfg_lang); }
bool config_save_voicelang(const char *l) { snprintf(cfg_lang, sizeof cfg_lang, "%s", l); return true; }
void config_store_tick(void) {}
void pro_app_set_brightness(uint8_t level) { panel_level = level; }

// ---- fw_update recorders: this test is about ROUTING, so fw_update.c is not linked (its own test covers the logic) ----
static bool voice_is_open;
bool pro_voice_open(void) { return voice_is_open; }
static int voice_losts;
void pro_voice_link_lost(void) { voice_losts++; voice_is_open = false; }
static struct { int offers, slices, aborts, ticks; char version[32], sha[80], why[32]; int size; bool busy; size_t slice_len; uint8_t first; uint32_t now; } fw;
// What the gate says, how long the stubbed fw_update_* "block" (the slot erase, the read-back hash), what they answer.
static bool gate_ok = true, offer_accepts, offer_active;
static int gate_begins, gate_ends, confirms, confirm_downs, notes;
static uint32_t confirm_at;
static uint32_t confirm_since;   // as fw_update.c keeps it: the session's start (0 is never a start), 0 with none up
static int64_t block_us;
bool pro_app_begin_update_gate(void) { gate_begins++; return gate_ok; }
void pro_app_end_update_gate(void) { gate_ends++; }
void pro_app_note_update(void) { notes++; }
void fw_confirm_session_up(uint32_t ms) { confirms++; confirm_at = ms; confirm_since = ms ? ms : 1; }
void fw_confirm_session_down(void) { confirm_downs++; confirm_since = 0; }
// fw_confirm_due's session half: a cable session up for 30 s without a break.
static bool session_30s(uint32_t now_ms) { return confirm_since && now_ms - confirm_since >= 30000; }

// ---- the log: the cable objects' ESP_LOGI lines, and their ESP_LOGW lines marked "W: " (run.sh: HOST_ESP_LOG_HOOK) ----
#define LOG_LINES 8
static char log_ring[LOG_LINES][96];
static int log_count;
void host_esp_logi(const char *tag, const char *fmt, ...)
{
    (void)tag;
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(log_ring[log_count % LOG_LINES], sizeof log_ring[0], fmt, ap);
    va_end(ap);
    log_count++;
}
static void log_clear(void) { memset(log_ring, 0, sizeof log_ring); log_count = 0; }
// The session-up measure lines (`session up <N> ms after host`, not `session up: <name>`) since log_clear; *last, the last.
static int timed_lines(const char **last)
{
    CHECK(log_count <= LOG_LINES);   // nothing went round the ring since log_clear
    int n = 0;
    for (int i = 0; i < log_count; i++)
        if (!strncmp(log_ring[i], "session up ", 11) && log_ring[i][11] >= '0' && log_ring[i][11] <= '9') {
            n++;
            if (last) *last = log_ring[i];
        }
    return n;
}
bool fw_update_active(void) { return offer_active; }
bool fw_update_offer(const char *v, int size, const char *sha, bool busy)
{
    now_us += block_us;
    fw.offers++; fw.size = size; fw.busy = busy;
    snprintf(fw.version, sizeof fw.version, "%s", v ? v : "<null>");
    snprintf(fw.sha, sizeof fw.sha, "%s", sha ? sha : "<null>");
    return offer_accepts;
}
void fw_update_slice(const uint8_t *d, size_t n) { now_us += block_us; fw.slices++; fw.slice_len = n; fw.first = n ? d[0] : 0; }
void fw_update_abort(const char *why) { fw.aborts++; snprintf(fw.why, sizeof fw.why, "%s", why); }
void fw_update_tick(uint32_t now) { fw.ticks++; fw.now = now; }

// ---- helpers -------------------------------------------------------------------------------------------
static void reset(void) { nev = 0; nsent = 0; }

static void feed(const char *json)
{
    pro_cable_on_frame(CABLE_FRAME_VERSION, CABLE_TYPE_JSON, (const uint8_t *)json, strlen(json), NULL);
}
// printf into a heap buffer, then feed it (the long-string cases).
static void feedf(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
static void feedf(const char *fmt, ...)
{
    va_list ap;
    va_start(ap, fmt);
    char *s = NULL;
    int n = vasprintf(&s, fmt, ap);
    va_end(ap);
    CHECK(n > 0 && s);
    feed(s);
    free(s);
}
static char *repeat(const char *unit, int times)
{
    size_t u = strlen(unit);
    char *s = malloc(u * (size_t)times + 1);
    for (int i = 0; i < times; i++) memcpy(s + (size_t)i * u, unit, u);
    s[u * (size_t)times] = 0;
    return s;
}
static bool utf8_ok(const char *s)
{
    const unsigned char *p = (const unsigned char *)s;
    while (*p) {
        int n = *p < 0x80 ? 0 : (*p >> 5) == 6 ? 1 : (*p >> 4) == 14 ? 2 : (*p >> 3) == 30 ? 3 : -1;
        if (n < 0) return false;
        p++;
        while (n--) { if ((*p & 0xC0) != 0x80) return false; p++; }
    }
    return true;
}
// An `apps` frame of n rows a0, a1, ... whose names are name_len bytes of 'n'. The caller frees it.
static char *apps_frame(int n, int name_len)
{
    char *name = repeat("n", name_len), *s = NULL;
    size_t len = 0;
    FILE *f = open_memstream(&s, &len);
    CHECK(f);
    fputs("{\"t\":\"apps\",\"shown\":\"a0\",\"apps\":[", f);
    for (int i = 0; i < n; i++)
        fprintf(f, "%s{\"id\":\"a%d\",\"name\":\"%s\",\"count\":3,\"waiting\":1,\"working\":1}", i ? "," : "", i, name);
    fputs("]}", f);
    fclose(f);
    free(name);
    return s;
}
static void welcome(void)
{
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"player.library\"]}");
}
#define NEEDS_WELCOME "{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"needs\",\"needsText\"]}"
#define NEEDS_ELL "\\u2026"   // U+2026 as a \u escape, 3 B once parsed

// The worst `needs` frame the daemon sends: 8 rows, every field at its limit in three-byte letters (each sent as a \u
// escape), an `ageS` of 99 days (8553600), a `once` of 999999999999 and a `total` of 999. The caller frees it.
#define NEEDS_FRAME 8   // the rows the daemon puts in one frame
static char *needs_worst_frame(void)
{
    char *s = NULL;
    size_t len = 0;
    FILE *f = open_memstream(&s, &len);
    CHECK(f);
    fputs("{\"t\":\"needs\",\"total\":999,\"items\":[", f);
    for (int i = 0; i < NEEDS_FRAME; i++) {
        char *id = repeat(NEEDS_ELL, 4), *agent = repeat(NEEDS_ELL, 15), *name = repeat(NEEDS_ELL, 13);
        char *engine = repeat(NEEDS_ELL, 3), *text = repeat(NEEDS_ELL, 79), *where = repeat(NEEDS_ELL, 7);
        fprintf(f, "%s{\"id\":\"%sr%dx\",\"agentId\":\"%sab\",\"name\":\"%s\",\"machine\":\"%s\",\"engine\":\"%sab\","
                   "\"text\":\"%sab\",\"where\":\"%sab\",\"ageS\":8553600,\"kind\":\"card\",\"act\":\"vc\",\"ring\":true,"
                   "\"take\":true,\"once\":999999999999,\"app\":\"app-%011d\"}",
                i ? "," : "", id, i, agent, name, name, engine, text, where, i);
        free(id); free(agent); free(name); free(engine); free(text); free(where);
    }
    fputs("]}", f);
    fclose(f);
    CHECK(strlen(s) <= 8192);   // one frame
    return s;
}

static void pro_cable_test_turn_activity(void)
{
    welcome();   // frames only count inside a session
    reset();
    feed("{\"t\":\"turn.activity\",\"agentId\":\"a\",\"text\":\"Infusing...\",\"action\":\"Reading\",\"step\":\"Read \xC2\xB7 x.c\",\"elapsedSeconds\":12}");
    CHECK(nev == 3);
    CHECK(evs[0].kind == EV_TURN && !strcmp(evs[0].id, "a") && !strcmp(evs[0].a, "verb") && !strcmp(evs[0].b, "Infusing...") && evs[0].n1 == -1);
    CHECK(evs[1].kind == EV_TURN && !strcmp(evs[1].a, "activity") && !strcmp(evs[1].b, "Reading") && evs[1].n1 == 12);
    CHECK(evs[2].kind == EV_TURN && !strcmp(evs[2].a, "step") && !strcmp(evs[2].b, "Read \xC2\xB7 x.c") && evs[2].n1 == -1);

    // An empty text gives no verb; the step still comes.
    reset();
    feed("{\"t\":\"turn.activity\",\"agentId\":\"a\",\"text\":\"\",\"step\":\"Bash \xC2\xB7 ls\"}");
    CHECK(nev == 1 && !strcmp(evs[0].a, "step"));
    reset();   // an empty step too: nothing at all
    feed("{\"t\":\"turn.activity\",\"agentId\":\"a\",\"text\":\"\",\"step\":\"\"}");
    CHECK(nev == 0);

    // elapsedSeconds: only an integer 0..2592000; anything else is -1 (keep the model's clock).
    const char *bad[] = { "-1", "1.5", "2592001", "\"12\"", "null", "1e999" };
    for (unsigned i = 0; i < sizeof bad / sizeof bad[0]; i++) {
        reset();
        feedf("{\"t\":\"turn.activity\",\"agentId\":\"a\",\"action\":\"x\",\"elapsedSeconds\":%s}", bad[i]);
        CHECK(nev == 1 && evs[0].n1 == -1);
    }
    reset();   // elapsed alone is an activity with an empty sentence; the limits are inclusive
    feed("{\"t\":\"turn.activity\",\"agentId\":\"a\",\"elapsedSeconds\":2592000}");
    CHECK(nev == 1 && !strcmp(evs[0].a, "activity") && !strcmp(evs[0].b, "") && evs[0].n1 == 2592000);
    reset();
    feed("{\"t\":\"turn.activity\",\"agentId\":\"a\",\"elapsedSeconds\":0}");
    CHECK(nev == 1 && evs[0].n1 == 0);

    // The rest of a turn.
    reset();
    feed("{\"t\":\"turn.started\",\"agentId\":\"a\",\"text\":\"Working\"}");
    feed("{\"t\":\"turn.started\",\"agentId\":\"b\"}");
    feed("{\"t\":\"turn.done\",\"agentId\":\"a\"}");
    feed("{\"t\":\"turn.error\",\"agentId\":\"a\",\"message\":\"boom\"}");
    feed("{\"t\":\"focus\",\"agentId\":\"a\"}");
    feed("{\"p\":{\"agentId\":\"c\"},\"t\":\"turn.done\"}");   // enveloped form
    CHECK(nev == 6);
    CHECK(!strcmp(evs[0].a, "started") && !strcmp(evs[0].b, "Working") && evs[0].n1 == 0);
    CHECK(!strcmp(evs[1].a, "started") && !strcmp(evs[1].b, "") && !strcmp(evs[1].id, "b"));
    CHECK(!strcmp(evs[2].a, "done") && !strcmp(evs[2].b, ""));
    CHECK(!strcmp(evs[3].a, "error"));
    CHECK(evs[4].kind == EV_FOCUS && !strcmp(evs[4].id, "a"));
    CHECK(evs[5].kind == EV_TURN && !strcmp(evs[5].id, "c"));
    // No agent, or one too long for ID_MAX: dropped.
    reset();
    feed("{\"t\":\"turn.done\"}");
    feed("{\"t\":\"turn.done\",\"agentId\":\"\"}");
    feedf("{\"t\":\"turn.done\",\"agentId\":\"%0*d\"}", ID_MAX, 7);
    CHECK(nev == 0);
}

static void pro_cable_test_old_daemon(void)
{
    welcome();   // frames only count inside a session
    // turn.activity with only `text`: a verb, nothing else.
    reset();
    feed("{\"t\":\"turn.activity\",\"agentId\":\"a\",\"text\":\"Thinking...\"}");
    CHECK(nev == 1 && !strcmp(evs[0].a, "verb") && !strcmp(evs[0].b, "Thinking..."));

    // summary without `full`.
    reset();
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"done it\",\"recap\":\"short\"}");
    CHECK(nev == 1 && evs[0].kind == EV_SUMMARY);
    CHECK(!strcmp(evs[0].a, "done it") && !strcmp(evs[0].b, "short") && !strcmp(evs[0].c, "<null>") && evs[0].n1 == 0);
    reset();   // no recap either, restore on
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"restore\":true}");
    CHECK(nev == 1 && !strcmp(evs[0].b, "<null>") && !strcmp(evs[0].c, "<null>") && evs[0].n1 == 1);
    reset();   // a full that is present arrives, and an empty one is not NULL
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"recap\":\"r\",\"full\":\"the long one\"}");
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"full\":\"\"}");
    CHECK(!strcmp(evs[0].c, "the long one") && !strcmp(evs[1].c, ""));

    // swarms without agentIds/members/tiles: members NULL, panes falls back to agents.
    reset();
    feed("{\"t\":\"swarms\",\"selected\":\"s1\",\"items\":[{\"id\":\"s1\",\"name\":\"One\",\"agents\":3},{\"id\":\"s2\",\"name\":\"Two\",\"agents\":1,\"panes\":4}]}");
    CHECK(nev == 1 && evs[0].kind == EV_SWARMS && evs[0].n1 == 2 && evs[0].n2 == 0 && evs[0].n3 == 0);
    CHECK(!strcmp(evs[0].a, "s1") && rec_swarms[0].agents == 3 && rec_swarms[0].panes == 3 && rec_swarms[1].panes == 4);
    // agentIds without members (a daemon that sends the ids only): members present, nothing described.
    reset();
    feed("{\"t\":\"swarms\",\"items\":[{\"id\":\"s1\",\"agents\":2,\"agentIds\":[\"x\",\"y\"]}]}");
    CHECK(nev == 1 && evs[0].n2 == 1 && !strcmp(evs[0].a, "<null>"));
    CHECK(rec_members.count[0] == 2 && !strcmp(rec_members.id[0][1], "y") && !rec_members.meta[0][0].has && !rec_members.meta[0][1].has);
    // ...and with members: matched by id, an unknown id skipped, online defaults to true.
    reset();
    feed("{\"t\":\"swarms\",\"items\":[{\"id\":\"s1\",\"agentIds\":[\"x\",\"y\"],\"members\":[{\"id\":\"y\",\"name\":\"Why\",\"engine\":\"codex\",\"machine\":\"Box\",\"online\":false},{\"id\":\"zz\",\"name\":\"no\"},{\"id\":\"x\",\"name\":\"Ex\"}]}],\"tiles\":[{\"x1\":0,\"y1\":0,\"x2\":500,\"y2\":1000,\"a\":\"x\"},{\"x1\":9,\"y1\":0,\"x2\":5,\"y2\":9}]}");
    CHECK(evs[0].n3 == 1 && !strcmp(rec_tiles[0].agent_id, "x") && rec_tiles[0].x2 == 500);
    CHECK(rec_members.meta[0][1].has && !rec_members.meta[0][1].online && !strcmp(rec_members.meta[0][1].machine, "Box"));
    CHECK(rec_members.meta[0][0].has && rec_members.meta[0][0].online && !strcmp(rec_members.meta[0][0].name, "Ex"));

    // welcome with no features: no library; roster and machines still flow.
    reset();
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m9\",\"name\":\"Old\"}}");
    CHECK(pro_cable_connected() && !pro_cable_library_supported());
    feed("{\"t\":\"agents.begin\"}");
    feed("{\"t\":\"agent\",\"id\":\"a1\",\"name\":\"Alpha\",\"engine\":\"claude\"}");
    feed("{\"t\":\"agents.end\"}");
    int agents = -1;
    for (int i = 0; i < nev; i++) if (evs[i].kind == EV_AGENTS) { agents = (int)evs[i].n1; CHECK(!strcmp(evs[i].a, "Alpha")); }
    CHECK(agents == 1);
}

static void pro_cable_test_oversize(void)
{
    welcome();   // frames only count inside a session
    // A 400-character step (199 two-byte letters after an 'a': the cut at 120 B falls inside a letter) arrives cut
    // on a boundary, at 120 B or less.
    char *step_tail = repeat("\xC3\xA9", 199);
    reset();
    feedf("{\"t\":\"turn.activity\",\"agentId\":\"a\",\"step\":\"a%s\"}", step_tail);
    CHECK(nev == 1 && !strcmp(evs[0].a, "step"));
    CHECK(strlen(evs[0].b) <= 120 && strlen(evs[0].b) >= 118 && utf8_ok(evs[0].b));
    free(step_tail);
    char *ascii = repeat("x", 400);   // plain ASCII: exactly 120
    reset();
    feedf("{\"t\":\"turn.activity\",\"agentId\":\"a\",\"step\":\"%s\"}", ascii);
    CHECK(strlen(evs[0].b) == 120);
    free(ascii);

    // A 900-character activity and verb fit their buffers.
    char *act = repeat("\xE2\x80\xA6", 300);   // 900 chars, 900 bytes (3-byte ellipses), so every cut is mid-letter
    reset();
    feedf("{\"t\":\"turn.activity\",\"agentId\":\"a\",\"text\":\"%s\",\"action\":\"%s\"}", act, act);
    CHECK(nev == 2);
    CHECK(strlen(evs[0].b) <= PRO_VERB_BYTES - 1 && strlen(evs[0].b) > 0 && utf8_ok(evs[0].b));
    CHECK(strlen(evs[1].b) <= PRO_ACTION_BYTES - 1 && strlen(evs[1].b) > 0 && utf8_ok(evs[1].b));
    free(act);

    // A 3000-character full is cut to fit the 2048 B recap; text and recap likewise.
    char *big = repeat("\xC3\xA9", 3000);
    reset();
    // (a frame is capped at 8192 B, so each field gets its own frame)
    feedf("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"%s\"}", big);
    feedf("{\"t\":\"summary\",\"agentId\":\"a\",\"recap\":\"%s\"}", big);
    feedf("{\"t\":\"summary\",\"agentId\":\"a\",\"full\":\"%s\"}", big);
    CHECK(nev == 3);
    const char *got[3] = { evs[0].a, evs[1].b, evs[2].c };
    for (int i = 0; i < 3; i++)
        CHECK(strlen(got[i]) <= POD_RECAP_BYTES - 1 && strlen(got[i]) >= POD_RECAP_BYTES - 2 && utf8_ok(got[i]));
    free(big);

    // A question prompt and a library-free voice error are cut the same way.
    char *prompt = repeat("\xC3\xA9", 600);
    reset();
    feedf("{\"t\":\"question\",\"agentId\":\"a\",\"id\":\"q1\",\"questions\":[{\"q\":\"%s\"}]}", prompt);
    CHECK(nev == 1 && evs[0].kind == EV_QUESTION && strlen(evs[0].a) <= PRO_QUESTION_BYTES - 1 && utf8_ok(evs[0].a));
    free(prompt);

    // 64 swarms over the cap: exactly SWARMS_MAX come through, once, and the call returns.
    char *items = malloc(64 * 20);
    items[0] = 0;
    for (int i = 0; i < 64; i++) sprintf(items + strlen(items), "%s{\"id\":\"t%d\"}", i ? "," : "", i);
    reset();
    feedf("{\"t\":\"swarms\",\"items\":[%s]}", items);
    CHECK(nev == 1 && evs[0].n1 == SWARMS_MAX && !strcmp(rec_swarms[SWARMS_MAX - 1].id, "t23"));
    free(items);
    // 64 full-size swarms are over the JSON guard's token budget: the frame is refused as bad, no call, no loop.
    char *full = malloc(64 * 120);
    full[0] = 0;
    for (int i = 0; i < 64; i++)
        sprintf(full + strlen(full), "%s{\"id\":\"t%d\",\"name\":\"n%d\",\"agents\":1,\"panes\":1,\"agentIds\":[\"x%d\"]}", i ? "," : "", i, i, i);
    uint32_t bad0, unknown0, bad1;
    pro_cable_counters(&bad0, &unknown0);
    reset();
    feedf("{\"t\":\"swarms\",\"items\":[%s]}", full);
    pro_cable_counters(&bad1, &unknown0);
    CHECK(nev == 0 && bad1 == bad0 + 1);
    free(full);
    // ...and 24 members x 24 tabs of ids within the budget are bounded by SWARM_MEMBERS_MAX.
    char *ids = malloc(40 * 30);
    ids[0] = 0;
    for (int i = 0; i < 40; i++) sprintf(ids + strlen(ids), "%s\"p%d\"", i ? "," : "", i);
    reset();
    feedf("{\"t\":\"swarms\",\"items\":[{\"id\":\"s\",\"agentIds\":[%s]}]}", ids);
    CHECK(nev == 1 && rec_members.count[0] == SWARM_MEMBERS_MAX);
    free(ids);

    // Overfill the roster. Duplicate and over-long ids don't consume slots.
    reset();
    feed("{\"t\":\"agents.begin\"}");
    feed("{\"t\":\"agent\",\"id\":\"d0\"}");
    feed("{\"t\":\"agent\",\"id\":\"d0\",\"name\":\"again\"}");
    feedf("{\"t\":\"agent\",\"id\":\"%0*d\"}", ID_MAX, 1);
    for (int i = 1; i < POD_AGENTS_MAX + 8; i++) feedf("{\"t\":\"agent\",\"id\":\"d%d\",\"name\":\"N%d\"}", i, i);
    feed("{\"t\":\"agents.end\"}");
    CHECK(nev == 1 && evs[0].kind == EV_AGENTS && evs[0].n1 == POD_AGENTS_MAX);
    for (int i = 0; i < POD_AGENTS_MAX; i++) {
        char expected[ID_MAX];
        snprintf(expected, sizeof expected, "d%d", i);
        CHECK(!strcmp(rec_agent_ids[i], expected));
    }
    CHECK(!strcmp(evs[0].a, "d0"));
    reset();   // an end with no begin is not a roster
    feed("{\"t\":\"agents.end\"}");
    CHECK(nev == 0);

    // A frame bigger than the JSON guard's byte budget, a deep one and a non-object are refused, never parsed.
    uint32_t b0, b1;
    pro_cable_counters(&b0, &unknown0);
    char *deep = repeat("[", 40);
    reset();
    feedf("{\"t\":\"x\",\"v\":%s}", deep);
    feed("[1,2]");
    feed("{\"t\":\"turn.done\"");
    pro_cable_counters(&b1, &unknown0);
    CHECK(nev == 0 && b1 == b0 + 3);
    free(deep);
}

static void pro_cable_test_ignores_round(void)
{
    welcome();   // frames only count inside a session
    const char *round[] = {
        "{\"t\":\"carry.state\",\"agentId\":\"a\",\"carryId\":\"c1\",\"state\":\"ready\"}",
        "{\"t\":\"draft.state\",\"agentId\":\"a\",\"draftId\":\"d\",\"text\":\"x\"}",
        "{\"t\":\"visit.state\",\"agentId\":\"a\",\"visitId\":\"v\"}",
        "{\"t\":\"form.state\",\"formId\":\"f\"}",
        "{\"t\":\"selection.state\",\"agentId\":\"a\"}",
        "{\"t\":\"metrics.state\",\"requestId\":\"r\"}",
        "{\"t\":\"workspace.state\"}",
        "{\"t\":\"perf\"}",
        "{\"t\":\"models\",\"agentId\":\"a\",\"items\":[]}",
        "{\"t\":\"speech.state\",\"agentId\":\"a\"}",
        "{\"t\":\"wifi.configure\",\"ssid\":\"x\",\"password\":\"y\"}",
        "{\"t\":\"voice.draft\",\"agentId\":\"a\"}",
        "{\"t\":\"player.overview\",\"harnesses\":1}",
        "{\"t\":\"question.state\",\"agentId\":\"a\"}",
        "{\"t\":\"no.such.message\"}",
    };
    uint32_t bad0, unknown0, bad1, unknown1;
    pro_cable_counters(&bad0, &unknown0);
    reset();
    for (unsigned i = 0; i < sizeof round / sizeof round[0]; i++) feed(round[i]);
    pro_cable_counters(&bad1, &unknown1);
    CHECK(nev == 0 && nsent == 0);
    CHECK(unknown1 == unknown0 + sizeof round / sizeof round[0] && bad1 == bad0);
    // The frame kinds the Pro does not take (PCM, speech 0x05; firmware slices 0x03 are routed, see fw_frame_routes) are counted too.
    pro_cable_counters(&bad0, &unknown0);
    pro_cable_on_frame(CABLE_FRAME_VERSION, CABLE_TYPE_PCM, (const uint8_t *)"abc", 3, NULL);
    pro_cable_on_frame(CABLE_FRAME_VERSION, 0x05, (const uint8_t *)"abc", 3, NULL);
    pro_cable_counters(&bad1, &unknown1);
    CHECK(nev == 0 && unknown1 == unknown0 + 2);
}

static void end_session(void)
{
    now_us += 16 * 1000000;
    pro_cable_tick(NULL);
    CHECK(!pro_cable_connected());
}

// Without a session (before the welcome, or after it ended) only welcome and ping are heard: nothing reaches pro_app.
static void pro_cable_test_no_session(void)
{
    reset();
    CHECK(!pro_cable_connected());
    feed("{\"t\":\"agents.begin\"}");
    feed("{\"t\":\"agent\",\"id\":\"a1\",\"name\":\"Alpha\",\"engine\":\"claude\"}");
    feed("{\"t\":\"agents.end\"}");
    feed("{\"t\":\"turn.started\",\"agentId\":\"a1\",\"text\":\"Working\"}");
    feed("{\"t\":\"question\",\"agentId\":\"a1\",\"id\":\"q\",\"questions\":[{\"q\":\"x\"}]}");
    feed("{\"t\":\"summary\",\"agentId\":\"a1\",\"text\":\"done\"}");
    feed("{\"t\":\"swarms\",\"items\":[{\"id\":\"s1\",\"agents\":1}]}");
    feed("{\"t\":\"focus\",\"agentId\":\"a1\"}");
    feed("{\"t\":\"machines.begin\"}");
    feed("{\"t\":\"machines.end\"}");
    feed("{\"t\":\"agent.updated\",\"agentId\":\"a1\"}");
    feed("{\"t\":\"toast\",\"text\":\"Sent to Alpha.\"}");
    CHECK(nev == 0 && nsent == 0);   // no pro_app call, no reply on the wire
    feed("{\"t\":\"ping\"}");
    CHECK(nev == 0 && nsent == 1 && strstr(sent[0], "pong"));   // the link's own keepalive still answers
    feed("{\"t\":\"hello\"}");
    CHECK(nev == 0 && nsent == 2 && strstr(sent[1], "{\"t\":\"hello\",\"fw\":") && !pro_cable_connected());   // and so does the Pro, asked who it is
    // After a session ends the same holds: the welcome opens the gate, the silence closes it.
    welcome();
    CHECK(pro_cable_connected() && nev == 1 && evs[0].kind == EV_LINK);
    reset();
    end_session();
    reset();
    feed("{\"t\":\"turn.started\",\"agentId\":\"a1\"}");
    feed("{\"t\":\"agents.begin\"}");
    CHECK(nev == 0 && nsent == 0);
}


// ---- the small stack -------------------------------------------------------------------------------------
// pro_cable's parser runs on the cable_link task: STACK_CABLE_LINK (12 KB), shared with the reader loop and the decoder. This runs the
// heaviest frames on a thread whose stack is painted first, and measures how deep it went.
#define PAINT 0xA5
static size_t used_bytes;

static void test_session_machines_library_voice(void)
{
    end_session();
    // welcome: link up, then machines.list + agents.list are asked for; a repeat greeting does nothing more.
    reset();
    welcome();
    CHECK(nev == 1 && evs[0].kind == EV_LINK && evs[0].n1 == 1 && !strcmp(evs[0].a, "Mac"));
    CHECK(nsent == 2 && strstr(sent[0], "machines.list") && strstr(sent[1], "agents.list"));
    CHECK(pro_cable_connected() && pro_cable_library_supported());
    reset();
    welcome();
    CHECK(nev == 0 && nsent == 0);   // a repeat greeting does nothing
    // A computer that started again knows nothing of this session, and by itself the Pro greets every 15 s in one.
    feed("{\"t\":\"hello\"}");
    CHECK(nev == 0 && nsent == 1 && strstr(sent[0], "{\"t\":\"hello\",\"fw\":") && pro_cable_connected());
    reset();
    feed("{\"t\":\"ping\"}");
    CHECK(nsent == 1 && strstr(sent[0], "pong"));
    reset();
    updates_sent = 0;
    feed("{\"t\":\"agent.updated\",\"agentId\":\"a\"}");
    CHECK(nsent == 1 && strstr(sent[0], "agents.list") && updates_sent == 1);   // a re-ask: sheddable
    feed("{\"t\":\"ping\"}");
    CHECK(nsent == 2 && updates_sent == 1);   // the pong is awaited: never shed

    // machines: an identical list is not re-delivered; an update that changes a row is.
    reset();
    feed("{\"t\":\"machines.begin\"}");
    feed("{\"t\":\"machine\",\"id\":\"m1\",\"name\":\"Mac\",\"state\":\"ready\",\"local\":true}");
    feed("{\"t\":\"machine\",\"id\":\"m2\",\"name\":\"Box\",\"state\":\"offline\"}");
    feed("{\"t\":\"machines.end\",\"selected\":\"m1\"}");
    CHECK(nev == 1 && evs[0].kind == EV_MACHINES && evs[0].n1 == 2 && !strcmp(evs[0].a, "m1"));
    reset();
    feed("{\"t\":\"machines.begin\"}");
    feed("{\"t\":\"machine\",\"id\":\"m1\",\"name\":\"Mac\",\"state\":\"ready\",\"local\":true}");
    feed("{\"t\":\"machine\",\"id\":\"m2\",\"name\":\"Box\",\"state\":\"offline\"}");
    feed("{\"t\":\"machines.end\",\"selected\":\"m1\"}");
    CHECK(nev == 0);
    feed("{\"t\":\"machine.updated\",\"id\":\"m2\",\"state\":\"ready\"}");
    CHECK(nev == 1 && evs[0].kind == EV_MACHINES && evs[0].n1 == 2);

    // library: only the latest request's reply, strictly parsed; the machine id becomes the machine name.
    const char *page = "{\"t\":\"player.library\",\"request\":%d,\"offset\":0,\"total\":2,\"machines\":2,\"rows\":["
        "{\"id\":\"a\",\"machineId\":\"m2\",\"name\":\"Alpha\",\"engine\":\"claude\",\"status\":\"working\",\"ageSeconds\":5},"
        "{\"id\":\"b\",\"machineId\":\"zz\",\"name\":\"Beta\",\"engine\":\"codex\",\"status\":\"idle\",\"ageSeconds\":-1}]}";
    reset();
    feedf(page, 7);   // never requested: dropped
    CHECK(nev == 0);
    CHECK(pro_cable_request_library(0, 7) && nsent == 1 && strstr(sent[0], "player.library.get") && strstr(sent[0], "\"request\":7"));
    CHECK(!pro_cable_request_library(-1, 8) && !pro_cable_request_library(1000001, 8));
    feedf(page, 6);   // an older request: dropped
    CHECK(nev == 0);
    feedf(page, 7);
    CHECK(nev == 1 && evs[0].kind == EV_LIBRARY && evs[0].n1 == 2 && evs[0].n3 == 2);
    CHECK(!strcmp(evs[0].a, "Alpha") && !strcmp(evs[0].b, "Box") && !strcmp(evs[0].c, "working") && evs[0].n4 == 5);
    CHECK(!lib_app[0][0] && !lib_app[1][0] && !lib_off[0] && !lib_off[1]);   // of our own, and nothing withheld
    reset();   // one bad row rejects the whole page, and so does a page with nobody on it, or with more than there are
    feed("{\"t\":\"player.library\",\"request\":7,\"offset\":0,\"total\":1,\"machines\":1,\"rows\":[{\"id\":\"a\",\"machineId\":\"m\",\"name\":\"A\",\"engine\":\"e\",\"status\":\"sleeping\",\"ageSeconds\":0}]}");
    feed("{\"t\":\"player.library\",\"request\":7,\"offset\":0,\"total\":3,\"machines\":1,\"rows\":[]}");
    feed("{\"t\":\"player.library\",\"request\":7,\"offset\":3,\"total\":3,\"machines\":1,\"rows\":[{\"id\":\"a\",\"machineId\":\"m\",\"name\":\"A\",\"engine\":\"e\",\"status\":\"idle\",\"ageSeconds\":0}]}");
    CHECK(nev == 0);
    for (int n = 11; n <= 13; n++) {   // up to twelve on a page, each with its app; an app that does not fit whole is none, and names none of ours
        static char many[4096];
        int at = snprintf(many, sizeof many, "{\"t\":\"player.library\",\"request\":7,\"offset\":4,\"total\":40,\"machines\":1,\"rows\":[");
        for (int i = 0; i < n; i++)
            at += snprintf(many + at, sizeof many - (size_t)at, "%s{\"id\":\"a%d\",\"machineId\":\"m\",\"name\":\"A\",\"engine\":\"e\",\"status\":\"idle\",\"ageSeconds\":0%s}", i ? "," : "", i,
                           i == 1 ? ",\"app\":\"codex\",\"caps\":\"sv\"" : i == 2 ? ",\"caps\":\"s\"" : i == 3 ? ",\"app\":\"ghostty\"" : i == 4 ? ",\"app\":\"a-name-of-sixteen\"" : "");
        snprintf(many + at, sizeof many - (size_t)at, "]}");
        reset();
        feed(many);
        CHECK(nev == (n <= 12) && (n > 12 || (evs[0].n1 == n && evs[0].n2 == 4)));
        if (n <= 12) CHECK(!strcmp(lib_app[1], "codex") && lib_off[1] == (POD_CAPS_ALL & ~(POD_CAP_S | POD_CAP_V)) && !lib_app[2][0] && lib_off[2] == (POD_CAPS_ALL & ~POD_CAP_S) &&
                           !strcmp(lib_app[3], "ghostty") && !lib_off[3] && !lib_app[4][0]);
    }

    // questions
    reset();
    feed("{\"t\":\"question\",\"agentId\":\"a\",\"id\":\"q1\",\"questions\":[{\"q\":\"Proceed?\"}]}");
    feed("{\"t\":\"question\",\"agentId\":\"b\",\"id\":\"q2\"}");
    feed("{\"t\":\"question\",\"agentId\":\"c\"}");
    feed("{\"t\":\"question.close\",\"agentId\":\"a\",\"id\":\"q1\"}");
    feed("{\"t\":\"question.close\",\"agentId\":\"a\"}");
    CHECK(nev == 3 && !strcmp(evs[0].a, "Proceed?") && !strcmp(evs[1].a, "Needs your answer") && evs[2].kind == EV_QCLOSE);
    CHECK(!strcmp(evs[2].id, "a") && !strcmp(evs[2].a, "q1"));   // the close names its question: a card's closes no pane question


    // player.context is delivered (pro_app ignores it)
    reset();
    feed("{\"t\":\"player.context\",\"id\":\"a\",\"machine\":\"Mac\",\"project\":\"p\",\"branch\":\"main\",\"engine\":\"claude\"}");
    CHECK(nev == 1 && evs[0].kind == EV_CONTEXT && !strcmp(evs[0].a, "Mac"));

    // voice: replies for another upload are dropped, but for an error on the Pro, which goes on with its id: a line of Live may have gone on to the next recording.
    // A route that needs confirming is confirmed
    reset();
    CHECK(pro_cable_voice_begin("a", NULL, 16000, "up1", NULL, NULL) && nsent == 1 && strstr(sent[0], "\"lang\":\"en\"") && strstr(sent[0], "\"uploadId\":\"up1\""));
    feed("{\"t\":\"voice.transcript\",\"uploadId\":\"up0\",\"agentId\":\"a\"}");
    CHECK(nev == 0);
    feed("{\"t\":\"voice.error\",\"uploadId\":\"up0\",\"message\":\"no\"}");
    CHECK(PRO ? nev == 1 && !strcmp(evs[0].id, "up0") : nev == 0);
    nev = 0;
    feed("{\"t\":\"voice.transcript\",\"uploadId\":\"up1\",\"agentId\":\"a\",\"needsConfirm\":true,\"routeId\":\"r1\"}");
    CHECK(nev == 1 && evs[0].kind == EV_VOICE && evs[0].n1 == PRO_VOICE_OK && !strcmp(evs[0].a, "a"));
    CHECK(nsent == 2 && strstr(sent[1], "voice.confirm") && strstr(sent[1], "\"routeId\":\"r1\""));
    feed("{\"t\":\"voice.error\",\"uploadId\":\"up1\",\"message\":\"Didn't catch that\"}");
    CHECK(nev == 2 && evs[1].n1 == PRO_VOICE_ERROR && !strcmp(evs[1].a, "Didn't catch that"));
    feed("{\"t\":\"voice.error\"}");   // no upload id named: accepted
    CHECK(nev == 3 && !strcmp(evs[2].a, ""));

    // sends
    reset();
    CHECK(pro_cable_send_open("a", NULL, false) && strstr(sent[0], "\"t\":\"agent.open\"") && strstr(sent[0], "\"agentId\":\"a\""));
    CHECK(!pro_cable_send_open("", NULL, false));
    nowait_sent = 0;   // the open, a tap, may wait
    CHECK(pro_cable_request_library(0, 77) && nowait_sent == 1 && strstr(sent[nsent - 1], "player.library.get"));
    voice_sent = 0;
    CHECK(pro_cable_voice_begin("a", NULL, 16000, "up1", NULL, NULL) && pro_cable_voice_pcm((const uint8_t *)"ab", 2) &&
          pro_cable_voice_end("up1", true, NULL) && pro_cable_voice_abort("up1", "short") && pro_cable_voice_cancel("up1"));
    CHECK(voice_sent == 5);   // all on the voice sender's own path, never the queue: no PCM frame overtakes its voice.begin

    // the link goes quiet for SILENCE_MS: the session ends, and everything the daemon said is withdrawn
    reset();
    now_us += 16 * 1000000;
    pro_cable_tick(NULL);
    CHECK(nev == 2 && evs[0].kind == EV_MACHINES && evs[0].n1 == 0 && evs[1].kind == EV_LINK && evs[1].n1 == 0);
    CHECK(!pro_cable_connected() && !pro_cable_library_supported());
    reset();
    pro_cable_tick(NULL);
    CHECK(nev == 0);
}
static void *parse_heavy(void *arg)
{
    (void)arg;
    char *big = repeat("\xC3\xA9", 1100);
    // The Needs you frames at their limits: the worst `needs`, a 959 B `needs.text` and a `clarify.result` whose id,
    // request id and message are each the longest the Pro keeps.
    char *needs = needs_worst_frame(), *card = repeat(NEEDS_ELL, 319);
    char *id15 = repeat("i", 15), *req23 = repeat("r", 23), *m119 = repeat("m", 119);
    reset();
    // The needs welcome, with the library: a frame the session does not take is not parsed, and would measure nothing.
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"player.library\",\"needs\",\"needsText\"]}");
    for (int round = 0; round < 2; round++) {
        feed(needs);
        feedf("{\"t\":\"needs.text\",\"id\":\"c1\",\"text\":\"%sab\"}", card);
        feedf("{\"t\":\"clarify.result\",\"id\":\"%s\",\"requestId\":\"%s\",\"ok\":false,\"message\":\"%s\"}", id15, req23, m119);
        feedf("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"%s\",\"recap\":\"%s\",\"full\":\"%s\"}", big, big, big);
        feedf("{\"t\":\"turn.activity\",\"agentId\":\"a\",\"text\":\"%s\",\"action\":\"%s\",\"step\":\"%s\",\"elapsedSeconds\":9}", big, big, big);
        feedf("{\"t\":\"question\",\"agentId\":\"a\",\"id\":\"q\",\"questions\":[{\"q\":\"%s\"}]}", big);
        feed("{\"t\":\"swarms\",\"selected\":\"s0\",\"items\":["
             "{\"id\":\"s0\",\"name\":\"A\",\"agents\":2,\"panes\":2,\"agentIds\":[\"a\",\"b\"],\"members\":[{\"id\":\"a\",\"name\":\"x\",\"engine\":\"claude\",\"machine\":\"m\",\"online\":true}]},"
             "{\"id\":\"s1\",\"name\":\"B\",\"agents\":1,\"agentIds\":[\"c\"]}],"
             "\"tiles\":[{\"x1\":0,\"y1\":0,\"x2\":500,\"y2\":1000,\"a\":\"a\"},{\"x1\":500,\"y1\":0,\"x2\":1000,\"y2\":1000,\"a\":\"b\"}]}");
        feed("{\"t\":\"machines.begin\"}");
        feed("{\"t\":\"machine\",\"id\":\"m1\",\"name\":\"Mac\",\"state\":\"ready\"}");
        feed("{\"t\":\"machines.end\",\"selected\":\"m1\"}");
        pro_cable_request_library(0, 3 + (uint32_t)round);
        feedf("{\"t\":\"player.library\",\"request\":%d,\"offset\":0,\"total\":2,\"machines\":1,\"rows\":["
              "{\"id\":\"a\",\"machineId\":\"m1\",\"name\":\"Alpha\",\"engine\":\"claude\",\"status\":\"working\",\"ageSeconds\":5},"
              "{\"id\":\"b\",\"machineId\":\"m1\",\"name\":\"Beta\",\"engine\":\"codex\",\"status\":\"idle\",\"ageSeconds\":-1}]}", 3 + round);
        feed("{\"t\":\"agents.begin\"}");
        feed("{\"t\":\"agent\",\"id\":\"a\",\"name\":\"Alpha\",\"engine\":\"claude\",\"machineId\":\"m1\",\"machine\":\"Mac\"}");
        feed("{\"t\":\"agents.end\"}");
        feed("{\"t\":\"voice.transcript\",\"agentId\":\"a\",\"needsConfirm\":true,\"routeId\":\"r\"}");
        char *apps = apps_frame(CABLE_APPS_MAX, 23);
        feed(apps);
        free(apps);
    }
    free(big); free(needs); free(card); free(id15); free(req23); free(m119);
    CHECK(nev > 10);
    int needs_evs = 0;
    for (int i = 0; i < nev; i++) needs_evs += evs[i].kind == EV_NEEDS || evs[i].kind == EV_NTEXT || evs[i].kind == EV_CLARIFY;
    CHECK(needs_evs == 6);   // each Needs you frame was parsed, both rounds
    return NULL;
}

static void *painted_entry(void *arg)
{
    unsigned char *base = arg;
    (void)base;
    return parse_heavy(NULL);
}

static void pro_cable_test_small_stack(void)
{
    // (1) A real thread at the device's size: max(STACK_CABLE_LINK, PTHREAD_STACK_MIN). The OS minimum is 16 KB on macOS and
    // glibc, so this proves the parser runs on a thread of that kind, not that the stack is enough.
    size_t want = STACK_CABLE_LINK > (size_t)PTHREAD_STACK_MIN ? STACK_CABLE_LINK : (size_t)PTHREAD_STACK_MIN;
    pthread_attr_t attr;
    pthread_t th;
    CHECK(pthread_attr_init(&attr) == 0 && pthread_attr_setstacksize(&attr, want) == 0);
    CHECK(pthread_create(&th, &attr, parse_heavy, NULL) == 0 && pthread_join(th, NULL) == 0);
    pthread_attr_destroy(&attr);

    // (2) The real measurement: our own 64 KB stack, painted, and the deepest untouched byte read back. The parser
    // plus the reader loop's own frames (decoder + 256 B read chunk, < 1.5 KB) must fit in STACK_CABLE_LINK (task_stacks.h).
    const size_t size = 64 * 1024 > (size_t)PTHREAD_STACK_MIN ? 64 * 1024 : (size_t)PTHREAD_STACK_MIN;   // 128 KB minimum on aarch64 glibc
    unsigned char *stack = NULL;
    CHECK(posix_memalign((void **)&stack, 4096, size) == 0);
    memset(stack, PAINT, size);
    CHECK(pthread_attr_init(&attr) == 0 && pthread_attr_setstack(&attr, stack, size) == 0);
    CHECK(pthread_create(&th, &attr, painted_entry, stack) == 0 && pthread_join(th, NULL) == 0);
    pthread_attr_destroy(&attr);
    size_t low = 0;
    while (low < size && stack[low] == PAINT) low++;
    used_bytes = size - low;
    free(stack);
    fprintf(stderr, "pro_cable parser stack high-water: %zu B on the host (thread stack for case 1: %zu B)\n", used_bytes, want);
    CHECK(used_bytes + 1536 <= 12288);
}

static void test_settings(void)
{
    reset();
    welcome();
    reset();
    // muted round-trip: the reply carries every key the app's parser requires, and the value read back
    feed("{\"t\":\"settings.set\",\"muted\":false}");
    CHECK(nsent == 1 && strstr(sent[0], "\"t\":\"settings.state\"") && strstr(sent[0], "\"ok\":true"));
    CHECK(strstr(sent[0], "\"muted\":false") && !cfg_muted);
    CHECK(strstr(sent[0], "\"voiceLang\":\"en\"") && strstr(sent[0], "\"round\":false") && strstr(sent[0], "\"character\":0"));
    // absent fields stay: brightness untouched by the muted-only set
    CHECK(cfg_bright == 220 && panel_level == 0);
    reset();
    // brightness is a percent on the wire; the panel and NVS keep 0..255. Clamped, applied and stored.
    feed("{\"t\":\"settings.set\",\"brightness\":50,\"voiceLang\":\"vi\"}");
    CHECK(nsent == 1 && strstr(sent[0], "\"ok\":true") && strstr(sent[0], "\"brightness\":50") && strstr(sent[0], "\"voiceLang\":\"vi\""));
    CHECK(cfg_bright == 128 && panel_level == 128 && !strcmp(cfg_lang, "vi") && !cfg_muted);
    reset();
    feed("{\"t\":\"settings.set\",\"brightness\":500}");
    CHECK(strstr(sent[0], "\"brightness\":100") && cfg_bright == 255);
    // an invalid language refuses the whole set: nothing changes, the values are read back
    reset();
    feed("{\"t\":\"settings.set\",\"muted\":true,\"voiceLang\":\"waytoolongcode\"}");
    CHECK(nsent == 1 && strstr(sent[0], "\"ok\":false") && strstr(sent[0], "\"error\"") && strstr(sent[0], "\"muted\":false"));
    CHECK(!cfg_muted && !strcmp(cfg_lang, "vi"));
    // a round-only field that differs is refused; the same value as the Pro's fixed one is accepted
    reset();
    feed("{\"t\":\"settings.set\",\"muted\":true,\"quiet\":true}");
    CHECK(nsent == 1 && strstr(sent[0], "\"ok\":false") && strstr(sent[0], "Not on this device") && strstr(sent[0], "\"quiet\":false"));
    CHECK(!cfg_muted);
    reset();
    feed("{\"t\":\"settings.set\",\"face\":3}");
    // face is the glass, in pixels across (the Pro's 720), and no host may set it
    CHECK(strstr(sent[0], "\"ok\":false") && strstr(sent[0], "\"face\":720"));
    // A set that repeats the face read back is the same value, so it is taken (as round:false is); 0 now differs
    reset();
    feed("{\"t\":\"settings.set\",\"face\":720,\"muted\":true}");
    CHECK(strstr(sent[0], "\"ok\":true") && cfg_muted);
    reset();
    feed("{\"t\":\"settings.set\",\"face\":0,\"muted\":false}");
    CHECK(strstr(sent[0], "\"ok\":false") && strstr(sent[0], "Not on this device") && cfg_muted);
    reset();
    feed("{\"t\":\"settings.set\",\"muted\":true,\"quiet\":false,\"round\":false,\"character\":0}");
    CHECK(strstr(sent[0], "\"ok\":true") && cfg_muted);
    // screenTurned is gone: never reported, and an old app's settings.set carrying it is ignored without an error
    reset();
    feed("{\"t\":\"settings.set\",\"screenTurned\":true}");
    CHECK(nsent == 1 && strstr(sent[0], "\"ok\":true") && !strstr(sent[0], "screenTurned"));
}

// turn.stats: whole numbers 0..1000000 only; an absent field is -1 (unknown); a bad one refuses the whole message.
static void test_turn_stats(void)
{
    welcome();
    reset();
    feed("{\"t\":\"turn.stats\",\"agentId\":\"a\",\"testsPassed\":44,\"testsFailed\":0,\"commits\":1}");
    CHECK(nev == 1 && evs[0].kind == EV_STATS && !strcmp(evs[0].id, "a") && evs[0].n1 == 44 && evs[0].n2 == 0 && evs[0].n3 == 1);
    reset();
    feed("{\"t\":\"turn.stats\",\"agentId\":\"a\",\"commits\":2}");
    CHECK(nev == 1 && evs[0].n1 == -1 && evs[0].n2 == -1 && evs[0].n3 == 2);
    const char *bad[] = { "-1", "1.5", "1000001", "\"4\"", "null" };
    for (unsigned i = 0; i < sizeof bad / sizeof bad[0]; i++) {
        reset();
        feedf("{\"t\":\"turn.stats\",\"agentId\":\"a\",\"testsPassed\":%s}", bad[i]);
        CHECK(nev == 0);
    }
    reset();
    feed("{\"t\":\"turn.stats\",\"agentId\":\"a\",\"testsPassed\":1000000}");
    CHECK(nev == 1 && evs[0].n1 == 1000000);
    reset();
    feed("{\"t\":\"turn.stats\",\"agentId\":\"a\",\"tokensIn\":42900,\"tokensOut\":18500}");
    CHECK(nev == 1 && evs[0].n1 == -1 && evs[0].n4 == 42900 && evs[0].n5 == 18500);
    reset();
    feed("{\"t\":\"turn.stats\",\"agentId\":\"a\",\"tokensIn\":50000000}");
    CHECK(nev == 1 && evs[0].n4 == 50000000 && evs[0].n5 == -1);
    const char *badt[] = { "50000001", "-1", "1.5" };
    for (unsigned i = 0; i < sizeof badt / sizeof badt[0]; i++) {
        reset();
        feedf("{\"t\":\"turn.stats\",\"agentId\":\"a\",\"tokensIn\":%s}", badt[i]);
        CHECK(nev == 0);
        reset();
        feedf("{\"t\":\"turn.stats\",\"agentId\":\"a\",\"commits\":2,\"tokensOut\":%s}", badt[i]);
        CHECK(nev == 0);
    }
    reset();
    feed("{\"t\":\"turn.stats\",\"testsPassed\":3}");   // no agent
    CHECK(nev == 0);
}

// uiSkin: Pets is the only interface. settings.state no longer reports it, and a host that still sends one (an older daemon) is
// ignored: the set is accepted, nothing else changes.
static void test_ui_skin_ignored(void)
{
    welcome();
    reset();
    feed("{\"t\":\"settings.set\",\"muted\":true}");
    CHECK(nsent == 1 && strstr(sent[0], "\"ok\":true") && !strstr(sent[0], "uiSkin"));
    const char *skins[] = { "\"classic\"", "\"console\"", "\"neon\"", "1", "null" };
    for (unsigned i = 0; i < sizeof skins / sizeof skins[0]; i++) {
        reset();
        feedf("{\"t\":\"settings.set\",\"uiSkin\":%s}", skins[i]);
        CHECK(nsent == 1 && strstr(sent[0], "\"ok\":true") && !strstr(sent[0], "uiSkin") && !strstr(sent[0], "error"));
    }
}

// summary flags: only a plain live summary is news; quiet, silent and restore still deliver the recap.
static void test_notifications(void)
{
    welcome();
    reset();
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"recap\":\"r\"}");
    CHECK(nev == 1 && evs[0].kind == EV_SUMMARY && evs[0].n1 == 0 && evs[0].n2 == POD_TIER_ALERT);   // plain, no tier (an old daemon): an alert
    reset();
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"quiet\":true}");
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"silent\":true}");
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"restore\":true}");
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"quiet\":false,\"silent\":false,\"restore\":false}");
    CHECK(nev == 4 && evs[0].n2 == POD_TIER_SILENT && evs[1].n2 == POD_TIER_SILENT && evs[2].n2 == POD_TIER_SILENT && evs[2].n1 == 1 &&
          evs[3].n2 == POD_TIER_ALERT);

    // tier: it wins over the old flags (a new daemon sends quiet with list, silent with silent); an unknown one is no tier.
    reset();
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"tier\":\"alert\"}");
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"tier\":\"list\",\"quiet\":true}");
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"tier\":\"silent\",\"silent\":true}");
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"tier\":\"list\",\"restore\":true}");
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"tier\":\"loud\",\"quiet\":true}");
    feed("{\"t\":\"summary\",\"agentId\":\"a\",\"text\":\"t\",\"tier\":7}");
    CHECK(nev == 6 && evs[0].n2 == POD_TIER_ALERT && evs[1].n2 == POD_TIER_LIST && evs[2].n2 == POD_TIER_SILENT &&
          evs[3].n2 == POD_TIER_SILENT && evs[3].n1 == 1 && evs[4].n2 == POD_TIER_SILENT && evs[5].n2 == POD_TIER_ALERT);

    // turn.error carries its message to the app (the failed entry's text).
    reset();
    feed("{\"t\":\"turn.error\",\"agentId\":\"a\",\"message\":\"Build broke\"}");
    CHECK(nev == 1 && evs[0].kind == EV_TURN && !strcmp(evs[0].a, "error") && !strcmp(evs[0].b, "Build broke"));

    // notif.replace: every valid item, in order; duplicates pass through (the model drops them); a bad token is blanked.
    reset();
    feed("{\"t\":\"notif.replace\",\"items\":[{\"agentId\":\"a\",\"name\":\"A\",\"summary\":\"did a\",\"readToken\":\"tok_1-x\"},"
         "{\"agentId\":\"\",\"summary\":\"no id\"},{\"summary\":\"no id either\"},{\"agentId\":\"b\",\"summary\":\"did b\",\"readToken\":\"bad token!\"}]}");
    CHECK(nev == 1 && evs[0].kind == EV_NREPLACE && evs[0].n1 == 2);
    CHECK(!strcmp(evs[0].a, "a") && !strcmp(evs[0].b, "did a") && !strcmp(evs[0].c, "tok_1-x") && !strcmp(evs[0].d, ""));
    reset();
    feed("{\"t\":\"notif.replace\",\"items\":[]}");
    CHECK(nev == 1 && evs[0].n1 == 0);
    reset();
    feed("{\"t\":\"notif.replace\"}");
    CHECK(nev == 0);

    // notif.seen: by agent, or with a valid token; an invalid token drops it.
    reset();
    feed("{\"t\":\"notif.seen\",\"agentId\":\"a\"}");
    feed("{\"t\":\"notif.seen\",\"agentId\":\"a\",\"readToken\":\"tok_1-x\"}");
    feed("{\"t\":\"notif.seen\",\"agentId\":\"a\",\"readToken\":\"no good\"}");
    feed("{\"t\":\"notif.seen\",\"agentId\":\"a\",\"readToken\":7}");
    feed("{\"t\":\"notif.seen\"}");
    CHECK(nev == 2 && evs[0].kind == EV_NSEEN && !strcmp(evs[0].id, "a") && !strcmp(evs[0].a, "(none)") && !strcmp(evs[1].a, "tok_1-x"));
}

#define SHA64 "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
static void fw_offer_routes(void)
{
    welcome(); reset(); memset(&fw, 0, sizeof fw);
    feed("{\"t\":\"fw.offer\",\"p\":{\"version\":\"1.2.3\",\"size\":4096,\"sha256\":\"" SHA64 "\"}}");
    CHECK(fw.offers == 1 && fw.size == 4096 && !fw.busy && !strcmp(fw.version, "1.2.3") && !strcmp(fw.sha, SHA64));
    gate_ok = false;
    feed("{\"t\":\"fw.offer\",\"version\":\"1.2.3\",\"size\":1,\"sha256\":\"" SHA64 "\"}");   // flat form
    CHECK(fw.offers == 2 && fw.busy);
    gate_ok = true;
    // wrong or missing types reach fw_update as NULL / 0, which it refuses
    feed("{\"t\":\"fw.offer\",\"p\":{\"version\":7,\"size\":\"big\"}}");
    CHECK(fw.offers == 3 && !strcmp(fw.version, "<null>") && !strcmp(fw.sha, "<null>") && fw.size == 0);
    feed("{\"t\":\"fw.offer\",\"p\":{\"version\":\"1\",\"size\":1e99,\"sha256\":\"x\"}}");
    CHECK(fw.offers == 4 && fw.size == 0);
    // no session: not heard
    end_session(); memset(&fw, 0, sizeof fw);
    feed("{\"t\":\"fw.offer\",\"p\":{\"version\":\"1.2.3\",\"size\":4096,\"sha256\":\"" SHA64 "\"}}");
    CHECK(fw.offers == 0);
}

static void fw_frame_routes(void)
{
    uint32_t bad0, unk0, bad1, unk1;
    memset(&fw, 0, sizeof fw);
    pro_cable_counters(&bad0, &unk0);
    const uint8_t slice[3] = { 0xAB, 2, 3 };
    pro_cable_on_frame(CABLE_FRAME_VERSION, CABLE_TYPE_FW, slice, sizeof slice, NULL);
    pro_cable_counters(&bad1, &unk1);
    CHECK(fw.slices == 1 && fw.slice_len == 3 && fw.first == 0xAB && unk1 == unk0 && bad1 == bad0);
    fw.ticks = 0;
    now_us += 5000000;
    pro_cable_tick(NULL);
    CHECK(fw.ticks == 1 && fw.now == (uint32_t)(now_us / 1000));
}

// LOW: slices keep the silence timer alive, and so do the blocking calls (the slot erase on the offer, the read-back hash
// after the last slice) - the reader cannot hear the daemon meanwhile.
static void fw_keeps_the_session_alive(void)
{
    welcome(); memset(&fw, 0, sizeof fw);
    now_us += 10 * 1000000;
    const uint8_t slice[3] = { 1, 2, 3 };
    pro_cable_on_frame(CABLE_FRAME_VERSION, CABLE_TYPE_FW, slice, sizeof slice, NULL);   // 10 s after the welcome
    now_us += 10 * 1000000;                                                              // 20 s: silent but for the slice
    pro_cable_tick(NULL);
    CHECK(pro_cable_connected());
    block_us = 12 * 1000000;   // the final slice's checks take 12 s: the clock is refreshed after it returns
    pro_cable_on_frame(CABLE_FRAME_VERSION, CABLE_TYPE_FW, slice, sizeof slice, NULL);
    now_us += 5 * 1000000;
    pro_cable_tick(NULL);
    CHECK(pro_cable_connected());
    feed("{\"t\":\"fw.offer\",\"p\":{\"version\":\"1.2.3\",\"size\":4096,\"sha256\":\"" SHA64 "\"}}");   // erase: 12 s
    now_us += 5 * 1000000;
    pro_cable_tick(NULL);
    CHECK(pro_cable_connected());
    block_us = 0;
    end_session();
}

// LOW: the gate decides busy and holds voice off; a refusal that left nothing in flight releases it (no screen, no notice).
static void fw_offer_gate(void)
{
    welcome(); memset(&fw, 0, sizeof fw); gate_begins = gate_ends = 0;
    const char *offer = "{\"t\":\"fw.offer\",\"p\":{\"version\":\"1.2.3\",\"size\":4096,\"sha256\":\"" SHA64 "\"}}";
    offer_accepts = false; offer_active = false;                   // refused (a bad field), nothing in flight
    feed(offer);
    CHECK(gate_begins == 1 && !fw.busy && gate_ends == 1);
    offer_accepts = true;                                          // accepted: the gate stays held for the transfer
    feed(offer);
    CHECK(gate_begins == 2 && gate_ends == 1);
    offer_accepts = false; offer_active = true;                    // a second offer while one is in flight: not ours to release
    feed(offer);
    CHECK(gate_begins == 3 && gate_ends == 1);
    offer_active = false; gate_ok = false;                         // voice open: busy, and nothing to release but the call is safe
    feed(offer);
    CHECK(fw.busy);
    gate_ok = true;
    end_session();
}

// H3: the welcome starts the clock a fresh image is confirmed on (once per session-up), and the end of the session stops it.
static void fw_confirms_on_welcome(void)
{
    confirms = confirm_downs = notes = 0;
    welcome();
    CHECK(confirms == 1 && confirm_at == (uint32_t)(now_us / 1000) && notes == 0);
    welcome();                          // a repeat welcome on a live session is not a new session
    CHECK(confirms == 1 && confirm_downs == 0);
    end_session();
    CHECK(confirm_downs == 1);
    welcome();                          // a new session starts the clock again
    CHECK(confirms == 2);
    end_session();
}

// The AXP2101's power line goes out on a new session, once someone is listening; a keepalive welcome does not ask again.
static void power_reported_on_session_up(void)
{
    power_reports = 0;
    welcome();
    CHECK(power_reports == 1);
    welcome();
    CHECK(power_reports == 1);
    end_session();
}

static void session_down_aborts_then_new_offer_ok(void)
{
    welcome(); memset(&fw, 0, sizeof fw);
    end_session();
    CHECK(fw.aborts == 1 && !strcmp(fw.why, "session down"));
    welcome();
    feed("{\"t\":\"fw.offer\",\"p\":{\"version\":\"1.2.4\",\"size\":10,\"sha256\":\"" SHA64 "\"}}");
    CHECK(fw.offers == 1 && !strcmp(fw.version, "1.2.4"));
}

static void send_shapes(void)
{
    welcome(); reset();
    fw_update_send_accept();
    fw_update_send_progress(65536);
    fw_update_send_done();
    fw_update_send_error("bad sha256");
    CHECK(nsent == 4);
    CHECK(!strcmp(sent[0], "{\"t\":\"fw.accept\"}"));
    CHECK(!strcmp(sent[1], "{\"t\":\"fw.progress\",\"written\":65536}"));
    CHECK(!strcmp(sent[2], "{\"t\":\"fw.done\"}"));
    CHECK(!strcmp(sent[3], "{\"t\":\"fw.error\",\"message\":\"bad sha256\"}"));
    reset();
    fw_update_send_resend(4096);
    CHECK(nsent == 1 && !strcmp(sent[0], "{\"t\":\"fw.progress\",\"written\":4096,\"resend\":true}"));
}

// app.pick goes out only with an id that could have arrived whole (CABLE_APP_ID_MAX): a cut one would pick another app.
static void app_pick_shapes(void)
{
    welcome(); reset();
    CHECK(pro_cable_send_app_pick("codex") && nsent == 1);
    CHECK(!strcmp(sent[0], "{\"t\":\"app.pick\",\"app\":\"codex\"}"));
    CHECK(!pro_cable_send_app_pick(NULL) && !pro_cable_send_app_pick("") && !pro_cable_send_app_pick("abcdefghijklmnop"));
    CHECK(nsent == 1);
    CHECK(pro_cable_send_app_pick("abcdefghijklmno") && nsent == 2);
}

// A frame lost on the way in outside a transfer: ask for the snapshot once, not again within 2 s, never mid-transfer.
// A welcome that advertises `resync` gets the one request; an older daemon's gets the old swarms.list + agents.list.
static void link_resync_with(const char *welcome_json, bool new_daemon)
{
    feed(welcome_json); reset();
    now_us += 10000 * 1000;   // clear the previous window
    pro_cable_tick(NULL); CHECK(nsent == 0);                  // counter unchanged
    updates_sent = 0;
    link_corrupt++; pro_cable_tick(NULL);
    // `resync` names the seqs to replay, so it is never shed; the old refresh is two re-asks.
    if (new_daemon) CHECK(nsent == 1 && !strcmp(sent[0], "{\"t\":\"resync\"}") && updates_sent == 0);
    else CHECK(nsent == 2 && strstr(sent[0], "swarms.list") && strstr(sent[1], "agents.list") && updates_sent == 2);
    const int per = nsent;
    reset(); link_corrupt++; now_us += 1999 * 1000; pro_cable_tick(NULL); CHECK(nsent == 0);
    now_us += 1000 * 1000; pro_cable_tick(NULL);               // past 2 s: the pending loss is answered
    CHECK(nsent == per);
    reset(); offer_active = true; link_corrupt++; now_us += 6000 * 1000; pro_cable_tick(NULL);
    CHECK(nsent == 0);                                        // a transfer covers it with resend
    offer_active = false; pro_cable_tick(NULL); CHECK(nsent == 0);   // and the loss during it is not replayed
    end_session();
}
static void link_resync(void)
{
    link_resync_with("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"resync\"]}", true);
    link_resync_with("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"player.library\"]}", false);
}

// The daemon's `seq`: contiguous frames are silent; a hole counts and asks for a resync (rate-limited); a welcome
// restarts the count; a session whose welcome had no seq (an old daemon) is not checked; ending the session clears it.
// A frame without seq inside a numbered session is a restarted daemon's (a_new_daemon_ends_the_link).
static void seq_gaps(void)
{
    now_us += 10000 * 1000;   // clear link_resync's window
    feed("{\"t\":\"welcome\",\"seq\":0,\"machine\":{\"id\":\"m\",\"name\":\"M\"},\"features\":[\"resync\"]}");
    reset();
    const uint32_t g0 = pro_cable_seq_gaps();
    feed("{\"t\":\"ping\",\"seq\":1}"); feed("{\"t\":\"ping\",\"seq\":2}");
    pro_cable_tick(NULL);
    CHECK(pro_cable_seq_gaps() == g0);
    for (int i = 0; i < nsent; i++) CHECK(!strstr(sent[i], "resync"));
    reset();
    feed("{\"t\":\"ping\",\"seq\":4}");                 // 3 never arrived
    CHECK(pro_cable_seq_gaps() == g0 + 1);
    reset(); pro_cable_tick(NULL);
    CHECK(nsent == 1 && strstr(sent[0], "resync"));
    reset(); feed("{\"t\":\"ping\",\"seq\":5}"); pro_cable_tick(NULL);
    for (int i = 0; i < nsent; i++) CHECK(!strstr(sent[i], "resync"));   // 5 follows 4: back in step
    CHECK(pro_cable_seq_gaps() == g0 + 1);
    reset();
    feed("{\"t\":\"ping\",\"seq\":9}"); pro_cable_tick(NULL);        // a second hole inside the 2 s window
    CHECK(pro_cable_seq_gaps() == g0 + 2);
    int resyncs = 0;
    for (int i = 0; i < nsent; i++) resyncs += strstr(sent[i], "resync") != NULL;
    CHECK(resyncs == 0);
    reset(); now_us += 2000 * 1000; pro_cable_tick(NULL);
    CHECK(nsent == 1 && strstr(sent[0], "resync"));   // answered once the window passes
    reset();
    feed("{\"t\":\"welcome\",\"seq\":0,\"machine\":{\"id\":\"m\",\"name\":\"M\"},\"features\":[\"resync\"]}");   // the count starts over
    feed("{\"t\":\"ping\",\"seq\":1}");
    CHECK(pro_cable_seq_gaps() == g0 + 2);
    end_session();
    CHECK(decoder_resets >= 1);                               // the session ended: no half-frame carried over
    reset();
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m\",\"name\":\"M\"}}");   // a daemon without seq
    feed("{\"t\":\"ping\"}"); feed("{\"t\":\"ping\",\"seq\":40}");
    CHECK(pro_cable_seq_gaps() == g0 + 2);                    // a welcome without seq turns the check off for the session
    end_session();
}

// ---- a torn agent list: one not heard whole is not installed, and is asked for until a whole one lands ----
#define SEQ_WELCOME "{\"t\":\"welcome\",\"seq\":0,\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"resync\"]}"
#define PLAIN_WELCOME "{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"resync\"]}"
static int next_seq;   // the number the daemon gives its next frame, one that is lost on the way too
static void lost(void) { next_seq++; }
static void heard(const char *t) { feedf("{\"t\":\"%s\",\"seq\":%d}", t, next_seq++); }
static void heard_row(const char *id) { feedf("{\"t\":\"agent\",\"seq\":%d,\"id\":\"%s\"}", next_seq++, id); }
static void whole_list(void) { heard("agents.begin"); heard_row("a1"); heard_row("a2"); heard("agents.end"); }
static void torn_list(void) { heard("agents.begin"); heard_row("a1"); lost(); heard("agents.end"); }
// How many frames the tick `ms` from now sends.
static int asked_after(int ms)
{
    reset();
    now_us += (int64_t)ms * 1000;
    pro_cable_tick(NULL);
    return nsent;
}
// A resync, bare or naming the frames a seq gap lost (the lost-range tests below check which).
static bool resync_after(int ms)
{
    return asked_after(ms) == 1 &&
           (!strcmp(sent[0], "{\"t\":\"resync\"}") || !strncmp(sent[0], "{\"t\":\"resync\",\"lost\":[", 22));
}
static bool old_ask_after(int ms)
{
    return asked_after(ms) == 2 && !strcmp(sent[0], "{\"t\":\"swarms.list\"}") && !strcmp(sent[1], "{\"t\":\"agents.list\"}");
}
// A new session holding a whole list of two, with nothing to ask for and link_resync's window clear.
static void listed_session(const char *welcome_json)
{
    if (pro_cable_connected()) end_session();
    now_us += 10000 * 1000;
    feed(welcome_json);
    next_seq = 1;
    reset();
    whole_list();
    CHECK(nev == 1 && evs[0].kind == EV_AGENTS && evs[0].n1 == 2);
    CHECK(asked_after(0) == 0);
}
static void asks_every_2s(void)   // at the next tick, then each 2 s while no whole list comes
{
    CHECK(resync_after(0));
    for (int i = 0; i < 2; i++) { CHECK(asked_after(1999) == 0); CHECK(resync_after(1)); }
}

static void torn_list_is_kept_back(void)
{
    listed_session(SEQ_WELCOME);
    torn_list();
    CHECK(nev == 0);
    asks_every_2s();
}

static void a_lost_begin(void)
{
    listed_session(SEQ_WELCOME);
    lost(); heard_row("a1"); heard_row("a2");   // a row alone shows it
    CHECK(nev == 0);
    asks_every_2s();
    listed_session(SEQ_WELCOME);   // the rows lost with it: the end shows it
    lost(); lost(); heard("agents.end");
    CHECK(nev == 0);
    asks_every_2s();
}

static void a_lost_end(void)
{
    listed_session(SEQ_WELCOME);
    heard("agents.begin"); heard_row("a1"); heard_row("a2"); lost();
    heard("ping");   // the next frame shows it
    CHECK(nev == 0);
    asks_every_2s();
}

static void a_whole_list_stops_the_asking(void)
{
    listed_session(SEQ_WELCOME);
    torn_list();
    CHECK(resync_after(0));
    CHECK(resync_after(2000));
    reset();
    heard("agents.begin"); heard_row("b1"); heard_row("b2"); heard_row("b3"); heard("agents.end");
    CHECK(nev == 1 && evs[0].kind == EV_AGENTS && evs[0].n1 == 3);
    CHECK(!strcmp(rec_agent_ids[0], "b1") && !strcmp(rec_agent_ids[1], "b2") && !strcmp(rec_agent_ids[2], "b3"));
    CHECK(asked_after(10000) == 0);
}

static void a_gap_before_the_begin_tears_nothing(void)
{
    listed_session(SEQ_WELCOME);
    lost(); heard("ping");          // a gap with no list open is asked for once, as before
    CHECK(resync_after(0));
    CHECK(asked_after(2000) == 0);
    lost(); whole_list();
    CHECK(nev == 1 && evs[0].kind == EV_AGENTS && evs[0].n1 == 2);
    CHECK(resync_after(0));
    CHECK(asked_after(2000) == 0);
    listed_session(SEQ_WELCOME);    // the list before it was left open by its lost end
    heard("agents.begin"); heard_row("a1"); lost();
    whole_list();
    CHECK(nev == 1 && evs[0].kind == EV_AGENTS && evs[0].n1 == 2);
    CHECK(resync_after(0));
    CHECK(asked_after(2000) == 0);
}

// The Pro cannot know which frame a hole was: any hole inside a list keeps it back.
static void a_lost_ping_inside_a_list_tears_it(void)
{
    listed_session(SEQ_WELCOME);
    heard("agents.begin"); heard_row("a1"); lost(); heard_row("a2"); heard("agents.end");
    CHECK(nev == 0);
    asks_every_2s();
}

// It restarts the count, not the list: the daemon's frames go between the rows of one it is sending.
static void a_keepalive_welcome_inside_a_list(void)
{
    listed_session(SEQ_WELCOME);
    heard("agents.begin"); heard_row("a1");
    feed(SEQ_WELCOME); next_seq = 1;
    heard_row("a2"); heard("agents.end");
    CHECK(nev == 1 && evs[0].kind == EV_AGENTS && evs[0].n1 == 2);
    CHECK(asked_after(2000) == 0);
    heard("agents.begin"); lost(); heard_row("a2");   // a gap before it stays the list's
    feed(SEQ_WELCOME); next_seq = 1;
    heard_row("a3"); heard("agents.end");
    CHECK(nev == 0);
    asks_every_2s();
}

static void torn_without_resync_asks_the_old_way(void)
{
    listed_session("{\"t\":\"welcome\",\"seq\":0,\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"player.library\"]}");
    torn_list();
    CHECK(nev == 0);
    CHECK(old_ask_after(0));
    for (int i = 0; i < 2; i++) { CHECK(asked_after(1999) == 0); CHECK(old_ask_after(1)); }
    reset();
    whole_list();
    CHECK(nev == 1 && evs[0].kind == EV_AGENTS && evs[0].n1 == 2);
    CHECK(asked_after(10000) == 0);
}

static void torn_during_a_transfer(void)
{
    listed_session(SEQ_WELCOME);
    offer_active = true;
    torn_list();
    CHECK(nev == 0);
    CHECK(asked_after(0) == 0);
    CHECK(asked_after(6000) == 0);
    offer_active = false;
    asks_every_2s();
}

static void the_session_ends_the_asking(void)
{
    listed_session(SEQ_WELCOME);
    torn_list();
    CHECK(nev == 0);
    end_session();
    feed(SEQ_WELCOME);
    CHECK(asked_after(0) == 0);
    CHECK(asked_after(2000) == 0);
    listed_session(SEQ_WELCOME);   // another host on the live link: its welcome asks for its own lists, nothing else does
    torn_list();
    CHECK(resync_after(0));
    reset();
    feed("{\"t\":\"welcome\",\"seq\":0,\"machine\":{\"id\":\"m2\",\"name\":\"Box\"},\"features\":[\"resync\"]}");
    CHECK(nsent == 2 && strstr(sent[0], "machines.list") && strstr(sent[1], "agents.list"));
    CHECK(asked_after(2000) == 0);
}

static void no_seq_is_as_today(void)
{
    listed_session(PLAIN_WELCOME);
    torn_list();
    CHECK(nev == 1 && evs[0].kind == EV_AGENTS && evs[0].n1 == 1);
    heard_row("a1");   // no list open
    CHECK(nev == 1);
    CHECK(asked_after(0) == 0);
    heard("agents.end");
    CHECK(nev == 0);
    CHECK(asked_after(2000) == 0);
    // A daemon that restarted as an older one inside the silence window: its welcome ends the check and the asking.
    listed_session(SEQ_WELCOME);
    torn_list();
    CHECK(resync_after(0));
    feed(PLAIN_WELCOME);
    CHECK(asked_after(2000) == 0);
    listed_session(SEQ_WELCOME);
    heard("agents.begin"); heard_row("a1"); lost(); heard_row("a3");
    CHECK(resync_after(0));
    feed(PLAIN_WELCOME);
    heard("agents.end");
    CHECK(nev == 1 && evs[0].kind == EV_AGENTS && evs[0].n1 == 2);
    CHECK(asked_after(2000) == 0);
    end_session();
}


// Ticks every 5 s for `s` seconds, answering each with a ping when `pings` (a Pro that hears the daemon but cannot greet it).
static void alone_for(int s, bool pings)
{
    for (int t = 0; t < s; t += 5) {
        now_us += 5 * 1000000;
        if (pings) feed("{\"t\":\"ping\"}");
        pro_cable_tick(NULL);
    }
}

// The self re-plug: after a cold start beside a booting Mac the Pro's link stayed dead until a hand replugged it. With a host
// driving the port and no session for 30 s, the Pro drops off the bus so the Mac enumerates it afresh; the waits double to
// 10 min so a Mac with no daemon sees it rarely; never during a session, an update or an open recording.
static void self_replug(void)
{
    if (pro_cable_connected()) end_session();
    welcome(); end_session();             // the earlier tests ran with the host there: a session resets the wait to 30 s
    replugs = 0; offer_active = false; voice_is_open = false;
    host_present = false;
    pro_cable_tick(NULL);                 // no host yet: nothing counts
    host_present = true;
    alone_for(25, true);
    now_us += 4 * 1000000; pro_cable_tick(NULL);
    CHECK(replugs == 0);                  // 29 s with pings but no welcome: not yet
    now_us += 1 * 1000000; pro_cable_tick(NULL);
    CHECK(replugs == 1);                  // 30 s
    // Backoff: 60, 120, 240, 480, then 600 s each.
    const int waits[] = { 60, 120, 240, 480, 600, 600 };
    for (int i = 0; i < 6; i++) {
        alone_for(waits[i] - 5, false);
        CHECK(replugs == 1 + i);
        alone_for(5, false);
        CHECK(replugs == 2 + i);
    }
    // No host: an hour unplugged (or the Mac off) never counts, and does not reset the wait (the re-plug itself makes the
    // host vanish for a moment, so a reset there would loop at 30 s).
    host_present = false;
    alone_for(3600, false);
    CHECK(replugs == 7);
    host_present = true;
    alone_for(595, false);
    CHECK(replugs == 7);
    alone_for(5, false);
    CHECK(replugs == 8);
    // A session: never during it, and it resets the wait to 30 s after it ends.
    welcome();
    for (int t = 0; t < 900; t += 10) { now_us += 10 * 1000000; feed("{\"t\":\"ping\"}"); pro_cable_tick(NULL); }
    CHECK(replugs == 8 && pro_cable_connected());
    now_us += 10 * 1000000; pro_cable_tick(NULL);   // the last tick of the session: 10 s since the ping
    end_session();                                   // 26 s: silence ends it
    alone_for(25, false);
    CHECK(replugs == 8);
    alone_for(5, false);
    CHECK(replugs == 9);                  // 30 s after the session's last tick
    // An update or a recording in flight: never, and the clock restarts when it ends.
    offer_active = true;
    alone_for(120, false);
    CHECK(replugs == 9);
    offer_active = false;
    voice_is_open = true;
    alone_for(120, false);
    CHECK(replugs == 9);
    voice_is_open = false;
    alone_for(55, false);
    CHECK(replugs == 9);                  // the wait is 60 s now, counted from the end of the recording
    alone_for(5, false);
    CHECK(replugs == 10);
    host_present = true;
}

// A welcome is longer than one read (295 B with the features, the reader hands over 256 B at a time), so its first read can
// land at the 30 s deadline with the rest still due. That is a link coming up: the re-plug waits for the frame. A partial
// that never completes is dropped by the reader after 300 ms, and the re-plug goes ahead on the next tick.
static void replug_spares_a_frame_in_flight(void)
{
    if (pro_cable_connected()) end_session();
    welcome(); end_session();             // a session resets the wait to 30 s from its last tick
    replugs = 0; host_present = true;
    alone_for(25, false);
    now_us += 5 * 1000000;
    rx_pending = true;                    // 256 B of the welcome are in
    pro_cable_tick(NULL);
    CHECK(replugs == 0);
    rx_pending = false;                   // the rest: the session comes up
    now_us += 10 * 1000;
    welcome();
    pro_cable_tick(NULL);
    CHECK(replugs == 0 && pro_cable_connected());
    // The stale partial: the tail never comes.
    end_session();
    alone_for(25, false);
    now_us += 5 * 1000000;
    rx_pending = true;
    pro_cable_tick(NULL);
    CHECK(replugs == 0);
    now_us += 300 * 1000;
    rx_pending = false;                   // the reader dropped it
    pro_cable_tick(NULL);
    CHECK(replugs == 1 && !pro_cable_connected());
    host_present = true;
}

// ---- the host gone: the link drops at once, the screen holds until the silence ----
// A reader tick `ms` after the last one, with the host there or not.
static void host_tick(bool host, int ms)
{
    now_us += (int64_t)ms * 1000;
    host_present = host;
    pro_cable_tick(NULL);
}
// A session from a welcome now, the host there (the reader saw it before the welcome came, as a real host's would).
static void fresh_session(void)
{
    if (pro_cable_connected()) end_session();
    host_tick(true, 0);
    welcome();
}

// The host absent on ticks 300 ms apart ends the link (the session, the transfer, the half-received frame, the fresh
// image's session count) and nothing pro_app shows.
static void unplug_drops_the_link_only(void)
{
    fresh_session();
    reset(); memset(&fw, 0, sizeof fw);
    const int downs = confirm_downs, resets = decoder_resets;
    host_tick(false, 0);
    host_tick(false, 299);
    CHECK(pro_cable_connected());
    host_tick(false, 1);
    CHECK(!pro_cable_connected() && nev == 0);
    CHECK(confirm_downs == downs + 1 && decoder_resets == resets + 1);
    CHECK(fw.aborts == 1 && !strcmp(fw.why, "session down"));
    end_session();
    host_present = true;
}

// A present tick in between starts the 300 ms again: a misread of the bus never aborts a transfer.
static void a_usb_blip_keeps_the_session(void)
{
    fresh_session();
    host_tick(false, 0);
    host_tick(true, 100);
    host_tick(false, 100);
    host_tick(false, 299);
    CHECK(pro_cable_connected());
    host_tick(false, 1);
    CHECK(!pro_cable_connected());
    end_session();
    host_present = true;
}

// 15 s after the last frame the rest goes, once: the machines, then the link pro_app shows.
static void the_hold_clears_at_silence(void)
{
    fresh_session();
    const int64_t last = now_us;
    const int downs = confirm_downs;
    host_tick(false, 0);
    host_tick(false, 300);
    CHECK(!pro_cable_connected());
    reset();
    now_us = last + 15 * 1000000;
    pro_cable_tick(NULL);
    CHECK(nev == 0);
    now_us = last + 16 * 1000000;
    pro_cable_tick(NULL);
    CHECK(nev == 2 && evs[0].kind == EV_MACHINES && evs[0].n1 == 0 && evs[1].kind == EV_LINK && evs[1].n1 == 0);
    host_tick(false, 1000);
    CHECK(nev == 2);
    CHECK(confirm_downs == downs + 1);
    host_present = true;
}

// The same computer's welcome inside the hold is a new session (its lists asked for, the fresh image's count started) on
// a screen that never went: pro_app_link(true) there would read as another computer and empty the app ring. It is a
// relink instead: the library request the unplug dropped is asked again, so a turn that ended unplugged shows at once.
// The new sweep takes only the answer to its own request: neither the one asked before the unplug nor the page the
// daemon pushes unasked. Another computer's welcome is a new link for pro_app, as today, and no relink.
static void welcome_inside_the_hold(void)
{
    static const char *page = "{\"t\":\"player.library\",\"request\":%d,\"offset\":0,\"total\":1,\"machines\":1,\"rows\":["
        "{\"id\":\"h1\",\"machineId\":\"m1\",\"name\":\"H1\",\"engine\":\"claude\",\"status\":\"failed\",\"ageSeconds\":3}]}";
    fresh_session();
    const int64_t last = now_us;
    CHECK(pro_cable_request_library(0, 7));   // its answer is lost with the cable
    host_tick(false, 0);
    host_tick(false, 300);
    CHECK(!pro_cable_connected());
    host_tick(true, 4700);
    reset();
    const int ups = confirms;
    welcome();
    CHECK(pro_cable_connected() && nev == 1 && evs[0].kind == EV_RELINK);
    CHECK(nsent == 2 && strstr(sent[0], "machines.list") && strstr(sent[1], "agents.list"));
    CHECK(confirms == ups + 1);
    feedf(page, 7);
    feedf(page, 0);
    CHECK(nev == 1);
    CHECK(pro_cable_request_library(0, 8));   // pro_app's next tick
    feedf(page, 7);
    CHECK(nev == 1);
    feedf(page, 8);
    CHECK(nev == 2 && evs[1].kind == EV_LIBRARY && evs[1].n1 == 1 && !strcmp(evs[1].c, "failed"));
    reset();
    now_us = last + 16 * 1000000;   // the hold's old silence mark
    pro_cable_tick(NULL);
    CHECK(pro_cable_connected() && nev == 0);
    host_tick(false, 0);
    host_tick(false, 300);
    CHECK(!pro_cable_connected());
    host_tick(true, 4700);
    reset();
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m2\",\"name\":\"Box\"}}");
    CHECK(pro_cable_connected() && nev == 1 && evs[0].kind == EV_LINK && evs[0].n1 == 1 && !strcmp(evs[0].a, "Box"));
    end_session();
}

// A fresh image is confirmed after a session up 30 s without a break (fw_update.c): the session before an unplug, and the
// time unplugged, never count toward it.
static void unplug_never_brings_confirmation_closer(void)
{
    fresh_session();
    const int64_t t0 = now_us;
    for (int s = 5; s <= 20; s += 5) {
        now_us = t0 + (int64_t)s * 1000000;
        feed("{\"t\":\"ping\"}");
        pro_cable_tick(NULL);
    }
    host_tick(false, 0);   // T0 + 20 s: unplugged, the link drops at T0 + 20.3 s
    for (int ms = 100; ms < 5000; ms += 100) host_tick(false, 100);
    CHECK(!pro_cable_connected());
    host_tick(true, 100);   // T0 + 25 s
    welcome();
    for (int s = 30; s <= 55; s += 5) {
        now_us = t0 + (int64_t)s * 1000000;
        feed("{\"t\":\"ping\"}");
        pro_cable_tick(NULL);
        CHECK(session_30s((uint32_t)(now_us / 1000)) == (s >= 55));
    }
    end_session();
}

// An image no welcome ever reaches keeps its session count at 0 through host arrivals and pings: only the idle rule can
// confirm it, as today.
static void arrivals_without_a_welcome_never_confirm(void)
{
    if (pro_cable_connected()) end_session();
    const int ups = confirms, downs = confirm_downs;
    for (int i = 0; i < 3; i++) {
        host_tick(false, 1000);
        host_tick(false, 1000);
        host_tick(true, 1000);
        feed("{\"t\":\"ping\"}");
        host_tick(true, 1000);
    }
    CHECK(confirms == ups && confirm_downs == downs && !session_30s((uint32_t)(now_us / 1000)));
}

// The welcome that starts a session after a host arrival logs how long the arrival waited for it, with no identifier.
static void the_welcome_is_timed_from_the_host(void)
{
    if (pro_cable_connected()) end_session();
    block_us = 0;
    const char *line = NULL;
    host_tick(false, 1000);
    host_tick(true, 1000);   // T: the host arrives
    now_us += 420 * 1000;
    log_clear();
    welcome();
    CHECK(timed_lines(&line) == 1 && !strcmp(line, "session up 420 ms after host"));
    log_clear();
    welcome();   // a keepalive
    CHECK(timed_lines(NULL) == 0);
    host_tick(false, 100);   // a blip the session rides through
    host_tick(true, 100);
    CHECK(pro_cable_connected());
    end_session();   // silence, the host there but for the blip: no arrival to time the next session from
    log_clear();
    welcome();
    CHECK(timed_lines(NULL) == 0);
    end_session();
    host_tick(false, 1000);
    log_clear();
    host_tick(true, 1000);   // T2
    for (int i = 0; i < 12; i++) host_tick(true, 250);
    CHECK(timed_lines(NULL) == 0);   // 3 s of a host and no welcome
    now_us += 500 * 1000;
    welcome();
    CHECK(timed_lines(&line) == 1 && !strcmp(line, "session up 3500 ms after host"));
    end_session();
}

// The first screen's line while no session is up, as the round dial's wordmark hint: no USB host (gone 300 ms, the link's own
// rule) is "Check the USB cable."; a host no welcome has answered for 5 s since it arrived or the last session ended is
// "Open Harness on your computer."; else none. pro_app hears only a change: the tick runs on every read and the setter takes its lock.
static void link_hint(void)
{
    if (pro_cable_connected()) end_session();
    host_tick(false, 1000);
    host_tick(false, 300);
    CHECK(hint_now == POD_HINT_NO_COMPUTER);
    int calls = hint_calls;
    host_tick(false, 1000);
    CHECK(hint_calls == calls);   // the same hint: not told again
    host_tick(true, 1000);        // the host arrives
    CHECK(hint_now == POD_HINT_NONE);
    host_tick(true, 4999);
    CHECK(hint_now == POD_HINT_NONE);
    host_tick(true, 1);           // 5 s and no welcome
    CHECK(hint_now == POD_HINT_OPEN_APP && hint_calls == calls + 2);
    welcome();
    host_tick(true, 10);
    CHECK(hint_now == POD_HINT_NONE);
    calls = hint_calls;
    for (int i = 0; i < 4; i++) { feed("{\"t\":\"ping\"}"); host_tick(true, 5000); }
    CHECK(pro_cable_connected() && hint_now == POD_HINT_NONE && hint_calls == calls);   // none for the whole session
    // The silence ends the session with the host there: 5 s from the session's last tick, open the app again.
    end_session();
    CHECK(hint_now == POD_HINT_NONE);
    host_tick(true, 4999);
    CHECK(hint_now == POD_HINT_NONE);
    host_tick(true, 1);
    CHECK(hint_now == POD_HINT_OPEN_APP);
    // Unplugged in a session: the line names the cable once the link drops; plugged back, none for 5 s, then open the app.
    welcome();
    host_tick(true, 10);
    host_tick(false, 0);
    CHECK(hint_now == POD_HINT_NONE);   // still in the session
    host_tick(false, 300);
    CHECK(!pro_cable_connected() && hint_now == POD_HINT_NO_COMPUTER);
    host_tick(true, 1000);
    CHECK(hint_now == POD_HINT_NONE);
    host_tick(true, 4999);
    CHECK(hint_now == POD_HINT_NONE);
    host_tick(true, 1);
    CHECK(hint_now == POD_HINT_OPEN_APP);
    end_session();
}

// The Pro's own re-plug (replug_tick) and a misread of the bus take the host away for under 300 ms: the line on the glass stays
// through it, as the link does, and never flashes "Check the USB cable.". The host back is the same host, not an arrival: its 5 s
// for a welcome are long gone, so the line does not blank for another 5 s after every re-plug either.
static void link_hint_rides_a_blip(void)
{
    if (pro_cable_connected()) end_session();
    host_tick(false, 1000);
    host_tick(false, 300);
    host_tick(true, 1000);
    host_tick(true, 5000);
    CHECK(hint_now == POD_HINT_OPEN_APP);
    const int calls = hint_calls;
    host_tick(false, 100);   // off the bus: the re-plug's pull-up let go, the host not enumerating it yet
    host_tick(false, 199);
    CHECK(hint_now == POD_HINT_OPEN_APP && hint_calls == calls);
    host_tick(true, 100);    // enumerated again
    CHECK(hint_now == POD_HINT_OPEN_APP && hint_calls == calls);
    // A blip inside a real arrival's 5 s does not restart them: the line comes 5 s after the arrival.
    host_tick(false, 1000);
    host_tick(false, 300);
    host_tick(true, 1000);   // a real arrival
    CHECK(hint_now == POD_HINT_NONE);
    host_tick(true, 3000);
    host_tick(false, 100);
    host_tick(true, 100);
    CHECK(hint_now == POD_HINT_NONE);
    host_tick(true, 1800);   // 5 s after the arrival
    CHECK(hint_now == POD_HINT_OPEN_APP);
    host_tick(false, 100);   // a real unplug: the line names the cable once the host has been gone 300 ms
    host_tick(false, 299);
    CHECK(hint_now == POD_HINT_OPEN_APP);
    host_tick(false, 1);
    CHECK(hint_now == POD_HINT_NO_COMPUTER);
    host_present = true;
}

// ---- the hello task: a host arriving is greeted at once ----
#define HELLO_WELCOME "{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"player.library\"]}"
#define HELLO_PING    "{\"t\":\"ping\"}"

// Runs a fresh hello task (its pacing zeroed, as at boot) from now, the host `host` at the start, through the first
// wake at or past end_ms; hellos[] and wakes[] hold when each went. No session at the start.
static int hello_run(bool host, const hello_step_t *script, int steps, int end_ms)
{
    if (pro_cable_connected()) end_session();
    reset();
    CHECK(hello_fn);
    host_present = host;
    hello_script = script; hello_steps = steps; hello_next = 0; hello_end_ms = end_ms; nhellos = 0; nwakes = 0;
    hello_start_us = now_us;
    hello_running = true;
    if (!setjmp(hello_out)) hello_fn(NULL);
    hello_running = false;
    return nhellos;
}
// The first wake at or past `us` into the run, and the wake after the one at `us`.
static int64_t wake_from(int64_t us)
{
    if (us <= 0) return 0;
    for (int i = 0; i < nwakes; i++)
        if (wakes[i] >= us) return wakes[i];
    fprintf(stderr, "no wake at or past %lld us into the hello run\n", (long long)us);
    abort();
}
static int64_t wake_after(int64_t us) { return wake_from(us + 1); }

// No session: a hello every 2 s. A host arriving: one at the next wake and at every wake for 3 s, none skipped on the
// wakes' jitter, then 2 s after the last, as before. Never two within 250 ms.
static void hello_greets_on_arrival(void)
{
    const hello_step_t script[] = { { 2500, 1, NULL } };
    hello_run(false, script, 1, 8000);
    CHECK(nhellos >= 2 && hellos[0] == 0 && hellos[1] == wake_from(2000000));
    const int64_t arrived = wake_from(2500000);
    int h = 2;
    for (int64_t w = arrived; w <= arrived + 3000000; w = wake_after(w)) CHECK(h < nhellos && hellos[h++] == w);
    CHECK(h >= 2 + 12 && hellos[h - 1] - hellos[2] < (int64_t)(h - 3) * 252000);   // 12 or 13, a wake apart
    CHECK(nhellos == h + 1 && hellos[h] == wake_from(hellos[h - 1] + 2000000));
    for (int i = 1; i < nhellos; i++) CHECK(hellos[i] - hellos[i - 1] >= 250000);
    host_present = true;
}

// The welcome ends the burst: the next hello is the session's keepalive, 15 s after the last one.
static void a_welcome_ends_the_burst(void)
{
    const hello_step_t script[] = {
        { 500, 1, NULL },
        { 1250, -1, HELLO_WELCOME },   // after the arrival's 3rd hello (at about 1000)
        { 6000, -1, HELLO_PING }, { 11000, -1, HELLO_PING },
    };
    CHECK(hello_run(false, script, 4, 16100) == 5);
    CHECK(hellos[0] == 0 && hellos[1] == wake_from(500000));
    CHECK(hellos[2] == wake_after(hellos[1]) && hellos[3] == wake_after(hellos[2]) && hellos[3] < 1250000);
    CHECK(hellos[4] == wake_from(hellos[3] + 15000000));
    CHECK(pro_cable_connected());
    end_session();
}

// A burst is greetings only: arrivals the daemon pings but never welcomes leave a fresh image's session count at 0.
static void hello_burst_never_confirms(void)
{
    const int ups = confirms, downs = confirm_downs;
    const hello_step_t script[] = {
        { 1000, 1, NULL }, { 1500, -1, HELLO_PING }, { 3000, 0, NULL },
        { 5000, 1, NULL }, { 5500, -1, HELLO_PING }, { 7000, 0, NULL },
        { 9000, 1, NULL }, { 9500, -1, HELLO_PING },
    };
    hello_run(false, script, 8, 12000);
    int at_arrival = 0;   // the burst did run at each one
    for (int i = 0; i < nhellos; i++)
        at_arrival += hellos[i] == wake_from(1000000) || hellos[i] == wake_from(5000000) || hellos[i] == wake_from(9000000);
    CHECK(at_arrival == 3);
    CHECK(confirms == ups && confirm_downs == downs && !pro_cable_connected());
    host_present = true;
}

// ---- the devices restarted: a frame with no seq inside a numbered session ----
// A new devices process opens the port and pings at once, before the Pro's next hello: it never had this session's
// welcome, so it numbers nothing. Its pings kept the 15 s silence away, so the Pro held the old session's roster until
// its keepalive hello, up to 15 s later. The tick after that frame ends the link instead, and the next hello gets the new
// daemon's welcome: a relink that asks for everything again.
#define NEW_DAEMON_PING "{\"t\":\"ping\"}"
// A numbered session from a welcome now, the host there, nothing recorded yet.
static void numbered_session(void)
{
    if (pro_cable_connected()) end_session();
    host_tick(true, 0);
    feed(SEQ_WELCOME);
    next_seq = 1;
    reset();
}
static bool logged(const char *line)
{
    for (int i = 0; i < log_count && i < LOG_LINES; i++)
        if (!strcmp(log_ring[i], line)) return true;
    return false;
}

// Ended on the tick, not inside the frame (the decoder is never reset inside its own callback), and once. The screen keeps
// what it shows, with no hint, and the new daemon's welcome relinks.
static void a_new_daemon_ends_the_link(void)
{
    numbered_session();
    heard("ping");
    memset(&fw, 0, sizeof fw);
    const int downs = confirm_downs, resets = decoder_resets, restarts = chief_restarts;
    log_clear();
    feed(NEW_DAEMON_PING);
    CHECK(pro_cable_connected() && decoder_resets == resets);
    host_tick(true, 100);
    CHECK(!pro_cable_connected() && nev == 0 && hint_now == POD_HINT_NONE);
    CHECK(decoder_resets == resets + 1 && confirm_downs == downs + 1 && fw.aborts == 1);
    CHECK(logged("session down (daemon restarted)") && chief_restarts == restarts + PRO);
    reset();
    feed(SEQ_WELCOME);
    next_seq = 1;
    CHECK(pro_cable_connected() && nev == 1 && evs[0].kind == EV_RELINK);
    CHECK(nsent == 2 && strstr(sent[0], "machines.list") && strstr(sent[1], "agents.list"));
    heard("ping");
    host_tick(true, 100);
    CHECK(pro_cable_connected() && decoder_resets == resets + 1);
    end_session();
}

// The hello after the new daemon's first frame comes at the next wake when the last one is 2 s old (HELLO_ALONE_MS), else
// 2 s after it; never at the session's 15 s keepalive. The roster is stale from that frame to the welcome: a wake here,
// 2 s and a wake at most.
static void a_new_daemon_is_greeted_within_2s(void)
{
    const hello_step_t quiet[] = {
        { 500, 1, NULL },
        { 1250, -1, SEQ_WELCOME },                  // after the arrival's 3rd hello (at about 1000)
        { 6000, -1, "{\"t\":\"ping\",\"seq\":1}" },
        { 8000, -1, NEW_DAEMON_PING },              // the devices restarted
        { 8600, -1, SEQ_WELCOME },                  // the new devices answer the hello
    };
    CHECK(hello_run(false, quiet, 5, 9000) == 5);
    CHECK(hellos[3] < 1250000 && hellos[4] == wake_from(8000000) && hellos[4] - 8000000 < 252000);
    CHECK(pro_cable_connected() && nev == 2 && evs[0].kind == EV_LINK && evs[1].kind == EV_RELINK);
    const hello_step_t after_keepalive[] = {
        { 500, 1, NULL },
        { 1250, -1, SEQ_WELCOME },
        { 6000, -1, "{\"t\":\"ping\",\"seq\":1}" }, { 11000, -1, "{\"t\":\"ping\",\"seq\":2}" },
        { 16500, -1, NEW_DAEMON_PING },             // half a second after the keepalive hello
        { 18500, -1, SEQ_WELCOME },
    };
    CHECK(hello_run(false, after_keepalive, 6, 19000) == 6);
    CHECK(hellos[4] == wake_from(hellos[3] + 15000000) && hellos[4] < 16500000);
    CHECK(hellos[5] == wake_from(hellos[4] + 2000000) && hellos[5] - 16500000 < 2000000);
    CHECK(pro_cable_connected() && evs[nev - 1].kind == EV_RELINK);
    end_session();
}

// Without numbering there is nothing to check: a session whose welcome had no seq (an old daemon, or one that restarted as
// one) never ends on a frame.
static void no_numbering_never_trips(void)
{
    if (pro_cable_connected()) end_session();
    host_tick(true, 0);
    feed(PLAIN_WELCOME);
    feed(NEW_DAEMON_PING);
    feed("{\"t\":\"agents.begin\"}");
    host_tick(true, 100);
    CHECK(pro_cable_connected());
    numbered_session();
    feed(PLAIN_WELCOME);   // the check is off from here
    feed(NEW_DAEMON_PING);
    host_tick(true, 100);
    CHECK(pro_cable_connected());
    end_session();
}

// The frame of `json` as the daemon writes it, into the reader's decoder: its first `n` bytes (0: all), the payload's byte
// `hit` flipped on the way (-1: none).
static void on_wire(cable_decoder_t *d, const char *json, int n, int hit)
{
    uint8_t f[64];
    const int len = cable_frame_encode(CABLE_TYPE_JSON, (const uint8_t *)json, strlen(json), f, sizeof f);
    CHECK(len > 0 && n <= len);
    if (hit >= 0) f[CABLE_HEADER_BYTES + hit] ^= 1;
    cable_decoder_feed(d, f, n ? (size_t)n : (size_t)len, pro_cable_on_frame, NULL);
}

// Only a whole JSON frame the Pro reads says the daemon forgot. A binary frame, a JSON one it refuses, and on the wire a
// frame whose CRC fails, one cut short whose rest never came (the reader drops it after 300 ms) or one cut by the next
// frame never end the link, though none of them carries a seq. The first one's bytes whole do.
static void only_a_whole_frame_trips(void)
{
    static cable_decoder_t d;
    numbered_session();
    const int resets = decoder_resets;
    const uint8_t blob[4] = { 1, 2, 3, 4 };
    memset(&fw, 0, sizeof fw);
    pro_cable_on_frame(CABLE_FRAME_VERSION, CABLE_TYPE_FW, blob, sizeof blob, NULL);
    pro_cable_on_frame(CABLE_FRAME_VERSION, CABLE_TYPE_PCM, blob, sizeof blob, NULL);
    pro_cable_on_frame(CABLE_FRAME_VERSION, CABLE_TYPE_LOG, blob, sizeof blob, NULL);
    pro_cable_on_frame(CABLE_FRAME_VERSION, 0x7f, blob, sizeof blob, NULL);
    CHECK(fw.slices == 1);
    uint32_t bad0, unknown0, bad1, unknown1;
    pro_cable_counters(&bad0, &unknown0);
    feed("{\"t\":\"ping\"");                                     // cut short
    feed("[1]");                                                 // not an object
    feed("{\"t\":\"ping\"} x");                                  // bytes after it
    feed("{\"t\":\"ping\",\"a\":[[[[[[[[[[[[[1]]]]]]]]]]]]]}");   // deeper than the guard takes
    pro_cable_counters(&bad1, &unknown1);
    CHECK(bad1 == bad0 + 4);
    cable_decoder_init(&d);
    on_wire(&d, "{\"t\":\"ping\",\"seq\":1}", 0, 13);   // "seq" hit: it reads "req", and the CRC fails
    on_wire(&d, NEW_DAEMON_PING, 10, -1);               // cut short, and the reader gives up on it
    CHECK(cable_decoder_expire(&d, pro_cable_on_frame, NULL));
    on_wire(&d, NEW_DAEMON_PING, 10, -1);               // cut by the next frame
    on_wire(&d, "{\"t\":\"ping\",\"seq\":2}", 0, -1);
    CHECK(d.corrupt_frames == 3);
    host_tick(true, 100);
    CHECK(pro_cable_connected() && decoder_resets == resets);
    on_wire(&d, "{\"t\":\"ping\",\"req\":1}", 0, -1);
    host_tick(true, 100);
    CHECK(!pro_cable_connected() && decoder_resets == resets + 1);
    end_session();
}

// A recording, or a clip waiting for its reply, was the old daemon's: the new one never heard of it, and the cable still
// carries the PCM, so nothing else would stop the mic. It ends as on a link drop, telling no one (pro_voice_link_lost).
static void a_new_daemon_ends_the_voice(void)
{
    numbered_session();
    voice_is_open = true;
    const int losts = voice_losts;
    feed(NEW_DAEMON_PING);
    CHECK(voice_losts == losts);
    host_tick(true, 100);
    CHECK(!pro_cable_connected() && voice_losts == losts + 1 && !voice_is_open);
    host_tick(true, 100);
    CHECK(voice_losts == losts + 1);
    end_session();
}

// The new daemon's welcome can come in the read that brought its first ping, before the tick. On the live link it reads
// as a keepalive's, which neither relinks nor ends the voice, so the tick still ends the link and the welcome to the next
// hello relinks.
static void a_new_daemon_welcome_before_the_tick(void)
{
    numbered_session();
    voice_is_open = true;
    const int losts = voice_losts;
    feed(NEW_DAEMON_PING);
    feed(SEQ_WELCOME);
    CHECK(pro_cable_connected() && nev == 0 && nsent == 1 && strstr(sent[0], "pong"));
    host_tick(true, 100);
    CHECK(!pro_cable_connected() && voice_losts == losts + 1);
    reset();
    feed(SEQ_WELCOME);
    CHECK(pro_cable_connected() && nev == 1 && evs[0].kind == EV_RELINK);
    CHECK(nsent == 2 && strstr(sent[0], "machines.list") && strstr(sent[1], "agents.list"));
    end_session();
}


static uint32_t features_of(const char *json)
{
    cJSON *w = cJSON_Parse(json);
    CHECK(w);
    uint32_t f = cable_features_parse(w);
    cJSON_Delete(w);
    return f;
}

// The 16-entry and strings-only rules hold for the new names too.
static void features_apps_switch_and_question_tier(void)
{
    CHECK(features_of("{\"features\":[\"apps.switch\",\"question.tier\",\"resync\"]}") ==
          (CABLE_FEATURE_APPS_SWITCH | CABLE_FEATURE_QUESTION_TIER | CABLE_FEATURE_RESYNC));
    CHECK(features_of("{\"features\":[\"apps.switch\"]}") == CABLE_FEATURE_APPS_SWITCH);
    CHECK(features_of("{\"features\":[\"question.tier\"]}") == CABLE_FEATURE_QUESTION_TIER);
    CHECK(features_of("{\"features\":[\"apps.switch\",\"question.tier\",\"a\",\"b\",\"c\",\"d\",\"e\",\"f\","
                      "\"g\",\"h\",\"i\",\"j\",\"k\",\"l\",\"m\",\"n\",\"o\"]}") == 0);
    CHECK(features_of("{\"features\":[\"apps.switch\",3]}") == 0);
}

// `tier: "list"` (a question told again) is silent only when the welcome listed question.tier; anything else is an alert.
static void question_tier_list(void)
{
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"question.tier\"]}");
    const char *tiers[] = { ",\"tier\":\"list\"", ",\"tier\":\"alert\"", "", ",\"tier\":7", ",\"tier\":\"List\"" };
    for (int i = 0; i < 5; i++) {
        reset();
        feedf("{\"t\":\"question\",\"agentId\":\"a\",\"id\":\"q\"%s,\"questions\":[{\"q\":\"x\"}]}", tiers[i]);
        CHECK(nev == 1 && evs[0].kind == EV_QUESTION && evs[0].n1 == (i == 0));
    }
    welcome();   // its features do not list question.tier
    reset();
    feed("{\"t\":\"question\",\"agentId\":\"a\",\"id\":\"q\",\"tier\":\"list\",\"questions\":[{\"q\":\"x\"}]}");
    CHECK(nev == 1 && evs[0].kind == EV_QUESTION && evs[0].n1 == 0);
}

// `host` is kept only whole (under 16 B); `caps` grants exactly its letters s v f a, and only a string counts.
static void agent_host_and_caps(void)
{
    welcome();
    reset();
    feed("{\"t\":\"agents.begin\"}");
    feed("{\"t\":\"agent\",\"id\":\"a1\",\"engine\":\"claude\"}");
    feed("{\"t\":\"agent\",\"id\":\"a2\",\"host\":\"codex\",\"caps\":\"sf\"}");
    feed("{\"t\":\"agent\",\"id\":\"a3\",\"caps\":\"\"}");
    feed("{\"t\":\"agent\",\"id\":\"a4\",\"caps\":\"xyz\"}");
    feed("{\"t\":\"agent\",\"id\":\"a5\",\"caps\":\"vz\"}");
    feed("{\"t\":\"agent\",\"id\":\"a6\",\"caps\":3}");
    feed("{\"t\":\"agent\",\"id\":\"a7\",\"host\":\"abcdefghijklmnop\"}");
    feed("{\"t\":\"agent\",\"id\":\"a8\",\"host\":\"abcdefghijklmno\"}");
    feed("{\"t\":\"agents.end\"}");
    CHECK(nev == 1 && evs[0].kind == EV_AGENTS && evs[0].n1 == 8);
    static const char *ids[] = {"a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"};
    static const char *hosts[] = {"", "codex", "", "", "", "", "", "abcdefghijklmno"};
    static const uint8_t off[] = {0, POD_CAP_V | POD_CAP_A, 15, 15, 15 & ~POD_CAP_V, 0, 0, 0};
    for (int i = 0; i < 8; i++)
        CHECK(!strcmp(rec_agent_ids[i], ids[i]) && !strcmp(rec_agent_hosts[i], hosts[i]) && rec_agent_caps_off[i] == off[i]);
}

// `view` counts only as "machine", `tab` only as a non-empty string; an older daemon sends neither.
static void agents_end_view_and_tab(void)
{
    welcome();
    static const char *ends[] = {"", ",\"view\":\"machine\",\"tab\":\"\"", ",\"view\":\"apps\",\"tab\":\"t1\"",
                                 ",\"view\":\"Machine\",\"tab\":7"};
    static const long view[] = {0, 1, 0, 0}, tab[] = {0, 0, 1, 0};
    for (int i = 0; i < 4; i++) {
        reset();
        feed("{\"t\":\"agents.begin\"}");
        feed("{\"t\":\"agent\",\"id\":\"a1\"}");
        feedf("{\"t\":\"agents.end\"%s}", ends[i]);
        CHECK(nev == 1 && evs[0].kind == EV_AGENTS && evs[0].n2 == view[i] && evs[0].n3 == tab[i]);
    }
}

static bool app_is(int i, const char *id, const char *name, int count, int waiting, int working)
{
    const cable_app_t *a = &rec_apps[i];
    return !strcmp(a->id, id) && !strcmp(a->name, name) && a->count == count && a->waiting == waiting && a->working == working;
}

// The whole list each time; a list that is not an array keeps the last; `shown` is kept as sent when it fits.
static void apps_rows(void)
{
    welcome();
    reset();
    feed("{\"t\":\"apps\",\"shown\":\"codex\",\"apps\":[{\"id\":\"codex\",\"name\":\"ChatGPT\",\"count\":3,\"waiting\":1,\"working\":2},"
         "{\"id\":\"vscode\",\"name\":\"VS Code\",\"count\":1,\"waiting\":0}]}");
    CHECK(nev == 1 && evs[0].kind == EV_APPS && evs[0].n1 == 2 && !strcmp(evs[0].a, "codex"));
    CHECK(app_is(0, "codex", "ChatGPT", 3, 1, 2) && app_is(1, "vscode", "VS Code", 1, 0, 0));
    reset();
    feed("{\"t\":\"apps\",\"apps\":{}}");
    feed("{\"t\":\"apps\"}");
    CHECK(nev == 0);
    feed("{\"t\":\"apps\",\"apps\":[]}");
    CHECK(nev == 1 && evs[0].kind == EV_APPS && evs[0].n1 == 0 && !strcmp(evs[0].a, ""));
    reset();
    feed("{\"t\":\"apps\",\"shown\":\"warp\",\"apps\":[{\"id\":\"codex\",\"name\":\"ChatGPT\",\"count\":1}]}");
    CHECK(nev == 1 && evs[0].n1 == 1 && !strcmp(evs[0].a, "warp"));   // names no row: the round keeps it too
    static const char *shown[] = {",\"shown\":\"abcdefghijklmnop\"", "", ",\"shown\":7"};
    for (int i = 0; i < 3; i++) {
        reset();
        feedf("{\"t\":\"apps\"%s,\"apps\":[]}", shown[i]);
        CHECK(nev == 1 && evs[0].kind == EV_APPS && !strcmp(evs[0].a, ""));
    }
}

// One row with the given count fields, and what it became.
static void app_counts(const char *fields, int count, int waiting, int working)
{
    reset();
    feedf("{\"t\":\"apps\",\"apps\":[{\"id\":\"x\",\"name\":\"X\"%s}]}", fields);
    CHECK(nev == 1 && evs[0].kind == EV_APPS && evs[0].n1 == 1 && app_is(0, "x", "X", count, waiting, working));
}

// As the round's handle_apps: 16 rows at most, an id that does not fit or repeats is dropped, names cut on a letter,
// counts whole and clamped to 0..255, then waiting and working to count.
static void apps_bounds(void)
{
    welcome();
    reset();
    char *seventeen = apps_frame(17, 3);
    feed(seventeen);
    free(seventeen);
    CHECK(nev == 1 && evs[0].n1 == 16 && !strcmp(rec_apps[15].id, "a15"));
    reset();
    feed("{\"t\":\"apps\",\"apps\":[{\"id\":\"\"},{\"id\":\"abcdefghijklmnop\"},{\"id\":3},{\"name\":\"none\"},"
         "{\"id\":\"abcdefghijklmno\"},{\"id\":\"x\",\"name\":\"first\"},{\"id\":\"x\",\"name\":\"second\"}]}");
    CHECK(nev == 1 && evs[0].n1 == 2 && app_is(0, "abcdefghijklmno", "", 0, 0, 0) && app_is(1, "x", "first", 0, 0, 0));
    reset();
    char *name = repeat("a", 22);
    feedf("{\"t\":\"apps\",\"apps\":[{\"id\":\"x\",\"name\":\"%s\xC3\xA9\"}]}", name);
    CHECK(nev == 1 && evs[0].n1 == 1 && !strcmp(rec_apps[0].name, name) && utf8_ok(rec_apps[0].name));
    free(name);
    app_counts(",\"count\":-1", 0, 0, 0);
    app_counts(",\"count\":300,\"waiting\":300,\"working\":300", 255, 255, 255);
    app_counts(",\"count\":\"3\"", 0, 0, 0);
    app_counts(",\"count\":2.7", 2, 0, 0);
    app_counts(",\"count\":1e999", 255, 0, 0);
    app_counts(",\"count\":2,\"waiting\":5,\"working\":9", 2, 2, 2);
    app_counts(",\"count\":0,\"waiting\":2", 0, 0, 0);
    app_counts("", 0, 0, 0);
}

// Every welcome says apps.switch again, a keepalive one too: a daemon that restarted inside the silence window may have
// dropped it. A first welcome says it before the link comes up.
static void apps_switch_on_every_welcome(void)
{
    end_session();
    reset();
    apps_switch_calls = 0;
    apps_switch_at = -1;
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"apps.switch\"]}");
    CHECK(apps_switch_calls == 1 && apps_switch_on && apps_switch_at == 0);
    CHECK(nev == 1 && evs[0].kind == EV_LINK);
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[]}");
    CHECK(apps_switch_calls == 2 && !apps_switch_on);
    CHECK(nev == 1);   // a keepalive: no new EV_LINK
}

// ---- Needs you: `needs: "v1"` (cable.md section 2) ----------------------------------------------------------

static void features_needs(void)
{
    CHECK(features_of("{\"features\":[\"needs\"]}") == CABLE_FEATURE_NEEDS);
    CHECK(features_of("{\"features\":[\"needsText\"]}") == CABLE_FEATURE_NEEDS_TEXT);
    CHECK(features_of("{\"features\":[\"Needs\",\"needs.text\",\"needstext\",\"needs \"]}") == 0);
    // What the daemon tells a Pro that says needs: 13 names, under the 16 the parser reads.
    CHECK(features_of("{\"features\":[\"voice.draft\",\"agents.refresh\",\"player.library\",\"resync\",\"form\",\"selection\","
                      "\"visit\",\"question.review\",\"apps.switch\",\"question.tier\",\"needs\",\"needsText\",\"settings\"]}") ==
          (CABLE_FEATURE_PLAYER_LIBRARY | CABLE_FEATURE_RESYNC | CABLE_FEATURE_APPS_SWITCH | CABLE_FEATURE_QUESTION_TIER |
           CABLE_FEATURE_NEEDS | CABLE_FEATURE_NEEDS_TEXT));
    CHECK(features_of("{\"features\":[\"needsIgnore\"]}") == CABLE_FEATURE_NEEDS_IGNORE);
    CHECK(features_of("{\"features\":[\"needs.ignore\",\"needsignore\"]}") == 0);
    // With needsIgnore after needsText: 14 names, still under the 16 the parser reads.
    CHECK(features_of("{\"features\":[\"voice.draft\",\"agents.refresh\",\"player.library\",\"resync\",\"form\",\"selection\","
                      "\"visit\",\"question.review\",\"apps.switch\",\"question.tier\",\"needs\",\"needsText\",\"needsIgnore\","
                      "\"settings\"]}") ==
          (CABLE_FEATURE_PLAYER_LIBRARY | CABLE_FEATURE_RESYNC | CABLE_FEATURE_APPS_SWITCH | CABLE_FEATURE_QUESTION_TIER |
           CABLE_FEATURE_NEEDS | CABLE_FEATURE_NEEDS_TEXT | CABLE_FEATURE_NEEDS_IGNORE));
    CHECK(features_of("{\"features\":[\"needs\",\"needsText\",\"needsIgnore\",\"a\",\"b\",\"c\",\"d\",\"e\",\"f\","
                      "\"g\",\"h\",\"i\",\"j\",\"k\",\"l\",\"m\",\"n\"]}") == 0);
}

// Every welcome says needs again, before the link of a first one; a keepalive welcome without it turns it off, so the app
// forgets the rows, the texts and the screen (Review Focus 4).
static void welcome_needs_on(void)
{
    end_session();
    reset();
    needs_on_calls = 0;
    needs_on_at = -1;
    feed(NEEDS_WELCOME);
    CHECK(needs_on_calls == 1 && needs_on_needs && needs_on_text && needs_on_at == 0);
    CHECK(nev == 1 && evs[0].kind == EV_LINK);
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[]}");
    CHECK(needs_on_calls == 2 && !needs_on_needs && !needs_on_text);
    CHECK(nev == 1);   // a keepalive: no new EV_LINK
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"needs\"]}");
    CHECK(needs_on_calls == 3 && needs_on_needs && !needs_on_text);
}

// A row's keys, a good value for each, and the row with one of them replaced (key -1: none; value NULL: left out).
static const char *const need_keys[] = {"id", "agentId", "name", "machine", "engine", "text", "where", "ageS", "kind", "act",
                                        "app"};
static const char *const need_good[] = {"\"ok\"", "\"a1\"", "\"Alpha\"", "\"Mac\"", "\"claude\"", "\"Ship it?\"", "\"\"", "5",
                                        "\"card\"", "\"v\"", NULL};
enum { NEED_ID, NEED_AGENT, NEED_NAME, NEED_MACHINE, NEED_ENGINE, NEED_TEXT, NEED_WHERE, NEED_AGE, NEED_KIND, NEED_ACT,
       NEED_APP };
static char *need_row(int key, const char *value)
{
    char *s = NULL;
    size_t len = 0;
    FILE *f = open_memstream(&s, &len);
    CHECK(f);
    fputc('{', f);
    bool first = true;
    for (int i = 0; i < (int)(sizeof need_keys / sizeof need_keys[0]); i++) {
        const char *v = i == key ? value : need_good[i];
        if (!v) continue;
        fprintf(f, "%s\"%s\":%s", first ? "" : ",", need_keys[i], v);
        first = false;
    }
    fputc('}', f);
    fclose(f);
    return s;
}
static char *quoted(const char *unit, int times)
{
    char *body = repeat(unit, times), *s = NULL;
    CHECK(asprintf(&s, "\"%s\"", body) > 0);
    free(body);
    return s;
}

// One frame of list `list`: `count` rows of `row` from the place `offset`, `more` or the last.
static void needs_part(int list, int offset, int count, bool more, const char *row)
{
    char *s = NULL;
    size_t len = 0;
    FILE *f = open_memstream(&s, &len);
    CHECK(f);
    fprintf(f, "{\"t\":\"needs\",\"total\":20,\"list\":%d,\"offset\":%d,%s\"items\":[", list, offset, more ? "\"more\":true," : "");
    for (int i = 0; i < count; i++) fprintf(f, "%s%s", i ? "," : "", row);
    fputs("]}", f);
    fclose(f);
    feed(s);
    free(s);
}

// A list of twenty comes in three frames and lands once, whole, with the last (#5826). One with a frame missing, or with
// another list's, lands nothing: the rows there are stay, and the next whole list is taken.
static void needs_parts(void)
{
    feed(NEEDS_WELCOME);
    char *a = need_row(0, "\"aa\""), *b = need_row(0, "\"bb\""), *c = need_row(0, "\"cc\"");
    reset();
    needs_part(1, 0, 8, true, a);
    needs_part(1, 8, 8, true, b);
    CHECK(nev == 0);
    needs_part(1, 16, 4, false, c);
    CHECK(nev == 1 && evs[0].kind == EV_NEEDS && evs[0].n1 == 20);
    CHECK(!strcmp(rec_needs[0].id, "aa") && !strcmp(rec_needs[7].id, "aa") && !strcmp(rec_needs[8].id, "bb"));
    CHECK(!strcmp(rec_needs[15].id, "bb") && !strcmp(rec_needs[16].id, "cc") && !strcmp(rec_needs[19].id, "cc"));
    reset();
    needs_part(2, 0, 8, true, a);    // its second is lost
    needs_part(2, 16, 4, false, c);
    needs_part(3, 0, 8, true, a);    // its second is lost, and the next list's first
    needs_part(4, 8, 8, true, b);
    needs_part(3, 8, 8, true, b);    // nothing of a list that was given up is taken after
    needs_part(3, 16, 4, false, c);
    needs_part(5, 0, 8, true, a);    // the last one again: its end came already
    needs_part(5, 8, 2, false, b);
    needs_part(5, 8, 2, false, b);
    CHECK(nev == 1 && evs[0].n1 == 10);
    reset();
    needs_part(6, 0, 8, true, a);    // a new list takes the place of a half-built one
    needs_part(7, 0, 1, false, c);
    CHECK(nev == 1 && evs[0].n1 == 1 && !strcmp(rec_needs[0].id, "cc"));
    free(a); free(b); free(c);
}

static void needs_rows(void)
{
    feed(NEEDS_WELCOME);
    reset();
    feed("{\"t\":\"needs\",\"total\":4,\"items\":["
         "{\"id\":\"c1\",\"agentId\":\"a1\",\"name\":\"Alpha\",\"machine\":\"Mac\",\"engine\":\"claude\",\"text\":\"Ship it?\","
         "\"where\":\"\",\"ageS\":0,\"kind\":\"card\",\"act\":\"vc\",\"ring\":true,\"take\":true,\"once\":12},"
         "{\"id\":\"w2\",\"agentId\":\"a2\",\"text\":\"Waiting on you\",\"ageS\":86400,\"kind\":\"wait\",\"act\":\"v\"},"
         "{\"id\":\"p3\",\"agentId\":\"a3\",\"name\":\"Gamma\",\"engine\":\"codex\",\"text\":\"Allow?\",\"where\":\"Terminal\","
         "\"ageS\":7,\"kind\":\"pane\",\"act\":\"xc\",\"ring\":false}]}");
    CHECK(nev == 1 && evs[0].kind == EV_NEEDS && evs[0].n1 == 3);
    const ht_need_t *r = rec_needs;
    CHECK(!strcmp(r[0].id, "c1") && !strcmp(r[0].agent, "a1") && !strcmp(r[0].name, "Alpha") && !strcmp(r[0].engine, "claude"));
    CHECK(!strcmp(r[0].text, "Ship it?") && !strcmp(r[0].where, "") && r[0].kind == HT_NEED_CARD);
    CHECK(r[0].act == (HT_NEED_VOICE | HT_NEED_CLARIFY) && r[0].ring && r[0].take && r[0].state == 0 && r[0].scroll == 0);
    CHECK(!strcmp(r[1].id, "w2") && !strcmp(r[1].name, "") && !strcmp(r[1].engine, "") && r[1].kind == HT_NEED_WAIT);
    CHECK(r[1].act == HT_NEED_VOICE && !r[1].ring && !r[1].take);
    CHECK(!strcmp(r[2].id, "p3") && !strcmp(r[2].where, "Terminal") && r[2].kind == HT_NEED_PANE);
    CHECK(r[2].act == HT_NEED_CLARIFY);   // an unknown letter is a later daemon's button: ignored
    CHECK(r[0].age_s == 0 && r[1].age_s == 86400 && r[2].age_s == 7 && !r[0].got_ms);   // the age kept as sent (#5735)
    // needsAge (#5735): past a day, to 99 days (25 and 50 of them, and the 99th whole); one second more drops its row.
    char *d25 = need_row(NEED_AGE, "2160000"), *d50 = need_row(NEED_AGE, "4320000"), *d99 = need_row(NEED_AGE, "8553600");
    char *d99_1 = need_row(NEED_AGE, "8553601");
    reset();
    feedf("{\"t\":\"needs\",\"total\":4,\"items\":[%s,%s,%s,%s]}", d25, d50, d99, d99_1);
    CHECK(nev == 1 && evs[0].n1 == 3 && rec_needs[0].age_s == 2160000 && rec_needs[1].age_s == 4320000);
    CHECK(rec_needs[2].age_s == 8553600);
    free(d25); free(d50); free(d99); free(d99_1);

    // A field missing or too long drops its row whole; the good row beside it lands.
    char *id16 = quoted("i", 16), *agent48 = quoted("a", 48), *name40 = quoted("n", 40), *machine40 = quoted("m", 40);
    char *engine12 = quoted("e", 12), *text240 = quoted("t", 240), *where24 = quoted("w", 24);
    const struct { int key; const char *value; } bad[] = {
        {NEED_ID, "\"\""}, {NEED_ID, id16}, {NEED_ID, NULL}, {NEED_ID, "7"}, {NEED_AGENT, "\"\""}, {NEED_AGENT, agent48},
        {NEED_NAME, name40}, {NEED_MACHINE, machine40}, {NEED_ENGINE, engine12}, {NEED_TEXT, "\"\""}, {NEED_TEXT, text240},
        {NEED_TEXT, NULL}, {NEED_WHERE, where24}, {NEED_AGE, "-1"}, {NEED_AGE, "8553601"}, {NEED_AGE, "\"5\""}, {NEED_AGE, NULL},
        {NEED_KIND, "\"other\""}, {NEED_KIND, NULL}, {NEED_NAME, "3"},
    };
    for (unsigned i = 0; i < sizeof bad / sizeof bad[0]; i++) {
        char *row = need_row(bad[i].key, bad[i].value), *good = need_row(-1, NULL);
        reset();
        feedf("{\"t\":\"needs\",\"total\":2,\"items\":[%s,%s]}", row, good);
        CHECK(nev == 1 && evs[0].kind == EV_NEEDS && evs[0].n1 == 1 && !strcmp(rec_needs[0].id, "ok"));
        free(row);
        free(good);
    }
    // The limits themselves are kept, and an absent optional field is "".
    char *id15 = quoted("i", 15), *text239 = quoted("t", 239);
    char *ok_id = need_row(NEED_ID, id15), *ok_text = need_row(NEED_TEXT, text239), *no_name = need_row(NEED_NAME, NULL);
    reset();
    feedf("{\"t\":\"needs\",\"total\":3,\"items\":[%s,%s,%s]}", ok_id, ok_text, no_name);
    CHECK(nev == 1 && evs[0].n1 == 3 && strlen(rec_needs[0].id) == 15 && strlen(rec_needs[1].text) == 239);
    CHECK(!strcmp(rec_needs[2].name, ""));
    free(ok_id); free(ok_text); free(no_name); free(id15); free(text239);
    free(id16); free(agent48); free(name40); free(machine40); free(engine12); free(text240); free(where24);

    // An empty list is a list; one with no items array keeps the rows there are.
    reset();
    feed("{\"t\":\"needs\",\"total\":0,\"items\":[]}");
    CHECK(nev == 1 && evs[0].kind == EV_NEEDS && evs[0].n1 == 0);
    reset();
    feed("{\"t\":\"needs\",\"total\":1}");
    feed("{\"t\":\"needs\",\"total\":1,\"items\":{}}");
    CHECK(nev == 0);
    // More rows than are held: the first HT_NEEDS_MAX.
    char *good = need_row(-1, NULL);
    reset();
    needs_part(1, 0, HT_NEEDS_MAX + 1, false, good);
    CHECK(nev == 1 && evs[0].n1 == HT_NEEDS_MAX);
    // Without the feature: nothing.
    welcome();
    reset();
    feedf("{\"t\":\"needs\",\"total\":1,\"items\":[%s]}", good);
    CHECK(nev == 0);
    free(good);
}

// All the rows of the worst frame land whole (Review Focus 5).
static void needs_worst_case(void)
{
    feed(NEEDS_WELCOME);
    char *s = needs_worst_frame();
    reset();
    feed(s);
    free(s);
    CHECK(nev == 1 && evs[0].kind == EV_NEEDS && evs[0].n1 == NEEDS_FRAME);
    for (int i = 0; i < NEEDS_FRAME; i++) {
        const ht_need_t *r = &rec_needs[i];
        CHECK(strlen(r->id) == 15 && strlen(r->agent) == 47 && strlen(r->name) == 39 && strlen(r->engine) == 11);
        CHECK(strlen(r->text) == 239 && strlen(r->where) == 23 && utf8_ok(r->text) && r->ring && r->take);
    }
}

// An old daemon's row may carry `app` (the Inbox mode read it, #5339): the row lands as the same row without it, and an
// `ageS` past 99 days still drops it whole.
static void needs_row_ignores_app(void)
{
    feed(NEEDS_WELCOME);
    char *with = need_row(NEED_APP, "\"orca\""), *without = need_row(-1, NULL), *old = need_row(NEED_AGE, "8553601");
    char *old_app = NULL;
    CHECK(asprintf(&old_app, "%.*s,\"app\":\"orca\"}", (int)strlen(old) - 1, old) > 0);
    reset();
    feedf("{\"t\":\"needs\",\"total\":3,\"items\":[%s,%s,%s]}", with, without, old_app);
    CHECK(nev == 1 && evs[0].kind == EV_NEEDS && evs[0].n1 == 2);
    CHECK(!strcmp(rec_needs[0].id, "ok") && !memcmp(&rec_needs[0], &rec_needs[1], sizeof rec_needs[0]));
    free(with); free(without); free(old); free(old_app);
}

// Claude Code's usage-limit menu (#5326): a pane row with act `m` and three whole opts is a menu, its choices in order.
// Any other opts (none, too many, an unknown key, a label of 0 or 42 B, not objects) leave the pane row it is without
// them, its act 0: today's "Tap to open". So does `m` on a card.
#define MENU_ROW(kind, act, opts) "{\"id\":\"u1\",\"agentId\":\"a1\",\"text\":\"Usage limit reached\",\"ageS\":0," \
                                  "\"kind\":\"" kind "\",\"act\":\"" act "\"" opts "}"
#define MENU_OPTS ",\"opts\":[{\"key\":\"stop\",\"label\":\"Stop and wait\"},{\"key\":\"wait\",\"label\":" \
                  "\"Wait, then continue at Dec 17 12:50 PM\"},{\"key\":\"upgrade\",\"label\":\"Upgrade\"}]"
static void needs_menu_rows(void)
{
    feed(NEEDS_WELCOME);
    reset();
    feed("{\"t\":\"needs\",\"total\":1,\"items\":[" MENU_ROW("pane", "m", MENU_OPTS) "]}");
    CHECK(nev == 1 && evs[0].kind == EV_NEEDS && evs[0].n1 == 1);
    const ht_need_t *r = rec_needs;
    CHECK(r->kind == HT_NEED_PANE && r->act == HT_NEED_PICK && r->opts == 3 && !r->pick);
    CHECK(r->opt[0].key == HT_PICK_STOP && !strcmp(r->opt[0].label, "Stop and wait"));
    CHECK(r->opt[1].key == HT_PICK_WAIT && !strcmp(r->opt[1].label, "Wait, then continue at Dec 17 12:50 PM"));
    CHECK(r->opt[2].key == HT_PICK_UPGRADE && !strcmp(r->opt[2].label, "Upgrade"));
    // Fewer choices are a menu too; a label at its 41 B is kept whole.
    char *label41 = repeat("l", 41), *label42 = repeat("l", 42), *frame = NULL;
    reset();
    feedf("{\"t\":\"needs\",\"total\":1,\"items\":[" MENU_ROW("pane", "m", ",\"opts\":[{\"key\":\"upgrade\",\"label\":\"%s\"}]")
          "]}", label41);
    CHECK(nev == 1 && rec_needs[0].act == HT_NEED_PICK && rec_needs[0].opts == 1 && strlen(rec_needs[0].opt[0].label) == 41);
    // Malformed: the row lands as the pane row it is, with no choice.
    char *long_label = NULL;
    CHECK(asprintf(&long_label, ",\"opts\":[{\"key\":\"stop\",\"label\":\"%s\"}]", label42) > 0);
    const char *const bad[] = {
        "", ",\"opts\":[]", ",\"opts\":{}", ",\"opts\":\"stop\"", ",\"opts\":[1]", ",\"opts\":[{\"key\":\"stop\"}]",
        ",\"opts\":[{\"label\":\"Stop\"}]", ",\"opts\":[{\"key\":\"later\",\"label\":\"Later\"}]",
        ",\"opts\":[{\"key\":\"stop\",\"label\":\"\"}]", ",\"opts\":[{\"key\":\"stop\",\"label\":7}]",
        ",\"opts\":[{\"key\":\"stop\",\"label\":\"Stop\"},{\"key\":\"wait\",\"label\":\"Wait\"},"
        "{\"key\":\"upgrade\",\"label\":\"Upgrade\"},{\"key\":\"stop\",\"label\":\"Stop\"}]",
        ",\"opts\":[{\"key\":\"stop\",\"label\":\"Stop\"},{\"key\":\"wait\",\"label\":\"\"}]", long_label,
    };
    for (unsigned i = 0; i < sizeof bad / sizeof bad[0]; i++) {
        reset();
        CHECK(asprintf(&frame, "{\"t\":\"needs\",\"total\":1,\"items\":[" MENU_ROW("pane", "m", "%s") "]}", bad[i]) > 0);
        feed(frame);
        free(frame);
        r = rec_needs;
        CHECK(nev == 1 && evs[0].n1 == 1 && r->kind == HT_NEED_PANE && !r->act && !r->opts);
        for (int k = 0; k < HT_NEED_OPTS; k++) CHECK(!r->opt[k].label[0]);
    }
    // `m` on a card is no menu; opts without `m` are none; other letters beside it keep theirs.
    reset();
    feed("{\"t\":\"needs\",\"total\":3,\"items\":[" MENU_ROW("card", "m", MENU_OPTS) ","
         "{\"id\":\"u2\",\"agentId\":\"a1\",\"text\":\"t\",\"ageS\":0,\"kind\":\"pane\",\"act\":\"\"" MENU_OPTS "},"
         "{\"id\":\"u3\",\"agentId\":\"a1\",\"text\":\"t\",\"ageS\":0,\"kind\":\"pane\",\"act\":\"vm\"" MENU_OPTS "}]}");
    CHECK(nev == 1 && evs[0].n1 == 3);
    CHECK(!rec_needs[0].act && !rec_needs[0].opts && !rec_needs[1].act && !rec_needs[1].opts);
    CHECK(rec_needs[2].act == (HT_NEED_VOICE | HT_NEED_PICK) && rec_needs[2].opts == 3);
    free(label41); free(label42); free(long_label);
}

// The guard's refusal line (`W: frame refused by the guard: <reason>, <n> B`) since log_clear:
// the last one, NULL with none.
static const char *guard_line(void)
{
    CHECK(log_count <= LOG_LINES);
    const char *last = NULL;
    for (int i = 0; i < log_count; i++)
        if (!strncmp(log_ring[i], "W: frame refused by the guard: ", 31)) last = log_ring[i];
    return last;
}
// The guard's reason, never what the frame says: a name or an id in it is not in the line.
static void guard_refusal_names_its_reason(void)
{
    char *zeros = repeat("0,", 599), *deep = repeat("[", 40), *line = NULL, *recents = NULL;
    CHECK(asprintf(&recents, "{\"t\":\"recents\",\"items\":[%s0]}", zeros) > 0);   // 600 numbers: over 512 tokens
    log_clear();
    feed(recents);
    CHECK(asprintf(&line, "W: frame refused by the guard: tokens, %zu B", strlen(recents)) > 0);
    CHECK(guard_line() && !strcmp(guard_line(), line));
    free(line); free(recents);

    const struct { const char *frame, *want; } cases[] = {
        {"{\"t\":\"agent\",\"id\":\"secret-id\",\"name\":\"Secret Name\",\"v\":%s", "depth"},
        {"[\"Secret Name\"]%.0s", "start"},
        {"{\"t\":\"agent\"%.0s", "unfinished"},
        {"{\"t\":\"agent\"}}%.0s", "trailing"},
        {"{\"t\":\"agent\",\"v\":[}%.0s", "bracket"},
        {"{\"t\":\"agent\",\"v\":\"a\tb\"}%.0s", "control"},
    };
    for (unsigned i = 0; i < sizeof cases / sizeof cases[0]; i++) {
        char *frame = NULL;
        CHECK(asprintf(&frame, cases[i].frame, deep) > 0);
        log_clear();
        feed(frame);
        CHECK(asprintf(&line, "W: frame refused by the guard: %s, %zu B", cases[i].want, strlen(frame)) > 0);
        const char *got = guard_line();
        CHECK(got && !strcmp(got, line));
        CHECK(got && !strstr(got, "ecret") && !strstr(got, "agent") && !strstr(got, "Name"));
        free(line); free(frame);
    }
    // Too big to look at.
    char *big = malloc(CABLE_JSON_MAX);
    memset(big, ' ', CABLE_JSON_MAX);
    memcpy(big, "{\"t\":\"recents\"}", 16);
    log_clear();
    pro_cable_on_frame(CABLE_FRAME_VERSION, CABLE_TYPE_JSON, (const uint8_t *)big, CABLE_JSON_MAX, NULL);
    CHECK(asprintf(&line, "W: frame refused by the guard: size, %d B", (int)CABLE_JSON_MAX) > 0);
    CHECK(guard_line() && !strcmp(guard_line(), line));
    free(line); free(big); free(zeros); free(deep);
}

// Of a frame the guard passes and cJSON refuses its size is told, never its words.
static void parse_failure_names_the_size(void)
{
    welcome();
    static const char *const cases[] = {
        "{\"t\":\"recents\",\"items\":[{\"id\":\"secret-id\",\"name\":\"Secret Name\"},]}",
        "{\"t\":\"agent\",\"id\":\"secret-id\",\"name\":\"Secret Name\",}",
    };
    for (unsigned i = 0; i < sizeof cases / sizeof cases[0]; i++) {
        char *line = NULL;
        CHECK(asprintf(&line, "W: frame did not parse: %zu B", strlen(cases[i])) > 0);
        log_clear();
        feed(cases[i]);
        CHECK(log_count == 1 && !strcmp(log_ring[0], line) && !strstr(log_ring[0], "ecret"));
        free(line);
    }
}

// ---- the hello's settings (cable.md section 1; the Pro's and the Max's alike) ----

// The first hello a fresh hello task sends to a host that is there, parsed. The caller deletes it.
static cJSON *a_hello(void)
{
    hello_run(true, NULL, 0, 0);
    CHECK(nhellos == 1 && nsent >= 1);
    cJSON *hello = cJSON_Parse(sent[0]);
    CHECK(hello && !strcmp(cJSON_GetObjectItemCaseSensitive(hello, "t")->valuestring, "hello"));
    return hello;
}
static const char *settings_screen(const cJSON *frame)
{
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(cJSON_GetObjectItemCaseSensitive(frame, "settings"), "screen");
    return cJSON_IsString(v) ? v->valuestring : NULL;
}

// The hello offers no `recents`: nothing on the Pro shows them.
static void hello_says_no_recents(void)
{
    cJSON *hello = a_hello();
    CHECK(cJSON_GetObjectItemCaseSensitive(hello, "recents") == NULL);
    cJSON_Delete(hello);
}

// Neither the hello's settings nor a settings.state has a `screen`: the Pro has one mode, so the menu has nothing to show.
static void settings_never_report_screen(void)
{
    cJSON *hello = a_hello();
    CHECK(cJSON_IsObject(cJSON_GetObjectItemCaseSensitive(hello, "settings")) && !settings_screen(hello));
    cJSON_Delete(hello);
    welcome();
    reset();
    feed("{\"t\":\"settings.set\"}");
    CHECK(nsent == 1 && strstr(sent[0], "\"t\":\"settings.state\"") && !strstr(sent[0], "\"screen\""));
}

// An old app's set that still names a screen: the rest of the set is taken, and nothing else is called.
static void settings_set_ignores_screen(void)
{
    welcome();
    reset();
    feed("{\"t\":\"settings.set\",\"screen\":\"inbox\",\"brightness\":20}");
    CHECK(cfg_bright == 51 && panel_level == 51 && nev == 0);
    CHECK(nsent == 1 && strstr(sent[0], "\"ok\":true") && strstr(sent[0], "\"brightness\":20") && !strstr(sent[0], "\"screen\""));
    cfg_bright = 220;
    panel_level = 0;
}

// An old daemon's well-formed `recents` frame: the Pro has no Recents, so it is only counted as unknown. No event, no reply.
static void an_old_daemons_recents_is_unknown(void)
{
    welcome();
    reset();
    uint32_t bad0, unknown0, bad1, unknown1;
    pro_cable_counters(&bad0, &unknown0);
    feed("{\"t\":\"recents\",\"items\":[{\"id\":\"a1\",\"name\":\"Alpha\",\"engine\":\"claude\",\"host\":\"harness\",\"state\":\"working\",\"ageS\":5}]}");
    pro_cable_counters(&bad1, &unknown1);
    CHECK(unknown1 == unknown0 + 1 && bad1 == bad0);
    CHECK(nev == 0 && nsent == 0);
}

// The computer unlocked (#5553): the hello offers `wake`, and the daemon's `wake` reaches pro_app once a session is up,
// with no reply. Before the welcome, or after the session ended, it is counted as unknown, as any frame.
static void hello_says_wake(void)
{
    cJSON *hello = a_hello();
    const cJSON *wake = cJSON_GetObjectItemCaseSensitive(hello, "wake");
    CHECK(cJSON_IsString(wake) && !strcmp(wake->valuestring, "v1"));
    cJSON_Delete(hello);
}

static void wake_in(void)
{
    if (pro_cable_connected()) end_session();
    uint32_t bad0, unknown0, bad1, unknown1;
    pro_cable_counters(&bad0, &unknown0);
    reset();
    feed("{\"t\":\"wake\"}");
    pro_cable_counters(&bad1, &unknown1);
    CHECK(nev == 0 && nsent == 0 && unknown1 == unknown0 + 1 && bad1 == bad0);
    welcome();
    reset();
    pro_cable_counters(&bad0, &unknown0);
    feed("{\"t\":\"wake\"}");
    pro_cable_counters(&bad1, &unknown1);
    CHECK(nev == 1 && evs[0].kind == EV_WAKE && nsent == 0 && unknown1 == unknown0 && bad1 == bad0);
    end_session();
    reset();
    feed("{\"t\":\"wake\"}");
    CHECK(nev == 0 && nsent == 0);
}

// The computer locked (#5553): the hello says `glass` (the Pro takes `sleep` and never darkens on its own), and the
// daemon's `sleep` reaches pro_app once a session is up, with no reply. Before the welcome, or after the session ended,
// it is counted as unknown, as any frame.
static void hello_says_glass(void)
{
    cJSON *hello = a_hello();
    const cJSON *glass = cJSON_GetObjectItemCaseSensitive(hello, "glass");
    CHECK(cJSON_IsString(glass) && !strcmp(glass->valuestring, "v1"));
    cJSON_Delete(hello);
}

static void sleep_in(void)
{
    if (pro_cable_connected()) end_session();
    uint32_t bad0, unknown0, bad1, unknown1;
    pro_cable_counters(&bad0, &unknown0);
    reset();
    feed("{\"t\":\"sleep\"}");
    pro_cable_counters(&bad1, &unknown1);
    CHECK(nev == 0 && nsent == 0 && unknown1 == unknown0 + 1 && bad1 == bad0);
    welcome();
    reset();
    pro_cable_counters(&bad0, &unknown0);
    feed("{\"t\":\"sleep\"}");
    pro_cable_counters(&bad1, &unknown1);
    CHECK(nev == 1 && evs[0].kind == EV_SLEEP && nsent == 0 && unknown1 == unknown0 && bad1 == bad0);
    end_session();
    reset();
    feed("{\"t\":\"sleep\"}");
    CHECK(nev == 0 && nsent == 0);
}

// A discarded upload is the open one no more (#5666): its late replies are dropped. A cancel of an older upload leaves
// the open one.
static void voice_reply_of_a_discarded_upload(void)
{
    welcome();
    CHECK(pro_cable_voice_begin("a", "en", 16000, "up1", NULL, NULL) && pro_cable_voice_cancel("up1"));
    reset();
    feed("{\"t\":\"voice.transcript\",\"uploadId\":\"up1\",\"agentId\":\"a\",\"text\":\"x\"}");
    CHECK(nev == 0);
    feed("{\"t\":\"voice.error\",\"uploadId\":\"up1\",\"message\":\"Didn't catch that\"}");
    CHECK(PRO ? nev == 1 && !strcmp(evs[0].id, "up1") : nev == 0);   // pro_app knows that it was dropped
    CHECK(pro_cable_voice_begin("a", "en", 16000, "up2", NULL, NULL) && pro_cable_voice_abort("up2", "discarded"));
    reset();
    feed("{\"t\":\"voice.transcript\",\"uploadId\":\"up2\",\"agentId\":\"a\",\"text\":\"x\"}");
    CHECK(nev == 0);
    CHECK(pro_cable_voice_begin("a", "en", 16000, "up3", NULL, NULL) && pro_cable_voice_cancel("up2"));
    reset();
    feed("{\"t\":\"voice.transcript\",\"uploadId\":\"up3\",\"agentId\":\"a\",\"text\":\"x\"}");
    CHECK(nev == 1 && evs[0].kind == EV_VOICE && !strcmp(evs[0].id, "up3"));
    end_session();
}

// An old daemon's live words (#5804): a daemon from before #5804 still streams a Pro's Talk turn and sends voice.partial
// while it is spoken. The Pro reads that frame no more: nothing reaches pro_app, whatever its shape, and it is counted
// as any frame the Pro does not use (unknown, the heartbeat's msg_unknown), never as bad. voice.transcript's text draws
// nothing either: pro_app gets its result alone.
static void voice_partial_of_an_old_daemon(void)
{
    welcome();
    CHECK(pro_cable_voice_begin("a", "en", 16000, "up1", NULL, NULL));
    uint32_t bad0, unknown0, bad1, unknown1;
    pro_cable_counters(&bad0, &unknown0);
    reset();
    feed("{\"t\":\"voice.partial\",\"uploadId\":\"up1\",\"n\":1,\"text\":\"Open a new pull\",\"stable\":4,\"cut\":false,\"state\":\"live\"}");
    feed("{\"t\":\"voice.partial\",\"uploadId\":\"up1\",\"n\":2,\"text\":\"Open a new pull\",\"stable\":4,\"cut\":false,\"state\":\"batch\"}");
    feed("{\"t\":\"voice.partial\",\"uploadId\":\"up1\",\"n\":0,\"text\":7}");
    pro_cable_counters(&bad1, &unknown1);
    CHECK(nev == 0 && nsent == 0);
    CHECK(unknown1 == unknown0 + 3 && bad1 == bad0);
    reset();
    feed("{\"t\":\"voice.transcript\",\"uploadId\":\"up1\",\"agentId\":\"a\",\"text\":\"Open a new pull request.\"}");
    CHECK(nev == 1 && evs[0].kind == EV_VOICE && evs[0].n1 == PRO_VOICE_OK && !strcmp(evs[0].a, "a") && !strcmp(evs[0].id, "up1"));
    end_session();
}

// Both boards build this file (#5320): the hello names the board it was built for and offers the update path.
static void hello_names_its_board(void)
{
    cJSON *hello = a_hello();
    const cJSON *board = cJSON_GetObjectItemCaseSensitive(hello, "board");
    const cJSON *ota = cJSON_GetObjectItemCaseSensitive(hello, "ota");
    CHECK(cJSON_IsString(board) && !strcmp(board->valuestring, CABLE_BOARD));
    CHECK(cJSON_IsString(ota) && !strcmp(ota->valuestring, "v1"));
    cJSON_Delete(hello);
    end_session();
}

static void needs_text_in(void)
{
    feed(NEEDS_WELCOME);
    char *body = repeat("a", 956);   // and a three-byte letter: 959 B
    reset();
    feedf("{\"t\":\"needs.text\",\"id\":\"c1\",\"text\":\"%s\xE2\x80\xA6\"}", body);
    CHECK(nev == 1 && evs[0].kind == EV_NTEXT && !strcmp(evs[0].id, "c1") && strlen(evs[0].a) == 959);
    CHECK(!strncmp(evs[0].a, body, 956) && !strcmp(evs[0].a + 956, "\xE2\x80\xA6"));
    char *id16 = repeat("i", 16), *text960 = repeat("t", 960);
    reset();
    feed("{\"t\":\"needs.text\",\"id\":\"\",\"text\":\"x\"}");
    feedf("{\"t\":\"needs.text\",\"id\":\"%s\",\"text\":\"x\"}", id16);
    feed("{\"t\":\"needs.text\",\"id\":7,\"text\":\"x\"}");
    feed("{\"t\":\"needs.text\",\"id\":\"c1\",\"text\":\"\"}");
    feedf("{\"t\":\"needs.text\",\"id\":\"c1\",\"text\":\"%s\"}", text960);
    feed("{\"t\":\"needs.text\",\"id\":\"c1\"}");
    CHECK(nev == 0);
    // needs without needsText: no text is taken.
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"needs\"]}");
    reset();
    feed("{\"t\":\"needs.text\",\"id\":\"c1\",\"text\":\"x\"}");
    CHECK(nev == 0);
    free(body); free(id16); free(text960);
}

// The daemon's toast (#5364): its words reach pro_app_toast, cut to PRO_VERB_BYTES on a codepoint. A toast with no words,
// or words that are not a string, is refused and counted.
static void toast_in(void)
{
    welcome();
    reset();
    feed("{\"t\":\"toast\",\"text\":\"Queued for fix-login.\"}");
    CHECK(nev == 1 && evs[0].kind == EV_TOAST && !strcmp(evs[0].a, "Queued for fix-login.") && nsent == 0);
    reset();
    feedf("{\"t\":\"toast\",\"text\":\"%s\"}", "\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026"
          "\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026"
          "\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026"
          "\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026\\u2026");   // 50 three-byte letters, 150 B
    CHECK(nev == 1 && evs[0].kind == EV_TOAST && strlen(evs[0].a) == 126);   // 42 whole letters under 128 B
    for (size_t i = 0; i < 126; i += 3) CHECK(!memcmp(evs[0].a + i, "\xe2\x80\xa6", 3));
    uint32_t bad0, unknown0, bad1, unknown1;
    pro_cable_counters(&bad0, &unknown0);
    reset();
    feed("{\"t\":\"toast\"}");
    feed("{\"t\":\"toast\",\"text\":7}");
    feed("{\"t\":\"toast\",\"text\":\"\"}");
    pro_cable_counters(&bad1, &unknown1);
    CHECK(nev == 0 && nsent == 0 && bad1 == bad0 + 3 && unknown1 == unknown0);
}

static void clarify_result_in(void)
{
    feed(NEEDS_WELCOME);
    reset();
    feed("{\"t\":\"clarify.result\",\"id\":\"c1\",\"requestId\":\"c-0000000100000002\",\"ok\":true}");
    feed("{\"t\":\"clarify.result\",\"id\":\"c1\",\"requestId\":\"c-0000000100000003\",\"ok\":false,\"message\":\"Not sent.\"}");
    CHECK(nev == 2 && evs[0].kind == EV_CLARIFY && !strcmp(evs[0].id, "c1") && !strcmp(evs[0].a, "c-0000000100000002"));
    CHECK(evs[0].n1 == 1 && !strcmp(evs[0].b, "<null>"));
    CHECK(evs[1].n1 == 0 && !strcmp(evs[1].b, "Not sent."));
    // A message that does not fit the line is left out; the result still lands.
    char *m119 = repeat("m", 119), *m120 = repeat("m", 120), *id16 = repeat("i", 16), *req24 = repeat("r", 24);
    reset();
    feedf("{\"t\":\"clarify.result\",\"id\":\"c1\",\"requestId\":\"r\",\"ok\":false,\"message\":\"%s\"}", m119);
    feedf("{\"t\":\"clarify.result\",\"id\":\"c1\",\"requestId\":\"r\",\"ok\":false,\"message\":\"%s\"}", m120);
    CHECK(nev == 2 && strlen(evs[0].b) == 119 && !strcmp(evs[1].b, "<null>"));
    reset();
    feedf("{\"t\":\"clarify.result\",\"id\":\"%s\",\"requestId\":\"r\",\"ok\":true}", id16);
    feedf("{\"t\":\"clarify.result\",\"id\":\"c1\",\"requestId\":\"%s\",\"ok\":true}", req24);
    feed("{\"t\":\"clarify.result\",\"id\":\"\",\"requestId\":\"r\",\"ok\":true}");
    feed("{\"t\":\"clarify.result\",\"id\":\"c1\",\"requestId\":\"\",\"ok\":true}");
    feed("{\"t\":\"clarify.result\",\"id\":\"c1\",\"ok\":true}");
    CHECK(nev == 0);
    // Without needs: nothing.
    welcome();
    reset();
    feed("{\"t\":\"clarify.result\",\"id\":\"c1\",\"requestId\":\"r\",\"ok\":true}");
    CHECK(nev == 0);
    free(m119); free(m120); free(id16); free(req24);
}

// What a card's page sends. A NULL or "" row id sends today's bytes; an id or request the daemon could not name back
// whole sends nothing, as a cut one would name another row.
static void sends_needs(void)
{
    feed(NEEDS_WELCOME);
    reset();
    CHECK(pro_cable_send_open("a1", "0a1b2c3d", false) && nsent == 1);
    CHECK(!strcmp(sent[0], "{\"t\":\"agent.open\",\"agentId\":\"a1\",\"id\":\"0a1b2c3d\"}"));
    CHECK(pro_cable_send_open("a1", NULL, false) && pro_cable_send_open("a1", "", false) && nsent == 3);
    CHECK(!strcmp(sent[1], "{\"t\":\"agent.open\",\"agentId\":\"a1\"}") && !strcmp(sent[2], sent[1]));
    CHECK(!pro_cable_send_open("a1", "0123456789abcdef", false) && nsent == 3);
    CHECK(pro_cable_send_open("a1", "0123456789abcde", false) && nsent == 4);

    // A sideways swipe names itself; it never carries a row id (a swipe lands on an agent, not on a card's row).
    reset();
    CHECK(pro_cable_send_open("a1", NULL, true) && nsent == 1);
    CHECK(!strcmp(sent[0], "{\"t\":\"agent.open\",\"agentId\":\"a1\",\"reason\":\"swipe\"}"));
    CHECK(pro_cable_send_open("a1", "", true) && nsent == 2 && !strcmp(sent[1], sent[0]));
    CHECK(!pro_cable_send_open("a1", "0a1b2c3d", true) && nsent == 2);
    CHECK(!pro_cable_send_open("", NULL, true) && nsent == 2);

    reset();
    CHECK(pro_cable_clarify("c1", "c-0000000100000002") && nsent == 1);
    CHECK(!strcmp(sent[0], "{\"t\":\"clarify\",\"id\":\"c1\",\"requestId\":\"c-0000000100000002\"}"));
    CHECK(!pro_cable_clarify(NULL, "r") && !pro_cable_clarify("", "r") && !pro_cable_clarify("0123456789abcdef", "r"));
    CHECK(!pro_cable_clarify("c1", NULL) && !pro_cable_clarify("c1", "") &&
          !pro_cable_clarify("c1", "0123456789abcdefghijklmn"));
    CHECK(nsent == 1);
    CHECK(pro_cable_clarify("0123456789abcde", "0123456789abcdefghijklm") && nsent == 2);

    reset();
    updates_sent = 0;
    CHECK(pro_cable_needs_text("c1") && nsent == 1 && !strcmp(sent[0], "{\"t\":\"needs.text\",\"id\":\"c1\"}"));
    CHECK(updates_sent == 1);   // a re-ask with its own retry: never waits, a full queue drops it (#5475)
    CHECK(!pro_cable_needs_text(NULL) && !pro_cable_needs_text("") && !pro_cable_needs_text("0123456789abcdef"));
    CHECK(pro_cable_needs_text("0123456789abcde") && nsent == 2);
    // Only of a daemon that answers it: both names in its welcome.
    reset();
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"needs\"]}");
    CHECK(!pro_cable_needs_text("c1"));
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"needsText\"]}");
    CHECK(!pro_cable_needs_text("c1"));
    feed(NEEDS_WELCOME);
    end_session();
    CHECK(!pro_cable_needs_text("c1"));
    for (int i = 0; i < nsent; i++) CHECK(!strstr(sent[i], "needs.text"));

    // needs.ignore: only to a daemon that takes it (needs and needsIgnore in its welcome), id 1..15 B.
#define IGNORE_WELCOME "{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"}," \
                       "\"features\":[\"needs\",\"needsText\",\"needsIgnore\"]}"
    feed(IGNORE_WELCOME);
    reset();
    CHECK(pro_cable_needs_ignore_supported());
    CHECK(pro_cable_needs_ignore("c1") && nsent == 1 && !strcmp(sent[0], "{\"t\":\"needs.ignore\",\"id\":\"c1\"}"));
    CHECK(!pro_cable_needs_ignore(NULL) && !pro_cable_needs_ignore("") && !pro_cable_needs_ignore("0123456789abcdef"));
    CHECK(nsent == 1);
    CHECK(pro_cable_needs_ignore("0123456789abcde") && nsent == 2);
    reset();
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"needs\"]}");
    CHECK(!pro_cable_needs_ignore_supported() && !pro_cable_needs_ignore("c1"));
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"needsIgnore\"]}");
    CHECK(!pro_cable_needs_ignore_supported() && !pro_cable_needs_ignore("c1"));
    feed(NEEDS_WELCOME);
    CHECK(!pro_cable_needs_ignore_supported() && !pro_cable_needs_ignore("c1"));
    feed(IGNORE_WELCOME);
    end_session();
    CHECK(!pro_cable_needs_ignore_supported() && !pro_cable_needs_ignore("c1"));
#undef IGNORE_WELCOME
    for (int i = 0; i < nsent; i++) CHECK(!strstr(sent[i], "needs.ignore"));

    // needs.pick: Send on a menu row, to any daemon that said needs (it names no feature: one that sends an `m` row takes
    // the pick), exactly {t, id, key}; an id of 1..15 B and a key the menu has, else nothing (#5326).
    feed(NEEDS_WELCOME);
    reset();
    CHECK(pro_cable_needs_pick("u1", "wait") && nsent == 1);
    CHECK(!strcmp(sent[0], "{\"t\":\"needs.pick\",\"id\":\"u1\",\"key\":\"wait\"}"));
    CHECK(pro_cable_needs_pick("0123456789abcde", "stop") && pro_cable_needs_pick("u1", "upgrade") && nsent == 3);
    CHECK(!strcmp(sent[2], "{\"t\":\"needs.pick\",\"id\":\"u1\",\"key\":\"upgrade\"}"));
    CHECK(!pro_cable_needs_pick(NULL, "stop") && !pro_cable_needs_pick("", "stop") &&
          !pro_cable_needs_pick("0123456789abcdef", "stop"));
    CHECK(!pro_cable_needs_pick("u1", NULL) && !pro_cable_needs_pick("u1", "") && !pro_cable_needs_pick("u1", "later"));
    CHECK(nsent == 3);
    welcome();   // a daemon without needs: none
    reset();
    CHECK(!pro_cable_needs_pick("u1", "wait") && nsent == 0);
    feed(NEEDS_WELCOME);
    end_session();
    CHECK(!pro_cable_needs_pick("u1", "wait") && nsent == 0);

    feed(NEEDS_WELCOME);
    reset();
    CHECK(pro_cable_voice_begin("a1", "en", 16000, "up1", "0a1b2c3d", NULL) && nsent == 1);
    CHECK(!strcmp(sent[0], "{\"t\":\"voice.begin\",\"agentId\":\"a1\",\"lang\":\"en\",\"sr\":16000,\"uploadId\":\"up1\","
                           "\"replyId\":\"0a1b2c3d\"}"));
    CHECK(pro_cable_voice_begin("a1", "en", 16000, "up2", NULL, NULL) && pro_cable_voice_begin("a1", "en", 16000, "up2", "", NULL) &&
          nsent == 3);
    CHECK(!strcmp(sent[1], "{\"t\":\"voice.begin\",\"agentId\":\"a1\",\"lang\":\"en\",\"sr\":16000,\"uploadId\":\"up2\"}"));
    CHECK(!strcmp(sent[2], sent[1]));
    CHECK(!pro_cable_voice_begin("a1", "en", 16000, "up3", "0123456789abcdef", NULL) && nsent == 3);
    CHECK(pro_cable_voice_begin("@chief", "en", 16000, "up4", NULL, NULL) && nsent == 4);   // the person's words to Chief
    CHECK(!strcmp(sent[3], "{\"t\":\"voice.begin\",\"agentId\":\"@chief\",\"lang\":\"en\",\"sr\":16000,\"uploadId\":\"up4\"}"));
}

// ---- the lost range: a resync names the seqs a gap skipped, so the daemon can replay what they carried ----
// #4771: a lost restore summary left an agent on "z z z"; the daemon can only repair what it knows was lost.
#define BARE_RESYNC "{\"t\":\"resync\"}"
// A new session from `welcome_json` (seq 0), with link_resync's window clear and nothing sent yet.
static void range_session(const char *welcome_json)
{
    if (pro_cable_connected()) end_session();
    now_us += 10000 * 1000;
    feed(welcome_json);
    next_seq = 1;
}
static void pings_to(int last) { while (next_seq <= last) heard("ping"); }
static bool sends_after(int ms, const char *want) { return asked_after(ms) == 1 && !strcmp(sent[0], want); }

static void a_gap_names_its_lost_frames(void)
{
    range_session(SEQ_WELCOME);
    pings_to(5); next_seq = 8; heard("ping");   // 6 and 7 never arrived
    CHECK(sends_after(0, "{\"t\":\"resync\",\"lost\":[6,7]}"));
    pings_to(12);                               // in step again
    link_corrupt++;                             // a bad CRC alone names no seq
    CHECK(sends_after(2000, BARE_RESYNC));
}

static void two_gaps_in_one_window_send_one_range(void)
{
    range_session(SEQ_WELCOME);
    link_corrupt++;
    CHECK(sends_after(0, BARE_RESYNC));         // the 2 s window starts here
    pings_to(5); next_seq = 8; pings_to(9); next_seq = 12; heard("ping");
    CHECK(asked_after(1999) == 0);
    CHECK(sends_after(1, "{\"t\":\"resync\",\"lost\":[6,11]}"));
    CHECK(asked_after(2000) == 0);              // the range went with it
}

static void a_welcome_drops_the_range(void)
{
    range_session(SEQ_WELCOME);
    pings_to(5); next_seq = 8; heard("ping");
    feed(SEQ_WELCOME); next_seq = 1;            // the count restarted: 6 and 7 name nothing now
    CHECK(sends_after(0, BARE_RESYNC));
}

static void a_backwards_seq_names_nothing(void)
{
    range_session(SEQ_WELCOME);
    const uint32_t g0 = pro_cable_seq_gaps();
    pings_to(5); next_seq = 3; heard("ping");
    CHECK(pro_cable_seq_gaps() == g0 + 1);
    CHECK(sends_after(0, BARE_RESYNC));
}

static void an_old_daemon_gets_the_old_refresh(void)
{
    range_session("{\"t\":\"welcome\",\"seq\":0,\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"},\"features\":[\"player.library\"]}");
    pings_to(5); next_seq = 8; heard("ping");
    CHECK(old_ask_after(0));
}

static void a_transfer_drops_the_range(void)
{
    range_session(SEQ_WELCOME);
    offer_active = true;
    pings_to(5); next_seq = 8; heard("ping");
    CHECK(asked_after(0) == 0);                 // the transfer's resend covers it
    offer_active = false;
    link_corrupt++;
    CHECK(sends_after(2000, BARE_RESYNC));
    end_session();
}

// ---- Chief (docs/chief.md, "On the cable"): the Pro alone; a Max hears nothing of it ----
static bool is_chief(int i, const char *what) { return i < nev && evs[i].kind == EV_CHIEF && !strcmp(evs[i].id, what); }
static void chief_session(void) { welcome(); reset(); chief_over.id = 0; chief_over.by = NULL; }

static void hello_names_chief(void)
{
    cJSON *hello = a_hello();
    const cJSON *chief_v = cJSON_GetObjectItemCaseSensitive(hello, "chief");
    CHECK(PRO ? cJSON_IsString(chief_v) && !strcmp(chief_v->valuestring, "v5") : !chief_v);
    const cJSON *lines = cJSON_GetObjectItemCaseSensitive(hello, "lines");   // a key of Live records a voice note, or plays one (live-talk.md)
    CHECK(PRO ? cJSON_IsString(lines) && !strcmp(lines->valuestring, "v4") : !lines);
    CHECK(!cJSON_GetObjectItemCaseSensitive(hello, "played"));
    cJSON_Delete(hello);
    end_session();
}

static void chief_frames_in(void)
{
    // Before a welcome, or on a Max: unknown.
    end_session();
    uint32_t bad0, bad1, unknown0, unknown1;
    pro_cable_counters(&bad0, &unknown0);
    reset();
    feed("{\"t\":\"chief.ready\"}");
    if (!PRO) { welcome(); reset(); feed("{\"t\":\"chief.ready\"}"); }
    pro_cable_counters(&bad1, &unknown1);
    CHECK(nev == 0 && nsent == 0 && bad1 == bad0 && unknown1 == unknown0 + (PRO ? 1 : 2));
    if (!PRO) return;
    chief_session();
    feed("{\"t\":\"chief.ready\"}");
    CHECK(nev == 1 && is_chief(0, "ready") && !evs[0].n1 && nsent == 0);
    reset();
    feed("{\"t\":\"chief.light\",\"waiting\":0}");
    feed("{\"t\":\"chief.light\",\"p\":{\"waiting\":49}}");
    CHECK(nev == 0);   // the light says nothing of what waits
    feed("{\"t\":\"chief.say\",\"id\":1,\"answer\":true,\"about\":\"d142-k3f\",\"ends\":false}");
    CHECK(!strcmp(chief_about, "d142-k3f") && !chief_to[0]);
    feed("{\"t\":\"chief.say\",\"id\":4294967295,\"answer\":false,\"ends\":true}");
    CHECK(!chief_about[0] && nev == 2 && is_chief(0, "say") && evs[0].n1 == 1 && evs[0].n2 && !evs[0].n3 && evs[1].n1 == 4294967295 && !evs[1].n2 && evs[1].n3);
    feed("{\"t\":\"chief.end\",\"renews\":true}");
    feed("{\"t\":\"chief.end\"}");
    feed("{\"t\":\"chief.sent\",\"id\":\"d142-k3f\"}");
    CHECK(!strcmp(chief_took, "d142-k3f"));
    feed("{\"t\":\"chief.gone\"}");
    CHECK(nev == 6 && is_chief(2, "end") && evs[2].n1 && is_chief(3, "end") && !evs[3].n1 && is_chief(4, "sent") && is_chief(5, "gone"));
    CHECK(!evs[2].a[0] && !evs[3].a[0]);   // the light's
    feed("{\"t\":\"chief.sent\"}");
    feed("{\"t\":\"chief.over\"}");
    CHECK(nev == 8 && is_chief(6, "sent") && !chief_took[0] && is_chief(7, "over"));
    feed("{\"t\":\"chief.end\",\"to\":\"a1\",\"renews\":true}");   // of a turn on a line of Live, and whose
    CHECK(nev == 9 && is_chief(8, "end") && !strcmp(evs[8].a, "a1") && evs[8].n1);
    nev = 8;
    feed("{\"t\":\"chief.heard\"}");
    CHECK(nev == 9 && is_chief(8, "heard"));
    feed("{\"t\":\"chief.heard\",\"over\":true}");
    feed("{\"t\":\"chief.heard\",\"hold\":true}");
    CHECK(nev == 11 && is_chief(9, "heard over") && is_chief(10, "heard hold"));
    // On a line of Live an agent speaks itself, and has their words.
    reset();
    feed("{\"t\":\"chief.ready\",\"lines\":true}");
    feed("{\"t\":\"chief.say\",\"id\":5,\"to\":\"a1\",\"answer\":true}");
    CHECK(nev == 2 && is_chief(0, "ready") && evs[0].n1 && is_chief(1, "say") && evs[1].n2 && !strcmp(chief_to, "a1"));
    feed("{\"t\":\"chief.say\",\"id\":6}");
    CHECK(!chief_to[0]);
    feed("{\"t\":\"chief.sent\",\"id\":\"s1\",\"to\":\"a2\"}");
    CHECK(nev == 4 && is_chief(3, "sent") && !strcmp(chief_to, "a2"));
    // Out of the contract: dropped, and counted.
    pro_cable_counters(&bad0, &unknown0);
    reset();
    static const char *const wrong[] = {
        "{\"t\":\"chief.say\",\"answer\":true}",
        "{\"t\":\"chief.say\",\"id\":0}", "{\"t\":\"chief.say\",\"id\":4294967296}", "{\"t\":\"chief.keys\"}", "{\"t\":\"chief.keys\",\"ids\":[1]}", "{\"t\":\"chief.news\",\"ids\":\"a1\"}",
        "{\"t\":\"chief.keys\",\"ids\":[\"a1\",\"\"]}"};
    const uint32_t n = sizeof wrong / sizeof wrong[0];
    for (uint32_t i = 0; i < n; i++) feed(wrong[i]);
    feed("{\"t\":\"chief.text\",\"line\":\"no words on the light\"}");
    pro_cable_counters(&bad1, &unknown1);
    CHECK(nev == 0 && nsent == 0 && bad1 == bad0 + n && unknown1 == unknown0 + 1);
}

// The volume of Chief's words, the one thing the computer sets on the Pro: a whole number from 0 to 100, else nothing changes.
static void chief_volume_in(void)
{
    if (!PRO) return;
    chief_session();
    feed("{\"t\":\"chief.control\",\"op\":\"volume\",\"volume\":0}");
    feed("{\"t\":\"chief.control\",\"p\":{\"op\":\"volume\",\"volume\":100}}");
    CHECK(nev == 2 && is_chief(0, "volume") && evs[0].n1 == 0 && is_chief(1, "volume") && evs[1].n1 == 100 && nsent == 0);
    uint32_t bad0, bad1, unknown0, unknown1;
    pro_cable_counters(&bad0, &unknown0);
    reset();
    feed("{\"t\":\"chief.control\",\"op\":\"volume\",\"volume\":101}");
    feed("{\"t\":\"chief.control\",\"op\":\"volume\",\"volume\":-1}");
    feed("{\"t\":\"chief.control\",\"op\":\"volume\",\"volume\":90.5}");
    feed("{\"t\":\"chief.control\",\"op\":\"volume\",\"volume\":\"90\"}");
    feed("{\"t\":\"chief.control\",\"op\":\"volume\"}");
    feed("{\"t\":\"chief.control\",\"volume\":90}");
    feed("{\"t\":\"chief.control\",\"op\":\"next\",\"id\":0}");   // what the Pro says, not what it is told
    pro_cable_counters(&bad1, &unknown1);
    CHECK(nev == 0 && nsent == 0 && bad1 == bad0 + 5 && unknown1 == unknown0 + 2);
}

// The computer's clock, by which a row says how long ago it opened. One that is wrong anywhere it is read changes nothing.
static void chief_clock_in(void)
{
    chief_session();
    feed("{\"t\":\"clock\",\"epochS\":1798000000,\"offsetMin\":420,\"h24\":true}");
    if (!PRO) { CHECK(!nev); return; }
    CHECK(nev == 1 && is_chief(0, "clock") && evs[0].n1 == 1798000000L);
    reset();
    static const char *const wrong[] = {"{\"t\":\"clock\"}", "{\"t\":\"clock\",\"epochS\":-1}", "{\"t\":\"clock\",\"epochS\":\"1798000000\"}", "{\"t\":\"clock\",\"epochS\":1798000000.5}", "{\"t\":\"clock\",\"epochS\":4294967296}"};
    for (size_t i = 0; i < sizeof wrong / sizeof wrong[0]; i++) feed(wrong[i]);
    CHECK(!nev);
}

// Live's order: every agent the roster can hold, and no list at all; one more is refused whole.
// DECISIONS, a page at a time: twelve rows at most, each with an id and a topic, their words cut between letters.
static void chief_list_in(void)
{
    if (!PRO) return;
    chief_session();
    feed("{\"t\":\"chief.list\",\"total\":0,\"at\":0,\"items\":[]}");
    CHECK(nev == 1 && is_chief(0, "list") && !evs[0].n1 && !evs[0].n2 && !evs[0].n3 && !strcmp(chief_mode, "-"));
    feed("{\"t\":\"chief.list\",\"total\":0,\"at\":0,\"mode\":\"auto\",\"items\":[]}");
    CHECK(nev == 2 && !strcmp(chief_mode, "auto"));
    feed("{\"t\":\"chief.list\",\"total\":0,\"at\":0,\"mode\":7,\"items\":[]}");
    CHECK(nev == 3 && !strcmp(chief_mode, "-"));   // no word: none told
    reset();
    feed("{\"t\":\"chief.list\",\"total\":14,\"at\":12,\"items\":[{\"id\":\"d142-k3f\",\"topic\":\"Open the beta\",\"agent\":\"site\",\"engine\":\"claude\",\"since\":1798000000,\"urgent\":true,\"pick\":\"Open it now\"},{\"id\":\"123456789012345678901234\",\"topic\":\"x\",\"since\":\"9m\"}]}");
    CHECK(nev == 1 && evs[0].n1 == 14 && evs[0].n2 == 12 && evs[0].n3 == 2);
    CHECK(!strcmp(chief_rows[0].id, "d142-k3f") && !strcmp(chief_rows[0].topic, "Open the beta") && !strcmp(chief_rows[0].agent, "site") && chief_rows[0].urgent && chief_rows[0].since == 1798000000);
    CHECK(!strcmp(chief_rows[0].pick, "Open it now") && !chief_rows[1].pick[0]);
    CHECK(!strcmp(chief_rows[0].engine, "claude") && !chief_rows[1].engine[0]);   // an older computer names none
    CHECK(chief_rows[0].icon == DEC_ICON_ASK && chief_rows[1].icon == DEC_ICON_ASK);   // none named: a question
    feed("{\"t\":\"chief.list\",\"total\":6,\"at\":0,\"items\":[{\"id\":\"a\",\"topic\":\"x\",\"icon\":\"idea\"},{\"id\":\"b\",\"topic\":\"x\",\"icon\":\"ship\"},{\"id\":\"c\",\"topic\":\"x\",\"icon\":\"care\"},"
         "{\"id\":\"d\",\"topic\":\"x\",\"icon\":\"moon\"},{\"id\":\"e\",\"topic\":\"x\",\"icon\":7},{\"id\":\"f\",\"topic\":\"x\",\"icon\":\"\"}]}");
    static const dec_icon_t icons[] = {DEC_ICON_IDEA, DEC_ICON_SHIP, DEC_ICON_CARE, DEC_ICON_ASK, DEC_ICON_ASK, DEC_ICON_ASK};   // … and for a word this Pro does not know
    CHECK(nev == 2 && evs[1].n3 == 6);
    for (int i = 0; i < 6; i++) CHECK(chief_rows[i].icon == icons[i]);
    reset();
    feed("{\"t\":\"chief.list\",\"total\":14,\"at\":12,\"items\":[{\"id\":\"d142-k3f\",\"topic\":\"Open the beta\"},{\"id\":\"123456789012345678901234\",\"topic\":\"x\",\"since\":\"9m\"}]}");
    CHECK(!strcmp(chief_rows[1].id, "123456789012345678901234") && !chief_rows[1].agent[0] && !chief_rows[1].urgent && !chief_rows[1].since);
    feed("{\"t\":\"chief.list\",\"total\":1,\"at\":0,\"items\":[{\"id\":\"v\",\"topic\":\"\u0110\u1eb7t ph\u00f2ng kh\u00e1ch s\u1ea1n \u0110\u00e0 N\u1eb5ng cho c\u1ea3 nh\u00e0\",\"agent\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"}]}");
    CHECK(nev == 2 && strlen(chief_rows[0].topic) <= 48 && strlen(chief_rows[0].topic) >= 45 && strlen(chief_rows[0].agent) == 48);
    for (const unsigned char *p = (const unsigned char *)chief_rows[0].topic; *p; p++)   // whole letters only
        if (*p >= 0xc0) for (int more = *p >= 0xe0 ? 2 : 1; more; more--) CHECK((*++p & 0xc0) == 0x80);
    const int before = nev;
    static const char *const wrong[] = {"{\"t\":\"chief.list\",\"at\":0,\"items\":[]}", "{\"t\":\"chief.list\",\"total\":50,\"at\":0,\"items\":[]}",
        "{\"t\":\"chief.list\",\"total\":1,\"at\":-1,\"items\":[]}", "{\"t\":\"chief.list\",\"total\":1,\"at\":0,\"items\":[{\"topic\":\"x\"}]}",
        "{\"t\":\"chief.list\",\"total\":1,\"at\":0,\"items\":[{\"id\":\"\",\"topic\":\"x\"}]}", "{\"t\":\"chief.list\",\"total\":1,\"at\":0,\"items\":[{\"id\":\"a\"}]}",
        "{\"t\":\"chief.list\",\"total\":1,\"at\":0,\"items\":[{\"id\":\"1234567890123456789012345\",\"topic\":\"x\"}]}",
        "{\"t\":\"chief.list\",\"total\":1,\"at\":0,\"items\":[7]}"};
    for (size_t i = 0; i < sizeof wrong / sizeof *wrong; i++) {
        feed(wrong[i]);
        CHECK(nev == before);   // the glass keeps the list it has
    }
    char *long_page;
    size_t len;
    FILE *f = open_memstream(&long_page, &len);
    fputs("{\"t\":\"chief.list\",\"total\":13,\"at\":0,\"items\":[", f);
    for (int i = 0; i < 13; i++) fprintf(f, "%s{\"id\":\"d%d\",\"topic\":\"x\"}", i ? "," : "", i);
    fputs("]}", f);
    fclose(f);
    feed(long_page);
    CHECK(nev == before);
    free(long_page);
}

static void chief_ids_in(const char *what)   // Live's order, and the agents with news
{
    if (!PRO) return;
    chief_session();
    char none[48];
    snprintf(none, sizeof none, "{\"t\":\"chief.%s\",\"ids\":[]}", what);
    feed(none);
    CHECK(nev == 1 && is_chief(0, what) && evs[0].n1 == 0);
    for (int extra = 0; extra <= 1; extra++) {
        char *s = NULL;
        size_t len = 0;
        FILE *f = open_memstream(&s, &len);
        fprintf(f, "{\"t\":\"chief.%s\",\"ids\":[", what);
        for (int i = 0; i < POD_FAMILIAR_MAX + extra; i++) fprintf(f, "%s\"%046d\"", i ? "," : "", i);   // ids of 46 B, near the 47 an agent has
        fputs("]}", f);
        fclose(f);
        reset();
        feed(s);
        free(s);
        CHECK(nev == !extra);
        if (!extra) CHECK(evs[0].n1 == POD_FAMILIAR_MAX && strtol(evs[0].a, NULL, 10) == 0 && strtol(evs[0].b, NULL, 10) == POD_FAMILIAR_MAX - 1);
    }
}

// What the port gives is said where it is too little for a loud voice, once and as it changes, not more than every ten seconds. Of a good one there is no word. Each session is told
// anew, and that a clip took the power is said once to each.
static char told_supply[128];
static int supply_for(int ms)   // how often it is said in that time
{
    int n = 0;
    for (int at = 0; at < ms; at += 100) {
        now_us += 100000;
        reset();
        if (at % 5000 == 0) feed("{\"t\":\"ping\"}");
        pro_cable_tick(NULL);
        for (int i = 0; i < nsent; i++) if (strstr(sent[i], "\"supply\"")) { n++; snprintf(told_supply, sizeof told_supply, "%s", sent[i]); }
    }
    return n;
}
static void gives(unsigned mv, unsigned volume, bool took) { port.mv = mv; port.volume = volume; port.took = took; }
static void a_weak_port_is_told(void)
{
    if (!PRO) return;
    chief_session();
    CHECK(!supply_for(12000));   // the speaker does not know it yet
    gives(4790, 60, false);
    CHECK(!supply_for(30000));
    gives(4600, 44, true);
    CHECK(supply_for(1000) == 1 && !strcmp(told_supply, "{\"t\":\"supply\",\"mv\":4600,\"volume\":44,\"tookPower\":true}"));
    gives(4610, 46, true);
    CHECK(!supply_for(30000));   // the same for them
    gives(4550, 34, true);
    CHECK(supply_for(1000) == 1 && !strcmp(told_supply, "{\"t\":\"supply\",\"mv\":4550,\"volume\":34}"));
    gives(4600, 44, true);
    CHECK(!supply_for(8000) && supply_for(3000) == 1);
    // A Harness that began anew within the silence greets on a session that is up, and knows nothing: it is told, after its first welcome alone. One that goes on greets every
    // 15 s, and hears it no more.
    welcome();
    feed("{\"t\":\"chief.ready\"}");
    CHECK(!supply_for(30000));
    for (int gone = 0; gone < 2; gone++) {
        welcome();
        feed(gone ? "{\"t\":\"chief.gone\"}" : "{\"t\":\"chief.over\"}");
        CHECK(supply_for(1000) == 1 && !strcmp(told_supply, "{\"t\":\"supply\",\"mv\":4600,\"volume\":44}") && !supply_for(30000));
    }
    gives(4790, 60, true);
    CHECK(supply_for(11000) == 1 && !strcmp(told_supply, "{\"t\":\"supply\",\"mv\":4790,\"volume\":60}"));
    CHECK(!supply_for(30000));
    end_session();
    chief_session();             // another one, on a good port: it is told once why the Pro was gone
    CHECK(supply_for(1000) == 1 && strstr(told_supply, "\"tookPower\":true") && !supply_for(30000));
    end_session();
    gives(0, 0, false);
}

// A clip's bytes: id, offset and total ahead of them, none to 4096 at a time, each answered by how many the Pro holds.
static void chief_audio_in(void)
{
    static uint8_t frame[12 + 4097];
    const uint32_t head[3] = {7, 4096, 8194};
    memcpy(frame, head, sizeof head);
    frame[12] = 0x12;
    for (int i = 0; i < 2; i++) {   // 0: in a session, 1: with none
        chief_session();
        if (i) end_session();
        const size_t sizes[] = {12 + 4096, 12 + 2, 12, 11, 12 + 4097};   // the third: the total alone
        for (unsigned k = 0; k < sizeof sizes / sizeof sizes[0]; k++) {
            if (sizes[k] > 12) frame[sizes[k] - 1] = 0x34;
            reset();
            chief_next = k ? -1 : 8192;
            pro_cable_on_frame(CABLE_FRAME_VERSION, CABLE_TYPE_PCM, frame, sizes[k], NULL);
            const bool taken = PRO && !i && k < 3;
            CHECK(nev == taken && nsent == taken);
            if (!taken) continue;
            CHECK(is_chief(0, "audio") && evs[0].n1 == 7 && evs[0].n2 == 4096 && evs[0].n3 == 8194 && evs[0].n4 == (long)sizes[k] - 12 && evs[0].n5 == (k == 2 ? 0 : 0x1234));
            CHECK(!strcmp(sent[0], k ? "{\"t\":\"chief.ack\",\"id\":7,\"offset\":-1}" : "{\"t\":\"chief.ack\",\"id\":7,\"offset\":8192}"));
        }
    }
}

// What a press on a tile of Live asks, where they are, and whom a recording is for.
static void lines_out(void)
{
    if (!PRO) return;
    chief_session();
    CHECK(pro_cable_line("talk", "a1") && pro_cable_line("next", "a2") && pro_cable_chief("screen", "live"));
    CHECK(nsent == 3 && !strcmp(sent[0], "{\"t\":\"chief.control\",\"op\":\"talk\",\"to\":\"a1\"}") && !strcmp(sent[1], "{\"t\":\"chief.control\",\"op\":\"next\",\"to\":\"a2\"}") &&
          !strcmp(sent[2], "{\"t\":\"chief.control\",\"op\":\"screen\",\"screen\":\"live\"}"));
    reset();
    CHECK(pro_cable_voice_begin("@chief", "en", 16000, "up7", NULL, "a1") && strstr(sent[0], "\"agentId\":\"@chief\"") && strstr(sent[0], "\"to\":\"a1\""));
    CHECK(pro_cable_voice_begin("@chief", "en", 16000, "up8", NULL, "") && nsent == 2 && !strstr(sent[1], "\"to\""));
}

// What the person's touch asks of Chief, and the end of a clip on the speaker: said once, in a session only.
static void chief_out(void)
{
    if (!PRO) return;
    chief_session();
    CHECK(pro_cable_chief("next", "d142-k3f") && pro_cable_chief("over", "silence") && pro_cable_chief("talk", "") && pro_cable_chief("seen", NULL) && pro_cable_chief("last", "tap") && pro_cable_chief("quiet", "hold") && pro_cable_chief("mode", "auto"));
    CHECK(nsent == 7 && !strcmp(sent[6], "{\"t\":\"chief.control\",\"op\":\"mode\",\"mode\":\"auto\"}") && !strcmp(sent[5], "{\"t\":\"chief.control\",\"op\":\"quiet\",\"by\":\"hold\"}") && !strcmp(sent[4], "{\"t\":\"chief.control\",\"op\":\"last\",\"by\":\"tap\"}") && !strcmp(sent[0], "{\"t\":\"chief.control\",\"op\":\"next\",\"decision\":\"d142-k3f\"}") &&
          !strcmp(sent[1], "{\"t\":\"chief.control\",\"op\":\"over\",\"by\":\"silence\"}") &&
          !strcmp(sent[2], "{\"t\":\"chief.control\",\"op\":\"talk\"}") && !strcmp(sent[3], "{\"t\":\"chief.control\",\"op\":\"seen\"}"));
    reset();
    chief_over.id = 4294967295; chief_over.ok = true;
    pro_cable_tick(NULL);
    pro_cable_tick(NULL);
    CHECK(nsent == 1 && !strcmp(sent[0], "{\"t\":\"chief.played\",\"id\":4294967295,\"ok\":true}"));
    chief_over.id = 9; chief_over.ok = false; chief_over.by = "tap";
    pro_cable_tick(NULL);
    CHECK(nsent == 3 && !strcmp(sent[1], "{\"t\":\"chief.played\",\"id\":9,\"ok\":false}") &&
          !strcmp(sent[2], "{\"t\":\"chief.control\",\"op\":\"over\",\"by\":\"tap\"}"));   // in that order
    chief_over.by = "silence";   // a line of Live is over, once its last recording has gone: no clip with it
    pro_cable_tick(NULL);
    pro_cable_tick(NULL);
    CHECK(nsent == 4 && !strcmp(sent[3], "{\"t\":\"chief.control\",\"op\":\"over\",\"by\":\"silence\"}"));
    end_session();
    reset();
    chief_over.id = 9;
    pro_cable_tick(NULL);
    CHECK(nsent == 0);
}

// The clip and the light were the last session's: another computer on the live link, or the link's own end, forgets them. A
// keepalive welcome from the same one does not.
static void a_new_session_forgets_chief(void)
{
    if (!PRO) return;
    chief_session();
    chief_drops = 0;
    welcome();
    CHECK(chief_drops == 0);
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m2\",\"name\":\"Box\"},\"features\":[]}");
    CHECK(chief_drops == 1);
    const int restarts = chief_restarts;
    end_session();
    CHECK(chief_drops == 2 && chief_restarts == restarts);
}

#ifdef PRO_CABLE_ROOM
// The next room is a start: the session of the one before is over, and so is all it held.
static void a_room_again_is_a_start(void *was)
{
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"}}");
    assert(pro_cable_connected());
    void *next = calloc(1, pro_cable_room_size());
    assert(next);
    pro_cable_begin(next);
    assert(!pro_cable_connected() && !pro_cable_library_supported());
    free(was);
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"}}");
    assert(pro_cable_connected());
    // He goes: the session with him, and a frame or a tick that comes after it finds nothing to look into.
    pro_cable_end();
    assert(!pro_cable_connected() && !pro_cable_library_supported());
    memset(next, 0xa5, pro_cable_room_size());
    free(next);
    feed("{\"t\":\"welcome\",\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"}}");
    pro_cable_tick(NULL);
    pro_cable_end();
    assert(!pro_cable_connected());
    pro_cable_begin(calloc(1, pro_cable_room_size()));
}
#endif

#ifdef PRO_CABLE_ROOM
// What the round dial answers itself is only counted here: it is no gap in the numbers, a gap before it is found, and it is a sign of life.
static void the_dials_own_frames_are_counted(void)
{
    feed("{\"t\":\"welcome\",\"seq\":7,\"features\":[\"resync\"],\"machine\":{\"id\":\"m1\",\"name\":\"Mac\"}}");
    const uint32_t gaps = pro_cable_seq_gaps();
    reset();
    cJSON *ping = cJSON_Parse("{\"t\":\"ping\",\"seq\":8}");
    pro_cable_passes(ping);
    assert(!nsent && !nev && pro_cable_seq_gaps() == gaps);
    feed("{\"t\":\"clock\",\"seq\":9}");
    assert(pro_cable_seq_gaps() == gaps);
    cJSON_SetNumberValue(cJSON_GetObjectItem(ping, "seq"), 11);
    pro_cable_passes(ping);
    assert(!nsent && pro_cable_seq_gaps() == gaps + 1);
    pro_cable_end();
    pro_cable_passes(ping);   // nobody there
    assert(!nsent);
    cJSON_Delete(ping);
    pro_cable_begin(calloc(1, pro_cable_room_size()));
}
#endif

int main(void)
{
#ifdef PRO_CABLE_ROOM
    void *room = calloc(1, pro_cable_room_size());
    pro_cable_begin(room);
    a_room_again_is_a_start(room);
    the_dials_own_frames_are_counted();
#endif
    pro_cable_start();   // the lock and the machine table; no tasks run on the host. The round dial never calls it: here, for the hello's tests
    pro_cable_test_no_session();
    pro_cable_test_turn_activity();
    pro_cable_test_old_daemon();
    pro_cable_test_oversize();
    pro_cable_test_ignores_round();
    test_session_machines_library_voice();
    pro_cable_test_small_stack();
    test_settings();
    test_turn_stats();
    test_ui_skin_ignored();
    test_notifications();
    fw_offer_routes();
    fw_frame_routes();
    fw_keeps_the_session_alive();
    fw_offer_gate();
    fw_confirms_on_welcome();
    power_reported_on_session_up();
    session_down_aborts_then_new_offer_ok();
    send_shapes();
    app_pick_shapes();
    link_resync();
    seq_gaps();
    torn_list_is_kept_back();
    a_lost_begin();
    a_lost_end();
    a_whole_list_stops_the_asking();
    a_gap_before_the_begin_tears_nothing();
    a_lost_ping_inside_a_list_tears_it();
    a_keepalive_welcome_inside_a_list();
    torn_without_resync_asks_the_old_way();
    torn_during_a_transfer();
    the_session_ends_the_asking();
    no_seq_is_as_today();
    self_replug();
    replug_spares_a_frame_in_flight();
    unplug_drops_the_link_only();
    a_usb_blip_keeps_the_session();
    the_hold_clears_at_silence();
    welcome_inside_the_hold();
    unplug_never_brings_confirmation_closer();
    arrivals_without_a_welcome_never_confirm();
    the_welcome_is_timed_from_the_host();
    link_hint();
    link_hint_rides_a_blip();
    hello_greets_on_arrival();
    a_welcome_ends_the_burst();
    hello_burst_never_confirms();
    no_numbering_never_trips();
    only_a_whole_frame_trips();
    a_new_daemon_ends_the_voice();
    a_new_daemon_welcome_before_the_tick();
    a_new_daemon_ends_the_link();
    a_new_daemon_is_greeted_within_2s();
    features_apps_switch_and_question_tier();
    question_tier_list();
    agent_host_and_caps();
    agents_end_view_and_tab();
    apps_rows();
    apps_bounds();
    apps_switch_on_every_welcome();
    features_needs();
    welcome_needs_on();
    needs_rows();
    needs_parts();
    needs_worst_case();
    needs_row_ignores_app();
    needs_menu_rows();
    guard_refusal_names_its_reason();
    parse_failure_names_the_size();
    hello_says_no_recents();
    settings_never_report_screen();
    settings_set_ignores_screen();
    an_old_daemons_recents_is_unknown();
    hello_names_its_board();
    voice_reply_of_a_discarded_upload();
    voice_partial_of_an_old_daemon();
    hello_says_wake();
    wake_in();
    hello_says_glass();
    sleep_in();
    needs_text_in();
    clarify_result_in();
    toast_in();
    sends_needs();
    a_gap_names_its_lost_frames();
    two_gaps_in_one_window_send_one_range();
    a_welcome_drops_the_range();
    a_backwards_seq_names_nothing();
    an_old_daemon_gets_the_old_refresh();
    a_transfer_drops_the_range();
    hello_names_chief();
    chief_frames_in();
    chief_volume_in();
    chief_list_in();
    chief_clock_in();
    chief_ids_in("keys");
    chief_ids_in("news");
    a_weak_port_is_told();
    chief_audio_in();
    chief_out();
    lines_out();
    a_new_session_forgets_chief();
    printf("test_pro_cable (board %s): %d checks passed\n", CABLE_BOARD, checks);
    return 0;
}
