// Pod's state: tabs, agents, per-agent state and recap. Pure C11: no drawing, no I/O, no ESP-IDF, and no
// clock (every time is passed in as now_ms). Fed by pro_app from the cable messages pro_cable parses.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "pod/decisions.h"
#include "cable/cable_types.h"   // ID_MAX, CABLE_NAME_MAX, SWARM_ID_MAX, cable_swarm_t, cable_tile_t, cable_app_t
#include "pod/needs.h"           // ht_needs_t, ht_need_texts_t: the Needs you rows

#define POD_APPS_MAX CABLE_APPS_MAX                 // 16
typedef cable_app_t pod_app_t;                      // { char id[16]; char name[24]; uint8_t count, waiting, working; }
// What the daemon lets the Pod do with an agent (`caps` on its `agent` row, letters s v f a): S see it, V talk to it,
// F open it, A answer its questions. An agent the daemon says nothing about can do all four, as on the round dial.
enum { POD_CAP_S = 1, POD_CAP_V = 2, POD_CAP_F = 4, POD_CAP_A = 8, POD_CAPS_ALL = 15 };

#define POD_FAMILIAR_MAX 100   // ids in Live's order: as many as one frame of the cable holds for sure
#define POD_NEWS_MAX POD_FAMILIAR_MAX
#define POD_PINS_MAX 32   // agents that the person pinned to the front of Live, there or not
// Agent records live in PSRAM. The Pro holds everybody's, of every app, so that a tap on an app of Live waits for nothing. The Max holds the one ring that it shows, and its
// build says so.
#ifndef POD_AGENTS_MAX
#define POD_AGENTS_MAX 250
#endif
_Static_assert(POD_AGENTS_MAX <= UINT8_MAX, "counts and places in the roster are bytes");
#define POD_TABS_MAX   24
#define POD_PANES_MAX  24
#define POD_LIB_AGE_MAX_S 1728000   // 20 days: older library ages all read as this
#define POD_RECAP_BYTES 2048
#define POD_RECAP_LINES 64   // the Recap screen joins them, so this is only a cap on sentences kept (2 KB holds ~50)

// Where the roster knows an agent from. An agent stays while any source still lists it.
enum { POD_SRC_TAB = 1, POD_SRC_LIBRARY = 2, POD_SRC_TAB_META = 4 };   // TAB_META: a tab lists it and the daemon described it (swarms `members`)

// POD_OFFLINE: the agent's machine is offline (known only from a tab's member metadata); it has no turn, no recap, no voice.
typedef enum { POD_IDLE, POD_WORKING, POD_ASKING, POD_DONE, POD_OFFLINE } pod_state_t;

// Room for a Vietnamese sentence or two (UTF-8, ~2 bytes a letter). POD_AGENTS_MAX of these live in PSRAM.
#define POD_ACTIVITY_BYTES 512
// The steps of the turn so far: the activity sentences (turn.activity's `action`) the agent has moved on from, newest
// first. The cable carries no tool, token or file counters, so these are the only "how far" the device can know.
// The footer's spinner word (turn.activity `text`, "Infusing..." with its dots dropped): its own field, so it and the
// progress sentence (`action`, in activity[]) never overwrite each other.
#define POD_VERB_BYTES 64
#define POD_STEPS_MAX  6
#define POD_STEP_BYTES 160

