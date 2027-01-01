// Live, a keypad: nine crystal keys, one for each agent, for everyone and for every filter (docs/live-talk.md). A key is a figure and a name. Green
// and blinking, it has something new; the one on which somebody talks has the light alone, or while they do, its agent's pet, which sends their words as they hang up. Dim are all of them while the Pro has no computer.
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_apps.h"
#include "pod/pod_draw.h"
#include "pod/pod_key.h"
#include "pod/pod_pet.h"
#include "pod/pod_view_shared.h"
#ifdef POD_KEY_ROUND
#include "pod/round_pet.h"
#endif
#include "pro_canvas.h"

#define C(rgb) ht_rgb(rgb)

// ---- what changes over time ----------------------------------------------------------------------------------

enum { STEP = 33 };   // from one picture to the next of what moves
static float ease(float x) { return x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x); }

// The lamp calls twice every two seconds, all green keys at once. It comes quickly and goes slowly, as a filament does.
enum { ROUND = 2000, CALL = 440, UP = 80, ON = 200 };
static uint32_t call_at(uint32_t now) { return now % ROUND < CALL ? now % ROUND : now % ROUND - CALL; }

static unsigned lamp(uint32_t now)
{
    const uint32_t t = call_at(now);
    const float much = t < ON ? ease(t / (float)UP) : 1 - ease((t - ON) / (float)(CALL - ON));
    return (unsigned)(much * (POD_KEY_LAMPS - 1) + .5f);
}

uint32_t ph_blink_ms(uint32_t now)
{
    const uint32_t t = call_at(now);
    if (t < UP || (t >= ON && t < CALL)) return STEP - now % STEP;
    return t < ON ? ON - t : ROUND - now % ROUND;
}

// Something that comes in `comes` ms and goes in `goes`: how much of it there is now, 0 .. 255. Turned round on its way it goes back from where it is.
static unsigned turn(pod_turn_t *t, bool on, uint32_t now, unsigned comes, unsigned goes)
{
    if (t->on != on) {
        const uint32_t took = t->on ? comes : goes, gone = now - t->at, left = t->moves && gone < took ? took - gone : 0;
        *t = (pod_turn_t){on, true, now - left * (on ? comes : goes) / took - STEP};   // this picture is its first step
    }
    const uint32_t gone = now - t->at, takes = on ? comes : goes;
    if (gone >= takes) t->moves = false;
    const float much = t->moves ? ease(gone / (float)takes) : 1;
    return (unsigned)(255 * (on ? much : 1 - much) + .5f);
}

// Under a finger it is all the way down in the same picture. A press takes its time however short the touch was; then it comes up by half, and whole. A finger that goes on, to stroke or to swipe, lets it up at once.
static pod_key_depth_t depth(pod_live_key_t *k, bool finger, bool strokes, uint32_t now)
{
    enum { PRESS = 190, HALF = 60 };
    if (finger && !k->held) k->in = now;
    if (!finger && k->held) {
        k->rises = true;
        k->up = !strokes && now - k->in < PRESS ? k->in + PRESS : now;
    }
    k->held = finger;
    const int32_t since = (int32_t)(now - k->up);
    if (k->rises && since >= HALF) k->rises = false;
    return finger || (k->rises && since < 0) ? POD_KEY_DOWN : k->rises ? POD_KEY_HALF : POD_KEY_UP;
}

// ---- its name ------------------------------------------------------------------------------------------------

enum { INK = 0xEFEFEF, OTHER_INK = 0xACACAC, CHOSEN_INK = 0xF6F6F6, GLASS = 0x151617, PLATE = 0x151618 };   // INK, GLASS: a name on the round dial's black key, and that under it
// ROW, ROW_2: what the first and the second row of a key take. FIRST, SECOND: their baselines, from the middle of its face.
#ifdef POD_KEY_ROUND   // a disc is narrower the lower it is
enum { LETTER = 20, ROW = 122, ROW_2 = 88, FIRST = 27, SECOND = 48 };
static const ht_pro_font_t *const LETTERS = &ph_sb_20;
#else   // clear of the gleam on both sides of its face: 176, and the empty point that the letters have on each side
enum { LETTER = 24, ROW = 178, ROW_2 = ROW, FIRST = 49, FIRST_OF_2 = 33, SECOND = 59 };   // one row stands in the middle of the two
enum { NAME_INK = 0xFFFFFF, CRYSTAL = 0x303640, GREEN = 0x307855 };   // of a name, and the cap under it
static const ht_pro_font_t *const LETTERS = &ph_sb_24;
#endif

