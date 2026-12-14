// The Pets tokens' shared ink (#5320): text centred on a line, a colour mixed over another, the working equaliser, an
// engine's colours, a tab's main engine and a 45-degree stroke. Their own file, so a screen drawn outside Pets (pod_calm.c, on the Pro and the Harness Max) links
// them without Pets' screens.
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)

// The y that centres a face's lowercase band on cy (the cell's baseline sits at 1/1.375 of its height).
static int ty(const ht_pro_font_t *f, int cy) { return cy - f->height * 15 / 32; }
void ph_text(ht_scene_t *s, int x, int cy, int w, const ht_pro_font_t *f, unsigned rgb, const char *t)
{
    ht_pro_text(s, x, ty(f, cy), w, f, C(rgb), t);
}

unsigned ph_mix(unsigned a, unsigned b, unsigned pct)
{
    unsigned r = 0;
    for (int sh = 0; sh <= 16; sh += 8) r |= ((((a >> sh) & 0xff) * pct + ((b >> sh) & 0xff) * (100 - pct)) / 100) << sh;
    return r;
}

static int tri(uint32_t t, uint32_t period)   // 0..100
{
    uint32_t p = t % period, half = period / 2;
    return (int)((p < half ? p : period - p) * 100 / half);
}

// Four bars, 5 px wide with 4 px between them, 30..100 % of PH_EQ_H, anchored at the bottom.
void ph_working_mark(ht_scene_t *s, int x, int bottom, unsigned rgb, uint32_t now_ms)
{
    static const int phase[4] = {0, -300, -600, -150};
    for (int i = 0; i < 4; i++) {
        int h = PH_EQ_H * (30 + 70 * tri((uint32_t)((int)(now_ms % 1000u) + phase[i] + 1000), 1000) / 100) / 100;
        ht_pro_rect(s, x + i * 9, bottom - h, 5, h, 2, C(rgb));
    }
}

// An engine's card colours.
void ph_engine_tint(const char *best, unsigned *c1, unsigned *c2)
{
    if (best && !strcmp(best, "codex")) { *c1 = PH_TINT_CODEX1; *c2 = PH_TINT_CODEX2; }
    else if (best && !strcmp(best, "claude")) { *c1 = PH_TINT_CLAUDE1; *c2 = PH_TINT_CLAUDE2; }
    else if (best && !strcmp(best, "muse")) { *c1 = PH_TINT_MUSE1; *c2 = PH_TINT_MUSE2; }
    else if (best && !strcmp(best, "kilo")) { *c1 = PH_TINT_KILO1; *c2 = PH_TINT_KILO2; }
    else { *c1 = PH_TINT_OTHER1; *c2 = PH_TINT_OTHER2; }
}

const char *ph_tab_engine(const pod_model_t *m, const pod_tab_t *tab)
{
    const char *best = NULL;
    int best_n = 0;
    for (int k = 0; k < tab->count && k < POD_PANES_MAX; k++) {
        if (tab->agent[k] < 0 || tab->agent[k] >= m->agent_count) continue;
        const char *e = m->agents[tab->agent[k]].engine;
        int n = 0;
        for (int j = 0; j < tab->count && j < POD_PANES_MAX; j++)
            if (tab->agent[j] >= 0 && tab->agent[j] < m->agent_count && !strcmp(m->agents[tab->agent[j]].engine, e)) n++;
        if (n > best_n) { best_n = n; best = e; }
    }
    return best;
}

// A stroke at 45 degrees from (x0, y0) to (x1, y1), in 16ths of a px, o 16ths to each side along each axis: two triangles sharing an
// inner diagonal (ph_check's way).
void ph_stroke45(ht_scene_t *s, int x0, int y0, int x1, int y1, int o, uint16_t ink)
{
    const int nx = (y1 > y0 ? 1 : -1) * o, ny = (x1 > x0 ? -1 : 1) * o;
    pod_tri_inner(s, x0 + nx, y0 + ny, x1 + nx, y1 + ny, x1 - nx, y1 - ny, ink, 1u << 2);
    pod_tri_inner(s, x0 + nx, y0 + ny, x1 - nx, y1 - ny, x0 - nx, y0 - ny, ink, 1u << 0);
}
