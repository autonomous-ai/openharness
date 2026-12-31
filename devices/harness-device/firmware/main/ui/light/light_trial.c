#include "ui/light/light_trial.h"

#include <math.h>
#include <stdatomic.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "pod/home/ph.h"
#include "ui/light/round_light.h"

static const char *TAG = "light";
enum { LASTS_MS = 10 * 60 * 1000 };

typedef enum { REST, SPEAKS, LISTENS, RUNS_OUT, THINKS, SENT, GONE } does_t;
static const struct { does_t does; const char *name; uint32_t ms; } TALK[] = {
    {REST, "rest", 6000}, {SPEAKS, "speaks", 5000}, {LISTENS, "listens", 5000}, {RUNS_OUT, "runs-out", 4000}, {THINKS, "thinks", 4000},
    {SPEAKS, "speaks", 3000}, {LISTENS, "listens", 3000}, {THINKS, "thinks", 2000}, {SENT, "sent", CHIEF_SENT_MS}, {REST, "rest", 3000}, {GONE, "gone", 3000}};
enum { PARTS = sizeof TALK / sizeof *TALK };

static atomic_bool taken, ended;
static int part = -1;
static uint32_t began, part_at;
static struct { uint32_t n, raster, raster_max, frame, frame_max, misses, misses_max; } sum;

static void make(void *arg)
{
    (void)arg;
    const int64_t from = esp_timer_get_time();
    round_light_make();
    ESP_LOGI(TAG, "made in %lu ms, stack_free=%u", (unsigned long)((esp_timer_get_time() - from) / 1000), (unsigned)uxTaskGetStackHighWaterMark(NULL));
    vTaskDelete(NULL);
}

void light_trial_start(void)
{
    if (!round_light_take()) { ESP_LOGE(TAG, "no memory for it: the dial is as always"); return; }
    ESP_LOGI(TAG, "taken: half a ring in %s, int_free=%u int_largest=%u psram_free=%u", round_light_fast() ? "the chip" : "PSRAM",
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL), (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL), (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
    // On the core that does not draw, beneath all that the dial does there.
    if (xTaskCreatePinnedToCore(make, "light_make", 8192, NULL, 1, NULL, 0) != pdPASS) { ESP_LOGE(TAG, "no task to make it: the dial is as always"); return; }
    atomic_store(&taken, true);
}

bool light_trial_on(void) { return atomic_load(&taken) && !atomic_load(&ended) && round_light_ready(); }
bool light_trial_end(void)
{
    if (!light_trial_on() || atomic_exchange(&ended, true)) return false;
    ESP_LOGI(TAG, "ended: the dial is as always");
    return true;
}

static void tell(void)
{
    if (!sum.n) return;
    ESP_LOGI(TAG, "%s n=%lu ms=%lu raster_avg_us=%lu raster_max_us=%lu frame_avg_us=%lu frame_max_us=%lu misses_avg=%lu misses_max=%lu "
             "int_free=%u int_min=%u int_largest=%u psram_free=%u stack_free=%u",
             TALK[part].name, (unsigned long)sum.n, (unsigned long)TALK[part].ms, (unsigned long)(sum.raster / sum.n), (unsigned long)sum.raster_max,
             (unsigned long)(sum.frame / sum.n), (unsigned long)sum.frame_max, (unsigned long)(sum.misses / sum.n), (unsigned long)sum.misses_max,
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL), (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL),
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL), (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM), (unsigned)uxTaskGetStackHighWaterMark(NULL));
    memset(&sum, 0, sizeof sum);
}

// A made-up voice: words, and the short pauses between them.
static int voice(uint32_t now)
{
    const float t = (now % 600000) * .001f, words = sinf(t * 2.1f) + .55f;
    return words <= 0 ? 0 : (int)(100 * words / 1.55f * (.35f + .65f * fabsf(sinf(t * 7.3f) * cosf(t * 4.1f))));
}

void light_trial_ask(uint32_t now)
{
    if (part < 0) { part = 0; began = part_at = now; }
    if (now - began >= LASTS_MS) (void)light_trial_end();
    if (now - part_at >= TALK[part].ms) {
        tell();
        part = (part + 1) % PARTS;
        part_at = now;
    }
    const uint32_t age = now - part_at;
    switch (TALK[part].does) {
    case REST: ph_light(NULL, now, PH_LIGHT_IDLE, 0, 0); break;
    case SPEAKS: ph_light(NULL, now, PH_LIGHT_SPEAK, voice(now), 100); break;
    case LISTENS: ph_light(NULL, now, PH_LIGHT_LISTEN, voice(now), 100); break;
    case RUNS_OUT: ph_light(NULL, now, PH_LIGHT_LISTEN, 0, 100 - (int)(age * 100 / TALK[part].ms)); break;
    case THINKS: ph_light(NULL, now, PH_LIGHT_THINK, 0, 0); break;
    case SENT: ph_sent_light(NULL, now, age); break;
    case GONE: ph_off_light(NULL, now, age); break;
    }
}

void light_trial_count(uint32_t raster_us, uint32_t frame_us, uint32_t misses)
{
    sum.n++;
    sum.raster += raster_us;
    sum.frame += frame_us;
    sum.misses += misses;
    if (raster_us > sum.raster_max) sum.raster_max = raster_us;
    if (frame_us > sum.frame_max) sum.frame_max = frame_us;
    if (misses > sum.misses_max) sum.misses_max = misses;
}
