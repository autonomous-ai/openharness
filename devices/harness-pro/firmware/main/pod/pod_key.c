// Live's keys and the figures on them, worked out once after a start and kept (pod_key.h).
#include "pod/pod_key.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "pod/pod_draw.h"
#include "pod/pod_mem.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

#ifdef ESP_PLATFORM
#include "esp_heap_caps.h"
enum { ELSE = 8 * 1024 * 1024 };   // stays free, for a long recording or an update
static void *room(size_t n) { return heap_caps_get_free_size(MALLOC_CAP_SPIRAM) > n + ELSE ? heap_caps_malloc(n, MALLOC_CAP_SPIRAM) : NULL; }
#else
size_t pod_key_room = SIZE_MAX;
static void *room(size_t n)
{
    if (n > pod_key_room) return NULL;
    pod_key_room -= n;
    return malloc(n);
}
#endif

static size_t s_bytes;

static bool take(pod_kept_t *p, int w, int h)
{
    p->px = room((size_t)w * (size_t)h * 3);
    if (p->px) s_bytes += (size_t)w * (size_t)h * 3;
    p->alpha = p->px ? (uint8_t *)(p->px + (size_t)w * (size_t)h) : NULL;
    p->w = (uint16_t)w;
    p->h = (uint16_t)h;
    return p->px != NULL;
}

// ---- how a key looks ----------------------------------------------------------------------------------------

enum { ROOM = POD_KEY_ROOM, WIDE = POD_KEY_W + 2 * ROOM, HIGH = POD_KEY_H + 2 * ROOM, CAP = POD_KEY_H - POD_KEY_DEEP, RADIUS = 30,
       WELL = 5 };   // the gap round a key

typedef struct { float r, g, b, through; } tone_t;   // through: how much of the board under it is seen
#define TONE(rgb) {(float)((rgb) >> 16 & 255), (float)((rgb) >> 8 & 255), (float)((rgb) & 255), 0}
static const tone_t WHITE = TONE(0xFFFFFF), BLACK = TONE(0), GLOW = TONE(0x2CF59A), BLUE = TONE(0x2FA8E6), NOTHING = {0, 0, 0, 1};
// A cap from its top edge to its bottom: at 0, .14, .55 and 1 of its height.
static const tone_t CAPS[3][4] = {
    {TONE(0x4C5058), TONE(0x33363C), TONE(0x212327), TONE(0x191A1D)},
    {TONE(0x2B7D55), TONE(0x1C6040), TONE(0x124530), TONE(0x0B2E20)},
    {{0, 4.05f, 8.23f, 0}, {0, 4.05f, 8.23f, 0}, {0, 4.05f, 8.23f, 0}, {0, 4.05f, 8.23f, 0}},   // the ground that the light is drawn on (ph_light.c NIGHT), without a grain
};
static const tone_t LIT[4] = {TONE(0x7BFFC0), TONE(0x3BEB9A), TONE(0x18C579), TONE(0x0A8F55)};   // a green one with its lamp full

