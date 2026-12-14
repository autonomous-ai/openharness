// Renders Harness Max's screens to a PPM, for the golden (test/golden.sh). The scene is what the device draws: a fixed
// fixture fed through main/app/max_feed.c's callbacks and main/app/max_talk.c's rules, its screen drawn by
// main/app/max_view.c.
//   max_render <screen> <out.ppm>
//     unlinked: Not connected; empty: linked with the Orca row and no agents; page1, page2: the Overview's two pages;
//     page-working, page-done, page-needs: auth-refactor's, flaky-e2e's and fix-login's pages;
//     recap, recap-scrolled: flaky-e2e's page with frame 07's recap, and with four more lines after a 2-row drag;
//     talk-listening, talk-sending: Talk from auth-refactor's page, 7 s in, before and after the send tap;
//     overview-1, overview-3, overview-7: the Overview of 1, 3 and 7 agents under Harness, nothing waiting;
//     overview-ghostty: page 1 under Ghostty;
//     the Needs you screens (needs()): card, card-reply-alone, card-answer-in, card-kn, card-sending, card-again,
//     card-not-sent, card-reply-talk, toast, bell-2, bell-12 (the bell with 2 and 12 waiting);
//     the update over page 1 (updating()): update-0, update-42, update-restarting, update-failed;
//     the Apps page from page 1 (apps_page()): apps, frame 09's six cards; apps-page2, the second page of nine apps;
//     apps-none, no app with agents;
//     overview-bell-done: page1 with flaky-e2e's turn filed POD_TIER_LIST, the bell counting its entry;
//     the Inbox mode (inbox()): inbox-1, inbox-kn, inbox-long, inbox-clarify, inbox-sent, calm-orbit,
//     calm-orbit-asleep, calm-clock, calm-clock-idle; Talk's lists (talk_lists()): talk-lists, talk-lists-norecents,
//     talk-tabs, talk-agents, talk-lists-needs;
//     notice-queued: page 1 with the daemon's toast in the notice's pill (toasted())
#include <stdio.h>
#include <string.h>

#include "max_feed.h"
#include "max_talk.h"
#include "max_view.h"

// A fixed clock, so the working clock and the ages read the same on every run.
#define NOW 1000000u

static pod_model_t m;
static max_feed_t f;
static max_screen_t screen;
static max_hits_t hits;
static ht_scene_t s;
static uint16_t px[HT_WIDTH * HT_HEIGHT];

// The row the daemon sends while the app's window is shown: Orca's, or overview-ghostty's Ghostty.
static void apps(const char *id, const char *name)
{
    cable_app_t row = {.count = 6};
    strcpy(row.id, id);
    strcpy(row.name, name);
    max_feed_apps(&f, &row, 1, id);
}

// The first n of seven agents, fed in the daemon's order: two asking, one working, one done, one failed, two resting.
// flaky-e2e's turn ends with `done_tier`. `shown`: the app's window is shown (its column), else Harness's tab.
static void agents(pod_tier_t done_tier, int n, bool shown)
{
    static const pro_agent_row_t rows[] = {
        {.id = "fix-login", .name = "fix-login", .engine = "claude", .host = "orca"},
        {.id = "rate-limiter", .name = "rate-limiter", .engine = "codex", .host = "orca"},
        {.id = "auth-refactor", .name = "auth-refactor", .engine = "claude", .host = "orca"},
        {.id = "flaky-e2e", .name = "flaky-e2e", .engine = "claude", .host = "orca"},
        {.id = "migrate-db", .name = "migrate-db", .engine = "codex", .host = "orca"},
        {.id = "docs-pass", .name = "docs-pass", .engine = "claude", .host = "orca"},
        {.id = "release-notes", .name = "release-notes", .engine = "codex", .host = "orca"},
    };
    // The feed ignores what comes for an agent the list does not hold, so the turns below need no guard.
    max_feed_agents(&f, rows, n, shown, true, NOW - 300000);
    max_feed_question(&f, "fix-login", "q1", "Keep the Safari 15 cookie fallback, or delete it?");
    max_feed_question(&f, "rate-limiter", "q2", "Limit by user or by IP?");
    max_feed_turn(&f, "auth-refactor", "started", "", 0, NOW - 222000);
    max_feed_turn(&f, "auth-refactor", "verb", "Editing", -1, NOW - 222000);
    max_feed_turn(&f, "auth-refactor", "activity", "session.ts", -1, NOW - 222000);
    max_feed_turn(&f, "flaky-e2e", "started", "", 0, NOW - 120000);
    max_feed_summary(&f, "flaky-e2e", "", "Fixed the flaky login test.", "", false, done_tier, NOW - 120000);
    max_feed_turn(&f, "migrate-db", "started", "", 0, NOW - 300000);
    max_feed_summary(&f, "migrate-db", "", "Migration stopped at step 3.", "", true, POD_TIER_SILENT, NOW - 300000);
    max_feed_turn(&f, "migrate-db", "error", "", 0, NOW - 300000);
}

