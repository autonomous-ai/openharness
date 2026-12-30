#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "terminal.h"

// The Needs you rows, in the frame's order (the daemon sends the newest first), and the screen that shows them (Diego,
// 2026-11-30). Pure: every time is the caller's `now`, and what is drawn or sent is the caller's too. A row's state is of
// its id, in RAM, for as long as the row is in the list: after a reboot or a replug every row is behind the pill.
#define HT_NEEDS_MAX 20
#define HT_NEEDS_DEAD_MS 700u       // P2: nothing takes a touch this long after the screen or its page came by itself
#define HT_NEEDS_QUIET_MS 2000u     // P2: the last touch must be this old before it may
#define HT_NEEDS_CLARIFY_MS 80000u  // P15: past the longest route's 75 s
#define HT_NEEDS_TEXT_BYTES 960     // the daemon's 956 B and the end
#define HT_NEEDS_TEXT_LINES 48      // Inter 30's widest letter is ~30 px: 480 letters can need ~44 lines of 340 px
#define HT_NEEDS_TEXT_RETRY_MS 1000u
#define HT_NEEDS_PITCH 43           // a line of the text window
#define HT_NEEDS_WINDOW 258         // six lines, y 94..352

typedef enum { HT_NEED_CARD, HT_NEED_WAIT, HT_NEED_PANE } ht_need_kind_t;
// BEHIND the pill; AHEAD: may take the screen, once nothing stands in its way; OPENED: its page has been on the glass;
// ASIDE: and that screen was closed.
typedef enum { HT_NEED_BEHIND, HT_NEED_AHEAD, HT_NEED_OPENED, HT_NEED_ASIDE } ht_need_state_t;
enum { HT_NEED_VOICE = 1, HT_NEED_CLARIFY = 2 };
typedef struct {
    char id[16], agent[48], name[40], engine[12], machine[40], text[240], where[24];
    uint8_t act, kind, state;
    // once: the pill counts it only until `seen`, a person saw its page here (C7, Diego 2026-12-02), and `stamp` is the
    // daemon's of its last newness, 0: never new. `seen` is of its id, as `state` is, for as long as `once` and its stamp
    // stay as they were: another stamp is a new need under the same id, whether or not its frame rang.
    bool ring, take, once, seen;
    uint16_t scroll;   // the text's offset in px, of its id as `state` is; it fits the struct's padding
    uint64_t stamp;
} ht_need_t;
typedef struct {
    ht_need_t row[HT_NEEDS_MAX];
    int count, total, index;
    uint32_t opened_ms, sending_until;   // opened_ms: the screen opened, or the page shown changed by itself
    char sending[16], request[24];   // the row whose Voice or Clarify is on its way, "" = none
    char again[16];                  // the row whose Voice heard nothing, the caller's to set; until its page is left
    char line_id[16], line[120];     // the row with a line over its text; until its page is left or the next press
    uint8_t sending_kind;
    bool by_itself;
} ht_needs_t;
// All but `connected` is what the screen waits for.
typedef struct {
    bool rest;   // the clock is up, or the computer has just unlocked: a row that waits may come too
    bool connected, updating, booting, voice, question, form, draft, selecting, stopping, switching, told, finger;
    uint32_t last_touch;
} ht_needs_guard_t;
// A card's whole text, asked of the daemon for the page on the glass and the next. Its own struct, not in ht_needs_t,
// which must stay under 9 KB.
typedef struct {
    char id[16], text[HT_NEEDS_TEXT_BYTES];   // id "": the slot is free
    ht_lv_line_t line[HT_NEEDS_TEXT_LINES];
    uint8_t lines;      // laid out by the caller as the text lands
    bool held;          // the text has landed
    uint8_t asks;       // since the last page change, frame or replug: 0, 1 or 2
    uint32_t asked_ms;
} ht_need_text_t;
typedef struct { ht_need_text_t slot[2]; } ht_need_texts_t;

