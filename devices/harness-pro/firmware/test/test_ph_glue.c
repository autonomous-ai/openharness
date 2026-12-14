// Pets gestures in the glue (pod_glue.c): tap to talk (hands free: a later tap sends), the bar's swipe down, tab swipes.
// Synthetic times; the hits come from a real render of the Pets views.
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "app/pod_glue.h"
#include "pod/home/ph.h"
#include "pod/pod_card.h"   // POD_SENT_MS
#include "pro_canvas.h"


static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

static pod_ui_t U;
static ht_scene_t S;
static int sc_events, sc_down, sc_move, sc_up;
static bool sink(ht_scroll_phase_t p, int dy, int v, void *c) {
    (void)dy; (void)v; (void)c;
    sc_events++;
    if (p == HT_SCROLL_DOWN) sc_down++; else if (p == HT_SCROLL_MOVE) sc_move++; else sc_up++;
    return true;
}

static const pod_frame_t *top(void) { return &U.nav.stack[U.nav.depth - 1]; }
static void render(uint32_t t) { ht_scene_clear(&S, ht_rgb(0x08090A)); pod_ui_render(&U, &S, t); }
static pod_out_t act(pod_action_t a, int arg) { return pod_nav_act(&U.nav, &U.model, a, arg, 0); }
static const pod_hit_t *find(pod_action_t a) { for (int i = 0; i < U.frame.hit_count; i++) if (U.frame.hits[i].action == a) return &U.frame.hits[i]; return NULL; }
static pod_out_t t_(bool down, int x, int y, uint32_t t) { bool c; return pod_ui_touch(&U, down, x, y, t, &c); }

// Tab 0 "Build": a1 working, a2 idle, a3 done with a recap. Tab 1 "Docs": a4 asking.
static void fresh(void) {
    memset(&U, 0, sizeof U);
    pod_ui_init(&U);
    pod_model_reset(&U.model);
    pod_model_agent(&U.model, "a1", "Alpha", "claude", "mac");
    pod_model_agent(&U.model, "a2", "Beta", "codex", "mac");
    pod_model_agent(&U.model, "a3", "Gamma", "gemini", "box");
    pod_model_agent(&U.model, "a4", "Delta", "claude", "box");
    pod_model_agents_end(&U.model);
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 1};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 1, 1}};
    pod_model_swarms(&U.model, it, ids, cnt, 2, "s1", NULL, 0);
    pod_model_turn(&U.model, "a1", "started", NULL, 0, 10);
    pod_model_turn(&U.model, "a3", "started", NULL, 0, 19);
    pod_model_turn(&U.model, "a3", "done", NULL, 0, 20);
    pod_model_recap(&U.model, "a3", "It works. Tests pass. Shipped.", false);
    pod_model_question(&U.model, "a4", "Proceed?");
    U.model.linked = true;
    pod_ui_scroll_sink(&U, sink, NULL, false);
    sc_events = sc_down = sc_move = sc_up = 0;
}
static void to_tab(int tab) { act(POD_A_OPEN_TAB, tab); }
static void to_agent(int tab, int idx) { to_tab(tab); act(POD_A_OPEN_AGENT, idx); }
// Nobody works: a1 finishes its turn (a3 is done, a4 asks).
static void calm(void) { pod_model_turn(&U.model, "a1", "done", NULL, 0, 30); }

#define MID_X 360
#define MID_Y 400

// A new contact (DOWN then UP) at x,y: the hands-free send.
static pod_out_t tap_(int x, int y, uint32_t t) { t_(true, x, y, t); return t_(false, x, y, t + 50); }

static void tap_agent(void) {
    fresh();
    to_agent(0, 0);   // a1, working: Agent
    CHECK(top()->view == POD_V_AGENT);
    render(1000);
    CHECK(t_(true, MID_X, MID_Y, 1000).fx == POD_FX_NONE && top()->view == POD_V_AGENT);
    CHECK(t_(true, MID_X, MID_Y, 1400).fx == POD_FX_NONE && top()->view == POD_V_AGENT);   // a still finger alone does nothing
    pod_out_t o = t_(false, MID_X, MID_Y, 1450);   // the lift talks
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a1") && top()->view == POD_V_TALK && !U.nav.sending && U.hands_free);
    render(1700);
    o = tap_(MID_X, MID_Y, 2000);   // the next tap sends
    CHECK(o.fx == POD_FX_VOICE_END && top()->view == POD_V_TALK && U.nav.sending && !U.hands_free);
    // A tap on a recap talks too.
    fresh();
    to_agent(0, 2);
    CHECK(top()->view == POD_V_RECAP);
    render(1000);
    o = tap_(MID_X, MID_Y, 1000);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a3") && top()->view == POD_V_TALK);
}

// A drag past the slop is never a tap: it scrolls (or swipes) and does not talk, even if it comes back to the DOWN.
static void drag_is_not_a_tap(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, MID_X, MID_Y, 1000);
    t_(true, MID_X, MID_Y + 60, 1100);
    CHECK(t_(false, MID_X, MID_Y, 1200).fx == POD_FX_NONE && top()->view == POD_V_AGENT && !U.hands_free);
    // A lift farther than the slop from the DOWN, with no sample in between.
    t_(true, MID_X, MID_Y, 2000);
    CHECK(t_(false, MID_X + 40, MID_Y, 2050).fx == POD_FX_NONE && top()->view == POD_V_AGENT);
}

static void drift_cancels(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, MID_X, MID_Y, 1000);
    t_(true, MID_X, MID_Y + 30, 1200);
    CHECK(top()->view == POD_V_AGENT && !U.talk_armed);
    t_(true, MID_X, MID_Y + 60, 1550);
    t_(false, MID_X, MID_Y + 60, 1600);
    CHECK(sc_events > 0 && top()->view == POD_V_AGENT && U.nav.depth == 3);   // Pets: a drag on the room scrolls the host's pane and changes nothing else
    // Recap: the same contact scrolls the host's pane too, and no recording starts.
    fresh();
    to_agent(0, 2);
    render(1000);
    t_(true, MID_X, MID_Y, 1000);
    t_(true, MID_X, MID_Y - 30, 1200);
    CHECK(!U.talk_armed);
    t_(true, MID_X, MID_Y - 60, 1550);
    t_(false, MID_X, MID_Y - 60, 1600);
    CHECK(sc_events > 0 && top()->view == POD_V_RECAP && U.nav.depth == 3);   // the host pane scrolls; the nav stays
}

static void bar_swipe(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    int x = 200, y = 20;
    int depth = U.nav.depth;
    t_(true, x, y, 1000);
    t_(true, x, y + 50, 1050);
    t_(false, x, y + 90, 1100);
    CHECK(U.nav.depth == depth + 1 && top()->view == POD_V_INBOX);   // the Inbox (notifications), and no crumb tap on top of it
    // 79 px is not enough; mostly sideways is not a swipe-down.
    act(POD_A_TABS, 0);
    to_agent(0, 0);
    render(1200);
    CHECK(U.nav.depth == 3);
    t_(true, 200, 20, 2000); t_(false, 200, 99, 2100);
    CHECK(U.nav.depth == 3);
    t_(true, 200, 20, 3000); t_(false, 330, 110, 3100);
    CHECK(U.nav.depth == 3 || top()->view == POD_V_AGENT || top()->view == POD_V_RECAP);
    // On the root the swipe down from the top edge opens the Inbox too.
    act(POD_A_TABS, 0);
    render(4000);
    t_(true, 200, 20, 4000); t_(false, 200, 120, 4100);
    CHECK(U.nav.depth == 2 && top()->view == POD_V_INBOX);
}
// Unlinked, Home is the first screen alone, as the round dial's Home while not connected: the swipe down from the top band
// opens no Notices. The link back opens it again.
static void bar_swipe_unlinked(void) {
    fresh();
    pod_ui_link(&U, false);
    render(1000);
    t_(true, 200, 20, 1000); t_(false, 200, 120, 1100);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
    pod_ui_link(&U, true);
    render(2000);
    t_(true, 200, 20, 2000); t_(false, 200, 120, 2100);
    CHECK(U.nav.depth == 2 && top()->view == POD_V_INBOX);
}

static void no_talk_views(void) {
    fresh();
    calm();   // Home on tab 0
    render(1000);
    U.frame.hit_count = 0;   // a tap on nothing on Home
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_NONE && top()->view == POD_V_TABS && !pod_ui_talking(&U));
    act(POD_A_INBOX, 0);
    CHECK(top()->view == POD_V_INBOX);
    render(3000);
    U.frame.hit_count = 0;
    CHECK(tap_(MID_X, MID_Y, 3000).fx == POD_FX_NONE && top()->view == POD_V_INBOX);
}

static void offline(void) {
    fresh();
    to_agent(0, 0);
    ((pod_agent_t *)pod_model_find(&U.model, "a1"))->state = POD_OFFLINE;
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_NONE);
    CHECK(U.notice_on && !strcmp(U.notice, "That machine is offline") && top()->view == POD_V_AGENT);
}

// The tap talks on the touch path: its lift begins the recording, on the task that also ends or aborts it.
static void tap_talks_on_its_lift(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    CHECK(t_(true, MID_X, MID_Y, 1000).fx == POD_FX_NONE);
    for (uint32_t t = 1004; t < 2000; t += 4) CHECK(t_(true, MID_X, MID_Y, t).fx == POD_FX_NONE && top()->view == POD_V_AGENT);
    pod_out_t o = t_(false, MID_X, MID_Y, 2000);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a1") && top()->view == POD_V_TALK);
    // A move inside the slop keeps it armed.
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, MID_X, MID_Y, 1000);
    CHECK(t_(true, MID_X + 5, MID_Y, 1100).fx == POD_FX_NONE);
    o = t_(false, MID_X + 5, MID_Y, 1150);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a1") && top()->view == POD_V_TALK);
}

// A cancelled contact (an untrusted sample, a second finger, sleep) never talks, and never ends a hands-free recording.
static void cancel_keeps_recording(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_VOICE_BEGIN);
    render(1100);
    t_(true, MID_X, MID_Y, 1200);
    pod_out_t o = pod_ui_touch_cancel(&U);
    CHECK(o.fx == POD_FX_NONE && top()->view == POD_V_TALK && U.hands_free);
    CHECK(t_(false, MID_X, MID_Y, 1300).fx == POD_FX_NONE);
    render(1600);
    CHECK(tap_(MID_X, MID_Y, 1700).fx == POD_FX_VOICE_END);   // still sends with a new tap
    // A cancel before the lift: the contact never talks.
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, MID_X, MID_Y, 1000);
    CHECK(pod_ui_touch_cancel(&U).fx == POD_FX_NONE && top()->view == POD_V_AGENT);
    CHECK(t_(false, MID_X, MID_Y, 1100).fx == POD_FX_NONE && top()->view == POD_V_AGENT);
    // A refused start (the glue already left Talk): the cancel has nothing to abort.
    fresh();
    to_agent(0, 0);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_VOICE_BEGIN);
    pod_ui_talk_over(&U, 1100);
    CHECK(pod_ui_touch_cancel(&U).fx == POD_FX_NONE && top()->view == POD_V_AGENT);
}

// Hands free: any new tap on Talk sends, even over the bar crumb or the chip; a swipe from the bar does nothing.
static void hands_free_taps_anywhere(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_VOICE_BEGIN);
    render(1600);
    CHECK(U.frame.hit_count >= 1 && U.frame.hits[U.frame.hit_count - 1].action == POD_A_TALK);   // the topmost hit
    CHECK(U.frame.hits[U.frame.hit_count - 1].w == POD_W && U.frame.hits[U.frame.hit_count - 1].y == 0);
    // Over the bar's back crumb (y 20): a send, not a back.
    const pod_hit_t *b = find(POD_A_BACK);
    int bx = b ? b->x + b->w / 2 : 100;
    pod_out_t o = tap_(bx, 20, 2000);
    CHECK(o.fx == POD_FX_VOICE_END && !strcmp(o.agent, "a1") && top()->view == POD_V_TALK && U.nav.sending);
    // A swipe down from the bar does not go back while recording; a tap then sends.
    fresh();
    to_agent(0, 0);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_VOICE_BEGIN);
    render(1600);
    t_(true, 300, 20, 2000);
    t_(true, 300, 70, 2050);
    CHECK(t_(false, 300, 120, 2100).fx == POD_FX_NONE && top()->view == POD_V_TALK);
    // The orphan guard's sibling: Talk ended elsewhere, the flag is dropped on the next contact.
    pod_ui_talk_over(&U, 2200);
    CHECK(!U.hands_free);
}

// The send tap right after the talk tap, before Talk is drawn: whatever the old Agent frame had at that point (it had a back crumb) must not apply.
static void send_before_talk_drawn(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    CHECK(!find(POD_A_BACK));   // the room has no bar and no back crumb: the tap lands where the bar was
    int bx = 100, by = 36;
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_VOICE_BEGIN);
    pod_out_t o = tap_(bx, by, 1600);   // no render in between
    CHECK(o.fx == POD_FX_VOICE_END && top()->view == POD_V_TALK && U.nav.sending);
}

// Hands free, then the agent's machine goes offline: the next tap discards the recording instead of leaving the mic open.
static void offline_tap_aborts(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_VOICE_BEGIN);
    render(1600);
    ((pod_agent_t *)pod_model_find(&U.model, "a1"))->state = POD_OFFLINE;
    pod_out_t o = tap_(MID_X, MID_Y, 2000);
    CHECK(o.fx == POD_FX_VOICE_ABORT && !strcmp(o.agent, "a1") && !pod_ui_talking(&U) && !U.hands_free && U.notice_on);
}

// An agent whose app withholds voice (no POD_CAP_V): a tap says where to see it, for POD_SEE_IT_MS, and starts nothing.
static void no_voice_tap_says_where(void) {
    fresh();
    pod_model_agent_app(&U.model, "a2", "codex", POD_CAP_S | POD_CAP_F);
    to_agent(0, 1);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_NONE && top()->view == POD_V_AGENT);
    CHECK(!strcmp(U.notice, "See it in ChatGPT") && U.notice_on && U.notice_until == 1050 + POD_SEE_IT_MS);
}

// No voice is said before offline: the app's limit holds whatever the machine does.
static void no_voice_before_offline(void) {
    fresh();
    pod_model_agent_app(&U.model, "a2", "codex", POD_CAP_S | POD_CAP_F);
    ((pod_agent_t *)pod_model_find(&U.model, "a2"))->state = POD_OFFLINE;
    to_agent(0, 1);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_NONE && !strcmp(U.notice, "See it in ChatGPT"));
}

// Every letter granted, or none ever sent (POD_CAPS_ALL): the tap still talks.
static void all_caps_still_talk(void) {
    fresh();
    pod_model_agent_app(&U.model, "a2", "codex", POD_CAPS_ALL);
    to_agent(0, 1);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_VOICE_BEGIN);
    fresh();   // a1 was never given caps
    to_agent(0, 0);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_VOICE_BEGIN);
}

// Pets Home with a working or asking agent in its tab wakes at 66 ms (the equaliser, the pulse); a still tab, a second.
static void working_bars_wake(void) {
    fresh();   // Home on tab 0: a1 works
    CHECK(pod_ui_wake_ms(&U, 330) == 66 && pod_ui_wake_ms(&U, 340) == 56);
    fresh();
    U.nav.stack[0].scroll = 1;   // tab 1: a4 asks: the pulse
    CHECK(pod_ui_wake_ms(&U, 330) <= 66);
    fresh();
    calm();   // tab 0: nobody works or asks
    CHECK(pod_ui_wake_ms(&U, 330) > 66);
}

// The first screen (no tabs, nothing working, no notices): its moving bar means waiting for the computer, so it runs on the 66 ms beat only while
// unlinked; linked, the wordmark is still and Home wakes once a second.
static void first_screen_wake(void) {
    fresh();
    calm();
    pod_model_question_close(&U.model, "a4");
    pod_model_turn(&U.model, "a4", "done", NULL, 0, 30);
    pod_model_unread_clear(&U.model);
    pod_model_swarms(&U.model, NULL, NULL, NULL, 0, "", NULL, 0);
    CHECK(ph_home_brand(&U.nav, &U.model));
    CHECK(pod_ui_wake_ms(&U, 330) == 670);
    pod_model_link(&U.model, false);
    CHECK(ph_home_brand(&U.nav, &U.model) && pod_ui_wake_ms(&U, 330) == 66);
}

// v3 Task 4: the Pets equaliser and spinner step at 66 ms and the voice wave at 100 ms.
static void animation_rates(void) {
    uint32_t most = 0;
    fresh();
    to_agent(0, 0);   // a1 works: the room wakes for its pet and the status line's second, and for nothing else (no bar, no mark)
    for (uint32_t t = 1000; t < 1400; t += 7) {
        uint32_t w = pod_ui_wake_ms(&U, t), want = ph_room_next_ms(&U.nav, &U.model, t);
        if (want > 1000 - t % 1000) want = 1000 - t % 1000;
        CHECK(w == want);
        if (w > most) most = w;
    }
    CHECK(most > 33);   // not held to the old 33 ms frame
    fresh();
    to_agent(0, 0);
    act(POD_A_TALK, 0);
    CHECK(top()->view == POD_V_TALK);
    fresh();
    calm();
    to_agent(0, 0);
    act(POD_A_TALK, 0);
    CHECK(top()->view == POD_V_TALK);
    most = 0;
    for (uint32_t t = 1000; t < 1400; t += 7) { uint32_t w = pod_ui_wake_ms(&U, t); CHECK(w <= 100); if (w > most) most = w; }
    CHECK(most > 33 || most == 33);   // the pet's own animation sets the beat: there is no wave
}

// M9: voice on an asking agent stays refused, so the tap does not arm there (no notice either).
static void asking_agents_do_not_talk(void) {
    fresh();
    to_agent(1, 0);   // a4, asking
    CHECK(top()->view == POD_V_AGENT && !strcmp(top()->agent, "a4"));
    render(1000);
    t_(true, MID_X, MID_Y, 1000);
    CHECK(!U.talk_armed);
    CHECK(t_(false, MID_X, MID_Y, 1050).fx == POD_FX_NONE && top()->view == POD_V_AGENT && !U.notice_on);
}

// L10: the tap belongs to the screen and agent it was armed on; a contact on nothing carries no stale hit.
static void talk_stays_with_its_target(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, MID_X, MID_Y, 1000);
    pod_nav_act(&U.nav, &U.model, POD_A_NEXT, 0, 1010);   // a pane swipe's effect, a notification or a host focus change the agent
    CHECK(strcmp(top()->agent, "a1") != 0);
    CHECK(t_(false, MID_X, MID_Y, 1050).fx == POD_FX_NONE && top()->view != POD_V_TALK);
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, MID_X, MID_Y, 1000);
    act(POD_A_BACK, 0);   // the screen changed under the finger: Home
    CHECK(t_(false, MID_X, MID_Y, 1050).fx == POD_FX_NONE && top()->view != POD_V_TALK);
}

// L11: a refused start (the gate refused the recording) leaves the tap's agent screen where it was.
static void refused_talk_stays_on_the_agent(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_VOICE_BEGIN);
    pod_ui_talk_over(&U, 1100);
    CHECK(top()->view == POD_V_AGENT);
    fresh();   // and on a Recap
    to_agent(0, 2);
    CHECK(top()->view == POD_V_RECAP);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_VOICE_BEGIN);
    pod_ui_talk_over(&U, 1100);
    CHECK(top()->view == POD_V_RECAP);
}

// ---- v3 gestures -------------------------------------------------------------------------------------------

// Six tabs: Overview has two pages.
static void fresh6(void) {
    fresh();
    static const char *x[] = {"a1", "a2", "a3"};
    const char *const *ids[6] = {x, x, x, x, x, x};
    uint8_t cnt[6] = {3, 3, 3, 3, 3, 3};
    cable_swarm_t it[6] = {{"s1", "T1", 3, 3}, {"s2", "T2", 3, 3}, {"s3", "T3", 3, 3}, {"s4", "T4", 3, 3}, {"s5", "T5", 3, 3}, {"s6", "T6", 3, 3}};
    pod_model_swarms(&U.model, it, ids, cnt, 6, "s1", NULL, 0);
}
static void swipe(int x0, int y0, int x1, int y1, uint32_t t) {
    t_(true, x0, y0, t);
    t_(true, (x0 + x1) / 2, (y0 + y1) / 2, t + 40);
    t_(false, x1, y1, t + 80);
}

// Pets Inbox: a sideways swipe either way goes back; a vertical drag scrolls and stays.
// Pets Inbox: a sideways swipe either way goes back; a swipe up goes back unless it scrolled rows.
static void inbox_swipe_goes_back(void) {
    for (int k = 0; k < 4; k++) {
        fresh();
        if (k >= 2) to_agent(0, 0);
        act(POD_A_INBOX, 0);
        CHECK(top()->view == POD_V_INBOX && U.nav.depth == (k >= 2 ? 4 : 2));
        render(1000);
        if (k % 2 == 0) swipe(560, 300, 200, 310, 1000); else swipe(200, 300, 560, 310, 1000);
        if (k < 2) CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
        else CHECK(U.nav.depth == 3 && top()->view == POD_V_AGENT);
    }
    // a swipe up with nothing to scroll goes back; a swipe down from the top edge does nothing (the Inbox is already open)
    fresh();
    act(POD_A_INBOX, 0);
    render(1000);
    int d0 = U.nav.depth;
    swipe(360, 710, 360, 450, 1000);
    CHECK(U.nav.depth == d0 - 1);
    fresh();
    act(POD_A_INBOX, 0);
    render(1000);
    t_(true, 360, 20, 1000);
    t_(true, 360, 70, 1050);
    t_(false, 360, 110, 1100);
    CHECK(U.nav.depth == 2 && top()->view == POD_V_INBOX);
    fresh();   // too short (59 px) and too steep: nothing
    act(POD_A_INBOX, 0);
    render(1000);
    int depth = U.nav.depth;
    swipe(400, 300, 341, 305, 1000);
    CHECK(U.nav.depth == depth);
    swipe(400, 300, 300, 420, 2000);
    CHECK(U.nav.depth == depth && top()->view == POD_V_INBOX);
    // a list that scrolls: the swipe up scrolls its rows and does not go back
    for (int i = 0; i < 8; i++) {
        char id[8], nm[8];
        snprintf(id, sizeof id, "u%d", i);
        snprintf(nm, sizeof nm, "n%d", i);
        pod_model_unread_add(&U.model, id, nm, "A finished turn with a message long enough to wrap over a few lines in the inbox list view.", 40, 900);
    }
    render(3000);
    int before = top()->scroll;
    swipe(360, 600, 360, 150, 3000);
    CHECK(U.nav.depth == depth && top()->view == POD_V_INBOX && top()->scroll > before);
    // pushed past its end (already at the last row): a swipe up that moves no row goes back
    render(3500);
    for (int i = 0; i < 20 && top()->scroll < pod_scroll_max(&U.nav, &U.model); i++) swipe(360, 600, 360, 150, 3500 + 200 * (uint32_t)i);
    CHECK(U.nav.depth == depth && top()->scroll == pod_scroll_max(&U.nav, &U.model));
    swipe(360, 600, 360, 150, 5000);
    CHECK(U.nav.depth == depth - 1);
}

// Pets never draws a TAB frame (so Recent is never a tab there): a swipe on one does nothing.
static void recent_swipe_steps_tabs(void) {
    fresh();
    to_tab(0);
    render(1000);
    int depth = U.nav.depth;
    swipe(560, 300, 200, 310, 1000);
    CHECK(U.nav.depth == depth && top()->view == POD_V_TAB && top()->tab == 0);
    fresh();
    act(POD_A_OPEN_TAB, POD_TAB_RECENT);
    render(1000);
    depth = U.nav.depth;
    swipe(360, 600, 360, 150, 1000);   // a vertical drag does nothing on a TAB frame in Pets
    CHECK(U.nav.depth == depth && top()->view == POD_V_TAB && top()->tab == POD_TAB_RECENT);
}

static void overview_pages(void) {   // Home pages by tab: the frame's scroll is the tab index
    fresh6();
    pod_model_question_close(&U.model, "a4");   // no notice, so no Notices card: the pages are the tabs (home_notices_pages has the card)
    calm(); pod_model_turn(&U.model, "a4", "done", NULL, 0, 31);   // and nobody works: no Working card either
    render(1000);
    CHECK(top()->view == POD_V_TABS && U.nav.depth == 1 && pod_tabs_pages_of(&U.nav, &U.model) == 6 && top()->scroll == 0);
    swipe(600, 300, 200, 310, 1000);
    CHECK(top()->scroll == 1);
    CHECK(pod_ui_wake_ms(&U, 1200) > 16);
    render(1300);
    for (int i = 0; i < 6; i++) swipe(600, 300, 200, 310, 2000 + 200 * (uint32_t)i);   // past the last tab: stays
    CHECK(top()->scroll == 5);
    swipe(200, 300, 600, 310, 4000);
    CHECK(top()->scroll == 4);
    for (int i = 0; i < 6; i++) swipe(200, 300, 600, 310, 5000 + 200 * (uint32_t)i);   // before the first tab: stays
    CHECK(top()->scroll == 0);
    // A vertical drag leaves the page alone, and nothing animates.
    swipe(360, 250, 360, 310, 7000);   // 60 px: under the Inbox swipe's 80
    swipe(360, 450, 360, 250, 8000);   // up: nothing (Home is home)
    CHECK(top()->scroll == 0 && pod_ui_wake_ms(&U, 9000) > 16 && sc_events == 0 && U.nav.depth == 1);
}

// home_pages: 3 tabs, two left swipes -> scroll 2, a third stays at 2.
static void home_pages(void) {
    fresh();
    pod_model_question_close(&U.model, "a4");   // no notice: no Notices card
    calm(); pod_model_turn(&U.model, "a4", "done", NULL, 0, 31);   // and nobody works: no Working card either
    static const char *x[] = {"a1", "a2", "a3"};
    const char *const *ids[3] = {x, x, x};
    uint8_t cnt[3] = {3, 3, 3};
    cable_swarm_t it[3] = {{"s1", "T1", 3, 3}, {"s2", "T2", 3, 3}, {"s3", "T3", 3, 3}};
    pod_model_swarms(&U.model, it, ids, cnt, 3, "s1", NULL, 0);
    render(1000);
    swipe(600, 300, 200, 310, 1000);
    swipe(600, 300, 200, 310, 1200);
    CHECK(top()->scroll == 2);
    swipe(600, 300, 200, 310, 1400);
    CHECK(top()->scroll == 2 && U.nav.depth == 1);
}

// Pets: a swipe up (>= 80 px, vertical dominant) from anywhere on the room is Home; the Inbox goes back only when the swipe
// did not scroll its rows; no bottom-zone back any more.
static void bottom_up_goes_back(void) {
    for (int k = 0; k < 3; k++) {
        fresh();
        if (k == 0) to_agent(0, 0);
        else if (k == 1) to_agent(0, 2);   // Recap
        else act(POD_A_INBOX, 0);          // not scrollable: goes back one level
        static const pod_view_t want[] = {POD_V_AGENT, POD_V_RECAP, POD_V_INBOX};
        CHECK(top()->view == want[k]);
        render(1000);
        int depth = U.nav.depth, y0 = 690;
        t_(true, 360, y0, 1000);
        t_(true, 360, y0 - 50, 1040);
        CHECK(U.nav.depth == depth);   // nothing until the lift
        t_(false, 360, y0 - 120, 1080);
        CHECK(U.nav.depth == (k == 2 ? depth - 1 : 1));
        if (k == 1) CHECK(sc_events == 0);
    }
    // 79 px is not enough.
    fresh();
    to_agent(0, 0);
    render(1000);
    swipe(360, 690, 360, 611, 1000);
    CHECK(U.nav.depth == 3);
    // Talk: no home (the swipe does not leave the recording); the root: nothing.
    fresh();
    to_agent(0, 0);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_VOICE_BEGIN);
    render(1600);
    int d = U.nav.depth;
    swipe(360, 690, 360, 500, 2000);
    CHECK(U.nav.depth == d && top()->view == POD_V_TALK);
    fresh();
    render(1000);
    swipe(360, 690, 360, 500, 1000);
    CHECK(U.nav.depth == 1);
}

// swipe_up_home: a swipe up that STARTS in the bottom zone (y >= 620) is Home; one that starts above scrolls the host's pane and never goes Home.
static void swipe_up_home(void) {
    for (int k = 0; k < 2; k++) {   // Agent, Recap
        fresh();
        to_agent(0, k ? 2 : 0);
        render(1000);
        CHECK(U.nav.depth == 3);
        swipe(360, 700, 360, 560, 1000);   // from y 700: Home, no host scroll
        CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS && sc_events == 0);
        fresh();
        to_agent(0, k ? 2 : 0);
        render(1000);
        swipe(360, POD_BOTTOM_Y, 360, POD_BOTTOM_Y - 100, 1000);   // exactly on the zone's edge
        CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
        fresh();
        to_agent(0, k ? 2 : 0);
        render(1000);
        swipe(360, POD_BOTTOM_Y - 1, 360, POD_BOTTOM_Y - 150, 1000);   // one pixel above: the terminal scrolls
        CHECK(U.nav.depth == 3 && sc_events > 0);
        for (int from = 300; from <= 500; from += 100) {   // mid-screen up: host scroll, never Home, the screen stays
            fresh();
            to_agent(0, k ? 2 : 0);
            render(1000);
            swipe(360, from, 360, from - 200, 1000);
            CHECK(U.nav.depth == 3 && top()->view == (k ? POD_V_RECAP : POD_V_AGENT) && sc_events > 0);
        }
        fresh();   // mid-screen down: host scroll too
        to_agent(0, k ? 2 : 0);
        render(1000);
        swipe(360, 250, 360, 450, 1000);
        CHECK(U.nav.depth == 3 && sc_events > 0);
        fresh();   // up from the top band: nothing but a (synthetic) drag there
        to_agent(0, k ? 2 : 0);
        render(1000);
        swipe(360, 40, 360, -50, 1000);
        CHECK(U.nav.depth == 3);
    }
    // slanted (|dy| < 1.5 |dx|) from the bottom zone: not Home
    fresh();
    to_agent(0, 0);
    render(1000);
    swipe(300, 680, 400, 550, 1000);
    CHECK(U.nav.depth == 3);
}

// down_from_top_notices (y 40) and down_mid_is_nothing (y 300); not on Talk or the Inbox.
static void down_from_top_notices(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    swipe(360, 40, 360, 160, 1000);
    CHECK(U.nav.depth == 4 && top()->view == POD_V_INBOX);
}
static void down_mid_is_nothing(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    swipe(360, 300, 360, 420, 1000);
    CHECK(U.nav.depth == 3 && top()->view == POD_V_AGENT && sc_events > 0);   // a mid-screen drag scrolls the host pane, no nav change
    fresh();   // Home too
    render(1000);
    swipe(360, 300, 360, 420, 1000);
    CHECK(U.nav.depth == 1);
}

// A finished agent's RECAP frame (the Story, drawn at once, no collapsed state and no tap-to-open): a vertical drag in the middle scrolls the
// host's terminal pane (begin + move + end), exactly as on the Agent room, and never changes the nav. Only a recap longer than its bubble
// scrolls on the device, and only from inside the bubble.
static void recap_and_agent_host_scroll(void) {
    for (int k = 0; k < 2; k++) {   // 0: AGENT (a1 working), 1: RECAP (a3 done)
        const pod_view_t want = k ? POD_V_RECAP : POD_V_AGENT;
        for (int dir = -1; dir <= 1; dir += 2) {
            fresh();
            to_agent(0, k ? 2 : 0);
            render(1000);
            CHECK(top()->view == want && U.nav.depth == 3);
            const int y0 = dir < 0 ? 520 : 200;
            swipe(360, y0, 360, y0 + dir * 200, 1200);
            CHECK(sc_down >= 1 && sc_move >= 1 && sc_up == 1);
            CHECK(U.nav.depth == 3 && top()->view == want && top()->scroll == 0);
        }
        // a long drag in several moves still ends with one UP
        fresh();
        to_agent(0, k ? 2 : 0);
        render(1000);
        t_(true, 360, 500, 1200);
        for (int i = 1; i <= 6; i++) t_(true, 360, 500 - i * 50, 1200 + (uint32_t)i * 20);
        t_(false, 360, 200, 1400);
        CHECK(sc_down == 1 && sc_move >= 2 && sc_up == 1 && U.nav.depth == 3 && top()->view == want);
    }
    // a long recap scrolls its own bubble (recap_drag_scrolls_the_bubble); a drag that starts below it still reaches the host
    fresh();
    static char big[2400];
    big[0] = 0;
    for (int i = 0; i < 40; i++) strcat(big, "Edited a file and ran the tests again. ");
    pod_model_recap(&U.model, "a3", big, false);
    to_agent(0, 2);
    render(1000);
    CHECK(pod_scroll_pitch(&U.nav) == 0 && pod_scroll_max(&U.nav, &U.model) == 0);
    swipe(360, 600, 360, 150, 1200);
    CHECK(sc_down >= 1 && sc_move >= 1 && sc_up == 1 && top()->scroll == 0 && U.nav.depth == 3 && top()->view == POD_V_RECAP);
    // from the bottom zone a swipe up is Home, with no host scroll
    fresh();
    to_agent(0, 2);
    render(1000);
    swipe(360, 700, 360, 450, 1200);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS && sc_events == 0);
}

// A Pets RECAP frame has no hit: a tap on it talks to its agent (no tap-to-open, no close), and it read the entry when it opened.
static void recap_has_no_tap_and_reads(void) {
    fresh();
    pod_model_unread_add(&U.model, "a3", "Gamma", "It works.", 20, 21);
    to_agent(0, 2);
    CHECK(top()->view == POD_V_RECAP && U.model.unread_count == 0);
    render(1000);
    CHECK(U.frame.hit_count == 0 || !find(POD_A_NONE));
    pod_out_t t = tap_(360, 400, 1000);
    CHECK(t.fx == POD_FX_VOICE_BEGIN && !strcmp(t.agent, "a3") && top()->view == POD_V_TALK);
    // Notices: a row opens the agent on its recap, read
    fresh();
    pod_model_unread_add(&U.model, "a3", "Gamma", "It works.", 20, 21);
    act(POD_A_INBOX, 0);
    render(1000);
    const pod_hit_t *h = find(POD_A_OPEN_NOTIF);
    CHECK(h);
    pod_out_t o = tap_(h->x + h->w / 2, h->y + h->h / 2, 1000);
    CHECK(o.fx == POD_FX_AGENT_OPEN && top()->view == POD_V_RECAP && !strcmp(top()->agent, "a3") && U.model.unread_count == 0);
}

// A recap longer than its bubble: 40 sentences wrap past 16 rows, so the bubble's hit carries (16 - 8) * 46 = 368 px.
static const char *long_text(const char *sentence)
{
    static char t[2400];
    t[0] = 0;
    for (int i = 0; i < 40; i++) strcat(t, sentence);
    return t;
}
// a3 done with a long recap, its Recap open and drawn at offset 0.
static void long_a3(void)
{
    fresh();
    pod_model_recap(&U.model, "a3", long_text("Edited a file and ran the tests again. "), false);
    to_agent(0, 2);
    render(1000);
}
// One contact: DOWN at y0, one MOVE to y1, the lift there.
static void bubble_drag(int y0, int y1, uint32_t t)
{
    t_(true, 360, y0, t);
    t_(true, 360, y1, t + 20);
    t_(false, 360, y1, t + 40);
}