static bool breaks(const char *n, size_t i) { return n[i] && strchr(" -./_", n[i - 1]) && !strchr(" -./_", n[i]); }   // a row may begin at i
static bool capital(const char *n, size_t i) { return n[i - 1] >= 'a' && n[i - 1] <= 'z' && n[i] >= 'A' && n[i] <= 'Z'; }   // … and where nothing else breaks it, here
static void piece(char *to, const char *from, size_t n)   // without the spaces around it
{
    for (; n && *from == ' '; n--) from++;
    while (n && from[n - 1] == ' ') n--;
    memcpy(to, from, n);
    to[n] = 0;
}
static int wide(const char *text) { return ht_pro_width(LETTERS, text); }

// As many whole words as one row holds, or as much as fits of a first one that is longer than that. Returns where the next row begins.
static size_t fill(char *to, const char *name, int room)
{
    size_t best = 0, i = 1;
    for (const size_t n = strlen(name); i <= n; i++) {
        if (i < n && !breaks(name, i)) continue;
        piece(to, name, i);
        if (wide(to) <= room) best = i;
    }
    if (best) {
        piece(to, name, best);
        return best;
    }
    for (const char *p = name; *p;) {
        const char *const letter = p;
        (void)ht_utf8_next(&p);
        piece(to, name, (size_t)(p - name));
        if (wide(to) <= room) continue;
        piece(to, name, (size_t)(letter - name));
        break;
    }
    for (i = 1; name[i] && !breaks(name, i);) i++;
    return i;
}

// One row where that is enough, else two: broken where the longer one is as short as can be, and rather at a space. What two do not hold ends with its last whole word, without dots.
static void rows_of(const char *name, char row[2][CABLE_NAME_MAX])
{
    enum { NO_SPACE = 20 };
    char a[CABLE_NAME_MAX], b[CABLE_NAME_MAX];
    const size_t all = strlen(name);
    int least = 1 << 20;
    row[1][0] = 0;
    piece(row[0], name, all);
    if (wide(row[0]) <= ROW) return;
    bool one = true;   // word
    for (size_t i = 1; i < all; i++) one &= !breaks(name, i);
    for (size_t i = 1; i < all; i++) {
        if (!(one ? capital(name, i) : breaks(name, i))) continue;
        piece(a, name, i);
        piece(b, name + i, all - i);
        const int up = wide(a), low = wide(b), cost = (up > low ? up : low) + (name[i - 1] == ' ' ? 0 : NO_SPACE);
        if (up > ROW || low > ROW_2 || cost > least || (cost == least && up <= low)) continue;
        least = cost;
        pod_copy_str(row[0], CABLE_NAME_MAX, a);
        pod_copy_str(row[1], CABLE_NAME_MAX, b);
    }
    if (row[1][0]) return;
    size_t at = fill(row[0], name, ROW);
    if (at < all) at += fill(row[1], name + at, ROW_2);
    if (at < all) for (size_t i = strlen(row[1]); i && strchr("-./_", row[1][i - 1]);) row[1][--i] = 0;
}

static void words(ht_scene_t *s, int x, int baseline, const ht_pro_font_t *f, int size, unsigned ink, const char *text)
{
    if (*text) ht_pro_text(s, x, baseline - size, ht_pro_width(f, text) + 2, f, C(ink), text);
    else pod_key_nothing(s);
}

// ---- its pet -------------------------------------------------------------------------------------------------

enum { GOES = 140, BACK = 160 };   // figure and name

