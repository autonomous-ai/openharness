// Harness Max M1's app: the Pro's cable callbacks (pro_app_api.h) into the feed (max_feed.c), the render task that draws
// the screen (max_view.c) and asks for the library, the touch task (max_gesture.c), brightness and the heartbeat
// (max_beat.c). Every decision is in those pure, host-tested files; this one locks, waits, sends, presents and logs.
//
// THREADS: three tasks meet here. The cable_link task calls the pro_app_* callbacks, the render task draws, the touch
// task polls the glass. One mutex guards s_model, s_feed and s_hits, and nothing is sent, logged or waited on while it is
// held: a tap's agent.open and a library request are taken under it and sent after it is released. So the lock is never
// held across another one, and the cable_link task waits on it only for a feed or a scene, never on a send or the panel.
#include "max_app.h"

#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>

#include "app/pro_voice.h"
#include "board/board.h"
#include "cable/cable_link.h"
#include "cable/pro_cable.h"
#include "max_beat.h"
#include "max_display.h"
#include "max_feed.h"
#include "max_gesture.h"
#include "max_view.h"
#include "pro_app_api.h"
#include "pro_display.h"
#include "pro_frame.h"
#include "sys/fw_update.h"

#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

// pro_cable.c's hello falls back to the Pro's board and update offer; main/CMakeLists.txt sets the Max's for the whole
// component. A build that lost them would greet the daemon as a Pro.
#ifndef CABLE_BOARD
#error "CABLE_BOARD is not set: main/CMakeLists.txt names the Max in the hello"
#endif
_Static_assert(CABLE_HELLO_OTA == 0, "the Max's hello offers no update until M5 (main/CMakeLists.txt)");

static const char *TAG = "max";

#define RENDER_STACK 24576
#define TOUCH_STACK 6144
#define TOUCH_POLL_MS 10
#define WAIT_MAX_MS 1000u   // the render task wakes at least this often: the sweep's timers and the heartbeat run on it

// The model, the feed and the A/B scenes (the one on the glass and the next) in PSRAM: internal RAM is kept for the
// strips and the stacks.
static EXT_RAM_BSS_ATTR pod_model_t s_model;
static EXT_RAM_BSS_ATTR max_feed_t s_feed;
static EXT_RAM_BSS_ATTR ht_scene_t s_scene[2];
static max_hits_t s_hits;   // the cells of the frame on the glass: a tap opens what is drawn under it

static SemaphoreHandle_t s_lock;
static TaskHandle_t s_render;
static atomic_bool s_painted;

static uint32_t now_ms(void) { return (uint32_t)(esp_timer_get_time() / 1000); }

static void lock(void) { xSemaphoreTake(s_lock, portMAX_DELAY); }
static void unlock(void) { xSemaphoreGive(s_lock); }

// Before a feed: the lock, and the model's revision for unlock_redraw.
static uint32_t lock_feed(void)
{
    lock();
    return s_model.revision;
}

// After a feed: release the lock, then wake the render task only if the feed moved the revision, which every change it
// draws moves (the model's own, and max_feed's order and link drop). A turn.started heartbeat, an unchanged apps frame
// or a keepalive needs_on wakes nothing.
static void unlock_redraw(uint32_t revision)
{
    const bool moved = s_model.revision != revision;
    unlock();
    if (moved) xTaskNotifyGive(s_render);
}

// ---- the cable's callbacks (pro_app_api.h), on the cable_link task ---------------------------------------------

void pro_app_link(bool up, const char *machine)
{
    (void)machine;   // the Max names no computer in M1
    const uint32_t revision = lock_feed();
    max_feed_link(&s_feed, up);
    unlock_redraw(revision);
}

void pro_app_relink(void)
{
    lock();
    max_feed_relink(&s_feed);
    unlock();   // nothing drawn: only the library sweep starts over
}

void pro_app_link_hint(pod_link_hint_t hint)
{
    lock();
    max_feed_link_hint(&s_feed, hint);
    unlock();   // nothing drawn: the Max draws no hint in M1
}

void pro_app_agents(const pro_agent_row_t *rows, int n, bool machine_view, bool tab_open)
{
    const uint32_t revision = lock_feed();
    max_feed_agents(&s_feed, rows, n, machine_view, tab_open, now_ms());
    unlock_redraw(revision);
}

void pro_app_apps(const cable_app_t *rows, int n, const char *shown)
{
    const uint32_t revision = lock_feed();
    max_feed_apps(&s_feed, rows, n, shown);
    unlock_redraw(revision);
}

