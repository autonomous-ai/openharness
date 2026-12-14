#include "max_view.h"

#include <ctype.h>
#include <stdio.h>
#include <string.h>

#include "max_app_icons.h"
#include "max_fonts.h"
#include "pod_calm.h"
#include "pod_card.h"   // pod_card_where
#include "pod_pet.h"
#include "pod_view_shared.h"   // pod_wrap; through pod_view.h, pod_agent_secs, pod_agent_timer_ms and pod_fmt_age
#include "pro_canvas.h"

// v5's tokens.
#define GROUND 0x000000
#define INK 0xEAEAF0
#define WORDS 0xEFE7DE
#define DIM 0xADA6AD
#define REST 0x9A9AA6
#define FAINT 0x585863
#define LINE 0x16161C
#define LAVENDER 0xC6AAEF
#define DONE 0x0DBC79
#define WAIT 0xE5E510
#define FAIL 0xFF6B6B
#define NEEDS_FILL 0x1D1D05
#define DONE_FILL 0x06231A   // frame 07: the Done page's chip
#define SEPARATOR 0x1D1E25
#define OTHER_PAGE 0x3A3A44
#define TILE_BORDER 0x2A2A32
#define TILE_FILL 0x0B0B0E
#define VOICE 0x00FF2F
#define TALK_BOX_FILL 0x061A0B
#define TALK_BOX_BORDER 0x0E4A1C
#define CARD 0x1C1E26
#define RIM 0x3D3F47
#define REPLY_FILL 0x0B2410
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

// An agent's page (spec section 4).
#define BACK_W 160         // the Back column, x 0..160
#define BACK_ICON 44       // v5's backCol(): the app's 72 px icon, top-left at (44, 268)
#define BACK_ICON_Y 268
#define BACK_ICON_SIZE 72
#define PAGE_X 160         // the rail and the page's hit, x 160..1744
#define PAGE_W 1584
#define PAGE_PET_X 340
#define PAGE_FEET 380
#define PAGE_PET_SIDE 150
#define PAGE_PET_ROOM 300
#define TEXT_X 560
#define TOP_W 860          // the name, spinner word and activity stop at x 1420, left of a short clock
#define WIDE_W 1150        // the steps, the settled text and the hint row stop at x 1710
#define NAME_TOP 44        // working
#define VERB_TOP 128
#define ACTIVITY_TOP 216
#define STEPS_TOP 284
#define STEP_GAP 36
#define STEPS_SHOWN 3
#define CLOCK_RIGHT 1720
#define CLOCK_TOP 120
#define CLOCK_GAP 40       // between a wide clock and the words beside it
#define SETTLED_TOP 40     // settled: the name and its chip
#define CHIP_GAP 28
#define CHIP_RIGHT 1720
#define TEXT_TOP 140
#define TEXT_STEP 48
#define TEXT_ROWS 4
#define HINT_Y 384
#define MIC_H 36
#define HINT_TEXT_X 604
#define HINT_TEXT_W 1106
#define NEXT_X 1744        // the next column: its 2 px line, then the hit from 1746
#define NEXT_W 176
#define NEXT_PET_X 1832
#define NEXT_FEET 250
#define NEXT_PET_SIDE 56
#define NEXT_PET_ROOM 112
#define NEXT_NAME_X 1756
#define NEXT_NAME_W 152
#define NEXT_NAME_Y 272

// Talk (spec section 5).
#define TALK_PET_X 196
#define TALK_FEET 400
#define TALK_NAME_X 420
#define TALK_NAME_Y 36
#define TALK_NAME_W 900
#define BOX_X 420
#define BOX_Y 176
#define BOX_W 1350
#define BOX_H 272
#define BOX_R 28
#define TALK_DOT_X 460
#define TALK_DOT_Y 226
#define TALK_DOT 20
#define TALK_WORD_X 496
#define TALK_WORD_Y 214
#define TALK_CLOCK_X 460
#define TALK_CLOCK_Y 290
#define WAVE_X 760
#define WAVE_PITCH2 35     // twice the bars' 17.5 px pitch
#define BAR_W 12
#define BAR_MIN 16
#define BAR_LEVEL 46       // px a level, 0..4
#define BAR_R 3
#define WAVE_MID 322
#define SEND_X 1500
#define SEND_Y 290
#define CLOSE_X 1800       // the ✕'s 96 px disc
#define CLOSE_Y 24
#define CLOSE 96
#define CLOSE_HIT_X 1784
#define CLOSE_HIT_H 144
#define MIC_W 30           // M2's mic glyph, 30 x 36, and the gap before the words after it
#define MIC_GAP 14

// The Needs you card (spec Part (b); v5's needs, choices and permission frames).
#define CARD_PET_X 168
#define CARD_FEET 360
#define CARD_PET_ROOM 300  // the pet, its "?" too, rises no higher than y 60
#define CARD_NAME_X 340
#define CARD_NAME_Y 40
#define CARD_NAME_W 620
#define CARD_ICON_Y 104    // the 44 px app icon at x 340, the app's name after it
#define CARD_APP_X 398
#define CARD_APP_Y 108
#define CARD_APP_W 560
#define LETTER_X 340
#define LETTER_W 940
#define LETTER_TOP 168     // under the daemon's line (or a Talk notice), the letter starts a pitch lower
#define LETTER_SHOW 4      // a line is drawn once 4 px of it are in the window (ph_need_text.c)
#define LETTER_FADE 28
#define BUTTON_X 1330
#define BUTTON_W 440
#define BUTTON_H 120
#define BUTTON_R 28
#define REPLY_Y 144
#define REPLY_ALONE_Y 200
#define CLARIFY_Y 288
#define DIM_PCT 40         // a button that takes no tap: every colour 40 % over the ground (ph_need.c)
#define ANSWER_Y 210
#define TAP_Y 264
#define KN_Y 424
#define OPEN_X 330         // the text opens the agent's app; with no buttons the whole card does
#define OPEN_Y 150
#define OPEN_W 960
#define OPEN_H 300
#define OPEN_ALL_W 1450
#define OPEN_ALL_H 330
// The bell column, while a card waits (v5's overview and empty-agents frames).
#define BELL_DISC_X 1776   // the 112 px disc: a 2 px rim round the card
#define BELL_DISC_Y 128
#define BELL_DISC 112
#define BELL_X 1806        // v5's 52 px bell, centred on the disc
#define BELL_Y 158
#define BELL_STEPS 8       // chords a curve of the bell
#define BADGE_X 1852       // the count's 48 px disc, over the bell's top right
#define BADGE_Y 112
#define BADGE 48
#define BELL_DOT_Y 352     // the page dots under the bell
#define BELL_DOT_Y4 340    // four of them: the fourth's wait ring ends at y 473, on the glass (PM decision (a))
#define BELL_DOTS 4        // decision 9: at most four, around the page shown
#define BELL_HIT_H 320

// The toast (v5's toast frame), over the Overview, No agents yet, an agent's page, Talk and Apps.
#define TOAST_X 960
#define TOAST_Y 332
#define TOAST_W 760
#define TOAST_H 124
#define TOAST_R 28
#define TOAST_EDGE 3
#define TOAST_PET_X 974    // the pet's 96 px black box
#define TOAST_PET_Y 346
#define TOAST_PET_BOX 96
#define TOAST_PET_R 24
#define TOAST_FEET 438
#define TOAST_PET_ROOM 88  // the pet rises no higher than y 350
// The toast's pet at 1x in its 96 px box: the same size as at zoom8 16 from 48 (no asking scene fits 2x there), but
// without the Agent room's "?" bubble. The bubble keeps its own size, so in this box it would cover the pet's face;
// v5's toast shows the pet alone, its "Needs you" chip beside it.
#define TOAST_PET_ZOOM8 8
#define TOAST_TEXT_X 1090
#define TOAST_NAME_Y 348
#define TOAST_NAME_W 380
#define TOAST_LINE_Y 400
#define TOAST_LINE_W 610
#define TOAST_CHIP_X 1478  // v5's smaller chip: 46 px, a 12 px disc, 16 px padding inside its 2 px border
#define TOAST_CHIP_Y 350
#define TOAST_CHIP_H 46
#define TOAST_CHIP_DISC 12
#define TOAST_CHIP_DISC_DX 18
#define TOAST_CHIP_TEXT_DX 42
#define TOAST_CHIP_FRAME 60

// Reply's Talk: the card's question quoted under the name (v5's talking frame).
#define QUOTE_X 420
#define QUOTE_Y 100
#define QUOTE_W 1300

// The update (M5's mockup, C1): the headline and status from x 200, the percent right-aligned to x 1720 as the working
// clock, one bar across 200..1720 under them (C3: a RIM track, the INK fill).
#define UPDATE_X0 200
#define UPDATE_X1 1720
#define UPDATE_HEAD_Y 135
#define UPDATE_STATUS_Y 211
#define UPDATE_PCT_Y 131   // the digits' and the "%"'s baselines are the status's
#define UPDATE_SIGN_Y 191
#define UPDATE_SIGN_GAP 6  // mx_sb_112 is cut to digits: the "%" is mx_sb_52's, this far after them
#define UPDATE_BAR_Y 315
#define UPDATE_BAR_H 16
// The notices' pill (C4), over any linked screen in one place: centred on the middle cell, over the chips' row.
#define NOTICE_CX 1008
#define NOTICE_Y 368
#define NOTICE_H 72
#define NOTICE_PAD 36
#define NOTICE_MIN_W 440   // wider than the widest chip, so no chip edge peeks out round it
#define NOTICE_RIM 2
// The Apps page (frame 09).
#define APPS_TITLE_X 40
#define APPS_TITLE_Y 40
#define APPS_TITLE_W 198
#define APPS_LINE_X 238    // Back's 2 px line; Back is the column left of it
#define APPS_CHEVRON_DX 8  // M2's Back chevron, at v5's (60, 180) here where the page draws it at (52, 150)
#define APPS_CHEVRON_DY 30
#define APPS_CARD_X0 256
#define APPS_CARD_STEP 276
#define APPS_CARD_Y 32
#define APPS_CARD_W 264
#define APPS_CARD_H 416
#define APPS_CARD_R 28
#define APPS_ICON_DX 80    // the 104 px icon, centred on the card
#define APPS_ICON_Y 64
#define APPS_INSET 16      // the name and the count: centred in the card's 232 px inside it
#define APPS_TEXT_W 232
#define APPS_NAME_Y 190
#define APPS_COUNT_Y 242
#define APPS_DOT_Y 300
#define APPS_DOT_GAP 10
#define SHOWN_Y 360        // the Shown pill: 52 px, 24 px padding inside its 2 px border, no disc
#define SHOWN_H 52
#define SHOWN_PAD 24

// needs.c's ht_needs_scroll_end and this view agree on the letter: every Max build sets these (test/run.sh, golden.sh,
// main/CMakeLists.txt), five lines of 48 px, four under a line.
_Static_assert(HT_NEEDS_PITCH == 48 && HT_NEEDS_WINDOW == 240 && HT_NEEDS_WINDOW_LINE == 192,
               "the Max's letter geometry");
// max_feed_recap_drag scrolls the recap's box by the rows this view draws.
_Static_assert(TEXT_STEP == MAX_RECAP_PITCH && TEXT_ROWS == MAX_RECAP_ROWS, "the Max's recap geometry");

static const char NOT_CONNECTED[] = "Not connected", NO_AGENTS[] = "No agents yet", TAP_TO_TALK[] = "Tap to talk",
                  LISTENING[] = "Listening", SENDING[] = "Sending", TAP_TO_SEND[] = "Tap to send", REPLY[] = "Reply",
                  AGAIN[] = "Again", CLARIFY[] = "Clarify", TAP_TO_OPEN[] = "Tap to open", APPS_TITLE[] = "Apps",
                  SHOWN[] = "Shown";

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

