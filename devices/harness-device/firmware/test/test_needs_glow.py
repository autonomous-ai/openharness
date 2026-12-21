"""The Needs you pill and ring (needs_glow.c): their runs and pixels, the pulse budget and the id memory, all pure.

With HABITAT_PREVIEW_DIR set, the test also writes host previews there (.ppm, for the PR body, not goldens): the pill at
counts 1, 2 and 12 over the solid ring, and the ring at its 4 pulse steps.
"""
from pathlib import Path
import os
import subprocess
import tempfile

here = Path(__file__).resolve().parent
fw = here.parent
native = fw / 'main/ui/habitat'

code = r'''
#include "needs_glow.h"
#include "focus_faces.h"
#include "needs_bubble.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint16_t panel16(uint16_t v) { return (uint16_t)((v << 8) | (v >> 8)); }
static uint16_t px[HT_WIDTH * HT_HEIGHT], ref[HT_WIDTH * HT_HEIGHT];
static const ht_rect_t glass = {0, 0, HT_WIDTH, HT_HEIGHT};

// The pill alone, its count's ink found as what the count run adds over the box and the bubble.
typedef struct { int top, bottom, right; } ink_t;
static ink_t count_ink(unsigned count, ht_rect_t *b)
{
    ht_scene_t s;
    ht_scene_clear(&s, 0);
    assert(ht_needs_pill(&s, count, b));
    assert(s.count == 3);
    ht_raster(&s, glass, px);
    s.count = 2;
    ht_raster(&s, glass, ref);
    ink_t ink = {HT_HEIGHT, -1, -1};
    for (int y = 0; y < HT_HEIGHT; y++)
        for (int x = 0; x < HT_WIDTH; x++)
            if (px[y * HT_WIDTH + x] != ref[y * HT_WIDTH + x]) {
                if (y < ink.top) ink.top = y;
                if (y > ink.bottom) ink.bottom = y;
                if (x > ink.right) ink.right = x;
            }
    assert(ink.bottom >= 0);
    return ink;
}
static void pill_rect(ht_rect_t b)
{
    assert(b.y == HT_NEEDS_PILL_Y && b.y == 384 && b.h == HT_NEEDS_PILL_H && b.h == 48);
    assert(b.w % 2 == 0 && 2 * b.x + b.w == 466);
}
static int inside_glass(int x, int y) { return (x - 233) * (x - 233) + (y - 233) * (y - 233) <= 233 * 233; }

static void pill_one(void)
{
    ht_scene_t s;
    ht_rect_t b;
    ht_scene_clear(&s, 0);
    assert(ht_needs_pill(&s, 1, &b) && s.count == 3);
    pill_rect(b);
    assert(s.runs[0].box.h == 48 && s.runs[0].x == b.x && s.runs[0].y == 384 && s.runs[0].w == b.w);
    assert(s.runs[0].box.fill == ht_rgb(HT_NEEDS_ORANGE) && s.runs[0].box.radius == 24);
    assert(s.runs[1].sprite.width == 28 && s.runs[1].sprite.pixels == ht_icon_needs_bubble.px);
    assert(s.runs[1].x == b.x + 19 && s.runs[1].y == 395);
    assert(!strcmp(s.runs[2].text, "1") && s.runs[2].font == &ht_lv_inter_bold_30.base && s.runs[2].x == b.x + 59);
    assert(s.runs[2].fg == ht_rgb(HT_NEEDS_INK));
    ht_rect_t again;
    ink_t ink = count_ink(1, &again);
    assert(again.x == b.x && again.w == b.w);
    // The digit's ink sits in the pill, centred on its middle row, 408.
    assert(ink.top >= 396 && ink.bottom <= 420);
    assert(abs((ink.top + ink.bottom) - 2 * 408) <= 2);
    // A full scene takes none of the three runs; room for exactly three takes all of them.
    ht_scene_clear(&s, 0);
    s.count = HT_RUNS - 2;
    assert(!ht_needs_pill(&s, 1, &b) && s.count == HT_RUNS - 2);
    ht_scene_clear(&s, 0);
    s.count = HT_RUNS - 3;
    assert(ht_needs_pill(&s, 1, &b) && s.count == HT_RUNS);
    puts("pill_one PASS");
}

// Review Focus 2: two digits stay even, centred, inside the glass, and their ink inside the padding.
static void pill_wide(void)
{
    const unsigned counts[] = {9, 12, 40};
    for (unsigned i = 0; i < sizeof counts / sizeof *counts; i++) {
        ht_rect_t b;
        ink_t ink = count_ink(counts[i], &b);
        pill_rect(b);
        assert(inside_glass(b.x, 384) && inside_glass(b.x + b.w, 384));
        assert(inside_glass(b.x, 432) && inside_glass(b.x + b.w, 432));
        assert(ink.right < b.x + b.w - 17);
        assert(ink.top >= 396 && ink.bottom <= 420 && abs((ink.top + ink.bottom) - 2 * 408) <= 2);
    }
    puts("pill_wide PASS");
}

static void ring_run(void)
{
    ht_scene_t s;
    ht_scene_clear(&s, 0);
    assert(ht_needs_ring(&s, 0) && s.count == 1);
    const ht_run_t *r = &s.runs[0];
    assert(r->ring.set && r->ring.r16 == 3672 && r->ring.w16 == 112);
    assert(r->ring.cx16 == 233 * 16 && r->ring.cy16 == 233 * 16);
    assert(r->ring.cosh == -16384);
    assert(r->ring.colour == ht_rgb(0xff9f1c));
    puts("ring_run PASS");
}

static void ring_colours(void)
{
    const unsigned want[] = {0xff9f1c, 0x9e6311, 0x402807, 0x9e6311};
    for (uint8_t k = 0; k < 4; k++) {
        assert(ht_needs_ring_colour(k) == ht_rgb(want[k]));
        ht_scene_t s;
        ht_scene_clear(&s, 0);
        assert(ht_needs_ring(&s, k) && s.count == 1 && s.runs[0].ring.colour == ht_rgb(want[k]));
    }
    assert(ht_needs_ring_colour(4) == ht_needs_ring_colour(0));
    puts("ring_colours PASS");
}

// Review Focus 3: one 360 degree run has two hard ends; they meet at 180 with no gap.
static void ring_edge(void)
{
    ht_scene_t s;
    ht_scene_clear(&s, 0);
    assert(ht_needs_ring(&s, 0));
    ht_raster(&s, glass, px);
    const uint16_t full = panel16(ht_rgb(HT_NEEDS_ORANGE));
    int band = 0;
    for (int y = 0; y < HT_HEIGHT; y++)
        for (int x = 0; x < HT_WIDTH; x++) {
            double d = hypot(x + 0.5 - 233, y + 0.5 - 233);
            uint16_t c = px[y * HT_WIDTH + x];
            if (fabs(d - 229.5) <= 2.5) { assert(c == full); band++; }
            // The band's outer edge is at 233, the glass's: a pixel past it is touched less than half, none past
            // 233.5. Its inner edge is at 226: the same, inward, so a ring that bleeds into the face fails.
            if (d >= 233.5 || d <= 225.5) assert(c == 0);
            else if (d > 233 || d < 226) assert((panel16(c) >> 11) <= 16);
        }
    assert(band > 0);
    for (int a = 0; a < 360 * 4; a++) {
        double t = a * M_PI / 720;
        int x = (int)floor(233 + 229.5 * cos(t)), y = (int)floor(233 - 229.5 * sin(t));
        assert(px[y * HT_WIDTH + x] == full);
    }
    puts("ring_edge PASS");
}

static void frame_is(ht_needs_pulse_t *p, uint32_t clock, uint8_t step, uint32_t next)
{
    assert(ht_needs_pulse_frame(p, clock) == step);
    assert(ht_needs_pulse_next_ms(p, clock) == next);
}
static void pulse_budget(void)
{
    enum { R = 1001 };
    ht_needs_pulse_t p;
    // The 30 s at 350 ms steps; the last deadline 250 ms after seen 29750.
    ht_needs_pulse_start(&p);
    assert(p.left == 30000 && p.at == 0);
    for (uint32_t k = 0; k <= 85; k++)
        frame_is(&p, R + 350 * k, (uint8_t)(k & 3), k < 85 ? R + 350 * (k + 1) : R + 30000);
    // Solid after 30 seen seconds.
    frame_is(&p, R + 30000, 0, 0);
    assert(p.left == 0);
    frame_is(&p, R + 30001, 0, 0);
    frame_is(&p, R + 600000, 0, 0);
    assert(p.left == 0);

    // Not seen drains nothing.
    ht_needs_pulse_start(&p);
    frame_is(&p, R, 0, R + 350);
    frame_is(&p, R + 3500, (3500 / 350) & 3, R + 3850);
    assert(p.left == 26500);
    frame_is(&p, 0, 0, 0);
    assert(p.at == 0 && p.left == 26500);
    frame_is(&p, R + 100000, (3500 / 350) & 3, R + 100000 + 350);
    assert(p.left == 26500);
    // A row started while not seen: its whole window from the first seen frame.
    ht_needs_pulse_start(&p);
    frame_is(&p, 0, 0, 0);
    frame_is(&p, 777777, 0, 777777 + 350);
    assert(p.left == 30000);

    // Held time counts, and a hold longer than what is left ends it.
    ht_needs_pulse_start(&p);
    ht_needs_pulse_frame(&p, R);
    ht_needs_pulse_frame(&p, R + 5000);
    assert(p.left == 25000);
    frame_is(&p, R + 5000 + 25001, 0, 0);
    assert(p.left == 0);

    // A clock that runs backwards drains nothing; stop ends the window.
    ht_needs_pulse_start(&p);
    ht_needs_pulse_frame(&p, R);
    frame_is(&p, R - 2, 0, R - 2 + 350);
    assert(p.left == 30000);
    ht_needs_pulse_stop(&p);
    assert(p.left == 0 && p.at == 0);
    frame_is(&p, R, 0, 0);

    // Ended halfway (the Needs you screen opened): solid until a new start.
    ht_needs_pulse_start(&p);
    ht_needs_pulse_frame(&p, R);
    ht_needs_pulse_frame(&p, R + 3500);
    ht_needs_pulse_stop(&p);
    frame_is(&p, R + 10000, 0, 0);
    frame_is(&p, R + 20000, 0, 0);
    assert(p.left == 0);
    ht_needs_pulse_start(&p);
    frame_is(&p, R + 30000, 0, R + 30350);
    assert(p.left == 30000);

    // The face clock wraps: one wrap-safe difference, and a deadline that is never 0.
    const uint32_t before = 0xFFFFFF01u, after = before + 400u;
    assert(after < before);   // the second frame's clock has wrapped: it drains 400, not 2^32 - 400
    ht_needs_pulse_start(&p);
    ht_needs_pulse_frame(&p, before);
    frame_is(&p, after, 1, before + 700u);
    assert(p.left == 29600);
    ht_needs_pulse_start(&p);
    frame_is(&p, 0xFFFFFFFFu - 349u, 0, 1);
    puts("pulse_budget PASS");
}

static ht_needs_t list(const char *ids, int total)
{
    ht_needs_t n;
    memset(&n, 0, sizeof n);
    for (const char *p = ids; *p; p++) {
        n.row[n.count].id[0] = *p;
        n.count++;
    }
    n.total = total;
    return n;
}
static bool upd(ht_needs_known_t *k, const char *ids, int total)
{
    ht_needs_t n = list(ids, total);
    return ht_needs_known_update(k, &n);
}
static void known_ids(void)
{
    ht_needs_known_t k;
    memset(&k, 0, sizeof k);
    assert(upd(&k, "AB", 2));
    assert(!upd(&k, "AB", 2));
    // A fall, and B back with its own id.
    assert(!upd(&k, "A", 1));
    assert(!upd(&k, "AB", 2));
    // A swap with the count unchanged is new.
    assert(upd(&k, "AC", 2));
    // A once row stamped again under its id is known.
    ht_needs_t n = list("AC", 2);
    n.row[0].once = true; n.row[0].stamp = 7; n.row[0].seen = false;
    assert(!ht_needs_known_update(&k, &n));
    // To 0 rows and back.
    assert(!upd(&k, "", 0));
    assert(!upd(&k, "A", 1));
    // The unseen remainder rising past those held.
    memset(&k, 0, sizeof k);
    assert(upd(&k, "abcdefgh", 8));
    assert(!upd(&k, "abcdefgh", 8));
    assert(upd(&k, "abcdefgh", 9));
    assert(k.unseen == 1);
    // A row moving into those held from past them is not new; two new where one fell is.
    memset(&k, 0, sizeof k);
    assert(upd(&k, "abcdefgh", 10));
    assert(!upd(&k, "abcdefgX", 9));
    memset(&k, 0, sizeof k);
    assert(upd(&k, "abcdefgh", 10));
    assert(upd(&k, "abcdefXY", 9));
    // The bound: 40 ids, most recent first.
    memset(&k, 0, sizeof k);
    assert(upd(&k, "A", 1));
    const char *fresh = "0123456789BCDEFGHIJKLMNOPQRSTUVWXYZijklmn";
    for (int i = 0; i < HT_NEEDS_KNOWN; i++) {
        char one[2] = {fresh[i], 0};
        assert(upd(&k, one, 1));
        assert(k.count <= HT_NEEDS_KNOWN);
    }
    assert(HT_NEEDS_KNOWN == 40 && k.count == HT_NEEDS_KNOWN);
    assert(!upd(&k, "1", 1));   // 38 others seen since
    assert(upd(&k, "A", 1));    // 40 others seen since it left
    assert(k.count == HT_NEEDS_KNOWN);
    puts("known_ids PASS");
}

static void preview(const char *dir, const char *name, unsigned count, uint8_t step)
{
    ht_scene_t s;
    ht_rect_t b;
    ht_scene_clear(&s, 0);
    assert(ht_needs_ring(&s, step));
    if (count) assert(ht_needs_pill(&s, count, &b));
    ht_raster(&s, glass, px);
    char path[512];
    snprintf(path, sizeof path, "%s/%s.ppm", dir, name);
    FILE *f = fopen(path, "wb");
    assert(f);
    fprintf(f, "P6\n%d %d\n255\n", HT_WIDTH, HT_HEIGHT);
    for (int i = 0; i < HT_WIDTH * HT_HEIGHT; i++) {
        uint16_t v = panel16(px[i]);
        unsigned char rgb[3] = {(unsigned char)((v >> 11) * 255 / 31), (unsigned char)(((v >> 5) & 63) * 255 / 63),
                                (unsigned char)((v & 31) * 255 / 31)};
        fwrite(rgb, 1, 3, f);
    }
    fclose(f);
    printf("preview %s\n", path);
}

int main(int argc, char **argv)
{
    pill_one();
    pill_wide();
    ring_run();
    ring_colours();
    ring_edge();
    pulse_budget();
    known_ids();
    if (argc > 1) {
        preview(argv[1], "needs-glow-pill-1", 1, 0);
        preview(argv[1], "needs-glow-pill-2", 2, 0);
        preview(argv[1], "needs-glow-pill-12", 12, 0);
        for (uint8_t k = 0; k < 4; k++) {
            char name[32];
            snprintf(name, sizeof name, "needs-glow-ring-%u", k);
            preview(argv[1], name, 2, k);
        }
    }
}
'''
sources = ['needs_glow.c', 'needs_bubble.c', 'focus_faces.c', 'lvgl_fonts.c', 'terminal.c', 'fonts.c']
with tempfile.TemporaryDirectory(prefix='harness-needs-glow-') as directory:
    out = Path(directory)
    (out / 'test.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-D_DEFAULT_SOURCE', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
        '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'),
        '-I', str(native), str(out / 'test.c'), *(str(native / f) for f in sources),
        '-o', str(out / 'test'), '-lm'], check=True)
    previews = os.environ.get('HABITAT_PREVIEW_DIR')
    if previews:
        Path(previews).mkdir(parents=True, exist_ok=True)
    subprocess.run([str(out / 'test'), *([previews] if previews else [])], check=True)

# The firmware builds it, and the host suite runs this test.
assert '"ui/habitat/needs_glow.c"' in (fw / 'main/CMakeLists.txt').read_text(), 'CMakeLists.txt must build needs_glow.c'
assert 'test_needs_glow.py"' in (here / 'run.sh').read_text(), 'run.sh must run test_needs_glow.py'
