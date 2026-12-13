// power_pro.c on board V3: which pins power_hold_init() touches and how, and power_init() switching the AXP2101's
// chargers off through the real I2C adapter, against recorded GPIO calls and a fake AXP2101 register file.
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
#define MAX_XFERS 32
#define MAX_LOGS 8

// power_pro.c's ESP_LOGI lines (run.sh builds it with HOST_ESP_LOG_HOOK).
static char s_log[MAX_LOGS][128];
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
    *read = s_reg[write[0]];
    return ESP_OK;
}

esp_err_t i2c_master_transmit(i2c_master_dev_handle_t dev, const uint8_t *write, size_t write_size, int timeout_ms)
{
    assert(dev == (i2c_master_dev_handle_t)(void *)&s_dev_token);
    assert(write_size == 2);
    assert(s_xfers < MAX_XFERS);
    s_timeouts[s_xfers++] = timeout_ms;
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

int main(void)
{
    power_hold_init();
    check_hold_pins();

    // Review Focus 4: power_init() through the real I2C adapter.
    s_reg[0x03] = 0x4A;
    s_reg[0x18] = 0x0F;
    s_reg[0x00] = 0x20;
    s_reg[0x01] = 0x00;
    s_reg[0x20] = 0x04;
    s_reg[0x21] = 0x08;
    s_reg[0x14] = 0x06;
    s_reg[0x15] = 0x06;
    s_reg[0x16] = 0x01;
    s_reg[0x22] = 0x0A;
    s_reg[0x23] = 0x3F;
    s_reg[0x24] = 0x03;
    static const char power_line[] =
        "AXP2101 power on=0x04 off=0x08 vsysmin=0x06 vindpm=0x06 ilim=0x01 offen=0x0A uvp=0x3F voff=0x03";

    // Nothing read yet: nothing to report, and the report is still owed.
    power_report();
    assert(s_nlog == 0);

    const int gpio_events = s_nev;
    assert(power_init());
    // The serial console gets the power line at boot.
    bool at_boot = false;
    for (int i = 0; i < s_nlog; i++) at_boot |= strcmp(s_log[i], power_line) == 0;
    assert(at_boot);
    assert(s_nev == gpio_events);   // no pin is touched after power_hold_init
    assert(s_get_calls == 1 && s_add_calls == 1);
    assert(s_added.dev_addr_length == I2C_ADDR_BIT_LEN_7);
    assert(s_added.device_address == 0x34);
    assert(s_added.scl_speed_hz == 400000);
    assert(s_xfers > 0);
    for (int i = 0; i < s_xfers; i++) assert(s_timeouts[i] == 50);
    assert(s_reg[0x18] == 0x09);

    // Idempotent: the second call returns the first result and does not touch the bus.
    const int xfers = s_xfers;
    assert(power_init());
    assert(s_get_calls == 1 && s_add_calls == 1 && s_xfers == xfers);

    // After session up the kept line goes out once, without touching the bus; a later session up logs nothing.
    const int logs = s_nlog;
    power_report();
    assert(s_nlog == logs + 1 && strcmp(s_log[logs], power_line) == 0);
    power_report();
    assert(s_nlog == logs + 1 && s_xfers == xfers);

    printf("test_power_pins: ok\n");
    return 0;
}
