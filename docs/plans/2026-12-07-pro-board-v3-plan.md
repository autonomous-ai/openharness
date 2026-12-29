# Harness Pro firmware on board V3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: devcrew phase 3 implements this plan task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** The Pro firmware on main runs correctly on board PCB_LCD_ESP32P4_V3, and a script turns a release build into
one factory image for 0x0.

**Architecture:** V3 only, fixed at build time: `pins_pro.h` carries V3's numbers, `power_pro.c` parks the V3 pins and
switches the AXP2101's chargers off through a new pure module (`axp2101.c`, host-tested on a fake register file), the
side button reads active-high through a pure helper, a new bootloader component holds the ESP32-C5 in reset, and
`scripts/factory_image.py` merges a release build offline. One CI step checks the bootloader keeps its hook.

**Tech Stack:** C11 (ESP-IDF 5.5.4, ESP32-P4), host tests with `cc` and recording stubs in `test/host_esp/`, Python 3
stdlib for the factory script and its test, GitHub Actions (`ci.yml`, job `pro-firmware-build`).

**Spec:** `docs/plans/2026-12-07-pro-board-v3-design.md` (read it whole; every decision is there).

## Global Constraints

- All paths below are under `devices/harness-pro/firmware/` (written `FW/`) unless they start with `.github/` or `docs/`.
- V3 only: no runtime board detection, no V1/V2 code paths. `hw` stays `"harness-pro"`, OTA key `harness-pro`, the
  hello is unchanged, nothing in `cli/` changes.
- `power_is_charging()` and `board_t.has_pmic` are removed (nothing reads them).
- GPIO1 is never an output and never gets a level, anywhere in the firmware.
- `test/golden.txt`, `test/golden-liberation.txt` and `test/test_pro_hello.py` do not change.
- The CI change is exactly one `nm` step in the `pro-firmware-build` job of `.github/workflows/ci.yml`.
- `flash.sh`'s allowlist is exactly `e8:f6:0a:ef:2f:ce`; its chip line stays `ESP32-P4 (revision v3.2)`.
- Nobody on this branch builds with ESP-IDF, flashes, runs esptool, opens a serial port or runs any `harness`
  command. Host tests only (`cc`, `python3`), each by its own command below or through `FW/test/run.sh`. The PM builds
  firmware and runs the bench.
- File edits with the editor tools only, never a shell script that edits files. One simple command per Bash call (no
  `&&`, `;` or pipes).
- No `ps`, `pgrep`, `lsof`, `top`, `launchctl list` or any other process listing, with any flags. Clean up only the
  pids and paths you started and wrote down.
- Each task builds its test binaries into one scratch directory it creates and writes down (`<scratch>` below), and
  removes only that directory at its end.
- The full `run.sh` and `golden.sh --check` are big suites: run them only when the PM says the Mac is free. A task's
  single test command needs no slot.
- Host C flags, as `run.sh` uses them (written `CFLAGS` below):
  `-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize=undefined,bounds`.
- Commits: the red test first (`Pro: ... (red)`), then the change that turns it green. Never push.

## Review Focus

1. **Wrong build dir or missing `flash_args`:** `factory_image.py` prints `refused: <reason>` and exits 1, no Python
   traceback, no output file. Test in Task 5.
2. **A part longer than the gap to the next offset** (e.g. an app-sized file named as the bootloader): refused, since
   writing it would overlap the next part. Test in Task 5.
3. **The same offset twice in `flash_args`** (a stale or hand-edited file): refused, never last-line-wins. Test in
   Task 5.
4. **`power_init()` through the real I2C adapter:** the device is added at 0x34, 400 kHz, reads and writes use 50 ms,
   REG 0x18 ends with bits 1-2 clear, the result is `true`, and a second call returns the same without touching the bus.
   Test in Task 3.
5. **A small caller buffer for the AXP2101 line:** the line is cut, NUL-terminated, never overflows. Test in Task 1.

Read by the reviewer, not host-tested (`ptt_pro.c` is a FreeRTOS task loop): the internal pull-up on GPIO6 is off
because `BSP_PWR_BTN_ACTIVE` is 1. Bench step 3 checks the button.

---

### Task 1: AXP2101 charger logic (pure)

