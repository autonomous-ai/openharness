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
static bool toast_fits(const pod_ui_t *u);
static bool toast_due(pod_ui_t *u, uint32_t now_ms);
static bool same_screen(const pod_ui_t *u);
// The Inbox mode (the Needs mode): ph_render draws its screens by the model's mode, so the glue reads the same.
static bool needs_mode(const pod_ui_t *u) { return u->model.mode == POD_MODE_NEEDS; }

void pod_ui_render(pod_ui_t *u, ht_scene_t *scene, uint32_t now_ms)
{
    u->frame.scene = scene;
    u->frame.hit_count = 0;
    pod_model_clock(&u->model, now_ms);
    pod_pet_season(pod_xmas_on(&u->model.wall, now_ms));   // the holiday look: the one place it is switched, by the local date
    if (u->ota) {   // the update owns the glass: no stack, no banner, no notice pill
        u->frame.banner = false;
        ph_view_ota(&u->frame, u->ota_from, u->ota_to, u->ota_pct, u->ota_restarting);
        u->seen_revision = u->model.revision;
        u->dirty = false;
        return;
    }
    pod_nav_flip_recaps(&u->nav, &u->model);   // the clock alone can end a stale Working: show the recap it opens on
    if (!same_screen(u)) u->nav.drag_px = 0;   // a drag holds only its own list: one a feed put under the finger rests on its row
    // The banner shows while its entry is still unread, the time has not run out, the cable is up and nobody is recording.
    const pod_unread_t *ban = NULL;
    if (u->ban_on && (int32_t)(now_ms - u->ban_until) >= 0) u->ban_on = false;
    if (u->ban_on && !(ban = pod_model_unread_find(&u->model, u->ban_agent))) u->ban_on = false;
    u->frame.banner = ban && u->model.linked && !pod_ui_talking(u) && toast_fits(u);   // the toast, only over a room
    pod_render(&u->frame, &u->nav, &u->model, now_ms);
    if (u->frame.banner) {   // over everything, with the hit on top
        ph_toast(&u->frame, &u->model, ban, pod_ui_banner_shown_ms(u), now_ms);
    }
    if (u->notice_on && (int32_t)(now_ms - u->notice_until) >= 0) u->notice_on = false;
    // A toast never stands over a card or Talk that came up after it: it ends there (an update's notice stays).
    if (u->notice_on && u->notice_toast && (u->nav.card.up || pod_ui_talking(u))) u->notice_on = false;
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
static void card_close(pod_ui_t *u, uint32_t now_ms);
static void card_open(pod_ui_t *u, const char *id, uint32_t now_ms);
static void card_apply(pod_ui_t *u, const pod_card_res_t *r);
static bool needs_root_page(pod_ui_t *u, uint32_t now_ms);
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
    // The next link's ring is not this pick's, nor its agents this focus's.
    if (!up) { pod_ui_sweep_abort(u); u->landing[0] = u->landed[0] = u->pending_focus[0] = 0; }
    if (!up && u->model.linked) {   // the glass goes to the first screen by itself, as the round dial's view goes HOME while not connected
        if (u->nav.depth > 1) {   // any room closes for Home; the Inbox mode's lists and Talk's frame for its root
            // From Talk its abort is moot: pro_app ended the recording without telling the dead cable.
            (void)pod_nav_act(&u->nav, &u->model, needs_mode(u) ? POD_A_NEEDS_HOME : POD_A_TABS, 0, u->model.clock_ms);
            u->room_lost = true;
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
    if (up && !u->model.linked) {   // a real down -> up transition: the start runs again on this link on swarms this link brings
        u->started = u->room_lost;   // unless the drop closed a room: the person was somewhere, and the link back lands on Home
        u->room_lost = false;
        u->fresh_swarms = false;
        u->sw_prev_valid = false;
    }
    pod_model_link(&u->model, up);
    return synced(u);
}

pod_out_t pod_ui_screen(pod_ui_t *u, pod_mode_t mode, uint32_t now_ms)
{
    pod_out_t none;
    memset(&none, 0, sizeof none);
    if (!pod_model_mode(&u->model, mode)) return none;
    card_close(u, now_ms);   // its rows go aside: the Inbox's root opens the first again
    const pod_card_t card = u->nav.card;   // a Clarify's request and the texts to ask outlive the stack
    if (mode == POD_MODE_NEEDS) pod_nav_init_needs(&u->nav, &u->model);
    else pod_nav_init(&u->nav);
    u->nav.card = card;
    u->nav.card.sent_check = false;          // the Reply's check was the other mode's screen
    u->ban_on = false;                       // so was Pets' toast, ended as when the glass moves by itself; its entry stays unread
    u->hands_free = false;
    u->started = true;                       // Pets Home is the person's: the start never moves them off it
    u->landing[0] = u->landed[0] = 0;        // a pick's wait was for the other mode's screen
    (void)needs_root_page(u, now_ms);
    u->dirty = true;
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
    if (u->model.linked && !u->started) {   // the first swarms of this link: the start may act on them (never on the last link's retained ones)
        u->fresh_swarms = true;
        if (!n || !u->sw_member_count[0]) u->started = true;   // tab 0 has no agents: no start on this link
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

// The notice toast shows only over a room (Agent or Recap) and never for the agent that room is: not over Home, Notices, Talk (recording or
// sending), the update or the card screen. The Inbox mode has none (D22a): none is raised there, and the switch ends Pets' (pod_ui_screen).
// The entry stays unread whatever happens to the toast.
static bool toast_fits(const pod_ui_t *u)
{
    const pod_frame_t *f = top(u);
    return u->ban_on && !u->ota && !u->nav.card.up && f && (f->view == POD_V_AGENT || f->view == POD_V_RECAP) &&
           strcmp(f->agent, u->ban_agent);
}

static bool scrolls(const pod_ui_t *u)
{
    const pod_frame_t *f = top(u);
    if (!f) return false;
    // Home pages sideways; the Inbox scrolls by rows; on a room or a recap a drag scrolls the host's pane, except one that began on a long
    // recap's bubble, which scrolls the bubble (recap_drag). The Inbox mode's lists follow the finger (list_follow).
    if (f->view == POD_V_TALK_LIST || f->view == POD_V_TABS_LIST || f->view == POD_V_AGENTS_LIST) return true;
    return f->view == POD_V_INBOX || f->view == POD_V_AGENT || f->view == POD_V_RECAP;
}
// Whether a vertical drag on this screen also goes to the host (the scroll sink): Agent and Recap scroll the agent's pane.
// The top band and the bottom zone keep their swipes (u->bar, u->edge); a long recap's bubble is the device's own scroll (recap_drag).
static bool host_scrolls(const pod_ui_t *u)
{
    const pod_frame_t *f = top(u);
    return f && (f->view == POD_V_AGENT || f->view == POD_V_RECAP);
}
// A horizontal swipe on the Agent, Recap and Talking screens steps panes, as on the round dial (swipe left = next, right =
// previous): travel >= POD_SW_MIN_PX, |dx| > 1.5 |dy|, released within POD_SW_MS or leaving at POD_SW_FLICK px/s.
// It is never also a tap or a Recap scroll. The Inbox mode's screens with the lists' ‹ (needs_back) swipe too, listening
// hands free included: right is a tap on the ‹, left nothing (#5143). A list there follows only a drag whose first move past
// the slop is not wide (sw_on), so a vertical drag is never a swipe and a sideways one never moves the list.
#define POD_SW_MIN_PX 60
#define POD_SW_MS 700
#define POD_SW_FLICK 600
static bool swipes(const pod_ui_t *u)
{
    const pod_frame_t *f = top(u);
    return f && (f->view == POD_V_AGENT || f->view == POD_V_RECAP || f->view == POD_V_TALK ||
                 f->view == POD_V_TABS || f->view == POD_V_INBOX);   // Home pages, the Inbox goes back
}
// The ‹ the Inbox mode draws over Tabs' list, the agents lists and Talk's frame (ph_needs_back): its hit on the glass, or NULL.
static const pod_hit_t *needs_back(const pod_ui_t *u)
{
    if (!needs_mode(u)) return NULL;
    for (int i = 0; i < u->frame.hit_count; i++)
        if (u->frame.hits[i].action == POD_A_BACK) return &u->frame.hits[i];
    return NULL;
}
// How far the header's bottom (#4844, POD_BAR_H without the band) moves down: it follows the room's name, which the Needs
// you band on the glass moves from PH_NAME_CY to PH_NAME_CY_BAND. The header still starts at y 0. ph_recap keeps the
// recap's bubble under that moved bottom, which it knows as PH_HEAD_END_BAND.
_Static_assert(POD_BAR_H + PH_NAME_CY_BAND - PH_NAME_CY == PH_HEAD_END_BAND, "PH_HEAD_END_BAND is the header's bottom with the band");
static int head_y(const pod_ui_t *u)
{
    for (int i = 0; i < u->frame.hit_count; i++)
        if (u->frame.hits[i].action == POD_A_NEED_BAND) return PH_NAME_CY_BAND - PH_NAME_CY;
    return 0;
}
// Tap to talk: only on the agent's own screens (Agent, Recap). Not in the top band or the header, not on the back crumb or the
// Notices hit, not on an agent that asks (voice stays refused there, so the tap does not arm and no notice fires).
// Returns the agent id the tap would talk to, or NULL.
// An agent with a question to answer here, which talking must not go around.
static bool asks_here(const pod_model_t *m, const pod_agent_t *a)
{
    return pod_model_eff(m, a) == POD_ASKING;
}

static const char *talk_target(const pod_ui_t *u)
{
    const pod_frame_t *f = top(u);
    if (!f || u->ban_touch) return NULL;
    if (u->start_y < head_y(u) + POD_BAR_H) return NULL;   // nothing in the top band or the header talks
    if (u->hit_valid && (u->hit.action == POD_A_BACK || u->hit.action == POD_A_INBOX)) return NULL;
    const char *id = (f->view == POD_V_AGENT || f->view == POD_V_RECAP) && f->agent[0] ? f->agent : NULL;
    if (!id) return NULL;
    const pod_agent_t *a = pod_model_find(&u->model, id);
    return a && !asks_here(&u->model, a) ? id : NULL;
}
// Tap on the header (#4844): the top of the agent's own screens (y 0 to head_y + POD_BAR_H) opens its app or terminal
// on the Mac, as the round dial's tap does; a tap below talks. Never hands free, on no hit: a back crumb, a bell, the
// toast or the Needs you band (inside the header's reach, its rectangle wins) keep their tap. An agent that asks here
// or whose machine is offline opens all the same, as on the round. Returns the agent id, or NULL.
static const char *head_target(const pod_ui_t *u)
{
    const pod_frame_t *f = top(u);
    if (!f || u->hands_free || u->hit_valid || u->start_y >= head_y(u) + POD_BAR_H) return NULL;
    if ((f->view != POD_V_AGENT && f->view != POD_V_RECAP) || !f->agent[0]) return NULL;
    return pod_model_find(&u->model, f->agent) ? f->agent : NULL;
}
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

// Scroll counts rows (pod_scroll_pitch px each), not pixels: travel accumulates, half a row of it steps one row,
// and the offset stays within the screen's last valid row. True when the offset moved.
static bool scroll_rows(pod_ui_t *u, int travel_px, uint32_t now_ms)
{
    int pitch = pod_scroll_pitch(&u->nav), max = pod_scroll_max(&u->nav, &u->model);
    if (pitch <= 0) return false;
    pod_frame_t *f = &u->nav.stack[u->nav.depth - 1];
    int row = f->scroll, before = row;
    u->scroll_px += travel_px;
    while (u->scroll_px >= pitch / 2 && row < max) { row++; u->scroll_px -= pitch; }
    while (u->scroll_px <= -(pitch / 2) && row > 0) { row--; u->scroll_px += pitch; }
    if ((row == max && u->scroll_px > 0) || (row == 0 && u->scroll_px < 0)) u->scroll_px = 0;   // pushing past an end
    if (row != before) pod_nav_act(&u->nav, &u->model, POD_A_SCROLL, row - before, now_ms);
    return row != before;
}

// The Inbox mode's lists follow the finger by the px instead (#5086): a row step every half row, with nothing drawn between, read
// as lag. The frame's scroll stays the row the list rests on until the lift (list_land); the drag is nav.drag_px off it, cut to the
// list's ends, so travel past an end is not kept and coming back moves the list at once. True when the list moved.
static bool list_follow(pod_ui_t *u, int travel_px)
{
    const int px = ph_needs_list_drag(&u->nav, &u->model, u->nav.drag_px + travel_px);
    if (px == u->nav.drag_px) return false;
    u->nav.drag_px = (int16_t)px;
    return true;
}
// The lift: the list lands on the row nearest where the finger left it; a screen a feed put under the finger rests where it was.
// True when a list was held off its row.
static bool list_land(pod_ui_t *u, uint32_t now_ms)
{
    if (!u->nav.drag_px) return false;
    const int row = ph_needs_list_rest(&u->nav, &u->model);
    u->nav.drag_px = 0;
    if (same_screen(u)) pod_nav_act(&u->nav, &u->model, POD_A_SCROLL, row - top(u)->scroll, now_ms);
    return true;
}

void pod_ui_scroll_sink(pod_ui_t *u, ht_scroll_emit_t emit, void *ctx, bool reversed)
{
    u->scroll_emit = emit;
    u->scroll_ctx = ctx;
    u->scroll_reversed = reversed;
}

// A tap on the toast: open Notices, which lists the entry.
static pod_out_t banner_open(pod_ui_t *u, uint32_t now_ms)
{
    u->ban_on = false;
    return pod_nav_act(&u->nav, &u->model, POD_A_INBOX, 0, now_ms);   // the toast opens Notices, which lists the entry
}

// The armed tap's screen and agent are still those of its DOWN: false when either changed under the finger.
static bool armed_here(const pod_ui_t *u)
{
    const pod_frame_t *t = top(u);
    return t && u->nav.depth == u->talk_depth && t->view == u->talk_view && t->agent[0] && !strcmp(t->agent, u->talk_agent);
}

// The tap's lift: talk to the agent on screen. An offline machine gets the notice instead. It runs from the touch
// samples (pod_ui_touch), the one task that also ends or aborts the recording, so a begin can never be overtaken by its end.
static pod_out_t talk_fire(pod_ui_t *u, uint32_t now_ms)
{
    pod_out_t none;
    memset(&none, 0, sizeof none);
    if (!armed_here(u)) return none;   // not this tap's any more
    char id[ID_MAX];
    pod_copy_str(id, sizeof id, u->talk_agent);
    const pod_agent_t *ag = pod_model_find(&u->model, id);
    if (!ag || asks_here(&u->model, ag)) return none;
    if (!(ag->caps & POD_CAP_V)) {   // before offline: the app's limit holds wherever the machine is
        pod_ui_notice(u, pod_host_see_it(ag->host), now_ms);
        u->notice_until = now_ms + POD_SEE_IT_MS;
        return none;
    }
    if (ag->state == POD_OFFLINE) {
        pod_ui_notice(u, "That machine is offline", now_ms);
        return none;
    }
    pod_out_t o = pod_nav_act(&u->nav, &u->model, POD_A_TALK, 0, now_ms);
    if (o.fx != POD_FX_VOICE_BEGIN) {
        u->dirty = true;
        return none;
    }
    u->hands_free = true;   // a later tap sends
    u->dirty = true;
    return o;
}

// ---- touch on the card screen. While it is up a contact is the card's alone, from the hits of its last frame
// (ph_view_need): nothing under it talks, scrolls a pane or opens Notices.

static pod_out_t out_of(pod_effect_t fx, const char *agent, const char *row)
{
    pod_out_t o;
    memset(&o, 0, sizeof o);
    o.fx = fx;
    pod_copy_str(o.agent, sizeof o.agent, agent);
    pod_copy_str(o.row, sizeof o.row, row);
    return o;
}

// The header tap's lift (head_target): agent.open with no row and no swipe, the round dial's tap. The glass stays.
static pod_out_t head_open(const pod_ui_t *u)
{
    const bool on = armed_here(u) && pod_model_find(&u->model, u->talk_agent);
    return out_of(on ? POD_FX_AGENT_OPEN : POD_FX_NONE, on ? u->talk_agent : "", "");
}

static void card_down(pod_ui_t *u, int y, uint32_t now_ms)
{
    const pod_card_t *c = &u->nav.card;
    u->bar = u->talk_armed = false;
    u->edge = !c->replying && y >= POD_BOTTOM_Y;
    u->sw_ok = !c->replying;
    // A page that just came by itself is not what the finger meant; but for the Inbox mode's swipe up to Talk, which presses
    // nothing on the page (plan B9: the card goes aside with no dead time): that contact keeps its swipe up alone, no tap,
    // page turn or letter scroll.
    const bool dead = ht_needs_dead(&u->model.needs, now_ms, now_ms);
    u->cancelled = dead && !(u->edge && needs_mode(u));
    if (dead) {
        memset(&u->hit, 0, sizeof u->hit);
        u->hit_valid = u->sw_ok = false;
    }
    if (c->replying && !c->reply_sending) {   // the send tap is the whole screen's, even before the scene is drawn
        memset(&u->hit, 0, sizeof u->hit);
        u->hit.w = POD_W;
        u->hit.h = POD_W;
        u->hit.action = POD_A_TALK;
        u->hit_valid = true;
    }
}

// A vertical drag that began on the letter or the name scrolls the page; no host pane hears it.
static void card_drag(pod_ui_t *u, int y, bool *changed)
{
    ht_needs_t *n = &u->model.needs;
    const ht_need_t *page = pod_card_hit_page(&u->model, u->hit.id);
    if (u->sw_on || u->hit.action != POD_A_NEED_OPEN || !page || (!u->dragging && iabs(y - u->start_y) <= POD_TAP_SLOP)) return;
    if (!u->dragging) {
        u->dragging = true;
        u->card_from = page->scroll;
    }
    const int window = strcmp(n->line_id, page->id) ? HT_NEEDS_WINDOW : HT_NEEDS_WINDOW_LINE;
    ht_needs_scroll(n, u->card_from, u->start_y - y, u->model.needs_lines, window);
    *changed = true;
}

// The glass still shows the text the contact began on: the last frame drawn holds a bubble hit of the same wrap (ph_recap.c names it in the
// hit's id). A new text of the agent, or another agent's recap seated in the frame, is a new wrap.
static bool recap_same_text(const pod_ui_t *u)
{
    for (int i = 0; i < u->frame.hit_count; i++)
        if (u->frame.hits[i].action == POD_A_RECAP_TEXT) return !strcmp(u->frame.hits[i].id, u->hit.id);
    return false;
}

// A vertical drag that began on a long recap's bubble scrolls its text 1:1 within 0 .. the hit's end; no host pane hears it, even at an
// end. True when the contact is such a drag (the caller does nothing more with the move).
static bool recap_drag(pod_ui_t *u, int y, uint32_t now_ms, bool *changed)
{
    if (u->hit.action != POD_A_RECAP_TEXT || u->sw_on || u->bar || u->edge || u->hands_free) return false;
    const pod_frame_t *f = top(u);
    if (!f || (f->view != POD_V_RECAP && f->view != POD_V_AGENT)) return true;   // the nav moved under the finger: scroll nothing there
    if (!u->dragging && iabs(y - u->start_y) <= POD_TAP_SLOP) return true;
    if (!u->dragging) {   // from the place drawn: the view clamps the frame's scroll to 0 .. the end. A drag from here on, whatever it moves: no swipe
        u->dragging = true;
        u->recap_at = f->scroll;
        u->recap_from = f->scroll < 0 ? 0 : f->scroll > u->hit.arg ? u->hit.arg : f->scroll;
    }
    // A new text (A2: the view starts it at row 1) or another agent's under the finger, even one that came before the slop: the rest of
    // this contact moves nothing (Q2)
    if (!recap_same_text(u)) return true;
    if (f->scroll != u->recap_at) return true;   // the place moved by another hand (the nav's Agent -> Recap flip): the rest moves nothing
    int want = u->recap_from + (u->start_y - y);
    if (want < 0) want = 0;
    if (want > u->hit.arg) want = u->hit.arg;
    if (want != f->scroll) {
        pod_nav_act(&u->nav, &u->model, POD_A_SCROLL, want - f->scroll, now_ms);
        u->recap_at = want;
        *changed = true;
    }
    return true;
}

static pod_out_t card_lift(pod_ui_t *u, bool was, int x, int y, uint32_t now_ms, bool *changed)
{
    pod_out_t none;
    memset(&none, 0, sizeof none);
    pod_card_t *c = &u->nav.card;
    pod_card_res_t r;   // one for the whole lift: this frame is inlined into pod_ui_touch's
    const int dx = x - u->start_x, dy = y - u->start_y;
    if (!was) return none;
    if (u->edge && dy <= -POD_EDGE_SWIPE && iabs(dy) * 2 > iabs(dx) * 3) {   // a swipe up from the bottom edge sets aside
        *changed = true;
        card_close(u, now_ms);
        // The Inbox mode's opens Talk over it (D4): the row waits on, in the band and at the root again
        return needs_mode(u) ? pod_nav_act(&u->nav, &u->model, POD_A_NEEDS_TALK, 0, now_ms) : none;
    }
    if (swiped(u, x, y, now_ms)) {   // the next or the previous page; at either end nothing moves
        if (pod_card_turn(&u->model, c, dx < 0 ? 1 : -1, now_ms, &r)) {
            card_apply(u, &r);
            *changed = true;
        }
        return none;
    }
    if (u->dragging || !u->hit_valid || !inside(&u->hit, x, y)) return none;
    if (!pod_card_act(&u->model, c, u->hit.action, u->hit.id, now_ms, &r)) return none;
    *changed = true;
    card_apply(u, &r);
    if (!r.face[0]) return r.out;
    if (needs_mode(u)) {   // the Inbox mode has no room to show: the Mac opens the agent, and its page stays
        card_open(u, u->hit.id, now_ms);
        return r.out;
    }
    // A pane row of an agent the Pro holds: its screen, as its Notices row's tap did before (Q4).
    const int at = (int)(pod_model_find(&u->model, r.face) - u->model.agents);
    const pod_out_t o = pod_nav_act(&u->nav, &u->model, POD_A_FOLLOW, at, now_ms);
    return o.fx != POD_FX_NONE ? o : r.out;   // over its own screen: nothing moves, the open still goes
}

// A Notices row's tap: its page, opened by the person, so with no dead time.
static void card_open(pod_ui_t *u, const char *id, uint32_t now_ms)
{
    pod_card_res_t r;
    pod_card_open(&u->model, &u->nav.card, id, now_ms, &r);   // false: the row went since the scene was drawn
    card_apply(u, &r);
}

// The Inbox mode's root is its pages while a row waits (D2): the first shows there once nothing stands in its way (a finger,
// the sent check, a list or Talk's frame over it), whether it may take the screen or not, opened as the person's own (no dead time); not the row
// a Reply answered. The calm screen the pages give way to is drawn afresh (D3). True when a page came up.
static bool needs_root_page(pod_ui_t *u, uint32_t now_ms)
{
    const ht_needs_t *n = &u->model.needs;
    if (!needs_mode(u) || u->nav.depth != 1 || u->nav.card.up || u->nav.card.sent_check || u->down || u->ota) return false;
    for (int i = 0; i < n->count; i++) {   // ht_needs_waiting's rows
        if (ht_need_proceeds(&n->row[i]) || n->row[i].state == HT_NEED_OPENED || !strcmp(n->row[i].id, u->answered)) continue;
        card_open(u, n->row[i].id, now_ms);
        u->nav.calm = pod_model_calm_pick(&u->model);
        return u->nav.card.up;
    }
    return false;
}

static pod_out_t touch(pod_ui_t *u, bool down, int x, int y, uint32_t now_ms, bool *changed)
{
    pod_out_t none;
    memset(&none, 0, sizeof none);
    bool dummy;
    if (!changed) changed = &dummy;
    *changed = false;
    if (u->ota) return none;   // nothing to tap while the image is written
    if (down && !u->down) {
        if (u->scroll_begun) { ht_scroll_cancel(&u->scroll); u->scroll_begun = false; }   // a stroke whose UP never came
        u->down = true;
        u->down_ms = now_ms;
        u->touched = true;
        u->last_touch_ms = now_ms;
        u->nav.card.clarify_shut = false;   // since a Clarify's row went: its answer moves nothing from under the person
        u->landing[0] = u->landed[0] = 0;   // the person is driving: a ring that lands now opens nothing over them, a focus waits out the quiet
        u->cancelled = u->dragging = u->hit_valid = u->ban_touch = u->band_touch = false;
        memset(&u->hit, 0, sizeof u->hit);   // a DOWN on nothing carries nothing over from the last contact
        if (u->hands_free && !pod_ui_talking(u)) u->hands_free = false;   // Talk ended some other way
        u->talk_armed = false;
        // The Inbox mode's top edge is Talk's way back alone, from its lists and from Talk's frame (its swipe down ends listening too):
        // its root has no Notices to open (D12)
        u->bar = y < POD_BAR_H && (needs_mode(u) ? u->nav.depth > 1 : !u->hands_free && top(u)->view != POD_V_TALK);
        u->rows_moved = false;
        u->start_x = x;
        u->start_y = y;
        u->anchor_y = y;
        u->scroll_px = 0;
        // There is no transport line: a contact from anywhere may swipe sideways, or up (Home),
        // decided on the lift by which direction dominates. Listening hands free, only the Inbox mode's ‹ swipe (needs_back).
        u->sw_ok = (!u->hands_free && swipes(u)) || needs_back(u);
        // Unlinked, the calm screen is the first screen alone, as Pets' Home: Talk's way back, the top edge, waits for the link
        const pod_view_t tv = top(u)->view;
        u->edge = !u->hands_free && (tv == POD_V_AGENT || tv == POD_V_RECAP || (tv == POD_V_CALM && u->model.linked)) &&
                  y >= POD_BOTTOM_Y;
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
        if (u->nav.card.sent_check) {   // the sent check covers the glass until it ends by itself (D18): what is under it is not touched
            u->cancelled = true;
            return none;
        }
        if (u->nav.card.up) {
            card_down(u, y, now_ms);
            return none;
        }
        // The send tap is the whole screen's, even before the voice's screen is drawn (u->frame is the old screen's): Talk after a
        // tap on a room or a Talk row. Not the ‹ drawn over the Inbox mode's (its way back), nor its top edge (u->bar), which ends it,
        // nor its right swipe (the ‹ too): a contact that goes past the slop sends nothing.
        if (u->hands_free && pod_ui_talking(u) && !(u->hit_valid && u->hit.action == POD_A_BACK)) {
            memset(&u->hit, 0, sizeof u->hit);
            u->hit.w = POD_W;
            u->hit.h = POD_W;
            u->hit.action = POD_A_TALK;
            u->hit_valid = true;
        }
        if (u->hit_valid && u->hit.action == POD_A_BANNER) {   // the toast takes the whole contact: no scroll, no swipe, no tap through it
            u->ban_touch = true;
            u->sw_ok = false;
        } else if (u->hit_valid && u->hit.action == POD_A_NEED_BAND) {   // so does the band: its swipe down is not the bar's Notices
            u->band_touch = true;
            u->bar = u->sw_ok = false;
        }
        // A header tap is armed the same way (its lift opens instead of talking): talk_target never takes the band. Which
        // of the two is decided here: the band may come or go, and the header with it, before the lift.
        const char *target = talk_target(u), *head = target ? NULL : head_target(u);
        u->talk_head = head != NULL;
        if (head) target = head;
        if (target) {   // the tap belongs to this screen and this agent: if either changes before its lift, it does not act
            u->talk_armed = true;
            u->talk_depth = u->nav.depth;
            u->talk_view = top(u)->view;
            pod_copy_str(u->talk_agent, sizeof u->talk_agent, target);
        }
        return none;
    }
    if (!same_screen(u)) contact_drop(u);   // a feed replaced the screen under the finger: the rest of the contact is for nobody
    if (down) {
        if (!u->down || u->cancelled || u->ban_touch || u->band_touch) return none;
        if (iabs(x - u->start_x) > POD_TAP_SLOP || iabs(y - u->start_y) > POD_TAP_SLOP) u->talk_armed = false;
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
        if (u->nav.card.up) {
            card_drag(u, y, changed);
            return none;
        }
        if (recap_drag(u, y, now_ms, changed)) return none;
        if (scrolls(u) && !u->sw_on && !u->bar && !u->edge && (u->dragging || iabs(y - u->start_y) > POD_TAP_SLOP)) {
            // The first step carries the travel since the DOWN; each later one the travel since the last.
            int dy = y - u->anchor_y;
            u->dragging = true;
            u->anchor_y = y;
            if (host_scrolls(u) && u->scroll_emit) {
                if (!u->scroll_begun) {   // from the DOWN's point and time, so the first MOVE carries the travel so far
                    ht_scroll_begin(&u->scroll, u->start_x, u->start_y, u->down_ms, u->scroll_reversed, u->scroll_emit,
                                    u->scroll_ctx);
                    u->scroll_begun = true;
                }
                ht_scroll_move(&u->scroll, x, y, now_ms);
            }
            if (ph_needs_list_pitch(top(u)->view)) { if (dy && list_follow(u, -dy)) *changed = true; }
            else if (dy && scroll_rows(u, -dy, now_ms)) { *changed = true; u->rows_moved = true; }
        }
        return none;
    }
    // UP
    bool was = u->down && !u->cancelled;
    if (u->down) { u->touched = true; u->last_touch_ms = now_ms; }
    if (was) u->started = true;   // the person is driving: a later model feed never starts over them
    u->down = false;
    if (list_land(u, now_ms)) *changed = true;
    const bool talk = u->talk_armed && iabs(x - u->start_x) <= POD_TAP_SLOP && iabs(y - u->start_y) <= POD_TAP_SLOP;
    u->talk_armed = false;
    if (u->scroll_begun) {   // the lift carries the rest of the travel and the speed it left at
        ht_scroll_end(&u->scroll, x, y, now_ms);
        u->scroll_begun = false;
    }
    if (u->nav.card.up) return card_lift(u, was, x, y, now_ms, changed);
    if (u->ban_touch) {   // a contact that began on the toast: a swipe up dismisses it, a tap opens Notices
        u->ban_touch = false;
        if (!was) return none;
        int dx = x - u->start_x, dy = y - u->start_y;
        *changed = true;
        if (dy <= -POD_BANNER_SWIPE_PX && iabs(dx) < -dy) { u->ban_on = false; return none; }
        if (u->ban_on && iabs(dx) <= POD_TAP_SLOP && iabs(dy) <= POD_TAP_SLOP && inside(&u->hit, x, y)) {
            return banner_open(u, now_ms);
        }
        return none;
    }
    if (u->band_touch) {   // a contact that began on the Needs you band: a tap or a swipe down opens the card at the row drawn
        u->band_touch = false;
        if (!was) return none;
        const int dx = x - u->start_x, dy = y - u->start_y;
        const bool tap = iabs(dx) <= POD_TAP_SLOP && iabs(dy) <= POD_TAP_SLOP && inside(&u->hit, x, y);
        if (!tap && !(dy >= POD_BAR_SWIPE && iabs(dy) * 2 > iabs(dx) * 3)) return none;
        *changed = true;
        // Over Talk: the Inbox is its pages, and a voice it leaves is aborted (a band the list drew under listening's first frame)
        const pod_out_t o = needs_mode(u) ? pod_nav_act(&u->nav, &u->model, POD_A_NEEDS_HOME, 0, now_ms) : none;
        card_open(u, u->hit.id, now_ms);   // a row gone since the draw opens nothing: the redraw shows what is left
        return o;
    }
    // A swipe down from the top band opens the Inbox; on the Inbox, nothing. Unlinked, nothing either: Home is the first
    // screen alone, as the round dial's Home while not connected. The Inbox mode's comes back from Talk, listening ended.
    if (was && u->bar && u->model.linked) {
        int dx = x - u->start_x, dy = y - u->start_y;
        if (dy >= POD_BAR_SWIPE && iabs(dy) * 2 > iabs(dx) * 3) {
            *changed = true;
            return pod_nav_act(&u->nav, &u->model, needs_mode(u) ? POD_A_NEEDS_HOME : POD_A_INBOX, 0, now_ms);
        }
    }
    if (was) {   // a swipe up (>= 80 px, vertical dominant) that began in the bottom zone is Home; on the Inbox, Back
        const pod_view_t tv = top(u)->view;
        int dx = x - u->start_x, dy = y - u->start_y;
        const bool up = dy <= -POD_EDGE_SWIPE && iabs(dy) * 2 > iabs(dx) * 3;
        // From anywhere else a vertical drag on a room scrolls the host's terminal pane and never goes Home. The Inbox mode's
        // calm screen opens Talk (D4).
        if (up && u->edge && (tv == POD_V_AGENT || tv == POD_V_RECAP || tv == POD_V_CALM)) {
            u->edge = false;
            *changed = true;
            return pod_nav_act(&u->nav, &u->model, tv == POD_V_CALM ? POD_A_NEEDS_TALK : POD_A_TABS, 0, now_ms);
        }
        // The Inbox: up goes back unless the swipe scrolled rows (so a list that cannot scroll, or one pushed past its end, goes back).
        if (up && tv == POD_V_INBOX && !u->rows_moved) {
            *changed = true;
            return pod_nav_act(&u->nav, &u->model, POD_A_BACK, 1, now_ms);
        }
    }
    // The Inbox mode's ‹ screens (#5143): a right swipe is a tap on the ‹, through the tap's own dispatch below; a left one nothing.
    const bool sw = was && swiped(u, x, y, now_ms);
    const pod_hit_t *back = sw ? needs_back(u) : NULL;
    if (back) {
        if (x < u->start_x) return none;
        u->hit = *back;
        u->hit_valid = true;
    } else if (sw) {
        const int dx = x - u->start_x;
        u->sw_ok = u->sw_on = false;
        *changed = true;
        if (top(u)->view == POD_V_TABS) {   // Home: a page a swipe, clamped, in the order of the page list
            // A swipe that starts on the Working card's pet band (more than 3 working) pages the pets, never the cards, even at either end.
            // Unlinked, Home is the first screen and keeps that page for the link back: no card, no pets.
            const int wp = (pod_home_working(&u->model) + 2) / 3;
            if (u->model.linked && u->nav.depth == 1 && top(u)->scroll == POD_HOME_WORKING && wp > 1 && u->start_y >= 256 && u->start_y <= 536) {
                const int to = (int)u->nav.work_page + (dx < 0 ? 1 : -1);
                if (to >= 0 && to < wp) u->nav.work_page = (uint8_t)to;
                return none;
            }
            int16_t pg[POD_HOME_PAGES_MAX];
            const int n = pod_home_pages(&u->nav, &u->model, pg, POD_HOME_PAGES_MAX), cur = pod_home_clamp(&u->nav, &u->model, top(u)->scroll);
            int at = 0;
            while (at < n - 1 && pg[at] < cur) at++;
            const int want = at + (dx < 0 ? 1 : -1);
            if (want >= 0 && want < n) pod_nav_act(&u->nav, &u->model, POD_A_SCROLL, pg[want] - top(u)->scroll, now_ms);   // to the page itself, whatever the frame's scroll holds
            return none;
        }
        if (top(u)->view == POD_V_INBOX)   // the Inbox: either way goes back to where it was opened
            return pod_nav_act(&u->nav, &u->model, POD_A_BACK, 1, now_ms);
        return pod_nav_act(&u->nav, &u->model, dx < 0 ? POD_A_NEXT : POD_A_PREV, 0, now_ms);
    }
    if (was && talk && !u->dragging) {   // a tap on the agent's own screen: talk to it, or open its app from the header
        if (u->talk_head) return head_open(u);
        *changed = true;
        return talk_fire(u, now_ms);
    }
    if (!back && (!was || u->dragging || !u->hit_valid || !inside(&u->hit, x, y))) return none;
    if (u->hit.action == POD_A_NEED) {
        *changed = true;
        card_open(u, u->hit.id, now_ms);
        return none;
    }
    // The list can have changed since the scene was drawn: a hit that names its agent or tab is resolved now.
    int arg = u->hit.arg;
    if (u->hit.id[0] && (u->hit.action == POD_A_OPEN_AGENT || (u->hit.action == POD_A_TALK_TO && top(u)->view == POD_V_AGENTS_LIST))) {
        const pod_agent_t *l[POD_AGENTS_MAX];
        int cnt = pod_nav_list(&u->nav, &u->model, l, POD_AGENTS_MAX);
        arg = -1;
        for (int i = 0; i < cnt; i++) if (!strcmp(l[i]->id, u->hit.id)) { arg = i; break; }
    } else if (u->hit.id[0] && u->hit.action == POD_A_TALK_TO) {   // a Recents row
        arg = -1;
        for (int i = 0; i < u->model.talked_count; i++) if (!strcmp(u->model.talked[i].id, u->hit.id)) { arg = i; break; }
    } else if (u->hit.id[0] && u->hit.action == POD_A_OPEN_NOTIF) {
        arg = -1;
        for (int i = 0; i < u->model.unread_count; i++) if (!strcmp(u->model.unread[i].agent, u->hit.id)) { arg = i; break; }
    } else if (u->hit.id[0] && u->hit.action == POD_A_FOLLOW) {
        arg = -1;
        for (int i = 0; i < u->model.agent_count; i++) if (!strcmp(u->model.agents[i].id, u->hit.id)) { arg = i; break; }
    } else if (u->hit.id[0] && (u->hit.action == POD_A_OPEN_TAB || u->hit.action == POD_A_ENTER_TAB || u->hit.action == POD_A_TAB_AGENTS)) {
        arg = -1;
        for (int i = 0; i < u->model.tab_count; i++) if (!strcmp(u->model.tabs[i].id, u->hit.id)) { arg = i; break; }
    } else if (u->hit.id[0] && (u->hit.action == POD_A_PICK_APP || u->hit.action == POD_A_TALK_APP)) {
        arg = -1;
        for (int i = 0; i < u->model.app_count; i++)
            if (!strcmp(u->model.apps[i].id, u->hit.id) && u->model.apps[i].count) { arg = i; break; }
    }
    if (arg == -1 && u->hit.id[0]) { *changed = true; return none; }   // what it named is gone: redraw, open nothing
    if (u->hit.action == POD_A_TALK && u->nav.depth) {   // an agent of an offline machine cannot be talked to: say why
        const char *id = top(u)->agent;
        const pod_agent_t *ag = pod_model_find(&u->model, id);
        if (ag && ag->state == POD_OFFLINE) {
            pod_out_t o = none;   // the machine went away under an open recording: discard it, send nothing
            if (pod_ui_talking(u)) {
                o.fx = POD_FX_VOICE_ABORT;
                pod_copy_str(o.agent, sizeof o.agent, id);
                pod_ui_talk_over(u, now_ms);
            }
            pod_ui_notice(u, "That machine is offline", now_ms);
            *changed = true;
            return o;
        }
    }
    pod_out_t out = pod_nav_act(&u->nav, &u->model, u->hit.action, arg, now_ms);
    *changed = true;
    if (u->hands_free && out.fx == POD_FX_VOICE_END) u->hands_free = false;   // sent
    if (out.fx == POD_FX_VOICE_BEGIN && u->hit.action == POD_A_TALK_TO) u->hands_free = true;   // a Talk row's, as a room's: a later tap sends
    // Pets: the ring is not here yet: wait for it; else its room opened at once. The Inbox mode's agents list shows the ring as
    // it lands, and no room follows the host there.
    if (out.fx == POD_FX_APP_PICK && !needs_mode(u) && strcmp(out.agent, POD_APP_HARNESS)) {
        pod_copy_str(u->nav.depth == 1 ? u->landing : u->landed, CABLE_APP_ID_MAX, out.agent);
        u->landing_ms = now_ms;
    }
    return out;
}

pod_out_t pod_ui_touch(pod_ui_t *u, bool down, int x, int y, uint32_t now_ms, bool *changed)
{
    bool dummy;
    if (!changed) changed = &dummy;
    const pod_out_t o = touch(u, down, x, y, now_ms, changed);
    if (!down && needs_root_page(u, now_ms)) *changed = true;   // the lift frees the Inbox's root for the page that waited
    return o;
}

pod_out_t pod_ui_touch_cancel(pod_ui_t *u)
{
    pod_out_t none;
    memset(&none, 0, sizeof none);
    if (u->scroll_begun) { ht_scroll_cancel(&u->scroll); u->scroll_begun = false; }
    u->down = false;
    u->cancelled = true;
    if (list_land(u, u->model.clock_ms)) u->dirty = true;
    u->hit_valid = false;
    u->ban_touch = u->band_touch = false;
    // A recording a tap started does not depend on this contact: it stays open, and the next tap sends it.
    u->talk_armed = u->bar = false;
    if (!pod_ui_talking(u)) u->hands_free = false;
    return none;
}

// ---- voice and clock ---------------------------------------------------------------------------------------

uint32_t pod_ui_banner_shown_ms(const pod_ui_t *u) { return u->ban_until - (uint32_t)POD_TOAST_MS; }

// Talk's screen (Pets', or the Inbox mode's over its list), or the Reply's sent check after it, which holds the glass as its voice did.
bool pod_ui_talking(const pod_ui_t *u)
{
    const pod_frame_t *f = top(u);
    return (f && f->view == POD_V_TALK) || u->nav.card.sent_check;
}


void pod_ui_talk_over(pod_ui_t *u, uint32_t now_ms)
{
    if (u->nav.card.replying) {   // the card's Reply is drawn by the card, not by a TALK frame
        pod_ui_reply_over(u, NULL, now_ms);
        return;
    }
    pod_nav_talk_over(&u->nav);   // back on the screen TALK came from, same stack; no ABORT: nothing records
    u->hands_free = false;
}

void pod_ui_talk_capped(pod_ui_t *u, uint32_t now_ms)
{
    const pod_frame_t *f = top(u);
    if (!needs_mode(u) || !f || f->view != POD_V_TALK) {   // Pets leaves the voice's screen at its cap, as does a card's Reply
        pod_ui_talk_over(u, now_ms);
        return;
    }
    // The stop tap's own step, so the frame sends exactly as after a tap. Its VOICE_END is not performed: the cap's stop already
    // sent the recording's end, and the one end on the wire is that (pro_voice_end would drop a second one while waiting anyway).
    (void)pod_nav_act(&u->nav, &u->model, POD_A_TALK, 0, now_ms);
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
    const pod_frame_t *f = top(u);
    if (needs_mode(u)) {
        if (u->nav.card.sent_check) return "needs:sent";
        if (u->nav.card.up) return "needs:page";
        switch (f ? f->view : POD_V_CALM) {
        case POD_V_TALK_LIST: return "needs:talk";
        case POD_V_TABS_LIST: return "needs:tabs";
        case POD_V_AGENTS_LIST: return "needs:agents";
        case POD_V_TALK: return "talk";   // Talk's frame: Pets' own screens, named as Pets names them
        case POD_V_AGENT: return "agent";
        case POD_V_RECAP: return "recap";
        default: break;   // the root: the calm screen in its style
        }
        switch (u->nav.calm) {
        case POD_CALM_STANDBY: return "needs:calm:standby";
        case POD_CALM_ORBIT: return "needs:calm:orbit";
        default: return "other";
        }
    }
    if (u->nav.card.up) return "need";
    switch (f ? f->view : POD_V_TABS) {
    case POD_V_TABS:
    case POD_V_TAB: return pod_home_apps(&u->nav, &u->model) ? "apps" : "tabs";
    case POD_V_AGENT: return "agent";
    case POD_V_RECAP: return "recap";
    case POD_V_TALK: return "talk";
    case POD_V_INBOX: return "inbox";
    default: return "other";
    }
}

bool pod_ui_pet_on_screen(const pod_ui_t *u)
{
    const pod_frame_t *f = top(u);
    if (!u->model.linked || !f) return false;
    // The hero pet is drawn on Agent and Recap (nothing when the agent has left the roster), the listening pet on Talk and, on Home, the equaliser (not a pet; it moves like one)
    if (f->view == POD_V_TALK) return true;
    if (f->view == POD_V_TABS || f->view == POD_V_TAB) return ph_home_moves(&u->nav, &u->model);
    return (f->view == POD_V_AGENT || f->view == POD_V_RECAP) && pod_model_find(&u->model, f->agent);
}

// The clock's period while the screen animates on a fixed beat: 66 ms on Home while a tab's agent works (its equaliser is three
// rects, cheap to redraw) and while unlinked on the first screen (its shimmer and bar; linked, it is still); else a second.
static uint32_t unit_ms(const pod_ui_t *u)
{
    const pod_frame_t *f = top(u);
    if (f && f->view == POD_V_TABS && (u->model.linked ? ph_home_moves(&u->nav, &u->model) : ph_home_brand(&u->nav, &u->model))) return POD_PH_ANIM_MS;
    return 1000;
}

static uint32_t needs_edge(const pod_ui_t *u, uint32_t now_ms, uint32_t edge);
// Milliseconds to the next edge: the pet's own next step (the screen says which pet, scene and extra animation) while
// one is on screen, else the next beat of unit_ms.
static uint32_t edge_ms(const pod_ui_t *u, uint32_t now_ms)
{
    uint32_t edge;
    // The card screen covers the stack: it wakes for what it draws, as every Inbox mode screen does (its calm scene, a Talk list,
    // Talk's frame, a page)
    if (needs_mode(u) || u->nav.card.up || pod_ui_pet_on_screen(u)) {
        edge = pod_view_next_ms(&u->nav, &u->model, now_ms);   // the views clamp it to their working agent's clock (pod_agent_timer_ms): no timer redraws unchanged
    }
    else if (u->model.linked && top(u) && top(u)->view == POD_V_INBOX) edge = pod_view_next_ms(&u->nav, &u->model, now_ms);   // Notices: only when an age text turns over
    else { uint32_t unit = unit_ms(u); edge = unit - now_ms % unit; }
    if (u->notice_on) {   // a notice clears on time, not at the pet's next step
        int32_t left = (int32_t)(u->notice_until - now_ms);
        if (left < 1) left = 1;
        if ((uint32_t)left < edge) edge = (uint32_t)left;
    }
    if (u->nav.card.sent_check) {   // so does the sent check
        int32_t left = (int32_t)(u->nav.card.sent_ms + POD_SENT_MS - now_ms);
        if (left < 1) left = 1;
        if ((uint32_t)left < edge) edge = (uint32_t)left;
    }
    if (u->ban_on) {   // so does the banner
        int32_t left = (int32_t)(u->ban_until - now_ms);
        if (left < 1) left = 1;
        if ((uint32_t)left < edge) edge = (uint32_t)left;
        if (u->model.linked && !pod_ui_talking(u) && !u->ota && toast_fits(u)) {   // the timer line shrinks (only while the toast is drawn): 66 ms (Home, Notices and Talk keep their own beat)
            if (edge > 66) edge = 66;
        }
    } else if (u->ban_on && u->model.linked && !pod_ui_talking(u) && !u->ota && toast_fits(u) &&
               (int32_t)(now_ms - pod_ui_banner_shown_ms(u)) < POD_TOAST_SLIDE_MS) {   // a toast that stays: its bar is still, only the slide-in moves
        if (edge > 66) edge = 66;
    }
    return needs_edge(u, now_ms, edge);
}

uint32_t pod_ui_wake_ms(const pod_ui_t *u, uint32_t now_ms) { return edge_ms(u, now_ms); }

bool pod_ui_clock_tick(pod_ui_t *u, uint32_t now_ms)
{
    // clock_stamp is the time of the next edge. Due: redraw and set the next. A screen whose edge comes sooner than the
    // one waited for (a pet after a quiet screen) also redraws now. A Clarify whose 80 s are over ends first, so its edge
    // is gone from the next one.
    const bool unanswered = ht_needs_tick(&u->model.needs, now_ms);
    if (unanswered) u->dirty = true;
    // The sent check's 900 ms are over (D18): the Inbox's root, its next page or what waits there (no ABORT: its words went)
    const bool checked = u->nav.card.sent_check && now_ms - u->nav.card.sent_ms >= POD_SENT_MS;
    if (checked) {
        (void)pod_nav_act(&u->nav, &u->model, POD_A_NEEDS_HOME, 0, now_ms);
        (void)needs_root_page(u, now_ms);
        u->dirty = true;
    }
    const bool toasted = toast_due(u, now_ms);   // after the sent check's end: its card or Talk may have just closed
    uint32_t next = now_ms + edge_ms(u, now_ms);
    bool due = (int32_t)(now_ms - u->clock_stamp) >= 0, sooner = (int32_t)(next - u->clock_stamp) < 0;
    if (due || sooner) u->clock_stamp = next;
    return due || sooner || unanswered || checked || toasted;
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

bool pod_ui_start(pod_ui_t *u, uint32_t now_ms)
{
    const pod_frame_t *t = top(u);
    if (u->started || !u->fresh_swarms || !u->model.linked || u->ota || u->down) return false;
    if (u->nav.depth != 1 || !t || t->view != POD_V_TABS) { u->started = true; return false; }   // the person is already somewhere: never yank them
    // The effect (AGENT_OPEN, which only moves the desktop's focused pane) is dropped: the start is device-local.
    const pod_out_t o = pod_nav_act(&u->nav, &u->model, POD_A_ENTER_TAB, 0, now_ms);
    if (o.fx != POD_FX_AGENT_OPEN) return false;   // tab 0's agents are not on the roster yet: try again at the next model change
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
    if (looking) {   // its own room is on screen: shown in place, read at once, no sound, no wake, no toast
        pod_model_unread_read(&u->model, a->id);
        return false;
    }
    // The toast (alert only): none over the update, nor over the bubble that says the same. It shows only over a room, never for
    // the agent it is, and not over Home, Notices or Talk; a toast raised for the next notice replaces this one. None in the Inbox mode,
    // over Talk's room too: its tap would open Notices, which the mode has not (D22a); the chime alone.
    if (tier == POD_TIER_ALERT && !needs_mode(u) && !pod_ui_talking(u) && !u->ota) {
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

static ht_needs_guard_t needs_guard(const pod_ui_t *u, uint32_t now_ms)
{
    return pod_card_guard(&u->model, u->ota, pod_ui_talking(u), u->down, u->touched, u->last_touch_ms, now_ms);
}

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

static void card_close(pod_ui_t *u, uint32_t now_ms)
{
    pod_card_res_t r;
    pod_card_close(&u->model, &u->nav.card, now_ms, &r);
    card_apply(u, &r);
}

bool pod_ui_needs(pod_ui_t *u, const ht_need_t *rows, int count, int total, uint32_t now_ms)
{
    pod_card_res_t r;
    const bool rings = pod_card_needs(&u->model, &u->nav.card, rows, count, total, now_ms, &r);
    card_apply(u, &r);
    bool held = false;   // the answered row went: a row by that id is a new one
    for (int i = 0; i < u->model.needs.count && !held; i++) held = !strcmp(u->model.needs.row[i].id, u->answered);
    if (!held) u->answered[0] = 0;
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

bool pod_ui_needs_take(pod_ui_t *u, uint32_t now_ms)
{
    const ht_needs_guard_t guard = needs_guard(u, now_ms);
    pod_card_res_t r;
    const bool took = pod_card_take(&u->model, &u->nav.card, &guard, now_ms, &r);
    card_apply(u, &r);
    // The Inbox mode's pages are its root: a take leaves Talk's lists for it, and a row that may not take the screen shows there
    if (took && needs_mode(u)) (void)pod_nav_act(&u->nav, &u->model, POD_A_NEEDS_HOME, 0, now_ms);
    else (void)needs_root_page(u, now_ms);
    return took;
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

// The sent check (D18): the Inbox mode's Reply reached its agent, over whatever is under it; pod_ui_clock_tick ends it.
static void sent_check(pod_ui_t *u, uint32_t now_ms)
{
    u->nav.card.sent_check = true;
    u->nav.card.sent_ms = now_ms;
    u->dirty = true;
}

bool pod_ui_reply_reached(pod_ui_t *u, const char *agent_id, uint32_t now_ms)
{
    pod_card_res_t r;
    if (!pod_card_reply_reached(&u->model, &u->nav.card, needs_mode(u) ? "" : agent_id, now_ms, &r)) return false;
    card_apply(u, &r);
    if (r.face[0]) pod_nav_follow(&u->nav, &u->model, r.face, now_ms);   // the agent's screen, which the card closed over
    // In Pets too: a switch held for this Reply opens the Inbox right after, and the page just answered is not its root.
    pod_copy_str(u->answered, sizeof u->answered, u->nav.card.reply_row);
    if (needs_mode(u)) sent_check(u, now_ms);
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
    const bool sent = pod_card_clarify(&u->model, &u->nav.card, row, needs_mode(u) ? "" : agent, request, now_ms, &r);
    card_apply(u, &r);
    return sent;
}

void pod_ui_clarify_unsent(pod_ui_t *u, const char *row, const char *request)
{
    pod_card_res_t r;
    pod_card_clarify_unsent(&u->model, &u->nav.card, row, request, &r);
    card_apply(u, &r);
}

void pod_ui_clarify_result(pod_ui_t *u, const char *id, const char *request, bool ok, const char *message, uint32_t now_ms)
{
    pod_card_res_t r;
    pod_card_clarify_result(&u->model, &u->nav.card, id, request, ok, message, now_ms, &r);
    card_apply(u, &r);
    if (r.face[0]) pod_nav_follow(&u->nav, &u->model, r.face, now_ms);   // the agent's screen, which the card closed over
}

static uint32_t needs_edge(const pod_ui_t *u, uint32_t now_ms, uint32_t edge)
{
    const ht_needs_guard_t guard = needs_guard(u, now_ms);
    return pod_card_edge(&u->model, &u->nav.card, &guard, now_ms, edge);
}
