// Harness Max touch: opening the panel's GT9271 (it speaks the GT911's protocol, so the Pro's gt911_read reads it) on
// the I2C bus. Its points are the panel's own portrait coordinates; max_display.c turns them to the landscape glass.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "driver/i2c_master.h"

// Probes 0x5D, then 0x14, and adds the controller that answers to the bus; *out_addr is its address. Logs
// "GT9271 @ 0x<addr>" on success. False, with nothing logged, when neither answers or it cannot be added: the caller
// logs and retries.
bool max_touch_open(i2c_master_dev_handle_t *out_dev, uint8_t *out_addr);
