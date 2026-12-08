// Habitat: bounded state + text runs. Protocol callbacks update data, never create widgets.
#include <limits.h>
#include "runtime.h"
#include "scroll.h"
#include "workspace.h"
#include "selection.h"
#include "carry.h"
#include "visit.h"
#include "form.h"
#include "draft.h"
#include "gestures.h"
#include "needs.h"
#include "character.h"
#include "focus.h"
#include "command_face.h"
#include "theme.h"
#include "focus_faces.h"
#include "ui_screens.h"
#include "display.h"
#include "touch.h"
#include "audio_client.h"
#include "audio_capture.h"
#include "config_store.h"
#include "cable_client.h"
#include "pet_store.h"
#include "../../elapsed.h"
#include "../../fw_update.h"
#include "esp_attr.h"
#include "esp_timer.h"
#include "esp_log.h"
#include "esp_app_desc.h"
#include "esp_random.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"
#include "cJSON.h"
#include <stdio.h>
#include <math.h>
#include <string.h>
#include <stdlib.h>
#include <stdatomic.h>
#include <assert.h>

#define NOTICES 24
#define QUESTION_MAX 4
#define OPTION_MAX 6
// FOUR ROWS, PITCH 64. Five at 56 put the last line at 112 + 4*56 + 14 + 38 = 388, two pixels into
// the footer at 390. Four at 64 end at 356 and leave it alone.
/*
 * THE LIST GEOMETRY, and it is the face's, not the circle's.
 *
 * Four rows is what a 466 circle holds between its chords. A 720 square holds EIGHT at the same 64 px
 * pitch — 112 + 8*64 = 624, with the pager below it — so on the Pro the controls list stopped needing
 * a scroll to reach most of itself while leaving a third of the glass empty.
 *
 * The widths matter as much. A settings row was 300 px of ht_mono_28, which is 300/17 = 17 CELLS:
 * "Companion / gestures" is twenty characters and arrived cut. 616 px is 36 cells, and nothing in the
 * list is that long.
 */
#define TAB_ROWS 4
#define TAB_ROW_HEIGHT 64
#define TAB_TOP 112
// Focus's pane list: four cards, 58 tall and 8 apart; a drag moves one per 66 px.
#define LIST_HIT_X 59
#define LIST_HIT_W 348
#define LIST_TEXT_X 71
#define LIST_TEXT_W 324
#define SET_TEXT_X 83
#define SET_TEXT_W 300
#define PANE_MEMORY_MAX 128
#define PANE_RESULT_BYTES 1024
// A turn heard nothing of for this long is over: the daemon renews a running one with turn.started, an agent outside
// a pane every REMIND_MS (cli/src/services/devices.ts), which test_touch_ui.py keeps below this.
#define BUSY_FUSE_MS 25000u
typedef enum {
    HOME,
    AGENTS,
    AGENT,
    READER,
    QUESTION,
    CHOICE,
    ANSWER_REVIEW,
    INBOX,
    NEEDS,
    TABS,
    APPS,
    MACHINES,
    VOICE,
    SELECTION,
    FORM,
    DRAFT,
    DRAFT_OPTIONS,
    SETTINGS,
    STOP,
    MODELS,
    MESSAGE,
    OTA
} view_t;
typedef enum {
    A_NONE,
    A_FIND, A_FORM, A_FORM_MAIN, A_FORM_BACK, A_FORM_SEND, A_FORM_SAY,
    A_HOME,
    A_AGENTS,
    A_AGENT,
    A_READER,
    A_QUESTION,
    A_CHOICE,
    A_ANSWER, A_QUESTION_READ, A_QUESTION_CHOICES, A_QUESTION_REVIEW, A_QUESTION_BACK, A_QUESTION_SAY,
    A_TAB_LIST,
    A_INBOX,
    A_NOTICE,
    A_TABS,
    A_TAB, A_TAB_REFRESH, A_TAB_DONE,
    A_APP, A_APP_DONE,   // a page of APPS, by app id; its Done
    A_SWITCH_TABS, A_SWITCH_APPS,   // the two cells of the TABS | APPS switch
    A_MACHINES,
    A_MACHINE,
    A_VOICE,
    A_VOICE_STOP,
    A_VOICE_ABORT,
    A_PET,
    A_NAP,
    A_SETTINGS_SAVE,
    A_SETTINGS,
    A_STOP,
    A_STOP_YES,
    A_MODELS,
    A_MODEL,
    A_DESKTOP,
    A_UP,
    A_DOWN,
    A_SCROLL,
    A_SELECT_BEGIN, A_SELECT_FIND, A_SELECT_EXTEND, A_SELECT_SEND, A_RETURN, A_LATEST, A_VISIT_SEND,
    A_CARRY, A_CARRY_DROP, A_CARRY_SEND,
    A_DRAFT_EDIT, A_DRAFT_APPEND, A_DRAFT_UNDO, A_DRAFT_SEND, A_DRAFT_DISCARD,
    A_DRAFT_STATE, A_DRAFT_OPTIONS, A_DRAFT_BACK, A_DRAFT_COMMAND, A_NOTICE_READ,
    A_NEED, A_NEED_ASIDE, A_NEED_SEND,  // a page of NEEDS, by its place; leaving NEEDS; its buttons, by HT_NEED_*
    A_NEED_TEXT                         // a card's whole text asked of the daemon, its `text` the row's id
} action_kind_t;
typedef struct {
    action_kind_t kind;
    int value;
    char id[ID_MAX];
    char text[192];
    uint32_t revision;
    int dy, velocity;
} action_t;
typedef struct {
    ht_rect_t rect;
    action_kind_t action;
    int value;
    bool enabled;
} hit_t;
typedef struct {
    char id[ID_MAX], session[80], preview[240], full[PANE_RESULT_BYTES], activity[100];
    uint32_t used, busy_ms, last_busy;
    bool busy, live_summary, awaiting_result;
} pane_memory_t;
typedef struct {
    char id[ID_MAX], name[CABLE_NAME_MAX], engine[12], machine_id[ID_MAX], machine[CABLE_NAME_MAX], model[192],
        session[80];
    // Where the agent runs, and the CABLE_CAP_* it LACKS. The missing set is stored, not the granted one,
    // so a zeroed row (every new agent) can do everything, which is what an older daemon means.
    char host[16];
    uint8_t caps_off;
    // The row receives the same bounded result stored in pane memory. Keeping
    // an unused 4 KB tail here wasted RAM and enlarged every roster swap.
    char preview[240], full[PANE_RESULT_BYTES], tool[100];
    bool busy, has_event, recap_ready;
    uint32_t busy_ms, last_busy;
    int tokens;
} agent_t;
typedef struct {
    char key[256], prompt[256], options[OPTION_MAX][256], answer[1600];
    int count;
    bool multi, can_text;
    char draft[48];
    uint8_t selected;
} question_item_t;
typedef struct {
    char agent[ID_MAX], request[80], name[64];
    question_item_t item[QUESTION_MAX];
    int count, index, choice, drag;
    bool valid, pending, supported, loading, uncertain;
    char token[48], fetch[48], error[120], speech_error[96];
    uint32_t revision, deadline;
} question_t;
typedef struct {
    char agent[ID_MAX], fetch[48], token[48];
    uint8_t choices[QUESTION_MAX];
    char drafts[QUESTION_MAX][48];
    int count;
} question_submit_t;
typedef struct {
    char id[ID_MAX], summary[240];
    char token[CABLE_READ_TOKEN_MAX];
    uint32_t sent_at;
    bool pending;
    bool question, failed;
} notice_receipt_t;
static EXT_RAM_BSS_ATTR struct {
    agent_t agents[MAX_PROJECTS];
    pane_memory_t memory[PANE_MEMORY_MAX];
    uint32_t memory_serial;
    int count, active, total;
    bool connected, window, loading, ready, dirty;
    ui_link_hint_t link_hint;
    int bulk, offset;
    view_t view, voice_return;
    view_t needs_from;       // the view NEEDS goes back to,
    int needs_offset;        // and where on it
    bool needs_news;         // INBOX was come to from NEEDS, past its last page
    bool needs_under;        // NEEDS is under what shows: its voice, that voice's draft, a message
    bool needs_turned;       // its pages turned since the last contact on them let go, and have not come to rest
    int needs_scroll_from;   // the page's drawn scroll as this contact began on its text's target; -1: it began elsewhere
    view_t boot_view;        // the button went down on it and counts as it is let go: NEEDS, a MESSAGE over it; HOME, none
    uint32_t boot_began;
    bool quiet, nap, focus_face, straight_title;
    ht_rect_t pressed_rect;   // the hit rect this contact went down on
    bool muted;
    int pet_pose;
    uint32_t pet_until, nap_until, last_celebration;
    cable_swarm_t tabs[SWARMS_MAX];
    int tab_count, tab_drag;
    char selected_tab[ID_MAX];
    cable_machine_t machines[CABLE_MAX_MACHINES];
    int machine_count;
    char selected_machine[ID_MAX], pending_machine[ID_MAX];
    uint32_t machine_deadline;
    cable_notif_t notice[NOTICES];
    notice_receipt_t notice_reads[NOTICES];
    uint8_t notice_read_next;
    uint32_t notice_revision, notice_frame;
    int notice_count;
    uint32_t error_until;   // when a timed message (a turn error) clears itself (ms() clock), 0 = not a timed one
    question_t q;
    char message[256], title[80], pending_focus[ID_MAX], opening_notice[ID_MAX];
    char voice_target[CABLE_NAME_MAX];
    char voice_engine[12];   // the engine of whoever this voice turn is for; empty for Find, forms and drafts
    uint32_t voice_retry_until;
    char hint[40];           // shown in the retry line's place while voice_retry_until runs; "" = "Try again"
    bool machine_view;       // the roster is this computer's agents: each face names its host
    cable_app_t apps[CABLE_MAX_APPS];   // the `apps` frame, memory only: the apps the machine view can show
    int app_count;
    char app_shown[CABLE_APP_ID_MAX];   // the app whose agents the roster holds; may be no entry's id
    bool apps_known;         // an `apps` frame came this session: false from an older daemon
    char app_landing[CABLE_APP_ID_MAX];   // an app picked here whose ring has not landed: its first agent goes on the face
    uint32_t app_deadline;   // a needs page waits for that ring until then
    model_item_t models[48];
    int model_count;
    bool model_request;
    char model_agent[ID_MAX], model_selected[192];
    char stop_agent[ID_MAX];
    int brightness;
    uint32_t voice_started;
    bool voice_open, voice_start_pending, voice_waiting, voice_carry;
    bool voice_review, voice_review_preview, voice_draft_append, voice_search;
    uint32_t voice_draft_revision;
    int draft_drag;
    uint32_t voice_generation, voice_question_revision;
    int voice_question_index;
    uint32_t voice_wait_until;
    char voice_upload[24];   // the upload this voice's start took; "" while it is queued or did not take
    char voice_need[16];     // the needs row that the last voice from NEEDS, or its draft, answers
    // The Clarify pressed last, kept here because its row goes before its answer: its request ("" once that is answered),
    // the row's agent and the time of the press.
    char clarify_request[24], clarify_agent[48];
    uint32_t clarify_ms;
    bool clarify_shut;       // its page was up as the last list came, and nothing was touched or moved since
    hit_t hits[24];
    int hit_count, pressed;
    bool touch_down, touch_cancelled;
    bool touch_brake, coasting;
    uint32_t coast_until;
    uint32_t character_activity;
    uint8_t status_phase;
    unsigned bell_unread;     // the bell's count at the last home render, to see a notice arrive
    uint32_t notice_ms;       // the face clock when it last went up, 0 = none since boot (the pet's alert bubble)
    ht_focus_working_pick_t working_pick;   // which working scene the shown agent's pet plays (Claude: chef or builder)
    uint32_t timer_at;      // when the working line's elapsed text next changes (ms() clock), 0 = never (elapsed.h)
    uint32_t pet_next_ms;   // when the pet's (or the voice screen's listening scene's) drawn frame next changes (clock_ms), 0 = never
    int start_x, start_y, last_x, last_y;
    int touch_far2;         // the largest squared distance from (start_x, start_y) this contact has reached, release included
    uint32_t touch_started;
    uint32_t last_touch;     // the last sample of a contact, or press of the button (ms() clock)
} s;
// The Needs you rows; none from a daemon that takes no `needs`, and every screen is then the one without them.
static EXT_RAM_BSS_ATTR ht_needs_t needs;
// The whole texts of the page's card and the next one, from a daemon that answers `needs.text`.
static EXT_RAM_BSS_ATTR ht_need_texts_t need_texts;
// The update's pages and the "Updated to" note of the boot after one (mockup/ota). Guarded by the display lock, but
// `pct`: the cable reader is its one writer, and reads it without the lock.
static struct {
    char from[32], to[32];   // the running version, and the one offered
    int pct;                 // of the image written; -1 while getting ready
    uint32_t frame_at;       // while getting ready: when its piece next moves (ms() clock)
    enum { OTA_WRITING, OTA_RESTARTING, OTA_STOPPED } step;
    uint32_t until;          // when Stopped goes home or the note goes (ms() clock); 0 = neither counts
    char updated[32];        // the version the last boot confirmed, while its note is not over; "" = none
} ota;
static QueueHandle_t actions;
static _Atomic(TaskHandle_t) reload_waiter;
static atomic_bool reload_requested;
static bool scroll_reversed;
static ht_scroll_t scroll;
static ht_selection_t selection;
static ht_workspace_t workspace;
static ht_tab_carousel_t tab_carousel;
static ht_tab_carousel_t pane_carousel;   // Focus's pane picker, the same pages as the tabs (design 2026-10-06)
static ht_tab_carousel_t inbox_carousel;  // Focus's inbox, paged the same way; it follows s.offset when at rest
static ht_tab_carousel_t needs_carousel;  // NEEDS, the inbox's pages again; it follows needs.index when at rest
static ht_tab_carousel_t app_carousel;    // APPS, the tabs' pages again
static ht_carry_t carry;
static ht_visit_t visit;
static ht_form_t form;
static ht_draft_t draft;
static bool selection_emit(const ht_select_command_t *command, void *ctx);
static ht_gesture_t gesture;
static ht_character_t character;
static action_t pressed_action;
static bool queue(action_t a);
static void view(view_t v);
static const char *voice_status(void);
static uint32_t ms(void) { return (uint32_t)(esp_timer_get_time() / 1000); }
static void copy(char *dst, size_t cap, const char *src)
{
    if (!cap)
        return;
    if (!src)
        src = "";
    // Not strnlen: the bound is dst's, and gcc refuses one larger than the array src is.
    size_t n = 0;
    while (n < cap - 1 && src[n]) n++;
    memmove(dst, src, n);
    dst[n] = 0;
}
#define COPY(dst, src) copy(dst, sizeof(dst), src)
static void recap_preview(char *dst, size_t cap, const char *src)
{
    if (!cap)
        return;
    size_t used = 0;
    bool space = false;
    const unsigned char *p = (const unsigned char *)(src ? src : "");
    while (*p) {
        if (*p == ' ' || (*p >= '\t' && *p <= '\r')) {
            space = used > 0;
            p++;
            continue;
        }
        size_t n = *p < 0x80 ? 1 : *p >= 0xc2 && *p <= 0xdf ? 2 :
                   *p >= 0xe0 && *p <= 0xef ? 3 : *p >= 0xf0 && *p <= 0xf4 ? 4 : 0;
        for (size_t i = 1; i < n; i++) {
            if ((p[i] & 0xc0) != 0x80) {
                n = 0;
                break;
            }
        }
        size_t bytes = n ? n : 1;
        if (used + space + bytes >= cap)
            break; // Keep whole UTF-8 characters, including at the buffer edge.
        if (space)
            dst[used++] = ' ';
        if (n)
            memcpy(dst + used, p, n);
        else
            dst[used] = '?';
        used += bytes;
        p += bytes;
        space = false;
    }
    // Older hosts cached their clipping marker as U+2026. Render that trailing
    // marker with the same printable-ASCII continuation sign as new recaps.
    if (used >= 3 && !memcmp(dst + used - 3, "\xe2\x80\xa6", 3)) {
        dst[used - 3] = '+';
        used -= 2;
    }
    // Give the continuation sign breathing room, including recaps cached by
    // older hosts. Do not change a literal C++ or add a second existing space.
    if (used > 1 && dst[used - 1] == '+' && dst[used - 2] != '+' &&
        dst[used - 2] != ' ' && used + 1 < cap) {
        dst[used - 1] = ' ';
        dst[used++] = '+';
    }
    dst[used] = 0;
}
static void change(void)
{
    s.dirty = true;
    habitat_render_notify();
}
/*
 * What the bell counts: agents with an unread notice, EXCEPT the one on the face. An agent's question and its news are
 * two rows but one agent, so they count one, as the window counts them.
 *
 * That agent's news is already on the glass — its recap, or its question in the recap's place — so
 * counting it too told a person something else had happened, somewhere else (owner, 2026-09-30:
 * people took the +1 for another agent's news). Nothing is marked read by this: look away from that agent
 * and its unanswered question counts again, until it is answered.
 *
 * An agent the Needs you rows count is left out: needs_bell counts it. One whose rows are all `once` and seen counts its
 * news as any agent does (C7).
 */
static unsigned notice_unread(const char *except)
{
    unsigned count = 0;
    for (int i = 0; i < s.notice_count; i++) {
        if (s.notice[i].read_on_dial || (except && !strcmp(s.notice[i].agent_id, except)) ||
            ht_needs_counts(&needs, s.notice[i].agent_id)) continue;
        // Counted at the agent's first unread row; NOTICES bounds this pairwise check.
        bool counted = false;
        for (int j = 0; j < i && !counted; j++)
            counted = !s.notice[j].read_on_dial && !strcmp(s.notice[j].agent_id, s.notice[i].agent_id);
        count += !counted;
    }
    return count;
}
/*
 * The inbox's pages are the notices but one: a pane question is one page, its needs row's (Diego, 2026-11-30), so its
 * question row is left out for as long as that row is there. s.offset stays a notice's place; the carousel's is the page's.
 */
static bool notice_paged(int row)
{
    return !s.notice[row].question || !ht_needs_pane(&needs, s.notice[row].agent_id);
}
// How many pages stand before the notice at `row`: its own page, where it has one.
static int notice_page(int row)
{
    int page = 0;
    for (int i = 0; i < row && i < s.notice_count; i++) page += notice_paged(i);
    return page;
}
static int notice_pages(void)
{
    return notice_page(s.notice_count);
}
// The notice on that page; -1: there is no such page.
static int notice_row(int page)
{
    for (int i = 0; i < s.notice_count; i++)
        if (notice_paged(i) && !page--) return i;
    return -1;
}
// To the page beside, round the ends.
static void notice_turn(int by)
{
    int pages = notice_pages();
    s.offset = pages ? notice_row((notice_page(s.offset) + by + pages) % pages) : 0;
}
// The bell of the face that shows `face`. Every Needs you row counts, read or not, two of one agent as two, as the page's
// k/N counts them (Diego, 2026-12-03), on its own face too and a proceeding one as well: with no bell, a row that was set
// aside could not be opened again (Diego, 2026-11-30). But a `once` row, a Harness pane's card (only `--done` closes a
// waiting one there today), counts until a person saw its page: then the pull opens it (C7, Diego 2026-12-02).
// A known limit, kept on purpose: the needs frame carries only the 8 rows sent (HT_NEEDS_MAX) and `total`, so an agent
// with an unread recap and rows past the 8, but no counted row among the 8, counts twice: in total - count and by its
// recap. One too many per such agent, so never more than total - 8: on doubt, ring (PM, 2026-12-04).
static unsigned needs_bell(const char *face)
{
    return (unsigned)ht_needs_bell(&needs) + notice_unread(face);
}
static bool notice_was_read(const cable_notif_t *n)
{
    for (int i = 0; i < NOTICES; i++) {
        const notice_receipt_t *r = &s.notice_reads[i];
        if (!strcmp(r->id, n->agent_id) && r->question == n->question &&
            r->failed == n->failed && !strcmp(r->token, n->read_token) &&
            !strcmp(r->summary, n->summary)) return true;
    }
    return false;
}
// A question filed again from the drawer comes without the drawer row's token, so the words decide: a receipt for
// that agent's question in the same words means the person already read it here.
static bool notice_question_read(const cable_notif_t *n)
{
    for (int i = 0; i < NOTICES; i++) {
        const notice_receipt_t *r = &s.notice_reads[i];
        if (r->question && !strcmp(r->id, n->agent_id) && !strcmp(r->summary, n->summary)) return true;
    }
    return false;
}
// That agent's news receipt, and its question's too when `questions_too`: news leaves the question row beside it.
static void notice_forget_read(const char *id, bool questions_too)
{
    for (int i = 0; i < NOTICES; i++)
        if (!strcmp(s.notice_reads[i].id, id) && (questions_too || !s.notice_reads[i].question))
            s.notice_reads[i].id[0] = 0;
}
static void notice_flush_reads(uint32_t now)
{
    if (!s.connected) return;
    for (int i = 0; i < NOTICES; i++) {
        notice_receipt_t *r = &s.notice_reads[i];
        if (!r->pending || !r->id[0] || !r->token[0] ||
            (r->sent_at && now - r->sent_at < 2000)) continue;
        action_t a = {.kind = A_NOTICE_READ}; COPY(a.id, r->id); COPY(a.text, r->token);
        if (queue(a)) r->sent_at = now ? now : 1;
        // At most one tiny receipt per tick; touch/audio retain queue capacity.
        break;
    }
}
static void notice_mark_read(cable_notif_t *n)
{
    if (n->read_on_dial) return;
    int slot = -1;
    // An agent's question and its news are two rows, each with its own receipt.
    for (int i = 0; i < NOTICES; i++)
        if (!strcmp(s.notice_reads[i].id, n->agent_id) && s.notice_reads[i].question == n->question) { slot = i; break; }
    if (slot < 0) for (int i = 0; i < NOTICES; i++)
        if (!s.notice_reads[i].id[0]) { slot = i; break; }
    if (slot < 0) { slot = s.notice_read_next; s.notice_read_next = (slot + 1) % NOTICES; }
    notice_receipt_t *r = &s.notice_reads[slot];
    COPY(r->id, n->agent_id); COPY(r->summary, n->summary);
    COPY(r->token, n->read_token); r->sent_at = 0; r->pending = r->token[0] != 0;
    r->question = n->question; r->failed = n->failed;
    n->read_on_dial = true;
    notice_flush_reads(ms());
    // Read is not answered, removed or focused. Keep this exact card in place.
    change();
}
// Whether NEEDS is up, or under its own voice, that voice's draft or a message, which give way to it again.
static bool needs_here(void)
{
    return s.view == NEEDS || s.needs_under;
}
// Each to the worker. One the queue has no room for waits for its retry.
static void needs_texts_ask(char ask[2][16], int n)
{
    for (int i = 0; i < n; i++) {
        action_t a = {.kind = A_NEED_TEXT};
        COPY(a.text, ask[i]);
        queue(a);
    }
}
// On every page change, frame and answer: the whole texts the page and the next row want, kept while the page is up or
// under its own screens (Q3), asked of a daemon that answers them and of no other.
static void needs_texts_sync(void)
{
    char ask[2][16];
    bool shown = needs_here() && cable_client_supports(CABLE_FEATURE_NEEDS_TEXT);
    needs_texts_ask(ask, ht_need_texts_sync(&need_texts, &needs, shown, ms(), ask));
}
// With NEEDS off the glass its rows are set aside, whatever took it off. Asked before a row's state is read or changed,
// so no way out of the screen (the cross, a tap, an update) has to say so.
static void needs_closed(void)
{
    if (needs_here()) return;
    if (ht_needs_seen(&needs)) ht_needs_aside(&needs);
    if (s.view != INBOX) s.needs_news = false;
    ht_need_texts_forget(&need_texts);   // asked again when the screen opens (Q3)
    ht_needs_scroll_reset(&needs);       // and drawn from the top again (Q4)
}
// Opens NEEDS on that row. It goes back to the view it opened over: not to the news its own last page led to, and not to
// a failed turn's note, which leaves by itself. A view that stays (a live recording) leaves the row unopened.
static void needs_enter(const char *id, bool by_itself, uint32_t now)
{
    needs_closed();
    view_t from = s.error_until ? HOME : s.view;
    int offset = s.offset;
    view(NEEDS);
    if (s.view != NEEDS) return;
    if (ht_needs_open(&needs, id, by_itself, now) && !by_itself) ht_needs_saw(&needs);   // the person asked for it
    ht_tab_carousel_reset(&needs_carousel, needs.count, needs.index);
    needs_texts_sync();
    if (from != NEEDS && (by_itself || !s.needs_news)) {
        s.needs_from = from;
        s.needs_offset = offset;
    }
    s.needs_news = false;
}
// Opens the newest Needs you row, the frame's first (Diego, 2026-12-03). False: there is none.
static bool needs_open(void)
{
    if (!needs.count) return false;
    needs_enter(needs.row[0].id, false, ms());
    return true;
}
static void needs_not_sent(const char *id)
{
    COPY(needs.line_id, id);
    COPY(needs.line, "Not sent. Try again.");
    change();
}
// Room for what that row's page sends, the last slot left for the rest. With none the page stays and says so: queue()'s
// message would come over it (Diego, 2026-11-30).
static bool needs_room(const char *id)
{
    if (actions && uxQueueSpacesAvailable(actions) > 1) return true;
    needs_not_sent(id);
    return false;
}
// Its `text` is the row's id.
static bool needs_emit(action_t a)
{
    return needs_room(a.text) && xQueueSend(actions, &a, 0) == pdPASS;
}
static void notice_open(void)
{
    if (needs_open()) {
        // A second tap on the bell is not for the button that is under it by now.
        if (s.view == NEEDS) ht_gesture_guard(&gesture, ms());
        return;
    }
    view(s.notice_count ? INBOX : HOME);
    if (s.view == INBOX) for (int i = 0; i < s.notice_count; i++)
        if (!s.notice[i].read_on_dial) { s.offset = i; break; }
}
uint32_t habitat_scene_receipt(void)
{
    return s.notice_frame;
}
void habitat_scene_presented(uint32_t receipt)
{
    display_lock();
    // A late DMA completion must not mark a replacement message as read, nor
    // acknowledge a card hidden by the lock screen or a sleeping panel.
    if (receipt && receipt == s.notice_frame && s.view == INBOX &&
        !display_is_asleep() && s.offset >= 0 && s.offset < s.notice_count &&
        s.notice[s.offset].display_revision == receipt)
        notice_mark_read(&s.notice[s.offset]);
    display_unlock();
}
static int find(const char *id)
{
    if (!id)
        return -1;
    for (int i = 0; i < s.count; i++)
        if (!strcmp(id, s.agents[i].id))
            return i;
    return -1;
}
static agent_t *active(void)
{
    return s.active >= 0 && s.active < s.count ? &s.agents[s.active] : NULL;
}
static pane_memory_t *pane_memory(const char *id, bool create)
{
    if (!id || !*id || strnlen(id, ID_MAX) >= ID_MAX) return NULL;
    pane_memory_t *slot = NULL;
    for (int i = 0; i < PANE_MEMORY_MAX; i++) {
        pane_memory_t *m = &s.memory[i];
        if (!strcmp(m->id, id)) {
            m->used = ++s.memory_serial;
            return m;
        }
        if (!m->id[0] && !slot) slot = m;
    }
    if (!create) return NULL;
    if (!slot) {
        // Keep every on-screen pane pinned. Evict only the least recently used
        // off-tab record; the normal roster is much smaller than this cache.
        uint32_t age = 0;
        for (int i = 0; i < PANE_MEMORY_MAX; i++) {
            pane_memory_t *m = &s.memory[i];
            uint32_t elapsed = s.memory_serial - m->used;
            if (find(m->id) < 0 && (!slot || elapsed > age)) { slot = m; age = elapsed; }
        }
    }
    if (!slot) return NULL;
    memset(slot, 0, sizeof *slot);
    COPY(slot->id, id);
    slot->used = ++s.memory_serial;
    return slot;
}
static void pane_memory_apply(agent_t *a, pane_memory_t *m)
{
    if (!a || !m) return;
    if (m->busy && ms() - m->last_busy > BUSY_FUSE_MS) m->busy = false;
    COPY(a->session, m->session);
    COPY(a->preview, m->preview);
    COPY(a->full, m->full);
    COPY(a->tool, m->activity);
    a->busy = m->busy;
    a->busy_ms = m->busy_ms;
    a->last_busy = m->last_busy;
    a->has_event = m->preview[0] != 0;
    a->recap_ready = a->has_event && !m->awaiting_result && !m->busy;
}
static void activity_text(char *dst, size_t cap, const char *src)
{
    // Keep the engine's word; trailing spinner dots unbalance the curved label.
    // This is presentation only. Do not alter dots inside a phrase or the recap.
    while (src && (*src == ' ' || *src == '\t' || *src == '\r' || *src == '\n')) src++;
    copy(dst, cap, src);
    size_t n = strlen(dst);
    while (n && (dst[n - 1] == ' ' || dst[n - 1] == '\t' || dst[n - 1] == '\r' || dst[n - 1] == '\n')) dst[--n] = 0;
    if (n >= 3 && (!memcmp(dst + n - 3, "...", 3) ||
                   !memcmp(dst + n - 3, "\xe2\x80\xa6", 3))) { n -= 3; dst[n] = 0; }
    while (n && dst[n - 1] == ' ') dst[--n] = 0;
}

