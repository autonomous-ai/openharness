// touch_gt911.c (#5471): every open, the first and each reopen after a stuck bus, runs the whole INT-strap sequence
// before it probes, so the GT911 comes back at 0x5D and never at its backup address. The chip here is a model of the
// real one: it takes its address from INT's level at RESET's rising edge (low: 0x5D; high or floating: 0x14), and
// answers a probe only there.
#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "board_i2c.h"
#include "board_pins.h"
#include "display/touch.h"
#include "driver/gpio.h"
#include "freertos/task.h"

// The pins as the chip sees them.
static bool s_int_driven, s_int_level, s_rst_level = true;
static int s_chip_addr;           // 0 until a reset latches one
static int s_delay_since_edge;    // ms waited since RESET rose: the chip answers once it has read its straps
static i2c_master_bus_handle_t const BUS = (i2c_master_bus_handle_t)0xB05;
static uint16_t s_added;           // the device the driver added, by address
static int s_adds;

esp_err_t gpio_config(const gpio_config_t *cfg)
{
    if (cfg->pin_bit_mask & (1ULL << BSP_TOUCH_INT)) s_int_driven = (cfg->mode & GPIO_MODE_OUTPUT) != 0;
    return ESP_OK;
}

esp_err_t gpio_set_level(gpio_num_t gpio, uint32_t level)
{
    if (gpio == BSP_TOUCH_INT) {
        s_int_level = level != 0;
    } else if (gpio == BSP_TOUCH_RST) {
        if (!s_rst_level && level) {
            // The latch: a floating INT reads high here.
            s_chip_addr = s_int_driven && !s_int_level ? 0x5D : 0x14;
            s_delay_since_edge = 0;
        }
        s_rst_level = level != 0;
    }
    return ESP_OK;
}

int gpio_get_level(gpio_num_t gpio) { (void)gpio; return 0; }
void vTaskDelay(TickType_t ticks) { s_delay_since_edge += (int)ticks; }
i2c_master_bus_handle_t board_i2c_get(void) { return BUS; }
const char *esp_err_to_name(esp_err_t code) { (void)code; return "?"; }

esp_err_t i2c_master_probe(i2c_master_bus_handle_t bus, uint16_t address, int timeout_ms)
{
    assert(bus == BUS && timeout_ms > 0);
    return s_rst_level && s_delay_since_edge >= 50 && address == s_chip_addr ? ESP_OK : ESP_ERR_TIMEOUT;
}

esp_err_t i2c_master_bus_add_device(i2c_master_bus_handle_t bus, const i2c_device_config_t *cfg,
                                    i2c_master_dev_handle_t *ret)
{
    assert(bus == BUS && cfg->scl_speed_hz == BSP_I2C_FREQ_HZ);
    s_added = cfg->device_address;
    s_adds++;
    *ret = (i2c_master_dev_handle_t)(uintptr_t)cfg->device_address;
    return ESP_OK;
}

// A stuck bus: the controller is closed, the line held, and its address is whatever the chip latched last. A chip that
// browned out with INT high, as an input left floating, comes back on the backup address unless the strap is redone.
static void brown_out_with_int_floating(void)
{
    s_int_driven = false;
    s_int_level = true;
    s_rst_level = false;
    gpio_set_level(BSP_TOUCH_RST, 1);
    assert(s_chip_addr == 0x14);
}

int main(void)
{
    i2c_master_dev_handle_t dev = NULL;
    assert(touch_ctrl_open(&dev, false));
    assert(s_adds == 1 && s_added == 0x5D && dev);
    assert(!s_int_driven);   // INT is released to an input once the address is latched

    // Recovery: closed after a stuck bus, then reopened. The open redoes the strap, so the chip is at 0x5D again.
    brown_out_with_int_floating();
    dev = NULL;
    assert(touch_ctrl_open(&dev, true));
    assert(s_adds == 2 && s_added == 0x5D && dev);
    printf("test_touch_open: ok\n");
    return 0;
}
