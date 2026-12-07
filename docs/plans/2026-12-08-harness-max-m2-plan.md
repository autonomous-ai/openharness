# Harness Max M2 (the agent page and Talk) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: devcrew phase 3 implements this plan task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** A tap on an Overview cell opens that agent's page. A tap on the page opens the microphone, and the words reach
the agent as on the Pro. A sideways swipe moves to the next agent without bringing its app forward, and Back returns to
the Overview. Desktop shows the Voice language row for a Max.

**Architecture:** There are two pull requests (spec, "Pull requests").

PR 1 is the firmware, on this branch:
- The Max gets its own microphone file, `max_audio.c` (the ES8311's ADC), behind the Pro's `audio_capture.h`. The Pro's
  `pro_voice.c`, `pro_recorder.c`, `voice_buffer.c` and `ram_telemetry.c` are compiled where they are, unchanged.
- New pure, host-tested code:
  - `max_talk` holds Talk's rules.
  - `max_feed` gains the page, the frozen order, next and previous, and who can talk.
  - `max_view` gains the page and Talk frames and their hits.
  - `max_gesture` takes the screen's swipe band.
  - `max_beat` gains five talk numbers.
- `max_app.c` stays the IDF-only glue. It takes one lock, applies the rules under it, and makes the Pro's voice calls
  after releasing it.
- The Pro changes in one place: `gen_fonts.py`'s Max face list.

PR 2 is Desktop: the Voice language row is shown for a Max.

**Tech Stack:**
- C11 on ESP-IDF 5.5.4 for the ESP32-P4. Host tests are built with `cc` (clang) and UBSan.
- Python 3 with Pillow 12.1.1 for the Pro's font baker.
- Flutter (Dart) with `flutter_test` for Desktop.

**Spec:** `docs/plans/2026-12-08-harness-max-m2-design.md`. Read it whole, including "Decisions": the PM approved all
nine as written.
- Visual reference: `devices/harness-max/mockup/max-ui-v5.html` in the main checkout (gitignored), frames `working`,
  `recap` and `talking`.
- Format reference: `docs/plans/2026-12-07-harness-max-m1-plan.md`.
- Background: M1's spec, `docs/plans/2026-12-07-harness-max-m1-design.md`.

## Global Constraints

**Paths and branches**
- `MAX/` = `devices/harness-max/firmware/`, `PRO/` = `devices/harness-pro/firmware/`, `DESK/` = `desktop/`. Other paths
  are from the repo root.
- **PR 1 (firmware):** tasks F1, A1, A2, G1, B1, T1, D1, V1, V2, W1, R1, C1, N1 and L1, on this branch,
  `feat/harness-max-m2`. It changes only `devices/`, `scripts/ci-plan.py` and `scripts/tests/test_ci_plan.py`.
- **PR 2 (Desktop):** task K1, on branch `feat/harness-max-m2-desktop`. The main session creates it from `origin/main`
  in its own worktree. It changes only `desktop/` and is independent of PR 1.
- **The Pro, in its ship week:**
  - No file under `devices/harness-pro/` changes except `PRO/scripts/gen_fonts.py`, and in that file only the
    `MAX_FACES` list. `CONSOLE_EXTRA`, `A3`, `FACE_EXTRA` and the Pro's faces stay as they are.
  - The Pro's object code, image size, goldens and host tests stay unchanged. Eval tier A passes.
  - The Pro files M2 compiles stay byte for byte as they are: `PRO/main/audio/pro_voice.c`, `pro_recorder.c`,
    `voice_buffer.c` and `PRO/main/sys/ram_telemetry.c`.
- **The Max's lock (`max_app.c`):**
  - One mutex guards `s_model`, `s_feed` (and the `max_talk_t` inside it) and `s_hits`.
  - Nothing is sent, logged or waited on while it is held.
  - No `pro_voice_*` call is made under it, with five exceptions. The atomic readers `pro_voice_open()`,
    `pro_voice_waiting()`, `pro_voice_start_pending()`, `pro_rec_heard()` and `pro_rec_level()` are read under it,
    once a step, as `pro_app_tick` reads them under the Pro's lock.

**Build settings (firmware)**
- `MAXDEFS` = `-DHT_WIDTH=1920 -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12`.
- `CFLAGS` = `-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize=undefined,bounds -fno-sanitize-recover=all`.
- The Pro's fonts are baked with
  `python3 PRO/scripts/gen_fonts.py --font PRO/fonts/LiberationSans-Regular.ttf --out <scratch>/pro_fonts.c`.
- The Max's faces are baked with `python3 PRO/scripts/gen_fonts.py --max --out <scratch>/max_fonts.c`.
- Code on the render or touch task (`max_talk.c`, `max_feed.c`, `max_view.c`, `max_gesture.c`, `max_beat.c`) also
  compiles alone with `-Wframe-larger-than=4096`.
- `pod_model_random` is NULL in host tests and goldens.

**On-glass copy (exact, nothing else; spec "Copy")**
- From v5, the round dial and the Pro: `Tap to talk`, `Listening`, `Tap to send`, `Sending`.
- The Pro's own: `Not connected`, `See it in <App>` (`pod_host_see_it`), `Choose an agent pane.`,
  `Answer its question first.`, `Still sending the last message`, `Can't talk right now`,
  `No response yet. Check Harness on your computer.`, `The microphone did not start.`,
  `Recording stopped. Please try again.`, `Voice failed`.
- The daemon's words in a refused reply, as they come.
- M1's chips, and `Working` as the spinner word's fallback (M1's pending question to Diego).
- No new copy. Silence closes the mic with no words.

**Colours** (M1's tokens, plus Talk's)

| Token | Hex |
| --- | --- |
| ground | `#000000` |
| ink | `#EAEAF0` |
| words | `#EFE7DE` |
| dim | `#ADA6AD` |
| rest | `#9A9AA6` |
| faint | `#585863` |
| line | `#16161C` |
| lavender | `#C6AAEF` |
| done | `#0DBC79` |
| wait | `#E5E510` |
| fail | `#FF6B6B` |
| voice green | `#00FF2F` |
| Talk box fill / border | `#061A0B` / `#0E4A1C` |
| ✕ card / rim | `#1C1E26` / `#3D3F47` |

**What implementers and testers may run**
- **Never:**
  - an IDF build (`idf.py`), a flash, `esptool`, a serial port, or any `harness` command, not even `--help`. The PM
    builds the firmware from the final head and sends the numbers. The PM's first build rewrites
    `MAX/dependencies.lock`, which is then committed as given (L1);
  - `ps`, `pgrep`, `lsof`, `top`, `launchctl list` or any other listing of processes, with any flags. Clean up only
    the pids and paths you started and wrote down.
- **Allowed:** host C (`cc`) and Python (`python3`). Each task builds in one scratch directory it creates and writes
  down (`<scratch>`), and removes only that directory at the end. Desktop runs `flutter test <file>` and
  `flutter analyze` from `desktop/`.
- **How to work:**
  - One simple command per Bash call: no `&&`, `;` or pipes.
  - Edit files only with the editor tools.
  - Commit with `git commit -m "..."`, never a heredoc. Commit the red test first (`... (red)`), then the change that
    turns it green.
  - Never push.
- **Big suites, run only when the PM says the Mac is free:**
  - the full `MAX/test/run.sh` and `PRO/test/run.sh`;
  - both `golden.sh --check` and `--record`;
  - `python3 -m unittest discover -s scripts/tests -p 'test_*.py'`;
  - `python3 scripts/local-checks.py --run`;
  - dial eval tier A.

  A task's single test command needs no slot.
- **Between tasks:** `MAX/test/run.sh` and `golden.sh` belong to R1 alone. Until R1 lands, the full suite may not link
  (`max_feed.c` needs `max_talk.c`), so each task runs its own commands. The IDF build is the PM's, at the final head.

## File structure

**PR 1**

| File | Change |
| --- | --- |
| `PRO/scripts/gen_fonts.py` | `MAX_FACES` only: `mx_sb_52` full, eight new faces (F1) |
| `MAX/main/app/max_fonts.h` | the new faces declared (F1) |
| `MAX/main/board/pins_max.h`, `board_max.{c,h}` | the audio pins; `board_max_hold_amp()` (A1) |
| `MAX/main/audio/max_audio.c` | new: the ES8311's ADC behind `audio_capture.h` (A2) |
| `MAX/main/app/max_gesture.{c,h}` | the swipe band comes from the screen (G1) |
| `MAX/main/app/max_beat.{c,h}` | five talk numbers; `MAX_BEAT_LINE` 448 (B1) |
| `MAX/main/app/max_talk.{c,h}` | new, pure: Talk's rules, the wave, the notice, the counters (T1) |
| `MAX/main/app/max_feed.{c,h}` | the page, the frozen order, step, back, who can talk, the AGENT and TALK screens (D1) |
| `MAX/main/app/max_view.{c,h}` | the hits' kinds and band; the page (V1); Talk (V2) |
| `MAX/main/app/max_app.c`, `MAX/main/app_main.c`, `MAX/main/CMakeLists.txt`, `MAX/main/idf_component.yml` | the voice wiring and the build (W1; A1 adds one line to `app_main.c`) |
| `MAX/test/test_max_talk.c`, `test_max_talk_voice.c` | new (T1) |
| `MAX/test/test_board_max.c`, `test_max_gesture.c`, `test_max_beat.c`, `test_max_feed.c`, `test_max_view.c`, `test_max_fonts.py` | each with its task |
| `MAX/test/run.sh`, `golden.sh`, `max_render.c`, `golden.txt` | R1 alone |
| `scripts/ci-plan.py`, `scripts/tests/test_ci_plan.py` | the Pro files M2's builds read (C1) |
| `MAX/README.md` | N1 |
| `MAX/dependencies.lock` | the PM's file, as given (L1) |

**PR 2:** `DESK/lib/devices/device_settings.dart` and `DESK/test/devices_screen_test.dart` (K1).

## Review Focus

1. **A render step that lands in the middle of a start.** It may land between `max_talk_start` and `max_talk_begun`,
   or at any of `pro_voice_begin`'s five steps.
   - Talk stays up (STARTING).
   - The begin is not ended as an orphan, and no `pro_rec_cancel` is made.
   - The step after `max_talk_begun` judges the voice it opened.

   Test in T1 (`test_max_talk_voice.c`, with `PRO_VOICE_TEST_HOOK`).
2. **A late reply.** A result after ✕, after the 65 s notice or after a link loss is dropped: no notice and no change.
   A refused reply ends Talk with the daemon's words, or `Voice failed` when it says nothing. Test in T1 (both test
   files).
3. **The list moving under an open page.**
   - Agents leave and arrive while a page is open.
   - The page's own agent leaves: with no talk the screen goes to the Overview; with a talk, Talk stays up and the
     Overview follows when it ends.
   - One agent on the list.
   - A next-column tap whose drawn agent left before the lift.
   - Wrap in both directions.
   - Back lands on the page holding the agent.

   Tests in D1.
4. **Text longer than its box,** each kept inside its box and cut with an ellipsis:
   - a 39-byte name beside a `Done · 59m ago` chip;
   - a 63-byte spinner word and a 511-byte activity;
   - six 159-byte steps;
   - a 320-byte Vietnamese question and a 2 KB recap of many lines;
   - a 127-byte daemon notice;
   - the clock at `23h 59m`.

   Test in V1.
5. **The run budget (`HT_RUNS` = 192) and the uint32 wrap.**
   - Talk with 40 bars at level 4, a tall Codex pet and the clock at `10:00`, and the busiest page, each keep
     `s->count < HT_RUNS`. Tests in V2 and V1.
   - The silence timer, the notice's 3 s and the wave's 100 ms hold across the ms counter's wrap. Test in T1.

The reviewer reads these by hand (`max_app.c` is IDF-only):
- `pro_voice_tick` runs before the lock is taken. `pro_app_voice_result` calls `pro_voice_close()` before taking it.
  `pro_app_link(false)` calls `pro_voice_link_lost()` before taking it.
- `pro_voice_begin` and `pro_voice_end` run with no lock held.
- Under the lock, only the five readers in Global Constraints are called.
- `max_app.c`'s order is the replay's in `test_max_talk_voice.c` (W1's Interfaces).
- No agent id, name or spoken words in any log line.

---

# PR 1: firmware

Branch `feat/harness-max-m2`.
- **Platforms:** the Harness Max (ESP32-P4) only.
- **Host tests:** run on macOS and Linux. CI runs them on Ubuntu and the goldens on macOS.
- **Not affected:** the Pro's image, which the PM checks in Verification C.

### Task F1: The Max's M2 faces

**Depends on:** none. **Effort:** high (the Pro's own output must stay byte for byte the same).

**Files:**
- Modify: `PRO/scripts/gen_fonts.py`, the `MAX_FACES` list (lines 62-70) only.
- Modify: `MAX/main/app/max_fonts.h`.
- Test: `MAX/test/test_max_fonts.py`.

**Interfaces (produces):** `MAX_FACES`, in this order. Each face bakes `CONSOLE_EXTRA`; `mx_rg_30`, `mx_rg_36` and
`mx_sb_32` also bake `A3`. `''` means full coverage.

| Symbol | Font | Size | Cut | For |
| --- | --- | --- | --- | --- |
| `mx_sb_52` | Inter-SemiBold | 52 | `''` (was `Not connected`) | page names, Not connected |
| `mx_sb_48` | Inter-SemiBold | 48 | `No agents yet` | M1 |
| `mx_sb_46`, `mx_sb_44`, `mx_sb_30` | Inter-SemiBold | 46, 44, 30 | `''` | M1 |
| `mx_rg_30` | Inter-Regular | 30 | `''` (+ A3) | M1 |
| `mx_bd_50`, `mx_bd_44` | Inter-Bold | 50, 44 | `H` | M1 |
| `mx_sb_64` | Inter-SemiBold | 64 | `''` | spinner words |
| `mx_rg_36` | Inter-Regular | 36 | `''` (+ A3) | activity, recap, question |
| `mx_sb_112` | Inter-SemiBold | 112 | `0123456789:hm ` | the working clock |
| `mx_sb_80` | Inter-SemiBold | 80 | `0123456789:` | the talk clock |
| `mx_sb_36` | Inter-SemiBold | 36 | `Listening Sending` | Talk's state word |
| `mx_sb_34` | Inter-SemiBold | 34 | `Tap to send` | Talk |
| `mx_sb_32` | Inter-SemiBold | 32 | `''` (+ A3) | the hint row (the daemon's words; spec decision 11) |
| `mx_sb_28` | Inter-SemiBold | 28 | `''` | the next agent's name |

`max_fonts.h` declares all sixteen, in that order, on one `extern const ht_pro_font_t ...;` line (wrapped at 120
columns).

- [ ] **Step 0: Keep the Pro's output from before the change.** Before editing, run
  `python3 PRO/scripts/gen_fonts.py --font PRO/fonts/LiberationSans-Regular.ttf --out <scratch>/pro_fonts_before.c`.
- [ ] **Step 1: The test.** In `test_max_fonts.py`:
  - `FACES` is the sixteen in table order.
  - `CUT` is `mx_sb_48: 'No agents yet'`, `mx_bd_50: 'H'`, `mx_bd_44: 'H'`, `mx_sb_112: '0123456789:hm '`,
    `mx_sb_80: '0123456789:'`, `mx_sb_36: 'Listening Sending'` and `mx_sb_34: 'Tap to send'`.
  - A new test, `test_full_faces_draw_any_text`: `mx_sb_52`, `mx_sb_64`, `mx_sb_32` and `mx_sb_28` have ink for `W`,
    `Ơ` (U+01A0) and `…` (U+2026).
  - `mx_rg_36` and `mx_sb_32` have ink for U+01A0, U+2026, `—` (U+2014, from A3) and `✓` (U+2713).
  - The compile test takes the address of every symbol.
- [ ] **Step 2: Run red:** `python3 MAX/test/test_max_fonts.py` fails on the face list. Commit
  `Max: test the M2 faces: the page, Talk and the hint row (red)`.
- [ ] **Step 3: Implement** the list and the header.
- [ ] **Step 4: Run green:** `python3 MAX/test/test_max_fonts.py`, then `python3 PRO/test/test_fonts.py`.
- [ ] **Step 5: Check the Pro's output.** Bake again with `--out <scratch>/pro_fonts_after.c`, then run `cmp` on the
  two files; it prints nothing. Then run `git diff -- devices/harness-pro`, which shows only lines inside `MAX_FACES`.
  Put the `cmp` command and its result in the commit message. Commit
  `Max: the M2 faces from the Pro's baker (the Pro's own output unchanged)`.

---

### Task A1: The amplifier held off from boot, and the audio pins

**Depends on:** none. **Effort:** high (a pin that powers the speaker; the Pro V3's brown-out lesson).

**Files:**
- Modify: `MAX/main/board/pins_max.h`, `MAX/main/board/board_max.h`, `MAX/main/board/board_max.c`.
- Modify: `MAX/main/app_main.c`, one line.
- Test: `MAX/test/test_board_max.c`.

**Interfaces (produces):**
- `pins_max.h`: `MAX_I2S_MCLK 13`, `MAX_I2S_BCLK 12`, `MAX_I2S_WS 10`, `MAX_I2S_DOUT 9`, `MAX_I2S_DIN 11`,
  `MAX_PA_IO 53`. Their comment says they come from Tony's spec and v4's `pins_max.h`, not yet measured on a board.
- `board_max.h`: `void board_max_hold_amp(void);`. Its comment: "GPIO53, the speaker amplifier's enable, driven low as
  an output, level first so it never glitches high. M2 never opens the speaker."

- [ ] **Step 1: The test,** `test_hold_amp_low_before_output`:
  - after `reset(0)`, `board_max_hold_amp()` makes exactly two gpio calls;
  - `CALL_SET_LEVEL` comes first, on GPIO 53 with level 0;
  - `CALL_CONFIG` follows, with `pin_bit_mask == 1ULL << 53`, `mode == GPIO_MODE_OUTPUT`, both pulls disabled and the
    interrupt disabled;
  - there is no `CALL_GET_LEVEL` and no log line.

  Call it from `main()`.
- [ ] **Step 2: Run red.** Build with
  `cc <CFLAGS> -DHOST_ESP_LOG_HOOK -I MAX/main/board -I PRO/test/host_esp -o <scratch>/test_board_max MAX/test/test_board_max.c MAX/main/board/board_max.c`,
  then run `<scratch>/test_board_max`. The build fails because `board_max_hold_amp` is undeclared. Commit
  `Max: test the speaker amplifier held off from boot (red)`.
- [ ] **Step 3: Implement** the pins and `board_max_hold_amp()`. In `app_main.c`, add `board_max_hold_amp();` as the
  line after `board_max_hold_coprocessor()`, with a comment that the speaker stays off and M2 never opens it.
- [ ] **Step 4: Run green** with the same two commands. Commit `Max: hold the speaker amplifier off from boot`.

---

### Task A2: The microphone (`max_audio.c`)

**Depends on:** A1 (the pins). **Effort:** high (a driver no host test can run; the PM's build and bench check it).

**Files:** Create `MAX/main/audio/max_audio.c`.

**Test first:** none. It is IDF-only (esp_codec_dev, I2S). The build is checked in Verification C and the behaviour on
the bench (Verification D). One commit.

**Interfaces (produces):**
- The definitions of the Pro's `PRO/main/audio/audio_capture.h` (included as `"audio/audio_capture.h"`):
  `audio_capture_init`, `audio_capture_start`, `audio_capture_read`, `audio_capture_stop` and
  `audio_capture_overruns`.
- Not `audio_beep_init` or `audio_beep`: nothing on the Max calls them (M3).

- [ ] **Step 1: Lift the ADC half** of v4's file
  (`git show origin/feat/harness-max-v4:devices/harness-max/firmware/main/audio/max_audio.c`).
  - **Keep:** lines 24-126 (statics, `rx_overrun`, `capture_init_failed`, `audio_capture_init`) and lines 215 to the
    end (`audio_capture_start`, `_read`, `_stop`). That is:
    - the full-duplex pair on `I2S_NUM_0` (TX and RX share BCLK and WS);
    - `dma_frame_num` 160 and `dma_desc_num` 12, with `auto_clear`;
    - the `on_recv_q_ovf` counter;
    - `es8311_codec_new` in `ESP_CODEC_DEV_WORK_MODE_ADC`, with `pa_pin = -1`, `use_mclk = true` and
      `no_dac_ref = true`;
    - `max_i2c_bus()` with `ES8311_CODEC_DEFAULT_ADDR`, never a hand-written address;
    - the retry in `audio_capture_start` (`if (!s_mic && !audio_capture_init()) return false;`).
  - **Drop:**
    - `s_dac`, `s_spk`, `s_chip`, `s_chime_task` and `s_chime_busy`;
    - the chime includes and `semphr.h`;
    - everything from line 127 to line 214;
    - the `s_chip` take and give in `audio_capture_start` and `_stop`. `s_open` stays an `atomic_bool`, since the
      recorder's capture task is the one caller.
  - **Rename:** `MIC_GAIN_DB` becomes `MAX_MIC_GAIN_DB 36.0f`. Its comment says the ES8311's PGA moves in 6 dB steps,
    the Pro records at 37.5, and "not benched yet". The bench writes its date there (Verification D, step 11).
  - **Header comment:** the Max's microphone behind the Pro's `audio_capture.h`. There is no speaker user in M2; M3
    brings the DAC half, v4's lock and the chime.
- [ ] **Step 2: Read the file against v4's,** since no host compile is possible (IDF headers): every line is v4's,
  less the drops above, plus the rename. Commit `Max: the microphone: the ES8311's ADC behind the Pro's audio_capture.h`.

---

### Task G1: The swipe band comes from the screen

**Depends on:** none. **Effort:** medium.

**Files:** Modify `MAX/main/app/max_gesture.h` and `MAX/main/app/max_gesture.c`. Test: `MAX/test/test_max_gesture.c`.

**Interfaces (produces):**
- `max_gesture_state_t` gains `int band_x0, band_x1;`. A swipe counts only when it starts on x `band_x0..band_x1-1`;
  `0, 0` means no swipe. The comment says the caller sets the band from the frame on the glass when it gets `DOWN`.
- `max_gesture_feed` clears the band to `0, 0` when it returns `DOWN`. A caller that sets nothing gets taps only.
- `MAX_CELLS_X0` and `MAX_CELLS_X1` go. The bands live in `max_view.h` (V1).
- The signature of `max_gesture_feed` is unchanged.

- [ ] **Step 1: The test.**
  - `contact()` takes a band (`x0`, `x1`) and sets it after `down()`.
  - M1's tests pass `272, 1744`, and `test_swipe_starts_on_the_cells` keeps its cases with those literals.
  - New, `test_page_band`, with band `160, 1744`:
    - a swipe from x 160 right by 100 is `PREV`;
    - one from x 159 is `NONE`;
    - one from x 1743 left by 100 is `NEXT`;
    - one from x 1744 is `NONE`.
  - New, `test_no_band`, with band `0, 0`: any swipe is `NONE`, and a tap is still `TAP`.
  - New, `test_down_clears_the_band`: a state with band `160, 1744` reads `0, 0` after a new contact's `DOWN`.
- [ ] **Step 2: Run red.** Build with
  `cc <CFLAGS> -I MAX/main/app -I PRO/main/display -o <scratch>/test_max_gesture MAX/test/test_max_gesture.c MAX/main/app/max_gesture.c`,
  then run it. It fails to compile: there is no `band_x0`. Commit `Max: test the swipe band per screen (red)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green** with the same commands. Also compile `max_gesture.c` alone with
  `-Wframe-larger-than=4096 -c`. Commit `Max: the swipe band comes from the screen on the glass`.

---

### Task B1: The heartbeat's talk numbers

**Depends on:** none. **Effort:** medium.

**Files:** Modify `MAX/main/app/max_beat.h` and `MAX/main/app/max_beat.c`. Test: `MAX/test/test_max_beat.c`.

**Interfaces (produces):**
- `max_vitals_t` gains `uint32_t talk, sent, cancel, silent, vfail;`.
- `max_beat_line` appends ` talk=<n> sent=<n> cancel=<n> silent=<n> vfail=<n>` after `ring_drop=<n>`.
- `#define MAX_BEAT_LINE 448`: the caller's buffer. Every number at `UINT32_MAX` fits. The header's "fits in 320"
  becomes `MAX_BEAT_LINE`.

- [ ] **Step 1: The test.**
  - The two exact-line tests end with ` ring_drop=0 talk=3 sent=2 cancel=1 silent=1 vfail=4`.
  - The empty-vitals line ends with ` talk=0 sent=0 cancel=0 silent=0 vfail=0`.
  - The longest-line test sets all five to `UINT32_MAX` and uses `char line[MAX_BEAT_LINE]`.
  - It checks `strstr(line, " vfail=4294967295")` and `strlen(line) < MAX_BEAT_LINE`.
- [ ] **Step 2: Run red.** Build with
  `cc <CFLAGS> -I MAX/main/app -o <scratch>/test_max_beat MAX/test/test_max_beat.c MAX/main/app/max_beat.c`. It does
  not compile. Commit `Max: test the heartbeat's talk numbers (red)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green** with the same command. Commit
  `Max: the heartbeat counts talks, sends, cancels, silences and voice failures`.

---

### Task T1: Talk's rules (`max_talk`)

**Depends on:** none. **Effort:** xhigh (it decides the cross-task races between the touch, render and cable_link
tasks).

**Files:**
- Create: `MAX/main/app/max_talk.h`, `MAX/main/app/max_talk.c`.
- Test: create `MAX/test/test_max_talk.c` (pure) and `MAX/test/test_max_talk_voice.c` (over the real `pro_voice.c`).

**Interfaces (produces), `max_talk.h`:**

```c
// Talk's rules (spec section 5). Pure C11: no lock, no I/O, no ESP-IDF; every time is the caller's now_ms. max_app.c
// calls each under its lock and makes the Pro's voice call a result names after releasing it (app/pro_voice.h).
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include "pod/pod_model.h"   // pod_agent_t, ID_MAX, CABLE_NAME_MAX

#define MAX_TALK_WAVE 40              // bars, one pro_rec_level() sample each
#define MAX_TALK_WAVE_MS 100u         // at most one sample this often, while listening
#define MAX_TALK_SILENCE_MS 10000u    // nothing heard this long after the mic opened: cancelled, nothing sent
#define MAX_TALK_CAP_S 600u           // the clock stops at 10:00 (pro_voice.c's cap sends then)
#define MAX_TALK_NOTICE_MS 3000u
#define MAX_TALK_NOTICE_BYTES 128     // cut on a codepoint; the view ends a longer one with an ellipsis

typedef enum { MAX_TALK_IDLE, MAX_TALK_STARTING, MAX_TALK_LISTENING, MAX_TALK_SENDING } max_talk_phase_t;
// What max_app.c does next, with no lock held.
typedef enum {
    MAX_TALK_DO_NOTHING,
    MAX_TALK_DO_BEGIN,    // pro_voice_begin(t->agent, NULL), then max_talk_begun(t, pro_voice_open(), now)
    MAX_TALK_DO_SEND,     // pro_voice_end(true)
    MAX_TALK_DO_CANCEL,   // pro_voice_end(false)
} max_talk_do_t;
// The voice, read under the Max's lock once a render step: pro_voice_open/_waiting/_start_pending, pro_rec_heard/_level.
typedef struct { bool open, waiting, start_pending, heard; unsigned level; } max_voice_t;

typedef struct {
    max_talk_phase_t phase;                        // Talk is on the glass while not IDLE
    bool begin_pending;                            // between max_talk_start's BEGIN and max_talk_begun
    bool heard;                                    // speech seen while listening: the silence rule is off for this talk
    char agent[ID_MAX], name[CABLE_NAME_MAX], engine[12];   // copied at the start: Talk draws after its agent leaves
    uint32_t mic_ms;                               // LISTENING began (the mic opened)
    uint32_t clock_s;                              // the clock, frozen at the send
    uint8_t wave[MAX_TALK_WAVE]; int wave_head; uint32_t wave_ms;
    char notice[MAX_TALK_NOTICE_BYTES]; uint32_t notice_until; bool notice_on;
    uint32_t talks, sent, cancels, silent, vfail;  // the heartbeat's, from boot (spec section 8)
} max_talk_t;   // zero-initialised: idle

max_talk_do_t max_talk_start(max_talk_t *t, const pod_agent_t *a, bool voice_open, uint32_t now_ms);
void max_talk_begun(max_talk_t *t, bool voice_open, uint32_t now_ms);
max_talk_do_t max_talk_tap(max_talk_t *t, bool on_close, bool start_pending, uint32_t now_ms);
max_talk_do_t max_talk_tick(max_talk_t *t, const max_voice_t *v, uint32_t now_ms);
void max_talk_result(max_talk_t *t, bool voice_was_open, bool ok, const char *text, uint32_t now_ms);
void max_talk_notice(max_talk_t *t, const char *text, uint32_t now_ms);   // pro_app_notice
void max_talk_link_lost(max_talk_t *t);
uint32_t max_talk_clock_s(const max_talk_t *t, uint32_t now_ms);
unsigned max_talk_bar(const max_talk_t *t, int i);                  // 0..4; i 0 = the newest sample
const char *max_talk_notice_now(const max_talk_t *t, uint32_t now_ms);   // NULL when none, or after its 3 s
```

**The rules** (spec section 5). These are the tests' cases.
- **`max_talk_start`:**
  - Not IDLE, or `begin_pending`: `NOTHING`.
  - `voice_open` (a voice is still open from the last talk): the notice `Still sending the last message`, `vfail++`,
    `NOTHING`. Talk does not go up.
  - Otherwise:
    - copy the agent's id, name and engine;
    - STARTING, with `begin_pending`;
    - clear `heard`, the wave and the notice;
    - `talks++`;
    - return `BEGIN`.
- **`max_talk_begun`:** clears `begin_pending`. If STARTING and `!voice_open` (the start was refused): IDLE, the notice
  `Can't talk right now`, `vfail++`. In any other phase it changes nothing else.
- **`max_talk_tap`:**
  - STARTING or LISTENING:
    - `on_close` or `start_pending`: IDLE, `cancels++`, `CANCEL`;
    - otherwise: SENDING, `clock_s` = `max_talk_clock_s(t, now)`, `sent++`, `SEND`.
  - SENDING: `on_close` gives IDLE, `cancels++`, `CANCEL`; any other tap gives `NOTHING`.
  - `begin_pending` or IDLE: `NOTHING`.
- **`max_talk_tick`,** in this order:
  1. IDLE: `v->open && !begin_pending` is an orphan, so return `CANCEL` (no counter). Otherwise `NOTHING`.
  2. Not IDLE, `!v->open` and `!begin_pending`: IDLE, `NOTHING`. Nobody else adds a word: `pro_voice_tick`'s notice or
     the result already said why.
  3. STARTING with `v->open && !v->waiting && !v->start_pending`: LISTENING, with `mic_ms = wave_ms = now`.
  4. LISTENING with `v->waiting` (the 600 s cap sent): SENDING, `clock_s` frozen, `sent++`.
  5. LISTENING: `v->heard` sets `heard`. With `!heard` and `now - mic_ms >= MAX_TALK_SILENCE_MS`: IDLE, `silent++`,
     `CANCEL`, no notice.
  6. LISTENING with `now - wave_ms >= MAX_TALK_WAVE_MS`: push `min(v->level, 4)` and set `wave_ms = now`. At most one
     sample a step.
- **`max_talk_result`:**
  - `!voice_was_open` (nobody waits for it): dropped, nothing changes.
  - Otherwise IDLE (`begin_pending` untouched).
  - When `!ok`, the notice is `text` if non-empty, else `Voice failed`, and `vfail++`.
- **`max_talk_notice`:** copies `text`, cut on a codepoint below `MAX_TALK_NOTICE_BYTES`. It shows until
  `now + MAX_TALK_NOTICE_MS` and counts `vfail++`. One static `show()` sets the notice for every caller; each caller
  counts `vfail` once.
- **`max_talk_link_lost`:**
  - IDLE and the notice off;
  - `begin_pending` and the counters are kept (a begin in flight still clears its own flag).
- **The views of the state:**
  - `max_talk_clock_s` is `min(MAX_TALK_CAP_S, (now - mic_ms) / 1000)` while LISTENING, `clock_s` while SENDING, and 0
    otherwise.
  - `max_talk_bar(t, i)` is the i-th newest sample while LISTENING, and 0 otherwise (a flat wave).
  - `max_talk_notice_now` uses `(int32_t)(now - notice_until) < 0`.
- Every time comparison is a uint32 difference, safe across the wrap.

- [ ] **Step 1: The pure test,** `test_max_talk.c` (`CHECK` as the other Max tests). One function per bullet in "The
  rules", with these exact values:
  - start: `BEGIN`, STARTING, `talks == 1`, name and engine copied.
  - start with `voice_open`: `NOTHING`, IDLE, notice `Still sending the last message`, `vfail == 1`, `talks == 0`.
  - A tick with `begin_pending` and a closed voice stays STARTING.
  - `begun(false)`: IDLE, `Can't talk right now`, `vfail == 1`.
  - `begun(true)`, then a tick with `start_pending`: STARTING. A tick without it: LISTENING with `mic_ms == now`.
  - Silence:
    - `NOTHING` at `mic + 9999`; `CANCEL`, `silent == 1`, no notice at `mic + 10000`;
    - with `heard` at `mic + 5000`, there is no cancel at `mic + 20000`;
    - `heard` seen while STARTING does not count.
  - Send:
    - a tap at `mic + 7400` gives `SEND`, `sent == 1`, and `max_talk_clock_s` is 7 then and still 7 at `mic + 20000`;
    - a tap while `start_pending` gives `CANCEL`, `cancels == 1`;
    - ✕ while SENDING gives `CANCEL`, and another tap while SENDING gives `NOTHING`.
  - Cap: a tick with `waiting` while LISTENING gives SENDING, `sent == 1`.
  - Result:
    - `ok`: IDLE with no notice;
    - `!ok` with `Agent is busy`: that notice;
    - `!ok` with `""` or NULL: `Voice failed`;
    - `voice_was_open == false`: nothing changes.
  - Notice: `max_talk_notice("The microphone did not start.")` gives `vfail == 1`. The next tick with a closed voice
    gives IDLE. The notice shows at `+2999` and is NULL at `+3000`.
  - Orphan: IDLE with an open voice gives `CANCEL`, and `NOTHING` while `begin_pending`.
  - Link lost: LISTENING goes IDLE, the counters are unchanged, and the next tick gives `NOTHING`.
  - Wave:
    - ticks at `+100`, `+150`, `+200` with levels 1, 2, 3 give `bar(0) == 3`, `bar(1) == 1` and `bar(2) == 0`;
    - a level of 9 is stored as 4;
    - bars read 0 in SENDING.
  - Clock: 61 at `mic + 61000`, 600 at `mic + 700000`.
  - Wrap: with `mic_ms = 0xFFFFF000`, the silence cancels at `mic + 10000`. A notice set at `0xFFFFFF00` shows until
    `+3000` across the wrap.
  - A 300-byte Vietnamese notice is kept as at most 127 bytes and ends on a codepoint.
- [ ] **Step 2: The replay test,** `test_max_talk_voice.c`. It runs the rules over the real `PRO/main/audio/pro_voice.c`,
  built with `-DPRO_VOICE_TEST_HOOK`, as `PRO/test/test_pro_voice_gate.py` does.
  - **Fakes:**
    - the clock: `esp_timer_get_time` and `esp_random`;
    - `last_words_phase`, `config_load_voicelang` (`"vi"`), `audio_capture_init` and `pro_cable_connected`;
    - the recorder, `pro_rec_init/start/stop/abort/cancel/active/recording/mic_tried/heard/level`, over flags the test
      flips (`refuse`, `mic_tried`, `recording`, `active`, `heard`, `level`). It counts starts, stops, aborts and
      cancels with their upload ids.
  - **The lock:**
    - A depth counter stands for the Max's lock.
    - `pro_rec_start`, `_stop`, `_abort`, `_cancel`, `_active`, `_recording`, `pro_cable_connected` and the test's
      `pro_app_notice` each `CHECK(depth == 0)`.
    - `pro_rec_mic_tried`, `_heard` and `_level` are read under the lock by design and do not check.
  - **The replay** is static functions that copy W1's order exactly:
    - `page_tap(agent)`: lock, `max_talk_start(&t, a, pro_voice_open(), now)`, unlock; on `BEGIN` call
      `pro_voice_begin`, then lock, `max_talk_begun(&t, pro_voice_open(), now)`, unlock.
    - `talk_tap(close)`: lock, `max_talk_tap(&t, close, pro_voice_start_pending(), now)`, unlock, then
      `pro_voice_end`.
    - `step()`: `pro_voice_tick(now)`, lock, read `max_voice_t` and `max_talk_tick`, unlock, then `pro_voice_end(false)`
      on `CANCEL`.
    - `result(ok, text)`: `open = pro_voice_open()`, `pro_voice_close()` if open, lock, `max_talk_result`, unlock.
    - `pro_app_notice(text)`: lock, `max_talk_notice`, unlock.
    - `link_lost()`: `pro_voice_link_lost()`, lock, `max_talk_link_lost`, unlock.
  - **`pro_voice_test_step(n)`** runs `step()` when the test asks, so a render step lands at each of the begin's five
    steps.
  - **The cases:**
    1. A step at each of steps 1-5, and one between the begin's return and `begun`. Talk stays STARTING and no
       `pro_rec_cancel` is made. Once `mic_tried` is set, the next step gives LISTENING.
    2. `refuse`: `Can't talk right now`, and the voice is closed.
    3. A send waiting, then a page tap: `Still sending the last message`. `pro_rec_start` was called once in all.
    4. A send, then an OK result: `pro_rec_stop` once, SENDING, then IDLE with the voice closed. A new talk begins.
    5. A send, then an error with `Agent is busy`: that notice.
    6. Silence: steps to `+10000` give one `pro_rec_cancel` with the begin's upload id, and `pro_rec_stop` is never
       called.
    7. A tap before the mic opened: one `pro_rec_cancel`, and Talk is gone.
    8. Recording for 600 s of steps: `pro_voice_tick` stops the recorder, Talk is SENDING, `sent == 1`.
    9. No reply in 65 s: the notice `No response yet. Check Harness on your computer.`, Talk gone, `vfail == 1`.
    10. The mic never opened in 5 s: `The microphone did not start.`
    11. `active` false after the mic was tried: `Recording stopped. Please try again.`
    12. The link is lost while listening: `pro_rec_abort(true)`, then IDLE with no cancel.
    13. ✕, then a late result: dropped, with no notice.
    14. A `pro_voice_begin` made with Talk idle: the next step ends it with one `pro_rec_cancel`.
- [ ] **Step 3: Run red:**
  - `cc <CFLAGS> <MAXDEFS> -I MAX/main/app -I PRO/main -I PRO/main/pod -o <scratch>/test_max_talk MAX/test/test_max_talk.c MAX/main/app/max_talk.c`
  - `cc <CFLAGS> <MAXDEFS> -DPRO_VOICE_TEST_HOOK -I MAX/main/app -I PRO/main -I PRO/main/app -I PRO/main/display -I PRO/main/pod -I PRO/test/host_esp -o <scratch>/test_max_talk_voice MAX/test/test_max_talk_voice.c MAX/main/app/max_talk.c PRO/main/audio/pro_voice.c -lpthread`

  Both fail: there is no `max_talk.c`. Commit `Max: test Talk's rules, alone and over the Pro's pro_voice.c (red)`.
- [ ] **Step 4: Implement** `max_talk.h` and `max_talk.c`.
- [ ] **Step 5: Run green:** both builds and both binaries. Also compile `max_talk.c` alone with
  `-Wframe-larger-than=4096 -c`. Commit `Max: Talk's rules: start, mic open, silence, send, cancel, reply, orphans`.

---

### Task D1: The feed: the page, the frozen order, next, Back and who can talk

**Depends on:** T1 (`max_talk_t`, `max_talk_link_lost`). **Effort:** high.

**Files:** Modify `MAX/main/app/max_feed.h` and `MAX/main/app/max_feed.c`. Test: `MAX/test/test_max_feed.c`.

**Interfaces (produces), `max_feed.h`:**

```c
#include "max_talk.h"
typedef enum { MAX_SCREEN_UNLINKED, MAX_SCREEN_EMPTY, MAX_SCREEN_OVERVIEW, MAX_SCREEN_AGENT, MAX_SCREEN_TALK } max_screen_kind_t;
// max_screen_t gains:
//   const char *why;          // AGENT: why its agent cannot talk (max_feed_why_not_talk), NULL when it can
//   const max_talk_t *talk;   // AGENT: the notice; TALK: the whole frame (its agent may have left the list)
// AGENT: cell[0]/cell_state[0] is the agent shown, cell[1]/cell_state[1] the next one (cells == 1: it is alone);
// app_id and app_name as the Overview's (the Back column's icon).
// max_feed_t gains:
//   max_talk_t talk;                                    // Talk is up while talk.phase != MAX_TALK_IDLE
//   bool page_open;                                     // an agent's page (or Talk over it) is up
//   char page_agent[ID_MAX];
//   char frozen[POD_AGENTS_MAX][ID_MAX]; uint8_t frozen_n;   // the Overview's order when the page opened

bool max_feed_open(max_feed_t *f, const char *id);        // a listed agent's page; false (no change) otherwise or during Talk
void max_feed_back(max_feed_t *f);                         // the Overview on the page holding page_agent; frozen dropped
const char *max_feed_step(max_feed_t *f, int dir);         // +1 next (finger left), -1 previous, wrapping; the new id,
                                                           // NULL with one agent, no page or Talk up
bool max_feed_goto(max_feed_t *f, const char *id);         // the next column's tap: to the drawn agent if it is still
                                                           // on the walked list; false (no change) otherwise
const char *max_feed_why_not_talk(const max_feed_t *f, const pod_agent_t *a);   // a literal, or NULL
```

**Rules:**
- **The walked list:**
  - `frozen[]` minus the agents no longer listed, then the agents listed since, in need order (`max_feed_list`);
  - it is built as `const char *` into `frozen` and the model, never as copies, to stay under the 4096-byte stack
    guard;
  - `max_feed_step`, `max_feed_goto` and the next agent on the screen all use it.
- **`max_feed_screen`, first match wins:**
  1. `!m->linked`: UNLINKED.
  2. `talk.phase != IDLE`: TALK.
  3. `page_open` with `page_agent` listed: AGENT, with `why` from `max_feed_why_not_talk`.
  4. `page_open` with `page_agent` not listed: the page closes (`page_open` false, frozen dropped), then the Overview's
     rule as in M1, at the current page, clamped.
  5. M1's EMPTY or OVERVIEW.
- **`max_feed_back`:** turns to `index / MAX_PER_PAGE` of `page_agent` in `max_feed_list`, or keeps the page when it
  is gone.
- **`max_feed_link(f, false)`:** also closes the page, drops `frozen` and calls `max_talk_link_lost(&f->talk)`.
- **`max_feed_why_not_talk`,** the Pro's `block_reason` order (`PRO/main/app/pro_app.c:731-761`, without the update
  and machine reasons):
  1. `!m->linked`: `Not connected`.
  2. `!(a->caps & POD_CAP_V)`: `pod_host_see_it(a->host)`.
  3. `a->engine` is `terminal`: `Choose an agent pane.`
  4. `m->needs_on ? pod_model_asks(m, a) != NULL : the agent is in f->quest`: `Answer its question first.`
  5. Otherwise NULL.

- [ ] **Step 1: The tests,** in `test_max_feed.c`, built on its own fixture helpers. One function per line:
  - **Open:** a listed agent gives AGENT, with `cell[0]` that agent and `cell[1]` the next in need order. An unlisted
    id gives `false` and the Overview.
  - **Frozen order:**
    - the list by need is A (needs), B (working), C (done), and B's page is open;
    - A's question closes and A finishes;
    - `step(+1)` still walks B → C → A → B, and `step(-1)` walks back.
  - **Arriving:** D, listed after the page opened, is walked after the frozen ones.
  - **Leaving:**
    - C leaves (an `agents.end` without it), and `step` skips it;
    - `page_agent` leaves with Talk idle: the Overview, and a later `max_feed_open` freezes again from the need
      order;
    - it leaves while LISTENING: TALK until the talk ends, then the Overview.
  - **Goto:** the drawn next agent still listed moves the page and returns `true`. One that left returns `false`, and
    nothing changes.
  - **One agent:** `step` returns NULL and `cells == 1`.
  - **Back:** an agent fifth by need gives Overview page 1 (0-based), ordered by need again.
  - **Link:**
    - down gives UNLINKED;
    - up with agents gives the Overview, not the page;
    - `talk.talks` is kept and the phase is IDLE.
  - **`why`,** each reason in order:
    - unlinked;
    - a row whose app grants no voice, with host `codex`: the same pointer `pod_host_see_it("codex")` returns;
    - engine `terminal`;
    - needs on with `pod_model_asks`;
    - needs off with an open question (`max_feed_question`);
    - no voice and asking at once: `See it in ...` (the first match);
    - a plain Claude agent: NULL.

    The AGENT screen's `why` equals it.
  - **Talk:** after `max_talk_start` on `f->talk`, the screen is TALK and `talk == &f->talk`.
- [ ] **Step 2: Run red.** Build with
  `cc <CFLAGS> <MAXDEFS> -I MAX/main/app -I PRO/main -I PRO/main/pod -o <scratch>/test_max_feed MAX/test/test_max_feed.c MAX/main/app/max_feed.c MAX/main/app/max_talk.c PRO/main/pod/pod_model.c PRO/main/pod/needs.c`.
  It does not compile. Commit `Max: test the agent page, its frozen order, next and Back (red)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green** with the same build and its binary. Also compile `max_feed.c` alone with
  `-Wframe-larger-than=4096 -c`. Commit `Max: the agent page in the feed: frozen order, next, Back, who can talk`.

---

### Task V1: The view: hits with kinds, and the agent page

**Depends on:** D1 (the AGENT screen), F1 (the faces), T1 (`max_talk_notice_now`). **Effort:** high.

**Files:** Modify `MAX/main/app/max_view.h` and `MAX/main/app/max_view.c`. Test: `MAX/test/test_max_view.c`.

**Interfaces (produces), `max_view.h`:**

```c
typedef enum { MAX_HIT_CELL, MAX_HIT_BACK, MAX_HIT_PAGE, MAX_HIT_NEXT, MAX_HIT_CLOSE, MAX_HIT_SEND } max_hit_kind_t;
#define MAX_VIEW_HITS 4                        // the page has three zones, Talk two, the Overview three cells
typedef struct { max_hit_kind_t kind; int16_t x, y, w, h; char agent[ID_MAX]; } max_hit_t;   // agent: as drawn
typedef struct { max_hit_t hit[MAX_VIEW_HITS]; int n; int16_t band_x0, band_x1; } max_hits_t;   // band: max_gesture's
#define MAX_BAND_CELLS_X0 272                  // the Overview (and Not connected, No agents yet): the cells
#define MAX_BAND_CELLS_X1 1744
#define MAX_BAND_PAGE_X0 160                   // an agent's page: right of Back, left of the next column
#define MAX_BAND_PAGE_X1 1744
const max_hit_t *max_view_hit(const max_hits_t *hits, int x, int y);   // the first hit holding (x, y), or NULL
```

The return type of `max_view_hit` changes (it returned `const char *`). M1's view tests move to `->agent`. `max_app.c`
follows in W1.

**The page** (spec section 4; the tokens of Global Constraints):
- **Back column:**
  - a `<` chevron, 7 px ink strokes through (94, 158), (64, 190), (94, 222), with round caps and joins;
  - the shown app's 104 px icon (`max_app_icon`) with its top-left at (28, 268), or `harness_tile(s, 28, 268, 104,
    &mx_bd_44)` when `app_id` is `""`;
  - nothing for an app with no baked icon.
- **The rail:** (160, 0, 1584, 8) in the state's colour.
- **The pet:** the state's scene (M1's `scene_of`), at zoom8 16.
  - It starts from side 150 and steps down while `pod_pet_ink_h` > 300, centred on x 340 with its feet on y 380.
  - With no pet, M1's 72 px logo or the default mark.
  - Factor M1's sizing and placement into one helper that the cells, the page, the next column and Talk all use; M1's
    goldens must not change.
- **Working:**
  - the name: `mx_sb_52` ink at (560, 44), width 860;
  - the spinner word: `mx_sb_64` lavender at (560, 128), width 860. It is `a->verb`, else `Working`, capitalised as
    M1's `working_text`;
  - the activity: `mx_rg_36` words at (560, 216), width 860, one line;
  - the steps: `✓ <step>` in `mx_rg_30` rest at y 284 from x 560.
    - Take up to the three newest (`steps[0]` is the newest), drawn oldest first with 36 px between them.
    - Drop the oldest while the row passes x 1710.
    - One step alone is cut to width 1150.
    - Draw nothing when `step_count` is 0.
  - the clock: `pod_fmt_elapsed(pod_agent_secs(a, now))` in `mx_sb_112` ink, right edge at x 1720, top y 120.
    - It is tabular: each digit is centred in a cell as wide as the face's widest digit; other characters keep their
      own width.
    - Two helpers serve the working clock and Talk's: `tabular_width(font, text)` and
      `tabular_draw(s, x, y, font, colour, text)`.
- **Settled:**
  - the name in `mx_sb_52` ink at (560, 40);
  - M1's chip 28 px after it, vertically centred on the name's line
    (`y = 40 + (mx_sb_52.height - 60) / 2`). The name's width is cut so the chip ends by x 1720. Factor M1's chip into
    `chip_at(s, x, y, text, state, max_w)` returning its width, used by the cells too;
  - the text in `mx_rg_36` words at y 140, rows 48 px apart, at most 4 rows, width 1150:
    - NEEDS: `pod_model_asks`;
    - DONE and FAILED: the recap's lines;
    - RESTING and OFFLINE: the recap's lines if any, else nothing.
  - Each recap line starts a new row (`pod_wrap` with the rows left), and the 4th row takes the rest of its line.
- **The hint row** at (560, 384), first match:
  1. `max_talk_notice_now(screen->talk, now)`: the notice in `mx_sb_32` ink, width 1150.
  2. `screen->why`: the reason in `mx_sb_32` dim, width 1150, with no glyph.
  3. Otherwise, the mic glyph and `Tap to talk`.
     - The glyph is dim, 30 x 36, at x 560, vertically centred on the text's line. It is a 12 x 20 capsule
       (`ht_pro_rect_aa`, radius 6) at (+9, +2), a 3 px lower half-arc of radius 11 centred (+15, +17) (`pod_arc`),
       and a 3 x 6 stand at (+14, +28).
     - The text is `mx_sb_32` dim at x 604, width 1106.
- **The next column:**
  - always a 2 px line (1744, 0, 2, 480) in line colour;
  - with a next agent (`cells == 2`):
    - the rail (1744, 0, 176, 8) in its state's colour;
    - its pet in its state's scene, from side 56 down to 112 px of ink, centred on x 1832 with its feet on y 250;
    - its name in `mx_sb_28` rest, centred in x 1756..1908 at y 272;
    - a `>` chevron, 6 px rest strokes through (1822, 346), (1844, 370), (1822, 394).
  - With one agent, nothing more.
- **Strokes** (the canvas has no lines): each segment is a quad of two `pod_tri_inner` triangles, with round caps as
  `ht_pro_rect_aa` discs of the stroke's width. One static `stroke(s, x0, y0, x1, y1, w, colour)` serves the chevrons
  and the ✕ (V2).
- **The hits:**
  - BACK (0, 0, 160, 480);
  - PAGE (160, 0, 1584, 480);
  - NEXT (1746, 0, 174, 480), only with a next agent; its `agent` is the next one;
  - BACK and PAGE carry the shown agent;
  - band `MAX_BAND_PAGE_X0..X1`. The Overview, Not connected and No agents yet get `MAX_BAND_CELLS_X0..X1` and CELL
    hits.
- **The next redraw:**
  - M1's rules for the pets, the working clock (`pod_agent_timer_ms`) and the chip's age;
  - the notice's end;
  - nothing else moves.

- [ ] **Step 1: The tests,** with M1's helpers (`text_run`, `find_rect`, ...) on screens built by hand:
  - **M1's hit checks** read `max_view_hit(...)->agent` and `kind == MAX_HIT_CELL`. The Overview's band is
    272..1744.
  - **`test_page_working`,** for an agent with verb `editing`, activity `session.ts` and steps `Read session.ts`,
    `Ran 14 tests`, `Edited token.ts`, at 222 s:
    - the rail, name, `Editing`, activity and three step runs, in that order, 36 px apart, at the positions above;
    - the clock's runs end at x 1720, and `3:42` and `3:11` span the same width;
    - the glyph and `Tap to talk` at x 604;
    - the chevron, the Orca icon at (28, 268), the line, the next rail, pet, name and chevron;
    - the hits BACK, PAGE and NEXT with their agents, and the band 160..1744.
  - **`test_page_working_no_verb_no_steps`:** `Working`, and no step run.
  - **`test_page_steps_fit`:**
    - three 60-byte steps that do not fit together: the oldest is dropped;
    - one 159-byte step: cut, with its run ending by x 1710.
  - **`test_page_done`:**
    - the chip `Done · 2m ago` 28 px after the name, centred on its line;
    - the recap rows at y 140 + 48k, at most 4, within 560..1710;
    - no clock.
  - **`test_page_needs`:** the chip `Needs you`, the question's rows, and `Answer its question first.` dim with no
    glyph.
  - **`test_page_resting`:** with a recap, its rows; without one, no text run between y 140 and 384.
  - **`test_hint_row`:**
    - `Tap to talk`;
    - the reason when `why` is set;
    - a notice over a reason, in ink, until `+2999`, and the reason again at `+3000`.
  - **`test_page_one_agent`:** only the line in x ≥ 1744, and no NEXT hit.
  - **`test_page_back_tiles`:** `app_id ""` gives the Harness tile, and an unknown app gives no image run.
  - **`test_page_long_texts`** (Review Focus 4): each run stays inside its box (`x + w` within the box), with the
    inputs listed there.
  - **`test_page_run_budget`** (Review Focus 5): an asking Claude page (bubble), three steps, a chip, a reason and an
    asking next pet keep `s.count < HT_RUNS`.
  - **`test_page_redraw`:** a working page asks for the next second, and a notice for its end.
- [ ] **Step 2: Run red.**
  - Bake both fonts into `<scratch>`.
  - Build with
    `cc <CFLAGS> <MAXDEFS> -I MAX/main/app -I PRO/main/display -I PRO/main -I PRO/main/pod -o <scratch>/test_max_view MAX/test/test_max_view.c MAX/main/app/max_view.c MAX/main/app/max_talk.c MAX/main/app/max_app_icons.c <scratch>/max_fonts.c <scratch>/pro_fonts.c PRO/main/display/terminal.c PRO/main/display/pro_canvas.c PRO/main/pod/pod_draw.c PRO/main/pod/pod_pet.c PRO/main/pod/pets.c PRO/main/pod/pets_ask.c PRO/main/pod/pets_codex.c PRO/main/pod/engine_logos.c PRO/main/pod/pod_shared.c PRO/main/pod/pod_time.c PRO/main/pod/pod_model.c PRO/main/pod/needs.c`.
  - It does not compile.

  Commit `Max: test the agent page and the hits' kinds (red)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green** with the same commands. Also compile `max_view.c` alone with `-Wframe-larger-than=4096 -c`.
  Commit `Max: the agent page: Back, the pet, working and settled, the hint row, the next agent`.

---

### Task V2: The view: Talk

**Depends on:** V1 (the same files; `stroke`, `tabular_draw`, the pet helper). **Effort:** high.

**Files:** Modify `MAX/main/app/max_view.c`. Test: `MAX/test/test_max_view.c`.

**Talk** (spec section 5), drawn from `screen->talk`. It uses `t->name` and `t->engine`, never the list.
- **The rail:** (0, 0, 1920, 8) voice green.
- **The pet:** `POD_SCENE_LISTEN` (`POD_SCENE_SEND` while SENDING), from side 150 down to 300 px, centred on x 196 with
  its feet on y 400.
- **The name:** `mx_sb_44` ink at (420, 36), width 900 (v5).
- **The box:**
  - at (420, 176), 1350 x 272, radius 28;
  - drawn as a `#0E4A1C` rect, then a `#061A0B` rect inset by 2 px, as M1's chip border.
- **In the box:**
  - a 20 px voice-green disc at (460, 226) and `Listening` (`Sending` while SENDING) in `mx_sb_36` voice green at
    (496, 214);
  - the clock, `M:SS` of `max_talk_clock_s` (`pod_fmt_elapsed`), in `mx_sb_80` ink at (460, 290), tabular;
  - the wave:
    - bar k (0..39) at x `760 + k * 35 / 2`, 12 px wide;
    - its height is `16 + max_talk_bar(t, 39 - k) * 46`, centred on y 322, voice green, radius 3;
    - the newest sample is on the right;
  - `Tap to send` in `mx_sb_34` voice green at (1500, 290), except while SENDING.
- **The ✕:**
  - a 96 px disc at (1800, 24): `#3D3F47`, then `#1C1E26` inset by 2 px;
  - two 4 px ink strokes with round caps, (1838, 62)-(1858, 82) and (1858, 62)-(1838, 82).
- **STARTING** draws as LISTENING (the clock 0:00, a flat wave).
- **The hits,** in this order: CLOSE (1784, 0, 136, 144), then SEND (0, 0, 1920, 480), both with `t->agent`. The band
  is `0, 0`.
- **The next redraw:** at most 100 ms while STARTING or LISTENING. While SENDING, only the pet's.

- [ ] **Step 1: The tests:**
  - **`test_talk_listening`,** at clock 7 s with levels 0..4 pushed:
    - every element at the positions above;
    - bar k's rect is `(760 + k*35/2, 322 - h/2, 12, h)` with `h = 16 + 46*level`;
    - CLOSE wins at (1850, 50), and SEND is at (900, 300);
    - the band is `0, 0`, and the next redraw is ≤ 100.
  - **`test_talk_sending`:**
    - `Sending`, the SEND scene;
    - the clock as frozen;
    - all 40 bars 16 px high;
    - no `Tap to send` run;
    - a next redraw > 100 (only the pet's frames).
  - **`test_talk_starting`:** `Listening`, `0:00`, flat.
  - **`test_talk_agent_gone`:** the screen holds no cell, and Talk draws the copied name.
  - **`test_talk_cap_clock`:** `10:00`.
  - **`test_talk_run_budget`** (Review Focus 5): 40 bars at level 4, a Codex pet and `10:00` keep
    `s.count < HT_RUNS`.
- [ ] **Step 2: Run red** with V1's build commands. Talk draws nothing yet. Commit `Max: test the Talk frame (red)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green** with the same commands, plus the stack-guard compile. Commit
  `Max: the Talk frame: Listening, the clock, the wave, Tap to send, Sending, the ✕`.

---

### Task W1: The voice wiring and the build (`max_app.c`, `app_main.c`, CMake)

**Depends on:**
- A1: `app_main.c`;
- A2: `max_audio.c` in SRCS;
- B1: `MAX_BEAT_LINE` and the vitals;
- D1: the feed;
- G1: the band;
- T1: `max_talk`;
- V2: the final `max_view_hit` and hits.

**Effort:** xhigh (three tasks and the recorder meet here; the lock order).

**Files:**
- Modify: `MAX/main/app/max_app.c`, `MAX/main/app_main.c`, `MAX/main/CMakeLists.txt`, `MAX/main/idf_component.yml`.

**Test first:** none host-side. `max_app.c` is IDF-only glue. Its order is T1's replay. Its build and behaviour are the
PM's (Verification C and D). One commit, since the image links only with every part in.

**Interfaces (consumes):** everything above. **The order** (the replay in `test_max_talk_voice.c` copies it):
- **The build:**
  - SRCS gains `${PRO_MAIN}/audio/pro_voice.c`, `${PRO_MAIN}/audio/pro_recorder.c`,
    `${PRO_MAIN}/audio/voice_buffer.c`, `${PRO_MAIN}/sys/ram_telemetry.c`, `"audio/max_audio.c"` and
    `"app/max_talk.c"`.
  - REQUIRES gains `esp_driver_i2s`. esp_codec_dev takes it privately, so `driver/i2s_std.h` does not resolve without
    it.
  - `INCLUDE_DIRS` is unchanged: `"audio/audio_capture.h"` resolves through `${PRO_MAIN}`, and `pins_max.h` and
    `max_i2c.h` through `board`.
  - `idf_component.yml` gains `espressif/esp_codec_dev: "1.6.2"`, exact, as the file's rule says. It is the version
    the Pro's lock holds.
- **`max_app.c`:**
  - delete M1's `bool pro_voice_open(void) { return false; }` (the Pro's is linked now);
  - `TOUCH_STACK` goes, and the touch task uses `STACK_TOUCH` from `task_stacks.h`;
  - include `app/pro_app.h`, `audio/pro_recorder.h` and `max_talk.h`;
  - the header comment names Talk and the lock rule of Global Constraints.
- **`pro_app_notice(text)`:** lock, `max_talk_notice(&s_feed.talk, text, now)`, unlock, redraw.
- **`pro_app_voice_result(kind, text)`:**
  - `const bool open = pro_voice_open(); if (open) pro_voice_close();`
  - then lock, `max_talk_result(&s_feed.talk, open, kind == PRO_VOICE_OK, text, now)`, unlock, redraw.
- **`pro_app_link(up, ...)`:** `if (!up) pro_voice_link_lost();` before the lock, then M1's body.
- **The render step:**
  - `pro_voice_tick(now)` comes before the lock;
  - under the lock, after `pod_model_clock`:
    - read `max_voice_t v = { pro_voice_open(), pro_voice_waiting(), pro_voice_start_pending(), pro_rec_heard(),
      pro_rec_level() }` once;
    - `const max_talk_do_t todo = max_talk_tick(&s_feed.talk, &v, now);`
    - then M1's library check, `max_feed_screen` and `max_view`;
  - after the unlock: `if (todo == MAX_TALK_DO_CANCEL) pro_voice_end(false);`
  - the heartbeat copies the talk's `talks`, `sent`, `cancels`, `silent` and `vfail` under the lock into
    `max_vitals_t`'s `talk`, `sent`, `cancel`, `silent` and `vfail`;
  - `char line[MAX_BEAT_LINE]`.
- **The touch task:**
  - `DOWN`: under the lock, copy the hit under the finger (`kind`, `agent`; none when NULL), then set
    `contact.band_x0/x1` from `s_hits`.
  - `TAP`, by the kind taken at `DOWN`:
    - **CELL:** lock, `max_feed_open(&s_feed, id)`, unlock, redraw. Then `pro_cable_send_open(id, NULL, false)`, sent
      whatever the open returned, as M1. It logs `open sent` or `open not sent (link busy)`.
    - **BACK:** lock, `max_feed_back`, unlock, redraw.
    - **PAGE:**
      - under the lock: `a = pod_model_find(...)`; if `!a` or `max_feed_why_not_talk(&s_feed, a)`, unlock and stop;
      - else `todo = max_talk_start(&s_feed.talk, a, pro_voice_open(), now)`, unlock, redraw;
      - on `BEGIN`: `pro_voice_begin(id, NULL)`, then lock, `max_talk_begun(&s_feed.talk, pro_voice_open(), now_ms())`,
        unlock, redraw;
      - after the first begin, once: `stack touch=%u render=%u`. It moves here from M1's first open, since the begin is
        the touch task's deepest call.
    - **NEXT:** lock, `max_feed_goto(&s_feed, id)`, unlock. If it moved: redraw, then
      `pro_cable_send_open(id, NULL, true)`, logging `swipe sent` or `swipe not sent (link busy)`.
    - **CLOSE, SEND:** lock, `todo = max_talk_tap(&s_feed.talk, kind == MAX_HIT_CLOSE, pro_voice_start_pending(), now)`,
      unlock, redraw. `SEND` gives `pro_voice_end(true)`, `CANCEL` gives `pro_voice_end(false)`.
  - `NEXT`/`PREV` gesture: under the lock, a page open with Talk idle gives `id = max_feed_step(&s_feed, ±1)`, copied
    out. Then the redraw and the swipe's `agent.open` as above. Otherwise M1's `turn_page`.
- **`app_main.c`:** after `pro_cable_start()`, `if (!pro_voice_init()) ESP_LOGE(TAG, "recorder not started");`. A1
  already added the amplifier hold.
- **Logs:** numbers and fixed words only, never an id or words.

- [ ] **Step 1: Implement** as above. Re-read every `lock()`/`unlock()` pair against the Review Focus by-hand list.
- [ ] **Step 2: Host checks that still apply:**
  - `python3 PRO/test/test_tree_isolation.py` passes, since no Pro file changed;
  - `grep -n "pro_voice_\|pro_rec_" MAX/main/app/max_app.c` lists each call. Check each one against the order above.
  - Commit `Max: Talk over the Pro's voice: the page's tap, the render step, the reply, the swipe's open`.

---

### Task R1: The host runner and the 1920 x 480 goldens

**Depends on:**
- F1 (the font test and the faces);
- G1, B1, T1 and D1 (their tests and links);
- V2 (the final view).

**Effort:** high.

**Files:** Modify `MAX/test/run.sh`, `MAX/test/golden.sh`, `MAX/test/max_render.c` and `MAX/test/golden.txt`
(re-recorded: M1's four lines unchanged, five new).

This task owns every `run.sh` and `golden.sh` line.

- [ ] **Step 1: `run.sh`:**
  - the stack guard also covers `max_talk.c` (a `max_talk.o`);
  - `test_max_feed` and `test_max_view` link `max_talk.o`;
  - new, each with a comment: `test_max_talk` (pure) and `test_max_talk_voice`, with T1's compile lines and
    `-DPRO_VOICE_TEST_HOOK`. The second also compiles `PRO/main/audio/pro_voice.c` alone with
    `-Wframe-larger-than=1024` (as the Pro's gate does), since it runs on three tasks;
  - the header comment names Talk.
- [ ] **Step 2: `max_render.c`** takes the screens `unlinked`, `empty`, `page1` and `page2` (M1, the same input), and
  five new ones, all at `now_ms` 1000000 with M1's fixture:
  - **`page-working`:** `auth-refactor`'s page. For this screen only, add the steps `Read session.ts`, `Ran 14 tests`
    and `Edited token.ts`.
  - **`page-done`:** `flaky-e2e`'s page.
  - **`page-needs`:** `fix-login`'s page, showing `Answer its question first.`
  - **`talk-listening`:** from `auth-refactor`'s page:
    - `max_talk_start` and `max_talk_begun(true)` at `now - 7000`;
    - a step at `now - 7000` with the mic open;
    - a step every 100 ms to `now`, at level `(k * 7) % 5` with `heard`.
  - **`talk-sending`:** as `talk-listening`, then a send tap at `now`.
- [ ] **Step 3: `golden.sh`:**
  - link `max_talk.c`;
  - render the nine screens;
  - the header comment names them.
- [ ] **Step 4: Red, then record** (the PM's slot):
  - `bash MAX/test/golden.sh --check` exits 1, naming the five new screens; M1's four match. This is the red.
  - Run `--record`, then open the five PPMs beside v5's `working`, `recap` and `talking` frames.
  - `--check` then prints `golden: 9 screens match`.
  - `git diff -- MAX/test/golden.txt` adds five lines and changes none.
  - `bash MAX/test/run.sh` passes.

  Commit `Max: host runner and goldens for the agent page and Talk`.

---

### Task C1: CI planner: the Pro files M2's builds read

**Depends on:**
- W1 (`main/CMakeLists.txt`, and `max_app.c`'s and `max_audio.c`'s includes);
- R1 (`run.sh`, `golden.sh`).

**Effort:** xhigh. The planner gates every merge, so its change gets two independent security reviews.

**Files:** Modify `scripts/ci-plan.py`, the `"max"` tuple (lines 446-473). Test:
`scripts/tests/test_ci_plan.py` (`test_every_pro_file_the_max_builds_read_selects_max`).

- [ ] **Step 1: Run red:**
  `python3 -m unittest scripts.tests.test_ci_plan.SelectionTests.test_every_pro_file_the_max_builds_read_selects_max`
  from the repo root. It fails on the new reads: `main/audio/pro_voice.c`, `pro_recorder.c`, `voice_buffer.c`, their
  headers, `audio_capture.h`, `main/sys/ram_telemetry.*`, `main/app/pro_app.h`, the headers `pod_glue.h` reaches, and
  the `host_esp` headers the new C test includes. Commit `CI: test that the Pro files Harness Max M2 builds select the
  Max's jobs (red)`.
- [ ] **Step 2: Implement.**
  - Print the reads with a one-off `python3 -c` that imports the test module's `max_build_reads`.
  - Add every new path to the tuple, file by file, in the tuple's sorted order.
  - The comment above the tuple says Talk compiles the Pro's voice files.
- [ ] **Step 3: Run green** with the Step 1 command. When the PM says the Mac is free, also run
  `python3 -m unittest discover -s scripts/tests -p 'test_*.py'`. Commit `CI: Harness Max M2's Pro reads run the Max's
  jobs`.

---

### Task N1: README for M2

**Depends on:** R1 (the test commands, nine screens), W1 (the build and the log lines). **Effort:** medium.

**Files:** Modify `MAX/README.md`. **Test first:** none (docs). One commit.

- [ ] **Step 1: Update the README:**
  - what M2 is, and what it leaves out (the spec's "Out of scope");
  - the new files, one line each: `max_talk`, `audio/max_audio.c`, and the Pro's voice files compiled where they are;
  - host tests: the two talk tests and nine goldens;
  - the boot lines:
    - `mic (ES8311 ADC) ready`, or `microphone unavailable: <why>`;
    - the Pro's `microphone not ready at boot; it is retried on the first recording`;
    - `recorder not started`;
  - the M2 log lines:
    - `swipe sent` and `swipe not sent (link busy)`;
    - the `alive` line's five talk numbers;
    - the stack line, now after the first talk;
    - the recorder's own per-clip line (`rx_overruns=`, `heard=`) and `DMA dropped samples`;
  - a **Bench M2** section, with each Verification D item "not measured yet".
- [ ] **Step 2: Commit** `Max: README for M2: the agent page, Talk, host tests, log lines`.

---

### Task L1: The dependencies lock from the PM's build

**Depends on:** W1, and the PM's first IDF build of a head that holds W1. **Effort:** medium.

**Files:** `MAX/dependencies.lock`, replaced with the PM's file as given. **Test first:** none (build metadata). One
commit.

- [ ] **Step 1:** Copy the file the PM sends over `MAX/dependencies.lock` unchanged. `git diff --stat` shows that file
  alone. Commit `Max: dependencies.lock with esp_codec_dev 1.6.2 (the PM's build)`.

---

## PR 1 Verification

**A. Local, at the final commit** (no device; when the PM says the Mac is free)
- `bash MAX/test/run.sh` passes. It covers:
  - the turn (both ways), touch, beat, feed and view;
  - both talk tests;
  - the board;
  - the font and icon tests.
- `bash MAX/test/golden.sh --check` prints `golden: 9 screens match` (macOS arm64, Pillow 12.1.1).
- `bash PRO/test/run.sh` passes.
- From `PRO/`, `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check` matches, and
  `git diff origin/main -- devices/harness-pro/firmware/test/golden*.txt` is empty.
- `git diff origin/main --stat -- devices/harness-pro` lists only `firmware/scripts/gen_fonts.py`, and its diff is
  inside `MAX_FACES`.
- `python3 PRO/test/test_tree_isolation.py` and `python3 PRO/test/test_fonts.py` pass.
- `python3 -m unittest discover -s scripts/tests -p 'test_*.py'` passes.
- `python3 scripts/local-checks.py --run`, from a clean tree. Paste its output into the PR body.
- **Dial eval tier A** (the branch touches the Pro's `gen_fonts.py`):
  - it runs in PR CI inside `cli-tests`;
  - `scripts/ci-plan.py`'s `"cli"` DEPENDS reads `devices/harness-pro/firmware/`, and vitest runs
    `src/testing/dialAppEval/dialAppEval.spec.ts`, which builds the Pro sim;
  - by hand it runs locally from `cli/` with `npm run eval:dial-apps -- --tier a`, only in a machine turn the PM
    grants (no other eval, e2e or big suite at the same time);
  - no GitHub workflow is needed by hand.

**B. PR CI** (automatic; nothing run by hand)
- `firmware-checks`: the Pro's `test/run.sh`. `pro-firmware-build` and `pro-golden` cover the Pro.
- **The Max:**
  - `max-host-checks`: `bash devices/harness-max/firmware/test/run.sh` on ubuntu-24.04 with clang-18 and Pillow 12.1.1;
  - `max-firmware-build`: `idf.py -B build -DPROJECT_VER=0.0.99-ci build` in `espressif/idf:v5.5.4`, plus the `ota_0`
    fit check (the new faces' flash shows here);
  - `max-golden`: macos-15, `test/golden.sh --check`.

  `scripts/ci-plan.py`'s `"max"` jobs, which C1 keeps selected.
- `cli-tests` (tier A), `cross-read-scan` (`scripts/ci-plan.py` changed), `process-checks` and `ci/required`.
- Mark the PR ready before the final push. C1 gets two independent security reviews. Merge with `make merge-pr`.
- No workflow runs the bench, and none is proposed: it needs Diego's board on the desk.

**C. The PM, before merge** (no flash)
1. **The Pro is unchanged.** In `PRO/`, run `idf.py -B build -DPROJECT_VER=0.0.99-pod build` at `origin/main` and at
   the final head:
   - `build/harness_pro.bin` is the same size;
   - `build/pro_fonts.c` is byte for byte the same (`cmp`).
2. **The Max builds.** In `MAX/`, at the head holding W1, run `idf.py -B build -DPROJECT_VER=0.0.99-dev build`:
   - record the image size and the % of `ota_0`, beside M1's;
   - this first build rewrites `dependencies.lock`, which goes to L1 as it is;
   - a face over budget is cut to its coverage first (spec section 7).

   The numbers go in the PR body.

**D. The PM's bench, on Diego's board, at the final firmware head (spec Done-when 10)**

This needs Diego himself: his board, and his eye on the glass. Each flash needs the PM's go.

*Isolation* (the repo has no bench guide; as M1's Verification D):
- **The daemon:**
  - a dev daemon from `origin/main` at or after M1's PR 1, never Diego's daily daemon;
  - run from that checkout's `cli/` with
    `ADAPTER_DATA_DIR=$T/data HARNESS_AUTH_DIR=$T/auth PORT=28473 HARNESS_DIAL_SERIALS=<the Max's USB serial> node --import tsx cli/src/cli.ts start`;
  - the daily daemon is kept off the Max by one of M1's two ways, which the PM chooses with Diego.
- **No words are sent from the dev daemon** (the PM, 2026-12-08: no development daemon reaches production). Talk is
  transcribed by `/api/voice/stt` on the daemon's backend, production by default, so on the dev daemon a talk is only
  opened, cancelled (✕) or closed by silence; no talk is sent. Sending is part D2, on Diego's daily daemon.
- **Agents:**
  - three or more, made for the bench in a scratch folder, under a test engine login, never Diego's own work sessions;
  - in two of the apps the dev daemon lists (the PM picks them);
  - none of engine `terminal`, each in an app that grants voice;
  - one runs a long turn of short shell steps, so its clock and steps move;
  - one asks a question.
- **The Max** is unplugged before the dev daemon starts.

*Steps:*
1. **Build and flash** `0.0.99-dev`. Record the size and the % of `ota_0`.
2. **Boot,** on the USB-Serial-JTAG console:
   - M1's boot lines, then `mic (ES8311 ADC) ready`;
   - no `microphone not ready at boot`, `microphone unavailable` or `recorder not started`;
   - no `Guru Meditation`, `abort()`, brown-out or second `rst:` over the whole bench.
3. **Done-when 1:**
   - Diego taps the working agent's cell. The device logs `max: open sent` and the agent comes to the front on the
     Mac.
   - The glass shows its page: Back, the rail, the pet, the name, the spinner word, the activity, the last three
     steps, the clock ticking, `Tap to talk` and the next agent.
   - A done agent's cell shows the recap and its chip. The asking agent's shows the question and
     `Answer its question first.`, and a tap on that page does nothing.
4. **Done-when 2:**
   - a left swipe on the page shows the next agent and logs `max: swipe sent`; a right swipe shows the previous one;
   - the order wraps, and a tap on the next column moves as a left swipe does.
   (That a swipe onto another app's agent leaves that app where it is on the Mac is D2's.)
5. **Done-when 3:**
   - Back shows the Overview on the page holding that agent;
   - when the shown agent is closed on the computer, its page goes back to the Overview by itself.
6. **Done-when 4, without sending:**
   - a tap on a working agent's page shows `Listening`, the clock and the wave moving with Diego's voice;
   - ✕ cancels, and nothing reaches the agent.
7. **Done-when 5:** a talk with 10 s of silence closes by itself, with no words on the glass. Nothing reaches the
   agent, and the next `alive` shows `silent=1`.
8. **Ten talks (each spoken into for a few seconds, then ✕), then the counters:**
   - the `alive` line reads `talk=10` and `cancel=` as counted, with `vfail=0`;
   - over the talks, `isr_rx` and `ring_drop` show no growth (spec Done-when 10's words). Record the first and last
     values;
   - each clip's recorder line shows `rx_overruns=0`, and there is no `DMA dropped samples`;
   - there is no brown-out reset.
9. **Unplug in the middle of a talk:** `Not connected`, and nothing reaches the agent. Replugged, the Overview.
10. **The stack line** after the first talk: record `stack touch=` and `render=`.
11. **The mic gain:** the PM decides `MAX_MIC_GAIN_DB` from the ten talks (36 dB unless they show it is wrong) and
    dates it.
12. **The numbers go to an implementer,** in one commit:
    - size, % of `ota_0`, the `alive` lows, `isr_rx`, the stack line and the gain;
    - into the README's Bench M2 and `MAX_MIC_GAIN_DB`'s comment.

**D2. The spoken message, on Diego's daily daemon** (the PM, 2026-12-08): once M1 and M2 are in one CLI release, and
with Diego's OK at that time. A check held for the PM and Diego; the PR may merge before it, and its result is recorded
on the PR afterwards.
1. On Diego's daily daemon, a tap on a test agent's page, a few words, a tap: `Sending`, then the page, and the agent
   receives the words; the next `alive` shows `sent=1`.
2. A swipe onto another app's agent leaves that app where it is on the Mac (Diego's eye).
Until then the words' path is covered by host tests: T1's replay of the talk rules over the real `pro_voice.c` with a
fake recorder and cable.

**What Diego should see:**
- A tap on an agent opens its page: its pet large, what it is doing, its last steps and its clock.
- A tap there says Listening; with the release (D2), his words reach the agent.
- Ten quiet seconds close the mic.
- A swipe moves to the next agent without pulling its app forward, and Back returns to the Overview.

---

# PR 2: Desktop

Branch `feat/harness-max-m2-desktop`, from `origin/main`, in its own worktree.
- **Platforms:** macOS, Linux and Windows. Desktop runs on all three, and nothing here is OS-specific.
- **Design doc:** no change, since the row already exists (spec section 9).

### Task K1: The Voice language row for a Max

**Depends on:** none. **Effort:** medium.

**Files:** Modify `DESK/lib/devices/device_settings.dart`, lines 174-230. Test: `DESK/test/devices_screen_test.dart`,
lines 415-491, plus one new test.

- [ ] **Step 1: The tests.**
  - The test `a Max shows Harness Max and Brightness alone; a new Pro shows Harness Pro` becomes
    `a Max shows Brightness and Voice language; a new Pro shows Harness Pro`.
    - For the Max, `Brightness` and `Voice language` each `findsOneWidget`.
    - `Sound`, `Reverse scrolling`, `Still companion` and `Faces` each `findsNothing`.
    - The Pro's half is unchanged.
  - New: `Voice language: a person picks Deutsch on a Max and the Max is sent de`. It is the Deutsch test at 716-747
    with `DialStatus.fromJson` of a Max (`'board': 'max'`, `'hw': 'harness-max'`), and expects
    `sent.single.$2 == {'voiceLang': 'de'}`.
- [ ] **Step 2: Run red:** `flutter test test/devices_screen_test.dart` from `desktop/`. Both fail: a Max shows no
  Voice language. Commit `Desktop: test the Voice language row for a Harness Max (red)`.
- [ ] **Step 3: Implement.**
  - Drop `if (!device.status.isMax)` before the Voice language `SettingRow`.
  - The comment above Sound becomes `// A Max has no chime until M3.`
- [ ] **Step 4: Run green:** `flutter test test/devices_screen_test.dart`, then `flutter analyze`. Commit
  `Desktop: a Harness Max shows the Voice language setting`.

## PR 2 Verification

- **Local:** `flutter test test/devices_screen_test.dart` and `flutter analyze` from `desktop/` (in K1).
- **PR CI:** `desktop-tests`, `process-checks` and `ci/required`. Merge with `make merge-pr`.
- **The PM, optional, with the bench of PR 1:**
  - a dev Desktop build from this branch, pointed at the bench's dev daemon;
  - the Max's settings show Brightness and Voice language;
  - picking Deutsch makes the next talk's clip go out with `lang de` in the daemon's log. This needs Diego's eye.

## Answered questions (the PM, 2026-12-08)

1. **The bench's speech:** (c). No development daemon reaches production; the spoken message is checked on Diego's
   daily daemon once M1 and M2 are in one CLI release, with his OK then (Verification D2).
2. **`mx_sb_32` bakes A3** (spec decision 11): F1's `MAX_FACES` row for `mx_sb_32` carries `CONSOLE_EXTRA + A3`.
