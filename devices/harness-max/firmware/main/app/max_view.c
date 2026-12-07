#include "max_view.h"

#include <ctype.h>
#include <stdio.h>
#include <string.h>

#include "max_app_icons.h"
#include "max_fonts.h"
#include "pod_pet.h"
#include "pod_view_shared.h"   // pod_wrap; through pod_view.h, pod_agent_secs, pod_agent_timer_ms and pod_fmt_age
#include "pro_canvas.h"

// v5's tokens.
#define GROUND 0x000000
#define INK 0xEAEAF0
#define DIM 0xADA6AD
#define FAINT 0x585863
#define LINE 0x16161C
#define LAVENDER 0xC6AAEF
#define DONE 0x0DBC79
#define WAIT 0xE5E510
#define FAIL 0xFF6B6B
#define NEEDS_FILL 0x1D1D05
#define SEPARATOR 0x1D1E25
#define OTHER_PAGE 0x3A3A44
#define TILE_BORDER 0x2A2A32
#define TILE_FILL 0x0B0B0E
#define MID "\xc2\xb7"   // the chip's middle dot

#define UNLINKED_TILE 120
#define UNLINKED_GAP 40
#define APP_X 40
#define APP_ICON_Y 104
#define APP_ICON 104
#define APP_NAME_Y 232
#define APP_NAME_W 220
#define COLUMN_LINE_X 272
#define RIGHT_LINE_X 1744
#define EMPTY_Y 200
#define COUNT_Y 296
#define APP_DOT_Y 356
#define APP_DOT 16
#define APP_DOT_STEP 26
#define CELL_X0 280
#define CELL_STEP 488
#define CELL 480
#define RAIL_H 8
#define SEPARATOR_DX 483   // from the cell's left, in the 8 px gap to the next
#define SEPARATOR_Y 32
#define SEPARATOR_H 416
#define PET_SIDE 112       // at zoom8 16, a 224 px square
#define PET_ZOOM8 16
#define FEET_Y 196
#define PET_ROOM 156       // v5: a pet, its "?" too, rises no higher than y 40, clear of the rail
#define MARK 72            // an engine with no pet: its logo, or the default mark
#define NAME_Y 214
#define NAME_INSET 24
#define NAME_W 432
#define DETAIL_Y 272
#define DETAIL_STEP 38
#define DETAIL_INSET 32
#define DETAIL_W 416
#define CHIP_Y 372
#define CHIP_H 60
#define CHIP_MAX 432
#define CHIP_DISC 14
#define CHIP_DISC_DX 26    // the border and the padding
#define CHIP_TEXT_DX 52    // the disc and the 12 px gap after it
#define CHIP_FRAME 104     // 2 + 24 + 14 + 12 before the text, 24 + 2 after
#define PAGE_DOT_X 1822
#define PAGE_DOT 18
#define PAGE_DOT_STEP 36
#define RING 32            // the wait ring's outer edge, radius 16; black inside it to radius 13
#define RING_GAP 26

static const char NOT_CONNECTED[] = "Not connected", NO_AGENTS[] = "No agents yet";

// By max_state_t: the rail, dot and chip colour, and the chip's word.
static const unsigned STATE_COLOUR[] = {[MAX_STATE_NEEDS] = WAIT, [MAX_STATE_WORKING] = LAVENDER,
                                        [MAX_STATE_FAILED] = FAIL, [MAX_STATE_DONE] = DONE,
                                        [MAX_STATE_RESTING] = FAINT, [MAX_STATE_OFFLINE] = FAINT};
static const char *const STATE_WORD[] = {[MAX_STATE_NEEDS] = "Needs you", [MAX_STATE_WORKING] = "Working",
                                         [MAX_STATE_FAILED] = "Failed", [MAX_STATE_DONE] = "Done",
                                         [MAX_STATE_RESTING] = "Resting", [MAX_STATE_OFFLINE] = "Offline"};

static uint32_t min_u32(uint32_t a, uint32_t b) { return a < b ? a : b; }

