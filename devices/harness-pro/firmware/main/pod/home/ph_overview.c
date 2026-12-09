// Pets Home: "cover cards" (the owner's mockup harness-pro-tabs-cards.html). One tab a page (the TABS frame's scroll is the tab): a 540 x 560 card
// at (90, 56) with a vertical gradient in the colours of the tab's main engine, the name on one line, the agent count in ph_num_230 with
// "agents" beside it, status pills (working with a 4-bar equaliser, asking with a pulsing dot, else "All done"), and a row of 72 px engine
// logos (asking first, then working, then done, the done ones faded) with a state dot under each; more than five agents show four and "+N".
// The neighbour tabs peek in at the sides, 86 % and faded toward the ground. No dots, bell, title or pets. One POD_A_ENTER_TAB hit over the
// card (arg = the tab, id = its id); none for a tab with 0 agents.
// Notices card (the owner's mockup, option B): while there are notices (pod_notice_count: the list the Notices screen shows) one more card comes FIRST,
// before every tab card, in the orange gradient #FF9A52 -> #9C3F10: "Notices", the count in ph_num_230 with "new" beside it and up to three rows (a 44 px engine
// logo and the notice's text, one line cut with an ellipsis). One POD_A_INBOX hit over it. It peeks beside the first tab card like any neighbour.
// Working card (the owner's mockup, option D): while an agent works one more card comes after Notices, before tab 0, in Codex's blue
// (the owner's pick): "Working" and the count in ph_bd_84, then up to three pets (their work scene, ink at most 128 px, feet on y 384) with the name and the
// elapsed time under each; the working agents newest first, three to a page (nav->work_page). One POD_A_FOLLOW hit over each pet.
// Paging: the TABS frame's scroll is the tab index, POD_HOME_NOTICES the Notices card (only while notices exist) and POD_HOME_WORKING the Working card (only
// while an agent works): the page list is pod_home_pages, so a card coming or going never moves the person to another tab: it only adds or drops a page before
// tab 0 (and when the card shown goes, Home settles on the next page to its right).
// Two levels while a window and another app have agents (pod_home_switch): level 1 lists the Harness card then the other apps' cards, with no
// pill; level 2 lists Harness's tabs with the Tabs | Apps pill (home_pill) under every page, the wordmark too, its Tabs cell filled.
// App cards (the pages POD_HOME_APP0 + k, Home listing apps): the tab card's body, drawn from the same card description, filled from the app's
// m->apps row: its own colours (pod_app_style) or the Pro's dark, its 72 px icon at the top right, no "All done" (a daemon without app cards sends
// no `working`), marks only for the app shown's agents. One POD_A_PICK_APP hit over the card (arg = the row in m->apps, id = the app id).
// The Harness card (POD_HOME_HARNESS, level 1): made from the tabs, since with a window the daemon's apps frame has no `harness` row. The Pro's
// dark, no icon, "Harness", every tab agent counted once with their working and asking pills, no "All done", no marks; shown also with 0 agents.
// One POD_A_HOME_TABS hit over it (arg 0, id POD_APP_HARNESS): level 2.
// Also here: the small helpers the other Pets screens share (the pet / logo art).
#include <stdio.h>
#include <string.h>

#include "pod/app_icons.h"
#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pod/pod_pet.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
enum {
    LOGO = 72, MARK = 72,
    CARD_X = 90, CARD_Y = 56, CARD_W = 540, CARD_H = 560, CARD_R = 48, PEEK_DX = 500, PEEK_PCT = 86, PEEK_FADE = 45,   // the owner's cover-card mockup
    NAME_X = 44, NAME_Y = 40, NAME_W = CARD_W - 2 * NAME_X, NUM_X = 38, NUM_TOP = 61, NUM_SIZE = 230, NUM_BASE = 291,   // NUM_BASE: the digits' baseline, 291 down the card
    LABEL_GAP = 16, NOTE_Y = 345, NOTE_PITCH = 66, NOTE_ROWS = 3, NOTE_LOGO = 44, NOTE_GAP = 18, PILL_Y = 345, PILL_H = 46, PILL_GAP = 12, PILL_PAD = 18, ICONS_Y = 448, ICON_PITCH = 98, DOT = 12, ICONS_MAX = 5
};

pod_scene_t ph_card_scene(const pod_model_t *m, const pod_agent_t *a)
{
    pod_state_t st = pod_model_eff(m, a);
    return st == POD_WORKING ? ph_work_scene(a) : st == POD_ASKING ? POD_SCENE_ASK : POD_SCENE_REST;
}


// An engine's art for `scene` centred on (cx, cy): its pet playing the scene in a side x side square, else its 72 px logo, else a ">_" outline on `fill`.
static void art_of(ht_scene_t *s, int cx, int cy, int side, const char *engine, pod_scene_t scene, unsigned fill, uint32_t now_ms)
{
    if (pod_pet_for(engine)) {
        pod_pet_draw(s, cx - side / 2, cy - side / 2, side, engine, scene, now_ms, 0, 8);
        return;
    }
    if (pod_logo_draw(s, cx - LOGO / 2, cy - LOGO / 2, LOGO, engine)) return;
    ht_pro_rect_aa_stroke(s, cx - MARK / 2, cy - MARK / 2, MARK, MARK, 16, C(0x8A909A), C(fill));
    int w = ht_pro_width(&ph_mono_26, ">_");
    ph_text(s, cx - w / 2, cy, w + 2, &ph_mono_26, PH_INK2, ">_");
}
void ph_card_art(ht_scene_t *s, int cx, int cy, int side, const pod_model_t *m, const pod_agent_t *a, unsigned fill, uint32_t now_ms)
{
    art_of(s, cx, cy, side, a->engine, ph_card_scene(m, a), fill, now_ms);   // the scene of its state (work, ask, rest), as the agent screen plays it
}


// What Home shows: the top frame's scroll (a TAB frame, which Pets never reaches, shows its own tab; one that is not a tab, such as an app's ring,
// Home's page), clamped to the page list (pod_home_pages): the tab index, the Harness card or an app page, POD_HOME_NOTICES / POD_HOME_WORKING for those cards,
// HOME_NONE with no page at all.
enum { HOME_NONE = -3 };
static int home_at(const pod_nav_t *nav, const pod_model_t *m)
{
    if (pod_home_pages(nav, m, NULL, 0) < 1) return HOME_NONE;
    const pod_frame_t *f = nav->depth ? &nav->stack[nav->depth - 1] : NULL;
    return pod_home_clamp(nav, m, !f ? 0 : f->view != POD_V_TAB ? f->scroll : f->tab >= 0 ? f->tab : nav->stack[0].scroll);
}

