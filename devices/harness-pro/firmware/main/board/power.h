// Pro supply, board V3: the AXP2101 PMIC keeps the board up by itself (no latch); the firmware parks the pins V3 gave
// to other chips, switches the PMIC's chargers off, sets its input limits and reads its supply once a minute.
#pragma once

#include <stdbool.h>

// First call in app_main: GPIO1 and GPIO3 become plain inputs and USB2's VBUS switch is held off.
// The name is kept from the earlier board's power latch.
void power_hold_init(void);

// Switches the AXP2101's chargers off (no cell is fitted), logs its state and its power line (kept for power_report()),
// then writes its input limits and turns its supply ADC on, each read back and logged (a failure is a warning, not
// fatal). True when the chargers read back off. Idempotent: a later call returns the first result without touching
// the bus.
bool power_init(void);

// Logs the AXP2101 power line power_init() kept, once per boot: called at session up, because boot logs never reach
// the dial log. Nothing kept, nothing logged.
void power_report(void);

// The supply as it is now, on the caller's task: the speaker reads it while it plays, which is the board's peak draw.
// limited: the chip holds the input current back. False when the AXP2101 did not answer (or none was found).
bool power_supply(unsigned *vbus_mv, unsigned *vsys_mv, bool *limited);

// The supply's minute read, on the render task's heartbeat: VBUS, VSYS, the AXP2101's own temperature and REG 0x00's
// status bits, logged on a line of their own with whether the boot's limits and the ADC enable held and the reads since
// boot (boot logs never reach the dial log; this line does). Skipped (and counted) while a recording or a beep is on; a
// read that fails is counted and the last good values stay. Each I2C transfer has a 50 ms timeout per wait; the read's
// whole bound is in the heartbeat's comment in pro_app.c.
void power_read_supply(void);
