// Host test for Pod navigation (main/pod/pod_nav.c). Models are built through the public feeds only.
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "pod/pod_nav.h"
#include "pod/pod_view.h"

static int checks;
#define CHECK(c) do { assert(c); checks++; } while (0)

static pod_model_t M;
static pod_nav_t N;

static const pod_frame_t *top(void) { return &N.stack[N.depth - 1]; }
static pod_out_t act(pod_action_t a, int arg, uint32_t t) { return pod_nav_act(&N, &M, a, arg, t); }

// Tab 0 "Build": a1 a2 a3 (a3 done with a recap). Tab 1 "Docs": a4 only. a1 working, a2 idle, a4 asking.
// A whole turn: a done alone, with no turn before it, is not a task (pod_model_turn).
static void task(const char *id, uint32_t t) { pod_model_turn(&M, id, "started", NULL, 0, t - 1); pod_model_turn(&M, id, "done", NULL, 0, t); }

static void fresh(void) {
    pod_model_reset(&M);
    pod_model_agent(&M, "a1", "Alpha", "claude", "mac");
    pod_model_agent(&M, "a2", "Beta", "codex", "mac");
    pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
    pod_model_agent(&M, "a4", "Delta", "claude", "box");
    pod_model_agents_end(&M);
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 1};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 1, 1}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);
    pod_model_turn(&M, "a1", "started", NULL, 0, 10);
    task("a3", 20);
    pod_model_recap(&M, "a3", "It works. Tests pass. Shipped.", false);
    pod_model_question(&M, "a4", "Proceed?");
    pod_model_link(&M, true);   // Home lists its pages only while linked
    pod_nav_init(&N);
}

// fresh() with nobody working: Home's pages are then the Notices card and the tabs only.
static void fresh_still(void) {
    fresh();
    pod_model_turn(&M, "a1", "done", NULL, 0, 11);
}

static void to_agent(int tab, int idx) {
    act(POD_A_OPEN_TAB, tab, 0);
    act(POD_A_OPEN_AGENT, idx, 0);
}

static void nav_test_open_by_state(void) {
    fresh();
    CHECK(N.depth == 1 && top()->view == POD_V_TABS);
    act(POD_A_OPEN_TAB, 0, 0);
    CHECK(N.depth == 2 && top()->view == POD_V_TAB && top()->tab == 0);
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 3 && !strcmp(l[2]->id, "a3"));
    pod_out_t o = act(POD_A_OPEN_AGENT, 2, 0);   // done with a recap
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a3") && top()->view == POD_V_RECAP && N.depth == 3);
    act(POD_A_BACK, 0, 0);                       // a room's back is Home: the TAB frame is never drawn
    CHECK(N.depth == 1 && top()->view == POD_V_TABS);
    act(POD_A_OPEN_TAB, 0, 0);
    o = act(POD_A_OPEN_AGENT, 0, 0);             // working
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a1") && top()->view == POD_V_AGENT);
    CHECK(!strcmp(top()->agent, "a1") && top()->tab == 0);
    act(POD_A_BACK, 0, 0);
    act(POD_A_OPEN_TAB, 0, 0);
    CHECK(act(POD_A_OPEN_AGENT, 9, 0).fx == POD_FX_NONE && N.depth == 2);
    act(POD_A_BACK, 0, 0);                       // a list pops one level
    CHECK(act(POD_A_OPEN_TAB, 7, 0).fx == POD_FX_NONE && N.depth == 1);
    act(POD_A_BACK, 0, 0);
    CHECK(N.depth == 1 && top()->view == POD_V_TABS);   // BACK on the root does nothing
}

static void nav_test_prev_next_wrap(void) {
    fresh();
    to_agent(0, 0);
    pod_out_t o = act(POD_A_PREV, 0, 0);          // wraps to a3, which opens on its recap
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a3") && top()->view == POD_V_RECAP && N.depth == 3);
    o = act(POD_A_NEXT, 0, 0);                    // wraps to a1
    CHECK(!strcmp(o.agent, "a1") && top()->view == POD_V_AGENT && top()->tab == 0);
    act(POD_A_NEXT, 0, 0);
    CHECK(!strcmp(top()->agent, "a2") && top()->view == POD_V_AGENT && N.depth == 3);
    // a single-agent tab wraps to itself
    act(POD_A_BACK, 0, 0); act(POD_A_BACK, 0, 0);
    to_agent(1, 0);
    act(POD_A_NEXT, 0, 0);
    CHECK(!strcmp(top()->agent, "a4") && N.depth == 3);
}

static void nav_test_talk_send(void) {
    fresh();
    to_agent(0, 0);
    pod_out_t o = act(POD_A_TALK, 0, 1234);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a1") && top()->view == POD_V_TALK && N.talk_started_ms == 1234);
    o = act(POD_A_TALK, 0, 5000);
    CHECK(o.fx == POD_FX_VOICE_END && !strcmp(o.agent, "a1") && top()->view == POD_V_TALK && N.depth == 3 && N.sending);
    CHECK(N.send_started_ms == 5000 && !strcmp(N.sent_agent, "a1"));
    // a tap while sending is ignored: no second recording, nothing moves
    o = act(POD_A_TALK, 0, 5500);
    CHECK(o.fx == POD_FX_NONE && top()->view == POD_V_TALK && N.send_started_ms == 5000);
    // talk_over clears it and goes back
    pod_nav_talk_over(&N);
    CHECK(top()->view == POD_V_AGENT && !N.sending);
}

// Sending leaves TALK only on a real turn (not the optimistic sent), or after POD_SENT_WAIT_MS.
static void sending_to(const char *id, uint32_t at) {
    fresh();
    to_agent(0, 1);                               // a2 (idle)
    if (strcmp(id, "a2")) { act(POD_A_BACK, 0, 0); to_agent(0, 0); }   // a1 (working)
    act(POD_A_TALK, 0, at - 1000);
    act(POD_A_TALK, 0, at);
}
static void nav_test_send_release(void) {
    // idle agent: the optimistic Working keeps the voice screen; a real turn releases it to AGENT
    sending_to("a2", 5000);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_TALK && N.sending);
    pod_model_sent(&M, "a2", 5100);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_TALK && N.sending);
    pod_model_clock(&M, 5000 + POD_SENT_WAIT_MS - 1);
    pod_nav_flip_recaps(&N, &M);
    CHECK(top()->view == POD_V_TALK);
    pod_model_turn(&M, "a2", "started", NULL, 0, 7000);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_AGENT && !N.sending && N.depth == 3);
    // an agent already working: the old turn does not release; the send is marked, then the daemon speaks
    sending_to("a1", 20000);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_TALK);
    pod_model_sent(&M, "a1", 20100);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_TALK);
    pod_model_turn(&M, "a1", "activity", "Reading", 3, 21000);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_AGENT && !N.sending);
    // no turn: back after POD_SENT_WAIT_MS, to the screen TALK came from
    sending_to("a2", 50000);
    pod_model_sent(&M, "a2", 50100);
    pod_model_clock(&M, 50000 + POD_SENT_WAIT_MS);
    pod_nav_flip_recaps(&N, &M);
    CHECK(top()->view == POD_V_AGENT && !N.sending);
    // unsend and BACK clear it
    sending_to("a2", 90000);
    pod_nav_unsend(&N);
    CHECK(top()->view == POD_V_AGENT && !N.sending && N.sent_agent[0] == 0);
    sending_to("a2", 95000);
    CHECK(act(POD_A_BACK, 0, 95100).fx == POD_FX_VOICE_ABORT && !N.sending);
}

static void leave_case(pod_action_t a, int want_depth, const char *want_agent) {
    fresh();
    to_agent(0, 1);                               // a2
    CHECK(act(POD_A_TALK, 0, 100).fx == POD_FX_VOICE_BEGIN);
    pod_out_t o = act(a, 0, 200);
    CHECK(o.fx == POD_FX_VOICE_ABORT && !strcmp(o.agent, "a2") && !o.swipe);
    CHECK(N.depth == want_depth);
    if (want_agent) CHECK(top()->view != POD_V_TALK && !strcmp(top()->agent, want_agent));
    // nothing more is emitted, and an END never comes after
    CHECK(act(POD_A_NONE, 0, 300).fx == POD_FX_NONE);
    CHECK(N.send_started_ms == 0 && N.sent_agent[0] == 0);
}

// Only a sideways swipe's open is marked, so the cable can tell it from a tap.
static void nav_test_open_swipe_flag(void) {
    fresh();
    to_agent(0, 0);
    pod_out_t o = act(POD_A_NEXT, 0, 0);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a2") && o.swipe);
    o = act(POD_A_PREV, 0, 0);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a1") && o.swipe);
    fresh();
    act(POD_A_OPEN_TAB, 0, 0);
    o = act(POD_A_OPEN_AGENT, 0, 0);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !o.swipe);
    fresh();
    o = act(POD_A_ENTER_TAB, 0, 0);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !o.swipe);
    fresh();
    pod_model_unread_add(&M, "a3", "Gamma", "It works.", 20, 21);
    act(POD_A_INBOX, 0, 1);
    o = act(POD_A_OPEN_NOTIF, 0, 2);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !o.swipe);
    fresh();
    o = act(POD_A_FOLLOW, pod_model_find(&M, "a4") - M.agents, 0);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !o.swipe);
}

static void nav_test_leave_talk_aborts(void) {
    leave_case(POD_A_BACK, 1, NULL);              // a room's back is Home
    leave_case(POD_A_PANES, 1, NULL);
    leave_case(POD_A_TABS, 1, NULL);
    leave_case(POD_A_PREV, 3, "a1");
    leave_case(POD_A_NEXT, 3, "a3");
}

// TABS goes straight to the root from any agent screen (PANES to the tab's list); on a list or the root it does nothing.
static void nav_test_tabs_button(void) {
    fresh();
    to_agent(0, 1);                               // a2: AGENT, depth 3
    CHECK(act(POD_A_TABS, 0, 0).fx == POD_FX_NONE && N.depth == 1 && top()->view == POD_V_TABS);
    to_agent(0, 2);                               // a3 opens on its recap
    CHECK(top()->view == POD_V_RECAP);
    CHECK(act(POD_A_TABS, 0, 0).fx == POD_FX_NONE && N.depth == 1);
    act(POD_A_OPEN_TAB, 0, 0);
    CHECK(act(POD_A_PANES, 0, 0).fx == POD_FX_NONE && N.depth == 2 && top()->view == POD_V_TAB);   // a list: nothing
    CHECK(act(POD_A_TABS, 0, 0).fx == POD_FX_NONE && N.depth == 1);   // Home from any screen
    act(POD_A_BACK, 0, 0);
    CHECK(act(POD_A_TABS, 0, 0).fx == POD_FX_NONE && N.depth == 1);
}

static void nav_test_recap_toggle(void) {
    fresh();
    to_agent(0, 1);                               // a2 idle, no recap: AGENT
    CHECK(top()->view == POD_V_AGENT);
    act(POD_A_RECAP, 0, 0);
    CHECK(top()->view == POD_V_RECAP);
    act(POD_A_RECAP, 0, 0);
    CHECK(top()->view == POD_V_AGENT);
    act(POD_A_BACK, 0, 0);
    act(POD_A_OPEN_TAB, 0, 0);
    act(POD_A_OPEN_AGENT, 2, 0);                  // a3 opens on its recap: RECAP does nothing
    CHECK(top()->view == POD_V_RECAP);
    act(POD_A_RECAP, 0, 0);
    CHECK(top()->view == POD_V_RECAP);
    act(POD_A_PANES, 0, 0);
    CHECK(top()->view == POD_V_TABS && N.depth == 1);   // Home: the TAB frame is never shown
    to_agent(0, 1);
    // scroll clamps at 0
    act(POD_A_SCROLL, 50, 0); act(POD_A_SCROLL, -80, 0);
    CHECK(top()->scroll == 0);
    act(POD_A_SCROLL, 30, 0);
    CHECK(top()->scroll == 30);
}

static void nav_test_agent_vanishes(void) {
    fresh();
    to_agent(0, 1);                               // a2
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "a1", "Alpha", "claude", "mac");
    pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
    pod_model_agent(&M, "a4", "Delta", "claude", "box");
    pod_model_agents_end(&M);
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 1};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 1, 1}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);
    CHECK(pod_model_find(&M, "a2") == NULL);
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == 1 && top()->view == POD_V_TABS);   // Home: the TAB frame is never shown
    // the tab itself goes
    act(POD_A_BACK, 0, 0);
    to_agent(1, 0);                               // Docs: a4
    CHECK(N.depth == 3 && !strcmp(top()->agent, "a4") && top()->tab == 1);
    cable_swarm_t gone[1] = {{"s1", "Build", 3, 3}};
    const char *const *idsg[1] = {x};
    uint8_t cg[1] = {3};
    pod_model_swarms(&M, gone, idsg, cg, 1, "s1", NULL, 0);   // Docs is closed
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == 1 && top()->view == POD_V_TABS);
    cable_swarm_t one[1] = {{"s2", "Docs", 1, 1}};
    const char *const *ids1[1] = {y};
    uint8_t c1[1] = {1};
    pod_model_swarms(&M, one, ids1, c1, 1, "s2", NULL, 0);
    // a recording on a vanished agent reports its abort
    to_agent(0, 0);                               // a4 (Docs is tab 0 now)
    act(POD_A_TALK, 0, 1);
    pod_model_agents_begin(&M);
    pod_model_agents_end(&M);
    pod_out_t o = pod_nav_sync(&N, &M);
    CHECK(o.fx == POD_FX_VOICE_ABORT && !strcmp(o.agent, "a4"));
    CHECK(N.depth == 1 && top()->view == POD_V_TABS);
    // a stable model changes nothing
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE && N.depth == 1);
}

static void nav_test_recent_list(void) {
    fresh();
    pod_model_turn(&M, "a2", "started", NULL, 0, 30);   // a1, a2 working; a4 asking; a3 done at 20
    act(POD_A_OPEN_TAB, POD_TAB_RECENT, 0);
    CHECK(top()->view == POD_V_TAB && top()->tab == POD_TAB_RECENT);
    const pod_agent_t *w[POD_AGENTS_MAX];
    int n = pod_model_recent(&M, w, POD_RECENT_MAX);
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(n == 4 && pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == n);
    for (int i = 0; i < n; i++) CHECK(l[i] == w[i]);
    CHECK(!strcmp(l[0]->id, "a2") && !strcmp(l[1]->id, "a3") && !strcmp(l[2]->id, "a4") && !strcmp(l[3]->id, "a1"));
    act(POD_A_OPEN_AGENT, 2, 100);                      // a4: opening is not a task, the order stays
    CHECK(!strcmp(top()->agent, "a4") && top()->tab == POD_TAB_RECENT);
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 4 && !strcmp(l[0]->id, "a2") && !strcmp(l[2]->id, "a4"));
    act(POD_A_PREV, 0, 101);                            // steps within the Recent list
    CHECK(!strcmp(top()->agent, "a3") && top()->tab == POD_TAB_RECENT);
    act(POD_A_NEXT, 0, 102);
    CHECK(!strcmp(top()->agent, "a4"));
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 4 && !strcmp(l[0]->id, "a2"));
    // a4 stops asking: it stays open and in the list
    pod_model_question_close(&M, "a4");
    pod_model_turn(&M, "a4", "done", NULL, 0, 40);
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 3 && !strcmp(top()->agent, "a4"));
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 4);
}

static void nav_test_recent_agent_keeps_open_when_it_falls_off(void) {
    fresh();
    pod_model_turn(&M, "a1", "done", NULL, 0, 21);        // nobody busy: only recency ranks
    pod_model_question_close(&M, "a4");
    pod_model_turn(&M, "a4", "done", NULL, 0, 22);
    for (int i = 0; i < 10; i++) {
        char id[8]; snprintf(id, sizeof id, "x%d", i);
        pod_model_agent(&M, id, id, "claude", "mac");
        task(id, 1000 + 10u * (uint32_t)i);
    }
    act(POD_A_OPEN_TAB, POD_TAB_RECENT, 0);
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == POD_RECENT_MAX);
    act(POD_A_OPEN_AGENT, 7, 2000);                     // the 8th, the oldest: opening does not move it
    char open_id[ID_MAX];
    snprintf(open_id, sizeof open_id, "%s", top()->agent);
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == POD_RECENT_MAX && !strcmp(l[POD_RECENT_MAX - 1]->id, open_id));
    for (int i = 0; i < 10; i++) {                      // ten others get news: the open one falls off the 8
        char id[8]; snprintf(id, sizeof id, "x%d", i);
        if (strcmp(id, open_id)) task(id, 3000 + 10u * (uint32_t)i);
    }
    int n = pod_nav_list(&N, &M, l, POD_AGENTS_MAX);
    CHECK(n == POD_RECENT_MAX + 1 && !strcmp(l[n - 1]->id, open_id));
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE && N.depth == 3);
}

static void nav_test_working_agent_finishes_stays(void) {
    fresh();                                      // a1 working, a4 asking, a3 done
    act(POD_A_OPEN_TAB, POD_TAB_RECENT, 0);
    act(POD_A_OPEN_AGENT, 2, 60);                 // a1 (a3, a4, a1 by recency; a2 has had no task)
    CHECK(!strcmp(top()->agent, "a1") && top()->view == POD_V_AGENT && N.depth == 3);
    pod_model_turn(&M, "a1", "done", NULL, 0, 70);
    pod_model_recap(&M, "a1", "Done it. All green.", false);
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == 3 && !strcmp(top()->agent, "a1") && top()->tab == POD_TAB_RECENT && top()->view == POD_V_RECAP);
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 3 && !strcmp(l[0]->id, "a1"));
    // stepping works from where it sits
    act(POD_A_NEXT, 0, 80);
    CHECK(!strcmp(top()->agent, l[1]->id));
    // not while talking: the view stays TALK
    act(POD_A_BACK, 0, 0);
    act(POD_A_OPEN_TAB, POD_TAB_RECENT, 0);
    act(POD_A_OPEN_AGENT, 2, 90);                 // a1, a3, a4: a4
    CHECK(!strcmp(top()->agent, "a4") && top()->view == POD_V_AGENT);
    act(POD_A_TALK, 0, 99);
    pod_model_question_close(&M, "a4");
    pod_model_turn(&M, "a4", "done", NULL, 0, 100);
    pod_model_recap(&M, "a4", "Answered.", false);
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE && top()->view == POD_V_TALK && N.depth == 3);
}

