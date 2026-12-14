// One finger to tap, swipe or drag, as the Pro's touch contract. Pure C, no ESP-IDF, so the host test checks every
// decision; the touch task only polls and acts on what max_gesture_feed returns.
#pragma once
#include <stdbool.h>

#include "pro_display.h"

// Zero-initialised: no contact. `blocked`: a BAD sample (two fingers, a point off the glass) or MAX_FAILED_READS failed
// reads in a row cancelled the contact, ignored until every finger is up. (x0, y0) is the touch-down point, (x, y) the
// finger's last. `moved`: a sample of this contact lay more than MAX_TAP_PX from the touch-down, so its lift is no tap.
// `failed`: this contact's failed reads since its last good one. A swipe counts only when it starts on x
// band_x0..band_x1-1; 0, 0 is no swipe. The caller sets the band from the frame on the glass when it gets DOWN, which
// clears it, so a contact on a screen that sets none only taps. `drag_ok`: the caller sets it at DOWN, as the band, on
// what a vertical drag scrolls (the card's letter); DOWN clears it. `dragging`: this contact's first sample past
// MAX_TAP_PX was more vertical than sideways with drag_ok set, so it drags to its lift.
typedef struct {
    bool down, blocked, moved, drag_ok, dragging;
    int x0, y0, x, y, failed;
    int band_x0, band_x1;
} max_gesture_state_t;
typedef enum { MAX_GESTURE_NONE, MAX_GESTURE_DOWN, MAX_GESTURE_TAP, MAX_GESTURE_NEXT, MAX_GESTURE_PREV,
               MAX_GESTURE_DRAG } max_gesture_t;

#define MAX_TAP_PX 24      // a contact that stays this close to the touch-down is a tap
#define MAX_SWIPE_PX 80    // this far sideways, more than vertically, is a swipe
// Failed reads in a row that cancel a contact: as many as close the controller (max_display.c TOUCH_ERRORS_MAX), which
// then reads nothing for up to 5 s.
#define MAX_FAILED_READS 8

// One poll's sample ((x, y) on the glass for PRO_TOUCH_ONE). A contact's first sample: DOWN with *tx, *ty the touch-down
// point, once per contact (none while the contact is blocked), so the caller takes what is under the finger then and
// a list that reorders during the tap cannot change it. A dragging contact's samples: DRAG with *tx, *ty the finger's
// point. On the lift: TAP with *tx, *ty the touch-down point, or NEXT (the finger moved left) / PREV (right); NONE
// otherwise, and always NONE for a drag. *tx, *ty are written only on DOWN, DRAG and TAP.
max_gesture_t max_gesture_feed(max_gesture_state_t *t, pro_touch_sample_t sample, int x, int y, int *tx, int *ty);
