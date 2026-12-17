// Dev tool (not run by run.sh): renders one Pets screen of a fixed demo model to a 720 x 720 PPM.
// Usage: pod_render [--spec out.json] <screen> <out.ppm> [now_ms]      pod_render.py builds it and converts the PPMs to PNG.
//   screens: tabs[:<tab>[+<more tabs>] | :mock | :9 | :seven | :single | :long | :notices | :linkdown | :banner] (Home),
//   agent:<id>, recap:<id>, talk:<id> (ids: fw ota be cli web desk docs vault site cur notes2 kilo; suffixes :long :offline :unread :viet ...;
//   recap:<id>:long:mid|long:end the long recap scrolled 115 px or to its end, recap:<id>:scroll a recap over 16 rows at its end),
//   talk:listen|send, inbox[:viet|:quiet|:failed], ota:<pct>|ota:restart (the update screen), notice:updated|notice:failed|notice:queued (the Home screen with that pill; queued: the daemon's toast),
//   <room>:toast[@<ms after it showed>] (the notice toast), ":bell" / ":banner" on a screen (unread entries; banner adds the toast), and the other
//   apps' screens: tabs:switch, tabs:notices:switch, apps, apps:harness, apps:noicon, apps:nowindow, agent:chatgpt:seeit (apps_fixture), and the Needs you
//   rows (needs_fixture): need:short|long|long:mid|long:end|one|answerin|pane|proceed|line|offline|again|sending|reply (the card over fw),
//   need:ignored|ignored:last (need:short's Dismiss: the next row's page, k/N one less, or after the last row fw's screen, the card closed),
//   need:menu|menu:picked|menu:sending|menu:upgrade|menu:closed (Claude Code's usage-limit menu alone, #5326: its choices, Wait
//   picked before Send, its Send on its way, then the lines Upgrade's and a closed menu's answers leave),
//   inbox:needs, agent:fw:need, agent:be:needs (another room, the band), tabs:needs (Home on tab 0, the band), tabs:notices:needs, and a recap screen
//   with the rows and the band: recap:<id>[:<suffix>]:need (recap:desk:short:need, recap:desk:long:need, recap:desk:long:mid:need), and the rest due
//   over fw with the rows waiting: rest:need|need:aside (the first waiting card in the clock's place, #5553). The demo is the
//   HTML mockup's: the same agents, tabs and times. `--skin pets` is accepted and ignored (Pets is the only interface).
//   The holiday look (#5141): any screen with ":xmas" at its end is drawn in season (the glue switches it by the wall clock; this
//   tool, which does not link the glue, by the suffix alone), and pet:<engine>:<scene>:xmas:<step> is one step of a Claude or Codex
//   scene (rest work ask relax listen send work_alt) in season as the Agent room draws it: the snow and the pet at 2x on black in the
//   room's square, at the step's time. `pod_render --pet-screens` lists every such screen.
//   mock:<before|tray|orbs|fan>:<room|working|recap>[...]: the #5643 mockup's scenes, only in a -DPH_MOCKUP build (pod_render.py's; see below).
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "pod/home/ph.h"
#include "pod/pod_card.h"
#include "pod/pod_view.h"
#include "pro_canvas.h"


#define T0 100000u

typedef struct { const char *id, *name, *engine, *machine; } demo_agent_t;
static const demo_agent_t AGENTS[] = {
    {"fw", "firmware-pro", "claude", "MacBook Pro"}, {"ota", "dial-ota", "claude", "MacBook Pro"},
    {"be", "backend", "codex", "Mac Studio"},        {"cli", "harness-cli", "codex", "MacBook Pro"},
    {"web", "website", "muse", "Mac Studio"},        {"desk", "desktop", "claude", "Mac Studio"},
    {"docs", "docs", "codex", "Mac Studio"},         {"vault", "obsidian-vault", "muse", "MacBook Pro"},
    {"site", "landing", "codex", "Mac Studio"},      {"cur", "api-client", "cursor", "MacBook Pro"},
    {"notes2", "reading-list", "muse", "MacBook Pro"},
    {"kilo", "kilo-agent", "kilo", "Mac Studio"},
};
static const char *const T_FW[] = {"fw", "ota"}, *const T_BE[] = {"be", "cli", "web"},
    *const T_DESK[] = {"desk", "docs", "vault", "site"}, *const T_NOTES[] = {"vault", "notes2", "kilo"},
    *const T_WEB[] = {"web", "site", "cur"};
static const char *const T_REPO[] = {"fw", "be", "web", "docs", "cur", "notes2"};   // six panes, laid out 3 x 2 by the window
static const char *const *TAB_IDS[] = {T_FW, T_BE, T_DESK, T_NOTES, T_WEB, T_REPO};
static const uint8_t TAB_N[] = {2, 3, 4, 3, 3, 6};
static const char *const TAB_NAMES[] = {"Firmware", "Backend", "Desktop", "Notes", "Web", "Harness repo"};
#define TABS 6

static pod_model_t M;
static pod_nav_t N;
static ht_scene_t S;
static pod_out_frame_t F;

static void demo(void)
{
    pod_model_reset(&M);
    pod_model_agents_begin(&M);
    for (unsigned i = 0; i < sizeof AGENTS / sizeof AGENTS[0]; i++)
        pod_model_agent(&M, AGENTS[i].id, AGENTS[i].name, AGENTS[i].engine, AGENTS[i].machine);
    pod_model_agents_end(&M);
    cable_swarm_t sw[TABS];
    for (int i = 0; i < TABS; i++) {
        memset(&sw[i], 0, sizeof sw[i]);
        snprintf(sw[i].id, SWARM_ID_MAX, "s%d", i);
        snprintf(sw[i].name, CABLE_NAME_MAX, "%s", TAB_NAMES[i]);
        sw[i].panes = TAB_N[i]; sw[i].agents = TAB_N[i];
    }
    cable_tile_t tiles[6];   // the selected tab, "Harness repo": 3 columns x 2 rows
    memset(tiles, 0, sizeof tiles);
    for (int k = 0; k < 6; k++) {
        tiles[k].x1 = (int16_t)(k % 3 * 333); tiles[k].x2 = (int16_t)(k % 3 == 2 ? 1000 : (k % 3 + 1) * 333);
        tiles[k].y1 = (int16_t)(k / 3 * 500); tiles[k].y2 = (int16_t)((k / 3 + 1) * 500);
        snprintf(tiles[k].agent_id, sizeof tiles[k].agent_id, "%s", T_REPO[k]);
    }
    pod_model_swarms(&M, sw, TAB_IDS, TAB_N, TABS, "s5", tiles, 6);
    pod_model_link(&M, true);
    pod_model_turn(&M, "fw", "activity", "Editing touch_gt911.c \xe2\x80\x94 turning the touch the same way as the panel", 134, T0);
    pod_model_turn(&M, "ota", "activity", "Building with idf.py \xe2\x80\x94 1,204 of 1,530", 301, T0);
    pod_model_turn(&M, "be", "activity", "Running pnpm test \xe2\x80\x94 212 of 640", 48, T0);
    pod_model_turn(&M, "web", "activity", "Drawing the pricing cards", 12, T0);
    pod_model_turn(&M, "cur", "activity", "Regenerating the OpenAPI client", 73, T0);
    pod_model_turn(&M, "cli", "activity", "Preparing the migration", 29, T0);
    pod_model_question(&M, "cli", "Run the migration on the dev database now?");
    pod_model_turn(&M, "desk", "activity", "Wrapping up", 252, T0);
    pod_model_turn(&M, "desk", "done", NULL, 0, T0);
    pod_model_recap(&M, "desk", "The Relaxing chip now follows Rest until you pick a row for it. Rest reads Idle, so the two are not "
                    "confused. All 54 pet settings tests pass. Nothing is committed yet.", false);
    pod_model_turn(&M, "docs", "activity", "Wrapping up", 77, T0);
    pod_model_turn(&M, "docs", "done", NULL, 0, T0);
    pod_model_recap(&M, "docs", "The release guide now says to reuse the Desktop receipt. No other page changed.", false);
    pod_model_recap(&M, "kilo", "Sorted the imports and removed the dead branch in the router. Tests pass.", false);
    pod_model_turn(&M, "kilo", "done", NULL, 0, T0);
    pod_model_recap(&M, "vault", "Added two more poems to Poems and Themes.md: \xe2\x80\x9cMorning Window\xe2\x80\x9d and "
                    "\xe2\x80\x9cThe River\xe2\x80\x9d.", true);
    pod_nav_init(&N);
}

