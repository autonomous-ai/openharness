# Harness Max M2: the agent page and Talk

Milestone M2 of the approved Harness Max roadmap (`devices/harness-max/mockup/max-roadmap-v5.md` in the main checkout,
gitignored; Diego, 2026-12-07), on the v5 frames "One agent working", "Turn done: the recap" and "Talking"
(`max-ui-v5.html`, same folder). It builds on M1 (`docs/plans/2026-12-07-harness-max-m1-design.md`, #4790 firmware,
#4783 daemon and Desktop): the Max greets the daemon as `board:"max"`, speaks the Pro's cable, and shows the Overview.

## Goal

A tap on an agent on the Overview opens its page: its name, its state, what it is doing or what it said last, and its
pet. A tap on the page opens the microphone; the person speaks, taps to send, and the words reach the agent, as on the
Pro. A sideways swipe moves to the next agent without bringing its app forward on the computer. Back returns to the
Overview.

## Done when

1. **Agent page.** A tap on an Overview cell opens that agent's page (v5 frames "One agent working" and "Turn done:
   the recap"): the Back column, the state rail, the pet, the name, the state word or chip, the activity and the last
   three steps (working), or the recap, the question or nothing (settled), the turn's clock (working), "Tap to talk",
   and the next agent's column. The tap still sends `agent.open {agentId}` with no reason, as in M1.
2. **Next agent.** A sideways swipe on the page, or a tap on the next column, shows the next agent (the finger moving
   left) or the previous one (moving right), in the Overview's order frozen when the page opened, wrapping around. It
   sends `agent.open {agentId, reason:"swipe"}`, which the daemon takes as a move that brings no app forward (#4786).
3. **Back.** The Back column returns to the Overview, on the page holding the agent shown last. The page also returns
   by itself when its agent leaves the list.
4. **Talk.** A tap anywhere on the page (not Back, not the next column) opens the microphone for that agent when it can
   talk (v5 frame "Talking": "Listening", the clock, the level wave, "Tap to send", ✕). A tap anywhere but ✕ sends; ✕
   cancels. After a send the frame says "Sending" until the daemon's reply: reached, the agent's page; refused, the
   agent's page with the daemon's words. The voice goes through the Pro's own `pro_voice.c` and `pro_recorder.c`,
   compiled unchanged.
5. **Silence.** Nothing heard in the first 10 s after the microphone opened closes it and sends nothing (the roadmap's
   done-when).
6. **Microphone.** The Max's ES8311 records 16 kHz mono through its ADC, behind the Pro's `audio_capture.h`. The
   speaker amplifier (GPIO53) is held off from boot; M2 never opens the speaker (the Pro V3's brown-out lesson; chimes
   are M3).
7. **Desktop** shows the Voice language setting for a Max (M1 decision F deferred it to Talk).
8. **No Pro change.** No file of the Pro's firmware changes but `scripts/gen_fonts.py`'s Max face list (`--max` only):
   the Pro's object code, image size, goldens and host tests are unchanged, and eval tier A passes.
9. **Tests:** Max host tests for the page, the order and the next agent, the talk rules, the views, the touch zones
   and the heartbeat's new numbers; 1920 x 480 goldens of the new frames; a Flutter test for the Desktop row.
10. **Bench** (PM, Diego's board, the final firmware head), in two steps (decision 10):
    - before a CLI release: a tap opens the page, Talk opens and closes, 10 s of silence closes the mic with nothing
      sent, a swipe moves to the next agent, and the heartbeat shows no `isr_rx`/`ring_drop` growth, no mic overrun and
      no brown-out reset through 10 talks. A spoken message is not transcribed here: no development daemon reaches the
      production speech service.
    - once M1 and M2 are in one CLI release, with Diego's OK at that time: on Diego's daily daemon, a spoken message
      reaches an agent, and a swipe onto another app's agent leaves that app where it is.
    Before that, the words' path is covered by the host tests and the simulator with a fake speech service.

## Decisions (the PM, 2026-12-08, on the brainstorm's nine questions, all as proposed)

1. **No automatic microphone.** A tap on a cell opens the page only; the mic opens on a tap on the page ("Tap to
   talk"). v5's "mic 1 s later" (a V4 rule) is not built.
2. **A Needs you cell** opens its agent's page in M2: chip "Needs you", the question as the text. The card is M3's.
3. **When the agent cannot talk,** the page says why in place of "Tap to talk", in the Pro's shipped words, and a tap
   on the page does nothing (section 4, "Who can talk").
4. **No bar under the clock.** v5 draws a 240 x 8 bar under the working clock with no meaning given; it is left out.
   The last three steps come from the Pod model's `steps`.
5. **Silence** closes the mic with no words on the glass (no new copy).
6. **Desktop's Voice language row for a Max:** a separate small pull request (`desktop/`).
7. **The next agent:** the Overview's order frozen while the page or Talk is open, finger left = next, right =
   previous, wrapping; a tap on the next column is the same move; the frame is `agent.open` with `reason: "swipe"`.
8. **After a send:** "Sending" until the reply; reached: the agent's page; refused: the agent's page and the daemon's
   words (the Pro's rule, "Voice failed" when the daemon says nothing).
9. **A tap on a cell** still sends `agent.open` with no reason (M1's tap; the daemon brings the agent's app forward)
   and opens the page.
10. **The bench's speech (the PM, 2026-12-08, on the plan):** end-to-end runs never use production from a development
    daemon. The spoken-message check runs on Diego's daily daemon once M1 and M2 are in one CLI release, with his OK
    then; until then, host tests and the simulator with a fake speech service.
11. **`mx_sb_32` bakes A3** (dashes, curly quotes) as the Pro's `ph_sb_32` does, since the daemon's words land on the
    hint row; the Max's list only, the Pro unchanged (the PM, 2026-12-08).
- **The approach:** the Max's own microphone file behind the Pro's `audio_capture.h`, lifted from v4's
  `max_audio.c` (its ADC half only), with the Pro's `pro_voice.c`, `pro_recorder.c` and `voice_buffer.c` compiled
  where they are. No Pro firmware file changes (the alternative, a codec switch inside the Pro's `audio_capture.c`,
  touches the Pro in its ship week).
- GPIO53 held low from boot; no speaker in M2.
- From earlier: Q1 permissions "Answer in <app>" (M3), no held questions, 3 agents a page, the bell in M3, cable only.
  No IDF build, flash, serial or `harness` command by the implementers: the PM builds, flashes and reads the logs.

## Design

### 1. What is shared, and the seam

The seam is the Pro's `audio/audio_capture.h`: the recorder (`pro_recorder.c`) calls only `audio_capture_start`,
`_read`, `_stop` and `_overruns` and `AUDIO_SAMPLE_RATE`, and `pro_voice_init` calls `audio_capture_init`. Nothing on
the Max calls `audio_beep_init` or `audio_beep`, so they are not defined in M2 (M3's chime defines them). The Max implements that header in its own
`main/audio/max_audio.c` for the ES8311; the Pro keeps its ES7210 file. Everything above it is the Pro's, compiled where
it is:

| From the Pro tree, unchanged | What it gives the Max |
|---|---|
| `audio/pro_voice.c` (with `app/pro_voice.h`) | the voice state machine: begin, end, the 600 s cap, the 65 s reply wait, a recorder that died, link loss |
| `audio/pro_recorder.c` | the 10 ms capture task, the 32 KB PSRAM ring, the sender task, `voice.begin`/PCM/`voice.end`/`voice.abort` on `pro_cable` |
| `audio/voice_buffer.c` | the ring, the energy gate (`heard`), the level meter |
| `sys/ram_telemetry.c` | the recorder's RAM numbers |

What the Max provides to them:
- `audio_capture.h`, in `max_audio.c` (below).
- `pro_app_notice(const char *text)` from `app/pro_app.h`, the one `pro_app` call `pro_voice.c` makes: the Max shows
  the text on the agent page's hint row for 3 s (section 4).
- `pro_app_voice_result`, already a stub in `max_app.c`, now real (section 5).
- `pro_voice_open()`: M1's stub returning false goes; the Pro's is linked.

The Pro's `task_stacks.h` (`STACK_VOICE`) and `sys/config_store.c` (`config_load_voicelang`) are already on the Max's
include path and link. The build adds to `main/CMakeLists.txt`: SRCS `${PRO_MAIN}/audio/pro_voice.c`,
`pro_recorder.c`, `voice_buffer.c`, `${PRO_MAIN}/sys/ram_telemetry.c`, `audio/max_audio.c`, `app/max_talk.c`; REQUIRES
`esp_driver_i2s` (esp_codec_dev takes it privately, so `driver/i2s_std.h` does not resolve without it). The Max's
`idf_component.yml` adds `espressif/esp_codec_dev: "1.6.2"` (exact, as the file's rule says; the version the Pro's lock
holds). The implementers run no IDF: the PM's first build of the head rewrites `dependencies.lock`, and the PM sends
that file back to be committed as it is.

### 2. The microphone (`main/audio/max_audio.c`)

From v4's `max_audio.c` (`origin/feat/harness-max-v4`), the microphone half only:
- Full-duplex I2S on `I2S_NUM_0` (the ES8311's ADC and DAC share BCLK and WS, as the Pro's codecs do), 16 kHz mono
  16-bit, 160-frame DMA descriptors x 12 (120 ms of headroom), the RX overrun counter.
- `es8311_codec_new` in `ESP_CODEC_DEV_WORK_MODE_ADC`, `pa_pin = -1`, `use_mclk = true`, `no_dac_ref = true`, on the
  Max's I2C bus (`max_i2c_bus()`), address `ES8311_CODEC_DEFAULT_ADDR` (esp_codec_dev's constant, 0x30: the 8-bit
  form of the chip's 7-bit 0x18; never a hand-written 0x18).
- Mic gain 36 dB (`MAX_MIC_GAIN_DB`; the ES8311's PGA moves in 6 dB steps; the Pro records at 37.5). The bench decides
  it (Verification); the number lives in one define with the bench's date in its comment.
- No chip lock, no chime task: there is no speaker user in M2. M3 brings the DAC half and v4's lock with the chime.

Pins, in `pins_max.h` (Tony's spec and v4's `pins_max.h`; not yet measured, marked so): `MAX_I2S_MCLK 13`,
`MAX_I2S_BCLK 12`, `MAX_I2S_WS 10`, `MAX_I2S_DOUT 9`, `MAX_I2S_DIN 11`, `MAX_PA_IO 53`. `board_max.c` gains
`board_max_hold_amp()` beside the coprocessor's hold: GPIO53 driven low as an output (level first, then output, as the
C5 hold does), so the amplifier stays off whatever its pull; `app_main.c` calls it first thing, beside the coprocessor
hold, and `test_board_max.c` checks it.

`app_main.c` calls `pro_voice_init()` right after the display is up and before the app and the cable start, where the
Pro calls it (the ring and the two tasks in PSRAM; the I2S buffers taken from internal RAM before the cable session
starts allocating; no touch or cable task can reach the recorder while it is set up; the mic is opened at boot so the
first talk does not wait for I2S). A recorder that cannot start (no PSRAM, no task) logs once and every
`pro_voice_begin` is then refused (the page says `Can't talk right now`). A microphone that does not open is retried at
each talk by `audio_capture_start`; that talk ends with `pro_voice_tick`'s notice (`The microphone did not start.` or
`Recording stopped. Please try again.`), after the recorder's `voice.begin` and `voice.abort`, as on the Pro.

The touch task's stack goes from 6144 to the Pro's `STACK_TOUCH` (10240): `pro_voice_begin` runs on it and reads NVS.

### 3. The model of the screens (`max_feed`)

`max_feed` gains what the page needs, still pure and host-tested:
- **The screen:** `MAX_SCREEN_AGENT` and `MAX_SCREEN_TALK` beside M1's three, and the agent shown (`page_agent`, an id).
- **The frozen order.** Opening a page copies the Overview's list (by need, M1's order) into `frozen[]`. While the
  page or Talk is open the list the page walks is `frozen[]` minus the agents no longer listed, then any agent listed
  since, in need order. Back drops `frozen[]`; the Overview is ordered by need again and turns to the page holding the
  agent shown last.
- **Next and previous:** `max_feed_step(f, +1 | -1)` moves `page_agent` along that list, wrapping; it returns the new
  agent's id for the swipe's `agent.open`, or none when the list holds one agent.
- **Leaving:** when `page_agent` is no longer listed (an `agents.end` without it) and no talk is open, the screen goes
  back to the Overview. With a talk open it stays until the talk ends (the recording knows its agent).
- **Link down:** the screen goes to Not connected and the page is forgotten, as M1 forgets the model.

### 4. The agent page (v5 "One agent working" and "Turn done: the recap")

Tokens as M1 (ground `#000`, ink `#EAEAF0`, words `#EFE7DE`, dim `#ADA6AD`, rest `#9A9AA6`, faint `#585863`, line
`#16161C`, lavender `#C6AAEF`, done `#0DBC79`, wait `#E5E510`, fail `#FF6B6B`). The state, its colour, its chip and its
pet scene are M1's table (`max_state_of`).

**Back column** (x 0..160, hit 160 x 480): a `<` chevron (7 px stroke, ink, 56 x 80 at (52, 150)) and the shown app's
104 px icon (M1's `max_app_icon` set) with its top-left corner at (28, 268), or the 104 px Harness tile when no app
is shown. (v5 draws a 72 px icon; the 104 px set is reused so no new icon set is baked.)

**The rail:** 8 px at the top, x 160..1744, in the state's colour.

**The pet:** its state's scene, drawn by `pod_pet_draw` at the zoom that makes it up to 300 px tall, centred on x 340,
its feet on y 380; an engine with no pet its 72 px logo, else the Pro's default mark, as M1.

**Working** (state WORKING):
- the name (Inter SemiBold 52, ink, one line, ellipsis) at (560, 44), up to x 1420;
- the spinner word (SemiBold 64, lavender, one line, ellipsis) at (560, 128), up to x 1420: the agent's `verb`, else
  `Working`;
- the activity sentence (Regular 36, words colour, one line, ellipsis) at (560, 216), up to x 1420 (the clock holds
  x 1420..1720 down to y 274);
- the last three steps (Regular 30, rest colour) at (560, 284): `✓ <step>`, oldest of the three first, 36 px apart,
  within x 560..1710; steps that do not fit are dropped from the oldest, and the newest is cut with an ellipsis if it
  alone does not fit; none drawn when the model holds none;
- the turn's clock (SemiBold 112, ink) right-aligned at x 1720, top y 120: `pod_fmt_elapsed(pod_agent_secs(...))`, the
  text M1's working chip uses (M:SS, `1h 5m` past an hour). Tabular: `max_view` draws each digit in a cell as wide as
  the face's widest digit, centred in it, so the clock does not shift as it counts. No bar under it (decision 4).

**Settled** (NEEDS, FAILED, DONE, RESTING, OFFLINE):
- the name (SemiBold 52, ink) at (560, 40), then 28 px later the state's chip (M1's chip: 60 px pill, SemiBold 30, the
  words of `max_view_chip_text`) on the same row; the name gives way (ellipsis) so the chip always fits before x 1720;
- the text (Regular 36, 48 px lines, words colour, at most 4 lines, ellipsis, within x 560..1710) at y 140: the question
  (`pod_model_asks`) for NEEDS, the recap's lines for DONE and FAILED, the recap if the model holds one for RESTING and
  OFFLINE, else nothing.

**The hint row** at (560, 384): a 30 x 36 microphone glyph (dim; a rounded capsule and its stand, drawn from rects and
an arc) and `Tap to talk` (SemiBold 32, dim). While the agent cannot talk, the reason replaces both (SemiBold 32, dim,
no glyph). For 3 s after a notice (`pro_app_notice`, or a reply's words), the notice replaces them (SemiBold 32, ink).

**Who can talk** (the Pro's `block_reason`, in its shipped words, first match wins; the Max has no machines list and
no update screen, so the Pro's machine and update reasons do not apply):
1. no session: `Not connected`;
2. the agent's app takes no voice (no `POD_CAP_V`): `See it in <App>` (`pod_host_see_it`);
3. the agent is a terminal (`engine` `terminal`): `Choose an agent pane.`;
4. the agent asks (`pod_model_asks` with needs on, else an open question): `Answer its question first.`
A tap that passes these but cannot start shows a notice, as the Pro's refused start does (`pro_app.c`
`voice_begin_effect`): `Still sending the last message` when a voice is still open from the last talk, else `Can't talk
right now` (no recorder, a clip still finishing) (section 5, Start).

**The next column** (x 1744..1920, a 2 px line at x 1744, hit 174 x 480): an 8 px rail in the next agent's state
colour, the next agent's pet in its state's scene at up to 112 px, centred on x 1832, feet on y 250 (drawn as is: the
pet cells have no fade, and the grey name and chevron say "next"), its name (SemiBold 28, rest colour, one line,
ellipsis, centred in x 1756..1908) at y 272, and a `>` chevron (6 px stroke, rest colour, 44 x 60 at (1810, 340)). With
one agent on the list the column is empty and has no hit.

**The page's hit:** x 160..1744 opens Talk when the agent can talk, else nothing.

**What moves:** the pet's frames, the working clock once a second, a Done/Failed chip's age, and the notice's 3 s.
Nothing else.

### 5. Talk (v5 "Talking")

**Frame:** an 8 px rail in voice green `#00FF2F` across the whole width; the pet in its LISTEN scene (SEND while
sending) at up to 300 px, centred on x 196, feet on y 400; the name (SemiBold 44, ink) at (420, 36); a box at (420, 176),
1350 x 272, radius 28, fill `#061A0B`, 2 px border `#0E4A1C`; in it a 20 px voice-green dot at (460, 226) and
`Listening` (SemiBold 36, voice green) at (496, 214), the clock (SemiBold 80, ink, tabular as the working clock, M:SS
since the mic opened; at most 10:00, the cap) at (460, 290), the level wave (40 bars, 12 px wide on a 17.5 px pitch
from x 760, within y 222..422, voice green, 3 px radius) and `Tap to send` (SemiBold 34, voice green) at (1500, 290); the ✕ (a 96 px circle, card `#1C1E26`, 2 px rim `#3D3F47`, a 34 px ✕ of two 4 px ink strokes) at
(1800, 24). v5's quoted line under the name ("↳ …") is a card's Reply: M3.

While sending: `Sending` in place of `Listening`, the clock stopped, the wave flat, no `Tap to send`.

**The wave:** the render task samples `pro_rec_level()` (0..4) every 100 ms into a 40-slot ring held in the pure
talk state (`max_talk_t`, which the screen given to `max_view` points at); bar *i* is the *i*-th newest sample,
newest on the right, its height 16 + level x 46 px, centred on y 322. The wave and the clock are
the only parts redrawn at 10 fps (the box's damage only).

**Touch:** ✕'s hit is (1784, 0, 136, 144): it cancels (`pro_voice_end(false)`, also while sending: the recorder
sends `voice.abort` for that upload) and shows the agent's page. Anywhere else a tap sends (`pro_voice_end(true)`);
before the mic has opened (`pro_voice_start_pending()`) the same tap cancels as ✕ does. No swipe on Talk.

**The rules** (pure, in `max_talk.c`, host-tested; `max_app.c` calls the Pro's voice API with no lock held, as
`pro_voice.h` requires):
- **Start:** the page's tap, when the agent can talk, notes whether a voice was already open, puts up Talk and calls
  `pro_voice_begin(agent, NULL)` after the lock is released. A voice open before the tap is still sending, and
  `pro_voice_begin` leaves it as it is: back to the page with `Still sending the last message` (no begin is called).
  Else, `pro_voice_open()` false right after the begin means it was refused: back to the page with `Can't talk right
  now`. (`pro_voice_start_pending()`, the Pro's test, can already be false when the mic opened fast.)
- **Mic open:** the first render tick that sees the voice open, not waiting and no longer start-pending
  (`pro_voice_open() && !pro_voice_waiting() && !pro_voice_start_pending()`, i.e. the capture task has tried the mic)
  starts the clock and the silence timer. (`pro_rec_recording()` turns true inside `pro_rec_start`, before the mic
  opens, so it is not the signal.)
- **Silence:** 10 s after the mic opened with `pro_rec_heard()` still false: `pro_voice_end(false)`, back to the page,
  no words (decision 5). Once heard, the rule is off for that talk.
- **The cap and the waits** are `pro_voice_tick`'s, called once a render step: the 600 s cap sends; no reply in 65 s,
  a mic that never opened in 5 s, or a recorder that stopped shows its notice (`No response yet. Check Harness on your
  computer.`, `The microphone did not start.`, `Recording stopped. Please try again.`) on the page.
- **Sending:** while `pro_voice_waiting()` (after a send tap, or the 600 s cap's send), Talk says `Sending` until
  `pro_app_voice_result`. A result with no voice open is dropped (`pro_app.c:770`'s rule). Otherwise it ends the voice
  (`pro_voice_close`) and shows the agent's page: on `PRO_VOICE_OK` nothing more (the turn that starts turns it to
  Working); on `PRO_VOICE_ERROR` the daemon's words as the notice, `Voice failed` when it sent none (decision 8).
- **Orphans:** a voice open with no Talk on the glass (a cross-task race) is ended (`pro_voice_end(false)`), as the
  Pro's tick does.
- **Link lost:** `pro_app_link(false)` calls `pro_voice_link_lost()` (the cable is dead: nothing is sent) and shows Not
  connected.
- **The agent gone:** Talk stays until the talk ends; then the page, or the Overview when the agent is no longer listed.

### 6. Touch

M1's one-finger rule (`max_gesture`: a tap lifts within 24 px; a swipe travels 80 px, more sideways than up or down)
with the zones of the screen on the glass:
- **Overview:** as M1, but a cell's tap opens the page (and sends M1's `agent.open`).
- **Agent page:** a tap on Back, the page or the next column as above; a swipe that starts on x 160..1744 steps to the
  next agent (finger left) or the previous one (right), with the swipe's `agent.open`. The gesture's swipe band becomes
  a parameter of the screen (today `MAX_CELLS_X0/X1`, the Overview's 272..1744).
- **Talk:** taps only (✕, else send).
Hits carry the agent id drawn, as M1, so a list that changes under a finger still acts on what was drawn. `max_hit_t`
gains a kind (`CELL`, `BACK`, `PAGE`, `NEXT`, `CLOSE`, `SEND`), and `MAX_VIEW_HITS` grows to 4 (the page has three
zones, Talk two, the Overview three cells).

### 7. Faces

`scripts/gen_fonts.py`'s `MAX_FACES` (the `--max` list alone; the Pro's default output does not read it, so it is
unchanged, which the Pro's goldens and the PM's Pro build size confirm; `test_max_fonts.py`'s `FACES` and `CUT` follow
the new list) gains:

| Face | Size | Coverage | For |
|---|---|---|---|
| `mx_sb_52` | SemiBold 52 | full (was cut to "Not connected") | page names, Not connected |
| `mx_sb_64` | SemiBold 64 | full | spinner words (the daemon's) |
| `mx_rg_36` | Regular 36 | full + A3 | activity, recap, question |
| `mx_sb_112` | SemiBold 112 | `0123456789:dhm+ ` | the working clock (every form `pod_fmt_elapsed` writes: `1h 5m`, `1d 5h`, `99d+`) |
| `mx_sb_80` | SemiBold 80 | `0123456789:` | the talk clock |
| `mx_sb_36` | SemiBold 36 | `Listening`, `Sending` | Talk's state word |
| `mx_sb_34` | SemiBold 34 | `Tap to send` | Talk |
| `mx_sb_32` | SemiBold 32 | full + A3 | the hint row (Tap to talk, the reasons, notices, the daemon's words) |
| `mx_sb_28` | SemiBold 28 | full | the next agent's name |

`mx_rg_30` already bakes `✓` (U+2713, in `CONSOLE_EXTRA`); nothing is added to `CONSOLE_EXTRA`, which the Pro's faces
share. The flash these cost is read from the PM's build (the ota_0 size check);
a face over budget is cut to its coverage first.

### 8. Heartbeat

The `alive` line gains, numbers only, counted from boot: `talk` (talks started), `sent`, `cancel` (✕ or a tap before the
mic opened), `silent` (the 10 s rule), `vfail` (a refused start, a voice error or a notice from `pro_voice_tick`). A
clip lost to a DMA overrun is the recorder's own error log line (`DMA dropped samples`) and a `vfail`. The line's cap
(`max_app.c`'s buffer and `max_beat.h`'s contract) grows from 320 to 448 bytes: today's longest line is 286 and the
five numbers at `UINT32_MAX` add about 80.

### 9. Desktop (`desktop/`, its own pull request)

`device_settings.dart` drops `!device.status.isMax` from the Voice language row (the comment above Sound now says only
the chime waits for M3). A Flutter test clicks through a Max's settings: Brightness and Voice language shown, Sound
hidden; picking a language sends `voiceLang`. No design-doc change: the row is an existing one.

## Copy

All words on the glass in M2 are shipped or in v5: `Tap to talk`, `Listening`, `Tap to send`, `Sending` (v5, round dial,
Pro); `Not connected`, `See it in <App>`, `Choose an agent pane.`, `Answer its question first.`, `Still sending the
last message`, `Can't talk right now`, `No response yet. Check Harness on your computer.`, `The microphone did not
start.`, `Recording stopped. Please try again.`, `Voice failed` (the Pro's); the chips (M1). `Working` alone as the
spinner word's fallback belongs to M1's pending `Working · 3:42` question to Diego. No new copy.

## Failures

- No recorder at boot: logged once; every talk says `Can't talk right now`; the heartbeat counts `vfail`.
- No microphone: retried at each talk; that talk ends with `The microphone did not start.` or `Recording stopped.
  Please try again.`; `vfail`.
- The cable drops mid-talk: the recording ends quietly (`pro_voice_link_lost`), Not connected.
- DMA overrun or a stalled cable: the recorder discards the clip (its own rules); `pro_voice_tick` shows `Recording
  stopped. Please try again.`
- No reply in 65 s: `No response yet. Check Harness on your computer.`
- A swipe's `agent.open` that cannot go out (busy link): dropped and logged, as M1's tap.
- The daemon refuses the words: its message on the page.

## Testing

- **Max host:** `max_feed` (frozen order with agents leaving and arriving; next/previous and wrap; one agent; the page
  leaving when its agent goes; Back's page), `max_talk` (start, refused start, mic open, the silence rule before and
  after heard, send, cancel before and after the mic, sending then OK or error, orphan, link lost, the agent gone, the
  notice's 3 s), `max_view` (page geometry and hits per state, the hint row's three cases, the next column empty with
  one agent, Talk listening and sending, the wave from levels), `max_gesture` (the page's swipe band), `max_beat` (the
  new numbers). The talk rules also run over the real `pro_voice.c` with a fake recorder, as the Pro's
  `test_pro_voice_gate.py` does.
- **Goldens (1920 x 480, macOS):** page working (spinner word, steps, clock); page done (recap); page needs you (the
  question, `Answer its question first.`); Talk listening; Talk sending. M1's four stay unchanged.
- **Pro unchanged:** the Pro's `test/run.sh` and `golden.sh --check`; `test_max_fonts.py` for the new Max faces; the
  PM's Pro IDF build size before and after (same); eval tier A (the branch touches `gen_fonts.py`).
- **Desktop:** the Flutter test above.
- **Bench:** Done-when item 10, by the PM.

## Pull requests

Two:
1. **Firmware** (`devices/`), on this branch: `max_audio.c`, the voice wiring, the page, Talk, the faces.
2. **Desktop** (`desktop/`), its own branch from `main`, independent of the firmware.

## Out of scope

Needs you cards, Reply and Clarify, the bell, toasts and chimes (M3); the speaker; Apps and the recap card's own frame
(M4); OTA (M5); the automatic microphone; held questions; screen sleep.