static inline float unit(float v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
static inline void mix(tone_t *c, const tone_t *to, float k)
{
    c->r += (to->r - c->r) * k;
    c->g += (to->g - c->g) * k;
    c->b += (to->b - c->b) * k;
    c->through += (to->through - c->through) * k;
}
static tone_t tone_at(const tone_t *of, float t)
{
    static const float STOPS[4] = {0, .14f, .55f, 1};
    t = unit(t);
    const int i = t < STOPS[1] ? 0 : t < STOPS[2] ? 1 : 2;
    tone_t c = of[i];
    mix(&c, &of[i + 1], (t - STOPS[i]) / (STOPS[i + 1] - STOPS[i]));
    return c;
}
static void put(uint16_t *px, uint8_t *alpha, int x, int y, const tone_t *c)
{
    const float own = 1 - c->through, k = own > 0 ? 1 / own : 0;
    alpha[x] = (uint8_t)(255 * own + .5f);
    px[x] = pod_grain(c->r * k, c->g * k, c->b * k, x, y);
}

// How far a point lies outside a rounded rect, less than 0 inside, and how much the edge there looks up (1) or down (-1).
static float outside(float px, float py, float x, float y, float w, float h, float *up)
{
    const float mx = px - (x + w * .5f), my = py - (y + h * .5f);
    const float qx = fabsf(mx) - (w * .5f - RADIUS), qy = fabsf(my) - (h * .5f - RADIUS);
    const float ax = qx > 0 ? qx : 0, ay = qy > 0 ? qy : 0, len = sqrtf(ax * ax + ay * ay), in = qx > qy ? qx : qy;
    *up = (my < 0 ? 1.f : -1.f) * (len > 0 ? ay / len : qy > qx ? 1.f : 0.f);
    return len + (in < 0 ? in : 0) - RADIUS;
}

// One row of a key with its room, the light from above. Its left half is its right one.
static void key_row(const pod_key_t *k, int y, uint16_t *px, uint8_t *alpha)
{
    static const float DIM = 70 / 255.f;   // the lamp is never quite out: at any moment one glance finds the green ones
    const bool glass = k->look == POD_KEY_GLASS, green = k->look == POD_KEY_GREEN;
    const float lit = glass ? 1 : green ? DIM + (1 - DIM) * k->lamp / (POD_KEY_LAMPS - 1) : 0, in = k->in / (float)POD_KEY_DEEP;
    const float at = y + .5f - (ROOM + k->in), t = at / CAP;   // from the cap's top edge
    const float lamp_y = (at - CAP * .4f) / (CAP * .62f), sheen_y = at / (CAP * .5f);
    const tone_t *glow = glass ? &BLUE : &GLOW;
    tone_t cap = tone_at(CAPS[k->look], t), wall = green ? (tone_t)TONE(0x0E5A3A) : (tone_t)TONE(0x1A1B1F), gap = TONE(0x050506);
    if (green) {
        const tone_t on = tone_at(LIT, t);
        mix(&cap, &on, lit);
        mix(&wall, &LIT[3], .8f * lit);
    } else if (!glass) mix(&cap, &BLACK, .35f * in);
    tone_t bulb = cap;
    if (green) mix(&bulb, &WHITE, .42f * lit);
    mix(&wall, &BLACK, .35f + .55f * unit((at - CAP) / POD_KEY_DEEP));   // its side, which only the light above it reaches
    if (lit > 0) mix(&gap, glow, (glass ? .22f : .4f) * lit);            // the lamp shines into the gap
    for (int x = 0; x < WIDE / 2; x++) {
        float up, round;
        const float off = outside(x + .5f, y + .5f, ROOM, ROOM, POD_KEY_W, POD_KEY_H, &round);
        tone_t c = NOTHING;
        if (off >= ROOM) {
            // The board, and nothing on it.
        } else if (off >= .5f) {
            const float edge = off - WELL, near = unit(1 - edge / (ROOM - WELL));
            if (edge > 0 && round < 0) mix(&c, &BLACK, .34f * -round * near * (1 - in));             // the shadow it throws
            if (lit > 0 && edge > -1) mix(&c, glow, (glass ? .26f : .5f) * lit * near * near);
            if (edge > -.5f && edge < 2)                                                             // the board's own edge
                mix(&c, round < 0 ? &WHITE : &BLACK, (round < 0 ? .2f * -round : .5f * round) * unit(edge + .5f) * unit(2 - edge));
            mix(&c, &gap, unit(.5f - edge));
        } else {
            const float edge = outside(x + .5f, y + .5f, ROOM, ROOM + k->in, POD_KEY_W, CAP, &up);
            const float side = (x + .5f - WIDE * .5f) / (POD_KEY_W * .5f);
            c = cap;
            if (green) {   // the lamp is behind the middle
                const float far = side * side * 1.1f + lamp_y * lamp_y;
                if (far < 1) mix(&c, &bulb, (1 - far) * (1 - far));
            }
            if (!glass) {   // a cap is a little round: what is above it lies on it as a sheen
                const float far = side * side * .8f + sheen_y * sheen_y;
                if (far < 1) mix(&c, &WHITE, (green ? .16f : .1f) * (1 - far) * (1 - far) * (1 - .7f * in));
            }
            if (in > 0 && t < .2f) mix(&c, &BLACK, .75f * in * (1 - t / .2f));   // the board's edge throws its shadow on one that is in
            if (edge > -4) {   // its own edge: a line of light where it looks up, dark where it looks down
                const float near = unit((edge + 3.6f) / 2.6f), line = unit((edge + 2.2f) / 1.2f);
                if (glass) mix(&c, &BLUE, line * .5f);
                else {
                    if (up > 0) mix(&c, &WHITE, (near * .16f + line * .3f) * up * (1 - .85f * in));
                    else { mix(&c, &BLACK, near * -up * .4f); mix(&c, &WHITE, line * -up * .13f); }
                    mix(&c, &WHITE, line * (1 - fabsf(up)) * .08f);
                }
            }
            if (edge > -.5f) {   // past it: below, its side; above, the gap that it went down in
                tone_t under = at > CAP / 2 ? wall : (tone_t)TONE(0x020203);
                mix(&under, &c, unit(.5f - edge));
                c = under;
            }
            if (off > -.5f) {
                tone_t to = gap;
                mix(&to, &c, .5f - off);
                c = to;
            }
        }
        put(px, alpha, x, y, &c);
        put(px, alpha, WIDE - 1 - x, y, &c);
    }
}

// ---- the keys that are kept ---------------------------------------------------------------------------------

// Black at each depth; green at each step of its lamp, and in with the lamp full, as a finger is on it; glass where it is in.
enum { DEPTHS = 5, KEYS = DEPTHS + POD_KEY_LAMPS + DEPTHS - 1 + 2 };
static const uint8_t DEPTH[DEPTHS] = {0, 3, 6, POD_KEY_LINE, POD_KEY_DEEP};
static pod_kept_t s_key[KEYS];
static pod_solid_t s_solid[HIGH];   // the same for every look: it ends in the gap round the key
static bool s_ready;

static int key_index(pod_key_look_t look, unsigned lamp, int depth)
{
    if (look == POD_KEY_BLACK) return depth;
    if (look == POD_KEY_GLASS) return KEYS - DEPTHS + depth;
    return DEPTHS + (depth ? POD_KEY_LAMPS + depth - 1 : lamp < POD_KEY_LAMPS ? (int)lamp : POD_KEY_LAMPS - 1);
}
static pod_key_t key_at(int i)
{
    if (i < DEPTHS) return (pod_key_t){POD_KEY_BLACK, 0, DEPTH[i]};
    if (i >= KEYS - 2) return (pod_key_t){POD_KEY_GLASS, 0, DEPTH[i - (KEYS - DEPTHS)]};
    i -= DEPTHS;
    return i < POD_KEY_LAMPS ? (pod_key_t){POD_KEY_GREEN, (uint8_t)i, 0} : (pod_key_t){POD_KEY_GREEN, POD_KEY_LAMPS - 1, DEPTH[i - POD_KEY_LAMPS + 1]};
}

static unsigned flat_cap(pod_key_look_t look, unsigned lamp)
{
    if (look == POD_KEY_GLASS) return 0x03060B;
    if (look == POD_KEY_BLACK) return 0x28282D;
    return (0x14 + lamp * 11 / (POD_KEY_LAMPS - 1)) << 16 | (0x52 + lamp * 126 / (POD_KEY_LAMPS - 1)) << 8 | (0x38 + lamp * 75 / (POD_KEY_LAMPS - 1));
}

int pod_key(ht_scene_t *s, int x, int y, pod_key_look_t look, unsigned lamp, int in)
{
    int depth = look == POD_KEY_GLASS ? DEPTHS - 2 : 0;
    for (int i = depth + 1; i < DEPTHS; i++) if (abs(DEPTH[i] - in) < abs(DEPTH[depth] - in)) depth = i;
    in = DEPTH[depth];
    const pod_kept_t *p = &s_key[key_index(look, lamp, depth)];
    if (s_ready && p->px) {
        pod_kept(s, x - ROOM, y - ROOM, p);
        return in;
    }
    const uint16_t cap = ht_rgb(flat_cap(look, lamp));
    ht_pro_rect_aa(s, x - WELL + 1, y - WELL + 1, POD_KEY_W + 2 * WELL - 2, POD_KEY_H + 2 * WELL - 2, RADIUS + WELL - 1, ht_rgb(0x050506));
    ht_pro_rect_aa(s, x, y + POD_KEY_DEEP, POD_KEY_W, CAP, RADIUS, ht_rgb(look == POD_KEY_GREEN ? 0x0A4A30 : 0x101114));
    if (look == POD_KEY_GLASS) ht_pro_rect_aa_stroke(s, x, y + in, POD_KEY_W, CAP, RADIUS, ht_rgb(0x1D4D64), cap);
    else ht_pro_rect_aa(s, x, y + in, POD_KEY_W, CAP, RADIUS, cap);
    return in;
}

bool pod_key_of(const ht_run_t *r, pod_key_t *k)
{
    const pod_kept_t *p = r->bitmap.asset;
    if (r->pro_kind != POD_KEPT || p < s_key || p >= s_key + KEYS) return false;
    *k = key_at((int)(p - s_key));
    return true;
}

// ---- the figures --------------------------------------------------------------------------------------------

// At work each has its livelier scene, as large as a key takes. Where that one hardly moves it nods.
typedef struct { const char *engine; pod_scene_t works; uint8_t side, zoom; bool nods; uint16_t still; } figure_t;   // zoom: of the resting one; still: the moment of its loop that it rests in
static const figure_t FIGURES[] = {
    {"claude", POD_SCENE_WORK_ALT, 178, 12, false, 1440},
    {"codex", POD_SCENE_WORK, 122, 11, false, 0},
    {"muse", POD_SCENE_WORK, 116, 11, true, 3038},
    {"fo", POD_SCENE_WORK, 124, 11, false, 0},
};
enum { ENGINES = sizeof FIGURES / sizeof FIGURES[0], REST_SIDE = 81, STEPS = 33, MIDDLE = 360, MARK = 72, LINES = 4, ACROSS = 200 };
typedef struct { const char *engine; bool works; } shown_t;
static const shown_t SHOWN[2 * ENGINES + 2] = {{"claude", false}, {"claude", true}, {"codex", false}, {"codex", true}, {"muse", false}, {"muse", true}, {"fo", false}, {"fo", true},
                                               {"", false}, {"", true}};   // the last two: a mark
typedef struct {
    pod_kept_t picture[STEPS];           // the resting one, then those of its scene at work, each kept once
    struct { int16_t x, y; } from[STEPS];   // its corner, from the middle
    uint64_t runs[STEPS];                // what it was drawn from
    uint8_t count, steps, at[STEPS];     // at: which picture a step has; 0 the resting one, then the scene's
    uint32_t step_ms;
    bool works;                          // its scene at work is there, all of it
} kept_figure_t;
static EXT_RAM_BSS_ATTR kept_figure_t s_figure[ENGINES];

static int figure_of(const char *engine)
{
    for (int i = 0; i < ENGINES; i++) if (engine && !strcmp(engine, FIGURES[i].engine)) return i;
    return -1;
}
static void figure(ht_scene_t *s, int cx, int cy, const figure_t *f, bool works, uint32_t now, uint32_t ground)
{
    const int side = works ? f->side : REST_SIDE;
    pod_pet_draw_flat(s, cx - side / 2, cy - side / 2, side, f->engine, works ? f->works : POD_SCENE_REST, works ? now : f->still, 0, ground, works ? 8 : f->zoom);
}

void pod_key_figure(ht_scene_t *s, int cx, int cy, const char *engine, bool works, pod_key_look_t on, unsigned opacity, uint32_t now)
{
    static const int8_t NOD[8] = {-4, -3, 0, 2, 3, 2, 0, -3};
    const int i = figure_of(engine);
    if (works && (i < 0 || FIGURES[i].nods)) cy += NOD[now / POD_PH_ANIM_MS % 8];
    if (i < 0) {
        if (pod_logo_draw_faded(s, cx - MARK / 2, cy - MARK / 2, MARK, engine, opacity)) s->runs[s->count - 1].bitmap.asset = &SHOWN[2 * ENGINES + works];
        else pod_mark_default_big(s, cx - MARK / 2, cy - MARK / 2, MARK, ht_rgb(flat_cap(on, 0)));
        return;
    }
    const kept_figure_t *k = &s_figure[i];
    if (!s_ready || !(works ? k->works : k->picture[0].px != NULL)) {   // not yet, or no room for it
        figure(s, cx, cy, &FIGURES[i], works, now, flat_cap(on, POD_KEY_LAMPS / 2));
        return;
    }
    const int n = works ? k->at[1 + now / k->step_ms % (k->steps - 1u)] : 0;
    const ht_pro_bitmap_t picture = {k->picture[n].px, k->picture[n].alpha, k->picture[n].w, k->picture[n].h, 0, &SHOWN[2 * i + works]};
    ht_pro_image_faded(s, cx + k->from[n].x, cy + k->from[n].y, &picture, opacity);
}

const char *pod_key_figure_of(const ht_run_t *r, bool *works)
{
    const shown_t *is = r->bitmap.asset;
    if (r->pro_kind == POD_KEPT || is < SHOWN || is >= SHOWN + 2 * ENGINES + 2) return NULL;
    *works = is->works;
    return is->engine;
}

// ---- the work -----------------------------------------------------------------------------------------------

static struct { int key, engine, step, row; bool at_work, done; } s_work;   // at_work: the keys and the figures at rest are there, and the figures at work follow
static EXT_RAM_BSS_ATTR ht_scene_t s_scene;   // the step of a figure that is worked out

bool pod_key_ready(void) { return s_ready; }
size_t pod_key_bytes(void) { return s_bytes; }

static void work_key(void)
{
    enum { ROWS = 32 };
    pod_kept_t *p = &s_key[s_work.key];
    if (!s_work.row && !take(p, WIDE, HIGH)) { s_work.key++; return; }
    const pod_key_t look = key_at(s_work.key);
    for (int n = 0; n < ROWS && s_work.row < HIGH; n++) {
        const int y = s_work.row++;
        uint8_t *alpha = p->alpha + (size_t)y * WIDE;
        key_row(&look, y, p->px + (size_t)y * WIDE, alpha);
        int from = 0;
        while (from < WIDE / 2 && alpha[from] < 255) from++;
        s_solid[y] = (pod_solid_t){(int16_t)from, (int16_t)(WIDE - from)};
    }
    if (s_work.row < HIGH) return;
    p->solid = s_solid;
    s_work.row = 0;
    s_work.key++;
}

enum { NO_ROOM = 255 };

// The next step of a figure: the box it is drawn in, or the picture of an earlier step that is the same.
static void begin_step(const figure_t *f, kept_figure_t *k)
{
    const int step = s_work.step;
    if (!step) k->steps = (uint8_t)(1 + pod_pet_steps(f->engine, f->works, &k->step_ms));
    ht_scene_clear(&s_scene, 0);
    figure(&s_scene, MIDDLE, MIDDLE, f, step > 0, step ? (uint32_t)(step - 1) * k->step_ms : 0, 0xFFFFFF);
    int x0 = HT_WIDTH, y0 = HT_HEIGHT, x1 = 0, y1 = 0;
    uint64_t runs = 14695981039346656037u;
    for (int i = 0; i < s_scene.count; i++) {
        ht_run_t *r = &s_scene.runs[i];
        r->text[0] = r->pro_kind == POD_CELL ? 0 : r->text[0];   // on both grounds, not on the one of its colour (pod_cell_flat)
        const ht_rect_t b = ht_run_bounds(r);
        for (size_t n = 0; n < sizeof *r; n++) runs = (runs ^ ((const uint8_t *)r)[n]) * 1099511628211u;
        if (b.w <= 0 || b.h <= 0) continue;
        if (b.x < x0) x0 = b.x;
        if (b.y < y0) y0 = b.y;
        if (b.x + b.w > x1) x1 = b.x + b.w;
        if (b.y + b.h > y1) y1 = b.y + b.h;
    }
    for (int i = 0; i < k->count; i++) if (k->runs[i] == runs) { k->at[step] = (uint8_t)i; s_work.step++; return; }
    if (x1 > x0 + ACROSS) x1 = x0 + ACROSS;
    pod_kept_t *p = &k->picture[k->count];
    if (x1 <= x0 || !take(p, x1 - x0, y1 - y0)) {   // no room for all of it: nothing of its scene is kept. The resting one is on the glass by then, and stays
        for (int i = 1; i < k->count; i++) {
            s_bytes -= (size_t)k->picture[i].w * k->picture[i].h * 3;
            free(k->picture[i].px);
            k->picture[i].px = NULL;
        }
        s_work.step = NO_ROOM;
        return;
    }
    k->from[k->count].x = (int16_t)(x0 - MIDDLE);
    k->from[k->count].y = (int16_t)(y0 - MIDDLE);
    k->runs[k->count] = runs;
    k->at[step] = k->count;
    s_work.row = 1;
}

// Some rows of it, over black and over white: what differs shows how much of the ground is seen through it.
static void work_step(kept_figure_t *k)
{
    static EXT_RAM_BSS_ATTR uint16_t dark[ACROSS * LINES], bright[ACROSS * LINES];
    pod_kept_t *p = &k->picture[k->count];
    const int y = s_work.row - 1, h = p->h - y < LINES ? p->h - y : LINES;
    const ht_rect_t rows = {(int16_t)(MIDDLE + k->from[k->count].x), (int16_t)(MIDDLE + k->from[k->count].y + y), (int16_t)p->w, (int16_t)h};
    s_scene.background = 0;
    ht_raster(&s_scene, rows, dark);
    s_scene.background = 0xFFFF;
    ht_raster(&s_scene, rows, bright);
    for (int i = 0; i < p->w * h; i++) {
        const unsigned d = dark[i], through = (bright[i] >> 5 & 63) > (d >> 5 & 63) ? (bright[i] >> 5 & 63) - (d >> 5 & 63) : 0, alpha = 255 - through * 255 / 63;
        const unsigned r = alpha ? (d >> 11) * 255 / alpha : 0, g = alpha ? (d >> 5 & 63) * 255 / alpha : 0, b = alpha ? (d & 31) * 255 / alpha : 0;
        p->alpha[y * p->w + i] = (uint8_t)alpha;
        p->px[y * p->w + i] = (uint16_t)((r > 31 ? 31 : r) << 11 | (g > 63 ? 63 : g) << 5 | (b > 31 ? 31 : b));
    }
    s_work.row += h;
    if (s_work.row <= p->h) return;
    k->count++;
    s_work.row = 0;
    s_work.step++;
}

bool pod_key_work(void)
{
    if (s_work.done) return false;
    if (s_work.key < KEYS) { work_key(); return true; }
    if (s_work.engine < ENGINES) {
        kept_figure_t *k = &s_figure[s_work.engine];
        if (s_work.row) work_step(k);
        else if (s_work.step < (s_work.at_work ? k->steps : 1)) begin_step(&FIGURES[s_work.engine], k);
        else {
            k->works = s_work.at_work && s_work.step == k->steps && k->steps > 1;
            s_work.engine++;
            s_work.step = s_work.at_work;
        }
        return true;
    }
    s_work.done = s_work.at_work;
    s_ready = s_work.at_work = true;
    s_work.engine = 0;
    s_work.step = 1;
    return !s_work.done;
}

#ifndef ESP_PLATFORM
void pod_key_forget(void)
{
    for (int i = 0; i < KEYS; i++) free(s_key[i].px);
    for (int e = 0; e < ENGINES; e++) for (int i = 0; i < STEPS; i++) free(s_figure[e].picture[i].px);
    memset(s_key, 0, sizeof s_key);
    memset(s_figure, 0, sizeof s_figure);
    memset(&s_work, 0, sizeof s_work);
    s_ready = false;
    s_bytes = 0;
    pod_key_room = SIZE_MAX;
}
#endif
