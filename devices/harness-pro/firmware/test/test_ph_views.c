// What the Pro draws, whatever the model holds: every page fits its runs, its hits and the glass. The light shows no words in
// any state; Live's keys keep their names and touches to themselves, are green for who has something new and for nobody else, and blink together; a closer
// look's words end before its edge. The pictures themselves are golden.sh's.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pod/pod_key.h"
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
    memset(F.keys, 0, sizeof F.keys);
    F.finger[0] = 0;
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

// The light says whether they are heard. As long as the microphone is open it listens, in a pause of theirs as well, whatever the computer begins on meanwhile; it thinks once that is shut.
static void the_light_listens_as_long_as_it_hears(void)
{
    enum { SPEAK, PAUSE, SHUT, WAYS };
    static uint16_t seen[WAYS][POD_W * POD_W];
    for (int way = 0; way < WAYS; way++) {
        fresh();
        C->ready = C->talk = C->recording = true;
        C->heard_at = C->turn_at = NOW;
        F.mic_level = 0;
        for (uint32_t t = 0; t < 1500; t += 33) {
            if (t >= 450 && way == PAUSE) C->hushed = true;
            if (t >= 450 && way == SHUT) { C->recording = false; C->thinking = true; }
            render(NOW + t);
            ph_light_paint();
        }
        ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, seen[way]);
    }
    CHECK(!memcmp(seen[SPEAK], seen[PAUSE], sizeof seen[0]));
    int apart = 0;
    for (int i = 0; i < POD_W * POD_W; i++) apart += seen[PAUSE][i] != seen[SHUT][i];
    CHECK(apart > 20000);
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
                CHECK(F.hits[i].x == 24 && F.hits[i].w == 672 && F.hits[i].y >= DEC_TOP);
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

// The key that is drawn at a place of the finger's, and its figure.
static bool key_at(const pod_hit_t *h, pod_key_t *k, int *run)
{
    for (int i = 0; i < S.count; i++) {
        const int x = S.runs[i].x + S.runs[i].w / 2, y = S.runs[i].y + S.runs[i].pro_height / 2;
        if (!pod_key_of(&S.runs[i], k) || x < h->x || x >= h->x + h->w || y < h->y || y >= h->y + h->h) continue;
        *run = i;
        return true;
    }
    return false;
}
static bool inside(const pod_hit_t *h, const ht_run_t *r)
{
    const int x = r->x + r->w / 2, y = r->y + r->pro_height / 2;
    return x >= h->x && x < h->x + h->w && y >= h->y && y < h->y + h->h;
}
static const pod_hit_t *hit_of(const char *id)
{
    for (int i = 0; i < F.hit_count; i++) if (F.hits[i].action == POD_A_FOLLOW && !strcmp(F.hits[i].id, id)) return &F.hits[i];
    return NULL;
}
static pod_key_t key_of(const char *id)
{
    pod_key_t k;
    int run;
    const pod_hit_t *h = hit_of(id);
    CHECK(h && key_at(h, &k, &run));
    return k;
}
static bool works(const char *id)
{
    pod_key_t k;
    int run;
    bool is = false;
    const pod_hit_t *h = hit_of(id);
    CHECK(h && key_at(h, &k, &run) && pod_key_figure_of(&S.runs[run + 1], &is));
    return is;
}