// A card with no button and nowhere to answer it waits on nobody; every other row is a Needs you row.
bool ht_need_proceeds(const ht_need_t *);
// The whole list. The page of a row that went moves to another that is open or ahead, and after its Voice or Clarify to any
// Needs you row: the next, else the nearest before; it came by itself. After a Voice it is not open yet: the caller opens
// it once the words have reached. With none no page is open: the caller closes the screen. A row that is given `take` again (the person left again, a quiet row's turn ended) is ahead again, but for one
// whose page was on the glass. True: some row rings.
bool ht_needs_replace(ht_needs_t *, const ht_need_t *rows, int count, int total, uint32_t now);
// The row to open by itself now, or NULL: the first ahead, or with g->rest the first that waits on the person, behind the
// pill or set aside alike, as on the Pro (Diego, 2026-12-17). The one place that says which row may come by itself.
const ht_need_t *ht_needs_due(const ht_needs_t *, const ht_needs_guard_t *, bool showing, uint32_t now);
bool ht_needs_open(ht_needs_t *, const char *id, bool by_itself, uint32_t now);
// The screen closed, in whatever way: without this the row a gone one hands its page to counts as seen.
void ht_needs_aside(ht_needs_t *);
const ht_need_t *ht_needs_page(const ht_needs_t *);
bool ht_needs_turn(ht_needs_t *, int delta);          // false: past an end
// To the Needs you row after the page's, else the nearest before it. False: there is none, and the page stays.
bool ht_needs_next(ht_needs_t *);
// The page, or where its row went, the next one that is open, else the nearest before it. False: none is.
bool ht_needs_seen(ht_needs_t *);
// Whether a contact that began at `touch_began` counts for nothing.
bool ht_needs_dead(const ht_needs_t *, uint32_t touch_began, uint32_t now);
// What that agent's face waits with: its newest row that is not a card, the first in the frame's order; NULL: it has none.
// A card never shows on the face, which keeps the agent's last recap; it is behind the pill and on its page (Diego,
// 2026-12-03).
const ht_need_t *ht_needs_of(const ht_needs_t *, const char *agent);
// A person is behind the page on the glass: they opened it, turned to it, or touched it past its dead time. Only the
// caller knows, so nothing here marks it.
void ht_needs_saw(ht_needs_t *);
bool ht_needs_counts(const ht_needs_t *, const char *agent);   // the pill counts it: a row of its is not once and seen
// The pill's count (the name is the old bell's): each row that counts, two of one agent two, as the page's k/N (Diego,
// 2026-12-03).
int ht_needs_bell(const ht_needs_t *);
// One at a time, over every page. A Clarify has a request and ends at its result, with its row or after 80 s. A Voice
// has none and ends at its result or with its row: a recording and its upload have limits of their own.
bool ht_needs_send(ht_needs_t *, const char *id, uint8_t kind, const char *request, uint32_t now);
// False: not of the send that is on its way. A Voice that failed with no line shows none: its own screen said why.
bool ht_needs_result(ht_needs_t *, const char *id, const char *request, bool ok, const char *line);
bool ht_needs_tick(ht_needs_t *, uint32_t now);       // true: the 80 s are over, and its row says so
void ht_needs_forget(ht_needs_t *);

// The ids to hold: the page's row and the next row (none past the last), each only a card, and none unless `shown`
// (the caller's needs_here(): the page is up, or under its own Reply recording, draft or message). Frees a slot holding
// neither; takes a free slot for each with none. `ask` gets the ids to ask now: a slot just taken, or one not held whose
// last ask is 1 s old or more (asks back to 1). Returns how many (0..2).
int ht_need_texts_sync(ht_need_texts_t *, const ht_needs_t *, bool shown, uint32_t now, char ask[2][16]);
// A slot not held, asked once, whose ask is HT_NEEDS_TEXT_RETRY_MS old: asked once more (asks 2). None after that.
int ht_need_texts_tick(ht_need_texts_t *, uint32_t now, char ask[2][16]);
uint32_t ht_need_texts_due(const ht_need_texts_t *, uint32_t now);   // ms to the next retry; UINT32_MAX: none
// The answer: the slot holding `id`, its text copied in and held, to be laid out again; NULL (dropped) when no slot
// holds it, it is empty (the row's line stays drawn, not a blank) or it does not fit.
ht_need_text_t *ht_need_texts_land(ht_need_texts_t *, const char *id, const char *text);
const ht_need_text_t *ht_need_texts_of(const ht_need_texts_t *, const char *id);   // held only
// Both slots freed. Writes nothing when both are free already: the caller runs it on every tick the screen is closed.
// True: it freed one, and a page that drew its text draws its line now.
bool ht_need_texts_forget(ht_need_texts_t *);
int ht_needs_scroll_end(int lines);                                   // max(0, lines * 43 - 258)
// The page's scroll: from + travel, held to 0..ht_needs_scroll_end(lines).
void ht_needs_scroll(ht_needs_t *, int from, int travel, int lines);
void ht_needs_settled(ht_needs_t *);       // the pages came to rest: every row but the page's back to 0
void ht_needs_scroll_reset(ht_needs_t *);  // the screen closed (✕, set aside): every row back to 0 (Q4)
