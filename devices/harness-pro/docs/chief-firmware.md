# Chief on the Harness Pro: the firmware

The Pro is the glass, the microphone and the speaker of Chief. It decides nothing: it shows one light, hears a finger and a voice, and tells the
computer. All of it is C11 on an ESP32-P4 (ESP-IDF 5.5.4) under `devices/harness-pro/firmware`. Read [chief.md](chief.md) first: "A talk, and three
screens" is what a person gets, "On the cable" is the contract with the computer, frame by frame. Change a row there in the commit that changes the
code, with "(from firmware x.y.z)": both ends are built from it.

**The image to use is 0.1.6428** (commit 7e41008f3f): it runs on a board. This branch builds its very code, plus main's USB driver once main is
merged. Never put 0.1.6429 or 0.1.6430 on a Pro, and read point 1 before you put on any other.

## Where things are (`main/`)
- `app/pod_glue.c`: what a touch means and how a talk goes: `light_tap`, `begin_talk`, `pod_ui_talk_over`, `pod_ui_return`. Times in `pod_glue.h`.
- `app/pro_app.c`: the app under one recursive lock. `settle()` queues what is to be done, `leave()` does it after the lock. Chief's clips
  (`pro_app_chief_say`, `_audio`, `_played`), the microphone, the tick, the times at the top (`CHIEF_PAUSE_MS` 1050, `CHIEF_ASKED_MS` 10000 ...).
- `pod/pod_model.h`, `struct pod_chief`: all that a talk knows, each field with why. `pod/decisions.c`: the rows. `pod/home/ph_light.c`: the light.
- `cable/pro_cable.c`: every frame in and out (`handle_chief`). `cable/cable_link.c`: the USB driver, its reader and its sender.
- `audio/audio_capture.c`: codecs, amplifier, supply. `audio/voice_buffer.c`: the ear that tells a voice from a room.
- `app_main.c`: the order of the start. `sys/fw_update.c`: images, trial, way back. `sys/last_words.c`: what the last start died of.
Harness Max builds on the same `pod/`, `cable/` and `sys/` without Chief (`PRO_CHIEF`): run its suite after a change there.

## Tests (no board needed: a C compiler, Python 3 with Pillow, `IDF_PATH`)
| What | Command (in `devices/harness-pro/firmware`) | Time here |
|---|---|---|
| All of the Pro / of the Max | `test/run.sh` / `../../harness-max/firmware/test/run.sh` | 8 to 9 / 1 to 2 min |
| The walk: every rule, by touch, sound and frames | `test/test_pro_sim.sh` | 2 to 3 min |
| A day by chance | `test/soak_pro_sim.py 60 <seed>` | 2 min |
| Five real tasks under ThreadSanitizer | `test/stress_pro_app.sh 30 <seed>` | 1 min |
| Every screen's picture | `test/golden.sh --check`, again with `PRO_FONT` | 1 min |
| This firmware on the computer's real cable code | `npm ci` in `cli`, `test/real_cable.sh [minutes] [seed] [words of a flow]` | 2 min |
| ... on a real daemon and Chief process | `PRO_SIM=<pro_sim> npx vitest run --config vitest.e2e.config.ts e2e/chiefReachesPro.e2e.ts` in `cli` | 90 s a story |

`test/pro_sim.sh . <folder>` builds that `pro_sim`; the stories also want `TMPDIR=/tmp` and Claude Code installed. Start with the walk (red first),
then `real_cable.sh`: it found in one night what neither end's own tests could. An image:
`idf.py -B build-x -DPROJECT_VER=<x.y.z> -DPRO_PYTHON=<python with Pillow> build`, then `scripts/upload-firmware.sh --check-only <bin>`. A Pro takes
only a higher number than its own (`shouldOffer` in `cli/src/cable/fwPush.ts`): one that has 0.1.6428 is offered no release 0.1.64.

**Flaky.** Nothing is known to be on the simulator's own clock: a red run repeats with its seed. A red day by chance is more often a slip of the day
than of the firmware (the last four stops all were): read its log to the end, and check a loosened rule against a firmware broken on purpose. The
stories in `cli/e2e` run in real time and slow down with the Mac. Two `golden.sh` in one folder break each other.
**What no test here shows:** the supply, the USB stall below, the flash's time, loudness, brightness, a real finger. Only a board does.

