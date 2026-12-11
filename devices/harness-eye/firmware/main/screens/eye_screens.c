#include "screens/eye_screens.h"

#include <stdio.h>
#include <string.h>

#include "pod/pod_draw.h"
#include "pod/pod_mem.h"
#include "pro_canvas.h"
#include "screens/eye_art.h"
#include "screens/eye_fonts.h"

_Static_assert(HT_WIDTH == 412 && HT_HEIGHT == 412, "the Eye's glass is 412 x 412");

// Geometry, in glass pixels, from the mockup's figures where it has one.
enum {
    MID = HT_WIDTH / 2,          // the glass's centre, both ways
    TEXT_R = 194,                // text stays inside the capture ring's band (197..200 from the centre)
    VERDICT_R = 181,             // the Verdict's text, 16 px inside the ring's inner edge: it never crowds the ring
    BIG_W = 308, MID_W = 284,    // the mockup's .big and .mid boxes (52 and 64 px from each side)
    KICK_Y = 58,                 // the mockup's one-line header (.kick)
    ASKER_Y = 44, ENGINE_Y = 64, // the asker line and the engine under it, both above the frame
    FRAME_X = (HT_WIDTH - EYE_FRAME_W) / 2, FRAME_Y = (HT_HEIGHT - EYE_FRAME_H) / 2,   // whole and centred: (46, 86)
    FACE_Y = 84, BIG_Y = 240, SECOND_Y = BIG_Y + 44,
    BELOW_FRAME_Y = 330,         // a line under the frame (Aim's small line)
    HINT_Y = 352,                // the mockup's .hint (bottom 44), under Aim's small line
    PILL_H = 30, PILL_Y = HT_HEIGHT - 52 - PILL_H, PILL_PAD = 12,
    SENT_Y = 328, SENT_SMALL_Y = 360,
    WAVE_TOP = 132, WAVE_H = 96, BAR_W = 7, BAR_GAP = 6, BAR_MIN = 4, COUNT_Y = 252,
    OFF_ICON_Y = 120, ICON_BIG_Y = 200, OFF_SECOND_Y = 244,   // Eye off, as the mockup draws it
    SUN_Y = FACE_Y + 140 - 32,   // Too dark's sun (32 px) in place of the errors' face (140 px), its foot where it ends
    SHUTTER_MS = 300, SHUTTER_PEAK = 217,   // the mockup's flash: .85 white, gone by 300 ms
};
// One ring for capture and the Verdict: the mockup's 3 px band inset 6 px (outer radius 200), in sixteenths.
enum { RING_R16 = 3176, RING_W16 = 48 };

static const char ELLIPSIS[] = "\xe2\x80\xa6";

static int imax(int a, int b) { return a > b ? a : b; }
static int iabs(int a) { return a < 0 ? -a : a; }

// The widest centred line whose box (rows y..y+h) stays inside the text circle: its chord at the box's row farthest
// from the centre.
static int chord_in(int r, int y, int h)
{
    int dy = imax(iabs(y - MID), iabs(y + h - MID));
    return dy >= r ? 0 : 2 * (int)ht_pro_isqrt((unsigned)(r * r - dy * dy));
}
static int chord(int y, int h) { return chord_in(TEXT_R, y, h); }

// text as face f draws it into out (HT_TEXT_BYTES), cut at a character and ended with … when it is wider than width px
// or longer than a run holds. ht_pro_text's own cut ends with "...": the Eye's faces carry … (gen_fonts.py --eye).
static void fit(char *out, const ht_pro_font_t *f, const char *text, int width)
{
    char src[3 * HT_TEXT_BYTES];   // display text can be longer than its source: a code point no face draws is [U+XXXX]
    bool whole = ht_display_text_ex(src, sizeof src, text, f);
    size_t n = strlen(src);
    if (whole && n < HT_TEXT_BYTES && ht_pro_width(f, src) <= width) {
        memcpy(out, src, n + 1);
        return;
    }
    while (n > 0) {
        do n--; while (n > 0 && ((unsigned char)src[n] & 0xc0) == 0x80);   // back a whole character
        size_t k = n;
        while (k > 0 && src[k - 1] == ' ') k--;   // "Builder…", never "Builder …"
        if (k + sizeof ELLIPSIS > HT_TEXT_BYTES) continue;
        memcpy(out, src, k);
        memcpy(out + k, ELLIPSIS, sizeof ELLIPSIS);
        if (ht_pro_width(f, out) <= width) return;
    }
    out[0] = 0;
}

