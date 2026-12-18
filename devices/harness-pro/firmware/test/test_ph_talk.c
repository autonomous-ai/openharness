// Pets voice screens for an engine without a pet (cursor, kilo): the round's effect alone (7 wave bars listening, 3 sparkles sending); a pet engine is unchanged.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pod/home/ph.h"
#include "pod/pod_draw.h"
#include "pod/pod_nav.h"
#include "pod/pod_pet.h"
#include "pro_canvas.h"

static int checks;
#define CHECK(c) do { if (!(c)) { fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); abort(); } checks++; } while (0)
enum { K_TEXT = 1, K_RECT = 2, K_IMAGE = 3, K_RECT_AA = 4 };

static ht_scene_t S;
static pod_out_frame_t F;
static pod_model_t M;
static pod_nav_t N;

static void talk(const char *id, bool sending, uint32_t now)
{
    memset(&F, 0, sizeof F);
    ht_scene_clear(&S, ht_rgb(PH_GROUND));
    F.scene = &S;
    pod_nav_init(&N);
    N.depth = 3; N.stack[0].view = POD_V_TABS; N.stack[1].view = POD_V_TAB; snprintf(N.stack[1].tab_id, SWARM_ID_MAX, "t0");
    N.stack[2].view = POD_V_TALK; snprintf(N.stack[2].agent, ID_MAX, "%s", id);
    N.talk_started_ms = 1000; N.sending = sending; N.send_started_ms = 1000;
    F.mic_level = 3;
    ph_view_talk(&F, &N, &M, now);
}
static const uint8_t T[15][7] = {   // the round's WAVE (focus.c), copied here so a typo in the firmware copy shows
    {1,6,10,14,8,3,1},{1,6,10,13,6,3,0},{2,6,9,11,5,2,0},{2,6,8,9,4,2,1},{2,6,7,7,3,2,1},{2,5,5,6,3,3,1},{1,4,4,5,4,4,1},{1,3,3,5,5,4,2},
    {1,2,3,6,6,5,2},{1,2,4,8,7,6,2},{1,2,4,10,9,6,2},{0,2,6,12,9,6,1},{0,3,7,14,10,6,1},{1,4,8,15,9,5,1},{1,5,9,15,9,4,1}};
static int bars(const ht_run_t **out)
{
    int n = 0;
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == K_RECT_AA && S.runs[i].w == 9 && S.runs[i].fg == ht_rgb(0x00FF2F)) out[n++] = &S.runs[i];
    return n;
}
static int sparks(const ht_run_t **out)   // the sending sparkles: 62 x 74 images
{
    int n = 0;
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_IMAGE && S.runs[i].bitmap.width == 62 && S.runs[i].bitmap.height == 74) out[n++] = &S.runs[i];
    return n;
}
static int others(void)   // bar / triangle / cell / arc runs
{
    int n = 0;
    for (int i = 0; i < S.count; i++) n += S.runs[i].pro_kind >= POD_KIND_BASE;
    return n;
}

