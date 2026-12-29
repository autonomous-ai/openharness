# Harness Max M0: bring-up

Milestone M0 of the approved Harness Max roadmap (`devices/harness-max/mockup/max-roadmap-v5.md` in the main
checkout, gitignored; Diego, 2026-12-07). Firmware only: no daemon, no cable protocol, no audio.

## Goal

The first Harness Max image that runs on Diego's board, a Waveshare ESP32-P4-NANO-WIFI6-DB with the 8.8-DSI-TOUCH-A
panel (480 x 1920 native, used landscape as 1920 x 480). It proves the hardware layer and puts one v5 screen on the
glass, so M1 (hello + Overview) starts from a board that is known to work.

## Done when (on Diego's board, read by the PM from the boot log over the CH343 port)

1. It boots without a crash or a reset loop. The boot log names the chip revision, the PSRAM size and speed, and the
   flash size.
2. The panel lights, the picture is the right way up, and the v5 **Not connected** screen shows centred.
3. The backlight follows the brightness level: a boot-time sweep through three levels is visible and each step is
   logged.
4. A tap lands where the finger is: a dot is drawn under the finger, and each touch-down logs its glass point and the
   panel point it came from.
5. A heartbeat line every 10 s gives the longest raster and frame time since the last line, free internal heap and
   PSRAM (now and lowest).
6. The Wi-Fi coprocessor is held in reset, and the boot log says so.
7. In CI: Max host tests, a 1920 x 480 golden of the M0 screen, and the ESP-IDF build with the `ota_0` size check, in
   three new jobs following Tony's v4 pattern.
8. The README records the bench answers and numbers (section "Bench").

## What we know about the board

From the PM's `esptool flash-id` over the USB-C port (2026-12-07): ESP32-P4 rev v3.2, two cores at 400 MHz, 16 MB
flash. The USB-C is a CH343 (USB `1a86:55d3`) on UART0, `/dev/cu.usbmodem5C940088381` on Diego's Mac.

From Waveshare's ESP32-P4-NANO-WIFI6-DB page: the Wi-Fi coprocessor's reset is **GPIO54** (`C5_CHIP_PU`, low = reset),
the same pin v4 used for the NANO's C6. Its SDIO lines are GPIO14-19; M0 leaves them alone.

Unknown until the bench (each answered from the boot log, then written in the README): PSRAM size and mode (v4
assumes 32 MB hex at 200 MHz; a wrong pair boots to a blank screen), the touch address (0x14 or 0x5D), whether the
panel comes up through the display MCU at 0x45 as Waveshare's driver does it, orientation, and whether the
coprocessor is a C5 or a C6.

## Decisions

- **Console on UART0.** M0 has no cable, so the console (boot log, panic, heartbeat) is UART0, the CH343 the PM reads.
  How the daemon reaches the board (hand-wired GPIO24/25 or a CH343 port in the daemon) is M1's question and is
  written into M1's spec, not decided here.
- **No daemon, no cable code, no audio.** The ES8311 comes with Talk (M2) or the chime (M3), the Linux simulator with
  M1's screens, `fw_update`/OTA with M5. v4's `bench/` app is not taken: the heartbeat on the real board measures the
  same frame path.
- **One core paints, as on the Pro.** M0 uses the Pro's `pro_frame.c` unchanged: damage, then strips rasterised on the
  render task. v4 measured a full Not connected frame at 7.6 ms on one P4 core (`bench/results`, on a Pro's P4). v4's
  two-core present (`max_present.c`, four strip buffers) is taken only when a screen measures over 33 ms, with its
  tests.
- **No Pro fork.** The Max compiles the Pro's compositor where it is (`terminal.c`, `pro_canvas.c`, `pod_draw.c` and
  what they need, `pro_frame.c`, the baked fonts). v4's `pro_fork/`, `max_glass.h` force-include and
  `check_pro_forks.py` are not taken.
- **Coprocessor held from `app_main`'s first line**, as v4 did. The Pro V3 also holds it from a bootloader hook; OTA
  never writes the bootloader, so that hook only matters for the factory image (M5) and comes with it.
- **The screen's sizes.** M0 draws Not connected with what the Pro already offers, on black: the Harness tile as v5
  draws it (the Pro has no Harness icon; PM, 2026-12-07): a 72 px rounded square in `#0B0B0E` with a `#2A2A32` border
  and an "H" in `#C6AAEF` in Inter SemiBold 34 (`ph_sb_34`), drawn with the Pro's existing canvas calls, then "Not
  connected" in Inter SemiBold 48 (`ph_sb_48`) in `--dim` `#ADA6AD`; tile and text centred as one row with the v5
  40 px gap.