void pro_app_apps_switch(bool on)
{
    const uint32_t revision = lock_feed();
    max_feed_apps_switch(&s_feed, on);
    unlock_redraw(revision);
}

void pro_app_library(const pro_library_row_t *rows, int count, int offset, int total)
{
    lock();
    max_feed_library(&s_feed, rows, count, offset, total, now_ms());
    unlock();
    // Always, changed or not: the render task asks for the sweep's next page. Pages come one per request, or with a
    // status change, so this stays bounded.
    xTaskNotifyGive(s_render);
}

void pro_app_turn(const char *id, const char *kind, const char *text, int elapsed_s)
{
    const uint32_t revision = lock_feed();
    max_feed_turn(&s_feed, id, kind, text, elapsed_s, now_ms());
    unlock_redraw(revision);
}

void pro_app_turn_stats(const char *id, int tests_passed, int tests_failed, int commits, int tokens_in, int tokens_out)
{
    const uint32_t revision = lock_feed();
    max_feed_turn_stats(&s_feed, id, tests_passed, tests_failed, commits, tokens_in, tokens_out);
    unlock_redraw(revision);
}

void pro_app_summary(const char *id, const char *text, const char *recap, const char *full, bool restore, pod_tier_t tier)
{
    (void)tier;   // the beep and the toast are M3's
    const uint32_t revision = lock_feed();
    max_feed_summary(&s_feed, id, text, recap, full, restore, now_ms());
    unlock_redraw(revision);
}

void pro_app_question(const char *id, const char *request, const char *text, bool list)
{
    (void)list;   // held questions are out of scope
    const uint32_t revision = lock_feed();
    max_feed_question(&s_feed, id, request, text);
    unlock_redraw(revision);
}

void pro_app_question_close(const char *id, const char *request)
{
    const uint32_t revision = lock_feed();
    max_feed_question_close(&s_feed, id, request);
    unlock_redraw(revision);
}

void pro_app_needs_on(bool needs, bool text)
{
    const uint32_t revision = lock_feed();
    max_feed_needs_on(&s_feed, needs, text);
    unlock_redraw(revision);
}

void pro_app_needs(const ht_need_t *rows, int count, int total)
{
    const uint32_t revision = lock_feed();
    max_feed_needs(&s_feed, rows, count, total, now_ms());
    unlock_redraw(revision);
}

void pro_app_set_brightness(uint8_t level)
{
    pro_display_set_brightness(level);
    ESP_LOGI(TAG, "backlight %u", (unsigned)level);
}

// What the Max does not draw in M1 (spec section 4): M2-M4 take theirs. A focus frame follows a tap's own agent.open
// and changes nothing on the Overview.
void pro_app_swarms(const cable_swarm_t *items, int n, const cable_swarm_members_t *members, const char *selected,
                    const cable_tile_t *tiles, int tile_n)
{
    (void)items; (void)n; (void)members; (void)selected; (void)tiles; (void)tile_n;
}
void pro_app_context(const char *id, const char *machine, const char *project, const char *branch, const char *engine)
{
    (void)id; (void)machine; (void)project; (void)branch; (void)engine;
}
void pro_app_notif_replace(const pro_notif_row_t *rows, int n) { (void)rows; (void)n; }
void pro_app_notif_seen(const char *id, const char *token) { (void)id; (void)token; }
void pro_app_focus(const char *id) { (void)id; }
void pro_app_needs_text(const char *id, const char *text) { (void)id; (void)text; }
void pro_app_clarify_result(const char *id, const char *request, bool ok, const char *message)
{
    (void)id; (void)request; (void)ok; (void)message;
}
void pro_app_voice_result(int kind, const char *text) { (void)kind; (void)text; }
void pro_app_machines(const cable_machine_t *rows, int count, const char *selected)
{
    (void)rows; (void)count; (void)selected;
}

// No update screen until M5, and the hello offers no update: a stray fw.offer is refused (pro_cable.c answers fw.error).
bool pro_app_begin_update_gate(void)
{
    ESP_LOGW(TAG, "update offer refused (no update screen until M5)");
    return false;
}
void pro_app_end_update_gate(void) {}   // the refused offer held nothing

// Called once the image is confirmed (app_main); only the first boot of an update says so, as on the Pro.
void pro_app_note_update(void)
{
    char version[24];
    if (fw_was_updated(version, sizeof version)) ESP_LOGI(TAG, "update confirmed");
}

