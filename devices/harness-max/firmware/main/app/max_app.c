// Harness Max's app: the Pro's cable callbacks (pro_app_api.h) into the feed (max_feed.c, which runs the Pro's Needs
// you card, pod_card.c), the render task that draws the screen (max_view.c), takes the card and asks for the library
// and the cards' whole texts, the touch task (max_gesture.c), Talk and a card's Reply over the Pro's voice (max_talk.c
// over app/pro_voice.h), the chime, brightness and the heartbeat (max_beat.c). Every decision is in those pure,
// host-tested files; this one locks, waits, sends, presents, chimes and logs.
//
// THREADS: four tasks meet here. The cable_link task calls the pro_app_* callbacks, the render task draws, the touch
// task polls the glass, and the app_main task, once an update is confirmed, calls pro_app_note_update, which takes the
// lock and wakes the render task. One mutex guards s_model, s_feed (and the max_talk_t and pod_card_t inside it) and
// s_hits, and nothing is sent, logged, chimed or waited on while it is held: a tap's agent.open, a Clarify, a
// needs.text ask, a library request and a chime are taken under it and sent or played after it is released. So the
// lock is never held across another one, and the cable_link task waits on it only for a feed or a scene, never on a
// send or the panel.
//
// VOICE: no pro_voice_* call is made under the lock (app/pro_voice.h: one may call pro_app_notice, which takes it, or
// send on the cable), save five atomic readers: pro_voice_open, _waiting and _start_pending, pro_rec_heard and
// pro_rec_envelope, read under it as the Pro's pro_app_tick reads them under its own. Talk's rules, a card's Reply's
// with them (max_feed_reply, max_feed_talk_*), run under the lock and name the voice call to make (max_talk_do_t),
// made once it is released, in test_max_talk_voice.c's order.
#include "max_app.h"

#include <inttypes.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>

#include "app/pro_app.h"
#include "app/pro_voice.h"
#include "audio/audio_capture.h"   // audio_beep (max_audio.c)
#include "audio/pro_recorder.h"
#include "board/board.h"
#include "board/power.h"
#include "cable/cable_link.h"
#include "cable/pro_cable.h"
#include "display/touch_health.h"
#include "max_beat.h"
#include "max_display.h"
#include "max_feed.h"
#include "max_gesture.h"
#include "max_talk.h"
#include "max_view.h"
#include "pro_app_api.h"
#include "pro_display.h"
#include "pro_frame.h"
#include "sys/fw_update.h"
#include "sys/ram_telemetry.h"
#include "task_stacks.h"

#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_random.h"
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
_Static_assert(CABLE_HELLO_OTA == 1,
               "the Max's hello offers updates (main/CMakeLists.txt): without it no image reaches it over the cable");

static const char *TAG = "max";

#define RENDER_STACK 24576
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
    if (!up) pro_voice_link_lost();   // the cable is dead: the recording ends and nothing is sent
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
    // The tier files the bell's entry; a finished turn still gets no chime and no toast on the Max (frame 08).
    const uint32_t revision = lock_feed();
    max_feed_summary(&s_feed, id, text, recap, full, restore, tier, now_ms());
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
    max_feed_needs_on(&s_feed, needs, text, pro_cable_needs_ignore_supported());
    unlock_redraw(revision);
}

// A row that rings chimes as the Pro's alert_locked: once per POD_BEEP_COALESCE_MS, a muted ring counting as one, and
// never while an update holds voice off (its gate's hold, from the offer to the end of its screen, as the Pro's
// s_updating) or while this boot runs a new image not confirmed yet (the Pro's leave(), #4851). Sound off is read from
// NVS only for a ring that is due, after the lock, as the Pro's leave() (pro_app.c): not on every needs frame.
void pro_app_needs(const ht_need_t *rows, int count)
{
    const uint32_t revision = lock_feed();
    const uint32_t now = now_ms();
    const bool rang = max_feed_needs(&s_feed, rows, count, now);
    const bool due = max_feed_chime(&s_feed, rang, s_feed.update.held, fw_update_unconfirmed(), now);
    unlock_redraw(revision);
    if (due && !pro_settings_muted()) audio_beep();
}

// A card's whole text (needs.text), asked by the render task; the card draws it now.
void pro_app_needs_text(const char *id, const char *text)
{
    const uint32_t revision = lock_feed();
    max_feed_needs_text(&s_feed, id, text);
    unlock_redraw(revision);
}

// clarify.result: ok shows the agent's page under the closed card; not ok, the daemon's words on the card's line.
void pro_app_clarify_result(const char *id, const char *request, bool ok, const char *message)
{
    const uint32_t revision = lock_feed();
    max_feed_clarify_result(&s_feed, id, request, ok, message, now_ms());
    unlock_redraw(revision);
}

// The pet's asks (#5643) are the Pro's: the Max draws no pet to hold, sends no `ask`, and has no answer to show.
void pro_app_asks_on(bool on) { (void)on; }
void pro_app_ask_done(const char *agent, const char *ask, bool ok)
{
    (void)agent;
    (void)ask;
    (void)ok;
}