// One line centred on the glass at y, no wider than cap and the glass there.
static void line(ht_scene_t *s, int y, const ht_pro_font_t *f, uint16_t ink, int cap, const char *text)
{
    char cut[HT_TEXT_BYTES];
    int width = chord(y, f->height);
    fit(cut, f, text, width < cap ? width : cap);
    if (cut[0]) ht_pro_text(s, MID - ht_pro_width(f, cut) / 2, y, HT_WIDTH, f, ink, cut);
}

// The ring: red while capturing, the Verdict's colour after a show.
static void ring(ht_scene_t *s, uint16_t ink) { pod_arc(s, MID * 16, MID * 16, RING_R16, RING_W16, 90, 180, ink); }

static void art(ht_scene_t *s, int y, const ht_pro_bitmap_t *b) { ht_pro_image(s, MID - b->width / 2, y, b); }

static void frame(ht_scene_t *s, const eye_view_t *v)
{
    if (!v->frame) return;
    const ht_pro_bitmap_t b = {v->frame, NULL, EYE_FRAME_W, EYE_FRAME_H, v->frame_rev, NULL};
    ht_pro_image(s, FRAME_X, FRAME_Y, &b);
}

// The shutter's frame. ht_pro_image_faded rounds each pixel to its nearest RGB565 level, and a frame faded to a sixth
// of its contrast keeps five levels of red and blue: a ramp turns to bands 60 px wide, green and magenta by turns, as
// G steps between R and B. So the fade is done here and dithered: one buffer in PSRAM (150 KB), rewritten by each
// shutter build and read when that scene is drawn, which is before the next build.
static EXT_RAM_BSS_ATTR uint16_t s_flashed[EYE_FRAME_W * EYE_FRAME_H];

// The frame at 255 - flash of 255 over the flash's colour `glass`, as ht_pro_image_faded draws it, but each channel's
// exact level in sixteenths then takes the level under it or over it by a 4 x 4 Bayer threshold (as the Pro's
// pod_grad_aa_dither), so each 4 x 4 block keeps the exact tone.
static void flashed_frame(ht_scene_t *s, const eye_view_t *v, unsigned flash, uint16_t glass)
{
    static const uint8_t bayer[16] = {0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5};
    uint16_t qr[32], qg[64], qb[32];   // a source level's faded level, in sixteenths
    for (unsigned l = 0; l < 64; l++) {
        if (l < 32) {
            qr[l] = (uint16_t)(((l * (255 - flash) + (glass >> 11) * flash) * 16 + 127) / 255);
            qb[l] = (uint16_t)(((l * (255 - flash) + (glass & 31) * flash) * 16 + 127) / 255);
        }
        qg[l] = (uint16_t)(((l * (255 - flash) + ((glass >> 5) & 63) * flash) * 16 + 127) / 255);
    }
    for (int y = 0; y < EYE_FRAME_H; y++) {
        const uint8_t *row = bayer + (y & 3) * 4;
        const uint16_t *in = v->frame + y * EYE_FRAME_W;
        uint16_t *out = s_flashed + y * EYE_FRAME_W;
        for (int x = 0; x < EYE_FRAME_W; x++) {
            unsigned p = in[x], t = row[x & 3];
            unsigned r = qr[p >> 11], g = qg[(p >> 5) & 63], b = qb[p & 31];
            out[x] = (uint16_t)(((r >> 4) + ((r & 15) > t)) << 11 | ((g >> 4) + ((g & 15) > t)) << 5 |
                                ((b >> 4) + ((b & 15) > t)));
        }
    }
    // The same buffer each tick: the revision tells damage its pixels changed, one per frame and flash.
    const ht_pro_bitmap_t b = {s_flashed, NULL, EYE_FRAME_W, EYE_FRAME_H, v->frame_rev << 8 | flash, NULL};
    ht_pro_image(s, FRAME_X, FRAME_Y, &b);
}

