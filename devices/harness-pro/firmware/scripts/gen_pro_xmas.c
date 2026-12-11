// The holiday look (#5141) -> main/pod/pets_xmas.c, run by scripts/gen_pro_xmas.sh. Our own pixel art from the #5140 mockup's
// look A: a Santa hat on every Claude and Codex frame (Claude's chef's toque and builder's hard hat turn red and white instead of
// wearing a second hat), and a gift beside the pet when it is done (RELAX). The art is anchored on each frame's own ink, so this
// tool plays every step of every scene with the Pro's player as the Agent room does (pod_pet_draw_black at zoom8 16, the art at
// 2x), measures the frame and paints the art in cells of the frame's own grid. What it paints becomes one sprite per step, in the
// frame's px from its top-left, de-duplicated, so the player draws it at whatever zoom it draws the frame.
// Three holiday colours: a red (with one shade), a white, a green (with one shade).
// Plain IEEE arithmetic only (no sin, cos or atan: a libm's last bit differs between hosts), built with -ffp-contract=off, so the
// output is the same bytes on every machine that checks it.
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/pod_draw.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

// The player reads the table this tool writes; it plays with the season off here, so an empty one stands in.
const pod_xmas_pet_t pod_xmas_pets[1];
const unsigned pod_xmas_pet_count = 0;

enum { RED = 1, RED_D, WHITE, GREEN, GREEN_D, NCOLOURS };   // palette indices; 0 is transparent
static const unsigned RGB[NCOLOURS] = {0, 0xD42F2F, 0x9A1D22, 0xF6F3EE, 0x2F9A4E, 0x1F6E37};

static void die(const char *what, const char *eng, const char *scene, unsigned step)
{
    fprintf(stderr, "gen_pro_xmas: %s (%s %s step %u)\n", what, eng, scene, step);
    exit(1);
}
static int imax(int a, int b) { return a > b ? a : b; }
static int imin(int a, int b) { return a < b ? a : b; }
static int floordiv(int a, int b) { return a >= 0 ? a / b : -((-a + b - 1) / b); }

// ---- the frame's colours (native RGB565 as rastered) ----------------------------------------------------

typedef struct { int r, g, b; } rgb_t;
static rgb_t px(uint16_t v) { return (rgb_t){(v >> 11) * 255 / 31, ((v >> 5) & 63) * 255 / 63, (v & 31) * 255 / 31}; }
static int mx3(rgb_t c) { return imax(c.r, imax(c.g, c.b)); }
static int mn3(rgb_t c) { return imin(c.r, imin(c.g, c.b)); }
// Claude's terracotta body; the chef's toque; the builder's hard hat; the listening headphones; Codex's face screen.
static bool claude_body(uint16_t v) { rgb_t c = px(v); return v && c.r >= 150 && c.r - c.g >= 40 && c.r - c.b >= 60 && c.g - c.b < 75 && c.g >= 50; }
static bool whiteish(uint16_t v) { rgb_t c = px(v); return v && mn3(c) >= 150 && mx3(c) - mn3(c) <= 50; }
static bool hardhat(uint16_t v) { rgb_t c = px(v); return v && c.r >= 170 && c.g >= 100 && c.b <= 130 && c.g - c.b >= 60; }
static bool bluish(uint16_t v) { rgb_t c = px(v); return v && c.b > c.r + 10; }
static bool codex_screen(uint16_t v) { rgb_t c = px(v); return v && c.r < 70 && c.g < 80 && c.b >= 30 && c.b <= 150 && c.b > c.r + 8; }

// ---- the grid -------------------------------------------------------------------------------------------

// The art layer over a w x h box: `ink` (palette indices) is what this paints, `mask` the frame alone as the room rasters it (the
// anchors' ink). A cell is z x z px, cell (0, 0) at (ox, oy) mod z: the frame's own pixel.
typedef struct {
    uint8_t *ink;
    const uint16_t *mask;
    int w, h, z, ox, oy;
    bool behind_blue;   // the art goes behind the frame's blue (Claude's headphones)
} grid_t;
static void cell(const grid_t *G, int cx, int cy, uint8_t ink)
{
    for (int y = cy; y < cy + G->z; y++)
        for (int x = cx; x < cx + G->z; x++) {
            if (x < 0 || y < 0 || x >= G->w || y >= G->h) continue;
            if (G->behind_blue && bluish(G->mask[y * G->w + x])) continue;
            G->ink[y * G->w + x] = ink;
        }
}
static int snap(const grid_t *G, int v, int o) { int k = (v - o) % G->z; if (k < 0) k += G->z; return v - k; }
// Every cell whose top-left lies in [x0, x1) x [y0, y1): f gets the cell's centre in px and returns its ink (0 = none).
typedef uint8_t (*shade_fn)(const void *ctx, float x, float y);
static void cells(const grid_t *G, float x0, float y0, float x1, float y1, shade_fn f, const void *ctx)
{
    int sx = snap(G, (int)floorf(x0), G->ox), sy = snap(G, (int)floorf(y0), G->oy);
    for (int y = sy; y < (int)ceilf(y1); y += G->z)
        for (int x = sx; x < (int)ceilf(x1); x += G->z) {
            uint8_t ink = f(ctx, (float)x + (float)G->z * 0.5f, (float)y + (float)G->z * 0.5f);
            if (ink) cell(G, x, y, ink);
        }
}

