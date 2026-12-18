#pragma once
// The seam between pro_app.c and Pod (pod/). Everything Pod needs that is not drawing or navigation lives
// here, with no ESP-IDF dependency, so test/test_pro_app.py can compile it on the host: the model and
// navigation state, the swarm inputs the model is rebuilt from, the touch gesture, and the clock.
//
// LOCKING: none here. pro_app.c owns one pod_ui_t and touches it only with pro_app_lock() held: the cable
// callbacks (cable_link task), the touch task (pro_app_touch) and the render task (tick, render, wake).
#include <stdbool.h>
#include <stdint.h>

#include "cable/cable_types.h"
#include "scroll.h"
#include "pod/pod_pet.h"
#include "pod/pod_view.h"

enum { POD_MEMBERS_MAX = 24 };   // == POD_PANES_MAX == SWARM_MEMBERS_MAX
enum { POD_TAP_SLOP = 24 };   // px: farther than this from the DOWN and the contact is a drag, not a tap
// Gestures: the top band's height (a swipe down from it opens Notices) and the travel of that
// swipe; the travel of a swipe up (Home).
enum { POD_BAR_H = 72, POD_BAR_SWIPE = 80, POD_EDGE_SWIPE = 80, POD_BOTTOM_Y = 620 };   // POD_BOTTOM_Y: a swipe up that starts at or below it goes Home from a room or a recap

// host and caps_off are the agent row's: the app it lives in (NULL: "") and the POD_CAP_* letters that app withholds (0: none),
// so a zero-filled row is an agent of no app that can do all four, as the cable's row reads.
typedef struct { const char *id, *name, *engine, *machine, *host; uint8_t caps_off; } pod_roster_row_t;

