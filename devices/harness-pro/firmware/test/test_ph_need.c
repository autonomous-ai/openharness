// The Needs you card's letter: its text laid out in lines (ph_need_layout) and the letter drawn, scrolled and faded
// (ph_need_letter); the card page around it (ph_view_need), drawn over whatever the stack holds; and the Needs mode's
// Inbox page (ph_needs_page: the header row over the card's body, its letter full size) and its sent check.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/app_icons.h"
#include "pod/home/ph.h"
#include "pod/pod_card.h"   // POD_SENT_MS
#include "pod/needs.h"
#include "pod/pod_draw.h"
#include "pod/pod_pet.h"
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
// The model holds R[0..count) with `total`, its page R[index], linked; the nav is Home with the card screen up.
static void rows(int count, int total, int index)
{
    pod_model_needs_on(&M, false, false);   // a fresh list: no send, Again, line or text left from the last check
    pod_model_needs_on(&M, true, true);
    pod_model_needs(&M, R, count, total, 1000);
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
// ✕ is its own action (#5179), drawn for the page's row: never the Max's set-aside.
static bool x_is(const char *id, int index)
{
    const pod_hit_t *x = hit_of(POD_A_NEED_IGNORE);
    return hit_is(x, 612, 24, 84, 56) && !strcmp(x->id, id) && x->arg == index && !hit_of(POD_A_NEED_ASIDE);
}
static bool no_x(void) { return !hit_of(POD_A_NEED_IGNORE) && !hit_of(POD_A_NEED_ASIDE); }
// A text run in `font` and `rgb`, centred on x 360 and, by its middle, in the band y0..y1.
static bool centred(const ht_run_t *r, const ht_pro_font_t *font, unsigned rgb, int y0, int y1)
{
    if (!r || r->pro_font != font || r->fg != ht_rgb(rgb)) return false;
    const int mid = r->y + r->pro_height / 2;
    return abs(r->x + r->w / 2 - 360) <= 2 && mid > y0 && mid < y1;
}
static bool no_buttons(void)
{
    return !hit_of(POD_A_NEED_REPLY) && !hit_of(POD_A_NEED_CLARIFY) && !text_run("Reply") && !text_run("Clarify") && !text_run("Again");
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
    rows(2, 2, 0);
    draw_page();
    CHECK(S.background == ht_rgb(PH_AGENT_BG));
    // the hits, in this order: the letter and the name row, Reply, Clarify, then ✕ (scanned last to first: ✕ wins)
    CHECK(F.hit_count == 5);
    CHECK(F.hits[0].action == POD_A_NEED_OPEN && F.hits[1].action == POD_A_NEED_OPEN);
    CHECK(F.hits[2].action == POD_A_NEED_REPLY && F.hits[3].action == POD_A_NEED_CLARIFY && F.hits[4].action == POD_A_NEED_IGNORE);
    for (int i = 0; i < 5; i++) CHECK(!strcmp(F.hits[i].id, "n1") && F.hits[i].arg == 0);
    CHECK(hit_is(hit_of(POD_A_NEED_REPLY), 60, 604, 290, 84) && hit_is(hit_of(POD_A_NEED_CLARIFY), 370, 604, 290, 84));
    CHECK(x_is("n1", 0));
    CHECK(hit_is(&F.hits[0], 40, 100, 640, 1 * 46 + 56) || hit_is(&F.hits[1], 40, 100, 640, 1 * 46 + 56));   // the letter, one line
    CHECK(hit_is(&F.hits[0], 130, 24, 460, 56) || hit_is(&F.hits[1], 130, 24, 460, 56));                     // the name row
    // the buttons: Reply's 3 px green rim over #1D3320, Clarify's 2 px #47413C rim over #2C2826
    CHECK(rect_at(K_RECT_AA, 60, 604, 290, 84, 0x3EE05B) && rect_at(K_RECT_AA, 63, 607, 284, 78, 0x1D3320));
    CHECK(rect_at(K_RECT_AA, 370, 604, 290, 84, 0x47413C) && rect_at(K_RECT_AA, 372, 606, 286, 80, 0x2C2826));
    const ht_run_t *reply = text_run("Reply"), *clar = text_run("Clarify");
    CHECK(reply && reply->pro_font == &ph_sb_32 && reply->fg == ht_rgb(0x3EE05B) && abs(reply->x + reply->w / 2 - 205) <= 2);
    CHECK(clar && clar->pro_font == &ph_sb_32 && clar->fg == ht_rgb(0xEFE7DE) && abs(clar->x + clar->w / 2 - 515) <= 2);
    CHECK(reply->y + reply->pro_height / 2 > 604 && reply->y + reply->pro_height / 2 < 688);
    // ✕: a raised pill with a 2 px rim and a cross of two strokes in ink, inside the pill
    CHECK(rect_at(K_RECT_AA, 612, 24, 84, 56, 0x47413C) && rect_at(K_RECT_AA, 614, 26, 80, 52, 0x2C2826));
    int strokes = 0;
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == POD_TRI && S.runs[i].fg == ht_rgb(0xEFE7DE)) {
            const ht_rect_t b = ht_run_bounds(&S.runs[i]);
            CHECK(b.x >= 640 && b.x + b.w <= 668 && b.y >= 38 && b.y + b.h <= 66);
            strokes++;
        }
    CHECK(strokes == 4);
    // k/N above the buttons
    CHECK(centred(text_run("1/2"), &ph_sb_26, 0x8F8790, 546, 590));
    // the name row: the 44 px engine logo, 12 px, the name in ph_sb_32; centred as one on x 360, in y 24..80 (Q2)
    const ht_run_t *logo = logo_run(), *name = text_run("billing-migrate");
    CHECK(logo && logo->y == 30 && name && name->pro_font == &ph_sb_32 && name->fg == ht_rgb(PH_ROOM_INK));
    CHECK(name->x == logo->x + 44 + 12 && abs(logo->x + (44 + 12 + name->w) / 2 - 360) <= 2);
    CHECK(name->y + name->pro_height / 2 > 24 && name->y + name->pro_height / 2 < 80);
    // the letter from y 100 holds the row's line
    CHECK(paper() && paper()->y == 100 && paper()->fg == ht_rgb(PH_LETTER) && text_run("Map XBT to BTC tonight?"));
    CHECK(M.needs_lines == 1);

    // a long name is cut short of the row; no name: the agent's id
    snprintf(R[0].name, sizeof R[0].name, "%s", "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW");
    rows(2, 2, 0);
    draw_page();
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_sb_32 && S.runs[i].y < 80) CHECK(S.runs[i].w <= 460 - 44 - 12 && S.runs[i].x >= 130);
    R[0].name[0] = 0;
    rows(2, 2, 0);
    draw_page();
    CHECK(text_run("a1"));

    // no name and no engine, its agent held: the agent's name and its engine's logo (Codex's, as R[1]'s page draws it)
    rows(2, 2, 1);
    draw_page();
    const ht_run_t *codex = logo_run();
    const ht_pro_bitmap_t codex_logo = codex ? codex->bitmap : (ht_pro_bitmap_t){0};
    R[0].engine[0] = 0;
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "a1", "billing", "codex", "Mac");
    pod_model_agents_end(&M);
    rows(2, 2, 0);
    draw_page();
    const ht_run_t *held = logo_run();
    CHECK(codex && text_run("billing") && !text_run("a1") && held && held->bitmap.pixels == codex_logo.pixels && held->bitmap.asset == codex_logo.asset);
    pod_model_agents_begin(&M);   // the roster empty again for the pages after
    pod_model_agents_end(&M);
}

