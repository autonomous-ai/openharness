// The chip's die temperature on the boards' minute lines (#5473, measure first): in tenths of a degree, clamped to
// ±99.9 so the longest line keeps its bound. Header-only: the firmware and the host tests both build it.
#pragma once
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>

#define DIE_TENTHS_CAP 999

static inline int die_text(char *out, size_t cap, int32_t tenths)
{
    const int32_t t = tenths > DIE_TENTHS_CAP ? DIE_TENTHS_CAP : tenths < -DIE_TENTHS_CAP ? -DIE_TENTHS_CAP : tenths;
    const int32_t mag = t < 0 ? -t : t;
    return snprintf(out, cap, "%s%d.%d", t < 0 ? "-" : "", (int)(mag / 10), (int)(mag % 10));
}