// A vertical drag that starts inside a long recap's bubble moves its text 1:1 within 0 .. the end, and the host's terminal hears nothing.
static void recap_drag_scrolls_the_bubble(void)
{
    long_a3();
    const pod_hit_t *h = find(POD_A_RECAP_TEXT);
    CHECK(h && h->x == 60 && h->y == 78 && h->w == 600 && h->h == 424 && h->arg == 368);
    t_(true, 360, 400, 1200);
    t_(true, 360, 380, 1220);   // within the slop
    CHECK(top()->scroll == 0 && sc_events == 0);
    t_(true, 360, 300, 1240);
    CHECK(top()->scroll == 100 && sc_events == 0);
    t_(true, 360, 350, 1260);
    CHECK(top()->scroll == 50 && sc_events == 0);
    t_(false, 360, 350, 1280);
    CHECK(top()->scroll == 50 && sc_events == 0 && U.nav.depth == 3 && top()->view == POD_V_RECAP);
    // the ends: past the last row it stays there, past the first at 0, and still nothing reaches the host
    bubble_drag(500, 80, 1400);
    CHECK(top()->scroll == 368);
    bubble_drag(500, 100, 1600);
    CHECK(top()->scroll == 368);
    bubble_drag(100, 500, 1800);
    CHECK(top()->scroll == 0);
    bubble_drag(100, 400, 2000);
    CHECK(top()->scroll == 0 && sc_events == 0 && U.nav.depth == 3 && top()->view == POD_V_RECAP);
    // a drag that starts below the bubble scrolls the host and leaves the text where it was
    bubble_drag(400, 200, 2200);
    CHECK(top()->scroll == 200 && sc_events == 0);
    swipe(360, 600, 360, 540, 2400);
    CHECK(sc_down >= 1 && sc_up == 1 && top()->scroll == 200);
    // a frame whose place lies past its text's end: the view draws the end,
    // and a drag starts from there, with no dead travel first
    long_a3();
    U.nav.stack[2].scroll = 1000;
    render(1200);
    bubble_drag(300, 350, 1220);
    CHECK(top()->scroll == 368 - 50 && sc_events == 0);
    // a tap inside the bubble still talks to the agent
    long_a3();
    pod_out_t o = tap_(360, 300, 1200);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a3") && top()->view == POD_V_TALK);
}

// A Recap opened again, or reached by a sideways swipe, starts at row 1; a new text of the agent on screen does too (A2).
static void recap_drag_starts_again(void)
{
    long_a3();
    bubble_drag(400, 200, 1200);
    CHECK(top()->scroll == 200);
    act(POD_A_PANES, 0);
    to_agent(0, 2);
    render(1400);
    CHECK(!strcmp(top()->agent, "a3") && top()->view == POD_V_RECAP && top()->scroll == 0);
    // Review Focus 1: a sideways swipe that starts inside the bubble steps panes and never scrolls the text
    bubble_drag(400, 200, 1600);
    CHECK(top()->scroll == 200);
    t_(true, 500, 300, 1800);
    t_(true, 320, 300, 1840);
    CHECK(!strcmp(top()->agent, "a3") && top()->scroll == 200 && sc_events == 0);
    t_(false, 140, 300, 1880);
    CHECK(U.nav.depth == 3 && strcmp(top()->agent, "a3"));   // NEXT
    render(2000);
    swipe(140, 300, 500, 300, 2200);   // PREV
    render(2400);
    CHECK(!strcmp(top()->agent, "a3") && top()->view == POD_V_RECAP && top()->scroll == 0 && sc_events == 0);
    // A2: another long text of a3 while its Recap is open
    bubble_drag(400, 200, 2600);
    CHECK(top()->scroll == 200);
    pod_ui_recap(&U, "a3", long_text("Fixed the build and pushed the branch. "), false);
    render(2800);
    CHECK(top()->scroll == 0);
}

// A new text under the finger (decision 2): back to row 1, and the rest of that contact moves nothing. The nav moving under the drag
// (Review Focus 2): its later moves never scroll the screen that came up, above all not Home's page.
static void recap_drag_under_changes(void)
{
    long_a3();
    t_(true, 360, 400, 1200);
    t_(true, 360, 300, 1220);
    CHECK(top()->scroll == 100);
    pod_ui_recap(&U, "a3", long_text("Fixed the build and pushed the branch. "), false);
    render(1240);
    CHECK(top()->scroll == 0);
    t_(true, 360, 250, 1260);
    t_(true, 360, 200, 1280);
    t_(false, 360, 200, 1300);
    CHECK(top()->scroll == 0 && sc_events == 0);
    // ... also when the drag had not moved the text yet (still at row 1, the reset leaves the offset as it was), and when the finger
    // had not yet left the tap slop
    for (int k = 0; k < 2; k++) {
        long_a3();
        t_(true, 360, 300, 1200);
        t_(true, 360, k ? 305 : 360, 1220);   // 0: a drag down at row 1, nothing to move; 1: within the slop
        CHECK(top()->scroll == 0);
        pod_ui_recap(&U, "a3", long_text("Fixed the build and pushed the branch. "), false);
        render(1240);
        CHECK(top()->scroll == 0 && find(POD_A_RECAP_TEXT));
        t_(true, 360, 250, 1260);
        t_(true, 360, 200, 1280);
        t_(false, 360, 200, 1300);
        CHECK(top()->scroll == 0 && sc_events == 0 && !strcmp(top()->agent, "a3") && top()->view == POD_V_RECAP);
    }
    // ... and the contact stays a drag: a finger that left the slop up the bubble and then went sideways steps no pane, as with the same text
    for (int k = 0; k < 2; k++) {
        long_a3();
        t_(true, 360, 300, 1200);
        t_(true, 360, 305, 1220);   // within the slop
        if (k) {
            pod_ui_recap(&U, "a3", long_text("Fixed the build and pushed the branch. "), false);
            render(1230);
        }
        t_(true, 360, 230, 1240);   // up the bubble, past the slop
        t_(true, 180, 250, 1260);   // then sideways, wide of the DOWN
        t_(false, 180, 250, 1280);
        CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a3") && top()->view == POD_V_RECAP && sc_events == 0);
        CHECK(top()->scroll == (k ? 0 : 50));
    }
    // The frame moved to another agent's long recap under the finger (pod_nav_sync seats an app's room on the agent now at its place):
    // the rest of the contact scrolls neither text, even from row 1.
    long_a3();
    pod_model_recap(&U.model, "a2", long_text("Read the logs and found nothing new. "), false);
    t_(true, 360, 400, 1200);
    t_(true, 360, 395, 1220);   // within the slop
    snprintf(U.nav.stack[2].agent, sizeof U.nav.stack[2].agent, "a2");
    U.nav.stack[2].scroll = 0;
    render(1230);
    CHECK(top()->view == POD_V_RECAP && find(POD_A_RECAP_TEXT) && find(POD_A_RECAP_TEXT)->arg == 368);
    t_(true, 360, 300, 1240);
    t_(true, 360, 250, 1260);
    t_(false, 360, 250, 1280);
    CHECK(!strcmp(top()->agent, "a2") && top()->scroll == 0 && sc_events == 0);
    long_a3();
    t_(true, 360, 400, 1200);
    t_(true, 360, 300, 1220);
    CHECK(top()->scroll == 100);
    pod_nav_act(&U.nav, &U.model, POD_A_TABS, 0, 1230);
    CHECK(U.nav.depth == 1);
    const int16_t home = U.nav.stack[0].scroll;
    t_(true, 360, 200, 1240);
    t_(true, 360, 100, 1260);
    t_(false, 360, 100, 1280);
    CHECK(U.nav.depth == 1 && U.nav.stack[0].scroll == home && sc_events == 0);
}

// a1's room opened from Home's Working card, its turn then done with a long recap (the room turns to Recap) scrolled to 200; Notices over
// it and a2's Recap over that, drawn (Home, a1, Notices, a2: the stack's 4 frames). `news` runs there; Back twice to a1's Recap, drawn:
// its place.
static int16_t place_after_back(void (*news)(void))
{
    fresh();
    pod_model_unread_add(&U.model, "a2", "Beta", "Looked at the logs.", 20, 21);
    U.nav.stack[0].scroll = POD_HOME_WORKING;
    act(POD_A_FOLLOW, 0);
    CHECK(U.nav.depth == 2 && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1"));
    pod_ui_turn(&U, "a1", "done", NULL, 0, 30);
    pod_ui_recap(&U, "a1", long_text("Edited a file and ran the tests again. "), false);
    CHECK(top()->view == POD_V_RECAP);
    render(1000);
    bubble_drag(400, 200, 1200);
    CHECK(top()->scroll == 200);
    act(POD_A_INBOX, 0);
    render(1400);
    const pod_hit_t *h = find(POD_A_OPEN_NOTIF);
    CHECK(h);
    tap_(h->x + h->w / 2, h->y + h->h / 2, 1400);
    CHECK(U.nav.depth == 4 && top()->view == POD_V_RECAP && !strcmp(top()->agent, "a2"));
    render(1600);
    news();
    render(1800);
    act(POD_A_BACK, 0);
    act(POD_A_BACK, 0);
    CHECK(U.nav.depth == 2 && top()->view == POD_V_RECAP && !strcmp(top()->agent, "a1"));
    render(2000);
    return top()->scroll;
}
static void a1_new_text(void) { pod_ui_recap(&U, "a1", long_text("Fixed the build and pushed the branch. "), false); }
// pro_app's pair for one summary: the short recap, then the full one that wins (R6); here the same summary again, then its restore.
static void a1_same_text(void)
{
    pod_ui_recap(&U, "a1", "Edited a file.", false);
    pod_ui_recap(&U, "a1", long_text("Edited a file and ran the tests again. "), false);
    pod_ui_recap(&U, "a1", long_text("Edited a file and ran the tests again. "), true);
}
static void a2_new_text(void) { pod_ui_recap(&U, "a2", long_text("Read the logs and found nothing new. "), false); }

// A new text of an agent whose Recap lies under other screens starts it again at row 1 too (PM 2026-12-08), even when another agent's
// Recap was drawn since; the same text again, or another agent's new one, leaves its place (Q1).
static void recap_hidden_new_text(void)
{
    CHECK(place_after_back(a1_new_text) == 0);
    CHECK(place_after_back(a1_same_text) == 200);
    CHECK(place_after_back(a2_new_text) == 200);
}

// A3: a recap of 8 rows or fewer has no bubble hit; a drag inside its bubble scrolls the host's terminal as before.
static void recap_short_drag_is_the_hosts(void)
{
    fresh();
    to_agent(0, 2);
    render(1000);
    CHECK(!find(POD_A_RECAP_TEXT));
    swipe(360, 300, 360, 200, 1200);
    CHECK(sc_down >= 1 && sc_up == 1 && top()->scroll == 0 && top()->view == POD_V_RECAP);
}

// An agent open on screen that leaves the roster lands on Home (depth 1), not on the invisible TAB frame.
static void room_agent_gone_lands_home(void) {
    fresh();
    to_agent(0, 0);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a1"));
    static const pod_roster_row_t rows[] = {{"a2", "Beta", "codex", "mac", NULL, 0}, {"a3", "Gamma", "gemini", "box", NULL, 0}, {"a4", "Delta", "claude", "box", NULL, 0}};
    pod_ui_roster(&U, rows, 3);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
}

// Pets: no toast over Home or Notices; the unread entry and the beep (notify's true) stay.
static void no_toast_on_home_pets(void) {
    fresh();
    CHECK(pod_ui_notify(&U, "a3", POD_TIER_ALERT, true, 1000));   // on Home
    render(1000);
    CHECK(!U.frame.banner && !U.ban_on && !find(POD_A_BANNER) && pod_model_unread_find(&U.model, "a3"));
    fresh();
    act(POD_A_INBOX, 0);   // on Notices
    CHECK(pod_ui_notify(&U, "a3", POD_TIER_ALERT, true, 1000));
    render(1000);
    CHECK(!U.frame.banner && !U.ban_on && !find(POD_A_BANNER) && pod_model_unread_find(&U.model, "a3"));
}
// ---- the window's selected tab moves the device (Pets) ----
static pod_out_t sw_select(const char *sel) {
    static cable_swarm_members_t mem;
    memset(&mem, 0, sizeof mem);
    mem.count[0] = 3; strcpy(mem.id[0][0], "a1"); strcpy(mem.id[0][1], "a2"); strcpy(mem.id[0][2], "a3");
    mem.count[1] = 1; strcpy(mem.id[1][0], "a4");
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 1, 1}};
    return pod_ui_swarms(&U, it, 2, &mem, sel, NULL, 0);
}
static void selected_tab_follows(void) {
    // In a room of tab 0, the window selects tab 1: tab 1's first agent, device-local, sideways stays in tab 1.
    fresh();
    sw_select("s1");                                   // the first frame only records it
    to_agent(0, 1);
    CHECK(top()->view != POD_V_TABS && !strcmp(top()->agent, "a2"));
    pod_out_t o = sw_select("s1");                     // unchanged: nothing
    CHECK(o.fx == POD_FX_NONE && !strcmp(top()->agent, "a2"));
    o = sw_select("s2");
    CHECK(o.fx == POD_FX_NONE);                        // no agent.open: the app made the change
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a4") && !strcmp(top()->tab_id, "s2") && U.nav.stack[1].tab == 1);
    CHECK(U.nav.stack[0].view == POD_V_TABS && U.nav.stack[0].scroll == 1);
    act(POD_A_TABS, 0);                                // swipe up lands on tab 1's card
    CHECK(U.nav.depth == 1 && U.nav.stack[0].scroll == 1);
    // The agent already in the new tab: the same agent, the tab updated, sideways inside the new tab.
    fresh();
    sw_select("s2");
    pod_nav_act(&U.nav, &U.model, POD_A_OPEN_TAB, 1, 0);
    act(POD_A_OPEN_AGENT, 0);
    CHECK(!strcmp(top()->agent, "a4") && !strcmp(top()->tab_id, "s2"));
    sw_select("s1");                                   // a4 is not in s1: moves to s1's first
    CHECK(!strcmp(top()->agent, "a1") && !strcmp(top()->tab_id, "s1"));
    // member of the new tab: stays, frames updated (a2 opened over tab s2? simulate via Recent-less stack edit)
    fresh();
    sw_select("s2");
    to_agent(0, 1);                                    // a2 in tab 0, window on s2 (opened from the device)
    CHECK(!strcmp(top()->agent, "a2") && !strcmp(top()->tab_id, "s1"));
    U.nav.stack[1].tab = U.nav.stack[2].tab = 1; strcpy(U.nav.stack[1].tab_id, "s2"); strcpy(U.nav.stack[2].tab_id, "s2");   // as if the frames were stale
    sw_select("s1");                                   // a2 is a member of s1: same agent, tab frames now s1
    CHECK(!strcmp(top()->agent, "a2") && !strcmp(top()->tab_id, "s1") && U.nav.stack[1].tab == 0 && !strcmp(U.nav.stack[1].tab_id, "s1"));
    CHECK(U.nav.stack[0].scroll == 0);
    // On Home the card follows; on Notices and in Talk nothing moves.
    fresh();
    sw_select("s1");
    CHECK(U.nav.depth == 1 && U.nav.stack[0].scroll == 0);
    sw_select("s2");
    CHECK(U.nav.depth == 1 && U.nav.stack[0].scroll == 1);
    act(POD_A_INBOX, 0);
    sw_select("s1");
    CHECK(top()->view == POD_V_INBOX && U.nav.stack[0].scroll == 1);
    fresh();
    sw_select("s1");
    to_agent(0, 0);
    act(POD_A_TALK, 0);
    CHECK(top()->view == POD_V_TALK);
    sw_select("s2");
    CHECK(top()->view == POD_V_TALK && !strcmp(top()->agent, "a1"));
    // A contact down: nothing; the update: nothing.
    fresh();
    sw_select("s1");
    to_agent(0, 0);
    U.down = true;
    sw_select("s2");
    CHECK(!strcmp(top()->agent, "a1"));
    U.down = false;
    U.ota = true;
    sw_select("s1"); sw_select("s2");
    CHECK(!strcmp(top()->agent, "a1"));
    U.ota = false;
    // The selection leaves the model's tabs (hidden window tab), or the new tab has no agents: the room stays.
    fresh();
    sw_select("s1");
    to_agent(0, 0);
    sw_select("zz");
    CHECK(!strcmp(top()->agent, "a1"));
    // Order: the selection changes, then the host focuses an agent: the focused agent. Focus then the same selection: no bounce.
    fresh();
    sw_select("s1");
    to_agent(0, 0);
    sw_select("s2");
    CHECK(!strcmp(top()->agent, "a4"));
    pod_ui_focus(&U, "a3", 5000);
    CHECK(!strcmp(top()->agent, "a3") && !strcmp(top()->tab_id, "s1"));
    fresh();
    sw_select("s1");
    to_agent(0, 0);
    pod_ui_focus(&U, "a4", 5000);                      // the app selected s2 and focused a4; the focus arrives first
    CHECK(!strcmp(top()->agent, "a4"));
    U.model.clock_ms = 5100;
    sw_select("s2");
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a4"));
    sw_select("s2");
    CHECK(!strcmp(top()->agent, "a4"));
    // After the echo window a selected-tab change follows again, and an old focus never blocks it once the clock wraps.
    fresh();
    sw_select("s1");
    to_agent(0, 0);
    pod_ui_focus(&U, "a3", 5000);
    CHECK(!strcmp(top()->agent, "a3"));
    U.model.clock_ms = 5000 + POD_FOLLOW_ECHO_MS;
    sw_select("s2");
    CHECK(!strcmp(top()->agent, "a4") && !U.followed);
    fresh();
    sw_select("s1");
    to_agent(0, 0);
    pod_ui_focus(&U, "a3", 5000);
    U.model.clock_ms = 5000u + 0x80000000u + 100u;   // ~24.8 days later: a signed difference would read as "just now"
    sw_select("s2");
    CHECK(!strcmp(top()->agent, "a4"));
    // A new link only records the first frame.
    fresh();
    sw_select("s1");
    pod_ui_link(&U, false);
    pod_ui_link(&U, true);
    to_agent(0, 0);
    sw_select("s2");
    CHECK(!strcmp(top()->agent, "a1"));
}
// ---- the start ----
static void feed_pets(void) {   // a fresh Pets glue with no model yet
    pod_ui_init(&U);
    pod_ui_scroll_sink(&U, sink, NULL, false);
}
static pod_out_t feed_swarms(int n0) {
    static cable_swarm_members_t mem;
    memset(&mem, 0, sizeof mem);
    mem.count[0] = (uint8_t)n0;
    strcpy(mem.id[0][0], "a"); strcpy(mem.id[0][1], "b");
    mem.count[1] = 1;
    strcpy(mem.id[1][0], "c");
    cable_swarm_t it[2] = {{"s1", "Build", 2, 2}, {"s2", "Docs", 1, 1}};
    return pod_ui_swarms(&U, it, 2, &mem, "s1", NULL, 0);
}
static void feed_roster(void) {
    static const pod_roster_row_t rows[] = {{"a", "Alpha", "claude", "mac", NULL, 0}, {"b", "Beta", "codex", "mac", NULL, 0}, {"c", "Gamma", "claude", "box", NULL, 0}};
    pod_ui_roster(&U, rows, 3);
}
static int starts;
static void model_changed(void) {   // what pro_app's settle does
    if (pod_ui_start(&U, 2000)) starts++;
}
static void start_enters_first_tab(void) {
    feed_pets();
    starts = 0;
    pod_ui_link(&U, true);
    model_changed();
    CHECK(U.nav.depth == 1 && starts == 0);   // nothing to enter yet
    feed_roster();
    model_changed();
    CHECK(U.nav.depth == 1 && starts == 0);   // no swarms of this link yet
    feed_swarms(2);
    model_changed();
    CHECK(starts == 1 && U.nav.depth == 3 && !strcmp(top()->agent, "a") && (top()->view == POD_V_AGENT || top()->view == POD_V_RECAP));
    CHECK(U.nav.stack[1].view == POD_V_TAB && U.nav.stack[1].tab == 0);
    act(POD_A_TABS, 0);                        // the user goes Home: a second model change does not re-run the start
    feed_swarms(2);
    model_changed();
    CHECK(starts == 1 && U.nav.depth == 1);
    // A glue that never saw a link-up never starts.
    pod_ui_init(&U);
    feed_roster(); feed_swarms(2);
    model_changed();
    CHECK(U.nav.depth == 1);
}
static void start_then_focus(void) {
    feed_pets();
    starts = 0;
    pod_ui_link(&U, true);
    feed_roster(); feed_swarms(2);
    model_changed();
    CHECK(starts == 1 && !strcmp(top()->agent, "a"));
    pod_ui_focus(&U, "b", 5000);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "b"));
    model_changed();
    CHECK(starts == 1 && !strcmp(top()->agent, "b"));
    // and a focus first: the start never overrides it
    feed_pets();
    starts = 0;
    pod_ui_link(&U, true);
    feed_roster();
    pod_ui_focus(&U, "c", 5000);
    feed_swarms(2);
    model_changed();
    CHECK(starts == 0 && !strcmp(top()->agent, "c"));
}
// A new link starts over from the new link's swarms, never from the previous link's retained roster.
static void start_after_relink(void) {
    feed_pets();
    starts = 0;
    pod_ui_link(&U, true);
    feed_roster(); feed_swarms(2);
    model_changed();
    CHECK(starts == 1);
    act(POD_A_TABS, 0);       // on Home when the link drops
    pod_ui_link(&U, false);
    pod_ui_link(&U, true);
    model_changed();
    CHECK(starts == 1 && U.nav.depth == 1 && !U.started);   // the retained roster and swarms are the last link's: wait
    feed_swarms(2);
    model_changed();
    CHECK(starts == 2 && U.nav.depth == 3);
    pod_ui_link(&U, true);    // a second link-up with no drop in between is not a new link
    CHECK(U.started);
}
// A drop that closed a room for Home: the person was somewhere, so the next link's swarms do not start (the start never
// reopens a room on a relink); a later feed does not either.
static void start_never_yanks(void) {
    feed_pets();
    starts = 0;
    pod_ui_link(&U, true);
    feed_roster(); feed_swarms(2);
    model_changed();
    CHECK(starts == 1 && U.nav.depth == 3);
    pod_ui_link(&U, false);                   // the room closes to Home
    pod_ui_link(&U, true);
    feed_swarms(2);
    model_changed();
    CHECK(starts == 1 && U.nav.depth == 1 && U.started);
    feed_swarms(2);
    model_changed();
    feed_roster();
    model_changed();
    CHECK(starts == 1 && U.nav.depth == 1);
    // A drop on Home, then a room opened while unlinked (a card's Open): the next link's swarms end the start there; Home
    // afterwards and a later feed do not start.
    feed_pets();
    starts = 0;
    pod_ui_link(&U, true);
    feed_roster(); feed_swarms(2);
    model_changed();
    act(POD_A_TABS, 0);
    pod_ui_link(&U, false);
    pod_ui_focus(&U, "c", 1000);
    pod_ui_link(&U, true);
    feed_swarms(2);
    model_changed();
    CHECK(starts == 1 && !strcmp(top()->agent, "c") && U.started);
    act(POD_A_TABS, 0);
    feed_swarms(2);
    model_changed();
    CHECK(starts == 1 && U.nav.depth == 1);
    // A touch on Home before the model arrives (a tap on nothing) also ends it.
    feed_pets();
    starts = 0;
    pod_ui_link(&U, true);
    render(1000);
    tap_(360, 400, 1000);
    CHECK(U.started);
    feed_roster(); feed_swarms(2);
    model_changed();
    CHECK(starts == 0 && U.nav.depth == 1);
    // The side button (pro_app calls pod_ui_navigated) does too.
    feed_pets();
    starts = 0;
    pod_ui_link(&U, true);
    pod_ui_navigated(&U, 1000);
    feed_roster(); feed_swarms(2);
    model_changed();
    CHECK(starts == 0 && U.nav.depth == 1);
}
// Tab 0 with no agents ends the start for this link (it does not stay armed to yank later); a tab 0 whose agents are
// not on the roster yet waits for them.
static void start_waits_for_agents(void) {
    feed_pets();
    starts = 0;
    pod_ui_link(&U, true);
    feed_roster(); feed_swarms(0);
    model_changed();
    CHECK(starts == 0 && U.nav.depth == 1 && U.started);
    feed_swarms(2);
    model_changed();
    CHECK(starts == 0 && U.nav.depth == 1);
    feed_pets();
    starts = 0;
    pod_ui_link(&U, true);
    feed_swarms(2);                         // swarms before the roster
    model_changed();
    CHECK(starts == 0 && !U.started);
    feed_roster();
    model_changed();
    CHECK(starts == 1 && U.nav.depth == 3);
}
// The link goes (the screen's 15 s hold is over): an agent's room, Talk and Notices close for Home, as the round dial's view
// goes HOME while not connected (Talk's recording is already over: pro_app ends it first). A room lands Home on its tab's
// card. Unlinked, Home is the first screen: no card to tap, a swipe moves no page. The link back lands on that card, never
// in the old room: the new link's swarms do not start.
static void link_down_lands_home(void) {
    for (int k = 0; k < 3; k++) {
        fresh();
        U.nav.stack[0].scroll = 1;   // Home on Docs
        if (k < 2) to_agent(0, 1);   // a2, in Build
        if (k == 1) CHECK(act(POD_A_TALK, 0).fx == POD_FX_VOICE_BEGIN && pod_ui_talking(&U));
        if (k == 2) act(POD_A_INBOX, 0);
        const int card = k < 2 ? 0 : 1;
        CHECK(U.nav.depth > 1);
        pod_ui_link(&U, false);
        CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS && !pod_ui_talking(&U) && !U.nav.sending && top()->scroll == card);
        render(2000);
        CHECK(U.frame.hit_count == 0);
        swipe(600, 300, 200, 310, 2000);
        CHECK(U.nav.depth == 1 && top()->scroll == card);
        pod_ui_link(&U, true);
        sw_select("s1");   // the new link's swarms
        CHECK(!pod_ui_start(&U, 3000) && U.nav.depth == 1 && top()->scroll == card);
        render(3000);
        CHECK(find(POD_A_ENTER_TAB) && find(POD_A_ENTER_TAB)->arg == card);
    }
    // A focus of the last link still waiting for its agent: the next link's roster that brings that agent opens nothing.
    fresh();
    pod_ui_focus(&U, "a9", 1000);
    pod_ui_link(&U, false);
    pod_ui_link(&U, true);
    static const pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Beta", "codex", "mac", NULL, 0},
                                            {"a3", "Gamma", "gemini", "box", NULL, 0}, {"a4", "Delta", "claude", "box", NULL, 0},
                                            {"a9", "Iota", "claude", "mac", NULL, 0}};
    pod_ui_roster(&U, rows, 5);
    CHECK(U.nav.depth == 1 && !U.pending_focus[0]);
}
// A link that never went down (a host blip under 300 ms, a replug inside the 15 s hold: pro_cable keeps the session) moves
// nothing, nor does the first screen's hint changing meanwhile: the room stays, and Home keeps its cards.
static void hint_alone_moves_nothing(void) {
    fresh();
    to_agent(0, 1);
    pod_ui_link_hint(&U, POD_HINT_NO_COMPUTER);
    pod_ui_link(&U, true);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a2") && U.started);
    act(POD_A_TABS, 0);
    render(1000);
    CHECK(find(POD_A_ENTER_TAB) && !ph_home_brand(&U.nav, &U.model));
}
static void room_sideways_wraps(void) {
    fresh();
    to_agent(0, 2);   // the last of tab 0
    render(1000);
    swipe(560, 300, 200, 310, 1000);   // left = next: wraps to the first
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a1"));
}

static void bottom_start_sideways_is_a_pane_swipe(void) {
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, 300, 690, 1000);
    t_(true, 380, 680, 1040);
    t_(false, 450, 660, 1080);   // dx 150, dy -30
    CHECK(U.nav.depth == 3 && (top()->view == POD_V_AGENT || top()->view == POD_V_RECAP) && strcmp(top()->agent, "a1") != 0);   // NEXT pane, not BACK
    // A tap in the bottom zone still talks, and is not a back.
    fresh();
    to_agent(0, 0);
    render(1000);
    CHECK(tap_(360, 690, 1000).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK && U.nav.depth == 3);
}

static void bar_down_opens_inbox(void) {
    // from an agent (and a tab, and Recent) a swipe down from the bar opens the Inbox on top; on the Inbox it does nothing
    for (int k = 0; k < 4; k++) {
        fresh();
        if (k == 0) to_agent(0, 0); else if (k == 1) to_tab(0); else if (k == 2) act(POD_A_OPEN_TAB, POD_TAB_RECENT); else act(POD_A_INBOX, 0);
        render(1000);
        int depth = U.nav.depth;
        CHECK(depth >= 2);
        t_(true, 360, 20, 1000);
        t_(true, 360, 70, 1040);
        t_(false, 360, 140, 1080);
        CHECK(top()->view == POD_V_INBOX && U.nav.depth == (k == 3 ? depth : depth + 1));
    }
}

static int hits_of_banner(void) { int n = 0; for (int i = 0; i < U.frame.hit_count; i++) n += U.frame.hits[i].action == POD_A_BANNER; return n; }
static void toast_and_edges(void) {
    // A toast over a room: the bar's swipe down still opens Notices, but a contact on the toast belongs to the toast (below).
    fresh();
    to_agent(0, 0);
    CHECK(pod_ui_notify(&U, "a3", POD_TIER_ALERT, true, 1000));
    render(1000);
    CHECK(U.ban_on && U.frame.banner);
    t_(true, 360, 190, 1100); t_(true, 360, 240, 1140); t_(false, 360, 300, 1180);   // under the toast: a drag on the room
    CHECK(U.nav.depth == 3);
}


// ---- the notice toast (Pets): a new notice over a room; 5 s, tap -> Notices, swipe up dismisses, never over Home, Notices, Talk, the update or its own agent ----
static void toast_shows_and_expires(void) {
    fresh();
    calm();
    to_agent(0, 2);   // a3's Recap: a still room
    CHECK(pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000));   // the beep still plays
    CHECK(U.ban_on && U.ban_until == 6000 && pod_ui_banner_shown_ms(&U) == 1000);
    render(1000);
    CHECK(U.frame.banner && hits_of_banner() == 1);
    const pod_hit_t *h = find(POD_A_BANNER);
    CHECK(h->x == 40 && h->y == 24 && h->w == 640 && h->h == 118 && !strcmp(h->id, "a1"));
    render(5999);
    CHECK(U.frame.banner && U.ban_on);
    render(6000);   // the bar ran out: the toast goes, the entry stays unread
    CHECK(!U.frame.banner && !U.ban_on && pod_model_unread_find(&U.model, "a1") && !find(POD_A_BANNER));
    CHECK(top()->view == POD_V_RECAP && U.nav.depth == 3);
    // the bar needs a render each 66 ms while it shows, and the expiry is an edge
    fresh();
    calm();
    to_agent(0, 2);
    pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000);
    render(1000);
    for (uint32_t t = 1000; t < 6000; t += 5) CHECK(pod_ui_wake_ms(&U, t) <= 66);
    // a newer notice replaces it: 5 s from then
    CHECK(pod_ui_notify(&U, "a2", POD_TIER_ALERT, true, 3000));
    CHECK(!strcmp(U.ban_agent, "a2") && U.ban_until == 8000 && pod_ui_banner_shown_ms(&U) == 3000);
}
static void toast_tap_opens_notices(void) {
    fresh();
    calm();
    to_agent(0, 2);
    pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000);
    render(1000);
    const int depth = U.nav.depth;
    pod_out_t o = tap_(360, 80, 1100);
    CHECK(o.fx == POD_FX_NONE && U.nav.depth == depth + 1 && top()->view == POD_V_INBOX && !U.ban_on);
    CHECK(pod_model_unread_find(&U.model, "a1"));   // still unread: Notices lists it
    render(1200);
    CHECK(!U.frame.banner);
    // a tap beside the toast reaches the room: it talks to the room's agent, not to the toast's
    fresh();
    calm();
    to_agent(0, 2);
    pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000);
    render(1000);
    o = tap_(360, 300, 1100);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a3") && top()->view == POD_V_TALK);
}
static void toast_swipe_up_dismisses(void) {
    fresh();
    calm();
    to_agent(0, 2);
    pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000);
    render(1000);
    const int depth = U.nav.depth;
    CHECK(!U.talk_armed);
    t_(true, 360, 110, 1100);
    CHECK(!U.talk_armed);   // a contact on the toast never talks
    t_(true, 360, 80, 1140);
    t_(false, 360, 40, 1180);
    CHECK(!U.ban_on && U.nav.depth == depth && top()->view == POD_V_RECAP && pod_model_unread_find(&U.model, "a1"));
    // a swipe down that starts on the toast does not reach the bar's Notices swipe, and nothing else happens
    fresh();
    calm();
    to_agent(0, 2);
    pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000);
    render(1000);
    t_(true, 360, 40, 1100); t_(true, 360, 90, 1140); t_(false, 360, 170, 1180);
    CHECK(U.nav.depth == 3 && top()->view == POD_V_RECAP && U.ban_on);
}
static void toast_not_here(void) {
    // not over Home or Notices (covered by no_toast_on_home_pets); not for the agent on screen, awake or not
    fresh();
    calm();
    to_agent(0, 2);
    CHECK(!pod_ui_notify(&U, "a3", POD_TIER_ALERT, true, 1000) && !U.ban_on);
    CHECK(pod_ui_notify(&U, "a3", POD_TIER_ALERT, false, 1100) && !U.ban_on);
    CHECK(pod_model_unread_find(&U.model, "a3"));
    // a room over Notices (opened from a notice) shows toasts for the others
    // not over Talk: recording or sending
    fresh();
    to_agent(0, 0);
    act(POD_A_TALK, 0);
    CHECK(top()->view == POD_V_TALK);
    CHECK(pod_ui_notify(&U, "a3", POD_TIER_ALERT, true, 1000) && !U.ban_on);
    render(1000);
    CHECK(!U.frame.banner);
    // not over the update
    fresh();
    calm();
    to_agent(0, 2);
    pod_ui_ota(&U, "0.1.1", "0.1.2", 10, false);
    CHECK(pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000) && !U.ban_on);
    pod_ui_ota(&U, NULL, NULL, -1, false);
    render(1100);
    CHECK(!U.frame.banner && pod_model_unread_find(&U.model, "a1"));
    // a toast already up is hidden when the person goes Home, Notices or into Talk, and the entry stays
    fresh();
    calm();
    to_agent(0, 2);
    pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000);
    render(1000);
    CHECK(U.frame.banner);
    act(POD_A_INBOX, 0);
    render(1100);
    CHECK(!U.frame.banner && pod_model_unread_find(&U.model, "a1"));
    // the agent's own room opened while the toast is up: it is that agent's recap/room now, no toast for itself
    fresh();
    calm();
    to_agent(0, 2);
    pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000);
    act(POD_A_PREV, 0);   // a3 -> a2
    act(POD_A_PREV, 0);   // a2 -> a1
    render(1100);
    CHECK(top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1") && !U.frame.banner);
}

