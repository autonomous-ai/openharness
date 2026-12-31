// Chief's light on the round dial. What it is, its colours, its movement and its times, is the Pro's own file, taken in whole below. Its last step alone is another one:
// the light of half a ring lies in the chip's own memory, spoke by spoke, and each point of a strip is looked up there as the strip is drawn. There is no picture in between.
#include "ui/light/round_light.h"

#include <stdatomic.h>
#include <stdlib.h>

#include "pod/home/ph.h"
#define PH_LIGHT_OWN "ui/light/round_light_own.h"
#include "pod/home/ph_light.c"

#ifdef ESP_PLATFORM
#include "esp_heap_caps.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
static void *take(size_t bytes, bool inside) { return heap_caps_malloc(bytes, inside ? MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT : MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); }
static void breathe(void) { vTaskDelay(1); }   // the core's idle task has its turn, or the watchdog takes the dial for hung
#else
extern bool round_light_test_no_block;
bool round_light_test_no_block;
static void *take(size_t bytes, bool inside) { return inside && round_light_test_no_block ? NULL : malloc(bytes); }
static void breathe(void) {}
#endif

enum { HALF = SPOKES / 2, SPUN = (HALF + 1) * ALONG + 1 };   // half a ring with the spoke that the other half begins with, and a last point that is only read
static uint32_t *spun;
static uint16_t *map;                       // LARGE x LARGE, as map_ring() makes it
static span_t *spans;
static bool fast;
static atomic_bool ready;

bool round_light_take(void)
{
    if (spun) return true;
    strands = take(sizeof *strands * THEMES * SPOKES * ALONG, false);
    map = take(sizeof *map * LARGE * LARGE, false);
    spans = take(sizeof *spans * LARGE, false);
    uint32_t *block = take(sizeof *block * SPUN, true);
    fast = block != NULL;
    if (!block) block = take(sizeof *block * SPUN, false);
    if (!strands || !map || !spans || !block) {
        free(strands); free(map); free(spans); free(block);
        strands = NULL; map = NULL; spans = NULL;
        return false;
    }
    memset(spans, 0, sizeof *spans * LARGE);
    spun = block;
    return true;
}
bool round_light_fast(void) { return fast; }
bool round_light_ready(void) { return atomic_load(&ready); }

void round_light_make(void)
{
    if (!spun || round_light_ready()) return;
    for (int theme = 0; theme < THEMES; theme++) { bake(theme); breathe(); }
    map_ring(map, spans, LARGE);
    atomic_store(&ready, true);
}

// ---- a picture ----------------------------------------------------------------------------------------------

// What all its spokes have in common, worked out once.
static struct {
    const uint32_t *texture[STATES + 2];
    unsigned over[STATES + 2], textures;    // each lies over those before it, by so much of 256
    uint32_t glint;
    uint8_t soft[256];                      // how soft the glint is, by eighths of a point
    uint16_t ends[ALONG];                   // it ends in the dark on both sides, by so much of 256
    int half;                               // the half that is in `spun`, -1 none
} now_on;

// The same light as the Pro's spin() makes: which colours there are, and how much of each.
static void paint(ring_t *ring)
{
    if (!ring->pending || !round_light_ready()) return;
    ring->pending = false;
    if (ring->painted_side && ring->revision == ring->painted) return;
    moves(ring);
    ring->painted = ring->revision;
    ring->painted_side = ring->side;
    float much[STATES], all = 0;
    for (int i = 0; i < STATES; i++) all += much[i] = ease(ring->state[i]);
    for (int i = 0; i < STATES; i++) much[i] /= all;
    shape(ring, much);

    const int theme[STATES] = {[PH_LIGHT_IDLE] = ring->theme, [PH_LIGHT_LISTEN] = PH_BLUE, [PH_LIGHT_THINK] = PH_DIM, [PH_LIGHT_SPEAK] = PH_BLUE};
    float share[THEMES] = {0}, under = 0;
    const float wide = ring->wide, mixed = ease(ring->mixed);
    for (int i = 0; i < STATES; i++) {
        const float stays = i == PH_LIGHT_LISTEN ? wide : i == PH_LIGHT_IDLE ? mixed : 1;
        share[theme[i]] += much[i] * stays;
        share[i == PH_LIGHT_LISTEN ? ring->theme : ring->from] += much[i] * (1 - stays);
    }
    now_on.textures = 0;
    for (int i = 0; i < THEMES; i++) {
        if (share[i] < .004f) continue;
        under += share[i];
        now_on.texture[now_on.textures] = strands + (size_t)i * SPOKES * ALONG;
        now_on.over[now_on.textures++] = (unsigned)(256 * share[i] / under);
    }

    now_on.glint = ring->theme == PH_GREEN ? 0xC2FCE4 : 0xD4FAF8;
    const float width = 12 + 78 * much[PH_LIGHT_THINK], rest = width / (width + 63 * 63);
    for (int i = 0; i < 256; i++) now_on.soft[i] = (uint8_t)(i > 252 ? 0 : 255 * (width / (width + i * i / 16.f) - rest) / (1 - rest));
    for (int r = 0; r < ALONG; r++) now_on.ends[r] = (uint16_t)(!r ? 0 : r < 14 ? (2 * r + 1) * 9 : r >= ALONG - 22 ? 256 * ease((ALONG - 1 - r) / 22.f) : 256);
    now_on.half = -1;
}

