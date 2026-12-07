// One finger to tap or swipe, as the Pro's touch contract. Pure C, no ESP-IDF, so the host test checks every decision;
// the touch task only polls and acts on what max_gesture_feed returns.
#pragma once
#include <stdbool.h>

#include "pro_display.h"

// Zero-initialised: no contact. `blocked`: a BAD sample (two fingers, a point off the glass) or MAX_FAILED_READS failed
// reads in a row cancelled the contact, ignored until every finger is up. (x0, y0) is the touch-down point, (x, y) the
// finger's last. `moved`: a sample of this contact lay more than MAX_TAP_PX from the touch-down, so its lift is no tap.
// `failed`: this contact's failed reads since its last good one.
typedef struct {
    bool down, blocked, moved;
    int x0, y0, x, y, failed;
} max_gesture_state_t;
typedef enum { MAX_GESTURE_NONE, MAX_GESTURE_DOWN, MAX_GESTURE_TAP, MAX_GESTURE_NEXT, MAX_GESTURE_PREV } max_gesture_t;

#define MAX_TAP_PX 24      // a contact that stays this close to the touch-down is a tap
#define MAX_SWIPE_PX 80    // this far sideways, more than vertically, is a swipe
#define MAX_CELLS_X0 272   // a swipe starts on the cells: x 272..1743
#define MAX_CELLS_X1 1744
// Failed reads in a row that cancel a contact: as many as close the controller (max_display.c TOUCH_ERRORS_MAX), which
// then reads nothing for up to 5 s.
#define MAX_FAILED_READS 8

// One poll's sample ((x, y) on the glass for PRO_TOUCH_ONE). A contact's first sample: DOWN with *tx, *ty the touch-down
// point, once per contact (none while the contact is blocked), so the caller takes what is under the finger then and
// a list that reorders during the tap cannot change it. On the lift: TAP with *tx, *ty the touch-down point, or NEXT
// (the finger moved left) / PREV (right); NONE otherwise. *tx, *ty are written only on DOWN and TAP.
max_gesture_t max_gesture_feed(max_gesture_state_t *t, pro_touch_sample_t sample, int x, int y, int *tx, int *ty);