// ---- Home's Notices card: paging, tap, and a position that survives notices coming and going ----
static void home_notices_pages(void) {
    fresh(); calm();   // a4 asks: one notice, so the card exists: Notices, Build, Docs
    render(1000);
    CHECK(pod_tabs_pages_of(&U.nav, &U.model) == 3 && top()->scroll == 0);
    swipe(200, 300, 600, 310, 1000);   // right: the page before tab 0
    CHECK(top()->scroll == -2);
    render(1200);
    CHECK(find(POD_A_INBOX) && !find(POD_A_ENTER_TAB));
    swipe(200, 300, 600, 310, 2000);   // the first page: stays
    CHECK(top()->scroll == -2);
    swipe(600, 300, 200, 310, 3000);
    CHECK(top()->scroll == 0);
    swipe(600, 300, 200, 310, 4000);
    CHECK(top()->scroll == 1);
    swipe(600, 300, 200, 310, 5000);   // the last tab: stays
    CHECK(top()->scroll == 1 && U.nav.depth == 1);
    // a tap on the Notices card opens Notices, and Back returns to the card
    swipe(200, 300, 600, 310, 6000); swipe(200, 300, 600, 310, 7000);
    CHECK(top()->scroll == -2);
    render(8000);
    pod_out_t o = tap_(360, 300, 8100);
    CHECK(o.fx == POD_FX_NONE && U.nav.depth == 2 && top()->view == POD_V_INBOX);
    act(POD_A_BACK, 1);
    CHECK(U.nav.depth == 1 && top()->scroll == -2);
    // a tap on a tab card still enters the tab
    swipe(600, 300, 200, 310, 9000);
    render(9500);
    tap_(360, 300, 9600);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a1"));
}
static void home_notices_come_and_go(void) {
    // on tab 1 with a notice: the notice goes, the page under the person is still tab 1; a notice comes, still tab 1
    fresh(); calm();
    act(POD_A_SCROLL, 1);
    render(1000);
    CHECK(top()->scroll == 1 && pod_tabs_pages_of(&U.nav, &U.model) == 3);
    pod_ui_question_close(&U, "a4"); pod_model_turn(&U.model, "a4", "done", NULL, 0, 31);   // back to work, then done: no Working card
    CHECK(top()->scroll == 1 && pod_tabs_pages_of(&U.nav, &U.model) == 2);
    render(1100);
    CHECK(find(POD_A_ENTER_TAB) && !strcmp(find(POD_A_ENTER_TAB)->id, "s2"));
    CHECK(pod_ui_notify(&U, "a3", POD_TIER_ALERT, true, 1200));
    CHECK(top()->scroll == 1 && pod_tabs_pages_of(&U.nav, &U.model) == 3);
    render(1300);
    CHECK(find(POD_A_ENTER_TAB) && !strcmp(find(POD_A_ENTER_TAB)->id, "s2"));
    // on the Notices card the last notice goes: Home settles on tab 0
    fresh(); calm();
    act(POD_A_SCROLL, -2);
    CHECK(top()->scroll == -2);
    pod_ui_question_close(&U, "a4"); pod_model_turn(&U.model, "a4", "done", NULL, 0, 31);   // back to work, then done: no Working card
    pod_nav_sync(&U.nav, &U.model);
    CHECK(top()->scroll == 0 && U.nav.depth == 1);
    render(1000);
    CHECK(find(POD_A_ENTER_TAB) && !strcmp(find(POD_A_ENTER_TAB)->id, "s1") && !find(POD_A_INBOX));
    // a swipe right on the first tab with no notices goes nowhere
    swipe(200, 300, 600, 310, 2000);
    CHECK(top()->scroll == 0);
}
static void home_swipe_up_lands_on_room_tab(void) {
    fresh(); calm();
    act(POD_A_SCROLL, -2);       // Home was left on the Notices card
    to_agent(1, 0);              // a room of Docs, opened another way
    CHECK(U.nav.depth == 3 && U.nav.stack[0].scroll == -2);
    render(1000);
    swipe(360, 660, 360, 520, 1000);   // up from the bottom zone
    CHECK(U.nav.depth == 1 && top()->scroll == 1);
    render(1200);
    CHECK(find(POD_A_ENTER_TAB) && !strcmp(find(POD_A_ENTER_TAB)->id, "s2"));
}

// ---- v3b -----------------------------------------------------------------------------------------------------

// A: on Overview a swipe down (>= 80 px, |dy| > 1.5 |dx|) opens the Inbox, wherever it starts.
// A: a swipe down (>= 80 px, |dy| > 1.5 |dx|) opens the Inbox from the top edge only (y < 72); lower down it does nothing.
static void overview_down_opens_inbox(void) {
    static const int start[][2] = {{360, 20}, {200, 40}, {600, 60}, {100, 71}};   // the top edge
    for (unsigned k = 0; k < sizeof start / sizeof start[0]; k++) {
        fresh();
        render(1000);
        CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
        swipe(start[k][0], start[k][1], start[k][0], start[k][1] + 100, 1000);
        CHECK(U.nav.depth == 2 && top()->view == POD_V_INBOX);
    }
    static const int below[][2] = {{360, 72}, {360, 300}, {600, 500}, {100, 560}};   // a card, the right, the bottom zone
    for (unsigned k = 0; k < sizeof below / sizeof below[0]; k++) {
        fresh();
        render(1000);
        swipe(below[k][0], below[k][1], below[k][0], below[k][1] + 100, 1000);
        CHECK(U.nav.depth == 1);
    }
    // too short, too slanted, upward: nothing
    fresh();
    render(1000);
    swipe(360, 20, 360, 99, 1000);
    CHECK(U.nav.depth == 1);
    swipe(300, 20, 400, 150, 2000);   // dy 130 but dx 100: 130 < 1.5 * 100
    CHECK(U.nav.depth == 1);
    swipe(360, 430, 360, 300, 2000);
    CHECK(top()->view == POD_V_TABS);
    // the paging swipe still pages (six tabs)
    fresh6();
    render(1000);
    swipe(600, 300, 200, 310, 1000);
    CHECK(top()->view == POD_V_TABS && top()->scroll == 1);
    // not from an agent screen below the edge
    fresh();
    to_agent(0, 0);
    render(1000);
    swipe(360, 300, 360, 420, 1000);
    CHECK(top()->view == POD_V_AGENT);
}

// M2: Overview paging is absolute and the scroll follows a shrinking tab list.
static void fresh8(void) {
    fresh();
    pod_model_question_close(&U.model, "a4");   // no notice, so no Notices card: the pages are the tabs
    calm(); pod_model_turn(&U.model, "a4", "done", NULL, 0, 31);   // and nobody works: no Working card either
    static const char *x[] = {"a1", "a2", "a3"};
    const char *const *ids[8] = {x, x, x, x, x, x, x, x};
    uint8_t cnt[8] = {3, 3, 3, 3, 3, 3, 3, 3};
    cable_swarm_t it[8] = {{"s1", "T1", 3, 3}, {"s2", "T2", 3, 3}, {"s3", "T3", 3, 3}, {"s4", "T4", 3, 3}, {"s5", "T5", 3, 3}, {"s6", "T6", 3, 3}, {"s7", "T7", 3, 3}, {"s8", "T8", 3, 3}};
    pod_model_swarms(&U.model, it, ids, cnt, 8, "s1", NULL, 0);
}
static void shrink_tabs_to(int n) {
    static const char *x[] = {"a1", "a2", "a3"};
    const char *const *ids[8] = {x, x, x, x, x, x, x, x};
    uint8_t cnt[8] = {3, 3, 3, 3, 3, 3, 3, 3};
    cable_swarm_t it[8] = {{"s1", "T1", 3, 3}, {"s2", "T2", 3, 3}, {"s3", "T3", 3, 3}, {"s4", "T4", 3, 3}, {"s5", "T5", 3, 3}, {"s6", "T6", 3, 3}, {"s7", "T7", 3, 3}, {"s8", "T8", 3, 3}};
    pod_model_swarms(&U.model, it, ids, cnt, n, "s1", NULL, 0);
}
static void overview_scroll_follows_tab_removal(void) {
    // the glue alone: the frame keeps scroll 6 (tab 7 of 8) while the list shrinks to 6 tabs; a right swipe lands one before the last
    fresh8();
    render(1000);
    CHECK(pod_tabs_pages_of(&U.nav, &U.model) == 8);
    act(POD_A_SCROLL, 6);
    CHECK(top()->scroll == 6);
    shrink_tabs_to(6);
    CHECK(pod_tabs_pages_of(&U.nav, &U.model) == 6);
    render(2000);
    swipe(200, 300, 600, 310, 2000);
    CHECK(top()->scroll == 4);
    // and with the nav synced (the cable's path), the scroll is clamped to the last tab at once
    fresh8();
    render(1000);
    act(POD_A_SCROLL, 6);
    shrink_tabs_to(6);
    pod_nav_sync(&U.nav, &U.model);
    CHECK(top()->scroll == 5);
    render(2000);
    swipe(200, 300, 600, 310, 2000);
    CHECK(top()->scroll == 4);
    // down to two tabs
    fresh8();
    act(POD_A_SCROLL, 6);
    shrink_tabs_to(2);
    pod_nav_sync(&U.nav, &U.model);
    CHECK(top()->scroll == 1);
    // still pages normally, one tab a swipe, clamped
    fresh8();
    render(1000);
    swipe(600, 300, 200, 310, 1000);
    CHECK(top()->scroll == 1);
    swipe(600, 300, 200, 310, 2000);
    CHECK(top()->scroll == 2);
    for (int i = 0; i < 8; i++) swipe(600, 300, 200, 310, 3000 + 200 * (uint32_t)i);
    CHECK(top()->scroll == 7);
}

// L3: the tap does not talk anywhere in the bar's band (there it opens the agent's app: header_tap_opens_its_app).
static void talk_not_in_bar(void) {
    // a tap anywhere in the bar (no hit there) does not talk either
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, 330, 10, 1000);
    CHECK(t_(false, 330, 10, 1100).fx != POD_FX_VOICE_BEGIN && !pod_ui_talking(&U) && top()->view == POD_V_AGENT);
    // and the body still arms
    t_(true, MID_X, MID_Y, 2000);
    CHECK(U.talk_armed);
}

// #4844: a tap on the agent's header (the top band, y < POD_BAR_H) of its room or recap opens its app or terminal on the
// Mac, as the round dial's tap does: agent.open with no row and no swipe. The glass stays; a tap anywhere else talks.
static bool opens(pod_out_t o, const char *id) { return o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, id) && !o.row[0] && !o.swipe; }
static void band_hit(pod_action_t a) {   // a hit drawn in the band (the room draws none there today)
    pod_hit_t *h = &U.frame.hits[U.frame.hit_count++];
    memset(h, 0, sizeof *h);
    h->w = 160;
    h->h = POD_BAR_H;
    h->action = a;
}
static void header_tap_opens_its_app(void) {
    fresh();
    to_agent(0, 0);   // a1's room
    render(1000);
    CHECK(opens(tap_(MID_X, 20, 1000), "a1") && top()->view == POD_V_AGENT && U.nav.depth == 3 && !U.hands_free && !U.notice_on);
    CHECK(opens(tap_(MID_X, POD_BAR_H - 1, 1200), "a1"));   // the band's last row
    CHECK(tap_(MID_X, POD_BAR_H, 1400).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK);   // under it: talk, as before
    // within the slop it is still a tap; a finger that went past it and came back is not
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, MID_X, 20, 1000);
    t_(true, MID_X + 10, 30, 1020);
    CHECK(opens(t_(false, MID_X + 10, 30, 1050), "a1"));
    t_(true, MID_X, 20, 2000);
    t_(true, MID_X + 40, 20, 2020);
    CHECK(t_(false, MID_X, 20, 2050).fx == POD_FX_NONE && top()->view == POD_V_AGENT);
    // the tap belongs to the screen and agent of its DOWN: another agent, or Home, under the finger opens nothing
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, MID_X, 20, 1000);
    pod_nav_act(&U.nav, &U.model, POD_A_NEXT, 0, 1010);   // a pane swipe's effect, a notification or a host focus
    CHECK(!strcmp(top()->agent, "a2") && t_(false, MID_X, 20, 1050).fx == POD_FX_NONE);
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, MID_X, 20, 1000);
    act(POD_A_BACK, 0);
    CHECK(t_(false, MID_X, 20, 1050).fx == POD_FX_NONE);
    // a recap
    fresh();
    to_agent(0, 2);
    render(1000);
    CHECK(top()->view == POD_V_RECAP);
    CHECK(opens(tap_(100, 10, 1000), "a3") && top()->view == POD_V_RECAP && U.nav.depth == 3);
    // an agent that asks here (no talk) and one whose machine is offline open all the same, as the round's tap
    fresh();
    to_agent(1, 0);
    render(1000);
    CHECK(opens(tap_(MID_X, 20, 1000), "a4") && top()->view == POD_V_AGENT && !U.notice_on);
    fresh();
    to_agent(0, 0);
    ((pod_agent_t *)pod_model_find(&U.model, "a1"))->state = POD_OFFLINE;
    render(1000);
    CHECK(opens(tap_(MID_X, 20, 1000), "a1") && !U.notice_on);
    // a swipe down from the header still opens Notices, and opens no app
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, MID_X, 20, 1000);
    t_(true, MID_X, 70, 1040);
    pod_out_t o = t_(false, MID_X, 140, 1080);
    CHECK(o.fx != POD_FX_AGENT_OPEN && top()->view == POD_V_INBOX);
    // a sideways swipe from the header still steps panes
    fresh();
    to_agent(0, 0);
    render(1000);
    t_(true, 500, 20, 1000);
    o = t_(false, 300, 20, 1100);
    CHECK(o.fx == POD_FX_AGENT_OPEN && o.swipe && !strcmp(o.agent, "a2") && !strcmp(top()->agent, "a2"));
    // a back crumb or a bell drawn in the band does what it did
    fresh();
    to_agent(0, 0);
    render(1000);
    band_hit(POD_A_BACK);
    o = tap_(80, 20, 1000);
    CHECK(o.fx != POD_FX_AGENT_OPEN && U.nav.depth == 1);
    fresh();
    to_agent(0, 0);
    render(1000);
    band_hit(POD_A_INBOX);
    o = tap_(80, 20, 1000);
    CHECK(o.fx != POD_FX_AGENT_OPEN && top()->view == POD_V_INBOX);
    // the toast over the band opens Notices; above it, the header opens the app
    fresh();
    calm();
    to_agent(0, 2);
    pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000);
    render(1000);
    o = tap_(MID_X, 40, 1100);
    CHECK(o.fx == POD_FX_NONE && top()->view == POD_V_INBOX);
    fresh();
    calm();
    to_agent(0, 2);
    pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000);
    render(1000);
    CHECK(opens(tap_(MID_X, 10, 1100), "a3") && U.ban_on);
    // hands free, the band's tap sends, as before
    fresh();
    to_agent(0, 0);
    render(1000);
    CHECK(tap_(MID_X, MID_Y, 1000).fx == POD_FX_VOICE_BEGIN);
    render(1100);
    CHECK(tap_(MID_X, 20, 1200).fx == POD_FX_VOICE_END);
    // nothing opens through the update
    fresh();
    to_agent(0, 0);
    render(1000);
    pod_ui_ota(&U, "0.1.1", "0.1.2", 10, false);
    CHECK(tap_(MID_X, 20, 1100).fx == POD_FX_NONE);
}

// L4: no bar swipe on Talk.
static void talk_ignores_bar_swipe(void) {
    fresh();
    to_agent(0, 0);
    act(POD_A_TALK, 0);
    render(1000);
    CHECK(top()->view == POD_V_TALK);
    int depth = U.nav.depth;
    t_(true, 330, 20, 1000); t_(true, 330, 70, 1040); t_(false, 330, 140, 1080);
    CHECK(U.nav.depth == depth && top()->view == POD_V_TALK);
}

// L5: the toast's 66 ms wake only while the toast is drawn; Home and Notices keep their own beat.
static void toast_cap_only_when_drawn(void) {
    fresh();
    calm();
    to_agent(0, 2);   // a3's Recap: a still room
    CHECK(pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000));
    render(1000);
    CHECK(U.ban_on && U.frame.banner);
    for (uint32_t t = 1000; t < 2000; t += 7) CHECK(pod_ui_wake_ms(&U, t) <= 66);
    // the toast's 5 s end is a wake edge too, and the bar needs no faster than 66 ms
    for (uint32_t t = 5900; t < 6000; t += 7) CHECK(pod_ui_wake_ms(&U, t) <= 66);
    // away from the room (Home): the toast is not drawn, the cap is off (a still Home sleeps until the expiry edge at most)
    act(POD_A_TABS, 0);
    render(1500);
    CHECK(!U.frame.banner);
    uint32_t most = 0;
    for (uint32_t t = 1500; t < 2500; t += 7) { uint32_t w = pod_ui_wake_ms(&U, t); if (w > most) most = w; }
    CHECK(most > 66);
}

// B and L6: Home's equaliser wakes at 66 ms while its tab works or asks; the other screens wake for what they draw.
static uint32_t wakes_in(uint32_t from, uint32_t span, uint32_t *min_gap) {
    uint32_t n = 0, t = from;
    *min_gap = 99999;
    while (t < from + span) { render(t); uint32_t w = pod_ui_wake_ms(&U, t); if (w < *min_gap) *min_gap = w; t += w; n++; }
    return n;
}
static void wake_rates(void) {
    uint32_t mn;
    {   // a1 works: Home moves its equaliser at 66 ms
        fresh();
        render(1000);
        for (uint32_t t = 1000; t < 1400; t += 13) CHECK(pod_ui_wake_ms(&U, t) <= 66);
        uint32_t n = wakes_in(2000, 10000, &mn);
        CHECK(n >= 10000 / 66 && n <= 10000 / 66 + 40);
    }
    {   // the Inbox has no bar and no pet: it is redrawn only when a visible age text turns over (nothing aged on screen: not at all until the model changes,
        // however many agents work); a working room is never forced to 66 ms
        fresh();
        act(POD_A_INBOX, 0);
        render(1000);
        uint32_t n = wakes_in(2000, 10000, &mn);
        CHECK(n == 1 && mn == 60000);
        pod_model_unread_clear(&U.model);
        pod_model_unread_add(&U.model, "a1", "a1", "Fixed the test. All green.", 40, 1000);   // "now" until it is a minute old, then "1m", "2m"
        render(1000);
        CHECK(pod_ui_wake_ms(&U, 1000) == 60000 && pod_ui_wake_ms(&U, 30000) == 31000);
        n = wakes_in(2000, 240000, &mn);
        CHECK(n == 5 && mn >= 1000);   // 2 s in, then the 1m, 2m, 3m and 4m marks: five wakes in four minutes, not 240
        pod_model_unread_clear(&U.model);
        CHECK(pod_ui_wake_ms(&U, 1000) == 60000);
        fresh();
        fresh();
        to_agent(1, 0);   // a4 asks while a1 works elsewhere
        render(1000);
        for (uint32_t t = 1000; t < 1400; t += 13) CHECK(pod_ui_wake_ms(&U, t) == ph_room_next_ms(&U.nav, &U.model, t) || pod_ui_wake_ms(&U, t) == 1000 - t % 1000);
        n = wakes_in(2000, 10000, &mn);
        uint32_t changes = 0;
        for (uint32_t t = 2000; t < 12000;) { uint32_t w = ph_room_next_ms(&U.nav, &U.model, t); if (w > 1000 - t % 1000) w = 1000 - t % 1000; changes++; t += w; }
        CHECK(n <= changes + 2);
    }
    {   // nobody works but Delta asks: Home has no pet and no equaliser, so it wakes once a second
        fresh();
        calm();
        render(1000);
        CHECK(!pod_ui_pet_on_screen(&U));
        uint32_t n = wakes_in(2000, 10000, &mn);
        CHECK(n == 10 && mn == 1000);
    }
    for (int k = 0; k < 2; k++) {   // nobody works or asks: Home and the Inbox, with no pet, wake once a second
        fresh();
        calm();
        pod_model_question_close(&U.model, "a4");
        calm(); pod_model_turn(&U.model, "a4", "done", NULL, 0, 31);   // and nobody works: no Working card either
        pod_model_turn(&U.model, "a4", "done", NULL, 0, 30);
        if (k == 1) act(POD_A_INBOX, 0);
        render(1000);
        uint32_t n = wakes_in(2000, 10000, &mn);
        if (k == 0) CHECK(n == 10 && mn == 1000);
        else CHECK(n == 1 && mn >= 1000);   // the Inbox (its two finished entries are "now" for a minute): no second beat, only an age turning over
    }
}

// M1: a Pets agent screen wakes for what it draws. The hero pet is drawn, so it steps at the pet's own rate; with no agent
// (nothing is drawn) or a pet-less engine it is once a second.
static void agent_screen_wakes(void) {
    uint32_t mn;
    fresh();
    calm();
    to_agent(0, 2);   // a3: gemini, done, with a recap
    CHECK(top()->view == POD_V_RECAP);
    render(1000);
    uint32_t n = wakes_in(2000, 10000, &mn);
    uint32_t pet_step = pod_pet_next_step_ms("gemini", ph_room_scene(&U.model, pod_model_find(&U.model, "a3")), 2000, 0);
    CHECK(pet_step >= 1000 ? n == 10 : n <= 10000 / 33);
    // a claude recap: bounded by its pet's step (never the 33 ms frame, no more than the pet changes)
    fresh();
    calm();
    pod_model_recap(&U.model, "a1", "Done.", false);
    to_agent(0, 0);
    CHECK(top()->view == POD_V_RECAP);
    render(1000);
    n = wakes_in(2000, 10000, &mn);
    uint32_t changes = 0;
    for (uint32_t t = 2000; t < 12000;) { uint32_t w = pod_pet_next_step_ms("claude", POD_SCENE_RELAX, t, 0); changes++; t += w; }
    CHECK(n <= changes + 10 && n < 10000 / 33);
    // the agent leaves the roster under an open screen: nothing is drawn, so a second
    fresh();
    calm();
    to_agent(0, 2);
    pod_model_agents_begin(&U.model);
    pod_model_agent(&U.model, "a1", "Alpha", "claude", "mac");
    pod_model_agent(&U.model, "a2", "Beta", "codex", "mac");
    pod_model_agent(&U.model, "a4", "Delta", "claude", "box");
    pod_model_agents_end(&U.model);
    CHECK(!pod_model_find(&U.model, "a3"));
    render(1000);
    n = wakes_in(2000, 10000, &mn);
    CHECK(n == 10 && mn == 1000);
}

// Pets Home (Task 8): one tab a page, sideways moves the page, a tap walks into the tab; the equaliser sets the 66 ms beat.
static void home_page(void) {
    fresh();
    pod_model_agents_begin(&U.model);
    static const char *const ids[] = {"a1", "a2", "a3"};
    for (int i = 0; i < 3; i++) pod_model_agent(&U.model, ids[i], ids[i], "claude", "mac");
    pod_model_agents_end(&U.model);
    const char *const *l[2] = {ids, ids + 2};
    uint8_t cnt[2] = {2, 1};
    cable_swarm_t it[2] = {{"s1", "Build", 2, 2}, {"s2", "Docs", 1, 1}};
    pod_model_swarms(&U.model, it, l, cnt, 2, "s1", NULL, 0);
    render(1000);
    CHECK(top()->view == POD_V_TABS && pod_scroll_max(&U.nav, &U.model) == 1);
    const pod_hit_t *h = find(POD_A_ENTER_TAB);
    CHECK(h && h->arg == 0 && !strcmp(h->id, "s1"));
    swipe(560, 300, 200, 310, 1100);   // sideways: the next tab
    render(1300);
    h = find(POD_A_ENTER_TAB);
    CHECK(top()->view == POD_V_TABS && top()->scroll == 1 && h && h->arg == 1 && !strcmp(h->id, "s2"));
    CHECK(tap_(h->x + h->w / 2, h->y + h->h / 2, 1400).fx == POD_FX_AGENT_OPEN && !strcmp(top()->agent, "a3"));
}

// A notice for the agent already on screen is shown in place: no beep or wake (false), no toast, and its entry is read at once.
// Dark (not awake), the same screen is not looked at: the entry stays and the glass is to be lit.
static void notify_while_looking(void) {
    fresh();
    to_agent(0, 2);   // a3, Recap
    CHECK(!pod_ui_notify(&U, "a3", POD_TIER_ALERT, true, 1000));
    CHECK(pod_model_unread_find(&U.model, "a3") == NULL && !U.ban_on);
    CHECK(pod_ui_notify(&U, "a3", POD_TIER_ALERT, false, 1100));
    CHECK(pod_model_unread_find(&U.model, "a3") != NULL);
    // list: filed, never a beep (false) nor a toast; silent: nothing filed.
    CHECK(!pod_ui_notify(&U, "a1", POD_TIER_LIST, true, 1200) && pod_model_unread_find(&U.model, "a1") && !U.ban_on);
    CHECK(!pod_ui_notify(&U, "a2", POD_TIER_SILENT, true, 1300) && !pod_model_unread_find(&U.model, "a2"));
}

// One swipe is one page, in the list's order: Notices, Working, Build, Docs.
static void home_pages_one_swipe_each(void) {
    fresh();   // a1 works, a4 asks
    render(1000);
    CHECK(pod_tabs_pages_of(&U.nav, &U.model) == 4);
    swipe(200, 300, 600, 310, 1000); CHECK(top()->scroll == -1);
    swipe(200, 300, 600, 310, 2000); CHECK(top()->scroll == -2);
    swipe(200, 300, 600, 310, 3000); CHECK(top()->scroll == -2);
    for (int i = 0; i < 4; i++) swipe(600, 300, 200, 310, 4000 + i * 1000);
    CHECK(top()->scroll == 1);
    swipe(200, 300, 600, 310, 9000); swipe(200, 300, 600, 310, 10000);
    CHECK(top()->scroll == -1);
    pod_ui_question_close(&U, "a4");   // Notices goes: Working is still the page shown
    CHECK(top()->scroll == -1);
    swipe(200, 300, 600, 310, 11000);  // the first page now
    CHECK(top()->scroll == -1);
}

// Home's Working card: a swipe starting on the pet band pages the pets, any other swipe pages cards, a tap opens a pet, Back returns to the card.
static void working_card(int n) {
    fresh();
    static const char *const id[6] = {"w1", "w2", "w3", "w4", "w5", "w6"};
    static const uint32_t since[6] = {10000, 50000, 30000, 40000, 20000, 5000};   // turn starts, ms: the newest (w2) first
    static const char *x[] = {"w1", "w2", "w3", "w4", "w5", "w6"};
    pod_model_reset(&U.model);
    pod_model_agents_begin(&U.model);
    for (int i = 0; i < n; i++) pod_model_agent(&U.model, id[i], id[i], "claude", "mac");
    pod_model_agents_end(&U.model);
    const char *const *ids[1] = {x};
    uint8_t cnt[1] = {(uint8_t)n};
    cable_swarm_t it[1] = {{"s1", "Build", (uint8_t)n, (uint8_t)n}};
    pod_model_swarms(&U.model, it, ids, cnt, 1, "s1", NULL, 0);
    for (int i = 0; i < n; i++) pod_model_turn(&U.model, id[i], "started", NULL, 0, since[i]);
    pod_model_clock(&U.model, 100000u);
    U.model.linked = true;
    U.nav.stack[0].scroll = POD_HOME_WORKING;
    render(100000);
}
static void working_card_swipes(void) {
    working_card(5);
    CHECK(top()->scroll == POD_HOME_WORKING && U.nav.work_page == 0);
    swipe(600, 430, 200, 440, 1000);
    CHECK(U.nav.work_page == 1 && top()->scroll == POD_HOME_WORKING);
    swipe(600, 256, 200, 440, 1300);   // the band's first row (where the pet hits start): still the pets; already the last page
    CHECK(U.nav.work_page == 1 && top()->scroll == POD_HOME_WORKING);
    swipe(200, 536, 600, 440, 1600);
    CHECK(U.nav.work_page == 0 && top()->scroll == POD_HOME_WORKING);
    swipe(200, 430, 600, 440, 1900);   // before the first pet page: stays, and the cards do not page
    CHECK(U.nav.work_page == 0 && top()->scroll == POD_HOME_WORKING);
    swipe(600, 430, 200, 440, 2200);
    swipe(600, 150, 200, 160, 2500);   // the title area: the next card, and the pets go back to page 0
    CHECK(top()->scroll == 0 && U.nav.work_page == 0);
    swipe(200, 150, 600, 160, 2800);
    CHECK(top()->scroll == POD_HOME_WORKING);
    swipe(600, 255, 200, 160, 3100);   // just above the band: cards
    CHECK(top()->scroll == 0);
    swipe(200, 150, 600, 160, 3400);
    swipe(600, 537, 200, 440, 3700);   // just below the band: cards
    CHECK(top()->scroll == 0 && U.nav.work_page == 0);
    working_card(6);   // a multiple of 3: two pages, no empty third
    swipe(600, 430, 200, 440, 1000);
    swipe(600, 430, 200, 440, 1300);
    CHECK(U.nav.work_page == 1 && top()->scroll == POD_HOME_WORKING);
    working_card(3);   // exactly 3: nothing to page, so the band swipe pages cards like any other (work_page stays 0)
    swipe(600, 430, 200, 440, 1000);
    CHECK(U.nav.work_page == 0 && top()->scroll == 0);
    // Unlinked, Home is the first screen: a swipe on the band pages no pets, and the link back shows the same ones.
    working_card(5);
    pod_ui_link(&U, false);
    render(1000);
    swipe(600, 430, 200, 440, 1000);
    CHECK(U.nav.work_page == 0 && top()->scroll == POD_HOME_WORKING);
    pod_ui_link(&U, true);
    CHECK(U.nav.work_page == 0 && top()->scroll == POD_HOME_WORKING);
}
static void working_card_shrinks(void) {
    working_card(5);
    swipe(600, 430, 200, 440, 1000);
    CHECK(U.nav.work_page == 1);
    pod_model_turn(&U.model, "w1", "done", NULL, 0, 60000);   // 4 left: still 2 pages
    pod_nav_sync(&U.nav, &U.model);
    CHECK(U.nav.work_page == 1);
    pod_model_turn(&U.model, "w5", "done", NULL, 0, 61000);   // 3 left: one page
    pod_nav_sync(&U.nav, &U.model);
    CHECK(U.nav.work_page == 0 && top()->scroll == POD_HOME_WORKING);
}
static void working_card_tap_and_back(void) {
    working_card(5);
    const pod_hit_t *h = &U.frame.hits[0];
    int x = h->x + h->w / 2, y = h->y + h->h / 2;
    pod_out_t o = tap_(x, y, 2000);   // slot 0: the newest, w2
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "w2") && top()->view != POD_V_TABS && !strcmp(top()->agent, "w2"));
    act(POD_A_BACK, 1);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS && top()->scroll == POD_HOME_WORKING);
    render(103000);
    o = tap_(x, y, 4000);
    CHECK(o.fx == POD_FX_AGENT_OPEN);
    swipe(360, 690, 360, 500, 5000);   // the swipe up home
    CHECK(U.nav.depth == 1 && top()->scroll == POD_HOME_WORKING);
    // the agent leaves the model between draw and tap: nothing opens, and the screen is redrawn
    render(106000);
    pod_model_agents_begin(&U.model);
    pod_model_agent(&U.model, "w1", "w1", "claude", "mac");
    pod_model_agent(&U.model, "w3", "w3", "claude", "mac");
    pod_model_agent(&U.model, "w4", "w4", "claude", "mac");
    pod_model_agent(&U.model, "w5", "w5", "claude", "mac");
    pod_model_agents_end(&U.model);
    bool changed = false;
    t_(true, x, y, 7000);
    o = pod_ui_touch(&U, false, x, y, 7050, &changed);
    CHECK(o.fx == POD_FX_NONE && changed && U.nav.depth == 1);
}

// ---- Apps: Home's two levels, a pick, and the room that opens when the app's ring lands ----
// The daemon's app list (count / waiting / working), Task 2's rows.
static const pod_app_t APPS3[3] = {{"harness", "Harness", 4, 1, 1}, {"codex", "ChatGPT", 2, 0, 1}, {"vscode", "VS Code", 3, 1, 0}};
// fresh() with apps.switch and the app list, Harness's ring shown: level 1, on the Harness card.
static void fresh_apps(void) {
    fresh();
    pod_ui_apps_switch(&U, true);
    pod_ui_apps(&U, APPS3, 3, "harness", 0);
}
static pod_out_t tap_hit(const pod_hit_t *h, uint32_t t) { return tap_(h->x + h->w / 2, h->y + h->h / 2, t); }
static pod_out_t tap_on(pod_action_t a, uint32_t t) { const pod_hit_t *h = find(a); CHECK(h); return tap_hit(h, t); }
// Home's level 1 on the ChatGPT card, the page after Harness's: its pick hit as drawn.
static pod_hit_t codex_card(void) {
    render(1000);
    act(POD_A_SCROLL, POD_HOME_APP0 - top()->scroll);
    render(1100);
    const pod_hit_t *h = find(POD_A_PICK_APP);
    CHECK(h && !strcmp(h->id, "codex"));
    return *h;
}
// A pick of ChatGPT from its card: the tap lifts at 2050.
static pod_out_t pick_codex(void) {
    fresh_apps();
    const pod_hit_t h = codex_card();
    return tap_hit(&h, 2000);
}
// The roster with ChatGPT's agents in it: fresh()'s a1..a4 and two codex threads, a5 and a6.
static pod_out_t ring_roster(void) {
    static const pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Beta", "codex", "mac", NULL, 0},
                                            {"a3", "Gamma", "gemini", "box", NULL, 0}, {"a4", "Delta", "claude", "box", NULL, 0},
                                            {"a5", "Thread one", "codex", "mac", "codex", 0}, {"a6", "Thread two", "codex", "mac", "codex", 0}};
    return pod_ui_roster(&U, rows, 6);
}
// The ring lands: the Mac shows ChatGPT, then its agents arrive.
static void ring_lands(uint32_t t) {
    pod_ui_apps(&U, APPS3, 3, "codex", t);
    ring_roster();
}

static void harness_card_and_pill_flip_levels(void) {
    fresh_apps();
    U.model.selected = 1;   // the window's tab is Docs
    render(1000);
    const pod_hit_t *h = find(POD_A_HOME_TABS);
    CHECK(h && !strcmp(h->id, "harness") && !find(POD_A_HOME_APPS));   // level 1: the Harness card, no pill
    CHECK(tap_hit(h, 1000).fx == POD_FX_NONE && U.nav.home_tabs && top()->scroll == 1);   // the selected tab
    render(1200);
    CHECK(find(POD_A_HOME_APPS) != NULL);
    swipe(300, 665, 500, 660, 1200);   // begun on the pill: Home pages, the tabs stay
    CHECK(U.nav.home_tabs && top()->scroll == 0);
    render(1400);
    CHECK(tap_on(POD_A_HOME_APPS, 1400).fx == POD_FX_NONE && !U.nav.home_tabs && top()->scroll == POD_HOME_HARNESS);
    render(1500);
    CHECK(!find(POD_A_HOME_APPS) && find(POD_A_HOME_TABS));
    swipe(500, 660, 300, 665, 1600);   // level 1: the next page is ChatGPT's card
    CHECK(!U.nav.home_tabs && top()->scroll == POD_HOME_APP0 && !strcmp(U.nav.home_app, "codex"));
}

// Review Focus 2: Harness's card drawn, then an apps frame leaves only Harness. Its old hit lists the tabs, on the selected one.
static void stale_harness_card_moves_nothing(void) {
    fresh_apps();
    render(1000);
    const pod_hit_t *h = find(POD_A_HOME_TABS);
    CHECK(h);
    const pod_hit_t copy = *h;
    pod_ui_apps(&U, APPS3, 1, "harness", 1500);   // only Harness left
    CHECK(tap_hit(&copy, 2000).fx == POD_FX_NONE && !U.nav.home_tabs && U.nav.depth == 1 && top()->scroll == 0);
}