typedef struct {
    pod_model_t model;
    pod_nav_t nav;
    pod_out_frame_t frame;       // the hits of the last rendered scene
    // The swarm frame the model was last built from. Tab membership holds roster indices, so a roster change
    // rebuilds it from these.
    cable_swarm_t sw_items[SWARMS_MAX];
    uint8_t sw_member_count[SWARMS_MAX];
    char sw_member_id[SWARMS_MAX][POD_MEMBERS_MAX][ID_MAX];
    const char *sw_ptr[SWARMS_MAX][POD_MEMBERS_MAX];   // views onto sw_member_id for pod_model_swarms
    const char *const *sw_list[SWARMS_MAX];
    pod_member_meta_t sw_meta[SWARMS_MAX][POD_MEMBERS_MAX];   // the daemon's member metadata of the same frame (see pod_model_swarms_meta)
    char sw_selected[ID_MAX];
    char sw_prev_sel[ID_MAX];    // the window's selected tab of the previous swarms frame of this link (pod_ui_swarms)
    bool sw_prev_valid;          // sw_prev_sel is set: the first frame after link-up only records it
    uint32_t followed_ms;        // when a host focus last landed (a selected-tab change right after it does not undo it)
    bool followed;
    cable_tile_t sw_tiles[SWARM_TILES_MAX];
    int sw_n, sw_tile_n;
    uint32_t seen_revision;
    uint32_t clock_stamp;
    bool started;                // the start (pod_ui_start) is over for this link: it ran, was disarmed, the person touched or pressed, or a host focus landed
    bool fresh_swarms;           // swarms have arrived since this link came up (the start never acts on the previous link's retained roster)
    bool room_lost;              // the last drop closed a room for Home: the next link does not start
    bool rows_moved;             // this contact scrolled at least one row (the Inbox's swipe up goes back only when it did not)
    bool dirty;                  // a change the model's revision does not show (the notice)
    // The one-line notice under the status bar (a refused start, say).
    char notice[80];
    uint32_t notice_until;
    bool notice_on;
    bool notice_bad;             // the red pill (a failure), not the dark one
    bool notice_toast;           // the notice is the daemon's toast: a card or Talk that comes up ends it
    // The daemon's toast (pod_ui_toast) waiting behind a Needs you card or Talk: its words ("" none) and when it came.
    char toast_wait[80];
    uint32_t toast_wait_ms;
    // The notice toast (ph_toast, POD_TOAST_MS) (see pod_ui_notify): which entry (by agent), until when, and a contact that began on it.
    char ban_agent[ID_MAX];
    uint32_t ban_until;
    bool ban_on, ban_touch;
    bool band_touch;             // a contact that began on the Needs you band (POD_A_NEED_BAND): a tap or a swipe down opens its card
    // player.library sweep: see pod_ui_sweep_*.
    struct {
        bool active, restart, ever;
        int last_next;           // the offset after the last page taken: a page that does not advance ends it
        uint32_t started_ms;
    } sweep;
    // touch
    bool down, cancelled, dragging, hit_valid;
    int start_x, start_y, anchor_y;
    bool sw_ok, sw_on;           // a horizontal pane swipe may come from this contact / is under way (see swipes in pod_glue.c)
    int sw_vx, sw_last_x;        // finger velocity along x, px per second
    uint32_t sw_last_ms;
    int scroll_px;               // finger travel not yet turned into a row (see scroll_rows)
    int card_from;               // the card page's scroll where a drag on its letter began: the letter follows 1:1 from it
    // A drag on a long recap's bubble (POD_A_RECAP_TEXT): the place drawn where it began (the frame's scroll within 0 .. the hit's end), and
    // the frame's scroll the glue last saw or set (any other value there means something else moved it, and the rest of the contact moves
    // nothing; a new text is told by the hit's id).
    int recap_from, recap_at;
    pod_hit_t hit;
    // Recap drag -> the agent's pane in the desktop app, as the round dial scrolls it (ht_scroll: DOWN, MOVEs, UP with the
    // fling). Begun when the vertical drag is recognised (a tap sends nothing), at the DOWN's point and time; the host
    // applies it to the agent that is open (Pod already sent agent.open for it). The sink is set by pro_app.c before every contact.
    ht_scroll_t scroll;
    ht_scroll_emit_t scroll_emit;
    void *scroll_ctx;
    bool scroll_reversed, scroll_begun;
    uint32_t down_ms;
    // The screen the contact began on (see same_screen in pod_glue.c): another one under the finger, and the rest of the contact is for nobody.
    uint8_t down_depth;
    bool down_card;
    pod_view_t down_view;
    char down_agent[ID_MAX], down_tab[SWARM_ID_MAX];
    // Tap to talk: armed at a DOWN that may talk, fired by its lift if the finger stayed within POD_TAP_SLOP (pod_ui_touch, on the touch task).
    bool talk_armed, bar, edge;   // bar: the contact began in the top edge (y < POD_BAR_H) of a non-Talk screen: a swipe down opens the Inbox; edge: the contact began in the bottom zone (y >= POD_BOTTOM_Y) of a room or a recap: a swipe up goes Home, and it scrolls nothing
    bool talk_head;    // the armed tap began on the header (head_target): its lift opens the agent's app, never talks
    bool hands_free;   // a tap started a recording; the next new tap sends it (cleared by END, ABORT, talk_over)
    uint8_t talk_depth;
    pod_view_t talk_view;            // the screen (nav depth and view) and agent the tap was armed on: it fires only there
    char talk_agent[ID_MAX];
    // Following the host (see pod_ui_focus): the last contact, and a focus whose agent the model does not know yet.
    bool touched;
    uint32_t last_touch_ms;
    // The rest screen (#5465, #5553): until a change (pro_app's noticed()), a touch, the dark or a card in its place.
    bool rest;
    char pending_focus[ID_MAX];
    uint32_t pending_focus_ms;
    // A pick (POD_A_PICK_APP), or an app the Mac brought to the front over another app's room (pod_ui_apps), whose ring is
    // not here yet: that app ("" none) and when. Its room opens on the feed that brings the ring (synced), within
    // POD_LANDING_MS; a new contact, the side button, a link drop, an apps frame showing another app and a host focus that
    // lands end the wait. `landed`: that app once its room opened (a pick's at once or on its ring); within POD_LANDING_MS
    // of landing_ms a focus on one of its agents is the Mac answering, not an echo of the pick's tap, nor held back by a
    // touch before the frame. One that comes before the ring waits for it in pending_focus, so it opens in the ring, not in
    // Recent.
    char landing[CABLE_APP_ID_MAX], landed[CABLE_APP_ID_MAX];
    uint32_t landing_ms;
    // The software update (see pod_ui_ota): while on, the stack stays as it was and ph_view_ota is what is drawn.
    bool ota, ota_restarting;
    int ota_pct;
    char ota_from[24], ota_to[24];
    // The two asks (#5643, see pod_ui_asks_on): the welcome lists `ask`. ask_pet: this contact began on the pet's hit, so
    // its hold may open them. ask_open: they are open over the screen they opened on (ask_depth, ask_view, ask_agent).
    // ask_press: this contact began on one of them, ask_kind (0 Status, 1 Needs me), pressed while the finger is on it
    // (ask_on_it). ask_out: the agent ("" none) and the ask (ask_out_kind) that went out at ask_out_ms, until its answer
    // or POD_ASK_ANSWER_MS. The counts, since boot: the asks the cable took, by kind (pod_ui_ask_went); those that failed
    // (ok false, a send the link refused, no answer, the link going down); and the times they closed with none sent.
    // voice_out: a voice is open, recording or waiting for its result (pod_ui_voice_out).
    bool asks_on, ask_pet, ask_open, ask_press, ask_on_it, voice_out;
    // The app's voice gate (pro_app's block_reason): why a voice to this agent would be refused, NULL if it would not.
    // The hold is offered only where it passes, so it follows every refusal of a tap's. NULL: no gate past the glue's.
    const char *(*voice_refusal)(const char *agent_id);
    uint8_t ask_kind, ask_out_kind, ask_depth;
    pod_view_t ask_view;
    char ask_agent[ID_MAX], ask_out[ID_MAX];
    uint32_t ask_out_ms, asks_status, asks_needs, asks_failed, asks_closed;
} pod_ui_t;

