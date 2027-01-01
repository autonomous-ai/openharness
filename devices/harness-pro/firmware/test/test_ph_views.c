// What the Pro draws, whatever the model holds: every page fits its runs, its hits and the glass. The light shows no words in
// any state; Live's keys keep their names and touches to themselves, are green for who has something new and for nobody else, and blink together. The pictures themselves are golden.sh's.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_apps.h"
#include "pod/pod_draw.h"
#include "pod/pod_key.h"
#include "pod/pod_model.h"
#include "pod/pod_nav.h"
#include "pod/pod_view.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)
enum { K_TEXT = 1, NOW = 100000, WORDS = 24 + 30 + 72 };   // WORDS: where all text of a card begins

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
            C->ready = !(state & 1); C->recording = state & 4; C->thinking = state & 8; C->speaking = state & 16;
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
            snprintf(list[i].agent, sizeof list[i].agent, "%s%s", i % 6 ? "" : "by 18:00 \xc2\xb7 ", words[(i + 2) % 5]);
            snprintf(list[i].pick, sizeof list[i].pick, "%s", words[(i + 3) % 5]);
            list[i].icon = (dec_icon_t)(i % 4);
            list[i].urgent = i % 3 == 0;
            list[i].since = 1798000000 - (uint32_t)i * 4000;
        }
        fresh();
        pod_model_wall(&M, 1798000000, NOW);
        N.screen = POD_DECISIONS;
        C->ready = true;
        decisions_t *l = &M.decisions;
        decisions_mode(l, "advice", NOW);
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
            CHECK(rows <= DEC_ROWS + 1 && (n < 1 || rows >= 1));
            char more[16];
            const int below = decisions_max(l) - offset;
            snprintf(more, sizeof more, "%d more", (below + DEC_PITCH / 2) / DEC_PITCH);
            CHECK(drawn(more) == (below >= DEC_PITCH / 2));
            for (int i = 0; i < S.count; i++) {
                const ht_run_t *r = &S.runs[i];
                if (r->pro_kind == POD_OWN) CHECK(r->x >= 24 && r->x + r->w < WORDS);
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

static const ht_run_t *said(const char *t)
{
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT && !strcmp(S.runs[i].text, t)) return &S.runs[i];
    return NULL;
}
static void lists(const decision_t *list, int n, const char *mode)
{
    fresh();
    N.screen = POD_DECISIONS;
    C->ready = true;
    decisions_mode(&M.decisions, mode, NOW);
    decisions_set(&M.decisions, list, n);
    (void)decisions_step(&M.decisions, (decisions_eye_t){0}, NOW);
}

// Three cards stand on the glass, whole, and what is left under them says how many more there are; at the end of the list nothing is
// there, and the last card is whole.
static void three_cards_stand_whole(void)
{
    static decision_t list[DEC_MAX];
    for (int i = 0; i < DEC_MAX; i++) {
        snprintf(list[i].id, sizeof list[i].id, "d%d", i);
        snprintf(list[i].topic, sizeof list[i].topic, "Topic %d", i);
    }
    for (int n = 1; n <= DEC_MAX; n++) {
        for (int end = 0; end < 2; end++) {
            lists(list, n, NULL);
            if (end) M.decisions.offset = decisions_max(&M.decisions);
            render(NOW);
            const int stand = n < 3 ? n : 3, first = end ? n - stand : 0;
            int seen = 0;
            for (int i = 0; i < F.hit_count; i++) {
                const pod_hit_t *h = &F.hits[i];
                if (h->action != POD_A_DECISION) continue;
                char id[8];
                snprintf(id, sizeof id, "d%d", first + seen);
                CHECK(!strcmp(h->id, id) && h->y == 84 + 192 * seen && h->h == 180);
                seen++;
            }
            CHECK(seen == stand);
            char more[16];
            snprintf(more, sizeof more, "%d more", n - 3);
            CHECK(!!said(more) == (n > 3 && !end) && texts() == stand + 1 + !!said(more));
            if (said(more)) CHECK(said(more)->y >= 84 + 3 * 192 && said(more)->y + ph_sb_26.height <= POD_W);
        }
    }
}

// From the top: whose it is and how long ago, small and grey; the topic; what they would choose, where there is such a thing to tell. The
// lines stand in the middle of the card. Nobody guesses how long ago: not without the hour, nor for a row that came without its time.
static void a_card_says_whose_what_and_their_pick(void)
{
    enum { EPOCH = 1798000000, GREY = 0x8794A4, BLUE = 0x8FD9EE };
    static const struct { int ago; const char *says; } ages[] = {{-90, "now"}, {0, "now"}, {59, "now"}, {60, "1m"}, {540, "9m"},
        {3599, "59m"}, {3600, "1h"}, {86399, "23h"}, {172800, "2d"}};
    static const char *const modes[] = {"advice", "auto", "ask", NULL};
    for (size_t i = 0; i < sizeof ages / sizeof ages[0]; i++) {
        for (int k = 0; k < 24; k++) {
            const int known = k % 3;
            const char *mode = modes[k / 3 % 4];
            decision_t one = {.id = "d1", .topic = "Price in Europe", .agent = "shop", .since = known == 1 ? 0 : (uint32_t)(EPOCH + 5 - ages[i].ago)};
            if (k >= 12) strcpy(one.pick, "As in the US");
            lists(&one, 1, mode);
            if (known) pod_model_wall(&M, EPOCH, NOW - 5000);
            render(NOW);
            char whose[24];
            snprintf(whose, sizeof whose, known == 2 ? "shop \xc2\xb7 %s" : "shop", ages[i].says);
            const ht_run_t *who = said(whose), *what = said("Price in Europe"), *pick = said("Advice: As in the US");
            CHECK(who && what && !!pick == (k >= 12 && mode && strcmp(mode, "ask")));
            CHECK(texts() == 3 + !!pick + !!mode);
            CHECK(who->pro_font == &ph_rg_24 && who->fg == ht_rgb(GREY) && what->pro_font == &ph_sb_40 && who->x == WORDS && what->x == WORDS && who->y < what->y);
            const int top = who->y, bottom = pick ? pick->y + pick->pro_font->height : what->y + what->pro_font->height;
            CHECK(abs(top - 84 - (84 + 180 - bottom)) <= 12);   // in the middle, by the faces' own heights
            if (pick) CHECK(pick->pro_font == &ph_rg_30 && pick->fg == ht_rgb(BLUE) && pick->x == WORDS && pick->y > what->y);
        }
    }
}

