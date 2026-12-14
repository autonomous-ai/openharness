// Host test for the Pod model (main/pod/pod_model.c). Pure C: no clock, no ESP-IDF.
#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "pod/pod_model.h"
#include "pod/home/ph.h"   // ph_room_scene, ph_card_scene: the scene a working agent plays

static int checks;
#define CHECK(c) do { assert(c); checks++; } while (0)

static bool utf8_ok(const char *s) {
    const unsigned char *p = (const unsigned char *)s;
    while (*p) {
        int n = *p < 0x80 ? 0 : (*p >> 5) == 6 ? 1 : (*p >> 4) == 14 ? 2 : (*p >> 3) == 30 ? 3 : -1;
        if (n < 0) return false;
        p++;
        while (n--) { if ((*p & 0xC0) != 0x80) return false; p++; }
    }
    return true;
}

static pod_model_t M;

static void fresh(void) {
    pod_model_reset(&M);
    pod_model_agent(&M, "a1", "Alpha", "claude", "mac");
    pod_model_agent(&M, "a2", "Beta", "codex", "mac");
    pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
    pod_model_agents_end(&M);
}

static void pod_model_test_states(void) {
    fresh();
    CHECK(M.agent_count == 3);
    const pod_agent_t *a = pod_model_find(&M, "a1");
    CHECK(a && !strcmp(a->name, "Alpha") && !strcmp(a->engine, "claude") && !strcmp(a->machine, "mac"));
    CHECK(pod_model_find(&M, "zz") == NULL);
    CHECK(pod_model_state(&M, a, 0) == POD_IDLE);

    // Each status's state, and the failed flag after it: `failed` raises it (the Pro draws a failed turn from the flag),
    // `finished` lowers it (a newer turn ended well), a new turn's `working` too, and the others leave it as it was.
    const char *ls[][3] = {{"idle", "I", "0"}, {"working", "W", "0"}, {"question", "A", "0"}, {"finished", "D", "0"},
                           {"failed", "I", "1"}, {"paused", "I", "1"}, {"offline", "I", "1"}, {"idle", "I", "1"},
                           {"finished", "D", "0"}, {"failed", "I", "1"}, {"working", "W", "0"}};
    uint32_t t = 100;
    for (unsigned i = 0; i < sizeof ls / sizeof ls[0]; i++, t += 10) {
        pod_model_library_status(&M, "a1", ls[i][0], t);
        pod_state_t want = ls[i][1][0] == 'W' ? POD_WORKING : ls[i][1][0] == 'A' ? POD_ASKING
                         : ls[i][1][0] == 'D' ? POD_DONE : POD_IDLE;
        CHECK(pod_model_state(&M, a, t) == want);
        CHECK(a->failed == (ls[i][2][0] == '1'));
    }

    pod_model_turn(&M, "a2", "started", NULL, 0, 1000);
    a = pod_model_find(&M, "a2");
    CHECK(pod_model_state(&M, a, 1000) == POD_WORKING);
    CHECK(a->since_ms == 1000 && a->activity[0] == 0);
    pod_model_turn(&M, "a2", "activity", "Reading files", 7, 1500);
    CHECK(pod_model_state(&M, a, 1500) == POD_WORKING && !strcmp(a->activity, "Reading files") && a->elapsed_s == 7);
    CHECK(a->since_ms == 1000);
    pod_model_turn(&M, "a2", "started", NULL, 0, 2000);
    CHECK(a->activity[0] == 0 && a->since_ms == 2000);
    pod_model_turn(&M, "a2", "done", NULL, 0, 2500);
    CHECK(pod_model_state(&M, a, 2500) == POD_DONE);
    pod_model_turn(&M, "a2", "error", NULL, 0, 3000);
    CHECK(pod_model_state(&M, a, 3000) == POD_IDLE);

    // question
    pod_model_turn(&M, "a3", "started", NULL, 0, 10);
    pod_model_question(&M, "a3", "Delete the build folder?");
    a = pod_model_find(&M, "a3");
    CHECK(a->state == POD_ASKING && !strcmp(a->question, "Delete the build folder?"));
    pod_model_question_close(&M, "a3");
    CHECK(a->state == POD_WORKING);
    pod_model_turn(&M, "a3", "done", NULL, 0, 20);
    pod_model_question_close(&M, "a3");           // not asking: unchanged
    CHECK(a->state == POD_DONE);
    // long question: clamped on a codepoint boundary
    char q[2000]; q[0] = 0;
    for (int i = 0; i < 150; i++) strcat(q, "Đồng ý?");
    pod_model_question(&M, "a3", q);
    CHECK(strlen(a->question) < sizeof a->question && utf8_ok(a->question) && a->state == POD_ASKING);
    pod_model_question(&M, "nobody", "x");        // unknown id: ignored, no crash
}

// No expiry for a real turn (owner decision 7.1): a long tool call with no events stays Working. Only the Pod's own
// send waits POD_SENT_WAIT_MS for its turn.
static void pod_model_test_stale_busy(void) {
    fresh();
    pod_model_library_status(&M, "a1", "working", 1000);
    const pod_agent_t *a = pod_model_find(&M, "a1");
    CHECK(pod_model_state(&M, a, 1000 + 900000) == POD_WORKING);
    pod_model_question(&M, "a1", "ok?");
    CHECK(pod_model_state(&M, a, 900000) == POD_ASKING);
    // A send: Working at once, Idle again when no turn event came in 30 s.
    const pod_agent_t *b = pod_model_find(&M, "a2");
    pod_model_sent(&M, "a2", 2000);
    CHECK(b->sent && pod_model_state(&M, b, 2000 + POD_SENT_WAIT_MS) == POD_WORKING);
    CHECK(pod_model_state(&M, b, 2000 + POD_SENT_WAIT_MS + 1) == POD_IDLE);
    CHECK(b->has_act && b->act_ms == 2000);                              // a task: Recent lists it
    pod_model_library_status(&M, "a2", "idle", 3000);                   // an older sweep does not undo the send
    pod_model_library_row(&M, "a2", "Beta", "codex", "mac", "finished", -1, 3500);
    CHECK(b->state == POD_WORKING && b->sent);
    pod_model_turn(&M, "a2", "started", NULL, 0, 5000);                 // its turn: the daemon speaks for it now
    CHECK(!b->sent && pod_model_state(&M, b, 5000 + 900000) == POD_WORKING);
    pod_model_turn(&M, "a2", "done", NULL, 0, 6000);
    CHECK(pod_model_state(&M, b, 6000) == POD_DONE);
    // A sweep's working is the turn too.
    const pod_agent_t *c = pod_model_find(&M, "a3");
    pod_model_sent(&M, "a3", 7000);
    pod_model_library_status(&M, "a3", "working", 8000);
    CHECK(!c->sent && pod_model_state(&M, c, 8000 + 900000) == POD_WORKING);
    // A send to an asking agent (the answer) starts its turn; the question asks until the daemon closes it.
    pod_model_sent(&M, "a1", 9000);
    CHECK(a->state == POD_WORKING && !strcmp(a->question, "ok?") && pod_model_state(&M, a, 9000) == POD_ASKING);
    pod_model_sent(&M, "nobody", 9000);   // unknown: ignored
}

static void pod_model_test_library_vs_turn_order(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_library_status(&M, "a1", "idle", 100);
    pod_model_turn(&M, "a1", "started", NULL, 0, 200);      // newer turn beats older library
    CHECK(pod_model_state(&M, a, 200) == POD_WORKING);
    pod_model_library_status(&M, "a1", "idle", 150);        // older library arrives late: ignored
    CHECK(pod_model_state(&M, a, 200) == POD_WORKING);
    pod_model_library_status(&M, "a1", "finished", 300);    // newer library beats the turn
    CHECK(pod_model_state(&M, a, 300) == POD_DONE && a->event_ms == 300);
    pod_model_turn(&M, "a1", "activity", "late", 3, 250);   // older turn event: ignored
    CHECK(pod_model_state(&M, a, 300) == POD_DONE && a->activity[0] == 0);
    pod_model_turn(&M, "a1", "started", NULL, 0, 300);      // same ms: the later call wins
    CHECK(pod_model_state(&M, a, 300) == POD_WORKING);
}

// A turn that failed while the Pro missed its turn.error (unplugged, or not booted yet): the library's row is all that
// says so. Its `failed` raises the flag the Pro draws a failed turn from, as a redraw; `finished` lowers it.
static void pod_model_test_library_failed(void) {
    fresh();
    pod_model_library_begin(&M);
    pod_model_library_row(&M, "n1", "New", "claude", "mac", "failed", 5, 1000);   // a new agent
    pod_model_library_end(&M);
    const pod_agent_t *n = pod_model_find(&M, "n1");
    CHECK(n && n->state == POD_IDLE && n->failed);

    // a1 was working when the Pro was unplugged; plugged in again, the row says its turn failed.
    pod_model_turn(&M, "a1", "started", NULL, 0, 2000);
    const pod_agent_t *a = pod_model_find(&M, "a1");
    unsigned rev = M.revision;
    pod_model_library_row(&M, "a1", "Alpha", "claude", "mac", "failed", 1, 3000);
    CHECK(a->state == POD_IDLE && a->failed && M.revision != rev);
    rev = M.revision;
    pod_model_library_row(&M, "a1", "Alpha", "claude", "mac", "failed", 1, 4000);   // the same row again: no change
    CHECK(a->failed && M.revision == rev);
    pod_model_library_row(&M, "a1", "Alpha", "claude", "mac", "idle", 1, 5000);     // idle keeps it
    CHECK(a->failed);
    pod_model_library_row(&M, "a1", "Alpha", "claude", "mac", "finished", 1, 6000);
    CHECK(a->state == POD_DONE && !a->failed);
    pod_model_library_row(&M, "a1", "Alpha", "claude", "mac", "failed", 1, 5500);    // older than the agent's last event
    CHECK(a->state == POD_DONE && !a->failed);

    // A Pod send to the failed agent starts a turn the daemon has not heard of yet: the library's `failed`, sent again
    // meanwhile, is older news than the send (sweep_applies), on either path, and neither ends it nor raises the flag.
    pod_model_library_row(&M, "a1", "Alpha", "claude", "mac", "failed", 1, 7000);
    CHECK(a->state == POD_IDLE && a->failed);
    pod_model_sent(&M, "a1", 8000);
    CHECK(a->state == POD_WORKING && !a->failed);
    pod_model_library_row(&M, "a1", "Alpha", "claude", "mac", "failed", 1, 9000);
    pod_model_library_status(&M, "a1", "failed", 9500);
    CHECK(a->state == POD_WORKING && a->sent && !a->failed);
    pod_model_turn(&M, "a1", "done", NULL, 0, 10000);
    pod_model_library_status(&M, "a1", "failed", 9900);   // a status older than the agent's last event
    CHECK(a->state == POD_DONE && !a->failed);
}

static const char *ids_a[] = {"a1", "a2"};
static const char *ids_b[] = {"a3", "ghost", "a1"};
static const char *ids_c[] = {"a2"};

static void pod_model_test_tabs_with_ids(void) {
    fresh();
    cable_swarm_t it[3] = {{"s1", "Build", 2, 2}, {"s2", "Docs", 3, 3}, {"s3", "Solo", 1, 1}};
    const char *const *ids[3] = {ids_a, ids_b, ids_c};
    uint8_t cnt[3] = {2, 3, 1};
    cable_tile_t tiles[2] = {{0, 0, 500, 1000, "a1"}, {500, 0, 1000, 1000, "a2"}};
    uint32_t rev = M.revision;
    pod_model_swarms(&M, it, ids, cnt, 3, "s1", tiles, 2);
    CHECK(M.revision > rev);
    CHECK(M.tab_count == 3 && M.selected == 0);
    CHECK(!strcmp(M.tabs[0].id, "s1") && !strcmp(M.tabs[0].name, "Build"));
    CHECK(M.tabs[0].members_known && M.tabs[0].count == 2 && M.tabs[0].panes == 2);
    CHECK(M.tabs[0].agent[0] == 0 && M.tabs[0].agent[1] == 1);
    CHECK(M.tabs[0].has_rects && M.tabs[0].rect[1].x1 == 500 && M.tabs[0].rect[1].x2 == 1000);
    CHECK(M.tabs[1].members_known && M.tabs[1].count == 3 && !M.tabs[1].has_rects);
    CHECK(M.tabs[1].agent[0] == 2 && M.tabs[1].agent[1] == -1 && M.tabs[1].agent[2] == 0);
    CHECK(M.tabs[2].agent[0] == 1 && M.tabs[2].count == 1);
    // selecting another tab moves the rects
    rev = M.revision;
    pod_model_swarms(&M, it, ids, cnt, 3, "s2", NULL, 0);
    CHECK(M.revision > rev && M.selected == 1 && !M.tabs[0].has_rects && !M.tabs[1].has_rects);
    // the same feed again changes nothing
    rev = M.revision;
    pod_model_swarms(&M, it, ids, cnt, 3, "s2", NULL, 0);
    CHECK(M.revision == rev);
}

static void pod_model_test_no_agent_ids(void) {
    fresh();
    cable_swarm_t it[2] = {{"s1", "Build", 2, 2}, {"s2", "Docs", 3, 4}};
    cable_tile_t tiles[3] = {{0, 0, 500, 1000, "a2"}, {500, 0, 1000, 500, ""}, {500, 500, 1000, 1000, "a3"}};
    pod_model_swarms(&M, it, NULL, NULL, 2, "s1", tiles, 3);
    CHECK(M.tab_count == 2 && M.selected == 0);
    CHECK(!M.tabs[1].members_known && M.tabs[1].count == 3 && M.tabs[1].panes == 4);
    CHECK(M.tabs[0].members_known && M.tabs[0].has_rects);
    CHECK(M.tabs[0].agent[0] == 1 && M.tabs[0].agent[1] == -1 && M.tabs[0].agent[2] == 2);
    CHECK(M.tabs[0].rect[2].y1 == 500);
    // counts of 0 behave like absent
    const char *const *ids[2] = {NULL, NULL};
    uint8_t cnt[2] = {0, 0};
    pod_model_swarms(&M, it, ids, cnt, 2, "s2", NULL, 0);
    CHECK(!M.tabs[0].members_known && !M.tabs[1].members_known && M.selected == 1);
}

// A tab with only shells or viewers (agents 0) is left out of the list; the window's tab among them marks none current.
static void pod_model_test_hides_agentless_tabs(void) {
    fresh();
    cable_swarm_t it[4] = {{"s1", "Shell", 0, 1}, {"s2", "Build", 2, 2}, {"s3", "Empty", 0, 0}, {"s4", "Solo", 1, 1}};
    const char *const *ids[4] = {NULL, ids_a, NULL, ids_c};
    uint8_t cnt[4] = {0, 2, 0, 1};
    pod_model_swarms(&M, it, ids, cnt, 4, "s4", NULL, 0);
    CHECK(M.tab_count == 2 && !strcmp(M.tabs[0].id, "s2") && !strcmp(M.tabs[1].id, "s4"));
    CHECK(M.selected == 1 && M.tabs[0].agent[0] == 0);
    pod_model_swarms(&M, it, ids, cnt, 4, "s1", NULL, 0);
    CHECK(M.tab_count == 2 && M.selected == 2);
    // the window's tab with an agent tile is kept even when the daemon's count says 0
    cable_tile_t tiles[2] = {{0, 0, 500, 1000, ""}, {500, 0, 1000, 1000, "a2"}};
    pod_model_swarms(&M, it, ids, cnt, 4, "s1", tiles, 2);
    CHECK(M.tab_count == 3 && M.selected == 0 && !strcmp(M.tabs[0].id, "s1") && M.tabs[0].has_rects);
    // no tab with an agent: an empty list
    pod_model_swarms(&M, it, ids, cnt, 1, "s1", NULL, 0);
    CHECK(M.tab_count == 0 && M.selected == 0);
}

