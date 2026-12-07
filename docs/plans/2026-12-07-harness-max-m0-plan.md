# Harness Max M0 (bring-up) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: devcrew phase 3 implements this plan task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** The first Harness Max image for Diego's ESP32-P4-NANO-WIFI6-DB with the 8.8-DSI-TOUCH-A panel. It boots,
holds the Wi-Fi coprocessor in reset, and shows the v5 Not connected screen on the 1920 x 480 glass, turned by the PPA.
A tap draws a dot, the boot runs a backlight sweep, and a heartbeat line comes every 10 s. Three CI jobs cover it.

**Architecture:** A small Pro seam comes first. It lets the Pro's compositor (`terminal.c`, `pro_canvas.c`, `pod_draw.c`,
`pro_frame.c`) build at any glass size the build sets, and the Pro's own build stays the same. The Max
tree compiles those Pro files where they are, at `-DHT_WIDTH=1920 -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12`, and
implements the Pro's `pro_display.h` for the turned portrait panel.

The logic lives in pure, host-tested files:
- the turn (`max_turn.c`);
- the M0 loop logic: touch, sweep and heartbeat (`max_m0.c`);
- the screen (`max_m0_scene.c`);
- the coprocessor hold (`board_max.c`).

The drivers and `app_main.c` are IDF-only. The CI firmware build and the PM's bench check them.

**Tech Stack:**
- C11 on ESP-IDF 5.5.4 for the ESP32-P4: esp_lcd DPI, PPA SRM, the i2c_master driver, `waveshare/esp_lcd_ota7290b`
  2.0.0 and `espressif/esp_lcd_touch_gt911`.
- Host tests with `cc` (clang) and UBSan, plus the Pro's `test/host_esp/` stubs.
- Python 3 with Pillow 12.1.1 for the Pro's font baker.
- GitHub Actions (`ci.yml`) and the CI planner (`scripts/ci-plan.py`).

**Spec:** `docs/plans/2026-12-07-harness-max-m0-design.md` (read it whole). v4 source to lift from, read-only:
`git show origin/feat/harness-max-v4:devices/harness-max/firmware/<path>`.

## Global Constraints

**Paths and the tree**
- `MAX/` = `devices/harness-max/firmware/`, `PRO/` = `devices/harness-pro/firmware/`. Other paths are from the repo
  root.
- One pull request. Task 1 (the Pro seam) gives the branch's first code commits.
- The Pro's sources are compiled where they are. M0 never adds `pro_fork/`, `max_glass.h`, `check_pro_forks.py`,
  `max_strips.c`, `max_present.c`, `bench/`, audio, cable, daemon, OTA, simulator or `bootloader_components/` code.
- The only file copied from the Pro is `partitions.csv`.
- Max code includes from `PRO/main/display` and `PRO/main` (for `pod/...` and `display/...`). Tests also include from
  `PRO/test/host_esp`. Never from the Pro's `board/`, `app/`, `cable/` or `sys/`.

**Build settings**
- The glass size, the same in `MAX/main/CMakeLists.txt` and in every Max host build (written `MAXDEFS`):
  `-DHT_WIDTH=1920 -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12`.
- Host C flags (written `CFLAGS`): `-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize=undefined,bounds`.
- Fonts are always baked from the Pro's bundled Liberation Sans:
  `python3 PRO/scripts/gen_fonts.py --font PRO/fonts/LiberationSans-Regular.ttf --out <file>`.
  M0 draws only `ph_sb_48` and `ph_sb_34`, which are Inter and the same whatever `--font` says. The fixed flag keeps
  the build deterministic.
- `PRO/main/pod/app_icons.c` is not compiled: nothing in M0 draws an app icon (the tile above is drawn, not baked).