// The text drawn `width` wide (ht_pro_text adds the ellipsis), centred in left..left + width by the smaller of its own
// width and that.
static void centred(ht_scene_t *s, int left, int width, int y, const ht_pro_font_t *f, unsigned ink, const char *text)
{
    const int w = ht_pro_width(f, text);
    ht_pro_text(s, left + (width - (w < width ? w : width)) / 2, y, width, f, ht_rgb(ink), text);
}

// The Harness tile at side S: a rounded square in the border colour, its fill inset 2 px, and the "H" cell centred.
// The Pro's one-pixel stroke run cannot draw v5's 2 px inset border, so it is two rects.
static void harness_tile(ht_scene_t *s, int x, int y, int S, const ht_pro_font_t *h_face)
{
    const int radius = (24 * S + 50) / 100;   // v5's 24 % of the side, rounded
    ht_pro_rect_aa(s, x, y, S, S, radius, ht_rgb(TILE_BORDER));
    ht_pro_rect_aa(s, x + 2, y + 2, S - 4, S - 4, radius - 2, ht_rgb(TILE_FILL));
    const int hw = ht_pro_width(h_face, "H");
    ht_pro_text(s, x + (S - hw) / 2, y + (S - h_face->height) / 2, hw, h_face, ht_rgb(LAVENDER), "H");
}

static void unlinked(ht_scene_t *s)
{
    const int tw = ht_pro_width(&mx_sb_52, NOT_CONNECTED);
    const int x0 = (HT_WIDTH - (UNLINKED_TILE + UNLINKED_GAP + tw)) / 2;
    harness_tile(s, x0, (HT_HEIGHT - UNLINKED_TILE) / 2, UNLINKED_TILE, &mx_bd_50);
    // The text cell, not its ink, is centred: as the mockup's flex row centres the line box.
    ht_pro_text(s, x0 + UNLINKED_TILE + UNLINKED_GAP, (HT_HEIGHT - mx_sb_52.height) / 2, tw, &mx_sb_52, ht_rgb(DIM),
                NOT_CONNECTED);
}

static void app_column(ht_scene_t *s, const max_screen_t *screen)
{
    if (screen->app_id && !screen->app_id[0]) {
        harness_tile(s, APP_X, APP_ICON_Y, APP_ICON, &mx_bd_44);
    } else {
        // An app with no baked icon shows its name alone (PM decision 6 on the plan).
        const max_app_icon_t *icon = max_app_icon(screen->app_id);
        if (icon) {
            const ht_pro_bitmap_t b = {icon->rgb565, icon->alpha, icon->size, icon->size, 0, NULL};
            ht_pro_image(s, APP_X, APP_ICON_Y, &b);
        }
    }
    ht_pro_text(s, APP_X, APP_NAME_Y, APP_NAME_W, &mx_sb_46, ht_rgb(INK), screen->app_name);
    ht_pro_rect(s, COLUMN_LINE_X, 0, 2, HT_HEIGHT, 0, ht_rgb(LINE));
}

// "<Verb> · <clock>", the verb capitalised as the Pro draws it. A verb too long for the chip is cut on a character,
// with "...", so the clock always shows.
static void working_text(const pod_agent_t *a, uint32_t now_ms, char *out, size_t n)
{
    char verb[sizeof a->verb];
    pod_copy_str(verb, sizeof verb, a->verb[0] ? a->verb : STATE_WORD[MAX_STATE_WORKING]);
    verb[0] = (char)toupper((unsigned char)verb[0]);
    char clock[16];
    pod_fmt_elapsed(clock, sizeof clock, pod_agent_secs(a, now_ms));
    snprintf(out, n, "%s " MID " %s", verb, clock);
    size_t len = strlen(verb);
    while (len && ht_pro_width(&mx_sb_30, out) > CHIP_MAX - CHIP_FRAME) {
        do len--; while (len && ((unsigned char)verb[len] & 0xc0) == 0x80);
        snprintf(out, n, "%.*s... " MID " %s", (int)len, verb, clock);
    }
}