static void nav_test_working_agent_removed_pops(void) {
    fresh();
    act(POD_A_OPEN_TAB, POD_TAB_RECENT, 0);
    act(POD_A_OPEN_AGENT, 2, 0);                  // a1
    CHECK(!strcmp(top()->agent, "a1"));
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "a2", "Beta", "codex", "mac");
    pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
    pod_model_agent(&M, "a4", "Delta", "claude", "box");
    pod_model_agents_end(&M);
    CHECK(pod_model_find(&M, "a1") == NULL);
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == 1 && top()->view == POD_V_TABS);   // Home: the TAB frame is never shown
}

static void nav_test_depth_cap(void) {
    fresh();
    for (int i = 0; i < 50; i++) {
        act(POD_A_OPEN_TAB, 0, i);
        act(POD_A_OPEN_AGENT, 0, i);
        act(POD_A_OPEN_TAB, 0, i);
        act(POD_A_OPEN_AGENT, 1, i);
        act(i & 1 ? POD_A_NEXT : POD_A_PREV, 0, i);
        act(POD_A_TALK, 0, i);
        CHECK(N.depth <= 4);
    }
    CHECK(N.depth == 3);
    for (int i = 0; i < 10; i++) act(POD_A_BACK, 0, 0);
    CHECK(N.depth == 1);
}

// M9: a frame names its tab by id. A tab inserted before the open one moves its index; the frame follows.
static void nav_test_tab_identity(void) {
    fresh();
    act(POD_A_OPEN_TAB, 1, 0);                              // Docs
    CHECK(top()->tab == 1 && !strcmp(top()->tab_id, "s2"));
    act(POD_A_OPEN_AGENT, 0, 0);                            // a4 on Docs
    CHECK(N.depth == 3 && top()->tab == 1 && !strcmp(top()->tab_id, "s2"));
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4"};
    const char *const *ids[3] = {NULL, x, y};
    uint8_t cnt[3] = {0, 3, 1};
    cable_swarm_t it[3] = {{"s0", "Inbox", 1, 1}, {"s1", "Build", 3, 3}, {"s2", "Docs", 1, 1}};
    pod_model_swarms(&M, it, ids, cnt, 3, "s1", NULL, 0);
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == 3 && N.stack[1].tab == 2 && top()->tab == 2);
    CHECK(!strcmp(M.tabs[top()->tab].name, "Docs"));
    // the tab is closed: its frames pop
    cable_swarm_t only[1] = {{"s1", "Build", 3, 3}};
    const char *const *ids1[1] = {x};
    uint8_t c1[1] = {3};
    pod_model_swarms(&M, only, ids1, c1, 1, "s1", NULL, 0);
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 1);
}

// M10: a talk that ends without the person (refused start, link lost, the cap) goes back to the screen it came
// from, and never pops.
static void nav_test_talk_over_restores(void) {
    fresh();
    to_agent(0, 0);                                         // a1, working: Agent
    act(POD_A_TALK, 0, 5);
    CHECK(top()->view == POD_V_TALK && N.depth == 3);
    pod_nav_talk_over(&N);
    CHECK(top()->view == POD_V_AGENT && N.depth == 3 && !strcmp(top()->agent, "a1"));
    act(POD_A_BACK, 0, 0);
    CHECK(N.depth == 1 && top()->view == POD_V_TABS);       // Home: the TAB frame is never shown
    to_agent(0, 2);                                         // a3, done with a recap: Recap
    CHECK(top()->view == POD_V_RECAP);
    act(POD_A_TALK, 0, 6);
    CHECK(top()->view == POD_V_TALK);
    pod_nav_talk_over(&N);
    CHECK(top()->view == POD_V_RECAP && N.depth == 3);
    pod_nav_talk_over(&N);                                  // not talking: nothing
    CHECK(top()->view == POD_V_RECAP && N.depth == 3);
}

// After SEND the voice screen stays up until the agent's real turn starts; then it is the Agent screen even for a done
// agent with a recap, and its answer flips back to the Recap. With no turn in POD_SENT_WAIT_MS it returns to where TALK came from.
static void nav_test_send_stays_on_agent(void) {
    fresh();
    to_agent(0, 2);                                         // a3: done, recap
    CHECK(top()->view == POD_V_RECAP);
    act(POD_A_TALK, 0, 1000);
    act(POD_A_TALK, 0, 1000);                               // SEND
    CHECK(top()->view == POD_V_TALK && N.sending);
    pod_model_clock(&M, 1000 + POD_SENT_WAIT_MS - 1);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_TALK);
    pod_model_turn(&M, "a3", "started", NULL, 0, 2000);     // the message was taken: it is working
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_AGENT && !N.sending);
    pod_model_turn(&M, "a3", "done", NULL, 0, 3000);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_RECAP);                      // its answer is the recap now
    // no turn ever starts: after POD_SENT_WAIT_MS it goes back to the Recap it came from
    act(POD_A_TALK, 0, 5000);
    act(POD_A_TALK, 0, 5000);
    CHECK(top()->view == POD_V_TALK);
    pod_model_clock(&M, 5000 + POD_SENT_WAIT_MS - 1);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_TALK);
    pod_model_clock(&M, 5000 + POD_SENT_WAIT_MS);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_RECAP && !N.sending);
}

// An agent open on its Recap that starts working (or asking) shows its Agent screen: no effect, same depth. Not under TALK,
// and not for a Recap the person chose on an agent that was already working.
static void nav_test_recap_flips_to_agent_when_work_starts(void) {
    fresh();
    to_agent(0, 2);                                         // a3: done, recap
    CHECK(top()->view == POD_V_RECAP && N.depth == 3);
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE && top()->view == POD_V_RECAP);   // nothing changed: stays
    pod_model_turn(&M, "a3", "started", NULL, 0, 2000);
    pod_out_t o = pod_nav_sync(&N, &M);
    CHECK(o.fx == POD_FX_NONE && N.depth == 3 && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a3"));
    pod_model_turn(&M, "a3", "done", NULL, 0, 3000);        // finishes: back to its recap (existing flip)
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_RECAP);
    // asking counts too
    pod_model_question(&M, "a3", "Proceed?");
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE && top()->view == POD_V_AGENT && N.depth == 3);

    // the clock alone (no feed) never starts work, but a render-time flip call sees a feed made since the last sync
    fresh();
    to_agent(0, 2);
    pod_nav_flip_recaps(&N, &M);
    pod_model_turn(&M, "a3", "started", NULL, 0, 2000);
    pod_nav_flip_recaps(&N, &M);
    CHECK(top()->view == POD_V_AGENT);

    // not while TALK: the view stays TALK, and the edge still fires when the talk is over
    fresh();
    to_agent(0, 2);
    pod_nav_sync(&N, &M);
    act(POD_A_TALK, 0, 1000);
    CHECK(top()->view == POD_V_TALK);
    pod_model_turn(&M, "a3", "started", NULL, 0, 2000);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_TALK && N.depth == 3);
    pod_nav_talk_over(&N);
    CHECK(top()->view == POD_V_RECAP);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_AGENT);

    // a Recap chosen on an agent that was already working stays (no edge)
    fresh();
    to_agent(0, 0);                                         // a1 working, no recap yet: AGENT
    pod_nav_sync(&N, &M);
    act(POD_A_RECAP, 0, 0);
    CHECK(top()->view == POD_V_RECAP);
    pod_nav_sync(&N, &M);
    pod_model_turn(&M, "a1", "activity", "Reading", 3, 50);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_RECAP);

    // another agent's work does not move this view
    fresh();
    to_agent(0, 2);
    pod_nav_sync(&N, &M);
    pod_model_turn(&M, "a2", "started", NULL, 0, 2000);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_RECAP);
}

// The long Recap bubble's hit is the glue's to scroll: the nav changes nothing for it, not even the recap's place.
static void nav_test_recap_text_is_a_hit(void) {
    static pod_nav_t n0;
    static pod_model_t m0;
    fresh();
    to_agent(0, 2);                                         // a3: done, recap
    N.stack[2].scroll = 120;
    memcpy(&n0, &N, sizeof N);
    memcpy(&m0, &M, sizeof M);
    CHECK(act(POD_A_RECAP_TEXT, 368, 100).fx == POD_FX_NONE);
    CHECK(!memcmp(&n0, &N, sizeof N) && !memcmp(&m0, &M, sizeof M));
}

// The Recap's scroll is px. The Agent -> Recap flip after the agent worked shows a new answer: row 1. Coming back to the
// same Recap frame without opening it again (Talk over, Back from the Inbox) keeps the place the person left.
static void nav_test_recap_flip_back_starts_at_row_1(void) {
    fresh();
    to_agent(0, 2);                                         // a3: done, recap
    pod_nav_sync(&N, &M);
    N.stack[2].scroll = 200;
    pod_model_turn(&M, "a3", "started", NULL, 0, 2000);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_AGENT);
    pod_model_turn(&M, "a3", "done", NULL, 0, 3000);
    pod_nav_sync(&N, &M);
    CHECK(top()->view == POD_V_RECAP && top()->scroll == 0);

    fresh();
    to_agent(0, 2);
    pod_nav_sync(&N, &M);
    N.stack[2].scroll = 200;
    act(POD_A_TALK, 0, 1000);
    CHECK(top()->view == POD_V_TALK);
    pod_nav_talk_over(&N);
    CHECK(top()->view == POD_V_RECAP && top()->scroll == 200);
    act(POD_A_INBOX, 0, 1001);
    CHECK(N.depth == 4 && top()->view == POD_V_INBOX);
    act(POD_A_BACK, 1, 1002);
    CHECK(N.depth == 3 && top()->view == POD_V_RECAP && top()->scroll == 200);
    N.stack[2].scroll = 0;
    act(POD_A_SCROLL, 46, 1003);
    CHECK(top()->scroll == 46);                             // px, added as given
}

// M12: the Recent list uses the effective state: a real turn stays working however quiet; a send whose turn never came
// stops counting as working after POD_SENT_WAIT_MS.
static void nav_test_stale_leaves_working(void) {
    fresh();
    act(POD_A_OPEN_TAB, POD_TAB_RECENT, 0);
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 3);    // the three with tasks; a1 working, a4 asking
    pod_model_clock(&M, 10 + 900000);
    CHECK(pod_model_eff(&M, pod_model_find(&M, "a1")) == POD_WORKING);
    pod_model_sent(&M, "a2", 10 + 900000);
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 4 && pod_model_eff(&M, pod_model_find(&M, "a2")) == POD_WORKING);
    pod_model_clock(&M, 10 + 900000 + POD_SENT_WAIT_MS + 1);
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 4);
    CHECK(pod_model_eff(&M, pod_model_find(&M, "a2")) == POD_IDLE && pod_model_eff(&M, pod_model_find(&M, "a4")) == POD_ASKING);
}

// The Tabs grid scrolls by rows in the root frame: SCROLL adds (never below 0), a model change or sync leaves it, and the
// root frame holds no tab (the chosen cover is the model's selected tab).
static void nav_test_grid_scroll(void) {
    fresh_still();
    act(POD_A_SCROLL, 1, 0);
    CHECK(top()->scroll == 1 && N.depth == 1 && top()->tab_id[0] == 0);
    act(POD_A_SCROLL, -5, 0);
    CHECK(top()->scroll == -2);                   // the Notices card (a4 asks)
    act(POD_A_SCROLL, 3, 0);
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == 1 && top()->view == POD_V_TABS && N.depth == 1);   // clamped to the last tab
    act(POD_A_OPEN_TAB, 0, 0);                    // opening a tab leaves the root's offset where it was
    act(POD_A_BACK, 0, 0);
    CHECK(N.depth == 1 && top()->scroll == 1);
}

static void nav_test_follow(void) {
    fresh();
    // Other tab: a4 is only in "Docs" (tab 1); a4 is asking -> Agent. No effect, the stack is replaced.
    act(POD_A_OPEN_TAB, 0, 0);
    CHECK(pod_nav_follow(&N, &M, "a4", 100));
    CHECK(N.depth == 3 && N.stack[0].view == POD_V_TABS && N.stack[1].view == POD_V_TAB);
    CHECK(N.stack[1].tab == 1 && !strcmp(N.stack[1].tab_id, "s2"));
    CHECK(top()->view == POD_V_AGENT && !strcmp(top()->agent, "a4") && top()->tab == 1);
    CHECK(!M.agents[3].has_act || M.agents[3].act_ms != 100);   // following is not a task: Recent does not move
    // Done with a recap -> Recap; selected tab holds it.
    CHECK(pod_nav_follow(&N, &M, "a3", 200));
    CHECK(N.depth == 3 && N.stack[1].tab == 0 && top()->view == POD_V_RECAP && !strcmp(top()->agent, "a3"));
    // The same agent again: no-op.
    N.stack[2].scroll = 5;
    CHECK(!pod_nav_follow(&N, &M, "a3", 300) && N.stack[2].scroll == 5);
    // Unknown agent: nothing.
    CHECK(!pod_nav_follow(&N, &M, "zz", 300) && N.depth == 3 && !strcmp(top()->agent, "a3"));
    // Working agent opens on Agent.
    CHECK(pod_nav_follow(&N, &M, "a1", 400) && top()->view == POD_V_AGENT && N.stack[1].tab == 0);
    // TALK on top: ignored.
    act(POD_A_TALK, 0, 500);
    CHECK(top()->view == POD_V_TALK);
    CHECK(!pod_nav_follow(&N, &M, "a4", 600) && top()->view == POD_V_TALK && !strcmp(top()->agent, "a1"));
    pod_nav_talk_over(&N);
    // In two tabs: the window's selected tab wins; otherwise the first that holds it.
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4", "a3"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 2};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 2, 2}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s2", NULL, 0);
    pod_nav_sync(&N, &M);
    CHECK(pod_nav_follow(&N, &M, "a3", 700) && N.stack[1].tab == 1 && !strcmp(N.stack[1].tab_id, "s2"));
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);
    pod_nav_init(&N);
    CHECK(pod_nav_follow(&N, &M, "a3", 800) && N.stack[1].tab == 0);
    // Not in any tab: Recent.
    pod_model_agent(&M, "a9", "Zeta", "claude", "mac");
    pod_model_agents_end(&M);
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);
    CHECK(pod_nav_follow(&N, &M, "a9", 900));
    CHECK(N.depth == 3 && N.stack[1].tab == POD_TAB_RECENT && !N.stack[1].tab_id[0] && !strcmp(top()->agent, "a9"));
    const pod_agent_t *l[POD_AGENTS_MAX];
    int n = pod_nav_list(&N, &M, l, POD_AGENTS_MAX);   // held at the end while open, but following is not a task
    CHECK(n >= 1 && !strcmp(l[n - 1]->id, "a9"));
    n = pod_model_recent(&M, l, POD_RECENT_MAX);
    for (int i = 0; i < n; i++) CHECK(strcmp(l[i]->id, "a9") != 0);
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE && N.depth == 3);
}

static void nav_test_follow_scrolls_row_into_sight(void) {
    pod_model_reset(&M);
    static char names[12][4];
    static const char *ids[12];
    for (int i = 0; i < 12; i++) { snprintf(names[i], sizeof names[i], "b%d", i); ids[i] = names[i]; pod_model_agent(&M, ids[i], ids[i], "claude", "mac"); }
    pod_model_agents_end(&M);
    const char *const *all[1] = {ids};
    uint8_t cnt[1] = {12};
    cable_swarm_t it[1] = {{"s1", "Big", 12, 12}};
    pod_model_swarms(&M, it, all, cnt, 1, "s1", NULL, 0);
    pod_nav_init(&N);
    CHECK(pod_nav_follow(&N, &M, "b10", 5));
    CHECK(N.stack[1].scroll == 7 && N.stack[1].scroll <= 12 - 7 + 2);   // row 10, view clamps to 5..11
    pod_nav_init(&N);
    CHECK(pod_nav_follow(&N, &M, "b1", 5) && N.stack[1].scroll == 0);
}

static void nav_test_inbox(void) {
    fresh();
    // Open from Tabs; from a TAB too; BACK pops; a second open does nothing; TALK refuses it.
    CHECK(act(POD_A_INBOX, 0, 0).fx == POD_FX_NONE && N.depth == 2 && top()->view == POD_V_INBOX && top()->tab == POD_TAB_RECENT);
    act(POD_A_INBOX, 0, 0);
    CHECK(N.depth == 2);
    act(POD_A_BACK, 0, 0);
    CHECK(N.depth == 1 && top()->view == POD_V_TABS);
    to_agent(0, 0);
    act(POD_A_TALK, 0, 5);
    act(POD_A_INBOX, 0, 6);
    CHECK(top()->view == POD_V_TALK && N.depth == 3);
    act(POD_A_TABS, 0, 7);
    CHECK(N.depth == 1);
    to_agent(0, 2);                                   // an agent screen: the Inbox goes over it
    act(POD_A_INBOX, 0, 8);
    CHECK(N.depth == 4 && top()->view == POD_V_INBOX);
    act(POD_A_BACK, 0, 9);
    CHECK(N.depth == 3 && top()->view == POD_V_RECAP && !strcmp(top()->agent, "a3"));

    // Opening a row: that agent over the Inbox, AGENT_OPEN, the entry read (a token one queued for the host).
    fresh();
    pod_model_unread_append(&M, "a3", "Gamma", "tok3", "It works.", 100);
    pod_model_unread_append(&M, "a1", "Alpha", "", "more", 100);
    pod_model_unread_append(&M, "gone", "Ghost", "tokg", "not on the roster", 100);
    act(POD_A_INBOX, 0, 100);
    CHECK(act(POD_A_OPEN_NOTIF, 7, 100).fx == POD_FX_NONE && M.unread_count == 3);        // out of range
    pod_out_t o = act(POD_A_OPEN_NOTIF, 0, 100);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a3") && N.depth == 3 && top()->view == POD_V_RECAP);
    CHECK(top()->tab == 0 && M.unread_count == 2 && !pod_model_unread_find(&M, "a3"));   // the room is the agent's own tab (Build)
    pod_read_out_t r[4];
    CHECK(pod_model_take_reads(&M, r, 4) == 1 && !strcmp(r[0].agent, "a3") && !strcmp(r[0].token, "tok3"));
    act(POD_A_BACK, 0, 101);
    CHECK(N.depth == 2 && top()->view == POD_V_INBOX);
    o = act(POD_A_OPEN_NOTIF, 0, 102);                      // a1 is working: its Agent screen
    CHECK(o.fx == POD_FX_AGENT_OPEN && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1") && M.read_count == 0);
    act(POD_A_BACK, 0, 103);
    int gone = -1;
    for (int i = 0; i < M.unread_count; i++) if (!strcmp(M.unread[i].agent, "gone")) gone = i;
    o = act(POD_A_OPEN_NOTIF, gone, 104);                   // not on the roster: read, nothing opens
    CHECK(o.fx == POD_FX_NONE && N.depth == 2 && M.unread_count == 1 && pod_model_take_reads(&M, r, 4) == 1);   // a1's entry waits: its Agent screen has no recap

    // From an agent screen the Inbox is the 4th frame; opening a row there keeps the stack within its cap.
    fresh();
    pod_model_unread_append(&M, "a2", "Beta", "t2", "hi", 1);
    to_agent(0, 0);
    act(POD_A_INBOX, 0, 1);
    CHECK(N.depth == 4);
    o = act(POD_A_OPEN_NOTIF, 0, 2);
    CHECK(o.fx == POD_FX_AGENT_OPEN && N.depth == 3 && N.stack[1].view == POD_V_INBOX && top()->view == POD_V_RECAP && !strcmp(top()->agent, "a2"));   // an entry is told by the recap
    pod_model_unread_append(&M, "a4", "Delta", "t4", "q", 3);
    pod_model_turn(&M, "a2", "started", NULL, 0, 4);
    pod_model_turn(&M, "a4", "started", NULL, 0, 4);
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) >= 2);
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 3 && N.stack[1].view == POD_V_INBOX);   // sync keeps the Inbox frame

    // Opening an agent whose recap shows marks it read, and so does a follow; an Agent screen has no recap, so it reads nothing.
    fresh();
    pod_model_unread_append(&M, "a1", "Alpha", "t1", "x", 1);
    pod_model_unread_append(&M, "a3", "Gamma", "t3", "y", 1);
    act(POD_A_OPEN_TAB, 0, 2);
    act(POD_A_OPEN_AGENT, 0, 2);                            // a1 works: its Agent screen
    CHECK(pod_model_unread_find(&M, "a1") && pod_model_unread_find(&M, "a3") && M.read_count == 0);
    act(POD_A_BACK, 0, 2);
    act(POD_A_OPEN_TAB, 0, 2);
    act(POD_A_OPEN_AGENT, 2, 2);                            // a3 is done: its recap is on screen
    CHECK(pod_model_unread_find(&M, "a1") && !pod_model_unread_find(&M, "a3") && M.read_count == 1);
    pod_nav_init(&N);
    pod_model_unread_append(&M, "a3", "Gamma", "t3", "z", 3);
    CHECK(pod_nav_follow(&N, &M, "a3", 3) && !pod_model_unread_find(&M, "a3") && M.read_count == 2);
}