static void pick_waits_for_the_ring(void) {
    pod_out_t o = pick_codex();
    CHECK(o.fx == POD_FX_APP_PICK && !strcmp(o.agent, "codex") && U.nav.depth == 1 && !strcmp(U.landing, "codex"));
    o = pod_ui_apps(&U, APPS3, 3, "codex", 2100);   // the Mac shows ChatGPT; its agents are not on the roster yet
    CHECK(o.fx == POD_FX_NONE && U.nav.depth == 1 && !strcmp(U.landing, "codex"));
    o = ring_roster();   // the landing sends no agent.open: the pick already turned the ring
    CHECK(o.fx == POD_FX_NONE && U.nav.depth == 3 && !strcmp(top()->agent, "a5") && top()->tab == POD_TAB_APP && !U.landing[0]);
    // The agents first (Harness still shown), the apps frame second: the room opens on the apps frame.
    pick_codex();
    o = ring_roster();
    CHECK(o.fx == POD_FX_NONE && U.nav.depth == 1 && !strcmp(U.landing, "codex"));
    o = pod_ui_apps(&U, APPS3, 3, "codex", 2100);
    CHECK(o.fx == POD_FX_NONE && U.nav.depth == 3 && !strcmp(top()->agent, "a5") && top()->tab == POD_TAB_APP && !U.landing[0]);
}

static void ring_and_its_focus(void) {
    pick_codex();
    ring_lands(2100);
    pod_ui_focus(&U, "a5", 2200);   // the Mac focuses the agent the ring opened on
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a5") && top()->tab == POD_TAB_APP);
    // A focus that comes before its agent waits for it, and wins over the ring's first agent.
    pick_codex();
    CHECK(pod_ui_focus(&U, "a6", 2100).fx == POD_FX_NONE && !strcmp(U.pending_focus, "a6"));
    pod_out_t o = pod_ui_apps(&U, APPS3, 3, "codex", 2050 + 900);
    CHECK(o.fx == POD_FX_NONE && U.nav.depth == 1);
    o = ring_roster();
    CHECK(o.fx == POD_FX_NONE && U.nav.depth == 3 && !strcmp(top()->agent, "a6") && top()->tab == POD_TAB_APP && !U.landing[0]);
    // The Mac's focus that follows the pick is no echo of the tap, whether it comes before the ring or after it lands.
    pick_codex();
    pod_ui_focus(&U, "a6", 2050 + 100);
    ring_lands(2050 + 200);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a6") && top()->tab == POD_TAB_APP && !U.landing[0]);
    pick_codex();
    ring_lands(2050 + 200);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a5"));
    pod_ui_focus(&U, "a6", 2050 + 300);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a6") && top()->tab == POD_TAB_APP);
    // The agents first (Harness still shown), the Mac's focus, the apps frame last: the focus opens in the ring, not in Recent.
    pick_codex();
    ring_roster();
    pod_ui_focus(&U, "a6", 2050 + 100);
    CHECK(U.nav.depth == 1 && !strcmp(U.landing, "codex"));
    pod_ui_apps(&U, APPS3, 3, "codex", 2050 + 200);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a6") && top()->tab == POD_TAB_APP && !U.landing[0] && !U.pending_focus[0]);
    pick_codex();   // the wait over, a focus that came early opens where a focus does
    ring_roster();
    pod_ui_focus(&U, "a6", 2050 + 900);
    pod_ui_apps(&U, APPS3, 3, "vscode", 2050 + 1000);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a6") && top()->tab == POD_TAB_RECENT && !U.pending_focus[0]);
}

static void pick_of_shown_app_opens_at_once(void) {
    fresh_apps();
    ring_lands(0);   // ChatGPT's ring is already here
    const pod_hit_t h = codex_card();
    pod_out_t o = tap_hit(&h, 2000);
    CHECK(o.fx == POD_FX_APP_PICK && !strcmp(o.agent, "codex") && U.nav.depth == 3 && !strcmp(top()->agent, "a5") && !U.landing[0]);
    pod_ui_focus(&U, "a6", 2050 + 300);   // the Mac's focus that follows the pick: no echo of the tap
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a6") && top()->tab == POD_TAB_APP);
}

// From a pick whose tap lifts at 2050, each of these alone ends the wait: the ring arriving next opens nothing.
static void landing_ends(void) {
    pick_codex();
    t_(true, 40, 400, 2150);   // a new contact, beside the card
    CHECK(!U.landing[0]);
    t_(false, 40, 400, 2200);
    ring_lands(2300);
    CHECK(U.nav.depth == 1);
    pick_codex();
    pod_ui_navigated(&U, 2150);   // the side button
    CHECK(!U.landing[0]);
    ring_lands(2300);
    CHECK(U.nav.depth == 1);
    pick_codex();   // a press after the room opened: the focus that follows waits out the tap's quiet, as after any move of theirs
    ring_lands(2050 + 200);
    pod_ui_navigated(&U, 2050 + 250);
    act(POD_A_BACK, 0);
    pod_ui_focus(&U, "a6", 2050 + 300);
    CHECK(U.nav.depth == 1);
    pick_codex();
    pod_ui_link(&U, false);
    CHECK(!U.landing[0]);
    ring_lands(2300);
    CHECK(U.nav.depth == 1);
    pick_codex();
    pod_ui_apps(&U, APPS3, 3, "vscode", 2100);   // the Mac shows another app
    CHECK(!U.landing[0]);
    ring_lands(2300);
    CHECK(U.nav.depth == 1);
    pick_codex();
    pod_ui_focus(&U, "a1", 2050 + 900);   // a host focus lands, in Build
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a1") && !U.landing[0]);
    ring_lands(3000);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a1") && top()->tab == 0);
    // 5000 ms after the lift the wait is over: Home stays on the card. A ring at 4999 ms still lands.
    pick_codex();
    ring_roster();
    pod_ui_apps(&U, APPS3, 3, "codex", 2050 + POD_LANDING_MS);
    CHECK(U.nav.depth == 1 && top()->scroll == POD_HOME_APP0 && !strcmp(U.nav.home_app, "codex") && !U.landing[0]);
    pick_codex();
    ring_roster();
    pod_ui_apps(&U, APPS3, 3, "codex", 2050 + POD_LANDING_MS - 1);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a5"));
}

// Harness's agents are the tabs: its pick (no window) waits for nothing, and the window coming back lists them.
static void pick_of_harness_waits_for_nothing(void) {
    fresh_apps();
    pod_ui_swarms(&U, NULL, 0, NULL, "", NULL, 0);   // no window: Home lists the app cards, Harness's first
    act(POD_A_SCROLL, POD_HOME_APP0 - top()->scroll);
    render(1000);
    const pod_hit_t *h = find(POD_A_PICK_APP);
    CHECK(h && !strcmp(h->id, "harness"));
    pod_out_t o = tap_hit(h, 2000);
    CHECK(o.fx == POD_FX_APP_PICK && !strcmp(o.agent, "harness") && U.nav.depth == 1 && !U.landing[0]);
    sw_select("s1");
    CHECK(U.nav.depth == 1 && !pod_home_apps(&U.nav, &U.model) && top()->scroll == 0);
    CHECK(U.nav.home_tabs);
}

// Review Focus 1: the app under the card goes between the draw and the tap. Nothing is sent, no wait starts, Home redraws.
static void picked_app_gone_before_the_tap(void) {
    fresh_apps();
    const pod_hit_t h = codex_card();
    static const pod_app_t no_codex[2] = {{"harness", "Harness", 4, 1, 1}, {"vscode", "VS Code", 3, 1, 0}};
    pod_ui_apps(&U, no_codex, 2, "harness", 1500);
    bool changed = false;
    t_(true, h.x + h.w / 2, h.y + h.h / 2, 2000);
    pod_out_t o = pod_ui_touch(&U, false, h.x + h.w / 2, h.y + h.h / 2, 2050, &changed);
    CHECK(o.fx == POD_FX_NONE && changed && U.nav.depth == 1 && !U.landing[0]);
}

// A torn agent list is kept back by pro_cable (test_pro_cable.c): the apps frame comes without its roster.
static void a_kept_list_keeps_the_room(void) {
    pick_codex();
    ring_lands(2100);
    pod_ui_focus(&U, "a6", 2200);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a6") && top()->tab == POD_TAB_APP);
    pod_out_t o = pod_ui_apps(&U, APPS3, 3, "codex", 3000);
    render(3100);
    CHECK(o.fx == POD_FX_NONE && U.nav.depth == 3 && !strcmp(top()->agent, "a6") && top()->tab == POD_TAB_APP);
}

static void a_torn_pick_opens_when_the_whole_list_lands(void) {
    pick_codex();
    CHECK(pod_ui_apps(&U, APPS3, 3, "codex", 2100).fx == POD_FX_NONE);
    render(2100 + 2000);   // a torn list is asked for again 2 s later
    CHECK(U.nav.depth == 1 && !strcmp(U.landing, "codex"));
    pod_out_t o = ring_roster();
    CHECK(o.fx == POD_FX_NONE && U.nav.depth == 3 && !strcmp(top()->agent, "a5") && top()->tab == POD_TAB_APP && !U.landing[0]);
}

// Review Focus 2: the link drops while waiting or inside the app's room.
static void link_drop_ends_the_wait_and_the_ring(void) {
    pick_codex();
    pod_ui_link(&U, false);
    pod_ui_link(&U, true);
    pod_ui_apps_switch(&U, true);
    ring_lands(2300);   // the next link's ring opens nothing
    CHECK(U.nav.depth == 1 && !U.landing[0]);
    pick_codex();
    ring_lands(2100);
    CHECK(U.nav.depth == 3 && top()->tab == POD_TAB_APP);
    pod_ui_link(&U, false);   // the room closes to Home
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
}

static void roster_rows_carry_host_and_caps(void) {
    fresh();
    static const pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Beta", "codex", "mac", "codex", POD_CAP_V}};
    pod_ui_roster(&U, rows, 2);
    const pod_agent_t *a = pod_model_find(&U.model, "a2");
    CHECK(a && !strcmp(a->host, "codex") && a->caps == (POD_CAPS_ALL & ~POD_CAP_V));
    static const pod_roster_row_t plain[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Beta", "codex", "mac", NULL, 0}};
    pod_ui_roster(&U, plain, 2);   // a zero-filled row: no app said, every letter
    a = pod_model_find(&U.model, "a2");
    CHECK(a && !a->host[0] && a->caps == POD_CAPS_ALL);
}

// On a full roster, a new agent at the head of a list used to take the place of an agent the same list names further
// on: that one came back blank (no recap, and the daemon restores none for an agent its ring never left) and took the
// next one's place in turn. A window agent or a library one alike.
static pod_roster_row_t roster_row(char id[8], const char *prefix, int i) {
    snprintf(id, 8, "%s%d", prefix, i);
    return (pod_roster_row_t){id, id, "claude", "mac", NULL, 0};
}
static void full_roster_keeps_what_the_list_names(void) {
    static char ids[POD_AGENTS_MAX + 1][8];
    pod_roster_row_t rows[POD_AGENTS_MAX];
    memset(&U, 0, sizeof U);
    pod_ui_init(&U);
    pod_model_reset(&U.model);
    for (int i = 0; i < POD_AGENTS_MAX; i++) rows[i] = roster_row(ids[i], "r", i);
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);
    CHECK(U.model.agent_count == POD_AGENTS_MAX);
    for (int i = 0; i < POD_AGENTS_MAX; i++) pod_model_recap(&U.model, ids[i], "Shipped.", false);
    rows[0] = roster_row(ids[POD_AGENTS_MAX], "n", 0);   // the next list: a new one first, then all but the last old one
    for (int i = 1; i < POD_AGENTS_MAX; i++) rows[i] = roster_row(ids[i - 1], "r", i - 1);
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);
    CHECK(pod_model_find(&U.model, "n0") && !pod_model_find(&U.model, "r31"));
    for (int i = 0; i < POD_AGENTS_MAX - 1; i++) {
        const pod_agent_t *a = pod_model_find(&U.model, ids[i]);
        CHECK(a && a->recap[0]);
    }

    // A roster the library filled: the list names its oldest agent after a new one.
    pod_model_reset(&U.model);
    pod_model_library_begin(&U.model);
    for (int i = 0; i < POD_AGENTS_MAX; i++) {
        snprintf(ids[i], 8, "l%d", i);
        pod_model_library_row(&U.model, ids[i], ids[i], "claude", "mac", "idle", i == 5 ? 90000 : 100 + i, 1000);
        pod_model_recap(&U.model, ids[i], "Shipped.", false);
    }
    pod_model_library_end(&U.model);
    const pod_roster_row_t two[] = {{"n0", "n0", "claude", "mac", NULL, 0}, {"l5", "l5", "claude", "mac", NULL, 0}};
    pod_ui_roster(&U, two, 2);
    const pod_agent_t *l5 = pod_model_find(&U.model, "l5");
    CHECK(pod_model_find(&U.model, "n0") && l5 && l5->recap[0] && (l5->src & POD_SRC_LIBRARY));
    CHECK(U.model.agent_count == POD_AGENTS_MAX);
}

// On a full roster an app's room keeps the list's order: a split's new agent between held ones stays where the ring puts
// it (it used to land last, as the agents the roster held were sent before it).
static void full_roster_room_keeps_the_list_order(void) {
    static char ids[POD_AGENTS_MAX + 1][8];
    pod_roster_row_t rows[POD_AGENTS_MAX];
    fresh_apps();
    pod_ui_apps(&U, APPS3, 3, "codex", 0);
    snprintf(ids[POD_AGENTS_MAX], 8, "n0");
    for (int i = 0; i < POD_AGENTS_MAX; i++) {
        snprintf(ids[i], 8, "r%d", i);
        rows[i] = (pod_roster_row_t){ids[i], ids[i], "codex", "mac", "codex", 0};
    }
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);
    CHECK(U.model.agent_count == POD_AGENTS_MAX);
    // [r0, r1, r2, …, r31] -> [r1, n0, r0, r2, …, r30]: a new agent between held ones, and r31 leaves
    const char *next[POD_AGENTS_MAX] = {ids[1], ids[POD_AGENTS_MAX], ids[0]};
    for (int i = 3; i < POD_AGENTS_MAX; i++) next[i] = ids[i - 1];
    char want[POD_AGENTS_MAX * 8] = "";
    for (int i = 0; i < POD_AGENTS_MAX; i++) {
        rows[i] = (pod_roster_row_t){next[i], next[i], "codex", "mac", "codex", 0};
        snprintf(want + strlen(want), sizeof want - strlen(want), "%s%s", i ? " " : "", next[i]);
    }
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);
    const pod_agent_t *l[POD_AGENTS_MAX];
    const int n = pod_app_agents(&U.model, "codex", l, POD_AGENTS_MAX);
    char room[POD_AGENTS_MAX * 8] = "";
    for (int i = 0; i < n; i++) snprintf(room + strlen(room), sizeof room - strlen(room), "%s%s", i ? " " : "", l[i]->id);
    CHECK(!strcmp(room, want));
}

// A list names its agents only while it is fed: on a full roster the next list's new agents still take the places of
// the ones the last list named and this one does not.
static void full_roster_names_only_the_list_in_progress(void) {
    static char ids[POD_AGENTS_MAX][8], nids[POD_AGENTS_MAX][8];
    pod_roster_row_t rows[POD_AGENTS_MAX];
    memset(&U, 0, sizeof U);
    pod_ui_init(&U);
    pod_model_reset(&U.model);
    for (int i = 0; i < POD_AGENTS_MAX; i++) rows[i] = roster_row(ids[i], "r", i);
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);   // the same list again: it names every agent the roster holds
    for (int i = 0; i < POD_AGENTS_MAX; i++) rows[i] = roster_row(nids[i], "n", i);
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);
    int n = 0;
    for (int i = 0; i < POD_AGENTS_MAX; i++) n += pod_model_find(&U.model, nids[i]) != NULL;
    CHECK(n == POD_AGENTS_MAX && U.model.agent_count == POD_AGENTS_MAX);
}

static void apps_switch_off_turns_home_to_tabs(void) {
    fresh_apps();
    U.model.selected = 0;   // the first tab, not the last one the clamp from the app pages would reach anyway
    act(POD_A_SCROLL, POD_HOME_APP0 - top()->scroll);   // level 1, on ChatGPT's card
    CHECK(!U.nav.home_tabs && top()->scroll == POD_HOME_APP0);
    pod_out_t o = pod_ui_apps_switch(&U, false);   // in this call: Home lists the tabs, on the selected one
    CHECK(o.fx == POD_FX_NONE && !U.nav.home_tabs && top()->scroll == 0);
    pod_ui_apps_switch(&U, true);   // back on: level 1, on the Harness card
    CHECK(!U.nav.home_tabs && top()->scroll == POD_HOME_HARNESS);
}

// ---- Needs you cards: the glue's rows (take and its guards, the screen over the stack, texts, wake edges) ----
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
// C1 and C3 may take the screen; C2 waits in Notices. The daemon does not take needs.ignore: the ✕ sets aside.
static ht_need_t C1, C2, C3;
static void needs_fresh(void) {
    fresh();
    pod_ui_needs_on(&U, true, true, false, 0);
    C1 = need_("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true);
    C2 = need_("c2", "a3", HT_NEED_CARD, HT_NEED_VOICE, false);
    C3 = need_("c3", "a4", HT_NEED_CARD, HT_NEED_VOICE, true);
}
// The same with a daemon that takes needs.ignore: the ✕ clears its row.
static void needs_ignoring(void) {
    needs_fresh();
    pod_ui_needs_on(&U, true, true, true, 0);
}
static bool feed(int n, const ht_need_t *rows, uint32_t t) { return pod_ui_needs(&U, rows, n, n, t); }
static bool holds(const char *id) {
    for (int i = 0; i < U.model.needs.count; i++) if (!strcmp(U.model.needs.row[i].id, id)) return true;
    return false;
}
static const char *page_id(void) { const ht_need_t *p = ht_needs_page(&U.model.needs); return p ? p->id : ""; }
static char asked[2][16];
static int asks(uint32_t t) { return pod_ui_take_text_asks(&U, t, asked); }
static bool no_slots(void) { return !U.model.texts.slot[0].id[0] && !U.model.texts.slot[1].id[0]; }
// The whole text landed for that id, or NULL.
static const char *held_text(const char *id) {
    for (int i = 0; i < 2; i++) {
        const ht_need_text_t *s = &U.model.texts.slot[i];
        if (s->held && !strcmp(s->id, id)) return s->text;
    }
    return NULL;
}

static void take_and_guards(void) {
    needs_fresh();
    to_agent(0, 1);   // a2's screen
    U.touched = true;
    U.last_touch_ms = 1000;
    CHECK(!feed(1, (ht_need_t[]){C1}, 1500) && !pod_ui_card_up(&U));   // the frame alone opens nothing
    CHECK(!pod_ui_needs_take(&U, 2999) && !pod_ui_card_up(&U));       // the last touch 1999 ms old
    CHECK(pod_ui_needs_take(&U, 3000) && pod_ui_card_up(&U) && !strcmp(page_id(), "c1"));
    CHECK(U.model.needs.row[0].state == HT_NEED_OPENED && U.model.needs.by_itself);
    CHECK(!pod_ui_needs_take(&U, 3100));                              // once
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a2"));          // the stack stays under it
    // A row while the card is up raises N alone.
    feed(2, (ht_need_t[]){C3, C1}, 4000);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c1") && U.model.needs.total == 2 && !pod_ui_needs_take(&U, 9000));
    // Set aside, the row that waited takes the screen; set aside too, neither opens by itself again.
    CHECK(pod_ui_card_aside(&U, 9000) && !pod_ui_card_up(&U));
    CHECK(pod_ui_needs_take(&U, 9000) && !strcmp(page_id(), "c3"));
    CHECK(pod_ui_card_aside(&U, 10000) && !pod_ui_card_up(&U));
    feed(2, (ht_need_t[]){C3, C1}, 11000);
    CHECK(!pod_ui_needs_take(&U, 20000) && !pod_ui_card_up(&U));
    // Each guard holds a waiting row, which takes the screen once it clears: the link, the update, Talk, a finger.
    for (int g = 0; g < 4; g++) {
        needs_fresh();
        to_agent(0, 0);   // a1 works
        if (g == 0) pod_ui_link(&U, false);
        if (g == 1) pod_ui_ota(&U, "0.1.1", "0.1.2", 10, false);
        if (g == 2) act(POD_A_TALK, 0);
        if (g == 3) U.down = true;
        feed(1, (ht_need_t[]){C1}, 1000);
        CHECK(!pod_ui_needs_take(&U, 5000) && !pod_ui_card_up(&U));
        if (g == 0) pod_ui_link(&U, true);
        if (g == 1) pod_ui_ota(&U, NULL, NULL, -1, false);
        if (g == 2) pod_ui_talk_over(&U, 5500);
        if (g == 3) U.down = false;
        CHECK(pod_ui_needs_take(&U, 6000) && pod_ui_card_up(&U) && !strcmp(page_id(), "c1"));
    }
}

// ---- The Mac brings another app to the front while the Pro is in an app's room: the Pro follows to the new app's ring ----
// Diego 2026-12-07: the Pro on the Claude app's page, Orca brought to the front; the round dial moved to Orca's agents.
// Here ChatGPT and VS Code. ChatGPT's room on a5, opened by a host focus: no touch, no pick.
static void in_codex_room(void) {
    fresh_apps();
    ring_lands(0);
    pod_ui_focus(&U, "a5", 100);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a5") && top()->tab == POD_TAB_APP && !strcmp(top()->tab_id, "codex"));
}
// The roster with VS Code's ring, which the daemon sends after the apps frame: fresh()'s a1..a4 and two VS Code threads, v1 and v2; ChatGPT's are gone.
static pod_out_t vscode_roster(void) {
    static const pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Beta", "codex", "mac", NULL, 0},
                                            {"a3", "Gamma", "gemini", "box", NULL, 0}, {"a4", "Delta", "claude", "box", NULL, 0},
                                            {"v1", "Editor one", "claude", "mac", "vscode", 0}, {"v2", "Editor two", "claude", "mac", "vscode", 0}};
    return pod_ui_roster(&U, rows, 6);
}
static bool in_vscode_room(void) {
    return U.nav.depth == 3 && !strcmp(top()->agent, "v1") && top()->tab == POD_TAB_APP && !strcmp(top()->tab_id, "vscode");
}

static void front_app_moves_the_room(void) {
    in_codex_room();
    pod_out_t o = pod_ui_apps(&U, APPS3, 3, "vscode", 1000);
    CHECK(o.fx == POD_FX_NONE);
    o = vscode_roster();   // no agent.open: VS Code is already in front
    CHECK(o.fx == POD_FX_NONE && in_vscode_room());
    // The Mac's focus on another of VS Code's agents, before its ring, wins over the ring's first agent.
    in_codex_room();
    pod_ui_apps(&U, APPS3, 3, "vscode", 1000);
    pod_ui_focus(&U, "v2", 1100);
    vscode_roster();
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "v2") && top()->tab == POD_TAB_APP);
    // The Inbox over the room: the frame above Home still names ChatGPT, and the Pro follows as a host focus would.
    in_codex_room();
    act(POD_A_INBOX, 0);
    CHECK(U.nav.depth == 4 && top()->view == POD_V_INBOX);
    pod_ui_apps(&U, APPS3, 3, "vscode", 1000);
    vscode_roster();
    CHECK(in_vscode_room());
}

// PR5c's touch: in ChatGPT's room, a swipe to a6. Returns its lift.
static uint32_t swiped_to_a6(void) {
    in_codex_room();
    swipe(600, 400, 300, 400, 1000);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a6") && top()->tab == POD_TAB_APP);
    return 1080;
}

// A touch within POD_FOLLOW_QUIET_MS does not hold the Pro back: the round dial lands on the new ring's agent with no
// quiet (its eval, scenario PR5c, 2026-12-07), and the Pro falls back to Home on the old app's card no more.
static void front_app_follows_after_touch(void) {
    uint32_t lift = swiped_to_a6();
    pod_out_t o = pod_ui_apps(&U, APPS3, 3, "vscode", lift + POD_FOLLOW_QUIET_MS - 1);
    CHECK(o.fx == POD_FX_NONE);
    o = vscode_roster();   // no agent.open: VS Code is already in front
    CHECK(o.fx == POD_FX_NONE && in_vscode_room());
    // The Mac's focus on another of VS Code's agents wins over the ring's first agent, as with no touch, before the ring
    // and after the room opened: the swipe before the frame drops neither.
    lift = swiped_to_a6();
    pod_ui_apps(&U, APPS3, 3, "vscode", lift + 500);
    pod_ui_focus(&U, "v2", lift + 600);
    vscode_roster();
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "v2") && top()->tab == POD_TAB_APP);
    lift = swiped_to_a6();
    pod_ui_apps(&U, APPS3, 3, "vscode", lift + 500);
    vscode_roster();
    CHECK(in_vscode_room());
    pod_ui_focus(&U, "v2", lift + 600);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "v2") && top()->tab == POD_TAB_APP);
}

// Each guard keeps today's behavior: the room closes to Home on ChatGPT's card, and VS Code's ring opens nothing.
static void front_app_guards(void) {
    for (int g = 0; g < 4; g++) {
        in_codex_room();
        if (g == 0) U.down = true;
        if (g == 1) pod_ui_ota(&U, "0.1.1", "0.1.2", 10, false);
        if (g == 2) act(POD_A_TALK, 0);
        if (g == 3) {
            pod_ui_needs_on(&U, true, true, false, 200);
            feed(1, (ht_need_t[]){need_("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE, true)}, 200);
            CHECK(pod_ui_needs_take(&U, 200) && pod_ui_card_up(&U));
        }
        pod_ui_apps(&U, APPS3, 3, "vscode", 1000 + POD_FOLLOW_QUIET_MS - 1);
        vscode_roster();
        CHECK(U.nav.depth == 1 && !strcmp(U.nav.home_app, "codex"));
    }
    // On Home, Home stays where it is, also when it was just left from the room: the frame above Home still names ChatGPT.
    in_codex_room();
    act(POD_A_BACK, 0);
    CHECK(U.nav.depth == 1 && U.nav.stack[1].tab == POD_TAB_APP);
    pod_ui_apps(&U, APPS3, 3, "vscode", 1000);
    vscode_roster();
    CHECK(U.nav.depth == 1);
    // Harness in front: its agents are the tabs, so no ring room opens, though its rows name it as their app.
    in_codex_room();
    pod_ui_apps(&U, APPS3, 3, "harness", 1000);
    static const pod_roster_row_t harness_rows[] = {{"a1", "Alpha", "claude", "mac", "harness", 0}, {"a2", "Beta", "codex", "mac", "harness", 0},
                                                    {"a3", "Gamma", "gemini", "box", "harness", 0}, {"a4", "Delta", "claude", "box", "harness", 0}};
    pod_ui_roster(&U, harness_rows, 4);
    CHECK(U.nav.depth == 1);
}

static void ring_returns_true(void) {
    needs_fresh();
    ht_need_t r = C1;
    r.ring = true;
    CHECK(pod_ui_needs(&U, &r, 1, 1, 1000));
    CHECK(!pod_ui_needs(&U, &C1, 1, 1, 2000));
}

// While the card is up, a host focus, the window's tab and the start change only the stack under it.
static void card_over_stack(void) {
    needs_fresh();
    sw_select("s1");
    to_agent(0, 0);
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    U.touched = true;
    U.last_touch_ms = 1000;
    pod_ui_focus(&U, "a3", 5000);   // 4 s after the last touch
    CHECK(pod_ui_card_up(&U) && !strcmp(top()->agent, "a3"));
    CHECK(pod_ui_card_aside(&U, 5000) && !pod_ui_card_up(&U) && !strcmp(top()->agent, "a3"));
    feed(2, (ht_need_t[]){C3, C1}, 6000);
    CHECK(pod_ui_needs_take(&U, 7000) && pod_ui_card_up(&U));
    sw_select("s2");
    CHECK(pod_ui_card_up(&U) && !strcmp(top()->agent, "a4"));
    CHECK(pod_ui_card_aside(&U, 8000) && !strcmp(top()->agent, "a4"));
    // The start.
    feed_pets();
    pod_ui_link(&U, true);
    pod_ui_needs_on(&U, true, true, false, 1000);
    feed_roster();
    ht_need_t r = need_("c9", "b", HT_NEED_CARD, HT_NEED_VOICE, true);
    pod_ui_needs(&U, &r, 1, 1, 1000);
    CHECK(pod_ui_needs_take(&U, 1000) && U.nav.depth == 1);
    feed_swarms(2);
    CHECK(pod_ui_start(&U, 2000) && U.nav.depth == 3 && pod_ui_card_up(&U));
    CHECK(pod_ui_card_aside(&U, 2000) && !strcmp(top()->agent, "a"));
}

static void aside_resets_scroll(void) {
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C2}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    U.model.needs.row[0].scroll = 92;
    CHECK(!pod_ui_card_aside(&U, 1699) && pod_ui_card_up(&U));   // within the dead time of a page that came by itself
    CHECK(pod_ui_card_aside(&U, 1700) && !pod_ui_card_up(&U) && U.model.needs.row[0].scroll == 0);
    CHECK(!pod_ui_card_aside(&U, 2000));                           // none up
}

static void row_gone_closes(void) {
    needs_fresh();
    to_agent(0, 1);
    feed(2, (ht_need_t[]){C1, C3}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000) && !strcmp(page_id(), "c1"));
    feed(1, (ht_need_t[]){C3}, 2000);   // a row that may take the screen stands in its place
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c3"));
    feed(1, (ht_need_t[]){C2}, 3000);   // one that waits in Notices does not
    CHECK(!pod_ui_card_up(&U) && U.nav.depth == 3 && !strcmp(top()->agent, "a2"));
}

static void row_replaced_cancels_contact(void) {
    needs_fresh();
    to_agent(0, 0);   // a1 works: a tap here talks
    feed(2, (ht_need_t[]){C1, C3}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(1000);
    t_(true, MID_X, MID_Y, 2000);
    feed(2, (ht_need_t[]){C1, C3}, 2020);   // the same page: the contact goes on
    CHECK(U.down && !U.cancelled);
    feed(1, (ht_need_t[]){C3}, 2050);       // another row in its place
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c3"));
    CHECK(t_(true, MID_X, MID_Y, 2080).fx == POD_FX_NONE);
    CHECK(t_(false, MID_X, MID_Y, 2100).fx == POD_FX_NONE && top()->view == POD_V_AGENT && !pod_ui_talking(&U));
    // A frame that closes the screen ends the contact too.
    t_(true, MID_X, MID_Y, 3000);
    feed(0, NULL, 3050);
    CHECK(!pod_ui_card_up(&U) && U.cancelled);
    CHECK(t_(false, MID_X, MID_Y, 3100).fx == POD_FX_NONE && !pod_ui_talking(&U));
}

// Review Focus 4: a welcome without needs, and one without needsText while a text ask waits.
static void needs_off(void) {
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C2}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000) && asks(1000) == 2);
    pod_ui_needs_text(&U, "c1", "The whole text.");
    CHECK(held_text("c1"));
    pod_ui_needs_on(&U, false, false, false, 1500);
    CHECK(!pod_ui_card_up(&U) && U.model.needs.count == 0 && no_slots());
    pod_ui_needs_on(&U, true, true, false, 1500);
    feed(2, (ht_need_t[]){C1, C2}, 2000);
    CHECK(pod_ui_needs_take(&U, 2000));   // its asks wait for the next take
    pod_ui_needs_on(&U, true, false, false, 2000);
    CHECK(pod_ui_card_up(&U) && no_slots() && asks(2000) == 0 && asks(5000) == 0);
    feed(2, (ht_need_t[]){C1, C2}, 6000);
    CHECK(no_slots() && asks(6000) == 0);
}

// The ✕ clears its row while the last welcome, the keepalive's too, named needs and needsIgnore.
static void ignore_follows_welcome(void) {
    needs_ignoring();
    CHECK(U.nav.card.ignore_on);
    pod_ui_needs_on(&U, true, true, false, 1000);
    CHECK(!U.nav.card.ignore_on);
    pod_ui_needs_on(&U, false, false, true, 2000);
    CHECK(!U.nav.card.ignore_on);
    pod_ui_needs_on(&U, true, true, true, 3000);
    CHECK(U.nav.card.ignore_on);
}

static void text_asks(void) {
    needs_fresh();
    ht_need_t w = need_("w1", "a4", HT_NEED_WAIT, 0, false);
    feed(3, (ht_need_t[]){C1, C2, w}, 1000);
    CHECK(asks(1000) == 0);   // no page up: nothing asked
    CHECK(pod_ui_needs_take(&U, 1000));
    CHECK(asks(1000) == 2 && !strcmp(asked[0], "c1") && !strcmp(asked[1], "c2"));
    CHECK(asks(1000) == 0);
    feed(3, (ht_need_t[]){C1, C2, w}, 1500);   // a frame within the second asks nothing again
    CHECK(asks(1500) == 0 && asks(1999) == 0);
    CHECK(asks(2000) == 2);                    // once more
    CHECK(asks(5000) == 0);                    // and no more
    // A landed text stops its retry; an answer for an id no slot holds is dropped.
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C2}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000) && asks(1000) == 2);
    pod_ui_needs_text(&U, "c1", "The whole text.");
    pod_ui_needs_text(&U, "zz", "Not asked.");
    CHECK(held_text("c1") && !strcmp(held_text("c1"), "The whole text.") && !held_text("zz"));
    CHECK(asks(2000) == 1 && !strcmp(asked[0], "c2"));
}

// The link goes: the rows, their whole texts and the screen go, as the round dial's session_down forgets them
// (ui_needs_forget), with the texts still to ask. Nothing takes the screen until the link is back.
static void link_down_forgets_rows(void) {
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C2}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    pod_ui_needs_text(&U, "c1", "The whole text.");
    pod_ui_link(&U, false);
    CHECK(!pod_ui_card_up(&U) && U.model.needs.count == 0 && no_slots() && asks(1000) == 0 && asks(5000) == 0);
    CHECK(!pod_ui_card_aside(&U, 2000));
    feed(2, (ht_need_t[]){C3, C1}, 3000);
    CHECK(!pod_ui_needs_take(&U, 9000) && !pod_ui_card_up(&U));
    pod_ui_link(&U, true);
    CHECK(pod_ui_needs_take(&U, 9000) && !strcmp(page_id(), "c3"));
}

static void no_toast_over_card(void) {
    needs_fresh();
    calm();
    to_agent(0, 2);   // a3's recap: a room that shows a toast
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    CHECK(pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000));
    render(1000);
    CHECK(!U.frame.banner && !find(POD_A_BANNER) && pod_model_unread_find(&U.model, "a1"));
    CHECK(pod_ui_card_aside(&U, 2000));
    render(2000);
    CHECK(U.frame.banner);   // set aside within its 5 s: the room's toast
}

static void wake_edges(void) {
    needs_fresh();
    act(POD_A_INBOX, 0);
    render(1000);
    U.touched = true;
    U.last_touch_ms = 8500;
    CHECK(pod_ui_wake_ms(&U, 10000) > 500);
    feed(2, (ht_need_t[]){C1, C2}, 10000);
    CHECK(pod_ui_wake_ms(&U, 10000) == 500);    // a waiting row: the 2 s quiet's end
    pod_ui_link(&U, false);
    CHECK(top()->view == POD_V_TABS && pod_ui_wake_ms(&U, 10000) <= POD_PH_ANIM_MS);   // Notices closed: the first screen's own beat
    t_(true, 200, 20, 8400); t_(false, 200, 120, 8500);   // the swipe down, unlinked, within the quiet: no Notices to wake for
    CHECK(top()->view == POD_V_TABS && pod_ui_wake_ms(&U, 10000) <= POD_PH_ANIM_MS);
    pod_ui_link(&U, true);
    feed(2, (ht_need_t[]){C1, C2}, 10000);   // the drop forgot the rows: they come again, here as new ones
    CHECK(pod_ui_needs_take(&U, 10500));
    CHECK(pod_ui_wake_ms(&U, 10800) == 400);    // the dead time's end
    CHECK(pod_ui_wake_ms(&U, 11300) == 200);    // the text retry
    pod_ui_needs_text(&U, "c1", "One.");
    pod_ui_needs_text(&U, "c2", "Two.");
    CHECK(pod_ui_wake_ms(&U, 11300) > 500);
    CHECK(ht_needs_send(&U.model.needs, "c1", HT_NEED_CLARIFY, "c-1", 12000));
    CHECK(pod_ui_wake_ms(&U, 12000 + 79500) == 500);   // the Clarify's 80 s
}