// ---- measuring the pet ----------------------------------------------------------------------------------

enum { BOX_MAX = 720 };
// Claude: its body block (top, bottom, the narrowest rows' left and right), px in the box.
typedef struct { bool ok; int ty, by, lx, rx; } claude_t;
static claude_t claude_measure(const uint16_t *m, int w, int h, int z)
{
    claude_t c = {0};
    static int rs[BOX_MAX], re[BOX_MAX];
    int maxrun = 0;
    for (int y = 0; y < h; y++) {
        rs[y] = re[y] = -1;
        int best = 0;
        for (int x = 0; x < w;) {
            if (!m[y * w + x]) { x++; continue; }
            int s = x, nb = 0;   // a run of ink (eyes and highlights inside it), counted when mostly body
            while (x < w && m[y * w + x]) nb += claude_body(m[y * w + x++]);
            if (nb * 2 >= x - s && x - s > best) { best = x - s; rs[y] = s; re[y] = x; }
        }
        maxrun = imax(maxrun, best);
    }
    if (!maxrun) return c;
    int y = 0;
    while (y < h && (rs[y] < 0 || re[y] - rs[y] < maxrun * 45 / 100)) y++;
    c.ty = y;
    // Down while the row's run is as wide and over the same x: a prop beside the feet (the builder's plank) is not the body.
    while (y < h && rs[y] >= 0 && re[y] - rs[y] >= maxrun * 45 / 100 &&
           imin(re[y], re[c.ty]) - imax(rs[y], rs[c.ty]) > (re[c.ty] - rs[c.ty]) / 2)
        y++;
    c.by = y - 1;
    // The block's own width: its narrowest row inside the rim (the arms and the feet stick out of it).
    int narrow = 1 << 30;
    for (y = c.ty + 4 * z; y <= c.by - 4 * z; y++)
        if (re[y] - rs[y] < narrow) { narrow = re[y] - rs[y]; c.lx = rs[y]; c.rx = re[y]; }
    if (narrow == 1 << 30) { c.lx = rs[c.ty]; c.rx = re[c.ty]; }
    c.ok = true;
    return c;
}

