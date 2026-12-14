// The Needs mode's empty screen as a seam (#5320): the Pro's StandBy and Orbit, drawn by its ph_needs_calm at (0, 0)
// and by the Harness Max on its 1920 x 480 glass, the same pixels moved by (dx, dy).
#pragma once
#include <stdint.h>

#include "pod/pod_model.h"
#include "terminal.h"

// The scene `which` names on black, no hits (ph.h "The Needs mode's calm screen" has the pixels at (0, 0)). hint: the
// line in "N working"'s place while unlinked (ph_link_hint_line), NULL for none.
void pod_calm_draw(ht_scene_t *s, pod_calm_t which, const pod_model_t *m, uint32_t now_ms, int dx, int dy, const char *hint);
// Ms to the next change: 60 s for a still Orbit while unlinked, the 200 ms step while Claude sleeps, else the 33 ms frame.
uint32_t pod_calm_next_ms(pod_calm_t which, const pod_model_t *m, uint32_t now_ms);
