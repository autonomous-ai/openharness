// The cable's callbacks into the Pod model (main/app/max_feed.c): the list the daemon sends, the Pro's turn rules
// (R1-R4), recaps, questions, Needs you rows, the state each agent shows on the Overview, the list's order by need,
// its pages, the screen it describes, the library sweep, the agent page: its frozen order, next, Back and who can
// talk, and an update: its hold on voice, its screen and its two notices.
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "max_feed.h"
#include "pod/pod_apps.h"    // POD_APP_HARNESS
#include "pod/pod_view.h"   // POD_TOAST_MS

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); abort(); } checks++; } while (0)

static pod_model_t s_model;
static max_feed_t s_feed;

static const pod_agent_t *agent(const char *id) { return pod_model_find(&s_model, id); }
static max_state_t state(const char *id) { return max_state_of(&s_model, agent(id)); }

// A linked feed that lists `ids` (names "" fall back to the id).
static void listed(const char *const *ids, int n, uint32_t now)
{
    pro_agent_row_t rows[8] = {{0}};
    for (int i = 0; i < n; i++) rows[i] = (pro_agent_row_t){.id = ids[i], .name = ""};
    max_feed_agents(&s_feed, rows, n, false, true, now);
}

static void fresh(void)
{
    max_feed_init(&s_feed, &s_model);
    max_feed_link(&s_feed, true);
    static const char *const ids[] = {"a", "b", "c"};
    listed(ids, 3, 1000);
}

static void test_agents(void)
{
    max_feed_init(&s_feed, &s_model);
    max_feed_link(&s_feed, true);
    char long_id[ID_MAX + 1];
    memset(long_id, 'x', ID_MAX);
    long_id[ID_MAX] = 0;
    const pro_agent_row_t rows[] = {
        {.id = "a", .name = "Alpha", .engine = "claude"},
        {.id = "b", .name = ""},
        {.id = "a", .name = "Again"},
        {.id = "", .name = "Empty"},
        {.id = long_id, .name = "Long"},
    };
    max_feed_agents(&s_feed, rows, 5, false, true, 1000);
    CHECK(s_feed.order_n == 2);
    CHECK(!strcmp(s_feed.order[0], "a") && !strcmp(s_feed.order[1], "b"));
    CHECK(s_model.agent_count == 2);
    CHECK(!strcmp(agent("a")->name, "Alpha"));
    CHECK(!strcmp(agent("b")->name, "b"));   // an empty name reads as the id

    const pro_agent_row_t next[] = {{.id = "b", .name = "Bravo"}, {.id = "c", .name = "Charlie"}};
    max_feed_agents(&s_feed, next, 2, false, true, 2000);
    CHECK(!agent("a"));
    CHECK(s_feed.order_n == 2);
    CHECK(!strcmp(s_feed.order[0], "b") && !strcmp(s_feed.order[1], "c"));
}

// On a full roster, a new agent at the head of the list used to take the place of an agent the same list names further
// on: that one came back with no recap and took the next one's place in turn.
static void test_full_list_keeps_what_it_names(void)
{
    max_feed_init(&s_feed, &s_model);
    max_feed_link(&s_feed, true);
    static char ids[POD_AGENTS_MAX + 1][8];
    pro_agent_row_t rows[POD_AGENTS_MAX];
    for (int i = 0; i <= POD_AGENTS_MAX; i++) snprintf(ids[i], sizeof ids[i], "%c%d", i < POD_AGENTS_MAX ? 'r' : 'n', i);
    for (int i = 0; i < POD_AGENTS_MAX; i++) rows[i] = (pro_agent_row_t){.id = ids[i], .name = ""};
    max_feed_agents(&s_feed, rows, POD_AGENTS_MAX, false, true, 1000);
    for (int i = 0; i < POD_AGENTS_MAX; i++) max_feed_summary(&s_feed, ids[i], NULL, "Shipped", NULL, false, POD_TIER_SILENT, 2000);
    rows[0] = (pro_agent_row_t){.id = ids[POD_AGENTS_MAX], .name = ""};   // a new one first, then all but the last old one
    for (int i = 1; i < POD_AGENTS_MAX; i++) rows[i] = (pro_agent_row_t){.id = ids[i - 1], .name = ""};
    max_feed_agents(&s_feed, rows, POD_AGENTS_MAX, false, true, 3000);
    CHECK(agent(ids[POD_AGENTS_MAX]) && !agent(ids[POD_AGENTS_MAX - 1]));
    for (int i = 0; i < POD_AGENTS_MAX - 1; i++) CHECK(agent(ids[i]) && agent(ids[i])->recap_lines == 1);
}

// The render task wakes only when the model's revision moves. The list's order is drawn (ties keep it), so a new order
// alone moves it; the same list again does not.
static void test_agents_order_revision(void)
{
    fresh();
    const uint32_t rev = s_model.revision;
    static const char *const same[] = {"a", "b", "c"};
    listed(same, 3, 2000);
    CHECK(s_model.revision == rev);
    static const char *const turned[] = {"c", "b", "a"};
    listed(turned, 3, 2100);
    CHECK(s_model.revision != rev);
}

static void test_turn_unknown(void)
{
    fresh();
    const uint32_t rev = s_model.revision;
    max_feed_turn(&s_feed, "zz", "started", "", 0, 2000);
    CHECK(s_model.revision == rev);
}

static void test_started_and_verb(void)
{
    fresh();
    CHECK(state("a") == MAX_STATE_RESTING);
    max_feed_turn(&s_feed, "a", "started", "", 0, 2000);
    max_feed_turn(&s_feed, "a", "verb", "Editing...", -1, 2100);
    CHECK(state("a") == MAX_STATE_WORKING);
    CHECK(!strcmp(agent("a")->verb, "Editing"));
}

// R1: only a new turn starts the clock; the daemon's heartbeat `started` does not restart it. pod_agent_secs reads
// elapsed_s + (now - event_ms) / 1000 while working, so at t + 10000 this clock reads 10.
static void test_r1_heartbeat(void)
{
    fresh();
    const uint32_t t = 5000;
    max_feed_turn(&s_feed, "a", "started", "", 0, t);
    max_feed_turn(&s_feed, "a", "started", "", 0, t + 5000);
    const pod_agent_t *a = agent("a");
    CHECK(a->state == POD_WORKING);
    CHECK(a->since_ms == t && a->event_ms == t && a->elapsed_s == 0);
}

// R2: a generic label is no spinner word, and a verb for an agent not in a turn changes nothing.
static void test_r2_verb(void)
{
    fresh();
    max_feed_turn(&s_feed, "a", "started", "", 0, 2000);
    max_feed_turn(&s_feed, "a", "verb", "Editing...", -1, 2100);
    max_feed_turn(&s_feed, "a", "verb", "Processing", -1, 2200);
    CHECK(!strcmp(agent("a")->verb, "Editing"));
    const uint32_t rev = s_model.revision;
    max_feed_turn(&s_feed, "b", "verb", "Editing...", -1, 2300);
    CHECK(s_model.revision == rev);
    CHECK(state("b") == MAX_STATE_RESTING);
}

// R3: the sentence is cleaned; an empty one with no elapsed says nothing; none reaches an agent not in a turn.
static void test_r3_activity(void)
{
    fresh();
    max_feed_turn(&s_feed, "a", "started", "", 0, 2000);
    max_feed_turn(&s_feed, "a", "activity", "Reading\n  the   file", 4, 2100);
    CHECK(!strcmp(agent("a")->activity, "Reading the file"));
    uint32_t rev = s_model.revision;
    max_feed_turn(&s_feed, "a", "activity", "", -1, 2200);
    CHECK(s_model.revision == rev);
    CHECK(!strcmp(agent("a")->activity, "Reading the file"));
    rev = s_model.revision;
    max_feed_turn(&s_feed, "b", "activity", "Writing", 3, 2300);
    CHECK(s_model.revision == rev);
    CHECK(state("b") == MAX_STATE_RESTING);
}

// R4: a step after the turn ended never revives the agent.
static void test_r4_step(void)
{
    fresh();
    max_feed_turn(&s_feed, "a", "started", "", 0, 2000);
    max_feed_turn(&s_feed, "a", "done", "", 0, 3000);
    max_feed_turn(&s_feed, "a", "step", "Read · file.c", -1, 3100);
    CHECK(state("a") == MAX_STATE_DONE);
}

static void test_error(void)
{
    fresh();
    max_feed_turn(&s_feed, "a", "started", "", 0, 2000);
    max_feed_turn(&s_feed, "a", "error", "boom", 0, 3000);
    CHECK(state("a") == MAX_STATE_FAILED);
    max_feed_turn(&s_feed, "a", "started", "", 0, 4000);
    CHECK(state("a") == MAX_STATE_WORKING);
}

static void test_summary(void)
{
    fresh();
    max_feed_turn(&s_feed, "a", "started", "", 0, 2000);
    max_feed_summary(&s_feed, "a", "Did it", "Line one\nLine two", NULL, false, POD_TIER_SILENT, 3000);
    CHECK(state("a") == MAX_STATE_DONE);
    CHECK(agent("a")->recap_lines == 2 && !strcmp(agent("a")->recap, "Line one"));

    // A restore is history: it ends no turn.
    max_feed_turn(&s_feed, "b", "started", "", 0, 3100);
    max_feed_summary(&s_feed, "b", NULL, "Older", NULL, true, POD_TIER_SILENT, 3200);
    CHECK(state("b") == MAX_STATE_WORKING);

    max_feed_summary(&s_feed, "c", "done", NULL, NULL, false, POD_TIER_SILENT, 3300);
    CHECK(agent("c")->recap_lines == 0);
}

static void test_question(void)
{
    fresh();
    max_feed_question(&s_feed, "b", "r1", "Limit by user or by IP?");
    CHECK(state("b") == MAX_STATE_NEEDS);
    CHECK(!strcmp(pod_model_asks(&s_model, agent("b")), "Limit by user or by IP?"));
    max_feed_question_close(&s_feed, "b", "r2");   // another request: still asking
    CHECK(state("b") == MAX_STATE_NEEDS);
    max_feed_question_close(&s_feed, "b", "r1");
    CHECK(state("b") != MAX_STATE_NEEDS);

    max_feed_question(&s_feed, "c", NULL, "Which?");
    CHECK(state("c") == MAX_STATE_NEEDS);
    max_feed_question_close(&s_feed, "c", "r9");   // no request known: any close ends it
    CHECK(state("c") != MAX_STATE_NEEDS);

    char long_req[65];
    memset(long_req, 'q', 64);
    long_req[64] = 0;
    max_feed_question(&s_feed, "a", long_req, "Go?");   // too long to store: no close can name it, so any does
    max_feed_question_close(&s_feed, "a", "r9");
    CHECK(state("a") != MAX_STATE_NEEDS);

    max_feed_question(&s_feed, "a", "r3", NULL);   // no words: the detail line stays empty, never "Needs your answer"
    CHECK(state("a") == MAX_STATE_NEEDS);
    CHECK(!strcmp(pod_model_asks(&s_model, agent("a")), ""));
}

static void test_needs_row(void)
{
    fresh();
    max_feed_needs_on(&s_feed, true, false, false);
    ht_need_t row = {.kind = HT_NEED_WAIT};
    strcpy(row.id, "n1");
    strcpy(row.agent, "b");
    strcpy(row.text, "Allow\n  this?");
    max_feed_needs(&s_feed, &row, 1, 2000);
    CHECK(state("b") == MAX_STATE_NEEDS);
    CHECK(!strcmp(pod_model_asks(&s_model, agent("b")), "Allow this?"));
    CHECK(state("a") == MAX_STATE_RESTING);
    // A card is not asking, as on the Pro and the round dial (Diego, 2026-12-08): its agent keeps its own state.
    ht_need_t card = {.kind = HT_NEED_CARD, .act = HT_NEED_VOICE};
    strcpy(card.id, "n2");
    strcpy(card.agent, "a");
    strcpy(card.text, "Merge the branch?");
    const ht_need_t both[] = {card, row};
    max_feed_needs(&s_feed, both, 2, 2100);
    CHECK(state("a") == MAX_STATE_RESTING && !pod_model_asks(&s_model, agent("a")));
    CHECK(state("b") == MAX_STATE_NEEDS);
}

// Nothing the Max is fed sets Offline in M1 (PM decision 4): set by hand, it still reads Offline.
static void test_offline(void)
{
    fresh();
    s_model.agents[0].state = POD_OFFLINE;
    CHECK(max_state_of(&s_model, &s_model.agents[0]) == MAX_STATE_OFFLINE);
}

static void test_link_drop(void)
{
    fresh();
    max_feed_link_hint(&s_feed, POD_HINT_OPEN_APP);
    max_feed_turn(&s_feed, "a", "started", "", 0, 2000);
    s_feed.page = 1;
    max_feed_link(&s_feed, false);
    CHECK(s_model.agent_count == 0);
    CHECK(s_feed.order_n == 0 && s_feed.page == 0);
    CHECK(s_model.hint == POD_HINT_OPEN_APP);
    CHECK(!s_model.linked);

    // The busy set went with the link: a verb for the agent of the old turn finds no turn.
    max_feed_link(&s_feed, true);
    static const char *const ids[] = {"a"};
    listed(ids, 1, 3000);
    max_feed_turn(&s_feed, "a", "verb", "Editing...", -1, 3100);
    CHECK(state("a") == MAX_STATE_RESTING);
}

// ---- M4: the Overview list, its pages and the screen ----------------------------------------------------

// Nothing the Max is fed sets Offline in M1, and a listing clears it: set by hand after each.
static void set_offline(const char *id)
{
    for (int i = 0; i < s_model.agent_count; i++)
        if (!strcmp(s_model.agents[i].id, id)) s_model.agents[i].state = POD_OFFLINE;
}

// The daemon's order [r1 resting, d1 done, w1 working, q1 asking, f1 failed, q2 asking, o1 offline], seen through
// the window (machine_view false).
static void seven(void)
{
    max_feed_init(&s_feed, &s_model);
    max_feed_link(&s_feed, true);
    static const char *const ids[] = {"r1", "d1", "w1", "q1", "f1", "q2", "o1"};
    listed(ids, 7, 1000);
    max_feed_turn(&s_feed, "d1", "started", "", 0, 2000);
    max_feed_turn(&s_feed, "d1", "done", "", 0, 2100);
    max_feed_turn(&s_feed, "w1", "started", "", 0, 2200);
    max_feed_question(&s_feed, "q1", "r1", "Which?");
    max_feed_turn(&s_feed, "f1", "started", "", 0, 2300);
    max_feed_turn(&s_feed, "f1", "error", "", 0, 2400);
    max_feed_question(&s_feed, "q2", "r2", "Go?");
    set_offline("o1");
}

static void test_order(void)
{
    seven();
    const pod_agent_t *list[POD_AGENTS_MAX];
    const int n = max_feed_list(&s_feed, list, POD_AGENTS_MAX);
    static const char *const want[] = {"q1", "q2", "w1", "f1", "d1", "r1", "o1"};
    CHECK(n == 7);
    for (int i = 0; i < n; i++) CHECK(!strcmp(list[i]->id, want[i]));
    CHECK(max_feed_list(&s_feed, list, 2) == 2);   // never past the caller's room
    CHECK(!strcmp(list[1]->id, "q2"));
}

static void test_pages(void)
{
    seven();
    CHECK(max_feed_pages(&s_feed) == 3);
    CHECK(max_feed_turn_page(&s_feed, +1) && s_feed.page == 1);
    CHECK(max_feed_turn_page(&s_feed, +1) && s_feed.page == 2);
    CHECK(!max_feed_turn_page(&s_feed, +1) && s_feed.page == 2);
    s_feed.page = 0;
    CHECK(!max_feed_turn_page(&s_feed, -1) && s_feed.page == 0);

    max_feed_init(&s_feed, &s_model);
    max_feed_link(&s_feed, true);
    CHECK(max_feed_pages(&s_feed) == 0);
}

static void test_page_kept_and_clamped(void)
{
    seven();
    max_screen_t sc;
    CHECK(max_feed_turn_page(&s_feed, +1));
    max_feed_turn(&s_feed, "r1", "started", "", 0, 3000);   // r1 moves up from page 1 to page 0
    max_feed_screen(&s_feed, &sc);
    CHECK(s_feed.page == 1);
    CHECK(sc.cells == 3 && !strcmp(sc.cell[0]->id, "w1"));

    CHECK(max_feed_turn_page(&s_feed, +1) && s_feed.page == 2);
    static const char *const four[] = {"r1", "d1", "w1", "q1"};
    listed(four, 4, 4000);
    max_feed_screen(&s_feed, &sc);
    CHECK(max_feed_pages(&s_feed) == 2 && s_feed.page == 1);
    CHECK(sc.cells == 1 && !strcmp(sc.cell[0]->id, "d1"));
}

// An apps frame with one row, shown `orca`, its count other than the list's length.
static void orca_row(const char *shown)
{
    cable_app_t row = {.count = 9};
    strcpy(row.id, "orca");
    strcpy(row.name, "Orca");
    max_feed_apps(&s_feed, &row, 1, shown);
}

static void test_screen(void)
{
    max_screen_t sc;
    max_feed_init(&s_feed, &s_model);
    max_feed_screen(&s_feed, &sc);
    CHECK(sc.kind == MAX_SCREEN_UNLINKED);

    max_feed_link(&s_feed, true);
    max_feed_screen(&s_feed, &sc);
    CHECK(sc.kind == MAX_SCREEN_EMPTY && sc.agents == 0 && sc.cells == 0);

    seven();
    const pro_agent_row_t rows[] = {{.id = "r1"}, {.id = "d1"}, {.id = "w1"}, {.id = "q1"},
                                    {.id = "f1"}, {.id = "q2"}, {.id = "o1"}};
    max_feed_agents(&s_feed, rows, 7, true, true, 5000);
    set_offline("o1");
    orca_row("orca");
    max_feed_screen(&s_feed, &sc);
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW);
    CHECK(sc.model == &s_model);
    CHECK(!strcmp(sc.app_id, "orca") && !strcmp(sc.app_name, "Orca"));
    CHECK(sc.agents == 7);   // PM decision 5: the agents listed, never the row's count
    CHECK(max_feed_pages(&s_feed) == 3 && s_feed.page == 0);
    CHECK(sc.cells == 3 && !strcmp(sc.cell[0]->id, "q1") && !strcmp(sc.cell[2]->id, "w1"));
    CHECK(sc.cell_state[0] == MAX_STATE_NEEDS && sc.cell_state[1] == MAX_STATE_NEEDS &&
          sc.cell_state[2] == MAX_STATE_WORKING);

    // Harness's own app id, so the view draws its real icon as any other app's, named Tim (the Desktop app).
    max_feed_agents(&s_feed, rows, 7, false, true, 5100);   // the window's tab
    max_feed_screen(&s_feed, &sc);
    CHECK(!strcmp(sc.app_id, POD_APP_HARNESS) && !strcmp(sc.app_name, "Tim"));

    max_feed_agents(&s_feed, rows, 7, true, true, 5200);
    orca_row("zed");   // a shown app the rows do not hold
    max_feed_screen(&s_feed, &sc);
    CHECK(!strcmp(sc.app_id, POD_APP_HARNESS) && !strcmp(sc.app_name, "Tim"));
}

// The column's "N working" (#5922): the firmware's own count over the list "N agents" counts, its agents whose state is
// Working (pod_model_eff); nothing new from the daemon.
static void test_screen_working(void)
{
    max_screen_t sc;
    fresh();
    max_feed_screen(&s_feed, &sc);
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && sc.agents == 3 && sc.working == 0);
    max_feed_turn(&s_feed, "b", "started", "", 0, 2000);
    max_feed_screen(&s_feed, &sc);
    CHECK(sc.working == 1);
    max_feed_turn(&s_feed, "a", "started", "", 0, 2100);
    max_feed_turn(&s_feed, "c", "started", "", 0, 2200);
    max_feed_screen(&s_feed, &sc);
    CHECK(sc.agents == 3 && sc.working == 3);
    // An asking agent needs you: it is not working.
    max_feed_question(&s_feed, "c", "q1", "Which one?");
    max_feed_screen(&s_feed, &sc);
    CHECK(state("c") == MAX_STATE_NEEDS && sc.working == 2);
    // Every page of the list counts, not only the cells drawn: seven's one working agent is on page 1.
    seven();
    CHECK(max_feed_turn_page(&s_feed, +1));
    max_feed_screen(&s_feed, &sc);
    CHECK(sc.agents == 7 && sc.working == 1 && s_feed.page == 1);
    for (int i = 0; i < sc.cells; i++) CHECK(sc.cell_state[i] != MAX_STATE_WORKING);
    // A list that drops the working agent drops it from the count.
    static const char *const ids[] = {"r1", "d1"};
    listed(ids, 2, 9000);
    max_feed_screen(&s_feed, &sc);
    CHECK(sc.agents == 2 && sc.working == 0);
}

// The screen's name on the alive line (#5906): fixed words, never content; the Pro's where it has the same screen.
static void test_screen_name(void)
{
    max_screen_t sc = {0};
    const struct { max_screen_kind_t kind; const char *name; } names[] = {
        {MAX_SCREEN_UNLINKED, "unlinked"}, {MAX_SCREEN_EMPTY, "empty"}, {MAX_SCREEN_OVERVIEW, "home"},
        {MAX_SCREEN_TALK, "talk"}, {MAX_SCREEN_CARD, "need"}, {MAX_SCREEN_UPDATE, "update"}, {MAX_SCREEN_APPS, "apps"},
    };
    for (size_t i = 0; i < sizeof names / sizeof names[0]; i++) {
        sc.kind = names[i].kind;
        CHECK(!strcmp(max_screen_name(&sc), names[i].name));
    }
    // The agent page: "recap" for a done agent's alone, "agent" for every other.
    sc.kind = MAX_SCREEN_AGENT;
    sc.cells = 1;
    for (max_state_t st = MAX_STATE_NEEDS; st <= MAX_STATE_OFFLINE; st++) {
        sc.cell_state[0] = st;
        CHECK(!strcmp(max_screen_name(&sc), st == MAX_STATE_DONE ? "recap" : "agent"));
    }
}

// Nine agents, four asking: three pages, the asking ones first on page 0.
static void test_screen_pages_of_nine(void)
{
    max_feed_init(&s_feed, &s_model);
    max_feed_link(&s_feed, true);
    pro_agent_row_t rows[9] = {{0}};
    static const char *const ids[] = {"a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9"};
    for (int i = 0; i < 9; i++) rows[i] = (pro_agent_row_t){.id = ids[i]};
    max_feed_agents(&s_feed, rows, 9, false, true, 1000);
    max_feed_question(&s_feed, "a6", "r1", "One?");
    max_feed_question(&s_feed, "a7", "r2", "Two?");
    max_feed_question(&s_feed, "a8", "r3", "Three?");
    max_feed_question(&s_feed, "a9", "r4", "Four?");
    max_screen_t sc;
    max_feed_screen(&s_feed, &sc);
    CHECK(sc.agents == 9 && max_feed_pages(&s_feed) == 3 && s_feed.page == 0 && sc.cells == 3);
    for (int i = 0; i < 3; i++) CHECK(sc.cell_state[i] == MAX_STATE_NEEDS);
}

// ---- M5: the library sweep ------------------------------------------------------------------------------

// Fourteen library rows, total 14; the first three are the agents fresh() lists. A page is lib[offset, offset + count).
#define LIB_TOTAL 14
static pro_library_row_t s_lib[LIB_TOTAL];

static void lib_rows(void)
{
    static const char *const ids[LIB_TOTAL] = {"a", "b", "c", "l3", "l4", "l5", "l6", "l7", "l8", "l9", "l10", "l11",
                                               "l12", "l13"};
    for (int i = 0; i < LIB_TOTAL; i++)
        s_lib[i] = (pro_library_row_t){.id = ids[i], .name = ids[i], .engine = "claude", .machine = "", .status = "idle",
                                       .age_s = -1};
}

static void page(int offset, int count, uint32_t now)
{
    max_feed_library(&s_feed, &s_lib[offset], count, offset, LIB_TOTAL, now);
}

