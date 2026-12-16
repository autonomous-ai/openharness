// AXP2101 on board V3: no cell is fitted, so its chargers go off and its input limits are written at every boot (each
// unplug is a full power loss and the chip comes back at its OTP values), and its supply is read once a minute. Pure:
// the caller supplies the I2C bus.
#include "axp2101.h"

#include <stdarg.h>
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

// VBUS good and battery present, for the log line; VBUS good again, with the thermal regulation and input current limit
// bits, for the supply's minute read. Bits 1 and 0 are from general AXP2101 knowledge (the XPowersLib driver's
// getThermalRegulationStatus and getCurrentLimitStatus), not checked against the datasheet here.
#define AXP_REG_STATUS1        0x00
#define AXP_STATUS1_VBUS_SH    5
#define AXP_STATUS1_BATT_SH    3
#define AXP_STATUS1_THERMAL_SH 1
#define AXP_STATUS1_ILIM_SH    0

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

// A V3 board lost all power ~175 ms after the speaker opened for its first beep (2026-12-07). The chip keeps its own
// record of why it powered off and on, and these registers hold the supply limits that could have cut it. They are
// logged as raw hex on purpose: no decoding to get wrong, and whoever reads the line has the datasheet.
static const struct {
    const char *name;
    uint8_t reg;
} k_power_regs[] = {
    {"on", 0x20},        // power-on source
    {"off", 0x21},       // power-off source: VSYS undervoltage, VBUS overvoltage, DCDC under/overvoltage, die heat, PWRON, software
    {"vsysmin", 0x14},   // minimum system voltage
    {"vindpm", 0x15},    // input voltage limit (VINDPM)
    {"ilim", 0x16},      // VBUS input current limit
    {"offen", 0x22},     // which power-off sources are enabled
    {"uvp", 0x23},       // DCDC under/overvoltage power-off enables
    {"voff", 0x24},      // VSYS power-off threshold (VOFF)
};

void axp2101_power_status(const axp_bus_t *bus, char *line, size_t n)
{
    uint8_t id = 0;
    if (!bus->read(bus->ctx, AXP_REG_CHIP_ID, &id) || id != AXP_CHIP_ID) {
        snprintf(line, n, "AXP2101 power: not answering");
        return;
    }
    int len = snprintf(line, n, "AXP2101 power");
    for (size_t i = 0; i < sizeof k_power_regs / sizeof k_power_regs[0] && len >= 0 && (size_t)len < n; i++) {
        uint8_t v;
        char hex[5] = "?";
        if (bus->read(bus->ctx, k_power_regs[i].reg, &v)) snprintf(hex, sizeof hex, "0x%02X", v);
        len += snprintf(line + len, n - (size_t)len, " %s=%s", k_power_regs[i].name, hex);
    }
}

// ---- board V3's input limits, written at every boot (#5474) ----
// The chip comes back at its OTP values after every power loss, and with no cell each unplug is one, so the limits the
// board runs with are written on purpose rather than left to the OTP. The values are what two Pros' boot logs read.

// Each is a field of its register: only the field is written, the register's other bits go back as read, and only the
// field is checked on the read-back. The values are kept from V3's OTP; not yet measured against the board's peak draw
// (backlight 220/255 + 400 MHz + amp).
// AXP2101 datasheet, REG 14H (minimum system voltage control): bits 6:4 are the VSYS minimum, 4.1 V + 100 mV x n.
// n = 6: about 4.7 V (the boot logs' 0x65).
#define AXP_REG_VSYS_MIN 0x14
#define AXP_VSYS_MIN_MSK 0x70
#define AXP_VSYS_MIN_V3  0x60
// AXP2101 datasheet, REG 15H (input voltage limit control): bits 3:0 are VINDPM, 3.88 V + 80 mV x n. 6: about 4.36 V.
#define AXP_REG_VINDPM 0x15
#define AXP_VINDPM_MSK 0x0F
#define AXP_VINDPM_V3  0x06
// AXP2101 datasheet, REG 16H (input current limit control): bits 2:0 are the VBUS input current limit, 100, 500, 900,
// 1000, 1500 and 2000 mA for 0 to 5. 4: about 1500 mA.
#define AXP_REG_ILIM 0x16
#define AXP_ILIM_MSK 0x07
#define AXP_ILIM_V3  0x04

// REG 30H, the ADC channel enables, from general AXP2101 knowledge (the XPowersLib driver), not checked against the
// datasheet here: bit 2 VBUS, bit 3 VSYS, bit 4 die temperature, all three set. The others (bit 0 battery voltage,
// bit 1 the TS pin) are written back as read.
#define AXP_REG_ADC_EN    0x30
#define AXP_ADC_EN_SUPPLY 0x1C

static const struct {
    const char *name;
    uint8_t reg, mask, val;
} k_limits[] = {
    {"vsysmin", AXP_REG_VSYS_MIN, AXP_VSYS_MIN_MSK, AXP_VSYS_MIN_V3},
    {"vindpm", AXP_REG_VINDPM, AXP_VINDPM_MSK, AXP_VINDPM_V3},
    {"ilim", AXP_REG_ILIM, AXP_ILIM_MSK, AXP_ILIM_V3},
    {"adc", AXP_REG_ADC_EN, AXP_ADC_EN_SUPPLY, AXP_ADC_EN_SUPPLY},
};