void pro_app_set_brightness(uint8_t level)
{
    pro_display_set_brightness(level);
    ESP_LOGI(TAG, "backlight %u", (unsigned)level);
}

// Tim's tabs, kept for the tab picker (#5922). A frame that changes who is in a tab moves the model's revision, which
// wakes the render task to ask the library for them.
void pro_app_swarms(const cable_swarm_t *items, int n, const cable_swarm_members_t *members, const char *selected,
                    const cable_tile_t *tiles, int tile_n)
{
    const uint32_t revision = lock_feed();
    max_feed_swarms(&s_feed, items, n, members, selected, tiles, tile_n);
    unlock_redraw(revision);
}

// What the Max does not draw in M1 (spec section 4): M2-M4 take theirs. A focus frame follows a tap's own agent.open
// and changes nothing on the Overview.
void pro_app_context(const char *id, const char *machine, const char *project, const char *branch, const char *engine)
{
    (void)id; (void)machine; (void)project; (void)branch; (void)engine;
}
void pro_app_notif_replace(const pro_notif_row_t *rows, int n) { (void)rows; (void)n; }
void pro_app_notif_seen(const char *id, const char *token) { (void)id; (void)token; }
// The pane focused on the computer (#5959): its agent's page, as the Pro follows it. Nothing goes back, and no id to the
// log.
void pro_app_focus(const char *id)
{
    lock();
    const bool moved = max_feed_focus(&s_feed, id, now_ms());
    unlock();
    if (!moved) return;
    xTaskNotifyGive(s_render);
    ESP_LOGI(TAG, "focus followed");
}
// The shared hello asks for the clock, which the Pro's Pets reads for its holiday look; the Max shows no date, so drops it.
void pro_app_wall(uint32_t epoch_s, int offset_min) { (void)epoch_s; (void)offset_min; }
// The Max says `wake` and `glass` in the hello it shares with the Pro (#5553) and ignores their frames, as it does
// `clock`.
void pro_app_host_wake(void) {}
void pro_app_host_sleep(void) {}
void pro_app_machines(const cable_machine_t *rows, int count, const char *selected)
{
    (void)rows; (void)count; (void)selected;
}

// The Max takes an update behind the Pro's gate: an fw.offer is accepted only while no voice start or recording is
// open, and voice stays held off from then on (max_feed_update_gate). The hold goes up before the voice is read, and
// begin_voice opens the voice before it reads the hold, so one of the two always sees the other. voice_busy's two
// readers are atomic, so they may run under the lock (see VOICE above).
static bool voice_busy(void) { return pro_voice_open() || pro_voice_start_pending(); }

bool pro_app_begin_update_gate(void)
{
    lock();
    const bool ok = max_feed_update_gate(&s_feed, voice_busy);
    unlock();   // nothing drawn yet: the screen comes with fw_update_ui_begin; a refusal is fw_update_offer's to log
    return ok;
}

// The offer was refused before accept: no screen came, so voice may start again.
void pro_app_end_update_gate(void)
{
    const uint32_t revision = lock_feed();
    max_feed_update_end_gate(&s_feed);
    unlock_redraw(revision);
}

// Called once the image is confirmed (app_main); only the first boot of an update says so, as on the Pro. The render
// task's max_feed_card_tick shows "Updated to <v>" on the first linked screen, at once if the cable is already up.
void pro_app_note_update(void)
{
    char version[24];
    if (!fw_was_updated(version, sizeof version)) return;
    ESP_LOGI(TAG, "update confirmed");
    const uint32_t revision = lock_feed();
    max_feed_update_confirmed(&s_feed, version);
    unlock_redraw(revision);
}

// ---- the voice's callbacks -------------------------------------------------------------------------------------

// The daemon's reply to a sent clip, on the cable_link task. Read before the close: a reply with no voice open is one
// nobody waits for (the ✕, the 65 s notice or the link already ended it), and max_talk_result drops it. A card's Reply
// ends with it: reached, the agent's page; refused, the card with the daemon's words (max_feed_voice_result).
void pro_app_voice_result(int kind, const char *text, const char *upload_id)
{
    (void)upload_id;   // the Max's recorder makes its own id and keeps none here: its result path is as it was
    const bool open = pro_voice_open();
    if (open) {
        // Before the close, as the Pro's s_result_arriving (#4943): a render step between the close and the lock
        // below would see Talk or a Reply with no voice and end it, and this result would find neither.
        lock();
        max_talk_result_arriving(&s_feed.talk);
        unlock();
        pro_voice_close();   // ends the state, or the next start is refused
    }
    lock();
    max_feed_voice_result(&s_feed, open, kind == PRO_VOICE_OK, text, now_ms());
    unlock();
    xTaskNotifyGive(s_render);
}

