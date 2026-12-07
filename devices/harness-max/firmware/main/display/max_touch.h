// Harness Max touch: opening the panel's GT9271 (it speaks the GT911's protocol, so the GT911 driver reads it) on the
// I2C bus. Its points are the panel's own portrait coordinates; max_display.c turns them to the landscape glass.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "esp_lcd_panel_io.h"
#include "esp_lcd_touch.h"

// Probes 0x5D, then 0x14, and opens the controller that answers; *out_addr is its address. Logs "GT9271 @ 0x<addr>"
// on success. False, with nothing logged, when neither answers or the driver will not open: the caller logs and
// retries.
bool max_touch_open(esp_lcd_panel_io_handle_t *out_io, esp_lcd_touch_handle_t *out_tp, uint8_t *out_addr);
