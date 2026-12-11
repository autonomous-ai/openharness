// The Eye's screens (screens/eye_screens.h) as scene queries, as the Pro's view tests do: the spec's copy, the asker
// and lab named while capturing (spec test 6), red only while capturing, long or odd names inside the round glass, the
// frame drawn whole, the shutter, the wave and the Verdict. argv[1] (the wire's vectors) is not used here.
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/pod_draw.h"
#include "pro_canvas.h"
#include "screens/eye_art.h"
#include "screens/eye_fonts.h"
#include "screens/eye_screens.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

enum { K_TEXT = 1, K_RECT, K_IMAGE, K_RECT_AA };   // pro_canvas.c's private run kinds, as the Pro's tests name them
enum { GLASS = 412, MID = GLASS / 2 };

static ht_scene_t S;
static eye_view_t V;
static uint16_t px[GLASS * GLASS];
static uint16_t frame[EYE_FRAME_W * EYE_FRAME_H];

static uint16_t red(void) { return ht_rgb(0xff453a); }

static void view(eye_screen_t screen)
{
    memset(&V, 0, sizeof V);
    V.screen = screen;
    strcpy(V.agent, "Builder08");
    strcpy(V.lab, "Anthropic");
    strcpy(V.engine, "Claude Code");
}
static void build(uint32_t now_ms) { eye_screens_build(&S, &V, now_ms); }
static void raster(void) { ht_raster(&S, (ht_rect_t){0, 0, GLASS, GLASS}, px); }
static uint16_t at(int x, int y) { return px[y * GLASS + x]; }
static unsigned luma(uint16_t c) { return (c >> 11) * 2 + ((c >> 5) & 63) + (c & 31) * 2; }

static const ht_run_t *text(const char *t)
{
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, t)) return &S.runs[i];
    return NULL;
}
static const ht_run_t *text_with(const char *part)
{
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && strstr(S.runs[i].text, part)) return &S.runs[i];
    return NULL;
}
static const ht_run_t *image(const ht_pro_bitmap_t *b)
{
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_IMAGE && S.runs[i].bitmap.pixels == b->pixels) return &S.runs[i];
    return NULL;
}
static const ht_run_t *kind_in(int kind, uint16_t fg)
{
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == kind && S.runs[i].fg == fg) return &S.runs[i];
    return NULL;
}
static bool any_red_run(void)
{
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].fg == red()) return true;
    return false;
}
static bool ends_with(const char *s, const char *tail)
{
    size_t n = strlen(s), k = strlen(tail);
    return n >= k && !memcmp(s + n - k, tail, k);
}
static bool valid_utf8(const char *s)
{
    for (const unsigned char *p = (const unsigned char *)s; *p;) {
        int n = *p < 0x80 ? 0 : *p >= 0xc2 && *p < 0xe0 ? 1 : *p >= 0xe0 && *p < 0xf0 ? 2 : *p >= 0xf0 && *p < 0xf5 ? 3 : -1;
        if (n < 0) return false;
        p++;
        for (int i = 0; i < n; i++, p++)
            if ((*p & 0xc0) != 0x80) return false;
    }
    return true;
}
static bool inside_glass(int x, int y)
{
    return (x - MID) * (x - MID) + (y - MID) * (y - MID) <= MID * MID;
}

static const eye_screen_t ALL[] = {EYE_SCR_READY,   EYE_SCR_AIM,       EYE_SCR_AIMED,   EYE_SCR_LOOKING,
                                   EYE_SCR_SENT,    EYE_SCR_LISTENING, EYE_SCR_VERDICT, EYE_SCR_DARK,
                                   EYE_SCR_COVERED, EYE_SCR_UNPLUGGED, EYE_SCR_OFF};
enum { N_ALL = sizeof ALL / sizeof ALL[0] };

// Spec test 6: the Looking and Listening scenes name the agent and lab eye.look sent, the engine below them.
static void looking_names_asker_and_lab(void)
{
    view(EYE_SCR_LOOKING);
    build(0);
    const ht_run_t *who = text("Builder08 · Anthropic is looking"), *engine = text("Claude Code");
    CHECK(who && engine && engine->y > who->y);
    view(EYE_SCR_LISTENING);
    build(0);
    who = text("Builder08 · Anthropic is listening");
    engine = text("Claude Code");
    CHECK(who && engine && engine->y > who->y);
}

