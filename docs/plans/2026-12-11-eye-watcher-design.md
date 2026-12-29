# Harness Eye M0: the Watcher side

Item #5153. Sibling: #5154, the host side (`docs/plans/2026-12-11-eye-host-design.md`); M1 is #5162, M2 #5157. The two specs
name the same cable messages, word for word.

## Goal

The Eye is a SenseCAP Watcher on the bench, plugged into the Mac by USB like the Pro and the round dial. It looks at
one device at a time, whatever it is aimed at. An agent runs `harness eye look`, `listen` or `show`; the Eye captures
on the host's request while it is on, shows who is looking, and the photo or sound goes back to that agent. The Eye has
no agent of its own.

There is no touch to allow (the user, 2026-12-11, #5157 comment 7613261871): the cable is the trust. What the person
keeps is held in the Eye's firmware (PM, #5157 comment 7613273860): the red dot and LED on every capture, Eye off on
the wheel stops every capture, and the screen names the asker and its lab.

M0 answers the hardware questions on the real Watcher and fixes the Watcher's half of the design. It writes no
product code: the probe firmware that measured it stays out of the repo.

## The board (measured on the Mac Studio's Watcher, 2026-12-11)

| What | Measured |
|---|---|
| USB | One USB-C (the bottom one) to a WCH CH342 dual serial bridge, `1a86:55d2`. Two CDC ports share one USB serial number: interface 0/1 (`MI_00`, macOS `cu.usbmodem…01`) and 2/3 (`MI_02`, `…03`). |
| ESP32-S3 | On `MI_02`, its UART0. QFN56, revision v0.2, 8 MB PSRAM (octal), 32 MB flash (Winbond, quad). Its native USB is not on the connector. |
| `MI_00` | The Himax WE2's own UART. Opening it pulses the Himax's reset (schematic: RTS through 220 nF), and the Himax's first-stage loader offers X-Modem for 100 ms. With power it answers SSCMA AT commands at 921600 (`AT+ID?`). Silent while unpowered. |
| Opening `MI_02` | Reboots the ESP32-S3, even with DTR and RTS set low before the open. |
| Link rate | 921600 8N1 on `MI_02`: 5 MB sent from our firmware, 0 bad bytes, 90 KB/s. (esptool's own loader lost bytes at 921600 and 460800: a loader issue, not the bridge's.) |
| Cable host today | Opens only `303a:1001` (`cli/src/cable/serial.ts`), so it never opens the Watcher. |
| Himax | SSCMA firmware `2024.08.16`, answering on SPI2 (12 MHz) to the ESP32-S3. Power is the I/O expander's pin 11 (`PWR_AI_CHIP`), active high. |
| Sound | ES7243E mic codec at I2C 0x14 on I2S0; ES8311 speaker codec at 0x30. |
| Controls | The wheel is GPIO41/42, its press on the expander. The screen is an SPD2010, 412 × 412, over QSPI. |

## Restore first

- **Backup:** the whole 32 MB flash, read twice with esptool at 230400 in 512 KB chunks (faster rates lost bytes in
  the ROM loader). The two reads have the same sha256. Kept in a private folder (mode 0600) outside every repo and
  worktree: it can hold Wi-Fi passwords and activation keys, so it never goes in a log, a comment, a message or a pull
  request.
- **Restore** is `esptool write-flash 0x0 <backup>` at 230400. The ESP32-S3's loader is in mask ROM and secure boot
  and flash encryption are off, so no app flash can brick it.
- The leader dropped the restore test (the user: the factory build, `sera_play`, is a test build; ours replaces it).
  The backup is deleted when M0 ends.

## Frames

**Path:** the Himax takes the photo and answers the ESP32-S3's SSCMA `SAMPLE` over SPI2 with a base64 JPEG; the
ESP32-S3 decodes it in PSRAM and sends the bytes over the cable. The Himax's model and firmware are not changed.

| Option | Size | JPEG | Capture (warm) | Cable at 921600 |
|---|---|---|---|---|
| 0 | 240 × 240 | 2.9 KB | 205-243 ms | 31 ms |
| 1 | 416 × 416 | 6.8 KB | 235 ms | 76 ms |
| 2 | 480 × 480 | 8.0 KB | 237 ms | 87 ms |
| 3 | 640 × 480 | 10.1 KB | 84-291 ms | 110 ms |

- **A look uses 640 × 480.** From a cold Himax (below): about 2.2 s to answer, 40-60 ms to set the sensor, then the
  capture and the send: **about 2.6 s per look**. The first frame after power-on is exposed correctly: exposure
  settles during the 2.2 s start (four frames in a dim room scored 290-305 in sharpness, the first included). A size
  change on a running Himax gives one dark frame, so M1 sets the size once, at power-on.
- **Sharpness** of a Pro's screen (focus is fixed at 3 m; the user dropped the 1 m shot):
  - **About 0.13 m** (first shot, the Watcher on its side): the Pro is about 175 px across and its large digit is
    readable; the variance of the Laplacian over its screen is 290-305 across four frames. (The distance follows from
    the Pro's width at 0.5 m, 45 px: 0.5 m × 45/175.)
  - **0.5 m:** the Pro is about 45 px across and its lit screen blows out to white: nothing is readable. The lens is
    wide, about 107° across (f ≈ 237 px for a Pro about 95 mm wide).
  - **0.3 m, the working distance** (Diego agrees; 0.5 and 1 m are too far): the Pro is about 90 px across (its
    screen about 70 px, so one camera pixel covers about 10 of its 720). Its outline and its two buttons read; its lit
    screen blew out to white in the dim room. With exposure right, its state, layout, colours and large digits read;
    text needs about 0.15 m. Sharpness 566-575 over the Pro (the variance of the Laplacian follows contrast, so it
    compares shots at one distance only).
  - **A crop does not help at 0.5 m:** 640 × 480 is the largest frame the Himax's SSCMA firmware gives (options 4-6
    are refused), so a centre crop of it adds no detail; a crop at the sensor's full size needs Himax firmware, which
    stays untouched.
- **Exposure meters on the screen.** A lit screen in a dim room blew out at 0.3 and 0.5 m: at every distance this lost
  more than resolution did. M1 meters on the frame's centre, where the person aims the device.
- **Orientation:** with the Watcher upright, the frame comes out upside down: the sensor is mounted turned 180°.
  M1 turns every frame 180° before it is sent and before the screen shows it in Aim. (The first shot was taken with
  the Watcher on its side.)

## Sound

- The ES7243E records 16 kHz, 16-bit mono on I2S0: 5.0 s took 5004 ms and reached the Mac whole (160,000 bytes,
  1.7 s on the cable at 921600). Room level −48 dBFS, peak 3235, gain +30 dB.
- **The Pro's beep, heard at 0.5 m.** With one card rung inside a 30 s sample, the chime arrived 0.47 s after the
  card: two tones at 2 kHz (about 40 and 70 ms, 110 ms apart; the chime is three 80 ms tones, `beep_tone.c`). In the
  2 kHz band it stands **33.5 dB above the room**; broadband only 1 dB (the chime is about −15 dBFS on the Pro). So
  the hearing distance is at least 0.5 m, and an agent finds a beep by its frequency, not by loudness. Two earlier
  5 s samples caught none: the Pro beeps at most once per 30 s (`POD_BEEP_COALESCE_MS`), so another agent's alert just
  before can take the beep.
- `esp_codec_dev` 1.2 drives I2C through IDF's new driver while Seeed's board package uses the old one, and IDF
  aborts at start when both are linked. The probe wrote the ES7243E's registers itself. M1 uses one I2C driver, the
  new one, for the expander, the touch and both codecs.

## The cable messages

The dial's envelope, magic unchanged: `A5 48 | ver | type | len:u16 | payload | crc16`, payload ≤ 8 KiB, JSON frames
(`Json` 0x01) with a `t` field. The image goes in a new frame type **`Img = 0x06`** (Eye → host); the sound in the
existing **`Pcm = 0x02`** (Eye → host, 16 kHz, 16-bit mono). Hello: `hello {product:'eye', fw, proto, caps, boot}`
(`boot` a random 32-bit id per start), answered by `welcome {proto:1}`; `ping` → `pong`. At rest the Eye sends
`hello` every 5 s.

| Direction | Message | Says |
|---|---|---|
| host → Eye | `eye.look {ask, agent, lab, engine, kind:'look'\|'listen', secs?}` | capture now, for this asker |
| host → Eye | `eye.close {ask, why:'cancelled'\|'timeout'}` | the caller quit or the host gave up: stop and drop it |
| host → Eye | `eye.queue {next:[{agent, lab}]}` | who waits (≤ 4) |
| host → Eye | `eye.show {agent, text}` | the agent's line (≤ 60 characters: printable ASCII, ✓ and ✗; the host turns anything else into `?`) |
| Eye → host | `eye.frame.begin {ask, bytes, sha256, w, h, mime}`, `Img` frames, `eye.frame.end {ask}` | the image |
| Eye → host | `eye.sound.begin {ask, bytes, rate, bits, ch}`, `Pcm` frames, `eye.sound.end {ask, sha256}` | the sound (its hash at the end, as it streams while it records) |
| Eye → host | `eye.fail {ask, why:'dark'\|'empty'\|'blurry'\|'covered'\|'off'\|'busy'\|'frame'}` | why there is none (`frame`: a Himax that won't start, or an image over the bound) |
| Eye → host | `eye.state {lens:'clear'\|'covered'\|'unknown', aimed, on}` | right after `welcome`, then on each change |

**The link:** the host matches `1a86:55d2` and opens `MI_02` alone, never `MI_00`; it keys the Eye by USB serial
number and interface. It sets **921600 8N1** on open. An open or reopen reboots the Eye, and a new `boot` id ends any
look in flight (exit 5): a look lives only in the Eye's RAM. A new `welcome` stops any look. The Eye's `Log` (0x04)
lines reach the devices log, as the dial's do, after the host's check (printable, bounded).

### The firmware owns the signal

These rules are the person's whole control, so M1 holds each in code with a test:
1. **The dot and LED light before the camera or mic gets power**, and go off only after the last `Img` or `Pcm` frame
   is sent or the look fails. No path captures with them off.
2. **Off is the Eye's alone.** Only the wheel sets `on`; no host message changes it. While off, every `eye.look` gets
   `eye.fail {why:'off'}`; turning off during a look stops it at once with the same answer.
3. **The screen names the asker and its lab** (`agent · lab`, `engine` under it) for the whole look. The name is the
   host's claim: any process of the user's account can write to the port.
4. **One look at a time.** An `eye.look` while another runs gets `eye.fail {why:'busy'}`. The host's queue orders the
   asks; the Eye does not queue.
5. **Data only for the current ask.** Nothing is sent for an `ask` that is not the one running; the host drops it too.

### The camera at rest

**The Himax has no power except during a look or Aim.** Measured: while powered, the Himax answers the Mac directly on
`MI_00`, past the ESP32-S3, so any program of the account could take a frame there with the dot off, or load new
Himax firmware over X-Modem. With its power off it answers nothing, and the ESP32-S3 controls that power. So:
- rule 1 covers the bypass too: the Himax has power only while the dot and LED are on;
- a look pays the cold start (about 2.2 s of its 2.6 s);
- there is no live thumbnail at rest. `eye.state.lens` is the last look's or Aim's result, and `unknown` before the
  first; `aimed` is set by the person at the end of Aim.

**Aim** is started on the Eye by the wheel: the dot and LED come on, the Himax gets power, and the Eye's own screen
shows the view until the person presses. Aim sends nothing over the cable.

## What is kept

Nothing on the Eye: a photo or a sound sample lives in PSRAM until it is sent or the look ends, then is freed. The
Eye stores no photo, sound or asker in flash. On the Mac, the host's rules apply (0600, the caller only, deleted after
10 minutes).

M0's own samples (the probe's photos and sounds, kept 0600 on the Mac Studio, never on GitHub: only their measures)
and the flash backup are deleted when M0 ends.

