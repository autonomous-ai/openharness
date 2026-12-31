// Chief's screens on the round dial, side by side as on the Pro: DECISIONS, the light, LIVE. The light is the Pro's own.
#include "pod/home/ph.h"
#include "pod/pod_key.h"
#include "pro_canvas.h"

void ph_render(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    pod_model_clock(m, now_ms);
    f->hit_count = 0;
    f->apps_max = 0;
    f->moves = f->blinks = f->works = false;
    f->scene->background = ht_rgb(0x03060B);
    if (nav->screen == POD_LIGHT) ph_chief(f, m, now_ms);
    // DECISIONS and LIVE are this dial's own views. Each is called from here, and until it is drawn its screen is dark.
}

// What the Pro's files ask of LIVE's view. No key is drawn, so none blinks and none has a light on it.
uint32_t ph_blink_ms(uint32_t now_ms) { (void)now_ms; return UINT32_MAX; }
void pod_key_light(ht_scene_t *s, int cx, int cy, const ht_pro_bitmap_t *picture, unsigned much) { (void)s; (void)cx; (void)cy; (void)picture; (void)much; }

// An update has today's page on this dial, and nobody calls pod_ui_ota.
void ph_view_ota(pod_out_frame_t *f, const char *from, const char *to, int pct, bool restarting) { (void)f; (void)from; (void)to; (void)pct; (void)restarting; }