// Appends to a line cut at `n`: once it is full, nothing more is written. Returns the length it would have.
__attribute__((format(printf, 4, 5))) static int append(char *line, size_t n, int len, const char *fmt, ...)
{
    if (len < 0 || (size_t)len >= n) return len;
    va_list ap;
    va_start(ap, fmt);
    const int more = vsnprintf(line + len, n - (size_t)len, fmt, ap);
    va_end(ap);
    return more < 0 ? more : len + more;
}

// Writes the bits in `mask` as `val` has them, the register's others as read, and reads it back into `back` ("?" when
// it cannot be read): true when the write went through and the field reads back as written. A register that cannot be
// read first is not written.
static bool write_field(const axp_bus_t *bus, uint8_t reg, uint8_t mask, uint8_t val, char back[5])
{
    uint8_t got;
    if (!bus->read(bus->ctx, reg, &got)) {
        snprintf(back, 5, "?");
        return false;
    }
    const bool wrote = bus->write(bus->ctx, reg, (uint8_t)((got & ~mask) | val));
    if (!bus->read(bus->ctx, reg, &got)) {
        snprintf(back, 5, "?");
        return false;
    }
    snprintf(back, 5, "0x%02X", got);
    return wrote && (got & mask) == val;
}

bool axp2101_limits_set(const axp_bus_t *bus, char *line, size_t n)
{
    bool set = true;
    int len = snprintf(line, n, "AXP2101 limits");
    for (size_t i = 0; i < sizeof k_limits / sizeof k_limits[0]; i++) {
        char back[5];
        set &= write_field(bus, k_limits[i].reg, k_limits[i].mask, k_limits[i].val, back);
        len = append(line, n, len, " %s=%s", k_limits[i].name, back);
    }
    append(line, n, len, "; %s", set ? "set" : "NOT set");
    return set;
}

// ---- the supply, read once a minute (#5474) ----
// The ADC results, high register first, 14 bits (the high register's top two bits are not the value's): REG 38H/39H
// VBUS and REG 3AH/3BH VSYS at 1 mV per LSB, REG 3CH/3DH the AXP2101's own die temperature (pmic_c, not the P4's),
// about 22 + (7274 - raw) / 20 °C. These registers and the formula are general AXP2101 knowledge (the XPowersLib
// driver), not checked against the datasheet here. Each register is read alone, as that driver does: the chip's
// auto-increment is not confirmed, so no burst read.
#define AXP_REG_VBUS_H 0x38
#define AXP_REG_VSYS_H 0x3A
#define AXP_REG_DIE_H  0x3C

static uint16_t adc14(uint8_t hi, uint8_t lo) { return (uint16_t)(((hi & 0x3Fu) << 8) | lo); }

// A conversion landing between the high and the low read would skew the value by 256 LSB (256 mV): the high byte is
// read again after the low one, and if it changed the value is read once more; if it changes again, the read fails.
static bool adc_read(const axp_bus_t *bus, uint8_t reg_h, uint16_t *out)
{
    for (int tries = 0; tries < 2; tries++) {
        uint8_t hi, lo, again;
        if (!bus->read(bus->ctx, reg_h, &hi) || !bus->read(bus->ctx, (uint8_t)(reg_h + 1), &lo) ||
            !bus->read(bus->ctx, reg_h, &again))
            return false;
        if (hi == again) {
            *out = adc14(hi, lo);
            return true;
        }
    }
    return false;
}

// 22 + (7274 - raw) / 20 °C to the nearest degree, halves up: floor((440 + 7274 - raw + 10) / 20) in twentieths.
static int16_t pmic_c(uint16_t raw)
{
    const int32_t t = 22 * 20 + 7274 - (int32_t)raw + 10;
    return (int16_t)(t >= 0 ? t / 20 : -((-t + 19) / 20));
}

bool axp2101_supply_read(const axp_bus_t *bus, axp_supply_t *out)
{
    uint8_t s1;
    uint16_t vbus, vsys, die;
    if (!bus->read(bus->ctx, AXP_REG_STATUS1, &s1) || !adc_read(bus, AXP_REG_VBUS_H, &vbus) ||
        !adc_read(bus, AXP_REG_VSYS_H, &vsys) || !adc_read(bus, AXP_REG_DIE_H, &die))
        return false;
    *out = (axp_supply_t){
        .vbus_mv = vbus,
        .vsys_mv = vsys,
        .pmic_c = pmic_c(die),
        .vbus_good = (s1 >> AXP_STATUS1_VBUS_SH) & 1u,
        .ilim_active = (s1 >> AXP_STATUS1_ILIM_SH) & 1u,
        .thermal = (s1 >> AXP_STATUS1_THERMAL_SH) & 1u,
    };
    return true;
}

// "power tag=alive": the name the line had when it rode the heartbeat's RAM line, kept for whoever reads the dial log.
int axp2101_supply_line(char *line, size_t n, const axp_supply_log_t *log)
{
    const axp_supply_t *s = &log->last;
    return snprintf(line, n,
                    "power tag=alive vbus_mv=%u vsys_mv=%u pmic_c=%d vbus_good=%u ilim_active=%u thermal=%u "
                    "limits_set=%u "
                    "power_reads=%lu power_read_fails=%lu power_skips=%lu",
                    (unsigned)s->vbus_mv, (unsigned)s->vsys_mv, (int)s->pmic_c, (unsigned)s->vbus_good,
                    (unsigned)s->ilim_active, (unsigned)s->thermal, (unsigned)log->limits_set,
                    (unsigned long)log->reads, (unsigned long)log->read_fails, (unsigned long)log->skips);
}