## Open, the worst first
1. **An update took a Pro's power, twice. The cause is not known.** 0.1.6430, put on over 0.1.6428, went dark 2.27 s after its restart, both times to the
   millisecond. The supply itself dipped (`on=0x04`, no crumbs); once 0.1.6428 was back by itself, once only after the cable was pulled.
   *Known:* 2.27 s is where a start sets up I2S and the codecs, with the backlight at full for 80 ms. The cable and its driver start later, and up to
   there 0.1.6430 runs the code of 0.1.6428, built with the same settings. *Best guess, even odds:* the restart *out of* 0.1.6428, the first image
   that leaves both codecs on: a restart resets the CPUs alone, I2S and codecs run on. Then any update from 0.1.6428 can do it. Against it: they were
   on once after a reset of the whole chip, and that start went well; and the amplifier, the one load big enough, should be off by its pin.
   *Next,* on a board whose owner sits beside it, its cable in a port of the Mac itself (or write the image with `idf.py flash`, which starts it from a clean reset): (a) 0.1.6428's own code over it, under a higher number: if
   that dies too, it is the restart and not the image; (b) an image that waits 2 s before each step of that start: the time of `closed` names the step;
   (c) then switch amplifier, codecs, I2S and backlight off before `esp_restart` (`fw_update_restart`) and first thing in `app_main`, and let the
   light come up low: `pro_display_init` sets it to full, whatever brightness is kept.
2. **The Pro goes dark in the middle of something and is back after four seconds** (`crumbs: usj.reset`, #4851). Its USB block does not answer a read, and
   the firmware resets at once; an image in its first minute is taken back and offered again, three times an hour at most. **Main's driver most
   likely has the cure** (`usj_fifo.h`, #5191): the old one read the block's data register before every byte it *sent*, too. At full load on one Pro it
   died after 1.1 s, at the same instruction as our resets (`0x480075a0`); the new one lost no byte in 5 minutes. With Chief it has not run yet.
   *See it:* count `usj.reset`, and `seq_gaps` in the `alive` line; `scripts/usj_flood.py` provokes it on a board. The computer waits 300 ms before an
   image's first bytes (`FW_DRAWS_MS`, `cli/src/cable/cableSession.ts`): keep that.
3. **Mended at the computer: they said something, the light thought for up to a minute, and nothing came.** One frame from the Pro was lost, the
   `voice.end`, and its frames are not acknowledged. The computer now ends a recording to Chief itself after two seconds with no sound in it
   (`watchChiefSound` in `cableSession.ts`). *See it:* `real_cable.sh 8 <seed>` with a seed that divides by 3 damages bytes.
4. **Harness has ended, and the light still looks alive.** For up to 15 s (`SILENCE_MS` in `pro_cable.c`) a tap opens the microphone for nobody. The
   tap is kept for the next Harness (from 0.1.6427), what they said is not. *See it:* the flows "after Harness ended". The computer's half is
   mended: Harness says `chief.gone` to each Pro as it ends on purpose (`ChiefDesk.stop` in `chiefPro.ts`); a Pro moved to another computer is
   told nothing, and one whose Harness restarts is greeted again. *Next:* a tap on that dim light waits as an early one does (`early_at` in
   `pro_app.c`): the Pro's half.
5. **The Mac is locked, an agent ends its turn, and the glass lights for a minute with "Waiting for Mac".** The older rule for alerts (#5553,
   `PRO_WAKE_ALERT` in `pro_app.c`). With Chief, who speaks after the unlock, it may be one thing too many. A decision about the product, not a bug.
6. **Quiet is forgotten when the Pro is unplugged.** It lives in memory alone (`quiet` in `struct pod_chief`). *Next:* keep it in `config_store.c`.
7. **Not measured on a board:** double taps and the hold of 1.2 s in many hands, how loud Chief is across a desk, pictures a second while it listens.

## Tried or thought through, and dropped
- **Opening and closing the codecs at every turn** (measured): in that very millisecond fell 18 of a day's 27 lost frames and all three of its resets.
  Both are opened once, before the cable starts, the speaker first, and stay open. We took the I2S clocks for the cause; it may have been the log
  lines of the opening, sent while his voice came in (point 2). And codecs that stay on are what point 1 suspects: with main's driver, measure it again.
- **Volume over 60 of 100** (measured at 90): the board lost all power as Chief began to speak.
- **A hold of 0.55 s for quiet** (seen with a newcomer): a slow press set it quiet and nobody knew. 1.2 s now. **Three seconds for a tap** from before
  Chief is there (measured): the first time ever he takes up to 9 s. Ten now.
- **What a tap means by the light as the finger lifts**: a clip that ended under the finger turned "stop" into "end the talk". It
  counts what the glass showed as the finger came down, less the 0.4 s from the eye to the hand (`POD_SAW_MS`).
- **A listening light that sinks to the light at rest**: an open microphone looked shut in its last seconds. It stops a step above (`STEP`).
- **An `over` or `pause` told although the computer knows already** (days by chance): it ended the next talk. A new `talk` or `next` drops a pending one.