// Fixtures: the agent's verb, steps and stats the Pets
// screens read. screen's tokens pick edge cases: long (long names, a long question, long steps), offline, extreme (999 passes, 12 failures, 1:23:45, huge tokens), testfail (desk's turn
// stats fail), scroll (desk's recap is long and scrolled), and inbox (reading-list's last turn failed).
static void set_steps(const char *id, int n, const char *const text[], const uint16_t at[])
{
    pod_agent_t *a = (pod_agent_t *)pod_model_find(&M, id);
    for (int i = 0; i < n; i++) { snprintf(a->steps[i], sizeof a->steps[i], "%s", text[i]); a->step_at_s[i] = at[i]; }
    a->step_count = (uint8_t)n;
}
static void console_fixture(const char *screen)
{
    static const char *const fw[] = {"npm test \xc2\xb7 44 passed", "The hero now uses the new gradient; pricing is next.", "Read src/pricing.tsx", "Read src/hero.tsx", "Read src/tokens.css", "Listed src/"};
    static const uint16_t fw_at[] = {41, 72, 130, 151, 160, 170};
    static const char *const cli[] = {"Ran the migration on a copy \xc2\xb7 ok", "Read migrations/0042_retry_queue.sql"};
    static const uint16_t cli_at[] = {12, 30};
    pod_agent_t *a;
    set_steps("fw", 6, fw, fw_at);
    snprintf(((pod_agent_t *)pod_model_find(&M, "fw"))->verb, POD_VERB_BYTES, "Edit");
    set_steps("cli", 2, cli, cli_at);
    set_steps("desk", 6, fw, fw_at);
    ((pod_agent_t *)pod_model_find(&M, "desk"))->step_total = 14;   // the recap's STEPS tile: the turn's total (the list holds 6); the other recaps' turn starts were never seen
    pod_model_turn_stats(&M, "desk", 54, 0, 0, 42900, 18500);   // the TOKENS tile: 61.4k
    if (strstr(screen, "testfail")) { pod_model_turn_stats(&M, "desk", 52, 2, 1, -1, -1); }
    if (strstr(screen, "extreme")) {   // recap tiles at their widest: 3 digits of passes, failures, a 1:23:45 duration, a huge token count and commit count
        pod_model_turn_stats(&M, "desk", 999, 12, 99999, 99999999, 99999999);
        ((pod_agent_t *)pod_model_find(&M, "desk"))->elapsed_s = 5025;
    }
    if (!strncmp(screen, "inbox", 5)) ((pod_agent_t *)pod_model_find(&M, "notes2"))->failed = true;
    if (strstr(screen, "offline")) ((pod_agent_t *)pod_model_find(&M, "be"))->state = POD_OFFLINE;
    if (strstr(screen, "long")) {
        static const char *const lg[] = {"A very long tool line that goes on and on and certainly cannot fit in the row of the timeline at all, not even close",
                                         "Read a/very/deeply/nested/path/to/some/source/file/that/has/a/long/name/and_an_even_longer_basename_in_the_end.tsx", "Short"};
        static const uint16_t at[] = {41, 0xFFFF, 130};
        a = (pod_agent_t *)pod_model_find(&M, "fw");
        snprintf(a->name, sizeof a->name, "%s", "marketing-site-redesign-with-a-really-long-name");
        snprintf(a->machine, sizeof a->machine, "A Very Long Machine Name On The Network");
        snprintf(a->activity, sizeof a->activity, "src/components/pricing/PricingCardWithAnimatedGradientBackground.tsx and then some");
        set_steps("fw", 3, lg, at);
        pod_model_question(&M, "cli", "Run the migration on the dev database now, or do you want me to wait until the retry queue drains and the nightly backup has finished, "
                           "because the migration locks the jobs table for about a minute and every worker will stall meanwhile and then retry?");
    }
    if (strstr(screen, "scroll")) {
        char text[2048] = "";
        for (int i = 0; strlen(text) < 1900; i++) { char t[80]; snprintf(t, sizeof t, "Sentence %d of the recap says the Relaxing chip follows Rest. ", i + 1); strcat(text, t); }
        pod_model_recap(&M, "desk", text, false);
    }
}

// The mockup's Option B: Recent, then five tabs with the second selected (the mockup's last, empty one is not shown).
static void mock_tabs(void)
{
    static const char *const names[] = {"Harness repo", "Doi song", "Thoi trang", "Harness Store", "New Swarm"};
    static const char *const *ids[] = {T_REPO, T_BE, T_FW, T_DESK, NULL};
    static const uint8_t n[] = {6, 3, 2, 4, 0};
    cable_swarm_t sw[5];
    memset(sw, 0, sizeof sw);
    for (int i = 0; i < 5; i++) {
        snprintf(sw[i].id, SWARM_ID_MAX, "m%d", i);
        snprintf(sw[i].name, CABLE_NAME_MAX, "%s", names[i]);
        sw[i].panes = sw[i].agents = n[i];
    }
    pod_model_swarms(&M, sw, ids, n, 5, "m0", NULL, 0);
}

// The demo's tabs followed by `extra` more, each a copy of one of them (same panes), so the grid has pages to scroll.
static void more_tabs(int extra)
{
    enum { MAXT = 24 };
    cable_swarm_t sw[MAXT];
    const char *const *ids[MAXT];
    uint8_t n[MAXT];
    static char names[MAXT][CABLE_NAME_MAX];
    int total = TABS + extra < MAXT ? TABS + extra : MAXT;
    memset(sw, 0, sizeof sw);
    for (int i = 0; i < total; i++) {
        int k = i % TABS;
        ids[i] = TAB_IDS[k]; n[i] = TAB_N[k];
        if (i < TABS) snprintf(names[i], CABLE_NAME_MAX, "%s", TAB_NAMES[i]); else snprintf(names[i], CABLE_NAME_MAX, "%s %d", TAB_NAMES[k], i / TABS + 1);
        snprintf(sw[i].id, SWARM_ID_MAX, "s%d", i);
        snprintf(sw[i].name, CABLE_NAME_MAX, "%s", names[i]);
        sw[i].panes = sw[i].agents = TAB_N[k];
    }
    pod_model_swarms(&M, sw, ids, n, total, "s5", NULL, 0);
}

// Pets Home fixtures: tabs:seven (a middle tab of seven agents: four icons and "+3") and tabs:single (a middle tab of one agent), each between
// two other tabs so the neighbours peek in.
static void cover_tabs(bool seven)
{
    static const char *const seven_ids[] = {"fw", "ota", "be", "cli", "web", "desk", "docs"}, *const one_id[] = {"kilo"};
    static const char *const *ids[3];
    static const char *const names[] = {"Firmware", "Harness repo", "Notes"};
    static uint8_t n[3];
    cable_swarm_t sw[3];
    memset(sw, 0, sizeof sw);
    ids[0] = T_FW; n[0] = 2;
    ids[1] = seven ? seven_ids : one_id; n[1] = seven ? 7 : 1;
    ids[2] = T_NOTES; n[2] = 3;
    for (int i = 0; i < 3; i++) {
        snprintf(sw[i].id, SWARM_ID_MAX, "c%d", i);
        snprintf(sw[i].name, CABLE_NAME_MAX, "%s", seven || i != 1 ? names[i] : "Solo");
        sw[i].panes = sw[i].agents = n[i];
    }
    pod_model_swarms(&M, sw, ids, n, 3, "c1", NULL, 0);
    pod_nav_act(&N, &M, POD_A_SCROLL, 1, T0);
}

// The other apps' screens, apps.switch on: Harness (the demo's window), ChatGPT and VS Code. Their hosts, apps and the ChatGPT thread are
// set only here, so the demo every older screen draws (and its golden) stays as it was. The sync leaves Home on level 1, on the Harness card.
//   tabs:switch            Tabs chosen (level 2), Home on tab 0, the pill on Tabs
//   tabs:notices:switch    Tabs chosen, Home on the Notices card, the pill on Tabs under its back sheet
//   apps                   ChatGPT's ring shown (be and docs live in it): level 1 on its card, the Harness card peeking left, VS Code right, no pill
//   apps:harness           level 1 on the Harness card, as the sync leaves it: the Working card peeking left, ChatGPT right
//   apps:noicon            the daemon's `terminal`, an app with no style, in ChatGPT's place: level 1 on its card, the Pro's own dark
//   apps:nowindow          no window (the view is the machine): Home lists the app cards itself, Harness first, no pill
//   agent:chatgpt:seeit    a ChatGPT thread without v, followed into ChatGPT's ring; main() adds the "See it in ChatGPT" notice
static void apps_fixture(const char *screen)
{
    pod_app_t rows[3] = {{"harness", "Tim", 10, 1, 4}, {"codex", "ChatGPT", 2, 0, 1}, {"vscode", "VS Code", 3, 1, 0}};   // as the daemon names them
    const bool noicon = !strcmp(screen, "apps:noicon"), ring = !noicon && strncmp(screen, "tabs:", 5);
    if (noicon) rows[1] = (pod_app_t){"terminal", "Terminal", 1, 0, 0};
    pod_model_apps_switch(&M, true);
    if (ring) {
        pod_model_agent_app(&M, "be", "codex", POD_CAPS_ALL);
        pod_model_agent_app(&M, "docs", "codex", POD_CAPS_ALL);
    }
    pod_model_apps(&M, rows, 3, ring ? "codex" : POD_APP_HARNESS);
    if (!strcmp(screen, "apps:nowindow")) {
        pod_model_swarms(&M, NULL, NULL, NULL, 0, "", NULL, 0);
        pod_model_view(&M, true, false);
    }
    pod_nav_sync(&N, &M);   // as the glue does after every feed: Home's page follows its list
    pod_frame_t *home = &N.stack[0];
    if (!strncmp(screen, "tabs:", 5)) {   // the pill's Tabs cell lands on the selected tab: scroll back to tab 0
        pod_nav_act(&N, &M, POD_A_HOME_TABS, 0, T0);
        pod_nav_act(&N, &M, POD_A_SCROLL, -home->scroll, T0);
    }
    if (!strcmp(screen, "apps") || noicon) pod_nav_act(&N, &M, POD_A_SCROLL, POD_HOME_APP0 - home->scroll, T0);
    if (!strcmp(screen, "agent:chatgpt:seeit")) {
        pod_model_agent(&M, "chatgpt", "Launch email", "codex", "MacBook Pro");
        pod_model_agent_app(&M, "chatgpt", "codex", POD_CAP_S | POD_CAP_F);
        pod_nav_sync(&N, &M);
        pod_nav_follow(&N, &M, "chatgpt", T0);
    }
}

static bool open_agent(const char *id)
{
    for (int t = 0; t < TABS; t++)
        for (int k = 0; k < TAB_N[t]; k++)
            if (!strcmp(TAB_IDS[t][k], id)) {
                pod_nav_act(&N, &M, POD_A_OPEN_TAB, t, T0);
                pod_nav_act(&N, &M, POD_A_OPEN_AGENT, k, T0);
                return true;
            }
    return false;
}

// The Needs you rows (a welcome with needs and needsText, then a needs frame), newest first: the mockup's three cards,
// billing-migrate (Claude: Reply and Clarify), api-client (Codex: Reply alone) and deploy-web (a permission: Answer in Orca),
// agents the Pro does not hold; then fw's wait (its asking face: a card never asks, as on the round dial), cli's pane
// question and ota's proceeding card (A2).
static ht_need_t need_row(const char *id, const char *agent, const char *name, const char *engine, uint8_t act, uint8_t kind,
                          const char *where, const char *text)
{
    ht_need_t r;
    memset(&r, 0, sizeof r);
    snprintf(r.id, sizeof r.id, "%s", id);
    snprintf(r.agent, sizeof r.agent, "%s", agent);
    snprintf(r.name, sizeof r.name, "%s", name);
    snprintf(r.engine, sizeof r.engine, "%s", engine);
    snprintf(r.where, sizeof r.where, "%s", where);
    snprintf(r.text, sizeof r.text, "%s", text);
    r.act = act;
    r.kind = kind;
    return r;
}
// billing-migrate's whole text (needs.text): 897 B, two screens of the letter and a bit.
static const char NEED_LONG[] =
    "Waiting \xc2\xb7 The billing migration is ready, but two staging rows have a currency code the new enum rejects: XBT, and one "
    "that is blank. Both belong to the same customer, an account opened in 2019 before the currency check existed, and its last "
    "invoices were paid in bitcoin and in dollars. I can map XBT to BTC and fill the blank with USD, as those invoices show, then "
    "run it on production tonight after the 22:00 backup; the dry run on staging took 41 minutes, locked nothing and matched every "
    "total. Or I stop here and leave both rows for you to fix by hand first, and run the migration tomorrow once they are clean. "
    "The mapping can be undone from that backup for 7 days, and I will write the two old values into the migration's log so they "
    "are easy to put back. Nothing else in the tables changes, and the invoices keep their numbers and dates. Which one? \xc2\xb7 "
    "Suggest: map them and run it tonight";
