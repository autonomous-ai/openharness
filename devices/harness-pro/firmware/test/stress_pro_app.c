// Stress replay of the 2026-10-11 03:28 freeze: tabs being created/switched fast in the desktop app. Feeds the real
// pro_app_* callbacks (what pro_cable calls after parsing) with swarms of 1..24 tabs, tiles 0/2, a 1-agent roster,
// focus to agents in / not in the tabs, library pages, touches, swipes, the side button, Needs you frames, whole texts,
// Clarify answers, taps on what was drawn (the card's buttons while it is up, the pet's two asks while they are open), holds
// on the pet that open them (#5643) and their answers, clock frames and the voice's results, over a
// recorder that keeps a voice open across feeds; after every feed it runs the render task's body (tick, take_scene,
// next_wake_ms) and rasters the whole scene. A SIGALRM per step catches a hang and prints what was on screen.
// Build: test/stress_pro_app.sh.
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "app/pro_app.h"
#include "app/pro_touch.h"
#include "app/pro_voice.h"
#include "board/power.h"
#include "cable/cable_link.h"
#include "cable/pro_cable.h"
#include "pro_app_api.h"
#include "pro_canvas.h"
#include "pro_display.h"
#include "pro_frame.h"
#include "sys/config_store.h"
#include "sys/ram_telemetry.h"
#include "sys/cpu_load.h"

#include "esp_heap_caps.h"
#include "esp_task_wdt.h"
#include "sys/last_words.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

#define U (*pro_app_test_pod())
static uint32_t now = 1000;
static int LOCK_DEPTH;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } } while (0)

