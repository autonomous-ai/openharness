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
#include "pod/pod_pet.h"
#include "pod/pod_view.h"

enum { POD_MEMBERS_MAX = 24 };   // == POD_PANES_MAX == SWARM_MEMBERS_MAX
enum { POD_TAP_SLOP = 24 };   // px: farther than this from the DOWN and the contact is a drag, not a tap
// The travel of a stroke up, and where one that leaves a closer look starts, at the lowest.
enum { POD_EDGE_SWIPE = 80, POD_BOTTOM_Y = 620 };

// host and caps_off are the agent row's: the app it lives in (NULL: "") and the POD_CAP_* letters that app withholds (0: none),
// so a zero-filled row is an agent of no app that can do all four, as the cable's row reads.
typedef struct { const char *id, *name, *engine, *machine, *host; uint8_t caps_off; } pod_roster_row_t;

// What Chief's light did as a finger came down on the glass.
typedef enum { POD_LIGHT_RESTS, POD_LIGHT_LISTENS, POD_LIGHT_THINKS, POD_LIGHT_SPEAKS } pod_light_t;

typedef struct {
    pod_model_t model;
    // The control this touch sends (chief.control), taken by pro_app after the lock; NULL none. `next` names a light (0
    // the big one, 1 to 5 a small one), or the agent of a waiting tile on Live.
    const char *chief_op;
    uint32_t chief_id;
    char chief_agent[ID_MAX];
    // The light as this contact began: a tap means what the person saw, whatever Chief did under the finger since.
    pod_light_t down_light;
    bool down_amber;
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
    bool dirty;                  // a change the model's revision does not show (the notice)
    // The one-line notice on Live (a refused start, say).
    char notice[80];
    uint32_t notice_until;
    bool notice_on;
    bool notice_bad;             // the red pill (a failure), not the dark one
    // The daemon's toast (pod_ui_toast) waiting behind an open note: its words ("" none) and when it came.
    char toast_wait[80];
    uint32_t toast_wait_ms;
    // player.library sweep: see pod_ui_sweep_*.
    struct {
        bool active, restart, ever;
        int last_next;           // the offset after the last page taken: a page that does not advance ends it
        uint32_t started_ms;
    } sweep;
    // touch
    bool down, cancelled, dragging, hit_valid;
    int start_x, start_y;
    bool sw_ok, sw_on;           // a horizontal pane swipe may come from this contact / is under way (see swipes in pod_glue.c)
    int sw_vx, sw_last_x;        // finger velocity along x, px per second
    uint32_t sw_last_ms;
    int scroll_px;               // where the grid or the names above it stood as the finger came down
    pod_hit_t hit;
    uint32_t down_ms;
    // The screen the contact began on (see same_screen in pod_glue.c): another one under the finger, and the rest of the contact is for nobody.
    uint8_t down_depth;
    pod_view_t down_view;
    char down_agent[ID_MAX], down_tab[SWARM_ID_MAX];
    // Following the host (see pod_ui_focus): the last contact, and a focus whose agent the model does not know yet.
    bool touched;
    uint32_t last_touch_ms;
    bool waiting_for_host;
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
    bool voice_out;              // a voice is open, recording or waiting for its result (pod_ui_voice_out)
} pod_ui_t;

// The root is Home; the start (pod_ui_start) waits for the next link-up.
void pod_ui_init(pod_ui_t *);

// Draw into `scene` (already cleared) and keep its hits for touch.
void pod_ui_render(pod_ui_t *, ht_scene_t *scene, uint32_t now_ms);

// ---- feeds. Each runs pod_nav_sync and returns its effect (usually none) for the caller to perform. ------
// Down: a closer look closes, a contact on the glass ends, and so do the notice and the rows that asked.
pod_out_t pod_ui_link(pod_ui_t *, bool up);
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
// The `apps` frame and the welcome's apps.switch. In a closer look at another app's agent, a frame that shows a new app
// (not Harness) waits up to POD_LANDING_MS for its agents and goes to the first, as the round dial follows the front app;
// not with a finger down, an open note or the update.
#define POD_LANDING_MS 5000
pod_out_t pod_ui_apps(pod_ui_t *, const pod_app_t *rows, int n, const char *shown, uint32_t now_ms);
pod_out_t pod_ui_apps_switch(pod_ui_t *, bool on);

// A host focus. A closer look follows it unless recording or within POD_FOLLOW_QUIET_MS of the person's own touch (they
// are driving; that focus is dropped). An agent the model does not know yet is kept for POD_FOLLOW_PENDING_MS and applied
// when it arrives. Never returns an effect (no AGENT_OPEN back).
#define POD_FOLLOW_QUIET_MS 4000
#define POD_FOLLOW_ECHO_MS 800   // on the Tabs screen: the daemon's echo of the device's own move settles within 750 ms
#define POD_FOLLOW_PENDING_MS 5000
pod_out_t pod_ui_focus(pod_ui_t *, const char *agent_id, uint32_t now_ms);

// Start on the live board immediately on link-up, independent of feed order.
// A previous room, focus or user action wins. Starting is device-local and never moves desktop focus.
// True when it entered. Call after every model change. An update and a contact in progress defer it.
bool pod_ui_start(pod_ui_t *, uint32_t now_ms);
// The hardware input fired: the start never runs over them, a pick's wait ends, and the press counts as a
// touch (a host focus and the next page wait out their quiet after it). Touches do this themselves.
void pod_ui_navigated(pod_ui_t *, uint32_t now_ms);
// The side button: Chief stops, a closer look closes, Live gives way to the light.
pod_out_t pod_ui_back(pod_ui_t *, uint32_t now_ms);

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

