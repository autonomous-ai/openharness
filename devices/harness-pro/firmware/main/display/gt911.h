// A GT911's touch report, read with a bounded wait (#5471): shared by the Pro and the Max (a GT9271, same registers).
//
// esp_lcd_touch_gt911 read through esp_lcd's I2C panel io, which waits forever (-1) for the shared bus and for each
// transfer: a stuck bus froze touch with no log line, since no read ever returned. Here every transfer is bounded by
// GT911_I2C_TIMEOUT_MS, which in IDF bounds the wait for the bus lock and the transfer alike.
#pragma once

#include <stdint.h>

#include "driver/i2c_master.h"
#include "esp_err.h"

// Each transfer's bound: well under the touch task's 20 ms held poll (TOUCH_HELD_MS), and a read stops at its first
// failed transfer, so a stuck bus costs one read at most this long. A report is a few hundred microseconds at 400 kHz.
#define GT911_I2C_TIMEOUT_MS 5
// The most contacts a GT911 reports; a report of more is dropped as the vendor driver dropped it.
#define GT911_POINTS_MAX 5

typedef struct {
    uint8_t count;
    uint16_t x[GT911_POINTS_MAX], y[GT911_POINTS_MAX];
} gt911_points_t;

// Reads one report from [dev] into [last], as esp_lcd_touch_gt911 1.1 did: a status with no new report keeps [last]
// (a held finger stays held between the controller's reports), a new one replaces it, and the status is cleared.
// ESP_OK, or the first failed transfer's error, after which nothing more is sent.
esp_err_t gt911_read(i2c_master_dev_handle_t dev, gt911_points_t *last);
