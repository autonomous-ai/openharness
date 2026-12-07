// One finger to tap or swipe (main/app/max_gesture.c), sample by sample as the touch task polls.
#include <stdio.h>
#include <stdlib.h>

#include "max_gesture.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

static max_gesture_t one(max_gesture_state_t *t, int x, int y)
{
    int tx = -1, ty = -1;
    max_gesture_t g = max_gesture_feed(t, PRO_TOUCH_ONE, x, y, &tx, &ty);
    CHECK(tx == -1 && ty == -1);
    return g;
}

static max_gesture_t lift(max_gesture_state_t *t, int *tx, int *ty)
{
    *tx = *ty = -1;
    return max_gesture_feed(t, PRO_TOUCH_NONE, 0, 0, tx, ty);
}

// Down at (x0, y0), one move to (x1, y1), then the lift.
static max_gesture_t contact(int x0, int y0, int x1, int y1, int *tx, int *ty)
{
    max_gesture_state_t t = {0};
    CHECK(one(&t, x0, y0) == MAX_GESTURE_NONE);
    CHECK(one(&t, x1, y1) == MAX_GESTURE_NONE);
    return lift(&t, tx, ty);
}

static void test_tap(void)
{
    int tx, ty;
    CHECK(contact(500, 240, 510, 250, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(tx == 500 && ty == 240);   // the touch-down point, not the lift
    CHECK(contact(500, 240, 500 + MAX_TAP_PX, 240, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(contact(500, 240, 525, 240, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(tx == -1 && ty == -1);
}

// A drag that comes back near where it started is no tap: the finger left the tap's 24 px on the way.
static void test_drag_back_is_no_tap(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    CHECK(one(&t, 1000, 240) == MAX_GESTURE_NONE);
    CHECK(one(&t, 900, 240) == MAX_GESTURE_NONE);
    CHECK(one(&t, 800, 240) == MAX_GESTURE_NONE);
    CHECK(one(&t, 990, 245) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(tx == -1 && ty == -1);

    // The next contact starts unmoved.
    CHECK(one(&t, 600, 300) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(tx == 600 && ty == 300);
}

static void test_swipe(void)
{
    int tx, ty;
    CHECK(contact(1000, 240, 900, 250, &tx, &ty) == MAX_GESTURE_NEXT);
    CHECK(contact(1000, 240, 1100, 240, &tx, &ty) == MAX_GESTURE_PREV);
    CHECK(contact(1000, 240, 1000 - MAX_SWIPE_PX, 240, &tx, &ty) == MAX_GESTURE_NEXT);
    CHECK(contact(1000, 240, 921, 240, &tx, &ty) == MAX_GESTURE_NONE);   // 79 px
}

static void test_swipe_starts_on_the_cells(void)
{
    int tx, ty;
    CHECK(contact(200, 240, 50, 240, &tx, &ty) == MAX_GESTURE_NONE);     // the app column
    CHECK(contact(1800, 240, 1650, 240, &tx, &ty) == MAX_GESTURE_NONE);  // the right column
    CHECK(contact(MAX_CELLS_X0, 240, MAX_CELLS_X0 + 100, 240, &tx, &ty) == MAX_GESTURE_PREV);
    CHECK(contact(MAX_CELLS_X1 - 1, 240, MAX_CELLS_X1 - 101, 240, &tx, &ty) == MAX_GESTURE_NEXT);
    CHECK(contact(MAX_CELLS_X1, 240, MAX_CELLS_X1 - 100, 240, &tx, &ty) == MAX_GESTURE_NONE);
}

static void test_vertical_drag(void)
{
    int tx, ty;
    CHECK(contact(1000, 100, 1090, 220, &tx, &ty) == MAX_GESTURE_NONE);
}

// Review Focus 1: a second finger cancels the contact until every finger is up; a failed read is not a lift.
static void test_second_finger_and_failed_read(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    CHECK(one(&t, 1000, 240) == MAX_GESTURE_NONE);
    CHECK(max_gesture_feed(&t, PRO_TOUCH_BAD, 0, 0, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(one(&t, 800, 240) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);

    CHECK(one(&t, 600, 300) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_TAP);
    CHECK(tx == 600 && ty == 300);

    max_gesture_state_t e = {0};
    CHECK(one(&e, 1000, 240) == MAX_GESTURE_NONE);
    tx = ty = -1;
    CHECK(max_gesture_feed(&e, PRO_TOUCH_ERROR, 0, 0, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(tx == -1 && ty == -1);
    CHECK(one(&e, 900, 240) == MAX_GESTURE_NONE);
    CHECK(lift(&e, &tx, &ty) == MAX_GESTURE_NEXT);
}

static void test_lift_with_nothing_down(void)
{
    max_gesture_state_t t = {0};
    int tx, ty;
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
    CHECK(lift(&t, &tx, &ty) == MAX_GESTURE_NONE);
}

int main(void)
{
    test_tap();
    test_drag_back_is_no_tap();
    test_swipe();
    test_swipe_starts_on_the_cells();
    test_vertical_drag();
    test_second_finger_and_failed_read();
    test_lift_with_nothing_down();
    printf("test_max_gesture: %d checks passed\n", checks);
    return 0;
}
