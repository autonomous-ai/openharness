// Renders Harness Max's screens to a PPM, for the golden (test/golden.sh). The scene is what the device draws: a fixed
// fixture fed through main/app/max_feed.c's callbacks and main/app/max_talk.c's rules, its screen drawn by
// main/app/max_view.c.
//   max_render <screen> <out.ppm>
//     unlinked: Not connected; empty: linked with the Orca row and no agents; page1, page2: the Overview's two pages;
//     page-working, page-done, page-needs: auth-refactor's, flaky-e2e's and fix-login's pages;
//     talk-listening, talk-sending: Talk from auth-refactor's page, 7 s in, before and after the send tap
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

// The Orca row the daemon sends while its window is shown.
static void apps(void)
{
    cable_app_t row = {.count = 6};
    strcpy(row.id, "orca");
    strcpy(row.name, "Orca");
    max_feed_apps(&f, &row, 1, "orca");
}

// Six agents, fed in the daemon's order: two asking, one working, one done, one failed, one resting.
static void agents(void)
{
    static const pro_agent_row_t rows[] = {
        {.id = "fix-login", .name = "fix-login", .engine = "claude"},
        {.id = "rate-limiter", .name = "rate-limiter", .engine = "codex"},
        {.id = "auth-refactor", .name = "auth-refactor", .engine = "claude"},
        {.id = "flaky-e2e", .name = "flaky-e2e", .engine = "claude"},
        {.id = "migrate-db", .name = "migrate-db", .engine = "codex"},
        {.id = "docs-pass", .name = "docs-pass", .engine = "claude"},
    };
    max_feed_agents(&f, rows, 6, true, true, NOW - 300000);
    max_feed_question(&f, "fix-login", "q1", "Keep the Safari 15 cookie fallback, or delete it?");
    max_feed_question(&f, "rate-limiter", "q2", "Limit by user or by IP?");
    max_feed_turn(&f, "auth-refactor", "started", "", 0, NOW - 222000);
    max_feed_turn(&f, "auth-refactor", "verb", "Editing", -1, NOW - 222000);
    max_feed_turn(&f, "auth-refactor", "activity", "session.ts", -1, NOW - 222000);
    max_feed_turn(&f, "flaky-e2e", "started", "", 0, NOW - 120000);
    max_feed_summary(&f, "flaky-e2e", "", "Fixed the flaky login test.", "", false, NOW - 120000);
    max_feed_turn(&f, "migrate-db", "started", "", 0, NOW - 300000);
    max_feed_summary(&f, "migrate-db", "", "Migration stopped at step 3.", "", true, NOW - 300000);
    max_feed_turn(&f, "migrate-db", "error", "", 0, NOW - 300000);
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
        {"talk-listening", "auth-refactor"}, {"talk-sending", "auth-refactor"},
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
    max_feed_init(&f, &m);
    if (!unlinked) {
        max_feed_link(&f, true);
        apps();
        if (empty) max_feed_agents(&f, NULL, 0, true, true, NOW);
        else agents();
    }
    if (!strcmp(name, "page-working")) {
        max_feed_turn(&f, "auth-refactor", "step", "Read session.ts", -1, NOW - 222000);
        max_feed_turn(&f, "auth-refactor", "step", "Ran 14 tests", -1, NOW - 222000);
        max_feed_turn(&f, "auth-refactor", "step", "Edited token.ts", -1, NOW - 222000);
    }
    if (!strcmp(name, "page2") && !max_feed_turn_page(&f, +1)) {
        fprintf(stderr, "max_render: no second page\n");
        return 1;
    }
    if (page && !max_feed_open(&f, page)) {
        fprintf(stderr, "max_render: no page for %s\n", page);
        return 1;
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
    max_feed_screen(&f, &screen);
    if (page && screen.kind != (talking ? MAX_SCREEN_TALK : MAX_SCREEN_AGENT)) {
        fprintf(stderr, "max_render: %s is not on the glass\n", name);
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