// Its icon stands before its words, one of four shapes, in the middle of the card's height whatever the card holds: a question where the row
// says nothing. Grey with the words while Chief is gone, green once it is decided. The widest of them begins under the title's first letter, and
// all have one axis. The logo of the agent's engine is not on this screen.
static void a_card_has_its_icon(void)
{
    enum { INK = 0xC9D6E8, GREY = 0x7C8794, GREEN = 0x7DE6B0, SIDE = 48, TITLE = 54, AXIS = 74 };
    static const char *const topics[] = {"Open the beta", "Office printer contract for two more years"};
    static uint16_t glass[SIDE * SIDE];
    const uint8_t *shape[4];
    int first = POD_W;
    for (int k = 0; k < 4 * 32; k++) {
        const dec_icon_t icon = (dec_icon_t)(k / 32);
        const bool two = k & 1, pick = k & 2, gone = k & 4, green = k & 8, lit = k & 16;
        decision_t one = {.id = "d1", .agent = "site", .engine = "claude", .icon = icon};
        strcpy(one.topic, topics[two]);
        if (pick) strcpy(one.pick, "Open it now");
        lists(&one, 1, "advice");
        C->ready = !gone;
        if (green) M.decisions.row[0].green_ms = NOW - 100;
        if (lit) strcpy(M.decisions.lit, "d1");
        render(NOW);
        const ht_run_t *drawn_by = NULL;
        for (int i = 0; i < S.count; i++) {
            CHECK(S.runs[i].pro_kind != 3);   // no picture with a colour of its own
            if (S.runs[i].pro_kind != POD_OWN) continue;
            CHECK(!drawn_by);
            drawn_by = &S.runs[i];
        }
        CHECK(drawn_by && drawn_by->w == SIDE && drawn_by->pro_height == SIDE && drawn_by->x + SIDE / 2 == AXIS && drawn_by->y + SIDE / 2 == DEC_TOP + 90);
        CHECK(drawn_by->fg == ht_rgb(green ? GREEN : gone ? GREY : INK));
        // What it paints: that ink alone, over what is there, and the same shape in each state.
        memset(glass, 0, sizeof glass);
        ht_pro_raster(drawn_by, (ht_rect_t){drawn_by->x, drawn_by->y, SIDE, SIDE}, glass);
        int full = 0;
        for (int i = 0; i < SIDE * SIDE; i++) {
            full += glass[i] == drawn_by->fg;
            if (glass[i] && drawn_by->x + i % SIDE < first) first = drawn_by->x + i % SIDE;
            CHECK(glass[i] == ht_pro_over(drawn_by->fg, 0, drawn_by->bitmap.alpha[i]));
        }
        if (k % 32 == 0) shape[icon] = drawn_by->bitmap.alpha;
        CHECK(drawn_by->bitmap.alpha == shape[icon] && full > 100 && full < SIDE * SIDE / 3);
        // A part of it is the part of the whole, as the glass is drawn in strips.
        uint16_t strip[SIDE * 5] = {0};
        ht_pro_raster(drawn_by, (ht_rect_t){drawn_by->x + 7, drawn_by->y + 20, SIDE, 5}, strip);
        for (int y = 0; y < 5; y++) for (int x = 0; x < SIDE; x++) CHECK(strip[y * SIDE + x] == (x + 7 < SIDE ? glass[(y + 20) * SIDE + x + 7] : 0));
    }
    CHECK(abs(first - TITLE) <= 1);
    for (int a = 0; a < 4; a++) for (int b = 0; b < a; b++) CHECK(memcmp(shape[a], shape[b], SIDE * SIDE));
}

// Urgent: the time alone is amber, behind whose it is, and stands for how long ago it is. A computer that says no time leaves the text as
// it is, in grey. The card itself is as every other.
static void urgent_is_the_time_alone(void)
{
    enum { AMBER = 0xFFBD7C, GREY = 0x8794A4 };
    static const struct { const char *agent, *whose, *when; } rows[] = {{"by 18:00 \xc2\xb7 site", "site \xc2\xb7 ", "by 18:00"},
        {"was due 9:30 \xc2\xb7 a \xc2\xb7 b", "a \xc2\xb7 b \xc2\xb7 ", "was due 9:30"}, {"by 9:00 tomorrow \xc2\xb7 ", NULL, "by 9:00 tomorrow"},
        {"by 18:00 site", "by 18:00 site", NULL}, {"contracts and office supplies of the year 2026", "contracts and office supplies of the year 2026", NULL}};
    for (size_t i = 0; i < sizeof rows / sizeof rows[0]; i++) {
        for (int ready = 0; ready < 2; ready++) {
            decision_t one = {.id = "d1", .topic = "Open the beta", .urgent = true};
            strcpy(one.agent, rows[i].agent);
            lists(&one, 1, NULL);
            C->ready = ready;
            render(NOW);
            if (rows[i].when) CHECK(said(rows[i].when) && (said(rows[i].when)->fg == ht_rgb(AMBER)) == ready);
            if (rows[i].whose) CHECK(said(rows[i].whose) && (said(rows[i].whose)->fg == ht_rgb(GREY)) == ready);
            if (rows[i].when && rows[i].whose) CHECK(said(rows[i].when)->x == said(rows[i].whose)->x + ht_pro_width(&ph_rg_24, rows[i].whose));
            for (int k = 0; k < S.count; k++) CHECK(S.runs[k].pro_kind == K_TEXT || S.runs[k].fg != ht_rgb(AMBER));
        }
    }
}

// Whatever does not fit ends with its last whole word, without dots, and never the time: a long topic takes the smaller face first, then two lines.
static void long_words_leave_the_time(void)
{
    static const char LONG[] = "The same price as in the US, with all the taxes on top of it for each", LINE[] = "Advice: The same price as in the US, with all the taxes on top of it for each";
    decision_t two[2] = {{.id = "d1", .topic = "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW", .agent = "by 18:00 \xc2\xb7 WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW", .urgent = true},
        {.id = "d2", .topic = "Send the price list by Friday", .agent = "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW", .engine = "codex", .since = 1798000000 - 172800}};
    strcpy(two[0].pick, LONG);
    lists(two, 2, "advice");
    pod_model_wall(&M, 1798000000, NOW);
    render(NOW);
    CHECK(said("by 18:00"));
    bool aged = false, cut = false;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind != K_TEXT) continue;
        const size_t n = strlen(r->text);
        CHECK(!strstr(r->text, "...") && !strstr(r->text, "\xe2\x80\xa6"));
        aged |= n > 6 && !strcmp(r->text + n - 5, "\xc2\xb7 2d");
        if (r->pro_font != &ph_rg_30) continue;
        cut = n > 28 && n < strlen(LINE) && !strncmp(r->text, LINE, n) && strchr(" ,", LINE[n]);
    }
    CHECK(aged && cut);
    CHECK(said("Send the price list by Friday")->pro_font == &ph_sb_34);
}

