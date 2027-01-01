#include "pod_glue.h"

#include <stdio.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_apps.h"
#include "pro_app_api.h"   // PRO_TOAST_WAIT_MS
#include "pro_canvas.h"

static void set_id(char *dst, const char *src)
{
    const size_t n = src ? strnlen(src, ID_MAX - 1) : 0;
    if (n) memcpy(dst, src, n);
    dst[n] = 0;
}

void pod_ui_init(pod_ui_t *u)
{
    memset(u, 0, sizeof *u);
#ifdef PRO_APP_ROOM
    pod_pet_scan_into(&u->pet_scan);
#endif
    pod_model_reset(&u->model);
    u->nav.screen = u->back = POD_LIGHT;
}

// What a touch or the clock asks of the app, in the order it is asked.
static void put(pod_ui_t *u, pod_effect_t fx, const char *agent, const char *row)
{
    if (u->outs >= sizeof u->out / sizeof *u->out) return;
    pod_out_t *o = &u->out[u->outs++];
    memset(o, 0, sizeof *o);
    o->fx = fx;
    pod_copy_str(o->agent, sizeof o->agent, agent);
    pod_copy_str(o->row, sizeof o->row, row);
}

static void say(pod_ui_t *u, const char *op, const char *what) { put(u, POD_FX_CHIEF, what, op); }

int pod_ui_take_outs(pod_ui_t *u, pod_out_t out[], int max)
{
    const int n = u->outs < max ? u->outs : max;
    memcpy(out, u->out, (size_t)n * sizeof *out);
    u->outs = 0;
    return n;
}

// A key of Live does something (docs/live-talk.md): it records a note for its agent, waits for its clip, or plays it. One at a time.
static bool on_line(const struct pod_chief *c) { return c->talk && c->line[0]; }

static bool toast_due(pod_ui_t *u, uint32_t now_ms);
static uint32_t talk_of(const pod_ui_t *u);
static int *grid_y(pod_ui_t *u) { return u->nav.picking ? &u->nav.pick_y : u->nav.app[0] ? &u->nav.app_y : &u->nav.live_y; }
static int grid_max(const pod_ui_t *u) { return pod_live_max(u->nav.picking ? pod_line(&u->model, NULL) - 1 : pod_members(&u->nav, &u->model, NULL)); }
bool pod_ui_at_top(const pod_ui_t *u) { return !(u->nav.app[0] ? u->nav.app_y : u->nav.live_y) && !u->grid.from; }

// A key of Live that a finger is on goes in at once. It comes up again as that turns into a stroke or a swipe, or the finger leaves.
static bool on_key(const pod_ui_t *u)
{
    return u->down && !u->cancelled && u->hit_valid && u->hit.action == POD_A_FOLLOW && u->nav.screen == POD_LIVE;
}

// Where Live's grid and the names above it are drawn in this picture. What a finger held between two rows, and has left or lost, goes to the nearest.
static void glide(pod_ui_t *u, uint32_t now)
{
    int *y = grid_y(u), *x = &u->nav.apps_x;
    if (!u->down || u->cancelled) {
        if (!u->grid.takes && (u->grid.from || *y % POD_LIVE_STEP))
            *y = pod_glide_go(&u->grid, *y + u->grid.from, 0, grid_max(u), POD_LIVE_STEP, now);
        if (!u->apps.takes && u->apps.from) *x = pod_glide_go(&u->apps, *x + u->apps.from, 0, u->frame.apps_max, 0, now);
    }
    u->moved |= u->grid.from != 0;
    if (u->grid.takes && now - u->grid.at >= u->grid.takes) u->grid = (pod_glide_t){0};
    if (u->apps.takes && now - u->apps.at >= u->apps.takes) u->apps = (pod_glide_t){0};
    if (u->nav.slides_at && now - u->nav.slides_at >= POD_SLIDE_MS) u->nav.slides_at = 0;
    u->nav.away = pod_glide(&u->grid, now);
    u->nav.apps_away = pod_glide(&u->apps, now);
}

// Live's tiles change places by themselves: a question comes first, an agent leaves. A finger that is on its way then still
// means the tile it saw, so where they stood is kept for a moment. What the person moved they have seen move.
static void draw(pod_ui_t *u, uint32_t now_ms)
{
    const bool live = u->nav.screen == POD_LIVE;
    if (live) glide(u, now_ms);
    if (live && !u->moved) {
        memcpy(u->was.hits, u->frame.hits, u->tiles * sizeof u->frame.hits[0]);
        u->was.count = u->tiles;
    } else {
        u->was.count = 0;
        u->was.ms = 0;
    }
    u->moved = false;
    set_id(u->frame.finger, on_key(u) ? u->hit.id : "");
    u->frame.strokes = u->dragging || u->sideways || (u->down && !u->cancelled && !u->hit_valid);
    ph_render(&u->frame, &u->nav, &u->model, now_ms);
    if (live) u->frame.moves |= u->grid.takes || u->apps.takes || u->nav.slides_at;
    u->tiles = live ? u->frame.hit_count : 0;
    for (int i = 0; i < u->frame.hit_count && i < u->was.count; i++) {
        const pod_hit_t *a = &u->was.hits[i], *b = &u->frame.hits[i];
        if (a->action != POD_A_FOLLOW || (b->action == a->action && !strcmp(a->id, b->id))) continue;
        memcpy(u->was.seen, u->was.hits, u->was.count * sizeof u->was.hits[0]);
        u->was.seen_count = u->was.count;
        u->was.ms = now_ms ? now_ms : 1;
        break;
    }
}

// The key that does something, or takes a note the old way, is always on the glass: a grid that shows another page, or other agents, goes there.
static void reveal(pod_ui_t *u, const char *id)
{
    static const pod_agent_t *list[POD_AGENTS_MAX];   // under the app's lock, as all of this
    for (int all = 0; all < 2; all++) {
        const int n = pod_members(&u->nav, &u->model, list);
        int *offset = grid_y(u);
        *offset -= *offset % POD_LIVE_STEP;   // a stroke under way ends on a whole row
        for (int i = 0; i < n; i++) {
            if (strcmp(list[i]->id, id)) continue;
            const int row = i / POD_LIVE_COLS, top = *offset / POD_LIVE_STEP;
            if (row < top) *offset = row * POD_LIVE_STEP;
            else if (row >= top + POD_LIVE_ROWS) *offset = (row - POD_LIVE_ROWS + 1) * POD_LIVE_STEP;
            return;
        }
        u->nav.app[0] = 0;   // not among these: all of them, or where Live is of one app, its own
        if (POD_LIVE_BY_APP) {
            const pod_agent_t *a = pod_model_find(&u->model, id);
            if (a) pod_copy_str(u->nav.app, sizeof u->nav.app, a->host[0] ? a->host : POD_APP_HARNESS);
            u->nav.front[0] = 0;   // they did not go there: from here back to the app in front
        }
        u->nav.apps_x = 0;
    }
}

