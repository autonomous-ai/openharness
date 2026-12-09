# Harness Pro: the Inbox mode (#4962) Implementation Plan

> **For agentic workers:** carry this plan out as [docs/joining.md](../joining.md) phase 3 says, one task at a time.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A second mode for the Harness Pro, Inbox, set per device from the Harness Device menu. It shows only the
agents that need the person, one page each, and lets the person talk to any agent from Talk. Pets stays the default.

**Architecture:** There are three parts. Each is its own branch, issue and pull request, built by its own builder:
- **(a)** The daemon's devices process (`cli/src/cable`, `cli/src/services/devices.ts`, `cli/src/devices`). It adds
  the `screen` setting, a `clock` frame, a `recents` frame and `app` on a P4 board's Needs you rows, and it sends a
  P4 board's voice to the agent the board names. Builder07, `feat/4962-inbox-daemon`.
- **(b)** The Pro firmware. It adds the mode, its views, its navigation and the held switch. Builder06,
  `feat/4962-pro-inbox-mode` (this checkout).
- **(c)** The Harness Device app. It adds the Screen ▸ Pets / Inbox menu. A Mac Studio builder,
  `feat/4962-inbox-device-app`.

The parts meet only on the wire contract below, so they are built side by side and each stands alone: its own tasks,
files, tests, Verification and local gates. No file in `cli/src/architecture.coreFiles.txt` changes.

**Tech Stack:**
- (a) TypeScript on Node 22, tested with vitest.
- (b) C11 on ESP-IDF 5.5.4 (cJSON), with host tests in `test/run.sh`, Python replays and golden hashes.
- (c) Rust with Tauri, tested with `cargo test`.

**Spec:** [docs/plans/2026-12-09-pro-inbox-mode-design.md](2026-12-09-pro-inbox-mode-design.md) (approved, with every
answer in its Decisions D14–D22). Read it with this plan. The spec's pixel numbers are final. Where the spec gives no pixels, mockup v7 does. It is read-only, at
`/Users/macstudio5/harnesses/worktrees/openharness/rapid-sparrow/devices/harness-pro/mockup/inbox-mode/index.html`.

## Global Constraints

- Copy: only the copy D6 approves: Talk, Recents, Working, Done, All clear, the date line, and "N working · N done".
  The Apps and Tabs section labels are on v7's approved screens. The menu copy is **Screen ▸ Pets / Inbox**. The
  unlinked empty screen reuses today's Pets hint lines (D22c), and an offline member adds no words (D22b). Any other
  visible word goes to the leader, who takes it to Diego.
- Pro only (D13). The Max and the round dial do not change in behaviour, and none of their goldens change. The Max
  builds the shared Pro sources with `CABLE_SCREEN_MODES=0` (part b).
- Every Inbox screen is pure black, `#000` (`PH_AGENT_BG`), with no warm ground anywhere (D1). The Pro draws no alpha:
  every rim, grey and fade is a colour mixed in advance over black.
- Gestures use the Pets mode's zones and distances: `POD_BOTTOM_Y` 620, `POD_BAR_H` 72, 80 px of travel, vertical
  dominant, and a sideways page turn of 60 px or a flick (D4).
- Measures name outcomes and counts only, never an agent's name or id or any prompt text. Each one has a test that
  checks the line's shape and that none of those appears in it.
- Bounds:
  - `TalkedLog` holds at most 64 agents.
  - A `recents` frame holds at most 10 items, at most 480 JSON tokens (the Pro's guard is 512) and at most 2,048 B.
  - `ht_needs_t` stays under 4,096 B.
  - The fonts stay under the 900 KB cap.
- Daemon specs use no fixed sleeps: fake timers, or the existing `until` helpers in e2e.
- Firmware fonts, icons and goldens are generated with Pillow 12.1.1, the version CI pins (`.github/workflows/ci.yml`,
  `pro-golden` on macos-15), from the virtualenv in part (b)'s Setup; never the system Python.
- Core rule: no file in `cli/src/architecture.coreFiles.txt` changes. Checked for every file below.

## Review Focus

1. A Pro's voice (a Talk pick in the Inbox mode, an agent room's Talk in the Pets mode) and a Max's must reach the
   agent the board names, not the window's focused one, while a round dial keeps following the window. A7 tests each
   board with the window focused on another agent.
2. A Recents agent outside the ring must not be popped by `pod_nav_sync`. Listening in the Inbox mode is an overlay,
   not a TALK frame (B8 test `needs_listen_survives_sync`).
3. A mode switch that arrives during a Reply or a Talk voice must leave the voice whole and apply when the voice ends,
   with the latest switch winning (B10 replays).
4. The Pets mode must stay pixel for pixel and gesture for gesture as it is. Every existing golden must be unchanged
   (B5–B7), and `pets_gestures_unchanged` (B9) replays today's journey after a switch round trip.
5. Old pairings must degrade quietly:
   - An old daemon with new firmware sends no `recents`, so the Recents section is hidden. B7 renders
     `needs:talk:norecents`.
   - An old Pro reports no `screen`, so a `screen` write is refused (A1) and the menu hides the item (C2).

---

## Wire contract (shared by all three parts)

Every part's brief carries this section whole; no part reads another part's code. On the cable, part (a) sends and
part (b) reads; `devices/harness-pro/docs/cable.md` records it in B2. On the watch, part (a) writes and reads, and
part (c) reads and writes.

**Cable (a ↔ b):**

| Frame / key | Shape | Notes |
|---|---|---|
| Pro `hello` | adds `clock: "v1"`, `recents: "v1"` | Only when `CABLE_SCREEN_MODES` is 1 (the Pro). The Max's hello is unchanged. |
| Pro `settings` (in `hello` and `settings.state`) | adds `screen: "pets" \| "inbox"` | From NVS. A Pro with no stored key reports `"pets"`. |
| `settings.set` | may carry `screen: "pets" \| "inbox"` | Another value is ignored. |
| `{t:"clock", epochS, offsetMin, h24}` | `epochS` is integer UTC seconds. `offsetMin` is minutes east of UTC, `-new Date().getTimezoneOffset()`, in −720..840. `h24` is a boolean. | Local time = `epochS + offsetMin × 60`. Sent at session up, every 600 s, and when the offset changes. |
| `{t:"recents", items:[{id, name, engine, host, state, ageS}]}` | ≤ 10 items, newest first | See the bounds below. Sent at session up and on change, at most once a second. |
| `needs` items | add `app`: an app id as the `apps` frame names it (`pagesOf(agent)[0]`, ≤ 15 B), or `""` when the agent is unknown | Only to a P4 board (`seqOn`, the Pro and the Max; the Max ignores it). The round dial's frames stay byte for byte as they are (D15). |

The bounds on each `recents` item:

| Field | Bound |
|---|---|
| `id` | ≤ 47 B. A longer id is left out of the frame. |
| `name` | `dialText(name, 39)` |
| `engine` | ≤ 11 B |
| `host` | The app id the `apps` frame uses (`pagesOf(agent)[0]`), ≤ 15 B. |
| `state` | `needs` for needs-you, `working`, `done` for done and error, `idle` for idle. |
| `ageS` | 0..86400 |

The voice path changes in one way, and `voice.begin` keeps its shape:
- For a device whose hello says `swarms: "members-v1"` (the Pro and the Max), the daemon never swaps a voice's
  `agentId` for the window's focused agent (`appFocus`), in either Pro mode: the board sends the agent it shows. A round
  dial keeps today's swap (D21).
- An `agentId` outside the ring is already accepted today, because `capsOf` and `voiceRefusal` read the registry and
  `sendTurn` routes by id. Nothing else changes for it.

**Watch (a ↔ c):** the `harness device watch` line may carry `"screen":"pets"|"inbox"` (from the primary dial's
reported settings; any other value is left out), and the watch's stdin takes the line `{"screen":"pets"|"inbox"}`. A
refused change prints `screen: <CODE>` on stderr.

## What the code read settled (for the leader)

