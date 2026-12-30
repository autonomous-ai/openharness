// Live's keys and what lies in their glass (pod_key.h).
#include "pod/pod_key.h"

#include <stdatomic.h>
#include <string.h>

#include "pod/live_art.h"
#include "pod/pod_draw.h"
#include "pod/pod_inflate.h"
#include "pod/pod_mem.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

static EXT_RAM_BSS_ATTR live_art_t s_art;
enum { TILE = LIVE_TILE_W * LIVE_TILE_H, DIMMED = POD_KEY_LAMPS - 1 };
static EXT_RAM_BSS_ATTR uint16_t s_lamp[DIMMED * TILE];   // a green key at rest, a tile for each step of its lamp but the last, which is s_art.lit
static atomic_bool s_ready;

// ---- light --------------------------------------------------------------------------------------------------

// The panel has 32 or 64 steps of a colour, on which a soft gradient would lie in bands: each point rounds in its own way, in a pattern of 4 x 4 (gen_live_art.py knows it too).
static unsigned place(int x, int y) { return (unsigned)(y & 3) << 2 | (unsigned)(x & 3); }

typedef struct { uint32_t r, g, b; } light_t;   // 0 .. 65535 each
static inline light_t light_of(uint16_t px, unsigned at) { return (light_t){live_light5[at][px >> 11], live_light6[at][px >> 5 & 63], live_light5[at][px & 31]}; }
static inline uint32_t seen(uint32_t v) { return live_seen[v > 65535 ? 4095 : v >> 4]; }
static inline uint16_t point_of(light_t v, unsigned at)
{
    static const uint8_t GRAIN[16] = {0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5};
    const uint32_t more = GRAIN[at] * 4096u + 2048;
    return (uint16_t)((seen(v.r) * 31 + more) >> 16 << 11 | (seen(v.g) * 63 + more) >> 16 << 5 | (seen(v.b) * 31 + more) >> 16);
}
static inline uint32_t part(uint32_t v, unsigned of255) { return v * of255 * 257u >> 16; }

// ---- the pictures -------------------------------------------------------------------------------------------

void pod_key_unpack(void)
{
    if (!pod_inflate((uint8_t *)&s_art, sizeof s_art, live_art, sizeof live_art)) return;   // it is ours, and a test unpacks it
    for (int n = 0; n < DIMMED; n++) {
        const int32_t lamp = 5243 + 27525 * n / DIMMED;   // of 32768. Its least is .16: at any moment one glance finds the green ones
        for (int i = 0; i < TILE; i++) {
            const unsigned at = place(i % LIVE_TILE_W, i / LIVE_TILE_W);
            const light_t out = light_of(s_art.out[i], at), lit = light_of(s_art.lit[i], at);
#define MIXED(c) (uint32_t)((int32_t)out.c + (int32_t)(lit.c - out.c) * lamp / 32768)
            s_lamp[n * TILE + i] = point_of((light_t){MIXED(r), MIXED(g), MIXED(b)}, at);
#undef MIXED
        }
    }
    atomic_store(&s_ready, true);
}

bool pod_key_ready(void) { return atomic_load(&s_ready); }

void pod_key_nothing(ht_scene_t *s) { pod_own(s, 0, 0, 0, 0, NULL); }

static void picture(ht_scene_t *s, int x, int y, int w, int h, const uint16_t *px, unsigned much)
{
    if (much) ht_pro_image_faded(s, x, y, &(ht_pro_bitmap_t){.pixels = px, .width = (uint16_t)w, .height = (uint16_t)h}, much);
    else pod_key_nothing(s);
}

void pod_key_plate(ht_scene_t *s, int y, int h, int from) { picture(s, 0, y, HT_WIDTH, h, s_art.plate + (size_t)from * HT_WIDTH, h > 0 ? 255 : 0); }

