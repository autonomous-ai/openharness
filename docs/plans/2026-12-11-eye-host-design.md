# Harness Eye: the host side

Issue #5154 (M0 b). The Watcher side, its probe and the cable are #5153 (Builder06); the cable messages below are the
same in both specs, word for word. Mockup: `harness-eye-ui.html` (#5146), with the PM's changes: no "Session", no
"Always", and nothing leaves the Eye before an Allow.

## Why

The user (2026-12-11): "The Harness Eye mockup is OK. Have the team implement it." Agents that flash and test real
hardware cannot see it. The Eye, a SenseCAP Watcher on the bench plugged into the Mac by USB, lets the agent that asks
see or hear the device under test, once per Allow from the person at the bench.

## Goals

- `harness eye look`, `harness eye listen <s>` and `harness eye show "<text>"` for any agent in a Harness pane on the
  computer the Eye is plugged into; each answers only its own caller.
- One Allow per ask, given only by a touch on the Eye. With no Allow, nothing leaves the Eye.
- One ask at a time; a bounded queue and a timeout for each wait.
- Nothing kept: each photo or sound is a file for the asking agent, deleted 10 minutes after it is written.
- Built so M2 needs nothing from the core: no rule, list, record or file in the core's process.

## Non-goals

- No "this session" or "always" Allow (an always-allow needs its own proposal, PM on #5153).
- No Allow from the Desktop, the CLI, `harness keys`, a cable message or anything else on the Mac (decision A, below).
  An agent-proof Allow on the Mac (Touch ID) can be its own proposal if the person asks.
- No live view off the Eye: the Desktop never shows the camera (the mockup's Live view section is out).
- No analysis of the picture or sound in Harness (the mockup's "beep heard, 2.7 kHz"): the agent reads the file itself.
- No Eye for an agent on another computer, and one Eye per computer in M2.
- No change to the Himax firmware (#5153).

## Anti-goals

It fails, even if it works, when: a photo or sound leaves the Eye without the person's touch for that ask; one
agent's file is named to another; an image or sound, an agent's name or a path reaches a log, a measure or GitHub; or
the core gains a line for the Eye.

## Facts the design starts from

1. **The OS account is the boundary.** Every agent runs as the same user. Any of them can open the devices socket
   (`curl --unix-socket`), read any file the user owns, and on Linux open the serial port too: there is no lock there,
   and macOS's `O_EXLOCK` is advisory (`cli/src/cable/serial.ts`). Caller identity in Harness today is self-reported:
   `harness device notify` trusts the environment, and `harness browser`'s pane check trusts a pid list the client
   sends.
2. **So the only Allow no agent can produce is a touch on the Eye**, enforced in the Eye's firmware: it sends an image
   or sound only after its own touch on Allow for that ask. A host message can show, close or cancel an ask, never allow
   one. An Allow from the Mac would reach the Eye as a message, and any agent can send the same message.
3. **The Watcher's cable is a WCH CH342 dual serial bridge, `1a86:55d2`**, measured on #5153. It has two ports
   (`cu.usbmodem…01` and `…03` on macOS):
   - the ESP32-S3's UART0, where opening the port resets the chip, as on the Pro;
   - a second channel, likely the Himax's own UART.

   The link is a UART behind the bridge (460800 baud works, 921600 corrupts), about 46 KB/s. Today's cable host never
   opens it: its match is `303a:1001`.

**Open risk (#5153, being probed): the Himax's own channel.** If the Himax answers Seeed's SSCMA commands on the second
CH342 channel, any process of the account can take a photo there, past the ESP32-S3 and its consent. Then fact 2 holds
only once the firmware also closes that path without changing the Himax firmware: for example, the ESP32-S3 holds the
Himax in reset except while an allowed look runs, which also ends the live thumbnail at rest. #5153 reports what the
probe finds, and this spec takes that fix as part of M1 before M2's real-hardware check. Until then, consent is proven
only against the fake Eye.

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
  - **Waking the process:** the core already wakes the devices process when a `cu.usbmodem*` (macOS) or
    `ttyACM*`/`ttyUSB*` (Linux) node appears (`core/devicesWake.ts`). The CH342's ports are such nodes, so the core is
    unchanged. On Windows the process always runs.
- **Not chosen: an `eye` process of its own.** It would need a new request list in the core (`core/api.ts`, like
  `DEVICES_REQUESTS`) for the Desktop and the command to reach it through the core. Otherwise it needs a listener,
  supervision and a wake of its own, all for one device.
- **Not chosen: Desktop frames through the core** (`SERVICE_WS_FRAMES`): each new frame is a line in a core list.

**Consent** (leader, decision A, on #5154).
- **A (chosen):** Allow only on the Eye; the Desktop banner shows the ask with Deny and "Allow on the Eye".
- **B:** Touch ID signing on macOS. Agent-proof on macOS only, much more code; a later proposal if asked.
- **C:** Allow from the Desktop over the devices socket. Any agent could forge it.

## The design

### The agent's commands

Each command talks to the devices listener (the socket, or on Windows the pipe `devices.json` names with
`devices-token`), as `harness device notify` does. `look` and `listen` wait longer than a plain message's 2 s
(`LISTENER_TIMEOUT_MS`), so each is a **keyed stream** of the listener: the key is the caller's agent, at most 6 open:
the line's 5 and one more, so the eye module itself refuses the 6th as busy (exit 6, outcome `busy`, counted in the
measures) and the listener refuses a 7th at once. Its NDJSON lines are the status, then one last line with the answer; a
closed stream is the caller quitting. `show` is a plain message. The 6 streams plus the Desktop's stay well under the
listener's 16 connections (`LISTENER_MAX_CONNECTIONS`). Status goes to stderr; the last stdout line is the answer.

| Command | Waits for | stdout on success |
|---|---|---|
| `harness eye look` | its turn in line, then the person's touch, then the whole frame | the bare path of a JPEG |
| `harness eye listen <s>` (1-30 s; a bare number or `5s`) | its turn, the touch, then `<s>` seconds of sound | the bare path of a WAV |
| `harness eye show "<text>"` | nothing: no Allow, no line | `shown` |

Status lines, one each, as the mockup's terminal shows them: `2nd in line · Builder08 is looking`,
`waiting for Allow on the Eye…`, `allowed`.

Exit codes:

| Code | Meaning | stdout/stderr line |
|---|---|---|
| 0 | done | the path, or `shown` |
| 2 | usage | the usage |
| 3 | no Allow: denied on the Eye, denied on the Mac, or no answer in 60 s | `denied on the Eye` · `denied on the Mac` · `no answer in 60 s` |
| 4 | the Eye could not: `dark`, `empty`, `blurry`, `covered`, `off`; or `frame`: a frame or sound the host refuses (oversized, wrong sha256) or none in time | the words below |
| 5 | no Eye: not plugged in, unplugged or restarted mid-ask, the devices process restarted, or a Harness without the Eye | `No Eye on this computer.` or `Update Harness.` |
| 6 | busy: the line is full, this agent already has an ask, the Eye said `busy`, or a `show` while an ask is on the Eye | `The Eye is busy: 4 in line.` · `You already asked.` · `The Eye is busy. Ask again.` · `The Eye is showing an ask.` |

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
character with `?` and cuts at 60. It stays until the next ask. At most one `show` per agent every 2 s (more: exit 6).
It needs no Allow, since nothing leaves the Eye. While an ask is on the Eye, a `show` gets exit 6 and nothing is sent.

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
its path goes back only on the stream that made the ask, never by name. The person sees the claimed name and decides.

### Consent

- **On the Eye:** `eye.ask` shows who (`agent · engine`), their lab for the consent copy and what (look, or listen for
  `<s>` s): "Builder08 · Claude Code (Anthropic) wants to look". Press allows; scroll denies. The LED is amber while it
  waits.
- **On the Desktop** (M3): a banner with the same three facts, **Deny**, and the line "Allow on the Eye". It is not in
  a terminal pane, so no key an agent sends reaches it. A Deny there sends `eye.close {why:'denied'}` and answers the
  caller with exit 3. Any agent can forge a Deny (fact 1): the worst it does is deny another's ask, which the person
  sees.
- **The first answer wins:** a touch on the Eye, a Deny on the Desktop, the 60 s timeout or the caller quitting. Every
  other place closes.
- **Two guards on the host**, besides the firmware's own: the host's vocabulary has no message that allows, and it drops
  any image or sound for an ask the Eye has not answered `allow` (logged as a measure, `[eye] unasked data`).

### The queue

- **One ask at a time**, first in first out, across every agent on this computer. Each answer goes back on the
  connection that asked.
- **Bounds:**

| Bound | Number |
|---|---|
| Waiting asks, besides the one being shown | 4; a fifth is refused with exit 6 |
| Asks per agent | 1 at a time; a second is refused with exit 6 |
| Wait in line | 5 min; then exit 3 (`no turn in 5 min`) |
| Consent, from when the ask shows | 60 s; then exit 3 |
| A look, after the Allow | 15 s for capture and transfer; then exit 4 (`frame`) |
| A listen, after the Allow | its seconds + 10 s; then exit 4 (`frame`) |
| An image | 256 KiB JPEG at most (Builder06's figure for a 640×480 frame of tens of KB; #5153's measure confirms it); larger or with a wrong sha256, nothing is written: exit 4 (`frame`) |
| A sound | 1-30 s of 16 kHz, 16-bit mono (32 KB/s, under the link's ~46 KB/s, so it streams as it records), ≤ 960 KB plus the WAV header |

- **The caller quits** (Ctrl-C, killed, its connection closed): its ask leaves the line, or is closed on the Eye
  (`eye.close {why:'cancelled'}`). A file already written is deleted at once.
- **The Eye is unplugged or restarts, or the devices process stops:** every ask ends with exit 5. A new `welcome`
  clears whatever ask the Eye was showing (firmware rule, #5153).
- **The Eye's screen** shows who is next (`eye.queue`, at most 4).

### Files

- **Where:** `<data>/eye/`, 0700. The host writes the WAV header around the PCM it receives. Each delivered file goes in a folder of its own named by 128 random bits (0700), as
  `look.jpg` or `listen.wav` (0600). It is written as `.part`, its sha256 checked against the Eye's, then renamed.
- **Who writes and who deletes:** the eye module does both.
  - Each file is deleted 10 minutes after it is written. A timer runs only while a file exists.
  - The folder is emptied when the devices process starts and when the eye module stops.
  - At most 20 files and 64 MiB at once; past that, the oldest is deleted first.
  - The command says so on stderr, `deleted in 10 min`; stdout carries the bare path.
- **Who can read it:** the path goes only to the asking connection. Under fact 1, another agent of the same account
  could still search the folder. The random name and the 10-minute life keep that exposure small; the boundary is the
  OS account.

### The cable messages (agreed with #5153)

The dial's envelope, magic unchanged: `A5 48 | ver | type | len:u16 | payload | crc16`, payload ≤ 8 KiB, JSON frames
(`Json` 0x01) with a `t` field. The image goes in a new frame type **`Img = 0x06`** (Eye → host); the sound in the
existing **`Pcm = 0x02`** (Eye → host, 16-bit mono). Hello: `hello {product:'eye', fw, proto, caps, boot}`, where
`boot` is a random 32-bit id drawn once per boot. The host answers a hello with a new `boot` with `{t:'welcome',
proto:1}`, and one with the same `boot` with nothing. `ping` is answered by `{t:'pong'}`. USB: the CH342 bridge
`1a86:55d2`, on the ESP32-S3's channel.

| Direction | Message | Says |
|---|---|---|
| host → Eye | `eye.ask {ask, agent, engine, lab, kind:'look'\|'listen', secs?}` | show this ask: `agent · engine`, and `lab` in the consent copy |
| host → Eye | `eye.close {ask, why:'denied'\|'timeout'\|'cancelled'}` | take it down |
| host → Eye | `eye.queue {next:[{agent, lab}]}` | who waits (≤ 4) |
| host → Eye | `eye.show {agent, text}` | the agent's line (printable ASCII, ✓ and ✗; ≤ 60 characters) |
| Eye → host | `eye.answer {ask, allow}` | the person's press or scroll |
| Eye → host | `eye.frame.begin {ask, bytes, sha256, w, h, mime}`, `Img` frames, `eye.frame.end {ask}` | the image |
| Eye → host | `eye.sound.begin {ask, bytes, sha256, rate, bits, ch}`, `Pcm` frames, `eye.sound.end {ask}` | the sound |
| Eye → host | `eye.fail {ask, why:'dark'\|'empty'\|'blurry'\|'covered'\|'off'\|'busy'}` | why there is none |
| Eye → host | `eye.state {lens:'clear'\|'covered', aimed, on}` | right after `welcome`, then on each change |

Firmware rules (#5153):
- An image or sound leaves only after the Eye's own touch on Allow for that `ask`.
- Nothing from the host allows.
- A press counts only once the ask has been on screen for 300 ms, so a press already under way does not allow a new
  ask.
- A new `welcome` clears any ask on screen.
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
- **The rate:** the host sets it on open (CDC line coding); the CH342 keeps none. **460800 8N1** until #5153 measures the
  cable's own rate (photo-sized bursts at 921600, 460800 and 230400); the spec then takes the measured value.
- **The modem lines (measured):** an open reboots the ESP32-S3, even with DTR and RTS low before the open. So an open or
  reopen of the Eye's port reboots it and ends any ask with exit 5. That is safe for consent: an ask lives only in the
  Eye's RAM. #5153 also tries an open with HUPCL cleared.
- **The rhythm:** the Eye sends `hello` every 2 s with no session and every 15 s with one (the dial's cadence,
  `hello_pace.h`), mid-ask too, and answers `ping`, so the host's 20 s silence rule never fires on a healthy Eye. A hello
  with a new `boot` means the Eye restarted: any open ask ends with exit 5 (outcome `unplugged`). One with the same
  `boot` changes nothing.

Open on #5153: the Himax's channel (the open risk above), the cable's measured rate, and the image's bound once a
photo's time and size are measured.

### The Desktop (M3)

The Eye is a card in today's Devices tab, beside the Pro, the Max and the round dial. Its page shows the state (plugged
in, lens, aimed) and **Activity**: who asked, when, look or listen, and the outcome in words. Activity is the eye
module's last 20 entries, kept only in memory and lost when the devices process restarts. No images or sounds appear on
the page. The banner is above. The Desktop reaches the eye module through the devices listener: a stream for the state, the asks
and the activity, and one message for Deny. **This is new Desktop code.** No Flutter code talks to the devices
listener today, so M3 adds a client for it:
- the socket on macOS and Linux, its owner and mode checked as `lib/localTransport.ts` `socketIsPrivate` does;
- the pipe on Windows, from `devices.json`, proving `devices-token` as `desktop/lib/ws/trusted_pipe.dart` proves the
  daemon's token.

It is local only, so a Desktop on another computer shows no Eye.

## Design (docs/feature-design-rules.md)

1. **Growth.** Records: the line (in memory), activity (in memory, 20), files (on disk).

   | Record | Create | Finish | Lost (caller gone, Eye unplugged, restart) | Delete |
   |---|---|---|---|---|
   | Ask | the command | answer + file, or a refusal | dropped, caller told (exit 5) or gone | leaves memory at its end |
   | Activity entry | an ask ends | — | lost on restart (by design) | the 21st pushes out the oldest |
   | File | after Allow + sha256 check | read by the agent | deleted at start and at the module's stop | 10 min, the caller quitting, or the 20 files / 64 MiB cap |

   Without the sweep, files would grow by ≤ 256 KiB per look and ≤ 960 KB per listen; the caps stop that.
2. **Concurrency.** One queue in one single-threaded module. Invariants:
   - At most one ask is shown on the Eye.
   - An answer, image or sound counts only for the shown `ask` id.
   - Data counts only after `allow`.
   - Each file is named only to its caller's connection.

   Each holds on the paths that touch it: a timeout, the caller quitting, an unplug, a restart, a Deny racing a touch
   (the first to reach the module wins; the other is dropped).
3. **Read cost.** The command's stream sends a few status lines and one answer, each ≤ 300 bytes; the file is on disk. The Desktop stream sends only
   changes (an ask opened, moved or closed; the state; an activity entry), each ≤ 1 KiB and never an image. A test
   asserts that a look sends the Desktop no byte of the image.
4. **Scale.** At 10x (200 agents on one computer asking at once) the line refuses the 6th at once, with exit 6. The
   first warning: the `busy` count and the consent wait in the measures.
5. **Compatibility.**
   - **An old devices process** never opens the Eye: its match is `303a:1001` only, so it saves no foreign verdict that
     a new release would inherit.
   - **An old daemon** answers the listener's new types as unknown, and the command says `Update Harness.` (exit 5).
   - **An old CLI** has no `harness eye`.
   - **Dial and Pro firmware** never see an `eye.*` message: the module sends them only to a port whose hello said
     `eye`.
   - **Readers of the device list** (`harness_devices_list`, the Desktop's Devices tab, `device-app`) see an Eye only
     once M3 adds it. Until then the Eye's port is not in the dial fleet's list.
6. **Migration and rollback.** N/A: nothing is stored but files deleted within 10 min. A rolled-back release leaves at
   most `<data>/eye/`, which the next release's start empties. M2 notes deleting it by hand.
7. **Audience.**
   - **The file:** only the asking connection is told its path (0600, random folder); fact 1 bounds the rest.
   - **The agent's transcript:** once the agent reads the image, it goes to its lab, which is why the consent copy names
     the lab.
   - **The Eye's screen and the Desktop banner:** the agent's name, its lab and look/listen; never the image.
   - **Logs and measures:** fixed words and numbers only, never a name, a path, a text or a byte of an image or sound.
   - **GitHub:** samples follow #5153's rules.
   - **A rolled-back release** shows nothing.
8. **Identity.** Every action runs as the computer's account in the devices process; the Eye's touch is the person
   at the bench. An agent outside a Harness pane is refused, never treated as the owner.
9. **Failure.** The caller always gets one line and an exit code (table above); the Eye shows the same reason in two
   lines (the mockup's Errors). The devices process restarting ends every ask with exit 5, and the agent asks again. A
   partial file is deleted.
10. **Platforms.**
    - **macOS:** the Eye is plugged into the Mac Studio; real hardware tests run there.
    - **Linux:** the same `/sys` discovery. The CH342 should show as `ttyACM*` (`cdc_acm`) under interface `02`, not
      yet tried. Its serial port has no lock (fact 1), which is why consent is in the firmware.
    - **Windows:** the port goes through `harness-serial.exe`, whose match gains the CH342's `1a86:55d2`
      on `MI_02` (`serial/src/model.rs`); the command and the Desktop use the devices pipe.
    - **The banner:** all three, in Flutter.
    - **Not on:** the web, the phone or another computer.

## Measures

Fixed-word log lines from the eye module, as the dial's are (`[eye] …`), with no name, path, text or content:
- **Each ask:** look or listen, its outcome (`allowed`, `denied-eye`, `denied-mac`, `timeout`, `cancelled`, `busy`,
  `fail-<why>` for `dark`, `empty`, `blurry`, `covered` and `off`, `fail-frame`, `unplugged`), the line's length when it
  was asked, and the consent wait in whole seconds. An `eye.fail {why:'busy'}` is outcome `busy`.
- **Each delivered file:** the capture-and-transfer time in ms and the size in 64 KiB steps.
- **Each show:** `shown` or `limited`.
- **The host's guard:** `unasked data` each time it drops data for an ask with no Allow.

## Tests that fail first (M2, against a fake Eye)

The fake Eye is a cable peer on a pty that says `hello {product:'eye'}` and is driven by the test. A tenth test, in the
discovery's spec: a `1a86:55d2` port that answers `hello {product:'eye'}` becomes the Eye, and its silent sibling channel
is released and never written to.
1. **An agent's own keys cannot allow its ask.** While an ask is shown, `harness keys` and `agent_keys` to the asker's
   pane, and a `question_response` naming it, leave the ask waiting. The fake Eye receives no `eye.answer` from them,
   and the command is still waiting.
2. **Nothing on the Mac allows.** Every listener message type and CLI subcommand is tried with `allow`. None makes the
   module send the caller a path, and the host's vocabulary has no allow message.
3. **Data before the Allow is dropped.** The fake Eye sends `eye.frame.begin` before `eye.answer`: no file is written,
   and `[eye] unasked data` is logged.
4. **Each file reaches its caller alone.** Two callers in line each get their own path, never the other's. The folders
   are 0700 with random names, the files 0600.
5. **The bounds.** The 6th ask and an agent's 2nd get exit 6, outcome `busy`. Consent times out at 60 s, and the line
   at 5 min (fake clock). An image over 256 KiB or with a wrong sha256 writes nothing: exit 4, `fail-frame`.
6. **Deletion.** A file is gone after 10 min (fake clock), at the caller quitting, past the 20 files / 64 MiB cap, and
   at the module's start.
7. **The caller quits.** `eye.close {why:'cancelled'}` reaches the fake Eye, and the next in line is shown.
8. **The Desktop gets no image.** The stream carries the ask and the activity but no byte of the image.
9. **The core is untouched.** `architecture.coreFiles.txt` and the core's request and frame lists are unchanged (the
   existing `architecture.spec.ts`).

## Milestones

| | What | Size | Runs | Tested on |
|---|---|---|---|---|
| M1 | The Eye's firmware screens and the cable messages above, with consent in the firmware (#5153's roadmap) | #5153 | in parallel with M2 once the messages are agreed | the Watcher on the Mac Studio |
| M2 | `harness eye look`, `listen`, `show`; the queue, consent wiring, files and measures in the devices process; the fake Eye; tests 1-9 | full: one component (`cli/`), but files, consent and security | after this spec | macOS and Linux in CI (fake Eye); Windows CI for the pipe path; the real Eye on the Mac Studio once M1 lands |
| M3 | The Desktop: its new client for the devices listener (socket and Windows pipe); the Eye's card and page (state, Activity) in Devices; the banner with Deny; the design doc and its gallery; a Flutter test that clicks through them | full: new screen and a new local transport. Open for M3's own spec: the Desktop would then reach the devices process two ways (the core's frames for the dial, its own client for the Eye); M3 says why both stay, or moves the dial's Devices data to the same client | after M2's listener messages, in parallel with M1 | Flutter tests on macOS, Windows and Linux; the real banner on the Mac Studio |
| M4 | The agent skill: when to look (after a flash), what to do with a no, and the exit codes | small | after M2 | an agent on the Mac Studio with the real Eye |

## Left to the builder of M2

- The module's file layout inside `cli/src/cable/` and `services/devices.ts`.
- The listener's type names for the command and the Desktop stream.
- The exact copy of each status line, within the Naming System.
