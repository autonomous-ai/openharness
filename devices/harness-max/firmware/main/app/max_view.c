#include "max_view.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "max_app_icons.h"
#include "max_fonts.h"
#include "pod_mem.h"   // EXT_RAM_BSS_ATTR: the stage's light lives in PSRAM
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
#define SEPARATOR 0x1D1E25
#define VOICE 0x00FF2F
#define CARD 0x1C1E26
#define RIM 0x3D3F47
#define REPLY_FILL 0x0B2410
#define MID "\xc2\xb7"   // the chip's middle dot

#define UNLINKED_GAP 40
// The Overview (#5353's placement C): the app column left of its line at x 340, three cells to the glass's edge and no
// right column; the bell, while a card waits, at the column's foot. The column is centred as a group on one axis, half
// its width (#5440): the icon, each line of text on its own width, and the bell. It sits 24 px higher than #5440 put it,
// with or without the working line under the count, so nothing jumps as agents start and stop (#5922).
#define APP_ICON_Y 80
#define APP_ICON 104
#define APP_NAME_Y 208
#define COLUMN_LINE_X 340
#define APP_ICON_X ((COLUMN_LINE_X - APP_ICON) / 2)
#define APP_NAME_W (COLUMN_LINE_X - 56)   // the name alone on its line: every real app's name whole
#define APP_TEXT_X ((COLUMN_LINE_X - APP_NAME_W) / 2)
#define EMPTY_Y 200
#define COUNT_Y 272
#define WORKING_Y 310      // "N working" after its dot, the cells' line pitch under the count; ends at y 352, over the
#define WORKING_DOT 12     // bell's badge (y 362)
#define WORKING_GAP 10
#define CELL_X0 (COLUMN_LINE_X + 8)
#define CELL_STEP 524
#define CELL 516           // three end at x 1912
#define RAIL_H 8
#define SEPARATOR_DX (CELL + (CELL_STEP - CELL) / 2 - 1)   // from the cell's left, centred in the gap to the next
#define SEPARATOR_Y 32
#define SEPARATOR_H 416
#define PET_SIDE 112       // at zoom8 16, a 224 px square
#define PET_ZOOM8 16
#define FEET_Y 196
#define PET_ROOM 156       // v5: a pet, its "?" too, rises no higher than y 40, clear of the rail
#define MARK 72            // an engine with no pet: its logo, or the default mark
#define NAME_Y 214
#define NAME_INSET 24
#define NAME_W (CELL - 2 * NAME_INSET)
#define DETAIL_Y 272
#define DETAIL_STEP 38
#define DETAIL_INSET 32
#define DETAIL_W (CELL - 2 * DETAIL_INSET)
#define CHIP_Y 372
#define CHIP_H 60
#define CHIP_MAX (CELL - 48)
#define CHIP_DISC 14
#define CHIP_DISC_DX 26    // the border and the padding
#define CHIP_TEXT_DX 52    // the disc and the 12 px gap after it
#define CHIP_FRAME 104     // 2 + 24 + 14 + 12 before the text, 24 + 2 after

// An agent's page (#5920, the redesign's screens 2 and 5): the pet's strip at the left, whose tap is Back; the app's
// 44 px logo and the name on the header's row; the words from x 280 to x 1880. The card's < marks the strip's top
// (#5956); no next column, no state rail and no "Tap to talk" (#5455).
#define STRIP_W 240        // x 0..240: its tap opens the Overview, the one way back (swipes page)
#define PAGE_X STRIP_W     // the page's hit, x 240 to the glass's edge: a tap anywhere there starts Talk
#define PAGE_W (HT_WIDTH - PAGE_X)
#define PAGE_PET_X (STRIP_W / 2)
#define PAGE_FEET 316
#define PAGE_PET_SIDE (STRIP_W / 2)   // at zoom8 16 the pet's square is the strip: a scene too wide for it steps down
#define PAGE_PET_ROOM 300
#define STATE_TOP (PAGE_FEET + 22)    // the state word, under the pet
#define STATE_FACE mx_sb_36           // "Needs you", the widest, fits the strip
#define TEXT_X 280
#define TEXT_RIGHT 1880    // the words, and the age on the name's row, end here
#define WIDE_W (TEXT_RIGHT - TEXT_X)
#define LOGO 44            // the app's logo before the name, on the name's row
#define LOGO_Y 32
#define NAME_X (TEXT_X + LOGO + 12)
#define NAME_TOP 24
#define NAME_FACE mx_sb_44
#define CORNER_GAP 40      // between the name and what ends its row: the age, or the Working page's right column
#define LINE_TOP 104       // settled: the question or the recap
#define TEXT_FACE mx_rg_32 // the question, the Failed and Resting recap, and Working's latest sentence
#define TEXT_STEP 44
#define TEXT_ROWS 6        // the sixth ends by y 368, above the hint row
// The Done recap, larger to read (#5975, Diego's pick A of the mockup's section 14): Regular 38 in 54 px rows, the
// fifth ending by y 374. The other pages keep Regular 32 in 44 px rows, so the recap has its own face, pitch and rows.
#define RECAP_FACE mx_rg_38
#define RECAP_STEP 54
#define RECAP_ROWS 5
#define HINT_Y 404         // the notice or the reason: under the text
// Working, the stage (working.html A): the pet large on a lavender light at the left; at the right, big enough to read
// across a desk, the spinner word, the turn's clock with the steps so far, the live step and the latest sentence; a
// light sweeping along the foot. The strip's tap is still Back.
#define STAGE_X 60         // the light's box (closest-side ellipse, so its radii are half the box's), cut at the foot
#define STAGE_Y 120
#define STAGE_W 820
#define STAGE_BOX_H 380
#define STAGE_H (HT_HEIGHT - STAGE_Y)
#define FLOOR_X 150        // the floor's glow: an ellipse inside the light's box
#define FLOOR_Y 400
#define FLOOR_W 640
#define FLOOR_H 34
#define STAGE_PET_X 448    // the square's middle and the loop's feet: Claude's builder lands on the mockup's 244..684,
#define STAGE_FEET 430     // y 180..427
#define STAGE_PET_ZOOM8 14 // 1.75x: Claude's builder 440 x 247, 30 % under the 2x Diego found too big
#define STAGE_PET_SIDE 280 // at 1.75x a 490 px square: what the builder's loop reaches (its props too) fits at 1.75x
#define STAGE_PET_ROOM 300 // the pet rises no higher than y 127, under the header
#define RIGHT_X 960        // the right column, to x 1880
#define RIGHT_W (TEXT_RIGHT - RIGHT_X)
#define VERB_TOP 41
#define CLOCK_FACE mx_rg_150
#define CLOCK_TOP 68
#define COUNT_GAP 32       // "N steps" after the clock
#define COUNT_TOP 151
#define PILL_Y 270         // the live step: its spinner, its tool's tile, the tool and its target
#define PILL_H 64
#define PILL_PAD 24
#define PILL_GAP 14
#define SPINNER 26
#define SPINNER_R 11       // the ring's middle radius and band, in the 26 px
#define SPINNER_BAND 4
#define SPINNER_TURN 24    // degrees a beat (POD_PH_ANIM_MS): a turn in 15 beats, about a second
#define TILE 40
#define TILE_R 10
#define SAYS_TOP 362       // the latest sentence
#define WORK_HINT_Y 416    // the hint row, under the sentence
#define SWEEP_Y 474        // the light's 6 px track along the foot, and its beam
#define SWEEP_H 6
#define SWEEP_W 672        // 35 % of the glass
#define SWEEP_MS 2400      // from 40 % of its width left of the glass to 260 % of it in from the left
#define LIVE_FILL 0x2A2140
#define SPINNER_TRACK 0x3A3150
#define TILE_FILL 0x3B2F57
#define TILE_INK 0xE9DDFF
#define SWEEP_TRACK 0x15121D

// Talk (#5956, Diego's Variant B of the mockup's section 13): Working's stage, its light warm, the pet in Working's
// place listening or sending; the header as Working's; the right column centred on its middle: the word in warm ivory,
// the clock, the wave under it in mint (#5975) and "Tap to send"; the ✕ at the top right. No rail, no panel and no
// green: the word and the wave say voice, quietly.
#define IVORY 0xE9DCC9     // the word
#define MINT 0x8AD6C4      // the wave's bars and the glint: the one mint thing on the glass (#5975)
#define WARM 0xECD6BA      // the light's tint, (236, 214, 186)
#define DOTS 0x3A3D44      // Sending's settled wave
// The pet in Working's square, on its floor, its body half as wide again as the Working chef's (151 px; Diego, #5975):
// each scene's art has its own scale, so at Working's 1.75x the post box's body is 152 px but the listening one's 224.
// Listening draws at Working's 14 eighths (224 px; 13 would be 208, and 13.5 is no step), sending at 21 (228 px).
#define TALK_LISTEN_ZOOM8 14
#define TALK_SEND_ZOOM8 21
#define TALK_MID (RIGHT_X + RIGHT_W / 2)   // x 1420
#define WAVE_PITCH 10
#define BAR_W 4            // round ends: radius 2
#define BAR_MIN 4          // level 0
#define BAR_MAX 64         // level 15
#define WAVE_X (TALK_MID - ((MAX_TALK_WAVE - 1) * WAVE_PITCH + BAR_W) / 2)   // centred on x 1420: x 1023..1817
#define WAVE_MID 300       // under the clock's digits (y 109..218): the wave never meets the clock, however wide
#define WAVE_FADE 24       // the oldest bars fade in, from 25 % to full: 30 % of the wave
#define WAVE_FADE_FROM 25
#define TAP_TO_SEND_Y 386
#define GLINT_MS 2400      // Sending: a glint walks the dots once a pass, the head crossing in 1.44 s, then a rest
#define GLINT_STEP (1440 / MAX_TALK_WAVE)
#define GLINT_UP 170       // a dot rises to mint, then falls back
#define GLINT_DOWN 220
#define CLOSE_X 1830       // the ✕'s 44 px disc on the word's row, its middle (1852, 60)
#define CLOSE_Y 38
#define CLOSE_D 44
#define CLOSE_HIT 136      // its touch box, the glass's corner: x 1784..1920, y 0..136
#define MIC_W 30           // M2's mic glyph, 30 x 36, and the gap before the words after it
#define MIC_H 36
#define MIC_GAP 14

