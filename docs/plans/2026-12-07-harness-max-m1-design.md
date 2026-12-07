# Harness Max M1: hello and Overview

Milestone M1 of the approved Harness Max roadmap (`devices/harness-max/mockup/max-roadmap-v5.md` in the main checkout,
gitignored; Diego, 2026-12-07). It builds on M0 (`docs/plans/2026-12-07-harness-max-m0-design.md`): the board boots,
the glass is up through the PPA, touch works, and since bench 2 the P4's USB-Serial-JTAG (GPIO24/25) is on a USB port
the Mac sees as `303a:1001`, with the IDF console on it, as on the Pro.

## Goal

Plug the Max into a computer running the daemon: the daemon greets it as a Harness Max, and the bar shows that
computer's agents on the v5 Overview, three to a page, with their pets and states. A tap on an agent opens it on the
computer. Unplugged, it says Not connected; connected with no agents, No agents yet.

## Done when

1. **Hello.** The Max sends the Pro's hello over the USB-Serial-JTAG port with `board:"max"` and no `ota` field, and
   speaks the Pro's cable protocol (the Pro's `pro_cable.c` compiled unchanged but for two build constants), `seq` and
   `resync` included.
2. **The daemon knows a Max** (`cli/src/cable/` only, nothing in `cli/src/core`):
   - it stamps `seq` and lists `resync` in the welcome for `board:"max"`, as for the Pro;
   - the port verdicts and the fleet treat a Max as they treat a Pro (a silent Max is reset over its USB and gets the
     unanswered notice; its row says board `max`);
   - `otaKeyFor` gives `harness-max` only for `board:"max"` with `ota:"v1"`, else nothing (the real update is M5);
   - a Max is never given the round dial's move-echo guard.
