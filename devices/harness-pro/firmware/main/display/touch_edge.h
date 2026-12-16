// The Pro's touch edge correction (#5567): the GT911's report mapped back to where the finger is.
//
// On the Pro's display module (TXW395039B0-HYE, GT911 FW 0x1060, config v0x43) the middle of the glass reads true to
// about 1 mm, but near every edge the chip's config stretches the report outward by up to ~3 mm: a finger at y 684
// reads about 708, so a button by an edge (the Needs you card's bottom row) misses. The table is the hardware team's,
// measured on one Pro with their touch-test firmware (four runs of 25 points, averaged and made symmetric, 2026-12-16).
//
// Remove it when the module vendor ships a re-tuned GT911 config: that chip reports another config version, which
// gets no correction, so a re-tuned module is never corrected twice.
#pragma once

#include <stdint.h>

// The GT911 config version (register 0x8047) the table was measured on.
#define TOUCH_EDGE_CONFIG 0x43

// [x] and [y], a GT911 report on the 720 px glass, mapped back to the finger's place when [config] is
// TOUCH_EDGE_CONFIG, and left as they are for any other config. A value past the glass is held to its edge.
void touch_edge_correct(uint8_t config, int *x, int *y);
