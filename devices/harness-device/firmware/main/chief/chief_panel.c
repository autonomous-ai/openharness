#include "chief_panel.h"

void chief_raster(const ht_scene_t *s, ht_rect_t region, uint16_t *out)
{
    ht_raster(s, region, out);
    for (size_t i = 0, n = (size_t)region.w * region.h; i < n; i++) out[i] = __builtin_bswap16(out[i]);
}
