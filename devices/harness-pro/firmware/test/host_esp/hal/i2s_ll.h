// Host-test stand-in for hal/i2s_ll.h: what audio_quiet calls to stop I2S, defined by its test.
#pragma once
#include <stdbool.h>
typedef struct i2s_dev_t i2s_dev_t;
#define I2S_LL_GET_HW(num) ((i2s_dev_t *)0)
void i2s_ll_tx_disable_clock(i2s_dev_t *hw);
void i2s_ll_rx_disable_clock(i2s_dev_t *hw);
void i2s_ll_reset_register(int i2s_id);
void i2s_ll_enable_bus_clock(int i2s_id, bool enable);
