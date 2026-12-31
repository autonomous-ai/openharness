// Chief's light on the round dial. What it is, its colours, its movement and its times, is the Pro's own file, taken in whole below. Its last step alone is another one:
// the light of half a ring lies in the chip's own memory, spoke by spoke, and each point of a strip is looked up there as the strip is drawn. There is no picture in between.
#include "pod/round_light.h"

#include <stdatomic.h>
#include <stdlib.h>

#include "pod/home/ph.h"
#define PH_LIGHT_OWN "pod/round_light_own.h"
#include "pod/home/ph_light.c"

#ifdef ESP_PLATFORM
#include "esp_heap_caps.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
static void *take(size_t bytes, bool chip) { return heap_caps_malloc(bytes, chip ? MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT : MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT); }
static void breathe(void) { vTaskDelay(1); }   // the core's idle task has its turn, or the watchdog takes the dial for hung
#else
extern size_t round_light_test_blocks[4];
size_t round_light_test_blocks[4] = {SIZE_MAX, SIZE_MAX, SIZE_MAX, SIZE_MAX};   // what is free inside the chip, for a test
static void *take(size_t bytes, bool chip)
{
    for (int i = 0; chip && i < 4; i++) if (round_light_test_blocks[i] >= bytes) { round_light_test_blocks[i] -= bytes; return malloc(bytes); }
    return chip ? NULL : malloc(bytes);
}
static void breathe(void) {}
#endif

// Half a ring in pieces of 17 KB: the chip has that much free, but not in one block, once Chief's sound has its stacks. Each piece has the spoke that the next one begins
// with, and a last point that is only read.
enum { HALF = SPOKES / 2, PIECES = LIGHT_PIECES, PIECE = HALF / PIECES, SPUN = (PIECE + 1) * ALONG + 1 };
static uint32_t *spun[PIECES];
typedef struct { uint16_t map[LARGE * LARGE], key_map[KEY * KEY]; span_t spans[LARGE], key_spans[KEY]; } maps_t;   // as map_ring() makes them
static maps_t *maps;
static int inside;
static atomic_bool ready;

bool round_light_take(void)
{
    if (maps) return true;
    strands = take(sizeof *strands * THEMES * SPOKES * ALONG, false);
    maps = take(sizeof *maps, false);
    bool all = strands && maps;
    inside = 0;
    for (int i = 0; i < PIECES; i++) {
        spun[i] = take(sizeof **spun * SPUN, true);
        if (spun[i]) inside++;
        else spun[i] = take(sizeof **spun * SPUN, false);
        all = all && spun[i];
    }
    if (!all) {
        free(strands); free(maps);
        for (int i = 0; i < PIECES; i++) { free(spun[i]); spun[i] = NULL; }
        strands = NULL; maps = NULL;
        return false;
    }
    memset(maps, 0, sizeof *maps);
    return true;
}
int round_light_inside(void) { return inside; }
bool round_light_ready(void) { return atomic_load(&ready); }

void round_light_make(void)
{
    if (!maps || round_light_ready()) return;
    for (int theme = 0; theme < THEMES; theme++) { bake(theme); breathe(); }
    map_ring(maps->map, maps->spans, LARGE);
    breathe();
    map_ring(maps->key_map, maps->key_spans, KEY);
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
    if (ring->side == ring->painted_side && ring->revision == ring->painted) return;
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
        const int i = (half * HALF + n) % SPOKES, piece = n < HALF ? n / PIECE : PIECES - 1;
        const spoke_t *p = &spokes[i];
        uint32_t *row = spun[piece] + (n - piece * PIECE) * ALONG;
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
        if (piece && n == piece * PIECE) memcpy(spun[piece - 1] + PIECE * ALONG, row, sizeof *row * ALONG);
    }
    for (int i = 0; i < PIECES; i++) spun[i][SPUN - 1] = GROUND;
    now_on.half = half;
}

// ---- its strips ---------------------------------------------------------------------------------------------

static inline uint32_t mean(uint32_t a, uint32_t b) { return (a & b) + (((a ^ b) & 0xFEFEFE) >> 1); }
static int within(int v, int low, int high) { return v < low ? low : v > high ? high : v; }

// Points from..to of row y, whose point 0 is out[0]: a point is one of the light's, or the mean of the two or four that it lies between. Where the light is not, nothing is
// drawn. much: of 256. The strips of a picture from the top down cost least.
static void points(uint16_t *out, int side, int y, int from, int to, unsigned much)
{
    // To the glass's 5, 6 and 5 bits, with the Pro's fine grain of 4 x 4 in place of the steps that the glow would show.
#define G(n) ((n) / 2 * 0x10001 + (n) / 4 * 0x100)
    static const uint32_t GRAIN[4][4] = {{G(0), G(8), G(2), G(10)}, {G(12), G(4), G(14), G(6)}, {G(3), G(11), G(1), G(9)}, {G(15), G(7), G(13), G(5)}};
#undef G
    const int half = y < side / 2;
    if (now_on.half != half) spin(half);
    const uint16_t *at = (side == LARGE ? maps->map : maps->key_map) + y * side;
    const span_t s = (side == LARGE ? maps->spans : maps->key_spans)[y];
    const uint32_t *grain = GRAIN[y & 3];
    for (int part = 0; part < 2; part++) for (int x = within(part ? s.on : s.from, from, to), end = within(part ? s.to : s.hole, from, to); x < end; x++) {
        const unsigned a = at[x];
        const uint32_t *p = spun[(a >> 9) / PIECE] + (a >> 9 & (PIECE - 1)) * ALONG + (a >> 1 & 127);
        uint32_t v = a & 1 ? mean(p[0], p[1]) : p[0];
        if (a & 256) v = mean(v, a & 1 ? mean(p[ALONG], p[ALONG + 1]) : p[ALONG]);
        if (much < 256) v = mix(v, GROUND, much);
        v += grain[x & 3];
        out[x] = (uint16_t)((v >> 8 & 0xF800) | (v >> 5 & 0x7E0) | (v >> 3 & 0x1F));
    }
}

static void ring_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
    const int from = within(clip.x - r->x, 0, LARGE), to = within(clip.x + clip.w - r->x, 0, LARGE);
    for (int y = within(clip.y - r->y, 0, LARGE), end = within(clip.y + clip.h - r->y, 0, LARGE); y < end; y++)
        points(out + (r->y + y - clip.y) * clip.w + r->x - clip.x, LARGE, y, from, to, r->radius ? r->radius + 1u : 256);
}

void round_light_key_row(uint16_t *out, int y, int from, int to)
{
    const uint16_t night = ht_rgb(NIGHT);
    for (int x = from; x < to; x++) out[x] = night;
    points(out, KEY, y, from, to, 256);
}
