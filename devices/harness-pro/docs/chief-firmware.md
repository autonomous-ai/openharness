# Chief on the Harness Pro: the firmware

The Pro is the glass, the microphone and the speaker of Chief. It decides nothing: it shows one light, hears a finger and a voice, and tells the
computer. All of it is C11 on an ESP32-P4 (ESP-IDF 5.5.4) under `devices/harness-pro/firmware`. Read [chief.md](chief.md) first: "A talk, and three
screens" is what a person gets, "On the cable" is the contract with the computer, frame by frame. Change a row there in the commit that changes the
code, with "(from firmware x.y.z)": both ends are built from it.

**Images.** 0.1.6437 runs on a board since 30 December. 0.1.6440 (a weak port), 0.1.6441 (the new look of LIVE) and 0.1.6442 (back and forth on it) were
built that evening, and no board had shown them yet. From 0.1.6431 to 0.1.6455 all are without main's USB driver (#6439); it is in every one since 0.1.6456 and stays: on a board
in daily use 435 frames were lost and four watchdog restarts came in 4.9 hours without it, and none of either in 3.7 hours with it (31 December). Never put 0.1.6429 or 0.1.6430 on a Pro, and read point 1 before you put
on any other.

## Where things are (`main/`)
- `app/pod_glue.c`: what a touch means and how a talk goes: `light_tap`, `begin_talk`, `pod_ui_talk_over`, `pod_ui_return`. Times in `pod_glue.h`.
- `app/pro_app.c`: the app under one recursive lock. `settle()` queues what is to be done, `leave()` does it after the lock. Chief's clips
  (`pro_app_chief_say`, `_audio`, `_played`), the microphone, the tick, the times at the top (`CHIEF_PAUSE_MS` 1050, `CHIEF_ASKED_MS` 10000 ...).
- `audio/pro_recorder.c`: the capture task, and the microphone's one reader. While nobody records it listens to the room ten times a second (`room_hears`), for one
  thing: whether people talk near the Pro (`voice_room_t` in `voice_buffer.c`: on after about a second of a voice whose pitch moves, off after ten
  seconds without; a machine's stands, and one that starts was taken for people until 0.1.6494. Each voice that begins that, and each hum that was nobody, is a line `room:` of numbers in the Pro's log). A yes or no goes out
  (`chief.control voices`, from the tick), nothing else, and no sound is kept. A recording wakes the task at once. Nothing is heard during a clip or a chime.
- `pod/pod_model.h`, `struct pod_chief`: all that a talk knows, each field with why. `pod/decisions.c`: the rows. `pod/home/ph_light.c`: the light.
- LIVE: `pod/home/ph_overview.c` says what a key shows and how it changes, `pod/pod_key.c` lays it into the picture. The keys are pictures
  (`assets/live`), the figures are cut from the pets by `scripts/live_figures.c`; after a change of either run `scripts/gen_live_art.py`.
- `cable/pro_cable.c`: every frame in and out (`handle_chief`). `cable/cable_link.c`: the USB driver, its reader and its sender.
- `audio/audio_capture.c`: codecs, amplifier, supply. `audio/speech_power.c`: how loud a port lets Chief be. `audio/voice_buffer.c`: the ear that tells a voice from a room.
  `audio/pro_recorder.c`: one recording goes on as the next with no sample lost (`pro_rec_next`), for the turns on a line of LIVE.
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
**What no test here shows:** what a port really gives, the USB stall below, the flash's time, loudness, brightness, a real finger. Only a board does.

## Open, the worst first
1. **A weak port takes the Pro's power as Chief speaks.** 30 December: a second device came onto the hub, the supply stood at 4.60 V in place of 4.80, and the
   Pro restarted forty times, 0.1 to 0.6 s into his voice each time. The power chip said `on=0x04 off=0x00`: the port itself broke down, under 3.75 V.
   *Mended from 0.1.6440 on, and no board has shown it yet:* his volume comes from the supply before the first sample, nothing is heard until the start
   has settled, and a clip that took the power is known to the next start (`speech_power.h` has the numbers and where they are from).
   **On a good port too he went mute** (31 December, 0.1.6446, 4.97 V): one value of the chip, 0.2 V low inside, was taken for three, as it measures once a second and
   was read every 20 ms. The clip was turned down, again, and stopped within 0.4 s, and the flash kept that not a word is safe there. Now a step waits for a value from after the one
   before, a port of 4.68 V or more always has 30 at the least, and such a note from an older image is dropped at the start.
   **And on a good port in a weak moment** (31 December, 16:37 and 17:20, a hub): both clips began 40 and 100 mV under what that port gave at the start of all 160 others,
   which held, louder ones among them. *Since 0.1.6458* a clip that begins more than 25 mV under the port's own usual is at 45, and so is each for an hour after a fall. The usual is
   learnt from the clips (`port_usual.h`), eight of them on a new port, and kept in the flash. Each clip comes up over 100 ms. Two falls are few: the 25 mV are a guess, and that 45 holds in
   such a moment is not measured. `usual_mv=` at the end of `chief plays` says that a clip was softer for it, 0 while the port is not known.
   *See it:* `chief plays volume= vbus_mv=` and `chief played ... vbus_min_mv=` in the log. *Next,* with a meter in the cable: what the amplifier really
   pulls at 60, and whether the backlight should go down a little while he speaks on such a port. The chip's input limit (`vindpm`, 4.36 V) stays: lower, the
   Pro would only pull harder there.
   An **update took a Pro's power, twice** (0.1.6430 over 0.1.6428, `on=0x04` too). Both codecs were still on from the image before. Since 0.1.6431 a start puts the
   amplifier, both codecs and I2S to sleep before anything else (`audio_quiet`, `sys/start_box.h`), and each update since came up at the first try.