// A topic that one line does not hold stands whole on two, between whose it is and what they would choose, and clear of both and of the card's edge.
static void a_long_topic_has_two_lines(void)
{
    static const char *const LINES[] = {"9m", "Office printer contract", "for two more years", "Advice: Sign it"};
    for (int pick = 0; pick < 2; pick++) {
        decision_t one = {.id = "d1", .topic = "Office printer contract for two more years", .since = 1798000000 - 540};
        if (pick) strcpy(one.pick, "Sign it");
        lists(&one, 1, "advice");
        pod_model_wall(&M, 1798000000, NOW);
        render(NOW);
        int low = DEC_TOP;
        for (int i = 0; i < 3 + pick; i++) {
            const ht_run_t *r = said(LINES[i]);
            CHECK(r && r->x == WORDS && r->x + ht_pro_width(r->pro_font, r->text) <= POD_W - 54 && r->y + 8 >= low && (i == 1 || i == 2) == (r->pro_font == &ph_sb_32));
            low = r->y + r->pro_font->height;
        }
        CHECK(low <= DEC_TOP + 180 && texts() == 5 + pick);
    }
}

// Their pick says what it is by a word before it, and stands whole on two lines under a topic of one: clear of the topic and of the card's edge.
static void a_long_advice_has_two_lines(void)
{
    static const struct { const char *pick, *lines[2]; } picks[] = {{"Delete builds older than three days", {"Advice: Delete builds", "older than three days"}},
        {"Merge on Monday, and ship it to everybody in that week", {NULL, NULL}},
        {"Gi\xe1\xbb\xaf nguy\xc3\xaan gi\xc3\xa1 nh\xc6\xb0 \xe1\xbb\x9f M\xe1\xbb\xb9, c\xe1\xbb\x99ng th\xc3\xaam thu\xe1\xba\xbf", {NULL, NULL}}};
    for (size_t i = 0; i < sizeof picks / sizeof picks[0]; i++) {
        decision_t one = {.id = "d1", .topic = "Old build cleanup", .agent = "site", .since = 1798000000 - 540};
        strcpy(one.pick, picks[i].pick);
        lists(&one, 1, "advice");
        pod_model_wall(&M, 1798000000, NOW);
        render(NOW);
        const ht_run_t *const topic = said("Old build cleanup"), *lines[2] = {NULL, NULL};
        int n = 0;
        for (int k = 0; k < S.count; k++) if (S.runs[k].pro_kind == K_TEXT && S.runs[k].pro_font == &ph_rg_30 && n++ < 2) lines[n - 1] = &S.runs[k];
        CHECK(topic && n == 2);
        if (n != 2) continue;
        if (lines[0]->y > lines[1]->y) { const ht_run_t *up = lines[1]; lines[1] = lines[0]; lines[0] = up; }
        char all[2 * DEC_PICK_MAX], want[2 * DEC_PICK_MAX];
        snprintf(all, sizeof all, "%s %s", lines[0]->text, lines[1]->text);
        snprintf(want, sizeof want, "Advice: %s", picks[i].pick);
        CHECK(!strcmp(all, want));
        for (int k = 0; k < 2; k++) {
            if (picks[i].lines[k]) CHECK(!strcmp(lines[k]->text, picks[i].lines[k]));
            CHECK(lines[k]->x == WORDS && lines[k]->x + ht_pro_width(&ph_rg_30, lines[k]->text) <= POD_W - 54 && lines[k]->fg == ht_rgb(0x8FD9EE));
        }
        const ht_run_t *const who = said("site \xc2\xb7 9m");
        CHECK(who && who->y >= DEC_TOP + 8 && who->y + who->pro_font->height <= topic->y + 10 && topic->y + topic->pro_font->height <= lines[0]->y + 10);
        CHECK(lines[0]->y + lines[0]->pro_font->height <= lines[1]->y + 8 && lines[1]->y + lines[1]->pro_font->height <= DEC_TOP + 180 - 8);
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
    static pod_app_t apps[POD_APPS_MAX];
    memset(apps, 0, sizeof apps);
    for (int k = 0; k < POD_APPS_MAX; k++) {
        snprintf(apps[k].id, sizeof apps[k].id, k ? "k%d" : POD_APP_HARNESS, k);
        snprintf(apps[k].name, sizeof apps[k].name, "%.20s", NAMES[k % NAMES_N]);
    }
    pod_model_agents_begin(&M);
    for (int i = 0; i < n; i++) {
        snprintf(IDS[i], sizeof IDS[i], "a%d", i);
        pod_model_agent(&M, IDS[i], NAMES[i % NAMES_N], ENGINES[i % 6], "Mac");
        pod_model_agent_app(&M, IDS[i], apps[i % POD_APPS_MAX].id, POD_CAPS_ALL);
        apps[i % POD_APPS_MAX].count++;
    }
    pod_model_agents_end(&M);
    pod_model_apps(&M, apps, POD_APPS_MAX, "");
    static const char *const kinds[] = {"started", "done", "error"};
    for (int i = 0; i < n; i++) {   // working for up to eleven days, done, failed, asking, and one nothing is known of
        if (i % 5 < 3) pod_model_turn(&M, IDS[i], "started", "Reading", i % 5 ? 0 : i * 15000, 1000);
        if (i % 5 == 1 || i % 5 == 2) pod_model_turn(&M, IDS[i], kinds[i % 5], "", 0, 2000);
        if (i % 5 == 1) pod_model_recap(&M, IDS[i], "It is in.", false);
        if (i % 5 == 3) pod_model_question(&M, IDS[i], "Which branch?");
    }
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
    const pod_hit_t *h = hit_of(id);
    CHECK(h);
    return pod_key_read(&S, h->x, h->y);
}
static const uint16_t *plate_of(int y)   // a row of the plate as it is, with nothing on it
{
    static uint16_t px[POD_W * POD_W];
    static ht_scene_t bare;
    if (!bare.count) {
        ht_scene_clear(&bare, 0);
        pod_key_plate(&bare, 0, POD_W, 0);
        ht_raster(&bare, (ht_rect_t){0, 0, POD_W, POD_W}, px);
    }
    return px + y * POD_W;
}
static bool works(const char *id)
{
    const pod_key_t k = key_of(id);
    CHECK(k.figure);
    return k.works;
}
static void settle(uint32_t now) { render(now); render(now + 40); render(now + 300); }   // all that comes and goes has done so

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
                N.apps_x = slid ? 100000 : 0;
                render(NOW);
                int keys = 0;
                for (int i = 0; i < F.hit_count; i++) {
                    const pod_hit_t *h = &F.hits[i];
                    if (h->y < POD_LIVE_TOP) { CHECK(h->y == 0 && h->h == POD_LIVE_TOP); continue; }
                    CHECK(h->action == POD_A_FOLLOW && h->x == 12 + 232 * (keys % 3) && h->y == 78 + 210 * (keys / 3) && h->w == 232 && h->h == 210);
                    keys++;
                    CHECK(pod_key_read(&S, h->x, h->y).figure);
                }
                const int left = crowd[k] - y / POD_LIVE_STEP * 3;
                CHECK(keys == (left < 9 ? left : 9));
                int named = 0, first = -1;
                for (int i = 0; i < S.count; i++) {
                    const ht_run_t *r = &S.runs[i];
                    if (r->pro_kind != K_TEXT || r->pro_font != &ph_sb_24) continue;
                    CHECK(!strstr(r->text, "...") && !strstr(r->text, "\xe2\x80\xa6"));   // it ends with the key, and nothing says so
                    const int w = ht_pro_width(r->pro_font, r->text), cx = r->x + w / 2;
                    for (int j = 0; j < F.hit_count; j++) {
                        const pod_hit_t *h = &F.hits[j];
                        if (h->y < POD_LIVE_TOP || cx < h->x || cx >= h->x + h->w || r->y < h->y || r->y >= h->y + h->h) continue;
                        CHECK(w <= 178 && r->x >= h->x + 27 && r->x + w <= h->x + h->w - 27 && r->y >= h->y + POD_KEY_FACE + 9 && r->y + r->pro_font->height <= h->y + POD_LIVE_STEP - 20);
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

// The keys go in under the plate's edges, above and below: the shadow of an edge is there as soon as they are, and whole once one has gone 24 px in. At rest there is none. Past its first and
// its last row the grid shows the bare plate.
static void its_edges_throw_a_shadow(void)
{
    enum { LOW = POD_LIVE_TOP + 3 * POD_LIVE_STEP };
    static uint16_t px[POD_W * POD_W], rests[POD_W * POD_W];
    fresh();
    N.screen = POD_LIVE;
    people(30);
    const int limit = pod_live_max(30);
    unsigned was = 0;
    for (int y = 0; y <= limit; y++) {
        N.live_y = y;
        render(NOW);
        const int in = y % POD_LIVE_STEP, under = in < POD_LIVE_STEP - in ? in : POD_LIVE_STEP - in;
        const unsigned is = pod_key_read_shade(&S, POD_LIVE_TOP, true);
        CHECK(is == (under >= 24 ? 255 : 255u * (unsigned)under / 24) && is == pod_key_read_shade(&S, LOW, false));
        CHECK(is <= was + 11 && was <= is + 11);   // it never jumps
        was = is;
    }
    // It is the darkest at the edge, and gone 14 px from there. Nothing else gets darker, and nothing lighter.
    N.live_y = 0;
    render(NOW);
    ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, rests);
    for (int low = 0; low < 2; low++) {
        ht_scene_clear(&S, 0);
        pod_key_plate(&S, 0, POD_W, 0);
        pod_key_shade(&S, low ? LOW : POD_LIVE_TOP, !low, 255);
        ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, px);
        long last = -1;
        for (int d = 0; d < 20; d++) {
            const int y = low ? LOW - 1 - d : POD_LIVE_TOP + d;
            long bright = 0;
            for (int x = 0; x < 8; x++) bright += px[y * POD_W + x] >> 5 & 63;   // of the bare plate beside the keys
            CHECK(bright >= last - 4);
            if (d >= 14) CHECK(!memcmp(px + y * POD_W, plate_of(y), POD_W * 2));
            if (d == 0) CHECK(bright * 2 < 8 * 9);
            last = bright;
        }
        for (int y = 0; y < POD_W; y++) if (low ? y < LOW - 14 || y >= LOW : y < POD_LIVE_TOP || y >= POD_LIVE_TOP + 14) CHECK(!memcmp(px + y * POD_W, plate_of(y), POD_W * 2));
    }
    // Pulled past an end by a little: the first row stands so much lower, and over it is the plate and no key.
    for (int low = 0; low < 2; low++) for (int by = 1; by <= POD_GIVE; by++) {
        N.live_y = low ? limit : 0;
        N.away = low ? by : -by;
        render(NOW);
        if (by <= POD_NEARLY) CHECK(F.hit_count >= 9 && F.hits[low ? 8 : 0].action == POD_A_FOLLOW && !strcmp(F.hits[low ? 8 : 0].id, low ? "a29" : "a0"));   // which is as good as at rest
        ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, px);
        for (int d = 0; d < by; d++) for (int x = 0; x < POD_W; x++) CHECK((px[(low ? LOW - 1 - d : POD_LIVE_TOP + d) * POD_W + x] >> 5 & 63) <= 11);   // no key's rim, which shines
    }
    N.away = 0;
}

