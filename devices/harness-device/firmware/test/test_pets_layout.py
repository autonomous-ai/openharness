#!/usr/bin/env python3
"""The small pet never covers the grey line under the name (#5142 review): in the machine view a Focus face draws the
app an agent runs in ("Cursor", ht_arc_inner_face) on the curve under its name, and the small pet over a recap, a
question or "Try again" is centred below it, so centring a tall pet under the name alone puts its head on that line.

Drives the real focus.c with every built-in pet (Claude, Codex, Muse, Fo), under a short and a long name, with the grey
line and without, over every step of the pet's loops: the pet's run and the grey line's run are rasterized alone, and no
pixel of the glass is ink in both. Nor does the pet make room by sinking: its ink ends above the recap's card (a recap,
a question) and above the ink of "Try again". So a pet too tall for the room under the line is drawn smaller: no
built-in pet is, and a pack a person sent (TALL) can be.

And the pets stay where they were (leader, #5142 decision b): centred under the name, moved down only
where they touched the grey line. BASE pins each face's zoom and place, drawn by 14d53a2001's focus.c.
"""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
native = here / '../main/ui/habitat'
main = here / '../main'

code = r'''
#include "focus.h"
#include "pets.h"
#include "pet_store.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failed, faces;
#define CHECK(c, ...) do { if (!(c)) { failed++; printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); puts(""); } } while (0)

// A pack the person sent, for the engine "tall": one still frame, a solid block as wide as Codex and TALL_ROWS high.
enum { TALL_COLS = 44, TALL_ROWS = 84 };
static uint8_t tall_cells[TALL_COLS * TALL_ROWS];
static const uint16_t tall_palette[2] = {0, 0xffff};
static const ht_cell_frame_t tall_frame = {TALL_COLS, TALL_ROWS, 2, tall_palette, tall_cells, NULL};
static const ht_pet_step_t tall_loops[HT_PET_STATES][HT_PET_STEPS];
static const uint16_t tall_ms[HT_PET_STATES] = {120, 120, 120, 120};
static const ht_pet_t tall = {.engine = "tall", .loops = tall_loops, .step_ms = tall_ms, .cells = &tall_frame};
const ht_pet_t *pet_store_lookup(const char *engine) { return engine && !strcmp(engine, "tall") ? &tall : NULL; }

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

// `place`: the face's key in the test's BASE table. Prints "PLACE <key> <zoom> <x> <y at
// the loop's first step> <lowest y> <highest y>" for it.
static void face(const char *label, const char *place, const ht_pet_t *pet, ht_character_face_t f, const char *recap)
{
    static ht_scene_t s;
    static bool chat_ink[466 * 466], pet_ink[466 * 466];
    int zoom = -1, x = 0, y0 = 0, ylo = 0, yhi = 0;
    bool steady = true;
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
                if (s.runs[i].arc == 3) chat = i;
                if (small < 0 && pet_frame(pet, &s.runs[i])) small = i;
            }
            CHECK(f.chat ? chat >= 0 && !strcmp(s.runs[chat].text, f.chat) : chat < 0, "%s: %s grey line", label,
                  f.chat ? "no" : "a");
            CHECK(small >= 0, "%s at %u ms: not this pet's small frame", label, f.clock_ms);
            if ((f.chat && chat < 0) || small < 0) return;
            faces++;
            const ht_run_t *pr = &s.runs[small];
            int z = pr->sprite.zoom ? pr->sprite.zoom : 8;
            if (zoom < 0) { zoom = z; x = pr->x; ylo = yhi = pr->y; }
            steady = steady && z == zoom && pr->x == x;
            if (f.clock_ms == 1) y0 = pr->y;   // the loop's first step
            if (pr->y < ylo) ylo = pr->y;
            if (pr->y > yhi) yhi = pr->y;
            // Only where the line has ink can the two share a pixel: its bounds are conservative (the damage's).
            if (f.chat) {
                ht_rect_t b = ht_run_bounds(&s.runs[chat]);
                ink(&s.runs[chat], b, chat_ink);
                ink(pr, b, pet_ink);
                int both = 0, first = -1;
                for (int i = 0; i < b.w * b.h; i++)
                    if (chat_ink[i] && pet_ink[i]) { both++; if (first < 0) first = i; }
                if (both) {
                    CHECK(false, "%s at %u ms: the pet covers the grey line on %d px, first at (%d, %d)", label,
                          f.clock_ms, both, b.x + first % b.w, b.y + first / b.w);
                    return;   // one line per face
                }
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
    // One zoom and one column for every step: only the hop moves the pet.
    CHECK(steady, "%s: the pet changes zoom or column between steps", label);
    printf("PLACE %s %d %d %d %d %d\n", place, zoom, x, y0, ylo, yhi);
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
    const char *names[2] = {"Deploy", "Payments refactor and the long migration"};
    const char *const ENGINES[4] = {"claude", "codex", "muse", "fo"};
    for (int e = 0; e < 4; e++) {
        const char *en = ENGINES[e];
        const ht_pet_t *pet = in(ht_pets, ht_pet_count, en);
        CHECK(pet && pet->cells, "%s has no pet", en);
        if (!pet || !pet->cells) continue;
        for (int c = 0; c < 2; c++)
            for (int n = 0; n < 2; n++) {
                ht_character_face_t base = {.recipient = names[n], .engine = en, .status = "", .activity = "",
                                            .chat = c ? "Cursor" : NULL, .mood = HT_CHARACTER_IDLE,
                                            .foreground = 0xffff};
                char label[128], place[64];
                const char *what[6] = {"recap1", "recap2", "recap3", "recap4", "asking", "retry"};
                for (int k = 0; k < 6; k++) {
                    ht_character_face_t f = base;
                    const char *recap = k < 4 ? RECAPS[k] : k == 4 ? "Should I push the branch?" : NULL;
                    if (k < 4) f.mood = HT_CHARACTER_DONE;
                    else if (k == 4) f.asking = true;
                    else f.status = "Try again";
                    snprintf(label, sizeof label, "%s %s name%s, %s", en, n ? "long" : "short",
                             c ? " under \"Cursor\"" : "", what[k]);
                    snprintf(place, sizeof place, "%s %s %s %s", en, n ? "long" : "short", what[k], c ? "chat" : "-");
                    face(label, place, pet, f, recap);
                }
            }
    }
    memset(tall_cells, 1, sizeof tall_cells);
    for (int c = 0; c < 2; c++)
        face(c ? "a tall pack under \"Cursor\"" : "a tall pack", c ? "tall short recap1 chat" : "tall short recap1 -", &tall,
             (ht_character_face_t){.recipient = "Deploy", .engine = "tall", .status = "", .activity = "",
                                   .chat = c ? "Cursor" : NULL, .mood = HT_CHARACTER_DONE, .foreground = 0xffff}, RECAPS[0]);
    if (failed) { printf("%d failed\n", failed); return 1; }
    printf("small pets clear of the grey line and of the card or line under them: %d faces PASS\n", faces);
}
'''