static int s_off;
static uint32_t s_req;
static bool due(uint32_t now)
{
    s_off = -1;
    return max_feed_library_due(&s_feed, now, &s_off, &s_req);
}

static void test_sweep_full(void)
{
    lib_rows();
    max_feed_init(&s_feed, &s_model);
    CHECK(!due(500));   // no link, no sweep
    fresh();
    const uint32_t t = 10000;
    CHECK(due(t) && s_off == 0 && s_req == 1);   // link-up: at once, from offset 0
    max_feed_library_sent(&s_feed, true, t);
    CHECK(!due(t + 10));   // one request at a time
    page(0, 6, t + 100);
    CHECK(due(t + 100) && s_off == 6 && s_req == 2);
    max_feed_library_sent(&s_feed, true, t + 100);
    page(6, 6, t + 200);
    CHECK(due(t + 200) && s_off == 12 && s_req == 3);
    max_feed_library_sent(&s_feed, true, t + 200);
    page(12, 2, t + 300);   // offset + count reaches total: the sweep ends
    CHECK(!due(t + 300));
    CHECK(!due(t + 29999));
    CHECK(due(t + 30000) && s_off == 0 && s_req == 4);   // every 30 s from the last sweep's start
}

// A row's status goes to an agent the list holds; a row never adds. PM decision 4 read failed and offline as Resting "as
// on the Pro"; the Pro's model now reads the library's failed as Failed (pod_model.c status_failed: a turn that failed
// while the device was unplugged has only this row to say so), and the Max with it. Offline stays Resting.
static void test_sweep_statuses(void)
{
    lib_rows();
    fresh();
    CHECK(due(2000));
    max_feed_library_sent(&s_feed, true, 2000);
    s_lib[0].status = "working";
    s_lib[1].status = "failed";
    s_lib[2].status = "offline";
    s_lib[3].status = "working";   // l3: not in the list
    page(0, 6, 2100);
    CHECK(state("a") == MAX_STATE_WORKING);
    CHECK(state("b") == MAX_STATE_FAILED);
    CHECK(state("c") == MAX_STATE_RESTING);
    CHECK(s_model.agent_count == 3 && !agent("l3"));
    CHECK(s_feed.order_n == 3);
}

// The library knows only live turns: after turn.done its row reads idle, and the daemon pushes that page again each
// second. A Done agent stays Done, a Failed one Failed; a working one the page calls idle rests. A live turn the page
// reports still moves a Done agent on.
static void test_sweep_keeps_done(void)
{
    lib_rows();
    fresh();
    max_feed_turn(&s_feed, "a", "started", "", 0, 2000);
    max_feed_summary(&s_feed, "a", "Did it", "Line one", NULL, false, POD_TIER_SILENT, 3000);
    max_feed_turn(&s_feed, "b", "started", "", 0, 3100);
    max_feed_turn(&s_feed, "c", "started", "", 0, 3200);
    max_feed_turn(&s_feed, "c", "error", "", 0, 3300);
    page(0, 6, 4000);
    CHECK(state("a") == MAX_STATE_DONE);
    CHECK(state("b") == MAX_STATE_RESTING);
    CHECK(state("c") == MAX_STATE_FAILED);
    s_lib[0].status = "working";
    page(0, 6, 5000);
    CHECK(state("a") == MAX_STATE_WORKING);
}

// A page before the list finds no agent to take its status; the list that brings the agent looks it up again at once.
static void test_sweep_new_agent(void)
{
    lib_rows();
    max_feed_init(&s_feed, &s_model);
    max_feed_link(&s_feed, true);
    CHECK(due(1000) && s_off == 0);
    max_feed_library_sent(&s_feed, true, 1000);
    s_lib[0].status = "working";
    page(0, 6, 1100);   // before any list: lost
    static const char *const ids[] = {"a"};
    listed(ids, 1, 1200);
    CHECK(state("a") == MAX_STATE_RESTING);
    CHECK(due(1200) && s_off == 0);
    max_feed_library_sent(&s_feed, true, 1200);
    page(0, 6, 1300);
    CHECK(state("a") == MAX_STATE_WORKING);
    listed(ids, 1, 1400);   // nothing new: the sweep goes on where it was
    CHECK(due(1400) && s_off == 6);
}

static void test_sweep_stall_and_retry(void)
{
    lib_rows();
    fresh();
    const uint32_t t = 5000;
    CHECK(due(t));
    max_feed_library_sent(&s_feed, true, t);
    page(0, 6, t);
    CHECK(due(t) && s_off == 6 && s_req == 2);
    max_feed_library_sent(&s_feed, true, t);
    CHECK(!due(t + 3000));   // nobody answered: asked again after 3 s
    CHECK(due(t + 3001) && s_off == 6 && s_req == 3);
    max_feed_library_sent(&s_feed, false, t + 3001);   // could not go out: tried again after 1 s
    CHECK(!due(t + 3001 + 999));
    CHECK(due(t + 3001 + 1000) && s_off == 6 && s_req == 4);
}

static void test_sweep_no_advance(void)
{
    lib_rows();
    fresh();
    const uint32_t t = 5000;
    CHECK(due(t));
    max_feed_library_sent(&s_feed, true, t);
    page(0, 6, t + 1);
    CHECK(due(t + 1) && s_off == 6);
    max_feed_library_sent(&s_feed, true, t + 1);
    page(6, 6, t + 2);
    CHECK(due(t + 2) && s_off == 12);
    max_feed_library_sent(&s_feed, true, t + 2);
    page(6, 6, t + 3);   // offset 6 again: it does not advance, so the sweep ends
    CHECK(!due(t + 3));
    CHECK(!due(t + 10000));   // ended, not stalled

    CHECK(due(t + 30000) && s_off == 0);
    max_feed_library_sent(&s_feed, true, t + 30000);
    page(0, 0, t + 30001);   // an empty page ends it too
    CHECK(!due(t + 30001));
    CHECK(!due(t + 40000));
}

// Review Focus 4: the 30 s, 3 s and 1 s timers across the uint32 clock's wrap.
static void test_sweep_wrap(void)
{
    lib_rows();
    fresh();
    const uint32_t t = UINT32_MAX - 1000u;
    CHECK(due(t) && s_off == 0);
    max_feed_library_sent(&s_feed, true, t);
    CHECK(!due(t + 3000u));
    CHECK(due(t + 3001u) && s_off == 0);
    max_feed_library_sent(&s_feed, false, t + 3001u);
    CHECK(!due(t + 4000u));
    CHECK(due(t + 4001u) && s_off == 0);
    max_feed_library_sent(&s_feed, true, t + 4001u);
    page(0, 6, t + 4002u);
    CHECK(due(t + 4002u) && s_off == 6);
    max_feed_library_sent(&s_feed, true, t + 4002u);
    page(6, 6, t + 4003u);
    CHECK(due(t + 4003u) && s_off == 12);
    max_feed_library_sent(&s_feed, true, t + 4003u);
    page(12, 2, t + 4004u);
    CHECK(!due(t + 29999u));
    CHECK(due(t + 30000u) && s_off == 0);
}

// Review Focus 4: a drop in the middle of a sweep, a page after it, and the next link.
static void test_sweep_drop(void)
{
    lib_rows();
    fresh();
    const uint32_t t = 5000;
    CHECK(due(t));
    max_feed_library_sent(&s_feed, true, t);
    page(0, 6, t + 1);
    CHECK(due(t + 1) && s_off == 6);
    max_feed_library_sent(&s_feed, true, t + 1);
    max_feed_link(&s_feed, false);
    s_lib[6].status = "working";
    page(6, 6, t + 2);   // after the drop: applies nothing and asks for nothing
    CHECK(s_model.agent_count == 0);
    CHECK(!due(t + 2));
    CHECK(!due(t + 5000));
    CHECK(!due(t + 60000));

    max_feed_link(&s_feed, true);
    CHECK(due(t + 60001) && s_off == 0);
}

// Another computer on a live link: the running sweep is abandoned and a new one starts at offset 0.
static void test_sweep_relink_while_up(void)
{
    lib_rows();
    fresh();
    const uint32_t t = 5000;
    CHECK(due(t));
    max_feed_library_sent(&s_feed, true, t);
    page(0, 6, t + 1);
    CHECK(due(t + 1) && s_off == 6);
    max_feed_library_sent(&s_feed, true, t + 1);
    max_feed_link(&s_feed, true);
    CHECK(due(t + 2) && s_off == 0);
    max_feed_library_sent(&s_feed, true, t + 2);
    page(0, 6, t + 3);   // the new sweep's first page advances
    CHECK(due(t + 3) && s_off == 6);
}

// The same computer back inside the cable's hold: the request the drop lost is asked again at once from offset 0, once,
// and the agents and apps the feed holds stay.
static void test_sweep_relink_same_computer(void)
{
    lib_rows();
    fresh();
    orca_row("orca");
    const uint32_t t = 5000;
    CHECK(due(t));
    max_feed_library_sent(&s_feed, true, t);
    page(0, 6, t + 1);
    CHECK(due(t + 1) && s_off == 6);
    max_feed_library_sent(&s_feed, true, t + 1);   // pending, mid-sweep
    max_feed_relink(&s_feed);
    CHECK(due(t + 2) && s_off == 0);
    max_feed_library_sent(&s_feed, true, t + 2);
    CHECK(!due(t + 3));
    CHECK(!due(t + 2 + 3000));   // not again until answered or stalled
    CHECK(s_model.agent_count == 3 && agent("a") && agent("b") && agent("c"));
    CHECK(s_model.app_count == 1 && !strcmp(s_model.apps[0].id, "orca"));

    // A sweep that ended: the relink asks at once rather than at the next 30 s.
    page(0, 6, t + 4);
    CHECK(due(t + 4) && s_off == 6);
    max_feed_library_sent(&s_feed, true, t + 4);
    page(6, 6, t + 5);
    CHECK(due(t + 5) && s_off == 12);
    max_feed_library_sent(&s_feed, true, t + 5);
    page(12, 2, t + 6);
    CHECK(!due(t + 7));
    max_feed_relink(&s_feed);
    CHECK(due(t + 8) && s_off == 0);
    max_feed_library_sent(&s_feed, true, t + 8);
    CHECK(!due(t + 9));
}

// ---- M2: the agent page, its frozen order, next, Back and who can talk (spec sections 3 and 4) -----------

static max_screen_t screen(void)
{
    max_screen_t sc;
    max_feed_screen(&s_feed, &sc);
    return sc;
}

static const char *step(int dir)
{
    const char *id = max_feed_step(&s_feed, dir);
    return id ? id : "";
}

// Talk up over the shown page, listening.
static void listening(const char *id, uint32_t now)
{
    CHECK(max_talk_start(&s_feed.talk, agent(id), false, now) == MAX_TALK_DO_BEGIN);   // the page's, as max_app.c's
    max_feed_talk_begun(&s_feed, true, now + 10);
    const max_voice_t v = {.open = true};
    CHECK(max_feed_talk_tick(&s_feed, &v, now + 20) == MAX_TALK_DO_NOTHING);
    CHECK(s_feed.talk.phase == MAX_TALK_LISTENING);
}

// The list by need A (needs), B (working), C (done), in the daemon's order a, b, c.
static void abc(void)
{
    fresh();
    max_feed_turn(&s_feed, "c", "started", "", 0, 2000);
    max_feed_turn(&s_feed, "c", "done", "", 0, 2100);
    max_feed_turn(&s_feed, "b", "started", "", 0, 2200);
    max_feed_question(&s_feed, "a", "r1", "Which?");
}

static const char *const s_ab[] = {"a", "b"};
static const char *const s_ac[] = {"a", "c"};

static void test_page_open(void)
{
    abc();
    CHECK(max_feed_open(&s_feed, "b"));
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_AGENT && s_feed.page_open && !strcmp(s_feed.page_agent, "b"));
    // The agent shown alone: no next column (#5442).
    CHECK(sc.cells == 1 && sc.cell[0] == agent("b") && sc.cell_state[0] == MAX_STATE_WORKING);

    abc();
    CHECK(!max_feed_open(&s_feed, "zz"));
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && !s_feed.page_open);
}

// The Overview's order is frozen while the page is open: A's settling moves it behind B by need, but the walk keeps the
// order the page opened on, wrapping both ways.
static void test_page_frozen_order(void)
{
    abc();
    CHECK(max_feed_open(&s_feed, "b"));
    max_feed_question_close(&s_feed, "a", "r1");
    max_feed_turn(&s_feed, "a", "started", "", 0, 3000);
    max_feed_turn(&s_feed, "a", "done", "", 0, 3100);
    const pod_agent_t *list[POD_AGENTS_MAX];
    CHECK(max_feed_list(&s_feed, list, POD_AGENTS_MAX) == 3 && list[0] == agent("b") && list[1] == agent("a"));
    CHECK(!strcmp(step(+1), "c"));
    CHECK(screen().cell[0] == agent("c"));
    CHECK(!strcmp(step(+1), "a"));
    CHECK(!strcmp(step(+1), "b"));
    CHECK(!strcmp(step(-1), "a"));
    CHECK(!strcmp(step(-1), "c"));
    CHECK(!strcmp(step(-1), "b"));
}

// D, listed after the page opened and first by need, is walked after the frozen ones.
static void test_page_arriving(void)
{
    abc();
    CHECK(max_feed_open(&s_feed, "c"));
    static const char *const dabc[] = {"d", "a", "b", "c"};
    listed(dabc, 4, 3000);
    max_feed_question(&s_feed, "d", "r2", "Go?");
    CHECK(screen().cell[0] == agent("c"));
    CHECK(!strcmp(step(+1), "d"));
    CHECK(!strcmp(step(+1), "a"));
}

static void test_page_leaving(void)
{
    // C leaves: the walk skips it.
    abc();
    CHECK(max_feed_open(&s_feed, "b"));
    listed(s_ab, 2, 3000);
    CHECK(!strcmp(step(+1), "a"));
    CHECK(!strcmp(step(+1), "b"));

    // The page's own agent leaves with no talk: the Overview, and the order is dropped.
    abc();
    CHECK(max_feed_open(&s_feed, "b"));
    listed(s_ac, 2, 3000);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW);
    CHECK(!s_feed.page_open && s_feed.frozen_n == 0);
    CHECK(!max_feed_step(&s_feed, +1));
    // A later page freezes the need order of then: e, listed since and asking, comes before c.
    static const char *const ace[] = {"a", "c", "e"};
    listed(ace, 3, 3100);
    max_feed_question(&s_feed, "e", "r2", "Go?");
    CHECK(max_feed_open(&s_feed, "c"));
    CHECK(s_feed.frozen_n == 3);
    CHECK(!strcmp(s_feed.frozen[0], "a") && !strcmp(s_feed.frozen[1], "e") && !strcmp(s_feed.frozen[2], "c"));

    // It leaves while listening: Talk stays until the talk ends, then the Overview.
    abc();
    CHECK(max_feed_open(&s_feed, "b"));
    listening("b", 3000);
    listed(s_ac, 2, 3100);
    CHECK(screen().kind == MAX_SCREEN_TALK);
    CHECK(max_feed_talk_tap(&s_feed, true, false, 3200) == MAX_TALK_DO_CANCEL);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW);
    CHECK(!s_feed.page_open);
}

// A swipe acts on the frame drawn at its touch-down (spec section 6): a page's swipe steps, and once its agent has left
// and the page closed before the lift, turns no Overview page; only the Overview's swipe turns it.
static void test_page_swipe_drawn(void)
{
    seven();
    CHECK(max_feed_open(&s_feed, "d1"));
    CHECK(max_feed_swipe(&s_feed, true, +1) && s_feed.page_open && !strcmp(s_feed.page_agent, "r1"));
    static const char *const no_r1[] = {"d1", "w1", "q1", "f1", "q2", "o1"};
    listed(no_r1, 6, 3000);   // r1 leaves between the touch-down and the lift
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW && !s_feed.page_open);
    CHECK(!max_feed_swipe(&s_feed, true, +1) && s_feed.page == 0);
    CHECK(max_feed_swipe(&s_feed, false, +1) && s_feed.page == 1);
}

static void test_page_one_agent(void)
{
    max_feed_init(&s_feed, &s_model);
    max_feed_link(&s_feed, true);
    static const char *const one[] = {"a"};
    listed(one, 1, 1000);
    CHECK(max_feed_open(&s_feed, "a"));
    CHECK(!max_feed_step(&s_feed, +1) && !max_feed_step(&s_feed, -1));
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_AGENT && sc.cells == 1 && sc.cell[0] == agent("a"));
}

// Back turns the Overview to the page that holds the agent, by need again: d1, fifth when its page opened, is sixth
// once r1 works, still on page 1 (0-based), whose first cell is now w1.
static void test_page_back(void)
{
    seven();
    CHECK(max_feed_open(&s_feed, "d1"));
    max_feed_turn(&s_feed, "r1", "started", "", 0, 3000);
    max_feed_back(&s_feed);
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW);
    CHECK(!s_feed.page_open && s_feed.frozen_n == 0);
    CHECK(s_feed.page == 1 && sc.cells == 3);
    CHECK(sc.cell[0] == agent("w1") && sc.cell[1] == agent("f1") && sc.cell[2] == agent("d1"));
}

static void test_page_link(void)
{
    abc();
    CHECK(max_feed_open(&s_feed, "b"));
    listening("b", 3000);
    max_feed_link(&s_feed, false);
    CHECK(screen().kind == MAX_SCREEN_UNLINKED);
    CHECK(s_feed.talk.phase == MAX_TALK_IDLE && s_feed.talk.talks == 1);
    CHECK(!s_feed.page_open && s_feed.frozen_n == 0);
    max_feed_link(&s_feed, true);
    static const char *const ids[] = {"a", "b", "c"};
    listed(ids, 3, 4000);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW);
    CHECK(s_feed.talk.talks == 1);
}

static const char *why(const char *id) { return max_feed_why_not_talk(&s_feed, agent(id)); }

// The Pro's block_reason, first match wins.
static void test_why_not_talk(void)
{
    max_feed_init(&s_feed, &s_model);
    max_feed_link(&s_feed, true);
    const pro_agent_row_t rows[] = {
        {.id = "plain", .name = "", .engine = "claude", .host = "orca"},
        {.id = "codex", .name = "", .engine = "codex", .host = "codex", .caps_off = POD_CAP_V},
        {.id = "term", .name = "", .engine = "terminal", .host = "orca"},
        {.id = "asks", .name = "", .engine = "claude", .host = "orca"},
        {.id = "both", .name = "", .engine = "codex", .host = "codex", .caps_off = POD_CAP_V},
        {.id = "blank", .name = "", .engine = "claude", .host = "orca"},
    };
    max_feed_agents(&s_feed, rows, 6, false, true, 1000);
    CHECK(why("plain") == NULL);
    CHECK(why("codex") == pod_host_see_it("codex"));
    CHECK(!strcmp(why("term"), "Choose an agent pane."));
    max_feed_question(&s_feed, "asks", "r1", "Which?");   // needs off: an open question
    CHECK(!strcmp(why("asks"), "Answer its question first."));
    max_feed_question(&s_feed, "both", "r2", "Go?");
    CHECK(why("both") == pod_host_see_it("codex"));

    CHECK(max_feed_open(&s_feed, "term"));
    CHECK(screen().why == why("term"));
    max_feed_back(&s_feed);

    // Needs on: who asks is the model's. A wait row asks; a question with no words, open but asking nothing, does not.
    max_feed_question(&s_feed, "blank", "r3", "");
    max_feed_needs_on(&s_feed, true, false, false);
    ht_need_t row = {.kind = HT_NEED_WAIT};
    strcpy(row.id, "n1");
    strcpy(row.agent, "plain");
    strcpy(row.text, "Allow this?");
    max_feed_needs(&s_feed, &row, 1, 2000);
    CHECK(!strcmp(why("plain"), "Answer its question first."));
    CHECK(why("blank") == NULL);

    const pod_agent_t *a = agent("plain");
    max_feed_link(&s_feed, false);
    CHECK(!strcmp(max_feed_why_not_talk(&s_feed, a), "Not connected"));
}

static void test_page_talk(void)
{
    abc();
    CHECK(max_feed_open(&s_feed, "b"));
    CHECK(max_talk_start(&s_feed.talk, agent("b"), false, 3000) == MAX_TALK_DO_BEGIN);
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_TALK && sc.talk == &s_feed.talk);
    // Talk takes no page or step.
    CHECK(!max_feed_open(&s_feed, "a") && !strcmp(s_feed.page_agent, "b"));
    CHECK(!max_feed_step(&s_feed, +1) && !strcmp(s_feed.page_agent, "b"));
}

// ---- M4: the recap's scroll (frame 07) --------------------------------------------------------------------

// a, b and c listed, a's turn done with a recap, and a's page open.
static void recap_open(void)
{
    fresh();
    max_feed_turn(&s_feed, "a", "started", "", 0, 2000);
    max_feed_summary(&s_feed, "a", "", "One. Two. Three. Four. Five. Six. Seven. Eight. Nine. Ten.", NULL, false, POD_TIER_SILENT, 3000);
    CHECK(max_feed_open(&s_feed, "a"));
    CHECK(screen().kind == MAX_SCREEN_AGENT && screen().recap_scroll == 0);
}

// The scroll moves in whole rows of 54 px from where the drag began, held to 0..rows - 5 (five in the box, #5975), on
// the page's own agent.
static void test_recap_drag(void)
{
    recap_open();
    CHECK(!max_feed_recap_drag(&s_feed, "b", true, 108, 10));
    CHECK(screen().recap_scroll == 0);
    CHECK(max_feed_recap_drag(&s_feed, "a", true, 108, 10));
    CHECK(screen().recap_scroll == 2);
    CHECK(!max_feed_recap_drag(&s_feed, "a", false, 161, 10));   // still two rows from the start
    CHECK(max_feed_recap_drag(&s_feed, "a", false, 162, 10));
    CHECK(screen().recap_scroll == 3);
    CHECK(max_feed_recap_drag(&s_feed, "a", false, 54 * 20, 10));
    CHECK(screen().recap_scroll == 5);
    CHECK(max_feed_recap_drag(&s_feed, "a", true, -162, 10));   // a new drag starts from 5
    CHECK(screen().recap_scroll == 2);
    CHECK(max_feed_recap_drag(&s_feed, "a", false, -999, 10));
    CHECK(screen().recap_scroll == 0);
    CHECK(!max_feed_recap_drag(&s_feed, "a", true, 108, 5));   // five rows fit: nothing to scroll
    CHECK(screen().recap_scroll == 0);
    CHECK(max_feed_recap_drag(&s_feed, "a", true, 108, 6));    // a sixth scrolls one
    CHECK(screen().recap_scroll == 1);
}

// a's page scrolled two rows down.
static void recap_scrolled(void)
{
    recap_open();
    CHECK(max_feed_recap_drag(&s_feed, "a", true, 108, 10));
    CHECK(screen().recap_scroll == 2);
}

// The page turns to Failed, or to Resting, with the same recap: the box stays where it was, a drag under way goes on
// from there, and the next one starts there (#5975).
static void test_recap_scroll_survives_a_settled_turn(void)
{
    recap_scrolled();
    max_feed_turn(&s_feed, "a", "error", "", 0, 4000);
    CHECK(screen().cell_state[0] == MAX_STATE_FAILED && screen().recap_scroll == 2);
    CHECK(max_feed_recap_drag(&s_feed, "a", false, 162, 10));
    CHECK(screen().recap_scroll == 3);

    // Done to Resting: a question asked and answered since, then the library's idle row.
    recap_scrolled();
    max_feed_question(&s_feed, "a", "q1", "Ship it?");
    CHECK(screen().cell_state[0] == MAX_STATE_NEEDS);
    max_feed_question_close(&s_feed, "a", "q1");
    const pro_library_row_t idle = {.id = "a", .name = "a", .engine = "claude", .machine = "", .status = "idle"};
    max_feed_library(&s_feed, &idle, 1, 0, 1, 5000);
    CHECK(screen().cell_state[0] == MAX_STATE_RESTING && screen().recap_scroll == 2);
    CHECK(max_feed_recap_drag(&s_feed, "a", true, 54, 10));
    CHECK(screen().recap_scroll == 3);
}

