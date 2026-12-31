// Live's keys and what lies on them (pod_key.h).
#include "pod/pod_key.h"

#include <stdatomic.h>
#include <string.h>

#include "pod/live_art.h"
#include "pod/pod_draw.h"
#include "pod/pod_inflate.h"
#include "pod/pod_mem.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

enum { TILE = LIVE_TILE_W * LIVE_TILE_H, DIMMED = POD_KEY_LAMPS - 1 };
#ifdef POD_KEY_ROUND   // a dial whose computer has no Chief pays nothing for it
static struct unpacked { live_art_t art; uint16_t lamp[DIMMED * TILE]; } *s_unpacked;
#define s_art (s_unpacked->art)
#define s_lamp (s_unpacked->lamp)
static void *key_take(size_t bytes);   // round_key.h
#else
static EXT_RAM_BSS_ATTR live_art_t s_art;
static EXT_RAM_BSS_ATTR uint16_t s_rest[TILE];   // an ivory key at rest, as it stands in the plate: for one that is on its way to another place
static EXT_RAM_BSS_ATTR uint16_t s_lamp[DIMMED * TILE];   // a green key at rest, a tile for each step of its lamp but the last, which is s_art.lit
#endif
static atomic_bool s_ready;

// ---- light --------------------------------------------------------------------------------------------------

// The panel has 32 or 64 steps of a colour, on which a soft gradient would lie in bands: each point rounds in its own way, in a pattern of 4 x 4 (gen_live_art.py knows it too).
static unsigned place(int x, int y) { return (unsigned)(y & 3) << 2 | (unsigned)(x & 3); }

static const uint8_t GRAIN[16] = {0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5};
typedef struct { uint32_t r, g, b; } light_t;   // 0 .. 65535 each
static inline light_t light_of(uint16_t px, unsigned at) { return (light_t){live_light5[at][px >> 11], live_light6[at][px >> 5 & 63], live_light5[at][px & 31]}; }
static inline uint32_t seen(uint32_t v) { return live_seen[v > 65535 ? 4095 : v >> 4]; }
static inline uint16_t point_of(light_t v, unsigned at)
{
    const uint32_t more = GRAIN[at] * 4096u + 2048;
    return (uint16_t)((seen(v.r) * 31 + more) >> 16 << 11 | (seen(v.g) * 63 + more) >> 16 << 5 | (seen(v.b) * 31 + more) >> 16);
}
static inline uint32_t part(uint32_t v, unsigned of255) { return v * of255 * 257u >> 16; }

// ---- the pictures -------------------------------------------------------------------------------------------

void pod_key_unpack(void)
{
#ifdef POD_KEY_ROUND
    if (!s_unpacked && !(s_unpacked = key_take(sizeof *s_unpacked))) return;
#endif
    if (!pod_inflate((uint8_t *)&s_art, sizeof s_art, live_art, sizeof live_art)) return;   // it is ours, and a test unpacks it
    for (int n = 0; n < DIMMED; n++) {
#ifdef POD_KEY_ROUND
        const int32_t lamp = 5243 + 27525 * n / DIMMED;   // of 32768. Its least is .16: at any moment one glance finds the green ones
#else
        const int32_t lamp = 32768 * n / DIMMED;   // `out` has its least light already
#endif
        for (int i = 0; i < TILE; i++) {
            const unsigned at = place(i % LIVE_TILE_W, i / LIVE_TILE_W);
            const light_t out = light_of(s_art.out[i], at), lit = light_of(s_art.lit[i], at);
#define MIXED(c) (uint32_t)((int32_t)out.c + (int32_t)(lit.c - out.c) * lamp / 32768)
            s_lamp[n * TILE + i] = point_of((light_t){MIXED(r), MIXED(g), MIXED(b)}, at);
#undef MIXED
        }
    }
#ifndef POD_KEY_ROUND
    enum { FIRST_X = 12 + (POD_KEY_W - LIVE_TILE_W) / 2, FIRST_Y = 78 + (POD_KEY_W - LIVE_TILE_W) / 2 };   // of the first key in the plate
    for (int y = 0; y < LIVE_TILE_H; y++) memcpy(&s_rest[y * LIVE_TILE_W], &s_art.plate[(size_t)(FIRST_Y + y) * HT_WIDTH + FIRST_X], LIVE_TILE_W * sizeof s_rest[0]);
#endif
    atomic_store(&s_ready, true);
}

bool pod_key_ready(void) { return atomic_load(&s_ready); }

