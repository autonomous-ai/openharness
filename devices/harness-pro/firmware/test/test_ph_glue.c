// Live under a finger, through pod_glue.c alone: the grid, the line of apps, a key that goes in, a closer look, and what
// holds still meanwhile. And the roster at its cap, as the glue feeds it. No app, no cable and no clock but `now`: the talk
// with Chief, DECISIONS and everything that is sent are test_pro_sim.sh's.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "app/pod_glue.h"
#include "pod/pod_apps.h"
#include "pod/pod_key.h"
#include "pod/home/ph.h"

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
static pod_out_t hold(int x, int y) { (void)touch(true, x, y); now += 600; const pod_out_t o = touch(false, x, y); render(); return o; }
static pod_out_t drag(int x0, int y0, int x1, int y1)
{
    (void)touch(true, x0, y0);
    for (int i = 1; i <= 8; i++) (void)touch(true, x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8);
    const pod_out_t o = touch(false, x1, y1);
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
    (void)touch(false, 360, 540);
    CHECK(U.nav.live_y == row);    // 60 px: one row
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
}

// How far in the key of an agent is, as it is drawn; -1: it is not on the glass.
static int depth(const char *id)
{
    const pod_hit_t *h = hit(POD_A_FOLLOW, id);
    pod_key_t k;
    for (int i = 0; h && i < S.count; i++) {
        const int x = S.runs[i].x + S.runs[i].w / 2, y = S.runs[i].y + S.runs[i].pro_height / 2;
        if (x >= h->x && x < h->x + h->w && y >= h->y && y < h->y + h->h && pod_key_of(&S.runs[i], &k)) return k.in;
    }
    return -1;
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

// The key under a finger goes in as it comes down, and that is drawn at once. A finger that goes on, to stroke or to swipe, lets it up again; so does one that is lost.
static void a_key_goes_in_under_the_finger(void)
{
    enum { TAP, SIDEWAYS, STROKE, LOST, HELD, WAYS };
    for (int way = 0; way < WAYS; way++) {
        live(20, 1);
        const pod_hit_t *h = hit(POD_A_FOLLOW, "a04");
        const int x = h->x + 100, y = h->y + 100;
        CHECK(depth("a04") == 0);
        CHECK(moves(true, x, y) && depth("a04") == POD_KEY_DEEP && depth("a03") == 0);
        CHECK(!moves(true, x + POD_TAP_SLOP - 4, y) && !moves(true, x, y));   // a finger is never quite still
        if (way == TAP) {   // let go it comes up, whatever the press begins
            CHECK(moves(false, x, y) && C->recording && depth("a04") > 0);
            now += 100;
            render();
            CHECK(depth("a04") == 0 && C->recording);
        }
        if (way == SIDEWAYS) {
            CHECK(moves(true, x - 40, y) && depth("a04") < POD_KEY_DEEP && pod_ui_wake_ms(&U, now) <= 33);
            now += 100;
            render();
            CHECK(depth("a04") == 0 && !C->recording);
            (void)moves(true, x, y);
            CHECK(depth("a04") == 0);   // nor does it go in again as the finger comes back
        }
        if (way == STROKE) CHECK(moves(true, x, y - 60) && depth("a04") == -1 && U.nav.live_y == 60);
        if (way == LOST) {
            pod_ui_touch_cancel(&U);
            CHECK(pod_ui_take_changed(&U));
            now += 100;
            render();
            render();
            CHECK(depth("a04") < POD_KEY_DEEP);
            now += 100;
            render();
            CHECK(depth("a04") == 0);
        }
        if (way == HELD) {
            now += 600;
            CHECK(moves(false, x, y) && on("agent"));
            (void)drag(200, 360, 500, 360);
            CHECK(on("live") && depth("a04") == 0);
        }
    }
    live(20, 1);   // on the line above them no key is pressed
    CHECK(!moves(true, 100, 30));
    for (int i = 0; i < 9; i++) CHECK(depth(IDS[i]) == 0);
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

// Held, a tile opens a closer look; there a tap talks, a stroke up from the bottom or a swipe leaves, a hold does nothing.
static void a_closer_look_and_out(void)
{
    live(6, 1);
    for (int way = 0; way < 2; way++) {
        const pod_hit_t *h = hit(POD_A_FOLLOW, "a02");
        CHECK(h && hold(h->x + 40, h->y + 40).fx == POD_FX_AGENT_OPEN && on("agent") && !C->recording);
        CHECK(hold(360, 360).fx == POD_FX_NONE && on("agent") && !C->recording);
        CHECK(drag(360, 500, 360, 380).fx == POD_FX_NONE && on("agent"));   // not from the bottom
        if (way) (void)drag(200, 360, 500, 360);
        else (void)drag(360, 700, 360, 560);
        CHECK(on("live") && !C->recording);
    }
    const pod_hit_t *h = hit(POD_A_FOLLOW, "a02");
    (void)hold(h->x + 40, h->y + 40);
    CHECK(tap(360, 360).fx == POD_FX_VOICE_BEGIN && !strcmp(C->direct, "a02"));
    CHECK(drag(360, 700, 360, 560).fx == POD_FX_VOICE_ABORT && !C->recording && on("agent"));   // the note goes first
    (void)drag(360, 700, 360, 560);
    CHECK(on("live"));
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

// A tile is always its agent's, also when the agent waits for the person: a tap is a note to it, a hold a closer look.
static void a_waiting_tile(void)
{
    ht_need_t need = {.kind = HT_NEED_CARD, .act = HT_NEED_VOICE};
    snprintf(need.id, sizeof need.id, "n1"); snprintf(need.agent, sizeof need.agent, "a03"); snprintf(need.text, sizeof need.text, "Ship it?");
    for (int way = 0; way < 4; way++) {   // tapped or held, with Chief and without
        live(6, 1);
        C->ready = way & 1;
        pod_ui_needs_on(&U, true);
        (void)pod_ui_needs(&U, &need, 1, now);
        render();
        now += POD_SAW_MS;
        CHECK(!strcmp(first_tile(), "a03"));
        const pod_hit_t *h = hit(POD_A_FOLLOW, "a03");
        const pod_out_t o = way & 2 ? hold(h->x + 40, h->y + 40) : tap(h->x + 40, h->y + 40);
        CHECK(!strcmp(o.agent, "a03") && o.fx == (way & 2 ? POD_FX_AGENT_OPEN : POD_FX_VOICE_BEGIN));
        CHECK(on(way & 2 ? "agent" : "live") && !C->talk && !C->thinking);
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

// An open note is always where the person sees it. Its agent leaves, or its computer goes: it ends. Only its tile goes, as the
// agent is in another app now: it goes on in the closer look.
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
        if (way == 2) CHECK(o.fx == POD_FX_NONE && C->recording && on("agent") && !strcmp(U.nav.agent, "a05"));
        else CHECK(o.fx == POD_FX_VOICE_ABORT && !strcmp(o.agent, "a05") && !C->recording);
    }
}

// The page or its agent goes from under the finger: the rest of the contact is for nobody.
static void a_contact_is_its_pages(void)
{
    live(6, 1);
    const pod_hit_t *h = hit(POD_A_FOLLOW, "a05");
    (void)hold(h->x + 40, h->y + 40);
    CHECK(on("agent"));
    (void)touch(true, 360, 360);
    feed(5, 1);   // a05 is gone, and its closer look with it
    CHECK(on("live") && touch(false, 360, 360).fx == POD_FX_NONE && !C->recording);
    render();
    h = hit(POD_A_FOLLOW, "a04");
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

int main(void)
{
    while (pod_key_work()) {}
    the_grid_stops_on_a_row();
    an_app_filters_the_grid();
    a_chosen_app_waits_for_its_agents();
    the_apps_slide();
    a_key_goes_in_under_the_finger();
    tiles_hold_still_under_a_finger();
    a_closer_look_and_out();
    a_note_and_its_stroke();
    a_waiting_tile();
    a_tap_is_for_the_tile_they_saw();
    a_note_stays_in_sight();
    a_contact_is_its_pages();
    what_wakes_the_glass();
    a_still_live_misses_nothing();
    roster_rows_carry_host_and_caps();
    full_roster_keeps_what_the_list_names();
    full_roster_names_only_the_list_in_progress();
    printf("test_ph_glue: %d checks passed\n", checks);
    return 0;
}
