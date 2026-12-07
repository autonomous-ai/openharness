#include "max_m0_scene.h"

#include "pro_canvas.h"

#define TILE_PX 72
#define TILE_RADIUS 17   // v5's 24 % of the tile
#define TILE_GAP 40
#define LILAC 0xC6AAEF

static const char COPY[] = "Not connected";

static int clamp(int v, int lo, int hi) { return v < lo ? lo : v > hi ? hi : v; }

void max_m0_scene(ht_scene_t *s, const max_m0_dot_t *dot)
{
    ht_scene_clear(s, ht_rgb(0x000000));
    const int tw = ht_pro_width(&ph_sb_48, COPY);
    const int x0 = (HT_WIDTH - (TILE_PX + TILE_GAP + tw)) / 2, y0 = (HT_HEIGHT - TILE_PX) / 2;
    // The Pro has no Harness icon, so the tile is drawn: a rounded square with its "H" cell centred in it.
    ht_pro_rect_aa_stroke(s, x0, y0, TILE_PX, TILE_PX, TILE_RADIUS, ht_rgb(0x2A2A32), ht_rgb(0x0B0B0E));
    const int hw = ht_pro_width(&ph_sb_34, "H");
    ht_pro_text(s, x0 + (TILE_PX - hw) / 2, y0 + (TILE_PX - ph_sb_34.height) / 2, hw, &ph_sb_34, ht_rgb(LILAC), "H");
    // The text cell, not its ink, is centred: as the mockup's flex row centres the line box.
    ht_pro_text(s, x0 + TILE_PX + TILE_GAP, (HT_HEIGHT - ph_sb_48.height) / 2, tw, &ph_sb_48, ht_rgb(0xADA6AD), COPY);
    if (dot) {
        const int r = MAX_M0_DOT_PX / 2;
        // A touch at the very edge still shows the whole disc, moved in.
        const int cx = clamp(dot->x, r, HT_WIDTH - r), cy = clamp(dot->y, r, HT_HEIGHT - r);
        ht_pro_rect_aa(s, cx - r, cy - r, MAX_M0_DOT_PX, MAX_M0_DOT_PX, r, ht_rgb(LILAC));
    }
}