static void page_reply_alone(void)
{
    page_rows();
    rows(2, 2, 1);
    draw_page();
    CHECK(hit_is(hit_of(POD_A_NEED_REPLY), 215, 604, 290, 84) && !hit_of(POD_A_NEED_CLARIFY) && !text_run("Clarify"));
    CHECK(rect_at(K_RECT_AA, 215, 604, 290, 84, 0x3EE05B));
    const ht_run_t *reply = text_run("Reply");
    CHECK(reply && abs(reply->x + reply->w / 2 - 360) <= 2);
    CHECK(!strcmp(hit_of(POD_A_NEED_REPLY)->id, "n2") && hit_of(POD_A_NEED_REPLY)->arg == 1);
    CHECK(centred(text_run("2/2"), &ph_sb_26, 0x8F8790, 546, 590));
}

static void page_answer_in(void)
{
    page_rows();
    R[2] = row_of("n3", "a3", "deploy-web", "claude", 0, HT_NEED_CARD, "Ghostty", "Claude needs your permission to use Bash");
    rows(3, 3, 2);
    draw_page();
    CHECK(centred(text_run("Answer in Ghostty"), &ph_sb_32, 0x8F8790, 604, 688));   // Q3
    CHECK(no_buttons() && !text_run("Tap to open"));
    CHECK(F.hit_count == 3 && F.hits[2].action == POD_A_NEED_IGNORE && x_is("n3", 2));
}

