#pragma once
// An agent's own pet in the glass of its key on the round dial, in place of its figure and name.
#include "pod/pod_draw.h"

// It listens while they talk; or it sends their words as they hang up, once, `since` ms ago. Around the middle of the key's face. engine NULL: nobody's, and nothing is drawn.
// Always as many runs, so that nothing else is drawn anew for it.
void round_pet(ht_scene_t *s, int cx, int cy, const char *engine, bool listens, uint32_t now, uint32_t since);
