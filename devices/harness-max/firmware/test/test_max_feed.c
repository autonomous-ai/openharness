// The cable's callbacks into the Pod model (main/app/max_feed.c): the list the daemon sends, the Pro's turn rules
// (R1-R4), recaps, questions, Needs you rows, the state each agent shows on the Overview, the list's order by need,
// its pages, the screen it describes and the library sweep.
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "max_feed.h"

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
    for (int i = 0; i < POD_AGENTS_MAX; i++) max_feed_summary(&s_feed, ids[i], NULL, "Shipped", NULL, false, 2000);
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
    max_feed_summary(&s_feed, "a", "Did it", "Line one\nLine two", NULL, false, 3000);
    CHECK(state("a") == MAX_STATE_DONE);
    CHECK(agent("a")->recap_lines == 2 && !strcmp(agent("a")->recap, "Line one"));

    // A restore is history: it ends no turn.
    max_feed_turn(&s_feed, "b", "started", "", 0, 3100);
    max_feed_summary(&s_feed, "b", NULL, "Older", NULL, true, 3200);
    CHECK(state("b") == MAX_STATE_WORKING);

    max_feed_summary(&s_feed, "c", "done", NULL, NULL, false, 3300);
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
    max_feed_needs_on(&s_feed, true, false);
    ht_need_t row = {.kind = HT_NEED_WAIT};
    strcpy(row.id, "n1");
    strcpy(row.agent, "b");
    strcpy(row.text, "Allow\n  this?");
    max_feed_needs(&s_feed, &row, 1, 1, 2000);
    CHECK(state("b") == MAX_STATE_NEEDS);
    CHECK(!strcmp(pod_model_asks(&s_model, agent("b")), "Allow this?"));
    CHECK(state("a") == MAX_STATE_RESTING);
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
    CHECK(sc.page == 1);
    CHECK(sc.cells == 3 && !strcmp(sc.cell[0]->id, "w1"));

    CHECK(max_feed_turn_page(&s_feed, +1) && s_feed.page == 2);
    static const char *const four[] = {"r1", "d1", "w1", "q1"};
    listed(four, 4, 4000);
    max_feed_screen(&s_feed, &sc);
    CHECK(sc.pages == 2 && sc.page == 1 && s_feed.page == 1);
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
    CHECK(sc.pages == 3 && sc.page == 0);
    CHECK(sc.cells == 3 && !strcmp(sc.cell[0]->id, "q1") && !strcmp(sc.cell[2]->id, "w1"));
    CHECK(sc.cell_state[0] == MAX_STATE_NEEDS && sc.cell_state[2] == MAX_STATE_WORKING);
    static const max_state_t dots[] = {MAX_STATE_NEEDS, MAX_STATE_NEEDS, MAX_STATE_WORKING, MAX_STATE_FAILED,
                                       MAX_STATE_DONE, MAX_STATE_RESTING, MAX_STATE_OFFLINE};
    CHECK(sc.dots == 7);
    for (int i = 0; i < sc.dots; i++) CHECK(sc.dot[i] == dots[i]);
    CHECK(sc.asking_pages == 0x1);

    max_feed_agents(&s_feed, rows, 7, false, true, 5100);   // the window's tab
    max_feed_screen(&s_feed, &sc);
    CHECK(!strcmp(sc.app_id, "") && !strcmp(sc.app_name, "Harness"));

    max_feed_agents(&s_feed, rows, 7, true, true, 5200);
    orca_row("zed");   // a shown app the rows do not hold
    max_feed_screen(&s_feed, &sc);
    CHECK(!strcmp(sc.app_id, "") && !strcmp(sc.app_name, "Harness"));
}

// Nine agents, four asking: the dots stop at eight, and the asking agents ring pages 0 and 1.
static void test_screen_dots_cap(void)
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
    CHECK(sc.agents == 9 && sc.pages == 3);
    CHECK(sc.dots == MAX_DOTS_MAX);
    CHECK(sc.dot[3] == MAX_STATE_NEEDS && sc.dot[4] == MAX_STATE_RESTING && sc.dot[7] == MAX_STATE_RESTING);
    CHECK(sc.asking_pages == 0x3);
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
    max_feed_summary(&s_feed, "a", "Did it", "Line one", NULL, false, 3000);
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
    test_screen_dots_cap();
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
    printf("test_max_feed: %d checks passed\n", checks);
    return 0;
}