// The root is Home; the start (pod_ui_start) waits for the next link-up.
void pod_ui_init(pod_ui_t *);

// Draw into `scene` (already cleared) and keep its hits for touch.
void pod_ui_render(pod_ui_t *, ht_scene_t *scene, uint32_t now_ms);

// ---- feeds. Each runs pod_nav_sync and returns its effect (usually none) for the caller to perform. ------
// Down: any room (an agent, Talk, Notices) closes for Home, which shows the first screen until the link is back, a
// contact on the glass ends, and so do the toast and the notice pill. Needs you forgets its rows and whole texts and its
// card closes, a Reply or a Clarify with it, as the round dial's session_down does. An ask out is forgotten and counted
// as failed.
pod_out_t pod_ui_link(pod_ui_t *, bool up);
// The first screen's line (pro_app_link_hint): no nav sync, as nothing but that line changes.
void pod_ui_link_hint(pod_ui_t *, pod_link_hint_t hint);
pod_out_t pod_ui_roster(pod_ui_t *, const pod_roster_row_t *rows, int n);
// `members` may be NULL (no agentIds); its i-th entry belongs to items[i].
pod_out_t pod_ui_swarms(pod_ui_t *, const cable_swarm_t *items, int n, const cable_swarm_members_t *members,
                        const char *selected, const cable_tile_t *tiles, int tile_count);
pod_out_t pod_ui_turn(pod_ui_t *, const char *id, const char *kind, const char *text, int elapsed_s, uint32_t now_ms);
// turn.stats for an agent (-1 leaves a field unknown); unknown agents are ignored.
pod_out_t pod_ui_turn_stats(pod_ui_t *, const char *id, int32_t passed, int32_t failed, int32_t commits, int32_t tokens_in, int32_t tokens_out);
pod_out_t pod_ui_question(pod_ui_t *, const char *id, const char *text);
// The daemon took a recording for this agent (voice.result): Working now, before its turn starts (pod_model_sent).
pod_out_t pod_ui_sent(pod_ui_t *, const char *id, uint32_t now_ms);
pod_out_t pod_ui_question_close(pod_ui_t *, const char *id);
pod_out_t pod_ui_recap(pod_ui_t *, const char *id, const char *recap, bool restore);
// The `apps` frame and the welcome's apps.switch. A pick waits POD_LANDING_MS for its app's ring; one the daemon ignores
// leaves Home on the card, and an apps frame that shows another app (or none) ends the wait. In another app's room, a
// frame that shows a new app (not Harness) waits for its ring the same way, as the round dial follows the front app, also
// within POD_FOLLOW_QUIET_MS of a touch (the round has no quiet there); not with a finger down, Talk, the update or a
// card up.
#define POD_LANDING_MS 5000
pod_out_t pod_ui_apps(pod_ui_t *, const pod_app_t *rows, int n, const char *shown, uint32_t now_ms);
pod_out_t pod_ui_apps_switch(pod_ui_t *, bool on);