// "<agent> · <lab> is looking", or with no lab "<agent> is looking". When the line is too long for the glass, each
// name keeps half the room (or what the other leaves), so it still names both and says what is going on.
static void asker(ht_scene_t *s, const eye_view_t *v, const char *doing, uint16_t ink)
{
    const ht_pro_font_t *f = &ey_14;
    const char *sep = v->lab[0] ? " \xc2\xb7 " : "";
    char text[2 * HT_TEXT_BYTES + 32];
    int width = chord(ASKER_Y, f->height);
    snprintf(text, sizeof text, "%s%s%s%s", v->agent, sep, v->lab, doing);
    if (ht_pro_width(f, text) > width) {
        char agent[HT_TEXT_BYTES], lab[HT_TEXT_BYTES];
        int room = width - ht_pro_width(f, doing) - ht_pro_width(f, sep);
        int wa = ht_pro_width(f, v->agent), wl = ht_pro_width(f, v->lab);
        if (wa <= room / 2) wl = room - wa;
        else if (wl <= room / 2) wa = room - wl;
        else wa = room / 2, wl = room - wa;
        fit(agent, f, v->agent, wa);
        fit(lab, f, v->lab, wl);
        snprintf(text, sizeof text, "%s%s%s%s", agent, sep, lab, doing);
    }
    line(s, ASKER_Y, f, ink, HT_WIDTH, text);
    if (v->engine[0]) line(s, ENGINE_Y, f, ht_rgb(0x8e8e93), HT_WIDTH, v->engine);
}

// The mockup's quiet pill: "<agent> next", the first agent waiting.
static void pill(ht_scene_t *s, const char *agent, uint16_t ink)
{
    if (!agent[0]) return;
    const ht_pro_font_t *f = &ey_14;
    char name[HT_TEXT_BYTES], text[HT_TEXT_BYTES + 8];
    fit(name, f, agent, chord(PILL_Y, PILL_H) - 2 * PILL_PAD - ht_pro_width(f, " next"));
    snprintf(text, sizeof text, "%s next", name);
    int w = ht_pro_width(f, text) + 2 * PILL_PAD, x = MID - w / 2;
    ht_pro_rect_aa(s, x, PILL_Y, w, PILL_H, PILL_H / 2, ht_pro_over(ht_rgb(0x1c1c1e), 0, 217));   // .85 over black
    ht_pro_text(s, x + PILL_PAD, PILL_Y + (PILL_H - f->height) / 2, w, f, ink, text);
}

// Aim's framing guide: the corner brackets of the mockup's #guide (M96 126 v-30 h30 and its mirrors), 5 px.
static void guide(ht_scene_t *s, uint16_t ink)
{
    enum { A = 96, B = 316, ARM = 30, W = 5, O = W / 2 };
    static const int8_t corner[4][2] = {{0, 0}, {1, 0}, {0, 1}, {1, 1}};
    for (int i = 0; i < 4; i++) {
        int x = corner[i][0] ? B - ARM : A, y = corner[i][1] ? B - ARM : A;
        int vx = corner[i][0] ? B : A, hy = corner[i][1] ? B : A;
        ht_pro_rect_aa(s, x - O, hy - O, ARM + W, W, O, ink);    // the arm along x
        ht_pro_rect_aa(s, vx - O, y - O, W, ARM + W, O, ink);    // the arm along y
    }
}

// The mockup's press hint: its i-press mark (a ring around a dot, 14 px) and the word beside it.
static void press_hint(ht_scene_t *s, const char *word, uint16_t ink)
{
    const ht_pro_font_t *f = &ey_14;
    enum { ICON = 14, GAP = 6 };
    int x = MID - (ICON + GAP + ht_pro_width(f, word)) / 2, cy = HINT_Y + f->height / 2;
    pod_arc(s, (x + ICON / 2) * 16, cy * 16, 84, 19, 90, 180, ink);   // r 9 and stroke 2 of 24, at 14 px
    ht_pro_rect_aa(s, x + ICON / 2 - 2, cy - 2, 4, 4, 2, ink);
    ht_pro_text(s, x + ICON + GAP, HINT_Y, HT_WIDTH, f, ink, word);
}

// The longest start of shown no wider than width, broken after a word when one fits, into first; the rest after it.
static const char *split(const char *shown, const ht_pro_font_t *f, int width, char first[HT_TEXT_BYTES])
{
    size_t end = 0, space = 0;
    for (size_t k = 1; shown[k - 1]; k++) {   // by whole characters
        if (((unsigned char)shown[k] & 0xc0) == 0x80) continue;
        if (k >= HT_TEXT_BYTES) break;
        memcpy(first, shown, k);
        first[k] = 0;
        if (ht_pro_width(f, first) > width) break;
        end = k;
        if (shown[k] == ' ') space = k;
    }
    if (space) end = space;
    memcpy(first, shown, end);
    first[end] = 0;
    while (shown[end] == ' ') end++;
    return shown + end;
}