static void page_tap_to_open(void)
{
    page_rows();
    R[2] = row_of("n4", "h4", "harness-pane", "claude", 0, HT_NEED_PANE, "Harness", "Which branch should I base it on?");
    rows(3, 3, 2);
    draw_page();
    CHECK(centred(text_run("Tap to open"), &ph_sb_32, 0x8F8790, 604, 688));   // Q3
    CHECK(no_buttons() && !text_run("Answer in Harness"));
}

static void page_proceeding(void)
{
    page_rows();
    R[2] = row_of("n5", "a5", "night-build", "claude", 0, HT_NEED_CARD, "", "Going on with the build; nothing to answer.");
    rows(3, 3, 2);
    CHECK(ht_need_proceeds(&M.needs.row[2]));
    draw_page();
    CHECK(no_buttons() && !text_run("Tap to open"));
    for (int i = 0; i < S.count; i++) CHECK(S.runs[i].pro_kind != K_TEXT || strncmp(S.runs[i].text, "Answer in", 9));   // A2
    CHECK(F.hit_count == 3 && x_is("n5", 2) && hit_of(POD_A_NEED_OPEN));
}

static void page_one_row(void)
{
    page_rows();
    rows(1, 1, 0);
    draw_page();
    for (int i = 0; i < S.count; i++) CHECK(S.runs[i].pro_kind != K_TEXT || !strchr(S.runs[i].text, '/'));
    CHECK(hit_of(POD_A_NEED_REPLY) && hit_of(POD_A_NEED_CLARIFY));
}

static void page_total(void)
{
    for (int i = 0; i < 8; i++) {
        char id[8], agent[8];
        snprintf(id, sizeof id, "r%d", i);
        snprintf(agent, sizeof agent, "a%d", i);
        R[i] = row_of(id, agent, agent, "claude", HT_NEED_VOICE, HT_NEED_CARD, "Orca", "A question");
    }
    rows(8, 12, 2);
    draw_page();
    CHECK(centred(text_run("3/12"), &ph_sb_26, 0x8F8790, 546, 590));
    CHECK(!strcmp(hit_of(POD_A_NEED_REPLY)->id, "r2"));
}

