// Paints Pod's scenes onto the glass: damage between two scenes, then the damaged rectangles rasterised in strips
// into two DMA buffers and pushed through pro_panel_submit(). Glass coordinates.
#pragma once

#include <stdbool.h>
#include <stdint.h>

#include "pro_font_type.h"
#include "terminal.h"

// Kept for the caller's boot order; the strip buffers are the panel's (pro_display_init allocates them).
void pro_frame_init(void);

// Paint `next`. With a `prev` scene only the rows that differ are pushed; with NULL, the whole glass is. Returns
// the microseconds spent in the rasteriser. `pushed_px`, when not NULL, receives the pixels sent to the panel: 0 when `next` differs from `prev`
// nowhere, i.e. nothing was painted (the caller does not count that as a frame). Call from the one render task.
uint32_t pro_frame_present(const ht_scene_t *prev, const ht_scene_t *next, uint32_t *pushed_px);

// The boot guard's hold (#5470): one plain line in `font`, centred on black, and nothing else, painted once for a boot
// that starts no app (no render task).
void pro_frame_hold_line(const char *line, const ht_pro_font_t *font);
