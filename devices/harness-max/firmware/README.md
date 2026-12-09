# Harness Max firmware

M1, the hello and the Overview, for a Waveshare ESP32-P4-NANO-WIFI6-DB with the 8.8-DSI-TOUCH-A panel (480 x 1920,
used landscape as a 1920 x 480 glass). It speaks the Pro's cable over the P4's USB-Serial-JTAG: the hello says
`board:"max"` and offers no update. The bar shows the computer's agents for the shown app, three to a page, with their
pets and states; a tap opens the agent on the computer and a sideways swipe moves a page. With no session it shows
Not connected; with a session and no agents, No agents yet. The Wi-Fi coprocessor stays in reset.

M2 adds the agent page and Talk. A tap on a cell opens the agent on the computer, as in M1, and shows its page: Back,
the state rail, the pet, the name, the state word or chip, the activity and the last three steps (working), or the
recap or the question (settled), the turn's clock, `Tap to talk` and the next agent's column. When the agent cannot
talk, the page says why in place of `Tap to talk`, and a tap on it does nothing. A sideways swipe, or a tap on the
next column, moves to the next agent (finger left) or the previous one (finger right), in the Overview's order frozen
when the page opened, wrapping. It opens that agent as a swipe, so its app is not brought forward. Back returns to the
Overview, on the page holding that agent; the page also returns by itself when its agent leaves.

A tap on the page opens Talk: `Listening`, the clock, the level wave, `Tap to send` and ✕. A tap anywhere but ✕ sends;
✕ cancels. After a send it says `Sending` until the daemon replies: reached, the page; refused, the page with the
daemon's words (`Voice failed` when it sent none). Nothing heard in the first 10 s closes the mic and sends nothing.
The ES8311 records 16 kHz mono through its ADC.

M3 adds Needs you, on the Pro's card (`pod_card.c`) and the round dial's rules. A question that may take the glass
opens its card once the bar is free: no finger on it, 2 s since the last touch, and no Talk. The card shows the
agent's pet with its `?`, its name, the app's icon and name (no age), the question, and Reply and Clarify, Reply
alone, or `Answer in <app>` and `Tap to open` when the question has no buttons. The question holds up to the Pro's
959 bytes and 48 lines; a vertical drag on it scrolls it. `k/N` shows when several wait, and a sideways swipe turns to
the next or the previous one. ✕ sets the card aside. A tap on the question opens the agent on the computer. A card
that came by itself takes no touch for its first 0.7 s.

