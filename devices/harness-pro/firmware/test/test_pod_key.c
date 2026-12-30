// Live's keys and the figures on them as they are kept (pod_key.c): what each look is, that a key stays in its place, that a figure moves at work and stands still at rest, and that
// too little room leaves none of them out. Whole screens are golden.sh's.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/pod_draw.h"
#include "pod/pod_key.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

enum { X = 252, Y = 284, OUT = 24, W = POD_KEY_W + 2 * OUT, H = POD_KEY_H + 2 * OUT };   // a key, and what is seen of the board round it
static ht_scene_t S;
static uint16_t glass[W * H], other[W * H];
static const pod_key_look_t LOOKS[] = {POD_KEY_BLACK, POD_KEY_GREEN, POD_KEY_GLASS};
static const char *const ENGINES[] = {"claude", "codex", "muse", "fo"}, *const MARKS[] = {"cursor", "grok", "nobody-knows-it", ""};

static int red(uint16_t c) { return (c >> 11) * 255 / 31; }
static int green(uint16_t c) { return (c >> 5 & 63) * 255 / 63; }
static int blue(uint16_t c) { return (c & 31) * 255 / 31; }
static int apart(uint16_t a, uint16_t b)
{
    const int r = abs(red(a) - red(b)), g = abs(green(a) - green(b)), l = abs(blue(a) - blue(b));
    return r > g ? r > l ? r : l : g > l ? g : l;
}
static void see(uint16_t *out) { ht_raster(&S, (ht_rect_t){X - OUT, Y - OUT, W, H}, out); }
static void board(void) { ht_scene_clear(&S, 0xF81F); pod_board(&S, 0, HT_HEIGHT); }
static void all_of_it(void) { while (pod_key_work()) {} }
static int unlike(int by)   // points of the two pictures that differ by more
{
    int n = 0;
    for (int i = 0; i < W * H; i++) n += apart(glass[i], other[i]) > by;
    return n;
}
static int mean(int (*of)(uint16_t))   // over the middle of the cap
{
    long all = 0;
    int n = 0;
    for (int y = OUT + 40; y < OUT + 150; y++) for (int x = OUT + 20; x < W - OUT - 20; x++, n++) all += of(glass[y * W + x]);
    return (int)(all * 8 / n);
}

// They are worked out in slices. First the keys and the figures at rest: until the last of those is through each is drawn flat, and from then on none is, so Live is never half made. The
// figures at work follow, and are drawn by the player until they are there.
static void it_is_all_there_or_not_at_all(void)
{
    pod_key_t k;
    bool works;
    int slices = 0, ready = 0;
    for (bool more = true; more; slices++) {
        if (slices % 17 == 0) {
            board();
            CHECK(pod_key(&S, X, Y, LOOKS[slices % 3], 9, slices % 12) >= 0 && pod_key_of(&S.runs[1], &k) == pod_key_ready());
            for (int e = 0; e < 4; e++) {
                int at = S.count;
                pod_key_figure(&S, X + 102, Y + 64, ENGINES[e], false, POD_KEY_BLACK, 255, 1000);
                CHECK(S.count == at + 1 && (pod_key_figure_of(&S.runs[at], &works) != NULL) == pod_key_ready());
                at = S.count;
                pod_key_figure(&S, X + 102, Y + 64, ENGINES[e], true, POD_KEY_BLACK, 255, 1000);
                CHECK(S.count > at && (!pod_key_figure_of(&S.runs[at], &works) || (works && pod_key_ready())));
            }
            see(glass);
        }
        more = pod_key_work();
        if (!ready && pod_key_ready()) ready = slices + 1;
    }
    if (ready * 4 > slices) fprintf(stderr, "ready after %d slices of %d\n", ready, slices);
    CHECK(ready > 150 && ready * 4 < slices && pod_key_bytes() > 4 << 20 && pod_key_bytes() < 6 << 20);
    CHECK(!pod_key_work() && pod_key_ready());
    board();
    CHECK(pod_key(&S, X, Y, POD_KEY_BLACK, 0, 0) == 0 && S.count == 2 && pod_key_of(&S.runs[1], &k) && k.look == POD_KEY_BLACK);
    for (int e = 0; e < 4; e++) {
        pod_key_figure(&S, X + 102, Y + 64, ENGINES[e], true, POD_KEY_BLACK, 255, 1000);
        CHECK(pod_key_figure_of(&S.runs[S.count - 1], &works) && works);
    }
}