// A Needs you row as the daemon's frame sends it, one that may take the glass.
static ht_need_t need(const char *id, const char *agent, const char *engine, uint8_t kind, uint8_t act,
                      const char *where, const char *text)
{
    ht_need_t r;
    memset(&r, 0, sizeof r);
    strcpy(r.id, id);
    strcpy(r.agent, agent);
    strcpy(r.name, agent);
    strcpy(r.engine, engine);
    strcpy(r.where, where);
    strcpy(r.text, text);
    r.kind = kind;
    r.act = act;
    r.take = true;
    return r;
}

#define T_TAKE (NOW - 10000)    // the card takes the glass, 10 s before the render
#define T_PRESS (T_TAKE + 1000) // a press on it, past its dead time
static const max_voice_t OPEN = {.open = true};

// The card's Reply on n1: pressed at `at`, its begin returned with the mic open. False when Talk is not listening.
static bool reply(uint32_t at)
{
    if (max_feed_reply(&f, "n1", false, at) != MAX_TALK_DO_BEGIN) return false;
    max_feed_talk_begun(&f, true, at);
    max_feed_talk_tick(&f, &OPEN, at);
    return f.talk.phase == MAX_TALK_LISTENING;
}

// n1's Clarify pressed and marked as max_app.c does. False when it did not go out.
static bool clarify(void)
{
    pod_out_t out;
    return max_feed_card_act(&f, POD_A_NEED_CLARIFY, "n1", T_PRESS, &out) && out.fx == POD_FX_CLARIFY &&
           max_feed_clarify(&f, "n1", "fix-login", "c-1", T_PRESS + 50);
}

