// pro_bench.c, the beep bench build's screen (#4851): where the Play and Stop buttons sit on the 720 x 720 glass, what a
// tap on each does to the loop's state, and what the screen says.
#include "app/pro_bench.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

#include "pro_font_type.h"

static ht_scene_t s_scene;

static int cx(ht_rect_t r) { return r.x + r.w / 2; }
static int cy(ht_rect_t r) { return r.y + r.h / 2; }

// A whole tap: the press does nothing by itself, the release acts.
static pro_bench_action_t tap(pro_bench_t *b, int x, int y)
{
    assert(pro_bench_touch(b, true, x, y) == PRO_BENCH_KEEP);
    return pro_bench_touch(b, false, x, y);
}

static bool drawn(const pro_bench_t *b, const char *text)
{
    ht_scene_clear(&s_scene, 0);
    pro_bench_draw(b, &s_scene);
    for (int i = 0; i < s_scene.count; i++)
        if (!strcmp(s_scene.runs[i].text, text)) return true;
    return false;
}

static void test_buttons_on_the_glass(void)
{
    const ht_rect_t play = pro_bench_button_rect(PRO_BENCH_PLAY), stop = pro_bench_button_rect(PRO_BENCH_STOP);
    // Large, on the glass, apart.
    assert(play.w >= 300 && play.h >= 120 && stop.w >= 300 && stop.h >= 120);
    assert(play.x >= 0 && play.y >= 0 && play.x + play.w <= HT_WIDTH && play.y + play.h <= HT_HEIGHT);
    assert(stop.x >= 0 && stop.y >= 0 && stop.x + stop.w <= HT_WIDTH && stop.y + stop.h <= HT_HEIGHT);
    assert(play.y + play.h < stop.y || stop.y + stop.h < play.y);

    assert(pro_bench_hit(cx(play), cy(play)) == PRO_BENCH_PLAY);
    assert(pro_bench_hit(cx(stop), cy(stop)) == PRO_BENCH_STOP);
    // Edges: the first and last pixel are in, one past is out.
    assert(pro_bench_hit(play.x, play.y) == PRO_BENCH_PLAY);
    assert(pro_bench_hit(play.x + play.w - 1, play.y + play.h - 1) == PRO_BENCH_PLAY);
    assert(pro_bench_hit(play.x - 1, cy(play)) == PRO_BENCH_NONE);
    assert(pro_bench_hit(play.x + play.w, cy(play)) == PRO_BENCH_NONE);
    assert(pro_bench_hit(cx(stop), stop.y + stop.h) == PRO_BENCH_NONE);
    // Between the buttons, the corners, off the glass.
    const int top = play.y < stop.y ? play.y + play.h : stop.y + stop.h;
    const int bottom = play.y < stop.y ? stop.y : play.y;
    assert(pro_bench_hit(HT_WIDTH / 2, (top + bottom) / 2) == PRO_BENCH_NONE);
    assert(pro_bench_hit(0, 0) == PRO_BENCH_NONE);
    assert(pro_bench_hit(HT_WIDTH - 1, HT_HEIGHT - 1) == PRO_BENCH_NONE);
    assert(pro_bench_hit(-5, cy(play)) == PRO_BENCH_NONE);
}

static void test_play_and_stop(void)
{
    const ht_rect_t play = pro_bench_button_rect(PRO_BENCH_PLAY), stop = pro_bench_button_rect(PRO_BENCH_STOP);
    pro_bench_t b = {0};
    assert(!b.running);
    // Stop while stopped: nothing.
    assert(tap(&b, cx(stop), cy(stop)) == PRO_BENCH_KEEP);
    assert(!b.running);
    // Play starts the loop.
    assert(tap(&b, cx(play), cy(play)) == PRO_BENCH_START);
    assert(b.running);
    // Play while running never starts a second loop.
    assert(tap(&b, cx(play), cy(play)) == PRO_BENCH_KEEP);
    assert(b.running);
    // Stop ends it.
    assert(tap(&b, cx(stop), cy(stop)) == PRO_BENCH_HALT);
    assert(!b.running);
    assert(tap(&b, cx(stop), cy(stop)) == PRO_BENCH_KEEP);
    // And Play starts it again.
    assert(tap(&b, cx(play), cy(play)) == PRO_BENCH_START);
    assert(b.running);
}

