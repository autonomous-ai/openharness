// touch_edge.c (#5567): the GT911's edge stretch on the Pro's module undone. The table here is the hardware team's
// measurement (where the chip reports a finger that is really at TRUE_X / TRUE_Y), written out again so the code's
// constants are checked against it.
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>

#include "display/touch_edge.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

enum { POINTS = 7, TOP = 719, X_EDGE = 698 };
// The 10-run measures (#5613). X's last true point is X_EDGE: past it the chip saturates at 719 (a finger ~3.5 mm from
// the right edge reads 719), so 719 maps to the middle of that band.
static const int TRUE_X[POINTS] = { 0, 36, 198, 360, 522, 684, X_EDGE };
static const int TRUE_Y[POINTS] = { 0, 36, 198, 360, 522, 684, TOP };
static const int REPORTED_X[POINTS] = { 0, 11, 205, 365, 527, 717, TOP };
static const int REPORTED_Y[POINTS] = { 0, 14, 201, 361, 525, 713, TOP };

static int fixed_x(uint8_t config, int x)
{
    int y = config == TOUCH_EDGE_CONFIG ? 361 : 360;   // the chip's report for a finger at y 360
    touch_edge_correct(config, &x, &y);
    CHECK(y == 360);   // the axes are corrected apart
    return x;
}
static int fixed_y(uint8_t config, int y)
{
    int x = config == TOUCH_EDGE_CONFIG ? 365 : 360;   // the chip's report for a finger at x 360
    touch_edge_correct(config, &x, &y);
    CHECK(x == 360);
    return y;
}

// What the chip reports for a finger at [t]: linear between the measured points.
static int report(int t, const int *true_at, const int *reported)
{
    int i = 1;
    while (t > true_at[i]) i++;
    const int a = true_at[i - 1], b = true_at[i], ra = reported[i - 1], rb = reported[i];
    return ra + ((t - a) * (rb - ra) + (b - a) / 2) / (b - a);
}

// Each measured point: the chip's report maps back to the finger's place, within 1 px.
static void table_points(void)
{
    for (int i = 0; i < POINTS; i++) {
        CHECK(abs(fixed_x(TOUCH_EDGE_CONFIG, REPORTED_X[i]) - TRUE_X[i]) <= 1);
        CHECK(abs(fixed_y(TOUCH_EDGE_CONFIG, REPORTED_Y[i]) - TRUE_Y[i]) <= 1);
    }
    // the right edge saturates: the chip's 719 is a finger at X_EDGE, its 717 one at 684
    CHECK(fixed_x(TOUCH_EDGE_CONFIG, TOP) == X_EDGE && fixed_x(TOUCH_EDGE_CONFIG, 717) == 684);
    CHECK(fixed_y(TOUCH_EDGE_CONFIG, TOP) == TOP && fixed_y(TOUCH_EDGE_CONFIG, 713) == 684);
}

// A finger, as the chip reports it, comes back within one pixel between 36 and 684: the map and the measure round to
// whole pixels. In the edge bands the chip squeezes the glass into fewer reports (x 0-36 into 11, past 684 into 3 on X
// and 6 on Y), so a finger there comes back within half that squeeze, 3 pixels at most. Past x 698 the chip reports 719
// for every finger, which comes back at 698: the right-most 21 pixels cannot be told apart, and a tap target wholly
// inside them could not be hit.
static void round_trip_within_a_pixel(void)
{
    for (int t = 0; t <= TOP; t++) {
        const int tolerance = t < 36 || t > 684 ? 3 : 1;
        CHECK(abs(fixed_y(TOUCH_EDGE_CONFIG, report(t, TRUE_Y, REPORTED_Y)) - t) <= tolerance);
        if (t <= X_EDGE) CHECK(abs(fixed_x(TOUCH_EDGE_CONFIG, report(t, TRUE_X, REPORTED_X)) - t) <= tolerance);
    }
}

// Over the whole glass: never going back, always on the glass, and the middle band within its measured few pixels.
static void monotonic_on_glass(void)
{
    int last_x = 0, last_y = 0;
    for (int v = 0; v <= TOP; v++) {
        const int x = fixed_x(TOUCH_EDGE_CONFIG, v), y = fixed_y(TOUCH_EDGE_CONFIG, v);
        CHECK(x >= last_x && y >= last_y);
        CHECK(x >= 0 && x <= X_EDGE && y >= 0 && y <= TOP);
        if (v >= 205 && v <= 522) CHECK(abs(x - v) <= 7 && abs(y - v) <= 3);
        last_x = x;
        last_y = y;
    }
    CHECK(fixed_x(TOUCH_EDGE_CONFIG, 0) == 0 && fixed_x(TOUCH_EDGE_CONFIG, TOP) == X_EDGE);
    CHECK(fixed_y(TOUCH_EDGE_CONFIG, 0) == 0 && fixed_y(TOUCH_EDGE_CONFIG, TOP) == TOP);
    // the edges are pulled in: a report near an edge is a finger further in
    CHECK(fixed_x(TOUCH_EDGE_CONFIG, 700) < 700 && fixed_x(TOUCH_EDGE_CONFIG, 20) > 20);
    CHECK(fixed_y(TOUCH_EDGE_CONFIG, 700) < 700 && fixed_y(TOUCH_EDGE_CONFIG, 20) > 20);
}

// A value past the glass is held to its axis's last true point, never left off it.
static void clamped_to_glass(void)
{
    const int past[] = { INT_MIN, -720, -1, 720, 1000, INT_MAX };
    for (unsigned i = 0; i < sizeof past / sizeof past[0]; i++) {
        CHECK(fixed_x(TOUCH_EDGE_CONFIG, past[i]) == (past[i] < 0 ? 0 : X_EDGE));
        CHECK(fixed_y(TOUCH_EDGE_CONFIG, past[i]) == (past[i] < 0 ? 0 : TOP));
    }
}

// Another config (a re-tuned module, or another chip) is not corrected: its report passes as it is.
static void other_config_untouched(void)
{
    const uint8_t others[] = { 0x00, 0x42, 0x44, 0xFF };
    for (unsigned i = 0; i < sizeof others; i++)
        for (int v = -5; v <= TOP + 5; v++) CHECK(fixed_x(others[i], v) == v && fixed_y(others[i], v) == v);
}

int main(void)
{
    table_points();
    monotonic_on_glass();
    round_trip_within_a_pixel();
    clamped_to_glass();
    other_config_untouched();
    printf("test_touch_edge: %d checks passed\n", checks);
    return 0;
}