static void nav_test_back_and_steps(void) {   // (the Pets attention chip is gone: Pets has no bar)
    fresh();
    // BACK with arg
    fresh();
    to_agent(0, 0);
    act(POD_A_BACK, 2, 0);
    CHECK(N.depth == 1 && top()->view == POD_V_TABS);
    to_agent(0, 0);
    act(POD_A_BACK, 1, 0);
    CHECK(N.depth == 1);                           // a room's back is Home
    act(POD_A_OPEN_TAB, 0, 0);
    CHECK(N.depth == 2);
    act(POD_A_BACK, 5, 0);                         // clamps at the root
    CHECK(N.depth == 1);

    // PREV/NEXT on a TAB frame do nothing: no TAB frame is drawn, so it never cycles tabs (and never reaches Recent)
    fresh();
    act(POD_A_OPEN_TAB, 0, 0);
    act(POD_A_NEXT, 0, 0);
    CHECK(top()->view == POD_V_TAB && top()->tab == 0);
    act(POD_A_NEXT, 0, 0);
    act(POD_A_PREV, 0, 0);
    CHECK(top()->view == POD_V_TAB && top()->tab == 0 && N.depth == 2);
    fresh();   // Recent does not step
    act(POD_A_OPEN_TAB, POD_TAB_RECENT, 0);
    act(POD_A_NEXT, 0, 0);
    CHECK(top()->tab == POD_TAB_RECENT);

    // FOLLOW (arg: index into model->agents): the Inbox rows without an unread entry
    fresh();
    act(POD_A_INBOX, 0, 0);
    pod_out_t o = act(POD_A_FOLLOW, pod_model_find(&M, "a4") - M.agents, 0);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a4") && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a4"));
    CHECK(act(POD_A_FOLLOW, 99, 0).fx == POD_FX_NONE);
}

static void test_origin_label(void) {
    fresh();
    CHECK(!strcmp(pod_nav_origin(&N, &M), "Back"));   // the root
    to_agent(0, 0);
    CHECK(!strcmp(pod_nav_origin(&N, &M), "Build"));
    act(POD_A_TABS, 0, 0);
    to_agent(1, 0);
    CHECK(!strcmp(pod_nav_origin(&N, &M), "Docs"));
    act(POD_A_TABS, 0, 0);
    act(POD_A_OPEN_TAB, POD_TAB_RECENT, 0);
    CHECK(!strcmp(pod_nav_origin(&N, &M), "Tabs"));   // the Recent list itself came from Tabs (its view shows "Back")
    act(POD_A_OPEN_AGENT, 0, 0);
    CHECK(top()->view != POD_V_TAB && !strcmp(pod_nav_origin(&N, &M), "Recent"));
    act(POD_A_TABS, 0, 0);
    act(POD_A_INBOX, 0, 0);
    CHECK(!strcmp(pod_nav_origin(&N, &M), "Tabs"));   // the Inbox view itself shows "Back"
    pod_model_unread_add(&M, "a3", "Gamma", "Shipped.", 5, 100);
    act(POD_A_OPEN_NOTIF, 0, 0);
    CHECK(top()->view == POD_V_RECAP || top()->view == POD_V_AGENT);
    CHECK(!strcmp(pod_nav_origin(&N, &M), "Inbox"));
}

// ---- Pets: the recap (a RECAP frame has its recap on screen: opening it reads the unread entry) -----------------------------
static void pets_fresh_with_unread(void) {
    fresh();
    pod_model_unread_add(&M, "a3", "Gamma", "It works.", 20, 21);
}

static void nav_test_pets_recap_open_reads(void) {
    pets_fresh_with_unread();
    to_agent(0, 2);   // a3 opens on its Recap, which is on screen at once: read
    CHECK(top()->view == POD_V_RECAP && M.unread_count == 0);
    // PREV / NEXT onto it
    pets_fresh_with_unread();
    to_agent(0, 0);
    CHECK(M.unread_count == 1);
    for (int i = 0; i < 3 && M.unread_count; i++) act(POD_A_NEXT, 0, 30 + i);
    CHECK(top()->view == POD_V_RECAP && !strcmp(top()->agent, "a3") && M.unread_count == 0);
    // follow / focus
    pets_fresh_with_unread();
    pod_nav_follow(&N, &M, "a3", 32);
    CHECK(top()->view == POD_V_RECAP && M.unread_count == 0);
    // Notices: a tap opens the agent on its recap
    pets_fresh_with_unread();
    act(POD_A_INBOX, 0, 40);
    pod_out_t o = act(POD_A_OPEN_NOTIF, 0, 41);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(top()->agent, "a3") && top()->view == POD_V_RECAP);
    CHECK(M.unread_count == 0 && N.depth == 3 && N.stack[1].view == POD_V_INBOX);
    // an Agent frame flipping to its Recap (the agent finished under it) reads it
    pets_fresh_with_unread();
    to_agent(0, 2);
    pod_model_unread_add(&M, "a3", "Gamma", "More.", 20, 25);
    N.stack[N.depth - 1].view = POD_V_AGENT;
    pod_nav_flip_recaps(&N, &M);
    CHECK(top()->view == POD_V_RECAP && M.unread_count == 0);
}

// The card screen covers the stack: a Recap under it is not on the glass, so its news stays unread until the card goes.
static void nav_test_recap_under_card_stays_unread(void) {
    pets_fresh_with_unread();
    to_agent(0, 2);                                   // a3's Recap on the glass: read
    N.card.up = true;
    pod_model_unread_add(&M, "a3", "Gamma", "More.", 20, 25);
    pod_nav_flip_recaps(&N, &M);
    CHECK(top()->view == POD_V_RECAP && M.unread_count == 1);
    act(POD_A_RECAP, 0, 26);                          // any action under the card
    CHECK(M.unread_count == 1);
    pod_nav_follow(&N, &M, "a1", 27);                 // a host focus moves the stack under the card
    pod_nav_follow(&N, &M, "a3", 28);
    CHECK(top()->view == POD_V_RECAP && !strcmp(top()->agent, "a3") && M.unread_count == 1);
    N.card.up = false;                                // the card goes: the next flip reads it
    pod_nav_flip_recaps(&N, &M);
    CHECK(M.unread_count == 0);
}

static void nav_test_pets_room_does_not_read(void) {
    fresh();
    pod_model_unread_add(&M, "a1", "Alpha", "Note.", 20, 21);   // an entry for an agent that opens on a room (no recap)
    to_agent(0, 0);
    CHECK(top()->view == POD_V_AGENT && M.unread_count == 1);
}

static void nav_test_recap_flips_to_agent_on_work(void) {
    pets_fresh_with_unread();
    to_agent(0, 2);
    pod_nav_flip_recaps(&N, &M);
    CHECK(top()->view == POD_V_RECAP);
    pod_model_turn(&M, "a3", "started", NULL, 0, 40);
    pod_nav_flip_recaps(&N, &M);
    CHECK(top()->view == POD_V_AGENT);
}

// Pets: a room opened from Notices is the agent's own tab, so sideways swipes stay among its tab-mates (not the whole Recent list).
static void nav_test_pets_notice_room_keeps_tab(void) {
    pets_fresh_with_unread();
    act(POD_A_INBOX, 0, 5);
    act(POD_A_OPEN_NOTIF, 0, 6);
    CHECK(!strcmp(top()->agent, "a3") && top()->tab == 0 && !strcmp(top()->tab_id, "s1"));
    for (int k = 0; k < 6; k++) {
        act(POD_A_NEXT, 0, 7 + k);
        CHECK(strcmp(top()->agent, "a4") != 0 && top()->tab == 0);   // a4 lives in the other tab
    }
    for (int k = 0; k < 6; k++) {
        act(POD_A_PREV, 0, 20 + k);
        CHECK(strcmp(top()->agent, "a4") != 0 && top()->tab == 0);
    }
}

// The side button (BACK) from a room goes Home, not to the TAB frame Pets never draws; from a room over Notices it goes back to Notices.
static void nav_test_pets_back_from_room(void) {
    fresh();
    act(POD_A_ENTER_TAB, 0, 0);
    CHECK(N.depth == 3);
    act(POD_A_BACK, 0, 1);
    CHECK(N.depth == 1 && top()->view == POD_V_TABS);
    act(POD_A_ENTER_TAB, 0, 2);
    act(POD_A_TALK, 0, 3);
    CHECK(top()->view == POD_V_TALK);
    CHECK(act(POD_A_BACK, 0, 4).fx == POD_FX_VOICE_ABORT && N.depth == 1);
    pets_fresh_with_unread();
    act(POD_A_INBOX, 0, 5);
    act(POD_A_OPEN_NOTIF, 0, 6);
    CHECK(N.depth == 3);
    act(POD_A_BACK, 0, 7);
    CHECK(N.depth == 2 && top()->view == POD_V_INBOX);
    act(POD_A_BACK, 0, 8);
    CHECK(N.depth == 1);
}

static void nav_test_enter_tab_pushes(void) {   // Pets Home: ENTER_TAB opens a tab on its first agent, TAB frame below
    fresh();
    pod_out_t o = act(POD_A_ENTER_TAB, 0, 0);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a1") && N.depth == 3);
    CHECK(N.stack[1].view == POD_V_TAB && N.stack[1].tab == 0 && !strcmp(N.stack[1].tab_id, "s1"));
    CHECK(top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1") && top()->tab == 0);
    act(POD_A_TABS, 0, 0);
    o = act(POD_A_ENTER_TAB, 1, 0);   // Docs: a4 asks
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a4") && N.depth == 3 && N.stack[1].tab == 1);
}
static void nav_test_enter_tab_empty_noop(void) {
    fresh();
    CHECK(act(POD_A_ENTER_TAB, 5, 0).fx == POD_FX_NONE && N.depth == 1);    // unknown tab
    CHECK(act(POD_A_ENTER_TAB, -1, 0).fx == POD_FX_NONE && N.depth == 1);
    static const char *none[] = {"zz"};                                      // a tab whose agents are not on the roster
    const char *const *ids[1] = {none};
    uint8_t cnt[1] = {1};
    cable_swarm_t it[1] = {{"s9", "Ghost", 1, 1}};
    pod_model_swarms(&M, it, ids, cnt, 1, "s9", NULL, 0);
    CHECK(act(POD_A_ENTER_TAB, 0, 0).fx == POD_FX_NONE && N.depth == 1);
}
static void nav_test_enter_tab_not_from_room(void) {
    fresh();
    to_agent(0, 0);
    CHECK(N.depth == 3);
    CHECK(act(POD_A_ENTER_TAB, 1, 0).fx == POD_FX_NONE && N.depth == 3 && !strcmp(top()->agent, "a1"));
    act(POD_A_BACK, 0, 0);
    CHECK(N.depth == 1);   // Pets: home
    act(POD_A_OPEN_TAB, 0, 0);
    CHECK(act(POD_A_ENTER_TAB, 1, 0).fx == POD_FX_NONE && N.depth == 2);
}


// ---- Pets Home's Notices card: the TABS frame's scroll is the tab index, -2 the Notices card (only while there are notices) ----
static void nav_test_home_notices_scroll(void) {
    fresh_still();   // a4 asks: one notice
    CHECK(pod_notice_count(&M) == 1 && pod_tabs_pages_of(&N, &M) == 3);   // two tabs and the Notices card
    act(POD_A_SCROLL, -2, 0);
    CHECK(top()->scroll == -2);
    act(POD_A_SCROLL, -2, 0);
    CHECK(top()->scroll == -2);   // the card is the first page
    act(POD_A_SCROLL, 3, 0);
    CHECK(top()->scroll == 1);
    // the notices go: Home never rests on a page that does not exist
    act(POD_A_SCROLL, -3, 0);
    CHECK(top()->scroll == -2);
    pod_model_question_close(&M, "a4");
    pod_model_turn(&M, "a4", "done", NULL, 0, 12);   // it went back to work: finish it, so no Working card
    CHECK(pod_notice_count(&M) == 0 && pod_tabs_pages_of(&N, &M) == 2);
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == 0);   // the Notices card went: tab 0
    act(POD_A_SCROLL, -2, 0);
    CHECK(top()->scroll == 0);   // and there is no card to scroll to
    // a notice arriving does not move the person: the tab they are on stays
    act(POD_A_SCROLL, 1, 0);
    CHECK(top()->scroll == 1);
    pod_model_unread_add(&M, "a3", "Gamma", "It works.", 20, 21);
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == 1 && pod_tabs_pages_of(&N, &M) == 3);
    // tabs going away clamp to the last
    act(POD_A_SCROLL, 5, 0);
    static const char *x[] = {"a1", "a2", "a3"};
    const char *const *ids[1] = {x};
    uint8_t cnt[1] = {3};
    cable_swarm_t it[1] = {{"s1", "Build", 3, 3}};
    pod_model_swarms(&M, it, ids, cnt, 1, "s1", NULL, 0);
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == 0);
    // no tabs, a notice: the Notices card alone
    pod_model_swarms(&M, NULL, NULL, NULL, 0, "", NULL, 0);
    act(POD_A_SCROLL, -2, 0);
    pod_nav_sync(&N, &M);
    CHECK(pod_tabs_pages_of(&N, &M) == 1 && top()->scroll == -2);
    // a Pets TAB frame (never drawn) keeps the ordinary clamp
    fresh_still();
    act(POD_A_OPEN_TAB, 0, 0);
    act(POD_A_SCROLL, -2, 0);
    CHECK(top()->scroll == 0);
}

// Leaving a room for Home lands on that room's tab card, never on the Notices card (or whichever page the person left Home on).
static void nav_test_home_lands_on_room_tab(void) {
    fresh_still();
    act(POD_A_SCROLL, -2, 0);   // Home on the Notices card
    to_agent(1, 0);             // a room of tab "Docs" (a4, asks) opened another way (a focus, a notice)
    CHECK(N.depth == 3 && N.stack[0].scroll == -2);
    act(POD_A_TABS, 0, 1);      // swipe up from the bottom zone
    CHECK(N.depth == 1 && top()->scroll == 1);
    act(POD_A_SCROLL, -3, 0);
    to_agent(0, 0);
    act(POD_A_BACK, 0, 2);      // the side button
    CHECK(N.depth == 1 && top()->scroll == 0);
    act(POD_A_SCROLL, -2, 0);
    to_agent(1, 0);
    act(POD_A_TALK, 0, 3);
    act(POD_A_BACK, 0, 4);      // abort the recording
    CHECK(N.depth == 1 && top()->scroll == 1);
    // from the Recent list there is no tab card: the first tab, not the Notices card
    act(POD_A_SCROLL, -3, 0);
    act(POD_A_INBOX, 0, 5);
    CHECK(top()->view == POD_V_INBOX);
    act(POD_A_FOLLOW, 0, 6);
    act(POD_A_TABS, 0, 7);
    CHECK(N.depth == 1 && top()->scroll >= 0);
}

