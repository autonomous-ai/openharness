// Live under a finger, through pod_glue.c alone: the grid, the line of apps, a key that goes in, and what
// holds still meanwhile. And the roster at its cap, as the glue feeds it. No app, no cable and no clock but `now`: the talk
// with Chief, DECISIONS and everything that is sent are test_pro_sim.sh's.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "app/pod_glue.h"
#include "pod/pod_apps.h"
#include "pod/pod_key.h"
#include "pod/home/ph.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

static pod_ui_t U;
static ht_scene_t S;
static uint32_t now;
static struct pod_chief *const C = &U.model.chief;

static void fresh(void) { memset(&U, 0, sizeof U); pod_ui_init(&U); now = 10000; }
static void render(void) { ht_scene_clear(&S, 0); pod_ui_render(&U, &S, now); }
static pod_out_t asked(void)   // what was asked of the app; what is said to Chief's computer is not looked at
{
    pod_out_t o[8];
    const int n = pod_ui_take_outs(&U, o, 8);
    for (int i = 0; i < n; i++) if (o[i].fx != POD_FX_CHIEF) return o[i];
    return (pod_out_t){0};
}
static pod_out_t touch(bool down, int x, int y) { bool changed; now += 16; pod_ui_touch(&U, down, x, y, now, &changed); return asked(); }
static pod_out_t tap(int x, int y) { (void)touch(true, x, y); const pod_out_t o = touch(false, x, y); render(); return o; }
static pod_out_t hold(int x, int y) { (void)touch(true, x, y); now += 3000; const pod_out_t o = touch(false, x, y); render(); return o; }
static pod_out_t drag(int x0, int y0, int x1, int y1)   // the finger rests before it leaves, and what it moved comes to rest too
{
    (void)touch(true, x0, y0);
    for (int i = 1; i <= 8; i++) (void)touch(true, x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8);
    now += 90;
    (void)touch(true, x1, y1);
    const pod_out_t o = touch(false, x1, y1);
    render();
    now += 400;
    render();
    return o;
}
static bool on(const char *screen) { return !strcmp(pod_ui_screen_name(&U), screen); }
static const pod_hit_t *hit(pod_action_t a, const char *id)
{
    for (int i = 0; i < U.frame.hit_count; i++)
        if (U.frame.hits[i].action == a && (!id || !strcmp(U.frame.hits[i].id, id))) return &U.frame.hits[i];
    return NULL;
}
static int count(pod_action_t a)
{
    int n = 0;
    for (int i = 0; i < U.frame.hit_count; i++) n += U.frame.hits[i].action == a;
    return n;
}
static pod_out_t tap_on(pod_action_t a, const char *id)
{
    const pod_hit_t *h = hit(a, id);
    CHECK(h);
    return tap(h->x + h->w / 2, h->y + h->h / 2);
}
static const char *first_tile(void) { const pod_hit_t *h = hit(POD_A_FOLLOW, NULL); return h ? h->id : ""; }

// Live, with agents a00, a01, ... dealt out over our own app and others, k1, k2, ... All of them on the glass, nothing working.
static char IDS[POD_AGENTS_MAX][8];
static void feed(int agents, int apps)
{
    pod_roster_row_t rows[POD_AGENTS_MAX];
    static char k[POD_APPS_MAX][8];
    pod_app_t line[POD_APPS_MAX] = {{POD_APP_HARNESS, "Harness", 0, 0, 0}};
    for (int i = 1; i < apps; i++) {
        snprintf(k[i], sizeof k[i], "k%d", i);
        snprintf(line[i].id, sizeof line[i].id, "%s", k[i]);
        snprintf(line[i].name, sizeof line[i].name, "Project %d", i);
    }
    for (int i = 0; i < agents; i++) {
        snprintf(IDS[i], sizeof IDS[i], "a%02d", i);
        rows[i] = (pod_roster_row_t){IDS[i], IDS[i], i % 2 ? "codex" : "claude", "mac", i % apps ? k[i % apps] : NULL, 0};
        line[i % apps].count++;
    }
    pod_ui_roster(&U, rows, agents);
    pod_ui_apps(&U, line, apps, "", now);
}
static void live(int agents, int apps)
{
    fresh();
    feed(agents, apps);
    pod_ui_link(&U, true);
    render();
    CHECK(on("off"));
    (void)drag(600, 360, 200, 360);
    CHECK(on("live"));
}

// A drag moves the grid under the finger and leaves it on a whole row; a short one still moves one. It never taps.
static void the_grid_stops_on_a_row(void)
{
    live(20, 1);   // seven rows, three on the glass
    const int row = POD_LIVE_STEP, end = 4 * row;
    (void)touch(true, 360, 600);
    (void)touch(true, 360, 500);
    CHECK(U.nav.live_y == 100);
    render();
    CHECK(!count(POD_A_FOLLOW));   // between two rows no tile takes a finger
    (void)touch(true, 360, 540);
    now += 90;
    (void)touch(true, 360, 540);
    (void)touch(false, 360, 540);
    CHECK(U.nav.live_y == row);    // 60 px: one row
    render();
    now += 400;
    render();
    CHECK(!strcmp(first_tile(), "a03"));
    (void)drag(360, 600, 360, 200);
    CHECK(U.nav.live_y == 3 * row);
    (void)drag(360, 700, 360, 0); (void)drag(360, 700, 360, 0);
    CHECK(U.nav.live_y == end);
    (void)drag(360, 100, 360, 719); (void)drag(360, 100, 360, 719);
    CHECK(U.nav.live_y == 0 && on("live") && !C->recording);
    live(9, 1);                    // all of it on the glass: nothing to drag
    (void)drag(360, 600, 360, 200);
    CHECK(U.nav.live_y == 0 && !C->recording);
}

// How far down the grid stands as it is drawn, by the names on its keys: a00, a01 and a02 are the first row. And how far to the left the line of the apps has gone, by theirs.
static int drawn(void)
{
    static int rests;              // where the first row has its names
    for (int i = 0; i < S.count; i++) {
        int k;
        char more;
        if (!S.runs[i].pro_font || sscanf(S.runs[i].text, "a%d%c", &k, &more) != 1) continue;
        if (!rests) rests = S.runs[i].y;
        return k / POD_LIVE_COLS * POD_LIVE_STEP + rests - S.runs[i].y;
    }
    CHECK(!"a name on the glass");
    return 0;
}
static int line_drawn(void)
{
    static int rests[POD_APPS_MAX];   // where each stands at rest, as the first look finds it: one behind the other
    for (int i = 0; i < S.count; i++) {
        int k;
        if (S.runs[i].pro_font != &ph_sb_25 || sscanf(S.runs[i].text, "Project %d", &k) != 1) continue;
        for (int n = k, x = S.runs[i].x; !rests[POD_APPS_MAX - 1] && n < POD_APPS_MAX; n++) {
            char name[16];
            snprintf(name, sizeof name, "Project %d", n);
            rests[n] = x;
            x += ht_pro_width(&ph_sb_25, name) + 38;
        }
        return rests[k] - S.runs[i].x;
    }
    CHECK(!"an app on the glass");
    return 0;
}
static int picture(int ms) { now += (uint32_t)ms; render(); return drawn(); }
static void finger(int x0, int y0, int x1, int y1, int steps)   // on the glass, a step in 16 ms, and each is drawn
{
    (void)touch(true, x0, y0);
    for (int i = 1; i <= steps; i++) { (void)touch(true, x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps); render(); }
}
static void flick(int x0, int y0, int x1, int y1, int steps)   // it leaves as it moves
{
    finger(x0, y0, x1, y1, steps);
    (void)touch(false, x1, y1);
    render();
}
// What was let go goes on by itself: `way` 1 or -1, slower from picture to picture, and rests. Returns after how many ms. most: px in the first picture, 0 for one that has to get going.
static int glides(int (*where)(void), int way, int most)
{
    int was = where(), ms = 0;
    while (U.frame.moves) {
        now += 33;
        ms += 33;
        render();
        const int is = where(), by = (is - was) * way;
        CHECK(by >= 0 && (!most || by <= most + 1) && ms < 1500);
        if (most) most = by > 2 ? by : 2;
        was = is;
    }
    return ms;
}