// Codex: its face screen, the head's top over the screen's middle, and the head's tilt as a unit vector (ca, sa).
typedef struct { bool ok; int sx0, sx1, sy0, sy1, top; float ca, sa; } codex_t;
static codex_t codex_measure(const uint16_t *m, int w, int h)
{
    codex_t c = {0};
    static int rowc[BOX_MAX], colc[BOX_MAX];
    int iy0 = h, iy1 = -1;
    for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) if (m[y * w + x]) { iy0 = imin(iy0, y); iy1 = imax(iy1, y); }
    if (iy1 < 0) return c;
    // The screen: the rows and then the columns with most screen colour, in the ink's upper 55%.
    int lim = iy0 + (iy1 - iy0) * 55 / 100, best = 0, by = 0;
    for (int y = 0; y < h; y++) {
        rowc[y] = 0;
        if (y >= iy0 && y <= lim) for (int x = 0; x < w; x++) rowc[y] += codex_screen(m[y * w + x]);
        if (rowc[y] > best) { best = rowc[y]; by = y; }
    }
    if (!best) return c;
    c.sy0 = c.sy1 = by;
    while (c.sy0 > 0 && rowc[c.sy0 - 1] >= best * 35 / 100) c.sy0--;
    while (c.sy1 < h - 1 && rowc[c.sy1 + 1] >= best * 35 / 100) c.sy1++;
    best = 0; int bx = 0;
    for (int x = 0; x < w; x++) {
        colc[x] = 0;
        for (int y = c.sy0; y <= c.sy1; y++) colc[x] += codex_screen(m[y * w + x]);
        if (colc[x] > best) { best = colc[x]; bx = x; }
    }
    c.sx0 = c.sx1 = bx;
    while (c.sx0 > 0 && colc[c.sx0 - 1] >= best * 35 / 100) c.sx0--;
    while (c.sx1 < w - 1 && colc[c.sx1 + 1] >= best * 35 / 100) c.sx1++;
    // The tilt: the screen's top edge a fifth in from each side, its slope held to tan(0.45 rad) either way.
    int sw = c.sx1 - c.sx0, xa = c.sx0 + sw / 5, xb = c.sx1 - sw / 5, ya = -1, yb = -1;
    for (int y = imax(0, c.sy0 - 20); y < c.sy1 && ya < 0; y++) if (codex_screen(m[y * w + xa])) ya = y;
    for (int y = imax(0, c.sy0 - 20); y < c.sy1 && yb < 0; y++) if (codex_screen(m[y * w + xb])) yb = y;
    float dx = (float)(xb - xa), dy = ya >= 0 && yb >= 0 ? (float)(yb - ya) : 0.f;
    const float slope = 0.48305507f;   // tan(0.45)
    if (dx <= 0.f) dx = 1.f, dy = 0.f;
    if (dy > slope * dx) dy = slope * dx;
    if (dy < -slope * dx) dy = -slope * dx;
    float len = sqrtf(dx * dx + dy * dy);
    c.ca = dx / len; c.sa = dy / len;
    int scx = (c.sx0 + c.sx1) / 2;
    c.top = c.sy0;
    for (int y = 0; y < c.sy0; y++) if (m[y * w + scx]) { c.top = y; break; }
    c.ok = true;
    return c;
}

// The scene's reach over every step's frame: its lowest ink row (the ground the gift stands on) and its left and right.
typedef struct { int ground, x0, x1; bool any; } anchor_t;
static void anchor_add(anchor_t *an, const uint16_t *m, int w, int h)
{
    for (int y = 0; y < h; y++)
        for (int x = 0; x < w; x++)
            if (m[y * w + x]) {
                if (!an->any) { an->x0 = an->x1 = x; an->ground = y; an->any = true; }
                an->x0 = imin(an->x0, x); an->x1 = imax(an->x1, x); an->ground = imax(an->ground, y);
            }
}

// ---- the Santa hat --------------------------------------------------------------------------------------

// Brim centre (cx, cy), width W, tilted by the unit vector (ca, sa), its tip falling to the right. In the hat's own frame (y down): a
// rounded white brim 0.2 W tall, a cone bent along a quadratic curve up to a white pompom at (0.5 W, -0.66 W).
typedef struct { float cx, cy, W, ca, sa; int z; } hat_t;
static int hat_part(const hat_t *H, float x, float y)   // 0 none, 1 cone, 2 brim, 3 pompom
{
    float dx = x - H->cx, dy = y - H->cy;
    float lx = dx * H->ca + dy * H->sa, ly = -dx * H->sa + dy * H->ca;
    float W = H->W, hb = 0.2f * W;
    float p2x = 0.50f * W, p2y = -0.66f * W, pr = 0.13f * W;
    if ((lx - p2x) * (lx - p2x) + (ly - p2y) * (ly - p2y) <= pr * pr) return 3;
    if (fabsf(ly) <= hb / 2 && fabsf(lx) <= W / 2) {
        float rr = hb / 2, ex = fabsf(lx) - (W / 2 - rr);
        if (ex <= 0 || ex * ex + ly * ly <= rr * rr) return 2;
    }
    if (ly > 0) return 0;
    float p0y = -hb * 0.2f, p1x = 0.06f * W, p1y = -1.0f * W;
    for (int i = 0; i <= 64; i++) {   // the cone: discs along the curve, 0.43 W wide at the brim down to 0.05 W at the tip
        float s = (float)i / 64.f, a = (1 - s) * (1 - s), b = 2 * s * (1 - s), c = s * s;
        float bx = b * p1x + c * p2x, by = a * p0y + b * p1y + c * p2y;
        float r = 0.43f * W * (1 - s) + 0.05f * W * s;
        if ((lx - bx) * (lx - bx) + (ly - by) * (ly - by) <= r * r) return 1;
    }
    return 0;
}
static uint8_t hat_shade(const void *ctx, float x, float y)
{
    const hat_t *H = ctx;
    int p = hat_part(H, x, y);
    if (p == 1) {   // the cone's lower right edge in the red's shade, where the light does not reach
        float d = (float)H->z;
        return hat_part(H, x + d, y + d) == 0 ? RED_D : RED;
    }
    return p == 2 || p == 3 ? WHITE : 0;
}
static void santa_hat(const grid_t *G, float cx, float cy, float W, float ca, float sa)
{
    hat_t H = {cx, cy, W, ca, sa, G->z};
    cells(G, cx - 1.3f * W, cy - 1.3f * W, cx + 1.3f * W, cy + 0.4f * W, hat_shade, &H);
}