// The m->apps row of app page p, else -1.
static int app_row(const pod_model_t *m, int p)
{
    uint8_t row[POD_APPS_MAX];
    const int n = pod_home_app_cards(m, row, POD_APPS_MAX), k = p - POD_HOME_APP0;
    return k >= 0 && k < n ? row[k] : -1;
}

// The agents of tab t (panes that name a rostered agent) and how many of them work.
static int tab_agents(const pod_model_t *m, int t, int *working)
{
    int n = 0, w = 0;
    const pod_tab_t *tab = &m->tabs[t];
    for (int k = 0; k < tab->count && k < POD_PANES_MAX; k++)
        if (tab->agent[k] >= 0 && tab->agent[k] < m->agent_count) {
            n++;
            w += pod_model_eff(m, &m->agents[tab->agent[k]]) == POD_WORKING;
        }
    *working = w;
    return n;
}


static int tab_asking(const pod_model_t *m, int t)
{
    int n = 0;
    const pod_tab_t *tab = &m->tabs[t];
    for (int k = 0; k < tab->count && k < POD_PANES_MAX; k++)
        if (tab->agent[k] >= 0 && tab->agent[k] < m->agent_count && pod_model_eff(m, &m->agents[tab->agent[k]]) == POD_ASKING) n++;
    return n;
}

// The Harness card's numbers: the agents of every tab, each once (one agent can sit in two tabs), and how many of them work and ask.
static int harness_agents(const pod_model_t *m, int *working, int *asking)
{
    bool seen[POD_AGENTS_MAX] = {0};
    int n = 0, w = 0, q = 0;
    for (int t = 0; t < m->tab_count; t++)
        for (int k = 0; k < m->tabs[t].count && k < POD_PANES_MAX; k++) {
            const int ai = m->tabs[t].agent[k];
            if (ai < 0 || ai >= m->agent_count || seen[ai]) continue;
            seen[ai] = true;
            n++;
            const pod_state_t st = pod_model_eff(m, &m->agents[ai]);
            w += st == POD_WORKING;
            q += st == POD_ASKING;
        }
    *working = w;
    *asking = q;
    return n;
}

// What moves on Home: a working agent's equaliser, bob and an asking agent's pulse. Nothing else, so a still tab wakes once a second.
bool ph_home_brand(const pod_nav_t *nav, const pod_model_t *m) { return home_at(nav, m) == HOME_NONE; }

bool ph_home_moves(const pod_nav_t *nav, const pod_model_t *m)
{
    int t = home_at(nav, m), working = 0;
    if (t == HOME_NONE) return !m->linked;   // the first screen's shimmer and bar, only while waiting for the computer
    if (t == POD_HOME_WORKING) return true;   // the pets
    if (t == POD_HOME_HARNESS) {
        int asking = 0;
        harness_agents(m, &working, &asking);
        return working > 0 || asking > 0;
    }
    if (t >= POD_HOME_APP0) {   // an app card: its row's numbers drive the pills, its ring agents the marks (an older daemon's row has no `working`)
        const int row = app_row(m, t);
        if (row < 0) return false;
        if (m->apps[row].working > 0 || m->apps[row].waiting > 0) return true;
        const pod_agent_t *ring[POD_AGENTS_MAX];
        const int n = pod_app_agents(m, m->apps[row].id, ring, POD_AGENTS_MAX);
        for (int k = 0; k < n; k++) {
            const pod_state_t st = pod_model_eff(m, ring[k]);
            if (st == POD_WORKING || st == POD_ASKING) return true;
        }
        return false;
    }
    if (t < 0 || t >= m->tab_count) return false;   // the Notices card is still
    tab_agents(m, t, &working);
    return working > 0 || tab_asking(m, t) > 0;
}

uint32_t ph_home_next_ms(const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    return ph_home_moves(nav, m) ? POD_PH_ANIM_MS - now_ms % POD_PH_ANIM_MS : 1000;
}

// An engine's card colours.
void ph_engine_tint(const char *best, unsigned *c1, unsigned *c2)
{
    if (best && !strcmp(best, "codex")) { *c1 = PH_TINT_CODEX1; *c2 = PH_TINT_CODEX2; }
    else if (best && !strcmp(best, "claude")) { *c1 = PH_TINT_CLAUDE1; *c2 = PH_TINT_CLAUDE2; }
    else if (best && !strcmp(best, "muse")) { *c1 = PH_TINT_MUSE1; *c2 = PH_TINT_MUSE2; }
    else if (best && !strcmp(best, "kilo")) { *c1 = PH_TINT_KILO1; *c2 = PH_TINT_KILO2; }
    else { *c1 = PH_TINT_OTHER1; *c2 = PH_TINT_OTHER2; }
}

int ph_working_list(const pod_model_t *m, const pod_agent_t **out, int cap, uint32_t now_ms)
{
    int n = 0;
    for (int i = 0; i < m->agent_count && n < cap; i++) {
        const pod_agent_t *a = &m->agents[i];
        if (pod_model_eff(m, a) != POD_WORKING) continue;
        int k = n++;
        while (k > 0 && pod_agent_secs(a, now_ms) < pod_agent_secs(out[k - 1], now_ms)) { out[k] = out[k - 1]; k--; }   // insertion: newest turn (the least elapsed) first, a tie stays after (model order)
        out[k] = a;
    }
    return n;
}

void ph_working_tint(const pod_model_t *m, unsigned *c1, unsigned *c2)
{
    (void)m;   // the owner's pick: Codex's blue, whoever works
    ph_engine_tint("codex", c1, c2);
}

