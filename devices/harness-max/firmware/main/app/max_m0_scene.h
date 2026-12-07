// Harness Max M0's one screen, v5's Not connected, built with the Pro's compositor at the build's glass size. Pure C,
// no ESP-IDF: the firmware and the golden draw the same scene, and the host test checks it.
#pragma once
#include "terminal.h"

#define MAX_M0_DOT_PX 24
typedef struct { int x, y; } max_m0_dot_t;   // a glass point

// Black; the Harness tile (72 x 72, first run; its "H" second) and "Not connected" (ph_sb_48, #ADA6AD) as one row
// 40 px apart, centred on the glass. With dot != NULL, a last run: a #C6AAEF disc of MAX_M0_DOT_PX centred on the
// point, moved in so the whole disc stays on the glass.
void max_m0_scene(ht_scene_t *scene, const max_m0_dot_t *dot);
