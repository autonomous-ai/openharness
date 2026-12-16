// Host test for the Needs you card's state machine (main/pod/pod_card.c) on a model alone: no nav, no touch, no glue.
// The cases are copied from test_ph_glue.c's, which drive the same code through the Pro's glue.
#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "pod/pod_card.h"

static int checks;
#define CHECK(c) do { assert(c); checks++; } while (0)

static pod_model_t M;
static pod_card_t C;
static pod_card_res_t R;

static void fresh(void) {
    pod_model_reset(&M);
    pod_model_agent(&M, "a1", "Alpha", "claude", "mac");
    pod_model_agent(&M, "a2", "Beta", "codex", "mac");
    pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
    pod_model_agent(&M, "a4", "Delta", "claude", "box");
    pod_model_agents_end(&M);
    M.linked = true;
    pod_model_needs_on(&M, true, true);
    memset(&C, 0, sizeof C);
    memset(&R, 0, sizeof R);
}

static ht_need_t need_(const char *id, const char *agent, uint8_t kind, uint8_t act, bool take) {
    ht_need_t r;
    memset(&r, 0, sizeof r);
    strcpy(r.id, id);
    strcpy(r.agent, agent);
    strcpy(r.name, "Beta");
    strcpy(r.engine, "codex");
    strcpy(r.text, "Ship it?");
    r.kind = kind;
    r.act = act;
    r.take = take;
    return r;
}
// C1 and C3 may take the screen; C2 waits in Notices.
static ht_need_t C1, C2, C3;
static void needs_fresh(void) {
    fresh();
    C1 = need_("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true);
    C2 = need_("c2", "a3", HT_NEED_CARD, HT_NEED_VOICE, false);
    C3 = need_("c3", "a4", HT_NEED_CARD, HT_NEED_VOICE, true);
}
static bool feed(int n, const ht_need_t *rows, uint32_t t) { return pod_card_needs(&M, &C, rows, n, n, t, &R); }
// The guard of an owner nobody has touched: no quiet to wait out.
static bool take(uint32_t t) {
    const ht_needs_guard_t g = pod_card_guard(&M, false, false, false, false, 0, t);
    return pod_card_take(&M, &C, &g, t, &R);
}
static bool take_touched(uint32_t touch, uint32_t t) {
    const ht_needs_guard_t g = pod_card_guard(&M, false, false, false, true, touch, t);
    return pod_card_take(&M, &C, &g, t, &R);
}
static const char *page_id(void) { const ht_need_t *p = ht_needs_page(&M.needs); return p ? p->id : ""; }
static char asked[2][16];
static int asks(uint32_t t) { return pod_card_take_text_asks(&M, &C, t, asked); }
static bool no_slots(void) { return !M.texts.slot[0].id[0] && !M.texts.slot[1].id[0]; }
static bool slot_holds(const char *id) { return !strcmp(M.texts.slot[0].id, id) || !strcmp(M.texts.slot[1].id, id); }
// The whole text landed for that id, or NULL.
static const char *held_text(const char *id) {
    for (int i = 0; i < 2; i++) {
        const ht_need_text_t *s = &M.texts.slot[i];
        if (s->held && !strcmp(s->id, id)) return s->text;
    }
    return NULL;
}

static void card_guard(void) {
    fresh();
    ht_needs_guard_t g = pod_card_guard(&M, true, true, true, false, 0, 5000);
    CHECK(g.connected && g.updating && g.voice && g.finger && g.last_touch == 5000 - HT_NEEDS_QUIET_MS);
    g = pod_card_guard(&M, false, false, false, true, 1234, 5000);
    CHECK(g.connected && !g.updating && !g.voice && !g.finger && g.last_touch == 1234);
    M.linked = false;
    g = pod_card_guard(&M, false, false, false, false, 0, 5000);
    CHECK(!g.connected);
}

static void card_take(void) {
    needs_fresh();
    CHECK(!feed(1, (ht_need_t[]){C1}, 1500) && !C.up);   // the frame alone opens nothing
    CHECK(!take_touched(1000, 2999) && !C.up);            // the last touch 1999 ms old
    CHECK(take_touched(1000, 3000) && C.up && R.redraw && !strcmp(page_id(), "c1"));
    CHECK(M.needs.row[0].state == HT_NEED_OPENED && M.needs.by_itself);
    CHECK(!take_touched(1000, 3100));                     // once
    // Each guard holds a waiting row, which takes the screen once it clears: the update, Talk, a finger.
    for (int i = 0; i < 3; i++) {
        needs_fresh();
        feed(1, (ht_need_t[]){C1}, 1000);
        ht_needs_guard_t g = pod_card_guard(&M, i == 0, i == 1, i == 2, false, 0, 5000);
        CHECK(!pod_card_take(&M, &C, &g, 5000, &R) && !C.up && !R.redraw);
        CHECK(take(6000) && C.up && !strcmp(page_id(), "c1"));
    }
    // A take moves the glass: a Clarify's answer that the list shut moves nothing from it.
    needs_fresh();
    feed(1, (ht_need_t[]){C1}, 1000);
    C.clarify_shut = true;
    CHECK(take(1000) && !C.clarify_shut);
}

static void card_aside_and_close(void) {
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C2}, 1000);
    CHECK(take(1000));
    M.needs.row[0].scroll = 92;
    CHECK(!pod_card_aside(&M, &C, 1699, &R) && C.up && !R.redraw);   // within the dead time of a page that came by itself
    CHECK(pod_card_aside(&M, &C, 1700, &R) && !C.up && R.redraw && R.drop);
    CHECK(M.needs.row[0].scroll == 0 && M.needs.row[0].state == HT_NEED_ASIDE);
    CHECK(!pod_card_aside(&M, &C, 2000, &R));                         // none up
    // The close itself, whatever closed it.
    needs_fresh();
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(take(1000));
    C.clarify_shut = true;
    pod_card_close(&M, &C, 1100, &R);
    CHECK(!C.up && !C.clarify_shut && R.drop && R.redraw && M.needs.row[0].state == HT_NEED_ASIDE);
}