// The short name a person knows an app by, kept short for the face. Harness is there for its own agents in the
// machine view; an unknown or missing host reads as "Terminal". The daemon's NAMES (cli/src/cable/hosts/hostDetect.ts)
// less its "Terminal" rows; test_touch_ui.py keeps the two the same.
static const char *host_name(const char *host)
{
    static const char *const table[][2] = {
        {"orca", "Orca"}, {"herdr", "herdr"}, {"rex", "Rex"}, {"zellij", "Zellij"}, {"tmux", "tmux"},
        {"kitty", "kitty"}, {"wezterm", "WezTerm"}, {"ghostty", "Ghostty"}, {"cmux", "cmux"}, {"iterm", "iTerm2"},
        {"vscode", "VS Code"}, {"cursor", "Cursor"}, {"warp", "Warp"}, {"claude", "Claude"}, {"codex", "ChatGPT"},
        {"opencode", "opencode"}, {"harness", "Harness"},
    };
    for (unsigned i = 0; host && i < sizeof(table) / sizeof(table[0]); i++)
        if (!strcmp(host, table[i][0])) return table[i][1];
    return "Terminal";
}
// The face names the app the dial shows, the outermost one a person sees in front, as the daemon names it. An older
// daemon sends no `apps`, and a shown app missing from the list names nothing: then the agent's nearest host.
static const char *face_app(const char *host)
{
    for (int i = 0; s.apps_known && i < s.app_count; i++)
        if (!strcmp(s.apps[i].id, s.app_shown)) return s.apps[i].name;
    return host_name(host);
}
// An agent that is not on the roster is not restricted: the check guards what a row says it cannot take.
static bool agent_allows(const char *id, uint8_t cap)
{
    int i = find(id);
    return i < 0 || !(s.agents[i].caps_off & cap);
}
static int ensure(const char *id)
{
    if (!id || !*id || strnlen(id, ID_MAX) >= ID_MAX) return -1;
    int i = find(id);
    if (i >= 0)
        return i;
    if (s.count >= MAX_PROJECTS)
        return -1;
    i = s.count++;
    memset(&s.agents[i], 0, sizeof(agent_t));
    COPY(s.agents[i].id, id);
    pane_memory_apply(&s.agents[i], pane_memory(id, false));
    return i;
}
static void input_cancel(void)
{
    ht_gesture_cancel(&gesture);
    ht_workspace_cancel_touch(&workspace);
    ht_scroll_cancel(&scroll);
    s.coasting = false;
    ht_tab_carousel_cancel(&tab_carousel);
    s.voice_review_preview = false;
    if (s.touch_down) s.touch_cancelled = true;
    s.pressed = -1;
    s.clarify_shut = false;   // what takes the glass from a finger moved what is on it
}
static void view(view_t v)
{
    // A swipe, desktop refresh or late reply must not hide a live microphone. Only an
    // explicit finish/cancel or the matching voice result releases this screen.
    if (form.id[0] && s.view == FORM && v != FORM &&
        !(v == VOICE && s.voice_open && s.voice_return == FORM)) return;
    if (draft.page.active && v != DRAFT && v != DRAFT_OPTIONS &&
        !(v == VOICE && s.voice_open && s.voice_return == DRAFT)) return;
    if (s.voice_open && v != VOICE)
        return;
    // A focus that lands while a message is over the needs page moves the agent alone, as it does on the page.
    if (s.needs_under && s.view == MESSAGE && v == AGENT) return;
    if (carry.pending && v != SELECTION) ht_carry_close(&carry);
    if (selection.active && v != SELECTION && v != VOICE) ht_selection_close(&selection);
    if (s.view == INBOX && v != INBOX) s.opening_notice[0] = 0;
    input_cancel();
    s.voice_retry_until = 0;
    s.needs_under = needs_here() && (v == VOICE || v == DRAFT || v == DRAFT_OPTIONS || v == MESSAGE);
    if (s.needs_under && v == MESSAGE && s.needs_from == MESSAGE) s.needs_from = HOME;   // its words are these by now
    s.view = v;
    s.error_until = 0;   // whoever opens a timed message sets its time after this; any move off or onto MESSAGE ends it
    s.offset = 0;
    s.pressed = -1;
    change();
}
static void voice_close(void)
{
    s.voice_open = s.voice_start_pending = s.voice_waiting = false;
    s.voice_carry = false;
    s.voice_review = s.voice_review_preview = false;
    s.voice_upload[0] = 0;
    s.voice_generation++; // invalidate a start still queued behind another cable action
    ht_needs_result(&needs, s.voice_need, "", false, "");   // however it ended, its card's buttons are on again
}
static int workspace_index(const char *id)
{
    if (!id || !*id) return -1;
    for (int i=0;i<s.tab_count;i++) if (!strcmp(id,s.tabs[i].id)) return i;
    return -1;
}
// Whose news the face already shows: the pane's.
static const char *face_id(void)
{
    return active() ? active()->id : NULL;
}
// TABS lists exactly the desk tabs, as the desktop shows them (Diego, 2026-10-27).
static const char *tab_id_at(int i)
{
    return i >= 0 && i < s.tab_count ? s.tabs[i].id : "";
}
// TABS opens on the desktop's tab, or on the tab a swipe is still opening: the switch's APPS can be left for TABS
// before that tab lands, and a carousel on the tab the swipe left would switch the desktop back to it on Done.
static void tabs_open(void)
{
    view(TABS);
    if (s.view != TABS) return;
    int opening = workspace.phase != HT_WORKSPACE_IDLE ? workspace_index(workspace.pending) : -1;
    ht_tab_carousel_reset(&tab_carousel, s.tab_count, opening >= 0 ? opening : workspace_index(s.selected_tab));
}
static int app_index(const char *id)
{
    for (int i = 0; id && i < s.app_count; i++)
        if (!strcmp(s.apps[i].id, id)) return i;
    return -1;
}
// APPS opens on the app the dial shows. No agents is no app: then nothing opens (an empty list shows nothing). From the
// switch it opens on its first page: the shown app is then Harness, which that list leaves out.
static void apps_open(void)
{
    if (!s.app_count) return;
    view(APPS);
    if (s.view != APPS) return;
    int i = app_index(s.app_shown);
    ht_tab_carousel_reset(&app_carousel, s.app_count, i < 0 ? 0 : i);
}
// The machine view picks an app when the daemon names them; a window's list, and an older daemon's, picks a tab.
static bool hold_picks_app(void)
{
    return s.machine_view && s.apps_known;
}
// On the window's tab the daemon lists the other apps; only one that takes a pick there (apps.switch) gets the switch,
// so a list left from an earlier machine view never makes a dead control.
static bool apps_switch(void)
{
    return cable_client_supports(CABLE_FEATURE_APPS_SWITCH) && !s.machine_view && s.app_count > 0;
}
// The APPS opened from the switch, not the machine view's.
static bool apps_from_switch(void)
{
    return s.view == APPS && !s.machine_view;
}
static void hold_open(void)
{
    if (hold_picks_app()) apps_open();
    else tabs_open();
}
// Back from NEEDS, and nothing is told to the computer. A picker opens again on what is shown by now, as its list and the
// desktop may have moved meanwhile; TABS on no listed tab would switch the desktop to one. A finger that was on its way
// to the page starts no voice on the face.
static void needs_back(void)
{
    view_t from = s.needs_from;
    int offset = s.needs_offset;
    view(HOME);
    if (from == TABS) {
        if (!s.tab_count || workspace_index(s.selected_tab) >= 0) tabs_open();
    } else if (from == APPS) {
        if (hold_picks_app() || apps_switch()) apps_open();
    } else if (from != INBOX || notice_pages()) {
        view(from);
        s.offset = offset;
        if (from == INBOX) ht_tab_carousel_reset(&inbox_carousel, notice_pages(), notice_page(offset));
    }
    ht_gesture_guard(&gesture, ms());
}
// The page again. It came by itself, so it takes no touch for a moment (P2): what was there had taps of its own.
static void needs_return(void)
{
    view(NEEDS);
    ht_needs_open(&needs, ht_needs_page(&needs)->id, false, ms());
    needs.by_itself = true;
    ht_tab_carousel_reset(&needs_carousel, needs.count, needs.index);
    ht_needs_settled(&needs);   // at rest: a page it turned from by itself (a send that reached) is back at 0
    needs_texts_sync();   // the page may be the next row's by now
}
// What was over NEEDS is over, and no words reached an agent: the page, else where the screen came from. A row that is
// there by now and was not the person's page waits as any does. False: NEEDS is under nothing.
static bool needs_resume(void)
{
    if (!s.needs_under) return false;
    if (ht_needs_seen(&needs)) needs_return();
    else needs_back();
    return true;
}
// A card's words reached its agent: that agent's face at once, whatever other rows wait behind the bell (Diego,
// 2026-12-03). It came by itself, so a finger on its way to the page starts no voice on it, as in needs_back. False: the
// agent is not on the roster, so it has no face.
static bool needs_face(const char *agent)
{
    int i = find(agent);
    if (i < 0) return false;
    s.active = i;
    view(AGENT);
    ht_gesture_guard(&gesture, ms());
    return true;
}
// Its words reached that agent: its face; one off the roster, the next Needs you row's page, else where the screen came
// from. The list without the card comes first; where it was lost, its page does not show again as if nothing had been
// sent.
static bool needs_reached(const char *agent)
{
    const ht_need_t *page = ht_needs_page(&needs);
    if (!s.needs_under) return false;
    if (needs_face(agent)) return true;
    if (page && (!strcmp(page->id, s.voice_need) || ht_need_proceeds(page)) && !ht_needs_next(&needs)) page = NULL;
    if (page) needs_return();
    else needs_back();
    return true;
}
// Clarify pressed on the page of that row: one tap sends, with no undo (Diego, 2026-11-30). The dial names the card and
// the press, and the daemon has the words.
static void needs_clarify(const char *id)
{
    const ht_need_t *row = ht_needs_page(&needs);
    if (s.view != NEEDS || !s.connected || !row || strcmp(row->id, id) || !(row->act & HT_NEED_CLARIFY) ||
        needs.sending[0]) return;
    action_t send = {.kind = A_NEED_SEND};
    snprintf(send.id, sizeof needs.request, "c-%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
    COPY(send.text, row->id);
    if (!needs_emit(send)) return;
    uint32_t now = ms();
    ht_needs_send(&needs, row->id, HT_NEED_CLARIFY, send.id, now);
    COPY(s.clarify_request, send.id);
    COPY(s.clarify_agent, row->agent);
    s.clarify_ms = now;
}
// It reached, and the list without its row was lost: its page does not stay as if nothing had been sent. Under a message
// that page closes; a page the person turned to stays.
static void needs_clarified(const char *id)
{
    const ht_need_t *page = ht_needs_page(&needs);
    if (!page || strcmp(page->id, id)) return;
    if (s.view != NEEDS) ht_needs_aside(&needs);
    else if (ht_needs_next(&needs)) needs_return();
    else needs_back();
}
// The message's end, its own or the person's. False: it came over no page.
static bool message_over(void)
{
    return s.view == MESSAGE && needs_resume();
}
// The page in the middle of the glass is the one shown. Only the one the pages come to rest on was turned to (C7, the PM's
// answer d): a page a drag or its settling passed was there for a moment, and still counts.
static void needs_follow(void)
{
    int by = ht_tab_carousel_index(&needs_carousel) - needs.index;
    if (by) {
        if (ht_needs_turn(&needs, by)) {
            s.needs_turned = true;   // only a finger moves these pages
            needs_texts_sync();
        }
        s.clarify_shut = false;   // by a contact older than the last list, or on its way since
    }
    if (s.needs_turned && !needs_carousel.animating) {
        s.needs_turned = false;
        ht_needs_saw(&needs);
    }
    // At rest the page left is back at 0, and one settled back on keeps its place. Whether this rest turned a page or not:
    // a contact on the slide takes the turn as its own, and its rest is no turn.
    if (!needs_carousel.animating && !needs_carousel.touching) ht_needs_settled(&needs);
}
// To the page beside; past the last row's is the news.
static void needs_step(int by, uint32_t now)
{
    if (needs.index + by < needs.count || !notice_pages()) {
        ht_tab_carousel_go(&needs_carousel, needs.index + by, now);
        return;
    }
    view(INBOX);
    s.offset = notice_row(0);
    ht_tab_carousel_reset(&inbox_carousel, notice_pages(), 0);
    s.needs_news = true;
}
// A pick goes to the daemon, which answers with `apps` and that app's ring; the face lands on its first agent. The app
// already shown is answered with nothing, so its face stays as it was.
static void app_pick(int i)
{
    if (i < 0 || i >= s.app_count) return;
    action_t a = {.kind = A_APP};
    COPY(a.id, s.apps[i].id);
    if (!queue(a)) return;
    if (strcmp(a.id, s.app_shown)) {
        COPY(s.app_landing, a.id);
        s.app_deadline = ms() + 6000;
    }
    // A pick from the switch leaves the window's tab, so a tab a swipe is still opening is no longer waited for: its
    // roster never comes, and the view's turn, which sends no tabs, would read as that tab gone.
    if (workspace.phase != HT_WORKSPACE_IDLE) {
        ht_workspace_cancel_request(&workspace);
        s.loading = false;
    }
    view(HOME);
}
static void workspace_failed(const char *message)
{
    ht_workspace_cancel_request(&workspace);
    s.loading=false; s.active=-1;
    COPY(s.title,"Workspaces"); COPY(s.message,message); view(MESSAGE);
}
static void tab_request(const char *id, bool browsing)
{
    if (!s.connected || s.voice_open || (!browsing && s.loading) || workspace_index(id)<0) return;
    if (workspace.phase!=HT_WORKSPACE_IDLE) {
        if (!browsing || !strcmp(id,workspace.pending)) return;
        // A newer page supersedes both queued selects and their roster receipts.
        ht_workspace_cancel_request(&workspace);
    } else if (!strcmp(id,s.selected_tab)) {
        if (!browsing) view(HOME);
        return;
    }
    if (!ht_workspace_request(&workspace,id,ms())) return;
    action_t a={.kind=A_TAB,.revision=workspace.serial}; COPY(a.id,id);
    if (!queue(a)) { workspace_failed("Device busy. Choose the tab again."); return; }
    ht_visit_close(&visit); s.pending_focus[0]=0;
    s.loading=true;
    if (!browsing) {
        COPY(s.title,"Switching tab"); COPY(s.message,"Opening your workspace...");
        view(MESSAGE);
    }
    change();
}
static void tabs_sync(void)
{
    if (s.view!=TABS || (s.touch_down && s.touch_cancelled)) return;
    int index=ht_tab_carousel_index(&tab_carousel);
    if (index>=0 && index<s.tab_count) tab_request(s.tabs[index].id,true);
}
static int waiting(void)
{
    int n = needs.count;
    for (int i = 0; i < s.notice_count; i++)
        n += s.notice[i].question;
    return n;
}
static int working(void)
{
    int n = 0;
    for (int i = 0; i < s.count; i++)
        n += s.agents[i].busy;
    return n;
}
// What this agent waits on now, NULL when nothing: its newest wait or pane question, as the Pro's face (Diego,
// 2026-12-08). A pane question has a notice too, and its words are the notice's, which its own screens answer; a notice
// question with no row (a cloud agent's, or one from a daemon without needs rows) asks as well. A wait that is the newest
// is newer than any pane question, so its words come before the notice's. A card is never one: it stays behind the bell,
// and the face keeps the agent's last recap (Diego, 2026-12-03).
static const char *question_prompt(const char *id)
{
    const ht_need_t *row = ht_needs_of(&needs, id);
    if (row && row->kind == HT_NEED_WAIT) return row->text[0] ? row->text : "Needs your answer";
    for (int i = 0; i < s.notice_count; i++)
        if (s.notice[i].question && !strcmp(id, s.notice[i].agent_id))
            return s.notice[i].summary[0] ? s.notice[i].summary : "Needs your answer";
    if (row) return row->text[0] ? row->text : "Needs your answer";
    return NULL;
}
static bool is_question(const char *id)
{
    for (int i = 0; i < s.notice_count; i++)
        if (s.notice[i].question && !strcmp(id, s.notice[i].agent_id))
            return true;
    return ht_needs_of(&needs, id) != NULL;
}
static uint16_t color(unsigned rgb)
{
    // Hardware brightness dims text and artwork pixels equally.
    unsigned b = 100;
    if (rgb == HT_THEME_CANVAS) {
        // RGB565 has an extra green bit. Independently truncating a dim gray
        // makes it green; the neutral range has exact steps of 8.
        unsigned gray = (((rgb & 255) * b + 400) / 800) * 8;
        return ht_rgb(gray * 0x010101u);
    }
    return ht_rgb((((rgb >> 16) * b / 100) << 16) | ((((rgb >> 8) & 255) * b / 100) << 8) |
                  ((rgb & 255) * b / 100));
}
// The ground Focus stands on. One answer for the whole glass, not per screen: the inbox, lists
// and settings are on the same black as the home face, as they are in its design.
#define BG color(HT_THEME_FOCUS_CANVAS)
#define FG color(HT_THEME_TEXT)
#define DIM color(HT_THEME_SECONDARY)
#define ACCENT color(HT_THEME_ACCENT)
#define ERROR color(HT_THEME_ERROR)
#define SEL color(HT_THEME_SELECTION)
/*
 * Centre a block of width `w` on the face. One face now, so this is arithmetic rather than a seam —
 * kept because a centred block written as a literal x is a number nobody can check.
 */
#define FACE_CX(w) ((HT_WIDTH - (w)) / 2)
#define UI_FONT (&ht_mono_28)
/*
 * EVERY PAGE IS SET IN INTER (owner, 2026-10-02: "all pages, one font, drop Geist").
 *
 * The helpers below are the one seam: they measure proportional Inter (25 for what the mono 28 cell
 * said, 20 for the mono 20 chrome) instead of counting cells, cut a line that runs long with "…"
 * at whole letters, wrap at words, and keep every line inside the glass (r 230) by clipping it to the
 * chord at its own rows. Hit rects are never touched: a label is drawn inside the rect it was always
 * tapped in. The mono cells (UI_FONT, ht_mono_20) are only the size the layout is counted in.
 */
// The Inter face that stands in for a mono cell size: 20 for mono_20's chrome, 25 for the rest.
static const ht_font_t *focus_face_for(const ht_font_t *mono)
{
    return mono == &ht_mono_20 ? &ht_lv_inter_20.base : &ht_lv_inter_25.base;
}
// The x span a line of `h` px at `y` may ink inside r 230 (its far edge decides).
static void focus_chord(int y, int h, int *left, int *right)
{
    int a = abs(y - 233), b = abs(y + h - 233), dy = a > b ? a : b;
    int d2 = 230 * 230 - dy * dy, half = 0;
    while (d2 > 0 && (half + 1) * (half + 1) <= d2) half++;
    *left = 233 - half;
    *right = 233 + half;
}
// One Focus line in [x, x + w] and inside the chord at its rows: whole letters, "…" when it runs long.
// An empty line still makes its run (width 1), so a page keeps the same run count.
static void focus_put(ht_scene_t *f, int x, int y, int w, const ht_font_t *font, uint16_t ink, uint16_t bg,
                      const char *t, bool centred)
{
    int l, r;
    focus_chord(y, font->height, &l, &r);
    int left = x > l ? x : l, right = x + w < r ? x + w : r;
    char line[HT_TEXT_BYTES];
    int room = right - left;
    int tw = room > 0 ? ht_fit_width(line, sizeof line, t, room, font) : 0;
    if (tw <= 0) { line[0] = 0; tw = 1; }
    ht_text(f, centred ? left + (room - tw) / 2 : left, y, tw, font, ink, bg, line);
}
// Width of the `len` bytes at `p` in `font`; INT_MAX when they are too long for one run.
static int focus_span(const ht_font_t *font, const char *p, size_t len)
{
    char buf[HT_TEXT_BYTES];
    if (len >= sizeof buf) return INT_MAX;
    memcpy(buf, p, len);
    buf[len] = 0;
    return ht_measure(font, buf);
}
/*
 * The next wrapped line of `*cursor` in `w` px: words that fit, then the cursor moves past the spaces
 * (or the newline) it broke at. A word wider than the line is cut at a letter. Returns the line's end.
 */
static const char *focus_take(const char **cursor, const ht_font_t *font, int w)
{
    const char *start = *cursor, *fit = start, *q = start;
    bool have = false;
    for (;;) {
        const char *end = q;
        while (*end && *end != ' ' && *end != '\n') ht_utf8_next(&end);
        if (focus_span(font, start, (size_t)(end - start)) > w) {
            if (!have) {
                const char *c = start, *last = start;
                for (;;) {
                    const char *n = c;
                    if (!*n || *n == '\n') break;
                    ht_utf8_next(&n);
                    if (focus_span(font, start, (size_t)(n - start)) > w) break;
                    last = c = n;
                }
                if (last == start && *start && *start != '\n') ht_utf8_next(&last);
                *cursor = last;
                return last;
            }
            while (*fit == ' ') fit++;
            const char *stop = fit;
            while (stop > start && stop[-1] == ' ') stop--;
            *cursor = fit;
            return stop;
        }
        if (end > start) { fit = end; have = true; }
        if (!*end) { *cursor = end; return end; }
        if (*end == '\n') { *cursor = end + 1; return end; }
        q = end;
        while (*q == ' ') q++;
    }
}
static int focus_rows(const char *text, const ht_font_t *font, int w)
{
    const char *p = text ? text : "";
    int rows = 0;
    while (*p) { focus_take(&p, font, w); rows++; }
    return rows;
}
// The rows `text` wraps to in `width` px, in the face the page is set in.
static int ui_rows(const char *text, const ht_font_t *mono, int width)
{
    return focus_rows(text, focus_face_for(mono), width);
}
// Whether `text` fits `lines` rows of `width` px: every letter must be one Inter draws.
static bool ui_can_display(const char *text, const ht_font_t *mono, int width, int lines)
{
    const ht_pfont_t *face = ht_pfont(focus_face_for(mono));
    for (const char *p = text ? text : ""; *p;) {
        uint32_t cp = ht_utf8_next(&p);
        if (cp == '\n' || cp == ' ') continue;
        if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || cp > 0xffff) return false;
        int lo = 0, hi = face->count - 1;
        bool found = false;
        while (lo <= hi) {
            int mid = (lo + hi) / 2;
            if (face->codes[mid] == cp) { found = true; break; }
            if (face->codes[mid] < cp) lo = mid + 1; else hi = mid - 1;
        }
        if (!found) return false;
    }
    return focus_rows(text, &face->base, width) <= lines;
}
// Left-aligned wrapped lines at the face's own pitch, `lines` runs always.
static int ui_wrap(ht_scene_t *f, int x, int y, int w, int lines, int skip, const ht_font_t *mono,
                   uint16_t fg, const char *text)
{
    const ht_font_t *font = focus_face_for(mono);
    const char *p = text ? text : "";
    int row = 0, shown = 0;
    while (*p && shown < lines) {
        const char *start = p, *end = focus_take(&p, font, w);
        if (row++ < skip) continue;
        char line[HT_TEXT_BYTES];
        size_t n = (size_t)(end - start);
        if (n >= sizeof line) n = sizeof line - 1;
        memcpy(line, start, n);
        line[n] = 0;
        focus_put(f, x, y + shown * font->height, w, font, fg, BG, line, false);
        shown++;
    }
    while (*p) { focus_take(&p, font, w); row++; }   // the rows past the page, for the scroll limit
    while (shown < lines) {
        ht_text(f, x, y + shown * font->height, 1, font, fg, BG, "");
        shown++;
    }
    return row;
}
// One line of a page's own text: left-aligned at x, or centred in [x, x + w] when `centred`.
static void text_in(ht_scene_t *f, int x, int y, int w, const ht_font_t *mono, const char *t, uint16_t c,
                    bool centred)
{
    const ht_font_t *font = focus_face_for(mono);
    focus_put(f, x, y + (mono->height - font->height) / 2, w, font, c, BG, t, centred);
}
// The FACE_CX(w) blocks were meant centred; the others (a title beside its back arrow) start at x.
static void text(ht_scene_t *f, int x, int y, int w, const char *t, uint16_t c)
{
    text_in(f, x, y, w, UI_FONT, t, c, abs(2 * x + w - HT_WIDTH) <= 1);
}
static void center(ht_scene_t *f, int y, const char *t, uint16_t c)
{
    text_in(f, 40, y, HT_WIDTH - 80, UI_FONT, t, c, true);
}
// The wordmark shown while connecting, loading and updating: Inter Bold 48 on a 50 px line at y 208
// (design 2026-10-06, focus-project.html "Connecting").
static void render_brand(ht_scene_t *f)
{
    const ht_font_t *font = &ht_lv_inter_bold_48.base;
    int w = ht_measure(font, "Harness"), base = 208 + 50 / 2 + 48 * 93 / 256;
    ht_text(f, (HT_WIDTH - w) / 2, base - ht_pfont(font)->ascent, w, font, FG, BG, "Harness");
}
static void control(ht_scene_t *f, int x, int y, int w, const char *label, action_kind_t a,
                    int value, bool enabled)
{
    if (s.hit_count >= 24)
        return;
    int n = s.hit_count++;
    // 66, not 60: the target is the line plus a thumb's margin, and the line is ten pixels taller now.
    // Keeping 60 would have made the control smaller than its own text.
    s.hits[n] = (hit_t){{x, y - 14, w, 66}, a, value, enabled};
    uint16_t ink = enabled ? (a == A_STOP_YES ? ERROR : n == s.pressed ? ACCENT : FG) : DIM,
             ground = n == s.pressed ? SEL : BG;
    // Inter, centred in the rect it is tapped in
    const ht_font_t *font = focus_face_for(UI_FONT);
    focus_put(f, x, y + (UI_FONT->height - font->height) / 2, w, font, ink, ground, label, true);
}
static bool home_footer(action_kind_t action)
{
    // A_VOICE is the Focus face's [ say ]. It belongs here rather than on the A_PET path because a
    // bracket control is pressed and released like every other one, while A_PET reads a TAP as a boop
    // and only starts speech on a 650 ms hold — which is the pet's gesture, not a button's.
    return action == A_TABS || action == A_INBOX || action == A_AGENTS || action == A_RETURN ||
           action == A_CARRY_DROP || action == A_VOICE || action == A_TAB_LIST;
}
static bool hit_contains(const hit_t *hit, int x, int y)
{
    ht_rect_t r = hit->rect;
    return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
}
static void footer_control(ht_scene_t *f, int x, int w, const char *label,
                           action_kind_t action, bool enabled)
{
    if (s.hit_count >= 24) return;
    int n = s.hit_count++;
    bool inbox = action == A_INBOX;
    s.hits[n] = (hit_t){{x, (inbox ? 359 : 389), w, inbox ? 80 : 50}, action, 0, enabled};
    // These short footer labels are ASCII. The two targets stay separate and
    // retain a full finger-height hit area even at the bottom of the circle.
    // Inter 20, measured.
    const ht_font_t *font = &ht_lv_inter_20.base;
    int width = ht_measure(font, label);
    if (inbox && width > 276) width = 276;
    ht_text(f, x + (w - width) / 2, (inbox ? 385 : 399) + (ht_mono_20.height - font->height) / 2,
            width, font, enabled ? (inbox || n == s.pressed ? ACCENT : FG) : DIM,
            inbox && n == s.pressed ? SEL : BG, label);
}
static void heading(ht_scene_t *f, const char *title)
{
    control(f, 87, 67, 48, "<", A_HOME, 0, true);
    text(f, 147, 67, 252, title, FG);
}
/*
 * THE COMPANION SCREEN IS GONE, and so are Brightness and Sound from the list.
 *
 * Four rows is what a 466 circle holds between its chords, and every preference the device kept was
 * spending one of them. They live in the desktop app now (Settings > Autonomous robots), which is the
 * one surface with room to state a setting properly - see ui_settings_apply. What the glass keeps is
 * ACTIONS: things you do here because here is where your hand is. Nap is one, which is why it moved
 * into the list rather than leaving with the screen it was on.
 *
 * The settings themselves are unchanged in NVS and still applied. Only their screens went.
 */
static ht_character_mood_t character_mood(void)
{
    if (!s.connected)
        return HT_CHARACTER_OFFLINE;
    if (waiting())
        return HT_CHARACTER_ATTENTION;
    if (s.nap)
        return HT_CHARACTER_ASLEEP;
    if (!s.quiet && (s.pet_pose == 1 || s.pet_pose == 2))
        return HT_CHARACTER_BOOPED;
    if (!s.quiet && s.pet_pose == 3)
        return HT_CHARACTER_DONE;
    if (working() > 0)
        return HT_CHARACTER_WORKING;
    return HT_CHARACTER_IDLE;
}
static bool status_animated(void)
{
    if (s.nap || s.quiet || display_is_asleep() || s.touch_down)
        return false;
    return s.view == VOICE && !s.voice_review_preview && voice_status()[0];
}
static unsigned status_speed(void)
{
    return s.view == VOICE && !s.voice_start_pending && !s.voice_waiting &&
        audio_client_recording() ? 2 : 1;
}
static uint32_t status_wake_ms(uint32_t now)
{
    unsigned speed = status_speed();
    return (ht_shimmer_wake_ms(now * speed) + speed - 1) / speed;
}
static void dispatch(action_t a);   // the hold below acts at once; defined with the other actions
static void notice_expire(uint32_t now);
static bool question_view(view_t v);
// What a Needs you row waits for before it takes the screen, as it is at `now`: no time in it is later than that.
static ht_needs_guard_t needs_guard(uint32_t now)
{
    touch_stats_t touch;
    touch_stats(&touch);
    uint32_t since = now - s.last_touch;
    // A contact the driver swallows, after a bad reading or to wake the glass, is told to nobody here.
    if (touch.last_down_ms_ago < since) since = touch.last_down_ms_ago;
    return (ht_needs_guard_t){
        .connected = s.connected,
        .updating = s.view == OTA || fw_update_active(),
        .booting = s.loading,
        .voice = s.voice_open || s.voice_waiting || audio_client_active(),
        // An answer nobody confirmed stays pending for good: it is on its way no longer.
        .question = question_view(s.view) || (s.q.pending && !s.q.uncertain),
        .form = s.view == FORM,
        .draft = draft.page.active || s.view == DRAFT || s.view == DRAFT_OPTIONS,
        .selecting = s.view == SELECTION || selection.active || carry.pending || carry.active,
        .stopping = s.view == STOP,
        .switching = workspace.phase != HT_WORKSPACE_IDLE || s.pending_machine[0] || visit.pending ||
            (s.app_landing[0] && (int32_t)(now - s.app_deadline) < 0),
        // What became of the person's words: the messages of a voice, its draft, its answer to a question, and the face's
        // "Try again" after a voice that heard nothing.
        .told = s.voice_retry_until || (s.view == MESSAGE && (!strcmp(s.title, "Voice") || !strcmp(s.title, "Draft") ||
                                                              !strcmp(s.title, "Question changed"))),
        .finger = s.touch_down,
        .last_touch = now - since,
    };
}
// The row to open by itself now. None pushes a page that is up, or that a message gives way to again.
static const ht_need_t *needs_due(const ht_needs_guard_t *guard, uint32_t now)
{
    const ht_need_t *page = ht_needs_page(&needs);
    return ht_needs_due(&needs, guard, page && page->state == HT_NEED_OPENED, now);
}
static void surface_tick(uint32_t now)
{
    notice_flush_reads(now);
    notice_expire(now);
    if (s.error_until && (s.view != MESSAGE || (int32_t)(now - s.error_until) >= 0)) {
        if (s.view == MESSAGE && !message_over()) view(HOME);
        s.error_until = 0;
        change();
    }
    // Stopped goes home, or the "Updated" note goes, at its time.
    if (ota.until && (int32_t)(now - ota.until) >= 0) {
        ota.until = 0;
        ota.updated[0] = 0;
        if (s.view == OTA) view(HOME);
        change();
    }
    // Getting ready's piece moves when its frame is due, not at every tick: a change wakes the render task again at once.
    if (s.view == OTA && ota.step == OTA_WRITING && ota.pct < 0 && !display_is_asleep() &&
        (int32_t)(now - ota.frame_at) >= 0) change();
    needs_closed();
    // A welcome without needsText: that daemon answers no ask, so none is held or retried, and the page draws its line.
    if (!cable_client_supports(CABLE_FEATURE_NEEDS_TEXT) && ht_need_texts_forget(&need_texts) && s.view == NEEDS)
        change();
    char ask[2][16];
    needs_texts_ask(ask, ht_need_texts_tick(&need_texts, now, ask));
    if (ht_needs_tick(&needs, now)) change();
    ht_needs_guard_t guard = needs_guard(now);
    const ht_need_t *due = needs_due(&guard, now);
    if (due) needs_enter(due->id, true, now);
    if (due && s.view == NEEDS) display_wake();
    if (s.view == TABS && !display_is_asleep()) {
        if (ht_tab_carousel_tick(&tab_carousel, now)) change();
        tabs_sync();
    }
    if (s.view == APPS && !display_is_asleep() && ht_tab_carousel_tick(&app_carousel, now)) change();
    if (s.view == AGENTS && !display_is_asleep() &&
        ht_tab_carousel_tick(&pane_carousel, now)) change();
    if (s.view == INBOX && !display_is_asleep() &&
        ht_tab_carousel_tick(&inbox_carousel, now)) {
        int page = ht_tab_carousel_index(&inbox_carousel), row = notice_row(page);
        s.offset = row < 0 ? page : row;   // the page it settles on, rendered or not; past the last, the render's to bound
        change();
    }
    if (s.view == NEEDS && display_is_asleep() && needs_carousel.animating) {
        // Dark before they came to rest: nobody saw the page they were on their way to, and the settle would end on it
        // with whatever wakes the glass. They stay on the page they are at, which counts as it did (C7).
        ht_tab_carousel_reset(&needs_carousel, needs.count, needs.index);
        s.needs_turned = false;
        ht_needs_settled(&needs);   // at rest all the same: a page turned from is back at 0
        change();
    } else if (s.view == NEEDS && needs_carousel.animating) {
        if (ht_tab_carousel_tick(&needs_carousel, now)) change();
        needs_follow();   // also as they come to rest on the page already in the middle
    }
    uint8_t phase = status_animated() ? ht_shimmer_phase(now * status_speed()) : 0;
    if (phase != s.status_phase) { s.status_phase = phase; change(); }
    // The voice screen's listening scene runs while the finger is down (hold-to-talk); the pets do not.
    if (s.pet_next_ms && (((s.view == HOME || s.view == AGENT) && !s.touch_down) || s.view == VOICE) &&
        (int32_t)(now - s.pet_next_ms) >= 0) { s.pet_next_ms = 0; change(); }
    if (s.timer_at && (s.view == HOME || s.view == AGENT) && (int32_t)(now - s.timer_at) >= 0) { s.timer_at = 0; change(); }
    bool main = s.view == HOME || s.view == AGENT;
    bool visible = !display_is_asleep() &&
        ((main && s.connected && !s.loading) || s.view == VOICE);
    uint32_t held = now - s.touch_started;
    bool review_preview = cable_client_supports(CABLE_FEATURE_DRAFT) &&
        visible && s.view == VOICE && s.voice_open && !s.voice_search &&
        !s.voice_waiting && !s.voice_start_pending && audio_client_recording() &&
        (s.voice_return == HOME || s.voice_return == AGENT || s.voice_return == SELECTION || s.voice_return == NEEDS) &&
        s.touch_down && !s.touch_cancelled && gesture.live && !gesture.moved && !gesture.guarded &&
        pressed_action.kind == A_PET && held >= 650 && held <= 1800;
    if (review_preview != s.voice_review_preview) { s.voice_review_preview = review_preview; change(); }
    if (visible && main && s.touch_down && !s.touch_cancelled && gesture.live && !gesture.guarded &&
        pressed_action.kind == A_PET && !gesture.moved && held >= 650 && held < 5000) {
        // Enter directly. The opening contact is consumed until a real release,
        // so lifting or sliding after the hold cannot also select a tab.
        hold_open();
        return;
    }
    ht_character_mood_t mood = s.view == VOICE ?
        (!s.voice_start_pending && !s.voice_waiting && audio_client_recording() ? HT_CHARACTER_LISTENING : HT_CHARACTER_WORKING) :
        character_mood();
    if (ht_character_tick(&character, now, mood, s.quiet, visible,
                           s.touch_down && !s.touch_cancelled, s.last_x,
                           mood == HT_CHARACTER_LISTENING ? audio_client_input_level() : 0, s.character_activity))
        change();
}
static void page_controls(ht_scene_t *f, int count)
{
    // TAB_ROWS - 1, not a literal 3: the pager has to know how many rows the page actually shows.
    control(f, 111, 390, 60, "<", A_UP, 0, s.offset > 0);
    control(f, 183, 390, 108, "[home]", A_HOME, 0, true);
    control(f, 321, 390, 36, ">", A_DOWN, count, s.offset + TAB_ROWS - 1 < count);
}
static void render_workspace_preview(ht_scene_t *f)
{
    int i=workspace.choice;
    if (i<0 || i>=s.tab_count) return;
    hit_t links[4]={0};
    const char *primary = i==workspace.origin ? "release to stay" : "release to open";
    /*
     * The same face as command_face, in Inter: the heading, the workspace's name (30, two lines
     * centred, "..." past them), the context row (empty here), the primary line and the way out,
     * each centred in its target and clipped to the glass. The four targets are the same rects.
     */
    const ht_font_t *small = &ht_lv_inter_20.base, *big = &ht_lv_inter_30.base;
    const ht_rect_t *t = ht_command_targets;
    uint16_t ground[4];
    for (int k = 0; k < 4; k++) ground[k] = s.pressed == k ? SEL : BG;
    focus_put(f, t[0].x, t[0].y + (t[0].h - small->height) / 2, t[0].w, small, FG, ground[0], "workspaces", true);
    ht_lv_label_t l;
    ht_lv_label(&l, big, s.tabs[i].name[0] ? s.tabs[i].name : "Untitled", 340, 2, true);
    int top = t[1].y + (t[1].h - l.lines * big->height) / 2;
    for (int n = 0; n < l.lines; n++) {
        char line[HT_TEXT_BYTES];
        size_t len = l.line[n].len < sizeof line ? l.line[n].len : sizeof line - 1;
        memcpy(line, l.text + l.line[n].at, len);
        line[len] = 0;
        focus_put(f, 63, top + n * big->height, 340, big, FG, s.pressed == 1 ? SEL : BG, line, true);
    }
    focus_put(f, t[2].x, t[2].y + (t[2].h - small->height) / 2, t[2].w, small, ACCENT, ground[2], primary, true);
    focus_put(f, t[3].x, t[3].y + (t[3].h - small->height) / 2, t[3].w, small, FG, ground[3],
              "slide back to cancel", true);
    for (int k = 0; k < 4; k++) { links[k].rect = t[k]; s.hits[s.hit_count++] = links[k]; }   // as command_face's
}
/*
 * THE BLUE BELL — Focus's notification pill, as the LVGL firmware drew it: #006fff, fully
 * round, padded 13 px, always 32 px tall: the bell (FontAwesome, montserrat_14, the one icon face) and, 6 px on,
 * the count in Inter 20, each centred vertically in it. Three runs: box, bell, count. It sits at the bottom edge, where the
 * microphone was: the top belongs to the curved name. Not on the working face, where the pet's bubble says it.
 */