// The host's focus moved to an agent (cable `focus`): show it (pod_nav_follow). Not while TALK is on top, nor within
// POD_FOLLOW_QUIET_MS of the user's own touch (they are driving; that focus is dropped). An agent the model does not
// know yet is kept for POD_FOLLOW_PENDING_MS and applied when it arrives. Never returns an effect (no AGENT_OPEN back).
#define POD_FOLLOW_QUIET_MS 4000
#define POD_FOLLOW_ECHO_MS 800   // on the Tabs screen: the daemon's echo of the device's own move settles within 750 ms
#define POD_FOLLOW_PENDING_MS 5000
pod_out_t pod_ui_focus(pod_ui_t *, const char *agent_id, uint32_t now_ms);

// The start, armed by a real link down -> up (pod_ui_link) unless that down closed a room: once swarms of this link have arrived, if the stack is at the
// root (TABS) and tab 0 has agents, enter tab 0 on its first agent (POD_A_ENTER_TAB). It is device-local: no AGENT_OPEN
// goes to the host (that message only moves the desktop's focused pane). Any other outcome ends the start for this link:
// tab 0 empty, the person already elsewhere, a touch or the side button (pod_ui_navigated), or a host focus that landed.
// True when it entered. Call after every model change. An update and a contact in progress: false.
bool pod_ui_start(pod_ui_t *, uint32_t now_ms);
// The person navigated (the side button): the start never runs over them, a pick's wait ends, and the press counts as a
// touch (a host focus and the next page wait out their quiet after it). Touches do this themselves.
void pod_ui_navigated(pod_ui_t *, uint32_t now_ms);

// The roster's second source, player.library. A sweep walks the pages: begin, one pod_ui_library_page per page
// received (it feeds the rows and says where to go next), end. A sweep is due on link up, when the swarms change, and
// every POD_SWEEP_MS while linked; one that has run longer than POD_SWEEP_MS is stalled and starts over.
// pro_app.c owns the request (pinning, the 3 s retry); this owns the walk.
#define POD_SWEEP_MS 30000
typedef struct { const char *id, *name, *engine, *machine, *status; int32_t age_s; } pod_library_row_t;
bool pod_ui_sweep_due(const pod_ui_t *, uint32_t now_ms);
void pod_ui_sweep_begin(pod_ui_t *, uint32_t now_ms);   // the caller then requests offset 0
void pod_ui_sweep_abort(pod_ui_t *);                    // the link dropped
bool pod_ui_sweeping(const pod_ui_t *);
// Rows of one page (the page's offset, row count and the library's total). Returns the offset to request next, or -1
// when the sweep is complete (library_end has run). Also tabs are rebuilt and the nav synced; the effect is returned
// through *fx (may be NULL).
int pod_ui_library_page(pod_ui_t *, const pod_library_row_t *rows, int count, int offset, int total, uint32_t now_ms,
                        pod_out_t *fx);
// Rows outside a sweep (a page someone else asked for): status and roster only.
pod_out_t pod_ui_library_rows(pod_ui_t *, const pod_library_row_t *rows, int count, uint32_t now_ms);

// A transient one-line notice, 3 s, drawn under the status bar by pod_ui_render.
// "See it in <App>" (an agent whose app withholds voice) shows shorter, as on the round dial: both the tap here and
// pro_app.c's voice gate use it.
#define POD_SEE_IT_MS 2000
void pod_ui_notice(pod_ui_t *, const char *text, uint32_t now_ms);
void pod_ui_notice_bad(pod_ui_t *, const char *text, uint32_t now_ms);   // the same, in red (#b3261e): "Update failed"
// The daemon's toast (pro_app_toast): the notice at once, unless a Needs you card or Talk (pod_ui_talking) is up. Then it
// waits in one slot, a newer toast replacing it, and pod_ui_clock_tick shows it once neither is; one that waited longer
// than PRO_TOAST_WAIT_MS is dropped. A link drop forgets it. True when it shows now.
bool pod_ui_toast(pod_ui_t *, const char *text, uint32_t now_ms);

