// The Max's feed: the cable's callbacks (pro_app_api.h) into the Pod model, the list the Overview shows and each
// agent's state there. Pure C11: no lock, no I/O, no ESP-IDF; every time is the caller's now_ms. max_app.c calls it
// under its lock.
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

#include "max_talk.h"
#include "pod/pod_card.h"
#include "pod/pod_model.h"
#include "pro_app_api.h"

// The Overview's order by need (spec section 4): these values ARE the order.
typedef enum { MAX_STATE_NEEDS, MAX_STATE_WORKING, MAX_STATE_FAILED, MAX_STATE_DONE, MAX_STATE_RESTING,
               MAX_STATE_OFFLINE } max_state_t;
// NEEDS: pod_model_eff == POD_ASKING; WORKING; FAILED: POD_IDLE with a->failed; DONE; RESTING: POD_IDLE; OFFLINE.
max_state_t max_state_of(const pod_model_t *m, const pod_agent_t *a);

// The one pill over any linked screen (C4), the Pro's notice: an update's words, the daemon's toast (pro_app_toast,
// #5364), or an action's "Not sent" (max_feed_notice, #5475). A newer one takes the pill.
#define MAX_NOTICE_MS 3000u   // pod_ui_notice(_bad)'s 3 s
typedef enum { MAX_NOTICE_UPDATE, MAX_NOTICE_TOAST, MAX_NOTICE_SAID } max_notice_kind_t;
typedef struct {
    max_notice_kind_t kind;           // a link drop ends a toast and a said one; an update's stays for the relink
    char text[80];                    // "": none (pod_glue.h's notice[80])
    bool bad;                         // the update's failure: drawn in FAIL
    uint32_t ms;                      // shown from; ends at + MAX_NOTICE_MS
} max_notice_t;

// An update over the cable (spec M5; pro_app.c:1185-1255). Only the Pro's words.
#define MAX_UPDATE_FAILED "Update failed \xc2\xb7 trying again later"   // pro_app.c fw_update_ui_failed
#define MAX_UPDATED_FMT "Updated to %s"                                  // pro_app.c show_updated
#define MAX_UPDATE_BACKED_OUT "Updating"                                 // pro_app.c block_reason
typedef struct {
    bool held;                        // voice held off: the gate raises it, the screen keeps it
    bool on;                          // the update screen owns the glass
    char to[32];                      // the new version (esp_app_desc_t.version's size), cut to fit
    int pct;                          // 0..100
    bool restarting;
    char updated[24];                 // a confirmed update's version until a linked tick shows it; "": none (s_updated)
} max_update_t;

#define MAX_PER_PAGE 3
#define MAX_APPS_PER_PAGE 6   // the Apps page's cards (frame 09)
#define MAX_APPS_PAGES_MAX ((POD_APPS_MAX + MAX_APPS_PER_PAGE - 1) / MAX_APPS_PER_PAGE)   // 3
typedef enum { MAX_SCREEN_UNLINKED, MAX_SCREEN_EMPTY, MAX_SCREEN_OVERVIEW, MAX_SCREEN_AGENT, MAX_SCREEN_TALK,
               MAX_SCREEN_CARD, MAX_SCREEN_UPDATE, MAX_SCREEN_APPS,
               MAX_SCREEN_TABS } max_screen_kind_t;   // TABS: Choose a tab, Tim's tabs between Apps and the Overview