static void pod_model_test_shared_agent(void) {
    fresh();
    cable_swarm_t it[2] = {{"s1", "One", 2, 2}, {"s2", "Two", 2, 2}};
    static const char *x[] = {"a1", "a2"}, *y[] = {"a1", "a3"};
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {2, 2};
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);
    CHECK(M.tabs[0].agent[0] == 0 && M.tabs[1].agent[0] == 0);
    CHECK(M.tabs[0].agent[1] == 1 && M.tabs[1].agent[1] == 2);
    // more members than panes: capped at POD_PANES_MAX
    char names[30][8];
    const char *many[30];
    for (int i = 0; i < 30; i++) { snprintf(names[i], 8, "a%d", i); many[i] = names[i]; }
    const char *const *ids2[1] = {many};
    uint8_t c2[1] = {30};
    cable_swarm_t one[1] = {{"s1", "One", 30, 30}};
    pod_model_swarms(&M, one, ids2, c2, 1, "s1", NULL, 0);
    CHECK(M.tabs[0].count == POD_PANES_MAX);
}

static void pod_model_test_recap_lines(void) {
    fresh();
    pod_model_recap(&M, "a1", "A. B! C?", false);
    const pod_agent_t *a = pod_model_find(&M, "a1");
    CHECK(a->recap_lines == 3);
    CHECK(!strcmp(a->recap + a->line_at[0], "A.") && !strcmp(a->recap + a->line_at[1], "B!") &&
          !strcmp(a->recap + a->line_at[2], "C?"));
    pod_model_recap(&M, "a1", "Fixed the bug.\nAdded a test. Tidy 3.5 version", false);
    CHECK(a->recap_lines == 3 && !strcmp(a->recap + a->line_at[1], "Added a test.") &&
          !strcmp(a->recap + a->line_at[2], "Tidy 3.5 version"));
    pod_model_recap(&M, "a1", "", false);
    CHECK(a->recap_lines == 0);
    // opens on recap: done or idle with a recap
    pod_model_recap(&M, "a1", "Done it.", false);
    pod_model_library_status(&M, "a1", "finished", 10);
    CHECK(pod_model_opens_on_recap(&M, a));
    pod_model_library_status(&M, "a1", "idle", 11);
    CHECK(pod_model_opens_on_recap(&M, a));
    pod_model_library_status(&M, "a1", "working", 12);
    CHECK(!pod_model_opens_on_recap(&M, a));
    pod_model_library_status(&M, "a1", "idle", 13);
    CHECK(!pod_model_opens_on_recap(&M, pod_model_find(&M, "a2")));   // idle, no recap
}

static void pod_model_test_recap_cut(void) {
    fresh();
    char buf[1800]; buf[0] = 0;
    for (int i = 1; i <= POD_RECAP_LINES + 4; i++) { char s[32]; snprintf(s, sizeof s, "Sentence %d here. ", i); strcat(buf, s); }
    pod_model_recap(&M, "a1", buf, false);
    const pod_agent_t *a = pod_model_find(&M, "a1");
    CHECK(a->recap_lines == POD_RECAP_LINES);
    const char *last = a->recap + a->line_at[POD_RECAP_LINES - 1];
    size_t n = strlen(last);
    CHECK(a->recap_cut && n >= 3 && strcmp(last + n - 3, "\xE2\x80\xA6"));   // no "…" glyph: the view draws "..."
    char want[32]; snprintf(want, sizeof want, "Sentence %d here.", POD_RECAP_LINES);
    CHECK(!strncmp(last, want, strlen(want)));
    // fewer sentences than the cap: nothing dropped, no ellipsis
    pod_model_recap(&M, "a1", "One. Two. Three. Four. Five. Six. Seven. Eight.", false);
    last = a->recap + a->line_at[7];
    CHECK(a->recap_lines == 8 && !strcmp(last, "Eight.") && !a->recap_cut);
    // a source cut marker is stripped and flagged: the daemon's old " +", and a trailing "…"
    pod_model_recap(&M, "a1", "It renamed the module and then +", false);
    CHECK(a->recap_cut && !strcmp(a->recap, "It renamed the module and then"));
    pod_model_recap(&M, "a1", "It renamed the module and then\xE2\x80\xA6", false);
    CHECK(a->recap_cut && !strcmp(a->recap, "It renamed the module and then"));
    pod_model_recap(&M, "a1", "Whole sentence.", false);
    CHECK(!a->recap_cut);

    // ~3 KB of Vietnamese in one long sentence
    static char vi[4000]; vi[0] = 0;
    while (strlen(vi) < 3000) strcat(vi, "Tôi đã sửa lỗi đăng nhập và thêm bài kiểm tra mới cho phần thanh toán, ");
    pod_model_recap(&M, "a1", vi, false);
    CHECK(a->recap_lines >= 1);
    size_t total = a->line_at[a->recap_lines - 1] + strlen(a->recap + a->line_at[a->recap_lines - 1]) + 1;
    CHECK(total <= POD_RECAP_BYTES);
    CHECK(utf8_ok(a->recap));
    last = a->recap + a->line_at[a->recap_lines - 1];
    n = strlen(last);
    CHECK(a->recap_cut && utf8_ok(last));
    // many short Vietnamese sentences with multibyte chars at the budget edge
    static char vs[9000]; vs[0] = 0;
    for (int i = 0; i < 150; i++) strcat(vs, "Đã xong ấy nhé! ");
    pod_model_recap(&M, "a1", vs, false);
    CHECK(a->recap_lines == POD_RECAP_LINES && a->recap_cut && utf8_ok(a->recap));
    // every line start lies inside the buffer and is a codepoint boundary
    for (int i = 0; i < a->recap_lines; i++) CHECK(a->line_at[i] < POD_RECAP_BYTES && utf8_ok(a->recap + a->line_at[i]));
}

static void pod_model_test_agents_end_drops(void) {
    fresh();
    cable_swarm_t it[1] = {{"s1", "One", 3, 3}};
    static const char *x[] = {"a1", "a2", "a3"};
    const char *const *ids[1] = {x};
    uint8_t cnt[1] = {3};
    pod_model_swarms(&M, it, ids, cnt, 1, "s1", NULL, 0);
    pod_model_recap(&M, "a3", "Keep me.", false);
    uint32_t rev = M.revision;
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "a1", "Alpha", "claude", "mac");
    pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
    pod_model_agents_end(&M);
    CHECK(M.revision > rev && M.agent_count == 2);
    CHECK(pod_model_find(&M, "a2") == NULL && pod_model_find(&M, "a3") != NULL);
    CHECK(pod_model_find(&M, "a3")->recap_lines == 1);        // survivors keep their state
    CHECK(M.tabs[0].agent[0] == 0 && M.tabs[0].agent[1] == -1 && M.tabs[0].agent[2] == 1);  // indices remapped
    // a full resend changes nothing
    rev = M.revision;
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "a1", "Alpha", "claude", "mac");
    pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
    pod_model_agents_end(&M);
    CHECK(M.revision == rev);
    // working list in roster order
    pod_model_library_status(&M, "a3", "working", 5);
    pod_model_library_status(&M, "a1", "question", 6);
    const pod_agent_t *w[POD_AGENTS_MAX];
    int n = pod_model_working(&M, w, POD_AGENTS_MAX);
    CHECK(n == 2 && !strcmp(w[0]->id, "a1") && !strcmp(w[1]->id, "a3"));
    CHECK(pod_model_working(&M, w, 1) == 1);
    // link flag
    rev = M.revision;
    pod_model_link(&M, true);
    CHECK(M.linked && M.revision > rev);
    rev = M.revision;
    pod_model_link(&M, true);
    CHECK(M.revision == rev);
}

static void pod_model_test_restore_vs_live(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_recap(&M, "a1", "Old history. Older.", true);          // a restore fills an empty recap
    CHECK(a->recap_lines == 2);
    pod_model_recap(&M, "a1", "Live one.", false);                   // a live summary replaces it
    CHECK(a->recap_lines == 1 && !strcmp(a->recap, "Live one."));
    uint32_t rev = M.revision;
    pod_model_recap(&M, "a1", "Late restore of old history.", true); // and a later restore never overwrites it
    CHECK(a->recap_lines == 1 && !strcmp(a->recap, "Live one.") && M.revision == rev);
    pod_model_recap(&M, "a1", "Newer live.", false);
    CHECK(!strcmp(a->recap, "Newer live."));
    pod_model_recap(&M, "a2", "R1.", true);                          // a second restore replaces a restore
    pod_model_recap(&M, "a2", "R2.", true);
    CHECK(!strcmp(pod_model_find(&M, "a2")->recap, "R2."));
}


// ---- the library as a second roster source ---------------------------------------------------------------

static void pod_model_test_library_row_adds(void) {
    fresh();   // a1..a3 come from the tab
    uint32_t rev = M.revision;
    pod_model_library_row(&M, "b1", "Delta", "codex", "box", "working", 30, 1000);
    const pod_agent_t *b = pod_model_find(&M, "b1");
    CHECK(b && M.agent_count == 4 && M.revision > rev);
    CHECK(!strcmp(b->name, "Delta") && !strcmp(b->engine, "codex") && !strcmp(b->machine, "box"));
    CHECK(b->src == POD_SRC_LIBRARY && pod_model_state(&M, b, 1000) == POD_WORKING);
    // a row for a tab agent adds the source, fills only what is empty, and applies the status
    pod_model_agent(&M, "e1", "Eps", "", "");
    pod_model_library_row(&M, "e1", "Other", "claude", "mac", "question", 5, 1100);
    const pod_agent_t *e = pod_model_find(&M, "e1");
    CHECK(e->src == (POD_SRC_TAB | POD_SRC_LIBRARY) && !strcmp(e->name, "Eps"));
    CHECK(!strcmp(e->engine, "claude") && !strcmp(e->machine, "mac") && e->state == POD_ASKING);
    // the same row again changes nothing
    rev = M.revision;
    pod_model_library_row(&M, "b1", "Delta", "codex", "box", "working", 31, 1200);
    CHECK(M.revision == rev && M.agent_count == 5);
    // an empty id is no agent
    pod_model_library_row(&M, "", "x", "y", "z", "idle", 0, 1300);
    CHECK(M.agent_count == 5);
}

static void pod_model_test_agents_end_keeps_library(void) {
    fresh();
    pod_model_library_row(&M, "a1", "Alpha", "claude", "mac", "idle", 1, 10);   // a1 in both sources
    pod_model_library_row(&M, "b1", "Delta", "codex", "box", "idle", 1, 10);    // library only
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "a3", "Gamma", "gemini", "box");
    pod_model_agents_end(&M);                       // the window changed tab: a1, a2 leave the TAB source
    CHECK(pod_model_find(&M, "a3") && pod_model_find(&M, "b1"));
    const pod_agent_t *a1 = pod_model_find(&M, "a1");
    CHECK(a1 && a1->src == POD_SRC_LIBRARY);        // still listed by the library
    CHECK(pod_model_find(&M, "a2") == NULL);        // tab only: gone
    CHECK(M.agent_count == 3);
}

static void pod_model_test_library_sweep_drops_stale(void) {
    pod_model_reset(&M);
    pod_model_library_begin(&M);
    pod_model_library_row(&M, "b1", "B1", "claude", "", "idle", 1, 10);
    pod_model_library_row(&M, "b2", "B2", "claude", "", "idle", 1, 10);
    pod_model_library_end(&M);
    CHECK(M.agent_count == 2);
    pod_model_agent(&M, "t1", "T1", "claude", "");   // also on the tab
    pod_model_library_row(&M, "t1", "T1", "claude", "", "idle", 1, 20);
    pod_model_agents_end(&M);
    pod_model_library_begin(&M);
    pod_model_library_row(&M, "b2", "B2", "claude", "", "working", 1, 30);
    uint32_t rev = M.revision;
    pod_model_library_end(&M);                      // b1 and t1 were not in the sweep
    CHECK(M.revision > rev);
    CHECK(pod_model_find(&M, "b1") == NULL);
    CHECK(pod_model_find(&M, "b2") && pod_model_state(&M, pod_model_find(&M, "b2"), 30) == POD_WORKING);
    const pod_agent_t *t1 = pod_model_find(&M, "t1");
    CHECK(t1 && t1->src == POD_SRC_TAB);            // the tab still lists it
    // the tabs follow the compaction
    static const char *ids[] = {"b2"};
    static const char *const *lists[] = {ids};
    uint8_t counts[] = {1};
    cable_swarm_t sw = {.agents = 1, .panes = 1};
    snprintf(sw.id, sizeof sw.id, "s0");
    pod_model_swarms(&M, &sw, lists, counts, 1, "s0", NULL, 0);
    CHECK(M.tabs[0].agent[0] == (int8_t)(pod_model_find(&M, "b2") - M.agents));
    pod_model_library_begin(&M);
    pod_model_library_end(&M);                      // an empty sweep drops b2
    CHECK(pod_model_find(&M, "b2") == NULL && M.tabs[0].agent[0] == -1 && M.agent_count == 1);
}

static void pod_model_test_library_cap_preference(void) {
    pod_model_reset(&M);
    char id[8];
    // 32 library agents m0..m31: m0 is a tab member, every one idle with age 100+i s (m31 the oldest)
    static char mem[1][POD_PANES_MAX][ID_MAX];
    static const char *memp[1][POD_PANES_MAX];
    static const char *const *lists[1];
    snprintf(mem[0][0], ID_MAX, "m0");
    snprintf(mem[0][1], ID_MAX, "x-member");        // a member that is not in the roster yet
    memp[0][0] = mem[0][0]; memp[0][1] = mem[0][1]; lists[0] = memp[0];
    uint8_t counts[] = {2};
    cable_swarm_t sw = {.agents = 2, .panes = 2};
    snprintf(sw.id, sizeof sw.id, "s0");
    pod_model_swarms(&M, &sw, lists, counts, 1, "s0", NULL, 0);
    pod_model_library_begin(&M);
    for (int i = 0; i < POD_AGENTS_MAX; i++) {
        snprintf(id, sizeof id, "m%d", i);
        pod_model_library_row(&M, id, id, "claude", "", "idle", 100 + i, 10);
    }
    CHECK(M.agent_count == POD_AGENTS_MAX);
    // an old idle stranger does not get in
    pod_model_library_row(&M, "old", "old", "claude", "", "idle", 99999, 10);
    CHECK(pod_model_find(&M, "old") == NULL && M.agent_count == POD_AGENTS_MAX);
    // a more recent idle one replaces the oldest (m31)
    pod_model_library_row(&M, "fresh", "fresh", "claude", "", "idle", 1, 10);
    CHECK(pod_model_find(&M, "fresh") && pod_model_find(&M, "m31") == NULL);
    // a working one replaces the oldest idle (m30), though it is the older of the two
    pod_model_library_row(&M, "busy", "busy", "claude", "", "working", 50000, 10);
    CHECK(pod_model_find(&M, "busy") && pod_model_find(&M, "m30") == NULL);
    // a tab member replaces the lowest-ranked non-member even though it is idle and old
    pod_model_library_row(&M, "x-member", "xm", "claude", "", "idle", 99999, 10);
    CHECK(pod_model_find(&M, "x-member") && pod_model_find(&M, "m29") == NULL);
    // members are never the ones to go: m0 is oldest-but-one and still here
    CHECK(pod_model_find(&M, "m0") && M.agent_count == POD_AGENTS_MAX);
    // a tab agent (agents.*) always makes room, evicting a library-only one
    pod_model_agent(&M, "tabby", "tabby", "claude", "");
    CHECK(pod_model_find(&M, "tabby") && M.agent_count == POD_AGENTS_MAX);
}

