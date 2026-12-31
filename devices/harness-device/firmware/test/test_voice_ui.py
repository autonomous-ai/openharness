"""Compile the actual Habitat voice handlers with deterministic hardware/queue stubs.

Exercises asynchronous start, discard, late replies, screen ownership and duration limits.
This tests production function bodies, not a second implementation of the state machine.
"""
from pathlib import Path
import os
import re
import subprocess
import tempfile

native = Path(__file__).resolve().parent / '../main/ui/habitat'
source = Path(os.environ.get('UI_SOURCE', native / 'ui_habitat.c')).read_text()


def function(name):
    match = re.search(r'^[^\n]*\b' + name + r'\([^;]*?\)\n\{.*?^\}', source, re.M | re.S)
    assert match, name
    return match.group(0) + '\n'


harness = re.search(r'^#define PANE_MEMORY_MAX \d+$', source, re.M).group(0) + '\n'
harness += r'''
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <assert.h>
#include "../../cable_features.h"
static uint32_t host_features=31;
static bool cable_client_supports(uint32_t features) { return (host_features & features)==features; }
#include "selection.h"
#include "carry.h"
#include "visit.h"
#include "form.h"
#include "draft.h"
#include "workspace.h"
#include "needs.h"
#include "needs_glow.h"
#define EXT_RAM_BSS_ATTR
enum { HOME, AGENTS, AGENT, COMPANION, VOICE, MESSAGE, SELECTION, FORM, QUESTION, CHOICE, ANSWER_REVIEW, DRAFT, DRAFT_OPTIONS, OTA, NEEDS, TABS, APPS, SETTINGS, STOP };
enum { A_VOICE, A_VOICE_STOP, A_VOICE_ABORT, A_HOME, A_NEED_ASIDE, A_NEED_SEND, A_NEED_TEXT };
enum { VOICE_CMD_NONE, VOICE_CMD_GOAL };
typedef int view_t;
typedef struct { int kind, value, dy; uint32_t revision; char id[64], text[192]; } action_t;
typedef struct { char name[64], id[64], engine[12]; bool busy; } agent_t;
static ht_selection_t selection;
static ht_carry_t carry;
static ht_visit_t visit;
static ht_form_t form;
static ht_draft_t draft;
static ht_workspace_t workspace;
static ht_tab_carousel_t tab_carousel, needs_carousel;
static ht_needs_t needs;
static ht_need_texts_t need_texts;
#define PANE_PITCH 60
static struct {
    bool quick_open, coasting, ready, connected, loading, nap, voice_open, voice_start_pending, voice_waiting, voice_carry, voice_review, voice_review_preview, voice_draft_append, voice_search, touch_down, touch_cancelled;
    int pet_pose, view, voice_return, offset, pressed, active, pane_pos, hit_count;
    uint32_t error_until;
    uint32_t pet_until, nap_until, voice_retry_until, voice_started, voice_wait_until, voice_generation, voice_question_revision, voice_draft_revision;
    int voice_question_index;
    char hint[40];
    bool needs_under; int needs_from, needs_offset, notice_count, tab_count; uint32_t last_touch;
    ht_needs_pulse_t needs_pulse; ht_needs_known_t needs_known;
    char voice_need[16], selected_tab[64], stop_agent[64];
    char clarify_request[24], clarify_agent[48]; uint32_t clarify_ms; bool clarify_shut;
    int boot_view; uint32_t boot_began;
    char title[80], message[256], voice_target[64], voice_engine[12], pending_focus[64], pending_machine[64], voice_upload[24];
    struct { bool valid, supported, loading, pending, uncertain; uint32_t revision, deadline; int index; char error[120],speech_error[96],agent[64],token[48],request[64]; struct { bool can_text; } item[4]; } q;
    agent_t agents[1];
    struct { bool live_summary; } memory[PANE_MEMORY_MAX];
} s;
static uint32_t now;
static bool audio_active, recording, abort_requested, queue_full, start_ignored;
static int starts, stops, aborts, cancels, confirms, scroll, gesture, reviews, sends, refused;
static unsigned slots = 8;
static char cancelled[24];
static action_t queued;
static agent_t *active(void) { return &s.agents[0]; }
#define COPY(dst, src) snprintf(dst, sizeof(dst), "%s", (src) ? (src) : "")
#define ESP_LOGI(...) ((void)0)
uint32_t ms(void) { return now; }
uint32_t esp_random(void) { return 122; }
void change(void) {}
void surface_tick(uint32_t value) { (void)value; }
void display_lock(void) {}
void display_unlock(void) {}
void display_bump_activity(void) {}
void ht_scroll_cancel(int *value) { (void)value; }
void ht_gesture_guard(int *value, uint32_t time) { *value = (int)time; }   // when the last guard began
void ht_gesture_cancel(int *value) { (void)value; }
bool audio_client_active(void) { return audio_active; }
bool audio_client_recording(void) { return recording; }
void audio_client_stop(void) { stops++; }
void audio_client_request_review(void) { reviews++; }
void audio_client_abort(void) { aborts++; abort_requested = true; }
void audio_client_copy_upload_id(char *dst, size_t cap) { snprintf(dst, cap, "capture-%d", starts); }
static char started_for[64], started_card[16];   // the agent of the last start, and the card it answers
// start_ignored: the audio client does not take the start (the last clip's sender is still finishing).
bool audio_client_start_cable(const char *id, int cmd) {
    (void)cmd; if (start_ignored) return false;
    snprintf(started_for, sizeof started_for, "%s", id ? id : ""); started_card[0] = 0; starts++; audio_active = recording = true; abort_requested = false;
    return true;
}
bool audio_client_start_search(const char *id, const char *selected, unsigned revision) {
    assert(!strcmp(selected,"search-test") && revision==3); return audio_client_start_cable(id,VOICE_CMD_NONE);
}
bool audio_client_start_form(const char *id, unsigned revision) {
    assert(!strcmp(id, "form-test") && revision==3); return audio_client_start_cable(NULL, VOICE_CMD_NONE);
}
bool audio_client_start_question(const char *id,const char *token,unsigned index) {
    assert(!strcmp(token,"question-token") && index==0); return audio_client_start_cable(id,VOICE_CMD_NONE);
}
bool audio_client_start_draft(const char *id, unsigned revision, bool append) {
    assert(!strcmp(id,"draft-test") && revision==3); (void)append; return audio_client_start_cable(NULL,VOICE_CMD_NONE);
}
// Each cancel that names an upload reaches the host; the audio client drops "" (test_audio_threads.py).
void audio_client_cancel(const char *id) { if (id[0]) { cancels++; COPY(cancelled, id); } }
bool audio_client_start_selection(const char *id, const char *selected, unsigned revision) {
    assert(selected && selected[0] && revision); return audio_client_start_cable(id, VOICE_CMD_NONE);
}
bool audio_client_start_carry(const char *id, const char *carried) {
    assert(!strcmp(carried,"carry-test")); return audio_client_start_cable(id, VOICE_CMD_NONE);
}
bool audio_client_start_reply(const char *id, const char *card) {
    assert(id && id[0] && card && card[0]);
    if (!audio_client_start_cable(id, VOICE_CMD_NONE)) return false;
    COPY(started_card, card); return true;
}
void cable_client_voice_confirm(const char *route, const char *id) { (void)route; (void)id; confirms++; }
int find(const char *id) { return id && !strcmp(id, "agent") ? 0 : -1; }
bool is_question(const char *id) { (void)id; return false; }
void open_question(void) { assert(false); }
bool queue(action_t action) { if (queue_full) { refused++; return false; } queued = action; return true; }
// The queue itself, which a needs page sends to: queue() has a message screen of its own.
#define pdPASS 1
static int actions_made, *actions = &actions_made;
static unsigned uxQueueSpacesAvailable(int *q) { assert(q == actions); return queue_full ? 0 : slots; }
static int xQueueSend(int *q, const action_t *a, int wait) {
    assert(!wait && uxQueueSpacesAvailable(q)); queued = *a; sends++; return pdPASS;
}
static int wakes;
void display_wake(void) { wakes++; }
// The glass's rest and lock are test_touch_ui.py's: here it never rests.
#include "glass.h"
static ht_glass_t glass;
static uint32_t glass_unlocked;
void ht_glass_link(ht_glass_t *g, bool up, uint32_t now) { (void)now; g->linked = up; }
static bool clock_up(void) { return false; }
static void glass_news(void) {}
static bool glass_alert(void) { display_wake();  return true; }
static void glass_tick(void) {}
int workspace_index(const char *id) { (void)id; return 0; }
void tabs_open(void) { assert(false); }
void apps_open(void) { assert(false); }
bool hold_picks_app(void) { return false; }
bool apps_switch(void) { return false; }
void notice_remove_question(const char *id) { assert(id && id[0]); }
typedef struct { char version[32]; } esp_app_desc_t;
static const esp_app_desc_t *esp_app_get_description(void) { static const esp_app_desc_t me={"0.1.8"}; return &me; }
'''
# The update screen's own state, as production keeps it beside `s`.
harness += re.search(r'^static struct \{\n(?:    .*\n)*\} ota;\n', source, re.M).group(0)
harness += function('question_view') + function('copy') + function('input_cancel') + function('needs_here') + function('needs_texts_ask') + function('needs_texts_sync') + function('view') + function('voice_close') + function('workspace_failed')
for name in ['recap_preview', 'needs_closed', 'needs_glow_note', 'needs_enter', 'needs_not_sent', 'needs_room', 'needs_emit', 'needs_back',
             'needs_return', 'needs_resume', 'needs_face', 'needs_reached', 'needs_clarify', 'message_over', 'ui_needs_replace', 'ui_needs_forget']:
    harness += function(name)
