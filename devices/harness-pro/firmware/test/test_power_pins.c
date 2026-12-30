// power_pro.c on board V3: which pins power_hold_init() touches and how, power_init() switching the AXP2101's chargers
// off and setting its input limits, and the supply's minute read and line, through the real I2C adapter, against
// recorded GPIO calls and a fake AXP2101 register file. run.sh builds it three times: as the board answers with one
// limit refused; with -DAXP_TEST_CLEAN, as it answers with every limit held; and with -DAXP_TEST_ID=0x00, a chip at
// the address that is not an AXP2101.
#include <assert.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "board_i2c.h"
#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_log.h"
#include "power.h"

#define MAX_EVENTS 16
#define MAX_XFERS 96
#define MAX_LOGS 16

// power_pro.c's ESP_LOGI lines (run.sh builds it with HOST_ESP_LOG_HOOK).
static char s_log[MAX_LOGS][256];
static int s_nlog;

void host_esp_logi(const char *tag, const char *fmt, ...)
{
    (void)tag;
    assert(s_nlog < MAX_LOGS);
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(s_log[s_nlog++], sizeof s_log[0], fmt, ap);
    va_end(ap);
}

// Every gpio_config and gpio_set_level, in call order, so "level before output" can be checked.
typedef struct {
    bool is_config;
    gpio_config_t cfg;     // is_config
    int pin, level;        // !is_config
} gpio_event_t;

static gpio_event_t s_ev[MAX_EVENTS];
static int s_nev;

esp_err_t gpio_config(const gpio_config_t *cfg)
{
    assert(s_nev < MAX_EVENTS);
    s_ev[s_nev++] = (gpio_event_t){.is_config = true, .cfg = *cfg};
    return ESP_OK;
}

esp_err_t gpio_set_level(gpio_num_t gpio, uint32_t level)
{
    assert(s_nev < MAX_EVENTS);
    s_ev[s_nev++] = (gpio_event_t){.pin = gpio, .level = (int)level};
    return ESP_OK;
}

int gpio_get_level(gpio_num_t gpio)
{
    (void)gpio;
    return 0;
}

static bool is_output(gpio_mode_t mode) { return (mode & 2) != 0; }

// The fake bus: one AXP2101 as it powers up on USB with no cell (id 0x4A, chargers on).
static char s_bus_token, s_dev_token;
static int s_get_calls, s_add_calls, s_xfers;
static i2c_device_config_t s_added;
static int s_timeouts[MAX_XFERS];
static uint8_t s_reg[256];
static int s_fail_write = -1, s_fail_read = -1;   // the register whose write or read the chip does not answer
static uint8_t s_wreg[MAX_XFERS], s_wval[MAX_XFERS];
static int s_nwrites;

static bool wrote(uint8_t reg, uint8_t val)
{
    for (int i = 0; i < s_nwrites; i++)
        if (s_wreg[i] == reg && s_wval[i] == val) return true;
    return false;
}

// What power_read_supply() asks before it touches the bus: a recording, a beep.
static bool s_rec, s_beep;
bool pro_rec_active(void) { return s_rec; }
bool audio_beep_active(void) { return s_beep; }

i2c_master_bus_handle_t board_i2c_get(void)
{
    s_get_calls++;
    return (i2c_master_bus_handle_t)(void *)&s_bus_token;
}

esp_err_t i2c_master_bus_add_device(i2c_master_bus_handle_t bus, const i2c_device_config_t *cfg,
                                    i2c_master_dev_handle_t *ret)
{
    assert(bus == (i2c_master_bus_handle_t)(void *)&s_bus_token);
    s_add_calls++;
    s_added = *cfg;
    *ret = (i2c_master_dev_handle_t)(void *)&s_dev_token;
    return ESP_OK;
}

esp_err_t i2c_master_transmit_receive(i2c_master_dev_handle_t dev, const uint8_t *write, size_t write_size,
                                      uint8_t *read, size_t read_size, int timeout_ms)
{
    assert(dev == (i2c_master_dev_handle_t)(void *)&s_dev_token);
    assert(write_size == 1 && read_size == 1);
    assert(s_xfers < MAX_XFERS);
    s_timeouts[s_xfers++] = timeout_ms;
    if (write[0] == s_fail_read) return ESP_FAIL;
    *read = s_reg[write[0]];
    return ESP_OK;
}