void pod_ui_render(pod_ui_t *u, ht_scene_t *scene, uint32_t now_ms)
{
    u->frame.scene = scene;
    pod_model_clock(&u->model, now_ms);
    if (u->ota) {   // the update owns the glass
        u->frame.hit_count = 0;
        ph_view_ota(&u->frame, u->ota_from, u->ota_to, u->ota_pct, u->ota_restarting);
        u->seen_revision = u->model.revision;
        u->dirty = false;
        return;
    }
    if (u->notice_on && (int32_t)(now_ms - u->notice_until) >= 0) u->notice_on = false;
    if (u->waiting_for_host) {
        u->frame.hit_count = 0;
        ph_chief_sleep(scene);
        u->seen_revision = u->model.revision;
        u->dirty = false;
        return;
    }
    // Preserve targets during a gesture, a recording or a receipt. Rank as soon as Live settles; where the computer knows voice notes live_settles does.
    struct pod_chief *c = &u->model.chief;
    if (u->nav.screen == POD_LIVE && on_line(c)) reveal(u, c->line);
    if (u->nav.screen == POD_LIVE && !u->down && !c->lines && !(c->recording && c->direct[0]) && !c->sent_until && pod_ui_at_top(u) &&
        (!POD_LIVE_BY_APP || u->model.linked)) {   // there the keys stay as they were while the cable is out
        for (int i = 0; i < u->model.agent_count; i++) {
            pod_agent_t *a = &u->model.agents[i];
            a->live_question = pod_model_eff(&u->model, a) == POD_ASKING || pod_home_request(&u->model, a);
        }
    }
    draw(u, now_ms);
    if (now_ms - c->sends_at > 60000 && now_ms - c->sends_at < UINT32_MAX / 2) c->sends[0] = 0;   // long over: nothing of it comes back
    if (u->notice_on && u->model.linked && u->nav.screen == POD_LIVE) {   // the other two show no words but the topics
        // Two runs: the pill, with a rim that stands out from what lies under it, and its line. Present or absent is a different state, each constant.
        const ht_pro_font_t *font = &POD_NOTICE_FONT;
        int w = ht_pro_width(font, u->notice);
        if (w > POD_NOTICE_W) w = POD_NOTICE_W;
        const int pw = w + 40;
        const uint16_t bg = ht_rgb(u->notice_bad ? 0xb3261e : 0x111111);
        ht_pro_rect_aa_stroke(scene, (POD_W - pw) / 2, POD_NOTICE_Y, pw, 40, 20, ht_rgb(u->notice_bad ? 0xe0665e : 0x5d6169), bg);
        ht_pro_text(scene, (POD_W - w) / 2, POD_NOTICE_Y + 7, w, font, ht_rgb(0xffffff), u->notice);
    }
    u->seen_revision = u->model.revision;
    u->seen_talk = talk_of(u);
    u->dirty = false;
}

// ---- feeds --------------------------------------------------------------------------------------------------

static void contact_drop(pod_ui_t *u);
static void closes(pod_ui_t *u, uint32_t now);
static uint32_t clock_of(const pod_ui_t *u);

static bool shown(const pod_ui_t *u, const char *id)   // it has a tile on Live, among those of the app they chose
{
    static const pod_agent_t *list[POD_AGENTS_MAX];   // under the app's lock, as all of this
    const int n = pod_members(&u->nav, &u->model, list);
    for (int i = 0; i < n; i++) if (!strcmp(list[i]->id, id)) return true;
    return false;
}

// A key of Live records, plays, waits for its clip, or its pet sends their words.
static bool key_does(const pod_ui_t *u, uint32_t now)
{
    const struct pod_chief *c = &u->model.chief;
    const pod_agent_t *sender = c->sends[0] ? pod_model_find(&u->model, c->sends) : NULL;
    return on_line(c) || (c->recording && c->direct[0]) || (sender && ph_live_pet(&u->model, sender, now) == PH_PET_SENDS);
}

static void synced(pod_ui_t *u)
{
    u->nav.held = POD_LIVE_BY_APP && key_does(u, clock_of(u));
    pod_nav_sync(&u->nav, &u->model);
    const struct pod_chief *c = &u->model.chief;
    if (on_line(c) && u->nav.screen == POD_LIVE && !pod_has_tile(&u->model, c->line)) pod_ui_key_over(u, "tap");   // gone, or a plain terminal by now: the note goes, and the computer knows what becomes of it
    for (int i = 0; i < u->model.agent_count && !u->unsettled; i++) {   // a pinned one is there again: it has a place of its own
        const pod_agent_t *a = &u->model.agents[i];
        u->unsettled = !a->live_order && pod_is_pinned(&u->model, a->id) && pod_home_key(&u->model, a);
    }
    // The tile of an open note is gone, and its agent with it: nothing would show the microphone, and nothing end it.
    if (!c->recording || !c->direct[0] || c->sending) return;
    if (shown(u, c->direct)) {
        if (POD_LIVE_BY_APP) reveal(u, c->direct);   // it may have gone to another page, and no stroke goes there while the note is open
        return;
    }
    const pod_agent_t *a = pod_model_find(&u->model, c->direct);
    if (a && pod_model_eff(&u->model, a) != POD_OFFLINE && pod_has_tile(&u->model, a->id)) {   // it is in another app now: the note goes on there
        reveal(u, a->id);
        return;
    }
    put(u, POD_FX_VOICE_ABORT, c->direct, "");
    pod_ui_note_over(u, false, u->model.clock_ms);
}