static void focus_bell(ht_scene_t *f, unsigned count, int bell_y)
{
    enum { BELL_H = 32, BELL_PAD_H = 13, BELL_GAP = 6 };
    const ht_font_t *bf = &ht_lv_montserrat_14.base, *cf = &ht_lv_inter_20.base;
    char text[16];
    snprintf(text, sizeof text, "%u", count);
    int bw = ht_measure(bf, HT_LV_BELL), cw = ht_measure(cf, text);
    int h = BELL_H, box_w = 2 * BELL_PAD_H + bw + BELL_GAP + cw;
    int x = (HT_WIDTH - box_w) / 2;
    uint16_t blue = color(0x006fff), ink = color(0xeaeaf0);
    ht_box(f, x, bell_y, box_w, h, h / 2, blue, blue);
    ht_text(f, x + BELL_PAD_H, bell_y + (h - bf->height) / 2, bw, bf, ink, blue,
            HT_LV_BELL);
    ht_text(f, x + BELL_PAD_H + bw + BELL_GAP, bell_y + (h - cf->height) / 2, cw, cf, ink, blue, text);
}
// "Updated to X" over the home face (mockup/ota): for 3 s from the first time the face shows after the boot that
// confirmed X, then it goes by itself; a tap closes it sooner (habitat_touch).
static void render_updated(ht_scene_t *f)
{
    if (!ota.updated[0]) return;
    if (!ota.until) { ota.until = ms() + 3000; if (!ota.until) ota.until = 1; }
    const unsigned PILL = 0x141416;   // the mockup's pill
    const ht_font_t *font = &ht_lv_inter_med_26.base;
    char line[48];
    snprintf(line, sizeof line, "Updated to %s", ota.updated);
    uint16_t fill = color(PILL);
    int y = 233 - font->height / 2, tick = ht_measure(font, HT_DONE);
    ht_box(f, 63, 233 - 46, 340, 92, 46, fill, fill);
    ht_text(f, 115 - tick / 2, y, tick, font, color(HT_THEME_VOICE), fill, HT_DONE);
    ht_text(f, 145, y, ht_measure(font, line), font, FG, fill, line);
}
static void render_home(ht_scene_t *f)
{
    s.pet_next_ms = 0; s.timer_at = 0;
    if (!s.connected || s.loading) {
        render_brand(f);
        // Loading (the boot before the first list, or a daemon that answered and whose list is on its way): the
        // wordmark alone. Otherwise say where the dial is stuck, two lines at most, centred under the wordmark
        // (its ink ends near y 260) and well inside the glass.
        const char *hint = s.loading ? NULL
                         : s.link_hint == UI_LINK_HINT_NO_COMPUTER ? "No computer found. Check the USB cable."
                         : s.link_hint == UI_LINK_HINT_OPEN_APP ? "Open Harness Device on your computer." : NULL;
        const ht_font_t *font = focus_face_for(UI_FONT);
        for (int row = 0; hint && *hint && row < 2; row++) {
            const char *start = hint, *end = focus_take(&hint, font, 336);
            char line[HT_TEXT_BYTES];
            snprintf(line, sizeof line, "%.*s", (int)(end - start), start);
            focus_put(f, FACE_CX(336), 284 + row * font->height, 336, font, DIM, BG, line, true);
        }
        return;
    }
    ht_focus_set_hold_apps(hold_picks_app());   // the face's hint names what a hold opens
    if (workspace.touching && workspace.moved && !workspace.cancelled) { render_workspace_preview(f); return; }
    agent_t *a = active();
    // The top caption belongs to the current pane; only completed work gets
    // a recap. The bell has its own lower target, outside the voice surface.
    const char *recap = a && !a->busy && a->recap_ready && s.connected && !s.loading &&
        !s.nap && !s.voice_retry_until && !carry.active && !carry.error[0] ? a->preview : NULL;
    /*
     * An open question takes the recap's place, on this face, where the person already is. It is
     * shown to be READ: the answer is given in the app, so the face grows no buttons and no other
     * screen opens for it. A turn's recap would be last turn's news; the question is what the agent
     * is waiting on now.
     */
    const char *asked = a && s.connected && !s.loading && !carry.active && !carry.error[0] ?
        question_prompt(a->id) : NULL;
    if (asked) recap = asked;
    // A live turn can outlast its terminal footer (or have no readable footer).
    // Keep its busy state visible while more specific activity is unavailable.
    // An agent with a question open is not working, whatever its turn says: it is waiting on this
    // person. The face says so instead of a "Working" that sends them nowhere.
    const char *activity = a && s.connected && !s.loading && !s.nap && is_question(a->id) ?
        "Needs your answer" : a && a->busy && s.connected && !s.loading && !s.nap ?
        (a->tool[0] ? a->tool : "Working") : "";
    // The hint takes the activity's row too: a working agent would otherwise hide it behind its verb.
    if (s.voice_retry_until && s.hint[0]) activity = "";
    // The face has a row for the name and one for `activity`, so the name stays still.
    const char *caption = a ? a->name : "Choose a pane";
    bool bell = !s.voice_retry_until && !carry.active && !carry.error[0] && !visit.available;
    unsigned unread = needs_bell(a ? a->id : NULL);
    bell = bell && unread > 0;
    char status[100];
    if (s.voice_retry_until) snprintf(status, sizeof status, "%s", s.hint[0] ? s.hint : "Try again");
    else status[0] = 0;
    // Seconds since THIS DIAL heard about the turn, not since it began: turn.started carries no
    // timestamp. The staleness fuse (BUSY_FUSE_MS, ui_prune_stale_busy) is what keeps this from counting a
    // turn nobody is running any more.
    // 0 = unknown (not busy, no start stamp, or under a second): nothing is drawn. The same stamp sets the
    // redraw deadline: the text only changes when fmt_elapsed's displayed unit does (elapsed.h), not every tick.
    uint32_t since_ms = a && a->busy && a->busy_ms && !is_question(a->id) ? ms() - a->busy_ms : 0;
    uint32_t since = since_ms / 1000;
    s.timer_at = 0;
    if (since) {
        uint32_t next = fmt_elapsed_next_ms(since), frac = since_ms % 1000;
        if (next > frac) { s.timer_at = ms() + next - frac; if (!s.timer_at) s.timer_at = 1; }
    }
    uint32_t clock = ms() | 1;
    // A notice arrives: the count went up. Its time drives the pet's alert bubble (focus.c THE ALERT); one that is
    // already up rings again without popping in (set below, once the face knows the pet).
    bool again = unread > s.bell_unread && s.bell_unread && s.notice_ms;
    if (unread > s.bell_unread) s.notice_ms = clock;
    s.bell_unread = unread;
    ht_character_face_t f_ = {.recipient = caption, .status = bell ? "" : status,
        .engine = a ? a->engine : "",
        .activity = activity,
        .chat = s.machine_view && a ? face_app(a->host) : NULL,   // the app under the name, grey on the curve
        .elapsed = since,
        .mood = character_mood(), .pose = character.motion.reaction.pose,
        .asking = a && is_question(a->id),
        .clock_ms = (s.quiet || display_is_asleep()) ? 0 : clock,   // the pet's loop
        .notice_ms = bell ? s.notice_ms : 0,
        .notices = bell ? (uint16_t)(unread > 65535 ? 65535 : unread) : 0,
        .footer_action = carry.active || carry.error[0] || visit.available,
        .foreground = FG};
    if (!carry.active && carry.error[0]) f_.status = "Text expired";
    // Chef or builder: drawn once as the working scene starts showing for this agent, kept while it shows.
    ht_focus_pick_working(&s.working_pick, &f_, recap, a ? a->id : "", esp_random);
    if (again) {
        s.notice_ms = (clock - ht_focus_alert_pop_ms(&f_)) | 1;
        f_.notice_ms = bell ? s.notice_ms : 0;
    }
    // A tap on an agent without V only says where it lives, so its resting face must not invite talking.
    ht_focus_set_voice(!a || !(a->caps_off & CABLE_CAP_V));
    ht_character_face(f, &character, &f_, ACCENT, recap);
    s.pet_next_ms = ht_focus_pet_next_ms(&f_, recap);
    // The working face says it with the pet's bell bubble; the other faces keep the pill at 400.
    ht_rect_t bubble = {0};
    bool told = bell && ht_focus_alert_shown(&f_, recap, &bubble);
    int bell_y = 400;
    if (bell && !told) focus_bell(f, unread, bell_y);
    s.status_phase = 0;   // the home face has no shimmer: only the voice screen's lower arc sweeps
    for (int i = 0; i < f->count; i++)
        if (f->runs[i].arc == 1) f->runs[i].fg = FG;
    if ((carry.active || carry.error[0]) && visit.available) {
        footer_control(f, 95, 156, "[return]", A_RETURN, s.connected && !visit.pending);
        footer_control(f, 263, 108, "[drop]", A_CARRY_DROP, true);
    } else if (carry.active || carry.error[0]) {
        footer_control(f, 113, 240, "[ drop text ]", A_CARRY_DROP, true);
    } else if (visit.available) {
        footer_control(f, 113, 240, "[ return ]", A_RETURN, s.connected && !visit.pending);
    }
    if (!carry.active && !carry.error[0] && !visit.available) {
        // The name opens the pane picker. The tab list is a hold on the face (A_PET below).
        s.hits[s.hit_count++] = (hit_t){{83, 0, 300, 66}, A_AGENTS, 0, true};
    }
    // The badge's own target follows it, at the bottom.
    if (bell && !told) s.hits[s.hit_count++] = (hit_t){{83, bell_y - 18, 300, 84}, A_INBOX, 0, unread > 0};
    // The pet's bell bubble opens it too, with a finger's margin round it.
    if (told && bubble.w) s.hits[s.hit_count++] = (hit_t){{bubble.x - 14, bubble.y - 14, bubble.w + 28, bubble.h + 28}, A_INBOX, 0, true};
    // The bell and the pet never share a target, even when the bell is
    // hidden or its count changes under a finger. The whole face below the name starts voice, down to the
    // bottom edge; the bell's target, registered above, wins there.
    s.hits[s.hit_count++] = (hit_t){{0, 66, HT_WIDTH, HT_HEIGHT - 66}, A_PET, 0, true};
    render_updated(f);
}
/*
 * FOCUS'S LISTS SPEAK THE AGENT SCREEN'S TYPE (owner, 2026-09-30), in the one font of the "Kindle dark" layout (owner,
 * 2026-10-03: Inter, SF Compact's open look-alike, everywhere): Inter 20 for the grey title straight across the top, Inter 30 for a
 * pane or tab row, and the one button the tab pill's own shape in Inter 25.
 */
static void focus_centred(ht_scene_t *f, int y, int room, const ht_font_t *font, uint16_t ink,
                          uint16_t bg, const char *text)
{
    // One line of at most `room` px: whole letters, then "..." when the name runs past it.
    char line[HT_TEXT_BYTES];
    snprintf(line, sizeof line, "%s", text);
    int w = ht_measure(font, line);
    if (w > room) {
        size_t n = strlen(line);
        for (;;) {
            while (n && ((uint8_t)line[n - 1] & 0xc0) == 0x80) n--;   // back over a letter's tail
            if (n) n--;
            while (n && line[n - 1] == ' ') n--;
            if (n + 4 > sizeof line) continue;
            memcpy(line + n, "...", 4);
            w = ht_measure(font, line);
            if (w <= room || !n) break;
        }
    }
    if (w <= 0) w = 1;
    ht_text(f, (HT_WIDTH - w) / 2, y, w, font, ink, bg, line);
}
// A line of the update's pages, centred on the face around its middle `y`, as the mockup places it.
static void ota_line(ht_scene_t *f, int y, const ht_font_t *font, uint16_t ink, const char *text)
{
    focus_centred(f, y - font->height / 2, 340, font, ink, BG, text);
}
/*
 * THE UPDATE'S PAGES (mockup/ota, Diego 2026-12-03: the bar in the middle, green): getting ready, writing, restarting,
 * stopped. The mockup's words and middles (around 233) in the nearest Inter faces. Nothing on them takes a touch.
 */
static void render_ota(ht_scene_t *f)
{
    const ht_font_t *big = &ht_lv_inter_36.base, *head = &ht_lv_inter_30.base, *mid = &ht_lv_inter_25.base,
                    *small = &ht_lv_inter_20.base;
    const unsigned TRACK = 0x1f1f22;   // the mockup's bar track
    uint16_t green = color(HT_THEME_VOICE), track = color(TRACK);
    char line[48];
    if (ota.step == OTA_STOPPED) {
        ota_line(f, 193, head, ERROR, "Update stopped");
        ota_line(f, 245, mid, FG, "Nothing changed.");
        ota_line(f, 279, mid, FG, "It tries again next time.");
        return;
    }
    if (ota.step == OTA_RESTARTING) {
        ht_box(f, 83, 253, 300, 18, 9, green, green);
        ota_line(f, 203, big, FG, "Restarting\xe2\x80\xa6");
        snprintf(line, sizeof line, "Installed %s", ota.to);
        ota_line(f, 307, mid, DIM, line);
        return;
    }
    bool ready = ota.pct < 0;
    ota_line(f, ready ? 171 : 147, ready ? big : head, FG, "Updating");
    // "<old>  →  <new>" centred as one line. Inter has no arrow: it is Geist Mono's, a run of its own.
    int y = ready ? 219 : 193, gap = 2 * mid->width, arrow = ht_right_24.width;
    int from = ht_measure(mid, ota.from), to = ht_measure(mid, ota.to);
    int x = (HT_WIDTH - from - to - arrow - 2 * gap) / 2;
    ht_text(f, x, y - mid->height / 2, from, mid, DIM, BG, ota.from);
    ht_text(f, x + from + gap, y - ht_right_24.height / 2, arrow, &ht_right_24, DIM, BG, "\xe2\x86\x92");
    ht_text(f, x + from + 2 * gap + arrow, y - mid->height / 2, to, mid, DIM, BG, ota.to);
    int bar = ready ? 263 : 233;
    ht_box(f, 83, bar, 300, 18, 9, track, track);
    if (ready) {
        // No percent before the erase ends: a 60 px piece runs back and forth along the track, 1.2 s each way, ten
        // frames a second.
        uint32_t now = ms(), t = now % 2400;
        ota.frame_at = now + 100;
        ht_box(f, 83 + (int)(t < 1200 ? t : 2400 - t) / 5, bar, 60, 18, 9, green, green);
        ota_line(f, 309, small, DIM, "Getting ready\xe2\x80\xa6");
        ota_line(f, 363, small, DIM, "Keep the cable connected");
        return;
    }
    int filled = 300 * ota.pct / 100;
    if (ota.pct > 0) ht_box(f, 83, bar, filled < 18 ? 18 : filled, 18, 9, green, green);
    snprintf(line, sizeof line, "%d%%", ota.pct);
    ota_line(f, 289, big, FG, line);
    ota_line(f, 345, small, DIM, "Keep the cable connected");
}
/*
 * One line of a moving name, cut to whole letters between x `left` and `right` so it stays on the
 * round glass. A letter's share is measured with its neighbours, so kerning is kept.
 */
static void focus_clipped(ht_scene_t *f, int x, int y, const ht_font_t *font, uint16_t ink,
                          const char *line, size_t len, int left, int right)
{
    char text[HT_TEXT_BYTES];
    if (len >= sizeof text) len = sizeof text - 1;
    memcpy(text, line, len);
    text[len] = 0;
    char probe[HT_TEXT_BYTES];
    const char *p = text;
    while (*p && x < left) {
        const char *q = p;
        ht_utf8_next(&q);
        snprintf(probe, sizeof probe, "%.*s", (int)(q - text), text);
        int to = ht_measure(font, probe);
        snprintf(probe, sizeof probe, "%.*s", (int)(p - text), text);
        x += to - ht_measure(font, probe);
        p = q;
    }
    const char *end = p;
    for (const char *q = p; *q;) {
        ht_utf8_next(&q);
        snprintf(probe, sizeof probe, "%.*s", (int)(q - p), p);
        if (x + ht_measure(font, probe) > right) break;
        end = q;
    }
    snprintf(probe, sizeof probe, "%.*s", (int)(end - p), p);
    int w = ht_measure(font, probe);
    if (w > 0) ht_text(f, x, y, w, font, ink, BG, probe);
}
// A title word as the lists' header draws it, centred between `left` and `left + width`.
static void focus_spaced(ht_scene_t *f, int left, int width, uint16_t ink, uint16_t bg, const char *title)
{
    enum { TITLE_Y = 62 };
    const ht_font_t *small = &ht_lv_inter_20.base;
    // A letter to a run, which is how the spacing is drawn.
    int tw = 0;
    for (const char *c = title; *c; c++) { char one[2] = {*c, 0}; tw += ht_measure(small, one) + 2; }
    int tx = left + (width - (tw - 2)) / 2;
    for (const char *c = title; *c; c++) {
        char one[2] = {*c, 0};
        int w = ht_measure(small, one);
        ht_text(f, tx, TITLE_Y, w, small, ink, bg, one);
        tx += w + 2;
    }
}
/*
 * The top of Focus's lists: the 60 x 32 close pill at y 16 (tabs use Done below) —
 * the way back, in place of a ← — and the list's name in grey Inter 20 (inter_20: the "Kindle dark"
 * style of the curved name and the pane names, in Inter since owner 2026-10-03), letter-spaced 2, at y 62.
 */
static void focus_header(ht_scene_t *f, const char *title)
{
    // No close pill (owner, 2026-10-06: one too many): Done, or a tap on the chosen name, leaves.
    focus_spaced(f, 0, HT_WIDTH, color(0x4c4c4c), BG, title);
}
/*
 * THE TABS | APPS SWITCH (mockup tabs-apps-options, "2 · Pill"): the title of TABS, and of the APPS it opens, becomes a
 * 168 x 36 pill at y 58 split into two 84 px cells; the selected cell is filled #1e1e1e, a 81 x 30 box inset 3 px. The
 * words keep the title's Inter 20 letter-spaced 2 (59 px each), centred in their cells: the mockup's Inter 17 is no
 * font on the dial, and a font for two words is flash spent. Each half of the band above the pages (y 30 to 108) is
 * its cell's target, generous for a thumb; the selected cell's does nothing.
 */
static void focus_switch(ht_scene_t *f, bool apps)
{
    enum { PILL_X = 149, PILL_Y = 58, PILL_W = 168, PILL_H = 36, CELL = PILL_W / 2, INSET = 3, CELL_H = PILL_H - 2 * INSET };
    enum { HIT_Y = 30, HIT_W = 150, HIT_H = 78 };
    uint16_t filled = color(0x1e1e1e);
    ht_box(f, PILL_X, PILL_Y, PILL_W, PILL_H, PILL_H / 2, BG, color(0x2c2c2c));
    ht_box(f, apps ? PILL_X + CELL : PILL_X + INSET, PILL_Y + INSET, CELL - INSET, CELL_H, CELL_H / 2, filled, filled);
    // A text run fills its bg, so the selected word takes the cell's fill.
    focus_spaced(f, PILL_X, CELL, color(apps ? 0x3a3a3a : 0x8a8a8a), apps ? BG : filled, "TABS");
    focus_spaced(f, PILL_X + CELL, CELL, color(apps ? 0x8a8a8a : 0x3a3a3a), apps ? filled : BG, "APPS");
    s.hits[s.hit_count++] = (hit_t){{PILL_X + CELL - HIT_W, HIT_Y, HIT_W, HIT_H}, A_SWITCH_TABS, 0, apps};
    s.hits[s.hit_count++] = (hit_t){{PILL_X + CELL, HIT_Y, HIT_W, HIT_H}, A_SWITCH_APPS, 0, !apps};
}
/*
 * FOCUS'S PANE PICKER (design 2026-10-06, focus-project.html "Panes"): the close pill and "PANES" on top, the panes
 * paged like the tabs (focus_carousel) — the chosen one large and green in the middle, its neighbours fading at the
 * edges — and a green Done at the foot. Browsing changes nothing; Done or a tap on a page opens that pane, the cross
 * goes back. It replaced the column of cards (owner, 2026-10-01).
 */
static void focus_carousel(ht_scene_t *f, const ht_tab_carousel_t *c, int count, const char *(*label)(int),
                           action_kind_t pick, void (*under)(ht_scene_t *, int, int));   // with the tabs, below
static const char *pane_label(int i)
{
    return s.agents[i].name[0] ? s.agents[i].name : "Untitled";
}
static void render_agents(ht_scene_t *f)
{
    uint16_t fg = color(0xeaeaf0), pressed_fill = color(0x30333f);   // the Choose-a-tab pill's ink and press
    focus_header(f, "PANES");
    int count = s.count, current = s.active;
    if (!count) {
        /*
         * NO PANES (design 2026-10-06, focus-project.html "Panes, none"): "No panes in / this tab." on two Inter 44
         * lines 52 px apart, centred on the glass (181..285), and under it the door to the tab list, "Choose a tab":
         * a 260 x 64 pill at (103, 333), #171718 with a #3a3f4b rim, Inter 28. Loading says so on one line; the
         * second line's run stays, empty.
         */
        enum { LINE = 52, BUTTON_X = 103, BUTTON_Y = 333, BUTTON_W = 260, BUTTON_H = 64 };
        const ht_font_t *big = &ht_lv_inter_44.base, *pf = &ht_lv_inter_28.base;
        static const char *const empty[2] = {"No panes in", "this tab."};
        bool loading = s.loading;
        int lines = loading ? 1 : 2, top = 233 - lines * LINE / 2;
        for (int n = 0; n < 2; n++) {
            const char *text = n >= lines ? "" : loading ? "Loading..." : empty[n];
            int w = text[0] ? ht_measure(big, text) : 1;
            ht_text(f, (HT_WIDTH - w) / 2, top + n * LINE + (LINE - big->height) / 2, w, big, FG, BG, text);
        }
        int n = s.hit_count++, w = ht_measure(pf, "Choose a tab");
        s.hits[n] = (hit_t){{BUTTON_X - 20, BUTTON_Y - 12, BUTTON_W + 40, BUTTON_H + 24}, A_TABS, 0, s.connected};
        uint16_t pill = n == s.pressed ? pressed_fill : color(0x171718);
        ht_box(f, BUTTON_X, BUTTON_Y, BUTTON_W, BUTTON_H, BUTTON_H / 2, pill, color(0x3a3f4b));
        ht_text(f, (HT_WIDTH - w) / 2, BUTTON_Y + (BUTTON_H - pf->height) / 2, w, pf, s.connected ? fg : DIM, pill,
                "Choose a tab");
        return;
    }
    // The panes as the tabs are paged (design 2026-10-06): the pane on the face is the one the pages open on; a pane
    // that comes or goes keeps them in step. Done (green, at the foot) and a tap on the chosen page open it.
    if (pane_carousel.count != count)
        ht_tab_carousel_reset(&pane_carousel, count, current >= 0 && current < count ? current : 0);
    focus_carousel(f, &pane_carousel, count, pane_label, A_AGENT, NULL);
    ht_text(f, (HT_WIDTH - ht_done_28.width) / 2, 400, ht_done_28.width, &ht_done_28,
            s.connected ? color(HT_THEME_VOICE) : DIM, BG, HT_DONE);
    s.hits[s.hit_count++] = (hit_t){{83, 392, 300, 74}, A_AGENT, ht_tab_carousel_index(&pane_carousel), s.connected};
}
static void render_agent(ht_scene_t *f)
{
    render_home(f); // One companion surface; changing panes only changes its recipient.
}
static bool question_view(view_t v)
{
    return v == QUESTION || v == CHOICE || v == ANSWER_REVIEW;
}
// THREE ROWS, NOT FIVE. Five at 38 px run 146 -> 336, past the position line; three end at 260.
// A page is 348 / 17 = 20 cells x 3 = 60 characters, where it used to be 29 x 5 = 145 — so a long
// question is three pages now, not one. That is the honest cost of the size.
#define Q_ROWS 3
static int question_rows(const char *value)
{
    return ui_rows(value, UI_FONT, 348);
}
static void question_text(ht_scene_t *f, const char *value)
{
    int rows = question_rows(value), last = rows > Q_ROWS ? rows - Q_ROWS : 0;
    if (s.offset > last) s.offset = last;
    if (s.offset < 0) s.offset = 0;
    ui_wrap(f, FACE_CX(348), 146, 348, Q_ROWS, s.offset, UI_FONT, FG, value);
    char position[40];
    if (rows > Q_ROWS) snprintf(position,sizeof position,"%d-%d / %d  drag to read",s.offset+1,s.offset+Q_ROWS,rows);
    else if (s.view==CHOICE) COPY(position,"drag for choices");
    else position[0] = 0;
    // mono_20 at 276: this is chrome ABOUT the text, not the text.
    if (!s.q.speech_error[0]) text_in(f, FACE_CX(296), 276, 296, &ht_mono_20, position, DIM, true);
}
static void render_question(ht_scene_t *f)
{
    heading(f, s.q.name[0] ? s.q.name : "Question");
    if (s.q.loading) {
        center(f, 214, "Reading the question...", DIM);
        control(f, 122, 346, 187, "[ later ]", A_HOME, 0, true);
        return;
    }
    if (s.q.error[0] || !s.q.valid || !s.q.supported) {
        // A plan to approve, or a shape the inbox refused, opens to what is asked instead of a sentence that names
        // nothing (2026-11-18). Only words Inter draws in full: a missing letter would read as a different question.
        const char *prompt = s.q.item[0].prompt;
        bool words = !s.q.error[0] && s.q.valid && prompt[0] && ui_can_display(prompt, UI_FONT, 336, INT_MAX);
        ui_wrap(f, FACE_CX(336), 173, 336, 5, 0, UI_FONT, words ? FG : DIM,
            words ? prompt : s.q.error[0] ? s.q.error : !s.q.valid ? "Answered elsewhere." : "This question needs the desktop.");
        control(f, 116, 346, 238, "[ on desktop ]", A_DESKTOP, 1, s.connected);
        return;
    }
    question_item_t *q = &s.q.item[s.q.index];
    char label[40]; snprintf(label,sizeof label,"question %d / %d",s.q.index+1,s.q.count);
    text(f, FACE_CX(216), 109, 216, label, DIM);
    question_text(f, q->prompt);
    if (s.q.speech_error[0]) ui_wrap(f,FACE_CX(312),319,312,2,0,&ht_mono_20,ERROR,s.q.speech_error);
    if (!agent_allows(s.q.agent, CABLE_CAP_A)) {
        // Its app takes no answer from here, and the prompt names where to answer. The loading question's own
        // [ later ], so it stays put when the question loads.
        control(f, 122, 346, 187, "[ later ]", A_HOME, 0, true);
        return;
    }
    if (q->can_text && agent_allows(s.q.agent, CABLE_CAP_V)) {
        /*
     * UP TO y=336, AND THE RIM IS WHY.
     *
     * At 17 px a cell these labels are 119 + 85 + 102 = 306 px of text. The chord at y=417, where the
     * old row ended, is 143 px — the outer two would have been cut in half by the glass. At 336 the
     * chord is 364 and the row fits with margin.
     *
     * "[choices]" (153 px) went with it: three labels at this size do not share a line on a circle.
     * The choices screen is still one drag away, which is what the position line says.
     */
    control(f, 54, 336,119,"[later]",A_HOME,0,true);
        control(f, 184, 336,119,q->draft[0] ? "[draft]" : "[say]",
                q->draft[0] ? A_QUESTION_REVIEW : A_QUESTION_SAY,0,!s.q.pending);
        control(f, 313, 336,102,"[next]",A_QUESTION_CHOICES,0,!s.q.pending);
    } else {
        control(f, 79, 346,153,"[ later ]",A_HOME,0,true);
        control(f, 236, 346,153,"[choices]",A_QUESTION_CHOICES,0,!s.q.pending);
    }
}
static void render_choices(ht_scene_t *f)
{
    heading(f, s.q.name);
    question_item_t *q = &s.q.item[s.q.index];
    char label[64]; snprintf(label,sizeof label,"%s %d / %d",q->multi ? "choose any" : "choose one",s.q.choice+1,q->count);
    text(f, FACE_CX(252), 109, 252, label, DIM);
    question_text(f, q->options[s.q.choice]);
    bool chosen = (q->selected & (1u << s.q.choice)) != 0;
    control(f, FACE_CX(204), 300, 204, chosen ? "[ selected ]" : "[ select ]", A_CHOICE, s.q.choice, !s.q.pending);
    // 366, where the chord is 380. At the old 387 two labels of 102 + 136 would not have cleared it.
    control(f, 88, 366, 102, "[back]", A_QUESTION_BACK, 0, true);
    control(f, 258, 366, 136, "[review]", A_QUESTION_REVIEW, 0, q->selected && !s.q.pending);
}
static void render_answer_review(ht_scene_t *f)
{
    heading(f, s.q.name);
    if (s.q.error[0]) {
        ui_wrap(f,FACE_CX(336),166,336,5,0,UI_FONT,DIM,s.q.error);
        control(f, 116, 346,238,"[ on desktop ]",A_DESKTOP,1,s.connected);
        return;
    }
    question_item_t *q = &s.q.item[s.q.index];
    char label[40]; snprintf(label,sizeof label,"answer %d / %d",s.q.index+1,s.q.count);
    text(f,FACE_CX(216),109,216,label,DIM);
    question_text(f,q->answer);
    if (s.q.speech_error[0]) ui_wrap(f,FACE_CX(312),319,312,2,0,&ht_mono_20,ERROR,s.q.speech_error);
    if (s.q.pending) { center(f, 346, "Waiting...", DIM); return; }
    int footer_y = q->draft[0] ? 332 : 366;
    control(f,q->draft[0] ? 54 : 88,footer_y,102,"[back]",A_QUESTION_BACK,0,true);
    if (q->draft[0]) control(f,176,footer_y,119,"[again]",A_QUESTION_SAY,0,true);
    control(f,q->draft[0] ? 313 : 258,footer_y,102,s.q.index+1 < s.q.count ? "[next]" : "[send]",
        A_ANSWER,0,s.connected && !s.q.pending && (q->selected || q->draft[0]));
}
static const char *settings_item(int wanted, action_kind_t *action)
{
    static const struct { const char *label; action_kind_t action; uint32_t feature; } items[] = {
        {"Inbox", A_INBOX, 0}, {"Machines", A_MACHINES, 0},
        {"Model", A_MODELS, 0}, {"Stop current turn", A_STOP, 0},
        {"Nap", A_NAP, 0},
        {"Find Harness", A_FIND, CABLE_FEATURE_FORM},
        {"New Harness", A_FORM, CABLE_FEATURE_FORM},
        {"Latest output", A_LATEST, CABLE_FEATURE_VISIT},
        {"Select text", A_SELECT_BEGIN, CABLE_FEATURE_SELECTION},
    };
    for (unsigned i = 0; i < sizeof items / sizeof items[0]; i++) {
        if (items[i].feature && !cable_client_supports(items[i].feature)) continue;
        if (wanted-- == 0) {
            if (action) *action = items[i].action;
            return items[i].label;
        }
    }
    return NULL;
}
static int settings_count(void)
{
    int count = 0;
    while (settings_item(count, NULL)) count++;
    return count;
}
static void tabs_move(int dy)
{
    // Move by one name while the finger is down, rather than paging by three
    // after release. The existing gesture recognizer owns tap cancellation.
    s.tab_drag += dy;
    int step = s.tab_drag / TAB_ROW_HEIGHT;
    if (!step) return;
    s.tab_drag %= TAB_ROW_HEIGHT;
    int count = s.view == AGENTS ? s.count : s.view == SETTINGS ? settings_count() : s.tab_count;
    int last = count > TAB_ROWS ? count - TAB_ROWS : 0;
    int next = s.offset + step;
    if (next < 0) next = 0;
    if (next > last) next = last;
    if (next != s.offset) { s.offset = next; change(); }
    else s.tab_drag = 0; // Overscroll never builds up travel to undo on reversal.
}
/*
 * FOCUS'S TABS AND PANES (design 2026-10-06, focus-project.html "Tabs", "Panes"): the close pill and "TABS" / "PANES"
 * on top, Done at the foot, and between them a carousel of 320 px pages (focus_carousel). The chosen tab, in the middle, is Inter 44 in green, a name of several words
 * on two lines split where their lengths balance, each line at most 300 px; its neighbours peek in at the edges in
 * Inter 28, #6a6962 at 70 %, fading into the black (the design's two masks: the carousel's 7 % / 84 % ramps and the
 * label's own 105 px one) — drawn a letter to a run, each letter darkened for where it stands, since the panel has
 * no alpha. Pages follow the finger (the shared carousel, HT_TAB_PITCH px a tab, drawn here 320 px a tab).
 * Fixed run slots, so the count never moves: two lines for the chosen tab, FADE_SLOTS letters a neighbour.
 */
static void tab_split(const char *name, char *one, char *two, size_t cap)
{
    // The word break whose two halves differ least in letters, among the breaks whose first line fits the 300 px line
    // in Inter 44 (so a long name keeps its opening words whole and the second line ends in "…"); one word stays one
    // line, and a first word wider than the line is cut on its own.
    const ht_font_t *big = &ht_lv_inter_44.base;
    int best = -1, diff = 1 << 30, total = 0, first = -1;
    for (const char *p = name; *p;) { ht_utf8_next(&p); total++; }
    int letters = 0;
    for (const char *p = name; *p;) {
        if (*p == ' ' && p != name) {
            if (first < 0) first = (int)(p - name);
            snprintf(one, cap, "%.*s", (int)(p - name), name);
            int d = abs(letters - (total - letters - 1));
            if (ht_measure(big, one) <= 300 && d < diff) { diff = d; best = (int)(p - name); }
        }
        ht_utf8_next(&p);
        letters++;
    }
    if (best < 0) best = first;
    if (best < 0) { snprintf(one, cap, "%s", name); two[0] = 0; return; }
    snprintf(one, cap, "%.*s", best, name);
    snprintf(two, cap, "%s", name + best + 1);
}
static uint8_t tab_fade(int x, int start, bool next)
{
    // 70 %, times the carousel's ramps (0..32 px in, out from 391 px to the edge), times the label's 105 px fade.
    int c = x < 33 ? x * 255 / 33 : x > 391 ? (466 - x) * 255 / 75 : 255;
    int own = next ? 255 - (x - start) * 255 / 105 : 255 - (start - x) * 255 / 105;
    if (c < 0) c = 0;
    if (own < 0) own = 0;
    if (own > 255) own = 255;
    return (uint8_t)(178 * c / 255 * own / 255);
}
static void tab_neighbour(ht_scene_t *f, const char *name, int edge, bool next)
{
    enum { FADE_SLOTS = 8 };
    // A letter to a run from `edge` (a next tab's left, a previous tab's right), only the letters on the glass.
    const ht_font_t *font = &ht_lv_inter_28.base;
    enum { LINE_Y = 233 - 36 / 2 + (36 - 39) / 2 };       // the design's 36 px line, centred on the glass
    int width = ht_measure(font, name), x = next ? edge : edge - width, used = 0;
    char probe[HT_TEXT_BYTES];
    for (const char *p = name; *p && used < FADE_SLOTS;) {
        const char *q = p;
        ht_utf8_next(&q);
        snprintf(probe, sizeof probe, "%.*s", (int)(p - name), name);
        int gx = x + ht_measure(font, probe);
        snprintf(probe, sizeof probe, "%.*s", (int)(q - p), p);
        int gw = ht_measure(font, probe);
        p = q;
        if (gx < 4 || gx + gw > 462) continue;
        uint8_t a = tab_fade(gx + gw / 2, edge, next);
        if (a < 8) continue;
        ht_text(f, gx, LINE_Y, gw, font, ht_character_caption_ink(color(0x6a6962), BG, a), BG, probe);
        used++;
    }
    for (; used < FADE_SLOTS; used++) ht_text(f, 0, LINE_Y, 1, font, BG, BG, "");
}
// `under`, when given, draws a line under the chosen page (its index, its left edge), and the name keeps to one line.
static void focus_carousel(ht_scene_t *f, const ht_tab_carousel_t *c, int count, const char *(*label)(int),
                           action_kind_t pick, void (*under)(ht_scene_t *, int, int))
{
    enum { TAB_PAGE = 320, TAB_PAGE_LEFT = 73, TAB_LINE_W = 300 };
    const ht_font_t *big = &ht_lv_inter_44.base;
    int current = ht_tab_carousel_index(c);
    for (int i = current - 1; i <= current + 1; i++) {
        // The page's left edge: the chosen one at x 73 when settled, moved with the finger.
        int left = TAB_PAGE_LEFT + (i * HT_TAB_PITCH - c->position) * TAB_PAGE / HT_TAB_PITCH;
        bool here = i >= 0 && i < count;
        const char *name = here ? label(i) : "";
        if (i != current) { tab_neighbour(f, name, i > current ? left : left + TAB_PAGE, i > current); continue; }
        char one[HT_TEXT_BYTES], two[HT_TEXT_BYTES], fit[HT_TEXT_BYTES];
        if (under) { snprintf(one, sizeof one, "%s", name); two[0] = 0; }
        else tab_split(name, one, two, sizeof one);
        int lines = two[0] ? 2 : 1, top = lines == 2 ? 181 : 207;     // the design's 52 px lines, centred on 233
        uint16_t ink = s.connected ? color(HT_THEME_VOICE) : DIM;
        for (int n = 0; n < 2; n++) {
            if (n >= lines) { ht_text(f, 0, 0, 1, big, BG, BG, ""); continue; }
            ht_fit_width(fit, sizeof fit, n ? two : one, TAB_LINE_W, big);
            int w = ht_measure(big, fit), before = f->count;
            focus_clipped(f, left + (TAB_PAGE - w) / 2, top + n * 52 + (52 - big->height) / 2, big, ink, fit,
                          strlen(fit), 8, 458);
            if (f->count == before) ht_text(f, 0, 0, 1, big, BG, BG, "");   // off the glass: its slot stays
        }
        if (under) under(f, i, left);
    }
    // Each page's half of the glass is its target: a tap on the chosen one picks it, on a neighbour picks that one.
    for (int n = 0; n < 3; n++) {
        int i = current + (n == 1 ? -1 : n == 2 ? 1 : 0);
        if (i < 0 || i >= count) continue;
        int cx = 233 + (i * HT_TAB_PITCH - c->position) * TAB_PAGE / HT_TAB_PITCH;
        int l = cx - TAB_PAGE / 2 < 33 ? 33 : cx - TAB_PAGE / 2, r = cx + TAB_PAGE / 2 > 433 ? 433 : cx + TAB_PAGE / 2;
        if (r > l) s.hits[s.hit_count++] = (hit_t){{l, 110, r - l, 252}, pick, i, s.connected};
    }
}
static const char *tab_label(int i)
{
    const char *name = i >= 0 && i < s.tab_count ? s.tabs[i].name : "";
    return name[0] ? name : "Untitled";
}
static void render_focus_tabs(ht_scene_t *f)
{
    if (apps_switch()) focus_switch(f, false);
    else focus_header(f, "TABS");
    if (ht_tab_carousel_index(&tab_carousel) < 0) {
        focus_centred(f, 214, 348, &ht_lv_inter_30.base, DIM, BG, "No tabs yet.");
        return;
    }
    focus_carousel(f, &tab_carousel, s.tab_count, tab_label, A_TAB, NULL);
}
static void render_tabs(ht_scene_t *f)
{
    // Done is green, with the same generous bottom-edge target (design 2026-10-06).
    ht_text(f, (HT_WIDTH-ht_done_28.width)/2, 400, ht_done_28.width, &ht_done_28,
            color(HT_THEME_VOICE), BG, HT_DONE);
    render_focus_tabs(f);
    s.hits[s.hit_count++] = (hit_t){{83, 392, 300, 74}, A_TAB_DONE, 0, true};
}
/*
 * APPS (mockup dial-app-filter, section 1): the tabs' screen with an app a page. The name in the tab page's type on one
 * line, and under it "3 agents" in grey Inter 25 with " · 1 waiting" beside it in the accent, one line centred on the
 * page, 48 px below the name's baseline as the mockup has it. Both runs are always drawn, so the count never moves.
 */