// The Needs you screens, with needs and whole texts on: the rows fed, then the feed's tick, as max_app.c drives them.
// fix-login's text card (Reply and Clarify), rate-limiter's Reply alone, and auth-refactor's permission answered in Orca.
// NULL, or why the fixture did not reach its screen.
static const char *needs(const char *name)
{
    ht_need_t fix = need("n1", "fix-login", "claude", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, "",
                         "Waiting · Keep the Safari 15 cookie fallback, or delete it? Old iPads still send it: about 2% "
                         "of logins last week. · Suggest: keep it");
    ht_need_t rate = need("n2", "rate-limiter", "codex", HT_NEED_CARD, HT_NEED_VOICE, "",
                          "Limit by user or by IP? By user is fairer to teams behind one office IP.");
    const ht_need_t perm = need("n3", "auth-refactor", "claude", HT_NEED_WAIT, 0, "Orca",
                                "Claude needs your permission to use Bash: npm publish --tag next");
    max_feed_needs_on(&f, true, true);
    if (!strcmp(name, "bell-2")) {   // two rows that wait in Notices: neither takes the glass
        fix.take = rate.take = false;
        max_feed_needs(&f, (ht_need_t[]){fix, rate}, 2, 2, T_TAKE);
        max_feed_card_tick(&f, NOW);
        max_feed_screen(&f, &screen);
        return screen.kind == MAX_SCREEN_OVERVIEW && screen.waiting == 2 ? NULL : "no bell for two waiting";
    }
    if (!strcmp(name, "bell-12")) {   // eight rows that wait in Notices, and four turns filed as asked to be told
        ht_need_t rows[HT_NEEDS_MAX];
        for (int i = 0; i < HT_NEEDS_MAX; i++) {
            char id[8], agent[16];
            snprintf(id, sizeof id, "w%d", i);
            snprintf(agent, sizeof agent, "away-%d", i);
            rows[i] = need(id, agent, "claude", HT_NEED_CARD, HT_NEED_VOICE, "", "Ship it?");
            rows[i].take = false;
        }
        max_feed_needs(&f, rows, HT_NEEDS_MAX, HT_NEEDS_MAX, T_TAKE);
        static const char *const told[] = {"auth-refactor", "flaky-e2e", "migrate-db", "docs-pass"};
        for (int i = 0; i < 4; i++)
            max_feed_summary(&f, told[i], "", "Done.", "", false, POD_TIER_LIST, NOW - 60000 + (uint32_t)i * 1000);
        max_feed_card_tick(&f, NOW);
        max_feed_screen(&f, &screen);
        return screen.kind == MAX_SCREEN_OVERVIEW && screen.waiting == 12 ? NULL : "no bell for twelve waiting";
    }
    if (!strcmp(name, "toast")) {   // fix-login rings under a finger: the toast, and the card after the lift
        fix.ring = true;
        max_feed_touch(&f, true, NOW - 1000);
        max_feed_needs(&f, &fix, 1, 1, NOW - 500);
        max_feed_card_tick(&f, NOW);
        max_feed_screen(&f, &screen);
        return screen.kind == MAX_SCREEN_OVERVIEW && screen.toast ? NULL : "no toast over the Overview";
    }
    if (!strcmp(name, "card-reply-alone")) max_feed_needs(&f, &rate, 1, 1, T_TAKE);
    else if (!strcmp(name, "card-answer-in")) max_feed_needs(&f, &perm, 1, 1, T_TAKE);
    else if (!strcmp(name, "card-kn")) max_feed_needs(&f, (ht_need_t[]){fix, rate, perm}, 3, 3, T_TAKE);
    else max_feed_needs(&f, &fix, 1, 1, T_TAKE);
    if (!max_feed_card_tick(&f, T_TAKE)) return "the card did not take the glass";
    if (!strcmp(name, "card-kn") && !max_feed_card_turn(&f, +1, T_PRESS)) return "no second page";
    if (!strcmp(name, "card-sending") && !clarify()) return "the Clarify did not go out";
    if (!strcmp(name, "card-not-sent")) {
        if (!clarify()) return "the Clarify did not go out";
        max_feed_clarify_result(&f, "n1", "c-1", false, NULL, T_PRESS + 2000);
    }
    if (!strcmp(name, "card-again")) {   // the words went, and the daemon heard nothing in them
        if (!reply(T_PRESS)) return "the Reply is not listening";
        if (max_feed_talk_tap(&f, false, false, T_PRESS + 3000) != MAX_TALK_DO_SEND) return "the tap did not send";
        max_feed_voice_result(&f, true, false, "Didn't catch that", T_PRESS + 4000);
    }
    if (!strcmp(name, "card-reply-talk")) {   // as talk(): 7 s in, at the same spread of levels
        if (!reply(NOW - 7000)) return "the Reply is not listening";
        for (unsigned k = 1; k <= 70; k++)
            max_feed_talk_tick(&f, &(max_voice_t){.open = true, .heard = true, .level = (k * 7) % 5},
                               NOW - 7000 + k * 100);
    }
    max_feed_card_tick(&f, NOW);
    max_feed_screen(&f, &screen);
    if (!strcmp(name, "card-reply-talk"))
        return screen.kind == MAX_SCREEN_TALK && f.talk.reply[0] ? NULL : "the Reply's Talk is not on the glass";
    return screen.kind == MAX_SCREEN_CARD ? NULL : "the card is not on the glass";
}

