#include "pro_display.h"

#include <assert.h>
#include <string.h>

#include "board_i2c.h"
#include "board_pins.h"
#include "gt911.h"
#include "pro_panel_bus.h"
#include "touch.h"
#include "touch_edge.h"
#include "touch_health.h"

#include "driver/gpio.h"
#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_lcd_mipi_dsi.h"
#include "esp_lcd_panel_ops.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

static const char *TAG = "pro_display";

// The Pro's own panel. Here, not in pro_display.h: Harness Max implements that header for a glass of another size.
#define PRO_DISPLAY_PX 720
_Static_assert(PRO_DISPLAY_PX == BSP_LCD_H_RES && PRO_DISPLAY_PX == BSP_LCD_V_RES, "square 720 glass");
_Static_assert(HT_WIDTH == PRO_DISPLAY_PX && HT_HEIGHT == PRO_DISPLAY_PX, "the Pro's driver draws its square glass");

/* Two internal DMA-capable strip buffers (PRO_STRIP_PX pixels each): the renderer fills one while the other is on the
 * wire. */

static esp_lcd_panel_handle_t s_panel;
static SemaphoreHandle_t      s_dma_done;
static uint16_t              *s_strip[2];
static bool                   s_in_flight;

static SemaphoreHandle_t       s_touch_wake;   // given by the INT's ISR
static i2c_master_dev_handle_t s_touch;
static gt911_points_t          s_touch_points;
static uint8_t                 s_touch_config;   // the GT911's config version, read at each open (touch_edge.h)
static int64_t                 s_touch_retry_at;
// Closed for failed reads: the next open clears the bus first (#5471).
static bool                    s_touch_failed;

/* The GT911's INT (#5491): each report it makes pulses the pin. The ISR runs from IRAM (the service is installed
 * IRAM-only) and does no I2C: it records the edge's time for the press-to-read measure and wakes the touch task.
 * Any edge, since the chip's factory trigger mode is not known and is not written; a pulse's two edges wake the task
 * once or twice, and a read with nothing new keeps the last points. */
static void IRAM_ATTR touch_int(void *arg)
{
    (void)arg;
    touch_health_edge((uint32_t)esp_timer_get_time());
    BaseType_t woken = pdFALSE;
    xSemaphoreGiveFromISR(s_touch_wake, &woken);
    if (woken) portYIELD_FROM_ISR();
}

bool pro_touch_wait(uint32_t timeout_ms) { return xSemaphoreTake(s_touch_wake, pdMS_TO_TICKS(timeout_ms)) == pdTRUE; }

// Every open's INT strap leaves the pin's interrupt off: armed again after each one.
static void touch_int_arm(void)
{
    ESP_ERROR_CHECK(gpio_set_intr_type(BSP_TOUCH_INT, GPIO_INTR_ANYEDGE));
    ESP_ERROR_CHECK(gpio_intr_enable(BSP_TOUCH_INT));
}

/* on_color_trans_done, not on_refresh_done: it reports that the pixels asked for by draw_bitmap have
 * landed in the framebuffer, which is what a copying push waits for. */
static bool IRAM_ATTR color_done(esp_lcd_panel_handle_t p, esp_lcd_dpi_panel_event_data_t *event, void *ctx)
{
    (void)p;
    (void)event;
    (void)ctx;
    BaseType_t wake = pdFALSE;
    xSemaphoreGiveFromISR(s_dma_done, &wake);
    return wake == pdTRUE;
}

void pro_display_init(void)
{
    s_dma_done = xSemaphoreCreateBinary();
    for (int i = 0; i < 2; i++)
        s_strip[i] = heap_caps_malloc((size_t)PRO_STRIP_PX * sizeof(uint16_t), MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA);
    assert(s_dma_done && s_strip[0] && s_strip[1]);

    /* Boost enabled with duty 0, so nothing is shown of an uninitialised framebuffer. */
    pro_backlight_init();
    ESP_ERROR_CHECK(pro_panel_bus_open(&s_panel, NULL));
    const esp_lcd_dpi_panel_event_callbacks_t cbs = { .on_color_trans_done = color_done };
    ESP_ERROR_CHECK(esp_lcd_dpi_panel_register_event_callbacks(s_panel, &cbs, NULL));

    s_touch_wake = xSemaphoreCreateBinary();
    assert(s_touch_wake);
    ESP_ERROR_CHECK(gpio_install_isr_service(ESP_INTR_FLAG_IRAM));
    ESP_ERROR_CHECK(gpio_isr_handler_add(BSP_TOUCH_INT, touch_int, NULL));
    if (touch_ctrl_open(&s_touch, &s_touch_config, false)) {
        touch_int_arm();
    } else {
        s_touch = NULL;
        s_touch_retry_at = esp_timer_get_time() + TOUCH_RETRY_US;
        ESP_LOGW(TAG, "touch not up; pro_touch_read() will retry");
    }
    ESP_LOGI(TAG, "%dx%d glass up", PRO_DISPLAY_PX, PRO_DISPLAY_PX);
}

