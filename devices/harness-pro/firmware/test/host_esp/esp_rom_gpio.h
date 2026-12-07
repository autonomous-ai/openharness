// Host-test stand-in for esp_rom_gpio.h: the test records the pad's mux and output signal.
#pragma once
#include <stdbool.h>
#include <stdint.h>
void esp_rom_gpio_pad_select_gpio(uint32_t gpio);
void esp_rom_gpio_connect_out_signal(uint32_t gpio, uint32_t signal, bool out_inv, bool oen_inv);