// The finger leaves, and nothing jumps: the grid goes on as fast as it was, slows down, and comes to rest on a whole row.
static void a_stroke_glides_to_its_row(void)
{
    enum { ROW = POD_LIVE_STEP, UP = 140 };
    live(125, 1);                  // 42 rows
    CHECK(!drawn());
    finger(360, 600, 360, 600 - UP, 20);   // slowly, and it rests before it leaves
    now += 90;
    (void)touch(true, 360, 600 - UP);
    (void)touch(false, 360, 600 - UP);
    render();
    CHECK(drawn() == UP && U.frame.moves);
    int ms = 0;
    for (int was = UP, is; (is = picture(33)) != ROW; was = is) { ms += 33; CHECK(is >= was && !count(POD_A_FOLLOW) == (ROW - is > POD_NEARLY)); }
    CHECK(ms >= 150 && ms <= 350);
    now += 100;
    render();
    CHECK(drawn() == ROW && U.nav.live_y == ROW && !U.frame.moves && count(POD_A_FOLLOW) == 9 && !strcmp(first_tile(), "a03"));
    // A quick flick goes several rows on and a quicker one farther, never so fast that a row is where the last one was. It begins as the finger was, and stops within a second.
    int went[3];
    for (int k = 0; k < 3; k++) {
        const int from = drawn(), step = 32 + 16 * k;   // 2,000 to 4,000 px a second
        flick(360, 640, 360, 640 - 6 * step, 6);
        const int left = from + 6 * step;
        CHECK(drawn() == left);
        const int first = picture(33) - left;
        CHECK(first <= 100 && first >= (k ? 80 : 50));
        CHECK(glides(drawn, 1, first) <= 900 && drawn() % ROW == 0 && drawn() == U.nav.live_y);
        went[k] = drawn() - left;
    }
    CHECK(went[0] >= ROW && went[1] >= 2 * ROW && went[2] >= 5 * ROW && went[2] <= 7 * ROW);
    // One that still moves means the next row, however little it has moved; and never goes back.
    const int at = drawn();
    flick(360, 300, 360, 330, 6);   // 300 px a second, downwards
    CHECK(glides(drawn, -1, 0) <= 350 + 33 && drawn() == at - ROW);
    CHECK(!C->recording && on("live"));
}

// A finger on it while it moves holds it, and presses nothing. It goes on to a row as that leaves, or is lost.
static void a_finger_holds_what_moves(void)
{
    for (int way = 0; way < 4; way++) {
        live(125, 1);
        flick(360, 640, 360, 400, 6);
        for (int i = 0; i < 4; i++) (void)picture(33);
        const int at = drawn();
        CHECK(at % POD_LIVE_STEP);
        CHECK(touch(true, 128, 400).fx == POD_FX_NONE);
        for (int i = 0; i < 10; i++) { CHECK(picture(33) >= at - 1 && drawn() <= at + 60); (void)touch(true, 128, 400); }   // by what it moved until the finger came
        const int held = drawn();
        CHECK(picture(300) == held);
        if (way == 0) CHECK(touch(false, 128, 400).fx == POD_FX_NONE);
        if (way == 1) pod_ui_touch_cancel(&U);
        if (way == 2) { flick(128, 400, 128, 200, 6); CHECK(drawn() == held + 200); }   // and on it goes, from where it was
        if (way == 3) { (void)drag(128, 400, 500, 400); CHECK(on("off")); continue; }     // or to another screen
        render();
        while (U.frame.moves) (void)picture(33);
        CHECK(drawn() % POD_LIVE_STEP == 0 && drawn() == U.nav.live_y && !C->recording && on("live") && count(POD_A_FOLLOW) == 9);
        CHECK(way == 2 ? drawn() > held + 200 : abs(drawn() - held) <= POD_LIVE_STEP / 2);
    }
    // In its last moments it is as good as there: the key that they see is the one they press.
    live(125, 1);
    flick(360, 640, 360, 520, 6);
    while (U.nav.live_y - drawn() > POD_NEARLY) (void)picture(10);
    CHECK(U.nav.live_y != drawn() && count(POD_A_FOLLOW) == 9);
    const char *first = first_tile();
    char pressed[8];
    snprintf(pressed, sizeof pressed, "%s", first);
    CHECK(tap(128, 180).fx == POD_FX_VOICE_BEGIN && !strcmp(C->direct, pressed));
}

// Past its first and its last row the grid gives way a little and comes back, under a finger and by itself.
static void its_ends_give_way(void)
{
    for (int agents = 9; agents <= 125; agents += 116) {
        live(agents, 1);
        const int end = pod_live_max(agents);
        for (int bottom = 0; bottom < 2; bottom++) {
            const int rests = bottom ? end : 0, way = bottom ? 1 : -1;
            U.nav.live_y = rests;
            render();
            int most = 0;
            (void)touch(true, 360, 360);
            for (int i = 1; i <= 20; i++) {
                (void)touch(true, 360, 360 - way * 15 * i);
                render();
                const int past = (drawn() - rests) * way;
                CHECK(past >= most - 1 && past <= POD_GIVE);
                most = past;
            }
            CHECK(most > POD_GIVE / 2);
            now += 90;
            (void)touch(true, 360, 360 - way * 300);
            (void)touch(false, 360, 360 - way * 300);
            render();
            CHECK((drawn() - rests) * way == most && glides(drawn, -way, 0) <= 300 && drawn() == rests);
            if (agents == 9) continue;
            U.nav.live_y = rests - way * 2 * POD_LIVE_STEP;   // it comes there with all its speed
            render();
            flick(360, 360, 360, 360 - way * 240, 5);
            int past = 0;
            for (int i = 0; i < 20; i++) { const int is = (picture(33) - rests) * way; past = is > past ? is : past; }
            CHECK(past <= POD_GIVE && drawn() == rests && !U.frame.moves);
        }
    }
}

// Whatever a finger does, and whenever it is lost: from one picture to the next the grid moves no farther than the finger did, or than its own speed takes it. Left alone it rests on a whole
// row within a second. The names above it do the same.
static void nothing_ever_jumps(void)
{
    enum { FASTEST = 3 };                    // px a ms, by itself
    srand(6443);
    for (int day = 0; day < 40; day++) {
        live(day % 4 ? 125 : 14, POD_APPS_MAX);
        const int limit = pod_live_max(day % 4 ? 125 : 14);
        int x = 0, y = 0, was = 0, line = 0, alone = 0;
        bool down = false;
        for (int step = 0; step < 1500; step++) {
            int moved = 0;
            const int ms = 5 + rand() % 28, what = rand() % 100;
            const bool lost = down && what == 0;
            now += (uint32_t)ms;
            bool changed;
            if (lost) { pod_ui_touch_cancel(&U); down = false; }
            else if (!down && what < 12) {
                down = true;
                x = 20 + rand() % 680;
                y = rand() % 4 ? 90 + rand() % 600 : 40;
                pod_ui_touch(&U, true, x, y, now, &changed);
            } else if (down) {
                const int dx = y < POD_LIVE_TOP ? rand() % 121 - 60 : rand() % 9 - 4, dy = y < POD_LIVE_TOP ? 0 : (rand() % 3 ? (step / 12 % 2 ? 1 : -1) : 1) * (rand() % 70);
                const int nx = x + dx < 0 ? 0 : x + dx > 719 ? 719 : x + dx, ny = y < POD_LIVE_TOP ? y : y + dy < 80 ? 80 : y + dy > 719 ? 719 : y + dy;
                moved = abs(nx - x) + abs(ny - y);
                x = nx;
                y = ny;
                down = what >= 10;
                pod_ui_touch(&U, down, x, y, now, &changed);
            }
            (void)asked();
            C->recording = false;            // whatever a press began is another test's
            C->direct[0] = 0;
            const bool other = U.nav.app[0];   // a tap chose an app: another grid
            U.nav.app[0] = 0;
            if (!on("live")) U.nav.screen = POD_LIVE;
            render();
            const int is = U.nav.live_y + U.nav.away, names = U.nav.apps_x + U.nav.apps_away;   // not by a name: a key that is down has it 11 px lower
            CHECK(is >= -POD_GIVE && is <= limit + POD_GIVE && names >= -POD_GIVE && names <= U.frame.apps_max + POD_GIVE);
            if (!other) CHECK(abs(is - was) <= moved + POD_TAP_SLOP + FASTEST * ms + 2 && abs(names - line) <= moved + POD_TAP_SLOP + FASTEST * ms + 2);
            was = is;
            line = names;
            alone = down ? 0 : alone + ms;
            if (alone > 1000) CHECK(!U.frame.moves && is % POD_LIVE_STEP == 0 && is == U.nav.live_y && names == U.nav.apps_x);
        }
    }
}

