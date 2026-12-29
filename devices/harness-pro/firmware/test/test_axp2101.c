// axp2101.c: the AXP2101's chargers switched off, its input limits and ADC set, and its supply read, through a bus run
// against a fake register file. Host-only, pure.
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "axp2101.h"
#include "cable/cable_link.h"

#define MAX_WRITES 8

typedef struct {
    uint8_t reg[256];
    bool read_fails[256];
    uint8_t fail_from_read[256];   // 0: never; N: the Nth read of the register and every later one fails
    uint8_t reads[256];
    bool write_fails[256];
    uint8_t sticky[256];    // bits a write cannot clear, as a chip that ignores the write would
    uint8_t toggles[256];   // bits a write flips, as a status bit the chip updates itself would
    uint8_t drift[256];     // reads after which the register steps up by one, as an ADC converting between reads
    int writes;             // every write attempt, failed ones included
    uint8_t wreg[MAX_WRITES], wval[MAX_WRITES];
} fake_t;

static bool fake_read(void *ctx, uint8_t reg, uint8_t *val)
{
    fake_t *f = ctx;
    f->reads[reg]++;
    if (f->read_fails[reg] || (f->fail_from_read[reg] && f->reads[reg] >= f->fail_from_read[reg])) return false;
    *val = f->reg[reg];
    if (f->drift[reg]) {
        f->drift[reg]--;
        f->reg[reg]++;
    }
    return true;
}

static bool fake_write(void *ctx, uint8_t reg, uint8_t val)
{
    fake_t *f = ctx;
    assert(f->writes < MAX_WRITES);
    f->wreg[f->writes] = reg;
    f->wval[f->writes] = val;
    f->writes++;
    if (f->write_fails[reg]) return false;
    f->reg[reg] = (uint8_t)((val | (f->reg[reg] & f->sticky[reg])) ^ f->toggles[reg]);
    return true;
}

// An AXP2101 on USB power, no cell, chargers on: the board as it powers up.
static fake_t board(void)
{
    fake_t f;
    memset(&f, 0, sizeof f);
    f.reg[0x03] = 0x4A;
    f.reg[0x18] = 0x0F;
    f.reg[0x00] = 0x20;
    f.reg[0x01] = 0x00;
    return f;
}

static axp_result_t run(fake_t *f, char *line, size_t n)
{
    axp_bus_t bus = {.read = fake_read, .write = fake_write, .ctx = f};
    return axp2101_chargers_off(&bus, line, n);
}

static bool ends_with(const char *s, const char *tail)
{
    size_t ls = strlen(s), lt = strlen(tail);
    return ls >= lt && strcmp(s + ls - lt, tail) == 0;
}

static void chargers_on_are_switched_off(void)
{
    fake_t f = board();
    char line[128];
    assert(run(&f, line, sizeof line) == AXP_CHG_OFF);
    assert(f.writes == 1);
    assert(f.wreg[0] == 0x18 && f.wval[0] == 0x09);
    assert(strcmp(line, "AXP2101 id=0x4A vbus=1 batt=0 chg=0 reg18=0x09; chargers off") == 0);
}

static void already_off_is_not_written(void)
{
    fake_t f = board();
    f.reg[0x18] = 0x08;
    char line[128];
    assert(run(&f, line, sizeof line) == AXP_CHG_OFF);
    assert(f.writes == 0);
    assert(ends_with(line, "reg18=0x08; chargers off"));
}

static void other_bits_are_written_back_as_read(void)
{
    fake_t f = board();
    f.reg[0x18] = 0xFF;
    char line[128];
    assert(run(&f, line, sizeof line) == AXP_CHG_OFF);
    assert(f.writes == 1);
    assert(f.wreg[0] == 0x18 && f.wval[0] == 0xF9);
}

static void wrong_id_is_no_pmic(void)
{
    fake_t f = board();
    f.reg[0x03] = 0x00;
    char line[128];
    assert(run(&f, line, sizeof line) == AXP_NO_PMIC);
    assert(f.writes == 0);
    assert(strcmp(line, "AXP2101 not answering at 0x34 (id=0x00)") == 0);
}

static void failed_id_read_is_no_pmic(void)
{
    fake_t f = board();
    f.read_fails[0x03] = true;
    char line[128];
    assert(run(&f, line, sizeof line) == AXP_NO_PMIC);
    assert(f.writes == 0);
    assert(strcmp(line, "AXP2101 not answering at 0x34 (id=?)") == 0);
}