void pod_key_nothing(ht_scene_t *s) { pod_own(s, 0, 0, 0, 0, NULL); }

#ifdef POD_KEY_ROUND
#include "pod/round_key.h"
#else
static void picture(ht_scene_t *s, int x, int y, int w, int h, const uint16_t *px, unsigned much)
{
    if (much) ht_pro_image_faded(s, x, y, &(ht_pro_bitmap_t){.pixels = px, .width = (uint16_t)w, .height = (uint16_t)h}, much);
    else pod_key_nothing(s);
}

static inline uint16_t between(uint16_t over, uint16_t under, unsigned much)   // much, of 255, of the one
{
    const uint32_t a = (over | (uint32_t)over << 16) & 0x07E0F81F, b = (under | (uint32_t)under << 16) & 0x07E0F81F, k = (much + 4) >> 3, m = (b + ((a - b) * k >> 5)) & 0x07E0F81F;
    return (uint16_t)(m | m >> 16);
}
// A key that is on its way to another place: its own shape, without the corners of the plate that a tile has around it.
static void moving_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
    const unsigned much = r->radius ? r->radius : 255;
    for (int y = clip.y > r->y ? clip.y : r->y; y < clip.y + clip.h && y < r->y + r->pro_height; y++) {
        const int down = y - r->y, in = live_edge[down];   // from its side
        const int x0 = clip.x > r->x + in ? clip.x : r->x + in, x1 = clip.x + clip.w < r->x + LIVE_TILE_W - in ? clip.x + clip.w : r->x + LIVE_TILE_W - in;
        if (x0 >= x1) continue;
        uint16_t *d = out + (y - clip.y) * clip.w - clip.x;
        const uint16_t *px = r->bitmap.pixels + down * LIVE_TILE_W - r->x;
        if (much == 255) memcpy(d + x0, px + x0, (size_t)(x1 - x0) * sizeof *d);
        else for (int x = x0; x < x1; x++) d[x] = between(px[x], d[x], much);
    }
}
static const pod_own_t MOVING = {moving_raster};
static void moving(ht_scene_t *s, int x, int y, const uint16_t *px, unsigned much)
{
    ht_run_t *r = much ? pod_own(s, x, y, LIVE_TILE_W, LIVE_TILE_H, &MOVING) : NULL;
    if (!much) pod_key_nothing(s);
    if (!r) return;
    r->bitmap.pixels = px;
    r->radius = (uint8_t)(much < 255 ? much : 0);
}

void pod_key_plate(ht_scene_t *s, int y, int h, int from) { picture(s, 0, y, HT_WIDTH, h, s_art.plate + (size_t)from * HT_WIDTH, h > 0 ? 255 : 0); }

int pod_key(ht_scene_t *s, int x, int y, pod_key_depth_t depth, unsigned green, unsigned lamp, bool moves)
{
    enum { RIM = (POD_KEY_W - LIVE_TILE_W) / 2 };
    static const uint8_t DOWN[] = {[POD_KEY_UP] = 0, [POD_KEY_HALF] = 8, [POD_KEY_DOWN] = 15, [POD_KEY_RING] = 15};
    const uint16_t *plain = depth == POD_KEY_RING ? s_art.ring : depth == POD_KEY_DOWN ? s_art.down : depth == POD_KEY_HALF ? s_art.half : s_rest;
    const uint16_t *lit = depth >= POD_KEY_DOWN ? s_art.lit_down : depth == POD_KEY_HALF ? s_art.lit_half : lamp < DIMMED ? s_lamp + lamp * TILE : s_art.lit;   // under a finger its lamp is full
    if (moves) {
        moving(s, x + RIM, y + RIM, plain, green < 255 ? 255 : 0);
        moving(s, x + RIM, y + RIM, lit, green);
        return DOWN[depth];
    }
    picture(s, x + RIM, y + RIM, LIVE_TILE_W, LIVE_TILE_H, plain, depth != POD_KEY_UP && green < 255 ? 255 : 0);
    picture(s, x + RIM, y + RIM, LIVE_TILE_W, LIVE_TILE_H, lit, green);
    return DOWN[depth];
}
#endif

// ---- the plate's edge ---------------------------------------------------------------------------------------

enum { SHADE = 14, GLOW = 16 };   // how far they reach
static int from_edge(const ht_run_t *r, int y) { return r->fg ? y - r->y : r->y + r->pro_height - 1 - y; }