- **Component versions pinned exactly** (`waveshare/esp_lcd_ota7290b` and `espressif/esp_lcd_touch_gt911`, no `^`), so
  CI builds repeat. The PM's first bench build generates `dependencies.lock`; it is committed with the README's bench
  answers. The v5 frame asks 120 px and 52 px: the Max's own faces and icon size are
  M1's, with the screens that need them (a font seam in the Pro's generator, its own PR).

## Design

### 1. Pro seam: the glass size (its own pull request, first)

The Pro's compositor fixes a square 720 glass: `terminal.h` sets `HT_WIDTH` and `HT_HEIGHT` from `HT_FACE_PX`,
`pro_display.h` sets `PRO_DISPLAY_PX 720`, and `pro_frame.c` checks both axes of a damage rectangle against
`PRO_DISPLAY_PX`.

The seam:
- `terminal.h`: `HT_WIDTH` and `HT_HEIGHT` take the build's values when it sets them (`-DHT_WIDTH=1920
  -DHT_HEIGHT=480`), else `HT_FACE_PX` as today.
- `pro_frame.c`: a rectangle is checked against `HT_WIDTH` x `HT_HEIGHT`; a strip holds `HT_WIDTH * PRO_STRIP_LINES`
  pixels.
- `pro_display.h`: `PRO_STRIP_LINES` takes the build's value when it sets one, else 24. (The Max sets 12: two strip
  buffers of 1920 x 12 are 90 KB of internal RAM, the Pro's two of 720 x 24 are 68 KB.)
- Any other place in the compositor that assumes a square glass (found by the planner with a search for
  `HT_WIDTH`/`HT_HEIGHT`/`HT_FACE_PX`/`PRO_DISPLAY_PX` uses) takes the axis it means.

Review note: the review made `HT_WIDTH`/`HT_HEIGHT` the only way to set the glass (720 by default) and dropped
`HT_FACE_PX`.

The Pro's build sets nothing, so its sources, binary and goldens are unchanged: `pro-golden` and the Pro host tests pass
with no golden change. A Pro host test (red first) compiles the compositor and `pro_frame.c` at 1920 x 480 against a
fake panel and checks a whole-glass present covers every pixel once, in strips of at most `HT_WIDTH *
PRO_STRIP_LINES` pixels.

### 2. The Max tree: `devices/harness-max/firmware/`

```
CMakeLists.txt          ESP-IDF project, target esp32p4 (v4's, with the sdkconfig.defaults stamp)
sdkconfig.defaults      v4's, console on UART0, no cable or audio settings
partitions.csv          the Pro's (two 0x7E0000 app slots), so M5's OTA path is the Pro's
main/CMakeLists.txt     Max sources + the Pro's compositor and fonts where they are; -DHT_WIDTH=1920
                        -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12
main/idf_component.yml  waveshare/esp_lcd_ota7290b and espressif/esp_lcd_touch_gt911, each one exact version
main/app_main.c         hold the coprocessor, describe the board, I2C, display, render task, heartbeat
main/board/             pins_max.h, board_max.c (hold + describe), max_i2c.c       (lifted from v4)
main/display/           max_panel.c (DSI LDO, bus, OTA7290B, display MCU 0x45: 0x95 power, 0x96 level),
                        max_touch.c (GT9271 at 0x14 or 0x5D, polled), max_turn.c/.h (pure turn maths),
                        max_turn_ppa.c (PPA turn into the framebuffer), max_display.c (the Pro's pro_display.h)
main/app/max_m0.c/.h    the M0 screen, the touch dot, the backlight sweep, the heartbeat
test/                   run.sh (host tests), golden.sh + max_render.c + golden.txt
README.md               build, flash, the M0 bench checklist and its answers
```

Lifted from v4 with their tests where they have them (`test_max_turn.c`), each file read and trimmed to what M0 uses.
The board comment in `pins_max.h` names the DB board and says which numbers the bench confirmed.

### 3. Display path

`max_display.c` implements the Pro's `pro_display.h` for the turned panel:
- `pro_display_init`: strip buffers (two, internal, DMA-capable), the panel (`max_panel_open`), the framebuffer handle,
  the light on, touch opened (a missing controller is logged and retried every 5 s, as v4).
- `pro_panel_strip` / `pro_panel_submit` / `pro_panel_wait`: a submitted landscape strip is turned by the PPA straight
  into its place in the portrait framebuffer, asynchronously; `wait` blocks until it has landed (a timeout aborts, as
  the Pro). When the PPA cannot be set up or a turn fails, the CPU turns the strip (`max_turn_pixels`) and
  `esp_lcd_panel_draw_bitmap` copies it in; a log line says which path runs.
- `pro_touch_poll` / `pro_touch_read`: the GT9271's portrait point turned back to the glass (`max_turn_touch`), one
  finger only, as the Pro's contract says.
- `pro_display_set_brightness` (floored at 20) and `pro_display_power` write the display MCU's level register.

`MAX_TURN_FLIPPED` in `max_turn.h` flips picture and touch together by 180 degrees; the bench sets it if the picture is
upside down (one-line commit).

### 4. The M0 app (`max_m0.c`)

One render task on core 1 (the Pro's priority and stack sizes as reference):
- Builds the Not connected scene once (pure function `max_m0_scene(scene, dot)`, shared with the host golden).
- Polls touch every 10 ms. On touch-down and while the finger moves, the dot (a 24 px lavender `#C6AAEF` disc) is put
  under the finger and the scene presented; the dot stays after the finger lifts. Each touch-down logs
  `touch x=<glass x> y=<glass y> panel=<px>,<py>`.
- After the first frame: the light steps 20, 128, 255, one second each, each logged `backlight <level>`, and stays at
  255.
- The heartbeat every 10 s: `alive up=<s> frames=<n> raster_max_us=<us> frame_max_us=<us> heap=<KB> heap_min=<KB>
  psram=<KB> psram_min=<KB> touch=<addr|none>`. The maxima reset after each line. Numbers only: no content, no
  identifiers.

The dot and the sweep are bring-up aids: M1 replaces `max_m0.c` with the Overview and the cable's brightness, and
removes them in that pull request.

### 5. Boot log

`app_main` logs, in order: the board line (`board=harness-max board_hw=esp32-p4-nano-wifi6-db lcd=ota7290b/480x1920
touch=gt9271`), the coprocessor line (`coprocessor held in reset (GPIO54 low)`), the chip revision and PSRAM and flash
sizes (from IDF's own lines plus one summary line), the glass line (`1920x480 glass up (panel 480x1920, turned by the
PPA|CPU)`), the touch line (`GT9271 @ 0x14` or `touch not found at 0x14 or 0x5D`), then the sweep and the heartbeats.

### 6. Failures

- I2C bus, panel or framebuffer missing: logged by name and the boot aborts (a dark board with a named log line is
  the M0 answer; the board reflashes over the CH343).
- Touch missing: logged, retried every 5 s, the screen still shows.
- PPA unavailable or a turn failing: logged once, the CPU turns from then on.
- A wedged task: the task watchdog reboots (10 s, as the Pro).

## Testing

- **Pro seam (first commit):** the 1920 x 480 compositor host test, red first; the Pro's `test/run.sh` and `golden.sh --check`
  unchanged.
- **Host (`devices/harness-max/firmware/test/run.sh`):** the turn (every corner, the inverse, a rectangle, pixels,
  flipped and not), the heartbeat's window (maxima reset per line), the M0 scene (the dot clamps at the glass edges,
  the row is centred).
- **Golden:** `golden.sh --check` renders the M0 scene with and without a dot to 1920 x 480 and compares hashes;
  `--record` writes `golden.txt`. Recorded on macOS as the Pro's.
- **IDF build:** CI only (the PM builds locally for the bench); the image must fit `ota_0`.
- **Bench:** the PM builds and flashes the final head through the CH343 and sends the boot log; Diego looks at the
  glass. Each flash with the PM's go.

## CI

As in v4's diff of `.github/workflows/ci.yml` and `scripts/ci-plan.py`:
- scope `max`; `SUBCOMPONENTS["devices/harness-max/"] = "max"`; `DEPENDS["max"] = ("devices/harness-pro/",)`, since the
  Max builds the Pro's compositor;
- `max-host-checks` (ubuntu, clang as `firmware-checks`), `max-firmware-build` (`espressif/idf:v5.5.4`, build plus
  `ota_0` size check), `max-golden` (macOS, as `pro-golden`);
- all three in `ci/required`'s needs; `scripts/tests/test_ci_plan.py` covers the new scope.

## Pull request

One pull request (PM, 2026-12-07). The Pro seam (section 1) is its first commit and the plan's first task: Pro goldens
unchanged, Pro host tests green, and the PM builds the Pro's IDF image before and after the seam; its size must be the
same or differ negligibly (numbers in the PR body).

## Bench steps for facts not yet measured

- **GPIO54 holds the coprocessor.** The pin comes from Waveshare's page, not a measurement. On the bench the PM reads
  the boot log for the hold line and, if a meter is at hand, the board's current with the hold and without it. If
  GPIO54 does not hold it, the pin is fixed within M0.

## Out of scope

Cable, hello, daemon changes, Overview and every other v5 screen, audio, the simulator, OTA and the factory image, the
bootloader hold, two-core present, Wi-Fi or Ethernet.
