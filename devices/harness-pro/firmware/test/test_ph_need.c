// The Needs you card's letter: its text laid out in lines (ph_need_layout) and the letter drawn, scrolled and faded (ph_need_letter).
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/needs.h"
#include "pod/pod_draw.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)
enum { K_TEXT = 1, K_RECT = 2, K_RECT_AA = 4, TEXT_X = 74, TEXT_W = 572, PAD = 28 };

static ht_need_line_t L[200];
static char joined[4096];

static int width_of(const char *text, ht_need_line_t l)
{
    char b[HT_TEXT_BYTES + 8];
    memcpy(b, text + l.at, l.len);
    b[l.len] = 0;
    return ht_pro_width(&ph_rg_36, b);
}
static bool lead_byte(char c) { return ((unsigned char)c & 0xc0) != 0x80; }
// The lines put back together, with `sep` between them.
static const char *join(const char *text, int n, const char *sep)
{
    size_t pos = 0;
    for (int i = 0; i < n; i++) {
        if (i) { memcpy(joined + pos, sep, strlen(sep)); pos += strlen(sep); }
        memcpy(joined + pos, text + L[i].at, L[i].len); pos += L[i].len;
    }
    joined[pos] = 0;
    return joined;
}

static void layout_fits(void)
{
    const char *t = "Before I migrate the billing tables I need to know whether the old invoices should keep their original "
                    "currency or move to the new one with the rest. The migration touches every row written since March and "
                    "it cannot be undone without the nightly backup, so I would rather ask first than guess and redo it all.";
    const int n = ph_need_layout(t, L, 48);
    CHECK(n >= 4 && n < 48);
    for (int i = 0; i < n; i++) {
        CHECK(L[i].len > 0 && L[i].len <= 127);
        CHECK(width_of(t, L[i]) <= TEXT_W);
        CHECK(t[L[i].at] != ' ');                                     // no leading space
        CHECK(t[L[i].at + L[i].len] == ' ' || !t[L[i].at + L[i].len]);   // breaks at a space
        if (i + 1 < n) {   // greedy: the next line's first word would not have fit
            ht_need_line_t more = { L[i].at, (uint8_t)0 };
            size_t end = L[i + 1].at;
            while (t[end] && t[end] != ' ') end++;
            if (end - L[i].at <= 127) { more.len = (uint8_t)(end - L[i].at); CHECK(width_of(t, more) > TEXT_W); }
        }
    }
    CHECK(!strcmp(join(t, n, " "), t));
}

// Review Focus 3: letters of three bytes, no space; and letters so narrow that the 127 B of a run end the line before its width does.
static void layout_marks(void)
{
    static char t[1024];
    t[0] = 0;
    for (int i = 0; i < 200; i++) strcat(t, "\xe1\xba\xbf");   // ế
    int n = ph_need_layout(t, L, 48);
    CHECK(n >= 2);
    for (int i = 0; i < n; i++) {
        CHECK(L[i].len > 0 && L[i].len <= 127 && L[i].len % 3 == 0);
        CHECK(lead_byte(t[L[i].at]) && lead_byte(t[L[i].at + L[i].len]));   // starts and ends on a whole letter
        CHECK(width_of(t, L[i]) <= TEXT_W);
    }
    CHECK(!strcmp(join(t, n, ""), t));

    t[0] = 0;
    for (int i = 0; i < 300; i++) strcat(t, "\xe2\x80\x99");   // ’, drawn as a narrow '
    n = ph_need_layout(t, L, 48);
    CHECK(n >= 8);
    for (int i = 0; i < n; i++) {
        CHECK(L[i].len > 0 && L[i].len <= 127 && L[i].len % 3 == 0);
        CHECK(width_of(t, L[i]) <= TEXT_W);
    }
    CHECK(L[0].len == 126);   // the bytes bind, not the width
    CHECK(!strcmp(join(t, n, ""), t));
}

static void layout_long_word(void)
{
    static char t[512];
    snprintf(t, sizeof t, "https://harness.example/");
    while (strlen(t) < 300) strcat(t, "abcdefghij");
    t[300] = 0;
    const int n = ph_need_layout(t, L, 48);
    CHECK(n >= 3);
    for (int i = 0; i < n; i++) {
        CHECK(L[i].len > 0 && L[i].len <= 127);
        CHECK(width_of(t, L[i]) <= TEXT_W);
        if (i + 1 < n) { ht_need_line_t more = { L[i].at, (uint8_t)(L[i].len + 1) }; CHECK(width_of(t, more) > TEXT_W); }   // by width
    }
    CHECK(!strcmp(join(t, n, ""), t));
}