// The Inbox mode (#5320) over the six agents, needs and whole texts on: inbox-1, fix-login's question; inbox-kn, page 2
// of four rows from three engines and apps; inbox-long, an 8-line question dragged three lines down; inbox-clarify,
// Not sent. Try again. over the card after a Clarify; inbox-sent, the check 200 ms after a Reply reached its agent.
// Calm: calm-orbit and calm-clock with three working (Mon 14 Dec 09:41 on the clock), calm-orbit-asleep and
// calm-clock-idle with nobody working. NULL, or why the fixture did not reach its screen.
static const char *inbox(const char *name)
{
    const bool calm = !strncmp(name, "calm-", 5), idle = strstr(name, "asleep") || strstr(name, "idle");
    // Mon 14 Dec 2026 09:41 UTC at NOW, the clock frame taken before every event the fixture feeds (the model's clock
    // only moves on, and a wall frame after it would read as one 49.7 days old)
    if (!strncmp(name, "calm-clock", 10)) pod_model_wall(&m, 1797241260u - 600u, 0, true, NOW - 600000);
    if (idle) max_feed_agents(&f, NULL, 0, true, true, NOW);
    else if (calm) {   // auth-refactor works already: two more, one of them Codex
        max_feed_turn(&f, "docs-pass", "started", "", 0, NOW - 60000);
        max_feed_turn(&f, "migrate-db", "started", "", 0, NOW - 30000);
    }
    max_feed_needs_on(&f, true, true);
    max_feed_inbox(&f, true, NOW);
    if (calm) {
        max_feed_card_tick(&f, NOW);
        max_feed_screen(&f, &screen);
        const pod_calm_t want = strstr(name, "orbit") ? POD_CALM_ORBIT : POD_CALM_STANDBY;
        if (screen.kind != MAX_SCREEN_CALM || screen.calm != want) return "not that calm scene";
        return pod_home_working(&m) == (idle ? 0 : 3) ? NULL : "not that many working";
    }
    ht_need_t fix = need("n1", "fix-login", "claude", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, "",
                         "The payment test fails only when the clock passes midnight. Should I freeze the clock in the "
                         "test, or fix the date math in nextBillingDay?");
    strcpy(fix.app, "orca");
    static const cable_app_t three[] = {{"orca", "Orca", 6, 1, 1}, {"vscode", "VS Code", 1, 0, 0},
                                        {"terminal", "Terminal", 1, 0, 0}};
    if (!strcmp(name, "inbox-kn")) max_feed_apps(&f, three, 3, "orca");
    static const char LONG[] = "Before I migrate the billing tables I need to know whether the old invoices keep their "
                         "currency.\nThe migration touches every row written since March.\nIt cannot be undone "
                         "without the nightly backup.\nSo I would rather ask first than guess and redo it all.\nThe "
                         "new rows already use euros.\nThe old ones are in dollars and pounds.\nFinance wants one "
                         "currency per account.\nTell me which and I go on.\nOr say wait and I hold the branch.\nThe branch is "
        "billing-currency and it has two commits on it so far: the schema change and the backfill script, neither "
        "run.\nIf you want both currencies kept I will add a column for the original and convert only the totals "
        "shown on the dashboard.\nIf you want one currency I will convert every row at the rate of the day it was "
        "written, from the rates table we already keep.";
    ht_need_t rate = need("n2", "rate-limiter", "codex", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, "",
                          "Limit by user or by IP? By user is fairer to teams behind one office IP.");
    strcpy(rate.app, "vscode");
    ht_need_t gem = need("n3", "release-notes", "gemini", HT_NEED_CARD, HT_NEED_VOICE, "",
                         "Ship the notes as they are, or wait for the changelog?");
    strcpy(gem.app, "terminal");
    ht_need_t perm = need("n4", "auth-refactor", "claude", HT_NEED_WAIT, 0, "Orca",
                          "Claude needs your permission to use Bash: npm publish --tag next");
    if (!strcmp(name, "inbox-kn")) max_feed_needs(&f, (ht_need_t[]){fix, rate, gem, perm}, 4, 4, T_TAKE);
    else max_feed_needs(&f, &fix, 1, 1, T_TAKE);
    max_feed_card_tick(&f, T_TAKE);
    if (!strcmp(name, "inbox-kn") && !max_feed_card_turn(&f, +1, T_PRESS)) return "no second page";
    if (!strcmp(name, "inbox-long")) {   // its whole text asked for and landed, as max_app.c drives it
        char asked[2][16];
        if (max_feed_text_asks(&f, T_PRESS, asked) < 1 || strcmp(asked[0], "n1")) return "no whole text asked";
        max_feed_needs_text(&f, "n1", LONG);
        max_feed_screen(&f, &screen);
        max_view(&s, &screen, NOW, &hits);
        if (!max_feed_card_drag(&f, "n1", true, 3 * 48, hits.letter_lines, T_PRESS)) return "the letter did not move";
    }
    if (!strcmp(name, "inbox-clarify")) {
        if (!clarify()) return "the Clarify did not go out";
        max_feed_clarify_result(&f, "n1", "c-1", false, NULL, T_PRESS + 2000);
    }
    if (!strcmp(name, "inbox-sent")) {
        if (!reply(T_PRESS)) return "the Reply is not listening";
        if (max_feed_talk_tap(&f, false, false, T_PRESS + 3000) != MAX_TALK_DO_SEND) return "the tap did not send";
        max_feed_voice_result(&f, true, true, "fix-login", NOW - 200);
        max_feed_card_tick(&f, NOW);
        max_feed_screen(&f, &screen);
        return screen.kind == MAX_SCREEN_SENT ? NULL : "no sent check";
    }
    max_feed_card_tick(&f, NOW);
    max_feed_screen(&f, &screen);
    return screen.kind == MAX_SCREEN_INBOX ? NULL : "the Inbox page is not on the glass";
}