// What max_view draws: filled by max_feed_screen (M4), or by hand in the view tests.
// AGENT: cell[0]/cell_state[0] is the agent shown (cells == 1); app_id and app_name as the Overview's (the app column's
// icon and name, whose tap is Back).
// CARD reads model->needs (page, index, total, again, sending, line), model->texts and talk (its notice, decision 10);
// TALK with talk->reply[0] is a card's Reply. UPDATE reads only update.
// APPS reads the app cards and the toast alone; TABS the tab cards and the toast.
typedef struct {
    max_screen_kind_t kind;
    const pod_model_t *model;                     // for pod_model_asks and the agents' words
    const char *app_id;                           // the app column's icon (max_app_icon); POD_APP_HARNESS for Harness
    const char *app_name;                         // the shown row's name, or "Tim" (the Desktop app), or its picked tab's
    bool column_tabs;                             // OVERVIEW, EMPTY: the column names a picked tab of 2+: its tap opens
                                                  // the tab picker, not Apps
    int agents;                                   // the list's length: "N agents"
    int working;                                  // OVERVIEW: the listed agents working now: "N working"; 0, no line
    const pod_agent_t *cell[MAX_PER_PAGE]; max_state_t cell_state[MAX_PER_PAGE]; int cells;
    const char *why;                              // AGENT: why its agent cannot talk (max_feed_why_not_talk), NULL when it can
    const max_talk_t *talk;                       // AGENT: the notice; TALK: the whole frame (its agent may have left the list)
    int waiting;                                  // OVERVIEW, EMPTY: the bell's count, the waiting rows (ht_needs_waiting)
                                                  // and the unread entries of listed agents that hold no row and do not
                                                  // need you (decision 7); 0: no bell
    const ht_need_t *toast;                       // the toast's row over OVERVIEW, EMPTY, AGENT, TALK and APPS; NULL:
                                                  // none
    const ht_need_t *cell_need[MAX_PER_PAGE];     // OVERVIEW: the row cell i's tap opens (max_feed_cell_need); NULL:
                                                  // its agent's page, as in M2
    const max_update_t *update;                   // UPDATE: the whole frame
    const char *notice;                           // the feed's notice over a linked screen while it lasts; NULL: none
    bool notice_bad;                              // its bad
    int16_t recap_scroll;                         // AGENT: the recap's first row on the glass; the view clamps it
    const pod_app_t *app_card[MAX_APPS_PER_PAGE]; // APPS: this page's cards, in pod_apps_cards' order
    int app_cards;
    int app_shown_card;                           // APPS: the Shown card's index on this page, -1 for none
    const pod_tab_t *tab_card[MAX_APPS_PER_PAGE]; // TABS: this page's cards, in the swarms frame's order
    int tab_cards;
    int tab_shown_card;                           // TABS: the tab the Overview lists (else the frame's selected), -1 none
    int tab_agents[MAX_APPS_PER_PAGE];            // TABS: each card's "N agents" (the frame's members, or its count)
    int tab_working[MAX_APPS_PER_PAGE];           //       and "N working" (its members the model holds, working)
} max_screen_t;

typedef struct {
    pod_model_t *model;                           // the caller's (PSRAM on the device)
    char order[POD_AGENTS_MAX][ID_MAX];           // the last agents.end's ids, in the daemon's order
    uint8_t order_n;
    int page;
    char busy[POD_AGENTS_MAX][ID_MAX];            // agents in a live turn ("" a free slot): the Pro's s_busy
    char quest[POD_AGENTS_MAX][ID_MAX];           // agents with an open question ("" a free slot)
    char quest_req[POD_AGENTS_MAX][64];           // its request id by quest's slot, for question.close ("" unknown)
    ht_need_t need_rows[HT_NEEDS_MAX];            // a needs frame's rows, cleaned: too big for the cable_link stack
    // The library sweep (spec "State on connect"): pro_app.c's request state and pod_glue.c's walk in one.
    struct {
        bool restart;                             // a link-up or a newly listed agent: a sweep is due at once
        bool active;                              // pages are being asked for in turn
        bool ask;                                 // the next page is due at once (a sweep began or a page advanced)
        bool pending;                             // a request is out, unanswered
        int offset;                               // the offset asked for next
        int last_next;                            // the offset after the last page taken: one that does not advance ends it
        uint32_t started_ms, asked_ms, try_ms;    // the sweep's start, the last request, the last failed send
        uint32_t request;                         // the latest player.library.get's id
    } sweep;
    max_talk_t talk;                              // Talk is up while talk.phase != MAX_TALK_IDLE
    pod_card_t card;                              // pod_card.c runs it; zeroed by max_feed_init
    bool finger, touched;                         // a finger is down; a touch since boot (the guard's quiet)
    uint32_t last_touch_ms;
    bool dropped;                                 // the contact under way reaches nothing (its DOWN in dead time or on
                                                  // the update screen, that screen coming up, or res.drop)
    int16_t drag_from;                            // the page's scroll when the drag began
    char toast[16];                               // the toast's row ("" none) and its start
    uint32_t toast_ms;
    bool chimed;                                  // a chime was due before, at chime_ms (POD_BEEP_COALESCE_MS)
    uint32_t chime_ms;
    char need_text[HT_NEEDS_TEXT_BYTES];          // a whole text, cleaned: too big for the cable_link stack
    bool page_open;                               // an agent's page (or Talk over it) is up
    char page_agent[ID_MAX];
    char frozen[POD_AGENTS_MAX][ID_MAX];          // the Overview's order when the page opened (spec section 3)
    uint8_t frozen_n;
    char focus_pending[ID_MAX];                   // the computer's focus on an agent not held yet ("" none) and when
    uint32_t focus_pending_ms;
    max_update_t update;
    max_notice_t notice;
    char toast_wait[80];                          // the daemon's toast held behind the card or Talk ("" none), and
    uint32_t toast_wait_ms;                       // when it came (max_feed_toast)
    int16_t recap_scroll;                         // the page's recap: its first row on the glass (frame 07)
    int16_t recap_from;                           // the recap's scroll when the drag began
    bool apps_open;                               // the Apps page is up (frame 09)
    int apps_page;                                // its page of cards; max_feed_screen clamps it
    // The last swarms frame (#5922), kept as the Pro's pod_glue.c keeps it: the model's tabs hold roster indices, so
    // they are built again from it whenever the roster changes. ~36 KB: PSRAM on the device (max_app.c's s_feed).
    struct {
        cable_swarm_t item[SWARMS_MAX];
        uint8_t n;
        uint8_t ids_n[SWARMS_MAX];                // item i's agentIds (0: none, an older daemon or a cut frame)
        char ids[SWARMS_MAX][SWARM_MEMBERS_MAX][ID_MAX];
        const char *id_of[SWARMS_MAX][SWARM_MEMBERS_MAX];   // pod_model_swarms' view of ids
        const char *const *list[SWARMS_MAX];
        char selected[SWARM_ID_MAX];
        cable_tile_t tile[SWARM_TILES_MAX];
        uint8_t tile_n;
    } swarms;
    char tab[SWARM_ID_MAX];                       // the tab the Overview lists while Tim is shown, by id ("" none: the
                                                  // daemon's list)
    bool tabs_open;                               // the tab picker is up
    int tabs_page;                                // its page of cards; max_feed_screen clamps it
} max_feed_t;