// A new recap, a new turn or another page starts the box at its top.
static void test_recap_scroll_resets(void)
{
    recap_scrolled();
    max_feed_summary(&s_feed, "a", "", "Another recap.", NULL, false, POD_TIER_SILENT, 4000);
    CHECK(screen().recap_scroll == 0);

    recap_scrolled();
    max_feed_turn(&s_feed, "a", "started", "", 0, 4000);
    CHECK(screen().recap_scroll == 0);

    recap_scrolled();
    CHECK(!strcmp(step(+1), "b"));
    CHECK(screen().recap_scroll == 0);

    recap_scrolled();
    max_feed_back(&s_feed);
    CHECK(max_feed_open(&s_feed, "a"));
    CHECK(screen().recap_scroll == 0);
}

// ---- M3: the Needs you card through pod_card.c (spec Part (b)); each case is named after the Pro case it ports --

static ht_need_t need_(const char *id, const char *agent, uint8_t kind, uint8_t act, bool take)
{
    ht_need_t r;
    memset(&r, 0, sizeof r);
    strcpy(r.id, id);
    strcpy(r.agent, agent);
    strcpy(r.name, "Beta");
    strcpy(r.engine, "codex");
    strcpy(r.text, "Ship it?");
    r.kind = kind;
    r.act = act;
    r.take = take;
    return r;
}

static const char *const s_a1_a4[] = {"a1", "a2", "a3", "a4"};

// A linked feed listing a1-a4 with needs and whole texts on, nobody has touched. As test_pod_card.c: C1 and C3 may
// take the screen; C2 waits in Notices.
static ht_need_t C1, C2, C3;
static void needs_fresh(void)
{
    max_feed_init(&s_feed, &s_model);
    max_feed_link(&s_feed, true);
    listed(s_a1_a4, 4, 1000);
    max_feed_needs_on(&s_feed, true, true, false);
    C1 = need_("c1", "a2", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, true);
    C2 = need_("c2", "a3", HT_NEED_CARD, HT_NEED_VOICE, false);
    C3 = need_("c3", "a4", HT_NEED_CARD, HT_NEED_VOICE, true);
}

static bool feed(int n, const ht_need_t *rows, uint32_t t) { return max_feed_needs(&s_feed, rows, n, t); }
static bool tick(uint32_t t) { return max_feed_card_tick(&s_feed, t); }
static bool card_up(void) { return screen().kind == MAX_SCREEN_CARD; }
static const char *page_id(void)
{
    const ht_need_t *p = ht_needs_page(&s_model.needs);
    return p ? p->id : "";
}
// The card's tap at its lift, as max_app.c makes it.
static pod_out_t s_out;
static bool act(pod_action_t a, const char *row, uint32_t t) { return max_feed_card_act(&s_feed, a, row, t, &s_out); }
static char s_asked[2][16];
static int asks(uint32_t t) { return max_feed_text_asks(&s_feed, t, s_asked); }
static bool no_slots(void) { return !s_model.texts.slot[0].id[0] && !s_model.texts.slot[1].id[0]; }
// The whole text landed for that id, or NULL.
static const char *held_text(const char *id)
{
    for (int i = 0; i < 2; i++) {
        const ht_need_text_t *s = &s_model.texts.slot[i];
        if (s->held && !strcmp(s->id, id)) return s->text;
    }
    return NULL;
}

// The Pro's card and the view lay the letter out alike: the Max's 48 px lines in a 7-line window, 6 under a line
// (#5480: one more than #5458's six, in the column the smaller buttons leave).
static void test_card_letter_geometry(void)
{
    CHECK(HT_NEEDS_PITCH == 48 && HT_NEEDS_WINDOW == 336 && HT_NEEDS_WINDOW_LINE == 288);
    CHECK(ht_needs_scroll_end(10, HT_NEEDS_WINDOW) == 144);
}

// take_and_guards: a row takes the glass at the tick once the quiet after the last touch ends; a finger and Talk hold it.
static void test_card_take_and_guards(void)
{
    needs_fresh();
    max_feed_touch(&s_feed, true, 1000);
    max_feed_touch(&s_feed, false, 1000);
    CHECK(!feed(1, (ht_need_t[]){C1}, 1500) && !card_up());   // the frame alone opens nothing
    CHECK(!tick(2999) && !card_up());                          // the last touch 1999 ms old
    CHECK(max_feed_edge(&s_feed, 2999) == 1);
    const uint32_t rev = s_model.revision;
    CHECK(tick(3000) && s_model.revision != rev);   // max_app.c draws when the revision moves
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_CARD && sc.model == &s_model && sc.talk == &s_feed.talk);
    CHECK(!strcmp(page_id(), "c1") && s_model.needs.row[0].state == HT_NEED_OPENED && s_model.needs.by_itself);
    CHECK(!tick(3100));                                        // once
    // A finger down holds it, until the quiet after its lift ends.
    needs_fresh();
    max_feed_touch(&s_feed, true, 1000);
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(!tick(5000) && screen().kind == MAX_SCREEN_OVERVIEW);
    max_feed_touch(&s_feed, false, 5000);
    CHECK(!tick(6999) && !card_up());
    CHECK(tick(7000) && card_up());
    // So does Talk, listening: Talk keeps the glass, and the card takes it once the talk ends.
    needs_fresh();
    listening("a1", 1000);
    feed(1, (ht_need_t[]){C1}, 1100);
    CHECK(!tick(5000) && screen().kind == MAX_SCREEN_TALK);
    CHECK(max_feed_talk_tap(&s_feed, true, false, 5100) == MAX_TALK_DO_CANCEL);
    CHECK(tick(5200) && card_up() && !strcmp(page_id(), "c1"));
    // And a voice still on its way: a begin not yet returned (a Reply's, after needs off took its Talk down), or a
    // card's Reply (its row gone under it: the card stays the Reply's).
    for (int g = 0; g < 2; g++) {
        needs_fresh();
        feed(1, (ht_need_t[]){C3}, 1000);
        CHECK(tick(1000) && card_up());
        CHECK(max_feed_reply(&s_feed, "c3", false, 1700) == MAX_TALK_DO_BEGIN);
        if (g == 0) {
            max_feed_needs_on(&s_feed, false, false, false);
            max_feed_needs_on(&s_feed, true, true, false);
            CHECK(s_feed.talk.phase == MAX_TALK_IDLE && s_feed.talk.begin_pending && !s_feed.card.replying);
        } else {
            max_feed_talk_begun(&s_feed, true, 1710);
            const max_voice_t v = {.open = true};
            CHECK(max_feed_talk_tick(&s_feed, &v, 1720) == MAX_TALK_DO_NOTHING);
            CHECK(s_feed.talk.phase == MAX_TALK_LISTENING && s_feed.card.replying);
        }
        feed(1, (ht_need_t[]){C1}, 1800);
        CHECK(!tick(5000) && s_model.needs.row[0].state != HT_NEED_OPENED);
        CHECK(screen().kind == (g == 0 ? MAX_SCREEN_OVERVIEW : MAX_SCREEN_TALK));
        if (g == 0) max_feed_talk_begun(&s_feed, true, 5050);   // the voice it opens is the next step's orphan
        else CHECK(max_feed_talk_tap(&s_feed, true, false, 5050) == MAX_TALK_DO_CANCEL);
        CHECK(tick(5100) && card_up() && !strcmp(page_id(), "c1"));
    }
}

static void test_card_ring_returns_true(void)
{
    needs_fresh();
    ht_need_t r = C1;
    r.ring = true;
    CHECK(max_feed_needs(&s_feed, &r, 1, 1000));
    CHECK(!max_feed_needs(&s_feed, &C1, 1, 2000));
}

// row_gone_closes: a row that may take the screen stands in the place of the page's; with none, the card closes to the
// agent's page it covered.
static void test_card_row_gone_closes(void)
{
    needs_fresh();
    CHECK(max_feed_open(&s_feed, "a2"));
    feed(2, (ht_need_t[]){C1, C3}, 1000);
    CHECK(tick(1000) && card_up() && !strcmp(page_id(), "c1"));
    feed(1, (ht_need_t[]){C3}, 2000);
    CHECK(card_up() && !strcmp(page_id(), "c3"));
    feed(0, NULL, 3000);
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_AGENT && sc.cell[0] == agent("a2"));
}

// #5508: a needs row and a whole text keep the daemon's cut "…", as the Pro's card does (#5498), not the recap line's
// " +", a whole text at its full 959 B too. (A cut inside a letter: test_card_text_959_bytes.)
static bool ends_with(const char *s, const char *tail)
{
    const size_t n = strlen(s), m = strlen(tail);
    return n >= m && !strcmp(s + n - m, tail);
}
static void test_card_keeps_the_cut_ellipsis(void)
{
    needs_fresh();
    ht_need_t row = C1;
    // "Chọn cách nào · Gợi ý: giữ…", the daemon's line cut at a whole letter
    snprintf(row.text, sizeof row.text, "%s", "Ch\xe1\xbb\x8dn c\xc3\xa1" "ch n\xc3\xa0o \xc2\xb7 G\xe1\xbb\xa3i \xc3\xbd: gi\xe1\xbb\xaf\xe2\x80\xa6");
    feed(1, &row, 1000);
    CHECK(ends_with(s_model.needs.row[0].text, "gi\xe1\xbb\xaf\xe2\x80\xa6") && !strstr(s_model.needs.row[0].text, " +"));
    CHECK(tick(3000) && asks(3000) >= 1);
    static char whole[HT_NEEDS_TEXT_BYTES];
    memcpy(whole, "\xc3\xa1", 2);   // "á", then "ữ" to the cap: 2 + 318 x 3 + the "…" = 959 B
    size_t len = 2;
    for (int i = 0; i < 318; i++, len += 3) memcpy(whole + len, "\xe1\xbb\xaf", 3);
    memcpy(whole + len, "\xe2\x80\xa6", 3);
    whole[len + 3] = 0;
    CHECK(strlen(whole) == 959);
    max_feed_needs_text(&s_feed, "c1", whole);
    const char *held = held_text("c1");
    CHECK(held && !strcmp(held, whole));   // every byte kept, and its "…"
}

// needs_off, welcome_without_needs: the card, the rows and the texts go, and a late frame brings none back.
static void test_card_needs_off(void)
{
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C2}, 1000);
    CHECK(tick(1000) && asks(1000) == 2);
    max_feed_needs_text(&s_feed, "c1", "The whole text.");
    CHECK(held_text("c1"));
    const uint32_t rev = s_model.revision;
    max_feed_needs_on(&s_feed, false, false, false);
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && sc.waiting == 0 && s_model.needs.count == 0 && no_slots());
    CHECK(s_model.revision != rev && !s_feed.card.up);
    ht_need_t r = C1;
    r.ring = true;
    CHECK(!feed(1, &r, 2000));
    CHECK(!tick(2000) && !tick(9000));
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && sc.waiting == 0 && s_model.needs.count == 0);
}

// link_down_forgets_rows, link_down_closes_the_card: the drop forgets the rows and texts and closes the card, and a finger
// on it reaches nothing. The link back shows no card.
static void test_card_link_down_forgets_rows(void)
{
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C2}, 1000);
    CHECK(tick(1000) && asks(1000) == 2);
    max_feed_needs_text(&s_feed, "c1", "The whole text.");
    max_feed_touch(&s_feed, true, 1800);   // on the card, past its dead time
    CHECK(!s_feed.dropped);
    const uint32_t rev = s_model.revision;
    max_feed_link(&s_feed, false);
    CHECK(screen().kind == MAX_SCREEN_UNLINKED && s_model.needs.count == 0 && no_slots() && !s_feed.card.up);
    CHECK(s_feed.dropped && s_model.revision != rev);
    CHECK(asks(1900) == 0 && asks(5000) == 0);
    max_feed_touch(&s_feed, false, 1900);
    max_feed_needs_on(&s_feed, true, true, false);   // the next welcome, before the link
    max_feed_link(&s_feed, true);
    listed(s_a1_a4, 4, 6000);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW && !tick(9000) && !card_up());
}

// rows_resent_after_relink_are_quiet: the daemon's resync sends the rows that stood before its greeting with no ring and
// no take; they wait. A row new since the greeting still rings and takes.
static void test_card_relink_rows_quiet(void)
{
    needs_fresh();
    ht_need_t r = C1;
    r.ring = true;
    CHECK(feed(1, &r, 1000) && tick(1000));
    max_feed_link(&s_feed, false);
    max_feed_needs_on(&s_feed, true, true, false);
    max_feed_link(&s_feed, true);
    listed(s_a1_a4, 4, 2000);
    r.ring = r.take = false;
    CHECK(!feed(1, &r, 2000) && s_model.needs.count == 1);
    for (uint32_t t = 2000; t <= 12000; t += 500) CHECK(!tick(t) && !card_up());
    ht_need_t c3 = C3;
    c3.ring = true;
    CHECK(feed(2, (ht_need_t[]){c3, r}, 13000) && tick(13000) && card_up() && !strcmp(page_id(), "c3"));
}

// text_asks_sent: the page's whole text and the next card's are asked at the take; a second later, the one retry of a
// text still not here, and no more.
static void test_card_text_asks(void)
{
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C2}, 1000);
    CHECK(asks(1000) == 0);   // no card up: nothing asked
    CHECK(tick(1000));
    CHECK(asks(1000) == 2 && !strcmp(s_asked[0], "c1") && !strcmp(s_asked[1], "c2"));
    CHECK(asks(1000) == 0);
    max_feed_needs_text(&s_feed, "c1", "The whole text.");
    CHECK(asks(1999) == 0);
    CHECK(asks(2000) == 1 && !strcmp(s_asked[0], "c2"));   // the landed one is not asked again
    CHECK(asks(5000) == 0);
}

// text_cleaned: a whole text is cleaned as a row's line is, and lands with a redraw; one nobody asked for is dropped.
static void test_card_text_cleaned(void)
{
    needs_fresh();
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(tick(1000) && asks(1000) == 1);
    uint32_t rev = s_model.revision;
    max_feed_needs_text(&s_feed, "c1", "  a \n  b ");
    CHECK(held_text("c1") && !strcmp(held_text("c1"), "a b") && s_model.revision != rev);
    rev = s_model.revision;
    max_feed_needs_text(&s_feed, "zz", "Not asked.");
    CHECK(!held_text("zz") && s_model.revision == rev);
}

// Decision 12: a whole text keeps the daemon's 959 bytes, here Vietnamese with 2- and 3-byte letters; a longer one is
// cut before the character that would pass them, never inside it.
static void vietnamese(char *out, size_t prefix, size_t bytes)
{
    static const char word[] = "Ti\xe1\xba\xbfng Vi\xe1\xbb\x87t c\xc3\xb3 d\xe1\xba\xa5u. ";   // "Tiếng Việt có dấu. "
    size_t n = 0;
    while (n < prefix) out[n++] = 'a';
    while (n + sizeof word - 1 <= bytes) {
        memcpy(out + n, word, sizeof word - 1);
        n += sizeof word - 1;
    }
    while (n < bytes) out[n++] = 'x';
    out[n] = 0;
}

static void test_card_text_959_bytes(void)
{
    static char text[1200];
    needs_fresh();
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(tick(1000) && asks(1000) == 1);
    vietnamese(text, 0, 959);
    CHECK(strlen(text) == 959);
    max_feed_needs_text(&s_feed, "c1", text);
    CHECK(held_text("c1") && !strcmp(held_text("c1"), text));

    needs_fresh();
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(tick(1000) && asks(1000) == 1);
    vietnamese(text, 1, 1100);   // its 959th byte is the first of a letter's three
    CHECK(strlen(text) == 1100 && (text[957] & 0xc0) == 0xc0 && (text[959] & 0xc0) == 0x80);
    max_feed_needs_text(&s_feed, "c1", text);
    const char *held = held_text("c1");
    CHECK(held && strlen(held) == 957 && !strncmp(held, text, 957));
}

// clock_tick's: a Clarify's 80 s end at the tick before the take, its row says so, and the glass changed.
static void test_card_clarify_unanswered(void)
{
    needs_fresh();
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(tick(1000));
    CHECK(ht_needs_send(&s_model.needs, "c1", HT_NEED_CLARIFY, "c-1", 2000));
    const uint32_t rev = s_model.revision;
    CHECK(!tick(2000 + HT_NEEDS_CLARIFY_MS - 1) && s_model.revision == rev && !strcmp(s_model.needs.sending, "c1"));
    CHECK(tick(2000 + HT_NEEDS_CLARIFY_MS) && s_model.revision != rev && !s_model.needs.sending[0]);
    CHECK(!strcmp(s_model.needs.line_id, "c1") && !strcmp(s_model.needs.line, "No answer. Check your computer."));
}

// A card that came by itself takes no touch for 700 ms: a contact that begins on it then reaches nothing.
static void test_card_dead_time(void)
{
    needs_fresh();
    const uint32_t t = 5000;
    feed(1, (ht_need_t[]){C1}, t);
    CHECK(tick(t));
    CHECK(max_feed_edge(&s_feed, t + 500) == 200);   // the dead time's end
    max_feed_touch(&s_feed, true, t + 699);
    CHECK(s_feed.dropped);
    max_feed_touch(&s_feed, false, t + 699);
    max_feed_touch(&s_feed, true, t + 700);
    CHECK(!s_feed.dropped);
    // Closed within it, the card holds no touch back from what is under it.
    needs_fresh();
    feed(1, (ht_need_t[]){C1}, t);
    CHECK(tick(t));
    feed(0, NULL, t + 100);
    max_feed_touch(&s_feed, true, t + 200);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW && !s_feed.dropped);
}

// row_replaced_cancels_contact: another row's page in the place of the one under the finger, or a frame that closes the
// card, ends the contact.
static void test_card_drop_on_row_change(void)
{
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C3}, 1000);
    CHECK(tick(1000));
    max_feed_touch(&s_feed, true, 2000);
    feed(2, (ht_need_t[]){C1, C3}, 2020);   // the same page: the contact goes on
    CHECK(!s_feed.dropped);
    feed(1, (ht_need_t[]){C3}, 2050);       // another row in its place
    CHECK(card_up() && !strcmp(page_id(), "c3") && s_feed.dropped);
    max_feed_touch(&s_feed, false, 2100);
    max_feed_touch(&s_feed, true, 3000);
    CHECK(!s_feed.dropped);
    feed(0, NULL, 3050);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW && s_feed.dropped);
}

// The page closes by itself when its agent leaves the list: the glass moved, so a Clarify's answer moves nothing from it.
static void test_card_page_closes_by_itself(void)
{
    needs_fresh();
    CHECK(max_feed_open(&s_feed, "a2"));
    s_feed.card.clarify_shut = true;
    CHECK(screen().kind == MAX_SCREEN_AGENT && s_feed.card.clarify_shut);   // still there: nothing moved
    static const char *const no_a2[] = {"a1", "a3", "a4"};
    listed(no_a2, 3, 2000);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW && !s_feed.page_open && !s_feed.card.clarify_shut);
}

// Every DOWN, as pod_ui_touch's: the person is driving, so a Clarify's answer moves nothing from under them.
static void test_card_down_clears_clarify_shut(void)
{
    needs_fresh();
    s_feed.card.clarify_shut = true;
    max_feed_touch(&s_feed, false, 1000);   // a lift alone leaves it
    CHECK(s_feed.card.clarify_shut);
    max_feed_touch(&s_feed, true, 1100);
    CHECK(!s_feed.card.clarify_shut && s_feed.finger && s_feed.touched && s_feed.last_touch_ms == 1100);
}

// The bell's count is the rows held that wait on the person and are not on the glass, on the Overview and No agents yet.
static void test_card_waiting_count(void)
{
    needs_fresh();
    feed(3, (ht_need_t[]){C1, C2, C3}, 1000);   // no tick: none shown
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && sc.waiting == 3 && sc.waiting == ht_needs_waiting(&s_model.needs, NULL));
    const ht_need_t p = need_("p1", "a1", HT_NEED_CARD, 0, false);   // no button and nowhere to answer: it proceeds
    CHECK(ht_need_proceeds(&p));
    feed(4, (ht_need_t[]){p, C1, C2, C3}, 1100);
    sc = screen();
    CHECK(sc.waiting == 3 && sc.waiting == ht_needs_waiting(&s_model.needs, NULL));
    listed(NULL, 0, 1200);
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_EMPTY && sc.waiting == 3);
    listed(s_a1_a4, 4, 1300);
    CHECK(max_feed_open(&s_feed, "a2"));
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_AGENT && sc.waiting == 0);
    // Rows held while Not connected shows: no bell there.
    max_feed_init(&s_feed, &s_model);
    max_feed_needs_on(&s_feed, true, true, false);
    feed(1, (ht_need_t[]){C1}, 1000);
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_UNLINKED && s_model.needs.count == 1 && sc.waiting == 0);
}

// ---- M3: the toast, the bell, the chime and a needing cell's card (decisions 6, 11 and 14) ----------------------

static ht_need_t rung(ht_need_t r)
{
    r.ring = true;
    return r;
}
static const char *toast_id(void)
{
    const max_screen_t sc = screen();
    return sc.toast ? sc.toast->id : "";
}

// A ring that may take the glass, held back by a finger: the toast shows until the quiet after the lift ends and the
// card takes the glass.
static void test_toast_under_finger(void)
{
    needs_fresh();
    max_feed_touch(&s_feed, true, 1000);
    CHECK(feed(1, (ht_need_t[]){rung(C1)}, 1100));
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && sc.toast && !strcmp(sc.toast->id, "c1"));
    CHECK(!tick(1100) && !strcmp(toast_id(), "c1"));
    max_feed_touch(&s_feed, false, 3000);
    CHECK(!tick(4999) && !strcmp(toast_id(), "c1"));
    CHECK(tick(5000));
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_CARD && !sc.toast && !strcmp(page_id(), "c1"));
}

// Review Focus 1: the toast goes in the frame the card takes the glass, and once its card was shown it never draws again.
static void test_toast_until_take(void)
{
    needs_fresh();
    const uint32_t t = 1000;
    max_feed_touch(&s_feed, true, t);
    max_feed_touch(&s_feed, false, t);
    CHECK(feed(1, (ht_need_t[]){rung(C1)}, t + 1500));
    CHECK(!strcmp(toast_id(), "c1") && screen().kind == MAX_SCREEN_OVERVIEW);
    CHECK(!tick(t + 1999) && !strcmp(toast_id(), "c1"));
    CHECK(tick(t + 2000));
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_CARD && !sc.toast);
    CHECK(act(POD_A_NEED_ASIDE, "c1", t + 2700));   // set aside inside the toast's 5 s
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && !sc.toast);
}

// The open mic holds the card back: the toast shows over Talk for its 5 s, and the feed's edge wakes the glass at its end.
static void test_toast_while_talking(void)
{
    needs_fresh();
    listening("a1", 1000);
    CHECK(feed(1, (ht_need_t[]){rung(C1)}, 1100));
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_TALK && sc.toast && !strcmp(sc.toast->id, "c1"));
    const uint32_t end = s_feed.toast_ms + POD_TOAST_MS;
    CHECK(max_feed_edge(&s_feed, 1100) <= end - 1100);
    CHECK(max_feed_edge(&s_feed, end - 1) == 1);
    CHECK(!tick(end - 1) && !strcmp(toast_id(), "c1"));
    const uint32_t rev = s_model.revision;
    CHECK(tick(end) && s_model.revision != rev);
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_TALK && !sc.toast);
    CHECK(max_feed_edge(&s_feed, end) == UINT32_MAX);
}

// Nothing in the way: the card takes the glass with no toast.
static void test_no_toast_when_idle(void)
{
    needs_fresh();
    CHECK(feed(1, (ht_need_t[]){rung(C1)}, 1000));
    CHECK(!screen().toast);
    CHECK(tick(1000));
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_CARD && !sc.toast);
}