esp_err_t i2c_master_transmit(i2c_master_dev_handle_t dev, const uint8_t *write, size_t write_size, int timeout_ms)
{
    assert(dev == (i2c_master_dev_handle_t)(void *)&s_dev_token);
    assert(write_size == 2);
    assert(s_xfers < MAX_XFERS);
    s_timeouts[s_xfers++] = timeout_ms;
    s_wreg[s_nwrites] = write[0];
    s_wval[s_nwrites++] = write[1];
    if (write[0] == s_fail_write) return ESP_FAIL;
    s_reg[write[0]] = write[1];
    return ESP_OK;
}

static void check_hold_pins(void)
{
    const uint64_t gpio1 = 1ULL << 1, gpio3 = 1ULL << 3, gpio50 = 1ULL << 50;

    // GPIO1 (TUSB320 INT_N) and GPIO3 (AXP2101 IRQ) are never given a level and never in an output's mask.
    for (int i = 0; i < s_nev; i++) {
        if (s_ev[i].is_config) {
            if (is_output(s_ev[i].cfg.mode)) assert((s_ev[i].cfg.pin_bit_mask & (gpio1 | gpio3)) == 0);
        } else {
            assert(s_ev[i].pin != 1 && s_ev[i].pin != 3);
        }
    }

    // Both become plain inputs, no pulls, no interrupts.
    bool parked = false;
    for (int i = 0; i < s_nev; i++) {
        const gpio_config_t *c = &s_ev[i].cfg;
        if (s_ev[i].is_config && (c->pin_bit_mask & gpio1) && (c->pin_bit_mask & gpio3)) {
            assert(c->mode == GPIO_MODE_INPUT);
            assert(c->pull_up_en == GPIO_PULLUP_DISABLE && c->pull_down_en == GPIO_PULLDOWN_DISABLE);
            assert(c->intr_type == GPIO_INTR_DISABLE);
            parked = true;
        }
    }
    assert(parked);

    // GPIO50 (USB2 VBUS switch) gets level 0 before it becomes an output, and never 1.
    int low_at = -1, output_at = -1;
    for (int i = 0; i < s_nev; i++) {
        if (!s_ev[i].is_config && s_ev[i].pin == 50) {
            assert(s_ev[i].level == 0);
            if (low_at < 0) low_at = i;
        }
        if (s_ev[i].is_config && is_output(s_ev[i].cfg.mode) && (s_ev[i].cfg.pin_bit_mask & gpio50) && output_at < 0)
            output_at = i;
    }
    assert(low_at >= 0 && output_at >= 0 && low_at < output_at);
}

#ifdef AXP_TEST_ID
// Another chip at the AXP2101's address (#5474): nothing is written to it, and the minute's read counts a failure
// without a transfer, on its line like any other minute's.
static void wrong_id(void)
{
    s_reg[0x03] = AXP_TEST_ID;
    s_reg[0x18] = 0x0F;
    s_reg[0x30] = 0x03;
    assert(!power_init());
    assert(s_nwrites == 0);
    assert(s_xfers > 0);   // the id was read
    const int xfers = s_xfers, logs = s_nlog;
    power_read_supply();
    assert(s_xfers == xfers && s_nwrites == 0);
    assert(s_nlog == logs + 1);
    assert(strcmp(s_log[logs], "power tag=alive vbus_mv=0 vsys_mv=0 pmic_c=0 vbus_good=0 ilim_active=0 thermal=0 "
                               "limits_set=0 power_reads=0 power_read_fails=1 power_skips=0") == 0);
}
#endif