**Depends on:** none. **Effort:** high.

**Files:**
- Create: `FW/main/board/axp2101.h`, `FW/main/board/axp2101.c`
- Modify: `FW/main/CMakeLists.txt` (add `"board/axp2101.c"` to `SRCS`, beside `board/board_pro.c`)
- Test: `FW/test/test_axp2101.c`

**Interfaces:**
- Produces (exact, from the spec; no ESP-IDF include, only `<stdbool.h>`, `<stddef.h>`, `<stdint.h>`):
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
  The 0x34 in the no-PMIC line is the module's own constant: the module includes no pin map.

- [ ] **Step 1: Write the failing test** `FW/test/test_axp2101.c`: a fake register file (`uint8_t reg[256]`, per-register
  "read fails" and "write fails" flags, a write log with count, and a "sticky" mask that a write cannot clear). Cases,
  each with `assert`s:
  - id 0x4A, REG 0x18 = 0x0F, REG 0x00 = 0x20, REG 0x01 = 0x00 → `AXP_CHG_OFF`; exactly one write, `(0x18, 0x09)`;
    line == `"AXP2101 id=0x4A vbus=1 batt=0 chg=0 reg18=0x09; chargers off"`.
  - REG 0x18 = 0x08 (already clear) → `AXP_CHG_OFF`, zero writes, line ends `reg18=0x08; chargers off`.
  - REG 0x18 = 0xFF → the one write is `(0x18, 0xF9)` (bits 0 and 3-7 kept).
  - id 0x00 → `AXP_NO_PMIC`, zero writes, line == `"AXP2101 not answering at 0x34 (id=0x00)"`.
  - id read fails → `AXP_NO_PMIC`, zero writes, line == `"AXP2101 not answering at 0x34 (id=?)"`.
  - REG 0x18 read fails → `AXP_CHG_NOT_OFF`, zero writes, line contains `reg18=?; chargers NOT off`.
  - write fails (REG 0x18 = 0x0F) → `AXP_CHG_NOT_OFF`; line contains `reg18=0x0F; chargers NOT off` (the `reg18`
    field is the last successful read of REG 0x18, `?` when there was none).
  - sticky bit 1 (write "succeeds", read-back still 0x0B) → `AXP_CHG_NOT_OFF`, line contains `reg18=0x0B`.
  - REG 0x00 read fails → line contains `vbus=? batt=?`; REG 0x01 read fails → line contains `chg=?`; REG 0x01 = 0x20
    → `chg=1`, 0x40 → `chg=2`; REG 0x00 = 0x08 → `batt=1`.
  - Review Focus 5: `n = 16` → return value unchanged, `strlen(line) == 15`, byte 15 is NUL (the sanitizer catches an
    overflow).
  Ends with `printf("test_axp2101: ok\n")`.

- [ ] **Step 2: Run it to see it fail**
  `cc CFLAGS -IFW/main/board -o <scratch>/test_axp2101 FW/test/test_axp2101.c FW/main/board/axp2101.c`
  Expected: fails to compile (`axp2101.h` / `axp2101.c` not found).

- [ ] **Step 3: Commit the red test** (`git add FW/test/test_axp2101.c`).