void max_feed_init(max_feed_t *f, pod_model_t *m);          // pod_model_reset
void max_feed_link(max_feed_t *f, bool up);
void max_feed_relink(max_feed_t *f);
void max_feed_link_hint(max_feed_t *f, pod_link_hint_t hint);
void max_feed_agents(max_feed_t *f, const pro_agent_row_t *rows, int n, bool machine_view, bool tab_open, uint32_t now_ms);
void max_feed_apps(max_feed_t *f, const cable_app_t *rows, int n, const char *shown);
void max_feed_apps_switch(max_feed_t *f, bool on);
void max_feed_turn(max_feed_t *f, const char *id, const char *kind, const char *text, int elapsed_s, uint32_t now_ms);
void max_feed_turn_stats(max_feed_t *f, const char *id, int passed, int failed, int commits, int tokens_in, int tokens_out);
// A live turn whose tier is not silent files an unread entry (the bell's), read at once when its page is on the glass;
// never a toast or a chime on the Max (frame 08). A restore files nothing.
void max_feed_summary(max_feed_t *f, const char *id, const char *text, const char *recap, const char *full, bool restore,
                      pod_tier_t tier, uint32_t now_ms);
void max_feed_question(max_feed_t *f, const char *id, const char *request, const char *text);
void max_feed_question_close(max_feed_t *f, const char *id, const char *request);
// off: the card closes with the rows. ignore: the welcome names needsIgnore, so Dismiss drops the row (#5921).
void max_feed_needs_on(max_feed_t *f, bool needs, bool text, bool ignore);
bool max_feed_needs(max_feed_t *f, const ht_need_t *rows, int count, uint32_t now_ms);  // true: a row rings

