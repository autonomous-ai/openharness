// Host test for the app helpers (main/pod/pod_apps.c) on a model alone: the Max's Apps page reads them without pod_view, and the Pro's Live.
#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "pod/pod_apps.h"

static int checks;
#define CHECK(c) do { assert(c); checks++; } while (0)

static pod_model_t M;

// The daemon's app list, ids and counts in its order, Harness's ring shown.
static void rows(const char *const ids[], const uint8_t counts[], int n) {
    pod_app_t r[POD_APPS_MAX];
    memset(r, 0, sizeof r);
    for (int i = 0; i < n; i++) {
        snprintf(r[i].id, sizeof r[i].id, "%s", ids[i]);
        r[i].count = counts[i];
    }
    pod_model_reset(&M);
    pod_model_apps(&M, r, n, POD_APP_HARNESS);
}
// pod_apps_cards' indices as "{a,b,...}".
static const char *cards(void) {
    static char b[96];
    uint8_t c[POD_APPS_MAX];
    int n = pod_apps_cards(&M, c, POD_APPS_MAX), k = 0;
    b[k++] = '{';
    for (int i = 0; i < n; i++) k += snprintf(b + k, sizeof b - k, "%s%d", i ? "," : "", c[i]);
    b[k++] = '}'; b[k] = 0;
    return b;
}

static void test_cards_harness_first(void) {
    static const char *const ids[] = {"orca", "vscode", "harness", "cursor"};
    static const uint8_t counts[] = {2, 1, 1, 3};
    rows(ids, counts, 4);
    CHECK(!strcmp(cards(), "{2,0,1,3}"));
}
static void test_cards_skip_empty(void) {
    static const char *const ids[] = {"harness", "orca", "vscode"};
    static const uint8_t counts[] = {0, 0, 2};
    rows(ids, counts, 3);
    CHECK(!strcmp(cards(), "{2}"));
    rows(NULL, NULL, 0);
    CHECK(pod_apps_cards(&M, NULL, 0) == 0 && !strcmp(cards(), "{}"));
}
// 16 rows, Harness the daemon's last: Harness's card leads, the others follow in the daemon's order.
static void sixteen(void) {
    static char names[POD_APPS_MAX][16];
    const char *ids[POD_APPS_MAX];
    uint8_t counts[POD_APPS_MAX];
    for (int i = 0; i < POD_APPS_MAX; i++) {
        snprintf(names[i], sizeof names[i], "app%d", i);
        ids[i] = names[i];
        counts[i] = 1;
    }
    ids[POD_APPS_MAX - 1] = POD_APP_HARNESS;
    rows(ids, counts, POD_APPS_MAX);
}
static void test_cards_sixteen(void) {
    sixteen();
    uint8_t c[POD_APPS_MAX];
    CHECK(pod_apps_cards(&M, c, POD_APPS_MAX) == 16 && c[0] == 15);
    for (int i = 1; i < 16; i++) CHECK(c[i] == i - 1);
}
static void test_cards_cap(void) {
    sixteen();
    uint8_t c[POD_APPS_MAX];
    memset(c, 0xee, sizeof c);
    CHECK(pod_apps_cards(&M, c, 6) == 16);
    CHECK(c[0] == 15 && c[1] == 0 && c[5] == 4 && c[6] == 0xee);   // 6 written, nothing past cap
    CHECK(pod_apps_cards(&M, NULL, 0) == 16);
}

// test_pod_nav.c's fixtures: fresh() with its two tabs, k_apps, Harness's ring shown and apps.switch on.
static const pod_app_t k_apps[3] = {{"harness", "Harness", 4, 1, 1}, {"codex", "ChatGPT", 2, 0, 1}, {"vscode", "VS Code", 3, 1, 0}};
static void fresh_apps(void) {
    pod_model_reset(&M);
    pod_model_agent(&M, "a1", "Alpha", "claude", "mac");
    pod_model_agent(&M, "a2", "Beta", "codex", "mac");
    pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
    pod_model_agent(&M, "a4", "Delta", "claude", "box");
    pod_model_agents_end(&M);
    static const char *x[] = {"a1", "a2", "a3"}, *y[] = {"a4"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 1};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 1, 1}};
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);
    pod_model_link(&M, true);
    pod_model_apps_switch(&M, true);
    pod_model_apps(&M, k_apps, 3, "harness");
}
static void test_moved_helpers_link_here(void) {
    fresh_apps();
    CHECK(!strcmp(cards(), "{0,1,2}"));
    pod_model_agent_app(&M, "a2", "codex", POD_CAPS_ALL);
    pod_model_agent_app(&M, "a3", "codex", POD_CAPS_ALL);
    pod_model_agent_app(&M, "a4", "vscode", POD_CAPS_ALL);
    pod_model_apps(&M, k_apps, 3, "codex");
    const pod_agent_t *a1 = pod_model_find(&M, "a1"), *a2 = pod_model_find(&M, "a2");
    CHECK(pod_in_app(a2, "codex") && !pod_in_app(a2, "vscode") && !pod_in_app(a2, POD_APP_HARNESS) && !pod_in_app(a2, ""));
    CHECK(pod_in_app(a1, POD_APP_HARNESS) && !pod_in_app(a1, "codex") && !pod_in_app(a1, ""));   // one that says no app is our own
    pod_model_agent_app(&M, "a1", POD_APP_HARNESS, POD_CAPS_ALL);
    CHECK(pod_in_app(a1, POD_APP_HARNESS));                                                        // and so is one that says it is
}

int main(void) {
    test_cards_harness_first();
    test_cards_skip_empty();
    test_cards_sixteen();
    test_cards_cap();
    test_moved_helpers_link_here();
    printf("Pod apps: PASS (%d checks)\n", checks);
    return 0;
}
