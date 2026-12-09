# Pets without a warm rim on the black screens (#4912): implementation plan

> **For agentic workers:** run this plan by [docs/joining.md](../joining.md) phase 3. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** on the Pro's black screens (agent room, Recap, Talk) and on the Max, the Codex pet shows no warm rim. The warm
screens (Notices, Home, Overview, tabs) keep byte-identical pixels.

**Architecture:** listen and relax are re-baked over black in place. Rest, work and send (and ask, which uses send's
frames) get black twins: `ht_cell_frame_t`s that share the warm frame's `cells` and `row_at`, use a black palette (the
warm palette plus edge colours) and add an edge patch. The raster reads every row through the patch. `pod_pet.c` picks
the twin when it gets a `DRAW_BLACK` flag. That flag comes from `pod_pet_draw_black()` (agent room, Talk, the Max) or
from `pod_pet_draw_flat()` when the ground is `0x000000` (Recap). Layout always comes from the warm scene, so geometry,
extents and timing are the same.

**Tech stack:** C11 (host `cc`, `-Wall -Wextra -Werror`, UBSan), Python 3.13 with Pillow 12.1.1 (CI pins the same
version; `gen_pro_codex.py --check` compares text, so the Pillow version matters).

**Spec:** [2026-12-09-pet-rim-black-design.md](2026-12-09-pet-rim-black-design.md). Read it with this plan.

**Checkout:** `/Users/duynguyen/go/src/github.com/autonomous-ai/autonomous-harness-wt/4912-pet-rim-black`, branch
`fix/4912-pet-rim-black`, base `origin/main` `461fcfbc89`. `$FW` = `devices/harness-pro/firmware`, `$MAX` =
`devices/harness-max/firmware`, both in your own worktree. Commands run in `$FW` unless they say otherwise.

**Corrections to the spec (facts, not decisions):**
- `ht_cell_frame_t` is defined in `main/pod/pod_types.h`, not in `pets.h`.
- Under the host builds' `-Wall -Wextra -Werror`, clang rejects every six-field `ht_cell_frame_t` initializer once
  the struct has eight fields (`-Wmissing-field-initializers`; checked with Apple clang 21). So "pets.c compiles
  unchanged" does not hold. Open question 1 asks how to handle this; Task 1 is written for the recommended option A.
- The Max's golden `page-done`, `page-needs`, `page-working` and `talk-*` screens show Claude agents (`flaky-e2e`,
  `fix-login`, `auth-refactor` in `test/max_render.c`), so those lines do not change. Only `page1` and `page2`, which
  show the Codex agents `rate-limiter` and `migrate-db`, may change.

## Global constraints

- The warm callers (`ph_overview.c:54`, `:559`, `ph_inbox.c:95`) are not changed. Every Pro golden line whose key does
  not start with `agent:`, `recap:` or `talk:` stays byte-identical, in both `golden.txt` and `golden-liberation.txt`.
  On the Max, every line except `page1` and `page2` stays byte-identical. (Tasks 6 and 7 widen this: see there.)
- `DRAW_BLACK` never changes the ground that the listening waves fade toward. `pod_pet_draw_black` passes `0xffffff`
  as `pod_pet_draw` does (#4941 is out of scope). (Replaced by Task 7: it passes `0x000000`.)
- Claude's raised hand gets no variant. `pets_ask.c` changes only in Task 1's frame initializers.
- The warm Codex arrays stay byte-identical. The digest guard in Task 3 checks this.
- The Codex size cap in `test/test_pro_codex.py` goes from `1_170_000` to `1_245_000`, with a comment that names #4912
  and the measured total.
- Generated files change only through their generators: `pets_codex.c` from `scripts/gen_pro_codex.py`, `pets_ask.c`
  from `scripts/gen_pro_ask.py`, `pets.c` from `scripts/prune_pets.py`. Never edit them by hand, and never read them
  whole (they are multi-MB). Use grep, Python, or small ranges.
- Golden hashes match only on macOS arm64. Record and check them on this Mac. For the Pro, record both files:
  `bash test/golden.sh` and `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh`.
- No IDF builds, no flashing, no `harness device` commands, no process listing.

## The bake cache's memory bound (PM addition a)

`main/pod/pod_draw.c:283-338`, "baked cells":
- **Bound:** `BAKE_SLOTS = 64` entries (`static bake_t s_bake[64]`, about 32 B each on the P4, about 2 KB of internal
  BSS) and `BAKE_ARENA_PX = 360 * 1024` pixels (`static EXT_RAM_BSS_ATTR uint16_t s_arena[]`, 737,280 B of PSRAM).
  Both are static, so neither can grow.
- **Key:** frame pointer, `cells`, `palette`, zoom, sixteenths flag, ground, and run and frame size. Task 2 adds
  `patch`.
- **Eviction:** none per entry. When a 65th entry arrives, or when the next entry's pixels do not fit in what is left
  of the arena, the table and the arena both start over (`s_nbake = 0; s_arena_used = 0`). An entry larger than the
  whole arena is never baked; it is resampled on every raster.
- **What bakes:** only a main frame drawn by `pod_pet_draw_flat` below 1x: the Recap pet (`ph_recap.c:194`, 150 px
  box, zoom 9/16 for Codex), the Notices faces (`ph_inbox.c:95`, 92 px, 5/16) and the Working card
  (`ph_overview.c:559`). The room, Talk and the Max use `pod_pet_draw` or `pod_pet_draw_black` and never bake.
- **With twins:** the only baked twin is the Recap's REST (a failed agent). The Recap already baked that frame as its
  own entry before #4912, because its ground (`0x000000`) differs from the Notices ground (`PH_RAISED`). The twin takes
  that entry's place one for one (same w × h), so each screen has the same number of entries and the same arena
  pixels. The worst case in the source comment (353 K px: all four pets' Notices faces plus the Recap's RELAX and
  REST) does not change.
- **Recap ↔ Notices for one Codex agent, repeated:** the entries are the REST loop's distinct frames on the Recap (at
  most 10, the small pet's frame count, about 14 K px each at 9/16) plus one Notices face (clock 0: one frame, about
  5 K px). That is at most 11 of 64 entries and about 145 K of 368 K px, so the cache never starts over. Task 5's
  `views_test_recap_notices_bake` checks this: no new bake after the first lap, and the arena stays within its limit.
