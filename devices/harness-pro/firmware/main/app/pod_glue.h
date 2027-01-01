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
// The travel of a stroke up, and from where on one may lean.
enum { POD_EDGE_SWIPE = 80 };
#ifndef POD_BOTTOM_Y
#define POD_BOTTOM_Y 620
#endif

// host and caps_off are the agent row's: the app it lives in (NULL: "") and the POD_CAP_* letters that app withholds (0: none),
// so a zero-filled row is an agent of no app that can do all four, as the cable's row reads.
typedef struct { const char *id, *name, *engine, *machine, *host; uint8_t caps_off; } pod_roster_row_t;

// What Chief's light did as a finger came down on the glass.
typedef enum { POD_LIGHT_RESTS, POD_LIGHT_LISTENS, POD_LIGHT_THINKS, POD_LIGHT_SPEAKS } pod_light_t;

enum { POD_SAW_MS = 400, POD_SPOKE_MS = 700 };   // from the eye to the finger on the glass; and from Chief's last word, as the light listens 0.3 s later
enum { POD_TWICE_MS = 700, POD_TWICE_SOON_MS = 350 };   // two taps in quick succession are one; at the mode they read the word and tap on, and on a key of Live a short note ends so soon
enum { POD_TILE_SENT_MS = 1800, POD_TILE_SEEN_MS = 1000 };   // a note's tile shows that it is sent; and is seen to, before a talk begins

enum { POD_HOLD_MS = 600 };   // so long a finger rests on a key of Live to pin its agent

typedef struct {
    pod_model_t model;
#ifdef PRO_APP_ROOM
    ht_scene_t pet_scan;   // pod_pet_scan_into
#endif
    pod_nav_t nav;
    pod_out_frame_t frame;       // the hits of the last rendered scene
    // Live's tiles as they stood before the last frame, and before they last changed places by themselves (`seen`, at `ms`).
    struct { pod_hit_t hits[32], seen[32]; int count, seen_count; uint32_t ms; } was;
    int tiles;                   // the last frame was Live's grid, with so many hits
    bool moved;                  // the person moved it since: a stroke, another screen, tab or app
    pod_out_t out[8];            // what the touches and the clock ask of the app (pod_ui_take_outs), in order
    uint8_t outs;
    bool pins_new;               // the pins are others: the app keeps them (model.pins)
    bool cut;                    // Chief's clip is over: the app silences it, and refuses what is still to come of it
    // The swarm frame the model was last built from. Tab membership holds roster indices, so a roster change
    // rebuilds it from these.
    cable_swarm_t sw_items[SWARMS_MAX];
    uint8_t sw_member_count[SWARMS_MAX];
    char sw_member_id[SWARMS_MAX][POD_MEMBERS_MAX][ID_MAX];
    const char *sw_ptr[SWARMS_MAX][POD_MEMBERS_MAX];   // views onto sw_member_id for pod_model_swarms
    const char *const *sw_list[SWARMS_MAX];
    pod_member_meta_t sw_meta[SWARMS_MAX][POD_MEMBERS_MAX];   // the daemon's member metadata of the same frame (see pod_model_swarms_meta)
    char sw_selected[ID_MAX];
    bool sw_said;                // a swarms frame came on this link
    cable_tile_t sw_tiles[SWARM_TILES_MAX];
    int sw_n, sw_tile_n;
    uint32_t seen_revision;
    uint32_t seen_talk;          // the same of what Live shows of a talk or a note (talk_of)
    uint32_t clock_stamp;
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
    bool may_pin;                // this contact began on Live with nothing going on there: held, it pins
    bool sideways;               // this contact is a swipe, or nothing
    int start_x, start_y;
    int sw_vx, sw_last_x;        // finger velocity along x, px per second
    uint32_t sw_last_ms;
    int scroll_px;               // where the rows, the grid or the names above it stood as the finger came down
    pod_glide_t grid, apps;      // Live's grid and the names above it go on by themselves, or are held by a finger
    struct { int x, y; uint32_t ms; } trail[8];   // where the finger was last, and when: how fast it leaves
    unsigned trails;
    pod_hit_t hit;
    uint32_t down_ms, last_touch_ms, seen_ms;   // seen_ms: when the computer was last told that they are here
    uint32_t tap_ms;             // when the last tap on a light, a row or a line's tile was lifted, 0 never, or a swipe since
    char tap_id[ID_MAX];         // … and the tile, "" none
    pod_light_t down_light;      // Chief's light as this contact began: a tap means what the person saw
    pod_screen_t back;           // where the glass goes once the talk is over that brought the light; POD_LIGHT: it stays
    uint32_t came_ms;            // when a screen last came by itself
    bool waiting_for_host;
    // The software update (see pod_ui_ota): while on, ph_view_ota is what is drawn.
    bool ota, ota_restarting;
    int ota_pct;
    char ota_from[24], ota_to[24];
    bool unsettled;              // Live's order is another by now: its keys take their places as soon as nothing holds them
    bool voice_out;              // a note to an agent is recorded, or waits for its result (pod_ui_voice_out)
} pod_ui_t;