// Three by three, whatever number of them: the keys lie side by side with no gap for a finger to miss, and each has its name, on two rows at most, inside itself.
static void live_keeps_to_its_keys(void)
{
    static const int crowd[] = {0, 1, 2, 5, 9, 10, 23, POD_AGENTS_MAX};
    for (unsigned k = 0; k < sizeof crowd / sizeof crowd[0]; k++) {
        fresh();
        N.screen = POD_LIVE;
        people(crowd[k]);
        const int limit = pod_live_max(pod_members(&N, &M, NULL));
        for (int y = 0; ; y = y + POD_LIVE_STEP > limit ? limit : y + POD_LIVE_STEP) {
            N.live_y = y;
            for (int slid = 0; slid <= 1; slid++) {
                N.filters_x = slid ? 100000 : 0;
                render(NOW);
                int keys = 0;
                for (int i = 0; i < F.hit_count; i++) {
                    const pod_hit_t *h = &F.hits[i];
                    if (h->y < POD_LIVE_TOP) { CHECK(h->y == 0 && h->h == POD_LIVE_TOP); continue; }
                    CHECK(h->action == POD_A_FOLLOW && h->x == 18 + 228 * (keys % 3) && h->y == POD_LIVE_TOP + POD_LIVE_STEP * (keys / 3) && h->w == 228 && h->h == POD_LIVE_STEP);
                    keys++;
                    pod_key_t key;
                    int run;
                    CHECK(key_at(h, &key, &run) && S.runs[run].x >= h->x && S.runs[run].x + S.runs[run].w <= h->x + h->w);
                }
                const int left = crowd[k] - y / POD_LIVE_STEP * 3;
                CHECK(keys == (left < 9 ? left : 9));
                int named = 0, first = -1;
                for (int i = 0; i < S.count; i++) {
                    const ht_run_t *r = &S.runs[i];
                    if (r->pro_kind != K_TEXT || r->y < POD_LIVE_TOP) continue;
                    CHECK(!strstr(r->text, "...") && !strstr(r->text, "\xe2\x80\xa6"));   // it ends with the key, and nothing says so
                    const int w = ht_pro_width(r->pro_font, r->text), cx = r->x + w / 2;
                    for (int j = 0; j < F.hit_count; j++) {
                        const pod_hit_t *h = &F.hits[j];
                        if (h->y < POD_LIVE_TOP || cx < h->x || cx >= h->x + h->w || r->y < h->y || r->y >= h->y + h->h) continue;
                        CHECK(w <= POD_KEY_W - 20 && r->x >= h->x + 20 && r->x + w <= h->x + h->w - 20 && r->y + r->pro_font->height <= h->y + POD_LIVE_STEP - 10);
                        named += j != first;
                        first = j;
                    }
                }
                CHECK(named == keys);
            }
            if (y >= limit) break;
        }
        // Halfway between two rows no key is there for a finger, and what is drawn still fits.
        if (limit) {
            N.live_y = POD_LIVE_STEP / 2;
            render(NOW);
            for (int i = 0; i < F.hit_count; i++) CHECK(F.hits[i].y < POD_LIVE_TOP);
        }
    }
}

// What a name is printed as: whole words on the first row where there is one that fits, and as many letters as there is room for on the second.
static void a_long_name_has_two_rows(void)
{
    static const char *const WORDS[] = {"docs", "Shop monitor requests", "weekly-report-of-the-shop", "Internationalisation of all", "Internationalisationsgesetz", "docs_of_the_whole_api/v2", " x", "  ",
                                        "Thi\xe1\xba\xbft k\xe1\xba\xbf l\xe1\xba\xa1i trang ch\xe1\xbb\xa7 v\xc3\xa0 b\xe1\xba\xa3ng gi\xc3\xa1"};
    for (size_t i = 0; i < sizeof WORDS / sizeof WORDS[0]; i++) {
        fresh();
        N.screen = POD_LIVE;
        pod_model_agent(&M, "a", WORDS[i], "codex", "Mac");
        render(NOW);
        const char *row[2] = {"", ""}, *rest = WORDS[i];
        const ht_pro_font_t *face = &ph_sb_22;
        int n = 0;
        for (int r = 0; r < S.count; r++) if (S.runs[r].pro_kind == K_TEXT) { CHECK(n < 2); row[n++] = S.runs[r].text; }
        CHECK(!strncmp(rest, row[0], strlen(row[0])));
        rest += strlen(row[0]);
        if (ht_pro_width(face, WORDS[i]) <= POD_KEY_W - 24) { CHECK(!*rest && n == 1); continue; }
        CHECK(n == 2);
        const char *mark = strpbrk(WORDS[i], " -_/.");
        const bool fits = mark && mark - WORDS[i] <= (long)strlen(row[0]);   // there was a word to end with
        CHECK(!fits || *rest == ' ' || strchr("-_/.", rest[-1]));
        rest += *rest == ' ';
        CHECK(!strncmp(rest, row[1], strlen(row[1])));
        if (rest[strlen(row[1])] && ht_pro_width(face, row[1]) <= POD_KEY_W - 24 - 30) fprintf(stderr, "\"%s\": \"%s\" / \"%s\", %d px\n", WORDS[i], row[0], row[1], ht_pro_width(face, row[1]));
        if (rest[strlen(row[1])]) CHECK(ht_pro_width(face, row[1]) > POD_KEY_W - 24 - 30);   // all of it, or as much as there is room for
    }
}

