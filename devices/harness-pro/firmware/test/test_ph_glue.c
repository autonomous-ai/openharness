// Live under a finger, through pod_glue.c alone: the grid, the strip of names, a key that goes in, a closer look, and what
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

// Live, with agents a00, a01, ... dealt out over tabs t0, t1, ... All of them on the glass, nothing working.
static char IDS[POD_AGENTS_MAX][8];
static void feed(int agents, int tabs)
{
    pod_roster_row_t rows[POD_AGENTS_MAX];
    for (int i = 0; i < agents; i++) {
        snprintf(IDS[i], sizeof IDS[i], "a%02d", i);
        rows[i] = (pod_roster_row_t){IDS[i], IDS[i], i % 2 ? "codex" : "claude", "mac", NULL, 0};
    }
    pod_ui_roster(&U, rows, agents);
    static cable_swarm_t sw[SWARMS_MAX];
    static cable_swarm_members_t m;
    memset(sw, 0, sizeof sw); memset(&m, 0, sizeof m);
    for (int t = 0; t < tabs; t++) {
        snprintf(sw[t].id, sizeof sw[t].id, "t%d", t);
        snprintf(sw[t].name, sizeof sw[t].name, "Project %d", t);
        for (int i = t; i < agents && m.count[t] < POD_MEMBERS_MAX; i += tabs) snprintf(m.id[t][m.count[t]++], ID_MAX, "%s", IDS[i]);
        sw[t].agents = sw[t].panes = m.count[t];
    }
    pod_ui_swarms(&U, sw, tabs, &m, tabs ? "t0" : NULL, NULL, 0);
}
static void live(int agents, int tabs)
{
    fresh();
    feed(agents, tabs);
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

// A name on the strip shows its own agents, All brings everyone back, each where it was left.
static void a_name_filters_the_grid(void)
{
    live(40, 2);
    (void)drag(360, 600, 360, 300);
    const int all = U.nav.live_y;
    CHECK(all > 0);
    CHECK(tap_on(POD_A_OPEN_TAB, "t1").fx == POD_FX_NONE && !strcmp(U.nav.team_id, "t1") && !U.nav.members_y);
    CHECK(pod_members(&U.nav, &U.model, NULL) == 20 && !strcmp(first_tile(), "a01"));
    (void)drag(360, 600, 360, 390);
    CHECK(U.nav.members_y == POD_LIVE_STEP && U.nav.live_y == all);
    (void)tap_on(POD_A_OPEN_TAB, "");   // All
    CHECK(!U.nav.team_id[0] && U.nav.live_y == all && pod_members(&U.nav, &U.model, NULL) == 40);
    // Its tab is closed on the computer: everyone again.
    (void)tap_on(POD_A_OPEN_TAB, "t1");
    feed(40, 1);
    render();
    CHECK(!U.nav.team_id[0] && on("live"));
}

// More names than the strip holds slide under the finger, and only they do: the page stays, the grid too.
static void the_names_slide(void)
{
    live(24, 12);
    CHECK(U.frame.filters_max > 200);
    const int end = U.frame.filters_max;
    (void)drag(600, 40, 400, 40);
    CHECK(U.nav.filters_x == 200 && on("live"));
    (void)drag(700, 40, 0, 40); (void)drag(700, 40, 0, 40); (void)drag(700, 40, 0, 40);
    CHECK(U.nav.filters_x == end);
    (void)tap_on(POD_A_OPEN_TAB, "t11");
    CHECK(!strcmp(U.nav.team_id, "t11"));
    // One that is cut at the edge comes into sight as it is chosen.
    for (int i = 0; i < 4; i++) (void)drag(100, 40, 719, 40);
    const pod_hit_t *cut = NULL;
    for (int i = 0; i < U.frame.hit_count; i++) if (U.frame.hits[i].action == POD_A_OPEN_TAB && U.frame.hits[i].arg > 0) cut = &U.frame.hits[i];
    if (cut) {
        const int hidden = cut->arg;
        (void)tap(cut->x + 8, 40);
        CHECK(U.nav.filters_x == hidden);
    }
    for (int i = 0; i < 4; i++) (void)drag(100, 40, 719, 40);
    CHECK(U.nav.filters_x == 0 && on("live") && !U.nav.live_y);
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
    live(20, 1);   // on a name above them no key is pressed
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
// agent is in another tab now: it goes on in the closer look.
static void a_note_stays_in_sight(void)
{
    static const pod_roster_row_t rows[] = {{"a01", "a01", "codex", "mac", NULL, 0}, {"a05", "a05", "codex", "mac", NULL, 0}};
    for (int way = 0; way < 3; way++) {
        live(6, 2);
        if (way == 2) (void)tap_on(POD_A_OPEN_TAB, "t1");
        CHECK(tap_on(POD_A_FOLLOW, "a05").fx == POD_FX_VOICE_BEGIN);
        if (way == 0) feed(5, 2);
        if (way == 1) { ((pod_agent_t *)pod_model_find(&U.model, "a05"))->state = POD_OFFLINE; pod_ui_question_close(&U, "a01"); }
        if (way == 2) {   // t1 has a01 alone
            cable_swarm_t sw[2] = {{.agents = 1, .panes = 1}, {.agents = 1, .panes = 1}};
            static cable_swarm_members_t m;
            snprintf(sw[0].id, sizeof sw[0].id, "t0"); snprintf(sw[1].id, sizeof sw[1].id, "t1");
            memset(&m, 0, sizeof m);
            m.count[0] = m.count[1] = 1; snprintf(m.id[0][0], ID_MAX, "a05"); snprintf(m.id[1][0], ID_MAX, "a01");
            pod_ui_roster(&U, rows, 2);
            pod_ui_swarms(&U, sw, 2, &m, "t0", NULL, 0);
        }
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

// On a full roster an app's agents keep the list's order: a split's new agent between held ones stays where the ring puts
// it (it used to land last, as the agents the roster held were sent before it).
static void full_roster_keeps_the_list_order(void) {
    static char ids[POD_AGENTS_MAX + 1][8];
    pod_roster_row_t rows[POD_AGENTS_MAX];
    static const pod_app_t apps[] = {{"harness", "Harness", 3, 0, 1}, {"codex", "ChatGPT", 2, 0, 1}};
    fresh();
    pod_ui_apps(&U, apps, 2, "codex", 0);
    snprintf(ids[POD_AGENTS_MAX], 8, "n0");
    for (int i = 0; i < POD_AGENTS_MAX; i++) {
        snprintf(ids[i], 8, "r%d", i);
        rows[i] = (pod_roster_row_t){ids[i], ids[i], "codex", "mac", "codex", 0};
    }
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);
    CHECK(U.model.agent_count == POD_AGENTS_MAX);
    // A new agent between retained ones replaces the final agent in the list.
    const char *next[POD_AGENTS_MAX] = {ids[1], ids[POD_AGENTS_MAX], ids[0]};
    for (int i = 3; i < POD_AGENTS_MAX; i++) next[i] = ids[i - 1];
    char want[POD_AGENTS_MAX * 8] = "";
    for (int i = 0; i < POD_AGENTS_MAX; i++) {
        rows[i] = (pod_roster_row_t){next[i], next[i], "codex", "mac", "codex", 0};
        snprintf(want + strlen(want), sizeof want - strlen(want), "%s%s", i ? " " : "", next[i]);
    }
    pod_ui_roster(&U, rows, POD_AGENTS_MAX);
    const pod_agent_t *l[POD_AGENTS_MAX];
    const int n = pod_app_agents(&U.model, "codex", l, POD_AGENTS_MAX);
    char got[POD_AGENTS_MAX * 8] = "";
    for (int i = 0; i < n; i++) snprintf(got + strlen(got), sizeof got - strlen(got), "%s%s", i ? " " : "", l[i]->id);
    CHECK(!strcmp(got, want));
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
    a_name_filters_the_grid();
    the_names_slide();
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
    full_roster_keeps_the_list_order();
    full_roster_names_only_the_list_in_progress();
    printf("test_ph_glue: %d checks passed\n", checks);
    return 0;
}
