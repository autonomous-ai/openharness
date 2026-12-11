// The lens check: is a preview frame too dark to send, or dark and flat because something covers the lens?
// The machine turns DARK into `fail dark` and COVERED into `fail covered` (the spec's Errors).
#pragma once

#include <stdint.h>

typedef enum { EYE_SEEN_CLEAR, EYE_SEEN_DARK, EYE_SEEN_COVERED } eye_seen_t;

#define EYE_DARK_LUMA 40     // mean luma (0..255, BT.601 from RGB565) under this: dark. Set on the bench (Task 20).
#define EYE_FLAT_SPREAD 6    // mean absolute deviation of luma under this, in a dark frame: covered

// Judges a packed native RGB565 frame, w and h at least 1. Integer arithmetic over every 4th pixel of every 4th row,
// so the work is bounded (4,800 samples at 320 x 240). A sample's channels are widened by shifting (r5 << 3, g6 << 2,
// b5 << 3) and its luma is (77 R + 150 G + 29 B) >> 8, so a grey whose level is a multiple of 8 has exactly that luma.
eye_seen_t eye_lens_judge(const uint16_t *rgb565, unsigned w, unsigned h);
