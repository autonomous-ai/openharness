#include "pod_glue.h"

#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_card.h"
#include "pod/pod_clock.h"
#include "pro_app_api.h"   // PRO_TOAST_WAIT_MS
#include "pro_canvas.h"

static void set_id(char *dst, const char *src) { strncpy(dst, src ? src : "", ID_MAX - 1); dst[ID_MAX - 1] = 0; }

void pod_ui_init(pod_ui_t *u)
{
    memset(u, 0, sizeof *u);
    pod_model_reset(&u->model);
    pod_nav_init(&u->nav);
    u->started = true;   // the boot lands on Home and stays there; only the next link-up starts (pod_ui_start)
}

static const pod_frame_t *top(const pod_ui_t *u);
static bool toast_due(pod_ui_t *u, uint32_t now_ms);

void pod_ui_render(pod_ui_t *u, ht_scene_t *scene, uint32_t now_ms)
{
    u->frame.scene = scene;
    u->frame.hit_count = 0;
    u->frame.asks = POD_ASKS_OFF;
    pod_model_clock(&u->model, now_ms);
    pod_pet_season(pod_xmas_on(&u->model.wall, now_ms));   // the holiday look: the one place it is switched, by the local date
    if (u->ota) {   // the update owns the glass: no stack, no banner, no notice pill
        u->frame.banner = false;
        ph_view_ota(&u->frame, u->ota_from, u->ota_to, u->ota_pct, u->ota_restarting);
        u->seen_revision = u->model.revision;
        u->dirty = false;
        return;
    }
    if (u->notice_on && (int32_t)(now_ms - u->notice_until) >= 0) u->notice_on = false;
    if (u->pairing) {
        u->frame.banner = false;
        scene->background = ht_rgb(0x03060B);
        ph_light(scene,now_ms,false,false,false,PH_LIGHT_IDLE,0);
        u->seen_revision = u->model.revision;
        u->dirty = false;
        return;
    }
    if (u->waiting_for_host) {
        u->frame.banner = false;
        ph_chief_sleep(scene);
        u->seen_revision = u->model.revision;
        u->dirty = false;
        return;
    }
    u->frame.banner = false;
    // Preserve targets during a gesture, a recording or a receipt. Rank as soon as Live settles.
    struct pod_chief *c = &u->model.chief;
    if (c->team && !u->down && !c->recording && !c->sent_until &&
        !(u->nav.team_id[0] ? u->nav.members_y : u->nav.live_y)) {
        for (int i = 0; i < u->model.agent_count; i++) {
            pod_agent_t *a = &u->model.agents[i];
            a->live_question = pod_model_eff(&u->model,a) == POD_ASKING || pod_home_request(&u->model,a);
        }
    }
    pod_render(&u->frame, &u->nav, &u->model, now_ms);
    if (u->notice_on && u->model.linked) {
        // Two runs: the pill and its line. Present or absent is a different state, each constant.
        const ht_pro_font_t *font = &ht_pro_24;
        int w = ht_pro_width(font, u->notice);
        if (w > 600) w = 600;
        const int pw = w + 40;
        const int ny = POD_TRANSPORT_Y - 8 - 40;   // the agent's name is up top
        const uint16_t bg = ht_rgb(u->notice_bad ? 0xb3261e : 0x111111);
        ht_pro_rect(scene, (POD_W - pw) / 2, ny, pw, 40, 20, bg);
        ht_pro_text(scene, (POD_W - w) / 2, ny + 7, w, font, ht_rgb(0xffffff), u->notice);
    }
    u->seen_revision = u->model.revision;
    u->dirty = false;
}

// What is on the glass moved by itself (pod_card_glass_moved).
static void glass_moved(pod_ui_t *u) { pod_card_glass_moved(&u->nav.card); }

static void apply_pending_focus(pod_ui_t *u);
static void land(pod_ui_t *u);
static void show_keys(pod_ui_t *u);

static pod_out_t live_board(pod_ui_t *u, uint32_t now_ms)
{
    const pod_out_t out = pod_nav_act(&u->nav, &u->model, POD_A_TABS, 0, now_ms);
    if (u->model.linked) show_keys(u);
    return out;
}
static void card_apply(pod_ui_t *u, const pod_card_res_t *r);
static pod_out_t synced(pod_ui_t *u)
{
    const uint8_t depth = u->nav.depth;
    char agent[ID_MAX];
    pod_copy_str(agent, sizeof agent, u->nav.stack[depth ? depth - 1 : 0].agent);
    pod_out_t o = pod_nav_sync(&u->nav, &u->model);
    // A room or a tab that went, or an app's room moved to the agent at its place: the glass moved by itself.
    if (u->nav.depth != depth || strcmp(u->nav.stack[u->nav.depth - 1].agent, agent)) glass_moved(u);
    apply_pending_focus(u);
    land(u);   // after the pending focus: a focus on one of the ring's agents opens that agent, not the ring's first
    return o;
}

pod_out_t pod_ui_link(pod_ui_t *u, bool up)
{
    if (up && !u->model.linked) u->sweep.restart = true;
    // The next link's ring is not this pick's, nor its agents this focus's, nor its answers this ask's: an ask out is
    // forgotten, failed (it may never have reached the agent).
    if (!up && u->ask_out[0] && u->asks_failed < UINT32_MAX) u->asks_failed++;
    if (!up) { pod_ui_sweep_abort(u); u->landing[0] = u->landed[0] = u->pending_focus[0] = u->ask_out[0] = 0; }
    if (!up && u->model.linked) {   // the glass goes to the first screen by itself, as the round dial's view goes HOME while not connected
        if (u->nav.depth > 1) {   // any room closes for Home
            // From Talk its abort is moot: pro_app ended the recording without telling the dead cable.
            (void)pod_nav_act(&u->nav, &u->model, POD_A_TABS, 0, u->model.clock_ms);
        }
        // Needs you forgets its rows and whole texts and its card closes, a Reply or a Clarify with it (pro_app ended the
        // recording without telling the dead cable); a finger on what went reaches nothing.
        pod_card_res_t r;
        pod_card_link_down(&u->model, &u->nav.card, u->model.clock_ms, &r);
        card_apply(u, &r);
        // The glass moved by itself, which ends the toast and the notice pill as any view move ends the round's toast;
        // the entry stays unread in Notices. The daemon's toast still waiting was that session's words: it goes too.
        u->ban_on = u->ban_touch = u->band_touch = u->notice_on = false;
        u->toast_wait[0] = 0;
    }
    if (up && !u->model.linked) {
        u->started = false;
        u->nav.selected_key[0] = 0;
        u->sw_prev_valid = false;
    }
    pod_model_link(&u->model, up);
    return synced(u);
}

void pod_ui_link_hint(pod_ui_t *u, pod_link_hint_t hint)
{
    if (u->model.hint == hint) return;   // an unchanged hint costs no redraw
    u->model.hint = hint;
    u->dirty = true;
}

// The model's tabs hold roster indices, so they are rebuilt from the retained swarm frame.
static void rebuild_tabs(pod_ui_t *u)
{
    if (!u->sw_n) return;
    for (int i = 0; i < u->sw_n; i++) {
        for (int k = 0; k < u->sw_member_count[i]; k++) u->sw_ptr[i][k] = u->sw_member_id[i][k];
        u->sw_list[i] = u->sw_ptr[i];
    }
    pod_model_swarms_meta(&u->model, u->sw_items, u->sw_list, u->sw_member_count, u->sw_n, u->sw_selected, u->sw_tiles,
                          u->sw_tile_n, u->sw_meta);
}

