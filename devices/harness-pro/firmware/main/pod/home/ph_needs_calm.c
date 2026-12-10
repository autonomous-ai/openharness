// The Needs mode's empty screen (spec "Nothing waits", mockup v7's `empty`): StandBy, Ripple or Orbit, the one nav->calm names. B8 picks it
// with pod_model_calm_pick each time the screen begins and keeps it while it shows (D3). Pure black (D1); the Pro draws no alpha, so every
// fade is a colour mixed over black first. No hits. ph.h has the pixels; v7 the timing.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_clock.h"
#include "pod/pod_draw.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
enum {
    BG = PH_AGENT_BG, INK = 0xFFFFFF, GREY = PH_NEEDS_GREY, LIGHT = 0xD1D1D6, SURF2 = PH_NEEDS_SURF2, SURF = PH_NEEDS_SURF,
    CX = POD_W / 2,
    LINE_CY = 586,   // "All clear", and the hint in its place: v7's 60 px box at y 556
    // StandBy. The digits are Inter's cap height (0.727 em, 167 px at 230), centred in v7's slot y 140..400. Inter's colon sits on the
    // x-height, low beside the digits: v7 lifts it 14 px at 250 px, 13 at 230.
    SB_MID = 270, SB_DIGITS = 167, SB_COLON_UP = 13, SB_COLON_MS = 2000, SB_COLON_LOW = 25, SB_DATE_CY = 442, SB_WORK_CY = 516,
    // Ripple
    RP_CY = 320, RP_D = 460, RP_BAND = 3, RP_MS = 4800, RP_STAGGER = 1600, RP_PEAK_PCT = 15, RP_INK = 90, CORE_D = 140, CHECK_D = 70,
    // Orbit: the count's baseline puts v7's 96 px digit (line-height 100) and "working" in its 400 x 120 box at y 220, as flex centres them.
    OR_CY = 300, OR_D1 = 400, OR_D2 = 260, OR_BAND = 2, OR_MS = 24000, OR_NUM_BASE = 296, OR_LABEL_CY = 330,
};

static int tri(uint32_t t, uint32_t period)   // 0..100..0
{
    uint32_t p = t % period, half = period / 2;
    return (int)((p < half ? p : period - p) * 100 / half);
}

static void centred(ht_scene_t *s, int cy, const ht_pro_font_t *f, unsigned rgb, const char *t)
{
    const int w = ht_pro_width(f, t);
    ph_text(s, CX - w / 2, cy, w + 2, f, rgb, t);
}

// A run whose baseline sits at `base` (the cell's baseline is 1/1.375 of its height down).
static int on_baseline(ht_scene_t *s, int x, int base, const ht_pro_font_t *f, unsigned rgb, const char *t)
{
    const int w = ht_pro_width(f, t);
    ht_pro_text(s, x, base - f->height * 8 / 11, w + 2, f, C(rgb), t);
    return w;
}

// The line where "All clear" or "N working" would be while the link is down: the hint, or nothing.
static void hint(ht_scene_t *s, const pod_model_t *m, int cy)
{
    const char *line = ph_link_hint_line(m->hint);
    if (line) centred(s, cy, &ph_rg_28, PH_MUTED, line);
}

// A full ring `d` px across (its outer edge), a band px wide, centred on (CX, cy).
static void ring(ht_scene_t *s, int cy, int d, int band, unsigned rgb)
{
    pod_arc(s, CX * 16, cy * 16, d * 8 - band * 8, band * 16, 90, 180, C(rgb));
}