// The Needs you card (spec Part (b)): pod_card.c's state machine, with the Max's toast, bell and chime.
// The card on the glass: whole texts, touches, the take and the next edge.
void max_feed_needs_text(max_feed_t *f, const char *id, const char *text);   // cleaned as max_feed_needs' rows
void max_feed_touch(max_feed_t *f, bool down, uint32_t now_ms);   // every DOWN and every lift
// The Clarify's 80 s, the toast's and the notice's ends, "Updated to" on a linked screen, then the take, then a daemon's
// toast that waited (max_feed_toast); true: the glass changed.
bool max_feed_card_tick(max_feed_t *f, uint32_t now_ms);
int max_feed_text_asks(max_feed_t *f, uint32_t now_ms, char out[2][16]);   // the needs.text ids to send now
// ms to the card's next edge, or the toast's or the notice's end
uint32_t max_feed_edge(const max_feed_t *f, uint32_t now_ms);
// The ring: the chime, and the bell, the toast and a needing cell that open the card (none under a voice).
// true: due now (muted or not); unconfirmed: this boot runs a new image not confirmed yet (fw_update_unconfirmed)
bool max_feed_chime(max_feed_t *f, bool rang, bool updating, bool unconfirmed, uint32_t now_ms);
// The bell: the newest waiting row's card; with none, the newest counted entry's page, and the entry read. False:
// neither, or a voice in the way.
bool max_feed_bell(max_feed_t *f, uint32_t now_ms);
bool max_feed_toast_open(max_feed_t *f, const char *row, uint32_t now_ms);   // false: the row went
// The row a cell that needs you opens (decision 11): ht_needs_of's, else the agent's newest row that waits on the
// person; NULL: none, or needs off.
const ht_need_t *max_feed_cell_need(const pod_model_t *m, const pod_agent_t *a);
bool max_feed_cell_open(max_feed_t *f, const char *row, uint32_t now_ms);   // false: the row went or proceeds
// The card's taps, k/N, the letter's drag and Clarify (NEED_REPLY goes through max_feed_reply, TALK through
// max_feed_talk_tap).
bool max_feed_card_act(max_feed_t *f, pod_action_t action, const char *row, uint32_t now_ms, pod_out_t *out);
// The card's < (#5921): the card is set aside, as the old ✕ did, and the Apps page opens over what was under it,
// an agent's page closing first. False, nothing changed: no card, its dead time, or a frame drawn for another page.
bool max_feed_card_back(max_feed_t *f, const char *row, uint32_t now_ms);
// A menu row's choice (#5326), refused as max_feed_card_act refuses: picked, nothing sent. True: the glass changed.
bool max_feed_card_pick(max_feed_t *f, const char *row, int opt, uint32_t now_ms);
// Its Send went out (the next list answers it), or did not (the link too busy): nothing on its way, its pick kept.
void max_feed_pick_sent(max_feed_t *f, const char *row, bool went);
bool max_feed_card_turn(max_feed_t *f, int delta, uint32_t now_ms);           // +1: finger left
// `lines`: the letter's lines as last drawn; the window is the one the card's line leaves at now_ms.
bool max_feed_card_drag(max_feed_t *f, const char *row, bool first, int travel, int lines, uint32_t now_ms);
// The card's line on its page (decision 10): the daemon's, else for its 3 s the notice of a Talk that was this row's
// Reply (talk->reply names the row until the next max_talk_start), never a page Talk's; NULL: none, and the letter has
// the whole window. The view draws by it and the drag clamps by it. Inline: the view links no max_feed.c.
static inline const char *max_feed_card_line(const ht_needs_t *n, const ht_need_t *page, const max_talk_t *talk,
                                             uint32_t now_ms)
{
    if (!strcmp(n->line_id, page->id)) return n->line;
    return talk && !strcmp(talk->reply, page->id) ? max_talk_notice_now(talk, now_ms) : NULL;
}
bool max_feed_clarify(max_feed_t *f, const char *row, const char *agent, const char *request, uint32_t now_ms);
void max_feed_clarify_unsent(max_feed_t *f, const char *row, const char *request);
void max_feed_clarify_result(max_feed_t *f, const char *id, const char *request, bool ok, const char *message,
                             uint32_t now_ms);
// A card's Reply through Talk (the app calls these instead of max_talk_begun/_tap/_tick/_result; max_talk_start stays
// the page's).
max_talk_do_t max_feed_reply(max_feed_t *f, const char *row, bool voice_open, uint32_t now_ms);
void max_feed_talk_begun(max_feed_t *f, bool voice_open, uint32_t now_ms);
max_talk_do_t max_feed_talk_tap(max_feed_t *f, bool on_close, bool start_pending, uint32_t now_ms);
max_talk_do_t max_feed_talk_tick(max_feed_t *f, const max_voice_t *v, uint32_t now_ms);
void max_feed_voice_result(max_feed_t *f, bool voice_was_open, bool ok, const char *text, uint32_t now_ms);

