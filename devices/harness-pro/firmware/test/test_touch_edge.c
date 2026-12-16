// touch_edge.c (#5567): the GT911's edge stretch on the Pro's module undone. The table here is the hardware team's
// measurement (where the chip reports a finger that is really at TRUE_AT), written out again so the code's constants
// are checked against it.
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>

#include "display/touch_edge.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

enum { POINTS = 7, TOP = 719 };
static const int TRUE_AT[POINTS] = { 0, 36, 198, 360, 522, 684, TOP };
static const int REPORTED_X[POINTS] = { 0, 7, 198, 360, 522, 713, TOP };
static const int REPORTED_Y[POINTS] = { 0, 12, 198, 360, 522, 708, TOP };

static int fixed_x(uint8_t config, int x)
{
    int y = 360;
    touch_edge_correct(config, &x, &y);
    CHECK(y == 360);   // the axes are corrected apart: y 360 is in the middle band
    return x;
}
static int fixed_y(uint8_t config, int y)
{
    int x = 360;
    touch_edge_correct(config, &x, &y);
    CHECK(x == 360);
    return y;
}

// Each measured point: the chip's report maps back to the finger's place, within 1 px.
static void table_points(void)
{
    for (int i = 0; i < POINTS; i++) {
        CHECK(abs(fixed_x(TOUCH_EDGE_CONFIG, REPORTED_X[i]) - TRUE_AT[i]) <= 1);
        CHECK(abs(fixed_y(TOUCH_EDGE_CONFIG, REPORTED_Y[i]) - TRUE_AT[i]) <= 1);
    }
    // the example in #5567: a finger at y 684 reads about 708
    CHECK(fixed_y(TOUCH_EDGE_CONFIG, 708) == 684);
}

// Over the whole glass: never going back, always on the glass, and the measured middle band left as it is.
static void monotonic_on_glass(void)
{
    int last_x = 0, last_y = 0;
    for (int v = 0; v <= TOP; v++) {
        const int x = fixed_x(TOUCH_EDGE_CONFIG, v), y = fixed_y(TOUCH_EDGE_CONFIG, v);
        CHECK(x >= last_x && y >= last_y);
        CHECK(x >= 0 && x <= TOP && y >= 0 && y <= TOP);
        if (v >= 198 && v <= 522) CHECK(x == v && y == v);
        last_x = x;
        last_y = y;
    }
    CHECK(fixed_x(TOUCH_EDGE_CONFIG, 0) == 0 && fixed_x(TOUCH_EDGE_CONFIG, TOP) == TOP);
    CHECK(fixed_y(TOUCH_EDGE_CONFIG, 0) == 0 && fixed_y(TOUCH_EDGE_CONFIG, TOP) == TOP);
    // the edges are pulled in: a report near an edge is a finger further in
    CHECK(fixed_x(TOUCH_EDGE_CONFIG, 700) < 700 && fixed_x(TOUCH_EDGE_CONFIG, 20) > 20);
    CHECK(fixed_y(TOUCH_EDGE_CONFIG, 700) < 700 && fixed_y(TOUCH_EDGE_CONFIG, 20) > 20);
}

// A value past the glass is held to its edge, never left off it.
static void clamped_to_glass(void)
{
    const int past[] = { INT_MIN, -720, -1, 720, 1000, INT_MAX };
    for (unsigned i = 0; i < sizeof past / sizeof past[0]; i++) {
        const int want = past[i] < 0 ? 0 : TOP;
        CHECK(fixed_x(TOUCH_EDGE_CONFIG, past[i]) == want && fixed_y(TOUCH_EDGE_CONFIG, past[i]) == want);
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
    clamped_to_glass();
    other_config_untouched();
    printf("test_touch_edge: %d checks passed\n", checks);
    return 0;
}
