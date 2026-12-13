# Harness Max M1 (hello and Overview) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: devcrew phase 3 implements this plan task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** A Harness Max on a computer's cable is greeted by the daemon as a Harness Max. Desktop names it and offers
brightness alone. The bar shows that computer's agents on the v5 Overview, three to a page, each with its pet and state,
and a tap opens the agent on the computer.

**Architecture:** There are two pull requests (PM decision A).

PR 1 changes the daemon and Desktop:
- The devices process (`cli/src/cable/`) gets one predicate, `isP4Board`, for the ESP32-P4 boards (`pro`, `max`). Every
  place that keys on `board === 'pro'` for the chip's reasons uses it: `seq`, `resync`, the echo guard, offsets, port
  verdicts and the silent-board reset.
- Desktop learns the model from the board, and hides on a Max every setting but brightness.

PR 2 is the firmware:
- Three small Pro seams: the hello's two build constants, the Max's font set and the Max's icon set.
- The Max then compiles the Pro's cable, Pod model and pets where they are.
- New pure, host-tested files: `max_feed` (the callbacks into the model, the list, its order, pages and the library
  sweep), `max_view` (three screens and their hits), `max_gesture` (tap and swipe) and `max_beat` (the heartbeat line).
- `max_app.c` is the IDF-only glue: lock, tasks, the cable callbacks.

**Tech Stack:**
- TypeScript on Node with vitest, plus the cli e2e harness (`cli/e2e/harness/`).
- Flutter (Dart) for Desktop with `flutter_test`.
- C11 on ESP-IDF 5.5.4 for the ESP32-P4, with host tests in `cc` (clang) and UBSan.
- Python 3 with Pillow 12.1.1 for the Pro's generators.

**Spec:** `docs/plans/2026-12-07-harness-max-m1-design.md` (read it whole, including "Decisions of the PM on this spec"
and "Decisions of the PM on the plan"). Visual
reference: `devices/harness-max/mockup/max-ui-v5.html` in the main checkout (gitignored), frames `overview`,
`empty-cable` and `empty-agents`. Format reference: `docs/plans/2026-12-07-harness-max-m0-plan.md`.

## Global Constraints

**Paths and branches**
- `MAX/` = `devices/harness-max/firmware/`, `PRO/` = `devices/harness-pro/firmware/`, `CLI/` = `cli/`,
  `DESK/` = `desktop/`. Other paths are from the repo root.
- **PR 1** (tasks C1-C4, D1-D3): branch `feat/harness-max-m1-daemon`, created from `origin/main` `8b9b3e1430`, in its
  own worktree. Nothing in it depends on `devices/`. It merges first.
