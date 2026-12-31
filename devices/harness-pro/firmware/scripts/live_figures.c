// The figures on Live's keys, cut once on a computer for gen_live_art.py (docs/live-talk.md, "How it looks"): each is drawn two or three times too large by the player that shows it
// elsewhere (pod_pet.c), its outline smoothed there, and made small by the mean of what each point covers. All of one engine's are of one measure and stand on one line.
//   live_figures OUT SIZE   SIZE: 1, or how large they are beside the Pro's. For each picture a line on stdout, "engine works step step_ms steps nods x y w h", x and y from the middle of the key's face; its points go to OUT, four bytes each:
//   red, green and blue, the light that comes through the glass, and how much of what lies under it it hides. The lowest bit of that: a dark point by its edge, which on green hides half.
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/pod_draw.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

enum { N = 720, FEET = 12 };   // FEET: under the middle of the face
static const float SHINES = .9f;   // of its light comes through the glass
typedef struct { const char *engine; pod_scene_t works; int rests_high, works_high, still; bool smooth, nods; float round; } figure_t;   // still: the moment of its loop that it rests in. round: how much of its size it has at work on a round key, whose sides are not as far
static const figure_t FIGURES[] = {
    {"claude", POD_SCENE_WORK_ALT, 64, 80, 1440, false, false, .92f},
    {"codex", POD_SCENE_WORK, 80, 82, 0, true, false, 1},
    {"muse", POD_SCENE_WORK, 82, 84, 3038, true, true, 1},
    {"fo", POD_SCENE_WORK, 80, 82, 0, true, false, 1},
};
static ht_scene_t S;
static uint16_t on_black[N * N], on_white[N * N];
static float big[N * N * 4], ink[N * N * 4];   // light, and how much of what is under it it hides

static float unit(float v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
static float lin(float v) { return v <= .04045f ? v / 12.92f : powf((v + .055f) / 1.055f, 2.4f); }
static float srgb(float v) { v = unit(v); return v <= .0031308f ? 12.92f * v : 1.055f * powf(v, 1 / 2.4f) - .055f; }

static void large(const figure_t *f, bool works, uint32_t now)   // on black and on white: what differs is seen through
{
    const int side = works ? 340 : 400;
    ht_scene_clear(&S, 0);
    pod_pet_draw_flat(&S, N / 2 - side / 2, N / 2 - side / 2, side, f->engine, works ? f->works : POD_SCENE_REST, works ? now : (uint32_t)f->still, 0, 0, works ? 16 : 24);
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == POD_CELL) S.runs[i].text[0] = 0;   // on both grounds, not on the one of its colour (pod_cell_flat)
    S.background = 0;
    ht_raster(&S, (ht_rect_t){0, 0, N, N}, on_black);
    S.background = 0xFFFF;
    ht_raster(&S, (ht_rect_t){0, 0, N, N}, on_white);
    for (int i = 0; i < N * N; i++) {
        const unsigned d = on_black[i], w = on_white[i];
        float k = unit(1 - ((float)(w >> 5 & 63) - (float)(d >> 5 & 63)) / 63.f);
        if (k < .03f) k = 0;
        const float s = k > 0 ? 1 / k : 0;
        float *o = big + 4 * i;
        o[0] = k * lin(unit((float)(d >> 11) / 31.f * s));
        o[1] = k * lin(unit((float)(d >> 5 & 63) / 63.f * s));
        o[2] = k * lin(unit((float)(d & 31) / 31.f * s));
        o[3] = k;
    }
}

// Black eyes may be holes in it, which nobody sees on black and everybody on green: what the outside does not reach, and is small, is made solid.
static void heal(void)
{
    static unsigned char seen[N * N];
    static int q[N * N];
    memset(seen, 0, sizeof seen);
    int n = 0, at = 0;
    q[n++] = 0;
    seen[0] = 1;
#define GO(i) if (!seen[i] && big[4 * (i) + 3] < .97f) { seen[i] = 1; q[n++] = i; }
    for (int pass = 0, i = 0;;) {
        const int from = at;
        while (at < n) {
            const int c = q[at++], x = c % N, y = c / N;
            if (x) GO(c - 1)
            if (x < N - 1) GO(c + 1)
            if (y) GO(c - N)
            if (y < N - 1) GO(c + N)
        }
        if (pass && n - from < 1200) for (int k = from; k < n; k++) big[4 * q[k] + 3] = 1;
        pass = 1;
        while (i < N * N && (seen[i] || big[4 * i + 3] >= .97f)) i++;
        if (i == N * N) break;
        at = n;
        seen[i] = 1;
        q[n++] = i;
    }
#undef GO
}

