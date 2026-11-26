// Harness Max's app layer (main/app/max_app.c) over the real model. Below it the host plays the device: a fake clock
// and wall clock, the render task run one pass at a time, the mic's level, and the cable, the recorder and the speaker
// as recorders. Every one of them checks that the app's lock is NOT held: nothing leaves the device under it. The
// pages' targets are planted as the drawing records them (max_test.h), after the pass that drew them.
#include <setjmp.h>
#include <stdarg.h>
#include <time.h>

#include "max_test.h"

#include "app/max_app.h"
#include "app/max_chime.h"
#include "app/pro_touch.h"
#include "app/pro_voice.h"
#include "audio/audio_capture.h"
#include "audio/pro_recorder.h"
#include "cable/max_cable.h"
#include "cable/cable_link.h"
#include "cable/pro_cable.h"
#include "display/max_present.h"
#include "pro_app_api.h"
#include "pro_display.h"
#include "pro_frame.h"
#include "sys/config_store.h"
#include "sys/fw_update.h"
#include "sys/last_words.h"
#include "sys/ram_telemetry.h"

#include "esp_heap_caps.h"
#include "esp_random.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

static uint32_t now = 1000;
static int LOCK_DEPTH;
static int NOTIFIES;   // the render task's wake-ups

// ---- FreeRTOS and the clock ----
struct host_mutex { int unused; };
struct host_task { int unused; };
static struct host_task RENDERER;
static TaskFunction_t RENDER_FN;
static jmp_buf PASS;
static bool IN_PASS;   // render_pass() runs the render task: its wait ends the pass
// TEMP (the owner's call of 23 Nov, to try the update screen): the task Try update starts, run by play_try_update();
// its end (vTaskDelete) returns to it.
static TaskFunction_t TRY_FN;
static int TRY_TASKS;
static jmp_buf TRY_END;
static bool IN_TRY;
static void try_step(void);
SemaphoreHandle_t xSemaphoreCreateRecursiveMutex(void) { return calloc(1, sizeof(struct host_mutex)); }
BaseType_t xSemaphoreTakeRecursive(SemaphoreHandle_t m, TickType_t w) { (void)m; (void)w; LOCK_DEPTH++; return pdTRUE; }
BaseType_t xSemaphoreGiveRecursive(SemaphoreHandle_t m) { (void)m; CHECK(LOCK_DEPTH > 0); LOCK_DEPTH--; return pdTRUE; }
BaseType_t xTaskCreatePinnedToCore(TaskFunction_t fn, const char *name, uint32_t stack, void *arg, unsigned prio,
                                   TaskHandle_t *out, int core)
{
    (void)stack; (void)arg; (void)prio; (void)core;
    if (!strcmp(name, "max_try_update")) {   // TEMP (the owner's call of 23 Nov): played by play_try_update()
        CHECK(LOCK_DEPTH == 0 && !out && !TRY_FN);
        TRY_FN = fn;
        TRY_TASKS++;
        return pdPASS;
    }
    CHECK(!strcmp(name, "pro_render"));   // ram_telemetry and the heartbeat know it by this name
    RENDER_FN = fn;                       // run a pass at a time by render_pass()
    *out = &RENDERER;
    return pdPASS;
}
BaseType_t xTaskNotifyGive(TaskHandle_t t) { CHECK(t == &RENDERER); NOTIFIES++; return pdPASS; }
uint32_t ulTaskNotifyTake(BaseType_t clear, TickType_t wait)
{
    (void)clear; (void)wait;
    CHECK(LOCK_DEPTH == 0);
    if (IN_PASS) longjmp(PASS, 1);   // the pass is done: back to the test
    return 0;
}
void vTaskDelay(TickType_t ticks)
{
    now += ticks;
    if (IN_TRY) try_step();
}
void vTaskDelete(TaskHandle_t t)
{
    CHECK(IN_TRY && !t && LOCK_DEPTH == 0);
    longjmp(TRY_END, 1);
}
uint32_t uxTaskGetStackHighWaterMark(TaskHandle_t t) { (void)t; return 0; }
int64_t esp_timer_get_time(void) { return (int64_t)now * 1000; }
esp_err_t esp_task_wdt_add(void *task) { (void)task; return ESP_OK; }
esp_err_t esp_task_wdt_reset(void) { return ESP_OK; }
size_t heap_caps_get_free_size(unsigned caps) { (void)caps; return 0; }
size_t heap_caps_get_largest_free_block(unsigned caps) { (void)caps; return 0; }

// ---- the recorder: one recording at a time; a stop with send waits for the daemon's reply ----
static bool V_OPEN, V_PENDING, V_WAITING;
static int V_BEGINS;
static char V_AGENT[ID_MAX];
bool pro_voice_open(void) { return V_OPEN; }
bool pro_voice_start_pending(void) { return V_PENDING; }
bool pro_voice_waiting(void) { return V_WAITING; }
void pro_voice_begin(const char *agent_id)
{
    CHECK(LOCK_DEPTH == 0);
    V_BEGINS++;
    if (V_OPEN) return;   // refused: the last send still waits for its reply
    snprintf(V_AGENT, sizeof V_AGENT, "%s", agent_id);
    V_OPEN = true;        // and the recorder runs at once
}
void pro_voice_end(bool send)
{
    CHECK(LOCK_DEPTH == 0);
    if (!V_OPEN) return;
    if (send) V_WAITING = true;
    else V_OPEN = V_PENDING = V_WAITING = false;
}
void pro_voice_close(void) { V_OPEN = V_PENDING = V_WAITING = false; }
void pro_voice_link_lost(void) { CHECK(LOCK_DEPTH == 0); V_OPEN = V_PENDING = V_WAITING = false; }
void pro_voice_tick(uint32_t now_ms) { (void)now_ms; CHECK(LOCK_DEPTH == 0); }

// ---- the cable, the speaker and the rest below the app ----
static char OPENED[ID_MAX];
static int OPENS, BEEPS;
bool pro_cable_send_open(const char *agent_id)
{
    CHECK(LOCK_DEPTH == 0);
    OPENS++;
    snprintf(OPENED, sizeof OPENED, "%s", agent_id);
    return true;
}
// The board's chimes: BEEPS counts them all, CHIMES each sound.
static int CHIMES[3];
void max_chime(max_chime_t sound)
{
    CHECK(LOCK_DEPTH == 0 && (int)sound >= 0 && (int)sound < 3);
    BEEPS++;
    CHIMES[sound]++;
}
static char PICKED[PRO_APP_ID_BYTES];
bool pro_cable_app_pick(const char *app, bool wait)
{
    (void)wait;
    CHECK(LOCK_DEPTH == 0);
    snprintf(PICKED, sizeof PICKED, "%s", app);
    return true;
}

