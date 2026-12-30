// DECISIONS, the light and Live, as they lie side by side.
#include <string.h>

#include "pod/home/ph.h"
#include "pro_canvas.h"
#include "pod/pod_view_shared.h"

void ph_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    pod_model_clock(m, now_ms);
    f->hit_count = 0;
    f->filters_max = 0;
    f->moves = f->blinks = f->works = false;
    f->scene->background = ht_rgb(0x03060B);
    if (nav->screen == POD_LIGHT) ph_chief(f, m, now_ms);
    else if (nav->screen == POD_DECISIONS) ph_decisions(f, m, now_ms);
    else if (nav->agent[0]) ph_chief_agent(f, nav, m, now_ms);
    else {
        ph_live(f, nav, m, now_ms);
        return;
    }
    memset(f->keys, 0, sizeof f->keys);   // as they come back to Live no key is on its way up
}