typedef struct {
    char id[ID_MAX], name[CABLE_NAME_MAX], engine[12], machine[CABLE_NAME_MAX];
    pod_state_t state;
    uint32_t since_ms, elapsed_s, event_ms;
    bool has_event;                      // event_ms is set (an agent with none takes any feed, wrap or not)
    char activity[POD_ACTIVITY_BYTES], question[320], recap[POD_RECAP_BYTES];
    char verb[POD_VERB_BYTES];
    char steps[POD_STEPS_MAX][POD_STEP_BYTES];   // this turn's tools and previous activity sentences, newest first (cut on a codepoint)
    uint16_t step_at_s[POD_STEPS_MAX];   // seconds into the turn each step arrived (steps[] order); 0xFFFF = unknown (no turn start seen)
    uint8_t step_count;
    int16_t step_total;                  // steps pushed this turn (not cut by the list's cap or by done), -1 when no turn.started was seen
    bool turn_started;                   // a turn.started began the current turn (step times are measured from since_ms)
    bool failed;                         // the last turn ended in turn.error; the next turn.started clears it (state stays IDLE)
    uint16_t turn;                       // counts this agent's turns: an unread entry names the one it was filed in
    int32_t tests_passed, tests_failed, commits;   // turn.stats of the last turn, -1 unknown; cleared by turn.started
    int32_t tokens_in, tokens_out;                 // same, from turn.stats tokensIn / tokensOut
    bool activity_cut;                   // the cable text was longer than activity[]: the view ends it with an ellipsis
    bool recap_cut;                      // the text ends mid-thought (the source was cut, or too long to keep): the view ends it with "..."
    uint8_t recap_lines;                 // recap[] holds that many NUL-terminated lines, back to back
    uint16_t line_at[POD_RECAP_LINES];   // byte offset of each line in recap[]
    bool seen;                           // re-sent since the last pod_model_agents_begin: on the latest agents.* list
    uint8_t ring_at;                     // its place on that list (read only while seen): an app's room keeps that order
    bool named;                          // the agents.* list in progress names it (pod_model_agents_name): it keeps its place
    bool recap_live;                     // the recap came from a live summary (not a restore)
    uint8_t src;                         // POD_SRC_*: agents.* (the window's tab) and/or player.library
    bool lib_seen;                       // re-sent since the last pod_model_library_begin
    int32_t age_s;                       // library: seconds since its last activity, -1 unknown (ranks the cap)
    // When the agent last had a task: its last turn event, question, or change into or out of working/asking. Opening or
    // following it on the Pod is none. (event_ms is no use for this: every library sweep restamps it.)
    uint32_t act_ms;
    bool has_act;
    // A message was just sent to it from the Pod (pod_model_sent): Working before the daemon says so, until a turn
    // event arrives, or Idle again after POD_SENT_WAIT_MS with none.
    bool sent;
    uint32_t sent_ms;
    // This turn plays the pet's second working scene (POD_SCENE_WORK_ALT, Claude's builder) instead of its first (the
    // chef): drawn once as the turn starts (pod_model_random), kept until it ends, so every screen shows the same one.
    bool work_alt;
    char host[16];                       // the app the agent lives in ("codex", "vscode", ...), "" or "harness" one of our own
    // POD_CAP_* granted (pod_model_agent_app, from its `agent` row, or its library row where that names an app); POD_CAPS_ALL when the
    // daemon sent no caps, and for every other agent that came from the library or a tab's members.
    bool live_question;
    uint8_t caps, live_order;   // frozen on entry to Live, 0 for new arrivals
    bool pinned;                // its key stands among the pinned ones, and has their bar: as of the last pod_live_arrange
    uint8_t live_was;           // where its key stood before they last changed places, from 1 on; 0 nowhere
} pod_agent_t;

typedef struct { int16_t x1, y1, x2, y2; } pod_rect_t;   // 0..1000

typedef struct {
    char id[SWARM_ID_MAX], name[CABLE_NAME_MAX];
    uint8_t panes, count;                // count: members listed (or the daemon's agent count when unknown)
    int16_t agent[POD_PANES_MAX];        // indices into agents[]; -1 = not in the roster (or not a driveable tile)
    pod_rect_t rect[POD_PANES_MAX];      // selected tab only: rect[k] is tile k
    bool has_rects, members_known;
    uint32_t member_hash[POD_PANES_MAX]; // FNV-1a of each member id (0 = unused): who is in some tab, for the cap
} pod_tab_t;

// The unread notifications: one per agent, newest first. `text` is the recap (the Inbox shows its first line, the banner two).
// token is the daemon's readToken (notif.replace only: a live summary carries none); "" = none.
#define POD_UNREAD_MAX  16
#define POD_UNREAD_TEXT 240
#define POD_TOKEN_MAX   64
#define POD_UNREAD_TTL_MS    (6u * 3600u * 1000u)   // an entry lives 6 h from receipt (the device's monotonic ms, uint32-wrap safe)
#define POD_BEEP_COALESCE_MS 30000                  // at most one beep per this long
typedef enum { POD_UNREAD_FINISHED, POD_UNREAD_FAILED } pod_unread_kind_t;
typedef struct {
    char agent[ID_MAX], name[CABLE_NAME_MAX], token[POD_TOKEN_MAX], text[POD_UNREAD_TEXT];
    bool ask;                            // filed by a question (not a finished turn): it goes when the question closes
    pod_unread_kind_t kind;              // FAILED when the agent's last turn ended in an error
    uint32_t at_ms;
    int32_t elapsed_s;                   // the turn's length, -1 unknown
    uint16_t turn;                       // the agent's turn it was filed in (pod_agent_t.turn)
} pod_unread_t;

