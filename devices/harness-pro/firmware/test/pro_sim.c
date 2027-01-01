// The Pro sim: the Pro's own firmware (pro_cable, pro_app, pod_glue, Pod, pro_voice, the compositor) built for the host
// and driven one JSON object a line on stdin, answered one a line on stdout, as the dial eval's tier A drives a Pro
// (docs/plans/2026-12-07-pro-app-eval-design.md, "The Pro sim"). Only what touches hardware is stubbed here.
//
// Time is the sim's: a command's `at` moves the Pro's clock and runs everything due up to it in time order (the hello
// task, the link reader's tick, the render task), so a run gives the same answers every time. The hello task is the
// one real thread, under a strict handoff with the main thread: only one of them runs at a time, so the firmware's
// locks are no-ops here.
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include <sanitizer/common_interface_defs.h>

#include "cJSON.h"
#include "app/pro_app.h"
#include "app/pro_touch.h"
#include "app/pro_voice.h"
#include "audio/audio_capture.h"
#include "audio/beep_tone.h"
#include "audio/pro_recorder.h"
#include "audio/voice_buffer.h"
#include "board/board.h"
#include "board/power.h"
#include "cable/cable_link.h"
#include "cable/pro_cable.h"
#include "pod/pod_apps.h"
#include "pod/home/ph.h"
#include "pod/pod_key.h"
#include "pro_display.h"
#include "pro_frame.h"
#include "sys/config_store.h"
#include "sys/device_mac.h"
#include "sys/fw_update.h"
#include "sys/last_words.h"
#include "sys/ram_telemetry.h"
#include "sys/cpu_load.h"
#include "board/board_i2c.h"
#include "board/ptt_pro.h"
#include "esp_app_desc.h"
#include "esp_heap_caps.h"
#include "esp_random.h"
#include "esp_system.h"
#include "sys/start_box.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

enum { K_TEXT = 1 };   // pro_canvas.c's PRO_TEXT, a text run's kind (named as test_ph_views.c names it)
enum { LINK_WAIT_MS = 100, FRAME_IDLE_MS = 300 };   // cable_link.c's READ_WAIT_MS and FRAME_IDLE_US

// ---- the clock and what is due -------------------------------------------------------------------------------

static int64_t g_now_ms;                   // the Pro's clock
static int64_t g_zero_ms;                  // it at the end of app_main: a command's times count from here
static int64_t g_hello_at = INT64_MAX;     // the hello task's next wake
static int64_t g_tick_at = INT64_MAX;      // the link reader's next tick, once the link is up: its read gives up after LINK_WAIT_MS
static int64_t g_render_at = INT64_MAX;    // the render task's next pass

int64_t esp_timer_get_time(void) { return g_now_ms * 1000; }

static void fail(const char *why)
{
    fprintf(stderr, "pro_sim: %s\n", why);
    exit(2);
}

// ---- what the Pro wrote, until the next answer ---------------------------------------------------------------

static struct { uint8_t *frame[256]; size_t len[256]; int n; } g_tx;
static bool g_drawn;   // pro_app_take_scene drew since the last answer
static ht_scene_t g_scene;   // the last scene drawn: what `screen` and `png` read
static uint32_t g_scene_ms;   // when that was
static bool g_scene_slides;   // … and whether Live's keys were on their way to other places in it

// ---- the hello task: a thread under a strict handoff ---------------------------------------------------------

struct host_task { int unused; };
struct host_mutex { int unused; };
static struct host_task g_hello_task;
static struct host_mutex g_mutex;
static pthread_mutex_t g_turn_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t g_turn_moved = PTHREAD_COND_INITIALIZER;
static bool g_hello_turn;   // the hello thread runs; the main thread waits until it blocks again
static TaskFunction_t g_hello_fn;
static void *g_hello_arg;
static pthread_t g_hello_thread;

static void wait_turn(bool hello)
{
    while (g_hello_turn != hello) pthread_cond_wait(&g_turn_moved, &g_turn_lock);
}

static void *hello_thread(void *unused)
{
    (void)unused;
    pthread_mutex_lock(&g_turn_lock);
    wait_turn(true);
    pthread_mutex_unlock(&g_turn_lock);
    g_hello_fn(g_hello_arg);
    return NULL;
}

// Only pro_cable_start creates a task this way: the hello task. Its first turn is as soon as the clock runs. The
// handoff knows that one task alone: a second would run outside the sim's time order, so it ends the run.
BaseType_t xTaskCreate(TaskFunction_t fn, const char *name, uint32_t stack, void *arg, unsigned prio, TaskHandle_t *out)
{
    (void)name; (void)stack; (void)prio;
    if (g_hello_fn) fail("a second xTaskCreate");
    g_hello_fn = fn;
    g_hello_arg = arg;
    if (pthread_create(&g_hello_thread, NULL, hello_thread, NULL)) return pdFALSE;
    pthread_detach(g_hello_thread);
    g_hello_at = g_now_ms;
    if (out) *out = &g_hello_task;
    return pdPASS;
}

// The hello task's sleep: its wake is recorded and the main thread runs until the clock reaches it. Any other
// thread's sleep would wait for a turn that never comes.
static bool g_booting;   // app_main runs on the main thread: its sleeps are the board's time passing
static void run_due(int64_t t, bool inclusive);

void vTaskDelay(TickType_t ticks)
{
    if (g_booting && !(g_hello_fn && pthread_equal(pthread_self(), g_hello_thread))) {
        const int64_t until = g_now_ms + (int64_t)ticks;
        run_due(until, true);
        g_now_ms = until;
        return;
    }
    if (!g_hello_fn || !pthread_equal(pthread_self(), g_hello_thread)) fail("vTaskDelay outside the hello task");
    pthread_mutex_lock(&g_turn_lock);
    g_hello_at = g_now_ms + (int64_t)ticks;
    g_hello_turn = false;
    pthread_cond_broadcast(&g_turn_moved);
    wait_turn(true);
    pthread_mutex_unlock(&g_turn_lock);
}

static void run_hello(void)
{
    pthread_mutex_lock(&g_turn_lock);
    g_hello_turn = true;
    pthread_cond_broadcast(&g_turn_moved);
    wait_turn(false);
    pthread_mutex_unlock(&g_turn_lock);
}