// What was shown stays what it is: where the room ends with the figures at work, the keys and the figures at rest that are on the glass by then are not taken back.
static void nothing_shown_is_taken_back(void)
{
    static ht_scene_t was;
    pod_key_forget();
    pod_key_room = 4200 << 10;
    while (!pod_key_ready()) CHECK(pod_key_work());
    for (int pass = 0; pass < 2; pass++) {
        board();
        (void)pod_key(&S, X, Y, POD_KEY_GREEN, 3, 0);
        for (int e = 0; e < 4; e++) pod_key_figure(&S, X + 102, Y + 64, ENGINES[e], false, POD_KEY_GREEN, 255, 1000);
        if (!pass) was = S;
        else CHECK(S.count == was.count && !memcmp(S.runs, was.runs, S.count * sizeof S.runs[0]));
        all_of_it();
    }
    pod_key_forget();
    all_of_it();
}

static void a_key_is_as_deep_and_as_bright_as_it_is_told(void)
{
    static const int KEPT[] = {0, 3, 6, 9, 11};
    pod_key_t k;
    for (int l = 0; l < 3; l++) {
        for (int in = 0; in <= POD_KEY_DEEP; in++) {
            board();
            const int is = pod_key(&S, X, Y, LOOKS[l], 4, in);
            int nearest = l == 2 ? 9 : 0;
            for (int i = 0; i < 5; i++) if ((l < 2 || KEPT[i] >= 9) && abs(KEPT[i] - in) < abs(nearest - in)) nearest = KEPT[i];
            CHECK(is == nearest && pod_key_of(&S.runs[1], &k) && k.look == LOOKS[l] && k.in == is);
            CHECK(k.lamp == (LOOKS[l] != POD_KEY_GREEN ? 0 : is ? POD_KEY_LAMPS - 1 : 4));   // one that is pressed lights up
        }
    }
    board();
    (void)pod_key(&S, X, Y, POD_KEY_BLACK, 15, 0);
    see(glass);
    const int black = mean(green);
    CHECK(black < 8 * 60 && abs(black - mean(red)) < 8 * 8 && abs(black - mean(blue)) < 8 * 12);   // with no colour of its own
    int was = 5 * black / 2;   // even with its lamp at its lowest a green one stands out
    for (unsigned lamp = 0; lamp < POD_KEY_LAMPS; lamp++) {   // brighter with each step
        board();
        (void)pod_key(&S, X, Y, POD_KEY_GREEN, lamp, 0);
        see(glass);
        const int is = mean(green);
        CHECK(is > was && is > mean(red) + 8 * 24 && is > mean(blue) + 8 * 12);
        was = is;
    }
    board();
    (void)pod_key(&S, X, Y, POD_KEY_GLASS, 0, 9);
    see(glass);
    for (int y = OUT + 50; y < OUT + 160; y++) for (int x = OUT + 8; x < W - OUT - 8; x++) CHECK(glass[y * W + x] == ht_rgb(0x03060B));   // the light's own ground: its picture has no edge there
}

// A key keeps its room: nothing of it is seen farther out, where the next one stands, and its glow has died away by there.
static void it_stays_in_its_place(void)
{
    for (int l = 0; l < 3; l++) {
        for (int in = 0; in <= POD_KEY_DEEP; in += 11) {
            board();
            see(other);
            (void)pod_key(&S, X, Y, LOOKS[l], POD_KEY_LAMPS - 1, in);
            see(glass);
            for (int y = 0; y < H; y++) {
                for (int x = 0; x < W; x++) {
                    const int left = OUT - x, right = x - (W - OUT - 1), up = OUT - y, down = y - (H - OUT - 1);
                    const int far = left > right ? left > up ? left > down ? left : down : up > down ? up : down : right > up ? right > down ? right : down : up > down ? up : down;
                    if (far > POD_KEY_ROOM) CHECK(glass[y * W + x] == other[y * W + x]);
                    else if (far == POD_KEY_ROOM) CHECK(apart(glass[y * W + x], other[y * W + x]) <= 9);
                }
            }
        }
    }
}

static void draw_figure(const char *engine, bool works, unsigned opacity, uint32_t now, uint16_t *out)
{
    board();
    (void)pod_key(&S, X, Y, POD_KEY_BLACK, 0, 0);
    pod_key_figure(&S, X + 102, Y + 64, engine, works, POD_KEY_BLACK, opacity, now);
    see(out);
}

