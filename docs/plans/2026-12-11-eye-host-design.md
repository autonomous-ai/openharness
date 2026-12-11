# Harness Eye: the host side

Issue #5154 (M0 b). The Watcher side, its probe and the cable are #5153 (Builder06); the cable messages below are the
same in both specs, word for word. Mockup: `harness-eye-ui.html` (#5146), with the PM's changes: no "Session" and no
"Always".

**Changed 2026-12-11: no consent step.** The user (#5157, comment 7613261871): "Harness Eye only works plugged in by
cable, so drop the step where a person touches to allow. A request from the Harness daemon is enough." It replaces
decision A, the touch to Allow and the Desktop's Deny. The PM's terms that hold, each to code with a test (7613273860): the
firmware owns the red dot and LED; Off is the device's alone; the screen names the asker and its lab; Activity keeps
who, the lab and when on this computer only; the queue, the file bounds and the 10-minute deletion; a measure that
counts looks and listens. The cable as agreed on #5153 (proposed in 7613279010 and 7613282953, agreed by Builder06 in
7613421225). The Desktop's view as agreed for M3
(7611574715, 7611581541, 7611587884).

## Why

The user (2026-12-11): "The Harness Eye mockup is OK. Have the team implement it." Agents that flash and test real
hardware cannot see it. The Eye, a SenseCAP Watcher on the bench plugged into the Mac by USB, lets the agent that asks
see or hear the device under test, while the person at the bench sees on the Eye who is looking or listening.

## Goals

- `harness eye look`, `harness eye listen <s>` and `harness eye show "<text>"` for any agent in a Harness pane on the
  computer the Eye is plugged into; each answers only its own caller.
- Every look and listen shows on the Eye while it runs: the red dot and red LED, and the asker's name and lab on its
  screen. Eye off, on the device alone, stops every one.
- One ask at a time; a bounded queue and a timeout for each wait.
- Nothing kept: each photo or sound is a file for the asking agent, deleted 10 minutes after it is written.
- Built so M2 needs nothing from the core: no rule, list, record or file in the core's process.

## Non-goals

- No consent step: no touch to allow, no Deny, no consent wait (the user's word, above).
- No way to turn the Eye on from the Mac: no cable message, listener type, request or setting. Only the wheel does.
- No live view off the Eye: the Desktop never shows the camera (the mockup's Live view section is out).
- No analysis of the picture or sound in Harness (the mockup's "beep heard, 2.7 kHz"): the agent reads the file itself.
- No Eye for an agent on another computer, and one Eye per computer in M2.
- No change to the Himax firmware (#5153).

## Anti-goals

It fails, even if it works, when: the Eye captures with its red dot or LED off, while it is off, or with no host
`eye.look` for that ask; one agent's file is named to another; an image or sound, an agent's name or a path reaches a log, a measure or GitHub; or
the core gains a line for the Eye.

## Facts the design starts from

1. **The OS account is the boundary.** Every agent runs as the same user. Any of them can open the devices socket
   (`curl --unix-socket`), read any file the user owns, and on Linux open the serial port too: there is no lock there,
   and macOS's `O_EXLOCK` is advisory (`cli/src/cable/serial.ts`). Caller identity in Harness today is self-reported:
   `harness device notify` trusts the environment, and `harness browser`'s pane check trusts a pid list the client
   sends.
2. **So what the person keeps is on the Eye, enforced in its firmware**: the red dot and LED on every capture, the
   asker's name and lab on the screen while it runs, and Off on the wheel. Any process of the account can ask for a
   look; none can make the Eye capture unseen or turn it on, since no host message does either. The name shown is the
   asker's claim (fact 1).
3. **The Watcher's cable is a WCH CH342 dual serial bridge, `1a86:55d2`**, measured on #5153. It has two ports
   (`cu.usbmodem…01` and `…03` on macOS):
   - the ESP32-S3's UART0, where opening the port resets the chip, as on the Pro;
   - a second channel, `MI_00`: the Himax's own UART (measured, #5153).

   The link is a UART behind the bridge. It carried 5 MB at 921600 8N1 with 0 bad bytes, about 90 KB/s (measured, #5153).
   Today's cable host never opens it: its match is `303a:1001`.

**The Himax's own channel (measured, #5153).** While the Himax has power, the Mac reaches it straight on `MI_00` at
921600: it answers SSCMA's `AT+ID?`, and an open puts it in an X-Modem bootloader. So any process of the account could
take a frame there, past the ESP32-S3, with no red dot or LED, no name on the screen, and while the Eye is off. That
breaks fact 2, so M1 closes it without changing the Himax firmware: the ESP32-S3 powers the Himax only during a look
(the expander's pin 11), and the dot and LED are on whenever it has power. With the power off, a sample fails
(#5153 checked it). The cost is a cold start for each photo, about 2.6 s, and the camera's live view at rest is dropped.
Until M1 lands, the signal and Off are proven only against the fake Eye.

## Approaches

**Where it lives.**
- **Chosen:** an `eye` module inside the devices process, beside the dial fleet (`cli/src/cable/`). That process already
  owns the cable ports. It is a device component in its own process, on demand and supervised
  (`SERVICE_HOSTS.devices`). It is reached through its own listener (`services/devicesListener.ts`), which the core
  never hears.
  - **Finding the Eye:** the fleet's discovery (`cable/serial.ts`, in the devices process) adds a match for
    `1a86:55d2` **on the ESP32-S3's function only**, `MI_02` (the link rows below). It never opens the Himax's channel: opening a
    port can move DTR/RTS, and the dial's silence rule would mark the whole device foreign for 6 h. The fleet keys an
    Eye by its USB serial number and interface, so the CH342's two channels are never one entry.
  - **A board that is not an Eye (#5201):** each open resets a CH342 board, so the link's "not an Eye" verdict is kept
    in the fleet's `dial-ports.json`, keyed as the fleet's other verdicts (serial or path, and the USB attachment), for
    6 h on that attachment. A re-plug, or a program holding the port and letting go (a flash; not on Windows), opens it
    again. A board that once greeted as an Eye is marked so, and never stored as not one: a stall or a download-mode
    reopen is judged for this run only. A port with no attachment id, and a bad hello, are judged for this run only.
  - **Waking the process:** the core already wakes the devices process when a `cu.usbmodem*` (macOS) or
    `ttyACM*`/`ttyUSB*` (Linux) node appears (`core/devicesWake.ts`). The CH342's ports are such nodes, so the core is
    unchanged. On Windows the process always runs.
- **Not chosen: an `eye` process of its own.** It would need a new request list in the core (`core/api.ts`, like
  `DEVICES_REQUESTS`) for the Desktop and the command to reach it through the core. Otherwise it needs a listener,
  supervision and a wake of its own, all for one device.
- **Not chosen: Desktop frames through the core** (`SERVICE_WS_FRAMES`): each new frame is a line in a core list.

**Consent.** Decision A (Allow only by a touch on the Eye) was chosen on #5154 and replaced by the user's word (above):
a request from the Harness daemon is enough.

## The design

### The agent's commands

Each command talks to the devices listener (the socket, or on Windows the pipe `devices.json` names with
`devices-token`), as `harness device notify` does. `look` and `listen` wait longer than a plain message's 2 s
(`LISTENER_TIMEOUT_MS`), so each is a **keyed stream** of the listener: the key is the caller's agent, at most 6 open:
the line's 5 and one more, so the eye module itself refuses the 6th as busy (exit 6, outcome `busy`, counted in the
measures) and the listener refuses a 7th at once. Its NDJSON lines are the status, then one last line with the answer; a
closed stream is the caller quitting. `show` is a plain message. Streams never take a message's connection: the listener
takes its 16 for messages (`LISTENER_MAX_CONNECTIONS`) plus every stream type's limit (`tabs` 1, `dial` 1, `vscode` 8,
`eyeAsk` 6). Status goes to stderr; the last stdout line is the answer.

| Command | Waits for | stdout on success |
|---|---|---|
| `harness eye look` | its turn in line, then the whole frame | the bare path of a JPEG |
| `harness eye listen <s>` (1-30 s; a bare number or `5s`) | its turn, then `<s>` seconds of sound | the bare path of a WAV |
| `harness eye show "<text>"` | nothing: no line | `shown` |

Status lines, one each, as the mockup's terminal shows them: `2nd in line · Builder08 is looking` (`is listening` while
the one ahead listens), then `looking…` or `listening…` at its turn.

Exit codes:

| Code | Meaning | stdout/stderr line |
|---|---|---|
| 0 | done | the path, or `shown` |
| 2 | usage | the usage |
| 4 | the Eye could not: `dark`, `empty`, `blurry`, `covered`, `off`; or `frame`: a frame or sound the host refuses (oversized, wrong sha256) or none in time | the words below |
| 5 | no Eye: not plugged in, unplugged or restarted mid-ask, the devices process restarted, or a Harness without the Eye | `No Eye on this computer.` or `Update Harness.` |
| 6 | busy: the line is full, this agent already has an ask, no turn in 5 min, the Eye said `busy`, a `show` while a look or listen runs, or a second `show` within 2 s | `The Eye is busy: 4 in line.` · `You already asked.` · `No turn in 5 min. Ask again.` · `The Eye is busy. Ask again.` · `One line every 2 s.` |

Exit 3 is no longer used (it was a missing Allow); the codes keep their numbers.

Exit 4's words (the approved mockup's Errors):

| Why | Words |
|---|---|
| `dark` | `Too dark. Turn on the bench light.` |
| `empty` | `Nothing in view. Ask a person to aim the Eye.` |
| `blurry` | `Blurry. Move the Eye closer.` |
| `covered` | `Lens covered. Ask a person to uncover it.` |
| `off` | `The Eye is off. Ask a person to turn it on.` |
| `frame`, a look | `No photo came through. Ask again.` |
| `frame`, a listen | `No sound came through. Ask again.` |

`show`'s text: printable ASCII plus ✓ and ✗, at most 60 characters, two lines on the Eye; the host replaces any other
character with `?` and cuts at 60. It stays until the next look or listen. At most one `show` per agent every 2 s (more:
exit 6, `One line every 2 s.`). While a look or listen runs, the screen names its asker, so a `show` gets exit 6, `The
Eye is busy. Ask again.`, and nothing is sent.

### Who is asking

As `harness device notify` does it, with one way and no new query of the core:
- The command sends its engine's session id from its own environment (`CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`,
  read as `devices/notice.ts` `noticeCaller` reads them).
- The eye module finds that session among the agents the core already gives the devices process (the `view` query of
  `core/devicesLink.ts`, as `services/devices.ts` maps a notice).
- That agent's name, as the daemon names it, and its engine give what the Eye shows. A two-entry map in the eye module
  gives each engine's name and lab: `claude` is Claude Code (Anthropic), `codex` is Codex (OpenAI). The agent never
  types a name.
- A session the daemon does not know, or any other engine, gets exit 5: `Run it in a Harness agent.` (Other engines are
  out of M2.)

`harness browser`'s pid-chain check is not used: the devices process cannot ask the core for it (`agent_of_pane` is not
among `devicesLink`'s queries), and adding it would be a line in the core. Per fact 1, both are self-reported anyway: an
agent that sets another's session id is named as that one. The file still reaches only the process that asked, because
its path goes back only on the stream that made the ask, never by name. The person sees the claimed name.

### What the person sees and controls

- **On the Eye, while it looks or listens:** `eye.look` names who and what: `agent · lab`, with `engine` on the line
  below, and look, or listen for `<s>` s. The red dot and the red LED light before the sensor starts and stay on until
  the last `Img`/`Pcm` frame or the failure (firmware, #5153).
- **Off is the device's alone.** Eye off on the wheel stops every capture. The host's vocabulary has no message that
  turns the Eye on. While the last `eye.state` says `on:false`, an ask whose turn comes ends with exit 4, `off`, and no
  `eye.look` is sent. The Eye itself answers any `eye.look` while off with `eye.fail {why:'off'}`, and turning it off
  mid-look stops the capture and sends `eye.fail {ask, why:'off'}`: exit 4, `off`.
- **Two guards on the host**, besides the firmware's own: it sends `eye.look` only for the ask whose turn it is, one at a
  time, and it drops any image or sound for any other ask (logged as a measure, `[eye] unasked data`).
- **Activity** keeps who, the lab, look or listen, when and the outcome, on this computer only (below).

### The queue

- **One ask at a time**, first in first out, across every agent on this computer. Each answer goes back on the
  connection that asked.
- **Bounds:**

| Bound | Number |
|---|---|
| Waiting asks, besides the one being shown | 4; a fifth is refused with exit 6 |
| Asks per agent | 1 at a time; a second is refused with exit 6 |
| Wait in line | 5 min; then exit 6 (`No turn in 5 min. Ask again.`, outcome `timeout`) |
| A look, from its `eye.look` | 15 s for capture and transfer; then exit 4 (`frame`) |
| A listen, from its `eye.look` | its seconds + 10 s; then exit 4 (`frame`) |
| An image | 256 KiB JPEG at most (Builder06's figure for a 640×480 frame of tens of KB; #5153's measure confirms it); larger or with a wrong sha256, nothing is written: exit 4 (`frame`) |
| A sound | 1-30 s of 16 kHz, 16-bit mono (32 KB/s, under the link's ~90 KB/s, so it streams as it records), ≤ 960 KB plus the WAV header |

- **The caller quits** (Ctrl-C, killed, its connection closed): its ask leaves the line, or is stopped on the Eye
  (`eye.close {why:'cancelled'}`). A file already written is deleted at once.
- **The Eye is unplugged or restarts, or the devices process stops:** every ask ends with exit 5. A new `welcome`
  stops whatever look or listen the Eye was running (firmware rule, #5153).
- **The Eye's screen** shows who is next (`eye.queue`, at most 4).

### Files

- **Where:** `<data>/eye/`, 0700. The host writes the WAV header around the PCM it receives. Each delivered file goes in a folder of its own named by 128 random bits (0700), as
  `look.jpg` or `listen.wav` (0600). It is written as `.part`, its sha256 checked against the Eye's, then renamed.
- **Who writes and who deletes:** the eye module does both.
  - Each file is deleted 10 minutes after it is written. A timer runs only while a file exists. That timer stops while
    macOS or Linux sleeps, so every request and every fleet scan (2 s) also deletes each file past its wall-clock time:
    after a sleep, at the first of them (#5201). With no file, that check returns at once.
  - The folder is emptied when the devices process starts and when the eye module stops.
  - At most 20 files and 64 MiB at once; past that, the oldest is deleted first.
  - The command says so on stderr, `deleted in 10 min`; stdout carries the bare path.
- **Who can read it:** the path goes only to the asking connection. Under fact 1, another agent of the same account
  could still search the folder. The random name and the 10-minute life keep that exposure small; the boundary is the
  OS account.

### The cable messages (agreed with #5153, comment 7613421225)

The dial's envelope, magic unchanged: `A5 48 | ver | type | len:u16 | payload | crc16`, payload ≤ 8 KiB, JSON frames
(`Json` 0x01) with a `t` field. The image goes in a new frame type **`Img = 0x06`** (Eye → host); the sound in the
existing **`Pcm = 0x02`** (Eye → host, 16-bit mono). Hello: `hello {product:'eye', fw, proto, caps, boot}`, where
`boot` is a random 32-bit id drawn once per boot. The host answers a hello with a new `boot` with `{t:'welcome',
proto:1}`, and one with the same `boot` with nothing. `ping` is answered by `{t:'pong'}`. USB: the CH342 bridge
`1a86:55d2`, on the ESP32-S3's channel.

| Direction | Message | Says |
|---|---|---|
| host → Eye | `eye.look {ask, agent, lab, engine, kind:'look'\|'listen', secs?}` | show `agent · lab` with `engine` below, light the dot and LED, capture at once, then send the image or sound, or `eye.fail` |
| host → Eye | `eye.close {ask, why:'cancelled'\|'timeout'}` | the caller quit or the host gave up: stop a listen, drop the ask |
| host → Eye | `eye.queue {next:[{agent, lab}]}` | who waits (≤ 4) |
| host → Eye | `eye.show {agent, text}` | the agent's line (printable ASCII, ✓ and ✗; ≤ 60 characters) |
| Eye → host | `eye.frame.begin {ask, bytes, sha256, w, h, mime}`, `Img` frames, `eye.frame.end {ask}` | the image |
| Eye → host | `eye.sound.begin {ask, bytes, rate, bits, ch}`, `Pcm` frames as it records, `eye.sound.end {ask, sha256}` | the sound |
| Eye → host | `eye.fail {ask, why:'dark'\|'empty'\|'blurry'\|'covered'\|'off'\|'busy'\|'frame'}` | why there is none |
| Eye → host | `eye.state {lens:'clear'\|'covered'\|'unknown', aimed, on}` | right after `welcome`, then on each change. The camera has no power at rest, so `lens` is what the last look or Aim saw, and `unknown` before the first |

The host's whole vocabulary is `welcome`, `ping`, `eye.look`, `eye.close`, `eye.queue` and `eye.show`. `eye.ask`,
`eye.answer` and `eye.close`'s `denied` are gone.

Firmware rules (#5153; M1's firmware tests cover the first four):
- The red dot and LED light before the sensor starts on every capture and stay on until the last `Img`/`Pcm` frame or
  the failure. No host message captures with them off.
- Only the wheel sets `on`; `eye.state.on` is read-only to the host. While off, every `eye.look` gets
  `eye.fail {ask, why:'off'}`.
- Off mid-look stops the capture and sends `eye.fail {ask, why:'off'}`.
- No data leaves for an ask that is not current.
- An `eye.look` while another ask is running gets `eye.fail {ask, why:'busy'}`: the host's queue orders, the Eye does
  not queue.
- A new `welcome` stops any look or listen and clears the screen's asker.
- An open reboots the ESP32-S3, so each open gives a new `boot`.
- The name, engine and lab on the Eye are what the host sent: the asker's claim (fact 1).

**The link** (agreed on #5153, measured where marked):
- **The channel (measured):** the CH342 has two CDC pairs.
  - Interfaces 2/3 (`MI_02`, the port ending `…03`) are the ESP32-S3: the host opens this one alone.
  - Interfaces 0/1 (`MI_00`, `…01`) are silent, likely the Himax: the host never opens it.
  - Both share the device's one USB serial number, so the fleet keys the Eye by serial number and interface.
- **Where each OS hangs the port:**
  - **macOS (measured, `ioreg -r -c IOSerialBSDClient -t -w0 -l`):** two callouts, `/dev/cu.usbmodem<serial>0101` and
    `…0103`. The nearest `bInterfaceNumber` above each is its CDC data interface, 1 and 3. The Eye is the callout whose
    nearest `bInterfaceNumber` is 3.
  - **Linux (the kernel's standard layout, not yet seen on this device):** `cdc_acm`'s `ttyACM*` sits under the control
    interface, `…:1.2`, whose `bInterfaceNumber` is `02`.
  - **Windows:** the function `MI_02`.
- **The rate (measured):** the host sets it on open (CDC line coding); the CH342 keeps none. **921600 8N1**: 5 MB with 0
  bad bytes, about 90 KB/s (#5153).
- **The time a look takes (measured):** about 2.6 s, mostly the Himax's cold start (it has power only during a look).
  A 640×480 JPEG is about 10 KB and crosses the cable in about 110 ms. A listen takes its seconds plus about 1.8 s to
  send. Both are well inside the 15 s and secs + 10 s bounds.
- **The modem lines (measured):** an open reboots the ESP32-S3, even with DTR and RTS low before the open. So an open or
  reopen of the Eye's port reboots it and ends any ask with exit 5. An ask lives only in the Eye's RAM, so a reboot
  leaves nothing running. #5153 also tries an open with HUPCL cleared.
- **The rhythm:** the Eye sends `hello` every 2 s with no session and every 15 s with one (the dial's cadence,
  `hello_pace.h`), mid-ask too, and answers `ping`, so the host's 20 s silence rule never fires on a healthy Eye. A hello
  with a new `boot` means the Eye restarted: any open ask ends with exit 5 (outcome `unplugged`). One with the same
  `boot` changes nothing.

Still open on #5153: the sharpness of a Pro's screen at 0.3, 0.5 and 1 m, and the Pro's beep in a 5 s sample. The
image bound is 256 KiB on both sides, far above the measured 10 KB. A Himax that does not start, or a JPEG over the bound,
is `eye.fail {why:'frame'}` (agreed with M1, #5162).

### The Desktop (M3)

The Eye is a card in today's Devices tab, beside the Pro, the Max and the round dial. Its page shows the state (plugged
in, on, lens, aimed) and **Activity**: who asked, their lab, when, look or listen, and the outcome in words. Activity is
the eye module's last 20 entries, kept only in memory and lost when the devices process restarts. No images or sounds
appear on the page. There is no banner and no Deny.

The Desktop reads the Eye from an `eye` field in the `dial_status` frame the devices process already sends local
windows (no new listener type, no new Desktop client, no core change: the core passes that payload through as it is):
- `dial_status.eye` is `{id, state, activity}`:
  - `id`: `eye:<USB serial number, upper case>:2`;
  - `state`: `{plugged, on, lens, aimed}`;
  - `activity`: the last 20 entries, oldest first, `{at, agent, lab, kind, secs?, outcome}` (`secs` on a listen).
- It is absent until an Eye has greeted since the devices process started. It carries no ask, no queue, no path and no
  byte of an image or sound.
- The Eye stays out of the device list (`harness_devices_list`, `harness_devices_changed`), which reaches other
  computers and the phone. So a Desktop on another computer shows no Eye.

Activity's outcomes, for M3's copy: `sent`, `timeout` (no turn in 5 min), `cancelled`, `busy`, `fail-dark`,
`fail-empty`, `fail-blurry`, `fail-covered`, `fail-off`, `fail-frame`, `unplugged`.

## Design (docs/feature-design-rules.md)

1. **Growth.** Records: the line (in memory), activity (in memory, 20), files (on disk).

   | Record | Create | Finish | Lost (caller gone, Eye unplugged, restart) | Delete |
   |---|---|---|---|---|
   | Ask | the command | answer + file, or a refusal | dropped, caller told (exit 5) or gone | leaves memory at its end |
   | Activity entry | an ask ends | — | lost on restart (by design) | the 21st pushes out the oldest |
   | File | after the capture + sha256 check | read by the agent | deleted at start and at the module's stop | 10 min, the caller quitting, or the 20 files / 64 MiB cap |
   | Board verdict (`dial-ports.json`) | a CH342 board did not greet (not an Eye), or greeted (an Eye) | — | kept across restarts | not an Eye: a re-plug, a flash, or 6 h; an Eye mark: never, as a dial's |

   Without the sweep, files would grow by ≤ 256 KiB per look and ≤ 960 KB per listen; the caps stop that.
2. **Concurrency.** One queue in one single-threaded module. Invariants:
   - At most one ask is current, and only it has had an `eye.look`.
   - An image, sound or fail counts only for the current `ask` id, after its `eye.look`.
   - No `eye.look` is sent while the last `eye.state` says off.
   - Each file is named only to its caller's connection.

   Each holds on the paths that touch it: a timeout, the caller quitting, an unplug, a restart, the Eye's
   `eye.fail off` mid-capture (the first event to reach the module ends the ask; later ones are dropped).
3. **Read cost.** The command's stream sends a few status lines and one answer, each ≤ 300 bytes; the file is on disk. `dial_status.eye` changes only
   with the state or a new activity entry, at most once per 250 ms, under 4 KiB with 20 entries, and never an image. A
   test asserts that a look sends the Desktop no byte of the image.
4. **Scale.** At 10x (200 agents on one computer asking at once) the line refuses the 6th at once, with exit 6. The
   first warning: the `busy` count and the wait in line in the measures.
5. **Compatibility.**
   - **An old devices process** never opens the Eye: its match is `303a:1001` only, so it saves no foreign verdict that
     a new release would inherit.
   - **An old daemon** answers the listener's new types as unknown, and the command says `Update Harness.` (exit 5).
   - **An old CLI** has no `harness eye`.
   - **Dial and Pro firmware** never see an `eye.*` message: the module sends them only to a port whose hello said
     `eye`.
   - **Readers of the device list** (`harness_devices_list`, `device-app`, the phone) never see the Eye. An older
     Desktop ignores `dial_status.eye`.
6. **Migration and rollback.** N/A: nothing is stored but files deleted within 10 min. A rolled-back release leaves at
   most `<data>/eye/`, which the next release's start empties. M2 notes deleting it by hand.
7. **Audience.**
   - **The file:** only the asking connection is told its path (0600, random folder); fact 1 bounds the rest.
   - **The agent's transcript:** once the agent reads the image, it goes to its lab, which is why the Eye's screen names
     the lab.
   - **The Eye's screen:** the agent's name, its lab and look/listen; never the image.
   - **Activity (`dial_status.eye`):** who, the lab, look/listen, when and the outcome, to local windows on this
     computer only.
   - **Logs and measures:** fixed words and numbers only, never a name, a path, a text or a byte of an image or sound.
   - **GitHub:** samples follow #5153's rules.
   - **A rolled-back release** shows nothing.
8. **Identity.** Every action runs as the computer's account in the devices process; the wheel's Off is the person at
   the bench. An agent outside a Harness pane is refused, never treated as the owner.
9. **Failure.** The caller always gets one line and an exit code (table above); the Eye shows the same reason in two
   lines (the mockup's Errors). The devices process restarting ends every ask with exit 5, and the agent asks again. A
   partial file is deleted.
10. **Platforms.**
    - **macOS:** the Eye is plugged into the Mac Studio; real hardware tests run there.
    - **Linux:** the same `/sys` discovery. The CH342 should show as `ttyACM*` (`cdc_acm`) under interface `02`, not
      yet tried. Its serial port has no lock (fact 1), which is why the dot, the LED and Off are in the firmware.
    - **Windows:** the port goes through `harness-serial.exe`, whose match gains the CH342's `1a86:55d2`
      on `MI_02` (`serial/src/model.rs`); the command and the Desktop use the devices pipe.
    - **The Eye's card and page (M3):** all three, in Flutter.
    - **Not on:** the web, the phone or another computer.

## Measures

Fixed-word log lines from the eye module, as the dial's are (`[eye] …`), with no name, path, text or content:
- **Each ask** (so the looks and listens are counted): look or listen, its outcome (`sent`, `timeout`, `cancelled`,
  `busy`, `fail-<why>` for `dark`, `empty`, `blurry`, `covered` and `off`, `fail-frame`, `unplugged`), the line's length
  when it was asked, and the wait in line in whole seconds once its turn came. An `eye.fail {why:'busy'}` is outcome
  `busy`.
- **Each delivered file:** the capture-and-transfer time in ms and the size in 64 KiB steps.
- **Each show:** `shown` or `limited`.
- **The host's guard:** `unasked data` each time it drops data for an ask that is not the current one.

## Tests that fail first (M2, against a fake Eye)

The fake Eye is a cable peer on a pty that says `hello {product:'eye'}` and is driven by the test. A tenth test, in the
discovery's spec: a `1a86:55d2` port that answers `hello {product:'eye'}` becomes the Eye, and its silent sibling channel
is released and never written to.
1. **A look captures only on a host request and only while the Eye is on.** The host sends `eye.look` only for the ask
   whose turn it is, one at a time, with the asker's name, engine and lab. With the last `eye.state` saying `on:false`
   an ask's turn ends with exit 4, `off`, and no `eye.look` is sent; the Eye's `eye.fail off` mid-capture ends the ask
   as `off`. (The firmware half, the dot and LED on every capture, is #5153's test.)
2. **Off is the device's alone.** The host's vocabulary is exactly `welcome`, `ping`, `eye.look`, `eye.close`,
   `eye.queue` and `eye.show`, and none turns the Eye on. With the Eye off, every listener type, devices request and
   settings patch, each carrying `on: true`, sends the Eye nothing, and an ask fails as `off` (exit 4).
3. **Data for any other ask is dropped.** The fake Eye sends an image for a waiting ask's id and for an old one: no
   file is written, and `[eye] unasked data` is logged.
4. **Each file reaches its caller alone.** Two callers in line each get their own path, never the other's. The folders
   are 0700 with random names, the files 0600.
5. **The bounds.** The 6th ask and an agent's 2nd get exit 6, outcome `busy`. The line times out at 5 min (fake
   clock): exit 6, outcome `timeout`. An image over 256 KiB or with a wrong sha256 writes nothing: exit 4, `fail-frame`.
6. **Deletion.** A file is gone after 10 min (fake clock), at the caller quitting, past the 20 files / 64 MiB cap, and
   at the module's start.
7. **The caller quits.** `eye.close {why:'cancelled'}` reaches the fake Eye, and the next in line gets its `eye.look`.
8. **The Desktop gets no image.** `dial_status.eye` carries the state and the activity but no ask, path or byte of the
   image.
9. **The core is untouched.** `architecture.coreFiles.txt` and the core's request and frame lists are unchanged (the
   existing `architecture.spec.ts`).

## Milestones

| | What | Size | Runs | Tested on |
|---|---|---|---|---|
| M1 | The Eye's firmware screens and the cable messages above, with the dot, the LED and Off in the firmware (#5153's roadmap) | #5153 | in parallel with M2 once the messages are agreed | the Watcher on the Mac Studio |
| M2 | `harness eye look`, `listen`, `show`; the queue, files, `dial_status.eye` and measures in the devices process; the fake Eye; tests 1-9 | full: one component (`cli/`), but files and security | after this spec | macOS and Linux in CI (fake Eye); Windows CI for the pipe path; the real Eye on the Mac Studio once M1 lands |
| M3 | The Desktop: the Eye's card and page (state, Activity) in Devices, from `dial_status.eye`; the design doc and its gallery; a Flutter test that clicks through them | Flutter only (#5158) | after M2's `dial_status.eye`, in parallel with M1 | Flutter tests on macOS, Windows and Linux; the real card on the Mac Studio |
| M4 | The agent skill: when to look (after a flash), what to do with an Eye that is off or busy, and the exit codes | small | after M2 | an agent on the Mac Studio with the real Eye |

## Left to the builder of M2

- The module's file layout inside `cli/src/cable/` and `services/devices.ts`.
- The listener's type names for the command.
- The exact copy of each status line, within the Naming System.