// The Pro starts on the light. Only a swipe or the side button brings another screen.
void pod_ui_init(pod_ui_t *);

// Draw into `scene` (already cleared) and keep its hits for touch.
void pod_ui_render(pod_ui_t *, ht_scene_t *scene, uint32_t now_ms);

// What the calls below asked of the app since the last take, at most max; returns how many.
int pod_ui_take_outs(pod_ui_t *, pod_out_t out[], int max);

// ---- feeds ------------------------------------------------------------------------------------------------
// Down: a contact on the glass ends, and so do the notice and the rows that asked. The screen stays.
void pod_ui_link(pod_ui_t *, bool up);
void pod_ui_roster(pod_ui_t *, const pod_roster_row_t *rows, int n);
// `members` may be NULL (no agentIds); its i-th entry belongs to items[i].
void pod_ui_swarms(pod_ui_t *, const cable_swarm_t *items, int n, const cable_swarm_members_t *members,
                   const char *selected, const cable_tile_t *tiles, int tile_count);
void pod_ui_turn(pod_ui_t *, const char *id, const char *kind, const char *text, int elapsed_s, uint32_t now_ms);
// turn.stats for an agent (-1 leaves a field unknown); unknown agents are ignored.
void pod_ui_turn_stats(pod_ui_t *, const char *id, int32_t passed, int32_t failed, int32_t commits, int32_t tokens_in, int32_t tokens_out);
void pod_ui_question(pod_ui_t *, const char *id, const char *text);
// The daemon took a recording for this agent (voice.result): Working now, before its turn starts (pod_model_sent).
void pod_ui_sent(pod_ui_t *, const char *id, uint32_t now_ms);
void pod_ui_question_close(pod_ui_t *, const char *id);
void pod_ui_recap(pod_ui_t *, const char *id, const char *recap, bool restore);
void pod_ui_apps(pod_ui_t *, const pod_app_t *rows, int n, const char *shown, uint32_t now_ms);
void pod_ui_apps_switch(pod_ui_t *, bool on);

// The roster's second source, player.library. A sweep walks the pages: begin, one pod_ui_library_page per page
// received (it feeds the rows and says where to go next), end. A sweep is due on link up, when the swarms change, and
// every POD_SWEEP_MS while linked; one that has run longer than POD_SWEEP_MS is stalled and starts over.
// pro_app.c owns the request (pinning, the 3 s retry); this owns the walk.
#define POD_SWEEP_MS 30000
typedef struct { const char *id, *name, *engine, *machine, *status; int32_t age_s; const char *app; uint8_t caps_off; } pod_library_row_t;
bool pod_ui_sweep_due(const pod_ui_t *, uint32_t now_ms);
void pod_ui_sweep_begin(pod_ui_t *, uint32_t now_ms);   // the caller then requests offset 0
void pod_ui_sweep_abort(pod_ui_t *);                    // the link dropped
bool pod_ui_sweeping(const pod_ui_t *);
// Rows of one page (the page's offset, row count and the library's total). Returns the offset to request next, or -1
// when the sweep is complete (library_end has run). Also tabs are rebuilt and the nav synced.
int pod_ui_library_page(pod_ui_t *, const pod_library_row_t *rows, int count, int offset, int total, uint32_t now_ms);
// Rows outside a sweep (a page someone else asked for): status and roster only.
void pod_ui_library_rows(pod_ui_t *, const pod_library_row_t *rows, int count, uint32_t now_ms);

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
// Nothing is filed when the agent is not on the roster. `tier` (alert / list / silent): silent files nothing. True
// for an alert, which beeps. `text` NULL = the agent's recap; `question`: the entry is a question's (it goes when the question closes).
bool pod_ui_notify_text(pod_ui_t *, const char *agent_id, pod_tier_t tier, const char *text, bool question, uint32_t now_ms);
bool pod_ui_notify(pod_ui_t *, const char *agent_id, pod_tier_t tier, uint32_t now_ms);
// notif.replace: begin (clears the list), one row per item, end.
void pod_ui_notif_begin(pod_ui_t *);
void pod_ui_notif_row(pod_ui_t *, const char *agent_id, const char *name, const char *token, const char *summary, uint32_t now_ms);
void pod_ui_notif_end(pod_ui_t *);
// notif.seen: read elsewhere. True if an entry was dropped.
bool pod_ui_notif_seen(pod_ui_t *, const char *agent_id, const char *token);

// ---- Needs you rows: who asks, on their tiles ----
bool pod_ui_needs(pod_ui_t *, const ht_need_t *rows, int count, uint32_t now_ms);   // true: a row rings
void pod_ui_needs_on(pod_ui_t *, bool needs);   // off: the rows go

// True once per model or navigation change since the last call: the caller marks its scene dirty.
bool pod_ui_take_changed(pod_ui_t *);

