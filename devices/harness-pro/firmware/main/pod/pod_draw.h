#pragma once
// Pod's own run kinds: a cell sprite (with zoom), an anti-aliased ring arc and a vertical gradient and an anti-aliased triangle. They are
// Pro runs (ht_run_t.pro_kind >= POD_KIND_BASE) that ht_pro_raster hands to pod_draw_raster.
#include "pod_types.h"

enum { POD_KIND_BASE = 16, POD_CELL = 16, POD_ARC, POD_GRAD, POD_TRI, POD_VEIL, POD_FADE, POD_BOARD, POD_KEPT, POD_GLOW };

// A dial pet frame at (x, y). zoom is in eighths (8 = 1x, 16 = an exact 2x nearest-neighbour scale, 9..15 and 17..24 an area-resampled upscale, >24 clamps to 1x, 0 draws nothing); the frame pointer
// and zoom live in the run so a new frame changes the picture's bytes.
bool pod_cell(ht_scene_t *s, int x, int y, const ht_cell_frame_t *f, unsigned zoom8);
// A cell frame's palette colour (panel byte order) in native RGB565, as ht_rgb() returns.
static inline uint16_t pod_palette_rgb(uint16_t panel) { return __builtin_bswap16(panel); }
// pod_cell for a frame whose ground is known: everything under it is the one colour `ground` (native RGB565) and stays so until it is drawn (what is
// drawn after it may overlap). A zoom below 1x is then resampled once onto that colour and kept (pod_draw.c, "baked cells"); the pixels are those
// the resampler would write, so the picture does not change, only how often it is worked out. From 1x on this is pod_cell.
// The same at a zoom in sixteenths: 1..15 below 1x (an even count is the eighths' run exactly, as is any count up to 48, an odd one rounded down), above 48 1x. An hd
// pet (a frame stored at the size it is shown) lands between the eighths here.
bool pod_cell16(ht_scene_t *s, int x, int y, const ht_cell_frame_t *f, unsigned zoom16);
bool pod_cell_flat16(ht_scene_t *s, int x, int y, const ht_cell_frame_t *f, unsigned zoom16, uint16_t ground);
bool pod_cell_flat(ht_scene_t *s, int x, int y, const ht_cell_frame_t *f, unsigned zoom8, uint16_t ground);
// Test hooks: forget every baked frame; how many were baked since; the pixels they hold.
void pod_cell_bake_reset(void);
unsigned pod_cell_bakes(void);
unsigned pod_cell_bake_px(void);
// A ring slice: centre, radius and band width in sixteenths of a px, mid +- half degrees anticlockwise from
// 3 o'clock, anti-aliased across the band with hard ends. w16 == 0 adds an empty run that keeps its slot.
bool pod_arc(ht_scene_t *s, int cx16, int cy16, int r16, int w16, int mid_deg, int half_deg, uint16_t ink);
// A top-to-bottom gradient in a rect rounded like ht_pro_rect.
bool pod_grad(ht_scene_t *s, int x, int y, int w, int h, int radius, uint16_t top, uint16_t bottom);
// The same with anti-aliased corners (the coverage of ht_pro_rect_aa), blended onto what is under them. One run.
void pod_grad_aa(ht_scene_t *s, int x, int y, int w, int h, int radius, uint16_t top, uint16_t bottom);
// A filled triangle, vertices in sixteenths of a px (either winding), anti-aliased across a 1 px ramp centred on each
// edge. ink is native RGB565. False (nothing added) for a degenerate triangle or a coordinate beyond +-1023 px.
// Some edges can be marked inner (bit i = the edge from vertex i to i+1): an inner edge is not anti-aliased
// but bleeds a pixel outward, so two triangles that share it leave no seam (anti-aliasing both sides of a shared
// edge composites to only 75% along it). Use it only for edges that lie inside the figure.
bool pod_tri_inner(ht_scene_t *s, int x0, int y0, int x1, int y1, int x2, int y2, uint16_t ink, unsigned inner);
// A veil over what is already drawn in the rect, to clip and fade a neighbour peeking in at a card's edge: the part on the card's side of the line
// x = edge (the left of it when inside_left, else the right) is mixed `k` of 255 toward the card's vertical gradient (top at row gy0, bottom gh rows
// further down), the rest is painted `bg`, which clips whatever spilled past the card. One run; the rect's rows must be clear of the card's corners.
void pod_veil(ht_scene_t *s, int x, int y, int w, int h, int edge, bool inside_left, int gy0, int gh, uint16_t top, uint16_t bottom, uint16_t bg, unsigned k);
// What is drawn in the rect, mixed toward `color` (native RGB565): wholly at its solid edge row (the top row when
// solid_top, else the bottom row), not at all past the other, linear between. One run. The letter's fades.
void pod_fade(ht_scene_t *s, int x, int y, int w, int h, bool solid_top, uint16_t color);
// A colour (0 .. 255 each) as the panel's 5, 6 and 5 bits, with a grain of 4 x 4 points: a soft gradient would lie on it in bands.
static inline uint16_t pod_grain(float r, float g, float b, int x, int y)
{
    static const uint8_t GRAIN[16] = {0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5};
    const float more = (GRAIN[(y & 3) * 4 + (x & 3)] + .5f) / 16.f;
    const int red = (int)(r * (31.f / 255.f) + more), green = (int)(g * (63.f / 255.f) + more), blue = (int)(b * (31.f / 255.f) + more);
    return (uint16_t)((red > 31 ? 31 : red) << 11 | (green > 63 ? 63 : green) << 5 | (blue > 31 ? 31 : blue));
}
// Live's board, which its keys stand in: the rows y .. y + h of a dark gradient that is as large as the glass. It hides what is under it.
void pod_board(ht_scene_t *s, int y, int h);
// A picture that was worked out once and is kept in PSRAM (pod_key.c), laid over what is there: alpha says how much of it, 255 all of it and so from solid[row].from to .to.
typedef struct { int16_t from, to; } pod_solid_t;
typedef struct { uint16_t w, h; uint16_t *px; uint8_t *alpha; const pod_solid_t *solid; } pod_kept_t;
bool pod_kept(ht_scene_t *s, int x, int y, const pod_kept_t *);
// A light on what is there: what each of its colours has more than `night`, the least of them all, is added to those under it.
bool pod_glow(ht_scene_t *s, int x, int y, const ht_pro_bitmap_t *, uint16_t night);
void pod_draw_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out);
