// Renders Harness Max's screens to a PPM, for the golden (test/golden.sh). The scene is what the device draws: a fixed
// fixture fed through main/app/max_feed.c's callbacks and main/app/max_talk.c's rules, its screen drawn by
// main/app/max_view.c.
//   max_render <screen> <out.ppm>
//     unlinked: Not connected; empty: linked with the Orca row and no agents; page1, page2: the Overview's two pages;
//     page-working, page-done, page-needs, page-failed, page-resting: auth-refactor's, flaky-e2e's, fix-login's,
//     migrate-db's and docs-pass's pages; page-working-start: auth-refactor's before its first step (no live step, no
//     count);
//     recap, recap-scrolled: flaky-e2e's page with frame 07's recap, and with eleven more lines after a 2-row drag;
//     recap-resting: docs-pass's page, resting, with the same long recap from its top;
//     talk-listening, talk-sending: Talk from auth-refactor's page, 8 s in, before and after the send tap;
//     overview-1, overview-3, overview-7: the Overview of 1, 3 and 7 agents under Harness, nothing waiting;
//     overview-ghostty: page 1 under Ghostty;
//     overview-99: the Overview of 7 agents under Harness, its count drawn as 99 (the roster holds 32; the column's
//       widest count, #5440);
//     overview-long-name: page 1 under an app whose name is wider than the column, cut with "..." (#5440);
//     the Needs you screens (needs()): card, card-reply-alone, card-answer-in, card-kn, card-sending, card-again,
//     card-not-sent, card-reply-talk, card-menu, card-menu-picked, card-menu-sending, card-menu-upgrade,
//     card-menu-closed, toast, bell-2, bell-12 (the bell with 2 and 12 waiting);
//     the update over page 1 (updating()): update-0, update-42, update-restarting, update-failed;
//     the Apps page from page 1 (apps_page()): apps, frame 09's six cards; apps-page2, the second page of nine apps;
//     apps-none, no app with agents;
//     overview-bell-done: page1 with flaky-e2e's turn filed POD_TIER_LIST, the bell counting its entry;
//     notice-queued: page 1 with the daemon's toast in the notice's pill (toasted());
//     overview-working: the seven under Tim, three of them working (more_working()), the column's "3 working";
//     Tim's tabs (tabs_page()): tabs, the picker of four with Leader shown; tabs-page2, the second page of eight with
//       Billing shown; overview-tab, Leader picked, its four agents under its name
#include <stdio.h>
#include <string.h>

#include "max_feed.h"
#include "max_talk.h"
#include "max_view.h"
#include "pod/pod_apps.h"   // POD_APP_HARNESS
#include "talk_trace.h"

// A fixed clock, so the working clock and the ages read the same on every run.
#define NOW 1000000u
#define TALK_MS (MAX_TALK_WAVE * MAX_TALK_WAVE_MS)   // Talk's fixtures: one sample a bar, the wave full

static pod_model_t m;
static max_feed_t f;
static max_screen_t screen;
static max_hits_t hits;
static ht_scene_t s;
static uint16_t px[HT_WIDTH * HT_HEIGHT];