// scene_any_agent: the listening (sending) screen drawn for an engine and name alone is the frame agent's screen, run for run and hit for hit.
static ht_scene_t S2;
static pod_out_frame_t F2;
static void scene(const char *engine, const char *name, bool sending, uint32_t now)
{
    memset(&F2, 0, sizeof F2);
    memset(&S2, 0, sizeof S2);
    ht_scene_clear(&S2, ht_rgb(PH_GROUND));
    F2.scene = &S2;
    F2.mic_level = 3;
    ph_talk_scene(&F2, engine, name, sending, 1000, now);
}
static void scene_any_agent(void)
{
    const struct { const char *id, *engine, *name; } who[] = { {"x", "codex", "backend"}, {"c", "cursor", "cursor-app"}, {"p", "claude", "payments"} };
    for (int w = 0; w < 3; w++)
        for (int sending = 0; sending < 2; sending++)
            for (uint32_t now = 4000; now < 4400; now += 130) {
                memset(&S, 0, sizeof S);
                talk(who[w].id, sending, now);
                scene(who[w].engine, who[w].name, sending, now);
                CHECK(S2.background == S.background && S2.count == S.count && S.count > 0);
                CHECK(!memcmp(S2.runs, S.runs, sizeof S.runs[0] * S.count));
                CHECK(F2.hit_count == F.hit_count && !memcmp(F2.hits, F.hits, sizeof F.hits[0] * F.hit_count));
                CHECK(ph_talk_scene_next_ms(who[w].engine, who[w].name, sending, 1000, now) == ph_talk_next_ms(&N, &M, now));
            }
    // an engine with no pet, off the roster: the name and the effect alone
    scene("nopet", "someone", false, 5000);
    S = S2;   // bars() and others() read S
    const ht_run_t *b[16];
    CHECK(bars(b) == 7 && others() == 0 && S2.count == 8);
    CHECK(F2.hit_count == 1 && F2.hits[0].action == POD_A_TALK && F2.hits[0].w == POD_W);
    scene("nopet", "someone", true, 5000);
    CHECK(F2.hit_count == 0);
    // sending never has the hit, pet or not
    scene("codex", "backend", true, 5000);
    CHECK(F2.hit_count == 0);
    // nobody: the black ground alone
    scene("codex", NULL, false, 5000);
    CHECK(S2.count == 0 && S2.background == ht_rgb(0x000000) && F2.hit_count == 0);
    scene("codex", "", false, 5000);
    CHECK(S2.count == 0 && S2.background == ht_rgb(0x000000) && F2.hit_count == 0);
}

// ---- the words while you speak (#5666) ----
// Talk with live words: N as talk() leaves it, then the words, drawn again.
static void live(const char *id, bool sending, uint32_t now, const char *text, int stable, bool batch, bool final)
{
    talk(id, sending, now);
    N.live.n = 3;
    snprintf(N.live.text, sizeof N.live.text, "%s", text);
    N.live.stable = (uint16_t)stable;
    N.live.batch = batch;
    N.live.final = final;
    N.live.final_ms = 2000;
    memset(&F, 0, sizeof F);
    ht_scene_clear(&S, ht_rgb(PH_GROUND));
    F.scene = &S;
    ph_view_talk(&F, &N, &M, now);
}
// The words' runs: ph_rg_36 text at x >= 60 below the name, in order. ink/muted count each colour.
static int word_runs(const ht_run_t **out, int *ink, int *muted)
{
    int n = 0;
    *ink = *muted = 0;
    for (int i = 0; i < S.count; i++) {
        const ht_run_t *r = &S.runs[i];
        if (r->pro_kind != K_TEXT || r->y < 150) continue;
        out[n++] = r;
        if (r->fg == ht_rgb(PH_INK)) (*ink)++;
        else if (r->fg == ht_rgb(PH_MUTED)) (*muted)++;
        else CHECK(0);
    }
    return n;
}
static int dots(const ht_run_t **out)   // the three 12 px muted dots
{
    int n = 0;
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_RECT_AA && S.runs[i].w == 12 && S.runs[i].pro_height == 12 && S.runs[i].fg == ht_rgb(PH_MUTED)) out[n++] = &S.runs[i];
    return n;
}
static bool talk_hit_last(void) { return F.hit_count && F.hits[F.hit_count - 1].action == POD_A_TALK && F.hits[F.hit_count - 1].w == POD_W; }