static void card_needs_rows(void) {
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C3}, 1000);
    CHECK(take(1000) && !strcmp(page_id(), "c1"));
    feed(2, (ht_need_t[]){C1, C3}, 1500);   // the same page: the contact goes on
    CHECK(C.up && !R.drop);
    feed(1, (ht_need_t[]){C3}, 2000);       // a row that may take the screen stands in its place
    CHECK(C.up && !strcmp(page_id(), "c3") && R.drop && !R.redraw);
    feed(1, (ht_need_t[]){C2}, 3000);       // one that waits in Notices does not
    CHECK(!C.up && R.drop && R.redraw);
}

// A Reply's scene stays whatever the list does: its end says where it goes.
static void card_needs_under_reply(void) {
    needs_fresh();
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(take(1000));
    C.replying = true;
    feed(0, NULL, 2000);
    CHECK(C.up && !R.drop);
}

// The list took the Clarify's row while its page was up: the card closes, and the answer may still show the agent.
static void card_needs_shuts_clarify(void) {
    needs_fresh();
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(take(1000));
    CHECK(ht_needs_send(&M.needs, "c1", HT_NEED_CLARIFY, "c-1", 1500));
    feed(0, NULL, 2000);
    CHECK(!C.up && C.clarify_shut);
}

// A welcome without needs, and one without needsText while a text ask waits.
static void card_needs_on(void) {
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C2}, 1000);
    CHECK(take(1000) && asks(1000) == 2);
    pod_card_needs_text(&M, "c1", "The whole text.");
    CHECK(held_text("c1"));
    pod_card_needs_on(&M, &C, false, false, 1500, &R);
    CHECK(!C.up && M.needs.count == 0 && no_slots() && R.redraw);
    pod_card_needs_on(&M, &C, true, true, 1500, &R);
    CHECK(!R.redraw);
    feed(2, (ht_need_t[]){C1, C2}, 2000);
    CHECK(take(2000));   // its asks wait for the next take
    pod_card_needs_on(&M, &C, true, false, 2000, &R);
    CHECK(C.up && !R.redraw && no_slots() && asks(2000) == 0 && asks(5000) == 0);
    feed(2, (ht_need_t[]){C1, C2}, 6000);
    CHECK(no_slots() && asks(6000) == 0);
}

static void card_text_asks(void) {
    needs_fresh();
    ht_need_t w = need_("w1", "a4", HT_NEED_WAIT, 0, false);
    feed(3, (ht_need_t[]){C1, C2, w}, 1000);
    CHECK(asks(1000) == 0);   // no page up: nothing asked
    CHECK(take(1000));
    CHECK(asks(1000) == 2 && !strcmp(asked[0], "c1") && !strcmp(asked[1], "c2"));
    CHECK(asks(1000) == 0);
    feed(3, (ht_need_t[]){C1, C2, w}, 1500);   // a frame within the second asks nothing again
    CHECK(asks(1500) == 0 && asks(1999) == 0);
    CHECK(asks(2000) == 2);                    // once more
    CHECK(asks(5000) == 0);                    // and no more
    // A landed text stops its retry; an answer for an id no slot holds is dropped.
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C2}, 1000);
    CHECK(take(1000) && asks(1000) == 2);
    CHECK(pod_card_needs_text(&M, "c1", "The whole text."));
    CHECK(!pod_card_needs_text(&M, "zz", "Not asked."));
    CHECK(held_text("c1") && !strcmp(held_text("c1"), "The whole text.") && !held_text("zz"));
    CHECK(asks(2000) == 1 && !strcmp(asked[0], "c2"));
}

