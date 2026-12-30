// Harness Pro entry point: board pins, board, panel, Pod and the cable.
//
//   BOOT -> what was left on goes off -> display -> codecs -> its light -> pro_app (render task) -> touch -> the first frame -> USB cable link
//   -> the daemon
//
// The cable is the one way in: plugging the Pro into a computer running the harness daemon IS the authorization,
// and everything on the glass arrives over that wire. Without a daemon the light is dim and still.
#include <stdbool.h>
#include <stdint.h>

#include "app/pro_app.h"
#include "app/pro_touch.h"
#include "pro_app_api.h"
#include "board.h"
#include "ptt_pro.h"
#include "board_i2c.h"
#include "cable/pro_cable.h"
#include "pod/pod_model.h"
#include "app/pro_voice.h"
#include "audio/audio_capture.h"
#include "config_store.h"
#include "last_words.h"
#include "power.h"
#include "pro_display.h"
#include "ram_telemetry.h"
#include "sys/fw_update.h"
#include "sys/last_words.h"
#include "sys/start_box.h"
#include "pro_canvas.h"   // ht_pro_24, the hold line's face
#include "pro_frame.h"

#include "esp_log.h"
#include "esp_random.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "app";

// All that draws much: the panel's light, the amplifier, both codecs and I2S. First thing at a start, as the image before may have left any of it
// on, and last before a restart on purpose, so that the next image finds the board as a cold start does (sys/start_box.h).
static const char *all_off(void)
{
    pro_display_dark();
    return audio_quiet();
}
static void before_restart(void) { (void)all_off(); }

void app_main(void)
{
    // Board V3 has no power latch: power_hold_init parks the pins V3 gave to other chips (GPIO1 and GPIO3 inputs,
    // USB2's VBUS off), before logging, NVS, display or I2C.
    power_hold_init();
    const char *found = all_off();
    board_pro_hold_coprocessor();   // the unused C5 stays in reset from the first instant
    // cJSON's nodes and strings in PSRAM first, before any task can parse a frame: with plain malloc each small one
    // went to internal RAM, beside the DMA strips, and the RAM line's json_fb counted nothing (#5476).
    ram_telemetry_init();
    ram_telemetry_checkpoint("boot");
    last_words_boot();   // before the first log line, so the previous boot's ring is read, not overwritten
    // The boot-loop guard (#5470), before anything that could be what keeps crashing: boot.fallback does not return.
    const bool hold = fw_boot_guard() == BG_HOLD;
    board_detect();
    power_init();
    config_store_init();
    start_box_open(found);

    // The shared I2C bus carries the touch controller and both codecs. The GT911's own reset (which also
    // picks its I2C address) is done by hand inside pro_display_init(), before its driver opens.
    if (!board_i2c_get()) ESP_LOGE(TAG, "shared I2C bus did not come up; touch will stay off");

    start_step(START_PANEL);
    pro_display_init();   // dark: the light comes up last
    if (hold) {   // no image to fall back to: one plain line, no app, until a power-on clears the count
        pro_display_light_up(config_load_brightness());
        pro_frame_hold_line("Restart failed. Unplug and plug in.", &ht_pro_24);
        for (;;) vTaskDelay(portMAX_DELAY);
    }
    start_step(START_MIC);
    pro_voice_init();    // the PSRAM ring and the microphone, while the heap is unfragmented
    start_step(START_SPEAKER);
    audio_beep_init();   // the ES8311 speaker, and both codecs opened
    (void)esp_register_shutdown_handler(before_restart);
    start_step(START_LIGHT);
    pro_display_light_up(config_load_brightness());
    start_step(START_APP);
    pod_model_random(esp_random);   // each turn draws the chef or the builder (pod_agent_t.work_alt)
    pro_app_start();     // the render task, whose first frame is the light, dim and still
    pro_touch_start();
    // The side button, after the microphone and the app are up (as the round firmware started its button after the
    // codec): a press goes home or wakes the screen, a 0.8 s hold toggles screen sleep.
    ptt_set_handlers(&(const ptt_handlers_t){.on_press = pro_app_button_press, .on_hold = pro_app_button_hold});
    ptt_start();
    ram_telemetry_checkpoint("ui_ready");

    // The callbacks pro_cable makes are pro_app's, so the app is up first.
    // After usj.reset the cable waits, longer each time in a row (#4851's wedge): the daemon's reopen burst comes later,
    // so a fault it sets off again cannot cycle the port faster than a Mac will serve it.
    const uint32_t usj_hold = bg_usj_hold_ms(last_words_usj_streak());
    if (usj_hold) {
        ESP_LOGW(TAG, "usj.reset streak %u: the cable waits %u ms", (unsigned)last_words_usj_streak(), (unsigned)usj_hold);
        vTaskDelay(pdMS_TO_TICKS(usj_hold));
    }
    // The light first, then the cable, whose first words may put the glass to sleep (0.1.6401: a locked computer greeted
    // the Pro before its first frame, and the image was rolled back). Its texture is baked for that frame, a third of a
    // second. A render task that does not get there still has the cable, to say so.
    (void)pro_app_wait_first_frame(2000);
    start_step(START_CABLE);
    pro_cable_start();
    ram_telemetry_checkpoint("app_ready");
    start_step(START_UP);

    // A freshly installed image is confirmed by fw_confirm_* (sys/fw_update.h): never before the first frame, then after
    // 60 s up with a 30 s cable session (or 180 s up without). One that never paints is reverted at once.
    if (pro_app_wait_first_frame(10000)) {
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
