# Harness Eye M1: the Eye's firmware, implementation plan

> **For agentic workers:** run this plan by docs/joining.md phase 3 (a queue of tasks, each to one implementer in its
> own worktree, red test committed before the code). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the Eye's own ESP-IDF 5.5.4 firmware for the SenseCAP Watcher (ESP32-S3) in `devices/harness-eye/firmware`.
It speaks M2's cable messages on the dial's envelope, captures a JPEG or 1–30 s of sound on a host's ask while on, holds
the PM's three terms in code, and draws the approved screens with the Pro's compositor.

**Architecture:** a pure-C core (`main/core/`: the machine, the wire, the lens check, the 180° turn, the log line, the
boot `off` rule, the router, the wheel filter) and pure scenes (`main/screens/`). Both are compiled and tested on the
host by `test/run.sh`, with goldens by `test/golden.sh`. A thin device layer (`board`, `display`, `camera`, `mic`,
`link`, `store`, `app`) runs the core's actions and is build-checked by `idf.py` in CI. Shared sources are compiled
where they live: the dial's `cable_frame.c`, `hello_pace.c` and `cable_json_guard.c`; the Pro's `terminal.c`,
`pro_canvas.c`, `pod_draw.c`, `pro_frame.c` and `gen_fonts.py`.

**Tech stack:** C11, ESP-IDF 5.5.4 (esp32s3), the IDF Component Manager (`dependencies.lock`), cJSON (IDF `json`),
mbedtls SHA-256 and base64, `esp_jpeg` (decode) and `esp_new_jpeg` (encode), Python 3 with Pillow 12.1.1 for the
generators, Clang for host tests, GitHub Actions.

**Spec:** `docs/plans/2026-12-11-eye-firmware-design.md` (approved). The host spec in force is
`docs/plans/2026-12-11-eye-host-design.md` on `feat/5157-eye-m2`, with the agreed changes of #5157 comment 7613650664.

## Decisions this plan makes (the spec leaves them to the planner)

- **Layout:** `main/core/` (pure, host-tested), `main/screens/` (pure scenes and art), `main/board/`, `main/display/`,
  `main/camera/`, `main/mic/`, `main/link/`, `main/store/`, `main/app/`. Sources include each other from `main/`
  (`#include "core/eye_machine.h"`). `main/CMakeLists.txt` takes every `.c` under `main/` by
  `file(GLOB_RECURSE … CONFIGURE_DEPENDS)` and one include folder (`.`), so a device task adds files without editing it.
- **Partitions:** `nvs` at 0x9000 (0x6000), one `factory` app at 0x10000 of 0x400000 (4 MiB). The image is expected
  near 1.5 MB; CI fails if it does not fit, and the PR states the size and the share.
- **Faces:** `gen_fonts.py --eye` bakes `ey_30`, `ey_24`, `ey_17` and `ey_14` from `--font` (the Pro's text font: macOS
  Helvetica on a Mac, else the bundled Liberation Sans), regular weight, full Latin-1 and Vietnamese, with the extras
  … ✓ ✗ (U+2026, U+2713, U+2717). Mockup sizes: 30 the big line, 24 "Sent to …" and "Too dark", 17 the second line and
  the Verdict text, 14 the asker line, the small line and the pill. Baking from `--font` is what makes the two-font
  goldens differ, as decided.