// ---- the gift -------------------------------------------------------------------------------------------

// A green box gw x gh standing on its bottom edge at (x0, y0 + gh): a lid a cell wider each side, a red ribbon down the middle and
// a red bow of two open loops and a knot on the lid.
typedef struct { float x0, y0, gw, gh; int z; } gift_t;
static uint8_t gift_shade(const void *ctx, float x, float y)
{
    const gift_t *G = ctx;
    float u = x - G->x0, v = y - G->y0, W = G->gw, H = G->gh, lid = H * 0.28f, rib = (float)imax(G->z * 2, (int)(W * 0.16f));
    float mid = W / 2;
    float by = -H * 0.10f, rx = W * 0.20f, ry = H * 0.16f;
    for (int k = -1; k <= 1; k += 2) {
        float ex = (u - (mid + (float)k * W * 0.17f)) / rx, ey = (v - by) / ry;
        if (ex * ex + ey * ey <= 1 && v < 0) return ex * ex + ey * ey > 0.35f ? RED : 0;
    }
    if (fabsf(u - mid) <= (float)G->z * 1.5f && v >= -(float)G->z * 2.5f && v < 0) return RED_D;
    if (v < 0 || v >= H || u < 0 || u >= W) return 0;
    bool in_lid = v < lid;
    if (!in_lid && (u < (float)G->z || u >= W - (float)G->z)) return 0;
    if (fabsf(u - mid) <= rib / 2) return RED;
    if (in_lid) return v >= lid - (float)G->z ? GREEN_D : GREEN;
    return u >= W - 3.f * (float)G->z ? GREEN_D : GREEN;
}
static void gift(const grid_t *G, float x0, float ground, float gw, float gh)
{
    gift_t g = {x0, ground - gh, gw, gh, G->z};
    cells(G, x0 - gw, ground - gh * 1.6f, x0 + gw * 2, ground + 1, gift_shade, &g);
}

// ---- per pet --------------------------------------------------------------------------------------------