# Today's pets as 14d53a2001's focus.c drew them (the grey line moved nothing then, so with it and without):
# "<engine> <name> <case>": (zoom in eighths, x, y at the loop's first step, lowest y, highest y over the loop's hop).
BASE = {
    'claude short recap1': (6, 178, 109, 109, 109), 'claude short recap2': (6, 178, 87, 87, 87),
    'claude short recap3': (4, 196, 88, 88, 88), 'claude short recap4': (4, 196, 88, 88, 88),
    'claude short asking': (6, 178, 98, 98, 98), 'claude short retry': (6, 178, 101, 101, 101),
    'claude long recap1': (6, 178, 110, 110, 110), 'claude long recap2': (6, 178, 88, 88, 88),
    'claude long recap3': (4, 196, 88, 88, 88), 'claude long recap4': (4, 196, 88, 88, 88),
    'claude long asking': (6, 178, 99, 99, 99), 'claude long retry': (6, 178, 102, 102, 102),
    'codex short recap1': (8, 189, 83, 83, 83), 'codex short recap2': (6, 200, 76, 76, 76),
    'codex short recap3': (5, 205, 73, 73, 73), 'codex short recap4': (5, 205, 73, 73, 73),
    'codex short asking': (7, 194, 80, 80, 80), 'codex short retry': (8, 189, 75, 75, 75),
    'codex long recap1': (8, 189, 83, 83, 83), 'codex long recap2': (6, 200, 76, 76, 76),
    'codex long recap3': (5, 205, 73, 73, 73), 'codex long recap4': (5, 205, 73, 73, 73),
    'codex long asking': (7, 194, 80, 80, 80), 'codex long retry': (8, 189, 75, 75, 75),
    'muse short recap1': (8, 164, 82, 82, 82), 'muse short recap2': (6, 181, 77, 77, 77),
    'muse short recap3': (4, 198, 81, 81, 81), 'muse short recap4': (4, 198, 81, 81, 81),
    'muse short asking': (7, 173, 80, 80, 80), 'muse short retry': (8, 164, 74, 74, 74),
    'muse long recap1': (8, 164, 86, 86, 86), 'muse long recap2': (6, 181, 78, 78, 78),
    'muse long recap3': (4, 198, 81, 81, 81), 'muse long recap4': (4, 198, 81, 81, 81),
    'muse long asking': (7, 173, 82, 82, 82), 'muse long retry': (8, 164, 78, 78, 78),
    'fo short recap1': (8, 179, 95, 91, 99), 'fo short recap2': (6, 192, 86, 83, 89),
    'fo short recap3': (4, 206, 86, 84, 88), 'fo short recap4': (4, 206, 86, 84, 88),
    'fo short asking': (7, 185, 91, 88, 94), 'fo short retry': (8, 179, 87, 83, 91),
    'fo long recap1': (8, 179, 96, 92, 100), 'fo long recap2': (6, 192, 86, 83, 89),
    'fo long recap3': (4, 206, 86, 84, 88), 'fo long recap4': (4, 206, 86, 84, 88),
    'fo long asking': (7, 185, 91, 88, 94), 'fo long retry': (8, 179, 88, 84, 92),
}
# Where the base's pet shared a pixel with the grey line ("Cursor"): only these move, and only under the line, straight
# down by this many px to just clear its ink, at the base's zoom and column, hop and all.
TOUCHED = {
    'codex short recap3': 3, 'codex short recap4': 3, 'codex long recap3': 3, 'codex long recap4': 3,   # 9 px of antenna
    'muse short retry': 2,                                                                               # 2 px
}
# The tall pack over one line of recap: 2x under the name alone, a step smaller (1.75x) under the grey line.
TALL = {'tall short recap1 -': (8, 189, 61, 61, 61), 'tall short recap1 chat': (7, 194, 76, 76, 76)}