static void layout_max(void)
{
    static char t[4096];
    t[0] = 0;
    while (strlen(t) < 3900) strcat(t, "words that keep coming ");
    CHECK(ph_need_layout(t, L, 200) >= 60);
    ht_need_line_t all[48];
    memcpy(all, L, sizeof all);
    memset(L, 0xff, sizeof L);
    CHECK(ph_need_layout(t, L, 48) == 48);
    CHECK(!memcmp(L, all, sizeof all));
    CHECK(L[48].at == 0xffff && L[48].len == 0xff);   // nothing written past max
}

// ---- the letter ----
static ht_scene_t S;
static char lines_text[20 * 8 + 1];
static ht_need_line_t LL[20];
static const unsigned GROUND = PH_ROOM_BG;

static void letter(int top, int window, int n, int scroll, bool offline)
{
    memset(&S, 0, sizeof S);
    ht_scene_clear(&S, ht_rgb(GROUND));
    ph_need_letter(&S, top, window, lines_text, LL, n, scroll, offline);
}
static int count_kind(int kind)
{
    int k = 0;
    for (int i = 0; i < S.count; i++) k += S.runs[i].pro_kind == kind;
    return k;
}
static const ht_run_t *fade(bool solid_top)
{
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == POD_FADE && (bool)S.runs[i].text[0] == solid_top) return &S.runs[i];
    return NULL;
}
static const ht_run_t *first_text(void)
{
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT) return &S.runs[i];
    return NULL;
}
static const ht_run_t *paper(void)
{
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_RECT_AA && S.runs[i].x == 40 && S.runs[i].w == 640) return &S.runs[i];
    return NULL;
}
static uint16_t strip[TEXT_W * 80];
// Rows y0..y0+h of the text's columns, rastered over the ground.
static void raster(int y0, int h)
{
    for (int i = 0; i < TEXT_W * h; i++) strip[i] = ht_rgb(GROUND);
    const ht_rect_t clip = { TEXT_X, (int16_t)y0, TEXT_W, (int16_t)h };
    for (int i = 0; i < S.count; i++) ht_pro_raster(&S.runs[i], clip, strip);
}
static bool rows_are(int y0, int h, unsigned rgb)
{
    raster(y0, h);
    for (int i = 0; i < TEXT_W * h; i++) if (strip[i] != ht_rgb(rgb)) return false;
    return true;
}

