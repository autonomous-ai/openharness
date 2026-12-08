/* Pro supply, board V3 (PCB_LCD_ESP32P4_V3). The AXP2101 PMIC keeps the supply up by itself from VBUS, so there is no
 * latch to hold. The product runs from USB with no cell fitted: each boot parks the pins V3 gave to other chips and
 * switches the PMIC's chargers off (axp2101.c says what else is left at its OTP value, and why). */
#include "power.h"
#include "axp2101.h"
#include "board_i2c.h"
#include "board_pins.h"
#include "driver/gpio.h"
#include "esp_check.h"
#include "esp_log.h"

static const char *TAG = "power";

#define AXP_TIMEOUT_MS 50   // per transfer: the bus is shared with touch and the codecs, and a stuck PMIC must not hold boot

static bool s_done, s_chg_off, s_reported;
static char s_power[128];   // the AXP2101 power line, kept for power_report()
#if PRO_BEEP_BENCH
static i2c_master_dev_handle_t s_axp;   // kept for the bench's power_report_now()
#endif

void power_hold_init(void)
{
    // GPIO1 (TUSB320 INT_N) and GPIO3 (AXP2101 IRQ) are open-drain outputs of those chips, pulled up on the board:
    // plain inputs, never driven. GPIO1 is also an LP pad: gpio_config takes it over as digital instead of leaving
    // whatever mux state it booted with.
    const gpio_config_t in = {
        .pin_bit_mask = (1ULL << BSP_TUSB320_INT) | (1ULL << BSP_AXP2101_IRQ),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    ESP_ERROR_CHECK(gpio_config(&in));

    // USB2's VBUS off: the Pro never hosts. Level first, so the pin never drives high as it becomes an output.
    ESP_ERROR_CHECK(gpio_set_level(BSP_USB2_HOST_EN, 0));
    const gpio_config_t out = {.pin_bit_mask = 1ULL << BSP_USB2_HOST_EN, .mode = GPIO_MODE_OUTPUT};
    ESP_ERROR_CHECK(gpio_config(&out));
}

static bool axp_read(void *ctx, uint8_t reg, uint8_t *val)
{
    return i2c_master_transmit_receive(ctx, &reg, 1, val, 1, AXP_TIMEOUT_MS) == ESP_OK;
}

static bool axp_write(void *ctx, uint8_t reg, uint8_t val)
{
    const uint8_t w[2] = {reg, val};
    return i2c_master_transmit(ctx, w, sizeof(w), AXP_TIMEOUT_MS) == ESP_OK;
}

bool power_init(void)
{
    if (s_done) return s_chg_off;
    s_done = true;

    i2c_master_bus_handle_t bus = board_i2c_get();
    if (!bus) {
        ESP_LOGW(TAG, "no I2C bus; AXP2101 not set");
        return false;
    }
    const i2c_device_config_t cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = BSP_AXP2101_I2C_ADDR,
        .scl_speed_hz = BSP_I2C_FREQ_HZ,
    };
    i2c_master_dev_handle_t dev;
    if (i2c_master_bus_add_device(bus, &cfg, &dev) != ESP_OK) {
        ESP_LOGW(TAG, "AXP2101 add failed");
        return false;
    }
#if PRO_BEEP_BENCH
    s_axp = dev;
#endif
    const axp_bus_t axp = {.read = axp_read, .write = axp_write, .ctx = dev};
    char line[96];
    const axp_result_t r = axp2101_chargers_off(&axp, line, sizeof(line));
    if (r == AXP_CHG_OFF) {
        ESP_LOGI(TAG, "%s", line);
    } else {
        ESP_LOGW(TAG, "%s", line);
    }
    s_chg_off = r == AXP_CHG_OFF;
    axp2101_power_status(&axp, s_power, sizeof(s_power));
    ESP_LOGI(TAG, "%s", s_power);
    return s_chg_off;
}

void power_report(void)
{
    if (s_reported || !s_power[0]) return;
    s_reported = true;
    ESP_LOGI(TAG, "%s", s_power);
}
#if PRO_BEEP_BENCH

void power_report_now(void)
{
    if (!s_axp) {
        ESP_LOGW(TAG, "bench: no AXP2101");
        return;
    }
    const axp_bus_t axp = {.read = axp_read, .write = axp_write, .ctx = s_axp};
    char line[sizeof s_power];
    axp2101_power_status(&axp, line, sizeof line);
    ESP_LOGI(TAG, "bench: %s", line);
}
#endif
