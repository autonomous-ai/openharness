// Harness Max's queries beside the Pro's pro_display.h, which max_display.c implements for the turned panel.
#pragma once
#include <stdbool.h>
#include <stdint.h>

// The open touch controller's I2C address (0x14 or 0x5D), or -1 while none is open.
int max_display_touch_addr(void);
// True while the PPA turns the strips; false once the CPU does (no PPA, or one turn refused, late or lost).
bool max_display_ppa(void);
// Strips from boot the CPU turned while the PPA was up, because the PPA could not turn them safely (max_turn_ppa_safe).
uint32_t max_display_ppa_cpu(void);