// The link goes: the rows, their whole texts and the screen go, a Reply and a Clarify with them, as the round dial's
// session_down forgets them (ui_needs_forget), with the texts still to ask.
static void card_link_down(void) {
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C2}, 1000);
    CHECK(take(1000));
    pod_card_needs_text(&M, "c1", "The whole text.");
    C.replying = C.reply_sending = true;
    strcpy(C.clarify_request, "c-1");
    pod_card_link_down(&M, &C, 1000, &R);
    CHECK(!C.up && !C.replying && !C.reply_sending && !C.clarify_request[0]);
    CHECK(M.needs.count == 0 && no_slots() && asks(1000) == 0 && asks(5000) == 0);
    CHECK(R.drop && R.redraw);
    CHECK(!pod_card_aside(&M, &C, 2000, &R));
}

// A Notices row's tap: its page, opened by the person, so with no dead time.
static void card_open(void) {
    needs_fresh();
    feed(2, (ht_need_t[]){C2, C1}, 1000);   // c2 waits in Notices; c1 is not taken
    CHECK(pod_card_open(&M, &C, "c2", 1000, &R));
    CHECK(C.up && !strcmp(page_id(), "c2") && !M.needs.by_itself && R.redraw);
    // The row went between the draw and the tap: nothing opens.
    CHECK(pod_card_aside(&M, &C, 2000, &R));
    feed(1, (ht_need_t[]){C2}, 2500);
    CHECK(!pod_card_open(&M, &C, "c1", 3000, &R) && !C.up && !R.redraw);
}

static void card_edge(void) {
    needs_fresh();
    ht_needs_guard_t g = pod_card_guard(&M, false, false, false, true, 8500, 10000);
    feed(2, (ht_need_t[]){C1, C2}, 10000);
    CHECK(pod_card_edge(&M, &C, &g, 10000, 1000) == 500);   // a waiting row: the 2 s quiet's end
    CHECK(take_touched(8500, 10500));
    g = pod_card_guard(&M, false, false, false, true, 8500, 10800);
    CHECK(pod_card_edge(&M, &C, &g, 10800, 1000) == 400);   // the dead time's end
    g = pod_card_guard(&M, false, false, false, true, 8500, 11300);
    CHECK(pod_card_edge(&M, &C, &g, 11300, 1000) == 200);   // the text retry
    pod_card_needs_text(&M, "c1", "One.");
    pod_card_needs_text(&M, "c2", "Two.");
    CHECK(pod_card_edge(&M, &C, &g, 11300, 1000) == 1000);
    CHECK(ht_needs_send(&M.needs, "c1", HT_NEED_CLARIFY, "c-1", 12000));
    g = pod_card_guard(&M, false, false, false, true, 8500, 91500);
    CHECK(pod_card_edge(&M, &C, &g, 91500, 1000) == 500);   // the Clarify's 80 s
}

static void card_turn(void) {
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C3}, 1000);
    CHECK(take(1000) && !strcmp(page_id(), "c1"));
    CHECK(pod_card_turn(&M, &C, 1, 2000, &R) && !strcmp(page_id(), "c3") && R.redraw);
    CHECK(!slot_holds("c1"));   // past the last page there is no next page to hold
    CHECK(!pod_card_turn(&M, &C, 1, 3000, &R) && !strcmp(page_id(), "c3") && !R.redraw);
    CHECK(pod_card_turn(&M, &C, -1, 4000, &R) && !strcmp(page_id(), "c1") && C.up);
}

static void card_hit_page(void) {
    needs_fresh();
    CHECK(pod_card_hit_page(&M, "c1") == NULL);   // no rows
    feed(2, (ht_need_t[]){C1, C3}, 1000);
    CHECK(take(1000));
    CHECK(pod_card_hit_page(&M, "c1") == ht_needs_page(&M.needs) && pod_card_hit_page(&M, "c1"));
    CHECK(pod_card_hit_page(&M, "c3") == NULL);
}

static void card_glass_moved(void) {
    fresh();
    C.up = C.clarify_shut = true;
    pod_card_glass_moved(&C);
    CHECK(C.clarify_shut);   // under the card the glass is the card's page, which the list put there
    C.up = false;
    pod_card_glass_moved(&C);
    CHECK(!C.clarify_shut);
}

#define REQ "c-0000000100000001"
#define REQ2 "c-0000000100000002"

