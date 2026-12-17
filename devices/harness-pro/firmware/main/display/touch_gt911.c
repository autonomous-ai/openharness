/*
 * Harness Pro touch: opening a GT911 on the shared I2C bus.
 *
 * ⚠️ THE RESET SEQUENCE BELOW IS THE WHOLE POINT OF THIS FILE, and it is not a formality.
 *
 * A GT911 chooses its own I2C address from the level of its INT pin at the RISING EDGE of its RESET:
 * INT low picks 0x5D, INT high picks 0x14. So the pins have to be driven in one specific order, and the
 * order has to complete before anything probes the bus. Get it wrong — most easily by leaving INT
 * floating while reset is released — and the chip comes up at an address nobody is looking at, or does
 * not come up at all. The symptom is a touch controller that "is not on the bus", which sends you
 * looking at wiring that is fine.
 *
 * Every open runs it, a reopen after a stuck bus too (#5471): a chip that browned out with INT floating would
 * otherwise answer at its backup address. Nothing else pulses the reset pin: gt911_read reads the chip.
 */
#include "touch.h"

#include "board_i2c.h"
#include "board_pins.h"
#include "gt911.h"
#include "gt911_config.h"
#include "touch_edge.h"

#include <string.h>

#include "driver/gpio.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "touch";

/* The config block's transfers: 186 bytes is about 5 ms at 400 kHz, past a report's GT911_I2C_TIMEOUT_MS. Only at an
 * open, never on the read path. */
#define CONFIG_IO_TIMEOUT_MS 50
/* After a write the chip stores the block in its flash and restarts its scan: nothing touches it for the hardware
 * team's 300 ms (their patch and their test firmware both wait that long). Then its values are read back, at most this
 * many times this far apart, as their tool checks them. */
#define CONFIG_STORE_MS 300
#define CONFIG_CONFIRM_TRIES 5
#define CONFIG_CONFIRM_MS 50

static esp_err_t read_block(i2c_master_dev_handle_t dev, uint8_t block[GT911_CONFIG_LEN])
{
    const uint8_t reg[2] = { GT911_CONFIG_REG >> 8, GT911_CONFIG_REG & 0xFF };
    return i2c_master_transmit_receive(dev, reg, sizeof reg, block, GT911_CONFIG_LEN, CONFIG_IO_TIMEOUT_MS);
}

/* The hardware team's sensitivity (#5613), on the module the edge table was measured on: written only when a value
 * differs, since the chip keeps it across boots and firmware. A write the bus refused is tried again at the next open
 * (a reopen after a stuck bus too); one the chip took but did not hold is not, until the next boot, so a chip that
 * will not keep it is not written to at every open. What happened is said once a boot. */
static void tune_sensitivity(i2c_master_dev_handle_t dev, uint8_t block[GT911_CONFIG_LEN])
{
    static bool s_said, s_unheld;
    const gt911_tuning_t *t = &GT911_TUNING;
    if (block[0] != TOUCH_EDGE_CONFIG || s_unheld) return;   // another module's config is its own
    if (!gt911_config_tune(block, t)) {
        if (s_said) return;
        s_said = true;
        if (gt911_config_has(block, t))
            ESP_LOGI(TAG, "GT911 sensitivity already set: touch %u / leave %u, shake %u, report %u ms, idle %u s",
                     t->touch_level, t->leave_level, t->shake, 5u + t->report, t->idle_s);
        else
            ESP_LOGW(TAG, "GT911 config block misread (checksum) — sensitivity left alone");
        return;
    }
    uint8_t out[2 + GT911_CONFIG_LEN] = { GT911_CONFIG_REG >> 8, GT911_CONFIG_REG & 0xFF };
    memcpy(out + 2, block, GT911_CONFIG_LEN);
    esp_err_t err = i2c_master_transmit(dev, out, sizeof out, CONFIG_IO_TIMEOUT_MS);
    if (err == ESP_OK) vTaskDelay(pdMS_TO_TICKS(CONFIG_STORE_MS));
    for (int i = 0; err == ESP_OK && i < CONFIG_CONFIRM_TRIES; i++) {
        if (i) vTaskDelay(pdMS_TO_TICKS(CONFIG_CONFIRM_MS));
        if (read_block(dev, block) == ESP_OK && gt911_config_has(block, t)) {
            s_said = true;
            ESP_LOGI(TAG, "GT911 sensitivity written: touch %u / leave %u, shake %u, report %u ms, idle %u s",
                     t->touch_level, t->leave_level, t->shake, 5u + t->report, t->idle_s);
            return;
        }
    }
    s_unheld = err == ESP_OK;
    if (!s_said) {
        s_said = true;
        ESP_LOGW(TAG, "GT911 sensitivity could not be written (%s) — %s", err == ESP_OK ? "not read back" : esp_err_to_name(err),
                 s_unheld ? "not tried again this boot" : "tried again at the next open");
    }
}

