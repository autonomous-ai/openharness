// What pro_cable tells the app. pro_cable parses the daemon's messages and calls these; pro_app (Task 6) implements
// them, and test_pro_cable.c stubs them with a recorder.
//
// EVERY CALL RUNS ON THE cable_link TASK (STACK_CABLE_LINK, 12 KB). A pointer argument is valid only until the call returns:
// copy what must outlive it. A NULL string means "the daemon did not send that field" (an older daemon sends
// less); "" means it sent an empty one. None of these is ever called with a string longer than its stated cap, and
// every cut is on a UTF-8 boundary.
#pragma once
#include <stdbool.h>
#include <stdint.h>

#include "cable/cable_machines.h"   // cable_machine_t
#include "cable/cable_types.h"      // cable_app_t, cable_swarm_t, cable_swarm_members_t, cable_tile_t
#include "pod/needs.h"              // ht_need_t
#include "pod/pod_model.h"          // pod_link_hint_t

// ---- caps (bytes, NUL included) ----
#define PRO_VERB_BYTES     128   // turn.started / turn.activity `text`
#define PRO_ACTION_BYTES   192   // turn.activity `action` (the daemon sends at most 188 B)
#define PRO_STEP_BYTES     121   // turn.activity `step`: at most 120 B
#define PRO_RECAP_BYTES    2048  // summary text / recap / full: the Pod recap buffer
#define PRO_QUESTION_BYTES 240   // question prompt

// ---- link ----
// The session came up (`welcome`) or went down (cable gone, 15 s of silence). `machine` is the cabled computer's name
// (never NULL when up; NULL when down). Called on the transition, and again if a welcome names another computer: that
// one forgets the last computer's apps. Either way up, the computer's lock is forgotten (#5553).
// A drop clears everything the daemon told us: pro_app must forget busy agents, abort a sweep and a recording.
void pro_app_link(bool up, const char *machine);
// The same computer back inside the screen's 15 s hold: what the link knew stays, but the library request the unplug
// dropped is gone, so the next tick asks for the library again. A new session: the computer's lock is forgotten.
void pro_app_relink(void);
// What the first screen tells a person while no session is up: POD_HINT_NO_COMPUTER with no USB host on the cable for
// 300 ms, POD_HINT_OPEN_APP once a host has gone 5 s with no welcome, else POD_HINT_NONE. Called only on a change.
void pro_app_link_hint(pod_link_hint_t hint);

// ---- roster ----
// `host`: the app the agent lives in ("codex", "vscode", ...), NULL or "" when not said, always shorter than 16 B.
// `caps_off`: the POD_CAP_* bits the daemon withheld, so a zero-filled row allows everything and no caller can block
// voice by leaving the field out.
typedef struct { const char *id, *name, *engine, *machine_id, *machine, *host; uint8_t caps_off; } pro_agent_row_t;
// The complete agent list the daemon shows (the window's tab, an app's ring, or with `machine_view` the computer's), once
// per `agents.end`. Ids are unique and shorter than ID_MAX; at most POD_AGENTS_MAX rows; `name` falls back to the
// id. A list that ends without a begin is dropped.
// `machine_view`: agents.end said view "machine"; `tab_open`: its `tab` was a non-empty string (a Harness window is open).
void pro_app_agents(const pro_agent_row_t *rows, int n, bool machine_view, bool tab_open);

// The tab list. `members` is NULL when no tab carried `agentIds` (an older daemon); otherwise members->count[i] and
// ->id[i][k] belong to items[i], and ->meta[i][k].has says whether `members` described that id. At most SWARMS_MAX
// items (extra ones are dropped). `tiles` are the selected tab's grid rectangles from the SAME frame (tile_n may be 0).
// `selected` is NULL when absent. Called for every swarms frame, changed or not.
void pro_app_swarms(const cable_swarm_t *items, int n, const cable_swarm_members_t *members,
                    const char *selected, const cable_tile_t *tiles, int tile_n);

// ---- apps ----
// The whole app list of an `apps` frame, replacing the last one. n is 0..CABLE_APPS_MAX (0: the daemon lists no app); ids
// are unique, non-empty and shorter than CABLE_APP_ID_MAX; waiting and working never exceed count. `shown` is the app
// whose ring the daemon sends, never NULL ("" none), and may name no row. A frame whose list is not an array is not delivered.
void pro_app_apps(const cable_app_t *rows, int n, const char *shown);
// Whether the welcome listed `apps.switch`. Called on every welcome, a keepalive one too, and before the link callback of
// a first one.
void pro_app_apps_switch(bool on);

// ---- library ----
// Same layout as pod_library_row_t (pod_glue.h). `machine` is the machine NAME ("" when the machine list does not
// hold the id), `status` one of idle working question finished failed paused offline. `app` as an agent row's `host`, "" for one of our
// own, and `caps_off` as there.
typedef struct { const char *id, *name, *engine, *machine, *status; int32_t age_s; const char *app; uint8_t caps_off; } pro_library_row_t;
// One page of the player library, only for the latest request pro_cable_request_library made (an older reply is
// dropped). A page the parser rejects is not delivered. count is 0..12.
void pro_app_library(const pro_library_row_t *rows, int count, int offset, int total);