static void needs_fixture(void)
{
    const uint8_t vc = HT_NEED_VOICE | HT_NEED_CLARIFY;
    const ht_need_t rows[] = {
        need_row("n1", "bill", "billing-migrate", "claude", vc, HT_NEED_CARD, "Orca",
                 "Waiting \xc2\xb7 The billing migration is ready, but two staging rows have a currency code the new enum rejects: XBT, "
                 "and one that is blank. Map XBT to BTC and the blank to USD, then run it tonight?"),
        need_row("n2", "api", "api-client", "codex", HT_NEED_VOICE, HT_NEED_CARD, "VS Code",
                 "Tests pass on macOS and Linux, but the Windows job times out in the PTY suite at the same spec as yesterday. "
                 "Mark it flaky and merge, or look into it first?"),
        need_row("n3", "dw", "deploy-web", "claude", 0, HT_NEED_CARD, "Orca", "Claude needs your permission to use Bash: npm publish --tag next"),
        need_row("n4", "fw", "firmware-pro", "claude", 0, HT_NEED_WAIT, "Orca",
                 "Flash the new touch driver to the Pro on the desk now, or wait until the build on CI is green?"),
        need_row("n5", "cli", "harness-cli", "codex", 0, HT_NEED_PANE, "", "Run the migration on the dev database now?"),
        need_row("n6", "ota", "dial-ota", "claude", 0, HT_NEED_CARD, "", "Going on with the OTA build; nothing to answer until it is done."),
    };
    const int count = (int)(sizeof rows / sizeof rows[0]);
    pod_model_needs_on(&M, true, true);
    pod_model_needs(&M, rows, count, count, T0);
}

// need:<page>: the card screen up over fw's screen, on the page its name says (the row ids of needs_fixture).
static bool need_screen(const char *screen)
{
    static const struct { const char *page, *row; } PAGES[] = {
        {"short", "n1"}, {"long", "n1"}, {"long:mid", "n1"}, {"long:end", "n1"}, {"one", "n2"}, {"answerin", "n3"}, {"pane", "n5"},
        {"proceed", "n6"}, {"line", "n1"}, {"offline", "n1"}, {"again", "n1"}, {"sending", "n1"}, {"reply", "n1"},
        {"ignored", "n1"}, {"ignored:last", "n1"}, {"menu", "u1"}, {"menu:picked", "u1"}, {"menu:sending", "u1"},
        {"menu:upgrade", "u1"}, {"menu:closed", "u1"},
    };
    const char *page = screen + 5, *id = NULL;
    for (size_t i = 0; i < sizeof PAGES / sizeof PAGES[0]; i++)
        if (!strcmp(page, PAGES[i].page)) id = PAGES[i].row;
    if (!id || !open_agent("fw")) return false;
    if (!strcmp(page, "ignored:last")) {   // a frame with billing-migrate alone (needs_fixture's first row)
        const ht_need_t one = M.needs.row[0];
        pod_model_needs(&M, &one, 1, 1, T0);
    }
    const bool menu = !strncmp(page, "menu", 4);
    ht_need_t u = need_row("u1", "fw", "firmware-pro", "claude", HT_NEED_PICK, HT_NEED_PANE, "",
                           "Usage limit reached \xc2\xb7 Resets Dec 17 12:50 PM");
    if (menu) {   // a frame with the menu alone: the daemon's three choices, as it words them (cli limitMenu.ts)
        static const char *const labels[] = {"Stop and wait", "Wait, then continue at Dec 17 12:50 PM", "Upgrade"};
        for (int i = 0; i < 3; i++) {
            u.opt[i].key = (uint8_t)i;
            snprintf(u.opt[i].label, sizeof u.opt[i].label, "%s", labels[i]);
        }
        u.opts = 3;
        pod_model_needs(&M, &u, 1, 1, T0);
    }
    if (!ht_needs_open(&M.needs, id, false, T0)) return false;
    if (menu) {
        N.card.up = true;
        if (strcmp(page, "menu")) ht_needs_pick(&M.needs, id, !strcmp(page, "menu:upgrade") ? HT_PICK_UPGRADE : HT_PICK_WAIT);
        if (strcmp(page, "menu") && strcmp(page, "menu:picked")) {   // Send, its frame gone
            ht_needs_send(&M.needs, id, HT_NEED_PICK, "", T0);
            ht_needs_pick_sent(&M.needs, id, true);
        }
        if (!strcmp(page, "menu:upgrade") || !strcmp(page, "menu:closed")) {   // the list that answers the Send
            snprintf(u.text, sizeof u.text, "%s", !strcmp(page, "menu:upgrade") ? "Upgrade on your computer."
                                                                                 : "Not sent: the menu closed on your computer.");
            pod_model_needs(&M, &u, 1, 1, T0);
        }
        return true;
    }
    N.card.up = true;
    if (!strncmp(page, "ignored", 7)) {   // its ✕, to a daemon that takes needs.ignore
        pod_card_res_t r;
        N.card.ignore_on = true;
        pod_card_act(&M, &N.card, POD_A_NEED_IGNORE, id, T0, &r);
        return true;
    }
    if (!strcmp(id, "n1") && strcmp(page, "short")) {   // the whole text has landed (short: the row's line, before it does)
        char ask[2][16];
        ht_need_texts_sync(&M.texts, &M.needs, true, T0, ask);
        ht_need_texts_land(&M.texts, id, NEED_LONG);
    }
    if (!strncmp(page, "long:", 5)) {   // dragged half way, or to the end
        static ht_need_line_t lines[HT_NEEDS_TEXT_LINES];
        const int n = ph_need_layout(NEED_LONG, lines, HT_NEEDS_TEXT_LINES), end = ht_needs_scroll_end(n, HT_NEEDS_WINDOW);
        ht_needs_scroll(&M.needs, 0, !strcmp(page, "long:mid") ? end / 2 : end, n, HT_NEEDS_WINDOW);
    }
    static const char request[] = "c-0000000100000002";
    if (!strcmp(page, "line") || !strcmp(page, "sending")) ht_needs_send(&M.needs, id, HT_NEED_CLARIFY, request, T0);
    if (!strcmp(page, "line")) ht_needs_result(&M.needs, id, request, false, NULL);   // Not sent. Try again.
    if (!strcmp(page, "offline")) pod_model_link(&M, false);
    if (!strcmp(page, "again")) snprintf(M.needs.again, sizeof M.needs.again, "%s", id);
    if (!strcmp(page, "reply")) {   // its Reply records, for an agent the Pro does not hold
        const ht_need_t *r = ht_needs_page(&M.needs);
        N.card.replying = true;
        N.card.reply_ms = T0;
        snprintf(N.card.reply_row, sizeof N.card.reply_row, "%s", r->id);
        snprintf(N.card.reply_agent, sizeof N.card.reply_agent, "%s", r->agent);
        snprintf(N.card.reply_name, sizeof N.card.reply_name, "%s", r->name);
        snprintf(N.card.reply_engine, sizeof N.card.reply_engine, "%s", r->engine);
    }
    return true;
}

// rest:need | rest:need:aside: the rest due over fw's room with the Needs you rows waiting (Diego, 2026-12-17, #5553):
// not the clock but the first waiting card, billing-migrate, opened by the take with the clock up as
// pod_ui_rest_begin's is (this tool does not link the glue): one in Notices, or (:aside) set aside by the swipe up from
// the bottom, the rest due 10 min later.
static bool rest_need_screen(const char *screen)
{
    const bool aside = !strcmp(screen, "rest:need:aside");
    if ((!aside && strcmp(screen, "rest:need")) || !open_agent("fw")) return false;
    pod_card_res_t r;
    if (aside) {
        if (!pod_card_open(&M, &N.card, "n1", T0, &r)) return false;
        pod_card_close(&M, &N.card, T0, &r);   // the swipe up from the bottom (pod_glue.c card_lift)
    }
    ht_needs_guard_t guard = pod_card_guard(&M, false, false, false, false, 0, T0);
    guard.rest = true;   // pod_glue.c needs_guard
    return pod_card_take(&M, &N.card, &guard, T0, &r);
}

