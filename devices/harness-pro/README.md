# Harness Pro

Harness Pro runs on the ESP32-P4 V3 board (PCB_LCD_ESP32P4_V3). Its 720 × 720 touchscreen connects to the
Harness daemon over USB.

## Chief of staff

Chief lives on the light. Blue is ready, amber means something needs you, and silver means Chief's voice is muted. Amber sparks on silver mean a message is waiting.

- **Tap** the light and talk. A ripple moves inward as Chief listens, circles the rim while thinking and rolls outward with the answer. Spoken answers leave the center clear. Muted answers and drafts stay readable.
- **Speak back** after a spoken alert or an answer. Chief listens for 20 seconds after playback. Silence closes the mic. Say “That’s all” to finish early. Swipe sideways to leave and discard the open recording.
- **Double-tap** amber to hear the current question or update. Speak after Chief finishes. When muted, double-tap to read and swipe vertically through the questions.
- **Hold** the light for just over half a second to mute or restore Chief's voice. Muted alerts stay silent and leave the microphone off. Tap to ask one question and read the reply.
- Swipe left for **Live** or right for **Decisions**. If the paired Mac display is asleep, the first touch requests a wake.

### Clear a round of questions

1. Tap the light and ask “Who needs me?” Chief reads one question and listens for your answer.
2. Say “Yes, run them now,” “Reply, keep checkout behind the flag,” or “What would you do?” to get a draft. “Next” skips a question. “Say that again” repeats it.
3. Read the preview and tap **Send**. Chief brings up the next question and waits for your answer. One tap sends one reply. After the last reply, Chief counts replies, follows the work and listens for your next question.

### Ask about the team

Try “What's holding up the release?” and “Tell Delta to find the first failing test.” Review the name and message, then tap **Send**. Chief follows the result. Say “Let me know when Atlas finishes” to follow a turn without sending anything.

Ask “What’s happening across my projects?” for an overview. For one project, say its tab or agent name. “How’s Desk OS going?” can be followed by “What’s holding it up?” Ask “What are we working on here?” for the selected Harness tab. Chief uses existing updates and checks for missing reports on demand. A report alone cannot verify a release.

Double-tap amber or tap a question in Decisions. Chief speaks the question and listens for your reply. While muted, double-tap to read.

### In the morning

Say “Good night” to pause speech until you start a conversation. A reconnect stays silent. Tap the light and ask “What changed overnight?” Chief looks for decisions, blockers and results heard in the past 12 hours. Ask “And Desk OS?” to narrow it down, then “Did it ship?” Chief can tell you when the reports are insufficient.

### After a meeting

Ask “What did I miss?” when you get back. Chief can give the count of finished turns and the first question together. Answer in the same conversation. Your reply goes to that person only after you tap **Send**.

For a failed run, ask “What failed?” If Chief offers a fix, say “Do it.” Check the name and request, then tap **Send**. Ask “Where did we land?” to hear the latest report. When a watched run reports passing tests and another question is waiting, Chief can mention both in one update.

### One decision for several agents

When several agents report the same failing check, Chief can offer a fix and a review in one alert. Say “Do it” or “Show me the plan.” You can also ask “What would you do?” Read both steps and tap **Send plan**. Or name both agents yourself. “Tell Atlas to fix the Linux build. After tests pass, have Delta review.”

Chief watches the next turn and asks for review only if the worker reports at least one passing test and zero failures. Ask “Where did we land?” or “Did the review start?” to hear the last reported step. A queued review is still waiting to start. Say “Cancel my review” to stop a pending review. A lock, disconnect or one hour without a result ends the plan.

### Decisions

- Tap a question to return to Chief and discuss it. Swipe up for more. When the last one is resolved, Chief comes back.
- “My priority is checkout.” “Remember I prefer short updates.” “Forget my preferences.”
- “Warn me at 100,000 tokens a day.” A warning appears at 80% of the target. Reported commits and tests describe local work.
- Ask “How much Codex do I have left?” for usage or “What merged today?” for linked checks.
- Say “Watch CI” to hear when pending or failing checks change. It stops after 30 minutes, on lock or disconnect, or when you say “Stop watching CI.”
- Say “Let me focus for 25 minutes” for quiet and a catch-up when you return. Putting two requests aside within two minutes quiets speech for 15 minutes.

[Chief setup and limits](docs/chief.md) covers pairing, notices, audio and what leaves the computer.

## Live

Swipe left from Chief. Tap a worker to start a voice note. A green ring fills the tile and moves with your voice. Pause as long as you need within the ten-minute recording limit. Tap the same tile to send the transcript or swipe up to discard. Only Chief speaks.

- **All** shows the roster. Tap a team or app name to filter. The pinned grid icon cycles through 3×3, 2×2 and 1×1. All tabs keep that size, even after a restart. Scroll the agents vertically. Live remembers the last tab when you swipe away and return. Swipe right for Chief.
- The latest matched prompt comes first, typed on the paired Mac or delivered through Pro. Opening a chat and automated work do not count. At the top, new prompts update the order. Scrolling, a touch or a recording holds the grid still.
- Hold a tile for a closer look. Tap there to record a note. Swipe right to return to the grid. Decisions live on their own page.

Without the paired Chief, the board is home. Tapping an ordinary tile opens the chat on the computer.

The board and its shortcuts use the existing cable events and IDs. The roster holds 100 agents, with up to
20 additional request rows. The device does not grant permission when opening a question.

Render the firmware with synthetic data from `firmware/` to check the unpaired grid, queue and voice states. For paired screens, run `PRO_REVIEW_DIR=/tmp/pro-review bash test/test_pro_sim.sh`.

```sh
python3 test/pod_render.py tabs:working:keys:needs tabs:working:keys:second tabs:working:keys:hundred:needs inbox:needs talk:fw talk:fw:quiet talk:fw:send --now 118340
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

`run.sh` also runs the app, hello and voice-gate tests. It can also check the Pets render time (`test/test_ph_perf.sh`: each screen within 85% of its recorded host time in `test/ph_perf_baseline.txt`). That check is opt-in, because absolute microseconds recorded on a Mac are flaky on shared or Linux CI machines: run it with `PH_PERF=1` (`PH_PERF_RECORD=1` prints fresh numbers).

Golden screens: `firmware/test/golden.sh --check` renders every Pod screen at five instants and compares hashes with
`test/golden.txt` (or `golden-liberation.txt` when `PRO_FONT` is Liberation). Run it after any change to drawing or
assets; it must match. Rewrite the baseline (`golden.sh` without `--check`) only for an intended visual change.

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
`pod_pet_for("codex")` returns it ahead of `ht_pets`. It is drawn at zoom 8 in the Agent room and on the voice screen; the cards, Inbox and Recap draw it below 1x, in sixteenths.
The generator copies the round's Codex timings and geometry as literals, so a retime on the round does not propagate: update them by hand.
`test/codex_size.py` holds its on-screen size.

From 1 to 25 December by the device's local date (none without one), Claude and Codex wear a Santa hat, done has a gift and their
room and Talk snow (`pod_xmas_on`, `pod_pet_season`). `firmware/scripts/gen_pro_xmas.sh` builds the art into `firmware/main/pod/pets_xmas.c`.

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
- `firmware/main/cable/`: cable link, frame parsing, JSON guard, features, machines, scroll.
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
