// Harness Max M0 entry point: the coprocessor held, the board described, the I2C bus, the glass, then one render task
// that shows Not connected, puts a dot under the finger, sweeps the light once and logs a heartbeat every 10 s. Every
// decision is in app/max_m0.c and app/max_m0_scene.c (host-tested); this file polls, presents and logs.
#include <inttypes.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

#include "board_max.h"
#include "max_display.h"
#include "max_i2c.h"
#include "max_m0.h"
#include "max_m0_scene.h"
#include "max_turn.h"
#include "pins_max.h"
#include "pro_display.h"
#include "pro_frame.h"

#include "esp_attr.h"
#include "esp_chip_info.h"
#include "esp_err.h"
#include "esp_flash.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_psram.h"
#include "esp_task_wdt.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "sdkconfig.h"

static const char *TAG = "max";

#if defined(CONFIG_SPIRAM_MODE_HEX)
#define PSRAM_MODE "hex"
#elif defined(CONFIG_SPIRAM_MODE_OCT)
#define PSRAM_MODE "octal"
#else
#define PSRAM_MODE "quad"
#endif

#define RENDER_STACK 24576
#define POLL_MS 10

// A/B scenes, as the Pro's render task: the one on the glass and the next. PSRAM, internal RAM is kept for the strips.
static EXT_RAM_BSS_ATTR ht_scene_t s_scene[2];

static uint32_t now_ms(void) { return (uint32_t)(esp_timer_get_time() / 1000); }

// Numbers only, so the bench can read the module facts the boot depends on from the log.
static void describe_chip(void)
{
    esp_chip_info_t chip;
    esp_chip_info(&chip);
    uint32_t flash = 0;
    if (esp_flash_get_size(NULL, &flash) != ESP_OK) flash = 0;
    ESP_LOGI(TAG, "chip=esp32p4 rev=v%u.%u cores=%u flash=%" PRIu32 "MB psram=%uKB psram_mode=%s psram_mhz=%d",
             (unsigned)(chip.revision / 100), (unsigned)(chip.revision % 100), (unsigned)chip.cores,
             flash / (1024 * 1024), (unsigned)(esp_psram_get_size() / 1024), PSRAM_MODE, CONFIG_SPIRAM_SPEED);
}

// Paint next over prev (NULL: the whole glass). Only a present that pushed pixels is a frame for the heartbeat.
static void present(const ht_scene_t *prev, const ht_scene_t *next, max_m0_beat_t *beat)
{
    const int64_t started = esp_timer_get_time();
    uint32_t pushed_px = 0;
    const uint32_t raster_us = pro_frame_present(prev, next, &pushed_px);
    const uint32_t frame_us = (uint32_t)(esp_timer_get_time() - started);
    if (pushed_px) max_m0_beat_frame(beat, raster_us, frame_us);
}

static void heartbeat(max_m0_beat_t *beat)
{
    const max_m0_vitals_t vitals = {
        .up_s = (uint32_t)(esp_timer_get_time() / 1000000),
        .heap_kb = (uint32_t)(heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / 1024),
        .heap_min_kb = (uint32_t)(heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL) / 1024),
        .psram_kb = (uint32_t)(heap_caps_get_free_size(MALLOC_CAP_SPIRAM) / 1024),
        .psram_min_kb = (uint32_t)(heap_caps_get_minimum_free_size(MALLOC_CAP_SPIRAM) / 1024),
        .touch_addr = max_display_touch_addr(),
    };
    char line[192];   // the longest line, every number at its widest, is under 180 bytes
    max_m0_beat_line(beat, &vitals, line, sizeof line);
    ESP_LOGI(TAG, "%s", line);
}

static void render(void *arg)
{
    (void)arg;
    // Under the task watchdog: a render task that stops turning (a blocked panel call) reboots, not a frozen glass.
    ESP_ERROR_CHECK(esp_task_wdt_add(NULL));
    max_m0_touch_t touch = {0};
    max_m0_sweep_t sweep = {0};
    max_m0_beat_t beat = {0};
    int front = 0;
    max_m0_scene(&s_scene[front], NULL);
    present(NULL, &s_scene[front], &beat);
    for (;;) {
        ESP_ERROR_CHECK(esp_task_wdt_reset());
        int x = 0, y = 0;
        const pro_touch_sample_t sample = pro_touch_poll(&x, &y);
        const max_m0_touch_event_t event = max_m0_touch(&touch, sample, x, y);
        if (event == MAX_M0_TOUCH_DOWN) {
            int px, py;
            max_turn_point(x, y, &px, &py);
            ESP_LOGI(TAG, "touch x=%d y=%d panel=%d,%d", x, y, px, py);
        }
        if (event != MAX_M0_TOUCH_SAME) {
            max_m0_scene(&s_scene[front ^ 1], &(max_m0_dot_t){touch.x, touch.y});
            present(&s_scene[front], &s_scene[front ^ 1], &beat);
            front ^= 1;
        }
        uint8_t level;
        if (max_m0_sweep(&sweep, now_ms(), &level)) {
            pro_display_set_brightness(level);
            ESP_LOGI(TAG, "backlight %u", (unsigned)level);
        }
        if (max_m0_beat_due(&beat, now_ms())) heartbeat(&beat);
        vTaskDelay(pdMS_TO_TICKS(POLL_MS));
    }
}

void app_main(void)
{
    const bool held = board_max_hold_coprocessor();   // the unused coprocessor stays in reset from the first instant
    board_max_describe(held);
    describe_chip();

    // One I2C bus carries the touch controller and the display board's MCU, which powers the panel. The panel driver
    // opens port 1 itself and reuses a bus that is already there, so the bus comes up first. The I2C driver logs why a
    // bus would not come up; this line says which.
    if (!max_i2c_bus()) {
        ESP_LOGE(TAG, "I2C bus %d not up (SDA %d, SCL %d)", MAX_I2C_PORT, MAX_I2C_SDA, MAX_I2C_SCL);
        abort();
    }

    pro_display_init();

    if (xTaskCreatePinnedToCore(render, "max_render", RENDER_STACK, NULL, 5, NULL, 1) != pdPASS) {
        ESP_LOGE(TAG, "render task not started (stack %d B)", RENDER_STACK);
        abort();
    }
}