// Claude's working hats turn Santa's: the hat's own pixels (is) in red, its light ones in the bright red, the band from band_top
// down white, and a white pompom on top.
static void santa_cover(const grid_t *G, const claude_t *c, bool (*is)(uint16_t), bool toque)
{
    const uint16_t *m = G->mask;
    float Wb = (float)(c->rx - c->lx);
    int x0 = G->w, x1 = -1, y0 = G->h, y1 = -1;
    for (int y = 0; y < c->ty + 2 * G->z && y < G->h; y++)
        for (int x = 0; x < G->w; x++)
            if (is(m[y * G->w + x]) && (float)x > (float)c->lx - Wb / 3 && (float)x < (float)c->rx + Wb / 3) {
                x0 = imin(x0, x); x1 = imax(x1, x); y0 = imin(y0, y); y1 = imax(y1, y);
            }
    if (y1 < 0) return;
    int band_top;
    if (toque) {   // the toque's band: the rows at its bottom as wide as its last row
        int wb = 0, y = y1;
        for (int x = x0; x <= x1; x++) wb += is(m[y1 * G->w + x]);
        while (y > y0) {
            int n = 0;
            for (int x = x0; x <= x1; x++) n += is(m[(y - 1) * G->w + x]);
            if (abs(n - wb) > 3 * G->z) break;
            y--;
        }
        band_top = y;
    } else band_top = snap(G, y1 - (y1 - y0) * 18 / 100, G->oy);   // the hard hat's brim, on a cell's edge
    for (int y = y0; y <= y1; y++)
        for (int x = x0; x <= x1; x++) {
            uint16_t v = m[y * G->w + x];
            if (!is(v)) continue;
            rgb_t k = px(v);
            G->ink[y * G->w + x] = y >= band_top ? WHITE : (k.r + k.g + k.b) / 3 >= (toque ? 215 : 150) ? RED : RED_D;
        }
    float r = (float)(x1 - x0) * (toque ? 0.11f : 0.09f), pcx = (float)(x0 + x1) / 2.f, pcy = (float)y0 + r * 0.35f;
    for (int y = snap(G, (int)(pcy - r) - G->z, G->oy); y <= (int)(pcy + r) + G->z; y += G->z)
        for (int x = snap(G, (int)(pcx - r) - G->z, G->ox); x <= (int)(pcx + r) + G->z; x += G->z) {
            float ux = (float)x + (float)G->z * 0.5f - pcx, uy = (float)y + (float)G->z * 0.5f - pcy;
            if (ux * ux + uy * uy <= r * r) cell(G, x, y, WHITE);
        }
}
static void claude_paint(const grid_t *G, pod_scene_t scene)
{
    claude_t c = claude_measure(G->mask, G->w, G->h, G->z);
    if (!c.ok) return;
    if (scene == POD_SCENE_WORK) { santa_cover(G, &c, whiteish, true); return; }    // the chef's toque
    if (scene == POD_SCENE_WORK_ALT) { santa_cover(G, &c, hardhat, false); return; } // the builder's hard hat
    float Wb = (float)(c.rx - c.lx), W = Wb * 0.74f;
    santa_hat(G, (float)(c.lx + c.rx) / 2.f - Wb * 0.04f, (float)c.ty + W * 0.03f, W, 1.f, 0.f);
}
static void codex_paint(const grid_t *G)
{
    codex_t c = codex_measure(G->mask, G->w, G->h);
    if (!c.ok) return;
    float sw = (float)(c.sx1 - c.sx0), scx = (float)(c.sx0 + c.sx1) / 2.f, scy = (float)(c.sy0 + c.sy1) / 2.f;
    float d = scy - ((float)c.top + 0.36f * (float)(c.sy0 - c.top));   // from the screen's centre up to where the brim sits, along the tilt
    santa_hat(G, scx + d * c.sa, scy - d * c.ca, sw * 1.05f, c.ca, c.sa);
}
static void paint(const grid_t *G, bool claude, pod_scene_t scene, const anchor_t *an)
{
    if (scene == POD_SCENE_RELAX && an->any) {   // the gift on the scene's ground beside its reach: right, else left
        float gw = claude ? 30.f * (float)G->z : 56.f, gh = claude ? 24.f * (float)G->z : 46.f, gap = claude ? 6.f * (float)G->z : 10.f;
        float x0 = (float)an->x1 + gap;
        if (x0 + gw > (float)G->w - 8) x0 = (float)an->x0 - gap - gw;
        gift(G, (float)snap(G, (int)x0, G->ox), (float)snap(G, an->ground + 1, G->oy), gw, gh);
    }
    if (claude) claude_paint(G, scene);
    else codex_paint(G);
}

// ---- playing the scenes ---------------------------------------------------------------------------------

static const struct { pod_scene_t scene; const char *name, *tag; } SCENES[] = {
    {POD_SCENE_REST, "rest", "REST"}, {POD_SCENE_WORK, "work", "WORK"}, {POD_SCENE_ASK, "ask", "ASK"}, {POD_SCENE_RELAX, "relax", "RELAX"},
    {POD_SCENE_LISTEN, "listen", "LISTEN"}, {POD_SCENE_SEND, "send", "SEND"}, {POD_SCENE_WORK_ALT, "work_alt", "WORK_ALT"},
};
enum { NSCENES = sizeof SCENES / sizeof SCENES[0], MAX_STEPS = 64 };

// The scene the player plays for this pod_scene_t (as pod_pet.c scene_of), NULL for the small pet's resting loop.
static const ht_pet_scene_t *scene_of(const ht_pet_t *pet, const char *eng, pod_scene_t s)
{
    switch (s) {
    case POD_SCENE_WORK: return pet->working_scene;
    case POD_SCENE_WORK_ALT: return pet->working_alt ? pet->working_alt : pet->working_scene;
    case POD_SCENE_RELAX: return pet->relaxing_scene;
    case POD_SCENE_LISTEN: return pet->listening_scene;
    case POD_SCENE_SEND: return pet->sending_scene;
    case POD_SCENE_ASK: return !strcmp(eng, "claude") ? &pod_claude_ask : &pod_codex_ask;
    default: return NULL;
    }
}
static uint32_t beat(uint32_t step_ms) { return step_ms < POD_PH_ANIM_MS ? POD_PH_ANIM_MS : step_ms; }

static ht_scene_t S;
static uint16_t MASK[BOX_MAX * BOX_MAX];
static uint8_t INK[BOX_MAX * BOX_MAX];