static void test_release_acts_only_inside_the_pressed_button(void)
{
    const ht_rect_t play = pro_bench_button_rect(PRO_BENCH_PLAY), stop = pro_bench_button_rect(PRO_BENCH_STOP);
    pro_bench_t b = {0};
    // Pressed on Play, slid to Stop and released there: neither acts.
    assert(pro_bench_touch(&b, true, cx(play), cy(play)) == PRO_BENCH_KEEP);
    assert(pro_bench_touch(&b, true, cx(stop), cy(stop)) == PRO_BENCH_KEEP);
    assert(pro_bench_touch(&b, false, cx(stop), cy(stop)) == PRO_BENCH_KEEP);
    assert(!b.running);
    // Pressed beside the buttons, released on Play: nothing.
    assert(pro_bench_touch(&b, true, 0, 0) == PRO_BENCH_KEEP);
    assert(pro_bench_touch(&b, false, cx(play), cy(play)) == PRO_BENCH_KEEP);
    assert(!b.running);
    // A release with no press before it (the contact began before the bench saw it): nothing.
    assert(pro_bench_touch(&b, false, cx(play), cy(play)) == PRO_BENCH_KEEP);
    assert(!b.running);
    // Pressed on Play, moved within it, released inside: starts.
    assert(pro_bench_touch(&b, true, cx(play), cy(play)) == PRO_BENCH_KEEP);
    assert(pro_bench_touch(&b, true, play.x + 2, play.y + 2) == PRO_BENCH_KEEP);
    assert(pro_bench_touch(&b, false, play.x + 2, play.y + 2) == PRO_BENCH_START);
    assert(b.running);
}

// Whether a glyph puts any ink down. The 32/42/56 atlases are sparse (scripts/gen_fonts.py SPARSE): all but a few marks
// are a run of zeros there, so a word set in them is a run on the scene and blank on the glass.
static bool inked(const ht_pro_font_t *f, unsigned char c)
{
    assert(c >= f->first && c <= f->last);
    const ht_pro_glyph_t *g = &f->glyphs[c - f->first];
    const size_t nibbles = (size_t)g->width * (g->rows ? g->rows : f->height);
    for (size_t i = 0; i < (nibbles + 1) / 2; i++)
        if (f->alpha[g->offset + i]) return true;
    return false;
}

// Every letter of every word on the screen draws: the title, both labels and the status.
static void assert_text_inked(const pro_bench_t *b)
{
    ht_scene_clear(&s_scene, 0);
    pro_bench_draw(b, &s_scene);
    int words = 0;
    for (int i = 0; i < s_scene.count; i++) {
        const ht_run_t *r = &s_scene.runs[i];
        if (!r->pro_font) continue;
        words++;
        for (const char *p = r->text; *p; p++)
            if (*p != ' ') assert(inked(r->pro_font, (unsigned char)*p));
    }
    assert(words == 4);
}

static void test_screen(void)
{
    pro_bench_t b = {0};
    assert(drawn(&b, "Play") && drawn(&b, "Stop"));
    assert(drawn(&b, PRO_BENCH_STOPPED_TEXT) && !drawn(&b, PRO_BENCH_RUNNING_TEXT));
    assert_text_inked(&b);
    b.running = true;
    assert(drawn(&b, "Play") && drawn(&b, "Stop"));
    assert(drawn(&b, PRO_BENCH_RUNNING_TEXT) && !drawn(&b, PRO_BENCH_STOPPED_TEXT));
    assert_text_inked(&b);
}

int main(void)
{
    test_buttons_on_the_glass();
    test_play_and_stop();
    test_release_acts_only_inside_the_pressed_button();
    test_screen();
    printf("pro_bench: buttons, states and screen OK\n");
    return 0;
}