// The Needs you card (spec Part (b); #5921, Diego's round 3): < at the strip's top, the pet under it, the agent's app
// and name with k/N at the row's end, the question over the full height, and the 300 px column: Reply and Clarify at
// the top, Dismiss alone at the foot.
#define CARD_PET_X 120     // the strip's centre
#define CARD_FEET 316
#define CARD_PET_ROOM 176  // the pet, its "?" too, rises no higher than y 140, under <'s touch box
#define CARD_ROW_RIGHT 1540   // the name's row ends here, k/N right-aligned to it, 40 px short of the column
#define KN_Y 34
#define BACK_HIT_W 240     // <: the strip's top, x 0..240, y 0..140; the rest of the strip takes no tap
#define BACK_HIT_H 140
#define LETTER_X 280
#define LETTER_W (CARD_ROW_RIGHT - LETTER_X)   // 1260, to x 1540
#define LETTER_TOP 104     // under the daemon's line (or a Talk notice), the letter starts a pitch lower
#define LETTER_SHOW 4      // a line is drawn once 4 px of it are in the window (ph_need_text.c)
#define LETTER_FADE 28
#define COLUMN_X 1580      // the buttons, drawn 300 x 84
#define COLUMN_W 300
#define COLUMN_HIT_X 1556  // their touch boxes, x 1556..1920
#define BUTTON_DRAWN_H 84
#define BUTTON_R 20
#define BUTTON_FACE mx_sb_28
#define REPLY_Y 32         // its touch box y 0..128; Reply alone and a menu's Send keep it
#define REPLY_HIT_H 128
#define CLARIFY_Y 140      // y 128..248
#define CLARIFY_HIT_Y 128
#define CLARIFY_HIT_H 120
#define DISMISS_Y 364      // y 344..480: nothing between 248 and 344, so a slip off Clarify never dismisses
#define DISMISS_HIT_Y 344
#define DIM_PCT 40         // a button that takes no tap: every colour 40 % over the ground (ph_need.c)
#define ANSWER_Y 210
#define TAP_Y 264
#define OPEN_H (HT_HEIGHT - LETTER_TOP)   // the text opens the agent's app, to the glass's foot (a drag scrolls it)
// Claude Code's usage-limit menu (#5326), as the Pro draws it: the letter one line, the row's choices under it in the
// letter's column, Send alone at Reply's place in the column. The letter's open reaches down to the choices.
#define CHOICE_X LETTER_X
#define CHOICE_Y 208       // under the letter's line, which the daemon's line puts at y 152..200
#define CHOICE_W 680       // a label within the Pro's 600 px line, 40 px each side
#define CHOICE_LABEL_W 600
#define CHOICE_H 72
#define CHOICE_STEP 84     // the last ends at y 448, 32 px above the glass's foot
// The bell, while a card waits, on the Overview and No agents yet: at the app column's foot, level with the cells'
// chips (#5353's placement C).
#define BELL_DISC_X ((COLUMN_LINE_X - BELL_DISC) / 2)   // the 72 px disc: a 2 px rim round the card
#define BELL_DISC_Y CHIP_Y
#define BELL_DISC 72
#define BELL_SIZE 48       // v5's bell, its 52-unit viewBox drawn 48 px wide, centred on the disc
#define BELL_VIEW 52
#define BELL_X (BELL_DISC_X + (BELL_DISC - BELL_SIZE) / 2)
#define BELL_Y (BELL_DISC_Y + (BELL_DISC - BELL_SIZE) / 2)
#define BELL_STEPS 8       // chords a curve of the bell
#define BADGE_W 40         // the count's pill over the disc's top right: 40 px wide for one digit, 52 for two
#define BADGE_W2 52
#define BADGE_H 40
#define BADGE_Y (BELL_DISC_Y - 10)
#define BELL_HIT_X (BELL_DISC_X - 16)   // the bell's touch box round the disc and the badge, wider than a fingertip
#define BELL_HIT_Y 352
#define BELL_HIT 112

// The toast (v5's toast frame), over the Overview, No agents yet, an agent's page, Talk, Apps and the tab picker.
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

// The update (M5's mockup, C1): the headline and status from x 200, the percent right-aligned to x 1720, one bar across
// 200..1720 under them (C3: a RIM track, the INK fill).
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
#define NOTICE_CX (CELL_X0 + CELL_STEP + CELL / 2)
#define NOTICE_Y 368
#define NOTICE_H 72
#define NOTICE_PAD 36
#define NOTICE_MIN_W (CHIP_MAX + 8)   // wider than the widest chip, so no chip edge peeks out round it
#define NOTICE_MAX_W (2 * (HT_WIDTH - NOTICE_CX))   // centred there, the widest pill ends at the glass's right edge
#define NOTICE_RIM 2
// The Apps page (frame 09).
#define APPS_TITLE_X 40
#define APPS_TITLE_Y 40
#define APPS_TITLE_W 198
#define APPS_LINE_X 238    // Back's 2 px line; Back is the column left of it
#define APPS_CARD_X0 256
#define APPS_CARD_STEP 276
#define APPS_CARD_Y 32
#define APPS_CARD_W 264
#define APPS_CARD_H 416
#define APPS_CARD_R 28
#define APPS_ICON_DX 80    // the 104 px icon, centred on the card
#define APPS_ICON_Y 86     // the icon, the name and the count centred as one block in y 32..360, over Shown (#5922)
#define APPS_INSET 16      // the name and the count: centred in the card's 232 px inside it
#define APPS_TEXT_W 232
#define APPS_NAME_Y 212
#define APPS_COUNT_Y 264
#define SHOWN_Y 360        // the Shown pill: 52 px, 24 px padding inside its 2 px border, no disc
#define SHOWN_H 52
#define SHOWN_PAD 24
// The tab picker (#5922): Apps' header, Back and cards; a tab has no icon, so its name, its count and its working line
// stand centred in the card.
#define TABS_NAME_Y 174
#define TABS_COUNT_Y 226
#define TABS_WORKING_Y 264

// needs.c's ht_needs_scroll_end and this view agree on the letter: every Max build sets these (test/run.sh, golden.sh,
// main/CMakeLists.txt), seven lines of 48 px, six under a line (#5480).
_Static_assert(HT_NEEDS_PITCH == 48 && HT_NEEDS_WINDOW == 336 && HT_NEEDS_WINDOW_LINE == 288,
               "the Max's letter geometry");
// max_feed_recap_drag scrolls the recap's box by the rows this view draws.
_Static_assert(RECAP_STEP == MAX_RECAP_PITCH && RECAP_ROWS == MAX_RECAP_ROWS, "the Max's recap geometry");
// Talk's wave lies in the right column, and the glint ends its pass before the next one starts.
_Static_assert(WAVE_X >= RIGHT_X && (MAX_TALK_WAVE - 1) * GLINT_STEP + GLINT_UP + GLINT_DOWN < GLINT_MS, "Talk's wave");
// The page's hits and its swipe band meet at the strip's edge; the text ends above the hint row.
_Static_assert(PAGE_X == MAX_BAND_PAGE_X0 && MAX_BAND_PAGE_X1 == HT_WIDTH, "the agent page's band");
_Static_assert(LINE_TOP + TEXT_ROWS * TEXT_STEP <= HINT_Y && LINE_TOP + RECAP_ROWS * RECAP_STEP <= HINT_Y,
               "the hint row");
// The light's box reaches past the glass's foot (the image is cut there), and the floor lies inside it.
_Static_assert(STAGE_Y + STAGE_BOX_H >= HT_HEIGHT && FLOOR_X >= STAGE_X && FLOOR_X + FLOOR_W <= STAGE_X + STAGE_W &&
               FLOOR_Y + FLOOR_H <= HT_HEIGHT, "the stage");
// The three cells fit the glass, and the bell's touch box stays in the app column: it never takes a cell's touch.
_Static_assert(CELL_X0 + (MAX_PER_PAGE - 1) * CELL_STEP + CELL <= HT_WIDTH, "the Overview's cells");
_Static_assert(BELL_HIT_X + BELL_HIT <= COLUMN_LINE_X, "the bell's hit");

static const char NOT_CONNECTED[] = "Not connected", NO_AGENTS[] = "No agents yet",
                  LISTENING[] = "Listening", SENDING[] = "Sending", TAP_TO_SEND[] = "Tap to send", REPLY[] = "Reply",
                  AGAIN[] = "Again", CLARIFY[] = "Clarify", TAP_TO_OPEN[] = "Tap to open", APPS_TITLE[] = "Apps",
                  SHOWN[] = "Shown", SEND[] = "Send", DISMISS[] = "Dismiss",
                  TABS_TITLE[] = "Tabs";

// By max_state_t: the rail, dot and chip colour, and the chip's word.
static const unsigned STATE_COLOUR[] = {[MAX_STATE_NEEDS] = WAIT, [MAX_STATE_WORKING] = LAVENDER,
                                        [MAX_STATE_FAILED] = FAIL, [MAX_STATE_DONE] = DONE,
                                        [MAX_STATE_RESTING] = FAINT, [MAX_STATE_OFFLINE] = FAINT};
static const char *const STATE_WORD[] = {[MAX_STATE_NEEDS] = "Needs you", [MAX_STATE_WORKING] = "Working",
                                         [MAX_STATE_FAILED] = "Failed", [MAX_STATE_DONE] = "Done",
                                         [MAX_STATE_RESTING] = "Resting", [MAX_STATE_OFFLINE] = "Offline"};

static uint32_t min_u32(uint32_t a, uint32_t b) { return a < b ? a : b; }

// a's channels pct % of the way from b to a (ph_ink.c's ph_mix).
static unsigned mix(unsigned a, unsigned b, unsigned pct)
{
    unsigned r = 0;
    for (int sh = 0; sh <= 16; sh += 8) r |= ((((a >> sh) & 0xff) * pct + ((b >> sh) & 0xff) * (100 - pct)) / 100) << sh;
    return r;
}

// The text drawn `width` wide (ht_pro_text adds the ellipsis), centred in left..left + width by the smaller of its own
// width and that.
static void centred(ht_scene_t *s, int left, int width, int y, const ht_pro_font_t *f, unsigned ink, const char *text)
{
    const int w = ht_pro_width(f, text);
    ht_pro_text(s, left + (width - (w < width ? w : width)) / 2, y, width, f, ht_rgb(ink), text);
}

// ---- strokes ------------------------------------------------------------------------------------------------------
// The canvas has no lines, and pod_tri_inner refuses coordinates past 1023 px (pod_draw.c:647), which the Pro's 720 px
// glass never reaches and the Max's right half does. So a stroke is an alpha image, baked on its first frame: each
// pixel's coverage is its distance to the nearest segment across a one-pixel ramp centred on the edge (as pod_arc's),
// which makes the ends and the joins round. The images are static (the Apps page's Back chevron, the card's <, Talk's
// ✕ and the bell), drawn by the render task alone and never changed once baked, so an image run's pixels hold still
// for the damage pass. Segments and widths are in sixteenths of a px: the bell's curves fall between pixels.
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

