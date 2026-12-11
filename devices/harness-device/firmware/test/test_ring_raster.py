"""ring_raster (terminal.c), the ring arc's rasteriser, against the one it replaced (#4940).

The Needs you ring's bounds are the whole glass, so every area the home face repaints under it, a pet frame included,
goes through ring_raster. For every caller's rings (the Needs you ring, the relaxing scenes' shapes, the listening
scenes' waves) and for small, odd, huge and seeded random ones, over the glass, the ring's own box, the panel's 24-row
strips, the glass's edges, clips past them, rects across the box's edges and seeded random rects:
- what it draws over noise is, pixel for pixel, what REFERENCE draws: ring_raster as of ab4328c942, verbatim but for
  its name, the version that took an isqrt for every pixel of its bounds;
- it takes an isqrt only for a pixel the band reaches (coverage above 0), so the Needs you face's pet frame takes none.

The isqrt calls are counted on a copy of terminal.c whose isqrt alone is renamed behind a counting wrapper; that copy
and the reference build as one translation unit, so the ring_raster under test is the file's own text.
"""
from pathlib import Path
import os
import subprocess
import tempfile

here = Path(__file__).resolve().parent
fw = here.parent
native = fw / 'main/ui/habitat'

# ring_raster as of ab4328c942, verbatim but for its name.
REFERENCE = r'''
static void reference_ring_raster(const ht_run_t *r, ht_rect_t clip, uint16_t *out)
{
    ht_rect_t b = r->ink_box;
    int x1 = imax(clip.x, b.x), x2 = imin(clip.x + clip.w, b.x + b.w);
    int y1 = imax(clip.y, b.y), y2 = imin(clip.y + clip.h, b.y + b.h);
    int half = r->ring.w16 / 2, rad = r->ring.r16;
    for (int y = y1; y < y2; y++) {
        uint16_t *row = out + (y - clip.y) * clip.w - clip.x;
        int vy = r->ring.cy16 - (y * 16 + 8);
        for (int x = x1; x < x2; x++) {
            int vx = x * 16 + 8 - r->ring.cx16;
            int d = (int)isqrt((uint32_t)(vx * vx + vy * vy));
            int cov = half - (d > rad ? d - rad : rad - d) + 8;   // 16 inside the band, 0 a pixel out
            if (cov <= 0) continue;
            // Inside the slice when cos(angle from mid) >= cos(half), compared squared and exactly (no truncated
            // distance): (ux, uy) is unit to 1e-5, hence the 1/4096 of slack at the two ends.
            int64_t dot = (int64_t)vx * r->ring.ux + (int64_t)vy * r->ring.uy;
            int64_t lhs = dot * dot, rhs = (int64_t)(vx * vx + vy * vy) * r->ring.cosh * r->ring.cosh;
            bool in = r->ring.cosh >= 0 ? dot >= 0 && lhs + (lhs >> 12) >= rhs : dot >= 0 || lhs <= rhs + (rhs >> 12);
            if (!in) continue;
            if (cov >= 16) row[x] = panel16(r->ring.colour);
            else row[x] = panel16(mix(r->ring.colour, panel16(row[x]), (unsigned)cov, 16));
        }
    }
}
'''

ISQRT = 'static uint32_t isqrt(uint32_t v)\n{'
COUNTED = ('static unsigned long isqrt_calls;\n'
           'static uint32_t isqrt_uncounted(uint32_t v);\n'
           'static uint32_t isqrt(uint32_t v) { isqrt_calls++; return isqrt_uncounted(v); }\n'
           'static uint32_t isqrt_uncounted(uint32_t v)\n{')