// The card's two colours by its main engine (the one with the most agents in the tab, a tie to the first in pane order).
static void tint(const pod_model_t *m, int t, unsigned *c1, unsigned *c2)
{
    const pod_tab_t *tab = &m->tabs[t];
    const char *best = NULL;
    int best_n = 0;
    for (int k = 0; k < tab->count && k < POD_PANES_MAX; k++) {
        if (tab->agent[k] < 0 || tab->agent[k] >= m->agent_count) continue;
        const char *e = m->agents[tab->agent[k]].engine;
        int n = 0;
        for (int j = 0; j < tab->count && j < POD_PANES_MAX; j++)
            if (tab->agent[j] >= 0 && tab->agent[j] < m->agent_count && !strcmp(m->agents[tab->agent[j]].engine, e)) n++;
        if (n > best_n) { best_n = n; best = e; }
    }
    if (best && !strcmp(best, "codex")) { *c1 = PH_TINT_CODEX1; *c2 = PH_TINT_CODEX2; }
    else if (best && !strcmp(best, "claude")) { *c1 = PH_TINT_CLAUDE1; *c2 = PH_TINT_CLAUDE2; }
    else if (best && !strcmp(best, "muse")) { *c1 = PH_TINT_MUSE1; *c2 = PH_TINT_MUSE2; }
    else if (best && !strcmp(best, "kilo")) { *c1 = PH_TINT_KILO1; *c2 = PH_TINT_KILO2; }
    else { *c1 = PH_TINT_OTHER1; *c2 = PH_TINT_OTHER2; }
}