// no_toast_over_card: a ring while the card is up adds nothing to it, and nothing once it closes.
static void test_no_toast_over_card(void)
{
    needs_fresh();
    feed(1, (ht_need_t[]){C1}, 1000);
    CHECK(tick(1000) && card_up());
    max_feed_touch(&s_feed, true, 2000);
    CHECK(feed(2, (ht_need_t[]){C1, rung(C3)}, 2100));
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_CARD && !sc.toast && !s_feed.toast[0]);
    max_feed_touch(&s_feed, false, 2200);
    CHECK(act(POD_A_NEED_ASIDE, "c1", 2300));
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && !sc.toast);
}

// A ring that may not take the glass gets the chime and the bell's count only.
static void test_no_toast_without_take(void)
{
    needs_fresh();
    max_feed_touch(&s_feed, true, 1000);
    CHECK(feed(1, (ht_need_t[]){rung(C2)}, 1100));
    const max_screen_t sc = screen();
    CHECK(!sc.toast && sc.waiting == 1);
}

// Review Focus 1: a toast whose row went draws nothing, and its tap opens nothing.
static void test_toast_row_gone(void)
{
    needs_fresh();
    max_feed_touch(&s_feed, true, 1000);
    CHECK(feed(1, (ht_need_t[]){rung(C1)}, 1100) && !strcmp(toast_id(), "c1"));
    feed(1, (ht_need_t[]){C3}, 1200);
    CHECK(!screen().toast);
    const uint32_t rev = s_model.revision;
    CHECK(!max_feed_toast_open(&s_feed, "c1", 1300));
    CHECK(s_model.revision == rev && !s_feed.card.up && screen().kind == MAX_SCREEN_OVERVIEW);
}

// A tap on the toast opens its card, by the person.
static void test_toast_open(void)
{
    needs_fresh();
    max_feed_touch(&s_feed, true, 1000);
    CHECK(feed(1, (ht_need_t[]){rung(C1)}, 1100) && !strcmp(toast_id(), "c1"));
    CHECK(max_feed_toast_open(&s_feed, "c1", 1200));
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_CARD && !sc.toast && !s_feed.toast[0] && !strcmp(page_id(), "c1"));
    CHECK(s_model.needs.row[0].state == HT_NEED_OPENED && !s_model.needs.by_itself);
}

// Decision 6: the bell opens the newest waiting card; one set aside waits again, and the bell opens it again.
static void test_bell_opens_the_newest(void)
{
    needs_fresh();
    feed(3, (ht_need_t[]){C1, C2, C3}, 1000);
    CHECK(screen().waiting == 3);
    const uint32_t t = 2000;
    CHECK(max_feed_bell(&s_feed, t));
    CHECK(card_up() && !strcmp(page_id(), "c1") && !s_model.needs.by_itself);
    CHECK(act(POD_A_NEED_ASIDE, "c1", t + 700));
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && sc.waiting == 3);
    CHECK(max_feed_bell(&s_feed, t + 800) && card_up() && !strcmp(page_id(), "c1"));
}

static void test_bell_none(void)
{
    needs_fresh();
    const uint32_t rev = s_model.revision;
    CHECK(!max_feed_bell(&s_feed, 1000));
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW && s_model.revision == rev);
    // A row that proceeds waits on nobody: no card for the bell either.
    feed(1, (ht_need_t[]){need_("p1", "a1", HT_NEED_CARD, 0, false)}, 1100);
    CHECK(!max_feed_bell(&s_feed, 1200) && !card_up());
}

// rows_ring_beep_wake: one chime per POD_BEEP_COALESCE_MS, muted or not (Sound off is max_app.c's, after the lock);
// updating and no ring do not count.
static void test_chime(void)
{
    needs_fresh();
    const bool rang = feed(1, (ht_need_t[]){rung(C1)}, 0);
    CHECK(rang && max_feed_chime(&s_feed, rang, false, false, 0));
    CHECK(!max_feed_chime(&s_feed, true, false, false, 10000));
    CHECK(max_feed_chime(&s_feed, true, false, false, 31000));
    CHECK(max_feed_chime(&s_feed, true, false, false, 62000));     // due: the app plays it, or not with Sound off
    CHECK(!max_feed_chime(&s_feed, true, false, false, 70000));    // coalesced from 62 s
    CHECK(!max_feed_chime(&s_feed, true, true, false, 100000));    // updating: nothing recorded
    CHECK(!max_feed_chime(&s_feed, false, false, false, 100000));  // no ring: nothing recorded
    CHECK(max_feed_chime(&s_feed, true, false, false, 100000));
}

// pro_app.c leave(): no chime while this boot runs a new image not confirmed yet (#4851), the ring still counting as
// one, as a muted one does.
static void test_chime_unconfirmed(void)
{
    needs_fresh();
    const bool rang = feed(1, (ht_need_t[]){rung(C1)}, 0);
    CHECK(rang && !max_feed_chime(&s_feed, rang, false, true, 0));
    CHECK(!max_feed_chime(&s_feed, true, false, false, 10000));   // coalesced from 0 s
    CHECK(max_feed_chime(&s_feed, true, false, false, 31000));    // confirmed: chimes again
}

// Review Focus 4: needs off ends the toast and the bell's count, and a ring then rings nothing; neither the toast nor a
// chime comes back with the rows. A link drop ends the toast too.
static void test_needs_off_no_toast_no_bell_no_chime(void)
{
    needs_fresh();
    max_feed_touch(&s_feed, true, 1000);
    CHECK(feed(1, (ht_need_t[]){rung(C1)}, 1100) && !strcmp(toast_id(), "c1"));
    max_feed_needs_on(&s_feed, false, false, false);
    max_screen_t sc = screen();
    CHECK(!sc.toast && sc.waiting == 0);
    const bool rang = feed(1, (ht_need_t[]){rung(C1)}, 1200);
    CHECK(!rang && !max_feed_chime(&s_feed, rang, false, false, 1200));
    max_feed_needs_on(&s_feed, true, true, false);
    feed(1, (ht_need_t[]){C1}, 1300);   // the rows again, with no ring
    CHECK(!screen().toast);
    // The link drops under the toast; the resync's rows come back with none.
    needs_fresh();
    max_feed_touch(&s_feed, true, 1000);
    CHECK(feed(1, (ht_need_t[]){rung(C1)}, 1100) && !strcmp(toast_id(), "c1"));
    max_feed_link(&s_feed, false);
    max_feed_needs_on(&s_feed, true, true, false);
    max_feed_link(&s_feed, true);
    listed(s_a1_a4, 4, 1200);
    feed(1, (ht_need_t[]){C1}, 1300);
    CHECK(!screen().toast);
}

// Decision 11's rows: a2 asks through a wait row w1 and has a newer card c1; a3 asks by its stored question alone; a4
// by its stored question with the card c3; a1 works, with a card c4 of its own.
static ht_need_t W1, C4;
static void cells_fresh(void)
{
    needs_fresh();
    W1 = need_("w1", "a2", HT_NEED_WAIT, 0, false);
    strcpy(W1.where, "Cursor");
    C4 = need_("c4", "a1", HT_NEED_CARD, HT_NEED_VOICE, false);
    max_feed_turn(&s_feed, "a1", "started", "", 0, 1000);
    max_feed_question(&s_feed, "a3", "r3", "Which one?");
    max_feed_question(&s_feed, "a4", "r4", "Merge?");
    feed(4, (ht_need_t[]){C1, W1, C3, C4}, 1000);
}

static const char *cell_need_id(const max_screen_t *sc, int k)
{
    return sc->cell_need[k] ? sc->cell_need[k]->id : "";
}

// Decision 11: a cell that needs you opens the row its detail shows, else its agent's newest row that waits on the person.
static void test_cell_need_row(void)
{
    cells_fresh();
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && sc.cells == 3);
    CHECK(sc.cell[0] == agent("a2") && sc.cell[1] == agent("a3") && sc.cell[2] == agent("a4"));
    CHECK(sc.cell_state[0] == MAX_STATE_NEEDS && sc.cell_state[1] == MAX_STATE_NEEDS && sc.cell_state[2] == MAX_STATE_NEEDS);
    CHECK(!strcmp(cell_need_id(&sc, 0), "w1"));
    CHECK(!sc.cell_need[1]);
    CHECK(!strcmp(cell_need_id(&sc, 2), "c3"));
    for (int k = 0; k < 3; k++) CHECK(sc.cell_need[k] == max_feed_cell_need(&s_model, sc.cell[k]));
    // a1 works: its cell opens its page, whatever rows it has.
    CHECK(max_feed_turn_page(&s_feed, +1));
    sc = screen();
    CHECK(sc.cells == 1 && sc.cell[0] == agent("a1") && sc.cell_state[0] == MAX_STATE_WORKING && !sc.cell_need[0]);
    CHECK(max_feed_cell_need(&s_model, agent("a1")) != NULL);
    max_feed_turn_page(&s_feed, -1);
    // Only a card of a4's that proceeds: nothing waits on the person, so its cell opens its page.
    feed(3, (ht_need_t[]){C1, W1, need_("p4", "a4", HT_NEED_CARD, 0, false)}, 1100);
    sc = screen();
    CHECK(sc.cell[2] == agent("a4") && sc.cell_state[2] == MAX_STATE_NEEDS && !sc.cell_need[2]);
    CHECK(!max_feed_cell_need(&s_model, agent("a4")));
    // On a2's page no cell opens a card.
    CHECK(max_feed_open(&s_feed, "a2"));
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_AGENT);
    for (int k = 0; k < MAX_PER_PAGE; k++) CHECK(!sc.cell_need[k]);
    max_feed_back(&s_feed);
    // Needs off: every cell is M2's.
    max_feed_needs_on(&s_feed, false, false, false);
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && sc.cell_state[0] == MAX_STATE_NEEDS);
    for (int k = 0; k < MAX_PER_PAGE; k++) CHECK(!sc.cell_need[k]);
    CHECK(!max_feed_cell_need(&s_model, agent("a4")) && !max_feed_cell_need(&s_model, NULL));
}

// Decision 11: the cell's tap opens its card by the person, with no dead time and nothing sent; ✕ is the Overview again.
static void test_cell_open(void)
{
    cells_fresh();
    const uint32_t t = 2000;
    CHECK(max_feed_cell_open(&s_feed, "w1", t));
    CHECK(card_up() && !strcmp(page_id(), "w1") && s_model.needs.row[1].state == HT_NEED_OPENED);
    max_feed_touch(&s_feed, true, t + 1);
    CHECK(!s_feed.dropped);
    max_feed_touch(&s_feed, false, t + 2);
    CHECK(act(POD_A_NEED_ASIDE, "w1", t + 3));
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW);
}

// Review Focus 3: a cell's row that went, or now proceeds, by the lift opens nothing and changes nothing.
static void test_cell_open_row_gone(void)
{
    cells_fresh();
    feed(1, (ht_need_t[]){C3}, 1500);
    uint32_t rev = s_model.revision;
    CHECK(!max_feed_cell_open(&s_feed, "w1", 1600));
    CHECK(!s_feed.card.up && screen().kind == MAX_SCREEN_OVERVIEW && s_model.revision == rev);
    feed(2, (ht_need_t[]){C3, need_("p4", "a4", HT_NEED_CARD, 0, false)}, 1700);
    rev = s_model.revision;
    CHECK(!max_feed_cell_open(&s_feed, "p4", 1800));
    CHECK(!s_feed.card.up && screen().kind == MAX_SCREEN_OVERVIEW && s_model.revision == rev);
}

// ---- M3: the card's taps, k/N, the letter's scroll and Clarify (test_pod_card.c's cases through the feed) ------

#define REQ "c-0000000100000001"
#define REQ2 "c-0000000100000002"
#define T_TAKE 5000u   // the card takes the glass by itself here; its dead time ends at T_TAKE + 700

static bool out_is(pod_effect_t fx, const char *agent, const char *row)
{
    return s_out.fx == fx && !strcmp(s_out.agent, agent) && !strcmp(s_out.row, row);
}
// c1's page up by itself at T_TAKE (card_short); with c3's next (card_two).
static void card_short(void)
{
    needs_fresh();
    feed(1, (ht_need_t[]){C1}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up() && !strcmp(page_id(), "c1"));
}
static void card_two(void)
{
    needs_fresh();
    feed(2, (ht_need_t[]){C1, C3}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up() && !strcmp(page_id(), "c1"));
}
// c1's Clarify pressed at t, and its press marked before it goes out (max_app.c: mark, unlock, send).
static void clarify_out(uint32_t t, const char *request)
{
    CHECK(act(POD_A_NEED_CLARIFY, "c1", t) && out_is(POD_FX_CLARIFY, "a2", "c1"));
    CHECK(max_feed_clarify(&s_feed, "c1", "a2", request, t + 60));
}
static bool agent_page(const char *id)
{
    const max_screen_t sc = screen();
    return sc.kind == MAX_SCREEN_AGENT && sc.cell[0] == agent(id) && !s_feed.card.up;
}

// x_aside: ✕ closes the card to what was under it, and its row waits again for the bell; not in the dead time.
static void test_card_x_aside(void)
{
    needs_fresh();
    CHECK(max_feed_open(&s_feed, "a3"));
    feed(1, (ht_need_t[]){C1}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up());
    CHECK(!act(POD_A_NEED_ASIDE, "c1", T_TAKE + 699) && card_up() && s_out.fx == POD_FX_NONE);
    const uint32_t rev = s_model.revision;
    CHECK(act(POD_A_NEED_ASIDE, "c1", T_TAKE + 700) && s_out.fx == POD_FX_NONE && s_model.revision != rev);
    CHECK(agent_page("a3") && s_model.needs.row[0].state == HT_NEED_ASIDE);
    max_feed_back(&s_feed);
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && sc.waiting == 1);
}

// Dismiss (#5921) drops the question, as the Pro's ✕ (POD_A_NEED_IGNORE): the row leaves the list and needs.ignore goes
// with its id. An older daemon, whose welcome does not name needsIgnore, keeps the row: the card only sets it aside.
static void test_card_dismiss(void)
{
    needs_fresh();
    max_feed_needs_on(&s_feed, true, true, true);   // the welcome names needsIgnore
    feed(2, (ht_need_t[]){C1, C3}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up() && !strcmp(page_id(), "c1"));
    CHECK(!act(POD_A_NEED_IGNORE, "c1", T_TAKE + 699) && card_up());   // the dead time
    CHECK(act(POD_A_NEED_IGNORE, "c1", T_TAKE + 700) && out_is(POD_FX_NEEDS_IGNORE, "", "c1"));
    CHECK(s_model.needs.count == 1 && !strcmp(s_model.needs.row[0].id, "c3"));

    card_two();   // needs_fresh's welcome names no needsIgnore
    CHECK(act(POD_A_NEED_IGNORE, "c1", T_TAKE + 700) && s_out.fx == POD_FX_NONE && !s_feed.card.up);
    CHECK(s_model.needs.count == 2 && s_model.needs.row[0].state == HT_NEED_ASIDE);
}

// < (#5921) leaves the card for the Apps page: the question waits again, as ✕ left it, and Apps opens over what was
// under the card, an agent's page too.
static void test_card_back_to_apps(void)
{
    needs_fresh();
    CHECK(max_feed_open(&s_feed, "a3"));
    feed(1, (ht_need_t[]){C1}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up());
    CHECK(!max_feed_card_back(&s_feed, "c1", T_TAKE + 699) && card_up());   // the dead time
    CHECK(max_feed_card_back(&s_feed, "c1", T_TAKE + 700) && !s_feed.card.up);
    CHECK(s_model.needs.row[0].state == HT_NEED_ASIDE && screen().kind == MAX_SCREEN_APPS);
    CHECK(!max_feed_card_back(&s_feed, "c1", T_TAKE + 710));   // the frame drawn before: nothing more
    max_feed_back(&s_feed);
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && sc.waiting == 1);
}

// A tap on the frame drawn before the card closed: the next frame no longer shows the card, so its ✕, letter and
// Clarify (and the Clarify's mark, done under a second lock) do nothing, as a Reply does nothing (max_feed_reply).
static void test_card_stale_tap_after_close(void)
{
    card_short();
    CHECK(act(POD_A_NEED_ASIDE, "c1", T_TAKE + 700) && !s_feed.card.up);
    const uint32_t rev = s_model.revision;
    const uint8_t state = s_model.needs.row[0].state;
    static const pod_action_t stale[] = {POD_A_NEED_ASIDE, POD_A_NEED_OPEN, POD_A_NEED_CLARIFY, POD_A_TALK};
    for (unsigned i = 0; i < sizeof stale / sizeof stale[0]; i++) {
        CHECK(!act(stale[i], "c1", T_TAKE + 710) && s_out.fx == POD_FX_NONE);
        CHECK(s_model.revision == rev && s_model.needs.row[0].state == state && !s_feed.card.up);
    }
    CHECK(!max_feed_clarify(&s_feed, "c1", "a2", REQ, T_TAKE + 720));
    CHECK(!s_model.needs.sending[0] && s_model.revision == rev && !s_feed.card.up);
    CHECK(max_feed_reply(&s_feed, "c1", false, T_TAKE + 730) == MAX_TALK_DO_NOTHING);
    CHECK(s_feed.talk.phase == MAX_TALK_IDLE && s_model.revision == rev && screen().kind != MAX_SCREEN_CARD);
}

// tap_letter_opens: the letter's tap opens the agent's app with the row's id (its focus does not move), and the card
// stays.
static void test_card_tap_letter_opens(void)
{
    card_short();
    CHECK(act(POD_A_NEED_OPEN, "c1", T_TAKE + 700) && out_is(POD_FX_AGENT_OPEN, "a2", "c1"));
    CHECK(card_up() && !strcmp(page_id(), "c1"));
}

// tap_pane_row: a pane question's tap closes the card over its agent's page (res.face), whatever page was under it, and
// still opens the agent on the computer.
static void test_card_tap_pane_row(void)
{
    for (int under = 0; under < 2; under++) {
        needs_fresh();
        if (under) CHECK(max_feed_open(&s_feed, "a3"));
        feed(1, (ht_need_t[]){need_("p1", "a1", HT_NEED_PANE, 0, true)}, T_TAKE);
        CHECK(tick(T_TAKE) && card_up());
        CHECK(act(POD_A_NEED_OPEN, "p1", T_TAKE + 700) && out_is(POD_FX_AGENT_OPEN, "a1", ""));
        CHECK(agent_page("a1") && !strcmp(s_feed.page_agent, "a1"));
    }
    // An agent the list does not hold: the page stays, and the computer opens it by the row.
    needs_fresh();
    feed(1, (ht_need_t[]){need_("p2", "zz", HT_NEED_PANE, 0, true)}, T_TAKE);
    CHECK(tick(T_TAKE));
    CHECK(act(POD_A_NEED_OPEN, "p2", T_TAKE + 700) && out_is(POD_FX_AGENT_OPEN, "zz", "p2"));
    CHECK(card_up() && !s_feed.page_open);
}

// card_two: k/N turns to the next page and back; past either end nothing moves. A closed card turns nothing.
static void test_card_turn(void)
{
    card_two();
    CHECK(max_feed_card_turn(&s_feed, +1, T_TAKE + 1000));
    CHECK(card_up() && !strcmp(page_id(), "c3") && s_model.needs.index == 1);
    const uint32_t rev = s_model.revision;
    CHECK(!max_feed_card_turn(&s_feed, +1, T_TAKE + 1100) && !strcmp(page_id(), "c3") && s_model.revision == rev);
    CHECK(max_feed_card_turn(&s_feed, -1, T_TAKE + 1200) && !strcmp(page_id(), "c1"));
    CHECK(act(POD_A_NEED_ASIDE, "c1", T_TAKE + 1300) && !s_feed.card.up);
    CHECK(!max_feed_card_turn(&s_feed, +1, T_TAKE + 1400) && screen().kind == MAX_SCREEN_OVERVIEW);
}

// drag_scrolls: the letter follows the finger from where the drag began, held to its end: 20 lines of 48 px in the
// 336 px window, or the 288 px one under the card's line (#5480).
static void test_card_drag_scrolls(void)
{
    const uint32_t t = T_TAKE + 1000;
    card_short();
    const ht_need_t *p = ht_needs_page(&s_model.needs);
    CHECK(max_feed_card_drag(&s_feed, "c1", true, 100, 20, t) && p->scroll == 100);
    CHECK(max_feed_card_drag(&s_feed, "c1", false, 1000, 20, t) && p->scroll == 624);
    CHECK(max_feed_card_drag(&s_feed, "c1", false, -1000, 20, t) && p->scroll == 0);
    CHECK(max_feed_card_drag(&s_feed, "c1", false, 60, 20, t) && p->scroll == 60);   // from the drag's start, not the last move
    CHECK(max_feed_card_drag(&s_feed, "c1", true, -10, 20, t) && p->scroll == 50);   // a new drag starts where it stopped
    strcpy(s_model.needs.line_id, "c1");
    CHECK(max_feed_card_drag(&s_feed, "c1", true, 1000, 20, t) && p->scroll == 672);
    // A row that is not the page any more scrolls nothing.
    card_two();
    CHECK(!max_feed_card_drag(&s_feed, "c3", true, 100, 20, t));
    CHECK(s_model.needs.row[0].scroll == 0 && s_model.needs.row[1].scroll == 0);
}

// Review Focus 3: a hit drawn for a row that is no longer the page does nothing at the lift.
static void test_card_stale_hit(void)
{
    card_two();
    const uint32_t rev = s_model.revision;
    CHECK(!act(POD_A_NEED_CLARIFY, "c3", T_TAKE + 700) && s_out.fx == POD_FX_NONE);
    CHECK(!act(POD_A_NEED_OPEN, "c3", T_TAKE + 700) && s_out.fx == POD_FX_NONE);
    CHECK(!act(POD_A_NEED_ASIDE, "c3", T_TAKE + 700) && s_out.fx == POD_FX_NONE);
    CHECK(card_up() && !strcmp(page_id(), "c1") && !s_model.needs.sending[0] && s_model.revision == rev);
}

// The card's Reply goes through max_feed_reply (Task 9): this entry refuses it.
static void test_card_act_refuses_reply(void)
{
    card_short();
    CHECK(!act(POD_A_NEED_REPLY, "c1", T_TAKE + 700) && s_out.fx == POD_FX_NONE);
    CHECK(!s_feed.card.replying && !s_model.needs.sending[0] && card_up());
}

// clarify_sending, clarify_perform: the press gives the effect; the mark before the send dims the buttons, once.
static void test_clarify_sending(void)
{
    card_short();
    CHECK(act(POD_A_NEED_CLARIFY, "c1", T_TAKE + 700) && out_is(POD_FX_CLARIFY, "a2", "c1"));
    CHECK(!s_model.needs.sending[0]);   // nothing marked until the app marks it
    const uint32_t rev = s_model.revision;
    CHECK(max_feed_clarify(&s_feed, "c1", "a2", REQ, T_TAKE + 760));
    CHECK(!strcmp(s_model.needs.sending, "c1") && s_model.needs.sending_kind == HT_NEED_CLARIFY);
    CHECK(s_model.revision != rev && card_up());
    CHECK(!max_feed_clarify(&s_feed, "c1", "a2", REQ2, T_TAKE + 800) && !strcmp(s_model.needs.request, REQ));
    CHECK(act(POD_A_NEED_CLARIFY, "c1", T_TAKE + 900) && s_out.fx == POD_FX_NONE);   // dimmed since the draw
}

// clarify_ok_face, clarify_result_face: the answer's ok shows its agent's page, the card closed over it.
static void test_clarify_ok_face(void)
{
    card_short();
    clarify_out(T_TAKE + 700, REQ);
    max_feed_clarify_result(&s_feed, "c1", REQ, true, NULL, T_TAKE + 2000);
    CHECK(agent_page("a2") && !s_model.needs.sending[0]);
}

// clarify_failed_line: not sent, with no words of the agent's: ours on the card's line, and the buttons on again.
static void test_clarify_failed_line(void)
{
    card_short();
    clarify_out(T_TAKE + 700, REQ);
    max_feed_clarify_result(&s_feed, "c1", REQ, false, NULL, T_TAKE + 2000);
    CHECK(card_up() && !strcmp(page_id(), "c1") && s_model.needs.sending[0] == 0);
    CHECK(!strcmp(s_model.needs.line_id, "c1") && !strcmp(s_model.needs.line, "Not sent. Try again."));
}