// ---- Needs you cards: touch on the card screen ----
#define LETTER_Y 150                      // in the letter of a one-line page
#define X_TAP 654, 52                     // ✕
#define REPLY_TAP 205, 646                // Reply beside Clarify
#define CLARIFY_TAP 515, 646
static char LONG[960];
static int scroll_of(void) { return ht_needs_page(&U.model.needs)->scroll; }
static const pod_hit_t *need_hit(const char *id) {
    for (int i = 0; i < U.frame.hit_count; i++)
        if (U.frame.hits[i].action == POD_A_NEED && !strcmp(U.frame.hits[i].id, id)) return &U.frame.hits[i];
    return NULL;
}
// A drag of the finger from y0 to y1 on the letter.
static void drag(int y0, int y1, uint32_t t) { t_(true, 360, y0, t); t_(true, 360, y1, t + 50); t_(false, 360, y1, t + 100); }
// a1's room under the card (a tap there talks, a drag scrolls its pane); c1 (Reply and Clarify), c3 (Reply), c2 (Reply,
// in Notices). c1's page came by itself at 1000 and draws its whole text, far longer than the window.
static void card_long(void) {
    needs_fresh();
    to_agent(0, 0);
    feed(3, (ht_need_t[]){C1, C3, C2}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    LONG[0] = 0;
    for (int i = 0; i < 100; i++) strcat(LONG, "Ship it? ");
    LONG[strlen(LONG) - 1] = 0;
    pod_ui_needs_text(&U, "c1", LONG);
    render(2000);
    CHECK(U.model.needs_lines > 20);
}
// The same with c1's one-line page alone.
static void card_short(void) {
    needs_fresh();
    to_agent(0, 0);
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(2000);
}
// #4844: the header's open is the room's; over a Needs you card a tap in the band is the card's alone.
static void card_band_tap_opens_no_room(void) {
    card_short();
    U.frame.hit_count = 0;   // on none of the card's hits
    CHECK(tap_(MID_X, 20, 3000).fx == POD_FX_NONE && pod_ui_card_up(&U) && !strcmp(top()->agent, "a1"));
}

static void drag_scrolls(void) {
    card_long();
    const int16_t room = top()->scroll;
    t_(true, 360, 400, 2000);
    t_(true, 360, 300, 2050);
    CHECK(scroll_of() == 100);
    t_(true, 360, 200, 2100);
    CHECK(scroll_of() == 200);
    CHECK(t_(false, 360, 200, 2150).fx == POD_FX_NONE && pod_ui_card_up(&U) && scroll_of() == 200);
    CHECK(sc_events == 0 && top()->scroll == room && !pod_ui_talking(&U));
    drag(300, 350, 3000);   // the next drag starts where this one left it
    CHECK(scroll_of() == 150);
    // Set aside under the finger: the rest of the contact is nobody's.
    t_(true, 360, 400, 4000);
    t_(true, 360, 300, 4050);
    CHECK(scroll_of() == 250 && pod_ui_card_aside(&U, 4060));
    t_(true, 360, 100, 4100);
    CHECK(t_(false, 360, 100, 4150).fx == POD_FX_NONE && sc_events == 0 && top()->scroll == room && !pod_ui_talking(&U));
}

static void drag_clamps(void) {
    card_long();
    const int end = ht_needs_scroll_end(U.model.needs_lines, HT_NEEDS_WINDOW);
    CHECK(end > 500);
    drag(300, 500, 2000);   // pulled down at the top
    CHECK(scroll_of() == 0);
    for (int i = 0; i < 6; i++) drag(520, 120, 3000 + 1000 * i);
    CHECK(scroll_of() == end);
    // 1:1 from where the drag began: past the end and back, it moves once the finger is back below where it began.
    t_(true, 360, 300, 10000);
    t_(true, 360, 100, 10050);
    CHECK(scroll_of() == end);
    t_(true, 360, 400, 10100);
    CHECK(scroll_of() == end - 100);
    t_(false, 360, 400, 10150);
    // Under the daemon's line the window is a line shorter.
    strcpy(U.model.needs.line_id, "c1");
    strcpy(U.model.needs.line, "Not sent. Try again.");
    render(11000);
    drag(520, 120, 11000);
    drag(520, 120, 12000);
    CHECK(scroll_of() == ht_needs_scroll_end(U.model.needs_lines, HT_NEEDS_WINDOW_LINE) && scroll_of() == end + HT_NEEDS_PITCH);
}

static void drag_from_button_presses_nothing(void) {
    card_long();
    t_(true, REPLY_TAP, 2000);
    t_(true, 205, 590, 2050);
    CHECK(t_(false, REPLY_TAP, 2100).fx == POD_FX_NONE);   // back on Reply
    t_(true, CLARIFY_TAP, 3000);
    t_(true, 560, 646, 3050);
    CHECK(t_(false, CLARIFY_TAP, 3100).fx == POD_FX_NONE);   // back on Clarify
    CHECK(!U.nav.card.replying && !U.model.needs.sending[0] && scroll_of() == 0 && pod_ui_card_up(&U) && !strcmp(page_id(), "c1"));
}

static void swipe_turns(void) {
    card_long();
    drag(400, 300, 2000);   // c1 read 100 px down
    swipe(600, 300, 200, 310, 3000);
    CHECK(!strcmp(page_id(), "c3") && scroll_of() == 0 && pod_ui_card_up(&U));
    CHECK(U.nav.depth == 3 && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1"));
    swipe(600, 300, 200, 310, 4000);
    CHECK(!strcmp(page_id(), "c2"));
    swipe(600, 300, 200, 310, 5000);   // the last page: nothing moves
    CHECK(!strcmp(page_id(), "c2") && pod_ui_card_up(&U));
    swipe(200, 300, 600, 310, 6000);
    swipe(200, 300, 600, 310, 7000);
    CHECK(!strcmp(page_id(), "c1") && scroll_of() == 100);   // back where it was left
    swipe(200, 300, 600, 310, 8000);   // the first page: nothing moves
    CHECK(!strcmp(page_id(), "c1") && pod_ui_card_up(&U) && !strcmp(top()->agent, "a1") && sc_events == 0);
}

static void bottom_edge_aside(void) {
    card_long();
    drag(400, 300, 2000);
    swipe(360, 600, 360, 450, 3000);   // above the bottom edge: nothing
    CHECK(pod_ui_card_up(&U) && scroll_of() == 100);
    swipe(205, 650, 205, 520, 4000);   // from the bottom edge, on Reply
    CHECK(!pod_ui_card_up(&U) && !U.nav.card.replying && U.model.needs.row[0].scroll == 0);
    CHECK(U.nav.depth == 3 && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1"));
}

// A daemon that does not take needs.ignore: the ✕ sets the card aside, its row kept.
static void x_aside_older_daemon(void) {
    card_short();
    CHECK(tap_(X_TAP, 2000).fx == POD_FX_NONE && !pod_ui_card_up(&U) && holds("c1"));
    CHECK(U.nav.depth == 3 && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1") && !pod_ui_talking(&U));
}

// To a daemon that takes needs.ignore, from a1's room under c1's page of these rows, which came by itself at 1000:
// the ✕, lifted at 2050.
static pod_out_t x_on_c1(int n, const ht_need_t *rows) {
    to_agent(0, 0);
    feed(n, rows, 1000);
    CHECK(U.nav.card.ignore_on && pod_ui_needs_take(&U, 1000) && !strcmp(page_id(), "c1"));
    render(2000);
    return tap_(X_TAP, 2000);
}

// The ✕ clears c1: needs.ignore for it, and the next page comes by itself, k/N one less, over the same room.
static void x_ignore_next(void) {
    needs_ignoring();
    const pod_out_t o = x_on_c1(3, (ht_need_t[]){C1, C3, C2});
    CHECK(o.fx == POD_FX_NEEDS_IGNORE && !strcmp(o.row, "c1") && !o.agent[0]);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c3") && U.model.needs.by_itself && !holds("c1"));
    CHECK(U.model.needs.count == 2 && U.model.needs.total == 2);
    CHECK(U.nav.depth == 3 && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1") && !pod_ui_talking(&U));
}

// The after-send rule: a row that waited in Notices alone follows too, and nothing takes the screen after it.
static void x_ignore_notices_row(void) {
    needs_ignoring();
    CHECK(x_on_c1(2, (ht_need_t[]){C1, C2}).fx == POD_FX_NEEDS_IGNORE);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c2") && U.model.needs.by_itself);
    CHECK(!pod_ui_needs_take(&U, 2100) && !strcmp(page_id(), "c2"));
}

// The last row: the screen closes to the room under it, not to the agent's.
static void x_ignore_last(void) {
    needs_ignoring();
    CHECK(x_on_c1(1, (ht_need_t[]){C1}).fx == POD_FX_NEEDS_IGNORE);
    CHECK(!pod_ui_card_up(&U) && U.model.needs.count == 0 && U.model.needs.total == 0);
    CHECK(U.nav.depth == 3 && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1") && !pod_ui_talking(&U));
}

// Review Focus 1: a second tap on the ✕ lands on c3, which came by itself at the first one's lift (2050). Its dead time
// holds it, so c3 stays; a tap 700 ms after it came clears c3.
static void x_ignore_double_tap(void) {
    x_ignore_next();
    render(2100);
    CHECK(tap_(X_TAP, 2600).fx == POD_FX_NONE && pod_ui_card_up(&U) && !strcmp(page_id(), "c3") && holds("c3"));
    const pod_out_t o = tap_(X_TAP, 2750);
    CHECK(o.fx == POD_FX_NEEDS_IGNORE && !strcmp(o.row, "c3") && !o.agent[0] && !holds("c3"));
}

// The glass as the ✕ on c1 left it: c3's page, or after the last row none.
static bool as_left(bool last) { return last ? !pod_ui_card_up(&U) : pod_ui_card_up(&U) && !strcmp(page_id(), "c3"); }
// Review Focus 3: a frame sent before the daemon took the ✕ brings c1 back for a moment (taking, as any frame after its
// first, with no ring). It moves nothing on the glass and takes no screen; the answer's list takes it away.
static void x_ignore_frame_in_flight(void) {
    for (int last = 0; last < 2; last++) {
        needs_ignoring();
        const ht_need_t old[2] = {C1, C3};
        const int n = last ? 1 : 2;
        CHECK(x_on_c1(n, old).fx == POD_FX_NEEDS_IGNORE && as_left(last));
        CHECK(!feed(n, old, 2100) && holds("c1") && as_left(last));
        CHECK(!pod_ui_needs_take(&U, 2110) && as_left(last));
        feed(n - 1, old + 1, 2150);
        CHECK(!holds("c1") && as_left(last));
    }
}

// The side button and the swipe up from the bottom edge set aside, to a daemon that takes needs.ignore too: the row stays.
static void aside_with_ignore(void) {
    for (int edge = 0; edge < 2; edge++) {
        needs_ignoring();
        to_agent(0, 0);
        feed(1, (ht_need_t[]){C1}, 1000);
        CHECK(pod_ui_needs_take(&U, 1000));
        render(2000);
        if (edge) {
            t_(true, 205, 650, 2000);
            t_(true, 205, 585, 2040);
            CHECK(t_(false, 205, 520, 2080).fx == POD_FX_NONE);
        } else {
            CHECK(pod_ui_card_aside(&U, 2000));
        }
        CHECK(!pod_ui_card_up(&U) && holds("c1") && U.model.needs.total == 1);
    }
}

static void pull_down_nothing(void) {
    card_long();
    swipe(360, 10, 360, 300, 2000);   // from the top band
    CHECK(pod_ui_card_up(&U) && U.nav.depth == 3 && top()->view == POD_V_AGENT && scroll_of() == 0);
    swipe(360, 52, 360, 400, 3000);   // from the name, at the top already
    CHECK(pod_ui_card_up(&U) && U.nav.depth == 3 && top()->view == POD_V_AGENT && scroll_of() == 0 && sc_events == 0);
}

static void tap_letter_opens(void) {
    card_short();
    pod_out_t o = tap_(360, LETTER_Y, 2000);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a2") && !strcmp(o.row, "c1"));
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c1") && !strcmp(top()->agent, "a1") && !pod_ui_talking(&U));
    o = tap_(360, 52, 3000);   // the name
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a2") && !strcmp(o.row, "c1") && pod_ui_card_up(&U));
}

// Q4: a pane question's page.
static pod_nav_t NAV2;
static pod_model_t MODEL2;
static void tap_pane_row(void) {
    needs_fresh();
    to_agent(0, 0);
    ht_need_t p = need_("p1", "a3", HT_NEED_PANE, 0, true);
    feed(1, &p, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(2000);
    // What a Notices row's POD_A_FOLLOW does from the stack under the card.
    NAV2 = U.nav;
    MODEL2 = U.model;
    const pod_out_t want = pod_nav_act(&NAV2, &MODEL2, POD_A_FOLLOW, (int)(pod_model_find(&MODEL2, "a3") - MODEL2.agents), 2050);
    pod_out_t o = tap_(360, LETTER_Y, 2000);
    CHECK(!pod_ui_card_up(&U) && o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a3") && o.row[0] == 0);
    CHECK(o.fx == want.fx && !strcmp(o.agent, want.agent) && U.nav.depth == NAV2.depth && !strcmp(top()->agent, "a3"));
    for (int i = 0; i < U.nav.depth; i++)
        CHECK(U.nav.stack[i].view == NAV2.stack[i].view && !strcmp(U.nav.stack[i].agent, NAV2.stack[i].agent) &&
              !strcmp(U.nav.stack[i].tab_id, NAV2.stack[i].tab_id) && U.nav.stack[i].scroll == NAV2.stack[i].scroll);
    // An agent the Pro does not hold: a card's tap, and the page stays.
    needs_fresh();
    to_agent(0, 0);
    p = need_("p2", "zz", HT_NEED_PANE, 0, true);
    feed(1, &p, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(2000);
    o = tap_(360, LETTER_Y, 2000);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "zz") && !strcmp(o.row, "p2"));
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "p2") && !strcmp(top()->agent, "a1"));
}

static void dead_time(void) {
    needs_fresh();
    to_agent(0, 0);
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(1000);
    CHECK(tap_(360, LETTER_Y, 1650).fx == POD_FX_NONE && !pod_ui_talking(&U));
    CHECK(tap_(X_TAP, 1699).fx == POD_FX_NONE && pod_ui_card_up(&U));   // +699 ms
    t_(true, X_TAP, 1650);   // begun within it, lifted past it
    CHECK(t_(false, X_TAP, 1900).fx == POD_FX_NONE && pod_ui_card_up(&U));
    CHECK(tap_(360, LETTER_Y, 1700).fx == POD_FX_AGENT_OPEN);   // +700 ms
    tap_(X_TAP, 1800);
    CHECK(!pod_ui_card_up(&U));
    // A page opened from Notices has none.
    act(POD_A_INBOX, 0);
    render(5000);
    CHECK(need_hit("c1"));
    tap_hit(need_hit("c1"), 5000);
    CHECK(pod_ui_card_up(&U) && !U.model.needs.by_itself);
    render(5050);
    tap_(X_TAP, 5060);
    CHECK(!pod_ui_card_up(&U));
}

static void notices_row_opens_page(void) {
    needs_fresh();
    feed(2, (ht_need_t[]){C2, C1}, 1000);   // c2 waits in Notices; c1 is not taken
    act(POD_A_INBOX, 0);
    render(1000);
    CHECK(need_hit("c2"));
    CHECK(tap_hit(need_hit("c2"), 1000).fx == POD_FX_NONE);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c2") && !U.model.needs.by_itself && top()->view == POD_V_INBOX);
    // The row went between the draw and the tap: nothing opens.
    CHECK(pod_ui_card_aside(&U, 2000));
    render(2000);
    CHECK(need_hit("c1"));
    const pod_hit_t h = *need_hit("c1");
    feed(1, (ht_need_t[]){C2}, 2500);
    tap_hit(&h, 3000);
    CHECK(!pod_ui_card_up(&U) && top()->view == POD_V_INBOX);
}

static void reply_tap(void) {
    card_short();
    const pod_card_t *c = &U.nav.card;
    pod_out_t o = tap_(REPLY_TAP, 2000);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a2") && !strcmp(o.row, "c1"));
    CHECK(c->replying && !c->reply_sending && c->reply_ms == 2050 && !strcmp(c->reply_row, "c1") && !strcmp(c->reply_agent, "a2") &&
          !strcmp(c->reply_name, "Beta") && !strcmp(c->reply_engine, "codex"));
    CHECK(!strcmp(U.model.needs.sending, "c1") && U.model.needs.sending_kind == HT_NEED_VOICE);
    CHECK(pod_ui_card_up(&U) && top()->view == POD_V_AGENT && !pod_ui_talking(&U));
    // The next tap, anywhere and before the scene is drawn, ends it.
    o = tap_(X_TAP, 3000);
    CHECK(o.fx == POD_FX_VOICE_END && !strcmp(o.agent, "a2") && o.row[0] == 0 && c->reply_sending && c->reply_ms == 3050 && pod_ui_card_up(&U));
    render(3100);
    CHECK(tap_(360, 360, 3200).fx == POD_FX_NONE && c->replying && c->reply_sending);
    swipe(600, 300, 200, 310, 3300);
    CHECK(pod_ui_card_up(&U) && c->replying && !strcmp(page_id(), "c1"));
}

static void clarify_tap(void) {
    card_short();
    pod_out_t o = tap_(CLARIFY_TAP, 2000);
    CHECK(o.fx == POD_FX_CLARIFY && !strcmp(o.agent, "a2") && !strcmp(o.row, "c1"));
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c1") && !U.model.needs.sending[0] && !U.nav.card.replying);
}

static void dim_presses_nothing(void) {
    card_short();
    CHECK(ht_needs_send(&U.model.needs, "c1", HT_NEED_CLARIFY, "c-1", 1500));
    render(2000);
    CHECK(tap_(REPLY_TAP, 2000).fx == POD_FX_NONE && tap_(CLARIFY_TAP, 2100).fx == POD_FX_NONE);
    CHECK(!U.nav.card.replying && pod_ui_card_up(&U) && !pod_ui_talking(&U));
    // The link down closes the card: drawn after, and on the card's last frame.
    for (int k = 0; k < 2; k++) {
        card_short();
        if (k == 0) { pod_ui_link(&U, false); render(2000); }
        if (k == 1) pod_ui_link(&U, false);
        CHECK(tap_(REPLY_TAP, 2000).fx == POD_FX_NONE && tap_(CLARIFY_TAP, 2100).fx == POD_FX_NONE);
        CHECK(!U.nav.card.replying && !U.model.needs.sending[0] && !pod_ui_card_up(&U) && !pod_ui_talking(&U));
    }
}

// A finger on the glass when the link goes: what it touched went to the first screen with the cards, the room or the card,
// so its lift opens nothing, as the round dial cancels input when it goes unconnected.
static void link_down_drops_the_contact(void) {
    for (int notices = 0; notices < 2; notices++) {
        fresh();
        if (notices) act(POD_A_INBOX, 0);
        render(1000);
        const pod_hit_t *h = find(notices ? POD_A_FOLLOW : POD_A_ENTER_TAB);   // a4's row (it asks), or Build's card
        CHECK(h);
        const int x = h->x + h->w / 2, y = h->y + h->h / 2;
        t_(true, x, y, 1000);
        pod_ui_link(&U, false);
        CHECK(t_(false, x, y, 1050).fx == POD_FX_NONE && U.nav.depth == 1 && top()->view == POD_V_TABS);
    }
    card_short();
    t_(true, 360, LETTER_Y, 3000);
    pod_ui_link(&U, false);
    CHECK(t_(false, 360, LETTER_Y, 3050).fx == POD_FX_NONE && !pod_ui_card_up(&U) && U.nav.depth == 1);
}

// A pane question's page when the link goes: it closes with its row, so a tap where its question was opens no room
// and sends nothing.
static void link_down_closes_the_card(void) {
    needs_fresh();
    to_agent(0, 0);
    ht_need_t p = need_("p1", "a3", HT_NEED_PANE, 0, true);
    feed(1, &p, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(2000);
    pod_ui_link(&U, false);
    CHECK(!pod_ui_card_up(&U) && U.model.needs.count == 0 && U.nav.depth == 1);
    render(2500);
    CHECK(tap_(360, LETTER_Y, 3000).fx == POD_FX_NONE && !pod_ui_card_up(&U) && U.nav.depth == 1 && top()->view == POD_V_TABS);
}

// The link back: the daemon's resync sends the rows that stood before its greeting with no ring and no take
// (cli/src/cable/needs.ts), so they wait in Notices: no beep or wake, no screen, no wake edge for a new row. A row new
// since the greeting still rings and takes.
static void relink_resent_rows_wait(void) {
    needs_fresh();
    ht_need_t r = C1;
    r.ring = true;
    CHECK(feed(1, &r, 1000) && pod_ui_needs_take(&U, 1000));
    pod_ui_link(&U, false);
    pod_ui_link(&U, true);
    pod_ui_needs_on(&U, true, true, false, 2000);   // the welcome
    act(POD_A_INBOX, 0);
    U.touched = true;
    U.last_touch_ms = 8500;
    ht_need_t q1 = C1, q3 = C3;
    q1.take = q3.take = false;
    CHECK(!feed(2, (ht_need_t[]){q1, q3}, 10000));
    CHECK(pod_ui_wake_ms(&U, 10000) > 500 && !pod_ui_needs_take(&U, 10500) && !pod_ui_card_up(&U));
    render(10500);
    CHECK(need_hit("c1") && need_hit("c3") && top()->view == POD_V_INBOX);
    ht_need_t n4 = need_("c4", "a1", HT_NEED_CARD, HT_NEED_VOICE, true);
    n4.ring = true;
    CHECK(feed(3, (ht_need_t[]){n4, q1, q3}, 11000));
    CHECK(pod_ui_needs_take(&U, 11000) && pod_ui_card_up(&U) && !strcmp(page_id(), "c4"));
}

// Review Focus 1: a frame under a drag.
static void frame_mid_drag(void) {
    card_long();
    t_(true, 360, 400, 2000);
    t_(true, 360, 300, 2050);
    CHECK(scroll_of() == 100);
    feed(3, (ht_need_t[]){C3, C1, C2}, 2060);   // c1 moves down a place: the drag stays on it
    CHECK(!strcmp(page_id(), "c1") && U.model.needs.index == 1 && U.down && !U.cancelled);
    t_(true, 360, 200, 2100);
    CHECK(scroll_of() == 200 && U.model.needs.row[0].scroll == 0);
    CHECK(t_(false, 360, 200, 2150).fx == POD_FX_NONE && pod_ui_card_up(&U));
    // One that removes it: c3's page comes, and the rest of the drag is nobody's.
    t_(true, 360, 400, 3000);
    t_(true, 360, 350, 3050);
    CHECK(scroll_of() == 250);
    feed(2, (ht_need_t[]){C3, C2}, 3060);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c3") && U.cancelled);
    t_(true, 360, 100, 3100);
    CHECK(scroll_of() == 0 && U.model.needs.row[1].scroll == 0);
    CHECK(t_(false, 360, 100, 3150).fx == POD_FX_NONE && pod_ui_card_up(&U) && !strcmp(page_id(), "c3"));
    CHECK(sc_events == 0 && !pod_ui_talking(&U));
}

// ---- Needs you cards: Reply and Clarify outcomes ----
#define REQ "c-0000000100000002"
#define REQ2 "c-0000000300000004"
#define REPLY_ALONE_TAP 360, 646
enum { K_TEXT = 1, K_RECT_AA = 4 };   // the run kinds, as test_ph_need.c reads them
static const ht_run_t *text_of(const char *t) {
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, t)) return &S.runs[i];
    return NULL;
}
static int letter_y(void) {
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_RECT_AA && S.runs[i].x == 40 && S.runs[i].w == 640) return S.runs[i].y;
    return -1;
}
static bool on_agent(const char *id) { return U.nav.depth == 3 && !strcmp(top()->agent, id) && top()->view != POD_V_TALK; }
static void reply_up(void) { CHECK(tap_(REPLY_TAP, 2000).fx == POD_FX_VOICE_BEGIN && pod_ui_replying(&U)); }
// c1's Clarify pressed at t, and its press out (what pro_app's perform does with the effect).
static void clarify_out(uint32_t t, const char *request) {
    CHECK(tap_(CLARIFY_TAP, t).fx == POD_FX_CLARIFY);
    CHECK(pod_ui_clarify(&U, "c1", "a2", request, t + 60));
}
// a1's room under c1's page and c3's.
static void card_two(void) {
    needs_fresh();
    to_agent(0, 0);
    feed(2, (ht_need_t[]){C1, C3}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(2000);
}

static void reached_follows(void) {
    // Held: its agent's screen, and the card closes over it.
    card_short();
    reply_up();
    CHECK(tap_(X_TAP, 3000).fx == POD_FX_VOICE_END && pod_ui_replying(&U));   // sent: the Reply's still
    CHECK(pod_ui_reply_reached(&U, "a2", 4000));
    CHECK(!pod_ui_replying(&U) && !pod_ui_card_up(&U) && on_agent("a2") && !U.model.needs.sending[0]);
    CHECK(!pod_ui_reply_reached(&U, "a2", 5000) && on_agent("a2"));   // no Reply out: not the card's
    // Not held, another page there: that page, come by itself; also when the row went meanwhile.
    ht_need_t z = need_("z1", "zz", HT_NEED_CARD, HT_NEED_VOICE, true);
    for (int gone = 0; gone < 2; gone++) {
        needs_fresh();
        to_agent(0, 0);
        feed(2, (ht_need_t[]){z, C3}, 1000);
        CHECK(pod_ui_needs_take(&U, 1000) && !strcmp(page_id(), "z1"));
        render(2000);
        CHECK(tap_(REPLY_ALONE_TAP, 2000).fx == POD_FX_VOICE_BEGIN);
        if (gone) feed(1, (ht_need_t[]){C3}, 2500);
        CHECK(pod_ui_reply_reached(&U, "zz", 3000));
        CHECK(!pod_ui_replying(&U) && pod_ui_card_up(&U) && !strcmp(page_id(), "c3") && on_agent("a1"));
        CHECK(U.model.needs.by_itself && U.model.needs.opened_ms == 3000 && U.model.needs.row[U.model.needs.index].state == HT_NEED_OPENED);
    }
    // None: what is under it.
    needs_fresh();
    to_agent(0, 0);
    feed(1, &z, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(2000);
    CHECK(tap_(REPLY_ALONE_TAP, 2000).fx == POD_FX_VOICE_BEGIN);
    CHECK(pod_ui_reply_reached(&U, "zz", 3000));
    CHECK(!pod_ui_replying(&U) && !pod_ui_card_up(&U) && on_agent("a1") && top()->view == POD_V_AGENT);
}

static void unheard_again(void) {
    card_two();
    reply_up();
    pod_ui_reply_over(&U, "Didn't catch that", 2500);
    CHECK(!pod_ui_replying(&U) && pod_ui_card_up(&U) && !strcmp(page_id(), "c1") && !U.model.needs.sending[0]);
    CHECK(!strcmp(U.model.needs.again, "c1") && on_agent("a1"));
    render(3000);
    CHECK(text_of("Again") && !text_of("Reply") && find(POD_A_NEED_REPLY));
    swipe(600, 300, 200, 310, 4000);   // the page turns: gone
    CHECK(!strcmp(page_id(), "c3") && !U.model.needs.again[0]);
    swipe(200, 300, 600, 310, 5000);
    render(5000);
    CHECK(!strcmp(page_id(), "c1") && text_of("Reply") && !text_of("Again"));
    // Any other words, its period too: the page, and no Again.
    card_short();
    reply_up();
    pod_ui_reply_over(&U, "Didn't catch that.", 2500);
    CHECK(!pod_ui_replying(&U) && pod_ui_card_up(&U) && !strcmp(page_id(), "c1") && !U.model.needs.again[0]);
}

static void cancel_back(void) {
    card_short();
    reply_up();
    pod_ui_reply_over(&U, NULL, 2500);
    CHECK(!pod_ui_replying(&U) && pod_ui_card_up(&U) && !strcmp(page_id(), "c1") && on_agent("a1"));
    CHECK(!U.model.needs.sending[0] && !U.model.needs.again[0]);
    render(3000);
    CHECK(find(POD_A_NEED_REPLY) && find(POD_A_NEED_CLARIFY) && text_of("Reply"));   // its buttons on again
    pod_ui_reply_over(&U, NULL, 3000);   // none out: nothing
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c1"));
}

// Review Focus 2: a list without the row under a Reply.
static void row_gone_under_reply(void) {
    card_short();
    reply_up();
    feed(0, NULL, 2500);
    CHECK(pod_ui_card_up(&U) && pod_ui_replying(&U));
    render(2600);
    const pod_hit_t *h = find(POD_A_TALK);
    CHECK(h && h->w == POD_W && !find(POD_A_NEED_IGNORE));   // the scene, recording
    CHECK(tap_(MID_X, MID_Y, 3000).fx == POD_FX_VOICE_END);
    feed(0, NULL, 3500);
    CHECK(pod_ui_card_up(&U) && pod_ui_replying(&U) && U.nav.card.reply_sending);
    pod_ui_reply_over(&U, "Voice failed", 3600);
    CHECK(!pod_ui_card_up(&U) && !pod_ui_replying(&U) && on_agent("a1") && top()->view == POD_V_AGENT && !pod_ui_talking(&U));
    // Another row in its place: the scene stays, and the end is the stack's, as that row was on nobody's glass.
    card_short();
    reply_up();
    feed(1, (ht_need_t[]){C3}, 2500);
    CHECK(pod_ui_card_up(&U) && pod_ui_replying(&U));
    pod_ui_reply_over(&U, NULL, 2600);
    CHECK(!pod_ui_card_up(&U) && on_agent("a1"));
}

// A row with no name or engine: the Reply's scene shows whom Notices and the page name, with that agent's pet.
static void reply_scene_names_who(void) {
    needs_fresh();
    to_agent(0, 0);
    ht_need_t r = C1;
    r.name[0] = 0;
    r.engine[0] = 0;
    feed(1, &r, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(2000);
    reply_up();
    const char *name, *engine;
    pod_model_need_who(&U.model, ht_needs_page(&U.model.needs), &name, &engine);
    CHECK(!strcmp(name, "Beta") && !strcmp(engine, "codex"));   // the held agent's
    render(2500);
    static ht_scene_t want;
    pod_out_frame_t wf;
    memset(&wf, 0, sizeof wf);
    ht_scene_clear(&want, ht_rgb(0x08090A));
    wf.scene = &want;
    ph_talk_scene(&wf, engine, name, false, U.nav.card.reply_ms, 2500);
    CHECK(text_of(name) && S.count == want.count && S.count > 1);   // the title and the pet's runs
    const pod_hit_t *h = find(POD_A_TALK);
    CHECK(h && h->x == 0 && h->y == 0 && h->w == POD_W && h->h == POD_W);
}

static void clarify_sending(void) {
    card_short();
    clarify_out(2000, REQ);
    const pod_card_t *c = &U.nav.card;
    CHECK(!strcmp(U.model.needs.sending, "c1") && U.model.needs.sending_kind == HT_NEED_CLARIFY && !strcmp(U.model.needs.request, REQ));
    CHECK(!strcmp(c->clarify_request, REQ) && !strcmp(c->clarify_agent, "a2") && c->clarify_ms == 2060 && !c->clarify_shut);
    render(2100);
    CHECK(text_of("Sending") && !find(POD_A_NEED_REPLY) && !find(POD_A_NEED_CLARIFY));
    CHECK(!pod_ui_clarify(&U, "c1", "a2", REQ2, 2200) && !strcmp(c->clarify_request, REQ));   // one at a time
    // The page is not that row any more.
    card_two();
    CHECK(tap_(CLARIFY_TAP, 2000).fx == POD_FX_CLARIFY);
    swipe(600, 300, 200, 310, 3000);
    CHECK(!strcmp(page_id(), "c3") && !pod_ui_clarify(&U, "c1", "a2", REQ, 3100));
    CHECK(!U.model.needs.sending[0] && !U.nav.card.clarify_request[0]);
}

static void clarify_ok_face(void) {
    // The row goes, the screen closes with it, and the answer comes 5 s later: its agent's screen.
    card_short();
    clarify_out(2000, REQ);
    feed(0, NULL, 3000);
    CHECK(!pod_ui_card_up(&U) && on_agent("a1") && U.nav.card.clarify_shut);
    pod_ui_clarify_result(&U, "c1", REQ, true, NULL, 2060 + 5000);
    CHECK(on_agent("a2") && !pod_ui_card_up(&U) && !U.nav.card.clarify_request[0]);
    // Its page still up, its row still there: the same.
    card_short();
    clarify_out(2000, REQ);
    pod_ui_clarify_result(&U, "c1", REQ, true, NULL, 4000);
    CHECK(on_agent("a2") && !pod_ui_card_up(&U) && !U.model.needs.sending[0]);
    // A touch since the row went: nothing moves.
    card_short();
    clarify_out(2000, REQ);
    feed(0, NULL, 3000);
    t_(true, MID_X, MID_Y, 4000);
    pod_ui_touch_cancel(&U);
    pod_ui_clarify_result(&U, "c1", REQ, true, NULL, 5000);
    CHECK(on_agent("a1") && !pod_ui_talking(&U));
    // Within its 80 s: its agent's; past them: nothing.
    for (int late = 0; late < 2; late++) {
        card_short();
        clarify_out(2000, REQ);
        feed(0, NULL, 3000);
        pod_ui_clarify_result(&U, "c1", REQ, true, NULL, 2060 + (late ? 80001 : 79999));
        CHECK(on_agent(late ? "a1" : "a2"));
    }
    // Another page on the glass: nothing.
    card_two();
    clarify_out(2000, REQ);
    swipe(600, 300, 200, 310, 3000);
    feed(1, (ht_need_t[]){C3}, 4000);
    pod_ui_clarify_result(&U, "c1", REQ, true, NULL, 5000);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c3") && on_agent("a1"));
    // Not its request: nothing, and its send goes on.
    card_short();
    clarify_out(2000, REQ);
    pod_ui_clarify_result(&U, "c1", REQ2, true, NULL, 3000);
    CHECK(pod_ui_card_up(&U) && on_agent("a1") && !strcmp(U.model.needs.sending, "c1") && !strcmp(U.nav.card.clarify_request, REQ));
    // An agent the Pro does not hold has no screen: its page does not stay as if nothing went; the next page, else the stack.
    ht_need_t z = need_("z1", "zz", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true);
    for (int next = 0; next < 2; next++) {
        needs_fresh();
        to_agent(0, 0);
        feed(next ? 2 : 1, (ht_need_t[]){z, C3}, 1000);
        CHECK(pod_ui_needs_take(&U, 1000));
        render(2000);
        CHECK(tap_(CLARIFY_TAP, 2000).fx == POD_FX_CLARIFY && pod_ui_clarify(&U, "z1", "zz", REQ, 2060));
        pod_ui_clarify_result(&U, "z1", REQ, true, NULL, 3000);
        CHECK(pod_ui_card_up(&U) == !!next && on_agent("a1") && !U.model.needs.sending[0]);
        if (next) CHECK(!strcmp(page_id(), "c3") && U.model.needs.by_itself && U.model.needs.opened_ms == 3000);
    }
}

static void clarify_failed_line(void) {
    card_two();
    clarify_out(2000, REQ);
    pod_ui_clarify_result(&U, "c1", REQ, false, "Codex is busy.", 3000);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c1") && on_agent("a1") && !U.model.needs.sending[0]);
    CHECK(!strcmp(U.model.needs.line_id, "c1") && !strcmp(U.model.needs.line, "Codex is busy."));
    render(3000);
    const ht_run_t *r = text_of("Codex is busy.");
    CHECK(r && r->y + r->pro_height / 2 > 100 && r->y + r->pro_height / 2 < 146 && letter_y() == 146);   // the letter under it
    CHECK(find(POD_A_NEED_REPLY) && find(POD_A_NEED_CLARIFY));
    clarify_out(4000, REQ2);   // the next press: gone
    CHECK(!U.model.needs.line_id[0]);
    pod_ui_clarify_result(&U, "c1", REQ2, false, NULL, 5000);   // no words of its own
    CHECK(!strcmp(U.model.needs.line_id, "c1") && !strcmp(U.model.needs.line, "Not sent. Try again."));
    render(5000);
    CHECK(text_of("Not sent. Try again."));
    swipe(600, 300, 200, 310, 6000);   // a page turn: gone
    CHECK(!strcmp(page_id(), "c3") && !U.model.needs.line_id[0]);
}

static void clarify_timeout(void) {
    card_short();
    pod_ui_needs_text(&U, "c1", "Ship it?");   // no text retry to wake for
    clarify_out(2000, REQ);                    // out at 2060
    pod_ui_clock_tick(&U, 82059);
    CHECK(!strcmp(U.model.needs.sending, "c1") && !U.model.needs.line_id[0]);
    CHECK(pod_ui_clock_tick(&U, 82060));
    CHECK(!U.model.needs.sending[0] && !strcmp(U.model.needs.line_id, "c1") && !strcmp(U.model.needs.line, "No answer. Check your computer."));
    CHECK(pod_ui_wake_ms(&U, 82060) > 1 && pod_ui_wake_ms(&U, 82100) > 1);   // over: no busy wake
    render(82100);
    CHECK(text_of("No answer. Check your computer.") && find(POD_A_NEED_CLARIFY));
    pod_ui_clarify_result(&U, "c1", REQ, true, NULL, 82200);   // too late: nothing moves
    CHECK(pod_ui_card_up(&U) && on_agent("a1") && !strcmp(U.model.needs.line_id, "c1"));
}

// The link goes under a Clarify's send: its row goes, and with it the send, its 80 s and its request, as the round's
// ui_needs_forget ends them. An answer once the link is back opens no room.
static void link_down_ends_the_clarify(void) {
    card_short();
    pod_ui_needs_text(&U, "c1", "Ship it?");
    clarify_out(2000, REQ);
    pod_ui_link(&U, false);
    pod_ui_clock_tick(&U, 50000);
    CHECK(!pod_ui_card_up(&U) && !U.model.needs.sending[0] && !U.nav.card.clarify_request[0] && !U.model.needs.line_id[0]);
    pod_ui_clock_tick(&U, 82060);
    CHECK(!U.model.needs.sending[0] && !U.model.needs.line_id[0]);
    card_short();
    clarify_out(2000, REQ);
    pod_ui_link(&U, false);
    pod_ui_link(&U, true);
    pod_ui_needs_on(&U, true, true, false, 30000);
    pod_ui_clarify_result(&U, "c1", REQ, true, NULL, 30000);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS && !pod_ui_card_up(&U));
}

// The link goes under a Reply, recording or sending: the card and the Reply end with it (pro_app ended the recording
// without telling the dead cable), and pro_app's tick finds nothing left to end.
static void link_down_ends_the_reply(void) {
    for (int sent = 0; sent < 2; sent++) {
        card_short();
        reply_up();
        if (sent) CHECK(tap_(X_TAP, 3000).fx == POD_FX_VOICE_END);
        pod_ui_link(&U, false);
        CHECK(!pod_ui_card_up(&U) && !pod_ui_replying(&U) && !U.nav.card.reply_sending && U.model.needs.count == 0);
        render(4000);
        CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS && U.frame.hit_count == 0);
        pod_ui_talk_over(&U, 4100);
        CHECK(!pod_ui_card_up(&U) && !pod_ui_replying(&U) && U.nav.depth == 1);
    }
}

static void talk_over_ends_reply(void) {
    for (int sent = 0; sent < 2; sent++) {
        card_short();
        reply_up();
        if (sent) CHECK(tap_(X_TAP, 3000).fx == POD_FX_VOICE_END);
        pod_ui_talk_over(&U, 3100);
        CHECK(!pod_ui_replying(&U) && pod_ui_card_up(&U) && !strcmp(page_id(), "c1") && !U.model.needs.sending[0]);
        CHECK(on_agent("a1") && top()->view == POD_V_AGENT);
    }
}

// The card screen wakes for what it draws, not for the screen under it: over a still Home, a page waits a minute and a
// Reply's listening scene steps at its own rate.
static void reply_scene_wakes(void) {
    needs_fresh();
    calm();   // Home under the card: no pet, no equaliser (the row's agent is not held, so no tab asks)
    ht_need_t z = need_("z1", "zz", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true);   // REPLY_TAP is Reply's spot beside Clarify
    feed(1, &z, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    pod_ui_needs_text(&U, "z1", "Ship it?");   // no text retry to wake for
    render(2000);
    CHECK(top()->view == POD_V_TABS && !pod_ui_pet_on_screen(&U));
    CHECK(pod_ui_wake_ms(&U, 2000) == 60000);
    reply_up();
    for (uint32_t t = 2100; t < 3100; t += 7) CHECK(pod_ui_wake_ms(&U, t) == ph_need_next_ms(&U.nav, &U.model, t));
    uint32_t mn;
    CHECK(wakes_in(2100, 1000, &mn) > 10 && mn < 100);
}

// News of the agent whose room is under the card is not looked at, as the card covers it: it alerts and stays unread.
static void news_under_card(void) {
    needs_fresh();
    calm();
    to_agent(0, 2);   // a3's recap under the card
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    CHECK(pod_ui_notify(&U, "a3", POD_TIER_ALERT, true, 1500));
    CHECK(pod_model_unread_find(&U.model, "a3"));
}

// Q4 over that agent's own screen: the card goes, and its agent.open goes out all the same, as a Notices row's tap.
static void tap_pane_row_own_agent(void) {
    needs_fresh();
    calm();
    to_agent(0, 2);   // a3's screen under the card
    ht_need_t p = need_("p1", "a3", HT_NEED_PANE, 0, true);
    feed(1, &p, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(2000);
    pod_out_t o = tap_(360, LETTER_Y, 2000);
    CHECK(!pod_ui_card_up(&U) && o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a3") && o.row[0] == 0 && !o.swipe);
    CHECK(on_agent("a3"));
}

// Since the Clarify's row went, a host focus, the window's tab, a page that took the screen, the start or an app's ring
// moved what is on the glass: its answer moves nothing. A focus on the Clarify's own agent ends there all the same.
static void clarify_focus_moves_nothing(void) {
    static const char *const at[] = {"a3", "a4", "a1", "a2"};
    for (int k = 0; k < 4; k++) {
        card_short();
        sw_select("s1");   // the window's tab, recorded
        clarify_out(2000, REQ);
        feed(0, NULL, 3000);   // the row goes: the card closes over a1's room
        CHECK(!pod_ui_card_up(&U) && U.nav.card.clarify_shut && on_agent("a1"));
        if (k == 0) pod_ui_focus(&U, "a3", 7000);   // past the tap's quiet
        if (k == 1) sw_select("s2");                // tab s2's first agent
        if (k == 2) { feed(1, (ht_need_t[]){C3}, 7000); CHECK(pod_ui_needs_take(&U, 7000)); }
        if (k == 3) pod_ui_focus(&U, "a2", 7000);   // the Clarify's own agent
        pod_ui_clarify_result(&U, "c1", REQ, true, NULL, 8000);
        CHECK(on_agent(at[k]) && pod_ui_card_up(&U) == (k == 2));
    }
    // The start, on the next link.
    feed_pets();
    pod_ui_link(&U, true);
    pod_ui_needs_on(&U, true, true, false, 1000);
    feed_roster();
    ht_need_t r = need_("c9", "b", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true);
    pod_ui_needs(&U, &r, 1, 1, 1000);
    CHECK(pod_ui_needs_take(&U, 1000) && U.nav.depth == 1);
    render(2000);
    CHECK(tap_(CLARIFY_TAP, 2000).fx == POD_FX_CLARIFY && pod_ui_clarify(&U, "c9", "b", REQ, 2060));
    pod_ui_needs(&U, NULL, 0, 0, 3000);
    CHECK(!pod_ui_card_up(&U) && U.nav.card.clarify_shut && U.nav.depth == 1);
    pod_ui_link(&U, false);
    pod_ui_link(&U, true);
    feed_swarms(2);
    CHECK(pod_ui_start(&U, 4000) && !strcmp(top()->agent, "a"));
    pod_ui_clarify_result(&U, "c9", REQ, true, NULL, 5000);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a"));
    // An app's ring. A pick is a tap, which clears what a Clarify's row leaves, so that is set here as it would stand.
    pick_codex();
    U.nav.card.clarify_shut = true;
    strcpy(U.nav.card.clarify_request, REQ);
    strcpy(U.nav.card.clarify_agent, "a2");
    U.nav.card.clarify_ms = 2100;
    ring_lands(2100);
    CHECK(on_agent("a5"));
    pod_ui_clarify_result(&U, "c1", REQ, true, NULL, 2200);
    CHECK(on_agent("a5"));
}

// The link went after the Clarify's row did (the card closed over a1's room): the drop moved the glass to Home, so the
// answer that comes once the link is back opens no room. Over Home too: the drop turned its cards into the first screen.
static void clarify_after_drop_moves_nothing(void) {
    for (int home = 0; home < 2; home++) {
        needs_fresh();
        if (!home) to_agent(0, 0);
        feed(1, (ht_need_t[]){C1}, 1000);
        CHECK(pod_ui_needs_take(&U, 1000));
        render(2000);
        clarify_out(2000, REQ);
        feed(0, NULL, 3000);
        CHECK(!pod_ui_card_up(&U) && U.nav.card.clarify_shut && (home ? U.nav.depth == 1 : on_agent("a1")));
        pod_ui_link(&U, false);
        pod_ui_link(&U, true);
        pod_ui_clarify_result(&U, "c1", REQ, true, NULL, 8000);
        CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS && !pod_ui_card_up(&U));
    }
}

// A finger down before a page came back by itself was for what was there: its lift does nothing on that page.
static void contact_across_page_return(void) {
    // On z1's ✕, as its Clarify reaches an agent the Pro does not hold: c3's page comes under the finger.
    ht_need_t z = need_("z1", "zz", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true);
    needs_fresh();
    to_agent(0, 0);
    feed(2, (ht_need_t[]){z, C3}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(2000);
    CHECK(tap_(CLARIFY_TAP, 2000).fx == POD_FX_CLARIFY && pod_ui_clarify(&U, "z1", "zz", REQ, 2060));
    render(2100);
    t_(true, X_TAP, 3000);
    pod_ui_clarify_result(&U, "z1", REQ, true, NULL, 3050);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c3"));
    CHECK(t_(false, X_TAP, 3900).fx == POD_FX_NONE && pod_ui_card_up(&U) && !strcmp(page_id(), "c3"));
    // On c1's Clarify as last drawn, the Reply sent before its scene was: nothing was heard, and the page comes back.
    card_short();
    reply_up();
    CHECK(tap_(X_TAP, 3000).fx == POD_FX_VOICE_END);
    t_(true, CLARIFY_TAP, 3100);
    pod_ui_reply_over(&U, "Didn't catch that", 3200);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c1"));
    CHECK(t_(false, CLARIFY_TAP, 3900).fx == POD_FX_NONE && !U.model.needs.sending[0]);
}

// Since the Clarify's row went, a side button press (the person, as a touch is) or the stack giving way under a room
// that went (another screen, by itself) moved what is on the glass: its answer moves nothing.
static void clarify_button_or_gone_moves_nothing(void) {
    // The side button, as pro_app_button_press does it: the press, then back one level (Home, from a room).
    card_short();
    clarify_out(2000, REQ);
    feed(0, NULL, 3000);   // the row goes: the card closes over a1's room
    CHECK(!pod_ui_card_up(&U) && U.nav.card.clarify_shut && on_agent("a1"));
    pod_ui_navigated(&U, 3500);
    act(POD_A_BACK, 0);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
    pod_ui_clarify_result(&U, "c1", REQ, true, NULL, 4000);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
    // The room under the closed card went: its tab lists nobody now, and the stack gives way to Home.
    feed_pets();
    pod_ui_link(&U, true);
    pod_ui_needs_on(&U, true, true, false, 1000);
    feed_roster();
    feed_swarms(2);
    CHECK(pod_ui_start(&U, 1000) && on_agent("a"));
    ht_need_t r = need_("c9", "b", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true);
    pod_ui_needs(&U, &r, 1, 1, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(2000);
    CHECK(tap_(CLARIFY_TAP, 2000).fx == POD_FX_CLARIFY && pod_ui_clarify(&U, "c9", "b", REQ, 2060));
    pod_ui_needs(&U, NULL, 0, 0, 3000);
    CHECK(!pod_ui_card_up(&U) && U.nav.card.clarify_shut && on_agent("a"));
    // Build names b alone now. Every tab's ids are known, so "a" is in no tab: a tab with a count and no ids would be a
    // trimmed frame, whose front tab keeps a Harness agent no tab names (pod_nav.c unplaced).
    static cable_swarm_members_t gone;
    memset(&gone, 0, sizeof gone);
    gone.count[0] = 1; strcpy(gone.id[0][0], "b");
    gone.count[1] = 1; strcpy(gone.id[1][0], "c");
    cable_swarm_t it[2] = {{"s1", "Build", 1, 1}, {"s2", "Docs", 1, 1}};
    pod_ui_swarms(&U, it, 2, &gone, "s1", NULL, 0);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
    pod_ui_clarify_result(&U, "c9", REQ, true, NULL, 4000);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
}

// Since the Clarify's row went, the app's room under the closed card lost its agent and moved to the agent at its place
// (pod_nav_sync): another screen by itself, at the same depth. Its answer moves nothing from it.
static void clarify_room_moved_moves_nothing(void) {
    in_codex_room();   // ChatGPT's room on a5
    pod_ui_needs_on(&U, true, true, false, 0);
    C1 = need_("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true);
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000));
    render(2000);
    clarify_out(2000, REQ);
    feed(0, NULL, 3000);   // the row goes: the card closes over a5's room
    CHECK(!pod_ui_card_up(&U) && U.nav.card.clarify_shut && on_agent("a5"));
    static const pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Beta", "codex", "mac", NULL, 0},
                                            {"a3", "Gamma", "gemini", "box", NULL, 0}, {"a4", "Delta", "claude", "box", NULL, 0},
                                            {"a6", "Thread two", "codex", "mac", "codex", 0}};
    pod_ui_roster(&U, rows, 5);   // a5 leaves ChatGPT's ring: the room moves to a6, at its place
    CHECK(on_agent("a6") && top()->tab == POD_TAB_APP);
    pod_ui_clarify_result(&U, "c1", REQ, true, NULL, 4000);
    CHECK(on_agent("a6") && !pod_ui_card_up(&U));
}

// The drop moves the glass Home, which ends the toast and the notice pill, as any view move ends the round dial's toast:
// a room entered within their time once the link is back shows neither. The entry stays unread in Notices.
static void link_down_ends_toast_and_notice(void) {
    fresh();
    calm();
    to_agent(0, 2);   // a3's recap: a room that shows a toast
    CHECK(pod_ui_notify(&U, "a1", POD_TIER_ALERT, true, 1000));
    pod_ui_notice(&U, "That machine is offline", 1000);
    render(1000);
    CHECK(U.frame.banner && text_of("That machine is offline"));
    pod_ui_link(&U, false);
    pod_ui_link(&U, true);
    to_agent(0, 2);
    render(2000);
    CHECK(top()->view == POD_V_RECAP && !U.frame.banner && !find(POD_A_BANNER) && !text_of("That machine is offline"));
    CHECK(pod_model_unread_find(&U.model, "a1"));
}

// ---- #4866: a contact is the screen's it began on. A model feed (not the contact) replaced that screen while the finger was still
// inside the tap slop: the rest of the contact does nothing on the screen that came up; a new contact there does what it always does.
static const pod_roster_row_t NO_A1[] = {{"a2", "Beta", "codex", "mac", NULL, 0}, {"a3", "Gamma", "gemini", "box", NULL, 0},
                                         {"a4", "Delta", "claude", "box", NULL, 0}};
static const pod_roster_row_t NO_A3[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Beta", "codex", "mac", NULL, 0},
                                         {"a4", "Delta", "claude", "box", NULL, 0}};
// a1's room, a finger down at (x, y) that stays inside the slop; then a1 leaves the roster and the stack gives way to Home.
static void home_under_finger(int x, int y, uint32_t t) {
    fresh();
    to_agent(0, 0);
    render(t);
    t_(true, x, y, t);
    t_(true, x - 4, y + 4, t + 20);
    pod_ui_roster(&U, NO_A1, 3);
    render(t + 30);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS && top()->scroll == 0);
}
// a3's Recap opened from Notices (Home, Notices, Recap), a finger down at (x, y) inside the slop; then a3 leaves the roster and
// Notices is on top again.
static void notices_under_finger(int x, int y, uint32_t t) {
    fresh();
    pod_model_unread_add(&U.model, "a3", "Gamma", "It works.", 20, 21);
    act(POD_A_INBOX, 0);
    render(t);
    const pod_hit_t *h = find(POD_A_OPEN_NOTIF);
    CHECK(h && tap_(h->x + h->w / 2, h->y + h->h / 2, t).fx == POD_FX_AGENT_OPEN);
    render(t + 100);
    CHECK(U.nav.depth == 3 && top()->view == POD_V_RECAP && !strcmp(top()->agent, "a3"));
    t_(true, x, y, t + 200);
    t_(true, x - 4, y - 4, t + 220);
    pod_ui_roster(&U, NO_A3, 3);
    render(t + 230);
    CHECK(U.nav.depth == 2 && top()->view == POD_V_INBOX);
}

static void carried_contact_on_home(void) {
    // A quick sideways finish pages nothing.
    home_under_finger(460, 400, 1000);
    CHECK(t_(false, 300, 400, 1100).fx == POD_FX_NONE);
    CHECK(U.nav.depth == 1 && top()->scroll == 0 && U.nav.work_page == 0);
    // ... nor the other way
    home_under_finger(300, 400, 1000);
    CHECK(t_(false, 460, 400, 1100).fx == POD_FX_NONE);
    CHECK(U.nav.depth == 1 && top()->scroll == 0);
    // A tap opens nothing and talks to nobody.
    home_under_finger(MID_X, MID_Y, 1000);
    CHECK(t_(false, MID_X, MID_Y, 1100).fx == POD_FX_NONE);
    CHECK(U.nav.depth == 1 && top()->scroll == 0 && !pod_ui_talking(&U) && !U.hands_free);
    // A swipe down that began in the room's top band does not open Notices over Home.
    home_under_finger(200, 20, 1000);
    t_(true, 200, 70, 1050);
    CHECK(t_(false, 200, 120, 1100).fx == POD_FX_NONE);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
    // A new contact on Home pages it.
    home_under_finger(460, 400, 1000);
    t_(false, 300, 400, 1100);
    swipe(460, 400, 300, 400, 1400);
    CHECK(U.nav.depth == 1 && top()->scroll == 1);
}

static void carried_contact_on_notices(void) {
    // A quick sideways finish does not take Notices back.
    notices_under_finger(460, 400, 1000);
    CHECK(t_(false, 300, 400, 1300).fx == POD_FX_NONE);
    CHECK(U.nav.depth == 2 && top()->view == POD_V_INBOX);
    // A tap opens nothing and talks to nobody.
    notices_under_finger(MID_X, MID_Y, 1000);
    CHECK(t_(false, MID_X, MID_Y, 1300).fx == POD_FX_NONE);
    CHECK(U.nav.depth == 2 && top()->view == POD_V_INBOX && !pod_ui_talking(&U));
    // A swipe up that began in the Recap's bottom zone does not take Notices back either.
    notices_under_finger(360, 660, 1000);
    t_(true, 360, 600, 1250);
    CHECK(t_(false, 360, 540, 1300).fx == POD_FX_NONE);
    CHECK(U.nav.depth == 2 && top()->view == POD_V_INBOX && sc_events == 0);
    // A new contact on Notices: a sideways swipe goes back.
    notices_under_finger(460, 400, 1000);
    t_(false, 460, 400, 1300);
    swipe(460, 400, 300, 400, 1600);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
}

// The same agent's Agent <-> Recap flip is the same screen: the contact goes on as before (#4847's recap drag relies on it).
static void flip_keeps_the_contact(void) {
    fresh();
    to_agent(0, 0);   // a1 works: Agent
    render(1000);
    t_(true, 460, 400, 1000);
    t_(true, 456, 404, 1020);
    pod_ui_turn(&U, "a1", "done", NULL, 0, 1030);
    pod_ui_recap(&U, "a1", "Done. Tests pass.", false);
    CHECK(U.nav.depth == 3 && top()->view == POD_V_RECAP && !strcmp(top()->agent, "a1") && !U.cancelled);
    t_(false, 300, 400, 1100);
    CHECK(U.nav.depth == 3 && !strcmp(top()->agent, "a2"));   // NEXT, as before
}

// A Needs you card that comes up over the screen under the finger: the rest of the contact does nothing on the card. No feed raises one
// under a finger today (the take waits for the lift), so the card comes up here as a Notices row's tap raises it.
static void card_under_finger(void) {
    needs_fresh();
    to_agent(0, 0);
    feed(2, (ht_need_t[]){C1, C3}, 1000);
    render(1000);
    t_(true, 600, 300, 2000);
    t_(true, 596, 304, 2020);
    CHECK(ht_needs_open(&U.model.needs, "c1", false, 2030));
    U.nav.card.up = true;
    render(2040);
    t_(false, 200, 310, 2080);   // a quick sideways finish turns no page
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c1") && on_agent("a1"));
    swipe(600, 300, 200, 310, 3000);   // a new contact on the card does
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c3"));
}

// Under the card only the card counts: the stack under it moving (a1 leaves the roster, Home under the card) leaves a contact on the
// card as it was.
static void card_contact_over_a_moving_stack(void) {
    needs_fresh();
    to_agent(0, 0);
    feed(2, (ht_need_t[]){C1, C3}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000) && !strcmp(page_id(), "c1"));
    render(2000);
    t_(true, 600, 300, 2000);
    t_(true, 596, 304, 2020);
    pod_ui_roster(&U, NO_A1, 3);
    CHECK(pod_ui_card_up(&U) && U.nav.depth == 1 && !U.cancelled);
    render(2040);
    t_(false, 200, 310, 2080);   // a quick sideways finish turns the page
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c3"));
}

// Orca swaps a chat's id under the finger: pod_nav_sync seats the app's room on the agent now at its place, another agent's room at the
// same depth. The rest of the contact steps to nobody; a new contact steps.
static void carried_contact_on_a_swapped_room(void) {
    static const pod_roster_row_t swapped[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Beta", "codex", "mac", NULL, 0},
                                               {"a3", "Gamma", "gemini", "box", NULL, 0}, {"a4", "Delta", "claude", "box", NULL, 0},
                                               {"a7", "Thread one", "codex", "mac", "codex", 0}, {"a6", "Thread two", "codex", "mac", "codex", 0}};
    in_codex_room();   // ChatGPT's room on a5
    render(1000);
    t_(true, 460, 400, 1000);
    t_(true, 456, 404, 1020);
    pod_ui_roster(&U, swapped, 6);
    CHECK(on_agent("a7") && top()->tab == POD_TAB_APP);
    render(1030);
    CHECK(t_(false, 300, 400, 1100).fx == POD_FX_NONE && on_agent("a7"));
    swipe(460, 400, 300, 400, 1400);
    CHECK(on_agent("a6"));
}

// ---- The Needs you band (#4816): a tap or a swipe down on it reopens the card at the first row that waits ----
#define BAND_TAP 360, 20
// a1's room (it works: a tap below talks) with c2 waiting in Notices, drawn with its band.
static void band_room(void) {
    needs_fresh();
    to_agent(0, 0);
    feed(1, (ht_need_t[]){C2}, 1000);
    render(1000);
    CHECK(find(POD_A_NEED_BAND));
}
static void band_tap_opens_card(void) {
    band_room();
    const pod_out_t o = tap_(BAND_TAP, 2000);
    CHECK(o.fx == POD_FX_NONE && pod_ui_card_up(&U) && !strcmp(page_id(), "c2") && !pod_ui_talking(&U));
    CHECK(!U.model.needs.by_itself && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1"));   // the room stays under it
}
static void band_swipe_down_opens_card(void) {
    band_room();
    t_(true, BAND_TAP, 2000);
    t_(true, 360, 70, 2040);
    t_(true, 360, 120, 2080);
    CHECK(t_(false, 360, 120, 2100).fx == POD_FX_NONE);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c2") && top()->view == POD_V_AGENT && U.nav.depth == 3);
}
static void band_other_moves_do_nothing(void) {
    band_room();
    t_(true, BAND_TAP, 2000);   // sideways, fast and far enough for a pane swipe anywhere else
    t_(true, 420, 22, 2020);
    CHECK(t_(false, 470, 24, 2050).fx == POD_FX_NONE);
    CHECK(!pod_ui_card_up(&U) && U.nav.depth == 3 && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1"));
    t_(true, BAND_TAP, 3000);   // down, short of a swipe
    t_(true, 360, 60, 3050);
    CHECK(t_(false, 360, 60, 3100).fx == POD_FX_NONE);
    CHECK(!pod_ui_card_up(&U) && U.nav.depth == 3 && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1"));
    CHECK(sc_events == 0 && !pod_ui_talking(&U));
}
static void top_edge_outside_band_opens_notices(void) {
    band_room();
    t_(true, 100, 20, 2000);
    t_(true, 100, 70, 2040);
    t_(false, 100, 120, 2080);
    CHECK(top()->view == POD_V_INBOX && !pod_ui_card_up(&U));
}
static void band_on_overview(void) {
    needs_fresh();
    feed(2, (ht_need_t[]){C2, C1}, 1000);
    render(1000);
    CHECK(top()->view == POD_V_TABS && find(POD_A_NEED_BAND));
    CHECK(tap_(BAND_TAP, 2000).fx == POD_FX_NONE && pod_ui_card_up(&U) && !strcmp(page_id(), "c2") && U.nav.depth == 1);
}
// Review Focus 2: a hands-free recording over the frame that still holds the band: the whole screen's send tap wins.
static void band_under_hands_free_sends(void) {
    band_room();
    CHECK(tap_(MID_X, MID_Y, 2000).fx == POD_FX_VOICE_BEGIN && U.hands_free && find(POD_A_NEED_BAND));   // not drawn since
    CHECK(tap_(BAND_TAP, 2200).fx == POD_FX_VOICE_END && !pod_ui_card_up(&U));
}
// Review Focus 3: the toast (y 24..142) covers the band's lower part; above it the band is still the band's.
static void band_under_toast(void) {
    for (int k = 0; k < 2; k++) {
        band_room();
        CHECK(pod_ui_notify(&U, "a3", POD_TIER_ALERT, true, 1500));
        render(1500);
        CHECK(U.frame.banner && find(POD_A_NEED_BAND));
        CHECK(tap_(360, k ? 10 : 30, 2000).fx == POD_FX_NONE);
        if (k) CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c2") && top()->view == POD_V_AGENT);
        else CHECK(!pod_ui_card_up(&U) && top()->view == POD_V_INBOX);
    }
}
// Review Focus 4: the rows change between the down and the lift. The hit names the row drawn: gone, nothing opens (a
// redraw); still there, it opens, whatever N is now.
static void band_rows_change_under_finger(void) {
    band_room();
    bool changed = false;
    t_(true, BAND_TAP, 2000);
    feed(1, (ht_need_t[]){C3}, 2020);
    CHECK(pod_ui_touch(&U, false, BAND_TAP, 2050, &changed).fx == POD_FX_NONE && changed && !pod_ui_card_up(&U));
    band_room();
    t_(true, BAND_TAP, 2000);
    feed(2, (ht_need_t[]){C1, C2}, 2020);
    CHECK(pod_ui_touch(&U, false, BAND_TAP, 2050, &changed).fx == POD_FX_NONE && changed);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
}
// #4866 over the band: a1 leaves the roster under a finger on its room's band and Home, which draws a band at the same place, comes
// up. The lift is the room's contact on another screen: it opens no card; a new tap on Home's band does.
static void band_contact_on_a_replaced_screen(void) {
    band_room();
    bool changed = false;
    t_(true, BAND_TAP, 2000);
    pod_ui_roster(&U, NO_A1, 3);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_TABS);
    render(2020);
    CHECK(find(POD_A_NEED_BAND));
    CHECK(pod_ui_touch(&U, false, BAND_TAP, 2050, &changed).fx == POD_FX_NONE && !pod_ui_card_up(&U));
    CHECK(tap_(BAND_TAP, 3000).fx == POD_FX_NONE && pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
}
// Review Focus 5: the card took the screen and ✕ closed it: the band counts every row that waits; answered on the
// computer, N drops; none left, a link drop or the update: no band.
static void band_everyday(void) {
    needs_fresh();
    feed(3, (ht_need_t[]){C1, C2, C3}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000) && !strcmp(page_id(), "c1"));
    CHECK(pod_ui_card_aside(&U, 2000));
    render(2000);
    const pod_hit_t *h = find(POD_A_NEED_BAND);
    CHECK(h && h->arg == 3 && !strcmp(h->id, "c1"));
    feed(2, (ht_need_t[]){C2, C3}, 3000);
    render(3000);
    h = find(POD_A_NEED_BAND);
    CHECK(h && h->arg == 2 && !strcmp(h->id, "c2"));
    feed(0, NULL, 4000);
    render(4000);
    CHECK(!find(POD_A_NEED_BAND));
    feed(2, (ht_need_t[]){C2, C3}, 5000);
    render(5000);
    CHECK(find(POD_A_NEED_BAND));
    pod_ui_link(&U, false);
    render(6000);
    CHECK(!find(POD_A_NEED_BAND));
    pod_ui_link(&U, true);
    feed(2, (ht_need_t[]){C2, C3}, 7000);
    render(7000);
    CHECK(find(POD_A_NEED_BAND));
    pod_ui_ota(&U, "0.1.1", "0.1.2", 10, false);
    render(8000);
    CHECK(!find(POD_A_NEED_BAND) && tap_(BAND_TAP, 8100).fx == POD_FX_NONE && !pod_ui_card_up(&U));
}
// #4844's header follows the room's name, PH_NAME_CY_BAND - PH_NAME_CY lower while the band shows: a tap on the moved
// name opens the agent's app instead of talking, and the band's own tap is the card's alone. The tap does what its DOWN
// saw, whatever the glass draws by its lift.
static void band_moves_the_header(void) {
    const int head_end = POD_BAR_H + PH_NAME_CY_BAND - PH_NAME_CY;
    band_room();
    CHECK(opens(tap_(MID_X, PH_NAME_CY_BAND, 2000), "a1") && !pod_ui_card_up(&U) && top()->view == POD_V_AGENT);
    pod_out_t o = tap_(BAND_TAP, 2200);
    CHECK(o.fx != POD_FX_AGENT_OPEN && pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
    // the header reaches the top (y 0..19) beside the band; on the band, the band wins
    band_room();
    CHECK(opens(tap_(100, 10, 2000), "a1") && !pod_ui_card_up(&U) && top()->view == POD_V_AGENT);
    band_room();
    CHECK(opens(tap_(620, 10, 2000), "a1") && !pod_ui_card_up(&U) && top()->view == POD_V_AGENT);
    band_room();
    o = tap_(360, 10, 2000);
    CHECK(o.fx != POD_FX_AGENT_OPEN && pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
    band_room();
    o = tap_(MID_X, 75, 2000);   // on the moved name, below the top band of 72 px
    CHECK(opens(o, "a1") && !pod_ui_talking(&U) && top()->view == POD_V_AGENT && !pod_ui_card_up(&U));
    band_room();
    CHECK(opens(tap_(MID_X, head_end - 1, 2000), "a1"));   // the header's last row
    band_room();
    CHECK(tap_(MID_X, head_end, 2000).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK);   // under it: talk
    // the band goes under the finger: the header's tap still opens, never talks
    band_room();
    t_(true, MID_X, 80, 2000);
    feed(0, NULL, 2020);
    render(2020);
    CHECK(!find(POD_A_NEED_BAND));
    o = t_(false, MID_X, 80, 2050);
    CHECK(opens(o, "a1") && !pod_ui_talking(&U) && top()->view == POD_V_AGENT);
    // the band comes under the finger: a tap below the header it saw still talks
    needs_fresh();
    to_agent(0, 0);
    render(1000);
    CHECK(!find(POD_A_NEED_BAND));
    t_(true, MID_X, 80, 2000);
    feed(1, (ht_need_t[]){C2}, 2020);
    render(2020);
    CHECK(find(POD_A_NEED_BAND) && t_(false, MID_X, 80, 2050).fx == POD_FX_VOICE_BEGIN);
}

// ---- #4933: the band on a Recap as on the room ----
// a3's Recap (done, its recap open) while a4's row c4 waits, drawn with its band; `recap` replaces a3's recap first when given.
static void band_recap(const char *recap) {
    needs_fresh();
    if (recap) pod_model_recap(&U.model, "a3", recap, false);
    to_agent(0, 2);
    const ht_need_t c4 = need_("c4", "a4", HT_NEED_CARD, HT_NEED_VOICE, false);
    feed(1, &c4, 1000);
    render(1000);
    CHECK(top()->view == POD_V_RECAP && !strcmp(top()->agent, "a3") && find(POD_A_NEED_BAND));
}
// A tap or a swipe down on it opens the first waiting card over the recap; the header beside it (y 0..19) opens a3's app,
// on it the band wins; below, a tap talks. Talk, the card and the update draw no band.
static void band_on_recap(void) {
    band_recap(NULL);
    CHECK(tap_(BAND_TAP, 2000).fx == POD_FX_NONE && pod_ui_card_up(&U) && !strcmp(page_id(), "c4") && !pod_ui_talking(&U));
    CHECK(top()->view == POD_V_RECAP && !strcmp(top()->agent, "a3"));   // the recap stays under it
    render(2100);
    CHECK(!find(POD_A_NEED_BAND));
    band_recap(NULL);
    t_(true, BAND_TAP, 2000);
    t_(true, 360, 70, 2040);
    t_(true, 360, 120, 2080);
    CHECK(t_(false, 360, 120, 2100).fx == POD_FX_NONE);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c4") && top()->view == POD_V_RECAP && U.nav.depth == 3 && sc_events == 0);
    band_recap(NULL);
    CHECK(opens(tap_(100, 10, 2000), "a3") && !pod_ui_card_up(&U) && top()->view == POD_V_RECAP);
    band_recap(NULL);
    CHECK(opens(tap_(620, 10, 2000), "a3") && !pod_ui_card_up(&U) && top()->view == POD_V_RECAP);
    band_recap(NULL);
    const pod_out_t o = tap_(360, 10, 2000);
    CHECK(o.fx != POD_FX_AGENT_OPEN && pod_ui_card_up(&U) && !strcmp(page_id(), "c4"));
    band_recap(NULL);
    CHECK(tap_(MID_X, MID_Y, 2000).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK);
    render(2100);
    CHECK(!find(POD_A_NEED_BAND));
    band_recap(NULL);
    pod_ui_ota(&U, "0.1.1", "0.1.2", 10, false);
    render(3000);
    CHECK(!find(POD_A_NEED_BAND) && tap_(BAND_TAP, 3100).fx == POD_FX_NONE && !pod_ui_card_up(&U));
}
// A long recap's bubble moves down clear of the band and the header it moves (its drag hit at y 98, not 78) and never takes
// the band's touches: a swipe down from the band opens the card and scrolls neither the bubble nor the host; a drag on the
// bubble still scrolls it.
static void band_on_long_recap(void) {
    const char *big = long_text("Edited a file and ran the tests again. ");
    band_recap(big);
    const pod_hit_t *h = find(POD_A_RECAP_TEXT);
    CHECK(h && h->x == 60 && h->y == 98 && h->w == 600 && h->h == 424 && h->arg == 368);
    t_(true, BAND_TAP, 2000);
    t_(true, 360, 70, 2040);
    t_(true, 360, 120, 2080);
    CHECK(t_(false, 360, 120, 2100).fx == POD_FX_NONE);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c4") && top()->scroll == 0 && sc_events == 0);
    band_recap(big);
    CHECK(tap_(BAND_TAP, 2000).fx == POD_FX_NONE && pod_ui_card_up(&U) && top()->scroll == 0);
    band_recap(big);
    bubble_drag(400, 300, 2000);
    CHECK(top()->scroll == 100 && sc_events == 0 && !pod_ui_card_up(&U) && top()->view == POD_V_RECAP);
}
// The top of the recap's bubble (the 600 px wide paper at x 60, drawn before its text), or -1 when none is drawn.
static int bubble_top(void) {
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_RECT_AA && S.runs[i].x == 60 && S.runs[i].w == 600) return S.runs[i].y;
    return -1;
}
// The header reaches y 92 while the band shows (POD_BAR_H + 20, head_y): the bubble starts 6 px under it, as it starts 6 px
// under the plain header's 72, so a tap on its top padding talks. An 8-row recap (no hit; the header would open the app) and
// a longer one (its drag-only hit; nothing would happen) alike.
static void band_recap_bubble_talks(void) {
    static char eight[400];
    size_t pos = 0;
    for (int i = 0; i < 8; i++) {   // 8 words, each wider than half a row and no wider than a row: 8 rows under either font
        char w[32];
        snprintf(w, sizeof w, "Row%02d-of-the-long-recap", i + 1);
        CHECK(ht_pro_width(&ph_rg_36, w) > 266 && ht_pro_width(&ph_rg_36, w) <= 532);
        pos += (size_t)snprintf(eight + pos, sizeof eight - pos, "%s%s", i ? " " : "", w);
    }
    const char *texts[] = {eight, long_text("Edited a file and ran the tests again. ")};
    for (int i = 0; i < 2; i++) {
        band_recap(texts[i]);
        const int by = bubble_top();
        CHECK(by == POD_BAR_H + PH_NAME_CY_BAND - PH_NAME_CY + 6);
        CHECK(tap_(360, by + 2, 2000).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK);
    }
}

// ---- the Inbox mode (the Needs mode): the glue over its nav and views ----
static uint32_t s_draws;
static uint32_t draw_next(void) { return s_draws++; }   // the calm pick's seam: 0, 1, 2, ... is StandBy, Orbit, StandBy with the wall clock
// needs_fresh()'s model and rows in the Inbox mode, with the wall clock; Recents: far (an agent the ring does not hold, working), then
// a2. The nav at its root, the calm screen, its scene the first draw (StandBy), as B10's switch will set them.
static void needs_mode_fresh(void) {
    needs_fresh();
    pod_model_wall(&U.model, 1796812920u, 0, true, 0);
    const pod_talked_t r[2] = {{"far", "Faraway", "codex", "", POD_TALKED_WORKING}, {"a2", "Beta", "codex", "", POD_TALKED_IDLE}};
    pod_model_talked(&U.model, r, 2);
    s_draws = 0;
    pod_model_random(draw_next);
    pod_model_mode(&U.model, POD_MODE_NEEDS);
    pod_nav_init_needs(&U.nav, &U.model);
}
// The glass wakes for what the screen draws (pod_view_next_ms), on the calm screen, a Talk list and Talk's frame as on a page.
static void needs_wakes_for_what_it_draws(void) {
    needs_mode_fresh();
    CHECK(top()->view == POD_V_CALM && U.nav.calm == POD_CALM_STANDBY);
    for (uint32_t t = 1000; t < 1400; t += 37) CHECK(pod_ui_wake_ms(&U, t) == pod_view_next_ms(&U.nav, &U.model, t));
    act(POD_A_NEEDS_TALK, 0);   // far works: its equaliser beats
    render(1000);
    CHECK(top()->view == POD_V_TALK_LIST);
    for (uint32_t t = 1000; t < 1400; t += 37) CHECK(pod_ui_wake_ms(&U, t) == pod_view_next_ms(&U.nav, &U.model, t));
    act(POD_A_TALK_TO, 1);   // a2: Pets' listening screen
    CHECK(top()->view == POD_V_TALK);
    for (uint32_t t = 1000; t < 1400; t += 37) CHECK(pod_ui_wake_ms(&U, t) == pod_view_next_ms(&U.nav, &U.model, t));
    pod_model_random(NULL);
}

// The glass's wake lands on the 33 ms frame (POD_PET_STEP_MS), never between, on what is drawn from the clock alone (#5086): the calm
// screen in each style while something moves, and listening's waves. The Talk list's equaliser keeps the 66 ms beat.
static bool on_frame(uint32_t t) { const uint32_t w = pod_ui_wake_ms(&U, t); return w >= 1 && w <= POD_PET_STEP_MS && (t + w) % POD_PET_STEP_MS == 0; }
static void needs_clock_scenes_every_frame(void) {
    for (int c = POD_CALM_STANDBY; c <= POD_CALM_ORBIT; c++) {
        needs_mode_fresh();
        U.nav.calm = (pod_calm_t)c;
        render(1000);
        CHECK(top()->view == POD_V_CALM && pod_home_working(&U.model) > 0);
        for (uint32_t t = 1000; t < 1400; t += 7) CHECK(on_frame(t));
    }
    act(POD_A_NEEDS_TALK, 0);   // far works: its equaliser beats
    render(1000);
    CHECK(top()->view == POD_V_TALK_LIST);
    for (uint32_t t = 1000; t < 1400; t += 7) CHECK(pod_ui_wake_ms(&U, t) == POD_PH_ANIM_MS);
    act(POD_A_TALK_TO, 1);   // a2: Pets' listening screen
    CHECK(top()->view == POD_V_TALK && !U.nav.sending);
    for (uint32_t t = 1000; t < 1400; t += 7) CHECK(on_frame(t));
    pod_model_random(NULL);
}

// A still list and an unlinked Orbit wait for the minute edge, not a second: every feed that changes them is a model change the
// caller redraws on (pod_ui_take_changed, as pro_app's settle reads it), and one that makes something move brings the beat back
// at once (pod_ui_clock_tick's sooner edge).
static void needs_still_screens_wait_for_a_feed(void) {
    needs_mode_fresh();
    const pod_talked_t idle[1] = {{"a2", "Beta", "codex", "", POD_TALKED_IDLE}};
    pod_model_talked(&U.model, idle, 1);
    act(POD_A_NEEDS_TALK, 0);
    render(1000);
    (void)pod_ui_take_changed(&U);
    CHECK(top()->view == POD_V_TALK_LIST && pod_ui_wake_ms(&U, 1000) == 60000);
    CHECK(pod_ui_clock_tick(&U, 1000) && !pod_ui_clock_tick(&U, 2000) && !pod_ui_take_changed(&U));
    // Recents: a2 works now, so its equaliser beats from the next tick
    const pod_talked_t working[1] = {{"a2", "Beta", "codex", "", POD_TALKED_WORKING}};
    pod_model_talked(&U.model, working, 1);
    CHECK(pod_ui_take_changed(&U) && pod_ui_wake_ms(&U, 2100) == POD_PH_ANIM_MS && pod_ui_clock_tick(&U, 2100));
    pod_model_talked(&U.model, idle, 1);
    CHECK(pod_ui_take_changed(&U) && pod_ui_wake_ms(&U, 2200) == 60000);
    // Apps, the Needs you rows (the band), the wall clock and the link: each a change to redraw on
    const pod_app_t apps[1] = {{"vscode", "VS Code", 1, 0, 0}};
    (void)pod_ui_apps(&U, apps, 1, "vscode", 2300);
    CHECK(pod_ui_take_changed(&U));
    (void)feed(1, &C1, 2400);
    CHECK(U.model.needs.count == 1 && pod_ui_take_changed(&U));
    pod_model_wall(&U.model, 1796812980u, 0, true, 2500);
    CHECK(pod_ui_take_changed(&U));
    (void)pod_ui_link(&U, false);
    CHECK(pod_ui_take_changed(&U));
    (void)pod_ui_link(&U, true);
    CHECK(pod_ui_take_changed(&U));
    // Orbit with nobody working is Claude asleep, on its 200 ms step; unlinked it holds still, and the link brings the step back
    needs_mode_fresh();
    U.nav.calm = POD_CALM_ORBIT;
    pod_model_turn(&U.model, "a1", "done", NULL, 0, 900);
    render(1000);
    (void)pod_ui_take_changed(&U);
    CHECK(top()->view == POD_V_CALM && pod_home_working(&U.model) == 0 && pod_ui_wake_ms(&U, 1000) == 200);
    (void)pod_ui_link(&U, false);
    CHECK(pod_ui_take_changed(&U) && pod_ui_wake_ms(&U, 1100) == 60000);
    CHECK(pod_ui_clock_tick(&U, 1100) && !pod_ui_clock_tick(&U, 2000));
    (void)pod_ui_link(&U, true);
    CHECK(pod_ui_take_changed(&U) && pod_ui_wake_ms(&U, 2100) == 100 && pod_ui_clock_tick(&U, 2100));
    pod_model_random(NULL);
}

static const pod_hit_t *hit_id(pod_action_t a, const char *id) {
    for (int i = 0; i < U.frame.hit_count; i++)
        if (U.frame.hits[i].action == a && !strcmp(U.frame.hits[i].id, id)) return &U.frame.hits[i];
    return NULL;
}
// A vertical drag from y0 to y1 in the list's window, then the lift.
static void list_drag(int y0, int y1, uint32_t t) { t_(true, MID_X, y0, t); t_(true, MID_X, (y0 + y1) / 2, t + 30); t_(true, MID_X, y1, t + 60); t_(false, MID_X, y1, t + 90); }
static void talk_list_full(pod_talked_t r[POD_TALKED_MAX]) {   // Talk over ten Recents (r0..r9) and three apps
    needs_mode_fresh();
    memset(r, 0, POD_TALKED_MAX * sizeof r[0]);
    for (int i = 0; i < POD_TALKED_MAX; i++) {
        snprintf(r[i].id, sizeof r[i].id, "r%d", i);
        snprintf(r[i].name, sizeof r[i].name, "Recent %d", i);
        snprintf(r[i].engine, sizeof r[i].engine, "codex");
        r[i].state = POD_TALKED_IDLE;
    }
    pod_model_talked(&U.model, r, POD_TALKED_MAX);
    const pod_app_t apps[3] = {{"harness", "Harness", 4, 0, 0}, {"codex", "ChatGPT", 2, 0, 0}, {"vscode", "VS Code", 1, 0, 0}};
    pod_model_apps(&U.model, apps, 3, "harness");
    act(POD_A_NEEDS_TALK, 0);
}
// Talk's lists land on whole rows after a vertical drag (ph.h: 100 px, 112 on an agents list), the nearest to where the finger left
// them, up to the list's last row (pod_scroll_max). A tap picks the row drawn under the finger, and the agent drawn there even when
// the list moved since.
static void needs_lists_scroll(void) {
    pod_talked_t r[POD_TALKED_MAX];
    talk_list_full(r);
    CHECK(pod_scroll_pitch(&U.nav) == 100);
    render(1000);
    const int last = pod_scroll_max(&U.nav, &U.model);
    CHECK(last > 3 && !find(POD_A_SCROLL));
    list_drag(600, 300, 2000);   // 300 px: three rows
    CHECK(top()->scroll == 3 && top()->view == POD_V_TALK_LIST);
    for (int i = 0; i < 4; i++) list_drag(650, 150, 3000 + 1000 * i);
    CHECK(top()->scroll == last);
    list_drag(200, 350, 8000);   // back 150 px from the end (846): 696, nearest row 7
    CHECK(top()->scroll == last - 2);
    render(9000);
    // A tap on a Recents row on the glass: Talk's frame for that agent, the list's order changed since the draw or not
    const pod_hit_t *h = hit_id(POD_A_TALK_TO, "r8");
    CHECK(h && h->arg == 8);
    const pod_hit_t row = *h;
    const pod_talked_t r8 = r[8];
    memmove(&r[1], &r[0], 8 * sizeof r[0]);   // r8 first: what the row drew is r7 now
    r[0] = r8;
    pod_model_talked(&U.model, r, POD_TALKED_MAX);
    pod_out_t o = tap_hit(&row, 10000);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "r8") && top()->view == POD_V_TALK && !strcmp(top()->agent, "r8"));
    CHECK(U.nav.depth == 3 && U.nav.stack[1].view == POD_V_TALK_LIST && U.nav.stack[1].scroll == last - 2);
    // Listening: a drag scrolls nothing under it
    render(10100);
    list_drag(600, 300, 11000);
    CHECK(U.nav.stack[1].scroll == last - 2 && top()->view == POD_V_TALK);
    pod_model_random(NULL);

    // Harness's Tabs: rows of 100. A tab's agents: rows of 112, so 160 px is one row (it would be two of 100).
    needs_mode_fresh();
    for (int i = 0; i < 8; i++) {
        char id[8], name[16];
        snprintf(id, sizeof id, "b%d", i);
        snprintf(name, sizeof name, "Builder %d", i);
        pod_model_agent(&U.model, id, name, "claude", "mac");
    }
    pod_model_agents_end(&U.model);
    static const char *b[] = {"b0", "b1", "b2", "b3", "b4", "b5", "b6", "b7"};
    const char *const *ids[1] = {b};
    uint8_t cnt[1] = {8};
    cable_swarm_t it[1] = {{"s9", "Crew", 8, 8}};
    pod_model_swarms(&U.model, it, ids, cnt, 1, "s9", NULL, 0);
    act(POD_A_NEEDS_TALK, 0);
    act(POD_A_TABS_LIST, 0);
    CHECK(top()->view == POD_V_TABS_LIST && pod_scroll_pitch(&U.nav) == 100);
    act(POD_A_TAB_AGENTS, 0);
    CHECK(top()->view == POD_V_AGENTS_LIST && pod_scroll_pitch(&U.nav) == 112);
    render(1000);
    CHECK(pod_scroll_max(&U.nav, &U.model) == 3);   // eight rows of 112 and the 40 px end in the 614 px window: 322 px over
    list_drag(600, 440, 2000);
    CHECK(top()->scroll == 1);
    render(2500);
    h = hit_id(POD_A_TALK_TO, "b3");
    CHECK(h && tap_hit(h, 3000).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK && !strcmp(top()->agent, "b3"));
    pod_model_random(NULL);
}

// While a finger drags one of the Inbox mode's lists, the list follows it by the px (#5086), not in rows: every move redraws, the rows
// where the finger put them (a row's hit moves with it), and the lift lands on the nearest whole row. A drag pulls neither end past its
// place, and coming back from one moves the list at once.
static int row_y(const char *id) { const pod_hit_t *h = hit_id(POD_A_TALK_TO, id); return h ? h->y : -1; }
static bool move_(int y, uint32_t t) { bool c = false; pod_ui_touch(&U, true, MID_X, y, t, &c); return c; }
static bool lift_(int y, uint32_t t) { bool c = false; pod_ui_touch(&U, false, MID_X, y, t, &c); return c; }
static void needs_list_follows_the_finger(void) {
    pod_talked_t r[POD_TALKED_MAX];
    talk_list_full(r);
    render(1000);
    const int y0 = row_y("r2"), last = pod_scroll_max(&U.nav, &U.model);
    CHECK(y0 > 0 && top()->scroll == 0 && last == 9);
    t_(true, MID_X, 600, 2000);
    CHECK(move_(570, 2016));   // past the tap's slop: the drag begins, and the list moves the 30 px it went
    render(2017);
    CHECK(row_y("r2") == y0 - 30);
    for (int i = 1; i <= 10; i++) {   // ten moves of 10 px: each one redraws, the rows 10 px further up
        CHECK(move_(570 - 10 * i, 2016 + 16 * (uint32_t)i));
        render(2017 + 16 * (uint32_t)i);
        CHECK(row_y("r2") == y0 - 30 - 10 * i);
    }
    CHECK(lift_(470, 2300) && top()->scroll == 1);   // 130 px: the nearest row is the first one down
    render(2301);
    CHECK(row_y("r2") == y0 - 100);
    t_(true, MID_X, 600, 3000);
    CHECK(move_(540, 3016));   // 60 px more: 160, nearer the second row
    CHECK(lift_(540, 3032) && top()->scroll == 2);
    render(3033);
    CHECK(row_y("r2") == y0 - 200);
    // Pulled past the top: the list stops on its first row; 10 px back up moves it 10 px at once, and the lift lands on row 0.
    t_(true, MID_X, 200, 4000);
    CHECK(move_(650, 4016));
    render(4017);
    CHECK(row_y("r2") == y0);
    CHECK(!move_(700, 4032));   // further down: nothing more to show
    CHECK(move_(690, 4048));
    render(4049);
    CHECK(row_y("r2") == y0 - 10);
    CHECK(lift_(690, 4064) && top()->scroll == 0);
    // At its end the last row rests where the content's end meets the glass (846 px, short of 9 x 100). Pushed further, nothing moves;
    // 10 px back down moves it 10 px at once, and the lift lands on the row nearest that: the last.
    for (int i = 0; i < 4; i++) list_drag(650, 150, 5000 + 1000 * (uint32_t)i);
    CHECK(top()->scroll == last);
    render(9000);
    const int ye = row_y("r9");
    CHECK(ye > 0);
    t_(true, MID_X, 600, 10000);
    CHECK(!move_(300, 10016));
    render(10017);
    CHECK(row_y("r9") == ye);
    CHECK(move_(310, 10032));
    render(10033);
    CHECK(row_y("r9") == ye + 10);
    CHECK(lift_(310, 10048) && top()->scroll == last);
    render(10049);
    CHECK(row_y("r9") == ye);
    // A drag is never a tap: its lift talks to nobody.
    t_(true, MID_X, 600, 11000);
    CHECK(move_(640, 11016));
    t_(false, MID_X, 640, 11032);
    CHECK(top()->view == POD_V_TALK_LIST);
    pod_model_random(NULL);
}

// A cancelled contact (the touch chip's reset, an update coming up) lands the list it held as a lift does: on the nearest row.
static void needs_list_lands_on_cancel(void) {
    pod_talked_t r[POD_TALKED_MAX];
    talk_list_full(r);
    render(1000);
    const int y0 = row_y("r2");
    t_(true, MID_X, 600, 2000);
    CHECK(move_(570, 2016) && move_(470, 2032));   // 130 px
    render(2033);
    CHECK(row_y("r2") == y0 - 130);
    pod_ui_touch_cancel(&U);
    CHECK(top()->scroll == 1 && U.dirty);
    render(2050);
    CHECK(row_y("r2") == y0 - 100);
    CHECK(U.nav.drag_px == 0);
    pod_model_random(NULL);
}

// A drag holds only its own list: a screen put on top under the finger (as a feed does) is drawn at its own rest, not where the
// finger held the list under it.
static void needs_list_drag_stays_with_its_list(void) {
    pod_talked_t r[POD_TALKED_MAX];
    talk_list_full(r);
    for (int i = 0; i < 8; i++) {
        char id[8], name[16];
        snprintf(id, sizeof id, "b%d", i);
        snprintf(name, sizeof name, "Builder %d", i);
        pod_model_agent(&U.model, id, name, "claude", "mac");
    }
    pod_model_agents_end(&U.model);
    static const char *b[] = {"b0", "b1", "b2", "b3", "b4", "b5", "b6", "b7"};
    const char *const *ids[1] = {b};
    uint8_t cnt[1] = {8};
    cable_swarm_t it[1] = {{"s9", "Crew", 8, 8}};
    pod_model_swarms(&U.model, it, ids, cnt, 1, "s9", NULL, 0);
    act(POD_A_TABS_LIST, 0);
    act(POD_A_TAB_AGENTS, 0);
    render(1000);
    const int yb = row_y("b0");
    CHECK(yb > 0 && pod_scroll_max(&U.nav, &U.model) > 1);
    act(POD_A_BACK, 0);
    act(POD_A_BACK, 0);
    render(1500);
    CHECK(top()->view == POD_V_TALK_LIST);
    const int y0 = row_y("r2");
    t_(true, MID_X, 600, 2000);
    CHECK(move_(570, 2016) && move_(470, 2032));   // 130 px
    render(2033);
    CHECK(row_y("r2") == y0 - 130);
    act(POD_A_TABS_LIST, 0);   // a tab's agents come up under the finger
    act(POD_A_TAB_AGENTS, 0);
    render(2050);
    CHECK(top()->view == POD_V_AGENTS_LIST && top()->scroll == 0 && row_y("b0") == yb);
    CHECK(U.nav.drag_px == 0);
    pod_model_random(NULL);
}

// Pets' lists keep their whole-row steps (#5086 is the Inbox mode's): on Notices a move short of half a row (85 px) redraws nothing and
// leaves the rows where they are; past half a row it steps one row.
static void pets_list_steps_rows(void) {
    fresh();
    act(POD_A_INBOX, 0);
    for (int i = 0; i < 8; i++) {
        char id[8], nm[8];
        snprintf(id, sizeof id, "u%d", i);
        snprintf(nm, sizeof nm, "n%d", i);
        pod_model_unread_add(&U.model, id, nm, "A finished turn.", 40, 900);
    }
    render(1000);
    CHECK(pod_scroll_pitch(&U.nav) == 170 && pod_scroll_max(&U.nav, &U.model) > 1);
    const pod_hit_t *h = find(POD_A_OPEN_NOTIF);
    CHECK(h);
    const int y0 = h->y;
    t_(true, MID_X, 600, 2000);
    for (int i = 1; i <= 8; i++) {
        CHECK(!move_(600 - 10 * i, 2000 + 16 * (uint32_t)i));
        render(2001 + 16 * (uint32_t)i);
        CHECK(find(POD_A_OPEN_NOTIF)->y == y0 && top()->scroll == 0);
    }
    CHECK(move_(510, 2200) && top()->scroll == 1);
    CHECK(!lift_(510, 2216) && top()->scroll == 1);
}

// The edges (plan B9): the top edge's swipe down goes back to the Inbox from Talk (a list or Talk's frame) and is never armed on the
// calm screen or a page (Notices are not reached, D12); the bottom zone's swipe up (from y 620, 80 px, vertical) opens Talk from the
// calm screen and a page alone.
static void needs_edge_zones(void) {
    needs_mode_fresh();
    render(1000);
    t_(true, MID_X, 20, 1000);
    CHECK(!U.bar && !U.edge);
    t_(false, MID_X, 200, 1100);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_CALM);
    t_(true, MID_X, 610, 2000);   // above the bottom zone
    CHECK(!U.edge);
    t_(false, MID_X, 400, 2100);
    CHECK(U.nav.depth == 1);
    t_(true, 300, 650, 3000);   // mostly sideways
    t_(false, 460, 560, 3100);
    CHECK(U.nav.depth == 1);
    t_(true, MID_X, 650, 4000);
    CHECK(!U.bar && U.edge);
    t_(false, MID_X, 570, 4100);
    CHECK(U.nav.depth == 2 && top()->view == POD_V_TALK_LIST);
    render(4200);
    t_(true, MID_X, 650, 5000);   // Talk's own bottom: its list
    CHECK(!U.edge);
    t_(false, MID_X, 560, 5100);
    CHECK(U.nav.depth == 2);
    t_(true, MID_X, 20, 6000);
    CHECK(U.bar && !U.edge);
    t_(false, MID_X, 79 + 20, 6100);   // 79 px: not yet
    CHECK(U.nav.depth == 2);
    t_(true, MID_X, 20, 7000);
    t_(false, MID_X, 100, 7100);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_CALM);
    // Listening: its swipe down ends it at the Inbox, the voice aborted
    act(POD_A_NEEDS_TALK, 0);
    act(POD_A_TALK_TO, 1);
    render(8000);
    t_(true, MID_X, 20, 8000);
    CHECK(U.bar && !U.edge);
    pod_out_t o = t_(false, MID_X, 130, 8100);
    CHECK(o.fx == POD_FX_VOICE_ABORT && !strcmp(o.agent, "a2") && U.nav.depth == 1 && top()->view == POD_V_CALM);
    // A page: no top edge; the bottom zone's swipe up sets it aside for Talk's list
    feed(1, (ht_need_t[]){C2}, 9000);
    CHECK(!pod_ui_needs_take(&U, 9000) && pod_ui_card_up(&U));
    render(9000);
    t_(true, MID_X, 20, 10000);
    CHECK(!U.bar && !U.edge);
    t_(false, MID_X, 200, 10100);
    CHECK(pod_ui_card_up(&U) && U.nav.depth == 1);
    t_(true, MID_X, 650, 11000);
    CHECK(!U.bar && U.edge);
    t_(false, MID_X, 560, 11100);
    CHECK(!pod_ui_card_up(&U) && U.nav.depth == 2 && top()->view == POD_V_TALK_LIST);
    CHECK(ht_needs_waiting(&U.model.needs, NULL) == 1);   // its row still waits: the band counts it
    pod_model_random(NULL);
}

// Unlinked, the calm screen is the Inbox mode's first screen alone, as Pets' Home is: its swipe up opens no Talk, whose way back is
// the linked top edge.
static void needs_unlinked_stays_calm(void) {
    needs_mode_fresh();
    pod_ui_link(&U, false);
    render(1000);
    t_(true, MID_X, 650, 1000);
    t_(false, MID_X, 560, 1100);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_CALM);
    pod_ui_link(&U, true);
    t_(true, MID_X, 650, 2000);
    t_(false, MID_X, 560, 2100);
    CHECK(U.nav.depth == 2 && top()->view == POD_V_TALK_LIST);
    pod_model_random(NULL);
}

// The Inbox's root is its pages while a row waits (D2), else the calm screen. A row shows there once nothing stands in its way,
// whether it may take the screen or not, the quiet after a touch or not; the page the person is on stays put under a new row; the
// calm screen the pages give way to is drawn afresh (D3). A row that may take the screen takes it from Talk's lists, after the quiet,
// and the stack pops to the root; never over listening.
static void needs_root_shows_pages(void) {
    needs_mode_fresh();
    CHECK(U.nav.calm == POD_CALM_STANDBY);
    U.touched = true;
    U.last_touch_ms = 1000;
    CHECK(!feed(1, (ht_need_t[]){C2}, 1000) && !pod_ui_card_up(&U));   // the frame alone opens nothing
    CHECK(!pod_ui_needs_take(&U, 1000) && pod_ui_card_up(&U) && !strcmp(page_id(), "c2") && U.nav.depth == 1);
    feed(2, (ht_need_t[]){C3, C2}, 2000);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
    CHECK(!pod_ui_needs_take(&U, 5000) && !strcmp(page_id(), "c2"));
    feed(0, NULL, 6000);
    CHECK(!pod_ui_card_up(&U) && top()->view == POD_V_CALM && U.nav.calm != POD_CALM_STANDBY);
    // A finger on the glass holds it back to its lift
    t_(true, MID_X, 300, 7000);
    feed(1, (ht_need_t[]){C2}, 7000);
    CHECK(!pod_ui_needs_take(&U, 7000) && !pod_ui_card_up(&U));
    t_(false, MID_X, 300, 7050);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
    // From Talk's list: the quiet, then the root
    feed(0, NULL, 8000);
    act(POD_A_NEEDS_TALK, 0);
    U.last_touch_ms = 8000;
    feed(1, (ht_need_t[]){C1}, 8000);
    CHECK(!pod_ui_needs_take(&U, 9999) && !pod_ui_card_up(&U) && top()->view == POD_V_TALK_LIST);
    CHECK(pod_ui_needs_take(&U, 10000) && pod_ui_card_up(&U) && !strcmp(page_id(), "c1") && U.nav.depth == 1);
    // Listening holds it back, the quiet long over
    needs_mode_fresh();
    act(POD_A_NEEDS_TALK, 0);
    act(POD_A_TALK_TO, 1);
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(!pod_ui_needs_take(&U, 9000) && !pod_ui_card_up(&U) && top()->view == POD_V_TALK && U.nav.depth == 3);
    pod_model_random(NULL);
}

// The host's moves have no screen in the Inbox mode: a focus and an app the Mac brings forward move nothing on a list or a page. A
// pane row's open asks the Mac for the agent and its page stays (no room to show). A link drop ends at the root, listening with it.
static void needs_host_moves_nothing(void) {
    static pod_nav_t n0;
    static const pod_app_t apps[2] = {{"harness", "Harness", 4, 0, 0}, {"codex", "ChatGPT", 2, 0, 0}};
    needs_mode_fresh();
    act(POD_A_NEEDS_TALK, 0);
    act(POD_A_TABS_LIST, 0);
    memcpy(&n0, &U.nav, sizeof n0);
    pod_ui_focus(&U, "a1", 10000);
    pod_ui_apps(&U, apps, 2, "codex", 10000);
    pod_ui_focus(&U, "a1", 10100);
    CHECK(!memcmp(&U.nav, &n0, sizeof n0) && !U.pending_focus[0]);
    needs_mode_fresh();
    ht_need_t p = need_("p1", "a3", HT_NEED_PANE, 0, true);
    feed(1, &p, 1000);
    CHECK(pod_ui_needs_take(&U, 1000) && !strcmp(page_id(), "p1"));
    pod_ui_focus(&U, "a1", 1500);
    CHECK(pod_ui_card_up(&U) && U.nav.depth == 1);
    render(2000);
    pod_out_t o = tap_(360, LETTER_Y, 2000);
    CHECK(o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a3"));
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "p1") && U.nav.depth == 1);
    // The link drops from Tabs' list, and from listening
    needs_mode_fresh();
    act(POD_A_NEEDS_TALK, 0);
    act(POD_A_TABS_LIST, 0);
    pod_ui_link(&U, false);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_CALM);
    pod_ui_link(&U, true);
    act(POD_A_NEEDS_TALK, 0);
    act(POD_A_TALK_TO, 1);
    pod_ui_link(&U, false);
    CHECK(U.nav.depth == 1 && top()->view == POD_V_CALM);
    pod_model_random(NULL);
}

