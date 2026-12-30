// What the Pro draws, whatever the model holds: every page fits its runs, its hits and the glass. The light shows no words in
// any state; Live's tiles keep their names, times and touches inside themselves in each size; a closer look's words end before
// its edge. The pictures themselves are golden.sh's.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_model.h"
#include "pod/pod_nav.h"
#include "pod/pod_view.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)
enum { K_TEXT = 1, NOW = 100000 };

static pod_model_t M;
static pod_nav_t N;
static ht_scene_t S;
static pod_out_frame_t F = {.scene = &S};
static struct pod_chief *const C = &M.chief;

static void render(uint32_t now)
{
    ht_scene_clear(&S, 0);
    ph_render(&F, &N, &M, now);
    CHECK(S.count <= HT_RUNS && F.hit_count <= sizeof F.hits / sizeof F.hits[0]);
    for (int i = 0; i < F.hit_count; i++) {
        const pod_hit_t *h = &F.hits[i];
        CHECK(h->w > 0 && h->h > 0 && h->x >= 0 && h->y >= 0 && h->x + h->w <= POD_W && h->y + h->h <= POD_W);
    }
}
static int texts(void)
{
    int n = 0;
    for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == K_TEXT;
    return n;
}
static bool drawn(const char *t)
{
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, t)) return true;
    return false;
}
static void fresh(void)
{
    pod_model_reset(&M);
    memset(&N, 0, sizeof N);
    N.screen = POD_LIGHT;
    pod_model_link(&M, true);
}

// Chief's light in every state it has, at every moment of its movement: no word on it, and the whole middle for a finger. The two
// screens beside it have nothing of his.
static void the_light_has_no_words(void)
{
    static const pod_screen_t screens[] = {POD_LIGHT, POD_DECISIONS, POD_LIVE};
    for (int state = 0; state < 128; state++) {
        for (int k = 0; k < 9; k++) {
            fresh();
            N.screen = screens[k % 3];
            C->ready = !(state & 1); C->quiet = state & 2; C->recording = state & 4; C->thinking = state & 8; C->speaking = state & 16;
            C->sent_at = state & 32 ? NOW - 300 : 0;
            C->refused_at = state & 64 ? NOW - 100 : 0;
            C->talk = k / 3 == 1; C->hushed = k / 3 == 2; C->over_at = k == 3 ? NOW - 200 : 0; C->turn_at = NOW - 700 * (unsigned)state;
            F.mic_level = state % 101; F.speech_level = state % 101;
            for (uint32_t t = 0; t < 2000; t += 331) {
                render(NOW + t);
                CHECK(texts() == (N.screen == POD_DECISIONS));   // its title: no list has come, so nobody says that nothing waits
                int lights = 0;
                for (int i = 0; i < F.hit_count; i++) lights += F.hits[i].action == POD_A_CHIEF;
                CHECK(lights == (N.screen == POD_LIGHT && (C->ready || C->speaking)));
                if (N.screen == POD_LIGHT) CHECK(F.hit_count == lights);
            }
        }
    }
}

// The light as it is painted: the mean of its lit pixels, 0..255 a channel.
typedef struct { int r, g, b; } tone_t;
static tone_t painted(uint32_t now)
{
    render(now);
    ph_light_paint();
    const ht_pro_bitmap_t *image = NULL;
    for (int i = 0; i < S.count; i++) if (S.runs[i].bitmap.pixels) image = &S.runs[i].bitmap;
    CHECK(image);
    long r = 0, g = 0, b = 0, n = 0;
    for (int i = 0; i < image->width * image->height; i++) {
        const unsigned p = image->pixels[i], pr = (p >> 11) << 3, pg = (p >> 5 & 63) << 2, pb = (p & 31) << 3;
        if (pr + pg + pb < 90) continue;
        r += pr; g += pg; b += pb; n++;
    }
    CHECK(n > 1000);
    return (tone_t){(int)(r / n), (int)(g / n), (int)(b / n)};
}
static bool orange(tone_t t) { return t.r > t.g + 20 && t.g > t.b; }
static bool violet(tone_t t) { return t.b > t.r + 20 && t.r > t.g + 10; }
static bool blue(tone_t t) { return t.b > t.g && t.g > t.r + 10; }
static tone_t settled(uint32_t from) { tone_t t = {0}; for (int k = 0; k < 60; k++) t = painted(from + (uint32_t)k * 33); return t; }

