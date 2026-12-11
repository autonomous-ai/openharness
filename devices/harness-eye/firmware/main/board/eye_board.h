// The Watcher's board: the safe boot, the buses, the panel, the expander's pins and the LED.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "esp_io_expander.h"

// The first call of app_main, before anything else: the Himax off, then the LED off, then the system rail on. An
// expander or LED that will not come up aborts: the reboot tries again, and the LED keeps what it showed.
void eye_board_boot(void);
// SPI2 (the camera's bus), the panel's power, the panel (SPD2010 in QSPI on SPI3) and its backlight. After the boot.
void eye_board_init(void);
esp_io_expander_handle_t eye_board_expander(void);
// The Himax's power (expander pin 11). An off that fails aborts: the boot powers it off again.
void eye_board_himax_power(bool on);
// True while the wheel is pressed (expander pin 3). A cached read: the expander's INT on GPIO2 marks it stale. The wheel
// is its press alone: no knob, no turn.
bool eye_board_wheel_down(void);
// True while USB power is in (expander pin 2).
bool eye_board_vbus(void);
// The LED's colour; black clears it.
void eye_board_led(uint8_t r, uint8_t g, uint8_t b);
