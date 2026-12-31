// The round dial's light against the Pro's own painting of it at the same sizes (test_round_light.py makes that one of ph_light.c).
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pod/pod_key.h"
#include "pod/round_light.h"

enum { SIDE = 374, KEY = 232, GLASS = 466 };
const uint16_t *pro_picture(uint32_t now, ph_motion_t, int energy, int open);   // SIDE x SIDE, in pro.c
const uint16_t *pro_key_picture(uint32_t now, ph_motion_t, int energy);         // KEY x KEY
void pro_sent(uint32_t now);
const uint16_t *pro_sent_picture(uint32_t now);
extern size_t round_light_test_blocks[4];

uint16_t ht_rgb(unsigned c) { return (uint16_t)((c >> 8 & 0xF800) | (c >> 5 & 0x7E0) | (c >> 3 & 0x1F)); }

// A scene of this one run.
static ht_scene_t S;
static unsigned on_key;
ht_run_t *pod_own(ht_scene_t *s, int x, int y, int w, int h, const pod_own_t *of)
{
    ht_run_t *r = &s->runs[0];
    *r = (ht_run_t){.x = (int16_t)x, .y = (int16_t)y, .w = (int16_t)w, .pro_height = (int16_t)h, .bitmap = {.asset = of}};
    s->count = 1;
    return r;
}
void pod_key_nothing(ht_scene_t *s) { pod_own(s, 0, 0, 0, 0, NULL); }
void pod_key_light(ht_scene_t *s, int cx, int cy, const ht_pro_bitmap_t *b, unsigned much)
{
    assert(cx == 100 && cy == 120 && b->width == KEY && b->height == KEY);
    s->runs[0].bitmap.revision = b->revision;
    on_key = much;
}

static uint16_t glass[GLASS * GLASS], again[GLASS * GLASS];
static void draw(ht_rect_t clip, uint16_t *to)
{
    const ht_run_t *r = &S.runs[0];
    for (int i = 0; i < clip.w * clip.h; i++) to[i] = ht_rgb(0x03060B);
    ((const pod_own_t *)r->bitmap.asset)->raster(r, clip, to);
}
static void strips(int strip)
{
    for (int y = 0; y < GLASS; y += strip) draw((ht_rect_t){0, (int16_t)y, GLASS, (int16_t)(GLASS - y < strip ? GLASS - y : strip)}, glass + y * GLASS);
}

static void channels(uint16_t p, int c[3]) { c[0] = (p >> 11) * 255 / 31; c[1] = (p >> 5 & 63) * 255 / 63; c[2] = (p & 31) * 255 / 31; }

// How far the two are from each other, of 255: point by point, and in how bright they are as a whole.
static void near(const char *name, uint32_t now, const uint16_t *pro, const uint16_t *is, int row, int side)
{
    double square = 0, mean[3] = {0};
    for (int y = 0; y < side; y++) for (int x = 0; x < side; x++) {
        int a[3], b[3];
        channels(is[y * row + x], a);
        channels(pro[y * side + x], b);
        for (int k = 0; k < 3; k++) { square += (a[k] - b[k]) * (a[k] - b[k]); mean[k] += a[k] - b[k]; }
    }
    const double off = sqrt(square / (3.0 * side * side));
    if (off > (side == KEY ? 8 : 5) || fabs(mean[0]) + fabs(mean[1]) + fabs(mean[2]) > 1.5 * side * side) {
        printf("%s at %u, %d: %.2f off, mean %.2f %.2f %.2f\n", name, now, side, off, mean[0] / side / side, mean[1] / side / side, mean[2] / side / side);
        exit(1);
    }
}
static void near_glass(const char *name, uint32_t now, const uint16_t *pro)
{
    const ht_run_t *r = &S.runs[0];
    assert(r->x == (GLASS - SIDE) / 2 && r->y == (GLASS - SIDE) / 2 - 4 && r->w == SIDE && r->pro_height == SIDE);
    strips(24);
    near(name, now, pro, glass + r->y * GLASS + r->x, GLASS, SIDE);
}
static void near_key(const char *name, uint32_t now, const uint16_t *pro)
{
    static uint16_t key[KEY * KEY];
    for (int y = 0; y < KEY; y++) round_light_key_row(key + y * KEY, y, 0, KEY);
    near(name, now, pro, key, KEY, KEY);
    uint16_t some[KEY];
    round_light_key_row(some, 90, 31, 77);
    assert(!memcmp(some + 31, key + 90 * KEY + 31, (77 - 31) * sizeof *some));
}