void ph_check(ht_scene_t *s, int cx, int cy, int size, unsigned rgb)
{
    const uint16_t ink = C(rgb);
    // The path's points in 16ths of a px, from tenths of the box's 24 units.
    const int x0 = cx * 16 - size * 8, y0 = cy * 16 - size * 8;
#define U(t) ((t) * size * 16 / 240)
    const int ax = x0 + U(50), ay = y0 + U(125), bx = x0 + U(95), by = y0 + U(170), qx = x0 + U(190), qy = y0 + U(75);
#undef U
    // Both strokes run at 45 degrees, so half the 2.8-unit stroke is 1.4 / sqrt 2 = 0.99 units along each axis.
    const int o = size * 16 * 99 / 2400;
    // A -> B runs down and right: its sides lie (+o, -o) and (-o, +o) off it. Two triangles share the diagonal, marked inner.
    pod_tri_inner(s, ax + o, ay - o, bx + o, by - o, bx - o, by + o, ink, 1u << 2);
    pod_tri_inner(s, ax + o, ay - o, bx - o, by + o, ax - o, ay + o, ink, 1u << 0);
    // B -> C runs up and right: its sides lie (+o, +o) and (-o, -o) off it.
    pod_tri_inner(s, bx - o, by - o, qx - o, qy - o, qx + o, qy + o, ink, 1u << 2);
    pod_tri_inner(s, bx - o, by - o, qx + o, qy + o, bx + o, by + o, ink, 1u << 0);
    // The round caps and join: a dot the stroke's width across on each point.
    const int d = size * 28 / 240;
    const int pts[3][2] = {{ax, ay}, {bx, by}, {qx, qy}};
    for (int i = 0; i < 3; i++) ht_pro_rect_aa(s, (pts[i][0] - d * 8 + 8) >> 4, (pts[i][1] - d * 8 + 8) >> 4, d, d, d / 2, ink);
}

static void standby(ht_scene_t *s, const pod_model_t *m, uint32_t now_ms)
{
    pod_local_t t;
    if (pod_clock_local(&m->wall, now_ms, &t)) {   // pod_model_calm_pick offers StandBy only once the wall is set (D8)
        char hhmm[6], date[16];
        pod_clock_hhmm(&t, m->wall.h24, hhmm);
        pod_clock_date(&t, date, sizeof date);
        char *mm = strchr(hhmm, ':');
        *mm++ = 0;
        // Hours, the colon and minutes are three runs, so the breathing colon is the only one whose colour changes.
        const ht_pro_font_t *f = &ph_num_230;
        const int base = SB_MID + SB_DIGITS / 2;
        int x = CX - (ht_pro_width(f, hhmm) + ht_pro_width(f, ":") + ht_pro_width(f, mm)) / 2;
        x += on_baseline(s, x, base, f, INK, hhmm);
        x += on_baseline(s, x, base - SB_COLON_UP, f, ph_mix(INK, BG, 100 - (100 - SB_COLON_LOW) * (unsigned)tri(now_ms, SB_COLON_MS) / 100), ":");
        on_baseline(s, x, base, f, INK, mm);
        centred(s, SB_DATE_CY, &ph_sb_30, GREY, date);
    }
    if (!m->linked) { hint(s, m, SB_WORK_CY); return; }   // D23: the count may be untrue while the link is down
    const int n = pod_home_working(m);
    if (!n) return;   // D24: nobody working shows nothing there; a moving equaliser would suggest work that is not there
    char line[24];
    snprintf(line, sizeof line, "%d working", n);
    const int tw = ht_pro_width(&ph_rg_28, line), x = CX - (PH_EQ_W + PH_EQ_GAP + tw) / 2;
    ph_working_mark(s, x, SB_WORK_CY + PH_EQ_H / 2, PH_ROOM_GREEN, now_ms);
    ph_text(s, x + PH_EQ_W + PH_EQ_GAP, SB_WORK_CY, tw + 2, &ph_rg_28, LIGHT, line);
}