- **PR 2** (tasks P1-P3, then M1-M11): this branch, `feat/harness-max-m1`. It already sits on `origin/main`
  `8b9b3e1430` (M0 is there as #4779), so its tasks start from this branch's head, with no rebase.
- No change in `cli/src/core/`. Every daemon change is in `cli/src/cable/`.
- **Pro files no task ever touches:** `PRO/main/audio/audio_capture.c`, `PRO/main/board/axp2101.c`,
  `PRO/main/board/power_pro.c` and `beep_tone.*`. Another branch is editing them.
- **`PRO/main/cable/pro_cable.c`:** only P1 touches it, and only two places: the `#ifndef` block at the top of the file
  and `send_hello`. The other branch edits the region near `last_words_report`, which P1 leaves alone.
- The Pro's goldens, its image size, its committed `app_icons.{c,h}` and its host tests stay unchanged; the one
  exception is `test_pro_hello.py` (P1). The PM checks the image size and goldens before merge (PR 2 Verification C).

**Build settings (firmware)**
- `MAXDEFS` = `-DHT_WIDTH=1920 -DHT_HEIGHT=480 -DPRO_STRIP_LINES=12`.
- `CFLAGS` = `-std=c11 -D_DEFAULT_SOURCE -Wall -Wextra -Werror -O1 -g -fsanitize=undefined,bounds -fno-sanitize-recover=all`.
- The Pro's fonts are baked with `python3 PRO/scripts/gen_fonts.py --font PRO/fonts/LiberationSans-Regular.ttf --out <file>`.
- The Max's faces are baked with `python3 PRO/scripts/gen_fonts.py --max --out <file>` (P2).
- Code on the render task gets `-Wframe-larger-than=4096` in the host build, as M0.
- `pod_model_random` is NULL in host tests and goldens, so every turn plays the first working scene (the chef).

**On-glass copy (exact, nothing else)**
- From v5: `Not connected`, `No agents yet`, `Needs you`, `Done`, `Done · <age> ago`, `<spinner word> · <clock>`,
  `Resting`, `N agents`, `1 agent`, `Harness`.
- Proposed (decision C; pending Diego, used meanwhile): `Working · <clock>`, `Failed · <age> ago`, `Failed`, `Offline`.
- `<age>` is `pod_fmt_age`, and `<clock>` is `pod_fmt_elapsed`, the Pro's one elapsed format: M:SS under an hour.
- The chip shows `Done` or `Failed` alone when the age reads `now` or the agent has no activity clock (`!has_act`).
- An empty question shows an empty detail line. Never the Pro's `Needs your answer`.

**Colours (v5)**

| Token | Hex |
| --- | --- |
| ground | `#000000` |
| ink | `#EAEAF0` |
| dim | `#ADA6AD` |
| faint | `#585863` |
| line | `#16161C` |
| lavender | `#C6AAEF` |
| done | `#0DBC79` |
| wait | `#E5E510` |
| fail | `#FF6B6B` |
| Needs you chip fill | `#1D1D05` |
| cell separator | `#1D1E25` |
| other page dot | `#3A3A44` |
| tile fill | `#0B0B0E` |
| tile border | `#2A2A32` |

There is no "?" tile: an asking cell's "?" is the pet's own bubble (PM decision 2 on the plan).

**What implementers may run**
- Never build ESP-IDF, flash, run esptool, open a serial port, or run any `harness` command. Only the PM does these.
- No process listing (`ps`, `pgrep`, `lsof`, `top`) with any flags.
- One simple command per Bash call (no `&&`, `;` or pipes). Edit files with the editor tools only.
- cli tests:
  - Run `npx vitest run <files>` from `cli/`, never watch mode. Each command takes at most 10 minutes; use `-t` to narrow.
  - New tests in the cable specs use each file's own helpers (`settle()`, `connect()`, the fake clock).
  - `src/services/devices.spec.ts` (which bans `vi.waitFor` in favour of its `eventually()`) is not touched.
- Desktop tests: `flutter test <files>` from `desktop/`.
- Firmware: host C and Python only (`cc`, `python3`). Each task builds into one scratch directory it creates and
  writes down (`<scratch>`), and removes only that directory at the end.
- **Big suites, run only when the PM says the Mac is free:**
  - the full `MAX/test/run.sh` and `PRO/test/run.sh`;
  - both `golden.sh --check`;
  - the cli e2e file;
  - `python3 -m unittest discover -s scripts/tests -p 'test_*.py'`;
  - `python3 scripts/local-checks.py --run`.

  A task's single test command needs no slot.
- Commits: the red test first (`... (red)`), then the change that turns it green. Never push.

## File structure

**PR 1**

| File | Change |
| --- | --- |
| `CLI/src/cable/fwPush.ts` | `P4Board`, `isP4Board`, `MAX_OTA_KEY`, `otaKeyFor` for `max` |
| `CLI/src/cable/cableSession.ts` | `seqOn`, `echoesCodeMoves`, offsets and comments key on `isP4Board` |
| `CLI/src/cable/dialPortVerdicts.ts` | `isPro` becomes `isP4`, returning the board |
| `CLI/src/cable/cableFleet.ts` | the greeting search returns the board; the silent path is per P4 board; the row says its board |
| `CLI/e2e/dialMax.e2e.ts` | new: a fake Max greets, gets `resync` and `seq`, and its `agent.open` reaches the window |
| `PRO/docs/cable.md`, `cli/AGENTS.md` | docs |
| `DESK/lib/devices/devices_controller.dart` | `HarnessDeviceModel.max`; the model by name; a new device's model from its board |
| `DESK/lib/state/dial_status.dart` | `isMax`, `isP4` |
| `DESK/lib/devices/device_settings.dart`, `devices_screen.dart` | the rows key on `isP4`; Sound and Voice language hidden for a Max |
| `DESK/lib/devices/device_setup_dialog.dart` | setup starts Model at the picked device's own model (D3) |

**PR 2**

| File | Responsibility |
| --- | --- |
| `PRO/main/cable/pro_cable.c` | `CABLE_BOARD`, `CABLE_HELLO_OTA` (P1 only) |
| `PRO/scripts/gen_fonts.py` | `--max`: the Max's faces only (P2) |
| `PRO/scripts/gen_app_icons.py` | `--max`: the 104 px set into `MAX/main/app/max_app_icons.{c,h}`; unknown arguments refused (P3) |
| `MAX/main/app/max_fonts.h` | the Max's faces, declared (baked into `max_fonts.c`, never committed) |
| `MAX/main/app/max_app_icons.{c,h}` | generated and committed |
| `MAX/main/app/max_gesture.{c,h}` | pure: one finger to tap or swipe (replaces M0's dot logic) |
| `MAX/main/app/max_beat.{c,h}` | pure: the heartbeat window and line (M0's, moved, plus the cable numbers) |
| `MAX/main/app/max_feed.{c,h}` | pure: the callbacks into `pod_model_t`, the list, its order by need, pages, the screen description, the library sweep |
| `MAX/main/app/max_view.{c,h}` | pure: Not connected, No agents yet and Overview into an `ht_scene_t`, the hits, the next redraw time |
| `MAX/main/app/max_app.{c,h}` | IDF: `pro_app_api.h`, the Pro hooks the cable calls, the lock, the render and touch tasks, brightness, the heartbeat |
| `MAX/main/app_main.c`, `MAX/main/CMakeLists.txt`, `MAX/CMakeLists.txt`, `MAX/sdkconfig.defaults` | the M1 build and boot |
| `MAX/test/*` | the tests, `run.sh`, `golden.sh`, `max_render.c`, `golden.txt` |
| gone | `MAX/main/app/max_m0.{c,h}`, `max_m0_scene.{c,h}`, `MAX/test/test_max_m0.c`, `test_max_m0_scene.c` |

Three files go beyond the spec's tree:
- `max_gesture` and `max_beat` keep M0's tested touch and heartbeat logic pure now that `max_m0.c` goes.
- `max_app.h` gives `app_main.c` its two calls.

## Review Focus

1. **A second finger or a failed touch read in the middle of a gesture.** A second finger (`PRO_TOUCH_BAD`) cancels the
   contact: no tap and no swipe until every finger is up. A failed read (`PRO_TOUCH_ERROR`) is not a lift, and the
   gesture goes on. Test in M1.
2. **Text longer than its box:**
   - a 39-byte agent name, a 320-byte Vietnamese question, a 63-byte spinner word with `23h 59m`, a 23-byte app name;
   - each stays inside its box (name 432 px, detail 416 px over two lines, chip within the cell's 24 px margins, app
     name 220 px), cut with an ellipsis, never past the cell or into the next one.

   Test in M7.
3. **The worst page's run budget (`HT_RUNS` = 192):**
   - three asking Claude pets, each with the Pro's "?" bubble;
   - 8 app-column dots and 11 page dots with rings;
   - after the frame `s->count < HT_RUNS`, so no run was dropped.

   Test in M7.
4. **A drop and relink in the middle of a library sweep, and the uint32 clock wrapping:**
   - a page that arrives after a drop applies nothing and asks for nothing;
   - the next link starts again at offset 0;
   - every timer (30 s, 3 s, 1 s) holds across the wrap.

   Test in M5.
5. **A board reflashed between Pro and Max on the same USB serial:**
   - its verdict and the newest greeting in its dial logs give the board it last greeted as;
   - it is still a P4 board for the silent-board reset;
   - its told row names that board.

   Test in C3.

The reviewer reads these by hand, since no host test covers them (IDF-only `max_app.c`):
- No `pro_cable_*` call is made while holding the Max's lock. A tap's `agent.open` and a library request are taken
  under the lock and sent after it is released.
- The `cable_link` task never waits on the render task.
- A stray `fw.offer` is refused by `pro_app_begin_update_gate()` returning false.

---

# PR 1: daemon and Desktop

Branch `feat/harness-max-m1-daemon`, created from `origin/main` `8b9b3e1430`. Platforms: macOS, Linux and Windows (the devices process and Desktop run on all three;
nothing here is OS-specific).

### Task C1: `isP4Board`, the Max's OTA key

**Depends on:** none. **Effort:** medium.

**Files:**
- Modify: `CLI/src/cable/fwPush.ts`:
  - the constants after line 28;
  - `otaKeyFor` at lines 58-67;
  - the `FirmwareTransfer` `opts` comment, "(Pro and Max, ota v1)".
- Test: `CLI/src/cable/fwPush.spec.ts`

**Interfaces (produces):**
```ts
/** Harness Max's manifest entry: the Pro's chip and sources, its own panel and pins, never the Pro's image. */
export const MAX_OTA_KEY = 'harness-max'
/** The ESP32-P4 boards, by their hello's `board`. */
export type P4Board = 'pro' | 'max'
/** Where the reason is the P4 and its USB-Serial-JTAG (bytes lost host to device, a reset over the cable, a firmware
 *  transfer), a Max is treated as the Pro. */
export function isP4Board(board: string | undefined | null): board is P4Board
```
`otaKeyFor` gains one line after the Pro's:

```ts
if (board === 'max') return ota === 'v1' ? MAX_OTA_KEY : null
```

`otaKeyForBoard` is unchanged.

- [ ] **Step 1: Write the test** in `fwPush.spec.ts`:
  - `isP4Board` is true for `'pro'` and `'max'`, and false for `undefined`, `null`, `''`, `'round'` and `'Pro'`;
  - `otaKeyFor('harness-max', 'max', 'v1') === 'harness-max'`;
  - `otaKeyFor('harness-max', 'max', undefined) === null`;
  - `otaKeyFor('e2e', 'max', 'v1') === 'harness-max'` (the board decides, not `hw`);
  - `otaKeyFor('harness-max', undefined, undefined) === null`;
  - the existing Pro cases are unchanged.
- [ ] **Step 2: Run it red:** `npx vitest run src/cable/fwPush.spec.ts`. It fails: `isP4Board` and `MAX_OTA_KEY` are not
  exported. Commit `cable: test the Max's OTA key and the P4 boards (red)`.
- [ ] **Step 3: Implement** as in Interfaces.
- [ ] **Step 4: Run it green** with the same command. Commit `cable: isP4Board and the Max's OTA key`.

---

### Task C2: The session treats a Max as a P4 board, and the fake Max e2e

**Depends on:** C1 (`isP4Board`). **Effort:** high.

**Files:**
- Modify: `CLI/src/cable/cableSession.ts`:
  - `echoesCodeMoves` at line 172: `if (isP4Board(board) || fw === null) return false`. Its comment adds that the Max
    runs the Pro's `pro_cable.c`, which never sends `focus`.
  - Line 1616: `this.seqOn = isP4Board(str('board'))`.
  - Line 2487: `offsets: isP4Board(this.greetedBoard) && this.greetedOta === 'v1'`.
  - Comments at 718 and 839: "`pro` or `max`, the ESP32-P4 boards; absent for a round dial".
  - Comment at 908: "`hello.board` is a P4 board".
  - Comment at 1639: "Only a P4 board numbers its frames".
  - The `otaKeyFor` comment near 2445.
- Test: `CLI/src/cable/cableSession.spec.ts`
- Create: `CLI/e2e/dialMax.e2e.ts`

**Test first:**
- [ ] **Step 1: Unit tests** in `cableSession.spec.ts`. Add
  `const MAX_HELLO = { ...PRO_HELLO, board: 'max', hw: 'harness-max' }`, with its `ota` key deleted (the Max's hello has
  none).
  - The seq test at 5842 and the resync test at 6397 become `it.each([['a Pro', PRO_HELLO], ['a Max', MAX_HELLO]])`.
    Bodies and names are otherwise unchanged ("... to %s ...").
  - The echo table at 9606-9616 gains `['0.0.1', 'max', false]` and `['0.0.99-dev', 'max', false]`.
  - Beside the Pro's OTA tests (1305-1345):
    - `max with ota v1 is offered the harness-max entry`: `firmwareFor` is called with `('0.0.1', 'harness-max')`,
      and one `fw.offer` goes out.
    - `a max without ota is offered nothing and says so once`: `firmwareFor` is not called, and the log holds
      `cable: not offering firmware — board "max" has no image channel` once over two hellos.
    - `a max ota v1 session rewinds on fw.progress with resend and prefixes offsets`: a copy of the Pro's test at 1316
      with `board: 'max'`.
- [ ] **Step 2: The e2e**, `CLI/e2e/dialMax.e2e.ts`. Follow `deviceCompat.e2e.ts` lines 74-105; its header comment says
  what it proves.
  - Set `const MAX = { hw: 'harness-max', board: 'max', swarms: 'members-v1', recap: 'long-v1', activity: 'steps-v1',
    stats: 'turn-v1', player: 'library-v1', appFilter: 'v1', questionTier: 'v1', appCards: 'v1', needs: 'v1' }`.
    That is the Pro's hello keys, with no `ota`.
  - `FakeDial.open({ capabilities: MAX })`, then
    `IsolatedDaemon.create({ env: { CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: dial.path } })`.
  - `onTestFailed` prints the tail of the daemon log and the dial's message types.
  - The window creates one `claude` agent (the harness's fake engine) in `daemon.projectsDir`, waits for it to bind,
    and sends `app_swarms` and `app_panes` naming it.
  - The dial greets. Wait with `dial.next((m) => m.t === 'agent' && m.id === agentId, 60_000, 'the agent row')`,
    then for the `agents.end` after it (`since` = that row's index). There is no fixed sleep: `deviceCompat`'s 1 s
    sleep is there because the first list may be the empty desk, and waiting for the row reads on past it. The bind
    uses `until` from `./harness/daemon.js`, as `deviceCompat` does.
  - Assert, in order:
    - the first `welcome`'s `features` contains `'resync'`;
    - the daemon log contains `board max`;
    - each message from the first `welcome` on carries `seq` equal to its index from that welcome (0, 1, 2, ...);
    - `dial.send({ t: 'agent.open', agentId })` gives the window a `dial_open` frame whose payload names `agentId`,
      within 15 s;
    - no `fw.offer` reached the dial.
- [ ] **Step 3: Run red:**
  - `npx vitest run src/cable/cableSession.spec.ts -t "Max|max"`: the Max cases fail (no `resync`, no `seq`, an echo
    guard, no `harness-max` key).
  - When the PM says the Mac is free, run `npx vitest run --config vitest.e2e.config.ts e2e/dialMax.e2e.ts`. It fails
    on `resync`.

  Commit `cable: test a Harness Max's seq, resync, echo guard and offer; e2e with a fake Max (red)`.
- [ ] **Step 4: Implement** the lines above.
- [ ] **Step 5: Run green:**
  - `npx vitest run src/cable/cableSession.spec.ts` (whole file, under 10 min);
  - `npx vitest run src/cable/fwPush.spec.ts`;
  - `npm run typecheck`;
  - the e2e file, once, with the PM's slot.

  Commit `cable: a Harness Max gets seq, resync and offsets, never the echo guard`.

---

### Task C3: Port verdicts and the fleet know a Max

**Depends on:** C1 (`P4Board`, `isP4Board`). **Effort:** high (the only path that resets a board over USB).

**Files:**
- Modify: `CLI/src/cable/dialPortVerdicts.ts` (lines 75-79).
- Modify: `CLI/src/cable/cableFleet.ts`:
  - `Unanswered` at line 18;
  - lines 57-69 and 122;
  - the call sites at 247 and 321;
  - lines 372-424 and 470-474.
- Test: `CLI/src/cable/dialPortVerdicts.spec.ts` (lines 131-148) and `CLI/src/cable/cableFleet.spec.ts` (the silent
  block, 1148-1338).

**Interfaces:**
- `dialPortVerdicts.ts`:
  - `isPro(port): boolean` becomes
    `isP4(port: DialPort): P4Board | undefined`: "the board, when this board greeted as `pro` or `max`: the one kind
    the fleet may reset over its cable".
  - It is still the spec's `isP4`. It returns the board because the fleet keeps it, and a truthy check reads as before.
  - `markDial` is unchanged: a later greeting with another board already replaces the kept board.
- `cableFleet.ts`:
  - `P4_GREETING = /\] dial \S+ (?:back )?on fw \S+ .*\bboard (pro|max)\b/`.
  - `greetedAsP4(folder): P4Board | null` returns the board of the newest greeting: the last match in the newest
    `dial-YYYYMMDD.log`.
  - `p4InLogs: Map<string, P4Board | null>` replaces `proInLogs`.
  - `knownP4(port): P4Board | null`:
    - return the verdict's board if it has one;
    - else read the logs once per board;
    - a board found there is recorded with `markDial(port, board)`.
  - `type Unanswered = { port: DialPort; stage: ...; board: P4Board }`.
  - `silentPro(id, entry)` becomes `silentP4(id, entry, board: P4Board)`. Its log lines say `Harness Max` for `max`, else
    `Harness Pro`; otherwise they are the same lines.
  - `devices()`'s told row has `board: held.board`.
  - Line 321: `const board = why === 'silent' ? this.knownP4(port) : null; if (board) return this.silentP4(id, entry, board)`.
  - Comments that say "Harness Pro" for this path say "Harness Pro or Max".

- [ ] **Step 1: Write the tests.**
  - `dialPortVerdicts.spec.ts`: the test at 131 becomes
    `remembers which board greeted, across restarts, so only a known P4 board (Pro or Max) is ever reset`.
    - `isP4` is `undefined` for an unknown board, for a round dial (no board), and for a foreign board.
    - It is `'pro'` after `markDial(.., 'pro')` and `'max'` after `markDial(.., 'max')`.
    - A board that greeted `pro`, then greets `max`, reads `'max'`, also from a new `DialVerdicts(file)`.
    - A greeting with no board keeps the known one.
  - `cableFleet.spec.ts`, in the silent block:
    - `a silent Harness Max is reset over the cable once, watched again, then told, and its row says board max`: the
      Pro's first test with the verdict marked `max`. The told row is
      `{ attached: false, board: 'max', problem: 'Not answering — unplug and replug' }`, and the log lines say
      `Harness Max`.
    - `is known as a Max from its own dial log`: the last test of the block, with a `board max` greeting line.
    - `takes the board of its newest greeting when its logs hold both`: an older day's log says `board pro` and a newer
      day's says `board max`, so the row says `max`.
  - The Pro's tests stay as they are.
- [ ] **Step 2: Run red:** `npx vitest run src/cable/dialPortVerdicts.spec.ts src/cable/cableFleet.spec.ts`. The new
  cases fail. Commit `cable: test a silent Harness Max and the verdict's board (red)`.
- [ ] **Step 3: Implement** as in Interfaces.
- [ ] **Step 4: Run green:** the Step 2 command (every case, the Pro's included), then `npm run typecheck`. Commit
  `cable: a silent Harness Max is reset and told as a Pro is, and its row says max`.

---

### Task C4: Docs: the cable protocol and the devices row

**Depends on:** none. **Effort:** medium.

**Files:**
- Modify: `PRO/docs/cable.md`:
  - line 27: `board` is `"pro"` or `"max"`, naming the client kind;
  - §7 (lines 274-301): `seq` and `resync` apply to a hello whose `board` is `"pro"` or `"max"`. "The Pro" becomes "the
    Pro or the Max" where the text is about the device.
- Modify: `cli/AGENTS.md`, line 81 (the devices row). Where it says "a Harness Pro" for a fact keyed on a capability the
  Max also sends (`swarms: 'members-v1'`, `appFilter`, the held card rows), it says "a Harness Pro or Max". Nothing
  else changes.

**Test first:** none (docs). One commit.

- [ ] **Step 1:** Make the edits.
- [ ] **Step 2: Commit** `docs: board max in the cable protocol and the devices row`.

---

### Task D1: Desktop: Harness Max, and a new device's model from its board

**Depends on:** none. **Effort:** high (decision B changes the Pro too: a new Pro shows "Harness Pro" by itself).

**Files:**
- Modify: `DESK/lib/devices/devices_controller.dart`:
  - the enum at lines 10-16;
  - the comment at 18-20;
  - `fromJson` at 122;
  - the first-seen device at 303.
- Test: `DESK/test/devices_controller_test.dart`

**Interfaces:**
```dart
enum HarnessDeviceModel {
  harness('Harness'), pro('Harness Pro'), max('Harness Max');
  // A new device's model: its status's board ('max', 'pro'); anything else is Harness.
  static HarnessDeviceModel ofBoard(String? board) => ...;
}
```
- `fromJson` reads `HarnessDeviceModel.values.asNameMap()[raw['model']] ?? HarnessDeviceModel.harness`. Saved `pro`
  still reads as Pro.
- The first-seen device (line 303) takes `HarnessDeviceModel.ofBoard(observed.board)`. A saved device keeps its saved
  model.
- The comment at 18-20: "A new device takes its model from its board (pro, max); a model someone saved is kept. A
  touch-controller name (`hw`) never implies one."

- [ ] **Step 1: Write the tests** in `devices_controller_test.dart`, with its `deviceStatus`/`report` helpers:
  - a first-seen status with board `max` gives `model == HarnessDeviceModel.max` and the label `Harness Max`;
  - board `pro` gives `Harness Pro`;
  - no board gives `Harness`;
  - after a reload, the saved `max` reads back as `max`;
  - a device saved as `harness` keeps `harness` when its next status says board `max`;
  - a Max status whose settings say `round: false` has `hasSquareDisplay` true, so it shows the Pro's square picture
    (decision E; no code change, pinned here).
- [ ] **Step 2: Run red:** `flutter test test/devices_controller_test.dart`. It fails: there is no `max`, and the first
  seen model is always `harness`. Commit `Desktop: test the model a new device takes from its board (red)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green:** `flutter test test/devices_controller_test.dart test/devices_screen_test.dart`. Existing
  Pro cases must still pass; one that read a first-seen Pro as `Harness` changes to `Harness Pro` per decision B, and
  the commit says so. Commit `Desktop: Harness Max, and a new device's model from its board (decision B)`.

---

### Task D2: Desktop: a Max shows brightness alone (click-through)

**Depends on:** D1 (the `Harness Max` label the test reads). **Effort:** high.

**Files:**
- Modify: `DESK/lib/state/dial_status.dart` (after line 208).
- Modify: `DESK/lib/devices/device_settings.dart`:
  - lines 141, 161, 185 and 227 change from `isPro` to `isP4`;
  - the Sound row (174-183) and the Voice language row (200-226) go inside `if (!device.status.isMax) ...[ ]`, each
    with its spacer.
- Modify: `DESK/lib/devices/devices_screen.dart` (line 853: `isPro` becomes `isP4`).
- Test: `DESK/test/devices_screen_test.dart` and `DESK/test/dial_status_test.dart`.

**Interfaces:**
```dart
/// Harness Max: the Pro's chip and firmware on an 8.8" bar.
bool get isMax => board == 'max';
/// The ESP32-P4 boards: none has the round dial's artwork rows, faces or scrolling.
bool get isP4 => isPro || isMax;
```
`isPro` stays: `companion_dial.dart:80` ("is updating") uses it, and that is M5's.

The design-doc rule does not apply: no UI element is added or changed. A label value and an existing select option
follow the data.

- [ ] **Step 1: Write the tests.**
  - `dial_status_test.dart`:
    - board `max` gives `isMax` and `isP4` true and `isPro` false;
    - board `pro` gives `isP4` true and `isMax` false;
    - no board gives both false.
  - `devices_screen_test.dart`, beside `a Pro shows exactly Brightness, Sound and Voice language`, add
    `a Max shows Harness Max and Brightness alone; a new Pro shows Harness Pro`. It is built like that test, with a Max
    status: `id: 'max'`, `hw: 'harness-max'`, `board: 'max'`, and the Pro's settings map with `round: false`. It reports
    `[max, pro]` and taps each card, as a person does:
    - **Max card:** `find.textContaining('Harness Max')` finds the list row and the detail line `Harness Max · ...`.
      `Brightness` is found once. `Sound`, `Voice language`, `Reverse scrolling`, `Still companion` and `Faces` are
      not found, nor is `Key('devices-faces')`, nor any text containing `Pet`.
    - **Pro card:** its detail line contains `Harness Pro`, and Brightness, Sound and Voice language are found.
- [ ] **Step 2: Run red:** `flutter test test/dial_status_test.dart test/devices_screen_test.dart`. Commit
  `Desktop: test a Harness Max's name and settings (red)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green:**
  - `flutter test test/dial_status_test.dart test/devices_screen_test.dart test/devices_controller_test.dart test/companion_dial_test.dart`;
  - `flutter analyze lib/devices lib/state/dial_status.dart`.

  Commit `Desktop: a Harness Max shows brightness alone (decision F)`.

---

### Task D3: Setup starts from the device's own model

**Depends on:** D1 (`HarnessDeviceModel.max` and the model a new device takes from its board). **Effort:** medium.

PM decision 1 on the plan: the setup dialog starts from the device's own model, so a Max stays Harness Max when set up.
Today `device_setup_dialog.dart:30` starts Model at `Harness` when adding, and Done saves it, which undoes decision B.

**Files:**
- Modify: `DESK/lib/devices/device_setup_dialog.dart`, line 30 (`_model`) and where a device is picked (`_selected`).
- Test: `DESK/test/devices_screen_test.dart` (beside the setup dialog test near line 515).

**Interfaces:** When editing, Model starts at the saved model, as today. When adding, it starts at the picked device's
own `model` (the one D1 gave it from its board) and follows the pick until the person chooses a model themselves. Done
saves what the field shows.

- [ ] **Step 1: Write the test** `setup keeps the model a new device took from its board`: a Max seen for the first
  time is set up through the dialog (pick it, type a name, Done) without touching Model. Its card still reads
  `Harness Max`, and the saved device's `model` is `HarnessDeviceModel.max`. The same flow with a Pro gives
  `Harness Pro`.
- [ ] **Step 2: Run red:** `flutter test test/devices_screen_test.dart`. It fails: the card reads `Harness`. Commit
  `Desktop: test that setup keeps the board's model (red)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green** with the same command, then `flutter analyze lib/devices`. Commit
  `Desktop: setup starts from the device's own model`.

---

## PR 1 Verification

**A. Local, at the final commit**
- `cd cli`, then:
  - `npx vitest run src/cable/fwPush.spec.ts src/cable/dialPortVerdicts.spec.ts src/cable/cableFleet.spec.ts`;
  - `npx vitest run src/cable/cableSession.spec.ts`;
  - `npm run typecheck`.
- **The e2e with a fake Max:** `npx vitest run --config vitest.e2e.config.ts e2e/dialMax.e2e.ts`, on macOS, with the
  PM's slot.
  - It is isolated by the harness itself: `IsolatedDaemon` has its own HOME, auth and state directories and port 0.
    The dial is a pseudo-terminal (`FakeDial`), and the in-memory backend means no account and no production.
  - A person sees nothing; the file passes.
- `cd desktop`, then:
  - `flutter test test/devices_controller_test.dart test/devices_screen_test.dart test/dial_status_test.dart test/companion_dial_test.dart`;
  - `flutter analyze`.
- **Local gates PR CI does not run:** `python3 scripts/local-checks.py --run` from a clean tree, with the PM's slot.
  It picks what `cli/src/cable/` and `desktop/lib/devices/` need. No `cli/src/core` file changes, so `npm run test:core`
  is not owed unless it selects it. Paste its output into the PR body before the push that needs CI.

**B. PR CI (automatic)**
- `cli-typecheck` and `cli-tests`.
- `linux-e2e`: it runs `e2e/dialMax.e2e.ts`, the new file.
- `windows-e2e` x64: `cli/src/cable/` selects it, which includes the dial end to end on a stand-in dial.
- `desktop-tests`.
- `device-app-desktop`: `desktop/lib/devices/` selects it.
- `process-checks` and `ci/required`.

Mark the PR ready before the final push. Merge with `make merge-pr`.

By hand, only if a rerun is ever needed: **CI → Run workflow**, `scope=linux-e2e`, `e2e_files=e2e/dialMax.e2e.ts`. No
extra run is planned.

**C. The PR body** says:
- decision B: a newly seen Pro now shows "Harness Pro" by itself;
- the platforms (macOS, Linux, Windows);
- the red-then-green commits;
- the local-checks receipt.

---

# PR 2: firmware

This branch, `feat/harness-max-m1`, from its head (already on `origin/main` `8b9b3e1430`). Platforms: the ESP32-P4. Host tests run on macOS
(local) and Linux (CI).

### Task P1: Pro seam: the hello's board and update offer

**Depends on:** none. **Effort:** high (the Pro's object code must not change).

**Files:**
- Modify: `PRO/main/cable/pro_cable.c`:
  - after the includes (line 34), only the defaults block;
  - in `send_hello` (lines 234-258), only the `board` and `ota` lines.
- Test: `PRO/test/test_pro_hello.py`

**Never touch** (another branch is editing them): `PRO/main/audio/audio_capture.c`, `PRO/main/board/axp2101.c`,
`PRO/main/board/power_pro.c`, `beep_tone.*`, and any other part of `pro_cable.c` than the two places above (the other
branch edits the region near `last_words_report`).

**Interfaces:**
```c
// The hello's board and whether it offers the update path; another device that builds this file sets both (Harness
// Max: CABLE_BOARD="max", CABLE_HELLO_OTA=0). The Pro's build sets neither.
#ifndef CABLE_BOARD
#define CABLE_BOARD "pro"
#endif
#ifndef CABLE_HELLO_OTA
#define CABLE_HELLO_OTA 1
#endif
```
In `send_hello`:

```c
msg_string(&root, "board", CABLE_BOARD);
...
if (CABLE_HELLO_OTA) msg_string(&root, "ota", "v1");
```

It is a C `if`, not `#if`. The test's "no `#if` in the body" assertion stays true, and with the constant 1 the Pro's
object code is the same.

- [ ] **Step 1: Write the test.** In `test_pro_hello.py`:
  - cut out the defaults block with
    `re.search(r"^#ifndef CABLE_BOARD\n.*?^#ifndef CABLE_HELLO_OTA\n.*?^#endif\n", source, re.M | re.S)`, assert it
    exists, and put it before `body`;
  - compile and run twice:
    - the Pro case with no defines; its expected `pairs` list is unchanged;
    - a Max case with `-DCABLE_BOARD="max"` and `-DCABLE_HELLO_OTA=0`, whose pairs are the Pro's with
      `("board", "max")` and without `("ota", "v1")`;
  - the round-dial-keys and no-`#if` asserts stay.
  - The last line prints both cases.
- [ ] **Step 2: Run red:** `python3 PRO/test/test_pro_hello.py`. It fails: the defaults block is not found. Commit
  `Pro: test the hello a Harness Max build sends (red)`.
- [ ] **Step 3: Implement** the two edits.
- [ ] **Step 4: Run green:** `python3 PRO/test/test_pro_hello.py`. When the PM says the Mac is free, also run
  `bash PRO/test/run.sh` and, from `PRO/`, `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check`;
  both are unchanged. Commit `Pro: the hello's board and update offer come from the build (CABLE_BOARD, CABLE_HELLO_OTA)`.
  The PM compares the Pro's object code and image (Verification C).

---

### Task P2: Pro seam: the Max's faces

**Depends on:** none. **Effort:** high (with no flag, the output must stay byte for byte the same).

**Files:**
- Modify: `PRO/scripts/gen_fonts.py`: the docstring, a `MAX_FACES` table, `main()`.
- Create: `MAX/main/app/max_fonts.h`
- Test: `MAX/test/test_max_fonts.py`

**Interfaces:**
- `gen_fonts.py --max --out FILE`:
  - writes only the Max's faces, from the committed Inter TTFs, whatever `--font` says;
  - starts with the same header lines, `#include "pro_font_type.h"`, and has no `ht_pro_*` or `ph_*` faces;
  - with no `--max`, writes exactly what it writes today.
- The faces (symbol, file, size, cut):

  | Symbol | Font | Size | Cut |
  | --- | --- | --- | --- |
  | `mx_sb_52` | Inter-SemiBold | 52 | `Not connected` |
  | `mx_sb_48` | Inter-SemiBold | 48 | `No agents yet` |
  | `mx_sb_46` | Inter-SemiBold | 46 | none (app names) |
  | `mx_sb_44` | Inter-SemiBold | 44 | none (agent names) |
  | `mx_sb_30` | Inter-SemiBold | 30 | none (chips: the spinner word is the daemon's) |
  | `mx_rg_30` | Inter-Regular | 30 | none (counts, details) |
  | `mx_bd_50` | Inter-Bold | 50 | `H` (the 120 px Harness tile's) |
  | `mx_bd_44` | Inter-Bold | 44 | `H` (the 104 px Harness tile's, in the app column) |

  There is no `?` glyph face: the asking pet draws its own "?" bubble (PM decisions 2 and 3 on the plan).

  - Every face bakes `CONSOLE_EXTRA`. `mx_rg_30` also bakes `A3`, since the detail line carries a card's text, as
    `ph_rg_36` does.
  - Cut faces keep only their letters' ink, through `bake(..., sparse_chars=...)` as `CONSOLE_CUT` does.
  - Glyphs are cropped (`crop=True`), as the console faces are.
- `max_fonts.h`:
  ```c
  // The Max's faces, baked at build time by the Pro's scripts/gen_fonts.py --max into max_fonts.c (never committed).
  #pragma once
  #include "pro_font_type.h"
  extern const ht_pro_font_t mx_sb_52, mx_sb_48, mx_sb_46, mx_sb_44, mx_sb_30, mx_rg_30, mx_bd_50, mx_bd_44;
  ```

- [ ] **Step 0: Keep the Pro's output from before the change.** Before editing `gen_fonts.py`, run
  `python3 PRO/scripts/gen_fonts.py --font PRO/fonts/LiberationSans-Regular.ttf --out <scratch>/pro_fonts_before.c`.
- [ ] **Step 1: Write the test** `MAX/test/test_max_fonts.py` (unittest; paths from `__file__`):
  - `--max` writes a file declaring exactly the eight `const ht_pro_font_t mx_...` symbols, in table order, and no
    `ht_pro_24` or `ph_sb_48`;
  - in `mx_sb_52`, only the code points of `Not connected` have ink; the same for `mx_sb_48` with `No agents yet`,
    and `mx_bd_50` and `mx_bd_44` each with `H` alone (no ink for `?`). Parse and read ink as `PRO/test/test_fonts.py` does (`GLYPH`,
    `ink_cs`: any non-zero alpha in the glyph's mask; a cut glyph keeps its metrics and has none);
  - an uncut face (`mx_rg_30`) has ink for `Ơ` (U+01A0) and `…` (U+2026), and for `—` (U+2014, from `A3`);
  - `cc CFLAGS -c` of the output with `-I PRO/main/display -I MAX/main/app` succeeds, together with a two-line C file
    that includes `max_fonts.h` and takes each symbol's address;
- [ ] **Step 2: Run red:** `python3 MAX/test/test_max_fonts.py`. It fails because argparse rejects `--max`. Commit
  `Max: test the Max's font set from the Pro's baker (red)`.
- [ ] **Step 3: Implement** `--max` (`action='store_true'`) and `max_fonts.h`.
- [ ] **Step 4: Run green:** `python3 MAX/test/test_max_fonts.py`, then `python3 PRO/test/test_fonts.py`.
- [ ] **Step 5: The Pro's output is unchanged (once, not a test: a later Pro font change must not fail a Max test).**
  Run the changed script as in Step 0 with `--out <scratch>/pro_fonts_after.c`. `cmp` of the two files prints
  nothing. Put the command and its result in the commit message.
  Commit `Pro: gen_fonts.py --max bakes the Harness Max's faces`.

---

### Task P3: Pro seam: the Max's app icons

**Depends on:** none. **Effort:** high.

**Files:**
- Modify: `PRO/scripts/gen_app_icons.py`: the docstring, `render()`, `main()`.
- Create (generated, committed): `MAX/main/app/max_app_icons.c`, `MAX/main/app/max_app_icons.h`
- Test: `MAX/test/test_max_icons.py`

**Interfaces:**
- `gen_app_icons.py [--max] [--check]`. Any other argument prints usage and exits 2, writing nothing. Today `--max --check`
  would quietly check the Pro's files.
- With `--max`:
  - sizes `(104,)`, destination `MAX/main/app/`, files `max_app_icons.{c,h}`;
  - the same crop, resize and alpha rule; no card colours;
  - static arrays `m_<id>_104_px` and `m_<id>_104_a`.
- Without it, the Pro's output and `--check` are unchanged.
- `max_app_icons.h`:
  ```c
  typedef struct { const uint16_t *rgb565; const uint8_t *alpha; uint16_t size; } max_app_icon_t;
  const max_app_icon_t *max_app_icon(const char *app_id);   // the 104 px icon; NULL for NULL, an unknown id or an app with no icon
  ```

- [ ] **Step 1: Write the test** `MAX/test/test_max_icons.py`:
  - `gen_app_icons.py --max --check` exits 0;
  - `MAX/main/app/max_app_icons.h` declares `max_app_icon(`, and `.c` holds `m_orca_104_px[10816]`;
  - `gen_app_icons.py --check --bogus` exits 2, and the Pro's `app_icons.c` mtime is unchanged.

  The Pro's own `--check` stays in `PRO/test/test_app_icons.py`.
- [ ] **Step 2: Run red:** `python3 MAX/test/test_max_icons.py`. It fails because the Max files are missing. Commit
  `Max: test the Max's 104 px app icons (red)`.
- [ ] **Step 3: Implement**, then generate with `python3 PRO/scripts/gen_app_icons.py --max`.
- [ ] **Step 4: Run green:** the test, then `python3 PRO/test/test_app_icons.py`. Commit
  `Pro: gen_app_icons.py --max writes the Harness Max's 104 px icons`.

---

### Task M1: Touch: tap and swipe

**Depends on:** none. **Effort:** high.

**Files:**
- Create: `MAX/main/app/max_gesture.h`, `MAX/main/app/max_gesture.c` (pure; `"pro_display.h"` for `pro_touch_sample_t`).
- Test: `MAX/test/test_max_gesture.c`

**Interfaces:**
```c
typedef struct { bool down, blocked; int x0, y0, x, y; } max_gesture_state_t;   // zero-initialised
typedef enum { MAX_GESTURE_NONE, MAX_GESTURE_TAP, MAX_GESTURE_NEXT, MAX_GESTURE_PREV } max_gesture_t;
#define MAX_TAP_PX 24        // a lift this close to the touch-down is a tap
#define MAX_SWIPE_PX 80      // this far sideways, more than vertically, is a swipe
#define MAX_CELLS_X0 272     // a swipe starts on the cells: x 272..1743
#define MAX_CELLS_X1 1744
// One poll's sample ((x, y) on the glass for PRO_TOUCH_ONE). On the lift: TAP with *tx, *ty the touch-down point, or
// NEXT (the finger moved left) / PREV (right); NONE otherwise.
max_gesture_t max_gesture_feed(max_gesture_state_t *t, pro_touch_sample_t sample, int x, int y, int *tx, int *ty);
```
How each sample is treated:
- **`ONE`, not down and not blocked:** down at (x, y); x0, y0 = x, y.
- **`ONE` while down:** x, y move.
- **`NONE` while down:** the lift. Then:
  - dx = x − x0, dy = y − y0;
  - dx² + dy² ≤ 24²: `TAP`;
  - otherwise, x0 in [272, 1744), |dx| ≥ 80 and |dx| > |dy|: `NEXT` if dx < 0, `PREV` if dx > 0;
  - anything else: `NONE`.
  - The lift also clears `blocked`.
- **`BAD`:** sets `blocked` and clears `down`; no gesture.
- **`ONE` while blocked:** ignored.
- **`ERROR`:** changes nothing.

- [ ] **Step 1: Write the test** (`CHECK` as in `test_max_turn.c`):
  - tap: (500, 240), a move to (510, 250) and a lift gives `TAP` at (500, 240);
  - a 25 px lift (dx 25) is not a tap;
  - a swipe from (1000, 240) to (900, 250) gives `NEXT`; to (1100, 240) gives `PREV`; to (921, 240) (79 px) gives
    `NONE`;
  - a swipe from x 200 (the app column) gives `NONE`, and so does one from x 1800;
  - a vertical drag of (0, +120) with dx 90 gives `NONE`;
  - Review Focus 1:
    - after down at (1000, 240), a `BAD` sample, then a `ONE` at (800, 240), then `NONE` gives `NONE`;
    - the next `ONE` and `NONE` give a `TAP`;
    - an `ERROR` between down and a move to (900, 240) still gives `NEXT` at the lift.
- [ ] **Step 2: Run red:**
  `cc CFLAGS MAXDEFS -I PRO/main/display -I MAX/main/app -o <scratch>/touch MAX/test/test_max_gesture.c MAX/main/app/max_gesture.c`.
  It fails because `max_gesture.h` is missing. Commit `Max: test tap and swipe (red)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green:** build and run the same command. Commit `Max: one finger to tap or swipe`.

---

### Task M2: The heartbeat line

**Depends on:** none. **Effort:** medium.

**Files:**
- Create: `MAX/main/app/max_beat.h`, `MAX/main/app/max_beat.c`. These are M0's `max_m0_beat_*` from `max_m0.{c,h}`,
  renamed, with the cable numbers; `max_m0.*` itself goes in M9.
- Test: `MAX/test/test_max_beat.c` (M0's heartbeat cases from `test_max_m0.c`, renamed).

**Interfaces:**
```c
#define MAX_BEAT_MS 10000u
typedef struct { uint32_t frames, raster_max_us, frame_max_us, last_ms; bool started; } max_beat_t;
typedef struct {
    uint32_t up_s, heap_kb, heap_min_kb, psram_kb, psram_min_kb;
    int touch_addr;                       // < 0: no touch controller
    bool session;                         // pro_cable_connected()
    uint32_t seq_gaps, corrupt, discarded, isr_rx, ring_drop;   // pro_cable_seq_gaps(), cable_link_stats()
} max_vitals_t;
void max_beat_frame(max_beat_t *b, uint32_t raster_us, uint32_t frame_us);
bool max_beat_due(max_beat_t *b, uint32_t now_ms);
bool max_beat_line(max_beat_t *b, const max_vitals_t *v, char *out, size_t cap);
```
The line is M0's line with the cable numbers appended:

`alive up=<s> frames=<n> raster_max_us=<us> frame_max_us=<us> heap=<KB> heap_min=<KB> psram=<KB> psram_min=<KB> touch=<0x14|0x5D|none> session=<0|1> seq_gaps=<n> corrupt=<n> discarded=<n> isr_rx=<n> ring_drop=<n>`

The longest line, with every number at `UINT32_MAX`, fits in 320 bytes.

- [ ] **Step 1: Write the test.**
  - M0's due-window, maxima and wrap cases, renamed.
  - An exact line for one vitals set, with `session=1 seq_gaps=0 corrupt=2 discarded=17 isr_rx=123456 ring_drop=0`.
  - Every field at `UINT32_MAX` fits in 320, and `max_beat_line` returns true.
  - Cap 40 returns false, is NUL-terminated, and the maxima restart.
- [ ] **Step 2: Run red:**
  `cc CFLAGS -I MAX/main/app -o <scratch>/beat MAX/test/test_max_beat.c MAX/main/app/max_beat.c`. Commit
  `Max: test the heartbeat with the cable numbers (red)`.
- [ ] **Step 3: Implement.** Step 4: Run green with the same command. Commit
  `Max: the heartbeat line carries the cable numbers`.

---

### Task M3: The feed: callbacks into the model, the list and its states

**Depends on:** none. **Effort:** high.

**Files:**
- Create: `MAX/main/app/max_feed.h`, `MAX/main/app/max_feed.c` (pure; it includes `pro_app_api.h` for the row types, and
  `pod/pod_model.h`).
- Test: `MAX/test/test_max_feed.c`

**Interfaces (all in `max_feed.h`; M4 and M5 add functions to it, M6 and M7 read its types):**
```c
// The Overview's order by need (spec section 4): these values ARE the order.
typedef enum { MAX_STATE_NEEDS, MAX_STATE_WORKING, MAX_STATE_FAILED, MAX_STATE_DONE, MAX_STATE_RESTING,
               MAX_STATE_OFFLINE } max_state_t;
// NEEDS: pod_model_eff == POD_ASKING; WORKING; FAILED: POD_IDLE with a->failed; DONE; RESTING: POD_IDLE; OFFLINE.
max_state_t max_state_of(const pod_model_t *m, const pod_agent_t *a);

#define MAX_PER_PAGE 3
#define MAX_PAGES_MAX ((POD_AGENTS_MAX + MAX_PER_PAGE - 1) / MAX_PER_PAGE)   // 11
#define MAX_DOTS_MAX 8
typedef enum { MAX_SCREEN_UNLINKED, MAX_SCREEN_EMPTY, MAX_SCREEN_OVERVIEW } max_screen_kind_t;
// What max_view draws: filled by max_feed_screen (M4), or by hand in the view tests.
typedef struct {
    max_screen_kind_t kind;
    const pod_model_t *model;                     // for pod_model_asks and the agents' words
    const char *app_id;                           // the app column's icon (max_app_icon); "" for the Harness tile
    const char *app_name;                         // the shown row's name, or "Harness"
    int agents;                                   // the list's length: "N agents"
    max_state_t dot[MAX_DOTS_MAX]; int dots;      // the first 8 agents' states, in order
    const pod_agent_t *cell[MAX_PER_PAGE]; max_state_t cell_state[MAX_PER_PAGE]; int cells;
    int page, pages;                              // pages 1: no dots
    uint16_t asking_pages;                        // bit p: page p holds an agent that needs you
} max_screen_t;

typedef struct {
    pod_model_t *model;                           // the caller's (PSRAM on the device)
    char order[POD_AGENTS_MAX][ID_MAX];           // the last agents.end's ids, in the daemon's order
    uint8_t order_n;
    int page;
    // M3: each asking agent's question request id (1..63 B, "" none), for question.close
    // M3: the busy set (agents in a live turn, the Pro's s_busy) and whether the link is up
    // M5: the library sweep's state
} max_feed_t;

void max_feed_init(max_feed_t *f, pod_model_t *m);          // pod_model_reset
void max_feed_link(max_feed_t *f, bool up);
void max_feed_link_hint(max_feed_t *f, pod_link_hint_t hint);
void max_feed_agents(max_feed_t *f, const pro_agent_row_t *rows, int n, bool machine_view, bool tab_open, uint32_t now_ms);
void max_feed_apps(max_feed_t *f, const cable_app_t *rows, int n, const char *shown);
void max_feed_apps_switch(max_feed_t *f, bool on);
void max_feed_turn(max_feed_t *f, const char *id, const char *kind, const char *text, int elapsed_s, uint32_t now_ms);
void max_feed_turn_stats(max_feed_t *f, const char *id, int passed, int failed, int commits, int tokens_in, int tokens_out);
void max_feed_summary(max_feed_t *f, const char *id, const char *text, const char *recap, const char *full, bool restore, uint32_t now_ms);
void max_feed_question(max_feed_t *f, const char *id, const char *request, const char *text);
void max_feed_question_close(max_feed_t *f, const char *id, const char *request);
void max_feed_needs_on(max_feed_t *f, bool needs, bool text);
void max_feed_needs(max_feed_t *f, const ht_need_t *rows, int count, int total, uint32_t now_ms);
```
The rules are the Pro's, from `PRO/main/app/pro_app.c` and `PRO/main/app/pod_glue.c` (cite them in comments). Three
of the Pro's helpers are `static` in `pro_app.c`, which the Max does not build: `recap_preview` (216-252),
`activity_text` (256-267) and `generic_label` (471-474). M3 copies them into `max_feed.c` as they are (PM decision 9 on
the plan; `pro_app.c` is not touched while the Pro ships), under this comment, word for word:

```c
// recap_preview, activity_text and generic_label: copied from PRO/main/app/pro_app.c.
// TODO(harness-max): share with pro_app.c once the Pro has shipped (PM, 2026-12-07)
```
- **`agents`** (`pro_app.c:354-376`, `pod_glue.c:111-121`):
  - rows with an id that is NULL, empty, or `ID_MAX` bytes or more are skipped, as are duplicates;
  - an empty name falls back to the id; a NULL engine or machine is "";
  - `pod_model_clock(m, now)`, `pod_model_view`, then `pod_model_agents_begin`, then per row `pod_model_agent` and
    `pod_model_agent_app(.., POD_CAPS_ALL & ~caps_off)`, then `pod_model_agents_end`;
  - `order` becomes the kept rows' ids.
- **`link`** (`pro_app.c:309-342`):
  - down calls `pod_model_reset`, which forgets every agent and need (spec "Failures"). The hint is kept: save and
    restore it around the reset. `order_n`, `page`, the busy set and the questions' request ids clear.
  - up calls `pod_model_link(m, true)`.
  - an up while already up (another computer on a live link) first clears the apps
    (`pod_model_apps(m, NULL, 0, "")`); M5 adds the sweep's restart here.
  - `needs_on` and `apps_switch` arrive before the first welcome's link-up, so link-up resets nothing else.
- **`turn`** (`pro_app.c:483-529`, the Pro's R1-R4), only for an agent the list holds:
  - `started`, only while linked: an agent not yet busy joins the busy set and gets
    `pod_model_turn(.., "started", "", 0, now)`. A `started` for a busy agent (the daemon's heartbeat) does not restart
    the clock. With `needs_on`, a `started` forgets the stored question request. Then the verb, as below.
  - The verb (`started`'s and `verb`'s text; `verb` only while busy): `activity_text` strips spaces and spinner dots;
    `generic_label` (`Processing`, `Summarizing...`, `Summarizing…`) and empty words are dropped; otherwise
    `pod_model_turn(.., "verb", word, <the model's elapsed_s>, now)`.
  - `activity`, only while busy: dropped when it has no text and its `elapsed_s` is outside 0..2592000; the text goes
    through `recap_preview` into a `PRO_ACTION_BYTES` buffer, and an absent elapsed keeps the model's.
  - `step`: only with text and the model's state `POD_WORKING`.
  - `done` and `error`: leave the busy set, then `pod_model_turn(.., kind, "", 0, now)`. The Pro's error alert is M3's.
- **`summary`** (`pro_app.c:547-560`), only for an agent the list holds:
  - a live one (`!restore`) first ends the turn: it leaves the busy set, then `pod_model_turn(.., "done", "", 0, now)`;
  - then `pod_model_recap` with `recap` when it is non-empty, else `text` unless it is empty or `"done"`;
  - then with `full` when it is non-empty. The tier is ignored: there is no beep or toast before M3.
- **`question`** (`pro_app.c:589-598`):
  - only for an agent the list holds, while linked;
  - it stores the request id, replacing one stored before (never cut; one of 64 B or more is stored as "");
  - `pod_model_question(m, id, text ? text : "")`. No `Needs your answer`.
  - The callback's `list` flag (held questions) is not passed: held questions are out of scope.
- **`question_close`** (`pro_app.c:618-631`): it closes when the stored request is "", or `request` names it. A close of
  another request leaves the question open.
- **`needs`** (`pro_app.c:662-675`): at most `HT_NEEDS_MAX` rows, each row's text through `recap_preview`, then
  `pod_model_needs`.
- **`turn_stats`, `apps`, `apps_switch`, `needs_on`:** passed straight to their `pod_model_*` (`apps` with
  `pod_model_clock` first, as `pod_ui_apps`).

- [ ] **Step 1: Write the test** (`CHECK` as in the Max tests; the model is a static `pod_model_t`). Each bullet is a
  check:
  - Agents `[a, b, a, "", <48-byte id>]` give the order `[a, b]`, and b's empty name reads `b`. Then `[b, c]` drops `a`
    from the model, and the order is `[b, c]`.
  - A `turn started` for an id not in the list leaves `m->revision` the same.
  - `started` then `verb "Editing..."` gives `max_state_of == MAX_STATE_WORKING` and `a->verb == "Editing"`.
  - R1: `started` at t, then `started` again at t + 5000, leaves the clock started at t (`pod_agent_secs` at
    t + 10000 is 10).
  - R2: `verb "Processing"` leaves the verb as it was; a `verb` for an agent not busy changes nothing.
  - R3: `activity "Reading\n  the   file"` stores `Reading the file`; an `activity` with no text and elapsed -1 changes
    nothing; an `activity` for an agent not busy changes nothing.
  - R4: a `step` after `done` leaves the agent `MAX_STATE_DONE`.
  - `error` gives `MAX_STATE_FAILED`; the next `started` gives `MAX_STATE_WORKING`.
  - A live summary with recap `"Line one\nLine two"` gives `MAX_STATE_DONE`, and the first recap line is `Line one`. A
    restore summary changes no state. A summary with text `"done"` and no recap stores no recap.
  - `question(b, "r1", "Limit by user or by IP?")` gives `MAX_STATE_NEEDS`. `close(b, "r2")` keeps it, and
    `close(b, "r1")` ends it. A question with a NULL request is closed by any close. A question with a NULL text makes
    `pod_model_asks` return `""`.
  - `needs_on(true, false)`, then a needs row for `b` that does not proceed, gives `MAX_STATE_NEEDS`.
  - With `state = POD_OFFLINE` set by hand, the state is `MAX_STATE_OFFLINE`. Nothing the Max is fed sets it in M1
    (PM decision 4 on the plan), so this is the only way the state is reached; the view still draws it.
  - A link drop leaves `agent_count == 0`, `order_n == 0` and `page == 0`, and keeps the hint.
- [ ] **Step 2: Run red:**
  `cc CFLAGS MAXDEFS -I MAX/main/app -I PRO/main -I PRO/main/pod -o <scratch>/feed MAX/test/test_max_feed.c MAX/main/app/max_feed.c PRO/main/pod/pod_model.c PRO/main/pod/needs.c`.
  Add `pod_shared.c`, `pod_time.c` or `pro_canvas.c` only if the link asks for them. Commit
  `Max: test the model feed and the agents' states (red)`.
- [ ] **Step 3: Implement.** Step 4: Run green with the same command. Commit
  `Max: the cable's callbacks into the Pod model, the list and its states`.

---

### Task M4: The feed: order by need, pages, the screen

**Depends on:** M3. **Effort:** high.

**Files:** Modify `MAX/main/app/max_feed.{c,h}`. Test: `MAX/test/test_max_feed.c`.

**Interfaces (added):**
```c
int max_feed_list(const max_feed_t *f, const pod_agent_t *out[], int max);   // by need, ties in the daemon's order
int max_feed_pages(const max_feed_t *f);                                     // ceil(list / 3); 0 for none
bool max_feed_turn_page(max_feed_t *f, int delta);   // +1 next, -1 previous; false (no change) past either end
void max_feed_screen(max_feed_t *f, max_screen_t *out);   // clamps f->page to the list first
```
`max_feed_screen` picks the kind and the app column like this:
- **The kind:** `UNLINKED` while `!m->linked`; else `EMPTY` with an empty list; else `OVERVIEW`.
- **The app column:**
  - With `m->machine_view` and an `apps` row whose id is `m->app_shown`, it is that row's id and name.
  - Otherwise (no shown app, one the rows do not hold, or the window's tab), it is `""` and `"Harness"`.
- `agents` is the list's length (PM decision 5 on the plan: "N agents" counts the agents listed, never the app row's
  `count`), and `dots` its first eight states.
- `cells` are the page's agents.
- `asking_pages` has the bit of each page that holds a `MAX_STATE_NEEDS`.

- [ ] **Step 1: Write the test.**
  - **Order:** the daemon order is `[r1 resting, d1 done, w1 working, q1 asking, f1 failed, q2 asking, o1 offline]`
    (o1 set by hand). The list is `[q1, q2, w1, f1, d1, r1, o1]`.
  - **Pages:**
    - seven agents make 3 pages;
    - `turn_page(+1)` twice reaches page 2, and a third returns false at page 2;
    - `turn_page(-1)` at page 0 is false.
  - **Kept and clamped:**
    - on page 1, a state change that reorders keeps page 1;
    - an `agents.end` that leaves 4 agents while on page 2 gives `max_feed_screen` page 1.
  - **The screen:**
    - unlinked gives `UNLINKED`;
    - linked with none gives `EMPTY`;
    - shown `orca` with a row named `Orca` and `machine_view` gives `app_id == "orca"`, and `agents` is the list's
      length when the row's `count` says otherwise;
    - the same without `machine_view` gives `""` and `"Harness"`, as does shown `zed` (no row);
    - `dots` holds the first eight states in order;
    - `asking_pages == 0x1` for the order above.
- [ ] **Step 2: Run red** (the M3 command), then commit `Max: test the order by need and the pages (red)`.
- [ ] **Step 3: Implement.** Step 4: Run green, then commit `Max: the Overview list, its pages and the screen it shows`.

---

### Task M5: The feed: the library sweep

**Depends on:** M4 (same files). **Effort:** high.

**Files:** Modify `MAX/main/app/max_feed.{c,h}`. Test: `MAX/test/test_max_feed.c`.

**Interfaces (added):**
```c
#define MAX_SWEEP_MS 30000u        // a sweep at link-up and every 30 s from its start; one running longer starts over (POD_SWEEP_MS)
#define MAX_SWEEP_STALL_MS 3000u   // a request nobody answered is asked again (pro_app.c SWEEP_STALL_MS)
#define MAX_SWEEP_RETRY_MS 1000u   // a request that could not go out is tried again (pro_app.c SWEEP_RETRY_MS)
// True with the offset and a new request id (counting up from 1) when a player.library.get is due now.
bool max_feed_library_due(max_feed_t *f, uint32_t now_ms, int *offset, uint32_t *request);
void max_feed_library_sent(max_feed_t *f, bool sent, uint32_t now_ms);   // pro_cable_request_library's result
// A page: each row's status to an agent the model already holds (pod_model_library_status; never _library_row, so a
// row adds no agent); the sweep moves to offset + count, or ends when count <= 0, offset + count >= total, or the page
// does not advance (pod_glue.c:882-902).
void max_feed_library(max_feed_t *f, const pro_library_row_t *rows, int count, int offset, int total, uint32_t now_ms);
```
- Link-up makes a sweep due at once, from offset 0. So does a link-up while already up (another computer), which
  abandons the running sweep.
- Link-down (`max_feed_link(false)`) abandons the sweep.
- Every time comparison is wrap-safe (`(int32_t)(now - then)`).
- A library row's `offline` reads as Resting until the agent's next turn event; its `failed` reads as Failed, as on
  the Pro and the round dial (`pod_model_library_status` raises the failed flag on `failed` and lowers it on
  `finished`; PM decision 4 on the plan, changed 2026-12-07). The feed keeps no library state for it.

- [ ] **Step 1: Write the test.** Use 14 library rows with `total` 14.
  - **A full sweep:**
    - link up at t gives a request due at offset 0, id 1; then `sent(true)`;
    - the page at 0 with 6 rows makes offset 6 due at once; the page at 6 with 6 rows makes offset 12 due;
    - the page at 12 with 2 rows ends the sweep: nothing is due at t + 29999, and offset 0 is due at t + 30000.
  - **Statuses:**
    - a row `working` for a held agent makes it `MAX_STATE_WORKING`;
    - a row `failed` for a held resting agent makes it `MAX_STATE_FAILED`; a row `offline` leaves it `MAX_STATE_RESTING`;
    - a row for an id the list does not hold leaves `agent_count` the same.
  - **Stall:**
    - with no reply, nothing is due at +3000 and the same offset is due at +3001, with a new id;
    - after `sent(false)`, nothing is due at +999 and it is due at +1000.
  - **A page that does not advance** (offset 6 again after 6, or `count` 0) ends the sweep.
  - **Review Focus 4:**
    - link up at `UINT32_MAX - 500`: the second sweep is due 30 s later across the wrap;
    - a drop mid-sweep: a page that arrives after the drop asks for nothing;
    - the next link-up gives offset 0.
- [ ] **Step 2: Run red** (the M3 command), then commit `Max: test the library sweep (red)`.
- [ ] **Step 3: Implement.** Step 4: Run green, then commit
  `Max: sweep player.library for each agent's state on connect`.

---

### Task M6: The view: Not connected, No agents yet, the app column

**Depends on:** M3 (`max_screen_t`), P2 (`max_fonts.h`), P3 (`max_app_icon`). **Effort:** high.

**Files:**
- Create: `MAX/main/app/max_view.h`, `MAX/main/app/max_view.c` (pure)
- Test: `MAX/test/test_max_view.c`

**Interfaces:**
```c
#define MAX_VIEW_HITS MAX_PER_PAGE
typedef struct { int16_t x, y, w, h; char agent[ID_MAX]; } max_hit_t;
typedef struct { max_hit_t hit[MAX_VIEW_HITS]; int n; } max_hits_t;
// Clears s to black and draws the screen; hits gets the cells drawn (none on the app or right column). Returns the ms
// (>= 1) until something drawn next changes: a pet's beat or a working clock's second; UINT32_MAX when nothing moves.
uint32_t max_view(ht_scene_t *s, const max_screen_t *screen, uint32_t now_ms, max_hits_t *hits);
// The agent id of the hit holding (x, y), or NULL: read from the frame drawn, never the list now.
const char *max_view_hit(const max_hits_t *hits, int x, int y);
```

**Geometry:**
- y is the top of a face's line cell (`ht_pro_text`'s y), as v5's div tops.
- Text is centred by `ht_pro_width` and clipped by `ht_pro_text`'s width, which adds the ellipsis.

**The Harness tile, at side S (120 or 104):**
- a rounded square of radius round(0.24 S) (29, 25) in `#2A2A32`;
- the fill `#0B0B0E` inset 2 px, with radius − 2;
- the "H" centred in lavender: `mx_bd_50` at 120, `mx_bd_44` at 104 (PM decision 3 on the plan).

**UNLINKED:**
- the 120 px tile, a 40 px gap, then `Not connected` in `mx_sb_52` dim;
- the row is centred on the glass, with the text cell centred vertically as M0 did;
- no hits; returns `UINT32_MAX`.

**The app column** (EMPTY and OVERVIEW):
- the icon at (40, 104), 104 px: `max_app_icon(app_id)` through `ht_pro_image`, or the Harness tile for `""`. An id
  with no baked icon (`max_app_icon` NULL, for example `zed`) draws no icon: its name alone (PM decision 6 on the plan);
- the name in `mx_sb_46` ink at (40, 232), width 220, in every case;
- a 2 px `#16161C` line at x 272, full height;
- no hit.

**EMPTY:** the app column, with no count and no dots, then `No agents yet` in `mx_sb_48` dim at y 200, centred in
x 272..1744. No hits; returns `UINT32_MAX`.

**OVERVIEW** in this task: the app column alone (M7 adds the rest).

- [ ] **Step 1: Write the test.** Read the runs of a static `ht_scene_t`, as `test_max_m0_scene.c` does.
  - UNLINKED:
    - the tile's runs are at x0 = (1920 − (120 + 40 + w))/2 and y 180, where w = `ht_pro_width(&mx_sb_52, "Not connected")`;
    - the text run is at x0 + 160;
    - `hits.n == 0`, and the return is `UINT32_MAX`.
  - EMPTY with `orca`:
    - an image run 104 × 104 at (40, 104);
    - the name run at y 232, clipped to 220;
    - a line run at x 272;
    - `No agents yet` centred in 272..1744;
    - no run for a count or a dot;
    - `hits.n == 0`.
  - EMPTY with `""`: the 104 tile at (40, 104), its "H" in `mx_bd_44`, and the name `Harness`.
  - EMPTY with `zed` named `Zed` (no baked icon): no run inside (40..143, 104..207), and the name run at (40, 232).
`max_view` reads only `max_feed.h`'s types and calls no `max_feed_*` function. So its tests link without `max_feed.c`,
and M4 and M5 can change that file while M6 and M7 run.

- [ ] **Step 2: Run red:** compile `test_max_view.c` with:
  - `max_view.c`, `max_app_icons.c`;
  - a `max_fonts.c` baked into `<scratch>` (`gen_fonts.py --max`) and a `pro_fonts.c` (Liberation, Global Constraints);
  - the Pro's `display/terminal.c`, `display/pro_canvas.c`, `pod/pod_draw.c`, `pod/pod_pet.c`, `pod/pets.c`,
    `pod/pets_ask.c`, `pod/pets_codex.c`, `pod/engine_logos.c`, `pod/pod_shared.c`, `pod/pod_time.c`,
    `pod/pod_model.c` and `pod/needs.c`;
  - `CFLAGS MAXDEFS -Wframe-larger-than=4096 -I MAX/main/app -I PRO/main/display -I PRO/main -I PRO/main/pod`.

  Commit `Max: test Not connected, No agents yet and the app column (red)`.
- [ ] **Step 3: Implement.** Step 4: Run green, then commit
  `Max: the Not connected and No agents yet screens, and the app column`.

---

### Task M7: The view: the Overview's cells, page dots, hits and redraw time

**Depends on:** M6 (same files). **Effort:** high.

**Files:** Modify `MAX/main/app/max_view.{c,h}` (the header gains `max_view_chip_text`). Test: `MAX/test/test_max_view.c`.

**What is drawn (spec section 4, v5 frame `overview`):**
- **App column, added:**
  - `N agents`, or `1 agent` for one, in `mx_rg_30` dim at (40, 296), width 220;
  - one 16 px disc per dot at (40 + 26 i, 356) in its state's colour.
- **Cells** at x = 280, 768, 1256, each 480 × 480:
  - **Rail:** 8 px at y 0 in the state colour (Needs you wait, Working lavender, Failed fail, Done done, Resting and
    Offline faint).
  - **Separators:** 2 px `#1D1E25` at x 763 and 1251, y 32..447.
  - **Pet:**
    - the scene is ASK, WORK (WORK_ALT when `a->work_alt`), REST for Failed, RELAX for Done, REST for Resting and
      Offline;
    - drawn with `pod_pet_draw` in a 112 px square at zoom8 16, `started_ms` 0, centred on x + 240, feet on y 196:
      `cy = 196 − pod_pet_ink_h(engine, scene, 112, 16) / 2`;
    - an engine with no pet (`pod_pet_ink_h == 0`) gets `pod_logo_draw` at 72 px, centred on (x + 240, 196 − 36); when
      that returns false (no logo either), `pod_mark_default_big` at 72 px in the same place, on black (PM decision 7
      on the plan).
  - **Asking:** no "?" tile. The ASK scene at zoom8 16 draws the pet's own "?" bubble (`pod_pet.c:422`), and that is
    the cell's only "?" (PM decision 2 on the plan).
  - **Name:** `mx_sb_44` ink, one line at y 214, drawn with width 432 (ellipsis), centred in x + 24..x + 456 by the
    smaller of its width and 432.
  - **Detail:** `mx_rg_30` dim, at most two lines by `pod_wrap(text, &mx_rg_30, 416, 2, rows)`, at y 272 and 310.
    Each row is drawn by `ht_pro_text` with width 416, which clips the last row (it takes the rest) and a word wider
    than the row with an ellipsis; it is centred in x + 32..x + 448 by the smaller of its width and 416. The text:
    - Needs you: `pod_model_asks`;
    - Working: `a->activity`;
    - Done and Failed: the recap's first line (`a->recap + a->line_at[0]` when `recap_lines`);
    - Resting and Offline: none.
  - **Chip:**
    - a pill 60 px high, radius 30, top at y 372, centred on x + 240;
    - width = 2 + 24 + 14 + 12 + text + 24 + 2, at most 432 (the text is clipped to fit);
    - a 2 px border in the state colour at 0x55/255 over the fill (precomputed);
    - the fill is `#1D1D05` for Needs you and black otherwise;
    - a 14 px disc in the state colour, 26 px in from the pill's left edge, then the text in `mx_sb_30` in the state
      colour, 12 px after the disc.
  - **Chip text:**
    - Needs you: `Needs you`.
    - Working:
      - with a verb, `<a->verb> · <clock>`; without one, `Working · <clock>`;
      - clock = `pod_fmt_elapsed(pod_agent_secs(a, now))`.
    - Failed: `Failed · <age> ago`, or `Failed`.
    - Done: `Done · <age> ago`, or `Done`.
      - age = `pod_fmt_age((now − a->act_ms) / 1000)`;
      - the word stands alone for `now` or `!a->has_act`.
    - Resting: `Resting`. Offline: `Offline`.
  - **Hit:** one per cell, (x, 0, 480, 480), carrying `a->id`.
- **Right column:**
  - a 2 px `#16161C` line at x 1744;
  - with two or more pages, 18 px dots at left 1822 and top 240 − (36 (n − 1) + 18)/2 + 36 i;
  - the current page's dot is `#EAEAF0`, the others `#3A3A44`;
  - a page whose `asking_pages` bit is set gets a 3 px `#E5E510` ring (radius 13 to 16 from the dot's centre, black
    between);
  - no bell and no badge (decision D).
- **Redraw time:** the minimum, over the cells, of `pod_pet_next_beat_ms(engine, scene, now, 0)` and, for a working
  cell, `pod_agent_timer_ms(a, now)`. It is at least 1.

- [ ] **Step 1: Write the test.**
  - **Geometry:**
    - a page of [asking claude, asking codex, working claude] has three rail runs at y 0 and x 280, 768, 1256, the
      first two in wait and the third in lavender;
    - no "?" tile: no run of the old tile's `#F4F4F6` starts at (596, 40) or (1084, 40);
    - three hits with the agents' ids;
    - a cell whose engine is `zz-unknown` (no pet, no logo) has runs inside the 72 px box centred on (x + 240, 160):
      the default mark;
    - `max_view_hit(&hits, 300, 240)` is the first id, and `(270, 240)` and `(1800, 240)` are NULL.
  - **Chip texts:**
    - working with verb `Editing` and 222 s is `Editing · 3:42`; with no verb it is `Working · 3:42`;
    - Done at 120 s is `Done · 2m ago`, at 30 s `Done`;
    - Failed at 300 s is `Failed · 5m ago`;
    - Resting is `Resting`, Offline `Offline`.

    Check these through a test-only `max_view_chip_text(const max_screen_t *, int cell, uint32_t now, char *out, size_t n)`,
    declared in `max_view.h` and used by the view itself.
  - **Details:** Needs you shows the question, Working the activity, Done the recap's first line, Resting none.
  - **Dots:**
    - pages 3 on page 1: three dots, the middle one `#EAEAF0`, with a ring around dot 0 when `asking_pages == 1`;
    - one page: no dot runs right of x 1746.
  - **"1 agent"** for a list of one.
  - **Hits after a reorder:**
    - draw page 0, then overwrite the model's agents in place (swap the first two `pod_agent_t`s the cells point
      at, as a new list would), without redrawing;
    - `max_view_hit` still gives the id drawn at that point: the hits hold copies of the ids.
    - M4's test covers the other half: the feed keeps the page across a reorder.
  - **Redraw time:** a page with a working cell returns at most the ms to that clock's next second (≤ 1000); a page
    of resting cells returns the smallest `pod_pet_next_beat_ms` of its cells, which the test computes the same way.
  - **Review Focus 2:** a 39-byte name, a 320-byte question, a 63-byte verb at 86399 s (`23h 59m`) and a 23-byte app
    name keep every run of the cell inside x + 24..x + 456, and the app name inside 40..260.
  - **Review Focus 3:** three asking Claude pets, 32 agents (11 pages, every page asking) and 8 dots:
    after the frame `s.count < HT_RUNS`, so no run was dropped (a full scene drops runs silently).
- [ ] **Step 2: Run red** (the M6 command), then commit `Max: test the Overview cells, chips, dots and hits (red)`.
- [ ] **Step 3: Implement.** Step 4: Run green, then commit
  `Max: the Overview: three cells, their chips, the page dots and the hits`.

---

### Task M8: Host runner and the 1920 x 480 goldens

**Depends on:** M1, M2, M5, M7 (it runs their tests and renders through the final feed and view), P2, P3 (the font and
icon tests). **Effort:** high.

**Files:**
- Modify: `MAX/test/run.sh`, `MAX/test/golden.sh`, `MAX/test/max_render.c`, `MAX/test/golden.txt` (re-recorded).
- Delete: `MAX/test/test_max_m0.c`, `MAX/test/test_max_m0_scene.c`.

This task owns every `run.sh` and `golden.sh` line, so M1-M7 and P2-P3 share no file. It does not touch `max_m0.*`
(M9 deletes them).

- [ ] **Step 1: `run.sh`.**
  - Keep the `test_max_turn` (both ways) and `test_board_max` blocks.
  - Drop the two M0 blocks.
  - Bake `max_fonts.c` next to `pro_fonts.c` (`gen_fonts.py --max --out "$out/max_fonts.c"`).
  - Add, each commented:
    - `test_max_gesture`, `test_max_beat`, `test_max_feed` and `test_max_view`, with M1-M7's compile lines;
    - the stack guard on `max_view.c`, `max_feed.c` and `max_gesture.c`, which run on the render and touch tasks;
    - `python3 "$here/test_max_fonts.py"` and `python3 "$here/test_max_icons.py"` (which runs
      `gen_app_icons.py --max --check`).
- [ ] **Step 2: `max_render.c`.**
  - `max_render <unlinked|empty|page1|page2> <out.ppm>`. The scene comes from `max_feed` (fed through its functions)
    and `max_view` at a fixed `now_ms` of 1000000. Keep M0's PPM writer.
  - The fixture, fed in daemon order: app row `{orca, "Orca", count 6}`, shown `orca`, `machine_view` true.
    1. `fix-login` (claude), question `Keep the Safari 15 cookie fallback, or delete it?`.
    2. `rate-limiter` (codex), question `Limit by user or by IP?`.
    3. `auth-refactor` (claude), started at now − 222000, verb `Editing`, activity `session.ts`.
    4. `flaky-e2e` (claude), started, then a live summary at now − 120000 with recap `Fixed the flaky login test.`.
    5. `migrate-db` (codex), started, then a restore summary with recap `Migration stopped at step 3.`, then `error`
       at now − 300000.
    6. `docs-pass` (claude), no event.
  - `unlinked` has no link-up. `empty` is linked with the app row and an empty list. `page1` is page 0, and `page2`
    is page 0 after `max_feed_turn_page(+1)`.
- [ ] **Step 3: `golden.sh`.** Same flags; it links what `test_max_view` links plus `max_feed.c` and `max_render.c`,
  and renders the four screens. The header comment names the screens.
- [ ] **Step 4: Record and check.** When the PM says the Mac is free:
  - `bash MAX/test/golden.sh --record` writes 4 lines, on macOS arm64 with Pillow 12.1.1;
  - open the four PPMs and compare them with v5's frames;
  - `bash MAX/test/golden.sh --check` prints `golden: 4 screens match`;
  - `bash MAX/test/run.sh` passes.

  Commit `Max: host runner and goldens for M1's screens`.

---

### Task M9: The IDF build, `max_app.c` and `app_main.c`

**Depends on:**
- P1: the Max build sets `CABLE_BOARD` and `CABLE_HELLO_OTA`;
- P2 and P3: the bake and the icons;
- M1, M2, M5 and M7: the APIs it calls;
- M8: its `run.sh` and `golden.sh` stop building `max_m0.*`, so deleting them here leaves every commit's host suite
  green.

**Effort:** xhigh (concurrency: three tasks and a lock).

**Files:**
- Create: `MAX/main/app/max_app.h`, `MAX/main/app/max_app.c`
- Modify: `MAX/main/app_main.c`, `MAX/main/CMakeLists.txt`, `MAX/CMakeLists.txt`, `MAX/sdkconfig.defaults`
- Delete: `MAX/main/app/max_m0.{c,h}`, `MAX/main/app/max_m0_scene.{c,h}`

**Interfaces:**
- **`max_app.h`:** `void max_app_start(void);` and `bool max_app_wait_first_frame(uint32_t timeout_ms);`.
- **`max_app.c`** (log tag `max`) holds these:
  - **State:** `static EXT_RAM_BSS_ATTR pod_model_t s_model`, a `max_feed_t`, a `SemaphoreHandle_t` mutex,
    `max_hits_t s_hits` (the last drawn), and two `EXT_RAM_BSS_ATTR ht_scene_t` (A/B, as M0).
  - **Every `pro_app_api.h` callback:**
    - `link`, `link_hint`, `agents`, `apps`, `apps_switch`, `library`, `turn`, `turn_stats`, `summary`, `question`,
      `question_close`, `needs_on` and `needs` take the lock, call their `max_feed_*` with `now_ms`, release the lock
      and notify the render task (`xTaskNotifyGive`);
    - `set_brightness` calls `pro_display_set_brightness(level)` and logs `backlight <level>`;
    - `swarms`, `context`, `notif_replace`, `notif_seen`, `focus`, `needs_text`, `clarify_result`, `voice_result` and
      `machines` take nothing;
    - `begin_update_gate` logs `update offer refused (no update screen until M5)` and returns false;
      `end_update_gate` does nothing; `note_update` logs `update confirmed`.
  - **The Pro's other hooks:**
    - `const board_t *board(void)`, with only `.name = "harness-max"`;
    - `bool pro_voice_open(void) { return false; }`;
    - the four `fw_update_ui_*`, which log `update ui begin|pct <n>|restarting|failed` (numbers only).
  - **The render task** (core 1, 24576 B stack, priority 5, under the task watchdog):
    - Wait for a notification, or for `next_ms` (from `max_view`, capped at 1000 ms so the sweep and heartbeat run).
    - Then, under the lock:
      - `pod_model_clock`;
      - `max_feed_library_due` (keep its offset and request);
      - `max_feed_screen` and `max_view` into the back scene;
      - copy the hits into `s_hits`.
    - Release the lock, then send the library request if one is due (`pro_cable_request_library`), and record the result
      under the lock with `max_feed_library_sent`.
    - Present against the front scene (`pro_frame_present`) and swap; the first frame unblocks
      `max_app_wait_first_frame`.
    - Feed `max_beat_frame`. When `max_beat_due`, fill `max_vitals_t` and log the line:
      - M0's numbers;
      - `session = pro_cable_connected()`, `seq_gaps = pro_cable_seq_gaps()`;
      - `corrupt`, `discarded`, `isr_rx` and `ring_drop` from `cable_link_stats()`.
  - **The touch task** (core 0, 6144 B stack, priority 4, every 10 ms, under the task watchdog):
    - `pro_touch_poll`, then `max_gesture`.
    - On `TAP`: under the lock, `max_view_hit(&s_hits, tx, ty)` is copied into a local id. After the lock,
      `pro_cable_send_open(id, NULL, false)`, which logs `open sent` or `open not sent (link busy)`; no id is logged.
      An open the daemon refuses is recorded by the daemon's own log (`cable: agent.open → failed`); the device
      handles no `toast` in M1 and `pro_cable.c` is not widened for it (PM decision 10 on the plan).
    - On `NEXT`/`PREV`: under the lock, `max_feed_turn_page(±1)`; on true, log `page <p+1>/<n>` and notify the render task.
- **`app_main.c`**, in order:
  1. `board_max_hold_coprocessor()`;
  2. `last_words_boot()`;
  3. `board_max_describe(held)` and the chip line (M0's);
  4. `config_store_init()`;
  5. `max_i2c_bus()` (abort as M0);
  6. `pro_display_init()`;
  7. `pro_display_set_brightness(config_load_brightness())` with `backlight <level>`;
  8. `pod_model_random(esp_random)`;
  9. `max_app_start()`, then `pro_cable_start()`;
  10. the Pro's `fw_confirm_*` loop (`PRO/main/app_main.c:67-78`) with `max_app_wait_first_frame(10000)`,
      `pro_app_note_update()`, and `fw_no_frame()` on timeout;
  11. `vTaskDelete(NULL)`.

  The M0 touch dot, its log line, the backlight sweep and `max_m0_*` go.
- **`MAX/main/CMakeLists.txt`** (spec §4 "Build"):
  - `SRCS` adds `app/max_app.c`, `app/max_feed.c`, `app/max_view.c`, `app/max_gesture.c`, `app/max_beat.c` and
    `app/max_app_icons.c`;
  - from `${PRO_MAIN}`: `cable/pro_cable.c`, `cable/cable_link.c`, `cable/cable_frame.c`, `cable/cable_features.c`,
    `cable/cable_json_guard.c`, `cable/cable_machines.c`, `cable/cable_scroll.c`, `cable/hello_pace.c`,
    `pod/pod_model.c`, `pod/needs.c`, `pod/pod_pet.c`, `pod/pets.c`, `pod/pets_ask.c`, `pod/pets_codex.c`,
    `pod/engine_logos.c`, `pod/pod_shared.c`, `pod/pod_time.c`, `sys/config_store.c`, `sys/device_mac.c`,
    `sys/fw_update.c`, `sys/last_words.c` and `sys/crash_record.c`;
  - it drops `app/max_m0*.c`;
  - `INCLUDE_DIRS` adds `${PRO_MAIN}/sys`, `${PRO_MAIN}/cable` and `${PRO_MAIN}/pod`;
  - `REQUIRES` adds `json`, `nvs_flash`, `app_update`, `esp_app_format`, `esp_partition`, `hal`, `mbedtls` and
    `esp_driver_usb_serial_jtag`;
  - the compile definitions add `CABLE_BOARD=\"max\"` and `CABLE_HELLO_OTA=0`;
  - a second `add_custom_command` bakes `${CMAKE_BINARY_DIR}/max_fonts.c` with `gen_fonts.py --max`, with `DEPENDS`
    on the script and the three Inter TTFs, and `target_sources`;
  - `pro_fonts.c` stays.
- **`MAX/CMakeLists.txt`:** before `include(project.cmake)`, set `EXTRA_COMPONENT_DIRS` to
  `${CMAKE_CURRENT_LIST_DIR}/../../harness-pro/firmware/components/esp_driver_usb_serial_jtag`. The comment says it is
  the Pro's patched driver with the `isr_rx`/`ring_drop` counters, and that `wdt_pc` and `c5_hold` stay out (the
  factory bootloader, M5).
- **`MAX/sdkconfig.defaults`:** the console block becomes the Pro's three lines (`CONFIG_ESP_CONSOLE_UART_DEFAULT=n`,
  `CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y`, `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y`). Its comment: logs are framed during a
  session and plain text when nobody listens (`cable_link.h`).

**Test first:** none can run here: IDF-only. The decisions are in M1-M7's tested code. CI's `max-firmware-build` builds
it and checks `ota_0`, and the PM's bench runs it. One commit.

- [ ] **Step 1:** Write the files above.
- [ ] **Step 2:** Check by reading:
  - each `SRCS` path against the tree;
  - every `pro_app_*` in `PRO/main/pro_app_api.h` is defined once in `max_app.c`;
  - every function `max_app.c` and `app_main.c` call against M1-M7's Interfaces and the Pro's headers;
  - `grep -n "pro_cable_" MAX/main/app/max_app.c` shows none inside a locked region.
- [ ] **Step 3:** When the PM says the Mac is free, run `bash MAX/test/run.sh`. It still passes without `max_m0.*`.
- [ ] **Step 4: Commit:** `Max: M1's build: the Pro's cable and Pod model, the feed, the Overview, touch and the heartbeat`.

---

### Task M10: CI planner: the Pro files M1's builds read

**Depends on:** M8 (`run.sh`, `golden.sh`), M9 (`main/CMakeLists.txt`). **Effort:** xhigh (the planner gates every
merge; a change to it gets two independent security reviews).

**Files:**
- Modify: `scripts/ci-plan.py`: the `"max"` tuple, lines 442-451.
- Test: `scripts/tests/test_ci_plan.py` (`test_every_pro_file_the_max_builds_read_selects_max`, line 312).

- [ ] **Step 1: Run red:** `python3 -m unittest scripts.tests.test_ci_plan.SelectionTests.test_every_pro_file_the_max_builds_read_selects_max`
  from the repo root. After M8 and M9 it fails on the new reads (`main/cable/pro_cable.c`, `main/pod/pod_model.c`, ...).
  Extend the test:
  - `devices/harness-pro/firmware/components/esp_driver_usb_serial_jtag/src/usb_serial_jtag.c` selects `max`, since the
    top-level `MAX/CMakeLists.txt` (`EXTRA_COMPONENT_DIRS`) is not scanned by `max_build_reads`;
  - `devices/harness-pro/firmware/scripts/gen_app_icons.py` selects `max`.

  Commit `CI: test that the Pro files Harness Max M1 builds select the Max's jobs (red)`.
- [ ] **Step 2: Implement.** The tuple lists, file by file as M0 did, every path `max_build_reads` returns for the M1
  tree, plus `scripts/gen_app_icons.py` and the prefix `components/esp_driver_usb_serial_jtag/`. Print the reads with a
  one-off `python3 -c` that imports the test module. Update the comment above the tuple. In `test_ci_plan.py`, the
  example Max path `devices/harness-max/firmware/main/app/max_m0.c` (lines 295-310 and 1910-1921) becomes
  `.../main/app/max_app.c`, since M9 deleted `max_m0.c`.
- [ ] **Step 3: Run green** with the Step 1 command. When the PM says the Mac is free, also run
  `python3 -m unittest discover -s scripts/tests -p 'test_*.py'`. Commit `CI: Harness Max M1's Pro reads run the Max's jobs`.

---

### Task M11: README for M1

**Depends on:** M8 (the test commands), M9 (the build and log lines). **Effort:** medium.

**Files:** Modify `MAX/README.md`.

**Test first:** none (docs). One commit.

- [ ] **Step 1:** Update the README:
  - **What M1 is:** the hello, the Overview, Not connected and No agents yet. What it leaves out: the spec's "Out of
    scope".
  - **The new files,** one line each; the M0 lines naming `max_m0.c` and `max_m0_scene.c` go.
  - **Host tests:** `bash test/run.sh` and `bash test/golden.sh --check|--record` (four screens).
  - **The console:** it is now on the USB-Serial-JTAG. Flashing and monitoring stay the PM's.
  - **The M1 log lines:** `backlight <level>`, the `alive` line with its cable numbers, `open sent`,
    `open not sent (link busy)`, `page <p>/<n>` and `update offer refused ...`.
  - **A Bench M1 section,** with each Verification D item "not measured yet".
- [ ] **Step 2: Commit:** `Max: README for M1: the cable, the Overview, host tests, log lines`.

---

## PR 2 Verification

**A. Local, at the final commit (no device; when the PM says the Mac is free)**
- `bash MAX/test/run.sh` passes. It covers the turn (both ways), touch, beat, feed and view, the board, the font and
  icon tests, and the icons `--check`.
- `bash MAX/test/golden.sh --check` prints `golden: 4 screens match`.
- `bash PRO/test/run.sh` passes. `python3 PRO/test/test_pro_hello.py` prints both cases.
- From `PRO/`, `PRO_FONT=fonts/LiberationSans-Regular.ttf bash test/golden.sh --check` matches. Both
  `git diff origin/main -- devices/harness-pro/firmware/test/golden*.txt` and
  `git diff origin/main -- devices/harness-pro/firmware/main/pod/app_icons.c devices/harness-pro/firmware/main/pod/app_icons.h`
  are empty.
- `git diff origin/main --stat -- devices/harness-pro` lists only `main/cable/pro_cable.c`, `scripts/gen_fonts.py`,
  `scripts/gen_app_icons.py` and `test/test_pro_hello.py`. Nothing under `main/audio/` or `main/board/`.
- `python3 PRO/test/test_tree_isolation.py`, `test_fonts.py` and `test_app_icons.py` pass.
- `python3 -m unittest discover -s scripts/tests -p 'test_*.py'` passes.
- `python3 scripts/local-checks.py --run` from a clean tree is expected to print `No local check is required.`. Paste
  its output into the PR body.

**B. PR CI (automatic; no run by hand)**
- `firmware-checks`, `pro-firmware-build`, `pro-golden`.
- `max-host-checks`, `max-firmware-build` (the image fits `ota_0`; its size is printed), `max-golden`.
- `process-checks`, `cross-read-scan` (`scripts/ci-plan.py` changed), `ci/required`.
- Mark the PR ready before the final push. The `scripts/ci-plan.py` change gets two independent security reviews.
  Merge with `make merge-pr`, after PR 1.
- No workflow runs the bench, and none is proposed: it needs Diego's board on the desk.

**C. The PM, before merge: the Pro is unchanged (no flash)**

In `PRO/`, with ESP-IDF 5.5.4, the PM runs `idf.py -B build -DPROJECT_VER=0.0.99-pod build` twice:
- at `origin/main`;
- at the final head.

Compare:
- the size of `build/harness_pro.bin` (the same);
- `riscv32-esp-elf-objdump -d` of `build/esp-idf/main/CMakeFiles/__idf_main.dir/cable/pro_cable.c.obj`. The disassembly
  is identical, since the seam's constants fold away.
- `build/pro_fonts.c`, byte for byte (`cmp`), since `gen_fonts.py` with no flag is unchanged.

The numbers go in the PR body.

**D. The PM's bench, on Diego's board, at the final firmware head (spec Done-when 8)**

It needs Diego himself, for his board and his eye on the glass and on Desktop. Each flash needs the PM's go.

*Isolation (the repo has no bench guide; PM decision 8 on the plan):*
- **Daemon:** a dev daemon built from `origin/main` at or after PR 1's merge commit, not Diego's daily daemon. It has
  its own state directory and ports, and no production backend (signed out, or a test account).
- **The Max's port, beside Diego's daily daemon** (existing mechanisms only, checked in the code on 2026-12-07):
  - The dev daemon opens only the Max: `HARNESS_DIAL_SERIALS=<the Max's USB serial>` (an allow list of USB serials,
    `cableFleet.ts:245`; a port with no serial is skipped while it is set), with its own `ADAPTER_DATA_DIR`,
    `HARNESS_AUTH_DIR` and `PORT` (not 18473), e.g.
    `ADAPTER_DATA_DIR=$T/data HARNESS_AUTH_DIR=$T/auth PORT=28473 HARNESS_DIAL_SERIALS=<serial> node --import tsx cli/src/cli.ts start`
    from the dev checkout's `cli/`. The serial is the one `ioreg` shows for the Max (`USB Serial Number`).
  - The daily daemon (0.7.x) has no deny list. Two ways, the PM chooses with Diego:
    1. **Diego's OK to touch his daemon:** `HARNESS_DIAL_SERIALS=<his other devices' serials>` in the file his
       daemon's `HARNESS_ENV_FILE` names, then a restart of his daemon (in every 0.7.x). It then leaves the Max alone;
       a device he plugs in later whose serial is not listed is ignored until the line is removed.
    2. **Without touching it:** whichever daemon opens the Max first holds it (`lsof` check before open, `O_EXLOCK` on
       macOS), so the dev daemon is started before the Max is plugged in. A replug, a board reset or a dev-daemon
       restart can hand the port to the daily daemon; the bench then stops, the PM restarts the dev daemon, and
       replugs.
  - Not usable: the flasher's `~/.harness/flasher/flashing` flag (read only by `harness start --if-down`) and the
    verdicts file `dial-ports.json` (never applies to a board that greeted as a dial).
  - Otherwise (PM, 2026-12-07): the bench waits for a CLI release with PR 1 and uses Diego's daemon, with his OK.
  - Shared between the two daemons whatever is chosen: `~/.harness/devices` (pets) and `hook-routes`.
- **Agents:** two or more, made for the bench in a scratch folder, under a test engine login, never Diego's own work
  sessions. One runs a long turn (for example, a prompt that runs a 10-minute loop of short shell steps), so its chip
  and activity keep moving.
- **Desktop:** a dev build from `main` at or after PR 1, pointed at that daemon.
- If the port is busy, the PM frees it by its own procedure.

Steps:

1. **Build and flash.** Build with `idf.py -B build -DPROJECT_VER=0.0.99-dev build`. Record the size and the % of `ota_0`.
   Flash as in M0.
2. **Boot, before any daemon.** On the USB-Serial-JTAG console, as plain text:
   - M0's `board:` and `coprocessor` lines, the `chip=` line, `glass up` and `GT9271 @ 0x5D`;
   - then `max: backlight 220`, or the stored level;
   - no `Guru Meditation`, `abort()` or second `rst:` over the whole bench.

   Diego sees the 120 px Harness tile and `Not connected`, centred.
3. **Done-when 1 and 2, from the daemon log:**
   - `cable: dial <mac> on fw 0.0.99-dev proto 3 hw harness-max board max swarms members-v1 ...`, with no `ota` among
     the capabilities;
   - `cable: not offering firmware — board "max" has no image channel` once.

   From the device's dial log (framed during the session), every 10 s:
   `max: alive ... session=1 seq_gaps=0 corrupt=<n> discarded=<n> isr_rx=<n> ring_drop=0`.
4. **10 minutes with an agent working:**
   - `seq_gaps` stays 0, and `ring_drop` stays 0. Record the first and last `isr_rx` and `discarded`.
   - Any `resync` the daemon logs is recorded with its time.
5. **Done-when 4 and 5, on the glass:**
   - the Overview shows the bench agents, three to a page;
   - the app column shows the front app, its count and dots;
   - asking, working, done and resting agents show their rails, chips and pets as v5;
   - the working chip's clock ticks once a second;
   - a left swipe on the cells shows the next page and logs `max: page 2/<n>`;
   - with the agents closed in that app, `No agents yet`.
6. **Done-when 6:** Diego taps a cell. The device logs `max: open sent`, and that agent comes to the front on the Mac.
7. **Unplug and replug:** `Not connected` while unplugged, and the Overview again within a few seconds of the replug.
8. **Done-when 3, Desktop:**
   - Devices lists the bar as `Harness Max`;
   - its settings show Brightness alone;
   - moving Brightness changes the bar's light, and the device logs `backlight <level>`.
9. **The bench's numbers** (size, % of `ota_0`, the `alive` lows, `isr_rx`, `discarded`) go to an implementer. In one
   commit, they are written into the README's Bench M1 section.

**What Diego should see:** the bar shows the computer's agents with their pets, three at a time. A yellow rail and the
pet's own "?" bubble mark the ones that need him, and the working one's clock ticks. A tap brings the agent up on the Mac. Unplugged, it
says Not connected.

## Open questions (for the main session)

None. The PM answered all ten on 2026-12-07 (spec, "Decisions of the PM on the plan"); the tasks above follow them.
For the bench, the PM chooses with Diego between the two ways in Verification D.
