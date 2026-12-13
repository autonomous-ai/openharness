# Harness Pro: the Inbox mode (#4962)

Status: approved by the leader, 2026-12-09 08:50Z, with the Measures section added (#4962 comment from Diego-lead).
Builder03; carried on by Builder06 (09:00Z), who checked every pixel number and the copy against v7 (below).

## Goal

A second mode for the Harness Pro, **Inbox**, picked per device in the Harness Device menu-bar app. In the Inbox mode
the Pro is about one thing: the agents that need the person (Needs you). The person sees at once which agents wait and
where, answers with Reply or Clarify, and can still reach any agent by voice to give it a task. There is no recap, no
Working faces and no pet room. Today's interface stays as it is and is called **Pets**; it remains the default.

Source of truth for the pixels: the approved mockup v7 (`devices/harness-pro/mockup/inbox-mode/index.html`, gitignored,
on the Mac Studio), with the full-size card. Every number below was checked against v7 on 2026-12-09; where the
approved draft differed from v7 (StandBy's lines, the Recents row's second line, the Orbit and Ripple lines, the band's
tap), the text now follows v7.

## Decisions (who decided, where)

| # | Decision | By |
|---|---|---|
| D1 | Every Inbox mode screen is pure black (`#000`, `PH_AGENT_BG`). No warm ground anywhere. | Diego (#4962, 07:58) |
| D2 | An Inbox page is v5's header row above today's Needs you card body and buttons. The card's light letter is **always full size**, from under the header row down to the k/N line, whatever the question's length. A short question sits at its top; a long one scrolls inside it. | Diego (08:07, 08:17) |
| D3 | Nothing waits: the empty screen picks StandBy, Ripple or Orbit **at random** each time it shows, and keeps it while it shows. | Diego (07:52) |
| D4 | Swipe up from the bottom opens Talk; swipe down from the top comes back to the Inbox. Same zones and distances as the Pets mode. | Diego (06:41) |
| D5 | Talk: **Recents** (B: plain rows with a small 64 px pet), then **Apps**. Harness goes app → **Tabs** → agents; every other app goes app → agents. The listening screen is the Pets mode's. | Diego (06:29, 08:07) |
| D6 | Approved copy: Talk, Recents, Working, Done, All clear, the date line, "N working · N done". Any other visible copy goes to the leader for Diego. | Diego (08:07) |
| D7 | Recents order: any prompt from the person counts (typed in the agent's terminal or Harness tab, or spoken through a dial). Kept in the devices process from what the core already offers, nothing stored, no core change. | Leader (#4962 comment 7545524771) |
| D8 | Time of day: the daemon sends the computer's local time at the hello and every 10 minutes; the Pro runs the clock between and formats in English. StandBy is not picked before the first time arrives. | Leader |
| D9 | "Working since" is dropped (it served the dropped option 6 · Now). | Leader |
| D10 | The setting is `screen: "pets" \| "inbox"`, kept in the Pro's NVS and reported in its settings. The menu item shows only while the attached device reports it. `uiSkin` stays untouched. | Leader; the menu copy below |
| D11 | A mode switch during an open voice waits until that voice ends; at most one switch is pending (a later one replaces it). | PM (#4962 comment 7545532936) |
| D12 | Notices are not reachable in the Inbox mode. | PM |
| D13 | Pro only. The Harness Max and the round dial are unchanged; the shared `pod/` code keeps the Max building and its goldens unchanged. | Leader (08:25) |
| D14 | Recents counts a Harness agent only when a dial or the Pro spoke to it (the devices process cannot tell who started a Harness agent's turn; only the core knows, and no core change is made); the library's last activity fills the rest. | Leader (#4962 comment 7546611420) |
| D15 | The header's app: the daemon adds `app` to the Needs you items for the Pro; the Pro shows the app's icon and name and leaves `where` out when it repeats the app's name; with no app known, the line is "place · age" with no icon. | Leader (#4962 comment 7546611420) |
| D16 | Faces: StandBy keeps `ph_num_230` with ":" added; new cut faces only: a Regular digits-only face for Orbit's count, Bold 36 for list titles, SemiBold 30 for the date (cut to its characters); names and "All clear" use the existing SemiBold faces; all within the 900 KB cap. | Leader (#4962 comment 7546611420) |
| D17 | Recents after a daemon restart: agents in the log first, newest first, then the rest by last activity, up to 5 (D31). | Leader (#4962 comment 7546611420) |
| D18 | The sent check shows 900 ms after a Reply and after a Talk send; a Reply then goes to the next page or the empty screen, a Talk send back to the Inbox (not the list it began in). | Leader (#4962 comment 7546611420) |
| D19 | A mode switch redraws at once, with no fade (the Pro has no screen fade to reuse). | Leader (#4962 comment 7546611420) |
| D20 | The clock: 24-hour "09:05", 12-hour "9:05", no AM/PM. | Leader (#4962 comment 7546611420) |
| D21 | The window-focus swap that can send a Talk pick to a Harness window's focused agent is turned off while the Pro reports Inbox; the same cause in the Pets mode is fixed there too, or the plan says why Pets is safe. | Leader (#4962 comment 7546611420) |
| D22 | (a) No finished-turn toast in the Inbox mode (its tap opens Notices); the chime still sounds. (b) An offline member in a tab's agents list: name dimmed, no status line, a tap does nothing; no new words. (c) With no computer or daemon connected, never "All clear": the empty screen shows today's Pets hint line in its place, no new words; once a daemon connects, the Inbox shows its real state. | PM (#4962 comment 7546618849) |
| D23 | Link down on the empty screen (the PM's rule of D22c: never show what may be untrue): StandBy keeps the time and the date, which the Pro keeps itself, and its "N working" line gives way to today's Pets hint line until the link is back. Ripple and Orbit go the same way: Ripple's "All clear", and Orbit's dots, count, "working" and "All clear", give way to the hint line; their rings stay. | Leader (#4962 comment 7546875986) |
| D24 | At 0 working, StandBy shows only the time and the date: no equaliser, no line, no new words (an empty list shows nothing; a moving equaliser never suggests work that is not there). The first working agent brings the line and the equaliser back. | PM (#4962, 10:20Z) |
| D25 | Harness's own app icon (`desktop/assets/app_icon.png`, as `.github/assets/apps/harness.png`) is baked at the Inbox mode's sizes only (60, 44, 26 and 24 px, about 20 KB) for the Harness row in Apps and the Tabs title; the Pets 72 px set is unchanged. Icon budget after it: about 5 KB left under the 600 KB limit. | Leader (#4962, 11:39Z) |
| D26 | Ripple while unlinked draws its rings and core with no ✓ (the ✓ says "All clear" in a picture; D22c/D23). | Leader, Diego's word for tonight (#4962, 14:11Z) |
| D27 | One orange: the Inbox mode uses the Pro's existing Needs you orange `#FF7A2F` (the band's) for its dots, "Needs you" text and the header rim, so they match the band. | Leader, Diego's word for tonight (#4962, 14:11Z) |
| D28 | Orbit at 0 working draws its rings and "All clear" only: no count, no "working" (as D24). | Leader, Diego's word for tonight (#4962, 14:11Z) |
| D29 | An offline agent in Recents: name dimmed, no status line, a tap does nothing (as D22b). | Leader, Diego's word for tonight (#4962, 14:11Z) |
| D30 | Unlinked, a swipe up on the empty screen does nothing (as on Pets' Home unlinked). | Leader, Diego's word for tonight (#4962, 14:11Z) |
| D31 | Recents shows at most 5 agents, newest first: the daemon's `recents` frame carries at most 5 items. The Pro's receive bound stays 10 (`POD_TALKED_MAX`), with no firmware change. | Diego, 2026-12-10 (#5088) |

**Menu copy (leader, 2026-12-09 08:57Z, on the recommendation; Diego's later word wins):** **Screen ▸ Pets / Inbox**
in the Harness Device menu, plus the `docs/naming-system.md` entry "**Inbox** (Harness Pro mode): the Pro shows only the
agents that need you, one page each; **Pets** is its other mode." The entry ships with part (c), or whichever part first
ships the visible words.

## What the person sees

### The Inbox pages (something waits)

One page per Needs you row, in the order the daemon sends (`needs` frame), swiped sideways (the Pets mode's sideways
swipe: 60 px, or a flick). Each page:

- **Header row** (v5): the agent's pet in a 72 px circle at x 28, y 20 with a 3 px orange rim (`#ff9f1c`); its name at
  x 118, y 18 (32 px, bold, clipped with an ellipsis before x 692); under it at y 60 the app's 26 px icon and
  "app · place · age" (24 px, `#8e8e93`; the row's `where` and `ageS`, formatted as today's card formats age). No ✕, no
  mic, no Talk button.
- **The card body** as `ph_need.c` draws it today, on black: the light letter (x 40, 640 wide, 34 px corners, 28 px
  padding) in `ph_rg_36` on 46 px lines, 8 lines visible, then a vertical drag scrolls it with 28 px fades; k/N centred
  at y 546..590 when there are 2 or more; the Reply (x 60) and Clarify (x 370) pills, 290 × 84, at y 604 (Reply alone
  when the row has no Clarify; "Answer in <where>" or "Tap to open" for a waiting or pane row, as today).
- **Full-size rule (D2):** the letter's height is the whole window, not `min(lines × 46, window) + 56`. Letter y 100..528
  (a 372 px text window, 8 lines); with the agent's line shown after a Clarify, the line sits at y 100..146 (26 px,
  centred) and the letter runs 146..528 (a 326 px window, 7 lines).
- **Reply:** opens the Pets listening scene (`ph_talk_scene`); a tap sends; Sending, then a check; then the next page,
  or the empty screen after the last one. "Again" after a failed voice, as today.
- **Clarify:** "Sending" on the pill, then the agent's line above the letter (as today).
- A new row arriving slides up as a new page; the page the person is on stays put (the card state machine `pod_card`
  already keeps the open row; an answered row leaves).
- Link down or Needs off: the letters grey out (`PH_LETTER_OFF`) and the pills dim, as today. Needs off with nothing
  else waiting shows the empty screen.

### Nothing waits

One of three screens, picked at random each time the empty screen begins (the last row answered or gone, entering the
mode, back from Talk with nothing waiting), kept until it ends:

- **StandBy:** the time centred in a big thin numeral (`ph_num_230`, in y 140..400; v7 draws it at 250 px as a stand-in),
  "10:42" with no AM/PM, its colon breathing (2 s); the date line under it at y 422 ("Wed 9 Dec": short weekday, day,
  short month; 30 px, `#8e8e93`); then at y 496 the equaliser and "N working" (28 px, `#d1d1d6`). Offered only once the
  Pro has the time (D8).
- **Ripple:** three grey rings (`#8e8e93`, 460 px at most, centred at y 320) drifting out from a breathing 140 px core
  with a check, 4.8 s a cycle, and "All clear" (48 px, bold) at y 556.
- **Orbit:** two faint rings (400 and 260 px, centred at y 300), one dot per working agent (16..22 px, in its engine's
  colour) circling the outer ring in 24 s, the count in the middle (96 px, thin) over "working", and "All clear" at
  y 556.

"Working" counts the agents in the device's model in that state (the ring the daemon sends, which is the
ring scope's agents). Motion runs at the existing frame pacing; each screen stays within today's per-frame budget
(`test_ph_perf.sh`).

### Talk (swipe up from the bottom)

- **Talk list:** the title "Talk" (36 px, bold, at y 24); "Recents" first: up to 5 rows (D31), newest first, in a list card
  (x 32, 656 wide, 34 px corners, rows 100 px tall), each a 64 px pet, the name (32 px), and under it "Needs you · app"
  (orange dot), "Working · app" (the equaliser) or the app alone, with the app's icon; a grey mic at the right. One tap
  opens listening for that agent. Then "Apps": the apps the daemon lists (`apps` frame), each with its 60 px icon, name,
  count, an orange dot where one waits, and ›. The list scrolls; it fades to black over its last 60 px.
- **Harness → Tabs → agents:** the header "Harness" with its icon and a ‹ (a 60 px round button at x 28), the section
  "Tabs", then the tabs from the `swarms` frame (each a 60 px tile in its engine's colours, the name, an orange dot
  where one waits, the member count, ›); then that tab's agents (from the members' metadata: name, engine, online),
  then listening.
- **An agents list** (a tab's or an app's): rows 112 px tall, each an 80 px pet, the name, and under it "Needs you",
  "Working" or "Done"; a grey mic at the right.
- **Another app → agents:** picking the app sends `app.pick` as the Pets mode does; the ring lands with that app's
  agents; the list shows them; a tap opens listening.
- **Listening:** the Pets mode's listening screen, unchanged. A tap sends; the side button or a swipe down ends it.
- **Back:** ‹ in each list's header and the side button go back one level; swipe down from the top (y < 72, 80 px)
  comes back to the Inbox from any Talk screen. While something waits, the "Needs you · N" band (250 × 44 at x 235,
  y 0) hangs from the top edge of every Talk screen as the hint (as in the Pets mode), moving the screen's content down
  20 px; a tap on it also comes back to the Inbox.

### Gestures, summary

| Where | Gesture | Result |
|---|---|---|
| Inbox page or empty screen | swipe up from y ≥ 620, 80 px, vertical | Talk list |
| Inbox page | sideways swipe | next or previous page |
| Inbox page, long letter | vertical drag inside the letter | scroll |
| Inbox page or empty screen | swipe down from y < 72 | nothing (Notices are not reachable, D12) |
| Any Talk screen | swipe down from y < 72, 80 px, or a tap on the Needs you band | back to the Inbox (or empty screen) |
| Any Talk list | side button, ‹ | back one level |
| Listening | side button | ends the voice, back to where it began |

### Switching modes

- The menu-bar app writes `screen`; the Pro stores it in NVS and reports the new value in `settings.state`.
- The switch applies at once and opens the mode's first screen (Inbox pages, or Pets Home), redrawn at once with no
  fade (D19).
- During an open voice (Talk listening or sending, a Reply), the switch is held and applied when the voice ends; a
  second switch replaces the held one (D11).
- Sound, the chime, brightness and the voice language are the same in both modes.
- After a reboot the Pro starts in its stored mode.

## Architecture

Three parts, each its own PR, so (a) and (c) can go to other builders.

### (a) Daemon, devices process (`cli/src/cable`, `cli/src/services/devices.ts`, `cli/src/devices`, `cli/src/lib/harnessDevices.ts`)

1. **`screen` setting.** `DeviceSettings.screen?: 'pets' | 'inbox'`, read by `readSettings`, patchable through
   `deviceSettingsPatchSchema` and `harness_device_settings`. A write is sent only to a device that reported `screen`
   (as `uiSkin` is gated by `skinReported`); otherwise it is refused with the existing "not on this device" path.
   `dialWatchLine` forwards `screen`; the watch stdin accepts `{"screen":"pets"|"inbox"}`; `dialSetting`'s key union
   gains `'screen'`.
2. **Clock.** A `clock` frame `{t:'clock', epochS, offsetMin, h24}` to a device whose hello declares the `clock`
   feature: on session up, every 10 minutes, and when the offset changes (DST, a time zone change). `h24` comes from
   `Intl.DateTimeFormat().resolvedOptions().hourCycle` (h23/h24 → true).
3. **Recents.** A `TalkedLog` in the devices process: agent id → the wall time of the person's last prompt. Stamped
   from:
   - the hooks' `turn-start` whose source is `person` or `dial` (`services/devices.ts` already reads this source for
     `prompted`; Clarify's own turns do not count);
   - the device's own voice sends that reached an agent (Talk and Reply);
   - not a Harness agent's typed prompt: the devices process cannot tell who started a Harness agent's turn, so such an
     agent enters the log only through the device's own voice sends (D14); no core change.
   The log holds at most 64 agents (oldest dropped) and drops an agent when it is forgotten or leaves the registry. A
   `recents` frame `{t:'recents', items:[{id, name, engine, host, state, ageS}]}` (at most 5, D31, newest first; `state`
   one of `needs`, `working`, `done`, `idle`) goes to a device that declares the `recents` feature: on session up, and
   when the top 5's order, membership or a state changes, at most once a second. Names are clipped as the ring clips
   them (`NAME_MAX`); the frame stays under the Pro's 512-token JSON guard.
4. **Voice to a recent agent.** Talk on a Recents row sends `voice.begin` with that agent's id even when it is not in
   the current ring; the daemon accepts an id that is in the registry and running, and refuses as today otherwise.
   (The plan checks today's routing; if an id outside the ring is refused, accepting it is part (a)'s.)

No core file changes (`cli/src/architecture.coreFiles.txt` lists none of these). No core spec changes.

### (b) Pro firmware (`devices/harness-pro/firmware`)

- **Mode.** `pod_mode_t { POD_MODE_PETS, POD_MODE_NEEDS }` in the model ("NEEDS" internally, since `POD_V_INBOX` already
  names Notices); stored by `config_store` (`config_load/save_screen`), reported in `msg_settings` as `screen`, set by
  `settings.set`, with the held switch of D11 in `pro_app.c` (applied where the voice ends).
- **Views.** New views for the Inbox pages, the empty screen (three scenes), the Talk list, the Tabs list and the
  agents list; listening reuses `ph_view_talk`/`ph_talk_scene`. The page reuses `ph_need.c`'s body with a header-row
  variant and the full-size letter rule (one flag into `ph_need_letter`'s height). New files in `pod/home/` with their
  own prefix, so `ph_need.c` and the Pets views change only where shared.
- **Navigation.** In the Needs mode, `pod_nav_init` opens the Inbox (or the empty screen); Talk lists push frames on
  the same nav stack; swipe up from the bottom and swipe down from the top get the Needs mode's targets in
  `pod_glue.c`; the Notices action is never reached. Pets mode behaviour is unchanged (a test replays today's gestures
  in both modes).
- **Cable.** `hello` declares `clock` and `recents`; new handlers for `clock` (keeps `epochS` + the monotonic ms it
  arrived at) and `recents` (validated as every frame, into `pod_model`); `settings.set` accepts `screen`.
- **Random pick.** From the existing random source behind a seam, so host tests fix it.
- **Fonts.** As D16, generated by `gen_fonts.py` within the 900 KB font cap. Pillow runs from a virtualenv (or
  ESP-IDF's own Python env), never the system Python; the plan names its path.
- **Max.** No change to the Max's behaviour; the shared `pod/` changes keep `devices/harness-max/firmware/test/run.sh`
  and its 19 goldens green.

### (c) Harness Device app (`device-app/`)

- `DialStatus.screen: Option<String>` from the watch line.
- The menu gains **Screen ▸ Pets / Inbox** after Notifications, shown only while the attached device reports `screen`
  and the menu is settable; its check follows the reported value; a pick sends `{"screen":"…"}` on the watch stdin.
- `menu_log` and `the_whole_menu` tests cover it.

## Design (docs/feature-design-rules.md)

Reviewed revision: this draft. Reviewer: the leader. Each line: answered / N/A because …

1. **Growth.**
   - `screen`: one NVS key per Pro; overwritten by each set; erased with NVS (factory reset). Nothing else stores it.
   - `TalkedLog`: in memory in the devices process. Create: a person's prompt or a dial's voice send. Update: a later one.
     Finish/lost: the agent forgotten or gone from the registry deletes its entry. Cap: 64, oldest dropped. Daemon
     restart: empty; Recents lists the logged agents first, then the rest by the library's last activity, up to 5 (D17, D31). Purge/recreate: an
     agent recreated under the same id starts with no entry.
   - `recents` and `clock` on the Pro: in RAM, replaced by each frame; a link loss keeps the last values; a reboot clears
     them.
2. **Concurrency.** `TalkedLog` is written only on the devices process's event loop (hook events, voice results), so
   there is no lock; the frame is computed from one read of the log and the registry. On the Pro, `recents`, `clock`
   and `screen` are written by the cable task under `pro_app`'s lock, as every model write is; the held switch is read
   and cleared under the same lock where the voice ends.
3. **Read cost.** `recents`: at most 5 items × about 120 B ≈ 0.6 KB, sent on change at most once a second, nothing
   loaded from disk. `clock`: about 60 B every 10 minutes. A removal (an agent leaving the top 5) is a new frame without
   it, so the Pro learns of it. A test asserts the frame's size and token count at `RECENTS_MAX` items with maximum-length names.
4. **Scale.** At 10× (hundreds of agents), the log stays at 64 and the frame at 5; the sort is over 64 entries. The
   metric that warns first is the frame's token count against the Pro's 512-token guard, asserted in the test above.
5. **Compatibility.**
   - Old Pro firmware: reports no `screen`, so the daemon refuses the write and the menu hides the item; it declares
     neither `clock` nor `recents`, so it gets neither frame.
   - New firmware with an old daemon: no `clock` (StandBy is never picked), no `recents` (the Recents section is
     hidden; Apps still work), `screen` still settable only through the menu once the daemon knows it; the Pro keeps
     its stored mode.
   - Readers of `DeviceSettings` (from a search): `readSettings`, `setSettings`, `harnessDevicesRequest`,
     `services/devices.ts` status, `dialWatchLine`, the desktop's `app_state.dart` (reads known keys only and ignores
     others). Each ignores or passes an unknown key. The plan lists them again from a fresh search.
   - The round dial and the Max report no `screen`: unchanged.
6. **Migration and rollback.** No migration: a Pro with no `screen` key starts in Pets. Rolled back to older firmware,
   the key is ignored and the Pro shows Pets. A rolled-back daemon stops sending `clock` and `recents`; the Pro degrades
   as in line 5. No production data is involved.
7. **Audience.** The data is the person's own agents on their own computer, sent over their USB cable to their own
   device, as the ring and Needs you already are. Copies: the Pro's RAM (cleared on reboot), and the daemon's log
   lines, which name no prompt text (the log keeps ids and times only). Nothing goes to the backend, a share or a
   notification.
8. **Identity.** Everything runs as the daemon's own user, as today's device features do. Voice to a recent agent goes
   through the same routing and refusals as today's Talk. N/A beyond that: no new account or login.
9. **Failure.**
   - Link down: the Pro keeps the last recents and clock; the pages grey out and the pills dim as today.
   - A `recents` or `clock` frame refused by the JSON guard: the Pro keeps the old values and logs it; the daemon's test
     keeps the frame under the guard.
   - The clock drifts between sends: corrected every 10 minutes.
   - A switch while a voice is open: held, applied when it ends (D11).
   - A `screen` write to a device that did not report it: refused with the existing message; the menu never offers it.
   - A voice to a recent agent that has gone: refused as today's Talk is ("not sent").
10. **Platforms.** The daemon parts run on macOS, Windows and Linux; `Intl` gives the hour cycle on all three. The
    Harness Device app is macOS today (its other platforms follow its own support); nothing here is platform-specific.

## Measures

Each new path emits a log-line measure, as `services/devices.ts`'s existing ones do. Each records outcomes and counts
only: no agent name, id or prompt text.

| Path | Where | Measure |
|---|---|---|
| Mode switch | Pro (`pro_app.c`) | `screen <pets\|inbox> applied` or `held for voice`; when a held switch is replaced, `held replaced`. |
| `recents` frame sent | daemon (`cableSession`) | item count and frame bytes. |
| `clock` frame sent | daemon (`cableSession`) | why it was sent: `session`, `tick` or `offset`. |
| Frame refused by the guard | Pro (`pro_cable.c`) | the frame type (`recents`, `clock`) and the guard's reason. |
| Voice to a Recents agent outside the ring | daemon (`cableSession`) | the outcome: sent, or refused with today's code. |
| `screen` write refused | daemon | `not reported` (older firmware). |

Host tests assert each line's shape, and that no name, id or prompt text appears in it.

## Testing

- **Firmware (host):** `test/run.sh` with new C tests for the mode, the full-size letter, the random pick (seeded), the
  clock arithmetic and date line, recents parsing and the guard; `test_pro_app.py` replays: both modes' gestures, Reply
  and Clarify on a page, the held switch during a voice, Notices unreachable; new goldens for every new screen
  (`golden.sh`), and today's goldens unchanged in the Pets mode. Max `run.sh` and goldens unchanged.
- **Firmware build:** the ESP-IDF 5.5.4 build on the Mac Studio, where IDF 5.5.4 may be installed for part (b)'s first
  build (leader, 09:00Z); image size against the partition recorded in the PR. Flashing and checks on a board stay
  Diego's, through the leader.
- **Daemon:** specs for the `screen` setting path, the `clock` frame (and DST change), `TalkedLog` (sources, cap,
  forget), the `recents` frame (order, size, token count), and voice to a recent agent. `cable/` and `services/` are not
  core files: no `cli-core` receipt unless the plan finds otherwise.
- **Device app:** `cargo test --lib` (menu and log), the fake-CLI e2e for the new item.
- **On a board (Diego, through the leader):** switch modes from the menu; answer a Reply and a Clarify from a page; a
  long question scrolls; the empty screen picks among the three; Talk to a recent agent; swipe back. Results go in the
  PR bodies, or Diego drops them.

## Out of scope

The Max and the round dial; a Pro-side mode picker; storing Recents across daemon restarts; Notices in the Inbox mode;
new sounds.