// All that a key says of its agent: at rest its figure does not stir, at work it is another one and never still for long. Both are told apart by a good part of the key.
static void a_figure_says_whether_it_works(void)
{
    static uint16_t rest[W * H];
    for (int e = 0; e < 8; e++) {
        const char *engine = e < 4 ? ENGINES[e] : MARKS[e - 4];
        draw_figure(engine, false, 255, 0, rest);
        int moves = 0, still = 0, longest = 0;
        for (uint32_t t = POD_PH_ANIM_MS; t < 6000; t += POD_PH_ANIM_MS) {
            draw_figure(engine, false, 255, t, glass);
            CHECK(!memcmp(glass, rest, sizeof rest));
            draw_figure(engine, true, 255, t, glass);
            bool works = false;
            const char *shown = pod_key_figure_of(&S.runs[2], &works);
            CHECK(e < 4 ? shown && !strcmp(shown, engine) && works : !shown || works);
            draw_figure(engine, true, 255, t + POD_PH_ANIM_MS, other);
            const int n = unlike(40);
            moves += n;
            still = n > 100 ? 0 : still + 1;
            if (still > longest) longest = still;
            memcpy(other, rest, sizeof rest);
            if (e < 4) CHECK(unlike(40) > 2500);
        }
        if (moves / 90 <= 150 || longest * POD_PH_ANIM_MS > 700) fprintf(stderr, "%s: %d points a picture, still for %d ms\n", engine, moves / 90, longest * POD_PH_ANIM_MS);
        CHECK(moves / 90 > 150 && longest * POD_PH_ANIM_MS <= 700);
        draw_figure(engine, false, 96, 0, glass);   // nobody is there
        memcpy(other, rest, sizeof rest);
        CHECK(e == 6 || e == 7 || unlike(20) > 500);
    }
}

// The kept picture of a figure is what the player draws, over whatever lies under it.
static void a_figure_is_kept_as_it_is_drawn(void)
{
    static uint16_t drawn[4][2][5][W * H];
    for (int ready = 0; ready < 2; ready++) {
        if (ready) all_of_it();
        else pod_key_forget();
        for (int e = 0; e < 4; e++) for (int works = 0; works < 2; works++) for (int t = 0; t < 5; t++) {
            ht_scene_clear(&S, ht_rgb(0x28282D));
            pod_key_figure(&S, X + 102, Y + 64, ENGINES[e], works, POD_KEY_BLACK, 255, 330u * (unsigned)t);
            see(ready ? glass : drawn[e][works][t]);
            if (!ready) continue;
            memcpy(other, drawn[e][works][t], sizeof other);
            if (unlike(26) > 60) fprintf(stderr, "%s, %s, at %d ms: %d points differ\n", ENGINES[e], works ? "at work" : "at rest", 330 * t, unlike(26));
            CHECK(unlike(26) <= 60);
        }
    }
}

// Whatever room there is, a key is a key and a figure a figure: kept, or flat.
static void short_of_room_none_is_left_out(void)
{
    static const size_t ROOMS[] = {0, 100, 150 << 10, 1 << 20, 2 << 20, 3900 << 10, 4100 << 10, 4600 << 10, 5000 << 10};
    static uint16_t bare[W * H];
    for (size_t r = 0; r < sizeof ROOMS / sizeof ROOMS[0]; r++) {
        pod_key_forget();
        pod_key_room = ROOMS[r];
        all_of_it();
        CHECK(pod_key_ready() && pod_key_bytes() <= ROOMS[r]);
        board();
        see(bare);
        for (int l = 0; l < 3; l++) for (int in = 0; in <= POD_KEY_DEEP; in++) for (unsigned lamp = 0; lamp < POD_KEY_LAMPS; lamp += 5) {
            board();
            const int is = pod_key(&S, X, Y, LOOKS[l], lamp, in);
            CHECK(is >= 0 && is <= POD_KEY_DEEP && S.count >= 2);
            see(glass);
            memcpy(other, bare, sizeof bare);
            CHECK(unlike(8) > POD_KEY_W * POD_KEY_H / 3);
            if (l == 1) CHECK(mean(green) > mean(red) + 8 * 24);
        }
        for (int e = 0; e < 8; e++) for (int works = 0; works < 2; works++) {
            draw_figure("", false, 1, 0, other);   // a key with next to nothing on it
            board();
            (void)pod_key(&S, X, Y, POD_KEY_BLACK, 0, 0);
            see(other);
            draw_figure(e < 4 ? ENGINES[e] : MARKS[e - 4], works, 255, 200, glass);
            CHECK(unlike(24) > 250);
        }
    }
    pod_key_forget();
    all_of_it();
}

int main(void)
{
    it_is_all_there_or_not_at_all();
    nothing_shown_is_taken_back();
    a_key_is_as_deep_and_as_bright_as_it_is_told();
    it_stays_in_its_place();
    a_figure_says_whether_it_works();
    a_figure_is_kept_as_it_is_drawn();
    short_of_room_none_is_left_out();
    printf("test_pod_key: %d checks passed\n", checks);
    return 0;
}
