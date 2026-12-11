// The Pro's panel interface (pro_display.h) on the Watcher's glass: the SPD2010, 412 x 412 RGB565 in QSPI on SPI3,
// brought up as Seeed's bsp_lcd_pannel_init does. pro_frame.c rasterises into one strip while the other is on the wire.
#include "pro_display.h"

#include <assert.h>
#include <stdlib.h>

#include "board/eye_pins.h"
#include "driver/gpio.h"
#include "driver/spi_master.h"
#include "esp_attr.h"
#include "esp_err.h"
#include "esp_heap_caps.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_spd2010.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static const char *TAG = "eye";

#define EYE_PANEL_PX 412
_Static_assert(HT_WIDTH == EYE_PANEL_PX && HT_HEIGHT == EYE_PANEL_PX, "the compositor draws the panel's square");
// Seeed's DRV_LCD_PIXEL_CLK_HZ: twice the driver's QSPI default, and what Seeed's firmware runs this panel at.
#define EYE_PANEL_PCLK_HZ (40 * 1000 * 1000)
// A strip of 412 x 24 takes about 1 ms on the wire: past this the panel is wedged, and the reboot brings it up again.
#define EYE_PANEL_WAIT_MS 250

static esp_lcd_panel_handle_t s_panel;
static SemaphoreHandle_t s_done;
static uint16_t *s_strip[2];
static bool s_in_flight;

static bool IRAM_ATTR color_done(esp_lcd_panel_io_handle_t io, esp_lcd_panel_io_event_data_t *edata, void *ctx)
{
    (void)io;
    (void)edata;
    (void)ctx;
    BaseType_t woken = pdFALSE;
    xSemaphoreGiveFromISR(s_done, &woken);
    return woken == pdTRUE;
}

void pro_display_init(void)
{
    s_done = xSemaphoreCreateBinary();
    for (int i = 0; i < 2; i++)
        s_strip[i] = heap_caps_malloc(PRO_STRIP_PX * sizeof(uint16_t), MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA);
    if (!s_done || !s_strip[0] || !s_strip[1]) {
        ESP_LOGE(TAG, "eye panel nomem");
        abort();
    }

    // One strip is the largest transfer.
    const spi_bus_config_t bus = SPD2010_PANEL_BUS_QSPI_CONFIG(EYE_LCD_PCLK, EYE_LCD_DATA0, EYE_LCD_DATA1, EYE_LCD_DATA2,
                                                               EYE_LCD_DATA3, PRO_STRIP_PX * sizeof(uint16_t));
    ESP_ERROR_CHECK(spi_bus_initialize(SPI3_HOST, &bus, SPI_DMA_CH_AUTO));
    esp_lcd_panel_io_spi_config_t io_config = SPD2010_PANEL_IO_QSPI_CONFIG(EYE_LCD_CS, color_done, NULL);
    io_config.pclk_hz = EYE_PANEL_PCLK_HZ;
    esp_lcd_panel_io_handle_t io;
    ESP_ERROR_CHECK(esp_lcd_new_panel_io_spi((esp_lcd_spi_bus_handle_t)SPI3_HOST, &io_config, &io));

    spd2010_vendor_config_t vendor = {.flags.use_qspi_interface = 1};
    const esp_lcd_panel_dev_config_t panel = {
        .reset_gpio_num = -1,   // no reset line: esp_lcd_panel_reset sends the software reset
        .rgb_ele_order = LCD_RGB_ELEMENT_ORDER_RGB,
        .bits_per_pixel = 16,
        .vendor_config = &vendor,
    };
    ESP_ERROR_CHECK(esp_lcd_new_panel_spd2010(io, &panel, &s_panel));
    ESP_ERROR_CHECK(esp_lcd_panel_reset(s_panel));
    ESP_ERROR_CHECK(esp_lcd_panel_init(s_panel));
    ESP_ERROR_CHECK(esp_lcd_panel_disp_on_off(s_panel, true));
    // Seeed's default brightness is 100%, so the line is simply high (eye_board_init made it an output).
    ESP_ERROR_CHECK(gpio_set_level(EYE_LCD_BL, 1));
}

uint16_t *pro_panel_strip(int which) { return s_strip[which & 1]; }

void pro_panel_submit(int x, int y, int w, int h, const uint16_t *buf)
{
    assert(s_panel && w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= EYE_PANEL_PX && y + h <= EYE_PANEL_PX);
    assert(x % PRO_X_ALIGN == 0 && w % PRO_X_ALIGN == 0 && w * h <= PRO_STRIP_PX);
    uint16_t *px = buf == s_strip[0] ? s_strip[0] : s_strip[1];
    assert(buf == px);
    // The raster is RGB565 in the CPU's little-endian order; the SPD2010 takes each pixel high byte first.
    for (int i = 0; i < w * h; i++) px[i] = __builtin_bswap16(px[i]);
    ESP_ERROR_CHECK(esp_lcd_panel_draw_bitmap(s_panel, x, y, x + w, y + h, px));
    s_in_flight = true;
}

void pro_panel_wait(void)
{
    if (!s_in_flight) return;
    if (xSemaphoreTake(s_done, pdMS_TO_TICKS(EYE_PANEL_WAIT_MS)) != pdTRUE) {
        ESP_LOGE(TAG, "eye panel timeout");
        abort();
    }
    s_in_flight = false;
}