// The speech trace (talk_trace.h) through the Pro's meter: the envelope every 100 ms, so the wave reads as a voice and
// the same on every run. Numbers only.
static uint32_t speech(unsigned k)
{
    static uint32_t env[200];
    static unsigned n;
    if (!n) n = talk_envelopes(TALK_SPEECH, sizeof TALK_SPEECH / sizeof TALK_SPEECH[0], env, 200);
    return env[k % n];
}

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
    ht_need_t perm = need("n3", "auth-refactor", "claude", HT_NEED_WAIT, 0, "Orca",
                          "Claude needs your permission to use Bash: npm publish --tag next");
    // How long ago each was asked, as the daemon's ageSeconds (#5973): the card's corner reads 4m, 2m and 1h.
    fix.age_s = 240;
    rate.age_s = 120;
    perm.age_s = 3600;
    max_feed_needs_on(&f, true, true, false);
    if (!strcmp(name, "bell-2")) {   // two rows that wait in Notices: neither takes the glass
        fix.take = rate.take = false;
        max_feed_needs(&f, (ht_need_t[]){fix, rate}, 2, T_TAKE);
        max_feed_card_tick(&f, NOW);
        max_feed_screen(&f, &screen);
        return screen.kind == MAX_SCREEN_OVERVIEW && screen.waiting == 2 ? NULL : "no bell for two waiting";
    }
    if (!strcmp(name, "bell-12")) {   // eight rows that wait in Notices, and four turns filed as asked to be told
        ht_need_t rows[8];
        for (int i = 0; i < 8; i++) {
            char id[8], agent[16];
            snprintf(id, sizeof id, "w%d", i);
            snprintf(agent, sizeof agent, "away-%d", i);
            rows[i] = need(id, agent, "claude", HT_NEED_CARD, HT_NEED_VOICE, "", "Ship it?");
            rows[i].take = false;
        }
        max_feed_needs(&f, rows, 8, T_TAKE);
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
        max_feed_needs(&f, &fix, 1, NOW - 500);
        max_feed_card_tick(&f, NOW);
        max_feed_screen(&f, &screen);
        return screen.kind == MAX_SCREEN_OVERVIEW && screen.toast ? NULL : "no toast over the Overview";
    }
    // A Vietnamese question the daemon cut at a whole letter, its "…" kept on the card (#5508).
    const ht_need_t viet = need("n4", "fix-login", "claude", HT_NEED_CARD, HT_NEED_VOICE | HT_NEED_CLARIFY, "",
                                "\xc4\x90" "ang ch\xe1\xbb\x9d \xc2\xb7 Gi\xe1\xbb\xaf b\xe1\xba\xa3n "
                                "d\xe1\xbb\xb1 ph\xc3\xb2ng cookie Safari 15 hay xo\xc3\xa1 n\xc3\xb3? iPad "
                                "c\xc5\xa9 v\xe1\xba\xabn g\xe1\xbb\xadi n\xc3\xb3: kho\xe1\xba\xa3ng 2% "
                                "l\xc6\xb0\xe1\xbb\xa3t \xc4\x91\xc4\x83ng nh\xe1\xba\xadp tu\xe1\xba\xa7n "
                                "tr\xc6\xb0\xe1\xbb\x9b" "c \xc2\xb7 G\xe1\xbb\xa3i \xc3\xbd: gi\xe1\xbb\xaf "
                                "l\xe1\xba\xa1i v\xc3\xa0 b\xc3\xa1o l\xe1\xba\xa1i sau khi \xc4\x91o "
                                "\xc4\x91\xc6\xb0\xe1\xbb\xa3" "c th\xc3\xaam m\xe1\xbb\x99t tu\xe1\xba\xa7n "
                                "n\xe1\xbb\xaf\xe2\x80\xa6");
    // Claude Code's usage-limit menu (#5326) on a pane row, as the daemon words it (cli limitMenu.ts).
    ht_need_t menu = need("u1", "firmware-pro", "claude", HT_NEED_PANE, HT_NEED_PICK, "",
                          "Usage limit reached \xc2\xb7 Resets Dec 17 12:50 PM");
    menu.age_s = 1800;
    static const char *const labels[] = {"Stop and wait", "Wait, then continue at Dec 17 12:50 PM", "Use credits"};
    for (int i = 0; i < 3; i++) {
        menu.opt[i].key = (uint8_t)i;
        strcpy(menu.opt[i].label, labels[i]);
    }
    menu.opts = 3;
    const bool menu_card = !strncmp(name, "card-menu", 9);
    if (menu_card) max_feed_needs(&f, &menu, 1, T_TAKE);
    else if (!strcmp(name, "card-viet")) max_feed_needs(&f, &viet, 1, T_TAKE);
    else if (!strcmp(name, "card-reply-alone")) max_feed_needs(&f, &rate, 1, T_TAKE);
    else if (!strcmp(name, "card-answer-in")) max_feed_needs(&f, &perm, 1, T_TAKE);
    else if (!strcmp(name, "card-kn")) max_feed_needs(&f, (ht_need_t[]){fix, rate, perm}, 3, T_TAKE);
    else max_feed_needs(&f, &fix, 1, T_TAKE);
    if (!max_feed_card_tick(&f, T_TAKE)) return "the card did not take the glass";
    if (!strcmp(name, "card-kn") && !max_feed_card_turn(&f, +1, T_PRESS)) return "no second page";
    if (menu_card && strcmp(name, "card-menu")) {   // a pick (the last choice's for its line, else Wait), then its Send
        const bool upgrade = !strcmp(name, "card-menu-upgrade");
        if (!max_feed_card_pick(&f, "u1", upgrade ? HT_PICK_UPGRADE : HT_PICK_WAIT, T_PRESS)) return "nothing picked";
        pod_out_t out;
        if (strcmp(name, "card-menu-picked") &&
            !(max_feed_card_act(&f, POD_A_NEED_SEND, "u1", T_PRESS + 500, &out) && out.fx == POD_FX_NEEDS_PICK))
            return "the Send did not go out";
        if (strcmp(name, "card-menu-picked")) max_feed_pick_sent(&f, "u1", true);   // its frame went
        if (upgrade || !strcmp(name, "card-menu-closed")) {   // the list that answers it
            strcpy(menu.text, upgrade ? "Choose on your computer." : "Not sent: the menu closed on your computer.");
            max_feed_needs(&f, &menu, 1, T_PRESS + 1000);
        }
    }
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
    if (!strcmp(name, "card-reply-talk")) {   // as talk(): a whole wave in, at the same spread of levels
        if (!reply(NOW - TALK_MS)) return "the Reply is not listening";
        for (unsigned k = 1; k <= MAX_TALK_WAVE; k++)
            max_feed_talk_tick(&f, &(max_voice_t){.open = true, .heard = true, .envelope = speech(k)},
                               NOW - TALK_MS + k * MAX_TALK_WAVE_MS);
    }
    max_feed_card_tick(&f, NOW);
    max_feed_screen(&f, &screen);
    if (!strcmp(name, "card-reply-talk"))
        return screen.kind == MAX_SCREEN_TALK && f.talk.reply[0] ? NULL : "the Reply's Talk is not on the glass";
    return screen.kind == MAX_SCREEN_CARD ? NULL : "the card is not on the glass";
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
        {"orca", "Orca", 5, 2, 1},         {"vscode", "VS Code", 2, 0, 1}, {"harness", "Tim", 2, 0, 1},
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