// ---- Home's page list: Notices (-2) while there are notices, Working (-1) while an agent works, then the tabs ----
static const char *pages(void) {
    static char b[128];
    int16_t p[POD_HOME_PAGES_MAX];
    int n = pod_home_pages(&N, &M, p, POD_HOME_PAGES_MAX), k = 0;
    b[k++] = '{';
    for (int i = 0; i < n; i++) k += snprintf(b + k, sizeof b - k, "%s%d", i ? "," : "", p[i]);
    b[k++] = '}'; b[k] = 0;
    return b;
}
static bool has_page(int page) {
    int16_t p[POD_HOME_PAGES_MAX];
    const int n = pod_home_pages(&N, &M, p, POD_HOME_PAGES_MAX);
    for (int i = 0; i < n; i++) if (p[i] == page) return true;
    return false;
}
static void nav_test_home_pages(void) {
    fresh();   // a1 works, a4 asks
    CHECK(pod_home_working(&M) == 1 && !strcmp(pages(), "{-2,-1,0,1}") && pod_tabs_pages_of(&N, &M) == 4);
    pod_model_question_close(&M, "a4");   // a4 goes back to work
    CHECK(!strcmp(pages(), "{-1,0,1}"));
    pod_model_turn(&M, "a1", "done", NULL, 0, 30);
    pod_model_turn(&M, "a4", "done", NULL, 0, 31);
    CHECK(pod_home_working(&M) == 0 && !strcmp(pages(), "{0,1}"));
    pod_model_question(&M, "a4", "Proceed?");
    CHECK(!strcmp(pages(), "{-2,0,1}"));
    pod_model_swarms(&M, NULL, NULL, NULL, 0, "", NULL, 0);   // no tabs
    CHECK(!strcmp(pages(), "{-2}"));
    pod_model_turn(&M, "a1", "started", NULL, 0, 40);
    CHECK(!strcmp(pages(), "{-2,-1}"));
    pod_model_question_close(&M, "a4");
    pod_model_turn(&M, "a1", "done", NULL, 0, 50);
    pod_model_turn(&M, "a4", "done", NULL, 0, 51);
    CHECK(!strcmp(pages(), "{}") && pod_tabs_pages_of(&N, &M) == 0);
}
// Unlinked, Home has no page, so it shows the first screen (the wordmark and the hint), as the round dial's Home does
// while not connected, and no touch finds a card. The model keeps its tabs and Home its page: linked again, the same
// card is back at once.
static void nav_test_home_pages_unlinked(void) {
    fresh();   // {-2,-1,0,1}
    N.stack[0].scroll = 1;
    pod_model_link(&M, false);   // the drop also closes a4's question: a4 works again
    pod_nav_sync(&N, &M);
    CHECK(!strcmp(pages(), "{}") && pod_tabs_pages_of(&N, &M) == 0 && M.tab_count == 2 && top()->scroll == 1);
    pod_model_link(&M, true);
    pod_nav_sync(&N, &M);
    CHECK(!strcmp(pages(), "{-1,0,1}") && top()->scroll == 1);
}
static void nav_test_home_clamp(void) {
    fresh();   // {-2,-1,0,1}
    N.stack[0].scroll = -1;   // Working vanishes while shown: tab 0, the page to its right
    pod_model_turn(&M, "a1", "done", NULL, 0, 30);
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == 0);
    pod_model_turn(&M, "a1", "started", NULL, 0, 40);   // Notices vanishes while shown: Working, the page to its right
    N.stack[0].scroll = -2;
    pod_model_question_close(&M, "a4");
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == -1);
    pod_model_swarms(&M, NULL, NULL, NULL, 0, "", NULL, 0);   // nothing to the right: the nearest to the left
    pod_model_question(&M, "a4", "Proceed?");
    N.stack[0].scroll = 5;
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == -1);
    N.stack[0].scroll = -2;   // a present page is kept
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == -2);
}

// A room opened from the Working card sits at depth 2: the Inbox still opens at the full stack, and the room follows the app's tab like any other.
static void nav_test_working_card_room(void) {
    fresh();   // a1 works
    N.stack[0].scroll = POD_HOME_WORKING;
    CHECK(act(POD_A_FOLLOW, pod_model_find(&M, "a1") - M.agents, 0).fx == POD_FX_AGENT_OPEN && N.depth == 2);
    pod_model_unread_add(&M, "a3", "Gamma", "It works.", 20, 21);
    act(POD_A_INBOX, 0, 1);
    CHECK(N.depth == 3 && top()->view == POD_V_INBOX);
    act(POD_A_OPEN_NOTIF, 0, 2);   // TABS, AGENT, INBOX, room: full
    CHECK(N.depth == 4 && top()->view != POD_V_INBOX);
    act(POD_A_INBOX, 0, 3);
    CHECK(N.depth == 2 && top()->view == POD_V_INBOX && N.stack[0].scroll == POD_HOME_WORKING);
    act(POD_A_BACK, 0, 4);
    CHECK(N.depth == 1 && N.stack[0].scroll == POD_HOME_WORKING);
    fresh();
    N.stack[0].scroll = POD_HOME_WORKING;
    act(POD_A_FOLLOW, pod_model_find(&M, "a1") - M.agents, 0);
    M.selected = 1;   // the app moved to Docs, which does not hold a1: the room follows to Docs' first agent
    CHECK(pod_nav_follow_tab(&N, &M) && N.depth == 3 && !strcmp(top()->agent, "a4") && N.stack[0].scroll == 1);
}

// ---- Home's list knows the apps: with a window and another app Home's level picks the list, with no window it is the app cards ----
static const pod_app_t k_apps[3] = {{"harness", "Harness", 4, 1, 1}, {"codex", "ChatGPT", 2, 0, 1}, {"vscode", "VS Code", 3, 1, 0}};
// fresh() with the daemon's app list (count / waiting / working), Harness's ring shown, synced as the glue syncs after
// every feed.
static void fresh_apps(void) {
    fresh();
    pod_model_apps_switch(&M, true);
    pod_model_apps(&M, k_apps, 3, "harness");
    pod_nav_sync(&N, &M);
}
// The window closes: the swarms list no tab and agents.end names none.
static void no_window(void) {
    pod_model_swarms(&M, NULL, NULL, NULL, 0, "", NULL, 0);
    pod_model_view(&M, true, false);
}
// The window opens again on fresh()'s two tabs, `selected` chosen.
static void window_back(const char *selected) {
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 1};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 1, 1}};
    pod_model_swarms(&M, it, ids, cnt, 2, selected, NULL, 0);
    pod_model_view(&M, false, true);
}
// The app list in this order (NULL ends it): k_apps' rows by id, any other id at count 1. Harness's ring shown.
static void apps_of(const char *a, const char *b, const char *c) {
    const char *ids[3] = {a, b, c};
    pod_app_t r[3];
    int n = 0;
    memset(r, 0, sizeof r);
    for (; n < 3 && ids[n]; n++) {
        snprintf(r[n].id, sizeof r[n].id, "%s", ids[n]);
        r[n].count = 1;
        for (int k = 0; k < 3; k++) if (!strcmp(k_apps[k].id, ids[n])) r[n] = k_apps[k];
    }
    pod_model_apps(&M, r, n, "harness");
}
static const char *cards(void) {
    static char b[64];
    uint8_t c[POD_APPS_MAX];
    int n = pod_home_app_cards(&M, c, POD_APPS_MAX), k = 0;
    b[k++] = '{';
    for (int i = 0; i < n; i++) k += snprintf(b + k, sizeof b - k, "%s%d", i ? "," : "", c[i]);
    b[k++] = '}'; b[k] = 0;
    return b;
}
static void nav_test_home_switch(void) {
    fresh_apps();
    CHECK(pod_home_switch(&M));
    pod_model_apps_switch(&M, false);
    CHECK(!pod_home_switch(&M));
    pod_model_apps_switch(&M, true);
    no_window();
    CHECK(!pod_home_switch(&M));
    pod_model_view(&M, false, true);   // the window is back
    CHECK(pod_home_switch(&M));
    pod_app_t r[3];
    memcpy(r, k_apps, sizeof r);
    r[1].count = r[2].count = 0;   // only Harness has agents: no other app
    pod_model_apps(&M, r, 3, "harness");
    CHECK(!pod_home_switch(&M));
}
static void nav_test_home_app_cards(void) {
    fresh_apps();
    CHECK(!strcmp(cards(), "{1,2}") && pod_home_app_cards(&M, NULL, 0) == 2);   // the pill condition holds: the Harness card stands for Harness
    no_window();
    CHECK(!strcmp(cards(), "{0,1,2}"));
    pod_app_t r[3];
    memcpy(r, k_apps, sizeof r);
    r[2].count = 0;
    pod_model_apps(&M, r, 3, "harness");
    CHECK(!strcmp(cards(), "{0,1}"));
}
static void nav_test_home_pages_with_apps(void) {
    fresh_apps();   // a1 works, a4 asks: level 1
    CHECK(!strcmp(pages(), "{-2,-1,31,32,33}") && pod_home_apps(&N, &M) && pod_tabs_pages_of(&N, &M) == 5);
    CHECK(has_page(33) && !has_page(34) && !has_page(0));
    act(POD_A_HOME_TABS, 0, 0);
    CHECK(!strcmp(pages(), "{-2,-1,0,1}") && !pod_home_apps(&N, &M));
    no_window();
    pod_nav_sync(&N, &M);
    CHECK(!strcmp(pages(), "{-2,-1,32,33,34}") && N.home_tabs && pod_home_apps(&N, &M));   // the level kept
    pod_model_apps(&M, NULL, 0, "");
    CHECK(!strcmp(pages(), "{-2,-1}") && !pod_home_apps(&N, &M));
}
// ---- Home's two levels (#4813): level 1 the Harness card then the other apps, level 2 Harness's tabs with the pill ----
static void nav_test_home_levels(void) {
    fresh_apps();   // a fresh nav, synced: level 1 on the Harness card
    M.selected = 1;
    CHECK(!N.home_tabs && pod_home_apps(&N, &M) && top()->scroll == POD_HOME_HARNESS && !strcmp(pages(), "{-2,-1,31,32,33}"));
    pod_out_t o = act(POD_A_HOME_APPS, 0, 0);   // level 1 has no Apps cell
    CHECK(o.fx == POD_FX_NONE && !N.home_tabs && top()->scroll == POD_HOME_HARNESS);
    o = act(POD_A_HOME_TABS, 0, 0);   // the Harness card: level 2, on the window's selected tab
    CHECK(o.fx == POD_FX_NONE && N.home_tabs && top()->scroll == 1 && !N.home_app[0] && !strcmp(pages(), "{-2,-1,0,1}"));
    act(POD_A_HOME_TABS, 0, 0);   // the filled Tabs cell does nothing
    CHECK(N.home_tabs && top()->scroll == 1);
    o = act(POD_A_HOME_APPS, 0, 0);   // Apps: level 1, on the Harness card
    CHECK(o.fx == POD_FX_NONE && !N.home_tabs && top()->scroll == POD_HOME_HARNESS && !N.home_app[0]);
    M.selected = M.tab_count;   // no tab selected: the first
    act(POD_A_HOME_TABS, 0, 0);
    CHECK(N.home_tabs && top()->scroll == 0);
    act(POD_A_HOME_APPS, 0, 0);
    pod_model_apps_switch(&M, false);   // no pill condition: a stale Harness card's tap does nothing
    act(POD_A_HOME_TABS, 0, 0);
    CHECK(!N.home_tabs);
    pod_model_apps_switch(&M, true);
    to_agent(0, 0);   // only Home has them
    act(POD_A_HOME_TABS, 0, 0);
    CHECK(!N.home_tabs && N.depth == 3);
    fresh_apps();
    act(POD_A_SCROLL, 1, 0);   // a swipe on level 1 keeps level 1
    CHECK(!N.home_tabs && top()->scroll == POD_HOME_APP0 && !strcmp(N.home_app, "codex"));
    act(POD_A_SCROLL, -1, 0);   // the Harness card is no app card
    CHECK(top()->scroll == POD_HOME_HARNESS && !N.home_app[0]);
}
static void nav_test_home_app_kept_by_id(void) {
    fresh_apps();
    act(POD_A_SCROLL, 2, 0);
    CHECK(top()->scroll == 33 && !strcmp(N.home_app, "vscode"));
    apps_of("vscode", "harness", "codex");   // reordered: the person stays on VS Code
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == 32 && !strcmp(N.home_app, "vscode"));
    apps_of("harness", "vscode", NULL);   // ChatGPT goes
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == 32 && !strcmp(N.home_app, "vscode"));
    fresh_apps();
    act(POD_A_SCROLL, 2, 0);
    apps_of("harness", "codex", "cursor");   // VS Code goes, Cursor takes its place
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == 33 && !strcmp(N.home_app, "cursor"));
    act(POD_A_SCROLL, POD_HOME_WORKING - top()->scroll, 0);   // to the Working card, as the glue's swipe does: it is not an app
    CHECK(top()->scroll == -1 && !N.home_app[0]);
}
static void nav_test_home_level_kept(void) {
    fresh_apps();
    act(POD_A_HOME_TABS, 0, 0);   // level 2, tab 0 (s1)
    apps_of("harness", NULL, NULL);   // the other apps go: tabs, no pill, the level kept
    pod_nav_sync(&N, &M);
    CHECK(N.home_tabs && !pod_home_apps(&N, &M) && top()->scroll == 0);
    pod_model_apps(&M, k_apps, 3, "harness");   // they come back: still the tabs
    pod_nav_sync(&N, &M);
    CHECK(pod_home_switch(&M) && N.home_tabs && !pod_home_apps(&N, &M) && top()->scroll == 0);
    pod_model_apps_switch(&M, false);   // apps.switch off and on: the same
    pod_nav_sync(&N, &M);
    pod_model_apps_switch(&M, true);
    pod_nav_sync(&N, &M);
    CHECK(N.home_tabs && top()->scroll == 0);
    fresh_apps();   // level 1 when the pill goes: the tabs (no pill); when it comes back, level 1 on the Harness card
    apps_of("harness", NULL, NULL);
    pod_nav_sync(&N, &M);
    CHECK(!N.home_tabs && !pod_home_apps(&N, &M) && top()->scroll == 0);
    pod_model_apps(&M, k_apps, 3, "harness");
    pod_nav_sync(&N, &M);
    CHECK(!N.home_tabs && pod_home_apps(&N, &M) && top()->scroll == POD_HOME_HARNESS);
    // only Harness has agents and the person swipes across the tabs: the tabs stay when another app comes
    fresh();
    pod_model_apps_switch(&M, true);
    apps_of("harness", NULL, NULL);
    pod_nav_sync(&N, &M);
    act(POD_A_SCROLL, 1, 0);
    CHECK(N.home_tabs && top()->scroll == 1);
    pod_model_apps(&M, k_apps, 3, "harness");
    pod_nav_sync(&N, &M);
    CHECK(N.home_tabs && !pod_home_apps(&N, &M) && top()->scroll == 1);
    // only Harness, Home from a tab's room: the same
    fresh();
    pod_model_apps_switch(&M, true);
    apps_of("harness", NULL, NULL);
    pod_nav_sync(&N, &M);
    act(POD_A_ENTER_TAB, 1, 0);
    act(POD_A_BACK, 0, 0);
    CHECK(N.depth == 1 && N.home_tabs && top()->scroll == 1);
    pod_model_apps(&M, k_apps, 3, "harness");
    pod_nav_sync(&N, &M);
    CHECK(N.home_tabs && !pod_home_apps(&N, &M) && top()->scroll == 1);
    // with no window a swipe lists no tabs: the level is not set
    fresh_apps();
    no_window();
    pod_nav_sync(&N, &M);
    act(POD_A_SCROLL, 1, 0);
    CHECK(!N.home_tabs);
}
static void nav_test_home_level_sync(void) {
    fresh_apps();   // page 0 (a tab index) became the Harness card
    act(POD_A_SCROLL, POD_HOME_WORKING - top()->scroll, 0);   // level 1, on the Working card: no tab index, it stays
    pod_nav_sync(&N, &M);
    CHECK(!N.home_tabs && top()->scroll == POD_HOME_WORKING);
    act(POD_A_FOLLOW, (int)(pod_model_find(&M, "a1") - M.agents), 0);   // a pet's room from the Working card
    act(POD_A_BACK, 0, 0);   // Home stays on the Working card, on the level it was on
    CHECK(N.depth == 1 && !N.home_tabs && top()->scroll == POD_HOME_WORKING);
    act(POD_A_SCROLL, POD_HOME_HARNESS - top()->scroll, 0);   // a swipe right: the Harness card
    CHECK(top()->scroll == POD_HOME_HARNESS);
    act(POD_A_HOME_TABS, 0, 0);
    N.stack[0].scroll = POD_HOME_APP0 + 1;   // level 2 under an app page (the list turned under it)
    pod_nav_sync(&N, &M);
    CHECK(N.home_tabs && top()->scroll == 0);   // the selected tab (s1)
    N.stack[0].scroll = POD_HOME_HARNESS;
    pod_nav_sync(&N, &M);
    CHECK(top()->scroll == 0);
}
static void nav_test_home_window_returns(void) {   // Q1, answer A: the remembered level; Harness's pick means its tabs
    fresh_apps();
    no_window();
    pod_nav_sync(&N, &M);
    act(POD_A_SCROLL, 1, 0);   // no window: ChatGPT's row (33)
    CHECK(top()->scroll == 33 && !strcmp(N.home_app, "codex"));
    window_back("s1");
    pod_nav_sync(&N, &M);   // level 1, the same app's card
    CHECK(!N.home_tabs && pod_home_apps(&N, &M) && top()->scroll == POD_HOME_APP0 && !strcmp(N.home_app, "codex"));
    no_window();
    pod_nav_sync(&N, &M);
    act(POD_A_SCROLL, POD_HOME_APP0 - top()->scroll, 0);   // Harness's row
    CHECK(!strcmp(N.home_app, "harness"));
    window_back("s1");
    pod_nav_sync(&N, &M);   // its row becomes the Harness card
    CHECK(!N.home_tabs && top()->scroll == POD_HOME_HARNESS && !N.home_app[0]);
    no_window();
    pod_nav_sync(&N, &M);
    act(POD_A_SCROLL, POD_HOME_APP0 - top()->scroll, 0);
    CHECK(act(POD_A_PICK_APP, 0, 0).fx == POD_FX_APP_PICK && N.home_tabs);   // Harness picked: its tabs when the window opens
    window_back("s2");
    pod_nav_sync(&N, &M);
    CHECK(!pod_home_apps(&N, &M) && top()->scroll == 1);
}
static void nav_test_follow_tab_leaves_apps(void) {
    fresh_apps();
    M.selected = 1;
    CHECK(!pod_nav_follow_tab(&N, &M) && top()->scroll == POD_HOME_HARNESS);
}
static void nav_test_app_agents(void) {
    fresh_apps();
    pod_model_agent_app(&M, "a2", "codex", POD_CAPS_ALL);
    pod_model_agent_app(&M, "a3", "codex", POD_CAPS_ALL);
    pod_model_agent_app(&M, "a4", "vscode", POD_CAPS_ALL);
    pod_model_apps(&M, k_apps, 3, "codex");
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_app_agents(&M, "codex", l, POD_AGENTS_MAX) == 2 && !strcmp(l[0]->id, "a2") && !strcmp(l[1]->id, "a3"));
    CHECK(pod_app_agents(&M, "codex", l, 1) == 1 && !strcmp(l[0]->id, "a2"));
    CHECK(pod_app_agents(&M, "vscode", l, POD_AGENTS_MAX) == 0);   // not the ring shown: a stale host is not the app's
    pod_model_apps(&M, k_apps, 3, "harness");
    CHECK(pod_app_agents(&M, "codex", l, POD_AGENTS_MAX) == 0);
}
// The daemon's agents.* list for ChatGPT's ring, ids space-separated in its order (pod_ui_roster's calls).
static void codex_ring(const char *ids) {
    char buf[64], *save = NULL;
    snprintf(buf, sizeof buf, "%s", ids);
    pod_model_agents_begin(&M);
    for (char *id = strtok_r(buf, " ", &save); id; id = strtok_r(NULL, " ", &save)) {
        pod_model_agent(&M, id, id, "codex", "mac");
        pod_model_agent_app(&M, id, "codex", POD_CAPS_ALL);
    }
    pod_model_agents_end(&M);
    pod_model_apps(&M, k_apps, 3, "codex");
}
// The room's ids, space-separated.
static const char *codex_room(void) {
    static char s[128];
    const pod_agent_t *l[POD_AGENTS_MAX];
    const int n = pod_app_agents(&M, "codex", l, POD_AGENTS_MAX);
    s[0] = 0;
    for (int i = 0; i < n; i++) snprintf(s + strlen(s), sizeof s - strlen(s), "%s%s", i ? " " : "", l[i]->id);
    return s;
}
// A room lists its agents in the order of the ring the daemon last sent, not the order the Pro first learned them.
static void nav_test_app_agents_ring_order(void) {
    fresh_apps();
    codex_ring("x1 x2");
    CHECK(!strcmp(codex_room(), "x1 x2"));
    codex_ring("x2 x3 x1");   // a split's new agent follows its sibling
    CHECK(!strcmp(codex_room(), "x2 x3 x1"));
    const uint32_t rev = M.revision;
    codex_ring("x1 x2 x3");   // the same agents, reordered: the room redraws
    CHECK(!strcmp(codex_room(), "x1 x2 x3") && M.revision != rev);
}
// An agent the latest ring leaves out is not in the room, even while the player library still holds it.
static void nav_test_app_agents_left_ring(void) {
    fresh_apps();
    codex_ring("x1 x2");
    pod_model_library_begin(&M);
    pod_model_library_row(&M, "x2", "x2", "codex", "mac", "idle", 5, 100);
    pod_model_library_end(&M);
    const uint32_t rev = M.revision;
    codex_ring("x1");
    CHECK(pod_model_find(&M, "x2"));
    CHECK(!strcmp(codex_room(), "x1") && M.revision != rev);
}
// An asking agent keeps the place the ring gave it: the Pro never moves it first itself (the daemon places it).
static void nav_test_app_agents_asking_keeps_place(void) {
    fresh_apps();
    pod_model_library_begin(&M);   // the library learned x3 first
    pod_model_library_row(&M, "x3", "x3", "codex", "mac", "question", 5, 100);
    pod_model_library_end(&M);
    codex_ring("x1 x2 x3");
    pod_model_question(&M, "x3", "Proceed?");
    CHECK(pod_model_eff(&M, pod_model_find(&M, "x3")) == POD_ASKING);
    CHECK(!strcmp(codex_room(), "x1 x2 x3"));
}
static void nav_test_home_sixteen_apps(void) {
    fresh_apps();
    no_window();
    pod_app_t r[POD_APPS_MAX];
    memset(r, 0, sizeof r);
    for (int i = 0; i < POD_APPS_MAX; i++) { snprintf(r[i].id, sizeof r[i].id, "app%d", i); r[i].count = 1; }
    pod_model_apps(&M, r, POD_APPS_MAX, "");
    pod_nav_sync(&N, &M);
    CHECK(pod_tabs_pages_of(&N, &M) == 18 && !strcmp(pages(), "{-2,-1,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47}"));
    act(POD_A_SCROLL, 47 - top()->scroll, 0);
    CHECK(top()->scroll == 47 && !strcmp(N.home_app, "app15"));
    act(POD_A_SCROLL, 1, 0);
    CHECK(top()->scroll == 47);
}
static void nav_test_home_sixteen_apps_window(void) {
    fresh_apps();
    pod_app_t r[POD_APPS_MAX];
    memset(r, 0, sizeof r);
    for (int i = 0; i < POD_APPS_MAX; i++) { snprintf(r[i].id, sizeof r[i].id, "app%d", i); r[i].count = 1; }
    pod_model_apps(&M, r, POD_APPS_MAX, "");
    pod_nav_sync(&N, &M);
    CHECK(pod_tabs_pages_of(&N, &M) == 19 && !strcmp(pages(), "{-2,-1,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47}"));
    act(POD_A_SCROLL, 47 - top()->scroll, 0);
    CHECK(top()->scroll == 47 && !strcmp(N.home_app, "app15"));
}
// A tap on an app card asks the Mac for that app's ring (app.pick) and stays on Home: the room opens when the ring lands.
static void nav_test_pick_app(void) {
    fresh_apps();
    act(POD_A_SCROLL, 1, 0);
    pod_out_t o = act(POD_A_PICK_APP, 1, 0);
    CHECK(o.fx == POD_FX_APP_PICK && !strcmp(o.agent, "codex") && N.depth == 1 && top()->scroll == 32);
    CHECK(act(POD_A_PICK_APP, 7, 0).fx == POD_FX_NONE && act(POD_A_PICK_APP, -1, 0).fx == POD_FX_NONE);   // no such row
    pod_app_t r[3];
    memcpy(r, k_apps, sizeof r);
    r[1].count = 0;   // ChatGPT has no agents left: nothing to show
    pod_model_apps(&M, r, 3, "harness");
    CHECK(act(POD_A_PICK_APP, 1, 0).fx == POD_FX_NONE);
    pod_model_apps(&M, k_apps, 3, "harness");
    to_agent(0, 0);
    CHECK(act(POD_A_PICK_APP, 1, 0).fx == POD_FX_NONE && N.depth == 3);   // only Home has app cards
}

