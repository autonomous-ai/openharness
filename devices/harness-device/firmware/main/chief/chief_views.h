#pragma once
// The round dial's own views of Chief, and what they share.
#include "pod/home/ph.h"

void chief_decisions(pod_out_frame_t *, const pod_model_t *, uint32_t now_ms);
const ht_cell_frame_t *chief_app_icon(const char *app_id);   // 82 px, for Chief's night; the terminal's for an app that has none (chief_icons.c)

void chief_middle(ht_scene_t *, int x, int cy, const ht_pro_font_t *, unsigned rgb, const char *line);   // around x
// Which of `count` pages is on the glass, down its right edge. Of more than `most` those around it, with a smaller one where they go on.
// news: a bit for each page that is green, those out of sight on the last one that way.
enum { CHIEF_DOTS = 9, CHIEF_DOTS_LIVE = 7 };   // on LIVE the outer ones of nine would lie on the keys
void chief_dots(ht_scene_t *, int count, int at, bool there, int most, uint32_t news);