static void failed_reg18_read_is_not_off(void)
{
    fake_t f = board();
    f.read_fails[0x18] = true;
    char line[128];
    assert(run(&f, line, sizeof line) == AXP_CHG_NOT_OFF);
    assert(f.writes == 0);
    assert(strstr(line, "reg18=?; chargers NOT off"));
}

static void failed_write_is_not_off(void)
{
    fake_t f = board();
    f.write_fails[0x18] = true;
    char line[128];
    assert(run(&f, line, sizeof line) == AXP_CHG_NOT_OFF);
    assert(strstr(line, "reg18=0x0F; chargers NOT off"));
}

// The write went through but REG 0x18 cannot be read back: nothing proves the chargers are off.
static void failed_read_back_is_not_off(void)
{
    fake_t f = board();
    f.fail_from_read[0x18] = 2;
    char line[128];
    assert(run(&f, line, sizeof line) == AXP_CHG_NOT_OFF);
    assert(f.writes == 1 && f.reg[0x18] == 0x09);
    assert(strstr(line, "reg18=0x0F; chargers NOT off"));
}

static void bit_still_set_is_not_off(void)
{
    fake_t f = board();
    f.sticky[0x18] = 0x02;
    char line[128];
    assert(run(&f, line, sizeof line) == AXP_CHG_NOT_OFF);
    assert(strstr(line, "reg18=0x0B"));
    assert(strstr(line, "chargers NOT off"));
}

static void status_fields(void)
{
    char line[128];

    fake_t f = board();
    f.read_fails[0x00] = true;
    assert(run(&f, line, sizeof line) == AXP_CHG_OFF);
    assert(strstr(line, "vbus=? batt=?"));

    f = board();
    f.read_fails[0x01] = true;
    assert(run(&f, line, sizeof line) == AXP_CHG_OFF);
    assert(strstr(line, "chg=?"));

    f = board();
    f.reg[0x01] = 0x20;
    run(&f, line, sizeof line);
    assert(strstr(line, "chg=1"));

    f = board();
    f.reg[0x01] = 0x40;
    run(&f, line, sizeof line);
    assert(strstr(line, "chg=2"));

    f = board();
    f.reg[0x00] = 0x08;
    run(&f, line, sizeof line);
    assert(strstr(line, "vbus=0 batt=1"));
}

// A caller's buffer shorter than the line: cut and NUL-terminated, never written past (the bytes after n stay as set).
static void small_buffer_is_cut(void)
{
    fake_t f = board();
    char buf[32];
    memset(buf, 'X', sizeof buf);
    assert(run(&f, buf, 16) == AXP_CHG_OFF);
    assert(strlen(buf) == 15);
    assert(buf[15] == '\0');
    for (size_t i = 16; i < sizeof buf; i++) assert(buf[i] == 'X');
}

// The power-on/off record and supply limits: read, never written. The limits and power-off settings (vsysmin, vindpm,
// ilim, offen, voff) are what two V3 Pros' boot logs read (#5474); the on/off record and uvp are example values.
static fake_t powered(void)
{
    fake_t f = board();
    f.reg[0x20] = 0x04;
    f.reg[0x21] = 0x08;
    f.reg[0x14] = 0x65;
    f.reg[0x15] = 0x06;
    f.reg[0x16] = 0x04;
    f.reg[0x22] = 0x06;
    f.reg[0x23] = 0x3F;
    f.reg[0x24] = 0x00;
    return f;
}

static void power_status(fake_t *f, char *line, size_t n)
{
    axp_bus_t bus = {.read = fake_read, .write = fake_write, .ctx = f};
    axp2101_power_status(&bus, line, n);
}

static void power_status_is_raw_hex(void)
{
    fake_t f = powered();
    char line[128];
    power_status(&f, line, sizeof line);
    assert(strcmp(line, "AXP2101 power on=0x04 off=0x08 vsysmin=0x65 vindpm=0x06 ilim=0x04 offen=0x06 uvp=0x3F "
                        "voff=0x00") == 0);
    assert(f.writes == 0);
}