// What the first screen tells a person while no session is up (pro_cable's, as the round dial's wordmark hint): no USB
// host on the cable, or a host no daemon has answered for 5 s.
typedef enum { POD_HINT_NONE, POD_HINT_NO_COMPUTER, POD_HINT_OPEN_APP } pod_link_hint_t;

// The computer's clock, from its `clock` frame: epoch_s (UTC) was true at the device's at_ms. pod_model_clock moves both on past a day,
// so the difference never wraps however long no frame comes.
typedef struct { bool set; uint32_t epoch_s, at_ms; } pod_wall_t;

enum { POD_LISTEN_MS = 20000 };   // a talk with Chief ends after this much silence

typedef struct {
    pod_agent_t agents[POD_AGENTS_MAX];
    uint8_t agent_count;
    pod_tab_t tabs[POD_TABS_MAX];
    uint8_t tab_count, selected;         // tabs holding no agent are left out; selected == tab_count: the window's tab is one of those
    bool linked;
    // Stable for this connection, including across the Mac's sleep and return.
    char familiar[POD_FAMILIAR_MAX][ID_MAX];
    char news[POD_NEWS_MAX][ID_MAX];     // the agents with something new for them, the newest first: their tiles on Live are green
    uint8_t news_count;
    char pins[POD_PINS_MAX][ID_MAX];     // the pinned agents, the first pinned first. One that is not there keeps its pin, and leaves no gap
    uint8_t pin_count;
    // Chief (docs/chief.md), as his light shows it.
    struct pod_chief {
        bool ready;                      // Chief is there: the light is lit, else grey and still (Live needs none of it)
        bool talk;                       // a talk is on, from its first tap or clip until it is over
        bool overs;                      // the computer says of each recording to Chief when it is over
        bool lines;                      // the computer knows voice notes (docs/live-talk.md): a key of Live records one or plays one. Else a note goes the old way
        char line[ID_MAX];               // the agent whose key of Live does something, or "" for a talk with Chief; once that is over, whose key it was last
        char sends[ID_MAX];              // Live: the agent whose pet sends their last words: they ended a note to it with something said
        uint32_t sends_at;               // since when: that is played once
        bool thinking;                   // the light waits for Chief's words
        bool speaking;                   // Chief's clip is playing
        bool gap;                        // … and waits for its next words: the light thinks
        bool recording;                  // the microphone is open, for Chief or for the agent in `direct`
        bool sending;                    // Live: the note is on its way to its agent
        char direct[ID_MAX];             // Live: whom the note goes to; "" for Chief
        uint32_t started;                // when the recording began
        uint32_t thinks_from;            // when the think did: a note may be recorded meanwhile
        uint32_t first_sound, last_sound;   // of the sound there is; 0 again once it was noise and is over
        uint32_t heard_at;               // since when a voice is in this recording, 0 none: its pause ends it, as no noise does
        uint32_t word_at;                // when the computer last made out a word in it, 0 never
        unsigned level;                  // how loud those words were
        uint32_t held_at;                // when the computer last held it open, as their sentence is not finished, 0 never
        uint32_t near_at, near_from;     // when a voice as near as theirs was last heard in it, 0 never; and since when
        bool noise;                      // there was a sound in it at least: as the 20 s end the computer looks for a word in it
        bool hushed;                     // the computer was told of a pause in what they say
        uint32_t said_at;                // when what they said ended, by a pause or a tap
        uint32_t ended_at, late_ms;      // Chief's words or a talk ended, or one began by itself: a finger that comes down so soon after was meant for what was before
        const char *shut_by;             // the microphone is shut for good, by a tap or the silence: without an answer the talk is over by that
        bool led;                        // they began the talk and nothing is heard yet
        bool pressed;                    // this recording began at a touch of theirs: whoever speaks in it is surely them
        bool fresh;                      // they pressed a green key: it waits for its clip
        uint32_t turn_at;                // when the last turn was: the 20 s run from here, over all recordings of a talk; of a note, their last word
        unsigned theirs;                 // how loud they mostly are, by words that were surely theirs, 0 not known
        struct { unsigned at[4]; uint8_t count; } louds;   // … how loud they were in the last ones, the newest last
        uint32_t listen_at;              // when the microphone opens for Chief, 0 never
        uint32_t over_at;                // when a talk ended at the open microphone: the light fades from here
        uint32_t sent_until;             // Live: a note has gone, and its tile stays where it is until then
        uint32_t sent_at;                // when a decision reached its agent: the green light
        bool gone;                       // the computer said that he is not there: it hears of each tap that finds him so
        uint32_t gone_at;                // when he went: the light turns grey
        uint32_t early_at;               // a tap on the light that he has not answered: it waits a little for one who is not there yet, or for the next as Harness starts again
        uint32_t refused_at;             // when a touch found nobody there: the small "no" of the light, or of the row `refused`
        char refused[DEC_ID_MAX];
        uint32_t asked_at;               // when a touch asked for one sentence: why he is not there
    } chief;
    decisions_t decisions;               // the screen left of the light
    pod_wall_t wall;
    pod_link_hint_t hint;                // the first screen draws it only while unlinked
    uint32_t revision;                   // bumped by every feed that changes something
    uint32_t clock_ms;                   // the newest now_ms seen (pod_model_clock); the stale rule reads it
    bool clock_set;
    pod_unread_t unread[POD_UNREAD_MAX];
    uint8_t unread_count;
    pod_app_t apps[POD_APPS_MAX];        // the last `apps` frame's list, in its order; rows past app_count are zero
    uint8_t app_count;
    char app_shown[CABLE_APP_ID_MAX];    // `shown`: the app whose ring the daemon sends ("" none)
    bool apps_switch;                    // the welcome listed `apps.switch`
    bool machine_view;                   // the last agents.end said view:"machine"
    // A Harness window is open: the last agents.end's tab was non-empty, OR the last swarms frame listed at least one
    // tab (while the view is an app's ring the daemon sends tab:"" but keeps sending the window's swarms).
    bool has_window;
    // The two inputs of has_window, the model's own: readers use has_window. swarm_n counts the items the swarms frame
    // listed, before the tabs with no agent are hidden.
    bool tab_open;
    uint8_t swarm_n;
    // The Needs you rows (the welcome said `needs`) and the two whole texts (it said `needsText` too). A real link drop
    // forgets them (pod_ui_link), and so does a welcome without them.
    ht_needs_t needs;
    ht_need_texts_t texts;
    bool needs_on, texts_on;
    uint8_t needs_lines;                 // the page's lines as the card view last laid it out, for the glue's clamp
    // Scratch of one call of a feed, too large for the reader's stack: the tabs of pod_model_swarms_meta, the news before of pod_model_news.
    pod_tab_t next_tabs[POD_TABS_MAX];
    char last_news[POD_NEWS_MAX][ID_MAX];
} pod_model_t;