sources = [native / f for f in ('focus.c', 'focus_faces.c', 'focus_marks.c', 'lvgl_fonts.c', 'lvgl_icons.c', 'pets.c',
                                'character_motion.c', 'character_layout.c', 'terminal.c', 'fonts.c')]
sources += [main / 'elapsed.c']
with tempfile.TemporaryDirectory(prefix='harness-pets-layout-') as directory:
    out = Path(directory)
    (out / 'test.c').write_text(code)
    subprocess.run(['cc', '-std=c11', '-D_POSIX_C_SOURCE=200809L', '-Wall', '-Wextra', '-Werror', '-O1', '-g',
        '-fsanitize=' + os.environ.get('SANITIZERS', 'undefined,bounds'),
        '-I', str(native), '-I', str(main), str(out / 'test.c'), *map(str, sources), '-o', str(out / 'test'), '-lm'],
        check=True)
    run = subprocess.run([str(out / 'test')], capture_output=True, text=True)
    sys.stderr.write(run.stderr)

failures = []
places = {}
tall = {}
for line in run.stdout.splitlines():
    if not line.startswith('PLACE '):
        print(line)
        continue
    words = line.split()
    (tall if words[1] == 'tall' else places)[' '.join(words[1:5])] = tuple(map(int, words[5:]))
for key, got in sorted(places.items()):
    engine, name, case, chat = key.split()
    face = f'{engine} {name} {case}'
    want = BASE.get(face)
    if want is None:
        failures.append(f'today\'s {face}: not in BASE')
        continue
    down = TOUCHED.get(face, 0) if chat == 'chat' else 0
    want = (want[0], want[1], want[2] + down, want[3] + down, want[4] + down)
    if got != want:
        failures.append(f'today\'s {face}{" under the grey line" if chat == "chat" else ""} is not where the base drew '
                        f'it{f", {down} px lower" if down else ""}: zoom {want[0]} at ({want[1]}, {want[2]}) '
                        f'[y {want[3]}..{want[4]}], now zoom {got[0]} at ({got[1]}, {got[2]}) [y {got[3]}..{got[4]}]')
if len(places) != 2 * len(BASE):
    failures.append(f'{len(places)} of today\'s faces drawn, BASE pins {len(BASE)} twice (with and without the line)')
if tall != TALL:
    failures.append(f'the tall pack: {tall}, not {TALL}')
for failure in failures:
    print('FAIL', failure)
if run.returncode or failures:
    sys.exit(1)
print(f'today\'s pets where the base drew them, except where they touched the grey line: {len(places)} faces PASS')