// An app shows its own agents, All brings everyone back, each where it was left. The computer is asked for nothing: they are all here.
static void an_app_filters_the_grid(void)
{
    live(40, 2);
    (void)drag(360, 600, 360, 300);
    const int all = U.nav.live_y;
    CHECK(all > 0);
    CHECK(tap_on(POD_A_PICK_APP, "k1").fx == POD_FX_NONE && !strcmp(U.nav.app, "k1") && !U.nav.app_y);
    CHECK(pod_members(&U.nav, &U.model, NULL) == 20 && !strcmp(first_tile(), "a01"));
    (void)drag(360, 600, 360, 390);
    CHECK(U.nav.app_y == POD_LIVE_STEP && U.nav.live_y == all);
    CHECK(tap_on(POD_A_PICK_APP, "").fx == POD_FX_NONE);   // All
    CHECK(!U.nav.app[0] && U.nav.live_y == all && pod_members(&U.nav, &U.model, NULL) == 40);
    CHECK(tap_on(POD_A_PICK_APP, POD_APP_HARNESS).fx == POD_FX_NONE && pod_members(&U.nav, &U.model, NULL) == 20 && !strcmp(first_tile(), "a00"));   // our own, who say no app
    // Its last agent is gone, and with one app left there is nothing to choose: everyone again.
    (void)tap_on(POD_A_PICK_APP, "k1");
    feed(40, 1);
    render();
    CHECK(!U.nav.app[0] && on("live") && count(POD_A_PICK_APP) == 1);
}

// The line comes before the agents of a new app, and after those of one that goes. What is chosen stays chosen as long as it is in the line, and nothing is chosen that is not.
static void a_chosen_app_waits_for_its_agents(void)
{
    live(6, 1);
    CHECK(count(POD_A_PICK_APP) == 1 && hit(POD_A_PICK_APP, ""));   // one app: All alone
    U.sweep.restart = false;
    const pod_app_t two[] = {{"harness", "Harness", 6, 0, 0}, {"codex", "Codex", 2, 0, 0}};
    pod_ui_apps(&U, two, 2, "", now);
    render();
    CHECK(U.sweep.restart && count(POD_A_PICK_APP) == 3);   // who they are is asked for at once
    CHECK(tap_on(POD_A_PICK_APP, "codex").fx == POD_FX_NONE && !strcmp(U.nav.app, "codex") && !count(POD_A_FOLLOW));   // none of them is there yet
    U.sweep.restart = false;
    pod_ui_apps(&U, two, 2, "", now);       // the same again: one of them went as another came
    CHECK(U.sweep.restart && !strcmp(U.nav.app, "codex"));
    pod_ui_sweep_begin(&U, now);
    const pod_library_row_t rows[] = {{"n1", "One", "codex", "mac", "idle", 5, "codex", 0}, {"n2", "Two", "codex", "mac", "working", 1, "codex", POD_CAP_V}, {"n3", "Three", "claude", "mac", "idle", 9, "", 0}};
    CHECK(pod_ui_library_page(&U, rows, 3, 0, 3, now) == -1);
    render();
    CHECK(count(POD_A_FOLLOW) == 2 && hit(POD_A_FOLLOW, "n1") && hit(POD_A_FOLLOW, "n2") && !(pod_model_find(&U.model, "n2")->caps & POD_CAP_V));
    const pod_hit_t under = *hit(POD_A_PICK_APP, "codex");
    pod_ui_apps(&U, two, 1, "", now);       // the last one left
    CHECK(!U.nav.app[0]);
    render();
    CHECK(count(POD_A_PICK_APP) == 1 && count(POD_A_FOLLOW) == 9);
    (void)touch(true, under.x + 10, 40);    // where it was there is nobody any more
    CHECK(touch(false, under.x + 10, 40).fx == POD_FX_NONE && !U.nav.app[0]);
}

// More apps than the line holds slide under the finger, and only they do: the page stays, the grid too.
static void the_apps_slide(void)
{
    live(24, 12);
    CHECK(U.frame.apps_max > 200);
    const int end = U.frame.apps_max;
    (void)drag(600, 40, 400, 40);
    CHECK(U.nav.apps_x == 200 && on("live"));
    (void)drag(700, 40, 0, 40); (void)drag(700, 40, 0, 40); (void)drag(700, 40, 0, 40);
    CHECK(U.nav.apps_x == end);
    (void)tap_on(POD_A_PICK_APP, "k11");
    CHECK(!strcmp(U.nav.app, "k11"));
    // One that is cut at the edge comes into sight as it is chosen.
    for (int i = 0; i < 4; i++) (void)drag(100, 40, 719, 40);
    const pod_hit_t *cut = NULL;
    for (int i = 0; i < U.frame.hit_count; i++) if (U.frame.hits[i].action == POD_A_PICK_APP && U.frame.hits[i].arg > 0) cut = &U.frame.hits[i];
    if (cut) {
        const int hidden = cut->arg;
        (void)tap(cut->x + 8, 40);
        CHECK(U.nav.apps_x == hidden);
    }
    for (int i = 0; i < 4; i++) (void)drag(100, 40, 719, 40);
    CHECK(U.nav.apps_x == 0 && on("live") && !U.nav.live_y);
    (void)drag(100, 400, 600, 400);   // on the grid it is the way back to the light
    CHECK(on("off"));
    // Let go they go on, as the grid does, but stop anywhere. A finger holds them, and means none of them; the grid stands still.
    live(48, POD_APPS_MAX);
    CHECK(!line_drawn() && U.frame.apps_max > 1200);
    flick(600, 40, 440, 40, 5);
    CHECK(line_drawn() == 160);
    CHECK(glides(line_drawn, 1, 80) <= 900 && line_drawn() == U.nav.apps_x && U.nav.apps_x > 400 && !drawn());
    flick(600, 40, 440, 40, 5);
    now += 66;
    CHECK(touch(true, 360, 40).fx == POD_FX_NONE);
    render();
    const int held = line_drawn();
    now += 300;
    render();
    CHECK(line_drawn() == held && !U.frame.moves);
    CHECK(touch(false, 360, 40).fx == POD_FX_NONE && !U.nav.app[0]);
    render();
    CHECK(line_drawn() == held && !U.frame.moves);
    for (int i = 0; i < 3; i++) { flick(100, 40, 700, 40, 6); now += 1000; render(); }
    CHECK(!line_drawn() && !U.nav.apps_x);
    flick(100, 40, 400, 40, 6);
    CHECK(line_drawn() < 0 && line_drawn() >= -POD_GIVE);
    now += 400;
    render();
    CHECK(!line_drawn());
    // A press on one that is cut brings it into sight, and it glides there.
    for (int i = 0; i < U.frame.hit_count; i++) if (U.frame.hits[i].action == POD_A_PICK_APP && U.frame.hits[i].arg > 0) cut = &U.frame.hits[i];
    CHECK(cut && cut->arg > 0);
    const int hidden = cut->arg;
    (void)tap(cut->x + 8, 40);
    CHECK(U.nav.apps_x == hidden && line_drawn() < hidden && glides(line_drawn, 1, 0) <= 350 + 33 && line_drawn() == hidden);
}

// How far down the key of an agent is, as it is drawn; -1: it is not on the glass.
static int depth(const char *id)
{
    const pod_hit_t *h = hit(POD_A_FOLLOW, id);
    return h ? (int)pod_key_read(&S, h->x, h->y).depth : -1;
}
static pod_key_depth_t depth_at(const char *id)   // the same while the grid moves
{
    const int i = atoi(id + 1);
    return pod_key_read(&S, 12 + POD_KEY_W * (i % POD_LIVE_COLS), POD_LIVE_TOP + POD_LIVE_STEP * (i / POD_LIVE_COLS) - U.nav.live_y - U.nav.away).depth;
}
static bool moves(bool down, int x, int y)   // whether the app is to draw at once
{
    bool changed;
    now += 16;
    pod_ui_touch(&U, down, x, y, now, &changed);
    if (changed) render();
    (void)asked();
    return changed;
}