- [ ] **Step 4: Implement `axp2101_chargers_off` in `FW/main/board/axp2101.c`** and add the file to
  `FW/main/CMakeLists.txt`. Order: REG 0x03 (must be 0x4A, else nothing more is read or written), then REG 0x18 (read;
  write only when bit 1 or 2 is set, value `v & ~0x06`; read back), then REG 0x00 (bit 5 vbus, bit 3 batt) and REG 0x01
  (bits 6:5 chg), then one `snprintf` into `line`. Register numbers and masks as named `#define`s with a one-line why
  each (the spec's section 3 text: battery detection REG 0x68, fuel gauge bit 3 and watchdog bit 0 are never written).

- [ ] **Step 5: Run the test** (the Step 2 command, then `<scratch>/test_axp2101`). Expected: `test_axp2101: ok`.
  Then `python3 FW/test/test_tree_isolation.py` → `PASS`.

- [ ] **Step 6: Commit** (`axp2101.h`, `axp2101.c`, `main/CMakeLists.txt`): `Pro: switch the AXP2101's chargers off (pure module)`.

### Task 2: Side button polarity helper

**Depends on:** none. **Effort:** medium.

**Files:**
- Modify: `FW/main/board/pro_button_filter.h`
- Test: `FW/test/test_pro_button.c` (no Pro filter test exists today)

**Interfaces:**
- Produces: `static inline bool pro_button_raw_down(int level, int active_level)` in `pro_button_filter.h`, returning
  `level == active_level`.

- [ ] **Step 1: Write the failing test** `FW/test/test_pro_button.c` (includes `"board/pro_button_filter.h"`):
  `assert(pro_button_raw_down(1, 1)); assert(!pro_button_raw_down(0, 1)); assert(pro_button_raw_down(0, 0));
  assert(!pro_button_raw_down(1, 0));` Then a filter fed `pro_button_raw_down(1, 1)` every 20 ms from t = 0:
  `pro_button_sample` returns false at t = 0, 20, 40, 60 and true at t = 80 and after; a filter fed
  `pro_button_raw_down(0, 1)` (rest on V3) is never down over 2 s. Ends with `printf("test_pro_button: ok\n")`.

- [ ] **Step 2: Run it to see it fail**
  `cc CFLAGS -IFW/main -o <scratch>/test_pro_button FW/test/test_pro_button.c`
  Expected: compile error, implicit declaration of `pro_button_raw_down`.

- [ ] **Step 3: Commit the red test.**

- [ ] **Step 4: Add `pro_button_raw_down`** above `pro_button_sample`, with a comment saying the active level comes from
  the pin map (`BSP_PWR_BTN_ACTIVE`).

- [ ] **Step 5: Run the test.** Expected: `test_pro_button: ok`.

- [ ] **Step 6: Commit:** `Pro: the side button's level becomes "down" through one helper`.

### Task 3: V3 pin map, board table, power and button wiring

**Depends on:** Task 1 (`axp2101_chargers_off`), Task 2 (`pro_button_raw_down`). **Effort:** high.

**Files:**
- Modify: `FW/main/board/pins_pro.h`, `FW/main/board/board.h`, `FW/main/board/board_pro.c`, `FW/main/board/power.h`,
  `FW/main/board/power_pro.c`, `FW/main/board/ptt_pro.c`, `FW/main/app_main.c` (comments only),
  `FW/main/display/pro_display.h` (comment only: it says the panel needs "the power latch"; V3 has none)
- Create (host stubs): `FW/test/host_esp/sdkconfig.h`, `FW/test/host_esp/driver/gpio.h`,
  `FW/test/host_esp/driver/i2c_master.h`, `FW/test/host_esp/esp_check.h`
- Test: `FW/test/test_board_v3.c`, `FW/test/test_power_pins.c`

**Interfaces:**
- Consumes: `axp_bus_t`, `axp_result_t`, `axp2101_chargers_off` (Task 1); `pro_button_raw_down` (Task 2).
- Produces (pins_pro.h): added `BSP_AXP2101_I2C_ADDR 0x34`, `BSP_AXP2101_IRQ 3`, `BSP_TUSB320_INT 1`,
  `BSP_USB2_HOST_EN 50`, `BSP_PWR_BTN_ACTIVE 1`; changed `BSP_PWR_BTN 6`, `BSP_I2S_DIN 49`, `BSP_WS2812_IO 20`,
  `BSP_HAPTIC_IO 47`; removed `BSP_IP5306_I2C_ADDR`, `BSP_PWR_HOLD`, `BSP_VBAT_ADC_GPIO`, `BSP_VBAT_DIVIDER`. No other new
  define (the unused V3 parts are header-comment text only, spec section 1).
- Produces (power.h): `void power_hold_init(void); bool power_init(void);` only.
- Produces (host stubs, declarations only; each test defines the functions it links against):
  - `sdkconfig.h`: `#define CONFIG_IDF_TARGET_ESP32P4 1`.
  - `driver/gpio.h`: `gpio_num_t` (int), `gpio_mode_t` with IDF's values (`GPIO_MODE_DISABLE 0`, `INPUT 1`, `OUTPUT 2`,
    `OUTPUT_OD 6`, `INPUT_OUTPUT_OD 7`, `INPUT_OUTPUT 3`: bit 1 = output), `GPIO_PULLUP_DISABLE/ENABLE`,
    `GPIO_PULLDOWN_DISABLE/ENABLE`, `GPIO_INTR_DISABLE`, `gpio_config_t {uint64_t pin_bit_mask; gpio_mode_t mode;
    pull_up_en; pull_down_en; intr_type;}`, `esp_err_t gpio_config(const gpio_config_t *)`,
    `esp_err_t gpio_set_level(gpio_num_t, uint32_t)`, `int gpio_get_level(gpio_num_t)`.
  - `driver/i2c_master.h`: opaque `i2c_master_bus_handle_t`, `i2c_master_dev_handle_t`, `I2C_ADDR_BIT_LEN_7`,
    `i2c_device_config_t {dev_addr_length; uint16_t device_address; uint32_t scl_speed_hz;}`,
    `i2c_master_bus_add_device(bus, const i2c_device_config_t *, i2c_master_dev_handle_t *)`,
    `i2c_master_transmit_receive(dev, const uint8_t *, size_t, uint8_t *, size_t, int timeout_ms)`,
    `i2c_master_transmit(dev, const uint8_t *, size_t, int timeout_ms)`, all `esp_err_t`.
  - `esp_check.h`: `ESP_ERROR_CHECK(x)` that aborts when `x != ESP_OK` (includes `esp_err.h`, `<stdlib.h>`).

