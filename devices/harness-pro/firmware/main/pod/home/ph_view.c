// The Pro opens on the ring. Decisions shares its conversation, Live can focus one worker.
#include "pod/home/ph.h"
#include "pro_canvas.h"
#include "pod/pod_view_shared.h"

void ph_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    pod_model_clock(m, now_ms);
    f->hit_count = 0;
    f->filters_max = 0;
    f->scene->background = ht_rgb(0x03060B);
    if (!m->chief.team) ph_chief(f,m,now_ms);
    else if (pod_view_agent_of(nav,m)) ph_chief_agent(f,nav,m,now_ms);
    else ph_live(f,nav,m,now_ms);
}