// A transient one-line notice, 3 s, drawn on Live by pod_ui_render: the light shows no words.
// "See it in <App>" (an agent whose app withholds voice) shows shorter, as on the round dial: both the tap here and
// pro_app.c's voice gate use it.
#define POD_SEE_IT_MS 2000
void pod_ui_notice(pod_ui_t *, const char *text, uint32_t now_ms);
void pod_ui_notice_bad(pod_ui_t *, const char *text, uint32_t now_ms);   // the same, in red (#b3261e): "Update failed"
// The daemon's toast (pro_app_toast): the notice at once, unless a note is open (pod_ui_talking). Then it
// waits in one slot, a newer toast replacing it, and pod_ui_clock_tick shows it once none is; one that waited longer
// than PRO_TOAST_WAIT_MS is dropped. A link drop forgets it. True when it shows now.
bool pod_ui_toast(pod_ui_t *, const char *text, uint32_t now_ms);

// The software update screen (owner, 2026-10-11): ph_view_ota is drawn instead of the stack, touches do nothing.
// pct 0..100 is the progress; `restarting` the last screen before the reboot. pct < 0 ends the screen and the stack
// underneath (untouched) is back.
void pod_ui_ota(pod_ui_t *, const char *from, const char *to, int pct, bool restarting);
bool pod_ui_updating(const pod_ui_t *);

// ---- notifications ----
// A live summary ended a turn: file an unread entry for the agent (its recap, name, elapsed; one per agent, the newest).
// Nothing is filed when the agent is not on the roster. `tier` (alert / list / silent): silent files nothing. An agent
// whose closer look is on a lit glass (`awake`) is read at once. True for an alert, which chimes. `text` NULL = the
// agent's recap; `question`: the entry is a question's (it goes when the question closes).
bool pod_ui_notify_text(pod_ui_t *, const char *agent_id, pod_tier_t tier, const char *text, bool question, bool awake, uint32_t now_ms);
bool pod_ui_notify(pod_ui_t *, const char *agent_id, pod_tier_t tier, bool awake, uint32_t now_ms);
// notif.replace: begin (clears the list), one row per item, end.
void pod_ui_notif_begin(pod_ui_t *);
void pod_ui_notif_row(pod_ui_t *, const char *agent_id, const char *name, const char *token, const char *summary, uint32_t now_ms);
void pod_ui_notif_end(pod_ui_t *);
// notif.seen: read elsewhere. True if an entry was dropped.
bool pod_ui_notif_seen(pod_ui_t *, const char *agent_id, const char *token);
// The notif.read frames to send (entries read on the Pod that had a token); pro_app sends them after the lock.
int pod_ui_take_reads(pod_ui_t *, pod_read_out_t out[], int max);

// ---- Needs you rows: who asks, on their tiles ----
bool pod_ui_needs(pod_ui_t *, const ht_need_t *rows, int count, uint32_t now_ms);   // true: a row rings
void pod_ui_needs_on(pod_ui_t *, bool needs);   // off: the rows go

// True once per model or navigation change since the last call: the caller marks its scene dirty.
bool pod_ui_take_changed(pod_ui_t *);

// ---- touch. `down` is the contact state at (x, y); returns the effect of what the contact did, if any. ---------
pod_out_t pod_ui_touch(pod_ui_t *, bool down, int x, int y, uint32_t now_ms, bool *changed);
pod_out_t pod_ui_touch_cancel(pod_ui_t *);   // the contact is dropped; an open recording does not depend on it and stays

// Whether a voice is open (pro_app, under the lock, at every entry's end): recording, or sent and waiting for its result.
// One at a time. True when it changed.
bool pod_ui_voice_out(pod_ui_t *, bool out);

// ---- Chief's light (docs/chief.md) ------------------------------------------------------------------------
// The microphone opens by itself (after a clip that asks for it). It is never open on a page that does not show it, so
// Live gives way to the light.
pod_out_t pod_ui_listen(pod_ui_t *, uint32_t now_ms);
// The person stopped talking: what they said goes to Chief and the light waits for its words.
pod_out_t pod_ui_said(pod_ui_t *, uint32_t now_ms);

// ---- voice and clock ---------------------------------------------------------------------------------------
bool pod_ui_talking(const pod_ui_t *);
// The recording is over with nothing to send (a refused start, link loss, the 600 s cap): its tile or the light rests.
void pod_ui_talk_over(pod_ui_t *);
// The second tap came before the recorder had started, so nothing is sent: "Not sent" for a moment.
void pod_ui_unsend(pod_ui_t *, uint32_t now_ms);
// The screen on the glass by name, for the `frames` log line: ota, off, chief, listen, live, agent (a closer look),
// waiting. A fixed string: never an agent's name or any content.
const char *pod_ui_screen_name(const pod_ui_t *);
// The next clock edge: the next step of what moves, else the next second.
uint32_t pod_ui_wake_ms(const pod_ui_t *, uint32_t now_ms);
// True when the clock has crossed an edge since the last call: the caller redraws. A toast that
// waited for a note shows here (pod_ui_toast).
bool pod_ui_clock_tick(pod_ui_t *, uint32_t now_ms);

