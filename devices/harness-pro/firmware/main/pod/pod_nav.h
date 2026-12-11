// Pod's navigation: a stack of at most 4 frames in Pets (TABS, TAB, agent view); the Inbox mode's deepest list takes a fifth for
// Talk's frame (POD_NAV_DEPTH). Pure C11: no drawing, no I/O, no clock
// (times are passed in). Frames name agents by id, never by pointer, so a model change cannot leave one dangling.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#include "pod/pod_model.h"

// The Needs mode's views follow, so no Pets value moves: CALM (nothing waits: pod_nav_t.calm), Talk's list of apps and
// recents, Tabs' list, and one tab's or app's agents.
typedef enum { POD_V_TABS, POD_V_TAB, POD_V_AGENT, POD_V_RECAP, POD_V_TALK, POD_V_INBOX,
               POD_V_CALM, POD_V_TALK_LIST, POD_V_TABS_LIST, POD_V_AGENTS_LIST } pod_view_t;
// POD_TAB_RECENT: the Recent list, the agents with the most recent tasks, from every tab. POD_TAB_APP: an app's ring, the agents
// of the app shown (pod_app_agents), tab_id the app id.
enum { POD_TAB_RECENT = -1, POD_TAB_APP = -3 };

typedef struct {
    pod_view_t view;
    int8_t tab;            // TAB frame: the tab index, POD_TAB_RECENT or POD_TAB_APP. Agent frames: the tab they came from.
                           // Only a cache: tab_id names the tab, and pod_nav_sync re-resolves the index after
                           // every model change (a tab inserted before this one moves it).
    char tab_id[SWARM_ID_MAX];   // the tab's swarm id, or the app id of an app's ring; empty for the Recent list
    char agent[ID_MAX];
    int16_t scroll;        // the first row shown (the Tabs grid's rows of covers, a tab's agents, a recap's px)
    int8_t at;             // agent frames: the agent's index in the frame's list as last seen, so an app's room whose
                           // agent leaves (Orca swaps a chat's id) moves to the agent now at that place (pod_nav_sync)
    uint32_t recap_key;    // RECAP frames: a hash of the text ph_recap.c last drew in it; another text starts it again at row 1
} pod_frame_t;

// The Needs you card screen: drawn over the stack, which stays as it was under it. Its owner (the Pro's glue, the Max's
// feed) holds it and pod_card.c runs it; the nav only keeps it.
typedef struct {
    bool up;                                   // the card screen is on the glass, over the stack
    bool replying, reply_sending;              // its Reply records, then sends
    uint32_t reply_ms;                         // the recording's (then the send's) start, for the scene
    char reply_row[16], reply_agent[ID_MAX], reply_name[40], reply_engine[12];   // kept: the row may go meanwhile
    char clarify_request[24], clarify_agent[ID_MAX];
    uint32_t clarify_ms;
    bool clarify_shut;                         // the list took the Clarify's row while its page was up
    bool sent_check;                           // the Inbox mode's Reply reached its agent: the sent check over the glass (D18)
    uint32_t sent_ms;                          // since then, for PH_NEEDS_SENT_MS
    char text_ask[2][16];                      // the whole texts to ask of the daemon (pod_card_take_text_asks)
    uint8_t text_asks;
    bool ignore_on;                            // the daemon takes needs.ignore: the owner sets it at each welcome; a
                                               // zeroed card (the Max's) has it false
} pod_card_t;

enum { POD_NAV_DEPTH = 5 };   // Pets' screens push at most 4; the Inbox mode's Talk frame over its deepest list is the fifth