pod_out_t pod_ui_roster(pod_ui_t *u, const pod_roster_row_t *rows, int n)
{
    pod_model_agents_begin(&u->model);
    // Every row named before any is sent: on a full roster a new one then takes the place of one this list does not name
    // (pod_model.c make_room), never of one it names further on, which would come back blank.
    for (int i = 0; i < n; i++) pod_model_agents_name(&u->model, rows[i].id);
    for (int i = 0; i < n; i++) {   // the app and caps before the sync: an app's ring is the agents whose host it is
        pod_model_agent(&u->model, rows[i].id, rows[i].name, rows[i].engine, rows[i].machine);
        pod_model_agent_app(&u->model, rows[i].id, rows[i].host, POD_CAPS_ALL & ~rows[i].caps_off);
    }
    pod_model_agents_end(&u->model);
    rebuild_tabs(u);
    return synced(u);
}

// The Mac brought another app to the front while the Pro is in an app's room: its ring opens the new app's room, as the
// round dial moves to the new ring (Diego 2026-12-07: on the Claude app's page, Orca brought to the front, the Pro showed
// the Apps menu). Not over a finger down, Talk, an update or a card; Home stays. A touch within POD_FOLLOW_QUIET_MS does
// not hold it back: the round lands on the new ring's agent with no quiet (its eval, scenario PR5c, 2026-12-07). A touch
// after this frame ends the wait: the person drives, and the pick's answer rule in follow_now lets nothing new through.
static bool follows_front_app(const pod_ui_t *u)
{
    const char *shown = u->model.app_shown;
    if (!shown[0] || !strcmp(shown, POD_APP_HARNESS)) return false;   // Harness's agents are the tabs: no ring to open
    if (u->nav.depth < 2 || u->nav.stack[1].tab != POD_TAB_APP || !strcmp(u->nav.stack[1].tab_id, shown)) return false;
    return !u->down && !u->ota && !u->nav.card.up && !pod_ui_talking(u);
}

pod_out_t pod_ui_apps(pod_ui_t *u, const pod_app_t *rows, int n, const char *shown, uint32_t now_ms)
{
    pod_model_clock(&u->model, now_ms);
    char was[sizeof u->model.app_shown];
    memcpy(was, u->model.app_shown, sizeof was);
    pod_model_apps(&u->model, rows, n, shown);
    // Once the Mac replaces a selected app's list, do not leave an empty filter over All.
    if (u->nav.team_app && !strcmp(was,u->nav.team_id) && strcmp(was,u->model.app_shown)) {
        u->nav.team_id[0] = 0;
        u->nav.team_app = false;
        u->nav.filters_x = 0;
    }
    if (strcmp(u->model.app_shown, was) && follows_front_app(u)) {
        pod_copy_str(u->landing, sizeof u->landing, u->model.app_shown);
        u->landing_ms = now_ms;
    }
    if (strcmp(u->model.app_shown, u->landing)) u->landing[0] = 0;   // the Mac shows another app: the pick's ring is not coming
    return synced(u);
}

pod_out_t pod_ui_apps_switch(pod_ui_t *u, bool on)
{
    pod_model_apps_switch(&u->model, on);
    return synced(u);
}

pod_out_t pod_ui_swarms(pod_ui_t *u, const cable_swarm_t *items, int n, const cable_swarm_members_t *members,
                        const char *selected, const cable_tile_t *tiles, int tile_count)
{
    if (n < 0 || !items) n = 0;
    // During a Desktop handover the window sends an empty snapshot. Live filters
    // keep the last membership on this link, intersected with the current roster.
    if (!n && u->model.chief.enabled && u->model.linked && u->sw_prev_valid && u->sw_n) return synced(u);
    if (n > SWARMS_MAX) n = SWARMS_MAX;
    if (tile_count < 0 || !tiles) tile_count = 0;
    if (tile_count > SWARM_TILES_MAX) tile_count = SWARM_TILES_MAX;
    bool same = n == u->sw_n;
    for (int i = 0; same && i < n; i++) {
        int c = members ? members->count[i] : 0;
        same = !strcmp(items[i].id, u->sw_items[i].id) && c == u->sw_member_count[i];
        for (int k = 0; same && k < c && k < POD_MEMBERS_MAX; k++) same = !strcmp(members->id[i][k], u->sw_member_id[i][k]);
    }
    if (!same) u->sweep.restart = true;   // another tab, another set of agents to look up
    u->sw_n = n;
    u->sw_tile_n = tile_count;
    if (n) memcpy(u->sw_items, items, (size_t)n * sizeof *items);
    if (tile_count) memcpy(u->sw_tiles, tiles, (size_t)tile_count * sizeof *tiles);
    const bool sel_changed = u->sw_prev_valid && strcmp(u->sw_prev_sel, selected ? selected : "") != 0;
    set_id(u->sw_selected, selected);
    set_id(u->sw_prev_sel, selected);
    u->sw_prev_valid = true;
    for (int i = 0; i < n; i++) {
        int c = members ? members->count[i] : 0;
        if (c > POD_MEMBERS_MAX) c = POD_MEMBERS_MAX;
        u->sw_member_count[i] = (uint8_t)c;
        for (int k = 0; k < c; k++) set_id(u->sw_member_id[i][k], members->id[i][k]);
        for (int k = 0; k < POD_MEMBERS_MAX; k++)
            u->sw_meta[i][k] = members && k < c ? members->meta[i][k] : (pod_member_meta_t){0};
    }
    if (!n) {   // no tabs: rebuild_tabs() would skip it, so clear the model here
        pod_model_swarms_meta(&u->model, NULL, NULL, NULL, 0, NULL, NULL, 0, u->sw_meta);
    } else {
        rebuild_tabs(u);
    }
    if (u->followed && (uint32_t)(u->model.clock_ms - u->followed_ms) >= POD_FOLLOW_ECHO_MS) u->followed = false;   // the echo window is over
    // The app window moved to another tab without focusing an agent: the device follows (pod_nav_follow_tab), unless the person is
    // busy (a contact, TALK, the update) or a host focus landed within the echo window (it wins). Notices stays put (pod_nav_follow_tab).
    if (sel_changed && !u->ota && !u->down && !pod_ui_talking(u) &&
        !(u->followed && (uint32_t)(u->model.clock_ms - u->followed_ms) < POD_FOLLOW_ECHO_MS) &&
        pod_nav_follow_tab(&u->nav, &u->model)) {
        u->scroll_px = 0;
        u->dirty = true;
        glass_moved(u);
    }
    return synced(u);
}

pod_out_t pod_ui_turn(pod_ui_t *u, const char *id, const char *kind, const char *text, int elapsed_s, uint32_t now_ms)
{
    pod_model_turn(&u->model, id, kind, text, elapsed_s, now_ms);
    return synced(u);
}

pod_out_t pod_ui_turn_stats(pod_ui_t *u, const char *id, int32_t passed, int32_t failed, int32_t commits, int32_t tokens_in, int32_t tokens_out)
{
    pod_model_turn_stats(&u->model, id, passed, failed, commits, tokens_in, tokens_out);
    return synced(u);
}

pod_out_t pod_ui_sent(pod_ui_t *u, const char *id, uint32_t now_ms)
{
    pod_model_sent(&u->model, id, now_ms);
    return synced(u);
}

pod_out_t pod_ui_question(pod_ui_t *u, const char *id, const char *text)
{
    pod_model_question(&u->model, id, text);
    return synced(u);
}

pod_out_t pod_ui_question_close(pod_ui_t *u, const char *id)
{
    pod_model_question_close(&u->model, id);
    return synced(u);
}

pod_out_t pod_ui_recap(pod_ui_t *u, const char *id, const char *recap, bool restore)
{
    pod_model_recap(&u->model, id, recap, restore);
    return synced(u);
}

bool pod_ui_take_changed(pod_ui_t *u)
{
    if (u->dirty) { u->dirty = false; u->seen_revision = u->model.revision; return true; }
    if (u->model.revision == u->seen_revision) return false;
    u->seen_revision = u->model.revision;
    return true;
}

// ---- touch -------------------------------------------------------------------------------------------------

static const pod_frame_t *top(const pod_ui_t *u) { return u->nav.depth ? &u->nav.stack[u->nav.depth - 1] : NULL; }
static int iabs(int v) { return v < 0 ? -v : v; }