// The PM's first term on the glass: the red dot (9 px at top centre, y 22) and the red ring (radius 200, a 3 px band)
// on Aim, Looking and Listening, and no red anywhere on any other screen.
static void signal_drawn_only_while_capturing(void)
{
    for (int i = 0; i < EYE_FRAME_W * EYE_FRAME_H; i++) frame[i] = ht_rgb(0x808080);   // no red in the picture
    for (int i = 0; i < N_ALL; i++) {
        view(ALL[i]);
        V.frame = frame;
        strcpy(V.next, "Builder02");
        strcpy(V.text, "\xe2\x9c\x97 Hat cut off");
        V.ring = EYE_RING_FAIL;
        V.secs_left = 3;
        build(5000);
        raster();
        if (eye_view_signal(&V)) {
            const ht_run_t *dot = kind_in(K_RECT_AA, red());
            CHECK(dot && dot->y == 22 && dot->w == 9 && dot->pro_height == 9);
            CHECK(dot->x + dot->w / 2 >= MID - 1 && dot->x + dot->w / 2 <= MID);
            CHECK(kind_in(POD_ARC, red()));
            // The band 197..200 from the centre: rows 6..8 at the top, columns 6..8 at the left, and the mirror sides.
            CHECK(at(MID, 7) == red() && at(7, MID) == red() && at(GLASS - 8, MID) == red() && at(MID, GLASS - 8) == red());
            CHECK(at(MID, 3) != red() && at(MID, 12) != red() && at(12, MID) != red());
            CHECK(at(MID, 26) == red());
        } else {
            CHECK(!any_red_run());
            for (int p = 0; p < GLASS * GLASS; p++) CHECK(px[p] != red());
        }
    }
}

// The spec's copy on each screen, word for word, and the "next" pill on Ready and Looking only while one waits.
static void copy_per_screen(void)
{
    static const struct { eye_screen_t screen; const char *copy[3]; } want[] = {
        {EYE_SCR_READY, {"Ready"}},
        {EYE_SCR_AIM, {"Aim at the device", "Fit it inside the guide \xc2\xb7 about 30 cm", "Done"}},
        {EYE_SCR_AIMED, {"Aimed", "Ready to look"}},
        {EYE_SCR_LOOKING, {"Builder08 \xc2\xb7 Anthropic is looking", "Claude Code"}},
        {EYE_SCR_SENT, {"Sent to Builder08", "Whole frame"}},
        {EYE_SCR_LISTENING, {"Builder08 \xc2\xb7 Anthropic is listening", "Claude Code"}},
        {EYE_SCR_DARK, {"Too dark", "Turn on the bench light"}},
        {EYE_SCR_COVERED, {"Lens covered", "Uncover the lens"}},
        {EYE_SCR_UNPLUGGED, {"Unplugged", "Plug into your Mac"}},
        {EYE_SCR_OFF, {"Eye off", "Agents are told it's off", "Hold to turn on"}},
    };
    for (size_t i = 0; i < sizeof want / sizeof want[0]; i++) {
        view(want[i].screen);
        build(0);
        for (int k = 0; k < 3 && want[i].copy[k]; k++) {
            if (!text(want[i].copy[k])) fprintf(stderr, "screen %d lacks \"%s\"\n", want[i].screen, want[i].copy[k]);
            CHECK(text(want[i].copy[k]));
        }
        CHECK(!text_with(" next"));
        strcpy(V.next, "Builder02");
        build(0);
        bool pill = want[i].screen == EYE_SCR_READY || want[i].screen == EYE_SCR_LOOKING;
        CHECK(pill == (text("Builder02 next") != NULL));
    }
    // The faces and icons the plan names, the sun at the mockup's 32 x 32.
    static const struct { eye_screen_t screen; const ht_pro_bitmap_t *art; } faces[] = {
        {EYE_SCR_READY, &eye_face},          {EYE_SCR_AIMED, &eye_face_happy},  {EYE_SCR_UNPLUGGED, &eye_face_sleep},
        {EYE_SCR_COVERED, &eye_face_sleep},  {EYE_SCR_DARK, &eye_icon_sun},     {EYE_SCR_OFF, &eye_icon_eyeoff},
    };
    for (size_t i = 0; i < sizeof faces / sizeof faces[0]; i++) {
        view(faces[i].screen);
        build(0);
        const ht_run_t *r = image(faces[i].art);
        CHECK(r && r->w == faces[i].art->width && r->x + r->w / 2 == MID);
    }
    view(EYE_SCR_DARK);
    build(0);
    CHECK(image(&eye_icon_sun)->w == 32 && image(&eye_icon_sun)->pro_height == 32);
}