// A full roster of window agents: the next ring's new agents take the places of the ones it has not re-sent, which
// agents.end drops anyway (they used to find no room and stay missing until the list changed again).
static void ring_of(const char *prefix, int from, int to) {
    char id[16];
    for (int i = from; i < to; i++) {
        snprintf(id, sizeof id, "%s%d", prefix, i);
        pod_model_agent(&M, id, id, "claude", "mac");
    }
}
static int present(const char *prefix, int from, int to) {
    char id[16];
    int n = 0;
    for (int i = from; i < to; i++) {
        snprintf(id, sizeof id, "%s%d", prefix, i);
        n += pod_model_find(&M, id) != NULL;
    }
    return n;
}
static void pod_model_test_full_ring_replaced(void) {
    pod_model_reset(&M);
    pod_model_agents_begin(&M);
    ring_of("r", 0, POD_AGENTS_MAX);
    pod_model_agents_end(&M);
    CHECK(M.agent_count == POD_AGENTS_MAX);
    pod_model_agents_begin(&M);
    ring_of("n", 0, POD_AGENTS_MAX);
    pod_model_agents_end(&M);
    CHECK(present("n", 0, POD_AGENTS_MAX) == POD_AGENTS_MAX);
    CHECK(present("r", 0, POD_AGENTS_MAX) == 0);
    CHECK(M.agent_count == POD_AGENTS_MAX);
}
static void pod_model_test_full_ring_mixed(void) {
    pod_model_reset(&M);
    pod_model_agents_begin(&M);
    ring_of("r", 0, POD_AGENTS_MAX);
    pod_model_agents_end(&M);
    // ring 2 re-sends half of ring 1, then as many new ones: there is no free room, so each takes an unsent one's place
    const int half = POD_AGENTS_MAX / 2;
    pod_model_agents_begin(&M);
    ring_of("r", 0, half);
    ring_of("n", 0, half);
    pod_model_agents_end(&M);
    CHECK(present("r", 0, half) == half);
    CHECK(present("n", 0, half) == half);
    CHECK(present("r", half, POD_AGENTS_MAX) == 0);
    CHECK(M.agent_count == POD_AGENTS_MAX);
}
// Which place a new ring agent takes: first an unsent one that only the window listed (agents.end drops it anyway), even
// a working one; then the lowest-ranked of the library-only agents and the unsent ones the library also lists.
static void pod_model_test_full_ring_takes_unsent_first(void) {
    pod_model_reset(&M);
    pod_model_library_begin(&M);
    pod_model_library_row(&M, "lib", "lib", "claude", "", "idle", 100, 10);
    pod_model_library_row(&M, "both", "both", "claude", "", "idle", 5000, 10);
    pod_model_library_end(&M);
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "both", "both", "claude", "");
    ring_of("r", 0, POD_AGENTS_MAX - 2);
    pod_model_agents_end(&M);
    CHECK(M.agent_count == POD_AGENTS_MAX);
    pod_model_turn(&M, "r0", "started", NULL, 0, 20);   // r0 works: it outranks every idle agent
    pod_model_agents_begin(&M);
    ring_of("r", 1, POD_AGENTS_MAX - 2);   // all but r0 and both
    ring_of("n", 0, 2);
    pod_model_agents_end(&M);
    CHECK(present("n", 0, 2) == 2 && !pod_model_find(&M, "r0"));
    CHECK(pod_model_find(&M, "lib") && !pod_model_find(&M, "both"));   // both is the older of the two
    CHECK(M.agent_count == POD_AGENTS_MAX);
}

// H2: a line that ends exactly at the end of the 2048-byte buffer, with more text after it, used to wrap
// `room = cap - 1 - pos` to SIZE_MAX (a read of s[-1] and a huge memcpy).
static void pod_model_test_recap_exact_fill(void) {
    fresh();
    static char text[4096];
    size_t used = 0;
    for (int i = 0; i < 7; i++) {                       // 7 sentences; each line costs n + 1 (its NUL) bytes
        size_t cost = i < 6 ? 292 : POD_RECAP_BYTES - 6 * 292;
        size_t n = cost - 1;
        memset(text + used, 'a', n - 1);
        text[used + n - 1] = '.';
        text[used + n] = ' ';
        used += n + 1;
    }
    strcpy(text + used, "More text after the buffer is full.");
    pod_model_recap(&M, "a1", text, false);
    const pod_agent_t *a = pod_model_find(&M, "a1");
    CHECK(a->recap_lines >= 7 && a->recap_lines <= POD_RECAP_LINES);
    CHECK(a->recap[POD_RECAP_BYTES - 1] == 0 && utf8_ok(a->recap));
    const char *last = a->recap + a->line_at[a->recap_lines - 1];
    CHECK(a->recap_cut && strlen(last) > 0);   // the cut is flagged; the view draws the "..."
    // the same with no text after it: nothing is cut
    text[used] = 0;
    pod_model_recap(&M, "a1", text, false);
    CHECK(a->recap_lines == 7 && !a->recap_cut);
}

// M7: now_ms is a uint32 that wraps (after 49.7 days): ordering is by signed difference.
static void pod_model_test_clock_wrap(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_turn(&M, "a1", "started", NULL, 0, 0xFFFFFFF0u);
    CHECK(pod_model_state(&M, a, 0xFFFFFFF0u) == POD_WORKING);
    pod_model_turn(&M, "a1", "activity", "after the wrap", 1, 0x10u);   // newer than 0xFFFFFFF0
    CHECK(!strcmp(a->activity, "after the wrap") && a->event_ms == 0x10u);
    pod_model_library_status(&M, "a1", "finished", 0xFFFFFFF8u);        // older than 0x10: ignored
    CHECK(a->state == POD_WORKING && a->event_ms == 0x10u);
    pod_model_library_row(&M, "a1", "Alpha", "claude", "mac", "idle", 3, 0xFFFFFFF0u);   // older row: no state change
    CHECK(a->state == POD_WORKING);
    pod_model_library_row(&M, "a1", "Alpha", "claude", "mac", "finished", 3, 0x20u);
    CHECK(a->state == POD_DONE && a->event_ms == 0x20u);
    // an event just ahead of the clock is not stale, and the busy window crosses the wrap
    pod_model_turn(&M, "a2", "started", NULL, 0, 0xFFFFFFF0u);
    const pod_agent_t *b = pod_model_find(&M, "a2");
    CHECK(pod_model_state(&M, b, 0x10u) == POD_WORKING);
    CHECK(pod_model_state(&M, b, 0xFFFFFFF0u + 900000u) == POD_WORKING);   // no expiry
    pod_model_sent(&M, "a3", 0xFFFFFFF0u);   // the send's wait crosses the wrap
    const pod_agent_t *c = pod_model_find(&M, "a3");
    CHECK(pod_model_state(&M, c, 0x10u) == POD_WORKING);
    CHECK(pod_model_state(&M, c, 0xFFFFFFF0u + POD_SENT_WAIT_MS + 1) == POD_IDLE);
    CHECK(pod_model_state(&M, c, 0xFFFFFFE0u) == POD_WORKING);
}

// M8: on the selected tab the tiles say who is where. A shell tile first, ids in another order: each rect keeps
// its own agent, the shell is -1 and holds its place.
static void pod_model_test_tiles_beat_ids(void) {
    fresh();
    cable_swarm_t it[1] = {{"s1", "Build", 3, 3}};
    const char *ids[] = {"a1", "a2", "a3"};
    const char *const *list[1] = {ids};
    uint8_t cnt[1] = {3};
    cable_tile_t tiles[3];
    memset(tiles, 0, sizeof tiles);
    tiles[0] = (cable_tile_t){0, 0, 500, 1000, ""};
    tiles[1] = (cable_tile_t){500, 0, 1000, 500, "a3"};
    tiles[2] = (cable_tile_t){500, 500, 1000, 1000, "a1"};
    pod_model_swarms(&M, it, list, cnt, 1, "s1", tiles, 3);
    const pod_tab_t *t = &M.tabs[0];
    CHECK(t->has_rects && t->members_known && t->count == 3);
    CHECK(t->agent[0] == -1 && t->agent[1] == 2 && t->agent[2] == 0);
    CHECK(t->rect[1].x1 == 500 && t->rect[2].y1 == 500);
    CHECK(t->member_hash[0] == 0);   // the shell tile has no agent
    // fewer ids than tiles, or none: the same answer
    pod_model_swarms(&M, it, NULL, NULL, 1, "s1", tiles, 3);
    CHECK(M.tabs[0].agent[1] == 2 && M.tabs[0].agent[2] == 0 && M.tabs[0].count == 3);
}

// M12: one effective state everywhere. An agent whose turn.done was missed leaves Working after 25 s: the
// working list, the recap rule and the cap's ranking all follow it.
static void pod_model_test_effective_state(void) {
    fresh();
    pod_model_recap(&M, "a1", "Did it.", false);
    pod_model_sent(&M, "a1", 1000);   // a send whose turn never came
    const pod_agent_t *a = pod_model_find(&M, "a1"), *w[POD_AGENTS_MAX];
    pod_model_clock(&M, 1000 + POD_SENT_WAIT_MS);
    CHECK(pod_model_eff(&M, a) == POD_WORKING && pod_model_working(&M, w, POD_AGENTS_MAX) == 1);
    CHECK(!pod_model_opens_on_recap(&M, a));
    pod_model_clock(&M, 1000 + POD_SENT_WAIT_MS + 1);
    CHECK(pod_model_eff(&M, a) == POD_IDLE && pod_model_working(&M, w, POD_AGENTS_MAX) == 0);
    CHECK(pod_model_opens_on_recap(&M, a));
    // the clock never goes back
    pod_model_clock(&M, 5);
    CHECK(M.clock_ms == 1000 + POD_SENT_WAIT_MS + 1);
    // eviction rank: a "working" library agent is live however old its row (an idle one is evicted first)
    pod_model_reset(&M);
    for (int i = 0; i < POD_AGENTS_MAX; i++) {
        char id[8]; snprintf(id, sizeof id, "m%d", i);
        pod_model_library_row(&M, id, id, "claude", "", i == 0 ? "working" : "idle", i == 0 ? 9999 : 100 + i, 100);
    }
    pod_model_clock(&M, 100 + 30000);                      // m0's "working" is 30 s old: still working
    pod_model_library_row(&M, "live", "live", "claude", "", "working", 5, 100 + 30000);
    CHECK(pod_model_find(&M, "live") != NULL && pod_model_find(&M, "m0") != NULL && M.agent_count == POD_AGENTS_MAX);
}

// LOW: activity text that is its own source, and an activity while asking.
static void pod_model_test_activity_edges(void) {
    fresh();
    pod_model_turn(&M, "a1", "started", NULL, 0, 10);
    pod_model_turn(&M, "a1", "activity", "Reading files", 2, 20);
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_turn(&M, "a1", "activity", a->activity, 3, 30);            // its own source
    CHECK(!strcmp(a->activity, "Reading files") && a->elapsed_s == 3);
    pod_model_question(&M, "a1", "Proceed?");
    pod_model_turn(&M, "a1", "activity", "still going", 4, 40);          // does not answer the question
    CHECK(a->state == POD_ASKING && !strcmp(a->question, "Proceed?"));
    pod_model_question_close(&M, "a1");
    CHECK(a->state == POD_WORKING && a->question[0] == 0);
    pod_model_turn(&M, "a1", "activity", "now it counts", 5, 50);
    CHECK(!strcmp(a->activity, "now it counts"));
}

// The turn's steps: the sentences the agent moved on from, newest first. The footer verb has its own field and never
// touches them; a repeat does not stack, the oldest falls off at POD_STEPS_MAX, a new turn or the end of work clears them.
static void pod_model_test_steps(void) {
    fresh();
    pod_model_turn(&M, "a1", "started", NULL, 0, 10);
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_turn(&M, "a1", "activity", "Reading the model", 1, 20);
    CHECK(a->step_count == 0);
    pod_model_turn(&M, "a1", "verb", "Infusing...", 2, 30);   // the verb leaves the sentence and the steps alone
    CHECK(a->step_count == 0 && !strcmp(a->activity, "Reading the model") && !strcmp(a->verb, "Infusing"));
    pod_model_turn(&M, "a1", "activity", "Editing pod_model.c now", 3, 40);
    CHECK(a->step_count == 1 && !strcmp(a->steps[0], "Reading the model") && !strcmp(a->verb, "Infusing"));
    pod_model_turn(&M, "a1", "activity", "Reading the model", 4, 50);   // an old sentence again: not both current and step
    CHECK(a->step_count == 1 && !strcmp(a->steps[0], "Editing pod_model.c now") && !strcmp(a->activity, "Reading the model"));
    pod_model_turn(&M, "a1", "activity", "", 5, 60);
    pod_model_turn(&M, "a1", "activity", "Reading the model", 5, 61);
    CHECK(a->step_count == 1);
    pod_model_turn(&M, "a1", "activity", "Running the tests", 6, 70);
    pod_model_turn(&M, "a1", "activity", "Fixing a failure", 7, 80);
    pod_model_turn(&M, "a1", "activity", "Running them again", 8, 90);
    CHECK(a->step_count == 4 && !strcmp(a->steps[0], "Fixing a failure") &&   // POD_STEPS_MAX is 6 now: nothing has fallen off yet
          !strcmp(a->steps[1], "Running the tests") && !strcmp(a->steps[2], "Reading the model") &&
          !strcmp(a->steps[3], "Editing pod_model.c now"));
    pod_model_turn(&M, "a1", "done", NULL, 0, 100);
    CHECK(a->step_count == 0 && a->verb[0] == 0 && a->activity[0] == 0);
    pod_model_turn(&M, "a1", "started", NULL, 0, 110);
    pod_model_turn(&M, "a1", "activity", "One thing", 1, 120);
    pod_model_turn(&M, "a1", "activity", "Another thing", 2, 130);
    CHECK(a->step_count == 1);
    pod_model_turn(&M, "a1", "started", NULL, 0, 140);
    CHECK(a->step_count == 0 && a->activity[0] == 0 && a->verb[0] == 0);
    pod_model_turn(&M, "a1", "activity", "x y", 1, 150);
    pod_model_turn(&M, "a1", "activity", "y z", 1, 151);
    pod_model_question(&M, "a1", "Which?");
    CHECK(a->step_count == 1);                    // the steps survive a question (Pets draws them under it)
    pod_model_question_close(&M, "a1");
    CHECK(a->step_count == 1);
}

// A tool step (turn.activity `step`) joins the same newest-first list, never touches the sentence or the verb, and an empty one
// says nothing; a question keeps the list.
static void pod_model_test_tool_steps(void) {
    fresh();
    pod_model_turn(&M, "a1", "started", NULL, 0, 10);
    const pod_agent_t *a = pod_model_find(&M, "a1");
    unsigned rev = M.revision;
    pod_model_turn(&M, "a1", "step", "Read \xc2\xb7 pod_model.c", 1, 20);
    CHECK(a->step_count == 1 && !strcmp(a->steps[0], "Read \xc2\xb7 pod_model.c") && a->activity[0] == 0 && M.revision != rev);
    pod_model_turn(&M, "a1", "activity", "Checking the model", 2, 30);
    pod_model_turn(&M, "a1", "step", "Bash \xc2\xb7 make test", 3, 40);
    CHECK(a->step_count == 2 && !strcmp(a->steps[0], "Bash \xc2\xb7 make test") && !strcmp(a->activity, "Checking the model"));
    pod_model_turn(&M, "a1", "step", "", 4, 50);
    pod_model_turn(&M, "a1", "step", NULL, 4, 50);
    CHECK(a->step_count == 2);
    pod_model_turn(&M, "a1", "step", "Read \xc2\xb7 pod_model.c", 5, 60);   // again: moves to the top, not twice
    CHECK(a->step_count == 2 && !strcmp(a->steps[0], "Read \xc2\xb7 pod_model.c"));
    pod_model_question(&M, "a1", "Which?");
    pod_model_turn(&M, "a1", "step", "Edit \xc2\xb7 x.c", 6, 70);   // asking: no step lands
    CHECK(a->step_count == 2 && a->state == POD_ASKING);   // the question kept the two, and the new one did not land
}