// ---- the app's ring: the agents of the app shown, a frame with tab POD_TAB_APP and tab_id the app id ----
// fresh_apps() with ChatGPT's ring shown: a5 and a6, two codex threads (a6 cannot hear the Pro: no v).
static void ring(void) {
    fresh_apps();
    pod_model_agent(&M, "a5", "Thread one", "codex", "mac");
    pod_model_agent(&M, "a6", "Thread two", "codex", "mac");
    pod_model_agent_app(&M, "a5", "codex", POD_CAPS_ALL);
    pod_model_agent_app(&M, "a6", "codex", POD_CAP_S | POD_CAP_F);
    pod_model_apps(&M, k_apps, 3, "codex");
    pod_nav_sync(&N, &M);
}
static int agent_ix(const char *id) { return (int)(pod_model_find(&M, id) - M.agents); }
static int unread_ix(const char *id) { int u = 0; while (strcmp(M.unread[u].agent, id)) u++; return u; }
static void nav_test_follow_into_app_ring(void) {
    ring();
    CHECK(pod_nav_follow(&N, &M, "a5", 0) && N.depth == 3);
    CHECK(N.stack[1].view == POD_V_TAB && N.stack[1].tab == POD_TAB_APP && !strcmp(N.stack[1].tab_id, "codex"));
    CHECK(!strcmp(top()->agent, "a5") && top()->tab == POD_TAB_APP);
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 2 && !strcmp(l[0]->id, "a5") && !strcmp(l[1]->id, "a6"));
}
static void nav_test_app_ring_wraps(void) {
    ring();
    pod_nav_follow(&N, &M, "a5", 0);
    pod_out_t o = act(POD_A_NEXT, 0, 0);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a6") && top()->tab == POD_TAB_APP);
    o = act(POD_A_NEXT, 0, 0);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a5"));
    o = act(POD_A_PREV, 0, 0);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a6") && N.depth == 3);
}
static void nav_test_stale_host_outside_ring(void) {
    ring();
    pod_model_apps(&M, k_apps, 3, "vscode");   // the daemon sends VS Code's ring: a5's codex host is stale
    CHECK(pod_nav_follow(&N, &M, "a5", 0) && top()->tab == POD_TAB_RECENT);
}
// An agent of an app not shown opens on Recent: a swipe steps only through its own app's agents there, never into
// another app's (an Orca agent's swipe once landed on a Harness desktop agent).
static void nav_test_recent_swipe_stays_in_app(void) {
    fresh_apps();   // Harness's ring shown; a1..a4 are its agents, in the tabs
    pod_model_agent(&M, "o1", "Orca one", "claude", "mac");
    pod_model_agent(&M, "o2", "Orca two", "claude", "mac");
    pod_model_agent_app(&M, "o1", "orca", POD_CAPS_ALL);
    pod_model_agent_app(&M, "o2", "orca", POD_CAPS_ALL);
    for (int i = 1; i <= 4; i++) {
        char id[4]; snprintf(id, sizeof id, "a%d", i);
        pod_model_agent_app(&M, id, "harness", POD_CAPS_ALL);
    }
    task("o1", 30);
    task("o2", 40);
    pod_nav_sync(&N, &M);
    CHECK(pod_nav_follow(&N, &M, "o1", 0) && top()->tab == POD_TAB_RECENT);
    const pod_agent_t *l[POD_AGENTS_MAX];
    const int n = pod_nav_list(&N, &M, l, POD_AGENTS_MAX);
    CHECK(n == 2);
    for (int i = 0; i < n; i++) CHECK(!strcmp(l[i]->host, "orca"));
    CHECK(!strcmp(act(POD_A_NEXT, 0, 0).agent, "o2") && top()->tab == POD_TAB_RECENT);
    CHECK(!strcmp(act(POD_A_NEXT, 0, 0).agent, "o1"));
    CHECK(!strcmp(act(POD_A_PREV, 0, 0).agent, "o2"));
    CHECK(!strcmp(act(POD_A_PREV, 0, 0).agent, "o1"));
}
static void nav_test_app_room_up_to_its_card(void) {
    ring();
    pod_nav_follow(&N, &M, "a5", 0);
    act(POD_A_TABS, 0, 0);
    CHECK(N.depth == 1 && !N.home_tabs && top()->scroll == 32 && !strcmp(N.home_app, "codex"));
    ring();
    no_window();
    pod_nav_sync(&N, &M);
    pod_nav_follow(&N, &M, "a5", 0);
    act(POD_A_TABS, 0, 0);   // no pill: Harness is card 0
    CHECK(N.depth == 1 && !N.home_tabs && top()->scroll == 33 && !strcmp(N.home_app, "codex"));
}
static void nav_test_app_ring_goes(void) {
    ring();
    pod_nav_follow(&N, &M, "a5", 0);   // from Home on tab 0
    pod_model_apps(&M, k_apps, 3, "harness");   // the daemon turns back to Harness's tabs
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 1 && !N.home_tabs && top()->scroll == 32 && !strcmp(N.home_app, "codex"));
    ring();
    pod_nav_follow(&N, &M, "a5", 0);
    pod_model_agents_begin(&M);   // the app's agents leave
    pod_model_agent(&M, "a1", "Alpha", "claude", "mac");
    pod_model_agent(&M, "a2", "Beta", "codex", "mac");
    pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
    pod_model_agent(&M, "a4", "Delta", "claude", "box");
    pod_model_agents_end(&M);
    pod_nav_sync(&N, &M);
    CHECK(!pod_model_find(&M, "a5") && N.depth == 1 && !N.home_tabs && top()->scroll == 32 && !strcmp(N.home_app, "codex"));
    ring();
    pod_nav_follow(&N, &M, "a5", 0);
    apps_of("harness", "vscode", NULL);   // ChatGPT is no longer listed: level 1 on the page pod_nav_follow left Home on
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 1 && !N.home_tabs && top()->scroll == POD_HOME_HARNESS);
}
// Up from a tab's room shows level 2 on that tab, whatever Home listed: the mirror of an app's room landing on level 1.
static void nav_test_tab_room_up_from_apps(void) {
    fresh_apps();
    act(POD_A_SCROLL, 2, 0);   // level 1, on VS Code
    pod_nav_follow(&N, &M, "a1", 0);   // the Mac focuses a1 in Build
    act(POD_A_TABS, 0, 0);
    CHECK(N.depth == 1 && N.home_tabs && top()->scroll == 0 && !N.home_app[0]);
    pod_nav_sync(&N, &M);
    CHECK(!pod_home_apps(&N, &M) && top()->scroll == 0);
    act(POD_A_HOME_APPS, 0, 0);   // level 1, on the Harness card
    pod_nav_follow(&N, &M, "a4", 0);   // Docs
    act(POD_A_BACK, 0, 0);
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 1 && !pod_home_apps(&N, &M) && top()->scroll == 1 && !N.home_app[0]);
}
// The window's selected tab moves the room while Home lists apps: Home stays on its card (follow_tab moves Home only
// while it lists tabs), and up from the room shows level 2 on that tab.
static void nav_test_follow_tab_room_from_apps(void) {
    fresh_apps();
    act(POD_A_SCROLL, 2, 0);   // level 1, on VS Code
    pod_nav_follow(&N, &M, "a1", 0);
    M.selected = 1;   // a1 is not in Docs: the room moves to a4
    CHECK(pod_nav_follow_tab(&N, &M) && !strcmp(top()->agent, "a4"));
    pod_nav_sync(&N, &M);
    CHECK(!N.home_tabs && N.stack[0].scroll == 33 && !strcmp(N.home_app, "vscode"));
    act(POD_A_TABS, 0, 0);
    CHECK(N.depth == 1 && N.home_tabs && top()->scroll == 1 && !N.home_app[0]);
    fresh_apps();
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4", "a1"};   // a1 in both tabs
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 2};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 2, 2}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);
    act(POD_A_SCROLL, 2, 0);
    pod_nav_follow(&N, &M, "a1", 0);
    M.selected = 1;   // the same agent, now in Docs
    CHECK(pod_nav_follow_tab(&N, &M) && !strcmp(top()->agent, "a1") && top()->tab == 1);
    pod_nav_sync(&N, &M);
    CHECK(!N.home_tabs && N.stack[0].scroll == 33 && !strcmp(N.home_app, "vscode"));
    act(POD_A_BACK, 0, 0);
    CHECK(N.depth == 1 && N.home_tabs && top()->scroll == 1 && !N.home_app[0]);
    // The room opened from the Inbox over Home on level 1: back through the Inbox lands where the person left Home.
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);
    act(POD_A_HOME_APPS, 0, 0);   // level 1, on the Harness card
    act(POD_A_SCROLL, 2, 0);
    pod_model_unread_append(&M, "a1", "Alpha", "", "more", 100);
    act(POD_A_INBOX, 0, 0);
    act(POD_A_OPEN_NOTIF, 0, 0);
    CHECK(N.depth == 3 && !strcmp(top()->agent, "a1") && top()->tab == 0);
    M.selected = 1;
    CHECK(pod_nav_follow_tab(&N, &M) && top()->tab == 1);
    pod_nav_sync(&N, &M);
    act(POD_A_BACK, 0, 0);
    CHECK(N.depth == 2 && top()->view == POD_V_INBOX);
    act(POD_A_BACK, 0, 0);
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 1 && !N.home_tabs && top()->scroll == 33 && !strcmp(N.home_app, "vscode"));
}
// The ring goes while the Inbox is open over an app's room: Home lands on the app's card, as with no Inbox.
static void nav_test_app_ring_goes_under_inbox(void) {
    ring();
    pod_nav_follow(&N, &M, "a5", 0);
    act(POD_A_INBOX, 0, 0);
    CHECK(N.depth == 4);
    pod_model_apps(&M, k_apps, 3, "harness");
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 1 && !N.home_tabs && top()->scroll == 32 && !strcmp(N.home_app, "codex"));
}
// ---- the open agent leaves an app's room (Orca swaps a chat's id when Claude Code starts in it): the room slides to the
// agent at the same place, clamped to its last, as the round dial does; only an empty room goes Home ----
// ChatGPT's ring `ids`, its room open on `id` (opened on the first agent, then stepped).
static void codex_room_on(const char *ids, const char *id) {
    fresh_apps();
    codex_ring(ids);
    pod_nav_sync(&N, &M);
    CHECK(pod_nav_open_app(&N, &M, "codex"));
    while (strcmp(top()->agent, id)) act(POD_A_NEXT, 0, 0);
}
static void nav_test_app_room_slides_to_same_place(void) {
    codex_room_on("x1 x2 x3", "x2");
    act(POD_A_SCROLL, 5, 0);
    codex_ring("x1 x3");
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);   // no agent.open: a rest on an Orca chat would activate its worktree
    CHECK(N.depth == 3 && N.stack[1].view == POD_V_TAB && N.stack[1].tab == POD_TAB_APP);
    CHECK(!strcmp(top()->agent, "x3") && top()->view == POD_V_AGENT && top()->tab == POD_TAB_APP && top()->scroll == 0);
}
static void nav_test_app_room_slides_clamped(void) {
    fresh_apps();
    codex_ring("x1 x2 x3");
    pod_nav_sync(&N, &M);
    CHECK(pod_nav_follow(&N, &M, "x3", 0) && top()->tab == POD_TAB_APP);   // the last, opened by the host's focus
    codex_ring("x1 x2");
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == 3 && !strcmp(top()->agent, "x2") && top()->view == POD_V_AGENT);
}
static void nav_test_app_room_id_swap(void) {
    codex_room_on("x1", "x1");
    codex_ring("y1");
    pod_model_recap(&M, "y1", "Ready.", false);   // the new id opens as any agent does: on its recap
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == 3 && !strcmp(top()->agent, "y1") && top()->view == POD_V_RECAP);
}
static void nav_test_app_room_empty_goes_home(void) {
    codex_room_on("x1", "x1");
    codex_ring("");
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == 1 && !N.home_tabs && top()->scroll == 32 && !strcmp(N.home_app, "codex"));
}
static void nav_test_app_room_talk_slides(void) {
    codex_room_on("x1 x2 x3", "x2");
    CHECK(act(POD_A_TALK, 0, 1).fx == POD_FX_VOICE_BEGIN);
    codex_ring("x1 x3");
    pod_out_t o = pod_nav_sync(&N, &M);
    CHECK(o.fx == POD_FX_VOICE_ABORT && !strcmp(o.agent, "x2") && !N.sending);
    CHECK(N.depth == 3 && !strcmp(top()->agent, "x3") && top()->view == POD_V_AGENT);
}
// The Inbox over the room: the frames above the room go with its agent, and the room is on the agent at its place. A room
// opened from a Notices row keeps its place too.
static void nav_test_app_room_slides_under_inbox(void) {
    codex_room_on("x1 x2 x3", "x2");
    act(POD_A_INBOX, 0, 0);
    CHECK(N.depth == 4 && top()->view == POD_V_INBOX);
    codex_ring("x1 x3");
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == 3 && !strcmp(top()->agent, "x3") && top()->view == POD_V_AGENT && top()->tab == POD_TAB_APP);
    codex_ring("x1 x2 x3");
    pod_nav_sync(&N, &M);
    pod_model_unread_append(&M, "x3", "x3", "", "done", 100);
    act(POD_A_INBOX, 0, 0);
    act(POD_A_OPEN_NOTIF, 0, 0);   // the stack is full: x3's room sits over the Inbox, over Home
    CHECK(N.depth == 3 && N.stack[1].view == POD_V_INBOX && !strcmp(top()->agent, "x3") && top()->tab == POD_TAB_APP);
    codex_ring("x1 x2");
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == 3 && N.stack[1].view == POD_V_INBOX && !strcmp(top()->agent, "x2") && top()->tab == POD_TAB_APP);
}
// A swarm tab's room keeps today's rule: its agent gone, the room closes, even with others left in the tab.
static void nav_test_tab_room_agent_gone_closes(void) {
    fresh();
    to_agent(0, 1);                               // a2 in Build
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "a1", "Alpha", "claude", "mac");
    pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
    pod_model_agent(&M, "a4", "Delta", "claude", "box");
    pod_model_agents_end(&M);
    static const char *x[] = {"a1", "a3"}, *y[] = {"a4"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {2, 1};
    cable_swarm_t it[2] = {{"s1", "Build", 2, 2}, {"s2", "Docs", 1, 1}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == 1 && top()->view == POD_V_TABS && top()->scroll == 0);
}
static void nav_test_app_room_survives_window_change(void) {
    ring();
    pod_nav_follow(&N, &M, "a5", 0);
    no_window();   // the pill goes: the room stays
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 3 && !strcmp(top()->agent, "a5"));
    window_back("s1");
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 3 && !strcmp(top()->agent, "a5"));
    act(POD_A_TABS, 0, 0);
    CHECK(N.depth == 1 && !N.home_tabs && top()->scroll == 32 && !strcmp(N.home_app, "codex"));
}
static void nav_test_one_list_choice(void) {
    ring();
    pod_model_unread_add(&M, "a5", "Thread one", "Done.", 0, 30);
    act(POD_A_INBOX, 0, 0);
    act(POD_A_OPEN_NOTIF, unread_ix("a5"), 0);
    CHECK(!strcmp(top()->agent, "a5") && top()->tab == POD_TAB_APP && !strcmp(top()->tab_id, "codex"));
    ring();
    pod_model_turn(&M, "a5", "started", NULL, 0, 40);
    N.stack[0].scroll = POD_HOME_WORKING;
    pod_out_t o = act(POD_A_FOLLOW, agent_ix("a5"), 0);   // a pet on the Working card
    CHECK(o.fx == POD_FX_AGENT_OPEN && N.depth == 2 && top()->tab == POD_TAB_APP);
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 2 && !strcmp(top()->agent, "a5"));
    fresh();
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4", "a1"};   // a1 in both tabs, Docs selected
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 2};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 2, 2}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s2", NULL, 0);
    pod_model_unread_add(&M, "a1", "Alpha", "Done.", 0, 30);
    act(POD_A_INBOX, 0, 0);
    act(POD_A_OPEN_NOTIF, unread_ix("a1"), 0);
    CHECK(!strcmp(top()->agent, "a1") && top()->tab == 1 && !strcmp(top()->tab_id, "s2"));
}
// ---- an agent belongs to the tab whose swarms frame names it by id, placed in the roster or not (#4860) ----
// Build a1 a2 a3 (selected), Docs a4 a5; a5 reaches the roster from the library after the frame, so Docs names it but
// has not placed it (no rebuild yet). Every tab's ids and no tiles: also the frame a trimmed swarms frame sends.
static void back_tab_unplaced(void) {
    fresh();
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4", "a5"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 2};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 2, 2}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);
    pod_model_library_row(&M, "a5", "Echo", "claude", "mac", "finished", 5, 30);
    pod_nav_sync(&N, &M);
}
static bool in_build(const char *id) { return !strcmp(id, "a1") || !strcmp(id, "a2") || !strcmp(id, "a3"); }
static void open_notice(const char *id) {
    pod_model_unread_add(&M, id, "", "Done.", 0, 30);
    act(POD_A_INBOX, 0, 0);
    act(POD_A_OPEN_NOTIF, unread_ix(id), 0);
}
static void nav_test_back_tab_named_not_placed(void) {
    back_tab_unplaced();
    CHECK(pod_model_find(&M, "a5") && M.tabs[1].agent[1] < 0);
    open_notice("a5");
    CHECK(!strcmp(top()->agent, "a5") && top()->tab == 1 && !strcmp(top()->tab_id, "s2"));
    const uint8_t depth = N.depth;
    pod_nav_sync(&N, &M);
    CHECK(N.depth == depth && !strcmp(top()->agent, "a5"));
    for (int i = 0; i < 6; i++) {
        act(POD_A_NEXT, 0, 0);
        CHECK(top()->tab == 1 && !in_build(top()->agent));
    }
    for (int i = 0; i < 6; i++) {
        act(POD_A_PREV, 0, 0);
        CHECK(top()->tab == 1 && !in_build(top()->agent));
    }
    back_tab_unplaced();
    pod_model_turn(&M, "a5", "started", NULL, 0, 40);
    N.stack[0].scroll = POD_HOME_WORKING;
    CHECK(act(POD_A_FOLLOW, agent_ix("a5"), 0).fx == POD_FX_AGENT_OPEN);   // a pet on the Working card
    CHECK(!strcmp(top()->agent, "a5") && !strcmp(top()->tab_id, "s2"));
    back_tab_unplaced();
    CHECK(pod_nav_follow(&N, &M, "a5", 0) && !strcmp(top()->agent, "a5") && !strcmp(top()->tab_id, "s2"));   // a focus
}
// The room holds its unplaced agent until a frame places it (shown once) or moves it to another tab (the room closes).
static void nav_test_held_agent_placed_or_moved(void) {
    back_tab_unplaced();
    open_notice("a5");
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4", "a5"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 2};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 2, 2}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);   // a5 on the roster now: placed
    CHECK(M.tabs[1].agent[1] >= 0);
    pod_nav_sync(&N, &M);
    CHECK(!strcmp(top()->agent, "a5") && top()->tab == 1);
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 2 && !strcmp(l[0]->id, "a4") && !strcmp(l[1]->id, "a5"));
    static const char *x2[] = {"a1", "a2", "a3", "a5"}, *y2[] = {"a4"};
    const char *const *ids2[2] = {x2, y2};
    uint8_t cnt2[2] = {4, 1};
    cable_swarm_t it2[2] = {{"s1", "Build", 4, 4}, {"s2", "Docs", 1, 1}};
    pod_model_swarms(&M, it2, ids2, cnt2, 2, "s1", NULL, 0);   // a5 moved to Build: Docs' room closes onto the Notices below it
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 2 && top()->view == POD_V_INBOX);
}
// The selected tab's member with no tile is named by id: its room is that tab, and the selected tab that names an
// agent by id keeps the room on it when the window moves there.
static void nav_test_selected_tab_member_with_no_tile(void) {
    fresh();
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 1};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 1, 1}};
    cable_tile_t two[2] = {{0, 0, 500, 1000, "a1"}, {500, 0, 1000, 1000, "a2"}};   // a3 has no tile
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", two, 2);
    pod_nav_sync(&N, &M);
    open_notice("a3");
    CHECK(!strcmp(top()->agent, "a3") && top()->tab == 0 && !strcmp(top()->tab_id, "s1"));
    for (int i = 0; i < 4; i++) {
        act(POD_A_NEXT, 0, 0);
        CHECK(top()->tab == 0 && strcmp(top()->agent, "a4"));
    }
    static const char *x2[] = {"a1", "a2", "a3", "a4"};   // a4 named by Build by id only (no tile), placed in Docs
    const char *const *ids2[2] = {x2, y};
    uint8_t cnt2[2] = {4, 1};
    cable_tile_t three[3] = {{0, 0, 300, 1000, "a1"}, {300, 0, 600, 1000, "a2"}, {600, 0, 1000, 1000, "a3"}};
    pod_model_swarms(&M, it, ids2, cnt2, 2, "s1", three, 3);
    pod_nav_init(&N);
    CHECK(pod_nav_follow(&N, &M, "a4", 0) && top()->tab == 0 && !strcmp(top()->tab_id, "s1"));
    cable_tile_t docs[1] = {{0, 0, 1000, 1000, "a4"}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s2", docs, 1);   // the window on Docs, as the glue: follow the tab, then sync
    CHECK(pod_nav_follow_tab(&N, &M) && !strcmp(top()->agent, "a4") && !strcmp(top()->tab_id, "s2"));
    pod_nav_sync(&N, &M);
    CHECK(!strcmp(top()->agent, "a4") && !strcmp(top()->tab_id, "s2"));
    pod_model_swarms(&M, it, ids2, cnt2, 2, "s1", three, 3);   // back on Build, which names a4
    CHECK(pod_nav_follow_tab(&N, &M) && !strcmp(top()->agent, "a4") && !strcmp(top()->tab_id, "s1"));
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 3 && !strcmp(top()->agent, "a4") && !strcmp(top()->tab_id, "s1"));
}
// A back tab's agent opened while an app's ring is shown: its tab's room (tabs come first), not the ring or Recent.
static void nav_test_back_tab_agent_over_app_ring(void) {
    ring();
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4", "a7"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 2};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 2, 2}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);
    pod_model_library_row(&M, "a7", "Foxtrot", "claude", "mac", "finished", 5, 30);
    pod_nav_sync(&N, &M);
    open_notice("a7");
    CHECK(!strcmp(top()->agent, "a7") && top()->tab == 1 && !strcmp(top()->tab_id, "s2"));
}
// ---- the daemon left some tab's ids out (a swarms frame past the ids' bound): the front tab's room (decision 8) ----
// Build a1 a2 a3 selected (its ids, or its tiles and no ids, as `tiles` says), Docs `agents` 2 with no ids, a5 from the
// library: no tab names a5, and Docs may be where it lives.
static void ids_left_out(const cable_tile_t *tiles, int tile_count) {
    fresh();
    static const char *x[] = {"a1", "a2", "a3"};
    const char *const *ids[2] = {tiles ? NULL : x, NULL};
    uint8_t cnt[2] = {tiles ? 0 : 3, 0};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 2, 2}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", tiles, tile_count);
    pod_model_library_row(&M, "a5", "Echo", "claude", "mac", "finished", 5, 30);
    pod_nav_sync(&N, &M);
}
static void opens_in_build(void) {
    open_notice("a5");
    CHECK(!strcmp(top()->agent, "a5") && top()->tab == 0 && !strcmp(top()->tab_id, "s1"));
    const uint8_t depth = N.depth;
    pod_nav_sync(&N, &M);
    CHECK(N.depth == depth && !strcmp(top()->agent, "a5") && !strcmp(top()->tab_id, "s1"));
    for (int i = 0; i < 5; i++) {
        act(POD_A_NEXT, 0, 0);
        CHECK(top()->tab == 0 && !strcmp(top()->tab_id, "s1") && strcmp(top()->agent, "a4"));
    }
}
static void nav_test_front_tab_when_ids_left_out(void) {
    ids_left_out(NULL, 0);
    CHECK(M.tab_count == 2 && M.tabs[0].members_known && !M.tabs[1].members_known);
    opens_in_build();
    // Today's rules kept. Every tab's ids known: a9, no tab's, opens on Recent.
    fresh();
    pod_model_library_row(&M, "a9", "India", "claude", "mac", "finished", 5, 30);
    pod_nav_sync(&N, &M);
    open_notice("a9");
    CHECK(!strcmp(top()->agent, "a9") && top()->tab == POD_TAB_RECENT);
    // An agent of another app: Recent, as today.
    ids_left_out(NULL, 0);
    pod_model_agent_app(&M, "a5", "orca", POD_CAPS_ALL);
    open_notice("a5");
    CHECK(!strcmp(top()->agent, "a5") && top()->tab == POD_TAB_RECENT);
    // The window's tab hidden (selected == tab_count): Recent.
    fresh();
    static const char *x[] = {"a1", "a2", "a3"};
    const char *const *ids[3] = {x, NULL, NULL};
    uint8_t cnt[3] = {3, 0, 0};
    cable_swarm_t it[3] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 2, 2}, {"s3", "Shell", 0, 1}};
    pod_model_swarms(&M, it, ids, cnt, 3, "s3", NULL, 0);
    pod_model_library_row(&M, "a5", "Echo", "claude", "mac", "finished", 5, 30);
    pod_nav_sync(&N, &M);
    CHECK(M.tab_count == 2 && M.selected == M.tab_count);
    open_notice("a5");
    CHECK(!strcmp(top()->agent, "a5") && top()->tab == POD_TAB_RECENT);
    // Task 6's last frame that fits (`member ids dropped`): no tab has ids, the selected tab keeps its tiles.
    static const cable_tile_t three[3] = {{0, 0, 300, 1000, "a1"}, {300, 0, 600, 1000, "a2"}, {600, 0, 1000, 1000, "a3"}};
    ids_left_out(three, 3);
    CHECK(M.tabs[0].has_rects && !M.tabs[1].members_known);
    opens_in_build();
}
// The window moves to Docs while the room holds a5, which the trimmed frame still leaves out of every tab: the front
// tab is its room (decision 4), so it stays open in Docs' room, as Recent kept it before; swipes go through Docs. With
// the person busy (Talk: the glue does not follow the tab), the room it opened in keeps it and the talk goes on.
static void window_on_docs(void) {
    static const char *y[] = {"a4"};
    const char *const *ids[2] = {NULL, y};
    uint8_t cnt[2] = {0, 1};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 2, 2}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s2", NULL, 0);   // Docs' ids alone: Build is left out now
}
static void nav_test_unplaced_agent_when_the_window_moves(void) {
    ids_left_out(NULL, 0);
    open_notice("a5");
    CHECK(!strcmp(top()->agent, "a5") && !strcmp(top()->tab_id, "s1"));
    window_on_docs();
    CHECK(M.selected == 1 && !M.tabs[0].members_known);
    CHECK(pod_nav_follow_tab(&N, &M) && !strcmp(top()->agent, "a5") && !strcmp(top()->tab_id, "s2"));
    pod_nav_sync(&N, &M);
    CHECK(N.depth == 3 && !strcmp(top()->agent, "a5") && !strcmp(top()->tab_id, "s2"));
    act(POD_A_NEXT, 0, 0);
    CHECK(!strcmp(top()->agent, "a4") && !strcmp(top()->tab_id, "s2"));
    // Busy: no follow, the sync alone.
    ids_left_out(NULL, 0);
    open_notice("a5");
    CHECK(act(POD_A_TALK, 0, 100).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK);
    const uint8_t depth = N.depth;
    window_on_docs();
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == depth && top()->view == POD_V_TALK && !strcmp(top()->agent, "a5") && !strcmp(top()->tab_id, "s1"));
}
// The window moves to a tab the Pro hides (no agent: selected == tab_count) while the room holds a5, still left out of
// every tab: follow_tab leaves the screen alone, so the room it opened in keeps it, and a talk goes on.
static void window_on_shell(void) {
    static const char *x[] = {"a1", "a2", "a3"};
    const char *const *ids[3] = {x, NULL, NULL};
    uint8_t cnt[3] = {3, 0, 0};
    cable_swarm_t it[3] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 2, 2}, {"s3", "Shell", 0, 1}};
    pod_model_swarms(&M, it, ids, cnt, 3, "s3", NULL, 0);
}
static void nav_test_unplaced_agent_when_the_window_moves_to_a_hidden_tab(void) {
    ids_left_out(NULL, 0);
    open_notice("a5");
    CHECK(!strcmp(top()->agent, "a5") && !strcmp(top()->tab_id, "s1"));
    const uint8_t depth = N.depth;
    window_on_shell();
    CHECK(M.tab_count == 2 && M.selected == M.tab_count && !M.tabs[1].members_known);
    CHECK(!pod_nav_follow_tab(&N, &M));
    pod_nav_sync(&N, &M);
    CHECK(N.depth == depth && !strcmp(top()->agent, "a5") && !strcmp(top()->tab_id, "s1"));
    // Busy: the sync alone.
    ids_left_out(NULL, 0);
    open_notice("a5");
    CHECK(act(POD_A_TALK, 0, 100).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK);
    const uint8_t talking = N.depth;
    window_on_shell();
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE);
    CHECK(N.depth == talking && top()->view == POD_V_TALK && !strcmp(top()->agent, "a5") && !strcmp(top()->tab_id, "s1"));
}
// A pick of the app already shown opens its first agent's room at once; the pick still goes to the Mac.
static void nav_test_pick_shown_app_opens(void) {
    ring();
    pod_out_t o = act(POD_A_PICK_APP, 1, 0);
    CHECK(o.fx == POD_FX_APP_PICK && !strcmp(o.agent, "codex") && N.depth == 3 && !strcmp(top()->agent, "a5"));
    CHECK(N.stack[1].tab == POD_TAB_APP && N.stack[0].scroll == 32 && !N.home_tabs);
    CHECK(!pod_nav_open_app(&N, &M, "vscode") && N.depth == 3 && !strcmp(top()->agent, "a5"));   // not the app shown
    act(POD_A_TABS, 0, 0);
    pod_model_apps(&M, k_apps, 3, "vscode");   // shown, but none of its agents on the roster
    CHECK(!pod_nav_open_app(&N, &M, "vscode") && N.depth == 1);
    no_window();
    pod_model_agent_app(&M, "a1", "harness", POD_CAPS_ALL);
    pod_model_apps(&M, k_apps, 3, "harness");
    pod_nav_sync(&N, &M);
    o = act(POD_A_PICK_APP, 0, 0);   // Harness's agents are the tabs: they come back with the window, no room opens
    CHECK(o.fx == POD_FX_APP_PICK && !strcmp(o.agent, "harness") && N.depth == 1);
    ring();
    pod_nav_follow(&N, &M, "a6", 0);
    act(POD_A_TALK, 0, 0);
    CHECK(top()->view == POD_V_TALK && !pod_nav_open_app(&N, &M, "codex"));
    CHECK(N.depth == 3 && top()->view == POD_V_TALK && !strcmp(top()->agent, "a6"));
}