// Too dark is an error like Lens covered and Unplugged: the same heading in the same face and place, the same second
// line, and its 32 x 32 amber sun in place of their face, centred, its foot where the face's box ends.
static void too_dark_like_other_errors(void)
{
    static const struct { eye_screen_t screen; const char *head, *second; } errors[] = {
        {EYE_SCR_COVERED, "Lens covered", "Uncover the lens"},
        {EYE_SCR_UNPLUGGED, "Unplugged", "Plug into your Mac"},
        {EYE_SCR_DARK, "Too dark", "Turn on the bench light"},
    };
    ht_run_t head[3], second[3], face;
    for (int i = 0; i < 3; i++) {
        view(errors[i].screen);
        build(0);
        CHECK(text(errors[i].head) && text(errors[i].second));
        head[i] = *text(errors[i].head);
        second[i] = *text(errors[i].second);
        if (i == 0) {
            CHECK(image(&eye_face_sleep));
            face = *image(&eye_face_sleep);
        }
    }
    for (int i = 1; i < 3; i++) {
        CHECK(head[i].pro_font == head[0].pro_font && head[i].y == head[0].y && head[i].fg == head[0].fg);
        CHECK(second[i].pro_font == second[0].pro_font && second[i].y == second[0].y && second[i].fg == second[0].fg);
    }
    view(EYE_SCR_DARK);
    build(0);
    const ht_run_t *sun = image(&eye_icon_sun);
    CHECK(sun && !image(&eye_face_sleep) && sun->y + sun->pro_height == face.y + face.pro_height);
    view(EYE_SCR_OFF);
    build(0);
    CHECK(text("Eye off") && text("Eye off")->pro_font == head[2].pro_font);
}

// The Verdict's text lines (the runs in the ring's colour, top first), at most 3; how many.
static int verdict_lines(uint16_t tone, const ht_run_t *lines[3])
{
    int n = 0;
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && S.runs[i].fg == tone && n < 3) lines[n++] = &S.runs[i];
    return n;
}

// A Verdict line's box stays 16 px inside the ring's inner edge (197 px from the centre): 181 px.
static bool clear_of_ring(const ht_run_t *r)
{
    ht_rect_t b = ht_run_bounds(r);
    for (int c = 0; c < 4; c++) {
        int x = b.x + (c & 1) * b.w - MID, y = b.y + (c >> 1) * b.h - MID;
        if (x * x + y * y > 181 * 181) return false;
    }
    return true;
}