// shown in two lines of at most width px: broken at the word that makes the longer line shortest, so neither line is
// left with a word alone; with no word break that fits, the longest start that fits and the rest, for the caller to
// cut. Whether both lines fit.
static bool two_lines(const char *shown, const ht_pro_font_t *f, int width, char first[HT_TEXT_BYTES],
                      const char **rest)
{
    size_t at = 0;
    int best = width + 1;
    for (size_t k = 1; shown[k] && k < HT_TEXT_BYTES; k++) {
        if (shown[k] != ' ' || shown[k - 1] == ' ') continue;
        memcpy(first, shown, k);
        first[k] = 0;
        const char *r = shown + k;
        while (*r == ' ') r++;
        int w = imax(ht_pro_width(f, first), ht_pro_width(f, r));
        if (w < best) best = w, at = k;
    }
    if (!at) {
        *rest = split(shown, f, width, first);
        return ht_pro_width(f, *rest) <= width;
    }
    memcpy(first, shown, at);
    first[at] = 0;
    for (*rest = shown + at; **rest == ' ';) (*rest)++;
    return true;
}

// The Verdict's text, centred on the glass, in the largest Eye face that holds it in at most two lines 16 px inside
// the ring: a short "✓ Pass" reads from across the bench, a long text still fits. One face for the whole text, as a
// show is one text. Sixty wide letters fit no face: ey_14 then cuts what a third line would hold with … on the second.
static void verdict_text(ht_scene_t *s, const char *text, uint16_t ink)
{
    static const ht_pro_font_t *const faces[] = {&ey_30, &ey_24, &ey_17, &ey_14};
    char shown[EYE_TEXT_BYTES + 8], first[HT_TEXT_BYTES];
    const ht_pro_font_t *f = NULL;
    const char *rest = "";
    int width = 0;
    for (size_t i = 0; i < sizeof faces / sizeof faces[0]; i++) {
        f = faces[i];
        int h = f->height, one = chord_in(VERDICT_R, MID - h / 2, h);
        ht_display_text_ex(shown, sizeof shown, text, f);
        if (ht_pro_width(f, shown) <= one) {
            line(s, MID - h / 2, f, ink, one, shown);
            return;
        }
        width = chord_in(VERDICT_R, MID - h, h);   // both lines' rows reach h from the centre
        if (two_lines(shown, f, width, first, &rest)) break;
    }
    line(s, MID - f->height, f, ink, width, first);
    line(s, MID, f, ink, width, rest);
}