static void shade_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
    enum { DARK = 170 };   // of 255, at the very edge
    const int x0 = clip.x > r->x ? clip.x : r->x, x1 = clip.x + clip.w < r->x + r->w ? clip.x + clip.w : r->x + r->w;
    for (int y = clip.y > r->y ? clip.y : r->y; y < clip.y + clip.h && y < r->y + r->pro_height; y++) {
        const unsigned in = (unsigned)(SHADE - from_edge(r, y)), light = 256 - in * in * DARK * r->radius / (SHADE * SHADE * 255);
        uint16_t *d = out + (y - clip.y) * clip.w - clip.x;
        for (int x = x0; x < x1; x++) {
            const unsigned p = d[x], more = GRAIN[place(x, y)] * 16u + 8;
            d[x] = (uint16_t)(((p >> 11) * light + more) >> 8 << 11 | ((p >> 5 & 63) * light + more) >> 8 << 5 | ((p & 31) * light + more) >> 8);
        }
    }
}

static void glow_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
    enum { SIDE = 48 };                                        // it is soft at both ends
    static const light_t GREEN = {2012, 50345, 9634};          // of a lit key's rim
    const int x0 = clip.x > r->x ? clip.x : r->x, x1 = clip.x + clip.w < r->x + r->w ? clip.x + clip.w : r->x + r->w;
    for (int y = clip.y > r->y ? clip.y : r->y; y < clip.y + clip.h && y < r->y + r->pro_height; y++) {
        const unsigned in = (unsigned)(GLOW - from_edge(r, y)), row = in * in * r->radius / (GLOW * GLOW);
        uint16_t *d = out + (y - clip.y) * clip.w - clip.x;
        for (int x = x0; x < x1; x++) {
            const int side = x - r->x < r->x + r->w - 1 - x ? x - r->x : r->x + r->w - 1 - x;
            const unsigned much = side >= SIDE ? row : row * (unsigned)(side * side * (3 * SIDE - 2 * side)) / (SIDE * SIDE * SIDE), at = place(x, y);
            if (!much) continue;
            const light_t under = light_of(d[x], at);
            d[x] = point_of((light_t){under.r + part(GREEN.r, much), under.g + part(GREEN.g, much), under.b + part(GREEN.b, much)}, at);
        }
    }
}
static const pod_own_t SHADES = {shade_raster}, GLOWS = {glow_raster};

static void edge(ht_scene_t *s, int x, int y, int w, int h, bool below, unsigned much, const pod_own_t *of)
{
    ht_run_t *r = much ? pod_own(s, x, below ? y : y - h, w, h, of) : NULL;
    if (!much) pod_key_nothing(s);
    if (!r) return;
    r->fg = below;
    r->radius = (uint8_t)much;
}
void pod_key_shade(ht_scene_t *s, int y, bool below, unsigned much) { edge(s, 0, y, HT_WIDTH, SHADE, below, much, &SHADES); }
void pod_key_glow(ht_scene_t *s, int x, int y, bool below, unsigned much) { edge(s, x, y, POD_KEY_W, GLOW, below, much, &GLOWS); }

static unsigned read_edge(const ht_scene_t *s, int x, int y, bool below, const pod_own_t *of)
{
    for (int i = 0; i < s->count; i++) {
        const ht_run_t *r = &s->runs[i];
        if (r->bitmap.asset == of && r->x == x && r->fg == below && y == (below ? r->y : r->y + r->pro_height)) return r->radius;
    }
    return 0;
}
unsigned pod_key_read_shade(const ht_scene_t *s, int y, bool below) { return read_edge(s, 0, y, below, &SHADES); }
unsigned pod_key_read_glow(const ht_scene_t *s, int x, int y, bool below) { return read_edge(s, x, y, below, &GLOWS); }

// ---- the figures --------------------------------------------------------------------------------------------

static const int8_t NOD[8] = {-4, -3, 0, 2, 3, 2, 0, -3};

// On the Pro a figure covers its cap, and its shadow takes a part of the light. On the round dial glass lies over it and keeps its gloss: a figure adds its light. Under green glass it
// stands before the lamp, and hides that. `face`: where the tile of its key is.
#ifdef POD_KEY_ROUND
typedef struct { int16_t x, y; } corner_t;
#else   // row y of it, and from where to where there is something
static const uint32_t *figure_row(const ht_run_t *r, int y, int *from, int *to) { *from = 0; *to = r->w; return (const uint32_t *)(const void *)r->bitmap.pixels + y * r->w; }
#endif
static void figure_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
#ifdef POD_KEY_ROUND
    corner_t face;
    memcpy(&face, r->text, sizeof face);
