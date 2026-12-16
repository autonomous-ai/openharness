#include "touch_edge.h"

enum { POINTS = 7, TOP = 719 };   // TOP: the 720 px glass's last pixel (PRO_DISPLAY_PX - 1)

// Where the chip reports a finger that is really at TOUCH_TRUE_AT, per axis (touch_edge.h says whose numbers).
// The middle three points are identity: the stretch is at the edges alone.
static const int16_t TOUCH_TRUE_AT[POINTS] = { 0, 36, 198, 360, 522, 684, TOP };
static const int16_t TOUCH_REPORTED_X[POINTS] = { 0, 7, 198, 360, 522, 713, TOP };
static const int16_t TOUCH_REPORTED_Y[POINTS] = { 0, 12, 198, 360, 522, 708, TOP };

// The report [v] back on the glass: linear between the two measured reports around it, rounded to the nearest pixel.
// Both tables rise, so the map never goes back, and its ends are the glass's.
static int unstretch(int v, const int16_t *reported)
{
    if (v <= 0) return 0;
    if (v >= TOP) return TOP;
    int i = 1;
    while (v > reported[i]) i++;   // stops by reported[POINTS - 1], which is TOP
    const int a = reported[i - 1], b = reported[i], ta = TOUCH_TRUE_AT[i - 1], tb = TOUCH_TRUE_AT[i];
    return ta + ((v - a) * (tb - ta) + (b - a) / 2) / (b - a);
}

void touch_edge_correct(uint8_t config, int *x, int *y)
{
    if (config != TOUCH_EDGE_CONFIG) return;
    *x = unstretch(*x, TOUCH_REPORTED_X);
    *y = unstretch(*y, TOUCH_REPORTED_Y);
}
