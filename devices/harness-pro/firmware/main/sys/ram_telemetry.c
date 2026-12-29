#include "ram_telemetry.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "cJSON.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "driver/temperature_sensor.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "cable/cable_link.h"

static const char *TAG = "ram";

#define APP_INTERNAL_CAPS (MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT)
#define APP_PSRAM_CAPS    (MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)

static bool s_initialized;
static volatile uint32_t s_json_fallback_count;
static volatile uint64_t s_json_fallback_bytes;
static volatile uint32_t s_psram_failure_count;
static volatile uint64_t s_psram_failure_bytes;
static uint32_t s_periodic_count;

static void note_psram_failure(const char *owner, size_t bytes)
{
    __atomic_fetch_add(&s_psram_failure_count, 1, __ATOMIC_RELAXED);
    __atomic_fetch_add(&s_psram_failure_bytes, (uint64_t)bytes, __ATOMIC_RELAXED);
    ESP_LOGE(TAG, "PSRAM allocation failed owner=%s bytes=%u",
             owner ? owner : "unknown", (unsigned)bytes);
}

static void *cjson_psram_malloc(size_t bytes)
{
    void *ptr = heap_caps_malloc(bytes, APP_PSRAM_CAPS);
    if (ptr) return ptr;

    __atomic_fetch_add(&s_json_fallback_count, 1, __ATOMIC_RELAXED);
    __atomic_fetch_add(&s_json_fallback_bytes, (uint64_t)bytes, __ATOMIC_RELAXED);
    return heap_caps_malloc(bytes, APP_INTERNAL_CAPS);
}

static void cjson_heap_free(void *ptr)
{
    free(ptr);
}

void ram_telemetry_init(void)
{
    if (s_initialized) return;
    cJSON_Hooks hooks = {
        .malloc_fn = cjson_psram_malloc,
        .free_fn = cjson_heap_free,
    };
    cJSON_InitHooks(&hooks);
    s_initialized = true;
}

void *ram_psram_alloc(size_t bytes, const char *owner)
{
    void *ptr = heap_caps_malloc(bytes, APP_PSRAM_CAPS);
    if (!ptr && bytes) note_psram_failure(owner, bytes);
    return ptr;
}

static void log_task_stack(const char *name)
{
    TaskHandle_t task = xTaskGetHandle(name);
    if (!task) return;
    ESP_LOGI(TAG, "STACK task=%s free_min=%u B",
             name, (unsigned)uxTaskGetStackHighWaterMark(task));
}

// The RAM line, with the field measures when they are given (the alive tag's).
static void log_ram_line(const char *tag, const field_measures_t *measures)
{
    const ram_values_t v = {
        .int_free = (uint32_t)heap_caps_get_free_size(APP_INTERNAL_CAPS),
        .int_min = (uint32_t)heap_caps_get_minimum_free_size(APP_INTERNAL_CAPS),
        .int_largest = (uint32_t)heap_caps_get_largest_free_block(APP_INTERNAL_CAPS),
        .psram_free = (uint32_t)heap_caps_get_free_size(APP_PSRAM_CAPS),
        .psram_largest = (uint32_t)heap_caps_get_largest_free_block(APP_PSRAM_CAPS),
        .json_fallbacks = __atomic_load_n(&s_json_fallback_count, __ATOMIC_RELAXED),
        .psram_failures = __atomic_load_n(&s_psram_failure_count, __ATOMIC_RELAXED),
        .json_fallback_bytes = __atomic_load_n(&s_json_fallback_bytes, __ATOMIC_RELAXED),
        .psram_failure_bytes = __atomic_load_n(&s_psram_failure_bytes, __ATOMIC_RELAXED),
        .task = pcTaskGetName(NULL),
        .stack_free_min = (uint32_t)uxTaskGetStackHighWaterMark(NULL),
    };
    char line[CABLE_LOG_LINE_MAX];
    ram_line(line, sizeof line, tag, &v, measures);
    ESP_LOGI(TAG, "%s", line);
}

void ram_telemetry_checkpoint(const char *tag) { log_ram_line(tag, NULL); }

bool ram_telemetry_die_tenths(int32_t *tenths)
{
    static temperature_sensor_handle_t s_tsens;
    if (!s_tsens) {
        const temperature_sensor_config_t cfg = TEMPERATURE_SENSOR_CONFIG_DEFAULT(-10, 80);
        if (temperature_sensor_install(&cfg, &s_tsens) != ESP_OK) { s_tsens = NULL; return false; }
        if (temperature_sensor_enable(s_tsens) != ESP_OK) { temperature_sensor_uninstall(s_tsens); s_tsens = NULL; return false; }
    }
    float c;
    if (temperature_sensor_get_celsius(s_tsens, &c) != ESP_OK) return false;
    *tenths = (int32_t)(c * 10.0f + (c < 0 ? -0.5f : 0.5f));
    return true;
}

void ram_telemetry_periodic(const char *tag, const field_measures_t *measures)
{
    field_measures_t m;
    if (measures) {
        m = *measures;
        m.die_ok = ram_telemetry_die_tenths(&m.die_tenths);
        measures = &m;
    }
    log_ram_line(tag, measures);
    if (measures) {
        char line[CABLE_LOG_LINE_MAX];
        glass_line(line, sizeof line, measures);
        ESP_LOGI(TAG, "%s", line);
    }
    if (++s_periodic_count % 10 != 0) return;

    // Every long-lived task; one not running (a Max has no ptt) is skipped. The voice tasks and the beep's run from the
    // first recording or chime on (#5478).
    static const char *const tasks[] = {
        "pro_render",
        "pro_touch",
        "ptt",
        "cable_link",
        "cable_tx",
        "cable_hello",
        "beep",
        "voice_capture",
        "voice_send",
    };
    for (size_t i = 0; i < sizeof(tasks) / sizeof(tasks[0]); i++) log_task_stack(tasks[i]);
}