- **Other caches:** the extent cache (`pod_pet.c`, `EXTENT_SLOTS = 32`, keyed on the scene pointer) gets no new entry,
  because layout uses the warm scene (Task 5 test). The raster's row cache (static, 8 × 480 B) and its edge rows do
  not change: the patch is written into the row buffer that is already there.
- **Flash:** about 71 KB of patch plus three black palettes (about 1.5 KB). The PM measures this in its IDF build
  (Verification).

## Review focus

1. **Recap and Notices for the same failed Codex agent, again and again.** The two frames must bake apart, and the
   cache must not start over on every switch. Test: Task 5, `views_test_recap_notices_bake`.
2. **A twin with the warm frames' de-duplication.** Two warm items that share a frame must also share one patch, and a
   frame with an all-zero patch gets `NULL, NULL` rather than empty arrays. Generator asserts plus Task 4's structure
   test: twin and warm frame counts are equal, and each patched frame has non-empty arrays.
3. **The asking Codex in the room.** The "?" bubble is placed from the pet runs' bounds, so it must not move when the
   twin is drawn. Test: Task 5, `pet_test_black_layout_same` (ASK at zoom8 16: every run equal except
   `bitmap.asset`).
4. **Claude on black Talk.** Its waves must stay exactly as they are (#4941). Test: Task 5, `pet_test_black_twin`
   (Claude's, Muse's and Fo's runs are identical between `pod_pet_draw` and `pod_pet_draw_black`).
5. **A patched frame drawn below 1x in sixteenths.** This happens in the Recap's box and in the Max's shrunk squares.
   Test: Task 2, `draw_test_cell_patch_equals_merged` (odd sixteenths through `pod_cell16`, and the baked path).

---

### Task 1: Two trailing patch fields; every initializer names all eight (open question 1, option A)

**Files:**
- Modify: `$FW/main/pod/pod_types.h` (the struct, and its "field for field" comment)
- Modify: `$FW/scripts/prune_pets.py`, `$FW/main/pod/pets.c` (regenerated by running it)
- Modify: `$FW/scripts/gen_pro_codex.py` (`cell_frames` only), `$FW/main/pod/pets_codex.c`, `$FW/main/pod/pets_ask.c`
  (both regenerated)
- Modify: `$FW/test/test_pro_codex.py` (`frames()` unpack), `$FW/test/test_pod_draw.c` (frame literals)

**Failing test first:** none. No firmware behaviour changes, so this is one commit. **Depends on:** none.
**Effort:** medium (mechanical, no logic).

**Interfaces:**
- Produces `ht_cell_frame_t { uint16_t cols, rows; uint8_t cell; const uint16_t *palette; const uint8_t *cells; const
  uint16_t *row_at; const uint8_t *patch; const uint16_t *patch_at; }`.
  - `patch == NULL` (and `patch_at == NULL`) means no patch.
  - `patch` uses `pack_rows` format: each row is a series of `(skip, count)` byte pairs, each pair followed by `count`
    non-zero palette indices. `patch_at[r]` is where row `r` starts.
  - A patch index replaces the cell's index, and it is non-zero only where the cell is non-zero.

- [ ] **Step 1:** Add the two fields to `pod_types.h`, with that rule in a comment. Change the comment that says the
  struct matches the round dial's "field for field": the dial's struct lacks the two patch fields, and
  `prune_pets.py` pads imported frames with `NULL, NULL`.
- [ ] **Step 2:** In `prune_pets.py`, add a final pass that rewrites each six-field element of every
  `static const ht_cell_frame_t …[n] = {…};` line as `{…,NULL,NULL}`. The pass must be idempotent. Write the file
  when its text changed (not only when bytes were removed), and say what was done.
- [ ] **Step 3:** Run `python3 scripts/prune_pets.py main/pod/pets.c` twice. The second run must report no change.
- [ ] **Step 4:** Make `cell_frames` emit `{cols,rows,1,pal,cells,row_at,NULL,NULL}`. Run
  `python3 scripts/gen_pro_codex.py` and `python3 scripts/gen_pro_ask.py`. Then check that only frame lines changed:
  `git diff -U0 main/pod/pets.c main/pod/pets_codex.c main/pod/pets_ask.c | grep '^[-+][^-+]' | grep -vc ht_cell_frame_t`
  must print `0`.
- [ ] **Step 5:** In `test_pod_draw.c`, append `, NULL, NULL` to every `ht_cell_frame_t` literal (about 20). In
  `test_pro_codex.py`, unpack `frames()` as `cols, rows, _, _, cells, row_at, *_`.
- [ ] **Step 6:** Run `bash test/run.sh`, `bash test/golden.sh --check`,
  `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check`, and in `$MAX`, `bash test/run.sh` and
  `bash test/golden.sh --check`. Every one must pass, and every golden line must match.
- [ ] **Step 7:** Commit: `refactor(pro): ht_cell_frame_t gains patch fields; frames name all eight (#4912)`.

### Task 2: The raster reads a frame's rows through its patch; the bake key includes the patch

**Files:** Modify `$FW/main/pod/pod_draw.c`; Test `$FW/test/test_pod_draw.c`.
**Failing test first:** `draw_test_cell_patch_equals_merged`, `draw_test_patch_bakes_apart`.
**Depends on:** Task 1. **Effort:** high.

**Interfaces:**
- Consumes Task 1's struct.
- Produces the rule: every raster path, the bake path and `ht_cell_at` read row `r` of a patched frame as its cells'
  row with the patch's non-zero indices written over it. A frame with `patch == NULL` reads exactly as today.

- [ ] **Step 1: Write the failing tests** in `test_pod_draw.c`, and call them from `main`.
  - A test helper, `pack(const uint8_t *grid, int cols, int rows, uint8_t *bytes, uint16_t *at)`, in `pack_rows`
    format.
  - `draw_test_cell_patch_equals_merged`, over 200 random frames:
    - Sizes 3..30 × 3..30, about a quarter of the cells transparent, cells plain on even `n` and packed on odd `n`.
    - Palette: 32 entries. Cells use 1..15. The patch puts a random 16..31 on about a third of the inked cells.
    - Reference: the frame `m`, whose plain cells are the merged grid and whose `patch` is NULL.
    - At zoom8 16, 8, 5 and 3, at `pod_cell16` 7 and 11, and through `pod_cell_flat(…, 5, ground)`: rastering the
      patched frame and rastering `m` over the same `0x5555` (or ground) buffer must give `memcmp`-equal pixels, for
      the full clip and for one random window.
    - For every cell, `ht_cell_at(&patched, c, r) == merged[r * cols + c]`.
  - `draw_test_patch_bakes_apart`:
    - Set up a warm frame `w` (packed cells, palette `pal`, no patch) and a twin `t` that has the same `cells` and
      `row_at`, palette `pal2` (a copy of `pal` with other colours in 16..31), and patch `P`. After
      `pod_cell_bake_reset()`, draw both with `pod_cell_flat(…, 5, 0x0000)` and raster them.
    - Check: `pod_cell_bakes() == 2`. `t`'s pixels equal the merged reference, and `w`'s equal plain `pod_cell`.
    - Raster both again: still 2 bakes.
    - Take `ht_cell_frame_t u = t`, raster it, then set `u.patch` and `u.patch_at` to another patch `Q` and raster
      again. Check one more bake, and that the pixels equal the merged-with-`Q` reference.
- [ ] **Step 2:** Run `bash test/run.sh`. It must abort at the first new `CHECK`, because the raster ignores the patch.
- [ ] **Step 3:** In `pod_draw.c`, implement `static const uint8_t *frame_row(const ht_cell_frame_t *f, int row,
  uint8_t *buf)`:
  - Call `cell_row`. When `f->patch` is set, first make sure the row is in `buf` (copy a plain grid's own row there),
    then write the patch row's runs over it.
  - `cache_row` and `ht_cell_at` both call `frame_row`.
  - `bake_t` gains `const uint8_t *patch`. `bake_of` compares it, and sets it when it bakes.
- [ ] **Step 4:** `bash test/run.sh` passes. Golden `--check` (Pro, both fonts) and Max `run.sh` plus
  `golden.sh --check` all match: no frame has a patch yet.
- [ ] **Step 5:** Commit: red `test(pro): a patched cell frame rasters as its merged cells (#4912)`, then green
  `feat(pro): cell rows read through the frame's edge patch (#4912)`.

### Task 3: Listen and relax baked over black in place (and send's plane, open question 2)

**Files:**
- Modify: `$FW/scripts/gen_pro_codex.py`, `$FW/main/pod/pets_codex.c` (regenerated)
- Test: `$FW/test/test_pro_codex.py`
- Re-record: `$FW/test/golden.txt`, `$FW/test/golden-liberation.txt`, `$MAX/test/golden.txt`
- `$FW/test/codex_size_baseline.txt`: only if a line falls outside 3%

**Failing test first:** listen and relax edge colours are nearer the black composite (in `test_pro_codex.py`).
**Depends on:** Task 1. **Effort:** high.

**Interfaces:**
- Produces in the generator: `BLACK = (0, 0, 0)` (PH_AGENT_BG, the Max's ground), `quantise(pieces, ground=BG)` and
  `overlay_shapes(images, ground=BG)`. `ground` is the strip's padding colour. Warm callers keep the default, so their
  output stays the same.
- Produces in the test: `cells_of(name, i) -> list[int]` (the frame's decoded indices, `cols * rows`, with the frame's
  patch written over them when its 7th and 8th fields are not `NULL`), `rgb(p)` (panel order to 8-bit, as in
  `test_pro_ask.py`), and `near(name, sources) -> {'black': float, 'warm': float}`.

- [ ] **Step 1: Write the failing test** in `test_pro_codex.py`.
  - `near(name, sources)` works as `test_pro_ask.py` does: over every emitted frame `i` of `name` and every pixel whose
    source alpha `a` is in `[24, 160)`, it sums the L1 distance between the emitted colour and the source composited
    over `(0, 0, 0)`, and over `gen.BG`.
  - Sources, built with `gen`:
    - listen: `gen.load('scene/listening', 4)`.
    - relax: `[wave[1], wave[2], idle[0], idle[1]]`, from `gen.load('scene/waving', 4)` and
      `gen.load('scene/idle', 6)`.
    - Crop each set by `gen.ink_box([gen.prep(f) for f in raw])`. The box depends only on alpha.
  - `assert len(frames('pxc_listen')) == 4 and len(frames('pxc_relax')) == 4` (one emitted frame per source).
  - `assert n['black'] < n['warm']` for `pxc_listen` and for `pxc_relax`.
  - The warm digest guard:
    - Collect the `arrays` (the test's own regex) whose names start with `pxc_`, excluding names that start with
      `pxc_listen`, `pxc_relax` or `pxc_send_ov`, and names that contain `_black`.
    - Compute `sha256('\n'.join(f'{k}:' + ','.join(map(str, arrays[k])) for k in sorted(warm)))`.
    - It must equal `21a0845df32ddffd61816ba5055b370d98bf9ac8f49850a428239f496eb6f832` (measured at `461fcfbc89` over
      47 arrays).
- [ ] **Step 2:** Run `python3 test/test_pro_codex.py`. It must fail on listen's `near`.
- [ ] **Step 3:** Change the generator:
  - Add the `ground` parameter to `quantise` and `overlay_shapes`.
  - `scene('listen')`: prepare its frames and its bubble overlay over `BLACK`, and quantise them with
    `ground=BLACK`.
  - `relax()`: prepare its robots and its plane overlays (`relax_step`'s `prep(props)`) over `BLACK`.
  - `scene('send')`: prepare its plane overlay over `BLACK`.
  - Then run `python3 scripts/gen_pro_codex.py`.
- [ ] **Step 4:** Run `bash test/run.sh`. It covers `--check`, `test_pro_codex.py` and `codex_size.py`. If
  `codex_size.py` prints `BAD` for `recap:docs`, `talk:be` (or `talk:be:send`), run
  `python3 test/codex_size.py --record`. `git diff test/codex_size_baseline.txt` must then touch only the lines that
  were BAD. Give the reason in the commit message.
- [ ] **Step 5:** Re-record the goldens. In `$FW`: `bash test/golden.sh` and
  `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh`. In `$MAX`: `bash test/golden.sh`. Run the
  golden key check (Verification, check 4). Lines may change only for allowed keys. Expect Codex `talk:` (listen),
  `recap:` (relax) and `agent:` lines of a done (relaxing) room.
- [ ] **Step 6:** In `$MAX`, run `bash test/run.sh`. It must pass.
- [ ] **Step 7:** Commit: red `test(pro): Codex listen and relax edges sit nearer black (#4912)`, then green
  `fix(pro): bake Codex listen and relax over black (#4912)`.

### Task 4: Black twins of the small pet, work and send (ask) with edge patches

**Files:** Modify `$FW/scripts/gen_pro_codex.py` and `$FW/main/pod/pets_codex.c` (regenerated); Test
`$FW/test/test_pro_codex.py`.
**Failing test first:** the twin structure, ink and colour checks below. **Depends on:** Task 3 (same files), Task 1.
**Effort:** high.

**Interfaces** (generated into `pets_codex.c`; Task 5 depends on these exact names):
- `static const uint16_t pxc_black_pal[]`, `pxc_work_black_pal[]`, `pxc_send_black_pal[]`: the warm palette with the
  edge colours appended.
- Per patched frame `n`: `static const uint8_t <twin>_p<n>[]` and `static const uint16_t <twin>_a<n>[rows]`.
- `static const ht_cell_frame_t pxc_black_frames[10]`, `pxc_work_black_frames[6]`, `pxc_send_black_frames[4]`:
  frame `k` is `{cols,rows,1,<twin>_pal,<warm>_c<k>,<warm>_r<k>|NULL,<twin>_p<k>|NULL,<twin>_a<k>|NULL}`.
- `static const ht_pet_scene_t pxc_work_black` and `pxc_send_black`: the warm scene lines with `<warm>_frames`
  replaced by `<twin>_frames` (send keeps `&pxc_send_ov`).
- `const ht_pet_scene_t pod_codex_ask_black = {221,274,pxc_send_black_frames,pxc_ask_loop,10,140,NULL,0,0,NULL,NULL,NULL,NULL,NULL};`
- `const ht_pet_t pod_codex_pet_black = {"codex",44,56,NULL,pxc_loops,pxc_step_ms,&pxc_work_black,&pxc_listen,&pxc_send_black,pxc_black_frames,NULL,0,&pxc_relax,NULL};`
- Generator: `edge_patch(warm, black, grids, palette) -> (patches, black_palette)`,
  `twin_frames(prefix, warm_prefix, items, patches, palette_name, names) -> (code, nbytes)`,
  `small_used() -> list[tuple[str, int]]` (the small pet's `used` list in emitted order, factored out of
  `small_pet`), and a keyword argument `names=None` on `cell_frames`. When given, `names` receives each unique frame's
  `(cells_name, row_at_name or 'NULL')`. `gen_pro_ask.py`'s calls do not change.

- [ ] **Step 1: Write the failing tests** in `test_pro_codex.py`, with Task 3's helpers.
  - Structure, for each pair (`pxc`, `pxc_black`), (`pxc_work`, `pxc_work_black`), (`pxc_send`, `pxc_send_black`):
    - Equal frame counts.
    - Twin frame `k`'s fields 0, 1, 2, 4 and 5 equal warm frame `k`'s, and field 3 is `<twin>_pal`.
    - Fields 6 and 7 are both `NULL` or both `<twin>_p<k>`/`<twin>_a<k>`, and at least 3 of every 4 frames are
      patched.
    - `arrays['<twin>_pal'][:len(warm_pal)] == warm_pal`, and its length is at most 256.
  - The two scene lines, `pod_codex_ask_black` and `pod_codex_pet_black`, appear exactly as in Interfaces.
  - Ink: every non-zero patch index sits on a non-zero warm cell, and each named patch array holds at least one
    non-zero index.
  - Colours:
    - `near(twin, src)['black'] < near(twin, src)['warm']` for the three twins.
    - `near(warm, src)['warm'] < near(warm, src)['black']` for the three warm sets (they stay warm).
    - Sources: work is `gen.load('scene/running', 6)`, send is `gen.load('scene/waving', 4)`, each cropped by its ink
      box. Small is `Image.open(gen.HD / 'small' / st / f'{i:02d}.png')` for `st, i in gen.small_used()`, uncropped.
      Assert `len(gen.small_used()) == 10`.
  - Raise the cap: `assert total <= 1_245_000, total`. The comment names #4912, the twins' patches and palettes
    (about 71 KB), and the total this task prints.
- [ ] **Step 2:** Run `python3 test/test_pro_codex.py`. It must fail: there is no `pxc_black_frames` yet.
- [ ] **Step 3:** Implement `edge_patch`:
  - A pixel is **changed** when its warm grid index is non-zero and `rgb565(warm) != rgb565(black)`, where `warm` and
    `black` are the same crop prepared over `BG` and over `BLACK`.
  - The **new colours** are the changed pixels' black RGB, quantised (MEDIANCUT, no dither) into at most
    `256 - len(palette)` colours, and exactly those colours when there are few enough. They are appended to the
    palette.
  - Each changed pixel gets the black palette's nearest colour to its black RGB: squared RGB distance over indices
    `1..` only, ties to the lowest index. If PIL does the mapping, pad its palette by repeating a real colour, never
    with black zeros. The patch holds 0 when the nearest colour is the pixel's warm index, and that index otherwise.
  - Assert `len(black_palette) <= 256`, and that the patch is non-zero only on inked cells.
- [ ] **Step 4:** Implement `twin_frames`:
  - It de-duplicates with `cell_frames`'s key `(cols, rows, tuple(grid))` in the same order.
  - It asserts that items sharing a frame have equal patches.
  - An all-zero patch gives `NULL,NULL` (no arrays). Otherwise it packs the patch with `pack_rows`.
  - `nbytes` counts the patch bytes plus `2 * rows` for each patched frame.
- [ ] **Step 5:** Call the twin code:
  - `scene('work')` and `scene('send')`: each emits its twin palette, frames and scene. Send also emits
    `pod_codex_ask_black`.
  - `small_pet`: emits `pxc_black_*`.
  - `generate()`: emits `pod_codex_pet_black` after `pod_codex_pet`, and prints one stats line per twin.
  - Run `python3 scripts/gen_pro_codex.py`. If the total is above 1,240,000, stop and report it: the spec measured
    about 71 KB.
- [ ] **Step 6:** Run `bash test/run.sh`. Golden `--check` (Pro, both fonts; Max) must match, because nothing draws a
  twin yet. In `$MAX`, run `bash test/run.sh`.
- [ ] **Step 7:** Commit: red `test(pro): Codex black twins with edge patches (#4912)`, then green
  `feat(pro): emit Codex black twins with edge patches (#4912)`.

### Task 5: The black screens draw the twin

**Files:**
- Modify: `$FW/main/pod/pod_pet.c`, `$FW/main/pod/pod_pet.h`, `$FW/main/pod/home/ph_agent.c` (l.33),
  `$FW/main/pod/home/ph_talk.c` (l.81), `$MAX/main/app/max_view.c` (l.505)
- Test: `$FW/test/test_pod_pet.c`, `$FW/test/test_ph_views.c`, `$MAX/test/test_max_view.c`
- Re-record: `$FW/test/golden.txt`, `$FW/test/golden-liberation.txt`, `$MAX/test/golden.txt`
- `$FW/test/codex_size_baseline.txt`: only if a line falls outside 3%

**Failing test first:** the `test_pod_pet.c`, `test_ph_views.c` and `test_max_view.c` tests below.
**Depends on:** Task 2, Task 4. **Effort:** high.

**Interfaces:**
- Consumes Task 4's `pod_codex_pet_black` and `pod_codex_ask_black`, and Task 2's patch raster.
- Produces in `pod_pet.h`:
  - `extern const ht_pet_t pod_codex_pet_black;`
  - `extern const ht_pet_scene_t pod_codex_ask_black;`
  - `void pod_pet_draw_black(ht_scene_t *s, int x, int y, int side, const char *engine, pod_scene_t scene, uint32_t
    clock_ms, uint32_t started_ms, unsigned zoom8);`: `pod_pet_draw` with the pet's black twin where it has one.
    Ground stays `0xffffff`; flags are `DRAW_BEAT | DRAW_BLACK`.
- Produces in `pod_pet.c`:
  - `DRAW_BLACK = 4`.
  - `static const ht_pet_t *black_twin(const ht_pet_t *pet)`: `&pod_codex_pet_black` for `&pod_codex_pet`, else `pet`.
  - `pod_ask_scene_for(engine, bool black)` and `scene_of(pet, which, bool black)`. Only `draw()`'s art lookup passes
    `true`.
  - `draw()` takes layout (extent, zoom, origin, steps) from `scene_of(pet, scene, false)`. `play_scene` gets the
    twin scene, and `play_rest` gets the twin pet.
  - `pod_pet_draw_flat` adds `DRAW_BLACK` when `ground_rgb == 0x000000`.

- [ ] **Step 1: Write the failing tests in `test_pod_pet.c`** (call them from `main`).
  - `pet_test_black_twin`:
    - Clocks 0..5000 in steps of 37, zoom8 8 and 16. For Codex REST, WORK, ASK and SEND through
      `pod_pet_draw_black`, the frame run (`runs[0]`) lies in the twin array: `pod_codex_pet_black.cells`,
      `.working_scene->frames`, `pod_codex_ask_black.frames`, `.sending_scene->frames`. Through `pod_pet_draw`, it
      lies in the warm array.
    - Codex LISTEN and RELAX, and every scene of `claude`, `muse` and `fo`: the runs of the two draws are
      `memcmp`-equal.
    - `pod_codex_ask_black.frames == pod_codex_pet_black.sending_scene->frames`.
  - `pet_test_black_layout_same`: for every Codex scene at zoom8 8 and 16, at a few clocks, the two draws give the
    same count and every run is equal once `bitmap.asset` is zeroed. Drawing black after warm leaves
    `pod_pet_extent_scans()` unchanged.
  - `pet_test_flat_black_ground`: `pod_pet_draw_flat` of Codex REST with ground `0x000000` draws a twin frame. With
    `0x2C2826` (PH_RAISED, the Notices ground) it draws a warm frame.
  - `pet_test_black_rim_gone`:
    - Draw Codex REST and WORK at zoom8 16 (side 260) with both functions. Raster each over a black buffer, as
      `pet_render_on` does.
    - At least 500 pixels differ between the two rasters.
    - Over those pixels, the black raster's summed luma is lower than the warm raster's.
    - This stands in for the spec's source-based check, which needs the PNGs. Tasks 3 and 4 check against the source.
- [ ] **Step 2: Write the failing tests in `test_ph_views.c`** (new static functions, called from `main`).
  - `views_test_black_screens_twin`: a Codex agent.
    - Twin palette (`pod_codex_pet_black`'s or `pod_codex_ask_black`'s): the room (`ph_view_agent`) while working,
      asking and offline, Talk while sending (`ph_talk_scene`), and the Recap of a failed agent.
    - `pod_codex_pet.listening_scene`'s palette: Talk while listening.
    - Relax frames: the Recap of a finished agent.
    - Warm palette: the Notices face (`ph_view_inbox`) and the Home Working card.
  - `views_test_recap_notices_bake` (PM addition a):
    - Setup: one Codex agent, failed, with a `POD_UNREAD_FAILED` notice. Use a Recap nav (as `ROOM(id, POD_V_RECAP)`
      sets it up) and a Notices nav.
    - After `pod_cell_bake_reset()`, raster the Recap once: 1 bake, and its baked run's frame uses a twin palette.
      Then the Notices once: 2 bakes, warm palette, same `cells` pointer as the Recap's frame, but a different frame.
    - Then three laps, each `d = 0..2000` in steps of 66: raster the Recap at `t + d`, then the Notices at `t + d`.
      Record `made = pod_cell_bakes()` after lap 1.
    - After lap 3, all of these hold: `pod_cell_bakes() == made` (no start-over); `made == distinct Recap frames + 1`;
      `made <= 64`; `pod_cell_bake_px() <= 360u * 1024u`. Print `made` and the pixel count.
- [ ] **Step 3: Write the failing test in `test_max_view.c`.** `test_codex_black_twin`:
  - Overview cells with Codex agents asking, working and idle: each POD_CELL run in that cell uses a twin palette.
  - A done Codex agent's page: its frame run uses `pod_codex_pet.relaxing_scene`'s frames.
  - No run anywhere uses the warm `cells`, working or ask palette.
- [ ] **Step 4:** Run `bash test/run.sh` and, in `$MAX`, `bash test/run.sh`. Both must fail at the new checks.
- [ ] **Step 5:** Implement the Interfaces. Switch `ph_agent.c:33`, `ph_talk.c:81` and `max_view.c:505` to
  `pod_pet_draw_black`.
- [ ] **Step 6:** Both `run.sh` pass, including `codex_size.py`. If it prints `BAD`, re-record as in Task 3, Step 4.
- [ ] **Step 7:** Re-record the three golden files as in Task 3, Step 5, and run the golden key check. Pro changes may
  only be in `agent:`, `recap:` and `talk:` lines; Max changes only in `page1` and `page2`.
- [ ] **Step 8:** Commit: red `test(pro): black screens draw Codex's black twin (#4912)`, then green
  `fix(pro): draw Codex's black twin on the black screens and the Max (#4912)`.

## Verification

End to end: none. The goldens are the pixel check of every screen, and no backend, account or device app is involved.
Local gates: none (`python3 scripts/local-checks.py --list` on the touched paths prints `{}`).
[What PR CI does not run](../validation-and-release.md#what-pr-ci-does-not-run): none of its rows cover
`devices/harness-pro` or `devices/harness-max`.

**Host checks** (tester, this Mac, macOS arm64, one group, on the final head):
1. `cd $FW && bash test/run.sh`. This runs both generator `--check`s, `test_pro_codex.py`, `test_pro_ask.py`,
   `codex_size.py` and every `test_pod_*.c`, `test_ph_*.c`. Needs the cJSON from `~/esp/esp-idf-5.5.4`; no IDF build.
2. `cd $FW && bash test/golden.sh --check` and `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check`
   both print "screens match".
3. `cd $MAX && bash test/run.sh` and `bash test/golden.sh --check`.
4. **Golden key check.** Lines may change only for allowed keys, and every other line must stay byte-identical. Run it
   from the worktree root. It prints the changed keys for the PR body.

   ```bash
   python3 - 461fcfbc89 <<'EOF'
   import re, subprocess, sys
   rules = {'devices/harness-pro/firmware/test/golden.txt': r'(agent|recap|talk):',
            'devices/harness-pro/firmware/test/golden-liberation.txt': r'(agent|recap|talk):',
            'devices/harness-max/firmware/test/golden.txt': r'page[12]$'}
   keyed = lambda t: {l.split()[1]: l.split()[0] for l in t.splitlines() if l.strip()}
   bad = 0
   for path, allowed in rules.items():
       old = keyed(subprocess.run(['git', 'show', f'{sys.argv[1]}:{path}'], capture_output=True, text=True, check=True).stdout)
       new = keyed(open(path).read())
       changed = sorted(k for k in old if old[k] != new.get(k))
       outside = [k for k in changed if not re.match(allowed, k)]
       print(f'{path}: {len(changed)} changed: {" ".join(changed)}')
       if old.keys() != new.keys() or outside:
           print('  NOT ALLOWED:', outside or 'the key sets differ'); bad = 1
   sys.exit(bad)
   EOF
   ```

   Expect `talk:be@*` and `recap:docs@*` (Codex) among the changed Pro keys. Every `tabs*`, `inbox*`, `need:*`,
   `apps*` and `ota:*` line is unchanged.
5. `PH_PERF=1 bash test/test_ph_perf.sh` on a quiet Mac (the patch is on the raster's hot path): `agent:be`,
   `agent:cli`, `talk:be` and `talk:be:send` stay within its limit.

**PR CI** (automatic once the PR is ready): `firmware-checks` (the Pro's `run.sh` with Liberation on Linux),
`pro-golden`, `pro-firmware-build` (prints `harness_pro.bin: N bytes of L in ota_0`), `max-host-checks`, `max-golden`,
`max-firmware-build` (the same for `harness_max.bin`). Copy both printed fit lines into the PR body.

**PM steps (not tasks):**
- **Partition numbers (PM addition b):** the PM builds the Pro and Max firmware at the final head with its IDF, and
  puts each app partition's free space (`ota_0` size minus the app `.bin`) into the PR body, before (`461fcfbc89`)
  and after.
- **A look on a real Pro,** with the PM's own build.
  - Expect no warm-grey rim around the Codex robot in: the agent room (working, asking with the "?", offline resting,
    done relaxing), the Recap (done relaxing, failed resting) and Talk (listening, sending).
  - Expect Notices, Home and the Overview cards to look exactly as before.

## PM answers (2026-12-09)

1. **(A).** Our generators emit all eight fields, the tests add `NULL, NULL`, and `prune_pets.py` pads `pets.c`. No
   warning is turned off. Task 1 as written.
2. **Yes.** Send's paper plane is re-baked over black in place (0 B); only `talk:*:send` lines move. Task 3's marked
   step is in.
3. **No new Max golden.** `test_max_view.c` checks which art the Max draws; the Pro goldens check the pixels.

### Task 6 (#4949): Notices, the Needs you card and the Update (OTA) screen on black

PM go 2026-12-09 (#4949, Diego approved). Runs after Task 5. Effort medium.

**Files:** Modify `$FW/main/pod/home/ph_inbox.c`, `ph_need.c`, `ph_ota.c`; Test `$FW/test/test_ph_views.c`;
re-record `$FW/test/golden.txt`, `$FW/test/golden-liberation.txt`.

- Notices (`ph_inbox.c`): `BG` `PH_ROOM_BG` -> `PH_AGENT_BG`; the avatar box `AV_FILL` `PH_RAISED` -> `PH_AGENT_BG`
  (option A: the box melts into the black, as in the agent room). The REST pet at `:95` goes through
  `pod_pet_draw_flat` on ground `0x000000`, so Task 5's rule draws the black twin.
- The Needs you card (`ph_need.c`): `s->background` -> `PH_AGENT_BG` (the letter's covers in `ph_need_text.c` follow
  `s->background`); the dimmed buttons mix over `PH_AGENT_BG` instead of `PH_ROOM_BG` (`:62-65`);
  `ph_engine_logo(..., PH_ROOM_BG)` at `:104` -> `PH_AGENT_BG`. No pet is drawn there.
- The Update screen (`ph_ota.c`): `OTA_BG` `0x0E1B2C` -> `0x000000`; the ring's track `OTA_TRACK` and the inks stay.
- Unchanged: Home and Overview (`ph_overview.c`, `ph_view.c`'s `PH_GROUND`), the toast, the brightness.

**Failing test first** (`test_ph_views.c`): the Notices, Needs you and Update screens clear to `0x000000`; a dimmed
button's colours are mixed over black; the Notices REST pet of a Codex agent is drawn from the black twin's palette.

**Goldens:** besides Task 5's keys, only `inbox:`, `need:` and `ota:` keys (and any Update-screen key) may change, in
both fonts; every tab, Home and Overview key stays byte-identical (the Verification key-diff script, extended with
those prefixes).

### Task 7 (#4941): the listening waves fade toward black on the black screens

PM go 2026-12-09 (from Builder 1's #4941 design). Runs after Task 6 (both re-record the goldens). Effort medium.

**Files:** Modify `$FW/main/pod/pod_pet.c`, `$FW/main/pod/pod_pet.h`; Test `$FW/test/test_pod_pet.c`; re-record
`$FW/test/golden.txt`, `$FW/test/golden-liberation.txt`, `$MAX/test/golden.txt`.

- `pod_pet_draw_black` passes ground `0x000000` (not `0xffffff`), so the listening waves fade toward the black screen;
  `pod_pet.h`'s comment says so. `pod_pet_draw` keeps `0xffffff`. This replaces the spec's decision 5 (the waves were
  left to #4941, which this task closes).

**Failing test first** (`test_pod_pet.c`): Claude LISTEN drawn through `pod_pet_draw_black` fades its waves toward
black; through `pod_pet_draw` they still fade toward white.

**Goldens:** only Talk's listening keys (Pro `talk:be` in both fonts, and the Max's Talk lines if a Claude listens
there) may change beyond Tasks 5 and 6. The PR body says `Closes #4941`.