Reply opens Talk with the question quoted (`↳ <question>`). A message that reaches the agent shows the agent's page.
One that does not brings the card back with the daemon's words on its line, or `Not sent. Try again.`; 10 s of
silence gives `Again`, and Talk's own notice (`Can't talk right now`, `Still sending the last message`) stands on that
line for 3 s. Clarify asks the agent again in its own app: `Sending`, then the agent's page, or the daemon's words (or
`Not sent. Try again.`) on the card's line, and `No answer. Check your computer.` after 80 s.

A card that arrives while the bar is in use (a finger on it, the 2 s after a touch, or Talk) shows a 5 s toast
instead: the pet, the name, the `Needs you` chip and the question's first line. A tap on the toast opens the card,
which otherwise takes the glass once the bar is free; a swipe that starts on the toast moves nothing under it, as on
the Pro. While questions wait, the Overview and No agents yet show the bell column with their count, and at most 4
page dots around the current page; a tap on the bell opens the newest waiting card. A tap on an Overview cell that
needs you opens its card, with nothing sent to the computer; any other cell opens the agent's page as in M2. A card
that rings chimes, at most once per 30 s and never with Sound off; a finished turn gets no chime and no toast. The
chime is the Pro's, through the ES8311's DAC at volume 60, a first value to tune on the board. The mic and the chime
take turns, and a recording stops a chime within 20 ms. The speaker amplifier (GPIO53) is held off from boot and
enabled only while a chime plays.

M3 leaves out choices (tap to answer), the `Needs you · N` band, Allow and Deny on the bar, the card's edge light, the
speaker beyond the chime, Apps and the recap card's own frame (M4), OTA and the factory image (M5), the automatic
microphone, held questions, screen sleep, following the computer's focus, Wi-Fi and Ethernet.

## Layout

- `main/app/max_app.c`: the cable's callbacks, the render and touch tasks, brightness, Talk's and Reply's voice calls,
  the Clarify and `needs.text` sends, the chime and the log lines.
- `main/app/max_feed.c`: the cable's callbacks into the Pod model, the order by need, the pages, the library sweep,
  the agent page (its frozen order, next, Back and who can talk), and the Needs you card over the Pro's `pod_card.c`:
  the take, the toast, the bell, the chime's coalescing, Reply and Clarify.
- `main/app/max_talk.c`: Talk's rules: start, a card's Reply, the mic opening, silence, send, cancel, the reply and
  orphans.
- `main/app/max_view.c`: Not connected, No agents yet, the Overview, the agent page, Talk, the card, the toast and the
  bell column, and where each tap zone was drawn.
- `main/app/max_gesture.c`: one finger to a tap, a swipe or a drag.
- `main/app/max_beat.c`: the heartbeat's 10 s window and its `alive` line.
- `main/app/max_app_icons.c`, `max_fonts.h`: the 104 px and 44 px app icons (committed) and the Max's faces (baked at
  build).
- `main/audio/max_audio.c`: the ES8311's ADC and DAC behind the Pro's `audio_capture.h`, the chip lock and the
  amplifier; `max_beep.c`: the chime's pure PCM loop over the Pro's `beep_tone.c`.
- `main/board/`: pins, the coprocessor and amplifier holds, the board lines, and the I2C bus.
- `main/display/`: the turn maths, the OTA7290B panel, the GT9271 touch, the PPA turn and the Pro's `pro_display.h`
  for the Max.
- `main/app_main.c`: hold, describe, settings, I2C, display, the recorder, the chime, the app, the cable, and the update
  confirm.
- `test/`: host tests and the 1920 x 480 goldens.

The Pro's cable, compositor, Pod model, pets, Needs you card (`pod_card.c`) and settings, and its voice
(`pro_voice.c`, `pro_recorder.c`, `voice_buffer.c`), are compiled where they are, unchanged (`main/CMakeLists.txt`).

## Host tests

From this folder, with `cc` and `python3` (Pillow, for the Pro's font baker):

```
bash test/run.sh
bash test/golden.sh --check
```

`run.sh` prints eleven `checks passed` lines and two Python `OK`s. Two of them are Talk's: `test_max_talk` checks its
rules alone, and `test_max_talk_voice` replays them over the Pro's real `pro_voice.c`, with the recorder, the cable and
the clock as host fakes. `test_max_feed` runs the Needs you card, the toast, the bell, the chime's coalescing, Reply
and Clarify as `max_app.c` drives them. `golden.sh --check` prints `golden: 19 screens match`: unlinked, empty, page1
and page2 (the Overview), page-working, page-done and page-needs (the agent page), talk-listening and talk-sending,
card, card-reply-alone, card-answer-in, card-kn, card-sending, card-again, card-not-sent and card-reply-talk (the
card), toast and bell. `--record`
rewrites `test/golden.txt`.

## Build and flash

Only the PM builds and flashes. ESP-IDF 5.5.4:

```
. ~/esp/esp-idf-5.5.4/export.sh
idf.py -B build -DPROJECT_VER=0.0.99-dev build
idf.py -B build -p <USB-Serial-JTAG port> flash monitor
```

The console (boot log, panic, heartbeat) is on the USB-Serial-JTAG, the port the cable speaks on, as on the Pro: plain
text while no daemon listens, framed during a session. The image must fit `ota_0` (0x7E0000).

## Boot log

After IDF's own lines (chip revision, PSRAM), in order:

```
board: board=harness-max board_hw=esp32-p4-nano-wifi6-db lcd=ota7290b/480x1920 touch=gt9271
board: coprocessor held in reset (GPIO54 low)
max: chip=esp32p4 rev=v<maj>.<min> cores=<n> flash=<MB>MB psram=<KB>KB psram_mode=hex psram_mhz=<n>
display: 1920x480 glass up (panel 480x1920, turned by the PPA)
touch: GT9271 @ 0x5D
pro_rec: 10 ms PCM capture; independent sender; <n>-byte ring
max_audio: mic (ES8311 ADC) ready
max_audio: speaker (ES8311 DAC) ready
max: backlight <level>
```

- `max: backlight <level>`: the stored brightness, 220 when none. The same line comes each time the daemon sets it.
- `max_audio: microphone unavailable: <why>`, then `pro_voice: microphone not ready at boot; it is retried on the
  first recording`, in place of `mic (ES8311 ADC) ready`: the codec did not come up. Each talk tries it again.
- `max_audio: speaker unavailable: <why>` (or `speaker: the ES8311 is unavailable`) in place of `speaker (ES8311 DAC)
  ready`: no chime until the next boot; the mic is unaffected.
- `max: recorder not started`: the recorder's ring or tasks could not be made. Every talk is refused.
- `turned by the CPU`: the PPA is not running and the CPU turns every strip.
- `touch: GT9271 @ 0x14`: the controller is at the other address.
- `display: touch not found at 0x14 or 0x5D`: no touch; it is retried every 5 s and the screen still shows.

## Log lines

```
max: alive up=<s> frames=<n> raster_max_us=<us> frame_max_us=<us> heap=<KB> heap_min=<KB> psram=<KB> psram_min=<KB> touch=<0x5D|0x14|none> session=<0|1> seq_gaps=<n> corrupt=<n> discarded=<n> isr_rx=<n> ring_drop=<n> talk=<n> sent=<n> cancel=<n> silent=<n> vfail=<n> ppa=<0|1> ppa_cpu=<n>
display: PPA turn <w>x<h> at <x>,<y> landed after <ms> ms: the CPU turns from now on
display: PPA turn <w>x<h> at <x>,<y> not landed in <ms> ms: the CPU turns from now on
max: open sent
max: open not sent (link busy)
max: swipe sent
max: swipe not sent (link busy)
max: stack touch=<B> render=<B>
max: page <p>/<n>
max_audio: mic stream open (16000 Hz mono)
max_audio: beep stack_free=<B>
max_audio: spk open failed
max_audio: spk write failed
pro_rec: voice_ms=<ms> produced=<B> delivered=<B> ring_peak=<B> read_max_us=<us> send_max_us=<us> rx_overruns=<n> aborted=<0|1> heard=<0|1> stack_rx=<B> stack_tx=<B>
pro_rec: DMA dropped samples; discarding this utterance
max: update offer refused (no update screen until M5)
```

- `alive` comes every 10 s. `session` is 1 while a daemon is connected; `seq_gaps`, `corrupt`, `discarded`, `isr_rx`
  and `ring_drop` are the cable's counts. The frame maxima restart with each line.
- The five talk numbers count from boot, a card's Replies with the talks: `talk` talks started, `sent`, `cancel` (✕,
  or a tap before the mic opened), `silent` (closed by the 10 s rule) and `vfail` (a refused start, a voice error or a
  notice from the voice).
- `ppa` is 1 while the PPA turns the strips and 0 once the CPU does: no PPA at boot, or a turn refused, late or lost.
- `ppa_cpu` counts from boot the strips the CPU turned while the PPA was up: strips of the sizes whose quarter turn
  ESP-IDF 5.5.4's PPA driver may never finish, thin ones and some full 12-row ones. They are expected, and `ppa`
  stays 1.
- `PPA turn ... landed after` and `not landed in` are errors: a strip's turn did not land in 250 ms. Late (within a
  further 750 ms), it is on the glass; not landed, the CPU turns that strip again. Either way the CPU turns every later
  strip and the board does not reboot. The size and place are the strip's on the glass.
- `open sent` or `open not sent (link busy)` follows a tap on an agent's cell or on a card's question (a needing cell's
  tap opens its card and sends nothing). `swipe sent` or `swipe not sent (link busy)` follows a move to the next or
  previous agent. No agent id is logged.
- `beep` comes with each chime that played. `stack_free` is the bytes the chime task's stack has never used, to size
  `STACK_BEEP` from. A reset during a chime leaves the step it was in (`beep.open`, `pa_on`, `write`, `pa_off`,
  `close`) in the next boot's last words; `beep.done` once it closed.
- `stack` comes once, after the first talk or Reply begins: the bytes the touch and render tasks' stacks have never
  used, to size `STACK_TOUCH` and `RENDER_STACK` in `max_app.c` from.
- `page <p>/<n>` follows a swipe that moved the Overview's page.
- `mic stream open` comes as each talk opens the mic.
- The `pro_rec` line comes once per clip, as it ends. `rx_overruns` counts I2S overruns in that clip; `heard` is 1 when
  a voice was heard.
- `DMA dropped samples` is an error: the clip is lost, and it counts as a `vfail`.
- `update offer refused ...` is a warning: no daemon should offer an update before M5.

## Upside down

If the picture is upside down, set `MAX_TURN_FLIPPED` to 1 in `main/display/max_turn.h`. It turns picture and touch
together by 180 degrees.

## Bench

Bench 1, 2026-12-07, on Diego's board: image d88993a5b0, built by the PM with ESP-IDF 5.5.4 as 0.0.99-dev, flashed
over the CH343. `dependencies.lock` comes from this build.

- Build: 0 warnings. `harness_max.bin` 0x76690 (94% of `ota_0` free); bootloader 0x54d0.
- Chip: rev v3.2; flash 16 MB.
- PSRAM: 32 MB, hex (AP 256 Mbit), 200 MHz; memory test OK.
- Boot: no E or W lines, no panic, no reset in 35 s.
- Coprocessor: `coprocessor held in reset (GPIO54 low)`. Current not measured yet. C5 or C6 (module marking): not
  checked yet.
- Glass: `1920x480 glass up (panel 480x1920, turned by the PPA)` 2626 ms after boot, so the panel comes up through the
  display MCU at 0x45. Right way up (Diego looked): `MAX_TURN_FLIPPED` stays 0.
- Screen: Diego saw the H tile and "Not connected".
- Touch: the GT9271 answers at 0x5D, not 0x14. Taps land under the finger (Diego). Six or more fingers read as a
  lift: the GT911 driver drops reports over 5 points.
- Backlight: `backlight 20`, `128`, `255` logged 1 s apart. Not yet checked by eye.
- First heartbeat: `raster_max_us=10946 frame_max_us=18695`, one full Not connected frame, under 33 ms. Heap 447 KB
  (low 430), PSRAM 29794 KB free.
- Heap and PSRAM lows after 10 minutes: not measured yet.

Bench 2, 2026-12-07: image df1ea2c6ac (the review fixes), on the same board after the hardware team brought the P4's
USB-Serial-JTAG (GPIO24/25) to a USB port. The Mac sees it as `USB JTAG_serial debug unit` (303a:1001); flashed and
read over that port (4/4 hashes verified). The console also comes out there, as on the Pro.

- Boot: `rst:0x17 (CHIP_USB_UART_RESET)`; no E or W lines (the `i2c.master` error is gone), no panic.
- Same board, chip, PSRAM and coprocessor lines as bench 1; glass up through the PPA at 2605 ms; `GT9271 @ 0x5D`;
  `backlight 20`, `128`, `255`.
- First heartbeat: `raster_max_us=10951 frame_max_us=18680`, heap 447 KB (low 430), PSRAM 29794 KB free.
- The daemon opened the port, read console text and no frames, and left it alone ("not a Harness dial"), as expected
  for M0.

Not run on the board yet: the CPU fallback path (the PPA came up) and the touch retry (touch answered).

## Bench M1

Not run yet. Each item: not measured yet.

- Build: size and % of `ota_0`.
- Boot before any daemon: M0's lines, then `max: backlight 220` or the stored level; no `Guru Meditation`, `abort()`
  or second `rst:` over the whole bench. Harness tile and Not connected, centred.
- Hello, from the daemon log: `board max` with no `ota`, and `not offering firmware` once.
- `alive` during a session: `session=1 seq_gaps=0 ... ring_drop=0`.
- 10 minutes with an agent working: `seq_gaps` and `ring_drop` stay 0; first and last `isr_rx` and `discarded`; any
  `resync` with its time; the `alive` heap and PSRAM lows.
- The glass: the Overview three to a page, the app column, rails, chips and pets as v5, the working clock ticking,
  a swipe to `max: page 2/<n>`, and No agents yet with the agents closed.
- A tap: `max: open sent`, and the agent comes to the front on the Mac.
- Unplug and replug: Not connected, then the Overview again within a few seconds.
- Desktop: listed as Harness Max, Brightness alone, and a move logs `backlight <level>`.

## Bench M2

Not run yet. Each item: not measured yet. The PM runs it on Diego's board at the final firmware head, with a dev
daemon and test agents, never Diego's daily daemon. The dev daemon sends no words: a talk there is only opened,
cancelled or closed by silence.

- Build: size and % of `ota_0`.
- Boot: the lines above, `mic (ES8311 ADC) ready` before `max: backlight`; no `microphone not ready at boot`,
  `microphone unavailable` or `recorder not started`; no `Guru Meditation`, `abort()`, brown-out or second `rst:` over
  the whole bench.
- The page: a tap on the working agent's cell logs `max: open sent`, the agent comes to the front on the Mac, and the
  glass shows its page with the clock ticking. A done agent shows its recap; the asking agent shows its question and
  `Answer its question first.`, and a tap there does nothing.
- Next agent: a left swipe shows the next agent and logs `max: swipe sent`, a right swipe the previous one; the order
  wraps, and a tap on the next column moves as a left swipe does.
- Back: the Overview on the page holding that agent; an agent closed on the computer takes its page back by itself.
- Talk: `Listening`, the clock and the wave moving with the voice; ✕ cancels and nothing reaches the agent.
- Silence: 10 s of silence closes the mic with no words on the glass; the next `alive` shows `silent=1`.
- Ten talks, then ✕: `talk=10`, `cancel=` as counted and `vfail=0`; the first and last `isr_rx` and `ring_drop`, with
  no growth; `rx_overruns=0` on every clip and no `DMA dropped samples`; no brown-out reset.
- Unplug in the middle of a talk: Not connected, and nothing reaches the agent. Replugged, the Overview.
- The stack line after the first talk: `stack touch=` and `render=`.
- The mic gain: `MAX_MIC_GAIN_DB` (36 dB until the ten talks say otherwise), with its date.
- The `alive` heap and PSRAM lows.

The spoken message is checked later, on Diego's daily daemon, once M1 and M2 are in one CLI release and with his OK
then: a few words reach a test agent and the next `alive` shows `sent=1`, and a swipe onto another app's agent leaves
that app where it is on the Mac. Until then the words' path is covered by `test_max_talk_voice`.
