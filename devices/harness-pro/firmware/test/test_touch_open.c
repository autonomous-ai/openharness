// touch_gt911.c (#5471): every open, the first and each reopen after a stuck bus, runs the whole INT-strap sequence
// before it probes, so the GT911 comes back at 0x5D and never at its backup address. The chip here is a model of the
// real one: it takes its address from INT's level at RESET's rising edge (low: 0x5D; high or floating: 0x14), and
// answers a probe only there. The open then reads the chip's config block: its version decides the edge correction
// (#5567), and on that module the hardware team's sensitivity is written once, only while a value differs (#5613). A
// chip that does not answer that read is not up, and nothing is left added.
#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "board_i2c.h"
#include "board_pins.h"
#include "display/gt911.h"
#include "display/gt911_config.h"
#include "display/touch.h"
#include "driver/gpio.h"
#include "freertos/task.h"

// The pins as the chip sees them.
static bool s_int_driven, s_int_level, s_rst_level = true;
static int s_chip_addr;           // 0 until a reset latches one
static int s_delay_since_edge;    // ms waited since RESET rose: the chip answers once it has read its straps
static i2c_master_bus_handle_t const BUS = (i2c_master_bus_handle_t)0xB05;
static uint16_t s_added;           // the device the driver added, by address
static int s_adds, s_removed;
static uint8_t s_block[GT911_CONFIG_LEN];   // the chip's config block (0x8047..0x8100), as it keeps it in its flash
static bool s_config_fails;
static int s_writes;               // config blocks written to the chip
static bool s_write_fails;
static bool s_forgets;             // the chip takes a write on the bus and does not keep it
static int s_since_write = -1;     // ms since the last write while the chip stores it; -1: none pending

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
void vTaskDelay(TickType_t ticks)
{
    s_delay_since_edge += (int)ticks;
    if (s_since_write >= 0) s_since_write += (int)ticks;
}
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

esp_err_t i2c_master_transmit_receive(i2c_master_dev_handle_t dev, const uint8_t *write, size_t write_size,
                                      uint8_t *read, size_t read_size, int timeout_ms)
{
    assert((uintptr_t)dev == s_added && write_size == 2 && write[0] == 0x80 && write[1] == 0x47);
    assert(read_size == GT911_CONFIG_LEN && timeout_ms > GT911_I2C_TIMEOUT_MS);   // a block is past a report's bound
    if (s_config_fails) return ESP_ERR_TIMEOUT;
    // While it stores a written block the chip is left alone: the hardware team's 300 ms.
    if (s_since_write >= 0) assert(s_since_write >= 300);
    s_since_write = -1;
    memcpy(read, s_block, GT911_CONFIG_LEN);
    return ESP_OK;
}

// A block written whole: the chip takes it when its checksum holds and Config_Fresh is set, and keeps it.
esp_err_t i2c_master_transmit(i2c_master_dev_handle_t dev, const uint8_t *write, size_t write_size, int timeout_ms)
{
    assert((uintptr_t)dev == s_added && timeout_ms > GT911_I2C_TIMEOUT_MS);
    assert(write_size == 2 + GT911_CONFIG_LEN && write[0] == 0x80 && write[1] == 0x47);
    if (s_write_fails) return ESP_ERR_TIMEOUT;
    const uint8_t *block = write + 2;
    assert(gt911_config_checksum(block) == block[184] && block[185] == 1);
    s_writes++;
    s_since_write = 0;
    if (s_forgets) return ESP_OK;
    memcpy(s_block, block, GT911_CONFIG_LEN);
    s_block[185] = 0;
    return ESP_OK;
}

// A block as the module ships it: version [version], thresholds 90 / 60, shake 3, idle 3 s, report 10 ms.
static void ship(uint8_t version)
{
    memset(s_block, 0, sizeof s_block);
    s_block[0] = version;
    s_block[8] = 0x03;
    s_block[12] = 90;
    s_block[13] = 60;
    s_block[14] = 0x03;
    s_block[15] = 0x05;
    s_block[184] = gt911_config_checksum(s_block);
}

esp_err_t i2c_master_bus_rm_device(i2c_master_dev_handle_t dev)
{
    assert((uintptr_t)dev == s_added);
    s_removed++;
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
    uint8_t config = 0;

    // Another module's config is read as it is: touch_edge leaves its reports alone, and its block is its own.
    ship(0x44);
    assert(touch_ctrl_open(&dev, &config, false));
    assert(s_adds == 1 && s_added == 0x5D && dev && config == 0x44);
    assert(!s_int_driven);   // INT is released to an input once the address is latched
    assert(s_writes == 0 && s_block[12] == 90);

    // The measured module: the first open sets the sensitivity in the chip, once, with the version kept.
    ship(0x43);
    dev = NULL;
    assert(touch_ctrl_open(&dev, &config, false));
    assert(dev && config == 0x43);
    assert(s_writes == 1 && gt911_config_has(s_block, &GT911_TUNING) && s_block[0] == 0x43);

    // Recovery: closed after a stuck bus, then reopened. The open redoes the strap, so the chip is at 0x5D again, and
    // the chip kept its block: a reopen writes nothing.
    brown_out_with_int_floating();
    dev = NULL;
    config = 0;
    assert(touch_ctrl_open(&dev, &config, true));
    assert(s_added == 0x5D && dev && config == 0x43 && s_writes == 1);

    // A write that does not take leaves touch working, and the next open tries again.
    ship(0x43);
    s_write_fails = true;
    dev = NULL;
    assert(touch_ctrl_open(&dev, &config, false));
    assert(dev && s_writes == 1 && s_block[12] == 90);
    s_write_fails = false;
    dev = NULL;
    assert(touch_ctrl_open(&dev, &config, false));
    assert(dev && s_writes == 2 && gt911_config_has(s_block, &GT911_TUNING));

    // A block misread (its checksum wrong) is never written back, and touch still opens.
    ship(0x43);
    s_block[40] ^= 0x10;
    dev = NULL;
    assert(touch_ctrl_open(&dev, &config, false));
    assert(dev && s_writes == 2 && s_block[12] == 90);

    // A chip that takes the write and does not keep it: touch still opens, and it is not written again this boot.
    ship(0x43);
    s_forgets = true;
    dev = NULL;
    assert(touch_ctrl_open(&dev, &config, false));
    assert(dev && s_writes == 3 && s_block[12] == 90);
    dev = NULL;
    assert(touch_ctrl_open(&dev, &config, false));
    assert(dev && s_writes == 3);
    s_forgets = false;

    // The config unread: the open fails with the device taken off the bus again, and the caller retries.
    s_config_fails = true;
    dev = NULL;
    assert(!touch_ctrl_open(&dev, &config, false));
    assert(!dev && s_removed == 1);
    printf("test_touch_open: ok\n");
    return 0;
}