// The light of a green key that is out of sight comes out under the edge of the plate, in its column and on its side, and calls as the keys do. It goes as the key itself comes into sight.
static void green_keys_out_of_sight(void)
{
    enum { LOW = POD_LIVE_TOP + 3 * POD_LIVE_STEP };
    fresh();
    N.screen = POD_LIVE;
    people(30);
    pod_model_agents_begin(&M);                      // and they are at rest
    for (int i = 0; i < 30; i++) M.agents[i].state = POD_IDLE;
    for (int i = 0; i < 30; i++) pod_model_agent(&M, IDS[i], IDS[i], "claude", "Mac");
    pod_model_agents_end(&M);
    C->ready = C->lines = true;
    static const char *news[] = {"a1", "a29"};       // the middle of the first row, and the right of the last
    pod_model_news(&M, news, 2);
    const int limit = pod_live_max(30);
    N.live_y = 3 * POD_LIVE_STEP;
    settle(NOW);
    for (uint32_t t = 0; t < 4000; t += 33) {
        render(NOW + 1000 + t);
        for (int c = 0; c < 3; c++) {
            const unsigned above = pod_key_read_glow(&S, 12 + 232 * c, POD_LIVE_TOP, true), below = pod_key_read_glow(&S, 12 + 232 * c, LOW, false);
            CHECK((above != 0) == (c == 1) && (below != 0) == (c == 2) && (above | below) <= 255);
            if (c == 1) CHECK(above >= 41);          // it is never quite out
        }
        CHECK(F.blinks && F.hit_count >= 9);
    }
    // While it calls, only that light is drawn anew.
    static ht_scene_t was;
    ht_damage_t d;
    uint32_t t = (NOW / 2000 + 3) * 2000 + 250;
    render(t);
    const unsigned one = pod_key_read_glow(&S, 12 + 232, POD_LIVE_TOP, true);
    was = S;
    render(t + 66);
    CHECK(pod_key_read_glow(&S, 12 + 232, POD_LIVE_TOP, true) < one);
    ht_damage(&was, &S, &d);
    CHECK(d.pixels > 0 && d.pixels <= 2 * 232 * 16);
    // From row to row: the key comes into sight, and what came out under the edge goes, by little and little.
    unsigned last = 255;
    t = (NOW / 2000 + 6) * 2000 + 120;                // the lamps are full
    for (int y = POD_LIVE_STEP; y >= 0; y--) {
        N.live_y = y;
        render(t);
        const unsigned is = pod_key_read_glow(&S, 12 + 232, POD_LIVE_TOP, true);
        CHECK(is <= last && last - is <= 5 && (y == POD_LIVE_STEP ? is == 255 : y <= POD_LIVE_STEP - 60 ? is == 0 : 1));
        last = is;
    }
    N.live_y = limit;
    render(t);
    for (int c = 0; c < 3; c++) CHECK(!pod_key_read_glow(&S, 12 + 232 * c, LOW, false));   // the last row is in sight
    pod_model_news(&M, NULL, 0);
    render(t);
    for (int c = 0; c < 3; c++) CHECK(!pod_key_read_glow(&S, 12 + 232 * c, POD_LIVE_TOP, true) && !F.blinks);
}

