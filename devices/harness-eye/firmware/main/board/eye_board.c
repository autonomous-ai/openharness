// The board after its safe boot (eye_board_boot.c): the buses, the panel's power, and the expander's pins as the app
// reads them. The sequences follow Seeed's sensecap-watcher.c at the commit SEEED.md pins.
#include "board/eye_board.h"

#include <stdlib.h>

#include "board/eye_pins.h"
#include "driver/gpio.h"
#include "driver/spi_master.h"
#include "esp_err.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "pro_display.h"

static const char *TAG = "eye";

void eye_board_init(void)
{
    // Seeed's bsp_i2c_bus_init holds the panel's lines and backlight low while its rail is off, so nothing feeds the
    // panel through them. The QSPI bus takes the lines over in pro_display_init, which lights the backlight.
    static const int lcd_lines[] = {EYE_LCD_PCLK, EYE_LCD_DATA0, EYE_LCD_DATA1, EYE_LCD_DATA2,
                                    EYE_LCD_DATA3, EYE_LCD_CS,    EYE_LCD_BL};
    uint64_t mask = 0;
    for (size_t i = 0; i < sizeof lcd_lines / sizeof lcd_lines[0]; i++) {
        ESP_ERROR_CHECK(gpio_set_level(lcd_lines[i], 0));
        mask |= BIT64(lcd_lines[i]);
    }
    ESP_ERROR_CHECK(gpio_config(&(gpio_config_t){.pin_bit_mask = mask, .mode = GPIO_MODE_OUTPUT}));

    // Seeed's bsp_io_expander_init: the system rail settles 100 ms before the next comes on, and that one 50 ms.
    vTaskDelay(pdMS_TO_TICKS(100));
    ESP_ERROR_CHECK(esp_io_expander_set_level(eye_board_expander(), EYE_EXP_PWR_LCD, 1));
    vTaskDelay(pdMS_TO_TICKS(50));

    // SPI2, the Himax's bus (bsp_spi_bus_init). The SD slot shares it: its CS held high keeps a card off the bus, as
    // bsp_sscma_client_init does.
    ESP_ERROR_CHECK(gpio_set_level(EYE_SD_CS, 1));
    ESP_ERROR_CHECK(gpio_config(&(gpio_config_t){.pin_bit_mask = BIT64(EYE_SD_CS), .mode = GPIO_MODE_OUTPUT}));
    const spi_bus_config_t spi2 = {
        .mosi_io_num = EYE_SPI2_MOSI,
        .miso_io_num = EYE_SPI2_MISO,
        .sclk_io_num = EYE_SPI2_SCLK,
        .quadwp_io_num = -1,
        .quadhd_io_num = -1,
        .max_transfer_sz = 4095,
    };
    ESP_ERROR_CHECK(spi_bus_initialize(SPI2_HOST, &spi2, SPI_DMA_CH_AUTO));

    pro_display_init();
}

void eye_board_himax_power(bool on)
{
    if (esp_io_expander_set_level(eye_board_expander(), EYE_EXP_PWR_HIMAX, on) == ESP_OK) return;
    if (on) {
        ESP_LOGE(TAG, "eye board himax on fail");   // the camera's ready wait then fails the look
        return;
    }
    // A Himax left powered could answer on the cable's other port with no signal shown: the reboot's first act
    // powers it off.
    ESP_LOGE(TAG, "eye board himax off fail");
    abort();
}

bool eye_board_wheel_down(void)
{
    uint32_t level;
    // Low while pressed. A failed read (the driver logs it) is no press.
    return esp_io_expander_get_level(eye_board_expander(), EYE_EXP_WHEEL, &level) == ESP_OK && !level;
}

bool eye_board_vbus(void)
{
    uint32_t level;
    // Low while USB power is in (Seeed's factory firmware reads it so). A failed read is unplugged: it stops a capture
    // rather than lets one run.
    return esp_io_expander_get_level(eye_board_expander(), EYE_EXP_VBUS, &level) == ESP_OK && !level;
}