enum { POD_SW_MIN_PX = 60, POD_SW_MS = 700, POD_SW_FLICK = 600 };
static bool wide(int dx, int dy) { return iabs(dx) * 2 > iabs(dy) * 3; }
// The lift ends a sideways swipe (see swipes): a contact that may swipe and never dragged went far, wide and fast enough.
static bool swiped(const pod_ui_t *u, int x, int y, uint32_t now_ms)
{
    const int dx = x - u->start_x, dy = y - u->start_y;
    const bool fast = (int32_t)(now_ms - u->down_ms) <= POD_SW_MS ||
                      ((int32_t)(now_ms - u->sw_last_ms) <= 100 && iabs(u->sw_vx) >= POD_SW_FLICK && (u->sw_vx < 0) == (dx < 0));
    return u->sw_ok && !u->dragging && iabs(dx) >= POD_SW_MIN_PX && wide(dx, dy) && fast;
}
static bool inside(const pod_hit_t *h, int x, int y)
{
    return x >= h->x && x < h->x + h->w && y >= h->y && y < h->y + h->h;
}

static void contact_drop(pod_ui_t *u);
// A contact is the screen's it began on (#4866): the card, or the stack's depth and its top frame's view, agent and tab. The same
// agent's Agent <-> Recap flip is the same screen (a recap's drag goes on across it, recap_drag); under the card only the card counts.
static void screen_mark(pod_ui_t *u)
{
    const pod_frame_t *f = top(u);
    u->down_depth = u->nav.depth;
    u->down_card = u->nav.card.up;
    u->down_view = f->view;
    pod_copy_str(u->down_agent, sizeof u->down_agent, f->agent);
    pod_copy_str(u->down_tab, sizeof u->down_tab, f->tab_id);
}
static bool agent_view(pod_view_t v) { return v == POD_V_AGENT || v == POD_V_RECAP; }
static bool same_screen(const pod_ui_t *u)
{
    const pod_frame_t *f = top(u);
    if (u->nav.card.up != u->down_card) return false;
    if (u->down_card) return true;
    return f && u->nav.depth == u->down_depth && (f->view == u->down_view || (agent_view(f->view) && agent_view(u->down_view))) &&
           !strcmp(f->agent, u->down_agent) && !strcmp(f->tab_id, u->down_tab);
}

void pod_ui_scroll_sink(pod_ui_t *u, ht_scroll_emit_t emit, void *ctx, bool reversed)
{
    u->scroll_emit = emit;
    u->scroll_ctx = ctx;
    u->scroll_reversed = reversed;
}

static pod_out_t out_of(pod_effect_t fx, const char *agent, const char *row)
{
    pod_out_t o;
    memset(&o, 0, sizeof o);
    o.fx = fx;
    pod_copy_str(o.agent, sizeof o.agent, agent);
    pod_copy_str(o.row, sizeof o.row, row);
    return o;
}

static const char *const ASK_WIRE[2] = {"status", "needs"};   // the `ask` frame's names, by ask_kind
// They close with none sent: counted, and the glass redrawn.
static void asks_shut(pod_ui_t *u)
{
    u->ask_open = u->ask_press = false;
    if (u->asks_closed < UINT32_MAX) u->asks_closed++;
    u->dirty = true;
}
static bool chief_home(const pod_ui_t *u)
{
    return u->model.chief.enabled && !u->model.chief.team && u->nav.depth == 1 &&
           top(u)->scroll == POD_HOME_WORKING && !u->nav.card.up;
}

static bool focused_agent(const pod_ui_t *u)
{
    return u->model.chief.enabled && u->model.chief.team && u->nav.depth &&
           !u->nav.card.up && agent_view(top(u)->view);
}

static bool live_grid(const pod_ui_t *u)
{
    return u->model.chief.enabled && u->model.chief.team && !u->model.chief.recording &&
           u->nav.depth == 1 && top(u)->scroll == POD_HOME_WORKING && !u->nav.card.up;
}

static bool sliding_filters(const pod_ui_t *u)
{
    return u->start_y < POD_LIVE_TOP && u->frame.filters_max > 0;
}

static int *roster_offset(pod_ui_t *u)
{
    return sliding_filters(u) ? &u->nav.filters_x : u->nav.team_id[0] ? &u->nav.members_y : &u->nav.live_y;
}

// Only the strip moves horizontally. A vertical drag in the grid settles on a whole row.
static bool live_drag(pod_ui_t *u, bool down, int x, int y, uint32_t now, bool *changed)
{
    const bool strip = sliding_filters(u);
    const int travel = strip ? u->start_x - x : u->start_y - y;
    const int other = strip ? u->start_y - y : u->start_x - x;
    if (!u->dragging && (iabs(travel) <= POD_TAP_SLOP || iabs(travel) <= iabs(other))) return false;
    u->dragging = true;
    u->hit_valid = u->talk_armed = false;
    const int count = strip ? 0 : u->nav.team_id[0] ? pod_members(&u->nav,&u->model,NULL) : pod_home_keys(&u->model);
    const int limit = strip ? u->frame.filters_max : pod_live_max(&u->nav,count);
    int offset = u->scroll_px + travel;
    if (!down) {
        if (!strip) {
            const int step = pod_live_step(pod_live_cols(&u->nav));
            offset = (offset + step / 2) / step * step;
            if (offset == u->scroll_px && iabs(travel) >= 55)
                offset += travel > 0 ? step : -step;
        }
        u->down = false;
        u->last_touch_ms = now;
    }
    offset = offset < 0 ? 0 : offset > limit ? limit : offset;
    int *current = roster_offset(u);
    *changed = *current != offset;
    *current = offset;
    return true;
}

// The previous note can still own the audio channel after its tile closes.
// Keep the selection visible until the host can take a new question.
static bool question_blocked(pod_ui_t *u, uint32_t now)
{
    if (!u->voice_out) return false;
    pod_ui_notice(u, "Still sending", now);
    return true;
}