// The key under a finger goes down as that lands, and is drawn so at once. A press that begins a talk leaves it down; it comes up in two pictures as the finger goes on, to stroke or to swipe,
// or is lost.
static void a_key_goes_down_under_the_finger(void)
{
    enum { TAP, SIDEWAYS, STROKE, LOST, HELD, WAYS };
    for (int way = 0; way < WAYS; way++) {
        live(20, 1);
        const pod_hit_t *h = hit(POD_A_FOLLOW, "a04");
        const int x = h->x + 100, y = h->y + 100;
        CHECK(depth("a04") == POD_KEY_UP);
        CHECK(moves(true, x, y) && depth("a04") == POD_KEY_DOWN && depth("a03") == POD_KEY_UP);
        CHECK(!moves(true, x + POD_TAP_SLOP - 4, y) && !moves(true, x, y));   // a finger is never quite still
        bool rises = false;
        if (way == TAP) {
            CHECK(moves(false, x, y) && C->recording);   // it stays down for as long as they talk
            for (int i = 0; i < 30; i++) { now += 33; render(); CHECK(depth("a04") >= POD_KEY_DOWN); }
        }
        if (way == SIDEWAYS) {
            CHECK(moves(true, x - 40, y) && !C->recording);
        }
        if (way == STROKE) CHECK(moves(true, x, y - 60) && depth("a04") == -1 && U.nav.live_y == 60);
        if (way == STROKE || way == SIDEWAYS) {   // it has pressed nothing: the key is on its way up in the first picture that shows so, and up 60 ms later
            CHECK(depth_at("a04") == POD_KEY_HALF);
            now += 60;
            render();
            CHECK(depth_at("a04") == POD_KEY_UP);
            continue;
        }
        if (way == LOST) {
            pod_ui_touch_cancel(&U);
            CHECK(pod_ui_take_changed(&U));
            render();
            rises = true;
        }
        if (way == HELD) {
            now += 600;
            CHECK(moves(false, x, y) && on("live") && C->recording);   // as any press, and it stays down for as long as they talk
            CHECK(depth("a04") >= POD_KEY_DOWN);
            now += 60;
            render();
            CHECK(depth("a04") >= POD_KEY_DOWN);
        }
        if (!rises) continue;
        CHECK(depth("a04") == POD_KEY_DOWN && pod_ui_wake_ms(&U, now) <= 33);
        int half = 0, pictures = 0;
        while (depth("a04") != POD_KEY_UP) {   // the glass draws as the glue asks it to
            now += pod_ui_wake_ms(&U, now);
            render();
            half += depth("a04") == POD_KEY_HALF;
            CHECK(++pictures < 10);
        }
        CHECK(half >= 1);
    }
    // A flick that is over before the next picture, and one that is drawn at each step: once the grid moves, no key is down.
    for (int drawn_each = 0; drawn_each < 2; drawn_each++) {
        live(125, 1);
        const pod_hit_t *h = hit(POD_A_FOLLOW, "a04");
        const int x = h->x + 100, y = h->y + 100;
        CHECK(moves(true, x, y) && depth_at("a04") == POD_KEY_DOWN);
        for (int i = 1; i <= 3; i++) {
            (void)touch(true, x, y - 30 * i);
            if (!drawn_each) continue;
            render();
            CHECK(!drawn() || depth_at("a04") != POD_KEY_DOWN);
        }
        (void)touch(false, x, y - 90);
        render();
        CHECK(drawn() == 90 && depth_at("a04") != POD_KEY_DOWN);
        now += 60;
        render();
        CHECK(depth_at("a04") == POD_KEY_UP);
    }
    // Sideways and back again: it does not go down a second time.
    live(20, 1);
    const pod_hit_t *back = hit(POD_A_FOLLOW, "a04");
    const int bx = back->x + 100, by = back->y + 100;
    (void)moves(true, bx, by);
    (void)moves(true, bx - 40, by);
    (void)moves(true, bx, by);
    now += 60;
    render();
    CHECK(depth("a04") == POD_KEY_UP);
    live(20, 1);   // on the line above them no key is pressed
    CHECK(!moves(true, 100, 30));
    for (int i = 0; i < 9; i++) CHECK(depth(IDS[i]) == POD_KEY_UP);
}

// Whoever asks comes first, but not under a finger, while a note records, or before its "Sent" is over: a tile a person
// reaches for stays where it is.
static void tiles_hold_still_under_a_finger(void)
{
    live(6, 1);
    const pod_hit_t *h = hit(POD_A_FOLLOW, "a00");
    CHECK(h);
    const int x = h->x + 40, y = h->y + 40;
    (void)touch(true, x, y);
    pod_ui_question(&U, "a05", "Which branch?");
    render();
    CHECK(!strcmp(first_tile(), "a00"));
    CHECK(touch(false, x, y).fx == POD_FX_VOICE_BEGIN && C->recording);   // the tile it was put on
    render();
    CHECK(!strcmp(first_tile(), "a00"));
    pod_ui_note_over(&U, true, now);
    render();
    CHECK(!strcmp(first_tile(), "a00"));
    C->sent_until = 0;
    render();
    CHECK(!strcmp(first_tile(), "a05"));
    // Nor is a grid that was dragged down put in another order under the person's eyes.
    live(20, 1);
    (void)drag(360, 600, 360, 390);
    pod_ui_question(&U, "a19", "Which branch?");
    render();
    CHECK(!strcmp(first_tile(), "a03"));
}

// A press of any length is a press: held for three seconds it begins the note, and held again it sends it. Nothing else opens.
static void a_long_press_is_a_press(void)
{
    live(6, 1);
    const pod_hit_t *h = hit(POD_A_FOLLOW, "a02");
    CHECK(h);
    const int x = h->x + 40, y = h->y + 40;
    CHECK(hold(x, y).fx == POD_FX_VOICE_BEGIN && on("live") && C->recording && !strcmp(C->direct, "a02"));
    CHECK(hold(x, y).fx == POD_FX_VOICE_END && on("live") && C->sending);
}

// On the grid a stroke up on the open note's tile discards it, never sends it; a tap beside it does nothing.
static void a_note_and_its_stroke(void)
{
    live(6, 1);
    CHECK(tap_on(POD_A_FOLLOW, "a04").fx == POD_FX_VOICE_BEGIN);
    CHECK(tap_on(POD_A_FOLLOW, "a01").fx == POD_FX_NONE && C->recording);
    CHECK(drag(360, 600, 360, 540).fx == POD_FX_NONE && C->recording);   // too short to mean it
    CHECK(drag(360, 600, 360, 480).fx == POD_FX_VOICE_ABORT && !C->recording && !U.nav.live_y);
    CHECK(tap_on(POD_A_FOLLOW, "a04").fx == POD_FX_VOICE_BEGIN && tap_on(POD_A_FOLLOW, "a04").fx == POD_FX_VOICE_END && C->sending);
    CHECK(drag(360, 600, 360, 480).fx == POD_FX_NONE && C->sending);     // it is on its way
}

// A tile is always its agent's, also when the agent waits for the person: a press is a note to it.
static void a_waiting_tile(void)
{
    ht_need_t need = {.kind = HT_NEED_CARD, .act = HT_NEED_VOICE};
    snprintf(need.id, sizeof need.id, "n1"); snprintf(need.agent, sizeof need.agent, "a03"); snprintf(need.text, sizeof need.text, "Ship it?");
    for (int way = 0; way < 4; way++) {   // pressed for a moment or for long, with Chief and without
        live(6, 1);
        C->ready = way & 1;
        pod_ui_needs_on(&U, true);
        (void)pod_ui_needs(&U, &need, 1, now);
        render();
        now += POD_SAW_MS;
        CHECK(!strcmp(first_tile(), "a03"));
        const pod_hit_t *h = hit(POD_A_FOLLOW, "a03");
        const pod_out_t o = way & 2 ? hold(h->x + 40, h->y + 40) : tap(h->x + 40, h->y + 40);
        CHECK(!strcmp(o.agent, "a03") && o.fx == POD_FX_VOICE_BEGIN);
        CHECK(on("live") && !C->talk && !C->thinking);
    }
}

// The tiles change places by themselves as a finger comes down: it is for the one it saw, unless that one is gone.
static void a_tap_is_for_the_tile_they_saw(void)
{
    for (int late = 0; late <= 1; late++) {
        live(6, 1);
        const pod_hit_t *h = hit(POD_A_FOLLOW, "a00");
        const int x = h->x + 40, y = h->y + 40;
        pod_ui_question(&U, "a05", "Which branch?");
        render();
        CHECK(!strcmp(first_tile(), "a05"));
        now += late ? POD_SAW_MS : POD_SAW_MS - 40;
        const pod_out_t o = tap(x, y);
        CHECK(o.fx == POD_FX_VOICE_BEGIN && !strcmp(o.agent, late ? "a05" : "a00"));
    }
    live(6, 1);
    const pod_hit_t *h = hit(POD_A_FOLLOW, "a00");
    const int x = h->x + 40, y = h->y + 40;
    static const pod_roster_row_t rest[] = {{"a01", "a01", "codex", "mac", NULL, 0}, {"a02", "a02", "claude", "mac", NULL, 0}};
    pod_ui_roster(&U, rest, 2);
    render();
    CHECK(tap(x, y).fx == POD_FX_NONE && !C->recording);
}

// An open note is always where the person sees it. Its agent leaves, or its computer goes: it ends. The
// agent is in another app now than the one they chose: it goes on among all of them.
static void a_note_stays_in_sight(void)
{
    static const pod_roster_row_t rows[] = {{"a01", "a01", "codex", "mac", "k1", 0}, {"a05", "a05", "codex", "mac", NULL, 0}};
    for (int way = 0; way < 3; way++) {
        live(6, 2);
        if (way == 2) (void)tap_on(POD_A_PICK_APP, "k1");
        CHECK(tap_on(POD_A_FOLLOW, "a05").fx == POD_FX_VOICE_BEGIN);
        if (way == 0) feed(5, 2);
        if (way == 1) { ((pod_agent_t *)pod_model_find(&U.model, "a05"))->state = POD_OFFLINE; pod_ui_question_close(&U, "a01"); }
        if (way == 2) pod_ui_roster(&U, rows, 2);   // k1 has a01 alone
        const pod_out_t o = asked();
        if (way == 2) CHECK(o.fx == POD_FX_NONE && C->recording && on("live") && !U.nav.app[0] && (render(), hit(POD_A_FOLLOW, "a05")));
        else CHECK(o.fx == POD_FX_VOICE_ABORT && !strcmp(o.agent, "a05") && !C->recording && !U.notice_on);   // its key says it, and no words
    }
}

