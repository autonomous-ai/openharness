#include "ptt.h"
#include "ui/ui_screens.h"
#include "ui/display.h"
#include "board/power.h"
#include "board/board_pins.h"
#include "board/board.h"
#include "audio_client.h"
#include "driver/gpio.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_timer.h"
#include "esp_log.h"

static const char *TAG = "ptt";
#define POLL_MS      100               // key poll cadence (latency only — the PMIC key event latches; BOOT is level-read)
#define BOUNCE_MS    30                // a contact that changed is not looked at again for so long

// Two keys, two dials (board.h):
//   • BOOT (GPIO0, both dials). On Chief's face a press talks to him as it comes (ui_button_quick): an interrupt ends the
//     wait for the next poll. Held, it drops that recording and turns the glass off as below. On today's face: a tap interrupts the running turn — fires on the press edge, so it is as
//     quick as it ever was. Held ≥ BOOT_LONG_PRESS_MS it also toggles the screen on/off — the same
//     gesture on both dials, so there is one thing to teach and one path to maintain. A needs page waits
//     for the release, so that a hold sets no card aside.
//   • Button A (the PWR key, wired to the AXP2101 PWRON pin — read over I2C, not a GPIO): a tap toggles
//     the screen. Only where there is an AXP2101; a long press restarts the device in PMIC hardware and
//     never reaches us.
// Voice is gesture-driven (touch_habitat.c); neither key touches it.
#define BOOT_LONG_PRESS_MS 800

static void button_irq(void *task)
{
    BaseType_t wake = pdFALSE;
    vTaskNotifyGiveFromISR(task, &wake);
    if (wake) portYIELD_FROM_ISR();
}

static void screen_toggle(const char *why)
{
    // Hold the LVGL lock: display_sleep/wake touch LVGL timers + the panel, and normally run on the LVGL
    // task; the recursive mutex serialises this ptt-task call with it.
    display_lock();
    if (display_is_asleep()) { ESP_LOGI(TAG, "%s → screen ON",  why); display_wake(); }
    else                     { ESP_LOGI(TAG, "%s → screen OFF", why); display_sleep(); }
    display_unlock();
}

static void ptt_task(void *arg)
{
    gpio_config_t bcfg = {
        .pin_bit_mask = 1ULL << BSP_BOOT_BUTTON,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .intr_type = GPIO_INTR_ANYEDGE,
    };
    gpio_config(&bcfg);
    const esp_err_t service = gpio_install_isr_service(0);   // the touch may have installed it
    if ((service != ESP_OK && service != ESP_ERR_INVALID_STATE)
        || gpio_isr_handler_add(BSP_BOOT_BUTTON, button_irq, xTaskGetCurrentTaskHandle()) != ESP_OK)
        ESP_LOGW(TAG, "no interrupt for BOOT: a press waits for the poll");
    int boot_prev = 1;       // released (active-low: 1 = up, 0 = pressed)
    int64_t press_start_us = 0;
    bool long_fired = false;
    const bool pwr_key = board()->has_pmic;

    while (1) {
        if (pwr_key && power_take_pwrkey_tap()) screen_toggle("PWR tap");

        int boot_now = gpio_get_level(BSP_BOOT_BUTTON);
        if (boot_prev == 1 && boot_now == 0) {                 // fresh press
            bool woke = display_is_asleep();
            if (woke) { display_lock(); display_wake(); display_unlock(); }
            ESP_LOGI(TAG, "BOOT press");
            ui_button_pressed(woke);
            press_start_us = esp_timer_get_time();
            long_fired = false;
        } else if (boot_now == 0 && !long_fired
                   && esp_timer_get_time() - press_start_us >= (int64_t)BOOT_LONG_PRESS_MS * 1000) {
            long_fired = true;                                 // once per press
            ui_button_held();
            screen_toggle("BOOT hold");
        } else if (boot_prev == 0 && boot_now == 1 && !long_fired) {
            ui_button_released();
        }
        const bool changed = boot_now != boot_prev;
        boot_prev = boot_now;

        if (!ui_button_quick()) vTaskDelay(pdMS_TO_TICKS(POLL_MS));
        else if (changed) vTaskDelay(pdMS_TO_TICKS(BOUNCE_MS));
        else ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(POLL_MS));
    }
}

void ptt_start(void)
{
    // Priority 3 — below the LVGL task (4) so button polling never preempts UI rendering.
    // The stack: a press on Chief's face begins a recording and tells the computer, on this task (test_stack_sizes.py).
    xTaskCreate(ptt_task, "ptt", 6144, NULL, 3, NULL);
}