// The software update screen (owner, 2026-10-11): ph_view_ota is drawn instead of the stack, touches do nothing, no banner.
// pct 0..100 is the progress; `restarting` the last screen before the reboot. pct < 0 ends the screen and the stack
// underneath (untouched) is back. Notifications still fill the Inbox meanwhile, quietly.
void pod_ui_ota(pod_ui_t *, const char *from, const char *to, int pct, bool restarting);
bool pod_ui_updating(const pod_ui_t *);

// ---- notifications ----
// A live summary ended a turn: file an unread entry for the agent (its recap, name, elapsed; one per agent, the newest) and, for an
// alert, show the toast for POD_TOAST_MS over a room (a newer one replaces it; none while TALK is on top; a tap opens Notices, a
// swipe up dismisses). Nothing is filed when the agent is not on the roster.
#define POD_BANNER_SWIPE_PX 40
// `awake`: the glass is lit. A dark one is not looking, even when it rests on that agent's screen.
// When the current toast started (it shows for POD_TOAST_MS); the toast draw reads it for its timer line.
uint32_t pod_ui_banner_shown_ms(const pod_ui_t *);
// `tier` (alert / list / silent): silent files nothing; list files the entry only; alert also toasts. If the agent's own room is on
// screen (and the glass is lit) any tier is read at once there. Returns true only when the caller must wake the glass and beep:
// an alert, not on that agent's own screen. `text` NULL = the agent's recap; `question`: the entry is a question's (it goes when the
// question closes).
bool pod_ui_notify_text(pod_ui_t *, const char *agent_id, pod_tier_t tier, const char *text, bool question, bool awake, uint32_t now_ms);
bool pod_ui_notify(pod_ui_t *, const char *agent_id, pod_tier_t tier, bool awake, uint32_t now_ms);
// notif.replace: begin (clears the list), one row per item, end. The toast is not shown for these.
void pod_ui_notif_begin(pod_ui_t *);
void pod_ui_notif_row(pod_ui_t *, const char *agent_id, const char *name, const char *token, const char *summary, uint32_t now_ms);
void pod_ui_notif_end(pod_ui_t *);
// notif.seen: read elsewhere. True if an entry was dropped.
bool pod_ui_notif_seen(pod_ui_t *, const char *agent_id, const char *token);
// The notif.read frames to send (entries read on the Pod that had a token); pro_app sends them after the lock.
int pod_ui_take_reads(pod_ui_t *, pod_read_out_t out[], int max);