// The rows of the name on the one key there is, and that they stand in their places.
static int name_rows(const char *name, const char *row[2])
{
    fresh();
    N.screen = POD_LIVE;
    pod_model_agent(&M, "a", name, "codex", "Mac");
    render(NOW);
    int n = 0, y[2] = {0};
    row[0] = row[1] = "";
    for (int r = 0; r < S.count; r++) {
        const ht_run_t *t = &S.runs[r];
        if (t->pro_kind != K_TEXT || t->y <= POD_LIVE_TOP) continue;
        CHECK(n < 2 && t->pro_font == &ph_sb_24);
        y[n] = t->y + 24 - POD_LIVE_TOP - POD_KEY_FACE;   // their baselines
        row[n++] = t->text;
    }
    CHECK(n == 2 ? y[0] == 33 && y[1] == 59 : !n || y[0] == 49);   // two stand clear of the cap's edge
    return n;
}

// One row where that is enough, else two. It breaks where the longer one is as short as can be, and rather at a space (2026-12-30). What two rows do not hold ends with the last
// whole word, and nothing hangs there; no dots.
static void a_long_name_has_two_rows(void)
{
    static const struct { const char *name, *up, *low; } NAMES2[] = {
        {"docs", "docs", ""}, {" x", "x", ""}, {"  ", "", ""}, {"firmware-pro", "firmware-pro", ""},
        {"checkout-flow redesign", "checkout-flow", "redesign"}, {"payments-integration", "payments-", "integration"}, {"Weekly report for finance", "Weekly report", "for finance"},
        {"Investigate the flaky payment", "Investigate the", "flaky payment"}, {"Shop monitor requests", "Shop monitor", "requests"}, {"docs_of_the_whole_api/v2", "docs_of_the_", "whole_api/v2"},
        {"mobile-release-candidate-build-forty-two", "mobile-", "release"}, {"Internationalisationsgesetz of all", "Internationalis", "of all"},
        {"CheckoutFlowRedesign", "Checkout", "FlowRedesign"}, {"DiskCleanup", "DiskCleanup", ""}, {"PriceList-CheckoutFlowTests", "PriceList-", "CheckoutFlow"},
        {"Thi\xe1\xba\xbft k\xe1\xba\xbf l\xe1\xba\xa1i trang ch\xe1\xbb\xa7", "Thi\xe1\xba\xbft k\xe1\xba\xbf l\xe1\xba\xa1i", "trang ch\xe1\xbb\xa7"}, {"l\xe2\x80\x99\xc3\xa9t\xc3\xa9 indien et plus", "l\xe2\x80\x99\xc3\xa9t\xc3\xa9 indien", "et plus"}};
    const char *row[2];
    for (size_t i = 0; i < sizeof NAMES2 / sizeof NAMES2[0]; i++) {
        (void)name_rows(NAMES2[i].name, row);
        if (strcmp(row[0], NAMES2[i].up) || strcmp(row[1], NAMES2[i].low)) fprintf(stderr, "\"%s\": \"%s\" / \"%s\"\n", NAMES2[i].name, row[0], row[1]);
        CHECK(!strcmp(row[0], NAMES2[i].up) && !strcmp(row[1], NAMES2[i].low));
    }
    CHECK(ht_pro_width(&ph_sb_24, "Internationalis") <= 178 && ht_pro_width(&ph_sb_24, "Internationalisa") > 178);   // to its last whole letter that fits
    srand(24);
    for (int round = 0; round < 3000; round++) {   // whatever they are called: whole words in their order, no wider than the glass, and all of it where that is possible
        static const char *const PARTS[] = {"a", "of", "shop", "Weekly", "integration", "checkout", "international", "WWWWWWWWWW", "\xc4\x91\xc6\xb0\xe1\xbb\x9dng", "v2"};
        char name[CABLE_NAME_MAX] = "", rest[CABLE_NAME_MAX];
        for (int k = 1 + rand() % 6; k; k--) {
            const size_t n = strlen(name);
            snprintf(name + n, sizeof name - n, "%s%c", PARTS[rand() % 10], " -./_  "[rand() % 7]);
        }
        const int n = name_rows(name, row);
        CHECK(n >= 1 && ht_pro_width(&ph_sb_24, row[0]) <= 178 && ht_pro_width(&ph_sb_24, row[1]) <= 178);
        const char *at = name + strspn(name, " ");
        CHECK(!strncmp(at, row[0], strlen(row[0])));
        if (n < 2) continue;
        const char *low = strstr(at + strlen(row[0]), row[1]);
        CHECK(low && row[1][0] != ' ' && row[1][strlen(row[1]) - 1] != ' ' && (strchr(" -./_", low[-1])));
        pod_copy_str(rest, sizeof rest, low + strlen(row[1]));
        if (strspn(rest, " ") < strlen(rest)) CHECK(!strchr("-./_", row[1][strlen(row[1]) - 1]));   // it goes on: nothing hangs at the end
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
        settle(NOW + 100);
        const int lit = C->sending ? -1 : with;   // the key with the light. A note that is on its way has none any more
        for (int i = 0; i < 9; i++) {
            const bool asks = i % 5 == 3, new = i == 7 || i == 2;
            const pod_key_t k = key_of(IDS[i]);
            CHECK(k.green == (i != lit && (lines ? new : asks) ? 255 : 0) && k.depth == (i == lit ? POD_KEY_DOWN : POD_KEY_UP) && k.light == (i == lit ? 255 : 0) && !k.figure == (i == lit));   // the light has its key to itself
        }
        for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_TEXT) CHECK(S.runs[i].fg != ht_rgb(PH_NOTICE1) && strcmp(S.runs[i].text, "?") && strcmp(S.runs[i].text, "Sending") && strcmp(S.runs[i].text, "New"));
        ph_light_paint();
        ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, px);
        for (int i = 0; i < POD_W * POD_W; i++) {   // no point is more red than green by a shade: no amber
            const int r = (px[i] >> 11) * 255 / 31, g = (px[i] >> 5 & 63) * 255 / 63, b = (px[i] & 31) * 255 / 31;
            CHECK(r <= g + 30 || b > g);
        }
    }
}