// player.context. Parsed and delivered; pro_app ignores it for now (owner decision 4). Strings are "" when absent.
void pro_app_context(const char *id, const char *machine, const char *project, const char *branch, const char *engine);

// ---- turns ----
// kind is one of:
//   "started"  text = the daemon's status line ("" if none), elapsed_s 0
//   "verb"     text = the spinner word (non-empty), elapsed_s -1 (keep the model's)
//   "activity" text = the progress sentence ("" when the frame had only elapsedSeconds), elapsed_s 0..2592000 or -1
//   "step"     text = one tool card (non-empty, <= 120 B), elapsed_s -1
//   "done" / "error"  text "", elapsed_s 0
// `turn.activity` is delivered as verb, then activity, then step, each only when its field is present.
// kind "error": `text` is the failure message (may be ""); the failed turn is filed as an alert.
void pro_app_turn(const char *id, const char *kind, const char *text, int elapsed_s);
// turn.stats, once before turn.done: each count is 0..1000000, or -1 when the message left it out.
void pro_app_turn_stats(const char *id, int tests_passed, int tests_failed, int commits, int tokens_in, int tokens_out);

// `text` and `recap` are NULL when absent, `full` is NULL from a daemon without recap=long-v1.
// `tier`: how loud a live turn's end is (see pod_tier_t; a `restore` is never news, whatever it says): alert files an unread
// entry, shows the banner and beeps (one beep per POD_BEEP_COALESCE_MS), list only files the entry, silent files nothing.
// The recap itself is applied either way.
void pro_app_summary(const char *id, const char *text, const char *recap, const char *full, bool restore, pod_tier_t tier);

// ---- notifications ----
// notif.replace: the whole unread list (the daemon sends it on greeting; at most 8 items, one per agent). Strings are never
// NULL ("" when absent); token is "" without one (and only ever a valid readToken, [A-Za-z0-9_-]{1,63}). No banner, no beep.
typedef struct { const char *agent_id, *name, *summary, *token; } pro_notif_row_t;
void pro_app_notif_replace(const pro_notif_row_t *rows, int n);
// notif.seen: read elsewhere. token is NULL without one.
void pro_app_notif_seen(const char *id, const char *token);

// request is the question's request id: with the prompt it tells a re-sent question from a new one. list: the daemon tells
// it again (`tier: "list"`), so it is filed as an open question with no beep, no wake and no toast.
void pro_app_question(const char *id, const char *request, const char *text, bool list);
// request (1..63 B) is the closed question's: the daemon also closes a card's or a wait's question of the same agent, so a
// close that names another request leaves the stored one asking.
void pro_app_question_close(const char *id, const char *request);

// The daemon's surface moved to this agent.
void pro_app_focus(const char *id);

// A `toast`: one line the daemon says to every device (#5364), non-empty; the cable hands at most PRO_VERB_BYTES - 1 B, and
// the notice and its waiting slot hold 79 B of it, cut on a codepoint. It never interrupts the person: shown as the
// notice while no Needs you card or Talk is up, else it waits for them to close, in one slot (a newer toast replaces it);
// one that waited longer than PRO_TOAST_WAIT_MS is stale and never shown. A card or Talk that comes up ends it.
#define PRO_TOAST_WAIT_MS 10000
void pro_app_toast(const char *text);

// ---- Needs you (`needs: "v1"`, cable.md section 2) ----
// Whether the welcome listed `needs` and, with it, `needsText`. Called on every welcome, a keepalive one too, and before the
// link callback of a first one: off forgets the rows, the texts and the screen. The Pro's also reads `needsIgnore` from the
// cable here, so a later welcome without it turns the card's ✕ back to a set-aside.
void pro_app_needs_on(bool needs, bool text);
// The whole list of a `needs` frame, newest first, replacing the last one: 0..HT_NEEDS_MAX rows, each whole (a row with a
// field missing or too long is not delivered), state and scroll 0. A frame whose list is not an array is
// not delivered.
void pro_app_needs(const ht_need_t *rows, int count);
// A card's whole text (`needs.text`): id 1..15 B, text 1..959 B, never cut. Only with both features.
void pro_app_needs_text(const char *id, const char *text);
// `clarify.result`: id 1..15 B, request 1..23 B. message NULL: none, or one too long for the page's line (120 B).
void pro_app_clarify_result(const char *id, const char *request, bool ok, const char *message);