#ifdef AXP_TEST_CLEAN
// A clean boot (#5474): every limit and the ADC enable hold, and the minute line, the one that reaches the dial log,
// says so with limits_set=1.
static void clean_boot(void)
{
    s_reg[0x03] = 0x4A;
    s_reg[0x18] = 0x0F;
    s_reg[0x00] = 0x20;   // VBUS good
    s_reg[0x14] = 0x45;   // other OTP limits than the board's
    s_reg[0x15] = 0x03;
    s_reg[0x16] = 0x01;
    s_reg[0x30] = 0x03;
    s_reg[0x38] = 0x13;   // VBUS 5000 mV
    s_reg[0x39] = 0x88;
    s_reg[0x3A] = 0x12;   // VSYS 4750 mV
    s_reg[0x3B] = 0x8E;
    s_reg[0x3C] = 0x1A;   // die raw 6894: 41 °C
    s_reg[0x3D] = 0xEE;
    assert(power_init());
    bool set = false;
    for (int i = 0; i < s_nlog; i++)
        set |= strcmp(s_log[i], "AXP2101 limits vsysmin=0x65 vindpm=0x06 ilim=0x04 adc=0x1F; set") == 0;
    assert(set);
    const int logs = s_nlog;
    power_read_supply();
    assert(s_nlog == logs + 1);
    assert(strcmp(s_log[logs], "power tag=alive vbus_mv=5000 vsys_mv=4750 pmic_c=41 vbus_good=1 ilim_active=0 "
                               "thermal=0 limits_set=1 power_reads=1 power_read_fails=0 power_skips=0") == 0);
}
#endif

void start_box_report(void) {}   // at the first session, behind the supply's line