// The footer verb: trimmed like the dial's activity_text (dots, "…", spaces), UTF-8 safe, an empty read never blanks it, and
// the sentence and the verb never overwrite each other.
static void pod_model_test_verb(void) {
    fresh();
    pod_model_turn(&M, "a1", "started", NULL, 0, 10);
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_turn(&M, "a1", "verb", "  Infusing\xe2\x80\xa6 ", 1, 20);
    CHECK(!strcmp(a->verb, "Infusing") && a->activity[0] == 0 && a->state == POD_WORKING);
    pod_model_turn(&M, "a1", "verb", "", 2, 30);
    pod_model_turn(&M, "a1", "verb", NULL, 2, 31);
    pod_model_turn(&M, "a1", "verb", "...", 2, 32);
    CHECK(!strcmp(a->verb, "Infusing"));
    pod_model_turn(&M, "a1", "activity", "Reading the model", 3, 40);
    pod_model_turn(&M, "a1", "verb", "Brewing...", 3, 41);
    pod_model_turn(&M, "a1", "activity", "", 3, 42);
    CHECK(!strcmp(a->verb, "Brewing") && !strcmp(a->activity, "Reading the model") && a->step_count == 0);
    char big[200];
    memset(big, 0, sizeof big);
    for (int i = 0; i < 60; i++) strcat(big, "\xe1\xbb\x87");   // 3-byte codepoints, 180 bytes
    pod_model_turn(&M, "a1", "verb", big, 3, 50);
    CHECK(strlen(a->verb) < POD_VERB_BYTES && strlen(a->verb) % 3 == 0);
    pod_model_turn(&M, "a1", "done", NULL, 0, 60);
    CHECK(a->verb[0] == 0);
    pod_model_turn(&M, "a1", "verb", "late", 1, 5);   // older than the last event: ignored
    CHECK(a->verb[0] == 0);
}

// The daemon's turn.activity carries an empty text when the terminal shows no footer. That is no reading, not an
// empty activity: the line a heartbeat set must stay, while liveness and the clock still refresh.
static void pod_model_test_empty_activity_keeps_the_line(void) {
    fresh();
    pod_model_turn(&M, "a1", "started", NULL, 0, 10);
    pod_model_turn(&M, "a1", "activity", "Reading files", 2, 20);
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_turn(&M, "a1", "activity", "", 3, 30);
    CHECK(!strcmp(a->activity, "Reading files") && a->elapsed_s == 3 && a->event_ms == 30);
    pod_model_turn(&M, "a1", "activity", NULL, 4, 40);
    CHECK(!strcmp(a->activity, "Reading files") && a->state == POD_WORKING);
    pod_model_turn(&M, "a1", "started", NULL, 0, 50);                    // a new turn starts blank
    CHECK(a->activity[0] == 0);
    pod_model_turn(&M, "a1", "activity", "", 1, 60);
    CHECK(a->activity[0] == 0);
}


// The Recent list: the 8 agents with the most recent tasks, working and asking ones kept first.
static void ten(void) {
    pod_model_reset(&M);
    for (int i = 0; i < 10; i++) {
        char id[8], name[8];
        snprintf(id, sizeof id, "r%d", i); snprintf(name, sizeof name, "R%d", i);
        pod_model_agent(&M, id, name, "claude", "mac");
    }
    pod_model_agents_end(&M);
}
static void order(const pod_agent_t *l[], int n, char *out) {
    out[0] = 0;
    for (int i = 0; i < n; i++) { strcat(out, l[i]->id); strcat(out, i + 1 < n ? " " : ""); }
}
static void pod_model_test_recent(void) {
    const pod_agent_t *l[POD_AGENTS_MAX];
    char got[128];
    CHECK(POD_RECENT_MAX == 8);
    ten();
    pod_model_turn(&M, "r1", "started", NULL, 0, 1000);   // three working agents, all older than the rest
    pod_model_turn(&M, "r4", "started", NULL, 0, 2000);
    pod_model_turn(&M, "r7", "started", NULL, 0, 3000);
    for (int i = 0; i < 10; i++) if (i != 1 && i != 4 && i != 7) {
        char id[8]; snprintf(id, sizeof id, "r%d", i);
        pod_model_turn(&M, id, "started", NULL, 0, 9000 + 100 * (uint32_t)i);
        pod_model_turn(&M, id, "done", NULL, 0, 10000 + 100 * (uint32_t)i);
    }
    pod_model_clock(&M, 10900);
    int n = pod_model_recent(&M, l, POD_RECENT_MAX);
    order(l, n, got);
    // 10 candidates: all 3 working stay, then the newest others; newest first.
    CHECK(n == 8 && !strcmp(got, "r9 r8 r6 r5 r3 r7 r4 r1"));
    CHECK(pod_model_recent(&M, l, 3) == 3);
    // A new task bumps an agent to the top (and pulls it in from outside the 8).
    pod_model_turn(&M, "r0", "started", NULL, 0, 10950);
    pod_model_turn(&M, "r0", "done", NULL, 0, 11000);
    n = pod_model_recent(&M, l, POD_RECENT_MAX);
    order(l, n, got);
    CHECK(n == 8 && !strcmp(got, "r0 r9 r8 r6 r5 r7 r4 r1"));
    // A stray done for an idle agent is not a task: it does not jump the list.
    pod_model_turn(&M, "r2", "done", NULL, 0, 12000);
    n = pod_model_recent(&M, l, POD_RECENT_MAX);
    order(l, n, got);
    CHECK(n == 8 && !strcmp(got, "r0 r9 r8 r6 r5 r7 r4 r1"));
    // A library age past 24.8 days (int32 ms) once wrapped to "just now"; it stays old.
    pod_model_library_row(&M, "r2", "R2", "claude", "mac", "idle", 2229547, 12000);
    n = pod_model_recent(&M, l, POD_RECENT_MAX);
    order(l, n, got);
    CHECK(n == 8 && !strcmp(got, "r0 r9 r8 r6 r5 r7 r4 r1"));

    // A library age counts, as an absolute time at receipt.
    pod_model_reset(&M);
    pod_model_agent(&M, "y", "Y", "claude", "mac");
    pod_model_agent(&M, "z", "Z", "claude", "mac");
    pod_model_agent(&M, "w", "W", "claude", "mac");
    pod_model_agents_end(&M);
    pod_model_turn(&M, "y", "started", NULL, 0, 4000);
    pod_model_turn(&M, "y", "done", NULL, 0, 5000);
    pod_model_library_begin(&M);
    pod_model_library_row(&M, "z", "Z", "claude", "mac", "idle", 1, 10000);     // last active 1 s ago: 9000
    pod_model_library_row(&M, "w", "W", "claude", "mac", "idle", 600, 10000);   // 10 minutes ago
    pod_model_library_end(&M);
    n = pod_model_recent(&M, l, POD_RECENT_MAX);
    order(l, n, got);
    CHECK(!strcmp(got, "z y w"));
    pod_model_clock(&M, 20000);   // it only ages
    n = pod_model_recent(&M, l, POD_RECENT_MAX);
    order(l, n, got);
    CHECK(!strcmp(got, "z y w"));

    // A send whose turn never came (over POD_SENT_WAIT_MS) is not working: it gets no priority.
    for (int pass = 0; pass < 2; pass++) {
        pod_model_reset(&M);
        for (int i = 0; i < 9; i++) {
            char id[8]; snprintf(id, sizeof id, "q%d", i);
            pod_model_agent(&M, id, id, "claude", "mac");
        }
        pod_model_agents_end(&M);
        pod_model_sent(&M, "q0", 1000);
        for (int i = 1; i < 9; i++) { char id[8]; snprintf(id, sizeof id, "q%d", i); pod_model_turn(&M, id, "started", NULL, 0, 19000 + 10 * (uint32_t)i); pod_model_turn(&M, id, "done", NULL, 0, 20000 + 10 * (uint32_t)i); }
        pod_model_clock(&M, pass ? 1000 + POD_SENT_WAIT_MS + 1 : 20100);
        pod_model_turn(&M, "q8", "done", NULL, 0, pass ? 1000 + POD_SENT_WAIT_MS + 2 : 20100);   // keep the clock moving
        n = pod_model_recent(&M, l, POD_RECENT_MAX);
        bool has_q0 = false;
        for (int i = 0; i < n; i++) if (!strcmp(l[i]->id, "q0")) has_q0 = true;
        CHECK(n == 8 && has_q0 == (pass == 0));
        CHECK((pod_model_eff(&M, pod_model_find(&M, "q0")) == POD_WORKING) == (pass == 0));
    }

    // An agent with no task is not listed; fewer than 8 with tasks all show.
    fresh();
    CHECK(pod_model_recent(&M, l, POD_RECENT_MAX) == 0);
    pod_model_turn(&M, "a2", "step", "Read · x.c", 0, 100);
    pod_model_turn(&M, "a3", "done", NULL, 0, 200);   // a done with no turn before it: not a task
    n = pod_model_recent(&M, l, POD_RECENT_MAX);
    order(l, n, got);
    CHECK(n == 1 && !strcmp(got, "a2"));
    pod_model_turn(&M, "a3", "started", NULL, 0, 250);
    pod_model_turn(&M, "a3", "done", NULL, 0, 300);
    n = pod_model_recent(&M, l, POD_RECENT_MAX);
    order(l, n, got);
    CHECK(n == 2 && !strcmp(got, "a3 a2"));
    // A sweep that only says idle or finished (a boot's first look, a machine back) is not a task; working is.
    fresh();
    pod_model_library_begin(&M);
    pod_model_library_row(&M, "a1", "Alpha", "claude", "mac", "finished", -1, 1000);
    pod_model_library_row(&M, "a2", "Beta", "codex", "mac", "idle", -1, 1000);
    pod_model_library_row(&M, "a3", "Gamma", "gemini", "box", "working", -1, 1000);
    pod_model_library_end(&M);
    n = pod_model_recent(&M, l, POD_RECENT_MAX);
    order(l, n, got);
    CHECK(n == 1 && !strcmp(got, "a3"));
}

// Item 7: a member that the tab lists and the daemon describes, but no roster source knows (its machine is offline), joins
// the roster as POD_OFFLINE for as long as the tab lists it.
static void pod_model_test_offline_members(void) {
    pod_model_reset(&M);
    pod_model_agent(&M, "mine", "Devin", "claude", "Mac");
    pod_model_agents_end(&M);
    cable_swarm_t sw[1];
    memset(sw, 0, sizeof sw);
    snprintf(sw[0].id, sizeof sw[0].id, "s0"); snprintf(sw[0].name, sizeof sw[0].name, "Thoi trang");
    sw[0].agents = 2; sw[0].panes = 2;
    const char *ids[] = {"mine", "far"};
    const char *const *idl[1] = {ids};
    uint8_t cnt[1] = {2};
    static pod_member_meta_t meta[1][POD_PANES_MAX];
    memset(meta, 0, sizeof meta);
    meta[0][0] = (pod_member_meta_t){"Devin", "claude", "Mac", true, true};
    meta[0][1] = (pod_member_meta_t){"Stylist", "codex", "Diego's Mac", true, false};
    // Without metadata the old behaviour: the unknown member has no slot.
    pod_model_swarms(&M, sw, idl, cnt, 1, "s0", NULL, 0);
    CHECK(M.tabs[0].agent[0] >= 0 && M.tabs[0].agent[1] == -1 && M.agent_count == 1);
    pod_model_swarms_meta(&M, sw, idl, cnt, 1, "s0", NULL, 0, meta);
    CHECK(M.agent_count == 2 && M.tabs[0].agent[1] >= 0);
    const pod_agent_t *far = pod_model_find(&M, "far");
    CHECK(far && far->state == POD_OFFLINE && (far->src & POD_SRC_TAB_META) && !strcmp(far->name, "Stylist") &&
          !strcmp(far->engine, "codex") && !strcmp(far->machine, "Diego's Mac"));
    CHECK(pod_model_eff(&M, far) == POD_OFFLINE);
    // The sweeps that do not list it leave it alone.
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "mine", "Devin", "claude", "Mac");
    pod_model_agents_end(&M);
    pod_model_library_begin(&M);
    pod_model_library_row(&M, "mine", "Devin", "claude", "Mac", "idle", 5, 1000);
    pod_model_library_end(&M);
    CHECK(pod_model_find(&M, "far") && M.tabs[0].agent[1] >= 0);
    // It never ranks in Recent.
    const pod_agent_t *recent[POD_RECENT_MAX];
    int n = pod_model_recent(&M, recent, POD_RECENT_MAX);
    for (int i = 0; i < n; i++) CHECK(strcmp(recent[i]->id, "far") != 0);
    // The machine comes back: the placeholder is idle, then the library's row takes over.
    meta[0][1].online = true;
    pod_model_swarms_meta(&M, sw, idl, cnt, 1, "s0", NULL, 0, meta);
    CHECK(pod_model_find(&M, "far") && pod_model_find(&M, "far")->state == POD_IDLE);
    pod_model_library_begin(&M);
    pod_model_library_row(&M, "far", "Stylist", "codex", "Diego's Mac", "working", 1, 2000);
    pod_model_library_end(&M);
    CHECK(pod_model_find(&M, "far")->state == POD_WORKING);
    // The tab stops listing it (or the daemon stops describing it): it goes unless a source holds it.
    pod_model_reset(&M);
    pod_model_agent(&M, "mine", "Devin", "claude", "Mac");
    meta[0][1].online = false;
    pod_model_swarms_meta(&M, sw, idl, cnt, 1, "s0", NULL, 0, meta);
    CHECK(pod_model_find(&M, "far") != NULL);
    uint8_t one[1] = {1};
    pod_model_swarms_meta(&M, sw, idl, one, 1, "s0", NULL, 0, meta);
    CHECK(pod_model_find(&M, "far") == NULL && M.agent_count == 1);
    pod_model_swarms_meta(&M, sw, idl, cnt, 1, "s0", NULL, 0, meta);
    CHECK(pod_model_find(&M, "far") != NULL);
    memset(meta, 0, sizeof meta);   // a frame without descriptions
    pod_model_swarms_meta(&M, sw, idl, cnt, 1, "s0", NULL, 0, meta);
    CHECK(pod_model_find(&M, "far") == NULL && M.tabs[0].agent[1] == -1);
    // The window's own roster row for it turns a placeholder into a live agent.
    meta[0][1] = (pod_member_meta_t){"Stylist", "codex", "Diego's Mac", true, false};
    pod_model_swarms_meta(&M, sw, idl, cnt, 1, "s0", NULL, 0, meta);
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "far", "Stylist", "codex", "Diego's Mac");
    CHECK(pod_model_find(&M, "far")->state == POD_IDLE);
    pod_model_agents_end(&M);
}

