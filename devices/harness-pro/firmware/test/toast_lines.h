// The width tests' reading of test/toast_lines.txt (#5364), shared by the Pro's (test_pro_app.py) and the Max's
// (test_max_view.c): the fixture writes each cut name as a run of one letter before "…", and these remake it of the
// glyph the surface's own font draws widest, so a name of any drawable letters is measured at its worst.
#pragma once
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "pro_canvas.h"

static int toast_utf8_put(char *o, uint32_t cp)
{
    if (cp < 0x80) { o[0] = (char)cp; return 1; }
    if (cp < 0x800) { o[0] = (char)(0xC0 | cp >> 6); o[1] = (char)(0x80 | (cp & 63)); return 2; }
    o[0] = (char)(0xE0 | cp >> 12); o[1] = (char)(0x80 | ((cp >> 6) & 63)); o[2] = (char)(0x80 | (cp & 63));
    return 3;
}

// The glyph `face` draws widest as itself, by 12 in a row (its advance, overhang and all): every printable ASCII and
// Latin-1 character, the Vietnamese letters and the face's extras. A font that gains a wider glyph moves it. *wide: its
// 12 in a row, px.
static void toast_widest_glyph(const ht_pro_font_t *face, char glyph[4], int *wide)
{
    *wide = -1;
    for (uint32_t i = 0; i < 0x2000u + face->extra_count; i++) {
        const uint32_t cp = i < 0x2000u ? i : face->extras[i - 0x2000u];
        if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || cp > 0xffff) continue;
        char one[4] = {0}, shown[32], row[64] = "";
        toast_utf8_put(one, cp);
        (void)ht_display_text_ex(shown, sizeof shown, one, face);
        if (strcmp(shown, one)) continue;   // drawn as a fallback, not as itself
        for (int k = 0; k < 12; k++) strcat(row, one);
        const int w = ht_pro_width(face, row);
        if (w > *wide) { *wide = w; memcpy(glyph, one, sizeof one); }
    }
}

// `line` with its cut name, the run of one character before "…", made of `glyph` instead, as many; a line with no cut
// name as it is.
static void toast_widest_name(const char *line, const char *glyph, char *out, size_t cap)
{
    const char *ell = strstr(line, "\xe2\x80\xa6"), *start = ell;
    if (ell && ell > line) {
        const char *last = ell - 1;   // the name's last character
        while (last > line && ((unsigned char)*last & 0xC0) == 0x80) last--;
        const size_t n = (size_t)(ell - last);
        while ((size_t)(start - line) >= n && !memcmp(start - n, last, n)) start -= n;
    }
    if (!ell || start == ell) { snprintf(out, cap, "%s", line); return; }
    size_t chars = 0;
    for (const char *p = start; p < ell; p++) chars += ((unsigned char)*p & 0xC0) != 0x80;
    size_t used = (size_t)snprintf(out, cap, "%.*s", (int)(start - line), line);
    const size_t unit = strlen(glyph);
    for (size_t k = 0; k < chars && used + unit < cap; k++, used += unit) memcpy(out + used, glyph, unit);
    snprintf(out + used, cap - used, "%s", ell);
}
