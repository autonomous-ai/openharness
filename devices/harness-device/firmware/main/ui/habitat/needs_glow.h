#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "needs.h"
#include "terminal.h"

// The home face's Needs you: an orange pill with the count, and an orange ring at the glass edge that pulses for 30 s
// of time it can be seen after a new row, then stays solid (#4940). Pure: no habitat state, every clock the caller's.
#define HT_NEEDS_ORANGE 0xff9f1c
#define HT_NEEDS_INK 0x1b1206
enum { HT_NEEDS_PILL_Y = 384, HT_NEEDS_PILL_H = 48, HT_NEEDS_PILL_PAD = 19, HT_NEEDS_PILL_GAP = 13,
       HT_NEEDS_BUBBLE_W = 27, HT_NEEDS_BUBBLE_DY = 11, HT_NEEDS_RING_STEP_MS = 350, HT_NEEDS_PULSE_MS = 30000 };
#define HT_NEEDS_PILL_HIT ((ht_rect_t){83, 366, 300, 100})
// Three runs: the box, the bubble icon, the count ("%u"). *box gets the pill's rect. False when the scene is full.
bool ht_needs_pill(ht_scene_t *scene, unsigned count, ht_rect_t *box);
// One ht_ring_arc run, the full circle: centre 233*16, radius 3672 (229.5 px), width 112, mid 0, half 180.
bool ht_needs_ring(ht_scene_t *scene, uint8_t step);
uint16_t ht_needs_ring_colour(uint8_t step);         // ht_rgb of the table, step & 3

// The pulse window: 30 s of time the pulse can be seen. left: ms still to pulse, 0 = solid. at: the face clock
// (ms() | 1) of the last frame that was seen, 0 = the chain is broken (nothing seen since, or a window's start).
typedef struct { uint32_t left, at; } ht_needs_pulse_t;
void ht_needs_pulse_start(ht_needs_pulse_t *);       // left = HT_NEEDS_PULSE_MS, at = 0
void ht_needs_pulse_stop(ht_needs_pulse_t *);        // left = 0, at = 0: the window ends (count 0, or NEEDS opened)
// One frame. clock_ms: the face clock when the pulse is seen, 0 when it is not. Seen and at != 0: drains
// d = (int32_t)(clock_ms - at), d < 0 counted 0, at most left. Then at = clock_ms (0 when not seen).
// Returns the step to draw: 0 when left is 0 or clock_ms is 0, else ((HT_NEEDS_PULSE_MS - left) / 350) & 3.
uint8_t ht_needs_pulse_frame(ht_needs_pulse_t *, uint32_t clock_ms);
// After that frame: the next ring deadline, 0 = none (left 0 or clock_ms 0). Else, with seen = 30000 - left,
// clock_ms + min(350 - seen % 350, left), 0 made 1.
uint32_t ht_needs_pulse_next_ms(const ht_needs_pulse_t *, uint32_t clock_ms);

// The ids the dial has seen, to tell a new row from a known one. Bounded: no growth.
enum { HT_NEEDS_KNOWN = 2 * HT_NEEDS_MAX };
typedef struct { char id[HT_NEEDS_KNOWN][sizeof ((ht_need_t *)0)->id]; uint8_t count; int unseen; } ht_needs_known_t;
// After ht_needs_replace: true when the list holds a new row. unknown = its row ids not in k; was = k->unseen,
// now = n->total - n->count. New when now > was, or unknown > max(was - now, 0). Then k holds n's ids first, in
// frame order, then its own others not among them, cut at HT_NEEDS_KNOWN; k->unseen = now.
bool ht_needs_known_update(ht_needs_known_t *k, const ht_needs_t *n);