// Copy src into dst[cap], cut on a UTF-8 codepoint boundary (always valid, always NUL-terminated); src may be dst.
void pod_copy_str(char *dst, size_t cap, const char *src);
// Cut a trailing partial UTF-8 codepoint off s (after an snprintf that truncated).
void pod_utf8_trim(char *s);

// The cable's texts, as both boards show them. pod_recap_preview: whitespace collapsed, whole UTF-8 characters, '?'
// for an invalid byte; with `plus` a trailing U+2026 becomes '+', as the sentence under the pet wants (R3), while a
// needs text keeps its "…" (#5498). pod_activity_text: the engine's word without its spinner dots (R2).
// pod_generic_label: a word that says nothing of the work, as "Processing".
void pod_recap_preview(char *dst, size_t cap, const char *src, bool plus);
void pod_activity_text(char *dst, size_t cap, const char *src);
bool pod_generic_label(const char *text);
// A board's tables of agent ids (busy, questions): POD_AGENTS_MAX slots of ID_MAX, "" a free one. pod_id_set_add drops
// the ids [m] no longer holds when the table is full, and says false when it still is.
bool pod_model_holds(const pod_model_t *m, const char *id);
bool pod_id_ok(const char *id);
int pod_id_set_find(const char (*set)[ID_MAX], const char *id);
bool pod_id_set_add(const pod_model_t *m, char (*set)[ID_MAX], const char *id);
void pod_id_set_remove(char (*set)[ID_MAX], const char *id);