1. **Routing (spec (a)4) and the window-focus swap (D21).** Today `voice.begin` with an id outside the ring is not
   refused. The swap in `cableSession.ts` (the `plain`/`focused` lines in the voice.begin handler) replaces any plain
   voice's `agentId` with `appFocus()` whenever the device is on the window's Harness tab, so an Inbox Recents or tab
   pick would reach the window's focused agent. **The Pets mode has the same fault:** its Talk starts only from an
   agent's room (`pod_nav.c`, `POD_A_TALK`) and names that agent, but the room and the window part whenever
   `pod_nav_follow` does not follow the window: an agent the Pro has no row for (Hachi, another tab's agent), a dropped
   focus echo, or an `agent.open` still in flight or refused. The words then go to the window's agent while the Pro's
   listening screen names another. The recorded spec `a voice with no replyId is what it was` pins exactly that for a
   Harness Pro (`agentId: 'a1'` sent to `a2`). The Max says the same `swarms: 'members-v1'` and talks to the page it
   shows (`max_app.c` `start_talk`), so it has the same cause. A7 fixes all three by device kind, not by mode: no
   swap for a device that says `members-v1`; the round dial, which mirrors the window, keeps it.
2. **A Harness agent's typed prompts (spec (a)3, third bullet; D14, accepted).**
   - The devices process cannot tell them apart. A Harness agent's `turn_started` reaches it through `toCable` with no
     starter (`services/devices.ts`, "Only the core knows who started the turn").
   - `core/main.ts` `onObserved` forwards hooks only for paneless agents.
   - So Recents counts a Harness agent only when the Pro or a dial spoke to it (voice sent, A6). The library's last
     activity fills the rest (D17). No core change.
3. **The local gate.** `services/devices.ts` is under the `src/services/` 100 % per-file gate.
   `python3 scripts/local-checks.py --list cli/src/services/devices.ts …` prints `cli-core: npm run test:core (cwd cli,
   macos)`. Part (a) records a `cli-core` receipt (leader: yes), run on this Mac Studio. All logic goes in new
   `cli/src/cable/` files, and `devices.ts` only wires it.
4. **There is no screen fade on the Pro today.** The compositor redraws, and `POD_FADE` is a list-edge gradient. A
   switch redraws at once (D19).
5. **The Pro's needs rows keep no age.** `handle_needs` checks `ageS` and drops it. The daemon's frame key leaves ages
   out, so an age-only change sends nothing. The Pro stores `ageS` and the time it got it (B3, leader: yes).
6. **Pillow 12.1.1 needs Python 3.10 or later.** CI pins `pillow==12.1.1` (the goldens' baseline); this Mac Studio has
   only Apple's `/usr/bin/python3` 3.9.6, for which no Pillow 12 wheel exists (`pip download pillow==12.1.1` finds
   none). See open question 1.

## Order, branches and merges

- **Parts, builders and branches** (after the go; each part has its own issue, which the leader opens):
  - (a): Builder07, branch `feat/4962-inbox-daemon` from `main`. Tasks A1–A9.
  - (b): Builder06, this checkout's `feat/4962-pro-inbox-mode` (base `main` c46771361d). Tasks B1–B10. This branch
    also carries the spec and this plan, as its first commit, so the (a) and (c) pull requests link them there until
    (b) merges.
  - (c): another Mac Studio builder, branch `feat/4962-inbox-device-app` from `main`. Tasks C1–C3.
- **Each part stands alone.** No task of one part depends on a task of another; each builds and tests against the
  wire contract above, with its own fakes (a: `FakeDial`; b: the host tests' recorded frames; c: the fake CLI).
- **Merges, in any order:**
  - (b) before (a): an old daemon drops the unknown `screen` key in `readSettings`, so it never writes it, and sends
    no `clock` or `recents`; the Pro hides Recents and never picks StandBy.
  - (a) before (b): an old Pro reports no `screen` and declares neither `clock` nor `recents`, so it gets none of
    them; A7's voice fix applies at once to today's Pro and Max.
  - (c) at any time: its item shows only while the device reports `screen`, which needs (a) and (b) both.
- **Release order:**
  1. The CLI, with (a).
  2. The Pro firmware OTA, with (b).
  3. The Harness Device app, with (c).
- **Copy:** the menu words first ship with (c), and so do the `docs/naming-system.md` entry and the design doc's
  menu block (C3).
- **Core check (part a):**
  - None of part (a)'s files is in `cli/src/architecture.coreFiles.txt` (checked against the list: no `cable/`,
    `services/devices.ts`, `devices/client.ts`, `lib/harnessDevices.ts` or `testing/` line). Files checked:
    - `cable/cableSession.ts`, `cable/cableHost.ts`, `cable/cableFleet.ts`, `cable/needs.ts`;
    - `cable/recents.ts` and `cable/dialClock.ts` (new);
    - `services/devices.ts`, `devices/client.ts`, `lib/harnessDevices.ts`, `testing/jsonTokens.ts` (new).
  - No `core/` file is touched.

---

## Part (a): the daemon's devices process

**Platforms:** macOS, Linux and Windows (the daemon). `cli/src/cable/` selects `windows-e2e` x64 in PR CI.

### Task A1: the `screen` setting through the daemon

**Effort:** medium. **Depends:** none.

**Files:**
- Modify: `cli/src/cable/cableSession.ts` (`DeviceSettings`, `readSettings`, `setSettings`, and the `skinReported` gate
  near `hasUiSkin`)
- Modify: `cli/src/lib/harnessDevices.ts` (`deviceSettingsPatchSchema`)
- Test: `cli/src/cable/cableSession.spec.ts`, `cli/src/lib/harnessDevices.spec.ts` (create it if no spec covers the
  schema)

**Interfaces:**
- Produces:
  - `DeviceSettings.screen?: 'pets' | 'inbox'`
  - `deviceSettingsPatchSchema.shape.screen`, a `z.enum(['pets','inbox']).optional()`
  - the session's `reported: Set<'uiSkin' | 'screen'>`, which replaces `skinReported`. It is filled wherever
    `skinReported` was set, and it records each optional key the device's settings carry.

- [ ] **Step 1: List the readers.** Run `rg -n "DeviceSettings\b|uiSkin|readSettings" cli/src desktop/lib`. Check each
  hit ignores or passes on an unknown key (spec Design 5), and record the list in the PR body.
- [ ] **Step 2: Write the failing tests.**
  - `readSettings keeps screen pets and inbox and drops any other value`. A `settings.state` with `screen: 'focus'`
    yields settings with no `screen` key.
  - `a screen write to a device that reported none is refused`. `setSettings({screen:'inbox'})` resolves `false`, no
    frame is sent, and the log holds exactly `cable: screen write refused · not reported`.
  - `a screen write to a device that reported screen goes as settings.set`. The port receives
    `{t:'settings.set', screen:'inbox'}`.
  - The schema test: `{screen:'inbox'}` parses, and `{screen:'focus'}` fails.
  - The existing uiSkin refusal test stays green unchanged.
- [ ] **Step 3: Run them.** Run `cd cli && npx vitest run src/cable/cableSession.spec.ts src/lib/harnessDevices.spec.ts`.
  Expected: the new tests FAIL.
- [ ] **Step 4: Implement it.** `readSettings` takes `screen` only when it is `'pets'` or `'inbox'`. The gate refuses
  a patch naming a key in `{uiSkin, screen}` that is not in `reported`. uiSkin keeps its log line, and screen gets the
  measure line above.
- [ ] **Step 5: Run the tests.** Expected: PASS. Then commit: `Pro Inbox (a): the screen setting through the daemon
  (#4962)`.

### Task A2: the watch carries `screen`

**Effort:** medium. **Depends:** A1.

**Files:**
- Modify: `cli/src/devices/client.ts` (`dialWatchLine`, `dialSetting`, the stdin line parser,
  `harness_device_settings_result` routing, `finish`)
- Test: `cli/src/devices/client.spec.ts`

**Interfaces:**
- Produces:
  - A watch line that may carry `"screen":"pets"|"inbox"`.
  - The stdin line `{"screen":"pets"|"inbox"}`, sent as
    `harness_device_settings {id, patch:{screen}, requestId}`.
  - Failures print on stderr as `screen: <CODE>`.
- `dialSetting`'s signature becomes
  `<T>(key: 'muted' | 'voiceLang' | 'screen', word: 'sound' | 'voice' | 'screen')`.

- [ ] **Step 1: Write the failing tests.**
  - `the watch line carries screen inbox from the primary dial's settings and never focus`. The input has
    `settings: {screen:'focus'}` and the line has no `screen`.
  - `a screen line sends the setting on the socket`.
  - `a screen change answered with an error prints screen: <code>`.
  - `screen has its own slot`: a sound change in flight does not delay a screen change.
  - `the watch's end stops the screen slot's timer`.
- [ ] **Step 2: Run them.** Run `cd cli && npx vitest run src/devices/client.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement it.**
  - The line gate uses `deviceSettingsPatchSchema.shape.screen`, as `voiceLang` does.
  - Add a third slot: `const screen = dialSetting<'pets'|'inbox'>('screen','screen')`.
  - The result goes to `sound`, then `voice`, then `screen`.
- [ ] **Step 4: Run the tests.** Expected: PASS. Commit: `Pro Inbox (a): the watch carries screen (#4962)`.

### Task A3: the `clock` frame

**Effort:** medium. **Depends:** none.

**Files:**
- Create: `cli/src/cable/dialClock.ts`, `cli/src/cable/dialClock.spec.ts`
- Modify: `cli/src/cable/cableSession.ts` (the hello flag, the greeting, the tick)
- Modify: `cli/src/cable/cableHost.ts` (`localClock`)
- Test: `cli/src/cable/cableSession.spec.ts`

**Interfaces:**
- Produces, in `dialClock.ts`:
  - `export interface ClockFrame { t: 'clock'; epochS: number; offsetMin: number; h24: boolean }`
  - `export function clockFrame(nowMs: number, offsetMin: number, h24: boolean): ClockFrame`
  - `export function localOffsetMin(atMs: number): number`, which is `-new Date(atMs).getTimezoneOffset()`
  - `export function hour24(): boolean`, which is true when
    `new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle` is `h23` or `h24`. The
    `hour` option is required, because `resolvedOptions()` leaves out `hourCycle` without it.
  - `export const CLOCK_EVERY_MS = 600_000`
- Produces, on the host: `CableHost.localClock(): { offsetMin: number; h24: boolean }`, through the host interface the
  session already uses, so specs can set both.

- [ ] **Step 1: Write the failing tests.**
  - `clockFrame` gives `{t:'clock', epochS:1796812920, offsetMin:420, h24:true}` for `nowMs = 1796812920_123`.
  - Session tests use fake timers, with the host's `localClock` returning `{offsetMin: 60, h24: true}`:
    - `a hello with clock v1 gets a clock frame after the welcome`, and the log holds `cable: clock · session`.
    - `a hello without clock gets none`.
    - `the clock is sent again after 600 s` (`cable: clock · tick`), and not at 599 s.
    - `an offset change sends at the next tick`: the host returns offsetMin 120, the next tick sends, and the log
      holds `cable: clock · offset`.
- [ ] **Step 2: Run them.** Run `cd cli && npx vitest run src/cable/dialClock.spec.ts src/cable/cableSession.spec.ts -t clock`.
  Expected: FAIL.
- [ ] **Step 3: Implement it.**
  - Add `clockOn = str('clock') === 'v1'`, beside the other hello flags.
  - Send the frame after the welcome.
  - In `tick()`, under `greetedMac !== null`, check `Date.now() - clockAt >= CLOCK_EVERY_MS` first, then the offset.
- [ ] **Step 4: Run the tests.** Expected: PASS. Commit: `Pro Inbox (a): the clock frame (#4962)`.

### Task A4: `TalkedLog` and the recent items (pure)

**Effort:** medium. **Depends:** none.

**Files:**
- Create: `cli/src/cable/recents.ts`, `cli/src/cable/recents.spec.ts`
- Create: `cli/src/testing/jsonTokens.ts`, moving the `jsonTokens` counter out of `cableSession.spec.ts`
- Modify: `cli/src/cable/cableSession.spec.ts`, to import the counter

**Interfaces:**
- Produces:
  - `export const TALKED_MAX = 64`, `export const RECENTS_MAX = 10`
  - `export class TalkedLog`, with these methods:
    - `stamp(agentId: string, atMs: number): boolean`: true when the order changed.
    - `forget(agentId: string): boolean`
  - `keep(listed: ReadonlySet<string>): boolean`: drops every agent no longer in the registry, and reports whether
    anything went.
    - `entries(): ReadonlyArray<{ agentId: string; at: number }>`, newest first.
  - `export interface RecentItem { id: string; name: string; engine: string; host: string; state: 'needs' | 'working' | 'done' | 'idle'; ageS: number }`
  - `export function recentItems(log: TalkedLog, agents: readonly HostAgent[], nowMs: number): RecentItem[]`
  - `export function recentsKey(items: readonly RecentItem[]): string`, which leaves `ageS` out.
- Consumes: `dialText` and `pagesOf` (`hosts/select.ts`), as they are.

- [ ] **Step 1: Write the failing tests** in `recents.spec.ts`:
  - `a later stamp moves the agent to the front`.
  - `the 65th agent drops the oldest`: the size stays 64 and the first one stamped is gone.
  - `forget removes the agent and reports a change`.
  - `keep drops the agents the registry no longer lists`.
  - `the items list logged agents newest first, then the rest by lastActivityAt, at most 10` (D17); with an empty
    log (after a restart) the items are the 10 most recently active.
  - `an agent no longer listed, or ended, is left out`.
  - `the state maps needs-you to needs, error to done, and idle to idle`.
  - `host is the agent's first page`, with an `iterm` agent nested in tmux giving `iterm`.
  - `an id of 48 bytes is left out`.
  - `names are cut to 39 bytes`.
  - `ageS is clamped to 0..86400`.
  - `recentsKey ignores ageS`.
  - `10 items with 47-byte ids, 39-byte names, 11-byte engines and 15-byte hosts: the frame is at most 2,048 B and at
    most 480 tokens`.
- [ ] **Step 2: Run them.** Run `cd cli && npx vitest run src/cable/recents.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `recents.ts`.** Use a `Map` kept in insertion order: delete and set again on each stamp, and
  drop the first key past 64. This is the `prompted` map's pattern.
- [ ] **Step 4: Run the tests.** Also run `npx vitest run src/cable/cableSession.spec.ts`, which uses the moved counter.
  Expected: PASS. Commit: `Pro Inbox (a): TalkedLog and the recent items (#4962)`.

### Task A5: the `recents` frame on the cable

**Effort:** high. **Depends:** A4.

**Files:**
- Modify: `cli/src/cable/cableSession.ts` (hello flag, greeting, `syncRecents`, tick)
- Modify: `cli/src/cable/cableHost.ts` (`recents()`, `CableHostWiring.recents`)
- Modify: `cli/src/cable/cableFleet.ts` (`syncRecents`)
- Test: `cli/src/cable/cableSession.spec.ts`, `cli/src/cable/cableHost.spec.ts`, `cli/src/cable/cableFleet.spec.ts`

**Interfaces:**
- Consumes: `RecentItem` and `recentsKey` (A4).
- Produces:
  - `CableHostWiring.recents?: () => RecentItem[]`
  - `CableHost.recents(): RecentItem[]`, which returns `[]` without the wiring.
  - `CableSession.syncRecents(force = false): Promise<void>`
  - `CableFleet.syncRecents()`
  - `const RECENTS_GAP_MS = 1000`

- [ ] **Step 1: Write the failing tests.**
  - `a hello with recents v1 gets the recents frame at the greeting`.
  - `a hello without it gets none`.
  - `a new order is sent at once`.
  - `an ageS-only change sends nothing`.
  - `a second change within 1 s waits and the tick sends it`, using fake timers and no sleep.
  - `a P4 board's recents frame carries seq`.
  - `the log line is cable: recents · <n> items · <bytes> B and holds no id or name`.
  - A fleet test: `syncRecents reaches every session`.
- [ ] **Step 2: Run them.** Run `cd cli && npx vitest run src/cable/cableSession.spec.ts src/cable/cableHost.spec.ts src/cable/cableFleet.spec.ts -t recents`.
  Expected: FAIL.
- [ ] **Step 3: Implement it.**
  - Add `recentsOn = str('recents') === 'v1'`.
  - Call `syncRecents(true)` after the welcome, and call `syncRecents()` in the tick after `syncNeeds()`.
  - Compare against `lastRecentsKey`, and enforce the gap with `recentsAt`.
- [ ] **Step 4: Run the tests.** Expected: PASS. Commit: `Pro Inbox (a): the recents frame (#4962)`.

### Task A6: stamping Recents in the devices process

**Effort:** high. **Depends:** A4, A5.

**Files:**
- Modify: `cli/src/services/devices.ts`. The edits are: one `TalkedLog`; a stamp beside `prompted.set` in the
  observed `turn-start`; a stamp in the `voiceEnded` wiring; `forget` beside `prompted.delete(id)` in `outsideTurn`;
  the `recents` wiring; and `recentsChanged`, built as `needsChanged` is.
- Test: `cli/src/services/devices.spec.ts`, in the observed-hook describe and the voice wiring tests.

**Interfaces:**
- Consumes: `TalkedLog` and `recentItems` (A4), `CableHostWiring.recents` and `CableFleet.syncRecents` (A5).
- Produces: none for other tasks.

- [ ] **Step 1: Confirm the finding.** A Harness agent's `turn_started` (the `toCable` path) carries no starter. Write
  this as a test, `a Harness agent's turn start does not stamp Recents`, so the limit is pinned.
- [ ] **Step 2: Write the failing tests.**
  - `a person's turn-start stamps Recents and a dial's does too`.
  - `a clarify turn-start does not`.
  - `a voice that reached an agent stamps it`, for both `sent` and `draft_sent`, and for a Reply's `card: true`.
  - `a failed or cancelled voice does not`.
  - `an outside agent that leaves the lists is forgotten`.
  - `a stamp asks the cable for recents once per loop turn`.
  - `the recents wiring lists registry agents and drops logged agents the registry no longer lists`. The wiring calls
    `keep` with the registry's ids before `recentItems`.
  Every added line must be covered: this file is under the 100 % per-file gate.
- [ ] **Step 3: Run them.** Run `cd cli && npx vitest run src/services/devices.spec.ts -t Recents`. Expected: FAIL.
- [ ] **Step 4: Implement the wiring.** No logic beyond calls into `recents.ts`.
- [ ] **Step 5: Run the gate.** Run `cd cli && npm run test:core`. Expected: green, with 100 % on `src/services/devices.ts`.
  Commit: `Pro Inbox (a): Recents stamped by the person's prompts and the dial's voice (#4962)`.

### Task A7: a P4 board's voice goes to the agent it names, and its measure

**Effort:** high. **Depends:** none.

**Files:**
- Modify: `cli/src/cable/cableSession.ts` (the voice.begin handler's `plain`/`focused` lines and their comment,
  `VoiceTurn`, the voice's end)
- Test: `cli/src/cable/cableSession.spec.ts`

**Why (D21, and the Pets finding above):** the swap is right for the round dial, which mirrors the window and may name
a stale pane. A Pro (both modes) and a Max send the agent on their screen, so for them the swap can only send the words
to an agent the person is not looking at. One rule covers every case of that cause: no swap for a device whose hello
says `swarms: 'members-v1'`. It needs no `screen` key, so it does not wait for A1.

**Interfaces:**
- Consumes: the session's `swarmMembers` flag (exists), `lastRing` (exists).
- Produces: `VoiceTurn.outsideRing?: true`.

- [ ] **Step 1: Write the failing tests.** Each uses `appFocus: () => ({ machineId: 'mac-local', agentId: 'a2' })`.
  - `a Pro's voice goes to the agent it names, not the window's focused one`, as `it.each` over the Pro's hello
    (`PRO` plus `needs: 'v1'`) with `settings.screen` `'pets'`, `'inbox'` and absent (today's firmware): a
    `voice.begin` naming `a1` ends in `sendTurn('a1', …)` and `voice.transcript` with `agentId: 'a1'`.
  - `a Max's voice goes to the agent it names`: the same with `board: 'max', swarms: 'members-v1'`.
  - `a voice with no replyId is what it was`: split the Harness Pro row off `AS_IT_WAS`. The round dial rows keep
    `AS_IT_WAS` unchanged; the Pro's row expects the same record except that each plain voice naming `a1` (u1, u2 and
    the later plain `agentId: 'a1'` turns) is sent to, spoken to and transcribed for `a1`.
  - The existing round dial tests stay green unedited, among them `pins ordinary dictation to the pane focused when
    recording begins, even if the dial is stale` and `hands the transcriber the same audio whether the window is on
    Hachi or on an ordinary agent`.
  - `a Pro's voice to an agent outside the ring logs cable: voice outside the ring · sent`.
  - `one to an agent not in the registry is refused as today, and logs cable: voice outside the ring · failed <code>`.
    The code is `refused` for today's refusal, else the usage counts' failure code.
  - Neither line holds an id or a name.
- [ ] **Step 2: Run them.** Run `cd cli && npx vitest run src/cable/cableSession.spec.ts -t "names|outside the ring|is what it was"`.
  Expected: the Pro and Max tests and the Pro row FAIL (the words go to `a2`); the round dial rows PASS.
- [ ] **Step 3: Implement it.**
  - The `focused` line becomes `plain && !this.swarmMembers ? this.host.appFocus?.(this.asItself) : undefined`. Its
    comment says why: a round dial mirrors the window; a Pro or Max names the agent on its own screen.
  - Set `outsideRing` at begin, only when `this.swarmMembers` and the id is absent from `lastRing`.
  - Log the measure in the voice's end, from the decided outcome: in `finishVoice`'s `end`, and in `dropRecording` for
    a refusal.
- [ ] **Step 4: Run the tests.** Run `cd cli && npx vitest run src/cable/cableSession.spec.ts`. Expected: PASS. Commit:
  `Pro Inbox (a): a Pro's or Max's voice goes to the agent it names (#4962)`.

### Task A8: `app` on the Needs you rows for a P4 board

**Effort:** medium. **Depends:** none.

**Files:**
- Modify: `cli/src/cable/needs.ts` (`frame(...)` takes `withApp: boolean`, and `who` returns `app`)
- Modify: `cli/src/cable/cableSession.ts` (the needs `who` at the name/engine/machine helper, and passing `seqOn`)
- Test: `cli/src/cable/needs.spec.ts`, `cli/src/cable/cableSession.spec.ts`

**Interfaces:**
- Produces: each `needs` item carries `app: string` (`pagesOf(agent)[0]`, ≤ 15 B; `''` when the agent is unknown or
  the id is longer) when `withApp` is true, as the wire contract says (D15).

- [ ] **Step 1: Write the failing tests.**
  - `a P4 board's needs items carry app`: a Pro's and a Max's.
  - `an unknown agent's row carries app ''`, and `an app id of 16 bytes is sent as ''`.
  - `a round dial's frame is byte for byte as before`.
  - `eight rows with app stay within 7,936 B`, extending the bytes test.
- [ ] **Step 2: Run them.** Run `cd cli && npx vitest run src/cable/needs.spec.ts src/cable/cableSession.spec.ts -t "app"`.
  Expected: FAIL.
- [ ] **Step 3: Implement it.** Then run the tests: PASS. Commit: `Pro Inbox (a): the app on a Pro's Needs you rows (#4962)`.

### Task A9: the daemon end to end

**Effort:** high. **Depends:** A1, A3, A5, A6, A7, A8.

**Files:**
- Create: `cli/e2e/dialProInbox.e2e.ts`. It uses `IsolatedDaemon` and `FakeDial` with the Pro hello from
  `dialProApps.e2e.ts` plus `clock:'v1', recents:'v1'` and `settings: {…, screen:'pets'}`. It uses an outside Claude
  driven by its hooks, as `dialNeeds.e2e.ts` does.
- Modify: `cli/e2e/harness/fakeDial.ts`, only if it cannot already keep `screen` in a kept `settings.set`. If so, add
  `screen: 'string'` to its kept rows.

- [ ] **Step 1: Write the tests.**
  - `a Pro that says clock gets a clock frame near the computer's time`: `|epochS − now| ≤ 5`.
  - `a person's prompt in an outside Claude puts it first in recents`.
  - `harness_device_settings screen inbox reaches the Pro`.
  - `a dial that reports no screen is refused`.
  - `a Pro's voice to the outside agent reaches it`.
  - `a Pro's needs row for the outside agent carries its app`.
- [ ] **Step 2: Run them.** Run `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/dialProInbox.e2e.ts`, which
  fails until A1–A8 are in. Then run it again: PASS. Commit: `Pro Inbox (a): the daemon end to end (#4962)`.

### Verification, part (a)

- **Setup (Mac Studio, arm64):** Node 22 is at `~/.local/node22/bin`; run every `cli` command with it first on the
  PATH: `export PATH="$HOME/.local/node22/bin:$PATH"` (check `node --version` prints v22).
- **End to end:** run `e2e/dialProInbox.e2e.ts` on the Mac Studio (macOS) against `IsolatedDaemon`. The daemon is
  isolated, with no backend, no account and a fake dial. PR CI's `linux-e2e` runs the added file on Linux, and
  `windows-e2e` x64 runs because `cli/src/cable/` changed. Nothing here needs production or a person's login.
- **Checks PR CI does not run:** `cli-core`: `cd cli && PATH="$HOME/.local/node22/bin:$PATH" npm run test:core` on this
  Mac Studio (macOS arm64, Node 22), because `src/services/devices.ts` changed. Paste its receipt from
  `python3 scripts/local-checks.py` into the PR body.
- **Local gates:** `python3 scripts/local-checks.py --list cli/src/cable/cableSession.ts cli/src/cable/cableHost.ts
  cli/src/cable/cableFleet.ts cli/src/cable/needs.ts cli/src/cable/recents.ts cli/src/cable/dialClock.ts
  cli/src/services/devices.ts cli/src/devices/client.ts cli/src/lib/harnessDevices.ts` prints `cli-core` only.
- **Before the PR:** `cd cli && npm run typecheck && npx vitest run src/cable src/devices src/lib/harnessDevices.spec.ts`.
- **Held for the user (Diego, through the leader):** with a Pro in the Pets mode on the Harness tab, click another pane
  in the window, then Talk from the Pro's agent room: the words reach the agent the Pro shows.

---

## Part (b): the Pro firmware (`devices/harness-pro/firmware`)

**Platforms:** the Harness Pro (ESP32-P4). The host tests run on macOS and Linux. The Max builds the shared files.

**Setup, before B1 (once, on the Mac Studio; the leader approved both installs).** Neither is there today, and
`test/run.sh` needs cJSON from the IDF checkout, while `run.sh`, `golden.sh`, `gen_fonts.py` and `gen_app_icons.py`
need Pillow. Nothing else is installed.
1. **ESP-IDF 5.5.4** at `~/esp/esp-idf-5.5.4`, the path the firmware's README, `run.sh`, `pro_sim.sh` and
   `upload-firmware.sh` already expect:
   ```sh
   mkdir -p ~/esp
   git clone -b v5.5.4 --recursive --depth 1 --shallow-submodules https://github.com/espressif/esp-idf.git ~/esp/esp-idf-5.5.4
   cd ~/esp/esp-idf-5.5.4 && ./install.sh esp32p4
   ```
   `install.sh` makes ESP-IDF's own Python env under `~/.espressif`; the firmware does not use it for Pillow
   (`main/CMakeLists.txt`: "The IDF virtualenv has no Pillow").
2. **Pillow 12.1.1 in a virtualenv** at `~/.local/venvs/pro-fonts` (the firmware's scripts expect no other path; they
   call plain `python3`). Pillow 12.1.1 needs Python 3.10 or later, and this Mac has only Apple's 3.9.6. Its base is a
   standalone CPython **3.12.16** (python-build-standalone release `20261208`,
   `cpython-3.12.16+20261208-aarch64-apple-darwin-install_only.tar.gz`, its SHA-256 checked against the release's
   `SHA256SUMS`), unpacked in user space at `~/.local/python-3.12.16`: no `sudo`, no `.pkg`, nothing system-wide
   (leader, comment 7546875986). The PR names this path and version.
   ```sh
   PY=~/.local/python-3.12.16/bin/python3.12
   "$PY" -m venv ~/.local/venvs/pro-fonts
   ~/.local/venvs/pro-fonts/bin/python3 -m pip install pillow==12.1.1
   ~/.local/venvs/pro-fonts/bin/python3 -c 'import PIL; print(PIL.__version__)'   # 12.1.1
   ```
3. **Using them.** Every host test and generator command in part (b) runs after
   `. ~/.local/venvs/pro-fonts/bin/activate`, so `python3` is the venv's. The device build passes the venv's Python
   to CMake, because `export.sh` puts IDF's own Python first:
   `. ~/esp/esp-idf-5.5.4/export.sh && idf.py -DPRO_PYTHON="$HOME/.local/venvs/pro-fonts/bin/python3" build`.

**Naming:** the mode is `POD_MODE_NEEDS` in code, because `POD_V_INBOX` and `ph_inbox.c` already name Notices. The new
view files are `pod/home/ph_needs_*.c`. Recents rows on the Pro are `pod_talked_t`, so they do not clash with Pets'
`pod_model_recent`.

### Task B1: the model's mode, clock, talked rows and random seam, and the nav declarations

**Effort:** medium. **Depends:** none.

**Files:**
- Modify: `main/pod/pod_model.h/.c`
- Create: `main/pod/pod_clock.h/.c`
- Modify: `main/pod/pod_nav.h`. Declarations only: the new views, actions, `pod_calm_t` and `pod_listen_t`.
- Modify: `main/CMakeLists.txt`, adding `pod/pod_clock.c`
- Modify: `test/run.sh`, adding `test_pod_clock.c`
- Test: `test/test_pod_model.c`, `test/test_pod_clock.c` (create)

**Interfaces (produces):**
- In `pod_model.h`:
  - `typedef enum { POD_MODE_PETS, POD_MODE_NEEDS } pod_mode_t;` and `pod_model_t.mode`.
  - `bool pod_model_mode(pod_model_t *, pod_mode_t)`: true on a change, which bumps the revision.
  - `typedef struct { bool set, h24; uint32_t epoch_s, at_ms; int16_t offset_min; } pod_wall_t;` and
    `pod_model_t.wall`.
  - `void pod_model_wall(pod_model_t *, uint32_t epoch_s, int offset_min, bool h24, uint32_t now_ms)`
  - `#define POD_TALKED_MAX 10`
  - `typedef enum { POD_TALKED_NEEDS, POD_TALKED_WORKING, POD_TALKED_DONE, POD_TALKED_IDLE } pod_talked_state_t;`
  - `typedef struct { char id[ID_MAX], name[CABLE_NAME_MAX], engine[12], app[CABLE_APP_ID_MAX]; pod_talked_state_t state; } pod_talked_t;`
  - `pod_model_t.talked[POD_TALKED_MAX]`, `.talked_count`, and `.talked_known`. `talked_known` is true once a frame
    has come this boot.
  - `void pod_model_talked(pod_model_t *, const pod_talked_t *, int n)`
  - `uint32_t pod_model_rand(void)`. It is the source `pod_model_random()` sets, which is `esp_random` on the device
    and fixed in tests.
  - `pod_calm_t pod_model_calm_pick(const pod_model_t *)`. It returns `pod_model_rand() % n` over StandBy, Ripple and
    Orbit, without StandBy while `!wall.set` (D8). It lives here, not in a view, so `pod_nav.c` can call it without
    reaching into `pod/home/`.
  - `const char *pod_model_app_name(const pod_model_t *, const char *app_id)`: the name the last `apps` frame gives
    that id, or NULL for an empty or unlisted id. The page's header (B5) and the Recents rows (B7) read it.
- In `pod_clock.h`:
  - `typedef struct { uint8_t hour, minute, wday, mday, mon; } pod_local_t;`. `wday` counts from 0 for Sunday, and
    `mon` from 0 for January.
  - `bool pod_clock_local(const pod_wall_t *, uint32_t now_ms, pod_local_t *)`: false while unset.
  - `void pod_clock_hhmm(const pod_local_t *, bool h24, char out[6])`: no AM/PM (D20). 24-hour is `"09:05"`, with a
    leading zero; 12-hour is `"9:05"`, with none, and hour 0 or 12 reads `12`.
  - `void pod_clock_date(const pod_local_t *, char *out, size_t n)`: `"Wed 9 Dec"`.
- In `pod_nav.h`, appended so no existing value moves:
  - `POD_V_CALM, POD_V_TALK_LIST, POD_V_TABS_LIST, POD_V_AGENTS_LIST`
  - `POD_A_NEEDS_TALK, POD_A_NEEDS_HOME, POD_A_TABS_LIST, POD_A_TAB_AGENTS, POD_A_TALK_APP, POD_A_TALK_TO`
  - `typedef enum { POD_CALM_STANDBY, POD_CALM_RIPPLE, POD_CALM_ORBIT } pod_calm_t;`
  - `typedef struct { bool on, sending, checked; char agent[ID_MAX], name[CABLE_NAME_MAX], engine[12]; uint32_t started_ms, checked_ms; } pod_listen_t;`
  - `pod_nav_t.calm` and `pod_nav_t.listen`

- [ ] **Step 1: Write the failing tests.**
  - `wall_10_42_wed_9_dec`: epoch 1796812920, offset 0, gives 10:42 and `"Wed 9 Dec"`.
  - `wall_vietnam`: offset +420 gives 17:42, or `5:42` in 12-hour time.
  - `hhmm_leading_zero_only_in_24_hour`: 09:05 gives `"09:05"` in 24-hour and `"9:05"` in 12-hour; 00:30 gives
    `"00:30"` and `"12:30"`; 12:10 gives `"12:10"` in both. No output holds `AM` or `PM`.
  - `wall_previous_day`: epoch 1796785200, offset −300, gives 22:00 and `"Tue 8 Dec"`.
  - `wall_runs_between_frames`: `now_ms` at +61 s moves the minute.
  - `wall_survives_ms_wrap`: `at_ms = 0xFFFFF000`.
  - `talked_replaces_and_counts`, with more than 10 rows cut at 10.
  - `mode_change_bumps_revision`.
  - `rand_uses_the_seam`.
  - `app_name_from_the_apps_list`: a listed id gives its name; `""` and an unlisted id give NULL.
  - `calm_pick_without_wall_never_standby`: over 100 seeded draws.
  - `calm_pick_with_wall_reaches_all_three`.
- [ ] **Step 2: Run them.** Run `cd devices/harness-pro/firmware && test/run.sh`. Expected: FAIL to compile.
- [ ] **Step 3: Implement it.** Use days-from-civil arithmetic. No libc time zone.
- [ ] **Step 4: Run the tests.** Run `test/run.sh`, then the Max's `devices/harness-max/firmware/test/run.sh`. Expected:
  PASS, with the Max unchanged. Commit: `Pro Inbox (b): the model's mode, wall clock and talked rows (#4962)`.

### Task B2: the cable's `screen`, `clock` and `recents`, and the contract doc

**Effort:** high. **Depends:** B1.

**Files:**
- Modify: `main/sys/config_store.h/.c`. Add `uint8_t config_load_screen(void)`, which returns 0 for pets and 1 for
  inbox, and 0 when the key is missing. Add `bool config_save_screen(uint8_t)`. The NVS key is `"screen"`, a u8.
- Modify: `main/cable/pro_cable.c`. These changes sit under `#ifndef CABLE_SCREEN_MODES` /
  `#define CABLE_SCREEN_MODES 1`:
  - `send_hello`'s `clock` and `recents` keys;
  - `msg_settings`' `screen`;
  - `handle_settings_set`'s `screen`, which saves, then calls `pro_app_screen`;
  - the `clock` and `recents` handlers in `handle_message`.
- Modify: `main/pro_app_api.h`, `main/app/pro_app.c`. The callbacks take the lock and write the model.
  `pro_app_screen` here sets the mode only. B10 adds the hold.
- Modify: `devices/harness-max/firmware/main/CMakeLists.txt`. Add `CABLE_SCREEN_MODES=0` beside `CABLE_BOARD`.
- Modify: `devices/harness-pro/docs/cable.md`. Record the wire contract above in §1, the Pro hello, and §2, the
  capability table.
- Modify: `test/run.sh`. Add a second build of `test_pro_cable.c` with `-DCABLE_SCREEN_MODES=0`.
- Test: `test/test_pro_cable.c`, `test/test_pro_hello.py`.

**Interfaces:**
- Consumes: `pod_model_mode`, `pod_model_wall`, `pod_model_talked`, `pod_talked_t` (B1).
- Produces, in `pro_app_api.h`:
  - `void pro_app_screen(bool inbox)`
  - `void pro_app_wall(uint32_t epoch_s, int offset_min, bool h24)`
  - `void pro_app_talked(const pod_talked_t *rows, int n)`
  The Max's `max_app.c` needs none of them, because the macro compiles out their callers.

- [ ] **Step 1: Write the failing tests.**
  - `hello_says_clock_and_recents`.
  - `settings_report_screen`: `pets` with no key, and `inbox` after `config_save_screen(1)`.
  - `settings_set_screen_inbox_saves_and_calls_pro_app_screen`.
  - `settings_set_screen_other_is_ignored`.
  - `clock_frame_reaches_the_model`. A frame with `offsetMin` outside −720..840, or a non-integer `epochS`, is
    dropped whole.
  - `recents_frame_reaches_the_model`: 10 rows, newest first. An item missing `id` is dropped, and the rest are kept.
  - `recents_state_unknown_is_idle`.
  - In the macro-0 build, `max_hello_has_no_clock_recents_or_screen`.
- [ ] **Step 2: Run them.** Run `test/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Then run `test/run.sh` and the Max's `test/run.sh` and `test/golden.sh --check`.
  Expected: PASS, with 19 Max goldens unchanged. Commit: `Pro Inbox (b): screen, clock and recents on the cable (#4962)`.

### Task B3: the guard's measure, and the Needs you rows' age and app

**Effort:** medium. **Depends:** none.

**Files:**
- Modify: `main/cable/cable_json_guard.h/.c`. The signature becomes
  `bool cable_json_guard(const uint8_t *, size_t, cable_guard_why_t *why)`, where `why` may be NULL. The enum names
  each way the guard refuses today, such as `CABLE_GUARD_TOKENS` and `CABLE_GUARD_DEPTH`.
- Modify: `main/cable/pro_cable.c`:
  - The refusal line becomes `frame refused by the guard: <recents|clock|other> · <tokens|depth|…> · <n> B`. The type
    comes from a bounded peek of `{"t":"` in the first 32 bytes.
  - `handle_needs` stores `ageS` (kept, leader), the receipt `now_ms`, and `app` (optional, D15; absent or longer
    than 15 B becomes `""`, and the row is kept).
- Modify: `main/pod/needs.h`, adding `char app[CABLE_APP_ID_MAX]; uint32_t age_s, got_ms;` to `ht_need_t`, and
  `_Static_assert(sizeof(ht_needs_t) < 4096, "ht_needs_t stays under 4 KB");`
- Modify: every other caller of `cable_json_guard`. Find them with `rg -n cable_json_guard devices/`.
- Test: `test/test_pro_cable.c`, `test/test_needs.c`

**Interfaces (produces):** `ht_need_t.app`, `.age_s` and `.got_ms`. The shown age is
`pod_fmt_age(age_s + (now_ms − got_ms) / 1000)`.

- [ ] **Step 1: Write the failing tests.**
  - `guard_refusal_names_recents_and_tokens`: a `recents` frame of 600 tokens is refused, and the line reads
    `frame refused by the guard: recents · tokens · <n> B`.
  - `guard_refusal_keeps_the_last_recents`.
  - `needs_row_keeps_age_and_receipt`.
  - `needs_row_app_optional`: a row with `app` keeps it; a row without it, or with 16 bytes, keeps `""` and the row.
- [ ] **Step 2: Run them.** Run `test/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Then run `test/run.sh` and the Max's `test/run.sh`: PASS. Commit: `Pro Inbox (b): the
  guard's measure and the rows' age and app (#4962)`.

### Task B4: fonts and icons

**Effort:** medium. **Depends:** none (it needs part (b)'s Setup: Pillow 12.1.1 in `~/.local/venvs/pro-fonts`).

**Files:**
- Modify: `scripts/gen_fonts.py`, `test/test_fonts.py`
- Modify: `scripts/gen_app_icons.py` (`SIZES`), `main/pod/app_icons.h/.c` (`icon60`, `icon26`, `icon24`),
  `test/test_app_icons.py`

**Interfaces (produces):** these faces, as D16 decides (only these are new):
- `ph_num_230` keeps its glyphs and adds `:`.
- `ph_sb_30` is cut to the digits, a space and the letters of `MonTueWedThuFriSatSunJanFebMarAprMayJunJulAugSepOctNovDec`.
- `ph_num_96` is Inter-Regular with digits only and no stroke.
- `ph_bd_36` is Inter-Bold with full Latin and the A3 marks, for list titles. Tab and app names can be any text.
- These existing faces are reused: `ph_sb_32` (names), `ph_sb_48` ("All clear"), `ph_sb_22` (section labels),
  `ph_rg_24`, `ph_sb_26`, `ph_rg_28` and `ph_rg_36`.
- `pod_app_style_t` gains `icon60`, `icon26` and `icon24`.

- [ ] **Step 1: Write the failing tests.**
  - `test_fonts.py`: `ph_num_230 has a colon`, `ph_sb_30 draws "Wed 9 Dec"`, and `the total stays ≤ 900 KB`, which is
    the existing cap test.
  - `test_app_icons.py`: `every app has 60, 26 and 24 px icons`.
  - The Max's `test_max_icons.py` and `test_max_fonts.py` stay unchanged and green.
- [ ] **Step 2: Run them.** Run `. ~/.local/venvs/pro-fonts/bin/activate && python3 test/test_fonts.py && python3
  test/test_app_icons.py`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Record the font total that `test_fonts.py` prints, against the 900 KB cap, in the PR
  body.
- [ ] **Step 4: Run the tests.** Expected: PASS. Commit: `Pro Inbox (b): the Inbox mode's faces and icon sizes (#4962)`.

### Task B5: the Inbox page

**Effort:** high. **Depends:** B1, B3, B4.

**Files:**
- Modify: `main/pod/home/ph_need.c`. The card body takes `bool full`. When it is set, the letter is the whole window:
  y 100..528 (a 372 px text window, 8 lines), or 146..528 (326 px, 7 lines) under the agent's line, which sits at
  y 100..146. It does not use `min(lines × 46, window) + 56`.
- Create: `main/pod/home/ph_needs_page.c`. It draws the header row and the sent check, then calls the body with
  `full`.
- Modify: `main/pod/home/ph.h` (its constants), `main/CMakeLists.txt`.
- Test: `test/test_ph_need.c`
- Modify: `test/pod_render.c`. Add the screens `needs:page`, `needs:page:3`, `needs:page:long`, `needs:page:said`,
  `needs:page:sending`, `needs:page:off`, `needs:page:noapp` and `needs:sent`.
- Modify: `test/golden.sh` (the screen list), `test/golden.txt`, `test/golden-liberation.txt`
- Modify: `test/test_ph_perf.sh` and `ph_perf_baseline.txt`, adding `needs:page` and `needs:page:long`

**Interfaces (produces):**
- `void ph_needs_page(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms)`
- `void ph_needs_sent(pod_out_frame_t *)`
- The pixels, all from the spec:
  - The pet sits in a 72 px circle at (28, 20), with a 3 px `#ff9f1c` rim.
  - The name is `ph_sb_32` at (118, 18), with an ellipsis before x 692.
  - At y 60 come the 26 px app icon and "app · place · age" in `ph_rg_24`, `#8e8e93` (D15):
    - app: `pod_model_app_name(m, row.app)`, with `pod_app_style(row.app)->icon26` before it;
    - place: the row's `where`, left out when it equals the app's name (`strcmp`);
    - age: `pod_fmt_age(age_s + (now_ms − got_ms) / 1000)` (B3);
    - with no app known (`app` empty, or no name for it), the line is "place · age" with no icon; an empty part and
      its " · " are left out.
  - There is no ✕, mic or Talk button.
- The sent check follows v7's `sentMark`: a white circle 160 px across at (280, 280), with a black check 90 px across.
  It holds for 900 ms (D18).

- [ ] **Step 1: Write the failing tests** in `test_ph_need.c`:
  - `full_letter_is_the_whole_window_for_one_line`: the letter rect is y 100..528.
  - `full_letter_under_the_line`: 146..528.
  - `full_letter_scrolls_past_8_lines`.
  - `header_name_clips_before_692`.
  - `age_counts_on_from_receipt`.
  - `header_app_drops_where_that_repeats_it`: app `vscode` named "VS Code" and where "VS Code" give "VS Code · 4m"
    with the icon; where "api" gives "VS Code · api · 4m".
  - `header_without_app_is_place_and_age`: app `""`, or an id the `apps` list lacks, gives "api · 4m" and draws no
    icon.
  - `pets_card_unchanged`: the existing card tests stay as they are.
- [ ] **Step 2: Run them.** Run `test/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Add the new screens to `golden.sh` and run `test/golden.sh` to write the baseline.
  Check with `git diff test/golden.txt` that only `needs:*` lines are added. Do the same with
  `PRO_FONT=fonts/LiberationSans-Regular.ttf test/golden.sh` on the Mac Studio, which is arm64 like CI.
- [ ] **Step 4: Run the checks.** Run `test/run.sh && test/golden.sh --check && PH_PERF=1 test/test_ph_perf.sh`.
  Expected: PASS, within the per-frame budget. Commit: `Pro Inbox (b): the Inbox page (#4962)`.

### Task B6: Nothing waits (StandBy, Ripple, Orbit)

**Effort:** high. **Depends:** B1, B4.

**Files:**
- Create: `main/pod/home/ph_needs_calm.c`
- Modify: `main/pod/home/ph_overview.c` and `main/pod/home/ph.h`: move the hint's two lines out of `wordmark` into
  `const char *ph_link_hint_line(pod_link_hint_t)` (NULL for `POD_HINT_NONE`), which `wordmark` and the calm scenes
  both call, so the copy lives once. Pets' goldens stay unchanged.
- Modify: `main/CMakeLists.txt`
- Test: `test/test_ph_views.c`
- Modify: `test/pod_render.c`. Add the screens `needs:calm:standby`, `needs:calm:standby:h12`,
  `needs:calm:ripple`, `needs:calm:orbit`, `needs:calm:orbit:0`, `needs:calm:ripple:nocable` and
  `needs:calm:orbit:openapp`.
- Modify: `golden.sh` and both golden baselines, and `test_ph_perf.sh` and its baseline (all three scenes).

**Interfaces (produces):**
- Consumes: `pod_nav_t.calm`, which B8 sets with `pod_model_calm_pick` (B1).
- `void ph_needs_calm(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms)`
- `uint32_t ph_needs_calm_next_ms(...)`, for pacing.

The pixels come from the spec, with v7 for timing:
- **StandBy:**
  - The time is `ph_num_230`, centred in y 140..400. The colon's ink mixes between 100 % and 25 % over black on a
    2 s cycle.
  - The date is `ph_sb_30`, `#8e8e93`, at y 422.
  - At y 496 come the equaliser and "N working" in `ph_rg_28`, `#d1d1d6`. N is `pod_home_working(m)`.
- **Ripple:**
  - Three rings, 3 px, `#8e8e93`, centred at y 320 and at most 460 px across. Each grows from 0.3 to 1.0 of that size
    over 4.8 s, with starts staggered by 0, 1.6 and 3.2 s. Each ink is mixed over black: it rises to 0.9 at 15 % of
    the cycle, then falls to 0.
  - A core 140 px across scales between 0.94 and 1.04 on a 4.8 s cycle, filled `#2c2c2e`, with a `#d1d1d6` check
    70 px across.
  - "All clear" is `ph_sb_48` at y 556.
- **Orbit:**
  - Two rings, 2 px: 400 px across in `#2c2c2e` and 260 px across in `#1c1c1e`, both centred at y 300.
  - One dot per working agent, in its engine's colour, with sizes cycling 22, 18, 20 and 16 px. The dots are spaced
    evenly and go round once in 24 s.
  - The count is `ph_num_96` above "working" in `ph_sb_26`, `#8e8e93`.
  - "All clear" is at y 556.
- **No computer or daemon (D22c):** while `!m->linked`, Ripple and Orbit never say "All clear". In its place, at
  y 556, they draw `ph_link_hint_line(m->hint)` ("Check the USB cable." or "Open Harness on your computer.") centred
  in `ph_rg_28`, `PH_MUTED`, as the Pets first screen draws it; with `POD_HINT_NONE`, nothing. The scene stays as
  picked. Once `m->linked` turns true, the next frame says "All clear", or the pages open when rows arrive (B8).
- **Link down (D23):** while `!m->linked`, StandBy keeps its time and date and draws the hint line at y 496 in place of
  the equaliser and "N working"; Orbit draws its two rings only (no dots, no count, no "working") and the hint line at
  y 556. Each comes back on the first frame after `m->linked` turns true.

- [ ] **Step 1: Write the failing tests.**
  - `standby_text`: the wall is at 10:42, and the scene holds "10:42", "Wed 9 Dec" and "4 working".
  - `orbit_dots_count_working_agents`.
  - `ripple_and_orbit_say_all_clear`.
  - `unlinked_never_says_all_clear`: with `linked` false, Ripple and Orbit hold "Check the USB cable." for
    `POD_HINT_NO_COMPUTER`, "Open Harness on your computer." for `POD_HINT_OPEN_APP`, no text there for
    `POD_HINT_NONE`, and never "All clear".
  - `linking_brings_all_clear_back`: the same scene, `linked` set true, holds "All clear".
  - `unlinked_standby_keeps_clock_drops_working` (D23): with `linked` false, StandBy holds "10:42" and "Wed 9 Dec",
    the hint line, and no "working"; `linked` true brings "4 working" back.
  - `unlinked_orbit_draws_no_dots_or_count` (D23): with `linked` false and 4 working, Orbit draws no dot, no count and
    no "working".
  - The Pets wordmark's existing tests and goldens stay unchanged.
- [ ] **Step 2: Run them.** Run `test/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Then write the goldens as in B5, only `needs:*` lines added. Run
  `test/run.sh && test/golden.sh --check && PH_PERF=1 test/test_ph_perf.sh`: PASS. Render
  `python3 test/pod_render.py needs:calm:standby needs:calm:standby:h12` and put both PNGs in the PR body, so Diego
  sees `ph_num_230`'s weight (D16). Commit: `Pro Inbox (b): the empty screen's three scenes (#4962)`.

### Task B7: Talk, Tabs and agents lists

**Effort:** high. **Depends:** B1, B4.

**Files:**
- Create: `main/pod/home/ph_needs_talk.c`
- Modify: `main/CMakeLists.txt`
- Test: `test/test_ph_views.c`
- Modify: `test/pod_render.c`. Add the screens `needs:talk`, `needs:talk:scrolled`, `needs:talk:norecents`,
  `needs:talk:band`, `needs:tabs`, `needs:agents:tab`, `needs:agents:offline` and `needs:agents:app`.
- Modify: `golden.sh`, the baselines, `test_ph_perf.sh` (`needs:talk`) and its baseline.

**Interfaces:**
- Consumes: `m->talked` and `pod_model_app_name` (B1), `m->apps`, `m->tabs`, `pod_app_agents`, `pod_nav_list`, `ph_band`, and the new icons
  (B4).
- Produces:
  - `void ph_needs_talk_list(...)`, `void ph_needs_tabs_list(...)` and `void ph_needs_agents_list(...)`, each with the
    `(pod_out_frame_t *, const pod_nav_t *, pod_model_t *, uint32_t now_ms)` signature.
  - `int ph_needs_agents_of(const pod_nav_t *, const pod_model_t *, const pod_agent_t *out[], int max)`. It gives a
    tab's list as `pod_nav_list` does for a TAB frame, or an app's as `pod_app_agents` does.
- The hits:
  - `POD_A_TALK_TO`: arg is the row, and the hit's id is the agent id.
  - `POD_A_TABS_LIST`: the Harness row.
  - `POD_A_TALK_APP`: arg is the `apps` index.
  - `POD_A_TAB_AGENTS`: arg is the tab index.
  - `POD_A_BACK`: the ‹.
  - `POD_A_NEED_BAND`.
  - `POD_A_SCROLL`.

The pixels come from the spec, with v7 where the spec gives none:
- **Shared:**
  - The title is `ph_bd_36`, at y 24.
  - The ‹ is a round button 60 px across at x 28.
  - List cards sit at x 32, 656 wide, with 34 px corners.
  - Section labels ("Recents", "Apps", "Tabs") are 24 px semibold, in `ph_sb_22` (D16), at x 48.
  - Talk rows are 100 px tall, and agents rows are 112 px.
  - Row names are `ph_sb_32`. The second lines are `ph_rg_24`, `#8e8e93`.
  - Counts are `ph_rg_28`. A grey mic sits at the right.
  - The last 60 px of a list fade to black.
  - While something waits, the band (250 × 44 at x 235, y 0) moves the content down 20 px.
- **Recents:**
  - The section is hidden while `!talked_known`. With an old daemon, Apps still show.
  - The second line is "Needs you · app" (an orange dot), "Working · app" (the equaliser), or the app alone for done
    and idle. The app is `pod_model_app_name(m, row.app)` with its 24 px icon; with none known, the app part, its
    " · " and its icon are left out.
- **An offline member (`POD_OFFLINE`) in an agents list (D22b):** listed in its place, its pet and name mixed 40 % over
  black (as dimmed pills are), no status line and no mic; it gets no hit, so a tap does nothing. No new words.

- [ ] **Step 1: Write the failing tests.**
  - `talk_list_hides_recents_without_a_frame`.
  - `recents_rows_newest_first_max_10`.
  - `harness_row_opens_tabs`.
  - `app_row_hit_carries_the_app`.
  - `agents_row_status_lines`: ASKING gives Needs you, WORKING gives Working, and DONE and IDLE give Done.
  - `offline_member_dimmed_without_status_or_hit`: an OFFLINE member's name is drawn in the 40 % mix, the row has no
    second line and no mic, and a tap on it hits nothing.
  - `recents_row_without_app_name`: a row whose app the `apps` list lacks reads "Working", with no " · " and no icon.
  - `band_moves_content_20`.
- [ ] **Step 2: Run them.** Run `test/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Then write the goldens as in B5. Run
  `test/run.sh && test/golden.sh --check && PH_PERF=1 test/test_ph_perf.sh`: PASS. Commit: `Pro Inbox (b): Talk, Tabs
  and agents lists (#4962)`.

### Task B8: navigation in the Needs mode, and the render dispatch

**Effort:** xhigh. **Depends:** B1, B5, B6, B7.

**Files:**
- Modify: `main/pod/pod_nav.c`
- Modify: `main/pod/home/ph_view.c` (`ph_render`'s dispatch in the Needs mode)
- Modify: `main/pod/pod_view.c` (`pod_view_next_ms` for the calm scenes and listening)
- Test: `test/test_pod_nav.c`

**Interfaces:**
- Consumes: the views of B5–B7.
- Produces:
  - `void pod_nav_init_needs(pod_nav_t *, pod_model_t *)`. The stack becomes `[CALM]`, and the calm scene is picked with
    `pod_model_calm_pick`.
  - `pod_out_t pod_nav_act(...)` handles the new actions:
    - `NEEDS_TALK` pops to the root and pushes `TALK_LIST`.
    - `NEEDS_HOME` pops to the root and picks the calm scene again.
    - `TABS_LIST` and `TAB_AGENTS` push their frames, with the tab id in `tab_id`.
    - `TALK_APP` pushes `AGENTS_LIST` with the app id and returns `POD_FX_APP_PICK`.
    - `TALK_TO` sets `listen` from the row's id, name and engine, and returns `POD_FX_VOICE_BEGIN`.
    - `BACK` pops one list frame.
  - `pod_nav_sync` leaves `listen` alone. A list frame whose tab or app went pops to `TALK_LIST`.
- The render order in the Needs mode:
  1. The update screen, as today.
  2. `listen.on`: `ph_talk_scene` with `listen`'s engine and name, or the sent check.
  3. `card.up`: `ph_needs_page`.
  4. The top frame: `CALM`, `TALK_LIST`, `TABS_LIST` or `AGENTS_LIST`.
  5. The band.

- [ ] **Step 1: Write the failing tests.**
  - `needs_init_is_calm`.
  - `needs_talk_from_root`.
  - `tab_then_agents_then_back_twice`.
  - `talk_app_emits_app_pick`.
  - `talk_to_recent_outside_ring_emits_voice_begin`: an agent not in `m->agents` gives `VOICE_BEGIN` with its id.
  - `needs_listen_survives_sync`: a model change with the agent absent leaves `listen` on.
  - `gone_tab_pops_to_talk_list`.
  - `pets_nav_unchanged`: the existing tests, unedited.
- [ ] **Step 2: Run them.** Run `test/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Then run `test/run.sh && test/golden.sh --check`: PASS. Commit: `Pro Inbox (b):
  navigation in the Inbox mode (#4962)`.

### Task B9: gestures and the card in the Needs mode

**Effort:** xhigh. **Depends:** B8.

**Files:**
- Modify: `main/app/pod_glue.c/.h` (`pod_ui_touch`, `card_down`, `card_lift`, the toast)
- Modify: `main/app/pro_app.c` (`pro_app_button_press` in the Needs mode, and `pro_app_voice_result` for `listen`)
- Test: `test/test_ph_glue.c`, `test/test_pro_app.py`

**Interfaces:** consumes the B8 actions. Behaviour in the Needs mode only:
- **Swipe up to Talk.** A contact on a page or on `CALM` that starts at y ≥ 620, travels 80 px up and is vertical
  dominant calls `NEEDS_TALK`. On a page, the card goes aside first, with no dead time and not counted as seen.
- **Swipe down to the Inbox.** On a Talk list or on listening, a contact that starts at y < 72 and travels 80 px down
  calls `NEEDS_HOME`. On listening it aborts the voice first.
- **The band.** A tap on it calls `NEEDS_HOME`.
- **The top edge on the Inbox.** On a page or `CALM`, `u->bar` is never armed, so Notices cannot be reached (D12).
  There is no finished-turn toast in the Inbox mode, since its tap opens Notices (D22a); the chime still sounds.
- **The side button.**
  - On a list, it goes back one level. At `TALK_LIST` that is the Inbox.
  - On listening, it ends the voice and goes back to where it began.
  - On a page or `CALM`, it only wakes the screen.
- **The card's own moves.** A row taking the screen pops the stack to the root. The card going down shows `CALM` with
  a fresh pick (D3).
- **Sending.**
  - A tap on listening ends the recording, which is today's `POD_FX_VOICE_END`.
  - When the words are sent, the check shows for 900 ms (D18). After a Reply the next page follows, or the empty
    screen after the last one; after a Talk send the Inbox root follows, not the list the Talk began in.
  - A refused voice shows "Again" on a Reply as today. A refused Talk voice is handled as Pets' Talk handles one.
- Pets mode paths are untouched.

- [ ] **Step 1: Write the failing replays** in `test_pro_app.py`. Each is a C function listed in its `tests[]` table:
  - `needs_swipe_up_opens_talk` (from a page, and from calm).
  - `needs_swipe_down_returns`, `needs_band_tap_returns` and `needs_notices_unreachable`.
  - `needs_no_toast`: a finished turn in the Inbox mode sounds the chime and puts up no toast; the same turn in the
    Pets mode still toasts.
  - `needs_reply_on_a_page`: Reply, tap, `voice.begin` with `replyId`, the check for 900 ms, then the next page; on the
    last page, the empty screen.
  - `needs_talk_send_returns_to_the_inbox`: from a tab's agents list, Talk, tap, sent: the check for 900 ms, then the
    Inbox root, not the list.
  - `needs_clarify_on_a_page`.
  - `needs_talk_to_recent_outside_ring`: `pro_cable_voice_begin`'s agent is the recent's id.
  - `needs_app_pick_lists_agents`.
  - `needs_side_button_backs_one_level`.
  - `needs_row_takes_screen_from_talk`.
  - `pets_gestures_unchanged`: the existing `journey` replays after pets → needs → pets.
  In `test_ph_glue.c`: `needs_edge_zones`.
- [ ] **Step 2: Run them.** Run `python3 test/test_pro_app.py && test/run.sh`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Then run `test/run.sh` (which runs `test_pro_app.py`, `test_pro_sim.sh` and
  `stress_pro_app.sh` if listed there) and `test/golden.sh --check`: PASS. Commit: `Pro Inbox (b): gestures in the
  Inbox mode (#4962)`.

### Task B10: switching modes (apply, hold, boot)

**Effort:** high. **Depends:** B2, B9.

**Files:**
- Modify: `main/app/pro_app.c`:
  - `pro_app_screen`;
  - a held switch, `s_held_screen` of -1, 0 or 1, under the lock;
  - the voice's end paths (`pro_app_voice_result`, the side-button end, `pod_ui_talk_over`), which apply the held
    switch;
  - `pro_app_start`, which loads `config_load_screen()`.
- Modify: `main/app/pod_glue.c` (`pod_ui_screen(pod_ui_t *, pod_mode_t, uint32_t now_ms)`). It sets the mode and runs
  `pod_nav_init` or `pod_nav_init_needs`, closing the card in Pets and opening it in Needs when rows wait.
- Test: `test/test_pro_app.py`

**Interfaces (produces):** `pod_out_t pod_ui_screen(pod_ui_t *, pod_mode_t, uint32_t now_ms)`. The log lines are:
- `screen <pets|inbox> applied`
- `screen <pets|inbox> held for voice`
- `screen held replaced`

- [ ] **Step 1: Write the failing replays.**
  - `screen_switch_applies_at_once`: from Pets Home to the Inbox root, and back.
  - `screen_switch_waits_for_talk_voice`: Pets Talk listening, then `settings.set screen inbox`. The voice goes on,
    and the switch applies at its result.
  - `screen_switch_waits_for_reply`.
  - `second_switch_replaces_held`: inbox, then pets while held. Pets stays, and the log holds `held replaced`.
  - `boot_starts_in_stored_mode`: `config_load_screen` returns 1.
  - `screen_measures_hold_no_id`.
  - The new mode reports in `settings.state` at once, even while held.
- [ ] **Step 2: Run them.** Run `python3 test/test_pro_app.py`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Apply the switch at once with no fade (D19). Then run `test/run.sh`, `golden.sh --check`,
  the Max's `test/run.sh` and the Max's `test/golden.sh --check`: PASS. Commit: `Pro Inbox (b): switching modes, held
  during a voice (#4962)`.

### Verification, part (b)

- **Host end to end (Mac Studio, after part (b)'s Setup; every command after
  `. ~/.local/venvs/pro-fonts/bin/activate`):**
  1. `cd devices/harness-pro/firmware && test/run.sh`. It runs the C tests, `test_pro_app.py`, the sim and the stress
     replays.
  2. `test/golden.sh --check`, and `PRO_FONT=fonts/LiberationSans-Regular.ttf test/golden.sh --check`. Only `needs:*`
     screens are added, and every Pets screen is unchanged.
  3. `PH_PERF=1 test/test_ph_perf.sh`, within today's per-frame budget.
  4. `cd ../../harness-max/firmware && test/run.sh && test/golden.sh --check`: 19 goldens unchanged.
  5. `. ~/esp/esp-idf-5.5.4/export.sh && idf.py -DPRO_PYTHON="$HOME/.local/venvs/pro-fonts/bin/python3" build` for
     the Pro, and the same in `devices/harness-max/firmware`. Record `harness_pro.bin`'s size against `ota_0` in the
     PR.
  6. The PR body carries the StandBy renders from B6 (D16), and the Python and Pillow versions the goldens were
     written with (`python3 --version`, `12.1.1`).
- **Held for the user (Diego, through the leader). No one else flashes a board or rings the dial.** These checks need
  a daemon with (a) and the menu from (c):
  - Switch modes from the menu.
  - Answer a Reply and a Clarify from a page.
  - Scroll a long question.
  - See the empty screen pick among the three scenes, and StandBy show the computer's time ("09:05" or "9:05", no
    AM/PM).
  - Unplug the cable: the empty screen shows "Check the USB cable." and never "All clear"; plug it back in: "All
    clear" or the pages.
  - Talk to a recent agent outside the ring, and to a tab's agent while the window focuses another: the words reach
    the agent picked, the check shows, and the Pro returns to the Inbox.
  - Swipe back, and use the band.
  - Switch during a Talk voice: the switch waits.
  - After a reboot, the Pro is in the stored mode.
  - Confirm that a Max beside it is unchanged.
  The results go in the PR body, or Diego drops them.
- **Checks PR CI does not run:** none. `firmware-checks`, `pro-firmware-build`, `pro-golden`, `max-host-checks`,
  `max-firmware-build` and `max-golden` all run on a `devices/` change, and the Max's jobs run because shared Pro files
  change.
- **Local gates:** `python3 scripts/local-checks.py --list devices/harness-pro/firmware/main/cable/pro_cable.c
  devices/harness-pro/firmware/main/pod/pod_model.c devices/harness-pro/firmware/main/app/pro_app.c
  devices/harness-pro/firmware/scripts/gen_fonts.py devices/harness-pro/firmware/main/pod/home/ph_overview.c
  devices/harness-max/firmware/main/CMakeLists.txt devices/harness-pro/docs/cable.md
  docs/plans/2026-12-09-pro-inbox-mode-design.md docs/plans/2026-12-09-pro-inbox-mode-plan.md` prints `{}` (none).

---

## Part (c): the Harness Device app (`device-app/`)

**Platforms:** macOS, Windows and Linux (the tray menu). It builds against the watch half of the wire contract only; its tests run on the
fake CLI, so nothing from (a) or (b) needs to be merged.

### Task C1: the `screen` value and its watch line

**Effort:** medium. **Depends:** none.

**Files:**
- Modify: `device-app/src-tauri/src/types.rs`. Add `ScreenMode` and a lenient `screen_mode` deserializer, as
  `voice_lang` is. Add `DialStatus.screen` and `Effect::SetScreen`.
- Modify: `device-app/src-tauri/src/watch.rs` (`screen(&self, mode)`)
- Modify: `device-app/src-tauri/src/runner.rs` (performing `SetScreen`)
- Test: the same files' `mod tests`

**Interfaces (produces):**
- `pub enum ScreenMode { Pets, Inbox }`, with `code() -> &'static str` returning `"pets"` or `"inbox"`. The type is
  not called `Screen`, which already names the window's screens.
- `DialStatus.screen: Option<Option<ScreenMode>>`:
  - None: there is no `screen` key, so no submenu.
  - `Some(None)`: an unknown value, shown with nothing checked.
  - `Some(Some(m))`: that mode, checked.
  This follows `voice_lang`'s pattern, in place of the spec's `Option<String>`.
- `Effect::SetScreen(ScreenMode)`. The watch writes the fixed lines `{"screen":"pets"}` and `{"screen":"inbox"}`.

- [ ] **Step 1: Write the failing tests.**
  - `a_watch_line_with_screen_inbox_reads_inbox`.
  - `an_unknown_screen_reads_some_none`.
  - `no_screen_key_reads_none`.
  - `a_screen_line_reaches_the_watch`: the fake CLI's `@record` puts `{"screen":"inbox"}` in `stdin.log`, as
    `a_notify_line_reaches_the_watch` does.
  - The runner's `SetScreen` is performed with no error.
- [ ] **Step 2: Run them.** Run `cd device-app/src-tauri && cargo test --locked --lib screen`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Then run the tests: PASS. Commit: `Pro Inbox (c): the screen value on the watch (#4962)`.

### Task C2: the Screen menu

**Effort:** medium. **Depends:** C1.

**Files:**
- Modify: `device-app/src-tauri/src/types.rs` (`MenuAction::Screen(ScreenMode)`)
- Modify: `device-app/src-tauri/src/model.rs` (`menu`, after Notifications; `menu_log`)
- Modify: `device-app/src-tauri/src/app.rs` (the menu event pushes `SetScreen` and the menu)
- Modify: `device-app/src-tauri/src/main.rs` (menu ids `screen_pets` and `screen_inbox`)
- Test: the same files' tests, including `the_whole_menu` and `every_menu_action_has_its_own_id`

**Interfaces:**
- Consumes: `ScreenMode` and `Effect::SetScreen` (C1).
- Produces: `MenuItem::Submenu("Screen", [Check(Screen(Pets), "Pets", …), Check(Screen(Inbox), "Inbox", …)])`. It
  shows only when `settable(state)` holds and `dial.screen` is `Some`. Its log reads `Screen: Inbox`, or `Screen` when
  nothing is checked.

- [ ] **Step 1: Write the failing tests.**
  - `the_whole_menu`: a new case, a Pro reporting `screen`, gives `… | Notifications: All | Screen: Pets | Voice
    language: … |`.
  - `no screen key, no Screen`.
  - `updating hides it`.
  - `a click on Inbox gives [SetScreen(Inbox), Menu]`.
  - `every_menu_action_has_its_own_id`, covering the two new ids.
- [ ] **Step 2: Run them.** Run `cargo test --locked --lib`. Expected: FAIL.
- [ ] **Step 3: Implement it.** Then run `cargo test --locked`: PASS. Commit: `Pro Inbox (c): Screen ▸ Pets / Inbox
  in the menu (#4962)`.

### Task C3: the copy in the docs (one commit, no test)

**Effort:** medium. **Depends:** none. It ships in the same PR as C2.

**Files:**
- Modify: `desktop/design/desktop-design-system.md`. In § Harness Device, add `  Screen ▸` after
  `  Notifications ▸` in the menu block, and one line saying it shows only while a Pro is attached. The gallery
  draws no menu items, so it does not change.
- Modify: `docs/naming-system.md`. Add the leader's entry verbatim: "**Inbox** (Harness Pro mode): the Pro shows only
  the agents that need you, one page each; **Pets** is its other mode."

- [ ] **Step 1: Make both edits.** Then commit: `Pro Inbox (c): the Screen menu and the Inbox name in the docs (#4962)`.

### Verification, part (c)

- **End to end:**
  - `cargo test --locked` in `device-app/src-tauri` on the Mac Studio. The macOS code is compiled only there, and the
    fake-CLI watch test is part of it.
  - `device-app/scripts/e2e/macos.sh`, a debug build against the fake CLI that never uses an account or a backend. Its
    menu line is unchanged, because no dial is attached.
- **Held for the user (Diego):**
  - With a Pro on (b)'s firmware and a daemon with (a), the menu shows Screen ▸ Pets / Inbox, checked as the Pro
    reports it.
  - A pick switches the Pro.
  - The item is absent with a round dial or a Max.
- **Checks PR CI does not run:** `cargo test --locked` on macOS and `macos.sh`, as the table in
  `docs/validation-and-release.md` says. PR CI runs `device-app-checks` (Linux `cargo test`, Windows `cargo test
  --lib`) and `device-app-e2e` (`linux.sh`, `windows.ps1`).
- **Local gates:** `python3 scripts/local-checks.py --list device-app/src-tauri/src/model.rs
  device-app/src-tauri/src/types.rs device-app/src-tauri/src/app.rs device-app/src-tauri/src/watch.rs
  device-app/src-tauri/src/runner.rs device-app/src-tauri/src/main.rs desktop/design/desktop-design-system.md
  docs/naming-system.md` prints `{}` (none).

---

## Measures (spec § Measures → task)

| Path | Line | Task |
|---|---|---|
| Mode switch | `screen <pets\|inbox> applied`, `… held for voice`, `screen held replaced` | B10 |
| `recents` sent | `cable: recents · <n> items · <bytes> B` | A5 |
| `clock` sent | `cable: clock · <session\|resync\|tick\|offset>` | A3 |
| Frame refused by the guard | `frame refused by the guard: <recents\|clock\|other> · <reason> · <n> B` | B3 |
| Voice outside the ring | `cable: voice outside the ring · sent` or `· failed <code>` | A7 |
| `screen` write refused | `cable: screen write refused · not reported` | A1 |

## Open questions

The draft's nine are answered in the spec: 1 → D15, 2 → D22a, 3 → D16, 4 → D17, 5 → D22b, 6 → D18, 7 → D22c,
8 → D19, 9 → D20; Recents and Harness agents → D14; the window-focus swap → D21 (A7, which also covers the Pets mode
and the Max). The three that followed were answered by the leader (comment 7546875986): 1, a standalone CPython 3.12.16
in user space (part (b)'s Setup); 2, StandBy and Orbit with the link down → D23; 3, A7 covers the Max. None is open.
They read:

1. **A Python for Pillow 12.1.1.** CI writes the goldens with `pillow==12.1.1`, which needs Python 3.10 or later; this
   Mac Studio has only Apple's 3.9.6, with no Pillow 12 wheel. Pillow 11.3 would run on 3.9, but goldens and font
   sizes written with it may differ from CI's.
   - **Default:** the leader approves one more install, Python 3.12 from python.org
     (`/Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12`, the `$PY` of part (b)'s Setup). All of part
     (b) waits for it: `test/run.sh` bakes the fonts with Pillow before any test, and B2 already checks the Max's
     goldens. Parts (a) and (c) do not.
2. **StandBy while unlinked.** D22c replaces "All clear", which StandBy never shows; after a link loss StandBy can still
   be picked (the clock is kept) and shows the last "N working".
   - **Default:** StandBy is drawn as linked; only Ripple's and Orbit's "All clear" gives way to the hint line.
3. **The Max's voice (A7).** The Max says `swarms: "members-v1"` and talks to the page it shows, so A7's fix changes
   where its words go when the window focuses another agent: to the agent on the Max's page. Only the daemon changes;
   the Max's firmware and goldens do not (D13).
   - **Default:** in, as the same cause.

## Task count and chain

| Part | Tasks |
|---|---|
| (a) | 9 (A1–A9) |
| (b) | 10 (B1–B10) |
| (c) | 3 (C1–C3) |
| Total | 22 |

No task depends on a task of another part. The longest chain of dependent tasks is **B1 → B5 → B8 → B9 → B10**, five
tasks (B3 or B4 → B5 → … is as long). In (a) it is A4 → A5 → A6 → A9 (four); A7 and A8 no longer wait on anything. In
(c) it is C1 → C2 (two).
