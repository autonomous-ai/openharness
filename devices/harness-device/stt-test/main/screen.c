#include "screen.h"

#include <assert.h>
#include <string.h>

#include "board.h"
#include "board_pins.h"
#include "display.h"
#include "driver/spi_master.h"
#include "esp_heap_caps.h"
#include "esp_lcd_co5300.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_panel_ops.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "terminal.h"   // the dial's font atlases (ht_mono_*, ht_viet_*) and their cell format

static const char *TAG = "screen";

#define STRIP 24
static esp_lcd_panel_handle_t panel;
static SemaphoreHandle_t dma_done, model_lock;
static uint16_t *frame;      // PSRAM, panel byte order
static uint16_t *strip[2];   // internal DMA

// The CO5300's power-on sequence, as the dial sends it (../firmware/main/ui/habitat/display_habitat.c).
static const co5300_lcd_init_cmd_t init_cmds[] = {
    {0xFE, (uint8_t[]){0x20}, 1, 0},
    {0x19, (uint8_t[]){0x10}, 1, 0},
    {0x1C, (uint8_t[]){0xA0}, 1, 0},
    {0xFE, (uint8_t[]){0x00}, 1, 0},
    {0xC4, (uint8_t[]){0x80}, 1, 0},
    {0x3A, (uint8_t[]){0x55}, 1, 0},
    {0x35, (uint8_t[]){0x00}, 1, 0},
    {0x53, (uint8_t[]){0x20}, 1, 0},
    {0x51, (uint8_t[]){0xFF}, 1, 0},
    {0x63, (uint8_t[]){0xFF}, 1, 0},
    {0x2A, (uint8_t[]){0x00, 0x06, 0x01, 0xD7}, 4, 0},
    {0x2B, (uint8_t[]){0x00, 0x00, 0x01, 0xD1}, 4, 600},
    {0x11, NULL, 0, 600},
    {0x29, NULL, 0, 0},
};

static bool color_done(esp_lcd_panel_io_handle_t io, esp_lcd_panel_io_event_data_t *event, void *ctx)
{
    (void)io; (void)event; (void)ctx;
    BaseType_t wake = pdFALSE;
    xSemaphoreGiveFromISR(dma_done, &wake);
    return wake == pdTRUE;
}

// ── what the dial's touch driver (touch_habitat.c) asks of a display ─────────────────────────────────
// The lock also guards the app's state, as display_lock guards the dial's model. No sleep in a test image.
void display_lock_at(const char *who) { (void)who; if (model_lock) xSemaphoreTakeRecursive(model_lock, portMAX_DELAY); }
void display_unlock(void) { if (model_lock) xSemaphoreGiveRecursive(model_lock); }
bool display_is_asleep(void) { return false; }
void display_wake(void) {}
void display_bump_activity(void) {}

void screen_init(void)
{
    model_lock = xSemaphoreCreateRecursiveMutex();
    dma_done = xSemaphoreCreateBinary();
    assert(model_lock && dma_done);
    const spi_bus_config_t bus = CO5300_PANEL_BUS_QSPI_CONFIG(BSP_LCD_QSPI_SCLK, BSP_LCD_QSPI_D0, BSP_LCD_QSPI_D1,
                                                              BSP_LCD_QSPI_D2, BSP_LCD_QSPI_D3, SCREEN_W * STRIP * 2);
    ESP_ERROR_CHECK(spi_bus_initialize(SPI2_HOST, &bus, SPI_DMA_CH_AUTO));
    esp_lcd_panel_io_spi_config_t io_cfg = CO5300_PANEL_IO_QSPI_CONFIG(BSP_LCD_QSPI_CS, color_done, NULL);
    io_cfg.trans_queue_depth = 2;
    esp_lcd_panel_io_handle_t io;
    ESP_ERROR_CHECK(esp_lcd_new_panel_io_spi(SPI2_HOST, &io_cfg, &io));
    co5300_vendor_config_t vendor = { .init_cmds = init_cmds,
                                      .init_cmds_size = sizeof init_cmds / sizeof init_cmds[0],
                                      .flags = { .use_qspi_interface = 1 } };
    esp_lcd_panel_dev_config_t cfg = { .reset_gpio_num = board()->lcd_rst,
                                       .rgb_ele_order = LCD_RGB_ELEMENT_ORDER_RGB,
                                       .bits_per_pixel = 16,
                                       .vendor_config = &vendor };
    ESP_ERROR_CHECK(esp_lcd_new_panel_co5300(io, &cfg, &panel));
    ESP_ERROR_CHECK(esp_lcd_panel_set_gap(panel, 6, 0));
    ESP_ERROR_CHECK(esp_lcd_panel_reset(panel));
    ESP_ERROR_CHECK(esp_lcd_panel_init(panel));
    ESP_ERROR_CHECK(esp_lcd_panel_disp_on_off(panel, true));
    ESP_ERROR_CHECK(esp_lcd_panel_co5300_set_brightness(panel, 60));
    for (int i = 0; i < 2; i++) {
        strip[i] = heap_caps_malloc(SCREEN_W * STRIP * 2, MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA);
        assert(strip[i]);
    }
    frame = heap_caps_calloc(SCREEN_W * SCREEN_H, 2, MALLOC_CAP_SPIRAM);
    assert(frame);
    ESP_LOGI(TAG, "panel up (lcd reset GPIO %d)", board()->lcd_rst);
}

