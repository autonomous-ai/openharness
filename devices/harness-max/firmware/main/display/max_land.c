// The wait for an in-flight PPA turn (see max_land.h).
#include "max_land.h"

max_land_t max_land_wait(max_land_take_t take, void *ctx, uint32_t *waited_ms)
{
    *waited_ms = 0;
    if (take(ctx, MAX_LAND_MS)) return MAX_LAND_LANDED;
    *waited_ms = MAX_LAND_MS;
    if (take(ctx, MAX_LAND_GRACE_MS)) return MAX_LAND_LATE;
    *waited_ms = MAX_LAND_MS + MAX_LAND_GRACE_MS;
    return MAX_LAND_LOST;
}
