// Harness Max's glass behind the Pro's pro_display.h. The app draws on a 1920 x 480 landscape glass, but the OTA7290B's
// one framebuffer (PSRAM, scanned by the panel all the time) is 480 x 1920 portrait. pro_frame.c rasterises each strip
// into one of two internal buffers. The PPA turns the strip straight into its place in the framebuffer, and the CPU
// rasterises the next strip meanwhile. When the PPA cannot be set up, or refuses a turn, the CPU turns the strip
// (max_turn_pixels), esp_lcd_panel_draw_bitmap copies it in, and that goes on for every later strip. Touch points are
// turned back the other way.
//
// Cache: the framebuffer has two writers, and they never overlap. Before a PPA turn starts, its driver drops the
// framebuffer's cache lines for the panel rows the turn writes, without writing them back. The CPU's copy (a memcpy:
// max_panel.c turns the panel's 2D-DMA copies off) writes its rows back before draw_bitmap returns. pro_frame.c waits
// for each strip to land before it submits the next, so one turn is in flight at a time, the CPU never writes while a
// turn is landing, and no line the PPA drops holds pixels not yet written back.
#include "max_display.h"
#include "pro_display.h"

#include <assert.h>
#include <stdlib.h>

#include "max_panel.h"
#include "max_touch.h"
#include "max_turn.h"
#include "max_turn_ppa.h"
#include "pins_max.h"

#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_lcd_mipi_dsi.h"
#include "esp_lcd_panel_ops.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static const char *TAG = "display";

_Static_assert(MAX_GLASS_W == HT_WIDTH && MAX_GLASS_H == HT_HEIGHT, "the compositor's glass is the turned panel");
_Static_assert(MAX_GLASS_W == MAX_LCD_V_RES && MAX_GLASS_H == MAX_LCD_H_RES, "the turn swaps the panel's axes");

#define CACHE_LINE 64
#define FB_BYTES ((size_t)MAX_LCD_H_RES * MAX_LCD_V_RES * sizeof(uint16_t))
#define LANDED_MS 250
#define TOUCH_RETRY_US 5000000
#define TOUCH_REOPEN_US 100000
// After this many failed reads in a row the controller is closed and reopened: a wedged one does not recover by itself.
#define TOUCH_ERRORS_MAX 8

static esp_lcd_panel_handle_t s_panel;
static uint16_t              *s_fb;
static uint16_t              *s_strip[2];
static uint16_t              *s_band;      // the CPU's turn of a strip, allocated when the CPU first turns one
static bool                   s_ppa;       // false once the PPA is unavailable or has refused a turn
static SemaphoreHandle_t      s_turned;    // given when a PPA turn has landed
static SemaphoreHandle_t      s_copied;    // given when draw_bitmap has copied the CPU's turn in
static SemaphoreHandle_t      s_pending;   // the in-flight strip's semaphore, NULL when none is in flight

static esp_lcd_panel_io_handle_t s_touch_io;
static esp_lcd_touch_handle_t    s_touch;
static int                       s_touch_addr = -1;
static int64_t                   s_touch_retry_at;

// on_color_trans_done, not on_refresh_done: it reports that the pixels asked for by draw_bitmap are in the framebuffer.
// Without 2D-DMA copies, draw_bitmap calls it itself, in the submitting task and before it returns, so pro_panel_wait
// finds the give already there. The FromISR give is safe in a task on the P4 (its ISR critical section is the task one),
// and draw_bitmap ignores the woken flag: the only waiter is that same task.
static bool IRAM_ATTR copied(esp_lcd_panel_handle_t panel, esp_lcd_dpi_panel_event_data_t *event, void *ctx)
{
    (void)panel;
    (void)event;
    (void)ctx;
    BaseType_t woken = pdFALSE;
    xSemaphoreGiveFromISR(s_copied, &woken);
    return woken == pdTRUE;
}

// The boot cannot go on without this part: a dark board with its name in the log.
static void up_or_abort(const char *part, esp_err_t err)
{
    if (err == ESP_OK) return;
    ESP_LOGE(TAG, "%s not up: %s", part, esp_err_to_name(err));
    abort();
}