- **The turn (the camera is mounted 180°, #5153):** one pure function, `eye_turn_180` (Task 4), turns a packed pixel
  buffer in place. The camera task (Task 14) is the only place it runs, so everything after it sees an upright frame:
  - **A look:** the Himax's JPEG is decoded at full size to RGB888 (`esp_jpeg`), turned, and encoded again with the
    pinned `espressif/esp_new_jpeg` 1.0.2 encoder at `EYE_JPEG_QUALITY` (a bench constant, 4:2:0, no EXIF: the
    encoder writes none). The `sha256`, `bytes` and the 256 KiB bound are the turned JPEG's. `w` and `h` are unchanged.
  - **A frame that is dark or covered is not encoded:** the lens check runs first, on the preview, and those fail with
    no JPEG.
  - **The preview** (the lens check, the Looking screen and Aim's live view) is decoded at 1/2 scale to 320 × 240
    RGB565 and turned the same way.
  - **Checked:** `esp_new_jpeg` 1.0.2 lists esp32s3, has no IDF constraint, and a scratch project with it and
    `esp_jpeg` 1.3.2 built and linked on IDF 5.5.4 for esp32s3 (it adds about 31 KB). It ships as Espressif's prebuilt
    library under the ESPRESSIF MIT License, which allows use on Espressif chips; Task 10's notice names it.
  - **Checked first (the leader's condition):** SSCMA has no command that flips or mirrors the sensor. Its command
    set in `sscma_client_commands.h` (`ID`, `NAME`, `VER`, `STAT`, `BREAK`, `RST`, `WIFI`, `MQTTSERVER`, `MQTTPUBSUB`,
    `INVOKE`, `SAMPLE`, `INFO`, `TSCORE`, `TIOU`, `ALGOS`, `MODELS`, `MODEL`, `SENSORS`, `SENSOR`, `ACTION`, `LED`,
    `OTA`) has none. The sensor's options 0–3 are sizes only, and 4–6 are refused (#5153's measurements). So the turn
    is ours, and the PR gives `esp_new_jpeg`'s size and its `encode_ms` per photo.
  - **Not chosen:** the library's own rotate option, which needs YUYV input (a second pixel path), and an EXIF
    orientation tag, which the spec rules out. `eye_turn_180` is host-tested; the library's rotate would not be.
- **Frames on the screen:** the turned 320 × 240 preview feeds the lens check and the screen, drawn whole and centred
  (corners at radius 200 < 206, so it fits the circle): what the agent gets, as "Whole frame" says. The screens draw
  `view->frame` as given and never turn it.
- **The wheel** is its press alone, on expander pin 3: a hold of 3 s at rest turns the Eye off or on; a press is Aim,
  then Done. `knob` is not vendored, because no M1 screen reacts to a turn (Task 10, Task 13).
- **The image cap** is 256 KiB, and over it, or a Himax with no frame in 5 s, fails `frame`, as agreed on #5157.
  Builder09 fixes M2's stale spec lines; M1 changes nothing for it.
- **M1 stays out of `cli/`:** M2 runs `cli/scripts/sync-cable-vectors.sh` in its follow-up (Task 1).
- **Panel writes** are 4-column aligned (the SPD2010's rule, Seeed's `bsp_lvgl_rounder_cb`): `pro_frame.c` gains
  `PRO_X_ALIGN` (default 1, so the Pro and Max are unchanged), and the Eye builds it with 4.
- **The link rate** is `CONFIG_ESP_CONSOLE_UART_BAUDRATE=921600`, the one constant: the console and `eye_link` both use
  it. `CONFIG_LOG_COLORS=n`. Every `ESP_LOG` line goes out as a `CABLE_TYPE_LOG` frame through `esp_log_set_vprintf`.
- **`hello.caps`** is `["look","listen","show"]`. `hello.fw` is the app version (`version.txt`, `0.1.0`).
- **Derived rules** (each follows from a spec rule):
  - VBUS gone stops any capture and Aim at once, with nothing sent. Unplugged outranks the capture screens, and a
    capture with its asker hidden breaks the PM's third term.
  - A repeated `eye.look` for the current or the last finished `ask` is dropped. It is neither run nor answered `busy`:
    a command that arrives twice does its work once.
  - `off` at boot: a stored 1 is off, a stored 0 or no key yet is on. A read error, or an NVS that had to be erased at
    init, is off, and off is saved. No failure turns the Eye on.
  - A host frame refused by the wire (unknown `t`, a bad field, a non-JSON type from the host) counts toward
    `unknown`, and is still a host frame for the 20 s silence rule.

## Global constraints

- ESP-IDF 5.5.4, target esp32s3; 32 MB flash, 8 MB octal PSRAM at 80 MHz; radios never started.
- The dial's envelope, unchanged: `A5 48 | ver | type | len:u16 | payload ≤ 8192 | crc16`. `Json 0x01`, `Pcm 0x02`,
  `Log 0x04`, `Img 0x06`.
- Host → Eye, exactly: `welcome {proto:1}`, `ping`, `eye.look {ask, agent, lab, engine, kind:'look'|'listen', secs?}`,
  `eye.close {ask, why:'cancelled'|'timeout'}`, `eye.queue {next:[{agent, lab}]}`, `eye.show {agent, text}`.
- Eye → host, exactly: `hello {product:'eye', fw, proto:1, caps, boot}`, `pong`, `eye.state {lens, aimed, on}`,
  `eye.fail {ask, why}` with why in `dark|covered|off|busy|frame` (the Eye never sends `empty` or `blurry`),
  `eye.frame.begin {ask, bytes, sha256, w, h, mime:'image/jpeg'}`, `eye.frame.end {ask}`,
  `eye.sound.begin {ask, bytes, rate:16000, bits:16, ch:1}`, `eye.sound.end {ask, sha256}`.
- `ask` is 32 lower-case hex characters. `secs` is 1–30, else the message is dropped. Show text: at most 60 characters,
  printable ASCII plus ✓ and ✗, anything else drawn as `?`.
- Every frame is turned 180° before it is sent or shown. A turned JPEG over 256 KiB, or one the encoder cannot make,
  fails as `frame`. A Himax not ready 5 s after power-on, or with no frame 5 s after the sample, fails
  as `frame`.
- Timings: hold 3000 ms; Aimed 2000 ms; Sent 2000 ms; Pass LED 3000 ms; session silence 20000 ms; hello every 2 s
  alone, 15 s in a session (`hello_pace`); tick 50 ms.
- Log lines: printable ASCII, 1–200 characters, no CR/LF, no colour codes; fixed words and numbers only. Never a name,
  a lab, an engine, a show text, an ask id, or a byte of an image or sound.
- Nothing in flash but the `off` byte (NVS namespace `eye`, key `off`, u8).
- Screen priority: off > unplugged > capture (Aim, Looking, Listening) > last result (Sent, Aimed, Too dark, Lens
  covered, Verdict) > Ready.
- Ring colours: capture red `#ff453a`; ✓ green `#34c759`; ✗ amber `#ffb340`; otherwise white `#f5f5f7`. Red is for
  capture alone. LED: red while capturing; green 3 s after a ✓ show (unless capturing); otherwise off.
- Copy, as the spec's screen table: "Ready"; "Aim at the device" / "Fit it inside the guide" / "Done"; "Aimed" /
  "Ready to look"; "<agent> · <lab> is looking" (engine below); "Sent to <agent>" / "Whole frame";
  "<agent> · <lab> is listening"; "Too dark" / "Turn on the bench light"; "Lens covered" / "Uncover the lens";
  "Unplugged" / "Plug into your Mac"; "Eye off" / "Agents are told it's off" / "Hold to turn on"; the pill
  "<agent> next".
- Goldens and the contact sheet use a synthetic test pattern, never a photo.
- Implementers never flash the Watcher. Only Task 20 does, by the builder, each flash announced to the leader first.
- No release, OTA key or upload.

## Review Focus

Five inputs the spec implies but does not test, most likely first. Each has its test in the owning task.

1. **A wheel that bounces, or is let go at 2999 ms or 3001 ms.** A person expects one press to be one press, and a
   hold to toggle once. Tests: Task 18 `test_eye_wheel` (bounce filtered), Task 6 `hold_boundary` (2999 ms is a press,
   3000 ms toggles once, the release after a hold is no press).
2. **The event queue full while a frame streams.** An `EV_SENT` that is lost stalls the send forever, and a hold must
   still stop it between slices. Test: Task 18's loop never queues `EV_SENT` (the step is called in the loop), with
   queued events taken between slices; Task 5 `off_between_slices`.
3. **Long or odd names** (60-byte names, Vietnamese, an emoji, a name cut inside a UTF-8 sequence). A person expects the
   name cut with … inside the round glass, never past its edge or as broken bytes. Tests: Task 3 `name_cut_utf8`,
   Task 8 `long_names_stay_on_glass`.
4. **NVS trouble at boot.** A failed read or an erase must not turn the Eye on. Test: Task 17 `test_eye_offkey`.
5. **Buffers under races** (close, welcome, off, unplug or silence while the camera or mic still holds a buffer). A
   person expects no leak, no double free, no slice from a freed buffer. Test: Task 5 `every_buffer_freed_once` over
   every path of test 1.

---

## The queue

A task is ready when its dependencies have landed and it shares no file with a running task. Start first the one that
most tasks wait on, then plan order.

| Task | Name | Effort | Depends on | Shares a file with |
|---|---|---|---|---|
| 1 | The dial's `Img` frame type and vector | medium | — | — |
| 2 | `gen_fonts.py --eye` | medium | — | — |
| 3 | Eye skeleton, `eye_view.h`, `eye_wire` and its vectors | high | — | 8, 13 (`test/run.sh`, which it creates) |
| 4 | `eye_lens` and `eye_turn`: dark, covered, the 180° turn | medium | — | — |
| 5 | `eye_machine`: capture, signal, off, asks | xhigh | 3, 4 | 6 (`eye_machine.c/.h`) |
| 6 | `eye_machine`: host, screens, results, measures | high | 5 | 5 |
| 7 | The face and icons: `gen_eye_art.py` | medium | — | — |
| 8 | `eye_screens`: every scene | high | 2, 3, 7 | 3, 13 (`test/run.sh`) |
| 9 | Goldens and the contact sheet | medium | 8 | — |
| 10 | Vendor the Seeed parts | medium | — | — |
| 11 | `pro_frame.c`: 4-column aligned writes | high | — | — |
| 12 | The IDF project | high | 2, 10 | 13 (`main/CMakeLists.txt`) |
| 13 | The board, its safe boot, the panel | high | 11, 12 | 3, 8 (`test/run.sh`); 12 (`main/CMakeLists.txt`) |
| 14 | The camera | high | 4, 5, 13 | — |
| 15 | The mic | high | 5, 13 | — |
| 16 | The link, the router and the log line | high | 3, 5, 12 | — |
| 17 | The store and the boot `off` rule | medium | 12 | — |
| 18 | `app_main`, the executor, the wheel, README | high | 6, 8, 13, 14, 15, 16, 17 | — |
| 19 | CI: the Eye's jobs and their selection | high | 1, 9, 10, 18 | — |
| 20 | The device check on the Mac Studio's Watcher (builder) | — | all | — |

At the start, tasks 1, 2, 3, 4, 7, 10 and 11 can all run. The longest chain has 7 tasks: 10 → 12 → 13 → 14 → 18 → 19 →
20 (3 → 5 → 6 → 18 → 19 → 20 is one shorter).

**Estimate:** about 32.5 implementer-hours. Task 5 about 3 h; Task 14 about 3 h (the decode, turn and re-encode);
tasks 3, 6, 8, 13, 18 and 19 2–2.5 h each; the rest 0.5–1.5 h. With the queue, about 14 h of wall time to Task 20,
plus about 2.5 h on the bench (the quality constant and the upright check are new).

## How to build and test locally

Host tests, from the task's worktree root (Clang and Pillow; cJSON from the IDF checkout):

```bash
export IDF_PATH=$HOME/esp/esp-idf-5.5.4          # run.sh reads cJSON from $IDF_PATH/components/json/cJSON
PATH=/usr/local/bin:$PATH bash devices/harness-eye/firmware/test/run.sh       # Pillow 12.1.1 is /usr/local/bin/python3
PRO_FONT=fonts/LiberationSans-Regular.ttf bash devices/harness-eye/firmware/test/golden.sh --check   # from Task 9
```

The device build (Task 12 on). A build directory per worktree; never `flash`:

```bash
export IDF_PYTHON_ENV_PATH=$HOME/.espressif/python_env/idf5.5_py3.9_env
. ~/esp/esp-idf-5.5.4/export.sh
cd devices/harness-eye/firmware
idf.py -B build -DPRO_PYTHON=/usr/local/bin/python3 set-target esp32s3 build
```

The host cflags `run.sh` uses for every Eye object (Task 3 sets them):
`-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize=${SANITIZERS:-undefined,bounds}
-fno-sanitize-recover=all -DHT_WIDTH=412 -DHT_HEIGHT=412 -DPRO_X_ALIGN=4 -Wframe-larger-than=2048`, with include folders
`main/`, the dial's `main/`, the Pro's `main/` and `main/display/`, the Pro's `test/host_esp/` (its real SHA-256
stand-in), and `$IDF_PATH/components/json/cJSON`.

---

## Task 1: The dial's `Img` frame type and its vector

**Files:**
- Modify: `devices/harness-device/firmware/main/cable_frame.h` (the type list, ~line 79)
- Modify: `devices/harness-device/firmware/scripts/gen_cable_vectors.py`
- Modify (generated): `devices/harness-device/firmware/test/vectors/cable_frame.txt`
- Modify: `devices/harness-device/firmware/test/test_cable_frame.c`

**Not in this task:** `cli/src/cable/vectors/cable_frame.txt`, the CLI's checked-in copy of the dial's vectors, which
this task leaves one case behind. M2 runs `cli/scripts/sync-cable-vectors.sh` in its follow-up; M1 stays out of `cli/`.

**Interfaces:**
- Produces: `#define CABLE_TYPE_IMG 0x06   // one slice of a JPEG, Harness Eye → daemon, between eye.frame.begin and
  eye.frame.end`.

- [ ] **Step 1: Write the failing test.** In `test_cable_frame.c`'s `run_encode`, a vector whose name starts with
  `img_` must carry `type == CABLE_TYPE_IMG`, and `main` fails unless at least one `img_` vector was seen
  (`img_vectors > 0`). In `gen_cable_vectors.py`, add `TYPE_IMG = 6` and the encode case
  `("img_slice_max", TYPE_IMG, ramp(MAX_PAYLOAD))` (its single-frame stream case follows from the loop), then
  regenerate.
- [ ] **Step 2: Run it and see it fail.** It fails to compile: `CABLE_TYPE_IMG` undeclared.
  `cc -std=c11 -Wall -Wextra -Werror -O1 -o /tmp/tcf devices/harness-device/firmware/test/test_cable_frame.c devices/harness-device/firmware/main/cable_frame.c`
- [ ] **Step 3: Add the define** to `cable_frame.h`, with the comment above.
- [ ] **Step 4: Run it and see it pass.**
  `python3 devices/harness-device/firmware/scripts/gen_cable_vectors.py --check && /tmp/tcf devices/harness-device/firmware/test/vectors/cable_frame.txt`.
  Expected: `ok: N checks, 0 failure(s)`.
- [ ] **Step 5: Commit** (red: the test, the generator and the vectors; green: the define).

## Task 2: `gen_fonts.py --eye`

**Files:**
- Modify: `devices/harness-pro/firmware/scripts/gen_fonts.py`
- Create: `devices/harness-eye/firmware/main/screens/eye_fonts.h`
- Create: `devices/harness-eye/firmware/test/test_eye_fonts.py`

**Interfaces:**
- Produces: `python3 gen_fonts.py --eye [--font PATH] --out FILE` emits only `ey_30, ey_24, ey_17, ey_14`
  (`ht_pro_font_t`). `eye_fonts.h`: `#include "pro_font_type.h"` and
  `extern const ht_pro_font_t ey_30, ey_24, ey_17, ey_14;`.

- [ ] **Step 1: Write the failing test** `test_eye_fonts.py`, modelled on the Max's `test_max_fonts.py`: run
  `gen_fonts.py --eye --font <Pro>/fonts/LiberationSans-Regular.ttf --out tmp`.
  - `test_only_the_eye_faces`: the emitted names are exactly `['ey_30', 'ey_24', 'ey_17', 'ey_14']`, and they equal the
    names `eye_fonts.h` declares.
  - `test_marks`: each face's extras table is `[0x2026, 0x2713, 0x2717]`, and ✓, ✗ and … have ink.
  - `test_font_follows_font_flag`: the bake with Liberation differs from one with `--font` set to the Pro's
    `Inter-Regular.ttf` (the faces follow `--font`).
  - `test_heights`: each face's height is `ceil(size * 1.375)`.
- [ ] **Step 2: Run it and see it fail:** `python3 devices/harness-eye/firmware/test/test_eye_fonts.py` fails on the
  unknown `--eye` flag.
- [ ] **Step 3: Implement.** `EYE_FACES = [('ey_30', 30), ('ey_24', 24), ('ey_17', 17), ('ey_14', 14)]`,
  `EYE_EXTRA = [0x2026, 0x2713, 0x2717]`, baked with `bake(args.font, size, sparse_chars='', extras=EYE_EXTRA,
  crop=True)`. `--eye` and `--max` are mutually exclusive (argparse group). Update the docstring. Write `eye_fonts.h`.
- [ ] **Step 4: Run it and see it pass**, and the Pro's own font tests still pass:
  `python3 devices/harness-eye/firmware/test/test_eye_fonts.py && python3 devices/harness-pro/firmware/test/test_fonts.py && python3 devices/harness-max/firmware/test/test_max_fonts.py`.
- [ ] **Step 5: Commit** (red, then green).

## Task 3: Eye skeleton, `eye_view.h`, `eye_wire` and its vectors

**Files:**
- Create: `devices/harness-eye/firmware/.gitignore` (as the Max's)
- Create: `devices/harness-eye/firmware/test/run.sh`
- Create: `devices/harness-eye/firmware/main/core/eye_view.h`
- Create: `devices/harness-eye/firmware/main/core/eye_wire.c`, `eye_wire.h`
- Create: `devices/harness-eye/firmware/scripts/gen_eye_vectors.py`
- Create (generated): `devices/harness-eye/firmware/test/vectors/eye_wire.txt`
- Create: `devices/harness-eye/firmware/test/test_eye_wire.c`

**Interfaces:**
- Consumes: the dial's `cable_json_guard(const uint8_t*, size_t)` and cJSON.
- Produces, `core/eye_view.h` (the screen model; Task 6 fills it, Task 8 draws it):
  ```c
  #define EYE_NAME_MAX 64                  // bytes with the NUL, cut at a UTF-8 boundary
  #define EYE_TEXT_MAX 60                  // characters of a show text
  #define EYE_TEXT_BYTES (EYE_TEXT_MAX * 3 + 1)
  #define EYE_FRAME_W 320
  #define EYE_FRAME_H 240
  #define EYE_WAVE_BARS 10
  typedef enum { EYE_SCR_READY, EYE_SCR_AIM, EYE_SCR_AIMED, EYE_SCR_LOOKING, EYE_SCR_SENT, EYE_SCR_LISTENING,
                 EYE_SCR_VERDICT, EYE_SCR_DARK, EYE_SCR_COVERED, EYE_SCR_UNPLUGGED, EYE_SCR_OFF } eye_screen_t;
  typedef enum { EYE_RING_PLAIN, EYE_RING_PASS, EYE_RING_FAIL } eye_ring_t;
  typedef struct {
      eye_screen_t screen;
      char agent[EYE_NAME_MAX], lab[EYE_NAME_MAX], engine[EYE_NAME_MAX];
      char next[EYE_NAME_MAX];        // the pill's agent; "" = no pill
      const uint16_t *frame;          // EYE_FRAME_W x EYE_FRAME_H native RGB565, already upright, or NULL
      uint32_t frame_rev;             // bumped with each new frame, so damage sees it
      uint32_t shot_ms;               // Looking: when the frame was taken (the shutter's flash runs from it)
      uint8_t secs_left;              // Listening
      uint8_t level[EYE_WAVE_BARS];   // Listening: the last levels 0..255, oldest first
      char text[EYE_TEXT_BYTES];      // Verdict
      eye_ring_t ring;                // Verdict
  } eye_view_t;
  static inline bool eye_view_signal(const eye_view_t *v)   // the red dot and ring are drawn
  { return v->screen == EYE_SCR_AIM || v->screen == EYE_SCR_LOOKING || v->screen == EYE_SCR_LISTENING; }
  ```
- Produces, `core/eye_wire.h`:
  ```c
  #define EYE_ASK_LEN 32
  #define EYE_JSON_MAX 320                 // the longest line the Eye writes, with room
  typedef enum { EYE_IN_WELCOME = 1, EYE_IN_PING, EYE_IN_LOOK, EYE_IN_CLOSE, EYE_IN_QUEUE, EYE_IN_SHOW } eye_in_kind_t;
  typedef struct {
      eye_in_kind_t kind;
      char ask[EYE_ASK_LEN + 1];                                         // look, close
      char agent[EYE_NAME_MAX], lab[EYE_NAME_MAX], engine[EYE_NAME_MAX];  // look; show: agent; queue: next[0] or ""
      bool listen; uint8_t secs;                                         // look
      char text[EYE_TEXT_BYTES];                                         // show, already cleaned
  } eye_in_t;
  typedef enum { EYE_READ_OK, EYE_READ_GUARD, EYE_READ_JSON, EYE_READ_UNKNOWN, EYE_READ_FIELD } eye_read_t;
  eye_read_t eye_wire_read(const uint8_t *payload, size_t len, eye_in_t *out);
  typedef enum { EYE_WHY_DARK, EYE_WHY_COVERED, EYE_WHY_OFF, EYE_WHY_BUSY, EYE_WHY_FRAME } eye_why_t;
  typedef enum { EYE_LENS_UNKNOWN, EYE_LENS_CLEAR, EYE_LENS_COVERED } eye_lens_t;
  // Each returns the length written (no NUL counted), or -1 when cap is too small.
  int eye_wire_hello(char *out, size_t cap, const char *fw, uint32_t boot);
  int eye_wire_pong(char *out, size_t cap);
  int eye_wire_state(char *out, size_t cap, eye_lens_t lens, bool aimed, bool on);
  int eye_wire_fail(char *out, size_t cap, const char *ask, eye_why_t why);
  int eye_wire_frame_begin(char *out, size_t cap, const char *ask, uint32_t bytes, const char *sha256_hex,
                           unsigned w, unsigned h);
  int eye_wire_frame_end(char *out, size_t cap, const char *ask);
  int eye_wire_sound_begin(char *out, size_t cap, const char *ask, uint32_t bytes);
  int eye_wire_sound_end(char *out, size_t cap, const char *ask, const char *sha256_hex);
  ```
  Field order in what the Eye writes is the order of the global constraints above, with no spaces, so the bytes are
  fixed. The reader ignores fields it does not name, so it has no `on` to read.
- Produces, the vector file format (M2's `eyeWire` spec reads it later; tab-separated, `#` comments):
  `read <name> <json> <expected>`, where expected is the decoded fields as compact JSON in a fixed key order, or `-`
  when dropped. `write <name> <json>` is the exact bytes the Eye writes for the named case. The generator holds the
  message table and is written from the spec's table alone, not from `eye_wire.c`.

- [ ] **Step 1: Write the failing test.** `gen_eye_vectors.py` (with `--check`, like `gen_cable_vectors.py`) and
  `test_eye_wire.c`, which reads the file given as `argv[1]`. Cases:
  - read:
    - every host message, valid;
    - `look_listen_1` and `look_listen_30`; `look_secs_0` and `look_secs_31` (`-`);
    - `look_ask_short`, `look_ask_upper` and `look_ask_nonhex` (`-`);
    - `close_why_other` (`-`); `welcome_proto_2` (`-`); `unknown_t` (`-`); `not_object` (`-`);
    - `deep_nesting` (`-`, the guard);
    - `look_with_on_true` and `show_with_on` (the extra `on` ignored, so its expected fields have no `on`);
    - `queue_empty` (agent `""`); `queue_two` (the first only);
    - `show_text_61` (cut at 60); `show_text_emoji` (`?` for each code point); `show_text_marks` (✓ and ✗ kept);
    - `name_cut_utf8`: a 70-byte Vietnamese agent name is cut at a character boundary under 64 bytes.
  - write: `hello`, `pong`, `state_unknown_false_true`, `state_covered`, `fail_<why>` for each why,
    `frame_begin`, `frame_end`, `sound_begin_5s` (`bytes:160000`), `sound_end`.
  The C test has a table of name → writer call for the write lines and compares bytes exactly. Every read line goes
  through `eye_wire_read` and is compared field by field.
- [ ] **Step 2: Run it and see it fail:** run.sh (below) fails to link (`eye_wire_read` undefined).
- [ ] **Step 3: Implement.**
  - `eye_wire.c`: `cable_json_guard`, then cJSON. Strict types; `ask` matches `^[0-9a-f]{32}$`. Names are copied cut
    at a UTF-8 boundary. Show text is cleaned: printable ASCII and ✓ ✗ kept, any other code point (a malformed
    sequence counted as one) becomes `?`, cut at 60 characters. Writers use `snprintf` of validated fields only.
  - `run.sh`, which later tasks do not edit but 8 and 13:
    - `set -euo pipefail`, temp dir, the cflags above;
    - `python3` of the dial's `gen_cable_vectors.py --check` and this folder's `gen_eye_vectors.py --check`;
    - compile every `main/core/*.c`, the dial's `cable_json_guard.c`, `hello_pace.c` and `cable_frame.c` and cJSON
      (with `-w`, as the Pro's run.sh does) into objects;
    - build and run the dial's `test_cable_frame.c` on the dial's vectors (CI's firmware-checks runs only the dial's
      Python tests, so this is where the frame vectors run in CI);
    - for each `test/test_*.c`: link it with every object and run it with `"$here/vectors/eye_wire.txt"` as `argv[1]`;
    - for each `test/test_*.py`: `python3 -I` it.
    It fails with a clear line when `$IDF_PATH/components/json/cJSON/cJSON.c` is missing.
- [ ] **Step 4: Run and see it pass:** `IDF_PATH=$HOME/esp/esp-idf-5.5.4 bash devices/harness-eye/firmware/test/run.sh`.
- [ ] **Step 5: Commit** (red: the generator, the vectors and the test; green: `eye_wire`, `eye_view.h`, `run.sh`,
  `.gitignore`).

## Task 4: `eye_lens` and `eye_turn`: dark, covered, the 180° turn

**Files:** Create `devices/harness-eye/firmware/main/core/eye_lens.c`, `eye_lens.h`, `main/core/eye_turn.c`,
`eye_turn.h`; `devices/harness-eye/firmware/test/test_eye_lens.c`, `test/test_eye_turn.c`.

**Interfaces:**
- Produces:
  ```c
  typedef enum { EYE_SEEN_CLEAR, EYE_SEEN_DARK, EYE_SEEN_COVERED } eye_seen_t;
  #define EYE_DARK_LUMA 40     // mean luma (0..255, BT.601 from RGB565) under this: dark. Set on the bench (Task 20).
  #define EYE_FLAT_SPREAD 6    // mean absolute deviation of luma under this, in a dark frame: covered
  eye_seen_t eye_lens_judge(const uint16_t *rgb565, unsigned w, unsigned h);   // native RGB565
  ```
  Integer arithmetic only, over every 4th pixel of every 4th row (bounded work: 4,800 samples at 320 × 240).
- Produces, `core/eye_turn.h`:
  ```c
  // Turns a packed frame (no row padding) 180° in place: pixel (x, y) moves to (w-1-x, h-1-y). The camera is mounted
  // upside down (#5153). bytes_per_px is 2 (RGB565) or 3 (RGB888); a pixel's own bytes keep their order.
  void eye_turn_180(uint8_t *px, unsigned w, unsigned h, unsigned bytes_per_px);
  ```
  A turn by 180° of a packed buffer is its pixel order reversed: pixel i swaps with pixel w·h−1−i, w·h/2 swaps in all
  (bounded work: 76,800 at 320 × 240, 153,600 at 640 × 480). No allocation.

- [ ] **Step 1: Write the failing tests.**
  - `test_eye_lens.c`, on synthetic 320 × 240 frames:
    - all black → COVERED; black with ±2 noise → COVERED;
    - dark with strong texture (a checkerboard of luma 10 and 60, mean 35) → DARK;
    - the test pattern (colour bars and a grey ramp) → CLEAR; uniform mid-grey (luma 128) → CLEAR (bright is never
      covered);
    - luma exactly `EYE_DARK_LUMA` → CLEAR (the bound is strict).
  - `test_eye_turn.c`, on a synthetic asymmetric frame: each pixel's bytes come from a hash of `(x, y, byte)`, so no
    two pixels are alike and no frame is its own turn. Sizes: 320 × 240 at 2 bytes, 640 × 480 at 3, and an odd
    7 × 5 at 2 and at 3.
    - `turned_twice_is_itself`: two turns give the original, byte for byte.
    - `turned_once_maps_corner_to_corner`: after one turn, (0, 0) holds what (w-1, h-1) held, (w-1, 0) what
      (0, h-1) held, (0, h-1) what (w-1, 0) held, and (w-1, h-1) what (0, 0) held; then every (x, y) holds what
      (w-1-x, h-1-y) held.
    - `pixel_bytes_keep_their_order`: an RGB888 pixel (r, g, b) is still (r, g, b) after a turn (a byte-wise
      reversal would give b, g, r).
    - `odd_centre_stays`: at 7 × 5 the centre pixel (3, 2) is unchanged.
- [ ] **Step 2: Run them and see them fail** (link errors):
  `cc <cflags> -I devices/harness-eye/firmware/main -o /tmp/tl devices/harness-eye/firmware/test/test_eye_lens.c devices/harness-eye/firmware/main/core/eye_lens.c && /tmp/tl`,
  and the same for `test_eye_turn.c` with `eye_turn.c`.
- [ ] **Step 3: Implement** `eye_lens_judge` and `eye_turn_180`.
- [ ] **Step 4: Run them and see them pass** (the same commands; once Task 3 has landed, `run.sh` picks them up).
- [ ] **Step 5: Commit** (red, then green).

## Task 5: `eye_machine`: capture, signal, off, asks

The PM's terms live here. Effort xhigh (security and concurrency, docs/joining.md).

**Files:** Create `devices/harness-eye/firmware/main/core/eye_machine.c`, `eye_machine.h`;
`devices/harness-eye/firmware/test/test_eye_machine.c`.

**Interfaces:**
- Consumes: `eye_wire.h` (Task 3), `eye_view.h` (Task 3), `eye_lens.h` (Task 4), the dial's `hello_pace.h`,
  `mbedtls/sha256.h`.
- Produces, `core/eye_machine.h`, the whole header (Task 6 adds handling, not types):
  ```c
  enum { EYE_TICK_MS = 50, EYE_HOLD_MS = 3000, EYE_AIMED_MS = 2000, EYE_SENT_MS = 2000, EYE_PASS_LED_MS = 3000,
         EYE_SILENCE_MS = 20000, EYE_CAM_READY_MS = 5000, EYE_CAM_FRAME_MS = 5000, EYE_SHUTTER_MS = 300,
         EYE_UNKNOWN_LOG_MS = 10000, EYE_JPEG_MAX = 256 * 1024, EYE_SLICE = 8192, EYE_PCM_BYTES_PER_S = 32000,
         EYE_LOG_MAX = 200 };
  typedef enum { EYE_LED_OFF, EYE_LED_RED, EYE_LED_GREEN } eye_led_t;
  typedef enum { EYE_EV_MSG, EYE_EV_DROPPED, EYE_EV_WHEEL_DOWN, EYE_EV_WHEEL_UP, EYE_EV_HOST, EYE_EV_CAM_READY,
                 EYE_EV_FRAME, EYE_EV_CAM_FAIL, EYE_EV_PCM, EYE_EV_MIC_FAIL, EYE_EV_SENT, EYE_EV_TICK } eye_ev_kind_t;
  typedef struct {
      eye_ev_kind_t kind;
      uint32_t now_ms;
      uint32_t gen;                 // CAM_READY, FRAME, CAM_FAIL, PCM, MIC_FAIL: the capture they belong to
      union {
          eye_in_t msg;             // MSG
          bool present;             // HOST (VBUS)
          struct { uint8_t *jpeg; uint32_t jpeg_len; uint16_t w, h; uint16_t *preview; eye_seen_t seen;
                   uint16_t encode_ms; } frame;
          // FRAME: both already turned 180°. jpeg is NULL (and encode_ms 0) during Aim, and in a look whose frame is
          // not CLEAR (it is not encoded). encode_ms: the full decode, the turn and the encode. Ownership of both
          // buffers passes to the machine.
          struct { const uint8_t *data; uint32_t len; uint8_t level; } pcm;   // PCM: into the MIC_START buffer
      } u;
  } eye_event_t;
  typedef enum { EYE_ACT_LED, EYE_ACT_DRAW, EYE_ACT_CAM_POWER, EYE_ACT_CAM_LOOK, EYE_ACT_CAM_LIVE, EYE_ACT_CAM_STOP,
                 EYE_ACT_MIC_START, EYE_ACT_MIC_STOP, EYE_ACT_SEND_JSON, EYE_ACT_SEND_IMG, EYE_ACT_SEND_PCM,
                 EYE_ACT_LOG, EYE_ACT_SAVE_OFF, EYE_ACT_FREE } eye_act_kind_t;
  typedef struct {
      eye_act_kind_t kind;
      eye_led_t led;                  // LED
      bool on;                        // CAM_POWER, SAVE_OFF (true = off is saved)
      bool signal;                    // DRAW: eye_view_signal() of the view drawn (for the order tests)
      uint32_t gen, bytes;            // CAM_LOOK, CAM_LIVE, MIC_START (bytes: the buffer the executor allocates)
      const uint8_t *data; uint32_t len;   // SEND_IMG, SEND_PCM
      void *ptr;                      // FREE
      char text[EYE_JSON_MAX];        // SEND_JSON (a JSON line), LOG (a log line)
  } eye_action_t;
  #define EYE_ACTIONS_MAX 12
  // About 4 KB: callers keep it in static storage, never on a stack (run.sh caps frames at 2 KB).
  typedef struct { uint8_t n; eye_action_t a[EYE_ACTIONS_MAX]; } eye_actions_t;
  typedef struct eye_machine eye_machine_t;   // defined in the header, fixed size, no allocation
  void eye_machine_init(eye_machine_t *m, bool off, bool host, uint32_t boot, const char *fw, uint32_t now_ms,
                        eye_actions_t *out);
  void eye_machine_step(eye_machine_t *m, const eye_event_t *ev, eye_actions_t *out);
  const eye_view_t *eye_machine_view(const eye_machine_t *m);
  bool eye_machine_sending(const eye_machine_t *m);   // a frame slice is out: the loop owes it an EV_SENT
  ```
  **The executor's contract** (Task 18 keeps it):
  - Actions run in order.
  - `CAM_STOP` and `MIC_STOP` return only when that task writes no more.
  - `MIC_START` allocates `bytes` in PSRAM and records into it.
  - `FREE` frees a pointer the camera allocated, or the `MIC_START` buffer.
  - After a batch that held `SEND_IMG`, the loop steps `EV_SENT` itself.

- [ ] **Step 1: Write the failing tests** in `test_eye_machine.c`. A recording harness keeps every action in order, a
  fake allocator hands distinct pointers, and a fake store keeps `SAVE_OFF`. Tests (spec test numbers in brackets):
  - `signal_covers_every_capture` [1]. Paths:
    - a look sent;
    - a look failing dark, covered and frame, the last both ways (no ready in 5 s; no frame 5 s after ready);
    - a look closed before ready, after ready and mid-slices;
    - a look turned off before ready and mid-slices;
    - a listen sent, closed, turned off and failing in the mic;
    - Aim done and Aim turned off;
    - a second `eye.look` during each.

    On each path: `LED red` comes before a `DRAW` with `signal`, which comes before `CAM_POWER on` or `MIC_START`. No
    `LED` other than red appears until after the last `SEND_IMG`/`SEND_PCM`, `CAM_POWER off` and `MIC_STOP` of the
    capture. A `DRAW` with `signal` false comes only after the LED leaves red.
  - `look_while_off_fails_off` [2]: from every state with the Eye off (fresh, after a hold, after a reboot from the fake
    store), a look, a listen and a second ask each give exactly `SEND_JSON eye.fail {ask, why:'off'}`, and no
    `CAM_POWER`, `MIC_START` or `LED`.
  - `off_during_look_stops_it` [3]: a hold during a look's slices gives `CAM_POWER off` (if on), `eye.fail {why:'off'}`
    and `SAVE_OFF true`. No `SEND_IMG` follows, even for the `EV_SENT` that was owed. The same for a listen, with
    `MIC_STOP`. Also `off_between_slices`.
  - `no_message_turns_it_on` [4]: every `eye_in_kind_t`, with every field set, through `eye_wire_read` from JSON that
    also carries `"on":true` and `"off":false`, at an off Eye: it stays off, with no `SAVE_OFF`. Then a reboot (a new
    machine from the fake store) is still off. A hold turns it on (`SAVE_OFF false`), and only a hold.
  - `no_data_for_another_ask` [5]:
    - `eye.close` for the current ask, then a late `EV_SENT`, a late `EV_FRAME` and a late `EV_PCM` of its gen: no
      `SEND_*`;
    - a new ask's capture, and then the old gen's `EV_FRAME`: dropped, its buffers freed;
    - `eye.close` for another ask: ignored;
    - every `SEND_IMG`/`SEND_PCM` the test records falls between that ask's begin and end lines.
  - `repeat_ask_is_dropped`: a look repeating the current ask, or the last finished one, gives no action.
  - `busy_while_running`: a look for a new ask during a look, a listen or Aim gives `eye.fail {ask:<new>, why:'busy'}`
    and nothing else.
  - `camera_off_at_rest` [9]: init, `welcome`, `eye.show`, `eye.queue`, ticks for 60 s, and wheel presses while off:
    no `CAM_POWER on`.
  - `look_sends_begin_slices_end`: a 20,000-byte JPEG gives `eye.frame.begin` with its real sha256 (the Pro's
    `host_esp` SHA-256), `w`, `h` and `mime`, then slices of 8192, 8192 and 3616 bytes, each after an `EV_SENT`, then
    `eye.frame.end`. `CAM_POWER off` comes at the frame.
  - `jpeg_over_cap_fails_frame`: 262,145 bytes gives `eye.fail {why:'frame'}`, with nothing sent and both buffers
    freed. (The camera's encoder writes into a buffer of `EYE_JPEG_MAX` and reports a frame it cannot fit as
    `EV_CAM_FAIL`; this check is the machine's own bound on what it sends.)
  - `dark_frame_has_no_jpeg`: a look's `EV_FRAME` with `seen` DARK or COVERED and `jpeg` NULL fails with that why,
    frees the preview only and never frees NULL. A look's CLEAR frame with `jpeg` NULL fails `frame`.
  - `listen_streams`: `secs:2` gives `MIC_START bytes:64000` and `eye.sound.begin {bytes:64000}`; each `EV_PCM` gives a
    `SEND_PCM` of it; the last gives `MIC_STOP`, `eye.sound.end` with the sha256 of the 64,000 bytes, then the LED off.
  - `lens_from_frames`: a COVERED frame sets lens `covered`; CLEAR and DARK set `clear`; `unknown` before the first.
    `eye.state` is sent on each change.
  - `every_buffer_freed_once`: over every path of `signal_covers_every_capture`, each pointer the fake allocator gave
    is `FREE`d exactly once and never after.
  - `hold_boundary`: down at t, up at t+2999 is a press; a tick at t+3000 with the wheel down toggles once, and the up
    after it is not a press.
- [ ] **Step 2: Run it and see it fail** (link error on `eye_machine_*`): `bash devices/harness-eye/firmware/test/run.sh`.
- [ ] **Step 3: Implement** `eye_machine.c`. States: idle, aim, look-warming, look-sampling, look-sending, listening.
  - A current ask and gen; a last ask; a capture's buffers; the `off`, `aimed` and `lens` flags.
  - A press at rest while on starts Aim (`CAM_POWER on`, then `CAM_LIVE` at ready); a press in Aim is Done.
  - The dot comes first: `LED red` and the `DRAW`, then power.
  - SHA-256 of the JPEG at the frame; incremental over the PCM.
  - The slice ask check sits right before each `SEND_*`.
  - Every exit from a capture goes through one `stop_capture(why)` that emits, in order: `CAM_STOP`/`CAM_POWER off`
    or `MIC_STOP`, `FREE`, the fail line if any, `LED off`, `DRAW`.
  - The `aim` measure line is Task 6's. Task 6 handles `EV_HOST`, `EV_DROPPED`, welcome, ping, queue, show, ticks for
    hello and silence, and the results' timers. Here those events change nothing.
- [ ] **Step 4: Run it and see it pass:** `bash devices/harness-eye/firmware/test/run.sh`.
- [ ] **Step 5: Commit** (red, then green).

## Task 6: `eye_machine`: host, screens, results, measures

**Files:** Modify `devices/harness-eye/firmware/main/core/eye_machine.c` (and `.h` only if a field is missing); create
`devices/harness-eye/firmware/test/test_eye_session.c`.

**Interfaces:** Consumes and produces Task 5's header. Fills `eye_view_t` by the priority rule.

- [ ] **Step 1: Write the failing tests** in `test_eye_session.c`:
  - `hello_paced`: with VBUS and no session, `hello` at the `hello_pace` cadence (a burst after VBUS arrives, then
    2 s); after `welcome`, every 15 s. Bytes as the vector file's `hello`, with the boot id given to init.
  - `welcome_opens_and_reports`: `welcome {proto:1}` gives `eye.state` at once. `ping` gives `pong`.
  - `welcome_stops_capture`: during a look and during a listen, a new `welcome` stops the capture (no fail line,
    buffers freed, signal off), clears the asker and the pill, and sends `eye.state`. Aim continues.
  - `silence_ends_session`: 20,000 ms after the last host frame (a `MSG` or a `DROPPED`), the session ends, a capture
    stops with nothing sent, the pill clears and hello goes back to 2 s. At 19,999 ms nothing changes.
  - `vbus_gone`: Unplugged shows; a capture or Aim stops at once with nothing sent; the session ends. VBUS back shows
    the screen below it.
  - `screen_priority`: off over unplugged over capture over result over Ready, in every pair.
  - `results`:
    - after `eye.frame.end`: Sent for 2,000 ms, then Ready;
    - after Done: Aimed for 2,000 ms, then Ready, and `aimed:true` in `eye.state`;
    - Too dark and Lens covered stay until the next `eye.look` or `eye.show`;
    - a Verdict stays until the next `eye.look` (an `eye.show` replaces it).
  - `verdict_rings`: text `✓ golden matches` gives `EYE_RING_PASS` and `LED green` for 3,000 ms, then `LED off`;
    `✗ hat cut off` gives `EYE_RING_FAIL` and no LED; `looks fine` gives `EYE_RING_PLAIN`. A ✓ show during a capture
    leaves the LED red.
  - `queue_pill`: `eye.queue` with two entries sets `next` to the first agent; an empty list clears it. The pill shows
    on Ready and Looking only.
  - `listening_view`: `secs_left` counts down from `secs` by the bytes recorded (rounded up), and `level` keeps the
    last 10 chunk levels.
  - `shutter_redraws`: after the frame, a `DRAW` on each tick while `now - shot_ms < EYE_SHUTTER_MS`, then none until
    something changes.
  - `measures`, over the same paths as Task 5's test 1. The lines are, exactly:
    - `eye look sent capture_ms=<n> encode_ms=<n> send_ms=<n> size16k=<n>`, where `encode_ms` is the frame's own
      (the camera's decode, turn and re-encode) and `capture_ms` runs from the look's start to the `EV_FRAME`;
    - `eye look fail-<why> capture_ms=<n>`, with why in `dark`, `covered`, `frame`, `off` and `busy`;
    - `eye look closed` and `eye look dropped` (welcome, silence, VBUS);
    - `eye listen <sent|fail-off|fail-frame|fail-busy|closed|dropped> secs=<n>`;
    - `eye aim secs=<n>`, `eye off`, `eye on`;
    - `eye unknown n=<total>`, at most once per 10,000 ms, after a drop.

    `size16k` is the turned JPEG's size in 16 KiB steps, rounded up. A test frame with `encode_ms` 250 gives
    `encode_ms=250`. Every line is printable ASCII, 1–200 characters, matches
    `^eye [a-z]+( [a-z0-9=-]+)*$`, and contains none of the test's agent, lab, engine, show text or ask strings.
- [ ] **Step 2: Run it and see it fail:** `bash devices/harness-eye/firmware/test/run.sh`.
- [ ] **Step 3: Implement** the host, screen and measure rules in `eye_machine.c`. Keep `eye_machine.c` within the
  2 KB frame cap (`run.sh`'s `-Wframe-larger-than=2048`).
- [ ] **Step 4: Run it and see it pass**, Task 5's tests too.
- [ ] **Step 5: Commit.**

## Task 7: The face and icons: `gen_eye_art.py`

**Files:** Create `devices/harness-eye/firmware/scripts/gen_eye_art.py`,
`devices/harness-eye/firmware/main/screens/eye_art.c` (generated, committed), `eye_art.h`,
`devices/harness-eye/firmware/test/test_eye_art.py`.

**Interfaces:**
- Produces: `extern const ht_pro_bitmap_t eye_face, eye_face_happy, eye_face_sleep, eye_icon_eyeoff, eye_icon_sun;`.
  Native RGB565 `pixels` with 8-bit `alpha`. The faces are 160 × 140 and the icons 56 × 56, as the mockup draws them.

- [ ] **Step 1: Write the failing test** `test_eye_art.py`:
  - `gen_eye_art.py --check` passes (the committed `eye_art.c` equals a fresh render);
  - the five symbols are declared in `eye_art.h` with those sizes;
  - the face's body colour `#e8e8ed` (`#c7c7cc` for sleep) is at its centre in RGB565;
  - the alpha is 0 at the corners.
- [ ] **Step 2: Run it and see it fail** (no script): `python3 devices/harness-eye/firmware/test/test_eye_art.py`.
- [ ] **Step 3: Implement.**
  - The script holds, verbatim, the mockup's SVG for the symbols `pet`, `pet-happy`, `pet-sleep`, `i-eyeoff` and
    `i-sun`. The mockup is `/Users/macstudio5/Desktop/harness-eye-ui.html`, #5146, outside the repository; a comment
    names it and the symbol ids.
  - It rasterises them with Pillow at 4× and scales down with LANCZOS. Its small path reader handles the commands those
    symbols use: `M L H V Q Z`, lower case, `A` (centre form), and `circle`, `ellipse`, `stroke-width`, round caps and
    `opacity`. Icons are drawn in `#8e8e93`.
  - It writes `eye_art.c` (`--check` compares). Geometry only, no font, so the output is the same on macOS and Linux.
- [ ] **Step 4: Run it and see it pass.**
- [ ] **Step 5: Commit.**

## Task 8: `eye_screens`: every scene

**Files:** Create `devices/harness-eye/firmware/main/screens/eye_screens.c`, `eye_screens.h`,
`devices/harness-eye/firmware/test/test_eye_screens.c`. Modify `devices/harness-eye/firmware/test/run.sh`:
- bake `gen_fonts.py --eye` into the temp dir;
- compile `main/screens/*.c` under the 2 KB frame cap;
- compile the fonts and the Pro's `terminal.c`, `pro_canvas.c` and `pod_draw.c` with no cap, as the Pro's run.sh
  builds them;
- add all of these to the shared objects.

**Interfaces:**
- Consumes: `eye_view.h` (Task 3), `eye_fonts.h` (Task 2), `eye_art.h` (Task 7), the Pro's `pro_canvas.h` and
  `pod/pod_draw.h` (`pod_arc` for rings and the hold, `ht_pro_rect_aa`, `ht_pro_text`, `ht_pro_image`, `pod_fade`).
- Produces: `void eye_screens_build(ht_scene_t *s, const eye_view_t *v, uint32_t now_ms);` on a 412 × 412 glass,
  background black.

- [ ] **Step 1: Write the failing tests** in `test_eye_screens.c`, with a scene query `find_text(scene, "…")`, as the
  Pro's view tests do:
  - `looking_names_asker_and_lab` [6]: agent `Builder08`, lab `Anthropic`, engine `Claude Code` give a run
    `Builder08 · Anthropic is looking` and a run `Claude Code` below it. The same for Listening
    (`… is listening`).
  - `signal_drawn_only_while_capturing`: Aim, Looking and Listening each have a red `#ff453a` dot run at top centre
    (9 px, y 22) and a red ring (`pod_arc`, 3 px band, radius 200). No other screen has a red run.
  - `copy_per_screen`: each screen holds the spec's copy (the global constraints above). Ready, Looking: the pill
    `<agent> next` only when `next` is set.
  - `verdict`: the ring colour by `ring`; the agent line; the text wrapped to at most two lines (a third line is cut
    with …).
  - `long_names_stay_on_glass`: a 63-byte agent and lab: every text run's bounds lie inside the circle of radius 206
    (all four corners), cut with ….
  - `frame_drawn_whole`: with `frame` set, an image run of 320 × 240 at (46, 86).
  - `shutter`: at `now - shot_ms` = 0, 120 and 300, a white flash run whose opacity falls to none at 300.
  - `listening_wave_and_count`: 10 bars of 7 px, accent `#7d9bff`, heights from `level` (max 96, top 132); the count
    `<n> s` in `ey_30`.
- [ ] **Step 2: Run it and see it fail:** `bash devices/harness-eye/firmware/test/run.sh`.
- [ ] **Step 3: Implement** `eye_screens_build`. Geometry from the mockup's figures (412 px circle; big line at
  y 240–252, second line 44 px below; asker line at y 58; pill bottom 18; Aim's guide: the corner brackets of the
  mockup's `#guide`, 5 px, white). Colours: ink `#f5f5f7`, muted `#8e8e93`, mid `#c7c7cc`, accent `#7d9bff`, red, green
  and amber as above. Faces: Ready `eye_face`; Aimed `eye_face_happy`; Unplugged and Lens covered `eye_face_sleep`;
  Too dark `eye_icon_sun`; Eye off `eye_icon_eyeoff`. Text that does not fit is cut with … (`ht_pro_width`).
- [ ] **Step 4: Run it and see it pass.**
- [ ] **Step 5: Commit.**

## Task 9: Goldens and the contact sheet

**Files:** Create `devices/harness-eye/firmware/test/eye_render.c`, `test/golden.sh`, `test/golden.txt`,
`test/golden-liberation.txt`, `test/contact_sheet.py`.

**Interfaces:**
- `eye_render <screen>[@ms] <out.ppm>` draws a fixture view with `eye_screens_build` and `ht_raster`. Its frame is a
  synthetic pattern (colour bars over a grey ramp, made in code). Its levels are fixed.
- `eye_render --list` prints every screen.
- Screens:
  - `ready`, `ready:next`, `aim`, `aim:frame`, `aimed`;
  - `looking`, `looking:next`, `looking:frame`, `looking:long`;
  - `shutter@0`, `shutter@120`, `shutter@300`, `sent`;
  - `listening@0`, `listening@2500`, `listening:30`;
  - `verdict:pass`, `verdict:fail`, `verdict:plain`, `verdict:long`;
  - `dark`, `covered`, `unplugged`, `off`.
- `golden.sh` follows the Pro's: no flag writes the baseline, `--check` compares (exit 0 match, 1 differs, 2 no
  baseline). `golden-liberation.txt` is used when `PRO_FONT` names Liberation, else `golden.txt`. The fonts come from
  `gen_fonts.py --eye`.

- [ ] **Step 1: The failing check:** `bash devices/harness-eye/firmware/test/golden.sh --check` exits 2 (no baseline).
- [ ] **Step 2: Implement** `eye_render.c` and `golden.sh`. Record both baselines on the Mac Studio (arm64, where CI's
  macos-15 checks): `bash test/golden.sh` and `PRO_FONT=<Pro>/fonts/LiberationSans-Regular.ttf bash test/golden.sh`.
- [ ] **Step 3: Implement** `contact_sheet.py OUT.png [--font PATH]`. It renders every `--list` screen, masks each to
  the 412 circle, labels it and tiles 6 across. Not committed: the PR attaches it, and the new copy goes to Diego with
  it. Look at the sheet against the mockup before committing the baselines.
- [ ] **Step 4: Run both checks and see them pass.**
- [ ] **Step 5: Commit.** One commit: the baseline is recorded from the code, so there is no red commit.

## Task 10: Vendor the Seeed parts

**Files:**
- Create: `devices/harness-eye/firmware/components/seeed/sscma_client/**` (20 files) and
  `devices/harness-eye/firmware/components/seeed/esp_io_expander_pca95xx_16bit/**` (6), byte for byte. Only these two:
  `knob` is not vendored, because no M1 screen reacts to a turn of the wheel (its press is read on the expander's
  pin 3, Task 13).
- Create: `devices/harness-eye/firmware/components/seeed/SEEED.md`.
- Create: `devices/harness-eye/firmware/scripts/check_seeed.py`, `devices/harness-eye/firmware/test/test_check_seeed.py`.
- Modify: `THIRD_PARTY_NOTICES.md`.

- [ ] **Step 1: Write the failing test** `test_check_seeed.py`:
  - `check_seeed.py` passes on the tree;
  - in a temp copy, one byte flipped in a vendored file fails, naming the file;
  - an extra file under `components/seeed/` fails;
  - a deleted file fails;
  - a `SEEED.md` row whose file is absent fails.
  (run.sh runs every `test_*.py`, so this is how run.sh runs the check.)
- [ ] **Step 2: Run it and see it fail** (no script): `python3 -I devices/harness-eye/firmware/test/test_check_seeed.py`.
- [ ] **Step 3: Implement.**
  - Copy from the pinned commit, not the working tree:
    `git -C /private/tmp/claude-501/s/626423693685/scratchpad/5153/seeed archive 8e37f7ccd3d836bb99f483e0f6e74e8252406644 components/sscma_client components/esp_io_expander_pca95xx_16bit | tar -x -C <tmp>`,
    then move the folders under `components/seeed/`. Check `git ls-files --eol` shows no conversion.
  - `SEEED.md` holds:
    - the repository `https://github.com/Seeed-Studio/SenseCAP-Watcher-Firmware` and the full commit;
    - Apache-2.0, with the license text in each part's `license.txt`;
    - a table `| path | sha256 |`, one row per vendored file;
    - a line that the pins in `main/board/eye_pins.h` come from that commit's
      `components/sensecap-watcher/include/sensecap-watcher.h`;
    - the rule: a change is a new pin, never an edit.
  - `check_seeed.py [--root DIR]` compares the files under `components/seeed/` (but `SEEED.md`) with the table, both
    ways, and exits 1 with one line per difference.
  - `THIRD_PARTY_NOTICES.md` gains "## Seeed Studio SenseCAP Watcher": the two parts, the commit, where they live, the
    pins adapted, and the Apache-2.0 license (its notice, pointing to the full text in each `license.txt`).
  - It also gains "## Espressif esp_new_jpeg": the registry component `espressif/esp_new_jpeg` 1.0.2 (pinned by
    Task 12's `dependencies.lock`, not vendored), linked into the Eye's image as Espressif's prebuilt library, with
    its ESPRESSIF MIT License text. Its terms limit use to Espressif chips, which the ESP32-S3 is; the PR says so.
- [ ] **Step 4: Run it and see it pass.**
- [ ] **Step 5: Commit** (red: the test; green: the parts, `SEEED.md`, the script, the notice).

## Task 11: `pro_frame.c`: 4-column aligned writes

**Files:** Modify `devices/harness-pro/firmware/main/display/pro_frame.c` (and the `pro_display.h` comment on
`pro_panel_submit`), `devices/harness-pro/firmware/test/test_pro_frame.c`, `devices/harness-pro/firmware/test/run.sh`.

**Interfaces:**
- Produces: `PRO_X_ALIGN` (default 1). When greater than 1, each damage rectangle is widened, before its raster, to
  start at a multiple of `PRO_X_ALIGN` and to span a multiple of it, clamped to the glass. `HT_WIDTH` must be a
  multiple of it (`_Static_assert`). At 1 the code path and output are unchanged.

- [ ] **Step 1: Write the failing test.** In `test_pro_frame.c`, under `#if PRO_X_ALIGN > 1`, the fake panel checks
  `x % PRO_X_ALIGN == 0 && w % PRO_X_ALIGN == 0` on every submit. Where alignment widens a rect, the writes-once check
  becomes: every damaged pixel written once, every written pixel equal to the full raster. In `run.sh`, a third build
  at the Eye's glass: `-DHT_WIDTH=412 -DHT_HEIGHT=412 -DPRO_X_ALIGN=4`, beside the wide one.
- [ ] **Step 2: Run it and see it fail** (an unaligned submit): `bash devices/harness-pro/firmware/test/run.sh`.
- [ ] **Step 3: Implement** the widening in `pro_frame_present`.
- [ ] **Step 4: Run it and see it pass**, the 720 and 1920 builds unchanged:
  `PRO_FONT=devices/harness-pro/firmware/fonts/LiberationSans-Regular.ttf bash devices/harness-pro/firmware/test/run.sh`
  and `PRO_FONT=fonts/LiberationSans-Regular.ttf bash devices/harness-pro/firmware/test/golden.sh --check` (in the Pro's
  folder), and `bash devices/harness-max/firmware/test/run.sh`.
- [ ] **Step 5: Commit.**

## Task 12: The IDF project

**Files:** Create in `devices/harness-eye/firmware/`: `CMakeLists.txt`, `main/CMakeLists.txt`,
`main/idf_component.yml`, `dependencies.lock` (generated), `sdkconfig.defaults`, `partitions.csv`, `version.txt`
(`0.1.0`), `main/app_main.c` (an empty `app_main`, which Task 18 fills).

**Interfaces:**
- `CMakeLists.txt`: default `IDF_TARGET esp32s3`; the Max's sdkconfig-defaults stamp block;
  `EXTRA_COMPONENT_DIRS ${CMAKE_CURRENT_LIST_DIR}/components/seeed`; `project(harness_eye)`.
- `main/CMakeLists.txt`:
  - fails unless the target is esp32s3;
  - `DIAL_MAIN` = `../../harness-device/firmware/main`, `PRO_FW` = `../../harness-pro/firmware`;
  - SRCS: `file(GLOB_RECURSE … CONFIGURE_DEPENDS main/*.c)`, plus by path `${DIAL_MAIN}/cable_frame.c`,
    `hello_pace.c`, `cable_json_guard.c` and `${PRO_FW}/main/display/terminal.c`, `pro_canvas.c` and
    `${PRO_FW}/main/pod/pod_draw.c` (Task 13 adds `pro_frame.c`);
  - INCLUDE_DIRS `.`, `${DIAL_MAIN}`, `${PRO_FW}/main`, `${PRO_FW}/main/display`;
  - REQUIRES: `esp_driver_uart esp_driver_i2s esp_driver_spi esp_driver_gpio driver esp_lcd esp_timer esp_psram
    nvs_flash json mbedtls esp_rom esp_app_format sscma_client esp_io_expander_pca95xx_16bit`, plus the managed
    `espressif__esp_lcd_spd2010 espressif__led_strip espressif__esp_jpeg espressif__esp_new_jpeg
    espressif__esp_io_expander`;
  - `target_compile_definitions(HT_WIDTH=412 HT_HEIGHT=412 PRO_X_ALIGN=4)`;
  - two font bakes as the Max's: the Pro's text font chosen as the Pro's `main/CMakeLists.txt` chooses it (`-DPRO_FONT`,
    else Helvetica when present, else Liberation), then
    `gen_fonts.py --eye --font ${PRO_FONT_SRC} --out ${CMAKE_BINARY_DIR}/eye_fonts.c`, with the `PRO_PYTHON` search.
- `main/idf_component.yml`, exact versions: `espressif/esp_lcd_spd2010: "1.0.1"`, `espressif/led_strip: "2.5.4"`,
  `espressif/esp_io_expander: "1.0.1"`, `espressif/esp_jpeg: "1.3.2"` (the decoder), `espressif/esp_new_jpeg:
  "1.0.2"` (the encoder for the turned frame). The last two resolved, built and linked together on 5.5.4 for esp32s3
  in the planner's scratch project (`esp_new_jpeg` hash `e1e7e699…`, `esp_jpeg` `47d19eac…`). `dependencies.lock` is
  committed with every `component_hash`.
- `sdkconfig.defaults`:
  - flash and partitions: `CONFIG_ESPTOOLPY_FLASHSIZE_32MB`, `QIO`, `CONFIG_PARTITION_TABLE_CUSTOM` (`partitions.csv`);
  - PSRAM: `CONFIG_SPIRAM`, `MODE_OCT`, `SPEED_80M`, `CONFIG_SPIRAM_ALLOW_BSS_SEG_EXTERNAL_MEMORY`;
  - `CONFIG_FREERTOS_HZ=1000`; main task stack 8192; `CONFIG_I2C_SKIP_LEGACY_CONFLICT_CHECK=y` (the expander's
    driver is the legacy one);
  - console and logs: `CONFIG_ESP_CONSOLE_UART_DEFAULT=y`, `CONFIG_ESP_CONSOLE_UART_BAUDRATE=921600`,
    `CONFIG_BOOTLOADER_LOG_LEVEL_NONE=y`, `CONFIG_LOG_DEFAULT_LEVEL_INFO=y`, `CONFIG_LOG_COLORS=n`;
  - task watchdog with panic, 10 s; `CONFIG_ESP_SYSTEM_PANIC_PRINT_REBOOT`; `CONFIG_COMPILER_OPTIMIZATION_PERF`.
  Each group has a one-line comment on why.

- [ ] **Step 1: The failing check:** `idf.py -B build build` has no project.
- [ ] **Step 2: Implement** the files and resolve the lock (`idf.py -B build reconfigure`, then build).
- [ ] **Step 3: Run:** the build above passes. `build/harness_eye.bin` fits `factory`: note its size and share.
- [ ] **Step 4: Commit.** One commit; scaffolding with no behaviour.

## Task 13: The board, its safe boot, the panel

**Files:**
- Create: `devices/harness-eye/firmware/main/board/eye_pins.h`, `eye_board.c`, `eye_board.h`, `eye_board_boot.c`,
  `devices/harness-eye/firmware/main/display/eye_panel.c`.
- Create: `devices/harness-eye/firmware/test/host_esp/` (recording stand-ins: `driver/i2c.h`, `esp_io_expander.h`,
  `esp_io_expander_pca95xx_16bit.h`, `led_strip.h`, `esp_err.h`), `devices/harness-eye/firmware/test/test_eye_board_boot.c`.
- Modify: `devices/harness-eye/firmware/test/run.sh`. Build the boot test with `-I test/host_esp` and
  `main/board/eye_board_boot.c` alone; the `test_*.c` loop skips it.
- Modify: `devices/harness-eye/firmware/main/CMakeLists.txt` (add `${PRO_FW}/main/display/pro_frame.c`).

**Interfaces:**
- Produces, `board/eye_board.h`:
  ```c
  void eye_board_boot(void);            // the first call of app_main: Himax off, then the LED off. Nothing before it.
  void eye_board_init(void);            // SPI2 (the camera's bus), the panel (SPD2010 QSPI on SPI3), its backlight
  esp_io_expander_handle_t eye_board_expander(void);
  void eye_board_himax_power(bool on);  // expander pin 11
  bool eye_board_wheel_down(void);      // expander pin 3, true while pressed (cached read; GPIO2 interrupt).
                                        // The wheel is its press alone: no knob, no turn (Task 10)
  bool eye_board_vbus(void);            // expander pin 2
  void eye_board_led(uint8_t r, uint8_t g, uint8_t b);
  ```
- Produces: `pro_panel_strip`, `pro_panel_submit` and `pro_panel_wait` (the Pro's `pro_display.h`) over
  `esp_lcd_panel_draw_bitmap`. The bytes are swapped to the panel's order in the strip before the transfer. The wait
  is on the IO's done callback, with a 250 ms timeout that logs `eye panel timeout` and aborts.
- The wheel's meaning lives in the machine, not here: a hold of 3 s at rest is off/on, a press is Aim, then Done
  (Tasks 5, 6, 18). The board reports the level of pin 3 and nothing else; the turn's GPIO41 and GPIO42 (`BSP_KNOB_A`/`B`)
  are left unconfigured.
- `eye_pins.h`: every pin from Seeed's `sensecap-watcher.h` at the pinned commit (I2C 0 SDA 47 / SCL 48, expander
  INT 2, SPI2 4/5/6, the camera's CS 21 and expander SYNC 6 and RST 7, the LCD QSPI 7/9/1/14/13 with CS 45 and BL 8,
  LCD power expander 9, `BSP_PWR_SYSTEM` 10, `BSP_PWR_AI_CHIP` 11, VBUS 2, wheel 3, LED GPIO40, the I2S pins of
  `BSP_I2S_GPIO_CFG`). A header comment credits `SEEED.md`.

- [ ] **Step 1: Write the failing test** `test_eye_board_boot.c` over the recording stand-ins. `eye_board_boot()`:
  - creates the expander (the pca95xx driver's reset leaves every pin an input and the outputs at 0), then sets the
    outputs' direction, so pin 11 is driven low as it becomes an output;
  - never sets pin 11 high;
  - turns `BSP_PWR_SYSTEM` (and the LCD's power) on only after pin 11 is an output at 0;
  - clears the LED (`led_strip_clear` and refresh) after the Himax is off, and before anything else;
  - makes no other driver call before those.
- [ ] **Step 2: Run it and see it fail:** `bash devices/harness-eye/firmware/test/run.sh`.
- [ ] **Step 3: Implement** `eye_board_boot.c`:
  - the legacy I2C 0 at 400 kHz;
  - `esp_io_expander_new_i2c_pca95xx_16bit_ex` at `ESP_IO_EXPANDER_I2C_PCA9535_ADDRESS_001`, INT on GPIO2, an update
    interval of 1 s;
  - the outputs' direction (as Seeed's `DRV_IO_EXP_OUTPUT_MASK`); then SYSTEM and LCD power on, never AI_CHIP;
  - `led_strip` on GPIO40 (RMT, one LED), cleared.

  Then `eye_board.c`:
  - SPI2 for the camera; SPI3 QSPI for the SPD2010 (`SPD2010_PANEL_IO_QSPI_CONFIG`, `use_qspi_interface`, 16 bpp, RGB),
    with `max_transfer_sz` of one strip (`412 * PRO_STRIP_LINES * 2`);
  - reset and init, display on, backlight on.

  Read Seeed's `sensecap-watcher.c` for the panel and expander sequences; do not link it. Then `eye_panel.c`.
- [ ] **Step 4: Run** the host test and see it pass; then `idf.py -B build build` passes.
- [ ] **Step 5: Commit** (red, then green).

## Task 14: The camera

**Files:** Create `devices/harness-eye/firmware/main/camera/eye_camera.c`, `eye_camera.h`.

**Interfaces:**
- Consumes: `eye_board_*` (Task 13), `eye_lens_judge` and `eye_turn_180` (Task 4), `eye_event_t` and `EYE_JPEG_MAX`
  (Task 5), `sscma_client`, `esp_jpeg` (decode), `esp_new_jpeg`'s `esp_jpeg_enc.h` (encode), `mbedtls/base64.h`.
- Produces:
  ```c
  #define EYE_JPEG_QUALITY 80   // the re-encode's quality, 1..100. Set on the bench (Task 20).
  typedef void (*eye_post_fn)(const eye_event_t *ev);   // the app's queue post
  void eye_camera_init(eye_post_fn post);
  void eye_camera_power(bool on);   // on: pin 11, a new sscma client, a wait for get_info OK (posts EV_CAM_READY or
                                    // EV_CAM_FAIL; the machine's 5 s timer is the bound). off: client deleted, then pin 11 low
  void eye_camera_look(uint32_t gen);   // one sample → EV_FRAME (turned jpeg + turned preview) or EV_CAM_FAIL
  void eye_camera_live(uint32_t gen);   // samples until stop → EV_FRAME (turned preview only, jpeg NULL), one in flight
  void eye_camera_stop(void);           // returns when the camera task writes and posts no more
  ```
  - The camera task owns the client.
  - The reply callback copies out the base64 and decodes it with `mbedtls_base64_decode` into PSRAM: the raw JPEG.
  - **The preview** (look and live): `esp_jpeg_get_image_info` gives `w` and `h`; a frame that is not 640 × 480 posts
    `EV_CAM_FAIL`. The raw JPEG is decoded at `JPEG_IMAGE_SCALE_1_2` into a 320 × 240 RGB565 buffer in PSRAM, not
    byte-swapped, then `eye_turn_180(preview, 320, 240, 2)`. Live mode posts it as is: Aim's live view is upright.
  - **A look**, in this order:
    1. The sample's raw JPEG is in PSRAM: the camera task powers the Himax off at once (client deleted, pin 11 low),
       as the spec asks. The machine's `CAM_POWER off` at `EV_FRAME` then finds it off; it stays as the machine's own
       rule for every other exit.
    2. The preview, as above; `seen = eye_lens_judge(preview, 320, 240)`. When `seen` is not CLEAR, it posts
       `EV_FRAME` with `jpeg` NULL and `encode_ms` 0, and frees the raw JPEG: a dark or covered frame is never
       encoded.
    3. The turn, timed with `esp_timer_get_time` from here to the end of step 5 as `encode_ms`: the raw JPEG decoded at
       `JPEG_IMAGE_SCALE_0` to RGB888 (640 × 480 × 3 = 921,600 B in PSRAM), then `eye_turn_180(rgb, 640, 480, 3)`.
    4. The encode: `jpeg_enc_open` with `DEFAULT_JPEG_ENC_CONFIG()`, then width 640, height 480,
       `JPEG_PIXEL_FORMAT_RGB888`, `JPEG_SUBSAMPLE_420`, quality `EYE_JPEG_QUALITY`, `JPEG_ROTATE_0D` (the turn is
       ours) and `task_enable` false (one task, about 10 KB of DRAM). `jpeg_enc_process` writes into a PSRAM buffer of
       `EYE_JPEG_MAX` bytes. The encoder writes no EXIF, so no orientation tag goes out.
    5. The raw JPEG and the RGB888 buffer are freed. Any decode or encode error (an output that does not fit
       `EYE_JPEG_MAX` among them) frees every buffer and posts `EV_CAM_FAIL`, which the machine answers `frame`.
    6. `EV_FRAME` posts the turned JPEG, its length, `w`, `h`, the turned preview, `seen` and `encode_ms`. The
       machine's `sha256` and `bytes` are then the turned JPEG's.
  - Live mode waits for the machine to take a frame before sampling the next (a binary semaphore given by
    `eye_camera_frame_taken()`, which the app calls on `EV_FRAME`).
  - **Exposure:** the lens is wide (about 107°), and a lit screen blows out under auto exposure. `sscma_client` has no
    exposure or metering call (`sscma_client_set_sensor(id, opt_id, enable)` picks a sensor mode only, and the AT set
    in `sscma_client_commands.h` has none), so the camera sets none. Task 20 records how a lit screen reads at
    0.15–0.2 m; anything more is left for the bench.
  - It never logs a byte of a frame. Failures log fixed words: `eye cam fail <step>`, with step one of `ready`,
    `sample`, `size`, `preview`, `decode`, `encode`, `nomem`.

- [ ] **Step 1: The failing check:** none on the host (device code). Its logic sits in the machine (Task 5), and the
  turn and the lens check in pure functions (Task 4).
- [ ] **Step 2: Implement.** Read Seeed's `bsp_sscma_client_init` and the probe's `eye_probe.c` (`cmd_cold`,
  `on_event`), and `esp_new_jpeg`'s `test_app/main/test_encoder.c` for the encoder's calls.
- [ ] **Step 3: Run:** `idf.py -B build build` passes. Note the image size against `factory` (the encoder adds about
  31 KB).
- [ ] **Step 4: Commit.** One commit. Task 20 checks it on the device.

## Task 15: The mic

**Files:** Create `devices/harness-eye/firmware/main/mic/eye_mic.c`, `eye_mic.h`.

**Interfaces:**
- Consumes: `eye_pins.h`, the I2C bus of Task 13, `eye_event_t` (Task 5).
- Produces:
  ```c
  void eye_mic_init(eye_post_fn post);
  void eye_mic_start(uint32_t gen, uint8_t *buf, uint32_t bytes);  // 16 kHz, 16-bit mono into buf; EV_PCM per 4096 B
  void eye_mic_stop(void);       // returns when the task writes no more (500 ms bound; past it, `eye mic stuck` and
                                 // the buffer is not freed)
  ```
  - I2S0 standard RX with `BSP_I2S_DUPLEX_MONO_CFG(16000)`'s pins, the right slot, `dout` unused.
  - The ES7243E register sequence of the probe's `mic_open`, verbatim, at address 0x14 on I2C 0, written once at
    start. The gain is a constant `EYE_MIC_GAIN` for the bench to set.
  - Each `EV_PCM` carries `level` = peak |sample| >> 7. An I2S read error posts `EV_MIC_FAIL`.

- [ ] **Step 1: The failing check:** none on the host (as Task 14).
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run:** `idf.py -B build build` passes.
- [ ] **Step 4: Commit.**

## Task 16: The link, the router and the log line

**Files:** Create `devices/harness-eye/firmware/main/core/eye_route.c`, `eye_route.h`, `main/core/eye_log.c`,
`eye_log.h`, `devices/harness-eye/firmware/main/link/eye_link.c`, `eye_link.h`,
`devices/harness-eye/firmware/test/test_eye_route.c`, `test/test_eye_log.c`.

**Interfaces:**
- Produces, pure:
  ```c
  // One decoded host frame → the event to post. Json → EV_MSG on EYE_READ_OK, else EV_DROPPED; any other type from the
  // host → EV_DROPPED.
  void eye_route(uint8_t type, const uint8_t *payload, size_t len, uint32_t now_ms, eye_event_t *out);
  // A log line as the host takes it: printable ASCII only (any other byte becomes '?'), CR/LF and trailing spaces cut,
  // at most EYE_LOG_MAX (200) characters. Returns its length; 0 means send nothing.
  size_t eye_log_line(char *out, size_t cap, const char *in, size_t len);
  ```
- Produces, device:
  ```c
  void eye_link_init(eye_post_fn post);          // UART0 at CONFIG_ESP_CONSOLE_UART_BAUDRATE, RX 16 KiB, TX 16 KiB
  void eye_link_send(uint8_t type, const uint8_t *data, size_t len);   // one frame, under the TX mutex
  void eye_link_log(const char *line);           // eye_log_line, then a CABLE_TYPE_LOG frame
  ```
  - The reader task: `uart_read_bytes` → `cable_decoder_feed` → `eye_route` → `post`.
  - `esp_log_set_vprintf` routes every `ESP_LOG` through `eye_log_line` to a log frame. A log from inside
    `eye_link_send` (the mutex held by this task) is dropped, never waited for.

- [ ] **Step 1: Write the failing tests.**
  - `test_eye_route.c`:
    - a vector-file look gives `EV_MSG` with the fields;
    - an unknown `t`, broken JSON and a guard failure each give `EV_DROPPED`;
    - a host `Img`, `Pcm` and `Fw` frame each give `EV_DROPPED`;
    - `now_ms` is copied.
  - `test_eye_log.c`:
    - `I (123) x: done\r\n` gives `I (123) x: done`;
    - an ESC colour sequence gives `?[0;32m…` with no byte under 0x20 or over 0x7e;
    - 250 characters give 200;
    - an all-CR/LF line gives 0;
    - a UTF-8 name gives `?`s;
    - every line of Task 6's measures passes unchanged.
- [ ] **Step 2: Run them and see them fail:** `bash devices/harness-eye/firmware/test/run.sh`.
- [ ] **Step 3: Implement** the two pure files, then `eye_link.c`.
- [ ] **Step 4: Run them and see them pass;** `idf.py -B build build` passes.
- [ ] **Step 5: Commit** (red, then green).

## Task 17: The store and the boot `off` rule

**Files:** Create `devices/harness-eye/firmware/main/core/eye_offkey.c`, `eye_offkey.h`,
`devices/harness-eye/firmware/main/store/eye_store.c`, `eye_store.h`, `devices/harness-eye/firmware/test/test_eye_offkey.c`.

**Interfaces:**
- Produces, pure:
  ```c
  typedef enum { EYE_KEY_VALUE, EYE_KEY_MISSING, EYE_KEY_ERROR } eye_key_read_t;
  // erased: nvs_flash_init had to erase the partition. Returns whether the Eye starts off.
  bool eye_offkey_at_boot(bool erased, eye_key_read_t read, uint8_t value);
  ```
- Produces, device: `bool eye_store_load_off(void);` (NVS init: erase-and-init only on `NO_FREE_PAGES` or
  `NEW_VERSION_FOUND`; namespace `eye`, key `off`, u8; it saves `off` when the rule says off and the key did not say so)
  and `void eye_store_save_off(bool off);` (failures log `eye store fail`).

- [ ] **Step 1: Write the failing test** `test_eye_offkey.c`:
  - value 1 → off; value 0 → on; missing → on;
  - an error → off; erased → off, whatever the read;
  - any value but 0 or 1 → off.
- [ ] **Step 2: Run it and see it fail:** `bash devices/harness-eye/firmware/test/run.sh`.
- [ ] **Step 3: Implement** both files.
- [ ] **Step 4: Run it and see it pass;** `idf.py -B build build` passes.
- [ ] **Step 5: Commit.**

## Task 18: `app_main`, the executor, the wheel, README

**Files:**
- Modify: `devices/harness-eye/firmware/main/app_main.c`.
- Create: `devices/harness-eye/firmware/main/app/eye_app.c`, `eye_app.h`, `main/core/eye_wheel.c`, `eye_wheel.h`.
- Create: `devices/harness-eye/firmware/test/test_eye_wheel.c`, `test/test_log_words.py`,
  `devices/harness-eye/firmware/README.md`.

**Interfaces:**
- Pure:
  ```c
  typedef struct { bool down; uint8_t same; } eye_wheel_t;
  // One 20 ms sample of the wheel. Returns +1 (down), -1 (up) or 0 once the level is stable for 2 samples.
  int eye_wheel_sample(eye_wheel_t *w, bool raw_down);
  ```
- `app_main`, in this order:
  1. `eye_board_boot()` first;
  2. `eye_store_load_off()`; `eye_board_init()`; `pro_frame_init()`;
  3. the link, the camera and the mic inits;
  4. `eye_machine_init(&m, off, eye_board_vbus(), esp_random(), esp_app_get_description()->version, now, &acts)`,
     then run its actions;
  5. the tasks:
     - machine: priority 5, 12 KiB stack; a queue of 16 `eye_event_t` in PSRAM through `xQueueCreateStatic`;
     - wheel and VBUS poll: 20 ms; `eye_wheel_sample` posts WHEEL_DOWN and WHEEL_UP; VBUS posts EV_HOST on a change;
     - tick: an `esp_timer` at 50 ms posts EV_TICK and drops it when the queue is full.
- The machine loop:
  - Block on the queue unless `eye_machine_sending()`. Then take one queued event with no wait, step it, and step
    `EV_SENT` itself. Off and close are seen between slices, and `EV_SENT` is never queued.
  - The executor maps each action (Task 5's contract):
    - LED red → (64, 0, 0); green → (0, 64, 0); off → clear;
    - `DRAW` → `eye_screens_build(&next, view, now)` and `pro_frame_present(&prev, &next, NULL)`, two scenes in PSRAM
      swapped;
    - `SEND_*` → `eye_link_send`; `LOG` → `eye_link_log`; `FREE` → `heap_caps_free`.
  - On `EV_FRAME` it calls `eye_camera_frame_taken()`.
  - The reader posts `EV_MSG` with a 100 ms wait. On a timeout it logs `eye queue full` and drops the frame, which the
    host's own timeouts cover.
- `README.md`:
  - what the Eye is and what it is not (no release, no OTA);
  - build, and flash only with the leader's word (`esptool` on `MI_02`, the port ending `…03`);
  - the layout; host tests; goldens and the contact sheet; the Seeed pin;
  - a "Log lines" section listing Task 6's lines and the 200-character rule.

- [ ] **Step 1: Write the failing tests.**
  - `test_eye_wheel.c`:
    - a down for 1 sample then up gives nothing (bounce);
    - 2 samples down give one +1;
    - steady down for 200 samples gives one +1;
    - up after gives one -1.
  - `test_log_words.py`: it fails on any `ESP_LOG*`, `printf`, `ets_printf` or `eye_link_log` call in
    `devices/harness-eye/firmware/main/**/*.c` whose format holds `%s`, `%.*s` or `%c`, and on any of them passing
    `agent`, `lab`, `engine`, `text` or `ask`. Give it a planted bad file in a temp dir.
- [ ] **Step 2: Run them and see them fail:** `bash devices/harness-eye/firmware/test/run.sh`.
- [ ] **Step 3: Implement** `eye_wheel.c`, `eye_app.c`, `app_main.c` and the README.
- [ ] **Step 4: Run** `run.sh` and see it pass; `idf.py -B build build` passes. Note the image size against `factory`.
- [ ] **Step 5: Commit** (red, then green).

## Task 19: CI: the Eye's jobs and their selection

**Files:** Modify `.github/workflows/ci.yml`, `scripts/ci-plan.py`, `scripts/tests/test_ci_plan.py`,
`docs/validation-and-release.md`.

**Interfaces:**
- `ci-plan.py`:
  - `SUITES` gains `"eye"`; `JOBS["eye"] = {"eye-host-checks", "eye-firmware-build", "eye-golden"}`;
    `SUBCOMPONENTS["devices/harness-eye/"] = "eye"`;
  - `DEPENDS["eye"] = ("devices/harness-pro/", "devices/harness-device/firmware/")`;
  - `PR_READS["eye"]`: every Pro and dial file the Eye's builds read, by the scan below, plus `scripts/gen_fonts.py`
    and the Pro's Liberation font, which the build bakes with.
- `ci.yml`:
  - the plan job's `outputs.eye`; `eye` in the dispatch scope options; the three jobs in `required.needs`;
  - `eye-host-checks`: ubuntu-24.04, the sparse ESP-IDF `components/json` checkout with its cJSON submodule as
    `firmware-checks` does, `clang-18` as `cc`, Pillow 12.1.1, then `bash devices/harness-eye/firmware/test/run.sh`;
  - `eye-firmware-build`: `espressif/idf:v5.5.4`; Pillow in the IDF env;
    `idf.py -B build -DPROJECT_VER=0.0.99-ci build`; a step that prints `harness_eye.bin`'s size against `factory` and
    fails when it does not fit;
  - `eye-golden`: macos-15, Pillow; `PRO_FONT: fonts/LiberationSans-Regular.ttf` relative to the Pro's folder (the
    Pro's CI checks Liberation only; `golden.txt` with the Mac's Helvetica is checked locally);
    `bash devices/harness-eye/firmware/test/golden.sh --check`.
- `test_ci_plan.py`: generalise `max_build_cmakelists` and `max_build_reads` into
  `build_reads(root, fw, bases, scripts)` used by both. For the Eye, the scan also seeds every file under its
  `main/` (its sources come from a glob, not by name) and its `test/run.sh` and `test/golden.sh`.

- [ ] **Step 1: Write the failing tests:**
  - `test_harness_eye_runs_its_own_jobs_on_its_own_paths_and_on_the_shared_files_it_compiles`: an Eye path selects
    `{"firmware", "eye"}` and the scan; the Pro's `pro_frame.c` and the dial's `cable_frame.c`, `hello_pace.c` and
    `test/vectors/cable_frame.txt` select `eye`; `pro_app.c` does not; `reads("eye", …)` holds for a Pro and a dial
    file.
  - `test_every_shared_file_the_eye_builds_read_selects_eye`: as the Max's, over the Eye's CMakeLists, `run.sh` and
    `golden.sh`.
  - `test_harness_eye_adds_jobs_of_its_own`: no Dial, Pro or Max job names `harness-eye` or `needs.plan.outputs.eye`;
    the three jobs hold their key texts (`needs.plan.outputs.eye == 'true'`, `clang-18`, `pillow==12.1.1`, `run.sh`;
    `harness_eye.bin` and `factory`; `macos-15` and `golden.sh --check`).
- [ ] **Step 2: Run them and see them fail:** `python3 -m pytest scripts/tests/test_ci_plan.py -k "eye or max" -q` (from
  the clone if the worktree's sparse checkout lacks a folder the full-checkout tests need: `full_checkout` skips them).
- [ ] **Step 3: Implement.** Add the Eye row to the table in `docs/validation-and-release.md` (after the Max's row: the
  jobs, what they run, and that a Pro or dial file the Eye reads runs them too).
- [ ] **Step 4: Run them and see them pass:** the whole file, `python3 -m pytest scripts/tests/test_ci_plan.py -q`; then
  `python3 scripts/ci-plan.py --scope full --output /tmp/plan.json` runs.
- [ ] **Step 5: Commit.**

## Task 20: The device check on the Mac Studio's Watcher (builder only)

The builder runs it, not an implementer. Announce each flash to the leader first, one at a time; the Watcher is shared
with Builder06. Record each result in the PR.

1. **Build** at the branch head: `idf.py -B build-dev build`. Record `harness_eye.bin`'s size and its share of 4 MiB.
2. **Bench constants** before the flash that counts: `EYE_DARK_LUMA`, `EYE_FLAT_SPREAD`, `EYE_MIC_GAIN` and
   `EYE_JPEG_QUALITY`. Take each from frames and sound measured on this bench: lit, lights off, lens covered by a
   hand. The quality is the lowest at which the Pro's screen text, 0.15–0.2 m away, still reads in the photo, with
   the turned JPEG well under 256 KiB. A change is a commit (red-then-green on the synthetic tests where a bound
   moves).
3. **Flash** (announced): `python -m esptool --chip esp32s3 -p /dev/cu.usbmodem<serial>0103 -b 921600 write_flash
   @build-dev/flash_args`, from `devices/harness-eye/firmware`.
4. **Boot and Himax off:** the raw port (921600) shows `hello {product:'eye',…}` frames every 2 s. Then `AT+ID?` on
   `MI_00` (`…0101`) gets no answer once `app_main` has run.
5. **With M2** (its branch's bundle, an isolated local daemon as in development.md: its own `ADAPTER_DATA_DIR`,
   `HARNESS_AUTH_DIR` and port, a test account, never production): the devices process opens the Eye.
   - `harness eye look` from an agent pane returns a JPEG. The screen shows `<agent> · <lab> is looking` and the
     engine, and the red dot and red LED are seen during the look. Record the ms per photo, and its `encode_ms` and
     size (the `eye look sent` line).
   - **Upright:** with the Watcher standing as a person sets it down, a sheet with an arrow pointing up and a word on
     it comes back with the arrow up and the word readable, not mirrored; a red object reads red (RGB888's byte order
     through the decode, the turn and the encode). The JPEG has no APP1 (EXIF) segment:
     `python3 -c "import sys;d=open(sys.argv[1],'rb').read();print(b'\\xff\\xe1' in d[:4096])" <file>` prints `False`.
   - **Exposure:** a look at the lit Pro screen at 0.15–0.2 m: record whether its text reads or blows out. No code
     follows from it in M1 (Task 14).
   - `harness eye listen 5`, with the Pro's beep played, returns a WAV in which the beep is heard.
   - `harness eye show "✓ matches"` shows the green ring, and the green LED for 3 s.
6. **Off:** hold the wheel 3 s; the screen shows Eye off. Reopen the port: the Eye boots off, and a look fails `off`.
   Hold again to turn it on.
7. **Off mid-look:** hold during a look: `eye.fail {why:'off'}` and the LED goes off.
8. **Reset during a look:** reopen the port mid-look. The LED stays red until `app_main` runs, then it is off and
   `AT+ID?` on `MI_00` gets no answer.
9. **Cold power-on:** unplug, plug. Record pin 11's level before `app_main` (does `AT+ID?` answer in the first
   second?), and that it is low after.
10. **Lens:** a covered lens gives `fail covered` and Lens covered; lights off gives `fail dark` and Too dark.
11. **Aim:** press, see the live view in the guide, upright (the arrow sheet), with the dot and LED on, and record
    its frames per second; press for Done: Aimed, then Ready; `eye.state` says `aimed:true`.
12. **Unplug** during Ready: Unplugged shows (on battery).
13. **Contact sheet:** `python3 test/contact_sheet.py /tmp/eye-screens.png` (Helvetica on the Mac). Attach it to the
    PR, and send it with the new copy to Diego through the leader.

---

## Verification

**End-to-end (one machine and device: the Mac Studio and its Watcher; the builder):** Task 20, all of it, against
M2's devices process on an isolated local daemon with a test account (docs/development.md, isolated end-to-end
testing). A person sees the asker's name and lab, the red dot and LED during every look and listen, Eye off surviving
a reopen, and a photo and a sound delivered. No repository workflow runs this by hand: it needs the Watcher.
- *Found, not done:* a hardware-in-the-loop workflow for the Eye.
- Step 5 needs M2's command in an agent pane: if M2 has not landed, the builder builds M2's branch locally.

**What PR CI does not run** (docs/validation-and-release.md):
- The dial's `devices/harness-device/firmware/test/run.sh`: CI's `firmware-checks` runs only its Python tests. Task 1
  changes its vectors, so run it locally once on the final head. The Eye's `run.sh` also runs the dial's frame
  vectors in CI.
- The Pro's `golden.txt` (Helvetica) and the Eye's `golden.txt`: checked locally on the Mac Studio, since CI checks
  the Liberation goldens only. Run `bash test/golden.sh --check` in both the Pro's and the Eye's folders.

**Local gates:** run from `/Users/macstudio5/harnesses/openharness`:
`python3 scripts/local-checks.py --list devices/harness-eye/firmware devices/harness-device/firmware/main/cable_frame.h devices/harness-pro/firmware/main/display/pro_frame.c devices/harness-pro/firmware/scripts/gen_fonts.py scripts/ci-plan.py .github/workflows/ci.yml THIRD_PARTY_NOTICES.md docs/validation-and-release.md`.
Today it prints `{}`: none applies. Run it again on the final head's changed paths
(`git diff --name-only <base>...HEAD`). If it is still empty, the PR records "no local gate applies".

**PR CI jobs expected:** `process-checks`, `cross-read-scan` (planner and test changes), `firmware-checks`,
`pro-firmware-build`, `pro-golden`, `max-host-checks`, `max-firmware-build` and `max-golden` (`pro_frame.c` and
`gen_fonts.py` are Pro files the Max reads), `cli-typecheck` and `cli-tests` (`DEPENDS`/`PR_READS["cli"]` take
`devices/harness-pro/firmware/` and the dial's vectors), and the three new `eye-*` jobs.

**Evidence for the PR:**
- the red-then-green commits;
- the image size against `factory`;
- the time per photo with its `encode_ms`, Aim's frames per second, and the bench constants (quality among them);
- a photo from step 5 showing the arrow sheet upright;
- the contact sheet;
- the platforms: the Eye's firmware (esp32s3, one image), and the host tests on macOS and Linux CI.
