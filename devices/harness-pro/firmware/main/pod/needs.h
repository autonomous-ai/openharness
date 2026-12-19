#pragma once
#include <stdbool.h>
#include <stdint.h>

// The Needs you rows, in the frame's order (the daemon sends the newest first), and the screen that shows them (Diego,
// 2026-11-30). Pure: every time is the caller's `now`, and what is drawn or sent is the caller's too. A row's state is of
// its id, in RAM, for as long as the row is in the list: after a reboot or a replug every row waits in Notices.
#define HT_NEEDS_MAX 8
#define HT_NEEDS_DEAD_MS 700u       // nothing takes a touch this long after the screen or its page came by itself
#define HT_NEEDS_QUIET_MS 2000u     // the last touch must be this old before a row takes the screen
#define HT_NEEDS_CLARIFY_MS 80000u  // a Clarify's wait for its answer: past the longest route's 75 s
#define HT_NEEDS_TEXT_BYTES 960     // the daemon's 959 B and the end
#define HT_NEEDS_TEXT_LINES 48      // the lines of a whole text the letter keeps; past them it is cut
#define HT_NEEDS_TEXT_RETRY_MS 1000u
#define HT_NEEDS_PICK_MS 10000u     // a Send's wait for the list that answers it at once: a lost one frees it
#define HT_NEED_OPTS 3              // a menu row's choices at most (cable.md: `opts`)
#define HT_NEED_LABEL 42            // a choice's label: the daemon's 41 B and the end
#define HT_NEEDS_AGE_MAX_S 8553600u // a row's ageS at most: 99 days (needsAge, #5735)
// A build that sets these sets them for every file it compiles, so that needs.c's ht_needs_scroll_end and the view agree.
#ifndef HT_NEEDS_PITCH
#define HT_NEEDS_PITCH 46            // a line of the letter
#endif
#ifndef HT_NEEDS_WINDOW
#define HT_NEEDS_WINDOW 372          // the letter's text window, 8 lines; then the age's line, 30 px above Reply (#5735)
#endif
#ifndef HT_NEEDS_WINDOW_LINE
#define HT_NEEDS_WINDOW_LINE 326     // under the daemon's line, 7 lines
#endif

typedef enum { HT_NEED_CARD, HT_NEED_WAIT, HT_NEED_PANE } ht_need_kind_t;
// BEHIND: in Notices, from where only the rest screen brings it by itself (ht_needs_due); AHEAD: may take the screen,
// once nothing stands in its way; OPENED: its page has been on the glass; ASIDE: and that screen was closed.
typedef enum { HT_NEED_BEHIND, HT_NEED_AHEAD, HT_NEED_OPENED, HT_NEED_ASIDE } ht_need_state_t;
// PICK: act `m`, Claude Code's usage-limit menu (#5326), a pane row whose choices are picked here, then sent
// (needs.pick).
enum { HT_NEED_VOICE = 1, HT_NEED_CLARIFY = 2, HT_NEED_PICK = 4 };
// A choice's key, as its index in ht_need_keys, the words the wire names it by.
typedef enum { HT_PICK_STOP, HT_PICK_WAIT, HT_PICK_UPGRADE, HT_PICK_KEYS } ht_pick_key_t;
extern const char *const ht_need_keys[HT_PICK_KEYS];
typedef struct { uint8_t key; char label[HT_NEED_LABEL]; } ht_need_opt_t;
typedef struct { uint16_t at; uint8_t len; } ht_need_line_t;   // a line of a text: its offset and bytes (<= 127)
typedef struct {
    char id[16], agent[48], name[40], engine[12], text[240], where[24];
    uint8_t act, kind, state;
    bool ring, take;
    uint16_t scroll;   // the text's offset in px, of its id as `state` is
    ht_need_opt_t opt[HT_NEED_OPTS];   // with act PICK alone: its choices, `opts` of them, whole
    uint8_t opts;
    uint8_t pick;      // the choice picked on this dial: 1 + its index, 0 none; of its id and key across lists
    // How long ago its agent asked (#5735): `ageS` when its id first came (0..99 days), and this Pro's clock then; each
    // later frame, and the clock a day on (ht_needs_roll), walks the pair forward by the whole seconds since (age_s to 99
    // days at most).
    uint32_t age_s, got_ms;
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
    bool sending_went;   // a pick's frame left (ht_needs_pick_sent): only a list after it answers it
} ht_needs_t;
// All but `connected` and `rest` is what the screen waits for. voice: Talk is up. rest: the Pro's rest screen (the
// clock) is up, which any row that waits on the person replaces (ht_needs_due).
typedef struct { bool connected, updating, voice, finger, rest; uint32_t last_touch; } ht_needs_guard_t;
// A card's whole text, asked of the daemon for the page on the glass and the next. Its own struct, not in ht_needs_t,
// which must stay under 4,608 B.
typedef struct {
    char id[16], text[HT_NEEDS_TEXT_BYTES];   // id "": the slot is free
    ht_need_line_t line[HT_NEEDS_TEXT_LINES];
    uint8_t lines;      // laid out by the caller as the text lands; 0 while held: not laid out yet
    bool held;          // the text has landed
    uint8_t asks;       // since the last page change, frame or replug: 0, 1 or 2
    uint32_t asked_ms;
} ht_need_text_t;
typedef struct { ht_need_text_t slot[2]; } ht_need_texts_t;

