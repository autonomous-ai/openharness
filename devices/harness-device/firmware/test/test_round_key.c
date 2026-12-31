// LIVE's keys on the round dial: the Pro's pod_key.c with round pictures (chief_build.h). What it shares with the Pro is test_pod_key.c's there.
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/live_art.h"
#include "pod/pod_draw.h"
#include "pod/pod_key.h"
#include "pod/pod_pet.h"
#include "pod/round_light.h"
#include "pod/round_pet.h"
#include "pro_canvas.h"

enum { G = HT_WIDTH, X = 158, Y = 158, CX = X + POD_KEY_W / 2, CY = Y + POD_KEY_H / 2, FACE = 71, RIM = 75 };
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); exit(1); } } while (0)
static ht_scene_t S;
static uint16_t plate[G * G], black[G * G], one[G * G], two[G * G];

static void begin(void) { ht_scene_clear(&S, 0xF81F); pod_key_plate(&S, 0, G, 0); }
static void paint(uint16_t *out) { ht_raster(&S, (ht_rect_t){0, 0, G, G}, out); }
static int from_middle(int i) { const int x = 2 * (i % G - CX) + 1, y = 2 * (i / G - CY) + 1; return x * x + y * y; }   // squared, in half points
static bool within(int i, int r) { return from_middle(i) <= 4 * r * r; }
static int bright(uint16_t p) { return (p >> 11) * 2 + (p >> 5 & 63) + (p & 31) * 2; }
static long sum(const uint16_t *of) { long all = 0; for (int i = 0; i < G * G; i++) if (within(i, FACE)) all += bright(of[i]); return all; }