// Entries live 6 h from receipt, by a signed difference, so they survive the uint32 wrap of the device clock.
static void pod_model_test_unread_expiry(void) {
    fresh();
    pod_model_unread_add(&M, "a1", "Alpha", "first", 1, 1000);
    pod_model_clock(&M, 1000 + POD_UNREAD_TTL_MS - 1);   // 5 h 59 m 59.999 s
    CHECK(M.unread_count == 1);
    pod_model_clock(&M, 1000 + POD_UNREAD_TTL_MS);
    CHECK(M.unread_count == 0);
    // Across the wrap: received 1 s before it, the clock a little past 6 h later.
    fresh();
    pod_model_unread_add(&M, "a1", "Alpha", "first", 1, 0xFFFFFC00u);
    pod_model_unread_add(&M, "a2", "Beta", "second", 1, 0xFFFFFC00u + 3600000u);   // 1 h later, past the wrap
    pod_model_clock(&M, 0xFFFFFC00u + POD_UNREAD_TTL_MS - 1);
    CHECK(M.unread_count == 2);
    pod_model_clock(&M, 0xFFFFFC00u + POD_UNREAD_TTL_MS);
    CHECK(M.unread_count == 1 && !strcmp(M.unread[0].agent, "a2"));
    // A newer entry of the same agent restarts its clock; an asking agent's entry goes when its question closes.
    fresh();
    pod_model_unread_add(&M, "a1", "Alpha", "first", 1, 1000);
    pod_model_unread_add(&M, "a1", "Alpha", "again", 1, 5000);
    CHECK(M.unread_count == 1);
    pod_model_clock(&M, 1000 + POD_UNREAD_TTL_MS);
    CHECK(M.unread_count == 1);
    pod_model_clock(&M, 5000 + POD_UNREAD_TTL_MS);
    CHECK(M.unread_count == 0);
    fresh();
    pod_model_unread_add(&M, "a1", "Alpha", "a finished one", 1, 100);
    pod_model_question(&M, "a1", "Which?");
    pod_model_unread_ask(&M, "a1", "Alpha", "Which?", 200);
    CHECK(M.unread_count == 1 && M.unread[0].ask && !strcmp(M.unread[0].text, "Which?"));
    pod_model_question_close(&M, "a1");
    CHECK(M.unread_count == 0);
    pod_model_unread_add(&M, "a1", "Alpha", "a finished one", 1, 300);   // not a question's: it stays
    pod_model_question(&M, "a1", "Which?");
    pod_model_question_close(&M, "a1");
    CHECK(M.unread_count == 1);
}

// The oracle: pod_ui_notify_text's join loop as it stood in pod_glue.c before pod_model_recap_joined, `sizeof joined`
// become `cap`.
static void old_recap_join(const pod_agent_t *a, char *joined, size_t cap) {
    size_t pos = 0;
    joined[0] = 0;
    for (int i = 0; i < a->recap_lines && pos + 1 < cap; i++) {   // the recap's sentences, joined
        const char *l = a->recap + a->line_at[i];
        if (!*l) continue;
        int n = snprintf(joined + pos, cap - pos, "%s%s", pos ? " " : "", l);
        if (n < 0) break;
        pos += (size_t)n < cap - pos ? (size_t)n : cap - pos - 1;
    }
    pod_utf8_trim(joined);
}

static pod_agent_t RJ;

// recap[] laid out as pod_model_recap leaves it: n NUL-terminated lines back to back, line_at[] their offsets.
static void recap_set(const char *const lines[], int n) {
    memset(&RJ, 0, sizeof RJ);
    size_t at = 0;
    for (int i = 0; i < n; i++) {
        size_t len = strlen(lines[i]);
        assert(at + len < sizeof RJ.recap);
        RJ.line_at[i] = (uint16_t)at;
        memcpy(RJ.recap + at, lines[i], len + 1);
        at += len + 1;
    }
    RJ.recap_lines = (uint8_t)n;
}

// The new join against the oracle at cap; the result ends within cap and writes nothing past it.
static void recap_joined_matches(size_t cap) {
    char want[POD_UNREAD_TEXT], got[POD_UNREAD_TEXT + 1];
    assert(cap >= 1 && cap <= POD_UNREAD_TEXT);
    old_recap_join(&RJ, want, cap);
    memset(got, 0x55, sizeof got);
    pod_model_recap_joined(&RJ, got, cap);
    CHECK(memchr(got, 0, cap) != NULL);
    CHECK(got[cap] == 0x55);
    CHECK(!strcmp(got, want));
    CHECK(utf8_ok(got));
}

static void pod_model_test_recap_joined_matches_the_old_join(void) {
    const size_t cap = POD_UNREAD_TEXT;
    char got[8];

    recap_set(NULL, 0);   // no recap
    recap_joined_matches(cap);
    pod_model_recap_joined(&RJ, got, sizeof got);
    CHECK(got[0] == 0);

    const char *one[] = {"Fixed the bug."};
    recap_set(one, 1);
    recap_joined_matches(cap);

    const char *three[] = {"Fixed the bug.", "Added a test.", "Tidy 3.5 version"};
    recap_set(three, 3);
    recap_joined_matches(cap);
    char full[POD_UNREAD_TEXT];
    pod_model_recap_joined(&RJ, full, sizeof full);
    CHECK(!strcmp(full, "Fixed the bug. Added a test. Tidy 3.5 version"));

    const char *gap[] = {"First.", "", "Second."};   // an empty line is skipped, with no double space
    recap_set(gap, 3);
    recap_joined_matches(cap);
    pod_model_recap_joined(&RJ, full, sizeof full);
    CHECK(!strcmp(full, "First. Second."));

    const char *s40 = "This sentence holds exactly forty bytes.";   // 10 of them join past 239 bytes
    const char *ten[10];
    for (int i = 0; i < 10; i++) ten[i] = s40;
    recap_set(ten, 10);
    recap_joined_matches(cap);
    pod_model_recap_joined(&RJ, full, sizeof full);
    CHECK(strlen(full) == POD_UNREAD_TEXT - 1);

    // A 2-byte character across byte 239: 200 + " " + 37 puts its lead byte at 238 and its tail past the cap.
    char l200[201], l40[48];
    memset(l200, 'x', 200); l200[200] = 0;
    memset(l40, 'y', 37); memcpy(l40 + 37, "\xC3\xA9zz", 5);
    const char *split[] = {l200, l40};
    recap_set(split, 2);
    recap_joined_matches(cap);
    pod_model_recap_joined(&RJ, full, sizeof full);
    CHECK(strlen(full) == 238);

    // 64 lines filling recap[]'s 2048 bytes: 31 bytes each and their NULs.
    static char lines64[POD_RECAP_LINES][40];
    const char *many[POD_RECAP_LINES];
    for (int i = 0; i < POD_RECAP_LINES; i++) {
        snprintf(lines64[i], sizeof lines64[i], "Line %02d of the long recap here.", i);
        assert(strlen(lines64[i]) == 31);
        many[i] = lines64[i];
    }
    recap_set(many, POD_RECAP_LINES);
    CHECK(RJ.line_at[POD_RECAP_LINES - 1] + 32 == POD_RECAP_BYTES);
    recap_joined_matches(cap);

    recap_set(three, 3);   // cap 1 holds only the NUL
    recap_joined_matches(1);
    got[0] = 'z';
    pod_model_recap_joined(&RJ, got, 1);
    CHECK(got[0] == 0);

    got[0] = 'z';   // no agent: ""
    pod_model_recap_joined(NULL, got, sizeof got);
    CHECK(got[0] == 0);
    got[0] = 'z';   // cap 0: nothing written
    pod_model_recap_joined(&RJ, got, 0);
    CHECK(got[0] == 'z');
}

static void pod_model_test_unread(void) {
    fresh();
    CHECK(M.unread_count == 0);
    pod_model_unread_add(&M, "a1", "Alpha", "first", 90, 1000);
    pod_model_unread_add(&M, "a2", "Beta", "second", -1, 2000);
    CHECK(M.unread_count == 2 && !strcmp(M.unread[0].agent, "a2") && !strcmp(M.unread[1].agent, "a1"));   // newest first
    CHECK(M.unread[1].elapsed_s == 90 && M.unread[0].elapsed_s == -1 && M.unread[1].at_ms == 1000);
    // A newer one for the same agent replaces its entry and moves it to the top.
    uint32_t rev = M.revision;
    pod_model_unread_add(&M, "a1", "Alpha", "again", 5, 3000);
    CHECK(M.unread_count == 2 && !strcmp(M.unread[0].agent, "a1") && !strcmp(M.unread[0].text, "again") && M.revision != rev);
    // The text is cut on a codepoint; the id must fit.
    char big[400];
    memset(big, 'x', sizeof big - 1); big[sizeof big - 1] = 0;
    memcpy(big + POD_UNREAD_TEXT - 3, "\xc3\xa9", 2);   // an e-acute straddling the cap
    pod_model_unread_add(&M, "a3", "Gamma", big, 0, 4000);
    CHECK(strlen(M.unread[0].text) < POD_UNREAD_TEXT && utf8_ok(M.unread[0].text));
    pod_model_unread_add(&M, "", "x", "y", 0, 1);
    CHECK(M.unread_count == 3);

    // Evict the oldest at the cap.
    pod_model_reset(&M);
    for (int i = 0; i < POD_UNREAD_MAX + 3; i++) {
        char id[8];
        snprintf(id, sizeof id, "g%d", i);
        pod_model_unread_add(&M, id, id, "t", 0, (uint32_t)i);
    }
    CHECK(M.unread_count == POD_UNREAD_MAX && !strcmp(M.unread[0].agent, "g18") && !strcmp(M.unread[POD_UNREAD_MAX - 1].agent, "g3"));
    CHECK(pod_model_unread_find(&M, "g2") == NULL && pod_model_unread_find(&M, "g3") != NULL);

    // Remove: seen (elsewhere) queues nothing; read (here) queues a notif.read only for an entry with a token.
    pod_model_reset(&M);
    pod_model_unread_clear(&M);
    pod_model_unread_append(&M, "a1", "Alpha", "tok1", "one", 500);
    pod_model_unread_append(&M, "a2", "Beta", "", "two", 500);
    pod_model_unread_append(&M, "a1", "dup", "tok9", "dup", 500);
    pod_model_unread_append(&M, "", "none", "", "none", 500);
    CHECK(M.unread_count == 2 && !strcmp(M.unread[0].agent, "a1") && !strcmp(M.unread[0].token, "tok1") && M.unread[0].elapsed_s == -1);
    CHECK(!pod_model_unread_seen(&M, "a1", "other") && M.unread_count == 2);   // another occurrence of the same agent
    CHECK(pod_model_unread_seen(&M, "a1", "tok1") && M.unread_count == 1 && M.read_count == 0);
    CHECK(!pod_model_unread_seen(&M, "a1", NULL) && !pod_model_unread_read(&M, "zz"));
    CHECK(!pod_model_unread_seen(&M, "a2", "tokOld") && M.unread_count == 1);   // a live entry has no token: an old occurrence's seen keeps it
    CHECK(pod_model_unread_read(&M, "a2") && M.unread_count == 0 && M.read_count == 0);   // no token: nothing to send
    pod_model_unread_append(&M, "a1", "Alpha", "tokA", "one", 600);
    pod_model_unread_append(&M, "a3", "Gamma", "tokC", "three", 600);
    CHECK(pod_model_unread_read(&M, "a3") && pod_model_unread_seen(&M, "a1", NULL) && M.unread_count == 0);   // a token-less seen drops any
    pod_read_out_t out[4];
    CHECK(pod_model_take_reads(&M, out, 4) == 1 && !strcmp(out[0].agent, "a3") && !strcmp(out[0].token, "tokC"));
    CHECK(pod_model_take_reads(&M, out, 4) == 0);

    // Replace-all: the list is exactly what was sent (in order), over what was there.
    pod_model_unread_add(&M, "old", "Old", "stale", 0, 1);
    pod_model_unread_clear(&M);
    CHECK(M.unread_count == 0);
    for (int i = 0; i < POD_UNREAD_MAX + 2; i++) {
        char id[8];
        snprintf(id, sizeof id, "r%d", i);
        pod_model_unread_append(&M, id, id, "t", "x", 7000);
    }
    CHECK(M.unread_count == POD_UNREAD_MAX && !strcmp(M.unread[0].agent, "r0") && M.unread[0].at_ms == 7000);
    // The queue of reads loses its oldest when full.
    pod_model_reset(&M);
    for (int i = 0; i < POD_READS_MAX + 2; i++) {
        char id[8];
        snprintf(id, sizeof id, "q%d", i);
        pod_model_unread_append(&M, id, id, "tk", "x", 1);
        pod_model_unread_read(&M, id);
    }
    CHECK(M.read_count == POD_READS_MAX && !strcmp(M.reads[0].agent, "q2"));
}

// Pets's data: step times, six steps, a failed turn, the unread kind, and the turn stats.
static void pod_model_test_console_data(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    CHECK(a->failed == false && a->tests_passed == -1 && a->tests_failed == -1 && a->commits == -1 && a->tokens_in == -1 && a->tokens_out == -1);
    pod_model_turn(&M, "a1", "started", NULL, 0, 1000);
    pod_model_turn(&M, "a1", "step", "Read \xc2\xb7 a.c", 0, 3500);
    pod_model_turn(&M, "a1", "step", "Edit \xc2\xb7 a.c", 0, 62000);
    CHECK(a->step_count == 2 && a->step_at_s[0] == 61 && a->step_at_s[1] == 2);   // newest first, seconds since the start
    for (int i = 0; i < 7; i++) {
        char t[16];
        snprintf(t, sizeof t, "Bash \xc2\xb7 %d", i);
        pod_model_turn(&M, "a1", "step", t, 0, 63000 + (uint32_t)i * 1000);
    }
    CHECK(a->step_count == POD_STEPS_MAX && POD_STEPS_MAX == 6);   // 7 more steps: the oldest are gone
    CHECK(!strcmp(a->steps[0], "Bash \xc2\xb7 6") && !strcmp(a->steps[5], "Bash \xc2\xb7 1") && a->step_at_s[5] == 63);
    // A step that arrives with no turn start in the model (a library status made the agent Working) has no time.
    pod_model_library_status(&M, "a2", "working", 5000);
    pod_model_turn(&M, "a2", "step", "Read \xc2\xb7 b.c", 0, 9000);
    const pod_agent_t *b = pod_model_find(&M, "a2");
    CHECK(b->step_count == 1 && b->step_at_s[0] == 0xFFFF);

    // Stats: stored per agent, an unknown id changes nothing, -1 leaves a field unknown, a new turn clears them.
    unsigned rev = M.revision;
    pod_model_turn_stats(&M, "zz", 1, 2, 3, 4, 5);
    CHECK(M.revision == rev);
    pod_model_turn_stats(&M, "a1", 44, 0, -1, -1, -1);
    CHECK(a->tests_passed == 44 && a->tests_failed == 0 && a->commits == -1 && M.revision != rev);
    rev = M.revision;
    pod_model_turn_stats(&M, "a1", -1, -1, 1, 42900, 18500);
    CHECK(a->tests_passed == 44 && a->commits == 1 && a->tokens_in == 42900 && a->tokens_out == 18500 && M.revision != rev);
    rev = M.revision;
    pod_model_turn_stats(&M, "a1", -1, -1, -1, 42900, 18500);
    CHECK(M.revision == rev);
    pod_model_turn(&M, "a1", "done", NULL, 0, 70000);
    CHECK(a->tests_passed == 44 && !a->failed);
    pod_model_turn(&M, "a1", "started", NULL, 0, 71000);
    CHECK(a->tests_passed == -1 && a->tests_failed == -1 && a->commits == -1 && a->tokens_in == -1 && a->tokens_out == -1);

    // A failed turn: IDLE, flagged, with a FAILED unread entry; the next start clears the flag.
    pod_model_turn(&M, "a1", "error", NULL, 0, 72000);
    CHECK(a->state == POD_IDLE && a->failed);
    pod_model_unread_add(&M, "a1", "Alpha", "boom", 3, 72000);
    CHECK(pod_model_unread_find(&M, "a1")->kind == POD_UNREAD_FAILED);
    pod_model_turn(&M, "a1", "started", NULL, 0, 73000);
    CHECK(!a->failed);
    pod_model_turn(&M, "a1", "done", NULL, 0, 74000);
    pod_model_unread_add(&M, "a1", "Alpha", "fine", 3, 74000);
    CHECK(pod_model_unread_find(&M, "a1")->kind == POD_UNREAD_FINISHED);
}

