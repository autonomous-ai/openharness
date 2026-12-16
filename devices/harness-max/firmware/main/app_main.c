// Harness Max entry point: the coprocessor held, the board described, the settings, the I2C bus, the glass, the Pro's
// recorder and the chime, the app (app/max_app.c: the render and touch tasks and the callbacks the cable makes), then
// the Pro's cable over the USB-Serial-JTAG port, and a freshly installed image confirmed as the Pro confirms its own.
#include <inttypes.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

#include "app/pro_voice.h"
#include "audio/audio_capture.h"
#include "board_max.h"
#include "cable/pro_cable.h"
#include "max_app.h"
#include "max_i2c.h"
#include "pins_max.h"
#include "pod/pod_model.h"
#include "pro_app_api.h"
#include "pro_display.h"
#include "sys/config_store.h"
#include "sys/fw_update.h"
#include "pro_canvas.h"   // ht_pro_24, the hold line's face
#include "pro_frame.h"
#include "sys/last_words.h"
#include "sys/ram_telemetry.h"

#include "esp_chip_info.h"
#include "esp_err.h"
#include "esp_flash.h"
#include "esp_log.h"
#include "esp_psram.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "sdkconfig.h"

static const char *TAG = "max";

// Numbers only, so the bench can read the module facts the boot depends on from the log. psram_mode is hex, the P4's
// one PSRAM line mode in IDF 5.5.4 (CONFIG_SPIRAM_MODE_HEX).
static void describe_chip(void)
{
    esp_chip_info_t chip;
    esp_chip_info(&chip);
    uint32_t flash = 0;
    if (esp_flash_get_size(NULL, &flash) != ESP_OK) flash = 0;
    ESP_LOGI(TAG, "chip=esp32p4 rev=v%u.%u cores=%u flash=%" PRIu32 "MB psram=%uKB psram_mode=hex psram_mhz=%d",
             (unsigned)(chip.revision / 100), (unsigned)(chip.revision % 100), (unsigned)chip.cores,
             flash / (1024 * 1024), (unsigned)(esp_psram_get_size() / 1024), CONFIG_SPIRAM_SPEED);
}

void app_main(void)
{
    const bool held = board_max_hold_coprocessor();   // the unused coprocessor stays in reset from the first instant
    board_max_hold_amp();   // the speaker off until a chime raises it; audio_beep_init checks the pin (max_audio.c)
    // cJSON's nodes and strings in PSRAM first, before any task can parse a frame: with plain malloc each small one
    // went to internal RAM, beside the DMA strips, and the RAM line's json_fb counted nothing (#5476).
    ram_telemetry_init();
    last_words_boot();   // before the first log line, so the previous boot's ring is read, not overwritten
    // The boot-loop guard (#5470), before anything that could be what keeps crashing: boot.fallback does not return.
    const bool hold = fw_boot_guard() == BG_HOLD;
    board_max_describe(held);
    describe_chip();
    config_store_init();   // the stored brightness, and the settings pro_cable reports

    // One I2C bus carries the touch controller and the display board's MCU, which powers the panel. The panel driver
    // opens port 1 itself and reuses a bus that is already there, so the bus comes up first. The I2C driver logs why a
    // bus would not come up; this line says which.
    if (!max_i2c_bus()) {
        ESP_LOGE(TAG, "I2C bus %d not up (SDA %d, SCL %d)", MAX_I2C_PORT, MAX_I2C_SDA, MAX_I2C_SCL);
        abort();
    }

    pro_display_init();
    if (hold) {   // no image to fall back to: one plain line, no app, until a power-on clears the count
        pro_frame_hold_line("Restart failed. Unplug and plug in.", &ht_pro_24);
        for (;;) vTaskDelay(portMAX_DELAY);
    }
    // The recorder's ring, tasks and mic while the heap is whole and no task can reach it, where the Pro starts them.
    if (!pro_voice_init()) ESP_LOGE(TAG, "recorder not started");
    audio_beep_init();   // the chime's DAC half and task; on failure it logs once and audio_beep stays a no-op
    pro_app_set_brightness(config_load_brightness());   // the stored level (220 when none), logged as the daemon's are
    pod_model_random(esp_random);   // each turn draws the chef or the builder (pod_agent_t.work_alt)

    // The callbacks pro_cable makes are the app's, so the app is up first.
    max_app_start();
    // After usj.reset the cable waits, longer each time in a row (#4851's wedge): the daemon's reopen burst comes later,
    // so a fault it sets off again cannot cycle the port faster than a Mac will serve it.
    const uint32_t usj_hold = bg_usj_hold_ms(last_words_usj_streak());
    if (usj_hold) {
        ESP_LOGW(TAG, "usj.reset streak %u: the cable waits %u ms", (unsigned)last_words_usj_streak(), (unsigned)usj_hold);
        vTaskDelay(pdMS_TO_TICKS(usj_hold));
    }
    pro_cable_start();

    // A freshly installed image is confirmed by fw_confirm_* (sys/fw_update.h): never before the first frame, then
    // after 60 s up with a 30 s cable session (or 180 s up without). One that never paints is reverted at once.
    if (max_app_wait_first_frame(10000)) {
        fw_confirm_frame_painted();
        while (fw_confirm_pending()) {
            vTaskDelay(pdMS_TO_TICKS(1000));
            if (fw_confirm_tick((uint32_t)(esp_timer_get_time() / 1000))) pro_app_note_update();
        }
    } else {
        ESP_LOGE(TAG, "no first frame in 10 s: this image is not confirmed");
        fw_no_frame();
    }

    vTaskDelete(NULL);
}