// The render and touch tasks are the sim's own steps, and the recorder's tasks are faked below: none is started. The
// first turn of the render task ends after what the board needs to bake the light and paint the whole glass.
enum { FIRST_FRAME_MS = 350 };
BaseType_t xTaskCreatePinnedToCore(TaskFunction_t fn, const char *name, uint32_t stack, void *arg, unsigned prio,
                                   TaskHandle_t *out, int core)
{
    (void)stack; (void)prio; (void)out; (void)core;
    if (!strcmp(name, "pro_render")) g_render_at = g_now_ms + FIRST_FRAME_MS;
    if (!strcmp(name, "live_art")) fn(arg);   // Live's pictures: on the board they are there before that first turn is over
    return pdPASS;
}
void vTaskDelete(TaskHandle_t t) { (void)t; }
uint32_t ulTaskNotifyTake(BaseType_t clear, TickType_t wait) { (void)clear; (void)wait; return 1; }
BaseType_t xTaskNotifyGive(TaskHandle_t t) { (void)t; return pdTRUE; }
uint32_t uxTaskGetStackHighWaterMark(TaskHandle_t t) { (void)t; return 0; }
// One thread runs at a time (the handoff above), so a lock never waits.
SemaphoreHandle_t xSemaphoreCreateMutex(void) { return &g_mutex; }
SemaphoreHandle_t xSemaphoreCreateRecursiveMutex(void) { return &g_mutex; }
BaseType_t xSemaphoreTake(SemaphoreHandle_t m, TickType_t wait) { (void)m; (void)wait; return pdTRUE; }
BaseType_t xSemaphoreGive(SemaphoreHandle_t m) { (void)m; return pdTRUE; }
BaseType_t xSemaphoreTakeRecursive(SemaphoreHandle_t m, TickType_t wait) { (void)m; (void)wait; return pdTRUE; }
BaseType_t xSemaphoreGiveRecursive(SemaphoreHandle_t m) { (void)m; return pdTRUE; }

// ---- the link: cable_link.c's reader, with the daemon's bytes from `rx` and the Pro's frames into `tx` ----------

static cable_frame_cb g_on_frame;
static cable_tick_cb g_on_tick;
static void *g_link_ctx;
static cable_decoder_t g_decoder;
static int64_t g_last_rx_ms;
static uint32_t g_rx_bytes, g_frames_ok;
static bool g_host;   // a USB host drives the port
static const char *g_greeting;   // what a computer that waits for the Pro answers its first hello with (base64)
static int64_t g_greet_at = INT64_MAX;

static void render(void);

static void count_frame(uint8_t version, uint8_t type, const uint8_t *payload, size_t len, void *ctx)
{
    g_frames_ok++;
    g_on_frame(version, type, payload, len, ctx);
}

// One read of the reader task and the tick after it, as cable_link.c's reader_step and reader_task.
static void link_read(const uint8_t *bytes, size_t n)
{
    if (g_decoder.len && g_now_ms - g_last_rx_ms >= FRAME_IDLE_MS) {
        cable_decoder_expire(&g_decoder, count_frame, g_link_ctx);
        g_last_rx_ms = g_now_ms;
    }
    if (n) {
        g_rx_bytes += (uint32_t)n;
        cable_decoder_feed(&g_decoder, bytes, n, count_frame, g_link_ctx);
        g_last_rx_ms = g_now_ms;
    }
    g_on_tick(g_link_ctx);
    g_tick_at = g_now_ms + LINK_WAIT_MS;
    render();
}

bool cable_link_start(cable_frame_cb cb, cable_tick_cb tick, void *ctx)
{
    g_on_frame = cb;
    g_on_tick = tick;
    g_link_ctx = ctx;
    g_tick_at = g_now_ms + LINK_WAIT_MS;
    cable_decoder_init(&g_decoder);
    return true;
}

static bool link_write(uint8_t type, const uint8_t *payload, size_t len)
{
    if (!g_host) return false;   // nobody drains the port: the write times out, as on the device
    if (g_tx.n == (int)(sizeof g_tx.len / sizeof g_tx.len[0])) fail("more than 256 frames in one answer");
    uint8_t *f = malloc(CABLE_MAX_FRAME);
    const int n = f ? cable_frame_encode(type, payload, len, f, CABLE_MAX_FRAME) : -1;
    if (n < 0) {
        free(f);
        return false;
    }
    g_tx.frame[g_tx.n] = f;
    g_tx.len[g_tx.n++] = (size_t)n;
    if (g_greeting && g_greet_at == INT64_MAX) g_greet_at = g_now_ms + 5;
    return true;
}
bool cable_link_send(uint8_t type, const uint8_t *payload, size_t len) { return link_write(type, payload, len); }
bool cable_link_send_nowait(uint8_t type, const uint8_t *payload, size_t len) { return link_write(type, payload, len); }
bool cable_link_send_update(uint8_t type, const uint8_t *payload, size_t len) { return link_write(type, payload, len); }
bool cable_link_send_voice(uint8_t type, const uint8_t *payload, size_t len) { return link_write(type, payload, len); }
void cable_link_sender(cable_sender_t who) { (void)who; }
void cable_link_sender_max_take(uint32_t max_us[CABLE_SENDERS]) { memset(max_us, 0, CABLE_SENDERS * sizeof max_us[0]); }
bool cable_link_host_present(void) { return g_host; }
bool cable_link_rx_pending(void) { return g_decoder.len != 0; }
void cable_link_reset_decoder(void) { cable_decoder_reset(&g_decoder); }
void cable_link_set_log_framing(bool on) { (void)on; }   // the log stubs print nothing, so there is nothing to frame
void cable_link_replug(void) {}   // the host's presence is the driver's (`host`)
uint32_t cable_link_send_max_take(void) { return 0; }
cable_link_stats_t cable_link_stats(void)
{
    cable_link_stats_t s = {0};
    s.rx_bytes = g_rx_bytes;
    s.frames_ok = g_frames_ok;
    s.corrupt_frames = g_decoder.corrupt_frames;
    s.discarded_bytes = g_decoder.discarded_bytes;
    return s;
}
void cable_link_counters(uint32_t *corrupt, uint32_t *discarded)
{
    if (corrupt) *corrupt = g_decoder.corrupt_frames;
    if (discarded) *discarded = g_decoder.discarded_bytes;
}

// ---- the recorder (pro_recorder.h): its sender's messages in its order, at once; the capture is `pcm` ----------

static struct {
    bool active, recording, aborted, quiet, timed;
    voice_activity_t activity;
    bool speaking;
    // The capture task's try at the mic: at the render pass after the start, as on the device it comes after pro_app
    // judged the start pending (pro_voice_start_pending). It stays tried until the next start.
    bool mic_tried;
    enum { UPLOAD_SENDING, UPLOAD_ENDED, UPLOAD_CLOSED } phase;
    char upload[24], agent[ID_MAX], to[ID_MAX];
} g_rec;

// The sender's end of an utterance: voice.end, or voice.abort unless the cable is dead. On the board it is a task of its own, which still sends the last of the sound:
// that takes it g_send_ms, 0 none. What is told meanwhile goes before it.
static int g_send_ms;
static int64_t g_send_at = INT64_MAX;
bool pro_rec_voice(void) { return g_rec.activity.heard; }
static void rec_sent(void)
{
    g_send_at = INT64_MAX;
    g_rec.phase = g_rec.aborted ? UPLOAD_CLOSED : UPLOAD_ENDED;
    if (!g_rec.aborted) pro_cable_voice_end(g_rec.upload, pro_rec_voice(), !g_rec.to[0] ? NULL : g_rec.timed ? "time" : "tap");
    else if (!g_rec.quiet) pro_cable_voice_abort(g_rec.upload, "capture or cable interrupted");
    g_rec.active = false;
}
static void rec_finish(void)
{
    if (g_rec.recording && g_send_ms) g_send_at = g_now_ms + g_send_ms;
    g_rec.recording = false;
    if (g_send_at == INT64_MAX) rec_sent();
}

