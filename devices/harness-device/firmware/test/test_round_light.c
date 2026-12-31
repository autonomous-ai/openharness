// The round dial's light against the Pro's own painting of it at the same size (test_round_light.py makes that one of ph_light.c).
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/home/ph.h"
#include "ui/light/round_light.h"

enum { SIDE = 374, GLASS = 466 };
const uint16_t *pro_picture(uint32_t now, ph_motion_t, int energy, int open);   // SIDE x SIDE, in test_round_light_pro.c
void pro_sent(uint32_t now);
const uint16_t *pro_sent_picture(uint32_t now);
extern bool round_light_test_no_block;

uint16_t ht_rgb(unsigned c) { return (uint16_t)((c >> 8 & 0xF800) | (c >> 5 & 0x7E0) | (c >> 3 & 0x1F)); }

static uint16_t glass[GLASS * GLASS], again[GLASS * GLASS];
static void draw(uint16_t *to, int strip)
{
    for (int y = 0; y < GLASS; y += strip) round_light_raster((round_light_box_t){0, (int16_t)y, GLASS, (int16_t)(GLASS - y < strip ? GLASS - y : strip)}, to + y * GLASS, false);
}

static void channels(uint16_t p, int c[3]) { c[0] = (p >> 11) * 255 / 31; c[1] = (p >> 5 & 63) * 255 / 63; c[2] = (p & 31) * 255 / 31; }

// How far the two are from each other, of 255: point by point, and in how bright they are as a whole.
static void near(const char *name, uint32_t now, const uint16_t *pro)
{
    double square = 0, mean[3] = {0};
    const round_light_box_t at = round_light_box();
    assert(at.x == (GLASS - SIDE) / 2 && at.y == (GLASS - SIDE) / 2 - 4 && at.w == SIDE && at.h == SIDE);
    draw(glass, 24);
    for (int y = 0; y < SIDE; y++) for (int x = 0; x < SIDE; x++) {
        int a[3], b[3];
        channels(glass[(y + at.y) * GLASS + x + at.x], a);
        channels(pro[y * SIDE + x], b);
        for (int k = 0; k < 3; k++) { square += (a[k] - b[k]) * (a[k] - b[k]); mean[k] += a[k] - b[k]; }
    }
    const double off = sqrt(square / (3.0 * SIDE * SIDE));
    if (off > 5 || fabs(mean[0]) + fabs(mean[1]) + fabs(mean[2]) > 1.5 * SIDE * SIDE) {
        printf("%s at %u: %.2f off, mean %.2f %.2f %.2f\n", name, now, off, mean[0] / SIDE / SIDE, mean[1] / SIDE / SIDE, mean[2] / SIDE / SIDE);
        exit(1);
    }
    for (int i = 0; i < GLASS * GLASS; i++) {   // and nothing outside its place
        const int x = i % GLASS - at.x, y = i / GLASS - at.y;
        if (x < 0 || y < 0 || x >= SIDE || y >= SIDE) assert(glass[i] == ht_rgb(0x03060B));
    }
}

int main(void)
{
    static const struct { const char *name; ph_motion_t motion; int energy, open; uint32_t ms; } TALK[] = {
        {"rest", PH_LIGHT_IDLE, 0, 0, 900}, {"they speak", PH_LIGHT_LISTEN, 95, 100, 700}, {"their time runs out", PH_LIGHT_LISTEN, 0, 30, 700},
        {"he thinks", PH_LIGHT_THINK, 0, 0, 900}, {"he speaks", PH_LIGHT_SPEAK, 60, 100, 700}, {"rest again", PH_LIGHT_IDLE, 0, 0, 900}};
    assert(!round_light_ready());
    round_light_test_no_block = getenv("NO_BLOCK") != NULL;
    assert(round_light_take() && round_light_take());
    assert(round_light_fast() == !round_light_test_no_block);
    round_light_make();
    assert(round_light_ready());

    // A talk, picture by picture, and so each way from one state to the next, where two colours are mixed.
    uint32_t now = 100000;
    for (size_t n = 0; n < sizeof TALK / sizeof *TALK; n++)
        for (const uint32_t end = now + TALK[n].ms; now < end; now += 50) {
            const uint16_t *pro = pro_picture(now, TALK[n].motion, TALK[n].energy, TALK[n].open);
            ph_light(NULL, now, TALK[n].motion, TALK[n].energy, TALK[n].open);
            ph_light_paint();
            near(TALK[n].name, now, pro);
        }

    // However the glass is cut, it is the same picture.
    memcpy(again, glass, sizeof glass);
    for (int strip = 1; strip <= GLASS; strip = strip * 3 + 1) {
        memset(glass, 0x55, sizeof glass);
        draw(glass, strip);
        assert(!memcmp(glass, again, sizeof glass));
    }
    srand(1);
    static uint16_t part[GLASS * GLASS];
    for (int n = 0; n < 400; n++) {
        const int x = rand() % GLASS, y = rand() % GLASS, w = 1 + rand() % (GLASS - x), h = 1 + rand() % (GLASS - y);
        const bool swap = n & 1;
        round_light_raster((round_light_box_t){(int16_t)x, (int16_t)y, (int16_t)w, (int16_t)h}, part, swap);
        for (int i = 0; i < w * h; i++) {
            const uint16_t p = again[(y + i / w) * GLASS + x + i % w];
            assert(part[i] == (swap ? (uint16_t)(p << 8 | p >> 8) : p));
        }
    }

    // Asked for the same again, it is the same picture; a moment later it is another.
    const unsigned was = round_light_picture();
    ph_light(NULL, now - 50, PH_LIGHT_IDLE, 0, 0);
    ph_light_paint();
    assert(round_light_picture() == was);
    ph_light(NULL, now, PH_LIGHT_IDLE, 0, 0);
    ph_light_paint();
    assert(round_light_picture() != was);

    // Sent: green at once, and it leaves by the top.
    ph_sent_light(NULL, now += 50, 0);
    ph_light_paint();
    ph_sent_light(NULL, now += 160, 160);
    ph_light_paint();
    pro_sent(now - 160);
    near("sent", now, pro_sent_picture(now));
    ph_sent_light(NULL, now += CHIEF_SENT_MS - 161, CHIEF_SENT_MS - 1);
    ph_light_paint();
    assert(round_light_box().y + SIDE < 0);
    draw(glass, 24);
    for (int i = 0; i < GLASS * GLASS; i++) assert(glass[i] == ht_rgb(0x03060B));
    printf("round light: ok%s\n", round_light_test_no_block ? ", without its block" : "");
    return 0;
}