// ---- the Needs you card screen: its state sits beside the stack (N.card) and its actions are hits the glue handles ----
static void card_up(void) {
    memset(&N.card, 0, sizeof N.card);
    N.card.up = true;
    N.card.replying = true;
    N.card.reply_ms = 77;
    snprintf(N.card.reply_row, sizeof N.card.reply_row, "r1");
    snprintf(N.card.reply_agent, sizeof N.card.reply_agent, "a2");
    snprintf(N.card.reply_name, sizeof N.card.reply_name, "Beta");
    snprintf(N.card.reply_engine, sizeof N.card.reply_engine, "codex");
    snprintf(N.card.clarify_request, sizeof N.card.clarify_request, "c-0000000100000002");
    snprintf(N.card.clarify_agent, sizeof N.card.clarify_agent, "a4");
    N.card.clarify_ms = 88;
    N.card.clarify_shut = true;
}

static void nav_test_need_actions_are_hits(void) {
    static const pod_action_t hits[] = {POD_A_NEED, POD_A_NEED_ASIDE, POD_A_NEED_IGNORE, POD_A_NEED_REPLY,
                                        POD_A_NEED_CLARIFY, POD_A_NEED_OPEN, POD_A_NEED_BAND};
    static pod_model_t m0;
    static pod_nav_t n0;
    for (size_t i = 0; i < sizeof hits / sizeof hits[0]; i++) {
        fresh();
        to_agent(1, 0);                               // a4, asking: its Agent screen
        card_up();
        memcpy(&n0, &N, sizeof N);                    // byte copies, so memcmp sees padding as it was
        memcpy(&m0, &M, sizeof M);
        CHECK(act(hits[i], 0, 100).fx == POD_FX_NONE);
        CHECK(!memcmp(&N, &n0, sizeof N) && !memcmp(&M, &m0, sizeof M));
    }
    CHECK(POD_FX_CLARIFY != POD_FX_NONE);
}