static pod_out_t chief_press(pod_ui_t *u, int action, uint32_t now)
{
    struct pod_chief *c = &u->model.chief;
    if (!c->enabled || !u->model.linked) return (pod_out_t){0};
    u->chief_id = 0;
    c->reading = false;
    if (action != CHIEF_SEND && action != CHIEF_CONFIRM) {
        c->cue_focus = 0;
        c->chat = false;
        c->again_at = 0;
        if (action != CHIEF_TALK || !c->text[0] || c->proposal) c->remaining = 0;
    }
    switch (action) {
    case CHIEF_DECISIONS:
        if (!c->thinking && !c->recording && !c->proposal) {
            c->decisions = true;
            c->decision_first = 0;
            c->text[0] = c->target[0] = 0;
            u->chief_op = "cancel";
        }
        break;
    case CHIEF_BACK:
        c->decisions = false;
        break;
    case CHIEF_HOME:
        c->team = false;
        return live_board(u, now);
    case CHIEF_TEAM:
        // Reopen the current filter. pod_nav_sync drops it if its last member leaves.
        c->decisions = false;
        c->team = true;
        c->sent_until = 0;
        pod_live_arrange(&u->model);
        c->thinking = false;
        u->chief_op = "cancel";
        c->proposal = 0;
        c->text[0] = c->target[0] = 0;
        break;
    case CHIEF_QUIET:
        c->quiet = !c->quiet;
        u->chief_op = c->quiet ? "quiet" : "voice";
        if (c->recording && !c->sending) {
            c->recording = false;
            c->text[0] = 0;
            return out_of(POD_FX_VOICE_ABORT, "@chief", "");
        }
        break;
    case CHIEF_LATER:
    case CHIEF_REVIEW:
        if (!c->focus.kind[0] || !c->focus.id || c->focus.id != u->down_focus ||
            c->thinking || c->recording || c->proposal) break;
        if (action == CHIEF_REVIEW) {
            if (!c->quiet) {
                if (question_blocked(u,now)) break;
                (void)chief_press(u,CHIEF_NEWS,now);
                u->chief_id = c->focus.id;
                break;
            }
            c->reading = true;
            c->decisions = false;
            c->started = now;
            break;
        }
        u->chief_id = c->focus.id;
        u->chief_op = "later";
        c->focus.kind[0] = 0;
        break;
    case CHIEF_TALK:
    case CHIEF_REPLY: {
        if (u->voice_out || c->recording || c->thinking) break;
        char focus[16] = {0};
        if (action == CHIEF_REPLY) {
            if (!c->focus.draft || !c->focus.id || c->focus.id != u->down_focus || c->proposal) break;
            // A new priority can arrive mid-sentence. Keep both the visible words and the
            // focus ID from this tap together until the Chief responds.
            snprintf(focus, sizeof focus, "%lu", (unsigned long)c->focus.id);
            pod_copy_str(c->asker, sizeof c->asker, c->focus.name);
            pod_copy_str(c->question, sizeof c->question, c->focus.line);
        } else if (!c->remaining) c->asker[0] = c->question[0] = 0;
        c->chat = !c->quiet;
        c->proposal = 0;
        c->text[0] = c->target[0] = 0;
        c->recording = true;
        c->first_sound = c->last_sound = 0;
        c->speaking = false;
        c->started = now;
        return out_of(POD_FX_VOICE_BEGIN, "@chief", focus);
    }
    case CHIEF_SEND:
    case CHIEF_CANCEL:
        if (!c->recording || c->sending) break;
        if (action == CHIEF_CANCEL) {
            c->recording = false;
            c->text[0] = 0;
            return out_of(POD_FX_VOICE_ABORT, "@chief", "");
        }
        c->sending = true;
        return out_of(POD_FX_VOICE_END, "@chief", "");
    case CHIEF_CONFIRM:
        if (!c->proposal || c->proposal != u->down_proposal) break;
        u->chief_id = c->proposal;
        u->chief_op = "confirm";
        c->proposal = 0;
        c->thinking = true;
        c->started = now;
        break;
    case CHIEF_NEWS:
        if (c->thinking || c->recording || c->proposal) break;
        c->chat = !c->quiet;
        c->decisions = false;
        c->text[0] = c->target[0] = 0;
        c->thinking = true;
        c->started = now;
        u->chief_op = "news";
        break;
    case CHIEF_DISMISS:
        c->decisions = false;
        c->proposal = 0;
        c->text[0] = c->target[0] = 0;
        c->thinking = false;
        u->chief_op = "cancel";
        break;
    case CHIEF_STOP:
        c->speaking = false;
        break;
    }
    return (pod_out_t){0};
}

pod_out_t pod_ui_chief_tap(pod_ui_t *u, uint32_t now_ms)
{
    const struct pod_chief *c = &u->model.chief;
    if (!u->talk_after || (int32_t)(now_ms-u->talk_after)<0) return (pod_out_t){0};
    u->talk_after = 0;
    if (!chief_home(u) || u->down || u->ota || c->decisions || c->proposal || c->thinking || c->recording)
        return (pod_out_t){0};
    return chief_press(u,CHIEF_TALK,now_ms);
}

