# Harness Max firmware

M1, the hello and the Overview, for a Waveshare ESP32-P4-NANO-WIFI6-DB with the 8.8-DSI-TOUCH-A panel (480 x 1920,
used landscape as a 1920 x 480 glass). It speaks the Pro's cable over the P4's USB-Serial-JTAG: the hello says
`board:"max"` and offers updates (see "Release over the cable"). The bar shows the computer's agents for the shown
app, three to a page, with their pets and states; a tap opens the agent on the computer and a sideways swipe moves a
page. With no session it shows Not connected; with a session and no agents, No agents yet. The Wi-Fi coprocessor stays
in reset.

M2 adds the agent page and Talk. A tap on a cell opens the agent on the computer, as in M1, and shows its page (#5442,
#5455, redesigned in #5920): a 240 px strip at the left with the pet and its state word under it (none when done, where
the age and the recap say it), the app's 44 px logo and the name at the top from x 280, its age at the end of the row
(done, failed), and under it (x 280 to 1880) the recap in five rows of Regular 38 or the question
in six of Regular 32. Working is the stage:
the pet at 1.75x on a lavender light at the left, and at the right the spinner word, the turn's clock (Regular 150) with
the steps so far, the live step (its tool and target) with a spinner, and the latest sentence; a light sweeps along the
foot. A tap anywhere on the page starts Talk; no label says so. When the agent cannot talk, the page says why under the
text, and a tap does nothing. A sideways swipe anywhere right of the strip moves to the next agent (finger left) or the
previous one (finger right), in the Overview's order frozen when the page opened, wrapping. It opens that agent as a
swipe, so its app is not brought forward. The Needs you card's `<` marks the strip's top on every agent page (#5956),
and a tap anywhere on the strip returns to the Overview, on the page holding that agent; the page also returns by
itself when its agent leaves.

A tap on the page opens Talk on Working's stage (#5956): the header as Working's, the pet listening at 1.75x on a faint
warm light, and centred in the right column `Listening` in warm ivory, the clock (Regular 150), the level wave under it
(40 fine bars, the oldest fading in) and `Tap to send`, with a ✕ at the top right. No green and no rail. A tap anywhere
but the ✕'s corner (136 px square) sends; the ✕ cancels, and stays while it sends. After a send it says `Sending` over
the clip's length, dim, with the posting pet and the wave settled to dots that a glint walks along every 2.4 s; a tap
there does nothing. It stays until the daemon replies: reached, the page; refused, the page with the daemon's words
(`Voice failed` when it sent none). Nothing heard in the first 10 s closes the mic and sends nothing.
The ES8311 records 16 kHz mono through its ADC.

M3 adds Needs you, on the Pro's card (`pod_card.c`) and the round dial's rules. A question that may take the glass
opens its card once the bar is free: no finger on it, 2 s since the last touch, and no Talk. The card (#5921) shows a
fine `<` at the top left, the agent's pet with its `?` under it, the app's logo and the agent's name, and at the row's
end how long ago it was asked in the Pro's words (`now`, `4m`, `2h`, `3d`; #5973), then `· k/N` when several wait, the
question over the full height in seven lines (six under the daemon's line)
running to 40 px before the right column, and in that 300 px column `Dismiss` at the top, Clarify under it and Reply at
the foot (#6095), Reply or Clarify alone, or `Answer in <app>` and `Tap to open` when the question has no buttons. The
question holds up to the Pro's 959 bytes and 48 lines; a vertical drag on it scrolls it. A sideways swipe turns to the
next or the previous card. `<` goes back to Apps and the question waits again on the bell; its touch box is the strip's
top, 240 x 140 px, and the rest of the strip takes no tap. `Dismiss` drops the question, as the Pro's ✕ does
(`needs.ignore`); a daemon whose welcome does not name `needsIgnore` keeps it, set aside. On a card with
buttons nothing between Dismiss's touch box and Clarify's takes a tap, so a slip off Clarify does not dismiss. A tap on
the question opens the agent on the computer. A card that came by itself takes no touch for its first 0.7 s.

Reply opens Talk under the agent's name. A message that reaches the agent shows the agent's page.
One that does not brings the card back with the daemon's words on its line, or `Not sent. Try again.`; 10 s of
silence gives `Again`, and Talk's own notice (`Can't talk right now`, `Still sending the last message`) stands on that
line for 3 s. Clarify asks the agent again in its own app: `Sending`, then the agent's page, or the daemon's words (or
`Not sent. Try again.`) on the card's line, and `No answer. Check your computer.` after 80 s.

A card that arrives while the bar is in use (a finger on it, the 2 s after a touch, or Talk) shows a 5 s toast
instead: the pet, the name, the `Needs you` chip and the question's first line. A tap on the toast opens the card,
which otherwise takes the glass once the bar is free; a swipe that starts on the toast moves nothing under it, as on
the Pro. While questions wait, the Overview and No agents yet show the bell with their count at the foot of the app
column; a tap on the bell opens the newest waiting card. A tap on an Overview cell that
needs you opens its card, with nothing sent to the computer; any other cell opens the agent's page as in M2. A card
that rings chimes, at most once per 30 s and never with Sound off; a finished turn gets no chime and no toast. The
chime is the Pro's, through the ES8311's DAC at volume 60, a first value to tune on the board. The mic and the chime
take turns, and a recording stops a chime within 20 ms. The speaker amplifier (GPIO53) is held off from boot and
enabled only while a chime plays.

M3 leaves out choices (tap to answer), the `Needs you · N` band, Allow and Deny on the bar, the card's edge light, the
speaker beyond the chime, OTA and the factory image (M5), the automatic microphone, held questions, screen sleep,
Wi-Fi and Ethernet.

The Max follows the computer's focus (#5959), as the Pro does: a pane focused in Tim opens its agent's page, from the
Overview or another page, and sends nothing back. It waits for the person: with a finger on the glass, or within 4 s of
a touch, the focus is dropped, and a card, Talk or the update keeps the glass. An agent outside a tab picked on the Max
drops the pick, so the computer's focus wins. A focus on an agent the Max does not hold yet opens its page when the
list brings it, within 5 s.

M4 adds Apps and the Done page's own frame. A tap on the app column, on the Overview or on No agents yet, opens
Apps: the card of Tim (the Desktop app) first, then the other apps in the daemon's order, an app with no agents left out, six
cards to a page, and a sideways swipe turns the page. Each card shows the app's 104 px icon (Terminal, the daemon's
`terminal`, a drawn `>_` tile), its name and its agent count, centred over `Shown` on the app the Overview shows. A tap on a card brings that app forward on the computer and shows
the Overview's first page, which the app's agents then fill. Back returns to the Overview as it was; a link drop, an
agent's page or a Needs you card taking the glass closes Apps too. On the agent page, Back is the pet's strip. A done
agent's page reads `now` at the end of the name's row for the first minute and then `<age> ago`, and its recap
in a box of five rows, as a resting or failed agent's page does; a longer recap scrolls a row at a time with a vertical
drag on the box, and a tap still opens Talk. A turn that asked to be told files a bell entry: it counts on the
bell, with no toast and no chime, and is read
at once when its page is on the glass. With no question waiting, a tap on the bell opens the newest such entry's page,
its recap, and the count drops.

The redesign's part C (#5922): Apps' cards have no dots, `N agents` says it. Not connected shows Tim's framed icon (the
Desktop app's) where the Harness mark was. The Overview's column sits 24 px higher, and under its count says `N working`
after a lavender dot, counted on the Max over the agents it lists (none working, no line). Picking Tim on Apps does
what any pick does, then, with two or more tabs in the window, shows Choose a tab: `Tabs`, Apps' `<` back to Apps, and
a card per tab, six to a page and swiped as Apps', with its name, its agent count (the tab's members, or the daemon's
count when a frame too big for the cable left them out), its working line, and `Shown` on the tab the Overview lists
(before any pick, the window's). With one tab the Overview lists it at once; with no window it is as before. A tab
picked lists its agents on the Max alone, nothing sent to the computer, its name in Tim's place under Tim's icon, its
count and working line over them; a tap on that column opens the picker again (Apps with one tab). The agent page, its
order and swipes, the bell and Needs you walk that list. The pick follows the tab by id: renamed, it stays; gone from a
later frame, the Overview lists the daemon's agents again; another app's pick or a link drop drops it, and while the
computer shows another app the Overview is that app's. A tab's member the daemon's list does not hold joins the model
from the library sweep (no other library row adds an agent), so the picked tab lists it once a page has named it.

M5 adds the update over the cable, with the Pro's `fw_update.c`. An offer is taken only behind the voice gate: while
Talk or a Reply is open it is declined, and the daemon offers it again at the next hello. While the image is written,
voice is held off (a start says `Updating`), no Needs you card takes the glass and no chime rings. The update screen
shows `Updating to <version>`, `Writing the new firmware · keep the cable in` (`Checking the new firmware · keep the
cable in` at 100) and the percent, then `Restarting into <version>` and `Almost there`. A finger already on the glass
when the screen comes up reaches nothing. A failed update puts the screen under it back and, while linked, shows
`Update failed · trying again later` for 3 s. After a confirmed update, the first linked screen shows `Updated to
<version>` once, for 3 s. The hello offers updates (`CABLE_HELLO_OTA=1` in `main/CMakeLists.txt`, `ota: "v1"`): the
daemon offers a Max the `harness-max` manifest key, and nothing while that key is absent. The Pro's upload and factory
image scripts serve the Max with `--board max`.

The daemon's `toast` (#5364), the line it says to every device (`Queued for <name>.`, `Sent to <name>.`), shows for
3 s in the same pill as the update's notices, over any linked screen. It never interrupts: while a Needs you card or
Talk is up it waits, the newest one only, and shows once they close; one that waited over 10 s is dropped, and one
already in the pill ends when a card or Talk comes up. It is not Talk's notice, so it counts as no voice failure. The
pill stops at the glass's right edge: a longer line (a name the font cannot draw is `[U+XXXX]` a character) is cut with
`...`.

## Layout

- `main/app/max_app.c`: the cable's callbacks, the render and touch tasks, brightness, Talk's and Reply's voice calls,
  the Clarify and `needs.text` sends, the chime and the log lines.
- `main/app/max_feed.c`: the cable's callbacks into the Pod model, the order by need, the pages, the library sweep,
  the agent page (its frozen order, the swipe's steps, Back, who can talk and the recap's scroll), Apps over the Pro's
  `pod_apps.c` (open, pages, pick, Back), Tim's tabs (the swarms frame kept and built into the Pod model's tabs, the
  picker and the pick), and the Needs you card over the Pro's `pod_card.c`: the take, the toast, the
  bell and its done entries, the chime's coalescing, Reply and Clarify.
- `main/app/max_talk.c`: Talk's rules: start, a card's Reply, the mic opening, silence, send, cancel, the reply and
  orphans.
- `main/app/max_view.c`: Not connected, No agents yet, the Overview, the agent page (with a settled page's age and recap
  box), Apps, the tab picker, Talk, the card, the toast and the bell, and where each tap zone was drawn.
- `main/app/max_gesture.c`: one finger to a tap, a swipe or a drag.
- `main/app/max_beat.c`: the heartbeat's 10 s window and its `alive` line.
- `main/app/max_app_icons.c`, `max_fonts.h`: the 104 px and 44 px app icons (committed), the Desktop app's (Tim's)
  among them at both sizes (#5353, #5407), with v5's `>_` tile
  for the daemon's `terminal` at both sizes, drawn by the Pro's `scripts/gen_app_icons.py --max` in Inter Bold, and
  the Max's faces (baked at build).
- `main/audio/max_audio.c`: the ES8311's ADC and DAC behind the Pro's `audio_capture.h`, the chip lock and the
  amplifier; `max_beep.c`: the chime's pure PCM loop over the Pro's `beep_tone.c`.
- `main/board/`: pins, the coprocessor and amplifier holds, the board lines, and the I2C bus.
- `main/display/`: the turn maths, the OTA7290B panel, the GT9271 touch, the PPA turn and the Pro's `pro_display.h`
  for the Max.
- `main/app_main.c`: hold, describe, settings, I2C, display, the recorder, the chime, the app, the cable, and the update
  confirm.
- `bootloader_components/wdt_pc`: the Pro's `wdt_pc` bootloader hook, compiled where it is: after a watchdog reset it
  keeps each core's last PC for the next boot's crash record. The Pro's `c5_hold` stays out.
- `test/`: host tests and the 1920 x 480 goldens.

The Pro's cable, compositor, Pod model, pets, Needs you card (`pod_card.c`), app list (`pod_apps.c`), settings and
update (`fw_update.c`), and its voice (`pro_voice.c`, `pro_recorder.c`, `voice_buffer.c`), are compiled where they
are, unchanged (`main/CMakeLists.txt`). `max_feed.c` holds the update's gate, screen and the notice (the update's and the
daemon's toasts); `max_view.c` draws them;
`max_app.c` forwards `fw_update.c`'s hooks to the feed.

## Host tests

From this folder, with `cc` and `python3` (Pillow, for the Pro's font baker):

```
bash test/run.sh
bash test/golden.sh --check
```

`run.sh` prints eleven `checks passed` lines, `test_fw_update: ok` and two Python `OK`s. Two of them are Talk's:
`test_max_talk` checks its rules alone, and `test_max_talk_voice` replays them, and the update's gate, over the Pro's
real `pro_voice.c`, with the recorder, the cable and the clock as host fakes. `test_max_feed` runs the Needs you card,
the toast, the bell and its done entries, the chime's coalescing, Reply and Clarify, the update's hold, screen and
notices, the daemon's toasts, Apps, Tim's tabs and the recap's scroll, as `max_app.c` drives them. `test_max_view` also measures
every line the daemon toasts (the Pro's `test/toast_lines.txt`, which the CLI's test writes) in the notice's pill. `test_fw_update` is the Pro's update test built with
the Max's flags; its rows include the Max refusing a Pro image and the Pro a Max one. `golden.sh --check` prints
`golden: 51 screens match`, among them unlinked, empty, page1 and page2 (the Overview), page-working,
page-working-start, page-done, page-needs, page-failed and page-resting (the agent page), recap and recap-scrolled (a done agent's recap), recap-resting (a resting one's), talk-listening and talk-sending, card, card-reply-alone,
card-answer-in, card-kn, card-sending, card-again, card-not-sent, card-reply-talk and card-viet (the card),
card-menu, card-menu-picked, card-menu-sending, card-menu-upgrade and card-menu-closed (Claude Code's usage-limit
menu, #5326), toast, bell-2 and bell-12, overview-1, overview-3, overview-7, overview-ghostty, overview-99 and
overview-long-name,
update-0, update-42, update-restarting and update-failed (the update), apps, apps-page2 and apps-none (Apps),
overview-bell-done (the bell counting a done entry), notice-queued (the daemon's toast in the pill),
overview-working (the column's `3 working`), and tabs, tabs-page2 and overview-tab (Choose a tab, its second page, and
a picked tab's Overview). `--record` rewrites `test/golden.txt`.

## Build and flash

Only the PM builds and flashes. ESP-IDF 5.5.4:

```
. ~/esp/esp-idf-5.5.4/export.sh
idf.py -B build -DPROJECT_VER=0.0.99-dev build
python3 -I ../../harness-pro/firmware/scripts/usb_neighbours.py --port <USB-Serial-JTAG port> &&
    idf.py -B build -p <USB-Serial-JTAG port> flash monitor
```

Flash with one board per USB hub: another Harness board on the same hub drops the write mid-flash (#5086). The check
above names any Pro, Max or round dial sharing the port's hub and exits 1, so the flash does not start; unplug it first.

The console (boot log, panic, heartbeat) is on the USB-Serial-JTAG, the port the cable speaks on, as on the Pro: plain
text while no daemon listens, framed during a session. The image must fit `ota_0` (0x7E0000).

## Release over the cable

The PM releases, uploads and flashes, each time on Diego's go. Needs ESP-IDF 5.5.4 at `~/esp/esp-idf-5.5.4` and an
authenticated `gcloud`. The hello offers updates (`CABLE_HELLO_OTA=1` in `main/CMakeLists.txt`), and the script holds
to it: `--dry-run` and the upload refuse while that file does not define `CABLE_HELLO_OTA=1`, as a Max running an image
whose hello carries no `ota` is never offered a later one and needs a USB reflash. From the repository root:

1. Preview: `make upload-max ARGS=--dry-run`, from a clean tree. It reads the `harness-max` key of the shared manifest
   (`harness/esp32/ota/metadata.json`), picks one patch above the higher of it and the highest image in
   `harness/esp32-max/bin/` (`0.1.0` the first time, when there is neither), builds
   into this folder's `build-release/` with a throwaway sdkconfig, checks the image, prints the gcloud commands, and
   records the build for the publish, as the Pro's runbook says (#5524).
2. Publish: `make upload-max`, from a clean tree. It rebuilds and refuses unless that is the dry run's build, as the
   Pro's runbook says. It uploads `harness/esp32-max/bin/X.Y.Z.bin` (never over a published .bin), then
   merges only `data["harness-max"]` = `{version,url,sha256,size}` into the manifest; the Pro's and the round dial's
   keys are untouched. It aborts if the manifest cannot be read, is not an object, or any other key would change, and
   uploads with a generation precondition (a concurrent publish aborts). An existing .bin with the same size and
   sha256 is accepted; different bytes abort. After an abort that leaves the
   image uploaded, re-run with `make upload-max ARGS=--no-build`: it publishes `build-release/`'s image as it is, once
   it is the next version. Build nothing in between: a plain `--dry-run` rebuilds `build-release/` as the version above
   the uploaded image, which then stays in `bin/` unpublished. Preview the re-run with `ARGS="--dry-run --no-build"`.
3. Vet any image by hand: `make upload-max ARGS="--check-only BIN"`.
4. A bad release, first of all (#5361): `make upload-max ARGS="--repoint X.Y.Z"` (preview with `--dry-run` added) points
   the `harness-max` entry back at an image this board published earlier, checked and read back, as the Pro's runbook
   says. Boards already on the bad version stay on it; the entry adds it to its `withdrawn` list, which releases keep,
   and no release, built or `--no-build`, and no later repoint takes it again.

An image is refused unless it is chip esp32p4, minimum revision v3.0, project `harness_max`, and a plain `X.Y.Z`
version, so a Pro image never publishes as the Max's, nor the reverse. Test:
`bash devices/harness-pro/firmware/test/test_upload_checks.sh`.

The daemon offers the published version only to a Max running a plain `X.Y.Z` strictly older. The local build
(`0.0.99-dev`) and the CI build (`0.0.99-ci`) are never offered; a Max flashed with a plain `X.Y.Z` below the published
one is, and the update overwrites it. A new image is confirmed late: after 60 s up with a cable session that has stayed
up 30 s, or after 180 s up with no cable. A reset before then rolls back to the previous image (the daemon does not
offer a written version again). The Max's chime stays silent while a new image is unconfirmed, as the Pro's (#4851).

## Factory image

After a release build (`make upload-max` builds into `build-release/`), from `devices/harness-max/firmware`:

```sh
python3 -I ../../harness-pro/firmware/scripts/factory_image.py --board max build-release
```

It writes `build-release/harness-max-<version>-factory.bin`, one file for 0x0 (the bootloader at 0x2000, the
partition table at 0x8000, `ota_data_initial` at 0xF000 and the app at 0x20000), and prints its size, sha256 and
version. It refuses a Pro build or app. It builds, flashes and uploads nothing. The factory writes it on an erased
chip:

```sh
esptool --chip esp32p4 erase-flash
esptool --chip esp32p4 write-flash 0x0 harness-max-<version>-factory.bin
```

The version is the one published to the `harness-max` OTA key. Test:
`python3 -I devices/harness-pro/firmware/test/test_factory_image.py`.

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
max: alive up=<s> frames=<n> screen=<name>[,<name>…] raster_max_us=<us> frame_max_us=<us> heap=<KB> heap_min=<KB> psram=<KB> psram_min=<KB> touch=<0x5D|0x14|none> session=<0|1> seq_gaps=<n> corrupt=<n> discarded=<n> isr_rx=<n> ring_drop=<n> talk=<n> sent=<n> cancel=<n> silent=<n> vfail=<n> ppa=<0|1> ppa_cpu=<n> link_dropped_logs=<n> [die=<°C>]
max: sends touch_send_max_us=<us> render_send_max_us=<us> voice_send_max_us=<us> tx_send_max_us=<us>
max: reads touch_reads=<n> touch_read_timeouts=<n> touch_read_max_ms=<ms>
touch: i2c stuck, <error>, 8 failed reads
touch: i2c back, <n> failed reads over <ms> ms
display: PPA turn <w>x<h> at <x>,<y> landed after <ms> ms: the CPU turns from now on
display: PPA turn <w>x<h> at <x>,<y> not landed in <ms> ms: the CPU turns from now on
max: open sent
max: open not sent (link busy)
max: swipe sent
max: swipe not sent (link busy)
max: stack touch=<B> render=<B>
max: page <p>/<n>
max: apps page <p>/<n>
max: tabs page <p>/<n>
max: app pick sent
max: app pick not sent (link busy)
max_audio: mic stream open (16000 Hz mono)
max_audio: beep stack_free=<B>
max_audio: spk open failed
max_audio: spk write failed
pro_rec: voice_ms=<ms> produced=<B> delivered=<B> ring_peak=<B> read_max_us=<us> send_max_us=<us> rx_overruns=<n> aborted=<0|1> heard=<0|1> stack_rx=<B> stack_tx=<B>
pro_rec: DMA dropped samples; discarding this utterance
fw: offer declined: <why>
fw: accepting <version> (<size> B) into <ota_0|ota_1>
max: update ui begin <running> -> <version>
max: update ui pct <pct>
max: update ui restarting
fw: update <version> written and verified: rebooting
fw: update failed: <why>
fw: update abandoned: <why>
max: update ui failed
fw: image confirmed (<version>): rollback cancelled
max: update confirmed
max: no first frame in 10 s: this image is not confirmed
fw: no first frame: rolling back
```

- `alive` comes every 10 s. `session` is 1 while a daemon is connected; `seq_gaps`, `corrupt`, `discarded`, `isr_rx`
  and `ring_drop` are the cable's counts, `link_dropped_logs` the log lines a busy port dropped, from boot. The frame
  maxima restart with each line.
- `screen` names the screens on the glass in the line's window (#5906): first the one on when it began, then each other
  one painted, in the order first painted, each once. A Needs you card or a done agent's recap shows here even if
  it was up for less than 10 s. The names are fixed words: `unlinked` (Not connected), `empty` (No agents yet), `home` (the
  Overview), `agent`, `recap` (a done agent's page; a resting or failed one's is `agent`), `talk`,
  `need` (a Needs you card), `update`,
  `apps` and `tabs` (Choose a tab); `none` before the first frame.
- `sends` follows each `alive`, on its own line so neither passes the cable's 511-byte cut of a log line.
  `*_send_max_us` is the longest send call since the last line on the touch, render and voice tasks and the cable's
  own sender (`tx`, one frame's write). Touch and render only queue, so theirs stay near 0; up to 200 ms is a full
  queue (the action then says "Not sent").
- The five talk numbers count from boot, a card's Replies with the talks: `talk` talks started, `sent`, `cancel` (the ✕,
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
- `page <p>/<n>` follows a swipe that moved the Overview's page; `apps page <p>/<n>` one that moved Apps' page, and
  `tabs page <p>/<n>` one that moved Choose a tab's.
- `app pick sent` or `app pick not sent (link busy)` follows a tap on an Apps card. No app id is logged. A tab's pick
  sends nothing and logs nothing.
- `mic stream open` comes as each talk opens the mic.
- The `pro_rec` line comes once per clip, as it ends. `rx_overruns` counts I2S overruns in that clip; `heard` is 1 when
  a voice was heard.
- `DMA dropped samples` is an error: the clip is lost, and it counts as a `vfail`.
- `offer declined: busy` is a warning: Talk or a Reply was open, and the daemon offers again at the next hello. Any
  other reason (`bad version`, `bad sha256`, `bad size`, `no update slot`, `image does not fit`) is a wrong offer.
- `accepting` starts a write: `update ui begin` shows the update screen (the running version is logged, never drawn),
  and `update ui pct` follows as the percent moves. `written and verified: rebooting`, then `update ui restarting`,
  ends a good write.
- `update failed` is an error: the image is dropped, the running one is untouched and the daemon is told why.
  `update abandoned` is the link lost mid-write, with nothing sent. Either way `update ui failed` follows: the screen
  under it comes back, and the failure notice shows while linked.
- `image confirmed` and `update confirmed` come once, on the first boot of a new image, after 60 s up with a cable
  session that has stayed up 30 s, or after 180 s up with no cable. `update confirmed` is the cue for `Updated to
  <version>`.
- `no first frame in 10 s` and `no first frame: rolling back` are errors: a new image that never drew goes back to
  the previous one at once.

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
  or second `rst:` over the whole bench. Tim's icon and Not connected, centred.
- Hello, from the daemon log: `board max`, and no `not offering firmware` line (the hello says `ota: "v1"`).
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
- Next agent: a left swipe shows the next agent and logs `max: swipe sent`, a right swipe the previous one, from anywhere
  right of the pet's strip, the right edge too; the order wraps.
- Back: a tap anywhere on the pet's strip (x 0..240) shows the Overview on the page holding that agent;
  an agent closed on the computer takes its page back by itself.
- Talk: `Listening`, the clock and the wave moving with the voice; the ✕ cancels and nothing reaches the agent. Each
  session whose mic was open 100 ms or more then logs one `max: talk levels n=<samples> min=<e> med=<e> max=<e>`, the mic's envelope
  (peak to peak of 16-bit PCM): a quiet room, speech and loud speech give the numbers that tune the wave's scale. A
  second line, `max: talk series <hex>`, gives up to its first 100 samples' wave levels (0-f), the 10 s the silence rule
  judges.
- Silence: 10 s of silence closes the mic with no words on the glass; the next `alive` shows `silent=1`.
- Ten talks, then the ✕: `talk=10`, `cancel=` as counted and `vfail=0`; the first and last `isr_rx` and `ring_drop`, with
  no growth; `rx_overruns=0` on every clip and no `DMA dropped samples`; no brown-out reset.
- Unplug in the middle of a talk: Not connected, and nothing reaches the agent. Replugged, the Overview.
- The stack line after the first talk: `stack touch=` and `render=`.
- The mic gain: `MAX_MIC_GAIN_DB` (42 dB since 2026-12-22, #5912: at 36 speech sat under the recorder's gate
  and the daemon's, so an empty transcript was never tried again), with its date.
- The `alive` heap and PSRAM lows.

The spoken message is checked later, on Diego's daily daemon, once M1 and M2 are in one CLI release and with his OK
then: a few words reach a test agent and the next `alive` shows `sent=1`, and a swipe onto another app's agent leaves
that app where it is on the Mac. Until then the words' path is covered by `test_max_talk_voice`.

## Bench M4

Not run yet. Each item: not measured yet. The PM runs it with Diego on his board at the final firmware head, with a dev
daemon and test agents, never Diego's daily daemon.

- Build: size and % of `ota_0`.
- Apps: a tap on the app column opens Apps with Tim's card first; a pick logs `max: app pick sent`, the app comes
  forward on the Mac, and the Overview shows its agents; with more than 6 apps, a swipe turns the page and logs
  `max: apps page 2/<n>`; Back returns to the Overview.
- Recap: a done agent's page shows `Done · now`, then `Done · 1m ago`; Back is the pet's strip; a long recap scrolls
  with a vertical drag, on a resting or failed agent's page too; a tap on the page still opens Talk.
- Tier: a turn that asked to be told adds 1 to the bell, with no toast and no chime; a bell tap opens its page, and the
  count drops.
