// The decisions that wait for the person, as DECISIONS lists them (docs/chief.md). The computer sends the whole list each
// time it changes; the glass does not follow at once. Nothing moves under a finger, rows that go let those under them slide
// up, new ones come in at the end while the person looks, and a tap is for the row they saw. Pure C11: no drawing, no I/O.
#pragma once
#include <stdbool.h>
#include <stdint.h>

enum { DEC_MAX = 49, DEC_ID_MAX = 25, DEC_TEXT_MAX = 49 };   // 24 and 48 bytes on the cable
enum { DEC_ROWS = 5, DEC_PITCH = 126 };                      // five rows fill the glass under the title
enum { DEC_SLIDE_MS = 260, DEC_GREEN_MS = 900 };
enum { DEC_SEEN_MS = 250 };        // a finger that comes down was sent on its way this long before
enum { DEC_REST_MS = 8000 };       // untouched this long, and no talk on: the list is ranked anew

typedef struct {
    char id[DEC_ID_MAX], topic[DEC_TEXT_MAX], agent[DEC_TEXT_MAX];
    uint32_t since;       // when it opened, in seconds since 1970; 0 not known
    bool urgent;          // an agent stands still on it, and its time is within the next 24 hours or was up to an hour ago
} decision_t;

typedef struct {
    decision_t d;
    uint32_t green_ms;    // when an agent took what they decided, 0 not yet
    int16_t slide;        // it comes from so many px away from its place
    uint32_t slide_ms;    // since when
} decision_row_t;

typedef struct {
    decision_t list[DEC_MAX];          // as the computer last said, in its order
    decision_row_t row[DEC_MAX + 8];   // as they stand on the glass; those that go are in both until they are gone
    uint8_t count, rows;
    bool known;                        // a list has come: with no rows, nothing waits
    char lit[DEC_ID_MAX];              // the one that is talked about, "" none
    bool show;                         // … is not in sight yet
    int offset;                        // how far the rows are scrolled, in px
} decisions_t;

typedef struct {
    bool looked;     // DECISIONS is on the glass, and lit
    bool held;       // a finger is on it
    bool rested;     // nobody has touched it for DEC_REST_MS, and no talk is on
} decisions_eye_t;

// The computer's whole list, NULL while there is none to know of. The rows follow at the next step.
void decisions_set(decisions_t *, const decision_t *list, int count);
// An agent took what they decided on this one: green, then it goes.
void decisions_green(decisions_t *, const char *id, uint32_t now_ms);
// The one that is talked about from now on, "" none. It comes into sight.
void decisions_light(decisions_t *, const char *id);
// Bring the rows nearer to the list, as far as the eye on them allows. True: they changed.
bool decisions_step(decisions_t *, decisions_eye_t, uint32_t now_ms);
// Something slides or is green for a moment: draw again soon.
bool decisions_moving(const decisions_t *, uint32_t now_ms);
// Where row i stands at that time, in px from the top of the list as it is scrolled.
int decisions_y(const decisions_t *, int i, uint32_t at_ms);
int decisions_max(const decisions_t *);   // the most it can be scrolled
// Scroll to `offset`; the rows slide there from where they are.
void decisions_scroll(decisions_t *, int offset, uint32_t now_ms);