// One listens at most, and one sends. Each has as many runs whether it is there or not, behind those of all keys.
#ifdef POD_KEY_ROUND   // they are of the dial's own set
static void pet(ht_scene_t *s, const ph_pet_at_t *p, bool listens, uint32_t now, uint32_t since) { round_pet(s, p->cx, p->cy, p->a ? p->a->engine : NULL, listens, now, now - since); }
#else
static void pet(ht_scene_t *s, const ph_pet_at_t *p, bool listens, uint32_t now, uint32_t since)
{
    enum { RUNS = 10 };
    const int first = s->count;
    if (p->a) {
        const int side = !strcmp(p->a->engine, "claude") ? 168 : 124, x = p->cx - side / 2, y = p->cy - side / 2;   // as large as the cap takes: Claude's is wide
        pod_pet_draw_flat(s, x, y, side, p->a->engine, listens ? POD_SCENE_LISTEN : POD_SCENE_SEND, now, listens ? 0 : since, CRYSTAL, 8);   // the cap is nearly of one colour: a frame is made smaller once
    }
    while (s->count < first + RUNS && s->count < HT_RUNS) pod_key_nothing(s);
}
#endif
void ph_live_pets(ht_scene_t *s, const pod_model_t *m, const ph_pet_at_t pets[2], uint32_t now) { for (int i = 0; i < 2; i++) pet(s, &pets[i], !i, now, m->chief.sends_at); }

// ---- a key ---------------------------------------------------------------------------------------------------

// Its life on the glass goes on from the last picture. One that comes onto the glass is as it is.
static pod_live_key_t *key_of(pod_out_frame_t *f, const char *id, bool green, bool light)
{
    pod_live_key_t *spare = NULL;
    for (size_t i = 0; i < sizeof f->keys / sizeof f->keys[0]; i++) {
        if (!strcmp(f->keys[i].id, id)) return &f->keys[i];
        if (!f->keys[i].id[0]) spare = &f->keys[i];
    }
    memset(spare, 0, sizeof *spare);
    pod_copy_str(spare->id, sizeof spare->id, id);
    spare->green.on = green;
    spare->light.on = light;
    return spare;
}