// pro_voice_tick's notice (app/pro_app.h), on the render task before it takes the lock.
void pro_app_notice(const char *text)
{
    lock();
    max_talk_notice(&s_feed.talk, text, now_ms());
    unlock();
    xTaskNotifyGive(s_render);
}

// The daemon's toast, on the cable_link task: the notice's pill now, or held by the feed behind the card or Talk until
// the render task's max_feed_card_tick shows it. Never max_talk_notice: a toast is no voice failure.
void pro_app_toast(const char *text)
{
    const uint32_t revision = lock_feed();
    max_feed_toast(&s_feed, text, now_ms());
    unlock_redraw(revision);
}

// A person's action the link stayed too busy to take (cable_link_send's 200 ms, #5475): the Pro's "Not sent", in the
// notice's pill at once, over the card too, never lost quietly. No lock held.
static void not_sent(void)
{
    const uint32_t revision = lock_feed();
    max_feed_notice(&s_feed, "Not sent", now_ms());
    unlock_redraw(revision);
}

// ---- the Pro's other hooks -------------------------------------------------------------------------------------

// The hello's hw (pro_cable.c reads only the name).
static const board_t s_board = {.name = "harness-max"};
const board_t *board(void) { return &s_board; }

// pro_cable.c reports the Pro's AXP2101 power line at session up; the Max has no AXP2101, so nothing to report.
void power_report(void) {}

// sys/fw_update.c's glass hooks, on the cable_link task: the update screen in the feed, woken on its revision. The
// Pro's also light the glass and bump its activity (pro_app.c:937, :1010); the Max has no sleep, dim or button
// (app_main.c), so there is nothing to keep awake.
void fw_update_ui_begin(const char *from, const char *to)
{
    ESP_LOGI(TAG, "update ui begin %s -> %s", from ? from : "", to ? to : "");   // `from` is logged, never drawn
    const uint32_t revision = lock_feed();
    max_feed_update_begin(&s_feed, to);
    unlock_redraw(revision);
}
void fw_update_ui_pct(int pct)
{
    ESP_LOGI(TAG, "update ui pct %d", pct);
    const uint32_t revision = lock_feed();
    max_feed_update_pct(&s_feed, pct);
    unlock_redraw(revision);
}
void fw_update_ui_restarting(const char *to)
{
    ESP_LOGI(TAG, "update ui restarting");
    const uint32_t revision = lock_feed();
    max_feed_update_restarting(&s_feed, to);
    unlock_redraw(revision);
}
// The screen under it comes back as it was, voice is free, and the failure notice shows while linked.
void fw_update_ui_failed(void)
{
    ESP_LOGW(TAG, "update ui failed");
    const uint32_t revision = lock_feed();
    max_feed_update_failed(&s_feed, now_ms());
    unlock_redraw(revision);
}

// ---- the render task -------------------------------------------------------------------------------------------

// Paint next over prev (NULL: the whole glass). Only a present that pushed pixels is a frame for the heartbeat, which
// names its screen on the alive line (#5906).
static void present(const ht_scene_t *prev, const ht_scene_t *next, const char *screen, max_beat_t *beat)
{
    const int64_t started = esp_timer_get_time();
    uint32_t pushed_px = 0;
    const uint32_t raster_us = pro_frame_present(prev, next, &pushed_px);
    const uint32_t frame_us = (uint32_t)(esp_timer_get_time() - started);
    if (pushed_px) max_beat_frame(beat, screen, raster_us, frame_us);
}

static void heartbeat(max_beat_t *beat)
{
    const cable_link_stats_t link = cable_link_stats();
    touch_health_stats_t reads;
    touch_health_stats(&reads);
    uint32_t send_max_us[CABLE_SENDERS];
    cable_link_sender_max_take(send_max_us);
    max_vitals_t vitals = {
        .up_s = (uint32_t)(esp_timer_get_time() / 1000000),
        .heap_kb = (uint32_t)(heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / 1024),
        .heap_min_kb = (uint32_t)(heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL) / 1024),
        .psram_kb = (uint32_t)(heap_caps_get_free_size(MALLOC_CAP_SPIRAM) / 1024),
        .psram_min_kb = (uint32_t)(heap_caps_get_minimum_free_size(MALLOC_CAP_SPIRAM) / 1024),
        .touch_addr = max_display_touch_addr(),
        .touch_reads = reads.reads,
        .touch_read_timeouts = reads.timeouts,
        .touch_read_max_ms = reads.read_max_ms,
        .session = pro_cable_connected(),
        .seq_gaps = pro_cable_seq_gaps(),
        .corrupt = link.corrupt_frames,
        .discarded = link.discarded_bytes,
        .isr_rx = link.isr_rx,
        .ring_drop = link.ring_drop,
        .ppa = max_display_ppa(),
        .ppa_cpu = max_display_ppa_cpu(),
        .dropped_logs = link.dropped_logs,
        .touch_send_max_us = send_max_us[CABLE_SENDER_TOUCH],
        .render_send_max_us = send_max_us[CABLE_SENDER_RENDER],
        .voice_send_max_us = send_max_us[CABLE_SENDER_VOICE],
        .tx_send_max_us = send_max_us[CABLE_SENDER_TX],
    };
    vitals.die_ok = ram_telemetry_die_tenths(&vitals.die_tenths);   // #5473
    lock();   // Talk's counters move on the touch and cable_link tasks too
    vitals.talk = s_feed.talk.talks;
    vitals.sent = s_feed.talk.sent;
    vitals.cancel = s_feed.talk.cancels;
    vitals.silent = s_feed.talk.silent;
    vitals.vfail = s_feed.talk.vfail;
    unlock();
    char line[MAX_BEAT_LINE];   // the longest line, every number at UINT32_MAX, fits (max_beat.h)
    max_beat_line(beat, &vitals, line, sizeof line);
    ESP_LOGI(TAG, "%s", line);
    max_beat_sends(&vitals, line, sizeof line);
    ESP_LOGI(TAG, "%s", line);
    max_beat_reads(&vitals, line, sizeof line);
    ESP_LOGI(TAG, "%s", line);
}