static bool act(pod_action_t a, const char *hit_id, uint32_t t) { return pod_card_act(&M, &C, a, hit_id, t, &R); }
static bool out_is(pod_effect_t fx, const char *agent, const char *row) {
    return R.out.fx == fx && !strcmp(R.out.agent, agent) && !strcmp(R.out.row, row);
}
// c1's page up, taken at 1000.
static void card_short(void) {
    needs_fresh();
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(take(1000));
}
// c1's page up, c3's next.
static void card_two(void) {
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C3}, 1000);
    CHECK(take(1000));
}
static void reply_up(void) { CHECK(act(POD_A_NEED_REPLY, "c1", 2050) && R.out.fx == POD_FX_VOICE_BEGIN && C.replying); }
// c1's Clarify pressed at t, and its press out (what the owner does with the effect).
static void clarify_out(uint32_t t, const char *request) {
    CHECK(act(POD_A_NEED_CLARIFY, "c1", t) && R.out.fx == POD_FX_CLARIFY);
    CHECK(pod_card_clarify(&M, &C, "c1", "a2", request, t + 60, &R));
}

// A hit drawn before or after the Reply's scene does nothing.
static void card_act_scene(void) {
    card_short();
    CHECK(!act(POD_A_TALK, "", 2000) && R.out.fx == POD_FX_NONE && !C.replying);
    reply_up();
    CHECK(!act(POD_A_NEED_ASIDE, "c1", 2100) && C.up && C.replying && R.out.fx == POD_FX_NONE && !R.redraw);
}

static void card_act_reply(void) {
    card_short();
    CHECK(act(POD_A_NEED_REPLY, "c1", 2050) && out_is(POD_FX_VOICE_BEGIN, "a2", "c1"));
    CHECK(C.replying && !C.reply_sending && C.reply_ms == 2050 && !strcmp(C.reply_row, "c1") &&
          !strcmp(C.reply_agent, "a2") && !strcmp(C.reply_name, "Beta") && !strcmp(C.reply_engine, "codex"));
    CHECK(!strcmp(M.needs.sending, "c1") && M.needs.sending_kind == HT_NEED_VOICE && !R.redraw && C.up);
    // The next tap ends it and sends; once.
    CHECK(act(POD_A_TALK, "", 3050) && out_is(POD_FX_VOICE_END, "a2", "") && C.reply_sending && C.reply_ms == 3050);
    CHECK(act(POD_A_TALK, "", 3200) && R.out.fx == POD_FX_NONE && C.replying && C.reply_sending && C.reply_ms == 3050);
}

// A button dimmed since the draw (the link down, a send out, another page) presses nothing.
static void card_act_dimmed(void) {
    card_short();
    M.linked = false;
    CHECK(act(POD_A_NEED_REPLY, "c1", 2000) && R.out.fx == POD_FX_NONE && !C.replying && !M.needs.sending[0]);
    card_short();
    CHECK(ht_needs_send(&M.needs, "c1", HT_NEED_CLARIFY, "c-1", 1500));
    CHECK(act(POD_A_NEED_REPLY, "c1", 2000) && R.out.fx == POD_FX_NONE && !C.replying);
    CHECK(act(POD_A_NEED_CLARIFY, "c1", 2100) && R.out.fx == POD_FX_NONE && !C.replying);
    card_two();
    CHECK(act(POD_A_NEED_REPLY, "c3", 2000) && R.out.fx == POD_FX_NONE && !C.replying && !M.needs.sending[0]);
}

static void card_act_clarify(void) {
    card_short();
    CHECK(act(POD_A_NEED_CLARIFY, "c1", 2000) && out_is(POD_FX_CLARIFY, "a2", "c1"));
    CHECK(C.up && !M.needs.sending[0] && !C.replying);
    // A row with no Clarify.
    needs_fresh();
    feed(1, (ht_need_t[]){C3}, 1000);
    CHECK(take(1000));
    CHECK(act(POD_A_NEED_CLARIFY, "c3", 2000) && R.out.fx == POD_FX_NONE);
}

static void card_act_open(void) {
    // A pane question of an agent the model holds: the card closes over its screen.
    needs_fresh();
    ht_need_t p = need_("p1", "a3", HT_NEED_PANE, 0, true);
    feed(1, &p, 1000);
    CHECK(take(1000));
    CHECK(act(POD_A_NEED_OPEN, "p1", 2000) && !C.up && !strcmp(R.face, "a3") && out_is(POD_FX_AGENT_OPEN, "a3", ""));
    CHECK(R.drop && R.redraw);
    // An agent it does not hold: a card's tap, and the page stays.
    needs_fresh();
    p = need_("p2", "zz", HT_NEED_PANE, 0, true);
    feed(1, &p, 1000);
    CHECK(take(1000));
    CHECK(act(POD_A_NEED_OPEN, "p2", 2000) && out_is(POD_FX_AGENT_OPEN, "zz", "p2") && !R.face[0] && C.up);
    // A card's row: its row id tells the daemon the tap moves no focus.
    card_short();
    CHECK(act(POD_A_NEED_OPEN, "c1", 2000) && out_is(POD_FX_AGENT_OPEN, "a2", "c1") && !R.face[0] && C.up);
    CHECK(act(POD_A_NEED_OPEN, "c3", 2100) && R.out.fx == POD_FX_NONE && C.up);   // another page's hit
}

