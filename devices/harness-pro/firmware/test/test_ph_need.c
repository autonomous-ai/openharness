// The words of a closer look, laid out in lines (home/ph_need_text.c): every line fits its width, breaks at a space where
// there is one, and no letter is lost or cut in half.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/needs.h"
#include "pod/pod_draw.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)
enum { TEXT_W = 572 };

static ht_need_line_t L[200];
static char joined[4096];

static int width_of(const char *text, ht_need_line_t l)
{
    char b[HT_TEXT_BYTES + 8];
    memcpy(b, text + l.at, l.len);
    b[l.len] = 0;
    return ht_pro_width(&ph_rg_36, b);
}
// Field by field: ht_need_line_t has padding, whose bytes a compiler need not copy or keep.
static bool lines_same(const ht_need_line_t *a, const ht_need_line_t *b, int n)
{
    for (int i = 0; i < n; i++)
        if (a[i].at != b[i].at || a[i].len != b[i].len) return false;
    return true;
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

// Letters of three bytes, no space; and letters so narrow that the 127 B of a run end the line before its width does.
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
    CHECK(lines_same(L, all, 48));
    CHECK(L[48].at == 0xffff && L[48].len == 0xff);   // nothing written past max
}

int main(void)
{
    layout_fits();
    layout_marks();
    layout_long_word();
    layout_max();
    printf("test_ph_need: %d checks passed\n", checks);
    return 0;
}