typedef struct { const ht_cell_frame_t *f; int x, y, z; } frame_at_t;   // the step's frame run: where in the box, its zoom in px a frame px
// Step k on black in the room's 2x square (the box, at 0, 0), the frame alone rastered into MASK. The frame is the biggest cell run
// (overlays and props are smaller).
static frame_at_t play(const char *eng, pod_scene_t scene, int side, unsigned k, uint32_t step_ms, const char *name)
{
    ht_scene_clear(&S, 0);
    pod_pet_draw_black(&S, side / 2, side / 2, side, eng, scene, k * beat(step_ms), 0, 16);
    int best = -1, area = 0;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind != POD_CELL || !r->bitmap.asset) continue;
        const ht_cell_frame_t *f = r->bitmap.asset;
        if (f->cols * f->rows > area) { area = f->cols * f->rows; best = i; }
    }
    if (best < 0) die("no frame", eng, name, k);
    const ht_run_t *r = &S.runs[best];
    const unsigned z16 = r->text[1] ? r->radius : 2u * r->radius;
    if (z16 % 16) die("the room draws the frame between whole zooms", eng, name, k);
    const int w = 2 * side;
    ht_rect_t clip = {0, 0, (int16_t)w, (int16_t)w};
    memset(MASK, 0, sizeof MASK);
    pod_draw_raster(r, clip, MASK);
    return (frame_at_t){r->bitmap.asset, r->x, r->y, (int)(z16 / 16)};
}

// ---- the sprites ----------------------------------------------------------------------------------------

typedef struct { int cols, rows, ax, ay; uint8_t *cells; } sprite_t;
// What INK holds as cells of `cell` x `cell` frame px: the bounding box, its offset from the frame's top-left in frame px. A 1 x 1
// transparent sprite when nothing is painted.
static sprite_t take(const frame_at_t *fa, int cell, int w, const char *eng, const char *name, unsigned k)
{
    const int z = fa->z * cell;
    int c0 = floordiv(0 - fa->x, z), r0 = floordiv(0 - fa->y, z), c1 = floordiv(w - 1 - fa->x, z), r1 = floordiv(w - 1 - fa->y, z);
    int lc = 1 << 30, lr = 1 << 30, hc = -(1 << 30), hr = -(1 << 30);
    for (int r = r0; r <= r1; r++)
        for (int c = c0; c <= c1; c++) {
            const int x = fa->x + c * z, y = fa->y + r * z;
            uint8_t v = 0;
            bool first = true;
            for (int yy = y; yy < y + z; yy++)
                for (int xx = x; xx < x + z; xx++) {
                    if (xx < 0 || yy < 0 || xx >= w || yy >= w) continue;
                    if (first) { v = INK[yy * w + xx]; first = false; }
                    else if (INK[yy * w + xx] != v) die("the art is not on the frame's grid", eng, name, k);
                }
            if (v) { lc = imin(lc, c); hc = imax(hc, c); lr = imin(lr, r); hr = imax(hr, r); }
        }
    sprite_t sp = {1, 1, 0, 0, calloc(1, 1)};
    if (hc < lc) return sp;
    sp.cols = hc - lc + 1; sp.rows = hr - lr + 1; sp.ax = lc * cell; sp.ay = lr * cell;
    if (sp.cols > HT_CELL_COLS_MAX) die("sprite too wide", eng, name, k);
    sp.cells = calloc((size_t)sp.cols * sp.rows, 1);
    for (int r = 0; r < sp.rows; r++)
        for (int c = 0; c < sp.cols; c++) {
            const int x = fa->x + (lc + c) * z, y = fa->y + (lr + r) * z;
            if (x >= 0 && y >= 0 && x < w && y < w) sp.cells[r * sp.cols + c] = INK[y * w + x];
        }
    return sp;
}

// Packed rows as gen_pro_codex.py's pack_rows: per row (skip, count) byte pairs, each followed by count indices; row_at[r] its start.
static size_t pack(const sprite_t *sp, uint8_t *out, uint16_t *row_at)
{
    size_t n = 0;
    for (int r = 0; r < sp->rows; r++) {
        row_at[r] = (uint16_t)n;
        const uint8_t *row = sp->cells + r * sp->cols;
        for (int x = 0; x < sp->cols;) {
            int skip = 0, run = 0;
            while (x < sp->cols && !row[x] && skip < 255) { skip++; x++; }
            size_t at = n;
            n += 2;
            while (x < sp->cols && row[x] && run < 255) { out[n++] = row[x++]; run++; }
            out[at] = (uint8_t)skip; out[at + 1] = (uint8_t)run;
        }
    }
    if (n >= 65536) { fprintf(stderr, "gen_pro_xmas: a sprite packs past row_at's reach\n"); exit(1); }
    return n;
}

