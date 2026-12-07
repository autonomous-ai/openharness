// The Max's screens (spec section 4): Not connected, No agents yet and the Overview, drawn into an ht_scene_t, with
// the cells' hits. Pure C11: reads only max_feed.h's types and calls no max_feed_* function.
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "max_feed.h"
#include "terminal.h"

#define MAX_VIEW_HITS MAX_PER_PAGE
// The id is copied, so a list that reorders after the frame still opens the agent drawn under the finger.
typedef struct { int16_t x, y, w, h; char agent[ID_MAX]; } max_hit_t;
typedef struct { max_hit_t hit[MAX_VIEW_HITS]; int n; } max_hits_t;

// Clears s to black and draws the screen; hits gets the cells drawn (none on the app or right column). Returns the ms
// (>= 1) until something drawn next changes: a pet's beat, a working clock's second or a Done/Failed chip's age;
// UINT32_MAX when nothing moves.
uint32_t max_view(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits);
// The agent id of the hit holding (x, y), or NULL: read from the frame drawn, never the list now.
const char *max_view_hit(const max_hits_t *hits, int x, int y);
// The chip's words for the screen's cell at now_ms (spec section 4, Copy), as max_view draws them; declared for the test.
void max_view_chip_text(const max_screen_t *screen, int cell, uint32_t now_ms, char *out, size_t n);