// Green is for those that have something new, and for nobody else: the computer tells which they are, and to one that knows no lines it is who asks. Nothing else has a colour, nothing
// is amber, and the one that they talk with has the light instead, and no figure.
static void green_is_what_is_new(void)
{
    static uint16_t px[POD_W * POD_W];
    for (int lines = 0; lines < 2; lines++) for (int with = -1; with < 9; with++) {
        fresh();
        N.screen = POD_LIVE;
        people(9);
        for (int i = 0; i < 9; i++) snprintf(M.agents[i].engine, sizeof M.agents[i].engine, "pi");   // a mark in black and white
        C->ready = true;
        C->lines = lines;
        static const char *const NEWS[] = {"a7", "a2"};
        pod_model_news(&M, NEWS, 2);
        if (with >= 0 && lines) { C->talk = C->recording = true; snprintf(C->line, sizeof C->line, "a%d", with); }
        if (with >= 0 && !lines) { C->recording = true; C->sending = with & 1; snprintf(C->direct, sizeof C->direct, "a%d", with); }
        render(NOW + 100);
        for (int i = 0; i < 9; i++) {
            const bool asks = i % 5 == 3, new = i == 7 || i == 2;
            const pod_key_t k = key_of(IDS[i]);
            CHECK(k.look == (i == with ? POD_KEY_GLASS : (lines ? new : asks) ? POD_KEY_GREEN : POD_KEY_BLACK));
            CHECK(k.in == (i == with ? POD_KEY_LINE : 0));
        }
        int figures = 0;
        bool moves;
        for (int i = 0; i < S.count; i++) figures += pod_key_figure_of(&S.runs[i], &moves) != NULL;
        CHECK(figures == (with < 0 ? 9 : 8));   // the light has its key to itself
        for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT) CHECK(S.runs[i].fg != ht_rgb(PH_NOTICE1) && strcmp(S.runs[i].text, "?") && strcmp(S.runs[i].text, "Sending") && strcmp(S.runs[i].text, "New"));
        ph_light_paint();
        ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, px);
        for (int i = 0; i < POD_W * POD_W; i++) {   // no point is more red than green by a shade: no amber
            const int r = (px[i] >> 11) * 255 / 31, g = (px[i] >> 5 & 63) * 255 / 63, b = (px[i] & 31) * 255 / 31;
            CHECK(r <= g + 30 || b > g);
        }
    }
}

// How far a point of a key's cap lies from the middle of its rounded corners, squared: 30 * 30 at the edge, all round.
static int out_of(int x, int y, int cx, int cy)
{
    const int far_x = abs(2 * x + 1 - 2 * cx) / 2 - (POD_KEY_W / 2 - 30), far_y = abs(2 * y + 1 - 2 * cy) / 2 - ((POD_KEY_H - POD_KEY_DEEP) / 2 - 30);
    const int dx = far_x > 0 ? far_x : 0, dy = far_y > 0 ? far_y : 0;
    return dx * dx + dy * dy;
}