## Platforms

| | The Eye's port | Driver | Tested |
|---|---|---|---|
| macOS | `/dev/cu.usbmodem<serial>3` (interface 2) | Apple's CDC-ACM, built in | M0 and M1 on the Mac Studio |
| Windows | `COMn` of `USB\VID_1A86&PID_55D2&MI_02` | `usbser.sys`, built in (Windows 10 and later) | M2's host CI against the fake Eye; the real Eye when one is plugged into a team PC |
| Linux | `/dev/serial/by-id/usb-1a86_*-if02` (`ttyACM*`) | `cdc_acm`, built in | M2's host CI against the fake Eye; the real Eye as on Windows |

The firmware is the same on all three. The host picks the port by interface on each, never by order.

## Design (docs/feature-design-rules.md)

Reviewed revision: ______  Reviewer: ______

1. **Growth:** the Eye keeps nothing: a capture is freed when sent or failed, an ask when it ends or the port
   reopens. The Mac's files are the host spec's lifecycle table.
2. **Concurrency:** one look at a time on the Eye (rule 4); its keeper is the firmware's single look slot, which a
   reboot, `eye.close`, an `off` and a sent capture all clear.
3. **Read cost:** a look sends ≤ 256 KiB (a 640 × 480 JPEG measured 10-15 KB) in ≤ 32 `Img` frames; a listen ≤ 960 KB.
   Measured at 110 ms and 1.7 s per 5 s on the cable.