static void live_words(void)
{
    const ht_run_t *w[40], *d[8];
    int ink, muted;
    const int lead = (46 - ph_rg_36.height) / 2;
    // the first words (the mockup's 02): from y 250, the confirmed bytes in ink and the rest grey after them, wrapped within
    // 600 px; the talk hit stays, no dots
    live("p", false, 4000, "Open a new pull request for the login", 23, false, false);
    CHECK(word_runs(w, &ink, &muted) == 3 && ink == 1 && muted == 2);
    CHECK(!strcmp(w[0]->text, "Open a new pull request") && !strcmp(w[1]->text, " for the") && !strcmp(w[2]->text, "login"));
    CHECK(w[0]->x == 60 && w[0]->y == 250 + lead && w[1]->y == w[0]->y && w[1]->x == 60 + ht_pro_width(&ph_rg_36, "Open a new pull request"));
    CHECK(w[2]->x == 60 && w[2]->y == w[0]->y + 46);
    CHECK(dots(d) == 0 && talk_hit_last());
    // the pet at 1x, its ink from y 84 (Claude's pixel art: cells of zoom 8)
    int top = 720;
    for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == POD_CELL) { CHECK(S.runs[i].radius == 8); if (S.runs[i].y < top) top = S.runs[i].y; }
    CHECK(top < 250);
    // three rows: wrapped within 600 px, 46 px apart
    const char *three = "Open a new pull request for the login fix and run the tests again before";
    live("p", false, 4000, three, 52, false, false);
    const int n3 = word_runs(w, &ink, &muted);
    CHECK(n3 >= 3 && ink >= 1 && muted >= 1);
    for (int i = 0; i < n3; i++) CHECK(w[i]->x + ht_pro_width(&ph_rg_36, w[i]->text) <= 660 + 1 && (w[i]->y - 250 - lead) % 46 == 0);
    const int last_y = w[n3 - 1]->y - lead;
    CHECK(last_y == 250 + 2 * 46);
    // stopped (finalizing): all of it ink, three dots 22 px under the last row, no hit
    live("p", true, 4000, three, 52, false, false);
    CHECK(word_runs(w, &ink, &muted) == 3 && muted == 0 && ink == 3);
    CHECK(dots(d) == 3 && d[0]->y == last_y + 46 + 22 && d[0]->x == 64 && d[1]->x == 88 && d[2]->x == 112 && F.hit_count == 0);
    // the stream failed (batch): the confirmed words stay ink, the rest grey, and the dots; nothing confirmed: all grey
    live("p", true, 4000, three, 52, true, false);
    CHECK(word_runs(w, &ink, &muted) >= 3 && ink >= 1 && muted >= 1 && dots(d) == 3);
    live("p", false, 4000, three, 0, true, false);
    CHECK(word_runs(w, &ink, &muted) == 3 && ink == 0 && muted == 3 && dots(d) == 3 && talk_hit_last());   // still recording: the tap stops it
    // long: the newest row ends at y 600, the older scroll out under the top fade; at most 8 rows drawn
    char longer[POD_LIVE_BYTES];
    snprintf(longer, sizeof longer, "%s %s %s %s %s %s", three, three, three, three, three, "ping me when it is green");
    live("p", false, 4000, longer, (int)strlen(longer) - 24, false, false);
    const int nl = word_runs(w, &ink, &muted);
    int rows = 0, prev_y = -1;
    for (int i = 0; i < nl; i++) if (w[i]->y != prev_y) { rows++; prev_y = w[i]->y; }
    CHECK(rows == 8 && w[nl - 1]->y - lead + 46 == 600 && w[0]->y - lead < 250 && w[0]->y - lead + 46 > 250);
    int cover = 0;
    for (int i = 0; i < S.count; i++) cover += S.runs[i].pro_kind == K_RECT && S.runs[i].x == 60 && S.runs[i].y == 250 - 36 && S.runs[i].w == 600;
    CHECK(cover == 1);
    live("p", true, 4000, longer, 0, false, false);
    CHECK(dots(d) == 3 && d[0]->y == 600 + 22);
    // a word wider than a row, and the most bytes: every run whole letters under a run's bytes, nothing past x 660
    char wide[POD_LIVE_BYTES];
    for (int i = 0; i < 170 * 3; i += 3) memcpy(wide + i, "\xe1\xbb\x9f", 3);
    wide[170 * 3] = 0;   // 170 three-byte letters, 510 B
    live("p", false, 4000, wide, 255, false, false);
    const int nw = word_runs(w, &ink, &muted);
    CHECK(nw >= 4 && ink >= 1 && muted >= 1);
    for (int i = 0; i < nw; i++) CHECK(strlen(w[i]->text) < HT_TEXT_BYTES && strlen(w[i]->text) % 3 == 0 && w[i]->x + ht_pro_width(&ph_rg_36, w[i]->text) <= 661);
    // the final words: all ink and no dots for POD_LIVE_FINAL_MS (final_ms 2000), then today's sent scene, run for run
    live("p", true, 2000 + POD_LIVE_FINAL_MS - 1, three, 0, false, true);
    CHECK(word_runs(w, &ink, &muted) == 3 && muted == 0 && dots(d) == 0);
    CHECK(ph_talk_next_ms(&N, &M, 2000 + POD_LIVE_FINAL_MS - 1) == 1 && ph_talk_next_ms(&N, &M, 2100) <= 300);
    live("p", true, 2000 + POD_LIVE_FINAL_MS, three, 0, false, true);
    scene("claude", "payments", true, 2000 + POD_LIVE_FINAL_MS);
    CHECK(S2.count == S.count && !memcmp(S2.runs, S.runs, sizeof S.runs[0] * S.count) && F.hit_count == 0);
    // no pet: the wave at 0.6x where the pet was (6 px bars on a 21 px pitch, centred on y 149), the sparkles once stopped
    live("c", false, 5 * 1200, three, 10, false, false);
    int small = 0;
    for (int i = 0; i < S.count; i++)
        if (S.runs[i].pro_kind == K_RECT_AA && S.runs[i].w == 6 && S.runs[i].fg == ht_rgb(0x00FF2F)) {
            CHECK(S.runs[i].x + 3 == 360 + (small - 3) * 21 && S.runs[i].y + S.runs[i].pro_height / 2 == 149);
            small++;
        }
    CHECK(small == 7 && word_runs(w, &ink, &muted) >= 2 && talk_hit_last());
    live("c", true, 3015, three, 10, false, false);
    const ht_run_t *sp[8];
    CHECK(sparks(sp) == 3 && sp[0]->x + 31 == 360 - 84 && sp[2]->x + 31 == 360 + 84 && sp[1]->y == 149 - 37 && dots(d) == 3);
    // a partial with no words (a stream that never opened says batch with none): today's listening screen, run for run
    live("p", false, 4000, "", 0, true, false);
    scene("claude", "payments", false, 4000);
    CHECK(S2.count == S.count && !memcmp(S2.runs, S.runs, sizeof S.runs[0] * S.count) && talk_hit_last());
    // the same text twice is wrapped once and drawn the same
    live("p", false, 4000, three, 52, false, false);
    const int c1 = S.count;
    live("p", false, 4000, three, 52, false, false);
    CHECK(S.count == c1);
}