static const char *app_label(int i)
{
    return i >= 0 && i < s.app_count ? s.apps[i].name : "";
}
static void app_under(ht_scene_t *f, int i, int left)
{
    enum { TAB_PAGE = 320, LINE_Y = 272 };   // its baseline at y 300, the mockup's
    const ht_font_t *small = &ht_lv_inter_25.base;
    char agents[24], waits[24] = "";
    unsigned n = s.apps[i].count, w = s.apps[i].waiting;
    snprintf(agents, sizeof agents, "%u agent%s", n, n == 1 ? "" : "s");
    if (w) snprintf(waits, sizeof waits, " \xc2\xb7 %u waiting", w);
    int aw = ht_measure(small, agents), x = left + (TAB_PAGE - aw - (w ? ht_measure(small, waits) : 0)) / 2;
    int before = f->count;
    focus_clipped(f, x, LINE_Y, small, DIM, agents, strlen(agents), 8, 458);
    if (f->count == before) ht_text(f, 0, 0, 1, small, BG, BG, "");
    before = f->count;
    if (w) focus_clipped(f, x + aw, LINE_Y, small, ACCENT, waits, strlen(waits), 8, 458);
    if (f->count == before) ht_text(f, 0, 0, 1, small, BG, BG, "");
}
static void render_apps(ht_scene_t *f)
{
    ht_text(f, (HT_WIDTH-ht_done_28.width)/2, 400, ht_done_28.width, &ht_done_28,
            color(HT_THEME_VOICE), BG, HT_DONE);
    if (apps_from_switch()) focus_switch(f, true);
    else focus_header(f, "APPS");
    focus_carousel(f, &app_carousel, s.app_count, app_label, A_APP, app_under);
    s.hits[s.hit_count++] = (hit_t){{83, 392, 300, 74}, A_APP_DONE, 0, true};
}
/*
 * THE FOCUS INBOX (design 2026-10-06, focus-project.html "Inbox", "Inbox, empty"; owner, 2026-10-06: the message as
 * long as the recap, arrows for the others): the close pill on top, then the notices paged like the tabs (320 px pages,
 * the same carousel). A notice is one block centred on the glass, 12 px between its rows: the machine (Inter 25,
 * #8a8a99), the engine's 20 px mark or a green dot and the agent's name (Inter 25, green), and the message in the
 * recap's type (Inter 30 on 43 px lines, #d6d6d2, 340 px, up to four lines, the last cut with "..."). No neighbour
 * peeks in: a faint ‹ / › (Inter 44, #8a8a99 at 45 %) on a side that has another notice, and a tap on that side pages
 * to it. While a finger drags, the pages slide and fade with their distance from the middle. "1/2" under it (Inter 20,
 * #8a8a99, at y 400). Empty: "No notification", Inter 25, #ada6ad, on the middle. The page on the glass is s.offset
 * (the read receipt and every update keep using it): the pages follow it at rest, and it follows them while they
 * move. One notice shows at a time, so the one on the glass is read once it is presented. A tap on the page opens
 * that agent; the cross goes back. No age: the cable carries no time for a notice.
 */
static int css_line(const ht_font_t *font, int size, int top, int line)
{
    // The y of a run whose baseline sits where a browser puts Inter's: the line box's middle plus 0.363 of the size
    // ((ascender 0.969 - descender 0.242) / 2), so a design's `top` and `line-height` carry over as they are.
    return top + line / 2 + size * 93 / 256 - ht_pfont(font)->ascent;
}
static void inbox_line(ht_scene_t *f, int x, int y, const ht_font_t *font, uint16_t ink, const char *text)
{
    // A line clipped to whole letters inside the glass's band; its run stays, empty, when nothing of it shows.
    int before = f->count;
    if (text[0]) focus_clipped(f, x, y, font, ink, text, strlen(text), 8, 458);
    if (f->count == before) ht_text(f, 0, 0, 1, font, BG, BG, "");
}
// A wrapped line of `text` as a run holds it: whole letters, never half of one where the line passes the run's bytes,
// and no break or space at its end.
static void inbox_copy(char *dst, size_t cap, const char *text, const ht_lv_line_t *ln)
{
    size_t len = ln->len;
    if (len >= cap) {
        len = cap - 1;
        while (len && ((uint8_t)text[ln->at + len] & 0xc0) == 0x80) len--;   // back to the start of the letter it cut
    }
    memcpy(dst, text + ln->at, len);
    while (len && (dst[len - 1] == '\n' || dst[len - 1] == '\r' || dst[len - 1] == ' ')) len--;
    dst[len] = 0;
}
// The engine's 20 px mark or a green dot, and the agent's name in green, centred on cx in a 32 px row from `top`, the
// two fitted to `width`. Two runs: the mark is a placeholder while too faint to show (a sprite cannot fade).
static void inbox_name(ht_scene_t *f, int cx, int top, int width, uint8_t alpha, const char *engine_id,
                       const char *who)
{
    enum { MARK = 20, MARK_GAP = 8, DOT = 8, ROW = 32 };
    const ht_font_t *mid = &ht_lv_inter_25.base;
    uint16_t green = ht_character_caption_ink(color(0x04fe08), BG, alpha);
    int engine = ht_focus_engine_index(engine_id);
    int lead = engine >= 0 ? MARK : DOT;
    char name[HT_TEXT_BYTES];
    ht_fit_width(name, sizeof name, who, width - lead - MARK_GAP, mid);
    int nw = ht_measure(mid, name), row = cx - (lead + MARK_GAP + nw) / 2;
    if (row < 8 || row + lead > 458 || (engine >= 0 && alpha < 128)) ht_text(f, 0, 0, 1, mid, BG, BG, "");
    else if (engine >= 0) ht_icon(f, row, top + (ROW - MARK) / 2, &ht_icon_engine20[engine]);
    else ht_box(f, row, top + (ROW - DOT) / 2, DOT, DOT, DOT / 2, green, green);
    inbox_line(f, row + lead + MARK_GAP, css_line(mid, 24, top, ROW), mid, green, name);
}
// A page of the inbox, as its block says it; no text, no page.
typedef struct {
    const char *machine, *engine, *name, *text;
    const ht_font_t *body;
    int lines;
} inbox_block_t;
static void inbox_block(ht_scene_t *f, int cx, uint8_t alpha, const inbox_block_t *b)
{
    enum { LINE_W = 340, GAP = 12, ROW = 32, PITCH = 43 };
    // Centred on cx and the glass, every colour darkened to `alpha` (runs carry no alpha). Three runs and one a line
    // whether or not there is a page: machine, mark or dot, name, message lines.
    const ht_font_t *mid = &ht_lv_inter_25.base, *body = b->body;
    if (!b->text || alpha < 8) {
        for (int k = 0; k < 3 + b->lines; k++) ht_text(f, 0, 0, 1, mid, BG, BG, "");
        return;
    }
    uint16_t muted = ht_character_caption_ink(color(0x8a8a99), BG, alpha);
    uint16_t ink = ht_character_caption_ink(color(s.connected ? 0xd6d6d2 : 0x8a8a99), BG, alpha);
    static ht_lv_label_t label;   // 340 B: off the stack
    ht_lv_label(&label, body, b->text, LINE_W, b->lines, true);
    int lines = label.lines < b->lines ? label.lines : b->lines;
    char machine[HT_TEXT_BYTES] = "";
    if (b->machine[0]) ht_fit_width(machine, sizeof machine, b->machine, LINE_W, mid);
    int h = (machine[0] ? ROW + GAP : 0) + ROW + GAP + lines * PITCH, top = (HT_HEIGHT - h) / 2;
    inbox_line(f, cx - ht_measure(mid, machine) / 2, css_line(mid, 24, top, ROW), mid, muted, machine);
    if (machine[0]) top += ROW + GAP;
    inbox_name(f, cx, top, LINE_W, alpha, b->engine, b->name);
    top += ROW + GAP;
    for (int k = 0; k < b->lines; k++) {
        char t[HT_TEXT_BYTES] = "";
        int x = 0;
        if (k < lines) {
            inbox_copy(t, sizeof t, label.text, &label.line[k]);
            x = cx - ht_measure(body, t) / 2;
        }
        inbox_line(f, x, css_line(body, 30, top + k * PITCH, PITCH), body, ink, t);
    }
}
static void inbox_page(ht_scene_t *f, int i, int cx, uint8_t alpha)
{
    inbox_block_t b = {.body = &ht_lv_inter_30.base, .lines = 4};
    if ((i = notice_row(i)) >= 0) {
        const cable_notif_t *n = &s.notice[i];
        int a = find(n->agent_id);
        b.machine = n->machine;
        b.engine = a >= 0 ? s.agents[a].engine : "";
        b.name = n->name[0] ? n->name : n->agent_id;
        b.text = n->summary[0] ? n->summary : n->question ? "Waiting for you" : "done";
    }
    inbox_block(f, cx, alpha, &b);
}
static void inbox_close(ht_scene_t *f, action_kind_t action)
{
    enum { CLOSE_X = 203, CLOSE_Y = 16, CLOSE_W = 60, CLOSE_H = 32 };
    // make_close_pill: COL_FG at 10 % over black, the cross centred in it.
    const ht_font_t *cross = &ht_lv_montserrat_22.base;
    uint16_t close = color(0x171718);
    int cw = ht_measure(cross, HT_LV_CROSS);
    ht_box(f, CLOSE_X, CLOSE_Y, CLOSE_W, CLOSE_H, CLOSE_H / 2, close, close);
    ht_text(f, CLOSE_X + (CLOSE_W - cw) / 2, CLOSE_Y + (CLOSE_H - cross->height) / 2, cw, cross, color(0xeaeaf0),
            close, HT_LV_CROSS);
    s.hits[s.hit_count++] = (hit_t){{CLOSE_X - 40, 0, CLOSE_W + 80, CLOSE_Y + CLOSE_H + 20}, action, 0, true};
}
// The page in the middle and its two neighbours, each drawn by `page`; at rest the pages stand on `at`. Returns the
// page that is in the middle.
static int inbox_pages(ht_scene_t *f, ht_tab_carousel_t *c, int count, int at,
                       void (*page)(ht_scene_t *f, int i, int cx, uint8_t alpha))
{
    enum { PAGE = 320 };
    if (c->count != count || (!c->touching && !c->animating && ht_tab_carousel_index(c) != at))
        ht_tab_carousel_reset(c, count, at);
    int current = ht_tab_carousel_index(c);
    for (int i = current - 1; i <= current + 1; i++) {
        // Each page slides with the finger and fades with its distance from the middle: gone a page away.
        int cx = 233 + (i * HT_TAB_PITCH - c->position) * PAGE / HT_TAB_PITCH, d = abs(cx - 233);
        page(f, i, cx, (uint8_t)(d >= PAGE / 2 ? 0 : 255 - d * 255 / (PAGE / 2)));
    }
    return current;
}
// The middle page's target, from `y` for `h` px, and the arrows beside it. The needs rows and then the news are one
// row of pages: past the last of the first, and before the first of the second, is the other's nearest.
static void inbox_arrows(ht_scene_t *f, const ht_tab_carousel_t *c, int y, int h, action_kind_t action)
{
    enum { ARROW_X = 26, ARROW_W = 60 };
    const ht_font_t *arrow = &ht_lv_inter_44.base;
    uint16_t ink = ht_character_caption_ink(color(0x8a8a99), BG, 115);   // 45 %
    int current = ht_tab_carousel_index(c);
    s.hits[s.hit_count++] = (hit_t){{ARROW_W, y, HT_WIDTH - 2 * ARROW_W, h}, action, current, s.connected};
    for (int side = -1; side <= 1; side += 2) {
        // A faint chevron on a side with another page; that side's strip pages to it (see notice_contact).
        hit_t to = {.action = action, .value = current + side};
        bool more = to.value >= 0 && to.value < c->count;
        if (!more && side < 0 && action == A_NOTICE && needs.count) {
            to = (hit_t){.action = A_NEED, .value = needs.count - 1};
            more = true;
        } else if (!more && side > 0 && action == A_NEED && notice_pages()) {
            to = (hit_t){.action = A_NOTICE};
            more = true;
        }
        more = more && !c->touching;
        const char *glyph = side < 0 ? "\xe2\x80\xb9" : "\xe2\x80\xba";
        int w = ht_measure(arrow, glyph), x = side < 0 ? ARROW_X - w / 2 : HT_WIDTH - ARROW_X - w / 2;
        ht_text(f, more ? x : 0, more ? 233 - arrow->height / 2 : 0, more ? w : 1, arrow, more ? ink : BG, BG,
                more ? glyph : "");
        if (more) s.hits[s.hit_count++] = (hit_t){{side < 0 ? 0 : HT_WIDTH - ARROW_W, 163, ARROW_W, 140}, to.action,
                                                  to.value, s.connected};
    }
}
static void render_focus_inbox(ht_scene_t *f)
{
    const ht_font_t *small = &ht_lv_inter_20.base, *mid = &ht_lv_inter_25.base;
    inbox_close(f, A_HOME);
    int pages = notice_pages(), at = notice_page(s.offset);
    if (!pages) {
        const char *empty = "No notification";
        int w = ht_measure(mid, empty);
        ht_text(f, (HT_WIDTH - w) / 2, css_line(mid, 25, 216, 35), w, mid, color(0xada6ad), BG, empty);
        s.notice_frame = 0;
        return;
    }
    int current = inbox_pages(f, &inbox_carousel, pages, at < pages ? at : pages - 1, inbox_page);
    s.offset = notice_row(current);
    inbox_arrows(f, &inbox_carousel, 110, 270, A_NOTICE);
    char count[16];
    snprintf(count, sizeof count, "%d/%d", current + 1, pages);
    int w = ht_measure(small, count);
    ht_text(f, (HT_WIDTH - w) / 2, css_line(small, 20, 400, 28), w, small, color(0x8a8a99), BG, count);
    // The page on the glass is the one being read (owner, 2026-10-06: one notice at a time, so viewing it reads it).
    const cable_notif_t *top = &s.notice[s.offset];
    s.notice_frame = top->read_on_dial ? 0 : top->display_revision;
}
/*
 * THE NEEDS YOU ROWS (Diego, 2026-11-30: the notice-reply mockup's layout A; 2026-12-02: the long-text mockup's NEW):
 * the agent's mark and name right under the cross, fitted to the glass's chord at their row. Under them a window of six
 * lines of the text, y 94..352, Inter 30 on 43 px, at the row's own scroll: seven line runs clipped to the window's rows
 * (the seventh empty at rest), a fade at each edge with more past it. While the daemon's one line shows (N2) it stands
 * at the window's top, Inter 20 in 340 px, and the window is the five lines under it. No machine and no age. Under the
 * window two pills, Reply and Clarify, or one in the middle; a row that takes neither says where it is answered. Under
 * them, the page's place among all the rows. The text's target is y 94..352, which ends above the pills', a thumb's
 * size each and apart. 38 runs whatever the row is.
 */
#define NEEDS_TOP 94      // the text window, y 94..352. Its line runs are clipped 4 px higher, as a run sits 4 px above
#define NEEDS_BOTTOM 352  // its line box (css_line): the first line's accents are not cut at rest
// A text's lines in the window's 340 px, none past HT_NEEDS_TEXT_LINES. Returns how many.
static int needs_layout(const char *text, ht_lv_line_t *line)
{
    int n = ht_lv_lines(&ht_lv_inter_30.base, text, 340, line, HT_NEEDS_TEXT_LINES);
    return n < HT_NEEDS_TEXT_LINES ? n : HT_NEEDS_TEXT_LINES;
}
// The row's text and its lines: its whole text once that has landed, as it was laid out then, else its line. Returns
// how many.
static int needs_lines(const ht_need_t *row, const char **text, const ht_lv_line_t **line)
{
    const ht_need_text_t *whole = ht_need_texts_of(&need_texts, row->id);
    if (whole) {
        *text = whole->text;
        *line = whole->line;
        return whole->lines;
    }
    static EXT_RAM_BSS_ATTR ht_lv_line_t laid[HT_NEEDS_TEXT_LINES];   // 384 B: off the stack and internal RAM
    *text = row->text[0] ? row->text : "Needs your answer";
    *line = laid;
    return needs_layout(*text, laid);
}
// The top of a row's text window: a line lower while the daemon's line stands at the window's top (N2).
static int needs_top(const ht_need_t *row)
{
    return strcmp(needs.line_id, row->id) ? NEEDS_TOP : NEEDS_TOP + HT_NEEDS_PITCH;
}
// Where a row's text of that many lines is drawn in the window from `top`: its own scroll, held to the text's end
// (`end`) only here, so a row keeps its place while its text or its window changes under it.
static int needs_scroll_at(const ht_need_t *row, int lines, int top, int *end)
{
    *end = lines * HT_NEEDS_PITCH - (NEEDS_BOTTOM - top);
    if (*end < 0) *end = 0;
    return row->scroll < *end ? row->scroll : *end;
}
// The page's text as it is drawn: its scroll, and in `lines` its lines as ht_needs_scroll counts them for its window.
// The window under N2's line is a line shorter, which to ht_needs_scroll's six-line window is a text a line longer.
static int needs_page_scroll(int *lines)
{
    const ht_need_t *row = ht_needs_page(&needs);
    const char *text;
    const ht_lv_line_t *line;
    int end, top = needs_top(row);
    *lines = needs_lines(row, &text, &line);
    int scroll = needs_scroll_at(row, *lines, top, &end);
    *lines += (top - NEEDS_TOP) / HT_NEEDS_PITCH;
    return scroll;
}
static void needs_page(ht_scene_t *f, int i, int cx, uint8_t alpha)
{
    enum { NAME_TOP = 54, ROW = 32, PITCH = HT_NEEDS_PITCH, LINE_W = 340, LINE_RUNS = 7 };
    const ht_font_t *mid = &ht_lv_inter_25.base, *small = &ht_lv_inter_20.base, *body = &ht_lv_inter_30.base;
    int first = f->count;
    if (i >= 0 && i < needs.count && alpha >= 8) {
        const ht_need_t *row = &needs.row[i];
        int left, right, k = 0;
        focus_chord(css_line(mid, 24, NAME_TOP, ROW), mid->height, &left, &right);
        inbox_name(f, cx, NAME_TOP, right - left, alpha, row->engine, row->name[0] ? row->name : row->agent);
        int top = needs_top(row);
        if (top != NEEDS_TOP) {
            // The daemon's line takes the window's first line's run: a window a line shorter shows one line less.
            char said[HT_TEXT_BYTES];
            ht_fit_width(said, sizeof said, needs.line, LINE_W, small);
            inbox_line(f, cx - ht_measure(small, said) / 2, css_line(small, 20, NEEDS_TOP, PITCH), small,
                       ht_character_caption_ink(color(0xeaeaf0), BG, alpha), said);
            k++;
        }
        uint16_t ink = ht_character_caption_ink(color(s.connected ? 0xd6d6d2 : 0x8a8a99), BG, alpha);
        const char *text;
        const ht_lv_line_t *line;
        int end, lines = needs_lines(row, &text, &line), scroll = needs_scroll_at(row, lines, top, &end);
        for (int at = scroll / PITCH; k < LINE_RUNS; k++, at++) {
            int y = top + at * PITCH - scroll, x = 0;
            char t[HT_TEXT_BYTES] = "";
            if (at < lines && y < NEEDS_BOTTOM) {
                inbox_copy(t, sizeof t, text, &line[at]);
                x = cx - ht_measure(body, t) / 2;
            }
            inbox_line(f, x, css_line(body, 30, y, PITCH), body, ink, t);
            ht_clip(&f->runs[f->count - 1], top - 4, NEEDS_BOTTOM - 4);
        }
    }
    // No page, or one too faint to show: its runs are there all the same, empty.
    for (int k = f->count - first; k < 2 + LINE_RUNS; k++) ht_text(f, 0, 0, 1, mid, BG, BG, "");
}
static void needs_pill(ht_scene_t *f, int x, int hit_x, const char *label, int button, bool on)
{
    enum { Y = 362, W = 128, H = 48 };
    const ht_font_t *mid = &ht_lv_inter_25.base;
    bool voice = button == HT_NEED_VOICE, down = s.hit_count == s.pressed;
    s.hits[s.hit_count++] = (hit_t){{hit_x, 352, 165, 78}, A_NEED_SEND, button, on};
    uint8_t alpha = on ? 255 : 102;   // 40 %
    uint16_t fill = ht_character_caption_ink(color(down ? 0x2c2c2e : voice ? 0x06210a : 0x171718), BG, alpha);
    ht_box(f, x, Y, W, H, H / 2, fill, ht_character_caption_ink(color(voice ? 0x00ff2f : 0x3a3f4b), BG, alpha));
    int w = ht_measure(mid, label);
    ht_text(f, x + (W - w) / 2, Y + (H - mid->height) / 2, w, mid,
            ht_character_caption_ink(color(voice ? 0x00ff2f : 0xeaeaf0), BG, alpha), fill, label);
}
static void render_needs(ht_scene_t *f)
{
    const ht_font_t *small = &ht_lv_inter_20.base, *mid = &ht_lv_inter_25.base;
    inbox_close(f, A_NEED_ASIDE);
    if (!needs.count) return;
    int current = inbox_pages(f, &needs_carousel, needs.count, needs.index, needs_page);
    const ht_need_t *row = &needs.row[current];
    const char *text;
    const ht_lv_line_t *line;
    int top = needs_top(row), end, lines = needs_lines(row, &text, &line), scroll = needs_scroll_at(row, lines, top, &end);
    // The middle page's fades, at the clip's edges so no clipped row shows unfaded (Q2); a hidden one keeps its run.
    if (scroll > 1) ht_fade(f, 0, top - 4, HT_WIDTH, 28, true);
    else ht_text(f, 0, top - 4, HT_WIDTH, &ht_mono_16, BG, BG, "");
    if (end - scroll > 1) ht_fade(f, 0, NEEDS_BOTTOM - 4 - 28, HT_WIDTH, 28, false);
    else ht_text(f, 0, NEEDS_BOTTOM - 4 - 28, HT_WIDTH, &ht_mono_16, BG, BG, "");
    inbox_arrows(f, &needs_carousel, NEEDS_TOP, NEEDS_BOTTOM - NEEDS_TOP, A_NEED);
    bool voice = row->act & HT_NEED_VOICE, clarify = row->act & HT_NEED_CLARIFY;
    bool on = s.connected && !needs.sending[0];
    int pills = f->count;
    if (voice) needs_pill(f, clarify ? 97 : 169, clarify ? 60 : 150, strcmp(needs.again, row->id) ? "Reply" : "Again",
                          HT_NEED_VOICE, on);
    if (clarify) needs_pill(f, 241, 241, needs.sending_kind == HT_NEED_CLARIFY && !strcmp(needs.sending, row->id) ?
                            "Sending" : "Clarify", HT_NEED_CLARIFY, on);
    if (!row->act) {
        // A pane question is answered on its own screens (P19); a card that proceeds has no place to answer (P3).
        char label[40] = "";
        if (row->kind == HT_NEED_PANE) COPY(label, "Tap to open");
        else if (row->where[0]) snprintf(label, sizeof label, "Answer in %s", row->where);
        focus_put(f, FACE_CX(340), 372, 340, mid, color(0x8a8a99), BG, label, true);
    }
    while (f->count < pills + 4) ht_text(f, 0, 0, 1, mid, BG, BG, "");
    char count[16] = "";
    if (needs.total > 1) snprintf(count, sizeof count, "%d/%d", current + 1, needs.total);
    focus_put(f, FACE_CX(340), css_line(small, 20, 416, 28), 340, small, color(0x8a8a99), BG, count, true);
}
static void render_list(ht_scene_t *f)
{
    if (s.view == TABS) { render_tabs(f); return; }
    if (s.view == APPS) { render_apps(f); return; }
    if (s.view == INBOX) { render_focus_inbox(f); return; }
    heading(f, "machines");
    int count = s.machine_count;
    if (!count) {
        center(f, 198, "Nothing here yet.", DIM);
    }
    for (int i = s.offset; i < count && i < s.offset + 3; i++) {
        char label[80], detail[80] = "";
        int y = 140 + (i - s.offset) * 76;
        snprintf(label, sizeof(label), "@ %s", s.machines[i].name);
        COPY(detail, s.machines[i].state);
        bool enabled = s.connected && (!strcmp(s.machines[i].state, "ready") || s.machines[i].local);
        control(f, 59, y, 348, label, A_MACHINE, i, enabled);
        // y + 42, not y + 31: a 38 px line starting at y ends at y + 38, so the old offset put the
        // detail three pixels inside the label above it.
        text(f, 71, y + 42, 324, detail, DIM);
    }
    page_controls(f, count);
}
static const char *voice_status(void)
{
    if (s.voice_start_pending) return "Starting";
    if (!audio_client_recording() || s.voice_waiting)
        return (s.voice_return == FORM || s.voice_search) ? "Finding" :
            question_view(s.voice_return) || s.voice_return == DRAFT || s.voice_review ? "Writing" : "";
    return s.voice_review_preview ? "Release to review" : "Listening";
}
static void render_voice(ht_scene_t *f)
{
    ht_character_face_t f_ = {.recipient = s.voice_target, .status = voice_status(),
        .engine = s.voice_engine,   // whom this turn is for, not the pane on the face
        .clock_ms = (s.quiet || display_is_asleep()) ? 0 : (ms() | 1),   // the listening scene's step (Focus)
        .mood = !s.voice_start_pending && !s.voice_waiting && audio_client_recording() ? HT_CHARACTER_LISTENING : HT_CHARACTER_WORKING,
        .pose = character.motion.reaction.pose, .foreground = FG, .voice = true};
    ht_character_face(f, &character, &f_, ACCENT, NULL);
    s.pet_next_ms = ht_focus_pet_next_ms(&f_, NULL);
    s.status_phase = status_animated() ? ht_shimmer_phase(ms() * status_speed()) : 0;
    for (int i = 0; i < f->count; i++)
        if (f->runs[i].arc == 2) f->runs[i].shimmer = s.status_phase;
    // The whole glass ends the recording: the voice screen draws no other control, and a tap that
    // missed the pet by a finger's width used to leave the microphone open.
    s.hits[s.hit_count++] = (hit_t){{0, 0, HT_WIDTH, HT_HEIGHT}, A_PET, 0, true};
}
static void render_selection(ht_scene_t *f)
{
    heading(f, selection.query[0] ? "find in output" : "select text");
    agent_t *a = active();
    text(f, FACE_CX(324), 116, 324, selection.query[0] ? selection.query : a ? a->name : "Harness", DIM);
    if (carry.pending) {
        center(f, 207, "Picking up the text...", FG);
        center(f, 285, "Then choose who gets it", DIM);
        return;
    }
    if (selection.error[0]) {
        ui_wrap(f, FACE_CX(336), 180, 336, 5, 0, UI_FONT, FG, selection.error);
        control(f, FACE_CX(192), 349, 192, "[try again]", A_SELECT_BEGIN, 0, s.connected);
        return;
    }
    char status[64];
    snprintf(status, sizeof(status), "%s%d line%s", selection.pending ? "choosing / " : "", selection.rows,
             selection.rows == 1 ? "" : "s");
    if (selection.query[0]) {
        if (selection.matches) snprintf(status, sizeof status, "%d / %d matches", selection.match, selection.matches);
        else COPY(status, "No matches");
    }
    center(f, 167, (selection.rows || selection.query[0]) ? status : "Look at your desktop", FG);
    ui_wrap(f, FACE_CX(336), 203, 336, 3, 0, UI_FONT, FG,
            selection.excerpt[0] ? selection.excerpt : selection.pending ? "Finding the text..." : selection.query[0] ? "Try another phrase." : "Blank line");
    if (ht_selection_ready(&selection) && selection.excerpt[0]) {
        s.hits[s.hit_count++] = (hit_t){{53, 151, 360, 184}, A_PET, 0, true};
    }
    if (selection.query[0] && !selection.matches && !selection.pending) {
        control(f, FACE_CX(192), 349, 192, "[ find ]", A_SELECT_FIND, 0, ht_selection_ready(&selection));
        return;
    }
    control(f, 46, 332, 102, "[find]", A_SELECT_FIND, 0, ht_selection_ready(&selection));
    control(f, 165, 332, 119, selection.query[0] ? "[lines]" : selection.extending ? "[range]" : "[line]",
            A_SELECT_EXTEND, 0, ht_selection_ready(&selection) && selection.rows > 0);
    control(f, 301, 332, 119, "[carry]", A_CARRY, 0,
            ht_selection_ready(&selection) && selection.excerpt[0]);
    center(f, 395, selection.pending ? "choosing..." : "drag to read", DIM);
}
static void render_form(ht_scene_t *f)
{
    const ht_form_page_t *p = &form.page;
    bool finding = !strncmp(form.id, "find-", 5);
    center(f, 79, p->title[0] ? p->title : !strncmp(form.id, "find-", 5) ? "Find Harness" : "New Harness", DIM);
    char count[32]; snprintf(count, sizeof count, "%d / %d", p->position, p->total);
    if (p->query[0]) text(f, FACE_CX(276), 113, 276, p->query, DIM);
    else if (p->total) center(f, 113, count, DIM);
    text(f, FACE_CX(312), 158, 312, p->previous, DIM);
    ui_wrap(f, FACE_CX(336), 199, 336, 2, 0, UI_FONT, ACCENT,
            p->label[0] ? p->label : form.failed ? "Could not open" : "Opening...");
    if (!p->error[0]) ui_wrap(f, FACE_CX(336), 275, 336, 2, 0, UI_FONT, FG, p->busy ? p->status : p->detail);
    if (!form.pending && p->active && p->enabled && !p->busy && !form.failed)
        s.hits[s.hit_count++] = (hit_t){{49, 185, 368, 124}, A_FORM_MAIN, 0, true};
    // The current choice and its detail own the center; footer actions keep
    // a full line at the larger interface size. Errors replace the detail.
    if (p->error[0]) ui_wrap(f, FACE_CX(336), 275, 336, 2, 0, UI_FONT, ERROR, p->error);
    control(f, 60, 352, 102, "[back]", A_FORM_BACK, 0, !form.pending || finding);
    control(f, 173, 352, 85, "[say]", A_FORM_SAY, 0,
            !form.pending && !form.failed && p->active && p->can_query && !p->busy);
    char action[44];
    snprintf(action, sizeof action, "[%.23s]", form.failed ? "retry" : p->busy ? "wait" :
             form.pending && form.pending_op != HT_FORM_STATE ? "..." : !strcmp(p->action, "check status") ? "check" : p->action[0] ? p->action : "wait");
    control(f, 267, 352, 136, action, A_FORM_MAIN, 0,
            !form.pending && (form.failed || (p->active && p->enabled && !p->busy)));
}
// Keep the scroll limit and drawn rows identical at the 28 px text size.
#define DRAFT_ROWS 3
static void render_draft(ht_scene_t *f)
{
    const ht_draft_page_t *p = &draft.page;
    control(f, 83, 67, 48, "<", A_DRAFT_OPTIONS, 0, !draft.pending);
    text(f, 137, 67, 264, p->name, FG);
    char position[48];
    snprintf(position, sizeof position, "draft / part %d of %d", p->position, p->total);
    center(f, 111, position, DIM);
    int rows = question_rows(p->text), last = rows > DRAFT_ROWS ? rows - DRAFT_ROWS : 0;
    if (s.offset > last) s.offset = last;
    ui_wrap(f, FACE_CX(348), 153, 348, DRAFT_ROWS, s.offset, UI_FONT, FG, p->text);
    if (rows > DRAFT_ROWS) snprintf(position, sizeof position, "%d-%d / %d  drag to read", s.offset+1, s.offset+DRAFT_ROWS, rows);
    else COPY(position, p->total > 1 ? "drag for other parts" : p->context);
    text(f, FACE_CX(324), 297, 324, position, DIM);
    if (p->error[0]) ui_wrap(f, FACE_CX(336), 326, 336, 2, 0, &ht_mono_20, ERROR, p->error);
    else if (!p->can_send) ui_wrap(f, FACE_CX(336), 326, 336, 2, 0, &ht_mono_20, DIM,
        "Some characters cannot display. Re-speak that part.");
    else center(f, 333, draft.pending ? (draft.op == HT_DRAFT_SEND ? "Sending..." : "One moment...") :
        "tap to re-speak part", DIM);
    bool editable = !draft.pending && !draft.failed && !p->locked;
    s.hits[s.hit_count++] = (hit_t){{49, 139, 368, 151}, A_DRAFT_EDIT, 0, editable};
    control(f, 83, 370, 156, p->locked ? "[close]" : "[discard]", A_DRAFT_DISCARD, 0, !draft.pending);
    bool checking = draft.failed || p->locked;
    control(f, 281, 370, 120, checking ? "[check]" : "[send]",
        checking ? A_DRAFT_STATE : A_DRAFT_SEND, 0, !draft.pending && (checking || p->can_send));
}
static void render_draft_options(ht_scene_t *f)
{
    center(f, 83, "Your draft", FG);
    text(f, FACE_CX(312), 118, 312, draft.page.context, DIM);
    bool editable = !draft.pending && !draft.failed && !draft.page.locked;
    control(f, FACE_CX(336), 167, 336, "Add to message", A_DRAFT_APPEND, 0, editable);
    control(f, FACE_CX(336), 245, 336, "Undo last edit", A_DRAFT_UNDO, 0, editable && draft.page.can_undo);
    control(f, FACE_CX(336), 323, 336, "Back to draft", A_DRAFT_BACK, 0, true);
    center(f, 380, draft.page.locked ? "Check terminal" : "Nothing sent yet", DIM);
}
static void render_settings(ht_scene_t *f)
{
    heading(f, "controls");
    int last = settings_count() - TAB_ROWS;
    if (last < 0) last = 0;
    if (s.offset > last) s.offset = last;
    if (s.offset < 0) s.offset = 0;
    for (int row = 0; row < TAB_ROWS; row++) {
        action_kind_t action;
        const char *label = settings_item(s.offset + row, &action);
        if (!label) break;
        if (action == A_NAP) label = s.nap ? "Wake" : "Nap";
        // An agent without V lives in another app: the dial cannot stop its turn or change its model there.
        bool enabled = action == A_INBOX || action == A_NAP ||
            (s.connected && ((action != A_STOP && action != A_MODELS && action != A_SELECT_BEGIN && action != A_LATEST) ||
                (active() && (action != A_STOP || active()->busy) && (action != A_LATEST || !visit.pending) &&
                 ((action != A_STOP && action != A_MODELS) || !(active()->caps_off & CABLE_CAP_V)))));
        int y = TAB_TOP + row * TAB_ROW_HEIGHT, hit = s.hit_count++;
        s.hits[hit] = (hit_t){{LIST_HIT_X, y, LIST_HIT_W, TAB_ROW_HEIGHT}, action, 0, enabled};
        // Inter, centred in the row it is tapped in
        const ht_font_t *font = focus_face_for(UI_FONT);
        focus_put(f, LIST_HIT_X, y + 14 + (UI_FONT->height - font->height) / 2, LIST_HIT_W, font,
                  !enabled ? DIM : hit == s.pressed ? ACCENT : FG, hit == s.pressed ? SEL : BG, label, true);
    }
}
static void render_message(ht_scene_t *f)
{
    heading(f, s.title);
    ui_wrap(f, FACE_CX(336), 161, 336, 5, 0, UI_FONT, FG, s.message);
    // Over a needs page a tap anywhere is the way back to it.
    if (s.needs_under) s.hits[s.hit_count++] = (hit_t){{0, 0, HT_WIDTH, HT_HEIGHT}, A_HOME, 0, true};
}
/*
 * WHAT THE APP ASKED FOR, waiting for the worker to write it.
 *
 * NVS is flash and a commit takes milliseconds; the finger path has always queued its writes for
 * exactly that reason, and a change arriving over the cable is no different. The live state moves
 * under the display lock so the glass is right on the next frame, and this is what gets persisted.
 * Guarded by the display lock, like every other piece of `s`.
 */