// The key they are on is the light's alone: no name on it and no figure. The ring stands in its middle, as large as the key is, is never cut however loud they are, and leaves the key's own
// rim as it is. When it is over both are back.
static void the_light_has_its_key_to_itself(void)
{
    static uint16_t px[POD_W * POD_W], bare[POD_W * POD_W];
    fresh();
    N.screen = POD_LIVE;
    people(9);
    C->ready = C->lines = true;
    render(NOW);
    const pod_hit_t at = *hit_of("a4");
    int words = 0, most = 0;
    for (int i = 0; i < S.count; i++) words += S.runs[i].pro_kind == K_TEXT && inside(&at, &S.runs[i]);
    CHECK(words > 0);
    C->talk = C->recording = true;
    snprintf(C->line, sizeof C->line, "a4");
    const int cap = at.y + 10 + POD_KEY_LINE, high = POD_KEY_H - POD_KEY_DEEP, cx = at.x + at.w / 2, cy = cap + high / 2;
    for (int loud = 0; loud <= 100; loud += 50) {
        F.mic_level = loud;
        for (uint32_t t = 0; t < 3000; t += 100) {
            render(NOW + t);
            ph_light_paint();
            for (int i = 0; i < S.count; i++) CHECK(S.runs[i].pro_kind != K_TEXT || !inside(&at, &S.runs[i]));
            ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, px);
            int left = POD_W, right = 0, top = POD_W, bottom = 0;
            for (int y = cap; y < cap + high; y++) for (int x = cx - POD_KEY_W / 2; x < cx + POD_KEY_W / 2; x++) {
                const int g = (px[y * POD_W + x] >> 5 & 63) * 255 / 63, b = (px[y * POD_W + x] & 31) * 255 / 31;
                if (out_of(x, y, cx, cy) > 26 * 26 || g + b < 200) continue;
                if (x < left) left = x;
                if (x > right) right = x;
                if (y < top) top = y;
                if (y > bottom) bottom = y;
            }
            if (t < 600) continue;   // it swells
            CHECK(right - left >= 120 && bottom - top >= 120 && abs(left + right - 2 * cx) <= 24 && abs(top + bottom - 2 * cy) <= 24);
            CHECK(top > cap + 4 && bottom < cap + high - 6);   // a line of it in the first row of its picture, or in the last, would be one that is cut
            if (bottom - top > most) most = bottom - top;
        }
    }
    CHECK(most > 145);
    // Its rim: what is drawn there without the light, and with it.
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == POD_ROUND) S.runs[i].w = 0;
    ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, bare);
    for (int y = at.y; y < at.y + at.h; y++) for (int x = at.x; x < at.x + at.w; x++) if (out_of(x, y, cx, cy) > 27 * 27) CHECK(px[y * POD_W + x] == bare[y * POD_W + x]);
    C->talk = C->recording = false;
    render(NOW + 9000);
    int back = 0;
    for (int i = 0; i < S.count; i++) back += S.runs[i].pro_kind == K_TEXT && inside(&at, &S.runs[i]);
    CHECK(back == words);
}

// All green keys blink together: twice in two seconds, never quite dark, and ph_blink_ms tells when the next picture of it is due.
static void they_blink_together(void)
{
    fresh();
    N.screen = POD_LIVE;
    people(9);
    C->ready = C->lines = true;
    static const char *const NEWS[] = {"a7", "a2", "a4", "a0"};
    pod_model_news(&M, NEWS, 4);
    int full = 0, was = -1, held = -1;
    uint32_t due = 0;
    for (uint32_t at = 0; at < 6000; at += 5) {
        render(at + 60000);
        const pod_key_t k = key_of("a7");
        for (int i = 1; i < 4; i++) CHECK(key_of(NEWS[i]).look == POD_KEY_GREEN && key_of(NEWS[i]).lamp == k.lamp);
        CHECK(F.blinks && !F.moves);
        full += k.lamp == POD_KEY_LAMPS - 1 && was != POD_KEY_LAMPS - 1;
        was = k.lamp;
        // A Pro that draws only when it is told to is never more than a step of the lamp behind.
        if (at >= due) { held = k.lamp; due = at + ph_blink_ms(at + 60000); CHECK(due > at && due <= at + 2000); }
        CHECK(abs(held - k.lamp) <= 6);
        if (at % 2000 > 900) CHECK(k.lamp == 0 && held == 0);
    }
    CHECK(full == 6);
}