static void nav_test_out_row_empty(void) {
    fresh();
    to_agent(0, 1);                                   // a2
    pod_out_t o = act(POD_A_NEXT, 0, 0);
    CHECK(o.fx == POD_FX_AGENT_OPEN && o.row[0] == 0);
    o = act(POD_A_TALK, 0, 1);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && o.row[0] == 0);
    o = act(POD_A_TALK, 0, 2);
    CHECK(o.fx == POD_FX_VOICE_END && o.row[0] == 0);
    pod_nav_unsend(&N);
    act(POD_A_TALK, 0, 3);
    o = act(POD_A_BACK, 0, 4);
    CHECK(o.fx == POD_FX_VOICE_ABORT && o.row[0] == 0);
    ring();
    o = act(POD_A_PICK_APP, 1, 0);
    CHECK(o.fx == POD_FX_APP_PICK && o.row[0] == 0);
}

static void nav_test_card_survives_follow(void) {
    fresh();
    card_up();
    pod_card_t c0 = N.card;
    CHECK(pod_nav_follow(&N, &M, "a4", 0) && !strcmp(top()->agent, "a4"));
    CHECK(!memcmp(&N.card, &c0, sizeof c0));
    fresh();
    to_agent(0, 0);                                   // a1 in Build; the window turns to Docs, which lacks it
    card_up();
    c0 = N.card;
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 1};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 1, 1}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s2", NULL, 0);
    CHECK(pod_nav_follow_tab(&N, &M) && !strcmp(top()->agent, "a4"));
    CHECK(!memcmp(&N.card, &c0, sizeof c0));
    ring();
    card_up();
    c0 = N.card;
    CHECK(pod_nav_open_app(&N, &M, "codex") && !strcmp(top()->agent, "a5"));
    CHECK(!memcmp(&N.card, &c0, sizeof c0));
    pod_nav_init(&N);
    CHECK(!N.card.up && !N.card.reply_row[0] && !N.card.clarify_ms);
}

// ---- the Needs mode (the Inbox mode): the stack is rooted at the calm screen and Talk's lists push on it; a row's Talk pushes
// Pets' own TALK frame over its list (#5127) ----
static uint32_t s_draws;
static uint32_t draw_next(void) { return s_draws++; }   // the calm pick's seam: 0, 1, 2, ... is StandBy, Orbit, StandBy with the wall clock
static void talked_row(pod_talked_t *r, const char *id, const char *name, const char *engine, pod_talked_state_t st) {
    memset(r, 0, sizeof *r);
    snprintf(r->id, sizeof r->id, "%s", id);
    snprintf(r->name, sizeof r->name, "%s", name);
    snprintf(r->engine, sizeof r->engine, "%s", engine);
    r->state = st;
}
// ring()'s model (Build: a1 a2 a3, Docs: a4, ChatGPT's ring a5 a6 shown; apps Harness, ChatGPT, VS Code) in the Needs mode with the
// wall clock set, and Recents: far (an agent the ring does not hold), then a2. The nav on the calm screen, its scene the first draw.
static void needs_fresh(void) {
    ring();
    pod_model_mode(&M, POD_MODE_NEEDS);
    pod_model_wall(&M, 1796812920u, 0, true, 0);
    pod_talked_t r[2];
    talked_row(&r[0], "far", "Faraway", "codex", POD_TALKED_WORKING);
    talked_row(&r[1], "a2", "Beta", "codex", POD_TALKED_IDLE);
    pod_model_talked(&M, r, 2);
    s_draws = 0;
    pod_model_random(draw_next);
    pod_nav_init_needs(&N, &M);
}

static void nav_test_needs_init_is_calm(void) {
    fresh();
    to_agent(0, 0);                   // a Pets stack, a card and a voice: the mode's first screen forgets them
    act(POD_A_TALK, 0, 0);
    N.card.up = true;
    pod_model_wall(&M, 1796812920u, 0, true, 0);
    s_draws = 0;
    pod_model_random(draw_next);
    pod_nav_init_needs(&N, &M);
    CHECK(N.depth == 1 && top()->view == POD_V_CALM && N.calm == POD_CALM_STANDBY && s_draws == 1);
    CHECK(!N.card.up && !N.sending);
    pod_model_reset(&M);              // no wall clock: StandBy is never drawn (D8), Orbit with no draw
    pod_nav_init_needs(&N, &M);
    CHECK(N.depth == 1 && top()->view == POD_V_CALM && N.calm == POD_CALM_ORBIT && s_draws == 1);
    pod_model_random(NULL);
}

static void nav_test_needs_talk_from_root(void) {
    needs_fresh();
    pod_out_t o = act(POD_A_NEEDS_TALK, 0, 0);
    CHECK(o.fx == POD_FX_NONE && N.depth == 2 && N.stack[0].view == POD_V_CALM && top()->view == POD_V_TALK_LIST && top()->scroll == 0);
    act(POD_A_SCROLL, 3, 0);
    CHECK(top()->scroll == 3);
    act(POD_A_TABS_LIST, 0, 0);
    act(POD_A_TAB_AGENTS, 0, 0);
    CHECK(N.depth == 4);
    o = act(POD_A_NEEDS_TALK, 0, 0);   // from deeper in Talk: the root, then Talk's list at its top
    CHECK(o.fx == POD_FX_NONE && N.depth == 2 && top()->view == POD_V_TALK_LIST && top()->scroll == 0);
    fresh();                          // Pets has no Talk list
    CHECK(act(POD_A_NEEDS_TALK, 0, 0).fx == POD_FX_NONE && N.depth == 1 && top()->view == POD_V_TABS);
    pod_model_random(NULL);
}

// Home is the root with its scene drawn again (D3: a fresh pick each time the empty screen begins), from Talk or on the root.
static void nav_test_needs_home_picks_again(void) {
    needs_fresh();
    act(POD_A_NEEDS_TALK, 0, 0);
    act(POD_A_TALK_APP, 1, 0);
    pod_out_t o = act(POD_A_NEEDS_HOME, 0, 0);
    CHECK(o.fx == POD_FX_NONE && N.depth == 1 && top()->view == POD_V_CALM && N.calm == POD_CALM_ORBIT);
    act(POD_A_NEEDS_HOME, 0, 0);
    CHECK(N.depth == 1 && N.calm == POD_CALM_STANDBY);
    fresh();                          // Pets: nothing
    to_agent(0, 0);
    CHECK(act(POD_A_NEEDS_HOME, 0, 0).fx == POD_FX_NONE && N.depth == 3 && top()->view == POD_V_AGENT);
    pod_model_random(NULL);
}

static void nav_test_tab_then_agents_then_back_twice(void) {
    needs_fresh();
    act(POD_A_NEEDS_TALK, 0, 0);
    CHECK(act(POD_A_TAB_AGENTS, 1, 0).fx == POD_FX_NONE && N.depth == 2);   // a tab's agents come from Tabs' list only
    pod_out_t o = act(POD_A_TABS_LIST, 0, 0);                               // Harness's row
    CHECK(o.fx == POD_FX_NONE && N.depth == 3 && top()->view == POD_V_TABS_LIST);
    CHECK(act(POD_A_TABS_LIST, 0, 0).fx == POD_FX_NONE && N.depth == 3);    // from Talk's list only
    CHECK(act(POD_A_TAB_AGENTS, 2, 0).fx == POD_FX_NONE && N.depth == 3);   // no such tab
    o = act(POD_A_TAB_AGENTS, 1, 0);                                        // Docs
    CHECK(o.fx == POD_FX_NONE && N.depth == 4 && top()->view == POD_V_AGENTS_LIST && top()->tab == 1 && !strcmp(top()->tab_id, "s2"));
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 1 && !strcmp(l[0]->id, "a4"));
    CHECK(act(POD_A_BACK, 0, 0).fx == POD_FX_NONE && N.depth == 3 && top()->view == POD_V_TABS_LIST);   // the ‹ (arg 0)
    CHECK(act(POD_A_BACK, 1, 0).fx == POD_FX_NONE && N.depth == 2 && top()->view == POD_V_TALK_LIST);   // the side button (arg 1)
    // Back from Talk's list is the Inbox, its scene drawn again; on the root Back does nothing
    CHECK(act(POD_A_BACK, 1, 0).fx == POD_FX_NONE && N.depth == 1 && top()->view == POD_V_CALM && N.calm == POD_CALM_ORBIT);
    act(POD_A_BACK, 1, 0);
    CHECK(N.depth == 1 && N.calm == POD_CALM_ORBIT && s_draws == 2);
    pod_model_random(NULL);
}

static void nav_test_talk_app_emits_app_pick(void) {
    needs_fresh();
    CHECK(act(POD_A_TALK_APP, 1, 0).fx == POD_FX_NONE && N.depth == 1);   // from Talk's list only
    act(POD_A_NEEDS_TALK, 0, 0);
    pod_out_t o = act(POD_A_TALK_APP, 2, 0);                              // VS Code: its ring is not here yet
    CHECK(o.fx == POD_FX_APP_PICK && !strcmp(o.agent, "vscode") && o.row[0] == 0);
    CHECK(N.depth == 3 && top()->view == POD_V_AGENTS_LIST && top()->tab == POD_TAB_APP && !strcmp(top()->tab_id, "vscode"));
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 0);                  // the list shows the ring once it lands
    act(POD_A_BACK, 0, 0);
    o = act(POD_A_TALK_APP, 1, 0);                                        // ChatGPT, whose ring is here: its agents at once
    CHECK(o.fx == POD_FX_APP_PICK && !strcmp(o.agent, "codex") && top()->tab == POD_TAB_APP && !strcmp(top()->tab_id, "codex"));
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 2 && !strcmp(l[0]->id, "a5") && !strcmp(l[1]->id, "a6"));
    act(POD_A_BACK, 0, 0);
    CHECK(act(POD_A_TALK_APP, 3, 0).fx == POD_FX_NONE && N.depth == 2);   // no such row
    pod_app_t none[3];                                                    // an app with no agents has nothing to pick, as on Home
    memcpy(none, k_apps, sizeof none);
    none[2].count = 0;
    pod_model_apps(&M, none, 3, "codex");
    CHECK(act(POD_A_TALK_APP, 2, 0).fx == POD_FX_NONE && N.depth == 2);
    pod_model_random(NULL);
}

static const pod_frame_t *under(void) { return &N.stack[N.depth - 2]; }

// A row's tap pushes Pets' TALK frame for its agent over the list (talk_prev the list, VOICE_BEGIN), the list under it as it was: from
// Recents (its agent kept by id: the ring may not hold it) and from an agents list. Not from the calm screen, not for a row that is
// not there, and not for an offline machine's.
static void nav_test_needs_talk_to_pushes_talk(void) {
    needs_fresh();
    CHECK(!pod_model_find(&M, "far"));
    CHECK(act(POD_A_TALK_TO, 0, 5).fx == POD_FX_NONE && N.depth == 1);   // not from the calm screen
    act(POD_A_NEEDS_TALK, 0, 0);
    act(POD_A_SCROLL, 1, 0);
    pod_out_t o = act(POD_A_TALK_TO, 1, 1234);                            // a2, from Recents
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a2") && o.row[0] == 0);
    CHECK(N.depth == 3 && top()->view == POD_V_TALK && !strcmp(top()->agent, "a2") && N.talk_prev == POD_V_TALK_LIST);
    CHECK(N.talk_started_ms == 1234 && !N.sending && under()->view == POD_V_TALK_LIST && under()->scroll == 1);
    CHECK(act(POD_A_TALK_TO, 0, 1300).fx == POD_FX_NONE && N.depth == 3 && !strcmp(top()->agent, "a2"));   // one voice at a time
    act(POD_A_BACK, 0, 1400);
    o = act(POD_A_TALK_TO, 0, 1500);                                      // far, which the ring does not hold
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "far") && N.depth == 3 && top()->view == POD_V_TALK && !strcmp(top()->agent, "far"));
    act(POD_A_BACK, 0, 1600);
    CHECK(act(POD_A_TALK_TO, 2, 1700).fx == POD_FX_NONE && N.depth == 2);                       // no such row
    // An agents list's row: the agent as the roster has it
    act(POD_A_TABS_LIST, 0, 0);
    act(POD_A_TAB_AGENTS, 0, 0);                                          // Build: a1 a2 a3
    o = act(POD_A_TALK_TO, 1, 1800);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a2") && N.depth == 5 && top()->view == POD_V_TALK && !strcmp(top()->agent, "a2"));
    CHECK(under()->view == POD_V_AGENTS_LIST && !strcmp(under()->tab_id, "s1"));
    act(POD_A_BACK, 0, 1900);
    // An offline machine has nobody to hear it (its row has no hit; a stale tap is no pick either)
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4", "zz"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 2};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 2, 2}};
    static pod_member_meta_t meta[2][POD_PANES_MAX];
    memset(meta, 0, sizeof meta);
    meta[1][1] = (pod_member_meta_t){"Zed", "codex", "Far Mac", true, false};
    pod_model_swarms_meta(&M, it, ids, cnt, 2, "s1", NULL, 0, meta);
    pod_nav_sync(&N, &M);
    act(POD_A_BACK, 1, 0);
    act(POD_A_TAB_AGENTS, 1, 0);                                          // Docs: a4, zz
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 2 && pod_model_eff(&M, l[1]) == POD_OFFLINE);
    CHECK(act(POD_A_TALK_TO, 1, 2000).fx == POD_FX_NONE && N.depth == 4 && top()->view == POD_V_AGENTS_LIST);
    o = act(POD_A_TALK_TO, 0, 2100);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a4") && N.depth == 5 && top()->view == POD_V_TALK);
    pod_model_random(NULL);
}

// The deepest list, calm -> Talk -> Tabs -> a tab's agents, takes the fifth frame for Talk's; ‹ returns to that agents list as it was.
// Pets' own stack still stops at four (nav_test_depth_cap).
static void nav_test_needs_deepest_talk(void) {
    needs_fresh();
    act(POD_A_NEEDS_TALK, 0, 0);
    act(POD_A_TABS_LIST, 0, 0);
    act(POD_A_TAB_AGENTS, 0, 0);                                          // Build: a1 a2 a3
    act(POD_A_SCROLL, 1, 0);
    CHECK(N.depth == 4 && top()->view == POD_V_AGENTS_LIST && top()->scroll == 1);
    pod_out_t o = act(POD_A_TALK_TO, 2, 1000);                            // a3
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a3") && N.depth == 5 && top()->view == POD_V_TALK);
    o = act(POD_A_BACK, 0, 2000);                                         // the ‹
    CHECK(o.fx == POD_FX_VOICE_ABORT && !strcmp(o.agent, "a3") && N.depth == 4 && !N.sending);
    CHECK(top()->view == POD_V_AGENTS_LIST && top()->tab == 0 && !strcmp(top()->tab_id, "s1") && top()->scroll == 1);
    pod_model_random(NULL);
}

// A second tap sends (VOICE_END) and the frame stays up, sending; the agent's real turn shows its room (AGENT) and done its recap
// (RECAP), as in Pets. On them Pets' TALK, RECAP and SCROLL work, and the lists' own actions do not.
static void nav_test_needs_talk_send_room_recap(void) {
    needs_fresh();
    act(POD_A_NEEDS_TALK, 0, 0);
    act(POD_A_TALK_TO, 1, 1000);                                          // a2 (idle)
    pod_out_t o = act(POD_A_TALK, 0, 2000);
    CHECK(o.fx == POD_FX_VOICE_END && !strcmp(o.agent, "a2") && top()->view == POD_V_TALK && N.sending && N.send_started_ms == 2000);
    CHECK(!strcmp(N.sent_agent, "a2") && act(POD_A_TALK, 0, 2100).fx == POD_FX_NONE && N.send_started_ms == 2000);   // sent once
    CHECK(act(POD_A_TALK_TO, 0, 2100).fx == POD_FX_NONE && act(POD_A_TABS_LIST, 0, 2100).fx == POD_FX_NONE && N.depth == 3);
    pod_model_turn(&M, "a2", "started", NULL, 0, 3000);                   // its real turn: the room while it works
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE && top()->view == POD_V_AGENT && !N.sending && N.depth == 3);
    pod_model_turn(&M, "a2", "done", NULL, 0, 4000);
    pod_model_recap(&M, "a2", "Done. Tests pass.", false);
    pod_nav_flip_recaps(&N, &M);                                          // done: its recap
    CHECK(top()->view == POD_V_RECAP && N.depth == 3 && !strcmp(top()->agent, "a2") && under()->view == POD_V_TALK_LIST);
    act(POD_A_SCROLL, 40, 4100);                                          // the recap's px, as Pets' scroll
    CHECK(top()->scroll == 40);
    o = act(POD_A_TALK, 0, 5000);                                         // talk again from the recap
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a2") && top()->view == POD_V_TALK && N.talk_prev == POD_V_RECAP);
    pod_nav_talk_over(&N);
    CHECK(top()->view == POD_V_RECAP && N.depth == 3);
    pod_model_turn(&M, "a2", "started", NULL, 0, 6000);                   // working again: the room, and RECAP toggles as in Pets
    pod_nav_flip_recaps(&N, &M);
    CHECK(top()->view == POD_V_AGENT);
    act(POD_A_RECAP, 0, 6100);
    CHECK(top()->view == POD_V_RECAP && N.depth == 3);
    pod_model_random(NULL);
}