static void card_act_aside(void) {
    card_short();
    CHECK(act(POD_A_NEED_ASIDE, "c1", 2000) && !C.up && R.drop && R.redraw && R.out.fx == POD_FX_NONE);
}

// The Pro's ✕ (#5179). To a daemon that takes needs.ignore the page's row leaves the list at once, and the next page
// comes by the after-send rule; to an older one it sets the page aside, as the Max's ✕ does.
static void card_act_ignore(void) {
    card_two();
    C.ignore_on = true;
    const uint32_t rev = M.revision;
    CHECK(act(POD_A_NEED_IGNORE, "c1", 2000) && out_is(POD_FX_NEEDS_IGNORE, "", "c1"));
    CHECK(C.up && R.drop && R.redraw && !strcmp(page_id(), "c3") && M.needs.row[M.needs.index].state == HT_NEED_OPENED);
    CHECK(M.needs.count == 1 && M.needs.total == 1 && M.revision != rev);
    CHECK(M.needs.by_itself && M.needs.opened_ms == 2000);   // it came by itself: the dead time holds a second tap
    CHECK(slot_holds("c3") && !slot_holds("c1"));
    // The last row: the screen closes to what is under it.
    CHECK(act(POD_A_NEED_IGNORE, "c3", 3000) && out_is(POD_FX_NEEDS_IGNORE, "", "c3"));
    CHECK(!C.up && R.drop && R.redraw && M.needs.count == 0 && M.needs.total == 0);
    // A stale hit, drawn for another page than the one up now: nothing clears.
    card_two();
    C.ignore_on = true;
    CHECK(act(POD_A_NEED_IGNORE, "c9", 2000) && R.out.fx == POD_FX_NONE && C.up && !R.drop && !R.redraw);
    CHECK(pod_card_turn(&M, &C, 1, 2100, &R) && !strcmp(page_id(), "c3"));
    CHECK(act(POD_A_NEED_IGNORE, "c1", 2200) && R.out.fx == POD_FX_NONE && C.up && !R.drop && !R.redraw);
    CHECK(M.needs.count == 2 && M.needs.total == 2 && !strcmp(page_id(), "c3"));
    // An older daemon: the page is set aside and its row stays.
    card_two();
    CHECK(act(POD_A_NEED_IGNORE, "c1", 2000) && R.out.fx == POD_FX_NONE && !C.up && R.drop && R.redraw);
    CHECK(M.needs.count == 2 && M.needs.row[0].state == HT_NEED_ASIDE);
    // No page at all: the screen closes.
    needs_fresh();
    C.up = C.ignore_on = true;
    CHECK(act(POD_A_NEED_IGNORE, "", 2000) && R.out.fx == POD_FX_NONE && !C.up && R.drop);
    // A hit drawn before the Reply's scene does nothing.
    card_short();
    C.ignore_on = true;
    reply_up();
    CHECK(!act(POD_A_NEED_IGNORE, "c1", 2100) && C.up && C.replying && R.out.fx == POD_FX_NONE && M.needs.count == 1);
}

static void card_reply_reached(void) {
    // Held: its agent's screen, and the card closes over it.
    card_short();
    reply_up();
    CHECK(act(POD_A_TALK, "", 3000) && R.out.fx == POD_FX_VOICE_END && C.replying);
    CHECK(pod_card_reply_reached(&M, &C, "a2", 4000, &R));
    CHECK(!C.replying && !C.up && !strcmp(R.face, "a2") && !M.needs.sending[0] && R.drop && R.redraw);
    CHECK(!pod_card_reply_reached(&M, &C, "a2", 5000, &R) && !R.face[0]);   // no Reply out: not the card's
    // Not held, another page there: that page, come by itself; also when the row went meanwhile.
    ht_need_t z = need_("z1", "zz", HT_NEED_CARD, HT_NEED_VOICE, true);
    for (int gone = 0; gone < 2; gone++) {
        needs_fresh();
        feed(2, (ht_need_t[]){z, C3}, 1000);
        CHECK(take(1000) && !strcmp(page_id(), "z1"));
        CHECK(act(POD_A_NEED_REPLY, "z1", 2000) && R.out.fx == POD_FX_VOICE_BEGIN);
        if (gone) feed(1, (ht_need_t[]){C3}, 2500);
        CHECK(pod_card_reply_reached(&M, &C, "zz", 3000, &R));
        CHECK(!C.replying && C.up && !strcmp(page_id(), "c3") && !R.face[0] && R.drop && R.redraw);
        CHECK(M.needs.by_itself && M.needs.opened_ms == 3000 && M.needs.row[M.needs.index].state == HT_NEED_OPENED);
    }
    // None: what is under it.
    needs_fresh();
    feed(1, &z, 1000);
    CHECK(take(1000));
    CHECK(act(POD_A_NEED_REPLY, "z1", 2000) && R.out.fx == POD_FX_VOICE_BEGIN);
    CHECK(pod_card_reply_reached(&M, &C, "zz", 3000, &R));
    CHECK(!C.replying && !C.up && !R.face[0] && R.redraw);
}