void eye_screens_build(ht_scene_t *s, const eye_view_t *v, uint32_t now_ms)
{
    const uint16_t ink = ht_rgb(0xf5f5f7), muted = ht_rgb(0x8e8e93), mid = ht_rgb(0xc7c7cc), red = ht_rgb(0xff453a);
    const ht_pro_font_t *big = &ey_30, *second = &ey_17, *small = &ey_14;
    char text[HT_TEXT_BYTES + 16];
    ht_scene_clear(s, 0);
    switch (v->screen) {
    case EYE_SCR_READY:
        art(s, FACE_Y, &eye_face);
        line(s, BIG_Y, big, ink, BIG_W, "Ready");
        pill(s, v->next, ink);
        break;
    case EYE_SCR_AIM:
        frame(s, v);
        guide(s, ink);
        line(s, KICK_Y, small, muted, HT_WIDTH, "Aim at the device");
        line(s, BELOW_FRAME_Y, small, muted, HT_WIDTH, "Fit it inside the guide \xc2\xb7 about 30 cm");
        press_hint(s, "Done", muted);
        break;
    case EYE_SCR_AIMED:
        art(s, FACE_Y, &eye_face_happy);
        line(s, BIG_Y, big, ink, BIG_W, "Aimed");
        line(s, SECOND_Y, second, mid, MID_W, "Ready to look");
        break;
    case EYE_SCR_LOOKING: {
        // The shutter: the glass washed toward white, the frame faded into it by as much, so one flash covers both.
        // It starts at the frame's top edge: the header above stays on black, so the asker, lab and engine read at
        // full contrast for the whole capture (the PM's term), the flash included.
        uint32_t since = now_ms - v->shot_ms;
        unsigned flash = v->frame && since < SHUTTER_MS ? SHUTTER_PEAK * (SHUTTER_MS - since) / SHUTTER_MS : 0;
        if (flash) {
            uint16_t glass = ht_pro_over(ht_rgb(0xffffff), 0, flash);
            ht_pro_rect(s, 0, FRAME_Y, HT_WIDTH, HT_HEIGHT - FRAME_Y, 0, glass);
            flashed_frame(s, v, flash, glass);
        } else {
            frame(s, v);
        }
        asker(s, v, " is looking", ink);
        pill(s, v->next, ink);
        break;
    }
    case EYE_SCR_SENT: {
        // The mockup's accent edge around the photo as the agent got it.
        if (v->frame) ht_pro_rect(s, FRAME_X - 2, FRAME_Y - 2, EYE_FRAME_W + 4, EYE_FRAME_H + 4, 0, ht_rgb(0x7d9bff));
        frame(s, v);
        char name[HT_TEXT_BYTES];   // the name is cut alone, so "Sent to" always shows
        fit(name, &ey_24, v->agent, chord(SENT_Y, ey_24.height) - ht_pro_width(&ey_24, "Sent to "));
        snprintf(text, sizeof text, "Sent to %s", name);
        line(s, SENT_Y, &ey_24, ink, HT_WIDTH, text);
        line(s, SENT_SMALL_Y, small, muted, HT_WIDTH, "Whole frame");
        break;
    }
    case EYE_SCR_LISTENING: {
        asker(s, v, " is listening", ink);
        int x = MID - (EYE_WAVE_BARS * BAR_W + (EYE_WAVE_BARS - 1) * BAR_GAP) / 2;
        for (int i = 0; i < EYE_WAVE_BARS; i++, x += BAR_W + BAR_GAP) {
            int h = BAR_MIN + v->level[i] * (WAVE_H - BAR_MIN) / 255;
            ht_pro_rect_aa(s, x, WAVE_TOP + (WAVE_H - h) / 2, BAR_W, h, BAR_W / 2, ht_rgb(0x7d9bff));
        }
        snprintf(text, sizeof text, "%u s", (unsigned)v->secs_left);
        line(s, COUNT_Y, big, ink, BIG_W, text);
        break;
    }
    case EYE_SCR_VERDICT: {
        uint16_t tone = v->ring == EYE_RING_PASS ? ht_rgb(0x34c759) : v->ring == EYE_RING_FAIL ? ht_rgb(0xffb340) : ink;
        ring(s, tone);
        line(s, KICK_Y, small, muted, HT_WIDTH, v->agent);
        verdict_text(s, v->text, tone);
        break;
    }
    case EYE_SCR_DARK:
        art(s, SUN_Y, &eye_icon_sun);   // an error like Lens covered and Unplugged: their heading and second line
        line(s, BIG_Y, big, ink, BIG_W, "Too dark");
        line(s, SECOND_Y, second, mid, MID_W, "Turn on the bench light");
        break;
    case EYE_SCR_COVERED:
        art(s, FACE_Y, &eye_face_sleep);
        line(s, BIG_Y, big, ink, BIG_W, "Lens covered");
        line(s, SECOND_Y, second, mid, MID_W, "Uncover the lens");
        break;
    case EYE_SCR_UNPLUGGED:
        art(s, FACE_Y, &eye_face_sleep);
        line(s, BIG_Y, big, ink, BIG_W, "Unplugged");
        line(s, SECOND_Y, second, mid, MID_W, "Plug into your Mac");
        break;
    case EYE_SCR_OFF:
        art(s, OFF_ICON_Y, &eye_icon_eyeoff);
        line(s, ICON_BIG_Y, big, ink, BIG_W, "Eye off");
        line(s, OFF_SECOND_Y, second, mid, MID_W, "Agents are told it's off");
        line(s, HINT_Y, small, muted, HT_WIDTH, "Hold to turn on");
        break;
    }
    // The PM's first term: the red dot (with the mockup's faint halo) and ring over everything while capturing.
    if (eye_view_signal(v)) {
        ring(s, red);
        ht_pro_rect_aa(s, MID - 15 / 2, 19, 15, 15, 7, ht_pro_over(red, 0, 56));   // .22 over black
        ht_pro_rect_aa(s, MID - 9 / 2, 22, 9, 9, 4, red);
    }
}