// An update over the cable (sys/fw_update.c's hooks and pro_app_begin/_end_update_gate, through max_app.c). The gate
// raises the hold first, then asks `voice_busy` (pro_voice_open() || pro_voice_start_pending()); busy: false, the hold
// back to whether the screen is on.
bool max_feed_update_gate(max_feed_t *f, bool (*voice_busy)(void));
void max_feed_update_end_gate(max_feed_t *f);                        // held down unless the screen is on
void max_feed_update_begin(max_feed_t *f, const char *to);           // the screen at 0 % (the `from` is not drawn)
void max_feed_update_pct(max_feed_t *f, int pct);                    // clamped to 0..100
void max_feed_update_restarting(max_feed_t *f, const char *to);      // 100 %, restarting
void max_feed_update_failed(max_feed_t *f, uint32_t now_ms);         // the screen under it, the failure notice
void max_feed_update_confirmed(max_feed_t *f, const char *version);  // pro_app_note_update: waits for a linked tick
void max_feed_talk_backed_out(max_feed_t *f, uint32_t now_ms);       // a start that met the hold

// The daemon's toast (pro_app_toast, the Pro's pod_ui_toast): the notice at once, never Talk's (no voice failure),
// unless the card or Talk (its voice, or a Reply's) is up. Then it waits in one slot, a newer toast replacing it, and
// max_feed_card_tick shows it once neither is; one that waited longer than PRO_TOAST_WAIT_MS is dropped. One in the pill
// ends when the card or Talk comes up. A link drop forgets it.
void max_feed_toast(max_feed_t *f, const char *text, uint32_t now_ms);
// A person's action the link was too busy to take (#5475): its words in the pill at once for MAX_NOTICE_MS, over the
// card and Talk too, as the Pro's pod_ui_notice. A link drop ends it.
void max_feed_notice(max_feed_t *f, const char *text, uint32_t now_ms);

// The Overview's list: by need (max_state_t), ties in the daemon's order; a picked tab's agents while Tim is shown, ties
// in the tab's order (#5922). At most `max` agents.
int max_feed_list(const max_feed_t *f, const pod_agent_t *out[], int max);
int max_feed_pages(const max_feed_t *f);                    // ceil(list / 3); 0 for none
bool max_feed_turn_page(max_feed_t *f, int delta);          // +1 next, -1 previous; false (no change) past either end
// UPDATE while its screen is on, over everything; UNLINKED; TALK while Talk is up; CARD while the card is up and not
// replying; APPS or TABS while it is open; AGENT while the page is open on a listed agent (one no longer listed closes
// it: the glass moved); else M1's EMPTY or OVERVIEW. Clamps f->page to the list and f->apps_page and f->tabs_page to the
// cards first. A linked screen carries the notice while it lasts.
void max_feed_screen(max_feed_t *f, max_screen_t *out);
// The screen's name for the alive line (#5906): a fixed word, never content. The agent page of a done agent is
// "recap", every other agent page "agent" (a resting or failed one's too, though it draws the same recap box,
// max_view.c page_settled), a Needs you card "need", as the Pro's frames line names them.
const char *max_screen_name(const max_screen_t *s);

// The Apps page (frame 09): pod_apps_cards' cards, six a page. Back (max_feed_back) closes it onto the Overview's page
// as it was; so do a link drop, an agent's page opening and the card taking the glass.
bool max_feed_apps_open(max_feed_t *f);            // on page 0 over OVERVIEW or EMPTY; false (no change) otherwise
bool max_feed_apps_turn(max_feed_t *f, int dir);   // +1 next (finger left); false (no change) past either end
// A card's pick, `id` its app: closes onto the Overview's page 0; false when Apps is not open. Tim (POD_APP_HARNESS)
// opens the tab picker with 2+ tabs, and with one picks it; any other app drops the tab picked (#5922).
bool max_feed_apps_pick(max_feed_t *f, const char *id);
int max_feed_apps_pages(const max_feed_t *f);      // ceil(cards / 6); 0 for none

// Choose a tab (#5922): Tim's tabs from the swarms frame, Apps' style, six a page. A pick lists that tab's agents
// (pod_model_tab_agents, as the Pro's POD_A_ENTER_TAB) on the device alone, followed by id while Tim is shown; a frame
// without it drops it. Back (max_feed_back) goes to Apps; a link drop, an agent's page and the card close it as Apps.
// Every swarms frame, as pro_app_swarms gives it: kept, and the model's tabs built from it.
void max_feed_swarms(max_feed_t *f, const cable_swarm_t *items, int n, const cable_swarm_members_t *members,
                     const char *selected, const cable_tile_t *tiles, int tile_n);