// --spec <out.json>: every run of the finished scene and every hit rect, for the design-spec export (dev only).
// Run kinds 1..5 are pro_canvas.c's private PRO_TEXT / PRO_RECT / PRO_IMAGE / PRO_RECT_AA / PRO_RECT_AA_STROKE; 16..19 are pod_draw.h's. Colours are RGB565
// (the scene's own) expanded to 8 bits per channel; build.py recovers the original hex from the C(0x...) sources.
static void json_str(FILE *f, const char *t)
{
    fputc('"', f);
    for (const unsigned char *p = (const unsigned char *)t; *p; p++) {
        if (*p == '"' || *p == '\\') fprintf(f, "\\%c", *p);
        else if (*p < 0x20) fprintf(f, "\\u%04x", *p);
        else fputc(*p, f);
    }
    fputc('"', f);
}
static void json_col(FILE *f, const char *key, unsigned v)
{
    fprintf(f, ",\"%s\":\"#%02x%02x%02x\",\"%s565\":%u", key, (v >> 11) * 255 / 31, ((v >> 5) & 63) * 255 / 63, (v & 31) * 255 / 31, key, v);
}
static void write_spec(const char *path, const char *screen)
{
    FILE *f = fopen(path, "wb");
    if (!f) { perror(path); exit(1); }
    fprintf(f, "{\"screen\":"); json_str(f, screen);
    fprintf(f, ",\"width\":720,\"height\":720,\"runs\":[");
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        ht_rect_t b = ht_run_bounds(r);
        const char *kind = "unknown";
        switch (r->pro_kind) {
        case 1: kind = "text"; break; case 2: kind = "rect"; break; case 3: kind = "image"; break;
        case 4: kind = "rect-aa"; break; case 5: kind = "rect-aa-stroke"; break;
        case 16: kind = "pet-cell"; break; case 17: kind = "arc"; break; case 18: kind = "gradient"; break; case 19: kind = "triangle"; break;
        case 21: kind = "fade"; break;
        }
        fprintf(f, "%s{\"i\":%d,\"kind\":\"%s\",\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d", i ? "," : "", i, kind, b.x, b.y, b.w, b.h);
        if (r->pro_kind == 1) {
            const ht_pro_font_t *ft = r->pro_font;
            int size = ft == &ht_pro_24 ? 24 : ft == &ht_pro_32 ? 32 : ft == &ht_pro_42 ? 42 : ft == &ht_pro_56 ? 56 : 0;
            fprintf(f, ",\"text\":"); json_str(f, r->text);
            fprintf(f, ",\"size\":%d,\"line_height\":%d,\"clip_w\":%d,\"measured_w\":%d,\"align\":\"left\"", size, ft ? ft->height : 0, r->w, ht_pro_width(ft, r->text));
            json_col(f, "color", r->fg);
        } else if (r->pro_kind == 2) {
            fprintf(f, ",\"radius\":%d", r->radius); json_col(f, "color", r->fg);
        } else if (r->pro_kind == 4) {   // anti-aliased rounded rect: radius and colour
            fprintf(f, ",\"radius\":%d", r->radius); json_col(f, "color", r->fg);
        } else if (r->pro_kind == 5) {   // anti-aliased rect with a border: radius, border colour (color), fill colour in text[0..1]
            uint16_t fill; memcpy(&fill, r->text, sizeof fill);
            fprintf(f, ",\"radius\":%d", r->radius); json_col(f, "color", r->fg); json_col(f, "fill", fill);
        } else if (r->pro_kind == 3) {
            fprintf(f, ",\"opacity\":%d", r->radius ? r->radius : 255);
        } else if (r->pro_kind == 16) {
            const ht_cell_frame_t *cf = r->bitmap.asset;
            fprintf(f, ",\"zoom8\":%d,\"cols\":%d,\"rows\":%d,\"cell\":%d", r->radius, cf->cols, cf->rows, cf->cell);
        } else if (r->pro_kind == 17) {
            int16_t a[2]; uint16_t u[2];   // arc_params_t: cx16 cy16 r16 w16 ...
            memcpy(a, r->text, 4); memcpy(u, r->text + 4, 4);
            fprintf(f, ",\"cx\":%.4f,\"cy\":%.4f,\"r\":%.4f,\"band\":%.4f", a[0] / 16.0, a[1] / 16.0, u[0] / 16.0, u[1] / 16.0);
            json_col(f, "color", r->fg);
        } else if (r->pro_kind == 18) {
            uint16_t g[2]; memcpy(g, r->text, 4);
            fprintf(f, ",\"radius\":%d", r->radius); json_col(f, "color", g[0]); json_col(f, "color2", g[1]);
        } else if (r->pro_kind == 19) {
            int16_t v[6]; memcpy(v, r->text, 12);
            fprintf(f, ",\"points\":[[%.4f,%.4f],[%.4f,%.4f],[%.4f,%.4f]]", v[0] / 16.0, v[1] / 16.0, v[2] / 16.0, v[3] / 16.0, v[4] / 16.0, v[5] / 16.0);
            json_col(f, "color", r->fg);
        }
        fputc('}', f);
    }
    static const char *const act[] = {"NONE", "BACK", "BANNER", "OPEN_TAB", "OPEN_AGENT", "PREV", "NEXT", "TALK", "RECAP", "PANES", "TABS", "INBOX", "OPEN_NOTIF", "FOLLOW", "SCROLL", "ENTER_TAB",
                                       "HOME_TABS", "HOME_APPS", "PICK_APP", "NEED", "NEED_ASIDE", "NEED_IGNORE", "NEED_REPLY",
                                       "NEED_CLARIFY", "NEED_OPEN"};
    fprintf(f, "],\"hits\":[");
    for (int i = 0; i < F.hit_count; i++) {
        const pod_hit_t *h = &F.hits[i];
        fprintf(f, "%s{\"x\":%d,\"y\":%d,\"w\":%d,\"h\":%d,\"action\":\"%s\",\"arg\":%d,\"id\":", i ? "," : "", h->x, h->y, h->w, h->h,
                (unsigned)h->action < sizeof act / sizeof act[0] ? act[h->action] : "?", h->arg);
        json_str(f, h->id);
        fputc('}', f);
    }
    fprintf(f, "]}\n");
    fclose(f);
}

// pet:<engine>:<scene>:xmas:<step>: the scene, how long a step lasts on the room's 66 ms beat, and how many there are.
static const struct { const char *name; pod_scene_t scene; } PET_SCENES[] = {
    {"rest", POD_SCENE_REST}, {"work", POD_SCENE_WORK}, {"ask", POD_SCENE_ASK}, {"relax", POD_SCENE_RELAX},
    {"listen", POD_SCENE_LISTEN}, {"send", POD_SCENE_SEND}, {"work_alt", POD_SCENE_WORK_ALT},
};
enum { PET_SCENE_N = sizeof PET_SCENES / sizeof PET_SCENES[0] };
static const char *const PET_ENGINES[] = {"claude", "codex"};
static unsigned pet_steps(const char *engine, pod_scene_t scene, uint32_t *step_ms)
{
    const ht_pet_t *pet = pod_pet_for(engine);
    const ht_pet_scene_t *e = NULL;
    switch (scene) {
    case POD_SCENE_WORK: e = pet->working_scene; break;
    case POD_SCENE_WORK_ALT: e = pet->working_alt ? pet->working_alt : pet->working_scene; break;
    case POD_SCENE_RELAX: e = pet->relaxing_scene; break;
    case POD_SCENE_LISTEN: e = pet->listening_scene; break;
    case POD_SCENE_SEND: e = pet->sending_scene; break;
    case POD_SCENE_ASK: e = !strcmp(engine, "claude") ? &pod_claude_ask : &pod_codex_ask; break;
    default: break;
    }
    *step_ms = e ? e->step_ms : pet->step_ms[HT_PET_IDLE];
    if (*step_ms < POD_PH_ANIM_MS) *step_ms = POD_PH_ANIM_MS;   // pod_pet_draw_black's beat: a shorter step lasts one beat
    return e ? e->steps : ht_pet_steps(pet);
}
static void pet_screens(void)
{
    for (unsigned e = 0; e < sizeof PET_ENGINES / sizeof PET_ENGINES[0]; e++)
        for (unsigned k = 0; k < PET_SCENE_N; k++) {
            uint32_t ms;
            const unsigned n = pet_steps(PET_ENGINES[e], PET_SCENES[k].scene, &ms);
            for (unsigned i = 0; i < n; i++) printf("pet:%s:%s:xmas:%u\n", PET_ENGINES[e], PET_SCENES[k].name, i);
        }
}
// Draws pet:<engine>:<scene>:xmas:<step> into S; false for a screen that is not one.
static bool pet_screen(const char *screen)
{
    char engine[16], scene[16];
    unsigned step;
    if (sscanf(screen, "pet:%15[a-z]:%15[a-z_]:xmas:%u", engine, scene, &step) != 3) return false;
    unsigned e = 0, k = 0;
    while (e < sizeof PET_ENGINES / sizeof PET_ENGINES[0] && strcmp(engine, PET_ENGINES[e])) e++;
    while (k < PET_SCENE_N && strcmp(scene, PET_SCENES[k].name)) k++;
    if (e == sizeof PET_ENGINES / sizeof PET_ENGINES[0] || k == PET_SCENE_N) return false;
    uint32_t ms;
    if (step >= pet_steps(engine, PET_SCENES[k].scene, &ms)) return false;
    const int side = PET_SCENES[k].scene == POD_SCENE_WORK_ALT ? 280 : 260;   // ph_agent.c's PET_SIDE and ALT_SIDE
    ht_scene_clear(&S, ht_rgb(PH_AGENT_BG));
    pod_pet_season(true);
    pod_pet_snow(&S, engine, 360 - side / 2, 360 - side / 2, side, step * ms);
    pod_pet_draw_black(&S, 360 - side / 2, 360 - side / 2, side, engine, PET_SCENES[k].scene, step * ms, 0, 16);
    return true;
}

// What the glue adds after pod_render, once the entry is still unread: the toast over a room (not Home or Notices) of another agent.
static const char *const s_toast_agent = "be";   // the entry the toast shows

static void overlay(bool banner, bool toast, uint32_t now)
{
    const pod_unread_t *bn = pod_model_unread_find(&M, s_toast_agent);
    if (!bn) return;
    const pod_frame_t *top = N.depth ? &N.stack[N.depth - 1] : NULL;
    const bool room = top && (top->view == POD_V_AGENT || top->view == POD_V_RECAP) && strcmp(top->agent, s_toast_agent);
    if ((banner || toast) && room) ph_toast(&F, &M, bn, T0, now);
}

#ifdef PH_MOCKUP
// ---- Mockup #5643, round 2 (a scratch branch, never merged): the leader's two asks, Status and Needs me, icon-first -----------
// mock:<idea>:<room|working|recap>[:<state>][:need][:long], idea before | tray | orbs | fan. The demo's "site" becomes Diego-lead
// (Claude): idle with no recap (room), a short turn (working) or done with a recap (recap). The asks are drawn over pod_render's
// frame with the Pro's own runs: images over a coverage map (test/mock_art.py bakes them as the app icons and engine logos are
// baked; ph_talk.c's spark() fills one coverage with any ink), pod_veil for the dimmed room, ht_pro_rect_aa for the tray, pod_grad_aa
// for a disc (a pressed one wears the engine's cover gradient, Home's card), pod_arc for the ripple, ph_thought_dots, Pets faces.
//   tray  a smoked tray risen from the foot over the dimmed room: two 132 px discs with a halo in the engine's colour.
//         The rest state is today's screen. :open the tray; :press Status under the finger (its label shown).
//   orbs  two 88 px orbs resting in the room's lower corners, lit from inside in the engine's colours, their halo breathing.
//         :press Status pressed.
//   fan   holding the pet: the room dims, the pet stays lit and the two asks fan out above its head on the thought bubble's dots.
//         The rest state is today's screen. :open the fan; :press the finger slid onto Status (its label shown).
//   :tap<ms>  the tap moment, <ms> after the finger lands (0 the rest); :sent  the Pro's sent state, Talk's SEND scene.
// :need adds the Needs you rows (the band), :long a long name, a two-row activity and a recap past 8 rows.
#include "mock_art.inc"
#include "pod/pod_draw.h"
#include "pod/pod_pet.h"
ph_mock_t ph_mock;