static void ripple(ht_scene_t *s, const pod_model_t *m, uint32_t now_ms)
{
    const uint32_t peak = RP_MS * RP_PEAK_PCT / 100;
    for (uint32_t k = 0; k < 3; k++) {
        const uint32_t p = (now_ms % RP_MS + RP_MS - k * RP_STAGGER) % RP_MS, left = RP_MS - p;   // ms into ring k's cycle, and to its end
        const unsigned ink = p < peak ? RP_INK * p / peak : RP_INK * left / (RP_MS - peak);
        if (!ink) continue;
        // 0.3 -> 1.0 of the size, eased out: 1 - (1 - p)^2 of the way.
        const int d = RP_D * 30 / 100 + (int)((uint64_t)RP_D * 70 * ((uint64_t)RP_MS * RP_MS - (uint64_t)left * left) / (100ull * RP_MS * RP_MS));
        ring(s, RP_CY, d, RP_BAND, ph_mix(GREY, BG, ink));
    }
    const int core = CORE_D * (94 + 10 * tri(now_ms, RP_MS) / 100) / 100;   // 0.94 -> 1.04 -> 0.94
    ht_pro_rect_aa(s, CX - core / 2, RP_CY - core / 2, core, core, core / 2, C(SURF2));
    if (!m->linked) { hint(s, m, LINE_CY); return; }   // D26: the check says "All clear" in a picture, which may be untrue
    ph_check(s, CX, RP_CY, CHECK_D, LIGHT);
    centred(s, LINE_CY, &ph_sb_48, INK, "All clear");
}

// sin of tenths of a degree in thousandths (Bhaskara I's rational form, within 0.0017: a third of a px on Orbit's 199 px radius); no
// floats. Tenths, as whole degrees would move the dots only every 67 ms (24 s / 360), coarser than the 33 ms frame (#5086).
static int sin_milli(int deg10)
{
    deg10 = (deg10 % 3600 + 3600) % 3600;
    const int d = deg10 % 1800, p = d * (1800 - d), v = (int)(4000LL * p / (4050000 - p));
    return deg10 < 1800 ? v : -v;
}

static void orbit(ht_scene_t *s, const pod_model_t *m, uint32_t now_ms)
{
    ring(s, OR_CY, OR_D1, OR_BAND, SURF2);
    ring(s, OR_CY, OR_D2, OR_BAND, SURF);
    if (!m->linked) { hint(s, m, LINE_CY); return; }   // D23: the dots and the count may be untrue while the link is down
    static const uint8_t size[4] = {22, 18, 20, 16};
    const int n = pod_home_working(m), turn = (int)(now_ms % OR_MS * 3600 / OR_MS), r = OR_D1 / 2 - OR_BAND / 2;
    for (int i = 0, k = 0; i < m->agent_count && k < n; i++) {
        const pod_agent_t *a = &m->agents[i];
        if (pod_model_eff(m, a) != POD_WORKING) continue;
        const int deg10 = turn + 10 * (360 * k / n), z = size[k % 4];   // clockwise from 12 o'clock
        const int x = CX + r * sin_milli(deg10) / 1000, y = OR_CY - r * sin_milli(deg10 + 900) / 1000;
        unsigned c1, c2;
        ph_engine_tint(a->engine, &c1, &c2);
        ht_pro_rect_aa(s, x - z / 2, y - z / 2, z, z, z / 2, C(c1));
        k++;
    }
    if (n) {   // D28, as D24: nobody working shows no count
        char count[8];
        snprintf(count, sizeof count, "%d", n);
        on_baseline(s, CX - ht_pro_width(&ph_num_96, count) / 2, OR_NUM_BASE, &ph_num_96, INK, count);
        centred(s, OR_LABEL_CY, &ph_sb_26, GREY, "working");
    }
    centred(s, LINE_CY, &ph_sb_48, INK, "All clear");
}

void ph_needs_calm(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    ht_scene_t *s = f->scene;
    s->background = C(BG);
    if (nav->calm == POD_CALM_STANDBY) standby(s, m, now_ms);
    else if (nav->calm == POD_CALM_ORBIT) orbit(s, m, now_ms);
    else ripple(s, m, now_ms);
}

uint32_t ph_needs_calm_next_ms(const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    const bool still = nav->calm == POD_CALM_ORBIT && (!m->linked || pod_home_working(m) == 0);
    // Moving: every 33 ms frame (#5086: drawn from the clock alone, at most ~10 ms a frame on the device). Still: a feed (the link, a
    // turn) redraws it (Notices' edge).
    return still ? 60000 : POD_PET_STEP_MS - now_ms % POD_PET_STEP_MS;
}
