// Harness Max's glass behind the Pro's pro_display.h. The app draws on a 1920 x 480 landscape glass, but the OTA7290B's
// one framebuffer (PSRAM, scanned by the panel all the time) is 480 x 1920 portrait. pro_frame.c rasterises each strip
// into one of two internal buffers. The PPA turns the strip straight into its place in the framebuffer, and the CPU
// rasterises the next strip meanwhile. A strip whose quarter turn ESP-IDF 5.5.4 may never finish (max_turn_ppa_safe)
// is turned by the CPU alone, and the PPA goes on with the next. When the PPA cannot be set up, or refuses a turn, the
// CPU turns the strip (max_turn_pixels), esp_lcd_panel_draw_bitmap copies it in, and that goes on for every later
// strip. A queued turn that has not landed in max_land's 250 ms gets a further 750 ms grace: landed late, it is on the
// glass; never landed, the CPU turns that same strip again (its buffer is intact: pro_frame.c rasterises into the other
// one meanwhile). Either way the CPU turns every later strip; a slow PPA never resets the board. Touch points are
// turned back the other way.
//
// Cache: the framebuffer has two writers, and they never overlap. Before a PPA turn starts, its driver drops the
// framebuffer's cache lines for the panel rows the turn writes, without writing them back. The CPU's copy (a memcpy:
// max_panel.c turns the panel's 2D-DMA copies off) writes its rows back before draw_bitmap returns. pro_frame.c waits
// for each strip to land before it submits the next, so one turn is in flight at a time, the CPU never writes while a
// turn is landing, and no line the PPA drops holds pixels not yet written back. A CPU strip right after a landed turn
// (a strip the PPA cannot turn safely) reloads the lines it shares with that turn: the driver dropped them, and the CPU
// has not touched the framebuffer since. A lost turn breaks that: should it land after all, it writes what its buffer
// then holds over that block once, wrong until the block is painted again. The PPA never turns again, so it ends there.
#include "max_display.h"
#include "pro_display.h"

#include <assert.h>
#include <inttypes.h>
#include <stdlib.h>

#include "gt911.h"
#include "max_i2c.h"
#include "max_land.h"
#include "max_panel.h"
#include "max_touch.h"
#include "max_turn.h"
#include "max_turn_ppa.h"
#include "pins_max.h"
#include "touch_health.h"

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
#define COPIED_MS 250
#define TOUCH_RETRY_US 5000000
#define TOUCH_REOPEN_US 100000

static esp_lcd_panel_handle_t s_panel;
static uint16_t              *s_fb;
static uint16_t              *s_strip[2];
static uint16_t              *s_band;      // the CPU's turn of a strip, allocated when the CPU first turns one
static bool                   s_ppa;       // false once the PPA is unavailable or has refused a turn
static uint32_t               s_ppa_cpu;   // strips the CPU turned because the PPA could not turn them safely
static SemaphoreHandle_t      s_turned;    // given when a PPA turn has landed
static SemaphoreHandle_t      s_copied;    // given when draw_bitmap has copied the CPU's turn in
static SemaphoreHandle_t      s_pending;   // the in-flight strip's semaphore, NULL when none is in flight
static max_rect_t             s_flight;    // the in-flight PPA turn's glass rectangle and strip, for a lost turn
static const uint16_t        *s_flight_buf;

static i2c_master_dev_handle_t s_touch;
static gt911_points_t          s_touch_points;
static int                     s_touch_addr = -1;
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
    if (!max_touch_open(&s_touch, &addr)) return false;
    s_touch_addr = addr;
    s_touch_points.count = 0;
    return true;
}

