# Chief on the Harness Pro: the firmware

The Pro is the glass, the microphone and the speaker of Chief. It decides nothing: it shows one light, hears a finger and a voice, and tells the
computer. All of it is C11 on an ESP32-P4 (ESP-IDF 5.5.4) under `devices/harness-pro/firmware`. Read `../docs/chief.md` first: "A talk, and three
screens" is what a person gets, "On the cable" is the contract with the computer, frame by frame. Change a row there in the commit that changes the
code, with "(from firmware x.y.z)": both ends are built from it. The newest image is 0.1.6429, whose code is on the branch as of 617cc8b327.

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

`test/pro_sim.sh . <folder>` builds that `pro_sim`; the stories also want `TMPDIR=/tmp` and Claude Code installed. Start with the walk (red first), then `real_cable.sh`: it found in one night what neither end's own tests could. An image:
`idf.py -B build-x -DPROJECT_VER=<x.y.z> -DPRO_PYTHON=<python with Pillow> build`, then `scripts/upload-firmware.sh --check-only <bin>`.

**Flaky.** Nothing is known to be on the simulator's own clock: a red run repeats with its seed. But a red day by chance is more often a slip of the
day than of the firmware (the soak's last four stops all were): a picture looked at too late, a rule stricter than chief.md. Replay the
seed, read the log to its end, and check a loosened rule against a firmware broken on purpose. The stories in `cli/e2e` run in real time: at a load
over 100 the computer answers in 8 s instead of 3. Two `golden.sh` in one folder break each other. `test_ph_perf.sh` is opt-in for that reason.
**What no test here shows:** the USB stall below, the flash's time, loudness, brightness, a real finger. Only a board does.

## Open, the worst first
1. **The Pro goes dark in the middle of something and is back after four seconds.** Its USB block does not answer a read of its receive FIFO, and the
   firmware resets at once (`usj.reset`, #4851). In every image. The times point to a clock that is set, or a picture of the whole glass with its log
   line, in the millisecond of that read. In an image's first minute it means more: that image is taken back and offered again, 45 s a round.
   *See it:* `crumbs: usj.reset` in the log after the restart; `addr2line` on the build's ELF names the code. *Files:* `cable_link.c`, `app_main.c`,
   `fw_update.c`, and `FW_DRAWS_MS` in `cli/src/cable/cableSession.ts`. *Next:* count resets a day on 0.1.6429, which keeps those things apart at a
   restart and at an update's start. Then the vendor's errata, and the burst of lists after a greeting. The cause itself is not known.
2. **They say something, the light thinks for up to a minute, and nothing comes.** One frame from the Pro was lost, the `voice.end`. Nothing tells the Pro:
   its frames are not acknowledged, only the computer's are numbered. *See it:* `real_cable.sh 8 <seed>` with a seed that divides by 3 damages bytes.
   *Next:* the computer ends a recording itself where `last` came, or no sound for two seconds.
3. **Harness has ended, and the light still looks alive.** For up to 15 s (`SILENCE_MS` in `pro_cable.c`) a tap opens the microphone for nobody. The
   tap is kept for the next Harness (from 0.1.6427), what they said is not. *See it:* the flows "after Harness ended". *Next:* Harness says
   `chief.gone` as it ends on purpose, and a tap on that dim light waits as an early one does (`early_at` in `pro_app.c`).
4. **The Mac is locked, an agent ends its turn, and the glass lights for a minute with "Waiting for Mac".** The older rule for alerts (#5553,
   `PRO_WAKE_ALERT` in `pro_app.c`). With Chief, who speaks after the unlock, it may be one thing too many. A decision about the product, not a bug.
5. **Quiet is forgotten when the Pro is unplugged.** It lives in memory alone (`quiet` in `struct pod_chief`). *Next:* keep it in `config_store.c`.
6. **A tap is lost if the finger is down in the very moment the cable's session changes** (`pod_ui_touch_cancel` in `pro_app_chief_disconnect`). Rare.
7. **Not measured on a board:** quick double taps and the hold of 1.2 s in many hands, how loud Chief is across a desk, the pictures a second while
   it listens (`frames screen=listen` in the log should say about 30), a day with codecs that stay open (`mic_before`, `mic` in `chief played`).

## Tried or thought through, and dropped
- **Opening and closing the codecs at every turn** (measured): it sets the I2S clocks, and in that very millisecond fell 18 of a day's 27
  lost frames and all three of its resets. Both are opened once, before the cable starts, the speaker first, and stay open.
- **Volume over 60 of 100** (measured at 90): the board lost all power as Chief began to speak.
- **A hold of 0.55 s for quiet** (seen with a newcomer): a slow press set it quiet and nobody knew. 1.2 s now, and Chief says which it is.
- **Three seconds for a tap from before Chief is there** (measured): the first time ever he takes up to 9 s. Ten now.
- **What a tap means by the light as the finger lifts**: a clip that ended under the finger turned "stop" into "end the talk". It
  counts what the glass showed as the finger came down, less the 0.4 s from the eye to the hand (`POD_SAW_MS`).
- **A listening light that sinks to the light at rest**: an open microphone looked shut in its last seconds. It stops a step above (`STEP`).
- **An `over` or `pause` told although the computer knows already** (days by chance): it ended the next talk. A new `talk` or `next` drops a pending one.
- **Emptying the FIFO before the USB driver starts** (not tried): that is the very read that stalls.
- **Taking the Pro off the bus while it starts** (not tried): if it dies in between, the port is gone until its power is cut (`cable_link_replug`).

**Ideas nobody has tried:** a faster start (2.7 s from power to the first greeting, 1.7 of them the bootloader and the system; an image over the cable
cannot change the bootloader) with `CONFIG_SPIRAM_MEMTEST=n`, and by drawing the light while the panel starts.