// What the bar sends besides agent.open: each recorded as one line ("form form-1 open 0 0"), the port refusing while
// PORT_FULL. The welcome's features are FEATURES.
static char SENT[16][160];
static int SENDS;
static bool PORT_FULL, WAITED;
static uint32_t FEATURES = CABLE_FEATURE_FORM | CABLE_FEATURE_QUESTION_REVIEW;
static char VOICE_FORM[64];
static int VOICE_REVISION;
static bool sent(bool wait, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static bool sent(bool wait, const char *fmt, ...)
{
    CHECK(LOCK_DEPTH == 0);
    WAITED = wait;
    if (PORT_FULL) return false;
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(SENT[SENDS % 16], sizeof SENT[0], fmt, ap);
    va_end(ap);
    SENDS++;
    return true;
}
static const char *last_sent(void) { return SENDS ? SENT[(SENDS - 1) % 16] : ""; }
bool pro_cable_supports(uint32_t feature) { return (FEATURES & feature) == feature; }
bool pro_cable_question_read(const char *agent_id, const char *request_id, bool wait)
{
    return sent(wait, "question.read %s %s", agent_id, request_id);
}
bool pro_cable_answer_reviewed(const char *agent_id, const char *token, const char *request_id, const uint8_t *choices,
                               int count, bool wait)
{
    return sent(wait, "answer.reviewed %s %s %s %d:%d", agent_id, token, request_id, count, count ? choices[0] : -1);
}
bool pro_cable_answer(const char *agent_id, const char *request_id, const char *const keys[], const char *const values[],
                      int count, bool wait)
{
    return sent(wait, "answer %s %s %d %s=%s", agent_id, request_id, count, count ? keys[0] : "", count ? values[0] : "");
}
bool pro_cable_form(const char *form_id, const char *request_id, const char *op, int revision, int delta, bool wait)
{
    return sent(wait, "form %s %s %s %d %d", form_id, request_id, op, revision, delta);
}
void pro_cable_voice_form(const char *form_id, int revision)
{
    CHECK(LOCK_DEPTH == 0);
    snprintf(VOICE_FORM, sizeof VOICE_FORM, "%s", form_id ? form_id : "");
    VOICE_REVISION = revision;
}
uint32_t esp_random(void) { return 0xc0ffee; }
// The mic's envelope, and the wall clock (0 is 1970: a clock nobody set).
static unsigned LEVEL;
unsigned pro_rec_level(void) { return LEVEL; }
static time_t WALL;
time_t time(time_t *out)
{
    if (out) *out = WALL;
    return WALL;
}
static bool MUTED;
bool pro_settings_muted(void) { return MUTED; }
void pro_cable_counters(uint32_t *bad, uint32_t *unknown) { *bad = *unknown = 0; }
uint32_t pro_cable_seq_gaps(void) { return 0; }
cable_link_stats_t cable_link_stats(void) { return (cable_link_stats_t){0}; }
void pro_touch_stats(pro_touch_stats_t *out) { memset(out, 0, sizeof *out); }
void pro_display_power(bool on) { (void)on; }
void pro_display_set_brightness(uint8_t level) { (void)level; }
void pro_frame_init(void) {}
// The frames the render task paints, each reporting PUSHED_PX pixels pushed, and the ones it shows. OWED: a frame
// pushed pixels and is not shown yet.
static uint32_t PUSHED_PX;
static int PRESENTS, SHOWS;
static bool OWED;
static void (*WORK)(int worker);   // what the scene left to the frame path (the row's blurs)
void max_present_work(void (*work)(int worker)) { WORK = work; }
uint32_t max_present(const ht_scene_t *prev, const ht_scene_t *next, uint32_t *pushed_px)
{
    (void)prev; (void)next;
    CHECK(!OWED);   // the last frame was shown before the next is painted
    CHECK(WORK == max_ui_work);   // the app leaves the row's blurs to the frame path, which does them first
    WORK(0);
    PRESENTS++;
    OWED = PUSHED_PX != 0;
    *pushed_px = PUSHED_PX;
    return 0;
}
void max_frame_show(void)
{
    CHECK(LOCK_DEPTH == 0 && OWED);
    OWED = false;
    SHOWS++;
}
uint8_t config_load_brightness(void) { return 255; }
static int LANG_DEFAULTS;   // max_voice_lang_default calls (its NVS side is linux/test/test_voice_lang.c)
bool max_voice_lang_default(void) { LANG_DEFAULTS++; return false; }
bool fw_was_updated(char *version, size_t cap) { (void)version; (void)cap; return false; }
void last_words_phase(lw_task_t task, const char *phase) { (void)task; (void)phase; }
void ram_telemetry_periodic(const char *tag) { (void)tag; }

// ---- helpers ----
// a..f: two pages of Overview's cells.
static const char *const IDS[] = {"a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"};
enum { AGENTS = MAX_CELLS + 1 };
_Static_assert(AGENTS <= sizeof IDS / sizeof IDS[0], "IDS holds two pages of cells");

// One pass of the render task: its tick (the mic's level, the clock's send, the wall clock, the outbox), the draw, and
// its wait. A touch keeps the screen from sleeping meanwhile.
static void render_pass(void)
{
    pro_app_bump_activity();
    IN_PASS = true;
    if (!setjmp(PASS)) RENDER_FN(NULL);
    IN_PASS = false;
    CHECK(LOCK_DEPTH == 0);
}

// Overview as drawn: the bell, then the cells of the page shown.
static void overview_drawn(void)
{
    drawn_page(MAX_VIEW_OVERVIEW);
    plant(MAX_HIT_BELL, 0);
    plant_cells();
}
// The open agent as drawn: its X, then its panel (the body).
static void agent_drawn(void)
{
    CHECK(max_m.view == MAX_VIEW_AGENT);
    drawn_page(MAX_VIEW_AGENT);
    plant(MAX_HIT_AGENT_X, 0);
    plant_page(MAX_HIT_BODY);
}
// Attention as drawn: the card's options, Say it, then the page around them.
static void attention_drawn(int options)
{
    CHECK(max_m.view == MAX_VIEW_ATTENTION);
    drawn_page(MAX_VIEW_ATTENTION);
    plant_card();
    for (int i = 0; i < options; i++) plant(MAX_HIT_OPTION, i);
    plant(MAX_HIT_SAY_IT, 0);
    plant_page(MAX_HIT_AWAY);
}

// The cable says hello and lists the agents (a..f, every one taking voice); the glass shows Overview as drawn.
static void fresh(void)
{
    now += 1000;   // a second past the last test's voice action
    pro_app_link(false, NULL);
    V_OPEN = V_PENDING = V_WAITING = false;
    LEVEL = 0;
    pro_app_link(true, "MacBook Pro");
    pro_agent_row_t rows[AGENTS];
    for (int i = 0; i < AGENTS; i++) rows[i] = (pro_agent_row_t){IDS[i], IDS[i], "claude", "m1", "MacBook Pro", NULL, NULL};
    pro_app_agents(rows, AGENTS);
    render_pass();
    overview_drawn();
    NOTIFIES = 0;
}

static void contact(int x, int y, int dx, int dy)
{
    CHECK(pro_app_touch(true, x, y));
    for (int k = 1; k <= 4; k++) {
        now += 30;
        CHECK(pro_app_touch(true, x + dx * k / 4, y + dy * k / 4));
    }
    now += 30;
    CHECK(pro_app_touch(false, x + dx, y + dy));
    CHECK(LOCK_DEPTH == 0);
}
static void tap_on(const max_hit_t *h) { contact(h->x + h->w / 2, h->y + h->h / 2, 0, 0); }
static void tap_cell(const char *id)
{
    const max_box_t *b = cell_of(id);
    contact(b->x + b->w / 2, b->y + b->h / 2, 2, 1);
}
// A cell's tap and the second its mic waits for (MAX_TALK_DELAY_MS): the render task's tick then opens it.
static void tap_cell_and_wait(const char *id)
{
    tap_cell(id);
    now += MAX_TALK_DELAY_MS;
    render_pass();
}
static void tap_page(void) { contact(HT_WIDTH / 2, HT_HEIGHT - 20, 0, 0); }
// The hit of this kind as planted.
static const max_hit_t *find_hit(max_hit_kind_t kind, int arg)
{
    for (int i = 0; i < max_m.hit_count; i++)
        if (max_m.hits[i].kind == kind && max_m.hits[i].arg == arg) return &max_m.hits[i];
    CHECK(!"no such hit");
    return &max_m.hits[0];
}

// ---- tests ----

// A swipe that scrolls the row and a tap that opens a page only mark the model for redraw (max_ui_touch returns
// MAX_ACT_NONE for them): the touch path must wake the render task, or the page shows at its next wake, up to 60 s
// later.
static void test_touch_wakes_the_renderer(void)
{
    fresh();
    contact(HT_WIDTH / 2, HT_HEIGHT / 2, -(MAX_SWIPE_PX + 40), 0);
    CHECK(max_m.row_first == 1 && NOTIFIES > 0);

    fresh();
    tap_on(find_hit(MAX_HIT_BELL, 0));
    CHECK(max_m.view == MAX_VIEW_INBOX && NOTIFIES > 0);
}

// One tap on a cell: agent.open for it at once, and its mic MAX_TALK_DELAY_MS later from the render task's tick, both
// after the lock is released (the recorders check the lock). The agent page shows it, then recording.
static void test_cell_tap_opens_and_listens(void)
{
    fresh();
    OPENS = V_BEGINS = 0;
    tap_cell("b");
    CHECK(OPENS == 1 && !strcmp(OPENED, "b") && V_BEGINS == 0 && !V_OPEN && max_m.talk == MAX_TALK_IDLE);
    CHECK(max_m.view == MAX_VIEW_AGENT && !strcmp(max_ui_selected(), "b") && NOTIFIES > 0);
    now += MAX_TALK_DELAY_MS - 1;
    render_pass();
    CHECK(V_BEGINS == 0 && max_m.talk == MAX_TALK_IDLE);
    now += 1;
    render_pass();
    CHECK(OPENS == 1 && V_BEGINS == 1 && !strcmp(V_AGENT, "b") && V_OPEN && max_m.talk == MAX_TALK_RECORDING);
    CHECK(max_m.view == MAX_VIEW_AGENT && !strcmp(max_ui_selected(), "b"));
    // A swipe opens nothing.
    fresh();
    OPENS = 0;
    const max_box_t *b = cell_of("a");
    contact(b->x + b->w / 2, b->y + b->h / 2, -(MAX_SWIPE_PX + 40), 0);
    CHECK(OPENS == 0 && !V_OPEN);
}

// Speech, then quiet: nothing is sent, as on the Pro, the mic open for a tap well past MAX_HEAR_MS; at MAX_TALK_MAX_MS
// the render task's tick sends it, after the lock, and says so.
static void test_only_the_cap_sends_on_its_own(void)
{
    fresh();
    tap_cell_and_wait("a");
    LEVEL = 3;
    render_pass();
    CHECK(max_m.talk_heard && max_m.level_count == 1 && max_m.levels[0] == 3);
    const uint32_t from = max_m.talk_from;
    LEVEL = 0;
    now += MAX_HEAR_MS + 5000;
    render_pass();
    CHECK(V_OPEN && !V_WAITING && max_m.talk == MAX_TALK_RECORDING && max_m.view == MAX_VIEW_AGENT);
    now = from + MAX_TALK_MAX_MS - 1;
    render_pass();
    CHECK(V_OPEN && !V_WAITING && max_m.talk == MAX_TALK_RECORDING);
    now += 1;
    render_pass();
    CHECK(V_WAITING && max_m.talk == MAX_TALK_SENDING && !strcmp(max_m.notice, "Sent to a"));
    CHECK(max_m.view == MAX_VIEW_AGENT && max_send_holds("a"));   // its page stays, on SEND
    pro_app_voice_result(PRO_VOICE_OK, "a");
    CHECK(!V_OPEN && max_m.talk == MAX_TALK_IDLE);
    now = max_m.send_from + max_m.send_play_ms;   // the letter in: the pane shrinks back
    render_pass();
    CHECK(!max_send_holds("a") && max_m.view == MAX_VIEW_OVERVIEW && max_find("a")->state == MAX_WORKING);
}

// As the Pro's voice screen: a send keeps the agent's page up, its pet on SEND, through the reply; the words taken,
// the agent shows Working at once (the bar's word alone, its cell's pet working too). Once the SEND scene has played
// the pane shrinks back into Overview, moving, not snapping (the owner, 20 Nov), and a turn event then ends the bar's
// word. An error, or a tap before the recorder started, shrinks it back at once, with the words why.
static void test_a_send_plays_send_then_working(void)
{
    fresh();
    tap_cell_and_wait("a");
    agent_drawn();
    LEVEL = 3;
    render_pass();
    tap_page();
    const max_agent_t *a = max_find("a");
    CHECK(V_WAITING && max_m.talk == MAX_TALK_SENDING && max_m.view == MAX_VIEW_AGENT && max_send_holds("a"));
    CHECK(max_pet_scene(a, true) == POD_SCENE_SEND && a->state == MAX_IDLE);
    const uint32_t played = max_m.send_from + max_m.send_play_ms;
    CHECK(max_m.send_play_ms > 300);
    now += 200;
    render_pass();
    pro_app_voice_result(PRO_VOICE_OK, "a");
    CHECK(!V_OPEN && max_m.talk == MAX_TALK_IDLE && max_send_holds("a") && max_pet_scene(a, true) == POD_SCENE_SEND);
    CHECK(a->state == MAX_WORKING && a->sent && max_pet_scene(a, false) == POD_SCENE_WORK);
    // A tap on the page meanwhile records nothing.
    agent_drawn();
    V_BEGINS = 0;
    tap_page();
    CHECK(V_BEGINS == 0 && !V_OPEN && max_send_holds("a"));
    now = played - 1;
    render_pass();
    CHECK(max_send_holds("a") && max_m.view == MAX_VIEW_AGENT);
    CHECK(max_ui_next_wake_ms(now) <= 1);   // the render task wakes for the letter's last step
    now = played;
    render_pass();
    CHECK(!max_send_holds("a") && max_m.view == MAX_VIEW_OVERVIEW && a->state == MAX_WORKING && a->sent);
    CHECK(max_row_moving(now) && max_row_moving(now + MAX_PANE_MS - 1));   // the pane shrinks back into its cell
    for (int i = 0; i < 100 && max_row_moving(now); i++) {   // the row carried along, frame by frame
        now += 20;
        render_pass();
    }
    CHECK(!max_row_moving(now) && now - played <= 3 * MAX_ROW_MS && max_m.view == MAX_VIEW_OVERVIEW);
    CHECK(!strcmp(max_summary(a), "Starting\xe2\x80\xa6") && LOCK_DEPTH == 0);
    pro_app_turn("a", "started", "Reading the logs", 0);
    CHECK(!a->sent && a->state == MAX_WORKING && max_m.view == MAX_VIEW_OVERVIEW);
    CHECK(max_pet_scene(a, false) == POD_SCENE_WORK && LOCK_DEPTH == 0);
    // An error: the page lets the send go, and says why.
    fresh();
    tap_cell_and_wait("b");
    agent_drawn();
    tap_page();
    CHECK(max_send_holds("b"));
    pro_app_voice_result(PRO_VOICE_ERROR, "Didn't catch that");
    CHECK(!max_send_holds("b") && max_find("b")->state == MAX_IDLE && !strcmp(max_m.notice, "Didn't catch that"));
    CHECK(max_m.view == MAX_VIEW_OVERVIEW && max_pet_scene(max_find("b"), true) != POD_SCENE_SEND);
    render_pass();
    CHECK(max_row_moving(now) && max_notice_shown(now));   // shrinking back, the words why on the glass
    // A tap before the recorder started: nothing went, so no SEND scene, and the bar says so.
    fresh();
    tap_cell_and_wait("c");
    agent_drawn();
    V_PENDING = true;
    tap_page();
    CHECK(!V_OPEN && max_m.talk == MAX_TALK_IDLE && !strcmp(max_m.notice, "Not sent") && !max_send_holds("c"));
    CHECK(max_find("c")->state == MAX_IDLE && max_m.view == MAX_VIEW_OVERVIEW && LOCK_DEPTH == 0);
}

// Nothing heard in MAX_HEAR_MS: the mic closes, nothing is sent, and the agent page stays (and says so) to be tapped
// again.
static void test_the_mic_closes_when_nothing_is_heard(void)
{
    fresh();
    tap_cell_and_wait("a");
    LEVEL = 1;   // a room's hum
    now += MAX_HEAR_MS - 1;
    render_pass();
    CHECK(V_OPEN && max_m.talk == MAX_TALK_RECORDING);
    now += 1;
    render_pass();
    CHECK(!V_OPEN && !V_WAITING && max_m.talk == MAX_TALK_IDLE);
    CHECK(max_m.talk_closed && max_m.view == MAX_VIEW_AGENT);
    // Its panel opens the mic again.
    agent_drawn();
    V_BEGINS = 0;
    tap_page();
    CHECK(V_BEGINS == 1 && V_OPEN && !strcmp(V_AGENT, "a") && max_m.talk == MAX_TALK_RECORDING);
}

// X drops the recording and closes the agent; its cell opens the mic again, and the panel sends it.
static void test_the_body_talks_and_x_cancels(void)
{
    fresh();
    tap_cell_and_wait("a");
    agent_drawn();
    tap_on(find_hit(MAX_HIT_AGENT_X, 0));
    CHECK(!V_OPEN && max_m.talk == MAX_TALK_IDLE && max_m.view == MAX_VIEW_OVERVIEW);
    overview_drawn();
    V_BEGINS = 0;
    tap_cell_and_wait("a");
    CHECK(V_BEGINS == 1 && V_OPEN && !strcmp(V_AGENT, "a") && max_m.talk == MAX_TALK_RECORDING);
    agent_drawn();
    tap_page();
    CHECK(V_WAITING && max_m.talk == MAX_TALK_SENDING && max_m.view == MAX_VIEW_AGENT && max_send_holds("a"));
    pro_app_voice_result(PRO_VOICE_ERROR, "Nobody heard that");
    CHECK(!V_OPEN && max_m.talk == MAX_TALK_IDLE && !strcmp(max_m.notice, "Nobody heard that"));
    CHECK(!max_send_holds("a") && max_m.view == MAX_VIEW_OVERVIEW);
}

// The wall clock: read each tick, known once it is past 2024 (a board that never synced reads 1970).
static void test_the_wall_clock(void)
{
    fresh();
    setenv("TZ", "UTC0", 1);
    tzset();
    WALL = 0;
    render_pass();
    CHECK(!max_m.wall_known);
    WALL = 1795006800;   // Wednesday 18 November 2026, 13:00 UTC
    render_pass();
    CHECK(max_m.wall_known && max_m.wall_hour == 13 && max_m.wall_min == 0 && max_m.wall_wday == 3);
    CHECK(max_m.wall_mday == 18 && max_m.wall_mon == 10);
    WALL += 61;
    render_pass();
    CHECK(max_m.wall_min == 1);
    WALL = 0;
    render_pass();
    CHECK(!max_m.wall_known);
}

// Apps: a card picks its app on the computer, after the lock; the bar goes back to Overview.
static void test_an_app_card_picks_it(void)
{
    fresh();
    const pro_app_row_t apps[] = {{"orca", "Orca", 6, 0}, {"vscode", "VS Code", 2, 0}};
    pro_app_apps("orca", apps, 2);
    tap_on(plant(MAX_HIT_APPS, 0));
    CHECK(max_m.view == MAX_VIEW_APPS);
    drawn_page(MAX_VIEW_APPS);
    PICKED[0] = 0;
    tap_on(plant(MAX_HIT_APP, 1));
    CHECK(!strcmp(PICKED, "vscode") && max_m.view == MAX_VIEW_OVERVIEW);
    // The daemon turns to it: the person's own pick, so no "Following"; the computer turning it back is followed.
    pro_app_toast(NULL);
    pro_app_apps("vscode", apps, 2);
    CHECK(!max_notice_shown(now) && LOCK_DEPTH == 0);
    pro_app_apps("orca", apps, 2);
    CHECK(!strcmp(max_m.notice, "Following Orca on your Mac"));
}

// Attention outside its buttons brings the agent up on the computer, after the lock, and says where.
static void test_away_brings_the_agent_up(void)
{
    fresh();
    const pro_app_row_t apps[] = {{"orca", "Orca", 6, 1}};
    pro_app_apps("orca", apps, 1);
    pro_app_turn("c", "started", "", 0);
    pro_app_turn("c", "error", "boom", 0);
    CHECK(max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "c") && max_m.attn == MAX_ATTN_FAIL);
    attention_drawn(0);
    OPENS = 0;
    tap_page();
    CHECK(OPENS == 1 && !strcmp(OPENED, "c") && !strcmp(max_m.notice, "c is up in Orca"));
    CHECK(max_m.view == MAX_VIEW_OVERVIEW);
}