// The sent check after a Reply (D18): reached, it shows over the next page, no agent's screen (the Inbox mode has none). It holds
// 900 ms, the glass waking for its end, and nothing takes the screen under it; then the Inbox's root: the next page, or the calm
// screen, where the answered row is no page while the daemon has yet to drop it.
static void needs_sent_check(void) {
    needs_mode_fresh();
    feed(2, (ht_need_t[]){C1, C2}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000) && !strcmp(page_id(), "c1"));
    render(2000);
    pod_out_t o = tap_on(POD_A_NEED_REPLY, 2000);
    CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, "a2") && !strcmp(o.row, "c1"));
    render(2100);
    CHECK(tap_(360, 360, 2200).fx == POD_FX_VOICE_END);
    CHECK(pod_ui_reply_reached(&U, "a2", 3000));
    CHECK(U.nav.card.sent_check && pod_ui_card_up(&U) && !strcmp(page_id(), "c2") && U.nav.depth == 1);
    CHECK(pod_ui_talking(&U) && pod_ui_wake_ms(&U, 3000) <= POD_SENT_MS && pod_ui_wake_ms(&U, 3500) <= 400);
    (void)pod_ui_clock_tick(&U, 3899);
    CHECK(U.nav.card.sent_check);
    CHECK(pod_ui_clock_tick(&U, 3900) && !U.nav.card.sent_check && pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
    // c1 went. The last page's: nothing takes the screen under the check; then the next row that waits, not the answered one
    feed(1, (ht_need_t[]){C2}, 4000);
    render(5000);
    tap_on(POD_A_NEED_REPLY, 5000);
    render(5100);
    tap_(360, 360, 5200);
    CHECK(pod_ui_reply_reached(&U, "a3", 7300) && U.nav.card.sent_check && !pod_ui_card_up(&U));
    feed(2, (ht_need_t[]){C2, C3}, 7400);
    CHECK(!pod_ui_needs_take(&U, 7500) && !pod_ui_card_up(&U));
    CHECK(pod_ui_clock_tick(&U, 8200) && !U.nav.card.sent_check && pod_ui_card_up(&U) && !strcmp(page_id(), "c3"));
    // The calm screen, the answered row lingering; once it went, a row by that id is a new one
    needs_mode_fresh();
    feed(1, (ht_need_t[]){C2}, 1000);
    CHECK(!pod_ui_needs_take(&U, 1000) && !strcmp(page_id(), "c2"));
    render(2000);
    tap_on(POD_A_NEED_REPLY, 2000);
    render(2100);
    tap_(360, 360, 2200);
    CHECK(pod_ui_reply_reached(&U, "a3", 3000) && U.nav.card.sent_check && !pod_ui_card_up(&U));
    CHECK(pod_ui_clock_tick(&U, 3900) && !U.nav.card.sent_check && !pod_ui_card_up(&U) && top()->view == POD_V_CALM);
    CHECK(!pod_ui_needs_take(&U, 4000) && !pod_ui_card_up(&U));
    feed(0, NULL, 4100);
    feed(1, (ht_need_t[]){C2}, 4200);
    CHECK(!pod_ui_needs_take(&U, 4300) && pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
    pod_model_random(NULL);
}

// Talk's frame's first contact can come before its scene is drawn, the glass's hits still the list's: after the row's tap the next is
// the whole screen's send tap (hands free), not a row's pick nor the band's way back, and the top edge's swipe down still ends it.
static void needs_listening_first_tap_sends(void) {
    needs_mode_fresh();
    act(POD_A_NEEDS_TALK, 0);
    render(1000);
    CHECK(hit_id(POD_A_TALK_TO, "a2") && hit_id(POD_A_TALK_TO, "far"));
    const pod_hit_t a2 = *hit_id(POD_A_TALK_TO, "a2"), far = *hit_id(POD_A_TALK_TO, "far");
    CHECK(tap_hit(&a2, 2000).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK && U.hands_free);
    pod_out_t o = tap_hit(&far, 2200);
    CHECK(o.fx == POD_FX_VOICE_END && !strcmp(o.agent, "a2") && U.nav.sending && top()->view == POD_V_TALK && !strcmp(top()->agent, "a2"));
    // The band drawn over the list
    needs_mode_fresh();
    feed(1, (ht_need_t[]){C2}, 500);
    act(POD_A_NEEDS_TALK, 0);
    render(1000);
    CHECK(find(POD_A_NEED_BAND) && hit_id(POD_A_TALK_TO, "a2"));
    const pod_hit_t band = *find(POD_A_NEED_BAND), row = *hit_id(POD_A_TALK_TO, "a2");
    CHECK(tap_hit(&row, 2000).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK);
    o = tap_hit(&band, 2200);
    CHECK(o.fx == POD_FX_VOICE_END && U.nav.sending && U.nav.depth == 3 && !pod_ui_card_up(&U));
    // The top edge's swipe down
    needs_mode_fresh();
    act(POD_A_NEEDS_TALK, 0);
    render(1000);
    CHECK(tap_hit(&a2, 2000).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK);
    t_(true, 100, 20, 2200);
    o = t_(false, 100, 130, 2300);
    CHECK(o.fx == POD_FX_VOICE_ABORT && !strcmp(o.agent, "a2") && U.nav.depth == 1 && top()->view == POD_V_CALM);
    pod_model_random(NULL);
}

// The ‹ on every screen Talk opened (#5127): drawn last, so its hit wins over listening's full-screen send tap, it pops to the list
// the row was on, aborting the voice while it records or sends; from the room and the recap it only pops. A row's tap, then Pets'
// own flow: the send, the room while the agent works, its recap once done.
static void needs_back_button_on_talk_frames(void) {
    for (int from = 0; from < 4; from++) {   // listening, sending, the room, the recap
        needs_mode_fresh();
        act(POD_A_NEEDS_TALK, 0);
        render(1000);
        const pod_hit_t a2 = *hit_id(POD_A_TALK_TO, "a2");
        CHECK(tap_hit(&a2, 2000).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK && U.nav.depth == 3);
        if (from >= 1) { render(2100); CHECK(tap_(MID_X, 400, 2200).fx == POD_FX_VOICE_END && U.nav.sending); }
        if (from >= 2) { pod_model_turn(&U.model, "a2", "started", NULL, 0, 3000); render(3500); }   // its turn: the room
        if (from == 3) { pod_model_turn(&U.model, "a2", "done", NULL, 0, 4000); pod_model_recap(&U.model, "a2", "Done. Tests pass.", false); }
        render(5000);
        static const pod_view_t want[4] = {POD_V_TALK, POD_V_TALK, POD_V_AGENT, POD_V_RECAP};
        const pod_hit_t *back = &U.frame.hits[U.frame.hit_count - 1];
        CHECK(top()->view == want[from] && back->action == POD_A_BACK && back->x == 28 && back->y == 24 && back->w == 60 && back->h == 60);
        pod_out_t o = tap_(58, 54, 6000);
        CHECK(o.fx == (from < 2 ? POD_FX_VOICE_ABORT : POD_FX_NONE) && (from >= 2 || !strcmp(o.agent, "a2")));
        CHECK(U.nav.depth == 2 && top()->view == POD_V_TALK_LIST && !U.nav.sending && !pod_ui_talking(&U));
    }
    pod_model_random(NULL);
}

// #5143: in the Inbox mode a right swipe on a screen that draws the lists' ‹ is a tap on that ‹: the same nav and the same out, from
// Tabs' list, a tab's or an app's agents and every Talk frame (listening hands free and sending abort the voice). Each screen is set up
// once, saved, and given a right swipe, then restored and given a tap on its ‹ that lifts at the same time, then restored again and
// given the same swipe from the ‹ itself (in the top edge), which goes back once, not as the swipe and the ‹'s tap both.
static pod_ui_t U0;
static uint32_t s_draws0;
static void save_ui(void) { memcpy(&U0, &U, sizeof U); s_draws0 = s_draws; }
static void restore_ui(void) { memcpy(&U, &U0, sizeof U); s_draws = s_draws0; }
enum { BK_TABS_LIST, BK_TAB_AGENTS, BK_APP_AGENTS, BK_LISTENING, BK_SENDING, BK_ROOM, BK_RECAP, BK_SCREENS };
static void back_screen(int k) {
    if (k <= BK_APP_AGENTS) {
        pod_talked_t r[POD_TALKED_MAX];
        talk_list_full(r);
        act(POD_A_SCROLL, 3);   // Talk's list rests three rows down: Tabs' way back lands there
        if (k == BK_APP_AGENTS) act(POD_A_TALK_APP, 1);
        else act(POD_A_TABS_LIST, 0);
        if (k == BK_TAB_AGENTS) act(POD_A_TAB_AGENTS, 0);
        render(5000);
        CHECK(top()->view == (k == BK_TABS_LIST ? POD_V_TABS_LIST : POD_V_AGENTS_LIST));
    } else {
        needs_mode_fresh();
        act(POD_A_NEEDS_TALK, 0);
        render(1000);
        const pod_hit_t a2 = *hit_id(POD_A_TALK_TO, "a2");
        CHECK(tap_hit(&a2, 2000).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK && U.hands_free);
        if (k >= BK_SENDING) { render(2100); CHECK(tap_(MID_X, 400, 2200).fx == POD_FX_VOICE_END && U.nav.sending); }
        if (k >= BK_ROOM) { pod_model_turn(&U.model, "a2", "started", NULL, 0, 3000); render(3500); }
        if (k == BK_RECAP) { pod_model_turn(&U.model, "a2", "done", NULL, 0, 4000); pod_model_recap(&U.model, "a2", "Done. Tests pass.", false); }
        render(5000);
        static const pod_view_t want[4] = {POD_V_TALK, POD_V_TALK, POD_V_AGENT, POD_V_RECAP};
        CHECK(top()->view == want[k - BK_LISTENING] && pod_ui_talking(&U) == (k <= BK_SENDING));
    }
    CHECK(find(POD_A_BACK));
}
static void needs_swipe_right_is_back(void) {
    static pod_nav_t swiped_nav, tapped_nav;
    for (int k = 0; k < BK_SCREENS; k++) {
        back_screen(k);
        save_ui();
        const uint8_t depth = U.nav.depth;
        t_(true, 200, 400, 6000);
        t_(true, 350, 402, 6040);
        const pod_out_t s = t_(false, 500, 405, 6080);
        memcpy(&swiped_nav, &U.nav, sizeof swiped_nav);
        const bool s_talking = pod_ui_talking(&U), s_hands = U.hands_free;
        restore_ui();
        const pod_hit_t back = *find(POD_A_BACK);
        t_(true, back.x + back.w / 2, back.y + back.h / 2, 6000);
        const pod_out_t b = t_(false, back.x + back.w / 2, back.y + back.h / 2, 6080);
        CHECK(U.nav.depth < depth && !pod_ui_talking(&U));   // the ‹ went back
        CHECK(b.fx == (k == BK_LISTENING || k == BK_SENDING ? POD_FX_VOICE_ABORT : POD_FX_NONE));
        CHECK(swiped_nav.depth < depth);   // so did the swipe
        CHECK(s.fx == b.fx && !strcmp(s.agent, b.agent) && !strcmp(s.row, b.row) && s.swipe == b.swipe);
        CHECK(!memcmp(&swiped_nav, &U.nav, sizeof swiped_nav) && s_talking == pod_ui_talking(&U) && s_hands == U.hands_free);
        memcpy(&tapped_nav, &U.nav, sizeof tapped_nav);
        restore_ui();
        const int bx = back.x + back.w / 2, by = back.y + back.h / 2;
        CHECK(by < POD_BAR_H);
        t_(true, bx, by, 6000);
        t_(true, bx + 150, by + 2, 6040);
        const pod_out_t o = t_(false, bx + 300, by + 5, 6080);
        CHECK(o.fx == b.fx && !strcmp(o.agent, b.agent) && !memcmp(&tapped_nav, &U.nav, sizeof tapped_nav));
    }
    pod_model_random(NULL);
}

// A tab's agents in the Inbox mode: Crew's eight builders, rows of 112, so the list scrolls (pod_scroll_max 3).
static void crew_agents(void) {
    needs_mode_fresh();
    for (int i = 0; i < 8; i++) {
        char id[8], name[16];
        snprintf(id, sizeof id, "b%d", i);
        snprintf(name, sizeof name, "Builder %d", i);
        pod_model_agent(&U.model, id, name, "claude", "mac");
    }
    pod_model_agents_end(&U.model);
    static const char *b[] = {"b0", "b1", "b2", "b3", "b4", "b5", "b6", "b7"};
    const char *const *ids[1] = {b};
    uint8_t cnt[1] = {8};
    cable_swarm_t it[1] = {{"s9", "Crew", 8, 8}};
    pod_model_swarms(&U.model, it, ids, cnt, 1, "s9", NULL, 0);
    act(POD_A_NEEDS_TALK, 0);
    act(POD_A_TABS_LIST, 0);
    act(POD_A_TAB_AGENTS, 0);
    CHECK(top()->view == POD_V_AGENTS_LIST && pod_scroll_pitch(&U.nav) == 112 && pod_scroll_max(&U.nav, &U.model) == 3);
}
// What stays as it was (#5143): a left swipe on a ‹ screen, a slow sideways drag (no back, and while listening no send either); on a
// list with the ‹, a vertical drag follows the finger and lands on a row, with some sideways drift or a sideways end, and a row's tap
// talks. Talk's list, the Inbox's calm root and a Needs you page draw no ‹: a right swipe there is what it was (nothing, nothing, the
// previous page), as is one that begins on the Needs you band over a ‹ screen (nothing), and on a Pets room the previous agent.
static void needs_swipe_right_leaves_the_rest(void) {
    static pod_nav_t n0;
    for (int k = 0; k < BK_SCREENS; k++) {
        back_screen(k);
        memcpy(&n0, &U.nav, sizeof n0);
        CHECK(t_(true, 500, 400, 6000).fx == POD_FX_NONE);
        t_(true, 350, 402, 6040);
        CHECK(t_(false, 200, 405, 6080).fx == POD_FX_NONE && !memcmp(&n0, &U.nav, sizeof n0));   // left: nothing
        t_(true, 150, 400, 7000);
        for (int i = 1; i <= 15; i++) t_(true, 150 + 20 * i, 400, 7000 + 100 * (uint32_t)i);
        CHECK(t_(false, 450, 400, 8600).fx == POD_FX_NONE && !memcmp(&n0, &U.nav, sizeof n0));   // slow: nothing
        CHECK(pod_ui_talking(&U) == (k == BK_LISTENING || k == BK_SENDING));
    }
    // A tab's agents: a vertical drag follows the finger, with some drift, and lands on a row; one that ends sideways is still a drag
    crew_agents();
    render(1000);
    const int y0 = row_y("b2");
    t_(true, MID_X, 600, 2000);
    CHECK(move_(570, 2016));
    render(2017);
    CHECK(row_y("b2") == y0 - 30);
    pod_ui_touch(&U, true, MID_X + 30, 520, 2032, NULL);
    pod_ui_touch(&U, true, MID_X + 40, 470, 2048, NULL);
    render(2049);
    CHECK(row_y("b2") == y0 - 130);
    t_(false, MID_X + 40, 470, 2064);
    CHECK(U.nav.depth == 4 && top()->view == POD_V_AGENTS_LIST && top()->scroll == 1);
    t_(true, 200, 600, 3000);
    t_(true, 205, 560, 3016);   // the drag begins
    t_(true, 520, 560, 3040);
    CHECK(t_(false, 520, 560, 3060).fx == POD_FX_NONE && U.nav.depth == 4 && top()->view == POD_V_AGENTS_LIST && top()->scroll == 1);
    render(3100);
    const pod_hit_t *h = hit_id(POD_A_TALK_TO, "b3");
    CHECK(h && tap_hit(h, 4000).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK && !strcmp(top()->agent, "b3"));
    pod_model_random(NULL);
    // Talk's list: a right swipe, nothing
    pod_talked_t r[POD_TALKED_MAX];
    talk_list_full(r);
    render(1000);
    CHECK(!find(POD_A_BACK));
    memcpy(&n0, &U.nav, sizeof n0);
    swipe(200, 400, 500, 405, 2000);
    CHECK(top()->view == POD_V_TALK_LIST && !memcmp(&n0, &U.nav, sizeof n0));
    pod_model_random(NULL);
    // The calm root: nothing
    needs_mode_fresh();
    render(1000);
    memcpy(&n0, &U.nav, sizeof n0);
    swipe(200, 400, 500, 405, 2000);
    CHECK(top()->view == POD_V_CALM && !memcmp(&n0, &U.nav, sizeof n0));
    pod_model_random(NULL);
    // The Needs you band over Tabs' list: a right swipe that begins on it is the band's, which a sideways swipe does nothing; its tap
    // still opens the page
    needs_mode_fresh();
    feed(1, (ht_need_t[]){C2}, 500);
    act(POD_A_NEEDS_TALK, 0);
    act(POD_A_TABS_LIST, 0);
    render(1000);
    CHECK(find(POD_A_NEED_BAND) && find(POD_A_BACK) && !pod_ui_card_up(&U));
    memcpy(&n0, &U.nav, sizeof n0);
    swipe(300, 20, 500, 25, 2000);
    CHECK(top()->view == POD_V_TABS_LIST && !memcmp(&n0, &U.nav, sizeof n0) && !pod_ui_card_up(&U));
    tap_(BAND_TAP, 3000);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
    pod_model_random(NULL);
    // A Needs you page: a right swipe turns back a page
    needs_mode_fresh();
    feed(3, (ht_need_t[]){C1, C2, C3}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000) && !strcmp(page_id(), "c1"));
    render(3000);
    swipe(500, 300, 200, 305, 3000);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
    render(3500);
    swipe(200, 300, 500, 305, 4000);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c1") && U.nav.depth == 1);
    pod_model_random(NULL);
    // Pets: a right swipe on a room is the previous agent
    fresh();
    to_agent(0, 1);
    render(1000);
    CHECK(!strcmp(top()->agent, "a2"));
    swipe(200, 300, 560, 310, 2000);
    CHECK(U.nav.depth == 3 && top()->view == POD_V_AGENT && !strcmp(top()->agent, "a1"));
}

