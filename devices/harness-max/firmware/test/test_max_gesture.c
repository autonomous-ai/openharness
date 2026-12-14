// One finger to tap, swipe or drag (main/app/max_gesture.c), sample by sample as the touch task polls.
#include <stdio.h>
#include <stdlib.h>

#include "max_gesture.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

// A sample that is not a touch-down: *tx, *ty stay unwritten.
static max_gesture_t one(max_gesture_state_t *t, int x, int y)
{
    int tx = -1, ty = -1;
    max_gesture_t g = max_gesture_feed(t, PRO_TOUCH_ONE, x, y, &tx, &ty);
    CHECK(tx == -1 && ty == -1);
    return g;
}

// The contact's first sample: DOWN, at the point the finger landed.
static void down(max_gesture_state_t *t, int x, int y)
{
    int tx = -1, ty = -1;
    CHECK(max_gesture_feed(t, PRO_TOUCH_ONE, x, y, &tx, &ty) == MAX_GESTURE_DOWN);
    CHECK(tx == x && ty == y);
}

static max_gesture_t lift(max_gesture_state_t *t, int *tx, int *ty)
{
    *tx = *ty = -1;
    return max_gesture_feed(t, PRO_TOUCH_NONE, 0, 0, tx, ty);
}

// The cells' band on M1's screen, the one the touch task sets for it.
#define CELLS_X0 340     // the app column's line (#5353): the cells reach the glass's edge
#define CELLS_X1 1920

// Down at (x0, y0) with the swipe band bx0..bx1-1 set, as the touch task does at DOWN, one move to (x1, y1), then the
// lift.
static max_gesture_t contact(int bx0, int bx1, int x0, int y0, int x1, int y1, int *tx, int *ty)
{
    max_gesture_state_t t = {0};
    down(&t, x0, y0);
    t.band_x0 = bx0;
    t.band_x1 = bx1;
    CHECK(one(&t, x1, y1) == MAX_GESTURE_NONE);
    return lift(&t, tx, ty);
}