// ---- Needs you cards. The card screen (nav.card) is drawn over the stack: while it is up, a host focus, the window's
// tab, an app's ring and the start change only what is under it, and no toast draws. The card's rules are in
// pod/pod_card.h; these apply them to the Pro's glass, contact and nav. ----
bool pod_ui_needs(pod_ui_t *, const ht_need_t *rows, int count, int total, uint32_t now_ms);   // true: a row rings
// Off: the screen closes, rows and texts go; text off: slots go. ignore: the daemon takes needs.ignore, so the card's ✕
// clears its row (with needs only); else the ✕ sets aside.
void pod_ui_needs_on(pod_ui_t *, bool needs, bool text, bool ignore, uint32_t now_ms);
void pod_ui_needs_text(pod_ui_t *, const char *id, const char *text);   // text cleaned by the caller
// A row that may take the screen opens its page once nothing stands in its way (the link, the update, Talk, a finger,
// a touch under 2 s old, the card itself); with the clock up, any row that waits on the person, in its place (#5553).
// True: a page took the screen by itself (wake the glass).
bool pod_ui_needs_take(pod_ui_t *, uint32_t now_ms);
// The ids to ask now (needs.text): the slots taken since the last call, and the one retry of a text still not here.
int pod_ui_take_text_asks(pod_ui_t *, uint32_t now_ms, char out[2][16]);
bool pod_ui_card_up(const pod_ui_t *);
// The rest screen (ph_view_rest, #5465, #5553): the glass 10 min unchanged, or lit by the computer's unlock. A Needs
// you card that is up stays as it is: it waits on the person. With none up, the first that waits, set aside or in
// Notices, comes up in the clock's place (Diego, 2026-12-17) by itself, as pod_ui_needs_take opens a row that takes the
// screen. Not over an update or Talk, which own the glass while they are up. Counts only, no hits, until
// pod_ui_rest_end, pod_ui_rest_leave or a touch, whose contact it swallows.
void pod_ui_rest_begin(pod_ui_t *, uint32_t now_ms);
void pod_ui_rest_end(pod_ui_t *);   // a change: a row, a card, an alert, a turn starting or ending
// The person ends it, a tap on it or the button: the first Needs you card that waits shows, else the screen under it.
void pod_ui_rest_leave(pod_ui_t *, uint32_t now_ms);
bool pod_ui_resting(const pod_ui_t *);
bool pod_ui_card_aside(pod_ui_t *, uint32_t now_ms);       // false: none up, or within the dead time
bool pod_ui_replying(const pod_ui_t *);   // a card's Reply records or sends
// The Reply's words reached `agent_id`: the screen closes and the nav follows the agent when the Pro holds it, else the
// next page comes by itself, else the stack shows. False: no Reply was out.
bool pod_ui_reply_reached(pod_ui_t *, const char *agent_id, uint32_t now_ms);
// The Reply ended without reaching: `error` NULL (cancelled or refused), "Didn't catch that" (exactly: its Reply reads
// Again until the page turns) or other words. Back on the page while its row is there, else the stack; its buttons on.
void pod_ui_reply_over(pod_ui_t *, const char *error, uint32_t now_ms);
// The Clarify's press, before it goes out (its answer may land before the send returns): the row's send starts, and the
// card keeps its agent and request for the answer. False: the page is not that row any more, or a send is out.
bool pod_ui_clarify(pod_ui_t *, const char *row, const char *agent, const char *request, uint32_t now_ms);
// That press did not go out: its send ends with no line, its buttons on again.
void pod_ui_clarify_unsent(pod_ui_t *, const char *row, const char *request);
// A menu's Send went out, or did not (pod_card_pick_sent): not, nothing on its way, its pick kept.
void pod_ui_pick_sent(pod_ui_t *, const char *row, bool went);
// clarify.result: ok, within 80 s, for this request, with the page still that row's or closed by the list that took it
// and no touch since: the agent's screen. Not ok: the daemon's words (else "Not sent. Try again.") above the letter.
void pod_ui_clarify_result(pod_ui_t *, const char *id, const char *request, bool ok, const char *message, uint32_t now_ms);

// True once per model or navigation change since the last call: the caller marks its scene dirty.
bool pod_ui_take_changed(pod_ui_t *);

// ---- touch. `down` is the contact state at (x, y); returns the effect of what the contact did, if any: a tap's, a swipe's
// (a neighbour, back, Home) or the start or end of a voice. ---------
// Where Recap drags are reported (NULL: nowhere) and which way the person's setting reads them. Cheap: call before each contact.
void pod_ui_scroll_sink(pod_ui_t *, ht_scroll_emit_t emit, void *ctx, bool reversed);
pod_out_t pod_ui_touch(pod_ui_t *, bool down, int x, int y, uint32_t now_ms, bool *changed);
pod_out_t pod_ui_touch_cancel(pod_ui_t *);   // the contact is dropped; an open recording does not depend on it and stays