void max_view_chip_text(const max_screen_t *screen, int cell, uint32_t now_ms, char *out, size_t n)
{
    const pod_agent_t *a = screen->cell[cell];
    const max_state_t st = screen->cell_state[cell];
    if (st == MAX_STATE_WORKING) {
        working_text(a, now_ms, out, n);
        return;
    }
    if ((st == MAX_STATE_DONE || st == MAX_STATE_FAILED) && a->has_act) {
        const uint32_t since = now_ms - a->act_ms;
        char age[16];
        pod_fmt_age(age, sizeof age, (int32_t)since > 0 ? since / 1000 : 0);
        // Under a minute the age reads "now": the word stands alone.
        if (strcmp(age, "now")) {
            snprintf(out, n, "%s " MID " %s ago", STATE_WORD[st], age);
            return;
        }
    }
    snprintf(out, n, "%s", STATE_WORD[st]);
}

// The ms until the chip's age next reads differently (pod_fmt_age: "now", then minutes, hours, days); UINT32_MAX when
// the chip shows no age.
static uint32_t age_next_ms(const pod_agent_t *a, max_state_t st, uint32_t now_ms)
{
    if ((st != MAX_STATE_DONE && st != MAX_STATE_FAILED) || !a->has_act) return UINT32_MAX;
    const uint32_t since = (int32_t)(now_ms - a->act_ms) > 0 ? now_ms - a->act_ms : 0;
    const uint32_t unit = since < 3600000 ? 60000 : since < 86400000 ? 3600000 : 86400000;
    return unit - since % unit;
}

static pod_scene_t scene_of(const pod_agent_t *a, max_state_t st)
{
    switch (st) {
    case MAX_STATE_NEEDS: return POD_SCENE_ASK;   // at zoom8 16 it draws the pet's own "?" bubble (PM decision 2)
    case MAX_STATE_WORKING: return a->work_alt ? POD_SCENE_WORK_ALT : POD_SCENE_WORK;
    case MAX_STATE_DONE: return POD_SCENE_RELAX;
    default: return POD_SCENE_REST;   // Failed, Resting, Offline
    }
}

static const char *detail_of(const max_screen_t *screen, const pod_agent_t *a, max_state_t st)
{
    switch (st) {
    case MAX_STATE_NEEDS: {
        const char *q = pod_model_asks(screen->model, a);
        return q ? q : "";
    }
    case MAX_STATE_WORKING: return a->activity;
    case MAX_STATE_FAILED:
    case MAX_STATE_DONE: return a->recap_lines ? a->recap + a->line_at[0] : "";
    default: return "";
    }
}

static void chip(ht_scene_t *s, const max_screen_t *screen, int i, int cx, unsigned colour, uint32_t now_ms)
{
    char text[HT_TEXT_BYTES];
    max_view_chip_text(screen, i, now_ms, text, sizeof text);
    int tw = ht_pro_width(&mx_sb_30, text);
    if (tw > CHIP_MAX - CHIP_FRAME) tw = CHIP_MAX - CHIP_FRAME;   // ht_pro_text cuts it with an ellipsis
    const int w = CHIP_FRAME + tw, x = cx - w / 2;
    const uint16_t fill = ht_rgb(screen->cell_state[i] == MAX_STATE_NEEDS ? NEEDS_FILL : GROUND);
    // The Pro's one-pixel stroke run cannot draw v5's 2 px border, so it is two rects.
    ht_pro_rect_aa(s, x, CHIP_Y, w, CHIP_H, CHIP_H / 2, ht_pro_over(ht_rgb(colour), fill, 0x55));
    ht_pro_rect_aa(s, x + 2, CHIP_Y + 2, w - 4, CHIP_H - 4, CHIP_H / 2 - 2, fill);
    ht_pro_rect_aa(s, x + CHIP_DISC_DX, CHIP_Y + (CHIP_H - CHIP_DISC) / 2, CHIP_DISC, CHIP_DISC, CHIP_DISC / 2,
                   ht_rgb(colour));
    ht_pro_text(s, x + CHIP_TEXT_DX, CHIP_Y + (CHIP_H - mx_sb_30.height) / 2, tw, &mx_sb_30, ht_rgb(colour), text);
}