int main(int argc, char **argv)
{
    static const struct { const char *name; ph_motion_t motion; int energy, open; uint32_t ms; } TALK[] = {
        {"rest", PH_LIGHT_IDLE, 0, 0, 900}, {"they speak", PH_LIGHT_LISTEN, 95, 100, 700}, {"their time runs out", PH_LIGHT_LISTEN, 0, 30, 700},
        {"he thinks", PH_LIGHT_THINK, 0, 0, 900}, {"he speaks", PH_LIGHT_SPEAK, 60, 100, 700}, {"rest again", PH_LIGHT_IDLE, 0, 0, 900}};
    ph_light(&S, 1000, PH_LIGHT_IDLE, 0, 0);
    ph_light_paint();
    assert(!round_light_ready() && !S.runs[0].w);   // not there yet, and nothing is drawn
    // What is free inside the chip: as the round dial had it with Chief's sound (31 Dec: 140 KB, no more than 57,344 in one block), too little, or nothing.
    static const struct { const char *name; size_t blocks[4]; int inside; } FREE[] = {
        {"as on the board", {57344, 31744, 20480, 16384}, 4}, {"with one piece outside", {57344, 8192, 0, 0}, 3}, {"all outside", {0}, 0}};
    const int inside = argc > 1 ? atoi(argv[1]) : 0;
    memcpy(round_light_test_blocks, FREE[inside].blocks, sizeof FREE[inside].blocks);
    assert(round_light_take() && round_light_take());
    assert(round_light_inside() == FREE[inside].inside);
    round_light_make();
    assert(round_light_ready());

    // A talk, picture by picture, and so each way from one state to the next, where two colours are mixed.
    uint32_t now = 100000;
    for (size_t n = 0; n < sizeof TALK / sizeof *TALK; n++)
        for (const uint32_t end = now + TALK[n].ms; now < end; now += 50) {
            const uint16_t *pro = pro_picture(now, TALK[n].motion, TALK[n].energy, TALK[n].open);
            ph_light(&S, now, TALK[n].motion, TALK[n].energy, TALK[n].open);
            ph_light_paint();
            near_glass(TALK[n].name, now, pro);
        }

    // However the glass is cut, it is the same picture.
    memcpy(again, glass, sizeof glass);
    for (int strip = 1; strip <= GLASS; strip = strip * 3 + 1) {
        memset(glass, 0x55, sizeof glass);
        strips(strip);
        assert(!memcmp(glass, again, sizeof glass));
    }
    srand(1);
    static uint16_t part[GLASS * GLASS];
    for (int n = 0; n < 400; n++) {
        const int x = rand() % GLASS, y = rand() % GLASS, w = 1 + rand() % (GLASS - x), h = 1 + rand() % (GLASS - y);
        draw((ht_rect_t){(int16_t)x, (int16_t)y, (int16_t)w, (int16_t)h}, part);
        for (int i = 0; i < w * h; i++) assert(part[i] == again[(y + i / w) * GLASS + x + i % w]);
    }

    // On its way back after a Sent there is less of it, down to next to nothing.
    unsigned long was = ~0ul;
    for (int much = 254; much > 0; much -= 84) {
        unsigned long all = 0;
        S.runs[0].radius = (uint8_t)much;
        strips(24);
        for (int i = 0; i < GLASS * GLASS; i++) all += glass[i] >> 5 & 63;
        assert(all < was);
        was = all;
    }

    // Asked for the same again, it is the same run; a moment later it is another.
    ph_light(&S, now, PH_LIGHT_IDLE, 0, 0);
    const ht_run_t one = S.runs[0];
    ph_light(&S, now, PH_LIGHT_IDLE, 0, 0);
    assert(!memcmp(&one, &S.runs[0], sizeof one));
    ph_light(&S, now + 50, PH_LIGHT_IDLE, 0, 0);
    assert(memcmp(&one, &S.runs[0], sizeof one));

    // On a key: they talk, and its agent.
    for (int n = 0; n < 24; n++, now += 50) {
        const ph_motion_t motion = n < 12 ? PH_LIGHT_LISTEN : PH_LIGHT_SPEAK;
        const uint16_t *pro = pro_key_picture(now, motion, 10 + 3 * n);
        ph_line_light(&S, 100, 120, 200, now, motion, 10 + 3 * n);
        ph_light_paint();
        assert(on_key == 200);
        near_key("on a key", now, pro);
    }

    // Sent: green at once, and it leaves by the top.
    pro_picture(now, PH_LIGHT_IDLE, 0, 0);
    ph_light(&S, now, PH_LIGHT_IDLE, 0, 0);
    ph_light_paint();
    pro_sent(now += 50);
    ph_sent_light(&S, now, 0);
    ph_light_paint();
    now += 160;
    ph_sent_light(&S, now, 160);
    ph_light_paint();
    near_glass("sent", now, pro_sent_picture(now));
    ph_sent_light(&S, now += CHIEF_SENT_MS - 161, CHIEF_SENT_MS - 1);
    assert(S.runs[0].y + SIDE < 0);
    printf("round light: ok, %s\n", FREE[inside].name);
    return 0;
}