SemaphoreHandle_t xSemaphoreCreateRecursiveMutex(void) { return calloc(1, 8); }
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
void audio_beep(void) {}
bool pro_cable_send_notif_read(const char *a, const char *t) { (void)a; (void)t; return true; }
bool pro_settings_muted(void) { return true; }
void ram_telemetry_periodic(const char *tag, const field_measures_t *m) { (void)tag; (void)m; }
void cpu_load_sample(cpu_snapshot_t *out) { memset(out, 0, sizeof *out); }
void power_read_supply(void) {}
bool fw_was_updated(char *version, size_t cap) { (void)version; (void)cap; return false; }
bool fw_update_unconfirmed(void) { return false; }
void pro_frame_init(void) {}
uint32_t pro_frame_present(const ht_scene_t *p, const ht_scene_t *n, uint32_t *px) { (void)p; (void)n; if (px) *px = 1; return 0; }
void pro_display_set_brightness(uint8_t l) { (void)l; }
void pro_display_power(bool on) { (void)on; }
pro_touch_sample_t pro_touch_poll(int *x, int *y) { (void)x; (void)y; return PRO_TOUCH_NONE; }
bool pro_touch_wait(uint32_t timeout_ms) { (void)timeout_ms; return false; }
bool pro_cable_send_open(const char *id, const char *row, bool swipe) { CHECK(LOCK_DEPTH == 0); (void)id; (void)row; (void)swipe; return true; }
static int g_picks;
bool pro_cable_send_app_pick(const char *app) { CHECK(LOCK_DEPTH == 0); (void)app; g_picks++; return true; }
bool pro_cable_send_scroll(pro_scroll_phase_t phase, int dy, int velocity) { (void)phase; (void)dy; (void)velocity; return true; }
static int lib_req_offset = -1;
static uint32_t lib_req_id;
bool pro_cable_request_library(int offset, uint32_t request) { CHECK(LOCK_DEPTH == 0); lib_req_offset = offset; lib_req_id = request; return true; }
bool pro_cable_library_supported(void) { return true; }
bool pro_cable_needs_text(const char *id) { CHECK(LOCK_DEPTH == 0); (void)id; return true; }
static uint32_t rnd(void);
static char clarify_row[16], clarify_req[24];   // the last Clarify press sent, which a later step answers
static int g_clarifies;
bool pro_cable_clarify(const char *id, const char *request) {
    CHECK(LOCK_DEPTH == 0);
    snprintf(clarify_row, sizeof clarify_row, "%s", id);
    snprintf(clarify_req, sizeof clarify_req, "%s", request);
    g_clarifies++;
    return rnd() % 8 != 0;   // now and then the send does not go
}
bool pro_cable_needs_ignore_supported(void) { return rnd() % 4 != 0; }   // now and then a welcome without needsIgnore
static int g_ignores;   // the ✕'s needs.ignore sends, printed so the run shows that path ran
bool pro_cable_needs_ignore(const char *id) { CHECK(LOCK_DEPTH == 0 && id && id[0]); g_ignores++; return rnd() % 8 != 0; }
bool pro_cable_needs_pick(const char *id, const char *key) { CHECK(LOCK_DEPTH == 0 && id && id[0] && key); return rnd() % 8 != 0; }
static char ask_agent[ID_MAX], ask_kind[8];   // the last ask sent, which a later step answers
static int g_asks;
bool pro_cable_ask(const char *agent, const char *ask) {
    CHECK(LOCK_DEPTH == 0 && agent && agent[0] && ask);
    snprintf(ask_agent, sizeof ask_agent, "%s", agent);
    snprintf(ask_kind, sizeof ask_kind, "%s", ask);
    g_asks++;
    return rnd() % 8 != 0;   // now and then the send does not go
}
uint32_t esp_random(void) { static uint32_t n; return n++; }
cable_link_stats_t cable_link_stats(void) { return (cable_link_stats_t){0}; }
void cable_link_sender(cable_sender_t who) { (void)who; }
void cable_link_sender_max_take(uint32_t max_us[CABLE_SENDERS]) { memset(max_us, 0, CABLE_SENDERS * sizeof max_us[0]); }
uint32_t cable_link_send_max_take(void) { return 0; }
uint32_t pro_cable_seq_gaps(void) { return 0; }
void pro_cable_counters(uint32_t *bad, uint32_t *unknown) { *bad = 0; *unknown = 0; }
// The recorder as a state (pro_voice.h), so a voice stays open across feeds: a start (refused now and then, or while one is in
// flight) whose recorder starts by the next tick, a stop that sends or discards, the result that closes it, and the 600 s cap
// now and then.
static struct { bool open, pending, waiting; } V;
void pro_voice_begin(const char *agent, const char *reply, const char *upload) {
    (void)upload;
    CHECK(LOCK_DEPTH == 0);
    (void)agent; (void)reply;
    if (V.open || rnd() % 8 == 0) return;
    V.open = V.pending = true;
    V.waiting = false;
}
void pro_voice_end(bool send) {
    CHECK(LOCK_DEPTH == 0);
    if (!V.open) return;
    if (send && !V.pending) { V.waiting = true; return; }
    V.open = V.pending = V.waiting = false;
}
bool pro_voice_open(void) { return V.open; }
bool pro_rec_speaking(void) { return false; }
unsigned pro_rec_level(void) { return 0; }
bool pro_voice_start_pending(void) { return V.pending; }
bool pro_voice_waiting(void) { return V.waiting; }
void pro_voice_close(void) { CHECK(LOCK_DEPTH == 0); V.open = V.pending = V.waiting = false; }
void pro_voice_link_lost(void) { CHECK(LOCK_DEPTH == 0); V.open = V.pending = V.waiting = false; }
void pro_voice_tick(uint32_t t) {
    (void)t;
    CHECK(LOCK_DEPTH == 0);
    if (!V.open) return;
    V.pending = false;
    if (!V.waiting && rnd() % 64 == 0) V.waiting = true;   // the cap: stopped and sent
}

static ht_scene_t scene;
static uint16_t px[720 * 720];
static volatile const char *g_phase = "init";
static volatile int g_step;
static volatile uint32_t g_wake_min = 0xffffffff, g_zero_wakes;
static long g_views[16], g_maxtabs, g_card_frames;
static long g_results;

static void on_alarm(int sig)
{
    (void)sig;
    char buf[256];
    int n = snprintf(buf, sizeof buf, "HANG: step %d in %s (view %d depth %d tabs %d)\n", g_step, g_phase,
                     U.nav.depth ? (int)U.nav.stack[U.nav.depth - 1].view : -1, U.nav.depth, U.model.tab_count);
    write(2, buf, (size_t)n);
    abort();
}

static uint32_t rnd_state = 12345;
static uint32_t rnd(void) { rnd_state = rnd_state * 1103515245u + 12345u; return rnd_state >> 8; }

static char agent_id[400][ID_MAX];   // a pool of uuids
static void mk_ids(void) { for (int i = 0; i < 400; i++) snprintf(agent_id[i], ID_MAX, "%08x-22d4-49d5-8fd6-%012x", 0xb4bf0000u + i, i * 7919); }