// Whose turn it is, by the colour alone: orange they speak, violet Chief thinks, blue he speaks.
static void the_light_says_whose_turn_it_is(void)
{
    fresh();
    C->ready = C->talk = true;
    uint32_t t = NOW;
    CHECK(blue(settled(t)));
    C->recording = true; C->heard_at = t; F.mic_level = 40;
    CHECK(orange(settled(t += 2000)));
    C->recording = false; C->thinking = true; F.mic_level = 0;
    CHECK(violet(settled(t += 2000)));
    C->thinking = false; C->speaking = true; F.speech_level = 40;
    CHECK(blue(settled(t += 2000)));
    C->speaking = false; F.speech_level = 0; C->sent_at = t += 2000;
    const tone_t sent = painted(t + 200);
    CHECK(sent.g > sent.r && sent.g > sent.b);
}

// A breath between two words is still theirs: the glint runs, and the light stays orange until the recording is over.
static void a_pause_is_not_chiefs_turn(void)
{
    fresh();
    C->ready = C->talk = C->recording = true;
    C->heard_at = NOW;
    F.mic_level = 40;
    uint32_t t = NOW;
    CHECK(orange(settled(t)));
    t += 2000;
    for (int k = 0; k < 90; k++, t += 33) {
        C->hushed = k / 15 % 2;   // words, half a second without one, words
        F.mic_level = C->hushed ? 0 : 40;
        CHECK(orange(painted(t)));
    }
    C->recording = C->hushed = false;
    C->thinking = true;
    CHECK(violet(settled(t)));
}

// Their twenty seconds run out: it sinks, but in their own colour. An open microphone never looks like Chief's turn, nor like one
// that is shut.
static void an_open_microphone_stays_orange(void)
{
    fresh();
    C->ready = C->talk = C->recording = true;
    C->turn_at = NOW;
    F.mic_level = 0;
    for (uint32_t t = 0; t < POD_LISTEN_MS + 2000; t += 100) CHECK(orange(painted(NOW + t)));
    C->recording = C->talk = false;
    CHECK(blue(settled(NOW + POD_LISTEN_MS + 2000)));
}

// DECISIONS, wherever it is scrolled and whatever slides: a row's words stay inside it, a touch is on what is in sight, no
// more of them than places, and how many are below is said.
static void decisions_keep_to_their_rows(void)
{
    static const char *const words[] = {"Price in Europe", "OK?", "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW", ("\xc4\x90\xe1\xba\xb7t ph\xc3\xb2ng kh\xc3\xa1" "ch s\xe1\xba\xa1n"), ""};
    static decision_t list[DEC_MAX];
    for (int n = 0; n <= DEC_MAX; n += n < 7 ? 1 : 14) {
        for (int i = 0; i < n; i++) {
            memset(&list[i], 0, sizeof list[i]);
            snprintf(list[i].id, sizeof list[i].id, "d%d", i);
            snprintf(list[i].topic, sizeof list[i].topic, "%s", words[i % 5]);
            snprintf(list[i].agent, sizeof list[i].agent, "%s", words[(i + 2) % 5]);
            list[i].urgent = i % 3 == 0;
            list[i].since = 1798000000 - (uint32_t)i * 4000;
        }
        fresh();
        pod_model_wall(&M, 1798000000, NOW);
        N.screen = POD_DECISIONS;
        C->ready = true;
        decisions_t *l = &M.decisions;
        decisions_set(l, list, n);
        (void)decisions_step(l, (decisions_eye_t){0}, NOW);
        CHECK(l->rows == n);
        for (int offset = 0; offset <= decisions_max(l); offset += 21) {
            l->offset = offset;
            if (offset % 63 == 0 && n > 2) { decisions_light(l, "d1"); l->row[2].green_ms = NOW - 100; }
            render(NOW);
            int rows = 0;
            for (int i = 0; i < F.hit_count; i++) {
                if (F.hits[i].action != POD_A_DECISION) continue;
                rows++;
                CHECK(F.hits[i].x == 24 && F.hits[i].w == 672 && F.hits[i].y >= POD_LIVE_TOP);
                for (int k = 0; k < i; k++) CHECK(F.hits[k].action != POD_A_DECISION || F.hits[k].y + F.hits[k].h <= F.hits[i].y);
            }
            CHECK(rows <= DEC_ROWS + 1 && (n < 1 || rows >= 1 || n == 3));
            char more[16];
            const int below = decisions_max(l) - offset;
            snprintf(more, sizeof more, "%d more", (below + DEC_PITCH / 2) / DEC_PITCH + 1);
            CHECK(below <= 0 || drawn(more));
            for (int i = 0; i < S.count; i++) {
                const ht_run_t *r = &S.runs[i];
                if (r->pro_kind == K_TEXT) CHECK(r->x >= 24 + 20 && r->x + ht_pro_width(r->pro_font, r->text) <= POD_W - 24 - 20);
            }
        }
    }
}