// The Verdict: the agent, the text in at most two lines in the ring's colour, the ring by the leading mark. Each text
// takes the largest Eye face (ey_30, ey_24, ey_17, ey_14) in which it fits in two lines 16 px inside the ring, one face
// for the whole text, broken at the word that makes the longer line shortest; only a text even ey_14 cannot hold is
// cut, with …, on its second line.
static void verdict(void)
{
    static const struct { eye_ring_t ring; unsigned rgb; const char *text; } rings[] = {
        {EYE_RING_PASS, 0x34c759, "\xe2\x9c\x93 Pass"},
        {EYE_RING_FAIL, 0xffb340, "\xe2\x9c\x97 Hat cut off"},
        {EYE_RING_PLAIN, 0xf5f5f7, "Matches its golden"},
        {EYE_RING_FAIL, 0xffb340, "\xe2\x9c\x97 The screen is still blank"},   // verdict:fail, 358 px of ey_30
    };
    for (size_t i = 0; i < sizeof rings / sizeof rings[0]; i++) {
        view(EYE_SCR_VERDICT);
        V.ring = rings[i].ring;
        strcpy(V.text, rings[i].text);
        build(0);
        CHECK(text("Builder08"));
        CHECK(kind_in(POD_ARC, ht_rgb(rings[i].rgb)));
        const ht_run_t *t = text(rings[i].text);
        CHECK(t && t->fg == ht_rgb(rings[i].rgb) && t->pro_font == &ey_30 && clear_of_ring(t));
    }
    // Longer texts, the ✓ ring: two lines broken at a space, joined by it the text, in the face that holds them; sixty
    // wide letters fit no face, so ey_14 cuts them with …. The second, balanced, is 305 px a line in ey_24; ey_30's
    // best (over 352 px) would reach the margin.
    char wide[EYE_TEXT_MAX + 1];
    memset(wide, 'W', EYE_TEXT_MAX);
    wide[EYE_TEXT_MAX] = 0;
    const struct { const char *text; const ht_pro_font_t *face; bool cut; } longer[] = {
        {"\xe2\x9c\x93 The new face is on the dial and each label reads clear now", &ey_24, false},   // verdict:long
        {"Hat cut off at the left edge of the frame, fixing the crop", &ey_24, false},
        {"\xe2\x9c\x93 The dial shows the new face", &ey_30, false},   // verdict:pass
        {wide, &ey_14, true},
    };
    for (size_t i = 0; i < sizeof longer / sizeof longer[0]; i++) {
        view(EYE_SCR_VERDICT);
        V.ring = EYE_RING_PASS;
        strcpy(V.text, longer[i].text);
        build(0);
        const ht_run_t *lines[3];
        int n = verdict_lines(ht_rgb(0x34c759), lines);
        CHECK(n == 2 && lines[1]->y > lines[0]->y);
        for (int k = 0; k < n; k++) {
            if (lines[k]->pro_font != longer[i].face)
                fprintf(stderr, "verdict \"%s\": line %d \"%s\" in a face %d px high\n", longer[i].text, k,
                        lines[k]->text, lines[k]->pro_font->height);
            CHECK(lines[k]->pro_font == longer[i].face && clear_of_ring(lines[k]));
        }
        CHECK(!ends_with(lines[0]->text, "\xe2\x80\xa6"));
        CHECK(ends_with(lines[1]->text, "\xe2\x80\xa6") == longer[i].cut);
        if (!longer[i].cut) {
            char joined[2 * HT_TEXT_BYTES];
            snprintf(joined, sizeof joined, "%s %s", lines[0]->text, lines[1]->text);
            CHECK(!strcmp(joined, V.text));
            // Balanced: no other word break gives a shorter longer line.
            const ht_pro_font_t *f = longer[i].face;
            int w0 = ht_pro_width(f, lines[0]->text), w1 = ht_pro_width(f, lines[1]->text), longest = w0 > w1 ? w0 : w1;
            for (size_t k = 0; V.text[k]; k++) {
                if (V.text[k] != ' ') continue;
                char head[EYE_TEXT_BYTES];
                memcpy(head, V.text, k);
                head[k] = 0;
                int a = ht_pro_width(f, head), b = ht_pro_width(f, V.text + k + 1);
                if ((a > b ? a : b) < longest)
                    fprintf(stderr, "verdict \"%s\": the break at %zu gives %d px, under %d\n", V.text, k,
                            a > b ? a : b, longest);
                CHECK((a > b ? a : b) >= longest);
            }
        }
    }
}