// Talk's lists in the Inbox mode, over the six agents: Recents of five (one needs you, one works, one is offline) and
// v3's apps, Harness first (talk-lists); no Recents frame yet (talk-lists-norecents); Harness's tabs (talk-tabs) and the
// Docs tab's agents (talk-agents); talk-lists with two rows waiting, under the Needs you tab (talk-lists-needs). NULL, or
// why the fixture did not reach its screen.
static const char *talk_lists(const char *name)
{
    static const cable_app_t rows[] = {{"harness", "Harness", 6, 1, 1}, {"terminal", "Terminal", 3, 1, 1},
                                       {"vscode", "VS Code", 2, 1, 1}, {"ghostty", "Ghostty", 1, 0, 0},
                                       {"cursor", "Cursor", 1, 0, 1}};
    max_feed_apps(&f, rows, 5, "");
    if (strcmp(name, "talk-lists-norecents")) {
        static const struct { const char *id, *engine, *app; pod_talked_state_t st; } r[5] = {
            {"fix-login", "claude", "terminal", POD_TALKED_NEEDS}, {"auth-refactor", "claude", "vscode", POD_TALKED_WORKING},
            {"rate-limiter", "codex", "vscode", POD_TALKED_NEEDS}, {"old-spike", "claude", "ghostty", POD_TALKED_DONE},
            {"docs-pass", "claude", "terminal", POD_TALKED_IDLE}};
        pod_talked_t t[5];
        memset(t, 0, sizeof t);
        for (int i = 0; i < 5; i++) {
            strcpy(t[i].id, r[i].id);
            strcpy(t[i].name, r[i].id);
            strcpy(t[i].engine, r[i].engine);
            strcpy(t[i].app, r[i].app);
            t[i].state = r[i].st;
        }
        pod_model_talked(&m, t, 5);   // old-spike is on no roster: offline
    }
    cable_swarm_t tabs[3] = {{"s1", "Docs", 3, 3}, {"s2", "Release", 2, 2}, {"s3", "Research", 1, 1}};
    static const char *const docs[3] = {"fix-login", "auth-refactor", "flaky-e2e"}, *const rel[2] = {"rate-limiter",
                                                                                                       "migrate-db"},
                             *const res[1] = {"docs-pass"};
    const char *const *ids[3] = {docs, rel, res};
    uint8_t counts[3] = {3, 2, 1};
    pod_model_swarms(&m, tabs, ids, counts, 3, "s1", NULL, 0);
    max_feed_needs_on(&f, true, true);
    if (!strcmp(name, "talk-lists-needs")) {
        ht_need_t a = need("n1", "fix-login", "claude", HT_NEED_CARD, HT_NEED_VOICE, "", "Ship it?");
        ht_need_t b = need("n2", "rate-limiter", "codex", HT_NEED_CARD, HT_NEED_VOICE, "", "By user or by IP?");
        max_feed_needs(&f, (ht_need_t[]){a, b}, 2, 2, T_TAKE);
    }
    max_feed_inbox(&f, true, NOW);
    if (!max_feed_inbox_talk(&f, NOW)) return "Talk's list did not open";
    max_talk_do_t todo;
    if (!strcmp(name, "talk-tabs") || !strcmp(name, "talk-agents")) {
        if (!max_feed_list_pick(&f, MAX_PICK_APP, "harness", 0, false, NOW, &todo)) return "no Tabs";
        if (!strcmp(name, "talk-agents") && !max_feed_list_pick(&f, MAX_PICK_TAB, "s1", 0, false, NOW, &todo))
            return "no Docs agents";
    }
    max_feed_screen(&f, &screen);
    return screen.kind == MAX_SCREEN_TALK_LIST ? NULL : "Talk's list is not on the glass";
}