static bool touch_open(void)
{
    uint8_t addr;
    if (!max_touch_open(&s_touch_io, &s_touch, &addr)) return false;
    s_touch_addr = addr;
    return true;
}

static void touch_close(void)
{
    esp_lcd_touch_del(s_touch);
    s_touch = NULL;
    esp_lcd_panel_io_del(s_touch_io);
    s_touch_io = NULL;
    s_touch_addr = -1;
}

void pro_display_init(void)
{
    // The strips first, while the internal RAM is whole: the raster and the CPU's turn walk them pixel by pixel, and the
    // PPA reads them. Cache-line aligned and sized, so a line never holds pixels of both.
    s_turned = xSemaphoreCreateBinary();
    s_copied = xSemaphoreCreateBinary();
    for (int i = 0; i < 2; i++)
        s_strip[i] = heap_caps_aligned_alloc(CACHE_LINE, PRO_STRIP_PX * sizeof *s_strip[i],
                                             MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA);
    if (!s_turned || !s_copied || !s_strip[0] || !s_strip[1]) up_or_abort("strips", ESP_ERR_NO_MEM);

    // The framebuffer starts black, and the light comes on once the panel is up.
    up_or_abort("panel", max_panel_open(&s_panel));
    const esp_lcd_dpi_panel_event_callbacks_t callbacks = {.on_color_trans_done = copied};
    up_or_abort("panel callbacks", esp_lcd_dpi_panel_register_event_callbacks(s_panel, &callbacks, NULL));
    void *fb = NULL;
    up_or_abort("framebuffer", esp_lcd_dpi_panel_get_frame_buffer(s_panel, 1, &fb));
    s_fb = fb;
    max_backlight_set(255);

    const esp_err_t ppa = max_turn_ppa_open();
    s_ppa = ppa == ESP_OK;
    if (!s_ppa) ESP_LOGW(TAG, "PPA unavailable (%s): the CPU turns", esp_err_to_name(ppa));
    ESP_LOGI(TAG, "%dx%d glass up (panel %dx%d, turned by the %s)", HT_WIDTH, HT_HEIGHT, MAX_LCD_H_RES, MAX_LCD_V_RES,
             s_ppa ? "PPA" : "CPU");

    if (!touch_open()) {
        s_touch_retry_at = esp_timer_get_time() + TOUCH_RETRY_US;
        // The bench reads this as fixed text, 0x14 first, whatever the probe order.
        ESP_LOGW(TAG, "touch not found at 0x%02X or 0x%02X", MAX_TOUCH_ADDR_ALT, MAX_TOUCH_ADDR);
    }
}

uint16_t *pro_panel_strip(int which) { return s_strip[which & 1]; }

void pro_panel_submit(int x, int y, int w, int h, const uint16_t *buf)
{
    assert(s_fb && w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= HT_WIDTH && y + h <= HT_HEIGHT);
    assert((buf == s_strip[0] || buf == s_strip[1]) && w * h <= PRO_STRIP_PX);
    assert(!s_pending);   // one strip in flight: the cache rules above depend on it
    const max_rect_t r = max_turn_rect((max_rect_t){x, y, w, h});

    if (s_ppa) {
        // Drop a stale give before the turn is queued: its own give can come before max_turn_ppa_into returns.
        xSemaphoreTake(s_turned, 0);
        const esp_err_t err =
            max_turn_ppa_into(buf, w, h, s_fb, MAX_LCD_H_RES, MAX_LCD_V_RES, FB_BYTES, r.x, r.y, s_turned);
        if (err == ESP_OK) {
            s_pending = s_turned;
            return;
        }
        s_ppa = false;   // nothing was queued: this strip and every later one go through the CPU
        ESP_LOGE(TAG, "PPA turn failed (%s): the CPU turns from now on", esp_err_to_name(err));
    }

    if (!s_band) {
        // PSRAM: the fallback is rare, and internal RAM is kept for the strips. Only the CPU touches the band.
        s_band = heap_caps_aligned_alloc(CACHE_LINE, PRO_STRIP_PX * sizeof *s_band, MALLOC_CAP_SPIRAM);
        if (!s_band) {
            ESP_LOGE(TAG, "no memory for the CPU turn");
            abort();
        }
    }
    max_turn_pixels(buf, w, h, s_band);
    xSemaphoreTake(s_copied, 0);   // drop a stale give
    ESP_ERROR_CHECK(esp_lcd_panel_draw_bitmap(s_panel, r.x, r.y, r.x + r.w, r.y + r.h, s_band));
    s_pending = s_copied;
}

