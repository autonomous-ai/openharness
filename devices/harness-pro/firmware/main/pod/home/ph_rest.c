// The rest screen (#5465, #5553): what the lit glass shows after 10 min unchanged (pod_wake.h) or at the computer's
// unlock, when no Needs you card is open or waits, or while a touch under 2 s old holds a waiting one back until it
// replaces the clock (pod_ui_needs_take), unless a change ends the clock first. The clock, the date and how many agents
// work, on the agent screens' black, laid out as the Inbox mode's StandBy was (its v7 slots): the clock only once the
// daemon's clock frame has set the time, counts only (no agent's name or words), no hits. A touch or the button takes
// it away (pod_glue).
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_clock.h"
#include "pro_canvas.h"

enum {
    INK = 0xFFFFFF, GREY = 0x8E8E93, LIGHT = 0xD1D1D6, CX = POD_W / 2,
    // The digits are Inter's cap height (0.727 em, 167 px at 230), centred in the slot y 140..400. Inter's colon sits on
    // the x-height, low beside the digits: lifted 13 px at 230.
    MID = 270, DIGITS = 167, COLON_UP = 13, DATE_CY = 442, WORK_CY = 516, EQ_GAP = 10,   // the gap Home's pill keeps
};

// A run whose baseline sits at `base` (the cell's baseline is 1/1.375 of its height down).
static int on_baseline(ht_scene_t *s, int x, int base, const ht_pro_font_t *f, unsigned rgb, const char *t)
{
    const int w = ht_pro_width(f, t);
    ht_pro_text(s, x, base - f->height * 8 / 11, w + 2, f, ht_rgb(rgb), t);
    return w;
}

void ph_view_rest(pod_out_frame_t *fr, const pod_model_t *m, uint32_t now_ms)
{
    ht_scene_t *s = fr->scene;
    s->background = ht_rgb(PH_AGENT_BG);
    pod_local_t t;
    if (pod_clock_local(&m->wall, now_ms, &t)) {
        char hhmm[6], date[16];
        pod_clock_time_text(&t, hhmm);
        pod_clock_date_text(&t, date, sizeof date);
        char *mm = strchr(hhmm, ':');
        *mm++ = 0;
        // Hours, the colon and minutes: three runs, the colon lifted onto the digits' middle.
        const ht_pro_font_t *f = &ph_num_230;
        const int base = MID + DIGITS / 2;
        int x = CX - (ht_pro_width(f, hhmm) + ht_pro_width(f, ":") + ht_pro_width(f, mm)) / 2;
        x += on_baseline(s, x, base, f, INK, hhmm);
        x += on_baseline(s, x, base - COLON_UP, f, INK, ":");
        on_baseline(s, x, base, f, INK, mm);
        const int dw = ht_pro_width(&ph_sb_32, date);
        ph_text(s, CX - dw / 2, DATE_CY, dw + 2, &ph_sb_32, GREY, date);
    }
    if (!m->linked) return;   // the count may be untrue while the link is down
    const int n = pod_home_working(m);
    if (!n) return;   // nobody working shows nothing there: an equaliser would suggest work that is not there
    char line[24];
    snprintf(line, sizeof line, "%d working", n);
    const int tw = ht_pro_width(&ph_rg_28, line), x = CX - (PH_EQ_W + EQ_GAP + tw) / 2;
    ph_working_mark(s, x, WORK_CY + PH_EQ_H / 2, PH_ROOM_GREEN, now_ms);
    ph_text(s, x + PH_EQ_W + EQ_GAP, WORK_CY, tw + 2, &ph_rg_28, LIGHT, line);
}
