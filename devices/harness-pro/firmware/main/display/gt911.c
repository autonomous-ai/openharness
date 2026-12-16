#include "gt911.h"

#include <string.h>

#define REG_STATUS 0x814E   // bit 7: a new report; bits 0-3: its contacts. Written 0 once read.
#define REG_POINTS 0x814F   // each contact's 8 bytes: track id, x, y, size (little-endian), reserved
#define STATUS_NEW 0x80

static esp_err_t read_reg(i2c_master_dev_handle_t dev, uint16_t reg, uint8_t *buf, size_t len)
{
    const uint8_t at[2] = { (uint8_t)(reg >> 8), (uint8_t)reg };
    return i2c_master_transmit_receive(dev, at, sizeof at, buf, len, GT911_I2C_TIMEOUT_MS);
}

static esp_err_t clear_status(i2c_master_dev_handle_t dev)
{
    const uint8_t zero[3] = { REG_STATUS >> 8, REG_STATUS & 0xFF, 0 };
    return i2c_master_transmit(dev, zero, sizeof zero, GT911_I2C_TIMEOUT_MS);
}

esp_err_t gt911_read(i2c_master_dev_handle_t dev, gt911_points_t *last)
{
    uint8_t status = 0;
    esp_err_t err = read_reg(dev, REG_STATUS, &status, 1);
    if (err != ESP_OK) return err;
    // Nothing new since the last report: the contacts are as they were.
    if (!(status & STATUS_NEW)) return clear_status(dev);
    last->count = 0;
    const uint8_t count = status & 0x0F;
    if (count == 0 || count > GT911_POINTS_MAX) return clear_status(dev);
    uint8_t raw[GT911_POINTS_MAX * 8];
    err = read_reg(dev, REG_POINTS, raw, (size_t)count * 8);
    if (err != ESP_OK) return err;
    err = clear_status(dev);
    if (err != ESP_OK) return err;
    for (uint8_t i = 0; i < count; i++) {
        const uint8_t *p = &raw[i * 8];
        last->x[i] = (uint16_t)(p[1] | p[2] << 8);
        last->y[i] = (uint16_t)(p[3] | p[4] << 8);
    }
    last->count = count;
    return ESP_OK;
}