// The render task's body once, then a full raster of the scene (pod_draw's cell_raster etc.).
static void render_pass(void)
{
    g_phase = "tick"; pro_app_tick(); CHECK(LOCK_DEPTH == 0);
    g_phase = "take_scene";
    bool fresh = pro_app_take_scene(&scene); CHECK(LOCK_DEPTH == 0);
    g_phase = "next_wake";
    uint32_t w = pro_app_next_wake_ms(); CHECK(LOCK_DEPTH == 0);
    if (w < g_wake_min) g_wake_min = w;
    if (w == 0) g_zero_wakes++;
    if (fresh && U.nav.depth) { g_views[U.nav.stack[U.nav.depth - 1].view & 15]++; if (U.model.tab_count > g_maxtabs) g_maxtabs = U.model.tab_count; }
    if (fresh && pod_ui_card_up(&U)) g_card_frames++;
    if (fresh) { g_phase = "raster"; ht_raster(&scene, (ht_rect_t){0, 0, 720, 720}, px); }
    g_phase = "feed";
}

static cable_swarm_t sw[SWARMS_MAX];
static cable_swarm_members_t mem;
static cable_tile_t tiles[SWARM_TILES_MAX];
static int ntabs = 1, roster_agent;

static void send_swarms(int n, int sel, int tile_n, int base)
{
    memset(sw, 0, sizeof sw); memset(&mem, 0, sizeof mem); memset(tiles, 0, sizeof tiles);
    for (int i = 0; i < n; i++) {
        snprintf(sw[i].id, SWARM_ID_MAX, "%032x", 0x98fa245du + (unsigned)i);
        snprintf(sw[i].name, CABLE_NAME_MAX, "Tab %d", i);
        int c = (int)(rnd() % 3);   // new tabs: 0..2 agents
        if (rnd() % 8 == 0) c = (int)(rnd() % (SWARM_MEMBERS_MAX + 1));
        sw[i].agents = c; sw[i].panes = c + (int)(rnd() % 2);
        mem.count[i] = (uint8_t)c;
        for (int k = 0; k < c; k++) {
            int a = (base + i * 3 + k) % 400;
            snprintf(mem.id[i][k], ID_MAX, "%s", agent_id[a]);
            mem.meta[i][k].has = rnd() % 2;
            mem.meta[i][k].online = true;
            snprintf(mem.meta[i][k].name, CABLE_NAME_MAX, "Agent %d", a);
            snprintf(mem.meta[i][k].engine, 12, "claude");
            snprintf(mem.meta[i][k].machine, CABLE_NAME_MAX, "Diego's Mac");
        }
    }
    for (int k = 0; k < tile_n; k++) {
        tiles[k] = (cable_tile_t){(int16_t)(k * 1000 / tile_n), 0, (int16_t)((k + 1) * 1000 / tile_n), 1000, ""};
        if (mem.count[sel] > k) snprintf(tiles[k].agent_id, ID_MAX, "%s", mem.id[sel][k]);
        else if (rnd() % 2) snprintf(tiles[k].agent_id, ID_MAX, "%s", agent_id[rnd() % 400]);
    }
    pro_app_swarms(sw, n, &mem, n ? sw[sel].id : NULL, tiles, tile_n);
    CHECK(LOCK_DEPTH == 0);
}

static void send_agents(int a)
{
    pro_agent_row_t r = {agent_id[a], "", "claude", "mid", "Diego's Mac"};
    pro_app_agents(&r, 1, false, true);
}

// The welcome's apps.switch and the daemon's app list: Home lists the Harness card and the app cards, so random taps open
// the tabs, choose Apps and pick cards while the other feeds run.
static void send_apps(void)
{
    static const cable_app_t apps[3] = {{"harness", "Harness", 3, 0, 1}, {"codex", "ChatGPT", 2, 0, 1}, {"vscode", "VS Code", 1, 0, 0}};
    pro_app_apps_switch(true);
    pro_app_apps(apps, 3, "harness");
}

static void answer_library(void)
{
    if (lib_req_offset < 0) return;
    pro_library_row_t rows[6];
    char names[6][32];
    int total = 39, count = 0;
    for (int i = 0; i < 6 && lib_req_offset + i < total; i++) {
        snprintf(names[i], sizeof names[i], "Lib %d", lib_req_offset + i);
        static const char *st[] = {"idle", "working", "question", "finished", "failed", "offline"};
        rows[i] = (pro_library_row_t){agent_id[(lib_req_offset + i) * 5 % 400], names[i], "claude", "Diego's Mac", st[rnd() % 6], (int32_t)(rnd() % 100000)};
        count++;
    }
    int off = lib_req_offset;
    lib_req_offset = -1;
    pro_app_library(rows, count, off, total);
}

