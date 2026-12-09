"""The Needs you pill's bubble: a generated ht_icon_t (scripts/gen_needs_bubble.py) that draws over the pill's orange.

Checked against the compiled icon, not the generator: CI's firmware contracts run with no Pillow, so this file imports
none. test/run.sh runs the generator's --check, so a stale needs_bubble.c cannot pass there.
"""
from pathlib import Path
import hashlib
import os
import subprocess
import tempfile

here = Path(__file__).resolve().parent
native = here.parent / 'main/ui/habitat'

code = r'''
#include "needs_bubble.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
static const ht_icon_t *b = &ht_icon_needs_bubble;
static unsigned alpha(int x, int y) { return b->a[y * b->w + x]; }
static uint16_t colour(int x, int y) { return b->px[y * b->w + x]; }
static uint16_t panel16(uint16_t v) { return (uint16_t)((v << 8) | (v >> 8)); }
static uint16_t with[HT_WIDTH * HT_HEIGHT], without[HT_WIDTH * HT_HEIGHT];
int main(void) {
    assert(b->w == 28 && b->h == 28);
    // The body's rounded corners and the empty corner beside the tail.
    assert(alpha(0, 0) == 0 && alpha(27, 0) == 0 && alpha(27, 27) == 0);
    // Inside the body, left of the "?": the dark ink, opaque.
    assert(alpha(3, 10) == 255);
    assert(colour(3, 10) == panel16(ht_rgb(0x1b1206)));
    // The "?"'s stem (Inter Bold's hook leaves (13, 8) in its counter; the stem passes (13, 10)): opaque orange.
    assert(alpha(13, 10) == 255);
    assert((panel16(colour(13, 10)) >> 11) >= 28);
    // The tail's tip, down-left at a quarter of the body's width.
    for (int x = 0; x < 28; x++)
        if (alpha(x, 26)) assert(x >= 5 && x <= 9);
    int tip = 0;
    for (int x = 0; x < 28; x++) tip += alpha(x, 26) > 0;
    assert(tip > 0);
    // Over the pill's orange: outside the shape nothing changes, inside it is the icon's own colour (no seam).
    enum { X = 40, Y = 30 };
    ht_scene_t s;
    ht_scene_clear(&s, 0);
    assert(ht_box(&s, 10, 10, 100, 60, 30, ht_rgb(0xff9f1c), ht_rgb(0xff9f1c)));
    ht_raster(&s, (ht_rect_t){0, 0, HT_WIDTH, HT_HEIGHT}, without);
    assert(ht_icon(&s, X, Y, b));
    ht_raster(&s, (ht_rect_t){0, 0, HT_WIDTH, HT_HEIGHT}, with);
    int outside = 0, inside = 0;
    for (int y = 0; y < HT_HEIGHT; y++)
        for (int x = 0; x < HT_WIDTH; x++) {
            int i = y * HT_WIDTH + x, in = x >= X && x < X + 28 && y >= Y && y < Y + 28;
            unsigned a = in ? alpha(x - X, y - Y) : 0;
            if (!a) { assert(with[i] == without[i]); outside++; }
            else if (a == 255) { assert(with[i] == colour(x - X, y - Y)); inside++; }
        }
    assert(outside > 0 && inside > 0);
    puts("needs bubble PASS");
}
'''
sources = ['needs_bubble.c', 'terminal.c', 'fonts.c']
with tempfile.TemporaryDirectory(prefix='harness-needs-bubble-') as directory:
    out = Path(directory)
    (out / 'test.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-D_POSIX_C_SOURCE=200809L', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
        '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'),
        '-I', str(native), str(out / 'test.c'), *(str(native / f) for f in sources),
        '-o', str(out / 'test'), '-lm'], check=True)
    subprocess.run([str(out / 'test')], check=True)

assert 'gen_needs_bubble.py" --check' in (here / 'run.sh').read_text(), 'run.sh must check the bubble is not stale'

# The "?"'s font is the Pro's Inter 4.1 Bold, the file the round's count face pins (gen_focus_faces.py COUNT_SHA256).
FONT_SHA256 = '288316099b1e0a47a4716d159098005eef7c0066921f34e3200393dbdb01947f'
font = here.parents[2] / 'harness-pro/firmware/fonts/Inter-Bold.ttf'
assert hashlib.sha256(font.read_bytes()).hexdigest() == FONT_SHA256, f'{font}: not Inter 4.1 Bold'
generator = (here.parent / 'scripts/gen_needs_bubble.py').read_text()
assert f"FONT_SHA256 = '{FONT_SHA256}'" in generator, 'gen_needs_bubble.py must pin the same font'