static void card_reply_over(void) {
    // The daemon's exact words: the page, with Again.
    card_two();
    reply_up();
    pod_card_reply_over(&M, &C, "Didn't catch that", 2500, &R);
    CHECK(!C.replying && C.up && !strcmp(page_id(), "c1") && !M.needs.sending[0] && R.drop && R.redraw);
    CHECK(!strcmp(M.needs.again, "c1") && M.needs.by_itself);
    // Any other words, its period too: the page, and no Again.
    card_short();
    reply_up();
    pod_card_reply_over(&M, &C, "Didn't catch that.", 2500, &R);
    CHECK(!C.replying && C.up && !strcmp(page_id(), "c1") && !M.needs.again[0]);
    // A cancel: the page, its buttons on again.
    card_short();
    reply_up();
    pod_card_reply_over(&M, &C, NULL, 2500, &R);
    CHECK(!C.replying && C.up && !strcmp(page_id(), "c1") && !M.needs.sending[0] && !M.needs.again[0]);
    pod_card_reply_over(&M, &C, NULL, 3000, &R);   // none out: nothing
    CHECK(C.up && !strcmp(page_id(), "c1") && !R.drop && !R.redraw);
    // The row went under the Reply: the scene stays until it ends, then the card closes.
    card_short();
    reply_up();
    feed(0, NULL, 2500);
    CHECK(C.up && C.replying);
    CHECK(act(POD_A_TALK, "", 3000) && R.out.fx == POD_FX_VOICE_END);
    feed(0, NULL, 3500);
    CHECK(C.up && C.replying && C.reply_sending);
    pod_card_reply_over(&M, &C, "Voice failed", 3600, &R);
    CHECK(!C.up && !C.replying && R.drop && R.redraw);
    // Another row in its place: the end is what is under it, as that row was on nobody's glass.
    card_short();
    reply_up();
    feed(1, (ht_need_t[]){C3}, 2500);
    CHECK(C.up && C.replying);
    pod_card_reply_over(&M, &C, NULL, 2600, &R);
    CHECK(!C.up);
}

static void card_clarify(void) {
    card_short();
    clarify_out(2000, REQ);
    CHECK(!strcmp(M.needs.sending, "c1") && M.needs.sending_kind == HT_NEED_CLARIFY && !strcmp(M.needs.request, REQ));
    CHECK(!strcmp(C.clarify_request, REQ) && !strcmp(C.clarify_agent, "a2") && C.clarify_ms == 2060 && !C.clarify_shut);
    CHECK(R.redraw);
    CHECK(!pod_card_clarify(&M, &C, "c1", "a2", REQ2, 2200, &R) && !strcmp(C.clarify_request, REQ));   // one at a time
    // The page is not that row any more.
    card_two();
    CHECK(act(POD_A_NEED_CLARIFY, "c1", 2000) && R.out.fx == POD_FX_CLARIFY);
    CHECK(pod_card_turn(&M, &C, 1, 3000, &R) && !strcmp(page_id(), "c3"));
    CHECK(!pod_card_clarify(&M, &C, "c1", "a2", REQ, 3100, &R) && !R.redraw);
    CHECK(!M.needs.sending[0] && !C.clarify_request[0]);
}

static void card_clarify_unsent(void) {
    card_short();
    clarify_out(2000, REQ);
    pod_card_clarify_unsent(&M, &C, "c1", REQ2, &R);   // another press: nothing
    CHECK(!strcmp(C.clarify_request, REQ) && !strcmp(M.needs.sending, "c1") && !R.redraw);
    pod_card_clarify_unsent(&M, &C, "c1", REQ, &R);
    CHECK(!C.clarify_request[0] && !M.needs.sending[0] && !M.needs.line_id[0] && R.redraw);
}