// Review Focus 3: a 63-byte agent and lab (ASCII, Vietnamese, emoji, a sequence cut short) stay inside the round glass
// on every screen, as whole UTF-8, cut with …, and the capture line still says who looks and from which lab.
static void long_names_stay_on_glass(void)
{
    char names[4][EYE_NAME_MAX];
    memset(names[0], 'W', EYE_NAME_MAX - 1);
    names[0][EYE_NAME_MAX - 1] = 0;
    const char *viet = "Nguy\xe1\xbb\x85n Th\xe1\xbb\x8b Minh Khai \xc4\x90\xe1\xbb\xa9" "c Tr\xe1\xbb\x8dng ";
    names[1][0] = 0;
    while (strlen(names[1]) + strlen(viet) < EYE_NAME_MAX) strcat(names[1], viet);
    names[2][0] = 0;
    while (strlen(names[2]) + 8 < EYE_NAME_MAX) strcat(names[2], "Bot \xf0\x9f\x98\x80 ");
    memset(names[3], 'A', EYE_NAME_MAX - 3);
    names[3][EYE_NAME_MAX - 3] = '\xe1';   // the first two bytes of a three-byte letter
    names[3][EYE_NAME_MAX - 2] = '\xbb';
    names[3][EYE_NAME_MAX - 1] = 0;
    for (int k = 0; k < 4; k++) {
        for (int i = 0; i < N_ALL; i++) {
            view(ALL[i]);
            strcpy(V.agent, names[k]);
            strcpy(V.lab, names[k]);
            strcpy(V.engine, names[k]);
            strcpy(V.next, names[k]);
            strcpy(V.text, "\xe2\x9c\x93 Pass");
            V.secs_left = 30;
            build(0);
            for (int r = 0; r < S.count; r++) {
                if (S.runs[r].pro_kind != K_TEXT) continue;
                ht_rect_t b = ht_run_bounds(&S.runs[r]);
                bool in = inside_glass(b.x, b.y) && inside_glass(b.x + b.w, b.y) && inside_glass(b.x, b.y + b.h) &&
                          inside_glass(b.x + b.w, b.y + b.h);
                if (!in) fprintf(stderr, "name %d screen %d: \"%s\" leaves the glass\n", k, ALL[i], S.runs[r].text);
                CHECK(in);
                CHECK(valid_utf8(S.runs[r].text));
            }
            if (ALL[i] == EYE_SCR_LOOKING || ALL[i] == EYE_SCR_LISTENING) {
                const char *doing = ALL[i] == EYE_SCR_LOOKING ? " is looking" : " is listening";
                const ht_run_t *who = text_with(doing);
                CHECK(who && ends_with(who->text, doing) && strstr(who->text, "\xe2\x80\xa6 \xc2\xb7 "));
            }
            if (ALL[i] == EYE_SCR_SENT) CHECK(text_with("Sent to ") && text_with("\xe2\x80\xa6"));
        }
    }
}

// The frame, upright from the camera task, drawn whole and centred: 320 x 240 at (46, 86), its revision for damage.
// Looking past its shutter: the shutter draws a faded copy (shutter_fade_keeps_ramp_smooth).
static void frame_drawn_whole(void)
{
    static const eye_screen_t with_frame[] = {EYE_SCR_AIM, EYE_SCR_LOOKING, EYE_SCR_SENT};
    for (size_t i = 0; i < sizeof with_frame / sizeof with_frame[0]; i++) {
        view(with_frame[i]);
        V.frame = frame;
        V.frame_rev = 7;
        build(300);
        const ht_pro_bitmap_t b = {frame, NULL, EYE_FRAME_W, EYE_FRAME_H, 0, NULL};
        const ht_run_t *r = image(&b);
        CHECK(r && r->x == 46 && r->y == 86 && r->w == EYE_FRAME_W && r->pro_height == EYE_FRAME_H);
        CHECK(r->bitmap.revision == 7);
    }
}

// One soft white flash over Looking from shot_ms: brightest at once, fainter at 120 ms, gone at 300 ms.
static void shutter(void)
{
    unsigned glow[3];
    static const uint32_t after[3] = {0, 120, 300};
    for (int i = 0; i < 3; i++) {
        view(EYE_SCR_LOOKING);
        V.frame = frame;
        V.shot_ms = 1000;
        build(1000 + after[i]);
        raster();
        glow[i] = luma(at(MID, 380));   // black glass below the frame, clear of the ring and the pill
    }
    CHECK(glow[0] > glow[1] && glow[1] > 0 && glow[2] == 0);
    CHECK(glow[0] < luma(ht_rgb(0xffffff)));   // soft: never a full white
}