bool pro_rec_init(void) { return true; }
bool pro_rec_start(const char *agent, const char *lang, const char *upload, const char *reply, const char *to)
{
    if (g_rec.active || (reply && strlen(reply) >= 16)) return false;
    const unsigned room = g_rec.activity.room;   // the codec's bang at the start is the real recorder's to test
    memset(&g_rec, 0, sizeof g_rec);
    voice_activity_start(&g_rec.activity, room);
    g_rec.active = g_rec.recording = true;
    snprintf(g_rec.upload, sizeof g_rec.upload, "%s", upload ? upload : "");
    snprintf(g_rec.agent, sizeof g_rec.agent, "%s", agent);
    snprintf(g_rec.to, sizeof g_rec.to, "%s", to ? to : "");
    if (!pro_cable_voice_begin(agent, lang, AUDIO_SAMPLE_RATE, upload, reply && reply[0] ? reply : NULL, to)) {
        g_rec.aborted = true;
        rec_finish();
    }
    return true;
}
void pro_rec_timed(void) { g_rec.timed = true; }
void pro_rec_stop(void)
{
    if (g_rec.active) rec_finish();
}
void pro_rec_abort(bool quiet)
{
    if (!g_rec.active) return;
    g_rec.quiet = g_rec.quiet || quiet;
    g_rec.aborted = true;
    rec_finish();
}
void pro_rec_cancel(const char *upload)
{
    if (!upload || !upload[0] || strcmp(upload, g_rec.upload)) return;
    if (g_rec.active) {
        g_rec.aborted = true;
        rec_finish();
    } else if (g_rec.phase == UPLOAD_ENDED) {
        g_rec.phase = UPLOAD_CLOSED;
        pro_cable_voice_cancel(upload);
    }
}
bool pro_rec_active(void) { return g_rec.active; }
bool pro_rec_recording(void) { return g_rec.recording; }
bool pro_rec_mic_tried(void) { return g_rec.mic_tried; }
bool pro_rec_speaking(void) { return g_rec.speaking; }
void pro_rec_word(void) { voice_activity_word(&g_rec.activity); }
unsigned pro_rec_level(void) { return g_rec.activity.theirs; }
static unsigned g_person;
void pro_rec_person(unsigned level) { g_person = level; }
unsigned pro_rec_near(void) { return voice_activity_near(&g_rec.activity, g_person); }
unsigned pro_rec_since(void) { return voice_activity_since(&g_rec.activity); }
unsigned pro_rec_loudness(void) { return g_rec.activity.loudness; }
static bool g_room;   // the driver says whether people talk near it: the recorder's own ear is test_pro_recorder.py's
bool pro_rec_room(void) { return g_room; }
bool audio_capture_init(void) { return true; }
// Only the simulated clock advances the speaker: how much of the clip there is, how far it is, and for how long it has been
// dry. No PCM leaves the simulator.
static int64_t g_beep_end;
static unsigned g_beeps;
static bool g_speaker = true;
static struct { bool on, whole, played; int64_t have, at, ms, dry, cut; } g_say;   // cut: when it was silenced, 0 not
static void say_run(void)   // up to now
{
    enum { PER_MS = AUDIO_SAMPLE_RATE / 1000, LETS_GO_MS = 30 };   // the block that is on its way, and the amplifier's pin
    const int64_t passed = g_now_ms - g_say.ms, left = g_say.have - g_say.at;
    g_say.ms = g_now_ms;
    if (g_say.cut && g_now_ms - g_say.cut >= LETS_GO_MS) g_say.on = false;
    if (!g_say.on) return;
    if (passed * PER_MS < left) { g_say.at += passed * PER_MS; return; }
    g_say.at = g_say.have;
    g_say.dry += passed - left / PER_MS;
    g_say.played = g_say.whole && !g_say.cut;
    g_say.on = !g_say.whole && g_say.dry < SPEECH_DRY_MS;
}
bool audio_speaking(void) { say_run(); return g_say.on; }
bool audio_played(void) { return !audio_speaking() && g_say.played; }
bool audio_unheard(void) { return !audio_speaking() && !g_say.at; }
void audio_speak_more(uint32_t count, bool whole)
{
    say_run();
    g_say.have = count;
    g_say.whole = whole;
    g_say.dry = 0;
}
bool audio_speak(const int16_t *samples, uint32_t count, bool whole)
{
    if (!g_speaker || !samples || !count || audio_speaking() || audio_beep_active()) return false;
    g_say.at = g_say.cut = 0;
    g_say.played = false;
    audio_speak_more(count, whole);
    g_say.on = true;
    return true;
}
void audio_silence(void) { if (!g_say.cut) g_say.cut = g_now_ms + !g_now_ms; }
unsigned audio_speech_level(void) { return 0; }
bool audio_speech_waits(void) { say_run(); return g_say.on && g_say.dry >= SPEECH_GAP_MS; }
static struct { unsigned mv, volume; bool took; } g_supply;   // what the port gives; mv 0: not known
static bool g_settling;   // the start is not over: the supply does not stand still yet
bool audio_speech_ready(void) { return !g_settling; }
bool audio_supply(unsigned *mv, unsigned *volume, bool *took_power) { *mv = g_supply.mv; *volume = g_supply.volume; *took_power = g_supply.took; return g_supply.mv && !g_settling; }
static unsigned g_volume = 60;
void audio_speech_volume(unsigned percent) { g_volume = percent > 60 ? 60 : percent; }   // audio_capture.c's most
bool audio_beep_active(void) { return audio_speaking() || g_now_ms < g_beep_end; }
void audio_beep(void)
{
    if (audio_beep_active() || g_rec.recording) return;
    g_beeps++;
    g_beep_end = g_now_ms + beep_tone_samples() * 1000LL / AUDIO_SAMPLE_RATE;
}
static void rec_pcm(const uint8_t *pcm, size_t n)
{
    // The same 10 ms blocks as the ES7210's.
    for (size_t at = 0; at + 1 < n; ) {
        int16_t block[160];
        size_t bytes = (n - at) > sizeof block ? sizeof block : (n - at) & ~(size_t)1;
        memcpy(block, pcm + at, bytes);
        g_rec.speaking = voice_activity_feed(&g_rec.activity, block, bytes / 2);
        at += bytes;
    }
    if (!g_rec.recording || !n || pro_cable_voice_pcm(pcm, n)) return;
    g_rec.aborted = true;   // the cable refused it: the sender gives up the utterance
    rec_finish();
}

