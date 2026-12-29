// pro_frame.c's strip math: whatever the damage, every damaged pixel reaches the panel exactly as a direct
// full raster of the new scene would draw it, and every pixel of a damage rectangle is written once. The panel is a
// host fake: it keeps a W x H "glass", and it checks the A/B overlap discipline. A build with PRO_X_ALIGN > 1 (the
// Eye's SPD2010 takes columns in fours) also checks every write is aligned, and counts writes over the widened rects.
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pro_canvas.h"
#include "pro_display.h"
#include "pro_frame.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "%s:%d: %s\n", __FILE__, __LINE__, #c); exit(1); } checks++; } while (0)

int64_t esp_timer_get_time(void) { static int64_t t; return t += 3; }

_Static_assert(PRO_STRIP_PX == HT_WIDTH * PRO_STRIP_LINES, "a strip is PRO_STRIP_LINES rows of the glass");
enum { W = HT_WIDTH, H = HT_HEIGHT };
static uint16_t glass[W * H];            // the panel's framebuffer, in glass coordinates
static unsigned char writes[W * H];      // how often each panel pixel was written during one present
static uint16_t strips[2][HT_WIDTH * PRO_STRIP_LINES];
static int in_flight_buf = -1, overlaps, submits;

#if PRO_X_ALIGN > 1
#define X_ALIGN PRO_X_ALIGN
#else
#define X_ALIGN 1
#endif
// A damage rectangle as the panel must receive it: from a multiple of X_ALIGN to a multiple of it, within the glass.
static ht_rect_t aligned(ht_rect_t d)
{
    const int x = d.x / X_ALIGN * X_ALIGN, end = (d.x + d.w + X_ALIGN - 1) / X_ALIGN * X_ALIGN;
    return (ht_rect_t){(int16_t)x, d.y, (int16_t)((end < W ? end : W) - x), d.h};
}

uint16_t *pro_panel_strip(int which)
{
    // The next strip is rasterised while the previous DMA may still own the other buffer: never this one.
    if (in_flight_buf >= 0) { CHECK((which & 1) != in_flight_buf); overlaps++; }
    return strips[which & 1];
}
void pro_panel_submit(int x, int y, int w, int h, const uint16_t *buf)
{
    CHECK(in_flight_buf < 0);   // the caller waited for the previous submit first
    CHECK(buf == strips[0] || buf == strips[1]);
    CHECK(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= W && y + h <= H &&
          (size_t)w * h <= (size_t)HT_WIDTH * PRO_STRIP_LINES);
    CHECK(x % X_ALIGN == 0 && w % X_ALIGN == 0);
    for (int r = 0; r < h; r++)
        for (int c = 0; c < w; c++) {
            glass[(y + r) * W + x + c] = buf[r * w + c];
            writes[(y + r) * W + x + c]++;
        }
    in_flight_buf = buf == strips[0] ? 0 : 1;
    submits++;
}
void pro_panel_wait(void) { in_flight_buf = -1; }

static uint16_t full[W * H];   // a direct raster of the whole scene, upright
static void paint_all(const ht_scene_t *s)   // put a whole scene on the glass as the panel would hold it
{
    ht_raster(s, (ht_rect_t){0, 0, W, H}, full);
    for (int y = 0; y < H; y++)
        for (int x = 0; x < W; x++) glass[y * W + x] = full[y * W + x];
}

static void scene(ht_scene_t *s, int n, const int (*r)[5])   // r: x, y, w, h, colour
{
    ht_scene_clear(s, ht_rgb(0x101010));
    for (int i = 0; i < n; i++) CHECK(ht_pro_rect(s, r[i][0], r[i][1], r[i][2], r[i][3], 0, ht_rgb((unsigned)r[i][4])));
}

// Present prev -> next on a glass that shows prev; the glass must then show next, and each damage pixel written once.
static void replay(const ht_scene_t *prev, const ht_scene_t *next, int expect_overlap)
{
    if (prev) paint_all(prev);
    else memset(glass, 0x5a, sizeof glass);   // a glass of garbage: a full paint must replace all of it
    memset(writes, 0, sizeof writes);
    in_flight_buf = -1; overlaps = submits = 0;
    ht_damage_t damage;
    ht_damage(prev, next, &damage);
    uint32_t pushed = 0xdeadbeef;
    (void)pro_frame_present(prev, next, &pushed);
    CHECK(pushed == damage.pixels);   // the heartbeat counts a frame only when something was pushed: identical scenes push 0
    if (prev && !memcmp(prev, next, sizeof *prev)) CHECK(pushed == 0);
    CHECK(in_flight_buf < 0);   // the last DMA was waited for before returning
    ht_raster(next, (ht_rect_t){0, 0, W, H}, full);
    for (int y = 0; y < H; y++)
        for (int x = 0; x < W; x++) {
            const int g = y * W + x;
            CHECK(glass[g] == full[y * W + x]);
            int covered = 0;
            for (int i = 0; i < damage.count; i++) {
                const ht_rect_t d = aligned(damage.rect[i]);
                covered += x >= d.x && x < d.x + d.w && y >= d.y && y < d.y + d.h;
            }
            CHECK(writes[g] == covered);   // damaged pixels, aligned, once per rectangle; the rest never
        }
    if (expect_overlap) CHECK(overlaps > 0);
    CHECK(submits > 0 || damage.count == 0);
}