static void power_status_failed_read_is_its_field_only(void)
{
    fake_t f = powered();
    f.read_fails[0x21] = true;
    char line[128];
    power_status(&f, line, sizeof line);
    assert(strcmp(line, "AXP2101 power on=0x04 off=? vsysmin=0x65 vindpm=0x06 ilim=0x04 offen=0x06 uvp=0x3F "
                        "voff=0x00") == 0);
    assert(f.writes == 0);
}

static void power_status_wrong_id_is_not_answering(void)
{
    fake_t f = powered();
    f.reg[0x03] = 0x00;
    char line[128];
    power_status(&f, line, sizeof line);
    assert(strcmp(line, "AXP2101 power: not answering") == 0);
    assert(f.writes == 0);

    f = powered();
    f.read_fails[0x03] = true;
    power_status(&f, line, sizeof line);
    assert(strcmp(line, "AXP2101 power: not answering") == 0);
    assert(f.writes == 0);
}

// Every buffer size from none to the whole line: cut and NUL-terminated, never written past n (the line is built
// field by field, so each step must stay inside what is left).
static void power_status_small_buffer_is_cut(void)
{
    static const char full[] =
        "AXP2101 power on=0x04 off=0x08 vsysmin=0x65 vindpm=0x06 ilim=0x04 offen=0x06 uvp=0x3F voff=0x00";
    for (size_t n = 0; n <= sizeof full; n++) {
        fake_t f = powered();
        char buf[sizeof full + 16];
        memset(buf, 'X', sizeof buf);
        power_status(&f, buf, n);
        for (size_t i = n; i < sizeof buf; i++) assert(buf[i] == 'X');
        if (n > 0) assert(strlen(buf) == n - 1 && strncmp(buf, full, n - 1) == 0);
        assert(f.writes == 0);
    }
}

// ---- the input limits and the ADC, written at every boot (#5474) ----

// The chip as it might come up with other OTP limits, and its ADC with only the battery and TS channels on.
static fake_t otp(void)
{
    fake_t f = board();
    f.reg[0x14] = 0x45;
    f.reg[0x15] = 0x03;
    f.reg[0x16] = 0x01;
    f.reg[0x30] = 0x03;
    return f;
}

static bool limits(fake_t *f, char *line, size_t n)
{
    axp_bus_t bus = {.read = fake_read, .write = fake_write, .ctx = f};
    return axp2101_limits_set(&bus, line, n);
}

static bool wrote(const fake_t *f, uint8_t reg, uint8_t val)
{
    for (int i = 0; i < f->writes; i++)
        if (f->wreg[i] == reg && f->wval[i] == val) return true;
    return false;
}

static void limits_are_written_and_read_back(void)
{
    fake_t f = otp();
    char line[128];
    assert(limits(&f, line, sizeof line));
    assert(f.writes == 4);
    assert(wrote(&f, 0x14, 0x65) && wrote(&f, 0x15, 0x06) && wrote(&f, 0x16, 0x04));
    assert(wrote(&f, 0x30, 0x1F));   // VBUS, VSYS and die temperature on; the battery and TS channels kept as read
    assert(f.reads[0x14] && f.reads[0x15] && f.reads[0x16]);   // each read back
    assert(strcmp(line, "AXP2101 limits vsysmin=0x65 vindpm=0x06 ilim=0x04 adc=0x1F; set") == 0);
}

// Already at the board's values, they are still written: on purpose at every boot, not left to the OTP.
static void limits_are_written_even_when_already_set(void)
{
    fake_t f = powered();
    f.reg[0x30] = 0x1C;
    char line[128];
    assert(limits(&f, line, sizeof line));
    assert(f.writes == 4);
    assert(wrote(&f, 0x14, 0x65) && wrote(&f, 0x15, 0x06) && wrote(&f, 0x16, 0x04) && wrote(&f, 0x30, 0x1C));
}

// A write that fails is reported and the rest still go out; the field shows what the chip holds.
static void failed_limit_write_is_not_set_and_the_rest_go_out(void)
{
    fake_t f = otp();
    f.write_fails[0x16] = true;
    char line[128];
    assert(!limits(&f, line, sizeof line));
    assert(wrote(&f, 0x14, 0x65) && wrote(&f, 0x15, 0x06) && wrote(&f, 0x30, 0x1F));
    assert(strcmp(line, "AXP2101 limits vsysmin=0x65 vindpm=0x06 ilim=0x01 adc=0x1F; NOT set") == 0);
}