// Under a finger a key goes in at once, and let go it comes up in a tenth of a second; on the line it stays in, a little less. Two may be on their way at a time.
static void a_key_goes_in_and_comes_up(void)
{
    fresh();
    N.screen = POD_LIVE;
    people(9);
    C->ready = C->lines = true;
    render(NOW);
    CHECK(key_of("a1").in == 0 && !F.moves);
    snprintf(F.finger, sizeof F.finger, "a1");
    render(NOW + 1);
    CHECK(key_of("a1").in == POD_KEY_DEEP && key_of("a2").in == 0 && !F.moves);
    for (uint32_t after = 1; after < 5000; after = after * 5) {   // however long it was held, and no picture was drawn meanwhile
        render(NOW + 5000);
        CHECK(key_of("a1").in == POD_KEY_DEEP);
        F.finger[0] = 0;
        int was = POD_KEY_DEEP;
        for (uint32_t t = 0; t <= 100; t += 10) {
            render(NOW + 5000 + after + t);
            CHECK(key_of("a1").in <= was && (t > 0 || key_of("a1").in > 0) && (t > 60 || F.moves));
            was = key_of("a1").in;
        }
        CHECK(was == 0 && !F.moves);
        snprintf(F.finger, sizeof F.finger, "a1");
    }
    snprintf(F.finger, sizeof F.finger, "a1");
    render(NOW + 6000);
    F.finger[0] = 0;
    C->talk = C->recording = true;
    snprintf(C->line, sizeof C->line, "a1");
    render(NOW + 6050);
    render(NOW + 6100);
    CHECK(key_of("a1").in == POD_KEY_LINE && key_of("a1").look == POD_KEY_GLASS && !F.moves);
    snprintf(C->line, sizeof C->line, "a2");   // they go on to the next one
    snprintf(F.finger, sizeof F.finger, "a2");
    render(NOW + 9000);
    CHECK(key_of("a2").in == POD_KEY_DEEP && key_of("a1").look == POD_KEY_BLACK && key_of("a1").in > 0 && key_of("a1").in < POD_KEY_LINE && F.moves);
    F.finger[0] = 0;
    render(NOW + 9100);
    CHECK(key_of("a2").in == POD_KEY_LINE && key_of("a1").in == 0);
    render(NOW + 9000000);   // hours later nothing is left of it
    CHECK(key_of("a2").in == POD_KEY_LINE && key_of("a1").in == 0 && !F.moves);
    N.screen = POD_LIGHT;    // they go, and the line is over: as they come back its key is up
    render(NOW + 9000100);
    C->talk = C->recording = false;
    N.screen = POD_LIVE;
    render(NOW + 9000200);
    CHECK(key_of("a2").in == 0 && !F.moves);
    people(14);              // and one that was off the glass meanwhile, on another page of them, is up as it comes back
    C->talk = C->recording = true;
    snprintf(C->line, sizeof C->line, "a1");
    render(NOW + 9001000);
    CHECK(key_of("a1").in == POD_KEY_LINE);
    N.live_y = POD_LIVE_STEP;
    render(NOW + 9001100);
    CHECK(!hit_of("a1"));
    C->talk = C->recording = false;
    render(NOW + 9001200);
    N.live_y = 0;
    render(NOW + 9001300);
    CHECK(key_of("a1").in == 0 && !F.moves);
}