// The place at (x, y) is this agent's. It takes as many runs whatever it shows, so that nothing else is drawn anew for it.
void ph_live_key(pod_out_frame_t *f, const pod_model_t *m, const pod_agent_t *a, int x, int y, bool moves, uint32_t now, ph_pet_at_t pets[2])
{
    enum { DIM = 96 };
    ht_scene_t *s = f->scene;
    const bool talks = pod_talks_on(m, a->id), awaited = pod_is_awaited(m, a->id);   // a green one that they pressed stays lit until its agent speaks
    const bool news = awaited || (!talks && pod_is_green(m, a)), works = m->linked && pod_model_eff(m, a) == POD_WORKING;
    pod_live_key_t *k = key_of(f, a->id, news, talks);
    // Never both: the one goes, and then the other comes.
    const unsigned green = turn(&k->green, news && !k->light.on && !k->light.moves, now, 120, 160);
    const unsigned light = turn(&k->light, talks && !k->green.on && !k->green.moves, now, 200, 200);
    const uint32_t since = now - k->light.at;   // figure and name go before the light is there, and come back as it leaves
    float seen = !k->light.moves ? !k->light.on : k->light.on ? 1 - ease(since / (float)GOES) : ease(((float)since - 60) / BACK);
    const ph_pet_t does = ph_live_pet(m, a, now);
    const uint32_t sent = now - m->chief.sends_at - ph_pet_sends_ms(a->engine);   // since when it has: they come back then
    const bool sends = does == PH_PET_SENDS, back = !talks && !news && !sends && !strcmp(a->id, m->chief.sends) && sent < BACK;   // of one that turned green meanwhile they are there already
    if (sends || back) seen = sends ? 0 : ease(sent / (float)BACK);
    if (talks) k->pet = does == PH_PET_LISTENS;
#ifdef POD_KEY_ROUND
    const pod_key_depth_t down = depth(k, !strcmp(f->finger, a->id), f->strokes, now);
#else   // it stays down for as long as something goes on on it
    const bool stays = awaited || talks || sends;
    pod_key_depth_t down = depth(k, stays || !strcmp(f->finger, a->id), f->strokes && !stays, now);
    if (down == POD_KEY_DOWN && talks && k->pet) down = POD_KEY_RING;
#endif
    const bool lit = awaited || talks || down != POD_KEY_UP;

    const int cx = x + POD_KEY_W / 2, cy = y + POD_KEY_FACE + pod_key(s, x, y, down, green, lit ? POD_KEY_LAMPS - 1 : lamp(now), moves);
    char row[2][CABLE_NAME_MAX];
    rows_of(a->name, row);
#ifdef POD_KEY_ROUND
    const int feet = cy;
#else
    const int feet = cy - (row[1][0] ? 3 : 0);   // it makes room for the second row
#endif
    pod_key_figure(s, cx, feet, a->engine, works, green, (unsigned)(seen * (m->linked ? 255 : DIM) + .5f), now);
#ifdef POD_KEY_ROUND
    enum { MIDDLE = -2 };   // of its pet and its ring
    const int first = FIRST;
    const unsigned ink = ph_mix(INK, GLASS, (unsigned)(seen * (m->linked ? 100 : 45) + .5f));
#else
    enum { MIDDLE = -10 };
    const int first = row[1][0] ? FIRST_OF_2 : FIRST;
    const unsigned ink = ph_mix(NAME_INK, green > 127 ? GREEN : CRYSTAL, (unsigned)(seen * (m->linked ? 100 : 45) + .5f));
#endif
    for (int i = 0; i < 2; i++) words(s, cx - wide(row[i]) / 2, cy + (i ? SECOND : first), LETTERS, LETTER, ink, seen > 0 ? row[i] : "");
#ifndef POD_KEY_ROUND   // a pinned one's bar, 3 px under the letters that go lowest
    enum { BAR_W = 48, BAR_H = 5, BAR = 68 };
    if (a->pinned && seen > 0) ht_pro_rect_aa(s, cx - BAR_W / 2, cy + BAR, BAR_W, BAR_H, BAR_H / 2, C(ink));
    else pod_key_nothing(s);
#endif
    if (sends || (does == PH_PET_LISTENS && k->light.on && since >= GOES)) pets[sends] = (ph_pet_at_t){a, cx, cy + MIDDLE};
    if (light && !k->pet && !sends) ph_agent_light(f, m, cx, cy + MIDDLE, light, now);
    else pod_key_nothing(s);
    f->moves |= talks || sends || back || k->green.moves || k->light.moves || k->rises;
    f->blinks |= k->green.on && !lit;
    f->works |= works && !k->light.on;
}

#ifndef POD_KEY_ROUND   // the round dial has its keys round an app
// ---- above and around the keys -------------------------------------------------------------------------------

// All, and the apps that have agents. It runs on to the edge of the glass, which cuts it: that there are more needs no dots.
static void line(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m)
{
    enum { START = 30, APART = 38, ROOM = APART / 2 };
    uint8_t rows[POD_APPS_MAX];
    const int n = pod_line(m, rows);
    const char *id[POD_APPS_MAX + 1] = {""}, *name[POD_APPS_MAX + 1] = {"All"};
    int wide[POD_APPS_MAX + 1], total = START;
    for (int i = 1; i <= n; i++) {
        const pod_app_t *a = &m->apps[rows[i - 1]];
        id[i] = a->id;
        name[i] = strcmp(a->id, POD_APP_HARNESS) ? a->name : pod_host_name(a->id);   // whatever an older Harness calls itself
    }
    for (int i = 0; i <= n; i++) total += APART + (wide[i] = ht_pro_width(&ph_sb_25, name[i]));
    f->apps_max = total > POD_W ? total - POD_W : 0;
    int x = START - (nav->apps_x > f->apps_max ? f->apps_max : nav->apps_x) - nav->apps_away;
    for (int i = 0; i <= n; x += wide[i++] + APART) {
        const int left = x - ROOM, right = x + wide[i] + ROOM;
        if (right <= 0 || left >= POD_W) continue;
        const unsigned ink = !strcmp(id[i], nav->app) ? CHOSEN_INK : OTHER_INK;
        words(f->scene, x, 47, &ph_sb_25, 25, m->linked ? ink : ph_mix(ink, PLATE, 45), name[i]);   // without a computer as dim as the names
        const int hidden = right > POD_W ? right - POD_W : left < 0 ? left : 0;   // a tap on it brings it into sight
        pod_hit_add_id(f, left < 0 ? 0 : left, 0, (right > POD_W ? POD_W : right) - (left < 0 ? 0 : left), POD_LIVE_TOP, POD_A_PICK_APP, hidden, id[i]);
    }
}