// ---- strokes ------------------------------------------------------------------------------------------------------
// The canvas has no lines, and pod_tri_inner refuses coordinates past 1023 px (pod_draw.c:647), which the Pro's 720 px
// glass never reaches and the Max's next column does. So a stroke is an alpha image, baked on its first frame: each
// pixel's coverage is its distance to the nearest segment across a one-pixel ramp centred on the edge (as pod_arc's),
// which makes the ends and the joins round. The images are static (20,676 bytes for the two chevrons, Talk's ✕ and the
// bell), drawn by the render task alone and never changed once baked, so an image run's pixels hold still for the
// damage pass. Segments and widths are in sixteenths of a px: the bell's curves fall between pixels.
#define P(v) ((v) * 16)
typedef struct {
    const int16_t (*seg)[4];  // x0 y0 x1 y1 of each segment, on the glass
    uint8_t segs, width;
    unsigned colour;
    int16_t x0, y0, w, h;     // the image's box: the segments' box grown by half the width and the ramp, rounded up
    uint16_t *px;
    uint8_t *alpha;
    bool baked;
} stroke_t;

// The Back chevron: 7 px ink strokes through (94, 158), (64, 190), (94, 222).
#define BACK_CHEVRON_W 38
#define BACK_CHEVRON_H 72
static uint16_t back_px[BACK_CHEVRON_W * BACK_CHEVRON_H];
static uint8_t back_alpha[BACK_CHEVRON_W * BACK_CHEVRON_H];
static const int16_t back_seg[][4] = {{P(94), P(158), P(64), P(190)}, {P(64), P(190), P(94), P(222)}};
static stroke_t back_chevron = {back_seg, 2, P(7), INK,
                                60, 154, BACK_CHEVRON_W, BACK_CHEVRON_H, back_px, back_alpha, false};
// The next column's chevron: 6 px rest strokes through (1822, 346), (1844, 370), (1822, 394).
#define NEXT_CHEVRON_W 30
#define NEXT_CHEVRON_H 56
static uint16_t next_px[NEXT_CHEVRON_W * NEXT_CHEVRON_H];
static uint8_t next_alpha[NEXT_CHEVRON_W * NEXT_CHEVRON_H];
static const int16_t next_seg[][4] = {{P(1822), P(346), P(1844), P(370)}, {P(1844), P(370), P(1822), P(394)}};
static stroke_t next_chevron = {next_seg, 2, P(6), REST,
                                1818, 342, NEXT_CHEVRON_W, NEXT_CHEVRON_H, next_px, next_alpha, false};
// Talk's ✕: 4 px ink strokes (1838, 62)-(1858, 82) and (1858, 62)-(1838, 82), crossing on the disc's centre.
#define CLOSE_CROSS 26
static uint16_t cross_px[CLOSE_CROSS * CLOSE_CROSS];
static uint8_t cross_alpha[CLOSE_CROSS * CLOSE_CROSS];
static const int16_t cross_seg[][4] = {{P(1838), P(62), P(1858), P(82)}, {P(1858), P(62), P(1838), P(82)}};
static stroke_t close_cross = {cross_seg, 2, P(4), INK,
                               1835, 59, CLOSE_CROSS, CLOSE_CROSS, cross_px, cross_alpha, false};
// The Inbox mode's Needs you tab's ⌄ (the Pro's band's path, M2 2 l6 6 6-6 in a 16 x 10 box, 3 px), baked at the
// origin and drawn where its count ends (max_view_chevron_down): pod_tri reaches no further than x 1023.
#define DOWN_W 16
#define DOWN_H 12
static uint16_t down_px[DOWN_W * DOWN_H];
static uint8_t down_alpha[DOWN_W * DOWN_H];
static const int16_t down_seg[][4] = {{P(2), P(2), P(8), P(8)}, {P(8), P(8), P(14), P(2)}};
static stroke_t down_chevron = {down_seg, 2, P(3), 0x1F1A14, 0, 0, DOWN_W, DOWN_H, down_px, down_alpha, false};
// The bell: v5's outline in 3.5 px ink, its curves BELL_STEPS chords each (bell_path), in a box from (1812, 162).
#define BELL_W 40
#define BELL_H 45
#define BELL_SEGS (3 * BELL_STEPS + 5)   // two cubics and the clapper's half circle; two sides, the lip and its ends
static int16_t bell_seg[BELL_SEGS][4];
static uint16_t bell_px[BELL_W * BELL_H];
static uint8_t bell_alpha[BELL_W * BELL_H];
static stroke_t bell = {(const int16_t (*)[4])bell_seg, 0, 56 /* 3.5 px */, INK,
                        1812, 162, BELL_W, BELL_H, bell_px, bell_alpha, false};

// The distance, in sixteenths of a px, from (px, py) to segment g, all in sixteenths.
static unsigned segment_distance(const int16_t g[4], int px, int py)
{
    const int64_t ax = g[0], ay = g[1], dx = g[2] - g[0], dy = g[3] - g[1];
    const int64_t vx = px - ax, vy = py - ay, along = vx * dx + vy * dy, len2 = dx * dx + dy * dy;
    int64_t d2;
    if (along <= 0) {
        d2 = vx * vx + vy * vy;
    } else if (along >= len2) {
        d2 = (vx - dx) * (vx - dx) + (vy - dy) * (vy - dy);
    } else {
        const int64_t cross = vx * dy - vy * dx;
        d2 = cross * cross / len2;
    }
    return ht_pro_isqrt((unsigned)d2);   // within a stroke's box, d2 is below 2^23
}

// A chord of the bell, from (x0, y0) to (x1, y1) in sixteenths of a px of v5's viewBox.
static void bell_line(int x0, int y0, int x1, int y1)
{
    int16_t *g = bell_seg[bell.segs++];
    g[0] = (int16_t)(P(BELL_X) + x0);
    g[1] = (int16_t)(P(BELL_Y) + y0);
    g[2] = (int16_t)(P(BELL_X) + x1);
    g[3] = (int16_t)(P(BELL_Y) + y1);
}

// The cubic from p[0] by p[1] and p[2] to p[3] (viewBox px), in BELL_STEPS chords.
static void bell_cubic(const int p[4][2])
{
    int x = P(p[0][0]), y = P(p[0][1]);
    for (int i = 1; i <= BELL_STEPS; i++) {
        const int a = BELL_STEPS - i, n3 = BELL_STEPS * BELL_STEPS * BELL_STEPS;
        int c[2];
        for (int k = 0; k < 2; k++)
            c[k] = (P(a * a * a * p[0][k] + 3 * a * a * i * p[1][k] + 3 * a * i * i * p[2][k] + i * i * i * p[3][k]) +
                    n3 / 2) / n3;
        bell_line(x, y, c[0], c[1]);
        x = c[0];
        y = c[1];
    }
}

// v5's BELL: "M26 7c-8 0-13 6-13 14v9l-4 6h34l-4-6v-9c0-8-5-14-13-14z", then the clapper "M21 41a5 5 0 0 0 10 0", the
// half circle under (26, 41).
static void bell_path(void)
{
    static const int left[4][2] = {{26, 7}, {18, 7}, {13, 13}, {13, 21}},
                     right[4][2] = {{39, 21}, {39, 13}, {34, 7}, {26, 7}};
    // cos and sin x 1000 at 22.5 degree steps from 0 to 180: the clapper from (31, 41) round its foot to (21, 41).
    static const int cs[BELL_STEPS + 1][2] = {{1000, 0},   {924, 383},  {707, 707},  {383, 924}, {0, 1000},
                                              {-383, 924}, {-707, 707}, {-924, 383}, {-1000, 0}};
    bell.segs = 0;
    bell_cubic(left);
    bell_line(P(13), P(21), P(13), P(30));
    bell_line(P(13), P(30), P(9), P(36));
    bell_line(P(9), P(36), P(43), P(36));
    bell_line(P(43), P(36), P(39), P(30));
    bell_line(P(39), P(30), P(39), P(21));
    bell_cubic(right);
    for (int i = 0; i < BELL_STEPS; i++)
        bell_line(P(26) + P(5) * cs[i][0] / 1000, P(41) + P(5) * cs[i][1] / 1000, P(26) + P(5) * cs[i + 1][0] / 1000,
                  P(41) + P(5) * cs[i + 1][1] / 1000);
}

// The stroke's image, dx, dy from where it was baked: the Apps page draws Back's chevron lower than the agent page.
static void stroke_at(ht_scene_t *s, stroke_t *k, int dx, int dy)
{
    if (!k->baked) {
        const uint16_t ink = ht_rgb(k->colour);
        for (int y = 0; y < k->h; y++)
            for (int x = 0; x < k->w; x++) {
                const int px = (k->x0 + x) * 16 + 8, py = (k->y0 + y) * 16 + 8;
                unsigned d = segment_distance(k->seg[0], px, py);
                for (int i = 1; i < k->segs; i++) {
                    const unsigned di = segment_distance(k->seg[i], px, py);
                    if (di < d) d = di;
                }
                const int cover = k->width / 2 + 8 - (int)d;   // sixteenths: full inside the edge's ramp
                k->px[y * k->w + x] = ink;
                k->alpha[y * k->w + x] = (uint8_t)(cover <= 0 ? 0 : cover >= 16 ? 255 : cover * 255 / 16);
            }
        k->baked = true;
    }
    const ht_pro_bitmap_t b = {k->px, k->alpha, (uint16_t)k->w, (uint16_t)k->h, 0, NULL};
    ht_pro_image(s, k->x0 + dx, k->y0 + dy, &b);
}

static void stroke(ht_scene_t *s, stroke_t *k) { stroke_at(s, k, 0, 0); }
void max_view_chevron_down(ht_scene_t *s, int x, int y) { stroke_at(s, &down_chevron, x, y); }

// ---- shared parts -------------------------------------------------------------------------------------------------

// The text's width with each digit in a cell as wide as the face's widest digit, so a clock does not shift as it
// counts. ASCII text (a clock's).
static int digit_cell(const ht_pro_font_t *f)
{
    int cell = 0;
    for (char d = '0'; d <= '9'; d++) {
        const char t[2] = {d, 0};
        const int w = ht_pro_width(f, t);
        if (w > cell) cell = w;
    }
    return cell;
}

static int tabular_width(const ht_pro_font_t *f, const char *text)
{
    const int cell = digit_cell(f);
    int w = 0;
    for (const char *p = text; *p; p++) {
        const char t[2] = {*p, 0};
        w += isdigit((unsigned char)*p) ? cell : ht_pro_width(f, t);
    }
    return w;
}

// A run a character, each digit centred in its cell; a space only moves on.
static void tabular_draw(ht_scene_t *s, int x, int y, const ht_pro_font_t *f, unsigned colour, const char *text)
{
    const int cell = digit_cell(f);
    for (const char *p = text; *p; p++) {
        const char t[2] = {*p, 0};
        const int w = ht_pro_width(f, t);
        const bool digit = isdigit((unsigned char)*p);
        if (*p != ' ') ht_pro_text(s, digit ? x + (cell - w) / 2 : x, y, w, f, ht_rgb(colour), t);
        x += digit ? cell : w;
    }
}

// The text past the words of rows[0..n), and past the spaces after them: the rows hold the source's words, one space
// apart.
static const char *past_rows(const char *p, char rows[][POD_ROW_MAX], int n)
{
    for (int r = 0; r < n; r++)
        for (const char *w = rows[r] + strspn(rows[r], " "); *w; w += strspn(w, " ")) {
            const size_t len = strcspn(w, " ");
            p += strspn(p, " \n") + len;
            w += len;
        }
    return p + strspn(p, " \n");
}

// The row ended with "...", cut on a character to make room, for text after it that no row shows: ht_pro_text adds
// one only where the row passes its width. A row that already ends so keeps its dots.
static void ellipsis(char row[POD_ROW_MAX])
{
    size_t len = strlen(row);
    if (len >= 3 && !strcmp(row + len - 3, "...")) return;
    if (len > POD_ROW_MAX - 4) {
        len = POD_ROW_MAX - 4;
        while (len && ((unsigned char)row[len] & 0xc0) == 0x80) len--;
    }
    strcpy(row + len, "...");
}

// What pod_wrap stops at, a word longer than a row's bytes (a long URL), with the rest after it: one row, cut on a
// character and ended with "...".
static void rest_row(char row[POD_ROW_MAX], const char *rest)
{
    size_t len = strlen(rest);
    const bool cut = len > POD_ROW_MAX - 1;
    if (cut) len = POD_ROW_MAX - 1;
    while (len && ((unsigned char)rest[len] & 0xc0) == 0x80) len--;
    memcpy(row, rest, len);
    row[len] = 0;
    for (char *c = row; *c; c++)
        if (*c == '\n') *c = ' ';
    if (cut) ellipsis(row);
}

