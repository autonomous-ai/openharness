#pragma once
#include "terminal.h"   // the Pro's

// ht_raster for this dial's panel, which wants each pixel's high byte first. The Pro's files draw and blend with the low one first.
void chief_raster(const ht_scene_t *, ht_rect_t region, uint16_t *out);
