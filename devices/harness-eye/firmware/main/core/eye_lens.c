#include "core/eye_lens.h"

#define STEP 4   // every 4th pixel of every 4th row

static unsigned luma(uint16_t px)
{
    unsigned r = (px >> 11) << 3, g = ((px >> 5) & 0x3f) << 2, b = (px & 0x1f) << 3;
    return (77 * r + 150 * g + 29 * b) >> 8;   // BT.601; the weights sum to 256
}

eye_seen_t eye_lens_judge(const uint16_t *rgb565, unsigned w, unsigned h)
{
    uint32_t sum = 0, n = 0;
    for (unsigned y = 0; y < h; y += STEP)
        for (unsigned x = 0; x < w; x += STEP) {
            sum += luma(rgb565[y * w + x]);
            n++;
        }
    // Compared as sums, not means, so the bound is exact: a mean of exactly EYE_DARK_LUMA is not dark.
    if (sum >= (uint32_t)EYE_DARK_LUMA * n) return EYE_SEEN_CLEAR;
    unsigned mean = sum / n;
    uint32_t spread = 0;
    for (unsigned y = 0; y < h; y += STEP)
        for (unsigned x = 0; x < w; x += STEP) {
            unsigned l = luma(rgb565[y * w + x]);
            spread += l > mean ? l - mean : mean - l;
        }
    return spread < (uint32_t)EYE_FLAT_SPREAD * n ? EYE_SEEN_COVERED : EYE_SEEN_DARK;
}
