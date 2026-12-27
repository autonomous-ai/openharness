// The Needs you card's letter: its text laid out in lines (ph_need_layout) and the letter drawn, scrolled and faded
// (ph_need_letter); and the card page around it (ph_view_need), drawn over whatever the stack holds.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/needs.h"
#include "pod/pod_draw.h"
#include "pro_canvas.h"
#include "touch_edge.h"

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
// Field by field: ht_need_line_t and pod_hit_t have padding, whose bytes a compiler need not copy or keep.
static bool lines_same(const ht_need_line_t *a, const ht_need_line_t *b, int n)
{
    for (int i = 0; i < n; i++)
        if (a[i].at != b[i].at || a[i].len != b[i].len) return false;
    return true;
}
static bool hits_same(const pod_hit_t *a, const pod_hit_t *b, int n)
{
    for (int i = 0; i < n; i++)
        if (a[i].x != b[i].x || a[i].y != b[i].y || a[i].w != b[i].w || a[i].h != b[i].h || a[i].action != b[i].action ||
            a[i].arg != b[i].arg || strcmp(a[i].id, b[i].id)) return false;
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
    CHECK(lines_same(L, all, 48));
    CHECK(L[48].at == 0xffff && L[48].len == 0xff);   // nothing written past max
}

// ---- the letter ----
static ht_scene_t S;
static char lines_text[20 * 8 + 1];
static ht_need_line_t LL[20];
static const unsigned GROUND = PH_AGENT_BG;   // the card page's ground (#4949)

static void letter(int top, int window, int n, int scroll, bool offline)
{
    memset(&S, 0, sizeof S);
    ht_scene_clear(&S, ht_rgb(GROUND));
    ph_need_letter(&S, top, window, lines_text, LL, n, scroll, offline, false);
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
    // 20 lines at y 100, window 372 (#5735: eight lines, the age in the ninth's row): the letter 428 px, the end at
    // 20 * 46 - 372.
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
    CHECK(HT_NEEDS_WINDOW == 8 * HT_NEEDS_PITCH + 4 && HT_NEEDS_WINDOW_LINE == HT_NEEDS_WINDOW - HT_NEEDS_PITCH);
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
    letter(100, HT_NEEDS_WINDOW, 20, 2 * HT_NEEDS_PITCH + 1, false);    // line 10 to y 506, 5 px in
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
        CHECK(count_kind(K_TEXT) <= 9 && count_kind(K_TEXT) >= 8);   // eight lines a window, a ninth part way (#5735)
    }
    for (int scroll = 0; scroll <= 20 * HT_NEEDS_PITCH - HT_NEEDS_WINDOW_LINE; scroll++) {
        letter(146, HT_NEEDS_WINDOW_LINE, 20, scroll, false);
        CHECK(count_kind(K_TEXT) <= 8 && count_kind(K_TEXT) >= 7);
    }
}

// ---- the card page (ph_view_need) ----
enum { K_IMAGE = 3 };
static pod_out_frame_t F;
static pod_model_t M;
static pod_nav_t N;
static ht_need_t R[HT_NEEDS_MAX];

static ht_need_t row_of(const char *id, const char *agent, const char *name, const char *engine, uint8_t act, uint8_t kind,
                        const char *where, const char *text)
{
    ht_need_t r;
    memset(&r, 0, sizeof r);
    snprintf(r.id, sizeof r.id, "%s", id);
    snprintf(r.agent, sizeof r.agent, "%s", agent);
    snprintf(r.name, sizeof r.name, "%s", name);
    snprintf(r.engine, sizeof r.engine, "%s", engine);
    snprintf(r.where, sizeof r.where, "%s", where);
    snprintf(r.text, sizeof r.text, "%s", text);
    r.act = act;
    r.kind = kind;
    return r;
}
// The model holds R[0..count), its page R[index], linked; the nav is Home with the card screen up.
static void rows(int count, int index)
{
    pod_model_needs_on(&M, false, false);   // a fresh list: no send, Again, line or text left from the last check
    pod_model_needs_on(&M, true, true);
    pod_model_needs(&M, R, count, 1000);
    CHECK(ht_needs_open(&M.needs, R[index].id, false, 1000) && M.needs.index == index);
    pod_model_link(&M, true);
    pod_nav_init(&N);
    N.depth = 1;
    N.stack[0].view = POD_V_TABS;
    N.card.up = true;
}
static void draw_page(void)
{
    memset(&F, 0, sizeof F);
    memset(&S, 0, sizeof S);
    ht_scene_clear(&S, ht_rgb(PH_GROUND));
    F.scene = &S;
    ph_view_need(&F, &N, &M, 5000);
}
static const ht_run_t *text_run(const char *t)
{
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, t)) return &S.runs[i];
    return NULL;
}
static int run_index(const ht_run_t *r) { return (int)(r - S.runs); }
// The name row's 44 px engine logo.
static const ht_run_t *logo_run(void)
{
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_IMAGE && S.runs[i].bitmap.width == 44 && S.runs[i].bitmap.height == 44) return &S.runs[i];
    return NULL;
}
static const ht_run_t *rect_at(int kind, int x, int y, int w, int h, unsigned rgb)
{
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind == kind && r->x == x && r->y == y && r->w == w && r->pro_height == h && r->fg == ht_rgb(rgb)) return r;
    }
    return NULL;
}
static const pod_hit_t *hit_of(pod_action_t a)
{
    for (int i = 0; i < F.hit_count; i++) if (F.hits[i].action == a) return &F.hits[i];
    return NULL;
}
static bool hit_is(const pod_hit_t *h, int x, int y, int w, int hh) { return h && h->x == x && h->y == y && h->w == w && h->h == hh; }
// Dismiss (#5603, the ✕ before it) is its own action (#5179), drawn for the page's row: never the Max's set-aside. Its
// hit is the pill's, 156 x 56 at x 540, y 24.
static bool x_is(const char *id, int index)
{
    const pod_hit_t *x = hit_of(POD_A_NEED_IGNORE);
    return hit_is(x, 540, 24, 156, 56) && !strcmp(x->id, id) && x->arg == index && !hit_of(POD_A_NEED_ASIDE);
}
// The Dismiss pill (#5603): Clarify's colours, a 2 px #47413C rim over #2C2826, "Dismiss" in SemiBold 26 ink centred in
// it, and no cross left.
static bool dismiss_drawn(void)
{
    const ht_run_t *t = text_run("Dismiss");
    if (!rect_at(K_RECT_AA, 540, 24, 156, 56, 0x47413C) || !rect_at(K_RECT_AA, 542, 26, 152, 52, 0x2C2826)) return false;
    if (!t || t->pro_font != &ph_sb_26 || t->fg != ht_rgb(0xEFE7DE) || abs(t->x + t->w / 2 - 618) > 2) return false;
    if (t->x < 540 + 12 || t->x + t->w > 696 - 12 || abs(t->y + t->pro_height / 2 - 52) > 3) return false;
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == POD_TRI && S.runs[i].y < 100) return false;
    return true;
}
// The logo at the card's left margin, x 40 (the letter's edge), the name after it, both in the room left of k/N, or of
// Dismiss with one page, 16 px short of it (#5603; Diego's option B, 12-18: left, not centred).
static bool name_in_room(void)
{
    const ht_run_t *logo = logo_run(), *name = NULL;
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_sb_32 && S.runs[i].y < 80) name = &S.runs[i];
    const ht_run_t *kn = NULL;
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_sb_26 && S.runs[i].y < 80 && strchr(S.runs[i].text, '/'))
            kn = &S.runs[i];
    if (!logo || !name || name->x != logo->x + 44 + 12) return false;
    const int right = (kn ? kn->x : 540) - 16;
    return logo->x == 40 && name->x == 40 + 44 + 12 && name->x + name->w <= right;
}
static bool no_x(void) { return !hit_of(POD_A_NEED_IGNORE) && !hit_of(POD_A_NEED_ASIDE); }
// A text run in `font` and `rgb`, centred on x 360 and, by its middle, in the band y0..y1.
static bool centred(const ht_run_t *r, const ht_pro_font_t *font, unsigned rgb, int y0, int y1)
{
    if (!r || r->pro_font != font || r->fg != ht_rgb(rgb)) return false;
    const int mid = r->y + r->pro_height / 2;
    return abs(r->x + r->w / 2 - 360) <= 2 && mid > y0 && mid < y1;
}
// k/N on the name's row beside Dismiss (#5498, #5603): SemiBold 26, muted, ending 16 px before it (x 540), in the row's
// y 24..80.
static bool kn_beside_x(const char *kn)
{
    const ht_run_t *r = text_run(kn);
    if (!r || r->pro_font != &ph_sb_26 || r->fg != ht_rgb(0x8F8790)) return false;
    const int mid = r->y + r->pro_height / 2;
    return r->x + ht_pro_width(&ph_sb_26, kn) == 540 - 16 && mid > 24 && mid < 80;
}
static bool no_buttons(void)
{
    return !hit_of(POD_A_NEED_REPLY) && !hit_of(POD_A_NEED_CLARIFY) && !text_run("Reply") && !text_run("Clarify") && !text_run("Again");
}
// ---- the age (#5735): how long ago the agent asked, under the letter's bottom right (the owner's spot B) ----
// SemiBold 26 in k/N's grey, below the name row (where k/N is).
static const ht_run_t *age_run(void)
{
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind == K_TEXT && r->pro_font == &ph_sb_26 && r->fg == ht_rgb(0x8F8790) && r->y > 100) return r;
    }
    return NULL;
}
// Every run but text run `a`, rastered over its box and `m` px round it, leaves the ground: nothing covers it, nor with
// m > 0 touches it.
static bool run_clear(const ht_run_t *a, int m)
{
    static uint16_t px[724 * 64];
    const int w = ht_pro_width(a->pro_font, a->text) + 2 * m, h = a->pro_height + 2 * m;
    if (h > 64 || w > 724) return false;
    const ht_rect_t clip = { (int16_t)(a->x - m), (int16_t)(a->y - m), (int16_t)w, (int16_t)h };
    for (int i = 0; i < w * h; i++) px[i] = S.background;
    for (int i = 0; i < S.count; i++) if (&S.runs[i] != a) ht_pro_raster(&S.runs[i], clip, px);
    for (int i = 0; i < w * h; i++) if (px[i] != S.background) return false;
    return true;
}
// The age reads `want`: its right edge 8 px in from the letter's (x 672), centred in the line under the letter that its
// window gave up, and clear of everything.
static bool age_under_letter(const char *want)
{
    const ht_run_t *a = age_run(), *p = paper();
    if (!a || !p || strcmp(a->text, want)) return false;
    const int bottom = p->y + p->pro_height, mid = a->y + a->pro_height / 2;
    return a->x + ht_pro_width(&ph_sb_26, want) == 40 + 640 - 8 && abs(mid - (bottom + HT_NEEDS_PITCH / 2)) <= 3 &&
           a->y > bottom && a->y + a->pro_height < bottom + HT_NEEDS_PITCH && run_clear(a, 2);
}
static const char *const LONG_TEXT =
    "Before I migrate the billing tables I need to know whether the old invoices should keep their original currency or "
    "move to the new one with the rest. The migration touches every row written since March and it cannot be undone "
    "without the nightly backup, so I would rather ask first than guess and redo it all. Tell me which and I go on.";