// clarify_timeout: no answer in 80 s says so on the card's line at the tick.
static void test_clarify_timeout(void)
{
    card_short();
    clarify_out(T_TAKE + 700, REQ);
    CHECK(!tick(T_TAKE + 760 + HT_NEEDS_CLARIFY_MS - 1) && !strcmp(s_model.needs.sending, "c1"));
    CHECK(tick(T_TAKE + 760 + HT_NEEDS_CLARIFY_MS) && !s_model.needs.sending[0] && card_up());
    CHECK(!strcmp(s_model.needs.line_id, "c1") && !strcmp(s_model.needs.line, "No answer. Check your computer."));
}

// The press did not go out: no send, no line, the buttons on again.
static void test_clarify_unsent(void)
{
    card_short();
    clarify_out(T_TAKE + 700, REQ);
    const uint32_t rev = s_model.revision;
    max_feed_clarify_unsent(&s_feed, "c1", REQ);
    CHECK(!s_model.needs.sending[0] && !s_model.needs.line_id[0] && s_model.revision != rev && card_up());
}

// clarify_fast_answer: the answer lands before the send returns; the late unsent changes nothing.
static void test_clarify_fast_answer(void)
{
    card_short();
    clarify_out(T_TAKE + 700, REQ);
    max_feed_clarify_result(&s_feed, "c1", REQ, true, NULL, T_TAKE + 800);
    CHECK(agent_page("a2"));
    const uint32_t rev = s_model.revision;
    max_feed_clarify_unsent(&s_feed, "c1", REQ);
    CHECK(agent_page("a2") && s_model.revision == rev && !s_model.needs.line_id[0]);
}

// Claude Code's usage-limit menu (#5326) on its own card, linked, past the dead time.
static ht_need_t menu_row(void)
{
    ht_need_t u = need_("u1", "a2", HT_NEED_PANE, HT_NEED_PICK, true);
    static const char *const labels[] = {"Stop and wait", "Wait, then continue", "Upgrade"};
    for (int i = 0; i < 3; i++) {
        u.opt[i].key = (uint8_t)i;
        strcpy(u.opt[i].label, labels[i]);
    }
    u.opts = 3;
    return u;
}
static void menu_card(void)
{
    needs_fresh();
    feed(1, (ht_need_t[]){menu_row()}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up() && !strcmp(page_id(), "u1"));
}

// menu_pick_then_send: a choice's tap is picked on the glass and sends nothing; Send gives needs.pick's effect for the
// row and the key picked, marked on its way, and a second Send while it is does nothing. The list that answers frees
// Send and words the row; its pick is gone.
static void test_menu_pick_then_send(void)
{
    menu_card();
    CHECK(!act(POD_A_NEED_SEND, "u1", T_TAKE + 699) && s_out.fx == POD_FX_NONE);   // the dead time
    CHECK(!max_feed_card_pick(&s_feed, "u1", 1, T_TAKE + 699));
    CHECK(act(POD_A_NEED_SEND, "u1", T_TAKE + 700) && s_out.fx == POD_FX_NONE);    // nothing picked: nothing sent
    uint32_t rev = s_model.revision;
    CHECK(max_feed_card_pick(&s_feed, "u1", 1, T_TAKE + 700));
    CHECK(s_model.needs.row[0].pick == 2 && !s_model.needs.sending[0] && s_model.revision != rev && card_up());
    CHECK(!max_feed_card_pick(&s_feed, "u1", 3, T_TAKE + 710) && s_model.needs.row[0].pick == 2);   // no 4th choice
    CHECK(act(POD_A_NEED_SEND, "u1", T_TAKE + 720) && out_is(POD_FX_NEEDS_PICK, "wait", "u1"));
    CHECK(!strcmp(s_model.needs.sending, "u1") && s_model.needs.sending_kind == HT_NEED_PICK);
    rev = s_model.revision;
    CHECK(act(POD_A_NEED_SEND, "u1", T_TAKE + 800) && s_out.fx == POD_FX_NONE);   // on its way: nothing
    CHECK(!max_feed_card_pick(&s_feed, "u1", 0, T_TAKE + 800) && s_model.needs.row[0].pick == 2);
    CHECK(s_model.revision == rev);
    max_feed_pick_sent(&s_feed, "u1", true);   // its frame went: the next list answers it
    ht_need_t answered = menu_row();
    strcpy(answered.text, "Upgrade on your computer.");
    feed(1, (ht_need_t[]){answered}, T_TAKE + 900);
    CHECK(!s_model.needs.sending[0] && s_model.needs.row[0].pick == 0 && card_up());
    CHECK(!strcmp(s_model.needs.row[0].text, "Upgrade on your computer."));
}

// menu_unsent: a Send that did not go out leaves nothing on its way and keeps the pick, Send on again for it, though a
// list came while it waited on the link (review L1: marked, a list, then the send fails).
static void test_menu_unsent(void)
{
    menu_card();
    CHECK(max_feed_card_pick(&s_feed, "u1", 2, T_TAKE + 700));
    CHECK(act(POD_A_NEED_SEND, "u1", T_TAKE + 720) && out_is(POD_FX_NEEDS_PICK, "upgrade", "u1"));
    feed(1, (ht_need_t[]){menu_row()}, T_TAKE + 740);
    CHECK(!strcmp(s_model.needs.sending, "u1") && s_model.needs.row[0].pick == 3);
    const uint32_t rev = s_model.revision;
    max_feed_pick_sent(&s_feed, "u1", false);
    CHECK(!s_model.needs.sending[0] && s_model.needs.row[0].pick == 3 && s_model.revision != rev && card_up());
    CHECK(act(POD_A_NEED_SEND, "u1", T_TAKE + 800) && out_is(POD_FX_NEEDS_PICK, "upgrade", "u1"));
}

// A choice drawn for a page that is not the page any more, or under a closed card, picks nothing.
static void test_menu_stale_pick(void)
{
    needs_fresh();
    feed(2, (ht_need_t[]){C1, menu_row()}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up() && !strcmp(page_id(), "c1"));
    CHECK(!max_feed_card_pick(&s_feed, "u1", 0, T_TAKE + 700) && s_model.needs.row[1].pick == 0);
    menu_card();
    CHECK(act(POD_A_NEED_ASIDE, "u1", T_TAKE + 700) && !s_feed.card.up);
    CHECK(!max_feed_card_pick(&s_feed, "u1", 0, T_TAKE + 710) && s_model.needs.row[0].pick == 0);
}

// clarify_focus_moves_nothing: the row goes and the card closes with it; the answer still shows the agent, unless the
// person touched the glass since.
static void test_clarify_after_glass_moved(void)
{
    for (int touched = 0; touched < 2; touched++) {
        card_short();
        clarify_out(T_TAKE + 700, REQ);
        feed(0, NULL, T_TAKE + 1000);
        CHECK(screen().kind == MAX_SCREEN_OVERVIEW && s_feed.card.clarify_shut);
        if (touched) {
            max_feed_touch(&s_feed, true, T_TAKE + 2000);
            max_feed_touch(&s_feed, false, T_TAKE + 2050);
        }
        max_feed_clarify_result(&s_feed, "c1", REQ, true, NULL, T_TAKE + 3000);
        CHECK(touched ? screen().kind == MAX_SCREEN_OVERVIEW && !s_feed.page_open : agent_page("a2"));
    }
}

// link_down_ends_the_clarify (Review Focus 4): the drop ends the Clarify with the card; its answer after the link is
// back moves nothing, and its late unsent neither.
static void test_link_down_ends_the_clarify(void)
{
    card_short();
    clarify_out(T_TAKE + 700, REQ);
    max_feed_link(&s_feed, false);
    CHECK(screen().kind == MAX_SCREEN_UNLINKED && !s_feed.card.up && !s_feed.card.clarify_request[0]);
    CHECK(!s_model.needs.sending[0]);
    max_feed_needs_on(&s_feed, true, true, false);
    max_feed_link(&s_feed, true);
    listed(s_a1_a4, 4, T_TAKE + 1000);
    feed(1, (ht_need_t[]){C2}, T_TAKE + 1000);
    max_feed_clarify_result(&s_feed, "c1", REQ, true, NULL, T_TAKE + 2000);
    max_feed_clarify_unsent(&s_feed, "c1", REQ);
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && !s_feed.page_open && !s_feed.card.up && !s_model.needs.line_id[0]);
}

// ---- M3: Reply through Talk (decision 10; test_pod_card.c's and pro_app.c's Reply cases through the feed) ---------

#define T_REPLY (T_TAKE + 700u)   // c1's Reply, pressed as the dead time of its card ends
static const max_voice_t V_OPEN = {.open = true};   // the mic tried: listening
static const max_voice_t V_CLOSED = {0};

static bool notice_is(uint32_t t, const char *text)
{
    const char *n = max_talk_notice_now(&s_feed.talk, t);
    return text ? n && !strcmp(n, text) : !n;
}

// c1's Reply under way: pressed at T_REPLY, its begin returned with the voice open, the mic open at T_REPLY + 20.
static void reply_listening(void)
{
    card_short();
    CHECK(max_feed_reply(&s_feed, "c1", false, T_REPLY) == MAX_TALK_DO_BEGIN);
    max_feed_talk_begun(&s_feed, true, T_REPLY + 10);
    CHECK(max_feed_talk_tick(&s_feed, &V_OPEN, T_REPLY + 20) == MAX_TALK_DO_NOTHING);
    CHECK(s_feed.talk.phase == MAX_TALK_LISTENING && s_feed.card.replying && screen().kind == MAX_SCREEN_TALK);
}

// ... and sent at T_REPLY + 1000.
static void reply_sent(void)
{
    reply_listening();
    CHECK(max_feed_talk_tap(&s_feed, false, false, T_REPLY + 1000) == MAX_TALK_DO_SEND);
    CHECK(s_feed.card.replying && s_feed.card.reply_sending && screen().kind == MAX_SCREEN_TALK);
}

// The Reply is over and the card is back on c1, reading Again or Reply, with `line` on its line ("" none).
static void card_back(bool again, const char *line)
{
    CHECK(screen().kind == MAX_SCREEN_CARD && !strcmp(page_id(), "c1"));
    CHECK(!s_feed.card.replying && !s_feed.card.reply_sending && s_feed.talk.phase == MAX_TALK_IDLE);
    CHECK(!s_model.needs.sending[0]);   // the buttons are on again
    CHECK(again == !strcmp(s_model.needs.again, "c1"));
    const ht_needs_t *n = &s_model.needs;
    CHECK(line[0] ? !strcmp(n->line_id, "c1") && !strcmp(n->line, line) : !n->line_id[0]);
}

// Review Focus 2: a result that arrives after the Reply's end opens nothing and moves nothing.
static void late_result_moves_nothing(uint32_t t)
{
    const max_screen_kind_t kind = screen().kind;
    const uint32_t rev = s_model.revision;
    const bool up = s_feed.card.up, page_open = s_feed.page_open;
    const int index = s_model.needs.index;
    max_feed_voice_result(&s_feed, true, true, "a2", t);
    CHECK(screen().kind == kind && s_model.revision == rev && s_feed.card.up == up && s_feed.page_open == page_open);
    CHECK(s_model.needs.index == index && !s_feed.card.replying && s_feed.talk.phase == MAX_TALK_IDLE);
}

// reply_tap: Reply opens Talk for the agent the card names, with its app for the header (#5921); the card stays up under it, replying.
// Not in the dead time of a card that came by itself, not for a row that is no longer the page, not from a closed card.
static void test_reply_up(void)
{
    card_short();
    CHECK(max_feed_reply(&s_feed, "c1", false, T_REPLY - 1) == MAX_TALK_DO_NOTHING);
    CHECK(!s_feed.card.replying && !s_model.needs.sending[0] && card_up());
    CHECK(max_feed_reply(&s_feed, "c1", false, T_REPLY) == MAX_TALK_DO_BEGIN);
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_TALK && sc.talk == &s_feed.talk);
    CHECK(!strcmp(s_feed.talk.reply, "c1") && !strcmp(s_feed.talk.host, agent("a2")->host));
    const max_talk_t *t = &s_feed.talk;
    CHECK(!strcmp(t->agent, "a2") && !strcmp(t->name, "Beta") && !strcmp(t->engine, "codex"));
    CHECK(s_feed.talk.phase == MAX_TALK_STARTING && s_feed.talk.begin_pending);
    CHECK(s_feed.card.up && s_feed.card.replying && !strcmp(s_model.needs.sending, "c1"));
    CHECK(max_feed_reply(&s_feed, "c1", false, T_REPLY + 5) == MAX_TALK_DO_NOTHING && s_feed.talk.talks == 1);

    card_two();
    CHECK(max_feed_reply(&s_feed, "c3", false, T_REPLY) == MAX_TALK_DO_NOTHING);
    CHECK(!s_feed.card.replying && !s_model.needs.sending[0] && s_feed.talk.phase == MAX_TALK_IDLE);

    card_short();
    CHECK(act(POD_A_NEED_ASIDE, "c1", T_REPLY));
    CHECK(max_feed_reply(&s_feed, "c1", false, T_REPLY + 100) == MAX_TALK_DO_NOTHING);
    CHECK(!s_feed.card.replying && !s_model.needs.sending[0] && s_feed.talk.phase == MAX_TALK_IDLE);
}

// Talk's send, a Reply's too, goes through max_feed_talk_tap: the card's act takes no TALK.
static void test_card_act_refuses_talk(void)
{
    reply_listening();
    CHECK(!act(POD_A_TALK, "", T_REPLY + 500) && s_out.fx == POD_FX_NONE);
    CHECK(s_feed.card.replying && !s_feed.card.reply_sending && s_feed.talk.phase == MAX_TALK_LISTENING);
}

// A card's row says a voice takes it (#4725): the page's gate (an open question here) does not stop its Reply.
static void test_reply_skips_the_talk_gate(void)
{
    needs_fresh();
    max_feed_question(&s_feed, "a2", "r2", "Which one?");
    feed(1, (ht_need_t[]){C1}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up());
    CHECK(!strcmp(max_feed_why_not_talk(&s_feed, agent("a2")), "Answer its question first."));
    CHECK(max_feed_reply(&s_feed, "c1", false, T_REPLY) == MAX_TALK_DO_BEGIN && s_feed.card.replying);
}

// Review Focus 2: every end of a Reply brings the card back, or closes it, exactly once (the table in the plan's
// Task 9, row by row), and a result after it moves nothing.
static void test_reply_every_end(void)
{
    // The last talk's clip still out: no Talk; its notice takes the place of the line the press cleared (decision 10).
    card_short();
    strcpy(s_model.needs.line_id, "c1");
    strcpy(s_model.needs.line, "Not sent. Try again.");
    CHECK(max_feed_reply(&s_feed, "c1", true, T_REPLY) == MAX_TALK_DO_NOTHING);
    card_back(false, "");
    CHECK(notice_is(T_REPLY, "Still sending the last message") && s_feed.talk.talks == 0);
    late_result_moves_nothing(T_REPLY + 100);

    // The begin was refused: Talk's notice on the card's line.
    card_short();
    CHECK(max_feed_reply(&s_feed, "c1", false, T_REPLY) == MAX_TALK_DO_BEGIN);
    max_feed_talk_begun(&s_feed, false, T_REPLY + 10);
    card_back(false, "");
    CHECK(notice_is(T_REPLY + 10, "Can't talk right now"));
    late_result_moves_nothing(T_REPLY + 100);

    // ✕: the card is back with Reply, no notice.
    reply_listening();
    CHECK(max_feed_talk_tap(&s_feed, true, false, T_REPLY + 1000) == MAX_TALK_DO_CANCEL);
    card_back(false, "");
    CHECK(notice_is(T_REPLY + 1000, NULL));
    late_result_moves_nothing(T_REPLY + 1100);

    // Sent: Talk sends and the card's Reply with it; a tap while it sends does nothing, ✕ takes it back.
    reply_sent();
    CHECK(max_feed_talk_tap(&s_feed, false, false, T_REPLY + 1100) == MAX_TALK_DO_NOTHING && s_feed.card.reply_sending);
    CHECK(max_feed_talk_tap(&s_feed, true, false, T_REPLY + 1200) == MAX_TALK_DO_CANCEL);
    card_back(false, "");
    late_result_moves_nothing(T_REPLY + 1300);

    // 10 s of silence: Again (decision 10), and no notice.
    reply_listening();
    CHECK(max_feed_talk_tick(&s_feed, &V_OPEN, T_REPLY + 20 + MAX_TALK_SILENCE_MS - 1) == MAX_TALK_DO_NOTHING);
    CHECK(s_feed.card.replying && screen().kind == MAX_SCREEN_TALK);
    CHECK(max_feed_talk_tick(&s_feed, &V_OPEN, T_REPLY + 20 + MAX_TALK_SILENCE_MS) == MAX_TALK_DO_CANCEL);
    card_back(true, "");
    CHECK(notice_is(T_REPLY + 20 + MAX_TALK_SILENCE_MS, NULL));
    late_result_moves_nothing(T_REPLY + 20 + MAX_TALK_SILENCE_MS + 100);

    // The voice closed under it: Reply. Not while its begin is still on its way, which owns the voice it opens.
    card_short();
    CHECK(max_feed_reply(&s_feed, "c1", false, T_REPLY) == MAX_TALK_DO_BEGIN);
    CHECK(max_feed_talk_tick(&s_feed, &V_CLOSED, T_REPLY + 5) == MAX_TALK_DO_NOTHING);
    CHECK(s_feed.card.replying && screen().kind == MAX_SCREEN_TALK);
    max_feed_talk_begun(&s_feed, true, T_REPLY + 10);
    CHECK(max_feed_talk_tick(&s_feed, &V_CLOSED, T_REPLY + 500) == MAX_TALK_DO_NOTHING);
    card_back(false, "");
    late_result_moves_nothing(T_REPLY + 600);

    // The voice closed by the result on its way (#4943): the step leaves the Reply to it, which reached a2. A result
    // nobody waits for ends the hold too: a voice then open with no Talk is an orphan again.
    reply_sent();
    max_talk_result_arriving(&s_feed.talk);
    CHECK(max_feed_talk_tick(&s_feed, &V_CLOSED, T_REPLY + 1500) == MAX_TALK_DO_NOTHING);
    CHECK(s_feed.card.replying && s_feed.talk.phase == MAX_TALK_SENDING && screen().kind == MAX_SCREEN_TALK);
    max_feed_voice_result(&s_feed, true, true, "a2", T_REPLY + 2000);
    CHECK(agent_page("a2") && !s_feed.card.up && !s_feed.card.replying && s_feed.talk.phase == MAX_TALK_IDLE);
    max_talk_result_arriving(&s_feed.talk);
    late_result_moves_nothing(T_REPLY + 2100);
    CHECK(max_feed_talk_tick(&s_feed, &V_OPEN, T_REPLY + 2200) == MAX_TALK_DO_CANCEL);

    // The words reached a2: its page, the card closed over it.
    reply_sent();
    max_feed_voice_result(&s_feed, true, true, "a2", T_REPLY + 2000);
    CHECK(agent_page("a2") && !s_feed.card.replying && s_feed.talk.phase == MAX_TALK_IDLE);
    late_result_moves_nothing(T_REPLY + 2100);

    // An error: the daemon's words on the card's line, else ours; no Talk notice over them.
    static const char *const errors[] = {"Session ended", "", NULL};
    for (int i = 0; i < 3; i++) {
        reply_sent();
        max_feed_voice_result(&s_feed, true, false, errors[i], T_REPLY + 2000);
        card_back(false, errors[i] && errors[i][0] ? errors[i] : "Not sent. Try again.");
        CHECK(notice_is(T_REPLY + 2000, NULL));
        late_result_moves_nothing(T_REPLY + 2100);
    }

    // The link went: Not connected, the Reply over with the card.
    reply_listening();
    max_feed_link(&s_feed, false);
    CHECK(screen().kind == MAX_SCREEN_UNLINKED && !s_feed.card.up && !s_feed.card.replying);
    late_result_moves_nothing(T_REPLY + 1000);
}

// card_line (decision 10): the card's line is the daemon's, else for its 3 s the notice of a Talk that was this row's
// Reply, refused or ended; never a page Talk's. The drag's window follows it as the card draws it: under the notice 10
// lines scroll to 288 (the 192 px window), after it or under a page Talk's notice to 240.
static void test_reply_notice_drag(void)
{
    // The begin was refused: "Can't talk right now" on c1's line.
    card_short();
    CHECK(max_feed_reply(&s_feed, "c1", false, T_REPLY) == MAX_TALK_DO_BEGIN);
    max_feed_talk_begun(&s_feed, false, T_REPLY + 10);
    card_back(false, "");
    const ht_need_t *p = ht_needs_page(&s_model.needs);
    const char *line = max_feed_card_line(&s_model.needs, p, &s_feed.talk, T_REPLY + 100);
    CHECK(line && !strcmp(line, "Can't talk right now"));
    CHECK(max_feed_card_drag(&s_feed, "c1", true, 1000, 20, T_REPLY + 100) && p->scroll == 672);
    // Its 3 s over: no line, the 336 px window.
    const uint32_t over = T_REPLY + 10 + MAX_TALK_NOTICE_MS;
    CHECK(!max_feed_card_line(&s_model.needs, p, &s_feed.talk, over));
    CHECK(max_feed_card_drag(&s_feed, "c1", true, 0, 20, over) && p->scroll == 624);
    // The daemon's line wins over the notice.
    strcpy(s_model.needs.line_id, "c1");
    strcpy(s_model.needs.line, "Not sent. Try again.");
    line = max_feed_card_line(&s_model.needs, p, &s_feed.talk, T_REPLY + 200);
    CHECK(line && !strcmp(line, "Not sent. Try again."));

    // The last clip still out: the Reply never started, and its notice is still the card's.
    card_short();
    CHECK(max_feed_reply(&s_feed, "c1", true, T_REPLY) == MAX_TALK_DO_NOTHING);
    p = ht_needs_page(&s_model.needs);
    line = max_feed_card_line(&s_model.needs, p, &s_feed.talk, T_REPLY);
    CHECK(line && !strcmp(line, "Still sending the last message"));
    CHECK(max_feed_card_drag(&s_feed, "c1", true, 1000, 20, T_REPLY) && p->scroll == 672);

    // A page Talk whose voice ended with a notice, then the card takes the glass within its 3 s: not the card's line.
    needs_fresh();
    CHECK(max_feed_open(&s_feed, "a2"));
    CHECK(max_talk_start(&s_feed.talk, agent("a2"), false, T_TAKE - 1000) == MAX_TALK_DO_BEGIN);
    max_feed_talk_begun(&s_feed, true, T_TAKE - 990);
    max_feed_talk_tick(&s_feed, &V_CLOSED, T_TAKE - 500);
    max_talk_notice(&s_feed.talk, "Session ended", T_TAKE - 500);
    CHECK(s_feed.talk.phase == MAX_TALK_IDLE && notice_is(T_TAKE, "Session ended"));
    feed(1, (ht_need_t[]){C1}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up());
    p = ht_needs_page(&s_model.needs);
    CHECK(!max_feed_card_line(&s_model.needs, p, &s_feed.talk, T_TAKE + 100));
    CHECK(max_feed_card_drag(&s_feed, "c1", true, 1000, 20, T_TAKE + 100) && p->scroll == 624);
}

// reached_follows: the words reached the agent: its page, Talk down first. An agent the list does not hold has no page:
// the card closes to what was under it.
static void test_reply_reached(void)
{
    reply_sent();
    max_feed_voice_result(&s_feed, true, true, "a2", T_REPLY + 2000);
    CHECK(agent_page("a2") && !strcmp(s_feed.page_agent, "a2") && notice_is(T_REPLY + 2000, NULL));

    needs_fresh();
    CHECK(max_feed_open(&s_feed, "a3"));
    feed(1, (ht_need_t[]){need_("z1", "zz", HT_NEED_CARD, HT_NEED_VOICE, true)}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up());
    CHECK(max_feed_reply(&s_feed, "z1", false, T_REPLY) == MAX_TALK_DO_BEGIN && !strcmp(s_feed.talk.agent, "zz"));
    max_feed_talk_begun(&s_feed, true, T_REPLY + 10);
    max_feed_talk_tick(&s_feed, &V_OPEN, T_REPLY + 20);
    CHECK(max_feed_talk_tap(&s_feed, false, false, T_REPLY + 1000) == MAX_TALK_DO_SEND);
    max_feed_voice_result(&s_feed, true, true, "zz", T_REPLY + 2000);
    CHECK(agent_page("a3") && !s_feed.card.replying);
}