static void emit_bytes(const char *type, const char *name, const void *data, size_t n, bool wide)
{
    printf("static const %s %s[%zu] = {", type, name, n);
    for (size_t i = 0; i < n; i++) printf("%s%u", i ? "," : "", wide ? ((const uint16_t *)data)[i] : ((const uint8_t *)data)[i]);
    printf("};\n");
}

// One engine's sprites, de-duplicated across its scenes (Codex's ask and send share their frames, so their art too).
enum { POOL_MAX = 255 };
typedef struct { sprite_t sp[POOL_MAX]; unsigned n; } pool_t;
static unsigned pool_add(pool_t *p, sprite_t sp)
{
    for (unsigned u = 0; u < p->n; u++)
        if (p->sp[u].cols == sp.cols && p->sp[u].rows == sp.rows && !memcmp(p->sp[u].cells, sp.cells, (size_t)sp.cols * sp.rows)) {
            free(sp.cells);
            return u;
        }
    if (p->n == POOL_MAX) { fprintf(stderr, "gen_pro_xmas: more sprites than a uint8_t loop indexes\n"); exit(1); }
    p->sp[p->n] = sp;
    return p->n++;
}

typedef struct { unsigned steps, loop[MAX_STEPS]; int at[MAX_STEPS][2], rise, left; } art_t;
// One scene of one engine: every step's sprite into the pool, its loop and its at. False when the pet has no such scene.
static bool scene_art(const char *eng, unsigned si, int cell, pool_t *pool, art_t *art)
{
    const pod_scene_t scene = SCENES[si].scene;
    const char *name = SCENES[si].name;
    const ht_pet_t *pet = pod_pet_for(eng);
    const ht_pet_scene_t *e = scene_of(pet, eng, scene);
    if (scene == POD_SCENE_WORK_ALT && !pet->working_alt) return false;   // the table points it at WORK's
    const unsigned steps = e ? e->steps : ht_pet_steps(pet);
    const uint32_t step_ms = e ? e->step_ms : pet->step_ms[HT_PET_IDLE];
    const int side = scene == POD_SCENE_WORK_ALT ? 280 : 260, w = 2 * side;   // the room's squares (ph_agent.c PET_SIDE, ALT_SIDE)
    if (steps > MAX_STEPS) die("too many steps", eng, name, 0);
    const bool claude = !strcmp(eng, "claude");

    anchor_t an = {0};
    for (unsigned k = 0; k < steps; k++) { play(eng, scene, side, k, step_ms, name); anchor_add(&an, MASK, w, w); }
    art->steps = steps;
    art->rise = art->left = 0;
    // The ink block the player centres in the square (pod_pet_ink_h), whose top the room's bubbles are placed from.
    const int ink_top = (w - pod_pet_ink_h(eng, scene, side, 16)) / 2;
    for (unsigned k = 0; k < steps; k++) {
        frame_at_t fa = play(eng, scene, side, k, step_ms, name);
        memset(INK, 0, sizeof INK);
        grid_t G = {INK, MASK, w, w, fa.z * cell, fa.x, fa.y, claude && scene == POD_SCENE_LISTEN};
        paint(&G, claude, scene, &an);
        sprite_t sp = take(&fa, cell, w, eng, name, k);
        art->at[k][0] = sp.ax; art->at[k][1] = sp.ay;
        if (sp.cols * sp.rows > 1 || sp.cells[0]) {
            art->rise = imax(art->rise, ink_top - (fa.y + sp.ay * fa.z));
            art->left = imax(art->left, side - (fa.x + sp.ax * fa.z));   // the square's centre column is side
        }
        art->loop[k] = pool_add(pool, sp);
    }
    return true;
}