static void page_rows(void)
{
    R[0] = row_of("n1", "a1", "billing-migrate", "claude", HT_NEED_VOICE | HT_NEED_CLARIFY, HT_NEED_CARD, "Orca", "Map XBT to BTC tonight?");
    R[1] = row_of("n2", "a2", "api-client", "codex", HT_NEED_VOICE, HT_NEED_CARD, "VS Code", "Mark it flaky and merge?");
}

static void page_two_buttons(void)
{
    page_rows();
    rows(2, 0);
    draw_page();
    CHECK(S.background == ht_rgb(PH_AGENT_BG));
    // the hits, in this order: the letter and the name row, Reply, Clarify, then Dismiss (scanned last to first: it wins)
    CHECK(F.hit_count == 5);
    CHECK(F.hits[0].action == POD_A_NEED_OPEN && F.hits[1].action == POD_A_NEED_OPEN);
    CHECK(F.hits[2].action == POD_A_NEED_REPLY && F.hits[3].action == POD_A_NEED_CLARIFY && F.hits[4].action == POD_A_NEED_IGNORE);
    for (int i = 0; i < 5; i++) CHECK(!strcmp(F.hits[i].id, "n1") && F.hits[i].arg == 0);
    CHECK(hit_is(hit_of(POD_A_NEED_CLARIFY), 60, 604, 290, 84) && hit_is(hit_of(POD_A_NEED_REPLY), 370, 604, 290, 84));
    CHECK(x_is("n1", 0));
    CHECK(hit_is(&F.hits[0], 40, 100, 640, 1 * 46 + 56) || hit_is(&F.hits[1], 40, 100, 640, 1 * 46 + 56));   // the letter, one line
    CHECK(hit_is(&F.hits[0], 40, 24, 484, 56) || hit_is(&F.hits[1], 40, 24, 484, 56));   // the name row, to 16 px of Dismiss
    // the buttons, Clarify left and Reply right (#6092): Clarify's 2 px #47413C rim over #2C2826, Reply's 3 px green rim over #1D3320
    CHECK(rect_at(K_RECT_AA, 60, 604, 290, 84, 0x47413C) && rect_at(K_RECT_AA, 62, 606, 286, 80, 0x2C2826));
    CHECK(rect_at(K_RECT_AA, 370, 604, 290, 84, 0x3EE05B) && rect_at(K_RECT_AA, 373, 607, 284, 78, 0x1D3320));
    const ht_run_t *reply = text_run("Reply"), *clar = text_run("Clarify");
    CHECK(reply && reply->pro_font == &ph_sb_32 && reply->fg == ht_rgb(0x3EE05B) && abs(reply->x + reply->w / 2 - 515) <= 2);
    CHECK(clar && clar->pro_font == &ph_sb_32 && clar->fg == ht_rgb(0xEFE7DE) && abs(clar->x + clar->w / 2 - 205) <= 2);
    CHECK(reply->y + reply->pro_height / 2 > 604 && reply->y + reply->pro_height / 2 < 688);
    // Dismiss in the ✕'s place (#5603): a raised pill with Clarify's colours and the word, no cross
    CHECK(dismiss_drawn());
    // k/N on the name row, beside Dismiss (#5498)
    CHECK(kn_beside_x("1/2"));
    // the name row: the 44 px engine logo, 12 px, the name in ph_sb_32; centred as one in the room left of k/N, in
    // y 24..80 (Q2, #5603)
    const ht_run_t *logo = logo_run(), *name = text_run("billing-migrate");
    CHECK(logo && logo->y == 30 && name && name->pro_font == &ph_sb_32 && name->fg == ht_rgb(PH_ROOM_INK));
    CHECK(name_in_room());
    CHECK(name->y + name->pro_height / 2 > 24 && name->y + name->pro_height / 2 < 80);
    // the letter from y 100 holds the row's line
    CHECK(paper() && paper()->y == 100 && paper()->fg == ht_rgb(PH_LETTER) && text_run("Map XBT to BTC tonight?"));
    CHECK(M.needs_lines == 1);

    // a long name is cut short of the row; no name: the agent's id
    snprintf(R[0].name, sizeof R[0].name, "%s", "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW");
    rows(2, 0);
    draw_page();
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_sb_32 && S.runs[i].y < 80) {
            CHECK(S.runs[i].x >= 40 + 44 + 12 && strstr(S.runs[i].text, "\xe2\x80\xa6"));
            // and short of k/N beside Dismiss, with its 16 px (#5498), filling that room
            const ht_run_t *kn = text_run("1/2");
            CHECK(kn && S.runs[i].x + S.runs[i].w <= kn->x - 16 && S.runs[i].x + S.runs[i].w > kn->x - 16 - 40);
        }
    CHECK(name_in_room() && dismiss_drawn());
    R[0].name[0] = 0;
    rows(2, 0);
    draw_page();
    CHECK(text_run("a1"));

    // no name and no engine, its agent held: the agent's name and its engine's logo (Codex's, as R[1]'s page draws it)
    rows(2, 1);
    draw_page();
    const ht_run_t *codex = logo_run();
    const ht_pro_bitmap_t codex_logo = codex ? codex->bitmap : (ht_pro_bitmap_t){0};
    R[0].engine[0] = 0;
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "a1", "billing", "codex", "Mac");
    pod_model_agents_end(&M);
    rows(2, 0);
    draw_page();
    const ht_run_t *held = logo_run();
    CHECK(codex && text_run("billing") && !text_run("a1") && held && held->bitmap.pixels == codex_logo.pixels && held->bitmap.asset == codex_logo.asset);
    pod_model_agents_begin(&M);   // the roster empty again for the pages after
    pod_model_agents_end(&M);
}