// ---- the Pro's other hooks -------------------------------------------------------------------------------------

// The hello's hw (pro_cable.c reads only the name).
static const board_t s_board = {.name = "harness-max"};
const board_t *board(void) { return &s_board; }

// No voice until M2.
bool pro_voice_open(void) { return false; }

// sys/fw_update.c's glass hooks: numbers only, never reached while the gate refuses every offer.
void fw_update_ui_begin(const char *from, const char *to)
{
    (void)from; (void)to;
    ESP_LOGI(TAG, "update ui begin");
}
void fw_update_ui_pct(int pct) { ESP_LOGI(TAG, "update ui pct %d", pct); }
void fw_update_ui_restarting(const char *to)
{
    (void)to;
    ESP_LOGI(TAG, "update ui restarting");
}
void fw_update_ui_failed(void) { ESP_LOGW(TAG, "update ui failed"); }

// ---- the render task -------------------------------------------------------------------------------------------

// Paint next over prev (NULL: the whole glass). Only a present that pushed pixels is a frame for the heartbeat.
static void present(const ht_scene_t *prev, const ht_scene_t *next, max_beat_t *beat)
{
    const int64_t started = esp_timer_get_time();
    uint32_t pushed_px = 0;
    const uint32_t raster_us = pro_frame_present(prev, next, &pushed_px);
    const uint32_t frame_us = (uint32_t)(esp_timer_get_time() - started);
    if (pushed_px) max_beat_frame(beat, raster_us, frame_us);
}

static void heartbeat(max_beat_t *beat)
{
    const cable_link_stats_t link = cable_link_stats();
    const max_vitals_t vitals = {
        .up_s = (uint32_t)(esp_timer_get_time() / 1000000),
        .heap_kb = (uint32_t)(heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / 1024),
        .heap_min_kb = (uint32_t)(heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL) / 1024),
        .psram_kb = (uint32_t)(heap_caps_get_free_size(MALLOC_CAP_SPIRAM) / 1024),
        .psram_min_kb = (uint32_t)(heap_caps_get_minimum_free_size(MALLOC_CAP_SPIRAM) / 1024),
        .touch_addr = max_display_touch_addr(),
        .session = pro_cable_connected(),
        .seq_gaps = pro_cable_seq_gaps(),
        .corrupt = link.corrupt_frames,
        .discarded = link.discarded_bytes,
        .isr_rx = link.isr_rx,
        .ring_drop = link.ring_drop,
    };
    char line[320];   // the longest line, every number at UINT32_MAX, fits (max_beat.h)
    max_beat_line(beat, &vitals, line, sizeof line);
    ESP_LOGI(TAG, "%s", line);
}

static void render_task(void *arg)
{
    (void)arg;
    // Under the task watchdog: a render task that stops turning (a blocked panel call) reboots, not a frozen glass.
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    max_beat_t beat = {0};
    int front = 0;
    bool painted = false;
    for (;;) {
        ESP_ERROR_CHECK(esp_task_wdt_reset());
        // The Pro's rule: the library is asked for only from a daemon whose welcome names it.
        const bool library = pro_cable_library_supported();
        max_screen_t screen;
        max_hits_t hits;   // the frame being built's: published once it is on the glass
        int offset = 0;
        uint32_t request = 0;
        lock();
        const uint32_t now = now_ms();
        pod_model_clock(&s_model, now);
        const bool ask = library && max_feed_library_due(&s_feed, now, &offset, &request);
        max_feed_screen(&s_feed, &screen);
        const uint32_t next = max_view(&s_scene[front ^ 1], &screen, now, &hits);
        unlock();
        if (ask) {
            const bool sent = pro_cable_request_library(offset, request);   // never waits: a lost one is asked again
            lock();
            max_feed_library_sent(&s_feed, sent, now_ms());
            unlock();
        }
        present(painted ? &s_scene[front] : NULL, &s_scene[front ^ 1], &beat);
        front ^= 1;
        // Only now: a touch-down during the present still takes what the glass shows, not the cells about to replace it.
        lock();
        s_hits = hits;
        unlock();
        if (!painted) {
            painted = true;
            atomic_store(&s_painted, true);
        }
        if (max_beat_due(&beat, now_ms())) heartbeat(&beat);
        // A tick asleep after every frame: a pending notification ends the wait below at once, so without it a steady
        // stream of feeds would keep this task from ever leaving the core to its idle task, which the watchdog watches.
        vTaskDelay(1);
        // Then until the next pet beat or clock second, counted from this pass's start so painting does not delay it,
        // or a feed's notification.
        const int32_t left = (int32_t)(now + (next < WAIT_MAX_MS ? next : WAIT_MAX_MS) - now_ms());
        ulTaskNotifyTake(pdTRUE, left > 0 ? pdMS_TO_TICKS(left) : 0);
    }
}

