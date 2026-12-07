// Renders Harness Max M1's screens to a PPM, for the golden (test/golden.sh). The scene is what the device draws: a
// fixed fixture fed through main/app/max_feed.c's callbacks, its screen drawn by main/app/max_view.c.
//   max_render <unlinked|empty|page1|page2> <out.ppm>
//     unlinked: Not connected; empty: linked with the Orca row and no agents; page1, page2: the Overview's two pages
#include <stdio.h>
#include <string.h>

#include "max_feed.h"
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

int main(int argc, char **argv)
{
    if (argc != 3) {
        fprintf(stderr, "usage: max_render <unlinked|empty|page1|page2> <out.ppm>\n");
        return 2;
    }
    const char *name = argv[1];
    const bool unlinked = !strcmp(name, "unlinked"), empty = !strcmp(name, "empty");
    const bool page1 = !strcmp(name, "page1"), page2 = !strcmp(name, "page2");
    if (!unlinked && !empty && !page1 && !page2) {
        fprintf(stderr, "max_render: unknown screen %s\n", name);
        return 2;
    }
    max_feed_init(&f, &m);
    if (!unlinked) {
        max_feed_link(&f, true);
        apps();
        if (empty) max_feed_agents(&f, NULL, 0, true, true, NOW);
        else agents();
    }
    if (page2 && !max_feed_turn_page(&f, +1)) {
        fprintf(stderr, "max_render: no second page\n");
        return 1;
    }
    max_feed_screen(&f, &screen);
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