int main(void)
{
    pod_model_reset(&M);
    pod_model_agents_begin(&M);
    pod_model_agent(&M, "c", "cursor-app", "cursor", "Mac");
    pod_model_agent(&M, "k", "kilo-agent", "kilo", "Mac");
    pod_model_agent(&M, "p", "payments", "claude", "Mac");
    pod_model_agent(&M, "x", "backend", "codex", "Mac");
    pod_model_agents_end(&M);
    CHECK(!pod_pet_for("cursor") && !pod_pet_for("kilo") && pod_pet_for("claude"));

    const char *ids[] = {"c", "k"};
    for (int e = 0; e < 2; e++) {
        // listening at two clocks: frames 0 and 7
        const uint32_t clocks[2] = {5 * 1200 + 0, 5 * 1200 + 7 * 80 + 10};
        int runs0 = 0;
        for (int c = 0; c < 2; c++) {
            talk(ids[e], false, clocks[c]);
            const ht_run_t *b[16];
            CHECK(bars(b) == 7);
            const int frame = (int)((clocks[c] / 80) % 15);
            for (int k = 0; k < 7; k++) {
                int h = T[frame][k] * 187 / 15; if (h < 6) h = 6;
                CHECK(b[k]->w == 9 && b[k]->pro_height == h && b[k]->radius == 4);
                CHECK(b[k]->x + 4 == 360 + (k - 3) * 35);
                CHECK(b[k]->y + h / 2 == 360);
            }
            CHECK(sparks((const ht_run_t *[8]){0}) == 0 && others() == 0);
            CHECK(S.background == ht_rgb(0x000000));   // the Max's black (#4900)
            int names = 0;
            for (int i = 0; i < S.count; i++) names += S.runs[i].pro_kind == K_TEXT;
            CHECK(names == 1 && S.runs[S.count - 8].pro_kind == K_TEXT);   // the name, then the 7 bars; no caption, logo or dots
            CHECK(F.hit_count && F.hits[F.hit_count - 1].action == POD_A_TALK && F.hits[F.hit_count - 1].w == POD_W);
            if (!c) runs0 = S.count; else CHECK(S.count == runs0);   // same run count between frames
            CHECK(pod_view_next_ms(&N, &M, clocks[c]) == 80 - clocks[c] % 80);
        }
        CHECK(pod_view_next_ms(&N, &M, 160) == 80 && pod_view_next_ms(&N, &M, 199) == 41);

        // sending: the lit sparkle steps every 200 ms
        int prev = -1;
        for (int step = 0; step < 4; step++) {
            uint32_t now = 3000 + step * 200 + 15;
            talk(ids[e], true, now);
            const ht_run_t *sp[8];
            CHECK(sparks(sp) == 3);
            int lit = -1;
            for (int i = 0; i < 3; i++) {
                const ht_pro_bitmap_t *b = &sp[i]->bitmap;
                CHECK(b->alpha && b->alpha[0] == 0 && b->alpha[37 * 62 + 31] == 255);   // a clear corner, a solid heart
                if (b->pixels[0] == ht_rgb(0x00FF2F)) { CHECK(lit < 0); lit = i; }
                else CHECK(b->pixels[0] == ht_rgb(PH_INK) && b->pixels[62 * 74 - 1] == ht_rgb(PH_INK));   // full-strength ink
                CHECK(sp[i]->x + 31 == 360 + (i - 1) * 102 && sp[i]->y == 360 - 37);   // boxes centred on a 102 px pitch at y 360
            }
            CHECK(lit == (int)((now / 200) % 3));
            if (prev >= 0) CHECK(lit == (prev + 1) % 3);
            CHECK(sp[lit]->bitmap.pixels != sp[(lit + 1) % 3]->bitmap.pixels);   // a different run, so the step is damaged
            prev = lit;
            const ht_run_t *b[16];
            CHECK(bars(b) == 0 && others() == 0 && F.hit_count == 0);
            int names = 0;
            for (int i = 0; i < S.count; i++) names += S.runs[i].pro_kind == K_TEXT;
            CHECK(names == 1);   // the name only
            CHECK(pod_view_next_ms(&N, &M, now) == 200 - now % 200);
        }
        talk(ids[e], true, 3015); int n1 = S.count;
        talk(ids[e], true, 3215); CHECK(S.count == n1);
    }

    // a pet engine is unchanged: no bars, no sparkles
    for (int sending = 0; sending < 2; sending++) {
        talk("p", sending, 4000);
        const ht_run_t *b[16];
        CHECK(bars(b) == 0);
        CHECK(sparks((const ht_run_t *[8]){0}) == 0);
        CHECK(pod_pet_has("claude", sending ? POD_SCENE_SEND : POD_SCENE_LISTEN));
        CHECK(pod_view_next_ms(&N, &M, 4000) == ph_talk_next_ms(&N, &M, 4000));
    }
    // Codex's HD robot is drawn at exactly 8 (stored at the size it is shown); Claude's pixel art is doubled pixels at 2x. Both stand on the same floor.
    for (int sending = 0; sending < 2; sending++) {
        int hd = 0, plain = 0;
        talk("x", sending, 4000);
        for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == POD_CELL) { CHECK(S.runs[i].radius == 8 && S.runs[i].text[1] == 0); hd++; }
        talk("p", sending, 4000);
        for (int i = 0; i < S.count; i++) if (S.runs[i].pro_kind == POD_CELL && S.runs[i].radius == 16) { plain++; CHECK(S.runs[i].text[1] == 0); }
        CHECK(hd >= 1 && plain >= 1);
    }
    scene_any_agent();
    live_words();
    printf("test_ph_talk: %d checks passed\n", checks);
    return 0;
}