void pod_model_reset(pod_model_t *);
// The random source a new turn draws its working scene from (pod_agent_t.work_alt): esp_random on the device (pro_app);
// NULL, the default, always the first scene (the host tests and goldens: the chef).
void pod_model_random(uint32_t (*rnd)(void));
// Interface addition: call at agents.begin; agents_end then drops every agent not re-sent since. A new one on a full
// roster may take the place of one the ring has not re-sent yet: name each of the list's ids first
// (pod_model_agents_name), then send the rows in the list's order, so it never takes the place of one the list names
// further on.
void pod_model_agents_begin(pod_model_t *);
void pod_model_agents_name(pod_model_t *, const char *id);
void pod_model_agent(pod_model_t *, const char *id, const char *name, const char *engine, const char *machine);
void pod_model_agents_end(pod_model_t *);
void pod_model_swarms(pod_model_t *, const cable_swarm_t *items, const char *const *agent_ids[],
                      const uint8_t agent_id_counts[], int n, const char *selected,
                      const cable_tile_t *tiles, int tile_count);
// The same with the daemon's member metadata: meta[i][k] describes agent_ids[i][k] (NULL: none, nothing changes). A member
// that no roster source lists and whose machine is offline joins the roster as POD_OFFLINE (source POD_SRC_TAB_META, which
// the agents.* and library sweeps leave alone) for as long as the tab still lists it.
typedef cable_swarm_member_meta_t pod_member_meta_t;
void pod_model_swarms_meta(pod_model_t *, const cable_swarm_t *items, const char *const *agent_ids[],
                           const uint8_t agent_id_counts[], int n, const char *selected,
                           const cable_tile_t *tiles, int tile_count, const pod_member_meta_t (*meta)[POD_PANES_MAX]);
// player.library is the second roster source: every session on every machine, so tabs other than the window's
// show their agents. A sweep is library_begin, one library_row per row of every page, library_end (which drops the
// LIBRARY source from agents the sweep did not see). A row adds the agent if absent, fills empty name / engine /
// machine, and applies `status` like pod_model_library_status. age_s is the row's ageSeconds (-1 unknown). `app`: the app it lives in, "" one of
// our own; agents.* knows better for what it lists. pod_model_library_row is the row of a computer that says no app, which leaves that and the caps.
// The roster holds POD_AGENTS_MAX agents. When it is full, a library-only agent is kept over another by: member of
// some tab or of another app, then working or asking, then most recent. A row that ranks below every library-only agent is not
// added; agents.* agents always make room, also over a window agent the ring in progress has not re-sent.
void pod_model_library_begin(pod_model_t *);
void pod_model_library_app_row(pod_model_t *, const char *id, const char *name, const char *engine, const char *machine,
                               const char *status, int32_t age_s, const char *app, uint8_t caps, uint32_t now_ms);
static inline void pod_model_library_row(pod_model_t *m, const char *id, const char *name, const char *engine, const char *machine,
                                         const char *status, int32_t age_s, uint32_t now_ms)
{
    pod_model_library_app_row(m, id, name, engine, machine, status, age_s, NULL, 0, now_ms);
}
void pod_model_library_end(pod_model_t *);
void pod_model_library_status(pod_model_t *, const char *id, const char *status, uint32_t now_ms);
// kind: started, activity (text = the progress sentence, the `action`), verb (text = the footer's spinner word),
// step (text = a tool the turn started, "Read · file.c"), done, error.
// An empty text never blanks the line it feeds.
void pod_model_turn(pod_model_t *, const char *id, const char *kind, const char *text, int elapsed_s, uint32_t now_ms);
// turn.stats: the last turn's test and commit counts (-1 leaves a field unknown). Unknown agents are ignored.
void pod_model_turn_stats(pod_model_t *, const char *id, int32_t passed, int32_t failed, int32_t commits, int32_t tokens_in, int32_t tokens_out);
void pod_model_question(pod_model_t *, const char *id, const char *text);
// Ends the stored question and its ask entry: an asking agent goes on Working, one whose turn moved on keeps its state.
void pod_model_question_close(pod_model_t *, const char *id);
void pod_model_recap(pod_model_t *, const char *id, const char *recap, bool restore);
// A drop ends every ask entry, and without needs every stored question too. It also forgets the apps, app_shown,
// apps_switch, machine_view and tab_open (the next session says them again); swarm_n stays with the tabs.
void pod_model_link(pod_model_t *, bool up);