static void render_task(void *arg)
{
    (void)arg;
    // The Working page's light, once, before the loop and the lock: touch and the cable never wait on it (#5920).
    const uint32_t bake_from = now_ms();
    max_view_bake();
    ESP_LOGI(TAG, "stage light baked in %" PRIu32 " ms", now_ms() - bake_from);
    // Under the task watchdog: a render task that stops turning (a blocked panel call) reboots, not a frozen glass.
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    cable_link_sender(CABLE_SENDER_RENDER);   // its send calls are timed on the alive line (#5475)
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
        char texts[2][16];   // the cards' whole texts to ask for (needs.text)
        const uint32_t now = now_ms();
        pro_voice_tick(now);   // the cap, the reply wait, a dead recorder: its notice takes the lock
        lock();
        pod_model_clock(&s_model, now);
        const max_voice_t voice = {pro_voice_open(), pro_voice_waiting(), pro_voice_start_pending(), pro_rec_heard(),
                                   pro_rec_envelope()};
        // A Talk session that has left listening: its envelope's numbers, logged once the lock is released, so the
        // first flash measures the wave's scale (#5448). Numbers only, no audio. Before the step, whose mic opening
        // would start the next session's.
        max_talk_levels_t levels;
        const bool session_ended = max_talk_levels_take(&s_feed.talk, &levels);
        const max_talk_do_t todo = max_feed_talk_tick(&s_feed, &voice, now);
        // After Talk's step, as the Pro's pro_app_tick: a row held back by a Talk that just ended takes this frame.
        (void)max_feed_card_tick(&s_feed, now);   // what it changed is drawn below either way
        const bool ask = library && max_feed_library_due(&s_feed, now, &offset, &request);
        max_feed_screen(&s_feed, &screen);
        const uint32_t next = max_view(&s_scene[front ^ 1], &screen, now, &hits);
        // After the frame's opens and closes, which queue the texts its card and the next one need.
        const int text_n = max_feed_text_asks(&s_feed, now, texts);
        const uint32_t edge = max_feed_edge(&s_feed, now);   // the card's next take, dead time, retry or Clarify end
        unlock();
        if (session_ended) {
            ESP_LOGI(TAG, "talk levels n=%" PRIu32 " min=%" PRIu32 " med=%" PRIu32 " max=%" PRIu32, levels.n, levels.min,
                     levels.median, levels.max);
            // The silence rule's 10 s, a level a sample (#5912): at most 100 digits, under the cable's line cut with
            // the log's prefix (the 128 bytes kept for it here are far more than an ESP log prefix takes).
            _Static_assert(sizeof levels.series + 128 <= CABLE_LOG_LINE_MAX, "talk series line past the cable's cut");
            ESP_LOGI(TAG, "talk series %s", levels.series);
        }
        if (todo == MAX_TALK_DO_CANCEL) pro_voice_end(false);   // the silence rule, or a voice with no Talk up
        for (int i = 0; i < text_n; i++) (void)pro_cable_needs_text(texts[i]);   // a lost one is asked once more
        if (ask) {
            const bool sent = pro_cable_request_library(offset, request);   // never waits: a lost one is asked again
            lock();
            max_feed_library_sent(&s_feed, sent, now_ms());
            unlock();
        }
        present(painted ? &s_scene[front] : NULL, &s_scene[front ^ 1], max_screen_name(&screen), &beat);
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
        // Then until the next pet beat, clock second or card edge, counted from this pass's start so painting does not
        // delay it, or a feed's notification.
        uint32_t wait = next < edge ? next : edge;
        if (wait > WAIT_MAX_MS) wait = WAIT_MAX_MS;
        const int32_t left = (int32_t)(now + wait - now_ms());
        ulTaskNotifyTake(pdTRUE, left > 0 ? pdMS_TO_TICKS(left) : 0);
    }
}