// The write went through but reads back another value, or cannot be read back: not set.
static void limit_read_back_wrong_or_failed_is_not_set(void)
{
    fake_t f = otp();
    f.reg[0x15] = 0x0B;
    f.sticky[0x15] = 0x08;   // bit 3 stays set: 0x06 reads back 0x0E
    char line[128];
    assert(!limits(&f, line, sizeof line));
    assert(strcmp(line, "AXP2101 limits vsysmin=0x65 vindpm=0x0E ilim=0x04 adc=0x1F; NOT set") == 0);

    f = otp();
    f.fail_from_read[0x14] = 2;   // read, written, then not read back
    assert(!limits(&f, line, sizeof line));
    assert(wrote(&f, 0x14, 0x65));
    assert(strcmp(line, "AXP2101 limits vsysmin=? vindpm=0x06 ilim=0x04 adc=0x1F; NOT set") == 0);
}

// Each limit is a field of its register: the register is read first, and its other bits are written back as read. A
// register that cannot be read is not written.
static void limits_keep_the_other_bits(void)
{
    fake_t f = otp();
    f.reg[0x14] = 0x8F;   // bits 6:4 the field (0 here), bit 7 and bits 3:0 the others
    f.reg[0x15] = 0xF3;   // bits 3:0 the field
    f.reg[0x16] = 0xF9;   // bits 2:0 the field
    char line[128];
    assert(limits(&f, line, sizeof line));
    assert(f.writes == 4);
    assert(wrote(&f, 0x14, 0xEF) && wrote(&f, 0x15, 0xF6) && wrote(&f, 0x16, 0xFC));
    assert(strcmp(line, "AXP2101 limits vsysmin=0xEF vindpm=0xF6 ilim=0xFC adc=0x1F; set") == 0);

    f = otp();
    f.read_fails[0x15] = true;
    assert(!limits(&f, line, sizeof line));
    assert(f.writes == 3 && wrote(&f, 0x14, 0x65) && wrote(&f, 0x16, 0x04) && wrote(&f, 0x30, 0x1F));
    assert(strcmp(line, "AXP2101 limits vsysmin=0x65 vindpm=? ilim=0x04 adc=0x1F; NOT set") == 0);
}

// Only the field is checked on the read-back: a bit outside it that reads back changed (bit 7 of 0x14, bit 5 of 0x30)
// still counts as set.
static void limits_check_only_their_field(void)
{
    fake_t f = otp();
    f.toggles[0x14] = 0x80;
    f.toggles[0x30] = 0x20;
    char line[128];
    assert(limits(&f, line, sizeof line));
    assert(wrote(&f, 0x14, 0x65) && wrote(&f, 0x30, 0x1F));
    assert(strcmp(line, "AXP2101 limits vsysmin=0xE5 vindpm=0x06 ilim=0x04 adc=0x3F; set") == 0);
}

// The ADC enable keeps REG 0x30's other bits, so it needs them read first: unread, it is not written.
static void adc_enable_needs_its_register_read(void)
{
    fake_t f = otp();
    f.read_fails[0x30] = true;
    char line[128];
    assert(!limits(&f, line, sizeof line));
    assert(f.writes == 3 && !wrote(&f, 0x30, 0x1F));
    assert(strcmp(line, "AXP2101 limits vsysmin=0x65 vindpm=0x06 ilim=0x04 adc=?; NOT set") == 0);

    f = otp();
    f.write_fails[0x30] = true;   // refused: the line shows the channels still off
    assert(!limits(&f, line, sizeof line));
    assert(strstr(line, "adc=0x03; NOT set"));
}

static void limits_small_buffer_is_cut(void)
{
    static const char full[] = "AXP2101 limits vsysmin=0x65 vindpm=0x06 ilim=0x04 adc=0x1F; set";
    for (size_t n = 0; n <= sizeof full; n++) {
        fake_t f = otp();
        char buf[sizeof full + 16];
        memset(buf, 'X', sizeof buf);
        limits(&f, buf, n);
        for (size_t i = n; i < sizeof buf; i++) assert(buf[i] == 'X');
        if (n > 0) assert(strlen(buf) == n - 1 && strncmp(buf, full, n - 1) == 0);
    }
}

// ---- the supply, read once a minute (#5474) ----

static bool supply(fake_t *f, axp_supply_t *s)
{
    axp_bus_t bus = {.read = fake_read, .write = fake_write, .ctx = f};
    return axp2101_supply_read(&bus, s);
}