// The words on an agent's key.
static int words_on(const char *id)
{
    const pod_hit_t *h = hit_of(id);
    int n = 0;
    for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind == K_TEXT && inside(h, &S.runs[i]);
    return n;
}
static bool light_on_a_key(void)
{
    for (int i = 0; i < F.hit_count; i++) if (F.hits[i].action == POD_A_FOLLOW && pod_key_read(&S, F.hits[i].x, F.hits[i].y).light) return true;
    return false;
}
static int imin(int a, int b) { return a < b ? a : b; }
static int imax(int a, int b) { return a > b ? a : b; }
static int more_of(uint16_t a, uint16_t b)   // by how much the brightest of its three colours is brighter
{
    const int r = (a >> 11) - (b >> 11), g = (a >> 5 & 63) - (b >> 5 & 63), l = (a & 31) - (b & 31);
    const int most = r * 255 / 31 > g * 255 / 63 ? r * 255 / 31 : g * 255 / 63;
    return l * 255 / 31 > most ? l * 255 / 31 : most;
}

// The key they are on is the light's alone, and down: no name on it and no figure. The ring stands in the middle of its face. However loud they are, neither it nor its glow reaches the
// edge of the key (the owner, 2026-12-30), and the glass round it gets nothing of it.
static void the_light_has_its_key_to_itself(void)
{
    static uint16_t px[POD_W * POD_W], bare[POD_W * POD_W];
    fresh();
    N.screen = POD_LIVE;
    people(9);
    C->ready = C->lines = true;
    render(NOW);
    const pod_hit_t at = *hit_of("a4");
    const int words = words_on("a4"), cx = at.x + at.w / 2, cy = at.y + POD_KEY_FACE + 15 - 10;   // it is down with its key
    CHECK(words > 0 && !light_on_a_key());
    static ht_scene_t down;
    ht_scene_clear(&down, 0);
    pod_key_plate(&down, 0, POD_W, 0);
    (void)pod_key(&down, at.x, at.y, POD_KEY_DOWN, 0, 0, false);
    ht_raster(&down, (ht_rect_t){0, 0, POD_W, POD_W}, bare);
    C->talk = C->recording = true;
    snprintf(C->line, sizeof C->line, "a4");
    settle(NOW);
    int most = 0;
    for (int loud = 0; loud <= 100; loud += 50) {
        F.mic_level = loud;
        for (uint32_t t = 300; t < 3300; t += 100) {
            render(NOW + t);
            ph_light_paint();
            const pod_key_t k = key_of("a4");
            CHECK(k.light == 255 && !k.figure && !words_on("a4") && !k.green && k.depth == POD_KEY_DOWN && F.moves);
            ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, px);
            int left = POD_W, right = 0, top = POD_W, bottom = 0;
            for (int y = 0; y < POD_W; y++) for (int x = 0; x < POD_W; x++) {
                const uint16_t is = px[y * POD_W + x], was = bare[y * POD_W + x];
                if (y < at.y || y >= at.y + at.h || x < at.x || x >= at.x + at.w) { CHECK(is == was || y > at.y + at.h || y < at.y || x < at.x || x > at.x); continue; }
                if (abs(x - cx) > 72 || abs(y - cy) > 72) CHECK(is == was);
                if (more_of(is, was) < 90) continue;
                left = imin(left, x); right = imax(right, x); top = imin(top, y); bottom = imax(bottom, y);
            }
            CHECK(right - left >= 70 && bottom - top >= 70 && right - left <= 136 && bottom - top <= 130);
            most = imax(most, right - left);
        }
    }
    CHECK(most > 100);
    C->talk = C->recording = false;
    settle(NOW + 9000);
    CHECK(words_on("a4") == words && !light_on_a_key() && !F.moves);
}

// What a press begins, picture by picture. They talk: figure and name go, and the light comes. They press again: it goes, and they come back. A green one that they press stays lit until its agent
// speaks; then its green goes, and only then its light comes. Never is there both.
static void a_key_says_what_is_so(void)
{
    enum { REST, TALK, WAYS, AWAITED, SPEAKS, ENDS, PARTS };   // WAYS: their words are on the way
    static const char *const NEWS[] = {"a4"};
    for (int green = 0; green < 2; green++) {   // the computer has it in its list of the green ones, or not any more
        fresh();
        N.screen = POD_LIVE;
        people(9);
        C->ready = C->lines = true;
        snprintf(C->line, sizeof C->line, "a4");
        pod_model_news(&M, NEWS, green);
        for (int part = REST; part < PARTS; part++) {
            const uint32_t from = NOW + 3000 * (unsigned)part;
            C->talk = part != REST && part != ENDS;
            C->recording = part == TALK;
            C->thinking = part == WAYS || part == AWAITED;
            C->fresh = part == AWAITED;
            C->speaking = part == SPEAKS;
            const bool talks = part == TALK || part == SPEAKS, news = part == AWAITED || (green && !talks);
            pod_key_t was = {0};
            for (uint32_t t = 0; t < 2000; t += 20) {
                render(from + t);
                const pod_key_t k = key_of("a4");
                CHECK(!(k.green && k.light) && !words_on("a4") == !k.figure);
                if (t > 400) CHECK(k.depth == (talks || part == AWAITED ? POD_KEY_DOWN : POD_KEY_UP));
                if (t) CHECK(news ? k.green >= was.green : k.green <= was.green && (talks ? k.light >= was.light : k.light <= was.light));   // one way, and never back
                if (t > 400) CHECK(k.green == (news ? 255 : 0) && k.light == (talks ? 255 : 0) && !k.figure == talks && F.moves == talks);
                if (part == AWAITED) CHECK(!k.green || k.lamp == POD_KEY_LAMPS - 1);   // lit, and it does not blink
                if (t > 400) CHECK(F.blinks == (news && part != AWAITED));
                was = k;
            }
        }
    }
}