// ---- the touch task --------------------------------------------------------------------------------------------

// What a contact acts on, taken at its touch-down. The render task republishes the hits within milliseconds of a feed,
// so a lookup at the lift could act on an agent that moved into the zone during the tap, or a swipe on a frame that
// replaced the one swiped.
typedef struct {
    max_hit_t hit;             // the hit drawn under the finger: every TAP and DRAG follows its contact's DOWN
    bool on_hit;               // false: nothing was drawn there
    max_screen_kind_t kind;    // the frame drawn: an agent's page swipes to the next agent, the card turns k/N
    int16_t lines;             // the card's letter's lines, or a Done recap's rows, in the latest frame of its kind:
                               // the drag's clamp
    bool first_drag;           // no DRAG has scrolled the letter or recap yet: the next one records where it was
} touch_t;

// The rows a drag on this kind of frame scrolls, as last drawn: the card's letter or an agent page's recap.
static int16_t drag_lines(max_screen_kind_t kind)
{
    return kind == MAX_SCREEN_AGENT ? s_hits.recap_rows : s_hits.letter_lines;
}

// The touch-down: the contact's hit and frame, the frame's swipe band and, on the card's letter or a long Done recap, a
// drag; on the toast, neither (max_view_touch). The feed hears the finger under the same lock: its quiet, and the dead
// time of a card that just came by itself.
static void touch_down(int x, int y, max_gesture_state_t *contact, touch_t *t)
{
    lock();
    const max_touch_t on = max_view_touch(&s_hits, x, y);
    t->on_hit = on.hit != NULL;
    if (on.hit) t->hit = *on.hit;
    t->kind = s_hits.kind;
    t->lines = drag_lines(s_hits.kind);
    t->first_drag = true;
    contact->band_x0 = on.band_x0;
    contact->band_x1 = on.band_x1;
    contact->drag_ok = on.drag_ok;
    max_feed_touch(&s_feed, true, now_ms());
    unlock();
}

// The lift, or a contact a second finger or failed reads cancelled: the quiet after a touch starts here.
static void touch_up(void)
{
    lock();
    max_feed_touch(&s_feed, false, now_ms());
    unlock();
}

// The contact began in the dead time of a card that came by itself or on the update screen, the update screen came up,
// or the card under it closed or turned to another row since: the rest of it reaches nothing.
static bool touch_dropped(void)
{
    lock();
    const bool dropped = s_feed.dropped;
    unlock();
    return dropped;
}

// agent.open for a tap: a cell's agent, or a card's row. No id goes in the log; an open the daemon refuses is in the
// daemon's (cable: agent.open → failed).
static void send_open(const char *id, const char *row)
{
    if (!pro_cable_send_open(id, row, false)) {
        ESP_LOGW(TAG, "open not sent (link busy)");
        not_sent();
        return;
    }
    ESP_LOGI(TAG, "open sent");
}

// A cell's tap: its agent's page, and the agent opened on the computer as M1's tap did, whether the page opened or not.
static void open_page(const char *id)
{
    lock();
    (void)max_feed_open(&s_feed, id);
    unlock();
    xTaskNotifyGive(s_render);
    send_open(id, NULL);
}

static void back(void)
{
    lock();
    max_feed_back(&s_feed);
    unlock();
    xTaskNotifyGive(s_render);
}

// The page moved to another agent by a swipe: it is opened on the computer as a swipe.
static void open_swiped(const char *id)
{
    if (!pro_cable_send_open(id, NULL, true)) {
        ESP_LOGW(TAG, "swipe not sent (link busy)");
        not_sent();
        return;
    }
    ESP_LOGI(TAG, "swipe sent");
}

// MAX_TALK_DO_BEGIN, with Talk (reply "") or a card's Reply already on the glass: the begin reads NVS and starts the
// recorder with no lock held; max_feed_talk_begun then judges whether it opened the voice (a Reply's card comes back if
// not). The voice opens BEFORE the update's hold is read, as the Pro's voice_begin_effect: the offer's gate raises the
// hold before it reads the voice, so one of the two always sees the other. A hold met here ends the voice, no recording
// over a firmware write, and Talk backs out with "Updating". test_max_talk_voice.c's feed_begin holds this order.
static void begin_voice(const char *agent, const char *reply)
{
    pro_voice_begin(agent, reply[0] ? reply : NULL, NULL);   // the recorder makes the id: no words are bound to it
    lock();
    const bool held = s_feed.update.held;
    unlock();
    if (held) pro_voice_end(false);   // the gate came first: no recording over a firmware write
    lock();
    if (held) max_feed_talk_backed_out(&s_feed, now_ms());
    else max_feed_talk_begun(&s_feed, pro_voice_open(), now_ms());
    unlock();
    xTaskNotifyGive(s_render);
    // Once, after the first begin, the touch task's deepest call: the bytes each stack has never used (ESP-IDF counts
    // stacks in bytes), to size STACK_TOUCH and RENDER_STACK from.
    static bool stack_logged;   // the touch task's alone
    if (!stack_logged) {
        stack_logged = true;
        ESP_LOGI(TAG, "stack touch=%u render=%u", (unsigned)uxTaskGetStackHighWaterMark(NULL),
                 (unsigned)uxTaskGetStackHighWaterMark(s_render));
    }
}

