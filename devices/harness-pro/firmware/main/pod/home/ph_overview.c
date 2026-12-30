// Live, a switchboard: nine keys, one for each agent, for everyone and for every filter (docs/live-talk.md). A key is a figure and a name. Black, it has nothing new; green and
// blinking, it has; the one they talk to is in, and its pet listens, then sends; the one that speaks is in, and has the ring. Dim are all of them while the Pro has no computer.
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pod/pod_key.h"
#include "pod/pod_pet.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)
enum { INK = 0xFFFFFF, GREY = 0x8E939C, GONE_INK = 0x767B84 };

void ph_engine_logo(ht_scene_t *s, int x, int y, int size, const char *engine, unsigned fill)
{
    if (engine && pod_logo_draw(s, x, y, size, engine)) return;
    ht_pro_rect_aa_stroke(s, x, y, size, size, size / 5, C(0x8A909A), C(fill));
    int w = ht_pro_width(&ph_mono_22, ">_");
    ph_text(s, x + (size - w) / 2, y + size / 2, w + 2, &ph_mono_22, PH_INK2, ">_");
}

// ---- the lamp behind the green keys --------------------------------------------------------------------------

// Blink, blink, and a pause, all of them at once. Like a bulb it comes quicker than it goes.
enum { ROUND = 2000, SECOND = 420, UP = 90, ON = 210, OUT = 410, STEP = 33 };   // STEP: from one picture to the next of what moves fast
static uint32_t blink_at(uint32_t now) { return now % ROUND < SECOND ? now % ROUND : now % ROUND - SECOND; }

static unsigned lamp(uint32_t now)
{
    const uint32_t t = blink_at(now), much = t < UP ? 255 * t / UP : t < ON ? 255 : t < OUT ? 255 - 255 * (t - ON) / (OUT - ON) : 0;
    return (much * (POD_KEY_LAMPS - 1) + 127) / 255;
}

uint32_t ph_blink_ms(uint32_t now)
{
    const uint32_t t = blink_at(now);
    if (t < UP || (t >= ON && t < OUT)) return STEP - now % STEP;
    return t < ON ? ON - t : now % ROUND < SECOND ? SECOND - now % ROUND : ROUND - now % ROUND;
}

// ---- a key ---------------------------------------------------------------------------------------------------

// How far in it is: under the finger at once and all the way, while they are on its line a little less. Let go it comes up in a tenth of a second.
static int key_in(pod_out_frame_t *f, const char *id, bool on, uint32_t now)
{
    enum { RISES = 100, SLOTS = sizeof f->keys / sizeof f->keys[0] };
    const int to = !strcmp(f->finger, id) ? POD_KEY_DEEP : on ? POD_KEY_LINE : 0;
    int k = 0, spare = 0;
    while (k < SLOTS && strcmp(f->keys[k].id, id)) k++;
    if (k < SLOTS) f->keys[k].seen = true;
    if (k < SLOTS && f->keys[k].in > to) {
        if (f->keys[k].held) {   // let go since the last picture, and a step up in this one
            f->keys[k].held = false;
            f->keys[k].at = now - STEP;
        }
        const uint32_t gone = now - f->keys[k].at;
        const int in = gone < RISES ? f->keys[k].in - (int)gone * POD_KEY_DEEP / RISES : 0;
        if (in > to) {
            f->moves = true;
            return in;
        }
    }
    for (int i = 1; i < SLOTS; i++) if (f->keys[spare].id[0] && (!f->keys[i].id[0] || now - f->keys[i].at > now - f->keys[spare].at)) spare = i;
    if (k == SLOTS && !to) return 0;
    if (k == SLOTS) k = spare;
    pod_copy_str(f->keys[k].id, sizeof f->keys[k].id, to ? id : "");
    f->keys[k].in = (uint8_t)to;
    f->keys[k].held = f->keys[k].seen = true;
    f->keys[k].at = now;
    return to;
}

enum { ROW = POD_KEY_W - 24 };   // what a row of a key takes

// As much of a name as one row takes: whole words where more follows on the next one, unless the first is too long for that. Returns where the next begins.
static size_t row_of(char *out, const char *name, bool last)
{
    size_t ends[CABLE_NAME_MAX], fits;
    int n = 0, low = 1;
    for (const char *p = name; *p && n < CABLE_NAME_MAX;) {
        (void)ht_utf8_next(&p);
        ends[n++] = (size_t)(p - name);
    }
    for (int high = n; low < high;) {   // as many letters as fit
        const int mid = (low + high + 1) / 2;
        memcpy(out, name, ends[mid - 1]);
        out[ends[mid - 1]] = 0;
        if (ht_pro_width(&ph_sb_22, out) <= ROW) low = mid;
        else high = mid - 1;
    }
    fits = n ? ends[low - 1] : 0;
    size_t next = name[fits] == ' ' ? fits + 1 : fits;
    for (int i = low; !last && name[fits] && next == fits && i > 1; i--) {
        const char *const letter = &name[ends[i - 1] - 1];
        if (*letter == ' ') { fits = ends[i - 1] - 1; next = fits + 1; }
        else if (strchr("-_/.", *letter)) { fits = next = ends[i - 1]; break; }
    }
    out[0] = 0;
    memcpy(out, name, fits);
    out[fits] = 0;
    return next;
}