// ---- the rest of the hardware ---------------------------------------------------------------------------------

static uint8_t g_brightness = 220;   // config_store.c's factory defaults
static bool g_muted = true;
static char g_voicelang[CFG_VLANG_MAX] = "en";
uint8_t config_load_brightness(void) { return g_brightness; }
void config_save_brightness(uint8_t level) { g_brightness = level; }
bool config_load_muted(void) { return g_muted; }
bool config_save_muted(bool muted) { g_muted = muted; return true; }
void config_load_voicelang(char *out, size_t cap) { snprintf(out, cap, "%s", g_voicelang); }
bool config_save_voicelang(const char *lang) { snprintf(g_voicelang, sizeof g_voicelang, "%s", lang); return true; }
void config_store_tick(void) {}
static char g_pins[CFG_PINS_MAX][CFG_PIN_BYTES];   // as the Pro keeps them: `pins=` at its start
static int g_pin_count;
int config_load_pins(char ids[CFG_PINS_MAX][CFG_PIN_BYTES]) { memcpy(ids, g_pins, sizeof g_pins); return g_pin_count; }
void config_save_pins(const char (*ids)[CFG_PIN_BYTES], int n) { memcpy(g_pins, ids, (size_t)n * sizeof *ids); g_pin_count = n; }

// An image is counted and not written (fw_update.c has its own test): a Pro that has a version takes one, slice by slice, and two seconds after
// the last its answer says which version to start it again with. One without refuses, with the error the receiver sends for what it cannot take.
static const char *g_version = "0.0.0";
static bool g_updated;   // this start is the first of a new image
static struct { char version[24]; int size, written; bool active; int64_t restart_at; } g_image;
bool fw_update_offer(const char *version, int size, const char *sha256_hex, bool busy)
{
    (void)sha256_hex;
    if (g_image.active) return false;
    if (!strcmp(g_version, "0.0.0") || !version || size <= 0 || busy) {
        fw_update_send_error(busy ? "busy" : "no update on the sim");
        return false;
    }
    g_image.active = true;
    g_image.size = size;
    g_image.written = 0;
    snprintf(g_image.version, sizeof g_image.version, "%s", version);
    fw_update_ui_begin(g_version, version);
    fw_update_send_accept();
    return true;
}
void fw_update_slice(const uint8_t *data, size_t len)
{
    if (!g_image.active || g_image.restart_at || len < 5) return;
    const int at = (int)(data[0] | (uint32_t)data[1] << 8 | (uint32_t)data[2] << 16 | (uint32_t)data[3] << 24);
    if (at != g_image.written) {
        if (at > g_image.written) fw_update_send_resend(g_image.written);
        return;
    }
    g_image.written += (int)(len - 4);
    fw_update_send_progress(g_image.written);
    fw_update_ui_pct((int)(100LL * g_image.written / g_image.size));
    if (g_image.written < g_image.size) return;
    fw_update_send_done();
    fw_update_ui_restarting(g_image.version);
    g_image.restart_at = g_now_ms + 2000;
}
bool fw_update_active(void) { return g_image.active; }
void fw_update_abort(const char *why)
{
    (void)why;
    if (!g_image.active || g_image.restart_at) return;
    g_image.active = false;
    fw_update_ui_failed();
}
void fw_update_tick(uint32_t now_ms) { (void)now_ms; }
void fw_confirm_session_up(uint32_t uptime_ms) { (void)uptime_ms; }
void fw_confirm_session_down(void) {}
bool fw_was_updated(char *version, size_t cap) { if (g_updated) snprintf(version, cap, "%s", g_version); return g_updated; }
bool fw_update_unconfirmed(void) { return false; }
void last_words_report(void) {}
void last_words_phase(lw_task_t task, const char *phase) { (void)task; (void)phase; }
void last_words_rx(uint32_t ms) { (void)ms; }
void power_report(void) {}   // the sim has no AXP2101 to report, nor a supply to read
void power_read_supply(void) {}
esp_err_t esp_task_wdt_add(void *task) { (void)task; return ESP_OK; }
esp_err_t esp_task_wdt_reset(void) { return ESP_OK; }
static uint32_t g_random = 0x1000;
uint32_t esp_random(void) { return g_random++; }   // a counter: the same run every time
const esp_app_desc_t *esp_app_get_description(void)
{
    static esp_app_desc_t d;
    snprintf(d.version, sizeof d.version, "%s", g_version);
    return &d;
}
const board_t *board(void) { static const board_t b = {.name = "harness-pro", .touch = TOUCH_GT911}; return &b; }
bool device_mac_str(char *out, size_t cap) { snprintf(out, cap, "02:00:00:00:00:01"); return true; }
void ram_telemetry_periodic(const char *tag, const field_measures_t *m) { (void)tag; (void)m; }
void cpu_load_sample(cpu_snapshot_t *out) { memset(out, 0, sizeof *out); }
size_t heap_caps_get_free_size(unsigned caps) { (void)caps; return 0; }
size_t heap_caps_get_largest_free_block(unsigned caps) { (void)caps; return 0; }
void pro_frame_init(void) {}
uint32_t pro_frame_present(const ht_scene_t *prev, const ht_scene_t *next, uint32_t *pushed_px)
{
    (void)prev;
    g_scene = *next;
    g_scene_ms = (uint32_t)g_now_ms;
    g_scene_slides = pro_app_test_pod()->nav.slides_at != 0;
    g_drawn = true;
    if (pushed_px) *pushed_px = 1;
    return 0;
}
void pro_frame_hold_line(const char *line, const ht_pro_font_t *font) { (void)line; (void)font; }
void pro_display_init(void) {}
void pro_display_dark(void) {}
void pro_display_light_up(uint8_t level) { (void)level; vTaskDelay(250); }
void pro_display_set_brightness(uint8_t level) { (void)level; }
void pro_display_power(bool on) { (void)on; }
// What app_main starts besides the app: nothing of it is here, but a finger on the side button from the first moment.
static bool g_boot_dark;
static ptt_handlers_t g_ptt;
void ptt_set_handlers(const ptt_handlers_t *handlers) { g_ptt = *handlers; }
void ptt_start(void) { if (g_boot_dark) g_ptt.on_hold(); }
void power_hold_init(void) {}
bool power_init(void) { return true; }
void board_pro_hold_coprocessor(void) {}
void board_detect(void) {}
i2c_master_bus_handle_t board_i2c_get(void) { return NULL; }
void config_store_init(void) {}
void audio_beep_init(void) {}
const char *audio_quiet(void) { return ""; }
void start_box_open(const char *found) { (void)found; }
void start_step(start_step_t step) { if (step < START_CABLE) vTaskDelay(250); }   // its pauses (test_start_box.c has the rest)
void ram_telemetry_init(void) {}
void ram_telemetry_checkpoint(const char *stage) { (void)stage; }
void last_words_boot(void) {}
uint32_t last_words_usj_streak(void) { return 0; }
bg_act_t fw_boot_guard(void) { return BG_STAY; }
void fw_confirm_frame_painted(void) {}
bool fw_confirm_pending(void) { return false; }   // the late confirm is test_fw_update.c's
bool fw_confirm_tick(uint32_t uptime_ms) { (void)uptime_ms; return false; }
void fw_no_frame(void) { fail("no first frame: rolling back"); }
pro_touch_sample_t pro_touch_poll(int *x, int *y) { (void)x; (void)y; return PRO_TOUCH_NONE; }
bool pro_touch_wait(uint32_t timeout_ms) { (void)timeout_ms; return false; }