// docs-pass and release-notes at work too: three working under Tim (overview-working), two of them in Leader.
static void more_working(void)
{
    max_feed_turn(&f, "docs-pass", "started", "", 0, NOW - 95000);
    max_feed_turn(&f, "docs-pass", "verb", "Writing", -1, NOW - 95000);
    max_feed_turn(&f, "release-notes", "started", "", 0, NOW - 40000);
}

// Tim's tabs (#5922), picked from Apps as its Tim card does: Leader (the window's, selected) and Mobile, whose members
// the list holds but for one, Research, whose one member the model does not hold, and Ops, whose agentIds a frame past
// the cable's 8 KB dropped. tabs-page2 adds four more, Billing selected, and turns to the second page; overview-tab
// picks Leader. NULL, or why the fixture did not reach its screen.
static const char *tabs_page(const char *name)
{
    static const struct { const char *id, *name, *ids[4]; int agents; } tabs[] = {
        {"t-leader", "Leader", {"auth-refactor", "flaky-e2e", "fix-login", "docs-pass"}, 0},
        {"t-mobile", "Mobile", {"rate-limiter", "release-notes", "mobile-ci", NULL}, 0},
        {"t-research", "Research", {"paper-notes", NULL, NULL, NULL}, 0},
        {"t-ops", "Ops", {NULL, NULL, NULL, NULL}, 4},
        {"t-docs", "Docs", {NULL, NULL, NULL, NULL}, 2},
        {"t-infra", "Infra", {NULL, NULL, NULL, NULL}, 5},
        {"t-design", "Design", {NULL, NULL, NULL, NULL}, 1},
        {"t-billing", "Billing", {NULL, NULL, NULL, NULL}, 3},
    };
    static cable_swarm_t items[8];
    static cable_swarm_members_t members;
    const bool page2 = !strcmp(name, "tabs-page2");
    const int n = page2 ? 8 : 4;
    for (int i = 0; i < n; i++) {
        strcpy(items[i].id, tabs[i].id);
        strcpy(items[i].name, tabs[i].name);
        int k = 0;
        for (; k < 4 && tabs[i].ids[k]; k++) strcpy(members.id[i][k], tabs[i].ids[k]);
        members.count[i] = (uint8_t)k;
        items[i].agents = items[i].panes = k ? k : tabs[i].agents;
    }
    max_feed_swarms(&f, items, n, &members, page2 ? "t-billing" : "t-leader", NULL, 0);
    more_working();
    if (!max_feed_apps_open(&f) || !max_feed_apps_pick(&f, POD_APP_HARNESS)) return "Tim was not picked";
    if (page2 && !max_feed_tabs_turn(&f, +1)) return "no second page";
    if (!strcmp(name, "overview-tab") && !max_feed_tabs_pick(&f, "t-leader")) return "Leader was not picked";
    max_feed_screen(&f, &screen);
    if (!strcmp(name, "overview-tab"))
        return screen.kind == MAX_SCREEN_OVERVIEW && !strcmp(screen.app_name, "Leader") && screen.agents == 4 &&
                       screen.working == 2
                   ? NULL
                   : "Leader's Overview is not on the glass";
    return screen.kind == MAX_SCREEN_TABS && screen.tab_cards == (page2 ? 2 : 4) && screen.tab_shown_card == (page2 ? 1 : 0)
               ? NULL
               : "the tab picker is not on the glass";
}

