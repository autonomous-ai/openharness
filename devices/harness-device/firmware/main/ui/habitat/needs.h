#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// The Needs you rows, oldest first, and the screen that shows them (Diego, 2026-11-30). Pure: every time is the caller's
// `now`, and what is drawn or sent is the caller's too. A row's state is of its id, in RAM, for as long as the row is in
// the list: after a reboot or a replug every row is behind the bell.
#define HT_NEEDS_MAX 8
#define HT_NEEDS_DEAD_MS 700u       // P2: nothing takes a touch this long after the screen or its page came by itself
#define HT_NEEDS_QUIET_MS 2000u     // P2: the last touch must be this old before it may
#define HT_NEEDS_CLARIFY_MS 80000u  // P15: past the longest route's 75 s

typedef enum { HT_NEED_CARD, HT_NEED_WAIT, HT_NEED_PANE } ht_need_kind_t;
// BEHIND the bell; AHEAD: may take the screen, once nothing stands in its way; OPENED: its page has been on the glass;
// ASIDE: and that screen was closed.
typedef enum { HT_NEED_BEHIND, HT_NEED_AHEAD, HT_NEED_OPENED, HT_NEED_ASIDE } ht_need_state_t;
enum { HT_NEED_VOICE = 1, HT_NEED_CLARIFY = 2 };
typedef struct {
    char id[16], agent[48], name[40], engine[12], machine[40], text[240], where[24];
    uint32_t received_ms, age_s;
    uint8_t act, kind, state;
    // once: the bell counts it only until `seen`, a person saw its page here (C7, Diego 2026-12-02), and `stamp` is the
    // daemon's of its last newness, 0: never new. `seen` is of its id, as `state` is, for as long as `once` and its stamp
    // stay as they were: another stamp is a new need under the same id, whether or not its frame rang.
    bool ring, take, once, seen;
    uint64_t stamp;
} ht_need_t;
typedef struct {
    ht_need_t row[HT_NEEDS_MAX];
    int count, total, index;
    uint32_t opened_ms, sending_until;   // opened_ms: the screen opened, or the page shown changed by itself
    char sending[16], request[24];   // the row whose Voice or Clarify is on its way, "" = none
    char again[16];                  // the row whose Voice heard nothing, the caller's to set; until its page is left
    char line_id[16], line[120];     // the row with a line in its machine and age row; until its page is left or the next press
    uint8_t sending_kind;
    bool by_itself;
} ht_needs_t;
// All but `connected` is what the screen waits for.
typedef struct {
    bool connected, updating, booting, voice, question, form, draft, selecting, stopping, switching, told, finger;
    uint32_t last_touch;
} ht_needs_guard_t;

// A card with no button and nowhere to answer it waits on nobody; every other row is a Needs you row.
bool ht_need_proceeds(const ht_need_t *);
// The whole list. The page of a row that went moves to another that is open or ahead, and after its Voice or Clarify to any
// Needs you row: the next, else the nearest before; it came by itself. After a Voice it is not open yet: the caller opens
// it once the words have reached. With none no page is open: the caller closes the screen. A row that is given `take` again (the person left again, a quiet row's turn ended) is ahead again, but for one
// whose page was on the glass. True: some row rings.
bool ht_needs_replace(ht_needs_t *, const ht_need_t *rows, int count, int total, uint32_t now);
// The row to open by itself now, or NULL.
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
// What that agent waits with: its oldest row that does not proceed, else its oldest; NULL: it has none.
const ht_need_t *ht_needs_of(const ht_needs_t *, const char *agent);
bool ht_needs_pane(const ht_needs_t *, const char *agent);   // it has a pane question's row
// A person is behind the page on the glass: they opened it, turned to it, or touched it past its dead time. Only the
// caller knows, so nothing here marks it.
void ht_needs_saw(ht_needs_t *);
bool ht_needs_counts(const ht_needs_t *, const char *agent);   // the bell counts it: a row of its is not once and seen
int ht_needs_agents(const ht_needs_t *);              // the agents it counts, for the bell
// One at a time, over every page. A Clarify has a request and ends at its result, with its row or after 80 s. A Voice
// has none and ends at its result or with its row: a recording and its upload have limits of their own.
bool ht_needs_send(ht_needs_t *, const char *id, uint8_t kind, const char *request, uint32_t now);
// False: not of the send that is on its way. A Voice that failed with no line shows none: its own screen said why.
bool ht_needs_result(ht_needs_t *, const char *id, const char *request, bool ok, const char *line);
bool ht_needs_tick(ht_needs_t *, uint32_t now);       // true: the 80 s are over, and its row says so
void ht_needs_age(const ht_need_t *, uint32_t now, char *out, size_t cap);
void ht_needs_forget(ht_needs_t *);