typedef struct {
    pod_frame_t stack[POD_NAV_DEPTH];
    uint8_t depth;
    uint32_t talk_started_ms, send_started_ms;
    char sent_agent[ID_MAX];
    uint8_t work_page;     // Home's Working card: the page of three pets shown (0-based; reset when the card is not shown)
    pod_view_t talk_prev;  // AGENT, RECAP or an Inbox Talk list: the screen TALK was opened from (talk_over goes back to it)
    bool sending;          // TALK after the stop tap (or the Inbox mode's cap): the voice screen shows SEND until the agent's real turn begins (or POD_SENT_WAIT_MS)
    bool sent_seen;        // the model has marked sent_agent's optimistic Working (pod_model_sent) since the stop tap
    char seen_agent[ID_MAX];   // the open agent as pod_nav_flip_recaps last saw it (empty: none), and whether it was
    bool seen_active;          // WORKING or ASKING then: the Recap -> Agent flip fires on that edge, not on the level
    bool home_tabs;            // Home's level 2, Harness's tabs (false, the zeroed nav, is level 1: pod_home_apps). Set by the Harness
                               // card, a swipe across the tabs, Home from a tab's room and a pick of Harness's row; cleared by the
                               // pill's Apps cell and Home on an app's card; kept when the pill goes
    char home_app[CABLE_APP_ID_MAX];   // the app card Home is on, by id ("" none): an apps frame that reorders the list never moves the person
    int16_t drag_px;       // the Inbox mode's top list held this far (px, + up) off the row it rests on (its frame's scroll) by a
                           // dragging finger (the Pro's glue), 0 at rest: ph_needs_talk.c draws it there
    pod_card_t card;
    pod_calm_t calm;       // the Needs mode's calm screen, drawn once as it comes up (pod_model_calm_pick)
} pod_nav_t;

typedef enum {
    POD_A_NONE, POD_A_BACK,
    POD_A_BANNER,       // hit only: the notice toast (the glue handles its tap and its swipe up; the nav ignores it)
    POD_A_OPEN_TAB,     // arg: tab index, or POD_TAB_RECENT. Only from the TABS frame.
    POD_A_OPEN_AGENT,   // arg: index into the list pod_nav_list returns for the current TAB frame.
    POD_A_PREV, POD_A_NEXT, POD_A_TALK,
    POD_A_RECAP,        // Agent <-> Recap for a working or asking agent. No button draws it (a finished agent opens on its
                        // Recap); it stays for the clock-driven flip's tests and the render tool.
    POD_A_PANES,        // from an agent screen: back to the tab's list (from TALK it aborts first)
    POD_A_TABS,         // from an agent screen: straight back to the Tabs root (from TALK it aborts first)
    POD_A_INBOX,        // the bell: push the Inbox (from anywhere but TALK and the Inbox itself)
    POD_A_OPEN_NOTIF,   // arg: index into model->unread, from the Inbox: open that agent (an Agent/Recap frame over the Inbox) and mark it read. An idle agent opens on its Recap (which reads it)
    POD_A_FOLLOW,       // arg: index into model->agents: open that agent from anywhere (Inbox rows with no unread entry); the glue resolves the id
    POD_A_SCROLL,       // arg: signed delta added to the top frame's scroll (clamped to >= 0): rows, whatever the screen draws as one.
    POD_A_ENTER_TAB,    // arg: tab index, only from the TABS frame: push the TAB frame and the tab's first agent (AGENT_OPEN). An empty or unknown tab: nothing.
    // On Home only (depth 1, while the pill condition holds). Device-local: no effect. TABS (the Harness card, or the pill's Tabs
    // cell) goes from level 1 to level 2, on the window's selected tab (else the first); APPS (the pill's Apps cell) from level 2 to
    // level 1, on the Harness card. A tap from the other level does nothing.
    POD_A_HOME_TABS, POD_A_HOME_APPS,
    POD_A_PICK_APP,     // arg: index into model->apps (the hit's id: the app id), on Home only: APP_PICK for a row with agents. When the
                        // ring is already here (pod_nav_open_app) its room opens at once, else the stack stays; Harness never opens one,
                        // it sets level 2 (its tabs show when the window opens)
    // The card screen's hits: the glue handles them, pod_nav_act ignores them.
    POD_A_NEED,         // a Notices row: arg its index, the hit's id the row id
    POD_A_NEED_ASIDE,   // the Max's card's ✕: sets the page aside
    POD_A_NEED_IGNORE,  // the Pro's card's ✕: clears the page's row where the daemon takes needs.ignore (#5179)
    POD_A_NEED_REPLY, POD_A_NEED_CLARIFY,
    POD_A_NEED_OPEN,    // the letter or the name
    POD_A_RECAP_TEXT,   // hit only: the Recap bubble when its text has more than 8 rows; arg the scroll end in px. The glue
                        // scrolls the frame with it, pod_nav_act ignores it.
    POD_A_NEED_BAND,    // hit only: the `Needs you · N` band; arg N, id the first waiting row. The glue opens the card at
                        // that row, pod_nav_act ignores it.
    // The Needs mode's: Talk, back to its home, Tabs' list, one tab's agents (arg the tab), one app's agents (arg its
    // index into model->apps) and a pick to talk to (arg its row).
    POD_A_NEEDS_TALK, POD_A_NEEDS_HOME, POD_A_TABS_LIST, POD_A_TAB_AGENTS, POD_A_TALK_APP, POD_A_TALK_TO
} pod_action_t;

