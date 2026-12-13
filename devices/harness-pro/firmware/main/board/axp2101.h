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