// The shutter fades the frame without banding it: a grey ramp, black to white across the frame, stays a ramp through
// the flash. Faded to a sixth of its contrast, the ramp spans five RGB565 levels; rounded per pixel, each becomes a
// band 60 px wide, and R and B step at other columns than G, so the bands alternate green and magenta. So in each
// 4 x 4 block of the frame the mean of each channel never falls left to right, and never rises from one block to the
// next by more than the source's own rise there, faded by as much as the whole ramp was, and a quarter of a level (a
// dithered block that straddles a source step is off by up to that; rounded per pixel, a step is a whole level): no
// step bigger than the source's. The frame's corners reach the ring, drawn over them: blocks are read 190 px from
// the centre.
static void shutter_fade_keeps_ramp_smooth(void)
{
    enum { BX = EYE_FRAME_W / 4, R2 = 190 * 190 };
    for (int y = 0; y < EYE_FRAME_H; y++)
        for (int x = 0; x < EYE_FRAME_W; x++) {
            unsigned g = (unsigned)(x * 255 / (EYE_FRAME_W - 1));
            frame[y * EYE_FRAME_W + x] = ht_rgb(g << 16 | g << 8 | g);
        }
    static const uint32_t after[] = {0, 60, 120, 200, 280};
    static const struct { int shift; unsigned mask; } ch[3] = {{11, 31}, {5, 63}, {0, 31}};
    uint32_t revision[sizeof after / sizeof after[0]];
    for (size_t i = 0; i < sizeof after / sizeof after[0]; i++) {
        view(EYE_SCR_LOOKING);
        V.frame = frame;
        V.frame_rev = 7;
        V.shot_ms = 1000;
        build(1000 + after[i]);
        // The faded frame where the frame goes, whole, with a revision of its own each tick: damage repaints it.
        const ht_run_t *img = NULL;
        for (int r = 0; r < S.count && !img; r++)
            if (S.runs[r].pro_kind == K_IMAGE) img = &S.runs[r];
        CHECK(img && img->x == 46 && img->y == 86 && img->w == EYE_FRAME_W && img->pro_height == EYE_FRAME_H);
        revision[i] = img->bitmap.revision;
        for (size_t k = 0; k < i; k++) CHECK(revision[k] != revision[i]);
        raster();
        for (int by = 0; by < EYE_FRAME_H; by += 4)
            for (int c = 0; c < 3; c++) {
                // Sixteen pixels' levels a block (its mean in sixteenths of a level), the blocks clear of the ring.
                int out[BX], src[BX], first = -1, last = -1;
                for (int b = 0; b < BX; b++) {
                    int x0 = 46 + 4 * b - MID, x1 = x0 + 3, y0 = 86 + by - MID, y1 = y0 + 3;
                    if (x0 * x0 + y0 * y0 > R2 || x1 * x1 + y0 * y0 > R2 || x0 * x0 + y1 * y1 > R2 ||
                        x1 * x1 + y1 * y1 > R2)
                        continue;
                    if (first < 0) first = b;
                    last = b;
                    out[b] = src[b] = 0;
                    for (int k = 0; k < 16; k++) {
                        int x = 4 * b + k % 4, y = by + k / 4;
                        out[b] += (at(46 + x, 86 + y) >> ch[c].shift) & ch[c].mask;
                        src[b] += (frame[y * EYE_FRAME_W + x] >> ch[c].shift) & ch[c].mask;
                    }
                }
                if (first < 0) continue;
                // The fade: the out ramp's rise over the source's, across the row.
                int span_out = out[last] - out[first], span_src = src[last] - src[first];
                CHECK(span_src > 0 && span_out > 0);
                for (int b = first + 1; b <= last; b++) {
                    int rise = out[b] - out[b - 1];
                    bool smooth = rise >= 0 && rise * span_src <= (src[b] - src[b - 1]) * span_out + 4 * span_src;
                    if (!smooth)
                        fprintf(stderr, "shutter@%u channel %d block (%d, %d): %d after %d; the source rose %d, "
                                "the ramp %d of %d\n", (unsigned)after[i], c, 4 * b, by, out[b], out[b - 1],
                                src[b] - src[b - 1], span_out, span_src);
                    CHECK(smooth);
                }
            }
    }
}