// An update to 0.1.4 over the Overview's page 1, through the feed as max_app.c drives it (M5): update-0 at its begin,
// update-42 at 42 %, update-restarting, and update-failed, the Overview back with the failure notice. NULL, or why the
// fixture did not reach its screen.
static const char *updating(const char *name)
{
    max_feed_update_begin(&f, "0.1.4");
    if (!strcmp(name, "update-42")) max_feed_update_pct(&f, 42);
    if (!strcmp(name, "update-restarting")) max_feed_update_restarting(&f, "0.1.4");
    if (!strcmp(name, "update-failed")) {
        max_feed_update_failed(&f, NOW);
        max_feed_screen(&f, &screen);
        return screen.kind == MAX_SCREEN_OVERVIEW && screen.notice && screen.notice_bad ? NULL
                                                                                         : "no failure notice";
    }
    max_feed_screen(&f, &screen);
    return screen.kind == MAX_SCREEN_UPDATE ? NULL : "the update is not on the glass";
}

// notice-queued: the daemon's toast over the Overview's page 1, in the notice's pill, as max_app.c hands it to the feed
// (#5364). NULL, or why the fixture did not reach its screen.
static const char *toasted(void)
{
    max_feed_toast(&f, "Queued for fix-login.", NOW);
    max_feed_screen(&f, &screen);
    return screen.kind == MAX_SCREEN_OVERVIEW && screen.notice && !screen.notice_bad ? NULL : "no toast in the pill";
}

// The Apps page opened from page 1, as the app column's tap opens it: frame 09's rows in the daemon's order with Orca
// shown (Cursor has no agents, so six cards); apps-page2 adds three rows and turns to the second page; apps-none has no
// rows. NULL, or why the fixture did not reach its screen.
static const char *apps_page(const char *name)
{
    static const cable_app_t rows[] = {
        {"orca", "Orca", 5, 2, 1},         {"vscode", "VS Code", 2, 0, 1}, {"harness", "Harness", 2, 0, 1},
        {"terminal", "Terminal", 1, 0, 0}, {"claude", "Claude", 1, 1, 0},  {"cursor", "Cursor", 0, 0, 0},
        {"codex", "Codex", 3, 0, 2},       {"ghostty", "Ghostty", 1, 0, 0}, {"warp", "Warp", 2, 0, 1},
        {"kitty", "kitty", 1, 0, 0},
    };
    const bool page2 = !strcmp(name, "apps-page2");
    if (!strcmp(name, "apps-none")) max_feed_apps(&f, NULL, 0, "");
    else max_feed_apps(&f, rows, page2 ? 10 : 7, "orca");
    if (!max_feed_apps_open(&f)) return "Apps did not open";
    if (page2 && !max_feed_apps_turn(&f, +1)) return "no second page";
    max_feed_screen(&f, &screen);
    return screen.kind == MAX_SCREEN_APPS ? NULL : "Apps is not on the glass";
}

// Talk from the open page: the mic opens 7 s before now, then a render step every 100 ms hears speech at a fixed
// spread of levels, so the wave and the clock read the same on every run. False when Talk is not listening.
static bool talk(void)
{
    if (max_talk_start(&f.talk, pod_model_find(&m, f.page_agent), false, NOW - 7000) != MAX_TALK_DO_BEGIN)
        return false;
    max_talk_begun(&f.talk, true, NOW - 7000);
    max_talk_tick(&f.talk, &(max_voice_t){.open = true}, NOW - 7000);
    for (unsigned k = 1; k <= 70; k++)
        max_talk_tick(&f.talk, &(max_voice_t){.open = true, .heard = true, .level = (k * 7) % 5}, NOW - 7000 + k * 100);
    return f.talk.phase == MAX_TALK_LISTENING;
}

