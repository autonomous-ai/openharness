// The rest screen (#5465, #5553): what the glass shows 10 min unchanged while no Needs you card is open. The clock
// (24-hour), the date and how many agents work, nothing else: no clock before the daemon's clock frame has set the
// time, counts only (no agent's name or words), no hits.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_model.h"
#include "pod/pod_view_shared.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)
enum { K_TEXT = 1 };

static ht_scene_t S;
static pod_out_frame_t F;
static pod_model_t M;
static const uint32_t T0 = 100000u;

static void fresh(void) { memset(&F, 0, sizeof F); ht_scene_clear(&S, ht_rgb(0)); F.scene = &S; }

static int texts(const char *out[], int max)
{
    int n = 0;
    for (int i = 0; i < S.count && n < max; i++)
        if (S.runs[i].pro_kind == K_TEXT) out[n++] = S.runs[i].text;
    return n;
}

static bool shows(const char *t)
{
    const char *all[32];
    const int n = texts(all, 32);
    for (int i = 0; i < n; i++) if (!strcmp(all[i], t)) return true;
    return false;
}

// Two agents work and one waits on a question; their names and words must never reach the rest screen.
static void model(void)
{
    pod_model_reset(&M);
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "fw", "firmware-pro", "claude", "studio");
    pod_model_agent(&M, "be", "backend", "codex", "studio");
    pod_model_agent(&M, "cli", "harness-cli", "claude", "studio");
    pod_model_agents_end(&M);
    pod_model_link(&M, true);
    pod_model_turn(&M, "fw", "activity", "Flashing the touch driver", 20, T0);
    pod_model_turn(&M, "be", "activity", "Running the cable tests", 20, T0);
    pod_model_question(&M, "cli", "Ship it now?");
}

static void test_the_clock_the_date_and_the_count(void)
{
    model();
    pod_model_wall(&M, 1796812920u, 0, T0);   // 10:42 UTC on Wed 9 Dec 2026, as the old StandBy goldens
    fresh();
    ph_view_rest(&F, &M, T0 + 60000u);
    CHECK(shows("10") && shows(":") && shows("43"));   // hours, colon and minutes: three runs
    CHECK(shows("Wed 9 Dec"));
    CHECK(shows("2 working"));
    CHECK(F.hit_count == 0);
    const char *all[32];
    const int n = texts(all, 32);
    CHECK(n == 5);   // nothing else: no name, no question, no words
    for (int i = 0; i < n; i++) CHECK(!strstr(all[i], "firmware") && !strstr(all[i], "backend") && !strstr(all[i], "Ship"));
}

static void test_no_clock_before_the_time_is_set(void)
{
    model();   // the daemon's clock frame has not come yet
    fresh();
    ph_view_rest(&F, &M, T0);
    CHECK(!shows(":") && !shows("Wed 9 Dec"));
    CHECK(shows("2 working"));
    const char *all[8];
    CHECK(texts(all, 8) == 1);
}

static void test_nobody_working_shows_no_count(void)
{
    model();
    pod_model_wall(&M, 1796812920u, 0, T0);
    pod_model_turn(&M, "fw", "done", NULL, 0, T0);
    pod_model_turn(&M, "be", "done", NULL, 0, T0);
    fresh();
    ph_view_rest(&F, &M, T0);
    const char *all[8];
    CHECK(texts(all, 8) == 4);   // the clock's three runs and the date: an equaliser would suggest work that is not there
    CHECK(!shows("0 working"));
}

static void test_the_link_down_shows_no_count(void)
{
    model();
    pod_model_wall(&M, 1796812920u, 0, T0);
    pod_model_link(&M, false);   // the count may be untrue while the link is down
    fresh();
    ph_view_rest(&F, &M, T0);
    CHECK(!shows("2 working"));
}

int main(void)
{
    test_the_clock_the_date_and_the_count();
    test_no_clock_before_the_time_is_set();
    test_nobody_working_shows_no_count();
    test_the_link_down_shows_no_count();
    printf("test_pod_rest: %d checks passed\n", checks);
    return 0;
}