// ---- apps ----
// Every setter here bumps revision only when a field a reader sees changed (an unchanged push costs no redraw).
// The whole list, replaced: n clamped to 0..POD_APPS_MAX (NULL apps: no rows), NULL shown: "".
void pod_model_apps(pod_model_t *, const pod_app_t *apps, int n, const char *shown);
void pod_model_apps_switch(pod_model_t *, bool on);
// From agents.end: view:"machine", and whether its tab was non-empty.
void pod_model_view(pod_model_t *, bool machine_view, bool tab_open);
// An agent's app and caps, from its `agent` row. Unknown id: ignored; NULL host: ""; caps & POD_CAPS_ALL.
void pod_model_agent_app(pod_model_t *, const char *id, const char *host, uint8_t caps);
const char *pod_host_name(const char *host);     // "ChatGPT" for codex; unknown, "" or NULL: "Terminal"
const char *pod_host_see_it(const char *host);   // "See it in ChatGPT": a literal, valid forever

const pod_agent_t *pod_model_find(const pod_model_t *, const char *id);
// The swarms frame names `id` as a member of tab `tab` (0..tab_count-1): one of the tab's member_hash, whether the
// roster placed it (agent[]) or not (a member the frame named before the roster held it, or the selected tab's member
// with no tile). False for an empty id or a tab out of range.
bool pod_model_tab_names(const pod_model_t *, int tab, const char *id);
// A message (a voice recording) was delivered to the agent: show it Working now, as the turn it starts will. Until a turn
// event arrives a sweep's idle or finished does not undo it; with none in POD_SENT_WAIT_MS it shows Idle again.
#define POD_SENT_WAIT_MS 30000u
void pod_model_sent(pod_model_t *, const char *id, uint32_t now_ms);
int pod_model_working(const pod_model_t *, const pod_agent_t *out[], int max);
// The state to show: the agent's own, except that a Working only the Pod's own send put there goes Idle when no turn
// event followed within POD_SENT_WAIT_MS. A real turn stays Working until done, error, a library status that says
// otherwise, or the link drops (owner decision, port inventory 7.1: no 25 s expiry). pod_model_eff is that at the model's clock and is what every reader uses (the working
// list, the tab counts and tints, the rows, the recap rule, the cap's ranking); pod_model_state names the instant.
// With needs on, the agent is POD_ASKING exactly while pod_model_asks is not NULL: a library status `question` alone has
// no words and reads as POD_WORKING, as it is mid-turn (Q1). Without needs, an agent with a stored question is
// POD_ASKING until the daemon closes it or the link drops, whatever its turn did since.
pod_state_t pod_model_state(const pod_model_t *, const pod_agent_t *, uint32_t now_ms);
pod_state_t pod_model_eff(const pod_model_t *, const pod_agent_t *);
// The one who-asks, read by the face, tap-to-talk, the voice gate, Notices and Home. With needs on: the line of the
// agent's newest wait or pane row (a card never asks), else its stored question's words (a pane question's `question`
// frame), else NULL. Without: its stored question until the daemon closes it or the link drops, else "" while a status
// alone says POD_ASKING, else NULL.
const char *pod_model_asks(const pod_model_t *, const pod_agent_t *);
// A `clock` frame: epoch_s is true at now_ms.
void pod_model_wall(pod_model_t *, uint32_t epoch_s, uint32_t now_ms);
// Advance the model's clock (never backwards), and the computer's and the Needs you rows' ages with it. Feeds
// that carry now_ms do it themselves; the renderer calls it.
void pod_model_clock(pod_model_t *, uint32_t now_ms);

// ---- unread notifications ----
// A new notification for the agent: replaces its entry and moves it to the top; at POD_UNREAD_MAX the oldest goes.
// `text` is cut on a codepoint; name may be "". elapsed_s -1 = unknown.
void pod_model_unread_add(pod_model_t *, const char *agent, const char *name, const char *text, int32_t elapsed_s, uint32_t now_ms);
// The whole list at once (notif.replace): clear, then append in the order given (first = newest). One per agent, at most
// POD_UNREAD_MAX; an append past that or for an agent already listed is dropped.
void pod_model_unread_clear(pod_model_t *);
void pod_model_unread_append(pod_model_t *, const char *agent, const char *name, const char *token, const char *text, uint32_t now_ms);
// Read elsewhere (notif.seen): drop the agent's entry. With a token, only an entry that has that token or none. True if dropped.
bool pod_model_unread_seen(pod_model_t *, const char *agent, const char *token);
// Read here (the Max's screens).
bool pod_model_unread_read(pod_model_t *, const char *agent);
const pod_unread_t *pod_model_unread_find(const pod_model_t *, const char *agent);
// Whether the turn the agent's screens show failed: its flag, or an unread FAILED entry filed in this same turn. An entry
// of an earlier turn stays Failed in the Notices until read, but a later turn's recap is not drawn failed for it (#5493).
bool pod_model_turn_failed(const pod_model_t *, const pod_agent_t *);
// The recap as a Notices entry holds it: its lines joined with one space, empty lines skipped, cut to cap on a
// character. "" for a NULL agent or no lines; nothing written when cap is 0.
void pod_model_recap_joined(const pod_agent_t *a, char *out, size_t cap);

