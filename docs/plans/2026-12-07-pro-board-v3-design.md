# Harness Pro firmware on board V3 (PCB_LCD_ESP32P4_V3)

Status: draft for the PM's review. Branch `feat/pro-board-v3`. Size: full.

## Goal

The Harness Pro hardware is final: board PCB_LCD_ESP32P4_V3 (schematic 2026-11-06). The Pro firmware on main
(`devices/harness-pro/firmware`) must run correctly on it, so the factory can flash an image built from main (a plain
X.Y.Z version, which the daemon then keeps current over OTA).

Done when: an image built from this branch, on a V3 board, takes voice through the microphones, reads the side
button, never drives GPIO1, switches the AXP2101's chargers off at every boot (and says so in the boot log), holds the
ESP32-C5 in reset from the bootloader on, and runs a real daemon session and an OTA update; and a script turns a
release build into one merged image for the factory to write at 0x0.

## Decisions (Diego, 2026-12-07, through the PM)

1. **V3 only.** No runtime board detection, no support for the earlier boards (V1/V2). The IP5306, PWR_HOLD and VBAT
   divider definitions go; the pin map is V3's, fixed at build time.
2. **Accepted consequence.** The three dev units (MAC ...63:7D, ...64:61, ...64:86, IP5306 boards) run `harness-pro`
   0.1.18 from OTA. Once a release carries this change, the daemon offers it to them too: on those boards the
   microphones (GPIO46 there) and the side button (GPIO2, active-low there) stop working, and GPIO1 (their PWR_HOLD)
   is no longer driven low. That is accepted. They still boot and paint (nothing else on them moved), so the OTA
   confirms and does not roll back.
3. **OTA key and hello unchanged.** `hw` stays `"harness-pro"`, the key stays `harness-pro`, nothing in `cli/` changes.
   The daemon picks the Pro's key from `board:"pro"` + `ota:"v1"` (`cli/src/cable/fwPush.ts` `otaKeyFor`), not from
   `hw`, so a new `hw` would not keep the image off the old units anyway; that would need a new key, a second image and
   a `cli/` change, for three dev units whose loss is accepted. No `rev` field either: with one board there is nothing
   to tell apart, and the daemon reads no such field.
4. **Factory image.** The factory writes an image built from main, once there is a stable release. This branch adds the
   script that makes it; it releases nothing.

## What V3 changed, and what the firmware does about it

Source: the hardware team's package `~/Downloads/HarnessPro-Final-v1.0.2-v3/` (their `firmware/` is the Pro code of
commit 826045f939 plus V3 changes in `main/app_main.c`, `main/board/*` and `bootloader_components/c5_hold/`). The
files they changed are identical on main and at 826045f939, so their board changes carry over. Their UI changes
(Lead/Swarm, `test_ph_glue.c`) are older than main and are not taken.

| Item | V1/V2 (main today) | V3 | Firmware on V3 after this change |
|---|---|---|---|
| Power | IP5306 (0x75) + PWR_HOLD latch on GPIO1 + VBAT divider on GPIO20 | AXP2101 PMIC (0x34), no latch | GPIO1 left alone; AXP2101 chargers off at boot |
| GPIO1 | PWR_HOLD, driven low by `power_hold_init()` | TUSB320 INT_N (open-drain) | Plain input, no pull, **never an output** |
| GPIO3 | WS2812 | AXP2101 IRQ (open-drain) | Plain input, no pull |
| Side button | GPIO2, active-low, internal pull-up | GPIO6 (BT_PWR, Q8 drain + R35 10k pull-up), **active-high** | GPIO6, no internal pull, 1 = pressed |
| Mic data (ES7210 SDOUT1) | GPIO46 | GPIO49 (GPIO46 = QMI8658 IMU interrupt) | `BSP_I2S_DIN` = 49 |
| WS2812 LED | GPIO3 | GPIO20 | Pin map only: the firmware does not drive the LED (it never did) |
| Haptic | GPIO28 | GPIO47 (CN4, not fitted) | Pin map only: not driven (it never was) |
| USB2 VBUS switch (SY6280) | none | GPIO50, high = on | Driven low (off) at boot, level set before the pin becomes an output |
| USB-C controller TUSB320 | none | 0x47, INT_N GPIO1, ID GPIO0 | Only INT_N is touched (as an input); listed in the header comment |
| IMU QMI8658 | none | 0x6B, INT GPIO46 | Not used; listed in the header comment |
| microSD power | always on | GPIO45, low = on (10k pull-down) | Untouched (the firmware has no SD code); header comment |
| LCD TE | none | GPIO2 | Not used; header comment |
| ESP32-C5 enable | GPIO13 low = reset, from `app_main` | same pin | Also held low from a bootloader hook (`bootloader_after_init`) |