// An accepted update offer holds voice off: a cell still opens its agent, but the mic says why it stays closed.
static void test_update_gate_holds_talk(void)
{
    fresh();
    CHECK(pro_app_begin_update_gate());
    OPENS = V_BEGINS = 0;
    tap_cell_and_wait("a");
    CHECK(OPENS == 1 && V_BEGINS == 0 && !V_OPEN && max_m.talk == MAX_TALK_IDLE);
    CHECK(!strcmp(max_m.notice, "Updating") && max_m.view == MAX_VIEW_AGENT);
    pro_app_end_update_gate();
    agent_drawn();
    tap_page();
    CHECK(V_BEGINS == 1 && V_OPEN);
    agent_drawn();
    tap_page();
    pro_app_voice_result(PRO_VOICE_OK, "a");
    CHECK(!V_OPEN);
}

// The update screen from the device's calls: the percent as it is written, restarting into the version (the Pro's
// "Restarting into"), and a failure that brings the pages back.
static void test_update_screen_follows_the_device(void)
{
    fresh();
    fw_update_ui_begin("0.9.0", "0.9.1");
    CHECK(max_m.update_pct == 0 && !strcmp(max_m.update_to, "0.9.1") && !max_m.update_restarting);
    fw_update_ui_pct(62);
    CHECK(max_m.update_pct == 62 && !max_m.update_restarting);
    fw_update_ui_restarting("0.9.1");
    CHECK(max_m.update_pct == 100 && max_m.update_restarting && !strcmp(max_m.update_to, "0.9.1"));
    fw_update_ui_failed();
    CHECK(max_m.update_pct == -1 && !max_m.update_restarting);
}

