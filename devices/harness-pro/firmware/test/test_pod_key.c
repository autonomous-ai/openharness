// Live's keys as they are laid into a picture (pod_key.c): that a key stays in its place, what its lamp, a figure and the ring do to its glass, and that nothing is there before it is
// unpacked. How all of Live is put together of them is test_ph_views.c's, and the pictures themselves are golden.sh's.
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/pod_draw.h"
#include "pod/pod_key.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)
enum { G = 720, X = 244, Y = 288, CX = X + POD_KEY_W / 2, CY = Y + POD_KEY_FACE, RIM = 0 };   // the place in the middle of the glass
static const char *const ENGINES[] = {"claude", "codex", "muse", "fo", "cursor", "nobody-knows-it"};
static ht_scene_t S;
static uint16_t plate[G * G], one[G * G], two[G * G];

static void begin(void) { ht_scene_clear(&S, 0xF81F); pod_key_plate(&S, 0, G, 0); }
static void paint(uint16_t *out) { ht_raster(&S, (ht_rect_t){0, 0, G, G}, out); }
static int in_red(uint16_t p) { return (p >> 11) * 255 / 31; }
static int in_green(uint16_t p) { return (p >> 5 & 63) * 255 / 63; }
static int in_blue(uint16_t p) { return (p & 31) * 255 / 31; }
static int far(uint16_t a, uint16_t b)   // the most that one of their colours differs by
{
    const int r = abs(in_red(a) - in_red(b)), g = abs(in_green(a) - in_green(b)), l = abs(in_blue(a) - in_blue(b));
    return r > g ? (r > l ? r : l) : g > l ? g : l;
}
static bool inside(int x, int y) { return x >= X + RIM && x < X + POD_KEY_W - RIM && y >= Y + RIM && y < Y + POD_KEY_H - RIM; }

static void nothing_before_it_is_unpacked(void)
{
    CHECK(!pod_key_ready());
    pod_key_unpack();
    CHECK(pod_key_ready());
    begin();
    CHECK(S.count == 1);
    paint(plate);
    for (int i = 0; i < G * G; i++) CHECK(plate[i] != 0xF81F);
}

// The plate's middle row of keys is what a row shows on its way: the plate is laid by rows, and any of them at any place.
static void the_plate_is_laid_by_rows(void)
{
    ht_scene_clear(&S, 0xF81F);
    pod_key_plate(&S, 100, 200, 300);
    pod_key_plate(&S, 100, 0, 300);
    CHECK(S.count == 2);
    paint(one);
    for (int y = 0; y < G; y++) for (int x = 0; x < G; x++) CHECK(one[y * G + x] == (y >= 100 && y < 300 ? plate[(y + 200) * G + x] : 0xF81F));
}

// Whatever it shows, a key is two runs and stays within its place, so that the next one is never drawn for it.
static void a_key_keeps_to_its_place(void)
{
    static const uint8_t DOWN[] = {0, 8, 15, 15}, GREEN[] = {0, 1, 128, 254, 255};
    for (int depth = POD_KEY_UP; depth <= POD_KEY_RING; depth++) for (int g = 0; g < 5; g++) for (int lamp = 0; lamp < POD_KEY_LAMPS; lamp += 5) {
        begin();
        CHECK(pod_key(&S, X, Y, depth, GREEN[g], lamp, false) == DOWN[depth] && S.count == 3);
        const pod_key_t k = pod_key_read(&S, X, Y);
        CHECK(k.depth == (pod_key_depth_t)(depth == POD_KEY_RING && GREEN[g] == 255 ? POD_KEY_DOWN : depth) && k.green == GREEN[g] && (!GREEN[g] || k.lamp == (depth ? POD_KEY_LAMPS - 1 : lamp)) && !k.figure && !k.light);
        CHECK(!pod_key_read(&S, X + POD_KEY_W, Y).green && !pod_key_read(&S, X, Y - POD_KEY_H).depth);
        paint(one);
        int differs = 0;
        for (int i = 0; i < G * G; i++) if (one[i] != plate[i]) { CHECK(inside(i % G, i / G)); differs++; }
        CHECK(depth || GREEN[g] > 1 ? differs > 2000 : GREEN[g] || !differs);
    }
}