pod_out_t pod_ui_touch(pod_ui_t *u, bool down, int x, int y, uint32_t now_ms, bool *changed)
{
    pod_out_t none;
    memset(&none, 0, sizeof none);
    bool dummy;
    if (!changed) changed = &dummy;
    *changed = false;
    if (u->ota || u->pairing || !u->model.chief.enabled) return none;
    if (down && !u->down) {
        u->down = true;
        u->second_tap = u->talk_after && (int32_t)(now_ms-u->talk_after)<=0;
        u->talk_after = 0;
        u->down_ms = now_ms;
        u->down_proposal = u->model.chief.proposal;
        u->down_focus = u->model.chief.focus.id;
        u->touched = true;
        u->last_touch_ms = now_ms;
        u->nav.card.clarify_shut = false;   // since a Clarify's row went: its answer moves nothing from under the person
        u->cancelled = u->dragging = u->hit_valid = false;
        memset(&u->hit,0,sizeof u->hit);
        u->start_x = x;
        u->start_y = y;
        u->anchor_y = y;
        u->scroll_px = live_grid(u) ? *roster_offset(u) : u->model.chief.decisions ? u->model.chief.decision_first : 0;
        u->sw_ok = true;
        u->sw_on = false;
        u->sw_vx = 0;
        u->sw_last_x = x;
        u->sw_last_ms = now_ms;
        screen_mark(u);
        // The later hit is drawn on top of the earlier ones: the last added wins.
        int pick = -1;
        for (int i = (int)u->frame.hit_count - 1; i >= 0; i--)
            if (inside(&u->frame.hits[i], x, y)) { pick = i; break; }
        if (pick >= 0) {
            u->hit = u->frame.hits[pick];
            u->hit_valid = true;
        }
        return none;
    }
    if (!same_screen(u)) contact_drop(u);   // a feed replaced the screen under the finger: the rest of the contact is for nobody
    // Consume a hold on the light as soon as it settles, including the eventual lift.
    if (u->down && !u->cancelled && u->hit_valid && u->hit.action==POD_A_CHIEF &&
        (u->hit.arg==CHIEF_TALK || u->hit.arg==CHIEF_SEND || u->hit.arg==CHIEF_STOP) &&
        chief_home(u) && !u->model.chief.proposal && !u->model.chief.decisions &&
        now_ms-u->down_ms>=550 && iabs(x-u->start_x)<=POD_TAP_SLOP && iabs(y-u->start_y)<=POD_TAP_SLOP) {
        u->down = down;
        u->cancelled = true;
        *changed = true;
        return chief_press(u,CHIEF_QUIET,now_ms);
    }
    if (u->down && !u->cancelled && !u->sw_on && !u->ban_touch && !u->band_touch &&
        live_grid(u) && live_drag(u, down, x, y, now_ms, changed)) return none;
    if (u->down && !u->cancelled && chief_home(u) && u->model.chief.decisions && u->start_y >= 102 &&
        (u->dragging || (iabs(y-u->start_y)>POD_TAP_SLOP && wide(y-u->start_y,x-u->start_x)))) {
        struct pod_chief *c = &u->model.chief;
        const int max = ht_needs_waiting(&u->model.needs,NULL)-POD_DECISIONS_VISIBLE;
        const int dy = u->start_y-y;
        int row = u->scroll_px + (dy + (dy<0 ? -1 : 1)*POD_DECISION_STEP/2)/POD_DECISION_STEP;
        if (row > max) row = max;
        if (row < 0) row = 0;
        u->dragging = true;
        u->hit_valid = false;
        *changed = c->decision_first != row;
        c->decision_first = row;
        if (!down) { u->down=false; u->last_touch_ms=now_ms; }
        return none;
    }
    if (down) {
        if (!u->down || u->cancelled || u->ban_touch || u->band_touch) return none;
        if (iabs(x - u->start_x) > POD_TAP_SLOP || iabs(y - u->start_y) > POD_TAP_SLOP) u->hit_valid = false;
        if (u->sw_ok) {
            if ((int32_t)(now_ms - u->sw_last_ms) > 0) {
                int inst = (x - u->sw_last_x) * 1000 / (int)(now_ms - u->sw_last_ms);
                u->sw_vx = (u->sw_vx + inst) / 2;
                u->sw_last_x = x;
                u->sw_last_ms = now_ms;
            }
            if (!u->dragging && iabs(x - u->start_x) > POD_TAP_SLOP && wide(x - u->start_x, y - u->start_y)) u->sw_on = true;
        }
        return none;
    }
    // UP
    bool was = u->down && !u->cancelled;
    if (u->down) { u->touched = true; u->last_touch_ms = now_ms; }
    if (was) u->started = true;   // the person is driving: a later model feed never starts over them
    u->down = false;
    // A deliberate stroke from the lower edge discards either kind of recording. Never turn it into a send.
    if (was && !u->nav.card.up && u->model.chief.enabled) {
        const bool tap = !u->dragging && u->hit_valid && inside(&u->hit, x, y);
        const bool up = u->start_y >= POD_BOTTOM_Y && u->start_y - y >= POD_EDGE_SWIPE;
        const struct pod_chief *c = &u->model.chief;
        if (c->team && c->recording) {
            const bool discard = u->start_y - y >= POD_EDGE_SWIPE && wide(u->start_y-y,x-u->start_x);
            if (!c->sending && (up || discard)) {
                *changed = true;
                return chief_press(u,CHIEF_CANCEL,now_ms);
            }
            if (!c->sending && tap && u->hit.action==POD_A_FOLLOW && !strcmp(u->hit.id,c->direct)) {
                *changed = true;
                return chief_press(u,CHIEF_SEND,now_ms);
            }
            return none;
        }
        if (focused_agent(u)) {
            if (up || swiped(u,x,y,now_ms)) { *changed=true; return live_board(u,now_ms); }
            if (!tap || iabs(x-u->start_x)>POD_TAP_SLOP || iabs(y-u->start_y)>POD_TAP_SLOP) return none;
        }
        if (live_grid(u) && swiped(u,x,y,now_ms)) {
            *changed = true;
            return x > u->start_x ? chief_press(u,CHIEF_HOME,now_ms) : none;
        }
        if (chief_home(u) && !c->sending && !c->thinking && !c->proposal && swiped(u,x,y,now_ms)) {
            *changed = true;
            if (c->reading) return chief_press(u,CHIEF_BACK,now_ms);
            if (c->decisions) return x < u->start_x ? chief_press(u,CHIEF_BACK,now_ms) : none;
            pod_out_t stop = c->recording ? chief_press(u,CHIEF_CANCEL,now_ms) : none;
            (void)chief_press(u,x < u->start_x ? CHIEF_TEAM : CHIEF_DECISIONS,now_ms);
            return stop;
        }
        if (up && chief_home(u)) {
            *changed = true;
            const bool later = !c->decisions && !c->recording && !c->thinking && !c->text[0] && c->focus.kind[0];
            return chief_press(u,c->recording ? CHIEF_CANCEL : later ? CHIEF_LATER : CHIEF_DISMISS,now_ms);
        }
        if (tap && u->hit.action == POD_A_NEED) {
            *changed = true;
            if (live_grid(u) && now_ms-u->down_ms >= 500) {
                // Hold a waiting worker just like any other worker. Never open a notification.
                for (int i=0;i<u->model.needs.count;i++) {
                    const ht_need_t *row = &u->model.needs.row[i];
                    if (!strcmp(row->id,u->hit.id)) {
                        pod_nav_follow(&u->nav,&u->model,row->agent,now_ms);
                        break;
                    }
                }
                return none;
            }
            if (question_blocked(u,now_ms)) return none;
            if (c->team) (void)chief_press(u,CHIEF_HOME,now_ms);
            (void)chief_press(u,CHIEF_NEWS,now_ms);
            u->chief_op = "question";
            return none;
        }
        if (tap && u->hit.action == POD_A_CHIEF) {
            *changed = true;
            const bool listening = c->recording && !c->sending && u->hit.arg==CHIEF_SEND;
            if (chief_home(u) && !c->reading && !c->proposal && !c->thinking &&
                (u->hit.arg==CHIEF_TALK || (listening && !c->first_sound))) {
                int first = -1;
                ht_needs_waiting(&u->model.needs,&first);
                const bool priority = c->focus.id && c->focus.kind[0];
                if (u->second_tap) {
                    if (first<0 && !priority) return none;
                    if (!listening && !c->quiet && question_blocked(u,now_ms)) return none;
                    pod_out_t stop = listening ? chief_press(u,CHIEF_CANCEL,now_ms) : none;
                    if (!c->quiet) (void)chief_press(u,CHIEF_NEWS,now_ms);
                    else if (first>=0) (void)chief_press(u,CHIEF_DECISIONS,now_ms);
                    else {
                        u->model.chief.reading = true;
                        u->model.chief.started = now_ms;
                    }
                    return stop;
                }
                // Leave time for a second tap on amber without starting an empty voice turn.
                if (first>=0 || (priority && (!listening || c->cue_focus))) {
                    u->talk_after = now_ms+250;
                    return none;
                }
                if (listening && c->cue_focus) return none;
            }
            return chief_press(u, u->hit.arg, now_ms);
        }
        if (chief_home(u)) return none;
    }
    if (!was || u->dragging || !u->hit_valid || !inside(&u->hit, x, y)) return none;
    // The list can have changed since the scene was drawn: a hit that names its agent or tab is resolved now.
    int arg = u->hit.arg;
    if (u->hit.id[0] && u->hit.action == POD_A_FOLLOW) {
        arg = -1;
        for (int i = 0; i < u->model.agent_count; i++) if (!strcmp(u->model.agents[i].id, u->hit.id)) { arg = i; break; }
    } else if (u->hit.id[0] && (u->hit.action == POD_A_OPEN_TAB || u->hit.action == POD_A_ENTER_TAB)) {
        arg = -1;
        for (int i = 0; i < u->model.tab_count; i++) if (!strcmp(u->model.tabs[i].id, u->hit.id)) { arg = i; break; }
    } else if (u->hit.id[0] && u->hit.action == POD_A_PICK_APP) {
        arg = -1;
        for (int i = 0; i < u->model.app_count; i++)
            if (!strcmp(u->model.apps[i].id, u->hit.id) && u->model.apps[i].count) { arg = i; break; }
    }
    if (arg == -1 && u->hit.id[0]) { *changed = true; return none; }   // what it named is gone: redraw, open nothing
    if ((u->hit.action == POD_A_OPEN_TAB || u->hit.action == POD_A_PICK_APP) && live_grid(u)) {
        // Load the app's sessions into Live without entering the legacy single-agent room.
        u->nav.team_app = u->hit.action == POD_A_PICK_APP;
        pod_copy_str(u->nav.team_id,sizeof u->nav.team_id,u->hit.id);
        u->nav.members_y = 0;
        *changed = true;
        if (u->nav.team_app && strcmp(u->model.app_shown,u->hit.id))
            return out_of(POD_FX_APP_PICK,u->hit.id,"");
        return none;
    }
    if (u->hit.action == POD_A_FOLLOW && (focused_agent(u) || (u->nav.depth == 1 && top(u)->scroll == POD_HOME_WORKING))) {
        const pod_agent_t *a = &u->model.agents[arg];
        *changed = true;
        if (a->state == POD_OFFLINE) {
            pod_ui_notice(u, "That machine is offline", now_ms);
            return none;
        }
        set_id(u->nav.selected_key, a->id);
        if (focused_agent(u) && (uint32_t)(now_ms-u->down_ms)>=500) return none;
        // The first tap starts a note. Only another tap on that agent sends it.
        if ((uint32_t)(now_ms - u->down_ms) < 500) {
            struct pod_chief *c = &u->model.chief;
            if (!(a->caps & POD_CAP_V)) return out_of(POD_FX_AGENT_OPEN, a->id, "");
            if (u->voice_out || c->recording) return none;
            set_id(c->direct, a->id);
            c->chat = c->sending = false;
            c->recording = true;
            c->sent_until = c->first_sound = c->last_sound = 0;
            c->started = now_ms;
            return out_of(POD_FX_VOICE_BEGIN, a->id, "");
        }
    }
    *changed = true;
    return pod_nav_act(&u->nav,&u->model,u->hit.action,arg,now_ms);
}

pod_out_t pod_ui_touch_cancel(pod_ui_t *u)
{
    u->talk_after = 0;
    pod_out_t none;
    memset(&none, 0, sizeof none);
    if (u->scroll_begun) { ht_scroll_cancel(&u->scroll); u->scroll_begun = false; }
    u->down = false;
    u->cancelled = true;
    u->hit_valid = false;
    u->ban_touch = u->band_touch = false;
    if (u->ask_press) u->dirty = true;   // the pressed look goes; the two stay open
    u->ask_pet = u->ask_press = false;
    // A recording a tap started does not depend on this contact: it stays open, and the next tap sends it.
    u->talk_armed = u->bar = false;
    if (!pod_ui_talking(u)) u->hands_free = false;
    return none;
}