// Whatever changes on Live, what is on the glass is what is so: only what differs is painted, as the Pro does it, and it comes to the same as painting all of it.
static void what_changed_is_drawn_anew(void)
{
    static ht_scene_t was;
    static uint16_t shown[POD_W * POD_W], whole[POD_W * POD_W], part[POD_W * POD_W];
    static const char *const KINDS[] = {"claude", "codex", "muse", "fo", "cursor", "nobody-knows-it"};
    fresh();
    N.screen = POD_LIVE;
    people(23);
    C->ready = C->lines = true;
    srand(6434);
    uint32_t now = NOW;
    render(now);
    ph_light_paint();
    ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, shown);
    int little = 0;
    for (int step = 0; step < 700; step++) {
        was = S;
        const int who = rand() % 23;
        const char *const id = IDS[who];
        now += (uint32_t)(1 + rand() % 90);
        switch (rand() % 12) {
        case 0: snprintf(M.agents[who].name, sizeof M.agents[who].name, "%s %d", NAMES[rand() % 4], step); break;
        case 1: snprintf(M.agents[who].engine, sizeof M.agents[who].engine, "%s", KINDS[rand() % 6]); break;
        case 2: case 3: pod_model_turn(&M, id, rand() % 2 ? "started" : "done", "", 0, now); break;
        case 4: { const char *const ids[] = {IDS[rand() % 9], id}; pod_model_news(&M, ids, rand() % 3); break; }
        case 5: snprintf(F.finger, sizeof F.finger, "%s", rand() % 2 ? IDS[rand() % 9] : ""); break;
        case 6: C->talk = C->recording = rand() % 2; snprintf(C->line, sizeof C->line, "%s", IDS[rand() % 9]); F.mic_level = rand() % 100; break;
        case 7: C->thinking = C->talk && rand() % 2; C->told_until = rand() % 2; snprintf(C->told, sizeof C->told, "%s", id); break;
        case 8: N.live_y = rand() % 3 ? rand() % 3 * POD_LIVE_STEP : rand() % 1000; break;
        case 9: pod_model_link(&M, rand() % 4 != 0); C->ready = C->lines = true; break;
        case 10: N.filters_x = rand() % 300; snprintf(N.team_id, sizeof N.team_id, "%s", rand() % 3 ? "" : "t1"); break;
        default: break;   // only time goes on
        }
        render(now);
        ph_light_paint();
        ht_damage_t d;
        ht_damage(&was, &S, &d);
        for (int i = 0; i < d.count; i++) {
            const ht_rect_t r = d.rect[i];
            ht_raster(&S, r, part);
            for (int y = 0; y < r.h; y++) memcpy(shown + (r.y + y) * POD_W + r.x, part + y * r.w, (size_t)r.w * sizeof *part);
        }
        little += d.pixels < POD_W * POD_W / 4;
        ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, whole);
        CHECK(!memcmp(shown, whole, sizeof whole));
    }
    CHECK(little > 350);   // and most of the time that is little
}

// An open note, and that it is on its way, are its own key's, which stays under the finger; once it is through the key is up, and the figure works.
static void a_note_is_its_keys(void)
{
    fresh();
    N.screen = POD_LIVE;
    people(9);
    snprintf(C->direct, sizeof C->direct, "a6");
    render(NOW);
    const pod_hit_t was = *hit_of("a6");
    CHECK(!works("a6") && key_of("a6").in == 0);
    for (int step = 0; step < 3; step++) {
        C->recording = step < 2; C->sending = step == 1; C->sent_until = step == 2 ? NOW + 900 : 0;
        F.mic_level = step ? 0 : 100;
        render(NOW + 1000 * (unsigned)(step + 1));
        CHECK(key_of("a6").look == (step < 2 ? POD_KEY_GLASS : POD_KEY_BLACK) && (step < 2 || works("a6")));
        CHECK(!drawn("Sending") && !drawn("Sent"));
        const pod_hit_t *h = hit_of("a6");
        CHECK(h && h->x == was.x && h->y == was.y && h->w == was.w && h->h == was.h);
    }
    C->sent_until = 0;
    render(NOW + 9000);
    CHECK(!works("a6"));
    pod_model_turn(&M, "a6", "started", "", 0, NOW);
    render(NOW + 9000);
    CHECK(works("a6") && F.works);
    pod_model_link(&M, false);   // no computer: dim, and still
    render(NOW + 9000);
    CHECK(!works("a6") && !F.works);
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
    while (pod_key_work()) {}
    the_light_has_no_words();
    the_light_listens_as_long_as_it_hears();
    decisions_keep_to_their_rows();
    decisions_say_when_none_waits();
    decisions_say_since_when();
    live_keeps_to_its_keys();
    live_names_run_to_the_edge();
    a_long_name_has_two_rows();
    green_is_what_is_new();
    the_light_has_its_key_to_itself();
    they_blink_together();
    a_key_goes_in_and_comes_up();
    what_changed_is_drawn_anew();
    a_note_is_its_keys();
    a_closer_look_ends_before_its_edge();
    the_update_screen_fits();
    printf("test_ph_views: %d checks passed\n", checks);
    return 0;
}
