// The Needs mode's empty screen (spec "Nothing waits", mockup v7's `empty`): StandBy or Orbit, drawn by the Pro's
// ph_needs_calm at (0, 0) and by the Harness Max at its own place on the wide glass (#5320), the same pixels moved. Pure
// black (D1); the Pro draws no alpha, so every fade is a colour mixed over black first. No hits. ph.h has the pixels;
// v7 the timing.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_calm.h"
#include "pod/pod_clock.h"
#include "pod/pod_draw.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
enum {
    BG = PH_AGENT_BG, INK = 0xFFFFFF, GREY = PH_NEEDS_GREY, LIGHT = 0xD1D1D6, SURF2 = PH_NEEDS_SURF2, SURF = PH_NEEDS_SURF,
    CX = POD_W / 2,
    // StandBy. The digits are Inter's cap height (0.727 em, 167 px at 230), centred in v7's slot y 140..400. Inter's colon sits on the
    // x-height, low beside the digits: v7 lifts it 14 px at 250 px, 13 at 230.
    SB_MID = 270, SB_DIGITS = 167, SB_COLON_UP = 13, SB_COLON_MS = 2000, SB_COLON_LOW = 25, SB_DATE_CY = 442, SB_WORK_CY = 516,
    // Orbit: the count's baseline and "working"'s centre put the pair's ink, from the digits' top (y 300) to the g's foot (y 419), centred
    // on the rings' y 360.
    OR_CY = 360, OR_D1 = 400, OR_D2 = 260, OR_BAND = 2, OR_MS = 24000, OR_NUM_BASE = 370, OR_LABEL_CY = 404, OR_HINT_CY = 640,
    // Claude asleep in Orbit. A 168 px square draws the small pet at exactly 1x (pod_pet's rest zoom): its 145 x 99 frame at (287, 322),
    // its ink centred on y 372 and on column 359, half a px left of the glass's middle (an odd width has a middle column, not an edge).
    PET_SIDE = 168, PET_X = CX - PET_SIDE / 2, PET_Y = 372 - PET_SIDE / 2, BREATH_MS = 4000, BREATH_UP = 2,
    LID_DOWN = 10, LID_H = 4,   // the lid's rows from the eye's top: low in the eye, 2 rows above its foot
    Z_MS = 6000, Z_STAGGER = 2000, Z_X = 430, Z_Y = 290, Z_DX = 34, Z_DY = 64, Z_IN_PCT = 20, Z_INK = 90,
    // The asleep scene steps every 200 ms, not on the 33 ms frame: an asleep frame costs ~0.43 ms on the device (Orbit with dots ~0.2), so
    // 5 steps a second keep it under Orbit's cost a second; a z drifts ~2 px a step, which still reads smooth. The breath switches every
    // 2 s, a whole number of steps, so it stays exact.
    SLEEP_STEP_MS = 200,
};

static int tri(uint32_t t, uint32_t period)   // 0..100..0
{
    uint32_t p = t % period, half = period / 2;
    return (int)((p < half ? p : period - p) * 100 / half);
}

// Where the scene sits: the Pro's pixels moved by (dx, dy).
typedef struct { int dx, dy; } at_t;

static void centred(ht_scene_t *s, at_t o, int cy, const ht_pro_font_t *f, unsigned rgb, const char *t)
{
    const int w = ht_pro_width(f, t);
    ph_text(s, CX + o.dx - w / 2, cy + o.dy, w + 2, f, rgb, t);
}

// A run whose baseline sits at `base` (the cell's baseline is 1/1.375 of its height down).
static int on_baseline(ht_scene_t *s, int x, int base, const ht_pro_font_t *f, unsigned rgb, const char *t)
{
    const int w = ht_pro_width(f, t);
    ht_pro_text(s, x, base - f->height * 8 / 11, w + 2, f, C(rgb), t);
    return w;
}

// The line where "N working" would be while the link is down: the hint, or nothing.
static void hint(ht_scene_t *s, at_t o, const char *line, int cy)
{
    if (line) centred(s, o, cy, &ph_rg_28, PH_MUTED, line);
}