int main(void)
{
    power_hold_init();
    check_hold_pins();
#ifdef AXP_TEST_ID
    wrong_id();
    printf("test_power_pins (id 0x%02X): ok\n", AXP_TEST_ID);
    return 0;
#endif
#ifdef AXP_TEST_CLEAN
    clean_boot();
    printf("test_power_pins (clean boot): ok\n");
    return 0;
#endif

    // Review Focus 4: power_init() through the real I2C adapter. The limits and power-off settings are what two V3 Pros'
    // boot logs read (#5474); the on/off record and uvp are example values.
    s_reg[0x03] = 0x4A;
    s_reg[0x18] = 0x0F;
    s_reg[0x00] = 0x20;
    s_reg[0x01] = 0x00;
    s_reg[0x20] = 0x04;
    s_reg[0x21] = 0x08;
    s_reg[0x14] = 0x65;
    s_reg[0x15] = 0x06;
    s_reg[0x16] = 0x04;
    s_reg[0x22] = 0x06;
    s_reg[0x23] = 0x3F;
    s_reg[0x24] = 0x00;
    s_reg[0x30] = 0x03;   // the ADC: the battery and TS channels on, VBUS, VSYS and die temperature off
    static const char status_line[] =
        "AXP2101 power on=0x04 off=0x08 vsysmin=0x65 vindpm=0x06 ilim=0x04 offen=0x06 uvp=0x3F voff=0x00";
    // The input current limit's write is not answered: a warning, and the boot goes on (#5474).
    s_fail_write = 0x16;

    // Nothing read yet: nothing to report, and the report is still owed.
    power_report();
    assert(s_nlog == 0);

    const int gpio_events = s_nev;
    assert(power_init());
    // The serial console gets the power line at boot.
    bool at_boot = false;
    for (int i = 0; i < s_nlog; i++) at_boot |= strcmp(s_log[i], status_line) == 0;
    assert(at_boot);
    assert(s_nev == gpio_events);   // no pin is touched after power_hold_init
    assert(s_get_calls == 1 && s_add_calls == 1);
    assert(s_added.dev_addr_length == I2C_ADDR_BIT_LEN_7);
    assert(s_added.device_address == 0x34);
    assert(s_added.scl_speed_hz == 400000);
    assert(s_xfers > 0);
    for (int i = 0; i < s_xfers; i++) assert(s_timeouts[i] == 50);
    assert(s_reg[0x18] == 0x09);
    // The limits and the ADC: each written, the failed one too, and the line says they did not all hold.
    assert(wrote(0x14, 0x65) && wrote(0x15, 0x06) && wrote(0x16, 0x04) && wrote(0x30, 0x1F));
    bool warned = false;
    for (int i = 0; i < s_nlog; i++)
        warned |= strcmp(s_log[i], "W: AXP2101 limits vsysmin=0x65 vindpm=0x06 ilim=0x04 adc=0x1F; NOT set") == 0;
    assert(warned);
    s_fail_write = -1;

    // Idempotent: the second call returns the first result and does not touch the bus.
    const int xfers = s_xfers;
    assert(power_init());
    assert(s_get_calls == 1 && s_add_calls == 1 && s_xfers == xfers);

    // After session up the kept line goes out once, without touching the bus; a later session up logs nothing.
    const int logs = s_nlog;
    power_report();
    assert(s_nlog == logs + 1 && strcmp(s_log[logs], status_line) == 0);
    power_report();
    assert(s_nlog == logs + 1 && s_xfers == xfers);

    // ---- the supply's minute read and its line (#5474) ----
    // Every minute's call logs one line, whatever the read did: the supply as last read, whether the boot's limits held
    // (here not: 0x16's write was refused, and that boot warning never reaches the dial log), and the reads since boot.
    s_reg[0x00] = 0x23;   // VBUS good, thermal regulation, input current limit
    s_reg[0x38] = 0x13;   // VBUS 5000 mV
    s_reg[0x39] = 0x88;
    s_reg[0x3A] = 0x12;   // VSYS 4750 mV
    s_reg[0x3B] = 0x8E;
    s_reg[0x3C] = 0x1A;   // die raw 6894: 41 °C
    s_reg[0x3D] = 0xEE;

    // The speaker reads the same supply while it plays, on its own task and outside the minute's counts.
    unsigned vbus = 0, vsys = 0;
    bool limited = false;
    s_beep = true;
    assert(power_supply(&vbus, &vsys, &limited) && vbus == 5000 && vsys == 4750 && limited);
    s_fail_read = 0x3A;
    assert(!power_supply(&vbus, &vsys, &limited));
    s_fail_read = -1;
    s_beep = false;

    // While a recording is open, and while a beep plays, the bus is left alone and the minute counted as skipped.
    int before = s_xfers, at = s_nlog;
    s_rec = true;
    power_read_supply();
    s_rec = false;
    s_beep = true;
    power_read_supply();
    s_beep = false;
    assert(s_xfers == before && s_nlog == at + 2);
    assert(strcmp(s_log[at], "power tag=alive vbus_mv=0 vsys_mv=0 pmic_c=0 vbus_good=0 ilim_active=0 thermal=0 "
                             "limits_set=0 power_reads=0 power_read_fails=0 power_skips=1") == 0);
    assert(strcmp(s_log[at + 1], "power tag=alive vbus_mv=0 vsys_mv=0 pmic_c=0 vbus_good=0 ilim_active=0 thermal=0 "
                                 "limits_set=0 power_reads=0 power_read_fails=0 power_skips=2") == 0);

    // A read: the values as decoded, each transfer bounded at 50 ms, nothing written.
    before = s_xfers;
    at = s_nlog;
    const int writes = s_nwrites;
    power_read_supply();
    assert(s_xfers > before && s_nwrites == writes);
    for (int i = before; i < s_xfers; i++) assert(s_timeouts[i] == 50);
    assert(s_nlog == at + 1);
    assert(strcmp(s_log[at], "power tag=alive vbus_mv=5000 vsys_mv=4750 pmic_c=41 vbus_good=1 ilim_active=1 thermal=1 "
                             "limits_set=0 power_reads=1 power_read_fails=0 power_skips=2") == 0);

    // A register that does not answer: a failed read counted, and the last good values stay.
    s_fail_read = 0x3B;
    s_reg[0x38] = 0x12;
    at = s_nlog;
    power_read_supply();
    s_fail_read = -1;
    assert(s_nlog == at + 1);
    assert(strcmp(s_log[at], "power tag=alive vbus_mv=5000 vsys_mv=4750 pmic_c=41 vbus_good=1 ilim_active=1 thermal=1 "
                             "limits_set=0 power_reads=1 power_read_fails=1 power_skips=2") == 0);

    printf("test_power_pins: ok\n");
    return 0;
}