static struct {
    ui_settings_t values;
    uint32_t fields;
} settings_pending;
bool habitat_scene_take(ht_scene_t *f)
{
    if (!s.ready || !s.dirty || s.bulk)
        return false;
    s.dirty = false;
    s.notice_frame = 0;
    s.hit_count = 0;
    // The custom pets' memory (pet_store.c): a pack dropped or replaced since the last scene was built is freed here.
    // The render task is the only caller, and it paints each scene before it takes the next (display_habitat.c), so
    // nothing drawn from those packs is still being rasterised. The scene it keeps as `front` (for the next damage
    // diff, or a forced repaint of a wake) was built before this call, so its sprites may point at packs freed here.
    // That is safe only because ht_damage compares sprite pointers and bounds and never dereferences them; any change
    // that reads sprite data of the previous frame must keep that frame's packs alive. This call also applies the
    // staged pet mapping, so every pet lookup while building this scene sees one snapshot.
    pet_store_release_frame();
    ht_scene_clear(f, BG);
    switch (s.view) {
    case FORM:
        render_form(f);
        break;
    case DRAFT:
        render_draft(f);
        break;
    case DRAFT_OPTIONS:
        render_draft_options(f);
        break;
    case HOME:
        render_home(f);
        break;
    case AGENTS:
        render_agents(f);
        break;
    case AGENT:
        render_agent(f);
        break;
    case QUESTION:
        render_question(f);
        break;
    case CHOICE:
        render_choices(f);
        break;
    case ANSWER_REVIEW:
        render_answer_review(f);
        break;
    case TABS:
    case APPS:
    case MACHINES:
    case INBOX:
        render_list(f);
        break;
    case NEEDS:
        render_needs(f);
        break;
    case VOICE:
        render_voice(f);
        break;
    case SELECTION:
        render_selection(f);
        break;
    case SETTINGS:
        render_settings(f);
        break;
    case READER: {
        agent_t *a = active();
        heading(f, "latest result");
        if (a)
            ui_wrap(f, FACE_CX(348), 125, 348, 5, s.offset, UI_FONT, FG, a->full);
        control(f, 119, 387, 72, "<", A_UP, 0, s.offset > 0);
        control(f, 205, 366, 153, "[desktop]", A_DESKTOP, 0, s.connected);
        break;
    }
    case STOP:
        heading(f, "stop this turn?");
        center(f, 185, "Your work stays.", FG);
        center(f, 227, "This turn stops.", DIM);
        control(f, 83, 355, 156, "[cancel]", A_HOME, 0, true);
        control(f, 263, 355, 120, "[stop]", A_STOP_YES, 0, s.connected);
        break;
    case MODELS:
        heading(f, "model");
        if (s.model_count < 0)
            center(f, 211, "Loading models...", DIM);
        else if (!s.model_count)
            center(f, 211, "No models available.", DIM);
        else
            for (int i = s.offset; i < s.model_count && i < s.offset + 3; i++) {
                const char *label = strrchr(s.models[i].id, ':');
                control(f, 59, (153 + (i - s.offset) * 72), 348, label ? label + 1 : s.models[i].id,
                        A_MODEL, i, s.connected);
            }
        page_controls(f, s.model_count);
        break;
    case OTA:
        render_ota(f);
        break;
    case MESSAGE:
        render_message(f);
        break;
    }
    return true;
}

