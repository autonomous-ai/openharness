# Harness Pro

Harness Pro runs on the ESP32-P4 V3 board (PCB_LCD_ESP32P4_V3). Its 720 × 720 touchscreen connects to the
Harness daemon over USB.

## Chief

The Pro is where a person talks with Chief, their chief of staff ([start here](docs/chief-start.md), [how it works](docs/chief.md)). It has three screens, one
swipe apart, and starts on the one in the middle.

- **The light** is where you talk with Chief. Bright blue, it moves with whoever talks, Chief or you: when Chief stops, it is your
  turn. Say nothing and it sinks as your time runs out. Dim blue with one bright head running round: Chief thinks. Small and dim:
  nobody talks, and the microphone is shut (silver: quiet; grey: this computer has no Chief).
- **Decisions**, a swipe right, is what waits for you, the most pressing first, and since when. Tap one to talk about it.
- **Live**, a swipe left, is your agents.

Tap the light and speak, about anything. When something needs you, Chief begins by itself. After each answer the microphone is
open for 20 seconds, so neither of you starts over. Say bye, or nothing, and the talk is over. Whatever you were looking at, the
light comes as a talk begins and goes again when it is over. The microphone is open on the light and nowhere else: swipe away
while Chief listens and it shuts, swipe away while Chief speaks and you hear the end of it, but nobody listens after that.

- Tap while Chief speaks and it stops to listen. Tap while it listens and the microphone is shut: what you said until then is
  answered, and it listens again only where it asks you something. Tap while it thinks and the talk is over.
- In a loud office Chief goes by your voice, the nearest one, and answers when you are done.
- Hold the light for more than a second for quiet, and again to end it. Chief says each time what that does, and begins nothing while it
  is quiet.
- Try "What's waiting?", "Why?", "Tell Docs to wait until Monday", "Just the first two", "The rest tomorrow" and "Louder".

Chief says "Sent" once the agent has your words, and not before.

## Live

A swipe left from the light: a tile for each agent. What you say to one goes to that agent alone, never to Chief.

- Tap a tile and speak; tap it again and the note is sent. A swipe up discards it. The same light fills the tile meanwhile and
  moves with your voice. A pause ends nothing: a note may be ten minutes long.
- Hold a tile for a closer look, and tap there to speak. A swipe right goes back.
- The names over the tiles choose a team or an app, **All** is everyone. The grid icon goes through 3×3, 2×2 and 1×1, and the
  Pro keeps that size.
- Whoever you wrote to last comes first, on the Pro or at the computer. The tiles hold still while you scroll, touch or speak.

While Chief is away the light and the decisions are grey, and Live works in full. It holds 100 agents.

See any screen without a board, from `firmware/`:

```sh
python3 test/pod_render.py chief:listen:loud decisions decisions:none decisions:viet live live:note look:desk --now 118340
PRO_REVIEW_DIR=/tmp/pro-review bash test/test_pro_sim.sh   # the frames of the whole walk
```

## Build

Needs ESP-IDF 5.5.4 (installed at `~/esp/esp-idf-5.5.4`) and Python with Pillow (the build generates the fonts).

```sh
. ~/esp/esp-idf-5.5.4/export.sh
cd devices/harness-pro/firmware
idf.py -B build -DPROJECT_VER=0.0.99-pod build
```

- `PROJECT_VER=0.0.99-pod` keeps a dev build from being overwritten by the daemon's OTA update.
- The picture and touch are drawn in the panel's own orientation; there is no turn and no setting.

## Flash

```sh
devices/harness-pro/firmware/scripts/flash.sh [--build-dir DIR]
```

The script checks the chip revision (ESP32-P4 v3.2) and the MAC before it writes anything, and exits with status 2 if
either differs. Never bypass it. The script stops the daemon for the flash and starts it again afterwards.
Flash with one board per USB hub: while another Harness board (Pro, Max or round dial) shares the Pro's hub, the
script names it and exits with status 3 before it stops the daemon.

## Factory image

After a release build (`upload-firmware.sh` builds into `build-release/`), from `devices/harness-pro/firmware`:

```sh
python3 -I scripts/factory_image.py build-release
```

It writes `build-release/harness-pro-<version>-factory.bin`, one file for 0x0, and prints its size, sha256 and
version. It builds, flashes and uploads nothing. The factory writes it on an erased chip:

```sh
esptool --chip esp32p4 erase-flash
esptool --chip esp32p4 write-flash 0x0 harness-pro-<version>-factory.bin
```

The version is the one published to the `harness-pro` OTA key. Units on the vendor's `1.0.2-v3` image never receive
OTA (the suffix): rewrite them with this file.

## Host tests

No board needed. Python 3, Pillow, a C compiler, and an ESP-IDF checkout with `components/json` (set `IDF_PATH`;
default `~/esp/esp-idf-5.5.4`).

```sh
bash devices/harness-pro/firmware/test/run.sh
python3 devices/harness-pro/firmware/test/test_tree_isolation.py
python3 devices/harness-pro/firmware/test/test_fonts.py
```

`run.sh` runs every part and names each red at the end. It also runs the app, hello and voice-gate tests, and three on the whole firmware built for the host:

- `test/test_pro_sim.sh` walks through every rule of [chief.md](docs/chief.md) by touch, sound and the computer's frames.
- `test/soak_pro_sim.py [minutes] [seed]` plays a person and a computer at random, by the same rules: ten minutes in `run.sh`,
  an hour or another seed by hand.
- `test/stress_pro_app.sh [seconds] [seed]` runs the app under its five real tasks with ThreadSanitizer.

By hand, as it needs cli's packages too (`npm ci` in `cli`): `test/real_cable.sh [minutes] [seed]` puts the same firmware and the computer's
own cable code (`cli/src/cable`) at the two ends of one wire, and plays chief.md's rules and a day by chance on them. Every other test
plays one of the two ends itself. Run it after a change to either end of the cable.

It can also check the render time (`test/test_ph_perf.sh`: each screen within 85% of its recorded host time in `test/ph_perf_baseline.txt`). That check is opt-in, because absolute microseconds recorded on a Mac are flaky on shared or Linux CI machines: run it with `PH_PERF=1` (`PH_PERF_RECORD=1` prints fresh numbers).

Golden screens: `firmware/test/golden.sh --check` renders every screen at five instants and compares hashes with
`test/golden.txt` (or `golden-liberation.txt` when `PRO_FONT` is Liberation). Run it after any change to drawing or
assets; it must match. Rewrite the baseline (`golden.sh` without `--check`) only for an intended visual change.
It takes the Pillow CI has (12.1.1) and no other: another version bakes the letters into other bytes.

PR CI runs these host tests, the golden check (Liberation baseline) and a real ESP-IDF v5.5.4 build that fails
when `harness_pro.bin` outgrows the `ota_0` partition, for any change under `devices/harness-pro/`.

Fonts: the generator uses Helvetica on macOS and the bundled Liberation Sans elsewhere. Tests and CI set
`PRO_FONT=devices/harness-pro/firmware/fonts/LiberationSans-Regular.ttf`. The generated `pro_fonts.c` is a build
artifact: never commit it.

## Pets

`firmware/scripts/import_pets.sh <round-habitat-dir>` copies the round dial's `pets.c` and `pets.h` into
`firmware/main/pod/`. It is a one-way copy, run only on request. It then runs `prune_pets.py`, which drops what Pod
never plays (the alert scenes, the small working and done loops) and Codex's row.

Codex is HD and is not imported: `firmware/scripts/upscale_codex.py` upscales the art into `firmware/assets/codex/hd`,
`firmware/scripts/gen_pro_codex.py` turns that into `firmware/main/pod/pets_codex.c` (`pod_codex_pet`), and
`pod_pet_for("codex")` returns it ahead of `ht_pets`. It is drawn at zoom 8 in the closer look; Live's tiles draw it below 1x, in sixteenths.
The generator copies the round's Codex timings and geometry as literals, so a retime on the round does not propagate: update them by hand.
`test/codex_size.py` holds its on-screen size.

## Size

No Wi-Fi: the Pro talks over the cable only, and the module's ESP32-C5 is held in reset. Fonts 42 and 56 carry masks
only for `# > _ ?`, and font 32 only for `> _` (`test_fonts.py` fails on any other character drawn at those sizes). The image is about 1.87 MB;
`docs/size-baseline.txt` has the before and after.

## Crashes and updates