// M7: the recap's step count is the turn's total, not the list's.
// L14: a turn that starts without turn.started clears the failed flag, and its step total is unknown.
static void pod_model_test_step_total_and_fresh(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    CHECK(a->step_total == -1);                                    // no turn seen
    pod_model_turn(&M, "a1", "started", NULL, 0, 1000);
    CHECK(a->step_total == 0);
    for (int i = 0; i < 9; i++) {
        char t[16];
        snprintf(t, sizeof t, "Read %d", i);
        pod_model_turn(&M, "a1", "step", t, 0, 2000 + (uint32_t)i * 100);
    }
    CHECK(a->step_count == POD_STEPS_MAX && a->step_total == 9);
    pod_model_turn(&M, "a1", "done", NULL, 0, 4000);
    CHECK(a->step_count == 0 && a->step_total == 9);               // done clears the list, not the total
    pod_model_turn(&M, "a1", "started", NULL, 0, 5000);
    CHECK(a->step_total == 0);
    // A question keeps the steps; steps after the resume join them.
    pod_model_turn(&M, "a1", "step", "Read a", 0, 5100);
    pod_model_turn(&M, "a1", "step", "Read b", 0, 5200);
    pod_model_question(&M, "a1", "Proceed?");
    CHECK(a->step_count == 2);
    pod_model_question_close(&M, "a1");
    CHECK(a->step_count == 2 && a->step_total == 2);
    pod_model_turn(&M, "a1", "step", "Read c", 0, 5300);
    CHECK(a->step_count == 3 && a->step_total == 3);
    pod_model_turn(&M, "a1", "step", "Read a", 0, 5400);           // a repeat of an older step moves it to the front
    CHECK(a->step_count == 3 && !strcmp(a->steps[0], "Read a") && !strcmp(a->steps[2], "Read b"));
    pod_model_turn(&M, "a1", "step", "Read c", 0, 5500);
    CHECK(a->step_count == 3);

    // L14: failed, then a new turn that starts through activity (no turn.started), then done: filed FINISHED.
    pod_model_turn(&M, "a2", "started", NULL, 0, 6000);
    pod_model_turn(&M, "a2", "error", NULL, 0, 6100);
    const pod_agent_t *b = pod_model_find(&M, "a2");
    CHECK(b->failed && b->state == POD_IDLE);
    pod_model_turn(&M, "a2", "activity", "Retrying", 1, 6200);
    CHECK(b->state == POD_WORKING && !b->failed && b->step_total == -1);
    pod_model_turn(&M, "a2", "step", "Read x", 0, 6300);
    CHECK(b->step_total == -1);                                    // the start was never seen: unknown, not 1
    pod_model_turn(&M, "a2", "done", NULL, 0, 6400);
    pod_model_unread_add(&M, "a2", "Beta", "fine", 3, 6400);
    CHECK(pod_model_unread_find(&M, "a2")->kind == POD_UNREAD_FINISHED);
    // A question closing mid-turn is not a new turn: failed and the total stay as they were.
    pod_model_turn(&M, "a3", "started", NULL, 0, 7000);
    pod_model_turn(&M, "a3", "step", "Read y", 0, 7100);
    pod_model_question(&M, "a3", "?");
    pod_model_question_close(&M, "a3");
    CHECK(pod_model_find(&M, "a3")->step_total == 1);
}

static bool same_app(const pod_app_t *a, const pod_app_t *b) {
    return !strcmp(a->id, b->id) && !strcmp(a->name, b->name) && a->count == b->count && a->waiting == b->waiting &&
           a->working == b->working;
}

// The daemon's app list replaces the model's whole; the same list pushed again costs no redraw.
static void pod_model_test_apps(void) {
    fresh();
    const pod_app_t rows[3] = {{"codex", "ChatGPT", 3, 1, 2}, {"vscode", "VS Code", 1, 0, 0}, {"warp", "Warp", 2, 2, 0}};
    uint32_t rev = M.revision;
    pod_model_apps(&M, rows, 3, "codex");
    CHECK(M.app_count == 3);
    for (int i = 0; i < 3; i++) CHECK(same_app(&M.apps[i], &rows[i]));
    CHECK(!strcmp(M.app_shown, "codex"));
    CHECK(M.revision != rev);
    rev = M.revision;
    pod_model_apps(&M, rows, 3, "codex");
    CHECK(M.revision == rev);
    pod_model_apps(&M, rows, 3, "vscode");
    CHECK(M.revision != rev && !strcmp(M.app_shown, "vscode"));
    // A shorter list leaves no stale row behind it.
    pod_model_apps(&M, rows, 2, "vscode");
    CHECK(M.app_count == 2 && M.apps[2].id[0] == 0 && M.apps[2].count == 0);
    pod_app_t many[17];
    memset(many, 0, sizeof many);
    for (int i = 0; i < 17; i++) { snprintf(many[i].id, sizeof many[i].id, "a%d", i); many[i].count = 1; }
    pod_model_apps(&M, many, 17, "");
    CHECK(M.app_count == 16 && !strcmp(M.apps[15].id, "a15"));
    rev = M.revision;
    pod_model_apps(&M, rows, 0, "");
    CHECK(M.app_count == 0 && M.revision != rev);
    pod_model_apps(&M, rows, 1, NULL);
    CHECK(M.app_count == 1 && M.app_shown[0] == 0);
    pod_model_apps(&M, NULL, 3, "");
    CHECK(M.app_count == 0);
    pod_model_apps(&M, rows, -1, "");
    CHECK(M.app_count == 0);
}

static void pod_model_test_apps_switch(void) {
    fresh();
    CHECK(!M.apps_switch);
    uint32_t rev = M.revision;
    pod_model_apps_switch(&M, true);
    CHECK(M.apps_switch && M.revision != rev);
    rev = M.revision;
    pod_model_apps_switch(&M, true);
    CHECK(M.apps_switch && M.revision == rev);
}

// One swarms item with no agent (the model hides it) and n of them listed.
static void swarms_listed(int n) {
    cable_swarm_t sw[1];
    memset(sw, 0, sizeof sw);
    snprintf(sw[0].id, sizeof sw[0].id, "s0");
    sw[0].agents = 0; sw[0].panes = 1;
    pod_model_swarms(&M, sw, NULL, NULL, n, "s0", NULL, 0);
}

// has_window: the last agents.end's tab, or the last swarms frame listing a tab (tab:"" while the view is an app's ring).
static void pod_model_test_window(void) {
    fresh();
    CHECK(!M.has_window && !M.machine_view);
    pod_model_view(&M, false, true);
    CHECK(M.has_window && !M.machine_view);
    pod_model_view(&M, true, false);
    CHECK(M.machine_view && !M.has_window);
    swarms_listed(1);
    CHECK(M.tab_count == 0 && M.swarm_n == 1);
    pod_model_view(&M, false, false);
    CHECK(M.has_window && !M.machine_view);
    swarms_listed(0);
    CHECK(!M.has_window && M.swarm_n == 0);
    pod_model_view(&M, true, true);
    uint32_t rev = M.revision;
    pod_model_view(&M, true, true);
    CHECK(M.revision == rev && M.has_window && M.machine_view);
}

// Host and caps are set on an agent already in the roster; every agent starts with all four caps.
static void pod_model_test_agent_app(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    CHECK(a->caps == POD_CAPS_ALL && a->host[0] == 0);
    uint32_t rev = M.revision;
    pod_model_agent_app(&M, "a1", "codex", POD_CAP_S | POD_CAP_F);
    CHECK(!strcmp(a->host, "codex") && a->caps == (POD_CAP_S | POD_CAP_F) && M.revision != rev);
    rev = M.revision;
    pod_model_agent_app(&M, "a1", "codex", POD_CAP_S | POD_CAP_F);
    CHECK(M.revision == rev);
    pod_model_agent_app(&M, "a1", NULL, 0xFF);
    CHECK(a->host[0] == 0 && a->caps == POD_CAPS_ALL && M.revision != rev);
    rev = M.revision;
    int n = M.agent_count;
    pod_model_agent_app(&M, "zz", "codex", POD_CAP_S);
    CHECK(M.agent_count == n && !pod_model_find(&M, "zz") && M.revision == rev);
    // No `agent` row: a library agent and an offline tab member.
    pod_model_library_row(&M, "b1", "Delta", "codex", "box", "idle", 1, 10);
    CHECK(pod_model_find(&M, "b1")->caps == POD_CAPS_ALL);
    cable_swarm_t sw[1];
    memset(sw, 0, sizeof sw);
    snprintf(sw[0].id, sizeof sw[0].id, "s0");
    sw[0].agents = 1; sw[0].panes = 1;
    const char *ids[] = {"far"};
    const char *const *idl[1] = {ids};
    uint8_t cnt[1] = {1};
    static pod_member_meta_t meta[1][POD_PANES_MAX];
    memset(meta, 0, sizeof meta);
    meta[0][0] = (pod_member_meta_t){"Stylist", "codex", "Studio", true, false};
    pod_model_swarms_meta(&M, sw, idl, cnt, 1, "s0", NULL, 0, meta);
    const pod_agent_t *far = pod_model_find(&M, "far");
    CHECK(far && far->state == POD_OFFLINE && far->caps == POD_CAPS_ALL);
}

// A dropped link forgets what the next session says again; the tabs (and so swarm_n) stay, as today.
static void pod_model_test_link_clears_apps(void) {
    for (int listed = 1; listed >= 0; listed--) {
        fresh();
        const pod_app_t rows[1] = {{"codex", "ChatGPT", 3, 1, 2}};
        pod_model_apps(&M, rows, 1, "codex");
        pod_model_apps_switch(&M, true);
        pod_model_view(&M, true, true);
        swarms_listed(listed);
        pod_model_link(&M, true);
        pod_model_link(&M, false);
        CHECK(M.app_count == 0 && M.app_shown[0] == 0 && !M.apps_switch && !M.machine_view && !M.tab_open);
        CHECK(M.swarm_n == listed && M.has_window == (listed > 0));
    }
}

static void pod_model_test_host_names(void) {
    const char *pairs[][2] = {{"orca", "Orca"}, {"herdr", "herdr"}, {"rex", "Rex"}, {"zellij", "Zellij"},
                              {"tmux", "tmux"}, {"kitty", "kitty"}, {"wezterm", "WezTerm"}, {"ghostty", "Ghostty"},
                              {"cmux", "cmux"}, {"iterm", "iTerm2"}, {"vscode", "VS Code"}, {"cursor", "Cursor"},
                              {"warp", "Warp"}, {"claude", "Claude"}, {"codex", "ChatGPT"}, {"opencode", "opencode"},
                              {"harness", "Harness"}};
    for (unsigned i = 0; i < sizeof pairs / sizeof pairs[0]; i++) {
        char want[48];
        snprintf(want, sizeof want, "See it in %s", pairs[i][1]);
        CHECK(!strcmp(pod_host_name(pairs[i][0]), pairs[i][1]));
        CHECK(!strcmp(pod_host_see_it(pairs[i][0]), want));
    }
    CHECK(!strcmp(pod_host_name("codex"), "ChatGPT") && !strcmp(pod_host_see_it("codex"), "See it in ChatGPT"));
    CHECK(!strcmp(pod_host_see_it("claude"), "See it in Claude"));
    const char *other[] = {"nope", "", NULL};
    for (int i = 0; i < 3; i++)
        CHECK(!strcmp(pod_host_name(other[i]), "Terminal") && !strcmp(pod_host_see_it(other[i]), "See it in Terminal"));
    CHECK(pod_host_see_it("codex") == pod_host_see_it("codex"));
}

// Chef or builder (owner, 2026-10-16): a turn draws once as it starts (pod_model_random) and keeps it to its end, through
// activity, steps and a question; the room and the Home card play the same scene. No source (host default): always the chef.
static uint32_t rnd_n;
static uint32_t rnd_count(void) { return rnd_n++; }
static void pod_model_test_work_alt(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_turn(&M, "a1", "started", "", 0, 1000);
    CHECK(a->state == POD_WORKING && !a->work_alt && ph_room_scene(&M, a) == POD_SCENE_WORK && ph_card_scene(&M, a) == POD_SCENE_WORK);
    pod_model_turn(&M, "a1", "done", "", 3, 1500);
    pod_model_random(rnd_count);
    rnd_n = 1;
    pod_model_turn(&M, "a1", "started", "", 0, 2000);
    CHECK(a->work_alt && rnd_n == 2 && ph_room_scene(&M, a) == POD_SCENE_WORK_ALT && ph_card_scene(&M, a) == POD_SCENE_WORK_ALT);
    pod_model_turn(&M, "a1", "activity", "Reading files", 2, 2100);
    pod_model_turn(&M, "a1", "verb", "Infusing", 2, 2200);
    pod_model_turn(&M, "a1", "step", "Read · a.c", 3, 2300);
    pod_model_question(&M, "a1", "Delete the build folder?");
    CHECK(ph_room_scene(&M, a) == POD_SCENE_ASK);
    pod_model_question_close(&M, "a1");
    pod_model_turn(&M, "a1", "activity", "Writing", 4, 2400);
    CHECK(a->work_alt && rnd_n == 2 && ph_room_scene(&M, a) == POD_SCENE_WORK_ALT);   // one draw for the whole turn
    pod_model_turn(&M, "a1", "done", "", 5, 2500);
    pod_model_turn(&M, "a1", "started", "", 0, 3000);
    CHECK(!a->work_alt && rnd_n == 3);   // the next turn draws again: both come up
    rnd_n = 1;
    pod_model_turn(&M, "a2", "started", "", 0, 3000);   // Codex has no builder: a drawn builder plays its one WORK
    const pod_agent_t *b = pod_model_find(&M, "a2");
    CHECK(b->work_alt && ph_room_scene(&M, b) == POD_SCENE_WORK && ph_card_scene(&M, b) == POD_SCENE_WORK);
    // The room draws the builder at exactly 2x, as the chef (its 273 px gets the wider square).
    for (int k = 0; k < 2; k++) {
        ht_scene_t s; ht_scene_clear(&s, 0);
        ph_room_pet(&s, &M, a, k ? POD_SCENE_WORK_ALT : POD_SCENE_WORK, 380, 566, 0, 0);
        CHECK(s.count == 2 && s.runs[0].radius == 16 && s.runs[1].radius == 16);
    }
    pod_model_random(NULL);
}

// ── Needs you rows: who asks ──────────────────────────────────────────────────────────────────────────

static ht_need_t need(const char *id, const char *agent, const char *text, uint8_t kind, uint8_t act, const char *where) {
    ht_need_t r;
    memset(&r, 0, sizeof r);
    snprintf(r.id, sizeof r.id, "%s", id);
    snprintf(r.agent, sizeof r.agent, "%s", agent);
    snprintf(r.text, sizeof r.text, "%s", text);
    snprintf(r.where, sizeof r.where, "%s", where);
    r.kind = kind;
    r.act = act;
    return r;
}
static ht_need_t card(const char *id, const char *agent, const char *text) { return need(id, agent, text, HT_NEED_CARD, HT_NEED_VOICE, ""); }
// A card with no button and nowhere to answer: its agent goes on without the person (A2).
static ht_need_t proceeding(const char *id, const char *agent) { return need(id, agent, "Going ahead", HT_NEED_CARD, 0, ""); }
static bool asks_with(const pod_agent_t *a, const char *words) {
    const char *w = pod_model_asks(&M, a);
    return w && !strcmp(w, words) && pod_model_eff(&M, a) == POD_ASKING;
}
static bool not_asking(const pod_agent_t *a, pod_state_t shown) {
    return !pod_model_asks(&M, a) && pod_model_eff(&M, a) == shown && pod_model_state(&M, a, M.clock_ms) == shown;
}