// ---- voice and clock ---------------------------------------------------------------------------------------

uint32_t pod_ui_banner_shown_ms(const pod_ui_t *u) { return u->ban_until - (uint32_t)POD_TOAST_MS; }

bool pod_ui_talking(const pod_ui_t *u)
{
    const pod_frame_t *f = top(u);
    return u->model.chief.recording || (f && f->view == POD_V_TALK);
}


void pod_ui_talk_over(pod_ui_t *u, uint32_t now_ms)
{
    if (u->model.chief.recording) {
        u->model.chief.recording = u->model.chief.sending = u->model.chief.chat = false;
        return;
    }
    if (u->nav.card.replying) {   // the card's Reply is drawn by the card, not by a TALK frame
        pod_ui_reply_over(u, NULL, now_ms);
        return;
    }
    pod_nav_talk_over(&u->nav);   // back on the screen TALK came from, same stack; no ABORT: nothing records
    u->hands_free = false;
}

void pod_ui_unsend(pod_ui_t *u, uint32_t now_ms)
{
    pod_nav_unsend(&u->nav);
    pod_ui_notice(u, "Not sent", now_ms);
}

// In pod_ui_render's and ph_render's order, so the name is what those draw.
const char *pod_ui_screen_name(const pod_ui_t *u)
{
    if (u->ota) return "ota";
    if (u->waiting_for_host) return "waiting";
    if (u->pairing) return "pairing";
    if (u->model.chief.decisions) return "decisions";
    if (focused_agent(u)) return "agent";
    if (u->model.chief.team) return "live";
    return u->model.chief.recording ? "listen" : "chief";
}

bool pod_ui_pet_on_screen(const pod_ui_t *u)
{
    return u->model.chief.team;
}

static uint32_t edge_ms(const pod_ui_t *u, uint32_t now_ms)
{
    uint32_t edge = pod_view_next_ms(&u->nav,&u->model,now_ms);
    if (u->notice_on) {   // a notice clears on time, not at the pet's next step
        int32_t left = (int32_t)(u->notice_until - now_ms);
        if (left < 1) left = 1;
        if ((uint32_t)left < edge) edge = (uint32_t)left;
    }
    return edge;
}

uint32_t pod_ui_wake_ms(const pod_ui_t *u, uint32_t now_ms) { return edge_ms(u, now_ms); }

bool pod_ui_clock_tick(pod_ui_t *u, uint32_t now_ms)
{
    // clock_stamp is the time of the next edge. Due: redraw and set the next. A screen whose edge comes sooner than the
    // one waited for (a pet after a quiet screen) also redraws now. A Clarify whose 80 s are over ends first, so its edge
    // is gone from the next one.
    const bool unanswered = ht_needs_tick(&u->model.needs, now_ms);
    if (unanswered) u->dirty = true;
    const bool toasted = toast_due(u, now_ms);   // a card or Talk that held a toast may have just closed
    const bool unheard = u->ask_out[0] && (int32_t)(now_ms - u->ask_out_ms) >= POD_ASK_ANSWER_MS;
    if (unheard) {   // as a refusal
        char agent[ID_MAX];
        pod_copy_str(agent, sizeof agent, u->ask_out);
        (void)pod_ui_ask_done(u, agent, ASK_WIRE[u->ask_out_kind], false, now_ms);
    }
    uint32_t next = now_ms + edge_ms(u, now_ms);
    bool due = (int32_t)(now_ms - u->clock_stamp) >= 0, sooner = (int32_t)(next - u->clock_stamp) < 0;
    if (due || sooner) u->clock_stamp = next;
    return due || sooner || unanswered || toasted ||  unheard;
}

// ---- the library sweep -------------------------------------------------------------------------------------

bool pod_ui_sweeping(const pod_ui_t *u) { return u->sweep.active; }

bool pod_ui_sweep_due(const pod_ui_t *u, uint32_t now_ms)
{
    if (!u->model.linked) return false;
    if (u->sweep.active) return (int32_t)(now_ms - u->sweep.started_ms) > (int32_t)POD_SWEEP_MS;   // stalled: start over
    return u->sweep.restart || !u->sweep.ever || (int32_t)(now_ms - u->sweep.started_ms) >= (int32_t)POD_SWEEP_MS;
}

void pod_ui_sweep_begin(pod_ui_t *u, uint32_t now_ms)
{
    u->sweep.active = true;
    u->sweep.ever = true;
    u->sweep.restart = false;
    u->sweep.last_next = 0;
    u->sweep.started_ms = now_ms;
    pod_model_library_begin(&u->model);
}

void pod_ui_sweep_abort(pod_ui_t *u) { u->sweep.active = false; }

pod_out_t pod_ui_library_rows(pod_ui_t *u, const pod_library_row_t *rows, int count, uint32_t now_ms)
{
    for (int i = 0; i < count; i++)
        pod_model_library_row(&u->model, rows[i].id, rows[i].name, rows[i].engine, rows[i].machine, rows[i].status,
                              rows[i].age_s, now_ms);
    rebuild_tabs(u);   // new agents may be members of a tab
    return synced(u);
}

int pod_ui_library_page(pod_ui_t *u, const pod_library_row_t *rows, int count, int offset, int total,
                        uint32_t now_ms, pod_out_t *fx)
{
    pod_out_t o = pod_ui_library_rows(u, rows, count, now_ms);
    int next = offset + count;
    // The daemon clamps an offset past the last full page, so the page's own offset + count is where it ended.
    if (!u->sweep.active || count <= 0 || next >= total || next <= u->sweep.last_next) {
        if (u->sweep.active) {
            pod_model_library_end(&u->model);
            rebuild_tabs(u);
            pod_out_t e = synced(u);
            if (o.fx == POD_FX_NONE) o = e;
            u->sweep.active = false;
        }
        next = -1;
    } else {
        u->sweep.last_next = next;
    }
    if (fx) *fx = o;
    return next;
}

void pod_ui_notice(pod_ui_t *u, const char *text, uint32_t now_ms)
{
    pod_copy_str(u->notice, sizeof u->notice, text);
    u->notice_until = now_ms + 3000;
    u->notice_on = u->notice[0] != 0;
    u->notice_bad = u->notice_toast = false;
    u->dirty = true;
}

void pod_ui_notice_bad(pod_ui_t *u, const char *text, uint32_t now_ms)
{
    pod_ui_notice(u, text, now_ms);
    u->notice_bad = true;
}

// The waiting toast as the notice once no card or Talk holds it; taken either way, so a stale one is gone, not shown.
static bool toast_due(pod_ui_t *u, uint32_t now_ms)
{
    if (!u->toast_wait[0] || u->nav.card.up || pod_ui_talking(u)) return false;
    const bool fresh = (int32_t)(now_ms - u->toast_wait_ms) <= PRO_TOAST_WAIT_MS;
    if (fresh) {
        pod_ui_notice(u, u->toast_wait, now_ms);
        u->notice_toast = true;
    }
    u->toast_wait[0] = 0;
    return fresh;
}

bool pod_ui_toast(pod_ui_t *u, const char *text, uint32_t now_ms)
{
    pod_copy_str(u->toast_wait, sizeof u->toast_wait, text);
    u->toast_wait_ms = now_ms;
    return toast_due(u, now_ms);
}

void pod_ui_ota(pod_ui_t *u, const char *from, const char *to, int pct, bool restarting)
{
    if (pct < 0) {
        u->ota = false;
    } else {
        if (!u->ota) pod_ui_touch_cancel(u);   // a contact under way when it came up ends with it
        u->ota = true;
        pod_copy_str(u->ota_from, sizeof u->ota_from, from ? from : "");
        pod_copy_str(u->ota_to, sizeof u->ota_to, to ? to : "");
        u->ota_pct = pct > 100 ? 100 : pct;
        u->ota_restarting = restarting;
    }
    u->dirty = true;
}