// The key or the link goes from under the finger: the rest of the contact is for nobody.
static void a_contact_is_its_pages(void)
{
    live(6, 1);
    const pod_hit_t *h = hit(POD_A_FOLLOW, "a04");
    (void)touch(true, h->x + 40, h->y + 40);
    feed(4, 1);
    CHECK(touch(false, h->x + 40, h->y + 40).fx == POD_FX_NONE && !C->recording);
    // So does the link: what was under the finger was the last session's.
    render();
    h = hit(POD_A_FOLLOW, "a02");
    (void)touch(true, h->x + 40, h->y + 40);
    pod_ui_link(&U, false);
    CHECK(touch(false, h->x + 40, h->y + 40).fx == POD_FX_NONE && !C->recording);
}

// A still page wakes the render task once a second; one that moves at its own step, and a notice when it is over.
static void what_wakes_the_glass(void)
{
    fresh();
    pod_ui_link(&U, true);
    CHECK(pod_ui_wake_ms(&U, 5000) == 1000);        // the light is off
    C->ready = true;
    for (uint32_t t = 5000; t < 5200; t++) { const uint32_t w = pod_ui_wake_ms(&U, t); CHECK(w >= 1 && w <= POD_PH_ANIM_MS); }
    C->ready = false;
    pod_ui_notice(&U, "Not sent", 5000);
    CHECK(pod_ui_wake_ms(&U, 7990) == 10 && pod_ui_wake_ms(&U, 9000) == 1);
    // Live: nothing of it moves but what works, what is green and what is let go.
    live(6, 1);
    CHECK(pod_ui_wake_ms(&U, now) == 1000);
    pod_ui_turn(&U, "a01", "started", "", 0, now);
    render();
    for (uint32_t t = now; t < now + 200; t++) { const uint32_t w = pod_ui_wake_ms(&U, t); CHECK(w >= 1 && w <= POD_PH_ANIM_MS); }
    pod_ui_turn(&U, "a01", "done", "", 0, now);
    render();
    CHECK(pod_ui_wake_ms(&U, now) == 1000);
    pod_ui_question(&U, "a02", "Which branch?");   // green, as this computer knows no lines
    render();
    int pictures = 0;
    for (uint32_t t = 20000; t < 22000; pictures++) { now = t; render(); const uint32_t w = pod_ui_wake_ms(&U, t); CHECK(w >= 1 && w <= 1000); t += w; }
    CHECK(pictures >= 14 && pictures <= 26);   // thirty a second while the lamp comes and goes, and none in between
}

// Live is not drawn again by itself where nothing moves. So whatever of a talk or a note changes, wherever that is done, asks for a picture, once.
static void a_still_live_misses_nothing(void)
{
    live(6, 1);
    pod_ui_question(&U, "a03", "Which branch?");
    CHECK(pod_ui_take_changed(&U));
    render();
#define DRAWN(change) do { change; CHECK(pod_ui_take_changed(&U)); render(); CHECK(!pod_ui_take_changed(&U)); } while (0)
    CHECK(!pod_ui_take_changed(&U));
    C->ready = true;                 // it still knows no lines: who asks is green, as before
    CHECK(!pod_ui_take_changed(&U));
    DRAWN(C->lines = true);          // from here on the computer tells who is green
    DRAWN(C->ready = false);
    DRAWN(C->ready = true);
    DRAWN(C->lines = false);
    DRAWN((snprintf(C->direct, sizeof C->direct, "a01"), C->recording = true));
    DRAWN(C->sending = true);
    DRAWN(pod_ui_note_over(&U, true, now));
    C->sent_until = 0;               // nothing on the glass says that it was sent
    CHECK(!pod_ui_take_changed(&U));
    DRAWN((C->ready = C->lines = C->talk = true, snprintf(C->line, sizeof C->line, "a02")));
    DRAWN(C->line[2] = '4');
    DRAWN(C->talk = false);
    DRAWN(C->talk = C->thinking = C->fresh = true);
    DRAWN((C->thinking = C->fresh = false, C->speaking = true));
    DRAWN((C->speaking = false, C->thinking = true));
#undef DRAWN
    C->last_sound = C->said_at = C->turn_at = 77;   // what is not on the glass asks for none
    CHECK(!pod_ui_take_changed(&U));
}

// ---- the roster at its cap ----------------------------------------------------------------------------------------------
static void roster_rows_carry_host_and_caps(void) {
    fresh();
    static const pod_roster_row_t rows[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Beta", "codex", "mac", "codex", POD_CAP_V}};
    pod_ui_roster(&U, rows, 2);
    const pod_agent_t *a = pod_model_find(&U.model, "a2");
    CHECK(a && !strcmp(a->host, "codex") && a->caps == (POD_CAPS_ALL & ~POD_CAP_V));
    static const pod_roster_row_t plain[] = {{"a1", "Alpha", "claude", "mac", NULL, 0}, {"a2", "Beta", "codex", "mac", NULL, 0}};
    pod_ui_roster(&U, plain, 2);   // a zero-filled row: no app said, every letter
    a = pod_model_find(&U.model, "a2");
    CHECK(a && !a->host[0] && a->caps == POD_CAPS_ALL);
}

// On a full roster, a new agent at the head of a list used to take the place of an agent the same list names further
// on: that one came back blank (no recap, and the daemon restores none for an agent its ring never left) and took the
// next one's place in turn. A window agent or a library one alike.
static pod_roster_row_t roster_row(char id[8], const char *prefix, int i) {
    snprintf(id, 8, "%s%d", prefix, i);
    return (pod_roster_row_t){id, id, "claude", "mac", NULL, 0};
}

static void full_roster_keeps_what_the_list_names(void) {
    static char ids[POD_AGENTS_MAX + 1][8];
    pod_roster_row_t rows[POD_AGENTS_MAX];
    fresh();
    for (int i = 0; i < POD_AGENTS_MAX; i++) rows[i] = roster_row(ids[i], "r", i);
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);
    CHECK(U.model.agent_count == POD_AGENTS_MAX);
    for (int i = 0; i < POD_AGENTS_MAX; i++) pod_model_recap(&U.model, ids[i], "Shipped.", false);
    rows[0] = roster_row(ids[POD_AGENTS_MAX], "n", 0);   // the next list: a new one first, then all but the last old one
    for (int i = 1; i < POD_AGENTS_MAX; i++) rows[i] = roster_row(ids[i - 1], "r", i - 1);
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);
    CHECK(pod_model_find(&U.model, "n0") && !pod_model_find(&U.model, ids[POD_AGENTS_MAX - 1]));
    for (int i = 0; i < POD_AGENTS_MAX - 1; i++) {
        const pod_agent_t *a = pod_model_find(&U.model, ids[i]);
        CHECK(a && a->recap[0]);
    }

    // A roster the library filled: the list names its oldest agent after a new one.
    pod_model_reset(&U.model);
    pod_model_library_begin(&U.model);
    for (int i = 0; i < POD_AGENTS_MAX; i++) {
        snprintf(ids[i], 8, "l%d", i);
        pod_model_library_row(&U.model, ids[i], ids[i], "claude", "mac", "idle", i == 5 ? 90000 : 100 + i, 1000);
        pod_model_recap(&U.model, ids[i], "Shipped.", false);
    }
    pod_model_library_end(&U.model);
    const pod_roster_row_t two[] = {{"n0", "n0", "claude", "mac", NULL, 0}, {"l5", "l5", "claude", "mac", NULL, 0}};
    pod_ui_roster(&U, two, 2);
    const pod_agent_t *l5 = pod_model_find(&U.model, "l5");
    CHECK(pod_model_find(&U.model, "n0") && l5 && l5->recap[0] && (l5->src & POD_SRC_LIBRARY));
    CHECK(U.model.agent_count == POD_AGENTS_MAX);
}

