/*
 * The Pro's board table, for board V3 only (pins_pro.h): there is nothing to probe and the table is a constant.
 * On an earlier Pro board this image still boots and paints, but its microphones and side button do not work.
 */
#include "board.h"
#include "board_pins.h"

#include "driver/gpio.h"
#include "esp_log.h"

static const board_t s_pro = {
    .name = "harness-pro",
    .lcd_rst = BSP_LCD_RST,
    .touch_rst = BSP_TOUCH_RST,
    .touch = TOUCH_GT911,
    /* The GT911 reports panel-aligned on this board — confirmed on the glass: a touch on the top-left
     * corner mark moves the cursor to the top-left corner. */
    .touch_mirror = false,
};

void board_detect(void)
{
    ESP_LOGI("board", "%s", board_describe());
}

void board_pro_hold_coprocessor(void)
{
    // Low is reset (the line is the C5's enable; esp_hosted's "active high" pulses high-low-high). Level first, so the
    // pin never drives high for a moment as it becomes an output.
    gpio_set_level(BSP_C5_RESET, 0);
    const gpio_config_t cfg = {.pin_bit_mask = 1ULL << BSP_C5_RESET, .mode = GPIO_MODE_OUTPUT};
    gpio_config(&cfg);
}

const board_t *board(void) { return &s_pro; }

const char *board_describe(void)
{
    return "board=harness-pro rev=v3 touch=gt911 pmic=axp2101 lcd=st7703/720x720";
}
