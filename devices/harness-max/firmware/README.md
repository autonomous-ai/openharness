# Harness Max firmware

M1, the hello and the Overview, for a Waveshare ESP32-P4-NANO-WIFI6-DB with the 8.8-DSI-TOUCH-A panel (480 x 1920,
used landscape as a 1920 x 480 glass). It speaks the Pro's cable over the P4's USB-Serial-JTAG: the hello says
`board:"max"` and offers no update. The bar shows the computer's agents for the shown app, three to a page, with their
pets and states; a tap opens the agent on the computer and a sideways swipe moves a page. With no session it shows
Not connected; with a session and no agents, No agents yet. The Wi-Fi coprocessor stays in reset.

M1 leaves out the agent page and Talk (M2), Needs you cards, the bell, toasts and the chime (M3), Apps and recap (M4),
OTA and the factory image (M5), screen sleep, following the computer's focus, held questions, Wi-Fi and Ethernet.

## Layout

- `main/app/max_app.c`: the cable's callbacks, the render and touch tasks, brightness and the log lines.
- `main/app/max_feed.c`: the cable's callbacks into the Pod model, the order by need, the pages and the library sweep.
- `main/app/max_view.c`: Not connected, No agents yet and the Overview, and where each cell was drawn.
- `main/app/max_gesture.c`: one finger to a tap or a swipe.
- `main/app/max_beat.c`: the heartbeat's 10 s window and its `alive` line.
- `main/app/max_app_icons.c`, `max_fonts.h`: the 104 px app icons (committed) and the Max's faces (baked at build).
- `main/board/`: pins, the coprocessor hold and the board lines, and the I2C bus.
- `main/display/`: the turn maths, the OTA7290B panel, the GT9271 touch, the PPA turn and the Pro's `pro_display.h`
  for the Max.
- `main/app_main.c`: hold, describe, settings, I2C, display, the app, the cable, and the update confirm.
- `test/`: host tests and the 1920 x 480 goldens.

The Pro's cable, compositor, Pod model, pets and settings are compiled where they are (`main/CMakeLists.txt`).

## Host tests

