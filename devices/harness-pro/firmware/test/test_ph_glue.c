// Live under a finger, through pod_glue.c alone: the grid, the strip of names, the size of its tiles, a closer look, and what
// holds still meanwhile. And the roster at its cap, as the glue feeds it. No app, no cable and no clock but `now`: Chief's
// light and everything that is sent are test_pro_sim.sh's and test_pro_app.py's.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "app/pod_glue.h"
#include "pod/home/ph.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)

static pod_ui_t U;
static ht_scene_t S;
static uint32_t now;
static struct pod_chief *const C = &U.model.chief;

static void fresh(void) { memset(&U, 0, sizeof U); pod_ui_init(&U); now = 10000; }
static void render(void) { ht_scene_clear(&S, 0); pod_ui_render(&U, &S, now); }
static pod_out_t touch(bool down, int x, int y) { now += 16; return pod_ui_touch(&U, down, x, y, now, NULL); }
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
    const int row = pod_live_step(3), end = 4 * row;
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
    CHECK(U.nav.members_y == pod_live_step(3) && U.nav.live_y == all);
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
    for (int i = 0; i < 4; i++) (void)drag(100, 40, 719, 40);
    CHECK(U.nav.filters_x == 0 && on("live") && !U.nav.live_y);
    (void)drag(100, 400, 600, 400);   // on the grid it is the way back to the light
    CHECK(on("off"));
}

// The size of the tiles goes 3, 2, 1 across and round again, and the row on top stays in sight.
static void a_tile_size_keeps_its_place(void)
{
    live(30, 1);
    (void)drag(360, 600, 360, 600 - 2 * 210);
    CHECK(!strcmp(first_tile(), "a06"));
    static const int cols[] = {2, 1, 3};
    for (int i = 0; i < 3; i++) {
        (void)tap_on(POD_A_LAYOUT, NULL);
        CHECK(pod_live_cols(&U.nav) == cols[i] && !strcmp(first_tile(), "a06"));
        CHECK(count(POD_A_FOLLOW) == cols[i] * cols[i]);
    }
    (void)tap_on(POD_A_LAYOUT, NULL);   // one size for every name on the strip
    (void)tap_on(POD_A_OPEN_TAB, "t0");
    CHECK(pod_live_cols(&U.nav) == 2);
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
    pod_ui_talk_over(&U);
    C->sent_until = now + 1000;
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

// A tile whose agent waits for the person: Chief tells it, on the light. Held, or with no Chief there, a closer look.
static void a_waiting_tile(void)
{
    ht_need_t need = {.kind = HT_NEED_CARD, .act = HT_NEED_VOICE};
    snprintf(need.id, sizeof need.id, "n1"); snprintf(need.agent, sizeof need.agent, "a03"); snprintf(need.text, sizeof need.text, "Ship it?");
    for (int way = 0; way < 3; way++) {   // 0 tapped with Chief, 1 held with him, 2 tapped without
        live(6, 1);
        C->ready = way < 2;
        pod_ui_needs_on(&U, true);
        (void)pod_ui_needs(&U, &need, 1, now);
        render();
        CHECK(hit(POD_A_NEED, "n1") && !hit(POD_A_FOLLOW, "a03"));
        const pod_hit_t *h = hit(POD_A_NEED, "n1");
        const pod_out_t o = way == 1 ? hold(h->x + 40, h->y + 40) : tap(h->x + 40, h->y + 40);
        CHECK(o.fx == POD_FX_NONE);
        if (way) CHECK(on("agent") && !U.chief_op);
        else CHECK(on("chief") && C->thinking && !strcmp(U.chief_op, "next") && !U.chief_id && !strcmp(U.chief_agent, "a03"));
    }
    // It went while the finger was down: the tap is for nobody.
    live(6, 1);
    C->ready = true;
    pod_ui_needs_on(&U, true);
    (void)pod_ui_needs(&U, &need, 1, now);
    render();
    const pod_hit_t *h = hit(POD_A_NEED, "n1");
    const int x = h->x + 40, y = h->y + 40;
    (void)touch(true, x, y);
    (void)pod_ui_needs(&U, NULL, 0, now);
    CHECK(touch(false, x, y).fx == POD_FX_NONE && on("live") && !U.chief_op);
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
    (void)pod_ui_link(&U, false);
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
    the_grid_stops_on_a_row();
    a_name_filters_the_grid();
    the_names_slide();
    a_tile_size_keeps_its_place();
    tiles_hold_still_under_a_finger();
    a_closer_look_and_out();
    a_note_and_its_stroke();
    a_waiting_tile();
    a_contact_is_its_pages();
    what_wakes_the_glass();
    roster_rows_carry_host_and_caps();
    full_roster_keeps_what_the_list_names();
    full_roster_keeps_the_list_order();
    full_roster_names_only_the_list_in_progress();
    printf("test_ph_glue: %d checks passed\n", checks);
    return 0;
}