int pod_key(ht_scene_t *s, int x, int y, pod_key_depth_t depth, unsigned green, unsigned lamp)
{
    enum { RIM = (POD_KEY_W - LIVE_TILE_W) / 2 };
    static const uint8_t DOWN[] = {[POD_KEY_UP] = 0, [POD_KEY_HALF] = 5, [POD_KEY_DOWN] = 11};
    const uint16_t *black = depth == POD_KEY_DOWN ? s_art.down : s_art.half;
    const uint16_t *lit = depth == POD_KEY_DOWN ? s_art.lit_down : depth == POD_KEY_HALF ? s_art.lit_half : lamp < DIMMED ? s_lamp + lamp * TILE : s_art.lit;   // under a finger its lamp is full
    picture(s, x + RIM, y + RIM, LIVE_TILE_W, LIVE_TILE_H, black, depth != POD_KEY_UP && green < 255 ? 255 : 0);
    picture(s, x + RIM, y + RIM, LIVE_TILE_W, LIVE_TILE_H, lit, green);
    return DOWN[depth];
}

// ---- the figures --------------------------------------------------------------------------------------------

// Engines whose agents have a figure, and the mark of all others.
enum { MARK = 72, MARK_UP = 62 };   // it stands where a figure does
static const char MARKS[2];         // what a mark's run is known by: at rest, and at work
static const int8_t NOD[8] = {-4, -3, 0, 2, 3, 2, 0, -3};

// The glass lies over it and keeps its gloss: a figure adds its light. Under green glass it stands before the lamp, and hides that. `face`: where the tile of its key is.
typedef struct { int16_t x, y; } corner_t;
static void figure_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
    corner_t face;
    memcpy(&face, r->text, sizeof face);
    const unsigned much = r->radius ? r->radius : 255;
    const int x0 = clip.x > r->x ? clip.x : r->x, x1 = clip.x + clip.w < r->x + r->w ? clip.x + clip.w : r->x + r->w;
    for (int y = clip.y > r->y ? clip.y : r->y; y < clip.y + clip.h && y < r->y + r->pro_height; y++) {
        const uint32_t *points = (const uint32_t *)(const void *)r->bitmap.pixels + (y - r->y) * r->w;
        const uint16_t *unlit = r->fg ? s_art.out + (y - face.y) * LIVE_TILE_W - face.x : NULL;
        uint16_t *d = out + (y - clip.y) * clip.w - clip.x;
        for (int x = x0; x < x1; x++) {
            const uint32_t p = points[x - r->x];
            if (!p) continue;
            const unsigned at = place(x, y);
            light_t v = light_of(d[x], at);
            if (unlit) {
                const light_t glass = light_of(unlit[x], at);
                const unsigned hides = part(p >> 24 & 1 ? p >> 25 : p >> 24, much);   // a dark edge holds the figure there, and does not cut it out
                v.r -= v.r > glass.r ? part(v.r - glass.r, hides) : 0;
                v.g -= v.g > glass.g ? part(v.g - glass.g, hides) : 0;
                v.b -= v.b > glass.b ? part(v.b - glass.b, hides) : 0;
            }
            d[x] = point_of((light_t){v.r + part(live_light[p & 255], much), v.g + part(live_light[p >> 8 & 255], much), v.b + part(live_light[p >> 16 & 255], much)}, at);
        }
    }
}
static const pod_own_t FIGURE = {figure_raster};