static bool queue(action_t a)
{
    // Background read receipts and whole-text asks must never occupy the last touch/audio slot or
    // replace the screen with a cable-busy warning. A receipt retries quietly next tick, an ask at its retry.
    if (a.kind == A_NOTICE_READ || a.kind == A_NEED_TEXT)
        return actions && uxQueueSpacesAvailable(actions) > 1 && xQueueSend(actions, &a, 0) == pdPASS;
    // A live scroll owns the final slot, so a stalled USB writer cannot drop its UP.
    if (actions && ((!scroll.live && !selection.active && !visit.id[0]) || uxQueueSpacesAvailable(actions) > 1) &&
        xQueueSend(actions, &a, 0) == pdPASS)
        return true;
    COPY(s.title, "One moment");
    COPY(s.message, "The cable is busy. Try again.");
    view(MESSAGE);
    return false;
}
static bool scroll_emit(ht_scroll_phase_t phase, int dy, int velocity, void *ctx)
{
    (void)ctx;
    action_t a = {.kind = A_SCROLL, .value = (int)phase, .dy = dy, .velocity = velocity};
    unsigned required = phase == HT_SCROLL_UP ? 1 : 2;
    if (!actions || uxQueueSpacesAvailable(actions) < required) return false;
    bool ok = xQueueSend(actions, &a, 0) == pdPASS;
    // Every producer holds display_lock. DOWN/MOVE and other actions reserve this slot.
    if (phase == HT_SCROLL_UP) assert(ok);
    return ok;
}
static bool form_emit(const ht_form_command_t *c, void *ctx)
{
    (void)ctx;
    if (!actions || uxQueueSpacesAvailable(actions) < 2) return false;
    action_t a = {.kind = A_FORM_SEND, .value = c->op, .revision = c->request,
                  .dy = (int)c->revision, .velocity = c->delta};
    COPY(a.id, c->id);
    return xQueueSend(actions, &a, 0) == pdPASS;
}
static bool draft_emit(const ht_draft_command_t *c, void *ctx)
{
    (void)ctx;
    if (!actions || uxQueueSpacesAvailable(actions) < 2) return false;
    action_t a = {.kind = A_DRAFT_COMMAND, .value = c->op, .revision = c->request,
        .dy = (int)c->revision, .velocity = c->delta};
    COPY(a.id, c->id);
    return xQueueSend(actions, &a, 0) == pdPASS;
}
static bool visit_emit(const ht_visit_command_t *c, void *ctx)
{
    (void)ctx;
    if (!actions || uxQueueSpacesAvailable(actions) < (c->op == HT_VISIT_CANCEL ? 1 : 2)) return false;
    action_t a = {.kind = A_VISIT_SEND, .value = c->op, .revision = c->request};
    COPY(a.id, c->agent); COPY(a.text, c->id);
    return xQueueSend(actions, &a, 0) == pdPASS;
}
static bool selection_emit(const ht_select_command_t *c, void *ctx)
{
    (void)ctx;
    // Selection keeps a slot for cancellation, just as scrolling keeps one for UP.
    if (!actions || uxQueueSpacesAvailable(actions) < (c->op == HT_SELECT_CANCEL ? 1 : 2)) return false;
    action_t a = {.kind = A_SELECT_SEND, .value = c->op, .revision = c->revision,
                  .dy = c->delta, .velocity = (int)c->request};
    COPY(a.id, c->agent); COPY(a.text, c->id);
    return xQueueSend(actions, &a, 0) == pdPASS;
}
static bool carry_emit(const ht_carry_command_t *c, void *ctx)
{
    (void)ctx;
    if (!actions || uxQueueSpacesAvailable(actions) < (c->cancel ? 1 : 2)) return false;
    action_t a = {.kind=A_CARRY_SEND,.value=c->cancel,.revision=c->revision,.dy=(int)c->request};
    COPY(a.id,c->agent); copy(a.text,48,c->id); copy(a.text+48,48,c->selection);
    return xQueueSend(actions,&a,0)==pdPASS;
}
static action_t make_action(hit_t h)
{
    action_t a = {.kind = h.action, .value = h.value, .revision = s.q.revision};
    if (s.view == DRAFT || s.view == DRAFT_OPTIONS) {
        a.revision = draft.page.revision; a.dy = (int)draft.page.revision;
        copy(a.text, sizeof draft.page.id, draft.page.id);
    } else if (h.action == A_FORM_MAIN || h.action == A_FORM_BACK || h.action == A_FORM_SAY) {
        a.revision = form.page.revision;
        a.dy = (int)form.page.revision;
        copy(a.text, sizeof form.id, form.id);
    } else if (s.view == SELECTION && (h.action == A_PET || h.action == A_CARRY || h.action == A_SELECT_FIND)) {
        COPY(a.id, selection.agent);
        copy(a.text, sizeof selection.id, selection.id);
        a.dy = (int)selection.revision;
    } else if ((s.view == HOME || s.view == AGENT) && (h.action == A_PET || h.action == A_VOICE) && carry.active) {
        // Carried text goes with voice on a pane's face (the pet's A_PET, or the Focus face's A_VOICE).
        if (active()) COPY(a.id,active()->id);
        copy(a.text,sizeof carry.id,carry.id); a.value=3;
    } else if (h.action == A_RETURN) {
        copy(a.text,sizeof visit.id,visit.id); a.revision=visit.request;
    } else if (h.action == A_CARRY_DROP) {
        copy(a.text,sizeof carry.id,carry.id); a.revision=carry.serial;
    } else if (h.action == A_AGENT && h.value < s.count)
        COPY(a.id, s.agents[h.value].id);
    else if (h.action == A_NOTICE && notice_row(h.value) >= 0)
        COPY(a.id, s.notice[notice_row(h.value)].agent_id);
    else if (h.action == A_NEED && h.value < needs.count)
        COPY(a.text, needs.row[h.value].id);
    else if (h.action == A_NEED_SEND && ht_needs_page(&needs))
        COPY(a.text, ht_needs_page(&needs)->id);
    else if (h.action == A_TAB && h.value < s.tab_count)
        COPY(a.id, tab_id_at(h.value));
    else if (h.action == A_APP && h.value < s.app_count)
        COPY(a.id, s.apps[h.value].id);
    else if (h.action == A_MACHINE && h.value < s.machine_count)
        COPY(a.id, s.machines[h.value].id);
    else if (h.action == A_MODEL && h.value < s.model_count) {
        COPY(a.id, s.model_agent);
        COPY(a.text, s.models[h.value].id);
    } else if (question_view(s.view) && h.action != A_HOME) {
        COPY(a.id,s.q.agent); a.dy=s.q.index;
    } else if (h.action == A_DESKTOP && h.value == 1)
        COPY(a.id, s.q.agent);
    else if (active())
        COPY(a.id, active()->id);
    return a;
}
static void open_question(void)
{
    if (!s.connected || !active()) return;
    if (!cable_client_supports(CABLE_FEATURE_QUESTIONS)) {
        action_t open={.kind=A_DESKTOP}; COPY(open.id,active()->id);
        queue(open);
        return;
    }
    char agent[ID_MAX], name[64]; COPY(agent,active()->id); copy(name,sizeof active()->name,active()->name);
    uint32_t revision = s.q.revision + 1;
    memset(&s.q,0,sizeof s.q); s.q.revision=revision; s.q.loading=true;
    COPY(s.q.agent,agent); COPY(s.q.name,name);
    snprintf(s.q.fetch,sizeof s.q.fetch,"q-%08lx%08lx",(unsigned long)esp_random(),(unsigned long)esp_random());
    s.q.deadline=ms()+4000;
    action_t a={.kind=A_QUESTION_READ,.revision=revision}; COPY(a.id,agent); copy(a.text,sizeof s.q.fetch,s.q.fetch);
    if (!queue(a)) { s.q.loading=false; COPY(s.q.error,"Could not load. Open the alert again."); }
    view(QUESTION);
}
// Opens what the face of the active agent `id` asks: its newest row, as question_prompt reads it (#4841). A wait is
// answered from its Needs you page, which goes back to the face, not to the screen that led here; a pane question, or
// a notice question with no row, has its own screens.
static void open_asked(const char *id)
{
    const ht_need_t *row = ht_needs_of(&needs, id);
    if (!row || row->kind != HT_NEED_WAIT) {
        open_question();
        return;
    }
    view(HOME);
    needs_enter(row->id, false, ms());
    // It comes on the host's reply, not under the finger that asked: no touch for a moment (P2), as needs_return.
    if (s.view == NEEDS) needs.by_itself = true;
}
// A tap on the page of that row opens its agent, the row named: the card stays, behind the bell (P1). A pane question of
// an agent on the roster has its own screens (P19), and they read the agent on the face.
static void needs_tap(const char *id)
{
    const ht_need_t *row = ht_needs_page(&needs);
    if (s.view != NEEDS || !s.connected || !row || strcmp(row->id, id)) return;
    int at = find(row->agent);
    if (row->kind == HT_NEED_PANE && at >= 0 && cable_client_supports(CABLE_FEATURE_QUESTIONS)) {
        if (!needs_room(id)) return;
        s.active = at;
        open_question();
        return;
    }
    action_t open = {.kind = A_DESKTOP};
    COPY(open.id, row->agent);
    COPY(open.text, row->id);
    if (!needs_emit(open)) return;
    // To the face, and the face is that agent's now: the host's focus may never come, as an open that fails only toasts.
    if (at >= 0) {
        if (visit.available && !visit.pending && strcmp(visit.agent, open.id)) ht_visit_close(&visit);
        s.active = at;
    }
    view(HOME);
    ht_gesture_guard(&gesture, ms());
}
static bool question_answer(void)
{
    question_item_t *q=&s.q.item[s.q.index];
    if (!s.q.supported) return false;
    if (q->draft[0]) return q->can_text && q->answer[0];
    if (!q->selected) return false;
    q->answer[0]=0; size_t used=0;
    for (int i=0;i<q->count;i++) if (q->selected & (1u<<i)) {
        int n=snprintf(q->answer+used,sizeof q->answer-used,"%s%s",used ? "\n\n" : "",q->options[i]);
        if (n<0 || (size_t)n>=sizeof q->answer-used) return false;
        used+=(size_t)n;
    }
    return used>0;
}
static void question_move(int delta)
{
    if (!question_view(s.view) || !s.q.valid || !s.q.supported || s.q.loading || s.q.pending || s.q.error[0]) return;
    s.q.drag+=delta;
    while (s.q.drag>=40 || s.q.drag<=-40) {
        int step=s.q.drag>0 ? 1 : -1; s.q.drag-=step*40;
        question_item_t *q=&s.q.item[s.q.index];
        const char *value=s.view==QUESTION ? q->prompt : s.view==CHOICE ? q->options[s.q.choice] : q->answer;
        int last=question_rows(value)-Q_ROWS; if (last<0) last=0;
        if (step>0 && s.offset<last) s.offset++;
        else if (step<0 && s.offset>0) s.offset--;
        else if (s.view==CHOICE && s.q.choice+step>=0 && s.q.choice+step<q->count) {
            s.q.choice+=step; s.offset=step>0 ? 0 : question_rows(q->options[s.q.choice])-Q_ROWS;
            if (s.offset<0) s.offset=0;
        }
        change();
    }
}
static void send_answer(void)
{
    if (!s.connected || s.view!=ANSWER_REVIEW || !s.q.valid || s.q.pending ||
        !s.q.supported || !s.q.token[0] || !question_answer()) return;
    if (s.q.index+1<s.q.count) { s.q.index++; s.q.choice=0; view(QUESTION); return; }
    for (int i=0;i<s.q.count;i++) if (!s.q.item[i].selected && !s.q.item[i].draft[0]) return;
    action_t a={.kind=A_ANSWER,.revision=s.q.revision}; COPY(a.id,s.q.agent);
    if (queue(a)) { s.q.pending=true; s.q.deadline=ms()+15000; change(); }
}
static void draft_move(int delta, uint32_t now)
{
    if (s.view != DRAFT || draft.pending || draft.failed || draft.page.locked) return;
    s.draft_drag += delta;
    while (s.draft_drag >= 40 || s.draft_drag <= -40) {
        int step = s.draft_drag > 0 ? 1 : -1;
        s.draft_drag -= step * 40;
        int last = question_rows(draft.page.text) - DRAFT_ROWS;
        if (last < 0) last = 0;
        if (step > 0 && s.offset < last) s.offset++;
        else if (step < 0 && s.offset > 0) s.offset--;
        else if ((step > 0 && draft.page.position < draft.page.total) || (step < 0 && draft.page.position > 1)) {
            ht_draft_command(&draft, HT_DRAFT_MOVE, draft.page.revision, step, now);
            s.draft_drag = 0; change(); return;
        }
        change();
    }
}
static void dispatch(action_t a)
{
    switch (a.kind) {
    case A_DRAFT_EDIT:
    case A_DRAFT_APPEND:
    case A_DRAFT_UNDO:
    case A_DRAFT_SEND:
    case A_DRAFT_DISCARD:
    case A_DRAFT_STATE:
    case A_DRAFT_OPTIONS:
    case A_DRAFT_BACK:
        if ((s.view != DRAFT && s.view != DRAFT_OPTIONS) || !draft.page.active || draft.pending ||
            a.revision != draft.page.revision || strcmp(a.text, draft.page.id)) break;
        if (a.kind == A_DRAFT_OPTIONS) view(DRAFT_OPTIONS);
        else if (a.kind == A_DRAFT_BACK) view(DRAFT);
        else if (a.kind == A_DRAFT_EDIT || a.kind == A_DRAFT_APPEND) {
            if (draft.failed || draft.page.locked) break;
            view(DRAFT);
            a.value = a.kind == A_DRAFT_APPEND ? 6 : 5; a.kind = A_VOICE;
            ht_gesture_guard(&gesture, ms()); dispatch(a);
        } else {
            ht_draft_op_t op = a.kind == A_DRAFT_SEND ? HT_DRAFT_SEND : a.kind == A_DRAFT_DISCARD ? HT_DRAFT_DISCARD :
                a.kind == A_DRAFT_UNDO ? HT_DRAFT_UNDO : HT_DRAFT_STATE;
            if (ht_draft_command(&draft, op, a.revision, 0, ms())) {
                view(DRAFT); ht_gesture_guard(&gesture, ms());
            }
        }
        break;
    case A_HOME:
        if (message_over()) break;
        if (workspace.phase!=HT_WORKSPACE_IDLE) {
            ht_workspace_cancel_request(&workspace); s.loading=false; s.active=-1;
        }
        if (visit.pending) { ht_visit_close(&visit); s.pending_focus[0] = 0; }
        view(HOME);
        break;
    case A_AGENTS: {
        view(AGENTS);
        ht_tab_carousel_reset(&pane_carousel, s.count, s.active >= 0 && s.active < s.count ? s.active : 0);
        int last = s.count > TAB_ROWS ? s.count - TAB_ROWS : 0;
        s.offset = s.active - TAB_ROWS / 2;
        if (s.offset > last) s.offset = last;
        if (s.offset < 0) s.offset = 0;
        break;
    }
    case A_AGENT: {
        int i = find(a.id);
        if (i < 0)
            break;
        if (visit.available && strcmp(visit.agent, a.id)) ht_visit_close(&visit);
        s.active = i;
        view(AGENT);
        if (s.connected)
            queue(a);
        break;
    }
    case A_READER:
        view(READER);
        break;
    case A_QUESTION:
        if (find(a.id) >= 0) s.active = find(a.id);
        open_question();
        break;
    case A_QUESTION_CHOICES:
    case A_QUESTION_REVIEW:
    case A_QUESTION_BACK:
    case A_QUESTION_SAY:
    case A_CHOICE:
    case A_ANSWER:
        if (!question_view(s.view) || a.revision!=s.q.revision || a.dy!=s.q.index ||
            !s.q.valid || s.q.loading || s.q.pending || s.q.error[0] || strcmp(a.id,s.q.agent)) break;
        // A choices screen opened before the agent lost A answers nothing; back still leaves it.
        if (!agent_allows(s.q.agent, CABLE_CAP_A) && a.kind!=A_QUESTION_BACK && a.kind!=A_QUESTION_SAY) break;
        if (a.kind==A_QUESTION_SAY && s.q.item[s.q.index].can_text && agent_allows(s.q.agent, CABLE_CAP_V)) {
            a.kind=A_VOICE; a.value=4; copy(a.text,sizeof s.q.token,s.q.token);
            ht_gesture_guard(&gesture,ms()); dispatch(a);
        } else if (a.kind==A_QUESTION_CHOICES && s.view==QUESTION) view(CHOICE);
        else if (a.kind==A_QUESTION_BACK) view(s.view==ANSWER_REVIEW && !s.q.item[s.q.index].draft[0] ? CHOICE : QUESTION);
        else if (a.kind==A_CHOICE && s.view==CHOICE && a.value>=0 && a.value<s.q.item[s.q.index].count) {
            question_item_t *q=&s.q.item[s.q.index];
            q->draft[0]=q->answer[0]=0; s.q.speech_error[0]=0;
            if (q->multi) q->selected^=1u<<a.value;
            else q->selected=1u<<a.value;
            change();
        } else if (a.kind==A_QUESTION_REVIEW && (s.view==CHOICE || (s.view==QUESTION && s.q.item[s.q.index].draft[0])) && question_answer()) {
            view(ANSWER_REVIEW); ht_gesture_guard(&gesture,ms());
        }
        else if (a.kind==A_ANSWER) send_answer();
        break;
    case A_INBOX:
        notice_open();
        break;
    case A_NEED:
        needs_tap(a.text);
        break;
    case A_NEED_ASIDE:
        if (s.view == NEEDS) needs_back();
        break;
    case A_NEED_SEND: {
        const ht_need_t *row = ht_needs_page(&needs);
        if (a.value == HT_NEED_CLARIFY) needs_clarify(a.text);
        if (a.value != HT_NEED_VOICE || !row) break;
        a.kind = A_VOICE; a.value = 8; COPY(a.id, row->agent);
        ht_gesture_guard(&gesture, ms());
        dispatch(a);
        break;
    }
    case A_NOTICE: {
        if (s.connected && a.id[0] && !agent_allows(a.id, CABLE_CAP_F)) {
            // The agent lives in another app, so there is no window to open: go to its face, its recap still there.
            for (int i = 0; i < s.notice_count; i++)
                if (!strcmp(s.notice[i].agent_id, a.id)) notice_mark_read(&s.notice[i]);
            action_t face = {.kind = A_AGENT}; COPY(face.id, a.id);
            dispatch(face);
            break;
        }
        if (s.connected && !visit.pending && a.id[0]) {
            for (int i = 0; i < s.notice_count; i++)
                if (!strcmp(s.notice[i].agent_id, a.id)) notice_mark_read(&s.notice[i]);
            // The shipping bridge supports agent.open, but not the experiment's
            // visit/bookmark protocol. Stay in the inbox while the app opens it;
            // its usual focus/seen messages reconcile the recipient and inbox.
            action_t open={.kind=A_DESKTOP}; COPY(open.id,a.id);
            if (queue(open)) {
                ht_visit_close(&visit);
                COPY(s.opening_notice, a.id);
            }
            else {
                COPY(s.title,"Device busy");
                COPY(s.message,"Open the update again.");
                view(MESSAGE);
            }
        }
        break;
    }
    case A_LATEST:
        if (cable_client_supports(CABLE_FEATURE_VISIT) && s.connected && !s.voice_open && !s.loading && !visit.pending &&
            active() && !strcmp(active()->id,a.id)) {
            char id[48];
            if (visit.available) COPY(id,visit.id);
            else snprintf(id,sizeof id,"visit-%08lx%08lx",(unsigned long)esp_random(),(unsigned long)esp_random());
            if (!ht_visit_latest(&visit,id,a.id,ms(),visit_emit,NULL)) {
                COPY(s.title,"Latest output"); COPY(s.message,"The cable is busy. Try again."); view(MESSAGE);
                break;
            }
            COPY(s.title,"Latest output");
            COPY(s.message,"Keeping your reading place...");
            view(MESSAGE);
        }
        break;
    case A_RETURN:
        if (!s.connected || !visit.available || visit.pending || !a.text[0] ||
            strcmp(a.text,visit.id) || a.revision!=visit.request) break;
        if (ht_visit_back(&visit, ms())) {
            COPY(s.title, "Returning");
            snprintf(s.message, sizeof(s.message), "%.79s", visit.label[0] ? visit.label : "Your previous pane");
            view(MESSAGE);
        } else {
            COPY(s.title,"Return"); COPY(s.message,"The cable is busy. Try again."); view(MESSAGE);
        }
        break;
    case A_TABS:
    case A_TAB_LIST:
        tabs_open();
        break;
    case A_MACHINES:
        view(MACHINES);
        break;
    case A_TAB: {
        int index = workspace_index(a.id);
        if (s.view==TABS && index>=0)
            ht_tab_carousel_reset(&tab_carousel,s.tab_count,index);
        tab_request(a.id,s.view==TABS);
        break;
    }
    case A_TAB_DONE:
        if (s.view!=TABS) break;
        ht_tab_carousel_cancel(&tab_carousel);
        tabs_sync();
        if (s.view!=TABS) break; // preserve a queue failure shown by tabs_sync
        if (workspace.phase!=HT_WORKSPACE_IDLE) {
            COPY(s.title,"Switching tab"); COPY(s.message,"Opening your workspace...");
            view(MESSAGE);
        } else view(HOME);
        break;
    case A_APP:
        if (s.view == APPS) app_pick(app_index(a.id));
        break;
    case A_APP_DONE:
        if (s.view != APPS) break;
        ht_tab_carousel_cancel(&app_carousel);
        app_pick(ht_tab_carousel_index(&app_carousel));
        break;
    case A_SWITCH_APPS:
        if (s.view == TABS && apps_switch()) apps_open();
        break;
    case A_SWITCH_TABS:
        if (apps_from_switch()) tabs_open();
        break;
    case A_MACHINE:
        if (s.connected && queue(a)) {
            ht_visit_close(&visit);
            COPY(s.pending_machine, a.id);
            s.machine_deadline = ms() + 6000;
            change();
        }
        break;
    case A_SELECT_FIND:
        a.kind = A_VOICE; a.value = 7;
        dispatch(a); break;
    case A_VOICE:
        if (a.value != 2 && a.value != 4 && a.value != 5 && a.value != 6 && a.value != 7 && a.value != 8 && s.view != SELECTION && carry.error[0]) {
            COPY(s.title,"Carried text"); copy(s.message,sizeof carry.error,carry.error); view(MESSAGE); break;
        }
        if (a.value == 4 && (!question_view(s.view) || !s.q.valid || !s.q.supported || s.q.pending ||
            a.revision!=s.q.revision || a.dy!=s.q.index || !s.q.item[s.q.index].can_text ||
            strcmp(a.id,s.q.agent) || strcmp(a.text,s.q.token))) break;
        if (a.value == 3 && (!carry.active || strcmp(a.text,carry.id) || !a.id[0])) break;
        if (a.value == 5 || a.value == 6) {
            if (s.view != DRAFT || !draft.page.active || draft.pending || draft.failed || draft.page.locked ||
                a.revision != draft.page.revision || strcmp(a.text, draft.page.id)) break;
            a.id[0] = 0;
        } else if (draft.page.active) { view(DRAFT); break; }
        if (a.value == 2) {
            if (s.view != FORM || form.pending || form.failed || !form.page.active ||
                !form.page.can_query || form.page.busy || strcmp(a.text, form.id) ||
                a.dy < 0 || (uint32_t)a.dy != form.page.revision) break;
        } else if (form.id[0]) { view(FORM); break; }
        // The answer to the card on the page: to the agent that rang it, whatever is on the face or on its way there.
        const ht_need_t *row = a.value == 8 ? ht_needs_page(&needs) : NULL;
        if (a.value == 8 && (s.view != NEEDS || !row || strcmp(a.text, row->id) || strcmp(a.id, row->agent) ||
            !(row->act & HT_NEED_VOICE) || needs.sending[0])) break;
        if (a.value == 7 && (s.view != SELECTION || strcmp(a.id,selection.agent) ||
            strcmp(a.text,selection.id) || a.dy <= 0 || (uint32_t)a.dy != selection.revision)) break;
        if (s.view == SELECTION && (carry.pending || !ht_selection_ready(&selection) ||
            (a.value != 7 && !selection.excerpt[0]))) break;
        if (s.voice_open || audio_client_active() || s.voice_waiting) {
            if (row) { needs_not_sent(row->id); break; }   // a capture still ending is another voice's
            s.voice_open = true;
            view(VOICE);
            break;
        }
        if (s.connected && (row || !visit.pending)) {
            // Main-surface voice always has an explicit recipient. Home orchestration is deferred.
            if (s.view == HOME || s.view == AGENT) {
                if (!a.id[0] || s.loading) break;
            }
            if (a.value==4) {
                s.voice_question_revision=s.q.revision; s.voice_question_index=s.q.index;
                s.q.speech_error[0]=0;
            }
            a.revision = ++s.voice_generation;
            if (!(row ? needs_emit(a) : queue(a)))
                break;
            if (row) {
                ht_needs_send(&needs, row->id, HT_NEED_VOICE, "", ms());
                COPY(s.voice_need, row->id);
            }
            s.voice_open = s.voice_start_pending = true;
            s.voice_carry = a.value == 3;
            s.voice_search = a.value == 7;
            s.voice_review = a.value == 5 || a.value == 6;
            s.voice_draft_append = a.value == 6;
            s.voice_draft_revision = (uint32_t)a.dy;
            s.nap = false;
            s.voice_return = s.view;
            int target = find(a.id);
            if (a.value == 2) snprintf(s.voice_target, sizeof s.voice_target, "Find %.48s",
                !strcmp(form.page.title, "Find Harness") ? "Harness" :
                !strcmp(form.page.title, "New Harness") ? form.page.label : form.page.title);
            else if (a.value == 7) COPY(s.voice_target, "Find in output");
            else if (a.value == 5 || a.value == 6) COPY(s.voice_target, draft.page.name);
            else if (row) COPY(s.voice_target, row->name[0] ? row->name : row->agent);
            else COPY(s.voice_target, target >= 0 ? s.agents[target].name : "harness");
            COPY(s.voice_engine, row ? row->engine : target >= 0 && a.value != 2 && a.value != 5 && a.value != 6 && a.value != 7 ?
                s.agents[target].engine : "");
            s.voice_started = ms();
            view(VOICE);
            ESP_LOGI("habitat", "voice queued generation=%lu", (unsigned long)a.revision);
        }
        break;
    case A_VOICE_STOP:
        if (s.voice_open && !s.voice_start_pending && !s.voice_waiting && audio_client_recording()) {
            if (a.value == 1 && cable_client_supports(CABLE_FEATURE_DRAFT) && !s.voice_search && (s.voice_return == HOME || s.voice_return == AGENT || s.voice_return == SELECTION || s.voice_return == NEEDS)) {
                s.voice_review = true; audio_client_request_review();
            }
            audio_client_stop();
            s.voice_waiting = true;
            s.voice_wait_until = ms() + 65000;
            change();
        }
        break;
    case A_VOICE_ABORT: {
        // Of the page under it: with none, voice_return may be left from an earlier voice.
        bool page = s.needs_under && s.voice_return == NEEDS;
        audio_client_abort();
        // Not through the action queue, which can be full: the audio client's sender tells the host once, also
        // after capture has finished, and only about this voice's own upload.
        audio_client_cancel(s.voice_upload);
        if (s.voice_open && page && !a.value) COPY(needs.again, s.voice_need);
        voice_close();
        ht_gesture_guard(&gesture, ms());
        // Value 1: it ended by itself, and the message that says so comes over the page.
        if (page && (a.value || needs_resume())) break;
        view(s.voice_return == DRAFT && draft.page.active ? DRAFT : s.voice_return == FORM && form.id[0] ? FORM : question_view(s.voice_return) && s.q.valid ? s.voice_return : HOME);
        if (s.view == DRAFT) ht_draft_command(&draft, HT_DRAFT_STATE, draft.page.revision, 0, ms());
        break;
    }
    case A_PET:
        s.nap = false;
        s.pet_pose = 1;
        s.pet_until = ms() + 900;
        change();
        break;
    case A_SELECT_BEGIN:
        if (cable_client_supports(CABLE_FEATURE_SELECTION) && s.connected && !s.loading && active()) {
            ht_carry_close(&carry);
            char id[48]; snprintf(id, sizeof(id), "pick-%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
            view(SELECTION);
            ht_selection_open(&selection, id, active()->id, ms(), selection_emit, NULL);
            change();
        }
        break;
    case A_SELECT_EXTEND:
        ht_selection_extend(&selection, ms()); change();
        break;
    case A_CARRY:
        if (s.view == SELECTION && !carry.pending && ht_selection_ready(&selection) &&
            selection.excerpt[0] && !strcmp(a.id,selection.agent) &&
            !strcmp(a.text,selection.id) && (uint32_t)a.dy==selection.revision) {
            char id[48]; snprintf(id,sizeof(id),"carry-%08lx%08lx",(unsigned long)esp_random(),(unsigned long)esp_random());
            ht_carry_open(&carry,id,a.id,a.text,(uint32_t)a.dy,ms(),carry_emit,NULL);
            if (carry.error[0]) COPY(selection.error,carry.error);
            change();
        }
        break;
    case A_CARRY_DROP:
        if (a.revision==carry.serial && !strcmp(a.text,carry.id)) {
            ht_carry_close(&carry); change();
        }
        break;
    case A_NAP:
        s.nap = !s.nap;
        s.nap_until = ms() + 15 * 60 * 1000;
        change();
        break;
    case A_FIND:
    case A_FORM: {
        if (!s.connected || s.voice_open) break;
        if (!cable_client_supports(CABLE_FEATURE_FORM)) {
            if (a.kind == A_FIND) view(AGENTS);
            else { COPY(s.title,"New Harness"); COPY(s.message,"Open New Harness on your computer."); view(MESSAGE); }
            break;
        }
        if (!form.id[0]) {
            char id[48]; snprintf(id, sizeof id, "%s-%08lx-%08lx", a.kind == A_FIND ? "find" : "form",
                                  (unsigned long)esp_random(), (unsigned long)ms());
            ht_visit_close(&visit);
            ht_form_open(&form, id, ms(), form_emit, NULL);
        }
        ht_gesture_guard(&gesture, ms());
        view(FORM);
        break;
    }
    case A_FORM_SAY:
        if (s.view == FORM) {
            a.kind = A_VOICE; a.value = 2;
            ht_gesture_guard(&gesture, ms());
            dispatch(a);
        }
        break;
    case A_FORM_MAIN:
        if (s.view == FORM && s.connected) {
            if (form.failed) {
                action_kind_t destination = !strncmp(form.id, "find-", 5) ? A_FIND : A_FORM;
                ht_form_reset(&form); dispatch((action_t){.kind = destination});
            } else ht_form_command(&form, HT_FORM_ACTIVATE, a.revision, 0, ms());
            ht_gesture_guard(&gesture, ms()); change();
        }
        break;
    case A_FORM_BACK:
        if (s.view == FORM && (!form.id[0] ||
            (!strncmp(form.id,"find-",5) && (!s.connected || form.pending || form.failed || !form.page.active)))) {
            ht_form_dismiss(&form); view(HOME); ht_gesture_guard(&gesture,ms());
        } else if (s.view == FORM && s.connected) {
            if (form.failed) {
                action_kind_t destination = !strncmp(form.id, "find-", 5) ? A_FIND : A_FORM;
                ht_form_reset(&form); dispatch((action_t){.kind = destination});
            } else ht_form_command(&form, HT_FORM_BACK, a.revision, 0, ms());
            change();
        }
        break;
    case A_SETTINGS:
        view(SETTINGS);
        break;
    case A_STOP:
        COPY(s.stop_agent, a.id);
        view(STOP);
        break;
    case A_STOP_YES:
        if (s.connected && find(s.stop_agent) >= 0 && s.agents[find(s.stop_agent)].busy &&
            agent_allows(s.stop_agent, CABLE_CAP_V)) {   // its caps may have lost V since Stop opened
            COPY(a.id, s.stop_agent);
            queue(a);
            view(AGENT);
        }
        break;
    case A_MODELS:
        if (s.connected && active()) {
            COPY(s.model_agent, active()->id);
            COPY(s.model_selected, active()->model);
            s.model_count = -1;
            s.model_request = true;
            view(MODELS);
            if (reload_waiter)
                xTaskNotifyGive(reload_waiter);
        }
        break;
    case A_MODEL:
        if (s.connected) {
            queue(a);
            view(AGENT);
        }
        break;
    case A_DESKTOP:
        if (s.connected)
            queue(a);
        break;
    case A_UP:
        s.offset -= s.view == READER ? 5 : 3;
        if (s.offset < 0)
            s.offset = 0;
        change();
        break;
    case A_DOWN:
        if (s.view == INBOX)
            notice_turn(1);
        else s.offset += s.view == READER ? 5 : 3;
        change();
        break;
    case A_SETTINGS_SAVE:
        break;   // the worker's alone: it is queued, never dispatched from a hit rect
    case A_QUESTION_READ:
    case A_NOTICE_READ:
    case A_NEED_TEXT:
    case A_TAB_REFRESH:
    case A_NONE:
    case A_SELECT_SEND:
    case A_CARRY_SEND:
    case A_FORM_SEND:
    case A_DRAFT_COMMAND:
    case A_VISIT_SEND:
    case A_SCROLL:
        break;
    }
}
static void worker(void *unused)
{
    (void)unused;
    action_t a;
    static EXT_RAM_BSS_ATTR question_submit_t packet;
    while (xQueueReceive(actions, &a, portMAX_DELAY) == pdTRUE) {
        switch (a.kind) {
        case A_DRAFT_COMMAND: {
            static const char *ops[] = {"state", "move", "undo", "discard", "send"};
            if (a.value >= 0 && a.value <= HT_DRAFT_SEND)
                cable_client_draft(a.id, ops[a.value], a.revision, (uint32_t)a.dy, a.velocity);
            break;
        }
        case A_CARRY_SEND:
            cable_client_carry(a.text,a.id,a.text+48,(uint32_t)a.dy,a.revision,a.value!=0);
            break;
        case A_FORM_SEND: {
            static const char *ops[] = {"open", "state", "move", "activate", "back", "close"};
            if (a.value >= 0 && a.value < 6)
                cable_client_form(a.id, a.revision, ops[a.value], (uint32_t)a.dy, a.velocity);
            break;
        }
        case A_VISIT_SEND: {
            static const char *ops[] = {"open", "back", "cancel", "latest"};
            display_lock();
            bool current=a.value==HT_VISIT_CANCEL ||
                (visit.pending && a.revision==visit.request && a.value==(int)visit.op && !strcmp(a.text,visit.id));
            display_unlock();
            if (current && a.value >= 0 && a.value <= HT_VISIT_LATEST)
                cable_client_visit(a.text, a.revision, ops[a.value], a.id);
            break;
        }
        case A_SELECT_SEND: {
            static const char *ops[] = {"begin", "step", "extend", "extend", "cancel", "match", "lines"};
            if (a.value >= 0 && a.value <= HT_SELECT_LINES)
                cable_client_select_text(a.id, a.text, (uint32_t)a.velocity, a.revision,
                                         ops[a.value], a.dy, a.value == HT_SELECT_EXTEND);
            break;
        }
        case A_SCROLL:
            cable_client_send_scroll((cable_scroll_phase_t)a.value, a.dy, a.velocity);
            break;
        case A_AGENT:
            cable_client_send_focus(a.id);
            break;
        case A_DESKTOP:
            cable_client_send_open(a.id, NULL, a.text[0] ? a.text : NULL);   // a needs page's tap names its row
            break;
        case A_NOTICE_READ:
            cable_client_notification_read(a.id, a.text);
            break;
        case A_NEED_SEND: {
            // Not one that is over by now: its row went, the 80 s passed, or the session it was pressed in ended.
            display_lock();
            bool current = !strcmp(needs.sending, a.text) && !strcmp(needs.request, a.id);
            display_unlock();
            if (current && !cable_client_clarify(a.text, a.id)) ui_clarify_result(a.text, a.id, false, NULL);
            break;
        }
        case A_NEED_TEXT:
            cable_client_needs_text(a.text);
            break;
        case A_TAB: {
            display_lock();
            bool valid=s.connected && workspace.phase==HT_WORKSPACE_WAIT_TAB &&
                a.revision==workspace.serial && !strcmp(a.id,workspace.pending);
            display_unlock();
            if (valid) cable_client_select_swarm(a.id);
            break;
        }
        case A_TAB_REFRESH: {
            uint32_t generation=cable_client_agent_generation();
            display_lock();
            bool valid=s.connected && ht_workspace_refresh(&workspace,a.revision,generation);
            display_unlock();
            if (valid && !cable_client_request_agents()) {
                display_lock();
                if (a.revision==workspace.serial && workspace.phase!=HT_WORKSPACE_IDLE)
                    workspace_failed("Could not refresh the tab. Try again.");
                display_unlock();
            }
            break;
        }
        case A_MACHINE:
            cable_client_select_machine(a.id);
            break;
        case A_APP:
            cable_client_pick_app(a.id);
            break;
        case A_VOICE:
            display_lock();
            if (s.connected && s.voice_open && s.voice_start_pending &&
                a.revision == s.voice_generation) {
                bool started;
                if (a.value == 8) started = audio_client_start_reply(a.id, a.text);
                else if (a.value == 7) started = audio_client_start_search(a.id, a.text, (unsigned)a.dy);
                else if (a.value == 5 || a.value == 6) started = audio_client_start_draft(a.text, (unsigned)a.dy, a.value == 6);
                else if (a.value == 4) started = audio_client_start_question(a.id,a.text,(unsigned)a.dy);
                else if (a.value == 2) started = audio_client_start_form(a.text, (unsigned)a.dy);
                else if (a.value == 3) started = audio_client_start_carry(a.id,a.text);
                else if (a.text[0] && a.dy > 0) started = audio_client_start_selection(a.id, a.text, (unsigned)a.dy);
                else started = audio_client_start_cable(a.id[0] ? a.id : NULL,
                                                        a.value == 1 ? VOICE_CMD_GOAL : VOICE_CMD_NONE);
                // A start that did not take leaves the last clip's id in the audio client: never this voice's.
                if (started) audio_client_copy_upload_id(s.voice_upload, sizeof s.voice_upload);
                s.voice_start_pending = false;
                change();
            }
            display_unlock();
            break;
        case A_STOP_YES:
            cable_client_stop_turn(a.id);
            break;
        case A_MODEL: {
            const char *p = strrchr(a.text, ':');
            char model[128];
            COPY(model, p ? p + 1 : a.text);
            char *effort = strrchr(model, '@');
            if (effort)
                *effort++ = 0;
            cable_client_agent_update(a.id, model, effort);
            break;
        }
        case A_SETTINGS_SAVE: {
            // Everything the app asked for, written off the render path. The report at the end carries
            // what the device HOLDS, read back — which is what corrects a window whose change failed.
            display_lock();
            ui_settings_t want = settings_pending.values;
            uint32_t fields = settings_pending.fields;
            settings_pending.fields = 0;
            display_unlock();
            if (fields & UI_SETTING_BRIGHTNESS)
                config_save_brightness((uint8_t)((want.brightness * 255 + 50) / 100));
            if (fields & (UI_SETTING_QUIET | UI_SETTING_STRAIGHT_TITLE | UI_SETTING_FOCUS_FACE)) {
                // Bit 1 was rim scrolling and is RETIRED, not reused: devices in the field still
                // hold it set, and a new preference on that bit would inherit their answer.
                uint8_t options = (uint8_t)((want.focus_face ? 1 : 0) |
                                            (want.quiet ? 4 : 0) | (want.straight_title ? 8 : 0));
                if (!config_save_habitat_options(options))
                    ui_cable_toast("Preference changed; saving failed.");
            }
            if (fields & UI_SETTING_SCROLL) config_save_scroll_reversed(want.scroll_reversed);
            if (fields & UI_SETTING_VOICELANG) config_save_voicelang(want.voicelang);
            if (fields & UI_SETTING_MUTED && !audio_notify_set_muted(want.muted))
                ui_cable_toast("Sound changed; saving failed.");
            ui_settings_changed();
            break;
        }
        case A_QUESTION_READ:
            cable_client_question_read(a.id,a.text);
            break;
        case A_ANSWER: {
            display_lock();
            bool valid=s.q.valid && s.q.pending && s.q.revision==a.revision && !strcmp(a.id,s.q.agent);
            if (valid) {
                COPY(packet.agent,s.q.agent); COPY(packet.fetch,s.q.fetch); COPY(packet.token,s.q.token);
                packet.count=s.q.count;
                for (int i=0;i<packet.count;i++) {
                    packet.choices[i]=s.q.item[i].selected; COPY(packet.drafts[i],s.q.item[i].draft);
                }
            }
            display_unlock();
            if (!valid) break;
            bool sent=cable_client_answer_reviewed(packet.agent,packet.fetch,packet.token,packet.choices,packet.drafts,packet.count);
            if (!sent) {
                display_lock();
                if (s.q.revision==a.revision) {
                    s.q.uncertain=true; COPY(s.q.error,"Could not confirm sending. Check the terminal."); change();
                }
                display_unlock();
            }
            break;
        }
        default:
            break;
        }
    }
}
void habitat_touch(bool down, int x, int y, uint32_t now)
{
    if (!s.ready)
        return;
    s.last_touch = now;
    // An update's pages take no touch: nothing on the glass stops one. The touch that closes the "Updated" note does
    // nothing else: the rest of its contact is cancelled, as a contact is that the screen changes under. The note is on
    // the face, which an agent's view draws too (render_agent).
    bool note = (s.view == HOME || s.view == AGENT) && s.connected && !s.loading && ota.until && ota.updated[0];
    if (s.view == OTA || (down && !s.touch_down && note)) {
        if (note) { ota.until = 0; ota.updated[0] = 0; change(); }
        s.touch_down = down;
        input_cancel();
        return;
    }
    bool surface = s.view == HOME || s.view == AGENT;
    if (s.touch_down && !s.touch_cancelled) {
        // Classify this sample before the hold deadline. A delayed MOVE/UP
        // must not turn a long swipe into a stationary hold.
        ht_gesture_move(&gesture, x, y);
        int far2 = (x - s.start_x) * (x - s.start_x) + (y - s.start_y) * (y - s.start_y);
        if (far2 > s.touch_far2) s.touch_far2 = far2;
        surface_tick(now);
    }
    surface = s.view == HOME || s.view == AGENT;
    if (down && !s.touch_down) {
        s.touch_cancelled = s.clarify_shut = false;
        s.touch_brake = s.coasting && (int32_t)(now - s.coast_until) < 0;
        s.coasting = false;
        ht_scroll_cancel(&scroll);
        scroll = (ht_scroll_t){0};
        s.start_x = x;
        s.start_y = y;
        s.touch_far2 = 0;
        s.touch_started = now;
        if (question_view(s.view)) s.q.drag=0;
        s.draft_drag = 0;
        s.tab_drag = 0;
        s.pressed = -1;
        pressed_action = make_action((hit_t){.action = A_NONE});
        // P2. By the clock and not this sample's time: what came while the sample waited for the lock came after it.
        bool dead = s.view == NEEDS && ht_needs_dead(&needs, now, ms());
        for (int i = 0; i < s.hit_count && !dead; i++) {
            hit_t h = s.hits[i];
            if (h.enabled && hit_contains(&h, x, y)) {
                s.pressed = i;
                pressed_action = make_action(h);
                s.pressed_rect = h.rect;   // a footer release has to land back inside it — see below
                break;
            }
        }
        if (surface && pressed_action.kind==A_TABS && !s.touch_brake)
            ht_workspace_touch(&workspace,workspace_index(s.selected_tab),s.tab_count,x,y,now);
        if (s.view == TABS && pressed_action.kind == A_TAB) ht_tab_carousel_begin(&tab_carousel, x, now);
        if (s.view == APPS && pressed_action.kind == A_APP) ht_tab_carousel_begin(&app_carousel, x, now);
        if (s.view == AGENTS && pressed_action.kind == A_AGENT)
            ht_tab_carousel_begin(&pane_carousel, x, now);
        if (pressed_action.kind == A_NOTICE || pressed_action.kind == A_NEED) {
            if (s.view == INBOX) ht_tab_carousel_begin(&inbox_carousel, x, now);
            if (s.view == NEEDS) ht_tab_carousel_begin(&needs_carousel, x, now);
        }
        // A vertical drag from the page's own text, not from an arrow's strip beside it, scrolls it from where it is drawn.
        const ht_need_t *page = ht_needs_page(&needs);
        int lines;
        s.needs_scroll_from = s.view == NEEDS && pressed_action.kind == A_NEED && page &&
            !strcmp(pressed_action.text, page->id) ? needs_page_scroll(&lines) : -1;
        ht_gesture_begin(&gesture, x, y, now, ((uint32_t)s.view << 8) | pressed_action.kind);
        if (pressed_action.kind != A_PET && pressed_action.kind != A_FORM_MAIN && pressed_action.kind != A_FORM_SAY &&
            pressed_action.kind != A_ANSWER && pressed_action.kind != A_DRAFT_SEND && pressed_action.kind != A_DRAFT_EDIT &&
            pressed_action.kind != A_DRAFT_APPEND && pressed_action.kind != A_DRAFT_UNDO &&
            pressed_action.kind != A_NEED_SEND) gesture.guarded = false; // Discard is always immediate.
        if (s.pressed >= 0 && ((!surface && s.view != VOICE) || home_footer(pressed_action.kind))) change();
        if (ui_scroll_reportable()) {
            if (surface && home_footer(pressed_action.kind)) {
                // Footer choices send no terminal scroll. A contact
                // that stops an existing fling still has to reach the app.
                if (s.touch_brake) {
                    ht_scroll_begin(&scroll,x,y,now,scroll_reversed,scroll_emit,NULL);
                    ht_scroll_cancel(&scroll);
                }
            } else ht_scroll_begin(&scroll, x, y, now, scroll_reversed, scroll_emit, NULL);
        }
    } else if (down && !s.touch_cancelled) {
        ht_gesture_move(&gesture, x, y);
        if (surface && home_footer(pressed_action.kind)) {
            if (pressed_action.kind==A_TABS && ht_workspace_move(&workspace,x,y,gesture.axis,now)) change();
        } else if (s.view == TABS) {
            if (gesture.axis == 2 && ht_tab_carousel_move(&tab_carousel, x, now)) {
                tabs_sync(); change();
            }
        } else if (s.view == APPS) {
            if (gesture.axis == 2 && ht_tab_carousel_move(&app_carousel, x, now)) change();
        } else if (s.view == AGENTS) {
            if (gesture.axis == 2 && ht_tab_carousel_move(&pane_carousel, x, now)) change();
        } else if (s.view == INBOX && inbox_carousel.touching) {
            if (gesture.axis == 2 && ht_tab_carousel_move(&inbox_carousel, x, now)) change();
        } else if (s.view == NEEDS && needs_carousel.touching) {
            if (gesture.axis == 2 && ht_tab_carousel_move(&needs_carousel, x, now)) change();
            else if (gesture.axis == 1 && s.needs_scroll_from >= 0) {
                // 1:1 from where the contact began, so the text catches up the travel the axis lock held back.
                int lines, was = needs.row[needs.index].scroll;
                needs_page_scroll(&lines);
                ht_needs_scroll(&needs, s.needs_scroll_from, (s.start_y - y) * (scroll_reversed ? -1 : 1), lines);
                if (needs.row[needs.index].scroll != was) change();
            }
        } else if ((s.view == AGENTS || s.view == SETTINGS) && gesture.axis == 1) {
            tabs_move((s.last_y - y) * (scroll_reversed ? -1 : 1));
        } else if (s.view == DRAFT && gesture.axis == 1) {
            draft_move((s.last_y - y) * (scroll_reversed ? -1 : 1), now);
        } else if (s.view == FORM && gesture.axis == 1) {
            ht_form_move(&form, (s.last_y - y) * (scroll_reversed ? -1 : 1), now);
        } else if (question_view(s.view) && gesture.axis == 1) {
            question_move((s.last_y-y)*(scroll_reversed ? -1 : 1));
        } else if (s.view == SELECTION && gesture.axis == 1) {
            int travel = (s.last_y - y) * (scroll_reversed ? -1 : 1);
            ht_selection_move(&selection, travel, now);
            change();
        } else {
            ht_scroll_move(&scroll, x, y, now);
        }
        if (gesture.moved && s.pressed >= 0) {
            s.pressed = -1;
            if ((!surface && s.view != VOICE) || home_footer(pressed_action.kind)) change();
        }
    }
    if (!down && s.touch_down) {
        ht_touch_result_t result = ht_gesture_end(&gesture, x, y, now);
        bool pane_contact = s.view == AGENTS && pane_carousel.touching;
        bool pane_tap = pane_contact && ht_tab_carousel_end(&pane_carousel, x, gesture.axis == 2, now);
        bool notice_contact = s.view == INBOX && inbox_carousel.touching;
        bool notice_tap = notice_contact && ht_tab_carousel_end(&inbox_carousel, x, gesture.axis == 2, now);
        bool need_contact = s.view == NEEDS && needs_carousel.touching;
        if (need_contact) s.needs_turned = false;   // what this contact settles on is its own
        bool need_tap = need_contact && ht_tab_carousel_end(&needs_carousel, x, gesture.axis == 2, now);
        bool dead = s.view == NEEDS && ht_needs_dead(&needs, s.touch_started, ms());
        // A person touched the page (C7). A contact P2 leaves dead was for what was there before it.
        if (s.view == NEEDS && !dead) ht_needs_saw(&needs);
        if (s.view == AGENTS) {
            // the pages own the contact (pane_contact, below)
        } else if (!s.touch_cancelled && (s.view == AGENTS || s.view == SETTINGS) && gesture.axis == 1)
            tabs_move((s.last_y - y) * (scroll_reversed ? -1 : 1));
        bool tab_contact = s.view == TABS && tab_carousel.touching;
        bool tab_tap = tab_contact && ht_tab_carousel_end(&tab_carousel, x, gesture.axis == 2, now);
        bool app_contact = s.view == APPS && app_carousel.touching;
        bool app_tap = app_contact && ht_tab_carousel_end(&app_carousel, x, gesture.axis == 2, now);
        bool scrolled = ht_scroll_end(&scroll, x, y, now);
        if (scrolled) {
            uint32_t coast = ht_scroll_coast_ms(scroll.velocity);
            s.coasting = coast > 0;
            s.coast_until = now + coast;
        }
        int dx = x - s.start_x, dy = y - s.start_y;
        s.pressed = -1;
        bool button_press = now - s.touch_started < 1800 && s.pressed_rect.w &&
            x >= s.pressed_rect.x && x < s.pressed_rect.x + s.pressed_rect.w &&
            y >= s.pressed_rect.y && y < s.pressed_rect.y + s.pressed_rect.h;
        if (scrolled || s.touch_cancelled) {
            // Motion owns this entire contact, even if it returns to its start.
        } else if (dead) {
            // P2: it began before what is shown came by itself, or in the first 0.7 s of that.
        } else if (pressed_action.kind == A_NEED_SEND && !gesture.guarded && (result == HT_TOUCH_TAP || button_press) &&
                   !(gesture.axis == 2 && abs(dx) > 60) && !(gesture.axis == 1 && s.start_y >= 400 && dy < -55)) {
            // Pressed and released, as a footer's control below. But a swipe that begins on it turns the page, or sets it
            // aside, wherever it ends.
            dispatch(pressed_action);
        } else if (tab_contact) {
            int index = pressed_action.value;
            if (tab_tap && result == HT_TOUCH_TAP && pressed_action.kind == A_TAB && index >= 0 &&
                index < s.tab_count && !strcmp(pressed_action.id, tab_id_at(index))) {
                dispatch(pressed_action);
                // On Focus a tap on a name is the check too (owner, 2026-10-06), as on the panes.
                if (s.view == TABS) dispatch((action_t){.kind = A_TAB_DONE});
            }
            tabs_sync();
            change();
        } else if (app_contact) {
            // Browsing the apps changes nothing: a pick rebuilds the ring. A tap on a page picks that app.
            int index = pressed_action.value;
            if (app_tap && result == HT_TOUCH_TAP && pressed_action.kind == A_APP && index >= 0 &&
                index < s.app_count && !strcmp(pressed_action.id, s.apps[index].id)) dispatch(pressed_action);
            change();
        } else if (notice_contact) {
            // Browsing the notices changes nothing but the page (and so s.offset); a tap on the page opens that agent.
            int index = pressed_action.value;
            bool back = gesture.axis == 2 ? dx > 60 && inbox_carousel.origin < HT_TAB_PITCH / 2 :
                notice_tap && result == HT_TOUCH_TAP && pressed_action.kind == A_NEED;
            if (back && needs.count) needs_enter(needs.row[needs.count - 1].id, false, ms());
            else if (notice_tap && result == HT_TOUCH_TAP && pressed_action.kind == A_NOTICE &&
                notice_row(index) >= 0 && !strcmp(pressed_action.id, s.notice[notice_row(index)].agent_id)) {
                if (index != ht_tab_carousel_index(&inbox_carousel)) ht_tab_carousel_go(&inbox_carousel, index, now);
                else dispatch(pressed_action);   // an arrow's side pages; the page opens
            }
            change();
        } else if (need_contact) {
            // A tap on the page opens its agent, wherever its row stands in the list by now. A swipe or an arrow's side
            // turns the pages, past the last to the news.
            if (need_tap && result == HT_TOUCH_TAP) {
                if (!strcmp(pressed_action.text, needs.row[needs.index].id)) dispatch(pressed_action);
                else needs_step(x < HT_WIDTH / 2 ? -1 : 1, now);
            } else if (gesture.axis == 2 && dx < -60 && needs.index == needs.count - 1) needs_step(1, now);
            if (s.view == NEEDS) needs_follow();
            change();
        } else if (pane_contact) {
            // Browsing the pane pages changes nothing; a tap on a page (or Done) opens that pane.
            int index = pressed_action.value;
            if (pane_tap && result == HT_TOUCH_TAP && pressed_action.kind == A_AGENT && index >= 0 &&
                index < s.count && !strcmp(pressed_action.id, s.agents[index].id)) dispatch(pressed_action);
            change();
        } else if (result == HT_TOUCH_TAP && s.touch_brake) {
            // DOWN already stopped desktop inertia. This entire tap is only a brake.
        } else if (surface && pressed_action.kind==A_TABS) {
            bool cancelled=workspace.cancelled || (workspace.touching && now-workspace.began>=5000);
            int chosen=ht_workspace_release(&workspace,x,y,gesture.axis,now);
            if (!s.touch_brake && !cancelled) {
                if (chosen>=0 && chosen<s.tab_count) {
                    action_t tab={.kind=A_TAB}; COPY(tab.id,s.tabs[chosen].id); dispatch(tab);
                } else if (result==HT_TOUCH_TAP || result==HT_TOUCH_HOLD) dispatch((action_t){.kind=A_TABS});
            }
            change();
        } else if (surface && home_footer(pressed_action.kind)) {
            /*
             * A BUTTON IS PRESSED AND RELEASED, not tapped within a tolerance.
             *
             * ht_gesture_end() calls a contact moved at 12 px — 1.20 mm on this glass — and allows a
             * tap 350 ms. A thumb on a circle held in the hand drifts further than that and lingers
             * longer, so a press that looked perfectly still classified as HT_TOUCH_NONE and the
             * button did nothing. Same fault the voice Discard control had, measured then at 21
             * presses in 49; the Focus face's microphone is where it surfaced again.
             *
             * So a footer control answers a release that lands back inside the rect its press began
             * on. Dragging OFF it still cancels — that is what makes it a button rather than a region
             * — and the footer has no scroll or swipe of its own to compete with, which is why the
             * rule belongs here and not on the surface above it, where 12 px is also what claims a
             * scroll.
             */
            if (result == HT_TOUCH_TAP || button_press) dispatch(pressed_action);
            change();
        } else if (surface && pressed_action.kind == A_PET &&
                   !gesture.guarded && s.touch_far2 < 24 * 24 && now - s.touch_started < 650) {
            /*
             * ON FOCUS A TOUCH ANYWHERE ON THE FACE TALKS (owner, 2026-10-01), and it is a THUMB's
             * touch, not an idealised tap. ht_gesture_end() calls a contact a tap only inside 12 px
             * (1.20 mm on this glass) and 350 ms; a real press drifts past both, which is the fault
             * the old microphone button had (21 presses in 49). So the face answers what a button
             * answers: a contact that did not scroll, never went more than 24 px from where it went
             * down (a drag that comes back is still a drag), and let go before the 650 ms that opens
             * the tabs.
             */
            ht_gesture_guard(&gesture, now);
            if (s.connected && !s.loading && active()) {
                agent_t *talker = active();
                if (talker->caps_off & CABLE_CAP_V) {
                    // The agent lives in another app, so there is nobody here to hear the microphone. Say where to
                    // go for two seconds instead, in the line "Try again" uses.
                    snprintf(s.hint, sizeof s.hint, "See it in %s", host_name(talker->host));
                    s.voice_retry_until = ms() + 2000;
                    if (!s.voice_retry_until) s.voice_retry_until = 1;
                    change();
                } else {
                    ESP_LOGI("habitat", "focus touch: start voice");
                    // Built as the old microphone's was: make_action names the agent on the face, and
                    // main-surface voice without a recipient is dropped.
                    dispatch(make_action((hit_t){.action = A_VOICE}));
                }
            }
        } else if (result == HT_TOUCH_TAP && pressed_action.kind == A_PET &&
                   (surface || s.view == VOICE || s.view == SELECTION)) {
            ht_gesture_guard(&gesture, now);
            if (s.view == VOICE) {
                ESP_LOGI("habitat", "gesture tap: finish voice");
                dispatch((action_t){.kind = A_VOICE_STOP});
            } else if (s.view != SELECTION) {
                // Focus's face answers its touches in the branch above; nothing more here.
            } else if (s.connected && !s.loading && pressed_action.id[0]) {
                ESP_LOGI("habitat", "gesture tap: start voice");
                pressed_action.kind = A_VOICE;
                dispatch(pressed_action);
            }
        } else if (result == HT_TOUCH_HOLD) {
            if (s.view == VOICE && pressed_action.kind == A_PET && cable_client_supports(CABLE_FEATURE_DRAFT)) {
                ht_gesture_guard(&gesture, now);
                dispatch((action_t){.kind = A_VOICE_STOP, .value = 1});
            } else if (s.view == DRAFT && pressed_action.kind == A_DRAFT_EDIT) {
                pressed_action.kind = A_DRAFT_OPTIONS; dispatch(pressed_action);
            } else if (surface && pressed_action.kind == A_PET)
                hold_open();
        } else if (result == HT_TOUCH_TAP) {
            if (pressed_action.kind == A_PET) {
                if (surface) dispatch(pressed_action); // immediate, harmless acknowledgement
            } else {
                ht_gesture_cancel(&gesture);
                dispatch(pressed_action);
            }
        } else if (gesture.axis == 1 && abs(dy) > 55 && abs(dy) > abs(dx)) {
            if (s.view == TABS || s.view == APPS || s.view == AGENTS || s.view == SETTINGS) {
                // The list consumed the drag already, including its final sample.
            } else if (s.view == DRAFT || s.view == DRAFT_OPTIONS) {
                // Reading a draft never submits or starts recording.
            } else if (s.view == FORM) {
                // The form cursor consumed the drag; never launch from motion.
            } else if (question_view(s.view)) {
                // Reading/choosing consumed this contact; motion cannot submit an answer.
            } else if (s.view == SELECTION) {
                // Its bounded reading cursor already consumed this vertical drag.
            } else if (surface && dy > 0 && (needs_bell(face_id()) || needs.count)) {
                // Pull down from the badge: it sits at the top edge and a pull is the gesture the rest of the
                // world already means by it. With the bell at 0 it still opens the rows a person has seen (C7).
                if (!needs_open()) view(INBOX);
            } else if (surface) {
                // A congested scroll queue cannot turn a scroll into navigation or voice.
            } else if (s.start_y >= 400 && dy < 0 && s.view == NEEDS)
                dispatch((action_t){.kind = A_NEED_ASIDE});
            else if (s.start_y >= 400 && dy < 0) {
                if (!message_over()) view(HOME);
            } else if (s.view == READER) {
                int next = s.offset + (dy < 0 ? 5 : -5);
                s.offset = next < 0 ? 0 : next;
            } else if (s.view == INBOX && s.notice_count)
                notice_turn(dy < 0 ? 1 : -1);
            else {
                int count = s.view == AGENTS     ? s.count
                            : s.view == TABS     ? s.tab_count
                            : s.view == MACHINES ? s.machine_count
                            : s.view == MODELS   ? s.model_count
                            : s.view == SETTINGS ? 9
                            : s.view == QUESTION ? s.q.item[s.q.index].count : 0;
                int next = s.offset + (dy < 0 ? 3 : -3);
                if (next >= 0 && next < count) s.offset = next;
            }
        } else if (gesture.axis == 2 && abs(dx) > 60 && abs(dx) > abs(dy)) {
            if (s.view == TABS || s.view == APPS) {
                // The carousel owns horizontal motion, including contacts that began on its footer.
            } else if (s.view == DRAFT || s.view == DRAFT_OPTIONS) {
                if (dx > 0) {
                    action_t a = make_action((hit_t){.action = s.view == DRAFT ? A_DRAFT_OPTIONS : A_DRAFT_BACK});
                    dispatch(a);
                }
            } else if (s.view == FORM) {
                if (dx > 0) dispatch((action_t){.kind = A_FORM_BACK, .revision = form.page.revision});
            } else if (question_view(s.view)) {
                if (dx>0 && !s.q.pending) view(s.view==ANSWER_REVIEW ? CHOICE : s.view==CHOICE ? QUESTION : HOME);
            } else if (s.view == NEEDS)
                needs_step(dx < 0 ? 1 : -1, now);
            else if (s.view == INBOX && needs.count && dx > 0 && !notice_page(s.offset))
                needs_enter(needs.row[needs.count - 1].id, false, ms());
            else if (s.view == INBOX && s.notice_count)
                notice_turn(dx < 0 ? 1 : -1);
            else if (surface && s.count && s.connected && !s.loading) {
                int i = s.active < 0 ? 0 : (s.active + (dx < 0 ? 1 : s.count - 1)) % s.count;
                action_t a = {.kind = A_AGENT};
                COPY(a.id, s.agents[i].id);
                dispatch(a);
            } else if (!surface && !message_over())
                view(HOME);
        }
        change();
    }
    s.touch_down = down;
    s.last_x = x;
    s.last_y = y;
    surface_tick(now);
}
void habitat_touch_cancel(void)
{
    bool visible = s.touch_down || s.pressed >= 0;
    input_cancel();
    // No release follows to settle APPS' and NEEDS' pages (one cancelled any other way still ends them on its release).
    ht_tab_carousel_cancel(&app_carousel);
    ht_tab_carousel_cancel(&needs_carousel);
    // The touch that wakes the glass comes here too. A sensor that only fails is no touch.
    if (visible || display_is_asleep()) s.last_touch = ms();
    s.touch_down = false; // driver swallows the rest of this contact until a trustworthy UP
    if (visible) change();
}
uint32_t habitat_next_wake_ms(void)
{
    uint32_t delay = 1000, now = ms();
    if (!s.ready)
        return delay;
    if (s.voice_open)
        delay = 125;
    if (s.view == TABS && tab_carousel.animating && !display_is_asleep()) delay = 16;
    if (s.view == APPS && app_carousel.animating && !display_is_asleep()) delay = 16;
    if (s.view == AGENTS && pane_carousel.animating && !display_is_asleep()) delay = 16;
    if (s.view == INBOX && inbox_carousel.animating && !display_is_asleep()) delay = 16;
    if (s.view == NEEDS && needs_carousel.animating && !display_is_asleep()) delay = 16;
    // A row that waits for the last touch alone opens as its 2 s end.
    ht_needs_guard_t guard = needs_guard(now);
    uint32_t quiet = now - guard.last_touch;
    guard.last_touch = now - HT_NEEDS_QUIET_MS;
    if (quiet < HT_NEEDS_QUIET_MS && HT_NEEDS_QUIET_MS - quiet < delay &&
        needs_due(&guard, now)) delay = HT_NEEDS_QUIET_MS - quiet;
    uint32_t retry = ht_need_texts_due(&need_texts, now);   // a whole text's one retry
    if (retry < delay) delay = retry ? retry : 1;
    if (selection.pending && delay > 100) delay = 100;
    if (visit.pending && delay > 100) delay = 100;
    if (s.view == FORM && delay > 100) delay = 100;
    if (s.view == OTA && ota.step == OTA_WRITING && ota.pct < 0 && !display_is_asleep()) {
        int32_t left = (int32_t)(ota.frame_at - now);   // getting ready's next frame
        uint32_t due = left < 1 ? 1 : (uint32_t)left;
        if (due < delay) delay = due;
    }
    if (character.motion.next_ms && character.motion.next_ms < delay) delay = character.motion.next_ms;
    if (status_animated()) {
        uint32_t due = status_wake_ms(now);
        if (due < delay) delay = due;
    }
    if (s.timer_at && (s.view == HOME || s.view == AGENT) && !display_is_asleep()) {
        int32_t left = (int32_t)(s.timer_at - now);
        uint32_t due = left < 1 ? 1 : (uint32_t)left;
        if (due < delay) delay = due;
    }
    if (s.pet_next_ms && (((s.view == HOME || s.view == AGENT) && !s.touch_down) || s.view == VOICE)) {
        int32_t left = (int32_t)(s.pet_next_ms - now);
        uint32_t due = left < 1 ? 1 : (uint32_t)left;
        if (due < delay) delay = due;
    }
    if ((s.view == HOME || s.view == AGENT) && pressed_action.kind == A_PET && s.touch_down && !s.touch_cancelled &&
        gesture.live && !gesture.moved && !gesture.guarded) {
        uint32_t elapsed = now - s.touch_started;
        uint32_t due = 650;
        uint32_t left = elapsed >= due ? 1 : due - elapsed;
        if (left < delay) delay = left;
    }
    uint32_t deadlines[] = {s.pet_pose ? s.pet_until : 0, s.nap ? s.nap_until : 0, s.voice_retry_until, s.error_until,
                           ota.until};
    for (unsigned i = 0; i < sizeof(deadlines) / sizeof(deadlines[0]); i++)
        if (deadlines[i]) {
            int32_t left = (int32_t)(deadlines[i] - now);
            if (left <= 0)
                return 1;
            if ((uint32_t)left < delay)
                delay = (uint32_t)left;
        }
    return delay;
}
void habitat_tick(void)
{
    if (!s.ready)
        return;
    uint32_t now = ms();
    if (s.voice_retry_until && (int32_t)(now - s.voice_retry_until) >= 0) {
        s.voice_retry_until = 0;
        change();
    }
    surface_tick(now);
    if (ht_workspace_tick(&workspace,now)) workspace_failed("The tab did not open. Choose it again.");
    if ((s.q.loading || (s.q.pending && !s.q.uncertain)) && (int32_t)(now-s.q.deadline)>=0) {
        if (s.q.loading) { s.q.loading=false; COPY(s.q.error,"Question did not arrive. Open the alert again."); }
        else { s.q.uncertain=true; COPY(s.q.error,"No answer receipt. Check the terminal before trying again."); }
        change();
    }
    if (ht_selection_tick(&selection, now)) change();
    if (!(s.voice_open && s.voice_carry) && ht_carry_tick(&carry,now)) {
        if (carry.error[0] && s.view==SELECTION) COPY(selection.error,carry.error);
        change();
    }
    // A background read must not begin halfway through a person's tap/drag.
    // An already pending request still settles or times out normally.
    if (s.view == FORM && (!s.touch_down || form.pending) && ht_form_tick(&form, now)) change();
    if (ht_draft_tick(&draft, now)) change();
    if (ht_visit_tick(&visit, now)) {
        s.pending_focus[0] = 0;
        COPY(s.title, "Visit ended");
        COPY(s.message, "The app did not answer. Try the alert again.");
        view(MESSAGE);
    }
    if (selection.active && !s.voice_open &&
        (!s.connected || !active() || strcmp(active()->id, selection.agent))) view(HOME);
    if (s.pet_pose && (int32_t)(now - s.pet_until) >= 0) {
        s.pet_pose = 0;
        change();
    }
    if (s.nap && (int32_t)(now - s.nap_until) >= 0) {
        s.nap = false;
        change();
    }
    if (s.voice_open) {
        display_bump_activity();
        uint32_t second = (now - s.voice_started) / 1000;
        // Recording is explicitly started and finished by the person. The energy estimate can
        // miss quiet speech and normal gaps between syllables; it must never discard their words.
        // Keep the existing duration cap, using the same finalization as tapping Done.
        if (audio_client_recording() && !s.voice_waiting && second >= 600) {
            audio_client_stop();
            s.voice_waiting = true;
            s.voice_wait_until = now + 65000;
            change();
        }
        if (!s.voice_start_pending && !audio_client_active() && !s.voice_waiting &&
            now - s.voice_started > 700) {
            dispatch((action_t){.kind = A_VOICE_ABORT, .value = 1});
            if (s.view == FORM) {
                COPY(form.page.error, "Recording stopped. Say the name again."); form.poll = now + 6000; change();
            } else if (s.view == DRAFT) {
                COPY(draft.page.error, "Recording stopped. Checking your draft."); change();
            } else {
                COPY(s.title, "Voice"); COPY(s.message, "Recording stopped. Please try again."); view(MESSAGE);
            }
        }
        if (s.voice_waiting && (int32_t)(now - s.voice_wait_until) >= 0) {
            dispatch((action_t){.kind = A_VOICE_ABORT, .value = 1});
            if (s.view == FORM) {
                COPY(form.page.error, "Search timed out. Say the name again."); form.poll = now + 6000; change();
            } else if (s.view == DRAFT) {
                COPY(draft.page.error, "No voice reply. Checking your draft."); change();
            } else {
                COPY(s.title, "Voice"); COPY(s.message, "No response yet. Check Harness on your computer."); view(MESSAGE);
            }
        }
    }
}
static void power(bool on)
{
    if (!on) {
        input_cancel();
        if (!s.voice_open && selection.active) view(HOME);
        return;
    }
}
void ui_init(void)
{
    display_lock();
    memset(&s, 0, sizeof(s));
    s.active = -1;
    s.pressed = -1;
    s.brightness = (config_load_brightness() * 100 + 127) / 255;
    s.muted = config_load_muted();
    memset(&character, 0, sizeof character);
    // Focus is the only character. Whatever an older firmware saved is not read.
    ht_character_select(&character, HT_CHARACTER_FOCUS);
    ESP_LOGI("habitat", "character %s; shared moods and controls", ht_character_name(character.id));
    uint8_t options = config_load_habitat_options();
    s.focus_face = (options & 1) != 0;
    s.quiet = (options & 4) != 0;
    s.straight_title = true;   // inert: the glass always draws straight across (owner, 2026-10-01); the field only echoes to the app
    s.ready = true;
    s.loading = true;
    s.view = HOME;
    s.dirty = true;
    scroll_reversed = config_load_scroll_reversed();
    display_set_power_cb(power);
    actions = xQueueCreate(8, sizeof(action_t));
    assert(actions);
    assert(xTaskCreate(worker, "habitat_actions", 6144, NULL, 4, NULL) == pdPASS);
    display_unlock();
    habitat_render_notify();
}
/*
 * THE SETTINGS, AS THE APP READS AND WRITES THEM.
 *
 * NVS is the record and this screen is the applier, so every field goes through the same two steps it
 * takes when a finger changes it here: save, then move the live state under the display lock. Read is
 * deliberately NOT a copy of what was last written — it reports what the device actually holds, which
 * is what makes a refusal self-correcting at the other end.
 */
void ui_settings_read(ui_settings_t *out)
{
    if (!out) return;
    memset(out, 0, sizeof *out);
    display_lock();
    out->brightness = (uint8_t)s.brightness;
    out->muted = s.muted;
    out->character = UI_CHARACTER_FOCUS_WIRE;
    out->quiet = s.quiet;
    out->straight_title = s.straight_title;
    out->focus_face = s.focus_face;
    out->scroll_reversed = scroll_reversed;
    // This firmware only builds round. The field stays on the wire because another device speaking
    // this protocol may not be, and the app hides a row rather than greying it — see ui_screens.h.
    out->round = true;
    out->face = HT_WIDTH;
    config_load_voicelang(out->voicelang, sizeof out->voicelang);
    display_unlock();
}
bool ui_settings_apply(const ui_settings_t *want, uint32_t fields, char *error, size_t cap)
{
    if (!want) return false;
    if (error && cap) error[0] = 0;
    // Validate everything BEFORE writing anything: a frame that names four rows and fails on the third
    // must not leave two of them changed and the app told the whole thing was refused.
    if ((fields & UI_SETTING_BRIGHTNESS) && want->brightness > 100) {
        if (error) snprintf(error, cap, "Brightness is 0 to 100.");
        return false;
    }
    if ((fields & UI_SETTING_VOICELANG) && !memchr(want->voicelang, '\0', sizeof want->voicelang)) {
        if (error) snprintf(error, cap, "Language code is too long.");
        return false;
    }
    display_lock();
    // The live state moves now, so the next frame is already right; the flash write is the worker's.
    if (fields & UI_SETTING_BRIGHTNESS) {
        s.brightness = want->brightness;
        display_set_brightness((uint8_t)((want->brightness * 255 + 50) / 100));
    }
    // Focus is the only face, and it always draws straight across: those two rows are not the app's to change.
    fields &= ~(uint32_t)(UI_SETTING_CHARACTER | UI_SETTING_STRAIGHT_TITLE);
    if (fields & UI_SETTING_FOCUS_FACE) s.focus_face = want->focus_face;
    if (fields & UI_SETTING_QUIET) s.quiet = want->quiet;
    if (fields & UI_SETTING_STRAIGHT_TITLE) s.straight_title = want->straight_title;
    if (fields & UI_SETTING_SCROLL) scroll_reversed = want->scroll_reversed;
    if (fields & UI_SETTING_MUTED) s.muted = want->muted;
    settings_pending.values = *want;
    settings_pending.values.brightness = (uint8_t)s.brightness;
    settings_pending.fields |= fields;
    bool queued = !fields || queue((action_t){.kind = A_SETTINGS_SAVE});
    change();
    display_unlock();
    if (!queued && error) snprintf(error, cap, "The device is busy. Try again.");
    return queued;
}
void ui_settings_changed(void)
{
    cable_client_report_settings();
}
void ui_set_brightness(uint8_t level)
{
    display_lock();
    s.brightness = (level * 100 + 127) / 255;
    display_set_brightness(level);
    change();
    display_unlock();
}

// The cable task staged a pet change (pet_store.c); mark the scene dirty so the next take applies it.
void ui_pets_changed(void)
{
    display_lock();
    change();
    display_unlock();
}

// Protocol-facing adapter. The cable reader never waits for rendering or a DMA transaction.
void ui_set_connected(bool value)
{
    display_lock();
    if (!value) {
        input_cancel();
        s.voice_retry_until = 0;
        s.pending_machine[0] = 0;
        // A reconnect may bring a newer saved result than our last live event.
        for (int i = 0; i < PANE_MEMORY_MAX; i++) s.memory[i].live_summary = false;
        if (workspace.phase!=HT_WORKSPACE_IDLE) {
            ht_workspace_cancel_request(&workspace); s.loading=false; s.active=-1; view(HOME);
        }
        s.q.valid=s.q.loading=s.q.pending=false; s.q.revision++;
        if (question_view(s.view)) view(HOME);
        ht_visit_close(&visit);
        ht_carry_close(&carry);
    }
    s.connected = value;
    if (!value && form.id[0]) { ht_form_reset(&form); view(HOME); }
    if (!value && draft.page.active) { ht_draft_reset(&draft); view(HOME); }
    if (!value && (s.voice_open || audio_client_active())) {
        audio_client_abort();
        voice_close();
        view(HOME);
    }
    change();
    display_unlock();
}
void ui_set_link_hint(ui_link_hint_t hint)
{
    display_lock();
    s.link_hint = hint;
    change();
    display_unlock();
}
void ui_project_set_name(const char *id, const char *name)
{
    display_lock();
    int i = ensure(id);
    if (i >= 0) {
        COPY(s.agents[i].name, name);
        change();
    }
    display_unlock();
}
void ui_project_set_engine(const char *id, const char *engine)
{
    display_lock();
    int i = find(id);
    if (i >= 0) {
        COPY(s.agents[i].engine, engine);
        change();
    }
    display_unlock();
}
void ui_project_set_machine(const char *id, const char *machine_id, const char *name)
{
    display_lock();
    int i = find(id);
    if (i >= 0) {
        COPY(s.agents[i].machine_id, machine_id);
        COPY(s.agents[i].machine, name);
        change();
    }
    display_unlock();
}
void ui_project_set_host_caps(const char *id, const char *host, uint8_t caps)
{
    display_lock();
    int i = find(id);
    if (i >= 0) {
        uint8_t off = (uint8_t)(~caps & CABLE_CAPS_ALL);
        if (strcmp(s.agents[i].host, host ? host : "") || s.agents[i].caps_off != off) {
            COPY(s.agents[i].host, host);
            s.agents[i].caps_off = off;
            change();
        }
    }
    display_unlock();
}
void ui_fleet_set_view(bool machine)
{
    display_lock();
    if (s.machine_view != machine) {
        s.machine_view = machine;
        if (s.view == APPS) view(HOME);   // a window's list is picked by tab
        change();
    }
    display_unlock();
}
void ui_apps_replace(const cable_app_t *rows, int count, const char *shown)
{
    display_lock();
    // APPS stays on its app by id, never by place: a list that moved keeps the person on the same app, the page of an
    // app that went closes up, and no app left closes the picker: to TABS from the switch, to the face otherwise.
    int at = ht_tab_carousel_index(&app_carousel);
    char on[CABLE_APP_ID_MAX] = "";
    if (s.view == APPS && at >= 0 && at < s.app_count) COPY(on, s.apps[at].id);
    s.app_count = !rows || count < 0 ? 0 : count > CABLE_MAX_APPS ? CABLE_MAX_APPS : count;
    if (s.app_count) memcpy(s.apps, rows, (size_t)s.app_count * sizeof *rows);
    COPY(s.app_shown, shown);
    s.apps_known = true;
    // The host answers a pick with `apps` showing that app; one showing another means it ignored the pick, which must
    // not land the face later, when that app is shown for another reason.
    if (strcmp(s.app_landing, s.app_shown)) s.app_landing[0] = 0;
    if (s.view == APPS) {
        int i = app_index(on);
        if (!s.app_count) {
            if (apps_from_switch()) tabs_open();
            else view(HOME);
        } else if (i != at || app_carousel.count != s.app_count)   // the same page in the same list keeps a dragging finger
            ht_tab_carousel_reset(&app_carousel, s.app_count, i < 0 ? at : i);
    }
    change();
    display_unlock();
}
void ui_apps_forget(void)
{
    display_lock();
    s.app_count = 0;
    s.app_shown[0] = 0;
    s.apps_known = false;
    s.app_landing[0] = 0;
    if (s.view == APPS) view(HOME);
    change();
    display_unlock();
}
void ui_project_set_selected_model(const char *id, const char *model)
{
    display_lock();
    int i = find(id);
    if (i >= 0) {
        COPY(s.agents[i].model, model);
        change();
    }
    display_unlock();
}
void ui_project_reconcile_selected_model(const char *id, const char *model)
{
    ui_project_set_selected_model(id, model);
}
void ui_projects_bulk_begin(void)
{
    display_lock();
    s.bulk++;
    display_unlock();
}
void ui_projects_bulk_end(void)
{
    display_lock();
    if (s.bulk)
        s.bulk--;
    change();
    display_unlock();
}
void ui_project_remove(const char *id)
{
    display_lock();
    int i = find(id);
    if (i >= 0) {
        if (s.active == i && s.view != TABS && s.view != NEEDS) {
            input_cancel();
        }
        memmove(&s.agents[i], &s.agents[i + 1], (size_t)(s.count - i - 1) * sizeof(agent_t));
        s.count--;
        if (s.active > i)
            s.active--;
        else if (s.active >= s.count)
            s.active = s.count - 1;
        change();
    }
    display_unlock();
}
void ui_project_clear_all(void)
{
    display_lock();
    if (s.view != TABS && s.view != NEEDS) input_cancel();
    s.count = 0;
    s.active = -1;
    change();
    display_unlock();
}
void ui_project_apply_order(const char *const *ids, int n)
{
    static EXT_RAM_BSS_ATTR agent_t swap;
    display_lock();
    char selected[ID_MAX] = "";
    if (active())
        COPY(selected, active()->id);
    for (int i = 0; i < n && i < s.count; i++) {
        int j = find(ids[i]);
        if (j >= 0 && j != i) {
            swap = s.agents[i];
            s.agents[i] = s.agents[j];
            s.agents[j] = swap;
        }
    }
    s.active = find(selected);
    change();
    display_unlock();
}
int ui_project_count(void)
{
    display_lock();
    int n = s.count;
    display_unlock();
    return n;
}
bool ui_project_id_at(int i, char *buf, size_t n)
{
    display_lock();
    bool ok = i >= 0 && i < s.count;
    if (ok)
        copy(buf, n, s.agents[i].id);
    display_unlock();
    return ok;
}
bool ui_project_known(const char *id)
{
    display_lock();
    bool ok = find(id) >= 0;
    display_unlock();
    return ok;
}
static void event(const char *id, const char *session, const char *kind, const char *text_,
                  const char *recap, bool restore)
{
    display_lock();
    pane_memory_t *m = pane_memory(id, true);
    if (!m) { display_unlock(); return; }
    int i = find(id);
    agent_t *a = i >= 0 ? &s.agents[i] : NULL;
    if (session && *session)
        COPY(m->session, session);
    if (kind && !strcmp(kind, "activity")) {
        // Activity is a read of the current terminal, not a new turn or a recap.
        // A late read must never reanimate an idle pane.
        if (m->busy && ms() - m->last_busy <= BUSY_FUSE_MS) {
            activity_text(m->activity, sizeof m->activity, text_);
            if (a) { COPY(a->tool, m->activity); change(); }
        }
        display_unlock(); return;
    }
    if (kind && (!strcmp(kind, "processing") || !strcmp(kind, "summarizing"))) {
        if (!restore) {
            if (!m->busy) {
                m->busy_ms = ms();
                m->activity[0] = 0;
                if (a && i == s.active) s.character_activity++;
            }
            m->busy = true;
            m->awaiting_result = true;
            m->last_busy = ms();
            // Old bridges send these generic labels. Keep liveness, but do not
            // pretend they are words being displayed by the agent itself.
            if (text_ && *text_ && strcmp(text_, "Processing") &&
                strcmp(text_, "Summarizing...") && strcmp(text_, "Summarizing\xe2\x80\xa6"))
                activity_text(m->activity, sizeof m->activity, text_);
            if (a) {
                a->busy = true;
                a->recap_ready = false;
                a->busy_ms = m->busy_ms;
                a->last_busy = m->last_busy;
                COPY(a->session, m->session);
                COPY(a->tool, m->activity);
            }
        }
        if (a) change();
        display_unlock();
        return;
    }
    if (!restore) { m->busy = false; m->activity[0] = 0; }
    bool has_text = text_ && *text_ && strcmp(text_, "done");
    if ((has_text || (recap && *recap)) && !(restore && (m->live_summary || m->awaiting_result || m->busy))) {
        char preview[sizeof m->preview];
        recap_preview(preview, sizeof preview, recap && *recap ? recap : text_);
        // Retain history privately, but a new turn stays in presence mode until
        // its own live result arrives. Late history cannot resurrect an old recap.
        if (preview[0]) {
            m->awaiting_result = false;
            COPY(m->preview, preview);
            COPY(m->full, has_text ? text_ : recap);
            if (!restore) m->live_summary = true;
        }
    }
    pane_memory_apply(a, m);
    // Agent events may belong to an earlier turn. Only the voice result finishes voice UI.
    if (a) change();
    display_unlock();
}
void ui_project_emit(const char *id, const char *session, const char *kind, const char *text_,
                     const char *recap)
{
    event(id, session, kind, text_, recap, false);
}
void ui_project_restore_event(const char *id, const char *kind, const char *text_,
                              const char *recap)
{
    event(id, NULL, kind, text_, recap, true);
}
void ui_project_clear_event(const char *id)
{
    display_lock();
    pane_memory_t *m = pane_memory(id, false);
    if (m) { m->preview[0] = m->full[0] = 0; m->live_summary = false; }
    int i = find(id);
    if (i >= 0) {
        s.agents[i].preview[0] = 0;
        s.agents[i].full[0] = 0;
        s.agents[i].has_event = false;
        s.agents[i].recap_ready = false;
        change();
    }
    display_unlock();
}
int ui_prune_stale_busy(void)
{
    display_lock();
    int n = 0;
    uint32_t now = ms();
    for (int i = 0; i < s.count; i++)
        if (s.agents[i].busy && now - s.agents[i].last_busy > BUSY_FUSE_MS) {
            s.agents[i].busy = false;
            pane_memory_t *m = pane_memory(s.agents[i].id, false);
            if (m) m->busy = false;
            n++;
        }
    if (n)
        change();
    display_unlock();
    return n;
}
void ui_fleet_set(int total, bool window)
{
    display_lock();
    s.total = total;
    s.window = window;
    change();
    display_unlock();
}
void ui_focus_project(const char *id)
{
    if (!id || !*id || strnlen(id, ID_MAX) >= ID_MAX) return;
    display_lock();
    int i = find(id);
    if (i < 0) {
        COPY(s.pending_focus, id);
        display_unlock();
        return;
    }
    bool requested = s.pending_focus[0] && !strcmp(s.pending_focus, id);
    s.pending_focus[0] = 0;
    bool opened = s.opening_notice[0] && !strcmp(s.opening_notice, id);
    if (opened) s.opening_notice[0] = 0;
    if (s.active != i && s.view != TABS && s.view != NEEDS) {
        input_cancel();
    }
    s.active = i;
    // Focus changes the main surface's recipient. Voice and confirmations keep their pinned targets.
    // A requested remote open lands only after the host has supplied that agent.
    if (opened && s.view == INBOX) view(HOME);
    else if (requested && s.view == MESSAGE && !visit.pending) {
        if (visit.available && !strcmp(visit.agent,id) && is_question(id)) open_asked(id);
        else view(AGENT);
    }
    if (visit.available && !visit.pending && strcmp(visit.agent, id)) ht_visit_close(&visit);
    change();
    display_unlock();
}
void ui_apply_pending_focus(void)
{
    display_lock();
    char id[ID_MAX];
    COPY(id, s.pending_focus);
    display_unlock();
    if (id[0] && ui_project_known(id))
        ui_focus_project(id);
}
void ui_show_projects(void)
{
    display_lock();
    view(HOME);
    display_unlock();
}
void ui_enter_boot_loading(void)
{
    display_lock();
    s.loading = true;
    view(HOME);
    display_unlock();
}
void ui_land_after_reload(void)
{
    display_lock();
    if (s.loading && (workspace.phase==HT_WORKSPACE_IDLE || workspace.phase==HT_WORKSPACE_READY)) {
        ht_workspace_cancel_request(&workspace);
        s.loading = false;
        // The switch's APPS stays as TABS does: it was opened while the swipe's tab was loading. A needs page stays too.
        if (s.view != TABS && !needs_here() && !apps_from_switch()) view(HOME);
    }
    // The ring of an app picked here: the `apps` that names it came first, so this list is that app's.
    if (s.app_landing[0] && !strcmp(s.app_landing, s.app_shown)) {
        s.app_landing[0] = 0;
        if (s.active != 0 && s.view != NEEDS) input_cancel();
        s.active = s.count ? 0 : -1;
    }
    change();
    display_unlock();
}
void ui_workspace_applied(const char *tab, uint32_t generation)
{
    display_lock();
    if (!strcmp(s.selected_tab,workspace.pending)) ht_workspace_applied(&workspace,tab,generation);
    display_unlock();
}
bool ui_scroll_reportable(void)
{
    return s.ready && s.connected && !s.loading && (s.view == HOME || s.view == AGENT) && active() &&
           !display_is_asleep() && !s.voice_open && !audio_client_active();
}
void ui_notif_open(void)
{
    display_lock();
    notice_open();
    display_unlock();
}
static void notice_drop(int i)
{
    memmove(&s.notice[i], &s.notice[i + 1], (size_t)(s.notice_count - i - 1) * sizeof(cable_notif_t));
    s.notice_count--;
    if (s.view == INBOX && i < s.offset) s.offset--;
}
static void notice_remove(const char *id, bool questions_too)
{
    if (!id) return;
    for (int i = s.notice_count - 1; i >= 0; i--)
        if (!strcmp(s.notice[i].agent_id, id) && (questions_too || !s.notice[i].question)) notice_drop(i);
}
// An answered or closed question goes alone: the news beside it stays.
static void notice_remove_question(const char *id)
{
    for (int i = s.notice_count - 1; i >= 0; i--)
        if (s.notice[i].question && !strcmp(s.notice[i].agent_id, id)) notice_drop(i);
}
static void notice_sync_view(void)
{
    if (s.view != INBOX) return;
    // Reconcile after the complete mutation, never during remove-then-add.
    // Cancel a finger already down so the new home cannot receive its release.
    input_cancel();
    if (!notice_pages()) view(HOME);
    else if (s.offset >= s.notice_count) s.offset = s.notice_count - 1;
}
// The card being read is named by its agent and its kind: an agent's question and its news are two rows. Returns
// whether it is the question.
static bool notice_selection(char *id, size_t capacity)
{
    bool reading = s.view == INBOX && s.offset >= 0 && s.offset < s.notice_count;
    copy(id, capacity, reading ? s.notice[s.offset].agent_id : "");
    return reading && s.notice[s.offset].question;
}
static void notice_restore_selection(const char *id, bool question)
{
    if (s.view != INBOX || !id[0]) return;
    // The same row if it is still there, else that agent's other one.
    int at = -1;
    for (int i = 0; i < s.notice_count; i++) {
        if (strcmp(id, s.notice[i].agent_id)) continue;
        if (at < 0) at = i;
        if (s.notice[i].question == question) { at = i; break; }
    }
    if (at >= 0) s.offset = at;
}
// Makes room in a full inbox for a row, false when there is none. A question waits on the person, so it never gives
// way to a message: the oldest message goes, else the oldest question for a question. The card being read (`kept`)
// stays, and arrival never moves it. Rows run newest first, a held card last.
static bool notice_make_room(bool question, const char *kept, bool kept_question)
{
    if (s.notice_count < NOTICES) return true;
    for (int pass = 0; pass < (question ? 2 : 1); pass++)
        for (int i = s.notice_count - 1; i >= 0; i--)
            if (s.notice[i].question == (pass == 1) &&
                !(!strcmp(kept, s.notice[i].agent_id) && s.notice[i].question == kept_question)) {
                notice_drop(i);
                return true;
            }
    return false;
}
// The row added, or NULL when the id is refused.
static cable_notif_t *notice_add(const char *id, const char *name, const char *machine, const char *recap,
                                 bool question, bool failed)
{
    if (!id || !*id || strnlen(id, ID_MAX) >= ID_MAX) return NULL;
    char selected[ID_MAX]; bool selected_question = notice_selection(selected, sizeof selected);
    // News replaces that agent's news and leaves its open question beside it: a turn's summary or failure arriving
    // while it waits took the question off the dial (2026-11-18). A question replaces both, as it is the newer state.
    notice_remove(id, question);
    if (!notice_make_room(question, selected, selected_question)) return NULL;
    int pos = 0;
    if (!question)
        while (pos < s.notice_count && s.notice[pos].question)
            pos++;
    memmove(&s.notice[pos + 1], &s.notice[pos],
            (size_t)(s.notice_count - pos) * sizeof(cable_notif_t));
    s.notice_count++;
    cable_notif_t *n = &s.notice[pos];
    memset(n, 0, sizeof(*n));
    COPY(n->agent_id, id);
    COPY(n->name, name && *name ? name : "Harness");
    COPY(n->machine, machine);
    recap_preview(n->summary, sizeof n->summary, recap);
    n->question = question;
    n->failed = failed;
    n->read_on_dial = notice_was_read(n);
    if (!++s.notice_revision) ++s.notice_revision;
    n->display_revision = s.notice_revision;
    n->received_ms = ms();
    notice_restore_selection(selected, selected_question);
    // A row with no page of its own can be the first of a whole list: that the inbox is empty is its caller's to see.
    if (notice_pages()) notice_sync_view();
    return n;
}
// Rows are news, and news goes stale: a drawer row left alone for 6 h goes away. A question stays until
// it is answered. The signed difference keeps the 49-day ms() wrap harmless.
#define NOTICE_TTL_MS 21600000u
#define ERROR_VIEW_MS 8000u
static void notice_expire(uint32_t now)
{
    bool gone = false;
    for (int i = s.notice_count - 1; i >= 0; i--)
        if (!s.notice[i].question && (int32_t)(now - s.notice[i].received_ms) >= (int32_t)NOTICE_TTL_MS) {
            notice_remove(s.notice[i].agent_id, false);
            gone = true;
        }
    if (gone) { notice_sync_view(); change(); }
}
bool ui_notify_summary(const char *id, const char *name, const char *machine, const char *recap,
                       const char *tier, bool quiet, bool silent)
{
    if (!id || !*id || strnlen(id, ID_MAX) >= ID_MAX) return false;
    // 0 silent, 1 list, 2 alert. An old daemon sends no tier but does send the flags.
    int level = tier && !strcmp(tier, "silent") ? 0 : tier && !strcmp(tier, "list") ? 1 :
        tier && !strcmp(tier, "alert") ? 2 : silent ? 0 : quiet ? 1 : 2;
    if (!level) return false;
    display_lock();
    notice_forget_read(id, false); // A fresh completion is new even if its words repeat.
    // A full inbox of open questions refuses the row: with nothing to read, nothing rings, wakes or celebrates.
    bool filed = notice_add(id, name, machine, recap, false, false) != NULL;
    // The daemon decides whether the person is already with the agent: every alert it sends rings.
    bool alert = filed && level == 2;
    uint32_t now = ms();
    if (alert && !waiting() && !s.nap && !s.quiet && (!s.last_celebration || now - s.last_celebration >= 20000)) {
        s.pet_pose = 3;
        s.pet_until = now + 2000;
        s.last_celebration = now;
    }
    change();
    if (alert) display_wake();
    display_unlock();
    return alert;
}
bool ui_turn_error(const char *id, const char *message)
{
    if (!id || !*id || strnlen(id, ID_MAX) >= ID_MAX) { ui_cable_toast(message); return false; }
    if (!message || !*message) message = "The turn failed";
    display_lock();
    int known = find(id);
    notice_forget_read(id, false);
    // A row refused by a full inbox of open questions leaves the toast, as an error about no agent has, and no ring.
    bool ring = notice_add(id, known >= 0 ? s.agents[known].name : NULL, NULL, message, false, true);
    // Like any toast, never over a live recording or the person's own question; the drawer row still keeps the failure.
    if (!s.voice_open && !question_view(s.view)) {
        COPY(s.title, "Harness");
        COPY(s.message, message);
        view(MESSAGE);
        if (s.view == MESSAGE) { s.error_until = ms() + ERROR_VIEW_MS; if (!s.error_until) s.error_until = 1; }
    }
    change();
    if (ring) display_wake();
    display_unlock();
    return ring;
}
void ui_notif_seen(const char *id)
{
    display_lock();
    bool opened = id && s.opening_notice[0] && !strcmp(s.opening_notice, id);
    for (int i = 0; id && i < s.notice_count; i++)
        if (!strcmp(s.notice[i].agent_id, id)) notice_mark_read(&s.notice[i]);
    notice_remove(id, false);
    notice_sync_view();
    change();
    display_unlock();
    // An already-focused desktop pane may only echo "seen", with no focus
    // change. That acknowledgement also completes the requested inbox open.
    if (opened) ui_focus_project(id);
}
void ui_notif_read(const char *id, const char *token)
{
    if (!id || !token || !token[0]) return;
    display_lock();
    for (int i = 0; i < NOTICES; i++)
        if (!strcmp(s.notice_reads[i].id, id) && !strcmp(s.notice_reads[i].token, token))
            s.notice_reads[i].pending = false;
    bool opened = false;
    for (int i = 0; i < s.notice_count; i++) {
        cable_notif_t *n = &s.notice[i];
        if (strcmp(n->agent_id, id) || strcmp(n->read_token, token)) continue;
        n->read_on_dial = true;
        opened = !strcmp(s.opening_notice, id);
        if (s.view != INBOX || i != s.offset || opened) {
            // A read row goes alone: an agent's news and its open question are two rows.
            notice_drop(i); notice_sync_view();
        }
        change(); break;
    }
    display_unlock();
    if (opened) ui_focus_project(id);
}
void ui_notif_replace(const cable_notif_t *rows, int count)
{
    display_lock();
    char selected[ID_MAX]; bool selected_question = notice_selection(selected, sizeof selected);
    cable_notif_t held = {0};
    if (selected[0] && s.notice[s.offset].read_on_dial && s.notice[s.offset].read_token[0])
        held = s.notice[s.offset];
    if (!rows || count < 0) count = 0;
    if (count > NOTICES) count = NOTICES;
    s.notice_count = 0;
    for (int i = count - 1; i >= 0; i--) {
        // The token goes on the row just added: the first row of that agent can be its question.
        cable_notif_t *n = notice_add(rows[i].agent_id, rows[i].name, rows[i].machine, rows[i].summary,
                                      rows[i].question, rows[i].failed);
        if (n) {
            COPY(n->read_token, rows[i].read_token);
            n->read_on_dial = notice_was_read(n);
        }
    }
    // An authoritative absence acknowledges the read. It must not make the
    // card disappear while the person is still reading it.
    for (int i = 0; i < NOTICES; i++) if (s.notice_reads[i].pending) {
        bool present = false;
        for (int j = 0; j < count; j++)
            if (!strcmp(rows[j].agent_id, s.notice_reads[i].id) &&
                !strcmp(rows[j].read_token, s.notice_reads[i].token)) present = true;
        if (!present) s.notice_reads[i].pending = false;
    }
    bool retained = false;
    for (int i = 0; i < s.notice_count; i++)
        if (!strcmp(s.notice[i].agent_id, selected) && s.notice[i].question == selected_question) retained = true;
    if (held.agent_id[0] && !retained && notice_make_room(held.question, "", false))
        s.notice[s.notice_count++] = held;
    notice_restore_selection(selected, selected_question);
    notice_sync_view();
    change();
    display_unlock();
}
// Which notices have a page, a bit a row.
static uint32_t notice_paged_rows(void)
{
    _Static_assert(NOTICES <= 32, "a bit a notice");
    uint32_t paged = 0;
    for (int i = 0; i < s.notice_count; i++) paged |= (uint32_t)notice_paged(i) << i;
    return paged;
}
// The needs rows changed, and these had a page before. The targets on the glass and a page on its way name pages by their
// old places: the page that is read stays, at its place by now, with no target until it is drawn again.
static void notice_repage(uint32_t before)
{
    if (notice_paged_rows() == before) return;
    notice_sync_view();
    if (s.view != INBOX) return;
    s.hit_count = 0;
    ht_tab_carousel_reset(&inbox_carousel, notice_pages(), notice_page(s.offset));
}
bool ui_needs_replace(const ht_need_t *rows, int count, int total)
{
    display_lock();
    needs_closed();
    const ht_need_t *page = ht_needs_page(&needs);
    char shown[sizeof needs.row[0].id] = "";
    int at = needs.index;
    if (page) COPY(shown, page->id);
    // Its page is up. Never a Voice's: while that sends, NEEDS is under it.
    bool clarify = s.view == NEEDS && !strcmp(needs.sending, shown);
    uint32_t news = notice_paged_rows();
    // Under a message a page closes with its row: the one that takes its place was on nobody's glass.
    bool goes = s.view == MESSAGE && page && page->state == HT_NEED_OPENED;
    for (int i = 0; i < count; i++) goes = goes && strcmp(rows[i].id, shown);
    if (goes) ht_needs_aside(&needs);
    bool rings = ht_needs_replace(&needs, rows, count, total, ms());
    for (int i = 0; i < needs.count; i++) {
        // Drawn as a notice's words are (notice_add).
        char text[sizeof needs.row[i].text];
        recap_preview(text, sizeof text, needs.row[i].text);
        COPY(needs.row[i].text, text);
    }
    page = ht_needs_page(&needs);
    if (s.view == NEEDS && (!page || page->state != HT_NEED_OPENED)) needs_back();   // none may stand in its place
    else if (s.view == NEEDS && strcmp(page->id, shown)) {
        // Another page is there: the finger on the one before is not for it.
        input_cancel();
        ht_tab_carousel_reset(&needs_carousel, needs.count, needs.index);
    } else if (s.view == NEEDS) {
        // The same page, at its place by now: a drag and what it settles on go on from there. The targets on the glass name
        // rows by their old places, so there are none until it is drawn again.
        int by = (needs.index - at) * HT_TAB_PITCH, last = (needs.count - 1) * HT_TAB_PITCH;
        if (by) s.hit_count = 0;
        needs_carousel.count = needs.count;
        needs_carousel.position += by;
        needs_carousel.origin += by;
        needs_carousel.from += by;
        needs_carousel.target += by;
        if (needs_carousel.target > last) needs_carousel.target = last;
        if (needs_carousel.target < 0) needs_carousel.target = 0;
    }
    needs_texts_sync();
    notice_repage(news);
    if (clarify) s.clarify_shut = true;   // after all that the list moves itself
    change();
    if (rings) display_wake();
    display_unlock();
    return rings;
}
void ui_needs_forget(void)
{
    display_lock();
    uint32_t news = notice_paged_rows();
    ht_needs_forget(&needs);
    ht_need_texts_forget(&need_texts);
    s.clarify_request[0] = 0;
    if (s.view == NEEDS) needs_back();
    notice_repage(news);
    change();
    display_unlock();
}
void ui_needs_text(const char *id, const char *text)
{
    static EXT_RAM_BSS_ATTR char clean[HT_NEEDS_TEXT_BYTES];   // off the reader task's stack
    display_lock();
    recap_preview(clean, sizeof clean, text);   // as a row's text is (ui_needs_replace)
    ht_need_text_t *slot = ht_need_texts_land(&need_texts, id, clean);
    if (slot) slot->lines = (uint8_t)needs_layout(slot->text, slot->line);   // once: a frame draws what it keeps
    needs_texts_sync();
    if (slot && s.view == NEEDS) change();   // its page or the next, which a slide shows
    display_unlock();
}
void ui_clarify_result(const char *id, const char *request, bool ok, const char *message)
{
    display_lock();
    // Whose answer it is the rows may not know by now: the list that took the row ended its send. Where neither its page nor
    // what came in that page's place is there, the person went on already (Diego, 2026-12-01).
    bool mine = request && *request && !strcmp(s.clarify_request, request);
    bool here = s.clarify_shut || (s.view == NEEDS && !strcmp(needs.row[needs.index].id, needs.sending));
    if (mine) s.clarify_request[0] = 0;
    mine = mine && ms() - s.clarify_ms < HT_NEEDS_CLARIFY_MS;
    // Its agent asks again in its app, which the daemon brings forward: its face, from the card's page as it is. A next page
    // turned to on the way would be taken as seen, never drawn, and its text asked for nobody. An agent off the roster
    // leaves the page or view the list and the answer left.
    bool face = mine && ok && here && find(s.clarify_agent) >= 0;
    needs_closed();   // what it says is for the page as it is, open or not
    if (ht_needs_result(&needs, id, request, ok, message)) {
        if (ok && !face) needs_clarified(id);
        change();
    }
    if (face) needs_face(s.clarify_agent);
    display_unlock();
}
static void question_load(const cJSON *questions)
{
    s.q.count=s.q.index=s.q.choice=0; s.q.supported=true; s.q.valid=false;
    memset(s.q.item,0,sizeof s.q.item);
    const cJSON *item;
    cJSON_ArrayForEach(item,questions) {
        if (s.q.count==QUESTION_MAX) { s.q.supported=false; break; }
        question_item_t *q=&s.q.item[s.q.count++];
        const cJSON *key=cJSON_GetObjectItemCaseSensitive(item,"key"),
            *prompt=cJSON_GetObjectItemCaseSensitive(item,"q"),
            *options=cJSON_GetObjectItemCaseSensitive(item,"options");
        COPY(q->key,cJSON_IsString(key) ? key->valuestring : "");
        COPY(q->prompt,cJSON_IsString(prompt) ? prompt->valuestring : "");
        q->multi=cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(item,"multi"));
        q->can_text=!q->multi && cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(item,"canText"));
        if (!cJSON_IsString(key) || !q->key[0] || strlen(key->valuestring)>=sizeof q->key ||
            !cJSON_IsString(prompt) || !q->prompt[0] || strlen(prompt->valuestring)>=sizeof q->prompt ||
            !ui_can_display(q->prompt,UI_FONT,348,256)) s.q.supported=false;
        const cJSON *option;
        cJSON_ArrayForEach(option,options) {
            if (q->count==OPTION_MAX) { s.q.supported=false; break; }
            if (!cJSON_IsString(option) || !option->valuestring[0]) { s.q.supported=false; continue; }
            if (strlen(option->valuestring)>=sizeof q->options[0] ||
                !ui_can_display(option->valuestring,UI_FONT,348,256)) s.q.supported=false;
            COPY(q->options[q->count++],option->valuestring);
        }
        if (!q->count) s.q.supported=false;
    }
    s.q.valid=s.q.count>0;
}
bool ui_question_show(const char *id, const char *name, const char *machine, const char *request,
                      const cJSON *questions, bool list)
{
    if (!id || !request) return false;
    display_lock();
    const cJSON *first=cJSON_GetArrayItem(questions,0);
    const cJSON *prompt=cJSON_GetObjectItemCaseSensitive(first,"q");
    // A list row was rung before: its receipt is kept, so a question already read here stays read.
    if (!list) notice_forget_read(id, true);
    cable_notif_t *n = notice_add(id,name,machine,cJSON_IsString(prompt) ? prompt->valuestring : "Needs your answer",true,false);
    if (list && n && notice_question_read(n)) n->read_on_dial = true;
    if (n && !notice_pages()) notice_sync_view();
    // A different agent's alert cannot replace the question being read.
    if (s.q.valid && !strcmp(s.q.agent,id) && strcmp(s.q.request,request)) {
        s.q.valid=false; s.q.pending=false; s.q.revision++;
        if (question_view(s.view)) { COPY(s.q.error,"The question changed. Open the alert again."); view(QUESTION); }
    }
    // The question is shown on the home face, in the recap's place (render_home): no screen opens
    // for it. The display wakes so a person glancing over sees it; a list row does not, as it rang before.
    change();
    bool ring = !list;
    if (ring) display_wake();
    display_unlock();
    return ring;
}
void ui_question_state(const cJSON *p)
{
    const cJSON *agent=cJSON_GetObjectItemCaseSensitive(p,"agentId"),
        *fetch=cJSON_GetObjectItemCaseSensitive(p,"requestId"),
        *id=cJSON_GetObjectItemCaseSensitive(p,"id"),
        *token=cJSON_GetObjectItemCaseSensitive(p,"token"),
        *name=cJSON_GetObjectItemCaseSensitive(p,"name"),
        *error=cJSON_GetObjectItemCaseSensitive(p,"error");
    if (!cJSON_IsString(agent) || !cJSON_IsString(fetch)) return;
    display_lock();
    if (s.q.loading && s.view==QUESTION && !strcmp(agent->valuestring,s.q.agent) && !strcmp(fetch->valuestring,s.q.fetch)) {
        s.q.loading=false;
        if (cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p,"ok")) && cJSON_IsString(id) &&
            strlen(id->valuestring)<sizeof s.q.request && cJSON_IsString(token) && token->valuestring[0] &&
            strlen(token->valuestring)<sizeof s.q.token) {
            COPY(s.q.request,id->valuestring); COPY(s.q.token,token->valuestring);
            if (cJSON_IsString(name)) COPY(s.q.name,name->valuestring);
            question_load(cJSON_GetObjectItemCaseSensitive(p,"questions"));
            if (cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p,"submitted"))) {
                s.q.pending=s.q.uncertain=true;
                COPY(s.q.error,"An answer was already sent. Check the terminal.");
            }
        } else COPY(s.q.error,cJSON_IsString(error) ? error->valuestring : "Could not load the question.");
        input_cancel(); change();
    }
    display_unlock();
}
void ui_answer_receipt(const cJSON *p)
{
    const cJSON *agent=cJSON_GetObjectItemCaseSensitive(p,"agentId"),
        *fetch=cJSON_GetObjectItemCaseSensitive(p,"requestId"),
        *token=cJSON_GetObjectItemCaseSensitive(p,"token"),
        *error=cJSON_GetObjectItemCaseSensitive(p,"error");
    if (!cJSON_IsString(agent) || !cJSON_IsString(fetch) || !cJSON_IsString(token)) return;
    display_lock();
    if (s.q.pending && !strcmp(s.q.agent,agent->valuestring) && !strcmp(s.q.fetch,fetch->valuestring) &&
        !strcmp(s.q.token,token->valuestring)) {
        if (cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p,"ok"))) {
            if (cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p,"pending"))) { display_unlock(); return; }
            s.q.valid=s.q.pending=false; s.q.revision++; notice_remove_question(s.q.agent);
            // The person waits on Send, so a finger may already be on its way: guard home's tap that starts a voice.
            if (question_view(s.view)) { view(HOME); ht_gesture_guard(&gesture, ms()); }
            notice_sync_view();
        } else {
            s.q.uncertain=true;
            COPY(s.q.error,cJSON_IsString(error) ? error->valuestring : "Could not confirm. Check the terminal.");
            change();
        }
    }
    display_unlock();
}
void ui_question_close(const char *id, const char *request)
{
    if (!id || !request) return;
    display_lock();
    // A loading screen has no request id yet, and an error screen (did not arrive, changed, could not load) holds
    // no live question, only "Open the alert again.", so a close for its agent closes either. A close naming
    // another question of the open agent leaves a question being read alone.
    if (!strcmp(s.q.agent,id) && (s.q.loading || !s.q.valid || !strcmp(s.q.request,request))) {
        s.q.valid=s.q.pending=s.q.loading=false; s.q.revision++;
        // Voice open over this question would answer nothing and then say "Open the alert again." about a row
        // removed below, so it ends as a discard does, dropping the capture and the host's work, and lands home.
        if (s.voice_open && question_view(s.voice_return)) dispatch((action_t){.kind=A_VOICE_ABORT});
        if (question_view(s.view)) view(HOME);
    }
    // A row keeps no question id, yet removing by agent is exact: the dial holds at most one question row per agent,
    // and the daemon closes only the agent's current question, in order on the wire, so no late close for an older
    // question arrives after a newer one.
    notice_remove_question(id);
    notice_sync_view();
    change(); display_unlock();
}

