#!/usr/bin/env python3
"""Christmas on the round dial (#5142, task 3): from 1 to 25 December by the dial's local date (dial_clock.c), Claude
and Codex wear their ht_pets_xmas twins (pets_xmas.c) on every Focus face, through focus.c's one pet_for(). A custom
pack still wins, Fo and Muse never change, and with no clock frame yet there is no season.

Drives the real focus.c, pets.c, pets_xmas.c and dial_clock.c: the date through dial_clock_set, as the cable's clock
frame does; which pet a face shows is told by the frame its sprite run points at. pet_store_lookup is stubbed here (a
"held pack" for one engine), so a custom pack needs no HPET parse.
"""
import calendar
import os
import subprocess
import tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
native = here / '../main/ui/habitat'
main = here / '../main'

OFFSET = 420   # minutes east of UTC: the dial's local date is not the UTC one


def local_epoch(y, mo, d, h=0, mi=0):
    """The UTC epoch of a local wall time at OFFSET."""
    return calendar.timegm((y, mo, d, h, mi, 0)) - OFFSET * 60


code = r'''
#include "focus.h"
#include "pets.h"
#include "pets_xmas.h"
#include "dial_clock.h"
#include "pet_store.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { CLOCK = 4321 };   // the face's pet clock: any running value
static int failed;
#define CHECK(c, ...) do { if (!(c)) { failed++; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); puts(""); } } while (0)

// A held pack: pet_store_lookup gives `custom_pet` for `custom_engine` only, as pet_store.c gives an engine's own pack.
static const char *custom_engine;
static const ht_pet_t *custom_pet;
const ht_pet_t *pet_store_lookup(const char *engine)
{
    return custom_engine && engine && !strcmp(engine, custom_engine) ? custom_pet : NULL;
}

static const ht_pet_t *in(const ht_pet_t *set, unsigned n, const char *engine)
{
    for (unsigned i = 0; i < n; i++) if (!strcmp(set[i].engine, engine)) return &set[i];
    return NULL;
}
#define TODAY(e) in(ht_pets, ht_pet_count, e)
#define XMAS(e) in(ht_pets_xmas, ht_pets_xmas_count, e)

// The frame a face of `pet` draws at CLOCK: resting (no recap), its relaxing scene; over a recap, its small self.
static const ht_cell_frame_t *frame_of(const ht_pet_t *pet, bool recap)
{
    if (!recap) {
        const ht_pet_scene_t *sc = pet->relaxing_scene;
        return &sc->frames[sc->loop[(CLOCK / sc->step_ms) % sc->steps]];
    }
    unsigned step = (CLOCK / pet->step_ms[HT_PET_IDLE]) % ht_pet_steps(pet);
    return &pet->cells[pet->loops[HT_PET_IDLE][step].frame];
}

static bool drawn(const char *engine, bool recap, const ht_cell_frame_t *fr)
{
    static ht_scene_t s;
    ht_character_face_t f = {.recipient = "Deploy", .engine = engine, .mood = HT_CHARACTER_IDLE, .clock_ms = CLOCK};
    ht_scene_clear(&s, 0);
    ht_focus_face(&s, &f, 0, 0xffff, recap ? "Done." : NULL);
    for (int i = 0; i < s.count; i++)
        if (s.runs[i].sprite.cells && s.runs[i].sprite.cells == fr->cells) return true;
    return false;
}

// The face of `engine` shows `want`'s frames, resting and over a recap, and none of the other pets it could be.
static void shows(const char *engine, const ht_pet_t *want, const char *why)
{
    const ht_pet_t *could[] = {TODAY(engine), XMAS(engine), custom_pet};
    for (int recap = 0; recap < 2; recap++) {
        CHECK(drawn(engine, recap, frame_of(want, recap)), "%s %s: %s's %s frame is not drawn", why, engine,
              want == XMAS(engine) ? "the Christmas pet" : want == custom_pet ? "the custom pack" : "today's pet",
              recap ? "small" : "relaxing");
        for (unsigned k = 0; k < sizeof could / sizeof *could; k++)
            if (could[k] && could[k] != want && frame_of(could[k], recap)->cells != frame_of(want, recap)->cells)
                CHECK(!drawn(engine, recap, frame_of(could[k], recap)), "%s %s: pet %u of [today, Christmas, custom] "
                      "is drawn (%s)", why, engine, k, recap ? "small" : "relaxing");
    }
}

static void everyone(bool season, const char *why)
{
    for (int i = 0; i < 2; i++) {
        const char *e = i ? "codex" : "claude";
        CHECK(XMAS(e) != NULL, "%s has no Christmas twin", e);
        if (!XMAS(e)) continue;
        shows(e, season ? XMAS(e) : TODAY(e), why);
        // A custom pack for the engine wins over both.
        custom_engine = e;
        shows(e, custom_pet, why);
        custom_engine = NULL;
    }
    // Fo and Muse are today's, in season or not.
    CHECK(!XMAS("fo") && !XMAS("muse"), "Fo or Muse has a Christmas twin");
    shows("fo", TODAY("fo"), why);
    shows("muse", TODAY("muse"), why);
}

int main(void)
{
    custom_pet = TODAY("muse");   // a pack that is not the engine's own pet

    // No clock frame yet: no date, no season.
    everyone(false, "no clock");

    // The dial's ms clock, as the cable and focus.c read it (dial_clock_now_ms): any value, only the time since a frame
    // counts.
    enum { AT = 123456 };
    dial_clock_test_now(AT);
    dial_clock_set(SEASON_EPOCH, OFFSET, AT);
    everyone(true, "11 Dec");
    dial_clock_set(BEFORE_EPOCH, OFFSET, AT);
    everyone(false, "30 Nov");

    // A frame saying 26 Dec 00:00:00.000 local came at AT; one ms before, with no new frame, it is still 25 Dec, and the
    // next draw at midnight is today's pet, no restart.
    dial_clock_set(EDGE_EPOCH, OFFSET, AT);
    dial_clock_test_now(AT - 1);
    shows("claude", XMAS("claude"), "25 Dec 23:59:59.999");
    shows("codex", XMAS("codex"), "25 Dec 23:59:59.999");
    dial_clock_test_now(AT);
    shows("claude", TODAY("claude"), "26 Dec 00:00:00.000");
    shows("codex", TODAY("codex"), "26 Dec 00:00:00.000");

    if (failed) { printf("%d failed\n", failed); return 1; }
    puts("Christmas pets by the dial's date: Claude and Codex in season, today's out of it and with no clock, a custom "
         "pack over both, Fo and Muse unchanged, the flip at 26 Dec 00:00 on the next draw PASS");
}
'''

defines = {
    'OFFSET': OFFSET,
    'SEASON_EPOCH': local_epoch(2026, 12, 11, 12),
    'BEFORE_EPOCH': local_epoch(2026, 11, 30, 23, 59),
    'EDGE_EPOCH': local_epoch(2026, 12, 26),
}
sources = [native / f for f in ('focus.c', 'focus_faces.c', 'focus_marks.c', 'lvgl_fonts.c', 'lvgl_icons.c', 'pets.c',
                                'pets_xmas.c', 'character_motion.c', 'character_layout.c', 'terminal.c', 'fonts.c')]
sources += [main / 'dial_clock.c', main / 'elapsed.c']
with tempfile.TemporaryDirectory(prefix='harness-pets-season-') as directory:
    out = Path(directory)
    (out / 'test.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-D_POSIX_C_SOURCE=200809L', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
        '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'),
        *(f'-D{k}={v}' for k, v in defines.items()),
        '-I', str(native), '-I', str(main), str(out / 'test.c'), *map(str, sources), '-o', str(out / 'test'), '-lm'],
        check=True)
    subprocess.run([str(out / 'test')], check=True)