enum { LEFT = 12, BOTTOM = POD_LIVE_TOP + POD_LIVE_COLS * POD_LIVE_STEP };   // of the keys

// A green key that is out of sight lies under the plate: its light comes out under the edge that they stroke it in from, in its column, and calls as it does. The more is to be seen of
// the key itself, the less of that.
static void further(pod_out_frame_t *f, const pod_model_t *m, const pod_agent_t *const *list, int n, int scroll, uint32_t now)
{
    enum { SEEN = 60, DIM = 41 };   // DIM: a lamp's least, of 255
    int light[2][POD_LIVE_COLS] = {{0}};
    for (int i = 0; i < n; i++) {
        if (!pod_is_green(m, list[i])) continue;
        const int above = (i / POD_LIVE_COLS + 1) * POD_LIVE_STEP - scroll, below = scroll + BOTTOM - POD_LIVE_TOP - i / POD_LIVE_COLS * POD_LIVE_STEP;   // what is to be seen of it
        const int seen = above < below ? above : below, much = seen <= 0 ? 255 : seen < SEEN ? 255 - 255 * seen / SEEN : 0;
        int *at = &light[above < below][i % POD_LIVE_COLS];
        if (much > *at) *at = much;
    }
    const int calls = DIM + (255 - DIM) * (int)lamp(now) / (POD_KEY_LAMPS - 1);
    for (int top = 0; top < 2; top++) for (int c = 0; c < POD_LIVE_COLS; c++) {
        pod_key_glow(f->scene, LEFT + POD_KEY_W * c, top ? POD_LIVE_TOP : BOTTOM, top, (unsigned)(light[top][c] * calls / 255));
        f->blinks |= light[top][c] != 0;
    }
}

// The plate. Under a stroke its keys move, and the plate around them does not: it is a breath lighter at its top, so each row shows the keys of the plate that are the nearest to it. Past
// the first and the last row there is the bare plate.
static void plate(ht_scene_t *s, int moved, bool past)
{
    if (!moved) {
        pod_key_plate(s, 0, POD_W, 0);
        return;
    }
    const int by = moved * 2 < POD_LIVE_STEP ? moved : moved - POD_LIVE_STEP;
    if (by > 0) {
        pod_key_plate(s, POD_LIVE_TOP, BOTTOM - POD_LIVE_TOP - by, POD_LIVE_TOP + by);
        pod_key_plate(s, BOTTOM - by, by, past ? POD_LIVE_TOP - by : BOTTOM - POD_LIVE_STEP);
    } else {
        pod_key_plate(s, POD_LIVE_TOP, -by, past ? POD_LIVE_TOP + by : POD_LIVE_TOP + POD_LIVE_STEP + by);
        pod_key_plate(s, POD_LIVE_TOP - by, BOTTOM - POD_LIVE_TOP + by, POD_LIVE_TOP);
    }
}

