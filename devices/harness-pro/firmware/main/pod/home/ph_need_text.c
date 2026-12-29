// The words of a closer look, laid out in lines, and one line cut to its width.
#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pro_canvas.h"
enum { TEXT_W = 572 };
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

int ph_need_layout(const char *t, ht_need_line_t *out, int max)
{
    int n = 0;
    size_t pos = 0;
    while (n < max) {
        while (is_sp(t[pos])) pos++;
        if (!t[pos]) break;
        size_t fit = pos, q = pos;
        for (;;) {   // grow the line a word at a time
            while (t[q] && !is_sp(t[q])) q++;
            if (q - pos >= HT_TEXT_BYTES || width(t + pos, q - pos) > TEXT_W) break;
            fit = q;
            while (is_sp(t[q])) q++;
            if (!t[q]) break;
        }
        if (fit == pos) {   // one word wider than the line, or past a run's bytes: break it by width, a whole letter at a time
            for (size_t e = pos; t[e];) {
                size_t next = e + 1;
                while (t[next] && cont(t[next])) next++;
                if (next - pos >= HT_TEXT_BYTES || (e > pos && width(t + pos, next - pos) > TEXT_W)) break;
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

void ph_fit(char *out, size_t cap, const char *t, const ht_pro_font_t *f, int w)
{
    snprintf(out, cap, "%s", t);
    for (char *c = out; *c; c++) if (*c == '\n' || *c == '\r' || *c == '\t') *c = ' ';
    size_t len = strlen(out);
    while (len > 0 && ht_pro_width(f, out) > w) {
        do len--; while (len > 0 && ((unsigned char)out[len] & 0xC0) == 0x80);
        while (len > 0 && out[len - 1] == ' ') len--;
        snprintf(out + len, cap - len, "\xe2\x80\xa6");
    }
}