// ---- touch -------------------------------------------------------------------------------------------------
// `down` is the contact state at (x, y).
void pod_ui_touch(pod_ui_t *, bool down, int x, int y, uint32_t now_ms, bool *changed);
void pod_ui_touch_cancel(pod_ui_t *);   // the contact is dropped; an open recording does not depend on it and stays
// The side button: another screen gives way to the light, and there it ends the talk.
void pod_ui_back(pod_ui_t *, uint32_t now_ms);
// The round dial's, which talks (devices/harness-device). A press, as it comes: to the light, and there what a tap on it does; from another screen a talk
// begins with it, or goes on as by that tap. A note that records on LIVE is thrown away first. With Chief away the light says so, and nothing opens.
void pod_ui_button(pod_ui_t *, uint32_t now_ms);
// Held, it darkens the glass: the talk is over, and what the microphone heard since the press is not sent.
void pod_ui_button_held(pod_ui_t *);
// They touched the Pro in any way: the computer is told, once in 30 s.
void pod_ui_touched(pod_ui_t *, uint32_t now_ms);

// Whether a note to an agent is out (pro_app, under the lock, at every entry's end): recording, or sent and waiting for its
// result. One at a time. True when it changed.
bool pod_ui_voice_out(pod_ui_t *, bool out);

// ---- one talk (docs/chief.md) -------------------------------------------------------------------------------
// Chief's words are over, or were stopped.
void pod_ui_spoke(pod_ui_t *);
// It is over: by `silence`, a `tap` or its `end`, which the computer is told, or NULL, as it knows.
void pod_ui_talk_over(pod_ui_t *, const char *by);
// Chief has said his part, or says nothing to what he heard: the microphone opens. `renews`: 20 s from now, else what is
// left of them.
void pod_ui_turn_over(pod_ui_t *, bool renews, uint32_t now_ms);
// Chief's open microphone closes, and nothing it heard is sent. A note to an agent stays open.
void pod_ui_shut(pod_ui_t *);
// Live's grid rests at its top: only there its keys may change places by themselves.
bool pod_ui_at_top(const pod_ui_t *);
// The microphone opens for Chief, or for a note on a key of Live.
void pod_ui_listen(pod_ui_t *, uint32_t now_ms);
// What they said goes to Chief, and the light waits for his words.
void pod_ui_said(pod_ui_t *, uint32_t now_ms);
// What a key of Live does is over: its note goes, `by` a "tap" or the "time", or its clip stops.
void pod_ui_key_over(pod_ui_t *, const char *by);
// Live's order may be another: its keys take their places as soon as nothing holds them.
void pod_ui_unsettle(pod_ui_t *);
// What they said goes to Chief, and the microphone stays shut: only an answer opens it again, and without one the talk is over `by` this. The
// computer is told, as it would else open it while it still looks for a word, and that word would find the talk over; and
// whether it was a tap: then an answer that asks them nothing is the last of the talk.
void pod_ui_shut_for_good(pod_ui_t *, const char *by, uint32_t now_ms);
// A talk they lead, for a tap from before Chief was there. A second one that is on its way for the dim light does nothing.
void pod_ui_begin(pod_ui_t *, uint32_t now_ms);
// All talk with Chief is on the light: one that begins on another screen brings it. Once it is over the glass goes back there, as
// that screen was, after the green or the fade was `seen`; not if the person went elsewhere meanwhile. True: it went.
void pod_ui_to_light(pod_ui_t *, uint32_t now_ms);
bool pod_ui_return(pod_ui_t *, bool seen, uint32_t now_ms);
// The computer hears which screen the glass is on, where it knows lines: by their own swipe, and as Chief is there.
void pod_ui_tell_screen(pod_ui_t *);
// They come to Live, or back to it as the glass is lit again: its tiles take their places.
void pod_ui_live_enter(pod_ui_t *);
// A note to an agent has gone (`sent`) or came to nothing. A talk that waited for it goes on.
void pod_ui_note_over(pod_ui_t *, bool sent, uint32_t now_ms);

// ---- voice and clock ----------------------------------------------------------------------------------------
bool pod_ui_talking(const pod_ui_t *);
// The recording is over with nothing to send (a refused start, link loss, the 600 s cap): its tile or the light rests.
void pod_ui_mic_lost(pod_ui_t *);
// The screen on the glass by name, for the `frames` log line: ota, off, chief, listen, decisions, live,
// waiting. A fixed string: never an agent's name or any content.
const char *pod_ui_screen_name(const pod_ui_t *);
// The next clock edge: the next step of what moves, else the next second.
uint32_t pod_ui_wake_ms(const pod_ui_t *, uint32_t now_ms);
// True when the clock has crossed an edge since the last call: the caller redraws. A toast that
// waited for a note shows here (pod_ui_toast).
bool pod_ui_clock_tick(pod_ui_t *, uint32_t now_ms);

