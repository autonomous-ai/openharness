// Host-test stand-in for the legacy I2C driver: the calls and fields eye_board_boot.c uses.
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "esp_err.h"

typedef int gpio_num_t;
typedef int i2c_port_t;
typedef enum { I2C_MODE_SLAVE, I2C_MODE_MASTER } i2c_mode_t;
#define GPIO_PULLUP_DISABLE 0

typedef struct {
    i2c_mode_t mode;
    int sda_io_num;
    int scl_io_num;
    int sda_pullup_en;
    int scl_pullup_en;
    struct {
        uint32_t clk_speed;
    } master;
} i2c_config_t;

esp_err_t i2c_param_config(i2c_port_t port, const i2c_config_t *conf);
esp_err_t i2c_driver_install(i2c_port_t port, i2c_mode_t mode, size_t rx_buf, size_t tx_buf, int intr_flags);
