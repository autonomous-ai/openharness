# Round dial: Needs you as an orange ring and a bubble pill (#4940) Implementation Plan

> **For agentic workers:** execute this plan with **docs/joining.md phase 3**, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** On the round dial's home face, an orange ring at the glass edge and an orange bubble pill with the Needs you
count replace the blue bell. The ring pulses for 30 s of time it can be seen after a new row arrives, then stays
solid; opening the Needs you screen ends the pulse at once. The Notices list (INBOX) leaves the round.

**Architecture:**
- A new pure drawing module, `needs_glow.c/.h`, draws the pill (box, bubble icon, count) and the ring (one
  `ht_ring_arc` run of 360°), and holds the pulse's pure parts: 4 colour steps, a 30 s budget drained only by seen
  time, and a bounded memory of row ids that tells a new row from a known one. `ui_habitat.c` calls it from
  `render_home`; `layout_bench.c` and the host tests call it directly.
- The bubble is a generated `ht_icon_t` (`gen_needs_bubble.py`, Pillow). The count is a new face, `inter_bold_30`,
  from `gen_focus_faces.py`.
- The habitat state gains two Needs-you-only fields, the pulse budget (`s.needs_pulse`) and the id memory
  (`s.needs_known`): a new row id refills the budget, only home frames that can be seen drain it, and `view(NEEDS)`
  empties it.
- While the pill shows, the face takes its existing `footer_action` path: the Working status is a straight line at
  y 334, and the relaxing line is left out.
- After that, the pet's alert, the bell, the INBOX view and every door into it come out of `focus.c` and
  `ui_habitat.c`.

**Tech Stack:** C11 (ESP32-S3 firmware, host-compiled with `cc` and sanitizers), Python 3 host tests that extract
`ui_habitat.c` functions by regex, Pillow 12.1.1, lv_font_conv 1.5.2 via npx, fontTools.

