#include "max_turn.h"

void max_turn_point(int x, int y, int *px, int *py)
{
    if (MAX_TURN_FLIPPED) {
        *px = y;
        *py = MAX_GLASS_W - 1 - x;
    } else {
        *px = MAX_GLASS_H - 1 - y;
        *py = x;
    }
}

bool max_turn_touch(int px, int py, int *x, int *y)
{
    // A controller can report a point past its own panel; turned, it would land off the glass.
    if (px < 0 || px >= MAX_GLASS_H || py < 0 || py >= MAX_GLASS_W) return false;
    if (MAX_TURN_FLIPPED) {
        *x = MAX_GLASS_W - 1 - py;
        *y = px;
    } else {
        *x = py;
        *y = MAX_GLASS_H - 1 - px;
    }
    return true;
}

max_rect_t max_turn_rect(max_rect_t glass)
{
    // The turn of the two opposite corners; whichever lands lower on each panel axis starts the rectangle.
    int ax, ay, bx, by;
    max_turn_point(glass.x, glass.y, &ax, &ay);
    max_turn_point(glass.x + glass.w - 1, glass.y + glass.h - 1, &bx, &by);
    return (max_rect_t){ax < bx ? ax : bx, ay < by ? ay : by, glass.h, glass.w};
}

void max_turn_pixels(const uint16_t *src, int w, int h, uint16_t *dst)
{
    // One panel row (h pixels) is one landscape column, so the writes run in order and the reads stride by w.
    for (int c = 0; c < w; c++) {
        uint16_t *row = dst + (MAX_TURN_FLIPPED ? w - 1 - c : c) * h;
        const uint16_t *col = src + c;
        if (MAX_TURN_FLIPPED)
            for (int r = 0; r < h; r++) row[r] = col[r * w];
        else
            for (int r = 0; r < h; r++) row[h - 1 - r] = col[r * w];
    }
}

// ESP-IDF's DIG-734 workaround: an SRM block cut into more than one transfer unit whose leftover tile is under the
// 2D-DMA FIFO (12 x 128 bits) must bypass the macro-block order, or the DMA never raises EOF. Here: RGB565 out (16 bits,
// 64-pixel units), 32x32 macro blocks (P4 rev 3 and later), scale 1.
static bool srm_needs_bypass(int bw, int bh)
{
    const int w_left = bw % 64 ? bw % 64 : 64, h_left = bh % 32 ? bh % 32 : 32;
    return (bw > 64 || bh > 32) && w_left * h_left * 16 < 12 * 128;
}

bool max_turn_ppa_safe(int w, int h)
{
    // ESP-IDF 5.5.4 decides the bypass from the unturned w x h block; for a quarter turn the leftover tile is the
    // turned h x w block's, as espressif/esp-idf@469aa16c35 decides it. A strip whose turned leftover needs the bypass
    // 5.5.4 leaves off never lands. This guard can go once the Max builds with an ESP-IDF carrying that commit.
    return !srm_needs_bypass(h, w) || srm_needs_bypass(w, h);
}
