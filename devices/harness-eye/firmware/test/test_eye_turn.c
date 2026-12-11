// The 180° turn (core/eye_turn.h) on asymmetric frames: every pixel's bytes come from a hash of (x, y, byte), so no
// two pixels are alike and no frame is its own turn.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "core/eye_turn.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

static uint8_t byte_at(unsigned x, unsigned y, unsigned k)
{
    uint32_t v = x * 0x9E3779B1u ^ (y + 1) * 0x85EBCA77u ^ (k + 1) * 0xC2B2AE3Du;
    v ^= v >> 15;
    v *= 0x2C1B3C6Du;
    v ^= v >> 13;
    return (uint8_t)v;
}

static uint8_t *make(unsigned w, unsigned h, unsigned bpp)
{
    uint8_t *px = malloc((size_t)w * h * bpp);
    CHECK(px != NULL);
    for (unsigned y = 0; y < h; y++)
        for (unsigned x = 0; x < w; x++)
            for (unsigned k = 0; k < bpp; k++) px[((size_t)y * w + x) * bpp + k] = byte_at(x, y, k);
    return px;
}

static const uint8_t *at(const uint8_t *px, unsigned w, unsigned bpp, unsigned x, unsigned y)
{
    return px + ((size_t)y * w + x) * bpp;
}

static void turned_twice_is_itself(unsigned w, unsigned h, unsigned bpp)
{
    uint8_t *px = make(w, h, bpp), *was = make(w, h, bpp);
    eye_turn_180(px, w, h, bpp);
    CHECK(memcmp(px, was, (size_t)w * h * bpp) != 0);
    eye_turn_180(px, w, h, bpp);
    CHECK(memcmp(px, was, (size_t)w * h * bpp) == 0);
    free(px);
    free(was);
}

static void turned_once_maps_corner_to_corner(unsigned w, unsigned h, unsigned bpp)
{
    uint8_t *px = make(w, h, bpp), *was = make(w, h, bpp);
    eye_turn_180(px, w, h, bpp);
    CHECK(memcmp(at(px, w, bpp, 0, 0), at(was, w, bpp, w - 1, h - 1), bpp) == 0);
    CHECK(memcmp(at(px, w, bpp, w - 1, 0), at(was, w, bpp, 0, h - 1), bpp) == 0);
    CHECK(memcmp(at(px, w, bpp, 0, h - 1), at(was, w, bpp, w - 1, 0), bpp) == 0);
    CHECK(memcmp(at(px, w, bpp, w - 1, h - 1), at(was, w, bpp, 0, 0), bpp) == 0);
    for (unsigned y = 0; y < h; y++)
        for (unsigned x = 0; x < w; x++)
            CHECK(memcmp(at(px, w, bpp, x, y), at(was, w, bpp, w - 1 - x, h - 1 - y), bpp) == 0);
    free(px);
    free(was);
}

// A byte-wise reversal of the buffer would also map corner to corner, but give (b, g, r).
static void pixel_bytes_keep_their_order(void)
{
    uint8_t px[2 * 1 * 3] = {10, 20, 30, 40, 50, 60};
    eye_turn_180(px, 2, 1, 3);
    CHECK(px[0] == 40 && px[1] == 50 && px[2] == 60);
    CHECK(px[3] == 10 && px[4] == 20 && px[5] == 30);
}

static void odd_centre_stays(unsigned bpp)
{
    uint8_t *px = make(7, 5, bpp);
    eye_turn_180(px, 7, 5, bpp);
    for (unsigned k = 0; k < bpp; k++) CHECK(at(px, 7, bpp, 3, 2)[k] == byte_at(3, 2, k));
    free(px);
}

int main(void)
{
    static const unsigned sizes[][3] = {{320, 240, 2}, {640, 480, 3}, {7, 5, 2}, {7, 5, 3}};
    for (unsigned i = 0; i < sizeof sizes / sizeof sizes[0]; i++) {
        turned_twice_is_itself(sizes[i][0], sizes[i][1], sizes[i][2]);
        turned_once_maps_corner_to_corner(sizes[i][0], sizes[i][1], sizes[i][2]);
    }
    pixel_bytes_keep_their_order();
    odd_centre_stays(2);
    odd_centre_stays(3);
    printf("test_eye_turn: %d checks passed\n", checks);
    return 0;
}