// A needs frame: up to 8 rows of every kind and act, for agents held or not, some taking the screen or ringing. Their ids
// recur across frames, as a row stays listed. Now and then the welcome switches needs or its texts.
static ht_need_t need_rows[HT_NEEDS_MAX];
static void send_needs(void)
{
    if (rnd() % 30 == 0) pro_app_needs_on(rnd() % 4 != 0, rnd() % 2);
    const int n = (int)(rnd() % (HT_NEEDS_MAX + 1));
    const unsigned first = rnd() % 12;
    for (int i = 0; i < n; i++) {
        ht_need_t *r = &need_rows[i];
        memset(r, 0, sizeof *r);
        snprintf(r->id, sizeof r->id, "n%u", (first + (unsigned)i) % 12);
        snprintf(r->agent, sizeof r->agent, "%s", agent_id[rnd() % 2 ? roster_agent : rnd() % 400]);
        snprintf(r->name, sizeof r->name, "Agent");
        snprintf(r->engine, sizeof r->engine, "claude");
        snprintf(r->text, sizeof r->text, "Ship it?");
        static const uint8_t kinds[] = {HT_NEED_CARD, HT_NEED_CARD, HT_NEED_WAIT, HT_NEED_PANE};
        r->kind = kinds[rnd() % 4];
        r->act = (uint8_t)(rnd() % 4);   // none, Voice, Clarify, both
        r->take = rnd() % 2;
        r->ring = rnd() % 4 == 0;
    }
    pro_app_needs(need_rows, n);
}

// A whole text, for the page on the glass or any row id; up to the daemon's 959 B.
static char need_text[HT_NEEDS_TEXT_BYTES];
static void send_needs_text(void)
{
    const ht_need_t *page = ht_needs_page(&U.model.needs);
    char id[16];
    if (page && rnd() % 4) snprintf(id, sizeof id, "%s", page->id);
    else snprintf(id, sizeof id, "n%u", (unsigned)(rnd() % 12));
    const size_t len = rnd() % 2 ? sizeof need_text - 1 : rnd() % sizeof need_text;
    memset(need_text, 'w', len);
    for (size_t i = 5; i < len; i += 6) need_text[i] = ' ';
    need_text[len] = 0;
    pro_app_needs_text(id, need_text);
}

// The answer to the last Clarify press, ok or not, sometimes again or for a stale request.
static void answer_clarify(void)
{
    if (!clarify_req[0]) return;
    const bool ok = rnd() % 2;
    pro_app_clarify_result(clarify_row, rnd() % 8 ? clarify_req : "c-stale", ok, ok || rnd() % 2 ? NULL : "Codex is busy.");
    if (rnd() % 2) clarify_req[0] = 0;
}

// The pet held still for its hold (#5643), sampled as the touch task reads a held finger, then lifted: the two open.
static void hold_pet(void)
{
    for (int i = 0; i < U.frame.hit_count; i++) {
        const pod_hit_t *h = &U.frame.hits[i];
        if (h->action != POD_A_PET) continue;
        const int x = h->x + h->w / 2, y = h->y + h->h / 2;
        for (uint32_t held = 0; held <= POD_ASK_HOLD_MS; held += 20) { pro_app_touch(true, x, y); now += 20; }
        pro_app_touch(false, x, y);
        return;
    }
}

// The daemon's answer to the last ask, ok or not, sometimes again or for another agent.
static void answer_ask(void)
{
    if (!ask_agent[0]) return;
    pro_app_ask_done(rnd() % 8 ? ask_agent : agent_id[rnd() % 400], ask_kind, rnd() % 2);
    if (rnd() % 2) ask_agent[0] = 0;
}

// A tap on the middle of something the last frame drew: Reply, Clarify, ✕ and the letter while the card is up.
static void tap_drawn(void)
{
    if (!U.frame.hit_count) return;
    const pod_hit_t *h = &U.frame.hits[rnd() % (unsigned)U.frame.hit_count];
    const int x = h->x + h->w / 2, y = h->y + h->h / 2;
    pro_app_touch(true, x, y); now += 40; pro_app_touch(false, x, y);
}

// A swipe in a few moves: up from the bottom zone (Home from a room), down from the top edge (Notices), or sideways (pages and
// panes).
static void swipe(void)
{
    static const int path[4][4] = {{360, 680, 360, 480}, {360, 20, 360, 200}, {560, 360, 200, 365}, {160, 360, 520, 355}};
    const int *p = path[rnd() % 4];
    for (int i = 0; i <= 4; i++) {
        pro_app_touch(true, p[0] + (p[2] - p[0]) * i / 4, p[1] + (p[3] - p[1]) * i / 4);
        now += 16;
    }
    pro_app_touch(false, p[2], p[3]);
}