/* INT low → RESET low 20 ms → RESET high → 50 ms to settle → INT released to input.
 * The 20 ms and the 50 ms are the vendor's, and both matter: the first is the reset pulse the chip
 * needs to see, the second is how long it takes to read its own straps and answer on the bus. */
static void reset_into_primary_address(void)
{
    const gpio_config_t out = {
        .pin_bit_mask = (1ULL << BSP_TOUCH_RST) | (1ULL << BSP_TOUCH_INT),
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&out);

    gpio_set_level(BSP_TOUCH_INT, 0);     /* the strap: low selects 0x5D */
    gpio_set_level(BSP_TOUCH_RST, 0);
    vTaskDelay(pdMS_TO_TICKS(20));
    gpio_set_level(BSP_TOUCH_RST, 1);     /* the edge that latches the address */
    vTaskDelay(pdMS_TO_TICKS(50));

    const gpio_config_t in = {
        .pin_bit_mask = 1ULL << BSP_TOUCH_INT,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&in);
}

bool touch_ctrl_open(i2c_master_dev_handle_t *out_dev, uint8_t *out_config, bool quiet)
{
    reset_into_primary_address();

    i2c_master_bus_handle_t bus = board_i2c_get();
    if (!bus) {
        if (!quiet) ESP_LOGW(TAG, "shared i2c bus unavailable — touch disabled");
        return false;
    }

    /* Which address answered is a FACT ABOUT THE BOARD, not a preference: the strap above should make it
     * 0x5D every time, so a board that answers on 0x14 means the sequence did not take and is worth a
     * line in the log rather than a silent fallback. */
    uint16_t addr = BSP_TOUCH_ADDR;
    if (i2c_master_probe(bus, BSP_TOUCH_ADDR, 50) != ESP_OK) {
        if (i2c_master_probe(bus, BSP_TOUCH_ADDR_ALT, 50) != ESP_OK) {
            if (!quiet) ESP_LOGW(TAG, "GT911 answered at neither 0x%02X nor 0x%02X — check the reset order",
                                 BSP_TOUCH_ADDR, BSP_TOUCH_ADDR_ALT);
            return false;
        }
        ESP_LOGW(TAG, "GT911 came up at its backup address 0x%02X — the INT strap did not take",
                 BSP_TOUCH_ADDR_ALT);
        addr = BSP_TOUCH_ADDR_ALT;
    }

    /* Read by gt911_read, every transfer bounded (#5471). Its points are the glass's as they are: confirmed on the
     * glass, a touch on the top-left corner mark puts the cursor on the top-left corner, with no mirror and no swap.
     * Once the strap has released INT, the chip pulses it for each report: pro_display.c arms its interrupt (#5491). */
    const i2c_device_config_t cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = addr,
        .scl_speed_hz = BSP_I2C_FREQ_HZ,
    };
    i2c_master_dev_handle_t dev = NULL;
    if (i2c_master_bus_add_device(bus, &cfg, &dev) != ESP_OK) {
        if (!quiet) ESP_LOGW(TAG, "GT911 could not be added to the bus — touch disabled");
        return false;
    }

    /* The config block. Its version, its first byte, says whether the edge table was measured on this chip's config
     * (touch_edge.h, #5567). A chip that answers the probe but not this read is not up: the caller retries. */
    uint8_t block[GT911_CONFIG_LEN];
    if (read_block(dev, block) != ESP_OK) {
        i2c_master_bus_rm_device(dev);
        if (!quiet) ESP_LOGW(TAG, "GT911 config could not be read — touch disabled");
        return false;
    }
    const uint8_t config = block[0];
    tune_sensitivity(dev, block);
    static bool s_told;   // a module of another config is named once a boot, not at every reopen
    if (config != TOUCH_EDGE_CONFIG && !s_told) {
        s_told = true;
        ESP_LOGW(TAG, "GT911 config v0x%02X, not v0x%02X: its edges are not corrected", config, TOUCH_EDGE_CONFIG);
    }

    ESP_LOGI(TAG, "GT911 @ 0x%02X · %dx%d · config v0x%02X", addr, BSP_LCD_H_RES, BSP_LCD_V_RES, config);
    *out_dev = dev;
    *out_config = config;
    return true;
}
