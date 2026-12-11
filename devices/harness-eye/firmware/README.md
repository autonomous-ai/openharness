# Harness Eye firmware

The Eye is a SenseCAP Watcher (ESP32-S3) on a USB cable to a computer running Harness. An agent asks it for a photo
(`eye.look`) or a few seconds of sound (`eye.listen`), and shows a verdict on its round screen (`eye.show`). While it
captures, the screen names who asked and the LED and dot are red. A 3 s hold of the wheel turns it off, and nothing
but the wheel turns it on again.

What it is not: no Wi-Fi, Bluetooth or account; no release, no OTA and no upload. It speaks only over the cable, in
the dial's frame envelope (`A5 48 | ver | type | len | payload | crc16`). The spec is
`docs/plans/2026-12-11-eye-firmware-design.md`.

## Build

ESP-IDF 5.5.4, target esp32s3. Python 3 with Pillow bakes the fonts at build time.

```bash
export IDF_PYTHON_ENV_PATH=$HOME/.espressif/python_env/idf5.5_py3.9_env
. ~/esp/esp-idf-5.5.4/export.sh
cd devices/harness-eye/firmware
idf.py -B build -DPRO_PYTHON=/usr/local/bin/python3 set-target esp32s3 build
```

The image must fit the one `factory` partition (4 MiB, `partitions.csv`); `build/harness_eye.bin` gives its size.

## Flash

Only with the leader's word, each flash announced first: the bench Watcher is shared. `esptool` on the Watcher's
`MI_02` port, the one whose name ends in `03`:

```bash
python -m esptool --chip esp32s3 -p /dev/cu.usbmodem<serial>0103 -b 921600 write_flash @build/flash_args
```

`MI_00` (`…0101`) is the Himax's own port; once `app_main` runs, the Himax is unpowered and it answers nothing.

## Layout

- `main/core/`: the pure C: the machine (`eye_machine`, every rule), the wire, the lens check, the 180° turn, the
  log line, the router, the boot `off` rule and the wheel's filter. Compiled and tested on the host.
- `main/screens/`: one scene per screen, drawn with the Pro's compositor. Pure, tested on the host.
- `main/board/`, `main/display/`, `main/camera/`, `main/mic/`, `main/link/`, `main/store/`: the device layer.
- `main/app/` and `main/app_main.c`: the boot order and the machine's task, which runs every action.
- Shared sources are compiled where they live: the dial's `cable_frame.c`, `hello_pace.c` and `cable_json_guard.c`;
  the Pro's `terminal.c`, `pro_canvas.c`, `pod_draw.c`, `pro_frame.c` and `gen_fonts.py`.
- `components/seeed/`: Seeed's `sscma_client` and `esp_io_expander_pca95xx_16bit`, vendored unmodified at the commit
  `components/seeed/SEEED.md` pins, with each file's sha256. A change is a new pin, never an edit;
  `scripts/check_seeed.py` holds the folder to the table.

## Tests

```bash
IDF_PATH=$HOME/esp/esp-idf-5.5.4 PATH=/usr/local/bin:$PATH bash devices/harness-eye/firmware/test/run.sh
```

It runs the core's and the screens' tests, the wire's vectors, the board's safe boot over stand-ins, and the Python
checks (the fonts, the art, the Seeed pin, the log rule). `SANITIZERS=address,undefined,bounds` adds ASan.

Goldens: every screen is rendered on a synthetic pattern and hashed, never a photo. From this folder:

```bash
bash test/golden.sh --check                                          # the Mac's Helvetica
PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check  # the bundled font
python3 test/contact_sheet.py /tmp/eye-screens.png                   # every screen on one PNG, for review
```

`test/golden.sh` with no `--check` writes a new baseline, for a change that means to move a pixel.

## Log lines

Every `ESP_LOG` line goes out as a `CABLE_TYPE_LOG` frame. A line is printable ASCII, 1–200 characters, with no CR,
LF or colour codes; the Eye cuts any other to fit (`core/eye_log.c`). A line is fixed words and numbers only: never a
name, a lab, an engine, a show text, an ask id or a byte of an image or sound. `test/test_log_words.py` checks every
log call under `main/` for it, and the machine's tests check its own lines.

The machine's measures:

- `eye look sent capture_ms=<n> encode_ms=<n> send_ms=<n> size16k=<n> luma=<n> spread=<n>`
- `eye look fail-<dark|covered> capture_ms=<n> luma=<n> spread=<n>`: `luma` and `spread` are the lens check's
  measures (`core/eye_lens.h`), so its bounds are set from a bench's logs
- `eye look fail-<frame|off|busy> capture_ms=<n>`, `eye look closed`, `eye look dropped`
- `eye listen <sent|fail-off|fail-frame|fail-busy|closed|dropped> secs=<n>`
- `eye aim secs=<n>`, `eye off`, `eye on`
- `eye unknown n=<total>`, at most once per 10 s

The device layer's, each with `ESP_LOG`'s prefix (`E (<ms>) eye: `):

- `eye cam fail <ready|sample|nomem|preview|size|decode|encode>`, `eye cam stuck`
- `eye mic fail <nomem|clock|codec|read|clock off>`, `eye mic lost <n>`, `eye mic stuck`
- `eye store fail <init|open|read|write> err=<n>`
- `eye queue full n=<total>`, at most once per 10 s; `eye link too big n=<bytes>`, `eye link stuck`; `eye stdio fail`
- `eye board himax on fail`, `eye board himax off fail`, `eye panel nomem`, `eye panel timeout`
