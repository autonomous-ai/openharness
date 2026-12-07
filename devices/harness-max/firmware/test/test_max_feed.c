// The cable's callbacks into the Pod model (main/app/max_feed.c): the list the daemon sends, the Pro's turn rules
// (R1-R4), recaps, questions, Needs you rows, and the state each agent shows on the Overview.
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

int main(void)
{
    test_agents();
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
    printf("test_max_feed: %d checks passed\n", checks);
    return 0;
}
