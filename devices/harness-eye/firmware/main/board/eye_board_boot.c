// The safe boot: a reset during a look can leave the expander driving the Himax's power (it keeps its outputs while
// the ESP32 restarts), so the first act is its power off, then the LED off, and only then the system rail on. Built
// alone on the host over recording stand-ins (test/test_eye_board_boot.c), so it calls nothing but its drivers.
#include "board/eye_board.h"

#include "board/eye_pins.h"
#include "driver/i2c.h"
#include "esp_err.h"
#include "esp_io_expander_pca95xx_16bit.h"
#include "led_strip.h"

static esp_io_expander_handle_t s_exp;
static led_strip_handle_t s_led;

void eye_board_boot(void)
{
    // Seeed's bsp_i2c_bus_init, its external pull-ups.
    const i2c_config_t i2c = {
        .mode = I2C_MODE_MASTER,
        .sda_io_num = EYE_I2C_SDA,
        .sda_pullup_en = GPIO_PULLUP_DISABLE,
        .scl_io_num = EYE_I2C_SCL,
        .scl_pullup_en = GPIO_PULLUP_DISABLE,
        .master.clk_speed = EYE_I2C_HZ,
    };
    ESP_ERROR_CHECK(i2c_param_config(EYE_I2C_PORT, &i2c));
    ESP_ERROR_CHECK(i2c_driver_install(EYE_I2C_PORT, I2C_MODE_MASTER, 0, 0, 0));

    // The driver's create resets the chip: every pin an input (the inputs stay so), then the output register 0. Making
    // Seeed's outputs outputs then drives them all low, pin 11 among them, in one write. The INT line marks the inputs
    // stale, so a read between changes is the cached one, at most 1 s old.
    const pca95xx_16bit_ex_config_t exp = {.int_gpio = EYE_EXP_INT, .update_interval_us = 1000000};
    ESP_ERROR_CHECK(esp_io_expander_new_i2c_pca95xx_16bit_ex(EYE_I2C_PORT, ESP_IO_EXPANDER_I2C_PCA9535_ADDRESS_001,
                                                             &exp, &s_exp));
    ESP_ERROR_CHECK(esp_io_expander_set_dir(s_exp, EYE_EXP_OUTPUTS, IO_EXPANDER_OUTPUT));

    // Seeed's bsp_rgb_init. The LED latches its colour, so until here it still shows a look's red.
    const led_strip_config_t led = {
        .strip_gpio_num = EYE_LED,
        .max_leds = 1,
        .led_pixel_format = LED_PIXEL_FORMAT_GRB,
        .led_model = LED_MODEL_WS2812,
    };
    const led_strip_rmt_config_t rmt = {.clk_src = RMT_CLK_SRC_DEFAULT, .resolution_hz = 10 * 1000 * 1000};
    ESP_ERROR_CHECK(led_strip_new_rmt_device(&led, &rmt, &s_led));
    ESP_ERROR_CHECK(led_strip_clear(s_led));

    // The rail that keeps the board up on its battery; the panel's comes in eye_board_init. Never the Himax's.
    ESP_ERROR_CHECK(esp_io_expander_set_level(s_exp, EYE_EXP_PWR_SYSTEM, 1));
}

esp_io_expander_handle_t eye_board_expander(void) { return s_exp; }

void eye_board_led(uint8_t r, uint8_t g, uint8_t b)
{
    if (!r && !g && !b) {
        ESP_ERROR_CHECK(led_strip_clear(s_led));
        return;
    }
    ESP_ERROR_CHECK(led_strip_set_pixel(s_led, 0, r, g, b));
    ESP_ERROR_CHECK(led_strip_refresh(s_led));
}