// ‹ (BACK, arg 0; the side button's arg 1 alike) on every screen Talk opened pops to the list under it, its scroll kept: from
// listening and sending it aborts the voice, as Pets' back does; from the room and the recap nothing is left to abort. Home ends
// any of them at the root, the voice aborted while it records or sends.
static void nav_test_needs_back_from_talk_frames(void) {
    static const pod_view_t want[4] = {POD_V_TALK, POD_V_TALK, POD_V_AGENT, POD_V_RECAP};   // listening, sending, room, recap
    for (int from = 0; from < 4; from++) {
        for (int side = 0; side < 3; side++) {   // ‹, the side button, Home
            needs_fresh();
            act(POD_A_NEEDS_TALK, 0, 0);
            act(POD_A_SCROLL, 1, 0);
            act(POD_A_TALK_TO, 1, 1000);                                  // a2
            if (from >= 1) act(POD_A_TALK, 0, 2000);
            if (from >= 2) { pod_model_turn(&M, "a2", "started", NULL, 0, 3000); pod_nav_sync(&N, &M); }
            if (from == 3) { pod_model_turn(&M, "a2", "done", NULL, 0, 4000); pod_model_recap(&M, "a2", "Done.", false); pod_nav_sync(&N, &M); }
            CHECK(top()->view == want[from] && N.depth == 3 && (from == 1) == N.sending);
            pod_out_t o = act(side == 2 ? POD_A_NEEDS_HOME : POD_A_BACK, side, 5000);
            CHECK(o.fx == (from < 2 ? POD_FX_VOICE_ABORT : POD_FX_NONE) && (from >= 2 || !strcmp(o.agent, "a2")) && !N.sending);
            if (side < 2) CHECK(N.depth == 2 && top()->view == POD_V_TALK_LIST && top()->scroll == 1);
            else CHECK(N.depth == 1 && top()->view == POD_V_CALM);
        }
    }
    // From an agents list: back on it, its place kept
    needs_fresh();
    act(POD_A_NEEDS_TALK, 0, 0);
    act(POD_A_TABS_LIST, 0, 0);
    act(POD_A_TAB_AGENTS, 1, 0);                                          // Docs: a4
    act(POD_A_TALK_TO, 0, 1000);
    CHECK(act(POD_A_BACK, 0, 2000).fx == POD_FX_VOICE_ABORT && N.depth == 4 && top()->view == POD_V_AGENTS_LIST && !strcmp(top()->tab_id, "s2"));
    pod_model_random(NULL);
}

// A recording that ends without the person (talk_over: a refused start, the link, the cap) or a send that never started (unsend)
// leaves TALK for the screen it came from, as in Pets: the list under it. Talked to again from the room, its talk over is the room.
// A Recents agent the model does not hold has no room and no turn to wait for: its send stays sending until the voice ends it (its
// result or error: talk_over) or POD_SENT_WAIT_MS, then it goes back to the list.
static void nav_test_needs_talk_over_and_unsend(void) {
    needs_fresh();
    act(POD_A_NEEDS_TALK, 0, 0);
    act(POD_A_TALK_TO, 1, 1000);                                          // a2
    pod_nav_talk_over(&N);
    CHECK(N.depth == 2 && top()->view == POD_V_TALK_LIST && !N.sending);
    act(POD_A_TALK_TO, 1, 1200);
    act(POD_A_TALK, 0, 1300);
    pod_nav_unsend(&N);
    CHECK(N.depth == 2 && top()->view == POD_V_TALK_LIST && !N.sending && N.sent_agent[0] == 0);
    act(POD_A_TALK_TO, 1, 1400);
    act(POD_A_TALK, 0, 1500);
    pod_model_clock(&M, 1500 + POD_SENT_WAIT_MS);
    pod_nav_flip_recaps(&N, &M);                                          // released with no turn: its room
    CHECK(N.depth == 3 && top()->view == POD_V_AGENT && !N.sending);
    CHECK(act(POD_A_TALK, 0, 1600).fx == POD_FX_VOICE_BEGIN && N.talk_prev == POD_V_AGENT);
    pod_nav_talk_over(&N);
    CHECK(N.depth == 3 && top()->view == POD_V_AGENT);
    act(POD_A_BACK, 0, 1700);
    act(POD_A_TALK_TO, 0, 1800);                                          // far, which the ring does not hold
    pod_nav_flip_recaps(&N, &M);
    CHECK(N.depth == 3 && top()->view == POD_V_TALK && !strcmp(top()->agent, "far"));
    CHECK(act(POD_A_TALK, 0, 1900).fx == POD_FX_VOICE_END && N.sending);
    pod_nav_flip_recaps(&N, &M);                                          // no turn to wait for: sending holds for the voice's end
    CHECK(N.depth == 3 && top()->view == POD_V_TALK && N.sending && !strcmp(N.sent_agent, "far"));
    pod_model_clock(&M, 1900 + POD_SENT_WAIT_MS - 1);
    pod_nav_flip_recaps(&N, &M);
    CHECK(N.depth == 3 && top()->view == POD_V_TALK && N.sending);
    pod_model_clock(&M, 1900 + POD_SENT_WAIT_MS);                         // none came: released, and no room to show
    pod_nav_flip_recaps(&N, &M);
    CHECK(N.depth == 2 && top()->view == POD_V_TALK_LIST && !N.sending);
    act(POD_A_TALK_TO, 0, 40000);                                         // the voice's result or error ends it at once (pod_nav_talk_over)
    act(POD_A_TALK, 0, 40100);
    pod_nav_flip_recaps(&N, &M);
    CHECK(N.depth == 3 && top()->view == POD_V_TALK && N.sending);
    pod_nav_talk_over(&N);
    CHECK(N.depth == 2 && top()->view == POD_V_TALK_LIST && !N.sending);
    pod_model_random(NULL);
}

// An agent the model held when its voice's result marked it (pod_model_sent: sent_seen) and that then leaves the model (Orca swaps
// a chat's id when Claude Code starts in it): the result that ends an unheld agent's hold already came, so its send goes back to the
// list at once, as it did before the hold, not after POD_SENT_WAIT_MS. One that leaves before its result holds for that result.
static void nav_test_needs_sent_agent_leaves_after_its_result(void) {
    for (int marked = 0; marked < 2; marked++) {
        needs_fresh();
        act(POD_A_NEEDS_TALK, 0, 0);
        act(POD_A_TALK_TO, 1, 1000);                                      // a2, which the ring holds
        CHECK(act(POD_A_TALK, 0, 1100).fx == POD_FX_VOICE_END && N.sending);
        if (marked) pod_model_sent(&M, "a2", 1200);                       // its result: Working until its turn speaks
        pod_nav_sync(&N, &M);
        CHECK(N.depth == 3 && top()->view == POD_V_TALK && N.sending && N.sent_seen == (marked == 1));
        pod_model_agents_begin(&M);                                       // a2 leaves the model
        pod_model_agent(&M, "a1", "Alpha", "claude", "mac");
        pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
        pod_model_agent(&M, "a4", "Delta", "claude", "box");
        pod_model_agents_end(&M);
        pod_model_clock(&M, 1300);
        pod_nav_sync(&N, &M);
        if (marked) CHECK(N.depth == 2 && top()->view == POD_V_TALK_LIST && !N.sending);
        else CHECK(N.depth == 3 && top()->view == POD_V_TALK && N.sending);   // its result, still to come, ends it (talk_over)
    }
    pod_model_random(NULL);
}

// The Reply's sent check (D18), kept in the card: nothing under it moves, and BACK or NEEDS_HOME end it at the root.
static void nav_test_needs_sent_check(void) {
    for (int way = 0; way < 2; way++) {
        needs_fresh();
        act(POD_A_NEEDS_TALK, 0, 0);
        N.card.sent_check = true;
        CHECK(act(POD_A_TALK_TO, 1, 100).fx == POD_FX_NONE && act(POD_A_TABS_LIST, 0, 100).fx == POD_FX_NONE);
        CHECK(N.depth == 2 && top()->view == POD_V_TALK_LIST && N.card.sent_check);
        CHECK(act(way ? POD_A_NEEDS_HOME : POD_A_BACK, 0, 200).fx == POD_FX_NONE);
        CHECK(N.depth == 1 && top()->view == POD_V_CALM && !N.card.sent_check);
        pod_model_random(NULL);
    }
}

// pod_nav_sync leaves Talk's frame alone: its agent is kept by id (a Recents agent may be outside the ring), so an agent that leaves
// the roster keeps its listening, and its room, once shown, goes back to the list. An agents list whose tab closed pops to Talk's
// list, the frame Talk opened kept on top of it.
static void nav_test_needs_talk_frame_survives_sync(void) {
    needs_fresh();
    act(POD_A_NEEDS_TALK, 0, 0);
    act(POD_A_TALK_TO, 0, 100);                                           // far, which the ring does not hold
    pod_model_turn(&M, "a1", "done", NULL, 0, 200);
    pod_out_t o = pod_nav_sync(&N, &M);
    CHECK(o.fx == POD_FX_NONE && N.depth == 3 && top()->view == POD_V_TALK && !strcmp(top()->agent, "far"));
    act(POD_A_BACK, 0, 250);
    // An agents list's agent that leaves the roster, then its tab closing: still listening, Talk's list under it
    act(POD_A_TABS_LIST, 0, 0);
    act(POD_A_TAB_AGENTS, 0, 0);                                          // Build
    act(POD_A_TALK_TO, 1, 300);                                           // a2
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "a1", "Alpha", "claude", "mac");
    pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
    pod_model_agent(&M, "a4", "Delta", "claude", "box");
    pod_model_agents_end(&M);
    o = pod_nav_sync(&N, &M);
    CHECK(!pod_model_find(&M, "a2") && o.fx == POD_FX_NONE && N.depth == 5 && top()->view == POD_V_TALK && !strcmp(top()->agent, "a2"));
    static const char *y[] = {"a4"};
    const char *const *ids[1] = {y};
    uint8_t cnt[1] = {1};
    cable_swarm_t it[1] = {{"s2", "Docs", 1, 1}};
    pod_model_swarms(&M, it, ids, cnt, 1, "s2", NULL, 0);
    o = pod_nav_sync(&N, &M);
    CHECK(o.fx == POD_FX_NONE && N.depth == 3 && top()->view == POD_V_TALK && !strcmp(top()->agent, "a2") && under()->view == POD_V_TALK_LIST);
    pod_nav_talk_over(&N);                                                // its room: a2 has none any more
    o = pod_nav_sync(&N, &M);
    CHECK(o.fx == POD_FX_NONE && N.depth == 2 && top()->view == POD_V_TALK_LIST);
    pod_model_random(NULL);
}

static void nav_test_gone_tab_pops_to_talk_list(void) {
    needs_fresh();
    act(POD_A_NEEDS_TALK, 0, 0);
    act(POD_A_TABS_LIST, 0, 0);
    act(POD_A_TAB_AGENTS, 1, 0);                                          // Docs (s2)
    // A tab opened before it moves its index: the list follows its id
    static const char *n0[] = {"a3"}, *b[] = {"a1", "a2"}, *d[] = {"a4"};
    const char *const *ids[3] = {n0, b, d};
    uint8_t cnt[3] = {1, 2, 1};
    cable_swarm_t it[3] = {{"s9", "New", 1, 1}, {"s1", "Build", 2, 2}, {"s2", "Docs", 1, 1}};
    pod_model_swarms(&M, it, ids, cnt, 3, "s1", NULL, 0);
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE && N.depth == 4 && top()->tab == 2 && !strcmp(top()->tab_id, "s2"));
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 1 && !strcmp(l[0]->id, "a4"));
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);                 // Docs closes
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE && N.depth == 2 && top()->view == POD_V_TALK_LIST);
    // Tabs' list stays when the tabs go: an empty list shows nothing
    act(POD_A_TABS_LIST, 0, 0);
    pod_model_swarms(&M, NULL, NULL, NULL, 0, "", NULL, 0);
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE && N.depth == 3 && top()->view == POD_V_TABS_LIST);
    act(POD_A_BACK, 1, 0);
    // An app's agents stay while the apps frame lists it, its ring empty or not; it pops once the app is gone
    act(POD_A_TALK_APP, 1, 0);                                            // ChatGPT
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "a1", "Alpha", "claude", "mac");
    pod_model_agents_end(&M);
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE && N.depth == 3 && top()->tab == POD_TAB_APP && pod_nav_list(&N, &M, l, POD_AGENTS_MAX) == 0);
    apps_of("harness", "vscode", NULL);
    CHECK(pod_nav_sync(&N, &M).fx == POD_FX_NONE && N.depth == 2 && top()->view == POD_V_TALK_LIST);
    pod_model_random(NULL);
}

// The Needs mode moves only by its own actions: Pets' moves and the host's focus have no screen in it (Notices is not reached, D12).
static void nav_test_needs_ignores_pets_moves(void) {
    static const pod_action_t pets[] = {POD_A_OPEN_TAB, POD_A_OPEN_AGENT, POD_A_PREV, POD_A_NEXT, POD_A_TALK, POD_A_RECAP, POD_A_PANES,
                                        POD_A_TABS, POD_A_INBOX, POD_A_OPEN_NOTIF, POD_A_FOLLOW, POD_A_ENTER_TAB, POD_A_HOME_TABS,
                                        POD_A_HOME_APPS, POD_A_PICK_APP};
    static pod_nav_t n0;
    for (int deep = 0; deep < 2; deep++) {
        needs_fresh();
        if (deep) { act(POD_A_NEEDS_TALK, 0, 0); act(POD_A_TABS_LIST, 0, 0); act(POD_A_TAB_AGENTS, 0, 0); }
        memcpy(&n0, &N, sizeof N);
        for (size_t i = 0; i < sizeof pets / sizeof pets[0]; i++)
            CHECK(act(pets[i], 0, 0).fx == POD_FX_NONE && !memcmp(&N, &n0, sizeof N));
        CHECK(!pod_nav_follow(&N, &M, "a1", 0) && !pod_nav_follow_tab(&N, &M) && !pod_nav_open_app(&N, &M, "codex"));
        CHECK(!memcmp(&N, &n0, sizeof N));
    }
    pod_model_random(NULL);
}

int main(void) {
    nav_test_need_actions_are_hits();
    nav_test_out_row_empty();
    nav_test_card_survives_follow();
    nav_test_home_notices_scroll();
    nav_test_home_pages();
    nav_test_home_pages_unlinked();
    nav_test_home_clamp();
    nav_test_home_switch();
    nav_test_home_app_cards();
    nav_test_home_pages_with_apps();
    nav_test_home_levels();
    nav_test_home_app_kept_by_id();
    nav_test_home_level_kept();
    nav_test_home_level_sync();
    nav_test_home_window_returns();
    nav_test_follow_tab_leaves_apps();
    nav_test_app_agents();
    nav_test_app_agents_ring_order();
    nav_test_app_agents_left_ring();
    nav_test_app_agents_asking_keeps_place();
    nav_test_home_sixteen_apps();
    nav_test_home_sixteen_apps_window();
    nav_test_pick_app();
    nav_test_follow_into_app_ring();
    nav_test_app_ring_wraps();
    nav_test_stale_host_outside_ring();
    nav_test_recent_swipe_stays_in_app();
    nav_test_app_room_up_to_its_card();
    nav_test_app_ring_goes();
    nav_test_app_room_survives_window_change();
    nav_test_tab_room_up_from_apps();
    nav_test_follow_tab_room_from_apps();
    nav_test_app_ring_goes_under_inbox();
    nav_test_app_room_slides_to_same_place();
    nav_test_app_room_slides_clamped();
    nav_test_app_room_id_swap();
    nav_test_app_room_empty_goes_home();
    nav_test_app_room_talk_slides();
    nav_test_app_room_slides_under_inbox();
    nav_test_tab_room_agent_gone_closes();
    nav_test_one_list_choice();
    nav_test_back_tab_named_not_placed();
    nav_test_held_agent_placed_or_moved();
    nav_test_selected_tab_member_with_no_tile();
    nav_test_back_tab_agent_over_app_ring();
    nav_test_front_tab_when_ids_left_out();
    nav_test_unplaced_agent_when_the_window_moves();
    nav_test_unplaced_agent_when_the_window_moves_to_a_hidden_tab();
    nav_test_pick_shown_app_opens();
    nav_test_working_card_room();
    nav_test_home_lands_on_room_tab();
    nav_test_enter_tab_pushes();
    nav_test_enter_tab_empty_noop();
    nav_test_enter_tab_not_from_room();
    test_origin_label();
    nav_test_grid_scroll();
    nav_test_open_by_state();
    nav_test_prev_next_wrap();
    nav_test_open_swipe_flag();
    nav_test_talk_send();
    nav_test_send_release();
    nav_test_leave_talk_aborts();
    nav_test_tabs_button();
    nav_test_recap_toggle();
    nav_test_agent_vanishes();
    nav_test_recent_list();
    nav_test_recent_agent_keeps_open_when_it_falls_off();
    nav_test_working_agent_finishes_stays();
    nav_test_working_agent_removed_pops();
    nav_test_depth_cap();
    nav_test_tab_identity();
    nav_test_talk_over_restores();
    nav_test_send_stays_on_agent();
    nav_test_recap_flips_to_agent_when_work_starts();
    nav_test_recap_text_is_a_hit();
    nav_test_recap_flip_back_starts_at_row_1();
    nav_test_stale_leaves_working();
    nav_test_follow();
    nav_test_follow_scrolls_row_into_sight();
    nav_test_inbox();
    nav_test_back_and_steps();
    nav_test_pets_recap_open_reads();
    nav_test_pets_room_does_not_read();
    nav_test_recap_under_card_stays_unread();
    nav_test_recap_flips_to_agent_on_work();
    nav_test_pets_back_from_room();
    nav_test_pets_notice_room_keeps_tab();
    nav_test_needs_init_is_calm();
    nav_test_needs_talk_from_root();
    nav_test_needs_home_picks_again();
    nav_test_tab_then_agents_then_back_twice();
    nav_test_talk_app_emits_app_pick();
    nav_test_needs_talk_to_pushes_talk();
    nav_test_needs_deepest_talk();
    nav_test_needs_talk_send_room_recap();
    nav_test_needs_back_from_talk_frames();
    nav_test_needs_talk_over_and_unsend();
    nav_test_needs_sent_agent_leaves_after_its_result();
    nav_test_needs_talk_frame_survives_sync();
    nav_test_needs_sent_check();
    nav_test_gone_tab_pops_to_talk_list();
    nav_test_needs_ignores_pets_moves();
    printf("Pod nav: PASS (%d checks)\n", checks);
    return 0;
}
