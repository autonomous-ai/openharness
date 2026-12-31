#pragma once
// The round dial's own views of Chief, and what they share.
#include "pod/home/ph.h"

void chief_decisions(pod_out_frame_t *, const pod_model_t *, uint32_t now_ms);

void chief_middle(ht_scene_t *, int x, int cy, const ht_pro_font_t *, unsigned rgb, const char *line);   // around x
// Which of `count` pages is on the glass, down its right edge. Of more than nine those around it, with a smaller one where they go on.
void chief_dots(ht_scene_t *, int count, int at, bool there);