// The Apps page's Back chevron (v5's, at its (60, 180)): 7 px ink strokes through (102, 188), (72, 220), (102, 252).
#define BACK_CHEVRON_W 38
#define BACK_CHEVRON_H 72
static uint16_t back_px[BACK_CHEVRON_W * BACK_CHEVRON_H];
static uint8_t back_alpha[BACK_CHEVRON_W * BACK_CHEVRON_H];
static const int16_t back_seg[][4] = {{P(102), P(188), P(72), P(220)}, {P(72), P(220), P(102), P(252)}};
static stroke_t back_chevron = {back_seg, 2, P(7), INK,
                                68, 184, BACK_CHEVRON_W, BACK_CHEVRON_H, back_px, back_alpha, false};
// The card's < (#5921), half the Apps page's chevron: 3.5 px strokes in the header's dim through (88, 38), (72, 54),
// (88, 70), on the name row's line. Every agent page marks its Back strip with it too (#5956), so both show the way
// back alike.
#define CARD_BACK_X 69
#define CARD_BACK_Y 35
#define CARD_BACK_W 22
#define CARD_BACK_H 38
static uint16_t card_back_px[CARD_BACK_W * CARD_BACK_H];
static uint8_t card_back_alpha[CARD_BACK_W * CARD_BACK_H];
static const int16_t card_back_seg[][4] = {{P(88), P(38), P(72), P(54)}, {P(72), P(54), P(88), P(70)}};
static stroke_t card_back = {card_back_seg, 2, P(7) / 2, DIM,
                             CARD_BACK_X, CARD_BACK_Y, CARD_BACK_W, CARD_BACK_H, card_back_px, card_back_alpha, false};
// Talk's ✕ (#5956): 3 px dim strokes 14 px across through its disc's middle.
#define CLOSE_CX (CLOSE_X + CLOSE_D / 2)
#define CLOSE_CY (CLOSE_Y + CLOSE_D / 2)
#define CLOSE_ARM 7
#define CLOSE_BOX (2 * CLOSE_ARM + 4)   // the arms grown by half the width and the ramp
static uint16_t close_px[CLOSE_BOX * CLOSE_BOX];
static uint8_t close_alpha[CLOSE_BOX * CLOSE_BOX];
static const int16_t close_seg[][4] = {
    {P(CLOSE_CX - CLOSE_ARM), P(CLOSE_CY - CLOSE_ARM), P(CLOSE_CX + CLOSE_ARM), P(CLOSE_CY + CLOSE_ARM)},
    {P(CLOSE_CX + CLOSE_ARM), P(CLOSE_CY - CLOSE_ARM), P(CLOSE_CX - CLOSE_ARM), P(CLOSE_CY + CLOSE_ARM)}};
static stroke_t close_mark = {close_seg, 2, P(3), DIM, CLOSE_CX - CLOSE_BOX / 2, CLOSE_CY - CLOSE_BOX / 2, CLOSE_BOX,
                              CLOSE_BOX, close_px, close_alpha, false};
// The bell: v5's outline, its 3.5-unit ink scaled with its viewBox to 3.25 px, its curves BELL_STEPS chords each
// (bell_path), in a box from (58, 388), 6 and 4 px into the bell's square: the outline spans (60.3, 390.5)..(91.7,
// 426.5), grown by half the width and the ramp. Tied to BELL_X and BELL_Y, so a moved disc moves the box with it.
#define BELL_BOX_X (BELL_X + 6)
#define BELL_BOX_Y (BELL_Y + 4)
#define BELL_W 36
#define BELL_H 41
#define BELL_SEGS (3 * BELL_STEPS + 5)   // two cubics and the clapper's half circle; two sides, the lip and its ends
static int16_t bell_seg[BELL_SEGS][4];
static uint16_t bell_px[BELL_W * BELL_H];
static uint8_t bell_alpha[BELL_W * BELL_H];
static stroke_t bell = {(const int16_t (*)[4])bell_seg, 0, (P(7) * BELL_SIZE + BELL_VIEW) / (2 * BELL_VIEW), INK,
                        BELL_BOX_X, BELL_BOX_Y, BELL_W, BELL_H, bell_px, bell_alpha, false};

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

// A viewBox coordinate in sixteenths of a unit (never negative: the path lies inside the viewBox) to sixteenths of a
// px from the bell's corner, BELL_SIZE / BELL_VIEW of it, rounded.
static int16_t bell_px_at(int corner, int v)
{
    return (int16_t)(P(corner) + (v * BELL_SIZE + BELL_VIEW / 2) / BELL_VIEW);
}

// A chord of the bell, from (x0, y0) to (x1, y1) in sixteenths of a unit of v5's viewBox.
static void bell_line(int x0, int y0, int x1, int y1)
{
    int16_t *g = bell_seg[bell.segs++];
    g[0] = bell_px_at(BELL_X, x0);
    g[1] = bell_px_at(BELL_Y, y0);
    g[2] = bell_px_at(BELL_X, x1);
    g[3] = bell_px_at(BELL_Y, y1);
}

// The cubic from p[0] by p[1] and p[2] to p[3] (viewBox units), in BELL_STEPS chords.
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

// The stroke's image, where it was baked.
static void stroke(ht_scene_t *s, stroke_t *k)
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
    ht_pro_image(s, k->x0, k->y0, &b);
}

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

static max_hit_t *add_hit(max_hits_t *hits, max_hit_kind_t kind, int x, int y, int w, int h_px, const char *id)
{
    if (hits->n >= MAX_VIEW_HITS) return NULL;
    max_hit_t *h = &hits->hit[hits->n++];
    *h = (max_hit_t){.kind = kind, .x = (int16_t)x, .y = (int16_t)y, .w = (int16_t)w, .h = (int16_t)h_px};
    pod_copy_str(h->agent, sizeof h->agent, id);
    return h;
}

// M2's mic glyph, MIC_W x MIC_H from (x, y): a capsule, the lower half of a ring under it and a stand.
static void mic(ht_scene_t *s, int x, int y, uint16_t ink)
{
    ht_pro_rect_aa(s, x + 9, y + 2, 12, 20, 6, ink);
    pod_arc(s, (x + 15) * 16, (y + 17) * 16, 11 * 16, 3 * 16, 270, 90, ink);
    ht_pro_rect(s, x + 14, y + 28, 3, 6, 0, ink);
}

// An app's baked icon at (x, y), Harness's own as any other's. An app with no baked icon (NULL) draws nothing (PM
// decision 6 on the plan): the screen names it.
static void app_icon(ht_scene_t *s, int x, int y, const max_app_icon_t *icon)
{
    if (icon) {
        const ht_pro_bitmap_t b = {icon->rgb565, icon->alpha, icon->size, icon->size, 0, NULL};
        ht_pro_image(s, x, y, &b);
    }
}

static void unlinked(ht_scene_t *s)
{
    const int tw = ht_pro_width(&mx_sb_52, NOT_CONNECTED);
    const int x0 = (HT_WIDTH - (APP_ICON + UNLINKED_GAP + tw)) / 2;
    // Tim's framed icon, the Desktop app's, in the old Harness mark's place (#5922).
    app_icon(s, x0, (HT_HEIGHT - APP_ICON) / 2, max_app_icon(POD_APP_HARNESS));
    // The text cell, not its ink, is centred: as the mockup's flex row centres the line box.
    ht_pro_text(s, x0 + APP_ICON + UNLINKED_GAP, (HT_HEIGHT - mx_sb_52.height) / 2, tw, &mx_sb_52, ht_rgb(DIM),
                NOT_CONNECTED);
}