static double linear(int c) { return c <= 10 ? c / 255. / 12.92 : pow((c / 255. + .055) / 1.055, 2.4); }
static double light_at(const uint16_t *px, int from, int to, int (*colour)(uint16_t))
{
    double sum = 0;
    for (int y = from; y < to; y++) for (int x = CX - 70; x < CX + 70; x++) sum += colour(px[y * G + x]);
    return sum / ((to - from) * 140);
}
static double light_in(const uint16_t *px, int (*colour)(uint16_t)) { return light_at(px, CY + 20, CY + 60, colour); }       // on the cap, below its middle
static double light_under(const uint16_t *px, int (*colour)(uint16_t)) { return light_at(px, Y + 180, Y + 204, colour); }   // at its foot, where the lamp shines

// Its lamp gets brighter step by step, green all the time and never out; and the green comes over the whole key, its face too, as much as it is asked to.
static void a_lamp_and_its_steps(void)
{
    double was = 0;
    for (int lamp = 0; lamp < POD_KEY_LAMPS; lamp++) {
        begin();
        (void)pod_key(&S, X, Y, POD_KEY_UP, 255, lamp, false);
        paint(one);
        const double is = light_under(one, in_green);
        CHECK(is > was + (lamp ? 1 : 40) && is < was + (lamp ? 16 : 200) && is > 2 * light_under(one, in_red) && is > 1.3 * light_under(one, in_blue));
        was = is;
    }
    CHECK(was > 130);
    double before = light_under(plate, in_green), face = light_in(plate, in_green);
    for (int green = 0; green <= 255; green += 51) {
        begin();
        (void)pod_key(&S, X, Y, POD_KEY_UP, green, POD_KEY_LAMPS - 1, false);
        paint(one);
        CHECK(green ? light_under(one, in_green) > before + 5 : light_under(one, in_green) == before);
        CHECK(green ? light_in(one, in_green) > face + 5 : light_in(one, in_green) == face);
        before = light_under(one, in_green);
        face = light_in(one, in_green);
    }
}

// A white name is read on both colours, however bright the lamp is and however far down the key: 4.5 to 1 at least, wherever its letters may stand. The grain is no light: 4 x 4 points are one.
static void a_name_is_read(void)
{
    for (int depth = POD_KEY_UP; depth <= POD_KEY_RING; depth++) for (int green = 0; green <= 255; green += 255) for (int lamp = 0; lamp < POD_KEY_LAMPS; lamp++) {
        begin();
        const int down = pod_key(&S, X, Y, depth, green, lamp, false);
        paint(one);
        for (int y = CY + down + 14; y < CY + down + 66; y += 4) for (int x = CX - 88; x < CX + 88; x += 4) {
            double light = 0;
            for (int i = 0; i < 16; i++) {
                const uint16_t px = one[(y + i / 4) * G + x + i % 4];
                light += (.2126 * linear(in_red(px)) + .7152 * linear(in_green(px)) + .0722 * linear(in_blue(px))) / 16;
            }
            CHECK(1.05 / (light + .05) >= 4.5);
        }
    }
}

static void key_with(const char *engine, bool works, bool green, unsigned lamp, unsigned much, uint32_t now, uint16_t *out)
{
    begin();
    (void)pod_key(&S, X, Y, POD_KEY_UP, green ? 255 : 0, lamp, false);
    pod_key_figure(&S, CX, CY, engine, works, green ? 255 : 0, much, now);
    paint(out);
}

// It stands on one line, in the middle of its key and over its name, still at rest and moving at work. Its shadow lies on the cap.
static void a_figure_on_its_cap(void)
{
    for (int e = 0; e < 6; e++) for (int works = 0; works < 2; works++) {
        int moved = 0;
        for (int t = 0; t < 40; t++) {
            key_with(ENGINES[e], works, false, 0, 255, 1000 + 70u * (unsigned)t, t ? two : one);
            const pod_key_t k = pod_key_read(&S, X, Y);
            CHECK(k.figure && !strcmp(k.figure, e < 5 ? ENGINES[e] : "") && k.works == works && k.much == 255 && S.count == 4);
            if (t) moved += memcmp(one, two, sizeof one) != 0;
        }
        CHECK(works ? moved > 10 : !moved);
        int top = G, foot = 0, left = G, right = 0;
        for (int y = 0; y < G; y++) for (int x = 0; x < G; x++) {
            const uint16_t is = one[y * G + x], was = plate[y * G + x];
            if (is == was) continue;
            CHECK(inside(x, y));
            if (far(is, was) < (e < 4 ? 60 : 8)) continue;   // the square of a mark is dark itself
            top = y < top ? y : top; foot = y > foot ? y : foot; left = x < left ? x : left; right = x > right ? x : right;
        }
        CHECK(foot >= CY + 1 && foot <= CY + 18 && top >= CY - 78 && top <= CY - 45 && left >= CX - 88 && right <= CX + 88);
        if (e < 3 && !works) CHECK(foot >= CY + 9 && foot <= CY + 12 && abs(left + right - 2 * CX) <= 8);
        if (e >= 4 && !works) CHECK(top == CY - 62 && foot == CY + 16 && left == CX - 38 && right == CX + 37);   // one square for all of them, and its shadow
    }
}

