# Harness Eye M1: the Eye's firmware

Issue #5162. Siblings:
- **#5153 (M0):** the probe and the Watcher-side facts.
- **#5154:** the host spec, `docs/plans/2026-12-11-eye-host-design.md`.
- **#5157 (M2):** `harness eye` in the devices process.
- **#5158 (M3):** the Desktop.

The cable messages are M2's, word for word, as agreed on #5153 on 2026-12-11 at 07:30 UTC. The host spec in force is the
version on M2's branch (`feat/5157-eye-m2`), which drops consent and lands with M2. Where this spec and that one differ,
that one wins, and this spec is updated in the same pull request.

## Why

The user (Diego, 2026-12-11): "Have the team implement Harness Eye." Agents that flash and test real hardware cannot see
it. The Eye is a SenseCAP Watcher on the bench, plugged into the Mac by USB. It lets the agent that asks see or hear the
device under test. M1 is the Eye's own firmware, without which M2's `harness eye look` has nothing to talk to.

The user's later word (07:15 UTC) removed consent: "Harness Eye only works plugged in by cable, so drop the step where
a person touches to allow. A request from the Harness daemon is enough." What the person keeps is held in code
(the PM, #5157):
- **The firmware owns the signal.** The red dot and red LED light whenever the camera or mic captures, and no host
  message can capture with them off.
- **Off is the device's alone.** Eye off on the wheel stops every capture. No host message turns the Eye back on.
- **The screen names the asker and its lab** while it looks or listens.

## Goals

- **Firmware** for the Watcher's ESP32-S3 in `devices/harness-eye/firmware`, built with ESP-IDF 5.5 on Seeed's board
  components, pinned.
- **The screens** of the approved mockup (`harness-eye-ui.html`, #5146) at 412 × 412: Aim, Ready, Looking (with the
  "next" pill), Listening, Verdict (`show`), the errors and Eye off. Consent is gone.
- **The cable:** M2's messages, word for word, on the dial's envelope.
- **Capture on the host's request,** while the Eye is on: a JPEG from the Himax camera, or 1–30 s of 16 kHz sound from
  the mic.
- **The PM's terms, each with a test** (dot and LED, off, the asker and lab). Goldens for every screen, as the Pro has.
- **The real check** on the Mac Studio's Watcher: `harness eye look` (M2) returns a photo and `listen` returns a sound.

## Non-goals

- **No consent:** no Allow, Deny, Session, "May ask" list or Denied screen.
- **Not shipped to people:**
  - No release, no OTA manifest key and no upload (PM). Shipping is its own item, run by the PM.
  - No firmware update over the cable: the Eye is flashed with esptool.
- **No analysis of the sound:** the mockup's "Beep heard, 2.7 kHz" is out, as in the host spec.
- **The Himax firmware is untouched.**
- **Out of the mockup:** no Plug in screen (the Mac's name isn't on the wire), no touch input, no battery UI.
- **No Wi-Fi or Bluetooth:** the radios stay off.

## Anti-goals

It fails, even if it works, when:
- the camera or mic captures with the dot or the LED off;
- any host message, or a reboot, turns the Eye on;
- data leaves for an ask that isn't the current one;
- the firmware stores a photo, a sound or an asker's name in flash;
- a log line carries a name, a `show` text or a byte of an image or sound.

## Decisions already made

**The user**
- **No consent step** (07:15 UTC).
- **Writes to the Watcher's ESP32-S3 are allowed** ("Erase it all and put ours on", #5153).

**The PM** (#5162, #5157)
- **Pinned:** Seeed's package is pinned by version and checksum, with its license named in the PR.
- **Size:** the image fits its partition, with its size in the PR.
- **No release** in M1.
- **Tests:** the three terms each have one, and every screen has a golden.
- **Flashes:** each one is announced to the leader, one at a time, on the one Watcher shared with Builder06.

**The leader** (#5162)
- **A: camera off at rest.** The Himax is unpowered until a capture. Ready shows the Eye's face, with no live view.
  Aim is a live view the person starts with the wheel, with the dot and LED on while it runs. Nothing leaves the Eye
  during Aim.
- **Eye off is kept in flash.** Opening the port reboots the ESP32-S3, and any process of the account can open it. An
  off kept only in RAM would let any process turn the Eye back on.
- **How it's built:** the approach below.

## Facts it starts from (#5153, measured on the Mac Studio's Watcher)

**The board**
- **USB:** a WCH CH342 dual bridge, `1a86:55d2`. The ESP32-S3's UART0 is on `MI_02` (`…03`). `MI_00` (`…01`) is the
  Himax's own UART (measured).
- **Opening `MI_02` reboots the ESP32-S3.**
- **The link (measured):** 921600 8N1, as #5153 measured it: 5 MB with 0 bad bytes, about 90 KB/s. The firmware takes
  the rate from one constant.
- **The Himax's own channel, `MI_00` (measured):** while the Himax has power, the Mac reaches it directly. It answers
  SSCMA's `AT+ID?`, so any process of the account could take a frame there, with no dot, no LED and no name on the
  screen. **M1 closes this by power:** the Himax has power only while a look or Aim runs, and the dot and LED are on
  for all of that time. With the power off, a sample fails (#5153 checked it).
- **The cold start:** about 2.6 s from power to the first frame (#5153).
- **The camera is mounted turned 180° (#5153):** with the Watcher upright, a frame comes out upside down.
- **The lens is wide,** about 107° across, so a look that should read a screen is aimed close, about 0.15–0.2 m.
- **The chip:** ESP32-S3 rev 0.2, 8 MB octal PSRAM, 32 MB flash.

**The parts** (Seeed's `sensecap-watcher.h`, used by Builder06's `eye_probe`)

| Part | How it is reached |
|---|---|
| Camera | Himax HX6538 on SPI2 at 12 MHz, through `sscma_client`. `sscma_client_sample` gives a base64 JPEG (640 × 480 by default). |
| Himax power | `BSP_PWR_AI_CHIP` on the PCA95xx I/O expander (the probe's `HXPWR`). |
| Mic | ES7243E on I2S0. The probe drives its registers directly, because `esp_codec_dev` on IDF ≥ 5.3 refuses the board package's legacy I2C bus. |
| Screen | SPD2010, 412 × 412, over QSPI (`esp_lcd_spd2010`). Seeed's package sets it up only inside its LVGL setup. |
| Wheel | Quadrature on GPIO41/42 (`knob`), with its press on expander pin 3. |
| LED | One RGB LED on GPIO40 (`bsp_rgb_set`). |
| USB host present | `BSP_PWR_VBUS_IN_DET` on the expander. |

**The cable** (the host spec and #5153)
- **The envelope:** the dial's, `A5 48 | ver | type | len:u16 | payload ≤ 8 KiB | crc16`.
- **Frame types:** JSON frames (`0x01`) carry `t`. `Pcm = 0x02` carries sound, Eye → host. `Img = 0x06` is new, Eye →
  host.

## Approaches (how it is built)

**Where the code lives**
- **Chosen: its own firmware, `devices/harness-eye/firmware`.** It compiles shared sources by path, as the Max compiles
  the Pro's:
  - the Pro's compositor and font baker, for the screens;
  - the dial's `cable_frame.c` and `hello_pace.c`, for the cable.
- **Not chosen: a third board in the round dial's image.** The dial's image is its pets, sessions and voice. The Eye
  shares none of that, and its own Seeed parts would grow the dial's build and its checks.

**How the screens are drawn**
- **Chosen: the Pro's compositor (`pro_canvas.c`, `terminal.c`) with Eye faces from the Pro's `gen_fonts.py`.**
  - It gets an `--eye` face list, as the Max has `--max`.
  - Screens are plain C scenes, rendered on the host for goldens (a per-screen hash in `golden.txt`, both fonts), as
    the Pro's `pod_render` and `golden.sh` do.
  - On the device, the framebuffer goes to the SPD2010 through `esp_lcd`.
- **Not chosen: LVGL**, which Seeed's package and XiaoZhi use. It would be a third drawing system across our devices,
  and goldens would need LVGL built on the host.
- **Not chosen: the dial's habitat renderer.** It is built around the dial's pets and LVGL fonts.

**The board** (my call, below the PM's term "pinned by version and checksum, nothing copied unpinned")
- **Chosen: vendor only the Seeed parts M1 needs, under `devices/harness-eye/firmware/components/seeed/`.**
  - **The parts:** `sscma_client` and `esp_io_expander_pca95xx_16bit`. `knob` is not vendored, because no M1 screen
    reacts to a turn of the wheel. The wheel is its press on the expander's pin 3, read by our board code.
  - **The source:** `github.com/Seeed-Studio/SenseCAP-Watcher-Firmware` at commit `8e37f7ccd3d8…`, unmodified.
  - **`SEEED.md`** names the repository, the commit, the Apache-2.0 license, and each file's sha256.
  - **`scripts/check_seeed.py`** fails when a vendored file's hash differs from that list, and `run.sh` runs it. A
    change to a vendored file is then an update of the pin, with its new commit, never a silent edit.
  - **The license** goes in `THIRD_PARTY_NOTICES.md` and the PR.
- **Ours, not Seeed's:** the board set-up (`board.c`): the I2C bus, the expander, the panel through
  `esp_lcd_new_panel_spd2010`, the wheel, the LED and the VBUS sense. It uses the pin numbers from Seeed's
  `sensecap-watcher.h`, credited in `SEEED.md`.
- **Registry components** are pinned by `dependencies.lock` with their hashes: `esp_lcd_spd2010`, `led_strip`,
  `esp_io_expander` and `esp_jpeg`, the last for the live view's decode.
- **Not chosen: `sensecap-watcher` as a git dependency.**
  - Its board package requires LVGL (MIT) and, through it, `rlottie`, an upstream git submodule. Builder06's probe
    built only from a local clone with that dependency edited out, so an unmodified pinned commit has never been
    built.
  - Its display set-up runs only through LVGL.
  - It would carry LVGL's size into the image for nothing.

## The design

### The parts of the firmware

**Pure C, compiled on the host and tested there** (as the dial's `cable_machines.c`)
- **`eye_machine.c`: the Eye's state and rules.** Its inputs:
  - a decoded message;
  - a wheel event (turn, press, hold);
  - the host present or gone;
  - a capture step finished or failed;
  - a tick of the clock.

  Its outputs are actions:
  - send a message, an `Img` slice or a `Pcm` slice;
  - power the camera on or off;
  - start or stop the mic;
  - set the LED;
  - save `off`;
  - draw a screen.

  It holds no hardware. **Every PM term is a rule here, and its tests run on the host.**
- **`eye_wire.c`: the vocabulary.** It reads `eye.look`, `eye.close`, `eye.queue`, `eye.show`, `welcome` and `ping`,
  and writes `hello`, `pong`, `eye.state`, `eye.fail`, `eye.frame.*` and `eye.sound.*`.
  - JSON frames go through the dial's `cable_json_guard`.
  - A message it does not know is dropped and counted.
  - Its test reads the generated vector file (test 7), which M2's vocabulary test also reads.
- **`eye_screens.c`: one scene per screen and state** (the screens below), drawn with the Pro's compositor.
  `test/eye_render.c` renders each to a PPM for `golden.sh`.

**On the device only**
- `app_main.c`.
- The board: the expander, the panel, the wheel, the LED and the VBUS sense.
- The camera: Himax power and `sscma_client`.
- The mic: the probe's ES7243E register sequence on I2S0.
- The UART link, the store (NVS, one key: `off`), and the tasks that feed `eye_machine`.

### Rules (`eye_machine`)

**At boot**
- **The first action of `app_main`** powers the Himax off and sets the LED off, in that order, before anything else
  starts.
- **The window before it:**
  - **After a reset during a capture:** the expander may keep pin 11 high until `app_main` runs. The LED, which
    latches its last colour, stays red through that window, so the signal still covers the Himax's power.
  - **On a cold power-on:** the pin's level is the board's, and the bench measures it.
- **A device check** proves both, by a reopen during a look and by a cold power-on. `AT+ID?` on `MI_00` gets no answer
  once `app_main` has run.

**On and off**
- **Only a hold of the wheel changes it.** A hold of 3 s at rest turns the Eye off or on, as in the mockup.
- **No message has an "on" field.** The machine has no path from a message to `on`.
- **Off is kept in NVS and read at boot.** A reboot, or a port open, keeps the Eye off.
- **Off during a capture** stops it at once. The Eye sends `eye.fail {ask, why:'off'}` and powers the camera and mic
  off.

**Capture**
- **It runs only on an `eye.look` for a new `ask`, while on and idle.**
  - While off, the answer is `eye.fail {ask, why:'off'}`.
  - While another `ask` runs, the answer is `eye.fail {ask, why:'busy'}`. The Eye does not queue: the host's queue
    decides the order.
- **The signal comes first.** The machine sets the red dot and the red LED, then powers the Himax or starts the mic.
- **The signal stays on** until the last `Img` or `Pcm` slice is written, or the capture fails or is closed.
- **The camera is powered only while a look or Aim runs.** At rest the Himax is unpowered.
- **`eye.close {ask, why}`** for the current `ask` stops it, with nothing more sent. For any other `ask` it is
  ignored.
- **A capture lives in PSRAM** and is freed when sent or ended. Nothing goes to flash.
- **Data is never sent for an `ask` that isn't the current one.** The machine checks the slice's `ask` against the
  current one before each send.

**Look**
- The sequence:
  1. Power the Himax, and wait for its `sscma` init (a cold start of about 2.6 s).
  2. Sample one frame, and decode the base64 to JPEG.
  3. **Turn it 180°:** decode it to pixels, rotate them, and encode it again (quality set on the bench). The sensor is
     mounted upside down. No EXIF orientation tag is used, because an agent's image reader may ignore it.
  4. Send it.

  The Himax is powered off as soon as the frame is in PSRAM. The `sha256`, size and bound apply to the turned JPEG.
- What it sends: `eye.frame.begin {ask, bytes, sha256, w, h, mime:'image/jpeg'}`, the `Img` slices (≤ 8 KiB each),
  then `eye.frame.end {ask}`.
- **Checking the frame:**
  - **`dark`:** the decoded frame's mean brightness is under a threshold.
  - **`covered`:** the frame is dark and nearly uniform.
  - Either way the frame is not sent, and the answer is `eye.fail` with that reason. The thresholds are constants set
    on the bench and tested on synthetic frames.
- **The bound:** a JPEG over 256 KiB is not sent. The answer is `eye.fail {why:'frame'}`.
- On the screen: the Looking screen shows the frame; a shutter flash, then "Sent to <agent>".

**Listen**
- `secs` is 1–30; outside that, the message is dropped.
- What it sends: `eye.sound.begin {ask, bytes, rate:16000, bits:16, ch:1}`, `Pcm` slices as it records, then
  `eye.sound.end {ask, sha256}`.
- **The sha256** goes in `eye.sound.end`, because the sound streams as it records (agreed with Builder09, #5157).
  Recording first and then sending would keep M2's `begin`, but a 30 s listen would then need about 10.7 s more on the
  cable and pass M2's bound of secs + 10 s.

**Aim**
- **Started by a wheel press at rest, while on.** The Himax powers up, and the live view, turned 180°, shows inside the
  framing guide. The dot and LED are on, as for any capture.
- **Press again for Done:** `aimed` is true, and the Aimed screen shows for 2 s, then Ready.
- **Nothing leaves the Eye during Aim.** An `eye.look` that arrives then gets `busy`.
- The live view runs at the frame rate #5153 measures.

**`eye.state {lens, aimed, on}`**
- Sent after each `welcome`, and on each change.
- **`lens`** is what the last look or Aim saw: `covered` when that frame was dark and uniform, otherwise `clear`. It
  is `unknown` before the first, because the camera has no power at rest.
- **`aimed`** lives in RAM and is false after a boot.

**The host**
- **`hello {product:'eye', fw, proto:1, caps, boot}`** is paced by the dial's `hello_pace`: every 2 s with no session,
  every 15 s with one. The host-present input is VBUS. `boot` is a random 32-bit number, drawn once per boot.
- **`welcome {proto:1}`** opens a session, and **`ping` gets `pong`**.
- **A new `welcome` stops any look or listen** (its data is dropped) and clears the asker from the screen.
- **20 s with no host frame** ends the session. A capture under way stops (`eye.fail` can't be delivered then) and is
  dropped.
- **VBUS gone** shows Unplugged.

**`eye.queue {next}`** sets the "next" pill: the first waiting agent, as "<agent> next".

**`eye.show {agent, text}`** sets the Verdict screen, shown until the next `eye.look`.
- The text is up to 60 printable ASCII characters plus ✓ and ✗; anything else is drawn as `?`.
- **A leading ✓:** a green ring and green LED for 3 s (the mockup's Pass).
- **A leading ✗:** an amber ring.
- **Otherwise:** a white ring.
- **Red stays reserved for capture.**

### The screens (412 × 412 round; the mockup's look and copy)

| Screen | When | What it shows |
|---|---|---|
| Ready | at rest, on, nothing shown | The Eye's face; "Ready"; the "next" pill when the queue has one |
| Aim | Aim running | The live view in the circle, the framing guide; "Aim at the device" / "Fit it inside the guide"; "Done" |
| Aimed | 2 s after Done | The face; "Aimed" / "Ready to look" |
| Looking | a look | Red ring and dot; "<agent> · <lab> is looking" (engine below); the frame once taken; the pill |
| Shutter | the frame taken | One soft white flash over Looking |
| Sent | after `eye.frame.end` | The frame; "Sent to <agent>" / "Whole frame", for 2 s |
| Listening | a listen | Red ring and dot; "<agent> · <lab> is listening"; a level wave; the seconds left |
| Verdict | after `eye.show` | "<agent>"; the text (two lines); the ring as above |
| Too dark | `fail dark` | "Too dark" / "Turn on the bench light" |
| Lens covered | `fail covered` | "Lens covered" / "Uncover the lens" |
| Unplugged | VBUS gone | "Unplugged" / "Plug into your Mac" |
| Eye off | off | "Eye off" / "Agents are told it's off" / "Hold to turn on" |

- **Which screen wins:**
  - Eye off covers every other screen.
  - Next comes Unplugged.
  - Then a capture running: Aim, Looking or Listening.
  - Then the last result, an error or a Verdict, which stays until the next `eye.look` or `eye.show`.
  - Then Ready.
- **No Stop button** on Looking or Listening. A wheel hold, which turns the Eye off, stops any capture.
- **The face** is a bitmap generated from the mockup's own shapes by a script with `--check`, as the Pro's pets are.
- **The live view and frames in goldens** come from a fixed synthetic test pattern, never a photo.
- **Every screen and state** gets a golden line per font, at fixed times for those that move: the shutter, the wave and
  the countdown.

### Tests that fail first

**On the host, in `test/run.sh`**
1. **The dot and LED cover every capture.** For every path through a look, a listen and Aim (finished, failed, closed,
   turned off, host gone, a second `eye.look`), the LED is red and the dot drawn from before the camera or mic
   starts, until after the last slice or the stop. The test checks the order of actions.
2. **A look while off fails as `off`.** It is a look, a listen or a second ask, from any state.
3. **Off during a look stops it.** The camera powers off, `eye.fail {why:'off'}` is sent, and no slice is sent after
   it.
4. **No host message turns the Eye on.** Every message type is sent, with every field set, including made-up `on`
   fields, at an off Eye, and it stays off. Off survives a reboot (a fake store).
5. **No data for an ask that isn't current.** Slices are checked against `eye.close` races, a new `ask` and a stale
   capture finishing late.
6. **The screen names the asker and the lab.** The Looking and Listening scenes contain the `agent` and `lab` text
   that `eye.look` sent (a scene query, as the Pro's tests do).
7. **The wire's vectors.** `scripts/gen_eye_vectors.py` writes `test/vectors/eye_wire.txt` from the message table,
   as the dial's `gen_cable_vectors.py` does, and the firmware's reader and writer pass it. M2's vocabulary test can
   read the same file. The dial's frame vectors gain an `Img` case.
8. **Goldens** for every screen, with both fonts.
9. **The camera is off at rest.** After boot, `welcome`, `eye.show` and `eye.queue`, the Himax is never powered.

**On the device, by hand on the Mac Studio, recorded in the PR**
- The image flashes and boots.
- `hello` reaches M2's devices process, which opens the Eye.
- `harness eye look` returns a JPEG; `listen 5` returns a WAV with the Pro's beep heard.
- Eye off on the wheel survives a port reopen.
- The dot and LED are seen during a look.
- The measured time per photo.

### Measures

Fixed-word `CABLE_TYPE_LOG` lines, with no name, text or content. Each line is printable ASCII, 1–200 characters, with
no colour codes. M2 drops and counts any other line (Builder09, #5157), so `ESP_LOG`'s colour is off. M2's link passes
the lines to the devices log; until then, they are read on the bench with the raw port:
- **Each look:** its outcome (`sent`, `fail-<why>`, `closed`), the capture ms, the send ms and the size in 16 KiB
  steps.
- **Each listen:** its outcome and its seconds.
- **Aim:** each run, and its length in whole seconds.
- **Off and on:** each change.
- **Unknown messages:** a count.

## Design (docs/feature-design-rules.md)

1. **Growth.** One stored record: `off` in NVS (one byte), written only on a hold. Captures live in PSRAM, at most one
   at a time: 256 KiB for a JPEG, 960 KB for a listen. Each is freed when sent, failed or closed.
2. **Concurrency.** One machine task owns all state. The UART reader, the wheel, the camera and the mic post events
   to its queue, a bounded FreeRTOS queue. Invariants:
   - at most one capture;
   - the LED is red while one runs;
   - slices only for the current `ask`.
3. **Read cost.** N/A: no reads beyond the cable.
4. **Scale.** One Eye per computer. The host bounds the asks.
5. **Compatibility.**
   - The dial and the Pro never see `eye.*`. `Img` is a new type that only an Eye sends.
   - A host older than M2 never opens `1a86:55d2`.
6. **Migration and rollback.** N/A: flashing another image erases it. The NVS `off` key is the only stored state.
7. **Audience.**
   - **The screen:** the asker's claimed name, lab and engine, and the `show` text.
   - **The cable:** the image and sound, to the host only.
   - **Logs:** fixed words and numbers.
8. **Identity.** The asker's name is what the host sent (the host spec's fact 1). Off is the person at the wheel.
9. **Failure.**
   - Each capture ends in a sent frame, an `eye.fail` or a close.
   - The screen shows the error in two lines.
   - A Himax that doesn't answer in 5 s ends the look with `eye.fail {why:'frame'}`.
10. **Platforms.** The Eye's firmware is one image. The host's platforms are M2's.

## Settled during design

**With Builder09** (M2, #5157 comment 7613650664)
- **The sound's `sha256`** goes in `eye.sound.end`.
- **`eye.fail {why:'frame'}`** covers a Himax that won't start in 5 s, or an image over 256 KiB. It maps to M2's
  `fail-frame`, exit 4.
- **The Eye's `CABLE_TYPE_LOG` lines** reach the devices log, checked first: printable characters only, and bounded in
  length.
- **One vector file:** M1 writes it, and M2's `eyeWire` spec reads it as a follow-up.

**With the leader** (#5162)
- **The Seeed parts:** the components are vendored unmodified, with the pinned commit, per-file sha256 and the license.
  The plan found `knob` unused, so two are vendored, not three.
- **Errors:** M1 detects `dark` and `covered`. `blurry` and `empty` are left to the agent, which reads the photo
  itself, so the firmware never sends them.
- **No Stop button.** A wheel hold (Eye off) stops any capture.

## Left to the planner and builder

- The file layout inside `devices/harness-eye/firmware`.
- The partition table: one factory app, sized to the image with room to grow.
- The exact Eye font sizes.
- The scene geometry, to the mockup's pixels.
- The live view's decode scale.
- The CI job that builds the image and runs `test/run.sh`, through `ci-plan.py`.