// A card with no button and nowhere to answer it waits on nobody; every other row is a Needs you row.
bool ht_need_proceeds(const ht_need_t *);
// The whole list. The page of a row that went moves to another that is open or ahead, and after its Voice or Clarify to any
// Needs you row: the next, else the nearest before; it came by itself. After a Voice it is not open yet: the caller opens
// it once the words have reached. With none no page is open: the caller closes the screen. A row that is given `take` again
// (the person left again, a quiet row's turn ended) is ahead again, but for one whose page was on the glass. True: some
// row rings.
bool ht_needs_replace(ht_needs_t *, const ht_need_t *rows, int count, int total, uint32_t now);
// The row's age at `now`, in ms: its age_s and the time since got_ms on this Pro's clock, across the clock's wrap (a frame
// and ht_needs_roll walk the pair forward, so that is under a day and a second; a time up to a minute ahead of got_ms
// reads 0). 64 bits: 99 days of ms do not fit 32.
uint64_t ht_need_age_ms(const ht_need_t *, uint32_t now);
// Every row whose got_ms is a day old or more at `now`: its whole seconds since move into age_s (to 99 days at most), the
// ms left in got_ms, so the age it reads stays to the ms. The daemon sends no frame when only ages change: without this a
// quiet link's gap would pass the 49.7 days ht_since_ms reads and the age fall back. pod_model_clock runs it.
void ht_needs_roll(ht_needs_t *, uint32_t now);
// The ms from `then` to `now` on this Pro's clock, across its wrap: a gap over UINT32_MAX - 60000 (49.7 days less a
// minute) is a time up to a minute ahead and reads 0, as pro_app_tick reads the clock before it takes the lock a frame
// lands under. Every age read from a stamp (a Needs you row's, a Notices entry's) reads it so; each keeps its gap well
// under that (a row's rolls daily, an entry lives 6 h).
uint32_t ht_since_ms(uint32_t now, uint32_t then);
// The ✕ cleared the row of `id` (#5179): it leaves the list at once, `count` and `total` one less, and its send, `Again`
// and line with it. An open page goes to the next row that does not proceed, after it first, then before it, whatever its
// state; that one is open now and came by itself. With none no page is open: the caller closes the screen to what is under
// it, never the agent's screen. False: no row has that id, and nothing changes.
bool ht_needs_drop(ht_needs_t *, const char *id, uint32_t now);
// The row to open by itself now, or NULL: the first ahead, or with the rest screen up (g->rest) the first that is ahead
// or waits on the person (ht_needs_waiting), in Notices or set aside alike. The one place that says which row may come
// by itself.
const ht_need_t *ht_needs_due(const ht_needs_t *, const ht_needs_guard_t *, bool showing, uint32_t now);
// Any row's page. by_itself: nobody asked for it (ht_needs_due's row, or a page that comes back), so it takes no touch
// for HT_NEEDS_DEAD_MS (ht_needs_dead); else the person's open, which takes one at once.
bool ht_needs_open(ht_needs_t *, const char *id, bool by_itself, uint32_t now);
// The screen closed, in whatever way: without this the row a gone one hands its page to counts as seen.
void ht_needs_aside(ht_needs_t *);
const ht_need_t *ht_needs_page(const ht_needs_t *);
bool ht_needs_turn(ht_needs_t *, int delta);          // false: past an end
// To the Needs you row after the page's, else the nearest before it. False: there is none, and the page stays.
bool ht_needs_next(ht_needs_t *);
// Whether a contact that began at `touch_began` counts for nothing.
bool ht_needs_dead(const ht_needs_t *, uint32_t touch_began, uint32_t now);
// The newest wait or pane row of that agent (the Pro's asking face shows it); NULL: none. A card never shows on the
// agent's face, which keeps the agent's last recap: it is in Notices and on its own page, as on the round dial (Diego,
// 2026-12-08).
const ht_need_t *ht_needs_of(const ht_needs_t *, const char *agent);
// The rows held that wait on the person and are not on the glass (any state but OPENED), and in `first` (may be NULL)
// the index of the first, -1: none. Not the daemon's `total`, which also counts progress-only rows and rows the device
// does not hold: the band's N must match what a tap on it can open (Diego, 2026-12-08).
int ht_needs_waiting(const ht_needs_t *, int *first);
// One at a time, over every page. A Clarify has a request and ends at its result, with its row or after 80 s. A Voice
// has none and ends at its result or with its row: a recording and its upload have limits of their own. A pick (PICK)
// has none, needs a choice picked, and ends at the first list after its frame went (ht_needs_pick_sent), which answers
// it, with its row or after 10 s; that list clears the row's pick, and a later one the 10 s line.
bool ht_needs_send(ht_needs_t *, const char *id, uint8_t kind, const char *request, uint32_t now);
// The row's choice `opt` (0..opts-1) picked, which sends nothing. False: no menu row with that choice, or a send of any
// page is on its way.
bool ht_needs_pick(ht_needs_t *, const char *id, int opt);
// The pick of `id` on its way left the dial (`went`), or did not: a list that comes while its frame waits on a busy
// link is not its answer, and keeps the pick and the mark. Not gone: nothing on its way, its pick kept. False: no such
// pick on its way, or it was already said.
bool ht_needs_pick_sent(ht_needs_t *, const char *id, bool went);
// False: not of the send that is on its way. A Voice that failed with no line shows none: its own screen said why.
bool ht_needs_result(ht_needs_t *, const char *id, const char *request, bool ok, const char *line);
bool ht_needs_tick(ht_needs_t *, uint32_t now);       // true: a Clarify's 80 s or a pick's 10 s ended; its row says so
void ht_needs_forget(ht_needs_t *);