// No toast in the Inbox mode (D22a: its tap would open Notices, which the mode has not), over Talk's room either (#5127): an alert
// there chimes alone, and a toast Pets raised just before the switch is not drawn there. The ‹ stays the last hit.
static void needs_no_toast_over_talk_room(void) {
    for (int carried = 0; carried < 2; carried++) {
        if (carried) {   // Pets' toast over a1's room, then the switch to the Inbox mode
            fresh();
            to_agent(0, 0);
            CHECK(pod_ui_notify(&U, "a3", POD_TIER_ALERT, true, 1000) && U.ban_on);
            const pod_talked_t r[1] = {{"a2", "Beta", "codex", "", POD_TALKED_IDLE}};
            pod_model_talked(&U.model, r, 1);
            pod_ui_screen(&U, POD_MODE_NEEDS, 1100);
        } else {
            needs_mode_fresh();
        }
        act(POD_A_NEEDS_TALK, 0);
        render(1200);
        const pod_hit_t a2 = *hit_id(POD_A_TALK_TO, "a2");
        CHECK(tap_hit(&a2, 2000).fx == POD_FX_VOICE_BEGIN);
        render(2100);
        CHECK(tap_(MID_X, 400, 2200).fx == POD_FX_VOICE_END);
        pod_model_turn(&U.model, "a2", "started", NULL, 0, 3000);
        render(3500);
        CHECK(top()->view == POD_V_AGENT);
        if (!carried) CHECK(pod_ui_notify(&U, "a3", POD_TIER_ALERT, true, 3600) && !U.ban_on);   // the chime alone
        render(3700);
        CHECK(!U.frame.banner && !find(POD_A_BANNER) && U.frame.hits[U.frame.hit_count - 1].action == POD_A_BACK);
    }
    pod_model_random(NULL);
}