// A full ring `d` px across (its outer edge), a band px wide, centred on (CX, cy).
static void ring(ht_scene_t *s, at_t o, int cy, int d, int band, unsigned rgb)
{
    pod_arc(s, (CX + o.dx) * 16, (cy + o.dy) * 16, d * 8 - band * 8, band * 16, 90, 180, C(rgb));
}

static void standby(ht_scene_t *s, at_t o, const pod_model_t *m, uint32_t now_ms, const char *hint_line)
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
        const int base = SB_MID + SB_DIGITS / 2 + o.dy;
        int x = CX + o.dx - (ht_pro_width(f, hhmm) + ht_pro_width(f, ":") + ht_pro_width(f, mm)) / 2;
        x += on_baseline(s, x, base, f, INK, hhmm);
        x += on_baseline(s, x, base - SB_COLON_UP, f, ph_mix(INK, BG, 100 - (100 - SB_COLON_LOW) * (unsigned)tri(now_ms, SB_COLON_MS) / 100), ":");
        on_baseline(s, x, base, f, INK, mm);
        centred(s, o, SB_DATE_CY, &ph_sb_30, GREY, date);
    }
    if (!m->linked) { hint(s, o, hint_line, SB_WORK_CY); return; }   // D23: the count may be untrue while the link is down
    const int n = pod_home_working(m);
    if (!n) return;   // D24: nobody working shows nothing there; a moving equaliser would suggest work that is not there
    char line[24];
    snprintf(line, sizeof line, "%d working", n);
    const int tw = ht_pro_width(&ph_rg_28, line), x = CX + o.dx - (PH_EQ_W + PH_EQ_GAP + tw) / 2;
    ph_working_mark(s, x, SB_WORK_CY + o.dy + PH_EQ_H / 2, PH_ROOM_GREEN, now_ms);
    ph_text(s, x + PH_EQ_W + PH_EQ_GAP, SB_WORK_CY + o.dy, tw + 2, &ph_rg_28, LIGHT, line);
}

// sin of tenths of a degree in thousandths (Bhaskara I's rational form, within 0.0017: a third of a px on Orbit's 199 px radius); no
// floats. Tenths, as whole degrees would move the dots only every 67 ms (24 s / 360), coarser than the 33 ms frame (#5086).
static int sin_milli(int deg10)
{
    deg10 = (deg10 % 3600 + 3600) % 3600;
    const int d = deg10 % 1800, p = d * (1800 - d), v = (int)(4000LL * p / (4050000 - p));
    return deg10 < 1800 ? v : -v;
}

// The pet's two eyes shut: each covered in the body's colour, then a lid in the eye's own dark across it. The colours are the art's:
// the body beside the eye, the eye's middle.
static void shut_eyes(ht_scene_t *s, const ht_run_t *pet)
{
    const ht_pet_t *p = pod_pet_for("claude");
    const ht_cell_frame_t *fr = &p->cells[p->loops[HT_PET_IDLE][0].frame];
    const int mid = PH_CALM_EYE_ROW + PH_CALM_EYE_H / 2;
    const uint16_t body = pod_palette_rgb(fr->palette[ht_cell_at(fr, PH_CALM_EYE_COL - 1, mid)]);
    const uint16_t dark = pod_palette_rgb(fr->palette[ht_cell_at(fr, PH_CALM_EYE_COL + PH_CALM_EYE_W / 2, mid)]);
    for (int e = 0; e < 2; e++) {
        const int x = pet->x + PH_CALM_EYE_COL + e * PH_CALM_EYE_GAP, y = pet->y + PH_CALM_EYE_ROW;
        ht_pro_rect(s, x, y, PH_CALM_EYE_W, PH_CALM_EYE_H, 0, body);
        ht_pro_rect(s, x - 1, y + LID_DOWN, PH_CALM_EYE_W + 2, LID_H, 0, dark);
    }
}