int main(void)
{
    static ht_scene_t a, b, far_a, far_b;
    // Placed from the glass's edges, so every rectangle lies whole on the Pro's 720 x 720, a 1920 x 480 and the Eye's
    // 412 x 412 glass (the 720 x 720 places are the ones this test always had). X() fits a place on a 720-wide glass
    // onto a narrower one, at odd columns there; 720 and wider keep it.
#define X(v) ((v) * (W < 720 ? W : 720) / 720)
    static const int base[][5] = {{0, 0, W, H, 0x203040}, {X(40), 50, X(200), 100, 0xff0000},
                                  {X(300), H - 320, X(120), 300, 0x00ff00}};
    scene(&a, 3, base);
    // 1. No previous scene: the whole glass, from garbage.
    replay(NULL, &a, 1);
    CHECK(submits == (H + PRO_STRIP_LINES - 1) / PRO_STRIP_LINES);   // a whole glass goes in full-width strips
    // 2. A small edit (one transfer, taller than nothing, narrower than the glass).
    static const int small[][5] = {{0, 0, W, H, 0x203040}, {X(40), 50, X(200), 100, 0xff0000},
                                   {X(300), H - 320, X(120), 300, 0x00ff00}, {X(500), 10, X(30), 20, 0xffffff}};
    scene(&b, 4, small);
    replay(&a, &b, 0);
    // 3. A tall narrow change, off-centre (strips of its own width, many of them, odd bounds).
    static const int tall[][5] = {{0, 0, W, H, 0x203040}, {X(40), 50, X(200), 100, 0xff0000},
                                  {X(300), H - 320, X(120), 300, 0x00ff00}, {X(611), 33, X(77), H - 71, 0x1234ff}};
    scene(&b, 4, tall);
    replay(&a, &b, 1);
    // 4. Scattered changes on both sides of the glass, one at the very corners.
    static const int scat[][5] = {{0, 0, W, H, 0x203040}, {X(40), 50, X(200), 100, 0x00ffff},
                                  {X(300), H - 320, X(120), 300, 0x00ff00}, {0, 0, 7, 9, 0xffff00},
                                  {W - 13, H - 11, 13, 11, 0xff00ff}, {X(350), 5, X(40), H - 20, 0x808080}};
    scene(&b, 6, scat);
    replay(&a, &b, 1);
    // 5. Moving things: the old place and the new place both repaint.
    static const int moved[][5] = {{0, 0, W, H, 0x203040}, {X(40), 50, X(200), 100, 0xff0000},
                                   {X(300), H - 200, X(120), 150, 0x00ff00}};
    scene(&b, 3, moved);
    replay(&a, &b, 0);
    // ... and at the glass's far end, past x = 720 on a wide glass.
    static const int far_from[][5] = {{0, 0, W, H, 0x203040}, {W - X(400), 100, X(300), 200, 0xff8000}};
    static const int far_to[][5] = {{0, 0, W, H, 0x203040}, {W - X(700), 150, X(300), 200, 0xff8000}};
    scene(&far_a, 2, far_from);
    scene(&far_b, 2, far_to);
    replay(&far_a, &far_b, 1);
    // 6. Identical scenes: nothing is pushed.
    replay(&a, &a, 0);
    CHECK(submits == 0);
    // 7. No turn: a full paint lands at (x, y), exactly.
    replay(NULL, &a, 1);
    replay(&a, &b, 1);   // and a damage repaint on top of a glass drawn that way
    ht_raster(&b, (ht_rect_t){0, 0, W, H}, full);
    for (int y = 0; y < H; y += 7)
        for (int x = 0; x < W; x += 5) CHECK(glass[y * W + x] == full[y * W + x]);
    printf("test_pro_frame %dx%d: %d checks passed\n", W, H, checks);
    return 0;
}