int main(void)
{
    // Codex is HD, its frame px a glass px in the room: its art is in cells of 2 x 2 frame px, as big as Claude's (one 2x frame px),
    // which keeps its sprites a quarter of the size.
    static const struct { const char *engine; int cell; } ENGINES[] = {{"claude", 1}, {"codex", 2}};
    enum { NENG = sizeof ENGINES / sizeof ENGINES[0] };
    static pool_t pool;
    static art_t art[NSCENES];
    bool has[NENG][NSCENES];
    int rise[NENG][NSCENES], left[NENG][NSCENES];
    size_t total_bytes = 0;
    unsigned total_sprites = 0;
    printf("// Generated by scripts/gen_pro_xmas.sh (scripts/gen_pro_xmas.c). Do not edit.\n#include \"pod_pet.h\"\n");
    printf("static const uint16_t xmas_pal[%d] = {0", NCOLOURS);
    for (int i = 1; i < NCOLOURS; i++) printf(",%u", (unsigned)__builtin_bswap16(ht_rgb(RGB[i])));   // panel byte order
    printf("};\n");
    char id[96];
    for (unsigned e = 0; e < NENG; e++) {
        const char *eng = ENGINES[e].engine;
        pool.n = 0;
        for (unsigned si = 0; si < NSCENES; si++)
            if ((has[e][si] = scene_art(eng, si, ENGINES[e].cell, &pool, &art[si]))) { rise[e][si] = art[si].rise; left[e][si] = art[si].left; }
        bool packed[POOL_MAX];
        for (unsigned u = 0; u < pool.n; u++) {
            static uint8_t bytes[1 << 16];
            static uint16_t row_at[1 << 12];
            const sprite_t *sp = &pool.sp[u];
            const size_t n = pack(sp, bytes, row_at), plain = (size_t)sp->cols * (size_t)sp->rows;
            packed[u] = n + 2u * (size_t)sp->rows < plain;   // packed only when smaller (gen_pro_codex.py's rule)
            snprintf(id, sizeof id, "xmas_%s_c%u", eng, u);
            emit_bytes("uint8_t", id, packed[u] ? bytes : sp->cells, packed[u] ? n : plain, false);
            if (packed[u]) {
                snprintf(id, sizeof id, "xmas_%s_r%u", eng, u);
                emit_bytes("uint16_t", id, row_at, (size_t)sp->rows, true);
            }
            total_bytes += packed[u] ? n + 2u * (size_t)sp->rows : plain;
        }
        total_sprites += pool.n;
        printf("static const ht_cell_frame_t xmas_%s_frames[%u] = {", eng, pool.n);
        for (unsigned u = 0; u < pool.n; u++) {
            printf("%s{%d,%d,%d,xmas_pal,xmas_%s_c%u,", u ? "," : "", pool.sp[u].cols, pool.sp[u].rows, ENGINES[e].cell, eng, u);
            if (packed[u]) printf("xmas_%s_r%u,NULL,NULL}", eng, u);
            else printf("NULL,NULL,NULL}");
            free(pool.sp[u].cells);
        }
        printf("};\n");
        for (unsigned si = 0; si < NSCENES; si++) {
            if (!has[e][si]) continue;
            const art_t *a = &art[si];
            snprintf(id, sizeof id, "xmas_%s_%s", eng, SCENES[si].name);
            printf("static const uint8_t %s_loop[%u] = {", id, a->steps);
            for (unsigned k = 0; k < a->steps; k++) printf("%s%u", k ? "," : "", a->loop[k]);
            printf("};\nstatic const int16_t %s_at[%u][2] = {", id, a->steps);
            for (unsigned k = 0; k < a->steps; k++) printf("%s{%d,%d}", k ? "," : "", a->at[k][0], a->at[k][1]);
            printf("};\nstatic const ht_pet_overlay_t %s = {xmas_%s_frames,%s_loop,%s_at};\n", id, eng, id, id);
        }
    }
    printf("const pod_xmas_pet_t pod_xmas_pets[%u] = {", (unsigned)NENG);
    for (unsigned e = 0; e < NENG; e++) {
        // A pet without a second working scene plays its first (pod_pet.c scene_of): so does its art.
        printf("%s\n    {\"%s\", {", e ? "," : "", ENGINES[e].engine);
        for (unsigned si = 0; si < NSCENES; si++)
            printf("%s[POD_SCENE_%s] = &xmas_%s_%s", si ? ", " : "", SCENES[si].tag, ENGINES[e].engine, SCENES[has[e][si] ? si : 1].name);
        printf("},\n     {");
        for (unsigned si = 0; si < NSCENES; si++)
            printf("%s[POD_SCENE_%s] = {%d, %d}", si ? ", " : "", SCENES[si].tag, rise[e][has[e][si] ? si : 1], left[e][has[e][si] ? si : 1]);
        printf("}}");
    }
    printf("\n};\nconst unsigned pod_xmas_pet_count = %u;\n", (unsigned)NENG);
    fprintf(stderr, "pets_xmas.c: %u sprites, %zu bytes of cells\n", total_sprites, total_bytes);
    return 0;
}