static void page_line(void)
{
    page_rows();
    rows(2, 2, 0);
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
        if (r->pro_kind != K_TEXT || r->pro_font != &ph_sb_26 || r->y > 146) continue;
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
    rows(2, 2, 0);
    snprintf(M.needs.line_id, sizeof M.needs.line_id, "%s", "n1");
    for (int k = 0; k < 8; k++) {   // a few lead widths, so the cut lands on a space in some
        int len = snprintf(M.needs.line, sizeof M.needs.line, "%.*s", k, "WWWWWWWW");
        while (len + 2 < (int)sizeof M.needs.line) len += snprintf(M.needs.line + len, sizeof M.needs.line - (size_t)len, "a ");
        draw_page();
        int lines = 0;
        for (int i = 0; i < S.count; i++) {
            const ht_run_t *r = &S.runs[i];
            if (r->pro_kind != K_TEXT || r->pro_font != &ph_sb_26 || r->y > 146) continue;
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
    rows(2, 2, 0);
    pod_model_link(&M, false);
    draw_page();
    CHECK(paper()->fg == ht_rgb(PH_LETTER_OFF));
    CHECK(rect_at(K_RECT_AA, 60, 604, 290, 84, ph_mix(0x3EE05B, PH_AGENT_BG, 40)));
    CHECK(rect_at(K_RECT_AA, 63, 607, 284, 78, ph_mix(0x1D3320, PH_AGENT_BG, 40)));
    CHECK(rect_at(K_RECT_AA, 370, 604, 290, 84, ph_mix(0x47413C, PH_AGENT_BG, 40)));
    CHECK(rect_at(K_RECT_AA, 372, 606, 286, 80, ph_mix(0x2C2826, PH_AGENT_BG, 40)));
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
    rows(2, 2, 0);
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

static void page_whole_text(void)
{
    page_rows();
    rows(2, 2, 0);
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

static ht_scene_t S2;
static pod_out_frame_t F2;
static void page_reply_scene(void)
{
    page_rows();
    rows(2, 2, 0);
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
    pod_model_needs(&M, R, 0, 0, 6000);
    N.card.reply_sending = false;
    draw_page();
    CHECK(hit_of(POD_A_TALK) && no_x() && text_run("billing-migrate"));
    // the scene over with no row left: ✕ for no row
    N.card.replying = false;
    draw_page();
    CHECK(x_is("", 0) && F.hit_count == 1);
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
        rows(2, 2, 0);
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
    page_rows();
    rows(2, 2, 0);
    for (uint32_t now = 5000; now < 5600; now += 97) {
        CHECK(ph_need_next_ms(&N, &M, now) == 60000 && pod_view_next_ms(&N, &M, now) == 60000);
    }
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
}

// ---- the Needs mode's Inbox page (ph_needs_page) and its sent check (ph_needs_sent) ----
enum { LETTER_FOOT = 528, LINE_MID = 76 };   // the full-size letter's foot; the middle of the header's second line (y 60..92)
static void draw_needs_page(uint32_t now)
{
    memset(&F, 0, sizeof F);
    memset(&S, 0, sizeof S);
    ht_scene_clear(&S, ht_rgb(PH_GROUND));
    F.scene = &S;
    ph_needs_page(&F, &N, &M, now);
}
static const char *const INBOX_Q = "Skip the Windows tests for now?";
// R[0] api-review (Codex, Reply and Clarify) in `app` at `where`, 4 minutes old when its frame came at 1000 ms; R[1] a
// second page. The apps frame names vscode "VS Code" and orca "Orca". The nav is the Needs mode's: no Pets card up.
static void inbox_rows(const char *app, const char *where)
{
    R[0] = row_of("n1", "a1", "api-review", "codex", HT_NEED_VOICE | HT_NEED_CLARIFY, HT_NEED_CARD, where, INBOX_Q);
    snprintf(R[0].app, sizeof R[0].app, "%s", app);
    R[0].age_s = 240;
    R[0].got_ms = 1000;
    R[1] = row_of("n2", "a2", "fix-login", "claude", HT_NEED_VOICE, HT_NEED_CARD, "web-app", "Use the staging keys?");
    rows(2, 2, 0);
    N.card.up = false;
    static const pod_app_t apps[] = { {"vscode", "VS Code", 3, 1, 1}, {"orca", "Orca", 2, 0, 1} };
    pod_model_apps(&M, apps, 2, "vscode");
}
// The header's second line: the ph_rg_24 run whose middle is in y 60..92.
static const ht_run_t *header_line(void)
{
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind == K_TEXT && r->pro_font == &ph_rg_24 && r->y + r->pro_height / 2 > 60 && r->y + r->pro_height / 2 < 92) return r;
    }
    return NULL;
}
static const ht_run_t *image_of(int size)
{
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_IMAGE && S.runs[i].bitmap.width == size && S.runs[i].bitmap.height == size) return &S.runs[i];
    return NULL;
}
static int texts_of(const ht_pro_font_t *font)
{
    int k = 0;
    for (int i = 0; i < S.count; i++) k += S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == font;
    return k;
}

// The header row (spec "The Inbox pages", v7's head): the pet in a 72 px #2c2c2e circle at (28, 20) (drawn 1 px larger,
// under the rim) with a 3 px rim in the Needs you band's orange (D27) ringed over the pet, the name in ph_sb_32 white from
// x 118 on y 18..58; no ✕, mic or Talk button; the card's body under it.
static const ht_run_t *rim_ring(void)   // the ring centred on (64, 56), its band 36..39 px out
{
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        int16_t c[2]; uint16_t rw[2];
        memcpy(c, r->text, sizeof c);
        memcpy(rw, r->text + 4, sizeof rw);
        if (r->pro_kind == POD_ARC && c[0] == 64 * 16 && c[1] == 56 * 16 && rw[0] == 600 && rw[1] == 48 && r->fg == ht_rgb(PH_LETTER_BADGE)) return r;
    }
    return NULL;
}
static void needs_page_header(void)
{
    inbox_rows("vscode", "harness-api");
    draw_needs_page(1000);
    CHECK(S.background == ht_rgb(PH_AGENT_BG));
    const ht_run_t *rim = rim_ring(), *disc = rect_at(K_RECT_AA, 27, 19, 74, 74, 0x2C2C2E);
    CHECK(rim && disc && disc->radius == 37 && run_index(rim) > run_index(disc));
    const ht_run_t *name = text_run("api-review");
    CHECK(name && name->pro_font == &ph_sb_32 && name->fg == ht_rgb(0xFFFFFF) && name->x == 118);
    CHECK(name->y + name->pro_height / 2 > 18 && name->y + name->pro_height / 2 < 58);
    CHECK(run_index(name) > run_index(rim));
    // the pet: every run between the circle and the rim lies inside the circle's box
    CHECK(run_index(rim) > run_index(disc) + 1);
    for (int i = run_index(disc) + 1; i < run_index(rim); i++) {
        const ht_rect_t b = ht_run_bounds(&S.runs[i]);
        CHECK(b.x >= 28 && b.y >= 20 && b.x + b.w <= 100 && b.y + b.h <= 92);
    }
    // no ✕ (its hit, its pill), no Pets name row (its 44 px logo)
    CHECK(no_x() && !rect_at(K_RECT_AA, 612, 24, 84, 56, 0x47413C) && !logo_run());
    // the card's body: Reply and Clarify at y 604, k/N
    CHECK(hit_is(hit_of(POD_A_NEED_REPLY), 60, 604, 290, 84) && hit_is(hit_of(POD_A_NEED_CLARIFY), 370, 604, 290, 84));
    CHECK(!strcmp(hit_of(POD_A_NEED_REPLY)->id, "n1") && text_run("Reply") && text_run("Clarify"));
    CHECK(centred(text_run("1/2"), &ph_sb_26, 0x8F8790, 546, 590));
    // link down: the letter greys out and the pills dim, as the card's
    pod_model_link(&M, false);
    draw_needs_page(1000);
    CHECK(paper()->fg == ht_rgb(PH_LETTER_OFF) && !hit_of(POD_A_NEED_REPLY) && !hit_of(POD_A_NEED_CLARIFY));
    CHECK(text_run("Reply")->fg == ht_rgb(ph_mix(0x3EE05B, PH_AGENT_BG, 40)));
}

