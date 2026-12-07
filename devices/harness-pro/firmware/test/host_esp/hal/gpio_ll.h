// Host-test stand-in for hal/gpio_ll.h: the test defines GPIO and records each pad change in call order.
#pragma once
#include <stdint.h>
typedef struct { int unused; } gpio_dev_t;
extern gpio_dev_t GPIO;
void gpio_ll_set_level(gpio_dev_t *hw, uint32_t gpio, uint32_t level);
void gpio_ll_output_enable(gpio_dev_t *hw, uint32_t gpio);
