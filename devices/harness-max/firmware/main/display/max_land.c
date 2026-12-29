// The wait for an in-flight PPA turn (see max_land.h).
#include "max_land.h"

max_land_t max_land_wait(max_land_take_t take, void *ctx)
{
    if (take(ctx, MAX_LAND_MS)) return MAX_LAND_LANDED;
    return take(ctx, MAX_LAND_GRACE_MS) ? MAX_LAND_LATE : MAX_LAND_LOST;
}
