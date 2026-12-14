// The Max's screens (spec sections 4, 5 and 6; M3's Part (b); M4's frame 09): Not connected, No agents yet, the
// Overview, an agent's page, Talk (a card's Reply with its quoted line), the Needs you card and the Apps page, with the
// toast over them and the bell, drawn into an ht_scene_t, with their hits. Pure C11: reads max_feed.h's types
// and calls no max_feed.c function (max_feed_card_line is inline); of max_talk it calls the readers alone
// (max_talk_notice_now, max_talk_clock_s, max_talk_bar).
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "max_feed.h"
#include "terminal.h"

typedef enum { MAX_HIT_CELL, MAX_HIT_BACK, MAX_HIT_PAGE, MAX_HIT_NEXT, MAX_HIT_CLOSE, MAX_HIT_SEND,
               MAX_HIT_NEED_OPEN, MAX_HIT_NEED_REPLY, MAX_HIT_NEED_CLARIFY, MAX_HIT_NEED_ASIDE,
               MAX_HIT_TOAST, MAX_HIT_BELL,
               MAX_HIT_NEED_CELL,   // an Overview cell that needs you: its card (decision 11)
               MAX_HIT_APPS,        // the app column of the Overview and No agents yet: the Apps page
               MAX_HIT_APP,         // an Apps card
               // Talk's lists in the Inbox mode (#5320): a Recents row, an app's row, a tab's card (arg its index), an
               // agent's card, and the Needs you tab back to the Inbox. ‹ is MAX_HIT_BACK.
               MAX_HIT_RECENT, MAX_HIT_LIST_APP, MAX_HIT_TAB, MAX_HIT_LIST_AGENT, MAX_HIT_NEEDS_TAB } max_hit_kind_t;
#define MAX_VIEW_HITS 12  // the most a frame draws: Talk's list's five Recents, five apps, ‹ and the Needs you tab
// The id is copied, so a list that reorders after the frame still acts on the agent drawn under the finger.
// agent: the agent; for MAX_HIT_NEED_*, MAX_HIT_TOAST and MAX_HIT_NEED_CELL the row id (needs rows' ids are 15 B at
// most); for MAX_HIT_APP the app row's id (CABLE_APP_ID_MAX).
typedef struct { max_hit_kind_t kind; int16_t x, y, w, h; char agent[ID_MAX]; int16_t arg; } max_hit_t;
// band: max_gesture's swipe band for the frame drawn; 0, 0 is no swipe.
typedef struct { max_hit_t hit[MAX_VIEW_HITS]; int n; int16_t band_x0, band_x1;
                 max_screen_kind_t kind;   // the screen drawn: the touch task's dispatch (replaces M2's band test)
                 int16_t letter_lines;     // CARD: the letter's lines as drawn, for the drag's clamp; else 0
                 int16_t recap_rows;       // AGENT, a Done page: all the recap's rows as drawn (the drag's clamp); else 0
} max_hits_t;
#define MAX_BAND_CELLS_X0 340   // the Overview (and Not connected, No agents yet): right of the app column's line, the
#define MAX_BAND_CELLS_X1 1920  // cells to the glass's edge
#define MAX_BAND_PAGE_X0 160    // an agent's page: right of Back, left of the next column
#define MAX_BAND_PAGE_X1 1744
#define MAX_BAND_APPS_X0 240    // the Apps page: right of Back's line, the cards to the glass's edge
#define MAX_BAND_APPS_X1 1920
#define MAX_BAND_CARD_X0 0      // the card: a sideways swipe anywhere left of ✕ turns k/N
#define MAX_BAND_CARD_X1 1784

// Clears s to black and draws the screen; hits gets the zones drawn, the swipe band, the screen's kind and the card's
// letter lines. Returns the ms (>= 1) until something drawn next changes: a pet's beat (the card's and the toast's
// too), a working clock's second, a Done/Failed chip's age, a notice's end (on the card's line too) or Talk's next wave
// sample (100 ms after the last); UINT32_MAX when nothing moves. Call it from one task, the render task: it bakes its
// strokes (the chevrons, Talk's ✕, the bell) on first use and keeps them.
uint32_t max_view(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits);
// Between max_view.c and max_inbox_view.c, which draws Talk's lists (MAX_SCREEN_TALK_LIST): its frame, a hit (arg for
// MAX_HIT_TAB) and M2's mic glyph.
uint32_t max_view_talk_list(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits);
void max_view_add_hit(max_hits_t *hits, max_hit_kind_t kind, int x, int y, int w, int h, const char *id, int arg);
void max_view_mic(ht_scene_t *s, int x, int y, uint16_t ink);
void max_view_chevron_down(ht_scene_t *s, int x, int y);   // the Needs you tab's ⌄, 16 x 12 from (x, y)
// The first hit holding (x, y), or NULL: read from the frame drawn, never the list now.
const max_hit_t *max_view_hit(const max_hits_t *hits, int x, int y);
// A contact's touch-down at (x, y) on the frame drawn: its hit (max_view_hit's), the swipe band it may page in (0, 0:
// none) and whether a vertical drag scrolls (the card's letter, or the text box of a Done recap longer than its four
// rows). A contact that starts on the toast belongs to it, as the Pro's toast takes the whole contact: it only taps,
// and its swipe or drag reaches nothing under it. `edges`: an Inbox mode frame that takes the edge swipes (the page,
// calm, Talk's lists); Talk's voice and the sent check do not.
typedef struct { const max_hit_t *hit; int16_t band_x0, band_x1; bool drag_ok, edges; } max_touch_t;
max_touch_t max_view_touch(const max_hits_t *hits, int x, int y);
// The chip's words for the screen's cell at now_ms (spec section 4, Copy), as max_view draws them; declared for the test.
void max_view_chip_text(const max_screen_t *screen, int cell, uint32_t now_ms, char *out, size_t n);
// An agent page's chip (frame 07): a Done turn reads "Done · now" under a minute, where its cell reads "Done"; every
// other case is max_view_chip_text's words for cell 0. Declared for the test.
void max_view_page_chip_text(const max_screen_t *screen, uint32_t now_ms, char *out, size_t n);
