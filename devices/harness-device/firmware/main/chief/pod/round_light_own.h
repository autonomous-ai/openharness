// What ph_light.c takes in place of its own sizes and buffers when it is built for the round dial. Only round_light.c includes it, by way of that file.
// The Pro keeps the whole light of a picture, the picture, and a texture of 1 MB in PSRAM. Here that would be some 70,000 cache misses a picture, half of its time.
#include "pod/pod_draw.h"
#include "pod/round_light.h"

enum { LARGE = 374, KEY = 232, NIGHT = 0x03060B };   // KEY: as large beside the Pro's as the figures are, 116 of 144
enum { THEMES = PH_OFF + 1, STATES = PH_LIGHT_SPEAK + 1 };
typedef struct { int16_t from, hole, on, to; } span_t;

enum { SPOKES = 256, ALONG = 128 };   // of a texture. Two of the Pro's points along a spoke are one here, which is still finer than a point of this glass
static uint32_t *strands;             // [THEMES][SPOKES][ALONG], PSRAM

static void keep(int theme, int i, int j, uint32_t rgb)
{
    uint32_t *to = strands + ((size_t)theme * SPOKES + (size_t)i) * ALONG + j / 2;
    *to = j & 1 ? (*to & rgb) + (((*to ^ rgb) & 0xFEFEFE) >> 1) : rgb;
}

static void ring_raster(const ht_run_t *, ht_rect_t clip, uint16_t *out);
static const pod_own_t RING = {ring_raster};

// There is no picture: a scene has the light's place and its revision, and the strips are drawn from what paint() left.
static void show(ht_scene_t *s, int x, int y, int side, unsigned on_key, unsigned revision)
{
    const ht_pro_bitmap_t image = {.width = (uint16_t)side, .height = (uint16_t)side, .revision = revision};
    if (!round_light_ready()) pod_key_nothing(s);
    else if (on_key) pod_key_light(s, x, y, &image, on_key);
    else {
        ht_run_t *r = pod_own(s, x - side / 2, y - side / 2, side, side, &RING);
        if (r) r->bitmap.revision = revision;
    }
}