**Spec:** `docs/plans/2026-12-09-round-needs-pill-design.md` (approved, uncommitted in this worktree; updated with the
PM's answers of 2026-12-09). Mockup: the ×1.5 column of `devices/harness-device/mockup/needs-visible/index.html` in
the main checkout.

All paths are relative to the worktree
`/Users/duynguyen/go/src/github.com/autonomous-ai/autonomous-harness-wt/4940-round-needs-pill`, written `<W>` in
commands. `FW` = `devices/harness-device/firmware`, `HB` = `FW/main/ui/habitat`.

## Global Constraints

- **Host only:** no IDF build, no flash, no serial, no `harness device` commands, by anyone working on this plan.
  The PM does IDF, the on-device bench and the OTA.
- **Commands in the worktree:**
  - one command per Bash call;
  - no `&&`, `;` or pipes;
  - `git -C <W>` and absolute paths.
- **Test-first:** each task has a red commit (the failing test) and then a green commit. The docs task is one commit.
- **Pill:**
  - height 48, fully round, `#ff9f1c`;
  - top y 384, bottom y 432;
  - pad 19 on each side; 13 px between the bubble body and the count;
  - width made even so it centres on x 233.
- **Bubble:**
  - body 27 x 21, radius 6;
  - 6 px tail down-left at a quarter of the width;
  - `#1b1206`, with an orange "?" from Inter-Bold.ttf;
  - pre-rendered and anti-aliased, never hand-placed rects.
- **Count:** `inter_bold_30` (Inter 4.1 Bold, wght 700) from `devices/harness-pro/firmware/fonts/Inter-Bold.ttf`.
  - Read in place, never copied or downloaded.
  - Cut to the digits only: no "+".
  - Drawn as `"%u"` in `#1b1206` on the orange, with no cap: the daemon holds 40 cards at most, so 2 digits.
- **Ring:**
  - radius to the band middle 229.5 px, width 7, centre (233, 233), drawn after the face;
  - **one** `ht_ring_arc` run of 360°: mid 0, `half_deg` 180 (the relaxing discs already draw `half_deg` 180);
  - colours 100 / 62 / 25 / 62 % of `#ff9f1c` over black (RGB565 `ht_rgb` of `0xff9f1c`, `0x9e6311`, `0x402807`,
    `0x9e6311`; each channel `(c * pct + 50) / 100`);
  - a colour step repaints the full glass. The PM accepted that (2026-12-09): no renderer change, no damage bound.
- **Pulse window: 30 s the pulse can be seen** (PM, 2026-12-09, overriding the draft's "30 s from the rise"):
  - Seen = the home face is drawn (views HOME and AGENT, past `render_home`'s not-connected/loading and workspace-drag
    returns) with `clock_ms` non-zero (not `s.quiet`, not `display_is_asleep()`). The round has no other dimmed state.
  - A budget, `left` ms (`HT_NEEDS_PULSE_MS` = 30000 at a window's start), drains only by seen time: each seen home
    frame subtracts `(int32_t)(clock - at)` (negative counts 0, capped at `left`), where `at` is the clock of the
    previous seen frame; then `at = clock`. A frame that is not seen sets `at = 0` and drains nothing.
  - `at = 0` at: a window's start; a home render with `clock_ms` 0 or one of its early returns; any render of another
    view (`habitat_scene_take`); `power(false)` (the display going to sleep). So time asleep, quiet or off home never
    counts, and the gap from the last seen frame to leaving is not counted either (under one step: the window can only
    run long).
  - `power(true)` calls `change()` while `left > 0`, so waking redraws the face and the pulse resumes at once.
  - The step drawn is `(seen / 350) & 3` with `seen = 30000 - left`: a window starts full orange. The next ring
    deadline is `clock + min(350 - seen % 350, left)`, 0 made 1; none when `left` is 0 or `clock_ms` is 0. The last
    deadline of a window comes 250 ms after the step at seen 29750 and draws solid.
  - At `left == 0` the ring is solid `#ff9f1c`, with no redraws of its own, until the count is 0.
  - **Opening the Needs you screen ends the window** (PM, 2026-12-09, third answer): `view()` calls
    `ht_needs_pulse_stop(&s.needs_pulse)` when it switches to NEEDS, after its refusal returns. `needs_enter` (the
    pill's tap and the pull-down through `needs_open`, a row's page opening by itself from `surface_tick`, a wake
    included, a face's row through `open_asked`) and `needs_return` all call `view(NEEDS)`, and nothing else sets
    `s.view = NEEDS`, so this one place catches every way in; an open `view()` refuses (a live recording, a form, a
    draft) ends nothing. The id memory is not touched: its rows stay known, and only a new id starts a full window
    again. A row whose page opens by itself as it arrives does not pulse back on the face (the replace starts the
    window, the next `surface_tick` ends it).
  - Touch counts (the face is seen): while `s.touch_down` no ring wake is scheduled (existing gates) and the ring keeps
    the colour last drawn; the first frame after the lift drains the held time.
- **What restarts it: a new row id** (PM, 2026-12-09, overriding the draft's "the count goes up"):
  - After each `ht_needs_replace`, the update is new when (a) its row ids not in the memory outnumber the fall of the
    unseen remainder (`total - count`), or (b) the remainder rose (the PM's choice: a rise past the 8 counts as new).
    Reading (a) is the planner's: rows that move into the 8 from past it carry unknown ids, and answering a row must
    not pulse because one of them takes its place.
  - A new update refills `left = 30000`, `at = 0`. A swap with the count unchanged is new. A known id, a fall, or an
    update with no new row changes nothing.
  - A `once` row the daemon stamps again under the same id is a known id (PM, 2026-12-09, third answer): C7 counts it
    again, so the count can rise, from 0 too, but the ring comes back solid and does not pulse.
  - A bell count (`ht_needs_bell`) of 0 empties the budget: no ring, no deadline.
- **Id memory** (`ht_needs_known_t`, bounded, no growth): the last 16 distinct ids seen (`HT_NEEDS_KNOWN`), most
  recent first, plus the last remainder. Each update writes its rows' ids first, then the ids it held that are not
  among them, cut at 16. It always holds the current rows and at least the 8 that left last, so a row that goes, a
  count of 0 included, and comes back with the same id is known, unless 16 other ids were seen after it left.
  `ui_needs_forget` (the cable gone) keeps the memory; a reboot empties it (RAM), so every waiting row pulses once
  after a boot.
- **Clock:** the face clock `ms()` (`ms() | 1`, as `render_home`'s `clock`). The budget holds no start time (`at` only links
  two seen frames), so a wrap of `ms()` cannot restart a window. The one difference and the deadline are wrap-safe like the existing deadlines:
  `(int32_t)(a - b)`, and a deadline is never 0.
- **Pulse state:** new habitat fields, Needs-you-only:
  - `ht_needs_pulse_t needs_pulse;` `{uint32_t left, at;}`;
  - `ht_needs_known_t needs_known;` 16 ids of 16 B, a count and the last remainder (about 260 B in `s`).

  The old `bell_unread` / `notice_ms` are removed (Tasks 6 and 7), not reused.
- **Count source:** `ht_needs_bell(&needs)` alone. Ordinary notices add nothing.
- **Where they show:** the ring and the pill show only on the home face (views HOME and AGENT, both drawn by
  `render_home`), the Working face included.
- **Where they never show:** voice, the lists, Settings, the Needs you screen.
- **Pill hides with:** `s.voice_retry_until`, `carry.active`, `carry.error[0]`, `visit.available`.
- **The face under the pill:** `.footer_action` is true while the pill shows, as with a carried text:
  - the Working status becomes the straight line at `SCENE_LINE_Y` (334);
  - the relaxing face's lower-arc line is left out;
  - no curved status under the pill.
- **Pill hit:** `{83, 366, 300, 100}`, action `A_INBOX` → `notice_open()` → `needs_open()` at row 0.
  - Nothing happens with no row.
  - Registered before the face's `A_PET` target.
- **Run budget:** no `HT_RUNS` change (40). Worst case on the home face:
  - 11 face runs;
  - 8 relaxing shapes (Muse; Claude 6);
  - 3 for the pill, or 2 footer controls where the pill hides;
  - 1 ring;
  - 3 for the "Updated to" note.

  That is 26 at most.
- **Sounds and wakes unchanged:** `ui_notify_summary`, `ui_turn_error`, `ui_question_show` keep their beeps and wakes.
  `notice_add` still files notices. `question_prompt` and `is_question` still read them.
- **Stays:**
  - the bell glyph in `montserrat_14` (`HT_LV_BELL`, not re-cut);
  - `HT_BELL` (terminal glyph);
  - the pet packs' `alert_scene` format;
  - `ht_needs_bell` and `ht_needs_counts`.
- **No new copy.**
- **Previews, not goldens:** the suite checks runs. The `.ppm` previews are written for the PR body to
  `<W>/devices/harness-device/firmware/build/needs-pill-previews/`. `build/` is ignored by `FW/.gitignore`.
- **Face generator toolchain:** `gen_focus_faces.py` needs fontTools.
  - The default `/usr/bin/python3` lacks it. `/usr/local/bin/python3.11` has fontTools 4.59.0.
  - On 2026-12-09, with node v20 and the cached `lv_font_conv@1.5.2`, `/usr/local/bin/python3.11 -I
    FW/scripts/gen_focus_faces.py` reproduced today's `focus_faces.c` and `.h` byte for byte.
  - Use that interpreter. Do not install packages into the system python.

## Review Focus

1. **The count drops to 0 under a finger:** the pill's hit from the last frame is still registered. A tap must
   open nothing (no Notices list, no voice). Test in Task 8.
2. **A two-digit count (12, 40):** the pill stays even-width, centred on 233 and inside the glass at y 384..432. The
   count's ink stays inside the pill's padding. Test in Task 3.
3. **The ring's ends:** a 360° run has two hard ends that meet at mid ± 180 (the left edge). Along the band's middle
   radius there is no gap at any angle, there included. Test in Task 3.
4. **Rows past the 8 sent:** the pill counts `total`, as `ht_needs_bell` does, so total 40 with 8 rows shows "40".
   Test in Task 7.
5. **The pulse ends:** after 30 seen seconds there is no ring deadline. A dial with a row waiting must not wake 2.9
   times a second for longer than that, and nothing but a new row id may refill the budget. Asleep, quiet, touched or
   off home, no ring wake is scheduled at all, and no time drains. Once the Needs you screen has opened, the face it
   goes back to has no ring wake either. Test in Tasks 3 and 4.
6. **Under the pill:** the Working face with a row waiting draws its status straight at y 334, never on the lower
   arc under the pill. Test in Task 7.

---

## File Structure

| File | Responsibility | Tasks |
| --- | --- | --- |
| `FW/scripts/gen_focus_faces.py` | adds `inter_bold_30` (digits only) read from the Pro's Inter-Bold.ttf, with provenance | 1 |
| `HB/focus_faces.c`, `HB/focus_faces.h` | generated; gain `ht_lv_inter_bold_30`, nothing else changes | 1 |
| `FW/scripts/gen_needs_bubble.py` (new) | draws the bubble at 8× with Pillow, reduces it, writes the icon; `--check` | 2 |
| `HB/needs_bubble.c`, `HB/needs_bubble.h` (new, generated) | `extern const ht_icon_t ht_icon_needs_bubble;` | 2 |
| `HB/needs_glow.c`, `HB/needs_glow.h` (new) | the pill, the one-run ring, the pulse budget, the id memory: pure, no `s` | 3 |
| `FW/main/CMakeLists.txt` | `BOARD_SRCS` gains `needs_bubble.c` (2) and `needs_glow.c` (3) | 2, 3 |
| `HB/layout_bench.c` | a pulse-step report (damaged px, raster µs, against a pet frame) | 5 |
| `HB/focus.c`, `HB/focus.h`, `HB/character_types.h` | THE ALERT and the face's `notices` and `notice_ms` go | 6 |
| `HB/ui_habitat.c` | render_home's pill and solid ring (7), the pulse window (4); the bell, the INBOX view and its doors go | 6 → 7 → 4 → 8 → 9 |
| `HB/display_habitat.c`, `HB/runtime.h`, `FW/main/ui/ui_screens.h` | the inbox scene receipt and `ui_notif_open` go | 9 |
| `FW/test/test_touch_ui.py` | pill, ring, window, doors, inbox removal; writes the previews | 6 → 7 → 4 → 8 → 9 |
| `FW/test/run.sh` | the bubble `--check`; new Python tests | 1, 2, 3, 9 |
| `docs/cli.md` | the round shows no list, only a pill that counts the Needs you rows | 10 |

## Tasks

### Task 1: The count face `inter_bold_30`

**Effort:** high. **Depends on:** none.

**Files:**
- Modify `FW/scripts/gen_focus_faces.py`:
  - a `COUNT` entry next to `WORDMARK`: `('inter_bold_30', <abs path of devices/harness-pro/firmware/fonts/Inter-Bold.ttf>, 30, '0123456789')`;
  - cut with `cut_kerning`;
  - the docstring records the provenance: Inter 4.1, OFL 1.1 in `devices/harness-pro/firmware/fonts/LICENSE-Inter.txt`,
    the release zip URL, zip sha256 `9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e`, file sha256
    `288316099b1e0a47a4716d159098005eef7c0066921f34e3200393dbdb01947f`;
  - before converting, the generator checks the file's sha256 and stops on a mismatch.
- Modify (generated): `HB/focus_faces.c`, `HB/focus_faces.h`.
- Test: `FW/test/test_generated_unique.py`.

**Interfaces:**
- Produces: `extern const ht_pfont_t ht_lv_inter_bold_30;` in `focus_faces.h`. Its `.base` is an `ht_font_t` usable
  with `ht_measure` and `ht_text`.

- [ ] **Step 1: Failing test.** In `test_generated_unique.py`:
  - `len(new) == 9`;
  - the per-face ASCII/Vietnamese loop also skips `ht_lv_inter_bold_30`;
  - new: `count = new['ht_lv_inter_bold_30']`;
  - `set(count['codes']) == set(range(48, 58))`, plus 32 only if the cut keeps space, as the wordmark's does: pin
    whichever the cut produces and say so in a comment. No 43 ("+");
  - `count['ascent']` between 27 and 31;
  - the generator's text contains `Inter-Bold.ttf` and the file sha256 above.
- [ ] **Step 2:** `python3 <W>/FW/test/test_generated_unique.py` → FAIL (`len(new) == 8`). Commit the red test.
- [ ] **Step 3:** Add the face and run `/usr/local/bin/python3.11 -I <W>/FW/scripts/gen_focus_faces.py`.
- [ ] **Step 4:** Run the test → PASS. `git -C <W> diff --numstat -- <HB>/focus_faces.c` shows **0 deleted lines**:
  every existing face is byte-identical.
- [ ] **Step 5:** Run `python3 <W>/FW/test/test_inter_fallback.py`, `python3 <W>/FW/test/test_focus_only.py` and
  `bash <W>/FW/test/run.sh` → PASS. Commit.

### Task 2: The bubble asset and its generator

**Effort:** high. **Depends on:** none.

**Files:**
- Create: `FW/scripts/gen_needs_bubble.py`, `HB/needs_bubble.c`, `HB/needs_bubble.h` (generated).
- Modify: `FW/main/CMakeLists.txt` (`BOARD_SRCS` += `"ui/habitat/needs_bubble.c"`), `FW/test/run.sh`.
- Test: `FW/test/test_needs_bubble.py` (new; added to `run.sh`). CI's `firmware-checks` also runs it by its
  `test_*.py` glob. It must not import PIL, because CI installs none.

**Interfaces:**
- Produces: `extern const ht_icon_t ht_icon_needs_bubble;` (28 x 28, RGB565 in panel order + alpha, as
  `lvgl_icons.c`).
- Placement: the body's top-left is the icon's (0, 0). Drawn at `(pill_x + 19, 395)`, the body's top at pill top +
  11, as the mockup's `bubbleAt`.

**Geometry** (the mockup's ×1.5 `bubbleAt`, ih 21, recorded in the generator's docstring), drawn at 8× and reduced
with a box filter:
- body: (0, 0)–(27.3, 21), radius 6.3;
- tail: (13.94, 21) → tip (6.38, 27.3) → (7.64, 21);
- fill: `#1b1206`;
- "?": Inter-Bold.ttf, size 16.8 px, centred at x 13.65, baseline y 16.38, `#ff9f1c`;
- outside the shape alpha is 0, so the pill's orange shows through with no seam.

Usage: `gen_needs_bubble.py` writes the file. `gen_needs_bubble.py --check` compares and exits 1 with "stale:
needs_bubble.c", as `gen_pets.py --check`. It imports PIL at the top.

- [ ] **Step 1: Failing test.** `test_needs_bubble.py` compiles a C body against `needs_bubble.c` and `terminal.c`
  and checks:
  - `w == 28 && h == 28`;
  - the corner alphas (0,0), (27,0) and (27,27) are 0;
  - pixel (3, 10): alpha 255, colour `panel16(ht_rgb(0x1b1206))`;
  - a pixel in the "?" stroke at about (13, 8): alpha 255, red channel ≥ 28 (orange);
  - the tail tip row y 26 has alpha > 0 only within x 5..9;
  - drawn with `ht_icon` over an `ht_box` of `ht_rgb(0xff9f1c)` and rasterised: no pixel outside the shape differs
    from the box colour.

  In Python, the test also asserts that `run.sh` contains `gen_needs_bubble.py" --check`.
- [ ] **Step 2:** `python3 <W>/FW/test/test_needs_bubble.py` → FAIL (no `needs_bubble.c`). Commit red.
- [ ] **Step 3:** Write the generator, run it, and add the `--check` line after `gen_arc_geometry.py --check` in
  `run.sh`, plus `python3 "$here/test_needs_bubble.py"`. Add the source to CMakeLists.
- [ ] **Step 4:** Run the test → PASS. `python3 <W>/FW/scripts/gen_needs_bubble.py --check` → exit 0. Commit.

### Task 3: `needs_glow`: the pill, the ring, the pulse budget, the id memory

**Effort:** high. **Depends on:** Task 1 (`ht_lv_inter_bold_30`), Task 2 (`ht_icon_needs_bubble`).

**Files:**
- Create: `HB/needs_glow.c`, `HB/needs_glow.h`.
- Modify: `FW/main/CMakeLists.txt` (`BOARD_SRCS` += `"ui/habitat/needs_glow.c"`), `FW/test/run.sh`.
- Test: `FW/test/test_needs_glow.py` (new, compiles C like `test_focus_only.py`).

**Interfaces** (`needs_glow.h`):

```c
#define HT_NEEDS_ORANGE 0xff9f1c
#define HT_NEEDS_INK 0x1b1206
enum { HT_NEEDS_PILL_Y = 384, HT_NEEDS_PILL_H = 48, HT_NEEDS_PILL_PAD = 19, HT_NEEDS_PILL_GAP = 13,
       HT_NEEDS_BUBBLE_W = 27, HT_NEEDS_BUBBLE_DY = 11, HT_NEEDS_RING_STEP_MS = 350, HT_NEEDS_PULSE_MS = 30000 };
#define HT_NEEDS_PILL_HIT ((ht_rect_t){83, 366, 300, 100})
// Three runs: the box, the bubble icon, the count ("%u"). *box gets the pill's rect. False when the scene is full.
bool ht_needs_pill(ht_scene_t *scene, unsigned count, ht_rect_t *box);
// One ht_ring_arc run, the full circle: centre 233*16, radius 3672 (229.5 px), width 112, mid 0, half 180.
bool ht_needs_ring(ht_scene_t *scene, uint8_t step);
uint16_t ht_needs_ring_colour(uint8_t step);         // ht_rgb of the table, step & 3

// The pulse window: 30 s of time the pulse can be seen. left: ms still to pulse, 0 = solid. at: the face clock
// (ms() | 1) of the last frame that was seen, 0 = the chain is broken (nothing seen since, or a window's start).
typedef struct { uint32_t left, at; } ht_needs_pulse_t;
void ht_needs_pulse_start(ht_needs_pulse_t *);       // left = HT_NEEDS_PULSE_MS, at = 0
void ht_needs_pulse_stop(ht_needs_pulse_t *);        // left = 0, at = 0: the window ends (count 0, or NEEDS opened)
// One frame. clock_ms: the face clock when the pulse is seen, 0 when it is not. Seen and at != 0: drains
// d = (int32_t)(clock_ms - at), d < 0 counted 0, at most left. Then at = clock_ms (0 when not seen).
// Returns the step to draw: 0 when left is 0 or clock_ms is 0, else ((HT_NEEDS_PULSE_MS - left) / 350) & 3.
uint8_t ht_needs_pulse_frame(ht_needs_pulse_t *, uint32_t clock_ms);
// After that frame: the next ring deadline, 0 = none (left 0 or clock_ms 0). Else, with seen = 30000 - left,
// clock_ms + min(350 - seen % 350, left), 0 made 1.
uint32_t ht_needs_pulse_next_ms(const ht_needs_pulse_t *, uint32_t clock_ms);

// The ids the dial has seen, to tell a new row from a known one. Bounded: no growth.
enum { HT_NEEDS_KNOWN = 16 };
typedef struct { char id[HT_NEEDS_KNOWN][sizeof ((ht_need_t *)0)->id]; uint8_t count; int unseen; } ht_needs_known_t;
// After ht_needs_replace: true when the list holds a new row. unknown = its row ids not in k; was = k->unseen,
// now = n->total - n->count. New when now > was, or unknown > max(was - now, 0). Then k holds n's ids first, in
// frame order, then its own others not among them, cut at HT_NEEDS_KNOWN; k->unseen = now.
bool ht_needs_known_update(ht_needs_known_t *k, const ht_needs_t *n);
```

`needs_glow.h` includes `needs.h` for `ht_need_t` / `ht_needs_t`; `ht_needs_known_update` reads only the struct, so
the test needs no `needs.c`.

The last deadline of a window comes at seen 30000: 30000 is not a multiple of 350, so the step drawn at seen 29750
(step 1, 62 %) is followed 250 ms later by one redraw that paints the solid colour.

Pill layout:
- `cw = ht_measure(&ht_lv_inter_bold_30.base, text)`;
- `w = 2*19 + 27 + 13 + cw`, plus 1 if odd;
- `x = (466 - w) / 2`;
- `ht_box(x, 384, w, 48, 24, orange, orange)`;
- `ht_icon(x + 19, 395, &ht_icon_needs_bubble)`;
- the count at `x + 19 + 27 + 13`, with its baseline at y 419 (the mockup's pill top + 34.8), fg ink, bg orange.

- [ ] **Step 1: Failing tests.** All values in `test_needs_glow.py`:
  - `pill_one`: `ht_needs_pill(&s, 1, &b)` adds exactly 3 runs.
    - `b.y == 384 && b.h == 48 && b.w % 2 == 0 && 2*b.x + b.w == 466`;
    - run 1 is a sprite at `(b.x + 19, 395)`;
    - run 2's text is `"1"`, font `&ht_lv_inter_bold_30.base`, x `b.x + 59`;
    - rasterised, the digit's ink rows lie within y 396..420 and are centred on 408 ± 1.
  - `pill_wide` (Review Focus 2): counts 9, 12 and 40 keep the `pill_one` rect rules. The pill's four corners at
    y 384 and 432 lie inside the circle of radius 233 about (233, 233). The count's ink ends at least 17 px before
    `b.x + b.w`.
  - `ring_run`: `ht_needs_ring(&s, 0)` adds exactly 1 run with `ring.set`, `r16 == 3672`, `w16 == 112`,
    `cx16 == cy16 == 233*16`, `cosh == -16384` (half 180), colour `ht_rgb(0xff9f1c)`.
  - `ring_colours`: steps 0..3 give `ht_rgb` of `0xff9f1c, 0x9e6311, 0x402807, 0x9e6311`, and step 4 equals step 0.
  - `pulse_budget` (pure; `frame` = `ht_needs_pulse_frame`, `next` = `ht_needs_pulse_next_ms`, `R = 1001`):
    - the 30 s at 350 ms steps: `start`, then a loop over `k = 0..85` framing at `R + 350*k`: step `k & 3`, `next ==
      R + 350*(k+1)` for `k < 85`, and at `k = 85` (seen 29750, step 1) `next == R + 30000`;
    - solid after 30 seen seconds: the frame at `R + 30000` returns 0, `left == 0`, `next == 0`; the same at
      `R + 30001` and `R + 600000`;
    - not seen drains nothing: `start`, frames at `R` and `R + 3500` (seen 3500), `frame(0)` (`at == 0`, returns 0,
      `next(…, 0) == 0`), then a seen frame at `R + 100000`: `left == 26500`, step `(3500 / 350) & 3 == 2`, next
      `R + 100000 + 350`. A row started while not seen: `start`, `frame(0)`, then the first seen frame at any clock:
      `left == 30000`, step 0, next clock + 350 (the full window);
    - held time counts: frames at `R` and `R + 5000` with none between (a 5 s hold): `left == 25000`; a hold longer
      than `left` ends it: the next frame returns 0 and `next == 0`;
    - a clock that runs backwards (`R - 2` after `R`) drains 0; `stop` → `left == 0`, step 0, next 0;
    - ended halfway (the Needs you screen opened): frames at `R` and `R + 3500`, then `stop`, then seen frames at
      `R + 10000` and `R + 20000`: each returns 0, `left == 0`, next 0; then `start` and a seen frame: `left == 30000`,
      step 0, next clock + 350;
    - wrap: `start`, frames at `0xFFFFFF01u` and `0xFFFFFF01u + 400` (wrapped): `left == 29600`, step 1, next
      `0xFFFFFF01u + 700` (wrapped), non-zero.
  - `known_ids` (pure; `ht_needs_t` built in C with `count`, `total` and ids only; `upd` = `ht_needs_known_update`):
    - first list {A, B}, total 2: true; the same again: false;
    - a fall {A}: false; {A, B} again (B went and came back): false;
    - a swap {A, B} → {A, C}, count unchanged: true;
    - a `once` row A stamped again (`stamp` changed, `seen` false), ids unchanged: false;
    - to 0 rows and back: {} then {A}: false (A is known);
    - the unseen remainder rising: 8 rows, total 8 → the same 8 rows, total 9: true;
    - a row moving in from past the 8: 8 rows total 10 → one of them gone and a never-seen id in its place, total 9
      (remainder 2 → 1): false; from the same start, two rows gone and two never-seen ids, total 9 (2 unknown, fall 1):
      true;
    - the bound: after {A}, 16 lists of one fresh id each (X1..X16): `count` never above 16; then {X2} (15 others
      seen since): false; then {A} (16 others seen since it left): true.
  - `ring_edge` (Review Focus 3): rasterise the ring.
    - Every pixel whose centre lies at distance 229.5 ± 2.5 from (233, 233) equals full orange, at all 360 × 4 sample
      angles, 180° (where the run's ends meet) included. No gap.
    - The outermost touched radius is ≤ 233.
    - If the ends leave a gap, stop and report: do not change the renderer.
- [ ] **Step 2:** `python3 <W>/FW/test/test_needs_glow.py` → FAIL (no `needs_glow.h`). Commit red.
- [ ] **Step 3:** Implement `needs_glow.c`. Add it to CMakeLists and add `python3 "$here/test_needs_glow.py"` to
  `run.sh`.
- [ ] **Step 4:** Run the test → PASS. Commit.

### Task 4: The pulse window on the home face

**Effort:** xhigh: `ui_needs_replace` and `ui_needs_forget` write the budget and the id memory under `display_lock`
from the cable side, `power()` runs from the touch, PTT and render tasks, and the render reads and drains the
budget; the wake schedule is battery behaviour. **Depends on:** Task 3 (the budget and memory functions), Task 7
(the solid ring in `render_home`; the previous `ui_habitat.c` and `test_touch_ui.py` task).

**Files:**
- `HB/ui_habitat.c`:
  - `s` gains `ht_needs_pulse_t needs_pulse;` and `ht_needs_known_t needs_known;` (Global Constraints, Pulse state).
  - New `static void needs_glow_note(bool update)`:
    - `fresh = update && ht_needs_known_update(&s.needs_known, &needs)`;
    - `!ht_needs_bell(&needs)` → `ht_needs_pulse_stop(&s.needs_pulse)` (no ring at 0);
    - else `fresh` → `ht_needs_pulse_start(&s.needs_pulse)`.
  - Called with `true` at the end of `ui_needs_replace` (after `ht_needs_replace`, before `change()`); with `false`
    in `ui_needs_forget` (after `ht_needs_forget`; the memory stays) and at the top of `render_home`, which also
    catches a count that falls to 0 when a `once` row's page is seen (C7).
  - `render_home`:
    - its not-connected/loading and workspace-drag returns call `ht_needs_pulse_frame(&s.needs_pulse, 0)` (not seen);
    - `seen = (s.view == HOME || s.view == AGENT) ? f_.clock_ms : 0`, and `step = ht_needs_pulse_frame(&s.needs_pulse,
      seen)`, once per render, whether or not the ring draws;
    - the ring draws `ht_needs_ring(f, step)` when a row waits;
    - `s.pet_next_ms` = the earlier non-zero of `ht_focus_pet_next_ms` and `ht_needs_pulse_next_ms(&s.needs_pulse,
      seen)`, compared with `(int32_t)(a - b) < 0`. The existing HOME/AGENT and `!s.touch_down` gates in
      `surface_tick` (1438) and `habitat_next_wake_ms` (4101) then cover the ring.
  - `habitat_scene_take`: before its `switch`, `if (s.view != HOME && s.view != AGENT)
    ht_needs_pulse_frame(&s.needs_pulse, 0);` (off home is not seen).
  - `power(bool on)`: off → `ht_needs_pulse_frame(&s.needs_pulse, 0)`; on → `if (s.needs_pulse.left) change();`, so
    the face redraws on waking (a touch or PTT wake does not redraw by itself) and the pulse resumes.
  - `view(view_t v)`: after `s.view = v;`, `if (v == NEEDS) ht_needs_pulse_stop(&s.needs_pulse);` (Global
    Constraints, Opening the Needs you screen ends the window). Below the refusal returns, so a refused open ends
    nothing. Not in `needs_enter`, which `needs_return` bypasses.
  - `render_voice`'s `pet_next_ms` (2564) does not take the ring.
- `FW/test/test_touch_ui.py`:
  - the mirrored `s` struct (74-116) gains the two fields;
  - the extracted-function list (299-307) gains `needs_glow_note` and `power` (`view`, `needs_enter`, `needs_open`,
    `needs_back`, `needs_return` and `surface_tick` are already there);
  - the mirror `scene_take` (433) gains the same off-home line as `habitat_scene_take`. It calls `render_home` for
    SETTINGS and other views before drawing them, so `render_home`'s own view gate is what keeps those frames unseen
    there;
  - new `pulse_checks(dir)` and `needs_seen_checks()`, both called from `main()`.

- [ ] **Step 1: Failing tests,** `pulse_checks`, each with `fake_ms` driven by the test (`R = 1001`, the clock of
  `fake_ms` 1000), on a face whose pet has no deadline of its own, or compared against `ht_focus_pet_next_ms` of the
  same face:
  - **30 s at 350 ms steps:** row A arrives (`ui_needs_replace`) at `fake_ms` 1000 on the awake home face →
    `s.needs_pulse.left == 30000`; the render draws the ring full orange and the next ring deadline is `R + 350`. In a
    loop, advancing `fake_ms` to each deadline makes `surface_tick` redraw; the ring's colour is step `(k+1) & 3` and
    the next deadline `R + 350*(k+2)`, until the last one at `R + 30000`;
  - **solid after 30 seen seconds:** at `R + 30000` and later the ring is `ht_rgb(0xff9f1c)`, `left == 0`, there is
    no ring deadline, and `habitat_next_wake_ms` schedules nothing for the ring;
  - **asleep does not count:** row A arrives with `fake_asleep` at 1000; the asleep render draws it full orange with no
    ring deadline; at 40000 `fake_asleep = false` and `power(true)` → a redraw is asked (`s.dirty`), and that render
    starts the full window: `left == 30000`, deadlines every 350 ms from `40001` to `40001 + 30000`;
  - **quiet does not count:** the same with `s.quiet` from 1000 to 40000;
  - **off home does not count:** the same with the view SETTINGS from 1000 to 40000 (no ring run, no ring wake there),
    then HOME: the full window from the first home render;
  - **an interrupted window goes on:** seen frames at `R` .. `R + 9800` (28 steps), then `power(false)`, asleep 60 s,
    `power(true)` and a render at `R + 70000`: `left == 20200`, step `28 & 3 == 0`, next deadline `R + 70350`; the
    same through SETTINGS instead of sleep;
  - **touch counts:** a seen frame at `T` inside the window, then `s.touch_down`: `habitat_next_wake_ms` schedules no
    ring wake; lift at `T + 2000` and render: `left` is 2000 lower than after the frame at `T` (the held time drained);
  - **a new id restarts it:** after the window, row B (a new id) at `fake_ms` 50000 → `left == 30000` and deadlines
    from `50001`;
  - **a swap with the count unchanged restarts it:** after the window, {A, B} → {A, C} → `left == 30000`;
  - **a known id or a fall does not:** {A, B, C} → {A, B} inside the window keeps `left` and its deadlines; after the
    window {A, B, C} → {A, B} keeps the ring solid with no deadline; {A, B} → {A, B, C} (C went and came back) keeps
    it solid;
  - **a rise in the unseen remainder restarts it:** after the window, 8 rows with total 8 → the same 8 rows with
    total 9 → `left == 30000`;
  - **no ring at 0:** `ui_needs_forget`, or a replace with 0 rows → no `ring.set` run, no ring deadline,
    `left == 0`; then A again (known) → the ring solid, no deadline; then a new id → a window. A `once` row's page
    seen (C7) taking the count to 0 → the next home render draws no ring and `left == 0`;
  - **a `once` row stamped again stays solid:** a `once` row A (rows built as `needs_rows_once` does), its page seen,
    count 0; the same id A with a new `.stamp` → the count is 1 again, the ring solid `ht_rgb(0xff9f1c)`, `left == 0`,
    no ring deadline;
  - **the Needs you screen ends the window** (new `needs_seen_checks`), each way in from a window part-drained on the
    awake home face (row A at `R`, seen frames to `R + 3500`):
    - the pill's tap (`needs_touch` at (233, 410)) → `s.view == NEEDS`, `left == 0`;
    - the pull-down from the face (`needs_drag` down) → the same;
    - a row that may take the screen (`needs_rows("aB", …)`, B new) → `needs_tick` opens B's page by itself
      (`needs.by_itself`) → `left == 0`, though B's update had just refilled it;
    - after each, `needs_back()` and a home render at `R + 5000`: the ring drawn solid `ht_rgb(0xff9f1c)`, no ring
      deadline, `habitat_next_wake_ms` schedules nothing for the ring, and the same at `R + 40000`;
    - then the known rows again ({A} or {A, B}, A gone and back included) → still solid, no deadline; then a new id C →
      `left == 30000`, deadlines every 350 ms from the next home render (the full window);
    - the page coming back (`needs_return`): on NEEDS, a MESSAGE over the page (`s.needs_under`), a new id C arrives
      (`left == 30000`), then `needs_return()` → `s.view == NEEDS`, `left == 0`;
    - refused: with `s.voice_open` (VOICE up), `needs_open()` leaves `s.view == VOICE` and `left` unchanged.
- [ ] **Step 2:** `python3 <W>/FW/test/test_touch_ui.py` → FAIL. Commit red.
- [ ] **Step 3:** Implement. Update the mirrored struct, the function list and the mirror `scene_take`.
- [ ] **Step 4:** `python3 <W>/FW/test/test_touch_ui.py`, then `bash <W>/FW/test/run.sh` → PASS. Commit.

### Task 5: The layout bench reports a pulse step

**Effort:** high. **Depends on:** Task 3.

**Files:** `HB/layout_bench.c`, `FW/test/test_layout_bench.py`.

**What the planner found** (scratch probe, `HB/terminal.c` as on base `0131586015`): a ring that only changes colour
damages `{0, 0, 466, 466}`, the whole glass. `ht_ring_arc`'s bounds start at the centre point, and the ring's box is
the glass. The PM accepted this on 2026-12-09, so the bench reports the cost and asserts no bound.

**Interfaces:**
- Produces: `void ht_layout_pulse_report(uint16_t *scratch, ht_scene_t *a, ht_scene_t *b);` in `layout_bench.c`
  (declared where `ht_layout_benchmark` is).
- Workload: the Working face (`make_scene`, its existing face) plus `ht_needs_pill(…, 2, …)` and
  `ht_needs_ring(…, 0)`, against the same face at ring step 1 and the same `clock_ms`.
  - It logs `PULSE rects=%u damaged=%u glass_pct=%u raster_us=%lu` (raster = the existing `raster()` over the
    damage, median of 20).
  - Then `PETFRAME rects=%u damaged=%u raster_us=%lu` for the same face across its next pet frame
    (`ht_focus_pet_next_ms`).
- `ht_layout_benchmark` calls it once after `END`. The `BLOCK` and `paints` counts do not change.

- [ ] **Step 1: Failing test.** In `test_layout_bench.py`:
  - `log_message` also counts `PULSE` and `PETFRAME`; assert each appears once per first run, and `blocks == 96`,
    `paints == 1968` as before. Add `needs_glow.c` and `needs_bubble.c` to the compile list.
  - A second build, `-DLAYOUT_PULSE_REAL_CLOCK=1`, whose test body defines `esp_timer_get_time` from
    `clock_gettime(CLOCK_MONOTONIC)`. It calls `ht_layout_pulse_report` alone and prints both lines to stdout (host
    numbers for the PR body).
- [ ] **Step 2:** `python3 <W>/FW/test/test_layout_bench.py` → FAIL (no `PULSE`). Commit red.
- [ ] **Step 3:** Implement. Run → PASS. Copy the two printed lines into the task report. Commit.

### Task 6: The pet's alert goes (focus.c THE ALERT)

**Effort:** high. **Depends on:** none.

**Files:**
- `HB/focus.c`:
  - remove `alert_scene()` (≈252-270), `code_alert`/`ALERT_*` (≈271-300), `ht_focus_alert_shown`,
    `ht_focus_alert_pop_ms`, the alert branch of `ht_focus_pet_next_ms` (≈536-543), the alert drawing (≈911-915,
    958-991), and the comments at ≈994 and ≈1028 that name the bell pill;
  - the relaxing line's condition (1026) becomes `relax && !f->footer_action`: whatever has the lower edge sets
    `footer_action`.
- `HB/focus.h`: remove its two declarations (46-50).
- `HB/character_types.h`: remove `notice_ms` and `notices` (52-55).
- `HB/ui_habitat.c` `render_home`, only the lines feeding them:
  - `again`, `s.notice_ms`, `.notice_ms`, `.notices`, `told`, `bubble`;
  - the bubble hit (1659);
  - `.footer_action` gains `|| bell`, so the relaxing line stays out under the bell as before. Task 7 turns `bell`
    into `pill`;
  - the bell then shows on every face where `bell` holds, until Task 7 replaces it.
- Tests:
  - `FW/test/test_character.c`:
    - `custom_face`'s `notices` argument (≈1789-1795);
    - `alert_box`;
    - `focus_custom_pet_working_alert` (≈1932-1976);
    - `focus_custom_ink_inside_r230` (≈1977-2016; keep its ink-inside-r230 check for a face without notices);
    - the relaxing-with-notices block (≈1888-1901) keeps only its `footer_action` case;
    - `builder_face`'s `notices` (≈2062-2069, ≈2120-2126);
    - the icon list entry `HT_LV_BELL` (235), only if no other test needs it.
  - `FW/test/test_touch_ui.py`: the mirrored `notice_ms` field (98), `home_is_today` (1195), the working-scene alert
    block (≈5697-5770).

- [ ] **Step 1: Failing test.** In `test_character.c`, `focus_working_no_alert`: a Working face with a pet whose pack
  has an `alert_scene`, at any `clock_ms`, draws the same runs as the same face drawn before any notice. Its run
  count equals the count of a face built with no alert fields. Also assert `ht_focus_pet_next_ms` is the pet frame's
  deadline alone.

  It fails today: set the old fields in the red commit through a `#ifdef` guard that the green commit drops, or
  assert by run comparison against a face with `notices = 3`.
- [ ] **Step 2:** `bash <W>/FW/test/run.sh` → FAIL at `test_character`. Commit red.
- [ ] **Step 3:** Remove the code and the fields. Update the listed tests.
- [ ] **Step 4:** `bash <W>/FW/test/run.sh` → PASS. Also run `python3 <W>/FW/test/test_layout_bench.py` (it builds
  `focus.c`). Commit.

### Task 7: The home face draws the pill and the ring instead of the bell

**Effort:** high. **Depends on:** Task 3, Task 6 (the previous `ui_habitat.c` and `test_touch_ui.py` task).

**Files:**
- `HB/ui_habitat.c`:
  - `#include "needs_glow.h"`;
  - remove `focus_bell` (1505-1525), `notice_unread` (404-417), the `needs_bell` wrapper (457-460; callers use
    `ht_needs_bell(&needs)`), `s.bell_unread` (277) and `s.notice_ms` (278);
  - `render_home`:
    - `unsigned waiting = ht_needs_bell(&needs)`;
    - `pill = waiting && !s.voice_retry_until && !carry.active && !carry.error[0] && !visit.available`;
    - `.footer_action = carry.active || carry.error[0] || visit.available || pill`: the Working status goes to the
      straight line at `SCENE_LINE_Y` (334) and the relaxing line is left out, as with a carried text;
    - after `ht_character_face`: `ht_needs_pill(f, waiting, &box)` when `pill`, and `ht_needs_ring(f, 0)` (solid;
      Task 4 adds the pulse) when `waiting`;
    - `s.pet_next_ms` stays `ht_focus_pet_next_ms` alone in this task;
    - the hit `(hit_t){HT_NEEDS_PILL_HIT, A_INBOX, 0, true}` when `pill`, before `A_PET`;
    - `.status` no longer blanks on `bell`.
  - `render_agent` uses the same path (it calls `render_home`).
- Tests:
  - `FW/test/test_touch_ui.py`:
    - the mirrored `s` struct (74-116);
    - the extracted-function lists (299-307): drop `focus_bell`, `notice_unread` and `needs_bell`; add nothing from
      `needs_glow`, which is compiled;
    - the compile list (≈6420-6424): add `needs_glow.c`, `needs_bubble.c`;
    - `today_bell` / `today_home` mirror (384-427);
    - `blue_count_is` / `blue_bell_drawn` / `status_is` (493-514);
    - `focus_only_inter` / `focus_inter` / `spec_font` (526-563): accept `ht_lv_inter_bold_30` and the bubble
      sprite;
    - `bell_checks` (1161), `home_is_today` (1180), `needs_none_checks` (1209), the portrait `needs-bell-own-face`
      (1253), `needs_own_face_checks` / `needs_card_face_checks` (≈2633-2667), the bell-door part of
      `needs_guard_checks` (≈2777-2798), and `main()`'s bell-on-face block (≈5546-5562).
  - `FW/test/bridge_flow_replay.py:55`: the bell assertion becomes "no blue bell; pill present iff
    `ht_needs_bell(&needs)`".

- [ ] **Step 1: Failing tests** in `test_touch_ui.py`, a new `pill_checks(dir)` called from `main()`:
  - no row waiting: no run with font `&ht_lv_inter_bold_30.base`, no `ring.set` run, no hit with `A_INBOX`
    (portrait `needs-pill-0`);
  - rows 1 and 2, and 12 (portraits `needs-pill-1`, `needs-pill-12`):
    - exactly 1 `ring.set` run, colour `ht_rgb(0xff9f1c)`;
    - the pill's count text equals `ht_needs_bell(&needs)`;
    - a hit `{83, 366, 300, 100}` with `A_INBOX` registered before `A_PET`;
  - total 40 with 8 rows sent → count "40" (Review Focus 4);
  - three unread ordinary notices (`ui_notify_task_done`) and no row → nothing drawn;
  - the Working face (`busy`, a tool) with 2 waiting (portrait `needs-pill-working-2`), Review Focus 6:
    - pill and ring drawn, no pet alert runs;
    - no run with `arc == 2` (no curved status under the pill);
    - the tool's status as a straight text run at y `SCENE_LINE_Y` (334);
    - the same face with no row waiting still draws its status on the lower arc (`arc == 2`);
  - a relaxing face with a row waiting: no relaxing line (no `arc == 2` run), and the same run count as without;
  - `carry.active`, `carry.error`, `visit.available` and `voice_retry_until` each hide the pill (the ring stays);
  - views VOICE, AGENTS, SETTINGS and NEEDS with rows waiting: no `ring.set` run and no `inter_bold_30` run;
  - a tap at (233, 410) with rows → `s.view == NEEDS && needs.index == 0`;
  - `ui_notify_summary` and `ui_turn_error` still beep and wake as before. Reuse the existing sound assertions and
    add one with a row waiting.

  The portraits use the suite's `portrait(dir, name)`: with `HABITAT_PREVIEW_DIR` set they are written as
  `<dir>/<name>.ppm`. They are previews for the PR body, not goldens.
- [ ] **Step 2:** `python3 <W>/FW/test/test_touch_ui.py` → FAIL. Commit red.
- [ ] **Step 3:** Implement. Update the listed tests and `bridge_flow_replay.py`.
- [ ] **Step 4:** `python3 <W>/FW/test/test_touch_ui.py`, then `bash <W>/FW/test/run.sh` → PASS. Then write the
  previews once (one Bash call):
  `HABITAT_PREVIEW_DIR=<W>/devices/harness-device/firmware/build/needs-pill-previews python3 <W>/FW/test/test_touch_ui.py`.
  Report the four files' paths: `needs-pill-0.ppm`, `needs-pill-1.ppm`, `needs-pill-12.ppm`,
  `needs-pill-working-2.ppm`. Commit (the previews are ignored, not committed).

### Task 8: The doors to the Notices list close

**Effort:** high. **Depends on:** Task 4 (the previous `ui_habitat.c` and `test_touch_ui.py` task).

**Files:**
- `HB/ui_habitat.c`:
  - `notice_open` (596-606): with no `needs_open()`, return. No `view(INBOX)`.
  - `settings_item` (1990-2009): drop `{"Inbox", A_INBOX, 0}`.
  - `render_settings` (2688): drop `A_INBOX` from `enabled`.
  - `needs_step` (958-968): past the last row it calls `ht_tab_carousel_go` like any other step (the carousel bounds
    it); no `INBOX`, no `needs_news`.
  - The pull-down (3993-3996): `else if (surface && dy > 0 && needs.count) needs_open();`.
- Tests:
  - `FW/test/test_touch_ui.py`: `needs_door_checks` (1380), `needs_once_checks`' BELL_PULL, CONTROLS and
    INBOX_SWIPE doors (≈4124-4249), `needs_back_checks` (3235-3276), the Settings page block (≈6271-6275: the
    `A_INBOX` enabled assertion goes; `lit-controls` keeps its portrait).
  - `FW/test/test_question_ui.py`: unchanged (it still splits at `case A_INBOX:`, which stays).

- [ ] **Step 1: Failing tests,** `doors_closed_checks`:
  - Settings has no row whose label is "Inbox";
  - with notices and no row, a pull-down from the face → `s.view == HOME`;
  - a swipe left on the last Needs you row → `s.view == NEEDS` at the last index, and `s.needs_news` is never set
    (assert via the view);
  - `dispatch(A_INBOX)` with no row → the view is unchanged;
  - Review Focus 1: draw with 1 row, put the finger down in the pill, `ui_needs_forget` the row, lift → view HOME,
    no voice start, no desktop open.
- [ ] **Step 2:** Run `test_touch_ui.py` → FAIL. Commit red.
- [ ] **Step 3:** Implement and update the listed tests. Run `test_touch_ui.py`, `test_question_ui.py` and
  `run.sh` → PASS. Commit.

### Task 9: The INBOX view, its paging and its scene receipt leave

**Effort:** xhigh. **Depends on:** Task 8 (the previous `ui_habitat.c` task).

**Files:**
- `HB/ui_habitat.c`: remove everything only the inbox used:
  - `INBOX` (83), `A_NOTICE` (111), `s.needs_news` (212), `s.notice_frame` (233), `s.opening_notice` (237),
    `inbox_carousel` (310);
  - `notice_paged`, `notice_page`, `notice_pages`, `notice_row`, `notice_turn` (422-449);
  - `habitat_scene_receipt` / `habitat_scene_presented` (607-621);
  - `view()`'s INBOX clause (746), `needs_back`'s `from == INBOX` (845-860), `surface_tick`'s inbox carousel
    (1418-1423);
  - `css_line` / `inbox_block_t` / `inbox_block` / `inbox_page` / `render_focus_inbox`. **Keep** `inbox_line`,
    `inbox_copy`, `inbox_name`, `inbox_close`, `inbox_pages` and `inbox_arrows`, which the NEEDS page uses; drop
    their `A_NOTICE` links (2342-2348);
  - `render_list`'s INBOX branch (2529), `habitat_scene_take`'s `notice_frame` and `case INBOX` (2724, 2766),
    `make_action` `A_NOTICE` (2915), `dispatch` `case A_NOTICE` (3162-3189) and `A_DOWN` `notice_turn` (3490);
  - `habitat_touch`'s inbox carousel and swipes (3746-3881, 4006-4007, 4032-4035), `habitat_next_wake_ms`'s carousel
    16 ms (4063-4124), `ui_focus_project`'s `opening_notice` (4674-4682);
  - `ui_notif_open` (4742), `notice_selection` / `notice_restore` / `notice_sync_view` (and their calls in
    `notice_add`, `ui_question_show`, `ui_answer_receipt`, `ui_question_close`), and `notice_paged_rows` /
    `notice_repage` (4979-4995, and their calls in `ui_needs_replace` / `ui_needs_forget`; Task 4's
    `needs_glow_note` calls there stay);
  - the `INBOX` / `opening_notice` uses in `ui_notif_seen` / `ui_notif_read` / `ui_notif_replace` (4904-4977).
  - **Keep:** `notice_add`, `notice_remove*`, `notice_expire`, `notice_mark_read` / `notice_flush_reads` /
    `A_NOTICE_READ` (for `ui_notif_seen`'s receipt), `question_prompt` and `is_question`.
- `HB/display_habitat.c` (367, 399), `HB/runtime.h` (7-8): remove the receipt calls and declarations.
- `FW/main/ui/ui_screens.h:122`: remove `ui_notif_open`.
- Tests:
  - `FW/test/test_touch_ui.py`:
    - the mirrored struct, the function lists (303-307) and the `dispatch` fake (`A_NOTICE`, 344-382);
    - `scene_take`'s `habitat_scene_presented` (433-451);
    - `notice_checks` (815-967, the Notices list pages and portraits `notification-*`, `inbox-*`);
    - `pane_notification_soak` (968), `inbox_full_checks` (1841; keep its filing rules, assert on `s.notice[]` and
      not on pages), `notification_read_checks` (1919-2004; keep the `ui_notif_seen` receipt, drop page-presented
      and tap receipts);
    - `needs_views`' INBOX (2554), `needs_pages_checks` (3019-3091), `needs_one_page_checks` / `inbox_shows`
      (3095-3212), ≈3893-3947;
    - `main()`'s blocks ≈4826-4935, 5068-5073, 5409-5419, 5846-5934 and `lit-inbox-empty` (6275).
  - `FW/test/test_draft_ui.py` (28, 46, 48, 66-67), `FW/test/test_voice_ui.py` (40, 52, 63, 150-152; its split at
    `case A_NOTICE:` (165) moves to the next case after `A_NEED_ASIDE`'s block), `FW/test/test_question_ui.py`
    (`notice_pages` stub 103, `notice_sync_view` in its list): drop the mirrors and stubs. With `-Werror` an unused
    static stub fails the build.
  - `FW/test/test_display_power.py` (74-77, 113-114): drop the receipt stubs and the `receipts` assertions; mode 4/5
    keep their frame assertions.

- [ ] **Step 1: Failing test** `FW/test/test_no_inbox.py` (new, source scan, CI-run):
  - `ui_habitat.c` has no identifier `INBOX`, `A_NOTICE` (as a whole word: `A_NOTICE_READ` stays), `inbox_carousel`,
    `notice_frame`, `opening_notice`, `needs_news`, `render_focus_inbox`, `notice_turn` or `ui_notif_open`;
  - `runtime.h` and `display_habitat.c` have no `habitat_scene_receipt`;
  - `ui_screens.h` has no `ui_notif_open`.

  Add it to `run.sh`.
- [ ] **Step 2:** `python3 <W>/FW/test/test_no_inbox.py` → FAIL. Commit red.
- [ ] **Step 3:** Remove the code. Update the listed tests.
- [ ] **Step 4:** Run `test_no_inbox.py`, `test_touch_ui.py`, `test_draft_ui.py`, `test_voice_ui.py`,
  `test_question_ui.py`, `test_display_power.py`, then `bash <W>/FW/test/run.sh` → PASS. Commit.

### Task 10: docs/cli.md: the round shows no list, only a pill

**Effort:** medium. **Depends on:** none. One commit, no failing test (docs).

**Files:** `docs/cli.md:33` (the `harness device notify` row).

- [ ] Change the row (PM, 2026-12-09):
  - Replace "; the list behind the bell, the Harness Pro and `--list` show the line." with "; the Harness Pro and
    `--list` show the line. The round dial shows no list, only a pill that counts the Needs you rows."
  - The row's other "the dial's list" mentions are the Harness Pro's, and they stay:
    - "comes back in the dial's list without ringing again";
    - "the dial's list holds only these notices".

    Add "(Harness Pro)" after "the dial's list" only where, read after the new sentence, it could mean the round.
  - Nothing else in the row changes.
- [ ] Run `python3 <W>/scripts/local-checks.py --list docs/cli.md` and run what it lists. Commit. The reviewer checks
  the sentence.

## Dependencies and order

```
T1 ─┐
    ├─ T3 ─┬─ T5
T2 ─┘      └─ T7 ─ T4 ─ T8 ─ T9
T6 ────────────┘
T10 (independent)
```

- Count: 10 tasks.
- Longest chain: T1 (or T2) → T3 → T7 → T4 → T8 → T9, 6 tasks.
- `ui_habitat.c` order: T6 → T7 → T4 → T8 → T9.
- `test_touch_ui.py` order: T6 → T7 → T4 → T8 → T9.
- `CMakeLists.txt` / `run.sh` order: T1 → T2 → T3 (then T9 adds `test_no_inbox.py` to `run.sh`).
- T4 comes after T7 by number out of order: it replaces the draft's damage-bound task and keeps its number.

## Verification

**End-to-end checks (host; no board, no IDF, no account needed):**
1. `bash <W>/devices/harness-device/firmware/test/run.sh` (= `make device-test`) → every line passes, including:
   - the three existing `--check`s and `gen_needs_bubble.py --check`;
   - `test_character` (both sanitizer builds), `test_needs`, `test_needs_glow.py`, `test_needs_bubble.py`,
     `test_no_inbox.py`, `test_touch_ui.py` and the other UI tests.
2. Every `FW/test/test_*.py`, the set CI's `firmware-checks` runs, each with `python3 <path>`. In particular:
   - `test_layout_bench.py`, `test_generated_unique.py`, `test_inter_fallback.py`, `test_focus_only.py`,
     `test_device_settings.py`, `test_character_preferences.py`, which are not all in `run.sh`;
   - `bridge_flow_replay.py`, through `test_touch_ui.py`.
3. Previews (no pixel goldens; PM, 2026-12-09):
   - On the final head, run
     `HABITAT_PREVIEW_DIR=<W>/devices/harness-device/firmware/build/needs-pill-previews python3 <W>/FW/test/test_touch_ui.py`.
   - It writes `needs-pill-0.ppm`, `needs-pill-1.ppm`, `needs-pill-12.ppm` and `needs-pill-working-2.ppm` there.
   - Look at them beside the mockup's ×1.5 column. The main session attaches them to the PR body.
4. Layout bench numbers:
   - From `test_layout_bench.py`'s real-clock build: `PULSE rects / damaged / glass_pct / raster_us` and `PETFRAME …`.
   - Into the PR body, labelled "host (Mac), not the device".
   - The device figures come from the PM's `DEVICE_LAYOUT_BENCH` build. The PM measures the pulse on a real dial.
5. The pulse window: Task 3's `pulse_budget` and `known_ids` and Task 4's `pulse_checks` run inside items 1 and 2.
   Nothing extra.

**What PR CI does not run in the touched area:**
- `docs/validation-and-release.md` maps `devices/` to `firmware-checks` (line 84). That job runs only
  `devices/harness-device/firmware/test/test_*.py`.
- Its "What PR CI does not run" table (line 221) names no round-firmware check, but CI still skips these, so run them
  locally and record them in the PR:
  - `run.sh` as a whole;
  - its `gen_*.py --check` lines (Pillow; CI installs none for this job);
  - its C tests `test_character.c` and `test_needs.c`;
  - its `test_cable_needs.py` (only with `IDF_PATH`; skipped here, as there is no IDF by rule; the spec does not
    touch the cable).
- The IDF build, the on-device bench, and the look and cost of the pulse on glass: the PM's, after merge review and
  before the OTA.

**Local gates:**
- `python3 <W>/scripts/local-checks.py --list devices/harness-device/firmware/main/ui/habitat/ui_habitat.c
  devices/harness-device/firmware/scripts/gen_needs_bubble.py docs/cli.md`.
- For round firmware paths it returned `{}` on 2026-12-09: no local gate beyond `run.sh`. Rerun it on the final diff's
  paths and run whatever it lists.

**Test accounts:** none is needed; every check is host-only. Never production.

## Decisions recorded from the PM's answers (2026-12-09)

The draft's six questions and the two of the next draft (the 30 s while held still; a swap in one update) are applied
above (Pulse window, What restarts it). The third answers:
- **A `once` row stamped again under the same id** is a known id: the ring comes back solid and does not pulse again
  (kept). Tasks 3 (`known_ids`) and 4 (`pulse_checks`) test it.
- **Opening the Needs you screen, on any row,** means the person has seen the rows (changed): the window ends (budget
  0), the face shows the ring solid, a new id after that pulses its full 30 s, and the memory keeps its rows known. It
  happens in `view()` on the switch to NEEDS. Tasks 3 (`pulse_budget`, ended halfway) and 4 (`needs_seen_checks`) test
  it.

Choices this plan made where the answers left room, for the PM to see: time touching counts; a fall in the unseen
remainder offsets that many unknown ids (a row moving into the 8 is not new); the memory holds 16 ids, so a row that
comes back after 16 others were seen pulses again, and every row pulses once after a reboot; a cable that goes keeps
the memory; an open `view()` refuses (a live recording) is not an opening and ends nothing.

## Open questions (for the PM; not guessed here)

1. **A new row that arrives while the Needs you screen is already up.** It joins the pager (k/N) there but, unless its
   page opens by itself, `view(NEEDS)` is not called again, so by the rule as written its window starts and it pulses
   the full 30 s when the person goes back to the face. Keep that, or does a row that arrives while the screen is up
   count as seen (the window ends when leaving NEEDS too, or is never started while NEEDS is up)? Only Task 4 changes.
