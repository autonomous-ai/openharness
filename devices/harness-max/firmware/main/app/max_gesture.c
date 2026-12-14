#include "max_gesture.h"

#include <stdlib.h>

// Where an edge swipe may start: the foot's band (up) or the top's (down), with edges set.
static bool in_edge(const max_gesture_state_t *t)
{
    return t->edges && (t->y0 >= MAX_EDGE_BOTTOM_Y || t->y0 < MAX_EDGE_TOP_Y);
}

// The lift: what the contact from (x0, y0) to (x, y) was.
static max_gesture_t classify(const max_gesture_state_t *t, int *tx, int *ty)
{
    int dx = t->x - t->x0, dy = t->y - t->y0;
    // As the Pro: a finger that left the tap's reach is no tap, even back where it started.
    if (!t->moved) {
        *tx = t->x0;
        *ty = t->y0;
        return MAX_GESTURE_TAP;
    }
    // A drag scrolled the letter; turning k/N at its end too would move the page from under it.
    if (t->dragging) return MAX_GESTURE_NONE;
    if (in_edge(t) && abs(dy) * 2 > abs(dx) * 3) {
        if (t->y0 >= MAX_EDGE_BOTTOM_Y && dy <= -MAX_EDGE_SWIPE_PX) return MAX_GESTURE_EDGE_UP;
        if (t->y0 < MAX_EDGE_TOP_Y && dy >= MAX_EDGE_SWIPE_PX) return MAX_GESTURE_EDGE_DOWN;
        return MAX_GESTURE_NONE;
    }
    // A swipe that starts off the screen's band would page it from where its pages are not.
    if (t->x0 < t->band_x0 || t->x0 >= t->band_x1) return MAX_GESTURE_NONE;
    if (abs(dx) < MAX_SWIPE_PX || abs(dx) <= abs(dy)) return MAX_GESTURE_NONE;
    return dx < 0 ? MAX_GESTURE_NEXT : MAX_GESTURE_PREV;
}

max_gesture_t max_gesture_feed(max_gesture_state_t *t, pro_touch_sample_t sample, int x, int y, int *tx, int *ty)
{
    switch (sample) {
    case PRO_TOUCH_ONE:
        if (t->blocked) return MAX_GESTURE_NONE;
        t->failed = 0;
        if (!t->down) {
            t->down = true;
            t->moved = t->drag_ok = t->dragging = t->edges = false;
            t->band_x0 = t->band_x1 = 0;
            t->x = t->x0 = *tx = x;
            t->y = t->y0 = *ty = y;
            return MAX_GESTURE_DOWN;
        }
        t->x = x;
        t->y = y;
        // The first sample past the tap's reach decides once: more vertical than sideways on a drag_ok contact drags,
        // anything else stays a tap or a swipe as before, so a swipe that wanders up never scrolls the letter. An edge
        // band's stroke never drags: it is Talk's or home's.
        if (!t->moved && (x - t->x0) * (x - t->x0) + (y - t->y0) * (y - t->y0) > MAX_TAP_PX * MAX_TAP_PX) {
            t->moved = true;
            t->dragging = t->drag_ok && !in_edge(t) && abs(y - t->y0) > abs(x - t->x0);
        }
        if (!t->dragging) return MAX_GESTURE_NONE;
        *tx = x;
        *ty = y;
        return MAX_GESTURE_DRAG;
    case PRO_TOUCH_NONE: {
        max_gesture_t g = t->down ? classify(t, tx, ty) : MAX_GESTURE_NONE;
        t->down = t->blocked = false;
        return g;
    }
    case PRO_TOUCH_BAD:
        t->blocked = true;
        t->down = false;
        return MAX_GESTURE_NONE;
    case PRO_TOUCH_ERROR:
        // A lost sample is not a lift: the contact stays as it was. A run that closes the controller cancels it, as a
        // second finger does: closed, it reads nothing for up to 5 s, and a lift then must not open its agent late.
        if (t->down && ++t->failed >= MAX_FAILED_READS) {
            t->blocked = true;
            t->down = false;
        }
        return MAX_GESTURE_NONE;
    }
    return MAX_GESTURE_NONE;
}