// #5567: a finger on Reply or Clarify, as the Pro's GT911 reports it, lands on that button once corrected. Both ways
// round to whole pixels and the middle is no longer the identity (#5613), so a finger on a button's very last pixel can
// land on its neighbour: every pixel at least one inside the button's border is checked.
// The buttons are the card's bottom row, by the glass's edge, where the chip stretches its report outward: uncorrected,
// the buttons' bottom and Clarify's right end missed. The stretch is the hardware team's measurement (#5613's ten runs,
// test_touch_edge.c); past X's last true point (698) the chip reports 719, its saturated edge.
static int stretched(int t, const int *true_at, const int *reported)
{
    if (t >= true_at[6]) return reported[6];
    int i = 1;
    while (t > true_at[i]) i++;
    const int a = true_at[i - 1], b = true_at[i], ra = reported[i - 1], rb = reported[i];
    return ra + ((t - a) * (rb - ra) + (b - a) / 2) / (b - a);
}
static const pod_hit_t *hit_under(int x, int y)
{
    for (int i = F.hit_count - 1; i >= 0; i--) {   // last to first, as the glue scans them
        const pod_hit_t *h = &F.hits[i];
        if (x >= h->x && x < h->x + h->w && y >= h->y && y < h->y + h->h) return h;
    }
    return NULL;
}
static void page_buttons_hit_at_the_edge(void)
{
    static const int TRUE_X[] = { 0, 36, 198, 360, 522, 684, 698 }, TRUE_Y[] = { 0, 36, 198, 360, 522, 684, 719 };
    static const int REPORTED_X[] = { 0, 11, 205, 365, 527, 717, 719 }, REPORTED_Y[] = { 0, 14, 201, 361, 525, 713, 719 };
    page_rows();
    rows(2, 0);
    draw_page();
    const pod_action_t buttons[] = { POD_A_NEED_REPLY, POD_A_NEED_CLARIFY };
    int missed = 0;
    for (int b = 0; b < 2; b++) {
        const pod_hit_t *h = hit_of(buttons[b]);
        CHECK(h);
        for (int y = h->y; y < h->y + h->h; y++)
            for (int x = h->x; x < h->x + h->w; x++) {
                int rx = stretched(x, TRUE_X, REPORTED_X), ry = stretched(y, TRUE_Y, REPORTED_Y);
                if (hit_under(rx, ry) != h) missed++;
                touch_edge_correct(TOUCH_EDGE_CONFIG, &rx, &ry);
                const bool inside = x > h->x && x < h->x + h->w - 1 && y > h->y && y < h->y + h->h - 1;
                if (inside) CHECK(hit_under(rx, ry) == h);
            }
    }
    CHECK(missed > 0);   // the field's misses, as the stretch made them
}

// The letter's open: the name's row has its own, above it.
static const pod_hit_t *letter_open(void)
{
    for (int i = 0; i < F.hit_count; i++) if (F.hits[i].action == POD_A_NEED_OPEN && F.hits[i].y == 100) return &F.hits[i];
    return NULL;
}
// A page with no button opens its agent wherever it is tapped, from its letter to the end of the words under it: told
// `Tap to open`, a person taps the words, or the room over them (#5823).
static bool opens_all_down(const char *id, int index)
{
    const pod_hit_t *letter = letter_open(), *room = hit_of(POD_A_NEED_OPEN_ROOM);
    return letter && room && hit_is(room, 40, letter->y + letter->h, 640, 688 - letter->y - letter->h) && !strcmp(room->id, id) &&
           room->arg == index;
}

static void page_reply_alone(void)
{
    page_rows();
    rows(2, 1);
    draw_page();
    CHECK(hit_is(hit_of(POD_A_NEED_REPLY), 215, 604, 290, 84) && !hit_of(POD_A_NEED_CLARIFY) && !text_run("Clarify"));
    CHECK(rect_at(K_RECT_AA, 215, 604, 290, 84, 0x3EE05B));
    const ht_run_t *reply = text_run("Reply");
    CHECK(reply && abs(reply->x + reply->w / 2 - 360) <= 2);
    CHECK(!strcmp(hit_of(POD_A_NEED_REPLY)->id, "n2") && hit_of(POD_A_NEED_REPLY)->arg == 1);
    CHECK(letter_open() && !hit_of(POD_A_NEED_OPEN_ROOM));   // a near miss of Reply opens nothing
    CHECK(kn_beside_x("2/2"));
}

static void page_answer_in(void)
{
    page_rows();
    R[2] = row_of("n3", "a3", "deploy-web", "claude", 0, HT_NEED_CARD, "Ghostty", "Claude needs your permission to use Bash");
    rows(3, 2);
    draw_page();
    CHECK(centred(text_run("Answer in Ghostty"), &ph_sb_32, 0x8F8790, 604, 688));   // Q3
    CHECK(no_buttons() && !text_run("Tap to open") && opens_all_down("n3", 2));
    CHECK(F.hit_count == 4 && F.hits[3].action == POD_A_NEED_IGNORE && x_is("n3", 2));
}

static void page_tap_to_open(void)
{
    page_rows();
    R[2] = row_of("n4", "h4", "harness-pane", "claude", 0, HT_NEED_PANE, "Harness", "Which branch should I base it on?");
    rows(3, 2);
    draw_page();
    CHECK(centred(text_run("Tap to open"), &ph_sb_32, 0x8F8790, 604, 688));   // Q3
    CHECK(no_buttons() && !text_run("Answer in Harness") && opens_all_down("n4", 2));
}

static void page_proceeding(void)
{
    page_rows();
    R[2] = row_of("n5", "a5", "night-build", "claude", 0, HT_NEED_CARD, "", "Going on with the build; nothing to answer.");
    rows(3, 2);
    CHECK(ht_need_proceeds(&M.needs.row[2]));
    draw_page();
    CHECK(no_buttons() && !text_run("Tap to open"));
    for (int i = 0; i < S.count; i++) CHECK(S.runs[i].pro_kind != K_TEXT || strncmp(S.runs[i].text, "Answer in", 9));   // A2
    CHECK(F.hit_count == 4 && x_is("n5", 2) && opens_all_down("n5", 2));
}

