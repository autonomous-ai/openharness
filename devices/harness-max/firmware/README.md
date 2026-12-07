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
idf.py -B build -p <CH343 port> -b 115200 flash monitor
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
touch: GT9271 @ 0x14
max: backlight 20
max: backlight 128
max: backlight 255
max: touch x=<gx> y=<gy> panel=<px>,<py>
max: alive up=<s> frames=<n> raster_max_us=<us> frame_max_us=<us> heap=<KB> heap_min=<KB> psram=<KB> psram_min=<KB> touch=<0x14|0x5D|none>
```

- `turned by the CPU`: the PPA is not running and the CPU turns every strip.
- `touch: GT9271 @ 0x5D`: the controller is at the other address.
- `display: touch not found at 0x14 or 0x5D`: no touch; it is retried every 5 s and the screen still shows.
- A `touch` line comes with each touch-down. An `alive` line comes every 10 s.

## Upside down

If the picture is upside down, set `MAX_TURN_FLIPPED` to 1 in `main/display/max_turn.h`. It turns picture and touch
together by 180 degrees.

## Bench

The PM's bench on Diego's board fills these in.

- PSRAM size, mode and speed: not measured yet.
- Touch address (0x14 or 0x5D): not measured yet.
- Panel up through the display MCU at 0x45: not measured yet.
- Orientation (`MAX_TURN_FLIPPED`): not measured yet.
- Coprocessor, C5 or C6 (module marking): not measured yet.
- GPIO54 hold (log line; current with and without, if metered): not measured yet.
- App size and % of `ota_0`: not measured yet.
- First full frame's `frame_max_us`: not measured yet.
- Heap and PSRAM lows after 10 minutes: not measured yet.
- `dependencies.lock`: not committed yet. The PM's first bench build writes it and it is committed with these answers.
  Until then `main/idf_component.yml` pins `waveshare/esp_lcd_ota7290b` 2.0.0 and `espressif/esp_lcd_touch_gt911` 1.2.1
  exactly.