// ---- Needs you rows ----
// Every welcome, the keepalive too: needs off forgets the rows, text off (or needs off) the two text slots. Needs coming
// on ends every stored question an agent's turn has moved past (kept without needs), with its ask entry.
void pod_model_needs_on(pod_model_t *, bool on, bool text);
// A `needs` frame (ht_needs_replace); ignored while needs is off. True: a row rings.
bool pod_model_needs(pod_model_t *, const ht_need_t *rows, int count, uint32_t now_ms);
// The agent holds a row, a proceeding card too: Notices lists the row and hides the agent's unread entry.
bool pod_model_holds_row(const pod_model_t *, const char *agent_id);
// Who a row names, for its card and its Notices line: the row's name, else its held agent's, else its agent id; the
// row's engine, else its held agent's, else "". Never NULL; valid while the row and the roster are.
void pod_model_need_who(const pod_model_t *, const ht_need_t *row, const char **name, const char **engine);
// The entry of a question that was just asked (the toast needs one): like pod_model_unread_add, marked `ask`.
void pod_model_unread_ask(pod_model_t *, const char *agent, const char *name, const char *text, uint32_t now_ms);

// "now", "3m", "1h", "2d" for an age in seconds (pod_shared.c), at most "99d": never more than 3 characters.
enum { POD_AGE_DAYS_MAX = 99 };
void pod_fmt_age(char *out, size_t n, uint32_t secs);
// The ms until pod_fmt_age's words for an age of age_ms next change: its next whole minute, hour or day; a day past 99
// days (they never change; a finite wake). The one turnover every age on the glass redraws at.
uint32_t pod_age_next_ms(uint64_t age_ms);
// What an agent waits for the person with, NULL nothing.
const ht_need_t *pod_home_request(const pod_model_t *, const pod_agent_t *);
// It has a tile on Live: its computer is there, and it is no bare terminal.
bool pod_home_key(const pod_model_t *, const pod_agent_t *);
int pod_home_keys(const pod_model_t *);
void pod_live_arrange(pod_model_t *m);
bool pod_is_pinned(const pod_model_t *m, const char *id);
// Pins that agent behind the others, or unpins it. Where all places are taken the oldest pin whose agent has no key makes room; false: each of them has one, and nothing changed.
bool pod_pin(pod_model_t *m, const char *id);
// Words that were surely theirs, so loud: a note that they ended themselves, or what they said to Chief. They are mostly as loud as the louder part of the last four, .7 of the way
// from the softest on, as the computer has it (chiefPro.ts): one soft "Yes." makes nobody farther off near, and one shout does not make themselves far.
void pod_chief_was(struct pod_chief *, unsigned level);
// Whether that agent's key does something: it records, waits for its clip or plays it.
bool pod_on_line(const pod_model_t *m, const char *id);
// It has a tile on Live, in some filter: a plain terminal has none.
bool pod_has_tile(const pod_model_t *m, const char *id);
bool pod_has_news(const pod_model_t *m, const char *id);
// Its key is green: it has something for them. Which those are the computer tells; where it does not know lines, they are who asks.
bool pod_is_green(const pod_model_t *m, const pod_agent_t *);
// The agents with news, whole each time.
void pod_model_news(pod_model_t *m, const char *const ids[], int n);
// Somebody talks there: they, in a note to it, or that agent in its clip.
bool pod_talks_on(const pod_model_t *m, const char *id);
// They pressed its green key, and it has not begun to speak yet.
bool pod_is_awaited(const pod_model_t *m, const char *id);
// A tab's agents in pane order, skipping unknown slots; at most max; 0 for a tab out of range.
int pod_model_tab_agents(const pod_model_t *, int tab, const pod_agent_t *out[], int max);
