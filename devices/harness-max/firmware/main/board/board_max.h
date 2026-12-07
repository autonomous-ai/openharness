// The Harness Max bring-up board (pins_max.h): the Wi-Fi coprocessor held in reset, and the board's boot lines.
#pragma once

#include <stdbool.h>

// First line of app_main. GPIO54's level is set low before the pin becomes an output (it never glitches high), as
// input-output so the pad reads back. True when it reads low.
bool board_max_hold_coprocessor(void);

// Logs the board line, then "coprocessor held in reset (GPIO54 low)" when held; else
// ESP_LOGE "coprocessor not held: GPIO54 reads high".
void board_max_describe(bool held);