- A panic always reboots (JTAG-aware halting is off). Its backtrace, the phase each task was in (`ota.write`,
  `render`, `power.read`, `cable.read`, `voice.*`), the last cable byte and the internal heap are kept in RTC memory
  (`sys/last_words.c`, `sys/crash_record.c`). After a panic or watchdog reset the next session logs them as
  `crumbs:` lines with the reset reason and the last log lines. Decode the backtrace with `addr2line` against the ELF of the
  version the unit ran. A power cut clears RTC memory, so it leaves no crumbs. Each boot's first session also logs an
  `AXP2101 power` line: the PMIC's own power-on and power-off source and its supply limits, as raw register hex, as
  the chip came up.
- Board V3 has no cell, so each unplug returns the AXP2101 to its OTP values. Every boot writes its input limits: VSYS
  minimum ~4.7 V (REG 0x14), VINDPM ~4.36 V (0x15) and the VBUS input current limit ~1500 mA (0x16), and turns on its
  VBUS, VSYS and PMIC temperature ADC channels (0x30). Once a minute the render task reads the supply and logs a
  `power tag=alive` line: VBUS and VSYS in mV, `pmic_c` (the AXP2101's own temperature, not the P4 die's), VBUS good,
  input current limit and thermal regulation, `limits_set` (whether the boot's limits and the ADC enable held: a failed
  ADC enable makes it 0 too), and the reads done, failed and skipped (during a recording or a beep).
- The task watchdog (10 s) covers the render task and the cable reader task; the interrupt watchdog is on. A hang
  becomes a TASK_WDT or INT_WDT panic with a backtrace. A bare `WATCHDOG` reason with no `panic backtrace` is a
  hardware watchdog: read the `crumbs:` task lines, the stale one is the stuck task.
- A new OTA image is confirmed late: after 60 s up with a cable session that has stayed up 30 s, or after 180 s up
  with no cable. A reset before then rolls back to the previous image (the daemon does not offer a written version
  again).

## Layout

- `docs/`: the cable contract and the port inventory.
- `firmware/main/app/`: app layer, touch, and the glue between the Pod model and the cable.
- `firmware/main/audio/`: microphone capture, recorder and the voice state machine.
- `firmware/main/board/`: board pins, I2C, the AXP2101 (chargers off, input limits, the supply's minute read), the C5
  held in reset and the board input pins. Navigation uses the touchscreen.
- `firmware/main/cable/`: cable link, frame parsing, JSON guard, features, machines.
- `firmware/main/display/`: panel and bus, GT911 touch, compositor, canvas, terminal, fonts.
- `firmware/main/pod/`: the Pod model, navigation, views, pets and engine logos.
- `firmware/main/sys/`: config store, device MAC, last words and crash record, RAM telemetry.
- `firmware/fonts/`: bundled Liberation Sans for tests and CI.
- `firmware/scripts/`: font generator, flash, factory image, pet import, logo generator.
- `firmware/test/`: host tests, host stubs and the tree-isolation check.

## Daemon contract

The device follows [docs/cable.md](docs/cable.md). A capability in the hello turns on extra daemon output; a daemon
that predates one ignores it. The nine capabilities:

- `swarms: "members-v1"`: agent ids and members on each swarm tab.
- `recap: "long-v1"`: the full answer text on a summary.
- `activity: "steps-v1"`: step, action and elapsed time on turn activity.
- `stats: "turn-v1"`: the counts on a finished turn (tests, commits, tokens).
- `player: "library-v1"`: the paged player library request and reply.
- `ota: "v1"`: the daemon may offer firmware over the cable.
- `appFilter: "v1"`: every app's agents (`host` and `caps` on `agent`, `view` and `tab` on `agents.end`), the
  `apps` list, and `app.pick`.
- `questionTier: "v1"`: a question told again comes back with `tier: "list"`, a silent row.
- `appCards: "v1"`: `working` on each `apps` row.

The welcome features the Pro reads: `player.library`, `resync`, `apps.switch`, `question.tier`.

## Further reading

- [Design spec](../../docs/superpowers/specs/2026-10-11-harness-pro-firmware-design.md)
- [Implementation plan](../../docs/superpowers/plans/2026-10-11-harness-pro-firmware.md)
- [Port inventory](docs/port-inventory.md)
