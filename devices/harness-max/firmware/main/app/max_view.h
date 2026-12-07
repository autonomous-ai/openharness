// The Max's screens (spec sections 4, 5 and 6): Not connected, No agents yet, the Overview, an agent's page and Talk,
// drawn into an ht_scene_t, with their hits. Pure C11: reads max_feed.h's types and calls no max_feed_* function; of
// max_talk it calls the readers alone (max_talk_notice_now, max_talk_clock_s, max_talk_bar).
#pragma once
#include <stddef.h>
#include <stdint.h>

#include "max_feed.h"
#include "terminal.h"

typedef enum { MAX_HIT_CELL, MAX_HIT_BACK, MAX_HIT_PAGE, MAX_HIT_NEXT, MAX_HIT_CLOSE, MAX_HIT_SEND } max_hit_kind_t;
#define MAX_VIEW_HITS 4   // the page has three zones, Talk two, the Overview three cells
// The id is copied, so a list that reorders after the frame still acts on the agent drawn under the finger.
typedef struct { max_hit_kind_t kind; int16_t x, y, w, h; char agent[ID_MAX]; } max_hit_t;
// band: max_gesture's swipe band for the frame drawn; 0, 0 is no swipe.
typedef struct { max_hit_t hit[MAX_VIEW_HITS]; int n; int16_t band_x0, band_x1; } max_hits_t;
#define MAX_BAND_CELLS_X0 272   // the Overview (and Not connected, No agents yet): the cells
#define MAX_BAND_CELLS_X1 1744
#define MAX_BAND_PAGE_X0 160    // an agent's page: right of Back, left of the next column
#define MAX_BAND_PAGE_X1 1744

// Clears s to black and draws the screen; hits gets the zones drawn and the swipe band. Returns the ms (>= 1) until
// something drawn next changes: a pet's beat, a working clock's second, a Done/Failed chip's age, a notice's end or
// Talk's next wave sample (100 ms after the last); UINT32_MAX when nothing moves. Call it from one task, the render
// task: it bakes its strokes (the chevrons, Talk's ✕) on first use and keeps them.
uint32_t max_view(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits);
// The first hit holding (x, y), or NULL: read from the frame drawn, never the list now.
const max_hit_t *max_view_hit(const max_hits_t *hits, int x, int y);
// The chip's words for the screen's cell at now_ms (spec section 4, Copy), as max_view draws them; declared for the test.
void max_view_chip_text(const max_screen_t *screen, int cell, uint32_t now_ms, char *out, size_t n);
