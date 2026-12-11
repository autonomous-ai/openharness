#pragma once
// The Eye's screens: one scene per eye_view_t, drawn with the Pro's compositor on the 412 x 412 round glass. The look,
// geometry and copy are the approved mockup's (harness-eye-ui.html, #5146) and the spec's screen table.
#include <stdint.h>

#include "core/eye_view.h"
#include "terminal.h"

// The scene for v at now_ms (the shutter's flash runs from v->shot_ms), on black. Pure: the same view and time give
// the same scene, so the host tests and goldens see what the glass shows. The shutter's faded frame is one buffer that
// the next build rewrites: draw a scene before building the next.
void eye_screens_build(ht_scene_t *s, const eye_view_t *v, uint32_t now_ms);
