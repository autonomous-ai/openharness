#pragma once

#include <stdint.h>

// Turns a packed frame (no row padding) 180° in place: pixel (x, y) moves to (w-1-x, h-1-y). The camera is mounted
// upside down (#5153). bytes_per_px is 2 (RGB565) or 3 (RGB888); a pixel's own bytes keep their order.
void eye_turn_180(uint8_t *px, unsigned w, unsigned h, unsigned bytes_per_px);