bool max_feed_tabs_open(max_feed_t *f);            // the column of a picked tab of 2+, over OVERVIEW or EMPTY
bool max_feed_tabs_turn(max_feed_t *f, int dir);   // +1 next (finger left); false (no change) past either end
bool max_feed_tabs_pick(max_feed_t *f, const char *id);   // the Overview's page 0 of that tab; false: closed, or it went
int max_feed_tabs_pages(const max_feed_t *f);      // ceil(tabs / 6); 0 for none

// The agent page (spec section 3). While it is open the page walks the Overview's order as it was when the page opened,
// minus the agents no longer listed, then the agents listed since, by need.
bool max_feed_open(max_feed_t *f, const char *id);        // a listed agent's page; false (no change) otherwise or during Talk
// The computer's focus moved to an agent (cable `focus`, #5959): its page, from the Overview or another page, as the
// Pro's pod_ui_focus. Dropped while the person drives (a finger down, or a touch within MAX_FOLLOW_QUIET_MS), under a
// card, Talk or the update, and while unlinked. An agent outside a tab picked on the Max drops the pick: the computer's
// focus wins. One the model does not hold yet is kept for MAX_FOLLOW_PENDING_MS and opened when a list brings it.
// Nothing goes back to the computer. True when the page moved.
#define MAX_FOLLOW_QUIET_MS 4000     // the Pro's POD_FOLLOW_QUIET_MS
#define MAX_FOLLOW_PENDING_MS 5000   // the Pro's POD_FOLLOW_PENDING_MS
bool max_feed_focus(max_feed_t *f, const char *id, uint32_t now_ms);
void max_feed_back(max_feed_t *f);                         // the Overview on the page holding page_agent; frozen dropped
const char *max_feed_step(max_feed_t *f, int dir);         // +1 next (finger left), -1 previous, wrapping; the new id,
                                                           // NULL with one agent, no page or Talk up
// A swipe, by the frame drawn at its touch-down (page_drawn: an agent's page): a page's steps (max_feed_step), an
// Overview's turns its page (max_feed_turn_page). True when it moved: the page to f->page_agent, or the Overview to
// f->page.
bool max_feed_swipe(max_feed_t *f, bool page_drawn, int dir);
// A drag on a settled page's recap box (frame 07): the scroll is recap_from + travel / MAX_RECAP_PITCH (px, a finger
// moving up is positive), in whole rows, held to 0..max(rows - MAX_RECAP_ROWS, 0); `rows` is the recap's rows as last
// drawn, and `first` records recap_from. False (no change) when `agent` is not the open page's or the scroll stays.
bool max_feed_recap_drag(max_feed_t *f, const char *agent, bool first, int travel, int rows);
#define MAX_RECAP_PITCH 54   // the recap's rows, as max_view draws them: 54 px apart, five in the box (#5975)
#define MAX_RECAP_ROWS 5
const char *max_feed_why_not_talk(const max_feed_t *f, const pod_agent_t *a);   // a literal, or NULL

#define MAX_SWEEP_MS 30000u        // a sweep at link-up and every 30 s from its start; one running longer starts over (POD_SWEEP_MS)
#define MAX_SWEEP_STALL_MS 3000u   // a request nobody answered is asked again (pro_app.c SWEEP_STALL_MS)
#define MAX_SWEEP_RETRY_MS 1000u   // a request that could not go out is tried again (pro_app.c SWEEP_RETRY_MS)
// True with the offset and a new request id (counting up from 1) when a player.library.get is due now.
bool max_feed_library_due(max_feed_t *f, uint32_t now_ms, int *offset, uint32_t *request);
void max_feed_library_sent(max_feed_t *f, bool sent, uint32_t now_ms);   // pro_cable_request_library's result
// A page: each row's status to an agent the model already holds (pod_model_library_status; never _library_row, so a
// row adds no agent); the sweep moves to offset + count, or ends when count <= 0, offset + count >= total, or the page
// does not advance (pod_glue.c:882-902).
void max_feed_library(max_feed_t *f, const pro_library_row_t *rows, int count, int offset, int total, uint32_t now_ms);