static void card_clarify_result(void) {
    // The row goes, the screen closes with it, and the answer comes 5 s later: its agent's screen.
    card_short();
    clarify_out(2000, REQ);
    feed(0, NULL, 3000);
    CHECK(!C.up && C.clarify_shut);
    pod_card_clarify_result(&M, &C, "c1", REQ, true, NULL, 2060 + 5000, &R);
    CHECK(!strcmp(R.face, "a2") && !C.up && !C.clarify_request[0]);
    // Its page still up, its row still there: the same.
    card_short();
    clarify_out(2000, REQ);
    pod_card_clarify_result(&M, &C, "c1", REQ, true, NULL, 4000, &R);
    CHECK(!strcmp(R.face, "a2") && !C.up && !M.needs.sending[0] && R.drop && R.redraw);
    // A touch since the row went: nothing moves.
    card_short();
    clarify_out(2000, REQ);
    feed(0, NULL, 3000);
    C.clarify_shut = false;
    pod_card_clarify_result(&M, &C, "c1", REQ, true, NULL, 5000, &R);
    CHECK(!R.face[0] && !C.up);
    // Within its 80 s: its agent's; past them: nothing.
    for (int late = 0; late < 2; late++) {
        card_short();
        clarify_out(2000, REQ);
        feed(0, NULL, 3000);
        pod_card_clarify_result(&M, &C, "c1", REQ, true, NULL, 2060 + (late ? 80001 : 79999), &R);
        CHECK(late ? !R.face[0] : !strcmp(R.face, "a2"));
    }
    // Another page on the glass: nothing.
    card_two();
    clarify_out(2000, REQ);
    CHECK(pod_card_turn(&M, &C, 1, 3000, &R));
    feed(1, (ht_need_t[]){C3}, 4000);
    pod_card_clarify_result(&M, &C, "c1", REQ, true, NULL, 5000, &R);
    CHECK(C.up && !strcmp(page_id(), "c3") && !R.face[0]);
    // Not its request: nothing, and its send goes on.
    card_short();
    clarify_out(2000, REQ);
    pod_card_clarify_result(&M, &C, "c1", REQ2, true, NULL, 3000, &R);
    CHECK(C.up && !R.face[0] && !strcmp(M.needs.sending, "c1") && !strcmp(C.clarify_request, REQ));
    // An agent the model does not hold has no screen: its page does not stay as if nothing went; the next page, else
    // what is under it.
    ht_need_t z = need_("z1", "zz", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true);
    for (int next = 0; next < 2; next++) {
        needs_fresh();
        feed(next ? 2 : 1, (ht_need_t[]){z, C3}, 1000);
        CHECK(take(1000));
        CHECK(act(POD_A_NEED_CLARIFY, "z1", 2000) && R.out.fx == POD_FX_CLARIFY);
        CHECK(pod_card_clarify(&M, &C, "z1", "zz", REQ, 2060, &R));
        pod_card_clarify_result(&M, &C, "z1", REQ, true, NULL, 3000, &R);
        CHECK(C.up == !!next && !M.needs.sending[0] && !R.face[0] && R.redraw);
        if (next) CHECK(!strcmp(page_id(), "c3") && M.needs.by_itself && M.needs.opened_ms == 3000);
    }
    // Not sent: the page stays with the agent's words, else ours.
    card_two();
    clarify_out(2000, REQ);
    pod_card_clarify_result(&M, &C, "c1", REQ, false, "Codex is busy.", 3000, &R);
    CHECK(C.up && !strcmp(page_id(), "c1") && !M.needs.sending[0] && !R.face[0] && R.redraw);
    CHECK(!strcmp(M.needs.line_id, "c1") && !strcmp(M.needs.line, "Codex is busy."));
    clarify_out(4000, REQ2);   // the next press: gone
    CHECK(!M.needs.line_id[0]);
    pod_card_clarify_result(&M, &C, "c1", REQ2, false, NULL, 5000, &R);   // no words of its own
    CHECK(!strcmp(M.needs.line_id, "c1") && !strcmp(M.needs.line, "Not sent. Try again."));
    CHECK(pod_card_turn(&M, &C, 1, 6000, &R) && !strcmp(page_id(), "c3") && !M.needs.line_id[0]);   // a turn: gone
}

// Claude Code's usage-limit menu (#5326): a2's pane row with its three choices, its page up.
static ht_need_t U1;
static void card_menu(void) {
    fresh();
    static const char *const labels[] = {"Stop and wait", "Wait, then continue at Dec 17 12:50 PM", "Upgrade"};
    U1 = need_("u1", "a2", HT_NEED_PANE, HT_NEED_PICK, true);
    for (int i = 0; i < 3; i++) {
        U1.opt[i].key = (uint8_t)i;
        snprintf(U1.opt[i].label, sizeof U1.opt[i].label, "%s", labels[i]);
    }
    U1.opts = 3;
    feed(1, &U1, 1000);
    CHECK(take(1000) && !strcmp(page_id(), "u1"));
}
static bool pick(const char *hit_id, int opt) { return pod_card_pick(&M, &C, hit_id, opt, &R); }