int main(void)
{
    static const char *const ENGINES[] = {"claude", "codex", "muse", "fo", "agy", "amp", "commandcode", "copilot", "cursor", "devin", "grok", "hermes", "kilo", "opencode", "pi", "nobody-knows-it"};
    CHECK(!pod_key_ready());
    pod_key_unpack();
    CHECK(pod_key_ready());
    static ht_scene_t scan;   // in the app it is in his state (pod_ui_init)
    pod_pet_scan_into(&scan);

    // The ground is there from edge to edge, a breath lighter at its top.
    begin();
    paint(plate);
    for (int i = 0; i < G * G; i++) CHECK(plate[i] != 0xF81F);
    CHECK(bright(plate[G / 2]) > bright(plate[(G - 1) * G + G / 2]));

    // A key: its disc covers what lies there, and around it there is no more than its shadow.
    begin();
    const int before = S.count;
    CHECK(pod_key(&S, X, Y, POD_KEY_UP, 0, 0, false) == 0);
    const int runs = S.count - before;
    paint(black);
    for (int i = 0; i < G * G; i++) {
        if (within(i, RIM - 2)) continue;
        CHECK(bright(black[i]) <= bright(plate[i]) + 3);   // the grain
        if (!within(i, RIM + 1) && i / G < CY - 8) CHECK(black[i] == plate[i]);
        if (!within(i, RIM + 22)) CHECK(black[i] == plate[i]);
    }
    CHECK(bright(black[(Y + POD_KEY_H + 3) * G + CX]) < bright(plate[(Y + POD_KEY_H + 3) * G + CX]));
    ht_scene_clear(&S, 0xFFFF);
    pod_key(&S, X, Y, POD_KEY_UP, 0, 0, false);
    paint(one);
    for (int i = 0; i < G * G; i++) if (within(i, RIM - 2)) CHECK(one[i] == black[i]);

    // One laid after it beside or below, 151 from middle to middle, leaves its face as it is.
    static const int AROUND[][2] = {{151, 0}, {-151, 0}, {131, 76}, {-131, 76}, {0, 151}};
    for (int n = 0; n < 5; n++) {
        ht_scene_clear(&S, 0xFFFF);
        pod_key(&S, X, Y, POD_KEY_UP, 255, POD_KEY_LAMPS - 1, false);
        paint(one);
        pod_key(&S, X + AROUND[n][0], Y + AROUND[n][1], POD_KEY_DOWN, 255, 0, false);
        paint(two);
        for (int i = 0; i < G * G; i++) if (within(i, FACE)) CHECK(one[i] == two[i]);
    }

    // Whatever it shows, it has as many runs, and only its disc changes. A finger is seen at once, and each step of the lamp is brighter.
    long least = 0;
    for (int depth = POD_KEY_UP; depth <= POD_KEY_DOWN; depth++) for (int green = 0; green <= 255; green += 85) for (int lamp = 0; lamp < POD_KEY_LAMPS; lamp++) {
        begin();
        pod_key(&S, X, Y, (pod_key_depth_t)depth, (unsigned)green, (unsigned)lamp, false);
        CHECK(S.count == before + runs);
        paint(one);
        int changed = 0;
        for (int i = 0; i < G * G; i++) if (one[i] != black[i]) { CHECK(within(i, RIM)); changed++; }
        CHECK(changed == 0 ? depth == POD_KEY_UP && !green : changed > 1000);
        if (depth == POD_KEY_UP && green == 255) { CHECK(sum(one) > least + 1000); least = sum(one); }
        const pod_key_t k = pod_key_read(&S, X, Y);
        CHECK(k.depth == (pod_key_depth_t)depth || green == 255);
        CHECK(k.green == green && (!green || depth != POD_KEY_UP || k.lamp == lamp));
    }

    // Each figure stands within the face, at every moment, on black and on green.
    for (int green = 0; green <= 255; green += 255) for (size_t e = 0; e < sizeof ENGINES / sizeof *ENGINES; e++) for (int works = 0; works < 2; works++) {
        begin();
        pod_key(&S, X, Y, POD_KEY_UP, (unsigned)green, 0, false);
        paint(one);
        const int runs_before = S.count;
        for (uint32_t now = 0; now < (works ? 6000u : 1u); now += 125) {
            S.count = runs_before;
            pod_key_figure(&S, CX, Y + POD_KEY_FACE, ENGINES[e], works, (unsigned)green, 255, now);
            CHECK(S.count == runs_before + 1);
            paint(two);
            int changed = 0;
            for (int i = 0; i < G * G; i++) if (two[i] != one[i]) { CHECK(within(i, FACE - 1)); changed++; }
            CHECK(changed > 400);
            const pod_key_t k = pod_key_read(&S, X, Y);
            CHECK(k.figure && !strcmp(k.figure, e + 1 < sizeof ENGINES / sizeof *ENGINES ? ENGINES[e] : ""));
            CHECK(k.works == works);
        }
    }

    // Their own pets listen and send there, inside the face too, and take as many runs whatever they do.
    for (int e = 0; e < 5; e++) for (int sends = 0; sends < 2; sends++) {
        const char *pet = e < 4 ? ENGINES[e] : NULL;
        uint32_t step = 66;
        const uint32_t steps = pet ? pod_pet_steps(pet, sends ? POD_SCENE_SEND : POD_SCENE_LISTEN, &step) : 1;
        CHECK(steps);
        for (uint32_t n = 0; n < (sends ? steps : steps > 40 ? steps : 40); n++) {
            begin();
            pod_key(&S, X, Y, POD_KEY_UP, 0, 0, false);
            const int count = S.count;
            round_pet(&S, CX, Y + POD_KEY_FACE - 2, pet, !sends, 90000 + n * step, n * step);
            CHECK(S.count == count + 10);
            paint(one);
            int changed = 0;
            for (int i = 0; i < G * G; i++) if (one[i] != black[i]) { CHECK(within(i, FACE)); changed++; }
            CHECK(pet ? changed > 1500 : !changed);
        }
    }

    // The ring shines in its glass, inside the face, by as much of it as there is, and stronger while they talk.
    CHECK(round_light_take());
    round_light_make();
    long was = 0;
    for (int n = 0; n < 4; n++) {
        const unsigned much = n < 2 ? 100 : 255;
        begin();
        pod_key(&S, X, Y, POD_KEY_UP, 0, 0, false);
        const int count = S.count;
        ph_line_light(&S, CX, Y + POD_KEY_FACE - 2, much, 9000 + 4000 * n, PH_LIGHT_LISTEN, n & 1 ? 80 : 0);
        CHECK(S.count == count + 1 && pod_key_read(&S, X, Y).light == much);
        ph_light_paint();
        paint(one);
        for (int i = 0; i < G * G; i++) if (one[i] != black[i]) CHECK(within(i, FACE - 1) && bright(one[i]) >= bright(black[i]) - 1);
        CHECK(sum(one) > sum(black) + 1000 && (!(n & 1) || sum(one) > was));
        was = sum(one);
        for (int y = 0; y < G; y += 24) ht_raster(&S, (ht_rect_t){0, y, G, G - y < 24 ? G - y : 24}, two + y * G);
        CHECK(!memcmp(one, two, sizeof one));
    }

    // In strips it is the same picture.
    begin();
    pod_key(&S, X, Y, POD_KEY_UP, 200, 3, false);
    pod_key_figure(&S, CX, Y + POD_KEY_FACE, "claude", true, 200, 255, 500);
    paint(one);
    for (int y = 0; y < G; y += 24) ht_raster(&S, (ht_rect_t){0, y, G, G - y < 24 ? G - y : 24}, two + y * G);
    CHECK(!memcmp(one, two, sizeof one));
    for (int n = 0; n < 60; n++) {
        const int x = rand() % (G - 1), y = rand() % (G - 1), w = 1 + rand() % (G - x), h = 1 + rand() % (G - y);
        static uint16_t part[G * G];
        ht_raster(&S, (ht_rect_t){x, y, w, h}, part);
        for (int i = 0; i < w * h; i++) CHECK(part[i] == one[(y + i / w) * G + x + i % w]);
    }
    printf("round keys: ok, %u B unpacked, %u B in the image\n", (unsigned)(sizeof(live_art_t) + (POD_KEY_LAMPS - 1) * sizeof(live_tile_t)), LIVE_ART_PACKED);
    return 0;
}