// A board on USB: VBUS 5000 mV (0x1388), VSYS 4750 mV (0x128E), die raw 6894 (0x1AEE: 22 + (7274 - 6894) / 20 = 41 °C).
static fake_t on_usb(void)
{
    fake_t f = powered();
    f.reg[0x00] = 0x20;
    f.reg[0x38] = 0x13;
    f.reg[0x39] = 0x88;
    f.reg[0x3A] = 0x12;
    f.reg[0x3B] = 0x8E;
    f.reg[0x3C] = 0x1A;
    f.reg[0x3D] = 0xEE;
    return f;
}

static void supply_decodes_the_adc(void)
{
    fake_t f = on_usb();
    axp_supply_t s;
    assert(supply(&f, &s));
    assert(s.vbus_mv == 5000 && s.vsys_mv == 4750 && s.pmic_c == 41);
    assert(f.writes == 0);   // a read writes nothing
    // Each value's high byte, its low byte, then its high byte again; no burst read.
    for (uint8_t hi = 0x38; hi < 0x3E; hi += 2) assert(f.reads[hi] == 2 && f.reads[hi + 1] == 1);

    // 14 bits: the high registers' top two bits are not the value's.
    f = on_usb();
    f.reg[0x38] |= 0xC0;
    f.reg[0x3A] |= 0xC0;
    f.reg[0x3C] |= 0xC0;
    assert(supply(&f, &s));
    assert(s.vbus_mv == 5000 && s.vsys_mv == 4750 && s.pmic_c == 41);

    // The temperature to the nearest degree, halves up, below 22 °C as above it: 7304 is 20.5 -> 21, 7284 is 21.5 -> 22,
    // 0x3FFF is -433.45 -> -433, 0 is 385.7 -> 386.
    static const struct { uint16_t raw; int c; } temps[] = {
        {7274, 22}, {7294, 21}, {7304, 21}, {7284, 22}, {6884, 42}, {0x3FFF, -433}, {0, 386},
    };
    for (size_t i = 0; i < sizeof temps / sizeof temps[0]; i++) {
        f = on_usb();
        f.reg[0x3C] = (uint8_t)(temps[i].raw >> 8);
        f.reg[0x3D] = (uint8_t)temps[i].raw;
        assert(supply(&f, &s));
        assert(s.pmic_c == temps[i].c);
    }
}

// A conversion between a value's high and low reads would skew it by 256 mV: when the high byte changes, the value is
// read once more; when it changes again, the read fails.
static void supply_high_byte_change_is_read_again(void)
{
    fake_t f = on_usb();
    f.drift[0x38] = 1;   // 0x13 at the first read, 0x14 from the second on
    axp_supply_t s;
    assert(supply(&f, &s));
    assert(s.vbus_mv == 0x1488 && s.vsys_mv == 4750 && s.pmic_c == 41);
    assert(f.reads[0x38] == 4 && f.reads[0x39] == 2);
    assert(f.reads[0x3A] == 2 && f.reads[0x3B] == 1);   // the other values read as usual

    f = on_usb();
    f.drift[0x3C] = 3;   // a new high byte at every read
    s = (axp_supply_t){.vbus_mv = 1234};
    assert(!supply(&f, &s));
    assert(s.vbus_mv == 1234);                          // left as it was
    assert(f.reads[0x3C] == 4 && f.reads[0x3D] == 2);   // read again once only
    assert(f.writes == 0);
}

// REG 0x00: bit 5 VBUS good, bit 1 thermal regulation, bit 0 input current limit active; the others (battery present,
// BATFET, ...) are none of these.
static void supply_status_bits(void)
{
    static const struct { uint8_t reg; bool good, ilim, thermal; } cases[] = {
        {0x20, true, false, false}, {0x21, true, true, false}, {0x22, true, false, true}, {0x23, true, true, true},
        {0x00, false, false, false}, {0x03, false, true, true}, {0xDC, false, false, false},
    };
    for (size_t i = 0; i < sizeof cases / sizeof cases[0]; i++) {
        fake_t f = on_usb();
        f.reg[0x00] = cases[i].reg;
        axp_supply_t s;
        assert(supply(&f, &s));
        assert(s.vbus_good == cases[i].good && s.ilim_active == cases[i].ilim && s.thermal == cases[i].thermal);
    }
}