// ---- the touch task --------------------------------------------------------------------------------------------

// The touch-down: the agent drawn under the finger then ("" for none). The render task republishes the hits within
// milliseconds of a feed, so a lookup at the lift could open an agent that moved into the cell during the tap.
static void hit_at(int x, int y, char id[ID_MAX])
{
    lock();
    const char *agent = max_view_hit(&s_hits, x, y);
    snprintf(id, ID_MAX, "%s", agent ? agent : "");
    unlock();
}

// A tap: the agent taken at its touch-down is opened on the computer. No id goes in the log; an open the daemon refuses
// is in the daemon's (cable: agent.open → failed).
static void open_agent(const char *id)
{
    if (!id[0]) return;
    if (!pro_cable_send_open(id, NULL, false)) {
        ESP_LOGW(TAG, "open not sent (link busy)");
        return;
    }
    ESP_LOGI(TAG, "open sent");
    // Once, after the first tap has gone out, so the touch task's send is counted: the bytes each stack has never used
    // (ESP-IDF counts stacks in bytes), to size TOUCH_STACK and RENDER_STACK from.
    static bool stack_logged;   // the touch task's alone
    if (!stack_logged) {
        stack_logged = true;
        ESP_LOGI(TAG, "stack touch=%u render=%u", (unsigned)uxTaskGetStackHighWaterMark(NULL),
                 (unsigned)uxTaskGetStackHighWaterMark(s_render));
    }
}

static void turn_page(int delta)
{
    lock();
    const bool moved = max_feed_turn_page(&s_feed, delta);
    const int page = s_feed.page + 1, pages = max_feed_pages(&s_feed);
    unlock();
    if (!moved) return;
    ESP_LOGI(TAG, "page %d/%d", page, pages);
    xTaskNotifyGive(s_render);
}

static void touch_task(void *arg)
{
    (void)arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    max_gesture_state_t contact = {0};
    char touched[ID_MAX] = "";   // the agent under this contact's touch-down: every TAP follows its contact's DOWN
    for (;;) {
        ESP_ERROR_CHECK(esp_task_wdt_reset());
        int x = 0, y = 0, tx = 0, ty = 0;
        const pro_touch_sample_t sample = pro_touch_poll(&x, &y);
        switch (max_gesture_feed(&contact, sample, x, y, &tx, &ty)) {
        case MAX_GESTURE_DOWN: hit_at(tx, ty, touched); break;
        case MAX_GESTURE_TAP: open_agent(touched); break;
        case MAX_GESTURE_NEXT: turn_page(+1); break;
        case MAX_GESTURE_PREV: turn_page(-1); break;
        case MAX_GESTURE_NONE: break;
        }
        vTaskDelay(pdMS_TO_TICKS(TOUCH_POLL_MS));
    }
}

// ---- start -----------------------------------------------------------------------------------------------------

void max_app_start(void)
{
    s_lock = xSemaphoreCreateMutex();
    if (!s_lock) {
        ESP_LOGE(TAG, "app lock not created");
        abort();
    }
    max_feed_init(&s_feed, &s_model);
    if (xTaskCreatePinnedToCore(render_task, "max_render", RENDER_STACK, NULL, 5, &s_render, 1) != pdPASS) {
        ESP_LOGE(TAG, "render task not started (stack %d B)", RENDER_STACK);
        abort();
    }
    if (xTaskCreatePinnedToCore(touch_task, "max_touch", TOUCH_STACK, NULL, 4, NULL, 0) != pdPASS) {
        ESP_LOGE(TAG, "touch task not started (stack %d B)", TOUCH_STACK);
        abort();
    }
}

bool max_app_wait_first_frame(uint32_t timeout_ms)
{
    for (uint32_t waited = 0; !atomic_load(&s_painted); waited += 20) {
        if (waited >= timeout_ms) return false;
        vTaskDelay(pdMS_TO_TICKS(20));
    }
    return true;
}