Unchanged on V3 (no line of the vendor diff touches them): I2C bus (SDA 7 / SCL 8), LCD and touch pins, the rest of
I2S, the PA enable, the ES7210 TDM slot order, the SD bus pins, GPIO13.

## Design

All changes are in `devices/harness-pro/` (firmware, its scripts and tests, the README), plus one step of the
`pro-firmware-build` CI job. One image, one board.

### 1. Pin map (`main/board/pins_pro.h`)

V3 values, from the vendor's V3 `pins_pro.h`. One rule: a new define only for a pin or address the firmware touches;
the defines that exist today are kept and carry V3's numbers. So:

- Removed: `BSP_IP5306_I2C_ADDR`, `BSP_PWR_HOLD`, `BSP_VBAT_ADC_GPIO`, `BSP_VBAT_DIVIDER`.
- Added: `BSP_AXP2101_I2C_ADDR` (0x34), `BSP_AXP2101_IRQ` (3), `BSP_TUSB320_INT` (1), `BSP_USB2_HOST_EN` (50),
  `BSP_PWR_BTN_ACTIVE` (1).
- Changed: `BSP_PWR_BTN` 2 → 6, `BSP_I2S_DIN` 46 → 49, `BSP_WS2812_IO` 3 → 20, `BSP_HAPTIC_IO` 28 → 47.
- The header comment names the board (PCB_LCD_ESP32P4_V3, schematic 2026-11-06), lists what moved since the earlier
  board (one line each, so a reader of an old log can map it), and lists V3's parts the firmware does not use, with
  their pins, as text: TUSB320 at 0x47 (ID on GPIO0), QMI8658 at 0x6B (INT on GPIO46), microSD power GPIO45 (low = on),
  LCD TE GPIO2, BOOT key GPIO35, the C5 boot straps GPIO51-53. It says GPIO1 must never be driven.

### 2. Board table (`main/board/board.h`, `board_pro.c`)

`board_describe()` says `board=harness-pro rev=v3 touch=gt911 pmic=axp2101 lcd=st7703/720x720`. The `has_pmic` field
goes: nothing reads it, and its comment (IP5306) is wrong on V3. `hw` stays `"harness-pro"`.

### 3. Power (`main/board/power.h`, `power_pro.c`, new `axp2101.c/.h`)

- `power_hold_init()` (first line of `app_main`, before logging, NVS, display or I2C): GPIO1 (TUSB320 INT_N) and GPIO3
  (AXP2101 IRQ) become plain inputs with no internal pulls, through `gpio_config` so the LP pad GPIO1 is taken over as
  digital; GPIO50 gets level 0 first, then becomes an output. No pin is ever set as an output at GPIO1. The function
  keeps its name (callers and the boot order stay); its comment says what it does on V3. Name stays because renaming
  would be a second change with no behavior.
- `power_init()`: adds the AXP2101 at 0x34 on the shared bus (`board_i2c_get()`, 400 kHz, 50 ms timeouts) and calls
  `axp2101_chargers_off()` (below), logs the line it formats (`I` when the result is off, `W` otherwise), and returns
  `true` only when the result is `AXP_CHG_OFF`. No bus or a failed add: a `W` line (`no I2C bus; AXP2101 not set` /
  `AXP2101 add failed`) and `false`. Boot goes on in every case. Idempotent: the second call returns the first result.
- Nothing else of the PMIC is written: battery detection (REG 0x68), the fuel gauge (REG 0x18 bit 3), the watchdog
  bit (bit 0) and every rail stay at their OTP values (the hardware team's reason: with detection off the PMIC may take
  a missing cell as present and apply its low-battery power-off). No cell is fitted, so each unplug is a full power
  loss and the write is repeated at every boot.
