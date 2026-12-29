// AXP2101 PMIC register logic, pure (no ESP-IDF) so it runs on the host against a fake register file.
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct {
    bool (*read)(void *ctx, uint8_t reg, uint8_t *val);    // true on success
    bool (*write)(void *ctx, uint8_t reg, uint8_t val);
    void *ctx;
} axp_bus_t;

typedef enum { AXP_NO_PMIC, AXP_CHG_OFF, AXP_CHG_NOT_OFF } axp_result_t;

// Checks the chip id, clears REG 0x18 bits 1-2, reads it back; formats one log line into `line`.
axp_result_t axp2101_chargers_off(const axp_bus_t *bus, char *line, size_t n);

// Reads (never writes) why the chip last powered on and off and its supply limits; formats one log line into `line`.
void axp2101_power_status(const axp_bus_t *bus, char *line, size_t n);

// Writes board V3's input limits (REG 0x14, 0x15, 0x16) and turns on the VBUS, VSYS and die temperature ADC channels
// (REG 0x30): each register is read, only its own field written (the other bits as read), and the field read back;
// formats one log line into `line`. True when every field reads back as written. A failure goes on to the next: none
// is fatal. For a chip axp2101_chargers_off() found.
bool axp2101_limits_set(const axp_bus_t *bus, char *line, size_t n);

// The supply as one read finds it: the ADC's VBUS and VSYS and the die temperature, and REG 0x00's status bits.
typedef struct {
    uint16_t vbus_mv, vsys_mv;
    int16_t pmic_c;
    bool vbus_good, ilim_active, thermal;
} axp_supply_t;

// Reads (never writes) the supply into `out`; false, and `out` untouched, if any register does not answer or an ADC
// value's high byte will not hold still across its low byte's read.
bool axp2101_supply_read(const axp_bus_t *bus, axp_supply_t *out);

// The supply's minute line: the last good read (zero until the first), whether the boot's limits and the ADC enable
// held (limits_set: a failed ADC enable makes it 0 too), and the reads since boot. Counts and states only. Boot logs
// never reach the dial log; this line does, once a minute.
typedef struct {
    axp_supply_t last;
    bool limits_set;
    uint32_t reads, read_fails, skips;   // done, failed, and skipped while a recording or a beep was on
} axp_supply_log_t;

// The line's buffer: its widest form fits, and with the log's prefix it stays under the cable's 512 B log line bound.
#define AXP_SUPPLY_LINE_MAX 192

// Formats the line into `line`; returns snprintf's count.
int axp2101_supply_line(char *line, size_t n, const axp_supply_log_t *log);