// pod_wrap, then the rest row in the next free row.
static int wrap(const char *text, const ht_pro_font_t *f, int width, int max_rows, char rows[][POD_ROW_MAX])
{
    int n = pod_wrap(text, f, width, max_rows, rows);
    const char *rest = past_rows(text, rows, n);
    if (*rest && n < max_rows) rest_row(rows[n++], rest);
    return n;
}

// The next row of *text into rows[0], as wrap lays out a text with rows to spare, and *text moved past it; false when
// none is left. pod_wrap puts the rest of the text in its last row, so it is asked for two and the second is dropped.
static bool next_row(const char **text, const ht_pro_font_t *f, int width, char rows[2][POD_ROW_MAX])
{
    if (pod_wrap(*text, f, width, 2, rows)) {
        *text = past_rows(*text, rows, 1);
        return true;
    }
    const char *rest = *text + strspn(*text, " \n");
    if (!*rest) return false;
    rest_row(rows[0], rest);
    *text = rest + strlen(rest);
    return true;
}

void max_view_add_hit(max_hits_t *hits, max_hit_kind_t kind, int x, int y, int w, int h_px, const char *id, int arg)
{
    if (hits->n >= MAX_VIEW_HITS) return;
    max_hit_t *h = &hits->hit[hits->n++];
    *h = (max_hit_t){.kind = kind, .x = (int16_t)x, .y = (int16_t)y, .w = (int16_t)w, .h = (int16_t)h_px,
                     .arg = (int16_t)arg};
    pod_copy_str(h->agent, sizeof h->agent, id);
}
static void add_hit(max_hits_t *hits, max_hit_kind_t kind, int x, int y, int w, int h_px, const char *id)
{
    max_view_add_hit(hits, kind, x, y, w, h_px, id, 0);
}

