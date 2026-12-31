// The round dial's keys as pod_key.c lays them (POD_KEY_ROUND), and the bare plate they stand on. Only that file includes this one, in place of the Pro's own.
#ifdef ESP_PLATFORM
#include "esp_heap_caps.h"
static void *key_take(size_t bytes) { return heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); }
#else
#include <stdlib.h>
static void *key_take(size_t bytes) { return malloc(bytes); }
#endif

#include "pod/round_light.h"

typedef struct { int x0, x1, y0, y1; } part_t;   // of a run, what lies in the strip
static part_t part_of(const ht_run_t *r, ht_rect_t clip)
{
    const int right = r->x + r->w, low = r->y + r->pro_height;
    return (part_t){clip.x > r->x ? clip.x : r->x, clip.x + clip.w < right ? clip.x + clip.w : right, clip.y > r->y ? clip.y : r->y, clip.y + clip.h < low ? clip.y + clip.h : low};
}

// ---- the plate ----------------------------------------------------------------------------------------------

static void plate_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
    static const uint8_t TOP[3] = {0x34, 0x36, 0x3D}, LOW[3] = {0x1D, 0x1E, 0x23};
    const part_t p = part_of(r, clip);
    for (int y = p.y0; y < p.y1; y++) {
        const int row = y - r->y + r->fg;
        uint32_t c[3];   // 0 .. 65535
        for (int k = 0; k < 3; k++) c[k] = (uint32_t)(TOP[k] * 257 - (TOP[k] - LOW[k]) * 257 * row / (HT_HEIGHT - 1));
        uint16_t four[4];
        for (int x = 0; x < 4; x++) {
            const uint32_t more = GRAIN[place(x, y)] * 4096u + 2048;
            four[x] = (uint16_t)((c[0] * 31 + more) >> 16 << 11 | (c[1] * 63 + more) >> 16 << 5 | (c[2] * 31 + more) >> 16);
        }
        uint16_t *d = out + (y - clip.y) * clip.w + p.x0 - clip.x;
        const int n = p.x1 - p.x0;
        for (int i = 0; i < 4 && i < n; i++) d[i] = four[(p.x0 + i) & 3];
        for (int have = 4; have < n; have *= 2) memcpy(d + have, d, (size_t)(have < n - have ? have : n - have) * sizeof *d);   // the whole glass point by point took 10 ms
    }
}
static const pod_own_t PLATE = {plate_raster};

void pod_key_plate(ht_scene_t *s, int y, int h, int from)
{
    ht_run_t *r = h > 0 ? pod_own(s, 0, y, HT_WIDTH, h, &PLATE) : NULL;
    if (h <= 0) pod_key_nothing(s);
    if (r) r->fg = (uint16_t)from;
}

// ---- a key --------------------------------------------------------------------------------------------------

// From where to where a row of the picture is the key's, by the middle of the row.
static void row_of(int y, int *from, int *to)
{
    const uint8_t *keeps = s_art.shade + y * LIVE_SHADE_W + LIVE_SHADE_LEFT;
    *from = 0;
    while (*from < LIVE_TILE_W / 2 && keeps[*from]) ++*from;
    *to = LIVE_TILE_W - *from;
}

static void shadow_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
    const part_t p = part_of(r, clip);
    for (int y = p.y0; y < p.y1; y++) {
        const uint8_t *keeps = s_art.shade + (y - r->y) * LIVE_SHADE_W - r->x;
        uint16_t *d = out + (y - clip.y) * clip.w - clip.x;
        int from, to;
        row_of(y - r->y, &from, &to);
        from += r->x + LIVE_SHADE_LEFT;   // the key is drawn over what lies between these two
        to += r->x + LIVE_SHADE_LEFT;
        for (int part = 0; part < 2; part++) for (int x = part && to > p.x0 ? to : p.x0, end = !part && from < p.x1 ? from : p.x1; x < end; x++) {
            const unsigned much = keeps[x], c = d[x], more = GRAIN[place(x, y)] * 16u + 8;
            if (much == 255) continue;   // nothing falls there
            d[x] = (uint16_t)(((c >> 11) * much + more) >> 8 << 11 | ((c >> 5 & 63) * much + more) >> 8 << 5 | ((c & 31) * much + more) >> 8);
        }
    }
}