// TEMP (the owner's call of 23 Nov, to try the update screen): Inbox's Try update plays an update on the glass as the
// installer drives it, no image written: the percent up to 100, the check, restarting, then Overview saying "Updated
// to". One at a time, none while a real one is written, and a real offer is refused while it plays.
static int TRY_PCT, TRY_STEPS, TRY_AT_100;
static bool TRY_BACK, TRY_RESTARTED, TRY_LIT;
static void try_step(void)   // at each of the task's waits
{
    CHECK(LOCK_DEPTH == 0);
    TRY_STEPS++;
    TRY_LIT &= max_m.update_pct >= 0 && !pro_app_asleep();
    pro_app_sleep();   // refused: the glass stays lit while the update is up
    if (max_m.update_restarting) {
        TRY_RESTARTED = true;
        TRY_BACK |= max_m.update_pct != 100;
    } else {
        TRY_BACK |= TRY_RESTARTED || max_m.update_pct < TRY_PCT;
        TRY_AT_100 += max_m.update_pct == 100;
    }
    TRY_PCT = max_m.update_pct;
}
static void play_try_update(void)
{
    const TaskFunction_t fn = TRY_FN;
    CHECK(fn != NULL);
    TRY_FN = NULL;
    TRY_PCT = -1, TRY_STEPS = TRY_AT_100 = 0, TRY_BACK = TRY_RESTARTED = false, TRY_LIT = true;
    IN_TRY = true;
    if (!setjmp(TRY_END)) fn(NULL);
    IN_TRY = false;
}
static void test_try_update_plays_one(void)
{
    fresh();
    tap_on(find_hit(MAX_HIT_BELL, 0));
    render_pass();
    drawn_page(MAX_VIEW_INBOX);
    const max_hit_t *try_update = plant(MAX_HIT_TRY_UPDATE, 0);
    TRY_TASKS = 0;
    tap_on(try_update);
    CHECK(TRY_TASKS == 1 && max_m.view == MAX_VIEW_OVERVIEW && max_m.update_pct == -1);
    // A second tap while it plays starts none, and a real offer waits for it.
    max_show(MAX_VIEW_INBOX);
    drawn_page(MAX_VIEW_INBOX);
    try_update = plant(MAX_HIT_TRY_UPDATE, 0);
    tap_on(try_update);
    CHECK(TRY_TASKS == 1);
    CHECK(!pro_app_begin_update_gate());
    const uint32_t from = now;
    play_try_update();
    // 0..99 a step each, the check at 100, then restarting: never back, the glass lit throughout.
    CHECK(TRY_STEPS == 102 && TRY_AT_100 == 1 && TRY_RESTARTED && !TRY_BACK && TRY_LIT);
    CHECK(now - from == 100 * 150 + 2000 + 3000);   // 20 s in all
    CHECK(max_m.update_pct == -1 && !max_m.update_restarting && max_m.view == MAX_VIEW_OVERVIEW);
    CHECK(!strcmp(max_m.notice, "Updated to 0.6.1"));
    // Done: a real offer goes through again, and so does another try; none while a real one is written.
    CHECK(pro_app_begin_update_gate());
    pro_app_end_update_gate();
    max_show(MAX_VIEW_INBOX);
    drawn_page(MAX_VIEW_INBOX);
    try_update = plant(MAX_HIT_TRY_UPDATE, 0);
    fw_update_ui_begin("0.9.0", "0.9.1");
    tap_on(try_update);
    CHECK(TRY_TASKS == 1);
    fw_update_ui_failed();
    max_show(MAX_VIEW_INBOX);
    drawn_page(MAX_VIEW_INBOX);
    try_update = plant(MAX_HIT_TRY_UPDATE, 0);
    tap_on(try_update);
    CHECK(TRY_TASKS == 2);
    play_try_update();
    CHECK(max_m.update_pct == -1 && !strcmp(max_m.notice, "Updated to 0.6.1"));
}