uint16_t *pro_panel_strip(int which) { return s_strip[which & 1]; }

void pro_panel_submit(int x, int y, int w, int h, const uint16_t *buf)
{
    assert(s_panel && w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= PRO_DISPLAY_PX && y + h <= PRO_DISPLAY_PX);
    assert(buf == s_strip[0] || buf == s_strip[1]);
    xSemaphoreTake(s_dma_done, 0);   /* drop a stale give from an earlier timed-out push */
    ESP_ERROR_CHECK(esp_lcd_panel_draw_bitmap(s_panel, x, y, x + w, y + h, buf));
    s_in_flight = true;
}

void pro_panel_wait(void)
{
    if (!s_in_flight) return;
    if (xSemaphoreTake(s_dma_done, pdMS_TO_TICKS(250)) != pdTRUE) {
        ESP_LOGE(TAG, "DMA completion timeout");
        abort();
    }
    s_in_flight = false;
}

/* One read of the GT911, when its INT reports or at the safety poll (pro_touch.c). After TOUCH_STUCK_AFTER failed
 * reads in a row the controller is closed and reopened, soon once and then every 5 s until a read works
 * (touch_health_reopen_us): a wedged one does not recover by itself. The reopen first clears the bus (IDF's nine-clock
 * clear, which frees a device holding SDA, #5471), then redoes the strap, whose reset pulse frees a GT911 holding it.
 * The bus clear takes no bus lock and may cut a codec's transfer in flight, which that driver answers as a failed one;
 * it runs only once the bus already fails, at the reopen's cadence. */
pro_touch_sample_t pro_touch_poll(int *x, int *y)
{
    static unsigned errors;
    if (!s_touch) {
        if (esp_timer_get_time() < s_touch_retry_at) return PRO_TOUCH_NONE;
        s_touch_retry_at = esp_timer_get_time() + TOUCH_RETRY_US;
        touch_health_stats_t health;
        touch_health_stats(&health);
        if (s_touch_failed) i2c_master_bus_reset(board_i2c_get());
        if (!touch_ctrl_open(&s_touch, &s_touch_config, health.stuck)) {
            s_touch = NULL;
            return PRO_TOUCH_NONE;
        }
        touch_int_arm();
        s_touch_points.count = 0;
        errors = 0;
    }
    const int64_t start = esp_timer_get_time();
    const esp_err_t err = gt911_read(s_touch, &s_touch_points);
    const int64_t end = esp_timer_get_time();
    touch_health_read(err, (uint32_t)((end - start) / 1000), (uint32_t)(end / 1000));
    if (err != ESP_OK) {
        if (++errors >= TOUCH_STUCK_AFTER) {
            i2c_master_bus_rm_device(s_touch);
            s_touch = NULL;
            s_touch_retry_at = esp_timer_get_time() + touch_health_reopen_us(s_touch_failed);
            s_touch_failed = true;
            errors = 0;
        }
        return PRO_TOUCH_ERROR;
    }
    errors = 0;
    s_touch_failed = false;
    /* Read every contact the GT911 reports but accept only a single finger: extra fingers must cancel,
     * never be truncated into a tap. */
    const uint8_t count = s_touch_points.count;
    if (count == 0) return PRO_TOUCH_NONE;
    if (count != 1) return PRO_TOUCH_BAD;
    int tx = s_touch_points.x[0], ty = s_touch_points.y[0];
    if (tx < 0 || ty < 0 || tx >= PRO_DISPLAY_PX || ty >= PRO_DISPLAY_PX) return PRO_TOUCH_BAD;
    touch_edge_correct(s_touch_config, &tx, &ty);   // the module's edge stretch undone (#5567)
    if (x) *x = tx;
    if (y) *y = ty;
    return PRO_TOUCH_ONE;
}

bool pro_touch_read(int *x, int *y) { return pro_touch_poll(x, y) == PRO_TOUCH_ONE; }

void pro_display_set_brightness(uint8_t level) { pro_backlight_set(level < 20 ? 20 : level); }

void pro_display_power(bool on) { pro_backlight_enable(on); }

void pro_display_dark(void) { pro_backlight_off(); }

void pro_display_light_up(uint8_t level)
{
    enum { STEPS = 25, STEP_MS = 10 };
    if (level < 20) level = 20;
    for (int i = 1; i <= STEPS; i++) {
        pro_backlight_set((uint8_t)(level * i / STEPS));
        vTaskDelay(pdMS_TO_TICKS(STEP_MS));
    }
}