bool pod_ui_updating(const pod_ui_t *u) { return u->ota; }

// ---- following the host ------------------------------------------------------------------------------------

static bool follow_now(pod_ui_t *u, const char *id, uint32_t now_ms)
{
    if (pod_ui_talking(u)) return true;   // recording: dropped, not kept
    // A desktop focus change must not close the list or the keys while someone is choosing.
    if (u->model.linked && top(u)->view == POD_V_INBOX) return true;
    if (u->model.linked && u->nav.depth == 1 && top(u)->scroll == POD_HOME_WORKING) {
        if (!u->down && strcmp(u->nav.selected_key, id)) {
            set_id(u->nav.selected_key, id);
            u->dirty = true;
        }
        return true;
    }
    // They are driving: a touch within the quiet window. On the Tabs screen itself there is nothing to disturb (the usual way
    // there is a tap on Tabs, then the hand goes to the desktop app), so only the daemon's echo of the device's own last
    // move (POD_FOLLOW_ECHO_MS) is ignored there; elsewhere the full window protects what the person is reading.
    uint32_t quiet = u->nav.depth <= 1 ? POD_FOLLOW_ECHO_MS : POD_FOLLOW_QUIET_MS;
    // The pick's tap is no reason to drop the focus that answers it, nor a touch before the Mac brought another app to the
    // front over the room (follows_front_app): one of that app's agents, within POD_LANDING_MS, before its ring or after the
    // room opened.
    const pod_agent_t *a = pod_model_find(&u->model, id);
    const char *app = u->landing[0] ? u->landing : u->landed;
    const bool answer = app[0] && a && !strcmp(a->host, app) && (int32_t)(now_ms - u->landing_ms) < POD_LANDING_MS;
    const pod_agent_t *ring[1];
    if (answer && u->landing[0] && pod_app_agents(&u->model, u->landing, ring, 1) < 1) {   // before the ring: it opens in the ring when the ring lands
        set_id(u->pending_focus, id);
        u->pending_focus_ms = now_ms;
        return true;
    }
    if (!answer && u->touched && (int32_t)(now_ms - u->last_touch_ms) < (int32_t)quiet) return true;
    if (u->down) return true;
    if (pod_nav_follow(&u->nav, &u->model, id, now_ms)) {
        u->scroll_px = 0;
        u->dirty = true;
        u->started = true;   // a focus that landed: the start never overrides it
        u->followed = true;
        u->followed_ms = now_ms;
        u->landing[0] = 0;   // the host chose the agent: a ring landing later does not move off it
        glass_moved(u);
    }
    return true;
}

static void apply_pending_focus(pod_ui_t *u)
{
    if (!u->pending_focus[0]) return;
    uint32_t now_ms = u->model.clock_ms;
    if ((int32_t)(now_ms - u->pending_focus_ms) > (int32_t)POD_FOLLOW_PENDING_MS) { u->pending_focus[0] = 0; return; }
    if (!pod_model_find(&u->model, u->pending_focus)) return;
    char id[ID_MAX];
    memcpy(id, u->pending_focus, ID_MAX);
    u->pending_focus[0] = 0;
    follow_now(u, id, now_ms);
}

// The picked app's ring is here (the app shown, with agents): its first agent's room, with no agent.open, since the pick
// already brought the app forward. Run by every feed, so whichever brings the ring last (apps or the roster) opens it.
static void land(pod_ui_t *u)
{
    if (!u->landing[0]) return;
    // Signed: the touch does not move the model's clock, so it can still be behind the tap's lift.
    if ((int32_t)(u->model.clock_ms - u->landing_ms) >= POD_LANDING_MS) { u->landing[0] = 0; return; }   // the daemon ignored it
    if (!pod_nav_open_app(&u->nav, &u->model, u->landing)) return;
    memcpy(u->landed, u->landing, sizeof u->landed);
    u->landing[0] = 0;
    u->dirty = true;
    glass_moved(u);
}

pod_out_t pod_ui_focus(pod_ui_t *u, const char *agent_id, uint32_t now_ms)
{
    pod_out_t none;
    memset(&none, 0, sizeof none);
    if (!agent_id || !*agent_id) return none;
    pod_model_clock(&u->model, now_ms);
    if (!pod_model_find(&u->model, agent_id)) {   // not in the roster yet: apply when it arrives
        set_id(u->pending_focus, agent_id);
        u->pending_focus_ms = now_ms;
        return none;
    }
    u->pending_focus[0] = 0;
    follow_now(u, agent_id, now_ms);
    return none;
}

void pod_ui_navigated(pod_ui_t *u, uint32_t now_ms)
{
    u->started = true;
    u->landing[0] = u->landed[0] = 0;   // a press is the person driving, as a touch is
    u->touched = true;                   // and the round counts it as one (ui_boot_pressed): the quiet starts over
    u->last_touch_ms = now_ms;
    u->nav.card.clarify_shut = false;    // a Clarify's answer moves nothing from under the person
}

static void show_keys(pod_ui_t *u)
{
    if (top(u)->scroll != POD_HOME_WORKING) u->nav.work_page = 0;
    u->nav.stack[0].scroll = POD_HOME_WORKING;
    u->nav.home_app[0] = 0;
    u->nav.home_tabs = false;   // Teams starts at the outer level when other apps are connected.
}

pod_out_t pod_ui_back(pod_ui_t *u, uint32_t now_ms)
{
    if (focused_agent(u)) return live_board(u,now_ms);
    return chief_press(u,CHIEF_HOME,now_ms);
}

bool pod_ui_start(pod_ui_t *u, uint32_t now_ms)
{
    const pod_frame_t *t = top(u);
    (void)now_ms;
    if (u->started || !u->model.linked || u->ota || u->down) return false;
    if (u->nav.depth != 1 || !t || t->view != POD_V_TABS) { u->started = true; return false; }   // the person is already somewhere: never yank them
    show_keys(u);
    u->started = true;
    u->dirty = true;
    glass_moved(u);
    return true;
}

// ---- notifications -----------------------------------------------------------------------------------------

bool pod_ui_notify(pod_ui_t *u, const char *agent_id, pod_tier_t tier, bool awake, uint32_t now_ms)
{
    return pod_ui_notify_text(u, agent_id, tier, NULL, false, awake, now_ms);
}

bool pod_ui_notify_text(pod_ui_t *u, const char *agent_id, pod_tier_t tier, const char *text, bool question, bool awake, uint32_t now_ms)
{
    pod_model_clock(&u->model, now_ms);
    const pod_agent_t *a = pod_model_find(&u->model, agent_id);
    if (!a || tier == POD_TIER_SILENT) return false;
    const pod_frame_t *t = top(u);
    // Not under the card screen, which covers the room
    const bool looking = awake && !u->nav.card.up && t && (t->view == POD_V_AGENT || t->view == POD_V_RECAP) && !strcmp(t->agent, a->id);
    char joined[POD_UNREAD_TEXT];
    if (!text) {
        pod_model_recap_joined(a, joined, sizeof joined);
        text = joined;
    }
    if (question) pod_model_unread_ask(&u->model, a->id, a->name, text, now_ms);
    else pod_model_unread_add(&u->model, a->id, a->name, text, (int32_t)pod_agent_secs(a, now_ms), now_ms);
    u->dirty = true;
    if (looking) {   // its own room is on screen: shown in place, read at once, no toast; it still beeps (#5494: presence
        pod_model_unread_read(&u->model, a->id);   // never quiets a need)
        return tier == POD_TIER_ALERT;
    }
    // The toast (alert only): none over the update, nor over the bubble that says the same. It shows only over a room, never for
    // the agent it is, and not over Home, Notices or Talk; a toast raised for the next notice replaces this one.
    if (tier == POD_TIER_ALERT && !pod_ui_talking(u) && !u->ota) {
        const bool room = t && (t->view == POD_V_AGENT || t->view == POD_V_RECAP);
        if (room && strcmp(t->agent, a->id)) {
            pod_copy_str(u->ban_agent, sizeof u->ban_agent, a->id);
            u->ban_until = now_ms + POD_TOAST_MS;
            u->ban_on = true;
        }
    }
    return tier == POD_TIER_ALERT;
}

