// The lens check (core/eye_lens.h) on synthetic 320 x 240 frames: dark, covered, clear, a dim room, and the strict
// dark bound, each with the measures it was judged on.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

#include "core/eye_lens.h"

#define W 320
#define H 240

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

static uint16_t frame[W * H];
static uint8_t luma, spread;   // the last judgment's measures

static eye_seen_t judge(void) { return eye_lens_judge(frame, W, H, &luma, &spread); }

static uint16_t rgb(unsigned r8, unsigned g8, unsigned b8)
{
    return (uint16_t)(((r8 >> 3) << 11) | ((g8 >> 2) << 5) | (b8 >> 3));
}

// A grey of level v; its luma is exactly v when v is a multiple of 8 (the header's rule).
static uint16_t grey(unsigned v) { return rgb(v, v, v); }

// The header's measure of one pixel.
static unsigned luma_of(uint16_t px)
{
    const unsigned r = (px >> 11) << 3, g = ((px >> 5) & 0x3f) << 2, b = (px & 0x1f) << 3;
    return (77 * r + 150 * g + 29 * b) >> 8;
}

// The greyest pixel whose luma is exactly l (0..255), so a frame can sit at any level, not only multiples of 8.
static uint16_t at_luma(unsigned l)
{
    uint16_t best = 0;
    unsigned best_tint = ~0u;
    for (unsigned px = 0; px <= 0xffff; px++) {
        if (luma_of((uint16_t)px) != l) continue;
        const int r = (int)((px >> 11) << 3), g = (int)(((px >> 5) & 0x3f) << 2), b = (int)((px & 0x1f) << 3);
        const unsigned tint = (unsigned)(abs(r - g) + abs(g - b));
        if (tint < best_tint) {
            best_tint = tint;
            best = (uint16_t)px;
        }
    }
    CHECK(best_tint != ~0u && luma_of(best) == l);
    return best;
}

// 4 x 4 squares at luma l - 8 and l + 8, so the samples (every 4th pixel of every 4th row) see both in equal number:
// mean luma exactly l, and a spread of 8, the texture of a real scene rather than a covered lens.
static void textured(unsigned l)
{
    const uint16_t lo = at_luma(l - 8), hi = at_luma(l + 8);
    for (unsigned y = 0; y < H; y++)
        for (unsigned x = 0; x < W; x++) frame[y * W + x] = ((x / 4 + y / 4) & 1) ? hi : lo;
}

static void fill(uint16_t px)
{
    for (unsigned i = 0; i < W * H; i++) frame[i] = px;
}

static void black(void)
{
    fill(0);
    CHECK(judge() == EYE_SEEN_COVERED);
    CHECK(luma == 0 && spread == 0);
}

// Near-black grey 8 with its green moved a step either way at random: luma 8 +/- 2.
static void black_with_noise(void)
{
    srand(5162);
    for (unsigned i = 0; i < W * H; i++) {
        unsigned g6 = 2 + (unsigned)(rand() % 3) - 1;   // 1, 2 or 3
        frame[i] = (uint16_t)((1u << 11) | (g6 << 5) | 1u);
    }
    CHECK(judge() == EYE_SEEN_COVERED);
    CHECK(luma < EYE_DARK_LUMA && spread < EYE_FLAT_SPREAD);   // the measures are the ones judged
}

// Lights off: mean luma 8 with a scene's texture is dark, not covered.
static void dark_textured(void)
{
    textured(8);
    CHECK(judge() == EYE_SEEN_DARK);
    CHECK(luma == 8 && spread == 8);
}

// A normal dim room: the bench measured mean luma 25 on a usable photo. It is sent.
static void dim_room(void)
{
    textured(25);
    CHECK(judge() == EYE_SEEN_CLEAR);
    CHECK(luma == 25 && spread == 8);   // a clear frame's spread is measured too, for the log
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
    CHECK(judge() == EYE_SEEN_CLEAR);
}

// Bright and flat is never covered.
static void mid_grey(void)
{
    fill(grey(128));
    CHECK(judge() == EYE_SEEN_CLEAR);
    CHECK(luma == 128 && spread == 0);
}

// The dark bound is strict: a mean luma of exactly EYE_DARK_LUMA is clear, one level under is not.
static void dark_bound(void)
{
    fill(at_luma(EYE_DARK_LUMA));
    CHECK(judge() == EYE_SEEN_CLEAR && luma == EYE_DARK_LUMA);
    fill(at_luma(EYE_DARK_LUMA - 1));
    CHECK(judge() != EYE_SEEN_CLEAR && luma == EYE_DARK_LUMA - 1);
}

int main(void)
{
    black();
    black_with_noise();
    dark_textured();
    dim_room();
    test_pattern();
    mid_grey();
    dark_bound();
    printf("test_eye_lens: %d checks passed\n", checks);
    return 0;
}