// Cell i: its rail, pet, name, detail and chip, and its hit. Returns the ms until it next changes.
static uint32_t draw_cell(ht_scene_t *s, const max_screen_t *screen, int i, uint32_t now_ms, max_hits_t *hits)
{
    const pod_agent_t *a = screen->cell[i];
    const max_state_t st = screen->cell_state[i];
    const int x = CELL_X0 + i * CELL_STEP, cx = x + CELL / 2;
    const unsigned colour = STATE_COLOUR[st];
    uint32_t next = UINT32_MAX;

    ht_pro_rect(s, x, 0, CELL, RAIL_H, 0, ht_rgb(colour));
    const pod_scene_t scene = scene_of(a, st);
    int side = PET_SIDE, ink = pod_pet_ink_h(a->engine, scene, side, PET_ZOOM8);
    if (ink > PET_ROOM) {
        // Too tall at 2x (Codex's HD pet, a tall scene): a smaller square, still at zoom8 16 so the "?" stays, fits
        // the room. The player zooms in steps, not in proportion to the side, so it steps down from the first guess.
        side = PET_SIDE * PET_ROOM / ink;
        while ((ink = pod_pet_ink_h(a->engine, scene, side, PET_ZOOM8)) > PET_ROOM && side > 1) side--;
    }
    if (ink) {
        // The player reads an age past int32 as 0, which would freeze the "?" bubble after 24.8 days up: the start
        // keeps only the clock's top bit, so the age stays below 2^31 (and is the clock itself before then).
        const uint32_t started = now_ms & 0x80000000u;
        pod_pet_draw(s, cx - side / 2, FEET_Y - ink / 2 - side / 2, side, a->engine, scene, now_ms, started, PET_ZOOM8);
        next = pod_pet_next_beat_ms(a->engine, scene, now_ms, started);
    } else if (!pod_logo_draw(s, cx - MARK / 2, FEET_Y - MARK, MARK, a->engine)) {
        // No pet and no logo: the Pro's default mark (PM decision 7). Either is still, so it sets no redraw time.
        pod_mark_default_big(s, cx - MARK / 2, FEET_Y - MARK, MARK, ht_rgb(GROUND));
    }

    centred(s, x + NAME_INSET, NAME_W, NAME_Y, &mx_sb_44, INK, a->name);
    char rows[2][POD_ROW_MAX];
    const char *detail = detail_of(screen, a, st);
    int n = pod_wrap(detail, &mx_rg_30, DETAIL_W, 2, rows);
    detail += strspn(detail, " \n");
    if (!n && *detail) {
        // pod_wrap drops a first word longer than a row's bytes (a long URL): one row of it, cut on a character.
        size_t len = strlen(detail);
        if (len > POD_ROW_MAX - 1) len = POD_ROW_MAX - 1;
        while (len && ((unsigned char)detail[len] & 0xc0) == 0x80) len--;
        memcpy(rows[0], detail, len);
        rows[0][len] = 0;
        n = 1;
    }
    for (int r = 0; r < n; r++)
        centred(s, x + DETAIL_INSET, DETAIL_W, DETAIL_Y + r * DETAIL_STEP, &mx_rg_30, DIM, rows[r]);
    chip(s, screen, i, cx, colour, now_ms);
    if (st == MAX_STATE_WORKING) next = min_u32(next, pod_agent_timer_ms(a, now_ms));
    next = min_u32(next, age_next_ms(a, st, now_ms));

    max_hit_t *h = &hits->hit[hits->n++];
    *h = (max_hit_t){.x = x, .y = 0, .w = CELL, .h = CELL};
    pod_copy_str(h->agent, sizeof h->agent, a->id);
    return next;
}