// A sleeping screen takes no contact: the caller swallows it.
static void test_asleep_refuses_the_finger(void)
{
    fresh();
    const max_box_t *b = cell_of("a");
    pro_app_sleep();
    CHECK(!pro_app_touch(true, b->x + 5, b->y + 5));
    CHECK(LOCK_DEPTH == 0);
    pro_app_wake();
    CHECK(pro_app_touch(true, b->x + 5, b->y + 5));
    pro_app_touch_cancel();
}

// A question chimes once: sent again after the cable came back it is the same one; a new one chimes again.
static void test_question_chimes_once(void)
{
    fresh();
    now += 60000;   // past the last chime's coalescing window
    BEEPS = 0;
    pro_app_ask("a", NULL, NULL, "r1", "Proceed?", NULL, 0, false, false);
    CHECK(BEEPS == 1);
    now += 60000;
    fresh();
    pro_app_ask("a", NULL, NULL, "r1", "Proceed?", NULL, 0, false, false);
    CHECK(BEEPS == 1);
    pro_app_question_close("a");
    now += 60000;
    pro_app_ask("a", NULL, NULL, "r2", "And this?", NULL, 0, false, false);
    CHECK(BEEPS == 2 && CHIMES[MAX_CHIME_ASK] == 2);
}

static void reset_chimes(void)
{
    now += 60000;   // past every sound's coalescing window
    BEEPS = 0;
    memset(CHIMES, 0, sizeof CHIMES);
}