// A list names its agents only while it is fed: on a full roster the next list's new agents still take the places of
// the ones the last list named and this one does not.
static void full_roster_names_only_the_list_in_progress(void) {
    static char ids[POD_AGENTS_MAX][8], nids[POD_AGENTS_MAX][8];
    pod_roster_row_t rows[POD_AGENTS_MAX];
    fresh();
    for (int i = 0; i < POD_AGENTS_MAX; i++) rows[i] = roster_row(ids[i], "r", i);
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);   // the same list again: it names every agent the roster holds
    for (int i = 0; i < POD_AGENTS_MAX; i++) rows[i] = roster_row(nids[i], "n", i);
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);
    int n = 0;
    for (int i = 0; i < POD_AGENTS_MAX; i++) n += pod_model_find(&U.model, nids[i]) != NULL;
    CHECK(n == POD_AGENTS_MAX && U.model.agent_count == POD_AGENTS_MAX);
}

// ---- the keys change places (docs/live-talk.md) -----------------------------------------------------------------------

static const char *at_place(int k) { static const pod_agent_t *all[POD_AGENTS_MAX]; return k < pod_members(&U.nav, &U.model, all) ? all[k]->id : ""; }
static void ranked(const char *id)   // whom they had to do with last
{
    snprintf(U.model.familiar[0], sizeof U.model.familiar[0], "%s", id);
    pod_ui_unsettle(&U);
}
// They glide there in 300 ms, each on its way at once, and no finger presses one meanwhile. Nothing holds a place but what is on the glass right now.
static void keys_glide_to_their_places(void)
{
    enum { FREE, FINGER, NOTE, STROKE, WAYS };
    for (int way = 0; way < WAYS; way++) {
        live(20, 1);
        C->ready = C->lines = true;
        render();
        const pod_hit_t *h = hit(POD_A_FOLLOW, "a04");
        const int x = h->x + 100, y = h->y + 100;
        if (way == FINGER) (void)touch(true, x, y);
        if (way == NOTE) { (void)tap(x, y); CHECK(C->recording); }
        if (way == STROKE) { (void)touch(true, 360, 500); (void)touch(true, 360, 440); }
        ranked("a07");
        now += 20;
        const bool moved = pod_ui_clock_tick(&U, now);
        render();
        CHECK(!strcmp(at_place(0), way ? "a00" : "a07") && (way || moved));
        if (way == FINGER) (void)touch(false, x + 60, y + 60);   // it was no press
        if (way == NOTE) { now += 1000; (void)tap(x, y); }
        if (way == STROKE) (void)touch(false, 360, 440);
        for (int t = 0; way && t < 2000 && strcmp(at_place(0), "a07"); t += 20) { now += 20; (void)pod_ui_clock_tick(&U, now); render(); }
        CHECK(!strcmp(at_place(0), "a07") && U.nav.slides_at && U.frame.moves && S.count <= HT_RUNS);
        CHECK(pod_ui_wake_ms(&U, now) <= 33);
        const int offset = U.nav.live_y;
        (void)tap(130, 180);
        CHECK(!C->recording && !C->talk);                        // on its way
        now += POD_SLIDE_MS;
        render();
        CHECK(!U.nav.slides_at && !U.frame.moves && U.nav.live_y == offset);
        if (way == STROKE) continue;                             // another key stands there
        (void)tap(130, 180);
        CHECK(C->recording && !strcmp(C->line, "a07"));
    }
    // However many there are, and wherever they go: never more than fit.
    live(POD_AGENTS_MAX, POD_APPS_MAX);
    C->ready = C->lines = true;
    for (int round = 0; round < 60; round++) {
        for (int k = 0; k < POD_FAMILIAR_MAX; k++) snprintf(U.model.familiar[k], sizeof U.model.familiar[k], "%s", U.model.agents[rand() % U.model.agent_count].id);
        U.nav.live_y = rand() % 40 * POD_LIVE_STEP;
        pod_ui_unsettle(&U);
        now += 1000;
        for (int t = 0; t < 400; t += 33) { now += 33; (void)pod_ui_clock_tick(&U, now); render(); CHECK(S.count < HT_RUNS && U.frame.hit_count <= 32); }
    }
}

// ---- whose pet sends (docs/live-talk.md) ------------------------------------------------------------------------------

static ph_pet_t pet_of(const char *id) { return ph_live_pet(&U.model, pod_model_find(&U.model, id), now); }
static void with_pets(void)
{
    live(6, 1);
    C->ready = C->lines = true;
    for (int i = 0; i < U.model.agent_count; i++) snprintf(U.model.agents[i].engine, sizeof U.model.agents[i].engine, "claude");
    render();
}
static void begins_to(const char *id, bool voice)
{
    (void)tap_on(POD_A_FOLLOW, id);
    CHECK(C->recording && !strcmp(C->line, id) && pet_of(id) == PH_PET_LISTENS);
    now += 1500;
    C->heard_at = voice ? now : 0;
}

// A second press hangs up at once. Their words are on the way: its pet sends them, once. Where nobody said a word nothing goes, and nothing is played.
static void a_pet_sends_as_they_hang_up(void)
{
    for (int voice = 0; voice < 2; voice++) {
        with_pets();
        begins_to("a01", voice);
        (void)tap_on(POD_A_FOLLOW, "a01");
        CHECK(!C->talk && !C->recording && pet_of("a01") == (voice ? PH_PET_SENDS : PH_PET_NONE));
        now += 500;
        render();
        CHECK(pet_of("a01") == (voice ? PH_PET_SENDS : PH_PET_NONE) && U.frame.moves == voice);
        now += 5000;
        render();
        CHECK(pet_of("a01") == PH_PET_NONE);
        now += 61000;
        render();
        CHECK(!C->sends[0]);   // nor weeks later, as the clock begins anew
    }
}

// Its agent answers before its pet has sent them: the key is green, with its figure, and nothing of that is played later.
static void an_answer_ends_what_its_pet_sends(void)
{
    with_pets();
    begins_to("a01", true);
    (void)tap_on(POD_A_FOLLOW, "a01");
    CHECK(pet_of("a01") == PH_PET_SENDS);
    now += 700;
    render();
    pod_model_news(&U.model, (const char *const[]){"a01"}, 1);
    for (int t = 0; t < 6000; t += 33) {
        now += 33;
        render();
        const pod_hit_t *h = hit(POD_A_FOLLOW, "a01");
        const pod_key_t k = pod_key_read(&S, h->x, h->y);
        CHECK(pet_of("a01") == PH_PET_NONE && (t < 400 || (k.much == 255 && k.green == 255)));
    }
}

// They go on to another: the first sends while that one listens. Back at the first, it listens again.
static void the_next_key_sends_the_first(void)
{
    with_pets();
    begins_to("a01", true);
    (void)tap_on(POD_A_FOLLOW, "a02");
    CHECK(!strcmp(C->line, "a02") && pet_of("a01") == PH_PET_SENDS && pet_of("a02") == PH_PET_LISTENS);
    C->heard_at = 0;
    (void)tap_on(POD_A_FOLLOW, "a01");
    CHECK(pet_of("a01") == PH_PET_LISTENS && pet_of("a02") == PH_PET_NONE);
}

// A note to an agent, without lines: the same two. One that is thrown away, or did not arrive, is not sent.
static void a_note_has_its_pet(void)
{
    for (int way = 0; way < 3; way++) {
        with_pets();
        C->ready = C->lines = false;
        CHECK(tap_on(POD_A_FOLLOW, "a04").fx == POD_FX_VOICE_BEGIN && pet_of("a04") == PH_PET_LISTENS);
        if (way == 2) {
            CHECK(drag(360, 600, 360, 480).fx == POD_FX_VOICE_ABORT && pet_of("a04") == PH_PET_NONE);
            continue;
        }
        CHECK(tap_on(POD_A_FOLLOW, "a04").fx == POD_FX_VOICE_END && pet_of("a04") == PH_PET_SENDS);
        pod_ui_note_over(&U, !way, now);
        CHECK(pet_of("a04") == (way ? PH_PET_NONE : PH_PET_SENDS));
    }
}

// ---- a hold pins (docs/live-talk.md, "Pinned keys") -------------------------------------------------------------------

static void with_lines(int agents, int apps)
{
    live(agents, apps);
    C->ready = C->lines = true;
    render();
}
static void passes(uint32_t ms) { for (uint32_t t = 0; t < ms; t += 20) { now += 20; if (pod_ui_clock_tick(&U, now)) render(); } }   // the clock alone: no touch comes while a finger rests
static void rests_on(const char *id, uint32_t ms)   // a finger comes down on that key, and stays
{
    const pod_hit_t *h = hit(POD_A_FOLLOW, id);
    CHECK(h);
    bool changed;
    pod_ui_touch(&U, true, h->x + 100, h->y + 100, now, &changed);
    render();
    passes(ms);
}
static pod_out_t lifts(void) { const pod_out_t o = touch(false, U.start_x, U.start_y); render(); return o; }
static void pins(const char *id) { rests_on(id, 620); CHECK(lifts().fx == POD_FX_NONE && !C->recording && !C->talk); passes(400); }
static bool stands(const char *want)   // the first keys, as "a04 a07"
{
    char is[256] = "";
    for (int k = 0; strlen(is) < strlen(want); k++) snprintf(is + strlen(is), sizeof is - strlen(is), "%s%s", k ? " " : "", at_place(k));
    if (strcmp(is, want)) fprintf(stderr, "stands %s, not %s\n", is, want);
    return !strcmp(is, want);
}