static const char *const MOCK_LABEL[2] = {"Status", "Needs me"};
static const int MOCK_GLYPH[3][2] = {{MA_STATUS_56, MA_HAND_56}, {MA_STATUS_44, MA_HAND_44}, {MA_STATUS_50, MA_HAND_50}};   // tray, orbs, fan
// Warm greys RGB565 holds exactly (a grey between its steps turns olive on the glass): a disc's rim and glass, the tray, the orb's glass.
enum { MOCK_RIM_TOP = 0x524D4A, MOCK_RIM_BOTTOM = 0x211C18, MOCK_GLASS_TOP = 0x292421, MOCK_GLASS_BOTTOM = 0x181410,
       MOCK_TRAY = 0x211C18, MOCK_ORB_GLASS = 0x100C08,
       DIM_K = 165, DIM_PCT = 35,                                           // the room behind an open tray or fan: 35 % of itself
       TRAY_Y = 448, TRAY_R = 44, TRAY_DISC = 132, TRAY_CY = 572, TRAY_DX = 124, TRAY_LABEL_CY = 676,
       ORB_D = 88, ORB_X = 100, ORB_CY = 620, BREATH_MS = 2400,              // the asking dot pulses over 1200 ms; the orbs breathe at half its pace
       FAN_DISC = 116, FAN_R = 270, FAN_DEG = 34,
       RECAP_FOOT = 140,                                                    // the recap's group centres over the glass less this, clear of the orbs
       TAP_PRESS_MS = 90, TAP_MS = 240 };                                   // the response: in by 90 ms; the ripple runs 240
static const char MOCK_RECAP[] =
    "Four tasks are open in this tab. #5631 merged this morning, #5625 is in review with Builder07, and the #5643 mockup is "
    "with Builder14. Nothing waits on you.";
static const char MOCK_RECAP_LONG[] =
    "Six tasks are open in this tab. #5631 merged this morning after its second review. #5625 is in review with Builder07, "
    "who asked for one more test on Windows. The #5643 mockup is with Builder14 and should reach you before lunch. #5640 and "
    "#5641 wait on the backend deploy, which is green. Nothing waits on you right now, and the release can go tonight.";
static char s_mock, s_mock_screen;   // the idea ('n' before, 't' tray, 'o' orbs, 'f' fan; 0 not a mock scene) and the screen ('r', 'w', 'c')
static char s_mock_state;            // 0 rest, 'o' open, 'p' press, 'k' the tap moment (s_mock_tap ms in), 's' sent
static int s_mock_tap;

static bool mock_setup(const char *screen)
{
    char idea[8], what[12];
    if (sscanf(screen, "mock:%7[a-z]:%11[a-z]", idea, what) != 2) return false;
    s_mock = !strcmp(idea, "before") ? 'n' : !strcmp(idea, "tray") ? 't' : !strcmp(idea, "orbs") ? 'o' : !strcmp(idea, "fan") ? 'f' : 0;
    s_mock_screen = !strcmp(what, "room") ? 'r' : !strcmp(what, "working") ? 'w' : !strcmp(what, "recap") ? 'c' : 0;
    const char *tap = strstr(screen, ":tap");
    s_mock_state = strstr(screen, ":open") ? 'o' : strstr(screen, ":press") ? 'p' : tap ? 'k' : strstr(screen, ":sent") ? 's' : 0;
    s_mock_tap = tap ? atoi(tap + 4) : 0;
    if (!s_mock || !s_mock_screen || (s_mock == 'n' && s_mock_state)) return false;
    const bool lg = strstr(screen, ":long") != NULL;
    pod_agent_t *a = (pod_agent_t *)pod_model_find(&M, "site");
    snprintf(a->name, sizeof a->name, "%s", lg ? "Diego-lead-marketing-site-redesign-with-a-long-name" : "Diego-lead");
    snprintf(a->engine, sizeof a->engine, "claude");
    if (s_mock_screen != 'r') {
        pod_model_turn(&M, "site", "activity", lg ? "Reading the review on #5631 and the three comments left on its pull request this morning"
                                                  : "Reading the review on #5631", 48, T0);
        snprintf(a->verb, sizeof a->verb, "Read");
    }
    if (s_mock_screen == 'c') {
        pod_model_turn(&M, "site", "done", NULL, 0, T0);
        pod_model_recap(&M, "site", lg ? MOCK_RECAP_LONG : MOCK_RECAP, false);
    }
    if (!open_agent("site")) return false;
    const pod_view_t want = s_mock_screen == 'c' ? POD_V_RECAP : POD_V_AGENT;
    if (N.stack[N.depth - 1].view != want) pod_nav_act(&N, &M, POD_A_RECAP, 0, T0);
    ph_mock.foot = s_mock == 'o' && s_mock_screen == 'c' ? RECAP_FOOT : 0;
    return true;
}

// A coverage map from mock_art.inc filled with one colour, centred on (cx, cy), at opacity (255 whole, 0 nothing). Each image keeps its
// own pixels until the frame is rasterised, as the scene points at them.
enum { MOCK_POOL = 40, MOCK_POOL_PX = 232 * 232 };
static uint16_t s_pool[MOCK_POOL][MOCK_POOL_PX];
static int s_pool_n;
static void mock_img(int cx, int cy, int art, unsigned rgb, unsigned opacity)
{
    const int w = MOCK_ART[art].w, h = MOCK_ART[art].h;
    if (!opacity || s_pool_n >= MOCK_POOL || w * h > MOCK_POOL_PX) return;
    uint16_t *px = s_pool[s_pool_n++];
    const uint16_t ink = ht_rgb(rgb);
    for (int i = 0; i < w * h; i++) px[i] = ink;
    const ht_pro_bitmap_t b = {px, MOCK_ART[art].a, (uint16_t)w, (uint16_t)h, (uint32_t)s_pool_n, NULL};
    if (opacity >= 255) ht_pro_image(&S, cx - w / 2, cy - h / 2, &b);
    else ht_pro_image_faded(&S, cx - w / 2, cy - h / 2, &b, opacity);
}
static void mock_img_at(int x, int y, int art, unsigned rgb, unsigned opacity)
{
    mock_img(x + MOCK_ART[art].w / 2, y + MOCK_ART[art].h / 2, art, rgb, opacity);
}
static int mock_tri(uint32_t t, uint32_t period)   // 0..100, ph_overview.c's
{
    uint32_t p = t % period, half = period / 2;
    return (int)((p < half ? p : period - p) * 100 / half);
}
static unsigned mock_mix(unsigned a, unsigned b, unsigned k)   // k of 255 of a over b, per channel (0xRRGGBB)
{
    unsigned out = 0;
    for (int sh = 0; sh <= 16; sh += 8)
        out |= ((((a >> sh) & 255) * k + ((b >> sh) & 255) * (255 - k) + 127) / 255) << sh;
    return out;
}
// 0..100 of the tap's response at `ms`: up by TAP_PRESS_MS, then held until the send.
static int mock_response(int ms)
{
    if (ms <= 0) return 0;
    if (ms < TAP_PRESS_MS) return ms * 100 / TAP_PRESS_MS;
    return 100;
}

// A disc (the tray's and the fan's), d across (the press changes it): a bevelled rim (lighter on top) round dark glass, the glyph in
// ink; pressed, the engine's cover gradient (Home's card) and the glyph white. Dithered as Home's cards are, so they do not band.
static void mock_disc(int cx, int cy, int d, int glyph, bool pressed, unsigned c1, unsigned c2)
{
    const int r = d / 2;
    if (pressed) {
        pod_grad_aa_dither(&S, cx - r, cy - r, d, d, r, ht_rgb(ph_mix(0xFFFFFF, c1, 18)), ht_rgb(c2));
        pod_grad_aa_dither(&S, cx - r + 2, cy - r + 2, d - 4, d - 4, r - 2, ht_rgb(c1), ht_rgb(c2));
    } else {
        pod_grad_aa_dither(&S, cx - r, cy - r, d, d, r, ht_rgb(MOCK_RIM_TOP), ht_rgb(MOCK_RIM_BOTTOM));
        pod_grad_aa_dither(&S, cx - r + 2, cy - r + 2, d - 4, d - 4, r - 2, ht_rgb(MOCK_GLASS_TOP), ht_rgb(MOCK_GLASS_BOTTOM));
    }
    mock_img(cx, cy, glyph, pressed ? 0xFFFFFF : PH_INK, 255);
}
static void mock_label(int cx, int cy, const char *t)
{
    const int w = ht_pro_width(&ph_sb_22, t);
    ph_text(&S, cx - w / 2, cy, w + 2, &ph_sb_22, PH_INK, t);
}

// The room dimmed where it has something: one veil over the union of the runs drawn from `first` on, its bottom at most y_end. The
// ground around them is black already; a veil over the whole glass cost a tray's open frame 1356 host us against 90 for the room.
static void mock_dim(int first, int y_end)
{
    int x0 = POD_W, y0 = y_end, x1 = 0, y1 = 0;
    for (int i = first; i < S.count; i++) {
        const ht_rect_t b = ht_run_bounds(&S.runs[i]);
        if (b.w <= 0 || b.h <= 0) continue;
        if (b.x < x0) x0 = b.x;
        if (b.y < y0) y0 = b.y;
        if (b.x + b.w > x1) x1 = b.x + b.w;
        if (b.y + b.h > y1) y1 = b.y + b.h;
    }
    x0 = x0 < 0 ? 0 : x0, y0 = y0 < 0 ? 0 : y0, x1 = x1 > POD_W ? POD_W : x1, y1 = y1 > y_end ? y_end : y1;
    if (x1 > x0 && y1 > y0) pod_veil(&S, x0, y0, x1 - x0, y1 - y0, x1, true, 0, 1, 0, 0, 0, DIM_K);
}