// ---- Chief (chief.md, "On the cable") ----
// chief.ready: Chief is there, and the light is lit. True when the Pro was set quiet, which the computer is told again. lines: a tile of Live is
// a line to its agent (live-talk.md), else it takes a note.
// overs: the computer says of each recording to Chief when it is over, and the Pro waits longer before it does so itself.
bool pro_app_chief_ready(bool lines, bool overs);
// chief.gone: Chief ended while the session goes on. The light is dim and still until the next chief.ready.
void pro_app_chief_gone(void);
// chief.keys: Live's order, at most POD_FAMILIAR_MAX ids.
void pro_app_chief_keys(const char *const ids[], int n);
// chief.news: the agents with something new for them, whole each time, at most POD_NEWS_MAX. Their tiles are green.
void pro_app_chief_news(const char *const ids[], int n);
// chief.list: one page of DECISIONS, `at` its first row's place among `total`. `mode`: what Chief does with them, by its name; NULL none told.
void pro_app_chief_list(int total, int at, const decision_t *rows, int n, const char *mode);
// chief.say: whether the clip is taken shows in what its first bytes are answered. Once more under the same id: `ends`.
// to: the agent that says it, on its line of Live and nowhere else; "" for Chief.
void pro_app_chief_say(uint32_t id, bool answer, const char *about, bool ends, const char *to);
// The clip's bytes as they are made. `total` is 0 until the last, which may be none. The count held of it, which is where the
// next ones start; -1: not taken, or over.
int pro_app_chief_audio(uint32_t id, uint32_t offset, uint32_t total, const uint8_t *pcm, unsigned bytes);
// At every tick of the cable's reader: starts a clip that has enough in hand, and gives the id of one that ended, once (0 none). *ok:
// it reached its end. *over: the talk is over by this, which goes behind that, or behind the end of the last recording on a line; else NULL.
uint32_t pro_app_chief_played(bool *ok, const char **over);
// chief.end: nothing is said to what he heard. renews: it was for him, and the 20 s begin anew. to: of their first turn on this agent's line that nothing was told of
// yet, or where they pressed its green key that it has nothing new; "" the light's.
void pro_app_chief_end(const char *to, bool renews);
// The computer's clock, in seconds since 1970.
void pro_app_wall(uint32_t epoch_s);
// chief.heard: the computer made out a word, or one more, in the recording that is open. over: it listened on and there was no
// more, so what they said is over, whatever hums in the room. hold: no word, but their sentence is not finished, and the pause begins anew.
void pro_app_chief_heard(bool over, bool hold);
// chief.sent: an agent took the person's words, for this decision ("" none), or on its own line, `to`.
void pro_app_chief_sent(const char *decision, const char *to);
// chief.over: the talk goes on at another Pro of theirs.
void pro_app_chief_over(void);
// chief.control volume: how loud Chief's words play from the next clip on, 0 to 100.
void pro_app_chief_volume(int percent);
// The session with Chief ended: its clip, a recording and a touch under way end with it. [restarted]: another Harness is there
// already, which knows nothing of a talk that was on.
void pro_app_chief_disconnect(bool restarted);

// ---- the computer locked and unlocked (`wake` and `glass` in the hello, #5553) ----
// A `wake` frame lights a dark screen quietly, on what it showed. A lit one stays as it is, with no count. Only inside a session.
void pro_app_host_wake(void);
// A `sleep` frame: the computer locked, so a lit glass goes dark, with no beep, as the button's hold darkens it; a dark
// one stays dark; a voice under way (a recording, or its start or send) keeps it lit, and it goes dark 1 min after the
// voice ends. Until the next `wake`, the session's end or a new session, a glass lit again goes dark after 1 min with
// no touch. Only inside a session.
void pro_app_host_sleep(void);

// ---- voice ----
enum { PRO_VOICE_OK = 0, PRO_VOICE_ERROR = 1 };
// The reply to the recording pro_cable_voice_begin started (a reply for another upload id is dropped).
// PRO_VOICE_OK: `text` is the agent id it was routed to ("" if none). pro_cable already sent voice.confirm when the
// daemon asked for one. PRO_VOICE_ERROR: `text` is the daemon's message ("" if none). Either ends the voice state.
// `upload_id`: the reply's (NULL: none named). One that names another recording than the one opened last is dropped:
// the cable holds the last turn's id until the next voice.begin goes out, and that turn's late reply must not end the next.
void pro_app_voice_result(int kind, const char *text, const char *upload_id);

// ---- machines ----
// The machine list as applied (after `machines.end` or a `machine.updated` that changed a row), only when it
// differs from the last one; count 0 with selected "" when the session ends. `selected` is never NULL.
void pro_app_machines(const cable_machine_t *rows, int count, const char *selected);

// ---- settings ----
// Put a brightness (0..255, what config_store keeps) on the panel. The caller stores it.
void pro_app_set_brightness(uint8_t level);

// ---- firmware update (pro_cable -> pro_app) ----
// The offer's "busy" decision and the updating flag in one step, atomic with respect to a voice start: false when a voice
// start or recording is open (decline the offer), else true with voice held off from now on. Pair a refusal that left
// nothing in flight with pro_app_end_update_gate (no screen, no notice).
bool pro_app_begin_update_gate(void);
void pro_app_end_update_gate(void);
// After fw_confirm_*: if this boot is the first of an update, say "Updated to X.Y.Z" once the cable is up.
void pro_app_note_update(void);