typedef enum { POD_FX_NONE, POD_FX_VOICE_BEGIN, POD_FX_VOICE_END, POD_FX_VOICE_ABORT, POD_FX_AGENT_OPEN,
               POD_FX_APP_PICK,  // app.pick: agent holds the app id
               POD_FX_CLARIFY,   // clarify: agent and row name the card
               POD_FX_NEEDS_IGNORE   // needs.ignore: row names the row; agent is empty, the send names none
} pod_effect_t;
// row: AGENT_OPEN's row id, VOICE_BEGIN's replyId, CLARIFY's and NEEDS_IGNORE's row; empty for every other effect.
// swipe: the AGENT_OPEN a sideways swipe emits, so the cable can tell it from a tap; false for every other effect.
typedef struct { pod_effect_t fx; char agent[ID_MAX]; char row[16]; bool swipe; } pod_out_t;

void pod_nav_init(pod_nav_t *);
// The Needs mode's first screen (the Inbox mode; pod_nav_init is Pets'): the stack is [CALM], its scene drawn by pod_model_calm_pick,
// and the card is cleared. The model's mode says which mode the nav is in (pod_model_mode, set with it). In the Needs mode
// pod_nav_act takes only the Needs actions, BACK and SCROLL, and on Talk's frame Pets' TALK and RECAP:
// NEEDS_TALK pops to the root and pushes TALK_LIST; NEEDS_HOME pops to the root and draws the scene again, as BACK from
// TALK_LIST does (BACK pops one list); TABS_LIST (from TALK_LIST) and TAB_AGENTS (from TABS_LIST, arg the tab) push their lists;
// TALK_APP (arg the row of model->apps) pushes the app's AGENTS_LIST and emits APP_PICK; TALK_TO (arg a row of Recents or of
// the agents list) pushes Pets' TALK frame for that agent (talk_prev the list) and emits VOICE_BEGIN. That frame then runs Pets' flow:
// TALK sends (VOICE_END), the real turn shows AGENT and done RECAP (pod_nav_flip_recaps), TALK there talks again, RECAP and SCROLL
// as in Pets; nothing under it moves. BACK pops it to its list and NEEDS_HOME to the root, with VOICE_ABORT from TALK. Its agent is
// kept by id (a Recents agent may be outside the ring): pod_nav_sync never pops TALK, and an AGENT or RECAP frame whose agent the
// model does not hold goes back to the list; a send to such an agent, with no turn to wait for, stays sending until the voice's
// result or error ends it (pod_nav_talk_over) or POD_SENT_WAIT_MS passes; one that leaves after its result marked it goes back at
// once. Under the Reply's sent check (card.sent_check) BACK and
// NEEDS_HOME end it at the root and nothing else moves (D18). pod_nav_sync pops an agents list whose tab or app went to TALK_LIST, Talk's frame kept over it;
// pod_nav_follow and pod_nav_open_app do nothing.
void pod_nav_init_needs(pod_nav_t *, pod_model_t *);
// One effect per call. PREV/NEXT also emit AGENT_OPEN for the neighbour, marked swipe (except from TALK, which emits
// the ABORT).
pod_out_t pod_nav_act(pod_nav_t *, pod_model_t *, pod_action_t, int arg, uint32_t now_ms);
// Call after a model change: pops frames whose agent or tab is gone. An app's room whose agent left moves instead to
// the agent at its place (clamped to the room's last), with no AGENT_OPEN, as the round dial does; only an empty room
// goes Home. Returns VOICE_ABORT (with the agent) when it pops or moves a TALK frame, else NONE. (Deviation from the
// plan's void return.)
pod_out_t pod_nav_sync(pod_nav_t *, pod_model_t *);
// Just the Agent <-> Recap flips of pod_nav_sync (the clock moving can cause the first without a feed): no effects, the stack
// depth untouched but in the Inbox mode, where an AGENT or RECAP frame whose agent the model does not hold pops to its list.
// Recap -> Agent when the open agent starts working or asking.
void pod_nav_flip_recaps(pod_nav_t *, pod_model_t *);
// The recording ended without the person (a refused start, the link, Pets' 600 s cap) or its send's voice ended (an error; the Inbox
// mode's result for an agent the model does not hold): TALK goes back to the screen it came from, with the stack as it was (the Inbox
// mode's Talk frame: the list under it). Nothing happens when the top is not TALK.
void pod_nav_talk_over(pod_nav_t *);
// The send never started (the recorder was still starting): forget it and leave TALK for the screen it came from.
void pod_nav_unsend(pod_nav_t *);
// The list the top frame's agents come from (a TAB frame or an agent view): the tab in pane order, skipping
// unknown slots, or the Recent list. An agent open from the Recent list stays in it (at the end if it has fallen
// off the newest 8), so watching an agent finish never throws the user out of it. An agent open in a tab that
// names it by the swarms frame's member id but has not placed it by roster index stays in it too (at the end), and
// so does a Harness agent no tab names while the frame left some tab's ids out. Returns the count; 0 on the TABS frame.
int pod_nav_list(const pod_nav_t *, const pod_model_t *, const pod_agent_t *out[], int max);
// Opening an agent (a tap on a row, PREV/NEXT, follow) marks its unread entry read here: pod_model_unread_read.
// The host's surface moved to this agent (cable `focus`): replace the stack with TABS -> TAB -> AGENT or RECAP (the usual
// opens-on-recap rule). The tab is the window's selected one when it names the agent (by roster index or by the swarms
// frame's member id), else the first that does, else the app's ring when it is one of the app shown's agents, else the
// selected tab for a Harness agent no tab names while the frame left some tab's ids out, else Recent (the one choice
// OPEN_NOTIF and FOLLOW make too);
// the TAB frame's scroll shows the agent's row. Not a task: Recent does not change. Emits no AGENT_OPEN: the
// host already is there. Does nothing for an unknown agent, while TALK is on top, or when the agent is already open.
// Returns true when the stack changed.
// The label of the top frame's Back, from the frame below it: "Recent" (came from the Recent list), the tab's name
// (a tab list), "Tabs" (the root), "Inbox", else "Back". The pointer is into the model (or a literal): valid until the next model change.
const char *pod_nav_origin(const pod_nav_t *, const pod_model_t *);
bool pod_nav_follow(pod_nav_t *, pod_model_t *, const char *agent_id, uint32_t now_ms);
bool pod_nav_follow_tab(pod_nav_t *, pod_model_t *);   // The app window's selected tab changed: Home's card or the room follows (device-local)
// The app's ring is here: Home on the app's card (level 1 while the pill condition holds), then TAB (POD_TAB_APP, the app id) and the
// room of the app's first agent (on its recap by the usual rule). No effect: the pick already brought the app forward. False,
// the stack untouched, when the app is not the app shown, has no agents, or TALK is on top.
bool pod_nav_open_app(pod_nav_t *, pod_model_t *, const char *app_id);
