// Stub: the rule comes with the next commit.
#include "max_land.h"

max_land_t max_land_wait(max_land_take_t take, void *ctx, uint32_t *waited_ms)
{
    (void)take;
    (void)ctx;
    *waited_ms = 0;
    return MAX_LAND_LOST;
}