- `axp2101.c/.h` (new, pure, no ESP-IDF include) holds the register logic, so it is host-tested on a fake register
  file:
  ```c
  typedef struct {
      bool (*read)(void *ctx, uint8_t reg, uint8_t *val);    // true on success
      bool (*write)(void *ctx, uint8_t reg, uint8_t val);
      void *ctx;
  } axp_bus_t;
  typedef enum { AXP_NO_PMIC, AXP_CHG_OFF, AXP_CHG_NOT_OFF } axp_result_t;
  // Checks the chip id, clears REG 0x18 bits 1-2, reads it back; formats one log line into `line`.
  axp_result_t axp2101_chargers_off(const axp_bus_t *bus, char *line, size_t n);
  ```
  - Chip id: REG 0x03 must read 0x4A. A failed read or another value is `AXP_NO_PMIC`, nothing is written, and the
    line is `AXP2101 not answering at 0x34 (id=0x<hh>)` (`id=?` when the read failed).
  - REG 0x18: read; if bit 1 or 2 is set, write the value with both cleared, then read again. Cleared on the final read
    is `AXP_CHG_OFF`; a failed read or write, or a bit still set, is `AXP_CHG_NOT_OFF`. Bits 0 and 3-7 are written back
    as read. Already clear: no write.
  - Status, for the line only: REG 0x00 bit 5 = VBUS good, bit 3 = battery present; REG 0x01 bits 6:5 = charge state
    (00 standby, 01 charging, 10 discharging). A failed status read prints `?` for its fields.
  - The line: `AXP2101 id=0x4A vbus=1 batt=0 chg=0 reg18=0x08; chargers off` (or `chargers NOT off`, with `reg18=?`
    when it could not be read).
- `power_is_charging()` goes: nothing calls it (main returns a constant `false` today), and on V3 with the chargers
  off it has nothing to say. `power.h` keeps `power_hold_init()` and `power_init()`.

### 4. Side button (`main/board/ptt_pro.c`, `pro_button_filter.h`)

GPIO6, input, no internal pull (the board drives both levels: Q8 holds it low at rest, R35 pulls it high on a press).
The raw level becomes "down" through one helper in `pro_button_filter.h`, next to the filter it feeds and pure like
it: `pro_button_raw_down(int level, int active_level)` = `level == active_level`. `ptt_pro.c` passes `BSP_PWR_BTN_ACTIVE`
and sets the internal pull-up only when the active level is 0 (so it is off on V3). Debounce, the noise quarantine, the
press and the 0.8 s hold are unchanged.

### 5. Microphones

`audio_capture.c` already takes `BSP_I2S_DIN`; the pin map change moves it to GPIO49. The TDM slot order is the V1
measurement (slot 0 MIC1, 1 MIC3, 2 MIC2); the vendor's V3 firmware keeps it, but it is not yet measured on V3, so the
bench steps check voice (below).

### 6. ESP32-C5 held from the bootloader (`bootloader_components/c5_hold/`, new)