// The right column: its line, and with two or more pages a dot per page, a page that needs you ringed in wait.
static void page_dots(ht_scene_t *s, const max_screen_t *screen)
{
    ht_pro_rect(s, RIGHT_LINE_X, 0, 2, HT_HEIGHT, 0, ht_rgb(LINE));
    if (screen->pages < 2) return;
    const int pages = screen->pages < MAX_PAGES_MAX ? screen->pages : MAX_PAGES_MAX;
    const int top = HT_HEIGHT / 2 - (PAGE_DOT_STEP * (pages - 1) + PAGE_DOT) / 2;
    for (int p = 0; p < pages; p++) {
        const int y = top + p * PAGE_DOT_STEP;
        if (screen->asking_pages & (1u << p)) {
            ht_pro_rect_aa(s, PAGE_DOT_X - (RING - PAGE_DOT) / 2, y - (RING - PAGE_DOT) / 2, RING, RING, RING / 2,
                           ht_rgb(WAIT));
            ht_pro_rect_aa(s, PAGE_DOT_X - (RING_GAP - PAGE_DOT) / 2, y - (RING_GAP - PAGE_DOT) / 2, RING_GAP, RING_GAP,
                           RING_GAP / 2, ht_rgb(GROUND));
        }
        ht_pro_rect_aa(s, PAGE_DOT_X, y, PAGE_DOT, PAGE_DOT, PAGE_DOT / 2, ht_rgb(p == screen->page ? INK : OTHER_PAGE));
    }
}

// The app column's count and dots, the cells, the right column. Returns the ms until a cell next changes.
static uint32_t overview(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    char count[24];
    if (screen->agents == 1) snprintf(count, sizeof count, "1 agent");
    else snprintf(count, sizeof count, "%d agents", screen->agents);
    ht_pro_text(s, APP_X, COUNT_Y, APP_NAME_W, &mx_rg_30, ht_rgb(DIM), count);
    for (int i = 0; i < screen->dots && i < MAX_DOTS_MAX; i++)
        ht_pro_rect_aa(s, APP_X + i * APP_DOT_STEP, APP_DOT_Y, APP_DOT, APP_DOT, APP_DOT / 2,
                       ht_rgb(STATE_COLOUR[screen->dot[i]]));

    uint32_t next = UINT32_MAX;
    const int cells = screen->cells < MAX_PER_PAGE ? screen->cells : MAX_PER_PAGE;
    for (int i = 0; i < cells; i++) {
        if (i) ht_pro_rect(s, CELL_X0 + (i - 1) * CELL_STEP + SEPARATOR_DX, SEPARATOR_Y, 2, SEPARATOR_H, 0,
                           ht_rgb(SEPARATOR));
        next = min_u32(next, draw_cell(s, screen, i, now_ms, hits));
    }
    page_dots(s, screen);
    return next ? next : 1;
}

uint32_t max_view(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    ht_scene_clear(s, ht_rgb(GROUND));
    hits->n = 0;
    switch (screen->kind) {
    case MAX_SCREEN_UNLINKED:
        unlinked(s);
        break;
    case MAX_SCREEN_EMPTY: {
        app_column(s, screen);
        const int tw = ht_pro_width(&mx_sb_48, NO_AGENTS), span = RIGHT_LINE_X - COLUMN_LINE_X;
        ht_pro_text(s, COLUMN_LINE_X + (span - tw) / 2, EMPTY_Y, tw, &mx_sb_48, ht_rgb(DIM), NO_AGENTS);
        break;
    }
    case MAX_SCREEN_OVERVIEW:
        app_column(s, screen);
        return overview(s, screen, now_ms, hits);
    }
    return UINT32_MAX;   // nothing on Not connected or No agents yet moves
}

const char *max_view_hit(const max_hits_t *hits, int x, int y)
{
    for (int i = 0; i < hits->n; i++) {
        const max_hit_t *h = &hits->hit[i];
        if (x >= h->x && x < h->x + h->w && y >= h->y && y < h->y + h->h) return h->agent;
    }
    return NULL;
}