static void disc_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
    const part_t p = part_of(r, clip);
    const unsigned much = r->radius ? r->radius : 255;
    for (int y = p.y0; y < p.y1; y++) {
        int from, to;
        row_of(y - r->y, &from, &to);
        const int x0 = p.x0 > r->x + from ? p.x0 : r->x + from, x1 = p.x1 < r->x + to ? p.x1 : r->x + to;
        const uint16_t *px = r->bitmap.pixels + (y - r->y) * LIVE_TILE_W - r->x;
        uint16_t *d = out + (y - clip.y) * clip.w - clip.x;
        if (x0 >= x1) continue;
        if (much == 255) { memcpy(d + x0, px + x0, (size_t)(x1 - x0) * sizeof *d); continue; }
        for (int x = x0; x < x1; x++) {
            const unsigned a = px[x], b = d[x], less = 255 - much, more = GRAIN[place(x, y)] * 16u + 8;
#define MIXED(shift, most) (((a >> (shift) & (most)) * much + (b >> (shift) & (most)) * less) * 257 / 256 + more) >> 8 << (shift)
            d[x] = (uint16_t)(MIXED(11, 31) | MIXED(5, 63) | MIXED(0, 31));
#undef MIXED
        }
    }
}
static const pod_own_t SHADOW = {shadow_raster}, DISC = {disc_raster};

static void lay(ht_scene_t *s, int x, int y, const uint16_t *px, unsigned much)
{
    ht_run_t *r = much ? pod_own(s, x, y, LIVE_TILE_W, LIVE_TILE_H, &DISC) : NULL;
    if (!much) pod_key_nothing(s);
    if (!r) return;
    r->bitmap.pixels = px;
    r->radius = (uint8_t)(much < 255 ? much : 0);
}

int pod_key(ht_scene_t *s, int x, int y, pod_key_depth_t depth, unsigned green, unsigned lamp, bool moves)
{
    (void)moves;   // each is drawn where it is: one on its way to another place is no other
    static const uint8_t DOWN[] = {[POD_KEY_UP] = 0, [POD_KEY_HALF] = 1, [POD_KEY_DOWN] = 3};
    (void)pod_own(s, x - LIVE_SHADE_LEFT, y, LIVE_SHADE_W, LIVE_SHADE_H, &SHADOW);
    lay(s, x, y, depth == POD_KEY_DOWN ? s_art.down : depth == POD_KEY_HALF ? s_art.half : s_art.up, 255);
    lay(s, x, y, depth == POD_KEY_DOWN ? s_art.lit_down : depth == POD_KEY_HALF ? s_art.lit_half : lamp < DIMMED ? s_lamp + lamp * TILE : s_art.lit, green);
    return DOWN[depth];
}

// ---- a figure -----------------------------------------------------------------------------------------------

// A picture begins with a word for each of its rows: from where to where there is something in it, and where that lies (round_keys.py).
static const uint32_t *figure_row(const ht_run_t *r, int y, int *from, int *to)
{
    const uint32_t *picture = (const uint32_t *)(const void *)r->bitmap.pixels, row = picture[y];
    *from = (int)(row & 255);
    *to = (int)(row >> 8 & 255);
    return picture + (row >> 16) - *from;
}

// ---- the ring -----------------------------------------------------------------------------------------------

// The two rows of its picture that row y of the run shows. They are worked out here: there is no picture (round_light.c).
static const uint16_t *light_rows(const ht_run_t *r, int y, int from, int to)
{
    static uint16_t rows[2 * 256];   // the render task's alone
    for (int i = 0; i < 2; i++) round_light_key_row(rows + i * r->bitmap.width, 2 * y + i, 2 * from, 2 * to);
    return rows;
}