// Its title is always there. That nothing waits is said once a list said so, while Chief is there to know, and never beside a row.
static void decisions_say_when_none_waits(void)
{
    static const decision_t one = {.id = "d1", .topic = "Price in Europe", .agent = "shop"};
    for (int state = 0; state < 8; state++) {
        const bool ready = state & 1, listed = state & 2, waits = state & 4;
        fresh();
        N.screen = POD_DECISIONS;
        C->ready = ready;
        decisions_set(&M.decisions, listed ? &one : NULL, listed && waits);
        (void)decisions_step(&M.decisions, (decisions_eye_t){0}, NOW);
        render(NOW);
        CHECK(drawn("Decisions"));
        CHECK(drawn("Well done") == (ready && listed && !waits) && drawn("No outstanding decisions") == drawn("Well done"));
        CHECK(drawn("Price in Europe") == (listed && waits));
    }
}

// How long ago it opened stands at the right of each row, clear of its topic and its agent however long they are. Nobody guesses
// it: not without the hour, nor for a row that came without its time.
static void decisions_say_since_when(void)
{
    enum { EPOCH = 1798000000 };
    static const struct { int ago; const char *says; } ages[] = {{-90, "now"}, {0, "now"}, {59, "now"}, {60, "1m"}, {540, "9m"},
        {3599, "59m"}, {3600, "1h"}, {86399, "23h"}, {172800, "2d"}};
    decision_t one = {.id = "d1", .topic = "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW", .agent = "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW"};
    for (size_t i = 0; i < sizeof ages / sizeof ages[0]; i++) {
        for (int known = 0; known < 3; known++) {
            fresh();
            N.screen = POD_DECISIONS;
            C->ready = true;
            if (known) pod_model_wall(&M, EPOCH, NOW - 5000);
            one.since = known == 1 ? 0 : (uint32_t)(EPOCH + 5 - ages[i].ago);
            decisions_set(&M.decisions, &one, 1);
            (void)decisions_step(&M.decisions, (decisions_eye_t){0}, NOW);
            render(NOW);
            CHECK(drawn(ages[i].says) == (known == 2) && texts() == (known == 2 ? 4 : 3));
            for (int k = 0; k < S.count && known == 2; k++) {
                const ht_run_t *r = &S.runs[k];
                if (r->pro_kind != K_TEXT || !strcmp(r->text, "Decisions")) continue;
                const int from = r->x, to = r->x + ht_pro_width(r->pro_font, r->text), at = 24 + 672 - 30 - ht_pro_width(&ph_sb_26, ages[i].says);
                CHECK(!strcmp(r->text, ages[i].says) ? from == at : to < at - 12);
            }
        }
    }
}

static const char *const NAMES[] = {
    "api", "harness", "Harness Pro firmware and its simulator", "mobile-release-candidate-build-number-forty-two-ios",
    "\xf0\x9f\x9a\x80\xf0\x9f\x9a\x80\xf0\x9f\x9a\x80 launch", "Thi\xe1\xba\xbft k\xe1\xba\xbf l\xe1\xba\xa1i trang ch\xe1\xbb\xa7", "W W W W W W W W W W W W",
    "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW"};
enum { NAMES_N = sizeof NAMES / sizeof NAMES[0] };
static const char *const ENGINES[] = {"claude", "codex", "gemini", "opencode", "nobody-knows-it", ""};
static char IDS[POD_AGENTS_MAX][8];