// full_letter_is_the_whole_window_for_one_line (D2): the letter is y 100..528 whatever the question's length; the line
// sits at its top, paper under it. pets_card_unchanged: the Pets card keeps min(lines × 46, window) + 56.
static void full_letter_is_the_whole_window_for_one_line(void)
{
    inbox_rows("vscode", "harness-api");
    draw_needs_page(1000);
    CHECK(paper() && paper()->y == 100 && paper()->pro_height == LETTER_FOOT - 100 && paper()->radius == 34);
    CHECK(text_run(INBOX_Q) && text_run(INBOX_Q)->y < 100 + PAD + HT_NEEDS_PITCH && M.needs_lines == 1);
    CHECK(!fade(true) && !fade(false));
    CHECK(rows_are(100 + PAD + HT_NEEDS_PITCH + 4, 80, PH_LETTER));   // paper under the one line
    CHECK(rows_are(LETTER_FOOT - PAD, PAD, PH_LETTER));               // down to the letter's foot
    CHECK(rows_are(LETTER_FOOT + 2, 14, PH_AGENT_BG));                // then black to k/N
    const pod_hit_t *open = hit_of(POD_A_NEED_OPEN);
    CHECK(hit_is(open, 40, 100, 640, LETTER_FOOT - 100) && !strcmp(open->id, "n1"));
    N.card.up = true;
    draw_page();
    CHECK(paper()->y == 100 && paper()->pro_height == HT_NEEDS_PITCH + 56);
}

// full_letter_under_the_line: the agent's line at y 100..146, the letter 146..528 (a 326 px window).
static void full_letter_under_the_line(void)
{
    inbox_rows("vscode", "harness-api");
    snprintf(M.needs.line_id, sizeof M.needs.line_id, "%s", "n1");
    snprintf(M.needs.line, sizeof M.needs.line, "%s", "Skipping leaves Windows red.");
    draw_needs_page(1000);
    CHECK(paper()->y == 146 && paper()->pro_height == LETTER_FOOT - 146);
    CHECK(centred(text_run("Skipping leaves Windows red."), &ph_sb_26, 0xEFE7DE, 100, 146));
    CHECK(rows_are(LETTER_FOOT - PAD, PAD, PH_LETTER) && rows_are(LETTER_FOOT + 2, 14, PH_AGENT_BG));
    CHECK(hit_is(hit_of(POD_A_NEED_OPEN), 40, 146, 640, LETTER_FOOT - 146));
}

// full_letter_scrolls_past_8_lines: a whole text longer than the window scrolls inside the same letter, with its fades.
static void full_letter_scrolls_past_8_lines(void)
{
    inbox_rows("vscode", "harness-api");
    char ask[2][16];
    CHECK(ht_need_texts_sync(&M.texts, &M.needs, true, 2000, ask) == 2 && ht_need_texts_land(&M.texts, "n1", LONG_TEXT));
    draw_needs_page(1000);
    const int n = ph_need_layout(LONG_TEXT, L, 48);
    CHECK(n > 8 && M.needs_lines == n && texts_of(&ph_rg_36) >= 8);   // the window's 8, and the 9th when 4 px of it are in
    CHECK(paper()->y == 100 && paper()->pro_height == LETTER_FOOT - 100 && fade(false) && !fade(true));
    M.needs.row[0].scroll = 9999;   // dragged to its end (the letter clamps it)
    draw_needs_page(1000);
    CHECK(paper()->y == 100 && paper()->pro_height == LETTER_FOOT - 100 && fade(true) && !fade(false));
    char last[HT_TEXT_BYTES];
    memcpy(last, LONG_TEXT + L[n - 1].at, L[n - 1].len);
    last[L[n - 1].len] = 0;
    CHECK(text_run(last));
}