void pod_ui_link(pod_ui_t *u, bool up)
{
    if (up && !u->model.linked) { u->sweep.restart = true; u->sw_said = false; }
    if (!up) pod_ui_sweep_abort(u);
    if (!up && u->model.linked) {   // the rows and the notice were that session's words
        ht_needs_forget(&u->model.needs);
        contact_drop(u);
        u->notice_on = false;
        u->toast_wait[0] = 0;
    }
    pod_model_link(&u->model, up);
    synced(u);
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

void pod_ui_roster(pod_ui_t *u, const pod_roster_row_t *rows, int n)
{
    pod_model_agents_begin(&u->model);
    // Every row named before any is sent: on a full roster a new one then takes the place of one this list does not name
    // (pod_model.c make_room), never of one it names further on, which would come back blank.
    for (int i = 0; i < n; i++) pod_model_agents_name(&u->model, rows[i].id);
    for (int i = 0; i < n; i++) {
        pod_model_agent(&u->model, rows[i].id, rows[i].name, rows[i].engine, rows[i].machine);
        pod_model_agent_app(&u->model, rows[i].id, rows[i].host, POD_CAPS_ALL & ~rows[i].caps_off);
    }
    pod_model_agents_end(&u->model);
    rebuild_tabs(u);
    synced(u);
}

void pod_ui_apps(pod_ui_t *u, const pod_app_t *rows, int n, const char *shown, uint32_t now_ms)
{
    pod_model_clock(&u->model, now_ms);
    u->sweep.restart = true;   // somebody came or went, also where the counts are as before: the library says who
    pod_model_apps(&u->model, rows, n, shown);
    synced(u);
}

void pod_ui_apps_switch(pod_ui_t *u, bool on)
{
    pod_model_apps_switch(&u->model, on);
    synced(u);
}

void pod_ui_swarms(pod_ui_t *u, const cable_swarm_t *items, int n, const cable_swarm_members_t *members,
                        const char *selected, const cable_tile_t *tiles, int tile_count)
{
    if (n < 0 || !items) n = 0;
    // During a Desktop handover the window sends an empty snapshot. Who is in a tab stays as it was on this link: the
    // cap keeps those first.
    if (!n && u->model.linked && u->sw_said && u->sw_n) return synced(u);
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
    set_id(u->sw_selected, selected);
    u->sw_said = true;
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
    synced(u);
}

void pod_ui_turn(pod_ui_t *u, const char *id, const char *kind, const char *text, int elapsed_s, uint32_t now_ms)
{
    pod_model_turn(&u->model, id, kind, text, elapsed_s, now_ms);
    synced(u);
}

void pod_ui_turn_stats(pod_ui_t *u, const char *id, int32_t passed, int32_t failed, int32_t commits, int32_t tokens_in, int32_t tokens_out)
{
    pod_model_turn_stats(&u->model, id, passed, failed, commits, tokens_in, tokens_out);
}

void pod_ui_sent(pod_ui_t *u, const char *id, uint32_t now_ms)
{
    pod_model_sent(&u->model, id, now_ms);
    synced(u);
}

void pod_ui_question(pod_ui_t *u, const char *id, const char *text)
{
    pod_model_question(&u->model, id, text);
    synced(u);
}

void pod_ui_question_close(pod_ui_t *u, const char *id)
{
    pod_model_question_close(&u->model, id);
    synced(u);
}

void pod_ui_recap(pod_ui_t *u, const char *id, const char *recap, bool restore)
{
    pod_model_recap(&u->model, id, recap, restore);
    synced(u);
}

// What Live's keys show of a talk or a note, in one number. It changes in many places, and a Live on which nothing moves is not drawn again by itself.
static uint32_t talk_of(const pod_ui_t *u)
{
    const struct pod_chief *c = &u->model.chief;
    const char *const whom[] = {c->talk ? c->line : "", c->recording ? c->direct : "", c->sends};
    uint32_t all = (uint32_t)(c->ready && c->lines) | (uint32_t)c->recording << 1 | (uint32_t)c->sending << 2 | (uint32_t)c->speaking << 3 | (uint32_t)c->thinking << 4 | (uint32_t)c->fresh << 5;
    for (size_t i = 0; i < sizeof whom / sizeof whom[0]; i++) {
        for (const char *p = whom[i]; *p; p++) all = (all ^ (unsigned char)*p) * 16777619u;
        all = (all ^ 0x100u) * 16777619u;
    }
    return all;
}

bool pod_ui_take_changed(pod_ui_t *u)
{
    const uint32_t talk = u->nav.screen == POD_LIVE ? talk_of(u) : u->seen_talk;
    if (!u->dirty && u->model.revision == u->seen_revision && talk == u->seen_talk) return false;
    u->dirty = false;
    u->seen_revision = u->model.revision;
    u->seen_talk = talk;
    return true;
}

// ---- one talk (docs/chief.md) -------------------------------------------------------------------------------

// Words of the talk are being recorded, or could be: not a note to an agent.
static bool hears_chief(const struct pod_chief *c) { return c->recording && !c->direct[0]; }

static uint32_t clock_of(const pod_ui_t *u) { return u->model.clock_ms ? u->model.clock_ms : 1; }   // 0 is "never"

// Chief's words, or the talk: a finger that comes down so soon after was on its way for them.
static void ended(pod_ui_t *u, uint32_t late_ms)
{
    struct pod_chief *c = &u->model.chief;
    const uint32_t now = clock_of(u), gone = now - c->ended_at;
    if (gone < c->late_ms && c->late_ms - gone > late_ms) return;   // his goodbye, and the talk with it
    c->ended_at = now;
    c->late_ms = late_ms;
}

void pod_ui_spoke(pod_ui_t *u)
{
    if (u->model.chief.speaking) ended(u, on_line(&u->model.chief) ? POD_SAW_MS : POD_SPOKE_MS);
    u->model.chief.speaking = false;
}

// Its pet sends their words, or no longer does: it did not get them, or they are with it again.
static void sends(struct pod_chief *c, const char *id, uint32_t now)
{
    set_id(c->sends, id);
    c->sends_at = now;
}
static void sends_no_more(struct pod_chief *c, const char *id) { if (!strcmp(c->sends, id)) c->sends[0] = 0; }

static void hush(pod_ui_t *u)   // Chief stops, and what is still to come of that clip is refused
{
    pod_ui_spoke(u);
    u->cut = true;
}

void pod_ui_shut(pod_ui_t *u)
{
    if (!hears_chief(&u->model.chief)) return;
    u->model.chief.recording = false;
    put(u, POD_FX_VOICE_ABORT, "@chief", "");
}

static void think(pod_ui_t *u, uint32_t now)
{
    struct pod_chief *c = &u->model.chief;
    c->recording = c->sending = c->speaking = false;
    c->thinking = true;
    c->shut_by = NULL;
    c->listen_at = 0;
    c->thinks_from = now;
}

// The twenty seconds begin anew, by something that counts for sure: their press, or the end of what was said to them.
static void anew(struct pod_chief *c, uint32_t now) { c->turn_at = now; }

void pod_ui_talk_over(pod_ui_t *u, const char *by)
{
    struct pod_chief *c = &u->model.chief;
    const bool on = c->talk;
    const bool key = on_line(c);   // of which the computer is told nothing: a note's end, or a clip's, is all there is to know
    c->over_at = on && hears_chief(c) && !key ? clock_of(u) : 0;
    if (on) {
        ended(u, POD_SAW_MS);
        c->early_at = 0;
    }
    pod_ui_shut(u);
    hush(u);
    c->talk = c->thinking = c->led = c->fresh = false;
    c->listen_at = 0;
    decisions_light(&u->model.decisions, "");
    u->dirty = true;
    if (on && by && !key) say(u, "over", by);
}

// The microphone opens for Chief as soon as the speaker and the voice before it have let go.
void pod_ui_turn_over(pod_ui_t *u, bool renews, uint32_t now_ms)
{
    struct pod_chief *c = &u->model.chief;
    if (c->shut_by) {
        pod_ui_talk_over(u, c->shut_by);
        return;
    }
    c->talk = true;
    c->thinking = c->fresh = false;
    c->listen_at = now_ms ? now_ms : 1;
    if (renews) anew(c, now_ms);
    else if (now_ms - c->turn_at >= POD_LISTEN_MS) pod_ui_talk_over(u, "silence");
}

static void nothing_yet(struct pod_chief *c, uint32_t now)   // a recording begins: nobody was heard in it
{
    c->first_sound = c->last_sound = c->heard_at = c->word_at = c->near_at = c->near_from = c->held_at = 0;
    c->noise = c->hushed = false;
    c->level = 0;
    c->started = now;
}

void pod_ui_listen(pod_ui_t *u, uint32_t now_ms)
{
    struct pod_chief *c = &u->model.chief;
    c->listen_at = 0;
    c->recording = true;
    c->sending = c->thinking = c->speaking = false;
    c->direct[0] = 0;
    c->sent_at = 0;   // the green would hide the open microphone
    c->said_at = 0;
    c->shut_by = NULL;
    nothing_yet(c, now_ms);
    c->pressed = c->led;
    if (c->led) anew(c, now_ms);   // it may have waited for a note
    u->dirty = true;
    if (on_line(c)) put(u, POD_FX_VOICE_BEGIN, c->line, "@chief");
    else put(u, POD_FX_VOICE_BEGIN, "@chief", "");
}

void pod_ui_key_over(pod_ui_t *u, const char *by)
{
    struct pod_chief *c = &u->model.chief;
    if (hears_chief(c)) {
        if (c->heard_at || c->word_at) sends(c, c->line, clock_of(u));
        if (c->word_at && !strcmp(by, "tap")) pod_chief_was(c, c->level);
        c->recording = false;
        put(u, POD_FX_VOICE_END, "@chief", by);
    }
    pod_ui_talk_over(u, NULL);
}

void pod_ui_said(pod_ui_t *u, uint32_t now_ms)
{
    struct pod_chief *c = &u->model.chief;
    if (!hears_chief(c)) return;
    think(u, now_ms);
    c->led = false;
    c->said_at = now_ms ? now_ms : 1;
    u->dirty = true;
    put(u, POD_FX_VOICE_END, "@chief", "");
}

void pod_ui_shut_for_good(pod_ui_t *u, const char *by, uint32_t now_ms)
{
    struct pod_chief *c = &u->model.chief;
    if (hears_chief(c) || c->thinking) say(u, "last", !strcmp(by, "tap") ? "tap" : "time");
    pod_ui_said(u, now_ms);
    if (c->thinking) c->shut_by = by;
    else if (!c->speaking) pod_ui_talk_over(u, by);
}

// They close the microphone, or are gone before it opens. What was said until then is answered. Where nobody was heard, by the Pro's own
// ear or by the computer, there is nothing to wait for: the talk is over at once. A note always goes: also a "yes" too low for that ear.
static void closes(pod_ui_t *u, uint32_t now)
{
    const struct pod_chief *c = &u->model.chief;
    if (on_line(c)) pod_ui_key_over(u, "tap");
    else if (hears_chief(c) && !c->heard_at) pod_ui_talk_over(u, "tap");
    else pod_ui_shut_for_good(u, "tap", now);
}

static void begin_talk(pod_ui_t *u, uint32_t now)
{
    struct pod_chief *c = &u->model.chief;
    if (c->talk) pod_ui_talk_over(u, "tap");
    hush(u);   // what he was about to begin with is not said: they lead
    c->talk = c->led = true;
    c->fresh = false;
    c->line[0] = 0;
    anew(c, now);
    c->early_at = now ? now : 1;
    say(u, "talk", "");
    if (u->voice_out) c->listen_at = now ? now : 1;   // one voice at a time: once the note Live sent is through
    else pod_ui_listen(u, now);
}

void pod_ui_begin(pod_ui_t *u, uint32_t now_ms)
{
    if (u->model.chief.talk) return;
    begin_talk(u, now_ms);
    ended(u, POD_SAW_MS);
}

// Their words ended this short a time before the finger came down, by a pause or a tap: it meant the microphone, and what they
// said is answered.
enum { LIGHT_SAID_MS = 1000 };

static pod_light_t light_now(const struct pod_chief *c)
{
    return hears_chief(c) ? POD_LIGHT_LISTENS : c->thinking || c->listen_at ? POD_LIGHT_THINKS : c->speaking ? POD_LIGHT_SPEAKS : POD_LIGHT_RESTS;
}

// A press on Chief's light, however long. It means what they saw as the finger came down.
static void light_tap(pod_ui_t *u, uint32_t now)
{
    struct pod_chief *c = &u->model.chief;
    if (u->down_ms - c->ended_at < c->late_ms) return;   // for what has just ended
    switch (u->down_light) {
    case POD_LIGHT_RESTS:
        if (!c->talk) begin_talk(u, now);
        break;
    case POD_LIGHT_SPEAKS:
        if (!c->speaking) break;   // they ended under the finger
        hush(u);
        say(u, "stop", "");
        pod_ui_turn_over(u, true, now);
        break;
    case POD_LIGHT_LISTENS:
        closes(u, now);
        break;
    case POD_LIGHT_THINKS:
        if (c->thinking && c->said_at && u->down_ms - c->said_at < LIGHT_SAID_MS) pod_ui_shut_for_good(u, "tap", now);
        else pod_ui_talk_over(u, "tap");
        break;
    }
}

// A press on a key, however long, where the computer knows voice notes. What the key does ends: a note goes, a clip stops, and one that has not begun is not waited for. At rest a green
// one plays what is new, and any other records. What another key was doing ends the same way.
static void key_press(pod_ui_t *u, const pod_agent_t *a, uint32_t now)
{
    struct pod_chief *c = &u->model.chief;
    const bool its = !strcmp(c->line, a->id), was = on_line(c);
    if (its && !was && (u->down_light != POD_LIGHT_RESTS || u->down_ms - c->ended_at < c->late_ms)) return;   // it ended by itself under the finger, or with that on its way
    if (was) {
        pod_ui_key_over(u, "tap");
        c->late_ms = 0;   // by their press: the next one is meant
        if (its) return;
    } else if (c->talk) pod_ui_talk_over(u, "tap");
    if (!pod_has_tile(&u->model, a->id)) return;   // a plain terminal, by the time the finger left
    hush(u);
    set_id(c->line, a->id);
    sends_no_more(c, a->id);
    c->talk = true;
    c->said_at = 0;
    anew(c, now);
    if (pod_has_news(&u->model, a->id)) {
        think(u, now);
        c->fresh = true;
        c->led = false;
        put(u, POD_FX_LINE, a->id, "next");
    } else {
        c->fresh = false;
        c->led = true;
        pod_ui_listen(u, now);
    }
}

// A row of DECISIONS: Chief tells that one, in a talk that begins with it or in the one that is on.
static void row_tap(pod_ui_t *u, const char *id, uint32_t now)
{
    struct pod_chief *c = &u->model.chief;
    pod_ui_shut(u);
    hush(u);
    think(u, now);
    c->talk = true;
    c->led = c->fresh = false;
    c->line[0] = 0;
    c->said_at = 0;
    decisions_light(&u->model.decisions, id);
    say(u, "next", id);
}

// ---- touch --------------------------------------------------------------------------------------------------

static int iabs(int v) { return v < 0 ? -v : v; }

enum { POD_SW_MIN_PX = 60, POD_SW_MS = 700, POD_SW_FLICK = 600 };
static bool wide(int dx, int dy) { return iabs(dx) * 2 > iabs(dy) * 3; }
// The lift ends a sideways swipe: a contact that never dragged went far, wide and fast enough.
static bool swiped(const pod_ui_t *u, int x, int y, uint32_t now_ms)
{
    const int dx = x - u->start_x, dy = y - u->start_y;
    const bool fast = (int32_t)(now_ms - u->down_ms) <= POD_SW_MS ||
                      ((int32_t)(now_ms - u->sw_last_ms) <= 100 && iabs(u->sw_vx) >= POD_SW_FLICK && (u->sw_vx < 0) == (dx < 0));
    return !u->dragging && iabs(dx) >= POD_SW_MIN_PX && wide(dx, dy) && fast;
}
static bool inside(const pod_hit_t *h, int x, int y)
{
    return x >= h->x && x < h->x + h->w && y >= h->y && y < h->y + h->h;
}
static bool still(const pod_ui_t *u, int x, int y)
{
    return iabs(x - u->start_x) <= POD_TAP_SLOP && iabs(y - u->start_y) <= POD_TAP_SLOP;
}

void pod_ui_live_enter(pod_ui_t *u)
{
    pod_live_arrange(&u->model);
    if (u->model.chief.lines) u->nav.live_y = u->nav.app_y = 0;   // what is new stands first, then whom they had to do with last, and is seen
    u->unsettled = false;
    u->grid = u->apps = (pod_glide_t){0};
    u->nav.slides_at = 0;
    u->dirty = true;
}

void pod_ui_tell_screen(pod_ui_t *u)
{
    static const char *const NAME[] = {[POD_DECISIONS] = "decisions", [POD_LIGHT] = "light", [POD_LIVE] = "live"};
    if (u->model.chief.ready && u->model.chief.lines) say(u, "screen", NAME[u->nav.screen]);
}

// The apps to pick from come onto the glass, or leave it. A finger that is on its way then was meant for what was there: many tap twice by habit.
static void picker(pod_ui_t *u, bool on, uint32_t now)
{
    u->nav.picking = on;
    u->nav.pick_y = 0;
    u->grid = (pod_glide_t){0};
    u->came_ms = now ? now : 1;
    u->dirty = u->moved = true;
    pod_nav_sync(&u->nav, &u->model);   // it follows the computer again
}

static void show(pod_ui_t *u, pod_screen_t screen)   // the person goes there: no talk takes them anywhere else
{
    const pod_screen_t from = u->nav.screen;
    u->back = POD_LIGHT;
    if (from == screen) return;
    u->nav.screen = screen;
    u->nav.picking = false;
    pod_ui_tell_screen(u);
    if (from == POD_LIGHT && (hears_chief(&u->model.chief) || u->model.chief.listen_at)) closes(u, clock_of(u));
    if (from == POD_LIVE && on_line(&u->model.chief)) {
        closes(u, clock_of(u));        // what the agent was saying stops, too
        u->model.chief.late_ms = 0;    // and a touch of the light, right after, is meant for that
    }
    u->dirty = u->moved = true;
    if (screen == POD_LIVE) {
        u->model.chief.sent_until = 0;
        pod_ui_live_enter(u);
    }
}

// The screen changes by itself: what was touched there is over, and a finger already on its way is for nobody.
static void comes(pod_ui_t *u, pod_screen_t screen, uint32_t now)
{
    contact_drop(u);
    u->nav.screen = screen;
    u->came_ms = now ? now : 1;
    u->dirty = u->moved = true;
}

void pod_ui_to_light(pod_ui_t *u, uint32_t now)
{
    if (u->nav.screen == POD_LIGHT) return;
    u->back = u->nav.screen;
    comes(u, POD_LIGHT, now);
}

bool pod_ui_return(pod_ui_t *u, bool seen, uint32_t now)
{
    const struct pod_chief *c = &u->model.chief;
    if (c->talk || u->back == POD_LIGHT || u->nav.screen != POD_LIGHT) return false;
    if (seen && ((c->sent_at && now - c->sent_at < CHIEF_SENT_MS) || (c->over_at && now - c->over_at < CHIEF_FADE_MS))) return false;
    const pod_screen_t back = u->back;
    u->back = POD_LIGHT;
    comes(u, back, now);
    return true;
}

static bool sliding_apps(const pod_ui_t *u) { return u->nav.screen == POD_LIVE && u->start_y < POD_LIVE_TOP && u->frame.apps_max > 0; }

// What a stroke moves on this screen: the apps over Live, its grid, or the rows of DECISIONS, which glide by themselves (decisions_scroll).
typedef struct { int *at, limit, step; pod_glide_t *glide; } travels_t;
static travels_t travels(pod_ui_t *u)
{
    if (u->nav.screen == POD_DECISIONS) return (travels_t){&u->model.decisions.offset, decisions_max(&u->model.decisions), DEC_PITCH, NULL};
    if (sliding_apps(u)) return (travels_t){&u->nav.apps_x, u->frame.apps_max, 0, &u->apps};
    return (travels_t){grid_y(u), grid_max(u), POD_LIVE_STEP, &u->grid};
}

// How fast the finger leaves, px a second along the stroke: by where it was in the last moments. One that has rested has none.
static int leaves_at(const pod_ui_t *u, bool upright, uint32_t now)
{
    enum { MOMENTS = 70, TRAIL = sizeof u->trail / sizeof u->trail[0] };
    if (!u->trails) return 0;
    const unsigned last = u->trails - 1;
    unsigned first = last;
    while (first && last - first + 1 < TRAIL && now - u->trail[(first - 1) % TRAIL].ms <= MOMENTS) first--;
    const int took = (int)(u->trail[last % TRAIL].ms - u->trail[first % TRAIL].ms);
    const int by = upright ? u->trail[first % TRAIL].y - u->trail[last % TRAIL].y : u->trail[first % TRAIL].x - u->trail[last % TRAIL].x;
    return took > 0 ? by * 1000 / took : 0;
}

// Only the line of the apps travels sideways. A stroke up or down ends on a whole row, and a short slow one moves one all the same.
static bool drag(pod_ui_t *u, bool down, int x, int y, uint32_t now, bool *changed)
{
    enum { MEANT = 55 };
    const travels_t t = travels(u);
    const int travel = t.step ? u->start_y - y : u->start_x - x;
    const int other = t.step ? u->start_x - x : u->start_y - y;
    if (!u->dragging && (iabs(travel) <= POD_TAP_SLOP || iabs(travel) <= iabs(other))) return false;
    u->dragging = true;
    u->hit_valid = false;
    const int wants = u->scroll_px + travel, offset = wants < 0 ? 0 : wants > t.limit ? t.limit : wants, was = *t.at;
    *t.at = offset;
    u->moved = true;
    if (t.glide) {
        const pod_glide_t held = {.from = pod_give(wants - offset)};
        *changed = was != offset || t.glide->takes || t.glide->from != held.from;
        *t.glide = held;
    } else {
        *changed = was != offset;
    }
    if (down) return true;
    u->down = false;
    const int row = t.step ? (offset + t.step / 2) / t.step * t.step : 0, next = row + (travel > 0 ? t.step : -t.step);
    const bool short_one = t.step && row == u->scroll_px && iabs(travel) >= MEANT && next >= 0 && next <= t.limit;
    if (t.glide) {
        int speed = leaves_at(u, t.step, now);
        if (short_one && iabs(speed) < POD_GOES_ON) speed = travel > 0 ? POD_GOES_ON : -POD_GOES_ON;
        *t.at = pod_glide_go(t.glide, offset + t.glide->from, speed, t.limit, t.step, now);
        *changed = true;
    } else {
        const int to = short_one ? next : row > t.limit ? t.limit : row;
        *changed |= to != offset;
        decisions_scroll(&u->model.decisions, to, now);
    }
    return true;
}

// A key of Live. Where the computer knows no voice notes the first tap begins one the old way, and only another on that agent sends it; a talk with Chief waits.
static void tile_tap(pod_ui_t *u, const pod_agent_t *a, uint32_t now)
{
    struct pod_chief *c = &u->model.chief;
    if (pod_on_line(&u->model, a->id)) { key_press(u, a, now); return; }   // whatever became of its agent
    if (a->state == POD_OFFLINE) { pod_ui_notice(u, "That machine is offline", now); return; }
    if (!(a->caps & POD_CAP_V)) { put(u, POD_FX_AGENT_OPEN, a->id, ""); return; }
    if (c->ready && c->lines) { key_press(u, a, now); return; }
    if (c->recording ? c->direct[0] != 0 : u->voice_out) return;   // one note at a time
    if (!shown(u, a->id)) return;
    pod_ui_shut(u);
    if (c->speaking) hush(u);
    c->listen_at = 0;
    set_id(c->direct, a->id);
    sends_no_more(c, a->id);
    c->recording = true;
    c->sending = c->hushed = false;
    c->sent_until = c->first_sound = c->last_sound = 0;
    c->heard_at = c->word_at = 0;
    c->noise = false;
    c->started = now;
    put(u, POD_FX_VOICE_BEGIN, a->id, "");
}

static bool stroke_up(const pod_ui_t *u, int x, int y)
{
    const int up = u->start_y - y;
    return up >= POD_EDGE_SWIPE && (u->start_y >= POD_BOTTOM_Y || wide(up, x - u->start_x));
}

static void note_up(pod_ui_t *u, int x, int y, bool tap, uint32_t now)   // the finger left Live while a note is open
{
    struct pod_chief *c = &u->model.chief;
    if (c->sending) {
        if (tap && u->hit.action == POD_A_FOLLOW && strcmp(u->hit.id, c->direct)) pod_ui_notice(u, "Still sending the last message", now);
        return;
    }
    if (stroke_up(u, x, y)) {   // it discards the note
        c->recording = false;
        u->dirty = true;
        put(u, POD_FX_VOICE_ABORT, c->direct, "");
        pod_ui_note_over(u, false, now);
    } else if (tap && u->hit.action == POD_A_FOLLOW && !strcmp(u->hit.id, c->direct)) {
        c->sending = true;
        sends(c, c->direct, now);
        u->dirty = true;
        put(u, POD_FX_VOICE_END, c->direct, "");
    }
}

void pod_ui_note_over(pod_ui_t *u, bool sent, uint32_t now_ms)
{
    struct pod_chief *c = &u->model.chief;
    c->recording = c->sending = false;
    if (!sent) sends_no_more(c, c->direct);
    c->sent_until = sent ? now_ms + POD_TILE_SENT_MS : 0;
    // The talk that waited goes on: with Chief's words where the light waits for them, else with theirs.
    if (c->talk && !c->thinking) pod_ui_turn_over(u, true, now_ms);
}

// Chief is not there: the light, or this row, shakes its head. Where the computer said so it hears of each such tap, and looks again.
static void no(pod_ui_t *u, const char *row, uint32_t now)
{
    struct pod_chief *c = &u->model.chief;
    c->refused_at = c->asked_at = now ? now : 1;
    pod_copy_str(c->refused, sizeof c->refused, row);
    if (c->gone) say(u, "seen", "");
}

static void tapped(pod_ui_t *u, uint32_t now, bool *changed)
{
    struct pod_chief *c = &u->model.chief;
    const pod_hit_t *h = &u->hit;
    *changed = true;
    switch (h->action) {
    case POD_A_CHIEF:
        if (c->ready) light_tap(u, now);
        else no(u, "", now);
        break;
    case POD_A_DECISION: {
        bool waits = false;   // gone meanwhile, or decided: nothing
        for (int i = 0; i < u->model.decisions.rows; i++)
            waits |= !u->model.decisions.row[i].green_ms && !strcmp(u->model.decisions.row[i].d.id, h->id);
        if (waits && !c->ready) no(u, h->id, now);
        else if (waits) {
            row_tap(u, h->id, now);
            pod_ui_to_light(u, now);
        }
        break;
    }
    case POD_A_MODE:   // and nothing else: a talk goes on
        if (c->ready) say(u, "mode", decisions_mode_next(&u->model.decisions, (dec_mode_t)h->arg, now));
        else no(u, "mode", now);
        break;
    case POD_A_FOLLOW: {
        const pod_agent_t *a = pod_model_find(&u->model, h->id);
        if (a) tile_tap(u, a, now);
        break;
    }
    case POD_A_APPS:   // the key that does something goes out of sight, and it ends as on the way to another screen
        if (on_line(&u->model.chief)) closes(u, now);
        picker(u, true, now);
        break;
    case POD_A_PICK_APP:   // nothing on the computer changes by it: whom each app holds is known here
        u->moved = true;
        if (u->nav.picking) {
            const bool stays = !strcmp(h->id, u->nav.app);
            if (!stays) pod_copy_str(u->nav.front, sizeof u->nav.front, u->model.app_shown);   // whatever came to the front meanwhile
            picker(u, false, now);
            if (stays) break;
        }
        pod_copy_str(u->nav.app, sizeof u->nav.app, h->id);
        u->nav.app_y = 0;
        u->nav.slides_at = 0;
        u->grid = (pod_glide_t){0};
        if (h->arg) {   // the whole name is seen
            const int from = u->nav.apps_x + u->nav.apps_away, to = from + h->arg;
            u->nav.apps_x = to < 0 ? 0 : to > u->frame.apps_max ? u->frame.apps_max : to;
            pod_glide_to(&u->apps, from, u->nav.apps_x, 0, 0, now);
        }
        pod_nav_sync(&u->nav, &u->model);   // it may have gone under the finger
        if (on_line(c) && !shown(u, c->line)) closes(u, now);
        if (c->lines && !on_line(c)) pod_live_arrange(&u->model);
        u->unsettled |= on_line(c);   // then once its key is at rest
        break;
    default:
        break;
    }
}

void pod_ui_touched(pod_ui_t *u, uint32_t now_ms)
{
    u->last_touch_ms = now_ms;
    if (!u->model.chief.ready || (u->seen_ms && now_ms - u->seen_ms < 30000)) return;
    u->seen_ms = now_ms ? now_ms : 1;
    say(u, "seen", "");
}

static void touched_at(pod_ui_t *u, int x, int y, uint32_t now)
{
    enum { TRAIL = sizeof u->trail / sizeof u->trail[0] };
    u->trail[u->trails % TRAIL].x = x;
    u->trail[u->trails % TRAIL].y = y;
    u->trail[u->trails++ % TRAIL].ms = now;
}

// The keys go to the places that the order as it is now gives them. Whether one has another by that.
static bool take_places(pod_ui_t *u, uint32_t now)
{
    static const pod_agent_t *before[POD_AGENTS_MAX], *after[POD_AGENTS_MAX];   // under the app's lock, as all of this
    u->unsettled = false;
    u->nav.slides_by = 0;
    const int n = pod_members(&u->nav, &u->model, before);
    for (int i = 0; i < u->model.agent_count; i++) u->model.agents[i].live_was = 0;
    for (int i = 0; i < n; i++) u->model.agents[before[i] - u->model.agents].live_was = (uint8_t)(i + 1);
    pod_live_arrange(&u->model);
    if (pod_members(&u->nav, &u->model, after) == n && !memcmp(before, after, (size_t)n * sizeof before[0])) return false;
    if (!u->nav.picking) u->nav.slides_at = now ? now : 1;   // out of sight none is on its way, and a finger is for an app
    u->dirty = u->moved = true;
    return true;
}

// Something goes on on Live: a hold is a press then.
static bool goes_on(const pod_ui_t *u, uint32_t now)
{
    const struct pod_chief *c = &u->model.chief;
    return !c->lines || c->talk || c->recording || c->speaking || key_does(u, now);
}

// A finger that has rested on a key for so long pins its agent, or unpins it, and is for nobody from then on: the key goes to its place under it.
static bool holds(pod_ui_t *u, uint32_t now)
{
    if (u->ota || !u->may_pin || !on_key(u)) return false;
    u->may_pin = !goes_on(u, now);
    if (!u->may_pin || now - u->down_ms < POD_HOLD_MS) return false;
    char id[ID_MAX];
    set_id(id, u->hit.id);
    u->cancelled = u->dirty = true;
    u->tap_ms = 0;
    if (!pod_has_tile(&u->model, id)) return true;   // it closed under the finger
    if (!pod_pin(&u->model, id)) {
        pod_ui_notice(u, "Unpin one first", now);
        return true;
    }
    u->pins_new = true;
    const int from = *grid_y(u);
    u->grid = (pod_glide_t){0};
    (void)take_places(u, now);
    if (pod_is_pinned(&u->model, id)) reveal(u, id);
    u->nav.slides_by = from - *grid_y(u);
    return true;
}

static void touch(pod_ui_t *u, bool down, int x, int y, uint32_t now_ms, bool *changed)
{
    *changed = false;
    if (u->ota) return;
    struct pod_chief *c = &u->model.chief;
    const bool pins = u->down && still(u, x, y) && holds(u, now_ms);
    if (down && !u->down) {
        u->down = true;
        u->down_ms = now_ms;
        u->down_light = light_now(c);
        pod_ui_touched(u, now_ms);
        u->dragging = u->hit_valid = false;
        u->cancelled = u->came_ms && now_ms - u->came_ms < POD_SAW_MS;   // it was meant for the screen that went
        memset(&u->hit, 0, sizeof u->hit);
        u->start_x = x;
        u->start_y = y;
        if (u->nav.slides_at && u->nav.screen == POD_LIVE) u->cancelled = true;   // the keys are on their way to other places: none is pressed
        const travels_t t = travels(u);
        // A finger on what moves holds it, and presses nothing.
        const int away = u->nav.screen == POD_LIVE && t.glide == (y < POD_LIVE_TOP ? &u->apps : &u->grid) ? pod_glide(t.glide, now_ms) : 0, at = *t.at + away;
        const bool holds = iabs(away) > POD_NEARLY;
        if (holds) {
            *t.at = at < 0 ? 0 : at > t.limit ? t.limit : at;
            *t.glide = (pod_glide_t){.from = at - *t.at};
            u->moved = *changed = true;
        }
        u->scroll_px = *t.at;
        u->trails = 0;
        u->sw_vx = 0;
        u->sw_last_x = x;
        u->sw_last_ms = now_ms;
        const bool then = u->was.ms && now_ms - u->was.ms < POD_SAW_MS;
        const pod_hit_t *hits = then ? u->was.seen : u->frame.hits;
        // The later hit is drawn on top of the earlier ones: the last added wins.
        for (int i = holds ? -1 : (then ? u->was.seen_count : u->frame.hit_count) - 1; i >= 0 && !u->hit_valid; i--) {
            if (!inside(&hits[i], x, y)) continue;
            u->hit = hits[i];
            u->hit_valid = true;
        }
        u->may_pin = !POD_LIVE_BY_APP && on_key(u) && !goes_on(u, now_ms);   // the round dial, which shows one app, has none
        touched_at(u, x, y, now_ms);
        return;
    }
    if (down) touched_at(u, x, y, now_ms);
    const bool note = c->recording && c->direct[0], line = on_line(c) && u->nav.screen == POD_LIVE;
    if (u->down && !u->cancelled && !note && !(line && !sliding_apps(u)) && u->nav.screen != POD_LIGHT && !u->sideways &&
        drag(u, down, x, y, now_ms, changed)) return;
    if (down) {
        *changed |= pins;
        if (!u->down || u->cancelled) return;
        if (!still(u, x, y)) u->hit_valid = false;
        if ((int32_t)(now_ms - u->sw_last_ms) > 0) {
            const int inst = (x - u->sw_last_x) * 1000 / (int)(now_ms - u->sw_last_ms);
            u->sw_vx = (u->sw_vx + inst) / 2;
            u->sw_last_x = x;
            u->sw_last_ms = now_ms;
        }
        if (iabs(x - u->start_x) > POD_TAP_SLOP && wide(x - u->start_x, y - u->start_y)) u->sideways = true;
        return;
    }
    // The finger is up.
    const bool was = u->down && !u->cancelled, tap = was && !u->dragging && u->hit_valid && inside(&u->hit, x, y);
    u->down = u->sideways = false;
    *changed = u->nav.screen == POD_LIVE && ((!u->grid.takes && u->grid.from) || (!u->apps.takes && u->apps.from) || *grid_y(u) % POD_LIVE_STEP);   // it was held, and goes on
    *changed |= pins;
    if (!was) return;
    if (note) { note_up(u, x, y, tap, now_ms); *changed = true; return; }
    if (line && stroke_up(u, x, y)) {   // it throws the note away, or stops the clip
        pod_ui_talk_over(u, NULL);
        *changed = true;
        return;
    }
    if (swiped(u, x, y, now_ms)) {
        u->tap_ms = 0;
        *changed = true;
        if (u->nav.picking) { picker(u, false, now_ms); return; }
        const bool right = x < u->start_x;   // the finger goes left: what lies right of this screen comes
        if (right && u->nav.screen < POD_LIVE) show(u, u->nav.screen + 1);
        else if (!right && u->nav.screen > POD_DECISIONS) show(u, u->nav.screen - 1);
        return;
    }
    const bool dim = u->nav.screen == POD_LIGHT && !c->ready, taps = still(u, x, y) && (dim || tap);
    // Many tap twice by habit. On Chief's screens, and on a key of Live, the second is no tap of its own: it would end what the first began.
    const bool tile = c->ready && c->lines && u->hit.action == POD_A_FOLLOW;
    if (taps && (u->nav.screen != POD_LIVE || tile)) {
        const bool twice = u->tap_ms && u->down_ms - u->tap_ms < (tile || u->hit.action == POD_A_MODE ? POD_TWICE_SOON_MS : POD_TWICE_MS) &&
                           (!tile || !strcmp(u->tap_id, u->hit.id));
        u->tap_ms = now_ms ? now_ms : 1;
        set_id(u->tap_id, tile ? u->hit.id : "");
        if (twice) return;
    }
    if (dim) {   // the light is off: whatever the touch meant, it gets the small "no"
        no(u, "", now_ms);
        if (!c->gone_at && taps) c->early_at = c->refused_at;
        *changed = true;
        return;
    }
    if (taps) tapped(u, now_ms, changed);
}

void pod_ui_touch(pod_ui_t *u, bool down, int x, int y, uint32_t now_ms, bool *changed)
{
    const bool was = on_key(u);
    touch(u, down, x, y, now_ms, changed);
    *changed |= on_key(u) != was;
}

void pod_ui_touch_cancel(pod_ui_t *u)   // a recording a tap started does not depend on this contact: the next tap sends it
{
    u->dirty |= on_key(u);
    u->down = u->sideways = u->hit_valid = false;
    u->cancelled = true;
}

// The screen under the finger went: the rest of the contact is for nobody, and its lift is no tap.
static void contact_drop(pod_ui_t *u) { if (u->down) u->cancelled = true; }

void pod_ui_back(pod_ui_t *u, uint32_t now_ms)
{
    struct pod_chief *c = &u->model.chief;
    pod_ui_touched(u, now_ms);
    contact_drop(u);
    u->dirty = true;
    if (c->recording && c->direct[0]) {
        put(u, POD_FX_VOICE_ABORT, c->direct, "");
        pod_ui_note_over(u, false, now_ms);
    } else if (on_line(c) && hears_chief(c)) pod_ui_talk_over(u, NULL);   // a note is thrown away, and they stay
    else if (u->nav.screen != POD_LIGHT) show(u, POD_LIGHT);
    else if (c->talk) pod_ui_talk_over(u, "tap");
}

void pod_ui_button(pod_ui_t *u, uint32_t now)
{
    struct pod_chief *c = &u->model.chief;
    if (u->ota) return;
    pod_ui_touched(u, now);
    contact_drop(u);
    u->dirty = true;
    if (c->recording && c->direct[0]) {
        put(u, POD_FX_VOICE_ABORT, c->direct, "");
        pod_ui_note_over(u, false, now);
    } else if (on_line(c) && hears_chief(c)) pod_ui_talk_over(u, NULL);   // a note is thrown away, as by the Pro's button
    const bool here = u->nav.screen == POD_LIGHT, twice = here && u->tap_ms && now - u->tap_ms < POD_TWICE_MS;
    u->tap_ms = now ? now : 1;
    u->tap_id[0] = 0;
    if (twice) return;
    show(u, POD_LIGHT);   // a clip of an agent's stops by that
    if (!c->ready) { no(u, "", now); return; }   // and no talk waits for him: they may have left when he comes
    if (here || c->talk) {
        u->down_ms = now;
        u->down_light = light_now(c);
        light_tap(u, now);
    } else begin_talk(u, now);
}

void pod_ui_button_held(pod_ui_t *u) { if (u->model.chief.talk) pod_ui_talk_over(u, "tap"); }

// ---- voice and clock ----------------------------------------------------------------------------------------

bool pod_ui_talking(const pod_ui_t *u) { return u->model.chief.recording; }

void pod_ui_mic_lost(pod_ui_t *u) { u->model.chief.recording = u->model.chief.sending = false; }

bool pod_ui_voice_out(pod_ui_t *u, bool out)
{
    if (u->voice_out == out) return false;
    u->voice_out = out;
    return true;
}

// In pod_ui_render's and ph_render's order, so the name is what those draw.
const char *pod_ui_screen_name(const pod_ui_t *u)
{
    if (u->ota) return "ota";
    if (u->waiting_for_host) return "waiting";
    if (u->nav.screen == POD_LIVE) return "live";
    if (u->nav.screen == POD_DECISIONS) return "decisions";
    return !u->model.chief.ready && !u->model.chief.speaking ? "off" : hears_chief(&u->model.chief) ? "listen" : "chief";
}

// The rows of DECISIONS follow the computer's list as far as the person's eye and finger allow.
static bool decisions_follow(pod_ui_t *u, uint32_t now_ms)
{
    const struct pod_chief *c = &u->model.chief;
    // Behind the light, while the talk is on that began there, it stays as they left it.
    const bool behind = u->nav.screen == POD_LIGHT && u->back == POD_DECISIONS;
    const decisions_eye_t eye = {.looked = u->nav.screen == POD_DECISIONS || behind, .held = u->down,
                                 .rested = !c->talk && now_ms - u->last_touch_ms >= DEC_REST_MS};
    return decisions_step(&u->model.decisions, eye, now_ms);
}

void pod_ui_unsettle(pod_ui_t *u) { u->unsettled = true; }

// The keys take their places by the order as it is now, where nothing holds them: no finger, no key that does something, no list that moves, no pet that still sends. Else this is asked
// again as soon as that is over. The list stays where it is scrolled to.
static bool live_settles(pod_ui_t *u, uint32_t now)
{
    const struct pod_chief *c = &u->model.chief;
    if (!u->unsettled || u->nav.screen != POD_LIVE || !c->lines) return false;
    if (u->down || key_does(u, now) || c->recording || u->grid.takes || u->grid.from) return false;
    return take_places(u, now);
}

static uint32_t edge_ms(const pod_ui_t *u, uint32_t now_ms)
{
    // A light that is off does not move, but for its small "no" and on the way there.
    const struct pod_chief *c = &u->model.chief;
    // The light in a talk, and on its way out of one, has thirty pictures a second. A late one is drawn for its own time.
    enum { TALKS_MS = 33 };
    const bool shakes = c->refused_at && now_ms - c->refused_at < CHIEF_NO_MS, light = u->nav.screen == POD_LIGHT;
    const bool goes = (c->over_at && now_ms - c->over_at < CHIEF_FADE_MS) || (c->gone_at && now_ms - c->gone_at < CHIEF_FADE_MS);
    const bool live = u->nav.screen == POD_LIVE;   // it stands still, but for the light on a key, a key that comes up and a figure at work; and the lamps have a clock of their own
    const bool fast = live ? u->frame.moves : light && ((c->talk && !c->line[0]) || goes || shakes || (c->sent_at && now_ms - c->sent_at < CHIEF_SENT_MS + CHIEF_BACK_MS));
    const bool rests = live ? !fast && !u->frame.works : light && !c->ready && !c->talk && !goes && !shakes;
    const uint32_t step = fast ? TALKS_MS : POD_PH_ANIM_MS;
    uint32_t edge = rests ? 1000 : step - now_ms % step;
    if (live && u->frame.blinks && ph_blink_ms(now_ms) < edge) edge = ph_blink_ms(now_ms);
    if (u->nav.screen == POD_DECISIONS && (shakes || decisions_moving(&u->model.decisions, now_ms)) && edge > 30) edge = 30;
    if (u->notice_on) {   // a notice clears on time, not at the pet's next step
        int32_t left = (int32_t)(u->notice_until - now_ms);
        if (left < 1) left = 1;
        if ((uint32_t)left < edge) edge = (uint32_t)left;
    }
    if (u->may_pin && on_key(u)) {   // no touch comes while a finger rests
        const uint32_t held = now_ms - u->down_ms, left = held < POD_HOLD_MS ? POD_HOLD_MS - held : 1;
        if (left < edge) edge = left;
    }
    return edge;
}

uint32_t pod_ui_wake_ms(const pod_ui_t *u, uint32_t now_ms) { return edge_ms(u, now_ms); }

bool pod_ui_clock_tick(pod_ui_t *u, uint32_t now_ms)
{
    if (u->nav.held && !u->down && !key_does(u, now_ms)) {   // to the app in front, and not under a finger
        synced(u);
        u->dirty = true;
    }
    // clock_stamp is the time of the next edge. Due: redraw and set the next. A screen whose edge comes sooner than the
    // one waited for (a pet after a quiet screen) also redraws now.
    const bool toasted = toast_due(u, now_ms), followed = decisions_follow(u, now_ms), moved = holds(u, now_ms) || live_settles(u, now_ms) || followed;
    uint32_t next = now_ms + edge_ms(u, now_ms);
    bool due = (int32_t)(now_ms - u->clock_stamp) >= 0, sooner = (int32_t)(next - u->clock_stamp) < 0;
    if (due || sooner) u->clock_stamp = next;
    return due || sooner || toasted || moved;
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

void pod_ui_library_rows(pod_ui_t *u, const pod_library_row_t *rows, int count, uint32_t now_ms)
{
    for (int i = 0; i < count; i++)
        pod_model_library_app_row(&u->model, rows[i].id, rows[i].name, rows[i].engine, rows[i].machine, rows[i].status,
                                  rows[i].age_s, rows[i].app, POD_CAPS_ALL & ~rows[i].caps_off, now_ms);
    rebuild_tabs(u);   // new agents may be members of a tab
    synced(u);
}

int pod_ui_library_page(pod_ui_t *u, const pod_library_row_t *rows, int count, int offset, int total,
                        uint32_t now_ms)
{
    pod_ui_library_rows(u, rows, count, now_ms);
    int next = offset + count;
    // The daemon clamps an offset past the last full page, so the page's own offset + count is where it ended.
    if (!u->sweep.active || count <= 0 || next >= total || next <= u->sweep.last_next) {
        if (u->sweep.active) {
            pod_model_library_end(&u->model);
            rebuild_tabs(u);
            synced(u);
            u->sweep.active = false;
        }
        next = -1;
    } else {
        u->sweep.last_next = next;
    }
    return next;
}

void pod_ui_notice(pod_ui_t *u, const char *text, uint32_t now_ms)
{
    pod_copy_str(u->notice, sizeof u->notice, text);
    u->notice_until = now_ms + 3000;
    u->notice_on = u->notice[0] != 0;
    u->notice_bad = false;
    u->dirty = true;
}

void pod_ui_notice_bad(pod_ui_t *u, const char *text, uint32_t now_ms)
{
    pod_ui_notice(u, text, now_ms);
    u->notice_bad = true;
}

// The waiting toast as the notice once no note is open; taken either way, so a stale one is gone, not shown.
static bool toast_due(pod_ui_t *u, uint32_t now_ms)
{
    if (!u->toast_wait[0] || pod_ui_talking(u)) return false;
    const bool fresh = (int32_t)(now_ms - u->toast_wait_ms) <= PRO_TOAST_WAIT_MS;
    if (fresh) {
        pod_ui_notice(u, u->toast_wait, now_ms);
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

// ---- notifications -----------------------------------------------------------------------------------------

bool pod_ui_notify(pod_ui_t *u, const char *agent_id, pod_tier_t tier, uint32_t now_ms)
{
    return pod_ui_notify_text(u, agent_id, tier, NULL, false, now_ms);
}

bool pod_ui_notify_text(pod_ui_t *u, const char *agent_id, pod_tier_t tier, const char *text, bool question, uint32_t now_ms)
{
    pod_model_clock(&u->model, now_ms);
    const pod_agent_t *a = pod_model_find(&u->model, agent_id);
    if (!a || tier == POD_TIER_SILENT) return false;
    char joined[POD_UNREAD_TEXT];
    if (!text) {
        pod_model_recap_joined(a, joined, sizeof joined);
        text = joined;
    }
    if (question) pod_model_unread_ask(&u->model, a->id, a->name, text, now_ms);
    else pod_model_unread_add(&u->model, a->id, a->name, text, (int32_t)pod_agent_secs(a, now_ms), now_ms);
    u->dirty = true;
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


// ---- Needs you rows: who asks, on their tiles ----------------------------------------------------------------

bool pod_ui_needs(pod_ui_t *u, const ht_need_t *rows, int count, uint32_t now_ms)
{
    return pod_model_needs(&u->model, rows, count, now_ms);
}

void pod_ui_needs_on(pod_ui_t *u, bool needs) { pod_model_needs_on(&u->model, needs, false); }