static void touch_close(void)
{
    i2c_master_bus_rm_device(s_touch);
    s_touch = NULL;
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

// The CPU turns the strip at `glass` and draw_bitmap copies it in; s_copied is given before this returns.
static void cpu_turn(max_rect_t glass, const uint16_t *buf)
{
    const max_rect_t r = max_turn_rect(glass);
    if (!s_band) {
        // PSRAM: internal RAM is kept for the strips. Only the CPU touches the band.
        s_band = heap_caps_aligned_alloc(CACHE_LINE, PRO_STRIP_PX * sizeof *s_band, MALLOC_CAP_SPIRAM);
        if (!s_band) {
            ESP_LOGE(TAG, "no memory for the CPU turn");
            abort();
        }
    }
    max_turn_pixels(buf, glass.w, glass.h, s_band);
    xSemaphoreTake(s_copied, 0);   // drop a stale give
    ESP_ERROR_CHECK(esp_lcd_panel_draw_bitmap(s_panel, r.x, r.y, r.x + r.w, r.y + r.h, s_band));
    s_pending = s_copied;
}

void pro_panel_submit(int x, int y, int w, int h, const uint16_t *buf)
{
    assert(s_fb && w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= HT_WIDTH && y + h <= HT_HEIGHT);
    assert((buf == s_strip[0] || buf == s_strip[1]) && w * h <= PRO_STRIP_PX);
    assert(!s_pending);   // one strip in flight: the cache rules above depend on it
    const max_rect_t glass = {x, y, w, h};

    if (s_ppa && !max_turn_ppa_safe(w, h)) {
        s_ppa_cpu++;
    } else if (s_ppa) {
        const max_rect_t r = max_turn_rect(glass);
        // Drop a stale give before the turn is queued: its own give can come before max_turn_ppa_into returns.
        xSemaphoreTake(s_turned, 0);
        const esp_err_t err =
            max_turn_ppa_into(buf, w, h, s_fb, MAX_LCD_H_RES, MAX_LCD_V_RES, FB_BYTES, r.x, r.y, s_turned);
        if (err == ESP_OK) {
            s_pending = s_turned;
            s_flight = glass;
            s_flight_buf = buf;
            return;
        }
        s_ppa = false;   // nothing was queued: this strip and every later one go through the CPU
        ESP_LOGE(TAG, "PPA turn failed (%s): the CPU turns from now on", esp_err_to_name(err));
    }
    cpu_turn(glass, buf);
}

static bool turn_taken(void *ctx, uint32_t ms)
{
    (void)ctx;
    return xSemaphoreTake(s_turned, pdMS_TO_TICKS(ms)) == pdTRUE;
}

void pro_panel_wait(void)
{
    if (!s_pending) return;
    if (s_pending == s_turned) {
        s_pending = NULL;
        const int64_t started = esp_timer_get_time();
        const max_land_t land = max_land_wait(turn_taken, NULL);
        if (land == MAX_LAND_LANDED) return;
        const uint32_t waited_ms = (uint32_t)((esp_timer_get_time() - started) / 1000);
        s_ppa = false;
        const max_rect_t g = s_flight;
        if (land == MAX_LAND_LATE) {
            ESP_LOGE(TAG, "PPA turn %dx%d at %d,%d landed after %" PRIu32 " ms: the CPU turns from now on", g.w, g.h,
                     g.x, g.y, waited_ms);
            return;
        }
        ESP_LOGE(TAG, "PPA turn %dx%d at %d,%d not landed in %" PRIu32 " ms: the CPU turns from now on", g.w, g.h,
                 g.x, g.y, waited_ms);
        cpu_turn(g, s_flight_buf);   // the strip's buffer is intact: pro_frame.c has not submitted it again
    }
    // draw_bitmap gives s_copied before it returns, so a miss here is a broken panel driver.
    if (xSemaphoreTake(s_copied, pdMS_TO_TICKS(COPIED_MS)) != pdTRUE) {
        ESP_LOGE(TAG, "turn timeout (CPU)");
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
        // Closed for failed reads: the bus is cleared first (IDF's nine-clock clear, which frees a device holding SDA,
        // #5471). The GT9271's reset never reaches the P4, so this is all there is to free it. It takes no bus lock and
        // may cut a codec's transfer in flight, which that driver answers as a failed one; it runs only once the bus
        // already fails, at the reopen's cadence.
        if (reopened) i2c_master_bus_reset(max_i2c_bus());
        if (!touch_open()) return closed;
        errors = 0;
    }
    const int64_t start = esp_timer_get_time();
    const esp_err_t err = gt911_read(s_touch, &s_touch_points);
    const int64_t end = esp_timer_get_time();
    // A stuck bus is told once, by touch_health, not at each reopen.
    touch_health_read(err, (uint32_t)((end - start) / 1000), (uint32_t)(end / 1000));
    if (err != ESP_OK) {
        if (++errors >= TOUCH_STUCK_AFTER) {
            touch_close();
            // A controller that answers the probe but fails every read would otherwise be reopened ten times a second:
            // one quick reopen, then one every 5 s until a read works.
            s_touch_retry_at = esp_timer_get_time() + (reopened ? TOUCH_RETRY_US : TOUCH_REOPEN_US);
            reopened = true;
            errors = 0;
        }
        return PRO_TOUCH_ERROR;
    }
    errors = 0;
    reopened = false;
    // Read every contact but accept only a single finger: extra fingers must cancel, never be truncated into a tap.
    // Known limit: gt911_read drops a report of more than 5 points, as the vendor driver did, so 6 or more fingers read
    // as a lift.
    const uint8_t count = s_touch_points.count;
    static bool off_logged;   // this contact's point off the panel is in the log already
    if (count == 0) {
        off_logged = false;
        return PRO_TOUCH_NONE;
    }
    if (count != 1) return PRO_TOUCH_BAD;
    int gx, gy;
    if (!max_turn_touch(s_touch_points.x[0], s_touch_points.y[0], &gx, &gy)) {
        // The bench's sign of a wrong x_max/y_max or a controller in another frame: once per contact, not per poll.
        if (!off_logged) ESP_LOGW(TAG, "touch off the panel at %u,%u", (unsigned)s_touch_points.x[0],
                                  (unsigned)s_touch_points.y[0]);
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

bool max_display_ppa(void) { return s_ppa; }

uint32_t max_display_ppa_cpu(void) { return s_ppa_cpu; }