enum { STRANDS_END = 108 };   // a texture's row is dark from here on
// The spokes of the picture's upper (1) or lower (0) half, as they are now.
static void spin(int half)
{
    for (int n = 0; n <= HALF; n++) {
        const int i = (half * HALF + n) % SPOKES;
        const spoke_t *p = &spokes[i];
        uint32_t *row = spun + n * ALONG;
        const int whole = p->shift >> 5, from = whole < 0 ? 1 : whole + 1, to = whole + STRANDS_END < ALONG - 1 ? whole + STRANDS_END + 1 : ALONG;
        const unsigned part = (unsigned)(p->shift & 31) * 8;
        for (int r = 0; r < from; r++) row[r] = GROUND;
        for (int r = to; r < ALONG; r++) row[r] = GROUND;
        for (unsigned k = 0; k < now_on.textures; k++) {
            const uint32_t *t = now_on.texture[k] + i * ALONG - whole;
            const unsigned over = now_on.over[k];
            if (!k) for (int r = from; r < to; r++) row[r] = mix(t[r - 1], t[r], part);
            else for (int r = from; r < to; r++) row[r] = mix(mix(t[r - 1], t[r], part), row[r], over);
        }
        for (int r = 0; r < 14; r++) row[r] = mix(row[r], GROUND, now_on.ends[r]);
        if (p->opacity) {
            const int first = (p->trace - 256) / 8, last = (p->trace + 256) / 8;
            for (int r = first < 0 ? 0 : first; r < ALONG && r <= last; r++) {
                const int off = abs(8 * r + 4 - p->trace);
                if (off < 256) row[r] = mix(now_on.glint, row[r], (unsigned)p->opacity * now_on.soft[off] / 255);
            }
        }
        for (int r = ALONG - 22; r < ALONG; r++) row[r] = mix(row[r], GROUND, now_on.ends[r]);
    }
    spun[SPUN - 1] = GROUND;
    now_on.half = half;
}

// ---- its strips ---------------------------------------------------------------------------------------------

round_light_box_t round_light_box(void) { return (round_light_box_t){(int16_t)(place.x - LARGE / 2), (int16_t)(place.y - LARGE / 2), LARGE, LARGE}; }
unsigned round_light_picture(void) { return the_ring.painted; }

static inline uint32_t mean(uint32_t a, uint32_t b) { return (a & b) + (((a ^ b) & 0xFEFEFE) >> 1); }

// Points from..to of the light's row y, whose point 0 is out[0]. A point is one of the light's, or the mean of the two or four that it lies between.
static void points(uint16_t *out, int y, int from, int to, bool swap)
{
    // To the glass's 5, 6 and 5 bits, with the Pro's fine grain of 4 x 4 in place of the steps that the glow would show.
#define G(n) ((n) / 2 * 0x10001 + (n) / 4 * 0x100)
    static const uint32_t GRAIN[4][4] = {{G(0), G(8), G(2), G(10)}, {G(12), G(4), G(14), G(6)}, {G(3), G(11), G(1), G(9)}, {G(15), G(7), G(13), G(5)}};
#undef G
    const uint16_t *at = map + y * LARGE;
    const uint32_t *grain = GRAIN[y & 3];
    for (int x = from; x < to; x++) {
        const unsigned a = at[x];
        const uint32_t *p = spun + (a >> 9) * ALONG + (a >> 1 & 127);
        uint32_t v = a & 1 ? mean(p[0], p[1]) : p[0];
        if (a & 256) v = mean(v, a & 1 ? mean(p[ALONG], p[ALONG + 1]) : p[ALONG]);
        v += grain[x & 3];
        const uint16_t rgb = (uint16_t)((v >> 8 & 0xF800) | (v >> 5 & 0x7E0) | (v >> 3 & 0x1F));
        out[x] = swap ? (uint16_t)(rgb << 8 | rgb >> 8) : rgb;
    }
}

static int within(int v, int low, int high) { return v < low ? low : v > high ? high : v; }

void round_light_raster(round_light_box_t clip, uint16_t *out, bool swap)
{
    const uint16_t night = ht_rgb(NIGHT), dark = swap ? (uint16_t)(night << 8 | night >> 8) : night;
    const round_light_box_t box = round_light_box();
    for (int row = 0; row < clip.h; row++, out += clip.w) {
        for (int x = 0; x < clip.w; x++) out[x] = dark;
        const int y = clip.y + row - box.y;
        if (y < 0 || y >= LARGE || !round_light_ready() || !the_ring.painted) continue;
        const int half = y < LARGE / 2;
        if (now_on.half != half) spin(half);
        const int low = within(clip.x - box.x, 0, LARGE), high = within(clip.x + clip.w - box.x, 0, LARGE);
        const span_t s = spans[y];
        points(out - (clip.x - box.x), y, within(s.from, low, high), within(s.hole, low, high), swap);
        points(out - (clip.x - box.x), y, within(s.on, low, high), within(s.to, low, high), swap);
    }
}