static void people(int n)
{
    static cable_swarm_t sw[SWARMS_MAX];
    static const char *list[SWARMS_MAX][POD_PANES_MAX];
    static const char *const *lists[SWARMS_MAX];
    static uint8_t counts[SWARMS_MAX];
    memset(sw, 0, sizeof sw); memset(counts, 0, sizeof counts);
    pod_model_agents_begin(&M);
    for (int i = 0; i < n; i++) {
        snprintf(IDS[i], sizeof IDS[i], "a%d", i);
        pod_model_agent(&M, IDS[i], NAMES[i % NAMES_N], ENGINES[i % 6], "Mac");
        pod_model_agent_app(&M, IDS[i], NULL, POD_CAPS_ALL);
    }
    pod_model_agents_end(&M);
    for (int t = 0; t < NAMES_N; t++) {
        snprintf(sw[t].id, sizeof sw[t].id, "t%d", t);
        snprintf(sw[t].name, sizeof sw[t].name, "%s", NAMES[t]);
        for (int i = t; i < n && counts[t] < POD_PANES_MAX; i += NAMES_N) list[t][counts[t]++] = IDS[i];
        sw[t].agents = sw[t].panes = counts[t];
        lists[t] = list[t];
    }
    pod_model_swarms(&M, sw, lists, counts, NAMES_N, "t0", NULL, 0);
    static const char *const kinds[] = {"started", "done", "error"};
    for (int i = 0; i < n; i++) {   // working for up to eleven days, done, failed, asking, and one nothing is known of
        if (i % 5 < 3) pod_model_turn(&M, IDS[i], "started", "Reading", i % 5 ? 0 : i * 15000, 1000);
        if (i % 5 == 1 || i % 5 == 2) pod_model_turn(&M, IDS[i], kinds[i % 5], "", 0, 2000);
        if (i % 5 == 1) pod_model_recap(&M, IDS[i], "It is in.", false);
        if (i % 5 == 3) pod_model_question(&M, IDS[i], "Which branch?");
    }
}

// Each tile keeps what is its own inside itself. Its bounds are its hit; the strip on top is checked by its hits alone, since
// its names slide under its ends.
static void live_keeps_to_its_tiles(void)
{
    static const int crowd[] = {0, 1, 2, 5, 9, 10, 23, POD_AGENTS_MAX};
    for (unsigned k = 0; k < sizeof crowd / sizeof crowd[0]; k++) {
        for (int cols = 1; cols <= 3; cols++) {
            fresh();
            N.screen = POD_LIVE;
            people(crowd[k]);
            N.live_cols = (uint8_t)cols;
            const int limit = pod_live_max(&N, pod_members(&N, &M, NULL)), step = pod_live_step(cols);
            for (int y = 0; ; y = y + step > limit ? limit : y + step) {
                N.live_y = y;
                for (int slid = 0; slid <= 1; slid++) {
                    N.filters_x = slid ? 100000 : 0;
                    render(NOW);
                    int tiles = 0;
                    for (int i = 0; i < F.hit_count; i++) {
                        const pod_hit_t *h = &F.hits[i];
                        if (h->y < POD_LIVE_TOP) { CHECK(h->y + h->h <= POD_LIVE_TOP); continue; }
                        tiles++;
                        for (int j = 0; j < i; j++) {
                            const pod_hit_t *o = &F.hits[j];
                            CHECK(h->x >= o->x + o->w || o->x >= h->x + h->w || h->y >= o->y + o->h || o->y >= h->y + h->h);
                        }
                    }
                    const int left = crowd[k] - y / step * cols;
                    CHECK(tiles == (left < cols * cols ? left : cols * cols));
                    for (int i = 0; i < S.count; i++) {
                        const ht_run_t *r = &S.runs[i];
                        if (r->pro_kind != K_TEXT || r->y < POD_LIVE_TOP) continue;
                        const int w = ht_pro_width(r->pro_font, r->text), cx = r->x + w / 2;
                        bool inside = false;
                        for (int j = 0; j < F.hit_count && !inside; j++) {
                            const pod_hit_t *h = &F.hits[j];
                            inside = h->y >= POD_LIVE_TOP && cx >= h->x && cx < h->x + h->w && r->y >= h->y && r->y + r->pro_font->height <= h->y + h->h &&
                                     r->x >= h->x && r->x + w <= h->x + h->w;
                        }
                        if (!inside) fprintf(stderr, "%d agents, %d across, y %d: \"%s\" leaves its tile (%d,%d %d wide)\n", crowd[k], cols, y, r->text, r->x, r->y, w);
                        CHECK(inside);
                    }
                }
                if (y >= limit) break;
            }
            // Halfway between two rows no tile is there for a finger, and what is drawn still fits.
            if (limit) {
                N.live_y = step / 2;
                render(NOW);
                for (int i = 0; i < F.hit_count; i++) CHECK(F.hits[i].y < POD_LIVE_TOP);
            }
        }
    }
}