dispatch = source.split('case A_VOICE:\n', 1)[1].split('case A_PET:', 1)[0]
home = source.split('    case A_HOME:\n', 1)[1].split('    case A_AGENTS: {', 1)[0]
page = source.split('    case A_NEED_ASIDE:\n', 1)[1].split('    case A_LATEST:', 1)[0]
harness += ('static void dispatch(action_t a) { switch (a.kind) { case A_VOICE:\n' + dispatch + 'case A_HOME:\n' + home +
            'case A_NEED_ASIDE:\n' + page + '} }\n')
worker = source.split('static void worker(', 1)[1].split('case A_VOICE:\n', 1)[1].split('case A_STOP_YES:', 1)[0]
harness += 'static void work(action_t a) { switch (a.kind) { case A_VOICE:\n' + worker + '} }\n'
for name in ['habitat_tick', 'ui_set_connected', 'ui_show_error', 'ui_cable_toast',
             'ui_voice_error', 'ui_voice_routed', 'ui_question_close', 'ui_ota_boot_show', 'ui_boot_pressed', 'ui_boot_released']:
    harness += function(name)
harness += r'''
static void reset(void) {
    memset(&workspace,0,sizeof workspace);
    memset(&tab_carousel,0,sizeof tab_carousel);
    host_features=31; memset(&draft,0,sizeof draft); reviews=0; memset(&s, 0, sizeof(s)); memset(&visit, 0, sizeof(visit)); memset(&carry,0,sizeof(carry)); now = 1000;
    s.ready = s.connected = true; s.view = HOME;
    strcpy(s.agents[0].name, "Agent");
    audio_active = recording = abort_requested = queue_full = start_ignored = false;
    starts = stops = aborts = cancels = confirms = 0; cancelled[0] = 0;
    sends = refused = wakes = 0; slots = 8; started_for[0] = started_card[0] = 0; ht_needs_forget(&needs);
}
static void boot_tap(void) { ui_boot_pressed(false); ui_boot_released(); }
static void speak(void) { dispatch((action_t){.kind = A_VOICE, .id = "agent"}); }
static void done(void) { dispatch((action_t){.kind = A_VOICE_STOP}); }
static void discard(void) { dispatch((action_t){.kind = A_VOICE_ABORT}); }
static void finish_audio(void) { audio_active = recording = false; }
static void begin(void) { speak(); work(queued); assert(recording && s.view == VOICE); }
/*
 * VOICE FROM A NEEDS PAGE (Diego, 2026-11-30). A row is a letter, its id and name: a capital's agent is on the roster, a
 * small one's is off it; p proceeds. The page is the first row's, opened from SETTINGS two rows down.
 */
static void needs_list(const char *letters) {
    ht_need_t rows[HT_NEEDS_MAX] = {0};
    int count = 0;
    for (; letters[count]; count++) {
        ht_need_t *row = &rows[count];
        row->kind = HT_NEED_CARD; row->act = HT_NEED_VOICE | HT_NEED_CLARIFY;
        row->id[0] = letters[count];
        COPY(row->agent, letters[count] < 'a' ? "agent" : "gone");
        snprintf(row->name, sizeof row->name, "Row %c", letters[count]);
        COPY(row->engine, "codex"); COPY(row->text, "Keep it?"); COPY(row->where, "Ghostty");
        if (letters[count] == 'p') { row->act = 0; row->where[0] = 0; }
    }
    ui_needs_replace(rows, count, count);
}
static const ht_need_t *needs_row(const char *id) {
    for (int i = 0; i < needs.count; i++) if (!strcmp(needs.row[i].id, id)) return &needs.row[i];
    return NULL;
}
static bool page_is(const char *id) {
    const ht_need_t *row = ht_needs_page(&needs);
    needs_closed();   // as a tick does: it has to leave the page be
    return s.view == NEEDS && row && !strcmp(row->id, id) && row->state == HT_NEED_OPENED && !needs.sending[0] &&
        needs_carousel.count == needs.count && ht_tab_carousel_index(&needs_carousel) == needs.index;
}
// The page came back by itself: for 0.7 s it takes no touch, and none of a contact that began before it (P2).
static bool came_back(const char *id) {
    return page_is(id) && ht_needs_dead(&needs, now - 1, now) && ht_needs_dead(&needs, now + HT_NEEDS_DEAD_MS - 1, now + 5000) &&
        !ht_needs_dead(&needs, now + HT_NEEDS_DEAD_MS, now + 5000);
}
static bool back_where_it_came_from(void) { needs_closed(); return s.view == SETTINGS && s.offset == 2; }
static void needs_up(const char *letters) {
    reset(); strcpy(s.agents[0].engine, "claude");
    needs_list(letters);
    view(SETTINGS); s.offset = 2;
    needs_enter(needs.row[0].id, false, now);
    assert(page_is(needs.row[0].id) && !needs.by_itself);
}
static void press(const char *id) {
    action_t a = {.kind = A_NEED_SEND, .value = HT_NEED_VOICE}; COPY(a.text, id); dispatch(a);
}
static void talk(const char *id) { press(id); work(queued); assert(recording && s.view == VOICE); now += 5000; }
static void said(const char *id) { talk(id); done(); finish_audio(); assert(s.voice_waiting); now += 900; }
static void routed(bool roster) { ui_voice_routed(true, false, "", roster ? "agent" : "gone", "Agent", 1); }
// A voice's sentence is up, over the page: nothing of it was set aside.
static bool told(const char *sentence) {
    needs_closed();
    return s.view == MESSAGE && !strcmp(s.title, "Voice") && !strcmp(s.message, sentence) && !s.voice_open &&
        !needs.sending[0] && !needs.again[0] && !needs.line_id[0];
}
static void tap_away(void) { now += 3000; dispatch((action_t){.kind = A_HOME}); }
static void needs_voice_checks(void) {
    // The press: whom it is for and which card, both the row's, whatever the roster says of the agent.
    for (int on = 0; on < 2; on++) {
        const char *id = on ? "A" : "a", *agent = on ? "agent" : "gone";
        needs_up(on ? "Ab" : "aB"); s.nap = true; COPY(needs.line_id, id); COPY(needs.line, "Still sending."); press(id);
        assert(s.view == VOICE && s.voice_open && s.voice_start_pending && s.voice_return == NEEDS && !s.nap && sends == 1);
        assert(queued.kind == A_VOICE && queued.value == 8 && !strcmp(queued.id, agent) && !strcmp(queued.text, id));
        assert(!strcmp(s.voice_target, on ? "Row A" : "Row a") && !strcmp(s.voice_engine, "codex"));
        assert(!strcmp(needs.sending, id) && needs.sending_kind == HT_NEED_VOICE && !needs.line_id[0]);
        work(queued);
        assert(starts == 1 && recording && !strcmp(started_for, agent) && !strcmp(started_card, id));
        assert(!strcmp(s.voice_upload, "capture-1") && !refused && s.active == 0);
        needs_closed(); assert(needs_row(id)->state == HT_NEED_OPENED);
        // Nobody else's: no draft, no carry, no search, and it is heard as dictation.
        assert(!s.voice_review && !s.voice_carry && !s.voice_search);
    }
    needs_up("a"); needs.row[0].name[0] = 0; press("a"); assert(!strcmp(s.voice_target, "gone"));
    // What stands in the way of another voice and not of this one, whose agent is pinned.
    needs_up("A"); s.loading = visit.pending = true; strcpy(carry.error, "It expired."); talk("A");
    assert(!strcmp(started_card, "A") && !strcmp(carry.error, "It expired."));
    needs_up("A"); carry.active = true; strcpy(carry.id, "carry-test"); said("A"); needs_list(""); routed(true);
    assert(carry.active && !strcmp(started_card, "A"));   // the text in hand was not for this
    // A press that is not of the page as it is: nothing at all.
    for (int k = 0; k < 7; k++) {
        needs_up("Ab"); action_t a = {.kind = A_NEED_SEND, .value = HT_NEED_VOICE, .text = "A"};
        int v = NEEDS;
        if (k == 0) strcpy(a.text, "b");
        else if (k == 1) a.text[0] = 0;
        else if (k == 2) needs.row[0].act = HT_NEED_CLARIFY;
        else if (k == 3) assert(ht_needs_send(&needs, "A", HT_NEED_CLARIFY, "c-1", now));
        else if (k == 4) s.connected = false;
        else if (k == 5) { view(v = HOME); needs_closed(); }
        else a = (action_t){.kind = A_VOICE, .value = 8, .id = "other", .text = "A"};   // another agent's
        dispatch(a);
        assert(s.view == v && !sends && !s.voice_open && !starts && !needs.line_id[0] && strcmp(needs.sending, k == 3 ? "" : "A"));
    }

    // No room in the queue: it leaves a slot, and the page stays and says so. No message screen comes.
    for (unsigned room = 0; room < 3; room++) {
        needs_up("Ab"); slots = room; strcpy(s.title, "Harness"); press("A");
        if (room == 2) { assert(s.view == VOICE && sends == 1 && !needs.line_id[0]); continue; }
        assert(page_is("A") && !s.voice_open && !sends && !refused && !starts && !strcmp(s.title, "Harness"));
        assert(!strcmp(needs.line_id, "A") && !strcmp(needs.line, "Not sent. Try again.") && !needs.again[0]);
        slots = 8; talk("A"); assert(!needs.line_id[0] && !strcmp(started_card, "A"));
    }
    // The last clip's sender has not finished: its capture is another voice's, and is not taken for this card's answer.
    needs_up("A"); s.voice_return = HOME; audio_active = true; press("A");
    assert(page_is("A") && !s.voice_open && !sends && !strcmp(needs.line, "Not sent. Try again.") && s.voice_return == HOME);
    audio_active = false; talk("A");

    // Reached: that agent's face, whatever other Needs you rows wait (Diego, 2026-12-03). An agent off the roster has
    // none: the page of the next row that waits on the person, also one that was set aside, else where the screen came
    // from. The list without the card comes first, or is lost: its page is not shown again.
    static const struct { const char *rows, *after; const char *page; } reached[] = {
        {"Ab", "b", NULL}, {"ab", "b", "b"}, {"bA", "b", NULL}, {"cAb", "cb", NULL}, {"cA", "c", NULL}, {"AB", "B", NULL},
        {"A", "", NULL}, {"a", "", NULL}, {"ba", "b", "b"}, {"cab", "cb", "b"}, {"ca", "c", "c"},
        {"Apb", "pb", NULL}, {"bpA", "bp", NULL}, {"bApc", "bpc", NULL}, {"Ap", "p", NULL}, {"pA", "p", NULL}, {"ap", "p", NULL},
        {"apb", "pb", "b"}, {"bpa", "bp", "b"}, {"bapc", "bpc", "c"}, {"pa", "p", NULL}};
    for (unsigned k = 0; k < sizeof reached / sizeof reached[0]; k++) for (int lost = 0; lost < 2; lost++) for (int aside = 0; aside < 2; aside++) {
        bool on = strchr(reached[k].rows, 'A'); const char *id = on ? "A" : "a";
        needs_up(reached[k].rows);
        while (strcmp(ht_needs_page(&needs)->id, id)) assert(ht_needs_turn(&needs, 1));
        ht_tab_carousel_reset(&needs_carousel, needs.count, needs.index);
        for (int i = 0; i < needs.count; i++) if (i != needs.index) needs.row[i].state = aside ? HT_NEED_ASIDE : HT_NEED_AHEAD;
        s.active = -1; said(id);
        if (!lost) needs_list(reached[k].after);
        assert(s.view == VOICE); now += 40; routed(on);
        assert(!s.voice_open && !s.voice_waiting && !confirms && !s.pending_focus[0] && !needs.again[0] && !needs.line_id[0]);
        if (reached[k].page) assert(came_back(reached[k].page) && s.active == -1);
        // It came by itself: a finger on its way to the page starts no voice on it (the guard begins now).
        else if (on) { needs_closed(); assert(s.view == AGENT && s.active == 0 && gesture == (int)now); }
        else assert(back_where_it_came_from() && s.active == -1);
        // A card whose list was lost stays a Needs you row the pill counts, and does not come by itself.
        if (lost && !reached[k].page) assert(needs_row(id)->state == HT_NEED_ASIDE && !needs.sending[0]);
        if (strchr(reached[k].rows, 'p')) assert(needs_row("p")->state != HT_NEED_OPENED);
        if (reached[k].page) { dispatch((action_t){.kind = A_NEED_ASIDE}); assert(back_where_it_came_from()); }
    }
    // C7: the page a Voice that reached brings by itself was seen by nobody, so a `once` row there still counts on the pill.
    needs_up("ab"); said("a");
    ht_need_t next = *needs_row("b"); next.once = true; ui_needs_replace(&next, 1, 1);
    now += 40; routed(false); assert(came_back("b") && ht_needs_bell(&needs) == 1);
    // A need of the host's own routing never comes of a card; if it did, nothing is asked.
    needs_up("a"); said("a"); ui_voice_routed(true, true, NULL, NULL, NULL, 1); assert(back_where_it_came_from() && !confirms);

    // The button cancels, starting, recording or sending: the page, and `Again`. Pressed once more, once the page has been
    // there for 0.7 s (P2), it sets the page aside, though the clip is still being ended.
    for (int at = 0; at < 3; at++) for (int on = 0; on < 2; on++) {
        const char *id = on ? "A" : "a";
        needs_up(on ? "Ab" : "aB"); press(id); action_t start = queued;
        if (at) { work(queued); now += 5000; }
        if (at == 2) { done(); finish_audio(); audio_active = true; }
        boot_tap(); assert(came_back(id) && !s.voice_open && !strcmp(needs.again, id) && !needs.line_id[0] && s.active == 0);
        assert(aborts == 1 && cancels == !!at && (!at || !strcmp(cancelled, "capture-1")));
        if (!at) { work(start); assert(!starts && page_is(id)); }
        // What was still on its way says nothing more.
        routed(on); ui_voice_error("Transcription failed"); assert(page_is(id) && !strcmp(needs.again, id));
        now += HT_NEEDS_DEAD_MS - 1; boot_tap(); assert(page_is(id) && !strcmp(needs.again, id));
        now++; boot_tap();
        assert(back_where_it_came_from() && needs_row(id)->state == HT_NEED_ASIDE && !needs.again[0] && aborts == 1);
    }
    // Again is until the page turns, and it speaks.
    needs_up("Ab"); talk("A"); boot_tap(); finish_audio(); talk("A"); assert(starts == 2 && !strcmp(started_card, "A"));
    boot_tap(); finish_audio(); ht_needs_turn(&needs, 1); assert(!needs.again[0]);

    // Only on the page it was recorded from: a capture found going on, which is no page's, after a voice that was one's. Its
    // ends are the face's.
    for (int end = 0; end < 4; end++) {
        needs_up("ab"); talk("a"); boot_tap(); finish_audio(); dispatch((action_t){.kind = A_NEED_ASIDE}); view(HOME); needs_closed();
        assert(s.voice_return == NEEDS && !strcmp(s.voice_need, "a") && !needs.again[0]);
        audio_active = recording = true; speak(); assert(s.view == VOICE && s.voice_open && !s.needs_under && sends == 1);
        if (end == 0) boot_tap();
        else if (end == 1) { done(); finish_audio(); now += 900; ui_voice_error("Didn't catch that"); }
        else if (end == 2) { done(); finish_audio(); now += 900; ui_voice_error("Transcription failed"); }
        else { finish_audio(); now += 701; habitat_tick(); }
        assert(!needs.again[0] && !s.voice_open && s.view == (end < 2 ? HOME : MESSAGE) && !!s.voice_retry_until == (end == 1));
        needs_closed(); assert(needs_row("a")->state == HT_NEED_ASIDE && needs_row("b")->state == HT_NEED_BEHIND);
    }

    // Nothing heard: the page, Again, and not the face's own retry line.
    for (int reviewed = 0; reviewed < 2; reviewed++) for (int on = 0; on < 2; on++) {
        const char *id = on ? "A" : "a";
        needs_up(on ? "Ab" : "aB"); talk(id); dispatch((action_t){.kind = A_VOICE_STOP, .value = reviewed}); finish_audio();
        strcpy(s.hint, "See it in Orca"); now += 900; ui_voice_error("Didn't catch that");
        assert(came_back(id) && !strcmp(needs.again, id) && !s.voice_open && !s.voice_review && !s.voice_retry_until && reviews == reviewed);
        talk(id); assert(starts == 2);
    }
    // Any other error: its sentence, then the page, by a tap or the button.
    static const char *const sentences[] = {"Answered elsewhere.", "Still sending.", "Not sent. Try again.", "Not sent. Its session changed.",
        "Claude Code has not taken your last words yet.", "Transcription failed"};
    for (unsigned k = 0; k < sizeof sentences / sizeof sentences[0]; k++) for (int button = 0; button < 2; button++) for (int on = 0; on < 2; on++) {
        const char *id = on ? "A" : "a";
        needs_up(on ? "Ab" : "aB"); said(id); ui_voice_error(sentences[k]); assert(told(sentences[k]));
        now += 60000; habitat_tick(); assert(told(sentences[k]));   // it stays until then
        if (button) boot_tap(); else tap_away();
        assert(came_back(id) && !needs.again[0] && !needs.line_id[0] && needs.count == 2 && s.active == 0);
        talk(id); boot_tap(); finish_audio(); assert(page_is(id));
    }
    // 65 s without an answer, a recording that stopped, a start that did not take: today's sentences, then the page.
    for (int on = 0; on < 2; on++) {
        const char *id = on ? "A" : "a", *rows = on ? "Ab" : "aB";
        needs_up(rows); said(id); now = s.voice_wait_until - 1; habitat_tick(); assert(s.view == VOICE);
        now++; habitat_tick(); assert(told("No response yet. Check Harness on your computer.") && cancels == 1 && !strcmp(cancelled, "capture-1"));
        tap_away(); assert(came_back(id) && !needs.again[0]);
        needs_up(rows); talk(id); finish_audio(); habitat_tick(); assert(told("Recording stopped. Please try again."));
        tap_away(); assert(came_back(id) && !needs.again[0]);
        needs_up(rows); start_ignored = true; press(id); work(queued); now += 701; habitat_tick();
        assert(told("Recording stopped. Please try again.") && !cancels && !starts); tap_away(); assert(came_back(id));
    }
    // An Again that was there stays through an error: only a page turned takes it away.
    needs_up("Ab"); talk("A"); boot_tap(); finish_audio(); said("A"); now = s.voice_wait_until; habitat_tick(); tap_away();
    assert(came_back("A") && !strcmp(needs.again, "A"));
    // The words may have been taken all the same. The row goes with them, so there is no page to come back to, and the
    // next row was not on the glass; the transcript itself, late, changes nothing.
    for (int others = 0; others < 2; others++) {
        needs_up(others ? "Ab" : "A"); said("A"); now = s.voice_wait_until; habitat_tick();
        needs_list(others ? "b" : ""); routed(true);
        assert(s.view == MESSAGE && s.active == 0); tap_away(); assert(back_where_it_came_from());
        if (others) assert(needs_row("b")->state == HT_NEED_BEHIND);
    }
    // 600 s end the recording, and it is sent.
    needs_up("Ab"); talk("A"); now = s.voice_started + 600000; habitat_tick();
    assert(stops == 1 && s.voice_waiting && s.view == VOICE); finish_audio(); now = s.voice_wait_until - 1; habitat_tick();
    needs_list("b"); routed(true); needs_closed(); assert(s.view == AGENT && s.active == 0);

    // The card ends while it records: the recording goes on and is sent as it was pinned. Reached, its agent's face, else
    // the next page; else one that was up before it. What waits in the Needs you rows or was set aside stays there
    // (decision 2).
    for (int others = 0; others < 4; others++) for (int on = 0; on < 2; on++) for (int end = 0; end < 6; end++) {
        const char *id = on ? "A" : "a";
        needs_up(on ? others ? "Ab" : "A" : others ? "ab" : "a"); s.active = -1;
        if (others > 1) needs.row[1].state = others == 2 ? HT_NEED_OPENED : HT_NEED_ASIDE;
        talk(id);
        needs_list(others ? "b" : ""); habitat_tick(); needs_closed();
        assert(s.view == VOICE && recording && s.voice_open && !stops && !aborts && !needs.sending[0]);
        if (end != 0) { done(); finish_audio(); }
        assert(!strcmp(started_for, on ? "agent" : "gone") && !strcmp(started_card, id));
        now += 900;
        if (end == 0 || end == 1) boot_tap();
        else if (end == 2) ui_voice_error("Didn't catch that");
        else if (end == 3) { ui_voice_error("Transcription failed"); assert(told("Transcription failed")); tap_away(); }
        else if (end == 4) { now = s.voice_wait_until; habitat_tick(); assert(s.view == MESSAGE); tap_away(); }
        else routed(on);
        assert(!s.voice_open);
        if (end == 5 && on) { needs_closed(); assert(s.view == AGENT && s.active == 0); }
        else if (others == 2 || (others && end == 5)) { assert(came_back("b") && strcmp(needs.again, "b") && !needs.line_id[0]); }
        else if (others) assert(back_where_it_came_from() && needs_row("b")->state == (others == 1 ? HT_NEED_BEHIND : HT_NEED_ASIDE));
        else assert(back_where_it_came_from());
    }
    // A page that was up before it is set aside with the screen, also where the voice's own went and it ends with no page.
    needs_up("Abc"); needs.row[2].state = HT_NEED_OPENED; talk("A"); needs_list("bc"); assert(needs_row("c")->state == HT_NEED_OPENED);
    finish_audio(); ui_ota_boot_show("1"); needs_closed(); assert(s.view == OTA && needs_row("c")->state == HT_NEED_ASIDE);
    // Cancelled with one that proceeds alone left: no page comes.
    needs_up("Ap"); talk("A"); needs_list("p"); boot_tap();
    assert(back_where_it_came_from() && needs_row("p")->state == HT_NEED_BEHIND);
    // It ended, and a new one came before the voice is over. Sent, its agent's face, else that is the next page; otherwise
    // it is no page the person had up, and waits as any does.
    needs_up("A"); said("A"); needs_list(""); needs_list("c"); routed(true); needs_closed(); assert(s.view == AGENT && s.active == 0);
    needs_up("a"); said("a"); needs_list(""); needs_list("c"); routed(false); assert(came_back("c"));
    for (int end = 0; end < 2; end++) {
        needs_up("A"); said("A"); needs_list(""); needs_list("c");
        if (end) { ui_voice_error("Transcription failed"); tap_away(); } else boot_tap();
        assert(back_where_it_came_from() && needs_row("c")->state == HT_NEED_BEHIND);
    }
    // Another row while it records raises the count alone.
    needs_up("A"); talk("A"); needs_list("Ab"); assert(s.view == VOICE); boot_tap(); assert(came_back("A") && needs.count == 2);

    // Unplugged, whatever it is at: nothing is sent, the rows go with the session, and the dial is at home as after any
    // voice. Plugged in again the card is a Needs you row the pill counts, and nothing is on its way.
    for (int at = 0; at < 4; at++) {
        needs_up("Ab"); press("A"); action_t start = queued;
        if (at) { work(queued); now += 5000; }
        if (at >= 2) { done(); finish_audio(); }
        if (at == 3) ui_voice_error("Transcription failed");
        ui_needs_forget(); ui_set_connected(false);
        assert(!s.voice_open && s.view == (at == 3 ? MESSAGE : HOME) && !confirms && (at != 1 || abort_requested));
        if (!at) { work(start); assert(!starts); }
        finish_audio();
        if (at == 3) { tap_away(); assert(back_where_it_came_from()); }
        ui_set_connected(true); needs_list("Ab"); needs_closed();
        assert(needs_row("A")->state == HT_NEED_BEHIND && !needs.sending[0] && !needs.again[0] && s.view == (at == 3 ? SETTINGS : HOME));
        routed(true); assert(s.view == (at == 3 ? SETTINGS : HOME));
    }
    // The daemon that takes no `needs` any more: what is being said still goes, and there is no page to come back to.
    for (int end = 0; end < 3; end++) {
        needs_up("A"); said("A"); ui_needs_forget(); assert(s.view == VOICE && s.voice_open);
        if (end == 0) { routed(true); assert(s.view == AGENT); continue; }
        if (end == 1) boot_tap(); else { ui_voice_error("Transcription failed"); tap_away(); }
        assert(back_where_it_came_from());
    }
    // An update ends it as it ends any voice, and the screen with it.
    needs_up("Ab"); said("A"); ui_ota_boot_show("1.0.0"); needs_closed();
    assert(s.view == OTA && !s.voice_open && cancels == 1 && !needs.sending[0] && needs_row("A")->state == HT_NEED_ASIDE);

    // A transcript or an error of an older clip: not of the page, not of the recording that goes on now.
    needs_up("Ab"); talk("A"); boot_tap(); finish_audio(); routed(true); ui_voice_error("Transcription failed");
    assert(page_is("A")); talk("A"); routed(true); ui_voice_error("Transcription failed"); ui_voice_error("Didn't catch that");
    assert(s.view == VOICE && recording && s.voice_open && starts == 2); needs_closed(); assert(needs_row("A")->state == HT_NEED_OPENED);

    // A hold: the review, when the daemon has it. A transcript cannot go past it, and the button leaves it for the page.
    needs_up("Ab"); talk("A"); dispatch((action_t){.kind = A_VOICE_STOP, .value = 1});
    assert(reviews == 1 && s.voice_review && s.voice_waiting); finish_audio(); routed(true); assert(s.view == VOICE && s.voice_open);
    boot_tap(); assert(came_back("A") && !s.voice_review && !strcmp(needs.again, "A"));
    needs_up("Ab"); host_features = 0; talk("A"); dispatch((action_t){.kind = A_VOICE_STOP, .value = 1});
    assert(!reviews && !s.voice_review && s.voice_waiting);
    // Its draft is read with the page under it, and so is a part of it spoken again: each end of that is the draft's own.
    for (int end = 0; end < 4; end++) {
        needs_up("Ab"); talk("A"); dispatch((action_t){.kind = A_VOICE_STOP, .value = 1}); finish_audio(); voice_close();
        draft.page = (ht_draft_page_t){.active = true, .revision = 3, .id = "draft-test", .name = "Row A"}; view(DRAFT);
        needs_closed(); assert(needs_row("A")->state == HT_NEED_OPENED && !needs.sending[0]);
        dispatch((action_t){.kind = A_VOICE, .value = 5, .revision = 3, .dy = 3, .text = "draft-test"}); work(queued);
        assert(s.view == VOICE && s.voice_return == DRAFT && !started_card[0]); now += 5000;
        if (end) { done(); finish_audio(); }
        if (end == 0) boot_tap();
        else if (end == 1) ui_voice_error("Didn't catch that");
        else if (end == 2) ui_voice_error("Transcription failed");
        else { now = s.voice_wait_until; habitat_tick(); }
        needs_closed(); assert(s.view == DRAFT && needs_row("A")->state == HT_NEED_OPENED && !needs.again[0]);
        view(MESSAGE); assert(s.view == DRAFT);   // nothing comes over it
    }
    // Unplugged while it is read: the draft goes, and the dial is at home.
    ui_needs_forget(); ui_set_connected(false); assert(s.view == HOME && !draft.page.active);
    puts("voice UI: a needs page's Voice, each end of it PASS");
}
/*
 * A voice that did not begin on a needs page is today's: every purpose, to every end, gives the same dial on one with no
 * needs row, on one with rows, and on one where a card's voice was before. `s` is compared byte for byte.
 */
enum { TODAY_NONE, TODAY_ROWS, TODAY_AFTER, TODAYS };
enum { BY_ROUTE, BY_REVIEW, BY_UNHEARD, BY_ERROR, BY_DISCARD, BY_TIMEOUT, BY_DEATH, BY_IGNORED, BY_CAP, BY_UNPLUG, BY_FULL, BY_UPDATE, ENDS };
static ht_needs_pulse_t rows_pulse;   // the ring's window and the ids seen, as the dial's rows left them before the voice
static ht_needs_known_t rows_known;
static void as_today_run(int dial, int value, int end) {
    reset(); strcpy(s.agents[0].engine, "claude"); memset(&selection, 0, sizeof selection); memset(&form, 0, sizeof form);
    if (dial == TODAY_ROWS) needs_list("ab");
    if (dial == TODAY_AFTER) {
        needs_up("ab"); talk("a"); boot_tap(); finish_audio(); dispatch((action_t){.kind = A_NEED_ASIDE}); needs_closed();
        assert(!strcmp(s.voice_need, "a") && s.voice_return == NEEDS && s.needs_from == SETTINGS);
        assert(ht_needs_send(&needs, "a", HT_NEED_CLARIFY, "c-1", now));   // and it is not answered by another voice's end
        ht_needs_t rows = needs; view_t from = s.needs_from; char card[16]; COPY(card, s.voice_need);
        reset(); strcpy(s.agents[0].engine, "claude"); needs = rows; s.needs_from = from; s.voice_return = NEEDS; COPY(s.voice_need, card);
    }
    memcpy(&rows_pulse, &s.needs_pulse, sizeof rows_pulse); memcpy(&rows_known, &s.needs_known, sizeof rows_known);
    action_t a = {.kind = A_VOICE, .value = value, .id = "agent"};
    if (value == 2) { strcpy(form.id, "form-test"); form.page.active = form.page.can_query = true; form.page.revision = 3;
        s.view = FORM; a.dy = 3; strcpy(a.text, "form-test"); }
    else if (value == 3) { carry.active = true; strcpy(carry.id, "carry-test"); carry.deadline = now + 900000; strcpy(a.text, "carry-test"); }
    else if (value == 4) { s.view = QUESTION; s.q.valid = s.q.supported = s.q.item[0].can_text = true; s.q.revision = a.revision = 5;
        strcpy(s.q.agent, "agent"); strcpy(s.q.token, "question-token"); strcpy(a.text, "question-token"); }
    else if (value == 5 || value == 6) { draft.page = (ht_draft_page_t){.active = true, .revision = 3, .id = "draft-test", .name = "Original"};
        s.view = DRAFT; a.revision = a.dy = 3; strcpy(a.text, "draft-test"); }
    else if (value == 7) { selection.active = true; selection.revision = 3; strcpy(selection.id, "search-test"); strcpy(selection.agent, "agent");
        s.view = SELECTION; a.dy = 3; strcpy(a.text, "search-test"); }
    else if (value == 1) s.view = AGENT;
    queue_full = end == BY_FULL; start_ignored = end == BY_IGNORED;
    dispatch(a);
    if (end == BY_FULL) { assert(refused == 1 && !s.voice_open && !sends); return; }
    assert(s.voice_open && s.voice_return != NEEDS && !s.needs_under && !sends); work(queued);
    assert(starts == !start_ignored && !started_card[0]); now += 5000;
    if (end == BY_CAP) { now = s.voice_started + 600000; habitat_tick(); assert(s.voice_waiting); }
    else if (end == BY_REVIEW) dispatch((action_t){.kind = A_VOICE_STOP, .value = 1});
    else if (end != BY_DISCARD && end != BY_DEATH && end != BY_IGNORED && end != BY_UNPLUG) done();
    if (end != BY_DISCARD && end != BY_UNPLUG) finish_audio();
    now += 900;
    switch (end) {
    case BY_UNHEARD: ui_voice_error("Didn't catch that"); break;
    case BY_ERROR: ui_voice_error("Transcription failed"); break;
    case BY_DISCARD: boot_tap(); break;
    case BY_TIMEOUT: now = s.voice_wait_until; habitat_tick(); break;
    case BY_DEATH: case BY_IGNORED: habitat_tick(); break;
    case BY_UNPLUG: ui_set_connected(false); break;
    case BY_UPDATE: ui_ota_boot_show("1.0.0"); break;
    default: ui_voice_routed(true, false, "", "agent", "Agent", 1); break;
    }
    needs_closed();
    assert(s.view != NEEDS && !s.needs_under && !needs.again[0] && !needs.line_id[0]);
    assert(!strcmp(needs.sending, dial == TODAY_AFTER ? "a" : ""));
    for (int i = 0; i < needs.count; i++) assert(needs.row[i].state == (dial == TODAY_AFTER && !i ? HT_NEED_ASIDE : HT_NEED_BEHIND));
    // And its message ends at home, with a tap or the button.
    if (s.view == MESSAGE) { if (value & 1) boot_tap(); else dispatch((action_t){.kind = A_HOME}); assert(s.view == HOME); }
}
static void as_today_checks(void) {
    static __typeof__(s) was;
    unsigned runs = 0;
    for (int value = 0; value < 8; value++) for (int end = 0; end < ENDS; end++) {
        int counts[7] = {0};
        for (int dial = 0; dial < TODAYS; dial++) {
            as_today_run(dial, value, end);
            int got[7] = {starts, stops, aborts, cancels, confirms, reviews, refused};
            if (dial == TODAY_AFTER) {   // all a card's voice leaves behind, read by none of these
                s.needs_from = HOME; memset(s.voice_need, 0, sizeof s.voice_need);
                if (s.voice_return == NEEDS) { assert(end == BY_FULL); s.voice_return = HOME; }
            }
            // The voice leaves the ring's window and the ids seen as the rows set them; they are the rows' own, not the voice's.
            assert(!memcmp(&rows_pulse, &s.needs_pulse, sizeof rows_pulse) && !memcmp(&rows_known, &s.needs_known, sizeof rows_known));
            memset(&s.needs_pulse, 0, sizeof s.needs_pulse); memset(&s.needs_known, 0, sizeof s.needs_known);
            if (dial == TODAY_NONE) { memcpy(&was, &s, sizeof s); memcpy(counts, got, sizeof counts); }
            assert(!memcmp(&was, &s, sizeof s) && !memcmp(counts, got, sizeof counts)); runs++;
        }
    }
    printf("voice UI: every other voice with needs rows as with none, %u runs PASS\n", runs);
}
int main(void) {
    // A discard cancels on the host only the upload its own gesture started, once, even with the action queue full.
    // Still starting, after a clip that was sent: the previous clip's id is not this gesture's, and nothing starts.
    reset(); begin(); done(); finish_audio(); ui_voice_routed(true,false,"","agent","Agent",1);
    speak(); action_t pending = queued; discard(); work(pending); work(queued);
    assert(!cancels && starts==1 && !recording && s.view==HOME);
    // Recording, with the queue full: the cancel does not wait for a slot.
    reset(); begin(); queue_full = true; discard();
    assert(cancels==1 && !strcmp(cancelled,"capture-1") && aborts==1 && s.view==HOME);
    // A start the audio client did not take has no upload to cancel.
    reset(); begin(); done(); finish_audio(); ui_voice_routed(true,false,"","agent","Agent",1);
    start_ignored = true; speak(); work(queued); assert(!s.voice_start_pending && starts==1);
    discard(); work(queued); assert(!cancels);
    // An OTA ends the voice as a discard does: a clip that already sent voice.end is cancelled on the host, once.
    reset(); begin(); done(); finish_audio(); assert(s.voice_waiting);
    ui_ota_boot_show("1.0.0"); assert(cancels==1 && !strcmp(cancelled,"capture-1") && !s.voice_open && s.view==OTA);
    // Still starting: no upload yet, so nothing is cancelled and the queued start records nothing.
    reset(); speak(); pending = queued; ui_ota_boot_show("1.0.0"); work(pending);
    assert(!cancels && !starts && !s.voice_open && s.view==OTA);
    // A voice from home that is routed moves the screen by itself, to an agent on the roster, to one off it, or home for a
    // new one: a finger on its way starts no voice there (the guard begins now).
    for (int end = 0; end < 3; end++) {
        reset(); begin(); done(); finish_audio(); now += 900; s.active = -1; gesture = 0;
        if (end == 2) ui_voice_routed(true, true, "", "agent", "Agent", 1); else routed(end == 0);
        assert(!s.voice_open && s.view == (end == 2 ? HOME : AGENT));
        assert(s.active == (end == 0 ? 0 : -1) && !strcmp(s.pending_focus, end == 1 ? "gone" : ""));
        assert(gesture == (int)now);
    }

    // The listening scene follows whom the turn is for: an agent's engine, nothing for a draft.
    reset(); strcpy(s.agents[0].engine, "claude"); begin(); assert(!strcmp(s.voice_engine, "claude"));
    reset(); host_features=0; begin(); dispatch((action_t){.kind=A_VOICE_STOP,.value=1});
    assert(!reviews && !s.voice_review && s.voice_waiting);
    reset(); begin(); dispatch((action_t){.kind=A_VOICE_STOP,.value=1});
    assert(reviews==1 && s.voice_review && s.voice_waiting);
    finish_audio(); ui_voice_routed(true,false,"","agent","Agent",1);
    assert(s.voice_open && s.voice_waiting); // Normal route receipt cannot bypass review.
    discard(); assert(!s.voice_open && !s.voice_review);
    reset(); strcpy(s.agents[0].engine, "claude"); s.view=DRAFT; draft.page=(ht_draft_page_t){.active=true,.revision=3,.id="draft-test",.name="Original"};
    view(HOME); assert(s.view==DRAFT);
    action_t edit={.kind=A_VOICE,.value=5,.revision=2,.dy=2,.text="draft-test"};
    dispatch(edit); assert(!s.voice_open);
    edit.revision=edit.dy=3; dispatch(edit); work(queued);
    assert(starts==1 && s.voice_return==DRAFT && s.voice_review && !strcmp(s.voice_target,"Original") && !s.voice_engine[0]);
    done(); finish_audio(); ui_voice_error("Couldn't hear it");
    assert(s.view==DRAFT && draft.failed && draft.page.error[0]);
    draft.failed=false; dispatch(edit); work(queued); discard(); finish_audio();
    assert(s.view==DRAFT && draft.page.active && !s.voice_open);
    ui_set_connected(false); assert(s.view==HOME && !draft.page.active);

    reset(); s.view=QUESTION; s.q.valid=s.q.supported=s.q.item[0].can_text=true;
    s.q.revision=5; strcpy(s.q.token,"question-token"); strcpy(s.q.agent,"agent");
    action_t question_voice={.kind=A_VOICE,.value=4,.revision=4,.dy=0,.id="agent",.text="question-token"};
    dispatch(question_voice); assert(!s.voice_open && !starts); // stale target never records
    question_voice.revision=5; dispatch(question_voice); work(queued);
    assert(recording && s.voice_return==QUESTION && s.voice_question_revision==5 && s.voice_question_index==0);
    done(); finish_audio(); ui_voice_routed(true,false,"","agent","Agent",1);
    assert(s.voice_open && s.voice_waiting); // a task-routing reply cannot consume question speech
    ui_voice_error("Transcription failed"); assert(!s.voice_open && s.view==QUESTION && s.q.speech_error[0]);
    dispatch(question_voice); work(queued); discard(); finish_audio();
    assert(!s.voice_open && s.view==QUESTION && starts==2); // Discard goes back to the question
    // The question closes while voice is open over it (answered in the terminal): its alert row is gone, so voice
    // ends as a discard does, the host's capture with it, and the dial goes home; a late result changes nothing.
    strcpy(s.q.request,"question-request"); dispatch(question_voice); work(queued);
    ui_question_close("agent","other-request"); assert(s.voice_open && recording); // another question leaves it
    ui_question_close("agent","question-request");
    assert(!s.voice_open && s.view==HOME && abort_requested && cancels==2 && !strcmp(cancelled,"capture-3"));
    finish_audio(); ui_voice_error("Transcription failed"); assert(s.view==HOME && !s.q.speech_error[0]);
    // Closed while voice is still starting: the start queued behind it finds its generation gone and records nothing.
    s.view=QUESTION; s.q.valid=true; question_voice.revision=s.q.revision; dispatch(question_voice);
    action_t start=queued; assert(s.voice_open && s.voice_start_pending);
    ui_question_close("agent","question-request"); assert(!s.voice_open && s.view==HOME);
    work(start); assert(!recording && starts==3);
    reset(); carry.active=true; strcpy(carry.id,"carry-test"); carry.deadline=now+100;
    dispatch((action_t){.kind=A_VOICE,.value=3,.id="agent",.text="wrong"});
    assert(!s.voice_open && !starts);
    dispatch((action_t){.kind=A_VOICE,.value=3,.id="agent",.text="carry-test"});
    work(queued); assert(s.voice_carry && recording);
    now+=200; habitat_tick(); assert(carry.active); // the started recording keeps its frozen context
    discard(); finish_audio(); assert(carry.active); // Discard drops audio, not the held text
    habitat_tick(); assert(!carry.active && carry.error[0]);
    speak(); assert(!s.voice_open && starts==1); // expiry cannot fall through to bare voice
    ht_carry_close(&carry); begin(); assert(recording && !s.voice_carry);
    reset(); carry.active=true; strcpy(carry.id,"carry-test"); carry.deadline=now+300000;
    dispatch((action_t){.kind=A_VOICE,.value=3,.id="agent",.text="carry-test"});
    work(queued); done(); finish_audio(); ui_voice_routed(true,false,"","agent","Agent",1);
    assert(!carry.active && !s.voice_carry && !s.voice_open);
    reset(); strcpy(form.id, "form-test"); speak();
    assert(!s.voice_open && !starts && s.view==FORM);
    memset(&form,0,sizeof form);
    reset(); visit.pending=true; speak();
    assert(!s.voice_open && !starts); // Do not speak to a pane during an unresolved visit.
    reset(); dispatch((action_t){.kind = A_VOICE});
    assert(!s.voice_open && !starts); // Home routing is deferred, never fall into Cmd-B by accident.
    reset(); speak(); action_t delayed = queued;
    now += 5000; habitat_tick();
    assert(s.voice_start_pending && s.view == VOICE && !starts);
    discard(); work(delayed);
    assert(!starts && !s.voice_open && s.view == HOME);
    begin();
    for (; now < 66000; now += 50) habitat_tick();
    assert(recording && s.voice_open && !stops);
    view(HOME); ui_cable_toast("unrelated desktop notice");
    ui_voice_error("old route failed");
    ui_voice_routed(true, false, "", "agent", "Agent", 1);
    assert(s.view == VOICE && recording && s.voice_open);
    done(); uint32_t deadline = s.voice_wait_until;
    now += 20; done();
    assert(stops == 1 && s.voice_wait_until == deadline);
    finish_audio();
    ui_cable_toast("unrelated desktop notice"); view(HOME);
    assert(s.view == VOICE && s.voice_waiting);
    discard(); work(queued);
    assert(cancels == 1 && s.view == HOME && !s.voice_waiting);
    ui_voice_error("discarded route failed");
    ui_voice_routed(true, false, "", "agent", "Agent", 1);
    assert(s.view == HOME);
    begin();
    ui_voice_error("discarded route replied during new capture");
    assert(s.view == VOICE && recording);
    done(); finish_audio(); ui_voice_error("current route failed");
    assert(s.view == MESSAGE && !s.voice_open);
    begin(); done(); finish_audio();
    ui_voice_routed(true, false, "", "agent", "Agent", 1);
    assert(s.view == AGENT && !s.voice_open);

    // Empty transcription is a transient hint on the companion, not a modal.
    reset(); begin(); done(); finish_audio(); now=UINT32_MAX-1000;
    strcpy(s.hint, "See it in Orca");   // a hint left from an agent that cannot hear: the retry line says its own words
    ui_voice_error("Didn't catch that");
    assert(s.view==HOME && !s.voice_open && !s.voice_waiting && s.voice_retry_until && !s.hint[0]);
    uint32_t retry_deadline=s.voice_retry_until;
    now=retry_deadline-1; habitat_tick(); assert(s.voice_retry_until==retry_deadline);
    now=retry_deadline; habitat_tick(); assert(!s.voice_retry_until && s.view==HOME);
    begin(); done(); finish_audio(); ui_voice_error("Didn't catch that");
    assert(s.voice_retry_until && starts==2);
    begin(); assert(recording && starts==3 && !s.voice_retry_until);
    ui_voice_error("Didn't catch that"); assert(recording && s.view==VOICE); // old reply
    done(); finish_audio(); now=UINT32_MAX-2999; ui_voice_error("Didn't catch that");
    assert(s.voice_retry_until==1); now=1; habitat_tick(); assert(!s.voice_retry_until);
    begin(); done(); finish_audio(); ui_voice_error("Didn't catch that");
    ui_set_connected(false); assert(!s.voice_retry_until);

    reset(); begin(); now = 601000; habitat_tick();
    assert(stops == 1 && s.voice_waiting);
    deadline = s.voice_wait_until;
    now++; habitat_tick(); assert(stops == 1 && s.voice_wait_until == deadline);
    finish_audio(); now = deadline; habitat_tick();
    assert(s.view == MESSAGE && !s.voice_open && !s.voice_waiting);
    begin(); // expiration must not disable the next Speak

    reset(); speak(); delayed = queued; COPY(s.pending_machine,"machine"); ui_set_connected(false); work(delayed);
    assert(!s.pending_machine[0]);
    assert(!starts && !s.voice_open && s.view == HOME);
    ui_set_connected(true); begin();
    // Recover from a legacy hidden capture without allocating a second one.
    s.view = HOME; s.voice_open = false; speak();
    assert(s.view == VOICE && s.voice_open && starts == 1);
    ui_set_connected(false); assert(abort_requested && !s.voice_open);

    reset(); queue_full = true; speak();
    assert(!s.voice_open && !s.voice_start_pending && !starts);
    queue_full = false; begin(); finish_audio(); now += 1000; habitat_tick();
    assert(s.view == MESSAGE && !s.voice_open);
    reset(); strcpy(form.id,"form-test"); form.page.active=form.page.can_query=true;
    form.page.revision=3; s.view=FORM;
    action_t search={.kind=A_VOICE,.value=2,.dy=2,.text="form-test"};
    dispatch(search); assert(!starts && !s.voice_open); // stale field
    search.dy=3; dispatch(search); work(queued);
    assert(starts==1 && recording && s.view==VOICE && s.voice_return==FORM);
    done(); finish_audio(); ui_voice_routed(true,false,"","agent","Agent",1);
    assert(s.view==VOICE && s.voice_waiting); // never accept a task-routing reply
    ui_voice_error("No matches yet"); assert(s.view==FORM && !s.voice_open);
    assert(!strcmp(form.page.error,"No matches yet"));
    dispatch(search); work(queued); discard(); work(queued); finish_audio();
    assert(s.view==FORM && !s.voice_open && cancels==1);
    dispatch(search); delayed=queued; discard(); work(delayed); assert(starts==2);
    memset(&form,0,sizeof form);
    reset(); memset(&selection,0,sizeof selection); selection.active=true; selection.revision=3;
    strcpy(selection.id,"search-test"); strcpy(selection.agent,"agent"); s.view=SELECTION;
    action_t lookup={.kind=A_VOICE,.value=7,.dy=2,.id="agent",.text="search-test"};
    dispatch(lookup); assert(!s.voice_open); lookup.dy=3; dispatch(lookup); work(queued);
    assert(recording && s.voice_search && s.voice_return==SELECTION && !s.voice_review);
    dispatch((action_t){.kind=A_VOICE_STOP,.value=1}); assert(s.voice_waiting && !s.voice_review && !reviews);
    finish_audio(); ui_voice_routed(true,false,"","agent","Agent",1); assert(s.voice_open);
    ui_voice_error("Say the phrase again"); assert(!s.voice_open && s.view==SELECTION && selection.error[0]);
    selection.error[0]=0; dispatch(lookup); work(queued); discard(); finish_audio();
    assert(!selection.active && s.view==HOME);
    needs_voice_checks();
    as_today_checks();
    puts("voice UI: PASS (production handlers; queued cancellation, discard/retry, late replies, modal ownership, timeout, cap, disconnect and hidden-capture recovery)");
}
'''

with tempfile.TemporaryDirectory(prefix='harness-voice-ui-') as directory:
    root = Path(directory)
    (root / 'voice_ui.c').write_text(harness)
    subprocess.run(['cc', '-std=c11', '-D_POSIX_C_SOURCE=200809L', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
                    '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'),
                    '-I', str(native), str(root / 'voice_ui.c'), str(native / 'selection.c'), str(native / 'carry.c'), str(native / 'visit.c'), str(native / 'form.c'), str(native / 'draft.c'), str(native / 'workspace.c'), str(native / 'needs.c'),
                    str(native / 'needs_glow.c'), str(native / 'needs_bubble.c'), str(native / 'focus_faces.c'),
                    str(native / 'lvgl_fonts.c'), str(native / 'terminal.c'), str(native / 'fonts.c'),
                    '-o', str(root / 'voice_ui')], check=True)
    subprocess.run([str(root / 'voice_ui')], check=True)
