#include "max_i2c.h"

#include "pins_max.h"

// Kept here rather than asked of the driver: i2c_master_get_bus_handle logs an error for a port nobody has opened, so
// asking first would put that line in every boot. app_main makes the first call, before any task that uses the bus
// exists, so the handle is set once and only read after.
static i2c_master_bus_handle_t s_bus;

i2c_master_bus_handle_t max_i2c_bus(void)
{
    if (s_bus) return s_bus;
    const i2c_master_bus_config_t cfg = {
        .i2c_port = MAX_I2C_PORT,
        .sda_io_num = MAX_I2C_SDA,
        .scl_io_num = MAX_I2C_SCL,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true,
    };
    i2c_master_bus_handle_t bus = NULL;
    if (i2c_new_master_bus(&cfg, &bus) != ESP_OK) return NULL;
    s_bus = bus;
    return s_bus;
}