// Without needs, who asks is the stored question, else a stored status `question`.
static void pod_model_test_asks_today(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1"), *b = pod_model_find(&M, "a2");
    CHECK(!M.needs_on && !pod_model_asks(&M, a));
    pod_model_turn(&M, "a1", "started", NULL, 0, 100);
    pod_model_question(&M, "a1", "Delete the build folder?");
    CHECK(asks_with(a, "Delete the build folder?"));
    pod_model_turn(&M, "a1", "started", NULL, 0, 200);          // a new turn does not end it: the daemon closes it
    CHECK(asks_with(a, "Delete the build folder?"));
    pod_model_question(&M, "a1", "Again?");
    pod_model_question_close(&M, "a1");                         // a question.close does
    CHECK(not_asking(a, POD_WORKING));
    pod_model_library_status(&M, "a2", "question", 300);        // a status alone asks, with no words
    CHECK(asks_with(b, ""));
}

// Without needs, a stored question and its entry outlive a turn's start, end or error, a sweep's status and a send of
// the Pod's own, as on the round dial: only the daemon's close, a newer question or a link drop ends it.
static void pod_model_test_question_outlives_turns(void) {
    static const char *const kinds[] = {"started", "done", "error"};
    static const pod_state_t after[] = {POD_WORKING, POD_DONE, POD_IDLE};
    for (unsigned k = 0; k < 3; k++) {
        fresh();
        const pod_agent_t *a = pod_model_find(&M, "a1");
        pod_model_turn(&M, "a1", "started", NULL, 0, 100);
        pod_model_question(&M, "a1", "Which file?");
        pod_model_unread_ask(&M, "a1", "Alpha", "Which file?", 150);
        pod_model_turn(&M, "a1", kinds[k], NULL, 0, 200);
        CHECK(asks_with(a, "Which file?") && pod_model_unread_find(&M, "a1") && pod_model_unread_find(&M, "a1")->ask);
        pod_model_question_close(&M, "a1");                     // closed after the turn moved on: it goes, the turn's state stays
        CHECK(not_asking(a, after[k]) && !a->question[0] && !pod_model_unread_find(&M, "a1"));
    }
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_question(&M, "a1", "Which file?");
    pod_model_library_status(&M, "a1", "idle", 300);
    CHECK(asks_with(a, "Which file?"));
    pod_model_library_status(&M, "a1", "working", 400);
    CHECK(asks_with(a, "Which file?"));
    pod_model_question(&M, "a1", "Which file?");                // asking again, then the Pod's own send
    pod_model_sent(&M, "a1", 500);
    CHECK(a->state == POD_WORKING && asks_with(a, "Which file?"));
    pod_model_unread_ask(&M, "a1", "Alpha", "Which file?", 600);
    pod_model_link(&M, true);
    pod_model_link(&M, false);                                  // a drop forgets it: the daemon re-sends what is still owed
    CHECK(not_asking(a, POD_WORKING) && !a->question[0] && !pod_model_unread_find(&M, "a1"));
}

// With needs on, a pane question's words ask only while the agent is stored asking: after a new turn a stored question
// with no row asks nothing, nor does a status `question` that follows (the host drops the row itself).
static void pod_model_test_needs_stored_ask_ends_with_turn(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_needs_on(&M, true, true);
    pod_model_question(&M, "a1", "Which file?");
    CHECK(asks_with(a, "Which file?"));
    pod_model_turn(&M, "a1", "started", NULL, 0, 100);
    CHECK(not_asking(a, POD_WORKING));
    pod_model_library_status(&M, "a1", "question", 200);
    CHECK(not_asking(a, POD_WORKING));
}

// With needs on, a link drop leaves a pane question's stored words asking, as it always has: the rule that a drop ends a
// stored question is the one without needs.
static void pod_model_test_needs_link_drop_keeps_the_question(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_needs_on(&M, true, true);
    pod_model_link(&M, true);
    pod_model_question(&M, "a1", "Which file?");
    pod_model_link(&M, false);
    CHECK(asks_with(a, "Which file?") && a->state == POD_ASKING);
}

// With needs on, a turn moving on ends the stored question and its entry (one filed before needs came on), as it always
// has: a question.close after it changes nothing, not even a redraw.
static void pod_model_test_needs_turn_ends_the_stored_question(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_unread_ask(&M, "a1", "Alpha", "Which file?", 50);
    pod_model_needs_on(&M, true, true);
    pod_model_question(&M, "a1", "Which file?");
    pod_model_turn(&M, "a1", "started", NULL, 0, 100);
    CHECK(not_asking(a, POD_WORKING) && !a->question[0] && !pod_model_unread_find(&M, "a1"));
    const uint32_t rev = M.revision;
    pod_model_question_close(&M, "a1");
    CHECK(M.revision == rev && not_asking(a, POD_WORKING));
}

// Needs coming on mid-link (a welcome on a live link) holds what needs on would hold: a question kept past its turn
// without needs ends with its entry, so a status `question` after it asks nothing; one still asking keeps its words.
static void pod_model_test_needs_on_ends_a_kept_question(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1"), *b = pod_model_find(&M, "a2");
    pod_model_turn(&M, "a1", "started", NULL, 0, 100);
    pod_model_question(&M, "a1", "Which file?");
    pod_model_unread_ask(&M, "a1", "Alpha", "Which file?", 150);
    pod_model_turn(&M, "a1", "started", NULL, 0, 200);   // kept without needs
    pod_model_question(&M, "a2", "Which branch?");
    pod_model_needs_on(&M, true, true);
    CHECK(not_asking(a, POD_WORKING) && !a->question[0] && !pod_model_unread_find(&M, "a1"));
    CHECK(asks_with(b, "Which branch?"));
    pod_model_library_status(&M, "a1", "question", 300);
    CHECK(not_asking(a, POD_WORKING));
}

static ht_need_t waiting(const char *id, const char *agent, const char *text) { return need(id, agent, text, HT_NEED_WAIT, 0, "Terminal"); }

// A wait or a pane question asks; a card never does: the agent's face keeps its last recap, and the card is in Notices
// and on its own page, as on the round dial (Diego, 2026-12-08).
static void pod_model_test_asks_from_rows(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1"), *b = pod_model_find(&M, "a2"), *c = pod_model_find(&M, "a3");
    pod_model_needs_on(&M, true, true);
    ht_need_t rows[] = {card("r1", "a1", "Ship it?"), waiting("r2", "a2", "Waiting on you"),
                        need("r3", "a3", "Pick one", HT_NEED_PANE, 0, "")};
    pod_model_needs(&M, rows, 3, 3, 100);
    CHECK(not_asking(a, POD_IDLE) && asks_with(b, "Waiting on you") && asks_with(c, "Pick one"));

    ht_need_t two[] = {waiting("r4", "a1", "Newest"), waiting("r1", "a1", "Ship it?")};   // newest first: the first's line
    pod_model_needs(&M, two, 2, 2, 200);
    CHECK(asks_with(a, "Newest") && not_asking(b, POD_IDLE));
    ht_need_t card_first[] = {card("r8", "a1", "Merge the branch?"), waiting("r4", "a1", "Newest")};   // a card ahead: the wait's
    pod_model_needs(&M, card_first, 2, 2, 210);
    CHECK(asks_with(a, "Newest"));

    // A proceeding card asks nothing: the face keeps its working or resting state (A2).
    pod_model_turn(&M, "a1", "started", NULL, 0, 300);
    pod_model_turn(&M, "a2", "started", NULL, 0, 300);
    pod_model_turn(&M, "a2", "done", NULL, 0, 310);
    ht_need_t goes[] = {proceeding("r5", "a1"), proceeding("r6", "a2")};
    pod_model_needs(&M, goes, 2, 2, 320);
    CHECK(M.needs.count == 2 && not_asking(a, POD_WORKING) && not_asking(b, POD_DONE));
    // Behind a proceeding card, the agent's row that waits on the person is still its line.
    ht_need_t mixed[] = {proceeding("r5", "a1"), waiting("r7", "a1", "Older ask")};
    pod_model_needs(&M, mixed, 2, 2, 330);
    CHECK(asks_with(a, "Older ask"));
}

// A done agent whose turn left a card keeps its Done and opens on its recap (Diego, 2026-12-08).
static void pod_model_test_card_keeps_the_recap(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_needs_on(&M, true, true);
    pod_model_turn(&M, "a1", "started", NULL, 0, 100);
    pod_model_recap(&M, "a1", "Fixed the bug. Added a test.", false);
    pod_model_turn(&M, "a1", "done", NULL, 0, 200);
    ht_need_t rows[] = {card("r1", "a1", "Merge the branch?")};
    pod_model_needs(&M, rows, 1, 1, 300);
    CHECK(not_asking(a, POD_DONE) && pod_model_opens_on_recap(&M, a));
}

// The rows are read at every call: what clears today's stored question does not clear a row.
static void pod_model_test_rows_outlive_turns(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1");
    pod_model_needs_on(&M, true, true);
    ht_need_t rows[] = {waiting("r1", "a1", "Ship it?")};
    pod_model_needs(&M, rows, 1, 1, 100);
    pod_model_turn(&M, "a1", "started", NULL, 0, 200);
    CHECK(asks_with(a, "Ship it?"));
    pod_model_turn(&M, "a1", "done", NULL, 0, 300);
    CHECK(asks_with(a, "Ship it?"));
    pod_model_turn(&M, "a1", "started", NULL, 0, 400);
    pod_model_question(&M, "a1", "Which file?");
    pod_model_question_close(&M, "a1");
    CHECK(asks_with(a, "Ship it?"));
    pod_model_needs(&M, NULL, 0, 0, 500);                       // a frame without it ends it
    CHECK(not_asking(a, POD_WORKING));
}

// Q1: with needs on, a pane question's stored words ask with no row; a library status alone does not.
static void pod_model_test_stored_ask_without_row(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1"), *b = pod_model_find(&M, "a2");
    pod_model_needs_on(&M, true, true);
    pod_model_question(&M, "a1", "Which file?");
    CHECK(asks_with(a, "Which file?"));
    pod_model_library_status(&M, "a2", "question", 100);       // no words, no row: mid-turn
    CHECK(b->state == POD_WORKING && not_asking(b, POD_WORKING));
    ht_need_t rows[] = {waiting("r1", "a1", "Ship it?")};
    pod_model_needs(&M, rows, 1, 1, 200);
    CHECK(asks_with(a, "Ship it?"));                            // a row's line over the stored words
}

// Q1 on a needs session: a status `question` alone is mid-turn, so the turn's clock runs and its activity shows.
static void pod_model_test_status_question_keeps_the_turn(void) {
    fresh();
    const pod_agent_t *b = pod_model_find(&M, "a2");
    pod_model_needs_on(&M, true, true);
    pod_model_turn(&M, "a2", "started", NULL, 0, 1000);
    pod_model_turn(&M, "a2", "activity", "Reading", 2, 3000);
    pod_model_library_status(&M, "a2", "question", 4000);
    CHECK(pod_model_eff(&M, b) == POD_WORKING);
    CHECK(pod_agent_secs(b, 9000) > pod_agent_secs(b, 4000) && pod_agent_timer_ms(b, 9000) != UINT32_MAX);
    pod_model_turn(&M, "a2", "activity", "Writing", 9, 10000);
    CHECK(!strcmp(b->activity, "Writing") && pod_agent_secs(b, 10000) == 9);
}

// A tab member on an offline machine, known only from the daemon's metadata.
static const pod_agent_t *offline_member(void) {
    pod_model_reset(&M);
    cable_swarm_t sw[1];
    memset(sw, 0, sizeof sw);
    snprintf(sw[0].id, sizeof sw[0].id, "s0");
    sw[0].agents = 1; sw[0].panes = 1;
    const char *ids[] = {"far"};
    const char *const *idl[1] = {ids};
    uint8_t cnt[1] = {1};
    static pod_member_meta_t meta[1][POD_PANES_MAX];
    memset(meta, 0, sizeof meta);
    meta[0][0] = (pod_member_meta_t){"Stylist", "codex", "Diego's Mac", true, false};
    pod_model_swarms_meta(&M, sw, idl, cnt, 1, "s0", NULL, 0, meta);
    const pod_agent_t *far = pod_model_find(&M, "far");
    CHECK(far && pod_model_eff(&M, far) == POD_OFFLINE);
    return far;
}

// Asking comes before offline, needs on as off: without needs a question replaces the stored offline state; with
// needs a row asks over it, and once no row is held the agent reads offline again.
static void pod_model_test_offline_asks(void) {
    const pod_agent_t *far = offline_member();
    pod_model_question(&M, "far", "Proceed?");
    CHECK(asks_with(far, "Proceed?"));
    far = offline_member();
    pod_model_needs_on(&M, true, true);
    ht_need_t rows[] = {waiting("r1", "far", "Ship it?")};
    pod_model_needs(&M, rows, 1, 1, 100);
    CHECK(asks_with(far, "Ship it?"));
    pod_model_needs(&M, NULL, 0, 0, 200);
    CHECK(not_asking(far, POD_OFFLINE));
}

// Home's count (A1): every row, then the unread entries of agents that hold no row.
static void pod_model_test_notice_count_rows(void) {
    fresh();
    pod_model_unread_add(&M, "a1", "Alpha", "done one", 5, 100);
    pod_model_unread_add(&M, "a3", "Gamma", "done three", 5, 110);
    CHECK(pod_notice_count(&M) == 2);                           // needs off: as today
    pod_model_needs_on(&M, true, true);
    ht_need_t rows[] = {card("r1", "a1", "Ship it?"), card("r2", "a1", "Older"), proceeding("r3", "a2")};
    pod_model_needs(&M, rows, 3, 3, 200);
    CHECK(pod_notice_count(&M) == 3 + 1);                       // a proceeding card is a row; a1's entry waits
    pod_model_needs(&M, NULL, 0, 0, 300);
    CHECK(pod_notice_count(&M) == 2);
}

// An agent that holds only a proceeding card hides its finished turn's entry; the frame that drops the card counts it again.
static void pod_model_test_proceeding_row_goes(void) {
    fresh();
    pod_model_unread_add(&M, "a2", "Beta", "done two", 5, 100);
    pod_model_needs_on(&M, true, true);
    ht_need_t goes[] = {proceeding("r1", "a2")};
    pod_model_needs(&M, goes, 1, 1, 200);
    CHECK(pod_model_holds_row(&M, "a2") && pod_notice_count(&M) == 1);   // the row; a2's entry waits
    ht_need_t next[] = {card("r2", "a1", "Ship it?")};
    pod_model_needs(&M, next, 1, 1, 300);
    CHECK(!pod_model_holds_row(&M, "a2") && pod_notice_count(&M) == 1 + 1);
}

// Who a row names: its own name and engine, else its held agent's, else (no name anywhere) its agent id.
static void pod_model_test_need_who(void) {
    fresh();
    const char *name, *engine;
    ht_need_t r = card("r1", "a2", "Ship it?");
    snprintf(r.name, sizeof r.name, "Row name");
    snprintf(r.engine, sizeof r.engine, "gemini");
    pod_model_need_who(&M, &r, &name, &engine);
    CHECK(!strcmp(name, "Row name") && !strcmp(engine, "gemini"));
    r.name[0] = r.engine[0] = 0;                                  // the row says neither: its agent's
    pod_model_need_who(&M, &r, &name, &engine);
    CHECK(!strcmp(name, "Beta") && !strcmp(engine, "codex"));
    r = card("r2", "elsewhere", "Ship it?");                     // an agent the Pro does not hold
    pod_model_need_who(&M, &r, &name, &engine);
    CHECK(!strcmp(name, "elsewhere") && !strcmp(engine, ""));
    pod_model_agent(&M, "nameless", "", "claude", "mac");
    r = card("r3", "nameless", "Ship it?");
    pod_model_need_who(&M, &r, &name, &engine);
    CHECK(!strcmp(name, "nameless") && !strcmp(engine, "claude"));
}

