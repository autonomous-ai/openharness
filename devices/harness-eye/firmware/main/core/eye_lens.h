// The lens check: is a preview frame too dark to send, or dark and flat because something covers the lens?
// The machine turns DARK into `fail dark` and COVERED into `fail covered` (the spec's Errors).
#pragma once

#include <stdint.h>

typedef enum { EYE_SEEN_CLEAR, EYE_SEEN_DARK, EYE_SEEN_COVERED } eye_seen_t;

// Mean luma (0..255, BT.601 from RGB565) under this: dark. Provisional, from the bench: a usable photo of a normal dim
// room measured 25, which 40 refused; 10 until the bench's lights-off reading confirms it (Task 20).
#define EYE_DARK_LUMA 10
#define EYE_FLAT_SPREAD 6    // mean absolute deviation of luma under this, in a dark frame: covered

// Judges a packed native RGB565 frame, w and h at least 1. Integer arithmetic over every 4th pixel of every 4th row,
// so the work is bounded (4,800 samples at 320 x 240). A sample's channels are widened by shifting (r5 << 3, g6 << 2,
// b5 << 3) and its luma is (77 R + 150 G + 29 B) >> 8, so a grey whose level is a multiple of 8 has exactly that luma.
// Writes the two measures it compares, floored to whole numbers: the mean luma and the spread about it. The look's log
// line carries them, so the bounds above are set from a bench's ordinary logs.
eye_seen_t eye_lens_judge(const uint16_t *rgb565, unsigned w, unsigned h, uint8_t *mean_luma, uint8_t *spread);