static uint16_t panel16(uint16_t v) { return (uint16_t)((v << 8) | (v >> 8)); }

void screen_clear(uint16_t c) { screen_fill(0, 0, SCREEN_W, SCREEN_H, c); }

void screen_fill(int x, int y, int w, int h, uint16_t c)
{
    if (x < 0) { w += x; x = 0; }
    if (y < 0) { h += y; y = 0; }
    if (x + w > SCREEN_W) w = SCREEN_W - x;
    if (y + h > SCREEN_H) h = SCREEN_H - y;
    uint16_t p = panel16(c);
    for (int r = 0; r < h; r++) {
        uint16_t *d = frame + (size_t)(y + r) * SCREEN_W + x;
        for (int i = 0; i < w; i++) d[i] = p;
    }
}

void screen_flush(void)
{
    bool pending = false;
    int b = 0;
    for (int y = 0; y < SCREEN_H; y += STRIP) {
        int h = SCREEN_H - y < STRIP ? SCREEN_H - y : STRIP;
        memcpy(strip[b], frame + (size_t)y * SCREEN_W, (size_t)SCREEN_W * h * 2);
        // The other strip's transfer must land before this one is queued behind it (queue depth 2).
        if (pending && xSemaphoreTake(dma_done, pdMS_TO_TICKS(250)) != pdTRUE) ESP_LOGE(TAG, "panel DMA timeout");
        ESP_ERROR_CHECK(esp_lcd_panel_draw_bitmap(panel, 0, y, SCREEN_W, y + h, strip[b]));
        pending = true;
        b ^= 1;
    }
    if (pending && xSemaphoreTake(dma_done, pdMS_TO_TICKS(250)) != pdTRUE) ESP_LOGE(TAG, "panel DMA timeout");
}

// ── text ─────────────────────────────────────────────────────────────────────────────────────────────

static const ht_font_t *const MONO[] = { &ht_mono_16, &ht_mono_20, &ht_mono_28 };
static const ht_font_t *const VIET[] = { &ht_viet_16, &ht_viet_20, &ht_viet_28 };

int screen_cell_w(screen_font_t f) { return MONO[f]->width; }
int screen_cell_h(screen_font_t f) { return MONO[f]->height; }

static uint32_t utf8_next(const char **s)
{
    const unsigned char *p = (const unsigned char *)*s;
    uint32_t cp;
    int n;
    if (p[0] < 0x80) { cp = p[0]; n = 1; }
    else if ((p[0] & 0xe0) == 0xc0) { cp = p[0] & 0x1f; n = 2; }
    else if ((p[0] & 0xf0) == 0xe0) { cp = p[0] & 0x0f; n = 3; }
    else if ((p[0] & 0xf8) == 0xf0) { cp = p[0] & 0x07; n = 4; }
    else { *s += 1; return 0xfffd; }
    for (int i = 1; i < n; i++) {
        if ((p[i] & 0xc0) != 0x80) { *s += i; return 0xfffd; }
        cp = (cp << 6) | (p[i] & 0x3f);
    }
    *s += n;
    return cp;
}

int screen_cells(const char *s)
{
    int n = 0;
    while (*s) { utf8_next(&s); n++; }
    return n;
}

// The eight Vietnamese letters outside 0x1EA0-0x1EF9 sit at the tail of the dial's Vietnamese atlas, in
// gen_habitat_fonts.py's VIET_TAIL order (the same map as terminal.c's viet_codepoint).
static uint32_t viet_code(uint32_t cp)
{
    if (cp >= 0x1ea0 && cp <= 0x1ef9) return cp;
    switch (cp) {
    case 0x102: return 0x1efa; case 0x103: return 0x1efb;
    case 0x110: return 0x1efc; case 0x111: return 0x1efd;
    case 0x1a0: return 0x1efe; case 0x1a1: return 0x1eff;
    case 0x1af: return 0x1f00; case 0x1b0: return 0x1f01;
    default: return 0;
    }
}

