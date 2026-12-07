# Harness Max firmware

M0, the bring-up image, for a Waveshare ESP32-P4-NANO-WIFI6-DB with the 8.8-DSI-TOUCH-A panel (480 x 1920, used
landscape as a 1920 x 480 glass). It holds the Wi-Fi coprocessor in reset and shows the Not connected screen, turned
onto the panel by the PPA. A tap draws a dot, the boot steps the backlight up three times, and a heartbeat line comes
every 10 s. It builds the Pro's compositor where it is, at the Max glass size.

M0 leaves out the cable, hello, daemon changes, Overview and every other screen, audio, the simulator, OTA and the
factory image, the bootloader hold, two-core present, Wi-Fi and Ethernet.

## Layout

- `main/app/`: the M0 loop logic (`max_m0.c`) and the Not connected scene (`max_m0_scene.c`), both host-tested.
- `main/board/`: pins, the coprocessor hold and the board lines, and the I2C bus.
- `main/display/`: the turn maths, the OTA7290B panel, the GT9271 touch, the PPA turn and the Pro's `pro_display.h`
  for the Max.
- `main/app_main.c`: hold, describe, I2C, display, and the render task.
- `test/`: host tests and the 1920 x 480 golden.

## Host tests

From this folder, with `cc` and `python3` (Pillow, for the Pro's font baker):

```
bash test/run.sh
bash test/golden.sh --check
```

`run.sh` prints five `checks passed` lines. `golden.sh --check` prints `golden: 2 screens match`; `--record` rewrites
`test/golden.txt`. The golden was recorded on macOS arm64 with Pillow 12.1.1.

## Build and flash

Only the PM builds and flashes. ESP-IDF 5.5.4:

```
. ~/esp/esp-idf-5.5.4/export.sh
idf.py -B build -DPROJECT_VER=0.0.99-dev build
idf.py -B build -p <CH343 port> flash monitor
```

The USB-C is a CH343 on UART0; the console (boot log, panic, heartbeat) is there at 115200. The image must fit
`ota_0` (0x7E0000).

## Boot log

After IDF's own lines (chip revision, PSRAM), in order:

```
board: board=harness-max board_hw=esp32-p4-nano-wifi6-db lcd=ota7290b/480x1920 touch=gt9271
board: coprocessor held in reset (GPIO54 low)
max: chip=esp32p4 rev=v<maj>.<min> cores=<n> flash=<MB>MB psram=<KB>KB psram_mode=<hex|octal|quad> psram_mhz=<n>
display: 1920x480 glass up (panel 480x1920, turned by the PPA)
touch: GT9271 @ 0x5D
max: backlight 20
max: backlight 128
max: backlight 255
max: touch x=<gx> y=<gy> panel=<px>,<py>
max: alive up=<s> frames=<n> raster_max_us=<us> frame_max_us=<us> heap=<KB> heap_min=<KB> psram=<KB> psram_min=<KB> touch=<0x5D|0x14|none>
```

- `turned by the CPU`: the PPA is not running and the CPU turns every strip.
- `touch: GT9271 @ 0x14`: the controller is at the other address.
- `display: touch not found at 0x5D or 0x14`: no touch; it is retried every 5 s and the screen still shows.
- A `touch` line comes with each touch-down. An `alive` line comes every 10 s.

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

Bench 1 is M0's only bench. The fixes after it (the I2C boot line, the CPU fallback path, the touch retry) have not
run on the board yet. The board went to the hardware team, who will bring the P4's USB-Serial-JTAG (GPIO24/25) to a
USB port; M1 (the cable to the daemon) waits for that board.