static void page_one_row(void)
{
    page_rows();
    rows(1, 0);
    draw_page();
    for (int i = 0; i < S.count; i++) CHECK(S.runs[i].pro_kind != K_TEXT || !strchr(S.runs[i].text, '/'));
    CHECK(hit_of(POD_A_NEED_REPLY) && hit_of(POD_A_NEED_CLARIFY));
    // No k/N: the name centres in the room left of Dismiss, and a long one is cut to it (#5603).
    CHECK(dismiss_drawn() && x_is("n1", 0) && name_in_room());
    snprintf(R[0].name, sizeof R[0].name, "%s", "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW");
    rows(1, 0);
    draw_page();
    CHECK(name_in_room() && dismiss_drawn());
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_sb_32 && S.runs[i].y < 80)
            CHECK(strstr(S.runs[i].text, "\xe2\x80\xa6") && S.runs[i].x + S.runs[i].w > 540 - 16 - 40);
}

// Dismiss and the widest k/N the Pro can draw (k and N at most HT_NEEDS_MAX: wider than "10/10") beside the
// longest name, of the widest glyph: all within the 720 px glass and its 24 px margins, none over another (#5603).
// The Pets faces are Inter whatever PRO_FONT says; run.sh runs this under both.
static void dismiss_row_fits(void)
{
    char widest[16] = "", kn[16];
    int widest_w = 0, at_k = 1, at_n = 1;
    for (int k = 1; k <= HT_NEEDS_MAX; k++)
        for (int t = k; t <= HT_NEEDS_MAX; t++) {
            snprintf(kn, sizeof kn, "%d/%d", k, t);
            const int w = ht_pro_width(&ph_sb_26, kn);
            if (w > widest_w) { widest_w = w; at_k = k; at_n = t; snprintf(widest, sizeof widest, "%s", kn); }
        }
    CHECK(widest_w >= ht_pro_width(&ph_sb_26, "10/10"));
    char glyph[8] = "W";
    for (const char *const *g = (const char *const[]){"W", "M", "\xe1\xbb\xa8", "@", NULL}; *g; g++)
        if (ht_pro_width(&ph_sb_32, *g) > ht_pro_width(&ph_sb_32, glyph)) snprintf(glyph, sizeof glyph, "%s", *g);
    for (int i = 0; i < HT_NEEDS_MAX; i++) {
        char id[8];
        snprintf(id, sizeof id, "w%d", i);
        R[i] = row_of(id, id, "", "claude", HT_NEED_VOICE, HT_NEED_CARD, "Orca", "A question");
        while (strlen(R[i].name) + strlen(glyph) < sizeof R[i].name) strcat(R[i].name, glyph);   // 39 B, the most
    }
    for (int pages = 0; pages < 2; pages++) {
        if (pages) rows(at_n, at_k - 1);
        else rows(1, 0);
        draw_page();
        CHECK(dismiss_drawn() && name_in_room());
        const ht_run_t *k = pages ? text_run(widest) : NULL, *logo = logo_run(), *d = text_run("Dismiss");
        CHECK(!pages || (k && kn_beside_x(widest) && k->x >= 40 + 44 + 12));
        CHECK(logo->x >= 24 && d->x + d->w <= 696 && 540 + 156 <= 720 - 24);
        if (pages) printf("dismiss row: widest k/N \"%s\" %d px (\"10/10\" %d), name room %d px, Dismiss %d px of 156\n",
                          widest, widest_w, ht_pro_width(&ph_sb_26, "10/10"), k->x - 16 - 40, d->w);
    }
}

static void page_total(void)
{
    for (int i = 0; i < HT_NEEDS_MAX; i++) {
        char id[8], agent[8];
        snprintf(id, sizeof id, "r%d", i);
        snprintf(agent, sizeof agent, "a%d", i);
        R[i] = row_of(id, agent, agent, "claude", HT_NEED_VOICE, HT_NEED_CARD, "Orca", "A question");
    }
    rows(8, 2);
    draw_page();
    CHECK(kn_beside_x("3/8"));
    rows(HT_NEEDS_MAX, HT_NEEDS_MAX - 1);   // the last a swipe reaches (#5826: this page said 8/50)
    draw_page();
    CHECK(kn_beside_x("20/20"));
    rows(8, 2);
    draw_page();
    CHECK(!strcmp(hit_of(POD_A_NEED_REPLY)->id, "r2"));
}

static void page_line(void)
{
    page_rows();
    rows(2, 0);
    char ask[2][16];
    CHECK(ht_need_texts_sync(&M.texts, &M.needs, true, 2000, ask) == 2 && ht_need_texts_land(&M.texts, "n1", LONG_TEXT));   // more than a window
    draw_page();
    CHECK(paper()->y == 100 && paper()->pro_height == HT_NEEDS_WINDOW + 56);   // no line: the letter from 100
    snprintf(M.needs.line_id, sizeof M.needs.line_id, "%s", "n1");
    snprintf(M.needs.line, sizeof M.needs.line, "%s", "Not sent. Try again.");
    draw_page();
    const ht_run_t *said = text_run("Not sent. Try again.");
    CHECK(centred(said, &ph_sb_26, 0xEFE7DE, 100, 146));
    CHECK(paper()->y == 146 && paper()->pro_height == HT_NEEDS_WINDOW_LINE + 56);   // the letter one line lower, window 326
    CHECK(fade(false) && fade(false)->y == 146 + PAD + HT_NEEDS_WINDOW_LINE - 28);
    CHECK(run_index(said) > run_index(fade(false)));   // drawn after the letter, whose covers reach 18 px above it
    raster(100, 46);
    int ink = 0;
    for (int i = 0; i < TEXT_W * 46; i++) ink += strip[i] != ht_rgb(PH_AGENT_BG);
    CHECK(ink > 0);   // the line shows
    const pod_hit_t *letter_hit = F.hits[0].y == 146 ? &F.hits[0] : &F.hits[1];
    CHECK(letter_hit->action == POD_A_NEED_OPEN && letter_hit->y == 146 && letter_hit->h == HT_NEEDS_WINDOW_LINE + 56);
    // a line wider than the screen is cut with an ellipsis
    snprintf(M.needs.line, sizeof M.needs.line, "%s",
             "Not sent: the computer said something much longer than this screen can hold on a single line of text");
    draw_page();
    int lines = 0;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind != K_TEXT || r->pro_font != &ph_sb_26 || r->y > 146 || r->y < 80) continue;   // below the name row's k/N
        CHECK(!strncmp(r->text, "Not sent: the computer", 22) && strlen(r->text) < strlen(M.needs.line) && r->w <= 600);
        lines++;
    }
    CHECK(lines == 1);
    // another row's line: this page has none
    snprintf(M.needs.line_id, sizeof M.needs.line_id, "%s", "n2");
    draw_page();
    CHECK(paper()->y == 100 && !text_run("Not sent. Try again."));
}

// A line cut where a space ends the kept part: the ellipsis follows the last word, no space before it.
static void page_line_cut_at_space(void)
{
    page_rows();
    rows(2, 0);
    snprintf(M.needs.line_id, sizeof M.needs.line_id, "%s", "n1");
    for (int k = 0; k < 8; k++) {   // a few lead widths, so the cut lands on a space in some
        int len = snprintf(M.needs.line, sizeof M.needs.line, "%.*s", k, "WWWWWWWW");
        while (len + 2 < (int)sizeof M.needs.line) len += snprintf(M.needs.line + len, sizeof M.needs.line - (size_t)len, "a ");
        draw_page();
        int lines = 0;
        for (int i = 0; i < S.count; i++) {
            const ht_run_t *r = &S.runs[i];
            if (r->pro_kind != K_TEXT || r->pro_font != &ph_sb_26 || r->y > 146 || r->y < 80) continue;   // not k/N
            CHECK(strstr(r->text, "\xe2\x80\xa6"));
            CHECK(!strstr(r->text, " \xe2\x80\xa6"));
            lines++;
        }
        CHECK(lines == 1);
    }
}