// Each alert its sound (V3's): a question rings MAX_CHIME_ASK, a failure MAX_CHIME_FAILED, a loud finished turn
// MAX_CHIME_DONE. A summary of the list or silent tier, one restored on connect, and a failure's own summary are not
// news. Each sound once per 30 s, so a soft done never holds back a question's chime.
static void test_each_alert_its_chime(void)
{
    fresh();
    // Every agent this test names is on the ring: fresh() seats only MAX_CELLS + 1 (four with App Detail's three cells),
    // and a summary of an agent off the ring is nobody's news.
    static pro_agent_row_t rows[11];   // static: the 1 KB frame limit of the feeds' task counts the inlined tests too
    for (int i = 0; i < 11; i++) rows[i] = (pro_agent_row_t){IDS[i], IDS[i], "claude", "m1", "MacBook Pro", NULL, NULL};
    pro_app_agents(rows, 11);
    reset_chimes();
    pro_app_ask("a", NULL, NULL, "r1", "Proceed?", NULL, 0, false, false);
    CHECK(BEEPS == 1 && CHIMES[MAX_CHIME_ASK] == 1);
    pro_app_turn("b", "started", "", 0);
    pro_app_turn("b", "error", "boom", 0);
    CHECK(BEEPS == 2 && CHIMES[MAX_CHIME_FAILED] == 1);
    pro_app_summary("b", NULL, NULL, "Could not reach the API", NULL, NULL, false, POD_TIER_ALERT);   // its words
    pro_app_turn("c", "started", "", 0);
    pro_app_summary("c", NULL, NULL, "Listed", NULL, NULL, false, POD_TIER_LIST);
    pro_app_turn("d", "started", "", 0);
    pro_app_summary("d", NULL, NULL, "Quiet", NULL, NULL, false, POD_TIER_SILENT);
    pro_app_summary("e", NULL, NULL, "From before", NULL, NULL, true, POD_TIER_ALERT);
    CHECK(BEEPS == 2);
    pro_app_turn("f", "started", "", 0);
    pro_app_summary("f", NULL, NULL, "Fixed the flaky test", NULL, NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 3 && CHIMES[MAX_CHIME_DONE] == 1);
    // Within 30 s of its own last play a sound waits; another sound does not.
    now += 29000;
    pro_app_ask("g", NULL, NULL, "r2", "Merge?", NULL, 0, false, false);
    pro_app_turn("h", "started", "", 0);
    pro_app_turn("h", "error", "boom", 0);
    pro_app_turn("i", "started", "", 0);
    pro_app_summary("i", NULL, NULL, "Shipped", NULL, NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 3);
    now += 1000;
    pro_app_ask("j", NULL, NULL, "r3", "Push?", NULL, 0, false, false);
    CHECK(BEEPS == 4 && CHIMES[MAX_CHIME_ASK] == 2 && LOCK_DEPTH == 0);
    // Muted: no sound, the glass still wakes.
    reset_chimes();
    MUTED = true;
    pro_app_sleep();
    pro_app_ask("k", NULL, NULL, "r4", "Deploy?", NULL, 0, false, false);
    CHECK(BEEPS == 0 && !pro_app_asleep());
    MUTED = false;
}

// A `tier: "list"` question (one the bar was told before) is filed silently once the welcome lists question.tier: no
// chime, no wake, no Attention. From a daemon that did not list it the flag vouches for nothing: it rings.
static void test_listed_question_is_silent(void)
{
    fresh();
    FEATURES = CABLE_FEATURE_FORM | CABLE_FEATURE_QUESTION_REVIEW | CABLE_FEATURE_QUESTION_TIER;
    now += 60000;   // past the last chime's coalescing window
    BEEPS = 0;
    pro_app_sleep();
    pro_app_ask("a", NULL, NULL, "r1", "Proceed?", NULL, 0, false, true);
    CHECK(BEEPS == 0 && pro_app_asleep() && max_m.view == MAX_VIEW_OVERVIEW);
    CHECK(max_find("a")->state == MAX_ASKING && max_m.inbox[0].unread && LOCK_DEPTH == 0);
    FEATURES = CABLE_FEATURE_FORM | CABLE_FEATURE_QUESTION_REVIEW;
    pro_app_ask("b", NULL, NULL, "r2", "And this?", NULL, 0, false, true);
    CHECK(BEEPS == 1 && !pro_app_asleep() && max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "b"));
}

// A question of an agent off the ring (another app's, the ring showing Harness) rings once and takes the glass all the
// same, as Needs you comes first (the owner, 26 Nov): it wakes the bar, its agent a guest on the ring under the frame's
// name and app, its notice filed under them.
static void test_question_off_the_ring_rings_once(void)
{
    fresh();
    now += 60000;
    BEEPS = 0;
    pro_app_sleep();
    pro_app_ask("zz", "Zed", "orca", "r9", "Ship it?", NULL, 0, false, false);
    CHECK(BEEPS == 1 && !pro_app_asleep() && max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "zz"));
    CHECK(max_find("zz")->guest && !strcmp(max_find("zz")->host, "orca") && !strcmp(max_m.inbox[0].name, "Zed"));
    CHECK(!strcmp(max_m.inbox[0].text, "Ship it?") && max_m.inbox[0].unread && !strcmp(max_m.inbox[0].app, "Orca"));
    CHECK(LOCK_DEPTH == 0);
    now += 60000;
    pro_app_ask("zz", "Zed", "orca", "r9", "Ship it?", NULL, 0, false, false);
    CHECK(BEEPS == 1);
}