static const uint8_t *glyph(screen_font_t f, uint32_t cp, const ht_font_t **font)
{
    switch (cp) {   // typographic punctuation onto ASCII cells, as the dial does
    case 0x2010: case 0x2011: case 0x2012: case 0x2013: case 0x2014: case 0x2015: case 0x2212: cp = '-'; break;
    case 0x2018: case 0x2019: case 0x201a: case 0x201b: cp = '\''; break;
    case 0x201c: case 0x201d: case 0x201e: case 0x201f: cp = '"'; break;
    default: break;
    }
    const ht_font_t *ft = MONO[f];
    uint32_t v = viet_code(cp);
    if (v) { ft = VIET[f]; cp = v; }
    if (cp < ft->first || cp > ft->last) { ft = MONO[f]; cp = '?'; }
    *font = ft;
    return ft->pixels + (size_t)(cp - ft->first) * (((size_t)ft->width * ft->height + 3) / 4);
}

static uint16_t mix(uint16_t fg, uint16_t bg, unsigned a)   // a in 0..3
{
    unsigned r = (((fg >> 11) & 31) * a + ((bg >> 11) & 31) * (3 - a) + 1) / 3;
    unsigned g = (((fg >> 5) & 63) * a + ((bg >> 5) & 63) * (3 - a) + 1) / 3;
    unsigned b = ((fg & 31) * a + (bg & 31) * (3 - a) + 1) / 3;
    return panel16((uint16_t)((r << 11) | (g << 5) | b));
}

int screen_text(int x, int y, screen_font_t f, uint16_t fg, uint16_t bg, const char *s, int max_cells)
{
    const uint16_t pal[4] = { mix(fg, bg, 0), mix(fg, bg, 1), mix(fg, bg, 2), mix(fg, bg, 3) };
    int cells = 0;
    while (*s && cells < max_cells) {
        const ht_font_t *ft;
        const uint8_t *g = glyph(f, utf8_next(&s), &ft);
        int w = ft->width, h = ft->height;
        for (int r = 0; r < h; r++) {
            int py = y + r;
            if (py < 0 || py >= SCREEN_H) continue;
            for (int c = 0; c < w; c++) {
                int px = x + c;
                if (px < 0 || px >= SCREEN_W) continue;
                unsigned k = (unsigned)(r * w + c);
                frame[(size_t)py * SCREEN_W + px] = pal[(g[k >> 2] >> ((3 - (k & 3)) * 2)) & 3];
            }
        }
        x += w;
        cells++;
    }
    return cells;
}

void screen_text_center(int y, screen_font_t f, uint16_t fg, uint16_t bg, const char *s)
{
    int x0, x1;
    screen_chord(y, screen_cell_h(f), 4, &x0, &x1);
    int room = (x1 - x0) / screen_cell_w(f), n = screen_cells(s);
    if (n > room) n = room;
    screen_text((SCREEN_W - n * screen_cell_w(f)) / 2, y, f, fg, bg, s, n);
}

static int isqrt(int v)
{
    int r = 0;
    while ((r + 1) * (r + 1) <= v) r++;
    return r;
}

void screen_chord(int y, int h, int margin, int *x0, int *x1)
{
    const int R = SCREEN_W / 2;
    // The band's narrowest row is the one farthest from the centre.
    int dy0 = y - R, dy1 = y + h - R;
    int dy = (dy0 < 0 ? -dy0 : dy0) > (dy1 < 0 ? -dy1 : dy1) ? dy0 : dy1;
    if (dy < 0) dy = -dy;
    int half = dy >= R ? 0 : isqrt(R * R - dy * dy) - margin;
    if (half < 0) half = 0;
    *x0 = R - half;
    *x1 = R + half;
}

int screen_take_line(const char *s, int max_cells, const char **next)
{
    while (*s == ' ') s++;
    if (!*s) { *next = NULL; return 0; }
    const char *p = s, *space = NULL;
    int cells = 0;
    while (*p && *p != '\n' && cells < max_cells) {
        if (*p == ' ') space = p;
        utf8_next(&p);
        cells++;
    }
    const char *end;
    if (*p == '\n') { end = p; *next = p + 1; }
    else if (!*p || *p == ' ') { end = p; *next = p; }
    else if (space) { end = space; *next = space; }
    else { end = p; *next = p; }   // a word longer than the line is cut
    while (end > s && end[-1] == ' ') end--;
    return (int)(end - s);
}