static void page_offline(void)
{
    page_rows();
    rows(2, 0);
    pod_model_link(&M, false);
    draw_page();
    CHECK(paper()->fg == ht_rgb(PH_LETTER_OFF));
    CHECK(rect_at(K_RECT_AA, 370, 604, 290, 84, ph_mix(0x3EE05B, PH_AGENT_BG, 40)));
    CHECK(rect_at(K_RECT_AA, 373, 607, 284, 78, ph_mix(0x1D3320, PH_AGENT_BG, 40)));
    CHECK(rect_at(K_RECT_AA, 60, 604, 290, 84, ph_mix(0x47413C, PH_AGENT_BG, 40)));
    CHECK(rect_at(K_RECT_AA, 62, 606, 286, 80, ph_mix(0x2C2826, PH_AGENT_BG, 40)));
    CHECK(text_run("Reply")->fg == ht_rgb(ph_mix(0x3EE05B, PH_AGENT_BG, 40)));
    CHECK(text_run("Clarify")->fg == ht_rgb(ph_mix(0xEFE7DE, PH_AGENT_BG, 40)));
    CHECK(!hit_of(POD_A_NEED_REPLY) && !hit_of(POD_A_NEED_CLARIFY) && x_is("n1", 0) && hit_of(POD_A_NEED_OPEN));
    // a send out on another page dims them too
    pod_model_link(&M, true);
    CHECK(ht_needs_send(&M.needs, "n2", HT_NEED_VOICE, NULL, 2000));
    draw_page();
    CHECK(paper()->fg == ht_rgb(PH_LETTER) && text_run("Reply")->fg == ht_rgb(ph_mix(0x3EE05B, PH_AGENT_BG, 40)));
    CHECK(text_run("Clarify") && !hit_of(POD_A_NEED_REPLY) && !hit_of(POD_A_NEED_CLARIFY));
}

static void page_again_sending(void)
{
    page_rows();
    rows(2, 0);
    snprintf(M.needs.again, sizeof M.needs.again, "%s", "n1");
    draw_page();
    CHECK(text_run("Again") && !text_run("Reply") && text_run("Again")->fg == ht_rgb(0x3EE05B) && hit_of(POD_A_NEED_REPLY));
    snprintf(M.needs.again, sizeof M.needs.again, "%s", "n2");
    draw_page();
    CHECK(text_run("Reply") && !text_run("Again"));
    M.needs.again[0] = 0;
    // a Clarify on its way: Sending, both dimmed, no button hit
    CHECK(ht_needs_send(&M.needs, "n1", HT_NEED_CLARIFY, "c-0000000100000002", 2000));
    draw_page();
    CHECK(text_run("Sending") && !text_run("Clarify") && text_run("Sending")->fg == ht_rgb(ph_mix(0xEFE7DE, PH_AGENT_BG, 40)));
    CHECK(text_run("Reply")->fg == ht_rgb(ph_mix(0x3EE05B, PH_AGENT_BG, 40)));
    CHECK(!hit_of(POD_A_NEED_REPLY) && !hit_of(POD_A_NEED_CLARIFY));
    // a Voice of this row on its way says Clarify still
    CHECK(ht_needs_result(&M.needs, "n1", "c-0000000100000002", true, NULL));
    CHECK(ht_needs_send(&M.needs, "n1", HT_NEED_VOICE, NULL, 3000));
    draw_page();
    CHECK(text_run("Clarify") && !text_run("Sending"));
}

// Claude Code's usage-limit menu (#5326): its line in the letter, its choices on the card and Send.
static const char *const MENU_LABELS[] = {"Stop and wait", "Wait, then continue at Dec 17 12:50 PM", "Upgrade"};
static void menu_row(void)
{
    R[0] = row_of("u1", "a1", "fix-login", "claude", HT_NEED_PICK, HT_NEED_PANE, "", "Usage limit reached \xc2\xb7 Resets 15:40");
    for (int i = 0; i < 3; i++) {
        R[0].opt[i].key = (uint8_t)i;
        snprintf(R[0].opt[i].label, sizeof R[0].opt[i].label, "%s", MENU_LABELS[i]);
    }
    R[0].opts = 3;
}
static const pod_hit_t *pick_hit(int opt)
{
    for (int i = 0; i < F.hit_count; i++)
        if (F.hits[i].action == POD_A_NEED_PICK && F.hits[i].arg == opt) return &F.hits[i];
    return NULL;
}
// The menu's geometry (#5735): its letter two lines whole (y 100..248) and the age in the row under it; the three choices
// from y 306, 76 tall and 88 apart (to y 558), each label centred in its pill; the line (no answer), when shown, its box
// in the 46 px from the last choice's end to Send's top, centred there, and nothing touching it; Send where it was.
enum { MENU_CHOICE_Y = 306, MENU_CHOICE_H = 76, MENU_CHOICE_STEP = 88, MENU_CHOICES_END = 558, MENU_SEND_Y = 604 };
static bool choice_at(int i, const char *label)
{
    const int y = MENU_CHOICE_Y + MENU_CHOICE_STEP * i;
    const ht_run_t *r = text_run(label);
    return hit_is(pick_hit(i), 40, y, 640, MENU_CHOICE_H) && r && r->pro_font == &ph_sb_26 &&
           abs(r->x + r->w / 2 - 360) <= 2 && abs(r->y + r->pro_height / 2 - (y + MENU_CHOICE_H / 2)) <= 2;
}
static bool menu_line_between(const char *line)
{
    const ht_run_t *r = text_run(line);
    if (!r || r->pro_font != &ph_sb_26 || abs(r->x + r->w / 2 - 360) > 2) return false;
    const int above = r->y - MENU_CHOICES_END, below = MENU_SEND_Y - (r->y + r->pro_height);
    return above >= 0 && below >= 0 && abs(above - below) <= 1 && run_clear(r, 0);
}
static void page_menu(void)
{
    menu_row();
    rows(1, 0);
    draw_page();
    // Three choices down the card, each its label centred; nothing picked: Send dimmed, with no hit. No other button.
    for (int i = 0; i < 3; i++) {
        CHECK(choice_at(i, MENU_LABELS[i]) && !strcmp(pick_hit(i)->id, "u1"));
        CHECK(text_run(MENU_LABELS[i])->fg == ht_rgb(PH_INK));
    }
    CHECK(centred(text_run("Send"), &ph_sb_32, ph_mix(0x3EE05B, PH_AGENT_BG, 40), 604, 688) && !hit_of(POD_A_NEED_SEND));
    CHECK(no_buttons() && !text_run("Tap to open") && x_is("u1", 0) && dismiss_drawn() && name_in_room());
    const pod_hit_t *letter = letter_open();   // above the choices
    CHECK(letter && letter->x == 40 && letter->w == 640 && letter->y + letter->h <= MENU_CHOICE_Y - HT_NEEDS_PITCH);
    // A pick: its choice green, Send on.
    M.needs.row[0].pick = 2;
    draw_page();
    CHECK(text_run(MENU_LABELS[1])->fg == ht_rgb(0x3EE05B) && text_run(MENU_LABELS[0])->fg == ht_rgb(PH_INK));
    CHECK(hit_is(hit_of(POD_A_NEED_SEND), 215, 604, 290, 84) && text_run("Send")->fg == ht_rgb(0x3EE05B));
    CHECK(!strcmp(hit_of(POD_A_NEED_SEND)->id, "u1"));
    // On its way: Sending, every choice dimmed, no hit but the letter's, the name's and Dismiss.
    CHECK(ht_needs_send(&M.needs, "u1", HT_NEED_PICK, "", 2000));
    draw_page();
    CHECK(text_run("Sending") && !text_run("Send") && !hit_of(POD_A_NEED_SEND));
    CHECK(!pick_hit(0) && !pick_hit(1) && !pick_hit(2));
    CHECK(text_run(MENU_LABELS[0])->fg == ht_rgb(ph_mix(PH_INK, PH_AGENT_BG, 40)));
    // The link down: the same, with Send.
    CHECK(ht_needs_pick_sent(&M.needs, "u1", false));
    pod_model_link(&M, false);
    draw_page();
    CHECK(text_run("Send") && !hit_of(POD_A_NEED_SEND) && !pick_hit(1));
    pod_model_link(&M, true);
    // The row's text is what the daemon says came of it: the letter draws it.
    snprintf(R[0].text, sizeof R[0].text, "Not sent: the menu closed on your computer.");
    rows(1, 0);
    draw_page();
    bool closed = false;   // in the letter's two lines
    for (int i = 0; i < S.count; i++) closed |= S.runs[i].pro_kind == K_TEXT && !strncmp(S.runs[i].text, "Not sent: the menu", 18);
    CHECK(closed && pick_hit(0) && !hit_of(POD_A_NEED_SEND));
    // No answer in 10 s: the page says so between the choices and Send; the letter stays where it is.
    snprintf(M.needs.line_id, sizeof M.needs.line_id, "u1");
    snprintf(M.needs.line, sizeof M.needs.line, "No answer. Check your computer.");
    draw_page();
    CHECK(menu_line_between("No answer. Check your computer."));
    for (int i = 0; i < F.hit_count; i++) CHECK(F.hits[i].action != POD_A_NEED_OPEN || F.hits[i].y == 24 || F.hits[i].y == 100);
}