// The words of a tile and its ground, as a run of the tile's own size paints it last.
static unsigned ground_of(const pod_hit_t *h)
{
    unsigned ground = 0;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind != K_TEXT && r->x == h->x && r->y == h->y && r->w == h->w && r->pro_height == h->h) ground = r->fg;
    }
    return ground;
}
static bool says(const pod_hit_t *h, const char *t, unsigned ink)
{
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind == K_TEXT && !strcmp(r->text, t) && r->x >= h->x && r->x < h->x + h->w && r->y >= h->y && r->y < h->y + h->h) return r->fg == ht_rgb(ink);
    }
    return false;
}

// One dark ground for all tiles, whatever engine: a colour is a state's, in words too. Who needs the person says so, and what
// the minutes count stands before them.
static void a_colour_is_a_state(void)
{
    for (int cols = 1; cols <= 3; cols++) {
        for (int i = 0; i < 30; i++) {
            fresh();
            N.screen = POD_LIVE;
            people(30);
            for (int k = 0; k < 30; k++) M.agents[k].live_question = M.agents[k].state == POD_ASKING;
            N.live_cols = (uint8_t)cols;
            N.live_y = i * pod_live_step(cols);
            if (N.live_y > pod_live_max(&N, 30)) break;
            render(NOW);
            for (int k = 0; k < F.hit_count; k++) {
                const pod_hit_t *h = &F.hits[k];
                if (h->action != POD_A_FOLLOW) continue;
                const pod_agent_t *a = pod_model_find(&M, h->id);
                const bool asks = a->state == POD_ASKING;
                CHECK(ground_of(h) == ht_rgb(asks ? 0x2E2014 : 0x101926));
                char t[32] = "Working ";
                pod_fmt_elapsed(t + 8, sizeof t - 8, pod_agent_secs(a, NOW));
                if (asks) CHECK(says(h, "Needs you", 0xFFBD7C) && k < 2 + 30 / 5);
                else if (a->state == POD_WORKING) CHECK(says(h, t, 0x9DFFC0));
                else CHECK(says(h, a->failed ? "Failed" : ph_has_recap(a) ? "Done" : "Ready", 0x9EADBD));
            }
            CHECK(!drawn("?"));
        }
    }
}

// An open note, its way out and its "Sent" are its own tile's, which stays under the finger.
static void a_note_is_its_tiles(void)
{
    for (int cols = 1; cols <= 3; cols++) {
        fresh();
        N.screen = POD_LIVE;
        people(9);
        N.live_cols = (uint8_t)cols;
        snprintf(C->direct, sizeof C->direct, "a0");
        render(NOW);
        pod_hit_t was = {0};
        for (int i = 0; i < F.hit_count; i++) if (!strcmp(F.hits[i].id, "a0")) was = F.hits[i];
        CHECK(was.w);
        const ht_scene_t rest = S;
        for (int step = 0; step < 3; step++) {
            C->recording = step < 2; C->sending = step == 1; C->sent_until = step == 2 ? NOW + 900 : 0;
            F.mic_level = step ? 0 : 100;
            render(NOW);
            CHECK(drawn("Listening") == (step == 0) && drawn("Sending") == (step == 1) && drawn("Sent") == (step == 2));
            const pod_hit_t *h = NULL;
            for (int i = 0; i < F.hit_count; i++) if (!strcmp(F.hits[i].id, "a0")) h = &F.hits[i];
            CHECK(h && h->x == was.x && h->y == was.y && h->w == was.w && h->h == was.h && h->action == POD_A_FOLLOW);
            CHECK(ground_of(h) == ht_rgb(step == 2 ? 0x12332A : 0x0D2C3A));
            CHECK(S.count == rest.count);   // its pet stays with it
            for (int i = 0; i < S.count; i++) CHECK(S.runs[i].pro_kind == K_TEXT || S.runs[i].w == rest.runs[i].w);
        }
    }
}