// A finished turn of an agent off the ring, the frame naming it and its app (a Max's): the alert tier chimes the done
// sound and wakes the bar, files its notice under that name and app and puts up its note; the list tier files the
// notice only; an older daemon's frame (no name, no app) is nobody's news, as before. A tap on the note: agent.open
// after the lock, its guest's page, and its mic from the render task's tick MAX_TALK_DELAY_MS later; the send
// settled, the guest goes.
static void test_summary_off_the_ring(void)
{
    fresh();
    reset_chimes();
    const int filed = max_m.inbox_count;
    pro_app_sleep();
    pro_app_summary("web", NULL, NULL, "Shipped", NULL, NULL, false, POD_TIER_ALERT);
    CHECK(BEEPS == 0 && pro_app_asleep() && max_m.inbox_count == filed && max_m.done_id[0] == 0);
    pro_app_summary("web", "landing-web", "orca", "The pricing page is live.", "Recap", "Full", false, POD_TIER_ALERT);
    CHECK(BEEPS == 1 && CHIMES[MAX_CHIME_DONE] == 1 && !pro_app_asleep() && LOCK_DEPTH == 0);
    CHECK(!max_find("web") && !strcmp(max_m.done_id, "web") && max_done_shown(now));
    CHECK(!strcmp(max_m.inbox[0].id, "web") && !strcmp(max_m.inbox[0].name, "landing-web"));
    CHECK(!strcmp(max_m.inbox[0].app, "Orca") && max_m.inbox[0].kind == MAX_ATTN_DONE && max_m.inbox[0].unread);
    pro_app_summary("api", "api-fix", "orca", "Tests pass.", NULL, NULL, false, POD_TIER_LIST);
    CHECK(BEEPS == 1 && !strcmp(max_m.inbox[0].id, "api") && !strcmp(max_m.done_id, "web"));
    // The note's tap.
    render_pass();
    OPENS = V_BEGINS = 0;
    tap_on(find_hit(MAX_HIT_DONE_NOTE, 0));
    CHECK(OPENS == 1 && !strcmp(OPENED, "web") && V_BEGINS == 0 && max_m.view == MAX_VIEW_AGENT);
    CHECK(!strcmp(max_ui_selected(), "web") && max_find("web")->guest && max_find("web")->state == MAX_DONE);
    now += MAX_TALK_DELAY_MS;
    render_pass();
    CHECK(V_BEGINS == 1 && !strcmp(V_AGENT, "web") && max_m.talk == MAX_TALK_RECORDING && max_find("web"));
    agent_drawn();
    LEVEL = 3;
    render_pass();
    tap_page();
    CHECK(V_WAITING && !strcmp(max_m.notice, "Sent to landing-web") && max_send_holds("web"));
    pro_app_voice_result(PRO_VOICE_OK, "web");
    render_pass();
    CHECK(!max_find("web") && max_m.view == MAX_VIEW_OVERVIEW && LOCK_DEPTH == 0);
}

// Answered in its app first (the person answered Claude in Orca): the daemon closes the question and sends its toast.
// Attention goes, the guest with it, the row is back, and the toast is the notice line for MAX_NOTICE_MS (3 s).
static void test_answered_elsewhere(void)
{
    fresh();
    pro_app_ask("api", "api-fix", "orca", "q1", "Postgres or SQLite?", NULL, 0, false, false);
    CHECK(max_m.view == MAX_VIEW_ATTENTION && !strcmp(max_m.attn_id, "api") && max_find("api")->guest);
    pro_app_question_close("api");
    pro_app_toast("api-fix was answered in Orca");
    render_pass();
    CHECK(max_m.view == MAX_VIEW_OVERVIEW && !max_find("api") && LOCK_DEPTH == 0);
    CHECK(!strcmp(max_m.notice, "api-fix was answered in Orca") && max_notice_shown(now));
    CHECK(max_m.notice_until == now + MAX_NOTICE_MS && MAX_NOTICE_MS == 3000 && !max_notice_shown(now + 3000));
}

// notif.replace: a question row makes its ring agent ask, silently (the daemon sends no `question` for it); news rows
// file nothing.
static void test_drawer_rows(void)
{
    fresh();
    now += 60000;
    BEEPS = 0;
    max_m.inbox_count = 0;   // the earlier tests' notices can fill Inbox to MAX_INBOX, where one more replaces the oldest
    const int inbox = max_m.inbox_count;
    const pro_notif_row_t rows[] = {{"c", "c", "Keep the dark gradient?", "", true}, {"d", "d", "Done.", "t1", false}};
    pro_app_notif_replace(rows, 2);
    CHECK(max_find("c")->state == MAX_ASKING && !strcmp(max_find("c")->question, "Keep the dark gradient?"));
    CHECK(BEEPS == 0 && max_m.view == MAX_VIEW_OVERVIEW && max_m.inbox_count == inbox + 1 && LOCK_DEPTH == 0);
    CHECK(max_find("d")->state != MAX_DONE);
}

// ---- answering and New Harness ----

static const pro_ask_item_t DB = {"db", "Which database?", {"Dev", "Staging"}, 2, false, true};

// The reviewed path end to end on Attention: the read goes out after the lock (with the next contact's take, as with
// the clock's), the option's answer under the read's token, and the receipt's "Sent".
static void test_reviewed_answer_is_sent_after_the_lock(void)
{
    fresh();
    FEATURES = CABLE_FEATURE_FORM | CABLE_FEATURE_QUESTION_REVIEW;
    SENDS = OPENS = 0;
    pro_app_ask("a", NULL, NULL, "toolu_1", DB.q, &DB, 1, false, false);
    CHECK(SENDS == 0 && max_m.view == MAX_VIEW_ATTENTION);   // nothing goes from the cable_link task's callback
    drawn_page(MAX_VIEW_ATTENTION);
    contact(HT_WIDTH - 2, HT_HEIGHT - 2, 0, 0);   // where nothing is drawn
    // Reads are numbered across the run (earlier tests' questions were read too): the card names this one's.
    char fetch[16], want[64];
    snprintf(fetch, sizeof fetch, "%s", max_ask_of("a")->fetch);
    snprintf(want, sizeof want, "question.read a %s", fetch);
    CHECK(SENDS == 1 && WAITED && !strcmp(last_sent(), want));
    pro_app_question_state("a", fetch, true, "toolu_1", "tok", false, NULL, &DB, 1);
    attention_drawn(2);
    tap_on(find_hit(MAX_HIT_OPTION, 1));
    snprintf(want, sizeof want, "answer.reviewed a tok %s 1:2", fetch);
    CHECK(SENDS == 2 && WAITED && !strcmp(last_sent(), want));
    CHECK(OPENS == 0 && max_m.view == MAX_VIEW_OVERVIEW);   // a button is not the page around it
    pro_app_answer_receipt("a", fetch, "tok", true, false, NULL);
    CHECK(!strcmp(max_m.notice, "Sent") && max_find("a")->state == MAX_WORKING);
    // The daemon refuses it: its words.
    pro_app_ask("a", NULL, NULL, "toolu_2", DB.q, &DB, 1, true, false);
    drawn_page(MAX_VIEW_ATTENTION);
    contact(HT_WIDTH - 2, HT_HEIGHT - 2, 0, 0);   // where nothing is drawn
    snprintf(fetch, sizeof fetch, "%s", max_ask_of("a")->fetch);
    pro_app_question_state("a", fetch, true, "toolu_2", "tok2", false, NULL, &DB, 1);
    attention_drawn(2);
    tap_on(find_hit(MAX_HIT_OPTION, 0));
    pro_app_answer_receipt("a", fetch, "tok2", false, false, "Permission prompts cannot be answered from here.");
    CHECK(!strcmp(max_m.notice, "Permission prompts cannot be answered from here."));
    CHECK(LOCK_DEPTH == 0);
}

