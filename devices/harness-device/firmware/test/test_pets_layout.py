#!/usr/bin/env python3
"""The small pet never covers the grey line under the name (#5142 review): in the machine view a Focus face draws the
app an agent runs in ("Cursor", ht_arc_inner_face) on the curve under its name, and the small pet over a recap, a
question or "Try again" is centred below it. The Christmas twins are taller than today's pets (Claude's small frame
163 rows against 99, Codex's 150 against 112), so centring them under the name alone put the hat on that line.

Drives the real focus.c with Claude and Codex, today's and in season (dial_clock.c), under a short and a long name,
over every step of the pet's loops: the pet's run and the grey line's run are rasterized alone, and no pixel of the
glass is ink in both. Nor does the pet make room by sinking: its ink ends above the recap's card (a recap, a question)
and above the ink of "Try again", so a pet too tall for the room under the line has to be drawn smaller.
"""
import calendar
import os
import subprocess
import tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
native = here / '../main/ui/habitat'
main = here / '../main'

code = r'''
#include "focus.h"
#include "pets.h"
#include "pets_xmas.h"
#include "dial_clock.h"
#include "pet_store.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failed, faces;
#define CHECK(c, ...) do { if (!(c)) { failed++; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); puts(""); } } while (0)

const ht_pet_t *pet_store_lookup(const char *engine) { (void)engine; return NULL; }

static const ht_pet_t *in(const ht_pet_t *set, unsigned n, const char *engine)
{
    for (unsigned i = 0; i < n; i++) if (!strcmp(set[i].engine, engine)) return &set[i];
    return NULL;
}

// Is this run one of the pet's small frames?
static bool pet_frame(const ht_pet_t *pet, const ht_run_t *r)
{
    if (!r->sprite.cells) return false;
    for (unsigned s = 0; s < HT_PET_STATES; s++)
        for (unsigned k = 0; k < ht_pet_steps(pet); k++)
            if (pet->cells[pet->loops[s][k].frame].cells == r->sprite.cells) return true;
    return false;
}

// The run drawn alone over black, in `region`; true where it left ink.
static uint16_t px[466 * 466];
static void ink(const ht_run_t *r, ht_rect_t region, bool *out)
{
    static ht_scene_t t;
    ht_scene_clear(&t, 0);
    t.runs[t.count++] = *r;
    ht_raster(&t, region, px);
    for (int i = 0; i < region.w * region.h; i++) out[i] = px[i] != 0;
}

// The glass rows where the run, drawn alone, left ink: the first and one past the last; both 0 when none.
static void ink_rows(const ht_run_t *r, int *y0, int *y1)
{
    static bool on[466 * 466];
    ht_rect_t b = ht_run_bounds(r);
    ink(r, b, on);
    *y0 = *y1 = 0;
    for (int y = 0; y < b.h; y++)
        for (int x = 0; x < b.w; x++)
            if (on[y * b.w + x]) {
                if (!*y1) *y0 = b.y + y;
                *y1 = b.y + y + 1;
                break;
            }
}

static void face(const char *label, const ht_pet_t *pet, ht_character_face_t f, const char *recap)
{
    static ht_scene_t s;
    static bool chat_ink[466 * 466], pet_ink[466 * 466];
    // Every step of every loop: the face picks its loop, so the step of each is reached at some clock. A state whose
    // step lasts as long as an earlier one's gives the same clocks again.
    for (unsigned st = 0; st < HT_PET_STATES; st++) {
        bool again = false;
        for (unsigned e = 0; e < st; e++) again = again || pet->step_ms[e] == pet->step_ms[st];
        if (again) continue;
        for (unsigned k = 0; k < ht_pet_steps(pet); k++) {
            f.clock_ms = k * pet->step_ms[st] + 1;
            ht_scene_clear(&s, 0);
            ht_focus_face(&s, &f, 0, 0xffff, recap);
            int chat = -1, small = -1;
            for (int i = 0; i < s.count; i++) {
                if (s.runs[i].arc == 3 && !strcmp(s.runs[i].text, f.chat)) chat = i;
                if (small < 0 && pet_frame(pet, &s.runs[i])) small = i;
            }
            CHECK(chat >= 0, "%s: no grey line", label);
            CHECK(small >= 0, "%s at %u ms: not this pet's small frame", label, f.clock_ms);
            if (chat < 0 || small < 0) return;
            faces++;
            // Only where the line has ink can the two share a pixel: its bounds are conservative (the damage's).
            ht_rect_t b = ht_run_bounds(&s.runs[chat]);
            ink(&s.runs[chat], b, chat_ink);
            ink(&s.runs[small], b, pet_ink);
            int both = 0, first = -1;
            for (int i = 0; i < b.w * b.h; i++)
                if (chat_ink[i] && pet_ink[i]) { both++; if (first < 0) first = i; }
            if (both) {
                CHECK(false, "%s at %u ms: the pet covers the grey line on %d px, first at (%d, %d)", label,
                      f.clock_ms, both, b.x + first % b.w, b.y + first / b.w);
                return;   // one line per face
            }
            // Under the pet: the recap's card (drawn right after the pet; an invisible 1 px box without a recap), or
            // the line of a status of its own.
            int p0, p1, below = -1;
            const char *what = NULL;
            ink_rows(&s.runs[small], &p0, &p1);
            if (small + 1 < s.count && s.runs[small + 1].box.h > 1) {
                below = ht_run_bounds(&s.runs[small + 1]).y;
                what = "card";
            } else if (f.status && *f.status)
                for (int i = 0; i < s.count; i++)
                    if (!s.runs[i].arc && !s.runs[i].box.h && !strcmp(s.runs[i].text, f.status)) {
                        int l1;
                        ink_rows(&s.runs[i], &below, &l1);
                        what = f.status;
                    }
            CHECK(what, "%s: nothing under the pet", label);
            if (!what) return;
            if (p1 > below) {
                CHECK(false, "%s at %u ms: the pet reaches %d px into the %s (pet ink rows %d..%d, %s from %d)", label,
                      f.clock_ms, p1 - below, what, p0, p1, what, below);
                return;
            }
        }
    }
}

static const char *const FOUR = "The migration ran on staging and every check passed; the payments service now reads "
                                "the new ledger and the old tables can go next week once the backfill is verified.";
static const char *const RECAPS[4] = {
    "Done.",
    "Done. The tests pass and the branch is pushed for review.",
    "Done. The tests pass and the branch is pushed for review; the deploy waits on your word.",
    FOUR,
};

int main(void)
{
    enum { AT = 50000 };
    dial_clock_test_now(AT);
    const char *names[2] = {"Deploy", "Payments refactor and the long migration"};
    for (int season = 0; season < 2; season++) {
        dial_clock_set(season ? SEASON_EPOCH : BEFORE_EPOCH, 0, AT);
        for (int e = 0; e < 2; e++) {
            const char *en = e ? "codex" : "claude";
            const ht_pet_t *pet = season ? in(ht_pets_xmas, ht_pets_xmas_count, en) : in(ht_pets, ht_pet_count, en);
            CHECK(pet && pet->cells, "%s has no %s pet", en, season ? "Christmas" : "today's");
            if (!pet || !pet->cells) continue;
            for (int n = 0; n < 2; n++) {
                ht_character_face_t base = {.recipient = names[n], .engine = en, .status = "", .activity = "",
                                            .chat = "Cursor", .mood = HT_CHARACTER_IDLE, .foreground = 0xffff};
                char label[96];
                for (int r = 0; r < 4; r++) {
                    ht_character_face_t f = base;
                    f.mood = HT_CHARACTER_DONE;
                    snprintf(label, sizeof label, "%s %s %s name, recap of %d line%s", season ? "Christmas" : "today's",
                             en, n ? "long" : "short", r + 1, r ? "s" : "");
                    face(label, pet, f, RECAPS[r]);
                }
                ht_character_face_t f = base;
                f.asking = true;
                snprintf(label, sizeof label, "%s %s %s name, asking", season ? "Christmas" : "today's", en,
                         n ? "long" : "short");
                face(label, pet, f, "Should I push the branch?");
                f = base;
                f.status = "Try again";
                snprintf(label, sizeof label, "%s %s %s name, Try again", season ? "Christmas" : "today's", en,
                         n ? "long" : "short");
                face(label, pet, f, NULL);
            }
        }
    }
    if (failed) { printf("%d failed\n", failed); return 1; }
    printf("small pets clear of the grey line and of the card or line under them: Claude and Codex, today's and Christmas, %d faces PASS\n", faces);
}
'''

defines = {
    'SEASON_EPOCH': calendar.timegm((2026, 12, 11, 12, 0, 0)),
    'BEFORE_EPOCH': calendar.timegm((2026, 11, 30, 12, 0, 0)),
}
sources = [native / f for f in ('focus.c', 'focus_faces.c', 'focus_marks.c', 'lvgl_fonts.c', 'lvgl_icons.c', 'pets.c',
                                'pets_xmas.c', 'character_motion.c', 'character_layout.c', 'terminal.c', 'fonts.c')]
sources += [main / 'dial_clock.c', main / 'elapsed.c']
with tempfile.TemporaryDirectory(prefix='harness-pets-layout-') as directory:
    out = Path(directory)
    (out / 'test.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
        '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'),
        *(f'-D{k}={v}' for k, v in defines.items()),
        '-I', str(native), '-I', str(main), str(out / 'test.c'), *map(str, sources), '-o', str(out / 'test'), '-lm'],
        check=True)
    subprocess.run([str(out / 'test')], check=True)