// unheard_again: the daemon heard nothing: Again on the card, and no Talk notice over it.
static void test_reply_unheard_again(void)
{
    reply_sent();
    max_feed_voice_result(&s_feed, true, false, "Didn't catch that", T_REPLY + 2000);
    card_back(true, "");
    CHECK(notice_is(T_REPLY + 2000, NULL));
}

// row_gone_under_reply: the row leaves while its Reply records; Talk stays until it ends, then what was under the card.
static void test_row_gone_under_reply(void)
{
    reply_listening();
    feed(0, NULL, T_REPLY + 500);
    CHECK(screen().kind == MAX_SCREEN_TALK && s_feed.card.replying && s_feed.talk.phase == MAX_TALK_LISTENING);
    CHECK(max_feed_talk_tap(&s_feed, true, false, T_REPLY + 600) == MAX_TALK_DO_CANCEL);
    CHECK(!s_feed.card.up && !s_feed.card.replying && screen().kind == MAX_SCREEN_OVERVIEW);
}

// link_down_ends_the_reply (Review Focus 4): the drop ends the Reply with the card; its result after the link is back
// moves nothing.
static void test_link_down_ends_the_reply(void)
{
    reply_sent();
    max_feed_link(&s_feed, false);
    CHECK(screen().kind == MAX_SCREEN_UNLINKED && !s_feed.card.up && !s_feed.card.replying);
    CHECK(!s_feed.card.reply_sending && s_feed.talk.phase == MAX_TALK_IDLE && !s_model.needs.sending[0]);
    max_feed_needs_on(&s_feed, true, true, false);
    max_feed_link(&s_feed, true);
    listed(s_a1_a4, 4, T_REPLY + 1500);
    feed(1, (ht_need_t[]){C2}, T_REPLY + 1500);
    max_feed_voice_result(&s_feed, true, true, "a2", T_REPLY + 2000);
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && !s_feed.page_open && !s_feed.card.up && !s_feed.card.replying);
}

// needs_off: the card goes with its rows, and so does a Reply that has not sent: Talk down at once, so no tap sends it
// for a row that is gone, and the voice it leaves is the next step's orphan (pro_app.c's orphan rule). A Reply whose
// clip is out is left to its result, as on the Pro.
static void test_needs_off_ends_the_reply(void)
{
    reply_listening();
    max_feed_needs_on(&s_feed, false, false, false);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW && !s_feed.card.up && !s_feed.card.replying);
    CHECK(s_feed.talk.phase == MAX_TALK_IDLE && !s_model.needs.sending[0]);
    CHECK(max_feed_talk_tap(&s_feed, false, false, T_REPLY + 600) == MAX_TALK_DO_NOTHING);
    CHECK(max_feed_talk_tick(&s_feed, &V_OPEN, T_REPLY + 700) == MAX_TALK_DO_CANCEL);
    late_result_moves_nothing(T_REPLY + 800);
    CHECK(s_feed.talk.sent == 0 && s_feed.talk.cancels == 0);   // the person neither sent nor cancelled it

    // Its begin still on the way: the begin opens the voice, and the step after it ends it.
    card_short();
    CHECK(max_feed_reply(&s_feed, "c1", false, T_REPLY) == MAX_TALK_DO_BEGIN);
    max_feed_needs_on(&s_feed, false, false, false);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW && !s_feed.card.replying && s_feed.talk.phase == MAX_TALK_IDLE);
    CHECK(max_feed_talk_tick(&s_feed, &V_OPEN, T_REPLY + 5) == MAX_TALK_DO_NOTHING);   // the begin owns it
    max_feed_talk_begun(&s_feed, true, T_REPLY + 10);
    CHECK(notice_is(T_REPLY + 10, NULL));
    CHECK(max_feed_talk_tick(&s_feed, &V_OPEN, T_REPLY + 20) == MAX_TALK_DO_CANCEL);
    late_result_moves_nothing(T_REPLY + 100);

    // Sent: the words are on their way; the reached result shows the agent's page.
    reply_sent();
    max_feed_needs_on(&s_feed, false, false, false);
    CHECK(screen().kind == MAX_SCREEN_TALK && s_feed.talk.phase == MAX_TALK_SENDING && s_feed.card.replying);
    const max_voice_t sending = {.open = true, .waiting = true};
    CHECK(max_feed_talk_tick(&s_feed, &sending, T_REPLY + 1500) == MAX_TALK_DO_NOTHING);
    max_feed_voice_result(&s_feed, true, true, "a2", T_REPLY + 2000);
    CHECK(agent_page("a2") && !s_feed.card.replying && s_feed.talk.phase == MAX_TALK_IDLE);
}

// The toast, the bell and a needing cell open a card only with no voice in the way: a stale hit under Talk would put the
// card under it, and under a Reply another row's card would move the page off the Reply's row. A begin on its way owns
// the voice it opens, so it refuses them too. Refused, they change nothing.
static void test_openers_refuse_under_talk(void)
{
    // The page's Talk, with c1 rung behind it.
    needs_fresh();
    listening("a1", 1000);
    CHECK(feed(1, (ht_need_t[]){rung(C1)}, 1100) && !strcmp(toast_id(), "c1"));
    uint32_t rev = s_model.revision;
    CHECK(!max_feed_toast_open(&s_feed, "c1", 1200));
    CHECK(!max_feed_bell(&s_feed, 1200));
    CHECK(!max_feed_cell_open(&s_feed, "c1", 1200));
    CHECK(!s_feed.card.up && screen().kind == MAX_SCREEN_TALK && !strcmp(toast_id(), "c1") && s_model.revision == rev);

    // c1's Reply, with c3 rung behind it: the page stays the Reply's row.
    reply_listening();
    CHECK(feed(2, (ht_need_t[]){C1, rung(C3)}, T_REPLY + 500) && !strcmp(toast_id(), "c3"));
    rev = s_model.revision;
    CHECK(!max_feed_toast_open(&s_feed, "c3", T_REPLY + 600));
    CHECK(!max_feed_bell(&s_feed, T_REPLY + 600));
    CHECK(!max_feed_cell_open(&s_feed, "c3", T_REPLY + 600));
    CHECK(!strcmp(page_id(), "c1") && s_feed.card.replying && screen().kind == MAX_SCREEN_TALK);
    CHECK(!strcmp(toast_id(), "c3") && s_model.revision == rev);

    // A Reply's begin still on its way after needs off took its Talk down: Talk is idle, the begin is not.
    card_short();
    CHECK(max_feed_reply(&s_feed, "c1", false, T_REPLY) == MAX_TALK_DO_BEGIN);
    max_feed_needs_on(&s_feed, false, false, false);
    max_feed_needs_on(&s_feed, true, true, false);
    feed(1, (ht_need_t[]){C2}, T_REPLY + 5);
    CHECK(s_feed.talk.phase == MAX_TALK_IDLE && s_feed.talk.begin_pending && screen().waiting == 1);
    CHECK(!max_feed_toast_open(&s_feed, "c2", T_REPLY + 6));
    CHECK(!max_feed_bell(&s_feed, T_REPLY + 6));
    CHECK(!max_feed_cell_open(&s_feed, "c2", T_REPLY + 6));
    CHECK(!s_feed.card.up);
    max_feed_talk_begun(&s_feed, true, T_REPLY + 10);
    CHECK(max_feed_talk_tick(&s_feed, &V_OPEN, T_REPLY + 20) == MAX_TALK_DO_CANCEL);
    CHECK(max_feed_bell(&s_feed, T_REPLY + 30) && card_up() && !strcmp(page_id(), "c2"));
}

// Decision 14: the open mic of a Reply holds a ringing card back too, so its toast shows over Talk.
static void test_toast_during_reply(void)
{
    reply_listening();
    CHECK(feed(2, (ht_need_t[]){C1, rung(C3)}, T_REPLY + 500));
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_TALK && sc.toast && !strcmp(sc.toast->id, "c3") && s_feed.card.replying);
}

// ---- M5: an update's hold, gate, screen and notices (pro_app.c:1185-1255, pod_glue.c:996-1026) -----------------

static bool s_busy;        // what the gate's reader answers: a voice open or about to start
static bool s_held_seen;   // the hold, as the reader saw it
static bool reader(void)
{
    s_held_seen = s_feed.update.held;
    return s_busy;
}
static bool gate(bool busy)
{
    s_busy = busy;
    s_held_seen = false;
    return max_feed_update_gate(&s_feed, reader);
}
static bool notice_shows(const char *text)
{
    const max_screen_t sc = screen();
    return text ? sc.notice && !strcmp(sc.notice, text) : !sc.notice;
}

// The hold goes up before the reader looks, so a voice start that opens after it sees it; a busy voice lowers it again,
// but never under a screen that is showing.
static void test_update_gate(void)
{
    fresh();
    CHECK(gate(false) && s_held_seen && s_feed.update.held);
    fresh();
    CHECK(!gate(true) && s_held_seen && !s_feed.update.held);
    fresh();
    max_feed_update_begin(&s_feed, "0.1.4");
    CHECK(!gate(true) && s_feed.update.held);
}

// An offer refused after the gate, before any screen: voice is free again. Once the screen is up the hold stays.
static void test_update_end_gate(void)
{
    fresh();
    CHECK(gate(false));
    max_feed_update_end_gate(&s_feed);
    CHECK(!s_feed.update.held);
    fresh();
    max_feed_update_begin(&s_feed, "0.1.4");
    max_feed_update_end_gate(&s_feed);
    CHECK(s_feed.update.held && s_feed.update.on);
}

// The update screen comes over every other screen, the toast's too, and stays when the link goes.
static void test_update_screen_owns_the_glass(void)
{
    needs_fresh();
    CHECK(max_feed_open(&s_feed, "a1"));
    max_feed_touch(&s_feed, true, 1000);
    CHECK(feed(1, (ht_need_t[]){rung(C1)}, 1100) && !strcmp(toast_id(), "c1") && screen().kind == MAX_SCREEN_AGENT);
    uint32_t rev = s_model.revision;
    max_feed_update_begin(&s_feed, "0.1.4");
    CHECK(s_model.revision != rev);   // max_app.c wakes the render task on it
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_UPDATE && sc.update == &s_feed.update && !sc.toast && !sc.notice);
    CHECK(sc.update->pct == 0 && !sc.update->restarting && !strcmp(sc.update->to, "0.1.4"));
    rev = s_model.revision;
    max_feed_update_pct(&s_feed, 42);
    CHECK(screen().update->pct == 42 && s_model.revision != rev);
    max_feed_update_pct(&s_feed, 150);
    CHECK(screen().update->pct == 100);
    max_feed_update_pct(&s_feed, -5);
    CHECK(screen().update->pct == 0);
    max_feed_update_restarting(&s_feed, "0.1.4");
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_UPDATE && sc.update->pct == 100 && sc.update->restarting);
    max_feed_link(&s_feed, false);
    CHECK(screen().kind == MAX_SCREEN_UPDATE);
}

// esp_app_desc_t.version's 32 bytes: a longer version is cut, NUL-terminated; NULL reads as "".
static void test_update_versions_cut(void)
{
    fresh();
    char to[41];
    memset(to, '9', 40);
    to[40] = 0;
    max_feed_update_begin(&s_feed, to);
    CHECK(memchr(s_feed.update.to, 0, sizeof s_feed.update.to) && strlen(s_feed.update.to) < 32);
    CHECK(!strncmp(s_feed.update.to, to, strlen(s_feed.update.to)));
    max_feed_update_restarting(&s_feed, NULL);
    CHECK(!s_feed.update.to[0]);
}

// Review Focus 1: a finger on the glass when the update screen comes up reaches nothing (pod_ui_touch_cancel).
static void test_update_drops_the_contact(void)
{
    fresh();
    max_feed_touch(&s_feed, true, 2000);
    CHECK(!s_feed.dropped);
    max_feed_update_begin(&s_feed, "0.1.4");
    CHECK(s_feed.dropped);
}

// A touch-down while the update screen is on reaches nothing (pro pod_glue.c pod_ui_touch's `if (u->ota)`): the touch
// task's hits are the frame under it until the render task draws the update frame. After a failure, touches act again.
static void test_update_drops_new_touches(void)
{
    fresh();
    max_feed_update_begin(&s_feed, "0.1.4");
    max_feed_touch(&s_feed, true, 2000);
    CHECK(s_feed.dropped);
    max_feed_touch(&s_feed, false, 2100);
    max_feed_update_failed(&s_feed, 3000);
    max_feed_touch(&s_feed, true, 3100);
    CHECK(!s_feed.dropped);
}

// Review Focus 2: no card takes the glass over the update; after a failure it comes as usual, the notice over it.
static void test_no_card_over_the_update(void)
{
    needs_fresh();
    CHECK(feed(1, (ht_need_t[]){rung(C1)}, 1000));
    max_feed_update_begin(&s_feed, "0.1.4");
    tick(1000);
    CHECK(!s_feed.card.up && screen().kind == MAX_SCREEN_UPDATE);
    max_feed_update_failed(&s_feed, 2000);
    CHECK(tick(2000) && s_feed.card.up);
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_CARD && sc.notice && !strcmp(sc.notice, MAX_UPDATE_FAILED) && sc.notice_bad);
}

// A failure brings back the screen under it, with the failure notice for 3 s; the tick ends it.
static void test_update_failed_brings_back(void)
{
    needs_fresh();
    CHECK(max_feed_open(&s_feed, "a1"));
    max_feed_update_begin(&s_feed, "0.1.4");
    const uint32_t t = 2000;
    max_feed_update_failed(&s_feed, t);
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_AGENT && sc.cell[0] == agent("a1") && !sc.update);
    CHECK(notice_shows(MAX_UPDATE_FAILED) && sc.notice_bad && !s_feed.update.held && !s_feed.update.on);
    CHECK(max_feed_edge(&s_feed, t) <= MAX_NOTICE_MS && max_feed_edge(&s_feed, t + 2000) <= 1000);
    tick(t + 2999);
    CHECK(notice_shows(MAX_UPDATE_FAILED));
    const uint32_t rev = s_model.revision;
    CHECK(tick(t + 3000) && notice_shows(NULL) && s_model.revision != rev);
}

// Review Focus 3: the link lost mid-write. Not connected shows without the notice and voice is free; a relink within
// the notice's 3 s shows it.
static void test_failed_while_unlinked(void)
{
    fresh();
    max_feed_update_begin(&s_feed, "0.1.4");
    max_feed_link(&s_feed, false);
    const uint32_t t = 2000;
    max_feed_update_failed(&s_feed, t);
    CHECK(screen().kind == MAX_SCREEN_UNLINKED && notice_shows(NULL) && !s_feed.update.held);
    max_feed_link(&s_feed, true);
    tick(t + 1000);
    CHECK(screen().kind != MAX_SCREEN_UNLINKED && notice_shows(MAX_UPDATE_FAILED) && screen().notice_bad);
    tick(t + 3000);
    CHECK(notice_shows(NULL));
}

// Review Focus 4: a second fw.offer while one writes runs the gate again; the screen and the hold stay either way.
static void test_second_offer_keeps_the_screen(void)
{
    fresh();
    max_feed_update_begin(&s_feed, "0.1.4");
    CHECK(gate(false) && s_feed.update.on && s_feed.update.held);
    CHECK(!gate(true) && s_feed.update.on && s_feed.update.held && screen().kind == MAX_SCREEN_UPDATE);
}

// The Pro's updated_notice (test_pro_app.py): "Updated to <v>" once, on the first linked screen, for 3 s.
static void test_updated_notice_once(void)
{
    fresh();
    max_feed_link(&s_feed, false);
    max_feed_update_confirmed(&s_feed, "0.1.0");
    tick(30000);
    CHECK(notice_shows(NULL) && !s_feed.notice.text[0]);
    max_feed_link(&s_feed, true);
    CHECK(tick(40000));
    CHECK(notice_shows("Updated to 0.1.0") && !screen().notice_bad);
    tick(42999);
    CHECK(notice_shows("Updated to 0.1.0"));
    tick(43000);
    CHECK(notice_shows(NULL));
    max_feed_link(&s_feed, false);
    max_feed_link(&s_feed, true);
    tick(44000);
    CHECK(notice_shows(NULL));   // once only
    // Already linked: the revision wakes the render task (max_app.c's unlock_redraw), whose tick shows it at once.
    const uint32_t rev = s_model.revision;
    max_feed_update_confirmed(&s_feed, "0.1.0");
    CHECK(s_model.revision != rev);
    CHECK(tick(50000) && notice_shows("Updated to 0.1.0"));
}

// "Updated to" waits for the update screen to go: a notice is never drawn over it.
static void test_updated_notice_not_over_the_update(void)
{
    fresh();
    max_feed_update_begin(&s_feed, "0.1.5");
    max_feed_update_confirmed(&s_feed, "0.1.4");
    tick(5000);
    CHECK(screen().kind == MAX_SCREEN_UPDATE && notice_shows(NULL) && !strcmp(s_feed.update.updated, "0.1.4"));
}

// A Talk or a Reply whose start met the hold backs out with "Updating" (pro_app.c voice_begin_effect).
static void test_talk_backed_out(void)
{
    fresh();
    CHECK(max_feed_open(&s_feed, "a"));
    CHECK(max_talk_start(&s_feed.talk, agent("a"), false, 3000) == MAX_TALK_DO_BEGIN);
    uint32_t vfail = s_feed.talk.vfail;
    max_feed_talk_backed_out(&s_feed, 3010);
    CHECK(s_feed.talk.phase == MAX_TALK_IDLE && !s_feed.talk.begin_pending && s_feed.talk.vfail == vfail + 1);
    CHECK(notice_is(3010, "Updating") && screen().kind == MAX_SCREEN_AGENT);
    // A Talk the link already took down has nothing to say.
    CHECK(max_talk_start(&s_feed.talk, agent("a"), false, 6000) == MAX_TALK_DO_BEGIN);
    max_talk_link_lost(&s_feed.talk);
    vfail = s_feed.talk.vfail;
    max_feed_talk_backed_out(&s_feed, 6010);
    CHECK(!s_feed.talk.begin_pending && s_feed.talk.vfail == vfail && notice_is(6010, NULL));
    // A card's Reply: the card is back on its row, with the words on its line.
    card_short();
    CHECK(max_feed_reply(&s_feed, "c1", false, T_REPLY) == MAX_TALK_DO_BEGIN);
    max_feed_talk_backed_out(&s_feed, T_REPLY + 10);
    CHECK(screen().kind == MAX_SCREEN_CARD && !s_feed.card.replying && s_feed.talk.phase == MAX_TALK_IDLE);
    const char *line = max_feed_card_line(&s_model.needs, ht_needs_page(&s_model.needs), &s_feed.talk, T_REPLY + 10);
    CHECK(line && !strcmp(line, "Updating"));
}

// ---- the daemon's toast (cable `toast`, #5364): the notice's pill over any linked screen, never over the card or Talk --

// It takes the pill for its 3 s on the Overview and an agent's page, and is never Talk's notice nor a voice failure.
static void test_daemon_toast_shows_in_the_notice(void)
{
    fresh();
    uint32_t rev = s_model.revision;
    max_feed_toast(&s_feed, "Queued for a.", 2000);
    CHECK(s_model.revision != rev && notice_shows("Queued for a.") && !screen().notice_bad);
    CHECK(s_feed.talk.vfail == 0 && !s_feed.talk.notice_on);
    CHECK(max_feed_edge(&s_feed, 2000) <= MAX_NOTICE_MS);
    CHECK(max_feed_open(&s_feed, "a") && screen().kind == MAX_SCREEN_AGENT && notice_shows("Queued for a."));
    tick(4999);
    CHECK(notice_shows("Queued for a."));
    rev = s_model.revision;
    CHECK(tick(5000) && notice_shows(NULL) && s_model.revision != rev);
    CHECK(s_feed.talk.vfail == 0);
}

// #5475: a person's action that did not go says "Not sent" in the pill at once, over the card too (the tap was on it),
// for its 3 s: a daemon toast that comes meanwhile waits behind the card and does not take its place; a link drop ends it.
static void test_action_not_sent_shows_at_once(void)
{
    card_short();
    uint32_t rev = s_model.revision;
    max_feed_notice(&s_feed, "Not sent", T_TAKE + 100);
    CHECK(s_model.revision != rev && card_up() && notice_shows("Not sent") && !screen().notice_bad);
    CHECK(s_feed.talk.vfail == 0 && !s_feed.talk.notice_on);
    max_feed_toast(&s_feed, "Sent to a2.", T_TAKE + 150);
    tick(T_TAKE + 200);
    CHECK(card_up() && notice_shows("Not sent"));
    tick(T_TAKE + 3099);
    CHECK(notice_shows("Not sent"));
    tick(T_TAKE + 3100);
    CHECK(notice_shows(NULL));
    // With no card, a daemon toast meanwhile waits out the 3 s, then takes the pill.
    fresh();
    max_feed_notice(&s_feed, "Not sent", 2000);
    max_feed_toast(&s_feed, "Queued for a.", 2100);
    CHECK(notice_shows("Not sent"));
    tick(4999);
    CHECK(notice_shows("Not sent"));
    tick(5000);
    CHECK(notice_shows("Queued for a."));
    fresh();
    max_feed_notice(&s_feed, "Not sent", 2000);
    max_feed_link(&s_feed, false);
    max_feed_link(&s_feed, true);
    CHECK(notice_shows(NULL));
}

// A card up holds it, in no pill; the tick after the card closes shows it for its 3 s.
static void test_daemon_toast_waits_behind_the_card(void)
{
    card_short();
    max_feed_toast(&s_feed, "Sent to a2.", T_TAKE + 100);
    tick(T_TAKE + 200);
    CHECK(card_up() && notice_shows(NULL));
    CHECK(act(POD_A_NEED_ASIDE, "c1", T_TAKE + 700) && !s_feed.card.up);
    const uint32_t rev = s_model.revision;
    CHECK(tick(T_TAKE + 800) && notice_shows("Sent to a2.") && s_model.revision != rev);
    tick(T_TAKE + 3799);
    CHECK(notice_shows("Sent to a2."));
    tick(T_TAKE + 3800);
    CHECK(notice_shows(NULL));
}

// Talk holds it the same way, until Talk is over; a cancel moves no voice failure.
static void test_daemon_toast_waits_behind_talk(void)
{
    fresh();
    CHECK(max_feed_open(&s_feed, "a"));
    listening("a", 3000);
    max_feed_toast(&s_feed, "Queued for a.", 3100);
    tick(3200);
    CHECK(screen().kind == MAX_SCREEN_TALK && notice_shows(NULL));
    const uint32_t vfail = s_feed.talk.vfail;
    CHECK(max_feed_talk_tap(&s_feed, true, false, 3300) == MAX_TALK_DO_CANCEL);
    CHECK(tick(3400) && notice_shows("Queued for a.") && s_feed.talk.vfail == vfail);
}

// One slot: a newer toast replaces the one waiting, which never shows. One that waited past 10 s is dropped.
static void test_daemon_toast_newest_waits_stale_goes(void)
{
    card_short();
    max_feed_toast(&s_feed, "Queued for a2.", T_TAKE + 100);
    max_feed_toast(&s_feed, "Sent to a2.", T_TAKE + 200);
    CHECK(act(POD_A_NEED_ASIDE, "c1", T_TAKE + 700));
    tick(T_TAKE + 700);
    CHECK(notice_shows("Sent to a2."));
    tick(T_TAKE + 3700);
    CHECK(notice_shows(NULL));
    tick(T_TAKE + 3800);
    CHECK(notice_shows(NULL));
    card_short();
    max_feed_toast(&s_feed, "Sent to a2.", T_TAKE);
    CHECK(act(POD_A_NEED_ASIDE, "c1", T_TAKE + 10000));   // ten seconds waiting: still shown
    tick(T_TAKE + 10000);
    CHECK(notice_shows("Sent to a2."));
    card_short();
    max_feed_toast(&s_feed, "Sent to a2.", T_TAKE);
    CHECK(act(POD_A_NEED_ASIDE, "c1", T_TAKE + 10001));   // past it: dropped
    tick(T_TAKE + 10001);
    CHECK(notice_shows(NULL));
    tick(T_TAKE + 11000);
    CHECK(notice_shows(NULL));
}

