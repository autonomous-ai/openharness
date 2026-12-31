// What the Chief copy asks of today's firmware and of the board under it, for the host: a clock that a test sets, no tasks, and nobody on the cable
// but what a test reads of `chief_host_sent`. Built with chief_build.h, as the copy is.
#include <assert.h>
#include <stdlib.h>
#include <string.h>

#include "app/frame_stats.h"
#include "app/pro_app.h"
#include "app/pro_touch.h"
#include "board/board.h"
#include "board/power.h"
#include "cable/cable_link.h"
#include "cable/cable_machines.h"
#include "cable/hello_pace.h"
#include "display/touch_health.h"
#include "esp_app_desc.h"
#include "esp_heap_caps.h"
#include "esp_random.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "pro_frame.h"
#include "sys/config_store.h"
#include "sys/cpu_load.h"
#include "sys/device_mac.h"
#include "sys/fw_update.h"
#include "sys/ram_telemetry.h"

uint32_t chief_host_ms;
bool chief_host_speaks;        // the speaker still reads a clip
bool chief_host_here = true;   // a computer is at the port
char chief_host_sent[8192];    // the last message
unsigned chief_host_sends;

int64_t esp_timer_get_time(void) { return (int64_t)chief_host_ms * 1000; }
uint32_t esp_random(void) { static uint32_t n; return ++n; }
const esp_app_desc_t *esp_app_get_description(void) { static const esp_app_desc_t d = {.version = "0.0.0"}; return &d; }
size_t heap_caps_get_free_size(unsigned caps) { (void)caps; return 0; }
size_t heap_caps_get_largest_free_block(unsigned caps) { (void)caps; return 0; }
void heap_caps_free(void *p) { free(p); }
void *ram_psram_alloc(size_t n, const char *owner) { (void)owner; return malloc(n); }

struct host_mutex { int held; };
SemaphoreHandle_t xSemaphoreCreateMutex(void) { return calloc(1, sizeof(struct host_mutex)); }
SemaphoreHandle_t xSemaphoreCreateRecursiveMutex(void) { return xSemaphoreCreateMutex(); }
BaseType_t xSemaphoreTake(SemaphoreHandle_t m, TickType_t wait) { (void)wait; assert(!m->held); m->held = 1; return pdTRUE; }
BaseType_t xSemaphoreGive(SemaphoreHandle_t m) { assert(m->held); m->held = 0; return pdTRUE; }
BaseType_t xSemaphoreTakeRecursive(SemaphoreHandle_t m, TickType_t wait) { (void)wait; m->held++; return pdTRUE; }
BaseType_t xSemaphoreGiveRecursive(SemaphoreHandle_t m) { assert(m->held); m->held--; return pdTRUE; }
BaseType_t xTaskCreate(TaskFunction_t fn, const char *name, uint32_t stack, void *arg, unsigned prio, TaskHandle_t *out)
{ (void)fn; (void)name; (void)stack; (void)arg; (void)prio; (void)out; return pdFALSE; }
BaseType_t xTaskCreatePinnedToCore(TaskFunction_t fn, const char *name, uint32_t stack, void *arg, unsigned prio, TaskHandle_t *out, int core)
{ (void)core; return xTaskCreate(fn, name, stack, arg, prio, out); }
void vTaskDelete(TaskHandle_t t) { (void)t; }
void vTaskDelay(TickType_t t) { (void)t; }
uint32_t ulTaskNotifyTake(BaseType_t clear, TickType_t wait) { (void)clear; (void)wait; return 0; }
BaseType_t xTaskNotifyGive(TaskHandle_t t) { (void)t; return pdPASS; }
uint32_t uxTaskGetStackHighWaterMark(TaskHandle_t t) { (void)t; return 0; }
esp_err_t esp_task_wdt_add(void *t) { (void)t; return ESP_OK; }
esp_err_t esp_task_wdt_reset(void) { return ESP_OK; }

