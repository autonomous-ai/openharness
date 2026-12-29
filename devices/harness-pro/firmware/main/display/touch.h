// Opening the Pro's touch controller (a GT911). Everything a finger then does is pro_display.c's.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "driver/i2c_master.h"

// Reset the GT911 by hand into its primary address, then add it to the shared I2C bus for gt911_read. Every open
// runs the whole strap sequence, a reopen after a stuck bus too, so the chip comes back at 0x5D. On success the
// device is set, with the chip's config version (which says whether touch_edge.h's table applies), and true is
// returned; on failure nothing is left added and the caller may retry. [quiet]: a failure is not logged, as while
// touch_health has said the bus is stuck.
bool touch_ctrl_open(i2c_master_dev_handle_t *out_dev, uint8_t *out_config, bool quiet);