// The tray: the room dimmed where it has something, then a solid warm near-black panel (anti-aliased top corners, its bottom ones past
// the glass) with a hairline of light along its top edge and corners, and the two discs with their halos; `press` the disc under the
// finger (-1 none), `k` 0..100 of its response. There is no blur: at 93 % a veil of the tray's colour read as this solid panel.
static void mock_tray(int press, int k, unsigned c1, unsigned c2)
{
    mock_dim(0, TRAY_Y + TRAY_R);   // the room above the tray and beside its corners
    ht_pro_rect_aa(&S, 0, TRAY_Y, POD_W, POD_W - TRAY_Y + TRAY_R, TRAY_R, ht_rgb(MOCK_TRAY));
    ht_pro_rect(&S, TRAY_R, TRAY_Y, POD_W - 2 * TRAY_R, 1, 0, ht_rgb(mock_mix(0xFFFFFF, MOCK_TRAY, 46)));
    ht_pro_rect(&S, TRAY_R, TRAY_Y + 1, POD_W - 2 * TRAY_R, 1, 0, ht_rgb(mock_mix(0xFFFFFF, MOCK_TRAY, 18)));
    mock_img_at(0, TRAY_Y, MA_RIM_L, 0xFFFFFF, 40);
    mock_img_at(POD_W - TRAY_R, TRAY_Y, MA_RIM_R, 0xFFFFFF, 40);
    for (int i = 0; i < 2; i++) {
        const int cx = POD_W / 2 + (i ? TRAY_DX : -TRAY_DX), on = press == i ? k : 0;
        mock_img(cx, TRAY_CY, MA_GLOW_TRAY, c1, (unsigned)(70 + on * 150 / 100));
        mock_disc(cx, TRAY_CY, TRAY_DISC - on * 10 / 100, MOCK_GLYPH[0][i], on > 0, c1, c2);
        if (on) mock_label(cx, TRAY_LABEL_CY, MOCK_LABEL[i]);
    }
}

// An orb's body, composed once per orb and press (ph_talk.c's spark() fills its art once the same way): the dark glass lit from inside
// in the engine's deep colour and its bright one (brighter pressed), light caught at its foot, a cool edge and a highlight on top,
// the glyph in ink (white pressed), flattened into one image whose alpha is the glass's edge. An orb is then two runs, its halo and
// this, and a breath re-rasters only those.
static const ht_pro_bitmap_t *mock_orb_body(int i, bool pressed, unsigned c1, unsigned c2)
{
    static uint16_t px[4][ORB_D * ORB_D];
    static ht_pro_bitmap_t bm[4];
    const int slot = i * 2 + pressed, glyph = MOCK_GLYPH[1][i], g = MOCK_ART[glyph].w, off = (ORB_D - g) / 2;
    if (bm[slot].pixels) return &bm[slot];
    const struct { int art; unsigned rgb, op; } layer[] = {
        {MA_ORB_DEEP, c2, 255}, {MA_ORB_CORE, c1, pressed ? 255 : 160}, {MA_ORB_RIM, mock_mix(0xFFFFFF, c1, 89), 220},
        {MA_ORB_TOP, 0x9A908A, 120}, {MA_ORB_SPEC, 0xFFFFFF, 52}};
    for (int y = 0; y < ORB_D; y++)
        for (int x = 0; x < ORB_D; x++) {
            unsigned rgb = MOCK_ORB_GLASS;
            for (unsigned l = 0; l < sizeof layer / sizeof layer[0]; l++)
                rgb = mock_mix(layer[l].rgb, rgb, MOCK_ART[layer[l].art].a[y * ORB_D + x] * layer[l].op / 255);
            if (x >= off && x < off + g && y >= off && y < off + g)
                rgb = mock_mix(pressed ? 0xFFFFFF : PH_INK, rgb, MOCK_ART[glyph].a[(y - off) * g + x - off]);
            px[slot][y * ORB_D + x] = ht_rgb(rgb);
        }
    bm[slot] = (ht_pro_bitmap_t){px[slot], MOCK_ART[MA_ORB_DISC].a, ORB_D, ORB_D, 200u + (unsigned)slot, NULL};
    return &bm[slot];
}

// Orb i at (cx, cy): its halo, breathing with `breath` 0..100, and its body. `k` 0..100 of a tap's response: the halo goes full, the
// body takes its pressed look, the label shows above it, and a ring ripples out from its edge.
static void mock_orb(int i, int cx, int cy, unsigned c1, unsigned c2, int breath, int k, int ripple_ms)
{
    mock_img(cx, cy, MA_GLOW_ORB, c1, (unsigned)(k ? 150 + k * 105 / 100 : 60 + breath * 70 / 100));
    ht_pro_image(&S, cx - ORB_D / 2, cy - ORB_D / 2, mock_orb_body(i, k > 0, c1, c2));
    if (k) mock_label(cx, cy - ORB_D / 2 - 34, MOCK_LABEL[i]);   // above it: a finger comes from below
    if (ripple_ms > 0 && ripple_ms < TAP_MS) {   // the ring leaves the edge, grows 44 px and fades into the black
        const int r16 = (ORB_D / 2 + 6) * 16 + ripple_ms * 44 * 16 / TAP_MS, fade = 100 - ripple_ms * 100 / TAP_MS;
        pod_arc(&S, cx * 16, cy * 16, r16, 3 * 16, 90, 180, ht_rgb(ph_mix(ph_mix(0xFFFFFF, c1, 30), PH_AGENT_BG, (unsigned)fade)));
    }
}

// Where the frame's pet stands: (cx, head) its top's middle and (cx, cy) its middle; the room's own numbers (ph_agent.c), the recap's from
// its bubble (ph_recap.c: x 60, 600 wide; the who row 18 px under it, the 150 px pet 10 px above the row).
typedef struct { int cx, cy, head, x, y, side; bool small; } mock_pet_t;
static mock_pet_t mock_pet(const pod_agent_t *a)
{
    if (s_mock_screen == 'c') {
        for (int i = 0; i < S.count; i++)
            if (S.runs[i].x == 60 && S.runs[i].w == 600) {
                const int y = S.runs[i].y + S.runs[i].pro_height + 18 - 10;
                return (mock_pet_t){16 + 75, y + 75, y + 30, 16, y, 150, true};
            }
    }
    const int cx = s_mock_screen == 'w' ? 380 : 360, foot = 566;
    const pod_scene_t scene = s_mock_screen == 'w' ? ph_work_scene(a) : POD_SCENE_REST;
    const int h = pod_pet_ink_h(a->engine, scene, 260, 16);
    return (mock_pet_t){cx, foot - h / 2, foot - h, 0, 0, 0, false};
}

// The fan: the two asks take the thought bubble's place on an arc above the pet's head, each trailing the bubble's two dots back
// to it; the room dims and the pet is drawn again over it, lit. The room and the working room are drawn again without their bubble,
// their name and status line (as ph_room words it) in dimmed colours and the band veiled; the recap keeps its text, dimmed, and its small pet's two asks sit
// beside it in the who row, in the name's place. `press` the disc under the finger: it grows, wears the engine's gradient and shows its label.
static void mock_fan(int press, int k, unsigned c1, unsigned c2, uint32_t now)
{
    const pod_agent_t *a = pod_model_find(&M, "site");
    const mock_pet_t p = mock_pet(a);
    if (!p.small) {   // drawn again in their dimmed colours: no veil
        ht_scene_clear(&S, ht_rgb(PH_AGENT_BG));
        F.hit_count = 0;
        const bool band = ph_band_count(&N, &M, NULL) > 0;
        char name[HT_TEXT_BYTES];
        ph_fit(name, sizeof name, a->name, &ph_sb_26, 640);   // ph_title's cut
        int w = ht_pro_width(&ph_sb_26, name);
        ph_text(&S, (POD_W - w) / 2, band ? PH_NAME_CY_BAND : PH_NAME_CY, w + 2, &ph_sb_26, ph_mix(PH_ROOM_INK, PH_AGENT_BG, DIM_PCT), name);
        if (s_mock_screen == 'w') {
            char t[12], line[POD_VERB_BYTES + 24];
            pod_fmt_elapsed(t, sizeof t, pod_agent_secs(a, now));
            snprintf(line, sizeof line, "%s\xe2\x80\xa6 %s", a->verb, t);
            w = ht_pro_width(&ph_sb_34, line);
            ph_text(&S, (POD_W - w) / 2, 636, w + 2, &ph_sb_34, ph_mix(PH_ROOM_GREEN, PH_AGENT_BG, DIM_PCT), line);   // ph_agent.c STATUS_CY
        }
        if (band) {
            const int first = S.count;
            ph_band(&F, &N, &M);
            mock_dim(first, PH_BAND_H);
        }
    } else {
        ht_pro_rect(&S, 160, p.y, POD_W - 160, p.side, 0, ht_rgb(PH_AGENT_BG));   // the asks take the name's place (ph_recap.c NAME_X)
        mock_dim(0, POD_W);
    }
    if (p.small) pod_pet_draw_flat(&S, p.x, p.y, p.side, a->engine, POD_SCENE_RELAX, now, 0, PH_AGENT_BG, 8);
    else ph_room_pet(&S, &M, a, s_mock_screen == 'w' ? ph_work_scene(a) : POD_SCENE_REST, p.cx, 566, now, 0);
    for (int i = 0; i < 2; i++) {
        // Above the room's pet on an arc, FAN_DEG either side of straight up, its dots trailing back to the head; beside the recap's
        // small pet, in its who row in the name's place (no dots: at that scale they are as big as its head).
        const double t = (i ? FAN_DEG : -FAN_DEG) * 3.14159265358979 / 180;
        const int cx = p.small ? p.cx + 150 + i * 150 : p.cx + (int)(FAN_R * sin(t)), cy = p.small ? p.cy - 4 : p.cy - (int)(FAN_R * cos(t));
        const int on = press == i ? k : 0;
        if (!p.small) {   // the big dot 30 px off the disc's edge toward the head, the small one 45 % of the way back to it
            const int hx = p.cx + (int)(50 * sin(t)), hy = p.head - 10, gap = FAN_DISC / 2 + 30;
            const double len = sqrt((double)(cx - hx) * (cx - hx) + (double)(cy - hy) * (cy - hy));
            const int bx = cx - (int)((cx - hx) * gap / len), by = cy - (int)((cy - hy) * gap / len);
            ph_thought_dots(&S, bx, by, hx + (bx - hx) * 45 / 100, hy + (by - hy) * 45 / 100);
        }
        mock_img(cx, cy, MA_GLOW_FAN, c1, (unsigned)(80 + on * 150 / 100));
        mock_disc(cx, cy, FAN_DISC + on * 12 / 100, MOCK_GLYPH[2][i], on > 0, c1, c2);
        if (on) mock_label(cx, p.small ? cy + FAN_DISC / 2 + 34 : cy - FAN_DISC / 2 - 34, MOCK_LABEL[i]);   // the recap's text is above
    }
}