// header_name_clips_before_692: a long name is cut with an ellipsis, its ink inside x 118..692.
static void header_name_clips_before_692(void)
{
    inbox_rows("vscode", "harness-api");
    snprintf(M.needs.row[0].name, sizeof M.needs.row[0].name, "%s", "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW");
    draw_needs_page(1000);
    const ht_run_t *name = NULL;
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_TEXT && S.runs[i].pro_font == &ph_sb_32 && !strncmp(S.runs[i].text, "WWW", 3)) name = &S.runs[i];
    CHECK(name && name->x == 118 && name->x + ht_pro_width(&ph_sb_32, name->text) <= 692);
    CHECK(strstr(name->text, "\xe2\x80\xa6") && ht_pro_width(&ph_sb_32, name->text) > 692 - 118 - 60);   // cut where it must be, no sooner
}

// age_counts_on_from_receipt: the age is age_s + (now - got_ms) / 1000, as today's card formats it.
static void age_counts_on_from_receipt(void)
{
    inbox_rows("vscode", "VS Code");
    draw_needs_page(1000);
    CHECK(header_line() && !strcmp(header_line()->text, "VS Code \xc2\xb7 4m"));
    draw_needs_page(1000 + 59000);
    CHECK(!strcmp(header_line()->text, "VS Code \xc2\xb7 4m"));
    draw_needs_page(1000 + 60000);
    CHECK(!strcmp(header_line()->text, "VS Code \xc2\xb7 5m"));
    M.needs.row[0].age_s = 3590;
    draw_needs_page(1000 + 10000);
    CHECK(!strcmp(header_line()->text, "VS Code \xc2\xb7 1h"));
    M.needs.row[0].age_s = 0;
    draw_needs_page(1000);
    CHECK(!strcmp(header_line()->text, "VS Code \xc2\xb7 now"));
}

// header_app_drops_where_that_repeats_it (D15): the 26 px app icon at x 118, then "app · place · age" in ph_rg_24 #8e8e93,
// both on the line y 60..92; the place is left out when it is the app's name.
static void header_app_drops_where_that_repeats_it(void)
{
    const pod_app_style_t *vs = pod_app_style("vscode");
    CHECK(vs && vs->icon26);
    inbox_rows("vscode", "VS Code");
    draw_needs_page(1000);
    const ht_run_t *line = header_line(), *icon = image_of(26);
    CHECK(line && !strcmp(line->text, "VS Code \xc2\xb7 4m") && line->fg == ht_rgb(0x8E8E93));
    CHECK(icon && icon->bitmap.pixels == vs->icon26->rgb565 && icon->x == 118 && abs(icon->y + 13 - LINE_MID) <= 1);
    CHECK(line->x == 118 + 26 + 10 && abs(line->y + line->pro_height / 2 - LINE_MID) <= 3);
    inbox_rows("vscode", "api");
    draw_needs_page(1000);
    CHECK(!strcmp(header_line()->text, "VS Code \xc2\xb7 api \xc2\xb7 4m") && image_of(26));
    inbox_rows("vscode", "");   // an empty place and its " · " are left out
    draw_needs_page(1000);
    CHECK(!strcmp(header_line()->text, "VS Code \xc2\xb7 4m"));
}

// header_without_app_is_place_and_age: no app, or one the apps frame does not name: "place · age" and no icon.
static void header_without_app_is_place_and_age(void)
{
    static const char *const unknown[] = { "", "rex" };
    for (int k = 0; k < 2; k++) {
        inbox_rows(unknown[k], "api");
        draw_needs_page(1000);
        CHECK(header_line() && !strcmp(header_line()->text, "api \xc2\xb7 4m") && header_line()->x == 118 && !image_of(26));
    }
    inbox_rows("", "");
    draw_needs_page(1000);
    CHECK(!strcmp(header_line()->text, "4m") && !image_of(26));
}

