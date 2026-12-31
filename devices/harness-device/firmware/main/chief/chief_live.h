#pragma once
// LIVE on the round dial: the app in the middle, or the apps to pick from, and the keys of its agents round it.
#include "pod/pod_view.h"

void chief_live(pod_out_frame_t *, const pod_nav_t *, const pod_model_t *);
// A page's six keys, a dot for each page, and what a finger hits of them. Drawn before the middle, which lies over it.
void chief_live_keys(pod_out_frame_t *, const pod_nav_t *, const pod_model_t *, uint32_t now_ms);
// The middle of key `i` of the `n` on a page at rest. paged: the app has more pages than one, and their dots stand at the right.
void chief_live_place(int n, bool paged, int i, int *x, int *y);