**The screen**
- The only display copy is `Not connected`.
- The ground is `#000000`. The text is `ph_sb_48` in `#ADA6AD`.
- The Harness tile (the Pro has no Harness icon; PM, 2026-12-07, option a), drawn with the Pro's existing canvas calls
  and no Pro change: a 72 x 72 rounded square, radius 17 (v5's 24 %), fill `#0B0B0E`, one-pixel border `#2A2A32`, and
  an "H" in `ph_sb_34` in `#C6AAEF`, centred in the tile.
- Tile and text are one row, 40 px apart, centred on the glass.
- The dot is a 24 px `#C6AAEF` disc.

**Log lines (English, exact, numbers only, no content or identifiers)**
- `board=harness-max board_hw=esp32-p4-nano-wifi6-db lcd=ota7290b/480x1920 touch=gt9271`
- `coprocessor held in reset (GPIO54 low)`
- `chip=esp32p4 rev=v<maj>.<min> cores=<n> flash=<MB>MB psram=<KB>KB psram_mode=<hex|octal|quad> psram_mhz=<n>`
- `1920x480 glass up (panel 480x1920, turned by the PPA)`, or `... the CPU)`
- `GT9271 @ 0x14`, `GT9271 @ 0x5D`, or `touch not found at 0x14 or 0x5D`
- `backlight 20`, `backlight 128`, `backlight 255`
- `touch x=<gx> y=<gy> panel=<px>,<py>`
- `alive up=<s> frames=<n> raster_max_us=<us> frame_max_us=<us> heap=<KB> heap_min=<KB> psram=<KB> psram_min=<KB> touch=<0x14|0x5D|none>`

**What implementers may run**
- Nobody but the PM builds with ESP-IDF, flashes, runs esptool or opens a serial port. Implementers and testers run only
  host C/Python tests (`cc`, `python3`).
- Firmware-only files cannot be compiled here: `max_panel.c`, `max_touch.c`, `max_turn_ppa.c`, `max_display.c`,
  `max_i2c.c` and `app_main.c`. CI's `max-firmware-build` compiles them, and the PM's bench runs them.
- Never run any `harness` command.
- Edit files only with the editor tools, never a shell script.
- One simple command per Bash call (no `&&`, `;` or pipes).
- No `ps`, `pgrep`, `lsof`, `top`, `launchctl list` or any other process listing, with any flags.

**Scratch, big suites and commits**
- Each task builds its test binaries into one scratch directory it creates and writes down (`<scratch>`). It removes
  only that directory at its end.
- These are big suites: run them only when the PM says the Mac is free:
  - the full `PRO/test/run.sh` and `MAX/test/run.sh`;
  - both `golden.sh --check`;
  - `python3 -m unittest discover -s scripts/tests`;
  - `python3 scripts/local-checks.py --run`.

  A task's single test command needs no slot.
- Commits: the red test first (`Max: ... (red)` or `Pro: ... (red)`), then the change that turns it green. Never push.

## File structure

New Max files (the spec's tree, plus three small additions named here):

| File | Responsibility |
| --- | --- |
| `MAX/main/display/max_turn.h/.c` | Pure turn maths, glass to panel and back (from v4) |
| `MAX/main/app/max_m0.h/.c` | Pure M0 loop logic: touch to dot, the backlight sweep, the heartbeat window and its line |
| `MAX/main/app/max_m0_scene.h/.c` | Pure Not connected scene, shared with the golden (added, so the golden links the screen alone) |
| `MAX/main/board/pins_max.h`, `board_max.h/.c` | Pins; the coprocessor hold and the board lines (host-tested with the Pro's gpio stub) |
| `MAX/main/board/max_i2c.h/.c` | I2C bus 1 (IDF-only, from v4) |
| `MAX/main/display/max_panel.h/.c`, `max_touch.h/.c` | OTA7290B and display MCU, GT9271 (IDF-only, from v4) |
| `MAX/main/display/max_turn_ppa.h/.c`, `max_display.h/.c` | The strip turn on the PPA; `pro_display.h` for the Max (IDF-only). `max_display.h` is added: one Max-only query |
| `MAX/main/app_main.c` | Hold, describe, I2C, display, and the render task that runs `max_m0` |
| `MAX/test/*` | `run.sh`, `golden.sh`, `max_render.c`, `golden.txt` and the tests |

The spec names `max_m0.c` for the render task and `app_main.c` for the render task and heartbeat. The split here is:
the loop *logic* goes in pure `max_m0.c`, and the FreeRTOS *loop* that calls it goes in `app_main.c`. This way the
firmware-only file holds no decisions.

## Review Focus

1. **A finger at the very edge or a corner of the glass** (touch reports x=0 or 1919, y=0 or 479): the whole 24 px
   disc shows, moved in from the edge. Test in Task 4.
2. **Two fingers, or a panel point off the 480 x 1920 panel:**
   - the dot does not move and no `touch` line is logged until every finger is up;
   - an off-panel point never becomes a glass point.

   Tests in Tasks 2 and 3.
3. **A failed touch read (`PRO_TOUCH_ERROR`) in the middle of a drag:** it is not a lift. The next sample is a move
   with no second `touch` line. Test in Task 3.
4. **The millisecond counter wrapping (uint32, 49.7 days):** the heartbeat keeps its 10 s and the sweep neither stalls
   nor bursts. Test in Task 3.
5. **A heartbeat buffer too small for the line:** the line is cut and NUL-terminated, never overflows. Test in Task 3.

The reviewer reads these and no host test covers them (IDF-only code):
- In `max_display.c`, a PPA turn that fails mid-frame still lands that strip through the CPU path. It logs once and the
  CPU turns every later strip.
- A stale semaphore give is dropped before each submit.
- A 250 ms wait timeout logs and aborts.
- After 8 failed reads in a row, touch is closed and reopened, and `touch=none` shows in the heartbeat meanwhile.

---

### Task 1: Pro seam: the compositor at the build's glass size

**Depends on:** none. **Effort:** high.

**Files:**
- Modify: `PRO/main/display/terminal.h` (comment line 2, lines 9-13)
- Modify: `PRO/main/display/pro_display.h` (comment line 1, lines 30-33, an include)
- Modify: `PRO/main/display/pro_frame.c` (lines 24-25)
- Modify: `PRO/main/display/pro_display.c` (beside line 22)
- Test: `PRO/test/test_pro_frame.c`, `PRO/test/run.sh` (after line 89)

**Square-glass audit (done by the planner; this is the whole list):**
- `terminal.c` is axis-correct: `damage_rows_t` is sized `HT_HEIGHT / 2`, x is clamped to `HT_WIDTH`, y to
  `HT_HEIGHT`, full damage is `{0, 0, HT_WIDTH, HT_HEIGHT}`, and the 16-bit coordinates hold 960.
- `pro_canvas.c`, `pod_draw.c` and `display_fallbacks.inc` use no glass macro.
- The only square assumptions are `pro_frame.c`'s rectangle assert and `PRO_STRIP_PX`
  (`PRO_DISPLAY_PX * PRO_STRIP_LINES`), plus `test_pro_frame.c`'s single `N`.
- `pro_display.c` is the Pro's square driver and keeps `PRO_DISPLAY_PX`.
- Not a glass macro, but noted for M1: `pod_tri` bounds its vertices to ±1023 px, and M0 draws no triangle.
- The compositor links alone. `test_pro_frame.c` with `pro_frame.c`, `terminal.c`, `pro_canvas.c` and `pod/pod_draw.c`
  builds with no font or icon file (checked on the base commit).

**Interfaces:**
- Produces:
  - `terminal.h`: `HT_WIDTH` and `HT_HEIGHT` are each `#ifndef`-guarded, defaulting to `HT_FACE_PX` (720).
  - `pro_display.h`: includes `"terminal.h"`; `PRO_STRIP_LINES` is `#ifndef`-guarded, default 24;
    `#define PRO_STRIP_PX (HT_WIDTH * PRO_STRIP_LINES)`; `PRO_DISPLAY_PX` stays 720 (the Pro's driver only).
  - Review note: the review made `HT_WIDTH`/`HT_HEIGHT` the only way to set the glass (720 by default) and dropped
    `HT_FACE_PX`.

- [ ] **Step 1: Generalise the test.** In `test_pro_frame.c`:
  - Replace `N` with `enum { W = HT_WIDTH, H = HT_HEIGHT };` everywhere: the arrays `[W * H]`, `y * W + x` indexing,
    the full glass `{0, 0, W, H}` and the corner rect `{W - 13, H - 11, 13, 11}`. Other rectangles stay as they are:
    damage clamps them to the glass, so ones that reach past 480 are fine.
  - Add `_Static_assert(PRO_STRIP_PX == HT_WIDTH * PRO_STRIP_LINES, "a strip is PRO_STRIP_LINES rows of the glass");`.
  - Declare the strips as `strips[2][HT_WIDTH * PRO_STRIP_LINES]`. The fake submit checks
    `x + w <= W && y + h <= H && (size_t)w * h <= (size_t)HT_WIDTH * PRO_STRIP_LINES`.
  - After case 1 (`replay(NULL, &a, 1)`): `CHECK(submits == (H + PRO_STRIP_LINES - 1) / PRO_STRIP_LINES);`. A whole
    glass goes in full-width strips. `replay` already checks every pixel is written once.
  - Print `test_pro_frame %dx%d: %d checks passed`.
  - Header comment: "a W x H glass".

- [ ] **Step 2: Add the wide build to `PRO/test/run.sh`.** After the existing `test_pro_frame` block, add one commented
  block ("pro_frame at a glass that is not square: Harness Max's 1920 x 480 and 12-row strips, its own objects"):
  - `pro_frame.c` is compiled with `"${cflags[@]}" -DHT_WIDTH=1920 -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12
    -Wframe-larger-than=2048 -I"$fw/test/host_esp"`;
  - link it with `test_pro_frame.c`, `$disp/terminal.c`, `$disp/pro_canvas.c` and `$pod/pod_draw.c`, all built with
    the same defines (not `${objs[@]}`, which are 720 objects);
  - run it.

- [ ] **Step 3: Run it red.** Into `<scratch>`, run the same compile as Step 2:
  `cc CFLAGS -DHT_FACE_PX=720 MAXDEFS -I PRO/main/display -I PRO/main -I PRO/test/host_esp -o <scratch>/tpf_wide
  PRO/test/test_pro_frame.c PRO/main/display/pro_frame.c PRO/main/display/terminal.c PRO/main/display/pro_canvas.c
  PRO/main/pod/pod_draw.c`.
  Expected: it fails with `'HT_WIDTH' macro redefined` (-Werror). The same command without `MAXDEFS` builds, and
  running it passes (`test_pro_frame 720x720: ...`).

- [ ] **Step 4: Commit** the test and `run.sh`: `Pro: test pro_frame at a 1920 x 480 glass (red)`.

- [ ] **Step 5: The seam.**
  - In `terminal.h`, guard `HT_WIDTH` and `HT_HEIGHT` with `#ifndef`. Comment line 2: "for a glass of HT_WIDTH x
    HT_HEIGHT: the Pro's 720 x 720 unless the build sets them".
  - In `pro_display.h`, add `#include "terminal.h"`, guard `PRO_STRIP_LINES` with `#ifndef`, and define `PRO_STRIP_PX`
    as `HT_WIDTH * PRO_STRIP_LINES`. Line 1's comment keeps "the Pro's glass" for the driver API. The strip comment
    says "a band of the glass's full width".
  - In `pro_frame.c`, the assert checks `rect.x + rect.w <= HT_WIDTH && rect.y + rect.h <= HT_HEIGHT`.
  - In `pro_display.c`, add
    `_Static_assert(HT_WIDTH == PRO_DISPLAY_PX && HT_HEIGHT == PRO_DISPLAY_PX, "the Pro's driver draws its square glass");`.

- [ ] **Step 6: Run it green.** Run the Step 3 commands (wide and square). Both pass: `test_pro_frame 1920x480: N
  checks passed` and `test_pro_frame 720x720: ...`.
  When the PM says the Mac is free, also run:
  - `bash PRO/test/run.sh` passes;
  - `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check` from `PRO/` says all screens match (no
    golden file changes);
  - `python3 PRO/test/test_tree_isolation.py` passes.

- [ ] **Step 7: Commit:** `Pro: the compositor takes the build's glass size (HT_WIDTH, HT_HEIGHT, PRO_STRIP_LINES)`.
  The PM builds the Pro's IDF image before and after this commit (Verification C).

---

### Task 2: Max turn maths

**Depends on:** none. **Effort:** high.

**Files:**
- Create: `MAX/main/display/max_turn.h`, `MAX/main/display/max_turn.c` (from v4)
- Test: `MAX/test/test_max_turn.c` (from v4)

**Interfaces:**
- Produces (v4's `max_turn.h`, with three changes):
  - `MAX_TURN_FLIPPED` is `#ifndef`-guarded, default 0, so the test builds both ways. The bench changes the default by
    a one-line commit.
  - `max_turn_touch` returns `bool`.
  - The comment names the DB board.

  ```c
  #define MAX_GLASS_W 1920
  #define MAX_GLASS_H 480
  #define MAX_TURN_CCW_DEGREES (MAX_TURN_FLIPPED ? 90 : 270)
  typedef struct { int x, y, w, h; } max_rect_t;
  void max_turn_point(int x, int y, int *px, int *py);          // unflipped: (H-1-y, x); flipped: (y, W-1-x)
  bool max_turn_touch(int px, int py, int *x, int *y);          // false, *x/*y untouched, for a point off the 480 x 1920 panel
  max_rect_t max_turn_rect(max_rect_t glass);
  void max_turn_pixels(const uint16_t *src, int w, int h, uint16_t *dst);
  ```

- [ ] **Step 1: Write the test.** Lift v4's `test_max_turn.c` with these changes:
  - In `test_strips`, the strips are 12 lines (`{0, 0, W, 12}`, `{0, 12, W, 12}`, `{0, H - 12, W, 12}`), and the
    expected rects are `{H - 12, 0, 12, W}` unflipped and `{0, 0, 12, W}` flipped for the top strip (mirrored for the
    bottom).
  - The round trip checks `max_turn_touch(...)` returns true.
  - Add `test_off_panel`: `max_turn_touch` returns false for `(-1, 0)`, `(H, 0)`, `(0, -1)` and `(0, W)`, and leaves
    `x`/`y` as they were.
  - Print `test_max_turn (flipped=%d): %d checks passed`.

- [ ] **Step 2: Run it red:** `cc CFLAGS -DMAX_TURN_FLIPPED=0 -I MAX/main/display -o <scratch>/turn0
  MAX/test/test_max_turn.c MAX/main/display/max_turn.c`. Expected: it fails (no `max_turn.c`, no `max_turn.h`).
  Commit the test: `Max: test the turn between glass and panel (red)`.

- [ ] **Step 3: Implement** `max_turn.h` and `max_turn.c` from v4, with the changes above.

- [ ] **Step 4: Run it green** with `-DMAX_TURN_FLIPPED=0` and again with `=1`. Both print `checks passed`.

- [ ] **Step 5: Commit:** `Max: the turn between the 1920 x 480 glass and the portrait panel`.

---

### Task 3: M0 loop logic (touch dot, sweep, heartbeat)

**Depends on:** Task 1 (`pro_display.h` must build under `MAXDEFS`). **Effort:** high.

**Files:**
- Create: `MAX/main/app/max_m0.h`, `MAX/main/app/max_m0.c` (pure C: `<stdbool.h>`, `<stddef.h>`, `<stdint.h>`,
  `<stdio.h>` and `"pro_display.h"` for `pro_touch_sample_t`)
- Test: `MAX/test/test_max_m0.c`

**Interfaces:**
- Produces:
  ```c
  // Touch to dot. Zero-initialised: no contact, no dot.
  typedef struct { bool down, blocked; int x, y; } max_m0_touch_t;
  typedef enum { MAX_M0_TOUCH_SAME, MAX_M0_TOUCH_DOWN, MAX_M0_TOUCH_MOVED } max_m0_touch_event_t;
  max_m0_touch_event_t max_m0_touch(max_m0_touch_t *t, pro_touch_sample_t sample, int x, int y);

  // The boot sweep: 20, 128, 255, one step per call, a step at most every 1000 ms from the first call (the first frame).
  typedef struct { uint8_t step; uint32_t next_ms; } max_m0_sweep_t;   // zero-initialised
  bool max_m0_sweep(max_m0_sweep_t *s, uint32_t now_ms, uint8_t *level);

  // The heartbeat: every MAX_M0_BEAT_MS; frames count from boot, the maxima from the last line.
  #define MAX_M0_BEAT_MS 10000u
  typedef struct { uint32_t frames, raster_max_us, frame_max_us, last_ms; bool started; } max_m0_beat_t;
  typedef struct { uint32_t up_s, heap_kb, heap_min_kb, psram_kb, psram_min_kb; int touch_addr; } max_m0_vitals_t;  // touch_addr < 0: none
  void max_m0_beat_frame(max_m0_beat_t *b, uint32_t raster_us, uint32_t frame_us);   // a present that pushed pixels
  bool max_m0_beat_due(max_m0_beat_t *b, uint32_t now_ms);   // the first call starts the clock; true restarts it at now_ms
  bool max_m0_beat_line(max_m0_beat_t *b, const max_m0_vitals_t *v, char *out, size_t cap);  // false: cut; maxima restart either way
  ```
- How `max_m0_touch` treats each sample:
  - `ONE`, not down and not blocked: `DOWN`, and the dot moves to the point.
  - `ONE` while down: `MOVED` if the point differs, else `SAME`.
  - `NONE`: clears `down` and `blocked`. Returns `SAME`; the dot stays.
  - `BAD`: sets `blocked`, clears `down`. Returns `SAME`.
  - `ONE` while blocked: `SAME`.
  - `ERROR`: nothing changes. Returns `SAME`.
- Time comparisons are wrap-safe (`(int32_t)(now - due) >= 0`).

- [ ] **Step 1: Write the test** (`CHECK` as in `test_max_turn.c`). Touch:
  ```c
  max_m0_touch_t t = {0};
  CHECK(max_m0_touch(&t, PRO_TOUCH_NONE, 0, 0) == MAX_M0_TOUCH_SAME);
  CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 100, 200) == MAX_M0_TOUCH_DOWN && t.x == 100 && t.y == 200);
  CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 100, 200) == MAX_M0_TOUCH_SAME);
  CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 110, 205) == MAX_M0_TOUCH_MOVED && t.x == 110 && t.y == 205);
  CHECK(max_m0_touch(&t, PRO_TOUCH_ERROR, 0, 0) == MAX_M0_TOUCH_SAME);        // a failed read is not a lift
  CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 120, 210) == MAX_M0_TOUCH_MOVED);     // so this is no new touch-down
  CHECK(max_m0_touch(&t, PRO_TOUCH_NONE, 0, 0) == MAX_M0_TOUCH_SAME && t.x == 120);  // lifted: the dot stays
  CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 5, 6) == MAX_M0_TOUCH_DOWN);
  CHECK(max_m0_touch(&t, PRO_TOUCH_BAD, 0, 0) == MAX_M0_TOUCH_SAME);          // a second finger cancels
  CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 50, 60) == MAX_M0_TOUCH_SAME && t.x == 5);   // ignored until every finger is up
  CHECK(max_m0_touch(&t, PRO_TOUCH_NONE, 0, 0) == MAX_M0_TOUCH_SAME);
  CHECK(max_m0_touch(&t, PRO_TOUCH_ONE, 50, 60) == MAX_M0_TOUCH_DOWN && t.x == 50 && t.y == 60);
  ```
  Sweep:
  - from 5000 it gives 20, then nothing at 5999, 128 at 6000 and 255 at 7000;
  - after that, nothing for every 10 ms up to 60000;
  - started at `UINT32_MAX - 500` it gives 20, nothing at `UINT32_MAX`, and 128 at `499` (1000 ms later, wrapped).

  Heartbeat:
  - `due` is false at 3000 (the clock starts) and at 12999.
  - Three frames `(7600, 9100)`, `(300, 400)`, `(500, 9000)`, then `due(13000)` is true.
  - The line for `{13, 312, 300, 31000, 30900, 0x14}` is exactly `alive up=13 frames=3 raster_max_us=7600
    frame_max_us=9100 heap=312 heap_min=300 psram=31000 psram_min=30900 touch=0x14`.
  - `due(22999)` is false and `due(23000)` is true. The next line, with `touch_addr = -1`, reads `... frames=3
    raster_max_us=0 frame_max_us=0 ... touch=none`.
  - With `char tiny[16]`, `max_m0_beat_line` returns false and `strlen(tiny) == 15`.
  - A beat started at `UINT32_MAX - 2000` is due 10000 ms later, at `7999`.

- [ ] **Step 2: Run it red:** `cc CFLAGS MAXDEFS -I MAX/main/app -I PRO/main/display -o <scratch>/m0
  MAX/test/test_max_m0.c MAX/main/app/max_m0.c`. Expected: it fails (no `max_m0.h`). Commit:
  `Max: test the M0 touch dot, sweep and heartbeat (red)`.

- [ ] **Step 3: Implement** `max_m0.h` and `max_m0.c`. The line uses one `snprintf`, with the format taken from the
  Global Constraints and `touch=0x%02X` or `touch=none`.

- [ ] **Step 4: Run it green:** the Step 2 command, and the binary prints `test_max_m0: N checks passed`.

- [ ] **Step 5: Commit:** `Max: the M0 touch dot, backlight sweep and heartbeat`.

---

### Task 4: The Not connected scene

**Depends on:** Task 1. **Effort:** high.

**Files:**
- Create: `MAX/main/app/max_m0_scene.h`, `MAX/main/app/max_m0_scene.c`
- Test: `MAX/test/test_max_m0_scene.c`

**Interfaces:**
- Consumes: `pro_canvas.h` (`ht_pro_rect_aa_stroke`, `ht_pro_text`, `ht_pro_width`, `ht_pro_rect_aa`), `ph_sb_34` and
  `ph_sb_48` from the baked `pro_fonts.c`, and `ht_scene_clear`, `ht_rgb` and `ht_run_bounds` from `terminal.h`. No
  icon asset and no Pro change.
- Produces:
  ```c
  #define MAX_M0_DOT_PX 24
  typedef struct { int x, y; } max_m0_dot_t;   // a glass point
  // Black; the Harness tile (72 x 72, first run; its "H" second) and "Not connected" (ph_sb_48, #ADA6AD) as one row
  // 40 px apart, centred on the glass. With dot != NULL, a last run: a #C6AAEF disc of MAX_M0_DOT_PX centred on the
  // point, moved in so the whole disc stays on the glass.
  void max_m0_scene(ht_scene_t *scene, const max_m0_dot_t *dot);
  ```
- Layout:
  - `tw = ht_pro_width(&ph_sb_48, "Not connected")` and `x0 = (HT_WIDTH - (72 + 40 + tw)) / 2`.
  - The tile is `ht_pro_rect_aa_stroke(s, x0, (HT_HEIGHT - 72) / 2, 72, 72, 17, ht_rgb(0x2A2A32), ht_rgb(0x0B0B0E))`,
    at `(x0, 204)`.
  - The "H" is `ht_pro_text` in `ph_sb_34`, `ht_rgb(0xC6AAEF)`, width `hw = ht_pro_width(&ph_sb_34, "H")`, at
    `(x0 + (72 - hw) / 2, 204 + (72 - ph_sb_34.height) / 2)`: its cell centred in the tile.
  - The text is at `(x0 + 112, (HT_HEIGHT - ph_sb_48.height) / 2)` with width `tw`. The cell is centred on the glass,
    as the mockup's flex row centres the line box.
  - The dot is `ht_pro_rect_aa(s, cx - 12, cy - 12, 24, 24, 12, ht_rgb(0xC6AAEF))`, with `cx` clamped to `[12, 1908]`
    and `cy` to `[12, 468]`.

- [ ] **Step 1: Write the test.**
  - `max_m0_scene(&s, NULL)`:
    - `s.background == ht_rgb(0x000000)`;
    - `s.count == 3`: the tile, the "H", the text;
    - `ht_run_bounds(&s.runs[0])` is `{x0, 204, 72, 72}`, with `fg == ht_rgb(0x2A2A32)` and `radius == 17` (the run's
      kind is private to `pro_canvas.c`, so the fill is checked on pixels below);
    - `s.runs[1]` has `pro_font == &ph_sb_34`, text `"H"` and `fg == ht_rgb(0xC6AAEF)`, and its bounds lie inside the
      tile with left and right margins, and top and bottom margins, each differing by at most 1;
    - `s.runs[2]` has `pro_font == &ph_sb_48`, text `"Not connected"` and `fg == ht_rgb(0xADA6AD)`, at the layout's x
      and y;
    - `abs(x0 - (1920 - (text.x + tw))) <= 1` (the row is centred).
  - Then, with `n = s.count`, for each dot the scene has `n + 1` runs and the last run's bounds are:

    | Dot | Last run's bounds |
    | --- | --- |
    | `{960, 240}` | `{948, 228, 24, 24}`, fg `ht_rgb(0xC6AAEF)` |
    | `{0, 0}` | `{0, 0, 24, 24}` |
    | `{1919, 479}` | `{1896, 456, 24, 24}` |
    | `{-50, 1000}` | `{0, 456, 24, 24}` |
    | `{2500, -3}` | `{1896, 0, 24, 24}` |

  - Rasterise both scenes whole into a static `uint16_t px[1920 * 480]` with `ht_raster` (UBSan sees the full paint).
    On the plain scene: `px[240 * 1920 + x0] == ht_rgb(0x2A2A32)` (the border, mid left edge),
    `px[240 * 1920 + x0 + 4] == ht_rgb(0x0B0B0E)` (the fill, left of the "H"), and `px[240 * 1920 + x0 - 1] ==
    ht_rgb(0x000000)` (the ground).

- [ ] **Step 2: Run it red:**
  1. Bake the fonts:
     `python3 PRO/scripts/gen_fonts.py --font PRO/fonts/LiberationSans-Regular.ttf --out <scratch>/pro_fonts.c`.
  2. Build: `cc CFLAGS MAXDEFS -I MAX/main/app -I PRO/main/display -I PRO/main -o <scratch>/scene
     MAX/test/test_max_m0_scene.c MAX/main/app/max_m0_scene.c PRO/main/display/terminal.c
     PRO/main/display/pro_canvas.c PRO/main/pod/pod_draw.c <scratch>/pro_fonts.c`.

  Expected: it fails (no `max_m0_scene.h`). Commit: `Max: test the Not connected scene (red)`.

- [ ] **Step 3: Implement** `max_m0_scene.h` and `max_m0_scene.c`: clear to black, then the tile, the "H", the text
  and the dot, in that order, as the Layout says.

- [ ] **Step 4: Run it green:** the Step 2 build prints `test_max_m0_scene: N checks passed`.

- [ ] **Step 5: Commit:** `Max: the v5 Not connected scene on the 1920 x 480 glass`.

---

### Task 5: Board pins, coprocessor hold, I2C bus

**Depends on:** none. **Effort:** high.

**Files:**
- Create: `MAX/main/board/pins_max.h`, `MAX/main/board/board_max.h`, `MAX/main/board/board_max.c`,
  `MAX/main/board/max_i2c.h`, `MAX/main/board/max_i2c.c` (IDF-only, v4's as is)
- Test: `MAX/test/test_board_max.c`

**Interfaces:**
- `pins_max.h` is v4's without the audio pins, and `MAX_C6_RESET` becomes `MAX_COPRO_RESET 54`. The header comment:
  - names the ESP32-P4-NANO-WIFI6-DB with the 8.8-DSI-TOUCH-A;
  - says GPIO54 is `C5_CHIP_PU` (low = reset), taken from Waveshare's page;
  - says "bench-confirmed: none yet". The bench commit updates that line.
- `max_i2c.h`: `i2c_master_bus_handle_t max_i2c_bus(void);`. It creates port 1's bus once on SDA 7 / SCL 8 with
  glitch filter 7 and internal pull-ups (v4) and keeps the handle (the review dropped asking the driver first: that
  logs an error for a port not yet open).
- `board_max.h`:
  ```c
  // First line of app_main. GPIO54's level is set low before the pin becomes an output (it never glitches high), as
  // input-output so the pad reads back. True when it reads low.
  bool board_max_hold_coprocessor(void);
  // Logs the board line, then "coprocessor held in reset (GPIO54 low)" when held; else
  // ESP_LOGE "coprocessor not held: GPIO54 reads high".
  void board_max_describe(bool held);
  ```
  The log tag is `board`.

- [ ] **Step 1: Write the test.**
  - Fakes of `gpio_set_level`, `gpio_config` and `gpio_get_level` record every call in order. `host_esp_logi` (under
    `HOST_ESP_LOG_HOOK`) records the formatted ESP_LOGI lines.
  - The hold:
    - the first call is `gpio_set_level(54, 0)`, before any `gpio_config`;
    - the config has `pin_bit_mask == 1ULL << 54`, `mode == GPIO_MODE_INPUT_OUTPUT`, and pull-up and pull-down
      disabled;
    - it returns true when the fake pad reads 0, and false when it reads 1.
  - `board_max_describe(true)` logs exactly two lines, in order: the board line and the coprocessor line (texts from
    the Global Constraints).
  - `board_max_describe(false)` logs the board line and no `coprocessor held` line.

- [ ] **Step 2: Run it red:** `cc CFLAGS -DHOST_ESP_LOG_HOOK -I MAX/main/board -I PRO/test/host_esp -o
  <scratch>/board MAX/test/test_board_max.c MAX/main/board/board_max.c`. Expected: it fails (no `board_max.h`).
  Commit: `Max: test the coprocessor hold and the board lines (red)`.

- [ ] **Step 3: Implement** `pins_max.h`, `board_max.h` and `board_max.c`. Lift `max_i2c.h` and `max_i2c.c` from v4
  (IDF-only, not built here).

- [ ] **Step 4: Run it green:** the Step 2 command prints `test_board_max: N checks passed`.

- [ ] **Step 5: Commit:** `Max: board pins, the coprocessor held from the first line, I2C bus 1`.

---

### Task 6: Panel and touch drivers

**Depends on:** Task 5 (`pins_max.h`, `max_i2c_bus`). **Effort:** high.

**Files:**
- Create: `MAX/main/display/max_panel.h`, `MAX/main/display/max_panel.c`, `MAX/main/display/max_touch.h`,
  `MAX/main/display/max_touch.c` (IDF-only, from v4)

**Interfaces:**
- `max_panel.h`, as v4:
  - `esp_err_t max_panel_open(esp_lcd_panel_handle_t *out)` sets up the display MCU at 0x45 (100 kHz), the DSI PHY LDO
    on channel 3 at 2500 mV, `OTA7290B_PANEL_BUS_DSI_2CH_CONFIG`, `OTA7290B_PANEL_IO_DBI_CONFIG` and
    `OTA7290B_480_1920_PANEL_60HZ_DPI_CONFIG(LCD_COLOR_PIXEL_FORMAT_RGB565)` with `num_fbs = 1`, then
    `esp_lcd_panel_init`. Each failure is logged by name (`ESP_RETURN_ON_ERROR` with the part's name).
  - `void max_backlight_set(uint8_t level)` and `void max_backlight_enable(bool on)` write register 0x96 under one
    mutex, with a 50 ms timeout.
- `max_touch.h`: `bool max_touch_open(esp_lcd_panel_io_handle_t *io, esp_lcd_touch_handle_t *tp, uint8_t *addr)`. It
  probes 0x14, then 0x5D (50 ms each), uses the GT911 driver with `x_max 480`, `y_max 1920` and NC reset and interrupt
  lines, and fills `*addr`.
  - On success it logs exactly `GT9271 @ 0x%02X`.
  - On failure it logs nothing; the caller logs.

**Test first:** none can run here. These files are firmware-only (Global Constraints): CI's `max-firmware-build`
compiles them and the bench (Verification D, items 2 and 4) runs them. One commit.

- [ ] **Step 1:** Lift v4's `max_panel.*` and `max_touch.*` with the changes above. Comments must not name
  `max_strips.c`, the cable or sleep.
- [ ] **Step 2: Commit:** `Max: OTA7290B panel through the display MCU, GT9271 touch at 0x14 or 0x5D`.

---

### Task 7: The frame path: PPA turn and `pro_display.h` for the Max

**Depends on:** Task 1 (`PRO_STRIP_PX`), Task 2 (`max_turn_*`), Task 6 (`max_panel_open`, `max_touch_open`,
`max_backlight_*`). **Effort:** xhigh (ISR to task semaphores, DMA into a framebuffer the panel scans, cache rules).

**Files:**
- Create: `MAX/main/display/max_turn_ppa.h`, `MAX/main/display/max_turn_ppa.c`, `MAX/main/display/max_display.h`,
  `MAX/main/display/max_display.c` (IDF-only)

**Interfaces:**
- `max_turn_ppa.h` is v4's, cut to one client with no lanes, kick, queue count or blocking form. pro_frame waits for
  each turn before the next, so one turn is in flight at most and v4's queued-turn race cannot happen.
  ```c
  esp_err_t max_turn_ppa_open(void);   // one SRM client, max_pending_trans_num 1, on_trans_done gives user_data
  // Queued turn of src (w x h) into the block at (x, y) of the portrait picture pic; `landed` is given from the ISR.
  esp_err_t max_turn_ppa_into(const uint16_t *src, int w, int h, uint16_t *pic, int pic_w, int pic_h, size_t pic_bytes,
                              int x, int y, SemaphoreHandle_t landed);
  ```
- `max_display.c` implements every function of `PRO/main/display/pro_display.h`. `max_display.h` adds
  `int max_display_touch_addr(void);`: the open controller's address, or -1.
- Behaviour:
  - Static asserts: `MAX_GLASS_W == HT_WIDTH && MAX_GLASS_H == HT_HEIGHT` and
    `MAX_GLASS_W == MAX_LCD_V_RES && MAX_GLASS_H == MAX_LCD_H_RES`.
  - **`pro_display_init`**, in order:
    1. Two strips of `PRO_STRIP_PX` pixels with `heap_caps_aligned_alloc(64, ..., MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA)`.
    2. `max_panel_open`, registering `on_color_trans_done`, and `esp_lcd_dpi_panel_get_frame_buffer(panel, 1, &fb)`.
       If any of these fails, log `<part> not up: <esp_err_to_name>` and `abort()`.
    3. `max_backlight_set(255)`.
    4. `max_turn_ppa_open()`. If it fails, log `PPA unavailable (<err>): the CPU turns` once.
    5. Log the glass line (`... turned by the PPA` or `the CPU`).
    6. Open touch. If it fails, log `touch not found at 0x14 or 0x5D` and retry every 5 s.
  - **`pro_panel_submit(x, y, w, h, buf)`**:
    - Assert the rect is inside `HT_WIDTH x HT_HEIGHT`, `buf` is a strip, and `w * h <= PRO_STRIP_PX`.
    - `r = max_turn_rect(...)`.
    - PPA path: drop a stale give, then `max_turn_ppa_into(buf, w, h, fb, MAX_LCD_H_RES, MAX_LCD_V_RES, fb_bytes, r.x,
      r.y, s_turned)`.
    - If the PPA refuses, log `PPA turn failed (<err>): the CPU turns from now on` once and switch to the CPU path for
      this strip and every later one.
    - CPU path:
      1. `max_turn_pixels` into a band of `PRO_STRIP_PX` pixels. The band is allocated the first time the CPU path
         runs, 64-aligned in PSRAM (`MALLOC_CAP_SPIRAM`); if that fails, log `no memory for the CPU turn` and abort.
      2. Drop a stale give.
      3. `esp_lcd_panel_draw_bitmap(panel, r.x, r.y, r.x + r.w, r.y + r.h, band)`.
  - **`pro_panel_wait`** takes the in-flight path's semaphore within 250 ms. A timeout logs `turn timeout (PPA|CPU)`
    and aborts.
  - **`pro_touch_poll`** works as v4: retry every 5 s; after 8 errors in a row, close and reopen; `count != 1` is
    `BAD`; `max_turn_touch` returning false is `BAD`. On success the address is kept for `max_display_touch_addr`; on
    close it becomes -1.
  - `pro_touch_read` is the Pro's one-liner. `pro_display_set_brightness(level < 20 ? 20 : level)` and
    `pro_display_power(on)` map to `max_backlight_*`.

**Test first:** none can run here: firmware-only. The pure parts it calls are tested in Tasks 1 and 2. CI's
`max-firmware-build` compiles it, and the bench (Verification D, items 2, 4 and 5) runs it. One commit.

- [ ] **Step 1:** Write `max_turn_ppa.*`, starting from v4's file, and `max_display.*`, starting from v4's
  `max_display.c` with no `max_strips`/`max_frame`.
- [ ] **Step 2: Commit:** `Max: strips turned by the PPA into the framebuffer, the CPU as fallback`.

---

### Task 8: Host runner and the 1920 x 480 golden

**Depends on:** Tasks 2, 3, 4 and 5 (it runs their tests and renders Task 4's scene). **Effort:** high.

**Files:**
- Create: `MAX/test/run.sh`, `MAX/test/golden.sh`, `MAX/test/max_render.c`, `MAX/test/golden.txt`, `MAX/.gitignore`

This task owns every `run.sh` line, so Tasks 2 to 5 share no file.

- [ ] **Step 1: `max_render.c`.** `max_render <plain|dot> <out.ppm>`:
  - `plain` is `max_m0_scene(&s, NULL)`; `dot` is `max_m0_scene(&s, &(max_m0_dot_t){1500, 240})`.
  - `ht_raster` covers the whole glass, then the file is written as `P6\n1920 480\n255\n` with `pod_render.c`'s
    channel expansion (`PRO/test/pod_render.c:584-590`).
  - An unknown screen exits 2.

- [ ] **Step 2: `golden.sh`.**
  - Modes: `--check` compares with `test/golden.txt` (exit 0 when they match, 1 when they differ, 2 when there is no
    baseline); `--record` writes it; no argument prints the usage and exits 2.
  - It builds into `MAX/test/out/golden/`: the fonts with the fixed Liberation flag, then `max_render.c`,
    `max_m0_scene.c` and the Pro's `terminal.c`, `pro_canvas.c` and
    `pod/pod_draw.c`, with `-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g MAXDEFS`.
  - It hashes `plain` and `dot` with `shasum -a 256` into sorted `<hash>  <screen>` lines, as `PRO/test/golden.sh`
    does, and prints `golden: 2 screens match`, or names each differing screen.

- [ ] **Step 3: Run it red:** `bash MAX/test/golden.sh --check`. Expected: exit 2, `golden: no baseline`. Commit
  `golden.sh` and `max_render.c`: `Max: golden render of the M0 screen (red)`.

- [ ] **Step 4: Record.** Confirm `python3 -c "import PIL; print(PIL.__version__)"` prints `12.1.1`, as CI pins; this
  Mac has it. Then `bash MAX/test/golden.sh --record`, then `--check` prints `golden: 2 screens match`. Both screens
  carry the Harness tile, so the golden pins it with the text and the dot.
  As a sanity check (not committed), change the dot colour in `max_m0_scene.c`: `--check` must exit 1 and name `dot`.
  Then restore it.

- [ ] **Step 5: `run.sh`.**
  - Set-up: `set -euo pipefail`; `here`, `fw`, and `pro="$(cd "$fw/../../harness-pro/firmware" && pwd)"`; `out` from
    `mktemp -d` with a `trap` that removes it.
  - `cflags` is `CFLAGS`, with the sanitizers as `"${SANITIZERS:-undefined,bounds}"` like the Pro's run.sh, plus
    `MAXDEFS`. Bake the fonts into `$out` with the fixed Liberation flag.
  - Then, one commented block each, the exact builds of:
    - Task 2 Step 4, both flips;
    - Task 3 Step 2;
    - Task 4 Step 2;
    - Task 5 Step 2.

    The Max sources that run on the render task (`max_m0.c`, `max_m0_scene.c`) are built with
    `-Wframe-larger-than=4096`, as the Pro caps its render-task code.
  - Each test runs after its build.

- [ ] **Step 6: `.gitignore`:** `build*/`, `sdkconfig`, `sdkconfig.old`, `sdkconfig.defaults.stamp`,
  `sdkconfig.superseded`, `managed_components/`, `test/out/`. `dependencies.lock` is not ignored: the PM's first bench build writes it, and it is committed with the
  README's Bench answers (Task 11, Verification D item 7).

- [ ] **Step 7: Check.** When the PM says the Mac is free: `bash MAX/test/run.sh` prints five `checks passed` lines
  (turn x2, m0, scene, board), and `bash MAX/test/golden.sh --check` matches. Run `git status` and confirm nothing under
  `test/out/` is untracked.

- [ ] **Step 8: Commit:** `Max: host runner and the 1920 x 480 golden of Not connected`.

---

### Task 9: IDF project and app_main

**Depends on:** Tasks 3, 4, 5, 6 and 7 (`app_main.c` calls each of them). **Effort:** high.

**Files:**
- Create: `MAX/CMakeLists.txt`, `MAX/sdkconfig.defaults`, `MAX/partitions.csv`, `MAX/main/CMakeLists.txt`,
  `MAX/main/idf_component.yml`, `MAX/main/app_main.c`

**Interfaces:**
- **`MAX/CMakeLists.txt`**: v4's file without `EXTRA_COMPONENT_DIRS`. It keeps the `sdkconfig.defaults` stamp,
  defaults `IDF_TARGET` to esp32p4, and ends with `project(harness_max)`. The header names the DB board and says there
  is no audio.
- **`MAX/sdkconfig.defaults`**: v4's file, with these changes:
  - The console block becomes UART0:
    `CONFIG_ESP_CONSOLE_UART_DEFAULT=y`, commented "the console (boot log, panic, heartbeat) is UART0, the CH343
    behind the USB-C; M0 has no cable". The USB-Serial-JTAG lines go.
  - `CONFIG_ESP_SYSTEM_HW_PC_RECORD` goes; it serves only the `wdt_pc` bootloader hook, which M0 does not take.
  - Comments naming `last_words.c`, `fw_confirm_*` or the cable are reworded to what holds in M0. Rollback stays, so
    M5's OTA finds it in the bootloader.
  - The header names the ESP32-P4-NANO-WIFI6-DB, 16 MB flash and rev v3.2. The PSRAM pair (hex, 200 MHz) is v4's
    assumption, to be confirmed by the bench.
- **`MAX/partitions.csv`**: a verbatim copy of `PRO/partitions.csv`.
- **`MAX/main/idf_component.yml`**: v4's file without `esp_codec_dev`. Each component is pinned to one exact version,
  with no `^` or range (PM, 2026-12-07): `waveshare/esp_lcd_ota7290b: "2.0.0"` and
  `espressif/esp_lcd_touch_gt911: "1.2.1"` (the version v4's `dependencies.lock` resolved). A comment says why:
  "exact, so CI builds repeat; dependencies.lock comes from the PM's first bench build". No `dependencies.lock` in
  this task.
- **`MAX/main/CMakeLists.txt`**:
  - It fails on a target other than esp32p4.
  - `SRCS`:
    - `app_main.c`, `app/max_m0.c`, `app/max_m0_scene.c`;
    - `board/board_max.c`, `board/max_i2c.c`;
    - `display/max_display.c`, `display/max_panel.c`, `display/max_touch.c`, `display/max_turn.c`,
      `display/max_turn_ppa.c`;
    - and, with `PRO_MAIN` = the Pro's `main/`: `${PRO_MAIN}/display/terminal.c`, `${PRO_MAIN}/display/pro_canvas.c`,
      `${PRO_MAIN}/display/pro_frame.c`, `${PRO_MAIN}/pod/pod_draw.c`.
  - `INCLUDE_DIRS`: `.`, `app`, `board`, `display`, `${PRO_MAIN}/display`, `${PRO_MAIN}`.
  - `REQUIRES`: `esp_driver_gpio`, `esp_driver_i2c`, `esp_driver_ppa`, `esp_lcd`, `esp_lcd_touch`, `esp_timer`,
    `esp_psram`, `esp_hw_support`, `spi_flash`, `esp_system`.
  - `target_compile_definitions(${COMPONENT_LIB} PRIVATE HT_WIDTH=1920 HT_HEIGHT=480 PRO_STRIP_LINES=12)` and
    `-Wno-format-truncation`, as the Pro.
  - The font bake is the Pro's block (`PRO/main/CMakeLists.txt` lines 100-141: the Python with Pillow found from the
    same candidates, the `add_custom_command` with its `DEPENDS` on `gen_fonts.py` and the Inter, JetBrains Mono and
    Liberation files), with the font fixed to `${PRO_FW}/fonts/LiberationSans-Regular.ttf` and no choice logic. Its
    output, `${CMAKE_BINARY_DIR}/pro_fonts.c`, is added with `target_sources`.
- **`MAX/main/app_main.c`** (log tag `max`):
  - `app_main`, in order:
    1. `const bool held = board_max_hold_coprocessor();` as its first line.
    2. `board_max_describe(held)`.
    3. The chip line, from `esp_chip_info` (`rev=v<revision / 100>.<revision % 100>`), `esp_flash_get_size(NULL, ...)`,
       `esp_psram_get_size()`, the `CONFIG_SPIRAM_MODE_*` name and `CONFIG_SPIRAM_SPEED`.
    4. `max_i2c_bus()`. If it returns NULL, log `I2C bus 1 not up (SDA 7, SCL 8)` and abort.
    5. `pro_display_init()`.
    6. `xTaskCreatePinnedToCore(render, "max_render", 24576, NULL, 5, NULL, 1)`. Anything but `pdPASS` logs and
       aborts.
  - `render`, on core 1:
    - Joins the task watchdog: `esp_task_wdt_add(NULL)`, and a reset on every pass.
    - Two `EXT_RAM_BSS_ATTR ht_scene_t` scenes, A/B as `pro_app.c:1066-1121` does.
    - First frame: `max_m0_scene(next, NULL)`, then `pro_frame_present(NULL, next, &pushed)`.
    - Every pass:
      - Measure `raster_us` and `frame_us` like the Pro and feed `max_m0_beat_frame` when pixels were pushed.
      - Every 10 ms (`vTaskDelay(pdMS_TO_TICKS(10))`), run `pro_touch_poll`, then `max_m0_touch`:
        - on `DOWN`, compute the panel point with `max_turn_point` and log the `touch` line;
        - on `DOWN` or `MOVED`, rebuild with the dot and present against the previous scene.
      - After the first frame, `max_m0_sweep` gives a level. Call `pro_display_set_brightness(level)` and log
        `backlight <level>`.
      - When `max_m0_beat_due`, fill `max_m0_vitals_t` and log the line with `ESP_LOGI(TAG, "%s", line)`. The values:
        `heap_caps_get_free_size` and `heap_caps_get_minimum_free_size` for `MALLOC_CAP_INTERNAL` and
        `MALLOC_CAP_SPIRAM`, divided by 1024; `max_display_touch_addr()`; and `up_s` from `esp_timer_get_time`.

**Test first:** none can run here: firmware-only and IDF project files. The decisions are in Tasks 3 and 4's tested
code. CI's `max-firmware-build` builds it and checks `ota_0`, and the bench runs it. One commit.

- [ ] **Step 1:** Write the six files above.
- [ ] **Step 2:** `cmake -P` cannot help without IDF. Instead, read each `SRCS` path back against `git ls-files` and the
  tree, and check every function `app_main.c` calls against Tasks 3 to 7's Interfaces.
- [ ] **Step 3: Commit:** `Max: ESP-IDF project and app_main for M0`.

---

### Task 10: CI: three Max jobs and the planner scope

**Depends on:** none. **Effort:** xhigh (the CI planner gates every merge, and a change to `scripts/ci-plan.py` needs
two independent security reviews).

**Files:**
- Modify: `.github/workflows/ci.yml` (line 22 scope options; plan outputs near line 80; three jobs after `pro-golden`
  near line 663; `required`'s `needs` near line 1404)
- Modify: `scripts/ci-plan.py` (lines 42, 45, 105-106, `DEPENDS` from line 327)
- Modify: `docs/validation-and-release.md` (a row after line 85)
- Test: `scripts/tests/test_ci_plan.py`

The v4 reference is `git diff 18e2b7da5f origin/feat/harness-max-v4 -- .github/workflows/ci.yml scripts/ci-plan.py
scripts/tests/test_ci_plan.py`. Take only its Max parts; the rest of that diff is old main.

- [ ] **Step 1: Write the tests.** Lift v4's Max tests into `test_ci_plan.py`, with the example path
  `devices/harness-max/firmware/main/app/max_m0.c` in place of `max_app.c`:
  - `test_harness_max_runs_its_own_jobs_on_its_own_paths_and_a_pro_change_runs_none_of_them`, beside the Pro test
    near line 252;
  - `test_harness_max_adds_jobs_of_its_own_and_leaves_the_dial_and_pro_jobs_as_they_were`. Its host-job text list is
    `needs.plan.outputs.max == 'true'`, `clang-18`, `pillow==12.1.1` and `bash devices/harness-max/firmware/test/run.sh`.
    No `CJSON_DIR`. Add `max-firmware-build` containing `harness_max.bin` and `ota_0`, and `max-golden` containing
    `macos-15` and `bash test/golden.sh --check`.
  - class `HarnessMaxPlanTests(ReuseFixture)` with its four tests.

- [ ] **Step 2: Run it red:** `python3 -m unittest discover -s scripts/tests -p test_ci_plan.py -k max` from the repo
  root. Expected: the new tests fail (`KeyError: 'max'`, and the jobs are missing from `ci.yml`). Commit:
  `CI: test the Harness Max scope and jobs (red)`.

- [ ] **Step 3: Planner.** Make the four edits:
  - `SUITES` gains `"max"`.
  - `JOBS["max"] = {"max-host-checks", "max-firmware-build", "max-golden"}`.
  - `SUBCOMPONENTS["devices/harness-max/"] = "max"`, with the comment reading "the ESP32-P4 builds and golden
    screens".
  - `DEPENDS["max"] = ("devices/harness-pro/",)`, with v4's two-line comment.

  `PR_READS` is not touched, and `MANUAL` follows `SUITES` by itself.

- [ ] **Step 4: Workflow.**
  - Add `max` to the scope options after `pro`, and `max: ${{ steps.select.outputs.max }}` to the plan outputs.
  - Add the three jobs from v4's diff:
    - `max-host-checks`: ubuntu-24.04, 15 min, clang-18 linked as `cc`, `pip install --user --break-system-packages
      pillow==12.1.1`, then `bash devices/harness-max/firmware/test/run.sh`. No `CJSON_DIR`, cJSON clone or `PRO_FONT`:
      `run.sh` fixes the font.
    - `max-firmware-build`: container `espressif/idf:v5.5.4`, working directory `devices/harness-max/firmware`,
      `python -m pip install pillow==12.1.1` in the IDF environment, `idf.py -B build -DPROJECT_VER=0.0.99-ci build`,
      then the `ota_0` check on `build/harness_max.bin`. No `check_pro_forks` step.
    - `max-golden`: macos-15, 10 min, pillow, then `bash test/golden.sh --check` in `devices/harness-max/firmware`.
      No `PRO_FONT`.

    Each job keeps v4's `concurrency`, `needs: plan` and `if: needs.plan.outputs.ready == 'true' &&
    needs.plan.outputs.max == 'true'`.
  - Add the three jobs to `required`'s `needs` after `pro-golden`.

- [ ] **Step 5: Docs.** After the `devices/harness-pro/` row, add:

  > `devices/harness-max/` | also `max-host-checks` (`test/run.sh` with Clang: the turn, the M0 logic and screen,
  > the coprocessor hold), `max-firmware-build` (ESP-IDF v5.5.4 build of `harness_max.bin`, which must fit `ota_0`) and
  > `max-golden` (`test/golden.sh --check` on macOS arm64); a `devices/harness-pro/` change on `main` reruns them, as
  > they build the Pro's compositor | about as the Pro's

- [ ] **Step 6: Run it green:** the Step 2 command passes. When the PM says the Mac is free, `python3 -m unittest
  discover -s scripts/tests -p 'test_*.py'` passes too (process-checks' command; it includes
  `test_the_planner_reads_every_job_of_ci_yml`).

- [ ] **Step 7: Commit:** `CI: Harness Max host checks, firmware build and golden`.

---

### Task 11: README

**Depends on:** Task 8 (the test commands), Task 9 (the build and the log lines). **Effort:** medium.

**Files:**
- Create: `devices/harness-max/firmware/README.md`

**Test first:** none (docs). One commit.

- [ ] **Step 1: Write the README.** It covers:
  - What M0 is, in one paragraph, and what it leaves out (spec "Out of scope").
  - The layout, one line per folder.
  - Host tests: `bash test/run.sh`; `bash test/golden.sh --check` or `--record` (recorded on macOS arm64 with
    pillow 12.1.1).
  - Build and flash, which only the PM does: `. ~/esp/esp-idf-5.5.4/export.sh`,
    `idf.py -B build -DPROJECT_VER=0.0.99-dev build`, then flash and monitor over the CH343 port at 115200.
  - The expected boot log: the Global Constraints lines, in order.
  - `MAX_TURN_FLIPPED`: the one-line fix for an upside-down picture.
  - A **Bench** section listing each unknown with "not measured yet":
    - PSRAM size, mode and speed;
    - the touch address;
    - whether the panel comes up through the display MCU at 0x45;
    - the orientation;
    - C5 or C6 (from the module's marking);
    - the GPIO54 hold (log line, and current with and without, if metered);
    - the app size and its % of `ota_0`;
    - the first full frame's `frame_max_us`;
    - the heap and PSRAM lows after 10 minutes;
    - `dependencies.lock`: "not committed yet". The PM's first bench build writes it and sends it back; it is
      committed with these answers (Verification D item 7). Until then `idf_component.yml` pins `esp_lcd_ota7290b`
      2.0.0 and `esp_lcd_touch_gt911` 1.2.1 exactly.
- [ ] **Step 2: Commit:** `Max: README for M0: build, host tests, boot log, bench checklist`.

---

## Verification

**A. Local, at the final commit (no device; when the PM says the Mac is free)**
- `bash devices/harness-max/firmware/test/run.sh` prints five `checks passed` lines.
- `bash devices/harness-max/firmware/test/golden.sh --check` prints `golden: 2 screens match`.
- `bash devices/harness-pro/firmware/test/run.sh` passes, including `test_pro_frame 1920x480`.
- From `devices/harness-pro/firmware`, `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check` matches,
  and `git diff main -- devices/harness-pro/firmware/test/golden*.txt` is empty.
- `python3 devices/harness-pro/firmware/test/test_tree_isolation.py` and `python3
  devices/harness-pro/firmware/test/test_fonts.py` pass.
- `python3 -m unittest discover -s scripts/tests -p 'test_*.py'` passes.
- `python3 scripts/local-checks.py --run` from a clean tree (docs/validation-and-release.md) is expected to print `No
  local check is required.` (it maps no check to `devices/` or `scripts/`). Record its output in the PR body before the
  push that needs CI.
- Platforms: the firmware runs on the ESP32-P4. The host tests run on macOS (local) and Linux (CI). Name both in the PR.

**B. PR CI (automatic; no run by hand)**
- `firmware-checks` (the Pro's `run.sh` with the wide `test_pro_frame`), `pro-firmware-build`, `pro-golden`.
- `max-host-checks`, `max-firmware-build` (the image fits `ota_0`; its size is printed), `max-golden`.
- `process-checks`, `cross-read-scan` (`scripts/ci-plan.py` changed), `ci/required`.
- The PR is marked ready before the final push. Before merge, the `scripts/ci-plan.py` change gets two independent
  security reviews. Merge with `make merge-pr`.
- No workflow runs the bench, and none is proposed: it needs Diego's board on the desk.

**C. The PM: the Pro image before and after the seam (no flash)**

In `devices/harness-pro/firmware`, with ESP-IDF 5.5.4, the PM runs `idf.py -B build -DPROJECT_VER=0.0.99-pod build`
twice:
- at base `18e2b7da5f`;
- at Task 1's green commit.

It compares the size of `build/harness_pro.bin`. It must be the same or differ by a few bytes: the seam changes only
constants that equal 720 on the Pro. Both numbers go in the PR body.

**D. The PM's bench: final head on Diego's board.** Needs Diego himself, for his board and his eye on the glass. No
daemon, backend or account is involved: M0 has no cable. If the port is busy, the PM frees it by its own procedure.
Each flash needs the PM's go.

1. **Build and flash.** Build the final head with `idf.py -B build -DPROJECT_VER=0.0.99-dev build` and record the size
   and % of `ota_0`. This first build writes `MAX/dependencies.lock`; the PM sends it back with the bench answers
   (item 7). Flash over the CH343
   (`/dev/cu.usbmodem5C940088381`), then monitor at 115200 and press RESET.
2. **Done-when 1 and 6 (boot, coprocessor).** One boot only: no `Guru Meditation`, `abort()` or second `rst:` over the
   whole bench.
   - IDF's own `esp_psram` lines give the PSRAM size and speed, and its chip-revision line gives the revision.
   - Then, in order:
     - `board: board=harness-max board_hw=esp32-p4-nano-wifi6-db lcd=ota7290b/480x1920 touch=gt9271`
     - `board: coprocessor held in reset (GPIO54 low)`
     - `max: chip=esp32p4 rev=v3.2 cores=2 flash=16MB psram=<KB>KB psram_mode=hex psram_mhz=200`
   - The GPIO54 step: with a meter, measure the board's current with the hold, and without it (the PM's local,
     uncommitted build with the hold removed). A blank screen with PSRAM errors means v4's PSRAM pair is wrong; it is
     fixed in `sdkconfig.defaults` within M0.
3. **Done-when 2 (panel).** `display: 1920x480 glass up (panel 480x1920, turned by the PPA)`. `CPU` means the
   fallback runs: record it and its frame time. Diego sees, on black, the Harness tile (a dark rounded square with a
   thin grey border and a lavender "H") and `Not connected` in soft grey, centred as one row, the right way up and not mirrored. If it is upside down, commit `MAX_TURN_FLIPPED 1` (one
   line) and repeat from item 1.
4. **Done-when 3 (backlight).** Right after the screen appears: `max: backlight 20`, `max: backlight 128` and
   `max: backlight 255`, about a second apart. Diego sees dim, then medium, then full.
5. **Done-when 4 (touch).** `touch: GT9271 @ 0x5D` (bench 1; 0x5D is probed first, 0x14 is the fallback). Diego taps the centre and the four
   corners and drags once. Each touch-down logs `max: touch x=<gx> y=<gy> panel=<px>,<py>`; the corners read near
   `(0,0)`, `(1919,0)`, `(0,479)` and `(1919,479)`. A lavender dot sits under the finger, follows the drag, and stays
   after the lift. Two fingers move nothing.
6. **Done-when 5 (heartbeat).** Every 10 s:
   `max: alive up=<s> frames=<n> raster_max_us=<us> frame_max_us=<us> heap=<KB> heap_min=<KB> psram=<KB> psram_min=<KB> touch=0x5D`.
   The first line carries the first full frame: its `frame_max_us` must be under 33000 (roadmap M0). Let it run 10
   minutes: `up=` passes 600 with no reset, and the lows hold steady.
7. **Done-when 8 (README Bench).** The PM sends its answers, numbers and the `dependencies.lock` from item 1. In one
   commit, an implementer:
   - writes them into the README's Bench section, and replaces its `dependencies.lock` line with "committed from the
     first bench build";
   - adds `MAX/dependencies.lock` as the PM sent it, unedited. It must list `waveshare/esp_lcd_ota7290b` 2.0.0 and
     `espressif/esp_lcd_touch_gt911` 1.2.1 and no `esp_codec_dev`; if not, it goes back to the PM;
   - updates `pins_max.h`'s "bench-confirmed" line, with any fix the bench found (GPIO54, `MAX_TURN_FLIPPED`, the
     PSRAM pair).

   That commit is reflashed and items 2 to 6 are rechecked if it touched code. The lock alone touches no code, but CI's
   `max-firmware-build` now resolves through it and must stay green.

**What Diego should see:** a black 8.8" bar with the Harness tile and "Not connected" centred. Brightness steps up
three times in the first seconds. A lavender dot appears wherever he taps and stays there. Nothing else, no flicker
and no reboot.

## Open questions (for the main session)

None. Answered by the PM on 2026-12-07:
1. The Harness icon: option (a), the v5 tile drawn with the Pro's canvas calls (Global Constraints, Task 4).
2. `dependencies.lock`: written by the PM's first bench build and committed with the README's Bench answers
   (Verification D item 7); until then both components are pinned exactly (Task 9).

Known gap until the lock lands: the two pins fix only the direct components. Their own dependencies
(`espressif/esp_lcd_touch`, `espressif/i2c_bus`, `espressif/cmake_utilities`) still resolve by range in CI.