// The PM's term: the screen names the asker and lab for the whole capture, the shutter included. In every shutter
// frame the header (the asker line, the engine under it, the red dot) is drawn after the flash in its normal ink, on
// black: no run drawn before it under its box is lit, so the flash never washes it out. The red ring and the dot's halo
// are the signal's own, drawn with it.
static void shutter_keeps_header_readable(void)
{
    static const uint32_t after[] = {0, 60, 120, 200, 280};
    for (size_t i = 0; i < sizeof after / sizeof after[0]; i++) {
        view(EYE_SCR_LOOKING);
        V.frame = frame;
        V.shot_ms = 1000;
        build(1000 + after[i]);
        int flash = -1;   // the flash: the first lit plain rect
        for (int r = 0; r < S.count && flash < 0; r++)
            if (S.runs[r].pro_kind == K_RECT && S.runs[r].fg) flash = r;
        CHECK(flash >= 0);
        const ht_run_t *head[3] = {text("Builder08 \xc2\xb7 Anthropic is looking"), text("Claude Code"),
                                   kind_in(K_RECT_AA, ht_pro_over(red(), 0, 56))};
        const uint16_t ink[3] = {ht_rgb(0xf5f5f7), ht_rgb(0x8e8e93), ht_pro_over(red(), 0, 56)};
        const ht_run_t *dot = kind_in(K_RECT_AA, red());
        CHECK(dot && head[2] && dot > head[2]);
        for (int k = 0; k < 3; k++) {
            CHECK(head[k] && head[k]->fg == ink[k] && head[k] - S.runs > flash);
            ht_rect_t b = ht_run_bounds(head[k]);
            for (const ht_run_t *r = S.runs; r < head[k]; r++) {
                if (r->pro_kind == POD_ARC && r->fg == red()) continue;
                ht_rect_t o = ht_run_bounds(r);
                bool overlap = o.x < b.x + b.w && b.x < o.x + o.w && o.y < b.y + b.h && b.y < o.y + o.h;
                if (overlap && r->fg) fprintf(stderr, "shutter@%u: run %d is lit under \"%s\"\n", (unsigned)after[i],
                                              (int)(r - S.runs), head[k]->pro_kind == K_TEXT ? head[k]->text : "dot");
                CHECK(!overlap || !r->fg);
            }
        }
        raster();
        const ht_run_t *who = head[0];
        CHECK(at(who->x - 3, who->y + who->pro_height / 2) == 0);   // beside the asker line: the glass's black
    }
}

// The level wave (10 bars of 7 px in the accent, 96 px at most, in the box from y 132) and the seconds left in ey_30.
static void listening_wave_and_count(void)
{
    view(EYE_SCR_LISTENING);
    for (int i = 0; i < EYE_WAVE_BARS; i++) V.level[i] = (uint8_t)(i * 28);
    V.level[EYE_WAVE_BARS - 1] = 255;
    V.secs_left = 3;
    build(0);
    const ht_run_t *count = text("3 s");
    CHECK(count && count->pro_font == &ey_30);
    int bars = 0, last_h = -1;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind != K_RECT_AA || r->fg != ht_rgb(0x7d9bff)) continue;
        CHECK(r->w == 7 && r->pro_height >= last_h && r->y >= 132 && r->y + r->pro_height <= 132 + 96);
        last_h = r->pro_height;
        bars++;
    }
    CHECK(bars == EYE_WAVE_BARS && last_h == 96);
}

int main(void)
{
    looking_names_asker_and_lab();
    signal_drawn_only_while_capturing();
    copy_per_screen();
    too_dark_like_other_errors();
    verdict();
    long_names_stay_on_glass();
    frame_drawn_whole();
    shutter();
    shutter_keeps_header_readable();
    shutter_fade_keeps_ramp_smooth();
    listening_wave_and_count();
    printf("test_eye_screens: %d checks passed\n", checks);
    return 0;
}
