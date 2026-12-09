"""Replay physical contacts through the production Habitat handler and render its actual scenes."""
from pathlib import Path
import os
import re
import subprocess
import tempfile
from native_shapes import defines, face_geometry, typedef

here = Path(__file__).resolve().parent
native = here / '../main/ui/habitat'
source = Path(os.environ.get('UI_SOURCE', native / 'ui_habitat.c')).read_text()
def function(name):
    m = re.search(r'^[^\n]*\b' + name + r'\([^;]*?\)\n\{.*?^\}', source, re.M | re.S)
    assert m, name
    body = m.group(0)
    if name == 'control':
        body = body.replace('{', "{\n    if (label[0] == '[') assert(ht_can_display(label, UI_FONT, w, 1));", 1)
    return body + '\n'

# The dial names a host as the daemon does (cli/src/cable/hosts/hostDetect.ts), so a host the daemon learns to tell
# never reads "See it in Terminal" here. Ids the daemon names "Terminal" need no row: that is the dial's fallback.
host_detect = (here / '../../../../cli/src/cable/hosts/hostDetect.ts').read_text()
daemon_hosts = dict(re.findall(r"^\s+'?([\w-]+)'?: '([^']+)',$", host_detect.split('const NAMES', 1)[1].split('}', 1)[0], re.M))
dial_hosts = dict(re.findall(r'\{"([\w-]+)", "([^"]+)"\}', function('host_name')))
assert daemon_hosts and dial_hosts == {k: v for k, v in daemon_hosts.items() if v != 'Terminal'}, (dial_hosts, daemon_hosts)
# The daemon renews the turn of an agent outside a pane every REMIND_MS; at the fuse or above, the dial would drop a
# turn still running between two reminders.
devices_ts = (here / '../../../../cli/src/services/devices.ts').read_text()
remind_ms = int(re.search(r'^const REMIND_MS = ([\d_]+)$', devices_ts, re.M)[1].replace('_', ''))
assert remind_ms < int(re.search(r'^#define BUSY_FUSE_MS (\d+)u$', source, re.M)[1]), remind_ms

code = r'''
#include "runtime.h"
#include "../../cable_features.h"
#include "../../elapsed.h"
#include "gestures.h"
#include "scroll.h"
#include "selection.h"
#include "carry.h"
#include "visit.h"
#include "form.h"
#include "draft.h"
#include "character.h"
#include "focus.h"
#include "focus_faces.h"
#include "pets.h"
#include "workspace.h"
#include "needs.h"
#include "needs_glow.h"
#include "command_face.h"
#include "arc_geometry.inc"
#include <assert.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <math.h>
#include <time.h>
'''
# Keep real protocol capacities: a larger fake buffer can hide target truncation.
code += defines('CABLE_READ_TOKEN_MAX','ID_MAX','CABLE_NAME_MAX','SWARM_ID_MAX','SWARMS_MAX','CABLE_MAX_AGENTS','MAX_PROJECTS')
code += defines('CABLE_MAX_APPS','CABLE_APP_ID_MAX')
code += defines('NOTICES','QUESTION_MAX','OPTION_MAX','PANE_MEMORY_MAX','UI_FONT','Q_ROWS','DRAFT_ROWS',source=source)
code += defines('FACE_CX', 'BUSY_FUSE_MS', source=source)
code += defines('CABLE_CAP_S', 'CABLE_CAP_V', 'CABLE_CAP_F', 'CABLE_CAP_A', 'CABLE_CAPS_ALL')
code += '#define NOTICE_TTL_MS 21600000u\n#define ERROR_VIEW_MS 8000u\nstatic void ui_cable_toast(const char *message) { (void)message; }\n'
if '#define PANE_RESULT_BYTES ' in source:
    code += defines('PANE_RESULT_BYTES', source=source)
code += face_geometry(source)
code += source[source.index('typedef enum {'):source.index('static EXT_RAM_BSS_ATTR struct {')]
code += typedef('cable_swarm_t') + typedef('cable_notif_t') + typedef('cable_app_t') + typedef('model_item_t')
screens = (native / '../ui_screens.h').read_text()
code += re.search(r'typedef enum \{[^}]*\} ui_link_hint_t;', screens).group(0) + '\n'
code += r'''
static struct {
    bool ready, connected, loading, voice_open, voice_start_pending, voice_waiting, voice_carry, voice_review, voice_draft_append, voice_review_preview, voice_search;
    bool coasting, touch_brake, touch_down, touch_cancelled, quiet, nap, focus_face, straight_title, muted;
    ht_rect_t pressed_rect;
    int brightness;
    char voice_target[CABLE_NAME_MAX], voice_engine[12], voice_upload[24];
    int pattern_mask, pattern_len, view, voice_return, offset, active, count, pressed, hit_count;
    int draft_drag, tab_drag, start_x, start_y, last_x, last_y, tab_count, machine_count, model_count, notice_count, pet_pose;
    int touch_far2;
    uint32_t touch_started, last_touch, coast_until, character_activity, pet_until, nap_until, last_celebration;
    view_t needs_from; int needs_offset; bool needs_news, needs_under, needs_turned; int needs_scroll_from;
    ht_needs_pulse_t needs_pulse; ht_needs_known_t needs_known;
    view_t boot_view; uint32_t boot_began;
    uint32_t voice_retry_until, error_until;
    char clarify_request[24], clarify_agent[48]; uint32_t clarify_ms; bool clarify_shut;
    char hint[40];
    ui_link_hint_t link_hint;
    bool machine_view;
    cable_app_t apps[CABLE_MAX_APPS];
    int app_count;
    char app_shown[CABLE_APP_ID_MAX];
    bool apps_known;
    char app_landing[CABLE_APP_ID_MAX]; uint32_t app_deadline;
    uint8_t status_phase;
    ht_focus_working_pick_t working_pick;
    uint32_t pet_next_ms;
    uint32_t timer_at;
    cable_swarm_t tabs[SWARMS_MAX];
    struct { char id[64], name[96], state[16]; bool local; } machines[2];
    char selected_tab[ID_MAX], pending_machine[ID_MAX], pending_focus[ID_MAX], opening_notice[ID_MAX], title[80], message[256], stop_agent[ID_MAX];
    cable_notif_t notice[NOTICES];
    notice_receipt_t notice_reads[NOTICES];
    uint8_t notice_read_next;
    uint32_t notice_revision, notice_frame;
    pane_memory_t memory[PANE_MEMORY_MAX];
    uint32_t memory_serial;
    model_item_t models[48];
    char model_agent[ID_MAX], model_selected[192];
    bool model_request;
    question_t q;
    agent_t agents[MAX_PROJECTS]; hit_t hits[24];
} s;
static ht_gesture_t gesture;
static ht_character_t character;
static ht_character_id_t test_character;
static unsigned notice_reads_sent; static action_t notice_read_queued;
static ht_scroll_t scroll;
static ht_selection_t selection;
static ht_carry_t carry;
static ht_visit_t visit;
static action_t visit_queued;
static int visit_sends,visit_wire;
static char visit_wire_op[16];
static ht_needs_t needs;
static ht_need_texts_t need_texts;
static bool visit_emit(const ht_visit_command_t *c,void *ctx);
static ht_form_t form;
static ht_draft_t draft;
static ht_workspace_t workspace;
static ht_tab_carousel_t tab_carousel;
static ht_tab_carousel_t pane_carousel;
static ht_tab_carousel_t inbox_carousel;
static ht_tab_carousel_t needs_carousel;
static ht_tab_carousel_t app_carousel;
static int tab_switches, app_picks;
static char app_target[CABLE_APP_ID_MAX];
static char tab_target[64];
static action_t tab_queued;
static int draft_actions, reviews;
static ht_draft_command_t draft_command;
static bool draft_emit(const ht_draft_command_t *c, void *ctx) { (void)ctx; draft_command=*c; draft_actions++; return true; }
static ht_select_command_t selected_command;
static int selections;
static int carry_prepares, carry_drops, question_sends, desktop_opens;
static char opened_agent[64];
static char voice_context[48];
static bool scroll_reversed, congestion, recording;
static uint32_t host_features = 31;
static bool cable_client_supports(uint32_t features) { return (host_features & features) == features; }
typedef struct cJSON { const char *string,*valuestring; int type; struct cJSON *child,*next; } cJSON;
enum { JSTRING=1,JTRUE=2 };
static bool cJSON_IsString(const cJSON *v) { return v && v->type==JSTRING; }
static bool cJSON_IsTrue(const cJSON *v) { return v && v->type==JTRUE; }
static const cJSON *cJSON_GetObjectItemCaseSensitive(const cJSON *v,const char *key) {
    for(const cJSON *p=v?v->child:NULL;p;p=p->next) if(p->string && !strcmp(p->string,key)) return p;
    return NULL;
}
static const cJSON *cJSON_GetArrayItem(const cJSON *v,int index) {
    const cJSON *p=v?v->child:NULL; while(p && index--) p=p->next; return p;
}
static action_t pressed_action;
static int returns, form_actions;
static ht_form_command_t form_command;
static bool form_emit(const ht_form_command_t *c, void *ctx) {
    (void)ctx; form_command=*c; form_actions++; return true;
}
static int starts, stops, boops, switches, down_reports, moves, ups, travel;
static int presses; static action_t press;   // the needs page's buttons, and the last of them
static bool needs_speaks; static action_t voice_action;   // a press goes on to what it starts; the last voice
static char target[64];
#define COPY(dst, src) snprintf(dst, sizeof(dst), "%s", src)
#include "theme.h"
static uint16_t color(unsigned rgb);
static unsigned preview_brightness = 100;
// Kept in step with ui_habitat.c by hand: Focus stands on its own black ground.
#define BG color(HT_THEME_FOCUS_CANVAS)
#define FG color(HT_THEME_TEXT)
#define DIM color(HT_THEME_SECONDARY)
#define ACCENT color(HT_THEME_ACCENT)
#define ERROR color(HT_THEME_ERROR)
#define SEL color(HT_THEME_SELECTION)
#define ESP_LOGI(...) ((void)0)
#define EXT_RAM_BSS_ATTR
static unsigned changes;
static void change(void) { changes++; }
static void display_lock(void) {}
static void display_unlock(void) {}
static int wakes;
static void display_wake(void) { wakes++; }
static bool fake_asleep, present_scene=true;
static bool display_is_asleep(void) { return fake_asleep; }
static bool audio_client_active(void) { return recording; }
static void audio_client_abort(void) { recording = false; }
static void voice_close(void) { s.voice_open = s.voice_start_pending = s.voice_waiting = false; }
static void audio_client_cancel(const char *id) { (void)id; }
typedef struct { char version[32]; } esp_app_desc_t;
static const esp_app_desc_t *esp_app_get_description(void) { static const esp_app_desc_t me={"0.1.8"}; return &me; }
// The driver's own word of a finger, which habitat_touch is told nothing of after a bad reading or a wake.
typedef struct { uint32_t last_down_ms_ago; } touch_stats_t;
static uint32_t fake_ms;
static bool driver_held;
static uint32_t driver_down;   // its last sample with a finger
__attribute__((unused)) static void touch_stats(touch_stats_t *out) {
    if(driver_held) driver_down=fake_ms;
    *out=(touch_stats_t){fake_ms-driver_down};
}
static bool fake_updating;
static bool fw_update_active(void) { return fake_updating; }
static int cable_client_models_list(const char *agent, const char *mode, const char *selected, model_item_t *rows, int max) {
    (void)mode; (void)selected; assert(agent[0] && max == 48);
    COPY(rows[0].id, "model-1"); COPY(rows[1].id, "model-2"); return 2;
}
static bool audio_client_recording(void) { return recording; }
static unsigned audio_client_input_level(void) { return 3; }
static agent_t *active(void) { return s.active >= 0 && s.active < s.count ? &s.agents[s.active] : NULL; }
static int find(const char *id);
static bool is_question(const char *id);
static char asked_agent[64];   // whose question opened
static void open_question(void) { COPY(asked_agent, active() ? active()->id : ""); s.view=QUESTION; }
static bool visit_emit(const ht_visit_command_t *c,void *ctx) {
    (void)ctx; if(congestion)return false;
    visit_queued=(action_t){.kind=A_VISIT_SEND,.value=c->op,.revision=c->request};
    COPY(visit_queued.id,c->agent); COPY(visit_queued.text,c->id); visit_sends++; return true;
}
static void cable_client_visit(const char *id,uint32_t request,const char *op,const char *agent) {
    assert(id[0] && request); (void)agent; COPY(visit_wire_op,op); visit_wire++;
}
static int working(void) { return s.agents[0].busy + s.agents[1].busy; }
static bool select_emit(const ht_select_command_t *c, void *ctx) {
    (void)ctx; if (congestion) return false; selected_command=*c; selections++; return true;
}
static bool carry_emit(const ht_carry_command_t *c, void *ctx) {
    (void)ctx; if (congestion) return false;
    if (c->cancel) carry_drops++;
    else { carry_prepares++; assert(!strcmp(c->selection,"pick-test") && !strcmp(c->agent,"a")); }
    return true;
}
static char opened_row[16];
static void cable_client_send_open(const char *id, const char *reason, const char *row) {
    assert(id[0] && !reason); COPY(opened_row, row ? row : "none");
}
static int clarifies; static char clarified[16], clarify_request[48]; static bool clarify_down;
static bool cable_client_clarify(const char *id, const char *request) {
    if (clarify_down) return false;
    clarifies++; COPY(clarified, id); COPY(clarify_request, request); return true;
}
// The whole texts asked for (A_NEED_TEXT, its text the id), and the worker's needs.text.
static int text_asks, text_sends; static char text_asked[8][16], text_sent[16]; static action_t text_ask;
static bool cable_client_needs_text(const char *id) { text_sends++; COPY(text_sent, id); return true; }
static char stopped_agent[64];   // the last agent a Stop asked to stop
static uint32_t ms(void) { return fake_ms ? fake_ms : gesture.began+75; }
static uint32_t fake_random;   // even: the chef, odd: the builder (focus.c ht_focus_pick_working)
static uint32_t esp_random(void) { return fake_random; }
static int queued; static action_t last_queued;   // every action but a background read receipt
static int refused;   // of what queue() would have a message screen say
static unsigned slots=8;   // the queue's room
static bool queue(action_t a) {
    if (a.kind==A_NEED_TEXT) {   // as production's: a background ask, never a message, never the queue's last room
        if (congestion || slots<2) return false;
        if (text_asks<8) COPY(text_asked[text_asks], a.text);
        text_asks++; text_ask=a; return true;
    }
    if (congestion) { refused++; return false; }
    if (a.kind!=A_NOTICE_READ) { queued++; last_queued=a; }
    if (a.kind==A_ANSWER) question_sends++;
    if (a.kind==A_TAB) { tab_switches++; COPY(tab_target,a.id); tab_queued=a; }
    if (a.kind==A_TAB_REFRESH) tab_queued=a;
    if (a.kind==A_APP) { app_picks++; COPY(app_target,a.id); }
    if (a.kind==A_NOTICE_READ) { notice_reads_sent++; notice_read_queued=a; }
    if (a.kind==A_DESKTOP) { desktop_opens++; COPY(opened_agent,a.id); }
    if (a.kind==A_STOP_YES) COPY(stopped_agent,a.id);
    return true;
}
// The queue itself, which a needs page sends to.
#define pdPASS 1
static int actions_made, *actions=&actions_made;
static unsigned uxQueueSpacesAvailable(int *q) { (void)q; return congestion ? 0 : slots; }
static int xQueueSend(int *q, const action_t *a, int wait) { assert(!wait && uxQueueSpacesAvailable(q)); return queue(*a) ? pdPASS : 0; }
static bool scroll_emit(ht_scroll_phase_t phase, int dy, int velocity, void *ctx) {
    (void)velocity; (void)ctx;
    if (congestion) return false;
    if (phase == HT_SCROLL_DOWN) down_reports++;
    if (phase == HT_SCROLL_MOVE) { moves++; travel += dy; }
    if (phase == HT_SCROLL_UP) { ups++; travel += dy; }
    return true;
}
'''
# The update screen's own state, as production keeps it beside `s`.
code += re.search(r'^static struct \{\n(?:    .*\n)*\} ota;\n', source, re.M).group(0)
code += function('color')
code += function('settings_item') + function('settings_count') + function('hit_contains')
code += function('find')
code += 'static void notice_expire(uint32_t now);\n'
code += 'static void dispatch(action_t a);\n'
for name in ['copy', 'recap_preview', 'notice_paged', 'notice_page', 'notice_pages', 'notice_row', 'notice_turn', 'notice_was_read', 'notice_forget_read', 'notice_flush_reads', 'notice_mark_read', 'habitat_scene_receipt', 'habitat_scene_presented', 'pane_memory', 'pane_memory_apply', 'activity_text', 'host_name', 'face_app', 'agent_allows', 'ensure', 'input_cancel', 'needs_here', 'needs_texts_ask', 'needs_texts_sync', 'view', 'power', 'needs_closed', 'needs_glow_note', 'needs_not_sent', 'needs_room', 'needs_emit', 'needs_enter', 'needs_open', 'notice_open', 'workspace_index', 'face_id', 'tab_id_at', 'tabs_open', 'app_index', 'apps_open', 'hold_picks_app', 'apps_switch', 'apps_from_switch', 'hold_open', 'needs_back', 'needs_return', 'needs_resume', 'message_over', 'needs_face', 'needs_clarify', 'needs_clarified', 'needs_follow', 'needs_step', 'app_pick', 'workspace_failed', 'tab_request', 'tabs_sync', 'ui_scroll_reportable', 'focus_face_for', 'focus_chord', 'focus_put', 'focus_span', 'focus_take', 'focus_rows', 'ui_rows', 'ui_can_display', 'ui_wrap', 'text_in', 'control', 'home_footer', 'footer_control', 'text', 'center', 'render_brand', 'heading', 'question_view', 'question_rows', 'question_move', 'question_text', 'render_question', 'render_choices', 'render_answer_review', 'question_answer', 'send_answer', 'make_action', 'waiting', 'character_mood', 'voice_status', 'status_animated', 'status_speed', 'status_wake_ms', 'needs_guard', 'needs_due', 'surface_tick', 'render_workspace_preview', 'question_prompt', 'is_question', 'open_asked', 'render_updated', 'render_home', 'render_voice', 'render_selection', 'render_form', 'draft_move', 'render_draft', 'render_draft_options', 'render_message', 'ui_swarms_replace', 'ui_workspace_applied', 'ui_land_after_reload', 'ui_set_link_hint']:
    code += function(name)
code += function('render_settings') + function('ui_visit_state')
code += function('ui_project_known') + function('ui_focus_project') + function('ui_apply_pending_focus')
code += function('focus_centred') + function('ota_line') + function('render_ota') +function('focus_spaced') + function('focus_header') + function('focus_switch') + function('focus_clipped') + function('tabs_move') + function('tab_split') + function('tab_fade') + function('tab_neighbour') + function('focus_carousel') + function('tab_label') + function('render_focus_tabs') + function('app_label') + function('app_under') + function('render_apps') + function('pane_label') + function('render_agents') + function('render_tabs') + function('page_controls') + function('css_line') + function('inbox_line')
needs_page = ''.join(function(name) for name in ['inbox_copy', 'inbox_name', 'inbox_block', 'inbox_close', 'inbox_pages', 'inbox_arrows', 'inbox_page', 'render_focus_inbox', 'render_list', 'needs_layout', 'needs_lines', 'needs_top', 'needs_scroll_at', 'needs_page_scroll', 'needs_page', 'needs_pill', 'render_needs'])
code += typedef('inbox_block_t', source) + defines('NEEDS_TOP', 'NEEDS_BOTTOM', source=source) + needs_page
for name in ['notice_drop', 'notice_remove', 'notice_remove_question', 'notice_sync_view', 'notice_selection', 'notice_restore_selection', 'notice_make_room', 'notice_add', 'notice_expire', 'notice_question_read', 'ui_question_show', 'ui_notify_summary', 'ui_turn_error', 'ui_notif_seen', 'ui_notif_read', 'ui_notif_replace', 'ui_notif_open', 'ui_question_close', 'ui_answer_receipt', 'notice_paged_rows', 'notice_repage', 'ui_needs_replace', 'ui_needs_forget', 'ui_needs_text', 'ui_clarify_result', 'needs_tap', 'ui_boot_pressed', 'ui_boot_released', 'ui_set_connected', 'ui_show_error', 'ui_service_model_picker']:
    code += function(name)
code += '#define ui_notify_task_done(a,b,c,d) ui_notify_summary(a,b,c,d,"alert",false,false)\n'
for name in ['ui_project_set_host_caps', 'ui_fleet_set_view', 'ui_apps_replace', 'ui_apps_forget', 'event', 'ui_project_emit', 'ui_project_restore_event', 'ui_project_clear_event', 'ui_project_set_name', 'ui_project_remove', 'ui_project_clear_all', 'ui_project_apply_order']:
    code += function(name)
visit_actions=source.split('    case A_LATEST:',1)[1].split('    case A_TABS:',1)[0]
code+='static void visit_action(action_t a) { switch(a.kind) { case A_LATEST:'+visit_actions+'default: break; } }\n'
notice_actions=source.split('    case A_NOTICE:',1)[1].split('    case A_LATEST:',1)[0]
code+='static void notice_action(action_t a) { switch(a.kind) { case A_NOTICE:'+notice_actions+'default: break; } }\n'
needs_actions=source.split('    case A_NEED:\n',1)[1].split('    case A_NOTICE:',1)[0]
code+='static void needs_action(action_t a) { switch(a.kind) { case A_NEED:\n'+needs_actions+'default: break; } }\n'
home_actions=source.split('    case A_HOME:\n',1)[1].split('    case A_AGENTS: {',1)[0]
code+='static void home_action(action_t a) { switch(a.kind) { case A_HOME:\n'+home_actions+'default: break; } }\n'
desktop_actions=source.split('    case A_DESKTOP:',1)[1].split('    case A_UP:',1)[0]
code+='static void desktop_action(action_t a) { switch(a.kind) { case A_DESKTOP:'+desktop_actions+'default: break; } }\n'
desktop_worker=source.split('static void worker(',1)[1].split('        case A_DESKTOP:',1)[1].split('        case A_NOTICE_READ:',1)[0]
code+='static void desktop_work(action_t a) { switch(a.kind) { case A_DESKTOP:'+desktop_worker+'default: break; } }\n'
needs_worker=source.split('static void worker(',1)[1].split('        case A_NEED_SEND: {',1)[1].split('        case A_TAB: {',1)[0]
code+='static void needs_work(action_t a) { switch(a.kind) { case A_NEED_SEND: {'+needs_worker+'default: break; } }\n'
visit_worker=source.split('static void worker(',1)[1].split('        case A_VISIT_SEND:',1)[1].split('        case A_SELECT_SEND:',1)[0]
code+='static void visit_work(action_t a) { switch(a.kind) { case A_VISIT_SEND:'+visit_worker+'default: break; } }\n'
carry_actions = source.split('case A_CARRY:\n',1)[1].split('case A_NAP:',1)[0]
code += 'static void carry_action(action_t a) { switch(a.kind) { case A_CARRY:\n' + carry_actions + 'default: break; } }\n'
panes_actions = source.split('    case A_AGENTS: {',1)[1].split('    case A_AGENT: {',1)[0]
code += '#define TAB_ROWS 4\nstatic void panes_action(action_t a) { switch(a.kind) { case A_AGENTS: {'+panes_actions+'default: break; } }\n'
question_actions = source.split('    case A_QUESTION_CHOICES:\n',1)[1].split('    case A_INBOX:',1)[0]
code += 'static void question_action(action_t a) { switch(a.kind) { case A_QUESTION_CHOICES:\n'+question_actions+'default: break; } }\n'
draft_actions = source.split('    case A_DRAFT_EDIT:\n',1)[1].split('    case A_HOME:',1)[0]
code += 'static void draft_action(action_t a) { switch(a.kind) { case A_DRAFT_EDIT:\n'+draft_actions+'default: break; } }\n'
form_actions = source.split('    case A_FIND:\n    case A_FORM:',1)[1].split('    case A_SETTINGS:',1)[0]
code += 'static void form_action(action_t a) { switch(a.kind) { case A_FIND:\n    case A_FORM:'+form_actions+'default: break; } }\n'
workspace_actions = source.split('    case A_TABS:',1)[1].split('    case A_MACHINE:',1)[0]
code += 'static void workspace_action(action_t a) { switch(a.kind) { case A_TABS:'+workspace_actions+'default: break; } }\n'
page_actions = source.split('    case A_UP:',1)[1].split('    case A_SETTINGS_SAVE:',1)[0]
stop_actions = source.split('    case A_STOP_YES:\n',1)[1].split('    case A_MODELS:',1)[0]
code += 'static void stop_action(action_t a) { switch(a.kind) { case A_STOP_YES:\n'+stop_actions+'default: break; } }\n'
code += 'static void page_action(action_t a) { switch(a.kind) { case A_UP:'+page_actions+'default: break; } }\n'
code += r'''
static void dispatch(action_t a) {
    if ((s.view==DRAFT || s.view==DRAFT_OPTIONS) && a.kind!=A_VOICE) { draft_action(a); return; }
    if (question_view(s.view) && a.kind!=A_VOICE) { question_action(a); return; }
    if (a.kind==A_CARRY || a.kind==A_CARRY_DROP) { carry_action(a); return; }
    if (a.kind == A_FIND || a.kind == A_FORM || a.kind == A_FORM_MAIN || a.kind == A_FORM_BACK || a.kind == A_FORM_SAY) {
        form_action(a);
    } else if (a.kind == A_SELECT_FIND) { a.kind=A_VOICE; a.value=7; dispatch(a);
    } else if (a.kind == A_VOICE) {
        voice_action=a; starts++; COPY(target, a.id); COPY(s.voice_target, a.value==7 ? "Find in output" : active()->name);
        s.voice_engine[0]=0;   // as the real dispatch: the recipient's engine, none for Find / form / draft voice
        for (int i=0;i<s.count;i++) if (a.value!=2 && a.value!=5 && a.value!=6 && a.value!=7 && !strcmp(s.agents[i].id,a.id)) COPY(s.voice_engine,s.agents[i].engine);
        s.voice_carry=a.value==3; s.voice_search=a.value==7; COPY(voice_context,a.text);
        s.voice_return=s.view; s.voice_open = recording = true; view(VOICE);
    } else if (a.kind == A_VOICE_STOP) { stops++; if(a.value==1)reviews++; recording = false; }
    else if (a.kind == A_VOICE_ABORT) { recording = s.voice_open = false; view(HOME); }
    else if (a.kind == A_STOP_YES) stop_action(a);
    else if (a.kind == A_RETURN || a.kind == A_LATEST) { if(a.kind==A_RETURN)returns++; visit_action(a); }
    else if (a.kind == A_PET) boops++;
    else if (a.kind == A_TAB_LIST) tabs_open();                   // mirrors ui_habitat.c's dispatch
    else if (a.kind == A_AGENT) {
        switches++; s.active = 0;                                   // the pane with that id, as ui_habitat.c's find
        for (int i = 0; i < s.count; i++) if (!strcmp(s.agents[i].id, a.id)) s.active = i;
        view(AGENT);
    } else if (a.kind == A_SETTINGS) view(SETTINGS);
    else if (a.kind == A_FIND) view(FORM);
    else if (a.kind == A_AGENTS) panes_action(a);                // ui_habitat.c's own: the pages open on the pane on the face
    else if (a.kind == A_INBOX) notice_open();
    else if (a.kind == A_HOME) home_action(a);
    else if (a.kind == A_NOTICE) notice_action(a);
    else if (a.kind == A_NEED || a.kind == A_NEED_ASIDE) needs_action(a);
    else if (a.kind == A_NEED_SEND) { presses++; press = a; if (needs_speaks) needs_action(a); }
    else if (a.kind == A_DESKTOP) desktop_action(a);
    else if (a.kind == A_UP || a.kind == A_DOWN) page_action(a);
    else if (a.kind == A_TABS || a.kind == A_TAB || a.kind == A_TAB_DONE || a.kind == A_APP || a.kind == A_APP_DONE ||
             a.kind == A_SWITCH_TABS || a.kind == A_SWITCH_APPS) workspace_action(a);
    else if (a.kind == A_SELECT_BEGIN) {
        view(SELECTION); ht_selection_open(&selection,"pick-test",active()->id,1800,select_emit,NULL);
    } else if (a.kind == A_SELECT_EXTEND) ht_selection_extend(&selection,3000);
}
'''
# The home face of a dial that takes no needs rows: what render_home and the mood read before there were any, word for
# word, behind production's own renderer. needs_none_checks holds production to it.
code += r'''
// The agents with an unread notice, but `except`: what the inbox's read marks leave unread (the bell counted this
// before #4940; the home face counts only the Needs you rows now).
static unsigned notice_unread(const char *except)
{
    unsigned count = 0;
    for (int i = 0; i < s.notice_count; i++) {
        if (s.notice[i].read_on_dial || (except && !strcmp(s.notice[i].agent_id, except))) continue;
        // Counted at the agent's first unread row; NOTICES bounds this pairwise check.
        bool counted = false;
        for (int j = 0; j < i && !counted; j++)
            counted = !s.notice[j].read_on_dial && !strcmp(s.notice[j].agent_id, s.notice[i].agent_id);
        count += !counted;
    }
    return count;
}
static int today_waiting(void)
{
    int n = 0;
    for (int i = 0; i < s.notice_count; i++)
        n += s.notice[i].question;
    return n;
}
static const char *today_prompt(const char *id)
{
    for (int i = 0; i < s.notice_count; i++)
        if (s.notice[i].question && !strcmp(id, s.notice[i].agent_id))
            return s.notice[i].summary[0] ? s.notice[i].summary : "Needs your answer";
    return NULL;
}
static bool today_asks(const char *id)
{
    for (int i = 0; i < s.notice_count; i++)
        if (s.notice[i].question && !strcmp(id, s.notice[i].agent_id))
            return true;
    return false;
}
'''
today = function('character_mood') + function('render_home')
for name, then in [('character_mood', 'today_mood'), ('render_home', 'today_home'),
                   ('waiting', 'today_waiting'), ('question_prompt', 'today_prompt'), ('is_question', 'today_asks')]:
    assert name + '(' in today, name
    today = today.replace(name + '(', then + '(')
code += today
code += function('habitat_touch') + function('habitat_touch_cancel') + function('habitat_next_wake_ms')
for name in ['ui_ota_boot_show', 'ui_ota_boot_pct', 'ui_show_ota_restarting', 'ui_ota_stopped', 'ui_ota_updated']:
    code += function(name)
code += r'''
static ht_scene_t scene;
static void scene_take(void) {
    ht_scene_clear(&scene, BG); s.hit_count = 0; s.notice_frame = 0;
    if (s.view != HOME && s.view != AGENT) ht_needs_pulse_frame(&s.needs_pulse, 0);   // as habitat_scene_take: unseen
    if (s.view == OTA) render_ota(&scene);
    else if (s.view == DRAFT) render_draft(&scene);
    else if (s.view == DRAFT_OPTIONS) render_draft_options(&scene);
    else if (s.view == QUESTION) render_question(&scene);
    else if (s.view == CHOICE) render_choices(&scene);
    else if (s.view == ANSWER_REVIEW) render_answer_review(&scene);
    else if (s.view == FORM) render_form(&scene);
    else if (s.view == VOICE) render_voice(&scene);
    else if (s.view == TABS || s.view == APPS || s.view == INBOX || s.view == MACHINES) render_list(&scene);
    else if (s.view == NEEDS) render_needs(&scene);
    else if (s.view == MESSAGE) render_message(&scene);
    else if (s.view == AGENTS) render_agents(&scene);
    else if (s.view == SELECTION) render_selection(&scene);
    else render_home(&scene);
    if (s.view == SETTINGS) { ht_scene_clear(&scene,BG); s.hit_count=0; render_settings(&scene); }
    if (present_scene) habitat_scene_presented(habitat_scene_receipt());
}
static void reset(void) {
    memset(&ota,0,sizeof ota);
    host_features=31; fake_ms=0; fake_asleep=false; present_scene=true; fake_random=122;
    memset(&visit,0,sizeof visit); visit_sends=visit_wire=returns=0; ht_needs_forget(&needs);
    ht_need_texts_forget(&need_texts); text_asks=text_sends=0;
    memset(&tab_carousel,0,sizeof tab_carousel); memset(&pane_carousel,0,sizeof pane_carousel); memset(&inbox_carousel,0,sizeof inbox_carousel); memset(&needs_carousel,0,sizeof needs_carousel); memset(&app_carousel,0,sizeof app_carousel); app_picks=0; app_target[0]=0;
    memset(&workspace,0,sizeof workspace); tab_switches=0; tab_target[0]=0;
    memset(&selection,0,sizeof(selection)); selections=0;
    memset(&carry,0,sizeof(carry)); carry_prepares=carry_drops=0; voice_context[0]=0;
    ht_draft_reset(&draft); draft_actions=reviews=0; ht_form_reset(&form); form_actions=0;
    memset(&character,0,sizeof character); ht_character_select(&character,test_character); memset(&s, 0, sizeof(s)); memset(&gesture, 0, sizeof(gesture)); memset(&scroll, 0, sizeof(scroll));
    s.ready = s.connected = true; s.count = 2; s.active = 0; s.view = HOME; s.pressed = -1;
    s.brightness = preview_brightness;
    strcpy(s.agents[0].id, "a"); strcpy(s.agents[1].id, "b");
    strcpy(s.agents[0].name, "Deploy latest firmware"); strcpy(s.agents[1].name, "Agent B");
    recording = congestion = false; starts = stops = boops = switches = question_sends = 0;
    down_reports = moves = ups = travel = 0; target[0] = 0;
    desktop_opens=0; opened_agent[0]=0; notice_reads_sent=0; stopped_agent[0]=0;
    queued=presses=refused=0; asked_agent[0]=opened_row[0]=0; fake_updating=needs_speaks=driver_held=false; driver_down=0; slots=8;
    clarifies=0; clarified[0]=clarify_request[0]=0; clarify_down=false;
    scene_take();
}
static void workspace_setup(void) {
    reset(); s.tab_count=4; strcpy(s.selected_tab,"tab-1");
    static const char *names[]={"M2","Product","Device","Research"};
    for(int i=0;i<s.tab_count;i++) {
        snprintf(s.tabs[i].id,sizeof s.tabs[i].id,"tab-%d",i);
        snprintf(s.tabs[i].name,sizeof s.tabs[i].name,"%s",names[i]);
        s.tabs[i].panes=i; s.tabs[i].agents=1;
    }
    scene_take();
}
static void tap(uint32_t t, int x, int y) {
    habitat_touch(true, x, y, t);
    habitat_touch(false, x, y, t + 75);
    scene_take();
}
static bool action_enabled(action_kind_t action) {
    for (int i=0;i<s.hit_count;i++) if (s.hits[i].action==action) return s.hits[i].enabled;
    return false;
}
// The Needs you pill's count (#4940): Inter Bold 30 on the orange. Before it, a blue bell (#006fff) counted.
static const ht_run_t *pill_count(void) {
    for (int i = 0; i < scene.count; i++)
        if (scene.runs[i].font == &ht_lv_inter_bold_30.base && scene.runs[i].text[0]) return &scene.runs[i];
    return NULL;
}
static bool pill_says(const char *count) { return pill_count() && !strcmp(pill_count()->text, count); }
static bool blue_bell_drawn(void) {
    for (int i = 0; i < scene.count; i++) if (scene.runs[i].bg == ht_rgb(0x006fff) || scene.runs[i].box.fill == ht_rgb(0x006fff)) return true;
    return false;
}
static bool status_is(const char *text) {
    if (!text[0] && (pill_count() || blue_bell_drawn())) return false;
    if (!text[0]) {
        for(int i=0;i<scene.count;i++) if(scene.runs[i].arc==2 || scene.runs[i].y==385) return false;
        return true;
    }
    for (int i=0;i<scene.count;i++)
        if ((scene.runs[i].arc==2 || scene.runs[i].y==385) &&
            !strcmp(scene.runs[i].text,text)) return true;
    return false;
}
static bool title_is(const char *text) {
    for(int i=0;i<scene.count;i++)
        if((scene.runs[i].arc==1 || (s.straight_title && scene.runs[i].y==41)) && !strcmp(scene.runs[i].text,text)) return true;
    return false;
}
// A Focus page draws in ONE font (owner, 2026-10-02): every visible text run is one of the five Inter faces, except an
// icon run (the bell and the close cross, FontAwesome in Montserrat, alone in their run) and the voice bars / sparkles
// (drawn art in ht_wave / ht_spark). No GeistMono, no Geist, no Roboto; a curved run (the name on the upper arc, the
// status and the Listening word on the lower) is Inter Medium 26. An empty run is an invisible placeholder: its font
// pointer does not count. Then the portrait.
static void portrait(const char *dir, const char *name);
static bool focus_inter(const ht_font_t *f) {
    return f==&ht_lv_inter_20.base || f==&ht_lv_inter_25.base || f==&ht_lv_inter_med_26.base ||
           f==&ht_lv_inter_30.base || f==&ht_lv_inter_36.base || f==&ht_lv_inter_28.base || f==&ht_lv_inter_44.base ||
           f==&ht_lv_inter_bold_48.base || f==&ht_lv_inter_bold_30.base;
}
static void focus_only_inter(void) {
    for (int i = 0; i < scene.count; i++) {
        const ht_run_t *r = &scene.runs[i];
        if (!r->text[0]) continue;
        bool icon = (r->font == &ht_done_28 && !strcmp(r->text, HT_DONE)) ||
                    (r->font == &ht_lv_montserrat_14.base && !strcmp(r->text, HT_LV_BELL)) ||
                    (r->font == &ht_lv_montserrat_22.base && !strcmp(r->text, HT_LV_CROSS));
        bool art = r->font == &ht_wave || r->font == &ht_spark;
        assert(focus_inter(r->font) || icon || art);
        // The name and status arcs are Inter Medium 26; a Swarm face's chat, on the inner arc, is Inter 20.
        if (r->arc) assert(r->font == (r->arc == 3 ? &ht_lv_inter_20.base : &ht_lv_inter_med_26.base));
    }
}
// Every straight text run of a Focus page sits inside the glass (r 230 on its four corners) and a bracket
// control's label sits inside a rect that is tapped (the hit rects did not move with the font).
static void focus_inside(void);
static void portrait_focus(const char *dir, const char *name) {
    focus_only_inter();
    portrait(dir, name);
}
// The design export (mockup/focus_design.py): every run of the portrait as JSON beside it — kind, place, face,
// colours in panel order, text — and the touch targets, so a designer reads the exact numbers, not a guess.
static const char *spec_font(const ht_font_t *f) {
    static const struct { const ht_font_t *f; const char *name; } names[] = {
        {&ht_lv_inter_20.base,"inter_20"},{&ht_lv_inter_25.base,"inter_25"},{&ht_lv_inter_med_26.base,"inter_med_26"},
        {&ht_lv_inter_30.base,"inter_30"},{&ht_lv_inter_36.base,"inter_36"},
        {&ht_lv_inter_28.base,"inter_28"},{&ht_lv_inter_44.base,"inter_44"},{&ht_lv_inter_bold_48.base,"inter_bold_48"},{&ht_lv_inter_bold_30.base,"inter_bold_30"},
        {&ht_lv_montserrat_14.base,"montserrat_14"},
        {&ht_lv_montserrat_22.base,"montserrat_22"},{&ht_done_28,"done_28"},{&ht_wave,"wave"},{&ht_spark,"spark"},
        {&ht_mono_16,"mono_16"},{&ht_mono_20,"mono_20"},{&ht_mono_24,"mono_24"},{&ht_mono_28,"mono_28"}};
    for (unsigned i = 0; i < sizeof names / sizeof names[0]; i++) if (names[i].f == f) return names[i].name;
    return "other";
}
static void spec_string(FILE *fp, const char *t) {
    fputc('"', fp);
    for (; *t; t++) {
        unsigned char c = (unsigned char)*t;
        if (c == '"' || c == '\\') fprintf(fp, "\\%c", c);
        else if (c < 0x20) fprintf(fp, "\\u%04x", c);
        else fputc(c, fp);
    }
    fputc('"', fp);
}
static void portrait_spec(const char *dir, const char *name) {
    char path[1024]; snprintf(path, sizeof(path), "%s/%s.json", dir, name);
    FILE *fp = fopen(path, "wb"); assert(fp);
    fprintf(fp, "{\"background\":%u,\"runs\":[", scene.background);
    for (int i = 0; i < scene.count; i++) {
        const ht_run_t *r = &scene.runs[i];
        ht_rect_t b = ht_run_bounds(r);
        const char *kind = r->ring.set ? "ring" : r->sprite.width ? "sprite" : r->box.h ? "box" : r->arc ? "arc" : "text";
        fprintf(fp, "%s{\"kind\":\"%s\",\"x\":%d,\"y\":%d,\"w\":%d,\"bounds\":[%d,%d,%d,%d],\"fg\":%u,\"bg\":%u,\"font\":\"%s\",\"text\":",
                i ? "," : "", kind, r->x, r->y, r->w, b.x, b.y, b.w, b.h, r->fg, r->bg, spec_font(r->font));
        spec_string(fp, r->text);
        fprintf(fp, ",\"line\":%d,\"measure\":%d,\"arc\":%d,\"arc_mid\":%d,\"gained\":%d",
                r->font->height, r->text[0] && !r->box.h && !r->ring.set && !r->sprite.width ? ht_measure(r->font, r->text) : 0,
                r->arc, r->arc_mid, r->gained);
        if (r->box.h) fprintf(fp, ",\"box\":{\"h\":%u,\"radius\":%u,\"fill\":%u,\"border\":%u}", r->box.h, r->box.radius, r->box.fill, r->box.border);
        if (r->sprite.width) fprintf(fp, ",\"sprite\":{\"w\":%u,\"h\":%u,\"cell\":%u,\"cells\":%d,\"icon\":%d}",
                                     r->sprite.width, r->sprite.height, r->sprite.cell, r->sprite.cells != NULL, r->sprite.lvgl);
        if (r->ring.set) fprintf(fp, ",\"ring\":{\"cx16\":%d,\"cy16\":%d,\"r16\":%u,\"w16\":%u,\"colour\":%u,\"ux\":%d,\"uy\":%d,\"cosh\":%d}",
                                 r->ring.cx16, r->ring.cy16, r->ring.r16, r->ring.w16, r->ring.colour, r->ring.ux, r->ring.uy, r->ring.cosh);
        fputc('}', fp);
    }
    fprintf(fp, "],\"hits\":[");
    for (int i = 0; i < s.hit_count; i++)
        fprintf(fp, "%s{\"rect\":[%d,%d,%d,%d],\"action\":%d,\"enabled\":%d}", i ? "," : "",
                s.hits[i].rect.x, s.hits[i].rect.y, s.hits[i].rect.w, s.hits[i].rect.h, (int)s.hits[i].action, s.hits[i].enabled);
    fprintf(fp, "]}\n");
    fclose(fp);
}
static void portrait(const char *dir, const char *name) {
    if (!dir) return;
    char path[1024]; snprintf(path, sizeof(path), "%s/%s.ppm", dir, name);
    FILE *fp = fopen(path, "wb"); assert(fp);
    fprintf(fp, "P6\n466 466\n255\n");
    uint16_t row[466];
    for (int y=0; y<466; y++) {
        ht_raster(&scene, (ht_rect_t){0,y,466,1}, row);
        for (int x=0; x<466; x++) {
            uint16_t c = (uint16_t)((row[x] >> 8) | (row[x] << 8));
            unsigned char rgb[3] = {(unsigned char)(((c>>11)&31)*255/31),
                (unsigned char)(((c>>5)&63)*255/63),(unsigned char)((c&31)*255/31)};
            if ((x-233)*(x-233)+(y-233)*(y-233)>233*233) memset(rgb, 0, 3);
            fwrite(rgb, 1, 3, fp);
        }
    }
    fclose(fp);
    portrait_spec(dir, name);
}
static void focus_inside(void) {
    for (int i = 0; i < scene.count; i++) {
        const ht_run_t *r = &scene.runs[i];
        if (!r->text[0] || r->arc || r->box.h || r->sprite.width || r->font == &ht_wave || r->font == &ht_spark) continue;
        int w = ht_measure(r->font, r->text), h = r->font->height, top = r->y;
        assert(w <= r->w);
        // A clipped run (the needs page's scrolled lines) shows only its rows inside the clip.
        if (r->clip.y1 > r->clip.y0) {
            ht_rect_t b = ht_run_bounds(r);
            if (!b.h) continue;
            top = b.y; h = b.h;
        }
        for (int k = 0; k < 4; k++) {
            int x = r->x + (k & 1 ? w : 0) - 233, y = top + (k & 2 ? h : 0) - 233;
            assert(x * x + y * y <= 230 * 230);
        }
        if (r->text[0] == '[') {
            bool tapped = false;
            for (int k = 0; k < s.hit_count; k++) {
                ht_rect_t q = s.hits[k].rect;
                tapped |= r->x >= q.x && r->x + w <= q.x + q.w && r->y >= q.y && r->y + h <= q.y + q.h;
            }
            assert(tapped);
        }
    }
}
// One Focus page: Inter only, inside the glass, then its picture.
#define FOCUS_PAGE(name) do { scene_take(); focus_only_inter(); focus_inside(); portrait(dir, name); } while (0)
static void carry_return_setup(bool with_text) {
    reset();
    assert(ht_visit_latest(&visit,"reading-return","a",100,visit_emit,NULL));
    assert(ht_visit_reply(&visit,visit.id,visit.request,true,"Your reading"));
    if(with_text) {
        ht_carry_open(&carry,"carried-passage","a","pick-test",1,200,carry_emit,NULL);
        assert(ht_carry_reply(&carry,carry.id,carry.request,true,"Research helper","Keep this paragraph",3,300000,NULL,250));
    }
    scene_take();
}
static bool result_visible(void) {
    // Focus draws a finished result as a recap card (#1c1e26); with no result the card is an invisible placeholder.
    for (int i=0;i<scene.count;i++) if (scene.runs[i].box.h>4 && scene.runs[i].box.fill==ht_rgb(0x1c1e26)) return true;
    return false;
}static void recap_checks(const char *dir) {
    // The live row has always received the 1,024-byte memory record's prefix.
    // Exercise actual production capacities before/after removing unused tail
    // storage, and preserve all fields through full-roster permutations.
    static char complete[8193];
    static const size_t lengths[] = {0, 1, 239, 1023, 1024, 4095, 8192};
    for (unsigned sample=0; sample<sizeof lengths/sizeof lengths[0]; sample++) {
        reset();
        size_t len=lengths[sample];
        for (size_t i=0;i<len;i++) complete[i]=(char)('a'+i%26);
        complete[len]=0;
        ui_project_emit("a","session-a","summary",complete,"Visible recap.");
        const char *want=len?complete:"Visible recap.";
        size_t kept=strlen(want);
        if (kept>=sizeof s.memory[0].full) kept=sizeof s.memory[0].full-1;
        assert(strlen(s.agents[0].full)==kept && !memcmp(s.agents[0].full,want,kept));
        assert(!strcmp(s.agents[0].preview,"Visible recap."));
    }
    reset(); ui_project_clear_all();
    char ids[MAX_PROJECTS][ID_MAX]; const char *order[MAX_PROJECTS];
    for (int i=0;i<MAX_PROJECTS;i++) {
        snprintf(ids[i],sizeof ids[i],"pane-%d",i);
        ui_project_set_name(ids[i],ids[i]);
        ui_project_emit(ids[i],ids[i],"summary",ids[i],ids[i]);
    }
    s.active=MAX_PROJECTS/2;
    for (int pass=0;pass<64;pass++) {
        for (int i=0;i<MAX_PROJECTS;i++) order[i]=ids[(MAX_PROJECTS-1-i+pass)%MAX_PROJECTS];
        ui_project_apply_order(order,MAX_PROJECTS);
        assert(!strcmp(s.agents[s.active].id,ids[MAX_PROJECTS/2]));
        for (int i=0;i<MAX_PROJECTS;i++) {
            assert(!strcmp(s.agents[i].id,order[i]));
            assert(!strcmp(s.agents[i].name,order[i]));
            assert(!strcmp(s.agents[i].full,order[i]));
            assert(!strcmp(s.agents[i].preview,order[i]));
        }
    }
    printf("roster storage: sizeof(agent_t)=%zu; full=%zu; exact result prefixes and 64 full-roster permutations PASS\n", sizeof(agent_t),sizeof s.agents[0].full);
    reset();
    char preview[32];
    activity_text(preview,sizeof preview,"Wandering..."); assert(!strcmp(preview,"Wandering"));
    activity_text(preview,sizeof preview,"Coalescing\xe2\x80\xa6"); assert(!strcmp(preview,"Coalescing"));
    activity_text(preview,sizeof preview,"Working"); assert(!strcmp(preview,"Working"));
    activity_text(preview,sizeof preview,"A...B"); assert(!strcmp(preview,"A...B"));
    activity_text(preview,sizeof preview,"  Working ... \n"); assert(!strcmp(preview,"Working"));
    activity_text(preview,sizeof preview,"\tMessages to be submitted after "); assert(!strcmp(preview,"Messages to be submitted after"));
    recap_preview(preview,sizeof preview," \nFixed\t the\r\nparser.  ");
    assert(!strcmp(preview,"Fixed the parser."));
    recap_preview(preview,5,"caf\xc3\xa9"); assert(!strcmp(preview,"caf"));
    recap_preview(preview,6,"caf\xc3\xa9"); assert(!strcmp(preview,"caf\xc3\xa9"));
    recap_preview(preview,sizeof preview," \t\r\n"); assert(!preview[0]);
    recap_preview(preview,sizeof preview,"bad\xe2"); assert(!strcmp(preview,"bad?"));
    recap_preview(preview,1,"x"); assert(!preview[0]);
    recap_preview(preview,sizeof preview,"Details continue\xe2\x80\xa6"); assert(!strcmp(preview,"Details continue +"));
    recap_preview(preview,sizeof preview,"Details continue+"); assert(!strcmp(preview,"Details continue +"));
    recap_preview(preview,sizeof preview,"Details continue +"); assert(!strcmp(preview,"Details continue +"));
    recap_preview(preview,sizeof preview,"Written in C++"); assert(!strcmp(preview,"Written in C++"));
    recap_preview(preview,sizeof preview,"Wait... then proceed."); assert(!strcmp(preview,"Wait... then proceed."));

    reset();
    ui_project_emit("a","session-a","summary","It isn't external. That is the branch name.","It isn't external.");
    scene_take(); portrait(dir,"complete-sentence");
    ui_project_emit("a","session-a","summary","Yes. The fix is installed.","Yes. The fix is installed.");
    scene_take(); portrait(dir,"acknowledgment-explanation");
    ui_project_emit("a","session-a","summary","Yes. The fix is installed and the device has reconnected successfully to the desktop application.","Yes. The fix is installed and the device has reconnected successfully to the+");
    scene_take(); portrait(dir,"continued-sentence");
    ui_project_emit("a","session-a","summary","Fixed the parser. All tests pass. Voice input now sends to the selected agent. More details follow.","Fixed the parser. All tests pass. Voice input now sends to the selected agent.");
    scene_take(); portrait(dir,"three-sentences");
    const char *long_result="The update is installed. Voice input sends to the selected agent. The summary has more room, the octopus is larger, and unread messages open from the bottom edge of the screen.";
    assert(strlen(long_result)>160);
    ui_project_emit("a","session-a","summary",long_result,long_result);
    scene_take(); portrait(dir,"long-reading");
    assert(!strcmp(s.agents[0].full,long_result));
    ui_notify_task_done("b","Other pane","M2","The checks passed.");
    scene_take(); portrait(dir,"long-reading-inbox");
    ui_project_emit("a","session-a","summary","\xe2\x80\x9cReady\xe2\x80\x9d \xe2\x80\x94 don\xe2\x80\x99t change the \xe2\x80\x9c" "cache\xe2\x80\x9d.","\xe2\x80\x9cReady\xe2\x80\x9d \xe2\x80\x94 don\xe2\x80\x99t change the \xe2\x80\x9c" "cache\xe2\x80\x9d.");
    scene_take(); portrait(dir,"punctuation");
    const char *growth="Egg → developing cracks → hatch → baby Tim → growing Tim → adult Tim.";
    ui_project_emit("a","session-a","summary",growth,growth);
    scene_take(); portrait(dir,"growth-arrows");

    reset();
    ui_project_emit("a","session-a","processing",NULL,NULL);
    ui_project_emit("a","session-a","summary","Full explanation in the reader.","Fixed the parser. All tests pass.");
    scene_take(); assert(result_visible()); portrait(dir,"completed");
    assert(!strcmp(s.agents[0].preview,"Fixed the parser. All tests pass."));
    assert(!strcmp(s.agents[0].full,"Full explanation in the reader."));
    surface_tick(60000); scene_take(); assert(result_visible()); // no timed dismissal
    ui_project_emit("b","session-b","summary","Another agent's result.","Updated the website.");
    scene_take(); assert(result_visible() && s.active==0);
    bool recipient_above=false;
    for(int i=0;i<scene.count;i++) {
        const ht_run_t *r=&scene.runs[i];
        if(!strcmp(r->text,"Deploy latest firmware")) {
            assert(r->arc==1);
            recipient_above=true;
        }
    }
    assert(recipient_above);
    tap(61000,233,310); // The same central tap starts voice over a summary.
    assert(!desktop_opens && starts==1 && s.view==VOICE && !result_visible());
    scene_take(); portrait(dir,"summary-listening");
    dispatch((action_t){.kind=A_VOICE_ABORT}); scene_take(); assert(result_visible());
    ui_project_restore_event("a","summary","Full explanation in the reader.","Fixed the parser. All tests pass.");
    scene_take(); assert(result_visible()); // Recording never dismisses the result.
    ui_project_emit("a","session-a","summary","Full explanation in the reader.","Fixed the parser. All tests pass.");
    scene_take(); assert(result_visible());
    tap(61600,233,150); // The small portrait has its own target above the summary.
    assert(starts==2 && !strcmp(target,"a") && s.view==VOICE && !result_visible());
    portrait(dir,"completed-listening");
    tap(62600,233,220); assert(stops==1);
    dispatch((action_t){.kind=A_VOICE_ABORT}); scene_take(); assert(result_visible());
    ui_project_emit("a","session-a","processing",NULL,NULL);
    scene_take(); assert(!result_visible()); portrait(dir,"next-turn");
    ui_project_restore_event("a","summary","Old restored answer.","Old restored recap.");
    scene_take(); assert(!result_visible() && s.agents[0].busy);
    assert(!strcmp(s.agents[0].preview,"Fixed the parser. All tests pass."));
    ui_project_emit("a","session-a","done",NULL,NULL);
    scene_take(); assert(!result_visible()); // Done alone cannot resurrect the previous turn.
    ui_project_restore_event("a","summary","Fixed the parser. All tests pass.","Fixed the parser. All tests pass.");
    scene_take(); assert(!result_visible());
    ui_project_emit("a","session-a","summary","Patched the voice handler.","Patched the voice handler.");
    scene_take(); assert(result_visible());
    s.notice[0]=(cable_notif_t){.agent_id="elsewhere",.question=true,.read_on_dial=true};
    s.notice_count=1; scene_take(); assert(result_visible()); portrait(dir,"completed-attention");
    s.notice_count=0; s.connected=false; scene_take(); assert(!result_visible());
    s.connected=true; s.loading=true; scene_take(); assert(!result_visible());
    s.loading=false; s.nap=true; scene_take(); assert(!result_visible());
    s.nap=false; carry.active=true; scene_take(); assert(!result_visible());
    carry.active=false; scene_take(); assert(result_visible());
    // Scrolling and switching work across the smaller portrait and outcome.
    habitat_touch(true,233,310,63000); habitat_touch(true,233,250,63050);
    habitat_touch(false,233,250,63100); assert(moves && starts==2);
    s.coasting=false; s.coast_until=0;
    habitat_touch(true,320,220,64000); habitat_touch(false,150,220,64120);
    scene_take(); assert(switches==1 && s.active==1 && result_visible());
    assert(!strcmp(s.agents[1].preview,"Updated the website."));
    ui_project_clear_event("b"); scene_take(); assert(!result_visible());
    ui_project_restore_event("b","summary","Cached completion.","Cached completion.");
    scene_take(); assert(result_visible());
    ui_project_emit("b",NULL,"summary"," \n",NULL); scene_take(); assert(result_visible());
    // A recap gesture remains pinned and cannot open a different pane on release.
    reset(); ui_project_emit("a","session-a","summary","Fixed.","Fixed."); scene_take();
    habitat_touch(true,233,285,65000); s.active=1; input_cancel();
    habitat_touch(false,233,285,65100); assert(!desktop_opens && !starts);
    // Reading motion still scrolls; returning to its origin never opens or talks.
    reset(); ui_project_emit("a","session-a","summary","Fixed.","Fixed."); scene_take();
    habitat_touch(true,233,285,66000); habitat_touch(true,233,225,66040);
    habitat_touch(true,233,285,66080); habitat_touch(false,233,285,66120);
    assert(moves && !desktop_opens && !starts);
    reset();
}
static void notice_checks(const char *dir) {
    // Opening a finished-turn card leaves that turn's recap on the agent face,
    // so the tap lands on the answer and not on the resting face. Exercise
    // either receipt order, panes outside the current roster, and a
    // notification restored before that pane's result history has arrived.
    for(int off_tab=0;off_tab<2;off_tab++) for(int cached=0;cached<2;cached++)
    for(int seen_first=0;seen_first<2;seen_first++) {
        reset();
        const char *id=off_tab ? "outside" : "a";
        const char *result="The build is installed. All checks passed.";
        if(cached) ui_project_emit(id,"session","summary",result,result);
        ui_notify_task_done(id,"Build","M2",result);
        ui_notify_task_done("b","Another pane","M2","The website is ready.");
        ui_notif_open(); s.offset=1; scene_take();
        tap(1000,233,340);
        assert(desktop_opens==1 && !strcmp(opened_agent,id));
        assert(s.notice_count==2 && s.view==INBOX); // wait for host acknowledgement
        ui_apply_pending_focus();
        assert(s.view==INBOX); // a periodic roster refresh is not an open receipt
        if(seen_first) ui_notif_seen(id);
        else ui_focus_project(id);
        if(off_tab) {
            assert(find(id)<0); // opening never fabricates a local roster row
            ui_project_set_name(id,"Build");
            ui_apply_pending_focus();
        }
        if(seen_first) ui_focus_project(id);
        else ui_notif_seen(id);
        scene_take();
        assert(active() && !strcmp(active()->id,id) && s.view==HOME);
        // With no result yet there is no recap to show; a cached one is on the face.
        assert(s.notice_count==1 && result_visible()==cached && !starts && !question_sends);
        // History that arrives later fills the reader and shows its recap.
        ui_project_restore_event(id,"summary",result,result);
        scene_take(); assert(result_visible() && !strcmp(active()->full,result));
        ui_project_remove(id); ui_project_set_name(id,"Build"); ui_focus_project(id);
        ui_project_restore_event(id,"summary",result,result);
        scene_take(); assert(result_visible());
        if(!off_tab && cached && !seen_first) portrait(dir,"notification-opened");
        ui_project_emit(id,"session","processing","Working",NULL);
        ui_project_emit(id,"session","done",NULL,NULL);
        ui_project_emit(id,"session","summary","The next change is ready.","The next change is ready.");
        scene_take(); assert(result_visible());
    }
    // A refused local queue keeps the result/card available; viewing still clears its bell count.
    reset();
    ui_project_emit("a","session","summary","The build is ready.","The build is ready.");
    ui_notify_task_done("a","Build","M2","The build is ready.");
    ui_notif_open(); congestion=true;
    dispatch((action_t){.kind=A_NOTICE,.id="a"});
    assert(!desktop_opens && !s.pending_focus[0] && !s.opening_notice[0] && s.notice_count==1);
    assert(s.agents[0].recap_ready);
    // Reading a question is never an approval or a completed-result dismissal.
    reset();
    ui_project_emit("a","session","summary","The previous build is ready.","The previous build is ready.");
    cable_notif_t pending_question={.agent_id="a",.name="Build",.question=true,
        .summary="May I deploy this build?"};
    ui_notif_replace(&pending_question,1); ui_notif_open();
    dispatch((action_t){.kind=A_NOTICE,.id="a"}); ui_notif_seen("a");
    assert(desktop_opens==1 && !question_sends && s.notice_count==1);
    assert(s.agents[0].recap_ready);
    // Desktop navigation without an Open gesture changes the recipient, but
    // keeps the inbox on the card being read, including an off-tab focus.
    reset();
    ui_notify_task_done("a","Build","M2","The build is installed.");
    ui_notify_task_done("b","Website","M2","The site is deployed.");
    ui_notif_open();
    ui_focus_project("outside"); ui_project_set_name("outside","Other tab");
    ui_apply_pending_focus(); assert(s.view==INBOX && s.notice_count==2);
    // Back cancels the pending inbox landing, even if a delayed receipt arrives
    // after the user has reopened the inbox to read another message.
    reset();
    ui_notify_task_done("a","Build","M2","The build is installed.");
    ui_notify_task_done("b","Website","M2","The site is deployed.");
    ui_notif_open(); dispatch((action_t){.kind=A_NOTICE,.id="a"});
    view(HOME); assert(!s.opening_notice[0]);
    ui_notif_open(); ui_focus_project("a"); assert(s.view==INBOX);
    const char *recaps[]={
        "It isn't external.",
        "Yes. The fix is installed.",
        "Fixed the parser. All tests pass. Voice input now sends to the selected agent.",
        "Yes. The fix is installed and the device has reconnected successfully to the +",
        "A much longer recap from an older host needs to fit three rows, with the same continuation as the home result.",
        "“Yes” means “go”; “no” means “stop”. Keep “A”, “B”, “C”, “D”, “E”, “F”.",
        "All three dials are working now: Tim, Tux seed 1363, and the production UI.",
        "Harness Pro board support: committed by 0xdiego25, commit",
        "Fixed and merged into main: PR #436. All 62 relevant tests and static analysis passed.",
        "Swipes need about ⅓ the previous travel.",
        "Fixed: 1⅓ seconds → ½ second; x ≠ y. Tests ✅"
    };
    for(unsigned i=0;i<sizeof recaps/sizeof recaps[0];i++) {
        reset();
        ui_project_emit("a","session-a","summary",recaps[i],recaps[i]);
        scene_take();
        for(int j=0;j<scene.count;j++) {
            const ht_run_t *r=&scene.runs[j];
            assert(r->font!=&ht_open_20);
        }
        if(i==6) portrait(dir,"photo-summary-dials");
        if(i==7) portrait(dir,"photo-summary-board");
        if(i==8) {
            strcpy(active()->name,"Investigate firmware harness");
            scene_take(); portrait(dir,"photo-summary-spacing");
        }
        if(i>=9) {
            assert(!strcmp(active()->preview,recaps[i])); // wire/source stays original UTF-8
            portrait(dir,i==9?"summary-fraction":"summary-symbols");
        }
        // Notifications may name a pane outside the device's current tab.
        ui_notify_task_done("off-tab","Other pane","Another Mac",recaps[i]);
        ui_notif_open(); scene_take();
        // The inbox keeps its own reading layout and the same source message.
        assert(!strcmp(s.notice[0].summary,s.agents[0].preview));
        assert(s.view==INBOX && s.notice_count==1 && !desktop_opens && !starts);
        if(i==2) portrait(dir,"notification-preview");
        if(i==1) portrait(dir,"notification-short");
        if(i==3) portrait(dir,"notification-clipped");
        if(i==5) { assert(strlen(recaps[i])>100); portrait(dir,"notification-punctuation"); }
        if(i>=9) portrait(dir,i==9?"notification-fraction":"notification-symbols");
        tap(1000,233,340);
        assert(desktop_opens==1 && !strcmp(opened_agent,"off-tab") && !starts);
        assert(s.notice_count==1); // Opening is reconciled by the host's seen event.
    }
    reset();
    ui_notify_task_done("a","Deploy latest firmware","M2","Yes. The fix is installed.");
    ui_notify_task_done("b","Website","M2","The new page is live.");
    ui_notif_open(); scene_take(); portrait(dir,"notification-multiple");
    habitat_touch(true,300,260,2000); habitat_touch(true,170,260,2060);
    habitat_touch(false,170,260,2120); scene_take();
    assert(s.offset==1 && s.notice_count==2 && !desktop_opens && !starts);
    reset();
    cable_notif_t question={.agent_id="off-tab",.name="Release",.question=true,
        .summary="Should I deploy this build to staging?"};
    ui_notif_replace(&question,1); ui_notif_open(); scene_take();
    bool question_shown=false;
    for(int i=0;i<scene.count;i++) if(strstr(scene.runs[i].text,"Should I deploy"))question_shown=true;
    assert(question_shown && s.notice_count==1 && !question_sends);
    portrait(dir,"notification-question");
    s.connected=false; scene_take(); assert(!action_enabled(A_NOTICE));
    portrait(dir,"inbox-offline");
    tap(3500,233,260); assert(s.view==INBOX && !desktop_opens && !question_sends && !starts);
    s.connected=true; ui_notif_open(); scene_take();
    habitat_touch(true,233,260,3900); scene_take(); portrait(dir,"inbox-open-pressed");
    habitat_touch(false,233,260,3975); scene_take();
    assert(desktop_opens==1 && !strcmp(opened_agent,"off-tab") && !starts);
    reset(); ui_notify_task_done("a","No saved recap","M2",NULL); ui_notif_open(); scene_take();
    portrait(dir,"notification-missing");
    reset();
}
static uint32_t soak_random(uint32_t *state) {
    *state ^= *state << 13; *state ^= *state >> 17; *state ^= *state << 5;
    return *state;
}
static void pane_notification_soak(void) {
    // Long mixed histories exercise cache eviction and list reconciliation,
    // including contacts held across host updates and both 32-bit wraps.
    // Everything uses local production handlers; no desktop or audio I/O.
    reset(); s.memory_serial=UINT32_MAX-100;
    uint32_t seed=0x48a6197u; fake_ms=UINT32_MAX-300000;
    unsigned operations[12]={0},contacts=0,rasters=0;
    static uint16_t pixels[HT_WIDTH*HT_HEIGHT];
    for(unsigned step=0;step<200000;step++) {
        uint32_t r=soak_random(&seed);
        char id[ID_MAX],name[80],result[260];
        snprintf(id,sizeof id,"soak-%03u",(r>>8)%256);
        snprintf(name,sizeof name,"Pane %u / turn %u",(r>>8)%256,step);
        snprintf(result,sizeof result,"Turn %u is complete. The parser handles the next result after a notification has been opened.",step);
        fake_ms+=17;
        bool held=s.view==INBOX && s.notice_count && (r&31)==0;
        if(held) { scene_take(); habitat_touch(true,233,250,fake_ms); contacts++; }
        unsigned op=r%12; operations[op]++;
        switch(op) {
        case 0: ui_project_set_name(id,name); break;
        case 1: ui_project_remove(id); break;
        case 2: ui_project_emit(id,"soak-session","processing","Working",NULL); break;
        case 3: ui_project_emit(id,"soak-session","summary",result,result); break;
        case 4: ui_project_restore_event(id,"summary",result,result); break;
        case 5: ui_notify_task_done(id,name,"M2",result); break;
        case 6: ui_notif_seen(id); break;
        case 7: ui_notif_open(); break;
        case 8: ui_focus_project(id); ui_apply_pending_focus(); break;
        case 9: {
            cable_notif_t rows[NOTICES]={0};
            int count=(r>>16)%(NOTICES+1);
            for(int i=0;i<count;i++) {
                snprintf(rows[i].agent_id,sizeof rows[i].agent_id,"soak-%03u",((r>>8)+i)%256);
                COPY(rows[i].name,name); COPY(rows[i].summary,result);
                rows[i].question=(i%5)==0;
            }
            ui_notif_replace(rows,count); break;
        }
        case 10:
            if(s.view==INBOX && s.notice_count) {
                action_t a={.kind=A_NOTICE}; COPY(a.id,s.notice[s.offset].agent_id);
                congestion=(r&256)!=0; dispatch(a); congestion=false;
            }
            break;
        case 11:
            if(r&256) view(HOME);
            else ui_project_clear_all();
            break;
        }
        if(held) habitat_touch(false,233,250,fake_ms+75);
        assert(s.count>=0 && s.count<=MAX_PROJECTS);
        assert(s.active>=-1 && s.active<s.count);
        assert(s.notice_count>=0 && s.notice_count<=NOTICES);
        if(s.view==INBOX) assert(s.notice_count && s.offset>=0 && s.offset<s.notice_count);
        for(int i=0;i<s.notice_count;i++) {
            assert(s.notice[i].agent_id[0] && memchr(s.notice[i].agent_id,0,ID_MAX));
            assert(memchr(s.notice[i].summary,0,sizeof s.notice[i].summary));
            // One row per agent and kind: an agent's news sits beside its open question.
            for(int j=0;j<i;j++)
                assert(strcmp(s.notice[i].agent_id,s.notice[j].agent_id) || s.notice[i].question!=s.notice[j].question);
        }
        if((step&255)==0) {
            for(int i=0;i<PANE_MEMORY_MAX;i++) {
                const pane_memory_t *m=&s.memory[i];
                assert(memchr(m->id,0,sizeof m->id));
                assert(memchr(m->preview,0,sizeof m->preview));
                assert(memchr(m->full,0,sizeof m->full));
                if(m->id[0]) for(int j=0;j<i;j++) assert(strcmp(m->id,s.memory[j].id));
            }
            scene_take(); assert(scene.count<=HT_RUNS && s.hit_count<=24);
        }
        if((step&4095)==0) {
            ht_raster(&scene,(ht_rect_t){0,0,HT_WIDTH,HT_HEIGHT},pixels); rasters++;
        }
        assert(!starts && !question_sends); // inbox activity cannot start a mic/answer
    }
    for(unsigned i=0;i<12;i++) assert(operations[i]>10000);
    assert(contacts>100);
    printf("Pane/inbox soak: 200000 mixed updates, 256 identities, %u held contacts, %u full rasters, cache/time wraps; bounds/identity/modal invariants PASS\n",contacts,rasters);
    reset();
}
static void pane_memory_checks(const char *dir) {
    // The reported failure: leave mobile's tab, receive its completion while
    // absent, then return without any history replay from the bridge.
    reset();
    ui_project_emit("a","mobile-session","processing","Coalescing...",NULL);
    ui_project_remove("a"); assert(find("a")==-1);
    ui_project_emit("a","mobile-session","done",NULL,NULL);
    ui_project_emit("a","mobile-session","summary","The mobile build is installed. All checks passed.","The mobile build is installed. All checks passed.");
    assert(find("a")==-1 && !starts && !desktop_opens); // background data never adds a visible pane
    ui_project_set_name("a","Mobile app build and deploy"); s.active=find("a"); scene_take();
    assert(result_visible() && !active()->busy && !strcmp(active()->preview,"The mobile build is installed. All checks passed."));
    portrait(dir,"mobile-restored");
    ui_project_remove("a"); ui_project_set_name("a","Mobile app build and deploy");
    s.active=find("a"); scene_take(); assert(result_visible());
    // Starting the next turn returns to the large companion and hides old prose.
    ui_project_emit("a","mobile-session","processing","Coalescing...",NULL); scene_take();
    assert(!result_visible() && active()->busy && !strcmp(active()->tool,"Coalescing"));
    bool caption=false;
    for(int i=0;i<scene.count;i++) if(!strcmp(scene.runs[i].text,"Last result"))caption=true;
    assert(!caption); portrait(dir,"mobile-working");
    s.notice_count=2; scene_take(); portrait(dir,"working-notifications-activity");
    fake_ms+=3400; surface_tick(fake_ms); scene_take();
    s.notice_count=0;
    scene_take();
    ui_project_emit("a",NULL,"processing","Processing",NULL);
    assert(!strcmp(active()->tool,"Coalescing")); // heartbeat never flashes a replacement label

    ui_project_remove("a"); ui_project_emit("a","mobile-session","activity","Summarizing...",NULL);
    ui_project_set_name("a","Mobile app build and deploy"); s.active=find("a"); scene_take();
    assert(!result_visible() && active()->busy && !strcmp(active()->tool,"Summarizing"));
    ui_project_restore_event("a","summary","An older result.","An older result.");
    assert(!strcmp(active()->preview,"The mobile build is installed. All checks passed."));
    ui_project_emit("a","mobile-session","done",NULL,NULL); scene_take(); assert(!result_visible());
    ui_project_emit("a","mobile-session","summary","The next build is installed.","The next build is installed.");
    assert(!strcmp(active()->preview,"The next build is installed."));
    scene_take(); assert(result_visible() && !active()->busy); portrait(dir,"next-result");
    // History arriving before the roster is safe too, without a notification.
    ui_project_clear_all(); ui_project_restore_event("history","summary","Saved result.","Saved result.");
    assert(!s.count && !s.notice_count);
    ui_project_set_name("history","History"); s.active=find("history"); scene_take(); assert(result_visible());
    ui_project_clear_event("history"); ui_project_remove("history"); ui_project_set_name("history","History");
    s.active=find("history"); scene_take(); assert(!result_visible());
    // Bounded cache: current panes stay pinned; old off-tab slots are evicted.
    reset(); ui_project_emit("a",NULL,"summary","Pinned.","Pinned.");
    ui_project_emit("b",NULL,"summary","Also pinned.","Also pinned.");
    for(int i=0;i<PANE_MEMORY_MAX+40;i++) {
        char id[64]; snprintf(id,sizeof id,"background-%d",i);
        ui_project_emit(id,NULL,"summary","Background result.","Background result.");
    }
    assert(pane_memory("a",false) && pane_memory("b",false) && !pane_memory("background-0",false));
    ui_project_remove("a"); ui_project_set_name("a","Pinned"); s.active=find("a"); scene_take();
    assert(result_visible() && !strcmp(active()->preview,"Pinned."));
    s.memory_serial=UINT32_MAX;
    ui_project_emit("wrap",NULL,"summary","Wrap-safe.","Wrap-safe.");
    assert(pane_memory("wrap",false) && pane_memory("b",false));
    reset(); ui_project_emit("a",NULL,"processing","",NULL); scene_take();
    assert(!active()->tool[0] && !result_visible());
    assert(title_is("Deploy latest firmware") && status_is(""));
    fake_ms+=3400; surface_tick(fake_ms); scene_take();
    portrait(dir,"working-without-footer");
    s.straight_title=true; scene_take();
    s.straight_title=false;
    ui_project_emit("a",NULL,"activity","Coalescing...",NULL); scene_take();
    // A native footer disappearing must not erase the known busy state.
    ui_project_emit("a",NULL,"activity","",NULL); scene_take();
    assert(!active()->tool[0]);
    s.notice_count=2; scene_take();
    s.notice_count=0; ui_project_emit("a",NULL,"done",NULL,NULL); scene_take();
    assert(!active()->busy && !title_is("Working"));
    // A late activity read cannot bring the completed status back.
    ui_project_emit("a",NULL,"activity","Coalescing",NULL); scene_take();
    assert(!title_is("Working") && !title_is("Coalescing"));
    ui_project_emit("a",NULL,"processing","Processing",NULL); scene_take();
    fake_ms+=3400; surface_tick(fake_ms); scene_take();
    assert(!active()->tool[0]);
    s.nap=true; scene_take(); assert(!title_is("Working")); s.nap=false;
    s.connected=false; scene_take(); assert(scene.count==1 && !strcmp(scene.runs[0].text,"Harness")); s.connected=true;
    ui_project_emit("a",NULL,"activity","Working",NULL);
    strcpy(active()->name,"hn"); scene_take(); portrait(dir,"short-name-working");
    strcpy(active()->name,"firmware v2");
    strcpy(active()->tool,"Messages to be submitted after");
    scene_take(); portrait(dir,"photo-long-status");
    strcpy(active()->tool,"Working");
    fake_ms=0; scene_take();
    for (int frame=0;frame<32;frame++) {
        fake_ms=3240+frame*64; surface_tick(fake_ms); scene_take();
        // The home face never shimmers (the old caption rotation that drove it went with the other characters; only the
        // voice screen's lower arc sweeps, see the voice checks).
        for(int i=0;i<scene.count;i++) assert(!scene.runs[i].shimmer);
        char label[40]; snprintf(label,sizeof label,"working-steady-%02d",frame); portrait(dir,label);
    }
    s.quiet=true; surface_tick(fake_ms); scene_take();
    for(int i=0;i<scene.count;i++) assert(!scene.runs[i].shimmer);
    s.quiet=false;
    ui_project_remove("a"); pane_memory_t *m=pane_memory("a",false); assert(m);
    m->last_busy=ms()-26000; ui_project_set_name("a","Expired busy");
    assert(!s.agents[find("a")].busy); scene_take(); assert(!title_is("Working"));
    reset(); strcpy(active()->name,"Mobile app build and deploy");
    ui_project_emit("a",NULL,"processing","Coalescing",NULL); scene_take();
    tap(2000,233,41); assert(s.view==AGENTS && !starts); // top caption always picks panes
    reset(); ui_project_emit("a",NULL,"summary","The result is ready.","The result is ready.");
    scene_take(); tap(3000,233,280); scene_take(); assert(!result_visible() && !desktop_opens && starts==1);
    dispatch((action_t){.kind=A_VOICE_ABORT}); scene_take(); assert(result_visible());
    ui_project_remove("a"); ui_project_set_name("a","Return to pane"); s.active=find("a");
    ui_project_restore_event("a","summary","The result is ready.","The result is ready.");
    ui_project_emit("a",NULL,"processing","Processing",NULL);
    scene_take(); assert(!result_visible());
    ui_project_emit("a",NULL,"summary","A new result is ready.","A new result is ready.");
    scene_take(); assert(result_visible());
    printf("pane memory: PASS (off-tab completion, returning panes, late restores, live activity, alternating work/results, 128-slot bound); %zu bytes\n",sizeof s.memory);
    reset();
}
// What one home face is: its picture, its targets, and what it leaves for the next one.
static void home_is_today(void) {
    static __typeof__(s) before, drawn;
    static ht_scene_t was;
    static uint16_t now[HT_WIDTH*HT_HEIGHT], then[HT_WIDTH*HT_HEIGHT];
    s.hit_count=0; memcpy(&before,&s,sizeof s);
    ht_scene_clear(&scene,BG); render_home(&scene); memcpy(&drawn,&s,sizeof s);
    memcpy(&s,&before,sizeof s); ht_scene_clear(&was,BG); today_home(&was);
    assert(scene.count==was.count && drawn.hit_count==s.hit_count && character_mood()==today_mood());
    ht_raster(&scene,(ht_rect_t){0,0,HT_WIDTH,HT_HEIGHT},now); ht_raster(&was,(ht_rect_t){0,0,HT_WIDTH,HT_HEIGHT},then);
    assert(!memcmp(now,then,sizeof now));
    for(int i=0;i<s.hit_count;i++) {
        const hit_t *a=&drawn.hits[i],*b=&s.hits[i];
        assert(a->rect.x==b->rect.x && a->rect.y==b->rect.y && a->rect.w==b->rect.w && a->rect.h==b->rect.h);
        assert(a->action==b->action && a->value==b->value && a->enabled==b->enabled);
    }
    assert(drawn.pet_next_ms==s.pet_next_ms && drawn.timer_at==s.timer_at);
}
static ht_need_t need(const char *id, const char *agent, const char *text, bool ring) {
    ht_need_t row={.kind=HT_NEED_CARD,.act=HT_NEED_VOICE,.ring=ring};
    COPY(row.id,id); COPY(row.agent,agent); COPY(row.text,text);
    return row;
}
static bool drawn_anywhere(const char *words) {
    for(int i=0;i<scene.count;i++) if(strstr(scene.runs[i].text,words)) return true;
    return false;
}
// A dial whose daemon says no `needs` draws what it drew before there were any, pixel for pixel: every mix of rows and
// of what the face is busy with, on a dial that never had a needs row and on one whose rows went with their session.
static void needs_none_checks(void) {
    unsigned faces=0;
    for(int had=0;had<2;had++) for(int rows=0;rows<8;rows++) for(int face=0;face<12;face++) {
        reset(); fake_ms=50000;
        if(had) {
            ht_need_t gone[2]={need("0000000a","a","Which one?",true),need("0000000b","b","And here?",true)};
            ui_needs_replace(gone,2,2); ui_needs_forget();
        }
        cable_notif_t list[4]={
            {.agent_id="a",.name="Build",.summary="The build passed."},
            {.agent_id="b",.name="Site",.summary="The site is up."},
            {.agent_id="a",.name="Build",.summary="Deploy to staging?",.question=true},
            {.agent_id="b",.name="Site",.summary="Which theme?",.question=true}};
        static const uint8_t mix[8]={0,1,2,4,8,6,15,3};   // a bit a row of `list`
        cable_notif_t sent[4]; int count=0;
        for(int i=0;i<4;i++) if(mix[rows]>>i&1) sent[count++]=list[i];
        ui_notif_replace(sent,count);
        if(rows==7) for(int i=0;i<s.notice_count;i++) s.notice[i].read_on_dial=true;
        switch(face) {
        case 1: ui_project_emit("a","s","summary","All done here.","All done here."); break;
        case 2: ui_project_emit("a","s","processing","Working",NULL); fake_ms+=61000; break;
        case 3: s.nap=true; break;
        case 4: s.quiet=true; break;
        case 5: s.connected=false; s.link_hint=UI_LINK_HINT_OPEN_APP; break;
        case 6: s.loading=true; break;
        case 7: s.voice_retry_until=fake_ms+2000; COPY(s.hint,"See it in Orca"); break;
        case 8: carry.active=true; break;
        case 9: visit.available=true; break;
        case 10: s.active=-1; break;
        case 11: s.pet_pose=3; break;
        }
        home_is_today(); faces++;
    }
    reset();
    printf("needs: none, %u home faces drawn pixel for pixel as before the rows PASS\n",faces);
}
/*
 * THE NEEDS YOU PILL AND RING (#4940): on the home face an orange pill counts the Needs you rows (ht_needs_bell, rows
 * past the 8 sent included) and an orange ring sits at the glass edge, where the blue bell was. Ordinary notices add
 * nothing. Previews, not goldens: needs-pill-0, -1, -12 and needs-pill-working-2.
 */
// The ring at the glass edge, radius 229.5 px: the relaxing scene's discs are ring runs too, further in.
static const ht_run_t *ring_run(int *count) {
    const ht_run_t *ring = NULL; *count = 0;
    for (int i = 0; i < scene.count; i++)
        if (scene.runs[i].ring.set && scene.runs[i].ring.r16 == 3672) { ring = &scene.runs[i]; ++*count; }
    return ring;
}
static int hit_index(action_kind_t action) {
    for (int i = 0; i < s.hit_count; i++) if (s.hits[i].action == action) return i;
    return -1;
}
// `waiting` rows for agents off the face: the first 8 sent, the rest only in `total`.
static void pill_rows(unsigned waiting) {
    ht_need_t rows[HT_NEEDS_MAX]; int sent = waiting < HT_NEEDS_MAX ? (int)waiting : HT_NEEDS_MAX;
    for (int i = 0; i < sent; i++) {
        char id[12]; snprintf(id, sizeof id, "0000a%03d", i);
        rows[i] = need(id, "off-roster", "Which one?", false);
    }
    ui_needs_replace(rows, sent, (int)waiting);
}
// No pill and no ring, and nothing to tap for them.
static void pill_none(void) {
    int rings; ring_run(&rings);
    assert(!pill_count() && !rings && hit_index(A_INBOX) < 0 && !blue_bell_drawn());
}
// The pill says `waiting`, the ring is solid orange, and the pill's target comes before the face's.
static void pill_counts(unsigned waiting) {
    char text[12]; snprintf(text, sizeof text, "%u", waiting);
    int rings; const ht_run_t *ring = ring_run(&rings), *count = pill_count();
    assert(ht_needs_bell(&needs) == (int)waiting && count && !strcmp(count->text, text));
    assert(rings == 1 && ring->ring.colour == ht_rgb(0xff9f1c) && !blue_bell_drawn());
    int pill = hit_index(A_INBOX), pet = hit_index(A_PET);
    const ht_rect_t want = HT_NEEDS_PILL_HIT, *got = &s.hits[pill].rect;
    assert(pill >= 0 && pet > pill && s.hits[pill].enabled);
    assert(got->x == want.x && got->y == want.y && got->w == want.w && got->h == want.h);
}
// The run that starts with `text` on the lower arc (arc 2), or straight at y `y`.
static bool status_run(const char *text, int y) {
    for (int i = 0; i < scene.count; i++) {
        const ht_run_t *r = &scene.runs[i];
        if (!strncmp(r->text, text, strlen(text)) && (y ? !r->arc && r->y == y : r->arc == 2)) return true;
    }
    return false;
}
static bool arc_status_drawn(void) {
    for (int i = 0; i < scene.count; i++) if (scene.runs[i].arc == 2 && scene.runs[i].text[0]) return true;
    return false;
}
static void pill_checks(const char *dir) {
    reset(); fake_ms = 1000; scene_take(); pill_none();
    portrait(dir, "needs-pill-0");
    // One, two and twelve waiting (8 rows sent, the other 4 in the total); 40, the most the daemon holds.
    static const unsigned waiting[] = {1, 2, 12, 40};
    for (unsigned k = 0; k < sizeof waiting / sizeof waiting[0]; k++) {
        reset(); fake_ms = 1000; pill_rows(waiting[k]); scene_take();
        assert(needs.count == (waiting[k] < HT_NEEDS_MAX ? (int)waiting[k] : HT_NEEDS_MAX));
        pill_counts(waiting[k]);
        if (waiting[k] == 1) portrait(dir, "needs-pill-1");
        if (waiting[k] == 12) portrait(dir, "needs-pill-12");
    }
    // Three unread ordinary notices and no row: nothing.
    reset(); fake_ms = 1000;
    ui_notify_task_done("b", "Site", "M2", "The site is up.");
    ui_notify_task_done("c", "Docs", "M2", "The docs are up.");
    ui_notify_task_done("d", "API", "M2", "The API is up.");
    scene_take(); assert(s.notice_count == 3); pill_none();
    // The Working face: with two waiting its status is the straight line at y 334, never on the arc under the pill.
    for (int rows = 0; rows < 2; rows++) {
        reset(); fake_ms = 1000; strcpy(s.agents[0].engine, "claude");
        s.agents[0].busy = true; strcpy(s.agents[0].tool, "Coalescing");
        scene_take(); int bare = scene.count;
        assert(status_run("Coalescing", 0) && !status_run("Coalescing", 334));
        if (!rows) continue;
        pill_rows(2); scene_take(); pill_counts(2);
        assert(scene.count == bare + 4);   // the pill's three runs and the ring: the face itself keeps its count
        assert(!arc_status_drawn() && status_run("Coalescing", 334));
        portrait(dir, "needs-pill-working-2");
    }
    // The relaxing face: its lower-arc line is left out under the pill.
    reset(); fake_ms = 1000; strcpy(s.agents[0].engine, "claude"); scene_take();
    int relaxing = scene.count; assert(arc_status_drawn());
    pill_rows(1); scene_take(); pill_counts(1);
    assert(!arc_status_drawn() && scene.count == relaxing + 4);
    // What has the lower edge hides the pill; the ring stays.
    for (int what = 0; what < 4; what++) {
        reset(); fake_ms = 1000; pill_rows(2);
        if (what == 0) carry.active = true;
        else if (what == 1) COPY(carry.error, "expired");
        else if (what == 2) visit.available = true;
        else s.voice_retry_until = fake_ms + 2000;
        scene_take();
        int rings; const ht_run_t *ring = ring_run(&rings);
        assert(!pill_count() && hit_index(A_INBOX) < 0 && rings == 1 && ring->ring.colour == ht_rgb(0xff9f1c));
    }
    // Only the home face: not voice, the lists, Controls or the Needs you screen.
    for (int v = 0; v < 4; v++) {
        reset(); fake_ms = 1000; pill_rows(2);
        if (v == 0) dispatch((action_t){.kind = A_VOICE, .id = "a"});
        else if (v == 1) dispatch((action_t){.kind = A_AGENTS});
        else if (v == 2) view(SETTINGS);
        else ui_notif_open();
        scene_take();
        static const int views[] = {VOICE, AGENTS, SETTINGS, NEEDS};
        int rings; ring_run(&rings);
        assert(s.view == views[v] && !rings && !pill_count());
    }
    // A tap on the pill opens the Needs you screen at its first row.
    reset(); pill_rows(2); scene_take(); tap(1000, 233, 410);
    assert(s.view == NEEDS && needs.index == 0 && !starts);
    // A turn's news and a failed turn still beep and wake with a row waiting.
    reset(); fake_ms = 5000; pill_rows(1); wakes = 0;
    assert(ui_notify_summary("b", "B", "M2", "Built.", "alert", false, false) && wakes == 1);
    reset(); fake_ms = 5000; pill_rows(1); wakes = 0;
    assert(ui_turn_error("b", "The build crashed.") && s.view == MESSAGE && wakes == 1);
    reset();
    puts("needs pill: the count of the rows and a solid ring on the home face only, the Working status straight above it, hidden by the lower edge's controls, a tap opens the first row PASS");
}
static void needs_face_checks(const char *dir) {
    // An agent's card counts on its own face; news counts nowhere (#4940).
    reset(); ht_need_t one=need("0000000a","a","Deploy to staging?",false);
    cable_notif_t own={.agent_id="a",.name="Build",.summary="The build passed."};
    ui_notif_replace(&own,1); scene_take(); assert(!ht_needs_bell(&needs) && status_is(""));
    ui_notif_replace(NULL,0);
    assert(!ui_needs_replace(&one,1,1)); scene_take();
    assert(ht_needs_bell(&needs)==1 && pill_says("1") && action_enabled(A_INBOX));
    portrait(dir,"needs-pill-own-face");
    // Its card beside its own news, and another agent's news: still the one row.
    cable_notif_t both[2]={own,{.agent_id="b",.name="Site",.summary="The site is up."}};
    ui_notif_replace(both,2); scene_take(); assert(ht_needs_bell(&needs)==1 && pill_says("1"));
    // A needs row keeps no read mark: every row of the inbox read, it still has its pill.
    for(int i=0;i<s.notice_count;i++) s.notice[i].read_on_dial=true;
    scene_take(); assert(ht_needs_bell(&needs)==1 && pill_says("1"));
    // The pill counts rows, as the page's k/N does: two cards of one agent are two (Diego, 2026-12-03). Two agents: two,
    // one of them on no roster. Rows the daemon has past the ones it sent count too.
    reset(); ht_need_t two[2]={need("0000000a","b","Which theme?",false),need("0000000b","b","And which font?",false)};
    ui_needs_replace(two,2,2); scene_take(); assert(ht_needs_bell(&needs)==2 && pill_says("2"));
    COPY(two[1].agent,"off-roster"); ui_needs_replace(two,2,2); scene_take();
    assert(ht_needs_bell(&needs)==2 && pill_says("2"));
    ui_needs_replace(two,2,3); scene_take(); assert(ht_needs_bell(&needs)==3 && pill_says("3"));
    // A pane question has a question row and a needs row: one agent, one. A proceeding card counts too.
    reset(); ht_need_t pane=need("q0000001","b","Which theme?",false); pane.kind=HT_NEED_PANE; pane.act=0;
    ui_question_show("b","Site","M2","q-1",NULL,false); ui_needs_replace(&pane,1,1); assert(ht_needs_bell(&needs)==1);
    pane.kind=HT_NEED_CARD; ui_question_close("b","q-1"); ui_needs_replace(&pane,1,1); assert(ht_needs_bell(&needs)==1);

    // A wait asks on the face as a question row does: the same picture, words and all. (A card of b's gives today's the
    // pill and ring that the wait brings by itself.) A card never does (needs_card_face_checks).
    for(int busy=0;busy<2;busy++) {
        static uint16_t was[HT_WIDTH*HT_HEIGHT],is[HT_WIDTH*HT_HEIGHT];
        const char *asked="Deploy  to\nstaging, or wait \xe2\x80\xa6";
        cable_notif_t today={.agent_id="a",.name="Build",.question=true};
        COPY(today.summary,asked);
        reset(); fake_ms=50000; s.agents[0].busy=busy; s.agents[0].busy_ms=1000;
        ht_need_t card=need("0000000b","b","Which theme?",false);
        ui_notif_replace(&today,1); ui_needs_replace(&card,1,1); scene_take();
        assert(drawn_anywhere("Deploy to"));
        ht_raster(&scene,(ht_rect_t){0,0,HT_WIDTH,HT_HEIGHT},was);
        reset(); fake_ms=50000; s.agents[0].busy=busy; s.agents[0].busy_ms=1000;
        one=need("0000000a","a",asked,false); one.kind=HT_NEED_WAIT; one.act=0; ui_needs_replace(&one,1,1); scene_take();
        assert(is_question("a") && !is_question("b") && !question_prompt("b"));
        assert(!strcmp(question_prompt("a"),"Deploy to staging, or wait +"));
        ht_raster(&scene,(ht_rect_t){0,0,HT_WIDTH,HT_HEIGHT},is);
        assert(!memcmp(was,is,sizeof is));
        portrait(dir,busy ? "needs-face-asks-busy" : "needs-face-asks");
    }
    // The newest of its waits and pane questions, the first as the frame comes (newest first), as the Pro's face (Diego,
    // 2026-12-08, #4841); a pane question's own words come first, as its screens are its own.
    reset(); two[0]=need("0000000b","a","The second?",false); two[1]=need("0000000a","a","The first?",false);
    two[0].kind=HT_NEED_PANE; two[1].kind=HT_NEED_WAIT; two[0].act=two[1].act=0;
    ui_needs_replace(two,2,2); assert(!strcmp(question_prompt("a"),"The second?"));
    ui_needs_replace(two,1,1); scene_take(); assert(is_question("a") && !strcmp(question_prompt("a"),"The second?"));
    assert(drawn_anywhere("The second?"));
    own.question=true; COPY(own.summary,"The pane's question?"); ui_notif_replace(&own,1);
    assert(!strcmp(question_prompt("a"),"The pane's question?"));
    // A wait newer than that pane question is what the agent waits on now: its words, as the Pro's face shows the newest
    // row; with the pane question the newer, the question's own words again.
    ht_need_t pair[2]={need("0000000c","a","The newer wait?",false),two[0]}; pair[0].kind=HT_NEED_WAIT; pair[0].act=0;
    ui_needs_replace(pair,2,2); scene_take(); assert(!strcmp(question_prompt("a"),"The newer wait?"));
    assert(drawn_anywhere("The newer wait?") && !drawn_anywhere("The pane's question?"));
    pair[1]=pair[0]; pair[0]=two[0]; ui_needs_replace(pair,2,2); scene_take();
    assert(!strcmp(question_prompt("a"),"The pane's question?") && drawn_anywhere("The pane's question?"));
    // A newer wait with no words still comes before the older pane question: the plain ask, not the question's words.
    pair[0]=pair[1]; pair[1]=two[0]; COPY(pair[0].text," "); ui_needs_replace(pair,2,2); scene_take();
    assert(!strcmp(question_prompt("a"),"Needs your answer") && !drawn_anywhere("The pane's question?"));
    ui_notif_replace(NULL,0); COPY(two[0].text," "); ui_needs_replace(two,1,1);
    assert(!strcmp(question_prompt("a"),"Needs your answer"));
    // An older card beside a wait: the wait's words; the card's nowhere on the face.
    two[0]=two[1]; COPY(two[0].text,"The second?"); two[1]=need("0000000c","a","Proceeding: renaming it.",false);
    ui_needs_replace(two,2,2); scene_take(); assert(is_question("a") && !strcmp(question_prompt("a"),"The second?"));
    assert(drawn_anywhere("The second?") && !drawn_anywhere("renaming"));

    // The mood, of any agent's row, for as long as it is there; and no turn's end is celebrated over one.
    reset(); fake_ms=50000; assert(character_mood()==HT_CHARACTER_IDLE);
    one=need("0000000a","off-roster","Which one?",false); ui_needs_replace(&one,1,1);
    assert(character_mood()==HT_CHARACTER_ATTENTION);
    ui_notify_task_done("b","Site","M2","Finished."); assert(!s.pet_pose);
    ui_needs_replace(NULL,0,0); assert(character_mood()==HT_CHARACTER_IDLE && !ht_needs_bell(&needs));
    ui_notify_task_done("b","Site","M2","Finished."); assert(s.pet_pose==3);

    // A ringing row wakes the glass and asks for the beep, mute or not (mute is the speaker's); no other row does.
    reset(); wakes=0; unsigned drawn=changes; one.ring=false; assert(!ui_needs_replace(&one,1,1) && !wakes && changes!=drawn);
    two[0]=one; two[1]=need("0000000b","b","Which theme?",true); s.muted=s.quiet=fake_asleep=true; drawn=changes;
    assert(ui_needs_replace(two,2,2) && wakes==1 && changes!=drawn);
    two[1].ring=false; assert(!ui_needs_replace(two,2,2) && wakes==1);
    assert(s.view==HOME && !desktop_opens && !starts && !question_sends && !notice_reads_sent);
    reset();
    puts("needs: the pill, the face, its words, the mood and the wake PASS");
}
// Agent "a" comes to the face by a visit's reply (how 0), or by the focus its "Waiting for that pane..." waited for.
static void asked_arrives(int how) {
    if(how==0) {
        assert(ht_visit_open(&visit,"visit-newest","a",fake_ms,visit_emit,NULL));
        char request[32]; snprintf(request,sizeof request,"visit-%lu",(unsigned long)visit.request);
        cJSON fields[]={
            {.string="requestId",.type=JSTRING,.valuestring=request},
            {.string="visitId",.type=JSTRING,.valuestring=visit.id},
            {.string="agentId",.type=JSTRING,.valuestring="a"},
            {.string="ok",.type=JTRUE},{.string="active",.type=JTRUE}};
        for(int i=0;i<4;i++)fields[i].next=&fields[i+1];
        cJSON reply={.child=fields}; ui_visit_state(&reply);
    } else {
        visit.available=true; COPY(visit.agent,"a"); COPY(s.pending_focus,"a");
        COPY(s.title,"On your desktop"); COPY(s.message,"Waiting for that pane..."); view(MESSAGE);
        ui_focus_project("a");
    }
}
// A visit of the agent, or the focus it waited for, opens what its face asks: the newest row's screen (#4841). A wait
// newer than its pane question opens the wait's page, back to the face; a newer pane question, or a notice question with
// no row, the question's own screens.
static void needs_newest_open_checks(void) {
    for(int newest=0;newest<3;newest++) for(int how=0;how<2;how++) {
        reset(); s.active=1;
        ht_need_t wait=need("0000000c","a","The newer wait?",false),pane=need("0000000b","a","The second?",false);
        wait.kind=HT_NEED_WAIT; pane.kind=HT_NEED_PANE; wait.act=pane.act=0;
        ht_need_t rows[2]={newest==0 ? wait : pane,newest==0 ? pane : wait};
        cable_notif_t own={.agent_id="a",.name="Build",.summary="The pane's question?",.question=true};
        ui_notif_replace(&own,1); ui_needs_replace(rows,newest==2 ? 0 : 2,newest==2 ? 0 : 2);
        asked_arrives(how);
        assert(s.active==0 && visit.available);
        if(newest==0) {
            assert(s.view==NEEDS && !strcmp(ht_needs_page(&needs)->id,"0000000c") && !asked_agent[0]);
            assert(s.needs_from==HOME);   // not the visit's waiting words
        } else assert(s.view==QUESTION && !strcmp(asked_agent,"a"));
    }
    reset();
    puts("needs: a visit or a focus opens the newest row's screen, a wait's page or the question's PASS");
}
// Finger down the face, with the scroll refused: the pull that opens the bell's list by itself.
static void pull(uint32_t t) {
    congestion=true; habitat_touch(true,233,150,t); habitat_touch(true,233,300,t+60); habitat_touch(false,233,300,t+120);
    congestion=false;
}
static void needs_door_checks(void) {
    ht_need_t rows[2]={need("0000000a","off-roster","Which one?",false),need("0000000b","a","And here?",false)};
    cable_notif_t news[2]={{.agent_id="b",.name="Site",.summary="The site is up."},
        {.agent_id="c",.name="Docs",.summary="The docs are up."}};
    // The bell, the pull and Controls' Inbox open the frame's first needs row (the daemon sends the newest first), and
    // nothing is told to the computer.
    for(int door=0;door<4;door++) {
        reset(); ui_notif_replace(news,2); ui_needs_replace(rows,2,2); scene_take();
        if(door==0) tap(1000,233,420);
        else if(door==1) pull(1000);
        else if(door==2) { view(SETTINGS); dispatch((action_t){.kind=A_INBOX}); }
        else ui_notif_open();
        assert(s.view==NEEDS && !strcmp(ht_needs_page(&needs)->id,"0000000a"));
        assert(needs.row[0].state==HT_NEED_OPENED && needs.row[1].state==HT_NEED_BEHIND && !needs.by_itself);
        assert(!starts && !desktop_opens && !notice_reads_sent && s.notice_count==2);
    }
    // Its own agent's card alone pulls down too: the bell is there.
    reset(); ui_needs_replace(rows+1,1,1); scene_take(); pull(1000); assert(s.view==NEEDS);
    // No needs row: the inbox's own door opens its first unread page; the pull, with no pill, opens nothing (#4940).
    reset(); ui_notif_replace(news,2); s.notice[0].read_on_dial=true; scene_take();
    ui_notif_open(); assert(s.view==INBOX && s.offset==1);
    reset(); ui_notif_replace(news,2); scene_take(); pull(1000); assert(s.view==HOME);
    reset(); scene_take(); pull(1000); assert(s.view==HOME);
    ui_notif_open(); assert(s.view==HOME);
    // A live recording keeps its screen, and the row stays unopened behind the bell.
    reset(); tap(1000,233,220); assert(s.view==VOICE); ui_needs_replace(rows,2,2); ui_notif_open();
    assert(s.view==VOICE && recording && needs.row[0].state==HT_NEED_BEHIND);
    // Its page's row gone, the screen goes home, and a row behind the bell stays there; a page that was turned to is up.
    // No other view moves.
    for(int seen=0;seen<2;seen++) {
        reset(); ui_needs_replace(rows,2,2); ui_notif_open();
        if(seen) { ht_needs_turn(&needs,1); ht_needs_turn(&needs,-1); }
        ui_needs_replace(rows+1,1,1); assert(!strcmp(ht_needs_page(&needs)->id,"0000000b"));
        assert(s.view==(seen ? NEEDS : HOME) && needs.row[0].state==(seen ? HT_NEED_OPENED : HT_NEED_BEHIND));
        ui_needs_replace(NULL,0,0); assert(s.view==HOME && !needs.count);
    }
    reset(); ui_notif_replace(news,2); ui_needs_replace(rows,2,2); ui_notif_open(); unsigned drawn=changes;
    ui_needs_forget(); scene_take();
    assert(s.view==HOME && !needs.count && changes!=drawn && !ht_needs_bell(&needs) && !pill_count());
    reset(); ui_needs_replace(rows,2,2); view(SETTINGS); ui_needs_replace(NULL,0,0); drawn=changes; ui_needs_forget();
    assert(s.view==SETTINGS && changes!=drawn);
    // Clarify's answer reaches the send it names, and no other.
    reset(); rows[0].act|=HT_NEED_CLARIFY; ui_needs_replace(rows,2,2);
    assert(ht_needs_send(&needs,"0000000a",HT_NEED_CLARIFY,"c-1",1000)); drawn=changes;
    ui_clarify_result("0000000a","c-0",false,"Not this one."); assert(needs.sending[0] && changes==drawn);
    ui_clarify_result("0000000a","c-1",false,"Not sent. Its session changed.");
    assert(!needs.sending[0] && !strcmp(needs.line_id,"0000000a") && changes!=drawn);
    assert(!strcmp(needs.line,"Not sent. Its session changed."));
    ui_clarify_result("0000000a","c-1",true,NULL); assert(needs.line_id[0]);   // answered once
    // An open that is no row's names none.
    desktop_work((action_t){.kind=A_DESKTOP,.id="a"}); assert(!strcmp(opened_row,"none"));
    reset();
    puts("needs: the pill's and the pull's door, the rows gone, Clarify's answer PASS");
}
// THE NEEDS PAGE (the long-text mockup's NEW): the name under the cross, a six-line window of text, the pills under it.
static const hit_t *target_of(action_kind_t action, int value) {
    for(int i=0;i<s.hit_count;i++) if(s.hits[i].action==action && s.hits[i].value==value) return &s.hits[i];
    return NULL;
}
static bool target_is(const hit_t *h, int x, int y, int w, int height, bool enabled) {
    return h && h->rect.x==x && h->rect.y==y && h->rect.w==w && h->rect.h==height && h->enabled==enabled;
}
// The pill at x and its label, in the colours it has when it is on or, at 40 %, when it is off.
static bool button_is(int x, const char *label, unsigned ink, unsigned rim, unsigned fill, bool on) {
    uint8_t a=on ? 255 : 102;
    for(int i=0;i+1<scene.count;i++) {
        const ht_run_t *b=&scene.runs[i],*t=b+1;
        if(b->box.h!=48 || b->x!=x) continue;
        return b->y==362 && b->w==128 && b->box.radius==24 && t->font==&ht_lv_inter_25.base && !strcmp(t->text,label) &&
            t->x==x+(128-ht_measure(t->font,label))/2 && t->y==362+(48-t->font->height)/2 && t->bg==b->box.fill &&
            t->fg==ht_character_caption_ink(color(ink),BG,a) && b->box.border==ht_character_caption_ink(color(rim),BG,a) &&
            b->box.fill==ht_character_caption_ink(color(fill),BG,a);
    }
    return false;
}
static bool voice_pill(int x, const char *label, bool on) { return button_is(x,label,0x00ff2f,0x00ff2f,0x06210a,on); }
static bool clarify_pill(const char *label, bool on) { return button_is(241,label,0xeaeaf0,0x3a3f4b,0x171718,on); }
static int pills(void) {
    int n=0;
    for(int i=0;i<scene.count;i++) n+=scene.runs[i].box.h==48;
    return n;
}
static const ht_run_t *drawn(const char *words) {
    for(int i=0;i<scene.count;i++) if(!strcmp(scene.runs[i].text,words)) return &scene.runs[i];
    return NULL;
}
// That run is a page's one line (N2), at the top of the text window, in 340 px like the text's lines and in its own ink.
static bool line_is(const ht_run_t *r, const char *words) {
    return r && !strcmp(r->text,words) && r->font==&ht_lv_inter_20.base && r->fg==color(0xeaeaf0) && r->w<=340 &&
        abs(r->x+r->w/2-233)<=1 && r->y==css_line(&ht_lv_inter_20.base,20,94,43);
}
// The middle page's seven line runs, in run order after the cross (2), the page before (9) and its mark and name.
static const ht_run_t *page_lines(void) { return &scene.runs[2+9+2]; }
// The page's lines at that scroll, of a text of n lines, in the window from `top` (94, or 137 under N2's line, which
// takes the first run): line i on 43 px from the top less the scroll, centred in 340 px, each run clipped to the
// window's rows 4 px up; a run with no line in the window is empty.
static void lines_in(int top, int scroll, int n) {
    const ht_run_t *line=page_lines();
    for(int k=top==94 ? 0 : 1,i=scroll/43;k<7;k++,i++) {
        int y=top+i*43-scroll;
        assert(line[k].font==&ht_lv_inter_30.base && line[k].clip.y0==top-4 && line[k].clip.y1==348);
        if(i>=n || y>=352) { assert(!line[k].text[0]); continue; }
        assert(line[k].text[0] && line[k].y==css_line(&ht_lv_inter_30.base,30,y,43));
        assert(line[k].x>=63 && line[k].x+line[k].w<=403 && abs(line[k].x+line[k].w/2-233)<=1);
    }
}
static void lines_at(int scroll, int n) { lines_in(94,scroll,n); }
static const ht_run_t *fade_at(int y) {
    for(int i=0;i<scene.count;i++) if(scene.runs[i].fade.h && scene.runs[i].y==y) return &scene.runs[i];
    return NULL;
}
static int fades(void) {
    int n=0;
    for(int i=0;i<scene.count;i++) n+=!!scene.runs[i].fade.h;
    return n;
}
// A fade over the window's edge: the whole glass wide, 28 px, at the clip's edge (Q2).
static bool fade_is(const ht_run_t *f, int y, bool up) {
    return f && f->x==0 && f->y==y && f->w==HT_WIDTH && f->fade.h==28 && f->fade.up==up;
}
// Every letter of the text whole: no run holds half of one.
static bool whole_letters(const char *t) {
    for(const unsigned char *p=(const unsigned char *)t;*p;) {
        int n=*p<0x80 ? 1 : (*p&0xe0)==0xc0 ? 2 : (*p&0xf0)==0xe0 ? 3 : (*p&0xf8)==0xf0 ? 4 : 0;
        if(!n) return false;
        for(int i=1;i<n;i++) if((p[i]&0xc0)!=0x80) return false;
        p+=n;
    }
    return true;
}
// Every run of the scene holds whole letters, and one of them more than 120 bytes of them.
static void runs_whole(void) {
    bool long_run=false;
    for(int i=0;i<scene.count;i++) { assert(whole_letters(scene.runs[i].text)); long_run|=strlen(scene.runs[i].text)>=120; }
    assert(long_run);
}
static int body_lines(const ht_run_t **last) {
    int n=0;
    for(int i=0;i<scene.count;i++)
        if(scene.runs[i].font==&ht_lv_inter_30.base && scene.runs[i].text[0]) { n++; *last=&scene.runs[i]; }
    return n;
}
// Whatever the page shows: its runs and targets in number, in Inter, every letter one its face has, all on the glass.
static void needs_page_holds(void) {
    scene_take(); focus_only_inter(); focus_inside();
    assert(scene.count<=38 && s.hit_count<=24);
    for(int i=0;i<scene.count;i++) {
        const ht_run_t *r=&scene.runs[i];
        const ht_pfont_t *face=ht_pfont(r->font);
        for(const char *p=r->text;*p;) {
            uint32_t cp=ht_utf8_next(&p); bool has=false;
            for(int k=0;k<face->count && !has;k++) has=face->codes[k]==cp;
            assert(has);
        }
        if(r->box.h) for(int k=0;k<4;k++) {
            int x=r->x+(k&1 ? r->w : 0)-233,y=r->y+(k&2 ? r->box.h : 0)-233;
            assert(x*x+y*y<=230*230);
        }
    }
    for(int i=0;i<s.hit_count;i++) {
        ht_rect_t q=s.hits[i].rect;
        assert(q.x>=0 && q.y>=0 && q.x+q.w<=HT_WIDTH && q.y+q.h<=HT_HEIGHT);
    }
}
static void needs_portrait(const char *dir, const char *name) {
    static uint16_t px[HT_WIDTH*HT_HEIGHT];
    needs_page_holds();
    ht_raster(&scene,(ht_rect_t){0,0,HT_WIDTH,HT_HEIGHT},px);
    for(int y=0;y<HT_HEIGHT;y++) for(int x=0;x<HT_WIDTH;x++)
        if((x-233)*(x-233)+(y-233)*(y-233)>233*233) assert(px[y*HT_WIDTH+x]==BG);
    portrait(dir,name);
}
static ht_need_t needs_card(void) {
    ht_need_t row=need("3fa91c2e","off-roster",
        "Waiting \xc2\xb7 Keep the Safari 15 cookie fallback, or delete it? \xc2\xb7 Suggest: keep it",false);
    COPY(row.name,"fix login redirect"); COPY(row.machine,"Studio Mac"); COPY(row.engine,"claude"); COPY(row.where,"Ghostty");
    row.act=HT_NEED_VOICE|HT_NEED_CLARIFY;
    return row;
}
// The page of those rows, as the bell opens it.
static void needs_show(const ht_need_t *rows, int count, int total) {
    reset(); fake_ms=50000; ui_needs_replace(rows,count,total); ui_notif_open(); assert(s.view==NEEDS);
}
static void needs_page_checks(const char *dir) {
    const ht_run_t *last=NULL, *r;
    ht_need_t card=needs_card(), rows[HT_NEEDS_MAX];
    int left,right; focus_chord(54,32,&left,&right);
    // The page: the cross, the name under it, six lines from 94, Reply. Every target: the cross, the text's window (it
    // ends above the pills'), the two of 165 x 78.
    needs_show(&card,1,1); needs_portrait(dir,"needs-vc");
    assert(voice_pill(97,"Reply",true) && clarify_pill("Clarify",true) && pills()==2);
    assert(target_is(target_of(A_NEED_ASIDE,0),163,0,140,68,true) && target_is(target_of(A_NEED,0),60,94,346,258,true));
    assert(target_is(target_of(A_NEED_SEND,HT_NEED_VOICE),60,352,165,78,true));
    assert(target_is(target_of(A_NEED_SEND,HT_NEED_CLARIFY),241,352,165,78,true) && s.hit_count==4);
    assert(drawn(HT_LV_CROSS) && !drawn("\xe2\x80\xb9") && !drawn("\xe2\x80\xba") && !drawn_anywhere("/"));
    assert(!drawn_anywhere("Answer in") && !drawn_anywhere("Tap to"));   // it has its buttons
    // No machine and no age: the mark and the name stand right under the cross, the text under them.
    assert(!drawn_anywhere("Studio Mac") && !drawn_anywhere("just now") && !drawn_anywhere("ago"));
    r=drawn("fix login redirect");
    assert(r && r==page_lines()-1 && r->font==&ht_lv_inter_25.base && r->fg==color(0x04fe08));
    assert(r->y==css_line(&ht_lv_inter_25.base,24,54,32) && r->x+r->w<=right);
    assert(r[-1].sprite.pixels==ht_icon_engine20[ht_focus_engine_index("claude")].px && r[-1].sprite.width==20);
    assert(r[-1].y==54+6 && r[-1].x>=left && abs((r[-1].x+r->x+r->w)/2-233)<=1);
    assert(body_lines(&last)==4 && last->fg==color(0xd6d6d2) && !strcmp(last->text,"Suggest: keep it"));
    lines_at(0,4); assert(!fades());
    // The mark is the row's engine, whatever the roster says of the agent; an engine with no mark has the dot.
    COPY(card.agent,"a"); needs_show(&card,1,1); COPY(s.agents[0].engine,"codex"); needs_page_holds();
    assert(drawn(card.name)[-1].sprite.pixels==ht_icon_engine20[ht_focus_engine_index("claude")].px);
    COPY(card.engine,"later"); needs_show(&card,1,1); needs_page_holds();
    assert(drawn(card.name)[-1].box.h==8 && drawn(card.name)[-1].box.fill==color(0x04fe08) && drawn(card.name)[-1].y==54+12);
    // No name: the agent's id. No words: what the face says then. A short notice starts at 94 too (N7).
    card=needs_card(); card.name[0]=0; COPY(card.text," "); needs_show(&card,1,1); needs_page_holds();
    assert(drawn("off-roster") && body_lines(&last)==1 && !strcmp(last->text,"Needs your answer")); lines_at(0,1);
    card=needs_card(); COPY(card.text,"Ready to push?"); needs_show(&card,1,1); needs_page_holds();
    assert(body_lines(&last)==1 && !strcmp(last->text,"Ready to push?")); lines_at(0,1); assert(!fades());
    // The name fits the glass's chord at its row, with its mark or its dot before it.
    for(int mark=0;mark<2;mark++) {
        card=needs_card(); memset(card.name,'W',39); card.name[39]=0; if(!mark) COPY(card.engine,"later");
        needs_show(&card,1,1); needs_page_holds(); r=page_lines()-1;
        assert(r->font==&ht_lv_inter_25.base && r[-1].x>=left && r->x+r->w<=right && strstr(r->text,"\xe2\x80\xa6"));
    }
    // No timer on the page: it tells no age.
    card=needs_card(); needs_show(&card,1,1); needs_page_holds(); assert(!s.timer_at);

    // Reply alone stands in the middle.
    card=needs_card(); card.act=HT_NEED_VOICE; needs_show(&card,1,1); needs_portrait(dir,"needs-v");
    assert(voice_pill(169,"Reply",true) && pills()==1 && !target_of(A_NEED_SEND,HT_NEED_CLARIFY) && s.hit_count==3);
    assert(target_is(target_of(A_NEED_SEND,HT_NEED_VOICE),150,352,165,78,true));
    // No buttons: where it is answered (P20), or that a tap opens it, or nothing (P3).
    card.act=0; needs_show(&card,1,1); needs_portrait(dir,"needs-answer-in");
    r=drawn("Answer in Ghostty");
    assert(r && r->font==&ht_lv_inter_25.base && r->fg==color(0x8a8a99) && r->y==372 && abs(r->x+r->w/2-233)<=1);
    assert(!pills() && s.hit_count==2 && target_of(A_NEED,0)->enabled);
    card.kind=HT_NEED_WAIT; needs_show(&card,1,1); needs_page_holds(); assert(drawn("Answer in Ghostty") && !pills());
    card.kind=HT_NEED_PANE; COPY(card.where,"Harness"); needs_show(&card,1,1); needs_portrait(dir,"needs-tap");
    assert(drawn("Tap to open") && drawn("Tap to open")->y==372 && !drawn_anywhere("Answer in") && !pills());
    card.kind=HT_NEED_CARD; card.where[0]=0; COPY(card.text,"Proceeding \xc2\xb7 Rename AuthGate everywhere? \xc2\xb7 Doing: rename");
    needs_show(&card,1,1); needs_portrait(dir,"needs-proceeding");
    assert(!drawn_anywhere("Answer in") && !drawn_anywhere("Tap to") && !pills() && s.hit_count==2);

    // Nothing heard: Again, on that row's page alone.
    card=needs_card(); needs_show(&card,1,1); COPY(needs.again,card.id); needs_portrait(dir,"needs-again");
    assert(voice_pill(97,"Again",true) && clarify_pill("Clarify",true));
    COPY(needs.again,"another"); needs_page_holds(); assert(voice_pill(97,"Reply",true));
    // While either sends both are off and dim, and Clarify's own reads Sending; the text still opens the agent.
    needs_show(&card,1,1); assert(ht_needs_send(&needs,card.id,HT_NEED_CLARIFY,"c-1",ms())); needs_portrait(dir,"needs-sending");
    assert(voice_pill(97,"Reply",false) && clarify_pill("Sending",false));
    assert(target_is(target_of(A_NEED_SEND,HT_NEED_VOICE),60,352,165,78,false));
    assert(target_is(target_of(A_NEED_SEND,HT_NEED_CLARIFY),241,352,165,78,false) && target_of(A_NEED,0)->enabled);
    ui_clarify_result(card.id,"c-1",false,NULL); needs_portrait(dir,"needs-line");
    assert(voice_pill(97,"Reply",true) && clarify_pill("Clarify",true));
    // N2: the daemon's line stands at the top of the text window, the name still in its row; the window is the five
    // lines under it. Gone when its page is left or at the next press, the window is back at 94.
    r=drawn("Not sent. Try again.");
    assert(line_is(r,"Not sent. Try again.") && r==page_lines() && drawn("fix login redirect")==page_lines()-1);
    lines_in(137,0,4); assert(!fades());
    COPY(needs.line_id,"another"); needs_page_holds();
    assert(!drawn_anywhere("Not sent") && drawn("fix login redirect")); lines_at(0,4);
    COPY(needs.line_id,card.id); assert(ht_needs_send(&needs,card.id,HT_NEED_CLARIFY,"c-2",ms())); needs_page_holds();
    assert(!drawn_anywhere("Not sent") && drawn("fix login redirect")); lines_at(0,4);
    // Every fixed line of the copy is drawn whole; a route's own sentence that runs longer is cut.
    static const char *const fixed[]={"Not sent. Try again.","Answered elsewhere.","No answer. Check your computer.",
        "Still sending.","Not sent. Its session changed."};
    for(unsigned i=0;i<sizeof fixed/sizeof fixed[0];i++) {
        assert(ht_measure(&ht_lv_inter_20.base,fixed[i])<=340);
        card=needs_card(); needs_show(&card,1,1); COPY(needs.line_id,card.id); COPY(needs.line,fixed[i]); needs_page_holds();
        assert(line_is(drawn(fixed[i]),fixed[i]) && drawn(card.name));
    }
    card=needs_card(); needs_show(&card,1,1); COPY(needs.line_id,card.id);
    COPY(needs.line,"Claude Code is not listening yet. Try again in a moment, or type it."); needs_page_holds();
    r=NULL; for(int i=0;i<scene.count;i++) if(!strncmp(scene.runs[i].text,"Claude Code is",14)) r=&scene.runs[i];
    assert(r && line_is(r,r->text) && !strcmp(r->text+strlen(r->text)-3,"\xe2\x80\xa6"));
    needs_show(&card,1,1); assert(ht_needs_send(&needs,card.id,HT_NEED_VOICE,NULL,ms())); needs_page_holds();
    assert(voice_pill(97,"Reply",false) && clarify_pill("Clarify",false));
    // No session: both dim, the text in #8a8a99, and nothing but the cross takes a touch.
    needs_show(&card,1,1); s.connected=false; needs_portrait(dir,"needs-dim");
    assert(voice_pill(97,"Reply",false) && clarify_pill("Clarify",false));
    for(int k=0;k<4;k++) assert(page_lines()[k].fg==color(0x8a8a99));
    for(int i=0;i<s.hit_count;i++) assert(s.hits[i].enabled==(s.hits[i].action==A_NEED_ASIDE));
    // A finger on a pill shows on that pill.
    for(int side=0;side<2;side++) {
        needs_show(&card,1,1); scene_take(); habitat_touch(true,side ? 300 : 160,386,60000); needs_page_holds();
        assert(side ? button_is(241,"Clarify",0xeaeaf0,0x3a3f4b,0x2c2c2e,true) && voice_pill(97,"Reply",true)
                    : button_is(97,"Reply",0x00ff2f,0x00ff2f,0x2c2c2e,true) && clarify_pill("Clarify",true));
        habitat_touch_cancel(); needs_page_holds(); assert(voice_pill(97,"Reply",true) && clarify_pill("Clarify",true));
    }

    // Past six lines the text scrolls, with no dots. Fades: none for six lines or fewer; the bottom one at 0; both in the
    // middle; the top one at the end. Each shows once more than 1 px is past its edge.
    card=needs_card(); card.text[0]=0;
    while(strlen(card.text)<sizeof card.text-9) strcat(card.text,"Deploy? ");
    COPY(card.name,"migrate the billing tables to the new b");
    needs_show(&card,1,1); needs_portrait(dir,"needs-long");
    static ht_lv_line_t laid[HT_NEEDS_TEXT_LINES];
    int n=ht_lv_lines(&ht_lv_inter_30.base,needs.row[0].text,340,laid,HT_NEEDS_TEXT_LINES), end=ht_needs_scroll_end(n);
    assert(n>7 && end==n*43-258 && !drawn_anywhere("..."));
    lines_at(0,n); assert(fades()==1 && fade_is(fade_at(320),320,false));
    needs.row[0].scroll=(uint16_t)(end/2+5); needs_portrait(dir,"needs-long-middle");
    lines_at(end/2+5,n); assert(fades()==2 && fade_is(fade_at(90),90,true) && fade_is(fade_at(320),320,false));
    needs.row[0].scroll=(uint16_t)end; needs_portrait(dir,"needs-long-end");
    lines_at(end,n); assert(fades()==1 && fade_is(fade_at(90),90,true));
    needs.row[0].scroll=1; needs_page_holds(); lines_at(1,n); assert(fades()==1 && fade_at(320));
    needs.row[0].scroll=2; needs_page_holds(); assert(fades()==2);
    needs.row[0].scroll=(uint16_t)(end-1); needs_page_holds(); assert(fades()==1 && fade_at(90));
    needs.row[0].scroll=(uint16_t)(end-2); needs_page_holds(); assert(fades()==2);
    // A scroll past the text's end is drawn at its end; a text that fits draws at 0, whatever its row keeps.
    needs.row[0].scroll=(uint16_t)(end+500); needs_page_holds(); lines_at(end,n);
    // Under N2's line the window is a line shorter, its clip and its top fade a line down, the name still drawn; the row
    // keeps its scroll, drawn at the shorter window's end at most. Once the line goes, all of it is back at 94.
    COPY(needs.line_id,needs.row[0].id); COPY(needs.line,"No answer. Check your computer.");
    needs.row[0].scroll=(uint16_t)(end/2+5); needs_portrait(dir,"needs-long-line");
    assert(line_is(drawn(needs.line),needs.line) && page_lines()[-1].font==&ht_lv_inter_25.base && page_lines()[-1].text[0]);
    lines_in(137,end/2+5,n); assert(fades()==2 && fade_is(fade_at(133),133,true) && fade_is(fade_at(320),320,false));
    needs.row[0].scroll=(uint16_t)(end+43); needs_page_holds(); lines_in(137,end+43,n);
    assert(fades()==1 && fade_is(fade_at(133),133,true));
    needs.line_id[0]=0; needs_page_holds(); lines_at(end,n); assert(fades()==1 && fade_is(fade_at(90),90,true));
    needs.row[0].scroll=(uint16_t)(end/2+5); needs_page_holds(); lines_at(end/2+5,n); assert(fades()==2 && fade_at(90));
    card=needs_card(); needs_show(&card,1,1); needs.row[0].scroll=100; needs_page_holds(); lines_at(0,4); assert(!fades());

    // 38 runs at the worst case: three pages of seven lines, N2's line, both fades, two pills, the count, both arrows.
    for(int i=0;i<3;i++) {
        rows[i]=needs_card(); snprintf(rows[i].id,sizeof rows[i].id,"0000000%d",i);
        rows[i].text[0]=0; while(strlen(rows[i].text)<sizeof rows[i].text-9) strcat(rows[i].text,"Deploy? ");
    }
    needs_show(rows,3,3); ht_needs_turn(&needs,1); scene_take();
    for(int i=0;i<3;i++) needs.row[i].scroll=(uint16_t)(end/2+5);
    COPY(needs.line_id,rows[1].id); COPY(needs.line,"Not sent. Try again."); needs_page_holds();
    assert(scene.count==38 && scene.count<=HT_RUNS && fades()==2 && pills()==2 && drawn("2/3") && line_is(drawn(needs.line),needs.line));
    assert(drawn("\xe2\x80\xb9") && drawn("\xe2\x80\xba"));
    needs_carousel.touching=true; needs_carousel.position+=HT_TAB_PITCH/3; scene_take(); assert(scene.count==38);
    needs_carousel.touching=false;

    // Whole letters in every run: a line of three-byte letters passes a run's 127 B, on the page and in the bell's list.
    card=needs_card(); card.text[0]=0;
    while(strlen(card.text)+3<sizeof card.text) strcat(card.text,"\xe1\xbb\x8b");   // ị: 7 px in Inter 30
    needs_show(&card,1,1); needs_page_holds(); runs_whole();
    cable_notif_t note={0}; COPY(note.agent_id,"a"); COPY(note.summary,card.text);
    reset(); ui_notif_replace(&note,1); ui_notif_open(); assert(s.view==INBOX); scene_take(); runs_whole();

    // Several: the page's own place among all there are, and an arrow on a side that has another.
    for(int i=0;i<HT_NEEDS_MAX;i++) {
        rows[i]=needs_card(); snprintf(rows[i].id,sizeof rows[i].id,"0000000%d",i);
        snprintf(rows[i].name,sizeof rows[i].name,"agent %d",i+1);
    }
    needs_show(rows,5,5); needs_page_holds(); r=drawn("1/5");
    assert(r && r->font==&ht_lv_inter_20.base && r->fg==color(0x8a8a99));
    assert(r->y==416+14+20*93/256-ht_lv_inter_20.ascent && abs(r->x+r->w/2-233)<=1);
    assert(drawn("\xe2\x80\xba") && !drawn("\xe2\x80\xb9") && drawn("agent 1") && !drawn("agent 2") && !target_of(A_NEED,-1));
    assert(target_is(target_of(A_NEED,1),406,163,60,140,true));
    assert(ht_needs_turn(&needs,1)); needs_portrait(dir,"needs-2-of-5");
    assert(drawn("2/5") && drawn("agent 2") && !drawn("agent 1") && !drawn("agent 3"));
    assert(drawn("\xe2\x80\xb9") && drawn("\xe2\x80\xba") && target_is(target_of(A_NEED,0),0,163,60,140,true));
    assert(target_is(target_of(A_NEED,1),60,94,346,258,true) && target_is(target_of(A_NEED,2),406,163,60,140,true));
    // A send dims every page and reads Sending on its own; its line is on its own page too, and the count stays.
    assert(ht_needs_send(&needs,rows[1].id,HT_NEED_CLARIFY,"c-2",ms())); ht_needs_turn(&needs,1); needs_page_holds();
    assert(drawn("3/5") && voice_pill(97,"Reply",false) && clarify_pill("Clarify",false));
    ui_clarify_result(rows[1].id,"c-2",false,"Still sending."); needs_page_holds(); assert(drawn("3/5") && !drawn("Still sending."));
    ht_needs_turn(&needs,-1); needs_page_holds(); assert(drawn("Still sending.") && drawn("2/5"));
    // More than the dial holds count too. The last page has no arrow on: there is no news.
    needs_show(rows,8,999); ht_needs_turn(&needs,1); needs_page_holds(); assert(drawn("2/999"));
    needs_show(rows,2,2); ht_needs_turn(&needs,1); needs_page_holds(); assert(drawn("2/2") && !drawn("\xe2\x80\xba"));
    ui_needs_replace(rows,1,1); needs_page_holds(); assert(drawn("agent 1") && !drawn_anywhere("1/1"));
    // Its runs stay in number while the pages slide, whatever buttons they have, and none leaves the glass.
    rows[1].act=HT_NEED_VOICE; rows[2].act=0; needs_show(rows,3,3); ht_needs_turn(&needs,1); scene_take();
    int runs=scene.count, keep=needs_carousel.position;
    for(int d=-220;d<=220;d+=20) {
        needs_carousel.position=keep+d; needs_carousel.touching=true; scene_take();
        assert(scene.count==runs);
        for(int i=0;i<scene.count;i++) { ht_rect_t b=ht_run_bounds(&scene.runs[i]); assert(b.x>=0 && b.x+b.w<=HT_WIDTH); }
    }
    // Every mix of what a row and its sends can be.
    unsigned states=0; char line[120]; memset(line,'W',sizeof line-1); line[sizeof line-1]=0;
    for(int act=0;act<4;act++) for(int kind=0;kind<3;kind++) for(int where=0;where<3;where++) for(int wide=0;wide<3;wide++)
    for(int sends=0;sends<4;sends++) for(int said=0;said<3;said++) for(int at=0;at<3;at++) for(int on=0;on<2;on++) {
        for(int i=0;i<3;i++) { rows[i]=needs_card(); rows[i].id[0]=(char)('0'+i); }
        rows[at].act=(uint8_t)act; rows[at].kind=(uint8_t)kind;
        COPY(rows[at].where,where==0 ? "" : where==1 ? "Claude" : "WWWWWWWWWWWWWWWWWWWWWWW");
        if(wide) {
            memset(rows[at].text,wide==1 ? 'i' : 'W',239);
            memset(rows[at].name,'W',39); rows[at].name[39]=0; memset(rows[at].machine,'W',39); rows[at].machine[39]=0;
        }
        needs_show(rows,3,said==1 ? 999 : 3); for(int i=0;i<at;i++) ht_needs_turn(&needs,1);
        needs.row[at].scroll=(uint16_t)(wide*300);   // past a short text's end: drawn at 0
        if(sends) ht_needs_send(&needs,needs.row[sends==3 ? (at+1)%3 : at].id,sends==1 ? HT_NEED_VOICE : HT_NEED_CLARIFY,
                                sends==1 ? NULL : "c",ms());
        if(said) {
            COPY(needs.line_id,needs.row[at].id); COPY(needs.again,needs.row[at].id);
            COPY(needs.line,said==1 ? "Not sent. Its session changed." : line);
        }
        s.connected=on; needs_page_holds(); states++;
        assert(scene.count==runs && runs==38 && pills()==!!(act&HT_NEED_VOICE)+!!(act&HT_NEED_CLARIFY));
    }
    // With no row only the cross is there. The cross closes the page.
    reset(); view(NEEDS); scene_take(); assert(scene.count==2 && s.hit_count==1);
    card=needs_card(); needs_show(&card,1,1); scene_take(); tap(60000,233,32); assert(s.view==HOME);
    reset();
    printf("needs: the page, %u states of %d runs PASS\n",states,runs);
}
static int us_order(const void *a, const void *b) { long x=*(const long *)a, y=*(const long *)b; return (x>y)-(x<y); }
// One frame as the dial makes it, timed: the scene, its damage against the frame before (none for the first), and the
// damaged rects rastered.
static long needs_frame_us(ht_scene_t *previous, bool first) {
    static uint16_t patch[466*466];
    struct timespec start, end; clock_gettime(CLOCK_MONOTONIC,&start);
    scene_take();
    ht_damage_t damage; ht_damage(first ? NULL : previous,&scene,&damage);
    for(int i=0;i<damage.count;i++) ht_raster(&scene,damage.rect[i],patch);
    clock_gettime(CLOCK_MONOTONIC,&end);
    *previous=scene;
    return (end.tv_sec-start.tv_sec)*1000000L+(end.tv_nsec-start.tv_nsec)/1000;
}
static void needs_frames_print(const char *what, long *frame_us, int frames) {
    qsort(frame_us,(size_t)frames,sizeof *frame_us,us_order);
    printf("needs page: %s %ld us a frame, %ld us max, %d frames\n",what,frame_us[frames/2],frame_us[frames-1],frames);
}
// Rule 4's numbers for the needs page, with no dial: what the dial does each frame, timed. It prints, never fails;
// the harness builds at -O1 with UBSan, so a number is only compared with one from the same machine and flags.
static void needs_timing(void) {
    enum { PASSES=10, STEPS=(HT_TAB_PITCH+16)/17+1, END=602, SCROLLS=2*(END/7)+1 };
    static long frame_us[PASSES*SCROLLS];
    static const char words[]="Keep the Safari 15 cookie fallback, or delete it? ";
    ht_need_t rows[5]; ht_scene_t previous={0}; int frames=0;
    // Today's line at its limit, 239 bytes: the opening and the suggestion around a grown question.
    char question[209];
    for(int i=0;i<208;i++) question[i]=words[i%(int)(sizeof words-1)];
    question[208]=0;
    for(int i=0;i<5;i++) {
        rows[i]=needs_card(); snprintf(rows[i].id,sizeof rows[i].id,"0000000%d",i);
        snprintf(rows[i].text,sizeof rows[i].text,"Waiting \xc2\xb7 %s \xc2\xb7 Suggest: keep it",question);
    }
    needs_show(rows,5,5); needs_carousel.touching=true;
    for(int pass=0;pass<PASSES;pass++) for(int step=0;step<STEPS;step++) {
        needs_carousel.position=step*17<HT_TAB_PITCH ? step*17 : HT_TAB_PITCH;
        frame_us[frames]=needs_frame_us(&previous,!frames);
        frames++;
    }
    needs_frames_print("slide",frame_us,frames);
    // The middle page holding a 20-line whole text, its scroll from 0 to its end in 7 px steps and back.
    static char text[HT_NEEDS_TEXT_BYTES]="Waiting \xc2\xb7";
    static ht_lv_line_t laid[HT_NEEDS_TEXT_LINES];
    while(ht_lv_lines(&ht_lv_inter_30.base,text,340,laid,HT_NEEDS_TEXT_LINES)<20) strcat(text," Keep it on?");
    needs_show(rows,5,5); host_features|=CABLE_FEATURE_NEEDS_TEXT; needs_texts_sync(); ui_needs_text(rows[0].id,text);
    const ht_need_text_t *whole=ht_need_texts_of(&need_texts,rows[0].id);
    assert(whole && whole->lines==20 && ht_needs_scroll_end(whole->lines)==END);
    frames=0;
    for(int pass=0;pass<PASSES;pass++) for(int step=0;step<SCROLLS;step++) {
        needs.row[0].scroll=(uint16_t)(step<=END/7 ? step*7 : (SCROLLS-1-step)*7);
        frame_us[frames]=needs_frame_us(&previous,!frames);
        frames++;
    }
    needs_frames_print("scroll",frame_us,frames);
    reset();
}
static bool notice_has(const char *id, bool question) {
    for(int i=0;i<s.notice_count;i++)
        if(!strcmp(s.notice[i].agent_id,id) && s.notice[i].question==question) return true;
    return false;
}
// A full inbox never gives up a question for a message.
static void inbox_full_checks(void) {
    cable_notif_t rows[NOTICES]={0};
    char id[ID_MAX];
    // 23 questions and the message being read: a new message has nothing to take the place of. The oldest question is
    // the read message's agent's own: the card being read is that row, not its agent.
    for(int i=0;i<NOTICES-2;i++) {
        snprintf(rows[i].agent_id,sizeof rows[i].agent_id,"q-%d",i);
        COPY(rows[i].summary,"May I go on?"); rows[i].question=true;
    }
    strcpy(rows[NOTICES-2].agent_id,"read"); COPY(rows[NOTICES-2].summary,"The build passed.");
    strcpy(rows[NOTICES-1].agent_id,"read"); COPY(rows[NOTICES-1].summary,"May I ship?"); rows[NOTICES-1].question=true;
    reset(); ui_notif_replace(rows,NOTICES); ui_notif_open();
    s.offset=NOTICES-1; assert(!strcmp(s.notice[s.offset].agent_id,"read") && !s.notice[s.offset].question);
    ui_notify_task_done("new","New pane","M2","Another result arrived.");
    assert(s.notice_count==NOTICES && s.view==INBOX && !strcmp(s.notice[s.offset].agent_id,"read"));
    for(int i=0;i<NOTICES-2;i++) { snprintf(id,sizeof id,"q-%d",i); assert(notice_has(id,true)); }
    assert(notice_has("read",true));
    assert(notice_add("q-new","New pane","M2","May I go on?",true,false));
    snprintf(id,sizeof id,"q-%d",NOTICES-3);
    assert(!notice_has("read",true) && notice_has(id,true));
    assert(!strcmp(s.notice[s.offset].agent_id,"read") && !s.notice[s.offset].question);
    // 24 questions: a message is refused; a question takes the oldest question's place but the one being read.
    for(int i=0;i<NOTICES;i++) {
        snprintf(rows[i].agent_id,sizeof rows[i].agent_id,"q-%d",i);
        COPY(rows[i].summary,"May I go on?"); rows[i].question=true;
    }
    reset(); ui_notif_replace(rows,NOTICES); wakes=0;
    // With no row to read, nothing rings, wakes or celebrates; a failure still shows as an error about no agent does.
    assert(!ui_notify_task_done("new","New pane","M2","Another result arrived.") && !wakes && !s.pet_pose);
    assert(!ui_turn_error("new","The build crashed.") && !wakes && s.view==MESSAGE);
    assert(s.notice_count==NOTICES && !notice_has("new",false));
    for(int i=0;i<NOTICES;i++) { snprintf(id,sizeof id,"q-%d",i); assert(notice_has(id,true)); }
    ui_notif_open(); s.offset=NOTICES-1; char oldest[ID_MAX]; COPY(oldest,s.notice[s.offset].agent_id);
    char next[ID_MAX]; COPY(next,s.notice[NOTICES-2].agent_id);
    assert(notice_add("q-new","New pane","M2","May I go on?",true,false));
    assert(s.notice_count==NOTICES && notice_has("q-new",true) && notice_has(oldest,true) && !notice_has(next,true));
    assert(!strcmp(s.notice[s.offset].agent_id,oldest));
    // Messages and a question kept at the end while it was read: the oldest message gives way, not the question.
    cable_notif_t held={.agent_id="held",.name="Release",.summary="May I publish?",.question=true,.read_token="t"};
    reset(); ui_notif_replace(&held,1); ui_notif_open(); notice_mark_read(&s.notice[s.offset]);
    for(int i=0;i<NOTICES-1;i++) {
        memset(&rows[i],0,sizeof rows[i]);
        snprintf(rows[i].agent_id,sizeof rows[i].agent_id,"m-%d",i); COPY(rows[i].summary,"Done.");
    }
    ui_notif_replace(rows,NOTICES-1);
    assert(s.notice_count==NOTICES && s.notice[NOTICES-1].question && !strcmp(s.notice[NOTICES-1].agent_id,"held"));
    s.offset=0; COPY(oldest,s.notice[NOTICES-2].agent_id);
    ui_notify_task_done("new","New pane","M2","Another result arrived.");
    assert(s.notice_count==NOTICES && notice_has("held",true) && notice_has("new",false) && !notice_has(oldest,false));
    // A full snapshot without the message being read: the oldest message makes room for it, no question goes.
    cable_notif_t read={.agent_id="held",.name="Release",.summary="Published.",.read_token="t"};
    for(int i=0;i<NOTICES;i++) {
        memset(&rows[i],0,sizeof rows[i]);
        snprintf(rows[i].agent_id,sizeof rows[i].agent_id,i<4 ? "q-%d" : "m-%d",i);
        COPY(rows[i].summary,"Done."); rows[i].question=i<4;
    }
    reset(); ui_notif_replace(&read,1); ui_notif_open(); notice_mark_read(&s.notice[s.offset]);
    ui_notif_replace(rows,NOTICES);
    assert(s.notice_count==NOTICES && s.view==INBOX && !strcmp(s.notice[s.offset].agent_id,"held") && !s.notice[s.offset].question);
    for(int i=0;i<4;i++) { snprintf(id,sizeof id,"q-%d",i); assert(notice_has(id,true)); }
    snprintf(id,sizeof id,"m-%d",NOTICES-1); assert(!notice_has(id,false));
    // 24 questions: none gives way to the message being read, which goes.
    for(int i=0;i<NOTICES;i++) { snprintf(rows[i].agent_id,sizeof rows[i].agent_id,"q-%d",i); rows[i].question=true; }
    reset(); ui_notif_replace(&read,1); ui_notif_open(); notice_mark_read(&s.notice[s.offset]);
    ui_notif_replace(rows,NOTICES);
    assert(s.notice_count==NOTICES && !notice_has("held",false));
    for(int i=0;i<NOTICES;i++) { snprintf(id,sizeof id,"q-%d",i); assert(notice_has(id,true)); }
    // The question being read stays in its place: the oldest question gives way to it.
    read.question=true;
    reset(); ui_notif_replace(&read,1); ui_notif_open(); notice_mark_read(&s.notice[s.offset]);
    ui_notif_replace(rows,NOTICES);
    assert(s.notice_count==NOTICES && s.view==INBOX && !strcmp(s.notice[s.offset].agent_id,"held") && s.notice[s.offset].question);
    snprintf(id,sizeof id,"q-%d",NOTICES-1); assert(!notice_has(id,true));
    for(int i=0;i<NOTICES-1;i++) { snprintf(id,sizeof id,"q-%d",i); assert(notice_has(id,true)); }
    puts("inbox full: a message never takes a question's place; the oldest message, or the oldest question for a question, goes PASS");
    reset();
}

static void notification_read_checks(const char *dir) {
    // Exact occurrence receipts: no focus, no answering, idempotent retries.
    cable_notif_t synced={.agent_id="a",.name="Build",.summary="The build passed. All checks are green.",.read_token="turn-1"};
    reset(); ui_notif_replace(&synced,1); ui_notif_open(); scene_take();
    assert(notice_reads_sent==1 && !notice_unread(NULL) && !strcmp(notice_read_queued.text,"turn-1"));
    assert(!desktop_opens && !starts && !question_sends);
    notice_flush_reads(ms()); assert(notice_reads_sent==1);
    fake_ms=10000; notice_flush_reads(ms()); assert(notice_reads_sent==2);
    ui_notif_replace(NULL,0); assert(s.view==INBOX && s.notice_count==1 && !notice_unread(NULL));
    fake_ms+=3000; notice_flush_reads(ms()); assert(notice_reads_sent==2); // app acknowledged, keep reading
    view(HOME); ui_notif_replace(NULL,0); assert(!s.notice_count);
    strcpy(synced.read_token,"turn-2"); ui_notif_replace(&synced,1); assert(notice_unread(NULL)==1);
    ui_notif_read("a","turn-1"); assert(notice_unread(NULL)==1); // stale, identical text
    ui_notif_read("a","turn-2"); assert(!s.notice_count); // desktop clear
    synced.question=true; strcpy(synced.read_token,"question-1");
    ui_notif_replace(&synced,1); ui_notif_open(); congestion=true; scene_take();
    assert(!notice_unread(NULL) && s.view==INBOX && !question_sends);
    unsigned before=notice_reads_sent; congestion=false; fake_ms+=3000; notice_flush_reads(ms());
    assert(notice_reads_sent==before+1 && !strcmp(notice_read_queued.text,"question-1"));
    ui_notif_read("a","question-1"); ui_notif_replace(NULL,0);
    assert(s.view==INBOX && s.notice_count==1 && !question_sends); // reading never answers
    reset(); ui_notif_replace(&synced,1); ui_notif_open(); present_scene=false; scene_take();
    uint32_t old_frame=habitat_scene_receipt(); strcpy(synced.read_token,"question-2");
    ui_notif_replace(&synced,1); habitat_scene_presented(old_frame);
    assert(notice_unread(NULL)==1 && !notice_reads_sent); // late DMA cannot read a new occurrence

    cable_notif_t rows[2]={
        {.agent_id="a",.name="Build",.summary="The build passed. All checks are green."},
        {.agent_id="b",.name="Release",.summary="May I publish this release?",.question=true}};
    reset(); ui_notif_replace(rows,2); scene_take();
    // Two unread, and the face counts neither: only Needs you rows have a pill (#4940).
    assert(notice_unread(NULL)==2 && notice_unread("a")==1 && !pill_count());
    ui_notif_open(); assert(s.notice[s.offset].question);
    present_scene=false; scene_take(); uint32_t frame=habitat_scene_receipt();
    assert(frame && notice_unread(NULL)==2); // Constructing a frame is not reading it.
    fake_asleep=true; habitat_scene_presented(frame); assert(notice_unread(NULL)==2);
    fake_asleep=false; habitat_scene_presented(frame); habitat_scene_presented(frame);
    assert(notice_unread(NULL)==1 && s.view==INBOX && s.notice_count==2 && s.notice[s.offset].question);
    assert(!question_sends && !desktop_opens && !starts);
    // The one left unread is "a"'s own, and "a" is on the face.
    present_scene=true; view(HOME); scene_take(); assert(!pill_count() && !notice_unread("a"));
    ui_notif_open(); assert(!strcmp(s.notice[s.offset].agent_id,"a")); scene_take();
    assert(!notice_unread(NULL) && s.notice_count==2 && s.view==INBOX);
    portrait(dir,"inbox-read-stays");
    dispatch((action_t){.kind=A_HOME}); scene_take(); assert(s.view==HOME && status_is("") && !action_enabled(A_INBOX));
    portrait(dir,"bell-all-read");
    ui_notif_replace(NULL,0); ui_notif_replace(rows,2); scene_take();
    assert(!notice_unread(NULL) && status_is("")); // Late/reconnect snapshot stays read.
    strcpy(rows[0].summary,"The next build is ready.");
    ui_notif_replace(rows,2); assert(notice_unread(NULL)==1);
    ui_notif_open(); scene_take(); assert(!notice_unread(NULL));
    // A new live result, even with identical words, is a new unread message.
    ui_notify_task_done("a","Build","M2",rows[0].summary);
    assert(notice_unread(NULL)==1);
    present_scene=false; scene_take(); frame=habitat_scene_receipt();
    ui_notify_task_done("a","Build","M2",rows[0].summary);
    habitat_scene_presented(frame); assert(notice_unread(NULL)==1); // Old DMA, new same-text result.
    scene_take(); frame=habitat_scene_receipt();
    view(HOME); habitat_scene_presented(frame); assert(notice_unread(NULL)==1);
    ui_notif_open(); scene_take(); frame=habitat_scene_receipt();
    cable_notif_t newer={.agent_id="a",.name="Build",.summary="This message replaced the old frame."};
    ui_notif_replace(&newer,1); habitat_scene_presented(frame); assert(notice_unread(NULL)==1);
    scene_take(); frame=habitat_scene_receipt();
    ui_notif_seen("a"); habitat_scene_presented(frame); assert(!notice_unread(NULL) && s.view==HOME);
    ui_notif_replace(&newer,1); assert(!notice_unread(NULL));
    newer.failed=true; ui_notif_replace(&newer,1); assert(notice_unread(NULL)==1);
    s.notice_revision=UINT32_MAX; ui_notif_replace(&newer,1);
    ui_notif_open(); scene_take(); assert(habitat_scene_receipt()!=0);
    // Open clears the bell even before a display receipt and even if the local
    // focus queue refuses it. A queue failure must never pretend to open a pane.
    congestion=true; dispatch((action_t){.kind=A_NOTICE,.id="a"});
    assert(!notice_unread(NULL) && !desktop_opens && !question_sends && !starts);
    congestion=false; present_scene=true; view(HOME); ui_notif_open(); scene_take();
    tap(2000,233,250); assert(!notice_unread(NULL) && desktop_opens==1 && !strcmp(opened_agent,"a"));
    // Bounded read history reuses a slot for the same pane and remains safe as
    // more than a full inbox's distinct identities are read.
    reset();
    for(int i=0;i<NOTICES*3;i++) {
        char id[ID_MAX]; snprintf(id,sizeof id,"read-%d",i);
        ui_notify_task_done(id,"Build","M2","Finished.");
        ui_notif_open(); scene_take(); assert(!notice_unread(NULL));
        assert(s.notice_read_next<NOTICES && s.notice_count<=NOTICES);
    }
    assert(!starts && !question_sends && !desktop_opens);
    puts("Notification read: post-DMA only, sleep/lock, stale/identical replacements, read/open idempotence, questions, hidden empty bell, reconnect snapshots and bounded receipt history PASS");

    // NOTIFICATION TIERS: only an alert beeps, wakes and celebrates; a list entry is a drawer row and
    // nothing else; silent leaves no row. The daemon decides whether the person is already with the agent, so an
    // alert rings even for the pane on the face, and its row stays unread.
    reset(); fake_ms=5000; wakes=0;
    assert(ui_notify_summary("b","B","M2","Built.","alert",false,false) && s.notice_count==1 && wakes==1 && s.pet_pose==3);
    reset(); fake_ms=5000; wakes=0;
    assert(!ui_notify_summary("b","B","M2","Built.","list",true,false) && s.notice_count==1 && !wakes && !s.pet_pose);
    reset(); fake_ms=5000; wakes=0; fake_asleep=true;
    assert(!ui_notify_summary("b","B","M2","Built.","list",true,false) && s.notice_count==1 && !wakes && fake_asleep);
    reset(); fake_ms=5000; wakes=0;
    assert(!ui_notify_summary("b","B","M2","Built.","silent",false,true) && !s.notice_count && !wakes && !s.pet_pose);
    // An old daemon sends no tier: quiet is a list entry (it used to beep), silent is silent, neither is an alert.
    reset(); fake_ms=5000; wakes=0;
    assert(!ui_notify_summary("b","B","M2","x",NULL,true,false) && s.notice_count==1 && !wakes);
    assert(!ui_notify_summary("c","C","M2","x",NULL,false,true) && s.notice_count==1);
    assert(!ui_notify_summary("c","C","M2","x",NULL,true,true) && s.notice_count==1);
    assert(!ui_notify_summary("c","C","M2","x","bogus",true,false) && s.notice_count==2);
    assert(ui_notify_summary("d","D","M2","x",NULL,false,false) && s.notice_count==3 && wakes==1);
    // One news row per agent: the newest wins.
    assert(ui_notify_summary("d","D","M2","newer","alert",false,false) && s.notice_count==3 && !strcmp(s.notice[0].summary,"newer"));
    // On the face an alert still beeps and wakes, and the row stays unread.
    reset(); fake_ms=5000; wakes=0;
    assert(ui_notify_summary("a","A","M2","Done.","alert",false,false) && wakes==1 && s.pet_pose==3);
    assert(s.notice_count==1 && !s.notice[0].read_on_dial && notice_unread(NULL)==1);
    // So does its question; filed again as a list row, it stays quiet and unread.
    reset(); fake_ms=5000; wakes=0;
    assert(ui_question_show("a","A","M2","q-a",NULL,false) && wakes==1);
    assert(s.notice_count==1 && s.notice[0].question && !s.notice[0].read_on_dial);
    wakes=0;
    assert(!ui_question_show("a","A","M2","q-a",NULL,true) && !wakes && s.notice_count==1 && !s.notice[0].read_on_dial);
    // Rows expire 6 h after receipt, across the millisecond wrap too, but a question never does.
    for (int w = 0; w < 2; w++) {
        reset(); fake_ms = w ? UINT32_MAX - 1000 : 1000;
        ui_notify_summary("b","B","M2","Old.","list",false,false);
        cable_notif_t pinned={.agent_id="q",.name="Q",.summary="Which?",.question=true};
        ui_notif_replace(&pinned,1); ui_notify_summary("b","B","M2","Old.","list",false,false);
        assert(s.notice_count==2);
        uint32_t t0 = fake_ms;
        fake_ms = t0 + 21599999u; surface_tick(fake_ms); assert(s.notice_count==2);
        fake_ms = t0 + 21600000u; surface_tick(fake_ms); assert(s.notice_count==1 && s.notice[0].question);
    }
    // A failed turn: the full-screen error clears itself after 8 s; the drawer row stays.
    reset(); fake_ms=9000; wakes=0;
    assert(ui_turn_error("b","The build crashed.") && s.view==MESSAGE && wakes==1);
    assert(s.notice_count==1 && s.notice[0].failed && !s.notice[0].read_on_dial);
    fake_ms=16999; surface_tick(fake_ms); assert(s.view==MESSAGE);
    fake_ms=17000; surface_tick(fake_ms); assert(s.view==HOME && s.notice_count==1);
    reset(); fake_ms=9000; wakes=0;
    assert(ui_turn_error("a","The build crashed.") && s.view==MESSAGE && wakes==1 && !s.notice[0].read_on_dial);
    // The person's own question is never covered: the row is filed, the screen stays.
    reset(); fake_ms=9000; s.view=QUESTION; wakes=0;
    assert(ui_turn_error("b","The build crashed.") && s.view==QUESTION && !s.error_until && s.notice_count==1 && s.notice[0].failed);
    s.view=CHOICE; ui_turn_error("c","Also broke."); assert(s.view==CHOICE);
    s.view=ANSWER_REVIEW; ui_turn_error("d","Also broke."); assert(s.view==ANSWER_REVIEW);
    // A different message replacing the error view must not inherit its 8 s timer.
    reset(); fake_ms=9000; ui_turn_error("b","The build crashed.");
    fake_ms=14000; view(MESSAGE); fake_ms=17000; surface_tick(fake_ms); assert(s.view==MESSAGE);
    // An empty failure still says something.
    reset(); fake_ms=9000; ui_turn_error("b","");
    assert(!strcmp(s.notice[0].summary,"The turn failed") && !strcmp(s.message,"The turn failed"));
    ui_turn_error("c",NULL); assert(!strcmp(s.message,"The turn failed"));
    puts("Notification tiers: alert/list/silent, old-daemon flags, face, one news row per agent, 6 h expiry and 8 s error PASS");

    // A question outlives news: a turn's summary, a failure or a drawer's news row about the same agent lands beside
    // its open question, never in its place, and each row keeps its own read token.
    cable_notif_t asked={.agent_id="b",.name="B",.summary="Ship it?",.question=true,.read_token="question-1"};
    reset(); ui_notif_replace(&asked,1);
    ui_notify_summary("b","B","M2","Built.","list",false,false);
    assert(s.notice_count==2 && s.notice[0].question && !strcmp(s.notice[1].summary,"Built."));
    ui_turn_error("b","The build crashed.");
    assert(s.notice_count==2 && s.notice[0].question && s.notice[1].failed);
    cable_notif_t beside[2]={
        {.agent_id="b",.name="B",.summary="Built.",.read_token="turn-1"},
        {.agent_id="b",.name="B",.summary="Ship it?",.question=true,.read_token="question-1"}};
    ui_notif_replace(beside,2);
    assert(s.notice_count==2 && !strcmp(s.notice[0].read_token,"question-1") && !strcmp(s.notice[1].read_token,"turn-1"));
    // The desktop reading the news row clears that row, not the question beside it.
    ui_notif_read("b","turn-1"); assert(s.notice_count==1 && s.notice[0].question);
    // Both rows read before a receipt goes out: each keeps its own.
    reset(); ui_notif_replace(beside,2); congestion=true;
    notice_mark_read(&s.notice[0]); notice_mark_read(&s.notice[1]);
    int receipts=0; for (int i=0;i<NOTICES;i++) receipts+=s.notice_reads[i].pending;
    assert(receipts==2); congestion=false;
    // The card being read, the news row, stays in place as another agent's news arrives, and as a drawer that names
    // only its agent's question replaces the rest.
    reset(); ui_notif_replace(beside,2); ui_notif_open(); s.offset=1;
    ui_notify_summary("c","C","M2","Done.","list",false,false);
    assert(s.notice_count==3 && !strcmp(s.notice[s.offset].agent_id,"b") && !s.notice[s.offset].question);
    notice_mark_read(&s.notice[s.offset]); ui_notif_replace(&asked,1);
    assert(s.notice_count==2 && !strcmp(s.notice[s.offset].agent_id,"b") && !s.notice[s.offset].question);
    // The question's row goes alone too: read on the desktop, closed elsewhere or answered here, the news beside it stays.
    reset(); ui_notif_replace(beside,2);
    ui_notif_read("b","question-1"); assert(s.notice_count==1 && !s.notice[0].question);
    reset(); ui_notif_replace(beside,2);
    ui_question_close("b","request-1"); assert(s.notice_count==1 && !s.notice[0].question);
    // The person opened question A of the agent, which then asked B: B's close takes B's row, the news stays.
    reset(); ui_notif_replace(beside,2); strcpy(s.q.agent,"b"); strcpy(s.q.request,"A");
    ui_question_close("b","B"); assert(s.notice_count==1 && !s.notice[0].question);
    // A close while the agent's question screen still loads takes the row and the loading screen.
    reset(); ui_notif_replace(beside,2); strcpy(s.q.agent,"b"); s.q.loading=true; s.view=QUESTION;
    ui_question_close("b","B"); assert(s.notice_count==1 && !s.notice[0].question && s.view==HOME && !s.q.loading);
    reset(); ui_notif_replace(beside,2);
    strcpy(s.q.agent,"b"); strcpy(s.q.fetch,"fetch-1"); strcpy(s.q.token,"token-1"); s.q.valid=s.q.pending=true;
    {
        cJSON fields[]={
            {.string="agentId",.type=JSTRING,.valuestring="b"},
            {.string="requestId",.type=JSTRING,.valuestring="fetch-1"},
            {.string="token",.type=JSTRING,.valuestring="token-1"},
            {.string="ok",.type=JTRUE}};
        for(int i=0;i<3;i++)fields[i].next=&fields[i+1];
        cJSON receipt={.child=fields}; ui_answer_receipt(&receipt);
    }
    assert(!s.q.valid && s.notice_count==1 && !s.notice[0].question);
    // News about the agent keeps the read of its question's row: the receipt still goes out, and the row stays read.
    reset(); ui_notif_replace(&asked,1); congestion=true; notice_mark_read(&s.notice[0]);
    ui_notify_summary("b","B","M2","Built.","list",false,false); ui_turn_error("b","The build crashed.");
    receipts=0; for (int i=0;i<NOTICES;i++) receipts+=s.notice_reads[i].pending;
    assert(receipts==1); congestion=false;
    ui_notif_replace(&asked,1); assert(s.notice_count==1 && s.notice[0].read_on_dial);
    puts("Notification beside a question: summary, failure, drawer tokens, desktop read, receipts and the card being read PASS");
    reset();
}

static void tab_frame_checks(void) {
    static uint16_t full[466*466], delta[466*466], patch[466*466];
    ht_scene_t previous={0};
    workspace_setup();
    snprintf(s.tabs[1].name,sizeof s.tabs[1].name,"%s","Device firmware and voice interaction experiments");
    strcpy(s.tabs[2].name,"Caf\xc3\xa9 / infrastructure");
    dispatch((action_t){.kind=A_TABS});
    for(int position=-80;position<=3*HT_TAB_PITCH+80;position+=17) {
        tab_carousel.position=position; scene_take();
        ht_damage_t damage; ht_damage(position==-80 ? NULL : &previous,&scene,&damage);
        for(int i=0;i<damage.count;i++) {
            ht_rect_t r=damage.rect[i]; ht_raster(&scene,r,patch);
            for(int y=0;y<r.h;y++) memcpy(delta+(r.y+y)*466+r.x,patch+y*r.w,(size_t)r.w*2);
        }
        ht_raster(&scene,(ht_rect_t){0,0,466,466},full);
        assert(!memcmp(full,delta,sizeof full));
        uint16_t bg=(uint16_t)((BG>>8)|(BG<<8));
        for(int y=0;y<466;y++) for(int x=0;x<466;x++) if(full[y*466+x]!=bg)
            assert((x-233)*(x-233)+(y-233)*(y-233)<232*232);
        previous=scene;
    }
    puts("tab frames: long/UTF-8 names, bounds, clipped movement and exact partial redraw PASS");
    reset();
}

// Whether any run of the face says `needle`.
static bool scene_says(const char *needle) {
    for (int i = 0; i < scene.count; i++) if (strstr(scene.runs[i].text, needle)) return true;
    return false;
}
// The resting face drawn afresh `n` times (a retry status in between ends it, so the next one picks its line again):
// how many of those faces carried one of focus.c's lines that ask the agent for something.
static int rest_invitations(int n) {
    static const char *const asks[] = {"Tap to talk", "Say the word", "Ask away", "Let's build it", "Do anything",
        "What's next?", "Ready when you are", "Make it happen", "Start something", "Your move"};
    int seen = 0;
    for (int k = 0; k < n; k++) {
        fake_ms += 1000; s.voice_retry_until = fake_ms + 2000; scene_take();
        s.voice_retry_until = 0; scene_take();
        bool ask = false;
        for (unsigned i = 0; i < sizeof asks / sizeof asks[0]; i++) if (scene_says(asks[i])) ask = true;
        seen += ask;
    }
    return seen;
}
/*
 * THE APPS PICKER (spec 2026-11-14-dial-app-filter, mockup dial-app-filter section 1): in the machine view, with the
 * daemon naming the apps, a hold on the face opens APPS on the shown app, the TABS carousel; only Done or a tap on a
 * page picks, and the picker follows the list by app id.
 */
static const cable_app_t picker_rows[3] = {{"ghostty", "Ghostty", 3, 0}, {"vscode", "VS Code", 2, 1}, {"orca", "Orca", 1, 0}};
static void picker_setup(int n, const char *shown) {
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); fake_ms = 1000;
    ui_fleet_set_view(true); ui_apps_replace(picker_rows, n, shown); scene_take();
}
static void hold_at(int x, int y) {
    fake_ms += 1000; habitat_touch(true, x, y, fake_ms); surface_tick(fake_ms + 700);
    habitat_touch(false, x, y, fake_ms + 760); scene_take();
}
static void picker_swipe(int from, int to) {
    fake_ms += 1000; habitat_touch(true, from, 233, fake_ms); habitat_touch(true, to, 233, fake_ms + 100);
    habitat_touch(false, to, 233, fake_ms + 150); surface_tick(fake_ms + 600); scene_take();
}
// The run that says `text` in `font`, or NULL.
static const ht_run_t *run_in(const char *text, const ht_font_t *font) {
    for (int i = 0; i < scene.count; i++) if (!strcmp(scene.runs[i].text, text) && scene.runs[i].font == font) return &scene.runs[i];
    return NULL;
}
// How many of `faces` fresh relaxing faces (Claude, a new name each) say `line` on the lower arc.
static int hint_says(const char *line, int faces) {
    int n = 0;
    for (int i = 0; i < faces; i++) {
        snprintf(s.agents[0].name, sizeof s.agents[0].name, "Agent %d", i); fake_ms += 977; scene_take();
        for (int k = 0; k < scene.count; k++) n += scene.runs[k].arc == 2 && !strcmp(scene.runs[k].text, line);
    }
    return n;
}
static void app_picker_checks(const char *dir) {
    // A hold in the machine view with apps opens APPS on the shown app, and sends nothing.
    picker_setup(3, "vscode"); hold_at(233, 230);
    assert(s.view == APPS && ht_tab_carousel_index(&app_carousel) == 1 && !app_picks);
    {
        // The header APPS (focus_header: a letter a run at y 62), the name in the tab page's green Inter 44, "2 agents" in
        // grey Inter 25 under it and " · 1 waiting" in the accent beside it, Done at y 400.
        const ht_run_t *name = run_in("VS Code", &ht_lv_inter_44.base), *count = run_in("2 agents", &ht_lv_inter_25.base),
                       *wait = run_in(" \xc2\xb7 1 waiting", &ht_lv_inter_25.base);
        assert(run_in("A", &ht_lv_inter_20.base) && run_in("A", &ht_lv_inter_20.base)->y == 62);
        assert(name && name->fg == color(HT_THEME_VOICE) && name->y == 207 + (52 - ht_lv_inter_44.base.height) / 2);
        assert(count && count->fg == DIM && wait && wait->fg == ACCENT && wait->y == count->y && wait->x > count->x);
        assert(count->y > name->y + ht_lv_inter_44.base.height / 2 && count->y < 300);
        int mid = (count->x + wait->x + ht_measure(&ht_lv_inter_25.base, wait->text)) / 2;
        assert(abs(mid - 233) <= 1);   // the two runs are one line, centred
        bool done = false;
        for (int i = 0; i < scene.count; i++) done |= !strcmp(scene.runs[i].text, HT_DONE) && scene.runs[i].y == 400;
        assert(done && action_enabled(A_APP_DONE));
        // the run count holds while the finger drags the pages
        int runs = scene.count;
        for (int d = -200; d <= 200; d += 40) {
            int keep = app_carousel.position; app_carousel.position = keep + d;
            ht_scene_t dragged; ht_scene_clear(&dragged, BG); s.hit_count = 0; render_apps(&dragged);
            assert(dragged.count == runs);
            app_carousel.position = keep;
        }
        FOCUS_PAGE("apps-waiting");
    }
    // Ghostty: "3 agents" and no waiting run; the next page, VS Code, peeks in at the right in the neighbours' Inter 28.
    picker_setup(3, "ghostty"); hold_at(233, 230);
    assert(s.view == APPS && run_in("Ghostty", &ht_lv_inter_44.base) && run_in("3 agents", &ht_lv_inter_25.base) && !scene_says("waiting"));
    assert(run_in("V", &ht_lv_inter_28.base) && run_in("V", &ht_lv_inter_28.base)->x > 233);
    FOCUS_PAGE("apps");
    // One agent: "1 agent".
    picker_setup(3, "orca"); hold_at(233, 230); assert(run_in("1 agent", &ht_lv_inter_25.base));
    // One app: one page, nothing peeks in.
    picker_setup(1, "ghostty"); hold_at(233, 230);
    assert(s.view == APPS && app_carousel.count == 1);
    for (int i = 0; i < scene.count; i++) assert(scene.runs[i].font != &ht_lv_inter_28.base || !scene.runs[i].text[0]);
    FOCUS_PAGE("apps-one");
    // With a window the hold opens TABS; in the machine view without apps (an older daemon) too, which says No tabs yet.
    picker_setup(3, "ghostty"); ui_fleet_set_view(false); hold_at(233, 230); assert(s.view == TABS);
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); fake_ms = 1000; ui_fleet_set_view(true); scene_take();
    hold_at(233, 230); assert(s.view == TABS && run_in("No tabs yet.", &ht_lv_inter_30.base));
    // Apps known and none listed: the hold opens nothing, the face stays.
    picker_setup(0, ""); hold_at(233, 230); assert(s.view == HOME && !scene_says("No tabs yet."));
    // Browsing sends nothing; Done sends app.pick for the page in the middle and returns to the face.
    picker_setup(3, "ghostty"); hold_at(233, 230);
    picker_swipe(300, 200); assert(s.view == APPS && ht_tab_carousel_index(&app_carousel) == 1 && !app_picks);
    fake_ms += 1000; tap(fake_ms, 233, 420);
    assert(app_picks == 1 && !strcmp(app_target, "vscode") && s.view == HOME);
    // A tap on a page sends app.pick for that page: the chosen one, or the neighbour peeking in.
    picker_setup(3, "ghostty"); hold_at(233, 230);
    fake_ms += 1000; tap(fake_ms, 415, 233); assert(app_picks == 1 && !strcmp(app_target, "vscode") && s.view == HOME);
    picker_setup(3, "orca"); hold_at(233, 230);
    fake_ms += 1000; tap(fake_ms, 233, 233); assert(app_picks == 1 && !strcmp(app_target, "orca") && s.view == HOME);
    // Done on the shown app sends its pick and the face is as it was: the same agent, nothing waiting to land.
    picker_setup(3, "vscode"); s.active = 1; scene_take(); hold_at(233, 230);
    fake_ms += 1000; tap(fake_ms, 233, 420);
    assert(app_picks == 1 && !strcmp(app_target, "vscode") && s.view == HOME && s.active == 1 && !s.app_landing[0]);
    ui_land_after_reload(); assert(s.active == 1);
    // After a pick the first agent of the new list is on the face: the host answers with apps, then the app's ring.
    picker_setup(3, "ghostty"); s.active = 1; scene_take(); hold_at(233, 230);
    picker_swipe(300, 200); fake_ms += 1000; tap(fake_ms, 233, 420); assert(app_picks == 1 && s.view == HOME);
    ui_land_after_reload(); assert(s.active == 1);   // a ring of the old app before the answer lands nothing
    ui_apps_replace(picker_rows, 3, "vscode");
    { ui_project_set_name("c", "Agent C"); ui_project_set_name("d", "Agent D");
      ui_project_remove("b"); ui_project_remove("a");
      const char *order[2] = {"d", "c"}; ui_project_apply_order(order, 2); }
    assert(!strcmp(active()->id, "c"));   // the reconcile alone would keep the old place
    ui_land_after_reload(); assert(!strcmp(active()->id, "d") && s.view == HOME && !s.app_landing[0]);
    ui_land_after_reload(); assert(!strcmp(active()->id, "d"));
    // A pick the host ignored (it answered with another app shown) lands nothing later, when that app is shown anyway.
    picker_setup(3, "ghostty"); s.active = 1; scene_take(); hold_at(233, 230);
    picker_swipe(300, 200); fake_ms += 1000; tap(fake_ms, 233, 420); assert(app_picks == 1 && s.app_landing[0]);
    ui_apps_replace(picker_rows, 3, "ghostty"); assert(!s.app_landing[0]);
    ui_apps_replace(picker_rows, 3, "vscode"); ui_land_after_reload(); assert(s.active == 1);
    // A push while open keeps the app by id: on VS Code, a new list puts Orca before it.
    picker_setup(3, "vscode"); hold_at(233, 230);
    { const cable_app_t moved[3] = {picker_rows[0], picker_rows[2], picker_rows[1]};
      ui_apps_replace(moved, 3, "vscode"); scene_take();
      assert(s.view == APPS && ht_tab_carousel_index(&app_carousel) == 2 && run_in("VS Code", &ht_lv_inter_44.base)); }
    // The page of an app that went closes up: the next one takes its place.
    { const cable_app_t gone[2] = {picker_rows[0], picker_rows[2]};
      ui_apps_replace(gone, 2, "ghostty"); scene_take();
      assert(s.view == APPS && app_carousel.count == 2 && run_in("Orca", &ht_lv_inter_44.base)); }
    // A list that became empty closes the picker.
    ui_apps_replace(picker_rows, 0, ""); assert(s.view == HOME);
    // A window opening closes APPS; a dropped link (the apps forgotten) too.
    picker_setup(3, "ghostty"); hold_at(233, 230); assert(s.view == APPS);
    ui_fleet_set_view(false); assert(s.view == HOME);
    picker_setup(3, "ghostty"); hold_at(233, 230); assert(s.view == APPS);
    ui_apps_forget(); assert(s.view == HOME);
    // The face's hint says what a hold does (the PM, 2026-11-15): "Hold for apps" where it opens APPS, "Hold for tabs"
    // with a window and from a daemon that names no apps; as often as "Hold for tabs" was, and also on a face without voice.
    for (int mode = 0; mode < 4; mode++) {
        reset(); fake_ms = 1000; strcpy(s.agents[0].engine, "claude");
        if (mode != 1) ui_fleet_set_view(true);
        if (mode != 2) ui_apps_replace(picker_rows, 3, "ghostty");
        if (mode == 3) ui_project_set_host_caps("a", "zellij", CABLE_CAP_S);
        int apps = hint_says("Hold for apps", 120), tabs = hint_says("Hold for tabs", 120);
        if (mode == 0 || mode == 3) assert(apps > 10 && !tabs);
        else assert(tabs > 10 && !apps);
    }
    // The resting line of an engine with no relaxing scene follows the same rule: "Hold to switch apps", as often.
    for (int mode = 0; mode < 4; mode++) {
        reset(); fake_ms = 1000; strcpy(s.agents[0].engine, "cursor");
        if (mode != 1) ui_fleet_set_view(true);
        if (mode != 2) ui_apps_replace(picker_rows, 3, "ghostty");
        if (mode == 3) ui_project_set_host_caps("a", "zellij", CABLE_CAP_S);
        int apps = 0, tabs = 0;
        for (int k = 0; k < 120; k++) {
            fake_ms += 1000; s.voice_retry_until = fake_ms + 2000; scene_take();
            s.voice_retry_until = 0; scene_take();
            // The line wraps over two runs ("Hold to switch " / "apps"): read the face as one text.
            char face[1024] = "";
            for (int q = 0; q < scene.count; q++) strncat(face, scene.runs[q].text, sizeof face - strlen(face) - 1);
            apps += !!strstr(face, "Hold to switch apps"); tabs += !!strstr(face, "Hold to switch tabs");
        }
        if (mode == 0 || mode == 3) assert(apps > 10 && !tabs);
        else assert(tabs > 10 && !apps);
    }
    puts("APPS picker: a hold in the machine view opens it on the shown app, pages drawn as the mockup, picks only on Done or a tap, kept by app id; the hints say Hold for apps and Hold to switch apps PASS");
}
/*
 * THE TABS | APPS SWITCH (spec 2026-11-18-dial-tabs-apps-switch, mockup tabs-apps-options "2 · Pill"): on the window's
 * tab, with the daemon's apps.switch and another app with agents, the TABS title is a pill. Its APPS cell flips to the
 * other apps, a pick there turns the dial to that app, and its TABS cell goes back.
 */
static void switch_setup(int n) {
    workspace_setup(); ht_character_select(&character, HT_CHARACTER_FOCUS); fake_ms = 1000;
    host_features |= CABLE_FEATURE_APPS_SWITCH; ui_apps_replace(picker_rows, n, "harness"); scene_take();
}
// TABS from a hold, then a tap on the pill's APPS.
static void switch_apps(void) {
    switch_setup(3); hold_at(233, 230); fake_ms += 1000; tap(fake_ms, 275, 76);
}
static const hit_t *hit_of(action_kind_t action) {
    for (int i = 0; i < s.hit_count; i++) if (s.hits[i].action == action) return &s.hits[i];
    return NULL;
}
static bool hit_is(const hit_t *h, int x, int y, int w, int height) {
    return h && h->rect.x == x && h->rect.y == y && h->rect.w == w && h->rect.h == height;
}
// The title's letters: Inter 20 runs at y 62, in order.
static int title_letters(const ht_run_t **letters, int cap) {
    int n = 0;
    for (int i = 0; i < scene.count; i++)
        if (scene.runs[i].font == &ht_lv_inter_20.base && scene.runs[i].y == 62 && scene.runs[i].text[0] && n < cap)
            letters[n++] = &scene.runs[i];
    return n;
}
// The pill, `apps` its selected cell: two boxes, eight letters each word centred in its 84 px cell, and the two hits.
static void pill_is(bool apps) {
    static const char *const word[8] = {"T", "A", "B", "S", "A", "P", "P", "S"};
    const ht_run_t *outer = NULL, *cell = NULL, *letters[16];
    for (int i = 0; i < scene.count; i++) {
        if (scene.runs[i].box.h == 36) { assert(!outer); outer = &scene.runs[i]; }
        if (scene.runs[i].box.h == 30) { assert(!cell); cell = &scene.runs[i]; }
    }
    assert(outer && outer->x == 149 && outer->y == 58 && outer->w == 168 && outer->box.radius == 18);
    assert(outer->box.fill == BG && outer->box.border == color(0x2c2c2c));
    assert(cell && cell->x == (apps ? 233 : 152) && cell->y == 61 && cell->w == 81 && cell->box.radius == 15);
    assert(cell->box.fill == color(0x1e1e1e) && cell->box.border == color(0x1e1e1e));
    assert(outer < cell);   // the cell is drawn over the pill
    assert(title_letters(letters, 16) == 8);
    for (int i = 0; i < 8; i++) {
        bool on = (i >= 4) == apps;
        assert(!strcmp(letters[i]->text, word[i]) && cell < letters[i]);   // the letters over the cell
        assert(letters[i]->fg == color(on ? 0x8a8a8a : 0x3a3a3a) && letters[i]->bg == (on ? color(0x1e1e1e) : BG));
    }
    assert(letters[0]->x == 161 && letters[4]->x == 245);
    for (int w = 0; w < 2; w++)
        assert(letters[w * 4 + 3]->x + ht_measure(&ht_lv_inter_20.base, letters[w * 4 + 3]->text) - letters[w * 4]->x == 59);
    const hit_t *tabs = hit_of(A_SWITCH_TABS), *other = hit_of(A_SWITCH_APPS);
    assert(hit_is(tabs, 83, 30, 150, 78) && tabs->enabled == apps);
    assert(hit_is(other, 233, 30, 150, 78) && other->enabled == !apps);
}
// Today's title: four grey letters, no pill and no switch.
static void plain_title_is(const char *title) {
    const ht_run_t *letters[16];
    int n = title_letters(letters, 16);
    assert(n == 4);
    for (int i = 0; i < n; i++) assert(letters[i]->text[0] == title[i] && letters[i]->fg == color(0x4c4c4c));
    for (int i = 0; i < scene.count; i++) assert(scene.runs[i].box.h != 36);
    assert(!hit_of(A_SWITCH_TABS) && !hit_of(A_SWITCH_APPS));
}
static bool runs_same(const ht_scene_t *a, const ht_scene_t *b) {
    if (a->count != b->count) return false;
    for (int i = 0; i < a->count; i++) {
        const ht_run_t *p = &a->runs[i], *q = &b->runs[i];
        if (strcmp(p->text, q->text) || p->x != q->x || p->y != q->y || p->fg != q->fg || p->bg != q->bg || p->font != q->font)
            return false;
    }
    return true;
}
static void apps_switch_checks(const char *dir) {
    // A hold in the window view opens TABS on the desktop's tab, the title a pill with TABS filled; nothing is sent.
    switch_setup(3); hold_at(233, 230);
    assert(s.view == TABS && ht_tab_carousel_index(&tab_carousel) == 1 && !tab_switches && !app_picks);
    pill_is(false);
    assert(scene.count == 29);
    host_features &= ~CABLE_FEATURE_APPS_SWITCH; scene_take();
    assert(scene.count == 29 - 6); plain_title_is("TABS");
    host_features |= CABLE_FEATURE_APPS_SWITCH;
    FOCUS_PAGE("tabs-switch");
    // Tap APPS: the other apps on the first page (Harness is shown and not listed), APPS filled, no pick.
    fake_ms += 1000; tap(fake_ms, 275, 76);
    assert(s.view == APPS && !s.machine_view && ht_tab_carousel_index(&app_carousel) == 0 && !app_picks && !tab_switches);
    assert(run_in("Ghostty", &ht_lv_inter_44.base) && run_in("3 agents", &ht_lv_inter_25.base));
    pill_is(true);
    assert(scene.count == 31);
    for (int d = -200; d <= 200; d += 40) {
        int keep = app_carousel.position; app_carousel.position = keep + d;
        ht_scene_t dragged; ht_scene_clear(&dragged, BG); s.hit_count = 0; render_apps(&dragged);
        assert(dragged.count == 31);
        app_carousel.position = keep;
    }
    FOCUS_PAGE("apps-switch");
    // Browsing sends nothing; Done picks the page in the middle and the face waits for that app's first agent.
    picker_swipe(300, 200); assert(s.view == APPS && ht_tab_carousel_index(&app_carousel) == 1 && !app_picks);
    fake_ms += 1000; tap(fake_ms, 233, 420);
    assert(app_picks == 1 && !strcmp(app_target, "vscode") && s.view == HOME && !strcmp(s.app_landing, "vscode"));
    // A tap on a page picks that page.
    switch_apps(); fake_ms += 1000; tap(fake_ms, 233, 233);
    assert(app_picks == 1 && !strcmp(app_target, "ghostty") && s.view == HOME);
    // Tap TABS: back to TABS on the desktop's tab, TABS filled, nothing sent.
    switch_apps(); picker_swipe(300, 200); fake_ms += 1000; tap(fake_ms, 191, 76);
    assert(s.view == TABS && ht_tab_carousel_index(&tab_carousel) == 1 && !app_picks && !tab_switches);
    pill_is(false);
    // The selected cell, a swipe over the pill and a hold on it do nothing.
    switch_setup(3); hold_at(233, 230);
    fake_ms += 1000; tap(fake_ms, 191, 76);
    fake_ms += 1000; habitat_touch(true, 275, 76, fake_ms); habitat_touch(true, 175, 76, fake_ms + 100);
    habitat_touch(false, 175, 76, fake_ms + 150); surface_tick(fake_ms + 600); scene_take();
    hold_at(275, 76);
    assert(s.view == TABS && ht_tab_carousel_index(&tab_carousel) == 1 && !app_picks && !tab_switches);
    pill_is(false);
    switch_apps(); fake_ms += 1000; tap(fake_ms, 275, 76);
    fake_ms += 1000; habitat_touch(true, 275, 76, fake_ms); habitat_touch(true, 175, 76, fake_ms + 100);
    habitat_touch(false, 175, 76, fake_ms + 150); surface_tick(fake_ms + 600); scene_take();
    assert(s.view == APPS && ht_tab_carousel_index(&app_carousel) == 0 && !app_picks && !tab_switches);
    pill_is(true);
    // The switch remembers nothing: from APPS, TABS, Done, and the next hold opens TABS again.
    switch_apps(); fake_ms += 1000; tap(fake_ms, 191, 76);
    fake_ms += 1000; tap(fake_ms, 233, 420); assert(s.view == HOME);
    hold_at(233, 230); assert(s.view == TABS); pill_is(false);
    // No pill: (a) a daemon without apps.switch that sends apps; (b) no other app; (c) no apps yet; (d) the machine
    // view without apps. The hold opens today's TABS and the pill's place does nothing.
    for (int mode = 0; mode < 4; mode++) {
        static ht_scene_t face;
        workspace_setup(); fake_ms = 1000;
        if (mode) host_features |= CABLE_FEATURE_APPS_SWITCH;
        if (mode == 3) ui_fleet_set_view(true);
        scene_take(); face = scene;
        if (mode < 2) ui_apps_replace(picker_rows, mode ? 0 : 3, "harness");
        scene_take();
        if (!mode) assert(runs_same(&face, &scene));   // what old firmware does with the new daemon: the face as before
        hold_at(233, 230); assert(s.view == TABS); plain_title_is("TABS");
        fake_ms += 1000; tap(fake_ms, 275, 76); assert(s.view == TABS);
    }
    // No tabs yet: the pill is there too, so APPS stays one tap away.
    reset(); fake_ms = 1000; host_features |= CABLE_FEATURE_APPS_SWITCH; ui_apps_replace(picker_rows, 3, "harness"); scene_take();
    hold_at(233, 230); assert(s.view == TABS && run_in("No tabs yet.", &ht_lv_inter_30.base)); pill_is(false);
    FOCUS_PAGE("tabs-switch-empty");
    fake_ms += 1000; tap(fake_ms, 275, 76); assert(s.view == APPS);
    // The last other app going on the switch's APPS: back to TABS, on the desktop's tab, with the plain title.
    switch_apps(); assert(s.view == APPS);
    ui_apps_replace(picker_rows, 0, "harness"); scene_take();
    assert(s.view == TABS && ht_tab_carousel_index(&tab_carousel) == 1); plain_title_is("TABS");
    // Another app brought to the front on the Mac closes the switch's APPS to the face.
    switch_apps(); ui_fleet_set_view(true); assert(s.view == HOME);
    // The machine view's hold: today's APPS with its plain title, the feature on.
    picker_setup(3, "ghostty"); host_features |= CABLE_FEATURE_APPS_SWITCH; scene_take(); hold_at(233, 230);
    assert(s.view == APPS); plain_title_is("APPS"); assert(scene.count == 25);
    // A tab switch still loading when APPS is tapped: its roster lands and the switch's APPS stays open.
    switch_setup(3); hold_at(233, 230); picker_swipe(300, 200);
    assert(s.view == TABS && tab_switches == 1 && !strcmp(tab_target, "tab-2") && s.loading);
    fake_ms += 1000; tap(fake_ms, 275, 76); assert(s.view == APPS);
    { uint32_t serial = workspace.serial;
      ui_swarms_replace(s.tabs, s.tab_count, "tab-2");
      assert(ht_workspace_refresh(&workspace, serial, 10));
      ui_workspace_applied("tab-2", 11); ui_land_after_reload(); }
    assert(!s.loading && s.view == APPS);
    // A pick there before that tab lands leaves the tab: it is no longer waited for, so the face does not hold the
    // loading wordmark, and the view's turn, which sends no tabs, does not read as that tab gone.
    switch_setup(3); hold_at(233, 230); picker_swipe(300, 200);
    fake_ms += 1000; tap(fake_ms, 275, 76); fake_ms += 1000; tap(fake_ms, 233, 420);
    assert(app_picks == 1 && !strcmp(app_target, "ghostty") && s.view == HOME && !s.loading);
    ui_swarms_replace(NULL, 0, ""); scene_take();
    assert(s.view == HOME && !s.loading);
    // TABS again before that tab lands, by its cell or by the last other app going: on the tab being opened, so Done
    // does not switch the desktop back to the one the swipe left.
    for (int emptied = 0; emptied < 2; emptied++) {
        switch_setup(3); hold_at(233, 230); picker_swipe(300, 200);
        fake_ms += 1000; tap(fake_ms, 275, 76); assert(s.view == APPS);
        if (emptied) { ui_apps_replace(picker_rows, 0, "harness"); scene_take(); }
        else { fake_ms += 1000; tap(fake_ms, 191, 76); }
        assert(s.view == TABS && ht_tab_carousel_index(&tab_carousel) == 2 && s.loading);
        fake_ms += 1000; tap(fake_ms, 233, 420);
        assert(tab_switches == 1 && !strcmp(tab_target, "tab-2"));
    }
    puts("TABS | APPS switch: the pill on the window's TABS; its APPS lists the other apps and picks only on Done or a tap, TABS goes back; no feature or no app is today's TABS PASS");
}
/*
 * THE NEEDS SCREEN (Diego, 2026-11-30): when it takes the glass, and what a finger does there. One clock for the rows,
 * the ticks and the touches. A row is a letter, its id and its agent's ("a" and "b" are on the roster); a capital may
 * take the screen: "aBc" is a, b with `take`, c; p proceeds.
 */
// The rows whose letters are in `once` say it (C7).
static bool needs_rows_once(const char *letters, const char *once, uint32_t t) {
    ht_need_t rows[HT_NEEDS_MAX]={0};
    int count=0;
    for(;letters[count];count++) {
        char id[2]={(char)(letters[count]|0x20),0};
        rows[count]=needs_card(); COPY(rows[count].id,id); COPY(rows[count].agent,id); COPY(rows[count].name,id);
        rows[count].take=letters[count]<'a';
        rows[count].once=strchr(once,id[0])!=NULL;
        if(id[0]=='p') { rows[count].act=0; rows[count].where[0]=0; }
    }
    fake_ms=t;
    return ui_needs_replace(rows,count,count);
}
static bool needs_rows(const char *letters, uint32_t t) { return needs_rows_once(letters,"",t); }
static int needs_state(const char *id) {
    for(int i=0;i<needs.count;i++) if(!strcmp(needs.row[i].id,id)) return needs.row[i].state;
    return -1;
}
static bool needs_page_is(const char *id) {
    const ht_need_t *row=ht_needs_page(&needs);
    return s.view==NEEDS && row && !strcmp(row->id,id);
}
// The page beside, as a swipe turns to it.
static void needs_turn_to(const char *id) {
    int by=!strcmp(needs.row[needs.index+1<needs.count ? needs.index+1 : needs.index].id,id) ? 1 : -1;
    assert(ht_needs_turn(&needs,by) && needs_page_is(id)); ht_tab_carousel_reset(&needs_carousel,needs.count,needs.index);
}
static void needs_tick(uint32_t t) { fake_ms=t; surface_tick(t); }
static void needs_finger(bool down, int x, int y, uint32_t t) { fake_ms=t; habitat_touch(down,x,y,t); }
static void needs_touch(uint32_t t, int x, int y) { needs_finger(true,x,y,t); needs_finger(false,x,y,t+75); scene_take(); }
// A finger across the glass in 150 ms, and the time for what it moved to settle.
static void needs_drag(uint32_t t, int x0, int y0, int x1, int y1) {
    needs_finger(true,x0,y0,t);
    for(uint32_t i=1;i<=4;i++) needs_finger(true,x0+(x1-x0)*(int)i/4,y0+(y1-y0)*(int)i/4,t+i*30);
    needs_finger(false,x1,y1,t+150); scene_take();
    for(uint32_t i=1;i<=8;i++) { needs_tick(t+150+i*30); scene_take(); }
}
// The dial on that view, untouched since the clock began, at 10,000 ms.
static const int needs_views[]={HOME,AGENT,AGENTS,READER,INBOX,TABS,APPS,MACHINES,SETTINGS,MODELS,MESSAGE};
enum { NEEDS_VIEWS=sizeof needs_views/sizeof needs_views[0] };
static void needs_at(int v) {
    static const cable_notif_t news[3]={{.agent_id="b",.name="Site",.summary="The site is up."},
        {.agent_id="d",.name="Docs",.summary="The docs are up."},{.agent_id="e",.name="API",.summary="The API is up."}};
    if(v==TABS) workspace_setup();
    else if(v==APPS) picker_setup(3,"vscode");
    else reset();
    fake_ms=10000;
    if(v==TABS) tabs_open();
    else if(v==APPS) apps_open();
    else if(v==AGENTS) dispatch((action_t){.kind=A_AGENTS});
    else view(v);
    if(v==INBOX) { ui_notif_replace(news,3); s.offset=1; }
    if(v==SETTINGS) s.offset=2;
    if(v==MESSAGE) { COPY(s.title,"Harness"); COPY(s.message,"Nothing to undo."); }
    if(v==MODELS) { COPY(s.model_agent,"a"); s.model_count=-1; }
    scene_take(); wakes=queued=0; s.last_touch=0;
    assert(s.view==v);
}
// The screen on that row, by itself at 10,000 ms, or from the bell then.
static void needs_up(const char *letters, bool by_itself) {
    needs_at(HOME); needs_rows(letters,10000);
    if(by_itself) needs_tick(10000); else ui_notif_open();
    scene_take(); assert(s.view==NEEDS && needs.by_itself==by_itself);
}
// The button pressed and let go before it is held, on a glass that is on.
static void boot_tap(void) { ui_boot_pressed(false); ui_boot_released(); }
enum { BY_CROSS, BY_SWIPE, BY_BUTTON, WAYS_ASIDE };
static void needs_put_aside(int how, uint32_t t) {
    fake_ms=t;
    if(how==BY_CROSS) needs_touch(t,233,32);
    else if(how==BY_SWIPE) needs_drag(t,233,440,233,330);
    else boot_tap();
    needs_tick(t+500); scene_take();
}
// A row that may take the screen takes it from every view, goes back there, and never comes back by itself.
static void needs_take_checks(void) {
    for(int k=0;k<NEEDS_VIEWS;k++) for(int how=0;how<WAYS_ASIDE;how++) for(int night=0;night<2;night++) {
        int v=needs_views[k];
        needs_at(v); fake_asleep=s.muted=night; s.active=1;
        if(v==READER) s.offset=5;
        int offset=s.offset, tab=tab_switches;
        assert(!needs_rows("xY",10000) && s.view==v && !wakes);   // this row does not ring: it is the screen that wakes it
        needs_tick(10000);
        assert(needs_page_is("y") && needs.by_itself && wakes==1 && needs_state("y")==HT_NEED_OPENED);
        assert(needs_state("x")==HT_NEED_BEHIND && s.active==1);
        fake_asleep=false; scene_take(); assert(drawn("2/2"));
        needs_put_aside(how,10000+HT_NEEDS_DEAD_MS);
        assert(s.view==v && s.offset==offset && s.active==1 && needs_state("y")==HT_NEED_ASIDE && needs.count==2);
        // Nothing was used and nobody is told (`dial_used_*`); no picker picked anything.
        assert(!queued && !starts && !stops && !switches && !app_picks && tab_switches==tab && !notice_reads_sent);
        if(v==MESSAGE) assert(!strcmp(s.title,"Harness") && !strcmp(s.message,"Nothing to undo."));
        if(v==TABS) assert(ht_tab_carousel_index(&tab_carousel)==1);
        if(v==APPS) assert(ht_tab_carousel_index(&app_carousel)==1);
        // Whatever the list says of it again.
        needs_rows("xY",20000); needs_tick(20000); needs_rows("xy",21000); needs_rows("xY",22000); needs_tick(30000);
        assert(s.view==v && needs_state("y")==HT_NEED_ASIDE && wakes==1);
        // The bell brings it, at once and to a finger at once.
        ui_notif_open(); assert(needs_page_is("x") && !needs.by_itself);
        ht_needs_turn(&needs,1); scene_take(); needs_touch(30500,160,386);
        assert(presses==1 && !strcmp(press.text,"y") && press.value==HT_NEED_VOICE);
    }
    // Two ahead: the oldest first, the other once the screen was closed and the dial left alone for 2 s.
    for(int how=0;how<WAYS_ASIDE;how++) {
        needs_up("AB",true); assert(needs_page_is("a"));
        needs_put_aside(how,11000); needs_tick(12900);
        assert(s.view==HOME && needs_state("a")==HT_NEED_ASIDE && needs_state("b")==HT_NEED_AHEAD);
        needs_tick(13200); assert(needs_page_is("b"));
    }
    // Withdrawn while it waits, or gone: nothing opens.
    needs_at(STOP); needs_rows("A",10000); needs_tick(15000); needs_rows("a",16000); view(HOME); needs_tick(20000);
    assert(s.view==HOME && needs_state("a")==HT_NEED_BEHIND);
    needs_at(STOP); needs_rows("A",10000); needs_rows("",16000); view(HOME); needs_tick(20000); assert(s.view==HOME);
    reset();
    printf("needs: it takes the screen once from %d views, and goes back there with nothing sent PASS\n",NEEDS_VIEWS);
}
// D1 (Diego 2026-12-02): a row with take and no ring takes the screen from its own agent's face too, where the person sits
// with that agent; the page opens on that row and nothing beeps.
static void needs_own_face_checks(void) {
    static const int faces[]={HOME,AGENT};
    for(int k=0;k<2;k++) {
        needs_at(faces[k]); assert(!strcmp(face_id(),"a"));
        assert(!needs_rows("A",10000) && s.view==faces[k] && !wakes);   // no beep
        scene_take(); assert(!is_question("a") && pill_says("1"));   // its card is on the pill, not the face
        needs_tick(10000);
        assert(needs_page_is("a") && needs.by_itself && needs_state("a")==HT_NEED_OPENED && wakes==1);
        assert(!queued && !starts && !notice_reads_sent);
    }
    reset();
    puts("needs: a row with take and no ring takes the screen from its own agent's face, with no beep PASS");
}
// Diego 2026-12-03 (replaces D2): a card never shows on its agent's face. The face keeps the agent's last recap, the card
// stays behind the bell and on its page; an agent with no recap shows none, as without the card.
static void needs_card_face_checks(void) {
    ht_need_t card=need("3fa91c2e","a","Waiting \xc2\xb7 Merge it?",false);
    for(int took=0;took<2;took++) {
        needs_at(HOME); ui_project_emit("a","s","summary","Finished X","Finished X");
        card.take=took; ui_needs_replace(&card,1,1); scene_take();
        if(took) { needs_tick(12000); scene_take(); assert(needs_page_is("3fa91c2e")); needs_put_aside(BY_CROSS,13000); }
        assert(s.view==HOME && !strcmp(face_id(),"a"));
        assert(!is_question("a") && !question_prompt("a") && pill_says("1"));
        assert(drawn_anywhere("Finished X") && !drawn_anywhere("Merge it?") && !drawn_anywhere("Needs your answer"));
    }
    // Its ring, or the agent's next turn and recap, never bring it to the face; its page still has it.
    card.ring=true; card.take=false; ui_needs_replace(&card,1,1); scene_take();
    assert(!is_question("a") && drawn_anywhere("Finished X") && !drawn_anywhere("Merge it?"));
    ui_project_emit("a","s","processing","",NULL); ui_project_emit("a","s","done","",NULL);
    ui_project_emit("a","s","summary","Finished Y","Finished Y"); scene_take();
    assert(!is_question("a") && drawn_anywhere("Finished Y") && !drawn_anywhere("Merge it?"));
    ui_notif_open(); scene_take(); assert(needs_page_is("3fa91c2e") && drawn_anywhere("Merge it?"));
    // An agent with no recap: no bubble, as without the card.
    needs_at(HOME); card.ring=false; ui_needs_replace(&card,1,1); scene_take();
    assert(!is_question("a") && !drawn_anywhere("Merge it?") && !drawn_anywhere("Needs your answer") && pill_says("1"));
    reset();
    puts("needs: a card never shows on its agent's face, which keeps the agent's last recap PASS");
}
// Each thing the screen waits for, alone: the row stays ahead while it holds and opens once it is over.
static void needs_guard_checks(void) {
    enum { UNPLUGGED,UPDATE_SHOWN,UPDATE_WRITTEN,BOOT,VOICE_OPEN,VOICE_SENDING,VOICE_AUDIO,ASKS,CHOICES,ANSWER,ANSWERING,FORM_UP,
        DRAFTED,DRAFT_UP,DRAFT_MORE,SELECTS,SELECTED,PICKS_UP,CARRIES,STOPS,TAB_SWITCH,MACHINE_SWITCH,APP_SWITCH,
        PANE_SWITCH,VOICE_SAID,VOICE_ASKED,DRAFT_SAID,TRY_AGAIN,SWALLOWED,FINGER,GUARDS };
    for(int g=0;g<GUARDS;g++) {
        needs_at(SETTINGS); COPY(s.title,"Harness");
        switch(g) {
        case UNPLUGGED: s.connected=false; break;
        case UPDATE_SHOWN: view(OTA); break;
        case UPDATE_WRITTEN: fake_updating=true; break;
        case BOOT: s.loading=true; break;
        case VOICE_OPEN: view(VOICE); s.voice_open=true; break;
        case VOICE_SENDING: s.voice_waiting=true; break;
        case VOICE_AUDIO: recording=true; break;
        case ASKS: view(QUESTION); break;
        case CHOICES: view(CHOICE); break;
        case ANSWER: view(ANSWER_REVIEW); break;
        case ANSWERING: s.q.pending=true; break;
        case FORM_UP: view(FORM); break;
        case DRAFTED: draft.page.active=true; break;
        case DRAFT_UP: view(DRAFT); break;
        case DRAFT_MORE: view(DRAFT_OPTIONS); break;
        case SELECTS: view(SELECTION); break;
        case SELECTED: selection.active=true; break;
        case PICKS_UP: carry.pending=true; break;
        case CARRIES: carry.active=true; break;
        case STOPS: view(STOP); break;
        case TAB_SWITCH: workspace.phase=HT_WORKSPACE_WAIT_TAB; break;
        case MACHINE_SWITCH: COPY(s.pending_machine,"m2"); break;
        case APP_SWITCH: COPY(s.app_landing,"orca"); s.app_deadline=20001; break;
        case PANE_SWITCH: visit.pending=true; break;
        case VOICE_SAID: COPY(s.title,"Voice"); view(MESSAGE); break;
        case VOICE_ASKED: COPY(s.title,"Question changed"); view(MESSAGE); break;
        case DRAFT_SAID: COPY(s.title,"Draft"); view(MESSAGE); break;
        case TRY_AGAIN: view(AGENT); s.voice_retry_until=20001; break;   // a voice from a face that heard nothing
        case SWALLOWED: needs_finger(true,20,233,9000); habitat_touch_cancel(); s.last_touch=0; driver_held=true; break;
        case FINGER: needs_finger(true,20,233,10000); break;
        }
        int v=s.view;
        needs_rows("A",10000);
        for(uint32_t t=10000;t<=20000;t+=1000) { needs_tick(t); assert(s.view==v && needs_state("a")==HT_NEED_AHEAD && !wakes); }
        // It is over.
        s.connected=true; driver_held=fake_updating=s.loading=s.voice_open=s.voice_waiting=recording=s.q.pending=draft.page.active=false;
        selection.active=carry.pending=carry.active=visit.pending=false;
        workspace.phase=HT_WORKSPACE_IDLE; s.pending_machine[0]=s.app_landing[0]=0;
        if(g==FINGER) needs_finger(false,20,233,20000);
        else if(v!=SETTINGS) view(HOME);
        // A finger the driver swallowed is the last touch as it lifts, as any other is.
        if(g==FINGER || g==SWALLOWED) { needs_tick(21999); assert(s.view!=NEEDS); }
        needs_tick(22000); assert(needs_page_is("a"));
    }
    // What it does not wait for: any other message, a nap, the dial's quiet, an answer nobody confirmed.
    for(int k=0;k<4;k++) {
        needs_at(k ? HOME : MESSAGE); if(k==1) s.nap=true; else if(k==2) s.quiet=true; else if(k==3) s.q.pending=s.q.uncertain=true;
        needs_rows("A",10000); needs_tick(10000); assert(needs_page_is("a"));
    }
    // An app picked here whose ring never comes: 6 s, as a machine's answer is waited for; another pick has 6 s of its own.
    // Over the clock's wrap too. What lands after that lands as it did, with rows and with none.
    for(int rows=0;rows<2;rows++) for(int wrap=0;wrap<2;wrap++) {
        uint32_t at=wrap ? 0u-3000u : 20000;
        needs_at(APPS); fake_ms=at-4000; dispatch((action_t){.kind=A_APP,.id="orca"}); assert(s.view==HOME && !strcmp(s.app_landing,"orca"));
        fake_ms=at; apps_open(); dispatch((action_t){.kind=A_APP,.id="orca"}); assert(s.view==HOME); s.last_touch=at-5000;
        if(rows) needs_rows("A",at);
        needs_tick(at+5999); assert(s.view==HOME); needs_tick(at+6000); assert((s.view==NEEDS)==rows);
        assert(!strcmp(s.app_landing,"orca")); s.active=1; ui_apps_replace(picker_rows,3,"orca"); ui_land_after_reload();
        assert(!s.app_landing[0] && s.active==0 && (s.view==NEEDS)==rows);
    }
    // P2: the last touch is 2 s old. A contact that was taken back, the touch that wakes the glass and the button are touches.
    for(int touched=0;touched<4;touched++) {
        needs_at(SETTINGS); needs_rows("A",9000); fake_ms=10000;
        if(touched==0) { needs_finger(true,20,233,9900); needs_finger(false,20,233,10000); }
        else if(touched==1) { needs_finger(true,20,233,9900); fake_ms=10000; habitat_touch_cancel(); }
        else if(touched==2) { fake_asleep=true; habitat_touch_cancel(); fake_asleep=false; }
        else { ui_boot_pressed(false); view(SETTINGS); }
        needs_tick(10000+HT_NEEDS_QUIET_MS-1); assert(s.view==SETTINGS && needs_state("a")==HT_NEED_AHEAD);
        needs_tick(10000+HT_NEEDS_QUIET_MS); assert(needs_page_is("a"));
    }
    // A sensor that gives nothing but bad readings is no finger, so it keeps no card off the glass.
    needs_at(SETTINGS); needs_rows("A",9000);
    for(uint32_t t=9000;t<10000;t+=20) { fake_ms=t; habitat_touch_cancel(); }
    needs_tick(10000); assert(needs_page_is("a"));
    // The glass is looked at again as the 2 s end, and only for a row that may take it.
    needs_at(SETTINGS); needs_rows("A",9000); needs_finger(true,20,233,9900); needs_finger(false,20,233,10000); scene_take();
    fake_ms=11900; assert(habitat_next_wake_ms()==100);
    needs_rows("a",11900); assert(habitat_next_wake_ms()>100);
    needs_rows("A",11900); s.loading=true; assert(habitat_next_wake_ms()>100);
    reset();
    printf("needs: %d guards, each alone, and the last touch PASS\n",(int)GUARDS);
}
// P2: for 0.7 s what came by itself takes no touch and no button, and a contact that began before counts for nothing.
static void needs_dead_checks(void) {
    for(int late=0;late<3;late++) for(int spot=0;spot<6;spot++) {
        needs_up("Ab",true); uint32_t t=10000+(late ? late==1 ? HT_NEEDS_DEAD_MS-1 : HT_NEEDS_DEAD_MS : 0);
        bool counts=late==2;
        if(spot==0) { needs_finger(true,160,386,t); assert((s.pressed>=0)==counts); needs_finger(false,160,386,t+75); assert(presses==counts); }
        else if(spot==1) { needs_touch(t,233,230); assert(desktop_opens==counts && (s.view==NEEDS)==!counts); }
        else if(spot==2) { needs_touch(t,233,32); assert((s.view==NEEDS)==!counts); }
        else if(spot==3) { needs_drag(t,300,233,180,233); assert(needs_page_is(counts ? "b" : "a")); }
        else if(spot==4) { needs_drag(t,233,440,233,330); assert((s.view==NEEDS)==!counts); }
        else { fake_ms=t; boot_tap(); scene_take(); assert((s.view==NEEDS)==!counts && s.last_touch==t); }
        if(!counts) assert(!queued && needs_state("a")==HT_NEED_OPENED && needs_page_is("a"));
    }
    // A finger already on its way: felt before the screen opened, and read by the screen after.
    needs_up("A",true); fake_ms=10003; habitat_touch(true,160,386,9996); assert(s.pressed<0);
    fake_ms=10075; habitat_touch(false,160,386,10071); assert(!presses && needs_page_is("a"));
    // From the bell the person asked for it: it takes a finger at once. But not on a button the second tap of two on the bell,
    // which is there under it by then (a page with Voice alone has it in the middle).
    needs_up("a",false); needs_touch(10001,233,230); assert(desktop_opens==1);
    needs_up("a",false); needs_touch(10001,233,32); assert(s.view==HOME);
    for(int door=0;door<2;door++) for(int act=1;act<3;act++) {
        ht_need_t row=needs_card(); row.act=act==1 ? HT_NEED_VOICE : HT_NEED_VOICE|HT_NEED_CLARIFY;
        needs_at(door ? SETTINGS : HOME); ui_needs_replace(&row,1,1); scene_take();
        if(door) { fake_ms=10075; dispatch((action_t){.kind=A_INBOX}); scene_take(); } else needs_touch(10000,233,420);
        assert(needs_page_is("3fa91c2e")); int x=act==1 ? 233 : 300;
        needs_touch(10275,x,420); assert(!presses && needs_page_is("3fa91c2e"));
        needs_touch(10524,x,420); assert(!presses); needs_finger(true,x,420,10524); needs_finger(false,x,420,11600); assert(!presses);
        needs_touch(10525+450,x,420); assert(presses==1 && press.value==(act==1 ? HT_NEED_VOICE : HT_NEED_CLARIFY));
    }
    // The bell that opens nothing, over a recording, holds no tap back.
    needs_at(HOME); needs_rows("a",10000); needs_touch(10000,233,220); assert(s.view==VOICE); fake_ms=10500; ui_notif_open();
    needs_touch(10600,233,220); assert(stops==1);
    needs_up("A",false); fake_ms=10001; boot_tap(); assert(s.view==HOME);
    // The page that comes in the place of one that went came by itself, whoever opened the screen: a finger on the page
    // before presses nothing on it, nor does the next within 0.7 s. The page the person turned to is theirs at once.
    for(int bell=0;bell<2;bell++) for(int spot=0;spot<3;spot++) {
        static const int at[3][2]={{160,386},{233,230},{233,32}};
        needs_up("AB",!bell); needs_finger(true,at[spot][0],at[spot][1],15000); scene_take();
        needs_rows("B",15030); scene_take(); assert(needs_page_is("b") && s.pressed<0);
        needs_finger(false,at[spot][0],at[spot][1],15075); scene_take();
        assert(needs_page_is("b") && !presses && !desktop_opens);
        needs_touch(15030+HT_NEEDS_DEAD_MS-1,160,386); assert(!presses);
        fake_ms=15030+HT_NEEDS_DEAD_MS-1; boot_tap(); assert(needs_page_is("b"));
        needs_touch(15030+HT_NEEDS_DEAD_MS,160,386); assert(presses==1 && !strcmp(press.text,"b"));
    }
    needs_up("ab",false); needs_drag(15000,300,233,180,233); assert(needs_page_is("b"));
    needs_touch(15400,160,386); assert(presses==1 && !strcmp(press.text,"b"));
    // None left that may stand there: the finger that was on its way to the page starts no voice on the face that is
    // there instead.
    for(int others=0;others<2;others++) {
        needs_up(others ? "ab" : "a",false); needs_finger(true,160,386,15000); needs_rows(others ? "b" : "",15030); scene_take();
        assert(s.view==HOME);
        needs_finger(false,160,386,15075); needs_touch(15200,160,233); assert(!presses && !starts && s.view==HOME);
        needs_touch(16000,160,233); assert(starts==1);
    }
    reset();
    puts("needs: the first 0.7 s, an older contact, and the page that came by itself PASS");
}
// What lands while the screen is up leaves it under the finger: another row raises n/m, a focus, a list or a roster moves
// the agent alone.
static void needs_under_finger_checks(void) {
    static const char *const order[2]={"b","a"};
    for(int k=0;k<14;k++) {
        needs_up("ab",false); s.active=1; s.app_count=1; COPY(s.app_shown,"orca");
        cable_swarm_t tabs[1]={{.id="tab-9",.name="New",.panes=1,.agents=1}};
        needs_finger(true,160,386,11000); scene_take(); assert(s.pressed>=0); fake_ms=11030;
        switch(k) {
        case 0: ui_focus_project("a"); assert(s.active==0); break;
        case 1: ui_focus_project("off-roster"); assert(s.active==1); ui_project_set_name("off-roster","New"); ui_apply_pending_focus(); assert(s.active==2); break;
        case 2: ui_project_remove("b"); assert(s.active==0); break;
        case 3: ui_project_clear_all(); assert(s.active==-1); break;
        case 4: ui_project_apply_order(order,2); assert(s.active==0); break;
        case 5: s.loading=true; ui_land_after_reload(); assert(!s.loading); break;
        case 6: COPY(s.app_landing,"orca"); ui_land_after_reload(); assert(s.active==0); break;
        case 7: ui_swarms_replace(tabs,1,"tab-9"); break;
        case 8: ui_apps_replace(picker_rows,3,"orca"); ui_apps_forget(); break;
        case 9: ui_fleet_set_view(true); break;
        case 10: ui_notify_task_done("b","Site","M2","The site is up."); ui_notif_seen("b"); break;
        case 11: ui_set_connected(true); break;
        case 12: needs_rows("abC",11030); break;
        case 13: needs_rows("ab",11030); ui_question_show("a","Build","M2","q-1",NULL,false); break;
        }
        assert(needs_page_is("a") && s.pressed>=0); scene_take();
        needs_finger(false,160,386,11075); scene_take();
        assert(presses==1 && !strcmp(press.text,"a") && press.value==HT_NEED_VOICE && needs_page_is("a") && !queued);
        if(k==12) {
            assert(drawn("1/3") && needs_state("c")==HT_NEED_AHEAD);
            needs_tick(20000); assert(needs_page_is("a"));
            needs_put_aside(BY_CROSS,20100); needs_tick(22000); assert(s.view==HOME);
            needs_tick(22200); assert(needs_page_is("c"));
        }
    }
    // A drag goes on from where it is when a row comes, goes before it, or moves; and so does the settling.
    needs_up("ab",false); needs_finger(true,300,233,11000); needs_finger(true,250,233,11030); scene_take();
    int at=needs_carousel.position; assert(needs_carousel.touching && at>0);
    needs_rows("abC",11040); scene_take(); assert(needs_carousel.touching && needs_carousel.position==at && s.view==NEEDS);
    needs_finger(true,200,233,11060); needs_finger(false,200,233,11090); scene_take();
    for(uint32_t t=11100;t<11400;t+=30) { needs_tick(t); scene_take(); }
    assert(needs_page_is("b") && needs_carousel.position==HT_TAB_PITCH && needs_state("b")==HT_NEED_OPENED);
    needs_up("abc",false); ht_needs_turn(&needs,1); scene_take();
    needs_finger(true,300,233,11000); needs_finger(true,250,233,11030); scene_take(); at=needs_carousel.position;
    needs_rows("bc",11040); scene_take(); assert(needs_page_is("b") && needs_carousel.touching && needs_carousel.position==at-HT_TAB_PITCH);
    needs_finger(true,240,233,11050); assert(needs_carousel.position==60*HT_TAB_DRAG_GAIN);
    needs_finger(true,200,233,11060); needs_finger(false,200,233,11090); scene_take();
    for(uint32_t t=11100;t<11400;t+=30) { needs_tick(t); scene_take(); }
    assert(needs_page_is("c") && needs_carousel.position==HT_TAB_PITCH);
    needs_up("ab",false); needs_finger(true,300,233,11000); needs_finger(true,240,233,11050); needs_finger(false,240,233,11100);
    assert(needs_carousel.animating); needs_rows("abc",11110);
    for(uint32_t t=11120;t<11400;t+=30) { needs_tick(t); scene_take(); }
    assert(needs_page_is("b") && needs_carousel.position==HT_TAB_PITCH);
    needs_up("abcd",false); ht_needs_turn(&needs,1); scene_take();
    needs_finger(true,300,233,11000); needs_finger(true,240,233,11050); needs_finger(false,240,233,11100); needs_tick(11130);
    at=needs_carousel.position; assert(needs_carousel.animating && needs_carousel.target==2*HT_TAB_PITCH);
    needs_rows("bcd",11130); needs_tick(11130); assert(needs_carousel.position==at-HT_TAB_PITCH && needs_carousel.target==HT_TAB_PITCH);
    // A drag that ends on the page to the pixel has nothing to settle, and has turned it.
    needs_up("ab",false); needs_finger(true,300,233,11000); needs_finger(true,186,233,11200); needs_finger(false,186,233,11400); scene_take();
    assert(!needs_carousel.animating && needs_page_is("b") && needs_carousel.position==HT_TAB_PITCH);
    // The page it was settling on went, with the one it left or without: what is there is a page.
    needs_up("abc",false); ht_needs_turn(&needs,1); scene_take();
    needs_finger(true,200,233,11000); needs_finger(true,255,233,11050); needs_finger(false,255,233,11100);
    assert(needs_carousel.animating && !needs_carousel.target && needs_page_is("b"));
    needs_rows("bc",11110); for(uint32_t t=11120;t<11400;t+=30) { needs_tick(t); scene_take(); }
    assert(needs_page_is("b") && !needs_carousel.position);
    needs_up("abc",false); needs_finger(true,300,233,11000); needs_finger(true,245,233,11050); needs_finger(false,245,233,11100);
    assert(needs_carousel.animating && needs_carousel.target==HT_TAB_PITCH && needs_page_is("a"));
    needs_rows("a",11110); for(uint32_t t=11120;t<11400;t+=30) { needs_tick(t); scene_take(); }
    assert(needs_page_is("a") && !needs_carousel.position && drawn("a"));
    // The dragged page itself went: the contact is over, and turns nothing.
    needs_up("aBc",false); needs_finger(true,300,233,11000); needs_finger(true,240,233,11050); needs_rows("Bc",11060); scene_take();
    needs_finger(true,150,233,11090); needs_finger(false,150,233,11120);
    for(uint32_t t=11130;t<11500;t+=30) { needs_tick(t); scene_take(); }
    assert(needs_page_is("b") && !needs_carousel.position && !queued);
    needs_up("aBc",false); needs_finger(true,300,233,11000); needs_finger(true,240,233,11050); needs_rows("Bcd",11060); scene_take();
    assert(needs_page_is("b") && !needs_carousel.position && drawn("\xe2\x80\xba")); needs_finger(false,240,233,11120);
    for(uint32_t t=11130;t<11500;t+=30) { needs_tick(t); scene_take(); }
    assert(needs_page_is("b") && !needs_carousel.position && !queued);
    // A contact the sensor lost turns no page and leaves none between two.
    needs_up("ab",false); needs_finger(true,300,233,11000); needs_finger(true,200,233,11050); habitat_touch_cancel(); scene_take();
    assert(needs_page_is("a") && !needs_carousel.touching && !needs_carousel.position);
    // A row that went under the finger is not the one that took its place, wherever that one stands.
    needs_up("aB",false); needs_finger(true,233,230,11000); needs_rows("B",11020); needs_finger(false,233,230,11075);
    assert(!desktop_opens && needs_page_is("b"));
    // The row under the finger moved up the list as an older one went: the tap is still its own, and the arrow its side's.
    needs_up("abcd",false); ht_needs_turn(&needs,1); scene_take(); needs_finger(true,233,230,11000); needs_rows("bcd",11020); scene_take();
    needs_finger(false,233,230,11075); assert(desktop_opens==1 && !strcmp(last_queued.text,"b"));
    for(int side=0;side<2;side++) {
        needs_up("abcd",false); ht_needs_turn(&needs,2); scene_take(); needs_finger(true,side ? 436 : 30,233,11000);
        needs_rows("bcd",11020); scene_take(); needs_finger(false,side ? 436 : 30,233,11075);
        for(uint32_t t=11100;t<11400;t+=30) { needs_tick(t); scene_take(); }
        assert(needs_page_is(side ? "d" : "b") && !queued);
    }
    // Its page at another place and not drawn there yet, what is on the glass names other rows: a press waits for the redraw.
    // With the page where it was, the glass is right and a press counts.
    for(int spot=0;spot<4;spot++) for(int moved=0;moved<2;moved++) {
        static const int at[4][2]={{233,230},{160,386},{30,233},{436,233}};
        needs_up("abcd",false); needs_turn_to("b"); if(moved) needs_turn_to("c"); scene_take();
        needs_rows(moved ? "bcd" : "abc",11000);
        needs_finger(true,at[spot][0],at[spot][1],11010); needs_finger(false,at[spot][0],at[spot][1],11085);
        assert(desktop_opens==(!moved && spot==0) && presses==(!moved && spot==1) && !starts);
        for(uint32_t t=11100;t<11400;t+=30) { needs_tick(t); scene_take(); }
        if(moved) assert(needs_page_is("c") && !queued);
        else if(spot>1) assert(needs_page_is(spot==2 ? "a" : "c") && !queued);
        if(!moved) continue;
        needs_touch(12000,at[spot][0],at[spot][1]);   // drawn by now
        assert(desktop_opens==(spot==0) && presses==(spot==1) && (spot || !strcmp(last_queued.text,"c")) && (spot!=1 || !strcmp(press.text,"c")));
    }
    needs_up("ab",false); dispatch((action_t){.kind=A_NEED,.text="b"}); dispatch((action_t){.kind=A_NEED}); assert(!desktop_opens);
    view(HOME); dispatch((action_t){.kind=A_NEED,.text="a"}); dispatch((action_t){.kind=A_NEED_ASIDE}); assert(!desktop_opens && s.view==HOME);
    reset();
    puts("needs: what lands while a finger is on the page PASS");
}
/*
 * The row of the page that is up goes, and no Voice or Clarify of it is on its way (Diego, 2026-11-30: decisions 2 and 3):
 * the screen goes to another page that has been on it or may take it, else back to where it came from. A row behind the
 * bell (its agent's turn still runs, it is back from a restart, the person came to its agent) and one that was set aside
 * come from the bell alone.
 */
static void needs_gone_checks(void) {
    enum { BEHIND, WITHDRAWN, SET_ASIDE, MAY_TAKE, SEEN, WHYS };
    for(int k=0;k<NEEDS_VIEWS;k++) for(int why=0;why<WHYS;why++) for(int first=0;first<2;first++) {
        int v=needs_views[k];
        needs_at(v); s.active=1; int offset=s.offset, tab=tab_switches, up=1;
        if(why==SET_ASIDE) {
            needs_rows("B",10000); needs_tick(10000); assert(needs_page_is("b")); up++;
            dispatch((action_t){.kind=A_NEED_ASIDE}); needs_tick(11000); assert(s.view==v && needs_state("b")==HT_NEED_ASIDE);
        }
        bool take=why==WITHDRAWN || why==MAY_TAKE;   // b's too: whichever is the oldest opens
        needs_rows(first ? take ? "BA" : "bA" : take ? "AB" : "Ab",20000); needs_tick(20000); scene_take();
        const char *page=first && take ? "b" : "a", *other=first && take ? "a" : "b";
        assert(needs_page_is(page) && wakes==up);
        if(why==SEEN) { needs_turn_to("b"); needs_turn_to("a"); }
        int was=why==WITHDRAWN ? HT_NEED_BEHIND : needs_state(other);
        needs_rows(*other=='a' ? why==MAY_TAKE ? "A" : "a" : why==MAY_TAKE ? "B" : "b",30000); scene_take();
        if(why==MAY_TAKE || why==SEEN) {
            // It came by itself: for 0.7 s it takes no touch (P2).
            assert(needs_page_is(other) && needs_state(other)==HT_NEED_OPENED && drawn(other));
            needs_touch(30000+HT_NEEDS_DEAD_MS-1,160,386); assert(!presses);
            needs_touch(30000+HT_NEEDS_DEAD_MS,160,386); assert(presses==1 && !strcmp(press.text,other));
            continue;
        }
        assert(s.view==v && s.offset==offset && s.active==1 && needs_state(other)==was);
        needs_tick(40000); assert(s.view==v && needs_state(other)==was && wakes==up);
        assert(!queued && !starts && !switches && !app_picks && tab_switches==tab && !notice_reads_sent && !presses);
        ui_notif_open(); assert(needs_page_is(other));
    }
    reset();
    puts("needs: the page's row gone, what may stand in its place PASS");
}
static bool needs_queued_open(const char *agent, const char *row) {
    if(last_queued.kind!=A_DESKTOP || strcmp(last_queued.id,agent) || strcmp(last_queued.text,row)) return false;
    desktop_work(last_queued);
    return !strcmp(opened_row,row);
}
// A tap on the text (P1, P19): the agent opens, its row named, and the card stays behind the bell. A pane question's own
// screens, when the agent is on the roster.
static void needs_tap_checks(void) {
    static const struct { uint8_t kind, act; const char *agent; } rows[]={{HT_NEED_CARD,HT_NEED_VOICE|HT_NEED_CLARIFY,"b"},
        {HT_NEED_CARD,HT_NEED_VOICE,"gone"},{HT_NEED_CARD,0,"b"},{HT_NEED_WAIT,0,"b"},{HT_NEED_WAIT,0,"gone"},{HT_NEED_PANE,0,"gone"}};
    for(unsigned i=0;i<sizeof rows/sizeof rows[0];i++) for(int v=0;v<2;v++) {
        needs_at(v ? SETTINGS : HOME); ht_need_t row[2]={needs_card(),needs_card()};
        COPY(row[0].id,"w1234abc"); row[0].kind=rows[i].kind; row[0].act=rows[i].act; COPY(row[0].agent,rows[i].agent); COPY(row[1].id,"after");
        ui_needs_replace(row,2,2); ui_notif_open(); scene_take(); needs_touch(11000,233,230);
        assert(queued==1 && desktop_opens==1 && needs_queued_open(rows[i].agent,"w1234abc"));
        // The face is the agent that opens, at once, when it is on the roster. The card is where it was, and set aside.
        needs_tick(11100); assert(s.view==HOME && s.active==(strcmp(rows[i].agent,"b") ? 0 : 1));
        assert(needs.count==2 && needs_state("w1234abc")==HT_NEED_ASIDE);
        assert(!starts && !switches && !presses && !asked_agent[0]);
        needs_touch(11200,233,230); assert(!starts && s.view==HOME);   // the second tap of two talks to nobody
        ui_notif_open(); assert(needs_page_is("w1234abc"));
    }
    // A pane question of a roster agent: the dial moves to it first, as its screens read the agent on the face.
    ht_need_t pane=needs_card(); pane.kind=HT_NEED_PANE; pane.act=0; COPY(pane.id,"q1234abc"); COPY(pane.agent,"b");
    needs_at(HOME); ui_needs_replace(&pane,1,1); ui_notif_open(); scene_take(); needs_touch(11000,233,230); needs_tick(11100);
    assert(s.view==QUESTION && s.active==1 && !strcmp(asked_agent,"b") && !desktop_opens && needs_state("q1234abc")==HT_NEED_ASIDE);
    // A daemon that takes no answers: it opens there.
    needs_at(HOME); host_features&=~(uint32_t)CABLE_FEATURE_QUESTIONS; ui_needs_replace(&pane,1,1); ui_notif_open(); scene_take();
    needs_touch(11000,233,230); assert(needs_queued_open("b","q1234abc") && !asked_agent[0] && s.active==1);
    // The face moves with no focus from the host, which may never come (an open that fails only toasts there). A visit of
    // the agent that was on the face closes, as a focus closes it, and the tapped agent's own stays; off the roster, the
    // face and its visit stay.
    for(int on=0;on<3;on++) {
        needs_at(HOME); visit.available=true; COPY(visit.agent,on==2 ? "b" : "a"); ht_need_t row=needs_card(); row.act=0;
        COPY(row.agent,on ? "b" : "gone"); ui_needs_replace(&row,1,1); ui_notif_open(); scene_take();
        needs_touch(11000,233,230); needs_tick(11100);
        assert(s.view==HOME && desktop_opens==1 && s.active==(on ? 1 : 0) && visit.available==(on!=1));
    }
    // A voice over the page: the page takes no tap, so the face and the voice stay.
    needs_at(HOME); ht_need_t spoken=needs_card(); spoken.act=HT_NEED_VOICE; COPY(spoken.agent,"b");
    ui_needs_replace(&spoken,1,1); ui_notif_open(); scene_take(); needs_speaks=true; needs_touch(11000,233,386);
    assert(s.view==VOICE && s.needs_under); action_t tap={.kind=A_NEED}; COPY(tap.text,spoken.id); dispatch(tap);
    assert(s.view==VOICE && s.needs_under && s.active==0 && !desktop_opens);
    // No session: nothing opens, and only the cross takes a finger.
    needs_up("a",false); s.connected=false; scene_take(); needs_touch(11000,233,230); assert(needs_page_is("a") && !queued);
    dispatch((action_t){.kind=A_NEED,.text="a"}); assert(!queued && needs_page_is("a"));
    needs_touch(12000,233,32); assert(s.view==HOME);
    // The queue full: nothing opened, so the page is not left for a face that expects the agent.
    needs_up("a",false); congestion=true; needs_touch(11000,233,230); assert(!desktop_opens && needs_page_is("a")); congestion=false;
    // An open that is no row's names none: a notice's, and the reader's.
    last_queued=(action_t){0}; needs_at(INBOX); dispatch((action_t){.kind=A_NOTICE,.id="b"});
    assert(desktop_opens==1 && !last_queued.text[0]); desktop_work(last_queued); assert(!strcmp(opened_row,"none"));
    reset();
    puts("needs: a tap opens the agent by its row, a pane question its own screens PASS");
}
// Its pages are the rows and then the news. Turning them tells nobody anything.
static void needs_pages_checks(void) {
    static const cable_notif_t news[2]={{.agent_id="b",.name="Site",.summary="The site is up."},
        {.agent_id="d",.name="Docs",.summary="The docs are up."}};
    // A swipe, begun on the page, on a pill, above and below it; and the arrow. `with` is today's news behind it or none.
    for(int from=0;from<5;from++) for(int with=0;with<2;with++) {
        static const int y[]={233,386,90,440,0};
        needs_up("abc",false); if(with) ui_notif_replace(news,2);
        scene_take(); s.needs_from=SETTINGS; s.needs_offset=1; uint32_t t=11000;
        #define NEXT() do { t+=1000; if(from<4) needs_drag(t,290,y[from],180,y[from]); else { needs_touch(t,436,233); for(uint32_t i=1;i<9;i++) { needs_tick(t+75+i*30); scene_take(); } } } while(0)
        #define BACK() do { t+=1000; if(from<4) needs_drag(t,180,y[from],290,y[from]); else { needs_touch(t,30,233); for(uint32_t i=1;i<9;i++) { needs_tick(t+75+i*30); scene_take(); } } } while(0)
        BACK(); assert(needs_page_is("a") && !drawn("\xe2\x80\xb9"));
        NEXT(); assert(needs_page_is("b") && needs_state("b")==HT_NEED_OPENED && needs_state("c")==HT_NEED_BEHIND && drawn("2/3"));
        NEXT(); assert(needs_page_is("c") && drawn("3/3") && !!drawn("\xe2\x80\xba")==with);
        NEXT();
        if(!with) assert(needs_page_is("c"));
        else {
            // Past the last: the first of the news. The screen was closed, so what comes may take it again.
            assert(s.view==INBOX && !s.offset && drawn("Site") && drawn("1/2") && drawn("\xe2\x80\xb9"));
            for(int i=0;i<3;i++) assert(needs.row[i].state==HT_NEED_ASIDE);
            NEXT(); assert(s.view==INBOX && s.offset==1);
            BACK(); assert(s.view==INBOX && !s.offset);
            BACK(); assert(needs_page_is("c") && !needs.by_itself && drawn("3/3"));
            BACK(); assert(needs_page_is("b")); NEXT(); NEXT(); assert(s.view==INBOX); BACK(); assert(needs_page_is("c"));
        }
        assert(!queued && !desktop_opens && !starts && !switches && !presses);
        // The cross goes back past all of them, to what the first of them was opened from.
        needs_put_aside(BY_CROSS,t+2000); assert(s.view==SETTINGS && s.offset==1);
        #undef NEXT
        #undef BACK
    }
    // The news opened first, and a swipe back to the rows: from there the cross goes to the news, at the page it was on.
    needs_at(INBOX); s.offset=0; needs_rows("ab",10000); needs_tick(11000); scene_take(); assert(s.view==INBOX && drawn("\xe2\x80\xb9"));
    needs_drag(12000,180,233,290,233); assert(needs_page_is("b")); needs_put_aside(BY_CROSS,13000); assert(s.view==INBOX && !s.offset);
    // A row that opens by itself over the news a swipe led to goes back to the news, not past it.
    needs_up("a",false); ui_notif_replace(news,2); scene_take(); needs_drag(11000,290,233,180,233); assert(s.view==INBOX);
    needs_drag(12000,290,233,180,233); assert(s.view==INBOX && s.offset==1);
    needs_rows("aB",13000); needs_tick(20000); assert(needs_page_is("b") && needs.by_itself); scene_take();
    needs_put_aside(BY_CROSS,21000); assert(s.view==INBOX && s.offset==1);
    // The news left, what a swipe to it once came from is forgotten; and so it is when the rows were come back to.
    needs_at(SETTINGS); ui_notif_replace(news,2); needs_rows("a",10000); ui_notif_open(); scene_take();
    needs_drag(11000,290,233,180,233); assert(s.view==INBOX); needs_touch(12000,233,32); assert(s.view==HOME);
    ui_notif_open(); scene_take(); assert(needs_page_is("a")); needs_put_aside(BY_CROSS,13000); assert(s.view==HOME);
    needs_at(INBOX); s.offset=1; needs_rows("A",10000); needs_tick(10000); scene_take(); needs_drag(11000,290,233,180,233);
    assert(s.view==INBOX && !s.offset); needs_drag(12000,180,233,290,233); needs_put_aside(BY_CROSS,13000); assert(s.view==INBOX && s.offset==1);
    needs_drag(14000,180,233,290,233); assert(!s.offset); needs_drag(15000,180,233,290,233); assert(needs_page_is("a"));
    needs_put_aside(BY_CROSS,16000); assert(s.view==INBOX && !s.offset);
    // The news a swipe leads to are at rest on their first page, wherever a finger was taken off them.
    needs_at(INBOX); needs_rows("a",10000); scene_take(); needs_finger(true,300,233,11000); needs_finger(true,230,233,11050); scene_take();
    ui_show_error("Machine","It did not answer."); needs_finger(false,230,233,11100); view(HOME); ui_notif_open(); scene_take();
    needs_drag(12000,290,233,180,233); assert(s.view==INBOX && !s.offset && drawn("Site") && drawn("\xe2\x80\xb9") && drawn("\xe2\x80\xba"));
    // Asked for again while it is up, it still goes back to where it came from.
    needs_at(SETTINGS); needs_rows("ab",10000); ui_notif_open(); ui_notif_open(); scene_take(); assert(needs_page_is("a"));
    needs_put_aside(BY_CROSS,11000); assert(s.view==SETTINGS && s.offset==2);
    // A short drag, a finger that comes back, one that goes up or down from the middle: nothing turns, nothing closes.
    needs_up("ab",false); needs_drag(11000,233,233,213,233); assert(needs_page_is("a"));
    needs_drag(12000,233,300,233,180); assert(needs_page_is("a")); needs_drag(13000,233,150,233,300); assert(needs_page_is("a"));
    needs_drag(14000,233,399,233,300); assert(needs_page_is("a")); needs_drag(15000,233,400,233,420); assert(needs_page_is("a"));
    assert(needs_state("a")==HT_NEED_OPENED && !queued && !presses && !desktop_opens);
    needs_drag(16000,160,400,160,330); assert(s.view==HOME && !presses);   // up from the bottom, though it begins on a pill
    // Its settling is drawn at the rate the other pages' is.
    needs_up("ab",false); needs_finger(true,300,233,11000); needs_finger(true,240,233,11050); needs_finger(false,240,233,11100);
    assert(needs_carousel.animating && habitat_next_wake_ms()<=16);
    fake_asleep=true; assert(habitat_next_wake_ms()>16);
    // A dial with no needs rows: the news' first page has nothing before it, and a swipe outside the page wraps as it did.
    needs_at(INBOX); s.offset=0; scene_take(); assert(!drawn("\xe2\x80\xb9") && !target_of(A_NEED,0));
    needs_drag(11000,180,233,290,233); assert(s.view==INBOX && !s.offset);
    needs_drag(12000,180,90,290,90); assert(s.view==INBOX && s.offset==2);
    reset();
    puts("needs: the pages, past the last into the news and back PASS");
}
// The doors to the Notices list are shut (#4940): none of them leads anywhere but a Needs you row, and notices still
// arrive and are kept.
static void doors_closed_checks(void) {
    static const cable_notif_t news[2]={{.agent_id="b",.name="Site",.summary="The site is up."},
        {.agent_id="c",.name="Docs",.summary="The docs are up."}};
    // Controls has no Inbox row, whatever the daemon supports.
    for(int features=0;features<2;features++) {
        reset(); host_features=features ? 31 : 0;
        for(int i=0;settings_item(i,NULL);i++) assert(strcmp(settings_item(i,NULL),"Inbox"));
        view(SETTINGS); for(s.offset=0;s.offset<settings_count();s.offset++) { scene_take(); assert(hit_index(A_INBOX)<0); }
    }
    // Notices and no row: the pull from the face stays on it, and a tap at the bottom is the face's own voice.
    reset(); ui_notif_replace(news,2); scene_take(); pull(1000); assert(s.view==HOME && s.notice_count==2);
    reset(); ui_notif_replace(news,2); s.notice[0].question=true; scene_take(); tap(1000,233,420);
    assert(s.view==VOICE && starts==1 && !desktop_opens);
    // The pill's action with no row, from the face or another view: nothing moves, the notices stay.
    static const int views[]={HOME,AGENT,SETTINGS};
    for(unsigned k=0;k<sizeof views/sizeof views[0];k++) {
        reset(); ui_notif_replace(news,2); view(views[k]); scene_take();
        dispatch((action_t){.kind=A_INBOX}); scene_take();
        assert(s.view==views[k] && s.notice_count==2 && !starts && !desktop_opens);
        ui_notif_open(); assert(s.view==views[k]);
    }
    // The last Needs you row with news behind it: a swipe left, and a tap on the right, stay on it; no arrow points on.
    for(int arrow=0;arrow<2;arrow++) {
        needs_up("ab",false); ui_notif_replace(news,2); scene_take();
        needs_drag(11000,290,233,180,233); assert(needs_page_is("b") && !drawn("\xe2\x80\xba"));
        if(arrow) { needs_touch(12000,436,233); for(uint32_t i=1;i<9;i++) { needs_tick(12075+i*30); scene_take(); } }
        else needs_drag(12000,290,233,180,233);
        assert(needs_page_is("b") && needs.index==needs.count-1 && !s.needs_news && s.notice_count==2);
        assert(!queued && !desktop_opens && !starts);
    }
    // Review Focus 1: the row goes under a finger already on the pill; the lift opens nothing.
    reset(); ui_notif_replace(news,2); pill_rows(1); scene_take(); assert(pill_says("1"));
    habitat_touch(true,233,410,1000); ui_needs_forget(); scene_take(); assert(!pill_count());
    habitat_touch(false,233,410,1075); scene_take();
    assert(s.view==HOME && !starts && !recording && !desktop_opens && s.notice_count==2);
    reset();
    puts("needs: the doors to the Notices list are shut, Controls' row, the pull, the swipe past the last row, the pill's tap with no row PASS");
}
// A pane question is one page, its needs row's: the inbox leaves the question row of an agent that has one out, of its
// pages, its count and its arrows, and gives it back when the needs row goes. Every other row stays.
static const cable_notif_t one_page_news[4]={{.agent_id="a",.name="Build",.summary="The build passed."},
    {.agent_id="b",.name="Site",.summary="The site is up."},
    {.agent_id="a",.name="Ask A",.summary="Which theme?",.question=true},{.agent_id="c",.name="Ask C",.summary="Which font?",.question=true}};
// A card, of an agent that has a question row too, and the pane question of each agent of `panes`.
static void one_page_rows(const char *panes) {
    ht_need_t rows[4]={needs_card()}; int n=1; COPY(rows[0].agent,"c");
    for(;*panes;panes++,n++) {
        rows[n]=needs_card(); rows[n].kind=HT_NEED_PANE; rows[n].act=0;
        snprintf(rows[n].id,sizeof rows[n].id,"q%c",*panes); snprintf(rows[n].agent,sizeof rows[n].agent,"%c",*panes);
    }
    ui_needs_replace(rows,n,n);
}
static bool inbox_shows(const char *name, int at, int of) {
    char count[16]; snprintf(count,sizeof count,"%d/%d",at,of); scene_take();
    return s.view==INBOX && drawn(name) && drawn(count) && s.notice[s.offset].display_revision && !strcmp(s.notice[s.offset].name,name) &&
        ht_tab_carousel_index(&inbox_carousel)==at-1 && inbox_carousel.count==of && s.notice[s.offset].read_on_dial;
}
static void needs_one_page_checks(void) {
    static const struct { const char *panes, *names[4]; int count; } mix[]={{"",{"Ask A","Ask C","Build","Site"},4},
        {"a",{"Ask C","Build","Site"},3},{"c",{"Ask A","Build","Site"},3},{"ac",{"Build","Site"},2},{"b",{"Ask A","Ask C","Build","Site"},4}};
    for(unsigned k=0;k<sizeof mix/sizeof mix[0];k++) for(int way=0;way<3;way++) {
        const char *const *names=mix[k].names; int count=mix[k].count; uint32_t t=11000;
        needs_at(SETTINGS); ui_notif_replace(one_page_news,4); one_page_rows(mix[k].panes); ui_notif_open();
        while(ht_needs_turn(&needs,1)) {}
        ht_tab_carousel_reset(&needs_carousel,needs.count,needs.index); scene_take(); assert(s.view==NEEDS && drawn("\xe2\x80\xba"));
        #define STEP(by) do { t+=1000; if(way<2) needs_drag(t,(by)>0 ? 290 : 180,way ? 90 : 233,(by)>0 ? 180 : 290,way ? 90 : 233); \
            else { needs_touch(t,(by)>0 ? 436 : 30,233); for(uint32_t i=1;i<9;i++) { needs_tick(t+75+i*30); scene_take(); } } } while(0)
        for(int i=0;i<count;i++) {
            STEP(1); assert(inbox_shows(names[i],i+1,count));
            assert(drawn("\xe2\x80\xb9") && !!drawn("\xe2\x80\xba")==(i+1<count));
            // What is left out was on nobody's glass.
            for(int j=0;j<s.notice_count;j++) if(s.notice[j].question && strstr(mix[k].panes,s.notice[j].agent_id)) assert(!s.notice[j].read_on_dial);
        }
        STEP(1); assert(inbox_shows(way==1 ? names[0] : names[count-1],way==1 ? 1 : count,count));   // outside the page it wraps
        if(way==1) STEP(-1);
        for(int i=way==1 ? -1 : count-2;i>=0;i--) { STEP(-1); assert(inbox_shows(names[i],i+1,count)); }
        if(way!=1) STEP(-1);
        assert(needs_page_is(ht_needs_page(&needs)->id) && needs.index==needs.count-1 && !queued && !starts);
        // A tap opens the agent of the page that is there.
        for(int i=0;i<count;i++) {
            STEP(1); needs_touch(t+=1000,233,230);
            assert(desktop_opens==i+1 && s.view==INBOX && last_queued.kind==A_DESKTOP && !strcmp(last_queued.id,names[i][0]=='A' ?
                names[i][4]=='A' ? "a" : "c" : names[i][0]=='B' ? "a" : "b"));
        }
        #undef STEP
    }
    // Any other row of the agent leaves its question row there: a card, a wait.
    for(int kind=HT_NEED_CARD;kind<=HT_NEED_PANE;kind++) {
        needs_at(INBOX); ui_notif_replace(one_page_news,4); ht_need_t row=needs_card(); row.kind=(uint8_t)kind; COPY(row.agent,"a");
        ui_needs_replace(&row,1,1); s.offset=0; assert(kind==HT_NEED_PANE ? inbox_shows("Ask C",1,3) : inbox_shows("Ask A",1,4));
    }
    // Only such a row: no news behind the needs pages, and no way there.
    needs_at(SETTINGS); ui_notif_replace(one_page_news+2,1); one_page_rows("a"); ui_notif_open(); ht_needs_turn(&needs,1);
    ht_tab_carousel_reset(&needs_carousel,2,1); scene_take(); assert(!drawn("\xe2\x80\xba"));
    needs_drag(11000,290,233,180,233); needs_drag(12000,290,90,180,90); needs_touch(13000,436,233); assert(needs_page_is("qa"));

    // It comes while its question's page is up, and a finger is on it: the page is the next, and the finger does nothing there.
    needs_at(INBOX); ui_notif_replace(one_page_news,4); s.offset=0; assert(inbox_shows("Ask A",1,4));
    needs_finger(true,233,230,11000); one_page_rows("a"); needs_finger(false,233,230,11075); assert(!desktop_opens);
    assert(inbox_shows("Ask C",1,3));
    // The last one up: the page is the last that is left. It goes again: the page stays, at its place by then.
    one_page_rows(""); assert(inbox_shows("Ask C",2,4)); s.offset=1; ui_notif_replace(one_page_news+2,2); s.offset=1; assert(inbox_shows("Ask C",2,2));
    one_page_rows("c"); assert(inbox_shows("Ask A",1,1) && !drawn("\xe2\x80\xba"));
    // Unplugged, or a daemon with no `needs`: the row is back, and the finger that was on the page is not for what is there.
    needs_finger(true,233,230,12000); ui_needs_forget(); needs_finger(false,233,230,12075); assert(inbox_shows("Ask A",1,2) && !desktop_opens);
    needs_touch(13000,233,230); assert(desktop_opens==1 && !strcmp(last_queued.id,"a"));
    // None left: the inbox is empty, so it closes, and the finger that was on it talks to nobody.
    for(int more=0;more<2;more++) {
        needs_at(INBOX); ui_notif_replace(one_page_news+2,1); s.offset=0; scene_take(); needs_finger(true,233,230,11000); one_page_rows("a");
        needs_finger(false,233,230,11075); assert(s.view==HOME && !starts && !desktop_opens && s.notice_count==1);
        if(more) { ui_notif_open(); needs_put_aside(BY_CROSS,12000); assert(s.view==HOME); }
    }
    // A list that changes none of its pages leaves the finger on it.
    needs_at(INBOX); ui_notif_replace(one_page_news,4); one_page_rows("a"); s.offset=0; assert(inbox_shows("Ask C",1,3));
    needs_finger(true,233,230,11000); one_page_rows("ab"); scene_take(); needs_finger(false,233,230,11075);
    assert(desktop_opens==1 && !strcmp(last_queued.id,"c"));
    // The screen came over the inbox: back there it is the page as it is by then, or the face.
    for(int only=0;only<2;only++) {
        needs_at(INBOX); ui_notif_replace(only ? one_page_news+2 : one_page_news,only ? 1 : 4); s.offset=0; scene_take();
        ht_need_t card=needs_card(); card.take=true; ui_needs_replace(&card,1,1); needs_tick(20000); scene_take(); assert(s.view==NEEDS);
        one_page_rows("a"); assert(s.view==NEEDS); needs_put_aside(BY_CROSS,21000);
        if(only) assert(s.view==HOME); else assert(inbox_shows("Ask C",1,3));
    }
    // No needs row: the page that was still settling as the list shrank is the last one, as it was.
    needs_at(INBOX); s.offset=1; scene_take(); needs_finger(true,300,233,11000); needs_finger(true,240,233,11050); needs_finger(false,240,233,11100);
    assert(inbox_carousel.animating); view(HOME); ui_notif_replace(one_page_news,2); ui_notif_open(); assert(s.view==INBOX && !s.offset);
    needs_tick(11400); scene_take(); assert(s.offset==1 && drawn("Site") && drawn("2/2"));
    // The drawer comes again while its news are read: the row that has no page is filed before the others, and the inbox is
    // not empty for that. The news that was read here and left the list stays for as long as it is read.
    for(int held=0;held<2;held++) {
        cable_notif_t list[2]={one_page_news[held ? 1 : 3],one_page_news[2]}; COPY(list[0].read_token,"b.1");
        needs_at(INBOX); ui_notif_replace(list,2); one_page_rows("a"); s.offset=held; assert(inbox_shows(held ? "Site" : "Ask C",1,1));
        ui_notif_replace(list+held,2-held); assert(s.view==INBOX && inbox_shows(held ? "Site" : "Ask C",1,1) && s.notice_count==2);
    }
    // Its own news read as it asks: its question takes their place, and that has no page. The inbox closes.
    needs_at(INBOX); ui_notif_replace(one_page_news,1); scene_take(); one_page_rows("a"); assert(inbox_shows("Build",1,1));
    ui_question_show("a","Ask A","M2","q-1",NULL,false); assert(s.view==HOME && s.notice_count==1 && s.notice[0].question);
    // Its pages are others and not drawn yet: a press before the redraw opens no other agent, and none is turned to. Each way
    // its pages can change: one fewer, one more, and as many with another left out.
    static const char *const change[][2]={{"","a"},{"a",""},{"a","c"}};
    for(unsigned k=0;k<sizeof change/sizeof change[0];k++) for(int at=0;at<3;at++) {
        static const int x[3]={233,30,436};
        needs_at(INBOX); ui_notif_replace(one_page_news,4); one_page_rows(change[k][0]); s.offset=2; scene_take();
        int of=inbox_carousel.count, next=of-(k==0)+(k==1); assert(inbox_shows("Build",of-1,of));
        one_page_rows(change[k][1]); needs_finger(true,x[at],233,11000); scene_take(); needs_finger(false,x[at],233,11075);
        for(uint32_t t=11100;t<11500;t+=30) { needs_tick(t); scene_take(); }
        assert(!desktop_opens && inbox_shows("Build",next-1,next));
        // A page on its way to the middle: it is the one that comes there.
        needs_at(INBOX); ui_notif_replace(one_page_news,4); one_page_rows(change[k][0]); s.offset=2; scene_take();
        needs_finger(true,300,233,11000); needs_finger(true,240,233,11050); needs_finger(false,240,233,11100);
        needs_tick(11250); assert(inbox_carousel.animating && s.offset==3);
        one_page_rows(change[k][1]); needs_tick(11300); scene_take(); needs_tick(11900); assert(inbox_shows("Site",next,next));
    }
    // It is the agent's question alone: its face still asks with it, and the pill counts the rows.
    needs_at(HOME); ui_notif_replace(one_page_news+2,1); one_page_rows("a"); needs.row[1].text[0]=0;
    assert(!strcmp(question_prompt("a"),"Which theme?") && is_question("a") && ht_needs_bell(&needs)==2);
    reset();
    puts("needs: a pane question is one page PASS");
}
// Where it goes back to is the view as it is by then.
static void needs_back_checks(void) {
    for(int none=0;none<2;none++) {
        #define LEAVE() do { if(none) needs_rows("",20000); else needs_put_aside(BY_CROSS,20000); needs_tick(20600); } while(0)
        // Its rows gone, as set aside: to the view it came from.
        for(int k=0;k<NEEDS_VIEWS;k++) {
            needs_at(needs_views[k]); int offset=s.offset; needs_rows("A",10000); needs_tick(10000); scene_take(); LEAVE();
            assert(s.view==needs_views[k] && s.offset==offset && !queued);
        }
        // The tab the desktop moved to meanwhile, with no switch sent back.
        needs_at(TABS); needs_rows("A",10000); needs_tick(10000); scene_take(); ui_swarms_replace(s.tabs,4,"tab-2"); LEAVE();
        assert(s.view==TABS && ht_tab_carousel_index(&tab_carousel)==2 && !queued);
        // A tab it moved to that is not listed: the picker, with no page to stand on, would switch it away from there.
        needs_at(TABS); needs_rows("A",10000); needs_tick(10000); scene_take(); ui_swarms_replace(s.tabs,4,"shells"); LEAVE();
        assert(s.view==HOME && !queued);
        needs_at(TABS); ui_swarms_replace(NULL,0,""); needs_rows("A",10000); needs_tick(10000); scene_take(); LEAVE(); assert(s.view==TABS && !queued);
        // No apps left to pick, or the window's list: the face. No news left: the face.
        needs_at(APPS); needs_rows("A",10000); needs_tick(10000); scene_take(); ui_apps_forget(); LEAVE(); assert(s.view==HOME);
        needs_at(APPS); needs_rows("A",10000); needs_tick(10000); scene_take(); ui_fleet_set_view(false); LEAVE(); assert(s.view==HOME);
        needs_at(INBOX); needs_rows("A",10000); needs_tick(10000); scene_take(); ui_notif_replace(NULL,0); LEAVE(); assert(s.view==HOME);
        // A model list that arrives meanwhile is there; one for a picker that was left is dropped, as it was.
        needs_at(MODELS); s.model_request=true; needs_rows("A",10000); needs_tick(10000); scene_take(); ui_service_model_picker(); LEAVE();
        assert(s.view==MODELS && s.model_count==2 && !strcmp(s.models[1].id,"model-2"));
        needs_at(SETTINGS); COPY(s.model_agent,"a"); s.model_request=true; needs_rows("A",10000); needs_tick(10000); ui_service_model_picker();
        assert(!s.model_count); LEAVE();
        // A failed turn's note clears itself, so it is no place to come back to.
        needs_at(HOME); s.last_touch=0; ui_turn_error("b","The build crashed."); assert(s.view==MESSAGE && s.error_until);
        needs_rows("A",10000); needs_tick(10000); scene_take(); assert(needs_page_is("a")); LEAVE(); assert(s.view==HOME);
        #undef LEAVE
    }
    // The face's own places: from the bell, the pull and Controls.
    needs_at(AGENT); needs_rows("a",10000); scene_take(); pull(11000); assert(needs_page_is("a"));
    needs_put_aside(BY_SWIPE,12000); assert(s.view==AGENT && !queued);
    needs_at(SETTINGS); needs_rows("a",10000); scene_take(); dispatch((action_t){.kind=A_INBOX}); scene_take(); assert(needs_page_is("a"));
    needs_put_aside(BY_BUTTON,12000); assert(s.view==SETTINGS && s.offset==2 && !queued && !s.stop_agent[0]);
    // The button elsewhere is today's: home, or the stop question on a busy agent's face.
    needs_at(AGENT); s.agents[0].busy=true; needs_rows("a",10000); boot_tap(); assert(s.view==STOP && !strcmp(s.stop_agent,"a"));
    boot_tap(); assert(s.view==HOME); recording=true; view(VOICE); s.voice_open=true; boot_tap(); assert(!recording && !s.voice_open);

    // Closed in whatever way, its rows are set aside, and what is in the list then is new to nobody: a row that takes the
    // place of one that goes was never on the glass.
    for(int way=0;way<2;way++) {
        needs_up("aB",false); view(way ? HOME : OTA);
        int v=s.view; assert(v!=NEEDS);
        needs_rows("B",10100); assert(s.view==v && needs_state("b")==HT_NEED_AHEAD);
        needs_up("ab",false); view(way ? HOME : OTA);
        needs_tick(10100); assert(needs_state("a")==HT_NEED_ASIDE);
    }
    // But for Voice, which comes back to its page. A message over it: needs_message_checks.
    needs_up("ab",false); s.voice_return=NEEDS; s.voice_open=true; view(VOICE); needs_tick(10100); needs_rows("ab",10200);
    assert(needs_state("a")==HT_NEED_OPENED && s.view==VOICE);
    s.voice_open=false; view(HOME); needs_tick(10300); assert(needs_state("a")==HT_NEED_ASIDE);
    // The line a page has in its machine and age row when it is closed goes with the page; what is said after that waits for
    // the bell.
    needs_up("a",false); COPY(needs.line_id,"a"); COPY(needs.again,"a"); view(HOME); needs_tick(10100);
    assert(!needs.line_id[0] && !needs.again[0]); COPY(needs.line_id,"a"); needs_tick(10200); needs_tick(10300); assert(needs.line_id[0]);
    needs_up("a",false); assert(ht_needs_send(&needs,"a",HT_NEED_CLARIFY,"c-1",10000)); view(HOME);
    ui_clarify_result("a","c-1",false,"Still sending."); needs_tick(10100); assert(needs_state("a")==HT_NEED_ASIDE && !strcmp(needs.line_id,"a"));

    // Unplugged: the rows go with the session, and the screen with them, whatever finger is on it. Plugged in again, every
    // row is behind the bell, and nothing opens.
    for(int v=0;v<2;v++) {
        needs_at(v ? SETTINGS : HOME); needs_rows("aB",10000); needs_tick(10000); scene_take(); needs_finger(true,160,386,11000);
        ui_needs_forget(); ui_set_connected(false); scene_take();
        assert(s.view==(v ? SETTINGS : HOME) && !needs.count && !s.connected);
        needs_finger(false,160,386,11075); assert(!presses && !queued && !starts);
        needs_tick(20000); ui_set_connected(true); needs_rows("ab",21000); needs_tick(30000);
        assert(s.view==(v ? SETTINGS : HOME) && needs_state("b")==HT_NEED_BEHIND);
    }
    reset();
    puts("needs: what it goes back to, and every way it closes PASS");
}
// A tap the queue has no room for, with a slot left for the rest: the page stays and says so, and no message screen comes
// (Diego, 2026-11-30). A press: test_voice_ui.py.
static void needs_full_checks(void) {
    enum { CARD, OFF_ROSTER, WAITS, PANE, PANE_OFF_ROSTER, SPOTS };
    for(int spot=0;spot<SPOTS;spot++) for(unsigned room=0;room<3;room++) {
        needs_at(SETTINGS); ht_need_t row=needs_card(); COPY(row.id,"w1234abc");
        COPY(row.agent,spot==OFF_ROSTER || spot==PANE_OFF_ROSTER ? "gone" : "b");
        if(spot==WAITS) row.kind=HT_NEED_WAIT;
        if(spot==PANE || spot==PANE_OFF_ROSTER) row.kind=HT_NEED_PANE;
        ui_needs_replace(&row,1,1); ui_notif_open(); scene_take(); COPY(s.title,"Harness");
        congestion=!room; slots=room ? room : 8;
        needs_touch(11000,233,230);
        if(room<2) {
            assert(needs_page_is("w1234abc") && needs_state("w1234abc")==HT_NEED_OPENED && drawn("Not sent. Try again."));
            assert(!queued && !refused && !asked_agent[0] && s.active==0 && !strcmp(s.title,"Harness") && !needs.sending[0]);
            congestion=false; slots=8; needs_touch(12000,233,230);   // there is room again
        }
        if(spot==PANE) assert(s.view==QUESTION && !strcmp(asked_agent,"b") && s.active==1);
        else assert(s.view==HOME && desktop_opens==1 && !strcmp(last_queued.text,"w1234abc"));
        needs_tick(12500); assert(!refused && !needs.line_id[0]);
    }
    reset();
    puts("needs: a tap the queue has no room for PASS");
}
// Voice by hand: a tap on its pill starts it for that row, a tap anywhere ends it, a hold opens the review.
static void needs_talk_checks(void) {
    for(int act=0;act<2;act++) for(int on=0;on<2;on++) {
        needs_at(SETTINGS); ht_need_t row=needs_card(); row.act=act ? HT_NEED_VOICE|HT_NEED_CLARIFY : HT_NEED_VOICE; COPY(row.agent,on ? "b" : "gone");
        ui_needs_replace(&row,1,1); ui_notif_open(); scene_take(); needs_speaks=true;
        needs_touch(11000,act ? 160 : 233,386);
        assert(s.view==VOICE && starts==1 && voice_action.kind==A_VOICE && voice_action.value==8);
        assert(!strcmp(voice_action.id,on ? "b" : "gone") && !strcmp(voice_action.text,"3fa91c2e") && s.active==0);
        // The second tap of two does not end what the first began.
        needs_touch(11200,160,386); assert(!stops && s.view==VOICE);
        needs_tick(12000); assert(needs_state("3fa91c2e")==HT_NEED_OPENED);
        needs_touch(12100,233,233); assert(stops==1 && !reviews && s.view==VOICE);
    }
    // The hold says what it will do, and a daemon with no drafts has none of it.
    for(int drafts=0;drafts<2;drafts++) {
        needs_up("ab",false); needs_speaks=true; if(!drafts) host_features&=~(uint32_t)CABLE_FEATURE_DRAFT;
        needs_touch(11000,160,386); assert(s.view==VOICE && s.voice_return==NEEDS);
        needs_finger(true,233,233,13000); needs_tick(13649); assert(!s.voice_review_preview);
        needs_tick(13700); assert(s.voice_review_preview==drafts && !strcmp(voice_status(),drafts ? "Release to review" : "Listening"));
        needs_finger(false,233,233,13800); assert(stops==drafts && reviews==drafts);
    }
    // A pill within 0.7 s of a page that came by itself starts nothing; nor does a finger that moves off it.
    needs_up("A",true); needs_speaks=true; needs_touch(10000+HT_NEEDS_DEAD_MS-1,160,386); assert(!starts && needs_page_is("a"));
    needs_touch(10000+HT_NEEDS_DEAD_MS,160,386); assert(starts==1 && s.view==VOICE);
    needs_up("a",false); needs_speaks=true; needs_drag(11000,160,386,160,340); assert(!starts && needs_page_is("a"));
    reset();
    puts("needs: Voice by hand PASS");
}
/*
 * A message over the page (a toast, another agent's turn error, what became of a voice) is not the person's leaving it
 * (Diego, 2026-11-30): when it ends the page is there again, if its row is. A row in its place was on nobody's glass.
 */
enum { TOAST, TURN_ERROR, TAB_LOST, VOICE_SAYS, DRAFT_SAYS, OVERS };
static const char *const over_says[OVERS]={"Preference changed; saving failed.","The build crashed.",
    "The tab did not open. Choose it again.","Claude Code has not taken your last words yet.","This draft is no longer available."};
static void needs_over(int what) {
    static const ht_draft_page_t page={.active=true,.revision=1,.id="draft-one",.agent="a",.name="a"};
    switch(what) {
    case TOAST: ui_show_error("Harness",over_says[what]); break;
    case TURN_ERROR: ui_turn_error("d",over_says[what]); break;
    case TAB_LOST: workspace_failed(over_says[what]); break;
    case VOICE_SAYS:
        s.voice_return=NEEDS; s.voice_open=true; view(VOICE); needs_tick(fake_ms+500); s.voice_open=false;
        ui_show_error("Voice",over_says[what]); break;
    case DRAFT_SAYS:
        s.voice_return=NEEDS; s.voice_open=true; view(VOICE); s.voice_open=false;
        ht_draft_open(&draft,&page,draft_emit,NULL); view(DRAFT); needs_tick(fake_ms+500); ht_draft_reset(&draft);
        ui_show_error("Draft",over_says[what]); break;
    }
    scene_take(); assert(s.view==MESSAGE && needs_here() && !strcmp(s.message,over_says[what]));
}
enum { BY_TAP, BY_BACK, BY_PRESS, BY_SIDE, BY_UP, BY_TIME, OVER_ENDS };
// The message ends that way, at t or a little later; what is there then came at fake_ms.
static void needs_over_ends(int how, uint32_t t) {
    uint32_t left=s.error_until;
    switch(how) {
    case BY_TAP: needs_touch(t,233,330); break;
    case BY_BACK: needs_touch(t,110,86); break;   // its "<"
    case BY_PRESS: fake_ms=t; boot_tap(); break;
    case BY_SIDE: needs_finger(true,180,233,t); needs_finger(true,250,233,t+60); needs_finger(false,290,233,t+75); break;
    case BY_UP: needs_finger(true,233,440,t); needs_finger(true,233,380,t+60); needs_finger(false,233,330,t+75); break;
    case BY_TIME: needs_tick(left-1); assert(s.view==MESSAGE); needs_tick(left); break;
    }
    scene_take();
}
static void needs_message_checks(void) {
    enum { THERE, GONE_NEXT, GONE_BEFORE, GONE_ALL, GONE_NEW, GONE_OFF, THENS };
    for(int what=0;what<OVERS;what++) for(int how=0;how<OVER_ENDS;how++) for(int then=0;then<THENS;then++) {
        if(how==BY_TIME && what!=TURN_ERROR) continue;   // the others have no time of their own
        needs_at(SETTINGS); needs_rows("xaB",9000); ui_notif_open(); ht_needs_turn(&needs,1); needs_tick(10000); scene_take();
        assert(needs_page_is("a")); COPY(needs.again,"a");
        needs_over(what);
        // It is drawn, the whole glass answers it, and nothing that waits behind the page comes over it.
        assert(drawn(s.title) && s.hit_count==2 && target_is(&s.hits[1],0,0,HT_WIDTH,HT_HEIGHT,true)); focus_inside();
        for(uint32_t t=11000;t<=17000;t+=500) needs_tick(t);
        assert(s.view==MESSAGE && needs_state("a")==HT_NEED_OPENED && needs_state("b")==HT_NEED_AHEAD && !strcmp(needs.again,"a"));
        const char *page="a";
        switch(then) {
        case THERE: needs_rows("xaBC",17000); break;
        case GONE_NEXT: needs_rows("xb",17000); page=NULL; break;
        case GONE_BEFORE: needs_rows("x",17000); page=NULL; break;
        case GONE_ALL: needs_rows("",17000); page=NULL; break;
        case GONE_NEW: needs_rows("",17000); needs_rows("n",17000); page=NULL; break;
        case GONE_OFF: fake_ms=17000; ui_needs_forget(); ui_set_connected(false); page=NULL; break;
        }
        assert(s.view==MESSAGE);
        needs_over_ends(how,17500); uint32_t t=fake_ms;
        assert(!queued && !refused && !starts && !presses && !desktop_opens && !switches && !app_picks && !notice_reads_sent);
        assert(!s.error_until);
        if(!page) {
            assert(s.view==SETTINGS && s.offset==2);
            if(then==GONE_NEXT) assert(needs_state("x")==HT_NEED_ASIDE && needs_state("b")==HT_NEED_BEHIND);
            if(then==GONE_BEFORE) assert(needs_state("x")==HT_NEED_ASIDE);
            if(then==GONE_NEW) assert(needs_state("n")==HT_NEED_BEHIND);
            assert(!needs.again[0]);
            continue;
        }
        assert(needs_page_is(page) && needs_state(page)==HT_NEED_OPENED && drawn("Again") && drawn("2/4") && needs_state("b")==HT_NEED_AHEAD);
        // It came by itself: for 0.7 s it takes no touch (P2).
        needs_touch(t+HT_NEEDS_DEAD_MS-1,160,386); needs_touch(t+HT_NEEDS_DEAD_MS-1,233,32); assert(!presses && needs_page_is(page));
        fake_ms=t+HT_NEEDS_DEAD_MS-1; boot_tap(); assert(needs_page_is(page));
        needs_touch(t+HT_NEEDS_DEAD_MS,160,386); assert(presses==1 && !strcmp(press.text,page));
        // Set aside then, it goes where it would have gone, and what waited comes once the dial was left alone.
        needs_put_aside(BY_CROSS,t+2000); assert(s.view==SETTINGS && s.offset==2 && needs_state(page)==HT_NEED_ASIDE);
        needs_tick(t+3000); assert(s.view==SETTINGS);
        needs_tick(t+5000); assert(needs_page_is("b"));
    }
    // The page gone with its row, a row that may take the screen does, once what it waits for is over: at once over any
    // message but one that says what became of the person's words.
    for(int what=0;what<OVERS;what++) for(int waited=0;waited<2;waited++) {
        bool told=what==VOICE_SAYS || what==DRAFT_SAYS;
        needs_at(SETTINGS); needs_rows(waited ? "aB" : "a",9000); ui_notif_open(); needs_tick(10000); scene_take(); needs_over(what);
        needs_rows(waited ? "B" : "",12000); if(!waited) needs_rows("B",12000);
        assert(s.view==MESSAGE && needs_state("b")==HT_NEED_AHEAD); needs_tick(12100);
        if(!told) { assert(needs_page_is("b") && needs.by_itself); continue; }
        assert(s.view==MESSAGE); needs_touch(13000,233,330); assert(s.view==SETTINGS && s.offset==2);
        needs_tick(15000); assert(s.view==SETTINGS); needs_tick(15100); assert(needs_page_is("b"));
    }
    // From every view, and once more over the page that came back.
    for(int k=0;k<NEEDS_VIEWS;k++) for(int what=0;what<OVERS;what++) {
        needs_at(needs_views[k]); int offset=s.offset; needs_rows("A",10000); needs_tick(10000); scene_take();
        for(int again=0;again<2;again++) { needs_over(what); needs_over_ends(BY_TAP,fake_ms+1000); assert(needs_page_is("a")); }
        needs_put_aside(BY_CROSS,30000);
        // But for a message the page had come over: its words are gone.
        assert(s.view==(needs_views[k]==MESSAGE ? HOME : needs_views[k]) && s.offset==offset && !queued);
    }
    // A message over a message: the last one's own end is the end.
    needs_up("a",false); ui_show_error("Harness","One."); fake_ms=11000; ui_turn_error("d","Two."); needs_tick(18999); assert(s.view==MESSAGE);
    needs_tick(19000); assert(needs_page_is("a"));
    needs_up("a",false); fake_ms=11000; ui_turn_error("d","One."); ui_show_error("Harness","Two."); needs_tick(30000);
    assert(s.view==MESSAGE && !strcmp(s.message,"Two.")); scene_take(); needs_touch(31000,233,330); assert(needs_page_is("a"));
    // The finger that was on the page when it came presses nothing and takes nothing away, nor does one on it as it ends.
    for(int what=0;what<OVERS;what++) {
        needs_up("ab",false); needs_finger(true,160,386,11000); needs_over(what); needs_finger(false,160,386,11075);
        assert(s.view==MESSAGE && !presses); scene_take(); needs_touch(12000,233,330); assert(needs_page_is("a") && !presses);
    }
    needs_up("ab",false); fake_ms=11000; ui_turn_error("d","The build crashed."); scene_take(); needs_finger(true,160,386,18950);
    needs_tick(19000); scene_take(); assert(needs_page_is("a")); needs_finger(false,160,386,19030); assert(needs_page_is("a") && !presses && !starts);
    // Nor does a page that was being dragged stay between two.
    needs_up("ab",false); needs_finger(true,300,233,11000); needs_finger(true,200,233,11050); ui_show_error("Harness","One.");
    needs_finger(false,200,233,11100); scene_take(); needs_touch(12000,233,330);
    assert(needs_page_is("a") && !needs_carousel.touching && !needs_carousel.position);
    // A hold, a short drag and one from the middle are no tap.
    needs_up("a",false); ui_show_error("Harness","One."); scene_take();
    needs_finger(true,233,330,12000); needs_tick(12700); needs_finger(false,233,330,12800); assert(s.view==MESSAGE);
    needs_drag(13000,233,300,233,280); needs_drag(14000,233,300,233,180); assert(s.view==MESSAGE);
    // What lands meanwhile leaves it, as it leaves the page: a focus (also one that was waited for), a roster, the models.
    needs_up("a",false); ui_show_error("Harness","One."); ui_focus_project("b"); assert(s.view==MESSAGE && s.active==1);
    COPY(s.pending_focus,"a"); ui_focus_project("a"); assert(s.view==MESSAGE && s.active==0 && !s.pending_focus[0]);
    s.loading=true; ui_land_after_reload(); assert(s.view==MESSAGE && !s.loading);
    scene_take(); needs_touch(12000,233,330); assert(needs_page_is("a"));
    for(int what=0;what<OVERS;what++) {
        needs_at(MODELS); s.model_request=true; needs_rows("A",10000); needs_tick(10000); needs_over(what); ui_service_model_picker();
        needs_over_ends(BY_TAP,fake_ms+1000); needs_put_aside(BY_CROSS,30000); assert(s.view==MODELS && s.model_count==2);
    }
    // The glass is not looked at sooner for a row that the page under the message holds back.
    needs_at(SETTINGS); needs_rows("A",9000); needs_tick(10000); ui_show_error("Harness","One."); scene_take();
    needs_drag(11000,233,300,233,270); needs_rows("AB",12900); fake_ms=13100; assert(s.view==MESSAGE && habitat_next_wake_ms()>100);
    needs_tick(20000); assert(s.view==MESSAGE);
    // Left for another screen while it is up, the page is closed as it is without one: an update, home.
    for(int way=0;way<2;way++) {
        needs_up("aB",false); ui_show_error("Harness","One."); s.last_touch=10050; view(way ? HOME : OTA); needs_tick(10100);
        assert(needs_state("a")==HT_NEED_ASIDE && needs_state("b")==HT_NEED_AHEAD);
        view(HOME); needs_tick(20000); assert(needs_page_is("b"));
    }

    // A message that came over no page ends where it did, whatever rows there are: its own target alone takes a tap.
    for(int rows=0;rows<3;rows++) for(int how=0;how<OVER_ENDS;how++) {
        needs_at(SETTINGS); if(rows) needs_rows("a",10000);
        if(rows==2) { ui_notif_open(); scene_take(); needs_put_aside(BY_CROSS,10100); assert(s.view==SETTINGS); }
        if(how==BY_TIME) ui_turn_error("d","The build crashed."); else ui_show_error("Harness","One.");
        scene_take(); assert(drawn(s.title) && s.hit_count==1 && !needs_here());
        needs_over_ends(how,11000);
        assert(s.view==(how==BY_TAP ? MESSAGE : HOME) && !queued && !starts);
        if(rows) assert(needs_state("a")==(rows==2 ? HT_NEED_ASIDE : HT_NEED_BEHIND));
    }
    reset();
    puts("needs: a message over the page is not its end PASS");
}
/*
 * CLARIFY, PRESSED (Diego, 2026-11-30: one tap sends, with no undo). Its pill is there for a row that says `c`, which no
 * daemon says while Clarify is off. The dial names the card and the press; the words are the daemon's.
 */
static bool clarifying(const char *id) {
    return !strcmp(needs.sending,id) && needs.sending_kind==HT_NEED_CLARIFY && !needs.line_id[0];
}
// The page is up with both its buttons on, its name in its row, and that line or none: a line whole at the top of the
// text window, inside the glass, and the window a line down under it; none, the window at 94.
static bool clarify_over(const char *id, const char *line) {
    scene_take(); focus_inside();
    const ht_run_t *window=page_lines();
    return needs_page_is(id) && !needs.sending[0] && voice_pill(97,"Reply",true) && clarify_pill("Clarify",true) &&
        drawn(ht_needs_page(&needs)->name)==window-1 &&
        (line ? line_is(drawn(line),line) && drawn(line)==window && window[1].clip.y0==133
              : !needs.line_id[0] && window[0].font==&ht_lv_inter_30.base && window[0].clip.y0==90);
}
// The screen from the bell over SETTINGS, two rows down, on that row of the list; Clarify pressed there and sent.
static void clarify_up(const char *letters, const char *id) {
    needs_at(SETTINGS); needs_rows(letters,10000); ui_notif_open(); needs_speaks=true;
    while(strcmp(ht_needs_page(&needs)->id,id)) assert(ht_needs_turn(&needs,1));
    ht_tab_carousel_reset(&needs_carousel,needs.count,needs.index); scene_take(); assert(needs_page_is(id));
    s.active=1; needs_touch(11000,300,386); needs_work(last_queued); assert(clarifying(id) && clarifies==1 && queued==1);
}
static void clarify_said(const char *id, bool ok, const char *line, uint32_t t) {
    fake_ms=t; ui_clarify_result(id,clarify_request,ok,line); scene_take();
}
// Its words reached the card's agent: that agent's face at once, with nothing over it (Diego, 2026-12-03).
static bool faced(int agent) {
    scene_take();
    return s.view==AGENT && s.active==agent && !needs_here() && !s.error_until && !drawn_anywhere("Continue");
}
static bool clarify_back(void) { needs_closed(); return s.view==SETTINGS && s.offset==2 && s.active==1; }
static void needs_clarify_checks(const char *dir) {
    // A row with `v` alone has no target for it, and a press that names it there sends nothing; nor does a row with neither.
    for(int act=0;act<2;act++) {
        needs_at(SETTINGS); ht_need_t row=needs_card(); row.act=act ? HT_NEED_VOICE : 0;
        ui_needs_replace(&row,1,1); ui_notif_open(); scene_take(); needs_speaks=true;
        assert(!target_of(A_NEED_SEND,HT_NEED_CLARIFY) && !drawn("Clarify"));
        needs_touch(11000,380,386); assert(!presses);
        dispatch((action_t){.kind=A_NEED_SEND,.value=HT_NEED_CLARIFY,.text="3fa91c2e"});
        assert(presses==1 && !queued && !needs.sending[0] && !needs.line_id[0] && needs_page_is("3fa91c2e"));
    }
    // One tap, one clarify: its row's id and a request the result can name back. The page stays, both its buttons off.
    for(int on=0;on<2;on++) {
        const char *id=on ? "a" : "z";   // on the roster, and off it
        needs_at(SETTINGS); needs_rows(on ? "ab" : "zb",10000); ui_notif_open(); scene_take(); needs_speaks=true; s.nap=true;
        COPY(needs.line_id,id); COPY(needs.line,"Still sending.");
        needs_finger(true,300,386,11000); changes=0; needs_finger(false,300,386,11075); assert(changes); scene_take();
        assert(presses==1 && press.value==HT_NEED_CLARIFY && queued==1 && last_queued.kind==A_NEED_SEND && !strcmp(last_queued.text,id));
        assert(last_queued.id[0] && strlen(last_queued.id)<=23 && !strcmp(needs.request,last_queued.id) && clarifying(id));
        assert(needs_page_is(id) && voice_pill(97,"Reply",false) && clarify_pill("Sending",false) && drawn("1/2"));
        needs_work(last_queued);
        assert(clarifies==1 && !strcmp(clarified,id) && !strcmp(clarify_request,needs.request) && !needs.line_id[0]);
        // The next taps, on either button, here and on another page, and one that names it: nothing more.
        needs_touch(11200,300,386); needs_touch(11400,160,386); assert(presses==1);
        dispatch((action_t){.kind=A_NEED_SEND,.value=HT_NEED_CLARIFY,.text="b"}); COPY(press.text,id); dispatch(press);
        ht_needs_turn(&needs,1); ht_tab_carousel_reset(&needs_carousel,2,1); scene_take();
        assert(voice_pill(97,"Reply",false) && clarify_pill("Clarify",false));
        needs_touch(11600,300,386); dispatch((action_t){.kind=A_NEED_SEND,.value=HT_NEED_CLARIFY,.text="b"});
        assert(queued==1 && clarifies==1 && clarifying(id));
        // It is no use of the dial and no voice, and it moves nothing: the agent on the face, the nap, the glass.
        assert(!starts && !stops && !switches && !desktop_opens && !notice_reads_sent && !refused && !wakes && s.nap && s.active==0);
    }
    // Each press has a request of its own.
    clarify_up("a","a"); char first[48]; COPY(first,clarify_request); clarify_said("a",false,NULL,12000); fake_random=124;
    needs_touch(13000,300,386); needs_work(last_queued); assert(clarifies==2 && strcmp(first,clarify_request));
    // A press that is not of the page as it is: nothing at all.
    for(int k=0;k<6;k++) {
        needs_up("ab",false); needs_speaks=true; action_t a={.kind=A_NEED_SEND,.value=HT_NEED_CLARIFY,.text="a"};
        if(k==0) strcpy(a.text,"b");
        else if(k==1) a.text[0]=0;
        else if(k==2) needs.row[0].act=HT_NEED_VOICE;
        else if(k==3) assert(ht_needs_send(&needs,"a",HT_NEED_VOICE,"",10000));
        else if(k==4) s.connected=false;
        else view(HOME);
        dispatch(a); assert(!queued && !needs.request[0] && !needs.line_id[0] && s.view==(k==5 ? HOME : NEEDS));
    }
    // Within 0.7 s of a page that came by itself, by a finger that moves off it, over a button its row lost meanwhile, and
    // over a page that came in its place: nothing.
    needs_up("A",true); needs_speaks=true; needs_touch(10000+HT_NEEDS_DEAD_MS-1,300,386); assert(!queued);
    needs_touch(10000+HT_NEEDS_DEAD_MS,300,386); assert(queued==1 && clarifying("a"));
    needs_up("a",false); needs_speaks=true; needs_drag(11000,300,386,300,340); assert(!queued && !presses);
    needs_up("a",false); needs_speaks=true; needs_finger(true,300,386,11000); ht_need_t lost=needs.row[0]; lost.act=HT_NEED_VOICE;
    ui_needs_replace(&lost,1,1); scene_take(); needs_finger(false,300,386,11075); assert(!queued && !needs.sending[0]);
    needs_up("aB",false); needs_speaks=true; needs_finger(true,300,386,11000); needs_rows("B",11030); scene_take();
    needs_finger(false,300,386,11075); assert(!queued && needs_page_is("b"));
    // A wait's page that a visit or a focus opens comes on the host's reply, not under the finger that asked (#4841): for
    // 0.7 s it takes no touch either.
    for(int how=0;how<2;how++) {
        reset(); fake_ms=10000; s.active=1;
        ht_need_t wait=needs_card(); COPY(wait.id,"0000000c"); COPY(wait.agent,"a"); wait.kind=HT_NEED_WAIT;
        ui_needs_replace(&wait,1,1); asked_arrives(how); scene_take(); needs_speaks=true; queued=0;
        needs_touch(10000+HT_NEEDS_DEAD_MS-1,300,386); assert(!queued && needs_page_is("0000000c"));
        needs_touch(10000+HT_NEEDS_DEAD_MS,300,386); assert(queued==1 && clarifying("0000000c"));
    }

    // The words reached: the list without the row comes first, then the result. The card's agent's face at once, whatever
    // other rows wait: they stay behind the bell (Diego, 2026-12-03). An agent off the roster has no face: the page of the
    // next row that waits on the person, also one that was set aside or never seen, else the view the screen came from.
    // With the list lost the same.
    static const struct { const char *rows, *id, *after, *page; } reached[]={{"ab","a","b",NULL},{"ba","a","b",NULL},
        {"cab","a","cb",NULL},{"aB","a","B",NULL},{"a","a","",NULL},{"apb","a","pb",NULL},{"pa","a","p",NULL},
        {"zb","z","b","b"},{"bz","z","b","b"},{"czb","z","cb","b"},{"zB","z","B","b"},{"xz","z","x","x"},{"z","z","",NULL},
        {"zpb","z","pb","b"},{"bpz","z","bp","b"},{"cpzb","z","cpb","b"},{"zp","z","p",NULL},{"pz","z","p",NULL}};
    for(unsigned k=0;k<sizeof reached/sizeof reached[0];k++) for(int none=0;none<2;none++) for(int aside=0;aside<2;aside++) {
        clarify_up(reached[k].rows,reached[k].id);
        if(aside) for(int i=0;i<needs.count;i++) if(i!=needs.index) needs.row[i].state=HT_NEED_ASIDE;
        if(!none) needs_rows(reached[k].after,12000);
        clarify_said(reached[k].id,true,NULL,12000); needs_tick(12010);
        assert(!needs.sending[0] && !needs.line_id[0] && queued==1 && !starts && !switches && !wakes);
        if(!strcmp(reached[k].id,"a")) {
            assert(faced(0));
            needs_closed(); for(int i=0;i<needs.count;i++) assert(needs.row[i].state!=HT_NEED_OPENED);
        } else if(reached[k].page) {
            assert(clarify_over(reached[k].page,NULL) && needs_state(reached[k].page)==HT_NEED_OPENED && s.active==1);
            assert(ht_tab_carousel_index(&needs_carousel)==needs.index && needs_carousel.count==needs.count);
            // It came by itself: for 0.7 s it takes no touch (P2).
            needs_touch(12000+HT_NEEDS_DEAD_MS-1,300,386); assert(presses==1);
            needs_touch(12000+HT_NEEDS_DEAD_MS,300,386); assert(presses==2 && clarifying(reached[k].page));
        } else {
            assert(clarify_back());
            // A card whose list was lost is behind the bell, and does not come by itself.
            if(none) assert(needs_state(reached[k].id)==HT_NEED_ASIDE);
            assert(needs_state("p")!=HT_NEED_OPENED);
            needs_tick(20000); assert(clarify_back());
        }
    }
    // From every view: the agent's face, with nothing else done. The next row stays behind the bell.
    for(int k=0;k<NEEDS_VIEWS;k++) for(int none=0;none<2;none++) for(int more=0;more<2;more++) {
        int v=needs_views[k];
        needs_at(v); s.active=1; if(v==READER) s.offset=5;
        needs_rows(more ? "Ab" : "A",10000); needs_tick(10000); scene_take(); needs_speaks=true;
        needs_touch(11000,300,386); needs_work(last_queued); assert(clarifying("a")); wakes=0;
        if(!none) needs_rows(more ? "b" : "",12000);
        clarify_said("a",true,NULL,12000); assert(faced(0));
        assert(queued==1 && presses==1 && clarifies==1 && !starts && !switches && !app_picks && !desktop_opens && !refused && !wakes);
        needs_tick(21000); assert(faced(0) && (!more || needs_state("b")!=HT_NEED_OPENED));
    }
    // The finger on a pill as it reaches presses nothing, nor talks on the face that is there then.
    for(int none=0;none<2;none++) for(int more=0;more<2;more++) {
        clarify_up(more ? "ab" : "a","a"); if(!more) s.needs_from=HOME;
        needs_finger(true,300,386,11990); if(!none) needs_rows(more ? "b" : "",12000);
        clarify_said("a",true,NULL,12000); needs_tick(13000); needs_finger(false,300,386,13060);
        assert(faced(0) && presses==1 && queued==1 && !starts);
    }
    // Nor does one on its way to the page as the face came, as on a face the screen closed to by itself: the face takes a
    // touch once 450 ms are over.
    for(int none=0;none<2;none++) for(int more=0;more<2;more++) {
        clarify_up(more ? "ab" : "a","a"); if(!none) needs_rows(more ? "b" : "",12000);
        clarify_said("a",true,NULL,12600); assert(faced(0));
        needs_touch(12700,160,233); assert(faced(0) && presses==1 && !starts);
        needs_touch(13100,160,233); assert(starts==1 && s.view==VOICE && !strcmp(target,"a"));
    }
    // It ended for another reason while it was on its way: what is said then is of a page that is gone.
    clarify_up("ab","a"); needs_rows("b",12000); clarify_said("a",false,"Answered elsewhere.",12000); assert(clarify_over("b",NULL));

    // Not sent: the daemon's line, or the dial's own when there is none, on the page as it is, both buttons on.
    for(int said=0;said<3;said++) {
        static const char *const lines[]={"Not sent. Its session changed.",NULL,""};
        clarify_up("ab","a"); clarify_said("a",false,lines[said],12000);
        assert(clarify_over("a",said ? "Not sent. Try again." : lines[0]) && drawn("1/2") && queued==1);
        needs_touch(13000,300,386); needs_work(last_queued);   // the next press takes the line away
        assert(clarifies==2 && clarifying("a") && !drawn_anywhere("Not sent") && clarify_pill("Sending",false));
        clarify_said("a",false,"Still sending.",14000); assert(clarify_over("a","Still sending."));
        needs_touch(15000,160,386); assert(starts==1 && s.view==VOICE && voice_action.value==8 && !strcmp(voice_action.text,"a"));
    }
    // The cable took nothing: at once, and not after 80 s.
    needs_up("a",false); needs_speaks=true; clarify_down=true; needs_touch(11000,300,386); assert(clarifying("a"));
    needs_work(last_queued); assert(!clarifies && clarify_over("a","Not sent. Try again."));
    // No room in the queue, a slot left for the rest: the page stays and says so, and no message screen comes.
    for(unsigned room=0;room<3;room++) {
        needs_up("ab",false); needs_speaks=true; COPY(s.title,"Harness"); congestion=!room; slots=room ? room : 8;
        needs_touch(11000,300,386);
        if(room<2) {
            assert(clarify_over("a","Not sent. Try again.") && !queued && !refused && !strcmp(s.title,"Harness"));
            congestion=false; slots=8; needs_touch(12000,300,386);   // there is room again
        }
        needs_work(last_queued); assert(queued==1 && clarifies==1 && clarifying("a") && needs_page_is("a"));
    }
    // What the queue still holds of a send that is over goes nowhere: its row went, 80 s passed, the session ended, or it is
    // another row's or another press's.
    for(int k=0;k<5;k++) {
        needs_up("ab",false); needs_speaks=true; needs_touch(11000,300,386); action_t held=last_queued; assert(queued==1);
        if(k==0) needs_rows("b",12000);
        else if(k==1) needs_tick(11075+HT_NEEDS_CLARIFY_MS);
        else if(k==2) { ui_needs_forget(); needs_rows("ab",12000); }
        else if(k==3) strcpy(held.text,"b");
        else { needs_tick(11075+HT_NEEDS_CLARIFY_MS); fake_random=124; scene_take(); needs_touch(100000,300,386); }
        needs_work(held); assert(!clarifies);
        if(k==4) { needs_work(last_queued); assert(clarifies==1 && clarifying("a")); }
    }

    // 80 s from the press, also over the clock's wrap: the dial's own line, both buttons on.
    for(int wrap=0;wrap<2;wrap++) {
        uint32_t at=wrap ? 0u-40000u : 11000, over=at+HT_NEEDS_CLARIFY_MS;
        needs_up("ab",false); needs_speaks=true; needs_rows("ab",at-1000); gesture.guard_valid=false;   // the clock jumped
        needs_touch(at-75,300,386); needs_work(last_queued);
        needs_tick(over-1); scene_take(); assert(clarifying("a") && clarify_pill("Sending",false));
        unsigned was=changes; needs_tick(over);
        assert(changes!=was && clarify_over("a","No answer. Check your computer.") && queued==1 && !refused && !wakes);
        // A late answer changes nothing: the rows say the truth.
        for(int ok=0;ok<2;ok++) {
            clarify_said("a",ok,"Too late.",over+1000);
            assert(clarify_over("a","No answer. Check your computer."));
        }
        // Nor does one that comes while the next press is on its way. That one is answered by its own.
        char late[48]; COPY(late,clarify_request); fake_random=124;
        needs_touch(over+2000,300,386); needs_work(last_queued); assert(clarifies==2 && strcmp(late,clarify_request));
        ui_clarify_result("a",late,true,NULL); assert(clarifying("a") && needs_page_is("a"));
        clarify_said("a",false,"Still sending.",over+2100); assert(clarify_over("a","Still sending."));
        // It went after all, late: no send is on its way, so the row behind the bell is not the next page.
        needs_rows("b",over+3000); assert(s.view==HOME && needs_state("b")==HT_NEED_BEHIND);
    }
    // A late one, the list first as it comes: the row is gone with it.
    clarify_up("a","a"); needs_tick(11075+HT_NEEDS_CLARIFY_MS); needs_rows("",95000); clarify_said("a",true,NULL,95000); assert(clarify_back());

    // The page turned meanwhile stays, with nothing said on it: what is said is on the row's own page.
    enum { REACHED, REACHED_LOST, REFUSED, TIMED_OUT, CLARIFY_ENDS };
    for(int end=0;end<CLARIFY_ENDS;end++) for(int to=0;to<2;to++) {
        const char *page=to ? "c" : "b";
        clarify_up("cab","a"); needs_drag(12000,to ? 180 : 290,233,to ? 290 : 180,233); assert(needs_page_is(page) && clarifying("a"));
        int at=needs_carousel.position;
        if(end==REACHED) needs_rows("cb",13000);
        if(end==TIMED_OUT) needs_tick(11075+HT_NEEDS_CLARIFY_MS);
        else clarify_said("a",end!=REFUSED,"Still sending.",13000);
        // The page the person turned to is not Clarify's, so nothing is drawn over it, nor does it come by itself.
        scene_take(); assert(needs_page_is(page) && !needs.sending[0] && clarify_pill("Clarify",true));
        assert(!needs.by_itself && !s.error_until);
        assert(end==REACHED ? ht_tab_carousel_index(&needs_carousel)==needs.index : needs_carousel.position==at);
        assert(!drawn_anywhere("Still sending") && !drawn_anywhere("No answer"));
        if(end==REACHED) { assert(needs_state("a")<0); continue; }
        needs_drag(100000,to ? 290 : 180,233,to ? 180 : 290,233); assert(needs_page_is("a"));
        assert(!!drawn("Still sending.")==(end==REFUSED) && !!drawn("No answer. Check your computer.")==(end==TIMED_OUT));
    }
    // Set aside meanwhile it stays aside, wherever the person is, and what is said waits for the bell.
    for(int end=0;end<CLARIFY_ENDS;end++) for(int how=0;how<WAYS_ASIDE;how++) for(int there=0;there<2;there++) {
        clarify_up("a","a"); needs_put_aside(how,12000); assert(clarify_back() && clarifying("a"));
        if(there) view(AGENT);
        if(end==REACHED) needs_rows("",14000);
        if(end==TIMED_OUT) needs_tick(11075+HT_NEEDS_CLARIFY_MS);
        else clarify_said("a",end!=REFUSED,"Still sending.",14000);
        needs_tick(95000); assert(s.view==(there ? AGENT : SETTINGS) && queued==1 && !needs.sending[0] && !wakes);
        if(end==REACHED) { assert(!needs.count); continue; }
        assert(needs_state("a")==HT_NEED_ASIDE); ui_notif_open(); scene_take();
        assert(needs_page_is("a") && clarify_pill("Clarify",true));
        assert(!!drawn("Still sending.")==(end==REFUSED) && !!drawn("No answer. Check your computer.")==(end==TIMED_OUT));
    }
    // The screen closed just as it ended, with no tick between: the line is not taken away with the page.
    for(int end=REFUSED;end<=TIMED_OUT;end++) {
        clarify_up("a","a"); view(HOME);
        if(end==TIMED_OUT) needs_tick(11075+HT_NEEDS_CLARIFY_MS); else clarify_said("a",false,"Still sending.",14000);
        needs_tick(95000); assert(needs_state("a")==HT_NEED_ASIDE && !strcmp(needs.line_id,"a"));
    }
    // Under a message: the page it gives way to is as it is by then, and it closes with its row.
    for(int end=0;end<CLARIFY_ENDS;end++) for(int more=0;more<2;more++) {
        clarify_up(more ? "ab" : "a","a"); needs_over(TOAST);
        if(end==REACHED) needs_rows(more ? "b" : "",14000);
        if(end==TIMED_OUT) needs_tick(11075+HT_NEEDS_CLARIFY_MS);
        else clarify_said("a",end!=REFUSED,"Still sending.",14000);
        assert(s.view==MESSAGE && !strcmp(s.message,over_says[TOAST]) && !needs.sending[0]);
        needs_over_ends(BY_TAP,95000);
        if(end==REFUSED || end==TIMED_OUT) assert(needs_page_is("a") && drawn(end==REFUSED ? "Still sending." : "No answer. Check your computer."));
        else assert(clarify_back());
        assert(queued==1);
    }
    // Unplugged while it is on its way: the rows go with the session, and its answer, if it comes, is nobody's.
    clarify_up("ab","a"); ui_needs_forget(); ui_set_connected(false); assert(clarify_back() && !needs.sending[0]);
    ui_set_connected(true); needs_rows("ab",20000); clarify_said("a",true,NULL,20000); needs_tick(30000);
    assert(clarify_back() && needs_state("a")==HT_NEED_BEHIND && !needs.line_id[0]);
    // WHOSE FACE. The row's agent, as it was when Clarify was pressed: by its answer the row is gone.
    for(int none=0;none<2;none++) {
        needs_at(SETTINGS); ht_need_t row=needs_card(); COPY(row.id,"a"); COPY(row.agent,"b");
        ui_needs_replace(&row,1,1); ui_notif_open(); scene_take(); needs_speaks=true; s.active=0;
        needs_touch(11000,300,386); needs_work(last_queued); if(!none) needs_rows("",12000);
        clarify_said("a",true,NULL,12000); portrait(dir,"needs-reached"); assert(faced(1));
    }
    // Over the clock's wrap: the same.
    needs_up("a",false); needs_speaks=true; s.active=1; needs_rows("a",0u-4000u); gesture.guard_valid=false;   // the clock jumped
    needs_touch(0u-3000u,300,386); needs_work(last_queued); needs_rows("",0u-2000u); clarify_said("a",true,NULL,1000);
    assert(faced(0));
    // Asleep it wakes nothing.
    clarify_up("a","a"); fake_asleep=true; needs_rows("",12000); clarify_said("a",true,NULL,12000); assert(faced(0) && !wakes);
    // Off the roster, behind the next page it raises n/m alone, as behind any page.
    clarify_up("zb","z"); needs_rows("b",12000); clarify_said("z",true,NULL,12000); needs_rows("bC",12500);
    assert(clarify_over("b",NULL) && drawn("1/2") && needs_state("c")==HT_NEED_AHEAD);
    needs_put_aside(BY_CROSS,16000); needs_tick(19000); assert(needs_page_is("c"));
    // A card that may take the screen, come before the answer or after it, is still ahead on the face: it takes the screen
    // as from any face, once the last touch is 2 s old (P2). Once it had taken the screen nothing is done over it.
    for(int up=0;up<2;up++) {
        clarify_up("a","a"); needs_rows("",14000); needs_rows("C",14001); if(up) { needs_tick(14002); assert(needs_page_is("c")); }
        clarify_said("a",true,NULL,14003);
        if(up) assert(needs_page_is("c") && !s.error_until && needs_state("c")==HT_NEED_OPENED && needs.by_itself && wakes==1);
        else { assert(faced(0) && needs_state("c")==HT_NEED_AHEAD); needs_tick(14004); assert(needs_page_is("c") && wakes==1); }
    }
    clarify_up("a","a"); needs_rows("",12000); clarify_said("a",true,NULL,12000); needs_rows("C",12500);
    needs_tick(11075+HT_NEEDS_QUIET_MS-1); assert(faced(0) && needs_state("c")==HT_NEED_AHEAD && !wakes);
    needs_tick(11075+HT_NEEDS_QUIET_MS); assert(needs_page_is("c") && needs.by_itself && wakes==1);
    // With the list lost the face comes from the card's own page: no next page is turned to on the way, so none is taken as
    // seen nor its text asked, and a card never seen still takes the screen once the last touch is 2 s old (Diego D1,
    // 2026-12-02: a Needs you card must pop up; the PM, 2026-12-03).
    clarify_up("aBc","a"); host_features|=CABLE_FEATURE_NEEDS_TEXT; needs_texts_sync(); int asks=text_asks;
    clarify_said("a",true,NULL,12000);
    assert(faced(0) && needs_state("b")==HT_NEED_AHEAD && text_asks==asks && !wakes);
    needs_tick(11075+HT_NEEDS_QUIET_MS); assert(needs_page_is("b") && needs.by_itself && wakes==1);
    // A card seen before the answer, turned past on the way to Clarify's page, stays behind the bell: the face stays.
    for(int none=0;none<2;none++) {
        clarify_up("Ba","a"); assert(needs_state("b")==HT_NEED_OPENED); if(!none) needs_rows("B",12000);
        clarify_said("a",true,NULL,12000); needs_tick(20000);
        assert(faced(0) && needs_state("b")==HT_NEED_ASIDE && !wakes);
    }
    // The row whose list was lost is in the next one, or goes with it: its page is not there again.
    for(int still=0;still<2;still++) {
        clarify_up("a","a"); clarify_said("a",true,NULL,12000); needs_rows(still ? "a" : "",12500);
        assert(faced(0) && needs_state("a")==(still ? HT_NEED_ASIDE : -1)); needs_tick(20000); assert(faced(0));
    }

    // The face comes from the card's own page, or from what stands there since the list took that page, if nothing moved
    // since. Anywhere else (set aside, under a voice, a question or another message, home) what is there stays.
    // The answer comes after the list, with the person there before the list or after it, and with the list lost.
    enum { SPEAKS, IS_ASKED, IS_TOLD, WENT_HOME, PUT_ASIDE, ELSEWHERES };
    enum { BEFORE_LIST, AFTER_LIST, LIST_LOST, WHENS };
    for(int where=0;where<ELSEWHERES;where++) for(int when=0;when<WHENS;when++) for(int more=0;more<2;more++) {
        clarify_up(more ? "ab" : "a","a"); COPY(s.title,"Harness"); COPY(s.message,"One.");
        if(when==AFTER_LIST) needs_rows(more ? "b" : "",12000);
        switch(where) {
        case SPEAKS: s.voice_return=s.view; s.voice_open=true; view(VOICE); break;
        case IS_ASKED: view(QUESTION); break;
        case IS_TOLD: view(MESSAGE); break;
        case WENT_HOME: view(HOME); break;
        case PUT_ASIDE:
            if(s.view==NEEDS) needs_put_aside(BY_CROSS,12900);
            else { view(HOME); view(SETTINGS); s.offset=2; }
            break;
        }
        int v=s.view, offset=s.offset; assert(v!=NEEDS);
        if(when==BEFORE_LIST) needs_rows(more ? "b" : "",13500);
        clarify_said("a",true,NULL,14000);
        assert(s.view==v && s.offset==offset && s.active==1 && !s.error_until && !strcmp(s.title,"Harness") && !strcmp(s.message,"One."));
        needs_tick(20000); assert(s.view==v && queued==1 && !wakes);
    }
    // Nor where the screen closed with another row's page, the one the person had turned to.
    clarify_up("ab","a"); needs_turn_to("b"); needs_rows("",12000); assert(clarify_back());
    clarify_said("a",true,NULL,12000); assert(clarify_back() && !s.error_until);
    // Nor over the page the person turned to, their finger down or that page on its way as a list came that kept Clarify's row.
    for(int glides=0;glides<2;glides++) for(int none=0;none<2;none++) {
        clarify_up("ab","a"); needs_finger(true,290,233,12000); needs_finger(true,glides ? 260 : 275,233,12030);
        if(glides) needs_finger(false,240,233,12060);
        needs_rows("ab",12070); assert(needs_page_is("a") && clarifying("a"));
        if(!glides) { needs_finger(true,200,233,12100); needs_finger(false,180,233,12150); }
        for(uint32_t t=12180;t<=12500;t+=30) { needs_tick(t); scene_take(); }
        assert(needs_page_is("b") && clarifying("a") && !needs_carousel.animating);
        if(!none) needs_rows("b",13000);
        clarify_said("a",true,NULL,14000); assert(needs_page_is("b") && !s.error_until && !s.needs_under);
    }
    // Set aside and come back to by the bell, its own page is up again: the face, whether the list takes that page or is
    // lost. Had the list come while it was aside, the page the bell opens is another card's: not.
    for(int none=0;none<2;none++) {
        clarify_up("ab","a"); needs_put_aside(BY_CROSS,12000); ui_notif_open(); assert(needs_page_is("a"));
        if(!none) needs_rows("b",13000);
        clarify_said("a",true,NULL,14000); assert(faced(0));
    }
    clarify_up("ab","a"); needs_put_aside(BY_CROSS,12000); needs_rows("b",13000); ui_notif_open(); assert(needs_page_is("b"));
    clarify_said("a",true,NULL,14000); assert(needs_page_is("b") && !s.error_until && !s.needs_under);
    // Set aside, and a card took the screen by itself, with the list and with it lost: nothing is drawn over that card, and
    // the finger on it counts, on its pill too where that is on (none is while Clarify is on its way).
    for(int none=0;none<2;none++) {
        clarify_up("a","a"); needs_put_aside(BY_CROSS,12000); needs_rows(none ? "aC" : "C",13000); needs_tick(20000); scene_take();
        int x=none ? 233 : 160, y=none ? 230 : 386;
        assert(needs_page_is("c")); needs_finger(true,x,y,21000); assert(s.pressed>=0);
        clarify_said("a",true,NULL,21030); assert(needs_page_is("c") && !s.error_until && !s.needs_under && !s.touch_cancelled);
        needs_finger(false,x,y,21075);
        assert(none ? desktop_opens==1 && !strcmp(last_queued.text,"c") : presses==2 && press.value==HT_NEED_VOICE && !strcmp(press.text,"c"));
    }
    // A message over its page that gives way to another card between the list and the answer: not. To its own page: the face.
    for(int how=0;how<OVER_ENDS;how++) {
        if(how==BY_TIME) continue;   // a toast has no time of its own
        clarify_up("a","a"); needs_over(TOAST); needs_rows("C",12000); needs_over_ends(how,13000); needs_tick(20000); scene_take();
        assert(needs_page_is("c")); clarify_said("a",true,NULL,21000); assert(needs_page_is("c") && !s.error_until && !s.needs_under);
        for(int none=0;none<2;none++) {
            clarify_up("a","a"); needs_over(TOAST); needs_over_ends(how,13000); assert(needs_page_is("a"));
            if(!none) needs_rows("",14000);
            clarify_said("a",true,NULL,15000); assert(faced(0));
        }
    }
    // The next page's own row went too before the answer: the page after that is not the one that came in Clarify's place.
    clarify_up("aBC","a"); needs_rows("BC",12000); assert(needs_page_is("b")); needs_rows("C",12500); assert(needs_page_is("c"));
    clarify_said("a",true,NULL,13000); assert(needs_page_is("c") && !s.error_until && !s.needs_under);

    // A finger down since the list took the row, whatever it does on the view that stands there: nothing is drawn, the view is
    // as the person left it, and the contact goes on to its own end.
    enum { PRESSED, HALFWAY, LET_GO, FINGERS };
    static const int slides[][4]={{300,233,180,233},{180,233,290,233},{233,300,233,180},{233,180,233,290}};
    for(int k=0;k<NEEDS_VIEWS;k++) for(int f=0;f<FINGERS;f++) for(unsigned d=0;d<sizeof slides/sizeof slides[0];d++) {
        int v=needs_views[k]; const int *at=slides[d];
        needs_at(v); s.active=1; if(v==READER) s.offset=5;
        needs_rows("A",10000); needs_tick(10000); scene_take(); needs_speaks=true;
        needs_touch(11000,300,386); needs_work(last_queued); needs_rows("",12000); scene_take(); assert(clarifies==1 && s.view==v);
        COPY(s.title,"Harness"); int from=s.offset;
        if(f==LET_GO) needs_drag(13000,at[0],at[1],at[2],at[3]);
        else needs_finger(true,at[0],at[1],13000);
        if(f==HALFWAY) needs_finger(true,(at[0]+at[2])/2,(at[1]+at[3])/2,13060);
        scene_take(); int there=s.view, offset=s.offset, panes=pane_carousel.position, news=inbox_carousel.position;
        // These do move it: the news, the panes between two of their pages, the text.
        if(d<2 && v==INBOX && f==LET_GO) assert(offset!=from);
        if(d<2 && v==AGENTS && f==HALFWAY) assert(pane_carousel.touching && panes%HT_TAB_PITCH);
        if(d==2 && v==READER && f==LET_GO) assert(offset==from+5);
        clarify_said("a",true,NULL,13500);
        assert(s.view==there && s.offset==offset && pane_carousel.position==panes && inbox_carousel.position==news);
        assert(!s.error_until && !s.needs_under && (f==LET_GO || !s.touch_cancelled) && !strcmp(s.title,"Harness"));
        if(f==LET_GO) continue;
        needs_finger(false,at[2],at[3],13600);
        for(uint32_t t=13630;t<=14000;t+=30) { needs_tick(t); scene_take(); }
        assert(!pane_carousel.touching && !(pane_carousel.position%HT_TAB_PITCH) && !s.needs_under);
    }
    // Nor over the next page: its pill, down as the answer comes, is pressed.
    clarify_up("ab","a"); needs_rows("b",12000); scene_take(); needs_finger(true,160,386,13000); assert(s.pressed>=0);
    clarify_said("a",true,NULL,13030); assert(needs_page_is("b") && !s.error_until && !s.touch_cancelled);
    needs_finger(false,160,386,13075); assert(presses==2 && press.value==HT_NEED_VOICE && !strcmp(press.text,"b"));
    // The button down since: the page stays, and let go it does what it was pressed for. But the press that woke the glass
    // was for that alone, on a page.
    for(int woke=0;woke<2;woke++) {
        clarify_up("ab","a"); needs_rows("b",12000); fake_ms=13000; ui_boot_pressed(woke); clarify_said("a",true,NULL,13030);
        assert(woke ? faced(0) : needs_page_is("b") && !s.error_until && !s.needs_under);
        fake_ms=13075; ui_boot_released();
        if(woke) assert(faced(0)); else assert(clarify_back() && needs_state("b")==HT_NEED_ASIDE);
        clarify_up("a","a"); needs_rows("",12000); fake_ms=13000; ui_boot_pressed(woke); assert(s.view==HOME);
        clarify_said("a",true,NULL,13030); ui_boot_released(); assert(s.view==HOME && !s.error_until && !s.needs_under);
    }
    // The face moved since: the computer's focus, the ring of an app picked before, its agent gone from the roster. The focus
    // it had already moves nothing, and none of them moves the next page.
    enum { FOCUSED, LANDED, LEFT, SAME, MOVES };
    for(int how=0;how<MOVES;how++) for(int over=0;over<3;over++) {
        int v=over==2 ? NEEDS : over ? READER : AGENT;
        needs_at(v==NEEDS ? AGENT : v); s.active=1; needs_rows(v==NEEDS ? "Ab" : "A",10000); needs_tick(10000); scene_take();
        needs_speaks=true; needs_touch(11000,300,386); needs_work(last_queued); needs_rows(v==NEEDS ? "b" : "",12000);
        assert(s.view==v && clarifies==1);
        switch(how) {
        case FOCUSED: ui_focus_project("a"); break;
        case LANDED: COPY(s.app_landing,"orca"); COPY(s.app_shown,"orca"); ui_land_after_reload(); break;
        case LEFT: ui_project_remove("b"); break;
        case SAME: ui_focus_project("b"); break;
        }
        assert(s.active==(how==SAME) && s.view==v);
        clarify_said("a",true,NULL,13000);
        assert(how==SAME || v==NEEDS ? faced(0) : s.view==v && !s.error_until && !s.needs_under);
    }
    // What the list itself did to the news under the page is no move: the face, and a pane question that went with the card
    // has its page there again.
    needs_at(INBOX); s.notice[0].question=true; s.offset=1;
    ht_need_t went[2]={needs_card(),needs_card()};
    COPY(went[0].id,"a"); COPY(went[0].agent,"a"); went[0].take=true;
    COPY(went[1].id,"q"); COPY(went[1].agent,"b"); went[1].kind=HT_NEED_PANE; went[1].act=0;
    ui_needs_replace(went,2,2); needs_tick(10000); scene_take(); needs_speaks=true; assert(needs_page_is("a"));
    int pages=notice_pages(); needs_touch(11000,300,386); needs_work(last_queued);
    needs_rows("",12000); assert(s.view==INBOX && s.offset==1 && notice_pages()==pages+1);
    clarify_said("a",true,NULL,12100); assert(faced(0) && notice_pages()==pages+1);

    // It comes once, by the first answer to the press that is on its way, less than 80 s after that.
    for(int more=0;more<2;more++) {
        int v=more ? NEEDS : SETTINGS;
        #define SENT() do { clarify_up(more ? "ab" : "a","a"); needs_rows(more ? "b" : "",12000); assert(s.view==v); } while(0)
        #define NOT_DRAWN() assert(s.view==v && !s.error_until && !s.needs_under)
        SENT(); clarify_said("a",true,NULL,12000); assert(faced(0)); s.active=1; clarify_said("a",true,NULL,16000); assert(faced(1));
        SENT(); clarify_said("a",false,"Answered elsewhere.",12000); NOT_DRAWN(); clarify_said("a",true,NULL,12100); NOT_DRAWN();
        SENT(); ui_clarify_result("a","c-another",true,NULL); NOT_DRAWN(); ui_clarify_result("a","",true,NULL); NOT_DRAWN();
        ui_clarify_result("a",NULL,true,NULL); NOT_DRAWN(); clarify_said("a",true,NULL,12100); assert(faced(0));
        SENT(); clarify_said("a",true,NULL,11075+HT_NEEDS_CLARIFY_MS-1); assert(faced(0));
        SENT(); clarify_said("a",true,NULL,11075+HT_NEEDS_CLARIFY_MS); NOT_DRAWN();
        // A session that ended, and a dial that started again: nothing, also on the page of a card that is there by then.
        for(int reboot=0;reboot<2;reboot++) {
            SENT(); char request[48]; COPY(request,clarify_request);
            if(reboot) needs_at(SETTINGS); else { ui_needs_forget(); ui_set_connected(false); ui_set_connected(true); }
            needs_rows("ab",13000); if(more) ui_notif_open();
            ui_clarify_result("a",request,true,NULL); NOT_DRAWN(); ui_clarify_result("a","",true,NULL); NOT_DRAWN();
            ui_clarify_result("a",NULL,true,NULL); NOT_DRAWN();
        }
        #undef SENT
        #undef NOT_DRAWN
    }
    // Not sent, and pressed again: that press's answer is its own, and the first's, said once more, is nobody's.
    clarify_up("ab","a"); COPY(first,clarify_request); clarify_said("a",false,NULL,12000); assert(clarify_over("a","Not sent. Try again."));
    fake_random=124; needs_touch(13000,300,386); needs_work(last_queued); assert(clarifies==2 && strcmp(first,clarify_request));
    ui_clarify_result("a",first,true,NULL); assert(clarifying("a") && needs_page_is("a"));
    needs_rows("b",14000); ui_clarify_result("a",first,true,NULL); assert(needs_page_is("b"));
    clarify_said("a",true,NULL,14000); assert(faced(0));
    // The next page's own Clarify, pressed before the first is answered: that answer moves nothing, its own goes to its face.
    clarify_up("ab","a"); COPY(first,clarify_request); needs_rows("b",12000); fake_random=124; scene_take();
    needs_touch(13000,300,386); needs_work(last_queued); assert(clarifying("b"));
    ui_clarify_result("a",first,true,NULL); assert(clarifying("b") && needs_page_is("b"));
    needs_rows("",14000); s.active=0; clarify_said("b",true,NULL,14000); assert(faced(1));
    reset();
    puts("needs: Clarify's press, each end of it PASS");
}
// A finger from there to there in `held` ms, its drift felt on the way.
static void needs_thumb(uint32_t t, int x0, int y0, int x1, int y1, uint32_t held) {
    needs_finger(true,x0,y0,t); needs_finger(true,(x0+x1)/2,(y0+y1)/2,t+held/2); needs_finger(false,x1,y1,t+held);
    scene_take();
    for(uint32_t i=1;i<=8;i++) { needs_tick(t+held+i*30); scene_take(); }
}
// The buttons answer a thumb's press, as the face's footer does: let go inside the target, within 1.8 s, whatever it drifted.
static void needs_thumb_checks(void) {
    static const struct { int x, y, w, button; } pill[2]={{60,352,165,HT_NEED_VOICE},{241,352,165,HT_NEED_CLARIFY}};
    static const uint32_t held[]={25,200,351,500,649,700,1200,1799,1800,2500};
    static const int drift[][2]={{0,0},{11,0},{14,9},{-25,10},{30,-20},{0,-30},{-40,0},{50,12}};
    for(int p=0;p<2;p++) for(unsigned h=0;h<sizeof held/sizeof held[0];h++) for(unsigned d=0;d<sizeof drift/sizeof drift[0];d++) {
        int x=pill[p].x+82, y=386;
        needs_up("ab",false); needs_speaks=true; needs_thumb(11000,x,y,x+drift[d][0],y+drift[d][1],held[h]);
        bool counts=held[h]<1800;
        assert(presses==counts && (!counts || (press.value==pill[p].button && !strcmp(press.text,"a"))));
        assert(p ? queued==counts && clarifying("a")==counts : starts==counts && s.view==(counts ? VOICE : NEEDS));
        if(p) assert(needs_page_is("a") && !starts);
        // The four corners of its target, from the middle: a slow one drifts as far as it likes, short of a swipe.
        static const int corner[4][2]={{30,10},{30,60},{-30,10},{-30,60}};
        if(h!=3 || d>=4) continue;
        int cx=corner[d][0]<0 ? pill[p].x : pill[p].x+pill[p].w-1, cy=pill[p].y+corner[d][1];
        needs_up("ab",false); needs_thumb(11000,cx+(corner[d][0]<0 ? 30 : -30),cy,cx,cy,500); assert(presses==1);
        // One pixel off it nothing starts, on no side.
        cx+=corner[d][0]<0 ? -1 : 1;
        needs_up("ab",false); needs_thumb(11000,cx+(corner[d][0]<0 ? 30 : -30),cy,cx,cy,500); assert(!presses && needs_page_is("a"));
    }
    for(int p=0;p<2;p++) {
        int x=pill[p].x+82, other=pill[!p].x+82;
        // A drag off it starts nothing, up, down and onto the other one.
        needs_up("ab",false); needs_thumb(11000,x,386,x,351,500); assert(!presses && needs_page_is("a"));
        needs_up("ab",false); needs_thumb(11000,x,386,x,430,500); assert(!presses && needs_page_is("a"));
        needs_up("a",false); needs_thumb(11000,x,386,other,386,500); assert(!presses && needs_page_is("a"));
        // A swipe that begins on it is a swipe, also one that ends on it: it turns the page, or sets it aside.
        needs_up("abc",false); needs_turn_to("b"); scene_take(); needs_thumb(11000,x+35,386,x-35,386,200);
        assert(!presses && needs_page_is("c"));
        needs_up("abc",false); needs_turn_to("b"); scene_take(); needs_thumb(11000,x-35,386,x+35,386,200);
        assert(!presses && needs_page_is("a"));
        needs_up("ab",false); needs_thumb(11000,x,424,x,366,200); assert(!presses && s.view==HOME && needs_state("a")==HT_NEED_ASIDE);
        // Begun within 0.7 s of a page that came by itself, or in the place of which one did; lost by the sensor; or on a
        // button that is off: nothing.
        needs_up("A",true); needs_thumb(10000+HT_NEEDS_DEAD_MS-1,x,386,x+20,390,500); assert(!presses);
        needs_thumb(12000,x,386,x+20,390,500); assert(presses==1);
        needs_up("aB",false); needs_finger(true,x,386,11000); needs_rows("B",11100); scene_take(); needs_finger(false,x+20,390,11500);
        assert(!presses && needs_page_is("b"));
        needs_up("a",false); needs_finger(true,x,386,11000); fake_ms=11100; habitat_touch_cancel(); needs_finger(false,x,386,11500); assert(!presses);
        needs_up("a",false); s.connected=false; scene_take(); needs_thumb(11000,x,386,x+20,390,500); assert(!presses);
        needs_up("ab",false); assert(ht_needs_send(&needs,"b",HT_NEED_CLARIFY,"c-1",10000)); scene_take();
        needs_thumb(11000,x,386,x+20,390,500); assert(!presses);
    }
    // Voice alone, in the middle.
    ht_need_t row=needs_card(); row.act=HT_NEED_VOICE; needs_at(HOME); ui_needs_replace(&row,1,1); ui_notif_open(); scene_take();
    needs_thumb(11000,233,386,255,400,900); assert(presses==1 && press.value==HT_NEED_VOICE);
    // The text and the cross keep a tap's own rule.
    needs_up("a",false); needs_thumb(11000,233,230,253,235,500); assert(!desktop_opens && needs_page_is("a"));
    needs_up("a",false); needs_thumb(11000,233,32,253,35,500); assert(needs_page_is("a"));
    reset();
    puts("needs: a thumb's press on its buttons PASS");
}
/*
 * THE BUTTON on a needs page, and on a message over it (Diego, 2026-11-30): the press that wakes the glass does nothing, and
 * one that is held turns it off and does nothing else. So a tap counts when it is let go. Any other view takes it at the
 * press, as it did, whatever the glass was.
 */
static void needs_button_checks(void) {
    for(int over=0;over<2;over++) for(int what=0;what<OVERS;what++) {
        if(!over && what) continue;
        #define UP() do { needs_at(SETTINGS); needs_rows("aB",10000); ui_notif_open(); needs_tick(10000); scene_take(); if(over) needs_over(what); } while(0)
        int v=over ? MESSAGE : NEEDS;
        // It woke the glass: nothing, then or when it is let go. The next one is a tap.
        UP(); fake_ms=12000; ui_boot_pressed(true); assert(s.view==v); fake_ms=12200; ui_boot_released(); needs_tick(12200);
        assert(s.view==v && needs_state("a")==HT_NEED_OPENED && s.last_touch==12200);
        if(over) assert(!strcmp(s.message,over_says[what]));
        fake_ms=13000; boot_tap(); needs_tick(13000);
        if(over) assert(needs_page_is("a")); else assert(s.view==SETTINGS && needs_state("a")==HT_NEED_ASIDE);
        // Held: the glass turns off, and what was on it is there when it is on again.
        UP(); fake_ms=12000; ui_boot_pressed(false); needs_tick(12800); fake_asleep=true; needs_tick(17000); fake_asleep=false;
        assert(s.view==v && needs_state("a")==HT_NEED_OPENED && needs_state("b")==HT_NEED_AHEAD);
        // The press that wakes it again is not the end of that one.
        fake_ms=17100; ui_boot_pressed(true); ui_boot_released(); assert(s.view==v && needs_state("a")==HT_NEED_OPENED);
        // It counts where it was pressed. The page gone meanwhile, with another in its place or none; a message over it, or
        // the message that was over it gone.
        for(int then=0;then<4;then++) {
            UP(); fake_ms=12000; ui_boot_pressed(false); fake_ms=12100;
            if(then==0) needs_rows("B",12100);
            else if(then==1) needs_rows("",12100);
            else if(then==2) { if(over) { assert(message_over()); } else ui_show_error("Harness","One."); }
            else view(OTA);
            int there=s.view; scene_take(); fake_ms=12200; ui_boot_released(); needs_tick(12200);
            bool ended=over && then<2;   // the message itself is still there
            if(!ended) assert(s.view==there); else assert(s.view==SETTINGS);
            assert(!queued && !starts);
        }
        #undef UP
    }
    // Pressed on a page that goes, and let go over 0.7 s after another came in its place: it was not pressed on that one.
    needs_up("aB",false); fake_ms=12000; ui_boot_pressed(false); needs_rows("B",12020); assert(needs_page_is("b"));
    fake_ms=12740; ui_boot_released(); assert(needs_page_is("b"));
    fake_ms=12800; boot_tap(); assert(s.view==HOME);
    // Let go with nothing pressed, or once more: nothing.
    needs_up("a",false); ui_boot_released(); assert(needs_page_is("a"));
    boot_tap(); assert(s.view==HOME); ui_notif_open(); ui_boot_released(); assert(needs_page_is("a"));
    // Every other view, with rows and with none, on a glass that was dark and one that was not: at the press, and the release
    // does nothing, also to the page that is there by then.
    for(int rows=0;rows<2;rows++) for(int woke=0;woke<2;woke++) {
        for(int k=0;k<NEEDS_VIEWS;k++) {
            needs_at(needs_views[k]); if(rows) needs_rows("a",10000);
            ui_boot_pressed(woke); assert(s.view==HOME); ui_boot_released(); assert(s.view==HOME && !queued);
        }
        needs_at(AGENT); s.agents[0].busy=true; if(rows) needs_rows("a",10000); ui_boot_pressed(woke); assert(s.view==STOP);
        ui_boot_released(); assert(s.view==STOP); ui_boot_pressed(woke); assert(s.view==HOME);
        recording=true; view(VOICE); s.voice_open=true; ui_boot_pressed(woke); assert(!recording && !s.voice_open && s.view==HOME);
        if(rows) ui_notif_open();
        int v=s.view; ui_boot_released(); assert(s.view==v);
    }
    needs_up("A",true); s.voice_return=NEEDS; s.voice_open=recording=true; view(VOICE); fake_ms=20000; ui_boot_pressed(false);
    assert(!recording); ui_notif_open(); assert(needs_page_is("a")); fake_ms=20100; ui_boot_released(); assert(needs_page_is("a"));
    // The screen that opens while the button is down was not pressed.
    needs_at(SETTINGS); needs_rows("A",9000); fake_ms=10000; ui_boot_pressed(false); s.last_touch=0; needs_tick(10100);
    assert(needs_page_is("a")); fake_ms=12000; ui_boot_released(); assert(needs_page_is("a"));
    reset();
    puts("needs: the button, the press that wakes the glass and the one that turns it off PASS");
}
// A dial whose daemon says no `needs`: no view is left, woken or looked at sooner for a row that is not there.
static void needs_never_checks(void) {
    for(int had=0;had<2;had++) for(int k=0;k<NEEDS_VIEWS;k++) {
        needs_at(needs_views[k]); int offset=s.offset;
        if(had) { needs_rows("ab",10000); ui_needs_forget(); wakes=0; }
        assert(s.view==needs_views[k]);
        for(uint32_t t=10000;t<=60000;t+=500) { needs_tick(t); if(s.view!=INBOX) scene_take(); assert(s.view==needs_views[k] && s.offset==offset); }
        assert(!wakes && !queued && !needs.count && !presses);
        dispatch((action_t){.kind=A_NEED}); dispatch((action_t){.kind=A_NEED_ASIDE}); assert(s.view==needs_views[k] && !queued);
        s.agents[0].busy=false; ui_boot_pressed(k&1); assert(s.view==HOME); ui_boot_released(); assert(s.view==HOME);
    }
    reset();
    puts("needs: none, every view stays as it was PASS");
}
/*
 * C7 (Diego, 2026-12-02; the PM's answers a and b): a `once` row, a waiting or plain card in a Harness pane, counts on
 * the pill until a person saw its page, and stays a row the pull from the top opens. Seen: the
 * person opened it, turned to it, or touched the glass or pressed the button while it was there, past its dead time.
 * Whatever else took the page off the glass leaves it counted: on doubt, it counts.
 */
static unsigned bell(void) { return (unsigned)ht_needs_bell(&needs); }
// The screen on that row over the face, by itself at 10,000 ms or from the pill.
static void once_up(const char *letters, const char *once, bool by_itself) {
    needs_at(HOME); needs_rows_once(letters,once,10000);
    if(by_itself) needs_tick(10000); else ui_notif_open();
    scene_take(); assert(s.view==NEEDS && needs.by_itself==by_itself);
}
// On the face, the pill as `count` says, and the pull from the top opens that row all the same.
static void once_pulls(unsigned count, const char *id, uint32_t t) {
    if(s.view!=HOME) view(HOME);
    scene_take(); assert(bell()==count && (count ? pill_says("1") : !pill_count()));
    pull(t); assert(needs_page_is(id) && !needs.by_itself);
}
static void needs_once_checks(void) {
    // Unseen, it counts on its own face; and so does a row without `once`.
    for(int once=0;once<2;once++) {
        needs_at(HOME); needs_rows_once("a",once ? "a" : "",10000); scene_take();
        assert(bell()==1 && pill_says("1"));
    }
    // Each door the person opens it by: seen at once, and the row stays.
    enum { BELL_TAP, PULL, CONTROLS, INBOX_ARROW, INBOX_SWIPE, DOORS };
    for(int door=0;door<DOORS;door++) {
        bool inbox=door>=INBOX_ARROW;
        needs_at(inbox ? INBOX : HOME);
        if(inbox) { s.offset=0; for(int i=0;i<s.notice_count;i++) s.notice[i].read_on_dial=true; }   // the news are no count
        needs_rows_once("a","a",10000); needs_tick(10000); scene_take(); assert(bell()==1);
        switch(door) {
        case BELL_TAP: tap(11000,233,420); break;
        case PULL: pull(11000); break;
        case CONTROLS: view(SETTINGS); dispatch((action_t){.kind=A_INBOX}); break;
        case INBOX_ARROW: needs_touch(11000,30,233); break;
        case INBOX_SWIPE: needs_drag(11000,180,233,290,233); break;
        }
        scene_take(); assert(needs_page_is("a") && !needs.by_itself && bell()==0 && needs.count==1);
        needs_put_aside(BY_CROSS,12000); assert(!needs_here()); once_pulls(0,"a",13000);
    }
    // Come by itself, then touched past its 0.7 s: the cross, a swipe away, the button, its text, its buttons, the glass.
    // A row without `once` counts on whatever is done to it.
    enum { CROSS, SWIPE_AWAY, BUTTON, TEXT, VOICE_PILL, CLARIFY_PILL, GLASS, TOUCHES };
    for(int once=0;once<2;once++) for(int way=0;way<TOUCHES;way++) {
        once_up("A",once ? "a" : "",true); assert(bell()==1);
        uint32_t t=10000+HT_NEEDS_DEAD_MS;
        switch(way) {
        case CROSS: needs_touch(t,233,32); assert(s.view==HOME); break;
        case SWIPE_AWAY: needs_drag(t,233,440,233,330); assert(s.view==HOME); break;
        case BUTTON: fake_ms=t; boot_tap(); assert(s.view==HOME); break;
        case TEXT: needs_touch(t,233,230); assert(desktop_opens==1); break;
        case VOICE_PILL: needs_touch(t,160,386); assert(presses==1 && press.value==HT_NEED_VOICE); break;
        case CLARIFY_PILL: needs_touch(t,300,386); assert(presses==1 && press.value==HT_NEED_CLARIFY); break;
        case GLASS: needs_touch(t,40,233); assert(needs_page_is("a")); break;
        }
        assert(bell()==(unsigned)!once && needs.count==1);
        once_pulls(!once,"a",t+5000);
    }
    // Turned to, by a swipe or an arrow.
    for(int arrow=0;arrow<2;arrow++) {
        once_up("xa","ax",false); assert(needs_page_is("x") && bell()==1);
        if(arrow) { needs_touch(11000,436,233); for(uint32_t i=1;i<9;i++) { needs_tick(11075+i*30); scene_take(); } }
        else needs_drag(11000,290,233,180,233);
        assert(needs_page_is("a") && bell()==0);
    }
    // A drag across several pages: only the one the pages settle on was turned to. Those they passed (b under the finger
    // as it let go, a jumped) were on the glass for a moment, and still count (the PM's answer d).
    once_up("xabc","xabc",false); assert(needs_page_is("x"));
    needs_drag(11000,440,233,190,233);
    assert(needs_page_is("c") && !ht_needs_counts(&needs,"c") && !ht_needs_counts(&needs,"x"));
    assert(ht_needs_counts(&needs,"a"));
    assert(ht_needs_counts(&needs,"b"));
    // A fling let go over x, the pages on their way to a, and the glass turned off before they came to rest: nobody saw a
    // at rest, so it counts once the glass is back, whatever wakes it.
    once_up("xab","xab",false); assert(needs_page_is("x"));
    needs_finger(true,290,233,11000); needs_finger(true,270,233,11030); needs_finger(true,250,233,11060);
    needs_finger(false,250,233,11090); scene_take();
    assert(needs_carousel.animating && needs_page_is("x"));
    fake_asleep=true; needs_tick(11100); needs_tick(11400);
    fake_asleep=false; for(uint32_t i=1;i<=8;i++) { needs_tick(12000+i*30); scene_take(); }
    assert(s.view==NEEDS && !needs_carousel.animating);
    assert(ht_needs_counts(&needs,"a"));
    // A touch or a press in its first 0.7 s was for what was there before: nobody saw it.
    for(int way=0;way<4;way++) {
        once_up("A","a",true); uint32_t t=10000+HT_NEEDS_DEAD_MS-1;
        if(way==0) needs_touch(t,40,233);
        else if(way==1) needs_touch(t,233,32);
        else if(way==2) needs_drag(t,233,440,233,330);
        else { fake_ms=t; boot_tap(); }
        assert(needs_page_is("a") && bell()==1);
    }
    // Off the glass with nobody's touch: an update, the computer's move, the list's giving its page to another row, and the
    // page that comes after a Clarify that reached an agent off the roster.
    for(int way=0;way<2;way++) {
        once_up("A","a",true); view(way ? HOME : OTA); needs_tick(10500);
        assert(needs_state("a")==HT_NEED_ASIDE); once_pulls(1,"a",20000);
    }
    once_up("AB","ab",true); assert(needs_page_is("a"));
    needs_rows_once("B","b",10500); assert(needs_page_is("b") && needs.by_itself);
    view(HOME); needs_tick(11000); once_pulls(1,"b",20000);
    clarify_up("zb","z"); needs_rows_once("b","b",12000); assert(needs_page_is("b") && bell()==1);
    clarify_said("z",true,NULL,12100); assert(needs_page_is("b"));
    view(HOME); needs_tick(16000); assert(bell()==1);
    // An agent's other `once` row it has not seen counts, and so does one without it.
    for(int plain=0;plain<2;plain++) {
        reset(); ht_need_t two[2]={need("0000000a","b","First?",false),need("0000000b","b","Second?",false)};
        two[0].once=true; two[1].once=!plain;
        ui_needs_replace(two,2,2); ui_notif_open(); scene_take(); assert(needs_page_is("0000000a") && bell()==1);
        needs_drag(11000,290,233,180,233); assert(needs_page_is("0000000b") && bell()==(unsigned)plain);
    }
    // Seen, it counts no more, and its agent's news counts nowhere (#4940): no pill, on its own face or another.
    static const cable_notif_t news[2]={{.agent_id="b",.name="Site",.summary="The site is up."},
        {.agent_id="d",.name="Docs",.summary="The docs are up."}};
    for(int own=0;own<2;own++) {
        needs_at(HOME); s.active=own; ui_notif_replace(news,2); needs_rows_once("b","b",10000);
        scene_take(); assert(bell()==1 && pill_says("1"));
        ui_notif_open(); scene_take(); assert(needs_page_is("b")); needs_touch(11000,233,32);
        assert(s.view==HOME && !bell() && !pill_count());
    }
    // Seen is of its id: kept by every list that has it, in whatever order. A new row counts; so does every row after a replug.
    once_up("A","a",false); view(HOME);
    needs_rows_once("cA","ac",11000); assert(bell()==1);
    needs_rows_once("Ac","a",12000); assert(bell()==1);
    needs_rows_once("A","a",13000); assert(bell()==0);
    ui_needs_forget(); needs_rows_once("a","a",14000); assert(bell()==1);
    // The pull with no row and no bell is today's: nothing.
    ui_needs_replace(NULL,0,0); scene_take(); pull(15000); assert(s.view==HOME);
    assert(!queued && !starts && !question_sends && !notice_reads_sent);
    reset();
    puts("needs: a once row counts until a person saw its page, and the pull still opens it PASS");
}
/*
 * THE WHOLE TEXTS (the long-text spec's "Which text is drawn"): the dial holds the whole text of the page's card and of
 * the next one, asked of a daemon that says needsText; a page with none yet draws its row's line, as today's dial does.
 */
// Rows of those letters, as needs_rows makes them; each row's kind is its letter in `kinds`: c a card, w a wait, q a
// pane question.
static void text_rows(const char *letters, const char *kinds, uint32_t t) {
    ht_need_t rows[HT_NEEDS_MAX];
    int n=0;
    for(;letters[n];n++) {
        rows[n]=needs_card(); snprintf(rows[n].id,sizeof rows[n].id,"%c",letters[n]);
        COPY(rows[n].agent,rows[n].id); COPY(rows[n].name,rows[n].id);
        rows[n].kind=kinds[n]=='w' ? HT_NEED_WAIT : kinds[n]=='q' ? HT_NEED_PANE : HT_NEED_CARD;
        if(rows[n].kind!=HT_NEED_CARD) rows[n].act=0;
    }
    fake_ms=t; ui_needs_replace(rows,n,n);
}
// The screen on the first of them, from the bell at 10,000 ms, on a dial whose daemon says needsText, or not.
static void texts_up(const char *letters, const char *kinds, bool says) {
    needs_at(HOME); if(says) host_features|=CABLE_FEATURE_NEEDS_TEXT;
    text_rows(letters,kinds,10000); ui_notif_open(); scene_take(); assert(s.view==NEEDS);
}
static bool text_asked_for(const char *id) {
    for(int i=0;i<text_asks && i<8;i++) if(!strcmp(text_asked[i],id)) return true;
    return false;
}
// Exactly these whole texts ("": none) were asked for since the last look.
static bool texts_asked(const char *a, const char *b) {
    bool ok=text_asks==(a[0]!=0)+(b[0]!=0) && (!a[0] || text_asked_for(a)) && (!b[0] || text_asked_for(b));
    text_asks=0;
    return ok;
}
// A card's whole text: its letter in the first line, some twenty lines in all, where its row's line has four.
static const char *whole_text(char id) {
    static char t[4][HT_NEEDS_TEXT_BYTES];
    char *w=t[id&3];
    snprintf(w,HT_NEEDS_TEXT_BYTES,"Waiting \xc2\xb7 Card %c:",id);
    while(strlen(w)<440) strcat(w," Keep it on?");
    return w;
}
static void text_lands(char id) { char k[2]={id,0}; ui_needs_text(k,whole_text(id)); }
static bool texts_free(void) { return !need_texts.slot[0].id[0] && !need_texts.slot[1].id[0]; }
// The middle page draws `text` in the window from `top` at that scroll: each line run is a line of it as it wraps.
static bool page_draws_in(int top, const char *text, int scroll) {
    static ht_lv_line_t laid[HT_NEEDS_TEXT_LINES];
    char t[HT_TEXT_BYTES];
    int n=ht_lv_lines(&ht_lv_inter_30.base,text,340,laid,HT_NEEDS_TEXT_LINES);
    if(n>HT_NEEDS_TEXT_LINES) n=HT_NEEDS_TEXT_LINES;
    scene_take(); lines_in(top,scroll,n);
    const ht_run_t *run=page_lines();
    for(int k=top==94 ? 0 : 1,i=scroll/43;k<7 && i<n && top+i*43-scroll<352;k++,i++) {
        inbox_copy(t,sizeof t,text,&laid[i]);
        if(strcmp(run[k].text,t)) return false;
    }
    return true;
}
static bool page_draws(const char *text, int scroll) { return page_draws_in(94,text,scroll); }
static void needs_text_checks(void) {
    const ht_run_t *last=NULL;
    static ht_lv_line_t laid[HT_NEEDS_TEXT_LINES];
    // Asked of a daemon that says needsText: the page's card and the next, each by its id, which the worker sends.
    texts_up("abc","ccc",true); assert(texts_asked("a","b"));
    needs_work(text_ask); assert(text_sends==1 && !strcmp(text_sent,"b"));
    // Only a card's, not a wait's or a pane question's, and none past the last row.
    texts_up("ab","cw",true); assert(texts_asked("a",""));
    texts_up("ab","qc",true); assert(texts_asked("b",""));
    texts_up("a","c",true); assert(texts_asked("a",""));
    // A daemon that does not say it (#4710's) is asked nothing: the page draws the line.
    texts_up("abc","ccc",false); assert(texts_asked("","") && texts_free() && page_draws(needs.row[0].text,0));

    // The line until the whole text lands. It is laid out as it lands, before any frame, and the page is drawn again with
    // it: past six lines, with the bottom fade. Under N2's line it starts a line lower.
    texts_up("abc","ccc",true); assert(texts_asked("a","b") && page_draws(needs.row[0].text,0) && body_lines(&last)==4);
    int n=ht_lv_lines(&ht_lv_inter_30.base,whole_text('a'),340,laid,HT_NEEDS_TEXT_LINES);
    unsigned drawn=changes; text_lands('a');
    const ht_need_text_t *w=ht_need_texts_of(&need_texts,"a");
    assert(changes!=drawn && w && w->lines==n && n>6 && !memcmp(w->line,laid,(size_t)n*sizeof *laid));
    assert(page_draws(whole_text('a'),0) && fades()==1 && texts_asked("",""));
    COPY(needs.line_id,"a"); COPY(needs.line,"Not sent. Try again."); assert(page_draws_in(137,whole_text('a'),0));
    needs.line_id[0]=0;
    // The next page's lands too: turned to, it is drawn at once, and only the text after it is asked for.
    text_lands('b'); assert(texts_asked("",""));
    needs_drag(10100,290,233,180,233); assert(needs_page_is("b") && texts_asked("c","") && page_draws(whole_text('b'),0));
    // A swipe back: the page before holds no text by now, so it draws its line until its answer lands.
    needs_drag(10600,180,233,290,233); assert(needs_page_is("a") && texts_asked("a","") && page_draws(needs.row[0].text,0));
    assert(!ht_need_texts_of(&need_texts,"c"));
    text_lands('a'); assert(page_draws(whole_text('a'),0));
    // An answer no slot waits for is dropped, and draws nothing.
    drawn=changes; text_lands('c');
    assert(changes==drawn && !ht_need_texts_of(&need_texts,"c") && page_draws(whole_text('a'),0) && texts_asked("",""));
    // A text that lands on a scrolled page keeps its scroll.
    texts_up("ab","cc",true); assert(texts_asked("a","b"));
    needs.row[0].scroll=100; text_lands('a'); assert(needs.row[0].scroll==100 && page_draws(whole_text('a'),100));
    // A text that needs more than 48 lines draws 48: at its end the 48th is the last.
    char tall[HT_NEEDS_TEXT_BYTES]="";
    while(strlen(tall)+9<sizeof tall-4) strcat(tall,tall[0] ? " WWWWWWWW" : "WWWWWWWW");
    assert(ht_measure(&ht_lv_inter_30.base,"WWWWWWWW")<=340 && ht_measure(&ht_lv_inter_30.base,"WWWWWWWW WWWWWWWW")>340);
    assert(ht_lv_lines(&ht_lv_inter_30.base,tall,340,laid,HT_NEEDS_TEXT_LINES)>48);
    texts_up("ab","cc",true); assert(texts_asked("a","b")); ui_needs_text("a",tall);
    w=ht_need_texts_of(&need_texts,"a"); assert(w && w->lines==48);
    needs.row[0].scroll=(uint16_t)ht_needs_scroll_end(48); assert(page_draws(tall,ht_needs_scroll_end(48)));

    // One ask in flight an id, once more after 1 s, then none until the next page change, frame or replug. The dial
    // wakes for that retry, and not for one past it.
    texts_up("abc","ccc",true); assert(texts_asked("a","b"));
    fake_ms=10400; assert(habitat_next_wake_ms()==600);
    text_rows("abc","ccc",10500); needs_tick(10999); assert(texts_asked("",""));
    needs_tick(11000); assert(texts_asked("a","b"));
    fake_ms=11400; assert(habitat_next_wake_ms()==1000);
    needs_tick(12000); needs_tick(20000); assert(texts_asked("",""));
    text_rows("abc","ccc",20000); assert(texts_asked("a","b"));
    needs_tick(21000); assert(texts_asked("a","b")); needs_tick(25000); assert(texts_asked("",""));
    needs_drag(30000,290,233,180,233); assert(needs_page_is("b") && texts_asked("b","c"));
    ui_needs_forget(); needs_tick(32000); assert(texts_asked("","") && texts_free());
    text_rows("abc","ccc",33000); assert(texts_asked("",""));
    ui_notif_open(); assert(texts_asked("a","b"));
    // An ask the queue has no room for waits for its retry, with no message over the page.
    for(int room=0;room<2;room++) {
        needs_at(HOME); host_features|=CABLE_FEATURE_NEEDS_TEXT; text_rows("ab","cc",10000);
        if(room) slots=1; else congestion=true;
        ui_notif_open(); scene_take(); assert(s.view==NEEDS && !refused && texts_asked("",""));
        congestion=false; slots=8; needs_tick(11000); assert(texts_asked("a","b"));
        needs_tick(13000); assert(texts_asked("",""));
    }
    // An answer asks once more for a text still missing whose last ask is 1 s old: the cable answers again.
    texts_up("ab","cc",true); assert(texts_asked("a","b")); needs_tick(11000); assert(texts_asked("a","b"));
    fake_ms=12500; text_lands('a'); assert(texts_asked("b",""));
    needs_tick(13500); assert(texts_asked("b","")); needs_tick(16000); assert(texts_asked("",""));
    // A replug in the middle of a retry, on the page or under a message over it, or a welcome without needsText, leaves
    // no ask and no slot.
    for(int over=0;over<2;over++) {
        texts_up("ab","cc",true); assert(texts_asked("a","b"));
        if(over) needs_over(TOAST);
        fake_ms=10500; ui_needs_forget(); needs_tick(11000); needs_tick(12000); assert(texts_asked("","") && texts_free());
    }
    // The page is drawn again with its line.
    texts_up("ab","cc",true); assert(texts_asked("a","b")); text_lands('a');
    needs_tick(10900); drawn=changes; needs_tick(10950); assert(changes==drawn);   // nothing else draws it
    host_features&=~(uint32_t)CABLE_FEATURE_NEEDS_TEXT; needs_tick(11000); assert(changes!=drawn);
    assert(texts_asked("","") && texts_free() && page_draws(needs.row[0].text,0));
    text_rows("ab","cc",12000); needs_tick(13000); assert(texts_asked("","") && texts_free());

    // The page's own Reply recording, its draft and a message over it keep both texts, through a frame too; an answer
    // then draws nothing. Back on the page, the whole text is drawn with no new ask (Q3).
    for(int what=0;what<OVERS;what++) {
        texts_up("ab","cc",true); assert(texts_asked("a","b")); text_lands('a'); text_lands('b');
        fake_ms=11000; needs_over(what);
        text_rows("ab","cc",12000);
        for(uint32_t t=12500;t<=17000;t+=500) needs_tick(t);
        assert(s.view==MESSAGE && ht_need_texts_of(&need_texts,"a") && ht_need_texts_of(&need_texts,"b"));
        drawn=changes; text_lands('b'); assert(changes==drawn);
        needs_over_ends(BY_TAP,18000);
        assert(needs_page_is("a") && page_draws(whole_text('a'),0) && texts_asked("",""));
    }
    // A Clarify that reached an agent off the roster turns the page to the next by itself: its text is kept, and the one
    // after it asked for.
    needs_at(SETTINGS); host_features|=CABLE_FEATURE_NEEDS_TEXT; text_rows("xbc","ccc",10000); ui_notif_open();
    assert(texts_asked("x","b")); text_lands('x'); text_lands('b'); scene_take();
    needs_speaks=true; s.active=1; needs_touch(11000,300,386); needs_work(last_queued); assert(clarifying("x"));
    clarify_said("x",true,NULL,12000);
    assert(needs_page_is("b") && texts_asked("c",""));
    assert(ht_need_texts_of(&need_texts,"b") && !ht_need_texts_of(&need_texts,"x"));
    // One on the roster goes to its face: both are freed.
    texts_up("ab","cc",true); assert(texts_asked("a","b")); text_lands('a'); text_lands('b'); scene_take();
    needs_speaks=true; s.active=1; needs_touch(11000,300,386); needs_work(last_queued); clarify_said("a",true,NULL,12000);
    assert(faced(0)); needs_tick(12100); assert(texts_free() && texts_asked("",""));
    // The cross, the swipe up from the bottom edge or the button frees both, and an answer after that is dropped. The
    // screen opened again asks again, and draws the line until the answers land (Q3).
    for(int how=0;how<WAYS_ASIDE;how++) {
        texts_up("ab","cc",true); assert(texts_asked("a","b")); text_lands('a'); text_lands('b');
        needs_put_aside(how,11000); assert(!needs_here() && texts_free() && texts_asked("",""));
        text_lands('a'); assert(texts_free());
        ui_notif_open(); assert(needs_page_is("a") && texts_asked("a","b") && page_draws(needs.row[0].text,0));
    }
    reset();
    puts("needs: the whole texts of the page and the next, asked, retried once, drawn, kept under the page's own screens PASS");
}
/*
 * THE SCROLL (the long-text spec's "Scrolling"): a vertical drag that begins on the text's target moves the page's text
 * 1:1 with the finger from where the contact began, held to the window it is drawn in. The scroll is its row's, by id.
 */
// The screen on card a of "abc" from the bell, with a's and b's whole texts landed. Returns a's lines; `end` its furthest
// scroll in the six-line window.
static int scroll_up(int *end) {
    static ht_lv_line_t laid[HT_NEEDS_TEXT_LINES];
    texts_up("abc","ccc",true); text_lands('a'); text_lands('b'); scene_take();
    int n=ht_lv_lines(&ht_lv_inter_30.base,whole_text('a'),340,laid,HT_NEEDS_TEXT_LINES);
    *end=ht_needs_scroll_end(n);
    assert(n==19 && *end==19*43-258);
    return n;
}
// A vertical drag: down at (x, y0), through the middle to y1, and let go there.
static void scroll_drag(uint32_t t, int x, int y0, int y1) {
    needs_finger(true,x,y0,t); needs_finger(true,x,(y0+y1)/2,t+30); needs_finger(true,x,y1,t+60);
    needs_finger(false,x,y1,t+90); scene_take();
}
static int scrolled(const char *id) {
    for(int i=0;i<needs.count;i++) if(!strcmp(needs.row[i].id,id)) return needs.row[i].scroll;
    return -1;
}
// The pages come to rest.
static void scroll_settle(uint32_t t) { for(uint32_t i=1;i<=8;i++) { needs_tick(t+i*30); scene_take(); } }
static void needs_scroll_checks(void) {
    int end;
    // 1:1 from where the contact began: nothing within 12 px, then the whole travel at once; held at both ends. A scroll
    // opens nothing.
    scroll_up(&end);
    needs_finger(true,233,300,11000); needs_finger(true,233,292,11010); assert(scrolled("a")==0);
    needs_finger(true,233,280,11020); assert(scrolled("a")==20);
    needs_finger(true,233,200,11040); assert(scrolled("a")==100 && page_draws(whole_text('a'),100) && fades()==2);
    needs_finger(true,233,230,11050); assert(scrolled("a")==70);
    needs_finger(false,233,230,11060); scene_take(); assert(scrolled("a")==70 && needs_page_is("a"));
    scroll_drag(11200,233,340,0); assert(scrolled("a")==410);
    scroll_drag(11400,233,340,0); assert(scrolled("a")==end && page_draws(whole_text('a'),end) && fades()==1);
    scroll_drag(11600,233,100,460); assert(scrolled("a")==end-360);
    scroll_drag(11800,233,100,460); assert(scrolled("a")==0 && page_draws(whole_text('a'),0) && fades()==1);
    assert(needs_page_is("a") && !desktop_opens && !presses && !starts);
    // The reversed setting turns it round.
    scroll_up(&end); scroll_reversed=true;
    scroll_drag(11000,233,200,300); assert(scrolled("a")==100);
    scroll_drag(11200,233,300,200); assert(scrolled("a")==0);
    scroll_reversed=false;
    // A text that fits does not move: the line, before the whole text lands.
    texts_up("abc","ccc",true); scroll_drag(11000,233,300,100);
    assert(scrolled("a")==0 && page_draws(needs.row[0].text,0) && !desktop_opens);
    // A horizontal drag turns the page; the scrolled page slides at its own scroll; at rest the page left is back at 0.
    static ht_lv_line_t laid[HT_NEEDS_TEXT_LINES];
    char first[HT_TEXT_BYTES];
    ht_lv_lines(&ht_lv_inter_30.base,whole_text('a'),340,laid,HT_NEEDS_TEXT_LINES);
    inbox_copy(first,sizeof first,whole_text('a'),&laid[0]);
    scroll_up(&end); scroll_drag(11000,233,300,270); assert(scrolled("a")==30);
    needs_finger(true,290,233,11200); needs_finger(true,250,233,11230); scene_take();
    // Its lines at its own scroll, slid off the middle: the first one cut where it leaves the glass.
    const ht_run_t *r=page_lines();
    assert(needs_carousel.position>0 && r->x+r->w/2<233-10 && strstr(first,r->text) && scrolled("a")==30);
    for(int k=0;k<7;k++) assert(r[k].y==css_line(&ht_lv_inter_30.base,30,94+k*43-30,43));
    needs_finger(true,180,233,11260); needs_finger(false,180,233,11290); scene_take(); scroll_settle(11290);
    assert(needs_page_is("b") && scrolled("a")==0 && page_draws(whole_text('b'),0));
    // The glass dark before they come to rest, turned past the middle: they stop on the page they are at, and the page left
    // is back at 0 all the same.
    scroll_up(&end); scroll_drag(11000,233,300,270); assert(scrolled("a")==30);
    needs_finger(true,290,233,11200); needs_finger(true,250,233,11230); needs_finger(true,180,233,11260);
    needs_finger(false,180,233,11290); scene_take();
    assert(needs_carousel.animating && needs_page_is("b") && scrolled("a")==30);
    fake_asleep=true; needs_tick(11300); assert(!needs_carousel.animating);
    fake_asleep=false; scroll_settle(12000);
    assert(needs_page_is("b") && scrolled("a")==0 && page_draws(whole_text('b'),0));
    // A touch on the page they slide to, before they come to rest: where they rest is that contact's, and the page left
    // is back at 0 all the same.
    scroll_up(&end); scroll_drag(11000,233,300,270); assert(scrolled("a")==30);
    needs_finger(true,290,233,11200); needs_finger(true,250,233,11230); needs_finger(true,180,233,11260);
    needs_finger(false,180,233,11290); scene_take(); assert(needs_carousel.animating && needs_page_is("b"));
    needs_finger(true,233,233,11300); needs_finger(false,233,233,11330); scene_take(); scroll_settle(11330);
    assert(s.view==NEEDS && needs_page_is("b") && !needs_carousel.animating);
    assert(scrolled("a")==0);
    // A drag that goes and comes back keeps the place: up and down again, or sideways and back.
    scroll_up(&end); scroll_drag(11000,233,300,200); assert(scrolled("a")==100);
    needs_finger(true,233,300,11200); needs_finger(true,233,200,11230); assert(scrolled("a")==200);
    needs_finger(true,233,300,11260); needs_finger(false,233,300,11290); scene_take(); scroll_settle(11290);
    assert(scrolled("a")==100 && needs_page_is("a") && !desktop_opens);
    needs_finger(true,233,233,11600); needs_finger(true,150,233,11630); needs_finger(true,233,233,11660);
    needs_finger(false,233,233,11690); scene_take(); scroll_settle(11690);
    assert(scrolled("a")==100 && needs_page_is("a") && page_draws(whole_text('a'),100) && !desktop_opens);
    // A tap on the scrolled text still opens the app.
    needs_touch(12000,233,233); assert(desktop_opens==1 && !strcmp(opened_agent,"a"));
    // A drag that begins on a pill, on the cross (down, into the text) or on an arrow's strip scrolls nothing and does
    // what it does today; the one up from the bottom edge sets the page aside.
    for(int spot=0;spot<4;spot++) {
        static const int at[4][3]={{160,386,286},{233,32,132},{436,233,133},{233,440,340}};
        scroll_up(&end); scroll_drag(11000,233,300,200); assert(scrolled("a")==100);
        scroll_drag(11200,at[spot][0],at[spot][1],at[spot][2]); scroll_settle(11290);
        assert(!presses && !desktop_opens && (s.view==NEEDS)==(spot<3) && scrolled("a")==(spot<3 ? 100 : 0));   // Q4
        if(spot<3) assert(needs_page_is("a") && page_draws(whole_text('a'),100));
    }
    // A scroll is a touch on the page: it marks it seen (C7). One in the first 0.7 s of a page that came by itself scrolls
    // nothing (P2).
    for(int late=0;late<2;late++) {
        needs_at(HOME); host_features|=CABLE_FEATURE_NEEDS_TEXT; needs_rows_once("A","a",10000); needs_tick(10000);
        text_lands('a'); scene_take(); assert(needs_page_is("a") && needs.by_itself && bell()==1);
        scroll_drag(10000+HT_NEEDS_DEAD_MS-1+(uint32_t)late,233,300,200);
        assert(scrolled("a")==(late ? 100 : 0) && bell()==(unsigned)!late && needs_page_is("a") && !desktop_opens);
    }
    // A frame that moves the row mid-drag: the drag goes on with its row, by its id. One that removes it scrolls no other.
    scroll_up(&end); needs_finger(true,233,300,11000); needs_finger(true,233,200,11030); assert(scrolled("a")==100);
    text_rows("dabc","cccc",11040); assert(needs_page_is("a") && needs.index==1);
    needs_finger(true,233,150,11060); assert(scrolled("a")==150 && scrolled("d")==0);
    needs_finger(false,233,150,11090); scene_take(); scroll_settle(11090);
    assert(needs_page_is("a") && scrolled("a")==150 && scrolled("d")==0 && page_draws(whole_text('a'),150));
    scroll_up(&end); needs_finger(true,233,300,11000); needs_finger(true,233,200,11030); assert(scrolled("a")==100);
    needs_rows("BC",11040); assert(needs_page_is("b") && ht_need_texts_of(&need_texts,"b"));   // b may take its place
    needs_finger(true,233,100,11060); needs_finger(false,233,100,11090); scene_take(); scroll_settle(11090);
    assert(needs_page_is("b") && scrolled("b")==0 && scrolled("c")==0 && !desktop_opens);
    // The whole text landing mid-drag: the drag goes on from where it began, to the new end.
    texts_up("ab","cc",true); needs_finger(true,233,300,11000); needs_finger(true,233,200,11030); assert(scrolled("a")==0);
    text_lands('a'); needs_finger(true,233,190,11060); assert(scrolled("a")==110);
    needs_finger(true,233,-600,11090); assert(scrolled("a")==end);
    needs_finger(false,233,-600,11120); assert(page_draws(whole_text('a'),end));
    // While N2's line shows, the window is five lines from 137: its furthest scroll is a line further. A drag that begins
    // on the line scrolls too, the text's target being y 94..352. Once the line goes, the window is back at 94, and the
    // text drawn at that window's end; the next drag goes on from there.
    scroll_up(&end); COPY(needs.line_id,"a"); COPY(needs.line,"Not sent. Try again."); scene_take();
    scroll_drag(11000,233,110,10); assert(scrolled("a")==100 && page_draws_in(137,whole_text('a'),100));
    scroll_drag(11200,233,340,-400); assert(scrolled("a")==end+43 && page_draws_in(137,whole_text('a'),end+43));
    assert(fades()==1);
    needs.line_id[0]=0; assert(page_draws(whole_text('a'),end));
    scroll_drag(11400,233,200,300); assert(scrolled("a")==end-100);
    // A scrolled page closed with the cross, the swipe up from the bottom edge or the button opens again at 0 (Q4).
    for(int how=0;how<WAYS_ASIDE;how++) {
        scroll_up(&end); scroll_drag(11000,233,300,200); assert(scrolled("a")==100);
        needs_put_aside(how,11500); assert(!needs_here());
        ui_notif_open(); scene_take(); assert(needs_page_is("a") && scrolled("a")==0);
    }
    // Back from its own Reply recording, or from a message over it, a scrolled page keeps its place (Q4).
    for(int what=0;what<OVERS;what++) {
        scroll_up(&end); scroll_drag(11000,233,300,200); assert(scrolled("a")==100);
        fake_ms=11500; needs_over(what); text_rows("abc","ccc",12000);
        needs_over_ends(BY_TAP,13000);
        assert(needs_page_is("a") && scrolled("a")==100 && page_draws(whole_text('a'),100));
    }
    // A Clarify that reached goes to its agent's face, and the row stays: the bell opens it again at 0, as the screen does
    // after any close.
    scroll_up(&end); scroll_drag(11000,233,300,200); assert(scrolled("a")==100);
    needs_speaks=true; s.active=1; needs_touch(11500,300,386); needs_work(last_queued); assert(clarifying("a"));
    clarify_said("a",true,NULL,12000); assert(faced(0));
    ui_notif_open(); scene_take(); assert(s.view==NEEDS && scrolled("a")==0 && scrolled("b")==0);
    reset();
    puts("needs: a vertical drag on the text scrolls it, by its row, held to its window PASS");
}
// THE UPDATE'S PAGES (devices/harness-device/mockup/ota, Diego 2026-12-03: the bar in the middle, green). Each says the
// mockup's words and nothing else; nothing on them takes a touch.
static const ht_run_t *ota_run(const char *text) {
    for (int i = 0; i < scene.count; i++) if (!strcmp(scene.runs[i].text, text)) return &scene.runs[i];
    return NULL;
}
static bool ota_says(const char *const *words, int n) {
    int drawn = 0;
    for (int i = 0; i < scene.count; i++) drawn += scene.runs[i].text[0] != 0;
    for (int k = 0; k < n; k++) if (!ota_run(words[k])) return false;
    return drawn == n;
}
// The bar's green: its width, 0 for none, and its x.
static int ota_green(int *x) {
    for (int i = 0; i < scene.count; i++)
        if (scene.runs[i].box.h == 18 && scene.runs[i].box.fill == color(HT_THEME_VOICE)) { *x = scene.runs[i].x; return scene.runs[i].w; }
    return 0;
}
static void ota_checks(const char *dir) {
    // Getting ready: up before the erase, with no percent yet; a short green piece runs along the bar, ten times a second
    // while the glass is on. A slice before any page draws nothing.
    reset(); fake_ms=5000; ui_ota_boot_pct(3); assert(s.view==HOME);
    ui_ota_boot_show("0.1.9"); assert(s.view==OTA); scene_take(); portrait(dir,"ota-ready");
    static const char *const ready[]={"Updating","0.1.8","\xe2\x86\x92","0.1.9","Getting ready\xe2\x80\xa6","Keep the cable connected"};
    assert(ota_says(ready,6) && !s.hit_count && ota_run("\xe2\x86\x92")->font==&ht_right_24 && ota_run("Updating")->fg==FG);
    int x, w=ota_green(&x); assert(w==60 && x>=83 && x+w<=383);
    assert(habitat_next_wake_ms()<=100);
    fake_asleep=true; assert(habitat_next_wake_ms()>100); fake_asleep=false;
    // Only when its next frame is due: a change wakes the render task again at once, so one at every tick never rests.
    needs_tick(5000); unsigned before=changes; needs_tick(5050); needs_tick(5099); assert(changes==before);
    needs_tick(5100); assert(changes>before);
    int moved; scene_take(); assert(ota_green(&moved)==60 && moved!=x);
    // Writing: the percent, and the bar filled from the left by it. Every slice reports; the same percent draws nothing.
    before=changes; ui_ota_boot_pct(48); assert(changes>before); scene_take(); portrait(dir,"ota-writing");
    static const char *const writing[]={"Updating","0.1.8","\xe2\x86\x92","0.1.9","48%","Keep the cable connected"};
    assert(ota_says(writing,6) && ota_green(&x)==144 && x==83);
    assert(habitat_next_wake_ms()>100);
    before=changes; ui_ota_boot_pct(48); assert(changes==before);
    ui_ota_boot_pct(1); scene_take(); assert(ota_green(&x)==18);
    ui_ota_boot_pct(0); scene_take(); assert(!ota_green(&x) && ota_run("0%"));
    ui_ota_boot_pct(48); scene_take();
    // No touch acts on it: a tap, a swipe either way, a pull up from the bottom, a hold; nor the button.
    tap(6000,233,233);
    habitat_touch(true,100,233,7000); habitat_touch(true,300,233,7100); habitat_touch(false,320,233,7200);
    habitat_touch(true,360,233,8000); habitat_touch(true,150,233,8100); habitat_touch(false,120,233,8200);
    habitat_touch(true,233,430,9000); habitat_touch(true,233,300,9100); habitat_touch(false,233,250,9200);
    habitat_touch(true,233,233,10000); needs_tick(11000); habitat_touch(false,233,233,11000);
    boot_tap();
    assert(s.view==OTA && !queued && !starts && !switches && !boops && !down_reports);
    // Restarting: written and checked, the bar full.
    ui_show_ota_restarting(); scene_take(); portrait(dir,"ota-restarting");
    static const char *const restarting[]={"Restarting\xe2\x80\xa6","Installed 0.1.9"};
    assert(ota_says(restarting,2) && ota_green(&x)==300 && x==83);
    tap(12000,233,233); boot_tap(); assert(s.view==OTA && !queued && !starts);
    // Stopped: it says so, and goes home by itself 4 s later.
    reset(); fake_ms=10000; ui_ota_boot_show("0.1.9"); ui_ota_boot_pct(30); ui_ota_stopped(); scene_take(); portrait(dir,"ota-stopped");
    static const char *const stopped[]={"Update stopped","Nothing changed.","It tries again next time."};
    assert(ota_says(stopped,3) && ota_run("Update stopped")->fg==ERROR && ota_run("Nothing changed.")->fg==FG && !ota_green(&x));
    tap(10500,233,233); assert(s.view==OTA && !starts);
    fake_ms=13500; assert(habitat_next_wake_ms()<=500);
    needs_tick(13999); assert(s.view==OTA); needs_tick(14000); assert(s.view==HOME);
    // Updated: the boot that confirmed it says so over the home face once that shows, for 3 s.
    reset(); s.loading=true; fake_ms=20000; ui_ota_updated("0.1.9"); scene_take(); assert(!drawn_anywhere("Updated"));
    fake_ms=21000; ui_land_after_reload(); scene_take(); portrait(dir,"ota-updated");
    assert(ota_run("Updated to 0.1.9") && ota_run("\xe2\x9c\x93")->fg==color(HT_THEME_VOICE));
    fake_ms=23500; assert(habitat_next_wake_ms()<=500);
    needs_tick(23999); scene_take(); assert(ota_run("Updated to 0.1.9"));
    needs_tick(24000); scene_take(); assert(!drawn_anywhere("Updated"));
    // A tap closes it sooner and does nothing else; the next one talks.
    reset(); fake_ms=30000; ui_ota_updated("0.1.9"); scene_take(); assert(ota_run("Updated to 0.1.9"));
    tap(30500,233,220); assert(!drawn_anywhere("Updated") && !starts && !queued && !boops && s.view==HOME);
    tap(31500,233,220); assert(starts==1);
    // An agent's face is the same face: the note shows there too, and a tap there only closes it.
    reset(); fake_ms=40000; ui_ota_updated("0.1.9"); view(AGENT); scene_take(); assert(ota_run("Updated to 0.1.9"));
    tap(40500,233,220); assert(!drawn_anywhere("Updated") && !starts && !queued && !boops && s.view==AGENT);
    reset();
    puts("ota: getting ready, writing, restarting, stopped and updated say the mockup's words; no touch acts on them PASS");
}
/*
 * THE PULSE WINDOW (#4940; PM, 2026-12-09): the ring pulses through 30 s of time it can be seen (the awake home face, a
 * finger on it included) from a row whose id the dial has not seen, a step each 350 ms, then stays solid. Asleep, quiet
 * or off the face it drains nothing and wakes nothing; opening the Needs you screen ends the window.
 */
enum { PULSE_R = 1001 };   // the face clock (ms() | 1) at fake_ms 1000
// The one ring at the glass edge: its colour.
static uint16_t ring_colour(void) {
    int rings; const ht_run_t *ring = ring_run(&rings);
    assert(rings == 1); return ring->ring.colour;
}
// What habitat_next_wake_ms asks for the deadlines, the character's own motion set aside: 1000 is none.
static uint32_t deadline_wake(void) {
    uint32_t motion = character.motion.next_ms; character.motion.next_ms = 0;
    uint32_t delay = habitat_next_wake_ms(); character.motion.next_ms = motion;
    return delay;
}
// Solid: full orange, no time left and no redraw of its own (the face's pet keeps no time either).
static void ring_solid(void) {
    assert(ring_colour() == ht_rgb(HT_NEEDS_ORANGE) && !s.needs_pulse.left && !s.pet_next_ms && deadline_wake() == 1000);
}
// Rows of those letters for agents off the roster, `total` in all (the rest past the 8 sent), at t; a capital may take
// the screen, as needs_rows' do.
static void glow_rows(const char *letters, int total, uint32_t t) {
    ht_need_t rows[HT_NEEDS_MAX] = {0}; int n = 0;
    for (; letters[n]; n++) {
        char id[2] = {(char)(letters[n] | 0x20), 0};
        rows[n] = need(id, "off-roster", "Which one?", false); rows[n].take = letters[n] < 'a';
    }
    fake_ms = t; ui_needs_replace(rows, n, total > n ? total : n);
}
// A window's first seen frame was drawn at `at`: a step at each 350 ms deadline and none sooner, the last 250 ms after
// the step at 29,750 ms, then solid.
static void pulse_runs(uint32_t at) {
    assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS && ring_colour() == ht_needs_ring_colour(0));
    for (int k = 1; k <= 86; k++) {
        uint32_t due = at + (k < 86 ? 350u * (uint32_t)k : 30000u);
        assert(s.pet_next_ms == due && deadline_wake() == due - fake_ms);
        needs_tick(due - 1); assert(s.pet_next_ms == due);
        needs_tick(due); assert(!s.pet_next_ms);   // surface_tick asked the redraw
        scene_take(); assert(ring_colour() == ht_needs_ring_colour(k < 86 ? (uint8_t)(k & 3) : 0));
    }
    ring_solid();
}
static void pulse_checks(void) {
    // 30 seen seconds at 350 ms steps, then solid for good.
    reset(); fake_ms = 1000; scene_take(); assert(!s.pet_next_ms);   // the face's pet keeps no time of its own
    glow_rows("a", 0, 1000); assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS);
    scene_take(); pulse_runs(PULSE_R);
    fake_ms = PULSE_R + 600000; scene_take(); ring_solid();
    // A row that came while the ring could not be seen: asleep, quiet, under Controls. Drawn there it stands still and
    // wakes nothing; its full window starts at the first frame that can be seen, and the wake redraws the face for it.
    for (int unseen = 0; unseen < 3; unseen++) {
        reset();
        if (unseen == 0) fake_asleep = true;
        else if (unseen == 1) s.quiet = true;
        else view(SETTINGS);
        glow_rows("a", 0, 1000);
        for (uint32_t t = 1000; t <= 20000; t += 19000) {
            fake_ms = t; scene_take();
            int rings; const ht_run_t *ring = ring_run(&rings);
            assert(unseen == 2 ? !rings : rings == 1 && ring->ring.colour == ht_rgb(HT_NEEDS_ORANGE));
            assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS && !s.pet_next_ms && deadline_wake() == 1000);
        }
        fake_ms = 40000;
        if (unseen == 0) { fake_asleep = false; unsigned asked = changes; power(true); assert(changes > asked); }
        else if (unseen == 1) s.quiet = false;
        else view(HOME);
        scene_take(); pulse_runs(40001);
        if (unseen == 0) {   // with no time left a wake redraws nothing for the ring
            fake_asleep = true; power(false); fake_asleep = false;
            unsigned asked = changes; power(true); assert(changes == asked);
        }
    }
    // An interrupted window goes on with what it had left: the glass off and on, Controls, the panes, the face's own
    // frames that show no face (the dial loading, a tab dragged in).
    for (int away = 0; away < 5; away++) {
        reset(); glow_rows("a", 0, 1000); scene_take();
        for (uint32_t t = PULSE_R + 350; t <= PULSE_R + 9800; t += 350) { needs_tick(t); scene_take(); }
        assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS - 9800);
        if (away == 0) { fake_asleep = true; power(false); }
        else {
            if (away == 1) view(SETTINGS);
            else if (away == 2) dispatch((action_t){.kind = A_AGENTS});
            else if (away == 3) s.loading = true;
            else workspace.touching = workspace.moved = true;
            fake_ms = PULSE_R + 9900; scene_take();
        }
        fake_ms = PULSE_R + 70000;
        if (away == 0) { fake_asleep = false; power(true); }
        else if (away < 3) view(HOME);
        else s.loading = workspace.touching = workspace.moved = false;
        scene_take();   // 28 steps seen: step 0 again
        assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS - 9800 && ring_colour() == ht_needs_ring_colour(0));
        assert(s.pet_next_ms == PULSE_R + 70350);
    }
    // A finger on the face: its time counts, and the ring waits for the lift to redraw.
    reset(); glow_rows("a", 0, 1000); scene_take(); needs_tick(PULSE_R + 350); scene_take();
    uint32_t held = s.needs_pulse.left;
    s.touch_down = true;
    needs_tick(PULSE_R + 700); assert(s.pet_next_ms == PULSE_R + 700 && deadline_wake() == 1000);
    s.touch_down = false; fake_ms = PULSE_R + 2350; scene_take();
    assert(s.needs_pulse.left == held - 2000 && ring_colour() == ht_needs_ring_colour(2));   // seen 2350: step 6
    // A pet that keeps time of its own shares the face's one deadline with the ring: the earlier of the two. Its own
    // comes from the same face drawn at the same clocks with no row.
    uint32_t own[2] = {0, 0};
    for (int rows = 0; rows < 2; rows++) {
        reset(); strcpy(s.agents[0].engine, "claude");
        if (rows) glow_rows("a", 0, 660);
        fake_ms = 660; scene_take();   // the window's first frame: the ring's step is 350 ms off, the pet's frame sooner
        if (rows) assert(s.pet_next_ms == own[0]); else own[0] = s.pet_next_ms;
        fake_ms = 1000; scene_take();   // seen 340: the ring's step is 10 ms off, sooner than the pet's frame
        if (rows) assert(s.pet_next_ms == 1011); else own[1] = s.pet_next_ms;
    }
    assert(own[0] && (int32_t)(own[0] - 1011) < 0 && (int32_t)(own[1] - 1011) > 0);
    // A new id starts the window again, and so does a swap that keeps the count.
    reset(); glow_rows("a", 0, 1000); scene_take(); fake_ms = 31000; scene_take(); ring_solid();
    glow_rows("ab", 0, 50000); assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS);
    scene_take(); pulse_runs(50001);
    glow_rows("ac", 0, 90000); assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS);
    scene_take(); fake_ms = 120000; scene_take(); ring_solid();
    // A known id or a fall does not: inside the window the same time and the same next step, after it solid.
    reset(); glow_rows("abc", 0, 1000); scene_take(); needs_tick(PULSE_R + 350); scene_take();
    glow_rows("ab", 0, PULSE_R + 400);
    assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS - 350 && s.pet_next_ms == PULSE_R + 700);
    scene_take(); assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS - 400 && s.pet_next_ms == PULSE_R + 700);
    glow_rows("abc", 0, PULSE_R + 500); assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS - 400);   // c came back
    fake_ms = PULSE_R + 40000; scene_take(); ring_solid();
    glow_rows("ab", 0, PULSE_R + 41000); scene_take(); ring_solid();
    glow_rows("abc", 0, PULSE_R + 42000); scene_take(); ring_solid();
    // Past the 8 sent: one more there is new; a row that moves into the 8 from there, as one is answered, is not.
    reset(); glow_rows("abcdefgh", 8, 1000); scene_take(); fake_ms = 31000; scene_take(); ring_solid();
    glow_rows("abcdefgh", 9, 32000); assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS);
    scene_take(); fake_ms = 63000; scene_take(); ring_solid();
    glow_rows("bcdefghi", 8, 64000); scene_take(); ring_solid();
    // No ring at 0, the cable gone or no row; the row it knew comes back solid, a new one pulses.
    for (int gone = 0; gone < 2; gone++) {
        reset(); glow_rows("a", 0, 1000); scene_take();
        if (gone) ui_needs_forget(); else glow_rows("", 0, 1100);
        assert(!s.needs_pulse.left);
        fake_ms = 1200; scene_take();
        int rings; ring_run(&rings); assert(!rings && !s.pet_next_ms && deadline_wake() == 1000);
        glow_rows("a", 0, 1300); scene_take(); ring_solid();
        glow_rows("ab", 0, 1400); assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS);
    }
    // A `once` row's page seen (C7) takes the count to 0 under the screen: the face it goes back to has no ring and no
    // window, though a row that came meanwhile had started one.
    once_up("a", "a", false); assert(!bell() && !s.needs_pulse.left);
    needs_rows_once("ab", "ab", 10500); assert(bell() == 1 && s.needs_pulse.left == HT_NEEDS_PULSE_MS);
    needs_drag(11000, 290, 233, 180, 233); assert(needs_page_is("b") && !bell());
    needs_back(); fake_ms = 12000; scene_take();
    { int rings; ring_run(&rings); assert(!rings && !s.needs_pulse.left && !s.pet_next_ms); }
    // A `once` row stamped again under its id is known: counted again, the ring solid.
    needs_at(HOME);
    ht_need_t again = needs_card(); COPY(again.id, "a"); COPY(again.agent, "a"); again.once = true; again.stamp = 1;
    ui_needs_replace(&again, 1, 1); scene_take(); assert(bell() == 1 && s.needs_pulse.left == HT_NEEDS_PULSE_MS);
    ui_notif_open(); scene_take(); assert(needs_page_is("a") && !bell());
    needs_put_aside(BY_CROSS, 11000); assert(s.view == HOME && !bell());
    again.stamp = 2; fake_ms = 12000; ui_needs_replace(&again, 1, 1); assert(bell() == 1);
    scene_take(); ring_solid();
    reset();
    puts("needs pulse: 30 seen seconds at 350 ms steps then solid; asleep, quiet, off the face or under a finger it wakes nothing; a new id, a swap or a rise past the 8 starts it, a known id, a fall or a stamp does not; none at 0 PASS");
}
// The Needs you screen opened from a window part-drained on the awake face: row a at R, seen to R + 3500.
static void seen_from(void) {
    reset(); glow_rows("a", 0, 1000); scene_take();
    for (uint32_t t = PULSE_R + 350; t <= PULSE_R + 3500; t += 350) { needs_tick(t); scene_take(); }
    assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS - 3500);
}
static void needs_seen_checks(void) {
    // Each way in ends the window: the pill's tap, the pull from the face, a row's page that opens by itself (its own
    // update had just started one). Back on the face the ring is solid and wakes nothing; the rows it knew, one gone and
    // back too, leave it so; a new id pulses the full window.
    enum { BY_PILL, BY_PULL, BY_ITSELF, WAYS_IN };
    for (int way = 0; way < WAYS_IN; way++) {
        seen_from(); uint32_t t = PULSE_R + 3600;
        if (way == BY_PILL) needs_touch(t, 233, 410);
        else if (way == BY_PULL) { pull(t); scene_take(); }
        else {
            glow_rows("aB", 0, t); assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS);
            needs_tick(t); scene_take(); assert(needs_page_is("b") && needs.by_itself);
        }
        assert(s.view == NEEDS && !s.needs_pulse.left);
        needs_back(); needs_tick(PULSE_R + 5000); scene_take(); ring_solid();
        needs_tick(PULSE_R + 40000); scene_take(); ring_solid();
        const char *known = way == BY_ITSELF ? "ab" : "a";
        glow_rows(known, 0, PULSE_R + 41000); scene_take(); ring_solid();
        glow_rows("", 0, PULSE_R + 42000); glow_rows(known, 0, PULSE_R + 43000); scene_take(); ring_solid();
        glow_rows(way == BY_ITSELF ? "abc" : "ac", 0, 50000); assert(s.needs_pulse.left == HT_NEEDS_PULSE_MS);
        scene_take(); pulse_runs(50001);
    }
    // A new row while the screen is up: nobody sees the ring there, and its full window waits for the face.
    seen_from(); needs_touch(PULSE_R + 3600, 233, 410); assert(s.view == NEEDS);
    glow_rows("ab", 0, PULSE_R + 5000); scene_take(); assert(s.view == NEEDS && s.needs_pulse.left == HT_NEEDS_PULSE_MS);
    needs_tick(PULSE_R + 20000); scene_take(); assert(s.view == NEEDS && s.needs_pulse.left == HT_NEEDS_PULSE_MS);
    needs_back(); needs_tick(30000); scene_take(); pulse_runs(30001);
    // The page that comes back after a message over it ends the window a new id started meanwhile.
    seen_from(); needs_touch(PULSE_R + 3600, 233, 410); needs_over(TOAST);
    glow_rows("ac", 0, PULSE_R + 5000); assert(s.view == MESSAGE && s.needs_pulse.left == HT_NEEDS_PULSE_MS);
    needs_return(); assert(s.view == NEEDS && !s.needs_pulse.left);
    // An open view() refuses ends nothing: a live recording keeps the glass, and the window its time.
    seen_from(); dispatch((action_t){.kind = A_VOICE, .id = "a"}); assert(s.view == VOICE && s.voice_open);
    needs_open(); assert(s.view == VOICE && s.needs_pulse.left == HT_NEEDS_PULSE_MS - 3500);
    reset();
    puts("needs pulse: the Needs you screen ends the window by every way in, the page coming back included; back on the face solid until a new id; a refused open ends nothing PASS");
}
int main(int argc, char **argv) {
    test_character = HT_CHARACTER_FOCUS;
    notification_read_checks(argc>1 ? argv[1] : NULL);
    pill_checks(argc>1 ? argv[1] : NULL);
    pulse_checks();
    needs_seen_checks();
    needs_none_checks();
    needs_face_checks(argc>1 ? argv[1] : NULL);
    needs_newest_open_checks();
    needs_door_checks();
    doors_closed_checks();
    needs_page_checks(argc>1 ? argv[1] : NULL);
    needs_timing();
    inbox_full_checks();
    // The companion screen is gone: character, edge text and still-character are the app's now
    // (Settings > Autonomous robots). What the glass kept is actions, and Nap is the one that moved
    // off that screen into the controls list.
    // Artwork can switch during an existing voice session without touching its owner or audio. The
    // switch arrives from the app now, so it is ht_character_select that has to be safe here.
    reset(); tap(1000,233,220); assert(recording && starts==1);
    assert(ht_character_select(&character,(ht_character_id_t)((character.id+1)%HT_CHARACTER_COUNT)));
    assert(recording && s.voice_open && s.view==VOICE && starts==1 && !stops && !strcmp(target,"a"));

    const char *brightness = getenv("HABITAT_PREVIEW_BRIGHTNESS");
    if (brightness) {
        char *end; long value = strtol(brightness, &end, 10);
        assert(*brightness && !*end && value >= 0 && value <= 100);
        preview_brightness = (unsigned)value;
    }
    // Identity boundaries are exact, including IDs that share a full-length prefix.
    {
    reset();
    char exact[ID_MAX], oversized[ID_MAX+1];
    memset(exact,'a',sizeof exact-1);exact[sizeof exact-1]=0;
    snprintf(oversized,sizeof oversized,"%sx",exact);
    int count=s.count, target=ensure(exact);assert(target==count);
    assert(ensure(oversized)==-1 && s.count==count+1);
    assert(ensure(NULL)==-1 && ensure("")==-1);
    strcpy(s.pending_focus,"b");ui_focus_project(oversized);
    assert(!strcmp(s.pending_focus,"b"));
    s.active=0;ui_apply_pending_focus();assert(s.active==1 && !s.pending_focus[0]);
    ui_focus_project(exact);assert(s.active==target);
    notice_add(exact,"Exact target","M2","This target fits.",false,false);
    unsigned exact_notices=s.notice_count;
    notice_add(oversized,"Wrong target","M2","Must not alias another pane.",false,false);
    assert((unsigned)s.notice_count==exact_notices && !strcmp(s.notice[0].agent_id,exact));
    reset();
    }
    const char *dir = argc > 1 ? argv[1] : NULL;
    recap_checks(dir);
    notice_checks(dir);
    pane_memory_checks(dir);
    pane_notification_soak();
    carry_return_setup(true);
    assert(action_enabled(A_RETURN) && action_enabled(A_CARRY_DROP));
    portrait(dir,"carry-return");
    tap(1000,173,410);
    assert(visit.pending && visit.op==HT_VISIT_BACK && carry.active && !carry_drops && !starts);
    assert(!strcmp(carry.id,"carried-passage") && !strcmp(carry.excerpt,"Keep this paragraph"));
    assert(!down_reports && !moves && !ups); // A footer is not a terminal contact.
    {
        char request[32]; snprintf(request,sizeof request,"visit-%lu",(unsigned long)visit.request);
        cJSON fields[]={
            {.string="requestId",.type=JSTRING,.valuestring=request},
            {.string="visitId",.type=JSTRING,.valuestring=visit.id},
            {.string="agentId",.type=JSTRING,.valuestring="a"},
            {.string="ok",.type=JTRUE}};
        for(int i=0;i<3;i++)fields[i].next=&fields[i+1];
        cJSON reply={.child=fields}; ui_visit_state(&reply); scene_take();
        assert(s.view==HOME && !visit.available && carry.active && !carry_drops);
        assert(action_enabled(A_CARRY_DROP) && !action_enabled(A_RETURN));
        portrait(dir,"carry-after-return");
    }
    carry_return_setup(true); scene_take();
    tap(1000,317,413); // Near the bezel, where the rim gesture used to take it.
    assert(!carry.active && carry_drops==1 && visit.available && !visit.pending);
    assert(!starts && !switches && !down_reports && !moves && !ups);
    tap(1700,233,420); assert(visit.pending && visit.op==HT_VISIT_BACK);
    carry_return_setup(true); scene_take();
    tap(1000,173,413); assert(visit.pending && carry.active && !carry_drops && !moves);
    carry_return_setup(false); scene_take();
    tap(1000,233,425); assert(visit.pending && !starts && !moves && !down_reports);
    // Sliding off either button, crossing to the other one, or a sensor loss
    // cannot discard, navigate, scroll, or start speech.
    {
        static const int drags[][4]={{173,410,317,410},{317,410,173,410},{173,410,233,250},{317,410,233,250}};
        for(size_t i=0;i<sizeof drags/sizeof drags[0];i++) {
            carry_return_setup(true); scene_take();
            habitat_touch(true,drags[i][0],drags[i][1],1000);
            habitat_touch(true,drags[i][2],drags[i][3],1070);
            habitat_touch(false,drags[i][2],drags[i][3],1150);
            assert(carry.active && visit.available && !visit.pending && !carry_drops && visit_sends==1);
            assert(!starts && !switches && !down_reports && !moves && !ups);
        }
    }
    carry_return_setup(true); habitat_touch(true,173,410,1000); habitat_touch_cancel();
    habitat_touch(false,173,410,1100); assert(!visit.pending && carry.active && !carry_drops);
    carry_return_setup(true); s.coasting=true; s.coast_until=2000;
    tap(1000,317,410); assert(carry.active && !carry_drops && down_reports==1 && ups==1);
    tap(1700,317,410); assert(!carry.active && carry_drops==1 && visit.available);
    carry_return_setup(true); congestion=true; tap(1000,173,410);
    assert(!visit.pending && visit.available && carry.active && !carry_drops && s.view==MESSAGE);
    congestion=false; view(HOME); scene_take(); tap(1700,173,410); assert(visit.pending && carry.active);
    carry_return_setup(true); s.connected=false; scene_take();
    assert(!action_enabled(A_RETURN) && !action_enabled(A_CARRY_DROP));
    tap(1000,173,410); assert(!visit.pending && carry.active);
    tap(1700,317,410); assert(carry.active && !carry_drops);
    s.connected=true; scene_take();
    tap(2400,317,410); assert(!carry.active && carry_drops==1);
    // Expiry changes the carry identity. An old finger cannot drop a new quote.
    carry_return_setup(true); habitat_touch(true,317,410,1000);
    assert(ht_carry_tick(&carry,300250)); scene_take(); portrait(dir,"carry-expired-return");
    assert(action_enabled(A_RETURN) && action_enabled(A_CARRY_DROP));
    ht_carry_open(&carry,"replacement-passage","a","pick-test",1,1100,carry_emit,NULL);
    assert(ht_carry_reply(&carry,carry.id,carry.request,true,"New source","New quote",1,300000,NULL,1101));
    int drops=carry_drops; habitat_touch(false,317,410,1150);
    assert(carry.active && !strcmp(carry.id,"replacement-passage") && carry_drops==drops);
    carry_return_setup(true); habitat_touch(true,173,410,1000);
    ht_visit_close(&visit);
    assert(ht_visit_latest(&visit,"new-reading","b",1100,visit_emit,NULL));
    assert(ht_visit_reply(&visit,visit.id,visit.request,true,"Different reading"));
    int sends=visit_sends; habitat_touch(false,173,410,1150);
    assert(!visit.pending && visit.available && visit_sends==sends && carry.active);
    reset(); s.view=SETTINGS; s.offset=6; scene_take(); assert(action_enabled(A_LATEST)); portrait(dir,"reading-controls");
    tap(1000,233,272); assert(visit.pending && visit.op==HT_VISIT_LATEST && visit_sends==1 && !starts);
    action_t old_visit=visit_queued; visit_work(old_visit); assert(visit_wire==1 && !strcmp(visit_wire_op,"latest"));
    char visit_request[32]; snprintf(visit_request,sizeof visit_request,"visit-%lu",(unsigned long)visit.request);
    cJSON visit_fields[]={
        {.string="requestId",.type=JSTRING,.valuestring=visit_request},
        {.string="visitId",.type=JSTRING,.valuestring=visit.id},
        {.string="agentId",.type=JSTRING,.valuestring="a"},
        {.string="label",.type=JSTRING,.valuestring="Your reading"},
        {.string="ok",.type=JTRUE},{.string="active",.type=JTRUE}};
    for(int i=0;i<5;i++)visit_fields[i].next=&visit_fields[i+1];
    cJSON visit_reply={.child=visit_fields};
    s.notice[0]=(cable_notif_t){.agent_id="a",.question=true}; s.notice_count=1;
    ui_visit_state(&visit_reply); scene_take();
    assert(s.view==HOME && visit.available && !visit.pending && !starts); // Latest never opens a question.
    portrait(dir,"reading-return");
    tap(2000,233,410); assert(visit.pending && visit.op==HT_VISIT_BACK);
    visit_work(visit_queued); assert(visit_wire==2 && !strcmp(visit_wire_op,"back"));
    snprintf(visit_request,sizeof visit_request,"visit-%lu",(unsigned long)visit.request);
    visit_fields[5].type=0; ui_visit_state(&visit_reply); assert(!visit.available && s.view==HOME);
    reset(); dispatch((action_t){.kind=A_LATEST,.id="a"}); old_visit=visit_queued;
    ht_visit_close(&visit); visit_work(old_visit); assert(!visit_wire); // A cancelled queued action cannot jump later.
    dispatch((action_t){.kind=A_LATEST,.id="a"}); visit_work(old_visit); assert(!visit_wire && visit.pending);
    reset(); s.view=SETTINGS; s.offset=6; scene_take(); habitat_touch(true,233,272,1000); s.active=1;
    habitat_touch(false,233,272,1080); assert(!visit_sends && !starts); // Destination changed under the finger.
    reset(); s.view=SETTINGS; s.offset=6; scene_take(); congestion=true;
    tap(1000,233,272); assert(!visit.pending && !visit_sends && s.view==MESSAGE);
    reset(); s.connected=false; s.view=SETTINGS; scene_take(); assert(!action_enabled(A_LATEST));
    tab_frame_checks();
    workspace_setup(); assert(!action_enabled(A_TABS)); portrait(dir,"workspace-home");
    for(int i=0;i<scene.count;i++) assert(!strstr(scene.runs[i].text,"Product") && !strstr(scene.runs[i].text,"[ tabs ]"));
    assert(action_enabled(A_AGENTS) && title_is(active()->name) && status_is(""));
    tap(1000,233,41); assert(s.view==AGENTS && !starts && !tab_switches);
    workspace_setup();
    habitat_touch(true,233,230,2000); habitat_touch(true,233,230,2700);
    habitat_touch(true,233,100,2800); habitat_touch(false,233,100,2900);
    assert(s.view==TABS && !starts && !tab_switches); // Hold opens Tabs; later motion is consumed.
    // Hold reveals Tabs before release, without scrolling or opening a mic.
    workspace_setup(); habitat_touch(true,233,230,2000);
    habitat_touch(true,233,230,2700); habitat_touch(true,100,230,2800); scene_take();
    assert(s.view==TABS && s.touch_cancelled && !starts && !moves && !tab_switches);
    portrait(dir,"shortcut-tabs");
    habitat_touch(false,100,230,2900); scene_take();
    assert(s.view==TABS && !starts && !tab_switches && !moves);
    // The visible top name keeps a stable pane-picker target. The Needs you
    // pill has a separate bottom target; top name/activity share one stable target.
    const int update_contacts[][2]={{233,28},{233,41},{100,49},{366,49},{233,61}};
    for (int question=0;question<2;question++) for (unsigned i=0;i<sizeof update_contacts/sizeof update_contacts[0];i++) {
        workspace_setup(); s.notice_count=1; s.notice[0].question=question; active()->busy=true;
        ht_need_t row=need("0000000b","b","Which theme?",false); ui_needs_replace(&row,1,1); scene_take();
        assert(action_enabled(A_INBOX) && action_enabled(A_AGENTS) && !action_enabled(A_TABS));
        bool label=false;
        for (int j=0;j<scene.count;j++) {
            assert(strcmp(scene.runs[j].text,"[1]"));
            if(!strcmp(scene.runs[j].text,active()->name)) {
                assert(scene.runs[j].arc==1); label=true;
            }
        }
        assert(label);
        tap(1000,update_contacts[i][0],update_contacts[i][1]);
        assert(s.view==AGENTS && !tab_switches && !starts);
    }
    workspace_setup(); s.notice_count=1; scene_take(); portrait(dir,"clear-notification");
    workspace_setup();s.notice_count=1;active()->busy=true;
    strcpy(active()->tool,"Recontextualizing");scene_take();portrait(dir,"long-curved-notification");
    tap(1000,233,220);assert(starts==1&&s.view==VOICE); // the central companion still speaks
    workspace_setup(); s.notice_count=1; active()->busy=true; scene_take();
    habitat_touch(true,233,41,1000); habitat_touch(true,233,140,1100);
    habitat_touch(false,233,140,1200);
    assert(s.view==HOME && !tab_switches && !starts); // drag never opens the inbox or microphone
    // The pill opens the Needs you screen; hold no longer has a directional action.
    workspace_setup(); s.notice_count=1; ui_needs_replace((ht_need_t[]){need("0000000b","b","Which theme?",false)},1,1);
    scene_take(); tap(2000,233,420);
    assert(s.view==NEEDS && !starts && !tab_switches);
    // A host clear during contact leaves the caption action unchanged.
    workspace_setup(); s.notice_count=1; active()->busy=true; scene_take(); habitat_touch(true,233,41,1000);
    s.notice_count=0; scene_take(); habitat_touch(false,233,41,1080);
    assert(s.view==AGENTS && !tab_switches && !starts);
    // Hold still reaches workspaces while updates wait.
    workspace_setup(); s.notice_count=1; scene_take(); habitat_touch(true,233,230,1000);
    habitat_touch(true,233,230,1700); habitat_touch(true,100,230,1800);
    habitat_touch(false,100,230,1900); assert(s.view==TABS && !starts && !tab_switches);
    workspace_setup(); s.notice_count=1; scene_take(); s.notice_count=0; scene_take();
    assert(!action_enabled(A_TABS) && !action_enabled(A_INBOX));
    workspace_setup(); fake_ms=30000; surface_tick(fake_ms);
    ui_notify_task_done("b","Other pane","M2","Finished.");
    assert(s.pet_pose==3 && s.pet_until==32000);
    fake_ms=30010; surface_tick(fake_ms); scene_take(); portrait(dir,"notification-glance-right");
    assert(character.motion.reaction.pose.look==2);
    fake_ms=30170; surface_tick(fake_ms); scene_take(); portrait(dir,"mail-lift");
    assert(!pill_count());   // news has no pill (#4940)
    fake_ms=30400; surface_tick(fake_ms); scene_take(); portrait(dir,"notification-glance-left");
    assert(character.motion.reaction.pose.look==-2);
    surface_tick(30860); assert(character.motion.reaction.pose.blink);
    surface_tick(31400); assert(!character.motion.reaction.pose.look && !character.motion.reaction.pose.blink);
    s.pet_pose=0; fake_ms=33000; surface_tick(fake_ms); scene_take();
    assert(character_mood()!=HT_CHARACTER_DONE && !action_enabled(A_INBOX)); portrait(dir,"unread-persistent");
    active()->recap_ready=true;
    strcpy(active()->preview,"The update is ready. All checks pass.");
    scene_take(); portrait(dir,"mail-with-summary");
    active()->recap_ready=false; active()->preview[0]=0;
    cable_notif_t restored={.agent_id="b",.name="Other pane",.summary="Finished."};
    ui_notif_replace(&restored,1); assert(!s.pet_pose); // history never replays a celebration
    s.notice[0].question=true; surface_tick(33500); scene_take(); portrait(dir,"needs-attention");
    assert(character_mood()==HT_CHARACTER_ATTENTION);
    surface_tick(60000); assert(character_mood()==HT_CHARACTER_ATTENTION); // persists until resolved
    s.notice[0].question=false; surface_tick(61000); assert(character_mood()!=HT_CHARACTER_ATTENTION);
    ui_notif_seen("b"); assert(!s.notice_count); scene_take(); portrait(dir,"inbox-handled");
    // The last seen result exits the inbox even while a finger is on the card.
    workspace_setup(); ui_notify_task_done("a","Deploy latest firmware","M2","Installed.");
    ui_notif_open(); scene_take(); portrait(dir,"inbox-unread");
    assert(s.view==INBOX && action_enabled(A_NOTICE));
    habitat_touch(true,233,215,1000); ui_notif_seen("a"); scene_take();
    assert(s.view==HOME && !s.notice_count && s.touch_cancelled);
    habitat_touch(false,233,215,1100); assert(!starts && !desktop_opens);
    ui_notif_open(); assert(s.view==HOME); // no empty-inbox dead end
    // Snapshot reconciliation is atomic: replacing the only row stays in inbox.
    cable_notif_t notices[2]={
        {.agent_id="a",.name="Deploy latest firmware",.machine="M2",.summary="Installed."},
        {.agent_id="b",.name="Research",.machine="M2",.summary="Which branch?",.question=true}};
    ui_notif_replace(notices,1); ui_notif_open();
    ui_notif_replace(notices,1); assert(s.view==INBOX && s.notice_count==1);
    ui_notif_replace(notices,2); s.offset=1;
    ui_notif_seen("a"); assert(s.view==INBOX && s.notice_count==1 && s.offset==0);
    ui_notif_seen("b"); assert(s.view==INBOX && s.notice_count==1); // a glance is not an answer
    scene_take(); portrait(dir,"inbox-question");
    ui_question_close("b","question-1"); assert(s.view==HOME && !s.notice_count);
    ui_notif_replace(notices,1); ui_notif_open(); scene_take();
    habitat_touch(true,233,215,2000); ui_notif_replace(NULL,0); scene_take();
    assert(s.view==HOME && s.touch_cancelled);
    habitat_touch(false,233,215,2100); assert(!starts && !desktop_opens);
    // Clearing notifications never interrupts another screen or a live microphone.
    s.view=TABS; ui_notif_replace(NULL,0); assert(s.view==TABS);
    s.view=VOICE; s.voice_open=true; ui_notif_replace(NULL,0); assert(s.view==VOICE);
    // New arrivals, repeated updates and reordered host snapshots must preserve
    // the message being read. A changed card consumes an in-flight release.
    workspace_setup();
    ui_notify_task_done("a","First pane","M2","The update is installed. Voice input sends to the selected agent. The summary has more room, the octopus is larger, and unread messages open from the bottom edge of the screen.");
    ui_notify_task_done("b","Second pane","M2","All tests pass.");
    ui_notif_open(); s.offset=1; scene_take(); portrait(dir,"notification-long-reading");
    assert(!strcmp(s.notice[s.offset].agent_id,"a"));
    habitat_touch(true,233,250,3000);
    ui_notify_task_done("c","Third pane","M2","The build is ready.");
    assert(!strcmp(s.notice[s.offset].agent_id,"a")&&s.touch_cancelled);
    habitat_touch(false,233,250,3100);assert(!desktop_opens&&!starts);
    ui_notify_task_done("a","First pane","M2","A newer result from the same pane.");
    assert(!strcmp(s.notice[s.offset].agent_id,"a")&&s.offset==0);
    cable_notif_t reordered[3]={
        {.agent_id="d",.name="Fourth",.summary="The deploy is complete."},
        {.agent_id="a",.name="First pane",.summary="A newer result from the same pane."},
        {.agent_id="b",.name="Second pane",.summary="All tests pass."}};
    ui_notif_replace(reordered,3);assert(!strcmp(s.notice[s.offset].agent_id,"a")&&s.offset==1);
    ui_notif_seen("d");assert(!strcmp(s.notice[s.offset].agent_id,"a")&&s.offset==0);
    scene_take();view(HOME);
    ui_notif_open();scene_take();tap(4400,233,260);
    assert(desktop_opens==1&&!strcmp(opened_agent,"b")&&!starts); // Reopening chooses the remaining unread card.
    // A full inbox evicts another row instead of the oldest card being read.
    workspace_setup();
    for(int i=0;i<NOTICES;i++) {
        char id[24];snprintf(id,sizeof id,"notice-%d",i);
        ui_notify_task_done(id,"A pane","M2","A complete result to read.");
    }
    ui_notif_open();s.offset=NOTICES-1;
    for(int i=0;i<2*NOTICES;i++) {
        char id[24];snprintf(id,sizeof id,"incoming-%d",i);
        ui_notify_task_done(id,"New pane","M2","Another result arrived.");
        assert(s.notice_count==NOTICES&&!strcmp(s.notice[s.offset].agent_id,"notice-0"));
    }
    ui_notif_seen(NULL);assert(s.notice_count==NOTICES);
    ui_notif_replace(NULL,1000);assert(s.view==HOME&&!s.notice_count);
    // Centered name plus previous/next previews; all six remain reachable.
    workspace_setup(); s.tab_count=6;
    strcpy(s.tabs[4].id,"tab-4"); strcpy(s.tabs[4].name,"Tools");
    strcpy(s.tabs[5].id,"tab-5"); strcpy(s.tabs[5].name,"Notes");
    dispatch((action_t){.kind=A_TABS}); scene_take(); portrait(dir,"tabs-names");
    assert(s.view==TABS && s.hit_count==4 && !action_enabled(A_UP) && !action_enabled(A_DOWN));
    assert(action_enabled(A_TAB_DONE) && !action_enabled(A_HOME) && !action_enabled(A_SETTINGS) && !action_enabled(A_MACHINES));
    assert(ht_tab_carousel_index(&tab_carousel)==1);
    for(int i=0;i<scene.count;i++) {
        assert(!strstr(scene.runs[i].text,"panes") && !strstr(scene.runs[i].text,"selected"));
        assert(scene.runs[i].bg==BG); // no list boxes or alternating row fills
    }
    for(int i=0;i<scene.count;i++) assert(strcmp(scene.runs[i].text,"controls"));
    habitat_touch(true,300,233,3000); habitat_touch(true,240,233,3120); scene_take();
    assert(tab_carousel.position==HT_TAB_PITCH+120 && tab_switches==1 && !strcmp(tab_target,"tab-2") && !starts && !moves);
    portrait(dir,"tabs-dragging");
    habitat_touch(false,220,233,3150); scene_take();
    assert(tab_carousel.animating && tab_switches==1 && !starts);
    surface_tick(3250); scene_take(); portrait(dir,"tabs-settling");
    // A touch brakes a moving page. It must never also open the old rendered target.
    tap(3260,233,233); assert(s.view==TABS && tab_switches==1 && !starts);
    surface_tick(3650); scene_take();
    // A tap on the highlighted tab selects exactly that tab; on Focus a tap on a name is the check too, so the picker closes.
    {
        int chosen=ht_tab_carousel_index(&tab_carousel);
        char chosen_id[ID_MAX]; COPY(chosen_id,s.tabs[chosen].id);
        tap(3900,233,233); assert(s.view!=TABS && tab_switches==1 && !strcmp(tab_target,chosen_id) && !starts);
    }
    // Host echoes and replacement panes must not break a live drag. Newer
    // pages supersede earlier requests; only the latest roster can finish it.
    workspace_setup(); dispatch((action_t){.kind=A_TABS}); scene_take();
    habitat_touch(true,300,233,3000); habitat_touch(true,240,233,3120);
    uint32_t first_tab_serial=workspace.serial;
    assert(tab_switches==1 && !strcmp(tab_target,"tab-2") && tab_carousel.touching);
    ui_swarms_replace(s.tabs,s.tab_count,"tab-2");
    assert(!s.touch_cancelled && tab_carousel.touching);
    assert(ht_workspace_refresh(&workspace,first_tab_serial,10));
    ui_focus_project("b"); ui_project_remove("b");
    assert(!s.touch_cancelled && tab_carousel.touching);
    habitat_touch(true,120,233,3420);
    assert(tab_switches==2 && !strcmp(tab_target,"tab-3") && workspace.serial!=first_tab_serial);
    ui_workspace_applied("tab-2",11); ui_land_after_reload();
    assert(s.loading && s.view==TABS && !s.touch_cancelled);
    ui_swarms_replace(s.tabs,s.tab_count,"tab-2");
    assert(ht_tab_carousel_index(&tab_carousel)==3 && workspace.phase==HT_WORKSPACE_WAIT_TAB);
    ui_project_clear_all(); assert(!s.touch_cancelled && tab_carousel.touching);
    habitat_touch(false,120,233,3500); surface_tick(3800); scene_take();
    ui_swarms_replace(s.tabs,s.tab_count,"tab-3");
    assert(ht_workspace_refresh(&workspace,workspace.serial,11));
    ui_workspace_applied("tab-3",12); ui_land_after_reload();
    assert(s.view==TABS && !s.loading && workspace.phase==HT_WORKSPACE_IDLE);
    // A desktop/TUI selection also moves an idle picker, without echoing it.
    ui_swarms_replace(s.tabs,s.tab_count,"tab-0"); surface_tick(3900); scene_take();
    assert(ht_tab_carousel_index(&tab_carousel)==0 && tab_switches==2);
    tap(4100,233,420); assert(s.view==HOME && tab_switches==2 && !starts);
    // Tapping a visible neighbour's strip selects that exact tab; on Focus that tap is the check too, so the picker closes.
    workspace_setup(); dispatch((action_t){.kind=A_TABS}); scene_take();
    tap(4000,50,233); assert(s.view!=TABS && tab_switches==1 && !strcmp(tab_target,"tab-0") && !starts);
    workspace_setup(); dispatch((action_t){.kind=A_TABS}); scene_take();
    tap(4000,413,233); assert(s.view!=TABS && tab_switches==1 && !strcmp(tab_target,"tab-2") && !starts);
    // Vertical motion is inert; reversing a horizontal drag switches back live.
    workspace_setup(); dispatch((action_t){.kind=A_TABS}); scene_take();
    habitat_touch(true,233,300,4000); habitat_touch(true,233,120,4100);
    habitat_touch(false,233,300,4200); scene_take();
    assert(ht_tab_carousel_index(&tab_carousel)==1 && !tab_switches && !starts && s.view==TABS);
    habitat_touch(true,233,233,4400); habitat_touch(true,120,233,4500);
    habitat_touch(true,233,233,4700); habitat_touch(false,233,233,4900);
    surface_tick(5200); scene_take(); assert(ht_tab_carousel_index(&tab_carousel)==1 && tab_switches==2 && !strcmp(tab_target,"tab-1") && s.view==TABS);
    // All 24 tabs remain reachable. Physical left/right is independent of desktop scroll preference.
    workspace_setup(); s.tab_count=24;
    for(int i=4;i<24;i++) {
        snprintf(s.tabs[i].id,sizeof s.tabs[i].id,"tab-%d",i);
        snprintf(s.tabs[i].name,sizeof s.tabs[i].name,"Workspace %d",i);
        s.tabs[i].agents=1;
    }
    strcpy(s.selected_tab,"tab-23"); dispatch((action_t){.kind=A_TABS}); scene_take();
    assert(ht_tab_carousel_index(&tab_carousel)==23 && s.hits[0].value==23);
    portrait(dir,"tabs-last");
    scroll_reversed=true;
    for(int wanted=22;wanted>=0;wanted--) {
        uint32_t t=6000+(22-wanted)*1000;
        habitat_touch(true,203,233,t); habitat_touch(true,263,233,t+300);
        habitat_touch(false,263,233,t+450); surface_tick(t+700); scene_take();
        assert(ht_tab_carousel_index(&tab_carousel)==wanted && tab_switches==23-wanted && !starts && s.view==TABS);
    }
    scroll_reversed=false;
    // Changed identities cancel stale contacts; only pane-count changes preserve motion.
    habitat_touch(true,233,233,30000);
    s.tabs[0].panes++; ui_swarms_replace(s.tabs,24,"tab-23");
    assert(!s.touch_cancelled);
    ui_swarms_replace(s.tabs,2,"tab-1");
    habitat_touch(false,233,233,30075); scene_take();
    assert(tab_switches==23 && !starts && s.hit_count==3 && ht_tab_carousel_index(&tab_carousel)==0);
    // A tab holding no agent (only shells, or nothing) is not listed.
    {
        cable_swarm_t mixed[3]={{"shell","Shell",0,1},{"tab-0","M2",1,1},{"none","Nothing",0,0}};
        ui_swarms_replace(mixed,3,"shell");
        assert(s.tab_count==1 && !strcmp(s.tabs[0].id,"tab-0") && workspace_index("shell")<0);
    }
    ui_swarms_replace(NULL,0,NULL); scene_take(); portrait(dir,"tabs-empty");
    assert(s.view==MESSAGE && !s.loading && workspace.phase==HT_WORKSPACE_IDLE); // removed pending tab fails explicitly
    dispatch((action_t){.kind=A_TABS}); scene_take();
    assert(s.hit_count==1 && action_enabled(A_TAB_DONE) && !action_enabled(A_TAB));
    workspace_setup(); s.connected=false; dispatch((action_t){.kind=A_TABS}); scene_take();
    assert(!action_enabled(A_TAB)); tap(32000,233,233); assert(!tab_switches && !starts);
    // Long names wrap without painting into the rim. The only footer is Done.
    workspace_setup(); snprintf(s.tabs[1].name,sizeof s.tabs[1].name,"%s","A workspace with a longer name for device development");
    dispatch((action_t){.kind=A_TABS}); scene_take(); portrait(dir,"tabs-long-name");
    bool checkmark=false,back_arrow=false;
    for(int i=0;i<scene.count;i++) {
        checkmark |= !strcmp(scene.runs[i].text,HT_DONE) && scene.runs[i].font==&ht_done_28;
        back_arrow |= !strcmp(scene.runs[i].text,"\xe2\x86\x90");
    }
    assert(checkmark && !back_arrow && action_enabled(A_TAB_DONE) && !action_enabled(A_HOME));
    tap(33000,233,420); assert(s.view==HOME && !tab_switches && !starts);
    workspace_setup(); dispatch((action_t){.kind=A_TABS}); scene_take();
    ht_tab_carousel_reset(&tab_carousel,s.tab_count,2); congestion=true;
    dispatch((action_t){.kind=A_TAB_DONE});
    assert(s.view==MESSAGE && !s.loading && workspace.phase==HT_WORKSPACE_IDLE && !tab_switches);
    reset(); s.view=INBOX; dispatch((action_t){.kind=A_NOTICE,.id="off-tab-agent"});
    assert(desktop_opens==1 && !strcmp(opened_agent,"off-tab-agent") && s.view==INBOX);
    assert(!visit.pending && !visit_sends && !starts); // Works with the shipping agent.open protocol.
    reset(); s.view=INBOX; s.connected=false; dispatch((action_t){.kind=A_NOTICE,.id="a"});
    assert(!desktop_opens && !visit_sends);
    reset(); s.view=INBOX; congestion=true; dispatch((action_t){.kind=A_NOTICE,.id="a"});
    assert(!desktop_opens && s.view==MESSAGE && !visit.pending);
    workspace_setup(); habitat_touch(true,233,230,1000);
    habitat_touch(true,233,230,1700); habitat_touch(true,100,230,1800);
    habitat_touch(false,100,230,1900); scene_take(); portrait(dir,"tabs-from-gesture");
    habitat_touch(true,263,233,2000); habitat_touch(true,203,233,2300); habitat_touch(false,203,233,2450);
    surface_tick(2700); scene_take();
    habitat_touch(true,263,233,3000); habitat_touch(true,203,233,3300); habitat_touch(false,203,233,3450);
    surface_tick(3700); scene_take();
    assert(tab_switches==2 && !strcmp(tab_target,"tab-3") && s.loading && s.view==TABS);
    tap(4000,233,420); // Done waits for the newest tab and its complete roster.
    assert(tab_switches==2 && s.loading && s.view==MESSAGE);
    uint32_t serial=workspace.serial;
    ui_land_after_reload(); assert(s.loading); // A periodic refresh is not a switch receipt.
    ui_workspace_applied("tab-3",3); ui_land_after_reload(); assert(s.loading);
    ui_swarms_replace(s.tabs,s.tab_count,"tab-3"); assert(tab_queued.kind==A_TAB_REFRESH);
    assert(ht_workspace_refresh(&workspace,serial,10));
    ui_workspace_applied("tab-1",11); ui_land_after_reload(); assert(s.loading);
    ui_workspace_applied("tab-3",10); ui_land_after_reload(); assert(s.loading);
    ui_workspace_applied("tab-3",11); ui_land_after_reload(); assert(!s.loading && s.view==HOME);
    assert(workspace.phase==HT_WORKSPACE_IDLE && !starts);
    // Empty tabs have a valid receipt too, without inventing a voice recipient.
    dispatch((action_t){.kind=A_TAB,.id="tab-0"});
    ui_swarms_replace(s.tabs,s.tab_count,"tab-0"); assert(ht_workspace_refresh(&workspace,workspace.serial,11));
    s.count=0; s.active=-1; ui_workspace_applied("tab-0",12); ui_land_after_reload();
    assert(!s.loading && s.view==HOME && !active() && !starts);
    workspace_setup(); habitat_touch(true,233,230,1000); habitat_touch(true,233,230,1700);
    habitat_touch(true,100,230,1800); habitat_touch_cancel(); habitat_touch(false,100,230,1900);
    assert(!tab_switches && !starts && s.view==TABS);
    // The same gesture works on the smaller completed-turn portrait.
    workspace_setup(); s.agents[0].recap_ready=true; s.agents[0].has_event=true;
    strcpy(s.agents[0].preview,"Installed. The device reconnected."); scene_take(); portrait(dir,"completed-quiet-footer");
    habitat_touch(true,233,130,2000); habitat_touch(true,233,130,2700);
    habitat_touch(true,100,130,2800); habitat_touch(false,100,130,2900); scene_take();
    assert(s.view==TABS && !starts && !desktop_opens && !tab_switches);
    workspace_setup(); active()->busy=true; scene_take(); tap(1000,233,41);
    assert(s.view==AGENTS && !starts && !moves);
    workspace_setup(); s.coasting=true; s.coast_until=2000; active()->busy=true; scene_take(); tap(1000,233,41);
    assert(s.view==HOME && down_reports==1 && ups==1 && !tab_switches && !starts);
    tap(1300,233,41); assert(s.view==AGENTS && !starts && !tab_switches);
    workspace_setup(); visit.available=true; strcpy(visit.label,"Return"); scene_take();
    assert(action_enabled(A_RETURN) && !action_enabled(A_TABS));
    workspace_setup(); carry.active=true; scene_take();
    assert(action_enabled(A_CARRY_DROP) && !action_enabled(A_TABS));
    workspace_setup(); congestion=true; dispatch((action_t){.kind=A_TAB,.id="tab-2"});
    assert(!s.loading && s.view==MESSAGE && workspace.phase==HT_WORKSPACE_IDLE && !tab_switches);
    reset(); dispatch((action_t){.kind=A_FIND}); scene_take();
    assert(s.view==FORM && form.pending && form.id[0] && form_actions==1 && form_command.op==HT_FORM_OPEN);
    char opening_id[48]; COPY(opening_id,form.id); uint32_t opening_request=form.request;
    assert(action_enabled(A_FORM_BACK) && !action_enabled(A_FORM_SAY));
    tap(2000,113,389); assert(s.view==HOME && !form.id[0] && form_command.op==HT_FORM_CLOSE);
    ht_form_page_t late={.active=true,.can_query=true,.revision=1};
    assert(!ht_form_reply(&form,opening_id,opening_request,true,&late,2100));
    dispatch((action_t){.kind=A_FIND}); assert(form.pending && form.request>opening_request);
    assert(ht_form_tick(&form,6000)); scene_take();
    assert(form.failed && action_enabled(A_FORM_BACK));
    tap(6500,113,389); assert(s.view==HOME && !form.id[0]);
    // A background refresh can coincide with any repaint. Its unchanged reply
    // must restore both the visible Say control and its real touch target.
    reset(); view(FORM);
    ht_form_page_t finder_page={.active=true,.can_query=true,.revision=1,
        .title="Find Harness",.label="Say a name",.action="open"};
    ht_form_open(&form,"find-test",1000,form_emit,NULL);
    if (ht_form_reply(&form,"find-test",form.request,true,&finder_page,1010)) scene_take();
    assert(action_enabled(A_FORM_SAY));
    ht_form_tick(&form,2010); assert(form.pending);
    scene_take(); // Touch or an agent status causes a frame while the read is in flight.
    assert(!action_enabled(A_FORM_SAY));
    if (ht_form_reply(&form,"find-test",form.request,true,&finder_page,2020)) scene_take();
    assert(action_enabled(A_FORM_SAY));
    tap(2200,223,389); assert(starts==1);
    reset(); portrait(dir, "ready");
    s.agents[0].busy = true; strcpy(s.agents[0].tool,"Running firmware checks"); scene_take(); portrait(dir, "working");
    habitat_touch(true,233,220,1000); assert(!starts); // act only on release
    habitat_touch(false,233,220,1075); scene_take();
    assert(starts==1 && !strcmp(target,"a") && s.view==VOICE);
    portrait(dir,"listening");
    for(int i=0;i<scene.count;i++) assert(!strstr(scene.runs[i].text,"discard"));
    assert(!action_enabled(A_VOICE_ABORT));
    tap(1200,233,220); tap(1400,233,220); assert(!stops); // double/triple are one intent
    s.active=1; input_cancel();
    assert(!strcmp(target,"a") && !strcmp(s.voice_target,"Deploy latest firmware"));
    // Anywhere on the glass finishes the recording, not just the pet: (233,422) is below its old box.
    tap(2400,233,422); assert(stops==1);
    assert(s.view==VOICE && s.voice_open);
    dispatch((action_t){.kind=A_VOICE_ABORT}); // Finish the fixture's pending host reply.
    tap(4000,233,220); assert(starts==2 && !strcmp(target,"b"));

    reset(); tap(1000,233,220); tap(1200,233,422);
    assert(s.voice_open && s.view==VOICE && !stops); // Bottom caption never discards a capture.

    // Recording has a steady word (no clock to rerotate) over a moving body.
    // Listening alone gets the faster sweep; transmission keeps the moving body.
    reset(); tap(1000,233,220);
    for(int i=0;i<32;i++) {
        fake_ms=2000+i*256; surface_tick(fake_ms); scene_take();
        assert(character.motion.running && character.motion.rate==2);
        assert(!stops && !strcmp(target,"a"));
        char label[40];snprintf(label,sizeof label,"listening-live-%02d",i);portrait(dir,label);
    }
    fake_ms=12288;surface_tick(fake_ms);scene_take();assert(s.status_phase==1);
    fake_ms=12320;surface_tick(fake_ms);scene_take();assert(s.status_phase==2);
    assert(status_wake_ms(12321)==31 && status_wake_ms(UINT32_MAX)==1);
    fake_ms=13312;surface_tick(fake_ms);scene_take();assert(s.status_phase==1);
    s.quiet=true;surface_tick(fake_ms);scene_take();
    assert(!character.motion.running);
    for(int j=0;j<scene.count;j++)assert(!scene.runs[j].shimmer);
    s.quiet=false;tap(fake_ms+1000,233,220);assert(stops==1);
    s.voice_waiting=true;recording=false;surface_tick(fake_ms);scene_take();portrait(dir,"voice-transmitting");
    assert(character.motion.running && !status_animated());
    for(int j=0;j<scene.count;j++) {
        assert(scene.runs[j].arc!=2 && !scene.runs[j].shimmer);
        assert(!strstr(scene.runs[j].text,"Listening") && !strstr(scene.runs[j].text,"Sending"));
    }
    s.voice_return=FORM; fake_ms=16384; surface_tick(fake_ms); scene_take();
    // The home face has no status shimmer, busy or not: only the voice screen's lower arc sweeps.
    s.view=HOME; active()->busy=true; fake_ms=15000; surface_tick(fake_ms); fake_ms=18432; surface_tick(fake_ms); scene_take(); assert(!s.status_phase && !status_animated());
    fake_ms+=32; surface_tick(fake_ms); assert(!s.status_phase);

    reset(); habitat_touch(true,233,220,1000); s.active=1; input_cancel();
    habitat_touch(false,233,220,1075); assert(!starts);
    tap(1200,233,220); assert(starts==1 && !strcmp(target,"b"));
    reset(); habitat_touch(true,233,220,1000); habitat_touch_cancel();
    habitat_touch(false,233,220,1080); assert(!starts);
    tap(1200,233,220); assert(starts==1);
    reset(); habitat_touch(true,233,220,1000);
    habitat_touch(true,233,170,1020); assert(moves>0 && !starts && travel==-50);
    habitat_touch(true,233,220,1040); habitat_touch(false,233,220,1080);
    assert(!starts && s.coasting);
    tap(1200,233,220); assert(!starts); // tap brakes, even over the pet
    tap(1500,233,220); assert(starts==1);
    reset(); habitat_touch(true,320,220,1000); habitat_touch(false,150,220,1120);
    assert(switches==1 && s.active==1 && !moves);
    reset(); habitat_touch(true,233,220,1000); habitat_touch(false,233,220,1700);
    assert(s.view==TABS && !starts);
    // The face talks only if the contact stayed within 24 px of where it went down, not merely ended there.
    reset(); scene_take(); habitat_touch(true,233,220,1000); habitat_touch(true,310,220,1030); habitat_touch(true,233,220,1060);
    habitat_touch(false,233,220,1080); assert(!starts && !switches);
    scene_take(); tap(2000,233,220); assert(starts==1);
    reset(); scene_take(); congestion=true;
    habitat_touch(true,233,220,1000); habitat_touch(true,233,330,1100); habitat_touch(true,233,222,1300);
    habitat_touch(false,233,222,1400); assert(!starts);
    congestion=false; scene_take(); tap(2000,233,220); assert(starts==1);
    // A thumb that drifts about 19 px and lifts still talks.
    reset(); scene_take(); habitat_touch(true,233,220,1000); habitat_touch(true,248,232,1150);
    habitat_touch(false,250,232,1300); assert(starts==1);
    reset(); active()->busy=true; scene_take(); tap(1000,233,41); assert(s.view==AGENTS && !starts);
    reset(); s.connected=false; scene_take(); portrait(dir,"offline");
    assert(scene.count==1 && !strcmp(scene.runs[0].text,"Harness") && !s.hit_count);
    assert(!scene.runs[0].arc && !scene.runs[0].shimmer);
    // Focus sets the wordmark on a baseline of its own (render_brand), not centred in the box.
    ht_rect_t brand=ht_run_bounds(&scene.runs[0]);
    assert(abs(brand.x*2+brand.w-466)<=1);
    tap(1000,233,220); assert(!starts);
    surface_tick(1500); assert(!character.motion.running);
    // Not connected, the wordmark says where the dial is stuck: one dim line or two under it, no target.
    {
        static const struct { ui_link_hint_t hint; const char *copy, *name; } hints[] = {
            {UI_LINK_HINT_NO_COMPUTER, "No computer found. Check the USB cable.", "offline-no-computer"},
            {UI_LINK_HINT_OPEN_APP, "Open Harness Device on your computer.", "offline-open-app"},
        };
        for (size_t k = 0; k < sizeof hints / sizeof hints[0]; k++) {
            assert(ui_can_display(hints[k].copy, UI_FONT, 336, 2));
            unsigned before = changes;
            ui_set_link_hint(hints[k].hint); assert(changes == before + 1);
            scene_take(); portrait(dir, hints[k].name);
            assert(scene.count >= 2 && scene.count <= 3 && !strcmp(scene.runs[0].text,"Harness") && !s.hit_count);
            char shown[160] = "";
            for (int i = 1; i < scene.count; i++) {
                assert(scene.runs[i].fg == DIM);
                ht_rect_t line = ht_run_bounds(&scene.runs[i]);
                int dx = line.x+line.w-233, dy = line.y+line.h-233;   // its far bottom corner stays on the glass
                assert(abs(line.x*2+line.w-466)<=1 && line.y >= brand.y+brand.h && dx*dx+dy*dy <= 230*230);
                if (i > 1) strcat(shown, " ");
                strcat(shown, scene.runs[i].text);
            }
            assert(!strcmp(shown, hints[k].copy));
        }
        ui_set_link_hint(UI_LINK_HINT_NONE); scene_take();
        assert(scene.count==1 && !strcmp(scene.runs[0].text,"Harness"));
        // Loading or updating, the wordmark stands alone whatever the hint.
        ui_set_link_hint(UI_LINK_HINT_OPEN_APP);
        s.loading=true; scene_take(); assert(scene.count==1 && !strcmp(scene.runs[0].text,"Harness"));
    }
    // Handshake alone is not ready: retain the wordmark until the roster lands.
    s.connected=true; s.loading=true; scene_take(); portrait(dir,"connecting");
    assert(scene.count==1 && !strcmp(scene.runs[0].text,"Harness") && !s.hit_count);
    surface_tick(2000); assert(!character.motion.running);
    ui_land_after_reload(); scene_take(); assert(scene.count>1);
    s.connected=false; ui_ota_boot_show("0.1.9"); scene_take(); portrait(dir,"updating");
    assert(drawn_anywhere("Updating") && !drawn_anywhere("Harness") && !s.hit_count);
    reset(); s.count=0; s.active=-1; scene_take();
    tap(1000,233,220); assert(!starts);
    // A missed utterance keeps the entire creature as the retry target.
    reset(); ui_project_emit("a",NULL,"summary","Previous result stays saved.","Previous result stays saved.");
    s.voice_retry_until=4000; scene_take(); portrait(dir,"voice-retry");
    { bool retry=false; for(int i=0;i<scene.count;i++) if(strstr(scene.runs[i].text,"Try again")) retry=true;
      assert(retry && !result_visible() && action_enabled(A_PET)); }
    for(int i=0;i<scene.count;i++)assert(!scene.runs[i].shimmer);
    s.voice_retry_until=0; scene_take(); assert(result_visible());
    s.voice_retry_until=4000; scene_take(); tap(1000,233,220);
    assert(starts==1 && s.view==VOICE && !s.voice_retry_until && !strcmp(target,"a"));
    // THE DEVICE WITHOUT THE APP: where an agent lives (`host`) and what it can take (`caps`).
    // caps absent: voice starts as today (a daemon that predates the fields changes nothing)
    reset(); fake_ms = 1000; scene_take();
    tap(1000,233,220); assert(starts==1 && s.view==VOICE && recording);
    reset(); fake_ms = 1000; ui_project_set_host_caps("a","orca",CABLE_CAPS_ALL); scene_take();
    tap(1000,233,220); assert(starts==1 && s.view==VOICE);                // an explicit full set is the same
    // a tap on an agent without V starts no voice and shows the hint
    reset(); fake_ms = 1000; ui_project_set_host_caps("a","orca",CABLE_CAP_S|CABLE_CAP_A); scene_take();
    tap(1000,233,220);
    assert(!starts && !recording && s.view==HOME && scene_says("See it in Orca"));
    portrait(dir,"caps-no-voice-hint");
    // For 2 s, woken for: habitat_tick clears the deadline when it is due, and the face goes back.
    assert(s.voice_retry_until == 3000 && habitat_next_wake_ms() <= 2000);
    fake_ms = 3000; assert(habitat_next_wake_ms() == 1); s.voice_retry_until = 0;
    scene_take(); assert(!scene_says("See it in"));
    tap(4000,233,220); assert(!starts && scene_says("See it in Orca"));   // and a tap shows it again
    // over a working agent's verb too, which would otherwise hold the line it is drawn in
    reset(); fake_ms = 1000; ui_project_set_host_caps("a","orca",CABLE_CAP_S);
    ui_project_emit("a","sess","processing","Coalescing",NULL); scene_take(); assert(scene_says("Coalescing"));
    tap(1000,233,220); assert(!starts && scene_says("See it in Orca") && !scene_says("Coalescing"));
    // the name is short, and an unknown or missing host is a terminal
    reset(); fake_ms = 1000; ui_project_set_host_caps("a","iterm",CABLE_CAP_S); scene_take();
    tap(1000,233,220); assert(!starts && scene_says("See it in iTerm2"));
    { static const char *const named[][2] = {{"kitty","See it in kitty"},{"wezterm","See it in WezTerm"},
                                             {"zellij","See it in Zellij"},{"rex","See it in Rex"},
                                             {"codex","See it in ChatGPT"},{"cmux","See it in cmux"},
                                             {"opencode","See it in opencode"}};
      for (unsigned i = 0; i < sizeof named / sizeof named[0]; i++) {
          reset(); fake_ms = 1000; ui_project_set_host_caps("a",named[i][0],CABLE_CAP_S); scene_take();
          tap(1000,233,220); assert(!starts && scene_says(named[i][1]));
      } }
    reset(); fake_ms = 1000; ui_project_set_host_caps("a","xterm",CABLE_CAP_S); scene_take();
    tap(1000,233,220); assert(!starts && scene_says("See it in Terminal"));
    reset(); fake_ms = 1000; ui_project_set_host_caps("a","",CABLE_CAP_S); scene_take();
    tap(1000,233,220); assert(!starts && scene_says("See it in Terminal"));
    // a turn.activity Waiting for you · Orca shows on the home face (no logic of its own: any activity text)
    reset(); fake_ms = 1200; ui_project_set_host_caps("a","orca",CABLE_CAP_S);
    ui_project_emit("a","","processing","",NULL);                                   // turn.started
    ui_project_emit("a","","activity","Waiting for you \xc2\xb7 Orca",NULL); scene_take();   // turn.activity
    assert(s.view==HOME && scene_says("Waiting for you \xc2\xb7 Orca"));
    portrait(dir,"caps-waiting-orca");
    // machine view shows the host line under the name
    reset(); fake_ms = 1000; ui_project_set_host_caps("a","orca",CABLE_CAP_S); scene_take();
    assert(!scene_says("Orca"));                                            // not on a window's list
    ui_fleet_set_view(true); scene_take(); assert(scene_says("Orca")); portrait(dir,"caps-machine-view");
    ui_project_set_host_caps("a","vscode",CABLE_CAP_S); scene_take(); assert(scene_says("VS Code"));
    ui_project_set_host_caps("a","claude",CABLE_CAP_S); scene_take(); assert(scene_says("Claude"));
    ui_project_set_host_caps("a","",CABLE_CAP_S); scene_take(); assert(scene_says("Terminal"));
    ui_fleet_set_view(false); scene_take(); assert(!scene_says("Terminal"));
    // ui_apps_replace holds the apps and the shown one; an empty list is still known. ui_apps_forget makes them unknown.
    { reset(); assert(!s.apps_known && !s.app_count);
      const cable_app_t rows[2] = {{"ghostty", "Ghostty", 3, 0}, {"vscode", "VS Code", 2, 1}};
      changes = 0; ui_apps_replace(rows, 2, "vscode");
      assert(changes && s.apps_known && s.app_count == 2 && !strcmp(s.app_shown, "vscode"));
      assert(!strcmp(s.apps[0].id, "ghostty") && !strcmp(s.apps[1].name, "VS Code") && s.apps[1].count == 2 && s.apps[1].waiting == 1);
      ui_apps_replace(rows, 0, ""); assert(s.apps_known && !s.app_count && !s.app_shown[0]);
      ui_apps_replace(rows, 2, "ghostty"); changes = 0; ui_apps_forget();
      assert(changes && !s.apps_known && !s.app_count && !s.app_shown[0]); }
    // the face's line is the shown app's name (the app in front, around zellij); a tap still says the nearest host
    { reset(); fake_ms = 1000; ui_project_set_host_caps("a","zellij",CABLE_CAP_S); ui_fleet_set_view(true);
      const cable_app_t rows[2] = {{"ghostty", "Ghostty", 3, 0}, {"vscode", "VS Code", 2, 1}};
      ui_apps_replace(rows, 2, "ghostty"); scene_take();
      assert(scene_says("Ghostty") && !scene_says("Zellij")); portrait(dir,"caps-machine-view-app");
      tap(1000,233,220); assert(!starts && scene_says("See it in Zellij"));
      // a shown app that is not in the list falls back to the host's name
      reset(); fake_ms = 1000; ui_project_set_host_caps("a","zellij",CABLE_CAP_S); ui_fleet_set_view(true);
      ui_apps_replace(rows, 2, "cursor"); scene_take(); assert(scene_says("Zellij") && !scene_says("Ghostty"));
      // without apps the line is the host's name, as before; with a window there is no line
      ui_apps_replace(rows, 2, "ghostty"); ui_apps_forget(); scene_take(); assert(scene_says("Zellij") && !scene_says("Ghostty"));
      ui_apps_replace(rows, 2, "ghostty"); ui_fleet_set_view(false); scene_take();
      assert(!scene_says("Ghostty") && !scene_says("Zellij")); }
    // an agent in an unknown terminal: the line is the name the daemon sent, and a tap says See it in Terminal
    { reset(); fake_ms = 1000; ui_project_set_host_caps("a","terminal",CABLE_CAP_S); ui_fleet_set_view(true);
      const cable_app_t rows[1] = {{"terminal", "Other", 1, 0}};
      ui_apps_replace(rows, 1, "terminal"); scene_take(); assert(scene_says("Other") && !scene_says("Terminal"));
      tap(1000,233,220); assert(!starts && scene_says("See it in Terminal")); }
    app_picker_checks(dir);
    apps_switch_checks(dir);
    // the resting face of an agent without V shows no voice invitation, on the plain face and the pet's relaxing one
    for (int pet = 0; pet < 2; pet++) {
        reset(); fake_ms = 1000; if (pet) strcpy(s.agents[0].engine, "claude");
        ui_project_set_host_caps("a","orca",CABLE_CAP_S|CABLE_CAP_A); scene_take();
        assert(!rest_invitations(40));
        // an agent with V or caps absent keeps today's invitation lines
        reset(); fake_ms = 1000; if (pet) strcpy(s.agents[0].engine, "claude");
        assert(rest_invitations(40) > 0);
        reset(); fake_ms = 1000; if (pet) strcpy(s.agents[0].engine, "claude");
        ui_project_set_host_caps("a","orca",CABLE_CAPS_ALL); scene_take();
        assert(rest_invitations(40) > 0);
    }
    // question screen hides [ say ] without V
    reset(); s.view=QUESTION; s.q.valid=s.q.supported=true; s.q.count=1; s.q.revision=1;
    strcpy(s.q.agent,"a"); strcpy(s.q.token,"token-a"); strcpy(s.q.name,"Research helper");
    strcpy(s.q.item[0].prompt,"Which one?"); s.q.item[0].count=2; s.q.item[0].can_text=true;
    strcpy(s.q.item[0].options[0],"This"); strcpy(s.q.item[0].options[1],"That");
    scene_take(); assert(action_enabled(A_QUESTION_SAY) && scene_says("[say]"));
    ui_project_set_host_caps("a","orca",CABLE_CAP_S|CABLE_CAP_A); scene_take();
    assert(!action_enabled(A_QUESTION_SAY) && !scene_says("[say]") && action_enabled(A_QUESTION_CHOICES));
    portrait(dir,"caps-question-no-say");
    // a question of an agent without A: the prompt and [ later ] only, and its answer actions do nothing
    for (int voice = 0; voice < 2; voice++) {
        reset(); s.view=QUESTION; s.q.valid=s.q.supported=true; s.q.count=1; s.q.revision=1;
        strcpy(s.q.agent,"a"); strcpy(s.q.token,"token-a"); strcpy(s.q.name,"Research helper");
        strcpy(s.q.item[0].prompt,"Bash: git push \xc2\xb7 answer in Orca"); s.q.item[0].count=1; s.q.item[0].can_text=voice;
        strcpy(s.q.item[0].options[0],"In Orca");
        ui_project_set_host_caps("a","orca",CABLE_CAP_S|(voice ? CABLE_CAP_V : 0)); scene_take();
        assert(scene_says("Bash: git push") && scene_says("[ later ]") && action_enabled(A_HOME));
        assert(!scene_says("[choices]") && !scene_says("[say]") && !scene_says("[next]") && !scene_says("[later]"));
        assert(!action_enabled(A_QUESTION_CHOICES) && !action_enabled(A_QUESTION_SAY) && !action_enabled(A_QUESTION_REVIEW));
        if (!voice) portrait(dir,"caps-question-no-answer");
        tap(2000,350,370); assert(s.view==QUESTION);                        // where [choices] was
        #define STALE(k) dispatch((action_t){.kind=(k),.revision=s.q.revision,.dy=s.q.index,.id="a"})
        STALE(A_QUESTION_CHOICES); assert(s.view==QUESTION);
        s.view=CHOICE; STALE(A_CHOICE); assert(!s.q.item[0].selected);
        s.q.item[0].selected=1; STALE(A_QUESTION_REVIEW); assert(s.view==CHOICE);
        strcpy(s.q.item[0].answer,"In Orca"); s.view=ANSWER_REVIEW; STALE(A_ANSWER);
        assert(!question_sends && !s.q.pending && s.view==ANSWER_REVIEW);
        STALE(A_QUESTION_BACK); assert(s.view==CHOICE);                      // back still leaves
        #undef STALE
    }
    // with every letter, and with no caps at all, the same question is as before
    for (int all = 0; all < 2; all++) {
        reset(); s.view=QUESTION; s.q.valid=s.q.supported=true; s.q.count=1; s.q.revision=1;
        strcpy(s.q.agent,"a"); strcpy(s.q.token,"token-a"); strcpy(s.q.name,"Research helper");
        strcpy(s.q.item[0].prompt,"Bash: git push \xc2\xb7 answer in Orca"); s.q.item[0].count=1;
        strcpy(s.q.item[0].options[0],"In Orca");
        if (all) ui_project_set_host_caps("a","orca",CABLE_CAPS_ALL);
        scene_take(); assert(scene_says("[choices]") && action_enabled(A_QUESTION_CHOICES));
        tap(2000,300,370); assert(s.view==CHOICE);
    }
    // a notice tap on an agent without F opens no window: the dial goes to its face, the recap still on it
    reset(); ui_project_set_host_caps("b","orca",CABLE_CAP_S|CABLE_CAP_V|CABLE_CAP_A);
    ui_project_emit("b","sess","summary","The build is ready.","The build is ready.");
    ui_notify_task_done("b","Agent B","M2","The build is ready.");
    ui_notif_open(); dispatch((action_t){.kind=A_NOTICE,.id="b"});
    assert(!desktop_opens && !s.opening_notice[0] && !notice_unread(NULL));
    assert(switches==1 && s.view==AGENT && !strcmp(active()->id,"b"));
    scene_take(); assert(result_visible());
    portrait(dir,"caps-notice-no-focus");
    // Controls: Stop current turn and Model are off for an agent without V, and a Stop already open stops nothing
    for (int voice = 1; voice >= 0; voice--) {
        reset(); s.agents[0].busy = true;
        ui_project_set_host_caps("a","orca",CABLE_CAP_S|CABLE_CAP_A|(voice ? CABLE_CAP_V : 0));
        view(SETTINGS); scene_take();
        assert(action_enabled(A_STOP) == voice && action_enabled(A_MODELS) == voice && action_enabled(A_INBOX));
        if (!voice) portrait(dir,"caps-controls-no-voice");
        COPY(s.stop_agent,"a"); view(STOP); dispatch((action_t){.kind=A_STOP_YES});
        assert(!strcmp(stopped_agent, voice ? "a" : ""));
    }
    // Hold opens one destination immediately; every direction of the opening contact is consumed.
    const int hold_ends[][2]={{233,220},{330,220},{130,220},{233,130},{233,320}};
    for(unsigned i=0;i<sizeof hold_ends/sizeof hold_ends[0];i++) {
        workspace_setup(); habitat_touch(true,233,220,1000); surface_tick(1650);
        assert(s.view==TABS && s.touch_cancelled && !starts); scene_take();
        habitat_touch(true,hold_ends[i][0],hold_ends[i][1],1700);
        habitat_touch(false,hold_ends[i][0],hold_ends[i][1],1800);
        assert(s.view==TABS && !starts && !moves && !tab_switches && ht_tab_carousel_index(&tab_carousel)==1);
    }
    scene_take(); portrait(dir,"hold-tabs");
    tap(2000,233,420); assert(s.view==HOME && !starts);
    // Legacy controls remain covered without a Controls entry in the picker.
    dispatch((action_t){.kind=A_SETTINGS}); scene_take(); portrait(dir,"controls");
    dispatch((action_t){.kind=A_SELECT_BEGIN});
    assert(s.view==SELECTION && !starts && selected_command.op==HT_SELECT_BEGIN);
    assert(ht_selection_reply(&selection,selection.request,"pick-test",true,1,"Which part should change?",1,false,NULL,1810));
    scene_take(); portrait(dir,"selection");
    habitat_touch(true,233,290,2100); habitat_touch(true,233,240,2160);
    habitat_touch(false,233,240,2210); assert(!starts && !moves && selection.pending);
    assert(selected_command.op==HT_SELECT_STEP && selected_command.delta==2);
    scene_take(); tap(2400,233,220); assert(!starts); // await the current highlight
    assert(ht_selection_reply(&selection,selection.request,"pick-test",true,2,"A highlighted paragraph",3,true,NULL,2500));
    scene_take(); portrait(dir,"selection-range");
    action_t to_carry=make_action((hit_t){.action=A_CARRY});
    to_carry.dy--; dispatch(to_carry); assert(!carry.pending && !carry_prepares);
    tap(2650,330,350); assert(carry.pending && carry_prepares==1 && !starts);
    tap(2800,233,220); assert(!starts); // no voice while the selected text is being frozen
    assert(ht_carry_reply(&carry,carry.id,carry.request,true,"Research helper","A highlighted paragraph",3,300000,NULL,3000));
    ht_selection_close(&selection); view(HOME); s.active=1; scene_take(); portrait(dir,"carry-home");
    tap(3400,233,220); assert(starts==1 && !strcmp(target,"b") && s.voice_carry && !strcmp(voice_context,carry.id));
    scene_take(); portrait(dir,"carry-listening");
    dispatch((action_t){.kind=A_VOICE_ABORT}); scene_take();
    // The Focus [ say ] control builds its voice the same way (make_action for A_VOICE): the carry goes with it too.
    dispatch(make_action((hit_t){.action=A_VOICE}));
    assert(starts==2 && !strcmp(target,"b") && s.voice_carry && !strcmp(voice_context,carry.id));
    dispatch((action_t){.kind=A_VOICE_ABORT}); scene_take();
    tap(4100,233,410); assert(!carry.active && carry_drops==1 && starts==2);
    reset(); view(SELECTION); ht_selection_open(&selection,"pick-test","a",1000,select_emit,NULL);
    assert(ht_selection_reply(&selection,selection.request,"pick-test",true,1,"A highlighted paragraph",3,true,NULL,1010));
    action_t selected_action=make_action((hit_t){.action=A_PET});
    assert(!strcmp(selected_action.text,"pick-test") && selected_action.dy==1);
    tap(2700,233,220); assert(starts==1 && s.view==VOICE && !strcmp(target,"a"));
    reset(); habitat_touch(true,233,220,1000); surface_tick(1650); habitat_touch_cancel();
    habitat_touch(false,233,220,1800); assert(s.view==TABS && !starts);
    reset(); habitat_touch(true,233,220,1000); surface_tick(1650); surface_tick(6000);
    habitat_touch(false,233,220,6100); assert(s.view==TABS && !starts); // resting hand never selects a tab
    reset(); habitat_touch(true,233,220,1000); habitat_touch(true,233,170,1100);
    surface_tick(1650); habitat_touch(false,233,170,1800);
    assert(s.view==HOME && !starts); // a drag can never become a hold
    reset(); habitat_touch(true,233,220,1000); habitat_touch(false,53,220,1700);
    assert(s.view!=TABS && switches==1 && !starts); // delayed final motion is classified before hold
    reset(); habitat_touch(true,233,220,1000); habitat_touch(true,233,80,1700);
    habitat_touch(false,233,80,1800); assert(s.view==HOME && moves && !starts);
    // A stroke around the bezel is an ORDINARY VERTICAL DRAG now. Rim scrolling is gone — it read a
    // turn around the annulus as a scroll wheel, and its `rim_candidate` flag survived
    // ht_scroll_cancel(), so after one bezel touch every footer tap was swallowed as motion.
    reset(); habitat_touch(true,433,233,2000); habitat_touch(true,418,310,2100);
    habitat_touch(true,374,374,2200); habitat_touch(true,310,418,2300);
    habitat_touch(false,233,433,2400); assert(travel && !switches && !starts);
    reset(); s.focus_face=true; s.agents[0].busy=true;
    strcpy(s.agents[0].tool,"Running firmware checks"); scene_take(); portrait(dir,"focus");
    tap(1000,233,220); assert(starts==1); // same voice muscle memory in both faces
    /*
     * THE FOCUS FACE'S MICROPHONE, across its whole target.
     *
     * The creature skins start speech by tapping the companion; Focus has none, so it draws a mic in
     * the footer and registers the rect itself. Every row of that rect has to answer — a button whose
     * top half works reads as a broken button, not as a small one.
     */
    // The Focus SKIN's home face, footer and all — the "focus" portrait above is the legacy
    // focus-face option on the default character, which draws no microphone.
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); scene_take(); portrait_focus(dir,"focus-skin");
    /*
     * THE DOORS on Focus (owner, 2026-10-01), laid out like the octopus: a tap on the curved name opens
     * the pane list, a hold on the face the tab list, and a tap anywhere else talks. There is no tab
     * pill and no microphone any more.
     */
    workspace_setup(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude");
    ui_project_emit(s.agents[0].id, "sess", "summary", "Flashed 0.0.91 to both dials and verified the image on each. All 44 host checks pass.",
                    "Flashed 0.0.91 to both dials and verified the image on each. All 44 host checks pass.");
    scene_take(); portrait_focus(dir,"focus-recap");
    assert(!action_enabled(A_TAB_LIST));
    tap(1000, 233, 30); assert(s.view == AGENTS && !starts);
    // The hold: on the recap, past 650 ms, and the tab list is open before the finger lifts.
    workspace_setup(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude");
    ui_project_emit(s.agents[0].id, "sess", "summary", "Retry queue shipped.", "Retry queue shipped.");
    scene_take();
    habitat_touch(true, 233, 300, 2000); habitat_touch(true, 233, 300, 2700);
    assert(s.view == TABS && !starts);
    habitat_touch(false, 233, 300, 2800); assert(s.view == TABS && !starts);
    // A tap ANYWHERE on the face below the name talks (owner, 2026-10-01): the recap, the mark, the
    // empty glass around them, and the bottom edge where the microphone used to be.
    {
        const int at[][2] = {{233, 110}, {233, 260}, {120, 300}, {346, 200}, {233, 360}, {233, 410}, {233, 440}};
        for (unsigned k = 0; k < sizeof at / sizeof at[0]; k++) {
            workspace_setup(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude");
            ui_project_emit(s.agents[0].id, "sess", "summary", "Retry queue shipped.", "Retry queue shipped.");
            scene_take(); tap(1000, at[k][0], at[k][1]); assert(starts == 1 && s.view == VOICE);
            assert(!strcmp(target, s.agents[0].id));   // to the agent on the face: none is dropped on glass
        }
    }
    // And on a face with nothing yet to say.
    workspace_setup(); ht_character_select(&character, HT_CHARACTER_FOCUS); scene_take();
    tap(1000, 233, 233); assert(starts == 1);
    /*
     * A THUMB, not an idealised tap: it drifts 10 px and stays down up to 600 ms, which
     * ht_gesture_end() calls no tap at all. On the Focus face it still talks. A contact that travels
     * 20 px up or down has scrolled the terminal, and belongs to the scroll.
     */
    for (int drift = 0; drift <= 10; drift += 5) for (int held = 120; held <= 600; held += 240) {
        workspace_setup(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude");
        ui_project_emit(s.agents[0].id, "sess", "summary", "Retry queue shipped.", "Retry queue shipped.");
        scene_take();
        habitat_touch(true, 233, 260, 1000);
        habitat_touch(true, 233 + drift / 2, 260 + drift, 1000 + held / 2);
        habitat_touch(false, 233 + drift / 2, 260 + drift, 1000 + held);
        assert(starts == 1 && s.view == VOICE && !strcmp(target, s.agents[0].id));
    }
    workspace_setup(); ht_character_select(&character, HT_CHARACTER_FOCUS); scene_take();
    habitat_touch(true, 233, 260, 1000); habitat_touch(true, 233, 300, 1100); habitat_touch(false, 233, 300, 1200);
    assert(!starts);   // 40 px is a drag, not a touch
    /*
     * ONLY A NEEDS YOU ROW HAS THE PILL (#4940). Standing on "a", its question arrives as a notice: it shows in the
     * recap's place, and no face has a pill for it, "b"'s neither. Its Needs you row has the pill on every face, its
     * own too, as the page's k/N counts it (Diego, 2026-12-03).
     */
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS);
    {
        cable_notif_t asked={.agent_id="a",.name="Research",.question=true,.summary="Which colour do you like?"};
        ui_notif_replace(&asked,1); scene_take();
        assert(s.view==HOME && s.active==0 && !action_enabled(A_INBOX) && !pill_count());
        s.active=1; scene_take(); assert(!action_enabled(A_INBOX) && !pill_count());
        ht_need_t row=need("0000000a","a","Which colour do you like?",false);
        ui_needs_replace(&row,1,1);
        for (int k=0;k<2;k++) { s.active=k; scene_take(); assert(action_enabled(A_INBOX) && pill_says("1")); }
    }
    // THE PETS (claude, codex): the face publishes when the pet next changes (s.pet_next_ms);
    // surface_tick asks for a redraw then and not before. Other things may ask on their own clocks,
    // so the same ticks are replayed for a Cursor agent (no pet) and the pet's requests are the difference.
    for (unsigned pe = 0; pe < ht_pet_count; pe++) {
        const char *pet_engine = ht_pets[pe].engine;
        unsigned seen[2][2]; uint32_t due = 0;
        for (int pass = 0; pass < 2; pass++) {
            reset(); ht_character_select(&character, HT_CHARACTER_FOCUS);
            strcpy(s.agents[0].engine, pass ? pet_engine : "cursor");
            fake_ms = 1200; scene_take();
            if (!pass) assert(!s.pet_next_ms);
            else { due = s.pet_next_ms; assert(due > 1200); }
            if (pass) { for (int k = 0; k < 2; k++) {
                s.pet_next_ms = due; changes = 0; surface_tick(k ? due : due - 1); seen[1][k] = changes; } }
        }
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "cursor");
        fake_ms = 1200; scene_take();
        for (int k = 0; k < 2; k++) { changes = 0; surface_tick(k ? due : due - 1); seen[0][k] = changes; }
        assert(seen[1][0] == seen[0][0] && seen[1][1] == seen[0][1] + 1);
        // A finger down pauses it, and so does the VOICE view.
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, pet_engine);
        fake_ms = 1200; scene_take(); assert(s.pet_next_ms == due);
        s.touch_down = true; changes = 0; surface_tick(due); assert(s.pet_next_ms == due);
        s.touch_down = false;
        s.view = HOME;
    }
    // THE WORKING TIMER: the elapsed text redraws when its displayed unit changes (elapsed.h) — each second
    // under an hour, each minute under a day — and not before. 0 = unknown (no start stamp): no deadline.
    {
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS);
        s.agents[0].busy = true; strcpy(s.agents[0].tool, "Running firmware checks");
        fake_ms = 1200; scene_take(); assert(!s.timer_at);                 // busy_ms = 0: unknown, nothing drawn
        s.agents[0].busy_ms = 1000; fake_ms = 1000 + 7500; scene_take();   // 7.5 s in: "0:07" until 8.0 s
        assert(s.timer_at == 1000 + 8000);
        surface_tick(1000 + 7999); assert(s.timer_at == 1000 + 8000);   // not due: still waiting
        changes = 0; surface_tick(1000 + 8000); assert(changes >= 1 && !s.timer_at);
        s.agents[0].busy_ms = 1000; fake_ms = 1000 + 3600000 + 90000 + 400;   // 1 h 1 m 30.4 s: "1h 1m" until 1 h 2 m
        scene_take(); assert(s.timer_at == 1000 + 3600000 + 120000);
        s.agents[0].busy = false; scene_take(); assert(!s.timer_at);
    }
    // THE WORKING SCENE (claude): a busy agent's face is the large cooking Clawd, which changes on its step
    // clock, so s.pet_next_ms is its next change and surface_tick redraws then and not before.
    {
        const ht_pet_scene_t *ws = ht_pets[0].working_scene;
        assert(!strcmp(ht_pets[0].engine, "claude") && ws);
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude");
        s.agents[0].busy = true; strcpy(s.agents[0].tool, "Running firmware checks");
        fake_ms = 1200; scene_take();
        // the next step that draws differently (the pan's still steps draw the same)
        unsigned now = 1201 / ws->step_ms, nx = now + 1;
        const ht_pet_overlay_t *o = ws->overlay;
        for (; nx < now + ws->steps; nx++) {
            unsigned a = nx % ws->steps, b = now % ws->steps;
            if (ws->loop[a] != ws->loop[b] || (ws->step_dy && ws->step_dy[a] != ws->step_dy[b]) ||
                (o && (o->loop[a] != o->loop[b] || o->at[a][0] != o->at[b][0] || o->at[a][1] != o->at[b][1]))) break;
        }
        uint32_t due = nx * ws->step_ms;
        assert(s.pet_next_ms == due);
        bool scene_run = false, lower_arc = false;
        for (int i = 0; i < scene.count; i++) {
            scene_run |= scene.runs[i].sprite.width == ws->w;
            lower_arc |= scene.runs[i].arc == 2 && !strncmp(scene.runs[i].text, "Running firmware", 16);
        }
        assert(scene_run && lower_arc);
        // Other clocks (the status shimmer) may ask too: replay the ticks for a Cursor agent, whose
        // face has no scene, and the scene's request is the difference.
        unsigned seen[2][2];
        for (int k = 0; k < 2; k++) { s.pet_next_ms = due; changes = 0; surface_tick(k ? due : due - 1); seen[1][k] = changes; }
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "cursor");
        s.agents[0].busy = true; strcpy(s.agents[0].tool, "Running firmware checks");
        fake_ms = 1200; scene_take(); assert(!s.pet_next_ms);
        for (int k = 0; k < 2; k++) { changes = 0; surface_tick(k ? due : due - 1); seen[0][k] = changes; }
        assert(seen[1][0] == seen[0][0] && seen[1][1] == seen[0][1] + 1);
        // THE BUILDER (owner, 2026-10-16): an odd draw as the scene starts showing plays it instead, for as long as the
        // scene shows — later draws do not move it — and the next showing (after the turn) draws again.
        const ht_pet_scene_t *bs = ht_pets[0].working_alt;
        assert(bs && bs->w != ws->w);
        #define SCENE_W(w_) ({ bool v_ = false; for (int i_ = 0; i_ < scene.count; i_++) v_ |= scene.runs[i_].sprite.cells && scene.runs[i_].sprite.width == (w_); v_; })
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude");
        s.agents[0].busy = true; strcpy(s.agents[0].tool, "Running firmware checks");
        fake_random = 123; fake_ms = 1200; scene_take(); assert(SCENE_W(bs->w) && !SCENE_W(ws->w));
        fake_random = 122;
        for (int k = 1; k <= 40; k++) { fake_ms = 1200 + 55u * k; scene_take(); assert(SCENE_W(bs->w) && !SCENE_W(ws->w)); }
        s.agents[0].busy = false; fake_ms += 55; scene_take(); assert(!SCENE_W(bs->w) && !SCENE_W(ws->w));
        s.agents[0].busy = true; fake_ms += 55; scene_take(); assert(SCENE_W(ws->w) && !SCENE_W(bs->w));
        #undef SCENE_W
    }
    // CODEX'S SCENES: the same three, on the same clocks. Working on the face (status on the lower arc),
    // listening and sending on VOICE by the recipient's engine (pane on the face is Claude), quiet holds them.
    {
        const ht_pet_t *xp = &ht_pets[1];
        assert(!strcmp(xp->engine, "codex") && xp->working_scene && xp->listening_scene && xp->sending_scene);
        const ht_pet_scene_t *ws = xp->working_scene, *ls = xp->listening_scene, *ss = xp->sending_scene;
        #define XRUN(sc) ({ bool v_ = false; for (int i_ = 0; i_ < scene.count; i_++) v_ |= scene.runs[i_].sprite.width == (sc)->w && scene.runs[i_].sprite.cells; v_; })
        #define XBARS() ({ int b_ = 0; for (int i_ = 0; i_ < scene.count; i_++) b_ += scene.runs[i_].font == &ht_wave && scene.runs[i_].text[0]; b_; })
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "codex");
        s.agents[0].busy = true; strcpy(s.agents[0].tool, "Running firmware checks");
        fake_ms = 1200; scene_take();
        uint32_t due = (1201 / ws->step_ms + 1) * ws->step_ms;
        assert(s.pet_next_ms == due && XRUN(ws));
        bool lower_arc = false;
        for (int i = 0; i < scene.count; i++) lower_arc |= scene.runs[i].arc == 2 && !strncmp(scene.runs[i].text, "Running firmware", 16);
        assert(lower_arc);
        changes = 0; s.pet_next_ms = due; surface_tick(due - 1); assert(s.pet_next_ms == due);
        surface_tick(due); assert(!s.pet_next_ms && changes >= 1);
        // Listening: pane is Claude, the voice goes to Codex: its scene, no bars, its 80 ms step.
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS);
        strcpy(s.agents[0].engine, "claude"); strcpy(s.agents[1].engine, "codex");
        fake_ms = 1200; dispatch((action_t){.kind = A_VOICE, .id = "b"}); scene_take();
        assert(s.view == VOICE && !strcmp(s.voice_engine, "codex") && XRUN(ls) && !XBARS());
        focus_only_inter();
        // Level 0 (no mic yet), at the rest of the "Listening" sweep: the word's first step of the next period (1365),
        // or the scene's own next frame, whichever is first. The word is on the lower arc, the bars are not drawn.
        due = s.pet_next_ms; assert(due > 1200 && due <= 1365);
        bool word = false;
        for (int i = 0; i < scene.count; i++) word |= scene.runs[i].arc == 2 && !strcmp(scene.runs[i].text, "Listening") && scene.runs[i].gained;
        assert(word);
        s.touch_down = true; changes = 0;
        surface_tick(due - 1); assert(s.pet_next_ms == due);
        surface_tick(due); assert(!s.pet_next_ms && changes >= 1);
        s.touch_down = false;
        fake_ms = 1200; s.quiet = true; scene_take(); assert(XRUN(ls) && !s.pet_next_ms); s.quiet = false;
        // Sending to Codex: the paper plane on its own 140 ms step; quiet holds it.
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude"); strcpy(s.agents[1].engine, "codex");
        fake_ms = 1200; dispatch((action_t){.kind = A_VOICE, .id = "b"}); s.voice_waiting = true; scene_take();
        assert(s.view == VOICE && !strcmp(s.voice_engine, "codex") && XRUN(ss) && !XBARS() && s.pet_next_ms);
        due = s.pet_next_ms; assert(due > 1200 && due <= 1201 + ss->step_ms * ss->steps);
        changes = 0; surface_tick(due - 1); assert(s.pet_next_ms == due);
        surface_tick(due); assert(!s.pet_next_ms && changes >= 1);
        fake_ms = 1200; s.quiet = true; scene_take(); assert(!s.pet_next_ms); s.quiet = false;
        #undef XRUN
        #undef XBARS
    }
    // THE WORKING SCENE and a Needs you row (#4940): the pet plays no alert over its working scene. The pill shows at 384
    // as on every other face, and with the pill on the lower edge the working line goes straight at 334, never the arc.
    {
        const ht_pet_scene_t *ws = ht_pets[0].working_scene;
        static const char *engines[3] = {"claude", "codex", "muse"};
        for (int e = 0; e < 3; e++) {
            const ht_pet_t *pet = NULL;
            for (unsigned i = 0; i < ht_pet_count; i++) if (!strcmp(ht_pets[i].engine, engines[e])) pet = &ht_pets[i];
            assert(pet && pet->alert_scene && pet->alert_scene->overlay);
            const ht_pet_scene_t *al = pet->alert_scene;
            reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, engines[e]);
            s.agents[0].busy = true; strcpy(s.agents[0].tool, "Running firmware checks");
            ht_need_t card=need("0000000b","b","Done?",false);
            ui_needs_replace(&card,1,1);
            for (uint32_t t = 2000; t < 2000 + (uint32_t)al->steps * al->step_ms + 3000; t += 500) {
                fake_ms = t; scene_take();
                bool pill = false, line = false;
                for (int i = 0; i < scene.count; i++) {
                    for (unsigned k = 0; k < al->steps; k++)
                        assert(scene.runs[i].sprite.cells != al->overlay->frames[al->overlay->loop[k]].cells);
                    assert(scene.runs[i].arc != 2);
                    if (scene.runs[i].box.h == HT_NEEDS_PILL_H) { pill = true; assert(scene.runs[i].y == HT_NEEDS_PILL_Y); }
                    if (scene.runs[i].font == &ht_lv_inter_30.base && !strncmp(scene.runs[i].text, "Running firm", 12)) { line = true; assert(scene.runs[i].y == 334); }
                }
                assert(pill && line && action_enabled(A_INBOX));
            }
        }
        ht_need_t card=need("0000000b","b","Done?",false);
        bool box = false, scene_run = false;
        // A recap or no scene (idle): the pill keeps 384.
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude");
        ui_needs_replace(&card,1,1); fake_ms = 1200; scene_take();
        box = false;
        for (int i = 0; i < scene.count; i++) if (scene.runs[i].box.h == HT_NEEDS_PILL_H) { box = true; assert(scene.runs[i].y == HT_NEEDS_PILL_Y); }
        assert(box && action_enabled(A_INBOX));
        s.agents[0].busy = true; strcpy(s.agents[0].tool, "Running firmware checks");
        // A footer control (carried text): the straight line at 334, no arc.
        carry.active = true; strcpy(carry.source, "x"); carry.rows = 2; fake_ms = 1300; scene_take();
        scene_run = false; bool line = false;
        for (int i = 0; i < scene.count; i++) {
            scene_run |= scene.runs[i].sprite.width == ws->w; assert(scene.runs[i].arc != 2);
            if (scene.runs[i].font == &ht_lv_inter_30.base && !strncmp(scene.runs[i].text, "Running firm", 12)) { line = true; assert(scene.runs[i].y == 334); }
        }
        assert(scene_run && line);
        carry.active = false;
        // Free bottom edge: the lower arc again, and no straight line.
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude");
        s.agents[0].busy = true; strcpy(s.agents[0].tool, "Running firmware checks"); fake_ms = 34000 + 1200; scene_take();
        bool arc = false;
        for (int i = 0; i < scene.count; i++) {
            if (scene.runs[i].arc == 2) { arc = true; assert(strlen(scene.runs[i].text) <= 26); }
            assert(scene.runs[i].font != &ht_lv_inter_30.base || !scene.runs[i].text[0]);
        }
        assert(arc);
        portrait_focus(dir,"focus-working");   // the Claude scene, its status on the lower arc
    }
    // THE LISTENING SCENE follows the recipient's engine, not the pane on the face, and has its own
    // schedule: the next 140 ms step, honoured on VOICE with the finger down (hold-to-talk); quiet holds it.
    {
        const ht_pet_scene_t *ls = ht_pets[0].listening_scene;
        assert(!strcmp(ht_pets[0].engine, "claude") && ls);
        #define VOICE_SCENE() ({ bool v_ = false; for (int i_ = 0; i_ < scene.count; i_++) v_ |= scene.runs[i_].sprite.width == ls->w && scene.runs[i_].sprite.cells; v_; })
        #define VOICE_BARS() ({ int b_ = 0; for (int i_ = 0; i_ < scene.count; i_++) b_ += scene.runs[i_].font == &ht_wave && scene.runs[i_].text[0]; b_; })
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS);
        strcpy(s.agents[0].engine, "codex"); strcpy(s.agents[1].engine, "claude");
        // Pane on the face is Codex, the voice goes to Claude: the scene.
        fake_ms = 1200; dispatch((action_t){.kind = A_VOICE, .id = "b"}); scene_take();
        assert(s.view == VOICE && !strcmp(s.voice_engine, "claude") && VOICE_SCENE() && !VOICE_BARS());
        portrait_focus(dir,"focus-voice-listening");   // the Listening word on the lower arc, the scene in the middle
        // The next step, or sooner: Claude's sound arcs glide on a 50 ms tick.
        uint32_t due = s.pet_next_ms;
        assert(due > 1200 && due <= (1201 / ls->step_ms + 1) * ls->step_ms);
        s.touch_down = true; changes = 0;
        surface_tick(due - 1); assert(s.pet_next_ms == due);
        surface_tick(due); assert(!s.pet_next_ms && changes >= 1);
        assert(habitat_next_wake_ms() >= 1);
        s.touch_down = false;
        // The wake honours it too: 1 ms from the step on VOICE, finger down or not.
        fake_ms = 1200; scene_take(); s.touch_down = true;
        fake_ms = due - 3; assert(habitat_next_wake_ms() <= 3); s.touch_down = false;
        // Quiet: still, no schedule.
        fake_ms = 1200; s.quiet = true; scene_take();
        assert(VOICE_SCENE() && !s.pet_next_ms);
        s.quiet = false;
        // Pane on the face is Claude, the voice goes to an engine without scenes (Cursor): the bars.
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS);
        strcpy(s.agents[0].engine, "claude"); strcpy(s.agents[1].engine, "cursor");
        fake_ms = 1200; dispatch((action_t){.kind = A_VOICE, .id = "b"}); scene_take();
        assert(s.view == VOICE && !strcmp(s.voice_engine, "cursor") && !VOICE_SCENE() && VOICE_BARS() == 7 && !s.pet_next_ms);
        portrait_focus(dir,"focus-voice-bars");
        // Find in output (no agent): the bars even though the pane is Claude.
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude");
        fake_ms = 1200; dispatch((action_t){.kind = A_VOICE, .id = "a", .value = 7}); scene_take();
        assert(s.view == VOICE && !s.voice_engine[0] && !VOICE_SCENE() && VOICE_BARS() == 7 && !s.pet_next_ms);
        // Sending to Claude: the post box scene animates on its own step; quiet holds it.
        const ht_pet_scene_t *ss = ht_pets[0].sending_scene;
        assert(ss);
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude");
        fake_ms = 1200; dispatch((action_t){.kind = A_VOICE, .id = "a"}); s.voice_waiting = true; scene_take();
        assert(s.view == VOICE && !strcmp(s.voice_engine, "claude") && !VOICE_BARS());
        bool post = false; for (int i = 0; i < scene.count; i++) post |= scene.runs[i].sprite.width == ss->w && scene.runs[i].sprite.cells;
        assert(post && s.pet_next_ms);
        portrait_focus(dir,"focus-voice-sending");
        due = s.pet_next_ms; assert(due > 1200 && due <= 1201 + ss->step_ms * ss->steps);
        changes = 0; surface_tick(due - 1); assert(s.pet_next_ms == due);
        surface_tick(due); assert(!s.pet_next_ms && changes >= 1);
        fake_ms = 1200; s.quiet = true; scene_take(); assert(!s.pet_next_ms); s.quiet = false;
        #undef VOICE_SCENE
        #undef VOICE_BARS
    }
    // THE FOCUS INBOX (design 2026-10-06; owner, 2026-10-06: four lines and arrows): the close pill, then the notices
    // paged like the tabs. A notice is a block centred on the glass — machine (Inter 25, muted), mark + name (Inter 25,
    // green), the message in the recap's Inter 30 on up to four lines — with a faint › on the side that has more, and
    // "1/2" at y 400. The page shown is the one read. A swipe pages (s.offset follows), a tap on an arrow's side pages back,
    // a tap on the page opens that agent, the cross goes back; the run count holds while the finger drags.
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude");
    {
        cable_notif_t rows[2]={{.agent_id="a",.name="Payments refactor",.machine="MacBook",
                                .summary="Shipped the retry queue, moved the parser tests to new fixtures and fixed the flaky upload check on CI so the nightly build is green again."},
                               {.agent_id="b",.name="Landing page",.machine="Studio Mac",.summary="Hero and pricing are in."}};
        ui_notif_replace(rows,2); ui_notif_open(); scene_take(); portrait_focus(dir,"focus-inbox");
        assert(s.view == INBOX && scene.background == BG);   // black, like the face
        assert(habitat_scene_receipt() == s.notice[0].display_revision);    // the page on the glass is the one read
        bool machine=false, name=false, right=false, left=false; int lines = 0, last = 0, name_y = -1, first_y = 999;
        for (int i = 0; i < scene.count; i++) {
            const ht_run_t *r = &scene.runs[i];
            if (!strcmp(r->text,"MacBook")) machine = r->font == &ht_lv_inter_25.base && r->fg == color(0x8a8a99) && abs(r->x + r->w/2 - 233) <= 1;
            if (!strcmp(r->text,"Payments refactor")) { name = r->font == &ht_lv_inter_25.base && r->fg == color(0x04fe08); name_y = r->y; }
            if (r->font == &ht_lv_inter_30.base && r->text[0]) {
                assert(r->fg == color(0xd6d6d2) && abs(r->x + r->w/2 - 233) <= 1 && r->x >= 60 && r->x + r->w <= 406);
                lines++; last = i; if (r->y < first_y) first_y = r->y;
            }
            right |= !strcmp(r->text,"\xe2\x80\xba") && r->x > 400;
            left |= !strcmp(r->text,"\xe2\x80\xb9");
            assert(!strstr(r->text,"Studio") && !strstr(r->text,"Landing"));   // no neighbour peeks in
        }
        assert(machine && name && right && !left && lines == 4 && name_y < first_y);
        assert(strstr(scene.runs[last].text, "..."));                         // the fourth line is cut
        int runs = scene.count;
        for (int d = -200; d <= 200; d += 40) {
            int keep = inbox_carousel.position; inbox_carousel.position = keep + d;
            ht_scene_t dragged; ht_scene_clear(&dragged, BG); s.hit_count = 0; render_list(&dragged);
            assert(dragged.count == runs);
            for (int i = 0; i < dragged.count; i++) { ht_rect_t b = ht_run_bounds(&dragged.runs[i]); assert(b.x >= 0 && b.x + b.w <= HT_WIDTH); }
            inbox_carousel.position = keep;
        }
        scene_take();
        habitat_touch(true,300,233,1000);
        for (int k=1;k<=5;k++) habitat_touch(true,300-k*12,233,1000+k*40);
        habitat_touch(false,240,233,1260);
        for (uint32_t t=1260;t<=1900;t+=16) surface_tick(t);
        scene_take();
        assert(s.view == INBOX && s.offset == 1 && !desktop_opens);
        bool two=false, back=false, more=false;
        for (int i = 0; i < scene.count; i++) {
            two |= !strcmp(scene.runs[i].text,"2/2");
            back |= !strcmp(scene.runs[i].text,"\xe2\x80\xb9") && scene.runs[i].x < 60;
            more |= !strcmp(scene.runs[i].text,"\xe2\x80\xba");
        }
        assert(two && back && !more);
        assert(habitat_scene_receipt() == s.notice[1].display_revision);   // and now the second one is read
        tap(2000, 20, 233);                                                         // the left arrow's side pages back
        for (uint32_t t=2100;t<=2600;t+=16) surface_tick(t);
        scene_take(); assert(s.view == INBOX && s.offset == 0 && !desktop_opens);
        tap(3000, 233, 233); assert(desktop_opens == 1 && !strcmp(opened_agent, "a"));   // a tap on the page opens it
        ui_notif_open(); scene_take(); tap(3500, 233, 32); assert(s.view == HOME);        // the cross goes back
    }
    // An open question on Focus: shown on the home face, in the recap's place, and nowhere else.
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); strcpy(s.agents[0].engine, "claude");
    {
        // The question on the face, and another agent's Needs you card so the pill is up — at the bottom, under
        // the question, where the microphone was.
        cable_notif_t asked[2]={{.question=true,.summary="Which database should the retry queue use?"},
                                {.agent_id="b",.name="Website",.summary="The site is deployed."}};
        COPY(asked[0].agent_id, s.agents[0].id); COPY(asked[0].name, s.agents[0].name);
        s.tab_count=1; COPY(s.tabs[0].id,"tab-0"); COPY(s.tabs[0].name,"Daily life"); COPY(s.selected_tab,"tab-0");
        ht_need_t card=need("0000000b","b","Ship the site?",false);
        ui_notif_replace(asked,2); ui_needs_replace(&card,1,1); scene_take(); portrait_focus(dir,"focus-question");
        assert(s.view == HOME && action_enabled(A_INBOX));
        int last_text = 0, pill_top = HT_HEIGHT;
        for (int i = 0; i < scene.count; i++) {
            const ht_run_t *r = &scene.runs[i];
            if (r->font == &ht_lv_inter_30.base && r->text[0]) last_text = r->y + r->font->height;
            if (r->box.h && r->box.fill == ht_rgb(HT_NEEDS_ORANGE) && r->y < pill_top) pill_top = r->y;
        }
        assert(last_text && pill_top < HT_HEIGHT && last_text <= pill_top);
        tap(3000, 233, 416); assert(s.view == NEEDS);
        ui_notif_replace(asked,2); s.view = HOME; scene_take();
        bool shown = false;
        for (int i = 0; i < scene.count; i++) if (strstr(scene.runs[i].text, "retry queue")) shown = true;
        assert(shown);
    }
    reset(); s.straight_title=true; scene_take(); portrait(dir,"straight-title");
    reset(); s.nap=true; scene_take(); portrait(dir,"asleep");
    reset(); s.pet_pose=3; scene_take(); portrait(dir,"done");
    reset(); s.pet_pose=1; scene_take(); portrait(dir,"booped");
    reset(); s.notice[0].question=true; s.notice_count=1; scene_take(); portrait(dir,"attention");
    tap(1000,233,375); assert(s.view==VOICE && starts==1);
    dispatch((action_t){.kind=A_VOICE_ABORT}); starts=0; scene_take();
    tap(2700,233,420); assert(s.view==VOICE && starts==1);   // no Needs you row: no pill, the face's own voice
    reset(); visit.available=true; scene_take(); portrait(dir,"return");
    tap(1000,233,409); assert(returns==1 && !starts); visit.available=false;
    reset(); COPY(s.agents[0].name,"A very long recipient name that still needs to be readable on a tiny circular display");
    scene_take(); portrait(dir,"long-name");
    reset(); ht_form_open(&form,"form-test",100,form_emit,NULL);
    ht_form_page_t page={.active=true,.enabled=true,.revision=1,.position=4,.total=4,
        .title="New Harness",.label="New Harness",.action="start",.previous="Options",
        .detail="Claude Code\nM2:~/code/harness"};
    ht_form_reply(&form,"form-test",form.request,true,&page,101); s.view=FORM; scene_take();
    portrait(dir,"new-harness");
    tap(1000,290,375); assert(form_actions==2 && form_command.op==HT_FORM_ACTIVATE && !starts);
    page.revision++; ht_form_reply(&form,"form-test",form.request,true,&page,1090); scene_take();
    tap(1200,290,375); assert(form_actions==2); // a double tap cannot launch twice
    tap(1700,290,375); assert(form_actions==3 && !starts);
    ht_form_reply(&form,"form-test",form.request,true,&page,1800); scene_take();
    int before=form_actions;
    habitat_touch(true,233,260,2500); habitat_touch(true,234,180,2590); habitat_touch(false,234,180,2660);
    assert(form_actions==before+1 && form_command.op==HT_FORM_MOVE && !starts && !switches);
    page.revision++; ht_form_reply(&form,"form-test",form.request,true,&page,2700); scene_take();
    habitat_touch(true,120,233,3100); habitat_touch(true,280,234,3190); habitat_touch(false,280,234,3260);
    assert(form_command.op==HT_FORM_BACK && !starts && !switches);
    page.revision++; strcpy(page.error,"Choices changed. Try again.");
    ht_form_reply(&form,"form-test",form.request,false,&page,3300); scene_take(); portrait(dir,"new-harness-stale");
    page.can_query=true; strcpy(page.title,"Project"); strcpy(page.label,"harness");
    strcpy(page.query,"harness"); strcpy(page.action,"choose"); page.error[0]=0;
    form.page=page; form.pending=false; scene_take(); portrait(dir,"spoken-project");
    int speech_before=starts;
    habitat_touch(true,220,390,4000); habitat_touch(true,220,300,4090); habitat_touch(false,220,300,4160);
    assert(starts==speech_before); // a drag starting on Say is still only movement
    page.revision++; ht_form_reply(&form,"form-test",form.request,true,&page,4200); scene_take();
    tap(5000,220,391); assert(starts==speech_before+1);
    tap(5200,220,391); assert(starts==speech_before+1); // rapid duplicate cannot open twice
    reset(); strcpy(form.id,"find-test"); s.view=FORM;
    form.page=(ht_form_page_t){.active=true,.enabled=true,.can_query=true,.revision=1,
        .position=1,.total=2,.title="Find Harness",.label="Fix login screen",
        .detail="Codex / M2\nopenharness",.query="login",.next="Login flow tests",.action="open"};
    scene_take(); portrait(dir,"find-named");
    reset(); s.view=QUESTION; s.q.valid=s.q.supported=true; s.q.count=1; s.q.revision=1;
    strcpy(s.q.agent,"a"); strcpy(s.q.token,"token-a"); strcpy(s.q.name,"Research helper");
    strcpy(s.q.item[0].prompt,"One\nTwo\nThree\nFour\nFive\nSix\nSeven\nEight");
    s.q.item[0].count=3;
    strcpy(s.q.item[0].options[0],"This file"); strcpy(s.q.item[0].options[1],"Whole project"); strcpy(s.q.item[0].options[2],"Leave it");
    scene_take(); habitat_touch(true,233,270,1000); habitat_touch(true,233,150,1100); habitat_touch(false,233,150,1180);
    assert(s.offset==3 && !starts && !question_sends && !s.q.item[0].selected);
    scene_take(); tap(2000,300,370); assert(s.view==CHOICE);
    scene_take(); habitat_touch(true,233,240,2500); habitat_touch(true,233,195,2580); habitat_touch(false,233,195,2650);
    assert(s.q.choice==1 && !s.q.item[0].selected && !question_sends);
    scene_take(); tap(3000,233,320); assert(s.q.item[0].selected==2);
    scene_take(); tap(4000,305,393); assert(s.view==ANSWER_REVIEW && !question_sends);
    scene_take(); tap(4150,305,393); assert(!question_sends); // Rapid second tap cannot skip review.
    scene_take(); tap(4800,305,393); assert(question_sends==1 && s.q.pending && !starts);
    strcpy(s.agents[0].name,"Research helper");
    s.q.pending=false;s.q.item[0].selected=0;s.q.item[0].can_text=true;question_sends=0;view(QUESTION);scene_take();
    habitat_touch(true,223,350,6000);habitat_touch(true,223,280,6100);habitat_touch(false,223,280,6180);
    assert(!starts && !question_sends); // Drag beginning on Say still reads.
    scene_take();tap(7000,223,350);assert(starts==1 && s.view==VOICE && s.voice_return==QUESTION);
    assert(!strcmp(target,"a") && !strcmp(voice_context,"token-a"));scene_take();portrait(dir,"question-listening");
    tap(7140,233,220);assert(!stops); // Say's second tap cannot instantly end the new capture.
    tap(7800,233,220);assert(stops==1 && !question_sends);
    s.voice_open=false;strcpy(s.q.item[0].draft,"reviewed-draft");
    strcpy(s.q.item[0].answer,"Keep the public API. Only change the parser.");view(ANSWER_REVIEW);
    ht_gesture_guard(&gesture,9000);scene_take();tap(9050,330,350);assert(!question_sends);
    scene_take();tap(9600,330,350);assert(question_sends==1);

    reset(); tap(1000,233,220); scene_take();
    habitat_touch(true,233,220,2000); surface_tick(2675); assert(s.voice_review_preview); scene_take(); portrait(dir,"voice-review-hold");
    habitat_touch(false,233,220,2750); assert(stops==1 && reviews==1);
    reset(); tap(1000,233,220); scene_take();
    habitat_touch(true,233,220,2000); habitat_touch(true,233,195,2050); surface_tick(2700);
    assert(!s.voice_review_preview); habitat_touch(false,233,220,2800); assert(!stops && !reviews);
    reset(); tap(1000,233,220); scene_take();
    habitat_touch(true,233,220,2000); surface_tick(4000); habitat_touch(false,233,220,4100);
    assert(!stops && !reviews); // Resting a hand is not review.
    reset(); s.view=DRAFT;
    ht_draft_page_t draft_page={.active=true,.revision=1,.can_send=true,.id="draft-one",.agent="a",.name="Parser helper",
        .text="Keep the public API.\n\nOnly change the parser.\nPreserve existing tests.\nAdd Unicode coverage.\nDo not rename exports.\nKeep async behavior.\nKeep all exported types.",.position=1,.total=2};
    ht_draft_open(&draft,&draft_page,draft_emit,NULL);scene_take();portrait(dir,"voice-draft");
    ht_gesture_guard(&gesture,1000);tap(1100,300,389);assert(!draft_actions); // Fast second tap cannot Send.
    scene_take();habitat_touch(true,233,250,2000);habitat_touch(true,233,170,2080);habitat_touch(false,233,170,2160);
    assert(!starts && s.offset==2 && !draft_actions);scene_take();
    scene_take();
    habitat_touch(true,233,280,3200); habitat_touch(true,233,60,3260); habitat_touch(false,233,60,3340);
    assert(draft_actions==1 && draft_command.op==HT_DRAFT_MOVE && !starts);
    draft_page.revision=2;draft_page.position=2;strcpy(draft_page.text,"And keep the documentation up to date.");
    ht_draft_reply(&draft,draft_page.id,draft.request,true,&draft_page);scene_take();tap(4000,233,220);
    assert(starts==1 && s.voice_return==DRAFT && !strcmp(voice_context,"draft-one"));
    s.voice_open=recording=false;view(DRAFT);scene_take();
    habitat_touch(true,233,220,5000);habitat_touch(false,233,220,5750);scene_take();
    assert(s.view==DRAFT_OPTIONS && starts==1);portrait(dir,"voice-draft-options");
    tap(6400,200,330);assert(s.view==DRAFT);scene_take();tap(7200,305,389);
    assert(draft.pending && draft_command.op==HT_DRAFT_SEND && draft_actions==2);
    reset(); view(SELECTION); ht_selection_open(&selection,"pick-test","a",1000,select_emit,NULL);
    assert(ht_selection_reply(&selection,selection.request,"pick-test",true,1,"A remembered phrase",1,false,NULL,1010));
    scene_take(); tap(1600,110,362); assert(starts==1 && s.voice_search && !strcmp(voice_context,"pick-test"));
    scene_take(); portrait(dir,"search-listening");
    tap(2300,233,220); assert(stops==1 && !reviews);
    s.voice_open=recording=false; view(SELECTION);
    assert(ht_selection_found(&selection,"pick-test","a",2,"ERROR: connection refused. Retrying in five seconds.",2,"connection refused",2,7));
    scene_take(); portrait(dir,"output-search");
    habitat_touch(true,233,290,3000); habitat_touch(true,233,230,3060); habitat_touch(false,233,230,3120);
    assert(selected_command.op==HT_SELECT_MATCH && selected_command.delta==1 && starts==1 && !moves);
    assert(ht_selection_reply_search(&selection,selection.request,"pick-test",true,3,"connection refused again",1,false,NULL,"connection refused",3,7,3200));
    scene_take(); tap(3700,233,220); assert(starts==2 && !s.voice_search); // matched passage becomes ordinary quoted speech
    s.voice_open=recording=false; view(SELECTION);
    assert(ht_selection_found(&selection,"pick-test","a",4,"",0,"missing phrase",0,0));
    scene_take(); portrait(dir,"output-search-empty");
    tap(4400,233,220); assert(starts==2); // Nothing to quote.
    tap(5100,233,362); assert(starts==3 && s.voice_search); // Search remains usable.
    // Pane navigation remains available from the home caption.
    reset(); tap(1000,233,41); assert(s.view==AGENTS && !starts && !moves);
    scene_take(); portrait(dir,"panes");
    // FOCUS'S PANES (design 2026-10-06): paged like the tabs. The pane on the face is the chosen page, Inter 44 green,
    // "claude - Harness" on two balanced lines ("claude -" / "Harness"), the next one peeking in Inter 28; "PANES" on
    // top, a green Done at the foot. A swipe browses and changes nothing; Done opens the chosen pane; no close pill.
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); s.count=3; s.active=0;
    {
        const char *names[3]={"claude - Harness","Energy","Opencode"};
        for(int i=0;i<3;i++) { snprintf(s.agents[i].id,sizeof s.agents[i].id,"pane-%d",i); COPY(s.agents[i].name,names[i]); }
        dispatch((action_t){.kind=A_AGENTS}); scene_take(); portrait_focus(dir,"focus-panes");
        int big=0, small=0; bool done=false;
        for(int i=0;i<scene.count;i++) {
            const ht_run_t *r=&scene.runs[i];
            if (r->font==&ht_lv_inter_44.base && r->text[0]) {
                big++; assert(r->fg==color(HT_THEME_VOICE) && !strcmp(r->text, big==1 ? "claude -" : "Harness"));
                assert(abs(r->x + r->w / 2 - 233) <= 1 && r->y == (big==1 ? 181 : 233) + (52 - ht_lv_inter_44.base.height) / 2);
            }
            if (r->font==&ht_lv_inter_28.base && r->text[0]) { small++; assert(r->x >= 393 && r->fg != color(0x6a6962)); }
            done |= !strcmp(r->text,HT_DONE) && r->y==400 && r->fg==color(HT_THEME_VOICE);
        }
        assert(big==2 && small>=1 && done);
        // The header: "PANES" a letter to a run in Inter 20, grey, spaced 2 at y 62.
        {
            const char *letters = "PANES"; int at = -1, found = 0;
            for(int i=0;i<scene.count;i++) if (scene.runs[i].y == 62 && scene.runs[i].text[0] && !scene.runs[i].text[1]) {
                assert(scene.runs[i].font == &ht_lv_inter_20.base && scene.runs[i].fg == color(0x4c4c4c));
                assert(scene.runs[i].text[0] == letters[found]);
                if (found) assert(scene.runs[i].x == at);
                at = scene.runs[i].x + scene.runs[i].w + 2; found++;
            }
            assert(found == 5);
        }
        int runs = scene.count;
        // A swipe to the left: the next page, and nothing switched.
        habitat_touch(true,300,233,1000);
        for (int k=1;k<=5;k++) habitat_touch(true,300-k*12,233,1000+k*40);
        habitat_touch(false,240,233,1260);
        for (uint32_t t=1200;t<=1800;t+=16) surface_tick(t);
        scene_take();
        assert(ht_tab_carousel_index(&pane_carousel)==1 && !switches && s.view==AGENTS && scene.count==runs);
        bool energy=false;
        for(int i=0;i<scene.count;i++) energy |= scene.runs[i].font==&ht_lv_inter_44.base && !strcmp(scene.runs[i].text,"Energy");
        assert(energy);
        tap(2500,233,420); assert(switches==1 && s.view==AGENT && s.active==1);   // Done opens it
        dispatch((action_t){.kind=A_AGENTS}); scene_take();
        assert(ht_tab_carousel_index(&pane_carousel)==1);                       // and the pages open on it next time
        for (int i = 0; i < scene.count; i++) assert(strcmp(scene.runs[i].text, HT_LV_CROSS));   // no close pill
        switches=0;
        tap(4500,233,233); assert(switches==1 && s.view==AGENT && s.active==1);   // a tap on the name opens it, as Done does
        // The run count holds while the finger drags, and nothing leaves the glass.
        dispatch((action_t){.kind=A_AGENTS}); scene_take(); runs = scene.count;
        for (int d = -200; d <= 200; d += 40) {
            int keep = pane_carousel.position; pane_carousel.position = keep + d;
            ht_scene_t dragged; ht_scene_clear(&dragged, BG); s.hit_count = 0; render_agents(&dragged);
            assert(dragged.count == runs);
            for (int i = 0; i < dragged.count; i++) { ht_rect_t r = ht_run_bounds(&dragged.runs[i]); assert(r.x >= 0 && r.x + r.w <= HT_WIDTH); }
            pane_carousel.position = keep;
        }
    }
    // A long Vietnamese name: two balanced lines, each cut to 300 px with "…".
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); s.count=2; s.active=0;
    {
        COPY(s.agents[0].id,"p0"); COPY(s.agents[0].name,"Tri\xe1\xbb\x83n khai firmware m\xe1\xbb\x9bi nh\xe1\xba\xa5t cho m\xe1\xbb\x8di thi\xe1\xba\xbft b\xe1\xbb\x8b");
        COPY(s.agents[1].id,"p1"); COPY(s.agents[1].name,"Nguy\xe1\xbb\x85n V\xc4\x83n \xe1\xba\xbe");
        dispatch((action_t){.kind=A_AGENTS}); scene_take(); portrait_focus(dir,"focus-panes-vietnamese");
        int seen=0; bool cut=false;
        for(int i=0;i<scene.count;i++) if (scene.runs[i].font == &ht_lv_inter_44.base && scene.runs[i].text[0]) {
            seen++; assert(scene.runs[i].w <= 300 && ht_measure(scene.runs[i].font, scene.runs[i].text) == scene.runs[i].w);
            size_t n=strlen(scene.runs[i].text); cut |= n>3 && !strcmp(scene.runs[i].text+n-3,"\xe2\x80\xa6");
        }
        assert(seen==2 && cut);
        bool whole=false;
        for(int i=0;i<scene.count;i++) whole |= scene.runs[i].font == &ht_lv_inter_44.base && !strcmp(scene.runs[i].text,"Tri\xe1\xbb\x83n khai");
        assert(whole);
    }
    // The empty page (design 2026-10-06): "No panes in / this tab." on two Inter 44 lines centred on the glass, the header
    // as ever, "Choose a tab" in Inter 28 on a 260 x 64 pill at (103, 333) that opens the tabs; loading on one line,
    // the run count unchanged.
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); s.count=0; s.connected=true;
    {
        view(AGENTS); scene_take(); portrait_focus(dir,"focus-panes-empty");
        int lines=0; bool pill=false, box=false, header=false;
        for(int i=0;i<scene.count;i++) {
            const ht_run_t *r=&scene.runs[i];
            if(!strcmp(r->text,"No panes in")) { lines++; assert(r->font==&ht_lv_inter_44.base && r->y==181+(52-ht_lv_inter_44.base.height)/2); }
            if(!strcmp(r->text,"this tab.")) { lines++; assert(r->font==&ht_lv_inter_44.base && r->y==233+(52-ht_lv_inter_44.base.height)/2); }
            if(!strcmp(r->text,"Choose a tab")) pill = r->font == &ht_lv_inter_28.base && abs(r->x + r->w / 2 - 233) <= 1;
            if(r->box.h==64) box = r->x==103 && r->y==333 && r->w==260 && r->box.radius==32 && r->box.fill==color(0x171718) && r->box.border==color(0x3a3f4b);
            if(!strcmp(r->text,"P") && r->y == 62) header = r->font == &ht_lv_inter_20.base;
        }
        assert(lines==2 && pill && box && header);
        int runs=scene.count;
        tap(1000, 233, 365); assert(s.view==TABS);
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); s.count=0; s.loading=true; view(AGENTS); scene_take();
        bool loading=false;
        for(int i=0;i<scene.count;i++) loading |= !strcmp(scene.runs[i].text,"Loading...") && scene.runs[i].y==207+(52-ht_lv_inter_44.base.height)/2;
        assert(loading && scene.count==runs);
    }
    // Nine panes: the pages open on the pane on the face ("Pane 5" on two lines), neighbours on both sides.
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); s.count=9; s.active=5;
    {
        for(int i=0;i<9;i++) { snprintf(s.agents[i].id,sizeof s.agents[i].id,"pane-%d",i); snprintf(s.agents[i].name,sizeof s.agents[i].name,"Pane %d",i); }
        dispatch((action_t){.kind=A_AGENTS}); scene_take();
        int big=0, left=0, right=0;
        for(int i=0;i<scene.count;i++) { const ht_run_t *r=&scene.runs[i];
            if (r->font==&ht_lv_inter_44.base && r->text[0]) { big++; assert(!strcmp(r->text, big==1 ? "Pane" : "5")); }
            if (r->font==&ht_lv_inter_28.base && r->text[0]) { if (r->x < 233) left++; else right++; } }
        assert(big==2 && left>=1 && right>=1);
        portrait_focus(dir,"focus-panes-scrolled");
    }
    // And its tabs: the same carousel, the tab you are in green.
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS);
    s.tab_count=3; COPY(s.tabs[0].id,"t0"); COPY(s.tabs[0].name,"Harness repo"); COPY(s.tabs[1].id,"t1"); COPY(s.tabs[1].name,"Doi");
    COPY(s.tabs[2].id,"t2"); COPY(s.tabs[2].name,"Research"); COPY(s.selected_tab,"t0");
    dispatch((action_t){.kind=A_TABS}); scene_take(); portrait_focus(dir,"focus-tabs");
    {
        bool green=false;
        // (design 2026-10-06: the chosen tab in Inter 44, green; a two-word name on two balanced lines)
        for(int i=0;i<scene.count;i++) if(strstr(scene.runs[i].text,"Harness") && scene.runs[i].fg==color(HT_THEME_VOICE) &&
                                          scene.runs[i].font==&ht_lv_inter_44.base) green=true;
        assert(green);
        bool title=false, arrow=false, done=false;
        for(int i=0;i<scene.count;i++) { title |= !strcmp(scene.runs[i].text,"T") && scene.runs[i].y==62;
                                         arrow |= !strcmp(scene.runs[i].text,"\xe2\x86\x90");
                                         done |= !strcmp(scene.runs[i].text,HT_DONE) && scene.runs[i].y==400; }
        assert(title && !arrow && done && action_enabled(A_TAB_DONE) && !action_enabled(A_HOME));
        // The chosen "Harness repo" on two balanced lines of Inter 44 (52 px apart, centred on 233); the next tab, "Doi",
        // in Inter 28 a letter to a run, each darker than #6a6962 and darker still toward the edge; the close pill
        // is gone; the run count holds while the finger drags the pages.
        int big_lines = 0, last_x = -1; uint16_t last_ink = 0xffff; bool darker = true;
        for(int i=0;i<scene.count;i++) {
            const ht_run_t *r=&scene.runs[i];
            if (r->font==&ht_lv_inter_44.base && r->text[0]) {
                big_lines++;
                assert(!strcmp(r->text, big_lines == 1 ? "Harness" : "repo") && r->y == (big_lines == 1 ? 181 : 233) + (52 - ht_lv_inter_44.base.height) / 2);
            }
            if (r->font==&ht_lv_inter_28.base && r->text[0]) {
                uint16_t c = r->fg;
                assert(((c >> 5) & 63) < ((color(0x6a6962) >> 5) & 63));
                if (last_x >= 0 && r->x > last_x) darker &= ((c >> 5) & 63) <= ((last_ink >> 5) & 63);
                last_x = r->x; last_ink = c;
            }
        }
        assert(big_lines == 2 && last_x >= 0 && darker);
        int closes = 0;
        for (int i = 0; i < s.hit_count; i++) closes += s.hits[i].action == A_TAB_DONE && s.hits[i].rect.y == 0;
        for (int i = 0; i < scene.count; i++) assert(strcmp(scene.runs[i].text, HT_LV_CROSS));
        assert(closes == 0);                                                   // no close pill (owner, 2026-10-06)
        int runs = scene.count;
        for (int d = -200; d <= 200; d += 40) {
            int keep = tab_carousel.position; tab_carousel.position = keep + d;
            ht_scene_t dragged; ht_scene_clear(&dragged, BG); s.hit_count = 0; render_tabs(&dragged);
            assert(dragged.count == runs);
            for (int i = 0; i < dragged.count; i++) { ht_rect_t b = ht_run_bounds(&dragged.runs[i]);
                assert(b.x >= 0 && b.x + b.w <= HT_WIDTH); }
            tab_carousel.position = keep;
        }
        scene_take();
        tap(3000,233,420); assert(s.view==HOME);
        dispatch((action_t){.kind=A_TABS}); scene_take();
        tap(4000,233,233); assert(s.view==HOME);                  // a tap on the chosen name is the check too
    }
    // The Focus states that say something plain: connecting (the wordmark) and a tab list with no tabs.
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); s.connected = false; scene_take();
    {
        bool brand = false;
        for (int i = 0; i < scene.count; i++) brand |= !strcmp(scene.runs[i].text, "Harness") && scene.runs[i].font == &ht_lv_inter_bold_48.base;
        assert(brand);
    }
    portrait_focus(dir,"focus-connecting");
    reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); s.tab_count = 0; s.selected_tab[0] = 0;
    dispatch((action_t){.kind=A_TABS}); scene_take();
    {
        bool none = false;
        for (int i = 0; i < scene.count; i++) none |= !strcmp(scene.runs[i].text, "No tabs yet.") && scene.runs[i].font == &ht_lv_inter_30.base;
        assert(none);
    }
    portrait_focus(dir,"focus-empty-tabs");
    // EVERY PAGE THE FOCUS SKIN CAN SHOW IS INTER (owner, 2026-10-02: "all pages, one font"): the question, its
    // choices and the answer review, the controls list, the empty inbox, the machines list, the workspace preview,
    // the form, the selection pages and the draft. Each is scanned for a face that is not Inter, for ink outside
    // r 230, and for a bracket control drawn outside its own hit rect; the mono skins' pages are byte-for-byte the
    // goldens above.
    {
        // Wrapping: whole words at the width, a word wider than the line cut at a letter, every line within it.
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS);
        {
            const ht_font_t *body = &ht_lv_inter_25.base;
            const char *words = "The quick brown fox jumps over the lazy dog and keeps running through the whole afternoon without stopping";
            const char *p = words; int lines = 0;
            while (*p) { const char *e = focus_take(&p, body, 200); assert(ht_measure(body, "x") > 0 && e > p - strlen(p) - 200); lines++; }
            assert(lines == focus_rows(words, body, 200) && lines >= 5);
            const char *wide = "Supercalifragilisticexpialidocious_and_longer_still_than_any_line_could_hold";
            assert(focus_rows(wide, body, 120) >= 4);
            ht_scene_clear(&scene, BG);
            assert(ui_wrap(&scene, 59, 146, 348, 3, 0, UI_FONT, FG, words) == focus_rows(words, body, 348));
            assert(scene.count == 3);
            for (int i = 0; i < scene.count; i++) assert(scene.runs[i].font == body && ht_measure(body, scene.runs[i].text) <= 348);
            ht_scene_clear(&scene, BG); ui_wrap(&scene, 59, 146, 348, 3, 0, UI_FONT, FG, "short"); assert(scene.count == 3);   // run count is constant
            assert(ui_can_display("Thêm phần kiểm tra \xe2\x80\xa6 \xe2\x9c\x93", UI_FONT, 348, 8));
            assert(!ui_can_display("emoji \xf0\x9f\x90\x88", UI_FONT, 348, 8) && !ui_can_display("arrow \xe2\x86\x92", UI_FONT, 348, 8));
            assert(!ui_can_display(words, UI_FONT, 200, 2) && ui_can_display(words, UI_FONT, 200, 9));
        }
        // The question: the long prompt that scrolls, a short one, loading, the error, and a second option page.
        #define FOCUS_QUESTION() do { reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); \
            s.view=QUESTION; s.q.valid=s.q.supported=true; s.q.count=1; s.q.revision=1; strcpy(s.q.agent,"a"); \
            strcpy(s.q.token,"token-a"); strcpy(s.q.name,"Research helper"); \
            strcpy(s.q.item[0].prompt,"Which database should the retry queue use? It must survive a restart, stay quick under load, and be easy to back up on a laptop."); \
            s.q.item[0].count=3; strcpy(s.q.item[0].options[0],"This file only"); \
            strcpy(s.q.item[0].options[1],"Thêm phần kiểm tra cho toàn bộ dự án"); strcpy(s.q.item[0].options[2],"Leave it as it is"); } while (0)
        FOCUS_QUESTION(); s.q.item[0].can_text = true; FOCUS_PAGE("lit-question");
        assert(action_enabled(A_QUESTION_SAY) && action_enabled(A_QUESTION_CHOICES));
        FOCUS_QUESTION(); strcpy(s.q.item[0].prompt, "Ship it?"); FOCUS_PAGE("lit-question-short");
        FOCUS_QUESTION(); s.q.item[0].can_text = true; snprintf(s.q.speech_error,sizeof s.q.speech_error,"%s","Cannot show that answer. Say it again."); FOCUS_PAGE("lit-question-error");
        FOCUS_QUESTION(); s.q.loading = true; FOCUS_PAGE("lit-question-loading");
        FOCUS_QUESTION(); s.q.error[0]='N'; s.q.error[1]=0; snprintf(s.q.error,sizeof s.q.error,"%s","The desktop could not read this question."); FOCUS_PAGE("lit-question-failed");
        FOCUS_QUESTION(); s.q.supported = false; FOCUS_PAGE("lit-question-unsupported");
        FOCUS_QUESTION(); s.view = CHOICE; s.q.choice = 1; FOCUS_PAGE("lit-choices");
        FOCUS_QUESTION(); s.view = CHOICE; s.q.choice = 1; s.q.item[0].selected = 2; FOCUS_PAGE("lit-choices-selected");
        FOCUS_QUESTION(); s.view = ANSWER_REVIEW; strcpy(s.q.item[0].answer, "Keep the public API. Only change the parser, and preserve the existing tests."); s.q.item[0].selected = 1;
        FOCUS_PAGE("lit-answer-review");
        FOCUS_QUESTION(); s.view = ANSWER_REVIEW; s.q.item[0].can_text = true; strcpy(s.q.item[0].draft, "d"); strcpy(s.q.item[0].answer, "Yes, ship it today."); FOCUS_PAGE("lit-answer-draft");
        FOCUS_QUESTION(); s.view = ANSWER_REVIEW; strcpy(s.q.item[0].answer, "Yes."); s.q.pending = true; FOCUS_PAGE("lit-answer-waiting");
        FOCUS_QUESTION(); s.view = ANSWER_REVIEW; s.q.error[0] = 0; snprintf(s.q.error,sizeof s.q.error,"%s","That answer could not be sent."); FOCUS_PAGE("lit-answer-error");
        #undef FOCUS_QUESTION
        // The controls list, at the top and scrolled, and the pressed row.
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); view(SETTINGS); FOCUS_PAGE("lit-controls");
        assert(action_enabled(A_INBOX));
        s.offset = 3; FOCUS_PAGE("lit-controls-scrolled");
        s.offset = 0; s.pressed = 1; FOCUS_PAGE("lit-controls-pressed");
        // The empty inbox ("No notification", design 2026-10-06) and the machines list.
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); view(INBOX); s.notice_count = 0; FOCUS_PAGE("lit-inbox-empty");
        {
            bool caught = false;
            for (int i = 0; i < scene.count; i++) caught |= !strcmp(scene.runs[i].text, "No notification") && scene.runs[i].font == &ht_lv_inter_25.base &&
                                                      scene.runs[i].fg == color(0xada6ad);
            assert(caught);
        }
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); view(MACHINES); s.machine_count = 2;
        strcpy(s.machines[0].id, "m1"); strcpy(s.machines[0].name, "MacBook Pro of the studio"); strcpy(s.machines[0].state, "ready"); s.machines[0].local = true;
        strcpy(s.machines[1].id, "m2"); strcpy(s.machines[1].name, "Mini"); strcpy(s.machines[1].state, "offline");
        FOCUS_PAGE("lit-machines");
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); view(MACHINES); s.machine_count = 0; FOCUS_PAGE("lit-machines-empty");
        // The workspace preview held while dragging across the tabs.
        workspace_setup(); ht_character_select(&character, HT_CHARACTER_FOCUS);
        workspace.touching = workspace.moved = true; workspace.choice = 3; workspace.origin = 1; FOCUS_PAGE("lit-workspace-preview");
        assert(s.hit_count == 4);
        workspace.choice = 1; strcpy(s.tabs[1].name, "Quarterly planning and roadmap review"); FOCUS_PAGE("lit-workspace-preview-long");
        // The form (find and new), the selection pages, the draft and its options.
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); ht_form_open(&form,"form-test",100,form_emit,NULL);
        {
            ht_form_page_t fp={.active=true,.enabled=true,.revision=1,.position=2,.total=4,.title="New Harness",
                .label="Claude Code in the monorepo",.action="start",.previous="Options",.detail="Claude Code\nM2:~/code/harness",.can_query=true};
            ht_form_reply(&form,"form-test",form.request,true,&fp,101); s.view=FORM; FOCUS_PAGE("lit-form");
            fp.error[0]=0; strcpy(fp.error,"That folder is not there."); fp.revision++; ht_form_reply(&form,"form-test",form.request,true,&fp,102); FOCUS_PAGE("lit-form-error");
        }
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); view(SELECTION); ht_selection_open(&selection,"pick-test","a",1000,select_emit,NULL);
        FOCUS_PAGE("lit-selection-pending");
        assert(ht_selection_reply(&selection,selection.request,"pick-test",true,1,"A highlighted paragraph from the desktop, long enough to wrap onto a second and a third line of the page.",3,true,NULL,1010));
        FOCUS_PAGE("lit-selection");
        reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); s.view=DRAFT;
        {
            ht_draft_page_t dp={.active=true,.revision=1,.can_send=true,.id="draft-one",.agent="a",.name="Parser helper",
                .text="Keep the public API.\n\nOnly change the parser.\nPreserve existing tests.\nAdd Unicode coverage.",.position=1,.total=2};
            ht_draft_open(&draft,&dp,draft_emit,NULL); FOCUS_PAGE("lit-draft");
            s.view=DRAFT_OPTIONS; FOCUS_PAGE("lit-draft-options");
        }
    }
    // THE DESIGN EXPORT (mockup/focus_design.py): the Focus home and voice states once per engine with a scene, so
    // Claude and Codex are both on the sheet. Pictures only; the checks above cover these states.
    if (dir) {
        static const char *engines[2] = {"claude", "codex"};
        for (int e = 0; e < 2; e++) {
            char name[64];
            #define DESIGN(state) do { snprintf(name, sizeof name, "design-%s-%s", engines[e], state); portrait(dir, name); } while (0)
            #define DESIGN_HOME() do { reset(); ht_character_select(&character, HT_CHARACTER_FOCUS); \
                strcpy(s.agents[0].engine, engines[e]); strcpy(s.agents[1].engine, engines[e]); \
                strcpy(s.agents[0].name, "Payments refactor"); strcpy(s.agents[1].name, "Landing page"); } while (0)
            DESIGN_HOME(); fake_ms = 1200; scene_take(); DESIGN("rest");
            DESIGN_HOME();
            ui_project_emit("a", "sess", "summary", "Shipped the retry queue and moved the parser tests to the new fixtures. All 44 checks pass.",
                            "Shipped the retry queue and moved the parser tests to the new fixtures. All 44 checks pass.");
            fake_ms = 1200; scene_take(); DESIGN("recap");
            DESIGN_HOME(); s.agents[0].busy = true; strcpy(s.agents[0].tool, "Coalescing");
            fake_ms = 1200; scene_take(); s.agents[0].busy_ms = 1; fake_ms = 34000 + 1200; scene_take(); DESIGN("working");
            {
                cable_notif_t note = {.agent_id = "b", .name = "Landing page", .machine = "MacBook", .summary = "Hero and pricing are in."};
                ui_notif_replace(&note, 1);
                fake_ms = 35000; scene_take(); DESIGN("working-notice");
            }
            DESIGN_HOME();
            {
                cable_notif_t asked = {.agent_id = "a", .name = "Payments refactor", .question = true,
                                       .summary = "Which database should the retry queue use?"};
                ui_notif_replace(&asked, 1); fake_ms = 1200; scene_take(); DESIGN("question");
            }
            DESIGN_HOME(); fake_ms = 1200; dispatch((action_t){.kind = A_VOICE, .id = "a"}); scene_take(); DESIGN("voice-listening");
            DESIGN_HOME(); fake_ms = 1200; dispatch((action_t){.kind = A_VOICE, .id = "a"}); s.voice_waiting = true; scene_take(); DESIGN("voice-sending");
            DESIGN_HOME(); fake_ms = 1200; ui_project_set_host_caps("a", "orca", CABLE_CAP_S); ui_fleet_set_view(true); scene_take(); DESIGN("machine-view");
            {
                const cable_app_t rows[2] = {{"ghostty", "Ghostty", 3, 0}, {"vscode", "VS Code", 2, 1}};
                DESIGN_HOME(); fake_ms = 1200; ui_project_set_host_caps("a", "zellij", CABLE_CAP_S); ui_fleet_set_view(true);
                ui_apps_replace(rows, 2, "ghostty"); scene_take(); DESIGN("machine-view-app");
                // The APPS picker, as the mockup draws it: Ghostty with VS Code peeking in, VS Code with one waiting, one app.
                const cable_app_t apps[3] = {{"ghostty", "Ghostty", 3, 0}, {"vscode", "VS Code", 2, 1}, {"orca", "Orca", 1, 0}};
                ui_apps_replace(apps, 3, "ghostty"); hold_at(233, 230); DESIGN("apps");
                dispatch((action_t){.kind = A_HOME}); ui_apps_replace(apps, 3, "vscode"); scene_take(); hold_at(233, 230); DESIGN("apps-waiting");
                dispatch((action_t){.kind = A_HOME}); ui_apps_replace(apps, 1, "ghostty"); scene_take(); hold_at(233, 230); DESIGN("apps-one");
            }
            DESIGN_HOME(); fake_ms = 1200; ui_project_set_host_caps("a", "orca", CABLE_CAP_S); scene_take(); tap(1200, 233, 220); DESIGN("no-voice-hint");
            DESIGN_HOME(); fake_ms = 1200; ui_project_set_host_caps("a", "orca", CABLE_CAP_S); ui_fleet_set_view(true);
            ui_project_emit("a", "", "processing", "", NULL);
            ui_project_emit("a", "", "activity", "Waiting for you \xc2\xb7 Orca", NULL); scene_take(); DESIGN("waiting-orca");
            DESIGN_HOME(); fake_ms = 1200; ui_project_set_host_caps("b", "orca", CABLE_CAP_S);
            ui_project_emit("b", "sess", "summary", "Hero and pricing are in.", "Hero and pricing are in.");
            ui_notify_task_done("b", "Landing page", "MacBook", "Hero and pricing are in."); ui_notif_open();
            dispatch((action_t){.kind = A_NOTICE, .id = "b"}); scene_take(); DESIGN("notice-no-focus");
            DESIGN_HOME(); s.agents[0].busy = true; ui_project_set_host_caps("a", "orca", CABLE_CAP_S);
            view(SETTINGS); scene_take(); DESIGN("controls-no-voice");
            #undef DESIGN_HOME
            #undef DESIGN
        }
    }
    // Every advertised optional control is present, none appear for a legacy host.
    reset(); host_features=0; view(SETTINGS); scene_take();
    assert(settings_count()==5 && !action_enabled(A_FORM) && !action_enabled(A_LATEST));
    portrait(dir,"controls-core");
    habitat_touch(true,233,370,1000); habitat_touch(true,233,160,1250); habitat_touch(false,233,160,1300);
    // Five rows without the optional controls, so the list scrolls to its one remaining offset and
    // Nap — the only preference-shaped thing the glass kept — is reachable there.
    scene_take(); assert(s.offset==1 && action_enabled(A_NAP));
    portrait(dir,"controls-core-scroll");
    dispatch((action_t){.kind=A_FIND}); assert(s.view==AGENTS && !form_actions && !starts);
    dispatch((action_t){.kind=A_LATEST,.id="a"}); assert(!visit_sends);
    reset(); host_features=0; tap(1000,233,220); assert(starts==1 && recording);
    habitat_touch(true,233,220,2000); surface_tick(2700); assert(!s.voice_review_preview);
    habitat_touch(false,233,220,2800); assert(!stops && !reviews && recording);
    tap(3400,233,220); assert(stops==1 && !reviews);
    needs_never_checks();
    needs_take_checks();
    needs_own_face_checks();
    needs_card_face_checks();
    needs_guard_checks();
    needs_dead_checks();
    needs_under_finger_checks();
    needs_gone_checks();
    needs_tap_checks();
    needs_pages_checks();
    needs_one_page_checks();
    needs_back_checks();
    needs_full_checks();
    needs_talk_checks();
    needs_message_checks();
    needs_clarify_checks(dir);
    needs_thumb_checks();
    needs_button_checks();
    needs_once_checks();
    needs_text_checks();
    needs_scroll_checks();
    ota_checks(dir);
    puts("touch UI: PASS (production contacts/renderers; voice start/finish/discard, target pinning, sensor cancellation, immediate scroll, swipes, round trips, congestion and holds)");
}
'''
extra_sources = []
extra_includes = ['-DDEVICE_HABITAT_ORANGE=1'] if os.environ.get('HABITAT_TEST_ORANGE') else []
if os.environ.get('HABITAT_BRIDGE_TRACE'):
    from bridge_flow_replay import instrument
    code = instrument(code, os.environ['HABITAT_BRIDGE_TRACE'], native.parent.parent)
    json_dir = Path(os.environ['IDF_PATH']) / 'components/json/cJSON'
    extra_sources = [str(json_dir / 'cJSON.c'), str(native.parent.parent / 'cable_frame.c'),
                     str(native.parent.parent / 'cable_json_guard.c')]
    extra_includes += ['-I', str(json_dir), '-I', str(native.parent.parent), '-Wno-deprecated-declarations']

with tempfile.TemporaryDirectory(prefix='harness-touch-ui-') as d:
    out = Path(d)
    (out / 'touch_ui.c').write_text(code)
    subprocess.run(['cc','-std=c11', '-D_POSIX_C_SOURCE=200809L','-Wall','-Wextra','-Werror','-O1','-g',
                    '-fsanitize='+os.environ.get('SANITIZERS','undefined,bounds'),
                    *extra_includes, '-I',str(native),str(out/'touch_ui.c'), *extra_sources, str(native/'gestures.c'),
                    str(native/'form.c'),str(native/'visit.c'),str(native/'draft.c'), str(native/'scroll.c'),str(native/'selection.c'),str(native/'carry.c'),str(native/'character_motion.c'),str(native/'character_layout.c'),str(native/'character.c'),str(native/'focus.c'),str(native/'lvgl_fonts.c'),str(native/'lvgl_icons.c'),str(native/'focus_marks.c'),str(native/'focus_faces.c'),str(native/'pets.c'),str(native/'../../pet_store.c'),str(native/'../../elapsed.c'),str(native/'terminal.c'),
                    str(native/'fonts.c'),str(native/'workspace.c'),str(native/'needs.c'),str(native/'needs_glow.c'),str(native/'needs_bubble.c'),str(native/'command_face.c'),'-o',str(out/'touch_ui'),'-lm'],check=True)
    args=[str(out/'touch_ui')]
    if os.environ.get('HABITAT_PREVIEW_DIR'):
        dest=Path(os.environ['HABITAT_PREVIEW_DIR']);dest.mkdir(parents=True,exist_ok=True)
        args.append(str(dest))
    subprocess.run(args,check=True)