// An agent with a pet of its own: that listens in place of the ring while they talk, sends their words once as they hang up, and only then figure and name are back. The ring is
// there while the agent speaks. No name is on that key, and nothing says "Sent". Whatever it shows, the picture has as many runs, and nothing outside of the key changes.
static void its_pet_listens_and_sends(void)
{
    static const char *const PETS[] = {"claude", "codex", "muse", "fo"}, *const MARKS[] = {"cursor", "pi", "nobody-knows-it"};
    static uint16_t px[POD_W * POD_W], bare[POD_W * POD_W];
    for (int e = 0; e < 7; e++) {
        const bool own = e < 4;
        fresh();
        N.screen = POD_LIVE;
        people(9);
        snprintf(M.agents[4].engine, sizeof M.agents[4].engine, "%s", own ? PETS[e] : MARKS[e - 4]);
        C->ready = C->lines = true;
        for (int i = 0; i < 9; i++) pod_model_turn(&M, IDS[i], "done", "", 0, NOW);
        settle(NOW);
        const int runs = S.count, words = words_on("a4");
        const pod_hit_t at = *hit_of("a4");
        ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, bare);
        C->talk = C->recording = true;
        snprintf(C->line, sizeof C->line, "a4");
        for (uint32_t t = 1000; t < 4000; t += 50) {
            render(NOW + t);
            CHECK(S.count == runs && F.moves);
            if (t < 1300) continue;
            CHECK(!words_on("a4") && !key_of("a4").figure && !key_of("a4").light == own);
            CHECK(ph_live_pet(&M, &M.agents[4], NOW + t) == (own ? PH_PET_LISTENS : PH_PET_NONE));
            ph_light_paint();
            ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, px);
            int in = 0, out = 0;
            for (int i = 0; i < POD_W * POD_W; i++) {
                const int x = i % POD_W, y = i / POD_W;
                if (px[i] == bare[i]) continue;
                if (x >= at.x && x < at.x + at.w && y >= at.y && y < at.y + at.h) in++; else out++;
            }
            CHECK(in > 1000 && !out);
        }
        C->recording = false;
        C->speaking = true;   // the agent's turn
        render(NOW + 4000);
        CHECK(key_of("a4").light && S.count == runs && ph_live_pet(&M, &M.agents[4], NOW + 4000) == PH_PET_NONE);
        C->speaking = false;
        C->recording = true;
        settle(NOW + 4100);
        C->talk = C->recording = false;   // they hang up
        C->line[0] = 0;
        snprintf(C->sends, sizeof C->sends, "a4");
        C->sends_at = NOW + 5000;
        uint32_t step = 0;
        const uint32_t whole = pod_pet_steps(M.agents[4].engine, POD_SCENE_SEND, &step) * step;
        CHECK(!own || (whole > 1500 && whole < 3500));
        for (uint32_t t = 0; t < 6000; t += 20) {
            render(NOW + 5000 + t);
            CHECK(S.count == runs && !drawn("Sent"));
            if (own && t < whole) CHECK(!words_on("a4") && !key_of("a4").figure && !key_of("a4").light && F.moves);
            if (t > (own ? whole : 0) + 300) CHECK(words_on("a4") == words && key_of("a4").figure && !key_of("a4").light && !F.moves);
        }
    }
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
        for (int i = 1; i < 4; i++) CHECK(key_of(NEWS[i]).green == 255 && key_of(NEWS[i]).lamp == k.lamp);
        CHECK(F.blinks && !F.moves);
        full += k.lamp == POD_KEY_LAMPS - 1 && was != POD_KEY_LAMPS - 1;
        was = k.lamp;
        // A Pro that draws only when it is told to is never more than a step of the lamp behind.
        if (at >= due) { held = k.lamp; due = at + ph_blink_ms(at + 60000); CHECK(due > at && due <= at + 2000); }
        CHECK(abs(held - k.lamp) <= 9);
        if (at % 2000 > 910) CHECK(k.lamp == 0 && held == 0);
    }
    CHECK(full == 6);
}

// Under a finger a key is all the way down in the same picture. However short the touch, it is down for 190 ms, then half for 60, then up; figure and name go with it. Two may be on their way.
static void a_key_goes_down_and_comes_up(void)
{
    static const int32_t HELD[] = {1, 40, 189, 190, 600, 5000};
    fresh();
    N.screen = POD_LIVE;
    people(9);
    C->ready = C->lines = true;
    render(NOW);
    CHECK(key_of("a1").depth == POD_KEY_UP && !F.moves);
    for (int i = 0; i < 6; i++) {
        const uint32_t from = NOW + 10000 * (unsigned)i;
        snprintf(F.finger, sizeof F.finger, "a1");
        render(from);
        CHECK(key_of("a1").depth == POD_KEY_DOWN && key_of("a2").depth == POD_KEY_UP && !F.moves);
        F.finger[0] = 0;
        const int32_t up = HELD[i] < 190 ? 190 : HELD[i];
        for (int32_t t = HELD[i]; t < up + 100; t++) {
            render(from + (uint32_t)t);
            CHECK(key_of("a1").depth == (t < up ? POD_KEY_DOWN : t < up + 60 ? POD_KEY_HALF : POD_KEY_UP) && F.moves == (t < up + 60));
        }
    }
    snprintf(F.finger, sizeof F.finger, "a1");
    render(NOW + 90000);
    F.finger[0] = 0;
    C->talk = C->recording = true;   // a press to talk: the light comes on the key while that is still down
    snprintf(C->line, sizeof C->line, "a1");
    render(NOW + 90100);
    CHECK(key_of("a1").depth >= POD_KEY_DOWN && (key_of("a1").light || ph_live_pet(&M, pod_model_find(&M, "a1"), NOW + 90100) == PH_PET_LISTENS));
    snprintf(F.finger, sizeof F.finger, "a2");   // and they go on to the next one before the first is up
    render(NOW + 90200);
    CHECK(key_of("a2").depth == POD_KEY_DOWN && key_of("a1").depth >= POD_KEY_DOWN && F.moves);   // which stays down for as long as they talk
    F.finger[0] = 0;
    C->talk = C->recording = false;
    settle(NOW + 90500);
    CHECK(key_of("a2").depth == POD_KEY_UP && key_of("a1").depth == POD_KEY_UP && !F.moves);
    for (int i = 0; i < 3; i++) {    // days later nothing of it comes back
        render(NOW + 90500 + 0x7FFFFFF0u + (unsigned)i * 0x20000000u);
        CHECK(key_of("a2").depth == POD_KEY_UP && key_of("a1").depth == POD_KEY_UP && !F.moves);
    }
    people(14);              // one that was off the glass as it was let go, on another page of them, is up as it comes back
    snprintf(F.finger, sizeof F.finger, "a1");
    render(NOW + 100000);
    CHECK(key_of("a1").depth == POD_KEY_DOWN);
    N.live_y = POD_LIVE_STEP;
    render(NOW + 100030);
    CHECK(!hit_of("a1"));
    F.finger[0] = 0;
    render(NOW + 100060);
    N.live_y = 0;
    render(NOW + 100090);
    CHECK(key_of("a1").depth == POD_KEY_UP && !F.moves);
}