// The idea's asks over the frame pod_render drew (the sent state replaces it with Talk's sending screen).
static void mock_draw(uint32_t now)
{
    s_pool_n = 0;
    if (s_mock == 'n') return;
    const pod_agent_t *a = pod_model_find(&M, "site");
    unsigned c1, c2;
    ph_engine_tint(a->engine, &c1, &c2);
    if (s_mock_state == 's') {   // sent: what a voice reply shows once it leaves, the pet posting it (Talk's SEND scene)
        ht_scene_clear(&S, ht_rgb(PH_AGENT_BG));
        F.hit_count = 0;
        ph_talk_scene(&F, a->engine, a->name, true, T0, now);
        return;
    }
    const int tap = s_mock_state == 'k' ? s_mock_tap : -1, k = s_mock_state == 'p' ? 100 : mock_response(tap);
    const int press = s_mock_state == 'p' || (s_mock_state == 'k' && tap > 0) ? 0 : -1;
    if (s_mock == 't' && (s_mock_state || tap >= 0)) mock_tray(press, k, c1, c2);
    else if (s_mock == 'f' && (s_mock_state || tap >= 0)) mock_fan(press, k, c1, c2, now);
    else if (s_mock == 'o') {
        const int breath = mock_tri(now, BREATH_MS);
        for (int i = 0; i < 2; i++)
            mock_orb(i, i ? POD_W - ORB_X : ORB_X, ORB_CY, c1, c2, breath, press == i ? k : 0, press == i ? tap : -1);
    }
}
#endif


static bool write_ppm(const char *path, const uint16_t *px)
{
    FILE *f = fopen(path, "wb");
    if (!f) { perror(path); return false; }
    fprintf(f, "P6\n720 720\n255\n");
    for (int i = 0; i < 720 * 720; i++) {
        unsigned v = px[i];
        unsigned char rgb[3] = {(unsigned char)((v >> 11) * 255 / 31), (unsigned char)(((v >> 5) & 63) * 255 / 63),
                                (unsigned char)((v & 31) * 255 / 31)};
        fwrite(rgb, 1, 3, f);
    }
    fclose(f);
    return true;
}