// The page's tap: Talk for its agent, when it can talk.
static void start_talk(const char *id)
{
    lock();
    const pod_agent_t *a = pod_model_find(&s_model, id);
    if (!a || max_feed_why_not_talk(&s_feed, a)) {
        unlock();
        return;
    }
    const max_talk_do_t todo = max_talk_start(&s_feed.talk, a, pro_voice_open(), now_ms());
    unlock();
    xTaskNotifyGive(s_render);
    if (todo == MAX_TALK_DO_BEGIN) begin_voice(id, "");
}

// The card's Reply: Talk for the row's agent with the row quoted, past the page's talk gate (the row says a voice takes
// it). The voice carries the row as its replyId. A Talk that will not start brings the card back with why.
static void reply(const char *row)
{
    char agent[ID_MAX], reply_id[sizeof s_feed.talk.reply];
    lock();
    const max_talk_do_t todo = max_feed_reply(&s_feed, row, pro_voice_open(), now_ms());
    snprintf(agent, sizeof agent, "%s", s_feed.talk.agent);
    snprintf(reply_id, sizeof reply_id, "%s", s_feed.talk.reply);
    unlock();
    xTaskNotifyGive(s_render);
    if (todo == MAX_TALK_DO_BEGIN) begin_voice(agent, reply_id);
}

// A tap on Talk, a card's Reply's too: the ✕ cancels; anywhere else sends, or cancels before the mic has opened (once
// sent, the view draws no Send hit).
static void talk_tap(bool close)
{
    lock();
    const max_talk_do_t todo = max_feed_talk_tap(&s_feed, close, pro_voice_start_pending(), now_ms());
    unlock();
    // The voice first, so the render step this wakes finds it ended rather than an orphan to end again.
    if (todo == MAX_TALK_DO_SEND) pro_voice_end(true);
    if (todo == MAX_TALK_DO_CANCEL) pro_voice_end(false);
    xTaskNotifyGive(s_render);
}