// ---- the render task ----------------------------------------------------------------------------------------------

static void render(void)
{
    if (g_rec.active) g_rec.mic_tried = true;
    g_render_at = g_now_ms + pro_app_render_pass();
}

static uint8_t *b64_decode(const char *s, size_t *n);
static void greet(void)
{
    size_t n;
    uint8_t *bytes = b64_decode(g_greeting, &n);
    g_greeting = NULL;
    g_greet_at = INT64_MAX;
    link_read(bytes, n);
    free(bytes);
}

// Everything due before `t` (or up to it, inclusive), in time order; at one time the hello task, the link, the render.
static void run_due(int64_t t, bool inclusive)
{
    for (;;) {
        int64_t due = g_hello_at < g_tick_at ? g_hello_at : g_tick_at;
        if (g_render_at < due) due = g_render_at;
        if (g_greet_at < due) due = g_greet_at;
        if (g_send_at < due) due = g_send_at;
        if (inclusive ? due > t : due >= t) return;
        if (due > g_now_ms) g_now_ms = due;
        if (due == g_send_at) rec_sent();
        else if (due == g_greet_at) greet();
        else if (due == g_hello_at) run_hello();
        else if (due == g_tick_at) link_read(NULL, 0);
        else render();
    }
}

static void move_to(int64_t t)
{
    run_due(t, false);
    if (t > g_now_ms) g_now_ms = t;
}

// ---- output ------------------------------------------------------------------------------------------------------

// The answer being built. It is written whole at its end, so a fault while it is built leaves none of it on stdout.
static FILE *g_out;
static char *g_out_buf;
static size_t g_out_len;

// The sanitizer's last word: one line the driver reads as a fault, before the process exits.
static void on_sanitizer_death(void)
{
    static const char line[] = "{\"tx\":[],\"next\":null,\"drawn\":false,\"fault\":\"sanitizer\"}\n";
    (void)!write(STDOUT_FILENO, line, sizeof line - 1);
}

// The firmware allocates for its life, so a leak at exit is no fault; abort_on_error=0 exits at once with the
// sanitizer's code rather than through the OS's crash reporter.
const char *__asan_default_options(void) { return "detect_leaks=0:abort_on_error=0"; }

// One code point's length at s (at most `left` bytes), or 0 when it is not well-formed UTF-8 or is cut.
static size_t utf8_len(const unsigned char *s, size_t left)
{
    const unsigned c = s[0];
    size_t n;
    unsigned lo = 0x80, hi = 0xBF;
    if (c < 0x80) return 1;
    if (c >= 0xC2 && c <= 0xDF) n = 2;
    else if (c >= 0xE0 && c <= 0xEF) { n = 3; if (c == 0xE0) lo = 0xA0; if (c == 0xED) hi = 0x9F; }
    else if (c >= 0xF0 && c <= 0xF4) { n = 4; if (c == 0xF0) lo = 0x90; if (c == 0xF4) hi = 0x8F; }
    else return 0;
    if (n > left) return 0;
    if (s[1] < lo || s[1] > hi) return 0;
    for (size_t i = 2; i < n; i++) if ((s[i] & 0xC0) != 0x80) return 0;
    return n;
}

// A C string of at most `cap` bytes as a JSON string: `"`, `\` and bytes below 0x20 escaped, a sequence that is not
// UTF-8 (or that the cap cuts) written as U+FFFD, so the line stays valid JSON whatever the Pro holds.
static void put_str(const char *str, size_t cap)
{
    const unsigned char *s = (const unsigned char *)str;
    const size_t len = strnlen(str, cap);
    fputc('"', g_out);
    for (size_t i = 0; i < len;) {
        const size_t n = utf8_len(s + i, len - i);
        if (!n) {
            fputs("\\ufffd", g_out);
            i++;
        } else if (s[i] == '"' || s[i] == '\\') {
            fprintf(g_out, "\\%c", s[i]);
            i++;
        } else if (s[i] < 0x20) {
            fprintf(g_out, "\\u%04x", s[i]);
            i++;
        } else {
            fwrite(s + i, 1, n, g_out);
            i += n;
        }
    }
    fputc('"', g_out);
}

static const char B64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static void put_b64(const uint8_t *p, size_t n)
{
    fputc('"', g_out);
    for (size_t i = 0; i < n; i += 3) {
        const uint32_t v = (uint32_t)p[i] << 16 | (i + 1 < n ? (uint32_t)p[i + 1] << 8 : 0) | (i + 2 < n ? p[i + 2] : 0);
        fputc(B64[v >> 18 & 63], g_out);
        fputc(B64[v >> 12 & 63], g_out);
        fputc(i + 1 < n ? B64[v >> 6 & 63] : '=', g_out);
        fputc(i + 2 < n ? B64[v & 63] : '=', g_out);
    }
    fputc('"', g_out);
}

static uint8_t *b64_decode(const char *s, size_t *out_n)
{
    const size_t len = strlen(s);
    if (len % 4) fail("base64 length is not a multiple of 4");
    uint8_t *out = malloc(len / 4 * 3 + 1);
    if (!out) fail("out of memory");
    size_t o = 0;
    for (size_t i = 0; i < len; i += 4) {
        uint32_t v = 0;
        for (int k = 0; k < 4; k++) {
            const char c = s[i + k];
            const char *at = c && c != '=' ? strchr(B64, c) : NULL;
            if (!at && !(c == '=' && i + 4 == len && k >= 2)) fail("not base64");
            v = v << 6 | (uint32_t)(at ? at - B64 : 0);
        }
        out[o++] = (uint8_t)(v >> 16);
        if (s[i + 2] != '=') out[o++] = (uint8_t)(v >> 8);
        if (s[i + 3] != '=') out[o++] = (uint8_t)v;
    }
    *out_n = o;
    return out;
}

static void answer_begin(void)
{
    g_out = open_memstream(&g_out_buf, &g_out_len);
    if (!g_out) fail("out of memory");
}

static void answer_end(void)
{
    fputc('\n', g_out);
    if (fclose(g_out)) fail("out of memory");
    fwrite(g_out_buf, 1, g_out_len, stdout);
    fflush(stdout);
    free(g_out_buf);
}

static void put_screen(void);