// Any register that does not answer fails the whole read: no half-read value stands for the minute's.
static void supply_failed_read_is_no_reading(void)
{
    static const uint8_t regs[] = {0x00, 0x38, 0x39, 0x3A, 0x3B, 0x3C, 0x3D};
    for (size_t i = 0; i < sizeof regs; i++) {
        fake_t f = on_usb();
        f.read_fails[regs[i]] = true;
        axp_supply_t s = {.vbus_mv = 1234};
        assert(!supply(&f, &s));
        assert(s.vbus_mv == 1234);   // left as it was
        assert(f.writes == 0);
    }
}

// ---- the supply's minute line (#5474) ----

// ESP_LOGI's own prefix at its longest ("I (4294967295) power: "), the newline, and colour codes should they be on.
#define LOG_PREFIX_MAX (int)(sizeof "I (4294967295) power: " - 1 + 1 + 12)

static void supply_line_reads(void)
{
    const axp_supply_log_t log = {
        .last = {.vbus_mv = 5012, .vsys_mv = 4980, .pmic_c = 41, .vbus_good = true, .thermal = true},
        .limits_set = true,
        .reads = 58,
        .read_fails = 1,
        .skips = 2,
    };
    char line[AXP_SUPPLY_LINE_MAX];
    const int n = axp2101_supply_line(line, sizeof line, &log);
    assert(n == (int)strlen(line));
    assert(strcmp(line, "power tag=alive vbus_mv=5012 vsys_mv=4980 pmic_c=41 vbus_good=1 ilim_active=0 thermal=1 "
                        "limits_set=1 power_reads=58 power_read_fails=1 power_skips=2") == 0);
    const axp_supply_log_t cold = {.last = {.pmic_c = -12}};   // nothing read yet but a cold die; the limits not set
    axp2101_supply_line(line, sizeof line, &cold);
    assert(strcmp(line, "power tag=alive vbus_mv=0 vsys_mv=0 pmic_c=-12 vbus_good=0 ilim_active=0 thermal=0 "
                        "limits_set=0 power_reads=0 power_read_fails=0 power_skips=0") == 0);
}

// At its widest the line fits its buffer, and under the cable's log line bound with the log's prefix.
static void supply_line_widest_fits(void)
{
    const axp_supply_log_t log = {
        .last = {UINT16_MAX, UINT16_MAX, INT16_MIN, true, true, true},
        .limits_set = true,
        .reads = UINT32_MAX,
        .read_fails = UINT32_MAX,
        .skips = UINT32_MAX,
    };
    char line[1024];
    const int n = axp2101_supply_line(line, sizeof line, &log);
    assert(n == (int)strlen(line));
    assert(n < AXP_SUPPLY_LINE_MAX);
    assert(n + LOG_PREFIX_MAX < CABLE_LOG_LINE_MAX);
    assert(strcmp(line, "power tag=alive vbus_mv=65535 vsys_mv=65535 pmic_c=-32768 vbus_good=1 ilim_active=1 thermal=1 "
                        "limits_set=1 power_reads=4294967295 power_read_fails=4294967295 power_skips=4294967295") == 0);
}

int main(void)
{
    chargers_on_are_switched_off();
    already_off_is_not_written();
    other_bits_are_written_back_as_read();
    wrong_id_is_no_pmic();
    failed_id_read_is_no_pmic();
    failed_reg18_read_is_not_off();
    failed_write_is_not_off();
    failed_read_back_is_not_off();
    bit_still_set_is_not_off();
    status_fields();
    small_buffer_is_cut();
    power_status_is_raw_hex();
    power_status_failed_read_is_its_field_only();
    power_status_wrong_id_is_not_answering();
    power_status_small_buffer_is_cut();
    limits_are_written_and_read_back();
    limits_are_written_even_when_already_set();
    failed_limit_write_is_not_set_and_the_rest_go_out();
    limit_read_back_wrong_or_failed_is_not_set();
    adc_enable_needs_its_register_read();
    limits_small_buffer_is_cut();
    limits_keep_the_other_bits();
    limits_check_only_their_field();
    supply_decodes_the_adc();
    supply_high_byte_change_is_read_again();
    supply_status_bits();
    supply_failed_read_is_no_reading();
    supply_line_reads();
    supply_line_widest_fits();
    printf("test_axp2101: ok\n");
    return 0;
}