// Clarify: a fresh request each press, in the round's form (pro_app.c clarify_effect). The press is marked before it
// goes, since its answer may land before the send returns; a send that did not go ends the mark, its buttons on again.
static void clarify(const char *agent, const char *row)
{
    char request[24];
    snprintf(request, sizeof request, "c-%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
    lock();
    const bool marked = max_feed_clarify(&s_feed, row, agent, request, now_ms());
    unlock();
    if (!marked) return;   // its page went meanwhile: the press is for nothing
    xTaskNotifyGive(s_render);
    if (pro_cable_clarify(row, request)) return;
    lock();
    max_feed_clarify_unsent(&s_feed, row, request);
    unlock();
    xTaskNotifyGive(s_render);
    not_sent();   // the buttons are back; the pill says why (#5475)
}

// A menu's Send (#5326): marked on its way under the lock that took the tap. A list that comes while the frame waits on
// a busy link is not its answer: once it went, the next list is. One that did not go ends that mark, its Send on again
// for the same pick, and says so.
static void pick_send(const char *row, const char *key)
{
    const bool went = pro_cable_needs_pick(row, key);
    lock();
    max_feed_pick_sent(&s_feed, row, went);
    unlock();
    if (went) return;
    xTaskNotifyGive(s_render);
    not_sent();
}

// A menu's choice: picked on the glass, nothing sent.
static void card_pick(const char *row, int opt)
{
    lock();
    const bool picked = max_feed_card_pick(&s_feed, row, opt, now_ms());
    unlock();
    if (picked) xTaskNotifyGive(s_render);
}

// The card's letter, Dismiss, Clarify and a menu's Send. Their effect goes after the unlock: the letter opens the row's
// agent on the computer (a pane row's page on the Max too), Dismiss drops the row, Clarify asks it again, Send sends
// the menu's pick.
static void card_act(pod_action_t action, const char *row)
{
    pod_out_t out;
    lock();
    const bool acted = max_feed_card_act(&s_feed, action, row, now_ms(), &out);
    unlock();
    if (!acted) return;
    xTaskNotifyGive(s_render);
    switch (out.fx) {
    case POD_FX_AGENT_OPEN: send_open(out.agent, out.row[0] ? out.row : NULL); break;   // a tap: never a swipe
    case POD_FX_CLARIFY: clarify(out.agent, out.row); break;
    case POD_FX_NEEDS_PICK: pick_send(out.row, out.agent); break;
    case POD_FX_NEEDS_IGNORE: (void)pro_cable_needs_ignore(out.row); break;   // Dismiss (#5921); lost: the row stays
    // Reply's voice is max_feed_reply's and its send Talk's; the card picks no app and asks nothing (ASK is the Pro's
    // pet).
    case POD_FX_NONE:
    case POD_FX_VOICE_BEGIN:
    case POD_FX_VOICE_END:
    case POD_FX_VOICE_ABORT:
    case POD_FX_APP_PICK:
    case POD_FX_ASK: break;
    }
}

// The toast's, the bell's and a needing cell's tap (decision 11): a card opened by the person, so with no dead time,
// and nothing sent to the computer: the card's own taps open the app. A row that went or now proceeds opens nothing.
static void open_card(max_hit_kind_t kind, const char *row)
{
    lock();
    const uint32_t now = now_ms();
    const bool opened = kind == MAX_HIT_BELL    ? max_feed_bell(&s_feed, now)
                        : kind == MAX_HIT_TOAST ? max_feed_toast_open(&s_feed, row, now)
                                                : max_feed_cell_open(&s_feed, row, now);
    unlock();
    if (opened) xTaskNotifyGive(s_render);
}

// The card's < (#5921): the card set aside, and the Apps page.
static void card_back(const char *row)
{
    lock();
    const bool moved = max_feed_card_back(&s_feed, row, now_ms());
    unlock();
    if (moved) xTaskNotifyGive(s_render);
}

// The app column's tap: the Apps page, over the Overview or No agents yet.
static void apps_open(void)
{
    lock();
    const bool opened = max_feed_apps_open(&s_feed);
    unlock();
    if (opened) xTaskNotifyGive(s_render);
}

// An Apps card's tap: the Overview's first page, or Tim's tab picker, and the app drawn under the finger picked on the
// computer, whose ring then replaces the list. No id goes in the log.
static void app_pick(const char *id)
{
    lock();
    const bool picked = max_feed_apps_pick(&s_feed, id);
    unlock();
    if (!picked) return;
    xTaskNotifyGive(s_render);
    if (!pro_cable_send_app_pick(id)) {
        ESP_LOGW(TAG, "app pick not sent (link busy)");
        not_sent();
        return;
    }
    ESP_LOGI(TAG, "app pick sent");
}

// A swipe on Apps: its next page of cards (+1, finger left) or the previous one.
static void apps_turn(int dir)
{
    lock();
    const bool moved = max_feed_apps_turn(&s_feed, dir);
    const int page = s_feed.apps_page + 1, pages = max_feed_apps_pages(&s_feed);
    unlock();
    if (!moved) return;
    xTaskNotifyGive(s_render);
    ESP_LOGI(TAG, "apps page %d/%d", page, pages);
}

// The column of a picked tab: the tab picker (#5922).
static void tabs_open(void)
{
    lock();
    const bool opened = max_feed_tabs_open(&s_feed);
    unlock();
    if (opened) xTaskNotifyGive(s_render);
}

// A tab's card: the Overview of its agents, on the Max alone; nothing goes to the computer, and no id to the log.
static void tab_pick(const char *id)
{
    lock();
    const bool picked = max_feed_tabs_pick(&s_feed, id);
    unlock();
    if (picked) xTaskNotifyGive(s_render);
}

// A swipe on the tab picker: its next page of cards (+1, finger left) or the previous one.
static void tabs_turn(int dir)
{
    lock();
    const bool moved = max_feed_tabs_turn(&s_feed, dir);
    const int page = s_feed.tabs_page + 1, pages = max_feed_tabs_pages(&s_feed);
    unlock();
    if (!moved) return;
    xTaskNotifyGive(s_render);
    ESP_LOGI(TAG, "tabs page %d/%d", page, pages);
}

// A tap acts on what was drawn under its touch-down. A card's hit carries its row's id, an Apps card's its app's.
static void tap(const max_hit_t *hit)
{
    switch (hit->kind) {
    case MAX_HIT_CELL: open_page(hit->agent); break;
    case MAX_HIT_BACK: back(); break;
    case MAX_HIT_PAGE: start_talk(hit->agent); break;
    case MAX_HIT_CLOSE: talk_tap(true); break;
    case MAX_HIT_SEND: talk_tap(false); break;
    case MAX_HIT_NEED_OPEN: card_act(POD_A_NEED_OPEN, hit->agent); break;
    case MAX_HIT_NEED_BACK: card_back(hit->agent); break;
    case MAX_HIT_NEED_IGNORE: card_act(POD_A_NEED_IGNORE, hit->agent); break;
    case MAX_HIT_NEED_CLARIFY: card_act(POD_A_NEED_CLARIFY, hit->agent); break;
    case MAX_HIT_NEED_REPLY: reply(hit->agent); break;
    case MAX_HIT_NEED_PICK: card_pick(hit->agent, hit->opt); break;
    case MAX_HIT_NEED_SEND: card_act(POD_A_NEED_SEND, hit->agent); break;
    case MAX_HIT_TOAST:
    case MAX_HIT_BELL:
    case MAX_HIT_NEED_CELL: open_card(hit->kind, hit->agent); break;
    case MAX_HIT_APPS: apps_open(); break;
    case MAX_HIT_APP: app_pick(hit->agent); break;
    case MAX_HIT_TABS: tabs_open(); break;
    case MAX_HIT_TAB: tab_pick(hit->agent); break;
    }
}

// A drag on the card's letter follows the finger from where its first scrolling sample found the letter (pod_glue.c
// card_drag). Its clamp is the letter as last drawn, as the Pro's needs_lines: the whole text (needs.text) can land
// mid-drag and lengthen it; its window, the one the card's line leaves now (max_feed_card_line, the view's too). The
// feed moves no revision for it, so the render task is woken here. A drag on a Done recap's box (frame 07) scrolls it
// the same way, by whole rows, clamped by its rows as last drawn; on the page's agent only, the one drawn at the DOWN.
static void drag(touch_t *t, int travel)
{
    lock();
    if (s_hits.kind == t->kind) t->lines = drag_lines(t->kind);
    bool moved = false;
    if (!s_feed.dropped && t->kind == MAX_SCREEN_AGENT)
        moved = max_feed_recap_drag(&s_feed, t->hit.agent, t->first_drag, travel, t->lines);
    else if (!s_feed.dropped)
        moved = max_feed_card_drag(&s_feed, t->hit.agent, t->first_drag, travel, t->lines, now_ms());
    unlock();
    if (!moved) return;
    t->first_drag = false;
    xTaskNotifyGive(s_render);
}

// A sideways swipe on the card: k/N's next page (+1, finger left) or the previous one.
static void card_turn(int delta)
{
    lock();
    const bool moved = max_feed_card_turn(&s_feed, delta, now_ms());
    unlock();
    if (moved) xTaskNotifyGive(s_render);
}

// A swipe, by the frame drawn at its touch-down: on an agent's page, the next agent (+1, finger left) or the previous
// one, opened as a swipe; on the Overview, M1's page of cells. Talk's frame has no swipe band, so no swipe reaches here
// while it is up, the card's goes to card_turn, Apps' to apps_turn and the tab picker's to tabs_turn.
static void swipe(bool page_drawn, int dir)
{
    char id[ID_MAX] = "";
    lock();
    const bool moved = max_feed_swipe(&s_feed, page_drawn, dir);
    if (moved && page_drawn) snprintf(id, sizeof id, "%s", s_feed.page_agent);
    const int page = s_feed.page + 1, pages = max_feed_pages(&s_feed);
    unlock();
    if (!moved) return;
    xTaskNotifyGive(s_render);
    if (page_drawn) open_swiped(id);
    else ESP_LOGI(TAG, "page %d/%d", page, pages);
}

static void touch_task(void *arg)
{
    (void)arg;
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    cable_link_sender(CABLE_SENDER_TOUCH);
    max_gesture_state_t contact = {0};
    touch_t touch = {0};
    for (;;) {
        ESP_ERROR_CHECK(esp_task_wdt_reset());
        int x = 0, y = 0, tx = 0, ty = 0;
        const pro_touch_sample_t sample = pro_touch_poll(&x, &y);
        const bool was_down = contact.down;
        const max_gesture_t gesture = max_gesture_feed(&contact, sample, x, y, &tx, &ty);
        if (was_down && !contact.down) touch_up();   // before the lift's act, as the Pro's pod_ui_touch
        switch (gesture) {
        case MAX_GESTURE_DOWN: touch_down(tx, ty, &contact, &touch); break;
        case MAX_GESTURE_DRAG: drag(&touch, contact.y0 - ty); break;   // a finger moving up scrolls the letter on
        case MAX_GESTURE_TAP:
            if (touch.on_hit && !touch_dropped()) tap(&touch.hit);
            break;
        case MAX_GESTURE_NEXT:
        case MAX_GESTURE_PREV: {
            const int dir = gesture == MAX_GESTURE_NEXT ? +1 : -1;
            if (touch_dropped()) break;
            if (touch.kind == MAX_SCREEN_CARD) card_turn(dir);
            else if (touch.kind == MAX_SCREEN_APPS) apps_turn(dir);
            else if (touch.kind == MAX_SCREEN_TABS) tabs_turn(dir);
            else swipe(touch.kind == MAX_SCREEN_AGENT, dir);
            break;
        }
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
    // The image's state, read here at boot (pro_app.c's start) so a chime's check under the lock is an atomic load.
    (void)fw_update_unconfirmed();
    if (xTaskCreatePinnedToCore(render_task, "max_render", RENDER_STACK, NULL, 5, &s_render, 1) != pdPASS) {
        ESP_LOGE(TAG, "render task not started (stack %d B)", RENDER_STACK);
        abort();
    }
    if (xTaskCreatePinnedToCore(touch_task, "max_touch", STACK_TOUCH, NULL, 4, NULL, 0) != pdPASS) {
        ESP_LOGE(TAG, "touch task not started (stack %d B)", STACK_TOUCH);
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