4. **Scale:** one Eye per computer, one look at a time; 10 × the looks is the host's queue, not the Eye's. The warning
   metric is the look time (cold start + capture + send).
5. **Compatibility:** the envelope and magic are the dial's; `Img = 0x06` is new and only an Eye sends it. Old hosts
   never open `1a86:55d2`. The Pro and the dial never see `eye.*`.
6. **Migration and rollback:** none on the host. On the Eye, a reflash of an older build, or the backup until M0 ends.
7. **Audience:** a capture goes only to the host on the cable, for the ask running; the host gives it only to its
   caller (host spec). The Himax's own port is closed by its power (the camera at rest).
8. **Identity:** the Eye acts only for the host on its cable and shows the asker the host names; it has no login.
9. **Failure:** each failure is an `eye.fail` with its `why`, on the Eye's screen and as the caller's exit code; a
   cold start that does not answer in 5 s is `eye.fail {why:'frame'}` and the Himax's power goes off.
10. **Platforms:** the table above.

## Measures (M2 onward)

Counts of looks and listens; fails by `why`; the cold start, capture and send times; image bytes in buckets. No
content, agent name, lab, path or device serial.

## Roadmap

| | What | Size | Runs | Tested on |
|---|---|---|---|---|
| M1 (#5162) | The Eye's firmware (`devices/harness-eye/firmware/`, ESP-IDF 5.5.4, Seeed's board package pinned by commit): the cable messages above, the five firmware rules with their tests, the Himax power gating, screens (Ready, Looking, Listening, the queue, Off, Aim, the errors), the frame turned 180°, one I2C driver | full: a new firmware, its tests, a release | in parallel with M2 now that the messages are agreed | the Watcher on the Mac Studio |
| M2 (#5157) | `harness eye look`, `listen`, `show` in the devices process, the queue, the files, the fake Eye (#5157) | full | in parallel with M1 | macOS, Linux and Windows CI (fake Eye); the real Eye once M1 lands |
| M3 | The Desktop's Devices › Eye: the card and page (state, Activity), design doc and gallery, a Flutter click-through test | full | after M2's listener messages, in parallel with M1 | Flutter tests on macOS, Windows and Linux; the real Eye on the Mac Studio |
| M4 | The agent skill: when to look (after a flash), what to do with a fail, the exit codes | small | after M2 | an agent on the Mac Studio with the real Eye |