3. **Desktop** names it **Harness Max**, and shows brightness only in M1 (decision F).
4. **Overview** as mockup v5 frame 1: the app column (the shown app's icon, name, agent count and a dot per agent), three
   480 x 480 cells (rail, pet, name, detail line, status chip), and the page dots on the right. The agents are the ones
   the daemon sends for the shown app (the app filter, as on the dial and the Pro), ordered by need; a sideways swipe on
   the cells moves a page.
5. **Not connected** (v5 frame "Empty: no computer on the cable") while no session is up, and **No agents yet** (v5
   frame "Empty: connected, no agents") with a session and an empty list.
6. **A tap on a cell** sends `agent.open {agentId}` with no `reason`, the tap meaning the daemon gives it for the Pro
   and the dial (a sideways swipe moves the page and sends nothing).
7. **Tests:** Max host tests for the model feed, the order, the pages, the hits and the views; 1920 x 480 goldens of
   the new screens; cli unit tests for every daemon change plus one e2e with a fake Max; a Flutter test for the Desktop
   name. The Pro's goldens, host tests and image size are unchanged (the PM builds the Pro image before and after).
8. **Bench** (PM, Diego's board, the final firmware head): the daemon log says the Max greeted with `board max`, the
   heartbeat's `seq_gaps` stays 0 over 10 minutes with agents working, the Overview shows the computer's agents, and a
   tap opens the agent on the Mac.

## Decisions (Diego's defaults, 2026-12-07, and the PM's brief)

- Q1 permissions: "Answer in <app>" only (M3). Q2 held questions: not now. Q3: 3 agents a page. Q4: keep the bell
  (M3). Q5: cable only, coprocessor held. Q6: the cable is the board's USB-Serial-JTAG port (bench 2), no CH343 in
  the daemon.
- No Pro fork: the Max compiles the Pro's cable and Pod model where they are, through small seams in the Pro tree
  that leave the Pro's object code, image size and goldens as they are (section 3).
- No `cli/src/core` change: every daemon change is in `cli/src/cable/` (the devices process).
- No IDF build, flash, serial or `harness` command by the implementers: the PM builds, flashes and reads the logs.
- New on-glass words go through the PM to Diego (section "Copy").

## Design

### 1. Daemon (`cli/src/cable/`)

From v4's `cableFleet`/`fwPush`/`dialPortVerdicts` diff (`origin/feat/harness-max-v4`), without its held-question
parts. Where the reason is the ESP32-P4 and its USB-Serial-JTAG (bytes lost host to device, a reset over the cable, a
firmware transfer), the Max is treated as the Pro; one predicate says which boards those are:

- `fwPush.ts`: `MAX_OTA_KEY = 'harness-max'`; `isP4Board(board)` is true for `pro` and `max`; `otaKeyFor` returns
  `harness-max` for `board:"max"` with `ota:"v1"`, else null.
- `cableSession.ts`: `seqOn = isP4Board(board)` (so `resync` is in the welcome and every JSON frame carries `seq`);
  `echoesCodeMoves` false for any P4 board; the offsets transfer for a P4 board with `ota:"v1"`. The comments that say
  "pro, or absent for a round dial" name max too.
- `dialPortVerdicts.ts`: `isPro` becomes `isP4` (a board that greeted as `pro` or `max`), the one kind the fleet may
  reset over its cable.
- `cableFleet.ts`: the greeting the logs are searched for matches `board pro` and `board max`, and the search returns
  the board it found (today `greetedAsPro` returns a bool and `knownPro` records every match as `pro`); that board is
  kept in the verdict and in the held entry, so a silent known P4 board takes the silent-Pro path (USB reset, then the
  unanswered notice) and its unanswered row says the board it greeted as instead of a hard-coded `pro`.
- `devices/harness-pro/docs/cable.md`: `board` is `"pro"` or `"max"`; `seq` and `resync` apply to both.
- `cli/AGENTS.md`'s devices row: where it says a Pro, say a Pro or a Max where it applies to both.

Everything else a Max needs, the daemon already keys on the hello's capabilities, not the board (`swarms:
"members-v1"`: a ring sent unsplit; `appFilter`, `appCards`, `questionTier`, `needs`), and the Max sends the Pro's.

### 2. Desktop (`desktop/`)

- `HarnessDeviceModel` gains `max('Harness Max')`; a saved `model: "max"` reads back as it.
- A device seen for the first time takes its model from its status's board: `max` gives Harness Max, `pro` Harness
  Pro (decision B), anything else Harness as today. A model someone saved is kept.
- `DialStatus` gains `isP4` (`isPro` or board `max`); the settings rows and list rows that `isPro` hides today
  (`device_settings.dart`, `devices_screen.dart:853`) key on `isP4`. `isPro` stays for the "is updating" title, which
  is M5's.
- A Max shows brightness only in M1 (decision F): sound and voice language are hidden for board `max` too.
- The device picture: a Max reports `round: false`, so `hasSquareDisplay` gives it the Pro's square picture, kept until
  M5 (decision E).
- A Flutter test clicks through: a status with board `max` appears as "Harness Max" in the list and its detail, and
  shows brightness only; a new Pro appears as "Harness Pro".

### 3. Pro seams (the Pro's `pro_cable.c` object code and image size stay the same)

An IDF image is never byte-identical between two builds (it carries the build time), so the check is: the same object
code for every Pro file a seam touches, the same Pro image size, and the Pro's goldens and host tests unchanged.

1. **The hello's board and update offer.** `pro_cable.c` takes `CABLE_BOARD` (default `"pro"`) and `CABLE_HELLO_OTA`
   (default 1) from the build, defaults set with `#ifndef` at the top of the file. The Max builds with
   `CABLE_BOARD="max"` and `CABLE_HELLO_OTA=0`, so its hello says `board:"max"` and carries no `ota`.
   `test/test_pro_hello.py` (which cuts `send_hello` out and compiles it) gains the two defaults and a Max case, red
   first: the Max's hello has `board:"max"` and no `ota`; the Pro's case is unchanged.
2. **The Max's faces.** `scripts/gen_fonts.py` bakes the Max's faces (section 5) when asked for the Max's set, into its
   own C file (`max_fonts.c`, never committed, as `pro_fonts.c`); with no flag it writes exactly what it writes today.
3. **The Max's app icons.** `scripts/gen_app_icons.py` writes a 104 px set for the Max into
   `devices/harness-max/firmware/main/app/max_app_icons.{c,h}` (committed, symbols prefixed `max_app_icon`,
   `--check`ed by the Max's `test/run.sh`); the Pro's committed `app_icons.{c,h}` and its `--check` are unchanged.

The Max implements the Pro's interfaces the cable calls, in its own files:
- `pro_app_api.h`, every callback (section 4);
- `board()` from the Pro's `board/board.h`: a `board_t` with only `name` set, `"harness-max"` (the hello's `hw`);
- `pro_voice_open()`: false (no voice until M2, which compiles the Pro's voice path and removes it);
- `pro_app_begin_update_gate()`: false, so a stray `fw.offer` is refused, and `pro_app_end_update_gate()`; the four
  `fw_update_ui_*` hooks log a line each (with no `ota` in the hello the daemon offers nothing; the Update screen is
  M5's).

`pro_settings_muted()` is the Pro's own, in `pro_cable.c`.

### 4. The Max firmware (`devices/harness-max/firmware/`)

**Build.** `main/CMakeLists.txt` adds, from the Pro tree where they are: `cable/` (`pro_cable.c`, `cable_link.c`,
`cable_frame.c`, `cable_features.c`, `cable_json_guard.c`, `cable_machines.c`, `cable_scroll.c`, `hello_pace.c`),
`pod/pod_model.c`, `pod/needs.c`, `pod/pod_pet.c`, `pod/pets.c`, `pod/pets_ask.c`, `pod/pets_codex.c`,
`pod/engine_logos.c`, `pod/pod_shared.c`, `pod/pod_time.c` (`pod/pod_draw.c` is there since M0),
`sys/config_store.c`, `sys/device_mac.c`, `sys/fw_update.c`, `sys/last_words.c`, `sys/crash_record.c`, and the Pro's
patched `esp_driver_usb_serial_jtag` component (through `EXTRA_COMPONENT_DIRS`). The Pro's default `pro_fonts.c`
stays linked beside `max_fonts.c` (the pets and `pod_shared.c` use its faces). Include dirs add `${PRO_MAIN}/sys`,
`${PRO_MAIN}/cable` and `${PRO_MAIN}/pod` (bare includes such as `cable_link.c`'s `"last_words.h"`); REQUIRES add
the Pro's `json`, `nvs_flash`, `app_update`, `esp_app_format`, `esp_partition`, `hal`, `mbedtls` and
`esp_driver_usb_serial_jtag`. The board constant is passed quoted (`CABLE_BOARD=\"max\"`). `sdkconfig.defaults` moves the console to the
USB-Serial-JTAG as the Pro's (`CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y`, no secondary), so logs are framed during a
session and plain text when nobody listens (`cable_link.h`). The `wdt_pc` and `c5_hold` bootloader hooks stay out
(the bootloader is the factory image's, M5).

**Files.**
```
main/app_main.c            hold, describe, NVS settings, I2C, display, the app, the cable, fw_confirm as the Pro
main/app/max_feed.c/.h     pure: the pro_app_api.h events into pod_model_t, the Overview list (order, pages) and
                           the page under the finger; host-tested
main/app/max_view.c/.h     pure: the three screens into an ht_scene_t and a hit list; host-tested and the golden's
main/app/max_app.c         ESP: pro_app_api.h, the lock, the render task, the touch task, the heartbeat, brightness
main/app/max_fonts.h       the Max's faces (baked by the Pro's generator, section 3)
test/                      host tests for max_feed and max_view; golden.sh renders the new screens
```
`max_m0.c`, `max_m0_scene.c` and their tests go: the dot and the backlight sweep were bring-up aids (M0 design,
section 4); the Not connected scene moves into `max_view.c` at the v5 sizes.

**The model.** One `pod_model_t` in PSRAM, fed by `max_feed.c` from the callbacks: `link`, `link_hint` (kept, not
drawn), `agents` (`pod_model_agents_begin`/`agent`/`agent_app`/`agents_end` and `pod_model_view`), `apps` and
`apps_switch`, `turn`, `turn_stats`, `summary` (`pod_model_recap`), `question`, `question_close`, `needs_on`, `needs`
and `library` (below). The callbacks for frames the Max does not draw in M1 (swarms, context, notifications, machines,
focus, needs text, clarify, voice result) take nothing from them; M2-M4 add theirs. In particular the Max ignores
`focus`: a tap's `agent.open` also moves the daemon's focus record (`cableSession.ts`, a `members-v1` open with no
reason), and the `focus` frames that follow change nothing on the Overview. `set_brightness` puts the level on the
panel (`pro_cable.c` stores it through `config_store`, 0..255); the boot reads the stored level (220 when none).

**State on connect.** An `agent` row carries no state, and a summary restored on connect sets none, so an agent
already working, done or failed when the Max plugs in would read Resting until its next turn event. As the Pro, the
Max sweeps `player.library` (its hello already says `player: "library-v1"`): on link-up and every 30 s, page after
page from offset 0 (`pro_cable_request_library`, a page of at most 6 rows), a request nobody answered in 3 s asked
again, a page that does not advance ending the sweep. Each row's status goes to an agent the list already holds
(`pod_model_library_status`); a row never adds an agent (no `pod_model_library_row`), so the Overview stays the
daemon's list.

**The Overview list.** The agents the last `agents.end` delivered (the front app's ring, or the Harness window's tab),
ordered by need, ties in the daemon's order:
1. Needs you: `pod_model_eff() == POD_ASKING` (a question, or a Needs you row that does not proceed, as the model
   decides);
2. working: `POD_WORKING`;
3. failed: `POD_IDLE` with `failed` set (the last turn ended in `turn.error`);
4. done: `POD_DONE`;
5. resting: `POD_IDLE`;
6. offline: `POD_OFFLINE`.

Three to a page; the page is kept across updates and clamped when the list shrinks. Hits carry the agent id, so a
list that reorders under a finger still opens the agent that was drawn.

**The app column's app.** The `apps` frame's `shown` row (its icon, name, count). With no `shown` (or a `shown` the
rows do not hold, or the window's tab), the Harness tile and "Harness".

**State per agent** (what the cell draws):

| State | Rail and chip colour | Chip | Detail line | Pet scene |
|---|---|---|---|---|
| Needs you | wait `#E5E510`, chip fill `#1D1D05` | Needs you | the question (`pod_model_asks`) | ASK (with its own "?" bubble) |
| Working | lavender `#C6AAEF` | `<spinner word> · M:SS` (the agent's `verb`, the elapsed by `pod_agent_secs` in the Pro's M:SS) | the activity sentence | WORK, or WORK_ALT when `work_alt` |
| Failed | fail `#FF6B6B` | `Failed · <age> ago` | the recap's first line | REST |
| Done | done `#0DBC79` | `Done · <age> ago` | the recap's first line | RELAX |
| Resting | faint `#585863` | Resting | none | REST |
| Offline | faint `#585863` | Offline | none | REST |

`<age>` is `pod_fmt_age` of the time since `act_ms` (the change out of working); its "now" gives the chip `Done` or
`Failed` alone. Copy marked new is in section "Copy".

**The screens** (v5 tokens: ground `#000`, ink `#EAEAF0`, dim `#ADA6AD`, rest `#9A9AA6`, faint `#585863`, line
`#16161C`, lavender `#C6AAEF`, done `#0DBC79`, wait `#E5E510`, fail `#FF6B6B`):
- **Not connected:** the 120 px Harness tile and "Not connected" (Inter SemiBold 52, dim), one row centred with a 40 px
  gap. No hits.
- **No agents yet:** the app column, then "No agents yet" (Inter SemiBold 48, dim) centred in x 272..1744. No bell, no
  count, no dots.
- **Overview:**
  - App column (x 0..272): the shown app's 104 px icon at (40, 104), its name (SemiBold 46, ink) at y 232, "N agents"
    (Regular 30, dim) at y 296, one 16 px dot per agent (its state colour, at most 8) at y 356; a 2 px line at x 272.
    With no app shown, the Harness tile and "Harness". No hit in M1 (Apps is M4).
  - Cells at x 280, 768, 1256, 480 x 480 each, 2 px separators: an 8 px rail in the state colour, the pet (its
    state's scene from the table, `pod_pet_draw` in a 112 px square at zoom8 16, so up to 224 px, centred on the cell
    with its feet on y 196 by `pod_pet_ink_h`; an engine with no pet draws its 72 px logo there, and one with neither
    the Pro's default mark), no "?" tile (the asking pet draws its own "?" bubble at this zoom; decision 2), the name (SemiBold 44, ink, one line, ellipsis) at y 214, the detail (Regular 30, dim,
    at most two lines, ellipsis) at y 272, and the chip (60 px pill, SemiBold 30, the state colour) centred at y 372.
    One hit per cell, 480 x 480, carrying the agent id.
  - Right column (x 1744..1920, a 2 px line at x 1744): the page dots, 18 px, 36 px apart, centred on y 240; the
    current page `#EAEAF0`, the others `#3A3A44`, a page holding an agent that needs you ringed in wait yellow; no dots
    with one page. The bell and its badge come with M3, with their tap.
- **What moves:** the pets' own frames and each working chip's clock, once a second. Nothing else (no glow, no fades).
  The render task sleeps until the next pet beat or clock second (`pod_pet_next_beat_ms`), and repaints only damage.

**Touch.** One finger, as the Pro's contract. A contact that lifts within 24 px of where it went down is a tap: on a
cell it sends `agent.open` with the cell's agent id (queued under the lock, sent after it is released, as the Pro).
A contact that starts on the cells (x 272..1744) and travels 80 px or more horizontally, more than vertically, is a
swipe: the finger moving left shows the next page, moving right the previous one, at the lift. Anything else (a
vertical drag, a swipe past the last or first page, a contact on the app or right column) does nothing.

**Heartbeat** (every 10 s, numbers only): M0's `alive` line plus the Pro's cable numbers: `seq_gaps`, `corrupt`,
`discarded`, `isr_rx`, `ring_drop`, and whether a session is up.

### 5. Faces (Max set, baked by the Pro's generator)

Inter SemiBold 52 ("Not connected" only), 48 ("No agents yet" only), 46 (app names), 44 (agent names), 30 (chips);
Inter Regular 30 (counts, details); Inter Bold 50 ("H" of the 120 px Harness tile) and 44 ("H" of the 104 px one in
the app column). Faces
that draw fixed words keep only their letters, as the Pro's `CONSOLE_CUT` does.

## Decisions of the PM on the plan (2026-12-07)

1. Desktop's setup dialog starts from the device's own model (a Max stays Harness Max when set up).
2. No "?" tile: the asking pet's own "?" bubble says it.
3. "H": Bold 50 on the 120 px tile, Bold 44 on the 104 px tile.
4. An agent that went offline before the Max was plugged in reads Resting until its next turn; Offline does not
   appear in M1. One that failed reads Failed, as on the Pro and the round dial: the library sends `failed` for a turn
   that ended in an error (#4787) and the shared model raises the failed flag on it (changed 2026-12-07, the PM's
   decision).
5. "N agents" counts the agents listed.
6. An app with no icon: its name alone in the app column.
7. An engine with no pet and no logo: the Pro's default mark.
8. Bench: a dev daemon from `main` after PR 1, with its own state, no real account, test agents; how it gets the
   Max's port beside Diego's daily daemon is in the plan's Verification (no new mechanism just for the bench).
9. The Pro's three turn helpers private to `pro_app.c` are copied into `max_feed.c` now (no change to `pro_app.c`
   while the Pro ships), with a TODO to share them once the Pro has shipped.
10. A tap the daemon refuses is recorded by the daemon's log (`cable: agent.open → failed`); `pro_cable.c` is not
    widened for it.

## Copy

In v5 word for word, so approved (decision C): "Not connected", "No agents yet", "Needs you", "Done", "Done · 2m
ago", "Editing · 3:42" (the daemon's spinner word and the clock), "Resting", "N agents", "1 agent", "Harness",
"Harness Max".

Not in v5, asked of Diego through the PM; the code uses them meanwhile:

| Where | Proposed |
|---|---|
| Chip, working before the first spinner word | `Working · 3:42` |
| Chip, failed | `Failed · 2m ago`; `Failed` under a minute |
| Chip, offline | `Offline` |

## Failures

- No session: Not connected; every agent and need is forgotten on the drop (`pro_app_link(false)`), as the Pro.
- A lost frame: `pro_cable.c` asks for a `resync` (the daemon answers, as for the Pro); the heartbeat counts it.
- An `agent.open` that cannot go out (a busy link): dropped and logged, as the Pro's.
- The daemon refuses an open: the daemon logs it (`cable: agent.open → failed`); the Max draws no toast until M3.

## Testing

- **Pro seams:** `test_pro_hello.py`'s Max case (red first); the Max's `run.sh` `--check`s its icons; the Pro's
  `run.sh` and `golden.sh --check` unchanged; the PM's Pro IDF build size before and after (same).
- **Max host:** `max_feed` (each callback into the model; the library sweep's pages, retry and end, and that a row
  adds no agent; order by need with ties; pages kept and clamped; the hit under a finger after a reorder),
  `max_view` (cell geometry, rail and chip per state, detail per state, dots and the ringed page, empty and unlinked
  screens, no hit on the app column), the touch rule (tap within 24 px, swipe from 80 px).
- **Goldens (1920 x 480, macOS):** Not connected; No agents yet; Overview page 1 (two asking, one working); Overview
  page 2 (done, failed, resting).
- **cli:** `fwPush.spec` (keys), `cableSession.spec` (a `board:"max"` hello gets `resync` and `seq`, no echo guard, no
  offer without `ota`), `dialPortVerdicts.spec` (`isP4`), `cableFleet.spec` (a silent Max is reset and its row says
  `max`); one e2e where a fake Max greets, receives seq-stamped frames and its `agent.open` reaches the host.
- **Desktop:** the Flutter test above.
- **Bench:** Done-when item 8, by the PM on the final firmware head.

## Pull requests (decision A)

Two.
1. **Daemon and Desktop** (`cli/`, `desktop/`), on its own branch from `main`: independent of M0, mergeable first.
2. **Firmware** (`devices/`), on this branch (after M0 merges, rebased on `main`): the three Pro seams first, then the
   Max's cable, model and Overview.

## Decisions of the PM on this spec (2026-12-07)

- **A. Two pull requests:** (1) daemon and Desktop, from `main`, merged first; (2) firmware, on this branch.
- **B. Desktop default model from the board, for `max` and `pro` alike:** one rule. The Pro changes too: a newly seen
  Pro shows "Harness Pro" by itself (today "Harness" until someone picks it). PR (1) says so.
- **C. Copy:** what v5 (`max-ui-v5.html`, approved by Diego) has word for word is approved. Not in it, asked of Diego
  through the PM: `Working · 3:42` (before the first spinner word), `Failed · 2m ago`, `Failed`, `Offline`. The code
  uses the proposed words meanwhile.
- **D. The right column in M1:** page dots only; the bell and its badge come with M3.
- **E. Desktop picture of a Max:** the Pro's square picture until M5 (on the roadmap's backlog).
- **F. Desktop settings of a Max in M1:** brightness only. Sound comes with the chime (M3), voice language with Talk
  (M2).

## Out of scope

The agent page and Talk (M2), Needs you cards, the bell, toasts and the chime (M3), Apps and recap (M4), OTA and the
factory image (M5), screen sleep, following the computer's focus, held questions, Wi-Fi or Ethernet.