// Every engine whose logo the image has stands on its key with a picture of its own, and only the others have the one of nobody.
static void every_engine_has_its_own(void)
{
    static uint16_t nobody[G * G];
    key_with("nobody-knows-it", false, false, 0, 255, 0, nobody);
    for (unsigned i = 0; i < pod_mark_count; i++) {
        key_with(pod_marks[i].engine, false, false, 0, 255, 0, one);
        CHECK(!strcmp(pod_key_read(&S, X, Y).figure, pod_marks[i].engine) && memcmp(one, nobody, sizeof one));
    }
    key_with(NULL, false, false, 0, 255, 0, one);
    CHECK(!memcmp(one, nobody, sizeof one));
}

// It stands before its cap: what it hides is the same whatever is behind it, here black and white. The eyes of Muse were holes in its sprite, and shone green (2026-12-30).
static void a_figure_before_the_lamp(void)
{
    static uint8_t lit[G * G];
    static int queue[G * G];
    for (int e = 0; e < 4; e++) for (int works = 0; works < 2; works++) {
        for (int white = 0; white < 2; white++) {
            ht_scene_clear(&S, white ? 0xFFFF : 0);
            pod_key_figure(&S, CX, CY, ENGINES[e], works, 0, 255, 2000);
            paint(white ? two : one);
        }
        int stands = 0, n = 0, holes = 0;
        memset(lit, 0, sizeof lit);
        for (int y = CY - 88; y < CY + 20; y++) for (int x = CX - 95; x < CX + 95; x++) {
            lit[y * G + x] = far(one[y * G + x], two[y * G + x]) > 24;
            stands += !lit[y * G + x];
        }
        CHECK(stands > 2500);
        for (int i = 0; i < G * G; i++) if (lit[i] && (i / G == CY - 88 || i / G == CY + 19)) { lit[i] = 2; queue[n++] = i; }   // what the outside reaches
        for (int at = 0; at < n; at++) for (int k = 0; k < 4; k++) {
            const int to = queue[at] + (int[]){1, -1, G, -G}[k];
            if (lit[to] == 1) { lit[to] = 2; queue[n++] = to; }
        }
        for (int i = 0; i < G * G; i++) holes += lit[i] == 1 && !(e == 2 && works && i / G <= CY - 50);   // muse at work: between its head and its headphones
        CHECK(holes < (e == 1 ? 16 : 1));   // between codex's arms and its body one sees a little green
    }
}

// As the green comes and goes, so does what the figure hides of it: no picture on the way is far from the one before.
static void a_figure_as_the_green_goes(void)
{
    for (int e = 0; e < 6; e++) for (unsigned green = 0; green <= 255; green++) {
        begin();
        (void)pod_key(&S, X, Y, POD_KEY_UP, green, POD_KEY_LAMPS - 1, false);
        pod_key_figure(&S, CX, CY, ENGINES[e], false, green, 255, 2000);
        paint(green % 2 ? two : one);
        for (int y = CY - 88; green && y < CY + 20; y++) for (int x = CX - 95; x < CX + 95; x++) CHECK(far(one[y * G + x], two[y * G + x]) <= 17);
    }
}