// A pick highlights its choice and sends nothing; Send sends exactly that row's key, once, until the next list.
static void card_act_pick(void) {
    card_menu();
    CHECK(act(POD_A_NEED_SEND, "u1", 2000) && R.out.fx == POD_FX_NONE && !M.needs.sending[0]);   // nothing picked
    CHECK(pick("u1", 1) && R.redraw && R.out.fx == POD_FX_NONE && M.needs.row[0].pick == 2 && !M.needs.sending[0]);
    CHECK(!pick("c9", 0) && !R.redraw && M.needs.row[0].pick == 2);   // drawn for another page
    CHECK(act(POD_A_NEED_SEND, "u1", 2100) && out_is(POD_FX_NEEDS_PICK, "wait", "u1") && R.redraw);
    CHECK(!strcmp(M.needs.sending, "u1") && M.needs.sending_kind == HT_NEED_PICK && C.up);
    // On its way: a second Send, and a pick, do nothing.
    CHECK(act(POD_A_NEED_SEND, "u1", 2200) && R.out.fx == POD_FX_NONE);
    CHECK(!pick("u1", 0) && M.needs.row[0].pick == 2);
    // Its frame went (pod_card_pick_sent): the next list answers it.
    pod_card_pick_sent(&M, &C, "u1", true, &R);
    CHECK(!R.redraw && !strcmp(M.needs.sending, "u1"));
    // The list that answers it: the row's text says what came of it, and Send waits for a new pick.
    ht_need_t back = U1;
    snprintf(back.text, sizeof back.text, "Not sent: the menu closed on your computer.");
    feed(1, &back, 2300);
    CHECK(!M.needs.sending[0] && !M.needs.row[0].pick && C.up && !strcmp(page_id(), "u1"));
    CHECK(!strcmp(M.needs.row[0].text, "Not sent: the menu closed on your computer."));
    CHECK(act(POD_A_NEED_SEND, "u1", 2400) && R.out.fx == POD_FX_NONE);
    // Upgrade, and then another.
    CHECK(pick("u1", 2) && act(POD_A_NEED_SEND, "u1", 2500) && out_is(POD_FX_NEEDS_PICK, "upgrade", "u1"));
    pod_card_pick_sent(&M, &C, "u1", true, &R);
    feed(1, &U1, 2600);
    CHECK(pick("u1", 0) && act(POD_A_NEED_SEND, "u1", 2700) && out_is(POD_FX_NEEDS_PICK, "stop", "u1"));
    // The list took the row with the menu: the next row's page, or the screen closes.
    feed(0, NULL, 2800);
    CHECK(!M.needs.sending[0] && !C.up);
}

// Dimmed since the draw (no link, a send of any page out) or a row with no menu: neither a pick nor Send does a thing.
static void card_act_pick_dimmed(void) {
    card_menu();
    M.linked = false;
    CHECK(!pick("u1", 0) && !M.needs.row[0].pick);
    M.linked = true;
    CHECK(pick("u1", 0));
    M.linked = false;
    CHECK(act(POD_A_NEED_SEND, "u1", 2000) && R.out.fx == POD_FX_NONE && !M.needs.sending[0]);
    card_short();
    CHECK(!pick("c1", 0) && act(POD_A_NEED_SEND, "c1", 2000) && R.out.fx == POD_FX_NONE && !M.needs.sending[0]);
}

// A Send that did not go (the link too busy): nothing on its way, its pick kept for the next press, though a list came
// while it waited on the link (review L1: marked, a list, then the send fails).
static void card_pick_unsent(void) {
    card_menu();
    CHECK(pick("u1", 1) && act(POD_A_NEED_SEND, "u1", 2000) && out_is(POD_FX_NEEDS_PICK, "wait", "u1"));
    feed(1, &U1, 2050);
    CHECK(!strcmp(M.needs.sending, "u1") && M.needs.row[0].pick == 2);
    pod_card_pick_sent(&M, &C, "c1", false, &R);   // another row's: nothing
    CHECK(!R.redraw && !strcmp(M.needs.sending, "u1"));
    pod_card_pick_sent(&M, &C, "u1", false, &R);
    CHECK(R.redraw && !M.needs.sending[0] && M.needs.row[0].pick == 2 && !M.needs.line_id[0] && C.up);
    pod_card_pick_sent(&M, &C, "u1", false, &R);   // once
    CHECK(!R.redraw);
    CHECK(act(POD_A_NEED_SEND, "u1", 2100) && out_is(POD_FX_NEEDS_PICK, "wait", "u1"));
}

int main(void) {
    card_guard();
    card_take();
    card_aside_and_close();
    card_needs_rows();
    card_needs_under_reply();
    card_needs_shuts_clarify();
    card_needs_on();
    card_text_asks();
    card_link_down();
    card_open();
    card_edge();
    card_turn();
    card_hit_page();
    card_glass_moved();
    card_act_scene();
    card_act_reply();
    card_act_dimmed();
    card_act_clarify();
    card_act_open();
    card_act_aside();
    card_act_ignore();
    card_reply_reached();
    card_reply_over();
    card_clarify();
    card_clarify_unsent();
    card_clarify_result();
    card_act_pick();
    card_act_pick_dimmed();
    card_pick_unsent();
    printf("Pod card: PASS (%d checks)\n", checks);
    return 0;
}
