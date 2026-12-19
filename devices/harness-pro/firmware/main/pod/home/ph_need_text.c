// The Needs you card's letter: a card's text laid out once into lines, then drawn on the paper letter, scrolled pixel by
// pixel in its text window, with a fade at each edge that has more beyond it (mockup v3, frame 1).
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
// A window is 8 (7) lines and 4 px (a menu's, 2 lines). A line is drawn once SHOW px of it are in the window, so at most 9
// (8) are, and the 1..3 px of one left out lie under the fade's solid edge (a fade is on whenever a line is cut). A drawn
// line's 50 px run then reaches at most 44 px past the window, 16 past the letter: BEYOND covers it.
enum { X = 40, W = 640, RAD = 34, PAD_Y = 28, TEXT_X = 74, TEXT_W = 572, FADE = 28, PITCH = HT_NEEDS_PITCH, SHOW = 4,
       BEYOND = PITCH - PAD_Y };
static const ht_pro_font_t *const FONT = &ph_rg_36;

// A newline, return or tab reads as a space: ht_pro_text stops at a newline.
static bool is_sp(char c) { return c == ' ' || c == '\n' || c == '\r' || c == '\t'; }
static bool cont(char c) { return ((unsigned char)c & 0xc0) == 0x80; }
static void flatten(char *s) { for (; *s; s++) if (is_sp(*s)) *s = ' '; }

static int width(const char *t, size_t len)
{
    char buf[HT_TEXT_BYTES];
    memcpy(buf, t, len);
    buf[len] = 0;
    flatten(buf);
    return ht_pro_width(FONT, buf);
}

int ph_need_layout(const char *t, ht_need_line_t *out, int max) { return ph_wrap(t, TEXT_W, out, max); }

int ph_wrap(const char *t, int text_w, ht_need_line_t *out, int max)
{
    int n = 0;
    size_t pos = 0;
    while (n < max) {
        while (is_sp(t[pos])) pos++;
        if (!t[pos]) break;
        size_t fit = pos, q = pos;
        for (;;) {   // grow the line a word at a time
            while (t[q] && !is_sp(t[q])) q++;
            if (q - pos >= HT_TEXT_BYTES || width(t + pos, q - pos) > text_w) break;
            fit = q;
            while (is_sp(t[q])) q++;
            if (!t[q]) break;
        }
        if (fit == pos) {   // one word wider than the line, or past a run's bytes: break it by width, a whole letter at a time
            for (size_t e = pos; t[e];) {
                size_t next = e + 1;
                while (t[next] && cont(t[next])) next++;
                if (next - pos >= HT_TEXT_BYTES || (e > pos && width(t + pos, next - pos) > text_w)) break;
                fit = e = next;
            }
        }
        if (fit == pos) {   // a run of stray continuation bytes longer than a run: skip it, never emit an empty line
            do pos++; while (t[pos] && cont(t[pos]));
            continue;
        }
        out[n++] = (ht_need_line_t){ (uint16_t)pos, (uint8_t)(fit - pos) };
        pos = fit;
    }
    return n;
}

int ph_need_letter(ht_scene_t *s, int top, int window, const char *text, const ht_need_line_t *lines, int n, int scroll,
                   bool offline)
{
    const uint16_t paper = C(offline ? PH_LETTER_OFF : PH_LETTER), ink = C(offline ? PH_LETTER_OFF_INK : PH_LETTER_INK);
    const int wh = n * PITCH < window ? n * PITCH : window, wtop = top + PAD_Y, wbot = wtop + wh;
    const int end = ht_needs_scroll_end(n, window);
    if (scroll > end) scroll = end;
    if (scroll < 0) scroll = 0;

    ht_pro_rect_aa(s, X, top, W, wh + 2 * PAD_Y, RAD, paper);
    const int lead = (PITCH - FONT->height) / 2;
    for (int i = scroll / PITCH; i < n; i++) {
        const int y = wtop + i * PITCH - scroll;
        if (y + PITCH - wtop < SHOW) continue;
        if (wbot - y < SHOW) break;
        char row[HT_TEXT_BYTES];
        memcpy(row, text + lines[i].at, lines[i].len);
        row[lines[i].len] = 0;
        flatten(row);
        ht_pro_text(s, TEXT_X, y + lead, TEXT_W, FONT, ink, row);
    }
    // The scene has no clip: what of a line falls past the window is painted over, inside the corners' straight part.
    ht_pro_rect(s, TEXT_X, top - BEYOND, TEXT_W, BEYOND, 0, s->background);
    ht_pro_rect(s, TEXT_X, top, TEXT_W, PAD_Y, 0, paper);
    ht_pro_rect(s, TEXT_X, wbot, TEXT_W, PAD_Y, 0, paper);
    ht_pro_rect(s, TEXT_X, wbot + PAD_Y, TEXT_W, BEYOND, 0, s->background);
    if (scroll > 1) pod_fade(s, TEXT_X, wtop, TEXT_W, FADE, true, paper);
    if (end - scroll > 1) pod_fade(s, TEXT_X, wbot - FADE, TEXT_W, FADE, false, paper);
    return wh + 2 * PAD_Y;
}