// A part of a figure, as it goes and comes back, is that part of what it does to its cap.
static void a_part_of_a_figure(void)
{
    for (int green = 0; green < 2; green++) {
        double was = -1;
        begin();
        (void)pod_key(&S, X, Y, POD_KEY_UP, green ? 255 : 0, 0, false);
        paint(two);
        for (int much = 0; much <= 255; much += 51) {
            key_with("muse", false, green, 0, much, 2000, one);
            CHECK(pod_key_read(&S, X, Y).much == much && S.count == 4);
            double sum = 0;
            for (int y = CY - 40; y < CY; y++) for (int x = CX - 20; x < CX + 20; x++) sum += far(one[y * G + x], two[y * G + x]);
            CHECK(sum > was);
            was = sum;
        }
        key_with("muse", false, green, 0, 1, 2000, one);   // a 255th of it is next to nothing: the grain of the glass stays as it is
        for (int i = 0; i < G * G; i++) CHECK(far(one[i], two[i]) <= 17);
    }
}

// The ring is light: it adds, by as much of it as there is, and where its picture has none the cap is as it was. Any part of it is drawn as the whole is.
static void a_ring_is_added(void)
{
    enum { SIDE = 80 };
    static uint16_t light[SIDE * SIDE], part[G * 40];
    const uint16_t night = ht_rgb(0x03060B);
    for (int i = 0; i < SIDE * SIDE; i++) light[i] = i / SIDE < 10 || i % SIDE < 10 ? night : ht_rgb(0x2080FF);
    const ht_pro_bitmap_t picture = {.pixels = light, .width = SIDE, .height = SIDE, .revision = 1};
    double was = 0;
    for (int much = 0; much <= 255; much += 51) {
        begin();
        pod_key_light(&S, CX, CY, &picture, much);
        CHECK(S.count == 2 && pod_key_read(&S, X, Y).light == much);
        paint(one);
        double sum = 0;
        for (int i = 0; i < G * G; i++) {
            const int x = i % G - (CX - SIDE / 4), y = i / G - (CY - SIDE / 4);
            if (x < 5 || y < 5 || x >= SIDE / 2 || y >= SIDE / 2 || !much) { CHECK(one[i] == plate[i]); continue; }
            CHECK(one[i] >> 11 >= plate[i] >> 11 && (one[i] >> 5 & 63) >= (plate[i] >> 5 & 63) && (one[i] & 31) >= (plate[i] & 31));
            sum += in_blue(one[i]);
        }
        CHECK(!much || sum > was);
        was = sum;
        for (int y = CY - 60; much && y < CY + 60; y += 17) {
            const ht_rect_t r = {(int16_t)(CX - 40 + y % 7), (int16_t)y, (int16_t)(61 + y % 5), 17};
            ht_raster(&S, r, part);
            for (int row = 0; row < r.h; row++) CHECK(!memcmp(part + row * r.w, one + (r.y + row) * G + r.x, (size_t)r.w * sizeof *part));
        }
    }
}

// The glass is painted in strips and in the parts that changed: a key with a figure is the same however it is cut.
static void any_part_is_as_the_whole(void)
{
    static uint16_t part[300 * 300];
    srand(6441);
    for (int n = 0; n < 200; n++) {
        const int much = rand() % 3 ? 255 : rand() % 256;
        begin();
        const int down = pod_key(&S, X, Y, rand() % 4, rand() % 3 ? 255 : rand() % 256, rand() % POD_KEY_LAMPS, false);
        pod_key_figure(&S, CX, CY + down, ENGINES[rand() % 6], rand() % 2, (unsigned)(rand() % 256), much, (uint32_t)rand());
        paint(one);
        const ht_rect_t r = {(int16_t)(X - 20 + rand() % 200), (int16_t)(Y - 20 + rand() % 200), (int16_t)(1 + rand() % 90), (int16_t)(1 + rand() % 40)};
        ht_raster(&S, r, part);
        for (int y = 0; y < r.h; y++) CHECK(!memcmp(part + y * r.w, one + (r.y + y) * G + r.x, (size_t)r.w * sizeof *part));
    }
}

int main(void)
{
    nothing_before_it_is_unpacked();
    the_plate_is_laid_by_rows();
    a_key_keeps_to_its_place();
    a_lamp_and_its_steps();
    a_name_is_read();
    a_figure_on_its_cap();
    every_engine_has_its_own();
    a_figure_before_the_lamp();
    a_figure_as_the_green_goes();
    a_part_of_a_figure();
    a_ring_is_added();
    any_part_is_as_the_whole();
    printf("test_pod_key: %d checks passed\n", checks);
    return 0;
}
