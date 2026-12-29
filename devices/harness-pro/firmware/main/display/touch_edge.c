#include "touch_edge.h"

enum { POINTS = 7, TOP = 719 };   // TOP: the 720 px glass's last pixel (PRO_DISPLAY_PX - 1)

// Where the chip reports a finger that is really at TRUE_X / TRUE_Y, per axis (touch_edge.h says whose numbers). X's
// last true point is 698, not the glass's edge: the chip saturates at the right edge (a finger ~3.5 mm from it already
// reads 719), so its 719 is the middle of that band.
static const int16_t TRUE_X[POINTS] = { 0, 36, 198, 360, 522, 684, 698 };
static const int16_t TRUE_Y[POINTS] = { 0, 36, 198, 360, 522, 684, TOP };
static const int16_t REPORTED_X[POINTS] = { 0, 11, 205, 365, 527, 717, TOP };
static const int16_t REPORTED_Y[POINTS] = { 0, 14, 201, 361, 525, 713, TOP };

// The report [v] back on the glass: linear between the two measured reports around it, rounded to the nearest pixel.
// Both tables rise, so the map never goes back, and its ends are the axis's first and last true points.
static int unstretch(int v, const int16_t *reported, const int16_t *true_at)
{
    if (v <= 0) return true_at[0];
    if (v >= TOP) return true_at[POINTS - 1];
    int i = 1;
    while (v > reported[i]) i++;   // stops by reported[POINTS - 1], which is TOP
    const int a = reported[i - 1], b = reported[i], ta = true_at[i - 1], tb = true_at[i];
    return ta + ((v - a) * (tb - ta) + (b - a) / 2) / (b - a);
}

void touch_edge_correct(uint8_t config, int *x, int *y)
{
    if (config != TOUCH_EDGE_CONFIG) return;
    *x = unstretch(*x, REPORTED_X, TRUE_X);
    *y = unstretch(*y, REPORTED_Y, TRUE_Y);
}