static void pod_model_test_needs_off_forgets(void) {
    fresh();
    const pod_agent_t *a = pod_model_find(&M, "a1"), *b = pod_model_find(&M, "a2");
    pod_model_needs_on(&M, true, true);
    CHECK(M.needs_on && M.texts_on);
    ht_need_t rows[] = {waiting("r1", "a1", "Ship it?")};
    pod_model_needs(&M, rows, 1, 1, 100);
    snprintf(M.texts.slot[0].id, sizeof M.texts.slot[0].id, "r1");
    M.texts.slot[0].held = true;
    pod_model_needs_on(&M, true, false);                        // text off: the slots go, the rows stay
    CHECK(M.needs_on && !M.texts_on && !M.texts.slot[0].id[0] && M.needs.count == 1 && asks_with(a, "Ship it?"));
    pod_model_needs_on(&M, false, false);                       // off: the rows go
    CHECK(!M.needs_on && M.needs.count == 0 && !pod_model_asks(&M, a));
    CHECK(!pod_model_needs(&M, rows, 1, 1, 200) && M.needs.count == 0);   // a frame while off keeps nothing
    pod_model_library_status(&M, "a2", "question", 300);       // and who asks is today's again
    CHECK(asks_with(b, ""));
}

static void pod_model_test_needs_revision(void) {
    fresh();
    uint32_t rev = M.revision;
    pod_model_needs_on(&M, true, true);
    CHECK(M.revision != rev);
    rev = M.revision;
    pod_model_needs_on(&M, true, true);                         // unchanged: no redraw
    CHECK(M.revision == rev);
    ht_need_t rows[] = {card("r1", "a1", "Ship it?")};
    CHECK(!pod_model_needs(&M, rows, 1, 1, 100) && M.revision != rev);
    rev = M.revision;
    rows[0].ring = true;
    CHECK(pod_model_needs(&M, rows, 1, 1, 200) && M.revision != rev);   // true: a row rings
    rev = M.revision;
    pod_model_needs_on(&M, false, false);
    CHECK(M.revision != rev);
}

// A tab names an agent by the swarms frame's member id, whether the roster placed it or not (#4860).
static void pod_model_test_tab_names(void) {
    fresh();   // a1 a2 a3 on the roster
    static const char *x[] = {"a1", "a2", "a4"}, *y[] = {"a3", "a5"};   // a4, a5: named, not on the roster
    const char *const *ids[2] = {x, y};
    uint8_t cnt[2] = {3, 2};
    cable_swarm_t it[2] = {{"s1", "Build", 3, 3}, {"s2", "Docs", 2, 2}};
    cable_tile_t tiles[1] = {{0, 0, 1000, 1000, "a1"}};   // Build selected: a2 and a4 have no tile
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", tiles, 1);
    CHECK(M.tabs[0].count == 1 && M.tabs[0].agent[1] < 0);
    CHECK(pod_model_tab_names(&M, 0, "a1") && pod_model_tab_names(&M, 0, "a2") && pod_model_tab_names(&M, 0, "a4"));   // the tile branch's extra members
    CHECK(pod_model_tab_names(&M, 1, "a3") && pod_model_tab_names(&M, 1, "a5"));   // the ids branch: placed and unplaced
    CHECK(M.tabs[1].agent[0] >= 0 && M.tabs[1].agent[1] < 0);
    CHECK(!pod_model_tab_names(&M, 0, "a3") && !pod_model_tab_names(&M, 1, "a1") && !pod_model_tab_names(&M, 1, "zz"));   // unnamed
    CHECK(!pod_model_tab_names(&M, 0, "") && !pod_model_tab_names(&M, 0, NULL));
    CHECK(!pod_model_tab_names(&M, -1, "a1") && !pod_model_tab_names(&M, 2, "a1") && !pod_model_tab_names(&M, POD_TABS_MAX, "a1"));
}

// ── the Inbox mode: mode, talked rows, the random seam, app names, the calm pick ─────────────────────

static void pod_model_test_mode_change_bumps_revision(void) {
    pod_model_reset(&M);
    CHECK(M.mode == POD_MODE_PETS);
    uint32_t r = M.revision;
    CHECK(!pod_model_mode(&M, POD_MODE_PETS) && M.revision == r);
    CHECK(pod_model_mode(&M, POD_MODE_NEEDS) && M.mode == POD_MODE_NEEDS && M.revision != r);
    r = M.revision;
    CHECK(!pod_model_mode(&M, POD_MODE_NEEDS) && M.revision == r);
    CHECK(pod_model_mode(&M, POD_MODE_PETS) && M.mode == POD_MODE_PETS && M.revision != r);
}

static pod_talked_t talked_row(int i) {
    pod_talked_t t;
    memset(&t, 0, sizeof t);
    snprintf(t.id, sizeof t.id, "id%d", i);
    snprintf(t.name, sizeof t.name, "Agent %d", i);
    snprintf(t.engine, sizeof t.engine, "claude");
    snprintf(t.app, sizeof t.app, "codex");
    t.state = (pod_talked_state_t)(i % 4);
    return t;
}

static void pod_model_test_talked_replaces_and_counts(void) {
    pod_model_reset(&M);
    CHECK(!M.talked_known && M.talked_count == 0);
    pod_talked_t rows[12];
    for (int i = 0; i < 12; i++) rows[i] = talked_row(i);
    uint32_t r = M.revision;
    pod_model_talked(&M, rows, 3);
    CHECK(M.talked_known && M.talked_count == 3 && M.revision != r);
    CHECK(!strcmp(M.talked[0].id, "id0") && !strcmp(M.talked[2].name, "Agent 2") && M.talked[1].state == POD_TALKED_WORKING);
    r = M.revision;
    pod_model_talked(&M, rows, 3);                 // the same rows again: nothing a reader sees changed
    CHECK(M.revision == r);
    pod_model_talked(&M, rows + 1, 2);             // replaced, not merged
    CHECK(M.talked_count == 2 && !strcmp(M.talked[0].id, "id1") && M.talked[2].id[0] == 0 && M.revision != r);
    pod_model_talked(&M, rows, 12);                // more than POD_TALKED_MAX: cut at 10
    CHECK(M.talked_count == POD_TALKED_MAX && !strcmp(M.talked[9].id, "id9"));
    r = M.revision;
    pod_model_talked(&M, rows, 0);                 // an empty frame: known, and empty
    CHECK(M.talked_known && M.talked_count == 0 && M.revision != r);
    pod_model_talked(&M, NULL, 5);
    CHECK(M.talked_count == 0);
    // A field with no NUL is cut, never read past.
    pod_talked_t bad = talked_row(0);
    memset(bad.name, 'x', sizeof bad.name);
    pod_model_talked(&M, &bad, 1);
    CHECK(M.talked_count == 1 && strlen(M.talked[0].name) == sizeof bad.name - 1);
}

// A field that fills its size with no NUL: a name or an engine is cut on a whole character (é split at the end goes
// whole), an app is "" (a cut app id names another app), and an id drops its row (a cut id names another agent).
static void pod_model_test_talked_unterminated_fields(void) {
    pod_model_reset(&M);
    pod_talked_t rows[3] = {talked_row(0), talked_row(1), talked_row(2)};
    memset(rows[0].name, 'x', sizeof rows[0].name);
    memcpy(rows[0].name + sizeof rows[0].name - 2, "\xC3\xA9", 2);   // é in the last two bytes: forcing a NUL splits it
    memset(rows[0].engine, 'e', sizeof rows[0].engine);
    memcpy(rows[0].engine + sizeof rows[0].engine - 2, "\xC3\xA9", 2);
    memset(rows[0].app, 'p', sizeof rows[0].app);
    memset(rows[1].id, 'i', sizeof rows[1].id);
    pod_model_talked(&M, rows, 3);
    CHECK(M.talked_count == 2 && !strcmp(M.talked[0].id, "id0") && !strcmp(M.talked[1].id, "id2"));
    CHECK(strlen(M.talked[0].name) == sizeof rows[0].name - 2 && M.talked[0].name[0] == 'x');
    CHECK(strlen(M.talked[0].engine) == sizeof rows[0].engine - 2 && M.talked[0].app[0] == 0);
    CHECK(M.talked[2].id[0] == 0);
}

static uint32_t rnd_fixed(void) { return 0xC0FFEEu; }

static void pod_model_test_rand_uses_the_seam(void) {
    pod_model_random(rnd_fixed);
    CHECK(pod_model_rand() == 0xC0FFEEu);
    pod_model_random(rnd_count);
    rnd_n = 7;
    CHECK(pod_model_rand() == 7 && pod_model_rand() == 8);
    pod_model_random(NULL);
    CHECK(pod_model_rand() == 0);
}

static void pod_model_test_app_name_from_the_apps_list(void) {
    pod_model_reset(&M);
    pod_app_t apps[2];
    memset(apps, 0, sizeof apps);
    snprintf(apps[0].id, sizeof apps[0].id, "codex");
    snprintf(apps[0].name, sizeof apps[0].name, "ChatGPT");
    snprintf(apps[1].id, sizeof apps[1].id, "harness");
    snprintf(apps[1].name, sizeof apps[1].name, "Harness");
    pod_model_apps(&M, apps, 2, "harness");
    const char *n = pod_model_app_name(&M, "codex");
    CHECK(n && !strcmp(n, "ChatGPT"));
    n = pod_model_app_name(&M, "harness");
    CHECK(n && !strcmp(n, "Harness"));
    CHECK(pod_model_app_name(&M, "") == NULL);
    CHECK(pod_model_app_name(&M, NULL) == NULL);
    CHECK(pod_model_app_name(&M, "vscode") == NULL);
}

static uint32_t lcg_state;
static uint32_t rnd_lcg(void) { lcg_state = lcg_state * 1664525u + 1013904223u; return lcg_state >> 8; }

static void pod_model_test_calm_pick_without_wall_is_orbit(void) {
    pod_model_reset(&M);
    pod_model_random(rnd_count);
    rnd_n = 0;
    for (int i = 0; i < 100; i++) CHECK(pod_model_calm_pick(&M) == POD_CALM_ORBIT);
    CHECK(rnd_n == 0);   // nothing to draw between
    pod_model_random(NULL);
}

static void pod_model_test_calm_pick_with_wall_reaches_both(void) {
    pod_model_reset(&M);
    pod_model_wall(&M, 1796812920u, 0, true, 1000);
    CHECK(M.wall.set);
    pod_model_random(rnd_lcg);
    lcg_state = 42;
    int seen[2] = {0, 0};
    for (int i = 0; i < 100; i++) {
        pod_calm_t c = pod_model_calm_pick(&M);
        CHECK(c == POD_CALM_STANDBY || c == POD_CALM_ORBIT);
        seen[c]++;
    }
    CHECK(seen[POD_CALM_STANDBY] > 0 && seen[POD_CALM_ORBIT] > 0);
    pod_model_random(NULL);
}

// The Talk lists' model reads (#5320: the Pro's and the Max's alike): a tab's agents in pane order, whether a tab holds
// a question, and whether a Recents row's agent is offline.
static void pod_model_test_talk_list_reads(void) {
    fresh();
    cable_swarm_t it[2] = {{"s1", "Build", 2, 2}, {"s2", "Docs", 3, 3}};
    const char *const *ids[2] = {ids_a, ids_b};
    uint8_t cnt[2] = {2, 3};
    pod_model_swarms(&M, it, ids, cnt, 2, "s1", NULL, 0);
    const pod_agent_t *l[POD_AGENTS_MAX];
    CHECK(pod_model_tab_agents(&M, 0, l, POD_AGENTS_MAX) == 2 && !strcmp(l[0]->id, "a1") && !strcmp(l[1]->id, "a2"));
    CHECK(pod_model_tab_agents(&M, 1, l, POD_AGENTS_MAX) == 2 && !strcmp(l[0]->id, "a3") && !strcmp(l[1]->id, "a1"));   // "ghost" skipped
    CHECK(pod_model_tab_agents(&M, 1, l, 1) == 1);   // bounded by max
    CHECK(pod_model_tab_agents(&M, 2, l, POD_AGENTS_MAX) == 0 && pod_model_tab_agents(&M, -7, l, POD_AGENTS_MAX) == 0);
    CHECK(!pod_model_tab_waits(&M, &M.tabs[0]) && !pod_model_tab_waits(&M, &M.tabs[1]));
    pod_model_question(&M, "a3", "Ship it?");
    CHECK(!pod_model_tab_waits(&M, &M.tabs[0]) && pod_model_tab_waits(&M, &M.tabs[1]));
    pod_talked_t r = {0};
    strcpy(r.id, "a2");
    CHECK(!pod_model_talked_off(&M, &r));
    ((pod_agent_t *)pod_model_find(&M, "a2"))->state = POD_OFFLINE;
    CHECK(pod_model_talked_off(&M, &r));
    strcpy(r.id, "zz");   // outside the ring: not known to be offline
    CHECK(!pod_model_talked_off(&M, &r));
}

int main(void) {
    pod_model_test_work_alt();
    pod_model_test_states();
    pod_model_test_stale_busy();
    pod_model_test_library_vs_turn_order();
    pod_model_test_library_failed();
    pod_model_test_tabs_with_ids();
    pod_model_test_no_agent_ids();
    pod_model_test_hides_agentless_tabs();
    pod_model_test_shared_agent();
    pod_model_test_recap_lines();
    pod_model_test_recap_cut();
    pod_model_test_agents_end_drops();
    pod_model_test_restore_vs_live();
    pod_model_test_library_row_adds();
    pod_model_test_agents_end_keeps_library();
    pod_model_test_library_sweep_drops_stale();
    pod_model_test_library_cap_preference();
    pod_model_test_full_ring_replaced();
    pod_model_test_full_ring_mixed();
    pod_model_test_full_ring_takes_unsent_first();
    pod_model_test_recap_exact_fill();
    pod_model_test_clock_wrap();
    pod_model_test_tiles_beat_ids();
    pod_model_test_effective_state();
    pod_model_test_activity_edges();
    pod_model_test_empty_activity_keeps_the_line();
    pod_model_test_steps();
    pod_model_test_verb();
    pod_model_test_tool_steps();
    pod_model_test_recent();
    pod_model_test_offline_members();
    pod_model_test_unread();
    pod_model_test_unread_expiry();
    pod_model_test_recap_joined_matches_the_old_join();
    pod_model_test_console_data();
    pod_model_test_step_total_and_fresh();
    pod_model_test_apps();
    pod_model_test_apps_switch();
    pod_model_test_window();
    pod_model_test_agent_app();
    pod_model_test_link_clears_apps();
    pod_model_test_host_names();
    pod_model_test_asks_today();
    pod_model_test_question_outlives_turns();
    pod_model_test_needs_stored_ask_ends_with_turn();
    pod_model_test_needs_link_drop_keeps_the_question();
    pod_model_test_needs_turn_ends_the_stored_question();
    pod_model_test_needs_on_ends_a_kept_question();
    pod_model_test_asks_from_rows();
    pod_model_test_card_keeps_the_recap();
    pod_model_test_rows_outlive_turns();
    pod_model_test_stored_ask_without_row();
    pod_model_test_status_question_keeps_the_turn();
    pod_model_test_offline_asks();
    pod_model_test_notice_count_rows();
    pod_model_test_proceeding_row_goes();
    pod_model_test_need_who();
    pod_model_test_needs_off_forgets();
    pod_model_test_needs_revision();
    pod_model_test_tab_names();
    pod_model_test_mode_change_bumps_revision();
    pod_model_test_talked_replaces_and_counts();
    pod_model_test_talked_unterminated_fields();
    pod_model_test_rand_uses_the_seam();
    pod_model_test_app_name_from_the_apps_list();
    pod_model_test_calm_pick_without_wall_is_orbit();
    pod_model_test_calm_pick_with_wall_reaches_both();
    pod_model_test_talk_list_reads();
    printf("Pod model: PASS (%d checks)\n", checks);
    return 0;
}
