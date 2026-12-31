#pragma once
// LIVE on the round dial: the app in the middle, or the apps to pick from, and the keys of its agents round it.
#include "pod/pod_view.h"

void chief_live(pod_out_frame_t *, const pod_nav_t *, const pod_model_t *);
// A page's six keys, a dot for each page, and what a finger hits of them. Drawn before the middle, which lies over it.
void chief_live_keys(pod_out_frame_t *, const pod_nav_t *, const pod_model_t *, uint32_t now_ms);
// The keys that are to be seen now, in the order in which they stand, by their middles. way: 0 for one that stands, 1 for one on its way down the order, 2 for one that comes up it and lies over the
// others. Returns how many.
enum { CHIEF_LIVE_SEEN = 20 };
typedef struct { const pod_agent_t *a; int x, y, way; } chief_live_key_t;
int chief_live_seen(const pod_nav_t *, const pod_model_t *, uint32_t now_ms, chief_live_key_t out[CHIEF_LIVE_SEEN]);