void ui_service_model_picker(void)
{
    char id[ID_MAX], selected[192];
    display_lock();
    bool request = s.model_request;
    s.model_request = false;
    COPY(id, s.model_agent);
    COPY(selected, s.model_selected);
    display_unlock();
    if (!request)
        return;
    static EXT_RAM_BSS_ATTR model_item_t results[48];
    int n = cable_client_models_list(id, "model", selected, results, 48);
    display_lock();
    if ((s.view == MODELS || (needs_here() && s.needs_from == MODELS)) && !strcmp(id, s.model_agent)) {
        s.model_count = n < 0 ? 0 : n;
        memcpy(s.models, results, (size_t)s.model_count * sizeof(model_item_t));
        change();
    }
    display_unlock();
}
void ui_swarms_replace(const cable_swarm_t *rows, int count, const char *selected)
{
    display_lock();
    // A tab with no agent (only shells or viewers, or nothing) is not listed: nothing on the dial can drive it.
    static cable_swarm_t shown[SWARMS_MAX];   // static: too large for the reader task's stack; single writer
    int bounded=0;
    for (int i=0;rows && i<count && i<SWARMS_MAX;i++)
        if (rows[i].agents>0) shown[bounded++]=rows[i];
    char focused[ID_MAX] = "";
    int focused_index = ht_tab_carousel_index(&tab_carousel);
    if (s.view == TABS && focused_index >= 0) COPY(focused, tab_id_at(focused_index));
    int total_before = s.tab_count;
    bool selected_changed=strcmp(s.selected_tab,selected ? selected : "");
    bool browsing=workspace.phase!=HT_WORKSPACE_IDLE || tab_carousel.touching || tab_carousel.animating;
    bool changed=bounded!=s.tab_count;
    for (int i=0;!changed && i<bounded;i++) {
        changed=strcmp(shown[i].id,s.tabs[i].id) || strcmp(shown[i].name,s.tabs[i].name);
    }
    if (changed && (workspace.touching || s.view == TABS)) input_cancel();
    s.tab_count=bounded;
    if (bounded) memcpy(s.tabs,shown,(size_t)bounded*sizeof *shown);
    COPY(s.selected_tab,selected);
    changed = changed || total_before != s.tab_count;
    if (s.view == TABS && (changed || (selected_changed && !browsing))) {
        int index = browsing ? workspace_index(focused) : workspace_index(s.selected_tab);
        ht_tab_carousel_reset(&tab_carousel, s.tab_count, index >= 0 ? index : workspace_index(s.selected_tab));
    }
    if (workspace.phase!=HT_WORKSPACE_IDLE && workspace_index(workspace.pending)<0) {
        workspace_failed("That workspace is gone. Choose another.");
    } else if (ht_workspace_selected(&workspace,s.selected_tab)) {
        // Even identical/empty tabs need a fresh roster to acknowledge landing.
        // A narrow refresh forces that snapshot without replaying other state.
        if (!queue((action_t){.kind=A_TAB_REFRESH,.revision=workspace.serial}))
            workspace_failed("Device busy. Choose the tab again.");
    }
    change();
    display_unlock();
}
void ui_machines_replace(const cable_machine_t *rows, int count, const char *selected,
                         const char *previous)
{
    (void)previous;
    display_lock();
    s.machine_count = !rows || count < 0 ? 0 : count > CABLE_MAX_MACHINES ? CABLE_MAX_MACHINES : count;
    if (s.machine_count > 0)
        memcpy(s.machines, rows, (size_t)s.machine_count * sizeof(*rows));
    COPY(s.selected_machine, selected);
    change();
    display_unlock();
}
void ui_machines_replace_one(const cable_machine_t *row, const char *selected)
{
    if (!row) return;
    display_lock();
    for (int i = 0; i < s.machine_count; i++)
        if (!strcmp(s.machines[i].id, row->id)) {
            s.machines[i] = *row;
            break;
        }
    COPY(s.selected_machine, selected);
    change();
    display_unlock();
}
void ui_machines_source(const char *source) { (void)source; }
void ui_machines_clear(void)
{
    display_lock();
    s.machine_count = 0;
    change();
    display_unlock();
}
void ui_set_selected_machine(const char *id)
{
    display_lock();
    COPY(s.selected_machine, id);
    change();
    display_unlock();
}
void ui_machine_selected_ack(const char *id)
{
    if (!id || !*id || strlen(id) >= sizeof s.selected_machine) return;
    display_lock();
    COPY(s.selected_machine, id);
    // The host owns actual selection. Its older acknowledgement must not
    // consume a more recent request that is still waiting for its own reply.
    if (!strcmp(s.pending_machine, id)) s.pending_machine[0] = 0;
    change();
    display_unlock();
}
void ui_machine_select_error(const char *id, const char *code, const char *message)
{
    (void)code;
    display_lock();
    if (!id || !s.pending_machine[0] || strcmp(s.pending_machine, id)) {
        display_unlock();
        return;
    }
    s.pending_machine[0] = 0;
    display_unlock();
    ui_show_error("Machine", message);
}
void ui_tick_machine_select(void)
{
    display_lock();
    if (s.pending_machine[0] && (int32_t)(ms() - s.machine_deadline) >= 0) {
        s.pending_machine[0] = 0;
        COPY(s.title, "No response");
        COPY(s.message, "The machine did not answer. Please try again.");
        view(MESSAGE);
    }
    display_unlock();
}
void ui_set_reload_waiter(TaskHandle_t task) { atomic_store(&reload_waiter, task); }
void ui_request_agent_reload(void)
{
    atomic_store(&reload_requested, true);
    TaskHandle_t waiter = atomic_load(&reload_waiter);
    if (waiter)
        xTaskNotifyGive(waiter);
}
bool ui_take_agent_reload_req(void) { return atomic_exchange(&reload_requested, false); }
bool ui_peek_agent_reload_req(void) { return atomic_load(&reload_requested); }
void ui_show_error(const char *title, const char *detail)
{
    display_lock();
    COPY(s.title, title);
    COPY(s.message, detail);
    view(MESSAGE);
    display_unlock();
}
void ui_carry_state(const cJSON *p)
{
    const cJSON *request=cJSON_GetObjectItemCaseSensitive(p,"requestId"),
        *id=cJSON_GetObjectItemCaseSensitive(p,"carryId"),
        *source=cJSON_GetObjectItemCaseSensitive(p,"sourceName"),
        *excerpt=cJSON_GetObjectItemCaseSensitive(p,"excerpt"),
        *rows=cJSON_GetObjectItemCaseSensitive(p,"rows"),
        *ttl=cJSON_GetObjectItemCaseSensitive(p,"ttlMs"),
        *error=cJSON_GetObjectItemCaseSensitive(p,"error");
    if (!cJSON_IsString(request) || strncmp(request->valuestring,"carry-",6) || !cJSON_IsString(id)) return;
    char *end=NULL; unsigned long serial=strtoul(request->valuestring+6,&end,10);
    if (!serial || !end || *end || serial>UINT32_MAX) return;
    bool ok=cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p,"ok"));
    if (ok && (!cJSON_IsString(source) || !cJSON_IsString(excerpt) ||
        !cJSON_IsNumber(rows) || rows->valuedouble!=rows->valueint ||
        !cJSON_IsNumber(ttl) || ttl->valuedouble!=ttl->valueint || ttl->valueint<1)) return;
    display_lock();
    if (ht_carry_reply(&carry,id->valuestring,(uint32_t)serial,ok,
            cJSON_IsString(source)?source->valuestring:NULL,
            cJSON_IsString(excerpt)?excerpt->valuestring:NULL,
            cJSON_IsNumber(rows)?rows->valueint:0,cJSON_IsNumber(ttl)?(uint32_t)ttl->valueint:0,
            cJSON_IsString(error)?error->valuestring:NULL,ms())) {
        if (carry.active && s.view==SELECTION) {
            ht_selection_close(&selection);
            dispatch((action_t){.kind=A_FIND});
        } else if (s.view==SELECTION) COPY(selection.error,carry.error);
        ht_gesture_guard(&gesture,ms()); change();
    }
    display_unlock();
}
static bool selection_search_fields(const cJSON *p, const char **query, int *match, int *matches)
{
    const cJSON *q = cJSON_GetObjectItemCaseSensitive(p,"query"),
        *m = cJSON_GetObjectItemCaseSensitive(p,"match"), *n = cJSON_GetObjectItemCaseSensitive(p,"matches");
    *query = NULL; *match = *matches = 0;
    if (!q) return !m && !n;
    if (!cJSON_IsString(q) || !q->valuestring[0] || strlen(q->valuestring) > 120 ||
        !cJSON_IsNumber(m) || !cJSON_IsNumber(n) || m->valuedouble != m->valueint ||
        n->valuedouble != n->valueint || m->valueint < 0 || n->valueint < 0 || m->valueint > n->valueint) return false;
    *query = q->valuestring; *match = m->valueint; *matches = n->valueint; return true;
}
void ui_voice_search(const cJSON *p)
{
    const cJSON *id = cJSON_GetObjectItemCaseSensitive(p,"selectionId"),
        *agent = cJSON_GetObjectItemCaseSensitive(p,"agentId"),
        *revision = cJSON_GetObjectItemCaseSensitive(p,"revision"),
        *excerpt = cJSON_GetObjectItemCaseSensitive(p,"excerpt"),
        *rows = cJSON_GetObjectItemCaseSensitive(p,"rows");
    const char *query; int match, matches;
    if (!cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p,"ok")) || !cJSON_IsString(id) || !cJSON_IsString(agent) ||
        !cJSON_IsNumber(revision) || revision->valueint < 1 || revision->valuedouble != revision->valueint ||
        !cJSON_IsNumber(rows) || rows->valuedouble != rows->valueint || !cJSON_IsString(excerpt) ||
        !selection_search_fields(p,&query,&match,&matches) || !query) return;
    display_lock();
    if (s.voice_open && s.voice_waiting && s.voice_search && s.voice_return == SELECTION &&
        ht_selection_found(&selection,id->valuestring,agent->valuestring,(uint32_t)revision->valueint,
            excerpt->valuestring,rows->valueint,query,match,matches)) {
        voice_close(); view(SELECTION); ht_gesture_guard(&gesture,ms());
    }
    display_unlock();
}
void ui_selection_state(const cJSON *p)
{
    const cJSON *request = cJSON_GetObjectItemCaseSensitive(p, "requestId");
    if (!cJSON_IsString(request) || strncmp(request->valuestring, "pick-", 5)) return;
    char *end = NULL;
    unsigned long serial = strtoul(request->valuestring + 5, &end, 10);
    if (!serial || !end || *end || serial > UINT32_MAX) return;
    const cJSON *id = cJSON_GetObjectItemCaseSensitive(p, "selectionId"),
        *revision = cJSON_GetObjectItemCaseSensitive(p, "revision"),
        *excerpt = cJSON_GetObjectItemCaseSensitive(p, "excerpt"),
        *rows = cJSON_GetObjectItemCaseSensitive(p, "rows"),
        *error = cJSON_GetObjectItemCaseSensitive(p, "error");
    bool ok = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "ok"));
    if (ok && (!cJSON_IsNumber(revision) || revision->valueint < 1 ||
        revision->valuedouble != revision->valueint || !cJSON_IsNumber(rows) ||
        rows->valuedouble != rows->valueint || !cJSON_IsString(id) || !cJSON_IsString(excerpt))) return;
    const char *query; int match, matches;
    if (ok && !selection_search_fields(p,&query,&match,&matches)) return;
    if (!ok) { query = NULL; match = matches = 0; }
    display_lock();
    if (ht_selection_reply_search(&selection, (uint32_t)serial, cJSON_IsString(id) ? id->valuestring : NULL, ok,
        cJSON_IsNumber(revision) ? (uint32_t)revision->valueint : 0,
        cJSON_IsString(excerpt) ? excerpt->valuestring : "", cJSON_IsNumber(rows) ? rows->valueint : 0,
        cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "extending")),
        cJSON_IsString(error) ? error->valuestring : NULL, query, match, matches, ms())) change();
    display_unlock();
}

