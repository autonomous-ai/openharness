// The Needs mode's empty screen (spec "Nothing waits", mockup v7's `empty`): StandBy or Orbit, the one nav->calm names. B8 picks it
// with pod_model_calm_pick each time the screen begins and keeps it while it shows (D3). The pixels are pod_calm.c's, at (0, 0).
#include "pod/home/ph.h"
#include "pod/pod_calm.h"

void ph_needs_calm(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    pod_calm_draw(f->scene, nav->calm, m, now_ms, 0, 0, ph_link_hint_line(m->hint));
}

uint32_t ph_needs_calm_next_ms(const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    return pod_calm_next_ms(nav->calm, m, now_ms);
}