- [ ] **Step 1: Write the failing tests and the stubs.**
  `test_board_v3.c`: `_Static_assert`s for every value under "Produces (pins_pro.h)" above, and `#if defined(...)
  #error` for the four removed defines; at run time `strcmp(board_describe(), "board=harness-pro rev=v3 touch=gt911
  pmic=axp2101 lcd=st7703/720x720") == 0` and `strcmp(board()->name, "harness-pro") == 0`. It defines no-op
  `gpio_config`/`gpio_set_level`/`gpio_get_level`.
  `test_power_pins.c`: records every `gpio_config` (mask, mode, pulls) and `gpio_set_level` (pin, level) in call order;
  a fake bus where `board_i2c_get()` returns a non-NULL handle and counts calls, `i2c_master_bus_add_device` records the
  config, and `transmit_receive`/`transmit` act on a fake AXP2101 register file (0x03 = 0x4A, 0x18 = 0x0F) and record
  each timeout. Asserts:
  - after `power_hold_init()`: one config has `pin_bit_mask` with bits 1 and 3, mode `GPIO_MODE_INPUT`, both pulls
    disabled; no config with an output mode (bit 1 of `mode`) has bit 1 or bit 3 of the mask; no `gpio_set_level` on
    pin 1 or 3; `gpio_set_level(50, 0)` comes before the config that makes pin 50 an output, and pin 50 never gets 1.
  - Review Focus 4: `power_init()` is `true`; the device was added at 0x34 with `scl_speed_hz == 400000`; every timeout
    was 50; fake REG 0x18 == 0x09; a second `power_init()` is `true` with `board_i2c_get` still called once and no new
    bus traffic.
  Ends with `printf("test_power_pins: ok\n")`.

