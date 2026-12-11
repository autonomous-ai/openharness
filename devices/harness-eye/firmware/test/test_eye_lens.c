// The lens check (core/eye_lens.h) on synthetic 320 x 240 frames: dark, covered, clear, and the strict dark bound.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

#include "core/eye_lens.h"

#define W 320
#define H 240

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

static uint16_t frame[W * H];

static uint16_t rgb(unsigned r8, unsigned g8, unsigned b8)
{
    return (uint16_t)(((r8 >> 3) << 11) | ((g8 >> 2) << 5) | (b8 >> 3));
}

// A grey of level v; its luma is exactly v when v is a multiple of 8 (the header's rule).
static uint16_t grey(unsigned v) { return rgb(v, v, v); }

static void fill(uint16_t px)
{
    for (unsigned i = 0; i < W * H; i++) frame[i] = px;
}

static void black(void)
{
    fill(0);
    CHECK(eye_lens_judge(frame, W, H) == EYE_SEEN_COVERED);
}

// Near-black grey 8 with its green moved a step either way at random: luma 8 +/- 2.
static void black_with_noise(void)
{
    srand(5162);
    for (unsigned i = 0; i < W * H; i++) {
        unsigned g6 = 2 + (unsigned)(rand() % 3) - 1;   // 1, 2 or 3
        frame[i] = (uint16_t)((1u << 11) | (g6 << 5) | 1u);
    }
    CHECK(eye_lens_judge(frame, W, H) == EYE_SEEN_COVERED);
}

// A checkerboard of luma 8 and 64 (mean 36): dark, but with texture, so not covered. The squares are 4 x 4 so the
// samples (every 4th pixel of every 4th row) see both levels.
static void dark_textured(void)
{
    for (unsigned y = 0; y < H; y++)
        for (unsigned x = 0; x < W; x++) frame[y * W + x] = ((x / 4 + y / 4) & 1) ? grey(64) : grey(8);
    CHECK(eye_lens_judge(frame, W, H) == EYE_SEEN_DARK);
}

// Colour bars over the top two thirds, a grey ramp below.
static void test_pattern(void)
{
    static const uint8_t bars[8][3] = {{255, 255, 255}, {255, 255, 0}, {0, 255, 255}, {0, 255, 0},
                                       {255, 0, 255},   {255, 0, 0},   {0, 0, 255},   {0, 0, 0}};
    for (unsigned y = 0; y < H; y++)
        for (unsigned x = 0; x < W; x++) {
            const uint8_t *b = bars[x * 8 / W];
            frame[y * W + x] = y < H * 2 / 3 ? rgb(b[0], b[1], b[2]) : grey(x * 255 / (W - 1));
        }
    CHECK(eye_lens_judge(frame, W, H) == EYE_SEEN_CLEAR);
}

// Bright and flat is never covered.
static void mid_grey(void)
{
    fill(grey(128));
    CHECK(eye_lens_judge(frame, W, H) == EYE_SEEN_CLEAR);
}

// The dark bound is strict: a mean luma of exactly EYE_DARK_LUMA is clear, one level under is not.
static void dark_bound(void)
{
    _Static_assert(EYE_DARK_LUMA % 8 == 0, "the test's grey needs an exact luma");
    fill(grey(EYE_DARK_LUMA));
    CHECK(eye_lens_judge(frame, W, H) == EYE_SEEN_CLEAR);
    fill(grey(EYE_DARK_LUMA - 8));
    CHECK(eye_lens_judge(frame, W, H) != EYE_SEEN_CLEAR);
}

int main(void)
{
    black();
    black_with_noise();
    dark_textured();
    test_pattern();
    mid_grey();
    dark_bound();
    printf("test_eye_lens: %d checks passed\n", checks);
    return 0;
}