// Today's own, by the same names.
bool cable_link_host_present(void) { return chief_host_here; }
bool cable_link_send(uint8_t type, const uint8_t *payload, size_t n)
{
    if (type != CABLE_TYPE_JSON || n >= sizeof chief_host_sent) return true;
    memcpy(chief_host_sent, payload, n);
    chief_host_sent[n] = 0;
    chief_host_sends++;
    return true;
}
bool cable_link_start(cable_frame_cb cb, cable_tick_cb tick, void *ctx) { (void)cb; (void)tick; (void)ctx; return false; }
void cable_machines_init(cable_machines_t *m) { memset(m, 0, sizeof *m); }
void cable_machines_clear(cable_machines_t *m) { cable_machines_init(m); }
void cable_machines_begin(cable_machines_t *m) { (void)m; }
bool cable_machines_add(cable_machines_t *m, const char *id, const char *name, const char *state, bool local)
{ (void)m; (void)id; (void)name; (void)state; (void)local; return false; }
bool cable_machines_end(cable_machines_t *m, const char *selected) { (void)m; (void)selected; return false; }
bool cable_machines_update(cable_machines_t *m, const char *id, const char *name, const char *state, bool local)
{ (void)m; (void)id; (void)name; (void)state; (void)local; return false; }
const cable_machine_t *cable_machines_find(const cable_machines_t *m, const char *id) { (void)m; (void)id; return NULL; }
bool hello_pace_due(hello_pace_t *p, int64_t now, bool host, bool session) { (void)p; (void)now; (void)host; (void)session; return false; }
const board_t *board(void) { static const board_t b = {.name = "host"}; return &b; }
bool device_mac_str(char *out, size_t cap) { if (cap) out[0] = 0; return false; }
bool fw_update_active(void) { return false; }
void fw_update_slice(const uint8_t *data, size_t n) { (void)data; (void)n; }
uint8_t config_load_brightness(void) { return 255; }
void config_save_brightness(uint8_t level) { (void)level; }
bool config_load_muted(void) { return true; }
bool config_save_muted(bool muted) { (void)muted; return true; }
void config_load_voicelang(char *out, size_t cap) { if (cap) out[0] = 0; }
bool audio_capture_start(void) { return false; }
bool audio_capture_init(void) { return false; }
int audio_capture_read(uint8_t *buf, int len) { (void)buf; (void)len; return -1; }
void audio_capture_stop(void) {}
uint32_t audio_capture_overruns(void) { return 0; }

// The speaker.
void audio_beep(void) {}
bool audio_beep_active(void) { return false; }
bool audio_speak(const int16_t *samples, uint32_t count, bool whole) { (void)samples; (void)count; (void)whole; return false; }
void audio_speak_more(uint32_t count, bool whole) { (void)count; (void)whole; }
void audio_speech_volume(unsigned percent) { (void)percent; }
bool audio_speech_ready(void) { return false; }
bool audio_supply(unsigned *mv, unsigned *volume, bool *took_power) { (void)mv; (void)volume; (void)took_power; return false; }
bool audio_speaking(void) { return chief_host_speaks; }
bool audio_played(void) { return false; }
bool audio_speech_waits(void) { return false; }
unsigned audio_speech_level(void) { return 0; }
void audio_silence(void) {}

// What only the Pro's own tasks call, which the dial never starts: its linker drops them, and this one does not.
void pro_display_power(bool on) { (void)on; abort(); }
void pro_frame_init(void) { abort(); }
uint32_t pro_frame_present(const ht_scene_t *was, const ht_scene_t *now, uint32_t *pushed_px) { (void)was; (void)now; (void)pushed_px; abort(); }
void pro_touch_stats(pro_touch_stats_t *out) { (void)out; abort(); }
void touch_health_stats(touch_health_stats_t *out) { (void)out; abort(); }
void touch_health_watch(uint32_t now) { (void)now; abort(); }
void cpu_load_sample(cpu_snapshot_t *out) { (void)out; abort(); }
void power_read_supply(void) { abort(); }
void ram_telemetry_periodic(const char *tag, const field_measures_t *m) { (void)tag; (void)m; abort(); }
cable_link_stats_t cable_link_stats(void) { abort(); }
void cable_link_sender(cable_sender_t who) { (void)who; abort(); }
void cable_link_sender_max_take(uint32_t out[CABLE_SENDERS]) { (void)out; abort(); }
uint32_t cable_link_send_max_take(void) { abort(); }
bool fw_was_updated(char *out, size_t cap) { (void)out; (void)cap; abort(); }
