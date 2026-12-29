#include "needs_glow.h"
#include "focus_faces.h"
#include "needs_bubble.h"
#include <stdio.h>
#include <string.h>

// The count's baseline: the mockup's pill top + 34.8. Inter Bold 30's digits stand 22 px on it, so their ink is
// centred on the pill's middle row (408).
enum { COUNT_BASELINE = HT_NEEDS_PILL_Y + 35 };

bool ht_needs_pill(ht_scene_t *s, unsigned count, ht_rect_t *box)
{
    // All three runs or none: a pill without its count would read as a blank button.
    if (s->count > HT_RUNS - 3) return false;
    char text[12];
    snprintf(text, sizeof text, "%u", count);
    const ht_font_t *font = &ht_lv_inter_bold_30.base;
    int cw = ht_measure(font, text);
    int w = 2 * HT_NEEDS_PILL_PAD + HT_NEEDS_BUBBLE_W + HT_NEEDS_PILL_GAP + cw;
    w += w & 1;   // even, so it centres on x 233 exactly
    int x = (HT_WIDTH - w) / 2;
    uint16_t orange = ht_rgb(HT_NEEDS_ORANGE);
    ht_box(s, x, HT_NEEDS_PILL_Y, w, HT_NEEDS_PILL_H, HT_NEEDS_PILL_H / 2, orange, orange);
    ht_icon(s, x + HT_NEEDS_PILL_PAD, HT_NEEDS_PILL_Y + HT_NEEDS_BUBBLE_DY, &ht_icon_needs_bubble);
    ht_text(s, x + HT_NEEDS_PILL_PAD + HT_NEEDS_BUBBLE_W + HT_NEEDS_PILL_GAP, COUNT_BASELINE - ht_lv_inter_bold_30.ascent,
            cw, font, ht_rgb(HT_NEEDS_INK), orange, text);
    *box = (ht_rect_t){(int16_t)x, HT_NEEDS_PILL_Y, (int16_t)w, HT_NEEDS_PILL_H};
    return true;
}

// 100 / 62 / 25 / 62 % of the orange over black, each channel (c * pct + 50) / 100.
static const unsigned ring_rgb[4] = {0xff9f1c, 0x9e6311, 0x402807, 0x9e6311};

uint16_t ht_needs_ring_colour(uint8_t step) { return ht_rgb(ring_rgb[step & 3]); }

bool ht_needs_ring(ht_scene_t *s, uint8_t step)
{
    // One run of 360 degrees: its two hard ends meet at 180 and leave no gap (terminal.c's slice test is inclusive).
    // Radius 229.5, width 7: the band's outer edge is the glass's, 233.
    return ht_ring_arc(s, 233 * 16, 233 * 16, 3672, 112, 0, 180, ht_needs_ring_colour(step));
}

void ht_needs_pulse_start(ht_needs_pulse_t *p) { p->left = HT_NEEDS_PULSE_MS; p->at = 0; }
void ht_needs_pulse_stop(ht_needs_pulse_t *p) { p->left = 0; p->at = 0; }

uint8_t ht_needs_pulse_frame(ht_needs_pulse_t *p, uint32_t clock_ms)
{
    if (!clock_ms) { p->at = 0; return 0; }
    if (p->at && p->left) {
        // Wrap-safe; a clock read out of order drains nothing rather than everything.
        int32_t d = (int32_t)(clock_ms - p->at);
        uint32_t drained = d < 0 ? 0 : (uint32_t)d;
        p->left -= drained < p->left ? drained : p->left;
    }
    p->at = clock_ms;
    if (!p->left) return 0;
    return (uint8_t)(((HT_NEEDS_PULSE_MS - p->left) / HT_NEEDS_RING_STEP_MS) & 3);
}

uint32_t ht_needs_pulse_next_ms(const ht_needs_pulse_t *p, uint32_t clock_ms)
{
    if (!p->left || !clock_ms) return 0;
    uint32_t seen = HT_NEEDS_PULSE_MS - p->left, d = HT_NEEDS_RING_STEP_MS - seen % HT_NEEDS_RING_STEP_MS;
    uint32_t next = clock_ms + (d < p->left ? d : p->left);
    return next ? next : 1;   // 0 means no deadline
}

static bool known_has(const char (*ids)[sizeof ((ht_need_t *)0)->id], int count, const char *id)
{
    for (int i = 0; i < count; i++)
        if (!strncmp(ids[i], id, sizeof ids[i])) return true;
    return false;
}

bool ht_needs_known_update(ht_needs_known_t *k, const ht_needs_t *n)
{
    int count = n->count < 0 ? 0 : n->count > HT_NEEDS_MAX ? HT_NEEDS_MAX : n->count;
    int was = k->unseen, now = n->total - count, unknown = 0;
    for (int i = 0; i < count; i++) unknown += !known_has(k->id, k->count, n->row[i].id);
    // A row that moves into those held from past them carries an id never sent: the remainder's fall pays for it.
    int fall = was > now ? was - now : 0;
    bool fresh = now > was || unknown > fall;
    char ids[HT_NEEDS_KNOWN][sizeof ((ht_need_t *)0)->id];
    int held = 0;
    for (int i = 0; i < count && held < HT_NEEDS_KNOWN; i++)
        if (!known_has(ids, held, n->row[i].id)) {
            memcpy(ids[held], n->row[i].id, sizeof ids[held]);
            ids[held][sizeof ids[held] - 1] = 0;
            held++;
        }
    for (int i = 0; i < k->count && held < HT_NEEDS_KNOWN; i++)
        if (!known_has(ids, held, k->id[i])) memcpy(ids[held++], k->id[i], sizeof ids[0]);
    memcpy(k->id, ids, (size_t)held * sizeof ids[0]);
    k->count = (uint8_t)held;
    k->unseen = now;
    return fresh;
}