void pod_key_figure(ht_scene_t *s, int cx, int cy, const char *engine, bool works, bool on_green, unsigned much, uint32_t now)
{
    if (!much) { pod_key_nothing(s); return; }
    const live_figure_t *f = NULL;
    for (int i = 0; i < LIVE_FIGURES; i++) if (engine && !strcmp(engine, live_figure[i].engine)) f = &live_figure[i];
    const corner_t face = {(int16_t)(cx - LIVE_TILE_W / 2), (int16_t)(cy - POD_KEY_FACE + (POD_KEY_H - LIVE_TILE_H) / 2)};
    if (works && (!f || f->nods)) cy += NOD[now / POD_PH_ANIM_MS % 8];
    if (!f) {
        const int at = s->count;
        if (!pod_logo_draw_faded(s, cx - MARK / 2, cy - MARK_UP, MARK, engine, much)) pod_mark_default_big(s, cx - MARK / 2, cy - MARK_UP, MARK, ht_rgb(on_green ? 0x178D43 : 0x1E1F20));
        if (s->count > at) s->runs[at].bitmap.asset = &MARKS[works];
        return;
    }
    const live_picture_t *p = &live_picture[works ? f->works + live_loop[f->loop + now / f->step_ms % f->steps] : f->rests];
    ht_run_t *r = pod_own(s, cx + p->x, cy + p->y, p->w, p->h, &FIGURE);
    if (!r) return;
    r->bitmap.pixels = (const uint16_t *)(const void *)(s_art.points + p->at);
    memcpy(r->text, &face, sizeof face);
    r->fg = on_green;
    r->radius = (uint8_t)(much < 255 ? much : 0);
}

// ---- the ring -----------------------------------------------------------------------------------------------

// Each point is the light of four in the picture, so that threads finer than a point stay whole.
static void light_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
    const unsigned much = r->radius ? r->radius : 255;
    const int x0 = clip.x > r->x ? clip.x : r->x, x1 = clip.x + clip.w < r->x + r->w ? clip.x + clip.w : r->x + r->w;
    for (int y = clip.y > r->y ? clip.y : r->y; y < clip.y + clip.h && y < r->y + r->pro_height; y++) {
        const uint16_t *up = r->bitmap.pixels + 2 * (y - r->y) * r->bitmap.width, *low = up + r->bitmap.width;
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
            const light_t under = light_of(d[x], at);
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
    const char *mark = r->bitmap.asset;
    if (mark == &MARKS[0] || mark == &MARKS[1]) { *works = mark == &MARKS[1]; return ""; }
    if (r->bitmap.asset != &FIGURE) return NULL;
    const uint32_t *at = (const uint32_t *)(const void *)r->bitmap.pixels;
    int i = LIVE_FIGURES - 1;   // they lie one after the other
    while (i && at < s_art.points + live_picture[live_figure[i].rests].at) i--;
    *works = at >= s_art.points + live_picture[live_figure[i].works].at;
    return live_figure[i].engine;
}

pod_key_t pod_key_read(const ht_scene_t *s, int x, int y)
{
    pod_key_t k = {0};
    for (int i = 0; i < s->count; i++) {
        const ht_run_t *r = &s->runs[i];
        const int cx = r->x + r->w / 2 - x, cy = r->y + r->pro_height / 2 - y;
        const uint16_t *px = r->bitmap.pixels;
        const uint8_t much = r->radius ? r->radius : 255;
        const char *figure;
        bool works;
        if (r->w <= 0 || cx < 0 || cx >= POD_KEY_W || cy < 0 || cy >= POD_KEY_H) continue;
        if (px && (px == s_art.down || px == s_art.lit_down)) k.depth = POD_KEY_DOWN;
        if (px && (px == s_art.half || px == s_art.lit_half)) k.depth = POD_KEY_HALF;
        const bool full = px && (px == s_art.lit || px == s_art.lit_half || px == s_art.lit_down);
        if (full || (px >= s_lamp && px < s_lamp + DIMMED * TILE)) {
            k.green = much;
            k.lamp = (uint8_t)(full ? DIMMED : (px - s_lamp) / TILE);
        }
        if ((figure = figure_of(r, &works))) {
            k.figure = figure;
            k.works = works;
            k.much = px ? much : 255;   // the mark of an engine that nobody knows is a box, whose radius is one
        }
        if (r->bitmap.asset == &LIGHT) k.light = much;
    }
    return k;
}

#ifndef ESP_PLATFORM
void pod_key_forget(void) { atomic_store(&s_ready, false); }
#endif