// The ids to hold: the page's row and the next row (none past the last), each only a card, and none unless `shown`
// (the card screen is up, its Reply's recording too, which the screen draws itself). Frees a slot holding
// neither; takes a free slot for each with none. `ask` gets the ids to ask now: a slot just taken, or one not held whose
// last ask is 1 s old or more (asks back to 1). Returns how many (0..2).
int ht_need_texts_sync(ht_need_texts_t *, const ht_needs_t *, bool shown, uint32_t now, char ask[2][16]);
// A slot not held, asked once, whose ask is HT_NEEDS_TEXT_RETRY_MS old: asked once more (asks 2). None after that.
int ht_need_texts_tick(ht_need_texts_t *, uint32_t now, char ask[2][16]);
uint32_t ht_need_texts_due(const ht_need_texts_t *, uint32_t now);   // ms to the next retry; UINT32_MAX: none
// The answer: the slot holding `id`, its text copied in and held, to be laid out again; NULL (dropped) when no slot
// holds it, it is empty (the row's line stays drawn, not a blank) or it does not fit.
ht_need_text_t *ht_need_texts_land(ht_need_texts_t *, const char *id, const char *text);
// Both slots freed. Writes nothing when both are free already: the caller runs it on every tick the screen is closed.
// True: it freed one, and a page that drew its text draws its line now.
bool ht_need_texts_forget(ht_need_texts_t *);
int ht_needs_scroll_end(int lines, int window);                       // max(0, lines * 46 - window)
// The page's scroll: from + travel, held to 0..ht_needs_scroll_end(lines, window).
void ht_needs_scroll(ht_needs_t *, int from, int travel, int lines, int window);
void ht_needs_scroll_reset(ht_needs_t *);  // the screen closed (✕, set aside): every page back to the top