// Claude asleep. The pet first and the z's last, so a z that comes or goes shifts no other run: only the box they share redraws.
static void asleep(ht_scene_t *s, at_t o, uint32_t now_ms)
{
    now_ms -= now_ms % SLEEP_STEP_MS;   // a whole step: frames within one draw the same pixels
    const int breath = now_ms % BREATH_MS < BREATH_MS / 2 ? 0 : -BREATH_UP, first = s->count;
    // A fixed clock: the rest loop's first step, eyes open (the lids shut them), so the pet changes only with its breath.
    pod_pet_draw_black(s, PET_X + o.dx, PET_Y + o.dy + breath, PET_SIDE, "claude", POD_SCENE_REST, 0, 0, 8);
    if (s->count > first) shut_eyes(s, &s->runs[first]);
    // The faces grow with the height: each z is in the lowest third of its drift for its first 2 s, so the three always show small,
    // middle and large from the bottom up.
    static const ht_pro_font_t *const face[3] = {&ph_sb_22, &ph_sb_26, &ph_sb_34};
    const uint32_t in = Z_MS * Z_IN_PCT / 100;
    for (uint32_t k = 0; k < 3; k++) {
        const uint32_t p = (now_ms % Z_MS + Z_MS - k * Z_STAGGER) % Z_MS;   // ms into z k's drift
        const unsigned ink = p < in ? Z_INK * p / in : Z_INK * (Z_MS - p) / (Z_MS - in);
        if (!ink) continue;
        const ht_pro_font_t *f = face[p / Z_STAGGER];
        const int w = ht_pro_width(f, "z"), x = Z_X + o.dx + (int)(Z_DX * p / Z_MS), cy = Z_Y + o.dy - (int)(Z_DY * p / Z_MS);
        ph_text(s, x - w / 2, cy, w + 2, f, ph_mix(GREY, BG, ink), "z");
    }
}

static void orbit(ht_scene_t *s, at_t o, const pod_model_t *m, uint32_t now_ms, const char *hint_line)
{
    ring(s, o, OR_CY, OR_D1, OR_BAND, SURF2);
    ring(s, o, OR_CY, OR_D2, OR_BAND, SURF);
    if (!m->linked) { hint(s, o, hint_line, OR_HINT_CY); return; }   // D23: the dots, the count and the pet may be untrue while the link is down
    const int n = pod_home_working(m);
    if (!n) { asleep(s, o, now_ms); return; }
    static const uint8_t size[4] = {22, 18, 20, 16};
    const int turn = (int)(now_ms % OR_MS * 3600 / OR_MS), r = OR_D1 / 2 - OR_BAND / 2;
    for (int i = 0, k = 0; i < m->agent_count && k < n; i++) {
        const pod_agent_t *a = &m->agents[i];
        if (pod_model_eff(m, a) != POD_WORKING) continue;
        const int deg10 = turn + 10 * (360 * k / n), z = size[k % 4];   // clockwise from 12 o'clock
        const int x = CX + o.dx + r * sin_milli(deg10) / 1000, y = OR_CY + o.dy - r * sin_milli(deg10 + 900) / 1000;
        unsigned c1, c2;
        ph_engine_tint(a->engine, &c1, &c2);
        ht_pro_rect_aa(s, x - z / 2, y - z / 2, z, z, z / 2, C(c1));
        k++;
    }
    char count[8];
    snprintf(count, sizeof count, "%d", n);
    on_baseline(s, CX + o.dx - ht_pro_width(&ph_num_96, count) / 2, OR_NUM_BASE + o.dy, &ph_num_96, INK, count);
    centred(s, o, OR_LABEL_CY, &ph_sb_26, GREY, "working");
}

void pod_calm_draw(ht_scene_t *s, pod_calm_t which, const pod_model_t *m, uint32_t now_ms, int dx, int dy, const char *hint)
{
    const at_t o = {dx, dy};
    s->background = C(BG);
    if (which == POD_CALM_STANDBY) standby(s, o, m, now_ms, hint);
    else orbit(s, o, m, now_ms, hint);
}

uint32_t pod_calm_next_ms(pod_calm_t which, const pod_model_t *m, uint32_t now_ms)
{
    if (which == POD_CALM_ORBIT && !m->linked) return 60000;   // still: a feed (the link) redraws it (Notices' edge)
    if (which == POD_CALM_ORBIT && !pod_home_working(m)) return SLEEP_STEP_MS - now_ms % SLEEP_STEP_MS;
    // Moving: every 33 ms frame (#5086: drawn from the clock alone; StandBy's, the dearest, costs ~1 ms a frame on the device).
    return POD_PET_STEP_MS - now_ms % POD_PET_STEP_MS;
}
