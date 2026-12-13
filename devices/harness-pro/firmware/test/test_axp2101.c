// axp2101.c: the AXP2101's chargers switched off through a bus, run against a fake register file. Host-only, pure.
#include <assert.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "axp2101.h"

#define MAX_WRITES 8

typedef struct {
    uint8_t reg[256];
    bool read_fails[256];
    uint8_t fail_from_read[256];   // 0: never; N: the Nth read of the register and every later one fails
    uint8_t reads[256];
    bool write_fails[256];
    uint8_t sticky[256];    // bits a write cannot clear, as a chip that ignores the write would
    int writes;             // every write attempt, failed ones included
    uint8_t wreg[MAX_WRITES], wval[MAX_WRITES];
} fake_t;

static bool fake_read(void *ctx, uint8_t reg, uint8_t *val)
{
    fake_t *f = ctx;
    f->reads[reg]++;
    if (f->read_fails[reg] || (f->fail_from_read[reg] && f->reads[reg] >= f->fail_from_read[reg])) return false;
    *val = f->reg[reg];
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
    f->reg[reg] = val | (f->reg[reg] & f->sticky[reg]);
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

// The power-on/off record and supply limits, as a V3 board read them after the beep power loss: read, never written.
static fake_t powered(void)
{
    fake_t f = board();
    f.reg[0x20] = 0x04;
    f.reg[0x21] = 0x08;
    f.reg[0x14] = 0x06;
    f.reg[0x15] = 0x06;
    f.reg[0x16] = 0x01;
    f.reg[0x22] = 0x0A;
    f.reg[0x23] = 0x3F;
    f.reg[0x24] = 0x03;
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
    assert(strcmp(line, "AXP2101 power on=0x04 off=0x08 vsysmin=0x06 vindpm=0x06 ilim=0x01 offen=0x0A uvp=0x3F "
                        "voff=0x03") == 0);
    assert(f.writes == 0);
}

static void power_status_failed_read_is_its_field_only(void)
{
    fake_t f = powered();
    f.read_fails[0x21] = true;
    char line[128];
    power_status(&f, line, sizeof line);
    assert(strcmp(line, "AXP2101 power on=0x04 off=? vsysmin=0x06 vindpm=0x06 ilim=0x01 offen=0x0A uvp=0x3F "
                        "voff=0x03") == 0);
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
        "AXP2101 power on=0x04 off=0x08 vsysmin=0x06 vindpm=0x06 ilim=0x01 offen=0x0A uvp=0x3F voff=0x03";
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
    printf("test_axp2101: ok\n");
    return 0;
}