// Before its pictures are unpacked, in the first moment after a start, nothing of Live is drawn, and it is asked for again at once.
// A pinned key has a white bar under its name, clear of a name of two rows. It goes down with the face, and away with the name while the key records or plays.
static const ht_run_t *bar_of(const char *id)
{
    const pod_hit_t *h = hit_of(id);
    for (int i = 0; i < S.count; i++) if (S.runs[i].w == 48 && S.runs[i].pro_height == 5 && inside(h, &S.runs[i])) return &S.runs[i];
    return NULL;
}
static void a_pinned_key_has_its_bar(void)
{
    people(20);
    C->ready = C->lines = true;
    CHECK(pod_pin(&M, "a4") && pod_pin(&M, "a7") && pod_is_pinned(&M, "a4"));
    snprintf(M.agents[4].name, sizeof M.agents[4].name, "Weekly typography grouping");   // both rows go below the line
    pod_live_arrange(&M);
    settle(1000);
    for (int i = 0; i < 9; i++) CHECK(!bar_of(F.hits[i].id) == (i > 1));
    const pod_hit_t *h = hit_of("a4");
    const ht_run_t *b = bar_of("a4");
    CHECK(h->x == 12 && h->y == 78 && b->x == h->x + 92 && b->y == h->y + 156 && b->fg == ht_rgb(0xFFFFFF));
    // Between the letters and the bar there is a row of bare cap at least.
    static uint16_t with[POD_W * POD_W], without[POD_W * POD_W];
    ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, with);
    snprintf(M.agents[4].name, sizeof M.agents[4].name, " ");
    render(1400);
    ht_raster(&S, (ht_rect_t){0, 0, POD_W, POD_W}, without);
    for (int x = 12; x < 244; x++) CHECK(with[(78 + 155) * POD_W + x] == without[(78 + 155) * POD_W + x]);
    snprintf(F.finger, sizeof F.finger, "a4");
    render(1500);
    CHECK(bar_of("a4")->y == h->y + 156 + 15);
    F.finger[0] = 0;
    settle(2000);
    C->talk = C->recording = true;
    snprintf(C->line, sizeof C->line, "a4");
    snprintf(C->direct, sizeof C->direct, "a4");
    settle(3000);
    CHECK(!bar_of("a4") && bar_of("a7"));
    C->talk = C->recording = false;
    C->direct[0] = 0;
    settle(4000);
    CHECK(bar_of("a4"));
    CHECK(pod_pin(&M, "a4"));
    pod_live_arrange(&M);
    settle(5000);
    CHECK(!bar_of("a4") && bar_of("a7"));
}

static void live_waits_for_its_pictures(void)
{
    fresh();
    N.screen = POD_LIVE;
    people(9);
    render(NOW);
    CHECK(!S.count && !F.hit_count && F.moves);
    pod_key_unpack();
    render(NOW + 33);
    CHECK(S.count && F.hit_count >= 9 && !F.moves);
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
        switch (rand() % 13) {
        case 0: snprintf(M.agents[who].name, sizeof M.agents[who].name, "%s %d", NAMES[rand() % 4], step); break;
        case 1: snprintf(M.agents[who].engine, sizeof M.agents[who].engine, "%s", KINDS[rand() % 6]); break;
        case 2: case 3: pod_model_turn(&M, id, rand() % 2 ? "started" : "done", "", 0, now); break;
        case 4: { const char *const ids[] = {IDS[rand() % 9], id}; pod_model_news(&M, ids, rand() % 3); break; }
        case 5: snprintf(F.finger, sizeof F.finger, "%s", rand() % 2 ? IDS[rand() % 9] : ""); break;
        case 6: C->talk = C->recording = rand() % 2; snprintf(C->line, sizeof C->line, "%s", IDS[rand() % 9]); F.mic_level = rand() % 100; break;
        case 7: C->thinking = C->talk && rand() % 2; C->fresh = rand() % 2; C->speaking = C->talk && !C->thinking && rand() % 2; break;
        case 8: N.live_y = rand() % 3 ? rand() % 3 * POD_LIVE_STEP : rand() % 1000; break;
        case 9: pod_model_link(&M, rand() % 4 != 0); C->ready = C->lines = true; break;
        case 10: N.apps_x = rand() % 300; snprintf(N.app, sizeof N.app, "%s", rand() % 3 ? "" : "k1"); break;
        case 11: {   // it glides, or is pulled past an end
            const int limit = pod_live_max(pod_members(&N, &M, NULL)), rests = rand() % (limit / POD_LIVE_STEP + 1) * POD_LIVE_STEP;
            N.live_y = N.app_y = rests;
            N.away = rand() % 3 ? rand() % (limit + 2 * POD_GIVE + 1) - POD_GIVE - rests : 0;
            N.apps_away = rand() % 60 - 30;
            break;
        }
        case 12: snprintf(C->sends, sizeof C->sends, "%s", IDS[rand() % 9]); C->sends_at = now; break;
        default: break;   // only time goes on
        }
        if (N.away) {   // whoever else moved it
            const int limit = pod_live_max(pod_members(&N, &M, NULL)), y = N.app[0] ? N.app_y : N.live_y, at = (y > limit ? limit : y) + N.away;
            if (at < -POD_GIVE || at > limit + POD_GIVE) N.away = 0;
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

// An open note is its own key's, which stays where it is until the note is through. The figure works when its agent does, and not for a note.
static void a_note_is_its_keys(void)
{
    fresh();
    N.screen = POD_LIVE;
    people(9);
    snprintf(M.agents[6].engine, sizeof M.agents[6].engine, "pi");   // one that has no pet: the ring
    snprintf(C->direct, sizeof C->direct, "a6");
    render(NOW);
    const pod_hit_t was = *hit_of("a6");
    CHECK(!works("a6") && key_of("a6").depth == POD_KEY_UP);
    for (int step = 0; step < 3; step++) {
        C->recording = step < 2; C->sending = step == 1; C->sent_until = step == 2 ? NOW + 900 : 0;
        F.mic_level = step ? 0 : 100;
        settle(NOW + 1000 * (unsigned)(step + 1));
        CHECK(!key_of("a6").green && key_of("a6").depth == (step ? POD_KEY_UP : POD_KEY_DOWN) && !light_on_a_key() == (step > 0) && !words_on("a6") == !step && (!step || !works("a6")));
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
    CHECK(words > POD_W && touch == POD_W && F.apps_max > 0);
}

int main(void)
{
    live_waits_for_its_pictures();
    the_light_has_its_key_to_itself();   // first, as on a Pro that starts on Live: before the large light has been drawn
    the_light_has_no_words();
    the_light_listens_as_long_as_it_hears();
    decisions_keep_to_their_rows();
    decisions_say_when_none_waits();
    three_cards_stand_whole();
    a_card_says_whose_what_and_their_pick();
    a_card_has_its_icon();
    urgent_is_the_time_alone();
    long_words_leave_the_time();
    a_long_topic_has_two_lines();
    a_long_advice_has_two_lines();
    live_keeps_to_its_keys();
    live_names_run_to_the_edge();
    its_edges_throw_a_shadow();
    green_keys_out_of_sight();
    a_long_name_has_two_rows();
    green_is_what_is_new();
    the_light_has_its_key_to_itself();
    a_key_says_what_is_so();
    its_pet_listens_and_sends();
    they_blink_together();
    a_key_goes_down_and_comes_up();
    a_pinned_key_has_its_bar();
    what_changed_is_drawn_anew();
    a_note_is_its_keys();
    the_update_screen_fits();
    printf("test_ph_views: %d checks passed\n", checks);
    return 0;
}