// ---- the two asks (#5643): Status and Needs me, a hold on the pet away ------------------------------------------
// Whether the welcome lists `ask` (pro_app, at every welcome). On: the agent's own screens draw the pet's hit (its room
// while it rests or works, its Recap's small pet; not while an ask waits for its answer, nor for an agent whose app
// takes no voice), and a contact that begins on it and stays within POD_TAP_SLOP for POD_ASK_HOLD_MS opens the two,
// records nothing and ends there; a tap on the pet talks as anywhere in the room. They stay open after the lift. A tap
// on one sends it (POD_FX_ASK, the agent and "status" or "needs"), its button pressed while the finger is on it, and
// Talk's sending screen shows (pod_nav_ask_sent); a finger that slides off sends nothing. A tap elsewhere, which does
// nothing more, or POD_ASK_IDLE_MS with no finger on the glass, closes them; so do a change of their screen (its agent,
// its view, the agent asking or offline, its app taking no voice, the voice gate refusing it), a card, the update, the
// rest screen, the link and a welcome without `ask`. Off: none of it, and a hold on the pet is a press like any other.
#define POD_ASK_HOLD_MS 1000
#define POD_ASK_IDLE_MS 5000
// The daemon answers every ask it takes (`ask.done`); one with no answer this long after it went (a frame lost, a daemon
// that dropped it) is not sent, as a refusal (pod_ui_ask_done, ok false), at the clock's tick.
#define POD_ASK_ANSWER_MS 10000
void pod_ui_asks_on(pod_ui_t *, bool on);
// The glass went dark: the two close. True when they were open.
bool pod_ui_asks_close(pod_ui_t *);
// The answer to the ask that went out (`ask.done`; its send that did not go, or no answer within POD_ASK_ANSWER_MS:
// ok false). Another agent's or another ask's, or one after the first, is not this one's and does nothing. ok: the
// agent shows Working until its turn speaks (pod_ui_sent), as a voice the daemon took. Not ok: the ask's own sending
// screen, while it is up, goes back to the screen it came from and says "Not sent" (pod_ui_unsend); with none, "Not
// sent" shows, unless a voice's screen is up (Talk, a card's Reply), which it would read as.
pod_out_t pod_ui_ask_done(pod_ui_t *, const char *agent, const char *ask, bool ok, uint32_t now_ms);
// The ask's frame went on the cable (pro_app, after the tap's lock): counted as sent, by kind ("status", "needs").
void pod_ui_ask_went(pod_ui_t *, const char *ask);
// Talk's sending screen is up for an ask, not a voice: the ask's failure ends it (pod_ui_ask_done).
bool pod_ui_ask_sending(const pod_ui_t *);
// Whether a voice is open (pro_app, under the lock, at every entry's end): recording, or sent and waiting for its result,
// its screen gone or not. No hold while one is (one at a time, as the asks): a voice's result or its 65 s wait's notice
// is never over an ask's screen. True when it changed (the pet's hit comes or goes).
bool pod_ui_voice_out(pod_ui_t *, bool out);

// ---- voice and clock ---------------------------------------------------------------------------------------
bool pod_ui_talking(const pod_ui_t *);
// Leave a TALK frame whose recording is already over (refused start, link loss, the 600 s cap): back to the Agent
// or Recap screen it came from, same stack, no effect to perform. A card's Reply ends as pod_ui_reply_over(NULL).
void pod_ui_talk_over(pod_ui_t *, uint32_t now_ms);
// SEND was tapped but the recorder had not started, so nothing is sent: forget the send (no send scene), say
// "Not sent" for a moment. The frame goes back to the screen Talk came from, as pod_ui_talk_over's.
void pod_ui_unsend(pod_ui_t *, uint32_t now_ms);
// The screen on the glass by name, for the `frames` log line: what pod_ui_render draws, named as test/golden.txt names it
// (tabs, apps, agent, recap, talk, inbox, need, ota), else "other". A fixed string: never an agent's name or any content.
const char *pod_ui_screen_name(const pod_ui_t *);
// Whether the top screen shows a pet (AGENT, RECAP, TALK, Home's equaliser) and is linked.
bool pod_ui_pet_on_screen(const pod_ui_t *);
// The next clock edge: the pet's step while one is on screen, 66 ms while Home's equaliser moves, else the next second.
uint32_t pod_ui_wake_ms(const pod_ui_t *, uint32_t now_ms);
// True when the clock has crossed an edge since the last call: the caller redraws. A Clarify's 80 s end here; then a
// toast that waited for a card or Talk shows (pod_ui_toast).
bool pod_ui_clock_tick(pod_ui_t *, uint32_t now_ms);

