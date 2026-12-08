// The Needs you card's state machine, shared by the Pro (app/pod_glue.c) and Harness Max (app/max_feed.c). Pure C11:
// no drawing, no touch geometry, no nav stack, no I/O; every time is the caller's `now`. It works on the model's rows
// and texts and on the card (pod_card_t, pod_nav.h), and says in a pod_card_res_t what its owner applies. Links with
// pod_model.c and needs.c alone. The owner zeroes its pod_card_t (a closed card), clears c->clarify_shut at every DOWN
// and button press, calls pod_card_glass_moved when its glass moves by itself, and ends the Clarify's 80 s with
// ht_needs_tick on its clock.
#pragma once
#include "pod/pod_nav.h"   // pod_card_t, pod_action_t, pod_out_t

typedef struct {
    bool redraw;          // the glass changed where the model's revision does not show it
    bool drop;            // a contact under way reached what went: the rest of it is for nobody
    char face[ID_MAX];    // the agent whose screen to show, the card closed over it ("" none); per function below
    pod_out_t out;        // the effect to run (pod_card_act only; POD_FX_NONE none)
} pod_card_res_t;          // every function taking one clears it first

// What a row waits for before it takes the screen. No touch yet since the boot leaves no touch to wait out.
ht_needs_guard_t pod_card_guard(const pod_model_t *, bool updating, bool voice, bool finger, bool touched,
                                uint32_t last_touch_ms, uint32_t now_ms);   // touched false: no quiet to wait out
// What is on the glass moved by itself since the Clarify's row went (the card closed): its answer moves nothing from it.
// Under the card the glass is the card's page, which the list put there: the answer still moves.
void pod_card_glass_moved(pod_card_t *);                                    // closed card: clarify_shut = false
// The screen closes, whatever closed it: what is under it shows, a finger still on it reaches nothing under it, and its
// pages start from the top and ask their texts again when it opens again.
void pod_card_close(pod_model_t *, pod_card_t *, uint32_t now_ms, pod_card_res_t *);
// A Notices row's tap: its page, opened by the person, so with no dead time.
bool pod_card_open(pod_model_t *, pod_card_t *, const char *id, uint32_t now_ms, pod_card_res_t *); // false: row gone
bool pod_card_needs(pod_model_t *, pod_card_t *, const ht_need_t *rows, int count, int total, uint32_t now_ms,
                    pod_card_res_t *);                                       // true: a row rings
// Off: the screen closes, rows and texts go; text off: slots go.
void pod_card_needs_on(pod_model_t *, pod_card_t *, bool needs, bool text, uint32_t now_ms, pod_card_res_t *);
bool pod_card_needs_text(pod_model_t *, const char *id, const char *text);  // true: redraw; text cleaned by the caller
// A row that may take the screen opens its page once nothing stands in its way (the link, the update, Talk, a finger,
// a touch under 2 s old, the card itself). True: a page took the screen by itself (wake the glass).
bool pod_card_take(pod_model_t *, pod_card_t *, const ht_needs_guard_t *, uint32_t now_ms, pod_card_res_t *);
// The ids to ask now (needs.text): the slots taken since the last call, and the one retry of a text still not here.
int pod_card_take_text_asks(pod_model_t *, pod_card_t *, uint32_t now_ms, char out[2][16]);
bool pod_card_aside(pod_model_t *, pod_card_t *, uint32_t now_ms, pod_card_res_t *); // false: none up, or dead time
// The link went: Needs you forgets its rows and whole texts and its card closes, a Reply or a Clarify with it, as the
// round dial's session_down does.
void pod_card_link_down(pod_model_t *, pod_card_t *, uint32_t now_ms, pod_card_res_t *);
// The card's own edges: a row that waits for the last touch alone takes the screen at the quiet's end, the dead time
// ends, a whole text's one retry, and the Clarify's 80 s.
uint32_t pod_card_edge(const pod_model_t *, const pod_card_t *, const ht_needs_guard_t *, uint32_t now_ms,
                       uint32_t edge);                                        // min(edge, the card's next edge)
bool pod_card_turn(pod_model_t *, pod_card_t *, int delta, uint32_t now_ms, pod_card_res_t *); // false: past an end
// The page the contact's hit was drawn for.
const ht_need_t *pod_card_hit_page(const pod_model_t *, const char *hit_id); // NULL: another page is up now
