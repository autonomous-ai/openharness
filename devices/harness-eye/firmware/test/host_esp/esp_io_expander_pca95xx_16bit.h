// Host-test stand-in for Seeed's esp_io_expander_pca95xx_16bit.h (components/seeed): its _ex create and the address.
#pragma once
#include <stdint.h>

#include "driver/i2c.h"
#include "esp_err.h"
#include "esp_io_expander.h"

typedef struct {
    gpio_num_t int_gpio;
    uint32_t update_interval_us;
    void (*isr_cb)(void *arg);
    void *user_ctx;
} pca95xx_16bit_ex_config_t;

#define ESP_IO_EXPANDER_I2C_PCA9535_ADDRESS_001 0x21

esp_err_t esp_io_expander_new_i2c_pca95xx_16bit_ex(i2c_port_t i2c_num, uint32_t i2c_address,
                                                   const pca95xx_16bit_ex_config_t *config,
                                                   esp_io_expander_handle_t *handle);
