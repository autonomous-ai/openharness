// LIVE is of one app, which stands in the middle. A tap on it has the other apps stand round it, over the whole glass, to pick from: six on a page, and
// more are a stroke further. A green dot at an app: an agent there has something new for them. Which app it is, is pod_nav.c's; what a touch does, pod_glue.c's.
#include <math.h>
#include <string.h>

#include "chief_live.h"
#include "chief_views.h"
#include "pod/pod_apps.h"
#include "pod/pod_draw.h"
#include "pro_canvas.h"

enum { MIDDLE = POD_W / 2, ROUND = 150 };         // how far the others are from the middle
enum { WIDE = 140, HIGH = 128, ICON = 82 };       // an app's place, all of it the finger's
enum { NAME = 136, BETWEEN_KEYS = 116 };          // the most a name takes
enum { PLATE = 0x2B2D33 };                        // the keys' plate, as it is at the rows of the dot

static bool news(const pod_model_t *m, const char *app)
{
    for (int i = 0; i < m->agent_count; i++) {
        const pod_agent_t *a = &m->agents[i];
        if (pod_home_key(m, a) && pod_in_app(a, app) && pod_is_green(m, a)) return true;
    }
    return false;
}

// Its icon and its name, around (x, y). Near the edge the name has what the round leaves it. rim: what its dot is cut out of the icon with, as is behind it.
static void place(ht_scene_t *s, const pod_app_t *a, int x, int y, int wide, unsigned ink, bool dot, uint16_t rim)
{
    enum { WITHIN = 227, DOT = 20, RIM = 4 };
    const int cy = y + 40, low = cy + 12 - MIDDLE, off = x < MIDDLE ? MIDDLE - x : x - MIDDLE;
    const int edge = low < WITHIN && low > -WITHIN ? (int)ht_pro_isqrt((unsigned)(WITHIN * WITHIN - low * low)) - off : 0, half = edge < wide / 2 ? edge : wide / 2;
    pod_cell(s, x - ICON / 2, y - HIGH / 2 + 4, chief_app_icon(a->id), 8);
    char name[sizeof a->name];
    (void)ph_fit_words(name, strcmp(a->id, POD_APP_HARNESS) ? a->name : pod_host_name(a->id), &ph_sb_24, 2 * half);
    chief_middle(s, x, cy, &ph_sb_24, ink, name);
    if (!dot) return;
    ht_pro_rect_aa(s, x + 26 - RIM, y - 62 - RIM, DOT + 2 * RIM, DOT + 2 * RIM, DOT / 2 + RIM, rim);
    ht_pro_rect_aa(s, x + 26, y - 62, DOT, DOT, DOT / 2, ht_rgb(PH_NEWS));
}

static void hit(pod_out_frame_t *f, int x, int y, pod_action_t action, const char *app)   // of those to pick from
{
    pod_hit_add_id(f, x - WIDE / 2, y - HIGH / 2, WIDE, HIGH, action, 0, app);
}

void chief_live(pod_out_frame_t *f, const pod_nav_t *nav, const pod_model_t *m)
{
    uint8_t rows[POD_APPS_MAX];
    const int n = pod_line(m, rows);
    const pod_app_t *here = NULL, *others[POD_APPS_MAX];
    int count = 0;
    for (int i = 0; i < n; i++) {
        const pod_app_t *a = &m->apps[rows[i]];
        if (strcmp(a->id, nav->app)) others[count++] = a;
        else here = a;
    }
    if (!here) return;
    if (!nav->picking) {
        bool elsewhere = false;
        for (int i = 0; i < count; i++) elsewhere |= news(m, others[i]->id);
        // The keys were drawn before it, on their plate, and leave it this room. Without them it stands on the night, as all of the apps to pick from do.
        place(f->scene, here, MIDDLE, MIDDLE, BETWEEN_KEYS, PH_ROOM_INK, elsewhere, f->scene->count ? ht_rgb(PLATE) : f->scene->background);
        if (count) pod_hit_add(f, MIDDLE - BETWEEN_KEYS / 2, MIDDLE - BETWEEN_KEYS / 2, BETWEEN_KEYS, BETWEEN_KEYS, POD_A_APPS, 0);   // and nothing of the keys round it
        return;
    }
    const int scroll = nav->pick_y + nav->away, pages = pod_live_max(count) / POD_LIVE_STEP + 1;
    const bool there = nav->away <= POD_NEARLY && nav->away >= -POD_NEARLY && nav->pick_y % POD_LIVE_STEP == 0;
    if (there) pod_hit_add_id(f, 0, 0, POD_W, POD_W, POD_A_PICK_APP, 0, here->id);   // the app they are in, and the dark: they stay
    for (int page = 0; page < pages; page++) {
        const int top = page * POD_LIVE_STEP - scroll, first = page * POD_LIVE_COLS, on = count - first < POD_LIVE_COLS ? count - first : POD_LIVE_COLS;
        if (top <= -POD_W || top >= POD_W) continue;
        place(f->scene, here, MIDDLE, top + MIDDLE, NAME, PH_LIGHT_INK, news(m, here->id), f->scene->background);
        for (int i = 0; i < on; i++) {
            const float turn = 6.2831853f * i / on;   // from the top, as a clock goes
            const int x = MIDDLE + (int)lroundf(ROUND * sinf(turn)), y = top + MIDDLE - (int)lroundf(ROUND * cosf(turn));
            const pod_app_t *a = others[first + i];
            place(f->scene, a, x, y, NAME, PH_ROOM_INK, news(m, a->id), f->scene->background);
            if (there && !(top + nav->away)) hit(f, x, y + nav->away, POD_A_PICK_APP, a->id);
        }
    }
    chief_dots(f->scene, pages, (scroll + POD_LIVE_STEP / 2) / POD_LIVE_STEP, true, CHIEF_DOTS, 0);
}
