// The Needs you card's state machine, shared by the Pro (app/pod_glue.c) and Harness Max (app/max_feed.c). Pure C11:
// no drawing, no touch geometry, no nav stack, no I/O; every time is the caller's `now`. It works on the model's rows
// and texts and on the card (pod_card_t, pod_nav.h), and says in a pod_card_res_t what its owner applies. Links with
// pod_model.c and needs.c alone. The owner zeroes its pod_card_t (a closed card), clears c->clarify_shut at every DOWN
// and button press, calls pod_card_glass_moved when its glass moves by itself, and ends the Clarify's 80 s and a pick's
// 10 s with ht_needs_tick on its clock.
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
// a touch under 2 s old, the card itself); with the rest screen up (guard->rest), any row that waits on the person
// (ht_needs_due). True: a page took the screen by itself (wake the glass).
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

// The card's own action at a lift (after the owner's geometry: the hit under the finger, no drag). False: a hit drawn
// before or after the Reply's scene (POD_A_TALK while none records, or another action while one does), nothing done.
// True: the glass may change. NEED_ASIDE closes. NEED_IGNORE with c->ignore_on: the page's row leaves the list
// (ht_needs_drop) and res->out is NEEDS_IGNORE("", row id); the page that follows came by itself, else the
// screen closes; a hit drawn for another page clears nothing. Without c->ignore_on, or with no page, it closes as
// NEED_ASIDE does. NEED_OPEN, and NEED_OPEN_ROOM alike: a pane row of an agent the model holds closes, res->face names it (the owner opens its
// screen with its effect) and res->out is AGENT_OPEN(agent, "") for when that open emits none; any other page:
// res->out = AGENT_OPEN(page agent, row id). NEED_REPLY: VOICE_BEGIN(agent, row) and the Reply records. NEED_CLARIFY:
// CLARIFY(agent, row); pod_card_clarify starts the send. TALK: VOICE_END(reply agent, ""), once.
// NEED_SEND, with a choice picked, linked and no send out: the row's send starts and res->out is NEEDS_PICK(key,
// row); else nothing.
bool pod_card_act(pod_model_t *, pod_card_t *, pod_action_t, const char *hit_id, uint32_t now_ms, pod_card_res_t *);
// A choice's tap on a menu row (#5326): it is picked, and nothing is sent. False: drawn for another page, the link
// down, a send out or no such choice; nothing changes.
bool pod_card_pick(pod_model_t *, pod_card_t *, const char *hit_id, int opt, pod_card_res_t *);
// That Send's frame went (the next list answers it), or did not (the link too busy): its send ends with no line, its
// pick kept for the next press.
void pod_card_pick_sent(pod_model_t *, pod_card_t *, const char *row, bool went, pod_card_res_t *);
// The Reply's words reached `agent_id`: the screen closes and res->face names the agent when the owner holds it, else
// the next page comes by itself, else what is under it shows. False: no Reply was out.
bool pod_card_reply_reached(pod_model_t *, pod_card_t *, const char *agent_id, uint32_t now_ms, pod_card_res_t *);
// The Reply ended without reaching: `error` NULL (cancelled or refused), "Didn't catch that" (exactly: its Reply reads
// Again until the page turns) or other words. Back on the page while its row is there, else what is under it; its
// buttons on.
void pod_card_reply_over(pod_model_t *, pod_card_t *, const char *error, uint32_t now_ms, pod_card_res_t *);
// The Clarify's press, before it goes out (its answer may land before the send returns): the row's send starts, and the
// card keeps its agent and request for the answer. False: the page is not that row any more, or a send is out.
bool pod_card_clarify(pod_model_t *, pod_card_t *, const char *row, const char *agent, const char *request,
                      uint32_t now_ms, pod_card_res_t *);
// That press did not go out: its send ends with no line, its buttons on again.
void pod_card_clarify_unsent(pod_model_t *, pod_card_t *, const char *row, const char *request, pod_card_res_t *);
// clarify.result: ok, within 80 s, for this request, with the page still that row's or closed by the list that took it
// and no touch since: the agent's screen. Not ok: the daemon's words (else "Not sent. Try again.") above the letter.
void pod_card_clarify_result(pod_model_t *, pod_card_t *, const char *id, const char *request, bool ok,
                             const char *message, uint32_t now_ms, pod_card_res_t *);
// reply_reached and clarify_result: res->face is the agent whose screen to show (the Pro: pod_nav_follow, no effect).
