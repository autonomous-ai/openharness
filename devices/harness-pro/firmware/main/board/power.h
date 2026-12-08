// Pro supply, board V3: the AXP2101 PMIC keeps the board up by itself (no latch); the firmware parks the pins V3 gave
// to other chips and switches the PMIC's chargers off.
#pragma once

#include <stdbool.h>

// First call in app_main: GPIO1 and GPIO3 become plain inputs and USB2's VBUS switch is held off.
// The name is kept from the earlier board's power latch.
void power_hold_init(void);

// Switches the AXP2101's chargers off (no cell is fitted), logs its state and its power line (kept for power_report());
// true when the chargers read back off. Idempotent: a later call returns the first result without touching the bus.
bool power_init(void);

// Logs the AXP2101 power line power_init() kept, once per boot: called at session up, because boot logs never reach
// the dial log. Nothing kept, nothing logged.
void power_report(void);
#if PRO_BEEP_BENCH

// The beep bench (#4851): reads the AXP2101's power line again now and logs it (power_init() must have added the PMIC).
void power_report_now(void);
#endif
