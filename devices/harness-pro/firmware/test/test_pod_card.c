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
    printf("Pod card: PASS (%d checks)\n", checks);
    return 0;
}