// {"tx": [...], "next": ms, "drawn": bool, "screen": {...} when drawn, "fault": null}, then the next answer starts
// empty. The screen goes with the answer that drew it: asked for after, it would show what later commands changed.
static void answer(void)
{
    answer_begin();
    fputs("{\"tx\":[", g_out);
    for (int i = 0; i < g_tx.n; i++) {
        if (i) fputc(',', g_out);
        put_b64(g_tx.frame[i], g_tx.len[i]);
        free(g_tx.frame[i]);
    }
    int64_t next = g_hello_at < g_tick_at ? g_hello_at : g_tick_at;
    if (g_render_at < next) next = g_render_at;
    fprintf(g_out, "],\"next\":%lld,\"drawn\":%s", (long long)(next - g_zero_ms), g_drawn ? "true" : "false");
    if (g_drawn) {
        fputs(",\"screen\":", g_out);
        put_screen();
    }
    if (g_image.restart_at && g_now_ms >= g_image.restart_at) fprintf(g_out, ",\"restart\":\"%s\"", g_image.version);
    fputs(",\"fault\":null}", g_out);
    answer_end();
    g_tx.n = 0;
    g_drawn = false;
}

// ---- screen: what the person sees ------------------------------------------------------------------------------

static const char *const ACTION[] = {
    [POD_A_NONE] = "none", [POD_A_CHIEF] = "chief", [POD_A_DECISION] = "decision", [POD_A_MODE] = "mode", [POD_A_FOLLOW] = "follow",
    [POD_A_PICK_APP] = "pick_app",
};
#define NAME_OF(names, v) ((unsigned)(v) < sizeof names / sizeof names[0] && names[v] ? names[v] : "?")
static const char *const STATE[] = {
    [POD_IDLE] = "idle", [POD_WORKING] = "working", [POD_ASKING] = "asking", [POD_DONE] = "done", [POD_OFFLINE] = "offline",
};
static void put_action(pod_action_t a)
{
    if ((unsigned)a < sizeof ACTION / sizeof ACTION[0] && ACTION[a]) fprintf(g_out, "\"%s\"", ACTION[a]);
    else fprintf(g_out, "\"action_%d\"", (int)a);   // a newer firmware's: the table above wants it
}

// Live's keys as they are drawn. green, seen and light: how much there is of the green, of its figure and of the ring, of 255.
static void put_keys(const pod_ui_t *u)
{
    static const char *const DEPTH[] = {[POD_KEY_UP] = "up", [POD_KEY_HALF] = "half", [POD_KEY_DOWN] = "down", [POD_KEY_RING] = "ring"};
    bool first = true;
    fputs(",\"keys\":{", g_out);
    for (int h = 0; h < u->frame.hit_count; h++) {
        const pod_hit_t *hit = &u->frame.hits[h];
        if (hit->action != POD_A_FOLLOW) continue;
        const pod_key_t k = pod_key_read(&g_scene, hit->x, hit->y);
        const pod_agent_t *a = pod_model_find(&u->model, hit->id);
        static const char *const PET[] = {"", "listens", "sends"};
        if (!first) fputc(',', g_out);
        first = false;
        put_str(hit->id, sizeof hit->id);
        fprintf(g_out, ":{\"green\":%u,\"lamp\":%u,\"is\":\"%s\",\"seen\":%u,\"works\":%s,\"light\":%u,\"pet\":\"%s\"}", k.green, k.lamp, DEPTH[k.depth], k.much, k.works ? "true" : "false", k.light, a ? PET[ph_live_pet(&u->model, a, g_scene_ms)] : "");
    }
    fputc('}', g_out);
    // The light that comes out under the plate's edge, in each column, above and below; and the shadow of that edge.
    enum { FIRST = 12, LOW = POD_LIVE_TOP + POD_LIVE_COLS * POD_LIVE_STEP };
    for (int top = 1; top >= 0; top--) {
        fprintf(g_out, ",\"%s\":[", top ? "above" : "below");
        for (int c = 0; c < POD_LIVE_COLS; c++) fprintf(g_out, "%s%u", c ? "," : "", pod_key_read_glow(&g_scene, FIRST + c * POD_KEY_W, top ? POD_LIVE_TOP : LOW, top));
        fputc(']', g_out);
    }
    fprintf(g_out, ",\"shade\":%u", pod_key_read_shade(&g_scene, POD_LIVE_TOP, true));
}

static void put_screen(void)
{
    const pod_ui_t *u = pro_app_test_pod();
    const pod_model_t *m = &u->model;
    const struct pod_chief *c = &m->chief;
    const bool mic = c->recording && !c->sending;
    // What Chief's light does, the large one or the small one, and the screen. `note` is Live's.
    fprintf(g_out, "{\"dark\":%s,\"mic\":%s,\"light\":\"%s\",\"page\":\"%s\",\"talk\":%s,\"volume\":%u,\"note\":",
            pro_app_asleep() ? "true" : "false", mic ? "true" : "false",
            c->recording && !c->direct[0] ? "listens" : c->thinking || (c->speaking && c->gap) ? "thinks" : c->speaking ? "speaks" : "rests",
            pod_ui_screen_name(u), c->talk ? "true" : "false", g_volume);
    put_str(c->recording ? c->direct : "", sizeof c->direct);
    fputs(",\"line\":", g_out);   // whom the talk is with on Live, what is awaited there, and the green tiles
    put_str(c->talk ? c->line : "", sizeof c->line);
    fprintf(g_out, ",\"awaits\":\"%s\",\"news\":[", !c->talk || !c->line[0] || !c->thinking ? "" : c->fresh ? "its voice" : "their words");
    for (int i = 0; i < m->news_count; i++) {
        if (i) fputc(',', g_out);
        put_str(m->news[i], ID_MAX);
    }
    fputs("],\"pins\":[", g_out);   // as they are kept
    for (int i = 0; i < g_pin_count; i++) {
        if (i) fputc(',', g_out);
        put_str(g_pins[i], sizeof g_pins[i]);
    }
    fputc(']', g_out);
    put_keys(u);
    fputs(",\"app\":", g_out);   // the one chosen in the line over Live
    put_str(u->nav.app, sizeof u->nav.app);
    fprintf(g_out, ",\"beeps\":%u,\"slides\":%s,\"lit\":", g_beeps, g_scene_slides ? "true" : "false");
    put_str(m->decisions.lit, sizeof m->decisions.lit);
    fputs(",\"rows\":[", g_out);
    for (int i = 0; i < m->decisions.rows; i++) {
        const decision_row_t *r = &m->decisions.row[i];
        fputs(i ? ",{\"id\":" : "{\"id\":", g_out);
        put_str(r->d.id, sizeof r->d.id);
        fprintf(g_out, ",\"y\":%d,\"urgent\":%s,\"green\":%s}", decisions_y(&m->decisions, i, (uint32_t)g_now_ms),
                r->d.urgent ? "true" : "false", r->green_ms ? "true" : "false");
    }
    fputs("],\"appShown\":", g_out);
    put_str(m->app_shown, sizeof m->app_shown);
    fputs(",\"apps\":[", g_out);
    for (int i = 0; i < m->app_count; i++) {
        fputs(i ? ",{\"id\":" : "{\"id\":", g_out);
        put_str(m->apps[i].id, sizeof m->apps[i].id);
        fprintf(g_out, ",\"count\":%d,\"agents\":[", m->apps[i].count);
        bool first = true;
        for (int k = 0; k < m->agent_count; k++) {
            const pod_agent_t *a = &m->agents[k];
            if (!pod_in_app(a, m->apps[i].id)) continue;
            fputs(first ? "{\"id\":" : ",{\"id\":", g_out);
            first = false;
            put_str(a->id, sizeof a->id);
            fputs(",\"name\":", g_out);
            put_str(a->name, sizeof a->name);
            // failed beside the state: a failed turn leaves the agent idle, and only the flag tells the two apart.
            fprintf(g_out, ",\"state\":\"%s\",\"failed\":%s}", NAME_OF(STATE, pod_model_eff(m, a)),
                    a->failed ? "true" : "false");
        }
        fputs("]}", g_out);
    }
    fputs("],\"hits\":[", g_out);
    for (int i = 0; i < u->frame.hit_count; i++) {
        const pod_hit_t *h = &u->frame.hits[i];
        fputs(i ? ",{\"action\":" : "{\"action\":", g_out);
        put_action(h->action);
        fprintf(g_out, ",\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d,\"arg\":%d,\"id\":", h->x, h->y, h->w, h->h, h->arg);
        put_str(h->id, sizeof h->id);
        fputc('}', g_out);
    }
    fputs("],\"runs\":[", g_out);
    for (int i = 0; i < g_scene.count; i++) {
        const ht_run_t *r = &g_scene.runs[i];
        const ht_rect_t b = ht_run_bounds(r);   // the box it paints, which a hit area is matched against
        fprintf(g_out, "%s{\"kind\":%d,\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d,\"colour\":%u", i ? "," : "", r->pro_kind,
                b.x, b.y, b.w, b.h, (unsigned)r->fg);
        if (r->pro_kind == K_TEXT) {
            fputs(",\"text\":", g_out);
            put_str(r->text, sizeof r->text);
        }
        fputc('}', g_out);
    }
    fputs("]}", g_out);
}