code = r'''
#include "terminal_counted.c"
#include "focus.h"
#include "needs_glow.h"
#include "pets.h"
#include <assert.h>
#include <limits.h>
#include <stdlib.h>
''' + REFERENCE + r'''
static uint16_t noise[HT_WIDTH * HT_HEIGHT], got[HT_WIDTH * HT_HEIGHT], want[HT_WIDTH * HT_HEIGHT];
static const ht_rect_t glass = {0, 0, HT_WIDTH, HT_HEIGHT};
static unsigned long compared, pixels, undefined;

static uint32_t seed = 4940;
static uint32_t rnd(void) { seed = seed * 1664525u + 1013904223u; return seed >> 8; }
static int between(int lo, int hi) { return lo + (int)(rnd() % (uint32_t)(hi - lo + 1)); }

// The reference sums vx * vx + vy * vy in int: past INT32_MAX (a pixel some 2896 px from the centre) that is undefined,
// so no case goes there. No caller comes near: their pixels are on the glass, their centres a few hundred px from it.
static bool defined_for(const ht_run_t *r, ht_rect_t clip)
{
    ht_rect_t b = r->ink_box;
    int x1 = imax(clip.x, b.x), x2 = imin(clip.x + clip.w, b.x + b.w);
    int y1 = imax(clip.y, b.y), y2 = imin(clip.y + clip.h, b.y + b.h);
    if (x1 >= x2 || y1 >= y2) return true;
    const int xs[2] = {x1, x2 - 1}, ys[2] = {y1, y2 - 1};
    for (int i = 0; i < 2; i++)
        for (int j = 0; j < 2; j++) {
            int64_t vx = (int64_t)xs[i] * 16 + 8 - r->ring.cx16, vy = r->ring.cy16 - ((int64_t)ys[j] * 16 + 8);
            if (vx * vx + vy * vy > INT32_MAX) return false;
        }
    return true;
}
// The pixels of the clip the band reaches: coverage above 0, as the reference computes it before its slice test.
static unsigned long reached(const ht_run_t *r, ht_rect_t clip)
{
    ht_rect_t b = r->ink_box;
    int x1 = imax(clip.x, b.x), x2 = imin(clip.x + clip.w, b.x + b.w);
    int y1 = imax(clip.y, b.y), y2 = imin(clip.y + clip.h, b.y + b.h);
    int half = r->ring.w16 / 2, rad = r->ring.r16;
    unsigned long n = 0;
    for (int y = y1; y < y2; y++)
        for (int x = x1; x < x2; x++) {
            int64_t vx = x * 16 + 8 - r->ring.cx16, vy = r->ring.cy16 - (y * 16 + 8);
            int d = (int)isqrt_uncounted((uint32_t)(vx * vx + vy * vy));
            n += half - abs(d - rad) + 8 > 0;
        }
    return n;
}
static void describe(const ht_run_t *r, ht_rect_t clip)
{
    fprintf(stderr, "ring cx16=%d cy16=%d r16=%u w16=%u ux=%d uy=%d cosh=%d box={%d,%d,%d,%d} clip={%d,%d,%d,%d}\n",
            r->ring.cx16, r->ring.cy16, r->ring.r16, r->ring.w16, r->ring.ux, r->ring.uy, r->ring.cosh,
            r->ink_box.x, r->ink_box.y, r->ink_box.w, r->ink_box.h, clip.x, clip.y, clip.w, clip.h);
}
// One ring over one clip: the reference's pixels over the same noise, and no isqrt where the band does not reach.
static void compare(const ht_run_t *r, ht_rect_t clip)
{
    assert(clip.w > 0 && clip.h > 0 && clip.w * clip.h <= HT_WIDTH * HT_HEIGHT);
    if (!defined_for(r, clip)) { undefined++; return; }
    size_t n = (size_t)clip.w * clip.h;
    memcpy(want, noise, n * sizeof *noise);
    memcpy(got, noise, n * sizeof *noise);
    reference_ring_raster(r, clip, want);
    isqrt_calls = 0;
    ring_raster(r, clip, got);
    unsigned long calls = isqrt_calls, reach = reached(r, clip);
    for (size_t i = 0; i < n; i++)
        if (got[i] != want[i]) {
            describe(r, clip);
            fprintf(stderr, "pixel (%d, %d): %04x, the reference %04x, under it %04x\n", clip.x + (int)(i % clip.w),
                    clip.y + (int)(i / clip.w), got[i], want[i], noise[i]);
            exit(1);
        }
    if (calls > reach) {
        describe(r, clip);
        fprintf(stderr, "%lu isqrt calls for the %lu pixels the band reaches\n", calls, reach);
        exit(1);
    }
    compared++;
    pixels += n;
}
static void clips(const ht_run_t *r, bool strips)
{
    compare(r, glass);
    ht_rect_t b = r->ink_box;
    int x1 = imax(0, b.x), x2 = imin(HT_WIDTH, b.x + b.w), y1 = imax(0, b.y), y2 = imin(HT_HEIGHT, b.y + b.h);
    if (x1 < x2 && y1 < y2) compare(r, (ht_rect_t){x1, y1, x2 - x1, y2 - y1});
    // The panel's 24-row strips (layout_bench.c's raster, the live flush).
    if (strips)
        for (int y = 0; y < HT_HEIGHT; y += 24) compare(r, (ht_rect_t){0, y, HT_WIDTH, imin(24, HT_HEIGHT - y)});
    // The glass's edges and corners, a pixel, and clips past the edges (the compositor sends none; the rasteriser takes any).
    static const ht_rect_t edges[] = {{0, 0, HT_WIDTH, 1}, {0, HT_HEIGHT - 1, HT_WIDTH, 1}, {0, 0, 1, HT_HEIGHT},
        {HT_WIDTH - 1, 0, 1, HT_HEIGHT}, {0, 0, 24, 24}, {HT_WIDTH - 24, HT_HEIGHT - 24, 24, 24}, {233, 233, 1, 1},
        {-8, -8, 40, 40}, {HT_WIDTH - 30, 200, 40, 30}, {200, -5, 1, 10}, {-3, HT_HEIGHT - 3, HT_WIDTH + 6, 6}};
    for (unsigned i = 0; i < sizeof edges / sizeof *edges; i++) compare(r, edges[i]);
    // Across the box's edges: its corners and the middles of its sides, a few px either way.
    if (b.w > 0 && b.h > 0) {
        const int xs[3] = {b.x, b.x + b.w / 2, b.x + b.w}, ys[3] = {b.y, b.y + b.h / 2, b.y + b.h};
        for (int i = 0; i < 3; i++)
            for (int j = 0; j < 3; j++) compare(r, (ht_rect_t){xs[i] - 3, ys[j] - 3, 7, 7});
    }
    // Seeded rects on the glass, mostly small, some large.
    for (int i = 0; i < 6; i++) {
        int x = between(0, HT_WIDTH - 1), y = between(0, HT_HEIGHT - 1);
        int big = rnd() % 4 == 0 ? HT_WIDTH : 64;
        compare(r, (ht_rect_t){x, y, between(1, imin(big, HT_WIDTH - x)), between(1, imin(big, HT_HEIGHT - y))});
    }
}

// Every drawn ring of a scene, kept once (the same geometry and colour seen again adds nothing); returns how many it had.
enum { RINGS_MAX = 4096 };
static ht_run_t rings[RINGS_MAX];
static int ring_count;
static int keep(const ht_scene_t *s)
{
    int n = 0;
    for (int i = 0; i < s->count; i++) {
        const ht_run_t *r = &s->runs[i];
        if (!r->ring.set || !r->ring.w16) continue;
        n++;
        bool seen = false;
        for (int k = 0; k < ring_count && !seen; k++)
            seen = !memcmp(&rings[k].ring, &r->ring, sizeof r->ring) && rings[k].ink_box.x == r->ink_box.x &&
                   rings[k].ink_box.y == r->ink_box.y && rings[k].ink_box.w == r->ink_box.w && rings[k].ink_box.h == r->ink_box.h;
        if (!seen) { assert(ring_count < RINGS_MAX); rings[ring_count++] = *r; }
    }
    return n;
}

// The Needs you face as layout_bench.c's PETFRAME draws it: the Working face, the pill, the ring at a pulse step.
static void needs_face(ht_scene_t *s, const ht_character_face_t *f, uint8_t step)
{
    ht_scene_clear(s, ht_rgb(0x080c08));
    ht_focus_face(s, f, 0, ht_rgb(0xc8a9f0), NULL);
    ht_rect_t box;
    assert(ht_needs_pill(s, 2, &box) && ht_needs_ring(s, step));
}
/*
 * The review's measure (#4940): the pet's next frame under the solid ring. Its damage is the pet's, in the middle of
 * the glass, far inside the band at its edge: the ring draws nothing there, and takes no isqrt to find that out.
 */
static void pet_frame(void)
{
    static ht_scene_t a, b;
    ht_character_face_t f = {.recipient = "Deploy latest firmware", .status = "Inbox 2 / Working", .engine = "claude",
        .activity = "Coalescing", .clock_ms = 1001, .footer_action = true, .mood = HT_CHARACTER_WORKING,
        .foreground = 0xffff};
    needs_face(&a, &f, 0);
    uint32_t next = ht_focus_pet_next_ms(&f, NULL);
    assert(next);
    f.clock_ms = next;
    needs_face(&b, &f, 0);
    const ht_run_t *ring = &b.runs[b.count - 1];
    assert(ring->ring.set && ring->ring.r16 == 3672 && !memcmp(ring, &a.runs[a.count - 1], sizeof *ring));
    ht_damage_t d;
    ht_damage(&a, &b, &d);
    assert(d.count > 0);
    unsigned long calls = 0;
    for (int i = 0; i < d.count; i++) {
        isqrt_calls = 0;
        ring_raster(ring, d.rect[i], got);
        calls += isqrt_calls;
    }
    printf("pet frame under the Needs you ring: %d rects, %lu px, %lu isqrt calls in the ring\n", d.count,
           (unsigned long)d.pixels, calls);
    assert(calls == 0);
    for (int i = 0; i < d.count; i++) compare(ring, d.rect[i]);
    // A rect of a pet frame's size anywhere well inside the ring (within 217 px of the centre; the band reaches in to
    // 225.6) takes none either.
    for (int i = 0; i < 64; i++) {
        int w = between(40, 146), h = between(40, 146);
        ht_rect_t r = {(int16_t)between(80, 386 - w), (int16_t)between(80, 386 - h), (int16_t)w, (int16_t)h};
        isqrt_calls = 0;
        ring_raster(ring, r, got);
        assert(isqrt_calls == 0);
    }
    puts("pet frame: no isqrt in the Needs you ring PASS");
}

// The bounds hold only if isqrt is the floor of the square root: exact at every square and one below it.
static void floor_root(void)
{
    for (uint32_t n = 1; n <= 0xFFFF; n++) assert(isqrt_uncounted(n * n) == n && isqrt_uncounted(n * n - 1) == n - 1);
    assert(isqrt_uncounted(0) == 0 && isqrt_uncounted(UINT32_MAX) == 0xFFFF);
    puts("isqrt: the floor of the square root at every square PASS");
}

// The callers: the Needs you ring (needs_glow.c), the relaxing scenes' shapes and the listening scenes' waves (focus.c).
static void callers(void)
{
    ht_scene_t s;
    for (uint8_t k = 0; k < 4; k++) {
        ht_scene_clear(&s, 0);
        assert(ht_needs_ring(&s, k));
        int drawn = keep(&s);
        assert(drawn == 1);
    }
    for (int i = 0; i < ring_count; i++) clips(&rings[i], true);
    int from = ring_count, shapes = 0, waves = 0;
    for (unsigned p = 0; p < ht_pet_count; p++) {
        const ht_pet_scene_t *rs = ht_pets[p].relaxing_scene;
        if (!rs || !rs->shapes) continue;
        int drawn = 0;
        for (unsigned step = 0; step < rs->steps; step++) {
            ht_character_face_t f = {.recipient = "Payments refactor", .engine = ht_pets[p].engine, .activity = "",
                .status = "", .mood = HT_CHARACTER_IDLE, .foreground = 0xffff, .clock_ms = 5000 + step * rs->step_ms};
            ht_scene_clear(&s, 0);
            ht_focus_face(&s, &f, 0, 0xffff, "");
            drawn += keep(&s);
        }
        assert(drawn > 0);
        shapes++;
    }
    for (unsigned p = 0; p < ht_pet_count; p++) {
        const ht_pet_scene_t *ls = ht_pets[p].listening_scene;
        if (!ls || !ls->waves) continue;
        int drawn = 0;
        // The level scales only the colour (and hides the dimmest); the radius follows the clock.
        for (unsigned level = 1; level < HT_PET_SCENE_LEVELS; level += 3)
            for (uint32_t t = 0; t < ls->waves->period_ms; t += 40) {
                ht_character_face_t f = {.recipient = "Payments refactor", .engine = ht_pets[p].engine, .activity = "",
                    .status = "", .mood = HT_CHARACTER_LISTENING, .voice = true, .foreground = 0xffff, .clock_ms = 7 + t,
                    .pose = {.level = (uint8_t)level}};
                ht_scene_clear(&s, 0);
                ht_focus_face(&s, &f, 0, 0xffff, NULL);
                drawn += keep(&s);
            }
        assert(drawn > 0);
        waves++;
    }
    // Claude's, Muse's and Fo's relaxing shapes, and their listening waves.
    assert(shapes == 3 && waves == 3);
    for (int i = from; i < ring_count; i++) clips(&rings[i], false);
    printf("callers: %d rings (%d Needs you, %d shapes and waves)\n", ring_count, from, ring_count - from);
    puts("callers: every ring pixel for pixel as the reference draws it PASS");
}

typedef struct { int cx16, cy16, r16, w16, mid, half; } geo_t;
static const geo_t SHAPES[] = {
    // Small: a dot, bands under a pixel, radii under a pixel, every half-angle path (0, under 90, 90, over 90, 180).
    {233 * 16, 233 * 16, 0, 1, 0, 180},
    {233 * 16 + 8, 233 * 16 + 8, 0, 16, 0, 180},
    {233 * 16 + 7, 233 * 16 + 9, 1, 1, 0, 180},
    {100 * 16 + 3, 50 * 16 + 11, 7, 15, 45, 90},
    {10 * 16, 400 * 16, 15, 33, 270, 30},
    {233 * 16, 233 * 16, 16, 17, 90, 0},
    {233 * 16 + 1, 233 * 16 + 15, 17, 2, 135, 1},
    {50 * 16 + 5, 60 * 16 + 9, 40, 80, -90, 120},
    {233 * 16, 233 * 16, 100, 0, 0, 180},   // no band: nothing drawn, no bounds
    // Odd: odd radii and widths, fractional centres, angles past a turn and below 0, half-angles past 180.
    {233 * 16 + 5, 233 * 16 - 3, 1001, 113, 17, 179},
    {77 * 16 + 13, 301 * 16 + 1, 523, 7, -33, 91},
    {333 * 16 + 9, 133 * 16 + 7, 3333, 3, 721, 89},
    {233 * 16 + 11, 233 * 16 + 13, 2047, 4095, -721, 180},
    {120 * 16 + 1, 340 * 16 + 15, 777, 333, 1000, 45},
    {233 * 16 + 3, 233 * 16 + 3, 1500, 101, 30, 250},
    // The Needs you ring's place with other widths: the band at the glass's own edge.
    {233 * 16, 233 * 16, 3672, 1, 0, 180},
    {233 * 16, 233 * 16, 3672, 111, 0, 180},
    {233 * 16, 233 * 16, 3727, 2047, 0, 180},
    // Huge: ht_ring_arc's largest radius and centres, and bands whose outer square passes 32 bits (65542^2).
    {0x7FFF, 233 * 16, 0x7FFF, 48, 180, 20},
    {-0x7FFF, 233 * 16, 0x7FFF, 2047, 0, 30},
    {233 * 16, 0x7FFF, 0x7FFF - 233 * 16 - 40 * 16, 999, 90, 60},
    {233 * 16, 233 * 16, 0x7FFF, 0xFFFF, 0, 180},
    {233 * 16, 233 * 16, 0x7FFF, 0xFFFE, 77, 100},
    {233 * 16, 233 * 16, 0x7FFF, 2 * (0x7FFF - 3000), 0, 180},
    {0x7FFF, 0x7FFF, 0x7FFF, 0xFFFF, 225, 180},
    {233 * 16, 233 * 16, 0x7FFF, 32, 0, 180},
};
static void make(ht_scene_t *s, int cx16, int cy16, int r16, int w16, int mid, int half)
{
    ht_scene_clear(s, 0);
    assert(ht_ring_arc(s, cx16, cy16, r16, w16, mid, half, (uint16_t)rnd()) && s->count == 1);
}
static void geometries(void)
{
    ht_scene_t s;
    for (unsigned i = 0; i < sizeof SHAPES / sizeof *SHAPES; i++) {
        const geo_t *g = &SHAPES[i];
        make(&s, g->cx16, g->cy16, g->r16, g->w16, g->mid, g->half);
        clips(&s.runs[0], true);
    }
    puts("small, odd and huge rings pixel for pixel as the reference draws them PASS");
    for (int i = 0; i < 400; i++) {
        bool near = rnd() % 10 < 7;
        int cx16 = near ? between(-50 * 16, 516 * 16) : between(-0x7FFF, 0x7FFF);
        int cy16 = near ? between(-50 * 16, 516 * 16) : between(-0x7FFF, 0x7FFF);
        int rk = (int)(rnd() % 10), wk = (int)(rnd() % 10);
        int r16 = rk < 3 ? between(0, 63) : rk < 7 ? between(64, 4000) : between(4001, 0x7FFF);
        int w16 = wk < 3 ? between(1, 64) : wk < 7 ? between(65, 2000) : wk < 9 ? between(2001, 0xFFFF)
                : imin(0xFFFF, between(2 * r16, 2 * r16 + 64));   // a disc
        make(&s, cx16, cy16, r16, w16, between(-720, 720), between(0, 200));
        clips(&s.runs[0], false);
    }
    puts("400 seeded random rings pixel for pixel as the reference draws them PASS");
}

int main(void)
{
    for (int i = 0; i < HT_WIDTH * HT_HEIGHT; i++) noise[i] = (uint16_t)rnd();
    pet_frame();
    floor_root();
    callers();
    geometries();
    // Few cases fall where the reference is undefined (centres past the glass's corners).
    printf("%lu clips, %lu px compared; %lu outside the reference's defined range\n", compared, pixels, undefined);
    assert(undefined * 20 < compared);
}
'''

sources = ['focus.c', 'focus_faces.c', 'focus_marks.c', 'lvgl_fonts.c', 'lvgl_icons.c', 'pets.c', 'pets_xmas.c', 'character_motion.c',
           'character_layout.c', 'fonts.c', 'needs_glow.c', 'needs_bubble.c', '../../pet_store.c', '../../elapsed.c', '../../dial_clock.c']
terminal = (native / 'terminal.c').read_text()
assert terminal.count(ISQRT) == 1, 'terminal.c: one isqrt(uint32_t v) definition to count'
with tempfile.TemporaryDirectory(prefix='harness-ring-raster-') as directory:
    out = Path(directory)
    (out / 'terminal_counted.c').write_text(terminal.replace(ISQRT, COUNTED))
    (out / 'test.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-D_DEFAULT_SOURCE', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
        '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'), '-I', str(native),
        str(out / 'test.c'), *(str(native / f) for f in sources), '-o', str(out / 'test'), '-lm'], check=True)
    subprocess.run([str(out / 'test')], check=True)

# The host suite runs this test.
assert 'test_ring_raster.py"' in (here / 'run.sh').read_text(), 'run.sh must run test_ring_raster.py'
