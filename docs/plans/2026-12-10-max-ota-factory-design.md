# Harness Max M5: update over the cable, and a factory image

Item #5049. Status: the leader's answers of 2026-12-10 (https://github.com/autonomous-ai/openharness/issues/5049) are in, under Diego's word for the
night (#4988); each is on Diego's morning list, and his later word wins. Spec for the leader's go.

## 1. Goal

Diego sees the Max update over the cable, as the Pro does, and the Max has a factory image built like the Pro's
(roadmap v5, section 4, M5). Code only: nothing is built for release, uploaded, published or flashed. The first
release is the PM's, with Diego's go.

## 2. What exists

- **The daemon already serves the Max.** `cli/src/cable/fwPush.ts:76-81` gives a device with `board:"max"` and
  `ota:"v1"` the OTA key `harness-max` (`MAX_OTA_KEY`, line 31), a Pro `harness-pro`, and neither to a device without
  `ota`. Tested both ways: `fwPush.spec.ts:218-285` ("max with ota v1 is offered the harness-max entry", "the board
  picks the max entry, not hw", "hw harness-max without board is not offered") and `cableSession.spec.ts:1410-1500`
  (a Max with `ota` gets `firmwareFor(…, 'harness-max')`, offsets and resends). `cable/` is not core, and none of it is
  in `services/devices.ts`. **No daemon change**, so no `cli-core` gate.
- **The Max compiles the Pro's receiver.** `devices/harness-max/firmware/main/CMakeLists.txt` builds the Pro's
  `cable/pro_cable.c` and `sys/fw_update.c`. Before `esp_ota_set_boot_partition`, `fw_update.c:331-338` checks
  `esp_ota_end`'s verify, the sha256 read back from flash, the version, that the image's `project_name` equals the
  running one's (line 295, "image is for another product"), and the minimum chip revision. Rollback is on, and a new
  image is confirmed only after a cable session (`fw_update.c:124-156`). The Max's project is `harness_max`, the Pro's
  `harness_pro`, so each already refuses the other's image on the device.
- **What keeps the Max from updating:**
  - its hello has no `ota`: `CABLE_HELLO_OTA=0` (`main/CMakeLists.txt:105`), so the daemon logs "board max has no image
    channel" and offers nothing;
  - `pro_app_begin_update_gate()` returns false, "no update screen until M5" (`max_app.c:255-260`);
  - `fw_update_ui_*` only log (`max_app.c:310-321`).
- **No scripts:** the Max has no upload script and no factory image script. The Pro's `upload-firmware.sh` and
  `factory_image.py` hardcode `harness-pro`, `harness_pro` and `harness/esp32-pro/bin/`.

## 3. The Max takes an update (firmware)

1. **The hello keeps `CABLE_HELLO_OTA=0` in this PR** (leader, 2026-12-10, question 1). Flipping it to `ota:"v1"`
   moves to the PM's first-release PR, together with the first `harness-max` image:
   - **Why it waits:** the daemon caches only a manifest entry it found (30 min, `cableHost.firmwareFor`). With `ota`
     on and no `harness-max` entry, every Max would read the public `metadata.json` at each hello, every 15 s.
   - **Safe then:** the release flips it once an image exists. Even with no entry, a Max with `ota` gets no
     `fw.offer`. A test in `cli/src/cable` pins that (section 5), and a dev build (`0.0.99-pod`) is never offered
     (`fwPush.spec.ts:28-34`, `:269-271`).
   - **Until then:** the gate, the screen and the scripts ship ready, and the hello stays as it is, with
     `test_pro_hello.py` unchanged.
2. **The gate mirrors the Pro's** (`pro_app.c:1194-1210`). `pro_app_begin_update_gate()` raises the Max's `updating`
   flag first, then reads whether a voice is open or about to start (`pro_voice_open() || pro_voice_start_pending()`):
   busy lowers the flag and refuses (`fw.error "busy"`, as today). A Talk or Reply start that opens after the flag is
   raised sees it and backs out, as the Pro's start does (`pro_app.c:832-834`): one of the two always sees the other.
   `pro_app_end_update_gate()` lowers the flag when no update screen is showing.
3. **While it writes:**
   - the glass lights for it and stays lit (the Max's sleep refuses while updating, `pro_app.c:937`);
   - touches and the button do nothing on the update screen;
   - no chime rings (`max_feed_chime` already takes `updating`);
   - activity is bumped, so the screen does not dim.
4. **The update screen, three states, the Pro's copy and no new words** (`pod_ui_ota` and `pro_app.c:1212-1233`):
   - writing: the Pro's words exactly, "Updating to <new>", and the percent. There is no extra "from → to" line
     (question 3).
   - restarting: the new version, at 100;
   - failed: the screen under it comes back, with the notice "Update failed · trying again later".
   - After a confirmed update, the Pro's "Updated to <v>" notice is shown once, with the Pro's copy (question 4).

   The Max's own look, on its 1920 × 480 bar. **The mockup comes first**, in the gitignored
   `devices/harness-max/mockup/`, and the code follows it. Diego looks at it in the morning, and his word wins.
5. **The bootloader gets the Pro's `wdt_pc` hook, not `c5_hold`.**
   - `wdt_pc` is a watchdog crash crumb, independent of the board.
   - `c5_hold` holds the Pro module's ESP32-C5 in reset through GPIO13. Whether the Max board has it there is
     a hardware fact on Diego's list.
   - The top-level `CMakeLists.txt` comment changes with it.
   - The bootloader is written to a Max only by a factory image or a flash, and **nothing is built or flashed
     tonight**, so nothing fixes it for good before Diego's word.

## 4. One script for both boards (upload and factory image)

A small table in the Pro's scripts names what differs between the boards:

| | `pro` | `max` |
|---|---|---|
| OTA key | `harness-pro` | `harness-max` |
| Project (app description) | `harness_pro` | `harness_max` |
| App binary | `harness_pro.bin` | `harness_max.bin` |
| Firmware folder | `devices/harness-pro/firmware` | `devices/harness-max/firmware` |
| Image folder in the bucket | `harness/esp32-pro/bin/` | `harness/esp32-max/bin/` |
| Chip, minimum revision | ESP32-P4 (id 18), v3.0 | ESP32-P4 (id 18), v3.0 |

- **`upload-firmware.sh` takes `--board pro|max`**, default `pro`. `make upload-pro` is unchanged and `make upload-max` is
  added.
  - Its checks (`check_image`: chip, revision, project, plain X.Y.Z), its version rule (the key's patch + 1, or 0.1.0
    when the key is absent), its fresh release build, and its upload (`--no-clobber`, merging only its own key, the
    generation precondition) all take the board's row.
  - The manifest stays the one `metadata.json`, and the image goes to the same bucket. **No new hosted service.**
- **`factory_image.py` takes `--board pro|max`**, default `pro`.
  - Parts: the bootloader at 0x2000, the partition table at 0x8000, `ota_data_initial` at 0xF000, and the board's app
    at 0x20000. The Max's `partitions.csv` is the Pro's, byte for byte.
  - Output: `harness-<board>-<version>-factory.bin`.
  - It calls `upload-firmware.sh --board <board> --check-only` on the app.
- **Each refuses the other board's image:**
  - `--board max` refuses an app whose project is `harness_pro`, and `--board pro` refuses `harness_max`;
  - `factory_image.py --board max` refuses a build folder whose app is the Pro's, and the reverse.
- **The Max's README** gains "Factory image" and "Release over the cable" sections, written like the Pro's. They
  document only: nothing in this item runs them against the bucket.

**Where the images are kept apart**, every layer both ways:
1. the daemon's key, by `board` (`fwPush.ts`, tested);
2. the upload script's project check;
3. `factory_image.py`'s board check;
4. on the device, `fw_update.c`'s `project_name` check.

## 5. Tests

1. **Device, both ways (host).** `fw_update.c`'s project check is tested with the running image `harness_max` refusing
   `harness_pro`, and the reverse. These are added to the Pro's `test_fw_update.c` table, which today uses one generic
   wrong project. The Max's host run also builds `fw_update.c`, so a Max-only break shows in `max-host-checks`.
2. **The gate and the flag** (`max_app.c` logic, in a Max host test):
   - busy when a voice is open or pending;
   - a voice start after the flag backs out;
   - the end of the gate lowers the flag;
   - a failure brings the screen under it back.
3. **The update screen:** host view tests for each state, and Max goldens for writing at 0% and 42%, restarting and
   failed. The golden PNGs follow the mockup.
4. **Scripts, both boards.** `test_upload_checks.sh` and `test_factory_image.py` cover:
   - `--board max` refuses a Pro app, and `--board pro` refuses a Max app;
   - the Max's merge keeps every other key, `harness-pro` and `commander` included;
   - `harness-max`'s first version is 0.1.0;
   - `--dry-run --board max` prints the Max's image folder and key.

   `test_upload_checks.sh` joins the Pro's `test/run.sh`, so CI's `firmware-checks` runs it; today nothing runs it.
5. **CI selection:** the Max's `PR_READS` in `scripts/ci-plan.py` names only the Pro files the Max's builds read, such
   as `fw_update.c` in its host run and the `wdt_pc` bootloader component, and `test_ci_plan.py` holds it. The Pro
   scripts are tested for both boards by `firmware-checks` (question 5). There is no `nm` check on the Max bootloader
   in CI; that waits with the bootloader question on Diego's list (question 6).
6. **The daemon offers nothing without an image** (the leader's condition). A `cli/` test-only change, in
   `fwPush.spec.ts` and `cableSession.spec.ts`: with a manifest that has no `harness-max` entry, a Max with `ota` v1
   gets no `fw.offer`. The daemon logs only its greeting (`cable: dial <mac> … hw harness-max board max`). These
   specs are not core, so no local gate applies (question 2).
7. Every test that must fail first is committed red before its code.

## 6. Verification

- Host tests:
  - the Pro's `test/run.sh`, with `test_fw_update`, `test_upload_checks.sh` and `test_factory_image.py`;
  - the Max's `test/run.sh`;
  - the Max goldens.
- `cli/`: `fwPush.spec.ts` and `cableSession.spec.ts` (no local gate).
- `scripts/tests/test_ci_plan.py`.
- The IDF builds of both boards run on PR CI: `pro-firmware-build`, and `max-firmware-build` with its fit check. They
  build; they do not flash. No local IDF build or flash.
- **For Diego on the board, after a release that is not part of this item:**
  1. with the hello flipped in the release, a Max updates from the daemon over the cable and shows the three states;
  2. a Pro image pushed to a Max is refused;
  3. a factory image boots.

  The PR body lists these as checks for the release.

## Design (docs/feature-design-rules.md)

N/A: this change stores, syncs and exposes no new data, and adds no field, record or reader. The hello field (`ota`) and
the manifest key (`harness-max`) the daemon already reads and serves are turned on and filled by the later release.

## Measures

The update already logs its outcome on the device (`fw_update.c`: accepted, written, failed with its reason) and on the
daemon (`fw.done` and `fw.error` with their reason, and "no image channel" once per device). No new measure.

## Scope

- **In:**
  - `devices/harness-max/firmware`: gate, update screen, bootloader `wdt_pc`, README, tests and goldens;
  - `cli/src/cable/fwPush.spec.ts` and `cableSession.spec.ts`: tests only, no daemon code;
  - `devices/harness-pro/firmware/scripts/upload-firmware.sh` and `factory_image.py`, and their tests;
  - `Makefile` (`upload-max`);
  - `scripts/ci-plan.py` and its test;
  - the Pro's `test_fw_update.c` table.
- **Out:**
  - a release build, upload, publish or flash;
  - the hello's `ota:"v1"` flip and the fake Max's hello in `cli/e2e/dialMax.e2e.ts`, both with the first release;
  - a Max `flash.sh`;
  - `c5_hold`, and a CI `nm` check on the bootloader;
  - the Desktop's Max picture (roadmap follow-up);
  - any daemon change.

Every Pro file changed is a script, a test, or a table row. The Pro's firmware itself is unchanged.