// Without question.review the answer goes plain, its words echoed; a port with no room says so and keeps the card.
static void test_plain_answer_and_a_full_port(void)
{
    fresh();
    FEATURES = CABLE_FEATURE_FORM;
    SENDS = 0;
    pro_app_ask("a", NULL, NULL, "toolu_1", DB.q, &DB, 1, false, false);
    attention_drawn(2);
    PORT_FULL = true;
    tap_on(find_hit(MAX_HIT_OPTION, 0));
    PORT_FULL = false;
    CHECK(SENDS == 0 && !strcmp(max_m.notice, "Not sent") && max_ask_of("a")->phase == MAX_ASK_READY);
    attention_drawn(2);
    tap_on(find_hit(MAX_HIT_OPTION, 0));
    CHECK(SENDS == 1 && !strcmp(last_sent(), "answer a toolu_1 1 db=Dev") && !strcmp(max_m.notice, "Sent"));
    FEATURES = CABLE_FEATURE_FORM | CABLE_FEATURE_QUESTION_REVIEW;
}

// New Harness: the open after the lock under a fresh name, a spoken name for the field (sent by a tap), the reply
// ending the recording, Close; a recording for an agent names no form.
static void test_new_harness(void)
{
    fresh();
    max_ui_offers(true);   // as the render task's tick reads the welcome
    const pro_app_row_t apps[] = {{"orca", "Orca", 6, 0}};
    pro_app_apps("orca", apps, 1);
    tap_on(plant(MAX_HIT_APPS, 0));
    drawn_page(MAX_VIEW_APPS);
    SENDS = 0;
    tap_on(plant(MAX_HIT_NEW, 0));
    CHECK(SENDS == 1 && WAITED && max_form_open());
    char form_id[MAX_FORM_ID_BYTES], request[MAX_FETCH_BYTES];
    CHECK(sscanf(last_sent(), "form %48s %15s open 0 0", form_id, request) == 2);
    CHECK(!strncmp(form_id, "form-00c0ffee-", 14) && !strcmp(request, "form-1") && !strcmp(form_id, max_m.form.id));
    const pro_form_page_t page = {.title = "Project", .label = "harness-max-firmware", .detail = "", .previous = "",
                                  .next = "website", .error = "", .status = "", .action = "choose", .query = "",
                                  .revision = 7, .position = 1, .total = 5, .active = true, .enabled = true,
                                  .can_query = true};
    pro_app_form_state("form-1", form_id, true, &page);
    max_m.form_revision = 7;   // the page drawn
    drawn_page(MAX_VIEW_APPS);
    const max_hit_t *say = plant(MAX_HIT_FORM_SAY, 0), *close = plant(MAX_HIT_FORM_CLOSE, 0);
    // Say: the recording names the form, not an agent; a tap sends it.
    V_BEGINS = 0;
    tap_on(say);
    CHECK(V_BEGINS == 1 && V_OPEN && !strcmp(V_AGENT, "") && !strcmp(VOICE_FORM, form_id) && VOICE_REVISION == 7);
    CHECK(max_m.talk == MAX_TALK_RECORDING);
    tap_on(say);
    CHECK(V_WAITING && max_form_open());
    pro_form_page_t found = page;
    found.revision = 8;
    found.label = "website";
    pro_app_voice_form(form_id, true, &found);
    CHECK(!V_OPEN && max_m.talk == MAX_TALK_IDLE && !strcmp(max_m.form.page.label, "website"));
    // Close goes out, and the form leaves the bar.
    tap_on(close);
    CHECK(!max_form_open() && strstr(last_sent(), " close 8 0"));
    // Talk for an agent clears the form's name from the next recording.
    max_show(MAX_VIEW_OVERVIEW);
    overview_drawn();
    tap_cell_and_wait("a");
    CHECK(V_OPEN && !strcmp(V_AGENT, "a") && VOICE_FORM[0] == 0);
    agent_drawn();
    tap_page();
    pro_app_voice_result(PRO_VOICE_OK, "a");
    CHECK(LOCK_DEPTH == 0);
}

// A frame that pushed pixels is shown once, right after it is painted: a double-buffered output (the Orange Pi's)
// flips to it then. A frame that pushed nothing (the scene did not change) shows nothing.
static void test_a_painted_frame_is_shown(void)
{
    fresh();
    PUSHED_PX = 1920 * 24;
    PRESENTS = SHOWS = 0;
    pro_app_toast("Sent to auth-refactor");   // a change to the picture
    render_pass();
    CHECK(PRESENTS == 1 && SHOWS == 1);
    PUSHED_PX = 0;
    pro_app_toast("Sent to landing-hero");
    render_pass();
    CHECK(PRESENTS == 2 && SHOWS == 1);
    render_pass();   // nothing new: no frame at all
    CHECK(PRESENTS == 2 && SHOWS == 1 && !OWED);
}

// The daemon's toast is the notice line.
static void test_toast(void)
{
    fresh();
    pro_app_toast("Permission prompts cannot be answered from here.");
    CHECK(!strcmp(max_m.notice, "Permission prompts cannot be answered from here.") && NOTIFIES > 0);
}

int main(void)
{
    pro_app_start();
    CHECK(RENDER_FN != NULL);
    CHECK(LANG_DEFAULTS == 1);   // the bar's default language is in place before the cable starts
    test_touch_wakes_the_renderer();
    test_cell_tap_opens_and_listens();
    test_only_the_cap_sends_on_its_own();
    test_a_send_plays_send_then_working();
    test_the_mic_closes_when_nothing_is_heard();
    test_the_body_talks_and_x_cancels();
    test_the_wall_clock();
    test_an_app_card_picks_it();
    test_away_brings_the_agent_up();
    test_update_gate_holds_talk();
    test_update_screen_follows_the_device();
    test_try_update_plays_one();
    test_asleep_refuses_the_finger();
    test_question_chimes_once();
    test_each_alert_its_chime();
    test_listed_question_is_silent();
    test_question_off_the_ring_rings_once();
    test_summary_off_the_ring();
    test_answered_elsewhere();
    test_drawer_rows();
    test_reviewed_answer_is_sent_after_the_lock();
    test_plain_answer_and_a_full_port();
    test_new_harness();
    test_toast();
    test_a_painted_frame_is_shown();
    printf("test_max_app: %d checks passed\n", checks);
    return 0;
}