The vendor's `c5_hold.c` as it is: `bootloader_after_init()` sets GPIO13 to 0, takes the LP pad as digital, selects the
GPIO function, connects `SIG_GPIO_OUT_IDX`, then enables the output, so the pin never drives high. Registered with
`WHOLE_ARCHIVE` (the hook is a weak reference; `wdt_pc`'s `bootloader_hooks_include` keeps only its own object).
`wdt_pc`'s `bootloader_before_init()` is untouched. `app_main` still calls `board_pro_hold_coprocessor()`.

OTA writes only the app, never the bootloader, so the hook reaches a board only through a USB flash (`flash.sh`) or the
factory image; a board updated over the air keeps holding the C5 from `app_main` as today. On V3 factory units that is
every unit, since the factory writes the merged image.

CI's `pro-firmware-build` job (`.github/workflows/ci.yml`) gets one more step: the bootloader ELF it builds must
define `bootloader_after_init` (the IDF toolchain's `nm`), so a dropped `WHOLE_ARCHIVE` fails the PR instead of a bench.
That one step is the whole CI change. Touching `ci.yml` means the PR body carries the local-checks receipt that
`process-checks` reads, written before the push that needs CI.

### 7. `app_main.c`

Only the first comment changes (no latch on V3; `power_hold_init` parks the V3 pins). The order stays:
`power_hold_init()`, `board_pro_hold_coprocessor()`, `last_words_boot()`, `board_detect()`, `power_init()` (which now
creates the I2C bus first, as `board_i2c_get()` is lazy), then as today.

### 8. Factory image (`scripts/factory_image.py`, new; README section)

`python3 -I scripts/factory_image.py BUILD_DIR` turns a release build (`upload-firmware.sh` builds into
`build-release/`) into `BUILD_DIR/harness-pro-<version>-factory.bin`, one file to write at 0x0 on an erased chip. It:

- reads `BUILD_DIR/flash_args` as ESP-IDF writes it: a first line of flash options (`--flash_mode ...`), then one
  `<offset> <path>` line per part, the path relative to the build dir, in no fixed order. It refuses unless the parts
  are exactly the bootloader at 0x2000, the partition table at 0x8000, `ota_data_initial.bin` at 0xf000 and
  `harness_pro.bin` at 0x20000 (as `partitions.csv` and `flash.sh` lay them out), each present and non-empty;
- refuses unless the app passes the checks `upload-firmware.sh` already makes (chip ESP32-P4, minimum chip revision
  v3.0, project `harness_pro`, plain X.Y.Z version), by running `upload-firmware.sh --check-only <app>`, so there is one
  check. In the module the check is a function parameter (`make(build_dir, check_app)`), the real one by default, so
  the test passes a fake and runs offline, with no esptool and no setting;
- refuses unless the bootloader's image header has chip id 18 (ESP32-P4: 16-bit little-endian at bytes 12-13);
- takes the version from the app's description (`esp_app_desc_t.version`, offset 0x30 of the app file);
- writes the parts at their offsets with 0xFF in the gaps (what an erased flash holds), ending at the app's last byte,
  and prints the file, its size, its sha256 and the version. It merges by hand rather than with `esptool merge-bin`
  (which the hardware team used and which gives the same bytes) so that the layout and the merge are tested offline.

It builds nothing, flashes nothing and uploads nothing. The README's new "Factory image" section says how the
factory writes it (`esptool --chip esp32p4 erase-flash`, then `write-flash 0x0 <file>`), that the version is the one
published to the `harness-pro` OTA key, and that units on the vendor's `1.0.2-v3` image never receive OTA (the suffix)
and must be rewritten.

### 9. Docs

`devices/harness-pro/README.md`: the flash warning loses the power latch (V3 has none: an image the ROM refuses no
longer switches the board off), the board line names V3, the layout line for `firmware/main/board/` says "board pins,
I2C, the AXP2101 chargers, the C5 held in reset, the side button" (no latch), the factory section above.
`flash.sh`: its header comment names the V3 board and MAC instead of the old unit's; its MAC allowlist: the
three old units go (the image would break their mic and button) and the V3 bench unit comes in: `e8:f6:0a:ef:2f:ce`
(Diego's board, the first MAC in the hardware team's notes, read from the daemon log of 2026-12-07). The chip line
stays `ESP32-P4 (revision v3.2)`; `flash.sh` reads the chip id before it writes, so a V3 module of another revision is
refused with exit 2 and nothing written (then the line is changed to what that read says, in a commit).

## Tests (host, red first)

All under `devices/harness-pro/firmware/test/`, wired into `run.sh`. New host stubs in `test/host_esp/` (none exist
today for these): `sdkconfig.h` (defines `CONFIG_IDF_TARGET_ESP32P4`, which `board_pins.h` requires), a recording
`driver/gpio.h` (`gpio_config`, `gpio_set_level`, `gpio_config_t`, the mode and pull enums), `driver/i2c_master.h`
(types and the calls `power_pro.c` makes, only enough to compile it), `esp_check.h` (`ESP_ERROR_CHECK`), and for the C5
test recording `hal/gpio_ll.h` (with a `GPIO` instance), `hal/rtc_io_ll.h`, `esp_rom_gpio.h` and `soc/gpio_sig_map.h`.
A test that links `power_pro.c` provides its own `board_i2c_get()`.

1. **Pin map** (`test_board_v3.c`): `BSP_I2S_DIN` 49, `BSP_PWR_BTN` 6 with `BSP_PWR_BTN_ACTIVE` 1, `BSP_TUSB320_INT`
   1, `BSP_AXP2101_IRQ` 3, `BSP_USB2_HOST_EN` 50, `BSP_AXP2101_I2C_ADDR` 0x34, `BSP_WS2812_IO` 20, `BSP_HAPTIC_IO` 47;
   `BSP_PWR_HOLD`, `BSP_IP5306_I2C_ADDR`, `BSP_VBAT_ADC_GPIO` and `BSP_VBAT_DIVIDER` not defined; `board_describe()`
   names `rev=v3` and `pmic=axp2101`; `board()->name` is `harness-pro`.
2. **Safe pins** (`test_power_pins.c`): after `power_hold_init()`, GPIO1 and GPIO3 were configured input-only with no
   pulls, GPIO1 was never in an output mask and never had a level set, and GPIO50's level 0 was set before its output
   config.
3. **AXP2101** (`test_axp2101.c`, fake register file): id 0x4A and REG 0x18 = 0x0F → one write of 0x09, read back,
   `AXP_CHG_OFF`; already clear → no write; bits 0 and 3-7 kept; wrong id and failed id read → nothing written,
   `AXP_NO_PMIC` and its line; a failed REG 0x18 read, a failed write, and a read-back still set → `AXP_CHG_NOT_OFF`;
   the formatted line's fields, including `?` for a failed status read.
4. **Button polarity** (added to the existing filter test if there is one, else `test_pro_button.c`):
   `pro_button_raw_down(1, 1)` is down, `pro_button_raw_down(0, 1)` up, `pro_button_raw_down(0, 0)` down; a held
   level 1 with active level 1 through the filter becomes a press after the 80 ms debounce.
5. **C5 hook** (`test_c5_hold.c`): on GPIO13, level 0 is set before the output is enabled, and the pad is made digital
   and connected to `SIG_GPIO_OUT_IDX` before the output is enabled.
6. **Factory image** (`test_factory_image.py`, offline, synthetic parts in a temp build dir, a fake `check_app`): parts
   land at their offsets with 0xFF fill and the file ends at the app's last byte; `flash_args` in any line order is
   read the same; a missing part, an empty part, a wrong offset, an extra part, a bootloader whose chip id is not 18,
   and an app the check refuses are each refused with a reason and no output file.
7. **CI**: the `nm` step for `bootloader_after_init` (section 6) runs on the PR's own CI.

The goldens (`test/golden.txt`, `golden-liberation.txt`) do not change: no screen is touched. `test_pro_hello.py` does
not change: the hello is the same.

## Builds and the bench (the PM runs them; each flash needs Diego's yes at that moment)

The child builds nothing with ESP-IDF and touches no device. The PR's CI (`pro-firmware-build`) builds the image,
checks the app fits ota_0 and, with this change, that the bootloader carries `bootloader_after_init`. The PM builds the
bench images below and puts the app size in the PR.

Bench steps on Diego's V3 board, numbered for the PM. A step marked **[Diego's yes]** stops Diego's daemon, changes how
it runs, or writes the board's flash: ask him right before it. `flash.sh` stops the daemon itself and starts it again
at its end. Steps with no mark use the board and the daemon as they are.

1. **[Diego's yes]** First flash, by hand. The board runs the hardware team's `1.0.2-v3` (MAC E8:F6:0A:EF:2F:CE); its
   suffix means the daemon never offers it an image. Build with `-DPROJECT_VER=0.0.99-pod` (a dev version the daemon's
   OTA leaves alone) and flash with `flash.sh` (its allowlist has the MAC). If `flash.sh` refuses the chip revision,
   stop and report what its `chip-id` read printed.
2. **[Diego's yes]** Boot log: stop the daemon (it holds the port), open the serial monitor first, then press RESET.
   Expect `board=harness-pro rev=v3 ...` and `AXP2101 id=0x4A vbus=1 batt=0 chg=0 reg18=0x..; chargers off`, with
   bits 1-2 of reg18 clear. Unplug, plug in again, repeat: still `chargers off` (the PMIC lost its setting with the
   power and the firmware wrote it again). Close the monitor; `harness start` (no extra environment) brings the daemon
   back.
3. Side button (GPIO6): a tap goes home or stops, a 0.8 s hold toggles the screen; ten taps in a row each act once.
   (The long hold is step 10.)
4. Voice: tap to talk, say a sentence, check the daemon's transcript is right and not quiet or garbled (checks GPIO49
   and the TDM slot order on V3).
5. LED and haptic: the firmware does not drive them; record what the LED shows (expected: whatever the board leaves
   it at, as before).
6. Real daemon session: Pets home, agents and tabs arrive, a Needs you card shows and its tap works, for at least 10
   minutes, with no link errors in the daemon log.
7. Unplug and plug in again five times: each time the board greets the daemon (`hello`) within 15 s. **[Diego's yes]**
   Then once a reset through RTS, which needs the port (daemon stopped, then `harness start`): the hardware team saw a
   second board not greet after an RTS reset; if it does not greet, record whether it sits in download mode, and
   unplug and plug in to recover.
8. **[Diego's yes]** OTA: flash a plain-version build of this branch (say `0.1.97`) with `flash.sh`. Then restart the
   daemon with a local manifest that offers `0.1.98` of the same head (`harness stop`, then
   `CABLE_FW_MANIFEST_URL=<local manifest> harness start`); the board installs it, reboots, confirms (no rollback),
   and step 2's line is in its log. Then put the daemon back: `harness stop`, then `harness start` with no extra
   environment.
9. **[Diego's yes]** Factory image: build like `upload-firmware.sh` does (fresh `build-release/`, plain version, say
   `0.1.96`), run `python3 -I scripts/factory_image.py build-release`, stop the daemon, erase the board
   (`esptool --chip esp32p4 erase-flash`), write the file at 0x0, `harness start`, and check it boots to the Pets home,
   greets the daemon and logs step 2's line.
10. **[Diego's yes]** Long hold: hold the side button 10 s and record what happens. The same button pulls the
    AXP2101's PWRON low, and a long PWRON press may switch the PMIC off, which would switch the board off while it is
    on USB. Neither the hardware team's notes nor the vendor's pin map say how it comes back; the AXP2101's usual ways
    are a short PWRON press or plugging power in again. If the board goes off: press the button once; if it stays off,
    unplug and plug in the cable; record which worked. Either way it is a finding for the hardware team, not fixed here.
    This step is last but one so that a board that does not come back blocks nothing else.
11. **[Diego's yes]** Last: flash `0.0.99-pod` back with `flash.sh`. The daemon offers only a strictly newer version,
    so a bench unit left on 0.1.96-0.1.98 would never take the real releases (0.1.19 and on) over OTA. The daemon ends
    as it started: running, with no extra environment.

Current and temperature before and after the charger change: needs the hardware team (we have no setup to measure).

## Left for others (not in this branch)

- **Hardware team, not yet checked by them:** REG 0x18 read back on a board (step 2 covers it for us); current and
  temperature; a real daemon session (step 6); the second board not greeting after an RTS reset (step 7).
- **Separate item, recorded only:** on the hardware team's Windows 11 machine, `cable_link_replug()` (in
  `pro_cable.c`: after 30 s with a host open and no session, the firmware drops D+ for 100 ms so the host enumerates
  again) leaves the USB port gone until the cable is pulled by hand. Seen on 1.0.0-v3 and 1.0.2-v3, only with no
  Harness daemon running. It is the cable code, not the board, and goes to the backlog as its own item.
- **The release.** The Pro is not public yet (Diego, 2026-12-07). After this merges and the bench steps pass, the PM
  publishes `harness-pro` 0.1.19 once and gives Diego the factory image of exactly that version.

## Platforms

Firmware only: the Harness Pro on board V3. The host tests run on macOS and Linux (CI). No desktop, daemon or app
change, so Windows is not affected beyond the separate item above.

## Effort

Full item, one component, about 8 source files, one new script, one CI step and the README, plus their tests. Plan:
not hard (one component, no data, no concurrency, about five tasks).