// Talk from the open page: the mic opens a whole wave before now (8 s), then a render step every 100 ms hears the
// speech trace, so every bar holds a level and the wave and the clock read the same on every run. False when Talk is
// not listening.
static bool talk(void)
{
    if (max_talk_start(&f.talk, pod_model_find(&m, f.page_agent), false, NOW - TALK_MS) != MAX_TALK_DO_BEGIN)
        return false;
    max_talk_begun(&f.talk, true, NOW - TALK_MS);
    max_talk_tick(&f.talk, &(max_voice_t){.open = true}, NOW - TALK_MS);
    for (unsigned k = 1; k <= MAX_TALK_WAVE; k++)
        max_talk_tick(&f.talk, &(max_voice_t){.open = true, .heard = true, .envelope = speech(k)},
                      NOW - TALK_MS + k * MAX_TALK_WAVE_MS);
    return f.talk.phase == MAX_TALK_LISTENING;
}

int main(int argc, char **argv)
{
    static const struct { const char *name, *page; } screens[] = {
        {"unlinked", NULL}, {"empty", NULL}, {"page1", NULL}, {"page2", NULL},
        {"page-working", "auth-refactor"}, {"page-working-start", "auth-refactor"}, {"page-done", "flaky-e2e"},
        {"page-needs", "fix-login"},
        {"page-failed", "migrate-db"}, {"page-resting", "docs-pass"},
        {"recap", "flaky-e2e"}, {"recap-scrolled", "flaky-e2e"}, {"recap-resting", "docs-pass"},
        {"talk-listening", "auth-refactor"}, {"talk-sending", "auth-refactor"},
        {"card", NULL}, {"card-reply-alone", NULL}, {"card-answer-in", NULL}, {"card-kn", NULL},
        {"card-sending", NULL}, {"card-again", NULL}, {"card-not-sent", NULL}, {"card-reply-talk", NULL},
        {"card-viet", NULL}, {"card-menu", NULL}, {"card-menu-picked", NULL}, {"card-menu-sending", NULL},
        {"card-menu-upgrade", NULL}, {"card-menu-closed", NULL},
        {"toast", NULL}, {"bell-2", NULL}, {"bell-12", NULL},
        {"overview-1", NULL}, {"overview-3", NULL}, {"overview-7", NULL}, {"overview-ghostty", NULL},
        {"overview-99", NULL}, {"overview-long-name", NULL},
        {"update-0", NULL}, {"update-42", NULL}, {"update-restarting", NULL}, {"update-failed", NULL},
        {"apps", NULL}, {"apps-page2", NULL}, {"apps-none", NULL}, {"overview-bell-done", NULL},
        {"notice-queued", NULL}, {"overview-working", NULL}, {"tabs", NULL}, {"tabs-page2", NULL},
        {"overview-tab", NULL},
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
    const bool ninety_nine = !strcmp(name, "overview-99"), long_name = !strcmp(name, "overview-long-name");
    const bool harness = !strcmp(name, "overview-1") || !strcmp(name, "overview-3") || !strcmp(name, "overview-7") ||
                         ninety_nine,
               ghostty = !strcmp(name, "overview-ghostty");
    // All seven under Tim with three working, and Tim's tabs (#5922).
    const bool working = !strcmp(name, "overview-working"),
               tabs = !strncmp(name, "tabs", 4) || !strcmp(name, "overview-tab");
    const int listed = ninety_nine || working || tabs ? 7 : harness ? name[9] - '0' : 6;
    static const char LONG_NAME[] = "Visual Studio Code Beta";   // 23 bytes, the most cable_app_t holds
    max_view_bake();   // as the render task does at boot
    max_feed_init(&f, &m);
    if (!unlinked) {
        max_feed_link(&f, true);
        if (ghostty) apps("ghostty", "Ghostty");
        else apps("orca", long_name ? LONG_NAME : "Orca");
        if (empty) max_feed_agents(&f, NULL, 0, true, true, NOW);
        else agents(!strcmp(name, "overview-bell-done") ? POD_TIER_LIST : POD_TIER_SILENT,
                    listed, !harness && !working && !tabs);
    }
    if (working) more_working();
    if (!strcmp(name, "page-working")) {   // the daemon's steps, "Tool · target" (cableSession.ts)
        max_feed_turn(&f, "auth-refactor", "step", "Read \xc2\xb7 session.ts", -1, NOW - 222000);
        max_feed_turn(&f, "auth-refactor", "step", "Edit \xc2\xb7 token.ts", -1, NOW - 222000);
        max_feed_turn(&f, "auth-refactor", "step", "Bash \xc2\xb7 npm test src/auth/session.test.ts", -1, NOW - 222000);
    }
    if (!strncmp(name, "recap", 5)) {
        // Frame 07's recap; the scrolled and the resting ones run on past the box. A restored recap ends no turn: its
        // agent rests.
        char recap[1024] = "Found it: the checkout test raced the cart request. It now waits for the response, and 50 "
                           "runs in a row pass on macOS and Linux. The fix is one line in checkout.spec.ts.";
        const bool resting = !strcmp(name, "recap-resting");
        if (resting || !strcmp(name, "recap-scrolled"))
            strcat(recap, "\nThe other two flaky tests shared the same wait, so they pass now too.\nI left a note in "
                          "the test plan.\nNothing else changed in checkout.\nThe CI run on main is green.\nThe "
                          "retry wrapper that hid it is gone, so a flake shows at once.\nNext: the same wait in the "
                          "signup suite.\nThe login suite has no such wait, so it stays as it is.\nThe flaky-test "
                          "dashboard drops checkout from its list after the next nightly run.\nNo other suite "
                          "retries a request this way.\nI ran the whole end-to-end suite three times on each browser to be "
                          "sure, and the checkout, cart and payment tests passed every time.\nThe pull request has the "
                          "one-line fix, the removed retry wrapper and a note for the test plan, and it is ready for "
                          "review.");
        max_feed_summary(&f, page, "", recap, "", resting, POD_TIER_SILENT, NOW - 120000);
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
        if (!max_feed_recap_drag(&f, "flaky-e2e", true, 2 * MAX_RECAP_PITCH, hits.recap_rows)) {
            fprintf(stderr, "max_render: the recap did not scroll (%d rows)\n", hits.recap_rows);
            return 1;
        }
    }
    // A fixture that stops reaching the screen named fails here, so the golden never records the wrong screen.
    const bool talking = !strncmp(name, "talk-", 5);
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
                      : tabs                         ? tabs_page(name)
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
    // Each page in the state its name says, so the golden never records another.
    static const struct { const char *name; max_state_t state; } states[] = {
        {"page-working", MAX_STATE_WORKING}, {"page-working-start", MAX_STATE_WORKING}, {"page-done", MAX_STATE_DONE},
        {"page-needs", MAX_STATE_NEEDS},
        {"page-failed", MAX_STATE_FAILED},   {"page-resting", MAX_STATE_RESTING},
        {"recap-resting", MAX_STATE_RESTING},
    };
    for (unsigned i = 0; i < sizeof states / sizeof states[0]; i++)
        if (!strcmp(name, states[i].name) && screen.cell_state[0] != states[i].state) {
            fprintf(stderr, "max_render: %s is not in its state\n", name);
            return 1;
        }
    if (!strcmp(name, "overview-bell-done") && (screen.kind != MAX_SCREEN_OVERVIEW || screen.waiting != 1)) {
        fprintf(stderr, "max_render: the bell does not count flaky-e2e's entry\n");
        return 1;
    }
    if ((harness || ghostty || long_name) &&
        (screen.kind != MAX_SCREEN_OVERVIEW || screen.waiting || screen.agents != listed ||
         strcmp(screen.app_name, harness ? "Tim" : ghostty ? "Ghostty" : LONG_NAME))) {
        fprintf(stderr, "max_render: %s is not that Overview\n", name);
        return 1;
    }
    if (working && (screen.kind != MAX_SCREEN_OVERVIEW || screen.agents != 7 || screen.working != 3 ||
                    strcmp(screen.app_name, "Tim"))) {
        fprintf(stderr, "max_render: %s is not that Overview\n", name);
        return 1;
    }
    if (ninety_nine) screen.agents = 99;   // the view's own input: the column's widest count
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
