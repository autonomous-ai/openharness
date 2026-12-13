// The board's safe boot (board/eye_board_boot.c), over recording stand-ins of the I2C driver, the PCA9535 expander and
// the LED (test/host_esp). The spec's first act of app_main: the Himax off, then the LED off, before anything else.
// The expander starts as a reset during a look leaves it: pin 11 an output driven high, the Himax powered.
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "board/eye_board.h"
#include "driver/i2c.h"
#include "esp_io_expander_pca95xx_16bit.h"
#include "led_strip.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

// Seeed's sensecap-watcher.h, written out here so the test checks eye_pins.h rather than reading it.
#define PIN_HIMAX (1u << 11)    // BSP_PWR_AI_CHIP
#define PIN_SYSTEM (1u << 10)   // BSP_PWR_SYSTEM
#define OUTPUTS 0xdf00u         // DRV_IO_EXP_OUTPUT_MASK
#define INPUTS 0x20ffu          // DRV_IO_EXP_INPUT_MASK

typedef struct {
    const char *fn;
    uint32_t mask;
    int level;
} call_t;
static call_t calls[64];
static int ncalls;
static void record(const char *fn, uint32_t mask, int level)
{
    CHECK(ncalls < (int)(sizeof calls / sizeof calls[0]));
    calls[ncalls++] = (call_t){fn, mask, level};
}
static bool is(int i, const char *fn) { return i >= 0 && i < ncalls && strcmp(calls[i].fn, fn) == 0; }

// The PCA9535: a direction bit of 1 is an input (the driver's dir_out_bit_zero).
struct esp_io_expander_s {
    uint16_t dir, out;
};
static struct esp_io_expander_s chip = {.dir = (uint16_t)~PIN_HIMAX, .out = PIN_HIMAX};
static bool created, i2c_up;
static int himax_off_at = -1;   // the call that first drove pin 11 low as an output
static bool himax_driven_high;  // after the create
static bool himax_off(void) { return !(chip.dir & PIN_HIMAX) && !(chip.out & PIN_HIMAX); }
static void settle(void)
{
    if (!created) return;
    if (himax_off() && himax_off_at < 0) himax_off_at = ncalls - 1;
    if (!(chip.dir & PIN_HIMAX) && (chip.out & PIN_HIMAX)) himax_driven_high = true;
}

static struct led_strip_t {
    int dummy;
} led;
static bool led_lit = true;   // the LED latches its last colour: red through a reset during a look
static uint32_t led_rgb[3];
static int led_gpio = -1, led_count, led_off_at = -1;
static led_pixel_format_t led_format = LED_PIXEL_FORMAT_GRBW;

static i2c_config_t i2c_conf;
static int i2c_port = -1;

esp_err_t i2c_param_config(i2c_port_t port, const i2c_config_t *conf)
{
    record("i2c_param_config", 0, 0);
    i2c_port = port;
    i2c_conf = *conf;
    return ESP_OK;
}

esp_err_t i2c_driver_install(i2c_port_t port, i2c_mode_t mode, size_t rx_buf, size_t tx_buf, int intr_flags)
{
    (void)rx_buf;
    (void)tx_buf;
    (void)intr_flags;
    record("i2c_driver_install", 0, 0);
    CHECK(port == i2c_port && mode == I2C_MODE_MASTER);
    i2c_up = true;
    return ESP_OK;
}

static int exp_port = -1, exp_int = -1;
static uint32_t exp_addr, exp_interval;
esp_err_t esp_io_expander_new_i2c_pca95xx_16bit_ex(i2c_port_t i2c_num, uint32_t i2c_address,
                                                   const pca95xx_16bit_ex_config_t *config,
                                                   esp_io_expander_handle_t *handle)
{
    record("expander_new", 0, 0);
    CHECK(i2c_up);
    exp_port = i2c_num;
    exp_addr = i2c_address;
    exp_int = config->int_gpio;
    exp_interval = config->update_interval_us;
    // The vendored driver's reset: every pin an input, then the output register 0.
    chip.dir = 0xffff;
    chip.out = 0;
    created = true;
    *handle = &chip;
    settle();
    return ESP_OK;
}

esp_err_t esp_io_expander_set_dir(esp_io_expander_handle_t handle, uint32_t mask, esp_io_expander_dir_t direction)
{
    CHECK(handle == &chip);
    record("set_dir", mask, direction == IO_EXPANDER_OUTPUT);
    if (direction == IO_EXPANDER_OUTPUT) chip.dir &= (uint16_t)~mask;
    else chip.dir |= (uint16_t)mask;
    settle();
    return ESP_OK;
}