// The daemon's answer to the open voice: reached (once sent) or an error, the latter also while it records (a refused clip).
static void answer_voice(void)
{
    if (!V.open) return;
    const bool ok = V.waiting && rnd() % 3;
    pro_app_voice_result(ok ? PRO_VOICE_OK : PRO_VOICE_ERROR, ok ? agent_id[roster_agent] : rnd() % 2 ? "Didn't catch that" : "Quota", NULL);
    g_results++;
}

int main(int argc, char **argv)
{
    long iters = argc > 1 ? atol(argv[1]) : 20000;
    if (argc > 2) rnd_state = (uint32_t)atol(argv[2]);
    signal(SIGALRM, on_alarm);
    mk_ids();
    pro_app_start();
    pro_app_link(true, "Diego's Mac");
    send_apps();
    pro_app_needs_on(true, true);
    pro_app_asks_on(true);
    render_pass();
    for (long it = 0; it < iters; it++) {
        g_step = (int)it;
        alarm(2);
        int base = (int)(it / 7);
        switch (rnd() % 20) {
        case 0: case 1: case 2: {   // the 03:28 burst: new tab, agents, focus, swarms 0 tiles then 2 tiles
            if (ntabs < SWARMS_MAX && rnd() % 3 == 0) ntabs++;
            if (rnd() % 40 == 0) ntabs = 1 + (int)(rnd() % SWARMS_MAX);
            int sel = (int)(rnd() % (unsigned)ntabs);
            roster_agent = (base + sel * 3) % 400;
            send_swarms(ntabs, sel, 0, base);
            send_agents(roster_agent);
            pro_app_focus(agent_id[rnd() % 3 ? roster_agent : rnd() % 400]);
            render_pass();
            send_swarms(ntabs, sel, 2, base);
            break;
        }
        case 3: send_swarms(ntabs, (int)(rnd() % (unsigned)ntabs), (int)(rnd() % 3) ? 2 : (int)(rnd() % (SWARM_TILES_MAX + 1)), base); break;
        case 4: pro_app_focus(agent_id[rnd() % 400]); break;
        case 5: answer_library(); break;
        case 6: {   // a tap somewhere on the glass
            int x = (int)(rnd() % 720), y = (int)(rnd() % 720);
            pro_app_touch(true, x, y); now += 40; pro_app_touch(false, x, y);
            break;
        }
        case 7: {
            static const char *k[] = {"started", "activity", "step", "done", "verb"};
            pro_app_turn(agent_id[roster_agent], k[rnd() % 5], "Reading files", -1);
            break;
        }
        case 8: if (rnd() % 50 == 0) { pro_app_link(false, NULL); pro_app_link(true, "Diego's Mac"); send_apps(); pro_app_needs_on(true, true); pro_app_asks_on(rnd() % 8 != 0); } break;
        case 9: send_needs(); break;
        case 10: send_needs_text(); break;
        case 11: answer_clarify(); break;
        case 12: tap_drawn(); break;
        case 13: pro_app_wall(1796812920u + rnd() % 86400, (int)(rnd() % 1561) - 720); break;
        case 14: answer_voice(); break;
        case 15: swipe(); break;
        case 16: pro_app_button_press(); break;
        case 17: hold_pet(); break;
        case 18: answer_ask(); break;
        case 19: if (rnd() % 8 == 0) pro_app_sleep(PRO_SLEEP_BUTTON); else pro_app_wake(PRO_WAKE_TOUCH); break;
        }
        CHECK(LOCK_DEPTH == 0);
        render_pass();
        now += 1 + rnd() % (rnd() % 10 ? 400 : 6000);
        render_pass();
    }
    alarm(0);
    printf("stress_pro_app: %ld steps, no hang; min wake %u ms, zero wakes %u, picks %d\n", iters, (unsigned)g_wake_min, (unsigned)g_zero_wakes, g_picks);
    printf("frames per view:");
    for (int v = 0; v < 16; v++) if (g_views[v]) printf(" v%d=%ld", v, g_views[v]);
    printf("; most tabs %ld; card frames %ld, Clarify presses %d, needs.ignore sends %d, voice results %ld, asks %d\n", g_maxtabs,
           g_card_frames, g_clarifies, g_ignores, g_results, g_asks);
    return 0;
}
