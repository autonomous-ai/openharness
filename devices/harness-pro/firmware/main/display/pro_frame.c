// The frame path: ht_damage() between two scenes, then each damage rectangle (at its own width, no widening to full
// rows) is rasterised in strips straight into one of two internal DMA buffers and
// handed to the panel. While the DMA of strip n runs, strip n+1 is rasterised into the other buffer (A/B).
#include "pro_frame.h"

#include <assert.h>
#include <stddef.h>

#include "esp_timer.h"

#include "pro_canvas.h"
#include "pro_display.h"

// A damage rectangle of at most this many pixels goes in one transfer, whatever its height, so a strip buffer must hold
// it whatever glass width and PRO_STRIP_LINES the build sets.
#define PRO_ONE_TRANSFER_PX 2048
_Static_assert(PRO_STRIP_PX >= PRO_ONE_TRANSFER_PX, "a one-transfer edit fits a strip buffer");

// A panel that takes columns only in groups (Harness Eye's SPD2010: 4, as Seeed's bsp_lvgl_rounder_cb rounds) gets
// each damage rectangle widened to whole groups. 1, the Pro's and the Max's, leaves every rectangle as it is.
#ifndef PRO_X_ALIGN
#define PRO_X_ALIGN 1
#endif
// So a rectangle widened up to the glass's right edge ends there: the widening needs no clamp.
_Static_assert(HT_WIDTH % PRO_X_ALIGN == 0, "the glass is whole column groups");

void pro_frame_init(void) {}   // the strip buffers belong to the panel (pro_display_init)

uint32_t pro_frame_present(const ht_scene_t *prev, const ht_scene_t *next, uint32_t *pushed_px)
{
    ht_damage_t damage;
    ht_damage(prev, next, &damage);
    bool pending = false;
    int buffer = 0;
    uint32_t raster_us = 0;
    for (int n = 0; n < damage.count; n++) {
        ht_rect_t rect = damage.rect[n];
        assert(rect.x >= 0 && rect.y >= 0 && rect.w > 0 && rect.h > 0 && rect.x + rect.w <= HT_WIDTH &&
               rect.y + rect.h <= HT_HEIGHT);
#if PRO_X_ALIGN > 1
        // The added columns are rasterised from `next` like the rest: they repaint what the glass already shows.
        const int x0 = rect.x / PRO_X_ALIGN * PRO_X_ALIGN;
        const int x1 = (rect.x + rect.w + PRO_X_ALIGN - 1) / PRO_X_ALIGN * PRO_X_ALIGN;
        rect.x = (int16_t)x0;
        rect.w = (int16_t)(x1 - x0);
#endif
        // A small edit fits in one transfer even when taller than a strip; larger regions stay pipelined.
        const int step = rect.w * rect.h <= PRO_ONE_TRANSFER_PX ? rect.h : PRO_STRIP_LINES;
        for (int y = rect.y; y < rect.y + rect.h; y += step) {
            const int h = rect.y + rect.h - y < step ? rect.y + rect.h - y : step;
            assert(rect.w * h <= PRO_STRIP_PX);
            uint16_t *px = pro_panel_strip(buffer);
            const int64_t t = esp_timer_get_time();
            ht_raster(next, (ht_rect_t){rect.x, (int16_t)y, rect.w, (int16_t)h}, px);
            raster_us += (uint32_t)(esp_timer_get_time() - t);
            if (pending) pro_panel_wait();   // the other buffer's DMA overlapped the raster above
            pro_panel_submit(rect.x, y, rect.w, h, px);
            pending = true;
            buffer ^= 1;
        }
    }
    if (pending) pro_panel_wait();
    if (pushed_px) *pushed_px = damage.pixels;
    return raster_us;
}

void pro_frame_hold_line(const char *line, const ht_pro_font_t *font)
{
    static ht_scene_t s;   // static: a scene is large, and this boot has no render task to own one
    ht_scene_clear(&s, ht_rgb(0x000000));
    const int w = ht_pro_width(font, line);
    ht_pro_text(&s, (HT_WIDTH - w) / 2, (HT_HEIGHT - font->height) / 2, w + 2, font, ht_rgb(0xFFFFFF), line);
    (void)pro_frame_present(NULL, &s, NULL);
}