void pod_ui_notif_begin(pod_ui_t *u) { pod_model_unread_clear(&u->model); }

void pod_ui_notif_row(pod_ui_t *u, const char *agent_id, const char *name, const char *token, const char *summary, uint32_t now_ms)
{
    const pod_agent_t *a = pod_model_find(&u->model, agent_id);
    pod_model_unread_append(&u->model, agent_id, a && a->name[0] ? a->name : name, token, summary, now_ms);
}

void pod_ui_notif_end(pod_ui_t *u) { u->dirty = true; }

bool pod_ui_notif_seen(pod_ui_t *u, const char *agent_id, const char *token)
{
    bool gone = pod_model_unread_seen(&u->model, agent_id, token);
    if (gone) u->dirty = true;
    return gone;
}

int pod_ui_take_reads(pod_ui_t *u, pod_read_out_t out[], int max) { return pod_model_take_reads(&u->model, out, max); }

// ---- Needs you cards ---------------------------------------------------------------------------------------
// The card's rules are pod_card.c's; these apply what it says to the glass, the contact and the nav.

bool pod_ui_card_up(const pod_ui_t *u) { return u->nav.card.up; }

// The page under the finger went: the rest of the contact is for nobody, and its lift is no tap.
static void contact_drop(pod_ui_t *u)
{
    if (!u->down) return;
    if (u->scroll_begun) { ht_scroll_cancel(&u->scroll); u->scroll_begun = false; }
    u->cancelled = true;
}

static void card_apply(pod_ui_t *u, const pod_card_res_t *r)
{
    if (r->drop) contact_drop(u);
    if (r->redraw) u->dirty = true;
}

bool pod_ui_needs(pod_ui_t *u, const ht_need_t *rows, int count, uint32_t now_ms)
{
    pod_card_res_t r;
    const bool rings = pod_card_needs(&u->model, &u->nav.card, rows, count, now_ms, &r);
    struct pod_chief *c = &u->model.chief;
    if (c->decisions) {
        const int waiting = ht_needs_waiting(&u->model.needs,NULL);
        const int end = waiting > POD_DECISIONS_VISIBLE ? waiting-POD_DECISIONS_VISIBLE : 0;
        if (c->decision_first>end) c->decision_first=end;
    }
    card_apply(u, &r);
    return rings;
}

void pod_ui_needs_on(pod_ui_t *u, bool needs, bool text, bool ignore, uint32_t now_ms)
{
    pod_card_res_t r;
    pod_card_needs_on(&u->model, &u->nav.card, needs, text, now_ms, &r);
    u->nav.card.ignore_on = needs && ignore;
    card_apply(u, &r);
}

void pod_ui_needs_text(pod_ui_t *u, const char *id, const char *text)
{
    if (pod_card_needs_text(&u->model, id, text)) u->dirty = true;
}


// pro_app calls this after every lock, the clock's too (pod_card_take_text_asks).
int pod_ui_take_text_asks(pod_ui_t *u, uint32_t now_ms, char out[2][16])
{
    return pod_card_take_text_asks(&u->model, &u->nav.card, now_ms, out);
}

bool pod_ui_card_aside(pod_ui_t *u, uint32_t now_ms)
{
    pod_card_res_t r;
    const bool closed = pod_card_aside(&u->model, &u->nav.card, now_ms, &r);
    card_apply(u, &r);
    return closed;
}

bool pod_ui_replying(const pod_ui_t *u) { return u->nav.card.replying; }

bool pod_ui_reply_reached(pod_ui_t *u, const char *agent_id, uint32_t now_ms)
{
    pod_card_res_t r;
    if (!pod_card_reply_reached(&u->model, &u->nav.card, agent_id, now_ms, &r)) return false;
    card_apply(u, &r);
    if (r.face[0]) pod_nav_follow(&u->nav, &u->model, r.face, now_ms);   // the agent's screen, which the card closed over
    return true;
}

void pod_ui_reply_over(pod_ui_t *u, const char *error, uint32_t now_ms)
{
    pod_card_res_t r;
    pod_card_reply_over(&u->model, &u->nav.card, error, now_ms, &r);
    card_apply(u, &r);
}

bool pod_ui_clarify(pod_ui_t *u, const char *row, const char *agent, const char *request, uint32_t now_ms)
{
    pod_card_res_t r;
    const bool sent = pod_card_clarify(&u->model, &u->nav.card, row, agent, request, now_ms, &r);
    card_apply(u, &r);
    return sent;
}

void pod_ui_clarify_unsent(pod_ui_t *u, const char *row, const char *request)
{
    pod_card_res_t r;
    pod_card_clarify_unsent(&u->model, &u->nav.card, row, request, &r);
    card_apply(u, &r);
}

void pod_ui_pick_sent(pod_ui_t *u, const char *row, bool went)
{
    pod_card_res_t r;
    pod_card_pick_sent(&u->model, &u->nav.card, row, went, &r);
    card_apply(u, &r);
}

void pod_ui_clarify_result(pod_ui_t *u, const char *id, const char *request, bool ok, const char *message, uint32_t now_ms)
{
    pod_card_res_t r;
    pod_card_clarify_result(&u->model, &u->nav.card, id, request, ok, message, now_ms, &r);
    card_apply(u, &r);
    if (r.face[0]) pod_nav_follow(&u->nav, &u->model, r.face, now_ms);   // the agent's screen, which the card closed over
}

// ---- the two asks (#5643) ------------------------------------------------------------------------------------

void pod_ui_asks_on(pod_ui_t *u, bool on)
{
    if (u->asks_on == on) return;
    u->asks_on = on;
    if (!on && u->ask_open) asks_shut(u);
    u->dirty = true;   // the pet's hit comes or goes
}

bool pod_ui_asks_close(pod_ui_t *u)
{
    if (!u->ask_open) return false;
    asks_shut(u);
    return true;
}

bool pod_ui_ask_sending(const pod_ui_t *u) { return pod_ui_talking(u) && u->nav.sending && u->nav.asked; }

bool pod_ui_voice_out(pod_ui_t *u, bool out)
{
    if (u->voice_out == out) return false;
    u->voice_out = out;
    return true;
}

void pod_ui_ask_went(pod_ui_t *u, const char *ask)
{
    uint32_t *sent = !strcmp(ask, ASK_WIRE[1]) ? &u->asks_needs : &u->asks_status;
    if (*sent < UINT32_MAX) (*sent)++;
}

pod_out_t pod_ui_ask_done(pod_ui_t *u, const char *agent, const char *ask, bool ok, uint32_t now_ms)
{
    pod_out_t none;
    memset(&none, 0, sizeof none);
    if (!agent || !ask || !u->ask_out[0] || strcmp(agent, u->ask_out) || strcmp(ask, ASK_WIRE[u->ask_out_kind])) return none;
    u->ask_out[0] = 0;
    if (ok) return pod_ui_sent(u, agent, now_ms);   // as a voice the daemon took: Working until its turn speaks
    if (u->asks_failed < UINT32_MAX) u->asks_failed++;
    // As a voice that never went: "Not sent", and its own sending screen, while it is up, back to the screen it came
    // from. Over a voice's screen (the person moved on to Talk or a card's Reply, recording or sending) it is left
    // silent, but for the count and pro_app's log line: a bare "Not sent" there would read as that voice's.
    if (pod_ui_ask_sending(u) && !strcmp(u->nav.sent_agent, agent)) pod_ui_unsend(u, now_ms);
    else if (!pod_ui_talking(u) && !u->nav.card.replying) pod_ui_notice(u, "Not sent", now_ms);
    return none;
}
