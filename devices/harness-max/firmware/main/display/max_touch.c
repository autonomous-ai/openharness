#include "max_touch.h"

#include "max_i2c.h"
#include "pins_max.h"

#include "esp_log.h"

static const char *TAG = "touch";

bool max_touch_open(i2c_master_dev_handle_t *out_dev, uint8_t *out_addr)
{
    // app_main brought the bus up before the panel, or logged and aborted.
    i2c_master_bus_handle_t bus = max_i2c_bus();
    if (!bus) return false;

    /* Unlike the Pro's GT911, the GT9271's INT and RST never reach the P4: nothing here can choose its address. It is
     * whatever the chip latched at power-on, so ask at both. */
    uint8_t addr;
    if (i2c_master_probe(bus, MAX_TOUCH_ADDR, 50) == ESP_OK) {
        addr = MAX_TOUCH_ADDR;
    } else if (i2c_master_probe(bus, MAX_TOUCH_ADDR_ALT, 50) == ESP_OK) {
        addr = MAX_TOUCH_ADDR_ALT;
    } else {
        return false;
    }

    // Read by gt911_read, every transfer bounded (#5471), in the panel's portrait frame as the controller reports
    // it: no swap, no mirror here. The one turn to the glass is max_turn_touch, the inverse of the picture's turn, so a
    // flip of the picture flips the finger with it.
    const i2c_device_config_t cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = addr,
        .scl_speed_hz = MAX_I2C_HZ,
    };
    i2c_master_dev_handle_t dev = NULL;
    if (i2c_master_bus_add_device(bus, &cfg, &dev) != ESP_OK) return false;

    ESP_LOGI(TAG, "GT9271 @ 0x%02X", addr);
    *out_dev = dev;
    *out_addr = addr;
    return true;
}
