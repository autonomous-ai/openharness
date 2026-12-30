// The Pro's glass: a 720 x 720 RGB565 panel and its GT911 touch, in the panel's own orientation (no turn).
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "terminal.h"

// Backlight, panel and touch bring-up, in that order. Needs the I2C bus and the board's pins
// (board_pro / power_pro) to have been set up first. Aborts if the panel will not come up; a missing
// touch controller is logged and retried by pro_touch_read().
void pro_display_init(void);

// One contact, in glass coordinates. False when nothing touches the glass or the controller is
// absent or returned something untrustworthy (out of range, or more than one finger).
bool pro_touch_read(int *x, int *y);

// What one poll of the controller saw. NONE: no finger (or no controller yet). ONE: a single trusted finger.
// BAD: fingers the caller must not act on (more than one, or a point off the glass): cancel the contact and
// ignore it until every finger is up. ERROR: the read itself failed (a stale or lost sample, not a lift).
typedef enum { PRO_TOUCH_NONE, PRO_TOUCH_ONE, PRO_TOUCH_BAD, PRO_TOUCH_ERROR } pro_touch_sample_t;
// Glass coordinates in *x, *y on ONE.
pro_touch_sample_t pro_touch_poll(int *x, int *y);
// Until the controller's INT reports, or timeout_ms (a lost INT): true when the INT woke it. The Pro's touch task
// (pro_touch.c) alone; the Max's touch task polls (max_app.c).
bool pro_touch_wait(uint32_t timeout_ms);

// Backlight level 0..255, floored at 20 so the glass never goes dark by a setting. Off keeps the picture and
// cuts the light (a wake must feel instant), on restores it.
void pro_display_set_brightness(uint8_t level);
void pro_display_power(bool on);
// At a start, from dark to this level in a quarter of a second, and never above it. It used to stand at full from the panel's init until the app
// had its own level, brighter than anybody set it and the most the board drew in its start (sys/start_box.h).
void pro_display_light_up(uint8_t level);
// The light off, from whatever state, also before pro_display_init: first thing at a start, where the image before may have left it on.
void pro_display_dark(void);

// Strip buffers: two internal, DMA-capable buffers of PRO_STRIP_PX pixels each, a band of the glass's full width and
// PRO_STRIP_LINES rows (24 unless the build sets it). The renderer rasterises into one while the DMA of the other is in
// flight (A/B).
#ifndef PRO_STRIP_LINES
#define PRO_STRIP_LINES 24
#endif
#define PRO_STRIP_PX (HT_WIDTH * PRO_STRIP_LINES)
uint16_t *pro_panel_strip(int which);   // 0 or 1

// Push the w*h pixels in strip buffer `buf` (a pro_panel_strip() buffer, rows packed at width w) to the
// rectangle (x, y); x and w are multiples of the build's PRO_X_ALIGN (pro_frame.c). Asynchronous: the buffer belongs
// to the DMA until pro_panel_wait() returns. Waiting for the previous submit before the next one is the caller's job.
void pro_panel_submit(int x, int y, int w, int h, const uint16_t *buf);
// Block until the last submit has landed in the panel's framebuffer. The timeout and what follows it are each panel's:
// the Pro's 250 ms aborts to the reboot path; the Max's PPA wait falls back to the CPU (max_display.c).
void pro_panel_wait(void);