void pro_panel_wait(void)
{
    if (!s_pending) return;
    if (xSemaphoreTake(s_pending, pdMS_TO_TICKS(LANDED_MS)) != pdTRUE) {
        ESP_LOGE(TAG, "turn timeout (%s)", s_pending == s_turned ? "PPA" : "CPU");
        abort();
    }
    s_pending = NULL;
}

pro_touch_sample_t pro_touch_poll(int *x, int *y)
{
    static unsigned errors;
    static bool reopened;   // closed for failed reads, and no read has worked since
    if (!s_touch) {
        // Closed for failed reads, it is still a failed read, not a lift: a finger resting on a cell is no tap.
        const pro_touch_sample_t closed = reopened ? PRO_TOUCH_ERROR : PRO_TOUCH_NONE;
        if (esp_timer_get_time() < s_touch_retry_at) return closed;
        s_touch_retry_at = esp_timer_get_time() + TOUCH_RETRY_US;
        if (!touch_open()) return closed;
        errors = 0;
    }
    if (esp_lcd_touch_read_data(s_touch) != ESP_OK) {
        if (++errors >= TOUCH_ERRORS_MAX) {
            ESP_LOGW(TAG, "touch failed %d reads in a row: reopening", TOUCH_ERRORS_MAX);
            touch_close();
            // A controller that answers the probe but fails every read would otherwise be reopened ten times a second,
            // and the driver logs every failed read: at 115200 baud that log stalls this task. One quick reopen, then
            // one every 5 s until a read works.
            s_touch_retry_at = esp_timer_get_time() + (reopened ? TOUCH_RETRY_US : TOUCH_REOPEN_US);
            reopened = true;
            errors = 0;
        }
        return PRO_TOUCH_ERROR;
    }
    errors = 0;
    reopened = false;
    esp_lcd_touch_point_data_t data[CONFIG_ESP_LCD_TOUCH_MAX_POINTS] = {0};
    uint8_t count = 0;
    // Read every contact but accept only a single finger: extra fingers must cancel, never be truncated into a tap.
    // Known limit: the GT911 driver drops a report of more than 5 points, so 6 or more fingers read as a lift.
    if (esp_lcd_touch_get_data(s_touch, data, &count, CONFIG_ESP_LCD_TOUCH_MAX_POINTS) != ESP_OK)
        return PRO_TOUCH_ERROR;
    static bool off_logged;   // this contact's point off the panel is in the log already
    if (count == 0) {
        off_logged = false;
        return PRO_TOUCH_NONE;
    }
    if (count != 1) return PRO_TOUCH_BAD;
    int gx, gy;
    if (!max_turn_touch(data[0].x, data[0].y, &gx, &gy)) {
        // The bench's sign of a wrong x_max/y_max or a controller in another frame: once per contact, not per poll.
        if (!off_logged) ESP_LOGW(TAG, "touch off the panel at %u,%u", (unsigned)data[0].x, (unsigned)data[0].y);
        off_logged = true;
        return PRO_TOUCH_BAD;
    }
    if (x) *x = gx;
    if (y) *y = gy;
    return PRO_TOUCH_ONE;
}

bool pro_touch_read(int *x, int *y) { return pro_touch_poll(x, y) == PRO_TOUCH_ONE; }

void pro_display_set_brightness(uint8_t level) { max_backlight_set(level < 20 ? 20 : level); }

void pro_display_power(bool on) { max_backlight_enable(on); }

int max_display_touch_addr(void) { return s_touch_addr; }