2. **The Pro goes dark in the middle of something and is back after four seconds** (`crumbs: usj.reset`, #4851). Its USB block does not answer a read, and
   the firmware resets at once; an image in its first minute is taken back and offered again, three times an hour at most. **Main's driver most
   likely has the cure** (`usj_fifo.h`, #5191): the old one read the block's data register before every byte it *sent*, too. At full load on one Pro it
   died after 1.1 s, at the same instruction as our resets (`0x480075a0`); the new one lost no byte in 5 minutes. With Chief it has not run yet.
   The read before each byte sent also explains lost frames: it can take a byte out of a packet that waits, and the frame fails its CRC. A Pro on
   0.1.6452 (the old driver) had 24 to 31 `link_corrupt` and 26 to 34 `seq_gaps` in 20 minutes, and each was asked for anew. `ring_drop` 0 beside
   that says the bytes went below the driver, so neither a slow reader nor a full buffer lost them; a bad cable would have to be ruled out by another one.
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
6. **Not measured on a board:** double taps in many hands, how loud Chief is across a desk; what the new LIVE costs a picture (by this Mac's
   time 3 ms for a key that calls, 21 of 33 for a talk with eight agents at work: `frames screen=live`); and in a real office whether "half as loud as they" tells the
   person from the next desk (`theirs` in `struct pod_chief`, `LINE_NEAR_MS` in `pro_app.c`). *See it:* a clip that no press asked for says `chief: clip N not taken`.
8. **A press on another key of LIVE while they still speak loses about 25 ms of sound, 50 at worst.** The recording for the next agent begins when the last one has let go (4 ms after
   its last sample, by ten recordings of a real board), at the app's next pass (33 ms) and at a block of 10. No word is lost by it. *See it:* `pro_sim` with `sends=250` makes it as long
   as a sentence's first word. *Next, if a board ever needs it:* let the recording go on from the next sample, as a turn on one line does (`pro_rec_next`, with a `to`). Ask for it
   through `s_want`, where the latest wins: a pause that ends in one task and a press in another could else swap, and words would go to the wrong agent.

## Tried or thought through, and dropped
- **Opening and closing the codecs at every turn** (measured): in that very millisecond fell 18 of a day's 27 lost frames and all three of its resets.
  Both are opened once, before the cable starts, the speaker first, and stay open. We took the I2S clocks for the cause; it may have been the log
  lines of the opening, sent while his voice came in (point 2). And codecs that stay on are what point 1 suspects: with main's driver, measure it again.
- **Volume over 60 of 100** (measured at 90): the board lost all power as Chief began to speak.
- **Holding down his peaks alone on a weak port** (measured on two voices): one dB louder than turning him down, as the computer has pressed them flat already.
- **A guard that watches the supply while he speaks** and turns him down: it is over within a millisecond, and the chip is read every 20.
- **A hold of the light for quiet, and of a key of LIVE for a closer look**: a slow press did what nobody had asked for. A press of any length is a press (2026-12-31);
  quiet is said, and lives on the computer alone. **Three seconds for a tap** from before
  Chief is there (measured): the first time ever he takes up to 9 s. Ten now.
- **What a tap means by the light as the finger lifts**: a clip that ended under the finger turned "stop" into "end the talk". It
  counts what the glass showed as the finger came down, less the 0.4 s from the eye to the hand (`POD_SAW_MS`).
- **A listening light that sinks to the light at rest**: an open microphone looked shut in its last seconds. It stops a step above (`STEP`).
- **An `over` or `pause` told although the computer knows already** (days by chance): it ended the next talk. A new `talk` or `next` drops a pending one.
- **Keys of LIVE worked out on the Pro** (measured on a board): 13 to 18 s after a start until the last was there, flat ones until then. Pictures from a computer take half a
  second, and look as they were drawn.
- **An agent's clip that waits on the Pro until they pause**: the computer takes the first byte held for "it speaks", and one given back for "they cut it". A plain no (-1) at the
  first byte is what it understands: it offers the clip again with the next recording.
- **The light's second of pause on a line**: a computer that sent its first `hold` more than 0.6 s after the pause would have cut a sentence in two. 2.5 s there, as the computer waits itself.
