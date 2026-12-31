// Chief's screens on the round dial, side by side as on the Pro: DECISIONS, the light, LIVE. The light is the Pro's own.
#include <math.h>
#include <string.h>

#include "chief_live.h"
#include "chief_views.h"
#include "pro_canvas.h"

void chief_middle(ht_scene_t *s, int x, int cy, const ht_pro_font_t *face, unsigned ink, const char *line)
{
    const int w = ht_pro_width(face, line);
    ph_text(s, x - w / 2, cy, w + 2, face, ink, line);
}

void chief_dots(ht_scene_t *s, int count, int at, bool there, int most, uint32_t news)
{
    enum { SMALL = 6, SIZE = 8, LARGE = 12 };
    if (count < 2) return;
    const int n = count < most ? count : most, last = count - n, before = at - n / 2, first = before < 0 ? 0 : before > last ? last : before;
    for (int i = 0; i < n; i++) {
        const bool on = first + i == at, more = (!i && first) || (i == n - 1 && first < last);
        const int page = first + i;
        const bool green = news && (news & (!more ? 1u << page : i ? ~0u << page : (2u << page) - 1));   // of all that it stands for
        const int size = on ? LARGE : more ? SMALL : SIZE;
        const float turn = (i - (n - 1) / 2.f) * .085f;
        const int x = (int)lroundf(POD_W / 2 + 215 * cosf(turn)), y = (int)lroundf(POD_W / 2 + 215 * sinf(turn));
        ht_pro_rect_aa(s, x - size / 2, y - size / 2, size, size, size / 2, ht_rgb(green ? PH_NEWS : !on ? 0x3A4656 : there ? PH_ROOM_INK : 0x7C8794));
    }
}

void ph_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    pod_model_clock(m, now_ms);
    f->hit_count = 0;
    f->apps_max = 0;
    f->moves = f->blinks = f->works = false;
    f->scene->background = ht_rgb(0x03060B);
    if (nav->screen == POD_LIGHT) ph_chief(f, m, now_ms);
    else if (nav->screen == POD_DECISIONS) chief_decisions(f, m, now_ms);
    else {
        if (!nav->picking) chief_live_keys(f, nav, m, now_ms);   // the apps to pick from cover the whole glass
        chief_live(f, nav, m);
    }
    if (nav->screen != POD_LIVE || nav->picking) memset(f->keys, 0, sizeof f->keys);   // as they come back to the keys none is on its way up
}

// An update has today's page on this dial, and nobody calls pod_ui_ota.
void ph_view_ota(pod_out_frame_t *f, const char *from, const char *to, int pct, bool restarting) { (void)f; (void)from; (void)to; (void)pct; (void)restarting; }
