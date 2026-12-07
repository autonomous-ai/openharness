// AXP2101 on board V3: no cell is fitted, so its chargers go off at every boot (each unplug is a full power loss and
// the chip comes back at its OTP values). Pure: the caller supplies the I2C bus.
#include "axp2101.h"

#include <stdio.h>

// Only names the chip in the log line; the caller adds the device at its pin map's address.
#define AXP_I2C_ADDR 0x34

// Reads 0x4A on an AXP2101; anything else and the chip is left alone.
#define AXP_REG_CHIP_ID 0x03
#define AXP_CHIP_ID     0x4A

// Charger, fuel gauge and watchdog enables. Only bit 1 (cell charger) and bit 2 (button-cell charger) are cleared:
// bit 3 (fuel gauge) and bit 0 (watchdog) are written back as read, and battery detection (REG 0x68) is never written,
// because with detection off the PMIC may take a missing cell as present and apply its low-battery power-off.
#define AXP_REG_CHG_CTRL      0x18
#define AXP_CHG_CTRL_CHARGERS 0x06

// Read for the log line only: VBUS good and battery present.
#define AXP_REG_STATUS1     0x00
#define AXP_STATUS1_VBUS_SH 5
#define AXP_STATUS1_BATT_SH 3

// Read for the log line only: charge state, 0 standby, 1 charging, 2 discharging.
#define AXP_REG_STATUS2     0x01
#define AXP_STATUS2_CHG_SH  5
#define AXP_STATUS2_CHG_MSK 0x03

// One status field for the line: its digit, or "?" when its register could not be read.
static const char *field(bool ok, unsigned v)
{
    static const char *const digits[] = {"0", "1", "2", "3"};
    return ok ? digits[v] : "?";
}

axp_result_t axp2101_chargers_off(const axp_bus_t *bus, char *line, size_t n)
{
    uint8_t id = 0;
    bool id_ok = bus->read(bus->ctx, AXP_REG_CHIP_ID, &id);
    if (!id_ok || id != AXP_CHIP_ID) {
        if (id_ok)
            snprintf(line, n, "AXP2101 not answering at 0x%02X (id=0x%02X)", AXP_I2C_ADDR, id);
        else
            snprintf(line, n, "AXP2101 not answering at 0x%02X (id=?)", AXP_I2C_ADDR);
        return AXP_NO_PMIC;
    }

    // `ctrl` keeps the last successful read of REG 0x18, which is what the line reports.
    uint8_t ctrl = 0;
    bool ctrl_ok = bus->read(bus->ctx, AXP_REG_CHG_CTRL, &ctrl);
    bool off = ctrl_ok && !(ctrl & AXP_CHG_CTRL_CHARGERS);
    if (ctrl_ok && !off && bus->write(bus->ctx, AXP_REG_CHG_CTRL, (uint8_t)(ctrl & ~AXP_CHG_CTRL_CHARGERS))) {
        uint8_t back;
        if (bus->read(bus->ctx, AXP_REG_CHG_CTRL, &back)) {
            ctrl = back;
            off = !(back & AXP_CHG_CTRL_CHARGERS);
        }
    }

    uint8_t s1 = 0, s2 = 0;
    bool s1_ok = bus->read(bus->ctx, AXP_REG_STATUS1, &s1);
    bool s2_ok = bus->read(bus->ctx, AXP_REG_STATUS2, &s2);
    char reg18[5] = "?";
    if (ctrl_ok) snprintf(reg18, sizeof reg18, "0x%02X", ctrl);
    snprintf(line, n, "AXP2101 id=0x%02X vbus=%s batt=%s chg=%s reg18=%s; chargers %s", id,
             field(s1_ok, (s1 >> AXP_STATUS1_VBUS_SH) & 1u), field(s1_ok, (s1 >> AXP_STATUS1_BATT_SH) & 1u),
             field(s2_ok, (s2 >> AXP_STATUS2_CHG_SH) & AXP_STATUS2_CHG_MSK), reg18, off ? "off" : "NOT off");
    return off ? AXP_CHG_OFF : AXP_CHG_NOT_OFF;
}
