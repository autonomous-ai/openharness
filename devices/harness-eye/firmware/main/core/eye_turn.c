#include "core/eye_turn.h"

#include <stddef.h>

// A 180° turn of a packed buffer is its pixel order reversed: pixel i swaps with pixel n-1-i, n/2 swaps in all.
void eye_turn_180(uint8_t *px, unsigned w, unsigned h, unsigned bytes_per_px)
{
    size_t n = (size_t)w * h;
    for (size_t i = 0; i < n / 2; i++) {
        uint8_t *a = px + i * bytes_per_px, *b = px + (n - 1 - i) * bytes_per_px;
        for (unsigned k = 0; k < bytes_per_px; k++) {
            uint8_t t = a[k];
            a[k] = b[k];
            b[k] = t;
        }
    }
}