// It is printed on two rows where one is too short, and what is longer still ends with the key.
static void print(ht_scene_t *s, const char *name, int cx, int y, unsigned ink, bool lit)
{
    enum { APART = 25 };
    char row[2][CABLE_NAME_MAX + 8] = {"", ""};
    if (ht_pro_width(&ph_sb_22, name) <= ROW) pod_copy_str(row[0], sizeof row[0], name);
    else (void)row_of(row[1], name + row_of(row[0], name, false), true);
    for (int i = 0; i < 2 && row[i][0]; i++) {
        const int w = ht_pro_width(&ph_sb_22, row[i]), at = y + (row[1][0] ? APART * i - APART / 2 : 0);
        if (lit) ph_text(s, cx - w / 2, at + 1, w + 2, &ph_sb_22, 0x0A5A38, row[i]);   // a dark edge, as print on lit plastic has
        ph_text(s, cx - w / 2, at, w + 2, &ph_sb_22, ink, row[i]);
    }
}

// ---- above and around the keys -------------------------------------------------------------------------------

enum { STRIP = POD_LIVE_TOP - 8 };   // the names have it to themselves: keys that are scrolled go under it

static void filter(pod_out_frame_t *f, const char *name, int x, int w, bool chosen, pod_action_t action, const char *id)
{
    enum { ROOM = 19 };
    const int left = x - ROOM, right = x + w + ROOM;
    if (right <= 0 || left >= POD_W) return;
    ph_text(f->scene, x, 40, w + 2, &ph_sb_26, chosen ? INK : GREY, name);   // it runs on to the edge of the glass, which cuts it: that there are more needs no dots
    const int hidden = right > POD_W ? right - POD_W : left < 0 ? left : 0;   // a tap on it brings it into sight
    pod_hit_add_id(f, left < 0 ? 0 : left, 0, (right > POD_W ? POD_W : right) - (left < 0 ? 0 : left), POD_LIVE_TOP, action, hidden, id);
}

static void filters(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m)
{
    enum { LEFT = 34, APART = 38 };
    int rows[POD_TABS_MAX + POD_APPS_MAX], wide[POD_TABS_MAX + POD_APPS_MAX];
    const int n = pod_teams(m, rows), all = ht_pro_width(&ph_sb_26, "All");
    int total = LEFT + all + APART;
    for (int i = 0; i < n; i++) total += APART + (wide[i] = ht_pro_width(&ph_sb_26, rows[i] < POD_TEAM_APP ? m->tabs[rows[i]].name : m->apps[rows[i] - POD_TEAM_APP].name));
    if (!n) return;
    f->filters_max = total > POD_W ? total - POD_W : 0;
    int x = LEFT - (nav->filters_x > f->filters_max ? f->filters_max : nav->filters_x);
    filter(f, "All", x, all, !nav->team_id[0], POD_A_OPEN_TAB, "");
    x += all + APART;
    for (int i = 0; i < n; x += wide[i++] + APART) {
        const bool app = rows[i] >= POD_TEAM_APP;
        const char *id = app ? m->apps[rows[i] - POD_TEAM_APP].id : m->tabs[rows[i]].id, *name = app ? m->apps[rows[i] - POD_TEAM_APP].name : m->tabs[rows[i]].name;
        filter(f, name, x, wide[i], app == nav->team_app && !strcmp(id, nav->team_id), app ? POD_A_PICK_APP : POD_A_OPEN_TAB, id);
    }
}

// A green key outside the glass: a short green bar at the edge that they stroke it in from.
static void further(ht_scene_t *s, const pod_model_t *m, const pod_agent_t *const *list, int n, int first, int end)
{
    enum { W = 96, H = 5 };
    bool up = false, down = false;
    for (int i = 0; i < n; i++)
        if ((i < first || i >= end) && pod_is_green(m, list[i])) *(i < first ? &up : &down) = true;
    if (up) ht_pro_rect_aa(s, (POD_W - W) / 2, STRIP, W, H, 2, C(PH_NEWS));
    if (down) ht_pro_rect_aa(s, (POD_W - W) / 2, POD_W - 12, W, H, 2, C(PH_NEWS));
}

// They are on its line, or record a note for it: whatever is new, it is not green meanwhile.
static bool busy_with(const pod_model_t *m, const char *id) { return pod_on_line(m, id) || (m->chief.recording && !strcmp(id, m->chief.direct)); }