#endif
    const unsigned much = r->radius ? r->radius : 255;
    for (int y = clip.y > r->y ? clip.y : r->y; y < clip.y + clip.h && y < r->y + r->pro_height; y++) {
        int from, to;
        const uint32_t *points = figure_row(r, y - r->y, &from, &to);
        const int x0 = clip.x > r->x + from ? clip.x : r->x + from, x1 = clip.x + clip.w < r->x + to ? clip.x + clip.w : r->x + to;
#ifdef POD_KEY_ROUND
        const uint16_t *unlit = r->fg ? s_art.out + (y - face.y) * LIVE_TILE_W - face.x : NULL;
#endif
        uint16_t *d = out + (y - clip.y) * clip.w - clip.x;
        for (int x = x0; x < x1; x++) {
            const uint32_t p = points[x - r->x];
            if (!p) continue;
            const unsigned at = place(x, y);
#ifndef POD_KEY_ROUND   // it stands on its cap, and its shadow with it
            if (much == 255 && p >> 24 >= 254) {
                d[x] = point_of((light_t){live_light[p & 255], live_light[p >> 8 & 255], live_light[p >> 16 & 255]}, at);
                continue;
            }
            const unsigned stays = 255 - part(p >> 24, much);
            light_t v = light_of(d[x], at);
            v = (light_t){part(v.r, stays), part(v.g, stays), part(v.b, stays)};
            if (!(p & 0xFFFFFF)) {
                d[x] = point_of(v, at);
                continue;
            }
#else
            light_t v = light_of(d[x], at);
            if (unlit) {
                const light_t glass = light_of(unlit[x], at);
                const unsigned hides = part(part(p >> 24 & 1 ? p >> 25 : p >> 24, much), r->fg);   // no more of the lamp than there is. A dark edge holds the figure there, and does not cut it out
                v.r -= v.r > glass.r ? part(v.r - glass.r, hides) : 0;
                v.g -= v.g > glass.g ? part(v.g - glass.g, hides) : 0;
                v.b -= v.b > glass.b ? part(v.b - glass.b, hides) : 0;
            }
#endif
            d[x] = point_of((light_t){v.r + part(live_light[p & 255], much), v.g + part(live_light[p >> 8 & 255], much), v.b + part(live_light[p >> 16 & 255], much)}, at);
        }
    }
}
static const pod_own_t FIGURE[2] = {{figure_raster}, {figure_raster}};   // at rest, and at work

void pod_key_figure(ht_scene_t *s, int cx, int cy, const char *engine, bool works, unsigned green, unsigned much, uint32_t now)
{
    if (!much) { pod_key_nothing(s); return; }
    const live_figure_t *f = &live_figure[LIVE_FIGURES - 1];
    for (int i = 0; i < LIVE_FIGURES; i++) if (engine && !strcmp(engine, live_figure[i].engine)) f = &live_figure[i];
#ifdef POD_KEY_ROUND
    const corner_t face = {(int16_t)(cx - LIVE_TILE_W / 2), (int16_t)(cy - POD_KEY_FACE + (POD_KEY_H - LIVE_TILE_H) / 2)};
#else
    (void)green;
#endif
    if (works && f->nods) cy += NOD[now / POD_PH_ANIM_MS % 8];
    const live_picture_t *p = &live_picture[works ? f->works + live_loop[f->loop + now / f->step_ms % f->steps] : f->rests];
    ht_run_t *r = pod_own(s, cx + p->x, cy + p->y, p->w, p->h, &FIGURE[works]);
    if (!r) return;
    r->bitmap.pixels = (const uint16_t *)(const void *)(s_art.points + p->at);
#ifdef POD_KEY_ROUND
    memcpy(r->text, &face, sizeof face);
    r->fg = (uint16_t)green;
#endif
    r->radius = (uint8_t)(much < 255 ? much : 0);
}

// ---- the ring -----------------------------------------------------------------------------------------------