// While its Reply records or sends: today's listening scene alone, as the card's.
static void needs_page_replying(void)
{
    inbox_rows("vscode", "harness-api");
    N.card.replying = true;
    N.card.reply_ms = 1000;
    snprintf(N.card.reply_engine, sizeof N.card.reply_engine, "%s", "codex");
    snprintf(N.card.reply_name, sizeof N.card.reply_name, "%s", "api-review");
    draw_needs_page(5000);
    memset(&F2, 0, sizeof F2);
    memset(&S2, 0, sizeof S2);
    ht_scene_clear(&S2, ht_rgb(PH_GROUND));
    F2.scene = &S2;
    ph_talk_scene(&F2, "codex", "api-review", false, 1000, 5000);
    CHECK(S.count > 0 && S.count == S2.count && !memcmp(S.runs, S2.runs, sizeof S.runs[0] * S.count));
    CHECK(F.hit_count == F2.hit_count && hits_same(F.hits, F2.hits, F.hit_count));
    N.card.replying = false;
}

// The sent check (D18, v7's sentMark): a white circle 160 px across at (280, 280) holding a black check 90 px across
// (ph_check), on black, no hits; it holds 900 ms.
static void needs_sent(void)
{
    memset(&F, 0, sizeof F);
    memset(&S, 0, sizeof S);
    ht_scene_clear(&S, ht_rgb(PH_GROUND));
    F.scene = &S;
    ph_needs_sent(&F);
    CHECK(S.background == ht_rgb(PH_AGENT_BG) && F.hit_count == 0);
    const ht_run_t *disc = rect_at(K_RECT_AA, 280, 280, 160, 160, 0xFFFFFF);
    CHECK(disc && disc->radius == 80 && run_index(disc) == 0 && S.count == 1 + 7);
    for (int i = 1; i < S.count; i++) {
        const ht_rect_t b = ht_run_bounds(&S.runs[i]);
        CHECK(S.runs[i].fg == ht_rgb(0x000000) && b.x >= 360 - 47 && b.x + b.w <= 360 + 47 && b.y >= 360 - 47 && b.y + b.h <= 360 + 47);
    }
    CHECK(POD_SENT_MS == 900);
}

// header_shows_whole: nothing paints over the header's second line (the letter's covers reach 18 px above it, to y 82):
// its pixels on the page are the line's own over black. The same for the name.
static uint16_t alone_px[600 * 40], page_px[600 * 40];
static bool run_shows_whole(const ht_run_t *r)
{
    const ht_rect_t b = ht_run_bounds(r), box = { b.x, b.y, (int16_t)(b.w < 600 ? b.w : 600), (int16_t)(b.h < 40 ? b.h : 40) };
    for (int i = 0; i < 600 * 40; i++) alone_px[i] = page_px[i] = ht_rgb(PH_AGENT_BG);
    ht_pro_raster(r, box, alone_px);
    for (int i = 0; i < S.count; i++) ht_pro_raster(&S.runs[i], box, page_px);
    return !memcmp(alone_px, page_px, sizeof alone_px);
}
static void header_shows_whole(void)
{
    inbox_rows("vscode", "harness-api");
    draw_needs_page(1000);
    CHECK(header_line() && run_shows_whole(header_line()) && run_shows_whole(text_run("api-review")));
}

// header_pet_moves (the leader, 10:35Z: as v7's does): the pet plays its asking loop from the clock, and the page asks to
// be drawn again on the pet's beat; no pet, nothing moves (the age's minute is B8's dispatch). Replying: the scene's.
static uint16_t avatar_px[2][72 * 72];
static void avatar_at(uint32_t now, uint16_t *out)
{
    draw_needs_page(now);
    const ht_rect_t box = { 28, 20, 72, 72 };
    for (int i = 0; i < 72 * 72; i++) out[i] = ht_rgb(PH_AGENT_BG);
    for (int i = 0; i < S.count; i++) ht_pro_raster(&S.runs[i], box, out);
}
static void header_pet_moves(void)
{
    inbox_rows("vscode", "harness-api");   // api-review is Codex
    avatar_at(1000, avatar_px[0]);
    avatar_at(1000, avatar_px[1]);
    CHECK(!memcmp(avatar_px[0], avatar_px[1], sizeof avatar_px[0]));   // the same time, the same frame
    int moved = 0;
    for (uint32_t t = 1066; t < 2000; t += 66) {
        avatar_at(t, avatar_px[1]);
        moved += memcmp(avatar_px[0], avatar_px[1], sizeof avatar_px[0]) != 0;
    }
    CHECK(moved > 0);
    for (uint32_t now = 1000; now < 2000; now += 37) {
        const uint32_t want = pod_pet_next_beat_ms("codex", POD_SCENE_ASK, now, 0);
        CHECK(want >= 1 && want <= POD_PH_ANIM_MS && ph_needs_page_next_ms(&N, &M, now) == want);
    }
    snprintf(M.needs.row[0].engine, sizeof M.needs.row[0].engine, "%s", "cursor");   // no pet: its logo holds still
    CHECK(ph_needs_page_next_ms(&N, &M, 1000) == 60000);
    N.card.replying = true;
    N.card.reply_ms = 1000;
    snprintf(N.card.reply_engine, sizeof N.card.reply_engine, "%s", "codex");
    snprintf(N.card.reply_name, sizeof N.card.reply_name, "%s", "api-review");
    CHECK(ph_needs_page_next_ms(&N, &M, 5010) == ph_talk_scene_next_ms("codex", "api-review", false, 1000, 5010));
    N.card.replying = false;
}