// The touch task takes the agent under the finger at DOWN, so a list that reorders during the tap opens the agent that
// was touched: DOWN comes once per contact, at the down point, and the moves after it report nothing.
static void test_down_once_per_contact(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    down(&t, 500, 240);
    CHECK(one(&t, 505, 245) == MAX_GESTURE_NONE);
    CHECK(one(&t, 500, 240) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(tx == 500 && ty == 240);

    // The next contact has its own DOWN.
    down(&t, 1200, 300);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(tx == 1200 && ty == 300);
}

static void test_tap(void)
{
    int tx, ty;
    CHECK(contact(CELLS_X0, CELLS_X1, 500, 240, 510, 250, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(tx == 500 && ty == 240);   // the touch-down point, not the lift
    CHECK(contact(CELLS_X0, CELLS_X1, 500, 240, 500 + MAX_TAP_PX, 240, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(contact(CELLS_X0, CELLS_X1, 500, 240, 525, 240, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(tx == -1 && ty == -1);
}

// A drag that comes back near where it started is no tap: the finger left the tap's 24 px on the way.
static void test_drag_back_is_no_tap(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    down(&t, 1000, 240);
    CHECK(one(&t, 900, 240) == MAX_GESTURE_NONE);
    CHECK(one(&t, 800, 240) == MAX_GESTURE_NONE);
    CHECK(one(&t, 990, 245) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(tx == -1 && ty == -1);

    // The next contact starts unmoved.
    down(&t, 600, 300);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(tx == 600 && ty == 300);
}

static void test_swipe(void)
{
    int tx, ty;
    CHECK(contact(CELLS_X0, CELLS_X1, 1000, 240, 900, 250, &tx, &ty) == MAX_GESTURE_NEXT);
    CHECK(contact(CELLS_X0, CELLS_X1, 1000, 240, 1100, 240, &tx, &ty) == MAX_GESTURE_PREV);
    CHECK(contact(CELLS_X0, CELLS_X1, 1000, 240, 1000 - MAX_SWIPE_PX, 240, &tx, &ty) == MAX_GESTURE_NEXT);
    CHECK(contact(CELLS_X0, CELLS_X1, 1000, 240, 921, 240, &tx, &ty) == MAX_GESTURE_NONE);   // 79 px
}

static void test_swipe_starts_on_the_cells(void)
{
    int tx, ty;
    CHECK(contact(CELLS_X0, CELLS_X1, 300, 240, 150, 240, &tx, &ty) == MAX_GESTURE_NONE);    // the app column
    CHECK(contact(CELLS_X0, CELLS_X1, 339, 240, 439, 240, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(contact(CELLS_X0, CELLS_X1, 340, 240, 440, 240, &tx, &ty) == MAX_GESTURE_PREV);
    // Where the right column was, the third cell: it pages to the glass's last pixel.
    CHECK(contact(CELLS_X0, CELLS_X1, 1800, 240, 1650, 240, &tx, &ty) == MAX_GESTURE_NEXT);
    CHECK(contact(CELLS_X0, CELLS_X1, 1919, 240, 1819, 240, &tx, &ty) == MAX_GESTURE_NEXT);
}

// A screen whose band starts at x 160 (spec section 6) pages from there.
static void test_page_band(void)
{
    int tx, ty;
    CHECK(contact(160, 1744, 160, 240, 260, 240, &tx, &ty) == MAX_GESTURE_PREV);
    CHECK(contact(160, 1744, 159, 240, 259, 240, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(contact(160, 1744, 1743, 240, 1643, 240, &tx, &ty) == MAX_GESTURE_NEXT);
    CHECK(contact(160, 1744, 1744, 240, 1644, 240, &tx, &ty) == MAX_GESTURE_NONE);
}

// A screen with no band swipes nothing, and still taps.
static void test_no_band(void)
{
    int tx, ty;
    CHECK(contact(0, 0, 1000, 240, 900, 240, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(contact(0, 0, 1000, 240, 1100, 240, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(contact(0, 0, 0, 240, 100, 240, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(contact(0, 0, 500, 240, 505, 245, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(tx == 500 && ty == 240);
}

// A band set for the last contact's screen does not page the next contact's: DOWN clears it.
static void test_down_clears_the_band(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    t.band_x0 = 160;
    t.band_x1 = 1744;
    down(&t, 1000, 240);
    CHECK(t.band_x0 == 0 && t.band_x1 == 0);
    CHECK(one(&t, 900, 240) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
}

static void test_vertical_drag(void)
{
    int tx, ty;
    CHECK(contact(CELLS_X0, CELLS_X1, 1000, 100, 1090, 220, &tx, &ty) == MAX_GESTURE_NONE);
}

// Review Focus 1: a second finger cancels the contact until every finger is up, with no DOWN for the finger left on
// the glass; a failed read is not a lift, and the samples after it are no new DOWN.
static void test_second_finger_and_failed_read(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    down(&t, 1000, 240);
    CHECK(max_gesture_feed(&t, PRO_TOUCH_BAD, 0, 0, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(one(&t, 800, 240) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);

    down(&t, 600, 300);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(tx == 600 && ty == 300);

    // Two fingers from the first sample: no DOWN while any stays.
    CHECK(max_gesture_feed(&t, PRO_TOUCH_BAD, 0, 0, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(one(&t, 700, 300) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);

    max_gesture_state_t e = {0};
    down(&e, 1000, 240);
    e.band_x0 = CELLS_X0;
    e.band_x1 = CELLS_X1;
    tx = ty = -1;
    CHECK(max_gesture_feed(&e, PRO_TOUCH_ERROR, 0, 0, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(tx == -1 && ty == -1);
    CHECK(one(&e, 900, 240) == MAX_GESTURE_NONE);
    CHECK(lift(&e, &tx, &ty) == MAX_GESTURE_NEXT);
}

static void fail_reads(max_gesture_state_t *t, int n)
{
    for (int i = 0; i < n; i++) {
        int tx = -1, ty = -1;
        CHECK(max_gesture_feed(t, PRO_TOUCH_ERROR, 0, 0, &tx, &ty) == MAX_GESTURE_NONE);
        CHECK(tx == -1 && ty == -1);
    }
}

// A controller that fails MAX_FAILED_READS reads in a row is closed, and every sample is a failed read until it is read
// again, up to 5 s later (max_display.c). A contact through such a run is cancelled, as a second finger cancels it: a
// lift in that time opens nothing seconds late, and a finger still down at the reopen is ignored until it lifts. A
// shorter run is a glitch, and the contact goes on.
static void test_failed_reads_in_a_row_cancel(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    down(&t, 1000, 240);
    fail_reads(&t, MAX_FAILED_READS - 1);
    CHECK(one(&t, 1000, 240) == MAX_GESTURE_NONE);   // a good read: the run starts over
    fail_reads(&t, MAX_FAILED_READS - 1);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(tx == 1000 && ty == 240);

    // Lifted while the controller was closed: the first good read is no tap.
    down(&t, 1000, 240);
    fail_reads(&t, MAX_FAILED_READS + 500);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(tx == -1 && ty == -1);

    // Still down at the reopen: no new DOWN while it stays, no tap at its lift; the next contact taps.
    down(&t, 1000, 240);
    fail_reads(&t, MAX_FAILED_READS);
    CHECK(one(&t, 1000, 240) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
    down(&t, 600, 300);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(tx == 600 && ty == 300);
}

static void test_lift_with_nothing_down(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
}

// A sample that drags: DRAG with *tx, *ty the finger's point.
static void drag(max_gesture_state_t *t, int x, int y)
{
    int tx = -1, ty = -1;
    CHECK(max_gesture_feed(t, PRO_TOUCH_ONE, x, y, &tx, &ty) == MAX_GESTURE_DRAG);
    CHECK(tx == x && ty == y);
}

// The card's letter: the touch task sets drag_ok at DOWN on it. A contact whose first move past the tap is vertical
// drags, sample by sample, to its lift, which is nothing more: not a tap, and never a swipe, even sideways at the end.
static void test_drag_scrolls(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    down(&t, 600, 300);
    t.drag_ok = true;
    t.band_x0 = 0;
    t.band_x1 = 1784;
    CHECK(one(&t, 605, 290) == MAX_GESTURE_NONE);   // within the tap's reach: no drag yet
    drag(&t, 605, 270);
    drag(&t, 606, 200);
    drag(&t, 800, 200);   // sideways now, still the drag
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(tx == -1 && ty == -1);
}

// Without drag_ok the same contact never drags.
static void test_drag_needs_ok(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    down(&t, 600, 300);
    CHECK(one(&t, 605, 270) == MAX_GESTURE_NONE);
    CHECK(one(&t, 606, 200) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
}

// The first move past the tap decides: sideways, the contact is a swipe or nothing, and never drags after.
static void test_sideways_first_never_drags(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    down(&t, 600, 300);
    t.drag_ok = true;
    t.band_x0 = 0;
    t.band_x1 = 1784;
    CHECK(one(&t, 700, 305) == MAX_GESTURE_NONE);
    CHECK(one(&t, 700, 150) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);

    down(&t, 600, 300);
    t.drag_ok = true;
    t.band_x0 = 0;
    t.band_x1 = 1784;
    CHECK(one(&t, 700, 305) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_PREV);
}

// drag_ok set for the last contact's letter does not drag the next contact's screen: DOWN clears it.
static void test_down_clears_drag_ok(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    t.drag_ok = true;
    down(&t, 600, 300);
    CHECK(!t.drag_ok);
    CHECK(one(&t, 605, 270) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);

    // Nor does a drag carry into the next contact.
    down(&t, 600, 300);
    t.drag_ok = true;
    drag(&t, 605, 270);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
    down(&t, 600, 300);
    CHECK(one(&t, 605, 270) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
}

// A second finger cancels a drag as it cancels any contact: nothing more until every finger is up.
static void test_drag_cancelled_by_a_second_finger(void)
{
    max_gesture_state_t t = {0};
    int tx = -1, ty = -1;
    down(&t, 600, 300);
    t.drag_ok = true;
    drag(&t, 605, 270);
    CHECK(max_gesture_feed(&t, PRO_TOUCH_BAD, 0, 0, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(one(&t, 606, 200) == MAX_GESTURE_NONE);
    CHECK(one(&t, 606, 100) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
}

// Inbox mode's edge swipes (#5320): a stroke up from the foot opens Talk, one down from the top goes home. Only with
// `edges` set at DOWN, as the band; vertical travel of MAX_EDGE_SWIPE_PX, |dy| * 2 > |dx| * 3.
static max_gesture_t edge_contact(bool edges, bool drag_ok, int x0, int y0, int x1, int y1)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    down(&t, x0, y0);
    t.edges = edges;
    t.drag_ok = drag_ok;
    t.band_x0 = 0;
    t.band_x1 = 1920;
    max_gesture_feed(&t, PRO_TOUCH_ONE, x1, y1, &tx, &ty);
    return lift(&t, &tx, &ty);
}

static void test_edge_up_from_bottom(void)
{
    CHECK(edge_contact(true, false, 960, 400, 960, 300) == MAX_GESTURE_EDGE_UP);
    CHECK(edge_contact(true, false, 960, MAX_EDGE_BOTTOM_Y, 970, MAX_EDGE_BOTTOM_Y - MAX_EDGE_SWIPE_PX) == MAX_GESTURE_EDGE_UP);
    // Too short, or more sideways than up: nothing (sideways from the foot still pages).
    CHECK(edge_contact(true, false, 960, 400, 960, 400 - MAX_EDGE_SWIPE_PX + 1) == MAX_GESTURE_NONE);
    CHECK(edge_contact(true, false, 960, 400, 860, 330) == MAX_GESTURE_NEXT);
}

static void test_edge_down_from_top(void)
{
    CHECK(edge_contact(true, false, 960, 40, 960, 140) == MAX_GESTURE_EDGE_DOWN);
    // Starting at MAX_EDGE_TOP_Y is below the band: nothing.
    CHECK(edge_contact(true, false, 960, MAX_EDGE_TOP_Y, 960, MAX_EDGE_TOP_Y + 100) == MAX_GESTURE_NONE);
    // A stroke up from the top, or down from the foot, is no edge swipe.
    CHECK(edge_contact(true, false, 960, 40, 960, 0) == MAX_GESTURE_NONE);
    CHECK(edge_contact(true, false, 960, 380, 960, 479) == MAX_GESTURE_NONE);
}

static void test_edge_needs_flag(void)
{
    CHECK(edge_contact(false, false, 960, 400, 960, 300) == MAX_GESTURE_NONE);
    CHECK(edge_contact(false, false, 960, 40, 960, 140) == MAX_GESTURE_NONE);
}

static void test_edge_band_beats_drag(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    down(&t, 960, 400);
    t.edges = t.drag_ok = true;
    CHECK(max_gesture_feed(&t, PRO_TOUCH_ONE, 960, 300, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(!t.dragging);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_EDGE_UP);
    // Mid-screen, the letter drags as before.
    down(&t, 960, 300);
    t.edges = t.drag_ok = true;
    CHECK(max_gesture_feed(&t, PRO_TOUCH_ONE, 960, 200, &tx, &ty) == MAX_GESTURE_DRAG);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
}

static void test_sideways_still_pages(void)
{
    CHECK(edge_contact(true, false, 960, 240, 800, 250) == MAX_GESTURE_NEXT);
    CHECK(edge_contact(true, false, 960, 240, 1100, 230) == MAX_GESTURE_PREV);
}

// DOWN clears edges, as it clears the band.
static void test_down_clears_edges(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    down(&t, 960, 400);
    t.edges = true;
    lift(&t, &tx, &ty);
    down(&t, 960, 400);
    CHECK(!t.edges);
    CHECK(one(&t, 960, 300) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
}

int main(void)
{
    test_tap();
    test_down_once_per_contact();
    test_drag_back_is_no_tap();
    test_swipe();
    test_swipe_starts_on_the_cells();
    test_page_band();
    test_no_band();
    test_down_clears_the_band();
    test_vertical_drag();
    test_second_finger_and_failed_read();
    test_failed_reads_in_a_row_cancel();
    test_lift_with_nothing_down();
    test_drag_scrolls();
    test_drag_needs_ok();
    test_sideways_first_never_drags();
    test_down_clears_drag_ok();
    test_drag_cancelled_by_a_second_finger();
    test_edge_up_from_bottom();
    test_edge_down_from_top();
    test_edge_needs_flag();
    test_edge_band_beats_drag();
    test_sideways_still_pages();
    test_down_clears_edges();
    printf("test_max_gesture: %d checks passed\n", checks);
    return 0;
}