// Held for 0.6 s its agent is pinned, under the finger: the key comes up and goes to its place. Each new one stands behind those before it. Held again it is unpinned, and the others move up.
static void a_hold_pins(void)
{
    with_lines(20, 1);
    rests_on("a04", 580);
    CHECK(stands("a00 a01") && depth("a04") == POD_KEY_DOWN && !U.pins_new);
    passes(40);
    CHECK(stands("a04 a00 a01 a02 a03 a05") && U.down && U.nav.slides_at && U.frame.moves && U.pins_new);
    passes(400);
    CHECK(U.down && !U.nav.slides_at && depth("a04") == POD_KEY_UP);
    passes(3000);                                                          // however long it stays there
    CHECK(stands("a04 a00") && lifts().fx == POD_FX_NONE && !C->recording && !C->talk && !U.outs);
    pins("a07");
    pins("a02");
    CHECK(stands("a04 a07 a02 a00 a01 a03 a05"));
    pins("a04");
    CHECK(stands("a07 a02 a00 a01 a03 a04 a05") && !pod_is_pinned(&U.model, "a04"));
    pins("a04");
    CHECK(stands("a07 a02 a04 a00") && U.model.pin_count == 3);
    ranked("a09");
    passes(400);
    CHECK(stands("a07 a02 a04 a09 a00"));
    CHECK(tap_on(POD_A_FOLLOW, "a02").fx == POD_FX_VOICE_BEGIN && C->recording && !strcmp(C->line, "a02") && stands("a07 a02 a04"));   // a quick press is as ever
    // The finger may leave before the clock has come round: it was held all the same.
    with_lines(20, 1);
    const pod_hit_t *h = hit(POD_A_FOLLOW, "a04");
    CHECK(hold(h->x + 50, h->y + 50).fx == POD_FX_NONE && !C->recording && stands("a04 a00"));
    with_lines(20, 1);
    rests_on("a04", 560);
    (void)lifts();
    CHECK(C->recording && !U.model.pin_count);
}

static void a_finger_that_goes_on_pins_nothing(void)
{
    enum { STROKE, SWIPE, LOST, MOVING, WAYS };
    for (int way = 0; way < WAYS; way++) {
        with_lines(40, 1);
        if (way == MOVING) {
            ranked("a30");
            passes(20);
            CHECK(U.nav.slides_at);
            (void)touch(true, 130, 180);
        } else rests_on("a04", 300);
        if (way == STROKE) (void)touch(true, U.start_x, U.start_y - 60);
        if (way == SWIPE) (void)touch(true, U.start_x - 60, U.start_y);
        if (way == LOST) pod_ui_touch_cancel(&U);
        passes(1000);
        if (way == SWIPE) (void)touch(true, U.start_x, U.start_y);         // and back
        passes(1000);
        CHECK(!U.model.pin_count && !U.pins_new);
        (void)lifts();
        CHECK(!U.model.pin_count && !C->recording);
    }
}

// While something goes on there a hold is the press that it was: on that key, and on another. What ends under the finger does not make a pin of it.
static void a_hold_while_something_goes_on_is_a_press(void)
{
    with_lines(20, 1);
    (void)tap_on(POD_A_FOLLOW, "a04");
    now += 1000;
    rests_on("a04", 1500);
    CHECK(C->recording && !U.model.pin_count);
    (void)lifts();
    CHECK(!C->recording && !C->talk && !U.model.pin_count);                // it ends its note
    with_lines(20, 1);
    (void)tap_on(POD_A_FOLLOW, "a04");
    now += 1000;
    rests_on("a05", 1500);
    (void)lifts();
    CHECK(C->recording && !strcmp(C->line, "a05") && !U.model.pin_count);   // and goes on to that one
    for (int speaks = 0; speaks < 2; speaks++) {
        with_lines(20, 1);
        pod_model_news(&U.model, (const char *const[]){"a04"}, 1);
        (void)tap_on(POD_A_FOLLOW, "a04");
        CHECK(C->talk && C->thinking);                                     // it waits for its clip, and plays it
        if (speaks) { C->thinking = false; C->speaking = true; }
        now += 1000;
        rests_on("a04", 1500);
        CHECK(C->talk && !U.model.pin_count);
        (void)lifts();
        CHECK(!C->talk && !U.model.pin_count);
    }
    with_pets();
    begins_to("a01", true);
    (void)tap_on(POD_A_FOLLOW, "a01");
    CHECK(pet_of("a01") == PH_PET_SENDS);
    now += 400;
    rests_on("a02", 7000);                                                 // its pet is through long before the finger leaves
    CHECK(pet_of("a01") == PH_PET_NONE && !U.model.pin_count);
    (void)lifts();
    CHECK(C->recording && !strcmp(C->line, "a02") && !U.model.pin_count);
}

// A green one is pinned as any other, and does not play. Pinned ones stand before the green ones, and turn green where they stand.
static void pins_and_green_keys(void)
{
    with_lines(20, 1);
    pins("a05");
    pins("a06");
    pod_model_news(&U.model, (const char *const[]){"a09", "a06"}, 2);
    pod_ui_unsettle(&U);
    passes(400);
    CHECK(stands("a05 a06 a09 a00"));
    pins("a09");
    CHECK(stands("a05 a06 a09 a00") && U.model.pin_count == 3 && pod_has_news(&U.model, "a09") && !C->talk);
    pins("a06");
    CHECK(stands("a05 a09 a06 a00"));                                      // unpinned, it is green among the others
    (void)tap_on(POD_A_FOLLOW, "a09");
    CHECK(C->talk && C->fresh && !strcmp(C->line, "a09"));
}

static void roster_without(const char *gone)   // as the computer lists them: that one closed, NULL none
{
    pod_roster_row_t rows[20];
    int n = 0;
    for (int i = 0; i < 20; i++) if (!gone || strcmp(IDS[i], gone)) rows[n++] = (pod_roster_row_t){IDS[i], IDS[i], "claude", "mac", NULL, 0};
    pod_ui_roster(&U, rows, n);
}
// One that is closed has no key and leaves no gap. As it comes back it is where it was.
static void a_pin_waits_for_its_agent(void)
{
    with_lines(20, 1);
    pins("a04");
    pins("a07");
    U.pins_new = false;
    roster_without("a04");
    passes(400);
    CHECK(stands("a07 a00 a01 a02 a03 a05") && U.model.pin_count == 2 && !U.pins_new);
    roster_without(NULL);
    passes(400);
    CHECK(stands("a04 a07 a00") && !U.pins_new);
}

static void kept_were(char ids[][ID_MAX], int n)   // what the Pro has in its store as it starts
{
    memcpy(U.model.pins, ids, (size_t)n * sizeof ids[0]);
    U.model.pin_count = (uint8_t)n;
}
// With all places taken the oldest pin whose agent is not there makes room. Where all are there the hold says what is to be done, and changes nothing.
static void a_full_store_says_so(void)
{
    char kept[POD_PINS_MAX][ID_MAX];
    for (int gone = 1; gone >= 0; gone--) {
        with_lines(40, 1);
        for (int i = 0; i < POD_PINS_MAX; i++) snprintf(kept[i], sizeof kept[i], gone && (i == 3 || i == 5) ? "x%02d" : "a%02d", i);
        kept_were(kept, POD_PINS_MAX);
        pod_ui_unsettle(&U);
        passes(400);
        CHECK(U.model.pin_count == POD_PINS_MAX);
        U.nav.live_y = pod_live_max(40);
        render();
        now += 1000;
        pins("a39");
        CHECK(U.model.pin_count == POD_PINS_MAX && pod_is_pinned(&U.model, "a39") == gone && U.pins_new == gone);
        if (gone) CHECK(!pod_is_pinned(&U.model, "x03") && pod_is_pinned(&U.model, "x05") && !strcmp(U.model.pins[POD_PINS_MAX - 1], "a39") && !U.notice_on);
        else CHECK(U.notice_on && !strcmp(U.notice, "Unpin one first"));
    }
}

static void pins_stand_first_in_their_app(void)
{
    with_lines(20, 2);   // the odd ones are of k1
    pins("a04");
    pins("a07");
    (void)tap_on(POD_A_PICK_APP, "k1");
    CHECK(stands("a07 a01 a03 a05"));
    pins("a05");
    CHECK(stands("a07 a05 a01 a03"));
    (void)tap_on(POD_A_PICK_APP, "");
    CHECK(stands("a04 a07 a05 a00"));
}