// header_rim_stays_whole (v7 clips the pet to its circle): Claude's raised hand reaches past the circle, yet every pixel of
// the 3 px rim (its band 36..39 px from the circle's middle, (64, 56), less its anti-aliased edges) is the rim's colour, in
// every frame of the asking loop; and some frame's hand does reach into the band, so the loop is the one that tests it.
enum { RIM_CX = 64, RIM_CY = 56, RIM_BOX = 80, RIM_BOX_X = RIM_CX - RIM_BOX / 2, RIM_BOX_Y = RIM_CY - RIM_BOX / 2 };
static uint16_t rim_px[RIM_BOX * RIM_BOX], pet_px[RIM_BOX * RIM_BOX];
static bool in_rim(int x, int y)   // the pixel's centre, in tenths of a px, 36.6..38.4 px out
{
    const int dx = (x - RIM_CX) * 10 + 5, dy = (y - RIM_CY) * 10 + 5, d2 = dx * dx + dy * dy;
    return d2 >= 366 * 366 && d2 <= 384 * 384;
}
static void header_rim_stays_whole(void)
{
    inbox_rows("vscode", "harness-api");
    snprintf(M.needs.row[0].engine, sizeof M.needs.row[0].engine, "%s", "claude");
    const ht_rect_t box = { RIM_BOX_X, RIM_BOX_Y, RIM_BOX, RIM_BOX };
    enum { UNSET = 0x0821 };   // a colour neither the rim, the circle, the ground nor the pet's ink draws
    int reached = 0, band = 0;
    for (uint32_t now = 0; now < 6000; now += 33) {
        draw_needs_page(now);
        for (int i = 0; i < RIM_BOX * RIM_BOX; i++) rim_px[i] = ht_rgb(PH_AGENT_BG), pet_px[i] = UNSET;
        for (int i = 0; i < S.count; i++) ht_pro_raster(&S.runs[i], box, rim_px);
        // the pet's own runs: after the circle, before the name, the rim's ring not among them
        const ht_run_t *name = text_run("api-review");
        int disc = -1;
        for (int i = 0; name && i < run_index(name); i++)
            if (S.runs[i].pro_kind == K_RECT_AA && S.runs[i].fg == ht_rgb(0x2C2C2E) && S.runs[i].x <= 28) disc = i;
        CHECK(name && disc >= 0);
        for (int i = disc + 1; i < run_index(name); i++)
            if (S.runs[i].pro_kind != POD_ARC) ht_pro_raster(&S.runs[i], box, pet_px);
        band = 0;
        bool hand = false;
        for (int y = 0; y < RIM_BOX; y++)
            for (int x = 0; x < RIM_BOX; x++) {
                if (!in_rim(RIM_BOX_X + x, RIM_BOX_Y + y)) continue;
                band++;
                hand |= pet_px[y * RIM_BOX + x] != UNSET;
                CHECK(rim_px[y * RIM_BOX + x] == ht_rgb(PH_LETTER_BADGE));
            }
        reached += hand;
    }
    CHECK(reached > 0 && band > 300);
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
    page_reply_alone();
    page_answer_in();
    page_tap_to_open();
    page_proceeding();
    page_one_row();
    page_total();
    page_line();
    page_line_cut_at_space();
    page_offline();
    page_again_sending();
    page_whole_text();
    page_reply_scene();
    card_over_stack();
    next_ms();
    needs_page_header();
    full_letter_is_the_whole_window_for_one_line();
    full_letter_under_the_line();
    full_letter_scrolls_past_8_lines();
    header_name_clips_before_692();
    age_counts_on_from_receipt();
    header_app_drops_where_that_repeats_it();
    header_without_app_is_place_and_age();
    needs_page_replying();
    needs_sent();
    header_pet_moves();
    header_shows_whole();
    header_rim_stays_whole();
    printf("test_ph_need: %d checks passed\n", checks);
    return 0;
}
