// The keys of LIVE on the round dial, and what the Pro's files ask of them.
#include "chief_live.h"
#include "pod/home/ph.h"
#include "pod/pod_key.h"

// Here belong the six keys of a page round the app (pod_members, scrolled by nav's app_y and away), the dots of the pages (chief_dots) and a POD_A_FOLLOW hit for
// each key.
void chief_live_keys(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms) { (void)f; (void)nav; (void)m; (void)now_ms; }

// Without keys none blinks and none has a light on it.
uint32_t ph_blink_ms(uint32_t now_ms) { (void)now_ms; return UINT32_MAX; }
void pod_key_light(ht_scene_t *s, int cx, int cy, const ht_pro_bitmap_t *picture, unsigned much) { (void)s; (void)cx; (void)cy; (void)picture; (void)much; }