int main(int argc, char **argv)
{
    static const struct { const char *name, *page; } screens[] = {
        {"unlinked", NULL}, {"empty", NULL}, {"page1", NULL}, {"page2", NULL},
        {"page-working", "auth-refactor"}, {"page-done", "flaky-e2e"}, {"page-needs", "fix-login"},
        {"recap", "flaky-e2e"}, {"recap-scrolled", "flaky-e2e"},
        {"talk-listening", "auth-refactor"}, {"talk-sending", "auth-refactor"},
        {"card", NULL}, {"card-reply-alone", NULL}, {"card-answer-in", NULL}, {"card-kn", NULL},
        {"card-sending", NULL}, {"card-again", NULL}, {"card-not-sent", NULL}, {"card-reply-talk", NULL},
        {"toast", NULL}, {"bell-2", NULL}, {"bell-12", NULL},
        {"overview-1", NULL}, {"overview-3", NULL}, {"overview-7", NULL}, {"overview-ghostty", NULL},
        {"update-0", NULL}, {"update-42", NULL}, {"update-restarting", NULL}, {"update-failed", NULL},
        {"apps", NULL}, {"apps-page2", NULL}, {"apps-none", NULL}, {"overview-bell-done", NULL},
        {"inbox-1", NULL}, {"inbox-kn", NULL}, {"inbox-long", NULL}, {"inbox-clarify", NULL}, {"inbox-sent", NULL},
        {"calm-orbit", NULL}, {"calm-orbit-asleep", NULL}, {"calm-clock", NULL}, {"calm-clock-idle", NULL},
        {"talk-lists", NULL}, {"talk-lists-norecents", NULL}, {"talk-tabs", NULL}, {"talk-agents", NULL},
        {"talk-lists-needs", NULL}, {"notice-queued", NULL},
    };
    if (argc != 3) {
        fprintf(stderr, "usage: max_render <screen> <out.ppm>\n");
        return 2;
    }
    int which = -1;
    for (int i = 0; i < (int)(sizeof screens / sizeof screens[0]); i++)
        if (!strcmp(argv[1], screens[i].name)) which = i;
    if (which < 0) {
        fprintf(stderr, "max_render: unknown screen %s\n", argv[1]);
        return 2;
    }
    const char *name = screens[which].name, *page = screens[which].page;
    const bool unlinked = !strcmp(name, "unlinked"), empty = !strcmp(name, "empty");
    // overview-<n>: the first n agents under Harness's tab; every other screen, the six under Orca's shown window.
    const bool harness = !strcmp(name, "overview-1") || !strcmp(name, "overview-3") || !strcmp(name, "overview-7"),
               ghostty = !strcmp(name, "overview-ghostty");
    max_feed_init(&f, &m);
    if (!unlinked) {
        max_feed_link(&f, true);
        if (ghostty) apps("ghostty", "Ghostty");
        else apps("orca", "Orca");
        if (empty) max_feed_agents(&f, NULL, 0, true, true, NOW);
        else agents(!strcmp(name, "overview-bell-done") ? POD_TIER_LIST : POD_TIER_SILENT,
                    harness ? name[9] - '0' : 6, !harness);
    }
    if (!strcmp(name, "page-working")) {
        max_feed_turn(&f, "auth-refactor", "step", "Read session.ts", -1, NOW - 222000);
        max_feed_turn(&f, "auth-refactor", "step", "Ran 14 tests", -1, NOW - 222000);
        max_feed_turn(&f, "auth-refactor", "step", "Edited token.ts", -1, NOW - 222000);
    }
    if (!strncmp(name, "recap", 5)) {
        // Frame 07's recap; the scrolled one runs on past the box.
        char recap[1024] = "Found it: the checkout test raced the cart request. It now waits for the response, and 50 "
                           "runs in a row pass on macOS and Linux. The fix is one line in checkout.spec.ts.";
        if (!strcmp(name, "recap-scrolled"))
            strcat(recap, "\nThe other two flaky tests shared the same wait, so they pass now too.\nI left a note in "
                          "the test plan.\nNothing else changed in checkout.\nThe CI run on main is green.");
        max_feed_summary(&f, "flaky-e2e", "", recap, "", false, POD_TIER_SILENT, NOW - 120000);
    }
    if (!strcmp(name, "page2") && !max_feed_turn_page(&f, +1)) {
        fprintf(stderr, "max_render: no second page\n");
        return 1;
    }
    if (page && !max_feed_open(&f, page)) {
        fprintf(stderr, "max_render: no page for %s\n", page);
        return 1;
    }
    if (!strcmp(name, "recap-scrolled")) {   // a 2-row drag on the box, clamped by the rows of the frame drawn first
        max_feed_screen(&f, &screen);
        max_view(&s, &screen, NOW, &hits);
        if (!max_feed_recap_drag(&f, "flaky-e2e", true, 96, hits.recap_rows)) {
            fprintf(stderr, "max_render: the recap did not scroll (%d rows)\n", hits.recap_rows);
            return 1;
        }
    }
    // A fixture that stops reaching the screen named fails here, so the golden never records the wrong screen.
    const bool talking = !strcmp(name, "talk-listening") || !strcmp(name, "talk-sending");
    if (talking && !talk()) {
        fprintf(stderr, "max_render: Talk is not listening\n");
        return 1;
    }
    if (!strcmp(name, "talk-sending") && max_talk_tap(&f.talk, false, false, NOW) != MAX_TALK_DO_SEND) {
        fprintf(stderr, "max_render: the tap did not send\n");
        return 1;
    }
    const bool needing = !strncmp(name, "card", 4) || !strcmp(name, "toast") || !strncmp(name, "bell-", 5);
    const char *why = needing                        ? needs(name)
                      : !strncmp(name, "update-", 7) ? updating(name)
                      : !strcmp(name, "notice-queued") ? toasted()
                      : !strncmp(name, "apps", 4)    ? apps_page(name)
                      : !strncmp(name, "inbox", 5) || !strncmp(name, "calm", 4) ? inbox(name)
                      : !strncmp(name, "talk-lists", 10) || !strcmp(name, "talk-tabs") || !strcmp(name, "talk-agents")
                          ? talk_lists(name)
                                                     : NULL;
    if (why) {
        fprintf(stderr, "max_render: %s: %s\n", name, why);
        return 1;
    }
    max_feed_screen(&f, &screen);
    if (page && screen.kind != (talking ? MAX_SCREEN_TALK : MAX_SCREEN_AGENT)) {
        fprintf(stderr, "max_render: %s is not on the glass\n", name);
        return 1;
    }
    if (!strcmp(name, "overview-bell-done") && (screen.kind != MAX_SCREEN_OVERVIEW || screen.waiting != 1)) {
        fprintf(stderr, "max_render: the bell does not count flaky-e2e's entry\n");
        return 1;
    }
    if ((harness || ghostty) &&
        (screen.kind != MAX_SCREEN_OVERVIEW || screen.waiting || screen.agents != (harness ? name[9] - '0' : 6) ||
         strcmp(screen.app_name, harness ? "Harness" : "Ghostty"))) {
        fprintf(stderr, "max_render: %s is not that Overview\n", name);
        return 1;
    }
    max_view(&s, &screen, NOW, &hits);
    ht_raster(&s, (ht_rect_t){0, 0, HT_WIDTH, HT_HEIGHT}, px);
    FILE *out = fopen(argv[2], "wb");
    if (!out) { perror(argv[2]); return 1; }
    fprintf(out, "P6\n%d %d\n255\n", HT_WIDTH, HT_HEIGHT);
    // RGB565 widened to 8 bits a channel the way the Pro's pod_render.c does, so both goldens read the same.
    for (int i = 0; i < HT_WIDTH * HT_HEIGHT; i++) {
        unsigned v = px[i];
        unsigned char rgb[3] = {(unsigned char)((v >> 11) * 255 / 31), (unsigned char)(((v >> 5) & 63) * 255 / 63),
                                (unsigned char)((v & 31) * 255 / 31)};
        fwrite(rgb, 1, 3, out);
    }
    // A short write (full disk, size limit) must fail the golden, not hash a cut image.
    const int write_failed = ferror(out);
    if (fclose(out) != 0 || write_failed) { perror(argv[2]); return 1; }
    printf("%s: %d runs\n", name, s.count);
    return 0;
}