// A sprite's edge is a staircase: its outline is found anew in the large picture, soft over one of its own dots.
static void smooth(void)
{
    enum { R = 6 };
    static float a[N * N * 4], c[N * N * 4];
    float g[R + 1], all = 0;
    for (int i = 0; i <= R; i++) { g[i] = expf((float)(-i * i) / 14.f); all += i ? 2 * g[i] : g[i]; }
    memset(a, 0, sizeof a);
    memset(c, 0, sizeof c);
    for (int y = 0; y < N; y++) for (int x = R; x < N - R; x++) for (int i = -R; i <= R; i++) for (int k = 0; k < 4; k++) a[4 * (y * N + x) + k] += g[abs(i)] / all * big[4 * (y * N + x + i) + k];
    for (int y = R; y < N - R; y++) for (int i = -R; i <= R; i++) for (int x = 0; x < N; x++) for (int k = 0; k < 4; k++) c[4 * (y * N + x) + k] += g[abs(i)] / all * a[4 * ((y + i) * N + x) + k];
    for (int i = 0; i < N * N; i++) {
        float *t = big + 4 * i, *n = c + 4 * i;
        if (n[3] < .01f) { memset(t, 0, 4 * sizeof *t); continue; }
        const float in = unit((n[3] - .36f) / .34f), own = unit((n[3] - .8f) / .2f), full = in * in * (3 - 2 * in);
        for (int k = 0; k < 3; k++) t[k] = full * (own * t[k] + (1 - own) * n[k] / n[3]);
        t[3] = full;
    }
}

static void bounds(const float *of, float least, int b[4])
{
    b[0] = b[1] = N;
    b[2] = b[3] = 0;
    for (int y = 0; y < N; y++) for (int x = 0; x < N; x++) if (of[4 * (y * N + x) + 3] > least) {
        if (x < b[0]) b[0] = x;
        if (y < b[1]) b[1] = y;
        if (x >= b[2]) b[2] = x + 1;
        if (y >= b[3]) b[3] = y + 1;
    }
}

static void small(float x, float y, float zoom)   // each point is the mean of what it covers of the large one, whose corner comes to (x, y)
{
    enum { Q = 6 };
    memset(ink, 0, sizeof ink);
    for (int Y = 0; Y < N; Y++) for (int X = 0; X < N; X++) for (int j = 0; j < Q; j++) for (int i = 0; i < Q; i++) {
        const float u = ((float)X + ((float)i + .5f) / Q - x) / zoom, v = ((float)Y + ((float)j + .5f) / Q - y) / zoom;
        if (u < 0 || v < 0 || u >= N || v >= N) continue;
        const float *o = &big[4 * ((int)v * N + (int)u)];
        for (int c = 0; c < 4; c++) ink[4 * (Y * N + X) + c] += o[c] / (Q * Q);
    }
}

static void cut(const figure_t *f, bool works, int step, int steps, uint32_t step_ms, FILE *out)
{
    int b[4];
    bounds(ink, .004f, b);
    printf("%s %d %d %u %d %d %d %d %d %d\n", f->engine, works, step, (unsigned)step_ms, steps, f->nods, b[0] - N / 2, b[1] - N / 2, b[2] - b[0], b[3] - b[1]);
    for (int y = b[1]; y < b[3]; y++) for (int x = b[0]; x < b[2]; x++) {
        const float *t = &ink[4 * (y * N + x)];
        bool edge = false;
        if (t[3] >= .05f && fmaxf(t[0], fmaxf(t[1], t[2])) <= .10f * t[3])
            for (int j = -3; j <= 3; j++) for (int i = -3; i <= 3; i++) edge |= ink[4 * ((y + j) * N + x + i) + 3] < .05f;
        for (int c = 0; c < 3; c++) fputc((int)(255 * srgb(SHINES * t[c]) + .5f), out);
        fputc((int)(127 * unit(t[3]) + .5f) * 2 + edge, out);
    }
}

int main(int argc, char **argv)
{
    if (argc != 3) return 2;
    const float size = strtof(argv[2], NULL);
    FILE *out = fopen(argv[1], "wb");
    if (!out) return 3;
    for (size_t i = 0; i < sizeof FIGURES / sizeof FIGURES[0]; i++) for (int works = 0; works < 2; works++) {
        const figure_t *f = &FIGURES[i];
        // Its measure is taken once, at rest, and at work where the builder has his helmet on: no step of it is larger than another.
        int b[4];
        large(f, works, 109400);
        heal();
        if (f->smooth) smooth();
        bounds(big, .4f, b);
        const float zoom = size * (size < 1 && works ? f->round : 1) * (float)(works ? f->works_high : f->rests_high) / (float)(b[3] - b[1]), middle = (float)(b[0] + b[2]) * .5f, foot = (float)b[3];
        uint32_t step_ms = 0;
        const int steps = works ? (int)pod_pet_steps(f->engine, f->works, &step_ms) : 1;
        for (int step = 0; step < steps; step++) {
            large(f, works, (uint32_t)step * step_ms + 1);
            heal();
            if (f->smooth) smooth();
            small(N / 2 - middle * zoom, N / 2 + FEET * size - foot * zoom, zoom);
            cut(f, works, step, steps, step_ms, out);
        }
    }
    return fclose(out);
}