// The characters ph_sb_48 bakes (gen_fonts.CONSOLE_CUT): a name with any other falls to the full 34 px face.
static bool name_fits_48(const char *t)
{
    for (; *t; t++) {
        unsigned char c = (unsigned char)*t;
        if (c >= 0x80) { if (!strncmp(t, "\xe2\x80\xa6", 3)) { t += 2; continue; } return false; }
        if (!(c == ' ' || c == '.' || c == '-' || c == '+' || c == '_' || (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'))) return false;
    }
    return true;
}

// The name on one line: control characters as spaces, "Untitled" when empty, cut with an ellipsis to fit `w`. Returns the face (`face`, else ph_sb_48 or ph_sb_34).
static const ht_pro_font_t *shown_name(char *out, size_t n, const char *name, int w, const ht_pro_font_t *face)
{
    snprintf(out, n, "%s", name);
    for (char *p = out; *p; p++) if (*p == '\n' || *p == '\r' || *p == '\t') *p = ' ';
    if (!out[strspn(out, " ")]) snprintf(out, n, "Untitled");
    const ht_pro_font_t *font = face ? face : name_fits_48(out) ? &ph_sb_48 : &ph_sb_34;
    if (ht_pro_width(font, out) > w) {
        size_t len = strlen(out);
        do {
            do len--; while (len > 0 && ((unsigned char)out[len] & 0xC0) == 0x80);   // back one whole character
            snprintf(out + len, n - len, "\xe2\x80\xa6");
        } while (len > 0 && ht_pro_width(font, out) > w);
    }
    return font;
}

static int tri(uint32_t t, uint32_t period)   // 0..100
{
    uint32_t p = t % period, half = period / 2;
    return (int)((p < half ? p : period - p) * 100 / half);
}

// A text run whose baseline sits at `base` (the cell's baseline is 1/1.375 of its height down).
static void on_baseline(ht_scene_t *s, int x, int base, const ht_pro_font_t *f, unsigned rgb, const char *t)
{
    ht_pro_text(s, x, base - f->height * 8 / 11, ht_pro_width(f, t) + 2, f, C(rgb), t);
}

// The first screen (mockup harness-pro-boot.html, option 5 "Shimmer"): the round dial's wordmark, larger, on its own navy ground, with a
// light sweeping across the letters and a sliding pill in a short track. Shown for Home with no page (pod_home_pages): unlinked, as the round
// dial's Home while not connected (the tabs stay for the link back), before the first swarms of a link, or a machine with none. No hits but
// the pill's two while it shows (level 2: pod_home_switch and Home listing the tabs).
// The light and the bar show only while unlinked: they read as "waiting for the computer", so a Pro linked with nothing to show draws the
// letters still in the plain ink and no track (owner, 2026-12-07). Unlinked it moves, so Home wakes on the 66 ms beat (ph_home_moves).
// Unlinked, the animation alone never says why nothing comes: pro_cable's hint (the round dial's wordmark line) is one muted line centred under
// the track, "Check the USB cable." with no USB host, "Open Harness on your computer." once a host has gone 5 s with no welcome.
// Geometry is the mockup's 720 px screen: word box top 300, 84 px, line-height 1 (baseline 373), letter-spacing -0.02em; track 260,430 200x6.
enum { BR_BG = 0x0E1B2C, BR_INK = 0xF2F7FC, BR_LIGHT = 0x9CC6FF, BR_TRACK = 0x1B2A3D, BR_PILL = 0x5F8FD6,
       BR_BASE = 373, BR_SPACE_X100 = 168, BR_SHINE_MS = 2400, BR_SLIDE_MS = 1400,
       BR_BAR_X = 260, BR_BAR_Y = 430, BR_BAR_W = 200, BR_BAR_H = 6, BR_PILL_W = 70, BR_HINT_Y = 490 };

const char *ph_link_hint_line(pod_link_hint_t hint)
{
    return hint == POD_HINT_NO_COMPUTER ? "Check the USB cable." : hint == POD_HINT_OPEN_APP ? "Open Harness on your computer." : NULL;
}

// Each letter is its own text run in one solid colour, so a frame damages only the letters whose colour changed plus the pill's old and new
// place. The band is the mockup's gradient: 3x the word wide, the highlight at its middle, easing back to the ink over a tenth of it each side
// (0.3 word widths), its centre running linearly from -0.5 to 2.5 word widths every 2.4 s (left to right). The 100deg slant is dropped.
static void wordmark(ht_scene_t *s, bool moving, pod_link_hint_t hint, uint32_t now_ms)
{
    static const char word[] = "Harness";
    const int n = (int)sizeof word - 1;
    int total = ht_pro_width(&ph_bd_84, word) - (n * BR_SPACE_X100 + 50) / 100;
    const int x0 = (POD_W - total) / 2;
    s->background = C(BR_BG);
    const int centre = -total / 2 + (int)((uint64_t)(now_ms % BR_SHINE_MS) * 3 * (uint64_t)total / BR_SHINE_MS);   // -0.5 .. 2.5 words
    const int reach = total * 3 / 10;
    for (int i = 0; i < n; i++) {
        char one[2] = {word[i], 0}, head[8];
        memcpy(head, word, (size_t)i); head[i] = 0;
        const int x = x0 + ht_pro_width(&ph_bd_84, head) - (i * BR_SPACE_X100 + 50) / 100, mid = x - x0 + ht_pro_width(&ph_bd_84, one) / 2;
        int d = mid - centre; if (d < 0) d = -d;
        const unsigned lit = !moving || d >= reach ? 0 : (unsigned)(100 - d * 100 / reach);
        on_baseline(s, x, BR_BASE, &ph_bd_84, ph_mix(BR_LIGHT, BR_INK, lit), one);
    }
    if (!moving) return;
    // The loading bar: a 70 px pill slides from -70 to 200 along the track (ease-in-out), clipped to it, every 1.4 s.
    ht_pro_rect_aa(s, BR_BAR_X, BR_BAR_Y, BR_BAR_W, BR_BAR_H, 3, C(BR_TRACK));
    const int t = (int)(now_ms % BR_SLIDE_MS * 1000 / BR_SLIDE_MS), e = t * t * (3000 - 2 * t) / 1000000;   // smoothstep, 0..1000
    const int px = -BR_PILL_W + (BR_BAR_W + BR_PILL_W) * e / 1000;
    const int a = px < 0 ? 0 : px, b = px + BR_PILL_W > BR_BAR_W ? BR_BAR_W : px + BR_PILL_W;
    if (b > a) ht_pro_rect_aa(s, BR_BAR_X + a, BR_BAR_Y, b - a, BR_BAR_H, b - a >= 6 ? 3 : (b - a) / 2, C(BR_PILL));
    const char *line = ph_link_hint_line(hint);
    if (!line) return;
    const int tw = ht_pro_width(&ph_rg_28, line);
    ph_text(s, (POD_W - tw) / 2, BR_HINT_Y, tw + 2, &ph_rg_28, PH_MUTED, line);
}

static int st_of(const pod_model_t *m, const pod_agent_t *a)
{
    pod_state_t st = pod_model_eff(m, a);
    return st == POD_ASKING ? 0 : st == POD_WORKING ? 1 : 2;
}

// An engine's logo in a 72 px slot at (x, y): its 72 px art, else (the pet engines bake no 72) the 44 px one centred in the slot. False without any.
static bool slot_logo(ht_scene_t *s, int x, int y, const char *engine, unsigned opacity)
{
    return pod_logo_draw_faded(s, x, y, LOGO, engine, opacity) || pod_logo_draw_faded(s, x + (LOGO - 44) / 2, y + (LOGO - 44) / 2, 44, engine, opacity);
}

// Four bars, 5 px wide 4 px apart, 30..100 % of 22 px, anchored at the bottom.
void ph_working_mark(ht_scene_t *s, int x, int bottom, unsigned rgb, uint32_t now_ms)
{
    static const int phase[4] = {0, -300, -600, -150};
    for (int i = 0; i < 4; i++) {
        int h = 22 * (30 + 70 * tri((uint32_t)((int)(now_ms % 1000u) + phase[i] + 1000), 1000) / 100) / 100;
        ht_pro_rect(s, x + i * 9, bottom - h, 5, h, 2, C(rgb));
    }
}

// One status pill at (x, y): fill (black 28 % over the card), a mark (equaliser, dot or none), the text. Returns its width.
static int pill(ht_scene_t *s, int x, int y, unsigned fill, int kind, unsigned ink, const char *text, uint32_t now_ms)
{
    const int mark = kind == 1 ? 32 : kind == 2 ? 11 : 0, tw = ht_pro_width(&ph_sb_22, text), w = PILL_PAD * 2 + (mark ? mark + 10 : 0) + tw;
    ht_pro_rect_aa(s, x, y, w, PILL_H, PILL_H / 2, C(fill));
    int tx = x + PILL_PAD;
    if (kind == 1) {
        ph_working_mark(s, tx, y + PILL_H / 2 + 11, ink, now_ms);
    } else if (kind == 2) {   // a dot that pulses between 25 and 100 %
        ht_pro_rect_aa(s, tx, y + PILL_H / 2 - 5, 11, 11, 5, C(ph_mix(ink, fill, 25 + 75 * (unsigned)tri(now_ms, 1200) / 100)));
    }
    ph_text(s, tx + (mark ? mark + 10 : 0), y + PILL_H / 2, tw + 2, &ph_sb_22, ink, text);
    return w;
}

// An engine's logo at exactly `size` (a baked one: 28, 36, 44 or 72), else a ">_" outline box of that size on `fill`.
void ph_engine_logo(ht_scene_t *s, int x, int y, int size, const char *engine, unsigned fill)
{
    if (engine && pod_logo_draw(s, x, y, size, engine)) return;
    ht_pro_rect_aa_stroke(s, x, y, size, size, size / 5, C(0x8A909A), C(fill));
    int w = ht_pro_width(&ph_mono_22, ">_");
    ph_text(s, x + (size - w) / 2, y + size / 2, w + 2, &ph_mono_22, PH_INK2, ">_");
}

// The Notices card (the owner's mockup harness-pro-notices-card.html, option A "a letter"): the only light card on Home, so it never reads as one more tab.
// Paper #F4EEE3 with two sheets stacked behind it (offset 12 and 24 px down-right), an orange envelope and "Notices" on top, the count in a round orange
// badge at the right, then up to three rows (a 44 px engine logo; the agent's name in brown over the notice's text, one line each, cut with an ellipsis)
// ruled apart, and "+N more · tap to read" (or "Tap to read") at the foot. A neighbour (full false) is the paper faded toward the ground and its name.
enum { LT_STACK = 12, LT_HEAD_CY = 78, LT_ENV_W = 46, LT_ENV_H = 34, LT_BADGE = 76, LT_LIST_Y = 140, LT_ROW = 112, LT_FOOT_CY = 520 };
static void envelope(ht_scene_t *s, int x, int y, unsigned ink, unsigned paper)
{
    ht_pro_rect_aa(s, x, y, LT_ENV_W, LT_ENV_H, 6, C(ink));
    ht_pro_rect_aa(s, x + 4, y + 4, LT_ENV_W - 8, LT_ENV_H - 8, 3, C(paper));
    const int l = (x + 6) * 16, r = (x + LT_ENV_W - 6) * 16, t = (y + 6) * 16, m = (x + LT_ENV_W / 2) * 16, v = (y + LT_ENV_H / 2 + 1) * 16, th = 5 * 16;
    pod_tri_inner(s, l, t, m, v, m, v + th, C(ink), 0);         // the flap's left stroke
    pod_tri_inner(s, l, t, l, t + th, m, v + th, C(ink), 0);
    pod_tri_inner(s, r, t, m, v + th, m, v, C(ink), 0);         // and its right one
    pod_tri_inner(s, r, t, r, t + th, m, v + th, C(ink), 0);
}
static void notices_card(pod_out_frame_t *f, const pod_model_t *m, int x, int y, int w, int h, int r, int fade, bool full)
{
    ht_scene_t *s = f->scene;
    unsigned paper = PH_LETTER;
    if (!full) {
        paper = ph_mix(paper, PH_HOME_BG, (unsigned)fade);
        ht_pro_rect_aa(s, x, y, w, h, r, C(paper));
        char name[CABLE_NAME_MAX + 4];
        const ht_pro_font_t *nf = shown_name(name, sizeof name, "Notices", NAME_W * PEEK_PCT / 100, &ph_sb_34);
        const int nx = x + NAME_X * PEEK_PCT / 100, nw = ht_pro_width(nf, name);
        if (nx < POD_W && nx + nw > 0) ht_pro_text(s, nx, y + 40 * PEEK_PCT / 100, nw + 2, nf, C(ph_mix(PH_LETTER_INK, paper, 70)), name);
        return;
    }
    // The sheets behind: only a d px sliver along the right and the bottom shows, so each is drawn as its three outer corners (2r squares, rounded; their
    // insides fall under the paper) and two straight slivers between them. Rounding is anti-aliased per pixel, so a full sheet would cost a card's worth.
    for (int k = 2; k >= 1; k--) {
        const int d = k * LT_STACK, sx = x + d, sy = y + d, c = 2 * r;
        const uint16_t ink = C(k == 2 ? PH_LETTER_BACK : PH_LETTER_MID);
        ht_pro_rect_aa(s, sx + w - c, sy, c, c, r, ink);            // top right
        ht_pro_rect_aa(s, sx + w - c, sy + h - c, c, c, r, ink);    // bottom right
        ht_pro_rect_aa(s, sx, sy + h - c, c, c, r, ink);            // bottom left
        ht_pro_rect(s, x + w, sy + r, d, h - c, 0, ink);            // the right sliver
        ht_pro_rect(s, sx + r, y + h, w - c, d, 0, ink);            // the bottom sliver
    }
    ht_pro_rect_aa(s, x, y, w, h, r, C(paper));
    envelope(s, x + NAME_X, y + LT_HEAD_CY - LT_ENV_H / 2, PH_LETTER_MARK, paper);
    ph_text(s, x + NAME_X + LT_ENV_W + 16, y + LT_HEAD_CY, 260, &ph_sb_48, PH_LETTER_INK, "Notices");
    const int count = pod_notice_count(m);
    char num[8];
    snprintf(num, sizeof num, "%d", count > 99 ? 99 : count);
    const int cw = ht_pro_width(&ph_sb_48, num), bw = cw + 36 > LT_BADGE ? cw + 36 : LT_BADGE, bx = x + w - NAME_X - bw;
    ht_pro_rect_aa(s, bx, y + LT_HEAD_CY - LT_BADGE / 2, bw, LT_BADGE, LT_BADGE / 2, C(PH_LETTER_BADGE));
    ph_text(s, bx + (bw - cw) / 2, y + LT_HEAD_CY + 2, cw + 2, &ph_sb_48, 0xFFFFFF, num);
    ph_notice_line_t line[NOTE_ROWS];
    const int n = ph_notices_top(m, NOTE_ROWS, line);
    const int tx = x + NAME_X + NOTE_LOGO + NOTE_GAP, tw = x + w - NAME_X - tx;
    for (int k = 0; k < n; k++) {
        const int ry = y + LT_LIST_Y + k * LT_ROW;
        if (k) ht_pro_rect(s, x + NAME_X, ry, w - 2 * NAME_X, 2, 0, C(PH_LETTER_RULE));
        ph_engine_logo(s, x + NAME_X, ry + LT_ROW / 2 - NOTE_LOGO / 2, NOTE_LOGO, line[k].engine, paper);
        const bool who = line[k].name && line[k].name[0];
        if (who) ph_text(s, tx, ry + 38, tw, &ph_sb_22, PH_LETTER_WHO, line[k].name);
        ph_text(s, tx, ry + (who ? 74 : LT_ROW / 2), tw, &ph_rg_24, PH_LETTER_INK, line[k].text);
    }
    char foot[40];
    if (count > n) snprintf(foot, sizeof foot, "+%d more \xc2\xb7 tap to read", count - n);
    else snprintf(foot, sizeof foot, "Tap to read");
    ph_text(s, x + NAME_X, y + LT_FOOT_CY, w - 2 * NAME_X, &ph_sb_22, PH_LETTER_MORE, foot);
}

// What a Home card shows, a tab's, the Harness card's or an app's: card() draws only from this, so all are one body.
typedef struct {
    const char *name;
    unsigned c1, c2;                          // the gradient's top and bottom, 0xRRGGBB
    int count, working, asking;
    bool done_pill;                           // "All done" when nobody works or asks: a tab only (an app's row may carry no `working`)
    const pod_agent_t *agent[POD_AGENTS_MAX]; // the marks' agents, in list order (card() puts asking, working, then done first)
    int agent_n;                              // all the Pro holds: "+N" counts from it
    const pod_app_icon_t *icon;               // top right, the name cut short of it; NULL: the name has the card's width
} card_t;

static void tab_card(const pod_model_t *m, int t, card_t *d)
{
    memset(d, 0, sizeof *d);
    tint(m, t, &d->c1, &d->c2);
    d->name = m->tabs[t].name;
    d->count = tab_agents(m, t, &d->working);
    d->asking = tab_asking(m, t);
    d->done_pill = true;
    for (int k = 0; k < m->tabs[t].count && k < POD_PANES_MAX; k++) {
        const int ai = m->tabs[t].agent[k];
        if (ai >= 0 && ai < m->agent_count) d->agent[d->agent_n++] = &m->agents[ai];
    }
}

// Item E's RGB565 widened to 0xRRGGBB (the top bits repeated into the low ones), so ph_mix and ht_rgb give it back exactly.
static unsigned rgb_of(uint16_t c)
{
    const unsigned r = c >> 11, g = c >> 5 & 63, b = c & 31;
    return (r << 3 | r >> 2) << 16 | (g << 2 | g >> 4) << 8 | (b << 3 | b >> 2);
}

static void app_card(const pod_model_t *m, int row, card_t *d)
{
    memset(d, 0, sizeof *d);
    const pod_app_t *a = &m->apps[row];
    const pod_app_style_t *st = pod_app_style(a->id);
    d->c1 = st ? rgb_of(st->card_top) : PH_RAISED;
    d->c2 = st ? rgb_of(st->card_bottom) : PH_GROUND;
    d->name = a->name;
    d->count = a->count;
    d->working = a->working;
    d->asking = a->waiting;
    d->agent_n = pod_app_agents(m, a->id, d->agent, POD_AGENTS_MAX);   // only the app shown has agents on the Pro
    d->icon = st ? st->icon72 : NULL;
}

static void harness_card(const pod_model_t *m, card_t *d)
{
    memset(d, 0, sizeof *d);   // no "All done", no marks, no icon
    d->c1 = PH_RAISED;
    d->c2 = PH_GROUND;
    d->name = "Harness";
    d->count = harness_agents(m, &d->working, &d->asking);
}

// The card of Home page p (a tab, the Harness card, or an app while Home lists apps); false for any other page.
static bool card_of(const pod_model_t *m, int p, card_t *d)
{
    if (p == POD_HOME_HARNESS) {
        harness_card(m, d);
        return true;
    }
    if (p >= POD_HOME_APP0) {
        const int row = app_row(m, p);
        if (row < 0) return false;
        app_card(m, row, d);
        return true;
    }
    if (p < 0 || p >= m->tab_count) return false;
    tab_card(m, p, d);
    return true;
}

// The card's content or, for a neighbour, only its gradient and name.
static void card(pod_out_frame_t *f, const pod_model_t *m, const card_t *d, int x, int y, int w, int h, int r, int fade, bool full, uint32_t now_ms)
{
    ht_scene_t *s = f->scene;
    unsigned c1 = d->c1, c2 = d->c2;
    if (fade) { c1 = ph_mix(c1, PH_HOME_BG, (unsigned)fade); c2 = ph_mix(c2, PH_HOME_BG, (unsigned)fade); }
    pod_grad_aa_dither(s, x, y, w, h, r, C(c1), C(c2));   // Pets only: no banding on the card
    char name[CABLE_NAME_MAX + 4];
    const int name_w = d->icon ? NAME_W - d->icon->size - LABEL_GAP : NAME_W;
    const ht_pro_font_t *nf = shown_name(name, sizeof name, d->name, full ? name_w : NAME_W * PEEK_PCT / 100, full ? NULL : &ph_sb_34);
    const int nx = x + (full ? NAME_X : NAME_X * PEEK_PCT / 100), nw = ht_pro_width(nf, name);
    if (!full) {   // a neighbour: the name only, faded (most of it is off the glass)
        if (nx < POD_W && nx + nw > 0) ht_pro_text(s, nx, y + 40 * PEEK_PCT / 100, nw + 2, nf, C(ph_mix(PH_CARD_INK, c1, 80)), name);
        return;
    }
    ph_text(s, nx, y + NAME_Y + nf->height / 2, name_w, nf, PH_CARD_INK, name);
    if (d->icon) {   // the name's NAME_X margin mirrored on the right and its top on the name's line, so name and icon read as one header row
        const ht_pro_bitmap_t b = {d->icon->rgb565, d->icon->alpha, d->icon->size, d->icon->size, 0, NULL};
        ht_pro_image(s, x + w - NAME_X - d->icon->size, y + NAME_Y, &b);
    }

    const int working = d->working, count = d->count, asking = d->asking;
    char num[8];
    snprintf(num, sizeof num, "%d", count);
    const int nw2 = ht_pro_width(&ph_num_230, num);
    ht_pro_text(s, x + NUM_X, y + NUM_TOP, nw2 + 2, &ph_num_230, C(PH_CARD_INK), num);
    on_baseline(s, x + NUM_X + nw2 + LABEL_GAP, y + NUM_BASE, &ph_sb_26, ph_mix(0xFFFFFF, ph_mix(c1, c2, 100 - NUM_BASE * 100 / h), 85), count == 1 ? "agent" : "agents");

    const unsigned fill = ph_mix(0x000000, ph_mix(c1, c2, 100 - (PILL_Y + PILL_H / 2) * 100 / h), 28);
    char txt[24];
    int px = x + NAME_X;
    if (working > 0) { snprintf(txt, sizeof txt, "%d working", working); px += pill(s, px, y + PILL_Y, fill, 1, PH_PILL_WORK, txt, now_ms) + PILL_GAP; }
    if (asking > 0) { snprintf(txt, sizeof txt, "%d asking", asking); px += pill(s, px, y + PILL_Y, fill, 2, PH_PILL_ASK, txt, now_ms) + PILL_GAP; }
    if (d->done_pill && !working && !asking) pill(s, px, y + PILL_Y, fill, 0, ph_mix(0xFFFFFF, fill, 80), "\xe2\x9c\x93 All done", now_ms);

    // the engine logos: asking, working, then done; more than five show four and "+N"
    const pod_agent_t *ord[POD_AGENTS_MAX];
    int n = 0;
    for (int pass = 0; pass < 3; pass++)
        for (int k = 0; k < d->agent_n; k++)
            if (st_of(m, d->agent[k]) == pass) ord[n++] = d->agent[k];
    const int shown = n > ICONS_MAX ? ICONS_MAX - 1 : n, iy = y + ICONS_Y;
    const unsigned bottom = ph_mix(c1, c2, 100 - (ICONS_Y + LOGO + 12) * 100 / h);
    for (int k = 0; k < shown; k++) {
        const int ix = x + NAME_X + k * ICON_PITCH, st = st_of(m, ord[k]);
        const int bob = st == 1 ? -6 * tri(now_ms, 1800) / 100 : 0;
        bool drawn = slot_logo(s, ix, iy + bob, ord[k]->engine, st == 2 ? 140 : 255);
        if (!drawn) {
            ht_pro_rect_aa_stroke(s, ix, iy + bob, MARK, MARK, 16, C(st == 2 ? ph_mix(0x8A909A, c1, 55) : 0x8A909A), C(c1));
            int gw = ht_pro_width(&ph_mono_26, ">_");
            ph_text(s, ix + MARK / 2 - gw / 2, iy + bob + MARK / 2, gw + 2, &ph_mono_26, PH_INK2, ">_");
        }
        unsigned dot = st == 1 ? 0x5FE08F : st == 0 ? ph_mix(0xFF9A52, bottom, 25 + 75 * (unsigned)tri(now_ms, 1200) / 100) : ph_mix(0xFFFFFF, bottom, 35);
        ht_pro_rect_aa(s, ix + LOGO / 2 - DOT / 2, iy + LOGO + 6, DOT, DOT, DOT / 2, C(dot));
    }
    if (n > ICONS_MAX) {
        char more[8];
        snprintf(more, sizeof more, "+%d", n - shown);
        const int mx = x + NAME_X + shown * ICON_PITCH;
        ph_text(s, mx, iy + LOGO / 2, ht_pro_width(&ph_sb_32, more) + 2, &ph_sb_32, ph_mix(0xFFFFFF, bottom, 80), more);
    }
}

// The Working card (see the header). A neighbour (full false) is the faded gradient and "Working", like a tab's.
enum { WK_TITLE_Y = 80, WK_SLOT_PITCH = 165, WK_FEET = 384, WK_INK = 128, WK_SIDE = WK_INK + 6, WK_NAME_Y = 422 - 7, WK_TIME_Y = 456 - 7,   // the mockup's tops are the glyphs' ink; a text run starts 7 px above that
       WK_NAME_W = 158, WK_PER_PAGE = 3, WK_SHADOW_H = 14, WK_HIT_Y = 200, WK_HIT_W = 150, WK_HIT_H = 280 };
// One row of up to three pets standing on a card, centred on it (one or two sit in the middle, not in the first slots), each with its shadow, feet on y + feet.
// Claude's work scenes are wide and draw small in a `side` square, so its square is twice as big (the owner's pick). The scenes are played for `now_ms`; a
// pet-less engine shows its logo on the same line. Each pet's centre is left in cx[k] for the text and the hit under it.
static void pet_at(ht_scene_t *s, int y, int h, unsigned c1, unsigned c2, int feet, int side0, int cx, const char *engine, pod_scene_t scene, uint32_t now_ms)
{
    const int side = !strcmp(engine, "claude") ? 2 * side0 : side0;
    const int ink = pod_pet_ink_h(engine, scene, side, 8);
    const int shw = (ink ? ink : LOGO) * 4 / 5;   // ponytail: the shadow follows the ink's height (the pets are about as wide as tall); a measured width if one ever looks off
    ht_pro_rect_aa(s, cx - shw / 2, y + feet - 6, shw, WK_SHADOW_H, WK_SHADOW_H / 2, C(ph_mix(0x000000, c2, 35)));
    const int cy = y + feet - (ink ? ink : LOGO) / 2;   // a pet-less engine: its logo, feet on the same line
    if (pod_pet_for(engine))   // the gradient is slow: its colour at the pet's centre is the ground, so each frame is resampled once (baked) and then copied
        pod_pet_draw_flat(s, cx - side / 2, cy - side / 2, side, engine, scene, now_ms, 0, ph_mix(c1, c2, (unsigned)((cy - y) * 100 / h)), 8);
    else art_of(s, cx, cy, side0, engine, scene, ph_mix(c1, c2, 60), now_ms);
}
static void pet_row(ht_scene_t *s, int x, int y, int w, int h, unsigned c1, unsigned c2, int feet, int side0, int shown, const char *const *engine, const pod_scene_t *scene, int *cx, uint32_t now_ms)
{
    for (int k = 0; k < shown; k++) {
        cx[k] = x + w / 2 + (2 * k - (shown - 1)) * WK_SLOT_PITCH / 2;
        pet_at(s, y, h, c1, c2, feet, side0, cx[k], engine[k], scene[k], now_ms);
    }
}

static void working_card(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, int x, int y, int w, int h, int r, int fade, bool full, uint32_t now_ms)
{
    ht_scene_t *s = f->scene;
    unsigned c1, c2;
    ph_working_tint(m, &c1, &c2);
    if (fade) { c1 = ph_mix(c1, PH_HOME_BG, (unsigned)fade); c2 = ph_mix(c2, PH_HOME_BG, (unsigned)fade); }
    pod_grad_aa_dither(s, x, y, w, h, r, C(c1), C(c2));
    if (!full) {
        const int nx = x + NAME_X * PEEK_PCT / 100, nw = ht_pro_width(&ph_sb_34, "Working");
        if (nx < POD_W && nx + nw > 0) ht_pro_text(s, nx, y + 40 * PEEK_PCT / 100, nw + 2, &ph_sb_34, C(ph_mix(PH_CARD_INK, c1, 80)), "Working");
        return;
    }
    const pod_agent_t *list[POD_AGENTS_MAX];
    const int n = ph_working_list(m, list, POD_AGENTS_MAX, now_ms), pages = (n + WK_PER_PAGE - 1) / WK_PER_PAGE;
    const int page = nav->work_page < pages ? nav->work_page : pages > 0 ? pages - 1 : 0;   // the working set may have shrunk since the person swiped
    char txt[CABLE_NAME_MAX + 4];
    ph_text(s, x + NAME_X, y + WK_TITLE_Y, 260, &ph_sb_48, PH_CARD_INK, "Working");
    snprintf(txt, sizeof txt, "%d", n);
    ph_text(s, x + 496 - ht_pro_width(&ph_bd_84, txt), y + WK_TITLE_Y, ht_pro_width(&ph_bd_84, txt) + 2, &ph_bd_84, PH_CARD_INK, txt);   // the count in the bold face (its digits are baked)
    const int shown = n - page * WK_PER_PAGE < WK_PER_PAGE ? n - page * WK_PER_PAGE : WK_PER_PAGE;
    const char *engine[WK_PER_PAGE] = {0};
    pod_scene_t scene[WK_PER_PAGE] = {0};
    int cx[WK_PER_PAGE] = {0};
    for (int k = 0; k < shown; k++) { engine[k] = list[page * WK_PER_PAGE + k]->engine; scene[k] = ph_card_scene(m, list[page * WK_PER_PAGE + k]); }
    pet_row(s, x, y, w, h, c1, c2, WK_FEET, WK_SIDE, shown, engine, scene, cx, now_ms);
    for (int k = 0; k < shown; k++) {
        const pod_agent_t *a = list[page * WK_PER_PAGE + k];
        shown_name(txt, sizeof txt, a->name, WK_NAME_W, &ph_sb_22);
        ht_pro_text(s, cx[k] - ht_pro_width(&ph_sb_22, txt) / 2, y + WK_NAME_Y, ht_pro_width(&ph_sb_22, txt) + 2, &ph_sb_22, C(PH_CARD_INK), txt);
        pod_fmt_elapsed(txt, sizeof txt, pod_agent_secs(a, now_ms));
        ht_pro_text(s, cx[k] - ht_pro_width(&ph_sb_22, txt) / 2, y + WK_TIME_Y, ht_pro_width(&ph_sb_22, txt) + 2, &ph_sb_22, C(PH_PILL_WORK), txt);
        pod_hit_add_id(f, cx[k] - WK_HIT_W / 2, y + WK_HIT_Y, WK_HIT_W, WK_HIT_H, POD_A_FOLLOW, (int)(a - m->agents), a->id);
    }
}

// A neighbour page of Home: the faded card of page p.
static void peek(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, int p, int x, int y, int w, int h, int r, uint32_t now_ms)
{
    if (p == POD_HOME_NOTICES) notices_card(f, m, x, y, w, h, r, PEEK_FADE, false);
    else if (p == POD_HOME_WORKING) working_card(f, nav, m, x, y, w, h, r, PEEK_FADE, false, now_ms);
    else {
        card_t d;
        if (card_of(m, p, &d)) card(f, m, &d, x, y, w, h, r, PEEK_FADE, false, now_ms);
    }
}

// The Tabs | Apps pill at Home's foot, on level 2 only: a 252 x 46 band, the Tabs cell filled (level 1 has none). The edge is two fills, as the
// canvas's stroke is 1 px. Its two hits are the halves of the band x 180..540, y 624..720, wider than the pill so a thumb at the glass's edge still lands.
enum { HP_X = 234, HP_Y = 640, HP_W = 252, HP_H = 46, HP_CELL = (HP_W - 8) / 2, HP_HIT_X = 180, HP_HIT_Y = 624, HP_HIT_W = 180, HP_HIT_H = 96 };
static void home_pill(pod_out_frame_t *f)
{
    ht_scene_t *s = f->scene;
    ht_pro_rect_aa(s, HP_X, HP_Y, HP_W, HP_H, HP_H / 2, C(PH_BORDER));
    ht_pro_rect_aa(s, HP_X + 2, HP_Y + 2, HP_W - 4, HP_H - 4, HP_H / 2 - 2, C(PH_GROUND));
    ht_pro_rect_aa(s, HP_X + 4, HP_Y + 4, HP_CELL, HP_H - 8, HP_H / 2 - 4, C(PH_TRACK));
    static const char *const label[2] = {"Tabs", "Apps"};
    for (int k = 0; k < 2; k++) {
        const int tw = ht_pro_width(&ph_sb_22, label[k]), cx = HP_X + 4 + k * HP_CELL + HP_CELL / 2;
        ph_text(s, cx - tw / 2, HP_Y + HP_H / 2, tw + 2, &ph_sb_22, k ? PH_MUTED : PH_INK, label[k]);
        pod_hit_add(f, HP_HIT_X + k * HP_HIT_W, HP_HIT_Y, HP_HIT_W, HP_HIT_H, k ? POD_A_HOME_APPS : POD_A_HOME_TABS, 0);
    }
}

// One page of Home: the wordmark, the Working or Notices card, or a tab's, the Harness or an app's card, each with its neighbours.
static void home_page(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    ht_scene_t *s = f->scene;
    const int t = home_at(nav, m);
    if (t == HOME_NONE) { wordmark(s, !m->linked, m->hint, now_ms); return; }
    const int pw = CARD_W * PEEK_PCT / 100, ph = CARD_H * PEEK_PCT / 100, py = CARD_Y + CARD_H / 2 - ph / 2;
    const int lx = CARD_X + CARD_W / 2 - PEEK_DX - pw / 2, rx = CARD_X + CARD_W / 2 + PEEK_DX - pw / 2, pr = CARD_R * PEEK_PCT / 100;
    // The page t's neighbours are the adjacent entries of the page list.
    int16_t pg[POD_HOME_PAGES_MAX];
    const int n = pod_home_pages(nav, m, pg, POD_HOME_PAGES_MAX);
    int at = 0;
    while (at < n - 1 && pg[at] < t) at++;
    const int prev = at > 0 ? pg[at - 1] : HOME_NONE, next = at + 1 < n ? pg[at + 1] : HOME_NONE;
    peek(f, nav, m, prev, lx, py, pw, ph, pr, now_ms);
    peek(f, nav, m, next, rx, py, pw, ph, pr, now_ms);
    if (t == POD_HOME_WORKING) {
        working_card(f, nav, m, CARD_X, CARD_Y, CARD_W, CARD_H, CARD_R, 0, true, now_ms);
        return;
    }
    if (t == POD_HOME_NOTICES) {
        notices_card(f, m, CARD_X, CARD_Y, CARD_W, CARD_H, CARD_R, 0, true);
        pod_hit_add(f, CARD_X, CARD_Y, CARD_W, CARD_H, POD_A_INBOX, 0);
        return;
    }
    card_t d;
    if (!card_of(m, t, &d)) return;
    card(f, m, &d, CARD_X, CARD_Y, CARD_W, CARD_H, CARD_R, 0, true, now_ms);
    if (t == POD_HOME_HARNESS) pod_hit_add_id(f, CARD_X, CARD_Y, CARD_W, CARD_H, POD_A_HOME_TABS, 0, POD_APP_HARNESS);
    else if (t >= POD_HOME_APP0) {   // every app card has agents (pod_home_app_cards)
        const int row = app_row(m, t);
        pod_hit_add_id(f, CARD_X, CARD_Y, CARD_W, CARD_H, POD_A_PICK_APP, row, m->apps[row].id);
    } else if (d.count > 0) pod_hit_add_id(f, CARD_X, CARD_Y, CARD_W, CARD_H, POD_A_ENTER_TAB, t, m->tabs[t].id);
}

void ph_view_home(pod_out_frame_t *f, const pod_nav_t *nav, pod_model_t *m, uint32_t now_ms)
{
    f->scene->background = C(PH_HOME_BG);
    home_page(f, nav, m, now_ms);
    if (pod_home_switch(m) && !pod_home_apps(nav, m)) home_pill(f);   // level 2, under every page, the wordmark too: Apps always leads back
}