From this folder, with `cc` and `python3` (Pillow, for the Pro's font baker):

```
bash test/run.sh
bash test/golden.sh --check
```

`run.sh` prints seven `checks passed` lines and two Python `OK`s. `golden.sh --check` prints
`golden: 4 screens match` (unlinked, empty, page1, page2); `--record` rewrites `test/golden.txt`.

## Build and flash

Only the PM builds and flashes. ESP-IDF 5.5.4:

```
. ~/esp/esp-idf-5.5.4/export.sh
idf.py -B build -DPROJECT_VER=0.0.99-dev build
idf.py -B build -p <USB-Serial-JTAG port> flash monitor
```

The console (boot log, panic, heartbeat) is on the USB-Serial-JTAG, the port the cable speaks on, as on the Pro: plain
text while no daemon listens, framed during a session. The image must fit `ota_0` (0x7E0000).

## Boot log

After IDF's own lines (chip revision, PSRAM), in order:

```
board: board=harness-max board_hw=esp32-p4-nano-wifi6-db lcd=ota7290b/480x1920 touch=gt9271
board: coprocessor held in reset (GPIO54 low)
max: chip=esp32p4 rev=v<maj>.<min> cores=<n> flash=<MB>MB psram=<KB>KB psram_mode=hex psram_mhz=<n>
display: 1920x480 glass up (panel 480x1920, turned by the PPA)
touch: GT9271 @ 0x5D
max: backlight <level>
```

- `max: backlight <level>`: the stored brightness, 220 when none. The same line comes each time the daemon sets it.
- `turned by the CPU`: the PPA is not running and the CPU turns every strip.
- `touch: GT9271 @ 0x14`: the controller is at the other address.
- `display: touch not found at 0x14 or 0x5D`: no touch; it is retried every 5 s and the screen still shows.

## Log lines

```
max: alive up=<s> frames=<n> raster_max_us=<us> frame_max_us=<us> heap=<KB> heap_min=<KB> psram=<KB> psram_min=<KB> touch=<0x5D|0x14|none> session=<0|1> seq_gaps=<n> corrupt=<n> discarded=<n> isr_rx=<n> ring_drop=<n>
max: open sent
max: open not sent (link busy)
max: stack touch=<B> render=<B>
max: page <p>/<n>
max: update offer refused (no update screen until M5)
```

- `alive` comes every 10 s. `session` is 1 while a daemon is connected; `seq_gaps`, `corrupt`, `discarded`, `isr_rx`
  and `ring_drop` are the cable's counts. The frame maxima restart with each line.
- `open sent` or `open not sent (link busy)` follows a tap on an agent. No agent id is logged.
- `stack` comes once, after the first `open sent`: the bytes the touch and render tasks' stacks have never used, to
  size `TOUCH_STACK` and `RENDER_STACK` in `max_app.c` from.
- `page <p>/<n>` follows a swipe that moved the page.
- `update offer refused ...` is a warning: no daemon should offer an update in M1.

## Upside down

If the picture is upside down, set `MAX_TURN_FLIPPED` to 1 in `main/display/max_turn.h`. It turns picture and touch
together by 180 degrees.

## Bench

Bench 1, 2026-12-07, on Diego's board: image d88993a5b0, built by the PM with ESP-IDF 5.5.4 as 0.0.99-dev, flashed
over the CH343. `dependencies.lock` comes from this build.

- Build: 0 warnings. `harness_max.bin` 0x76690 (94% of `ota_0` free); bootloader 0x54d0.
- Chip: rev v3.2; flash 16 MB.
- PSRAM: 32 MB, hex (AP 256 Mbit), 200 MHz; memory test OK.
- Boot: no E or W lines, no panic, no reset in 35 s.
- Coprocessor: `coprocessor held in reset (GPIO54 low)`. Current not measured yet. C5 or C6 (module marking): not
  checked yet.
- Glass: `1920x480 glass up (panel 480x1920, turned by the PPA)` 2626 ms after boot, so the panel comes up through the
  display MCU at 0x45. Right way up (Diego looked): `MAX_TURN_FLIPPED` stays 0.
- Screen: Diego saw the H tile and "Not connected".
- Touch: the GT9271 answers at 0x5D, not 0x14. Taps land under the finger (Diego). Six or more fingers read as a
  lift: the GT911 driver drops reports over 5 points.
- Backlight: `backlight 20`, `128`, `255` logged 1 s apart. Not yet checked by eye.
- First heartbeat: `raster_max_us=10946 frame_max_us=18695`, one full Not connected frame, under 33 ms. Heap 447 KB
  (low 430), PSRAM 29794 KB free.
- Heap and PSRAM lows after 10 minutes: not measured yet.

Bench 2, 2026-12-07: image df1ea2c6ac (the review fixes), on the same board after the hardware team brought the P4's
USB-Serial-JTAG (GPIO24/25) to a USB port. The Mac sees it as `USB JTAG_serial debug unit` (303a:1001); flashed and
read over that port (4/4 hashes verified). The console also comes out there, as on the Pro.

- Boot: `rst:0x17 (CHIP_USB_UART_RESET)`; no E or W lines (the `i2c.master` error is gone), no panic.
- Same board, chip, PSRAM and coprocessor lines as bench 1; glass up through the PPA at 2605 ms; `GT9271 @ 0x5D`;
  `backlight 20`, `128`, `255`.
- First heartbeat: `raster_max_us=10951 frame_max_us=18680`, heap 447 KB (low 430), PSRAM 29794 KB free.
- The daemon opened the port, read console text and no frames, and left it alone ("not a Harness dial"), as expected
  for M0.

Not run on the board yet: the CPU fallback path (the PPA came up) and the touch retry (touch answered).

## Bench M1

Not run yet. Each item: not measured yet.

- Build: size and % of `ota_0`.
- Boot before any daemon: M0's lines, then `max: backlight 220` or the stored level; no `Guru Meditation`, `abort()`
  or second `rst:` over the whole bench. Harness tile and Not connected, centred.
- Hello, from the daemon log: `board max` with no `ota`, and `not offering firmware` once.
- `alive` during a session: `session=1 seq_gaps=0 ... ring_drop=0`.
- 10 minutes with an agent working: `seq_gaps` and `ring_drop` stay 0; first and last `isr_rx` and `discarded`; any
  `resync` with its time; the `alive` heap and PSRAM lows.
- The glass: the Overview three to a page, the app column, rails, chips and pets as v5, the working clock ticking,
  a swipe to `max: page 2/<n>`, and No agents yet with the agents closed.
- A tap: `max: open sent`, and the agent comes to the front on the Mac; then `max: stack touch=<B> render=<B>`.
- Unplug and replug: Not connected, then the Overview again within a few seconds.
- Desktop: listed as Harness Max, Brightness alone, and a move logs `backlight <level>`.