static void letter_fades(void)
{
    const int lead = (HT_NEEDS_PITCH - ph_rg_36.height) / 2;
    // 20 lines at y 100, window 372: the letter 428 px, the end at 20 * 46 - 372.
    const int end = 20 * HT_NEEDS_PITCH - HT_NEEDS_WINDOW, wtop = 100 + PAD, wbot = wtop + HT_NEEDS_WINDOW;
    letter(100, HT_NEEDS_WINDOW, 20, 0, false);
    CHECK(paper() && paper()->y == 100 && paper()->pro_height == HT_NEEDS_WINDOW + 56 && paper()->radius == 34);
    CHECK(fade(false) && !fade(true) && count_kind(POD_FADE) == 1);
    const ht_run_t *b = fade(false);
    CHECK(b->x == TEXT_X && b->w == TEXT_W && b->y == wbot - 28 && b->pro_height == 28);
    CHECK(first_text()->x == TEXT_X && first_text()->y == wtop + lead && !strcmp(first_text()->text, "Line 00"));

    letter(100, HT_NEEDS_WINDOW, 20, end, false);
    CHECK(fade(true) && !fade(false) && count_kind(POD_FADE) == 1);
    const ht_run_t *t = fade(true);
    CHECK(t->x == TEXT_X && t->w == TEXT_W && t->y == wtop && t->pro_height == 28);
    letter(100, HT_NEEDS_WINDOW, 20, end + 500, false);   // clamped to the end: line 11 (506..552) is the first that meets 548
    CHECK(fade(true) && !fade(false) && !strcmp(first_text()->text, "Line 11"));
    letter(100, HT_NEEDS_WINDOW, 20, -40, false);         // clamped to 0
    CHECK(!fade(true) && fade(false) && !strcmp(first_text()->text, "Line 00"));

    letter(100, HT_NEEDS_WINDOW, 20, end / 2, false);
    CHECK(fade(true) && fade(false) && count_kind(POD_FADE) == 2);
    letter(100, HT_NEEDS_WINDOW, 20, 1, false);           // 1 px scrolled is not yet scrolled
    CHECK(!fade(true) && fade(false));
    letter(100, HT_NEEDS_WINDOW, 20, end - 1, false);     // 1 px left is nothing left
    CHECK(fade(true) && !fade(false));

    // lines part way out of the window, past the letter's edges: drawn where the scroll puts them once 4 px of them are in
    // the window, and nothing of them shows past it
    letter(100, HT_NEEDS_WINDOW, 20, 2 * HT_NEEDS_PITCH + 42, false);   // line 2 from y 86, 4 px in
    CHECK(!strcmp(first_text()->text, "Line 02") && first_text()->y == wtop - 42 + lead);
    CHECK(rows_are(100, PAD, PH_LETTER));              // the top padding band
    CHECK(rows_are(100 - 20, 20, GROUND));             // above the letter
    letter(100, HT_NEEDS_WINDOW, 20, 2 * HT_NEEDS_PITCH + 1, false);    // line 10 to y 541, 5 px in
    CHECK(!strcmp(S.runs[S.count - 1 - 4 - 2].text, "Line 10"));   // the last line, before the four covers and the two fades
    CHECK(rows_are(wbot, PAD, PH_LETTER));             // the bottom padding band
    CHECK(rows_are(wbot + PAD, 20, GROUND));           // below the letter
    // 1..3 px in at both ends: neither drawn (they lie under the fades' solid edges), 8 lines
    letter(100, HT_NEEDS_WINDOW, 20, 2 * HT_NEEDS_PITCH + 44, false);
    CHECK(!strcmp(first_text()->text, "Line 03") && count_kind(K_TEXT) == 8 && fade(true) && fade(false));

    // under the daemon's line: from y 146, window 326, the letter 382 px
    letter(146, HT_NEEDS_WINDOW_LINE, 20, 0, false);
    CHECK(paper()->y == 146 && paper()->pro_height == HT_NEEDS_WINDOW_LINE + 56);
    CHECK(fade(false)->y == 146 + PAD + HT_NEEDS_WINDOW_LINE - 28);
    letter(146, HT_NEEDS_WINDOW_LINE, 20, 9999, false);
    CHECK(!strcmp(first_text()->text, "Line 12") && fade(true)->y == 146 + PAD);   // the end at 20 * 46 - 326 = 594: line 12 at 552 is the first that meets

    // 5 lines: a short letter, no fades, nothing scrolls
    letter(100, HT_NEEDS_WINDOW, 5, 0, false);
    CHECK(!fade(true) && !fade(false) && paper()->pro_height == 5 * 46 + 56 && count_kind(K_TEXT) == 5);
    letter(100, HT_NEEDS_WINDOW, 5, 80, false);
    CHECK(!fade(true) && !fade(false) && !strcmp(first_text()->text, "Line 00") && first_text()->y == wtop + lead);
}

static void letter_offline(void)
{
    for (int off = 0; off < 2; off++) {
        letter(100, HT_NEEDS_WINDOW, 20, 200, off);
        const unsigned paper_rgb = off ? 0xD9D3C9 : PH_LETTER, ink = off ? 0x6D665C : PH_LETTER_INK;
        CHECK(paper()->fg == ht_rgb(paper_rgb));
        int texts = 0;
        for (int i = 0; i < S.count; i++) {
            const ht_run_t *r = &S.runs[i];
            if (r->pro_kind == K_TEXT) { CHECK(r->fg == ht_rgb(ink)); texts++; }
            if (r->pro_kind == POD_FADE) CHECK(r->fg == ht_rgb(paper_rgb));
        }
        CHECK(texts > 0 && fade(true) && fade(false));
        CHECK(rows_are(100, PAD, paper_rgb));
    }
}

static void letter_runs(void)
{
    const int end = 20 * HT_NEEDS_PITCH - HT_NEEDS_WINDOW;
    for (int scroll = 0; scroll <= end; scroll++) {
        letter(100, HT_NEEDS_WINDOW, 20, scroll, false);
        CHECK(count_kind(K_TEXT) <= 9 && count_kind(K_TEXT) >= 8);
    }
    for (int scroll = 0; scroll <= 20 * HT_NEEDS_PITCH - HT_NEEDS_WINDOW_LINE; scroll++) {
        letter(146, HT_NEEDS_WINDOW_LINE, 20, scroll, false);
        CHECK(count_kind(K_TEXT) <= 8 && count_kind(K_TEXT) >= 7);
    }
}

int main(void)
{
    for (int i = 0; i < 20; i++) {   // "Line 00 Line 01 ...", a line each
        char *p = lines_text + i * 8;
        memcpy(p, "Line ", 5);
        p[5] = (char)('0' + i / 10); p[6] = (char)('0' + i % 10); p[7] = ' ';
        LL[i] = (ht_need_line_t){ (uint16_t)(i * 8), 7 };
    }
    layout_fits();
    layout_marks();
    layout_long_word();
    layout_max();
    letter_fades();
    letter_offline();
    letter_runs();
    printf("test_ph_need: %d checks passed\n", checks);
    return 0;
}
