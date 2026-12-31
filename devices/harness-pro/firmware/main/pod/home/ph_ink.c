#include "pod/home/ph.h"
#include "pro_canvas.h"

// The y that centres a face's lowercase band on cy (the cell's baseline sits at 1/1.375 of its height).
static int ty(const ht_pro_font_t *f, int cy) { return cy - f->height * 15 / 32; }
void ph_text(ht_scene_t *s, int x, int cy, int w, const ht_pro_font_t *f, unsigned rgb, const char *t)
{
    ht_pro_text(s, x, ty(f, cy), w, f, ht_rgb(rgb), t);
}

unsigned ph_mix(unsigned a, unsigned b, unsigned pct)
{
    unsigned r = 0;
    for (int sh = 0; sh <= 16; sh += 8) r |= ((((a >> sh) & 0xff) * pct + ((b >> sh) & 0xff) * (100 - pct)) / 100) << sh;
    return r;
}