ph_key_shows_t ph_key_shows(const pod_model_t *m, const pod_agent_t *a, uint32_t now)
{
    enum { NOD_MS = 2000 };   // for so long an engine without a pet sends
    const struct pod_chief *c = &m->chief;
    const bool line = pod_on_line(m, a->id), note = c->recording && !strcmp(a->id, c->direct);
    if (note ? !c->sending : line && c->recording) return PH_KEY_LISTENS;
    if (line && !(c->thinking && c->said_at)) return PH_KEY_RING;
    if (strcmp(a->id, c->sends) || (!busy_with(m, a->id) && pod_is_green(m, a))) return PH_KEY_FIGURE;
    uint32_t step;
    const uint32_t whole = pod_pet_steps(a->engine, POD_SCENE_SEND, &step) * step;
    return (int32_t)(now - c->sends_at) < (int32_t)(whole ? whole : NOD_MS) ? PH_KEY_SENDS : PH_KEY_FIGURE;
}

static void pet(ht_scene_t *s, int cx, int cy, const char *engine, bool listens, uint32_t now, uint32_t since)
{
    const int side = !strcmp(engine, "claude") ? 176 : 132, x = cx - side / 2, y = cy - side / 2;   // as large as a key takes: Claude's is wide
    if (listens) pod_pet_draw_flat(s, x, y, side, engine, POD_SCENE_LISTEN, now, 0, 0x000000, 8);   // the glass is as good as black: a frame is made smaller once
    else pod_pet_draw_black(s, x, y, side, engine, POD_SCENE_SEND, now, since, 8);
}

void ph_live(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, uint32_t now_ms)
{
    enum { LEFT = 18, ACROSS = 228 };   // a key's place, all of which is the finger's: no gap between two
    ht_scene_t *s = f->scene;
    const struct pod_chief *c = &m->chief;
    const pod_agent_t *list[POD_AGENTS_MAX];
    const int n = pod_members(nav, m, list), offset = nav->team_id[0] ? nav->members_y : nav->live_y, limit = pod_live_max(n);
    const int scroll = offset > limit ? limit : offset, partial = scroll % POD_LIVE_STEP, first = scroll / POD_LIVE_STEP * POD_LIVE_COLS;
    const int end = first + POD_LIVE_COLS * (POD_LIVE_COLS + (partial ? 1 : 0));
    for (size_t k = 0; k < sizeof f->keys / sizeof f->keys[0]; k++) f->keys[k].seen = false;
    pod_board(s, 0, POD_W);
    for (int i = first; i < end && i < n; i++) {
        const pod_agent_t *a = list[i];
        const pod_state_t state = pod_model_eff(m, a);
        const ph_key_shows_t shows = ph_key_shows(m, a, now_ms);
        const bool listens = shows == PH_KEY_LISTENS, sends = shows == PH_KEY_SENDS, talks = listens || shows == PH_KEY_RING;   // they, or the agent
        const bool sent = !talks && c->told_until && !strcmp(c->told, a->id);   // it has their words. Of a note nobody knows
        const bool green = !busy_with(m, a->id) && pod_is_green(m, a), works = m->linked && (state == POD_WORKING || pod_told(m, a->id));
        const pod_key_look_t look = talks ? POD_KEY_GLASS : green ? POD_KEY_GREEN : POD_KEY_BLACK;
        const int x = LEFT + ACROSS * ((i - first) % POD_LIVE_COLS), y = POD_LIVE_TOP - partial + POD_LIVE_STEP * ((i - first) / POD_LIVE_COLS), cx = x + ACROSS / 2;
        const int cap = y + 10 + pod_key(s, cx - POD_KEY_W / 2, y + 10, look, lamp(now_ms), key_in(f, a->id, talks, now_ms));   // its top edge
        if (shows == PH_KEY_RING) ph_agent_light(f, m, cx, cap + 71, true, now_ms);
        else if ((listens || sends) && pod_pet_for(a->engine)) pet(s, cx, cap + (listens ? 74 : 66), a->engine, listens, now_ms, c->sends_at);
        else pod_key_figure(s, cx, cap + 64, a->engine, works || listens || sends, look, m->linked ? 255 : 96, now_ms);
        print(s, sent ? "Sent" : a->name, cx, cap + (talks ? 151 : 142), m->linked ? INK : GONE_INK, green);
        f->blinks |= green;
        f->works |= (works && !talks) || sends;
        if (!partial) pod_hit_add_id(f, x, y, ACROSS, POD_LIVE_STEP, POD_A_FOLLOW, (int)(a - m->agents), a->id);
    }
    for (size_t k = 0; k < sizeof f->keys / sizeof f->keys[0]; k++) if (!f->keys[k].seen) f->keys[k].id[0] = 0;
    pod_board(s, 0, STRIP);
    filters(f, nav, m);
    further(s, m, list, n, first, end);
}