static bool form_page(const cJSON *p, ht_form_page_t *page)
{
#define FORM_TEXT(field) do { const cJSON *v = cJSON_GetObjectItemCaseSensitive(p, #field); \
    if (cJSON_IsString(v)) COPY(page->field, v->valuestring); } while (0)
    FORM_TEXT(title); FORM_TEXT(label); FORM_TEXT(detail); FORM_TEXT(previous); FORM_TEXT(next);
    FORM_TEXT(error); FORM_TEXT(status); FORM_TEXT(action); FORM_TEXT(query);
#undef FORM_TEXT
    page->active = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "active"));
    page->busy = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "busy"));
    page->enabled = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "enabled"));
    const cJSON *revision = cJSON_GetObjectItemCaseSensitive(p, "revision"),
                *position = cJSON_GetObjectItemCaseSensitive(p, "position"),
                *total = cJSON_GetObjectItemCaseSensitive(p, "total");
    if (page->active && (!cJSON_IsNumber(revision) || revision->valuedouble < 0 || revision->valuedouble > INT32_MAX ||
        !cJSON_IsNumber(position) || position->valuedouble < 0 || position->valuedouble > INT32_MAX ||
        !cJSON_IsNumber(total) || total->valuedouble < 0 || total->valuedouble > INT32_MAX)) return false;
    page->revision = cJSON_IsNumber(revision) ? (uint32_t)revision->valueint : 0;
    page->position = cJSON_IsNumber(position) ? position->valueint : 0;
    page->total = cJSON_IsNumber(total) ? total->valueint : 0;
    page->can_query = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "canQuery"));
    return true;
}
static bool draft_page(const cJSON *p, ht_draft_page_t *page)
{
    const cJSON *id = cJSON_GetObjectItemCaseSensitive(p, "id"),
        *revision = cJSON_GetObjectItemCaseSensitive(p, "revision"),
        *position = cJSON_GetObjectItemCaseSensitive(p, "position"),
        *total = cJSON_GetObjectItemCaseSensitive(p, "total"),
        *text_ = cJSON_GetObjectItemCaseSensitive(p, "text"),
        *agent = cJSON_GetObjectItemCaseSensitive(p, "agentId");
    if (!cJSON_IsString(id) || !id->valuestring[0] || strlen(id->valuestring) >= sizeof page->id ||
        !cJSON_IsNumber(revision) || revision->valuedouble < 1 || revision->valuedouble > INT32_MAX ||
        revision->valuedouble != revision->valueint) return false;
    COPY(page->id, id->valuestring); page->revision = (uint32_t)revision->valueint;
    page->active = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "active"));
    const cJSON *error = cJSON_GetObjectItemCaseSensitive(p, "error");
    if (cJSON_IsString(error)) COPY(page->error, error->valuestring);
    if (!page->active) return true;
    if (!cJSON_IsNumber(position) || !cJSON_IsNumber(total) ||
        position->valuedouble != position->valueint || total->valuedouble != total->valueint ||
        position->valueint < 1 || position->valueint > total->valueint || total->valueint > 128 ||
        !cJSON_IsString(text_) || !text_->valuestring[0] || strlen(text_->valuestring) > 480 ||
        !cJSON_IsString(agent) || !agent->valuestring[0] || strlen(agent->valuestring) >= sizeof page->agent) return false;
    COPY(page->text, text_->valuestring); COPY(page->agent, agent->valuestring);
    const cJSON *name = cJSON_GetObjectItemCaseSensitive(p, "name"),
        *context = cJSON_GetObjectItemCaseSensitive(p, "context");
    COPY(page->name, cJSON_IsString(name) ? name->valuestring : "Harness");
    if (cJSON_IsString(context)) COPY(page->context, context->valuestring);
    page->position = position->valueint; page->total = total->valueint;
    page->can_undo = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "canUndo"));
    page->locked = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "locked"));
    page->can_send = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "canSend")) &&
        ui_can_display(page->text, UI_FONT, 348, 512);
    return true;
}
void ui_voice_draft(const cJSON *p)
{
    ht_draft_page_t page = {0};
    if (!draft_page(p, &page) || !page.active || !cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "ok"))) return;
    display_lock();
    if (!s.voice_open || !s.voice_waiting || !s.voice_review ||
        (s.voice_return == DRAFT && (!draft.page.active || strcmp(page.id, draft.page.id) ||
            draft.page.revision != s.voice_draft_revision || page.revision <= s.voice_draft_revision))) {
        display_unlock(); return;
    }
    voice_close(); ht_draft_open(&draft, &page, draft_emit, NULL);
    view(DRAFT); ht_gesture_guard(&gesture, ms());
    display_unlock();
}
void ui_draft_state(const cJSON *p)
{
    const cJSON *request = cJSON_GetObjectItemCaseSensitive(p, "requestId");
    if (!cJSON_IsString(request) || strncmp(request->valuestring, "draft-", 6)) return;
    char *end = NULL; unsigned long serial = strtoul(request->valuestring+6, &end, 10);
    if (!serial || !end || *end || serial > UINT32_MAX) return;
    ht_draft_page_t page = {0};
    if (!draft_page(p, &page)) return;
    bool ok = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "ok"));
    display_lock();
    ht_draft_op_t op = draft.op; int direction = draft.delta;
    char agent[sizeof draft.page.agent]; COPY(agent, draft.page.agent);   // an ended draft's page names nobody
    if (ht_draft_reply(&draft, page.id, (uint32_t)serial, ok, &page)) {
        if (!draft.page.active) {
            const cJSON *carried = cJSON_GetObjectItemCaseSensitive(p, "carryId");
            bool sent = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "sent"));
            if (sent && cJSON_IsString(carried) && !strcmp(carried->valuestring, carry.id)) ht_carry_close(&carry);
            if (!ok) { COPY(s.title, "Draft"); copy(s.message, sizeof page.error, page.error); view(MESSAGE); }
            else if (!(sent ? needs_reached(agent) : needs_resume())) view(HOME);
        } else if (s.view == DRAFT || s.view == DRAFT_OPTIONS) {
            if (ok && op == HT_DRAFT_MOVE) {
                s.offset = direction < 0 ? question_rows(page.text)-5 : 0;
                if (s.offset < 0) s.offset = 0;
            } else if (ok && op == HT_DRAFT_UNDO) s.offset = 0;
            input_cancel(); change();
        }
        ht_gesture_guard(&gesture, ms());
    }
    display_unlock();
}
void ui_form_state(const cJSON *p)
{
    const cJSON *request = cJSON_GetObjectItemCaseSensitive(p, "requestId"),
                *id = cJSON_GetObjectItemCaseSensitive(p, "formId");
    if (!cJSON_IsString(request) || strncmp(request->valuestring, "form-", 5) || !cJSON_IsString(id)) return;
    char *end = NULL;
    unsigned long serial = strtoul(request->valuestring + 5, &end, 10);
    if (!serial || !end || *end || serial > UINT32_MAX) return;
    ht_form_page_t page = {0};
    if (!form_page(p, &page)) return;
    display_lock();
    bool ok=cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "ok"));
    if (form.pending && form.request==(uint32_t)serial && !strcmp(form.id,id->valuestring) &&
        (form.pending_op!=HT_FORM_STATE || !ok))
        ESP_LOGI("habitat","picker reply req=%lu ok=%d active=%d query=%d busy=%d",
            serial,ok,page.active,page.can_query,page.busy);
    if (ht_form_reply(&form, id->valuestring, (uint32_t)serial,
            ok, &page, ms())) {
        if (!form.id[0]) { ht_gesture_guard(&gesture, ms()); view(HOME); }
        else if (s.view == FORM) change();
    }
    display_unlock();
}
void ui_voice_question(const cJSON *p)
{
    const cJSON *agent=cJSON_GetObjectItemCaseSensitive(p,"agentId"),
        *token=cJSON_GetObjectItemCaseSensitive(p,"token"),
        *index=cJSON_GetObjectItemCaseSensitive(p,"questionIndex"),
        *draft=cJSON_GetObjectItemCaseSensitive(p,"draftId"),
        *text=cJSON_GetObjectItemCaseSensitive(p,"text");
    display_lock();
    if (!s.voice_open || !s.voice_waiting || !question_view(s.voice_return)) { display_unlock(); return; }
    if (!s.q.valid || s.q.revision!=s.voice_question_revision ||
        !cJSON_IsString(agent) || strcmp(agent->valuestring,s.q.agent) ||
        !cJSON_IsString(token) || strcmp(token->valuestring,s.q.token) ||
        !cJSON_IsNumber(index) || index->valuedouble!=s.voice_question_index || s.q.index!=s.voice_question_index) {
        voice_close(); COPY(s.title,"Question changed"); COPY(s.message,"Open the alert again."); view(MESSAGE);
        ht_gesture_guard(&gesture,ms());
        display_unlock(); return;
    }
    question_item_t *q=&s.q.item[s.q.index];
    voice_close();
    if (!q->can_text || !cJSON_IsString(draft) || !draft->valuestring[0] || strlen(draft->valuestring)>=sizeof q->draft ||
        !cJSON_IsString(text) || !text->valuestring[0] || strlen(text->valuestring)>1200 ||
        !ui_can_display(text->valuestring,UI_FONT,348,1200)) {
        q->draft[0]=q->answer[0]=0; q->selected=0;
        COPY(s.q.speech_error,"Cannot show that answer. Say it again or use the terminal."); view(QUESTION);
    } else {
        COPY(q->draft,draft->valuestring); COPY(q->answer,text->valuestring); q->selected=0;
        s.q.speech_error[0]=0; view(ANSWER_REVIEW);
    }
    ht_gesture_guard(&gesture,ms());
    display_unlock();
}
void ui_voice_form(const cJSON *p)
{
    const cJSON *id = cJSON_GetObjectItemCaseSensitive(p, "formId");
    if (!cJSON_IsString(id)) return;
    ht_form_page_t page = {0};
    if (!form_page(p, &page)) return;
    display_lock();
    if (!s.voice_open || !s.voice_waiting || s.voice_return != FORM || strcmp(form.id, id->valuestring)) {
        display_unlock(); return;
    }
    voice_close();
    if (cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "ok")) && !page.active) {
        ht_form_reset(&form); view(HOME);
    } else {
        if (page.active) form.page = page;
        else COPY(form.page.error, page.error[0] ? page.error : "Say the name again.");
        form.poll = ms() + (form.page.error[0] ? 6000 : 1000);
        view(FORM);
    }
    ht_gesture_guard(&gesture, ms());
    display_unlock();
}
void ui_visit_state(const cJSON *p)
{
    const cJSON *request = cJSON_GetObjectItemCaseSensitive(p, "requestId"),
        *id = cJSON_GetObjectItemCaseSensitive(p, "visitId"),
        *label = cJSON_GetObjectItemCaseSensitive(p, "label"),
        *agent = cJSON_GetObjectItemCaseSensitive(p, "agentId"),
        *error = cJSON_GetObjectItemCaseSensitive(p, "error"),
        *note = cJSON_GetObjectItemCaseSensitive(p, "note");
    if (!cJSON_IsString(request) || strncmp(request->valuestring, "visit-", 6) || !cJSON_IsString(id)) return;
    char *end = NULL;
    unsigned long serial = strtoul(request->valuestring + 6, &end, 10);
    if (!serial || !end || *end || serial > UINT32_MAX) return;
    bool ok = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "ok"));
    if (ok && (!cJSON_IsString(agent) || !agent->valuestring[0] || strlen(agent->valuestring) >= ID_MAX)) return;
    display_lock();
    bool inspect=visit.op==HT_VISIT_OPEN;
    bool latest=visit.op==HT_VISIT_LATEST;
    if (ht_visit_reply(&visit, id->valuestring, (uint32_t)serial,
            cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(p, "active")),
            cJSON_IsString(label) ? label->valuestring : "")) {
        s.pending_focus[0] = 0;
        if (ok) {
            int i = find(agent->valuestring);
            if (i >= 0) {
                input_cancel(); s.active = i;
                if (inspect && visit.available && is_question(agent->valuestring)) open_asked(agent->valuestring);
                else view(HOME);
            } else {
                COPY(s.pending_focus, agent->valuestring);
                COPY(s.title, "On your desktop");
                COPY(s.message, "Waiting for that pane...");
                view(MESSAGE);
            }
            if (cJSON_IsString(note) && note->valuestring[0]) {
                COPY(s.title, "Returned"); COPY(s.message, note->valuestring); view(MESSAGE);
            }
        } else {
            if (latest) COPY(s.title,"Latest output");
            else COPY(s.title,"Visit");
            COPY(s.message, cJSON_IsString(error) ? error->valuestring : "Open the alert again.");
            view(MESSAGE);
        }
        change();
    }
    display_unlock();
}

void ui_cable_toast(const char *message)
{
    display_lock();
    // General desktop notices must not dismiss a live recording or routing request.
    if (s.voice_open) {
        display_unlock();
        return;
    }
    display_unlock();
    ui_show_error("Harness", message);
}
void ui_voice_error(const char *message)
{
    display_lock();
    if (!s.voice_open || !s.voice_waiting) {
        display_unlock();
        return;
    }
    bool unheard = message && !strcmp(message, "Didn't catch that");
    voice_close();
    if (s.voice_search && selection.active) {
        COPY(selection.error, message); view(SELECTION);
    } else if (s.voice_return == DRAFT && draft.page.active) {
        COPY(draft.page.error, message); draft.failed = true; view(DRAFT);
    } else if (question_view(s.voice_return) && s.q.valid && s.q.revision==s.voice_question_revision) {
        COPY(s.q.speech_error,message); view(s.voice_return);
    } else if (s.voice_return == FORM && form.id[0]) {
        COPY(form.page.error, message); form.poll = ms() + 6000; view(FORM);
    } else if (unheard && s.needs_under && s.voice_return == NEEDS) {
        COPY(needs.again, s.voice_need);
        needs_resume();
    } else if (unheard) {
        // An empty transcript sent nothing. Keep the familiar voice surface
        // available for one-tap retry, then restore its previous result/status.
        view(HOME);
        s.hint[0] = 0;
        s.voice_retry_until = ms() + 3000;
        if (!s.voice_retry_until) s.voice_retry_until = 1;
        change();
    } else {
        COPY(s.title, "Voice"); COPY(s.message, message); view(MESSAGE);
    }
    ht_gesture_guard(&gesture, ms());
    display_unlock();
}
void ui_show_ota_restarting(void)
{
    display_lock();
    view(OTA);
    ota.step = OTA_RESTARTING;
    display_unlock();
}
void ui_ota_boot_show(const char *version)
{
    audio_client_abort();
    display_lock();
    // As A_VOICE_ABORT does: a clip that already sent voice.end is still being transcribed and routed on the host.
    audio_client_cancel(s.voice_upload);
    voice_close();
    view(OTA);
    const esp_app_desc_t *me = esp_app_get_description();
    COPY(ota.from, me ? me->version : "");
    COPY(ota.to, version);
    ota.step = OTA_WRITING;
    ota.pct = -1;
    ota.until = 0;
    ota.updated[0] = 0;   // a note still up from the last boot is over
    display_unlock();
}
void ui_ota_boot_pct(int percent)
{
    // Every slice calls this, on the cable reader, the one writer of ota.pct: a percent that did not move takes no lock
    // and draws nothing.
    if (percent == ota.pct) return;
    display_lock();
    ota.pct = percent;
    if (s.view == OTA && ota.step == OTA_WRITING) change();
    display_unlock();
}
void ui_ota_stopped(void)
{
    display_lock();
    view(OTA);
    ota.step = OTA_STOPPED;
    ota.until = ms() + 4000;   // then home, where the update's end went at once before
    if (!ota.until) ota.until = 1;
    display_unlock();
}
void ui_ota_updated(const char *version)
{
    display_lock();
    COPY(ota.updated, version);
    change();
    display_unlock();
}
void ui_voice_routed(bool auto_sent, bool need_new, const char *route, const char *id,
                     const char *name, double confidence)
{
    (void)name;
    (void)confidence;
    display_lock();
    if (!s.voice_open || !s.voice_waiting || s.voice_review || s.voice_search || s.voice_return == DRAFT ||
        s.voice_return == FORM || question_view(s.voice_return)) {
        display_unlock();
        return;
    }
    if (auto_sent && s.voice_carry) ht_carry_close(&carry);
    voice_close();
    if (needs_reached(id)) {
        // It was a card's.
    } else {
        // The screen moves by itself, so a finger already on its way must not start a voice on the new one.
        ht_gesture_guard(&gesture, ms());
        if (!need_new && id && *id) {
            int i = find(id);
            if (i >= 0)
                s.active = i;
            else
                COPY(s.pending_focus, id);
            view(AGENT);
        } else
            view(HOME);
    }
    display_unlock();
    if (!auto_sent && route && *route && id && *id)
        cable_client_voice_confirm(route, id);
}
void ui_boot_pressed(bool woke)
{
    display_lock();
    s.last_touch = s.boot_began = ms();
    s.boot_view = HOME;
    if (s.view == OTA && ota.step != OTA_STOPPED) {
        // An update's pages stay under the button too, but the one that says it stopped.
    } else if (s.view == NEEDS || (s.view == MESSAGE && s.needs_under)) {
        // Also while the clip of a voice cancelled from the page is being ended. Held, the button turns the glass off and
        // sets nothing aside, and a press that woke it was for that alone: ui_boot_released does what a tap does.
        if (!woke) {
            s.boot_view = s.view;
            s.clarify_shut = false;
        }
    } else if (s.voice_open || audio_client_active()) {
        dispatch((action_t){.kind = A_VOICE_ABORT});
    } else if (s.view == AGENT && active() && active()->busy) {
        COPY(s.stop_agent, active()->id);
        view(STOP);
    } else
        view(HOME);
    display_unlock();
}
void ui_boot_released(void)
{
    display_lock();
    view_t pressed_on = s.boot_view;
    s.boot_view = HOME;
    s.last_touch = ms();
    if (pressed_on == MESSAGE && s.view == MESSAGE) message_over();
    else if (pressed_on == NEEDS && s.view == NEEDS && !ht_needs_dead(&needs, s.boot_began, ms())) {
        ht_needs_saw(&needs);   // C7: a person pressed it on the page
        dispatch((action_t){.kind = A_NEED_ASIDE});
    }
    display_unlock();
}