// The shown app's 104 px icon and its whole name, alone on its line, both centred on the column's axis, and the
// column's line.
static void app_column(ht_scene_t *s, const max_screen_t *screen)
{
    app_icon(s, APP_ICON_X, APP_ICON_Y, max_app_icon(screen->app_id));
    centred(s, APP_TEXT_X, APP_NAME_W, APP_NAME_Y, &mx_sb_46, INK, screen->app_name);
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

void max_view_page_age(const max_screen_t *screen, uint32_t now_ms, char *out, size_t n)
{
    const pod_agent_t *a = screen->cell[0];
    const max_state_t st = screen->cell_state[0];
    out[0] = 0;
    if ((st != MAX_STATE_DONE && st != MAX_STATE_FAILED) || !a->has_act) return;
    const uint32_t since = now_ms - a->act_ms;
    char age[16];
    pod_fmt_age(age, sizeof age, (int32_t)since > 0 ? since / 1000 : 0);
    if (strcmp(age, "now")) snprintf(out, n, "%s ago", age);
    else snprintf(out, n, "%s", age);
}

// The ms until a chip's or a page's age next reads differently (pod_fmt_age: "now", then minutes, hours, days);
// UINT32_MAX when it shows no age.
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
// most `room` tall; with no pet, its 72 px logo or the Pro's default mark. `started`: when the scene began,
// which times a scene that plays once (Talk's sending one) and ASK's "?" bubble. Returns the ms until its next beat.
static uint32_t pet_from(ht_scene_t *s, const char *engine, pod_scene_t scene, int cx, int feet, int side, int room,
                         unsigned zoom8, uint32_t now_ms, uint32_t started)
{
    int ink = pod_pet_ink_h(engine, scene, side, zoom8);
    if (ink > room) {
        // Too tall at 2x (Codex's HD pet, a tall scene): a smaller square, still at zoom8 16 so the "?" stays, fits
        // the room. The player zooms in steps, not in proportion to the side, so it steps down from the first guess.
        side = side * room / ink;
        while ((ink = pod_pet_ink_h(engine, scene, side, zoom8)) > room && side > 1) side--;
    }
    if (ink) {
        pod_pet_draw_black(s, cx - side / 2, feet - ink / 2 - side / 2, side, engine, scene, now_ms, started, zoom8);   // the glass is black (#4912)
        return pod_pet_next_beat_ms(engine, scene, now_ms, started);
    }
    if (!pod_logo_draw(s, cx - MARK / 2, feet - MARK, MARK, engine)) {
        // No pet and no logo: the Pro's default mark (PM decision 7). Either is still, so it sets no redraw time.
        pod_mark_default_big(s, cx - MARK / 2, feet - MARK, MARK, ht_rgb(GROUND));
    }
    return UINT32_MAX;
}

// pet_from for every scene but Talk's: its start is as good as boot. The player reads an age past int32 as 0, which would
// freeze the "?" bubble after 24.8 days up: the start keeps only the clock's top bit, so the age stays below 2^31 (and is
// the clock itself before then).
static uint32_t pet_at(ht_scene_t *s, const char *engine, pod_scene_t scene, int cx, int feet, int side, int room,
                       unsigned zoom8, uint32_t now_ms)
{
    return pet_from(s, engine, scene, cx, feet, side, room, zoom8, now_ms, now_ms & 0x80000000u);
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

// The header's left, on an agent's page, Talk and the Needs you card (#5921): the app's logo, then the name, stopping
// CORNER_GAP short of what ends the row at `corner_x` (the age, the Working page's right column, the card's k/N or its
// column, or nothing). No app name: the logo says it (#5920). An app with no baked logo leaves no gap: the name starts
// where the logo would.
static void header(ht_scene_t *s, const char *app_id, const char *name, int corner_x)
{
    const max_app_icon_t *logo = max_app_icon_44(app_id);
    app_icon(s, TEXT_X, LOGO_Y, logo);
    const int x = logo ? NAME_X : TEXT_X, end = corner_x < TEXT_RIGHT ? corner_x - CORNER_GAP : TEXT_RIGHT;
    ht_pro_text(s, x, NAME_TOP, end - x, &NAME_FACE, ht_rgb(INK), name);
}

// The live step's spinner on (cx, cy): its ring, and a quarter of it in lavender turning clockwise SPINNER_TURN
// degrees a beat. Returns the ms until it next turns.
static uint32_t spinner(ht_scene_t *s, int cx, int cy, uint32_t now_ms)
{
    const int turn = (int)(now_ms / POD_PH_ANIM_MS % (360 / SPINNER_TURN)) * SPINNER_TURN;
    pod_arc(s, cx * 16, cy * 16, SPINNER_R * 16, SPINNER_BAND * 16, 0, 180, ht_rgb(SPINNER_TRACK));
    pod_arc(s, cx * 16, cy * 16, SPINNER_R * 16, SPINNER_BAND * 16, 90 - turn, 45, ht_rgb(LAVENDER));
    return POD_PH_ANIM_MS - now_ms % POD_PH_ANIM_MS;
}

// 4 x 4 Bayer thresholds, sixteenths: a slow ramp alternates its two nearest RGB565 levels instead of banding.
static const uint8_t BAYER[4][4] = {{0, 8, 2, 10}, {12, 4, 14, 6}, {3, 11, 1, 9}, {15, 7, 13, 5}};

// One channel, 0..255 in sixteenths of a level, down to `bits` with the dither's threshold at (x, y).
static unsigned dither(unsigned v16, int bits, int x, int y)
{
    const unsigned step = 256u >> bits, level = v16 / (16 * step), frac = v16 % (16 * step) * 16 / (16 * step);
    const unsigned max = (1u << bits) - 1;
    return level + (frac > BAYER[y & 3][x & 3] && level < max);
}

// How far (x, y) lies out from the middle (cx, cy) of an ellipse of radii rx, ry: 0 in its middle, 1 on its edge.
// ht_pro_isqrt of the square in 1/1024ths: no libm, which the host builds do not link.
static float ellipse_out(float x, float y, float cx, float cy, float rx, float ry)
{
    const float u = (x - cx) / rx, v = (y - cy) / ry, q = u * u + v * v;
    return q >= 4 ? 2 : (float)ht_pro_isqrt((unsigned)(q * 1048576)) / 1024;
}

// The stage's light and its floor glow over the black ground, as the mockup's two radial gradients: the light in its
// colour at `mid` in its middle, `at60` at 60 % of the way out and none at its edge; the floor `floor` in its middle,
// none at its edge. Working's is lavender at 30, 8 and 35 %; Talk's a warm white at 9, 2.5 and 10 % (#5956), so faint
// that its outer ramp lies under one RGB565 step: only the bake's dither draws it, so each is its own opaque image in
// PSRAM (590 KB each), baked once by max_view_bake in one pass over the shared shapes, then copied where the glass is
// redrawn. A tint applied per frame would lose that dither and cost the render path a multiply a pixel.
typedef struct { unsigned colour; float mid, at60, floor; uint16_t *px; } light_t;
static EXT_RAM_BSS_ATTR uint16_t stage_px[STAGE_W * STAGE_H], talk_px[STAGE_W * STAGE_H];
static const light_t WORK_LIGHT = {LAVENDER, 0.30f, 0.08f, 0.35f, stage_px},
                     TALK_LIGHT = {WARM, 0.09f, 0.025f, 0.10f, talk_px};
static uint16_t beam[SWEEP_W];   // the sweep's beam: one row, lavender in its middle fading to the track at its ends

// Pixel (x, y) of light l, d and fd out from the light's and the floor's middles (ellipse_out).
static void light_at(const light_t *l, int x, int y, float d, float fd)
{
    const float light = d < 0.6f ? l->mid - (l->mid - l->at60) * d / 0.6f
                        : d < 1     ? l->at60 * (1 - (d - 0.6f) / 0.4f)
                                    : 0;
    const float floor = fd < 1 ? l->floor * (1 - fd) : 0, a = light + floor - light * floor;   // the floor over it
    const unsigned r = (unsigned)(a * ((l->colour >> 16) & 0xff) * 16);
    const unsigned g = (unsigned)(a * ((l->colour >> 8) & 0xff) * 16), b = (unsigned)(a * (l->colour & 0xff) * 16);
    l->px[y * STAGE_W + x] = (uint16_t)(dither(r, 5, x, y) << 11 | dither(g, 6, x, y) << 5 | dither(b, 5, x, y));
}

void max_view_bake(void)
{
    for (int y = 0; y < STAGE_H; y++)
        for (int x = 0; x < STAGE_W; x++) {
            const float px = STAGE_X + x + 0.5f, py = STAGE_Y + y + 0.5f;
            const float d = ellipse_out(px, py, STAGE_X + STAGE_W / 2.0f, STAGE_Y + STAGE_BOX_H / 2.0f, STAGE_W / 2.0f,
                                        STAGE_BOX_H / 2.0f);
            const float fd = ellipse_out(px, py, FLOOR_X + FLOOR_W / 2.0f, FLOOR_Y + FLOOR_H / 2.0f, FLOOR_W / 2.0f,
                                         FLOOR_H / 2.0f);
            light_at(&WORK_LIGHT, x, y, d, fd);
            light_at(&TALK_LIGHT, x, y, d, fd);
        }
    for (int i = 0; i < SWEEP_W; i++)
        beam[i] = ht_rgb(mix(LAVENDER, SWEEP_TRACK, (unsigned)(100 - abs(2 * i + 1 - SWEEP_W) * 100 / SWEEP_W)));
}

static void stage_light(ht_scene_t *s, const light_t *l)
{
    const ht_pro_bitmap_t img = {l->px, NULL, STAGE_W, STAGE_H, 0, NULL};
    ht_pro_image(s, STAGE_X, STAGE_Y, &img);
}

// The light along the foot: its track across the glass, and the beam crossing it every SWEEP_MS, drawn on each of the
// track's rows, cut to the glass. Returns the ms until it next moves (it moves on the beat).
static uint32_t sweep(ht_scene_t *s, uint32_t now_ms)
{
    ht_pro_rect(s, 0, SWEEP_Y, HT_WIDTH, SWEEP_H, 0, ht_rgb(SWEEP_TRACK));
    const int x = -2 * SWEEP_W / 5 + (int)(now_ms % SWEEP_MS * 3 * SWEEP_W / SWEEP_MS);   // 3 widths a pass
    const int x0 = x < 0 ? 0 : x, x1 = x + SWEEP_W > HT_WIDTH ? HT_WIDTH : x + SWEEP_W;
    if (x1 > x0) {
        const ht_pro_bitmap_t row = {beam + (x0 - x), NULL, (uint16_t)(x1 - x0), 1, 0, NULL};
        for (int y = SWEEP_Y; y < SWEEP_Y + SWEEP_H; y++) ht_pro_image(s, x0, y, &row);
    }
    return POD_PH_ANIM_MS - now_ms % POD_PH_ANIM_MS;
}

static const char TOOL_DOT[] = " " MID " ";   // the daemon's step: "Tool · target" (cableSession.ts)

// The newest step that is a tool: a tool's name before the dot. The model also files the sentence the agent moved on
// from as a step (pod_model.c, turn.activity), which is no tool. NULL when the steps hold none.
static const char *live_tool(const pod_agent_t *a)
{
    for (int i = 0; i < a->step_count; i++) {
        const char *dot = strstr(a->steps[i], TOOL_DOT);
        if (dot && dot > a->steps[i]) return a->steps[i];
    }
    return NULL;
}

// The live step's pill: a lavender rim round its deep fill, the spinner, the tool's tile (">_" for Bash, else the
// tool's first letter), the tool in ink and its target dim, cut to the column. Returns the ms until the spinner next
// turns.
static uint32_t live_step(ht_scene_t *s, const char *step, uint32_t now_ms)
{
    char tool[POD_STEP_BYTES] = "";
    const char *dot = strstr(step, TOOL_DOT), *target = dot + strlen(TOOL_DOT);   // live_tool's: a tool before its dot
    memcpy(tool, step, (size_t)(dot - step));
    char glyph[8] = ">_";
    if (strcmp(tool, "Bash")) {   // the first letter, whole: a UTF-8 sequence is one letter
        size_t n = 1;
        while (tool[n] && ((unsigned char)tool[n] & 0xc0) == 0x80 && n < sizeof glyph - 1) n++;
        memcpy(glyph, tool, n);
        glyph[n] = 0;
    }
    const int tool_x = RIGHT_X + PILL_PAD + SPINNER + PILL_GAP + TILE + PILL_GAP, max_w = RIGHT_W;
    const int tool_w = ht_pro_width(&mx_sb_30, tool), room = max_w - PILL_PAD - (tool_x - RIGHT_X);
    const int shown_tool = tool_w < room ? tool_w : room;
    const int target_x = tool_x + shown_tool + PILL_GAP, target_room = RIGHT_X + max_w - PILL_PAD - target_x;
    const int target_w = *target && target_room > 0 ? (ht_pro_width(&mx_rg_30, target) < target_room
                                                           ? ht_pro_width(&mx_rg_30, target) : target_room) : 0;
    const int w = (target_w ? target_x + target_w : tool_x + shown_tool) + PILL_PAD - RIGHT_X;
    const int mid = PILL_Y + PILL_H / 2;
    // The Pro's one-pixel stroke run cannot draw a 2 px rim, so it is two rects, as the chip's.
    ht_pro_rect_aa(s, RIGHT_X, PILL_Y, w, PILL_H, PILL_H / 2, ht_rgb(LAVENDER));
    ht_pro_rect_aa(s, RIGHT_X + 2, PILL_Y + 2, w - 4, PILL_H - 4, PILL_H / 2 - 2, ht_rgb(LIVE_FILL));
    const uint32_t next = spinner(s, RIGHT_X + PILL_PAD + SPINNER / 2, mid, now_ms);
    const int tile_x = RIGHT_X + PILL_PAD + SPINNER + PILL_GAP;
    ht_pro_rect_aa(s, tile_x, mid - TILE / 2, TILE, TILE, TILE_R, ht_rgb(TILE_FILL));
    centred(s, tile_x, TILE, mid - mx_sb_28.height / 2, &mx_sb_28, TILE_INK, glyph);
    ht_pro_text(s, tool_x, mid - mx_sb_30.height / 2, shown_tool, &mx_sb_30, ht_rgb(INK), tool);
    if (target_w) ht_pro_text(s, target_x, mid - mx_rg_30.height / 2, target_w, &mx_rg_30, ht_rgb(DIM), target);
    return next;
}

// Working, the stage: the light, the pet on it, the header (the name stops short of the right column), and the right
// column: the spinner word, the clock and the steps so far, the live step (the newest tool the Max holds: a step has no
// end of its own, so the newest is the one under way) and the latest sentence; then the sweep. Returns the ms until one of
// them next changes.
static uint32_t page_working(ht_scene_t *s, const max_screen_t *screen, const pod_agent_t *a, uint32_t now_ms)
{
    stage_light(s, &WORK_LIGHT);
    uint32_t next = pet_at(s, a->engine, scene_of(a, MAX_STATE_WORKING), STAGE_PET_X, STAGE_FEET, STAGE_PET_SIDE,
                           STAGE_PET_ROOM, STAGE_PET_ZOOM8, now_ms);
    header(s, screen->app_id, a->name, RIGHT_X);
    char word[sizeof a->verb + 4];
    spinner_word(a, word, sizeof a->verb);
    strcat(word, "\xe2\x80\xa6");   // "…", as the Pro's status line ends it
    ht_pro_text(s, RIGHT_X, VERB_TOP, RIGHT_W, &mx_sb_30, ht_rgb(LAVENDER), word);
    char clock[16];
    pod_fmt_elapsed(clock, sizeof clock, pod_agent_secs(a, now_ms));
    tabular_draw(s, RIGHT_X, CLOCK_TOP, &CLOCK_FACE, INK, clock);
    if (a->step_total > 0) {   // none before the first step, and none unknown
        char count[24];
        snprintf(count, sizeof count, a->step_total == 1 ? "%d step" : "%d steps", a->step_total);
        const int x = RIGHT_X + tabular_width(&CLOCK_FACE, clock) + COUNT_GAP;
        ht_pro_text(s, x, COUNT_TOP, TEXT_RIGHT - x, &mx_rg_30, ht_rgb(REST), count);
    }
    const char *tool = live_tool(a);
    if (tool) next = min_u32(next, live_step(s, tool, now_ms));
    ht_pro_text(s, RIGHT_X, SAYS_TOP, RIGHT_W, &TEXT_FACE, ht_rgb(DIM), a->activity);
    next = min_u32(next, sweep(s, now_ms));
    return min_u32(next, pod_agent_timer_ms(a, now_ms));
}

// The paragraph's rows, walked a row at a time: rows first..first + RECAP_ROWS - 1 are kept in `kept`. Returns the
// rows.
static int recap_rows(const char *text, int first, char kept[RECAP_ROWS][POD_ROW_MAX])
{
    char row[2][POD_ROW_MAX];
    int r = 0;
    for (const char *p = text; next_row(&p, &RECAP_FACE, WIDE_W, row); r++)
        if (r >= first && r < first + RECAP_ROWS) memcpy(kept[r - first], row[0], POD_ROW_MAX);
    return r;
}

// The Done recap's box (frame 07): the recap as one paragraph, its sentences joined with one space, RECAP_ROWS (five)
// rows from the scroll, held so the box never runs past the last row; that row ends with dots when the model cut the
// recap, and a row the box reaches by scrolling gets none. The page redraws every pet frame, so the rows are counted and
// kept in one walk; a scroll past the end (a stale one, after a shorter recap) walks again for the last five. Returns
// the rows.
static int recap_box(ht_scene_t *s, const pod_agent_t *a, int scroll)
{
    // A 2 KB recap's paragraph is too big for the render task's stack; only the render task draws, so one buffer.
    static char text[POD_RECAP_BYTES];
    pod_model_recap_joined(a, text, sizeof text);
    char kept[RECAP_ROWS][POD_ROW_MAX];
    int first = scroll < 0 ? 0 : scroll;
    const int total = recap_rows(text, first, kept), end = total > RECAP_ROWS ? total - RECAP_ROWS : 0;
    if (first > end) recap_rows(text, first = end, kept);
    const int n = total - first < RECAP_ROWS ? total - first : RECAP_ROWS;
    if (n && first + n == total && a->recap_cut) ellipsis(kept[n - 1]);
    for (int r = 0; r < n; r++)
        ht_pro_text(s, TEXT_X, LINE_TOP + r * RECAP_STEP, WIDE_W, &RECAP_FACE, ht_rgb(WORDS), kept[r]);
    return total;
}

// The header with the turn's age at the end of its row (Done, Failed), and the text: the question; on Done the recap's
// box; else (Failed, Resting) the recap's lines, each starting a row, the last row taking the rest of its line and
// ending with dots when lines follow it or the recap was cut. Returns the Done recap's rows, else 0.
static int page_settled(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms)
{
    const pod_agent_t *a = screen->cell[0];
    const max_state_t st = screen->cell_state[0];
    char age[24];
    max_view_page_age(screen, now_ms, age, sizeof age);
    const int age_x = age[0] ? TEXT_RIGHT - ht_pro_width(&NAME_FACE, age) : TEXT_RIGHT;
    header(s, screen->app_id, a->name, age_x);
    if (age[0]) ht_pro_text(s, age_x, NAME_TOP, TEXT_RIGHT - age_x, &NAME_FACE, ht_rgb(DIM), age);
    if (st == MAX_STATE_DONE) return recap_box(s, a, screen->recap_scroll);

    char rows[TEXT_ROWS][POD_ROW_MAX];
    int n = 0;
    if (st == MAX_STATE_NEEDS) {
        const char *q = pod_model_asks(screen->model, a);
        n = wrap(q ? q : "", &TEXT_FACE, WIDE_W, TEXT_ROWS, rows);
    } else {
        int i = 0;
        for (; i < a->recap_lines && n < TEXT_ROWS; i++)
            n += wrap(a->recap + a->line_at[i], &TEXT_FACE, WIDE_W, TEXT_ROWS - n, rows + n);
        // Lines the six rows leave out (then n is TEXT_ROWS), or a recap the model cut (pod_agent_t.recap_cut).
        if (n && (i < a->recap_lines || a->recap_cut)) ellipsis(rows[n - 1]);
    }
    for (int r = 0; r < n; r++)
        ht_pro_text(s, TEXT_X, LINE_TOP + r * TEXT_STEP, WIDE_W, &TEXT_FACE, ht_rgb(WORDS), rows[r]);
    return 0;
}

// The hint row, under the text (Working: under the right column's sentence): the notice for its 3 s (ink), else why the
// agent cannot talk (dim), else nothing: a tap anywhere on the page starts Talk, and says so no more (#5455). Returns
// the ms until the notice ends.
static uint32_t hint_row(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms)
{
    const bool working = screen->cell_state[0] == MAX_STATE_WORKING;
    const int x = working ? RIGHT_X : TEXT_X, y = working ? WORK_HINT_Y : HINT_Y, w = TEXT_RIGHT - x;
    const char *notice = screen->talk ? max_talk_notice_now(screen->talk, now_ms) : NULL;
    if (notice) {
        ht_pro_text(s, x, y, w, &mx_sb_32, ht_rgb(INK), notice);
        return screen->talk->notice_until - now_ms;
    }
    if (screen->why) ht_pro_text(s, x, y, w, &mx_sb_32, ht_rgb(DIM), screen->why);
    return UINT32_MAX;
}

// Working, the stage; settled, the pet in the strip with its state word under it (none on Done: its age and recap say
// it, #5455) and the text; then the hint row. The strip's tap is Back (the Overview); right of it a tap starts Talk and
// a swipe pages. Returns the ms until one of them next changes.
static uint32_t agent_page(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    const pod_agent_t *a = screen->cell[0];
    const max_state_t st = screen->cell_state[0];
    uint32_t next;
    if (st == MAX_STATE_WORKING) {
        next = page_working(s, screen, a, now_ms);
    } else {
        next = pet_at(s, a->engine, scene_of(a, st), PAGE_PET_X, PAGE_FEET, PAGE_PET_SIDE, PAGE_PET_ROOM, PET_ZOOM8,
                      now_ms);
        if (st != MAX_STATE_DONE) centred(s, 0, STRIP_W, STATE_TOP, &STATE_FACE, STATE_COLOUR[st], STATE_WORD[st]);
        hits->recap_rows = (int16_t)page_settled(s, screen, now_ms);
        next = min_u32(next, age_next_ms(a, st, now_ms));
    }
    next = min_u32(next, hint_row(s, screen, now_ms));
    stroke(s, &card_back);   // the card's <, over the pet: it marks the strip as the way back; the whole strip takes it
    add_hit(hits, MAX_HIT_BACK, 0, 0, STRIP_W, HT_HEIGHT, a->id);
    add_hit(hits, MAX_HIT_PAGE, PAGE_X, 0, PAGE_W, HT_HEIGHT, a->id);
    hits->band_x0 = MAX_BAND_PAGE_X0;
    hits->band_x1 = MAX_BAND_PAGE_X1;
    return next ? next : 1;
}

// ---- buttons ------------------------------------------------------------------------------------------------------

typedef struct { unsigned rim, fill, ink; int edge; } button_t;
// Dismiss is the quiet one (#5921): no fill, its label dim.
static const button_t REPLY_BUTTON = {VOICE, REPLY_FILL, VOICE, 3}, CLARIFY_BUTTON = {RIM, CARD, INK, 2},
                      DISMISS_BUTTON = {RIM, GROUND, DIM, 2};

// A button's shape at (x, y): its rim round its fill, every colour pct % over the ground.
static void button_box(ht_scene_t *s, int x, int y, int w, int h, const button_t *b, unsigned pct)
{
    ht_pro_rect_aa(s, x, y, w, h, BUTTON_R, ht_rgb(mix(b->rim, GROUND, pct)));
    ht_pro_rect_aa(s, x + b->edge, y + b->edge, w - 2 * b->edge, h - 2 * b->edge, BUTTON_R - b->edge,
                   ht_rgb(mix(b->fill, GROUND, pct)));
}

// A button drawn w x BUTTON_DRAWN_H at (x, y), its label centred in it, after the mic glyph when `with_mic`. Off,
// every colour is mixed DIM_PCT over the ground, and the caller adds no hit for it.
static void button_at(ht_scene_t *s, int x, int y, int w, const button_t *b, const char *label, bool with_mic, bool on)
{
    const unsigned pct = on ? 100 : DIM_PCT, ink = mix(b->ink, GROUND, pct);
    button_box(s, x, y, w, BUTTON_DRAWN_H, b, pct);
    const int ty = y + (BUTTON_DRAWN_H - BUTTON_FACE.height) / 2;
    if (!with_mic) {
        centred(s, x, w, ty, &BUTTON_FACE, ink, label);
        return;
    }
    const int tw = ht_pro_width(&BUTTON_FACE, label), lx = x + (w - (MIC_W + MIC_GAP + tw)) / 2;
    mic(s, lx, y + (BUTTON_DRAWN_H - MIC_H) / 2, ht_rgb(ink));
    ht_pro_text(s, lx + MIC_W + MIC_GAP, ty, tw, &BUTTON_FACE, ht_rgb(ink), label);
}

// ---- Talk ---------------------------------------------------------------------------------------------------------

// Listening's wave: MAX_TALK_WAVE bars, the newest on the right, each the 1-2-1 mean of its level and its neighbours'
// (an end bar counts itself for the one it lacks), so the fine bars read as a voice's contour rather than a comb; the
// oldest WAVE_FADE fade in from WAVE_FADE_FROM % over the ground.
static void wave(ht_scene_t *s, const max_talk_t *t)
{
    unsigned level[MAX_TALK_WAVE];
    for (int k = 0; k < MAX_TALK_WAVE; k++) level[k] = max_talk_bar(t, MAX_TALK_WAVE - 1 - k);
    for (int k = 0; k < MAX_TALK_WAVE; k++) {
        const unsigned sum = level[k ? k - 1 : k] + 2 * level[k] + level[k < MAX_TALK_WAVE - 1 ? k + 1 : k];
        const int h = BAR_MIN + (int)sum * (BAR_MAX - BAR_MIN) / (4 * (MAX_TALK_LEVELS - 1));
        const unsigned pct = k < WAVE_FADE ? WAVE_FADE_FROM + (100 - WAVE_FADE_FROM) * (unsigned)k / WAVE_FADE : 100;
        ht_pro_rect_aa(s, WAVE_X + k * WAVE_PITCH, WAVE_MID - h / 2, BAR_W, h, BAR_W / 2,
                       ht_rgb(mix(MINT, GROUND, pct)));
    }
}

// Sending's wave, settled: a BAR_W dot in each bar's place, and a glint walking along them: each dot rises to mint
// over GLINT_UP ms and falls back over GLINT_DOWN, GLINT_STEP after the one before, a pass every GLINT_MS. Returns the
// ms until a dot next changes: the beat while the glint crosses, as Working's sweep moves, else the next pass.
static uint32_t glint(ht_scene_t *s, uint32_t now_ms)
{
    const uint32_t pass = now_ms % GLINT_MS;
    for (int k = 0; k < MAX_TALK_WAVE; k++) {
        const uint32_t p = (pass + GLINT_MS - (uint32_t)(k * GLINT_STEP)) % GLINT_MS;
        const uint32_t pct = p < GLINT_UP                ? p * 100 / GLINT_UP
                             : p < GLINT_UP + GLINT_DOWN ? (GLINT_UP + GLINT_DOWN - p) * 100 / GLINT_DOWN
                                                         : 0;
        ht_pro_rect_aa(s, WAVE_X + k * WAVE_PITCH, WAVE_MID - BAR_W / 2, BAR_W, BAR_W, BAR_W / 2,
                       ht_rgb(mix(MINT, DOTS, pct)));
    }
    return pass < (MAX_TALK_WAVE - 1) * GLINT_STEP + GLINT_UP + GLINT_DOWN ? POD_PH_ANIM_MS - now_ms % POD_PH_ANIM_MS
                                                                          : GLINT_MS - pass;
}

// Talk, from the copy max_talk made at the start: it still draws after its agent leaves the list. STARTING draws as
// LISTENING (max_talk reads its clock 0:00 and its wave flat). On Working's stage (#5956): the warm light, the pet
// listening or sending, the header (the agent's app and name alone, as the Pro's voice screen, cut where Working's is),
// and centred in the right column the word, the clock (the clip's length, dim, once sent), and the wave with "Tap to
// send" under it, or the dots and their glint; the ✕ at the top right. Returns the ms until it next changes.
static uint32_t talk(ht_scene_t *s, const max_talk_t *t, uint32_t now_ms, max_hits_t *hits)
{
    const bool sending = t->phase == MAX_TALK_SENDING;
    stage_light(s, &TALK_LIGHT);
    // Sending plays once from the send, then holds its last pose; listening loops on the clock and reads no start.
    uint32_t next = pet_from(s, t->engine, sending ? POD_SCENE_SEND : POD_SCENE_LISTEN, STAGE_PET_X, STAGE_FEET,
                             STAGE_PET_SIDE, STAGE_PET_ROOM, sending ? TALK_SEND_ZOOM8 : TALK_LISTEN_ZOOM8, now_ms,
                             t->sent_ms);
    header(s, t->host, t->name, RIGHT_X);
    centred(s, RIGHT_X, RIGHT_W, VERB_TOP, &mx_sb_30, IVORY, sending ? SENDING : LISTENING);
    char clock[16];
    pod_fmt_elapsed(clock, sizeof clock, max_talk_clock_s(t, now_ms));
    tabular_draw(s, TALK_MID - tabular_width(&CLOCK_FACE, clock) / 2, CLOCK_TOP, &CLOCK_FACE, sending ? DIM : INK,
                 clock);
    if (sending) {
        next = min_u32(next, glint(s, now_ms));
    } else {
        wave(s, t);
        centred(s, RIGHT_X, RIGHT_W, TAP_TO_SEND_Y, &mx_rg_30, DIM, TAP_TO_SEND);
    }
    // The Pro's one-pixel stroke run cannot draw a 2 px rim, so the disc is two rects, as the chip's.
    ht_pro_rect_aa(s, CLOSE_X, CLOSE_Y, CLOSE_D, CLOSE_D, CLOSE_D / 2, ht_rgb(RIM));
    ht_pro_rect_aa(s, CLOSE_X + 2, CLOSE_Y + 2, CLOSE_D - 4, CLOSE_D - 4, CLOSE_D / 2 - 2, ht_rgb(CARD));
    stroke(s, &close_mark);

    // The ✕'s box first: it lies inside the send's. Once sent, a tap elsewhere has nothing to send.
    add_hit(hits, MAX_HIT_CLOSE, HT_WIDTH - CLOSE_HIT, 0, CLOSE_HIT, CLOSE_HIT, t->agent);
    if (!sending) add_hit(hits, MAX_HIT_SEND, 0, 0, HT_WIDTH, HT_HEIGHT, t->agent);
    // While the mic is open the wave takes a sample a render step, 100 ms after the last: the redraw is due then, so an
    // early wake (a pet's beat, a feed notice) does not push the sample out. Before the mic opens, a step every 100 ms;
    // while sending the pet and the glint move.
    if (t->phase == MAX_TALK_LISTENING)
        next = min_u32(next, MAX_TALK_WAVE_MS - min_u32(now_ms - t->wave_ms, MAX_TALK_WAVE_MS - 1));
    else if (!sending)
        next = min_u32(next, MAX_TALK_WAVE_MS);
    return next ? next : 1;
}

// The bell while a card waits, on the Overview and No agents yet: its disc at the app column's foot, v5's bell on it,
// the badge with the count over the disc's top right, and the bell's hit. The count is at most 36 (20 rows and 16
// entries): one or two digits.
static void bell_at_foot(ht_scene_t *s, const max_screen_t *screen, max_hits_t *hits)
{
    // The Pro's one-pixel stroke run cannot draw v5's 2 px rim, so it is two rects.
    ht_pro_rect_aa(s, BELL_DISC_X, BELL_DISC_Y, BELL_DISC, BELL_DISC, BELL_DISC / 2, ht_rgb(RIM));
    ht_pro_rect_aa(s, BELL_DISC_X + 2, BELL_DISC_Y + 2, BELL_DISC - 4, BELL_DISC - 4, BELL_DISC / 2 - 2, ht_rgb(CARD));
    if (!bell.baked) bell_path();
    stroke(s, &bell);
    char count[12];
    snprintf(count, sizeof count, "%d", screen->waiting);
    // The mockup sets the badge's left 0.6 of its width in from the disc's right edge, rounded.
    const int w = count[1] ? BADGE_W2 : BADGE_W, x = BELL_DISC_X + BELL_DISC - (3 * w + 2) / 5;
    ht_pro_rect_aa(s, x, BADGE_Y, w, BADGE_H, BADGE_H / 2, ht_rgb(WAIT));
    centred(s, x, w, BADGE_Y + (BADGE_H - mx_bd_28.height) / 2, &mx_bd_28, GROUND, count);
    add_hit(hits, MAX_HIT_BELL, BELL_HIT_X, BELL_HIT_Y, BELL_HIT, BELL_HIT, "");
}

// "1 agent" or "N agents": the app column's count and an Apps card's.
static void agents_text(int n, char *out, size_t cap)
{
    if (n == 1) snprintf(out, cap, "1 agent");
    else snprintf(out, cap, "%d agents", n);
}

// "N working" after a lavender dot, the pair centred in left..left + width with its cell from y (#5922); nothing at 0.
static void working_line(ht_scene_t *s, int left, int width, int y, int n)
{
    if (n <= 0) return;
    char text[24];
    snprintf(text, sizeof text, "%d working", n);
    const int tw = ht_pro_width(&mx_rg_30, text), x = left + (width - (WORKING_DOT + WORKING_GAP + tw)) / 2;
    ht_pro_rect_aa(s, x, y + (mx_rg_30.height - WORKING_DOT) / 2, WORKING_DOT, WORKING_DOT, WORKING_DOT / 2,
                   ht_rgb(LAVENDER));
    ht_pro_text(s, x + WORKING_DOT + WORKING_GAP, y, tw, &mx_rg_30, ht_rgb(DIM), text);
}

// The app column opens Apps (frames 01 and 11), or the tab picker while it names a picked tab of 2+ (#5922). Its hit
// follows the cells' and the bell's: the cells keep their places, and max_view_hit, which takes the first hit holding
// the touch, finds the bell in its box over the column.
static void apps_hit(max_hits_t *hits, const max_screen_t *screen)
{
    add_hit(hits, screen->column_tabs ? MAX_HIT_TABS : MAX_HIT_APPS, 0, 0, COLUMN_LINE_X, HT_HEIGHT, "");
}

// The app column's count and working line, the cells and, while a card waits, the bell. Returns the ms until a cell
// next changes.
static uint32_t overview(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    char count[24];
    agents_text(screen->agents, count, sizeof count);
    centred(s, APP_TEXT_X, APP_NAME_W, COUNT_Y, &mx_rg_30, DIM, count);
    working_line(s, APP_TEXT_X, APP_NAME_W, WORKING_Y, screen->working);

    uint32_t next = UINT32_MAX;
    const int cells = screen->cells < MAX_PER_PAGE ? screen->cells : MAX_PER_PAGE;
    for (int i = 0; i < cells; i++) {
        if (i) ht_pro_rect(s, CELL_X0 + (i - 1) * CELL_STEP + SEPARATOR_DX, SEPARATOR_Y, 2, SEPARATOR_H, 0,
                           ht_rgb(SEPARATOR));
        next = min_u32(next, draw_cell(s, screen, i, now_ms, hits));
    }
    if (screen->waiting > 0) bell_at_foot(s, screen, hits);
    apps_hit(hits, screen);
    return next ? next : 1;
}

// ---- the Apps page ------------------------------------------------------------------------------------------------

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

// A card's border at x (lavender on the shown one) round the ground: Apps' and the tab picker's.
static void card_frame(ht_scene_t *s, int x, bool shown)
{
    ht_pro_rect_aa(s, x, APPS_CARD_Y, APPS_CARD_W, APPS_CARD_H, APPS_CARD_R, ht_rgb(shown ? LAVENDER : SEPARATOR));
    ht_pro_rect_aa(s, x + 2, APPS_CARD_Y + 2, APPS_CARD_W - 4, APPS_CARD_H - 4, APPS_CARD_R - 2, ht_rgb(GROUND));
}

// One card at x: its frame, the 104 px icon, the name cut to the card, the count and Shown. No dots (#5922): the count
// says it.
static void app_card(ht_scene_t *s, int x, const pod_app_t *a, bool shown)
{
    card_frame(s, x, shown);
    app_icon(s, x + APPS_ICON_DX, APPS_ICON_Y, max_app_icon(a->id));
    centred(s, x + APPS_INSET, APPS_TEXT_W, APPS_NAME_Y, &mx_sb_36, INK, a->name);
    char count[24];
    agents_text(a->count, count, sizeof count);
    centred(s, x + APPS_INSET, APPS_TEXT_W, APPS_COUNT_Y, &mx_rg_30, DIM, count);
    if (shown) shown_pill(s, x);
}

// One tab's card at x (#5922): its frame, its name cut to the card, its count, its working line and Shown.
static void tab_card(ht_scene_t *s, int x, const pod_tab_t *t, int agents, int working, bool shown)
{
    card_frame(s, x, shown);
    centred(s, x + APPS_INSET, APPS_TEXT_W, TABS_NAME_Y, &mx_sb_36, INK, t->name);
    char count[24];
    agents_text(agents, count, sizeof count);
    centred(s, x + APPS_INSET, APPS_TEXT_W, TABS_COUNT_Y, &mx_rg_30, DIM, count);
    working_line(s, x + APPS_INSET, APPS_TEXT_W, TABS_WORKING_Y, working);
    if (shown) shown_pill(s, x);
}

// The title, Back's chevron and line, Back's hit and the swipe band: Apps' and the tab picker's.
static void picker_header(ht_scene_t *s, const char *title, max_hits_t *hits)
{
    ht_pro_text(s, APPS_TITLE_X, APPS_TITLE_Y, APPS_TITLE_W, &mx_sb_46, ht_rgb(INK), title);
    stroke(s, &back_chevron);
    ht_pro_rect(s, APPS_LINE_X, 0, 2, HT_HEIGHT, 0, ht_rgb(LINE));
    add_hit(hits, MAX_HIT_BACK, 0, 0, APPS_LINE_X, HT_HEIGHT, "");
    hits->band_x0 = MAX_BAND_APPS_X0;
    hits->band_x1 = MAX_BAND_APPS_X1;
}

// The header and this page's cards, with each card's hit: a card's hit carries its row's id, so a list that changes
// after the frame still picks the app drawn. A page with fewer than six cards leaves the rest of the glass empty; with
// none, the header and Back alone.
static void apps_page(ht_scene_t *s, const max_screen_t *screen, max_hits_t *hits)
{
    picker_header(s, APPS_TITLE, hits);
    const int cards = screen->app_cards < MAX_APPS_PER_PAGE ? screen->app_cards : MAX_APPS_PER_PAGE;
    for (int i = 0; i < cards; i++) {
        const int x = APPS_CARD_X0 + i * APPS_CARD_STEP;
        app_card(s, x, screen->app_card[i], i == screen->app_shown_card);
        add_hit(hits, MAX_HIT_APP, x, APPS_CARD_Y, APPS_CARD_W, APPS_CARD_H, screen->app_card[i]->id);
    }
}

// Choose a tab (#5922), as Apps: a card's hit carries its tab's id, so the pick follows the tab drawn.
static void tabs_page(ht_scene_t *s, const max_screen_t *screen, max_hits_t *hits)
{
    picker_header(s, TABS_TITLE, hits);
    const int cards = screen->tab_cards < MAX_APPS_PER_PAGE ? screen->tab_cards : MAX_APPS_PER_PAGE;
    for (int i = 0; i < cards; i++) {
        const int x = APPS_CARD_X0 + i * APPS_CARD_STEP;
        tab_card(s, x, screen->tab_card[i], screen->tab_agents[i], screen->tab_working[i], i == screen->tab_shown_card);
        add_hit(hits, MAX_HIT_TAB, x, APPS_CARD_Y, APPS_CARD_W, APPS_CARD_H, screen->tab_card[i]->id);
    }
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
static int lay_out(const char *t, ht_need_line_t *out)
{
    int n = 0;
    size_t pos = 0;
    while (n < HT_NEEDS_TEXT_LINES) {
        pos += strspn(t + pos, " \n");
        if (!t[pos]) break;
        size_t fit = pos, q = pos;
        for (;;) {   // grow the line a word at a time
            q += strcspn(t + q, " \n");
            if (q - pos >= HT_TEXT_BYTES || line_width(t + pos, q - pos) > LETTER_W) break;
            fit = q;
            q += strspn(t + q, " ");
            if (!t[q] || t[q] == '\n') break;
        }
        if (fit == pos) {   // its first word, up to q, does not fit: break it, never past it
            for (size_t e = pos; e < q;) {
                size_t next = e + 1;
                while (continuation(t[next])) next++;
                if (next - pos >= HT_TEXT_BYTES || (e > pos && line_width(t + pos, next - pos) > LETTER_W)) break;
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
static int letter_layout(const pod_model_t *m, const ht_need_t *row, const char **text, ht_need_line_t *lines)
{
    for (size_t i = 0; i < sizeof m->texts.slot / sizeof m->texts.slot[0]; i++) {
        const ht_need_text_t *t = &m->texts.slot[i];
        if (!t->held || strcmp(t->id, row->id)) continue;
        const int n = lay_out(t->text, lines);
        if (n) {
            *text = t->text;
            return n;
        }
    }
    *text = row->text;
    return lay_out(row->text, lines);
}

// The n lines of text in their window from `top`, `window` px tall, `scroll` px down (held to the end). A line is drawn
// once LETTER_SHOW px of it are in the window. The scene has no clip: a letter that overflows paints the ground a pitch
// past each edge of the window, over what of a line falls there, and fades an edge with more beyond it
// (ph_need_text.c). Draw it before what sits within a pitch of its window.
static void letter(ht_scene_t *s, int top, int window, const char *text, const ht_need_line_t *lines, int n, int scroll)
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
        ht_pro_text(s, LETTER_X, y + lead, LETTER_W, &mx_rg_36, ht_rgb(WORDS), row);
    }
    if (!end) return;   // every line in the window: nothing to cover or fade
    const uint16_t ground = ht_rgb(GROUND);
    ht_pro_rect(s, LETTER_X, top - HT_NEEDS_PITCH, LETTER_W, HT_NEEDS_PITCH, 0, ground);
    ht_pro_rect(s, LETTER_X, bottom, LETTER_W, HT_NEEDS_PITCH, 0, ground);
    if (scroll > 1) pod_fade(s, LETTER_X, top, LETTER_W, LETTER_FADE, true, ground);
    if (end - scroll > 1) pod_fade(s, LETTER_X, bottom - LETTER_FADE, LETTER_W, LETTER_FADE, false, ground);
}

// Claude Code's usage-limit menu (#5326), as ph_need.c decides it: the row's choices down the letter's column, the one
// picked as Reply, the rest as Clarify, each label in the button's face within 600 px, and Send at Reply's place. A
// pick sends nothing; Send sends it, and reads Sending until the list answers. Off (no link, a send of any page out)
// every one is dimmed and takes no tap; Send is, too, until a choice is picked. Their hits: the choices, then Send.
static void menu(ht_scene_t *s, const pod_model_t *m, const ht_need_t *row, max_hits_t *hits)
{
    const ht_needs_t *n = &m->needs;
    const bool on = m->linked && !n->sending[0];
    const unsigned pct = on ? 100 : DIM_PCT;
    for (int i = 0; i < row->opts; i++) {
        const button_t *b = row->pick == i + 1 ? &REPLY_BUTTON : &CLARIFY_BUTTON;
        const int y = CHOICE_Y + i * CHOICE_STEP;
        button_box(s, CHOICE_X, y, CHOICE_W, CHOICE_H, b, pct);
        centred(s, CHOICE_X + (CHOICE_W - CHOICE_LABEL_W) / 2, CHOICE_LABEL_W, y + (CHOICE_H - BUTTON_FACE.height) / 2,
                &BUTTON_FACE, mix(b->ink, GROUND, pct), row->opt[i].label);
        max_hit_t *h = on ? add_hit(hits, MAX_HIT_NEED_PICK, CHOICE_X, y, CHOICE_W, CHOICE_H, row->id) : NULL;
        if (h) h->opt = (uint8_t)i;
    }
    const bool sending = n->sending_kind == HT_NEED_PICK && !strcmp(n->sending, row->id), send = on && row->pick;
    button_at(s, COLUMN_X, REPLY_Y, COLUMN_W, &REPLY_BUTTON, sending ? SENDING : SEND, false, send);
    if (send) add_hit(hits, MAX_HIT_NEED_SEND, COLUMN_HIT_X, 0, HT_WIDTH - COLUMN_HIT_X, REPLY_HIT_H, row->id);
}

// The card on its page's row, as ph_need.c decides it, in Diego's round 3 (#5921): < back to Apps; the pet; the app's
// logo, the name and k/N; the card's line (max_feed_card_line: the daemon's, or its Reply's Talk notice for 3 s,
// decision 10); the letter; the row's buttons, a menu's choices and Send (#5326), or where to answer it; Dismiss. Its
// hits: <, the choices and the buttons that take a tap, Dismiss, then the text, and with no buttons the column above
// Dismiss too. Returns the ms until the pet's next beat or the notice's end.
static uint32_t card(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits)
{
    const pod_model_t *m = screen->model;
    const ht_needs_t *n = &m->needs;
    const ht_need_t *row = ht_needs_page(n);
    hits->band_x0 = MAX_BAND_CARD_X0;
    hits->band_x1 = MAX_BAND_CARD_X1;
    // <: the question waits again, and the Apps page opens (max_feed_card_back).
    stroke(s, &card_back);
    add_hit(hits, MAX_HIT_NEED_BACK, 0, 0, BACK_HIT_W, BACK_HIT_H, row ? row->id : "");
    if (!row) return UINT32_MAX;   // no page: the feed closes the card, and < until it does

    uint32_t next = UINT32_MAX;
    const char *line = max_feed_card_line(n, row, screen->talk, now_ms);
    if (screen->talk && line == screen->talk->notice) next = screen->talk->notice_until - now_ms;
    const char *text;
    ht_need_line_t laid[HT_NEEDS_TEXT_LINES];
    const int lines = letter_layout(m, row, &text, laid);
    hits->letter_lines = (int16_t)lines;
    // A menu's letter is its one line: the choices are under it.
    const bool picks = row->act & HT_NEED_PICK;
    letter(s, line ? LETTER_TOP + HT_NEEDS_PITCH : LETTER_TOP,
           picks ? HT_NEEDS_PITCH : line ? HT_NEEDS_WINDOW_LINE : HT_NEEDS_WINDOW, text, laid, lines, row->scroll);
    if (line) ht_pro_text(s, LETTER_X, LETTER_TOP, LETTER_W, &mx_sb_32, ht_rgb(INK), line);

    const char *who, *engine;
    pod_model_need_who(m, row, &who, &engine);
    next = min_u32(next, pet_at(s, engine, POD_SCENE_ASK, CARD_PET_X, CARD_FEET, PET_SIDE, CARD_PET_ROOM, PET_ZOOM8,
                                now_ms));
    // At the name row's end: how long ago its agent asked, in the Pro's words (#5973, ph_need.c's pod_fmt_age), then k/N
    // over the rows held, which are all a swipe reaches (#5826). The name runs up to them; the card wakes when the age's
    // words next change.
    const uint64_t age_ms = ht_need_age_ms(row, now_ms);
    char corner[32];
    pod_fmt_age(corner, sizeof corner, (uint32_t)(age_ms / 1000));
    const size_t used = strlen(corner);
    if (n->count >= 2) snprintf(corner + used, sizeof corner - used, " " MID " %d/%d", n->index + 1, n->count);
    const int corner_w = ht_pro_width(&mx_sb_30, corner), corner_x = CARD_ROW_RIGHT - corner_w;
    ht_pro_text(s, corner_x, KN_Y, corner_w, &mx_sb_30, ht_rgb(DIM), corner);
    next = min_u32(next, pod_age_next_ms(age_ms));
    // The held agent's host gives the logo; a row whose agent is not listed has none.
    const pod_agent_t *a = pod_model_find(m, row->agent);
    header(s, a ? a->host : NULL, who, corner_x);

    // Off with no link, or while a send of any page is on its way. A menu has Send alone.
    const bool on = m->linked && !n->sending[0], voice = !picks && row->act & HT_NEED_VOICE,
               clarify = !picks && row->act & HT_NEED_CLARIFY;
    if (voice)
        button_at(s, COLUMN_X, REPLY_Y, COLUMN_W, &REPLY_BUTTON, strcmp(n->again, row->id) ? REPLY : AGAIN, true, on);
    if (clarify) {
        const bool sending = n->sending_kind == HT_NEED_CLARIFY && !strcmp(n->sending, row->id);
        button_at(s, COLUMN_X, CLARIFY_Y, COLUMN_W, &CLARIFY_BUTTON, sending ? SENDING : CLARIFY, false, on);
    }
    // Dismiss drops the question, as the Pro's ✕ (POD_A_NEED_IGNORE), on every card.
    button_at(s, COLUMN_X, DISMISS_Y, COLUMN_W, &DISMISS_BUTTON, DISMISS, false, on);
    if (!row->act && (row->kind == HT_NEED_PANE || row->where[0])) {   // a proceeding card has nowhere to answer
        if (row->kind != HT_NEED_PANE) {
            char answer[sizeof row->where + 16];
            snprintf(answer, sizeof answer, "Answer in %s", row->where);
            centred(s, COLUMN_X, COLUMN_W, ANSWER_Y, &mx_sb_34, INK, answer);
        }
        centred(s, COLUMN_X, COLUMN_W, TAP_Y, &mx_rg_30, REST, TAP_TO_OPEN);
    }

    if (picks) menu(s, m, row, hits);
    const int column_w = HT_WIDTH - COLUMN_HIT_X;
    if (voice && on) add_hit(hits, MAX_HIT_NEED_REPLY, COLUMN_HIT_X, 0, column_w, REPLY_HIT_H, row->id);
    if (clarify && on)
        add_hit(hits, MAX_HIT_NEED_CLARIFY, COLUMN_HIT_X, CLARIFY_HIT_Y, column_w, CLARIFY_HIT_H, row->id);
    if (on)
        add_hit(hits, MAX_HIT_NEED_IGNORE, COLUMN_HIT_X, DISMISS_HIT_Y, column_w, HT_HEIGHT - DISMISS_HIT_Y, row->id);
    add_hit(hits, MAX_HIT_NEED_OPEN, LETTER_X, LETTER_TOP, LETTER_W, picks ? CHOICE_Y - LETTER_TOP : OPEN_H, row->id);
    // With no buttons the whole card opens the app: the column above Dismiss too, where Answer in and Tap to open sit.
    if (!row->act) add_hit(hits, MAX_HIT_NEED_OPEN, COLUMN_HIT_X, 0, column_w, DISMISS_HIT_Y, row->id);
    return next ? next : 1;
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

// The notice over a linked screen: a CARD pill with a 2 px rim, FAIL rim and words for the update's failure, RIM rim
// and INK words for "Updated to" and the daemon's toasts. It adds no hit: a tap on it lands on the screen under it. A
// line wider than the glass leaves (a name the font cannot draw is "[U+XXXX]" a character) is cut to fit with "...".
static void notice(ht_scene_t *s, const char *text, bool bad)
{
    const int full = ht_pro_width(&mx_sb_32, text), cap = NOTICE_MAX_W - 2 * NOTICE_PAD;
    const int tw = full < cap ? full : cap, w = tw + 2 * NOTICE_PAD > NOTICE_MIN_W ? tw + 2 * NOTICE_PAD : NOTICE_MIN_W;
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
    // The toast lies over the screen, so its hit comes first; over Talk it has none: a tap there is Talk's, which
    // sends while listening and does nothing once sent. The update screen owns the glass: no toast and no notice over
    // it.
    const bool linked_screen = screen->kind != MAX_SCREEN_UNLINKED && screen->kind != MAX_SCREEN_UPDATE;
    const bool toasting = screen->toast && linked_screen && screen->kind != MAX_SCREEN_CARD;
    if (toasting && screen->kind != MAX_SCREEN_TALK)
        add_hit(hits, MAX_HIT_TOAST, TOAST_X, TOAST_Y, TOAST_W, TOAST_H, screen->toast->id);
    uint32_t next = UINT32_MAX;   // nothing on Not connected, No agents yet, Apps or the tab picker moves
    switch (screen->kind) {
    case MAX_SCREEN_UNLINKED:
        unlinked(s);
        break;
    case MAX_SCREEN_EMPTY: {
        app_column(s, screen);
        // Centred on the cells' span, right of the column's line to the glass's edge.
        const int tw = ht_pro_width(&mx_sb_48, NO_AGENTS), span = HT_WIDTH - COLUMN_LINE_X;
        ht_pro_text(s, COLUMN_LINE_X + (span - tw) / 2, EMPTY_Y, tw, &mx_sb_48, ht_rgb(DIM), NO_AGENTS);
        if (screen->waiting > 0) bell_at_foot(s, screen, hits);
        apps_hit(hits, screen);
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
    case MAX_SCREEN_TABS:
        tabs_page(s, screen, hits);
        break;
    }
    if (toasting) next = min_u32(next, toast(s, screen, now_ms));
    // Drawn last, over a toast; the feed's tick ends it and bumps the revision.
    if (screen->notice && linked_screen) notice(s, screen->notice, screen->notice_bad);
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
    max_touch_t t = {max_view_hit(hits, x, y), 0, 0, false};
    if (t.hit && t.hit->kind == MAX_HIT_TOAST) return t;
    t.band_x0 = hits->band_x0;
    t.band_x1 = hits->band_x1;
    t.drag_ok = hits->kind == MAX_SCREEN_CARD && t.hit && t.hit->kind == MAX_HIT_NEED_OPEN;
    // A Done recap longer than its box scrolls by a drag on the box.
    if (hits->kind == MAX_SCREEN_AGENT && hits->recap_rows > RECAP_ROWS && x >= TEXT_X && x < TEXT_X + WIDE_W &&
        y >= LINE_TOP && y < LINE_TOP + RECAP_ROWS * RECAP_STEP)
        t.drag_ok = true;
    return t;
}