static void screen(void)
{
    answer_begin();
    put_screen();
    answer_end();
}

// ---- png: the scene rastered as pod_render.c does, in stored deflate blocks (no zlib) ---------------------------

static uint32_t crc32_of(uint32_t crc, const uint8_t *p, size_t n)
{
    static uint32_t table[256];
    if (!table[1])
        for (uint32_t i = 0; i < 256; i++) {
            uint32_t c = i;
            for (int k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320u ^ (c >> 1) : c >> 1;
            table[i] = c;
        }
    crc = ~crc;
    while (n--) crc = table[(crc ^ *p++) & 0xFF] ^ (crc >> 8);
    return ~crc;
}

static void be32(uint8_t *p, uint32_t v) { p[0] = (uint8_t)(v >> 24); p[1] = (uint8_t)(v >> 16); p[2] = (uint8_t)(v >> 8); p[3] = (uint8_t)v; }

static bool chunk(FILE *f, const char *type, const uint8_t *data, size_t n)
{
    uint8_t head[8];
    be32(head, (uint32_t)n);
    memcpy(head + 4, type, 4);
    uint8_t crc[4];
    be32(crc, crc32_of(crc32_of(0, head + 4, 4), data, n));
    return fwrite(head, 1, 8, f) == 8 && fwrite(data, 1, n, f) == n && fwrite(crc, 1, 4, f) == 4;
}

static bool write_png(const char *path)
{
    enum { W = HT_WIDTH, H = HT_HEIGHT, ROW = 1 + W * 3, STORED_MAX = 65535 };
    static uint16_t px[W * H];
    ht_raster(&g_scene, (ht_rect_t){0, 0, W, H}, px);
    const size_t raw_n = (size_t)ROW * H, blocks = (raw_n + STORED_MAX - 1) / STORED_MAX;
    const size_t z_n = 2 + raw_n + blocks * 5 + 4;
    uint8_t *raw = malloc(raw_n), *z = malloc(z_n);
    bool ok = raw && z;
    if (ok) {
        for (int y = 0; y < H; y++) {
            uint8_t *r = raw + (size_t)y * ROW;
            *r++ = 0;   // filter: none
            for (int x = 0; x < W; x++) {
                const unsigned v = px[y * W + x];
                *r++ = (uint8_t)((v >> 11) * 255 / 31);
                *r++ = (uint8_t)(((v >> 5) & 63) * 255 / 63);
                *r++ = (uint8_t)((v & 31) * 255 / 31);
            }
        }
        size_t o = 0;
        z[o++] = 0x78;   // deflate, 32 KB window, no preset dictionary
        z[o++] = 0x01;
        uint32_t a = 1, b = 0;
        for (size_t at = 0; at < raw_n;) {
            const size_t n = raw_n - at < STORED_MAX ? raw_n - at : STORED_MAX;
            z[o++] = at + n == raw_n;   // BFINAL on the last block; BTYPE 00, stored
            z[o++] = (uint8_t)n;
            z[o++] = (uint8_t)(n >> 8);
            z[o++] = (uint8_t)~n;
            z[o++] = (uint8_t)(~n >> 8);
            memcpy(z + o, raw + at, n);
            for (size_t i = 0; i < n; i++) {
                a = (a + raw[at + i]) % 65521;
                b = (b + a) % 65521;
            }
            o += n;
            at += n;
        }
        be32(z + o, b << 16 | a);
        uint8_t ihdr[13] = {0};
        be32(ihdr, W);
        be32(ihdr + 4, H);
        ihdr[8] = 8;   // bits per channel
        ihdr[9] = 2;   // RGB
        static const uint8_t sig[8] = {0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'};
        FILE *f = fopen(path, "wb");
        ok = f && fwrite(sig, 1, 8, f) == 8 && chunk(f, "IHDR", ihdr, sizeof ihdr) && chunk(f, "IDAT", z, z_n) &&
             chunk(f, "IEND", NULL, 0);
        if (f && fclose(f)) ok = false;
    }
    free(raw);
    free(z);
    return ok;
}

// ---- commands -------------------------------------------------------------------------------------------------

static const cJSON *item(const cJSON *c, const char *key) { return cJSON_GetObjectItemCaseSensitive(c, key); }

static void touch_point(const cJSON *p, int64_t at)
{
    const cJSON *down = cJSON_GetArrayItem(p, 0), *x = cJSON_GetArrayItem(p, 1), *y = cJSON_GetArrayItem(p, 2),
                *ms = cJSON_GetArrayItem(p, 3);
    if (cJSON_GetArraySize(p) != 4 || !cJSON_IsNumber(x) || !cJSON_IsNumber(y) || !cJSON_IsNumber(ms) ||
        !(cJSON_IsBool(down) || cJSON_IsNumber(down)))
        fail("a touch point is [down, x, y, ms]");
    // Each point at its own time, within the command: never before the clock, never after `at`.
    int64_t t = g_zero_ms + (int64_t)ms->valuedouble;
    if (t > at) t = at;
    move_to(t);
    static pro_touch_t finger;
    const bool on = cJSON_IsTrue(down) || (cJSON_IsNumber(down) && down->valuedouble != 0);
    pro_touch_feed(&finger, on ? PRO_TOUCH_ONE : PRO_TOUCH_NONE, x->valueint, y->valueint);
    render();
}

static void timed(const cJSON *c, const cJSON *at_item)
{
    if (!cJSON_IsNumber(at_item)) fail("a command needs \"at\"");
    int64_t at = g_zero_ms + (int64_t)at_item->valuedouble;
    if (at < g_now_ms) at = g_now_ms;   // the clock is monotonic
    const cJSON *touch = item(c, "touch"), *host = item(c, "host"), *rx = item(c, "rx"), *button = item(c, "button"),
                *pcm = item(c, "pcm"), *p = NULL;
    if (touch && !cJSON_IsArray(touch)) fail("touch is a list of points");
    cJSON_ArrayForEach(p, touch) touch_point(p, at);
    move_to(at);
    const cJSON *speaker = item(c, "speaker");
    if (speaker) {
        if (!cJSON_IsBool(speaker)) fail("speaker is a bool");
        g_speaker = cJSON_IsTrue(speaker);
        if (!g_speaker) audio_silence();
    }
    const cJSON *room = item(c, "room");
    if (room) {
        if (!cJSON_IsBool(room)) fail("room is a bool");
        g_room = cJSON_IsTrue(room);
    }
    const cJSON *settling = item(c, "settling"), *supply = item(c, "supply");
    if (settling) g_settling = cJSON_IsTrue(settling);
    if (supply) {   // [mV, the volume it bears, a clip took the power]
        if (cJSON_GetArraySize(supply) != 3) fail("supply is [mv, volume, took]");
        g_supply.mv = (unsigned)cJSON_GetArrayItem(supply, 0)->valueint;
        g_supply.volume = (unsigned)cJSON_GetArrayItem(supply, 1)->valueint;
        g_supply.took = cJSON_IsTrue(cJSON_GetArrayItem(supply, 2));
    }
    if (host) {
        if (!cJSON_IsBool(host)) fail("host is a bool");
        g_host = cJSON_IsTrue(host);
    }
    if (rx) {
        if (!cJSON_IsString(rx)) fail("rx is base64");
        size_t n;
        uint8_t *bytes = b64_decode(rx->valuestring, &n);
        link_read(bytes, n);
        free(bytes);
    }
    if (button) {
        if (cJSON_IsString(button) && !strcmp(button->valuestring, "press")) pro_app_button_press();
        else if (cJSON_IsString(button) && !strcmp(button->valuestring, "hold")) pro_app_button_hold();
        else fail("button is \"press\" or \"hold\"");
        render();
    }
    if (pcm) {
        if (!cJSON_IsString(pcm)) fail("pcm is base64");
        size_t n;
        uint8_t *bytes = b64_decode(pcm->valuestring, &n);
        rec_pcm(bytes, n);
        free(bytes);
        render();
    }
    run_due(at, true);
    answer();
}

static void command(const cJSON *c)
{
    const cJSON *probe = item(c, "probe"), *png = item(c, "png");
    if (cJSON_IsString(probe) && !strcmp(probe->valuestring, "asan")) {
        // A read past a heap block in the middle of an answer, as a fault in the firmware `screen` calls would be, for
        // the sim's own test of the fault line.
        answer_begin();
        fputs("{\"stack\":[", g_out);
        char *volatile block = malloc(8);
        volatile char past = block[8];
        (void)past;
        free(block);
    } else if (cJSON_IsString(probe) && !strcmp(probe->valuestring, "delay")) {
        vTaskDelay(1);   // a sleep outside the hello task, for the sim's own test of its named fault
    } else if (cJSON_IsString(probe) && !strcmp(probe->valuestring, "task")) {
        xTaskCreate(g_hello_fn, "hello", 4096, g_hello_arg, 5, NULL);   // a second task, as above
    } else if (cJSON_IsTrue(item(c, "screen"))) {
        screen();
    } else if (cJSON_IsString(png)) {
        const bool ok = write_png(png->valuestring);
        answer_begin();
        fprintf(g_out, "{\"png\":%s}", ok ? "true" : "false");
        answer_end();
    } else {
        timed(c, item(c, "at"));
    }
}

void app_main(void);

// pro_sim [dark] [greet=<base64>] [random=<n>] [sends=<ms>] [version=<x.y.z> [updated]]: sends: what the last of a recording takes. dark: the side button is held from the start. greet: a computer is on the cable and
// answers the Pro's first hello with these bytes. random: where esp_random counts from, for a Pro that has started again: its
// recordings are numbered by it, and a real one never gives a number twice. version: what it runs, and so it takes images; updated: for the
// first time. An answer with `restart` asks for the start of the image that it took.
int main(int argc, char **argv)
{
    __sanitizer_set_death_callback(on_sanitizer_death);
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "dark")) g_boot_dark = true;
        else if (!strncmp(argv[i], "greet=", 6)) g_greeting = argv[i] + 6;
        else if (!strncmp(argv[i], "random=", 7)) g_random = (uint32_t)strtoul(argv[i] + 7, NULL, 0);
        else if (!strncmp(argv[i], "version=", 8)) g_version = argv[i] + 8;
        else if (!strcmp(argv[i], "updated")) g_updated = true;
        else if (!strncmp(argv[i], "sends=", 6)) g_send_ms = atoi(argv[i] + 6);
        else if (!strncmp(argv[i], "pins=", 5)) for (char *id = strtok(argv[i] + 5, ","); id && g_pin_count < CFG_PINS_MAX; id = strtok(NULL, ",")) snprintf(g_pins[g_pin_count++], CFG_PIN_BYTES, "%s", id);
        else fail("pro_sim [dark] [greet=<base64>] [random=<n>] [sends=<ms>] [version=<x.y.z> [updated]] [pins=<id,id>]");
    }
    g_host = g_greeting != NULL;
    g_booting = true;
    app_main();
    g_booting = false;
    if (g_greeting) run_due(g_now_ms + 10, true);   // the greeting is in before the first command
    g_zero_ms = g_now_ms;
    char *line = NULL;
    size_t cap = 0;
    while (getline(&line, &cap, stdin) > 0) {
        cJSON *c = cJSON_Parse(line);
        if (!cJSON_IsObject(c)) fail("a command is one JSON object a line");
        command(c);
        cJSON_Delete(c);
    }
    free(line);
    return 0;
}
