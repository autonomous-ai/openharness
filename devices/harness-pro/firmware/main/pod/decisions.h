// The decisions that wait for the person, as DECISIONS lists them (docs/chief.md). The computer sends the whole list each
// time it changes; the glass does not follow at once. Nothing moves under a finger, rows that go let those under them slide
// up, new ones come in at the end while the person looks, and a tap is for the row they saw. Pure C11: no drawing, no I/O.
#pragma once
#include <stdbool.h>
#include <stdint.h>

enum { DEC_MAX = 49, DEC_ID_MAX = 25, DEC_TEXT_MAX = 49, DEC_PICK_MAX = 81 };   // 24, 48 and 80 bytes on the cable
enum { DEC_TOP = 84 };       // three cards under the title, and room for how many more
// How many are on the glass, and how far it is from one to the next: the round dial shows one alone.
#ifndef DEC_ROWS
#define DEC_ROWS 3
#endif
#ifndef DEC_PITCH
#define DEC_PITCH 192
#endif
enum { DEC_SLIDE_MS = 260, DEC_GREEN_MS = 900 };
enum { DEC_SEEN_MS = 250 };        // a finger that comes down was sent on its way this long before
enum { DEC_REST_MS = 8000 };       // untouched this long, and no talk on: the list is ranked anew
enum { DEC_MODE_MS = 3000 };       // the mode they tapped stands so long against a list that was on its way with the old one

// What a decision is, as the shape before its words says: a question, an idea of Chief's, something ready to go out, something to be careful with.
// ASK is for a row that names none, or one that this firmware does not know.
typedef enum { DEC_ICON_ASK, DEC_ICON_IDEA, DEC_ICON_SHIP, DEC_ICON_CARE } dec_icon_t;

typedef struct {
    char id[DEC_ID_MAX], topic[DEC_TEXT_MAX], agent[DEC_TEXT_MAX];
    char engine[12];           // its agent's, as pod_agent has it; "" not known. The round dial draws its logo
    char pick[DEC_PICK_MAX];   // what their own model would choose, in the option's words; "" none yet, or not to be shown
    uint32_t since;       // when it opened, in seconds since 1970; 0 not known
    bool urgent;          // an agent stands still on it, and its time is within the next 24 hours or was up to an hour ago
    dec_icon_t icon;
} decision_t;

// What Chief does with them (docs/decision-model.md): gives its advice, decides what it is sure of, or only asks. NONE: the computer told
// none, and none is shown.
typedef enum { DEC_MODE_NONE, DEC_MODE_ADVICE, DEC_MODE_AUTO, DEC_MODE_ASK } dec_mode_t;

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
    uint8_t mode, mode_told;           // dec_mode_t: as the glass shows it, and as the computer last said
    uint32_t mode_ms;                  // when they went to it by a tap, until the computer says it too
} decisions_t;

typedef struct {
    bool looked;     // DECISIONS is on the glass, and lit
    bool held;       // a finger is on it
    bool rested;     // nobody has touched it for DEC_REST_MS, and no talk is on
} decisions_eye_t;

// The computer's whole list, NULL while there is none to know of. The rows follow at the next step.
void decisions_set(decisions_t *, const decision_t *list, int count);
// The mode the computer says, by its name on the cable; and the one a tap goes to, at once, from the one they saw: Advice, Auto, Ask, and
// Advice again.
void decisions_mode(decisions_t *, const char *told, uint32_t now_ms);
const char *decisions_mode_next(decisions_t *, dec_mode_t seen, uint32_t now_ms);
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