// M2's mic glyph, MIC_W x MIC_H from (x, y): a capsule, the lower half of a ring under it and a stand.
void max_view_mic(ht_scene_t *s, int x, int y, uint16_t ink)
{
    ht_pro_rect_aa(s, x + 9, y + 2, 12, 20, 6, ink);
    pod_arc(s, (x + 15) * 16, (y + 17) * 16, 11 * 16, 3 * 16, 270, 90, ink);
    ht_pro_rect(s, x + 14, y + 28, 3, 6, 0, ink);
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

// The shown app's 104 px icon, or the Harness tile when no app is shown. An app with no baked icon draws nothing (PM
// decision 6 on the plan): the Overview names it.
static void app_icon(ht_scene_t *s, int x, int y, const char *app_id)
{
    if (app_id && !app_id[0]) {
        harness_tile(s, x, y, APP_ICON, &mx_bd_44);
        return;
    }
    const max_app_icon_t *icon = max_app_icon(app_id);
    if (icon) {
        const ht_pro_bitmap_t b = {icon->rgb565, icon->alpha, icon->size, icon->size, 0, NULL};
        ht_pro_image(s, x, y, &b);
    }
}

// Back's icon at 72 px, as app_icon draws the column's 104: the Harness tile for "", nothing for an app with no icon.
static void back_icon(ht_scene_t *s, const char *app_id)
{
    if (app_id && !app_id[0]) {
        harness_tile(s, BACK_ICON, BACK_ICON_Y, BACK_ICON_SIZE, &mx_bd_30);
        return;
    }
    const max_app_icon_t *icon = max_app_icon_72(app_id);
    if (icon) {
        const ht_pro_bitmap_t b = {icon->rgb565, icon->alpha, icon->size, icon->size, 0, NULL};
        ht_pro_image(s, BACK_ICON, BACK_ICON_Y, &b);
    }
}

static void app_column(ht_scene_t *s, const max_screen_t *screen)
{
    app_icon(s, APP_X, APP_ICON_Y, screen->app_id);
    ht_pro_text(s, APP_X, APP_NAME_Y, APP_NAME_W, &mx_sb_46, ht_rgb(INK), screen->app_name);
    ht_pro_rect(s, COLUMN_LINE_X, 0, 2, HT_HEIGHT, 0, ht_rgb(LINE));
}

// The agent's spinner word, else "Working", capitalised as the Pro draws it.
static void spinner_word(const pod_agent_t *a, char *out, size_t n)
{
    pod_copy_str(out, n, a->verb[0] ? a->verb : STATE_WORD[MAX_STATE_WORKING]);
    out[0] = (char)toupper((unsigned char)out[0]);
}

// "<Verb> · <clock>". A verb too long for the chip is cut on a character, with "...", so the clock always shows.
static void working_text(const pod_agent_t *a, uint32_t now_ms, char *out, size_t n)
{
    char verb[sizeof a->verb];
    spinner_word(a, verb, sizeof verb);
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

void max_view_page_chip_text(const max_screen_t *screen, uint32_t now_ms, char *out, size_t n)
{
    const pod_agent_t *a = screen->cell[0];
    if (screen->cell_state[0] == MAX_STATE_DONE && a->has_act && (int32_t)(now_ms - a->act_ms) < 60000) {
        snprintf(out, n, "%s " MID " now", STATE_WORD[MAX_STATE_DONE]);   // pod_fmt_age's "now"
        return;
    }
    max_view_chip_text(screen, 0, now_ms, out, n);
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

static int chip_width(const char *text)
{
    const int tw = ht_pro_width(&mx_sb_30, text);
    return CHIP_FRAME + (tw < CHIP_MAX - CHIP_FRAME ? tw : CHIP_MAX - CHIP_FRAME);   // ht_pro_text cuts the rest
}

// M1's chip fill: Needs you's, else the ground.
static unsigned chip_fill(max_state_t st) { return st == MAX_STATE_NEEDS ? NEEDS_FILL : GROUND; }

// M1's chip with its left edge at x and its top at y: a 60 px pill in the state's colour on `fill`, the words given.
static void chip_at(ht_scene_t *s, int x, int y, const char *text, max_state_t st, unsigned fill_rgb)
{
    const int w = chip_width(text);
    const uint16_t ink = ht_rgb(STATE_COLOUR[st]), fill = ht_rgb(fill_rgb);
    // The Pro's one-pixel stroke run cannot draw v5's 2 px border, so it is two rects.
    ht_pro_rect_aa(s, x, y, w, CHIP_H, CHIP_H / 2, ht_pro_over(ink, fill, 0x55));
    ht_pro_rect_aa(s, x + 2, y + 2, w - 4, CHIP_H - 4, CHIP_H / 2 - 2, fill);
    ht_pro_rect_aa(s, x + CHIP_DISC_DX, y + (CHIP_H - CHIP_DISC) / 2, CHIP_DISC, CHIP_DISC, CHIP_DISC / 2, ink);
    ht_pro_text(s, x + CHIP_TEXT_DX, y + (CHIP_H - mx_sb_30.height) / 2, w - CHIP_FRAME, &mx_sb_30, ink, text);
}

// An engine's pet in `scene`, centred on cx with its feet on `feet`, at zoom8 from `side` down until its ink is at
// most `room` tall; with no pet, its 72 px logo or the Pro's default mark. Returns the ms until its next beat.
static uint32_t pet_at(ht_scene_t *s, const char *engine, pod_scene_t scene, int cx, int feet, int side, int room,
                       unsigned zoom8, uint32_t now_ms)
{
    int ink = pod_pet_ink_h(engine, scene, side, zoom8);
    if (ink > room) {
        // Too tall at 2x (Codex's HD pet, a tall scene): a smaller square, still at zoom8 16 so the "?" stays, fits
        // the room. The player zooms in steps, not in proportion to the side, so it steps down from the first guess.
        side = side * room / ink;
        while ((ink = pod_pet_ink_h(engine, scene, side, zoom8)) > room && side > 1) side--;
    }
    if (ink) {
        // The player reads an age past int32 as 0, which would freeze the "?" bubble after 24.8 days up: the start
        // keeps only the clock's top bit, so the age stays below 2^31 (and is the clock itself before then).
        const uint32_t started = now_ms & 0x80000000u;
        pod_pet_draw_black(s, cx - side / 2, feet - ink / 2 - side / 2, side, engine, scene, now_ms, started, zoom8);   // the glass is black (#4912)
        return pod_pet_next_beat_ms(engine, scene, now_ms, started);
    }
    if (!pod_logo_draw(s, cx - MARK / 2, feet - MARK, MARK, engine)) {
        // No pet and no logo: the Pro's default mark (PM decision 7). Either is still, so it sets no redraw time.
        pod_mark_default_big(s, cx - MARK / 2, feet - MARK, MARK, ht_rgb(GROUND));
    }
    return UINT32_MAX;
}

// Cell i: its rail, pet, name, detail and chip, and its hit. Returns the ms until it next changes.
static uint32_t draw_cell(ht_scene_t *s, const max_screen_t *screen, int i, uint32_t now_ms, max_hits_t *hits)
{
    const pod_agent_t *a = screen->cell[i];
    const max_state_t st = screen->cell_state[i];
    const int x = CELL_X0 + i * CELL_STEP, cx = x + CELL / 2;

    ht_pro_rect(s, x, 0, CELL, RAIL_H, 0, ht_rgb(STATE_COLOUR[st]));
    uint32_t next = pet_at(s, a->engine, scene_of(a, st), cx, FEET_Y, PET_SIDE, PET_ROOM, PET_ZOOM8, now_ms);
    centred(s, x + NAME_INSET, NAME_W, NAME_Y, &mx_sb_44, INK, a->name);
    char rows[2][POD_ROW_MAX];
    const int n = wrap(detail_of(screen, a, st), &mx_rg_30, DETAIL_W, 2, rows);
    for (int r = 0; r < n; r++)
        centred(s, x + DETAIL_INSET, DETAIL_W, DETAIL_Y + r * DETAIL_STEP, &mx_rg_30, DIM, rows[r]);
    char text[HT_TEXT_BYTES];
    max_view_chip_text(screen, i, now_ms, text, sizeof text);
    chip_at(s, cx - chip_width(text) / 2, CHIP_Y, text, st, chip_fill(st));
    if (st == MAX_STATE_WORKING) next = min_u32(next, pod_agent_timer_ms(a, now_ms));
    next = min_u32(next, age_next_ms(a, st, now_ms));
    // Decision 11: a cell that needs you opens its card's row, drawn now; any other its agent's page.
    const ht_need_t *need = screen->cell_need[i];
    if (need) add_hit(hits, MAX_HIT_NEED_CELL, x, 0, CELL, HT_HEIGHT, need->id);
    else add_hit(hits, MAX_HIT_CELL, x, 0, CELL, HT_HEIGHT, a->id);
    return next;
}

// ---- the agent page -----------------------------------------------------------------------------------------------

// Up to the three newest steps, oldest first, STEP_GAP apart from x 560; the oldest dropped while the row passes
// x 1710, and one alone cut to it.
static void steps(ht_scene_t *s, const pod_agent_t *a)
{
    char text[STEPS_SHOWN][POD_STEP_BYTES + 4];
    int w[STEPS_SHOWN], total = 0;
    const int n = a->step_count < STEPS_SHOWN ? a->step_count : STEPS_SHOWN;
    for (int i = 0; i < n; i++) {
        snprintf(text[i], sizeof text[i], "\xe2\x9c\x93 %s", a->steps[n - 1 - i]);   // steps[0] is the newest
        w[i] = ht_pro_width(&mx_rg_30, text[i]);
        total += w[i] + (i ? STEP_GAP : 0);
    }
    int first = 0;
    while (n - first > 1 && total > WIDE_W) total -= w[first++] + STEP_GAP;
    for (int i = first, x = TEXT_X; i < n; x += w[i++] + STEP_GAP)
        ht_pro_text(s, x, STEPS_TOP, TEXT_X + WIDE_W - x, &mx_rg_30, ht_rgb(REST), text[i]);
}

static void page_working(ht_scene_t *s, const pod_agent_t *a, uint32_t now_ms)
{
    ht_pro_text(s, TEXT_X, NAME_TOP, TOP_W, &mx_sb_52, ht_rgb(INK), a->name);
    char clock[16];
    pod_fmt_elapsed(clock, sizeof clock, pod_agent_secs(a, now_ms));
    const int clock_x = CLOCK_RIGHT - tabular_width(&mx_sb_112, clock);
    // From 10:00 (and "1h 5m", "23h 59m") the clock starts left of x 1420: the words beside it stop short of it.
    int beside = clock_x - CLOCK_GAP - TEXT_X;
    if (beside > TOP_W) beside = TOP_W;
    char verb[sizeof a->verb];
    spinner_word(a, verb, sizeof verb);
    ht_pro_text(s, TEXT_X, VERB_TOP, beside, &mx_sb_64, ht_rgb(LAVENDER), verb);
    ht_pro_text(s, TEXT_X, ACTIVITY_TOP, beside, &mx_rg_36, ht_rgb(WORDS), a->activity);
    steps(s, a);
    tabular_draw(s, clock_x, CLOCK_TOP, &mx_sb_112, INK, clock);
}

// The paragraph's rows, walked a row at a time: rows first..first + 3 are kept in `kept`. Returns the rows.
static int recap_rows(const char *text, int first, char kept[TEXT_ROWS][POD_ROW_MAX])
{
    char row[2][POD_ROW_MAX];
    int r = 0;
    for (const char *p = text; next_row(&p, &mx_rg_36, WIDE_W, row); r++)
        if (r >= first && r < first + TEXT_ROWS) memcpy(kept[r - first], row[0], POD_ROW_MAX);
    return r;
}

// The Done recap's box (frame 07): the recap as one paragraph, its sentences joined with one space, four rows from the
// scroll, held so the box never runs past the last row; that row ends with dots when the model cut the recap, and a
// row the box reaches by scrolling gets none. The page redraws every pet frame, so the rows are counted and kept in
// one walk; a scroll past the end (a stale one, after a shorter recap) walks again for the last four. Returns the rows.
static int recap_box(ht_scene_t *s, const pod_agent_t *a, int scroll)
{
    // A 2 KB recap's paragraph is too big for the render task's stack; only the render task draws, so one buffer.
    static char text[POD_RECAP_BYTES];
    pod_model_recap_joined(a, text, sizeof text);
    char kept[TEXT_ROWS][POD_ROW_MAX];
    int first = scroll < 0 ? 0 : scroll;
    const int total = recap_rows(text, first, kept), end = total > TEXT_ROWS ? total - TEXT_ROWS : 0;
    if (first > end) recap_rows(text, first = end, kept);
    const int n = total - first < TEXT_ROWS ? total - first : TEXT_ROWS;
    if (n && first + n == total && a->recap_cut) ellipsis(kept[n - 1]);
    for (int r = 0; r < n; r++)
        ht_pro_text(s, TEXT_X, TEXT_TOP + r * TEXT_STEP, WIDE_W, &mx_rg_36, ht_rgb(WORDS), kept[r]);
    return total;
}

// The name, its chip 28 px after it (the name gives way so the chip ends by x 1720), and the text: the question; on
// Done the recap's box; else (Failed, Resting) the recap's lines, each starting a row, the last row taking the rest of
// its line and ending with dots when lines follow it or the recap was cut. Returns the Done recap's rows, else 0.
static int page_settled(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms)
{
    const pod_agent_t *a = screen->cell[0];
    const max_state_t st = screen->cell_state[0];
    char chip_text[HT_TEXT_BYTES];
    max_view_page_chip_text(screen, now_ms, chip_text, sizeof chip_text);
    const int room = CHIP_RIGHT - CHIP_GAP - chip_width(chip_text) - TEXT_X, name_w = ht_pro_width(&mx_sb_52, a->name);
    // The chip follows the name as drawn, ellipsis and all.
    const int drawn = ht_pro_text(s, TEXT_X, SETTLED_TOP, name_w < room ? name_w : room, &mx_sb_52, ht_rgb(INK), a->name)
                          ? s->runs[s->count - 1].w
                          : 0;
    chip_at(s, TEXT_X + drawn + CHIP_GAP, SETTLED_TOP + (mx_sb_52.height - CHIP_H) / 2, chip_text, st,
            st == MAX_STATE_DONE ? DONE_FILL : chip_fill(st));
    if (st == MAX_STATE_DONE) return recap_box(s, a, screen->recap_scroll);

    char rows[TEXT_ROWS][POD_ROW_MAX];
    int n = 0;
    if (st == MAX_STATE_NEEDS) {
        const char *q = pod_model_asks(screen->model, a);
        n = wrap(q ? q : "", &mx_rg_36, WIDE_W, TEXT_ROWS, rows);
    } else {
        int i = 0;
        for (; i < a->recap_lines && n < TEXT_ROWS; i++)
            n += wrap(a->recap + a->line_at[i], &mx_rg_36, WIDE_W, TEXT_ROWS - n, rows + n);
        // Lines the four rows leave out (then n is 4), or a recap the model cut (pod_agent_t.recap_cut).
        if (n && (i < a->recap_lines || a->recap_cut)) ellipsis(rows[n - 1]);
    }
    for (int r = 0; r < n; r++) ht_pro_text(s, TEXT_X, TEXT_TOP + r * TEXT_STEP, WIDE_W, &mx_rg_36, ht_rgb(WORDS), rows[r]);
    return 0;
}

// The notice for its 3 s (ink), else why the agent cannot talk (dim), else the mic glyph and "Tap to talk". Returns
// the ms until the notice ends.
static uint32_t hint_row(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms)
{
    const char *notice = screen->talk ? max_talk_notice_now(screen->talk, now_ms) : NULL;
    if (notice) {
        ht_pro_text(s, TEXT_X, HINT_Y, WIDE_W, &mx_sb_32, ht_rgb(INK), notice);
        return screen->talk->notice_until - now_ms;
    }
    if (screen->why) {
        ht_pro_text(s, TEXT_X, HINT_Y, WIDE_W, &mx_sb_32, ht_rgb(DIM), screen->why);
        return UINT32_MAX;
    }
    // The mic, centred on the text's line.
    max_view_mic(s, TEXT_X, HINT_Y + (mx_sb_32.height - MIC_H) / 2, ht_rgb(DIM));
    ht_pro_text(s, HINT_TEXT_X, HINT_Y, HINT_TEXT_W, &mx_sb_32, ht_rgb(DIM), TAP_TO_TALK);
    return UINT32_MAX;
}

// Its line; with a next agent, its rail, pet, name and chevron, and the hit. Returns the ms until its pet's next beat.
static uint32_t next_column(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    ht_pro_rect(s, NEXT_X, 0, 2, HT_HEIGHT, 0, ht_rgb(LINE));
    if (screen->cells < 2) return UINT32_MAX;
    const pod_agent_t *a = screen->cell[1];
    const max_state_t st = screen->cell_state[1];
    ht_pro_rect(s, NEXT_X, 0, NEXT_W, RAIL_H, 0, ht_rgb(STATE_COLOUR[st]));
    const uint32_t next =
        pet_at(s, a->engine, scene_of(a, st), NEXT_PET_X, NEXT_FEET, NEXT_PET_SIDE, NEXT_PET_ROOM, PET_ZOOM8, now_ms);
    centred(s, NEXT_NAME_X, NEXT_NAME_W, NEXT_NAME_Y, &mx_sb_28, REST, a->name);
    stroke(s, &next_chevron);
    add_hit(hits, MAX_HIT_NEXT, NEXT_X + 2, 0, NEXT_W - 2, HT_HEIGHT, a->id);
    return next;
}

// Back, the rail, the pet, the working or settled words, the hint row and the next column. Returns the ms until one
// of them next changes.
static uint32_t agent_page(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    const pod_agent_t *a = screen->cell[0];
    const max_state_t st = screen->cell_state[0];
    stroke(s, &back_chevron);
    back_icon(s, screen->app_id);
    ht_pro_rect(s, PAGE_X, 0, PAGE_W, RAIL_H, 0, ht_rgb(STATE_COLOUR[st]));
    uint32_t next = pet_at(s, a->engine, scene_of(a, st), PAGE_PET_X, PAGE_FEET, PAGE_PET_SIDE, PAGE_PET_ROOM,
                           PET_ZOOM8, now_ms);
    if (st == MAX_STATE_WORKING) {
        page_working(s, a, now_ms);
        next = min_u32(next, pod_agent_timer_ms(a, now_ms));
    } else {
        hits->recap_rows = (int16_t)page_settled(s, screen, now_ms);
        next = min_u32(next, age_next_ms(a, st, now_ms));
    }
    next = min_u32(next, hint_row(s, screen, now_ms));
    add_hit(hits, MAX_HIT_BACK, 0, 0, BACK_W, HT_HEIGHT, a->id);
    add_hit(hits, MAX_HIT_PAGE, PAGE_X, 0, PAGE_W, HT_HEIGHT, a->id);
    next = min_u32(next, next_column(s, screen, now_ms, hits));
    hits->band_x0 = MAX_BAND_PAGE_X0;
    hits->band_x1 = MAX_BAND_PAGE_X1;
    return next ? next : 1;
}

// ---- Talk ---------------------------------------------------------------------------------------------------------

// The ✕ of Talk and the card: a 96 px disc in the card colour, its 2 px rim, and the cross.
static void close_button(ht_scene_t *s)
{
    ht_pro_rect_aa(s, CLOSE_X, CLOSE_Y, CLOSE, CLOSE, CLOSE / 2, ht_rgb(RIM));
    ht_pro_rect_aa(s, CLOSE_X + 2, CLOSE_Y + 2, CLOSE - 4, CLOSE - 4, CLOSE / 2 - 2, ht_rgb(CARD));
    stroke(s, &close_cross);
}

// Talk, from the copy max_talk made at the start: it still draws after its agent leaves the list. STARTING draws as
// LISTENING (max_talk reads its clock 0:00 and its wave flat). Returns the ms until it next changes.
static uint32_t talk(ht_scene_t *s, const max_talk_t *t, uint32_t now_ms, max_hits_t *hits)
{
    const bool sending = t->phase == MAX_TALK_SENDING;
    ht_pro_rect(s, 0, 0, HT_WIDTH, RAIL_H, 0, ht_rgb(VOICE));
    uint32_t next = pet_at(s, t->engine, sending ? POD_SCENE_SEND : POD_SCENE_LISTEN, TALK_PET_X, TALK_FEET,
                           PAGE_PET_SIDE, PAGE_PET_ROOM, PET_ZOOM8, now_ms);
    ht_pro_text(s, TALK_NAME_X, TALK_NAME_Y, TALK_NAME_W, &mx_sb_44, ht_rgb(INK), t->name);
    if (t->reply[0]) {
        // A card's Reply: its question quoted on one line, ht_pro_text cutting it with an ellipsis.
        char quote[sizeof t->quote + 4] = "\xe2\x86\xb3 ";
        pod_copy_str(quote + 4, sizeof quote - 4, t->quote);
        for (char *c = quote; *c; c++)
            if (*c == '\n') *c = ' ';
        ht_pro_text(s, QUOTE_X, QUOTE_Y, QUOTE_W, &mx_rg_30, ht_rgb(REST), quote);
    }

    // The Pro's one-pixel stroke run cannot draw v5's 2 px border, so it is two rects, as the chip's.
    ht_pro_rect_aa(s, BOX_X, BOX_Y, BOX_W, BOX_H, BOX_R, ht_rgb(TALK_BOX_BORDER));
    ht_pro_rect_aa(s, BOX_X + 2, BOX_Y + 2, BOX_W - 4, BOX_H - 4, BOX_R - 2, ht_rgb(TALK_BOX_FILL));
    ht_pro_rect_aa(s, TALK_DOT_X, TALK_DOT_Y, TALK_DOT, TALK_DOT, TALK_DOT / 2, ht_rgb(VOICE));
    const char *word = sending ? SENDING : LISTENING;
    ht_pro_text(s, TALK_WORD_X, TALK_WORD_Y, ht_pro_width(&mx_sb_36, word), &mx_sb_36, ht_rgb(VOICE), word);
    char clock[16];
    pod_fmt_elapsed(clock, sizeof clock, max_talk_clock_s(t, now_ms));
    tabular_draw(s, TALK_CLOCK_X, TALK_CLOCK_Y, &mx_sb_80, INK, clock);
    // The newest sample on the right: bar k holds the (39 - k)th newest.
    for (int k = 0; k < MAX_TALK_WAVE; k++) {
        const int h = BAR_MIN + (int)max_talk_bar(t, MAX_TALK_WAVE - 1 - k) * BAR_LEVEL;
        ht_pro_rect_aa(s, WAVE_X + k * WAVE_PITCH2 / 2, WAVE_MID - h / 2, BAR_W, h, BAR_R, ht_rgb(VOICE));
    }
    if (!sending)
        ht_pro_text(s, SEND_X, SEND_Y, ht_pro_width(&mx_sb_34, TAP_TO_SEND), &mx_sb_34, ht_rgb(VOICE), TAP_TO_SEND);

    close_button(s);
    // The ✕ first: it lies inside the send's zone.
    add_hit(hits, MAX_HIT_CLOSE, CLOSE_HIT_X, 0, HT_WIDTH - CLOSE_HIT_X, CLOSE_HIT_H, t->agent);
    add_hit(hits, MAX_HIT_SEND, 0, 0, HT_WIDTH, HT_HEIGHT, t->agent);
    // While the mic is open the wave takes a sample a render step, 100 ms after the last: the redraw is due then, so an
    // early wake (a pet's beat, a feed notice) does not push the sample out. Before the mic opens, a step every 100 ms;
    // while sending only the pet moves.
    if (t->phase == MAX_TALK_LISTENING)
        next = min_u32(next, MAX_TALK_WAVE_MS - min_u32(now_ms - t->wave_ms, MAX_TALK_WAVE_MS - 1));
    else if (!sending)
        next = min_u32(next, MAX_TALK_WAVE_MS);
    return next ? next : 1;
}

// Page p's dot with its top at y, ringed in wait when the page holds an agent that needs you.
static void page_dot(ht_scene_t *s, const max_screen_t *screen, int p, int y)
{
    if (screen->asking_pages & (1u << p)) {
        ht_pro_rect_aa(s, PAGE_DOT_X - (RING - PAGE_DOT) / 2, y - (RING - PAGE_DOT) / 2, RING, RING, RING / 2,
                       ht_rgb(WAIT));
        ht_pro_rect_aa(s, PAGE_DOT_X - (RING_GAP - PAGE_DOT) / 2, y - (RING_GAP - PAGE_DOT) / 2, RING_GAP, RING_GAP,
                       RING_GAP / 2, ht_rgb(GROUND));
    }
    ht_pro_rect_aa(s, PAGE_DOT_X, y, PAGE_DOT, PAGE_DOT, PAGE_DOT / 2, ht_rgb(p == screen->page ? INK : OTHER_PAGE));
}

// The right column: its line, and with two or more pages a dot per page.
static void page_dots(ht_scene_t *s, const max_screen_t *screen)
{
    ht_pro_rect(s, RIGHT_LINE_X, 0, 2, HT_HEIGHT, 0, ht_rgb(LINE));
    if (screen->pages < 2) return;
    const int pages = screen->pages < MAX_PAGES_MAX ? screen->pages : MAX_PAGES_MAX;
    const int top = HT_HEIGHT / 2 - (PAGE_DOT_STEP * (pages - 1) + PAGE_DOT) / 2;
    for (int p = 0; p < pages; p++) page_dot(s, screen, p, top + p * PAGE_DOT_STEP);
}

// The bell column, in the right column's place while a card waits: its line, the bell on its disc, the badge with the
// count, the page dots under it (decision 9: at most four, the page shown and its neighbours) and the bell's hit.
static void bell_column(ht_scene_t *s, const max_screen_t *screen, max_hits_t *hits)
{
    ht_pro_rect(s, RIGHT_LINE_X, 0, 2, HT_HEIGHT, 0, ht_rgb(LINE));
    // The Pro's one-pixel stroke run cannot draw v5's 2 px rim, so it is two rects.
    ht_pro_rect_aa(s, BELL_DISC_X, BELL_DISC_Y, BELL_DISC, BELL_DISC, BELL_DISC / 2, ht_rgb(RIM));
    ht_pro_rect_aa(s, BELL_DISC_X + 2, BELL_DISC_Y + 2, BELL_DISC - 4, BELL_DISC - 4, BELL_DISC / 2 - 2, ht_rgb(CARD));
    if (!bell.baked) bell_path();
    stroke(s, &bell);
    ht_pro_rect_aa(s, BADGE_X, BADGE_Y, BADGE, BADGE, BADGE / 2, ht_rgb(WAIT));
    char count[12];
    snprintf(count, sizeof count, "%d", screen->waiting);
    centred(s, BADGE_X, BADGE, BADGE_Y + (BADGE - mx_bd_28.height) / 2, &mx_bd_28, GROUND, count);

    const int pages = screen->pages < MAX_PAGES_MAX ? screen->pages : MAX_PAGES_MAX;
    if (pages >= 2) {
        int first = screen->page - 1;
        if (first > pages - BELL_DOTS) first = pages - BELL_DOTS;
        if (first < 0) first = 0;
        const int top = pages - first >= BELL_DOTS ? BELL_DOT_Y4 : BELL_DOT_Y;
        for (int p = first; p < pages && p < first + BELL_DOTS; p++)
            page_dot(s, screen, p, top + (p - first) * PAGE_DOT_STEP);
    }
    add_hit(hits, MAX_HIT_BELL, RIGHT_LINE_X + 2, 0, HT_WIDTH - RIGHT_LINE_X - 2, BELL_HIT_H, "");
}

// "1 agent" or "N agents": the app column's count and an Apps card's.
static void agents_text(int n, char *out, size_t cap)
{
    if (n == 1) snprintf(out, cap, "1 agent");
    else snprintf(out, cap, "%d agents", n);
}

// The app column opens Apps (frames 01 and 11). Its hit follows the cells', so theirs keep their places; nothing
// else lies over the column.
static void apps_hit(max_hits_t *hits) { add_hit(hits, MAX_HIT_APPS, 0, 0, COLUMN_LINE_X, HT_HEIGHT, ""); }

// The app column's count and dots, the cells, the right column. Returns the ms until a cell next changes.
static uint32_t overview(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    char count[24];
    agents_text(screen->agents, count, sizeof count);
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
    apps_hit(hits);
    if (screen->waiting > 0) bell_column(s, screen, hits);
    else page_dots(s, screen);
    return next ? next : 1;
}

// ---- the Apps page ------------------------------------------------------------------------------------------------

// An app card's dots (frame 09), centred on the card: its waiting agents in wait, then its working ones in lavender,
// then the rest faint; at most `count` and 8 however the counts disagree. The row holds no done state, so v5's green
// dot is never drawn: the Overview's cell carries Done.
static void app_dots(ht_scene_t *s, int x, const pod_app_t *a)
{
    const int n = a->count < MAX_DOTS_MAX ? a->count : MAX_DOTS_MAX;
    const int waiting = a->waiting < n ? a->waiting : n;
    const int working = a->working < n - waiting ? a->working : n - waiting;
    const int step = APP_DOT + APPS_DOT_GAP;
    for (int i = 0, dx = x + (APPS_CARD_W - (n * step - APPS_DOT_GAP)) / 2; i < n; i++, dx += step) {
        const unsigned colour = i < waiting ? WAIT : i < waiting + working ? LAVENDER : FAINT;
        ht_pro_rect_aa(s, dx, APPS_DOT_Y, APP_DOT, APP_DOT, APP_DOT / 2, ht_rgb(colour));
    }
}

// The Shown pill, centred on the card at x: v5's chip at 52 px with no disc, its border lavender at 0x55 over the
// ground. The Pro's one-pixel stroke run cannot draw v5's 2 px border, so it is two rects.
static void shown_pill(ht_scene_t *s, int x)
{
    const int tw = ht_pro_width(&mx_sb_28, SHOWN), w = tw + 2 * (2 + SHOWN_PAD), left = x + (APPS_CARD_W - w) / 2;
    const uint16_t ink = ht_rgb(LAVENDER), fill = ht_rgb(GROUND);
    ht_pro_rect_aa(s, left, SHOWN_Y, w, SHOWN_H, SHOWN_H / 2, ht_pro_over(ink, fill, 0x55));
    ht_pro_rect_aa(s, left + 2, SHOWN_Y + 2, w - 4, SHOWN_H - 4, SHOWN_H / 2 - 2, fill);
    ht_pro_text(s, left + 2 + SHOWN_PAD, SHOWN_Y + (SHOWN_H - mx_sb_28.height) / 2, tw, &mx_sb_28, ink, SHOWN);
}

// One card at x: its border (lavender on the shown app) round the ground, the 104 px icon (the harness row's is the
// Harness tile, as the app column's), the name cut to the card, the count, the dots and Shown.
static void app_card(ht_scene_t *s, int x, const pod_app_t *a, bool shown)
{
    ht_pro_rect_aa(s, x, APPS_CARD_Y, APPS_CARD_W, APPS_CARD_H, APPS_CARD_R, ht_rgb(shown ? LAVENDER : SEPARATOR));
    ht_pro_rect_aa(s, x + 2, APPS_CARD_Y + 2, APPS_CARD_W - 4, APPS_CARD_H - 4, APPS_CARD_R - 2, ht_rgb(GROUND));
    app_icon(s, x + APPS_ICON_DX, APPS_ICON_Y, strcmp(a->id, POD_APP_HARNESS) ? a->id : "");   // "": the tile
    centred(s, x + APPS_INSET, APPS_TEXT_W, APPS_NAME_Y, &mx_sb_36, INK, a->name);
    char count[24];
    agents_text(a->count, count, sizeof count);
    centred(s, x + APPS_INSET, APPS_TEXT_W, APPS_COUNT_Y, &mx_rg_30, DIM, count);
    app_dots(s, x, a);
    if (shown) shown_pill(s, x);
}

// The header, Back's chevron and line, and this page's cards, with Back's hit and each card's: a card's hit carries
// its row's id, so a list that changes after the frame still picks the app drawn. A page with fewer than six cards
// leaves the rest of the glass empty; with none, the header and Back alone.
static void apps_page(ht_scene_t *s, const max_screen_t *screen, max_hits_t *hits)
{
    ht_pro_text(s, APPS_TITLE_X, APPS_TITLE_Y, APPS_TITLE_W, &mx_sb_46, ht_rgb(INK), APPS_TITLE);
    stroke_at(s, &back_chevron, APPS_CHEVRON_DX, APPS_CHEVRON_DY);
    ht_pro_rect(s, APPS_LINE_X, 0, 2, HT_HEIGHT, 0, ht_rgb(LINE));
    add_hit(hits, MAX_HIT_BACK, 0, 0, APPS_LINE_X, HT_HEIGHT, "");
    const int cards = screen->app_cards < MAX_APPS_PER_PAGE ? screen->app_cards : MAX_APPS_PER_PAGE;
    for (int i = 0; i < cards; i++) {
        const int x = APPS_CARD_X0 + i * APPS_CARD_STEP;
        app_card(s, x, screen->app_card[i], i == screen->app_shown_card);
        add_hit(hits, MAX_HIT_APP, x, APPS_CARD_Y, APPS_CARD_W, APPS_CARD_H, screen->app_card[i]->id);
    }
    hits->band_x0 = MAX_BAND_APPS_X0;
    hits->band_x1 = MAX_BAND_APPS_X1;
}

// The toast over the screen drawn: its box, the row's pet asking in its black box, the name, the "Needs you" chip and
// the question's first line. Returns the ms until the pet's next beat.
static uint32_t toast(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms)
{
    const ht_need_t *row = screen->toast;
    ht_pro_rect_aa(s, TOAST_X, TOAST_Y, TOAST_W, TOAST_H, TOAST_R, ht_rgb(WAIT));
    ht_pro_rect_aa(s, TOAST_X + TOAST_EDGE, TOAST_Y + TOAST_EDGE, TOAST_W - 2 * TOAST_EDGE, TOAST_H - 2 * TOAST_EDGE,
                   TOAST_R - TOAST_EDGE, ht_rgb(CARD));
    ht_pro_rect_aa(s, TOAST_PET_X, TOAST_PET_Y, TOAST_PET_BOX, TOAST_PET_BOX, TOAST_PET_R, ht_rgb(GROUND));
    const char *who, *engine;
    pod_model_need_who(screen->model, row, &who, &engine);
    const uint32_t next = pet_at(s, engine, POD_SCENE_ASK, TOAST_PET_X + TOAST_PET_BOX / 2, TOAST_FEET, TOAST_PET_BOX,
                                 TOAST_PET_ROOM, TOAST_PET_ZOOM8, now_ms);
    ht_pro_text(s, TOAST_TEXT_X, TOAST_NAME_Y, TOAST_NAME_W, &mx_sb_34, ht_rgb(INK), who);

    // M1's chip at v5's toast size, with no fill of its own (v5): the card inside its border.
    const char *word = STATE_WORD[MAX_STATE_NEEDS];
    const int tw = ht_pro_width(&mx_sb_26, word), cw = TOAST_CHIP_FRAME + tw;
    const uint16_t ink = ht_rgb(WAIT), fill = ht_rgb(CARD);
    ht_pro_rect_aa(s, TOAST_CHIP_X, TOAST_CHIP_Y, cw, TOAST_CHIP_H, TOAST_CHIP_H / 2, ht_pro_over(ink, fill, 0x55));
    ht_pro_rect_aa(s, TOAST_CHIP_X + 2, TOAST_CHIP_Y + 2, cw - 4, TOAST_CHIP_H - 4, TOAST_CHIP_H / 2 - 2, fill);
    ht_pro_rect_aa(s, TOAST_CHIP_X + TOAST_CHIP_DISC_DX, TOAST_CHIP_Y + (TOAST_CHIP_H - TOAST_CHIP_DISC) / 2,
                   TOAST_CHIP_DISC, TOAST_CHIP_DISC, TOAST_CHIP_DISC / 2, ink);
    ht_pro_text(s, TOAST_CHIP_X + TOAST_CHIP_TEXT_DX, TOAST_CHIP_Y + (TOAST_CHIP_H - mx_sb_26.height) / 2, tw, &mx_sb_26,
                ink, word);

    // The question's first line, with the dots when more follows; ht_pro_text cuts a longer one.
    char line[sizeof row->text + 4];
    const size_t len = strcspn(row->text, "\n");
    memcpy(line, row->text, len);
    strcpy(line + len, row->text[len + strspn(row->text + len, " \n")] ? "..." : "");
    ht_pro_text(s, TOAST_TEXT_X, TOAST_LINE_Y, TOAST_LINE_W, &mx_rg_30, ht_rgb(DIM), line);
    return next;
}

// ---- the Needs you card -------------------------------------------------------------------------------------------

// a's channels pct % of the way from b to a (ph_chrome.c's ph_mix).
static unsigned mix(unsigned a, unsigned b, unsigned pct)
{
    unsigned r = 0;
    for (int sh = 0; sh <= 16; sh += 8) r |= ((((a >> sh) & 0xff) * pct + ((b >> sh) & 0xff) * (100 - pct)) / 100) << sh;
    return r;
}

typedef struct { unsigned rim, fill, ink; int edge; } button_t;
static const button_t REPLY_BUTTON = {VOICE, REPLY_FILL, VOICE, 3}, CLARIFY_BUTTON = {RIM, CARD, INK, 2};

// A button at (BUTTON_X, y): its rim round its fill, and its label centred in it, after the mic glyph when `with_mic`.
// Off, every colour is mixed DIM_PCT over the ground, and the caller adds no hit for it.
static void button(ht_scene_t *s, int y, const button_t *b, const char *label, bool with_mic, bool on)
{
    const unsigned pct = on ? 100 : DIM_PCT, ink = mix(b->ink, GROUND, pct);
    ht_pro_rect_aa(s, BUTTON_X, y, BUTTON_W, BUTTON_H, BUTTON_R, ht_rgb(mix(b->rim, GROUND, pct)));
    ht_pro_rect_aa(s, BUTTON_X + b->edge, y + b->edge, BUTTON_W - 2 * b->edge, BUTTON_H - 2 * b->edge,
                   BUTTON_R - b->edge, ht_rgb(mix(b->fill, GROUND, pct)));
    const int ty = y + (BUTTON_H - mx_sb_34.height) / 2;
    if (!with_mic) {
        centred(s, BUTTON_X, BUTTON_W, ty, &mx_sb_34, ink, label);
        return;
    }
    const int tw = ht_pro_width(&mx_sb_34, label), x = BUTTON_X + (BUTTON_W - (MIC_W + MIC_GAP + tw)) / 2;
    max_view_mic(s, x, y + (BUTTON_H - MIC_H) / 2, ht_rgb(ink));
    ht_pro_text(s, x + MIC_W + MIC_GAP, ty, tw, &mx_sb_34, ht_rgb(ink), label);
}

static bool continuation(char c) { return ((unsigned char)c & 0xc0) == 0x80; }

// The first len bytes of t in the letter's face, as one line of it draws.
static int line_width(const char *t, size_t len)
{
    char row[HT_TEXT_BYTES];
    memcpy(row, t, len);
    row[len] = 0;
    return ht_pro_width(&mx_rg_36, row);
}

// The text in lines as the Pro's ph_need_layout lays its letter out (decision 12: up to 48 lines of its 959 B; past
// them it is cut): a word at a time while the line stays within LETTER_W and a run's 127 B, and a word too wide or too
// long for a line broken by width a whole letter at a time, so no byte is lost. Unlike it, a newline ends a line, as it
// ends M2's rows. The Max does not build ph_need_text.c, whose face and width are the Pro's. Returns the lines.
static int lay_out(const char *t, int width, ht_need_line_t *out)
{
    int n = 0;
    size_t pos = 0;
    while (n < HT_NEEDS_TEXT_LINES) {
        pos += strspn(t + pos, " \n");
        if (!t[pos]) break;
        size_t fit = pos, q = pos;
        for (;;) {   // grow the line a word at a time
            q += strcspn(t + q, " \n");
            if (q - pos >= HT_TEXT_BYTES || line_width(t + pos, q - pos) > width) break;
            fit = q;
            q += strspn(t + q, " ");
            if (!t[q] || t[q] == '\n') break;
        }
        if (fit == pos) {   // its first word, up to q, does not fit: break it, never past it
            for (size_t e = pos; e < q;) {
                size_t next = e + 1;
                while (continuation(t[next])) next++;
                if (next - pos >= HT_TEXT_BYTES || (e > pos && line_width(t + pos, next - pos) > width)) break;
                fit = e = next;
            }
        }
        if (fit == pos) {   // a run of stray continuation bytes longer than a run: skip it, never an empty line
            do pos++; while (continuation(t[pos]));
            continue;
        }
        out[n++] = (ht_need_line_t){(uint16_t)pos, (uint8_t)(fit - pos)};
        pos = fit;
    }
    return n;
}

// The page's whole text when its slot holds it, else the row's, into `text` and its lines. Returns the lines.
static int letter_layout(const pod_model_t *m, const ht_need_t *row, int width, const char **text,
                         ht_need_line_t *lines)
{
    for (size_t i = 0; i < sizeof m->texts.slot / sizeof m->texts.slot[0]; i++) {
        const ht_need_text_t *t = &m->texts.slot[i];
        if (!t->held || strcmp(t->id, row->id)) continue;
        const int n = lay_out(t->text, width, lines);
        if (n) {
            *text = t->text;
            return n;
        }
    }
    *text = row->text;
    return lay_out(row->text, width, lines);
}

// The n lines of text in their window from `top`, `window` px tall, `scroll` px down (held to the end). A line is drawn
// once LETTER_SHOW px of it are in the window. The scene has no clip: a letter that overflows paints the ground a pitch
// past each edge of the window, over what of a line falls there, and fades an edge with more beyond it
// (ph_need_text.c). Draw it before what sits within a pitch of its window.
// Where a letter draws: its column, its ink, and the card it sits on (rows card_y0..card_y1 in `fill`; the ground
// round it). Pets' letter sits on the ground itself.
typedef struct { int x, w; unsigned ink, fill; int card_y0, card_y1; } letter_box_t;
static const letter_box_t PETS_LETTER = {LETTER_X, LETTER_W, WORDS, GROUND, -HT_HEIGHT, 2 * HT_HEIGHT};

// Paints rows y0..y1 of the letter's column as what lies under them: the card's fill on the card, the ground off it.
static void letter_cover(ht_scene_t *s, const letter_box_t *b, int y0, int y1)
{
    const int a = y0 > b->card_y0 ? y0 : b->card_y0, z = y1 < b->card_y1 ? y1 : b->card_y1;
    if (a >= z) {
        ht_pro_rect(s, b->x, y0, b->w, y1 - y0, 0, ht_rgb(GROUND));
        return;
    }
    if (y0 < a) ht_pro_rect(s, b->x, y0, b->w, a - y0, 0, ht_rgb(GROUND));
    ht_pro_rect(s, b->x, a, b->w, z - a, 0, ht_rgb(b->fill));
    if (z < y1) ht_pro_rect(s, b->x, z, b->w, y1 - z, 0, ht_rgb(GROUND));
}

static void letter(ht_scene_t *s, const letter_box_t *b, int top, int window, const char *text,
                   const ht_need_line_t *lines, int n, int scroll)
{
    const int end = ht_needs_scroll_end(n, window);
    const int bottom = top + (n * HT_NEEDS_PITCH < window ? n * HT_NEEDS_PITCH : window);
    const int lead = (HT_NEEDS_PITCH - mx_rg_36.height) / 2;   // the face's cell centred in its line, as v5's 48 px lines
    if (scroll > end) scroll = end;
    for (int i = scroll / HT_NEEDS_PITCH; i < n; i++) {
        const int y = top + i * HT_NEEDS_PITCH - scroll;
        if (y + HT_NEEDS_PITCH - top < LETTER_SHOW) continue;
        if (bottom - y < LETTER_SHOW) break;
        char row[HT_TEXT_BYTES];
        memcpy(row, text + lines[i].at, lines[i].len);
        row[lines[i].len] = 0;
        ht_pro_text(s, b->x, y + lead, b->w, &mx_rg_36, ht_rgb(b->ink), row);
    }
    if (!end) return;   // every line in the window: nothing to cover or fade
    letter_cover(s, b, top - HT_NEEDS_PITCH, top);
    letter_cover(s, b, bottom, bottom + HT_NEEDS_PITCH);
    const uint16_t fill = ht_rgb(b->fill);
    if (scroll > 1) pod_fade(s, b->x, top, b->w, LETTER_FADE, true, fill);
    if (end - scroll > 1) pod_fade(s, b->x, bottom - LETTER_FADE, b->w, LETTER_FADE, false, fill);
}

// The card on its page's row, as ph_need.c decides it: the pet, name and app; the card's line (max_feed_card_line: the
// daemon's, or its Reply's Talk notice for 3 s, decision 10); the letter; the row's buttons, or where to answer it;
// k/N; ✕. Its hits: ✕, the buttons that take a tap, then the text, or with no buttons the whole card. Returns the ms
// until the pet's next beat or the notice's end.
static uint32_t card(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    const pod_model_t *m = screen->model;
    const ht_needs_t *n = &m->needs;
    const ht_need_t *row = ht_needs_page(n);
    hits->band_x0 = MAX_BAND_CARD_X0;
    hits->band_x1 = MAX_BAND_CARD_X1;
    close_button(s);
    add_hit(hits, MAX_HIT_NEED_ASIDE, CLOSE_HIT_X, 0, HT_WIDTH - CLOSE_HIT_X, CLOSE_HIT_H, row ? row->id : "");
    if (!row) return UINT32_MAX;   // no page: the feed closes the card, and ✕ until it does

    uint32_t next = UINT32_MAX;
    const char *line = max_feed_card_line(n, row, screen->talk, now_ms);
    if (screen->talk && line == screen->talk->notice) next = screen->talk->notice_until - now_ms;
    const char *text;
    ht_need_line_t laid[HT_NEEDS_TEXT_LINES];
    const int lines = letter_layout(m, row, LETTER_W, &text, laid);
    hits->letter_lines = (int16_t)lines;
    letter(s, &PETS_LETTER, line ? LETTER_TOP + HT_NEEDS_PITCH : LETTER_TOP,
           line ? HT_NEEDS_WINDOW_LINE : HT_NEEDS_WINDOW, text, laid, lines, row->scroll);
    if (line) ht_pro_text(s, LETTER_X, LETTER_TOP, LETTER_W, &mx_sb_32, ht_rgb(INK), line);

    const char *who, *engine;
    pod_model_need_who(m, row, &who, &engine);
    next = min_u32(next, pet_at(s, engine, POD_SCENE_ASK, CARD_PET_X, CARD_FEET, PET_SIDE, CARD_PET_ROOM, PET_ZOOM8,
                                now_ms));
    ht_pro_text(s, CARD_NAME_X, CARD_NAME_Y, CARD_NAME_W, &mx_sb_44, ht_rgb(INK), who);
    // The held agent's host gives the icon and the app's name, so the two agree; where to answer names it only when no
    // host can: the daemon's where may be "the app" (a card that names who asks) or another app (decision 8: no age).
    const pod_agent_t *a = pod_model_find(m, row->agent);
    const max_app_icon_t *icon = a ? max_app_icon_44(a->host) : NULL;
    if (icon) {
        const ht_pro_bitmap_t b = {icon->rgb565, icon->alpha, icon->size, icon->size, 0, NULL};
        ht_pro_image(s, CARD_NAME_X, CARD_ICON_Y, &b);
    }
    const char *app = a && a->host[0] ? pod_host_name(a->host) : row->where[0] ? row->where : NULL;
    if (app) ht_pro_text(s, icon ? CARD_APP_X : CARD_NAME_X, CARD_APP_Y, CARD_APP_W, &mx_rg_30, ht_rgb(DIM), app);

    // Off with no link, or while a send of any page is on its way.
    const bool on = m->linked && !n->sending[0], voice = row->act & HT_NEED_VOICE, clarify = row->act & HT_NEED_CLARIFY;
    const int reply_y = clarify ? REPLY_Y : REPLY_ALONE_Y;
    if (voice) button(s, reply_y, &REPLY_BUTTON, strcmp(n->again, row->id) ? REPLY : AGAIN, true, on);
    if (clarify) {
        const bool sending = n->sending_kind == HT_NEED_CLARIFY && !strcmp(n->sending, row->id);
        button(s, CLARIFY_Y, &CLARIFY_BUTTON, sending ? SENDING : CLARIFY, false, on);
    }
    if (!row->act && (row->kind == HT_NEED_PANE || row->where[0])) {   // a proceeding card has nowhere to answer
        if (row->kind != HT_NEED_PANE) {
            char answer[sizeof row->where + 16];
            snprintf(answer, sizeof answer, "Answer in %s", row->where);
            centred(s, BUTTON_X, BUTTON_W, ANSWER_Y, &mx_sb_34, INK, answer);
        }
        centred(s, BUTTON_X, BUTTON_W, TAP_Y, &mx_rg_30, REST, TAP_TO_OPEN);
    }
    if (n->total >= 2) {
        char kn[24];
        snprintf(kn, sizeof kn, "%d/%d", n->index + 1, n->total);
        centred(s, BUTTON_X, BUTTON_W, KN_Y, &mx_sb_30, DIM, kn);
    }

    if (row->act) {
        if (voice && on) add_hit(hits, MAX_HIT_NEED_REPLY, BUTTON_X, reply_y, BUTTON_W, BUTTON_H, row->id);
        if (clarify && on) add_hit(hits, MAX_HIT_NEED_CLARIFY, BUTTON_X, CLARIFY_Y, BUTTON_W, BUTTON_H, row->id);
        add_hit(hits, MAX_HIT_NEED_OPEN, OPEN_X, OPEN_Y, OPEN_W, OPEN_H, row->id);
    } else {
        add_hit(hits, MAX_HIT_NEED_OPEN, OPEN_X, OPEN_Y, OPEN_ALL_W, OPEN_ALL_H, row->id);
    }
    return next ? next : 1;
}

// ---- the Inbox mode (#5320, v3's layout C) ------------------------------------------------------------------------

// v3's page: the header (a 72 px pet in its orange rim, the name, "app · place · age" after a 28 px icon), the card
// (its line over it in Clarify's ink) and Reply and Clarify as pills right of it, k/N under them.
#define IN_AV_X 40
#define IN_AV_Y 18
#define IN_AV 72
#define IN_RIM 3
#define IN_NAME_X 134
#define IN_NAME_CY 40
#define IN_WHERE_CY 86
#define IN_ICON 28
#define IN_ICON_GAP 10
#define IN_HEAD_END 1420
#define IN_CARD_X 40
#define IN_CARD_Y 104
#define IN_CARD_LINE_Y 156  // under the card's line
#define IN_CARD_W 1380
#define IN_CARD_END 464
#define IN_CARD_R 30
#define IN_TEXT_X 70        // the card's 30 px inset, its corners' radius: a cover between them leaves the corners round
#define IN_TEXT_W 1320
#define IN_TEXT_INSET 20
#define IN_LINE_CY 126
#define IN_PILL_X 1460
#define IN_PILL_W 420
#define IN_PILL_H 120
#define IN_REPLY_Y 120
#define IN_REPLY_ALONE_Y 192
#define IN_CLARIFY_Y 264
#define IN_KN_CY 426
#define IN_BAND_X1 1440     // a sideways swipe on the card or its gap turns k/N; the pills are taps
#define IN_SENT 160         // the sent check: a white disc on the glass's centre, v7's 90 px tick
#define IN_CHECK 90
#define IN_ORBIT_DX 600     // v3 centres the Pro's calm scenes on the wide glass
#define IN_ORBIT_DY (-120)
#define IN_CLOCK_DX 600
#define IN_CLOCK_DY (-100)
// v3's tokens (the Pro's Inbox page): the letter, the pet's circle, the rim, the second line, the pills and k/N.
#define IN_LETTER 0xF4EEE3
#define IN_LETTER_INK 0x1F1A14
#define IN_PET_FILL 0x2C2C2E
#define IN_ORANGE 0xFF7A2F
#define IN_GREY 0x8E8E93
#define IN_REPLY 0x3EE05B
#define IN_REPLY_FILL 0x1D3320
#define IN_CLAR_FILL 0x2C2826
#define IN_CLAR_RIM 0x47413C
#define IN_CLAR 0xEFE7DE
#define IN_PAGER 0x8F8790

// Text centred on y cy.
static void text_cy(ht_scene_t *s, int x, int cy, int w, const ht_pro_font_t *f, unsigned ink, const char *text)
{
    ht_pro_text(s, x, cy - f->height / 2, w, f, ht_rgb(ink), text);
}

// A pill at (IN_PILL_X, y): its rim round its fill and its label in it; off, 40 % over the ground, as the card's.
static void pill(ht_scene_t *s, int y, unsigned rim, unsigned fill, unsigned ink, int edge, const char *label, bool on)
{
    const unsigned pct = on ? 100 : DIM_PCT, r = IN_PILL_H / 2;
    ht_pro_rect_aa(s, IN_PILL_X, y, IN_PILL_W, IN_PILL_H, r, ht_rgb(mix(rim, GROUND, pct)));
    ht_pro_rect_aa(s, IN_PILL_X + edge, y + edge, IN_PILL_W - 2 * edge, IN_PILL_H - 2 * edge, r - edge,
                   ht_rgb(mix(fill, GROUND, pct)));
    centred(s, IN_PILL_X, IN_PILL_W, y + (IN_PILL_H - mx_sb_36.height) / 2, &mx_sb_36, mix(ink, GROUND, pct), label);
}

// The pet asking in its circle, the rim drawn over it (ph_needs_page.c's avatar); no pet: the engine's logo, else ">_".
static uint32_t avatar(ht_scene_t *s, const char *engine, uint32_t now_ms)
{
    const int cx = IN_AV_X + IN_AV / 2, cy = IN_AV_Y + IN_AV / 2;
    uint32_t next = UINT32_MAX;
    ht_pro_rect_aa(s, IN_AV_X - 1, IN_AV_Y - 1, IN_AV + 2, IN_AV + 2, IN_AV / 2 + 1, ht_rgb(IN_PET_FILL));
    if (pod_pet_for(engine)) {
        pod_pet_draw_flat(s, IN_AV_X, IN_AV_Y, IN_AV, engine, POD_SCENE_ASK, now_ms, 0, IN_PET_FILL, 8);
        next = pod_pet_next_beat_ms(engine, POD_SCENE_ASK, now_ms, 0);
    } else if (!pod_logo_draw(s, cx - 22, cy - 22, 44, engine)) {
        const int w = ht_pro_width(&mx_sb_28, ">_");
        text_cy(s, cx - w / 2, cy, w + 2, &mx_sb_28, INK, ">_");
    }
    pod_arc(s, cx * 16, cy * 16, (IN_AV + IN_RIM) * 8, IN_RIM * 16, 90, 180, ht_rgb(IN_ORANGE));
    return next;
}

// The Inbox page on ht_needs_page's row: the card's body as card() decides it (its line, letter, buttons or where to
// answer, k/N) in v3's places. The letter goes first: its covers paint the ground above the card, under the header.
// Its hits: the pills that take a tap, then the card (the agent's app), or with no buttons the card and the column.
static uint32_t inbox_page(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    const pod_model_t *m = screen->model;
    const ht_needs_t *n = &m->needs;
    const ht_need_t *row = ht_needs_page(n);
    hits->band_x0 = 0;
    hits->band_x1 = IN_BAND_X1;
    if (!row) return UINT32_MAX;   // no page: the feed shows calm at its next look

    uint32_t next = UINT32_MAX;
    const char *line = max_feed_card_line(n, row, screen->talk, now_ms);
    if (screen->talk && line == screen->talk->notice) next = screen->talk->notice_until - now_ms;
    const int card_y = line ? IN_CARD_LINE_Y : IN_CARD_Y;
    ht_pro_rect_aa(s, IN_CARD_X, card_y, IN_CARD_W, IN_CARD_END - card_y, IN_CARD_R, ht_rgb(IN_LETTER));
    const char *text;
    ht_need_line_t laid[HT_NEEDS_TEXT_LINES];
    const int lines = letter_layout(m, row, IN_TEXT_W, &text, laid);
    hits->letter_lines = (int16_t)lines;
    const letter_box_t box = {IN_TEXT_X, IN_TEXT_W, IN_LETTER_INK, IN_LETTER, card_y, IN_CARD_END};
    letter(s, &box, card_y + IN_TEXT_INSET, line ? MAX_INBOX_WINDOW_LINE : MAX_INBOX_WINDOW, text, laid, lines,
           row->scroll);
    if (line) text_cy(s, IN_CARD_X, IN_LINE_CY, IN_CARD_W, &mx_sb_28, IN_CLAR, line);

    const char *who, *engine;
    pod_model_need_who(m, row, &who, &engine);
    next = min_u32(next, avatar(s, engine, now_ms));
    text_cy(s, IN_NAME_X, IN_NAME_CY, IN_HEAD_END - IN_NAME_X, &mx_sb_44, 0xFFFFFF, who);
    char where[sizeof row->where + 64];
    const max_app_icon_t *icon = pod_card_where(where, sizeof where, m, row, now_ms) ? max_app_icon_28(row->app) : NULL;
    int x = IN_NAME_X;
    if (icon) {
        const ht_pro_bitmap_t b = {icon->rgb565, icon->alpha, icon->size, icon->size, 0, NULL};
        ht_pro_image(s, x, IN_WHERE_CY - IN_ICON / 2, &b);
        x += IN_ICON + IN_ICON_GAP;
    }
    if (where[0]) text_cy(s, x, IN_WHERE_CY, IN_HEAD_END - x, &mx_rg_30, IN_GREY, where);

    // Off with no link, or while a send of any page is on its way.
    const bool on = m->linked && !n->sending[0], voice = row->act & HT_NEED_VOICE, clarify = row->act & HT_NEED_CLARIFY;
    const int reply_y = clarify ? IN_REPLY_Y : IN_REPLY_ALONE_Y;
    if (voice) pill(s, reply_y, IN_REPLY, IN_REPLY_FILL, IN_REPLY, 3, strcmp(n->again, row->id) ? REPLY : AGAIN, on);
    if (clarify) {
        const bool sending = n->sending_kind == HT_NEED_CLARIFY && !strcmp(n->sending, row->id);
        pill(s, IN_CLARIFY_Y, IN_CLAR_RIM, IN_CLAR_FILL, IN_CLAR, 2, sending ? SENDING : CLARIFY, on);
    }
    if (!row->act && (row->kind == HT_NEED_PANE || row->where[0])) {   // a proceeding card has nowhere to answer
        if (row->kind != HT_NEED_PANE) {
            char answer[sizeof row->where + 16];
            snprintf(answer, sizeof answer, "Answer in %s", row->where);
            centred(s, IN_PILL_X, IN_PILL_W, ANSWER_Y, &mx_sb_34, INK, answer);
        }
        centred(s, IN_PILL_X, IN_PILL_W, TAP_Y, &mx_rg_30, REST, TAP_TO_OPEN);
    }
    if (n->total >= 2) {
        char kn[24];
        snprintf(kn, sizeof kn, "%d/%d", n->index + 1, n->total);
        centred(s, IN_PILL_X, IN_PILL_W, IN_KN_CY - mx_sb_28.height / 2, &mx_sb_28, IN_PAGER, kn);
    }

    if (row->act) {
        if (voice && on) add_hit(hits, MAX_HIT_NEED_REPLY, IN_PILL_X, reply_y, IN_PILL_W, IN_PILL_H, row->id);
        if (clarify && on) add_hit(hits, MAX_HIT_NEED_CLARIFY, IN_PILL_X, IN_CLARIFY_Y, IN_PILL_W, IN_PILL_H, row->id);
        add_hit(hits, MAX_HIT_NEED_OPEN, IN_CARD_X, card_y, IN_CARD_W, IN_CARD_END - card_y, row->id);
    } else {
        add_hit(hits, MAX_HIT_NEED_OPEN, IN_CARD_X, card_y, HT_WIDTH - IN_CARD_X, IN_CARD_END - card_y, row->id);
    }
    return next ? next : 1;
}

// Calm: the Pro's Orbit or StandBy (pod_calm.c), centred on the wide glass as v3 places them. No hits.
static uint32_t inbox_calm(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms)
{
    const bool orbit = screen->calm == POD_CALM_ORBIT;
    pod_calm_draw(s, screen->calm, screen->model, now_ms, orbit ? IN_ORBIT_DX : IN_CLOCK_DX,
                  orbit ? IN_ORBIT_DY : IN_CLOCK_DY, NULL);
    return pod_calm_next_ms(screen->calm, screen->model, now_ms);
}

// The sent check (D18): the white disc and its black tick on the glass's centre. The feed ends it.
static void inbox_sent(ht_scene_t *s)
{
    ht_pro_rect_aa(s, (HT_WIDTH - IN_SENT) / 2, (HT_HEIGHT - IN_SENT) / 2, IN_SENT, IN_SENT, IN_SENT / 2,
                   ht_rgb(0xFFFFFF));
    pod_check(s, HT_WIDTH / 2, HT_HEIGHT / 2, IN_CHECK, 0x000000);
}

// ---- the update ---------------------------------------------------------------------------------------------------

// The update screen, in the Pro's words (ph_ota.c): the headline, the status, the percent and its bar. Nothing on it
// takes a tap, and nothing moves until the next percent bumps the model.
static void update(ht_scene_t *s, const max_update_t *u)
{
    const int pct = u->restarting ? 100 : u->pct < 0 ? 0 : u->pct > 100 ? 100 : u->pct;
    char head[64];   // ph_ota.c's %.20s keeps a long version on the glass
    snprintf(head, sizeof head, "%s %.20s", u->restarting ? "Restarting into" : "Updating to", u->to);
    ht_pro_text(s, UPDATE_X0, UPDATE_HEAD_Y, ht_pro_width(&mx_sb_52, head), &mx_sb_52, ht_rgb(INK), head);
    const char *status = u->restarting ? "Almost there"
                         : pct < 100   ? "Writing the new firmware " MID " keep the cable in"
                                       : "Checking the new firmware " MID " keep the cable in";
    ht_pro_text(s, UPDATE_X0, UPDATE_STATUS_Y, ht_pro_width(&mx_sb_32, status), &mx_sb_32, ht_rgb(DIM), status);

    char digits[4];
    snprintf(digits, sizeof digits, "%d", pct);
    const int sign_w = ht_pro_width(&mx_sb_52, "%"), sign_x = UPDATE_X1 - sign_w,
              digits_w = ht_pro_width(&mx_sb_112, digits);
    ht_pro_text(s, sign_x - UPDATE_SIGN_GAP - digits_w, UPDATE_PCT_Y, digits_w, &mx_sb_112, ht_rgb(INK), digits);
    ht_pro_text(s, sign_x, UPDATE_SIGN_Y, sign_w, &mx_sb_52, ht_rgb(INK), "%");

    const int fill = (UPDATE_X1 - UPDATE_X0) * pct / 100;
    ht_pro_rect_aa(s, UPDATE_X0, UPDATE_BAR_Y, UPDATE_X1 - UPDATE_X0, UPDATE_BAR_H, UPDATE_BAR_H / 2, ht_rgb(RIM));
    if (fill > 0)
        ht_pro_rect_aa(s, UPDATE_X0, UPDATE_BAR_Y, fill, UPDATE_BAR_H, min_u32(UPDATE_BAR_H / 2, fill / 2), ht_rgb(INK));
}

// The update's notice over a linked screen: a CARD pill with a 2 px rim, FAIL rim and words for the failure, RIM rim
// and INK words for "Updated to". It adds no hit: a tap on it lands on the screen under it.
static void notice(ht_scene_t *s, const char *text, bool bad)
{
    const int tw = ht_pro_width(&mx_sb_32, text), w = tw + 2 * NOTICE_PAD > NOTICE_MIN_W ? tw + 2 * NOTICE_PAD
                                                                                          : NOTICE_MIN_W;
    const int x = NOTICE_CX - w / 2;
    ht_pro_rect_aa(s, x, NOTICE_Y, w, NOTICE_H, NOTICE_H / 2, ht_rgb(bad ? FAIL : RIM));
    ht_pro_rect_aa(s, x + NOTICE_RIM, NOTICE_Y + NOTICE_RIM, w - 2 * NOTICE_RIM, NOTICE_H - 2 * NOTICE_RIM,
                   NOTICE_H / 2 - NOTICE_RIM, ht_rgb(CARD));
    ht_pro_text(s, NOTICE_CX - tw / 2, NOTICE_Y + (NOTICE_H - mx_sb_32.height) / 2, tw, &mx_sb_32,
                ht_rgb(bad ? FAIL : INK), text);
}

uint32_t max_view(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    ht_scene_clear(s, ht_rgb(GROUND));
    hits->n = 0;
    hits->band_x0 = hits->band_x1 = 0;
    hits->kind = screen->kind;
    hits->letter_lines = 0;
    hits->recap_rows = 0;
    if (screen->kind == MAX_SCREEN_UNLINKED || screen->kind == MAX_SCREEN_EMPTY || screen->kind == MAX_SCREEN_OVERVIEW) {
        hits->band_x0 = MAX_BAND_CELLS_X0;
        hits->band_x1 = MAX_BAND_CELLS_X1;
    }
    // The toast lies over the screen, so its hit comes first; over Talk it has none: a tap there sends. The update
    // screen owns the glass: no toast and no notice over it.
    const bool linked_screen = screen->kind != MAX_SCREEN_UNLINKED && screen->kind != MAX_SCREEN_UPDATE;
    const bool toasting = screen->toast && linked_screen && screen->kind != MAX_SCREEN_CARD;
    if (toasting && screen->kind != MAX_SCREEN_TALK)
        add_hit(hits, MAX_HIT_TOAST, TOAST_X, TOAST_Y, TOAST_W, TOAST_H, screen->toast->id);
    uint32_t next = UINT32_MAX;   // nothing on Not connected, No agents yet or Apps moves
    switch (screen->kind) {
    case MAX_SCREEN_UNLINKED:
        unlinked(s);
        break;
    case MAX_SCREEN_EMPTY: {
        app_column(s, screen);
        const int tw = ht_pro_width(&mx_sb_48, NO_AGENTS), span = RIGHT_LINE_X - COLUMN_LINE_X;
        ht_pro_text(s, COLUMN_LINE_X + (span - tw) / 2, EMPTY_Y, tw, &mx_sb_48, ht_rgb(DIM), NO_AGENTS);
        apps_hit(hits);
        if (screen->waiting > 0) bell_column(s, screen, hits);
        break;
    }
    case MAX_SCREEN_OVERVIEW:
        app_column(s, screen);
        next = overview(s, screen, now_ms, hits);
        break;
    case MAX_SCREEN_AGENT:
        next = agent_page(s, screen, now_ms, hits);
        break;
    case MAX_SCREEN_TALK:
        next = talk(s, screen->talk, now_ms, hits);
        break;
    case MAX_SCREEN_CARD:
        next = card(s, screen, now_ms, hits);
        break;
    case MAX_SCREEN_UPDATE:   // no hits, no band; a percent bumps the model's revision
        update(s, screen->update);
        break;
    case MAX_SCREEN_APPS:
        apps_page(s, screen, hits);
        break;
    case MAX_SCREEN_INBOX:
        next = inbox_page(s, screen, now_ms, hits);
        break;
    case MAX_SCREEN_CALM:   // no hits, no band
        next = inbox_calm(s, screen, now_ms);
        break;
    case MAX_SCREEN_SENT:
        inbox_sent(s);
        break;
    case MAX_SCREEN_TALK_LIST:
        next = max_view_talk_list(s, screen, now_ms, hits);
        break;
    }
    if (toasting) next = min_u32(next, toast(s, screen, now_ms));
    // Drawn last, over a toast; the feed's tick ends it and bumps the revision. Talk's lists draw why a row cannot talk
    // in the same pill for its 3 s (max_feed_list_pick); the update's notice comes first, and a Reply's notice is its
    // card's (decision 10).
    const char *talk_notice = screen->kind == MAX_SCREEN_TALK_LIST && screen->talk && !screen->talk->reply[0]
                                  ? max_talk_notice_now(screen->talk, now_ms) : NULL;
    if (screen->notice && linked_screen) {
        notice(s, screen->notice, screen->notice_bad);
    } else if (talk_notice) {
        notice(s, talk_notice, false);
        next = min_u32(next, screen->talk->notice_until - now_ms);
    }
    return next ? next : 1;
}

const max_hit_t *max_view_hit(const max_hits_t *hits, int x, int y)
{
    for (int i = 0; i < hits->n; i++) {
        const max_hit_t *h = &hits->hit[i];
        if (x >= h->x && x < h->x + h->w && y >= h->y && y < h->y + h->h) return h;
    }
    return NULL;
}

max_touch_t max_view_touch(const max_hits_t *hits, int x, int y)
{
    max_touch_t t = {max_view_hit(hits, x, y), 0, 0, false, false};
    if (t.hit && t.hit->kind == MAX_HIT_TOAST) return t;
    t.band_x0 = hits->band_x0;
    t.band_x1 = hits->band_x1;
    t.drag_ok = (hits->kind == MAX_SCREEN_CARD || hits->kind == MAX_SCREEN_INBOX) && t.hit &&
                t.hit->kind == MAX_HIT_NEED_OPEN;
    t.edges = hits->kind == MAX_SCREEN_INBOX || hits->kind == MAX_SCREEN_CALM || hits->kind == MAX_SCREEN_TALK_LIST;
    // A Done recap longer than its box scrolls by a drag on the box.
    if (hits->kind == MAX_SCREEN_AGENT && hits->recap_rows > TEXT_ROWS && x >= TEXT_X && x < TEXT_X + WIDE_W &&
        y >= TEXT_TOP && y < TEXT_TOP + TEXT_ROWS * TEXT_STEP)
        t.drag_ok = true;
    return t;
}