- [ ] **Step 2: Run them to see them fail**
  `cc CFLAGS -IFW/main -IFW/main/board -IFW/test/host_esp -o <scratch>/test_board_v3 FW/test/test_board_v3.c FW/main/board/board_pro.c`
  Expected: compile fails on the `_Static_assert` for `BSP_I2S_DIN` (and the `#error` for `BSP_PWR_HOLD`).
  `cc CFLAGS -IFW/main -IFW/main/board -IFW/test/host_esp -o <scratch>/test_power_pins FW/test/test_power_pins.c FW/main/board/power_pro.c FW/main/board/axp2101.c`
  then `<scratch>/test_power_pins`. Expected: an assertion on GPIO1 (today's code sets its level and makes it an
  output) or on REG 0x18 (today's `power_init` touches no bus).

- [ ] **Step 3: Commit the red tests and stubs.**

- [ ] **Step 4: Pin map.** `pins_pro.h` per "Produces" above, with the header comment of spec section 1: the board
  (PCB_LCD_ESP32P4_V3, schematic 2026-11-06), one line per moved item since the earlier board, the unused V3 parts with
  their pins (TUSB320 0x47 ID GPIO0, QMI8658 0x6B INT GPIO46, microSD power GPIO45 low = on, LCD TE GPIO2, BOOT key
  GPIO35, C5 straps GPIO51-53), and "GPIO1 must never be driven". The vendor's V3 `pins_pro.h` is a reference for the
  wording, not for the define list (it adds defines for unused parts; this branch does not).

- [ ] **Step 5: Board table.** Drop `has_pmic` from `board_t` and `s_pro` (and the IP5306 comment); `board_describe()`
  returns the exact string from Step 1.

- [ ] **Step 6: Power.** `power_hold_init()`: one `gpio_config` for GPIO1 + GPIO3 (input, no pulls, interrupts off),
  then `gpio_set_level(BSP_USB2_HOST_EN, 0)`, then its output config; the comment says what it does on V3 and that the
  name is kept. `power_init()`: idempotent (a static result, returned on later calls); `board_i2c_get()`, NULL → `W`
  `no I2C bus; AXP2101 not set`, `false`; add the device at `BSP_AXP2101_I2C_ADDR`, 7-bit, 400000 Hz, failure → `W`
  `AXP2101 add failed`, `false`; an `axp_bus_t` whose read is `i2c_master_transmit_receive(dev, &reg, 1, val, 1, 50)`
  and write `i2c_master_transmit(dev, {reg, val}, 2, 50)`; call `axp2101_chargers_off` with a 96-byte line; log it with
  `ESP_LOGI` when the result is `AXP_CHG_OFF`, `ESP_LOGW` otherwise; return `result == AXP_CHG_OFF`. Remove
  `power_is_charging()` from `power.h` and `power_pro.c`; fix `power.h`'s comments (no latch).

- [ ] **Step 7: Button.** `ptt_pro.c`: `pull_up_en` is `GPIO_PULLUP_ENABLE` only when `BSP_PWR_BTN_ACTIVE == 0`; the
  filter gets `pro_button_raw_down(gpio_get_level(BSP_PWR_BTN), BSP_PWR_BTN_ACTIVE)`; the "active low" comments go.
  Debounce, quarantine, press and 0.8 s hold unchanged.

- [ ] **Step 8: Comments.** `app_main.c`: the file's first line and the comment above `power_hold_init()` (no latch on
  V3; `power_hold_init` parks the V3 pins). Call order unchanged. `pro_display.h`: "the power latch" → the board's pins.

- [ ] **Step 9: Run both tests** (Step 2 commands, then each binary). Expected: `test_board_v3: ok`,
  `test_power_pins: ok`. Then `python3 FW/test/test_tree_isolation.py` → `PASS`. Then search `FW/` for `PWR_HOLD`,
  `IP5306`, `VBAT`, `power_is_charging`, `has_pmic`: no match but the history lines of `pins_pro.h`'s header comment.

- [ ] **Step 10: Commit:** `Pro: board V3 pins, AXP2101 chargers off, side button on GPIO6`.

### Task 4: ESP32-C5 held from the bootloader, and its CI check

**Depends on:** none. **Effort:** high.

**Files:**
- Create: `FW/bootloader_components/c5_hold/CMakeLists.txt`, `FW/bootloader_components/c5_hold/c5_hold.c`
- Create (host stubs): `FW/test/host_esp/hal/gpio_ll.h`, `FW/test/host_esp/hal/rtc_io_ll.h`,
  `FW/test/host_esp/esp_rom_gpio.h`, `FW/test/host_esp/soc/gpio_sig_map.h`
- Modify: `.github/workflows/ci.yml` (one step in `pro-firmware-build`, nothing else)
- Test: `FW/test/test_c5_hold.c`

**Interfaces:**
- Produces: `void bootloader_after_init(void)` in the bootloader (an IDF weak hook). `wdt_pc`'s
  `bootloader_before_init()` is untouched.