void ph_live(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m, uint32_t now)
{
    enum { UNDER = 24 };        // a key that has gone so far under the plate's edge has the whole of its shadow
    if (!pod_key_ready()) {   // the first moment after a start
        f->moves = true;
        return;
    }
    ht_scene_t *s = f->scene;
    const pod_agent_t *list[POD_AGENTS_MAX];
    const int n = pod_members(nav, m, list), offset = nav->app[0] ? nav->app_y : nav->live_y, limit = pod_live_max(n);
    const int rests = offset > limit ? limit : offset, scroll = rests + nav->away;   // it may be past an end, by a little
    const int row = (scroll + POD_LIVE_STEP) / POD_LIVE_STEP - 1, moved = scroll - row * POD_LIVE_STEP, first = row < 0 ? 0 : row * POD_LIVE_COLS;
    const int last = (row + POD_LIVE_COLS + (moved ? 1 : 0)) * POD_LIVE_COLS, end = last < n ? last : n;
    // Each that is to be seen, in the order they are painted: who stands, then who goes down, and over them who comes up.
    typedef struct { const pod_agent_t *a; int16_t x, y; } seen_t;
    enum { MOST = sizeof f->keys / sizeof f->keys[0] };
    seen_t seen[MOST];
    int count = 0, stand = 0;
    const uint32_t since = now - nav->slides_at;
    bool slides = nav->slides_at && since < POD_SLIDE_MS && !moved;
    const float t = slides ? ease(since / (float)POD_SLIDE_MS) : 1;
    const int by = (int)(nav->slides_by * (1 - t));   // the grid goes there with them, to a key that was pinned
    for (int way = 0; slides && way < 3; way++) {
        for (int i = 0; i < n && slides; i++) {
            const int was = list[i]->live_was ? list[i]->live_was - 1 : i, goes = was < i ? 1 : was > i ? 2 : nav->slides_by ? 1 : 0;
            if (goes != way) continue;
            const int x0 = was % POD_LIVE_COLS, y0 = was / POD_LIVE_COLS, x1 = i % POD_LIVE_COLS, y1 = i / POD_LIVE_COLS;
            const int x = LEFT + (int)(POD_KEY_W * (x0 + (x1 - x0) * t) + .5f), y = POD_LIVE_TOP - scroll - by + (int)(POD_LIVE_STEP * (y0 + (y1 - y0) * t) + .5f);
            if (y + POD_LIVE_STEP <= POD_LIVE_TOP || y >= BOTTOM) continue;
            if (count == MOST) slides = false;   // more than can be drawn: they stand at their new places in one picture
            else seen[count++] = (seen_t){list[i], (int16_t)x, (int16_t)y};
        }
        if (!way) stand = count;
    }
    if (!slides) {
        count = 0;
        for (int i = first; i < end; i++) seen[count++] = (seen_t){list[i], (int16_t)(LEFT + POD_KEY_W * (i % POD_LIVE_COLS)), (int16_t)(POD_LIVE_TOP - scroll + POD_LIVE_STEP * (i / POD_LIVE_COLS))};
        stand = count;
    }
    for (int k = 0; k < MOST; k++) {
        bool there = false;
        for (int i = 0; i < count; i++) there |= !strcmp(f->keys[k].id, seen[i].a->id);
        if (!there) f->keys[k].id[0] = 0;
    }
    const int off = slides ? (scroll + by) % POD_LIVE_STEP : moved;   // from a whole row
    plate(s, off, scroll < 0 || scroll > limit);
    const bool there = rests % POD_LIVE_STEP == 0 && nav->away <= POD_NEARLY && nav->away >= -POD_NEARLY;
    ph_pet_at_t pets[2] = {{0}};   // who listens, and who sends
    for (int i = 0; i < count; i++) ph_live_key(f, m, seen[i].a, seen[i].x, seen[i].y, i >= stand, now, pets);
    for (int i = first; i < end; i++) {
        const int x = LEFT + POD_KEY_W * (i % POD_LIVE_COLS), at = POD_LIVE_TOP - scroll + POD_LIVE_STEP * (i / POD_LIVE_COLS) + nav->away;
        if (there && at >= POD_LIVE_TOP && at < BOTTOM) pod_hit_add_id(f, x, at, POD_KEY_W, POD_LIVE_STEP, POD_A_FOLLOW, (int)(list[i] - m->agents), list[i]->id);   // all of its place is the finger's
    }
    ph_live_pets(s, m, pets, now);
    const int under = off * 2 < POD_LIVE_STEP ? off : POD_LIVE_STEP - off;
    for (int top = 0; top < 2; top++) pod_key_shade(s, top ? POD_LIVE_TOP : BOTTOM, top, under < UNDER ? (unsigned)(255 * under / UNDER) : 255);
    if (moved || count > stand) {   // they go under the edges of the plate
        pod_key_plate(s, 0, POD_LIVE_TOP, 0);
        pod_key_plate(s, BOTTOM, POD_W - BOTTOM, BOTTOM);
    }
    if (pod_home_keys(m)) line(f, nav, m);
    further(f, m, list, n, scroll, now);
}
#endif
