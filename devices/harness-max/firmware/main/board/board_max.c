#include "board_max.h"

#include "pins_max.h"

#include "driver/gpio.h"
#include "esp_log.h"

static const char *TAG = "board";

bool board_max_hold_coprocessor(void)
{
    // Level first, so the pin never drives high for a moment as it becomes an output.
    gpio_set_level(MAX_COPRO_RESET, 0);
    // Input-output, so the pad's own level reads back: a pin that reads high is not holding the coprocessor.
    const gpio_config_t cfg = {
        .pin_bit_mask = 1ULL << MAX_COPRO_RESET,
        .mode = GPIO_MODE_INPUT_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&cfg);
    return gpio_get_level(MAX_COPRO_RESET) == 0;
}

bool board_max_hold_amp(void)
{
    // Level first, as for the coprocessor: an amplifier that switches on for a moment pops the speaker.
    gpio_set_level(MAX_PA_IO, 0);
    // Driven, not left to its pull, so the amplifier stays off whatever the board strapped it to.
    const gpio_config_t cfg = {
        .pin_bit_mask = 1ULL << MAX_PA_IO,
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    return gpio_config(&cfg) == ESP_OK;
}

void board_max_describe(bool held)
{
    ESP_LOGI(TAG, "board=harness-max board_hw=esp32-p4-nano-wifi6-db lcd=ota7290b/480x1920 touch=gt9271");
    if (held) {
        ESP_LOGI(TAG, "coprocessor held in reset (GPIO%d low)", MAX_COPRO_RESET);
    } else {
        ESP_LOGE(TAG, "coprocessor not held: GPIO%d reads high", MAX_COPRO_RESET);
    }
}