// An `m` row whose opts did not parse (act 0): today's pane row, "Tap to open", no choice and no Send.
static void page_menu_malformed(void)
{
    menu_row();
    R[0].act = 0;
    R[0].opts = 0;
    memset(R[0].opt, 0, sizeof R[0].opt);
    rows(1, 0);
    draw_page();
    CHECK(centred(text_run("Tap to open"), &ph_sb_32, 0x8F8790, 604, 688));
    CHECK(!pick_hit(0) && !text_run("Send") && !hit_of(POD_A_NEED_SEND) && !text_run(MENU_LABELS[0]));
}

// The copy fits the Pro's line (#5325's 600 px cut, ph_sb_26): every label the daemon sends, its wait row at every reset
// it can name (cli/src/cable/quotaStop.ts resetWhen), whole within 600 px, as is every line the menu row's text takes (its
// quota line, Upgrade's and the closed menu's) and the page's own after 10 s with no answer, each in two letter lines
// (menu_letter_whole has every reset), and Send and Sending fit their button.
static void menu_copy_fits(void)
{
    static const char *const months[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
    static const char *const days[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
    static const char *const times[] = {"12:58 PM", "10:00 AM", "23:58", "8:00 AM"};
    char when[64][24];
    int nwhen = 0;
    for (int t = 0; t < 4; t++) {
        snprintf(when[nwhen++], sizeof when[0], "%s", times[t]);
        for (int d = 0; d < 7; d++) snprintf(when[nwhen++], sizeof when[0], "%s %s", days[d], times[t]);
    }
    for (int m = 0; m < 12; m++) snprintf(when[nwhen++], sizeof when[0], "%s 28 12:58 PM", months[m]);
    int widest = 0, widest_line = 0;
    char label[64], line[96];
    for (int i = 0; i < nwhen + 3; i++) {
        if (i < nwhen) snprintf(label, sizeof label, "Wait, then continue at %s", when[i]);
        else snprintf(label, sizeof label, "%s", (const char *[]){"Stop and wait", "Wait, then continue", "Upgrade"}[i - nwhen]);
        const int w = ht_pro_width(&ph_sb_26, label);
        CHECK(strlen(label) <= 41 && w <= 600);
        if (w > widest) widest = w;
        if (i < nwhen) snprintf(line, sizeof line, "Usage limit reached \xc2\xb7 Resets %s", when[i]);
        else snprintf(line, sizeof line, "%s", (const char *[]){"Usage limit reached", "Upgrade on your computer.",
                                                                 "Not sent: the menu closed on your computer."}[i - nwhen]);
        const int lw = ht_pro_width(&ph_sb_26, line);
        CHECK(lw <= 600 && ph_need_layout(line, L, 48) <= 2);
        if (lw > widest_line) widest_line = lw;
    }
    CHECK(ht_pro_width(&ph_sb_32, "Send") <= 290 - 40 && ht_pro_width(&ph_sb_32, "Sending") <= 290 - 40);
    CHECK(ht_pro_width(&ph_sb_26, "No answer. Check your computer.") <= 600);
    printf("menu copy: widest label %d px, widest line %d px, of the Pro's 600 (ph_sb_26)\n", widest, widest_line);
}

// The menu's letter shows its text whole in two lines (#5735): every text the daemon gives its row (cli/src/cable/limitMenu.ts
// menuCard: quotaLine of kind usage, always "Usage limit reached", with resetWhen's time alone within a day, the weekday
// within a week, else the month and day, on either clock; then Upgrade's or the closed menu's line) lays out in at most
// two, at every month, day and weekday, at the widest of each clock's 1440 times in the letter's face. The longest is 2.
static void menu_letter_whole(void)
{
    static const char *const months[] = {"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};
    static const char *const days[] = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
    char times[2][12] = {"", ""};
    for (int h24 = 0; h24 < 2; h24++)
        for (int m = 0; m < 24 * 60; m++) {
            const int hour = m / 60, minute = m % 60;
            char t[12];
            if (h24) snprintf(t, sizeof t, "%02d:%02d", hour, minute);
            else snprintf(t, sizeof t, "%d:%02d %s", hour % 12 ? hour % 12 : 12, minute, hour < 12 ? "AM" : "PM");
            if (ht_pro_width(&ph_rg_36, t) > ht_pro_width(&ph_rg_36, times[h24])) snprintf(times[h24], sizeof times[0], "%s", t);
        }
    int longest_w = 0, longest_n = 0;
    char line[96], longest[96] = "";
    for (int t = 0; t < 2; t++)
        for (int i = 0; i < 1 + 7 + 12 * 31 + 3; i++) {
            if (i == 0) snprintf(line, sizeof line, "Usage limit reached \xc2\xb7 Resets %s", times[t]);
            else if (i <= 7) snprintf(line, sizeof line, "Usage limit reached \xc2\xb7 Resets %s %s", days[i - 1], times[t]);
            else if (i <= 7 + 12 * 31)
                snprintf(line, sizeof line, "Usage limit reached \xc2\xb7 Resets %s %d %s", months[(i - 8) / 31], (i - 8) % 31 + 1,
                         times[t]);
            else snprintf(line, sizeof line, "%s", (const char *[]){"Usage limit reached", "Upgrade on your computer.",
                                                                     "Not sent: the menu closed on your computer."}[i - 8 - 12 * 31]);
            const int n = ph_need_layout(line, L, 48), w = ht_pro_width(&ph_rg_36, line);
            CHECK(n >= 1 && n <= 2);
            if (w > longest_w) {
                longest_w = w;
                longest_n = n;
                snprintf(longest, sizeof longest, "%s", line);
            }
        }
    CHECK(longest_n == 2);
    ph_need_layout(longest, L, 48);
    printf("menu letter: longest \"%s\" %d px (ph_rg_36), %d lines of 572 px: %d and %d px\n", longest, longest_w, longest_n,
           width_of(longest, L[0]), width_of(longest, L[1]));
}

static void page_whole_text(void)
{
    page_rows();
    rows(2, 0);
    draw_page();
    CHECK(M.needs_lines == 1 && text_run("Map XBT to BTC tonight?"));
    char ask[2][16];
    CHECK(ht_need_texts_sync(&M.texts, &M.needs, true, 2000, ask) == 2);
    ht_need_text_t *slot = ht_need_texts_land(&M.texts, "n1", LONG_TEXT);
    CHECK(slot && slot->held && slot->lines == 0);
    draw_page();
    const int n = ph_need_layout(LONG_TEXT, L, 48);
    CHECK(n > 8 && slot->lines == n && M.needs_lines == n && lines_same(slot->line, L, n));
    CHECK(!text_run("Map XBT to BTC tonight?") && paper()->pro_height == HT_NEEDS_WINDOW + 56 && fade(false));
    char first[HT_TEXT_BYTES];
    memcpy(first, LONG_TEXT + L[0].at, L[0].len);
    first[L[0].len] = 0;
    CHECK(text_run(first));
    // laid out once: a second draw reads the slot's lines as they are
    slot->line[0] = (ht_need_line_t){ 0, 6 };
    draw_page();
    CHECK(text_run("Before") && slot->lines == n);
    // the other page has no whole text yet: its line
    CHECK(ht_needs_turn(&M.needs, 1));
    draw_page();
    CHECK(M.needs_lines == 1 && text_run("Mark it flaky and merge?"));
}

// The age on every kind of card, the longest ask at every px of its scroll, and Reply and Clarify where they were.
static void page_age(void)
{
    pod_model_reset(&M);   // the model's clock back before rows()' 1000: it is what the age is read at
    page_rows();
    R[0].age_s = 240;    // 4m
    R[1].age_s = 7200;   // 2h
    R[2] = row_of("n3", "a3", "deploy-web", "claude", 0, HT_NEED_CARD, "Ghostty", "Claude needs your permission to use Bash");
    R[3] = row_of("n4", "h4", "harness-pane", "claude", 0, HT_NEED_PANE, "Harness", "Which branch should I base it on?");
    R[4] = row_of("n5", "a5", "night-build", "claude", 0, HT_NEED_CARD, "", "Going on with the build; nothing to answer.");
    R[2].age_s = 59;
    R[3].age_s = 86400;
    R[4].age_s = 3599;
    rows(5, 0);
    draw_page();
    CHECK(age_under_letter("4m") && paper()->pro_height == 46 + 56);   // a short letter: the age right under it
    CHECK(hit_is(hit_of(POD_A_NEED_CLARIFY), 60, 604, 290, 84) && hit_is(hit_of(POD_A_NEED_REPLY), 370, 604, 290, 84));
    // The longest ask: its whole text, the most the slot holds, at every px of its scroll.
    static char longest[HT_NEEDS_TEXT_BYTES];
    while (strlen(longest) + 12 < sizeof longest) strcat(longest, "Which ones? ");
    char ask[2][16];
    CHECK(ht_need_texts_sync(&M.texts, &M.needs, true, 2000, ask) == 2 && ht_need_texts_land(&M.texts, "n1", longest));
    draw_page();
    const int end = ht_needs_scroll_end(M.needs_lines, HT_NEEDS_WINDOW);
    CHECK(M.needs_lines > 20 && end > 0 && paper()->pro_height == HT_NEEDS_WINDOW + 56);
    const int age_y = age_run() ? age_run()->y : -1;
    for (int scroll = 0; scroll <= end; scroll++) {
        M.needs.row[0].scroll = (uint16_t)scroll;
        draw_page();
        CHECK(age_under_letter("4m") && age_run()->y == age_y && age_y + age_run()->pro_height < 604);
    }
    // Under the daemon's line the letter is a line lower and a line shorter: the age stays where it was.
    snprintf(M.needs.line_id, sizeof M.needs.line_id, "%s", "n1");
    snprintf(M.needs.line, sizeof M.needs.line, "%s", "Not sent. Try again.");
    for (int scroll = 0; scroll <= ht_needs_scroll_end(M.needs_lines, HT_NEEDS_WINDOW_LINE); scroll += 7) {
        M.needs.row[0].scroll = (uint16_t)scroll;
        draw_page();
        CHECK(paper()->y == 146 && age_under_letter("4m") && age_run()->y == age_y);
    }
    M.needs.line_id[0] = 0;
    M.needs.row[0].scroll = 0;
    pod_model_link(&M, false);   // Not connected: the same age, the same place
    draw_page();
    CHECK(paper()->fg == ht_rgb(PH_LETTER_OFF) && age_under_letter("4m") && age_run()->y == age_y);
    pod_model_link(&M, true);
    const char *const want[] = {"4m", "2h", "now", "1d", "59m"};   // Reply alone, a permission, a pane, a proceeding card
    for (int k = 1; k < 5; k++) {
        rows(5, k);
        draw_page();
        CHECK(age_under_letter(want[k]));
    }
}

// The menu's letter keeps its two lines whole, the age in the row under it as on every card; the choices under the age
// and 4 px shorter each, so the line between the last and Send has 46 px (#5735). In every state: picked or not, the
// line or not, a stale scroll.
static void page_menu_age(void)
{
    pod_model_reset(&M);
    menu_row();
    snprintf(R[0].text, sizeof R[0].text, "%s", "Usage limit reached \xc2\xb7 Resets Dec 17 12:50 PM");
    R[0].age_s = 1080;   // 18m
    rows(1, 0);
    CHECK(ph_need_layout(R[0].text, L, 48) == 2);
    char line[2][HT_TEXT_BYTES];
    for (int i = 0; i < 2; i++) {
        memcpy(line[i], R[0].text + L[i].at, L[i].len);
        line[i][L[i].len] = 0;
    }
    snprintf(M.needs.line, sizeof M.needs.line, "%s", "No answer. Check your computer.");
    for (int k = 0; k < 16; k++) {
        snprintf(M.needs.line_id, sizeof M.needs.line_id, "%s", k % 2 ? "u1" : "");
        M.needs.row[0].pick = (uint8_t)(k / 2 % 4);
        M.needs.row[0].scroll = (uint16_t)(k < 8 ? 0 : HT_NEEDS_PITCH);
        draw_page();
        CHECK(M.needs_lines == 2 && text_run(line[0]) && text_run(line[1]) && !fade(false) && !fade(true));
        CHECK(paper()->y == 100 && paper()->y + paper()->pro_height == 248 && age_under_letter("18m"));
        CHECK(age_run()->y + age_run()->pro_height < MENU_CHOICE_Y);
        for (int i = 0; i < 3; i++) CHECK(choice_at(i, MENU_LABELS[i]));
        CHECK(MENU_CHOICE_Y + 2 * MENU_CHOICE_STEP + MENU_CHOICE_H == MENU_CHOICES_END);
        CHECK(k % 2 ? menu_line_between("No answer. Check your computer.") : !text_run("No answer. Check your computer."));
        CHECK(centred(text_run("Send"), &ph_sb_32, M.needs.row[0].pick ? 0x3EE05B : ph_mix(0x3EE05B, PH_AGENT_BG, 40),
                      MENU_SEND_Y, MENU_SEND_Y + 84));
        CHECK(!M.needs.row[0].pick || hit_is(hit_of(POD_A_NEED_SEND), 215, MENU_SEND_Y, 290, 84));
    }
    M.needs.line_id[0] = 0;
}

static ht_scene_t S2;
static pod_out_frame_t F2;
static void page_reply_scene(void)
{
    page_rows();
    rows(2, 0);
    N.card.replying = true;
    N.card.reply_ms = 1000;
    snprintf(N.card.reply_engine, sizeof N.card.reply_engine, "%s", "claude");
    snprintf(N.card.reply_name, sizeof N.card.reply_name, "%s", "billing-migrate");
    for (int sending = 0; sending < 2; sending++) {
        N.card.reply_sending = sending;
        draw_page();
        memset(&F2, 0, sizeof F2);
        memset(&S2, 0, sizeof S2);
        ht_scene_clear(&S2, ht_rgb(PH_GROUND));
        F2.scene = &S2;
        ph_talk_scene(&F2, "claude", "billing-migrate", sending, 1000, 5000);
        CHECK(S.count > 0 && S.count == S2.count && S.background == S2.background);
        CHECK(!memcmp(S.runs, S2.runs, sizeof S.runs[0] * S.count));
        CHECK(F.hit_count == F2.hit_count && hits_same(F.hits, F2.hits, F.hit_count));
        CHECK(no_x() && (sending ? F.hit_count == 0 : F.hit_count == 1 && F.hits[0].action == POD_A_TALK && F.hits[0].w == POD_W));
    }
    // the row gone meanwhile: the scene stays
    pod_model_needs(&M, R, 0, 6000);
    N.card.reply_sending = false;
    draw_page();
    CHECK(hit_of(POD_A_TALK) && no_x() && text_run("billing-migrate"));
    // the scene over with no row left: Dismiss for no row
    N.card.replying = false;
    draw_page();
    CHECK(x_is("", 0) && F.hit_count == 1 && dismiss_drawn());
}

static void card_over_stack(void)
{
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "a1", "billing-migrate", "claude", "Mac");
    pod_model_agents_end(&M);
    page_rows();
    const pod_view_t views[4][3] = { {POD_V_TABS}, {POD_V_TABS, POD_V_TAB, POD_V_AGENT}, {POD_V_TABS, POD_V_TAB, POD_V_RECAP}, {POD_V_TABS, POD_V_INBOX} };
    const int depth[4] = {1, 3, 3, 2};
    for (int v = 0; v < 4; v++) {
        rows(2, 0);
        N.depth = (uint8_t)depth[v];
        for (int k = 0; k < depth[v]; k++) {
            N.stack[k].view = views[v][k];
            snprintf(N.stack[k].agent, ID_MAX, "%s", k == 2 ? "a1" : "");
        }
        memset(&F2, 0, sizeof F2);
        memset(&S2, 0, sizeof S2);
        ht_scene_clear(&S2, ht_rgb(PH_GROUND));
        F2.scene = &S2;
        ph_render(&F2, &N, &M, 5000);   // the screen as the glass shows it
        draw_page();                    // the card page alone
        CHECK(S2.count == S.count && S2.background == S.background && !memcmp(S2.runs, S.runs, sizeof S.runs[0] * S.count));
        CHECK(F2.hit_count == F.hit_count && hits_same(F2.hits, F.hits, F.hit_count));
        CHECK(x_is("n1", 0));
        N.card.up = false;   // set aside: what is under it
        memset(&F2, 0, sizeof F2);
        ht_scene_clear(&S2, ht_rgb(PH_GROUND));
        F2.scene = &S2;
        ph_render(&F2, &N, &M, 5000);
        bool x = false;
        for (int i = 0; i < F2.hit_count; i++) x |= F2.hits[i].action == POD_A_NEED_ASIDE || F2.hits[i].action == POD_A_NEED_IGNORE;
        CHECK(!x);
    }
}

static void next_ms(void)
{
    pod_model_reset(&M);
    page_rows();
    rows(2, 0);   // asked at 1000: "now" until 61000
    for (uint32_t now = 5000; now < 5600; now += 97)
        CHECK(ph_need_next_ms(&N, &M, now) == 61000 - now && pod_view_next_ms(&N, &M, now) == 61000 - now);
    // Each turnover a second away, drawn as it turns, then the next: a minute, an hour, a day on (no 60 s beat).
    const struct { uint32_t age_s; const char *before, *after; uint32_t next; } turn[] = {
        {59, "now", "1m", 60000}, {3599, "59m", "1h", 3600000}, {86399, "23h", "1d", 86400000}};
    for (int i = 0; i < 3; i++) {
        R[0].age_s = turn[i].age_s;
        pod_model_reset(&M);   // the clock back to rows()' 1000
        rows(2, 0);
        draw_page();
        CHECK(age_under_letter(turn[i].before) && ph_need_next_ms(&N, &M, 1000) == 1000);
        pod_model_clock(&M, 1999);
        draw_page();
        CHECK(age_under_letter(turn[i].before) && ph_need_next_ms(&N, &M, 1999) == 1);
        pod_model_clock(&M, 2000);
        draw_page();
        CHECK(age_under_letter(turn[i].after) && ph_need_next_ms(&N, &M, 2000) == turn[i].next);
    }
    // Past a day from the daemon (needsAge): 25 and 50 days.
    R[0].age_s = 25 * 86400;
    rows(2, 0);
    draw_page();
    CHECK(age_under_letter("25d") && ph_need_next_ms(&N, &M, 1000) == 86400000);
    R[0].age_s = 50 * 86400;
    rows(2, 0);
    draw_page();
    CHECK(age_under_letter("50d") && ph_need_next_ms(&N, &M, 4000) == 86400000 - 3000);
    R[0].age_s = HT_NEEDS_AGE_MAX_S;   // 99d, the most it says: it never turns
    rows(2, 0);
    draw_page();
    CHECK(age_under_letter("99d") && ph_need_next_ms(&N, &M, 1000) == 86400000);   // a day: never a wrapped wake
    R[0].age_s = 0;
    rows(2, 0);
    N.card.replying = true;
    N.card.reply_ms = 1000;
    snprintf(N.card.reply_engine, sizeof N.card.reply_engine, "%s", "claude");
    snprintf(N.card.reply_name, sizeof N.card.reply_name, "%s", "billing-migrate");
    for (int sending = 0; sending < 2; sending++) {
        N.card.reply_sending = sending;
        for (uint32_t now = 5000; now < 5600; now += 97) {
            const uint32_t want = ph_talk_scene_next_ms("claude", "billing-migrate", sending, 1000, now);
            CHECK(ph_need_next_ms(&N, &M, now) == want && pod_view_next_ms(&N, &M, now) == want);
        }
    }
    // the effect's own steps for an engine with no pet
    snprintf(N.card.reply_engine, sizeof N.card.reply_engine, "%s", "cursor");
    N.card.reply_sending = false;
    CHECK(pod_view_next_ms(&N, &M, 5010) == ph_talk_scene_next_ms("cursor", "billing-migrate", false, 1000, 5010));
    N.card.replying = false;

    // A day old when it came, 26 days more on the Pro's clock, which wraps on the way (past a signed 32-bit ms's 24.8
    // days): 26d a second and a half before the 27th, then 27d. On a quiet link (the daemon sends no frame when only
    // ages change: one list, then the clock alone) as with a list each day.
    for (int daily = 0; daily < 2; daily++) {
        const uint32_t got = 0xFFFF0000u, later = got + 27u * 86400000u - 86400000u - 1500u;
        pod_model_reset(&M);
        pod_model_clock(&M, got);
        pod_model_needs_on(&M, true, true);
        R[0].age_s = 86400;
        CHECK(!pod_model_needs(&M, R, 1, got) && ht_needs_open(&M.needs, "n1", false, got));
        pod_model_link(&M, true);
        for (uint32_t d = 1; d <= 26; d++) {   // a day at a time
            pod_model_clock(&M, d < 26 ? got + d * 86400000u : later);
            if (daily) CHECK(!pod_model_needs(&M, R, 1, M.clock_ms));
        }
        CHECK(M.clock_ms == later && later < got);
        draw_page();
        CHECK(age_under_letter("26d") && ph_need_next_ms(&N, &M, later) == 1500);
        pod_model_clock(&M, later + 1500);
        draw_page();
        CHECK(age_under_letter("27d") && ph_need_next_ms(&N, &M, later + 1500) == 86400000);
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
    pod_model_reset(&M);
    page_two_buttons();
    page_buttons_hit_at_the_edge();
    page_reply_alone();
    page_answer_in();
    page_tap_to_open();
    page_proceeding();
    page_one_row();
    dismiss_row_fits();
    page_total();
    page_line();
    page_line_cut_at_space();
    page_offline();
    page_again_sending();
    page_menu();
    page_menu_age();
    page_menu_malformed();
    menu_copy_fits();
    menu_letter_whole();
    page_whole_text();
    page_age();
    page_reply_scene();
    card_over_stack();
    next_ms();
    printf("test_ph_need: %d checks passed\n", checks);
    return 0;
}