int main(int argc, char **argv)
{
    const char *spec = NULL;
    for (int i = 1; i + 1 < argc; i++)
        if (!strcmp(argv[i], "--spec")) { spec = argv[i + 1]; memmove(argv + i, argv + i + 2, (size_t)(argc - i - 2) * sizeof *argv); argc -= 2; break; }
    for (int i = 1; i + 1 < argc; i++)   // --skin <name>: accepted and ignored (Pets is the only interface)
        if (!strcmp(argv[i], "--skin")) { memmove(argv + i, argv + i + 2, (size_t)(argc - i - 2) * sizeof *argv); argc -= 2; break; }
    bool notice = false, notice_bad = false;
    const char *notice_text = "Didn't catch that";
    int ota_pct = -1;   // ota:<pct> | ota:restart (the update screen, the mockup's 0.1.2 -> 0.1.3); restart is -2
    // rest | rest:nosync | rest:0 | rest:linkdown: the rest screen (#5465, #5553), over the demo (fw, ota, be,
    // web and cur work), the wall at 10:42 UTC on Wed 9 Dec; nosync: before the clock frame; 0: nobody working.
    // rest:need, rest:need:aside: a Needs you card in its place (rest_need_screen).
    bool rest = false;
    if (argc == 2 && !strcmp(argv[1], "--pet-screens")) { pet_screens(); return 0; }
    if (argc < 3) { fprintf(stderr, "usage: pod_render [--spec out.json] <screen> <out.ppm> [now_ms] | --pet-screens\n"); return 2; }
    const char *screen = argv[1];
    static char plain[96];   // <screen>:xmas: the screen, drawn in season
    const size_t len = strlen(screen);
    const bool xmas = len > 5 && len < sizeof plain && !strcmp(screen + len - 5, ":xmas");
    if (xmas && strncmp(screen, "pet:", 4)) { memcpy(plain, screen, len - 5); plain[len - 5] = 0; screen = plain; }
    if (!strcmp(screen, "talk:listen")) screen = "talk:fw";          // Talk, listening / sending (talk:<id>[:send] for any agent)
    else if (!strcmp(screen, "talk:send")) screen = "talk:fw:send";
    bool timing = !strncmp(screen, "time:", 5);   // time:<screen>: rasterise the screen 50 times, print the mean us per full frame
    if (timing) screen += 5;
    uint32_t now = argc > 3 ? (uint32_t)strtoul(argv[3], NULL, 10) : T0;
    const bool toast = strstr(screen, "toast") != NULL;   // <agent|recap>:<id>:toast[@<ms after it showed>], the notice toast over that room (shown at T0)
    if (toast && strchr(screen, '@')) now = T0 + (uint32_t)atoi(strchr(screen, '@') + 1);
    if (!strncmp(screen, "pet:", 4)) {
        if (!pet_screen(screen)) { fprintf(stderr, "unknown screen: %s\n", screen); return 2; }
        static uint16_t pet_px[720 * 720];
        ht_raster(&S, (ht_rect_t){0, 0, 720, 720}, pet_px);
        return write_ppm(argv[2], pet_px) ? 0 : 1;
    }
    pod_pet_season(xmas);
    demo();
    bool banner = strstr(screen, "banner") != NULL, bell = banner || toast || strstr(screen, "bell") != NULL || !strncmp(screen, "tabs:notices", 12), inbox = !strncmp(screen, "inbox", 5);
    if ((!strncmp(screen, "agent:", 6) || !strncmp(screen, "recap:", 6) || !strncmp(screen, "talk:", 5) || !strncmp(screen, "inbox", 5)))
        console_fixture(screen);   // only the screens that read it: the older Pets goldens keep their model
    if ((bell || inbox) && !strstr(screen, "quiet")) {   // unread entries, oldest first (the newest ends on top); "be" is the one the banner shows
        pod_model_unread_add(&M, "cur", "api-client", "Bumped the SDK and regenerated the client. Nothing else changed.", 41, T0 - 3600000u);
        pod_model_unread_add(&M, "vault", "obsidian-vault", "Added two more poems to Poems and Themes.md", 12, T0 - 720000u);
        pod_model_unread_add(&M, "ota", "dial-ota", "Built and flashed the dial with the new face. The OTA channel is untouched.", 301, T0 - 180000u);
        pod_model_unread_add(&M, "be", "backend", "Fixed the cable resync. Tests pass on the host and the device, and the frame time is back under 45 ms.", 134, T0 - 2000u);
    }
    if (inbox && strstr(screen, "viet")) {   // Vietnamese texts on the rows
        snprintf(((pod_unread_t *)pod_model_unread_find(&M, "be"))->text, POD_UNREAD_TEXT, "Đã sửa lỗi đồng bộ cáp. Mọi bài kiểm thử đều xanh trên máy chủ và thiết bị.");
        snprintf(((pod_unread_t *)pod_model_unread_find(&M, "ota"))->text, POD_UNREAD_TEXT, "Đã nạp mặt mới cho núm xoay, kênh cập nhật không đổi và mọi thứ vẫn chạy ổn định như trước đó.");
    }
    if (strstr(screen, "need")) needs_fixture();   // only the screens that read it: the older goldens keep needs off
    if (!strncmp(screen, "need:", 5)) {
        if (!need_screen(screen)) { fprintf(stderr, "unknown screen: %s\n", screen); return 2; }
    } else if (!strcmp(screen, "tabs:switch") || !strcmp(screen, "tabs:notices:switch") || !strncmp(screen, "apps", 4) || !strcmp(screen, "agent:chatgpt:seeit")) {   // before the tabs and agent branches
        apps_fixture(screen);
        if (!strcmp(screen, "tabs:notices:switch")) pod_nav_act(&N, &M, POD_A_SCROLL, POD_HOME_NOTICES, T0);
        if (!strncmp(screen, "agent:", 6)) {   // the tap on that room: the glue's notice line (pod_glue.c talk_fire)
            notice = true;
            notice_text = pod_host_see_it("codex");
        }
    } else if (inbox) {
        pod_nav_act(&N, &M, POD_A_INBOX, 0, T0);
    } else if (!strcmp(screen, "tabs:notices") || !strcmp(screen, "tabs:notices:needs")) {   // Home on the Notices card (the entries are added above; the asking agent, or the rows, count too)
        pod_nav_act(&N, &M, POD_A_SCROLL, POD_HOME_NOTICES, T0);
    } else if (!strncmp(screen, "tabs:working", 12)) {   // Home on the Working card (fw, be, web, cur work: three pets on page 0); :codex has be, web (Muse), site (Codex) work
        if (strstr(screen, ":codex")) {
            static const char *const off[] = {"fw", "ota", "cur"};
            for (int i = 0; i < 3; i++) pod_model_turn(&M, off[i], "done", NULL, 0, T0);
            pod_model_turn(&M, "site", "activity", "Building the landing page", 20, T0);
        }
        pod_nav_act(&N, &M, POD_A_SCROLL, POD_HOME_WORKING, T0);
    } else if (!strcmp(screen, "tabs:9")) more_tabs(3);   // nine tabs: more than one page
    else if (!strcmp(screen, "tabs:seven") || !strcmp(screen, "tabs:single")) cover_tabs(!strcmp(screen, "tabs:seven"));
    else if (!strcmp(screen, "tabs:none")) { static const char *const *no_ids[1]; static const uint8_t no_n[1]; pod_model_swarms(&M, NULL, no_ids, no_n, 0, "", NULL, 0); pod_model_question_close(&M, "cli"); for (unsigned i = 0; i < sizeof AGENTS / sizeof AGENTS[0]; i++) pod_model_turn(&M, AGENTS[i].id, "done", NULL, 0, T0); }   // the first screen: no tabs, nobody working (else the Working card)
    else if (!strcmp(screen, "tabs:long")) snprintf(M.tabs[0].name, CABLE_NAME_MAX, "%.*s", CABLE_NAME_MAX - 1, "marketing-site-redesign-with-a-long-name");   // Home: a name as long as the model keeps one
    else if (!strcmp(screen, "tabs:needs")) {}   // Home on tab 0 with the Needs you rows (the band), not tabs:<n>
    else if (!strncmp(screen, "tabs", 4)) {   // tabs, or tabs:<n>: Home on tab n
        if (screen[4] == ':' && !strcmp(screen + 5, "mock")) mock_tabs();
        else if (screen[4] == ':') {
            const char *plus = strchr(screen, '+');   // tabs:<rows>+<n>: n more tabs
            if (plus) more_tabs(atoi(plus + 1));
            pod_nav_act(&N, &M, POD_A_SCROLL, atoi(screen + 5), T0);   // the tab
        }
    } else if (!strncmp(screen, "agent:", 6) || !strncmp(screen, "recap:", 6) || !strncmp(screen, "talk:", 5)) {
        char idbuf[32];
        snprintf(idbuf, sizeof idbuf, "%s", strchr(screen, ':') + 1);
        char *suffix = strchr(idbuf, ':');   // talk:<id>:send (the sending state, started 1 s after the talk) | agent:<id>:notice | agent:<id>:updated | agent:<id>:failed
        if (suffix) *suffix++ = 0;
        if (suffix) {   // <suffix>:need: that screen with the Needs you rows (read above), its suffix matched without it
            const size_t n = strlen(suffix);
            if (n > 5 && !strcmp(suffix + n - 5, ":need")) suffix[n - 5] = 0;
        }
        const char *id = idbuf;
        if (!open_agent(id)) { fprintf(stderr, "no such agent: %s\n", id); return 2; }
        if (screen[0] == 'a' && N.stack[N.depth - 1].view != POD_V_AGENT) pod_nav_act(&N, &M, POD_A_RECAP, 0, T0);
        if (screen[0] == 'r' && N.stack[N.depth - 1].view != POD_V_RECAP) pod_nav_act(&N, &M, POD_A_RECAP, 0, T0);
        if (screen[0] == 't') pod_nav_act(&N, &M, POD_A_TALK, 0, T0);
        if (screen[0] == 't' && suffix && !strcmp(suffix, "send")) pod_nav_act(&N, &M, POD_A_TALK, 0, T0 + 1000);
        if (suffix && !strncmp(suffix, "unread", 6)) {   // the Pets room: an unread FINISHED entry (unread) or FAILED one (unreadfail), added after the open that would read it
            const pod_agent_t *ua = pod_model_find(&M, id);
            pod_model_unread_add(&M, id, ua ? ua->name : id, ua && ua->recap_lines ? ua->recap : "Fixed the checkout test. Nothing else changed.", 41, T0 - 2000u);
            if (!strcmp(suffix, "unreadfail")) ((pod_unread_t *)pod_model_unread_find(&M, id))->kind = POD_UNREAD_FAILED;
        }
        if (suffix && (!strcmp(suffix, "long") || !strcmp(suffix, "long:mid") || !strcmp(suffix, "long:end"))) pod_model_recap(&M, id, "I went through the whole checkout flow and fixed the failing test first, then tidied the fixtures, renamed two helpers, rewrote the retry loop so it backs off properly, added a regression test for the double charge, updated the docs and the changelog, and re-ran the full suite twice to be sure nothing else moved. Everything is green now and the branch is ready for review whenever you are.", false);
        if (suffix && !strcmp(suffix, "ask")) pod_model_question(&M, id, "Run the migration on the dev database now?");   // agent:<id>:ask, any agent asking (fw is Claude, web is Muse; cli asks already)
        if (suffix && !strcmp(suffix, "builder")) ((pod_agent_t *)pod_model_find(&M, id))->work_alt = true;   // agent:<id>:builder: the turn plays Claude's builder (WORK_ALT)
        if (suffix && !strcmp(suffix, "short")) pod_model_recap(&M, id, "All green.", false);
        if (suffix && !strcmp(suffix, "medium")) pod_model_recap(&M, id, "Fixed the checkout test and tidied the fixtures. I also renamed two helpers.", false);
        if (suffix && !strcmp(suffix, "viet")) pod_model_recap(&M, id, "Tôi đã sửa lỗi thanh toán ở bước cuối, chỉnh lại vòng lặp thử lại và thêm kiểm thử cho trường hợp trụ hai lần. Tệp chính nằm ở /Users/duynguyen/go/src/github.com/autonomous-ai/autonomous-harness/devices/harness-pro/firmware/main/pod/home/ph_recap.c. Mọi thứ đều xanh, nhánh này sẵn sàng để xem lại khi bạn rảnh. Cứ gọi tôi nếu cần thêm gì nữa.", false);
        if (suffix && !strcmp(suffix, "long:mid")) N.stack[N.depth - 1].scroll = 115;   // px, mid-way: both fades
        if (suffix && (!strcmp(suffix, "long:end") || !strcmp(suffix, "scroll"))) N.stack[N.depth - 1].scroll = INT16_MAX;   // the view clamps to the end
        if (suffix && !strcmp(suffix, "notice")) notice = true;
        if (suffix && (!strcmp(suffix, "updated") || !strcmp(suffix, "failed"))) {   // agent:<id>:updated|failed, the OTA pills
            notice = true;
            notice_bad = !strcmp(suffix, "failed");
            notice_text = notice_bad ? "Update failed \xc2\xb7 trying again later" : "Updated to 0.1.3";
        }
    } else if (!strncmp(screen, "rest:need", 9)) {
        if (!rest_need_screen(screen)) { fprintf(stderr, "unknown screen: %s\n", screen); return 2; }
    } else if (!strcmp(screen, "rest") || !strncmp(screen, "rest:", 5)) {
        rest = true;
        if (strcmp(screen, "rest:nosync")) pod_model_wall(&M, 1796812920u, 0, 0);
        if (!strcmp(screen, "rest:0"))
            for (unsigned i = 0; i < sizeof AGENTS / sizeof AGENTS[0]; i++) pod_model_turn(&M, AGENTS[i].id, "done", NULL, 0, T0);
    } else if (!strncmp(screen, "ota:", 4)) {
        ota_pct = !strcmp(screen + 4, "restart") ? -2 : atoi(screen + 4);
    } else if (!strncmp(screen, "notice:", 7)) {   // the Tabs screen with the glue's pill: notice:updated | notice:failed | notice:queued
        notice = true;
        notice_bad = !strcmp(screen + 7, "failed");
        notice_text = !strcmp(screen + 7, "updated")  ? "Updated to 0.1.3"
                      : !strcmp(screen + 7, "queued") ? "Queued for firmware-pro."   // the daemon's toast (#5364)
                                                      : "Update failed \xc2\xb7 trying again later";
#ifdef PH_MOCKUP
    } else if (!strncmp(screen, "mock:", 5)) {
        if (!mock_setup(screen)) { fprintf(stderr, "unknown screen: %s\n", screen); return 2; }
#endif
    } else {
        fprintf(stderr, "unknown screen: %s\n", screen);
        return 2;
    }
    ht_scene_clear(&S, ht_rgb(0xffffffu));
    F.scene = &S;
    if (strstr(screen, "linkdown")) pod_model_link(&M, false);   // e.g. tabs:linkdown
    F.banner = banner;
    F.mic_level = strstr(screen, "quiet") ? 0 : 3;
    if (rest) {
        ph_view_rest(&F, &M, now);
    } else if (ota_pct != -1) {
        ph_view_ota(&F, "0.1.1", "0.1.2", ota_pct < 0 ? 100 : ota_pct, ota_pct == -2);
    } else {
        pod_render(&F, &N, &M, now);
    }
    overlay(banner, toast, now);   // the glue draws it after pod_render, and only while the entry is unread (pod_glue.c)
#ifdef PH_MOCKUP
    if (s_mock) mock_draw(now);
#endif
    if (notice) {   // the glue's pill (pod_glue.c pod_ui_render), repeated here: this tool does not link the glue
        const char *text = notice_text;
        const ht_pro_font_t *font = &ht_pro_24;
        int w = ht_pro_width(font, text);
        if (w > 600) w = 600;
        int pw = w + 40, ny = POD_TRANSPORT_Y - 8 - 40;
        const uint16_t bg = ht_rgb(notice_bad ? 0xb3261e : 0x111111);
        ht_pro_rect(&S, (POD_W - pw) / 2, ny, pw, 40, 20, bg);
        ht_pro_text(&S, (POD_W - w) / 2, ny + 7, w, font, ht_rgb(0xffffff), text);
    }
    if (spec) write_spec(spec, screen);
    static uint16_t px[720 * 720];
    ht_rect_t all = {0, 0, 720, 720};
    if (timing) {
        enum { REPS = 50 };
        struct timespec a, b;
        double build = 0, raster = 0;
        for (int i = 0; i < REPS; i++) {
            clock_gettime(CLOCK_MONOTONIC, &a);
            ht_scene_clear(&S, ht_rgb(0xffffffu));
            pod_render(&F, &N, &M, now);
            overlay(banner, toast, now);   // the glue draws it after pod_render: time it too
#ifdef PH_MOCKUP
            if (s_mock) mock_draw(now);   // the mockup's asks are part of the frame they cost
#endif
            clock_gettime(CLOCK_MONOTONIC, &b);
            build += (double)(b.tv_sec - a.tv_sec) * 1e6 + (double)(b.tv_nsec - a.tv_nsec) / 1e3;
            clock_gettime(CLOCK_MONOTONIC, &a);
            ht_raster(&S, all, px);
            clock_gettime(CLOCK_MONOTONIC, &b);
            raster += (double)(b.tv_sec - a.tv_sec) * 1e6 + (double)(b.tv_nsec - a.tv_nsec) / 1e3;
        }
        // The device rasterises in 24-row strips (pro_frame.c): the number the Pets perf check (test_ph_perf.sh) compares.
        double strips = 1e30;
        for (int rep = 0; rep < REPS; rep++) {
            clock_gettime(CLOCK_MONOTONIC, &a);
            for (int y = 0; y < 720; y += 24) { ht_rect_t st = {0, (int16_t)y, 720, 24}; ht_raster(&S, st, px); }
            clock_gettime(CLOCK_MONOTONIC, &b);
            double us = (double)(b.tv_sec - a.tv_sec) * 1e6 + (double)(b.tv_nsec - a.tv_nsec) / 1e3;
            if (us < strips) strips = us;
        }
        printf("%s: %d runs; mean per full frame over %d: %.0f us rasterise, %.0f us build the scene; strips24 best %.0f us\n", screen, S.count, REPS,
               raster / REPS, build / REPS, strips);
        return 0;
    }
    ht_raster(&S, all, px);
    if (!write_ppm(argv[2], px)) return 1;
    printf("%s: %d runs, %d hits\n", screen, S.count, F.hit_count);
    return 0;
}