// A new pin is seen: the list goes as far as it must. An unpinned one goes, and the list stays. Nothing leaps meanwhile: what stood at one place of the glass leaves from there.
static void the_list_goes_to_a_new_pin(void)
{
    with_lines(60, 1);
    U.nav.live_y = 5 * POD_LIVE_STEP;
    render();
    now += 1000;
    const pod_hit_t *h = hit(POD_A_FOLLOW, "a19");
    const int x = h->x, y = h->y;
    rests_on("a19", 580);
    now += 20;
    CHECK(pod_ui_clock_tick(&U, now));
    render();
    CHECK(stands("a19 a00") && U.nav.live_y == 0 && U.nav.slides_by == 5 * POD_LIVE_STEP);
    CHECK(pod_key_read(&S, x, y).depth != POD_KEY_UP);                     // it is there still, on its way up
    for (int t = 0; t < 400; t += 20) { passes(20); CHECK(S.count < HT_RUNS); }
    CHECK(depth("a19") == POD_KEY_UP && U.nav.live_y == 0 && !U.nav.slides_at);
    (void)lifts();
    for (int i = 1; i < 8; i++) pins(IDS[i]);
    U.nav.live_y = POD_LIVE_STEP;
    render();
    now += 1000;
    pins("a03");
    CHECK(!pod_is_pinned(&U.model, "a03") && U.nav.live_y == POD_LIVE_STEP && !U.nav.slides_by);
    pins("a08");                                                           // its place is in sight
    CHECK(stands("a19 a01 a02 a04 a05 a06 a07 a08") && U.nav.live_y == POD_LIVE_STEP);
}

// A computer that knows no voice notes: a hold is a press there, and the keys stand as they always did.
static void no_pins_without_voice_notes(void)
{
    with_lines(20, 1);
    pins("a04");
    C->ready = C->lines = false;
    (void)drag(200, 360, 600, 360);
    (void)drag(600, 360, 200, 360);
    CHECK(on("live") && stands("a00 a01") && U.model.pin_count == 1);
    rests_on("a02", 1000);
    CHECK(lifts().fx == POD_FX_VOICE_BEGIN && C->recording && U.model.pin_count == 1);
}

static void pins_outlive_a_start(void)
{
    char kept[3][ID_MAX] = {"a06", "gone", "a02"};
    live(20, 1);
    kept_were(kept, 3);
    C->ready = C->lines = true;
    pod_ui_unsettle(&U);
    passes(400);
    CHECK(stands("a06 a02 a00") && U.model.pin_count == 3 && !U.pins_new);
}

// The round dial's side button: to the light and talk, from any screen. What it asks of the app, but for what the computer hears of screens: a letter each.
static const char *asks(void)
{
    static char all[33];
    pod_out_t o[8];
    char *p = all;
    for (int i = 0, n = pod_ui_take_outs(&U, o, 8); i < n; i++) {
        if (o[i].fx == POD_FX_VOICE_BEGIN) *p++ = 'o';
        if (o[i].fx == POD_FX_VOICE_END) *p++ = 's';
        if (o[i].fx == POD_FX_VOICE_ABORT) *p++ = 'x';
        if (o[i].fx == POD_FX_CHIEF && !strcmp(o[i].row, "talk")) *p++ = 't';
        if (o[i].fx == POD_FX_CHIEF && !strcmp(o[i].row, "stop")) *p++ = '.';
        if (o[i].fx == POD_FX_CHIEF && !strcmp(o[i].row, "over")) *p++ = '!';
    }
    *p = 0;
    return all;
}
static const char *button(void) { now += 2000; render(); (void)asks(); pod_ui_button(&U, now); render(); return asks(); }
static void a_button_talks_at_once(void)
{
    const pod_screen_t screens[] = {POD_DECISIONS, POD_LIGHT, POD_LIVE};
    for (int i = 0; i < 3; i++) {
        with_pets();
        U.nav.screen = screens[i];
        CHECK(!strcmp(button(), "to") && on("listen") && C->talk && !C->line[0]);
        CHECK(!strcmp(button(), "x!") && on("chief") && !C->talk);        // nobody was heard: over, as by a tap
        CHECK(!strcmp(button(), "to"));
        C->heard_at = now;
        CHECK(!strcmp(button(), "s") && C->thinking);                     // and what they said goes
        CHECK(!strcmp(button(), "!") && !C->talk);                        // enough of it
        // Held: what this press opened is thrown away, whatever it heard.
        CHECK(!strcmp(button(), "to"));
        C->heard_at = now;
        now += 800; pod_ui_button_held(&U);
        CHECK(!strcmp(asks(), "x!") && !C->talk && !C->recording);
        pod_ui_button_held(&U);
        CHECK(!*asks());
        // His words stop, and the microphone opens as the speaker has let go. Held, it does not.
        U.nav.screen = screens[i];
        C->talk = C->speaking = true;
        CHECK(!strcmp(button(), ".") && C->talk && C->listen_at && !C->speaking && on("chief"));
        now += 800; pod_ui_button_held(&U);
        CHECK(!strcmp(asks(), "!") && !C->talk && !C->listen_at);
    }
    // Two quick presses are one, as two taps are; the finger that is on the glass meanwhile is for nobody.
    with_pets();
    (void)touch(true, 360, 360);
    CHECK(!strcmp(button(), "to"));
    now += 300; pod_ui_button(&U, now); CHECK(!*asks() && C->recording);
    (void)touch(false, 360, 360); CHECK(C->recording);
}
static void a_button_leaves_live(void)
{
    with_pets();
    begins_to("a01", false);
    C->heard_at = now;
    CHECK(!strcmp(button(), "xto") && on("listen") && !C->line[0]);       // the note is thrown away, whatever they said
    CHECK(!C->sends[0]);
    now += 800; pod_ui_button_held(&U); CHECK(!strcmp(asks(), "x!"));
    with_pets();                                                          // a key plays: that stops
    snprintf(C->line, sizeof C->line, "a01");
    C->talk = C->speaking = true;
    CHECK(!strcmp(button(), "to") && on("listen") && !C->line[0] && U.cut);
    // On a computer that knows nothing of Chief's notes it is thrown away too, and the talk waits until it is through.
    live(9, 1);
    C->ready = true;
    (void)tap_on(POD_A_FOLLOW, "a01");
    CHECK(C->recording && C->direct[0]);
    pod_ui_voice_out(&U, true);
    CHECK(!strcmp(button(), "xt") && C->talk && C->listen_at && !C->recording);
}
static void a_button_opens_nothing_without_him(void)
{
    live(9, 1);
    CHECK(!strcmp(button(), "") && on("off") && C->refused_at && !C->early_at && !C->talk);
    C->gone = true;                                                       // the computer said so: it hears of the press, and looks again
    now += 31000; pod_ui_button(&U, now);
    const pod_out_t *o = &U.out[0];
    CHECK(U.outs == 1 && o->fx == POD_FX_CHIEF && !strcmp(o->row, "seen") && !C->talk);
    fresh();
    U.ota = true;
    pod_ui_button(&U, now);
    CHECK(!U.outs && !C->refused_at);
}

int main(void)
{
    pod_key_unpack();
    the_grid_stops_on_a_row();
    a_stroke_glides_to_its_row();
    a_finger_holds_what_moves();
    its_ends_give_way();
    nothing_ever_jumps();
    an_app_filters_the_grid();
    a_chosen_app_waits_for_its_agents();
    the_apps_slide();
    a_key_goes_down_under_the_finger();
    tiles_hold_still_under_a_finger();
    a_long_press_is_a_press();
    a_note_and_its_stroke();
    a_waiting_tile();
    a_tap_is_for_the_tile_they_saw();
    a_note_stays_in_sight();
    keys_glide_to_their_places();
    a_pet_sends_as_they_hang_up();
    an_answer_ends_what_its_pet_sends();
    the_next_key_sends_the_first();
    a_note_has_its_pet();
    a_hold_pins();
    a_finger_that_goes_on_pins_nothing();
    a_hold_while_something_goes_on_is_a_press();
    pins_and_green_keys();
    a_pin_waits_for_its_agent();
    a_full_store_says_so();
    pins_stand_first_in_their_app();
    the_list_goes_to_a_new_pin();
    no_pins_without_voice_notes();
    pins_outlive_a_start();
    a_button_talks_at_once();
    a_button_leaves_live();
    a_button_opens_nothing_without_him();
    a_contact_is_its_pages();
    what_wakes_the_glass();
    a_still_live_misses_nothing();
    roster_rows_carry_host_and_caps();
    full_roster_keeps_what_the_list_names();
    full_roster_names_only_the_list_in_progress();
    printf("test_ph_glue: %d checks passed\n", checks);
    return 0;
}