// A toast already in the pill ends when the card or Talk takes the glass after it; an update's notice stays over them.
static void test_daemon_toast_in_the_pill_ends_under_a_card_or_talk(void)
{
    needs_fresh();
    max_feed_toast(&s_feed, "Sent to a2.", T_TAKE - 100);
    CHECK(notice_shows("Sent to a2."));
    feed(1, (ht_need_t[]){C1}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up() && notice_shows(NULL));
    fresh();
    CHECK(max_feed_open(&s_feed, "a"));
    max_feed_toast(&s_feed, "Queued for a.", 3000);
    CHECK(notice_shows("Queued for a."));
    listening("a", 3100);
    tick(3200);
    CHECK(screen().kind == MAX_SCREEN_TALK && notice_shows(NULL));
    needs_fresh();
    max_feed_update_failed(&s_feed, T_TAKE - 100);
    feed(1, (ht_need_t[]){C1}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up() && notice_shows(MAX_UPDATE_FAILED));
}

// The update screen owns the glass: no pill over it. A drop forgets a toast, waiting or in the pill (the update's
// notices stay for the relink, test_failed_while_unlinked).
static void test_daemon_toast_not_over_the_update_nor_after_a_drop(void)
{
    fresh();
    max_feed_update_begin(&s_feed, "0.1.4");
    max_feed_toast(&s_feed, "Queued for a.", 2000);
    tick(2100);
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_UPDATE && !sc.notice);
    card_short();
    max_feed_toast(&s_feed, "Sent to a2.", T_TAKE + 100);
    max_feed_link(&s_feed, false);
    max_feed_link(&s_feed, true);
    tick(T_TAKE + 200);
    CHECK(screen().kind == MAX_SCREEN_EMPTY && notice_shows(NULL));
    fresh();
    max_feed_toast(&s_feed, "Queued for a.", 2000);
    CHECK(notice_shows("Queued for a."));
    max_feed_link(&s_feed, false);
    max_feed_link(&s_feed, true);
    tick(2100);
    CHECK(notice_shows(NULL));
}

// ---- M4: the bell's done entries (decisions 7 and 8) ------------------------------------------------------

static void done_entry(const char *id, uint32_t at) { pod_model_unread_add(&s_model, id, id, "Fixed it.", 12, at); }

// Review Focus 5: the bell counts the waiting rows and the entries of listed agents that hold no row and do not need you.
static void test_bell_counts_done_entries(void)
{
    fresh();
    done_entry("a", 2000);
    CHECK(screen().waiting == 1);
    done_entry("zz", 2100);   // not listed
    CHECK(screen().waiting == 1);
    max_feed_needs_on(&s_feed, true, true, false);
    feed(1, (ht_need_t[]){need_("w1", "b", HT_NEED_CARD, HT_NEED_VOICE, false)}, 2200);
    done_entry("b", 2300);   // its row lists it
    CHECK(screen().waiting == 2);
    max_feed_needs_on(&s_feed, false, false, false);   // the row went: b's entry counts
    CHECK(screen().waiting == 2);
    max_feed_question(&s_feed, "c", "r1", "Which?");
    done_entry("c", 2400);   // c needs you: its cell opens what it asks
    CHECK(state("c") == MAX_STATE_NEEDS && screen().waiting == 2);
    max_feed_link(&s_feed, false);
    max_feed_link(&s_feed, true);
    static const char *const ids[] = {"a", "b", "c"};
    listed(ids, 3, 3000);
    CHECK(screen().waiting == 0);
}

// No row waits: the bell opens the newest entry's page and reads it, and sends nothing (no card).
static void test_bell_opens_a_done_entry(void)
{
    fresh();
    done_entry("a", 2000);
    done_entry("b", 2100);
    CHECK(max_feed_bell(&s_feed, 3000));
    CHECK(!pod_model_unread_find(&s_model, "b") && pod_model_unread_find(&s_model, "a"));
    CHECK(agent_page("b"));
    max_feed_back(&s_feed);
    CHECK(screen().waiting == 1);
    CHECK(max_feed_bell(&s_feed, 3100));
    CHECK(agent_page("a") && !pod_model_unread_find(&s_model, "a"));
    max_feed_back(&s_feed);
    CHECK(!max_feed_bell(&s_feed, 3200) && screen().waiting == 0);
}

// Decision 7: rows first, as M3's bell; a newer entry waits for the next tap.
static void test_bell_rows_before_entries(void)
{
    needs_fresh();
    feed(1, (ht_need_t[]){C1}, 1000);
    done_entry("a1", 1100);
    CHECK(screen().waiting == 2);
    CHECK(max_feed_bell(&s_feed, 2000) && card_up() && !strcmp(page_id(), "c1"));
    CHECK(pod_model_unread_find(&s_model, "a1"));
}

// The card up on its own opened row, no other row waiting: the bell opens no entry's page under it, and the entry
// waits.
static void test_bell_entry_under_card(void)
{
    card_short();
    done_entry("a1", T_TAKE + 100);
    CHECK(!ht_needs_waiting(&s_model.needs, NULL));
    CHECK(!max_feed_bell(&s_feed, T_TAKE + 200));
    CHECK(pod_model_unread_find(&s_model, "a1") && card_up() && !s_feed.page_open);
}

// Under Talk the bell opens nothing, and the entry waits.
static void test_bell_entry_under_talk(void)
{
    fresh();
    done_entry("b", 900);
    listening("a", 1000);
    CHECK(!max_feed_bell(&s_feed, 2000));
    CHECK(pod_model_unread_find(&s_model, "b") && screen().kind == MAX_SCREEN_TALK);
}

// Decision 8: an agent's page on the glass reads its entry, however it opened; under the card it is not on the glass.
static void test_page_reads_its_entry(void)
{
    fresh();
    done_entry("a", 2000);
    CHECK(max_feed_open(&s_feed, "a"));
    const uint32_t rev = s_model.revision;
    CHECK(screen().kind == MAX_SCREEN_AGENT && !pod_model_unread_find(&s_model, "a"));
    CHECK(s_model.revision != rev);   // the read's own (pod_model_unread_read drops the entry)
    const uint32_t read = s_model.revision;
    CHECK(agent_page("a") && s_model.revision == read);   // once: nothing is left to read
    max_feed_needs_on(&s_feed, true, true, false);
    feed(1, (ht_need_t[]){need_("c1", "b", HT_NEED_CARD, HT_NEED_VOICE, true)}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up());
    done_entry("a", T_TAKE + 100);
    CHECK(screen().kind == MAX_SCREEN_CARD && pod_model_unread_find(&s_model, "a"));
    CHECK(act(POD_A_NEED_ASIDE, "c1", T_TAKE + 700));
    CHECK(agent_page("a") && !pod_model_unread_find(&s_model, "a"));
}

// ---- M4: `tier`, a turn that asked to be told (spec "tier") ---------------------------------------------

// a's turn ends with a two-line recap at 3000, filed by `tier`.
static void told(pod_tier_t tier, bool restore)
{
    max_feed_turn(&s_feed, "a", "started", "", 0, 2000);
    max_feed_summary(&s_feed, "a", "Did it", "Fixed the bug.\nTests pass.", NULL, restore, tier, 3000);
}

static void test_summary_tier_silent(void)
{
    fresh();
    told(POD_TIER_SILENT, false);
    CHECK(!pod_model_unread_find(&s_model, "a") && screen().waiting == 0);
}

// The entry holds the recap as the Pro's Notices joins it, and the turn's time; the bell counts it, and nothing toasts.
static void test_summary_tier_list(void)
{
    fresh();
    told(POD_TIER_LIST, false);
    const pod_unread_t *u = pod_model_unread_find(&s_model, "a");
    char joined[POD_UNREAD_TEXT];
    pod_model_recap_joined(agent("a"), joined, sizeof joined);
    CHECK(u && joined[0] && !strcmp(u->text, joined));
    CHECK(u->elapsed_s == (int32_t)agent("a")->elapsed_s);
    CHECK(screen().toast == NULL && screen().waiting == 1);
}

// Frame 08: a done turn never toasts and never beeps on the Max, whatever its tier.
static void test_summary_tier_alert_is_quiet(void)
{
    fresh();
    told(POD_TIER_ALERT, false);
    CHECK(pod_model_unread_find(&s_model, "a"));
    CHECK(s_feed.toast[0] == 0 && !s_feed.chimed);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW);
}

// A restore is history, never news.
static void test_summary_restore_files_nothing(void)
{
    fresh();
    told(POD_TIER_ALERT, true);
    CHECK(!pod_model_unread_find(&s_model, "a"));
}

// The agent's own page is on the glass: the entry is read in the call, before any screen is derived.
static void test_summary_on_glass_reads_at_once(void)
{
    fresh();
    CHECK(max_feed_open(&s_feed, "a"));
    told(POD_TIER_ALERT, false);
    CHECK(!pod_model_unread_find(&s_model, "a"));
}

// The page of an agent no longer listed is not on the glass (max_feed_screen closes it): a summary for it leaves the
// entry unread. The list's order is cut by hand while the model still holds the agent, the one state where the
// summary reaches an agent the list does not name.
static void test_summary_off_the_list_keeps_the_entry(void)
{
    fresh();
    CHECK(max_feed_open(&s_feed, "a"));
    strcpy(s_feed.order[0], "c");
    s_feed.order_n = 2;   // b, c
    CHECK(agent("a") != NULL);
    told(POD_TIER_LIST, false);
    CHECK(pod_model_unread_find(&s_model, "a"));
}

// Under the update screen the page is not on the glass: a summary for its agent leaves the entry unread until the page
// shows again, after the update fails.
static void test_summary_under_the_update(void)
{
    fresh();
    CHECK(max_feed_open(&s_feed, "a"));
    max_feed_update_begin(&s_feed, "0.1.4");
    told(POD_TIER_LIST, false);
    CHECK(pod_model_unread_find(&s_model, "a"));
    CHECK(screen().kind == MAX_SCREEN_UPDATE && pod_model_unread_find(&s_model, "a"));
    max_feed_update_failed(&s_feed, 4000);
    CHECK(agent_page("a") && !pod_model_unread_find(&s_model, "a"));
}

// The bell opens the told turn's page, its recap, and reads the entry.
static void test_bell_after_tier(void)
{
    fresh();
    told(POD_TIER_LIST, false);
    CHECK(max_feed_bell(&s_feed, 4000));
    CHECK(agent_page("a") && !pod_model_unread_find(&s_model, "a"));
}

// Spec "a new turn covers the recap": the told turn's entry is read when the agent starts again, so the bell neither
// counts it nor opens a Working page with no recap.
static void test_new_turn_reads_the_entry(void)
{
    fresh();
    told(POD_TIER_LIST, false);
    done_entry("b", 3100);
    CHECK(screen().waiting == 2);
    max_feed_turn(&s_feed, "a", "started", "", 0, 4000);
    CHECK(!pod_model_unread_find(&s_model, "a") && screen().waiting == 1);
    CHECK(max_feed_bell(&s_feed, 4100) && agent_page("b"));
    max_feed_back(&s_feed);
    CHECK(!max_feed_bell(&s_feed, 4200) && screen().kind == MAX_SCREEN_OVERVIEW);
}

// A live turn the library reports moves a Done agent on with no turn.started (test_sweep_keeps_done), and covers the
// recap as one does: the told turn's entry is read. The library's idle keeps it.
static void test_sweep_turn_reads_the_entry(void)
{
    static const char *const live[] = {"working", "question"};
    for (int k = 0; k < 2; k++) {
        lib_rows();
        fresh();
        told(POD_TIER_LIST, false);
        page(0, 3, 3500);
        CHECK(pod_model_unread_find(&s_model, "a") && screen().waiting == 1);
        s_lib[0].status = live[k];
        page(0, 3, 4000);
        CHECK(state("a") != MAX_STATE_DONE && !pod_model_unread_find(&s_model, "a") && screen().waiting == 0);
    }
}

// ---- M4: the Apps page (frame 09) ---------------------------------------------------------------------------

static cable_app_t app_(const char *id, const char *name, int count, int waiting, int working)
{
    cable_app_t r = {.count = (uint8_t)count, .waiting = (uint8_t)waiting, .working = (uint8_t)working};
    snprintf(r.id, sizeof r.id, "%s", id);
    snprintf(r.name, sizeof r.name, "%s", name);
    return r;
}

// `n` apps of one agent each, a0, a1, ...: n cards in the daemon's order.
static void apps_of_one(int n, const char *shown)
{
    cable_app_t rows[POD_APPS_MAX];
    for (int i = 0; i < n; i++) {
        char id[CABLE_APP_ID_MAX];
        snprintf(id, sizeof id, "a%d", i);
        rows[i] = app_(id, id, 1, 0, 0);
    }
    max_feed_apps(&s_feed, rows, n, shown);
}

static bool apps_on_glass(void) { return screen().kind == MAX_SCREEN_APPS; }

// Apps opens over the Overview or No agents yet alone, and closes on Back, a link drop, a row that takes the glass
// and an agent's page.
static void test_apps_open_and_close(void)
{
    CHECK(MAX_APPS_PAGES_MAX == 3);
    seven();
    CHECK(max_feed_turn_page(&s_feed, +1) && s_feed.page == 1);
    CHECK(max_feed_apps_open(&s_feed) && apps_on_glass() && s_feed.apps_page == 0);
    max_feed_back(&s_feed);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW && s_feed.page == 1 && !s_feed.apps_open);
    // A link drop and a relink: the Overview.
    fresh();
    CHECK(max_feed_apps_open(&s_feed));
    max_feed_link(&s_feed, false);
    CHECK(screen().kind == MAX_SCREEN_UNLINKED && !s_feed.apps_open);
    max_feed_link(&s_feed, true);
    static const char *const ids[] = {"a", "b", "c"};
    listed(ids, 3, 3000);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW);
    // A row that takes the glass: the card; aside, the Overview.
    needs_fresh();
    CHECK(max_feed_apps_open(&s_feed));
    feed(1, (ht_need_t[]){C1}, T_TAKE);
    CHECK(tick(T_TAKE) && card_up() && !s_feed.apps_open);
    CHECK(act(POD_A_NEED_ASIDE, "c1", T_TAKE + 700));
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW);
    // An agent's page (the bell's, a card's face): the page, and Back from it the Overview.
    fresh();
    CHECK(max_feed_apps_open(&s_feed));
    CHECK(max_feed_open(&s_feed, "a") && agent_page("a") && !s_feed.apps_open);
    max_feed_back(&s_feed);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW);
    // No agents yet opens it too.
    max_feed_init(&s_feed, &s_model);
    max_feed_link(&s_feed, true);
    CHECK(screen().kind == MAX_SCREEN_EMPTY && max_feed_apps_open(&s_feed) && apps_on_glass());
    // Refused, and nothing changes: unlinked, Talk up, a card up, a page open.
    max_feed_init(&s_feed, &s_model);
    CHECK(!max_feed_apps_open(&s_feed) && !s_feed.apps_open);
    fresh();
    listening("a", 1000);
    CHECK(!max_feed_apps_open(&s_feed) && !s_feed.apps_open && screen().kind == MAX_SCREEN_TALK);
    card_short();
    CHECK(!max_feed_apps_open(&s_feed) && !s_feed.apps_open && card_up());
    fresh();
    CHECK(max_feed_open(&s_feed, "a"));
    CHECK(!max_feed_apps_open(&s_feed) && !s_feed.apps_open && agent_page("a"));
}

// Decision 4: the cards are pod_apps_cards' (the harness row first, none without agents), and Shown is the app the
// Overview's column names, the Harness card on the window's tab.
static void test_apps_cards_order(void)
{
    fresh();
    const pro_agent_row_t rows[] = {{.id = "a"}, {.id = "b"}, {.id = "c"}};
    max_feed_agents(&s_feed, rows, 3, true, true, 2000);
    const cable_app_t apps[] = {app_("orca", "Orca", 5, 2, 1), app_("vscode", "VS Code", 2, 0, 1),
                                app_("harness", "Harness", 2, 0, 1), app_("cursor", "Cursor", 0, 0, 0),
                                app_("codex", "Codex", 3, 0, 2)};
    max_feed_apps(&s_feed, apps, 5, "orca");
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pages(&s_feed) == 1);
    max_screen_t sc = screen();
    static const char *const order[] = {"harness", "orca", "vscode", "codex"};
    CHECK(sc.kind == MAX_SCREEN_APPS && sc.app_cards == 4);
    for (int i = 0; i < 4; i++) CHECK(!strcmp(sc.app_card[i]->id, order[i]));
    CHECK(sc.app_shown_card == 1);
    max_feed_agents(&s_feed, rows, 3, false, true, 2100);   // the window's tab
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_APPS && sc.app_shown_card == 0);
}

// Six cards a page; a turn past either end is refused.
static void test_apps_pages(void)
{
    fresh();
    CHECK(max_feed_apps_pages(&s_feed) == 0);
    apps_of_one(9, "");
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pages(&s_feed) == 2);
    max_screen_t sc = screen();
    CHECK(sc.app_cards == 6 && !strcmp(sc.app_card[0]->id, "a0"));
    CHECK(max_feed_apps_turn(&s_feed, +1) && s_feed.apps_page == 1);
    sc = screen();
    CHECK(sc.app_cards == 3 && !strcmp(sc.app_card[0]->id, "a6") && !strcmp(sc.app_card[2]->id, "a8"));
    CHECK(!max_feed_apps_turn(&s_feed, +1) && s_feed.apps_page == 1);
    CHECK(max_feed_apps_turn(&s_feed, -1) && s_feed.apps_page == 0);
    CHECK(!max_feed_apps_turn(&s_feed, -1) && s_feed.apps_page == 0);
    apps_of_one(POD_APPS_MAX, "");
    CHECK(max_feed_apps_pages(&s_feed) == 3);
    static const int cards[] = {6, 6, 4};
    for (int p = 0; p < 3; p++) {
        CHECK(p == 0 || max_feed_apps_turn(&s_feed, +1));
        CHECK(screen().app_cards == cards[p]);
    }
}

// A pick lands on the Overview's first page (decision 5); with Apps closed there is nothing to pick.
static void test_apps_pick(void)
{
    seven();
    CHECK(max_feed_turn_page(&s_feed, +1) && s_feed.page == 1);
    apps_of_one(9, "");
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_turn(&s_feed, +1));
    CHECK(max_feed_apps_pick(&s_feed, "a7"));
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW && s_feed.page == 0 && !s_feed.apps_open);
    CHECK(!max_feed_apps_pick(&s_feed, "a7"));
}

// Review Focus 2: a list that shrinks under the page moves it to its last page, and Shown follows the new list.
static void test_apps_list_changes_under_the_page(void)
{
    fresh();
    const pro_agent_row_t rows[] = {{.id = "a"}, {.id = "b"}, {.id = "c"}};
    max_feed_agents(&s_feed, rows, 3, true, true, 2000);
    apps_of_one(9, "a7");
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_turn(&s_feed, +1));
    CHECK(screen().app_shown_card == 1);
    const cable_app_t four[] = {app_("orca", "Orca", 1, 0, 0), app_("codex", "Codex", 1, 0, 0),
                                app_("vscode", "VS Code", 1, 0, 0), app_("kitty", "kitty", 1, 0, 0)};
    max_feed_apps(&s_feed, four, 4, "vscode");
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_APPS && s_feed.apps_page == 0 && sc.app_cards == 4);
    CHECK(sc.app_shown_card == 2 && !strcmp(sc.app_card[2]->id, "vscode"));
}

// The update screen owns the glass: Apps does not open under it, and nothing changes.
static void test_apps_refused_under_the_update(void)
{
    fresh();
    max_feed_update_begin(&s_feed, "0.1.4");
    CHECK(!max_feed_apps_open(&s_feed) && !s_feed.apps_open && screen().kind == MAX_SCREEN_UPDATE);
}

// Apps open under an update that fails comes back, the failure notice over it.
static void test_apps_back_after_a_failed_update(void)
{
    fresh();
    apps_of_one(9, "");
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_turn(&s_feed, +1));
    max_feed_update_begin(&s_feed, "0.1.4");
    CHECK(screen().kind == MAX_SCREEN_UPDATE);
    max_feed_update_failed(&s_feed, 2000);
    const max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_APPS && s_feed.apps_page == 1 && sc.app_cards == 3);
    CHECK(notice_shows(MAX_UPDATE_FAILED) && sc.notice_bad);
}

// ---- Choose a tab (#5922) -------------------------------------------------------------------------------------------

// A tab of the swarms frame: its id, its name and its members (agentIds), or, with none, the agent count alone, as a
// frame past the cable's 8 KB that dropped the other tabs' agentIds.
typedef struct { const char *id, *name; const char *ids[8]; int agents; } tab_row_t;

static void swarms_of(const tab_row_t *tabs, int n, const char *selected)
{
    static cable_swarm_t items[SWARMS_MAX];
    static cable_swarm_members_t members;
    memset(&members, 0, sizeof members);
    for (int i = 0; i < n; i++) {
        memset(&items[i], 0, sizeof items[i]);
        snprintf(items[i].id, sizeof items[i].id, "%s", tabs[i].id);
        snprintf(items[i].name, sizeof items[i].name, "%s", tabs[i].name);
        int k = 0;
        for (; k < 8 && tabs[i].ids[k]; k++) snprintf(members.id[i][k], ID_MAX, "%s", tabs[i].ids[k]);
        members.count[i] = (uint8_t)k;
        items[i].agents = items[i].panes = k ? k : tabs[i].agents;
    }
    max_feed_swarms(&s_feed, items, n, &members, selected, NULL, 0);
}

// The window's tab (Leader: a, b, c, the daemon's list) and Mobile (d, e): the library's rows bring d and e, members
// of a tab, into the model; d works.
static const tab_row_t LEADER = {"t1", "Leader", {"a", "b", "c"}, 0}, MOBILE = {"t2", "Mobile", {"d", "e"}, 0},
                       RESEARCH = {"t3", "Research", {"a"}, 0};

static void two_tabs(void)
{
    fresh();   // a, b, c: the window's tab
    swarms_of((const tab_row_t[]){LEADER, MOBILE}, 2, "t1");
    const pro_library_row_t rows[] = {
        {.id = "d", .name = "Dee", .engine = "claude", .machine = "", .status = "working", .age_s = 5},
        {.id = "e", .name = "Eve", .engine = "codex", .machine = "", .status = "idle", .age_s = 50},
        {.id = "z", .name = "Zed", .engine = "claude", .machine = "", .status = "working", .age_s = 5},
    };
    max_feed_library(&s_feed, rows, 3, 0, 3, 1500);
    max_feed_turn(&s_feed, "b", "started", "", 0, 1600);
}

static bool tabs_on_glass(void) { return screen().kind == MAX_SCREEN_TABS; }

// Tim on Apps: what an app pick does, then the picker with 2+ tabs; Shown on the frame's selected tab before any pick.
// Each card: the tab's name, its count and its working agents.
static void test_tabs_picker_with_two(void)
{
    two_tabs();
    // A library row adds a tab's member, never another agent (the Overview's list stays the daemon's).
    CHECK(agent("d") && agent("e") && !agent("z") && s_feed.order_n == 3);
    CHECK(s_model.tab_count == 2);
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS));
    CHECK(!s_feed.apps_open && tabs_on_glass());
    const max_screen_t sc = screen();
    CHECK(sc.tab_cards == 2 && sc.tab_shown_card == 0);
    CHECK(!strcmp(sc.tab_card[0]->name, "Leader") && !strcmp(sc.tab_card[1]->name, "Mobile"));
    CHECK(sc.tab_agents[0] == 3 && sc.tab_working[0] == 1 && sc.tab_agents[1] == 2 && sc.tab_working[1] == 1);
    CHECK(!strcmp(max_screen_name(&sc), "tabs"));
}

