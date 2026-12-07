// Board V3 (PCB_LCD_ESP32P4_V3): the pin map's numbers and the board table, on the host.
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "board.h"
#include "board_pins.h"
#include "driver/gpio.h"

_Static_assert(BSP_AXP2101_I2C_ADDR == 0x34, "AXP2101 at 0x34");
_Static_assert(BSP_AXP2101_IRQ == 3, "AXP2101 IRQ on GPIO3");
_Static_assert(BSP_TUSB320_INT == 1, "TUSB320 INT_N on GPIO1");
_Static_assert(BSP_USB2_HOST_EN == 50, "USB2 VBUS switch on GPIO50");
_Static_assert(BSP_PWR_BTN == 6, "side button on GPIO6");
_Static_assert(BSP_PWR_BTN_ACTIVE == 1, "side button active-high");
_Static_assert(BSP_I2S_DIN == 49, "mic data on GPIO49");
_Static_assert(BSP_WS2812_IO == 20, "WS2812 on GPIO20");
_Static_assert(BSP_HAPTIC_IO == 47, "haptic on GPIO47");

#if defined(BSP_IP5306_I2C_ADDR)
#error "BSP_IP5306_I2C_ADDR: V3 has no IP5306"
#endif
#if defined(BSP_PWR_HOLD)
#error "BSP_PWR_HOLD: V3 has no power latch"
#endif
#if defined(BSP_VBAT_ADC_GPIO)
#error "BSP_VBAT_ADC_GPIO: V3 has no VBAT divider"
#endif
#if defined(BSP_VBAT_DIVIDER)
#error "BSP_VBAT_DIVIDER: V3 has no VBAT divider"
#endif

// board_pro.c links against these (board_pro_hold_coprocessor); this test reads only the table.
esp_err_t gpio_config(const gpio_config_t *cfg)
{
    (void)cfg;
    return ESP_OK;
}

esp_err_t gpio_set_level(gpio_num_t gpio, uint32_t level)
{
    (void)gpio;
    (void)level;
    return ESP_OK;
}

int gpio_get_level(gpio_num_t gpio)
{
    (void)gpio;
    return 0;
}

int main(void)
{
    assert(strcmp(board_describe(), "board=harness-pro rev=v3 touch=gt911 pmic=axp2101 lcd=st7703/720x720") == 0);
    assert(strcmp(board()->name, "harness-pro") == 0);
    printf("test_board_v3: ok\n");
    return 0;
}