#ifndef POD_KEY_ROUND
static const uint16_t *light_rows(const ht_run_t *r, int y, int from, int to) { (void)from; (void)to; return r->bitmap.pixels + 2 * y * r->bitmap.width; }
#endif
// Each point is the light of four in the picture, so that threads finer than a point stay whole.
static void light_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
    const unsigned much = r->radius ? r->radius : 255;
    const int x0 = clip.x > r->x ? clip.x : r->x, x1 = clip.x + clip.w < r->x + r->w ? clip.x + clip.w : r->x + r->w;
    for (int y = clip.y > r->y ? clip.y : r->y; y < clip.y + clip.h && y < r->y + r->pro_height; y++) {
        const uint16_t *up = light_rows(r, y - r->y, x0 - r->x, x1 - r->x), *low = up + r->bitmap.width;
        uint16_t *d = out + (y - clip.y) * clip.w - clip.x;
        for (int x = x0; x < x1; x++) {
            const uint16_t four[4] = {up[2 * (x - r->x)], up[2 * (x - r->x) + 1], low[2 * (x - r->x)], low[2 * (x - r->x) + 1]};
            light_t more = {0, 0, 0};
            for (int i = 0; i < 4; i++) {
                more.r += live_glow[0][four[i] >> 11];
                more.g += live_glow[1][four[i] >> 5 & 63];
                more.b += live_glow[2][four[i] & 31];
            }
            if (!(more.r | more.g | more.b)) continue;
            const unsigned at = place(x, y);
            light_t under = light_of(d[x], at);
#ifndef POD_KEY_ROUND   // on ivory light alone would be white: where it shines the cap goes
            const uint32_t most = (more.r > more.g ? more.r > more.b ? more.r : more.b : more.g > more.b ? more.g : more.b) / 4 * 3 / 256;
            const unsigned leaves = 255 - part(most > 255 ? 255 : most, much);
            under = (light_t){part(under.r, leaves), part(under.g, leaves), part(under.b, leaves)};
#endif
            d[x] = point_of((light_t){under.r + part(more.r / 4, much), under.g + part(more.g / 4, much), under.b + part(more.b / 4, much)}, at);
        }
    }
}
static const pod_own_t LIGHT = {light_raster};

void pod_key_light(ht_scene_t *s, int cx, int cy, const ht_pro_bitmap_t *picture, unsigned much)
{
    if (!much) { pod_key_nothing(s); return; }
    ht_run_t *r = pod_own(s, cx - picture->width / 4, cy - picture->height / 4, picture->width / 2, picture->height / 2, &LIGHT);
    if (!r) return;
    r->bitmap = *picture;
    r->bitmap.asset = &LIGHT;
    r->radius = (uint8_t)(much < 255 ? much : 0);
}

// ---- what a key shows ---------------------------------------------------------------------------------------

static const char *figure_of(const ht_run_t *r, bool *works)
{
    if (r->bitmap.asset != &FIGURE[0] && r->bitmap.asset != &FIGURE[1]) return NULL;
    const uint32_t *at = (const uint32_t *)(const void *)r->bitmap.pixels;
    int i = LIVE_FIGURES - 1;   // they lie one after the other
    while (i && at < s_art.points + live_picture[live_figure[i].rests].at) i--;
    *works = r->bitmap.asset == &FIGURE[1];
    return live_figure[i].engine;
}

pod_key_t pod_key_read(const ht_scene_t *s, int x, int y)
{
    pod_key_t k = {0};
#ifndef POD_KEY_ROUND
    bool ring = false;   // green over it is that of a key that is down
#endif
    for (int i = 0; i < s->count; i++) {
        const ht_run_t *r = &s->runs[i];
        const int cx = r->x + r->w / 2 - x, cy = r->y + r->pro_height / 2 - y;
        const uint16_t *px = r->bitmap.pixels;
        const uint8_t much = r->radius ? r->radius : 255;
        const char *figure;
        bool works;
        if (r->w <= 0 || cx < 0 || cx >= POD_KEY_W || cy < 0 || cy >= POD_KEY_H) continue;
        if (px && (px == s_art.down || px == s_art.lit_down)) k.depth = POD_KEY_DOWN;
#ifndef POD_KEY_ROUND
        if (px && px == s_art.ring) ring = true;
#endif
        if (px && (px == s_art.half || px == s_art.lit_half)) k.depth = POD_KEY_HALF;
        const bool full = px && (px == s_art.lit || px == s_art.lit_half || px == s_art.lit_down);
        if (full || (px >= s_lamp && px < s_lamp + DIMMED * TILE)) {
            k.green = much;
            k.lamp = (uint8_t)(full ? DIMMED : (px - s_lamp) / TILE);
        }
        if ((figure = figure_of(r, &works))) {
            k.figure = figure;
            k.works = works;
            k.much = much;
        }
        if (r->bitmap.asset == &LIGHT) k.light = much;
    }
#ifndef POD_KEY_ROUND
    if (ring) k.depth = POD_KEY_RING;
#endif
    return k;
}

#ifndef ESP_PLATFORM
void pod_key_forget(void) { atomic_store(&s_ready, false); }
#endif