- Host stubs (declarations; the test defines and records them): `gpio_dev_t` and `extern gpio_dev_t GPIO;`,
  `void gpio_ll_set_level(gpio_dev_t *, uint32_t gpio, uint32_t level)`, `void gpio_ll_output_enable(gpio_dev_t *,
  uint32_t gpio)`; `RTCIO_LL_FUNC_DIGITAL` and `void rtcio_ll_function_select(int gpio, int func)`;
  `void esp_rom_gpio_pad_select_gpio(uint32_t gpio)`, `void esp_rom_gpio_connect_out_signal(uint32_t gpio,
  uint32_t signal, bool out_inv, bool oen_inv)`; `#define SIG_GPIO_OUT_IDX 256` (IDF's value).

- [ ] **Step 1: Write the failing test** `FW/test/test_c5_hold.c`: each stub call appends `(kind, gpio, value)` to an
  event list; call `bootloader_after_init()` once. Assert: every event is on GPIO 13; `set_level(13, 0)` comes before
  `output_enable(13)`; no `set_level` with 1; `function_select(13, RTCIO_LL_FUNC_DIGITAL)`, `pad_select_gpio(13)` and
  `connect_out_signal(13, SIG_GPIO_OUT_IDX, false, false)` each happen once, before `output_enable(13)`;
  `output_enable` happens exactly once. Ends with `printf("test_c5_hold: ok\n")`.

- [ ] **Step 2: Run it to see it fail**
  `cc CFLAGS -IFW/test/host_esp -o <scratch>/test_c5_hold FW/test/test_c5_hold.c FW/bootloader_components/c5_hold/c5_hold.c`
  Expected: fails (`c5_hold.c` not found).

- [ ] **Step 3: Commit the red test and stubs.**

- [ ] **Step 4: Add the component.** `c5_hold.c` and `CMakeLists.txt` as in the hardware team's package
  (`~/Downloads/HarnessPro-Final-v1.0.2-v3/firmware/bootloader_components/c5_hold/`; read it as data):
  `idf_component_register(SRCS "c5_hold.c" PRIV_REQUIRES hal soc esp_rom WHOLE_ARCHIVE)`, with the comment saying why
  `WHOLE_ARCHIVE` (the hook is a weak reference). `c5_hold.c` names `BSP_C5_RESET` in `main/board/pins_pro.h` in a
  comment (the bootloader cannot include the app's pin map).

- [ ] **Step 5: Run the test.** Expected: `test_c5_hold: ok`.

- [ ] **Step 6: CI step.** In `ci.yml`, job `pro-firmware-build`, after "Build the ESP32-P4 firmware", add one step
  (working directory is already `devices/harness-pro/firmware`):
  ```yaml
      - name: The bootloader holds the C5 from its start
        run: |
          . "$IDF_PATH/export.sh" > /dev/null
          # c5_hold's hook is a weak reference: without WHOLE_ARCHIVE the linker drops it and nothing fails but a bench.
          riscv32-esp-elf-nm --defined-only build/bootloader/bootloader.elf | grep -qE ' T bootloader_after_init$' \
            || { echo 'bootloader.elf does not define bootloader_after_init (c5_hold dropped)'; exit 1; }
  ```
  No other line of `ci.yml` changes. This step cannot run here (no ESP-IDF); the PR's CI runs it.

- [ ] **Step 7: Commit:** `Pro: hold the ESP32-C5 in reset from the bootloader on`.

### Task 5: Factory image script

**Depends on:** none. **Effort:** high.

**Files:**
- Create: `FW/scripts/factory_image.py`
- Test: `FW/test/test_factory_image.py`

**Interfaces:**
- Produces, in `factory_image.py` (stdlib only, runs under `python3 -I`; `from __future__ import annotations` so the
  hints below also run on Python 3.9):
  - `class Refused(Exception)`: its message is the reason.
  - `PARTS = {0x2000: "bootloader/bootloader.bin", 0x8000: "partition_table/partition-table.bin",
    0xf000: "ota_data_initial.bin", 0x20000: "harness_pro.bin"}`.
  - `def check_app(app: pathlib.Path) -> str | None`: runs `bash <scripts>/upload-firmware.sh --check-only <app>`;
    `None` when it exits 0, else its output as the reason.
  - `def make(build_dir: pathlib.Path, check_app=check_app) -> pathlib.Path`: returns the written
    `build_dir/harness-pro-<version>-factory.bin`; raises `Refused` before writing anything.
  - `def main(argv: list[str]) -> int`: usage `factory_image.py BUILD_DIR`; on success prints the file, its size in
    bytes, its sha256 and the version, returns 0; on `Refused` prints `refused: <reason>` to stderr, returns 1.

- [ ] **Step 1: Write the failing test** `FW/test/test_factory_image.py` (plain asserts, loads the module by path with
  `importlib.util`, synthetic parts in a `tempfile.TemporaryDirectory`, a fake `check_app` that records its argument and
  returns `None` or a reason). A good build: bootloader with bytes 12-13 = `18, 0` (LE) and length 0x100, a partition
  table, an ota_data, an app whose bytes 0x30.. hold `b"0.1.96\0"`; `flash_args` first line
  `--flash_mode dio --flash_freq 80m --flash_size 16MB`, then the four `<offset> <path>` lines. Cases:
  - good build → output `harness-pro-0.1.96-factory.bin`; length `0x20000 + len(app)`; each part at its offset; every
    other byte 0xFF; the fake check got the app's path.
  - the four lines shuffled → identical output bytes.
  - each refused with no output file and a reason naming the cause: a missing part file; an empty part; a wrong offset
    (`0x10000 harness_pro.bin`); an extra part line; a bootloader with chip id 13; the fake check returning
    `"not plain X.Y.Z"` (the reason carries it).
  - Review Focus 1: `main([str(tmp / "nope")])` returns 1 and raises nothing; `make` on a dir with parts but no
    `flash_args` raises `Refused`.
  - Review Focus 2: a bootloader of 0x7000 bytes (reaches past 0x8000) → refused (`overlaps`).
  - Review Focus 3: two lines at 0x20000 → refused.
  Ends with `print("test_factory_image: ok")`.

- [ ] **Step 2: Run it to see it fail:** `python3 -I FW/test/test_factory_image.py`. Expected: fails, module file not
  found.

- [ ] **Step 3: Commit the red test.**

- [ ] **Step 4: Implement `factory_image.py`.** Read `flash_args`: the first line must start with `--` and is not used;
  each other non-empty line is `<offset> <path>` (offset base 0 via `int(x, 0)`); the parsed lines must equal `PARTS`
  exactly (count, offsets, paths). Each part exists and is non-empty; each part ends at or before the next offset.
  Bootloader bytes 12-13 little-endian == 18. `check_app(app)` must return `None`. Version: app bytes 0x30-0x4F up to
  the first NUL, ASCII. Write a `bytearray(b"\xff" * (0x20000 + len(app)))` with the parts placed, to the output path.
  Top docstring: what it does, that it builds, flashes and uploads nothing, how the factory writes the file (README).
  `if __name__ == "__main__": sys.exit(main(sys.argv[1:]))`.

- [ ] **Step 5: Run the test.** Expected: `test_factory_image: ok`.

- [ ] **Step 6: Commit:** `Pro: factory image script for one write at 0x0`.

### Task 6: Wire the tests into run.sh; README and flash.sh

**Depends on:** Tasks 1-5 (it runs their tests; the README describes Task 5's script). **Effort:** medium.

**Files:**
- Modify: `FW/test/run.sh`, `devices/harness-pro/README.md`, `FW/scripts/flash.sh`

This task owns every `run.sh` addition, so Tasks 1-5 share no file and run in parallel.

**Test first:** none. `run.sh` and the README change no behavior, and `flash.sh` cannot run here (it stops the daemon
and runs esptool): its allowlist is read by the reviewer and proved at bench step 1. One commit.

- [ ] **Step 1: run.sh.** After the `wdt_pc` block, one commented block each, with `cc_flags` plus `-I"$fw/main/board"`
  where the task's command had it, building into `$out`: `test_axp2101`, `test_pro_button`, `test_board_v3`,
  `test_power_pins`, `test_c5_hold` (same sources as each task's Step 2 command), each run after its build. Beside the
  other Python tests: `python3 "$here/test_factory_image.py"`.

- [ ] **Step 2: flash.sh.** Header comment: board PCB_LCD_ESP32P4_V3, MAC `e8:f6:0a:ef:2f:ce`.
  `WANT_MACS="e8:f6:0a:ef:2f:ce"` (the three IP5306 units go: this image breaks their mic and button). `WANT_CHIP`
  unchanged.

- [ ] **Step 3: README** (spec section 9): the first line names board V3 (PCB_LCD_ESP32P4_V3); the flash warning loses
  the power latch (V3 has none; the script still checks chip revision and MAC and exits 2); the layout line for
  `firmware/main/board/` reads "board pins, I2C, the AXP2101 chargers, the C5 held in reset, the side button"; a new
  "Factory image" section: `python3 -I scripts/factory_image.py build-release` after an `upload-firmware.sh` build, the
  factory writes it with `esptool --chip esp32p4 erase-flash` then `write-flash 0x0 <file>`, the version is the one
  published to the `harness-pro` OTA key, units on the vendor's `1.0.2-v3` image never receive OTA (the suffix) and must
  be rewritten. Also the Layout line for `firmware/scripts/` gains "factory image".

- [ ] **Step 4: Check.** When the PM says the Mac is free: `bash FW/test/run.sh` passes and prints the five new `ok`
  lines and `test_factory_image: ok`; `python3 FW/test/test_tree_isolation.py` → `PASS`;
  `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check` from `FW/` matches (no screen changed). Run
  `bash -n FW/scripts/flash.sh` (syntax only; never run the script).

- [ ] **Step 5: Commit:** `Pro: run the V3 host tests; README and flash.sh for board V3`.

---

## Verification

**Local, at the final commit (no device):** the Task 6 Step 4 checks. Required local checks for the PR:
`python3 scripts/local-checks.py --run` from a clean tree at the final commit (docs/validation-and-release.md). For
this branch's paths it selects no check (`--list` on `.github/workflows/ci.yml` and the Pro paths returns `{}`) and
prints `No local check is required.`: there is no fence to paste, and `process-checks` requires none. Record that line
in the PR body before the push that needs CI.

**PR CI (automatic, no manual run):** `firmware-checks` (runs `run.sh` with the new tests, `test_tree_isolation.py`,
`test_fonts.py`), `pro-firmware-build` (ESP-IDF v5.5.4 build, the app fits `ota_0`, and the new `nm` step finds
`bootloader_after_init`), `pro-golden` (unchanged goldens on macOS arm64), `process-checks` (actionlint over
`ci.yml`), `ci/required`. No workflow is added or proposed: these jobs already run on every Pro change.

**Bench (the PM, on Diego's V3 board, MAC E8:F6:0A:EF:2F:CE, against Diego's own daemon; needs Diego himself).** The
spec's steps 1-11, in order; a **[Diego's yes]** step is asked right before it:

1. **[Diego's yes]** Build `-DPROJECT_VER=0.0.99-pod`, flash with `flash.sh` (proves the allowlist). A chip-revision
   refusal: stop and report the `chip-id` output.
2. **[Diego's yes]** Daemon stopped, serial monitor, RESET: `board=harness-pro rev=v3 ...` and
   `AXP2101 id=0x4A vbus=1 batt=0 chg=0 reg18=0x..; chargers off` (bits 1-2 clear); unplug, replug, again `chargers off`;
   then `harness start`.
3. Side button: tap goes home or stops, 0.8 s hold toggles the screen, ten taps act ten times.
4. Voice: a spoken sentence arrives right in the daemon's transcript (GPIO49, TDM order).
5. LED and haptic: record what the LED shows (not driven).
6. Real daemon session for 10 minutes: Pets home, agents, tabs, a Needs you card and its tap, no link errors.
7. Five replugs, each greets within 15 s; **[Diego's yes]** one RTS reset (daemon stopped), record greet or download
   mode, replug to recover; `harness start`.
8. **[Diego's yes]** Flash plain `0.1.97`; daemon restarted with a local manifest (`CABLE_FW_MANIFEST_URL=<local>`, not
   the production bucket) offering `0.1.98`; the board installs, confirms, logs step 2's line; daemon back with no
   extra environment.
9. **[Diego's yes]** Fresh `build-release/` at `0.1.96`, `python3 -I scripts/factory_image.py build-release`, erase,
   write at 0x0, `harness start`: Pets home, hello, step 2's line.
10. **[Diego's yes]** Hold the side button 10 s; record what happens and what brings the board back (finding for the
    hardware team).
11. **[Diego's yes]** Flash `0.0.99-pod` back; daemon running with no extra environment.

The PM puts the app size from its build and the bench results in the PR.