// A mode switch ends Pets' toast, as the glass moving by itself does (the entry stays unread): the Inbox mode keeps no hidden toast,
// and back in Pets within its time no room shows it again.
static void mode_switch_ends_the_toast(void) {
    fresh();
    to_agent(0, 0);
    CHECK(pod_ui_notify(&U, "a3", POD_TIER_ALERT, true, 1000) && U.ban_on);
    render(1050);
    CHECK(U.frame.banner && find(POD_A_BANNER));
    pod_ui_screen(&U, POD_MODE_NEEDS, 1100);
    render(1150);
    CHECK(!U.ban_on && !U.frame.banner);
    pod_ui_screen(&U, POD_MODE_PETS, 1300);
    to_agent(0, 0);
    render(1400);
    CHECK(!U.frame.banner && !find(POD_A_BANNER) && pod_model_unread_find(&U.model, "a3"));
}

// While Talk's frame sends, a tap on the band the list drew (its scene not drawn yet) is still the way back to the Inbox's page: the
// voice it leaves is aborted, not left open with no screen.
static void needs_band_tap_aborts_the_voice_it_leaves(void) {
    needs_mode_fresh();
    feed(1, (ht_need_t[]){C2}, 500);
    act(POD_A_NEEDS_TALK, 0);
    render(1000);
    CHECK(find(POD_A_NEED_BAND) && hit_id(POD_A_TALK_TO, "a2"));
    const pod_hit_t band = *find(POD_A_NEED_BAND), row = *hit_id(POD_A_TALK_TO, "a2");
    CHECK(tap_hit(&row, 2000).fx == POD_FX_VOICE_BEGIN);
    CHECK(tap_(MID_X, 400, 2200).fx == POD_FX_VOICE_END && U.nav.sending);
    pod_out_t o = tap_hit(&band, 2400);
    CHECK(o.fx == POD_FX_VOICE_ABORT && !strcmp(o.agent, "a2") && U.nav.depth == 1 && !pod_ui_talking(&U));
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
    pod_model_random(NULL);
}

// The machine of the agent Talk records for went offline before the send: as in Pets, the voice is aborted (nothing sent), the
// notice says why, and Talk's frame goes back to the list it came from.
static void needs_offline_at_send_aborts(void) {
    needs_mode_fresh();
    act(POD_A_NEEDS_TALK, 0);
    CHECK(act(POD_A_TALK_TO, 0).fx == POD_FX_VOICE_BEGIN && top()->view == POD_V_TALK && !strcmp(top()->agent, "far"));   // a Recents agent the ring does not hold
    static cable_swarm_members_t mem;
    memset(&mem, 0, sizeof mem);
    const cable_swarm_t sw[1] = {{"s1", "Build", 4, 4}};
    mem.count[0] = 4;
    strcpy(mem.id[0][0], "a1"); strcpy(mem.id[0][1], "a2"); strcpy(mem.id[0][2], "a3"); strcpy(mem.id[0][3], "far");
    mem.meta[0][3] = (cable_swarm_member_meta_t){"Faraway", "codex", "Far Mac", true, false};
    pod_ui_swarms(&U, sw, 1, &mem, "s1", NULL, 0);   // far, a member on an offline machine
    CHECK(pod_model_find(&U.model, "far") && pod_model_find(&U.model, "far")->state == POD_OFFLINE && top()->view == POD_V_TALK);
    render(1000);
    pod_out_t o = tap_(MID_X, 400, 2000);
    CHECK(o.fx == POD_FX_VOICE_ABORT && !strcmp(o.agent, "far") && !pod_ui_talking(&U) && U.nav.depth == 2 && top()->view == POD_V_TALK_LIST);
    CHECK(U.notice_on && !strcmp(U.notice, "That machine is offline"));
    pod_model_random(NULL);
}

// The check covers the glass (D18): a contact under it takes nothing from the page below, neither the swipe up to Talk nor, past the
// page's dead time, a sideways turn. Once it ends, the page is as it was and the same swipe turns it.
static void needs_check_takes_no_touch(void) {
    needs_mode_fresh();
    feed(3, (ht_need_t[]){C1, C2, C3}, 1000);
    CHECK(pod_ui_needs_take(&U, 1000) && !strcmp(page_id(), "c1"));
    render(2000);
    tap_on(POD_A_NEED_REPLY, 2000);
    render(2100);
    CHECK(tap_(360, 360, 2200).fx == POD_FX_VOICE_END);
    CHECK(pod_ui_reply_reached(&U, "a2", 3000) && U.nav.card.sent_check && pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
    render(3000);
    t_(true, MID_X, 650, 3100);   // the bottom zone's swipe up
    CHECK(t_(false, MID_X, 560, 3150).fx == POD_FX_NONE && U.nav.card.sent_check);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c2") && U.nav.depth == 1);
    t_(true, 500, 300, 3700);     // past the page's 700 ms: a sideways swipe
    t_(true, 400, 302, 3720);
    CHECK(t_(false, 300, 305, 3740).fx == POD_FX_NONE && U.nav.card.sent_check && !strcmp(page_id(), "c2"));
    CHECK(pod_ui_clock_tick(&U, 3900) && !U.nav.card.sent_check && pod_ui_card_up(&U) && !strcmp(page_id(), "c2"));
    render(4000);
    t_(true, 500, 300, 4000);
    t_(true, 400, 302, 4020);
    t_(false, 300, 305, 4040);
    CHECK(pod_ui_card_up(&U) && !strcmp(page_id(), "c3"));
    pod_model_random(NULL);
}


// The holiday look (#5141): the glue switches it by the device's local date alone, on every render: the hat (the one crisp run) and
// the room's snow from 1 to 25 December, today's look outside it and while the wall clock is unset.
static int crisp_runs(void) { int n = 0; for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == POD_CELL && S.runs[i].text[2]; return n; }
static bool flakes_run(const ht_run_t *r) { return r->pro_kind < POD_KIND_BASE && r->fg == ht_rgb(0xF6F3EE) && (r->w == 2 || r->w == 4); }
static int flakes(void) {
    int n = 0;
    for (int i = 0; i < S.count; i++) n += flakes_run(&S.runs[i]);
    return n;
}
static void xmas_by_the_wall(void) {
    fresh();
    to_agent(0, 1);   // a2, Codex, resting: its room
    render(2000);
    const uint32_t today = pod_view_next_ms(&U.nav, &U.model, 2000);
    CHECK(crisp_runs() == 0 && flakes() == 0);
    pod_model_wall(&U.model, 1797163200u, 0, true, 2000);   // 13 Dec
    render(2000);
    CHECK(crisp_runs() == 1 && flakes() == POD_SNOW_FLAKES);
    // The snow steps every 3 beats: where no pet step is due before it, the room wakes for the snow's next step, not the next beat,
    // and two renders within one step draw the same flakes.
    unsigned snow_wakes = 0;
    for (uint32_t t = 2000; t < 8000; t += 7) {
        const uint32_t snow = 3 * POD_PH_ANIM_MS - t % (3 * POD_PH_ANIM_MS);
        if (pod_pet_next_beat_ms("codex", POD_SCENE_REST, t, 0) <= snow || snow < POD_PH_ANIM_MS) continue;
        snow_wakes++;
        CHECK(pod_view_next_ms(&U.nav, &U.model, t) == snow);
        render(t);
        static ht_run_t a[POD_SNOW_FLAKES];
        int n = 0;
        for (int i = 0; i < S.count && n < POD_SNOW_FLAKES; i++) if (flakes_run(&S.runs[i])) a[n++] = S.runs[i];
        render(t + snow - 1);
        n = 0;
        for (int i = 0; i < S.count && n < POD_SNOW_FLAKES; i++) if (flakes_run(&S.runs[i])) CHECK(!memcmp(&a[n++], &S.runs[i], sizeof a[0]));
        CHECK(n == POD_SNOW_FLAKES);
    }
    CHECK(snow_wakes > 50);
    act(POD_A_TALK, 0);   // Talk: the same pet, the same snow
    render(2000);
    CHECK(top()->view == POD_V_TALK && crisp_runs() == 1 && flakes() == POD_SNOW_FLAKES);
    pod_nav_init(&U.nav);
    to_agent(0, 1);
    pod_model_wall(&U.model, 1796083199u, 0, true, 2000);   // 30 Nov 23:59:59
    render(2000);
    CHECK(crisp_runs() == 0 && flakes() == 0 && pod_view_next_ms(&U.nav, &U.model, 2000) == today);
    render(3000);   // a second on, it is 1 December
    CHECK(crisp_runs() == 1);
    pod_model_wall(&U.model, 1798243200u, 0, true, 3000);   // 26 Dec
    render(3000);
    CHECK(crisp_runs() == 0 && flakes() == 0);
    // The cards draw the hat but no snow: Home's Working card (a1, Claude, works).
    pod_model_wall(&U.model, 1797163200u, 0, true, 3000);
    pod_nav_init(&U.nav);
    act(POD_A_SCROLL, POD_HOME_WORKING);
    render(3000);
    CHECK(crisp_runs() >= 1 && flakes() == 0);
    pod_model_reset(&U.model);   // no wall: out of season again for the tests after this one
    render(3000);
    CHECK(crisp_runs() == 0);
}

// In season a working pet's thought never lands on its hat: a two-line thought held at the top of the glass whose bubble or dots would
// reach the hat is one row, cut with the ellipsis, so the bubble and its dots stay clear of the hat's ink at every step (#5141 review).
static bool hat_ink(int *x0, int *y0, int *x1, int *y1) {
    static ht_scene_t h;
    static uint16_t px[720 * 720];
    ht_scene_clear(&h, 0);
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == POD_CELL && S.runs[i].text[2]) h.runs[h.count++] = S.runs[i];
    if (h.count != 1) return false;
    ht_raster(&h, (ht_rect_t){0, 0, 720, 720}, px);
    *x0 = *y0 = 720; *x1 = *y1 = -1;
    for (int y = 0; y < 720; y++)
        for (int x = 0; x < 720; x++)
            if (px[y * 720 + x]) { if (x < *x0) *x0 = x; if (y < *y0) *y0 = y; if (x > *x1) *x1 = x; if (y > *y1) *y1 = y; }
    return *x1 >= 0;
}
// The working thought's bubble (x 40, 560 wide): its height, 88 for one row and 132 for two; 0 when none is drawn.
static int thought_h(void) {
    for (int i = 0; i < S.count; i++) if (S.runs[i].x == 40 && S.runs[i].w == 560 && S.runs[i].pro_kind < POD_KIND_BASE) return S.runs[i].pro_height;
    return 0;
}
// A working agent `id` (the tab's `idx`), Claude's builder when `alt`, with a two-row activity: out of season today's two rows; in
// season, where its hat rises over the pet, one row, and the bubble and its dots clear of the hat at every step of the loop.
static void thought_clears_the_hat(const char *id, int idx, bool alt) {
    fresh();
    pod_model_turn(&U.model, id, "started", NULL, 0, 10);
    pod_model_turn(&U.model, id, "activity", "Fixed the cable resync. Tests pass on the host and the device, and the frame is back.", 20, 10);
    ((pod_agent_t *)pod_model_find(&U.model, id))->work_alt = alt;
    to_agent(0, idx);
    render(2000);
    CHECK(thought_h() == 132);   // out of season: two rows, as today
    pod_model_wall(&U.model, 1797163200u, 0, true, 2000);   // 13 Dec
    for (uint32_t t = 2000; t < 6000; t += 100) {
        render(t);
        CHECK(thought_h() == 88);
        int x0, y0, x1, y1;
        CHECK(hat_ink(&x0, &y0, &x1, &y1));
        for (int i = 0; i < S.count; i++) {
            const ht_run_t *r = &S.runs[i];
            if (r->pro_kind == POD_CELL || flakes_run(r) || r->y + r->pro_height <= 96) continue;   // the pet, its hat, the snow, the name
            const bool clear = r->x > x1 || r->x + r->w <= x0 || r->y > y1 || r->y + r->pro_height <= y0;
            if (!clear) fprintf(stderr, "%s t %u run %d (%d,%d %dx%d) over the hat (%d,%d)-(%d,%d)\n", id, t, i, r->x, r->y, r->w, r->pro_height, x0, y0, x1, y1);
            CHECK(clear);
        }
    }
    pod_model_reset(&U.model);
}
static void xmas_thought_clears_the_hat(void) {
    thought_clears_the_hat("a2", 1, false);   // Codex working
    thought_clears_the_hat("a1", 0, true);    // Claude's builder (WORK_ALT, its hat rises 14 px)
}

// The holiday look is Claude's and Codex's: a Muse room and Muse's Talk in December are today's runs and wake, with no snow.
static void xmas_not_muse(void) {
    static ht_scene_t today[40];
    static uint32_t wake[40];
    for (int x = 0; x < 2; x++) {
        memset(&U, 0, sizeof U);
        pod_ui_init(&U);
        pod_model_reset(&U.model);
        pod_model_agent(&U.model, "m1", "Muse", "muse", "mac");
        pod_model_agents_end(&U.model);
        static const char *ids[] = {"m1"};
        const char *const *tabs[1] = {ids};
        uint8_t cnt[1] = {1};
        cable_swarm_t it[1] = {{"s1", "Build", 1, 1}};
        pod_model_swarms(&U.model, it, tabs, cnt, 1, "s1", NULL, 0);
        U.model.linked = true;
        to_agent(0, 0);
        pod_model_wall(&U.model, x ? 1797163200u : 1798761600u, 0, true, 2000);   // 13 Dec 2026, or 1 Jan 2027
        for (int k = 0; k < 40; k++) {
            const uint32_t t = 2000 + (uint32_t)k * 97;
            if (k == 20) act(POD_A_TALK, 0);   // Muse's Talk
            render(t);
            if (!x) { today[k] = S; wake[k] = pod_view_next_ms(&U.nav, &U.model, t); continue; }
            if (S.count != today[k].count) fprintf(stderr, "muse k %d: %d runs, today %d\n", k, S.count, today[k].count);
            CHECK(S.count == today[k].count && !memcmp(S.runs, today[k].runs, sizeof S.runs[0] * (size_t)S.count));
            CHECK(pod_view_next_ms(&U.nav, &U.model, t) == wake[k] && flakes() == 0);
        }
    }
    pod_model_reset(&U.model);
}

int main(void) {
    xmas_by_the_wall();
    xmas_not_muse();
    xmas_thought_clears_the_hat();
    notify_while_looking();
    overview_pages();
    bottom_up_goes_back();
    swipe_up_home();
    down_from_top_notices();
    down_mid_is_nothing();
    recap_and_agent_host_scroll();
    recap_has_no_tap_and_reads();
    recap_drag_scrolls_the_bubble();
    recap_drag_starts_again();
    recap_drag_under_changes();
    recap_hidden_new_text();
    recap_short_drag_is_the_hosts();
    room_agent_gone_lands_home();
    no_toast_on_home_pets();
    toast_shows_and_expires();
    toast_tap_opens_notices();
    toast_swipe_up_dismisses();
    toast_not_here();
    home_notices_pages();
    home_notices_come_and_go();
    home_swipe_up_lands_on_room_tab();
    home_pages_one_swipe_each();
    selected_tab_follows();
    start_enters_first_tab();
    start_then_focus();
    start_after_relink();
    start_never_yanks();
    start_waits_for_agents();
    link_down_lands_home();
    hint_alone_moves_nothing();
    room_sideways_wraps();
    home_pages();
    bottom_start_sideways_is_a_pane_swipe();
    bar_down_opens_inbox();
    toast_and_edges();
    tap_agent();
    drag_is_not_a_tap();
    drift_cancels();
    bar_swipe();
    bar_swipe_unlinked();
    no_talk_views();
    offline();
    tap_talks_on_its_lift();
    cancel_keeps_recording();
    hands_free_taps_anywhere();
    send_before_talk_drawn();
    offline_tap_aborts();
    no_voice_tap_says_where();
    no_voice_before_offline();
    all_caps_still_talk();
    working_bars_wake();
    first_screen_wake();
    animation_rates();
    overview_down_opens_inbox();
    inbox_swipe_goes_back();
    home_page();
    recent_swipe_steps_tabs();
    overview_scroll_follows_tab_removal();
    talk_not_in_bar();
    header_tap_opens_its_app();
    talk_ignores_bar_swipe();
    toast_cap_only_when_drawn();
    wake_rates();
    agent_screen_wakes();
    asking_agents_do_not_talk();
    talk_stays_with_its_target();
    refused_talk_stays_on_the_agent();
    working_card_swipes();
    working_card_shrinks();
    working_card_tap_and_back();
    harness_card_and_pill_flip_levels();
    stale_harness_card_moves_nothing();
    pick_waits_for_the_ring();
    ring_and_its_focus();
    pick_of_shown_app_opens_at_once();
    landing_ends();
    pick_of_harness_waits_for_nothing();
    picked_app_gone_before_the_tap();
    a_kept_list_keeps_the_room();
    a_torn_pick_opens_when_the_whole_list_lands();
    link_drop_ends_the_wait_and_the_ring();
    roster_rows_carry_host_and_caps();
    full_roster_keeps_what_the_list_names();
    full_roster_room_keeps_the_list_order();
    full_roster_names_only_the_list_in_progress();
    apps_switch_off_turns_home_to_tabs();
    take_and_guards();
    front_app_moves_the_room();
    front_app_follows_after_touch();
    front_app_guards();
    ring_returns_true();
    card_over_stack();
    aside_resets_scroll();
    row_gone_closes();
    row_replaced_cancels_contact();
    needs_off();
    ignore_follows_welcome();
    text_asks();
    link_down_forgets_rows();
    no_toast_over_card();
    wake_edges();
    drag_scrolls();
    drag_clamps();
    drag_from_button_presses_nothing();
    swipe_turns();
    bottom_edge_aside();
    x_aside_older_daemon();
    x_ignore_next();
    x_ignore_notices_row();
    x_ignore_last();
    x_ignore_double_tap();
    x_ignore_frame_in_flight();
    aside_with_ignore();
    pull_down_nothing();
    tap_letter_opens();
    card_band_tap_opens_no_room();
    tap_pane_row();
    dead_time();
    notices_row_opens_page();
    reply_tap();
    clarify_tap();
    dim_presses_nothing();
    link_down_drops_the_contact();
    link_down_closes_the_card();
    relink_resent_rows_wait();
    frame_mid_drag();
    reached_follows();
    unheard_again();
    cancel_back();
    row_gone_under_reply();
    reply_scene_names_who();
    clarify_sending();
    clarify_ok_face();
    clarify_failed_line();
    clarify_timeout();
    link_down_ends_the_clarify();
    link_down_ends_the_reply();
    talk_over_ends_reply();
    reply_scene_wakes();
    news_under_card();
    tap_pane_row_own_agent();
    clarify_focus_moves_nothing();
    clarify_after_drop_moves_nothing();
    contact_across_page_return();
    clarify_button_or_gone_moves_nothing();
    clarify_room_moved_moves_nothing();
    link_down_ends_toast_and_notice();
    flip_keeps_the_contact();
    carried_contact_on_home();
    carried_contact_on_notices();
    card_under_finger();
    card_contact_over_a_moving_stack();
    carried_contact_on_a_swapped_room();
    band_tap_opens_card();
    band_swipe_down_opens_card();
    band_other_moves_do_nothing();
    top_edge_outside_band_opens_notices();
    band_on_overview();
    band_under_hands_free_sends();
    band_under_toast();
    band_rows_change_under_finger();
    band_contact_on_a_replaced_screen();
    band_everyday();
    band_moves_the_header();
    band_on_recap();
    band_on_long_recap();
    band_recap_bubble_talks();
    needs_wakes_for_what_it_draws();
    needs_clock_scenes_every_frame();
    needs_still_screens_wait_for_a_feed();
    needs_lists_scroll();
    needs_list_follows_the_finger();
    needs_list_lands_on_cancel();
    needs_list_drag_stays_with_its_list();
    pets_list_steps_rows();
    needs_edge_zones();
    needs_unlinked_stays_calm();
    needs_root_shows_pages();
    needs_host_moves_nothing();
    needs_sent_check();
    needs_check_takes_no_touch();
    needs_listening_first_tap_sends();
    needs_back_button_on_talk_frames();
    needs_swipe_right_leaves_the_rest();
    needs_swipe_right_is_back();
    needs_no_toast_over_talk_room();
    mode_switch_ends_the_toast();
    needs_band_tap_aborts_the_voice_it_leaves();
    needs_offline_at_send_aborts();
    printf("test_ph_glue: %d checks ok\n", checks);
    return 0;
}