// A pick lists that tab's agents, by need, under its name in the column (Tim's icon), counted over them; the computer
// is told nothing (the feed has no send: max_app.c's tab_pick sends nothing).
static void test_tabs_pick_lists_the_tab(void)
{
    two_tabs();
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS));
    const uint32_t request = s_feed.sweep.request;
    CHECK(!max_feed_tabs_pick(&s_feed, "nope") && tabs_on_glass());   // a tab that went: nothing changes
    CHECK(max_feed_tabs_pick(&s_feed, "t2"));
    CHECK(!s_feed.tabs_open && !strcmp(s_feed.tab, "t2") && s_feed.sweep.request == request);
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && !strcmp(sc.app_id, POD_APP_HARNESS) && !strcmp(sc.app_name, "Mobile"));
    CHECK(sc.agents == 2 && sc.working == 1 && sc.cells == 2);
    CHECK(!strcmp(sc.cell[0]->id, "d") && !strcmp(sc.cell[1]->id, "e"));
    CHECK(sc.column_tabs);
    const pod_agent_t *list[POD_AGENTS_MAX];
    CHECK(max_feed_list(&s_feed, list, POD_AGENTS_MAX) == 2 && max_feed_pages(&s_feed) == 1);
    // The window's own tab picked: its agents in the frame's order, by need.
    CHECK(max_feed_tabs_open(&s_feed) && max_feed_tabs_pick(&s_feed, "t1"));
    sc = screen();
    CHECK(!strcmp(sc.app_name, "Leader") && sc.agents == 3 && sc.working == 1 && !strcmp(sc.cell[0]->id, "b"));
    // Another app shown on the computer: its ring and its column; the pick stays for when Tim is shown again.
    const pro_agent_row_t rows[] = {{.id = "a"}, {.id = "b"}, {.id = "c"}};
    max_feed_agents(&s_feed, rows, 3, true, true, 2000);
    orca_row("orca");
    sc = screen();
    CHECK(!strcmp(sc.app_name, "Orca") && !sc.column_tabs && !strcmp(s_feed.tab, "t1"));
}

// One tab: no picker, straight to its Overview; its column opens Apps. No window: the Overview as today.
static void test_tabs_one_and_none(void)
{
    fresh();
    swarms_of((const tab_row_t[]){LEADER}, 1, "t1");
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS));
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && !strcmp(sc.app_name, "Leader") && !strcmp(s_feed.tab, "t1"));
    CHECK(!sc.column_tabs && !max_feed_tabs_open(&s_feed) && max_feed_apps_open(&s_feed));
    max_feed_back(&s_feed);
    fresh();
    CHECK(s_model.tab_count == 0);
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS));
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && !strcmp(sc.app_name, "Tim") && !s_feed.tab[0] && !sc.column_tabs);
}

// Back: < on the picker goes to Apps; the column of a picked tab opens the picker, Shown on that tab.
static void test_tabs_back_paths(void)
{
    two_tabs();
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS));
    max_feed_back(&s_feed);
    CHECK(!s_feed.tabs_open && s_feed.apps_open && screen().kind == MAX_SCREEN_APPS && s_feed.apps_page == 0);
    max_feed_back(&s_feed);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW && !strcmp(screen().app_name, "Tim"));
    CHECK(!max_feed_tabs_open(&s_feed));   // no tab picked: the column opens Apps
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS) && max_feed_tabs_pick(&s_feed, "t2"));
    CHECK(max_feed_tabs_open(&s_feed) && tabs_on_glass() && screen().tab_shown_card == 1);
    CHECK(!max_feed_tabs_open(&s_feed) && !max_feed_apps_open(&s_feed));   // already up
    max_feed_back(&s_feed);
    CHECK(screen().kind == MAX_SCREEN_APPS);
    // Picking Tim again shows the picker, Shown on the picked tab.
    CHECK(max_feed_apps_pick(&s_feed, POD_APP_HARNESS) && tabs_on_glass() && screen().tab_shown_card == 1);
}

// The pick follows its tab by id: renamed, it shows the new name; gone from a later frame, the pick drops and the
// Overview is the daemon's list again. Another app's pick drops it; so does a link drop.
static void test_tabs_follow_by_id(void)
{
    two_tabs();
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS) && max_feed_tabs_pick(&s_feed, "t2"));
    const tab_row_t phone = {"t2", "Phone", {"d", "e"}, 0};
    swarms_of((const tab_row_t[]){phone, LEADER}, 2, "t1");
    max_screen_t sc = screen();
    CHECK(!strcmp(sc.app_name, "Phone") && sc.agents == 2 && !strcmp(s_feed.tab, "t2"));
    swarms_of((const tab_row_t[]){LEADER, RESEARCH}, 2, "t1");
    sc = screen();
    CHECK(!s_feed.tab[0] && !strcmp(sc.app_name, "Tim") && sc.agents == 3 && !sc.column_tabs);
    // Another app picked on Apps.
    swarms_of((const tab_row_t[]){LEADER, MOBILE}, 2, "t1");
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS) && max_feed_tabs_pick(&s_feed, "t2"));
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, "orca") && !s_feed.tab[0] && !s_feed.tabs_open);
    // A link drop, the picker up: both go, and the relink shows the Overview.
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS) && max_feed_tabs_pick(&s_feed, "t2"));
    CHECK(max_feed_tabs_open(&s_feed));
    max_feed_link(&s_feed, false);
    CHECK(!s_feed.tab[0] && !s_feed.tabs_open && screen().kind == MAX_SCREEN_UNLINKED && s_model.tab_count == 0);
    max_feed_link(&s_feed, true);
    static const char *const ids[] = {"a", "b", "c"};
    listed(ids, 3, 3000);
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && !strcmp(sc.app_name, "Tim") && s_model.tab_count == 0);
}

// A tab whose agentIds the frame dropped shows its count, and lists what the model holds of it: nothing.
static void test_tabs_without_ids(void)
{
    two_tabs();
    const tab_row_t big = {"t9", "Big", {NULL}, 7};
    swarms_of((const tab_row_t[]){LEADER, big}, 2, "t1");
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS));
    max_screen_t sc = screen();
    CHECK(sc.tab_cards == 2 && sc.tab_agents[1] == 7 && sc.tab_working[1] == 0);
    CHECK(max_feed_tabs_pick(&s_feed, "t9"));
    sc = screen();
    CHECK(sc.kind == MAX_SCREEN_EMPTY && !strcmp(sc.app_name, "Big") && sc.agents == 0 && sc.column_tabs);
    CHECK(max_feed_tabs_open(&s_feed) && tabs_on_glass());
}

// Another tab's members are held for their states alone: a summary of theirs files no bell entry, which would take one
// of the bell's sixteen slots from an agent it counts. The picked tab's agents and the daemon's list file theirs.
static void test_tabs_summary_of_another_tab_files_nothing(void)
{
    two_tabs();
    max_feed_summary(&s_feed, "d", "Did it", "Fixed the bug.", NULL, false, POD_TIER_LIST, 3000);
    CHECK(agent("d") && !pod_model_unread_find(&s_model, "d"));
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS) && max_feed_tabs_pick(&s_feed, "t2"));
    max_feed_summary(&s_feed, "e", "Did it", "Fixed the bug.", NULL, false, POD_TIER_LIST, 3100);
    max_feed_summary(&s_feed, "a", "Did it", "Fixed the bug.", NULL, false, POD_TIER_LIST, 3200);
    CHECK(pod_model_unread_find(&s_model, "e") && pod_model_unread_find(&s_model, "a"));
}

// The window's tab with tiles: a member the frame names with no tile is not in the window, so neither the card's count
// nor the pick's list holds it.
static void test_tabs_card_counts_its_tiles(void)
{
    two_tabs();
    static cable_swarm_t items[2];
    static cable_swarm_members_t members;
    static cable_tile_t tiles[3];
    memset(items, 0, sizeof items);
    memset(&members, 0, sizeof members);
    memset(tiles, 0, sizeof tiles);
    const char *leader[] = {"a", "b", "c", "e"};   // e: named, on no tile
    snprintf(items[0].id, sizeof items[0].id, "t1");
    snprintf(items[0].name, sizeof items[0].name, "Leader");
    for (int k = 0; k < 4; k++) snprintf(members.id[0][k], ID_MAX, "%s", leader[k]);
    members.count[0] = 4;
    items[0].agents = items[0].panes = 3;
    snprintf(items[1].id, sizeof items[1].id, "t2");
    snprintf(items[1].name, sizeof items[1].name, "Mobile");
    snprintf(members.id[1][0], ID_MAX, "d");
    members.count[1] = 1;
    items[1].agents = items[1].panes = 1;
    for (int k = 0; k < 3; k++) {
        tiles[k] = (cable_tile_t){.x1 = (int16_t)(k * 333), .y1 = 0, .x2 = (int16_t)(k * 333 + 333), .y2 = 1000};
        snprintf(tiles[k].agent_id, ID_MAX, "%s", leader[k]);
    }
    max_feed_swarms(&s_feed, items, 2, &members, "t1", tiles, 3);
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS));
    max_screen_t sc = screen();
    CHECK(sc.tab_cards == 2 && sc.tab_agents[0] == 3);
    CHECK(max_feed_tabs_pick(&s_feed, "t1"));
    sc = screen();
    CHECK(sc.agents == 3);
}

// A member the frame names before the list brings it is placed once the list or a library row holds it.
static void test_tabs_follow_the_roster(void)
{
    lib_rows();
    fresh();
    CHECK(due(1000) && s_off == 0);   // the link's sweep, its first page out
    max_feed_library_sent(&s_feed, true, 1000);
    CHECK(!due(1050));
    // A frame that changes who is in a tab asks the library again at once, for the members it does not hold.
    swarms_of((const tab_row_t[]){LEADER, MOBILE}, 2, "t1");
    CHECK(due(1100) && s_off == 0);
    max_feed_library_sent(&s_feed, true, 1100);
    swarms_of((const tab_row_t[]){LEADER, MOBILE}, 2, "t1");   // the same frame again: nothing new to look up
    CHECK(!due(1150));
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS) && max_feed_tabs_pick(&s_feed, "t2"));
    CHECK(screen().kind == MAX_SCREEN_EMPTY);
    const pro_agent_row_t rows[] = {{.id = "a"}, {.id = "b"}, {.id = "c"}, {.id = "d"}};
    max_feed_agents(&s_feed, rows, 4, false, true, 1200);
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && sc.agents == 1 && !strcmp(sc.cell[0]->id, "d"));
}

// With a tab picked, the agent page, its frozen order and swipes, the bell and Back walk the tab's agents.
static void test_tabs_page_and_bell(void)
{
    two_tabs();
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS) && max_feed_tabs_pick(&s_feed, "t2"));
    CHECK(max_feed_open(&s_feed, "e") && agent_page("e"));
    CHECK(!max_feed_open(&s_feed, "a"));   // not in the tab's list
    CHECK(s_feed.frozen_n == 2 && !strcmp(s_feed.frozen[0], "d") && !strcmp(s_feed.frozen[1], "e"));
    CHECK(!strcmp(step(+1), "d") && !strcmp(step(+1), "e"));
    max_feed_back(&s_feed);
    max_screen_t sc = screen();
    CHECK(sc.kind == MAX_SCREEN_OVERVIEW && !strcmp(sc.app_name, "Mobile"));
    // A finished turn of e asked to be told: the bell counts it and opens its page; a's, off the list, it does not.
    max_feed_summary(&s_feed, "e", NULL, "Shipped", NULL, false, POD_TIER_LIST, 3000);
    max_feed_summary(&s_feed, "a", NULL, "Shipped", NULL, false, POD_TIER_LIST, 3100);
    sc = screen();
    CHECK(sc.waiting == 1);
    CHECK(max_feed_bell(&s_feed, 3200) && agent_page("e"));
    // On the page, a summary of its agent is read at once: the page is on the glass.
    max_feed_summary(&s_feed, "e", NULL, "Again", NULL, false, POD_TIER_LIST, 3300);
    max_feed_back(&s_feed);
    CHECK(screen().waiting == 0);
}

// The picker closes as Apps does: an agent's page or a card taking the glass; it opens over nothing else.
static void test_tabs_picker_closes(void)
{
    two_tabs();
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS) && tabs_on_glass());
    CHECK(max_feed_open(&s_feed, "a") && agent_page("a") && !s_feed.tabs_open);
    max_feed_back(&s_feed);
    // A card that takes the glass.
    max_feed_needs_on(&s_feed, true, true, false);
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS) && tabs_on_glass());
    feed(1, (ht_need_t[]){need_("n1", "a", HT_NEED_CARD, HT_NEED_VOICE, true)}, 5000);
    CHECK(tick(5000) && card_up() && !s_feed.tabs_open);
}

// Six cards a page, swiped as Apps; the Shown card on its page.
static void test_tabs_pages(void)
{
    fresh();
    tab_row_t tabs[8];
    char ids[8][8], names[8][8];
    for (int i = 0; i < 8; i++) {
        snprintf(ids[i], sizeof ids[i], "t%d", i);
        snprintf(names[i], sizeof names[i], "Tab %d", i);
        tabs[i] = (tab_row_t){ids[i], names[i], {"a"}, 0};
    }
    swarms_of(tabs, 8, "t7");
    CHECK(max_feed_tabs_pages(&s_feed) == 2);
    CHECK(!max_feed_tabs_turn(&s_feed, +1));   // not open
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS));
    max_screen_t sc = screen();
    CHECK(sc.tab_cards == 6 && sc.tab_shown_card == -1 && !strcmp(sc.tab_card[0]->id, "t0"));
    CHECK(max_feed_tabs_turn(&s_feed, +1) && s_feed.tabs_page == 1 && !max_feed_tabs_turn(&s_feed, +1));
    sc = screen();
    CHECK(sc.tab_cards == 2 && sc.tab_shown_card == 1 && !strcmp(sc.tab_card[1]->id, "t7"));
    CHECK(max_feed_tabs_turn(&s_feed, -1) && !max_feed_tabs_turn(&s_feed, -1));
}

// ---- following the computer's focus (#5959) ------------------------------------------------------------------------

// The pane focused in Tim: its agent's page, from the Overview or another page, as the Pro's pod_ui_focus. Nothing goes
// back to the computer (the feed has no send).
static void test_focus_opens_the_page(void)
{
    fresh();
    CHECK(max_feed_focus(&s_feed, "b", 2000) && agent_page("b"));
    CHECK(max_feed_focus(&s_feed, "c", 2100) && agent_page("c"));
    CHECK(s_feed.frozen_n == 3);
    CHECK(!max_feed_focus(&s_feed, "c", 2200) && agent_page("c"));   // already there: no change
    CHECK(!max_feed_focus(&s_feed, "", 2300) && !max_feed_focus(&s_feed, NULL, 2300) && agent_page("c"));
}

// The person is driving: a finger down, or a touch within MAX_FOLLOW_QUIET_MS, drops the focus (not kept for later).
static void test_focus_waits_for_the_hand(void)
{
    fresh();
    max_feed_touch(&s_feed, true, 2000);
    CHECK(!max_feed_focus(&s_feed, "b", 2100) && screen().kind == MAX_SCREEN_OVERVIEW);
    max_feed_touch(&s_feed, false, 2200);
    CHECK(!max_feed_focus(&s_feed, "b", 2200 + MAX_FOLLOW_QUIET_MS - 1) && screen().kind == MAX_SCREEN_OVERVIEW);
    CHECK(max_feed_focus(&s_feed, "b", 2200 + MAX_FOLLOW_QUIET_MS) && agent_page("b"));
}

// A card, Talk and the update keep the glass: the focus is dropped under them.
static void test_focus_not_over_a_card_talk_or_update(void)
{
    card_short();
    CHECK(!max_feed_focus(&s_feed, "a3", T_TAKE + 5000) && card_up() && !s_feed.page_open);
    fresh();
    CHECK(max_feed_open(&s_feed, "a"));
    CHECK(max_talk_start(&s_feed.talk, agent("a"), false, 2000) == MAX_TALK_DO_BEGIN);
    CHECK(!max_feed_focus(&s_feed, "b", 2100) && !strcmp(s_feed.page_agent, "a"));
    fresh();
    max_feed_update_begin(&s_feed, "0.1.4");
    CHECK(!max_feed_focus(&s_feed, "b", 2000) && !s_feed.page_open);
}

// The computer's focus wins over the Max's own tab pick: an agent outside the picked tab drops the pick, and its page
// opens in the window's list. One inside it opens in the tab's list, the pick kept.
static void test_focus_over_a_tab_pick(void)
{
    two_tabs();
    CHECK(max_feed_apps_open(&s_feed) && max_feed_apps_pick(&s_feed, POD_APP_HARNESS) && max_feed_tabs_pick(&s_feed, "t2"));
    CHECK(max_feed_focus(&s_feed, "e", 2000) && agent_page("e") && !strcmp(s_feed.tab, "t2"));
    CHECK(max_feed_focus(&s_feed, "a", 2100) && agent_page("a") && !s_feed.tab[0]);
    max_feed_back(&s_feed);
    CHECK(screen().kind == MAX_SCREEN_OVERVIEW && screen().agents == 3 && !screen().column_tabs);
}

// An agent the Max does not hold yet: kept for MAX_FOLLOW_PENDING_MS and opened when the list brings it; later, dropped.
static void test_focus_waits_for_the_agent(void)
{
    fresh();
    CHECK(!max_feed_focus(&s_feed, "d", 2000) && !s_feed.page_open);
    static const char *const four[] = {"a", "b", "c", "d"};
    listed(four, 4, 2000 + MAX_FOLLOW_PENDING_MS - 1);
    CHECK(agent_page("d"));
    fresh();
    CHECK(!max_feed_focus(&s_feed, "d", 2000));
    listed(four, 4, 2000 + MAX_FOLLOW_PENDING_MS + 1);
    CHECK(!s_feed.page_open);
    // A link drop forgets it, and an unlinked Max follows nothing.
    fresh();
    CHECK(!max_feed_focus(&s_feed, "d", 2000));
    max_feed_link(&s_feed, false);
    max_feed_link(&s_feed, true);
    listed(four, 4, 2100);
    CHECK(!s_feed.page_open);
    max_feed_link(&s_feed, false);
    CHECK(!max_feed_focus(&s_feed, "a", 2200) && !s_feed.page_open);
}

int main(void)
{
    test_agents();
    test_full_list_keeps_what_it_names();
    test_agents_order_revision();
    test_turn_unknown();
    test_started_and_verb();
    test_r1_heartbeat();
    test_r2_verb();
    test_r3_activity();
    test_r4_step();
    test_error();
    test_summary();
    test_question();
    test_needs_row();
    test_offline();
    test_link_drop();
    test_order();
    test_pages();
    test_page_kept_and_clamped();
    test_screen();
    test_screen_working();
    test_screen_name();
    test_screen_pages_of_nine();
    test_sweep_full();
    test_sweep_statuses();
    test_sweep_keeps_done();
    test_sweep_new_agent();
    test_sweep_stall_and_retry();
    test_sweep_no_advance();
    test_sweep_wrap();
    test_sweep_drop();
    test_sweep_relink_while_up();
    test_sweep_relink_same_computer();
    test_page_open();
    test_page_frozen_order();
    test_page_arriving();
    test_page_leaving();
    test_page_swipe_drawn();
    test_page_one_agent();
    test_page_back();
    test_page_link();
    test_why_not_talk();
    test_page_talk();
    test_recap_drag();
    test_recap_scroll_survives_a_settled_turn();
    test_recap_scroll_resets();
    test_card_letter_geometry();
    test_card_keeps_the_cut_ellipsis();
    test_card_take_and_guards();
    test_card_ring_returns_true();
    test_card_row_gone_closes();
    test_card_needs_off();
    test_card_link_down_forgets_rows();
    test_card_relink_rows_quiet();
    test_card_text_asks();
    test_card_text_cleaned();
    test_card_text_959_bytes();
    test_card_clarify_unanswered();
    test_card_dead_time();
    test_card_drop_on_row_change();
    test_card_page_closes_by_itself();
    test_card_down_clears_clarify_shut();
    test_card_waiting_count();
    test_toast_under_finger();
    test_toast_until_take();
    test_toast_while_talking();
    test_no_toast_when_idle();
    test_no_toast_over_card();
    test_no_toast_without_take();
    test_toast_row_gone();
    test_toast_open();
    test_bell_opens_the_newest();
    test_bell_none();
    test_chime();
    test_chime_unconfirmed();
    test_needs_off_no_toast_no_bell_no_chime();
    test_cell_need_row();
    test_cell_open();
    test_cell_open_row_gone();
    test_card_x_aside();
    test_card_dismiss();
    test_card_back_to_apps();
    test_card_stale_tap_after_close();
    test_card_tap_letter_opens();
    test_card_tap_pane_row();
    test_card_turn();
    test_card_drag_scrolls();
    test_card_stale_hit();
    test_card_act_refuses_reply();
    test_clarify_sending();
    test_clarify_ok_face();
    test_clarify_failed_line();
    test_clarify_timeout();
    test_clarify_unsent();
    test_clarify_fast_answer();
    test_menu_pick_then_send();
    test_menu_unsent();
    test_menu_stale_pick();
    test_clarify_after_glass_moved();
    test_link_down_ends_the_clarify();
    test_reply_up();
    test_card_act_refuses_talk();
    test_reply_skips_the_talk_gate();
    test_reply_every_end();
    test_reply_notice_drag();
    test_reply_reached();
    test_reply_unheard_again();
    test_row_gone_under_reply();
    test_link_down_ends_the_reply();
    test_needs_off_ends_the_reply();
    test_openers_refuse_under_talk();
    test_toast_during_reply();
    test_update_gate();
    test_update_end_gate();
    test_update_screen_owns_the_glass();
    test_update_versions_cut();
    test_update_drops_the_contact();
    test_update_drops_new_touches();
    test_no_card_over_the_update();
    test_update_failed_brings_back();
    test_failed_while_unlinked();
    test_second_offer_keeps_the_screen();
    test_updated_notice_once();
    test_updated_notice_not_over_the_update();
    test_talk_backed_out();
    test_daemon_toast_shows_in_the_notice();
    test_action_not_sent_shows_at_once();
    test_daemon_toast_waits_behind_the_card();
    test_daemon_toast_waits_behind_talk();
    test_daemon_toast_newest_waits_stale_goes();
    test_daemon_toast_not_over_the_update_nor_after_a_drop();
    test_daemon_toast_in_the_pill_ends_under_a_card_or_talk();
    test_bell_counts_done_entries();
    test_bell_opens_a_done_entry();
    test_bell_rows_before_entries();
    test_bell_entry_under_card();
    test_bell_entry_under_talk();
    test_page_reads_its_entry();
    test_summary_tier_silent();
    test_summary_tier_list();
    test_summary_tier_alert_is_quiet();
    test_summary_restore_files_nothing();
    test_summary_on_glass_reads_at_once();
    test_summary_off_the_list_keeps_the_entry();
    test_summary_under_the_update();
    test_bell_after_tier();
    test_new_turn_reads_the_entry();
    test_sweep_turn_reads_the_entry();
    test_apps_open_and_close();
    test_apps_cards_order();
    test_apps_pages();
    test_apps_pick();
    test_apps_list_changes_under_the_page();
    test_apps_refused_under_the_update();
    test_apps_back_after_a_failed_update();
    test_tabs_picker_with_two();
    test_tabs_pick_lists_the_tab();
    test_tabs_one_and_none();
    test_tabs_back_paths();
    test_tabs_follow_by_id();
    test_tabs_without_ids();
    test_tabs_summary_of_another_tab_files_nothing();
    test_tabs_card_counts_its_tiles();
    test_tabs_follow_the_roster();
    test_tabs_page_and_bell();
    test_tabs_picker_closes();
    test_tabs_pages();
    test_focus_opens_the_page();
    test_focus_waits_for_the_hand();
    test_focus_not_over_a_card_talk_or_update();
    test_focus_over_a_tab_pick();
    test_focus_waits_for_the_agent();
    printf("test_max_feed: %d checks passed\n", checks);
    return 0;
}