esp_err_t esp_io_expander_set_level(esp_io_expander_handle_t handle, uint32_t mask, uint8_t level)
{
    CHECK(handle == &chip);
    record("set_level", mask, level);
    if (chip.dir & mask) return ESP_ERR_INVALID_STATE;   // the component refuses a level on an input
    if (level) chip.out |= (uint16_t)mask;
    else chip.out &= (uint16_t)~mask;
    settle();
    return ESP_OK;
}

esp_err_t esp_io_expander_get_level(esp_io_expander_handle_t handle, uint32_t mask, uint32_t *level_mask)
{
    CHECK(handle == &chip);
    record("get_level", mask, 0);
    *level_mask = 0;
    return ESP_OK;
}

esp_err_t led_strip_new_rmt_device(const led_strip_config_t *led_config, const led_strip_rmt_config_t *rmt_config,
                                   led_strip_handle_t *ret_strip)
{
    (void)rmt_config;
    record("led_new", 0, 0);
    led_gpio = led_config->strip_gpio_num;
    led_count = (int)led_config->max_leds;
    led_format = led_config->led_pixel_format;
    *ret_strip = &led;
    return ESP_OK;
}

esp_err_t led_strip_clear(led_strip_handle_t strip)
{
    CHECK(strip == &led);
    record("led_clear", 0, 0);
    led_lit = false;
    if (led_off_at < 0) led_off_at = ncalls - 1;
    return ESP_OK;
}

esp_err_t led_strip_set_pixel(led_strip_handle_t strip, uint32_t index, uint32_t red, uint32_t green, uint32_t blue)
{
    CHECK(strip == &led && index == 0);
    record("led_set", 0, 0);
    led_rgb[0] = red;
    led_rgb[1] = green;
    led_rgb[2] = blue;
    return ESP_OK;
}

esp_err_t led_strip_refresh(led_strip_handle_t strip)
{
    CHECK(strip == &led);
    record("led_refresh", 0, 0);
    led_lit = led_rgb[0] || led_rgb[1] || led_rgb[2];
    return ESP_OK;
}

int main(void)
{
    eye_board_boot();

    // The general I2C bus (I2C 0, SDA 47, SCL 48, 400 kHz), then the PCA9535 at 0x21 with its INT on GPIO2.
    CHECK(is(0, "i2c_param_config") && is(1, "i2c_driver_install") && is(2, "expander_new"));
    CHECK(i2c_port == 0 && i2c_conf.mode == I2C_MODE_MASTER && i2c_conf.sda_io_num == 47 &&
          i2c_conf.scl_io_num == 48 && i2c_conf.master.clk_speed == 400000);
    CHECK(exp_port == 0 && exp_addr == 0x21 && exp_int == 2 && exp_interval == 1000000);
    CHECK(eye_board_expander() == &chip);

    // The Himax off first: pin 11 becomes an output while the reset's output register holds it at 0. Before it, only
    // the bus, the create and directions; never a level of 1.
    CHECK(himax_off_at > 2);
    for (int i = 3; i <= himax_off_at; i++) CHECK(is(i, "set_dir") || (is(i, "set_level") && calls[i].level == 0));
    CHECK(!himax_driven_high);
    for (int i = 0; i < ncalls; i++) CHECK(!(is(i, "set_level") && calls[i].level && (calls[i].mask & PIN_HIMAX)));

    // Then the LED off (GPIO40, one WS2812), and nothing in between.
    CHECK(led_off_at == himax_off_at + 2 && is(himax_off_at + 1, "led_new"));
    CHECK(led_gpio == 40 && led_count == 1 && led_format == LED_PIXEL_FORMAT_GRB && !led_lit);

    // Only then is anything powered: SYSTEM, with the Himax still off.
    int system_on_at = -1;
    for (int i = 0; i < ncalls; i++)
        if (is(i, "set_level") && calls[i].level) {
            CHECK(i > led_off_at);
            if (calls[i].mask & PIN_SYSTEM) system_on_at = i;
        }
    CHECK(system_on_at > led_off_at);

    // Seeed's directions: the outputs driven, the inputs (VBUS on 2, the wheel on 3) read. SYSTEM on, the Himax off.
    CHECK((chip.dir & OUTPUTS) == 0 && (chip.dir & INPUTS) == INPUTS);
    CHECK((chip.out & PIN_SYSTEM) && !(chip.out & PIN_HIMAX));

    // The LED as the machine sets it: a colour lights it, black clears it.
    eye_board_led(64, 0, 0);
    CHECK(led_lit && led_rgb[0] == 64 && led_rgb[1] == 0 && led_rgb[2] == 0);
    eye_board_led(0, 0, 0);
    CHECK(!led_lit && is(ncalls - 1, "led_clear"));

    printf("test_eye_board_boot: %d checks passed\n", checks);
    return 0;
}