// A closer look: the agent's name on top, at most three lines under it, all between the edges, and the whole glass one touch.
static void a_closer_look_ends_before_its_edge(void)
{
    static const char *const words[] = {
        "", "Ship it?", "The migration is done. Shall I delete the old table?",
        "Before I migrate the billing tables I need to know whether the old invoices should keep their currency or move to the new one, since every row is touched.",
        "https://harness.example/a/very/long/address/that/has/no/space/in/it/at/all/and/goes/on/for/longer/than/any/line/of/this/page/could/hold"};
    for (int n = 0; n < NAMES_N; n++) {
        for (unsigned k = 0; k < sizeof words / sizeof words[0]; k++) {
            for (int what = 0; what < 3; what++) {   // asking, doing, done
                fresh();
                N.screen = POD_LIVE;
                pod_model_agent(&M, "a", NAMES[n], "claude", "Mac");
                if (what == 0) pod_model_question(&M, "a", words[k]);
                if (what == 1) { pod_model_turn(&M, "a", "started", "", 0, 1000); pod_model_turn(&M, "a", "activity", words[k], 3, 1000); }
                if (what == 2) pod_model_recap(&M, "a", words[k], false);
                snprintf(N.agent, sizeof N.agent, "a");
                render(NOW);
                CHECK(F.hit_count == 1 && F.hits[0].action == POD_A_FOLLOW && F.hits[0].w == POD_W && F.hits[0].h == POD_W && !strcmp(F.hits[0].id, "a"));
                int lines = 0;
                for (int i = 0; i < S.count; i++) {
                    const ht_run_t *r = &S.runs[i];
                    if (r->pro_kind != K_TEXT) continue;
                    lines++;
                    CHECK(r->x >= 24 && r->x + ht_pro_width(r->pro_font, r->text) <= POD_W - 24 && r->y >= 24 && r->y + r->pro_font->height <= POD_W - 24);
                }
                CHECK(lines >= 1 && lines <= 4);
            }
        }
    }
}

// The update owns the glass: no touch on it, and its one line of words fits whatever the version is called.
static void the_update_screen_fits(void)
{
    static const char *const versions[] = {"0.1.0", "", "2.14.119-rc.12+build.20261229", NULL};
    for (int v = 0; v < 4; v++) {
        for (int pct = -1; pct <= 101; pct++) {
            ht_scene_clear(&S, 0);
            ph_view_ota(&F, "0.1.0", versions[v], pct, pct == 101);
            CHECK(F.hit_count == 0 && S.count > 0 && S.count <= HT_RUNS && texts() == 5);
            for (int i = 0; i < S.count; i++)
                if (S.runs[i].pro_kind == K_TEXT) CHECK(S.runs[i].x >= 0 && S.runs[i].x + ht_pro_width(S.runs[i].pro_font, S.runs[i].text) <= POD_W);
        }
    }
}

// The names over the agents run on to the edge of the glass, which cuts the last of them: no dots, and a touch on what is in sight.
static void live_names_run_to_the_edge(void)
{
    fresh();
    N.screen = POD_LIVE;
    people(23);
    render(NOW);
    int words = 0, touch = 0;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind != K_TEXT || r->y >= POD_LIVE_TOP) continue;
        CHECK(!strstr(r->text, "...") && !strstr(r->text, "\xe2\x80\xa6"));
        if (r->x + r->w > words) words = r->x + r->w;
    }
    for (int i = 0; i < F.hit_count; i++)
        if (F.hits[i].y < POD_LIVE_TOP && F.hits[i].x + F.hits[i].w > touch) touch = F.hits[i].x + F.hits[i].w;
    CHECK(words > POD_W && touch == POD_W && F.filters_max > 0);
}

int main(void)
{
    the_light_has_no_words();
    the_light_says_whose_turn_it_is();
    a_pause_is_not_chiefs_turn();
    an_open_microphone_stays_orange();
    decisions_keep_to_their_rows();
    decisions_say_when_none_waits();
    decisions_say_since_when();
    live_keeps_to_its_tiles();
    live_names_run_to_the_edge();
    a_colour_is_a_state();
    a_note_is_its_tiles();
    a_closer_look_ends_before_its_edge();
    the_update_screen_fits();
    printf("test_ph_views: %d checks passed\n", checks);
    return 0;
}
