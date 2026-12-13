# Pro ring scope (#4860, #4862) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: execute this plan as docs/joining.md phase 3 says (a queue of tasks, each
> test-first in its own worktree, landed by cherry-pick). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Harness Pro the agents a sideways swipe moves through are the agents on screen in the chosen app, from
the one daemon source the round dial reads: Orca's worktree on screen (#4862) and one Harness tab (#4860).

**Architecture:** Daemon (`cli/src/cable/`, `cli/src/services/devices.ts`): the Pro's `whole` read goes, so its Orca ring
is the scope the round already reads; one helper in `DaemonCableHost` gives each app's narrowed set to both the ring and
the app card; with no window, the Harness ring is the last tab the window showed; a swarms frame too large for one frame
drops the active tab's tiles before any tab's member ids (`cableSession.ts` `swarmsMessage`). Pro firmware
(`main/pod/`): an agent belongs to a tab when the swarms frame names it by id, and the room it opens in holds it until
the person moves off it.

**Tech Stack:** TypeScript (vitest) in `cli/`; C11 host tests (`test/run.sh`) for the Pro firmware.

**Spec:** `docs/plans/2026-12-08-pro-ring-scope-design.md` (its "Decisions (PM)" 1-11 hold throughout).

## Global Constraints

- No new copy: no string a person sees changes, on either dial or in Desktop. Comments only.
- Nothing new stored, synced or exposed: the last tab lives in memory in `DaemonCableHost`, as `swarms` does.
- One source for both dials: every daemon change applies to every dial that says `appFilter`; the round's firmware does
  not change.
- No change under `cli/src/core/`: the devices process only. No platform branch: macOS, Linux and Windows alike.
- Pro firmware: pure C11, every function frame under `-Wframe-larger-than=1024` for `pod_model.c` and `pod_nav.c`
  (cable-task code; `test/run.sh` fails the build otherwise). No new `POD_AGENTS_MAX` arrays in the new helpers.
- The Max builds `pod_model.c`: the model API change is additive.
- Parallel item #4816 (Builder 2, branch `feat/4816-pro-needs-band`) edits `pod_nav.h`'s `pod_action_t`, `pod_nav.c`'s
  `nav_act`, `test_pod_nav.c`'s `hits[]` and `pod_glue.c`. This plan edits none of those: in `pod_nav.c` only
  `list_of`, `frame_list`, `pod_nav_follow_tab` and new static helpers beside `list_of`; in `pod_nav.h` only the comments
  of `pod_nav_list` and `pod_nav_follow`; new tests in `test_pod_nav.c` go right after `nav_test_one_list_choice`, and
  their calls right after `nav_test_one_list_choice();` in `main`.

## Decisions this plan makes

1. **The `whole` read goes, all of it.** Once no scoped app is exempt, `appRing` gives the same rows with or without
   `whole` (an unscoped app's ring never read it). Nothing else reads it: `pickedApp`'s only reader is that exemption
   (`cableHost.ts:1187`); `CableSession.wholePick` feeds only `agentSnapshot` and `wantsWhole`; `CableFleet.wantsWhole`'s
   only reader is `listedIds`' third read (`devices.ts:2490`), which would return the second read's list. Removed:
   `pickedApp` and its four writes, `pickApp`'s `whole`, `listAgentSnapshot`/`machineSnapshot`/`appRing`'s `whole`,
   the `CableHost` interface's two `whole` params, `wholePick`, both `wantsWhole`, the third read.
2. **Tab membership by id is the firmware's, from the swarms frame's member ids** (`pod_tab_t.member_hash`, already kept
   for every id the frame names), not more rows from the daemon. Why: the glue already rebuilds the tabs from the
   retained frame after every roster and library feed (`pod_glue.c` `rebuild_tabs`, lines 126-135, 148, 948, 961), so a
   member the roster holds is placed by index, except (a) a member of the selected tab that has no tile (the tile branch
   of `pod_model_swarms_meta` keeps only its hash) and (b) between a feed and its rebuild. More rows fix neither; the
   roster holds 32 and each extra row can evict another (`make_room`); and the window's agents frame is the front tab's
   panes on purpose (`cableHost.ts` `listAgents` comment, the 78-agent reconnect). The lookup is one model function and
   no protocol change.
3. **The room holds the agent its tab names but has not placed**, at the end of its list, as Recent holds its open agent
   (`frame_list`), so the room opens on an agent of its own list and a swipe from it moves through that tab's panes;
   once the person swipes off it, it is no longer held. A frame that places it later shows it once; one that moves it
   to another tab closes the room, as for any tab room whose agent left.
4. **The last tab is kept in `DaemonCableHost.setSwarms`**: on `null` it takes the active tab (id and member ids) of the
   window state it held. `localWsServer.ts` is unchanged: it already calls `onAppSwarms(null)` only when the last window
   goes (`cleanup`, ~782) and restores a remaining window's state otherwise. With no window, `appRing('harness')` lists
   the last tab's live Harness agents in a `DialRing` of its own, as a scope does (the Harness ring's 16 places may not
   hold every member); none live, or none ever known, gives `rings.ring('harness')` as today.
5. **One helper narrows an app for its ring and its card** (`narrowed`): Orca's scope while Orca is settled in front,
   and (task 3) Harness's last tab with no window. `appList` and `tabApps` take each row's count, waiting and working
   from it. The filter's counts (`counts()`) stay unnarrowed: which app is shown does not change.
6. **Decision 11 needs no new field; the log line it rests on is not a trim.** Read from `swarmsMessage`
   (`cableSession.ts` 3762-3798):
   - The line `swarms too large for one frame — tiles dropped, selected tab only` is the fall-through after the
     `for (let n = capped.length; n >= 1; n--)` loop. With **no window** `listSwarms` gives `swarms: []`, the loop
     never runs, and every Pro session logs that line for an empty frame `{t:"swarms", selected:"", items:[],
     tiles:[]}`: at each window close and each Pro (re)connect while the window is closed. With any tab listed the loop
     cannot fall through: its last attempt at `n = 1` (the selected tab, no ids, its tiles) is at most 9 + 9 + 24 × 11 =
     282 tokens and about 2.6 KB (the window sends 24 tiles at most, `localWsServer.ts` 212). So Diego's nine lines are
     window closes and reconnects; a real trim logs `member names`, `ids of the other tabs` or `member ids dropped`.
   - What decision 11 asks for is still a real gap: today the shrink drops **the other tabs' ids before the tiles**
     (attempts: ids + names + tiles, ids + tiles, the selected tab's ids + tiles, no ids + tiles). Task 6 puts
     **every tab's ids, no tiles** before the selected tab's ids. The firmware already reads that frame: a selected
     tab with ids and no tiles takes the ids branch of `pod_model_swarms_meta` (`members_known`, `member_hash` of every
     id, `has_rects` false, its grid drawn from the count, as for a window that predates tiles), which Task 4's
     `pod_model_tab_names` reads. No new key, so `pod_glue.c`, older Pro firmware and the round (it does not say
     `swarms: "members-v1"`, `build(swarms, () => false)`, no budget) are unaffected.
   - The bound (both of the device's limits, `fitsFrame`): 8192 − 256 = 7936 B of JSON and 480 tokens (the firmware's
     guard is 512, `cable_json_guard.c`). Every tab's ids fit while `9 + 11 × tabs + ids ≤ 480` and the bytes stay under
     7936; with uuid ids (39 B each in the array) and short tab names that is about 134 agents over 24 tabs, 167 over
     12, 184 over 6. Past that the selected tab's ids (then none) with its tiles, then fewer tabs, as today; Task 5 is
     the Pro's rule for that frame. A 32-bit hash per id in a new field (8 hex chars, one string per tab) would carry 576
     members in about 4.6 KB, but it is a protocol change for a case no evidence shows (the Pro's roster holds 32): not
     planned; Question 6.

## Review Focus

1. Orca's worktree on screen holds no agent: the ring is empty, Orca's card says 0 and Orca stays the app shown (the
   filter's counts are not narrowed). Task 2's `a scope that holds nobody` test pins it (decision 9).
2. The worktree on screen changes while the Pro holds Orca's ring: the next push lists the new worktree, no pick
   needed. Task 1's red test pins it.
3. The window closes, opens again and closes on another tab: the second last tab replaces the first, and while a window
   is open the last tab is never read. Task 3 pins both.
4. A back tab's agent opened (notice) while the Pro shows an app's ring with the window open (`has_window`, `app_shown`
   "orca"): its tab's room, not Orca's ring or Recent (tabs come first in `list_of`). Task 4 pins it.
5. A held agent when the next frame places it, moves it to another tab, or the window selects another tab that names it
   by id only: shown once and kept / room closed / kept with the new tab (`pod_nav_follow_tab`). Task 4 pins all three.

---

### Task 1: The Pro reads Orca's scope; the `whole` read goes (#4862)

**Files:**
- Modify: `cli/src/cable/cableHost.ts` (RingScope comment 57-58; `switched`/`settled` callbacks 352-360; `setView` 694;
  `pickedApp` 799-802; `setScope` comment 816-818; `pickApp` 894-909; `listAgentSnapshot` 1106-1116;
  `machineSnapshot` 1143-1160; `appRing` 1184-1190)
- Modify: `cli/src/cable/cableSession.ts` (interface 498-504; `swarmMembers` comment 885-891; reset 955; hello 1646;
  `app.pick` 1889-1891; `agentSnapshot` 3288-3293; `wantsWhole` 4007-4010)
- Modify: `cli/src/cable/cableFleet.ts` (`wantsWhole` 161-164)
- Modify: `cli/src/services/devices.ts` (`listedIds` 2482-2493: the third read and its comment)
- Test: `cli/src/cable/cableSession.spec.ts`, `cli/src/cable/cableHost.spec.ts`, `cli/src/cable/cableFleet.spec.ts`,
  `cli/src/services/devices.spec.ts`

**Interfaces:**
- Produces: `DaemonCableHost.pickApp(app: string, cause: 'pick' | 'notice' = 'pick'): AppPick`;
  `listAgentSnapshot(opts: { apps?: boolean } = {})`; private `appRing(agents: HostAgent[], app: string)`;
  `CableHost.pickApp?(app: string, cause?: 'pick' | 'notice'): AppPick`;
  `CableHost.listAgentSnapshot?(opts?: { apps?: boolean })`. `CableSession.wantsWhole` and `CableFleet.wantsWhole` no
  longer exist. `app.pick` calls `this.host.pickApp(app)` for every dial.

- [ ] **Step 1: Write the failing test.** In `cableSession.spec.ts`, `describe("a Pro's swipes over the real host …")` →
  `describe('over a plain source')`, add
  `it("a Pro's pick of Orca lists the worktree on screen once Orca settles, as the round's (#4862)")`:
  `plain([agent('o1', 'orca'), agent('o2', 'orca'), agent('o3', 'orca'), agent('g1', 'ghostty')])` (Ghostty settled);
  `host.setScope('orca', { inScope: (id) => id !== 'o2' })`; `const mark = port.sent.length`;
  `port.say({ t: 'app.pick', app: 'orca' })` (not `pick()`: Orca's pick reports no `appPickBrought`); `front('orca')`;
  `await pushed()`; `expect(lists(mark).at(-1)).toEqual({ o1: 'orca', o3: 'orca' })`. Then
  `host.setScope('orca', { inScope: (id) => id !== 'o1' })`, `await pushed()`,
  `expect(lists(mark).at(-1)).toEqual({ o2: 'orca', o3: 'orca' })` (Review Focus 2).
- [ ] **Step 2: Run it and see it fail.** `cd cli && npx vitest run src/cable/cableSession.spec.ts -t "worktree on screen"`
  → FAIL: the list is `{ o1, o2, o3 }` (the Pro's `whole` read). Commit the test alone.
- [ ] **Step 3: Implement.** Remove everything Decision 1 names. `appRing`'s scope test becomes
  `this.filter.settledApp() === app ? this.scopes.get(app) : undefined`. Comments that cite the 2026-11-30 rule (the
  Pro's whole ring, `pickedApp`) say the Pro reads the scope as the round does (O19, #4862). `listedIds`' comment names
  two lists: the one ring, and the shown app's for a dial that says `appFilter`.
  Tests that pinned the removed rule, in the same commit:
  - `cableSession.spec.ts`: rewrite `it.each(['switched', 'same', 'tabs', 'ignored'])("a Harness Pro's pick asks for the
    whole ring …")` as "a Harness Pro's pick and its lists ask as a round dial's": `pickApp` called `['vscode', 'pick']`,
    every list asked `{ apps: true }`. Delete `'wants the whole ring only while a Harness Pro that picked an app is
    connected'`, `'a Harness Pro that picked, back on the same port without appFilter, wants no whole ring'` and
    `it.each(…)("a Pro's pick is not the next dial's on the same port: %s")`.
  - `cableFleet.spec.ts`: delete `'wants the whole ring while a connected Harness Pro has picked an app, …'`.
  - `devices.spec.ts`: delete the fake fleet's `whole` and `wantsWhole()` (lines 168-170) and
    `describe('the reminders, with a Harness Pro that picked Orca')` (its three tests read the removed third list; the
    one ring's and the shown app's reminders keep their own tests, e.g. `'reminds only the observed agents the dial
    lists, never all fifty'`).
  - `cableHost.spec.ts`: `describe('a pick of the app on a Pro lists its whole ring there …')` becomes
    `describe("a Pro's pick lists the scope as a round dial's does (O19, #4862)")`. Keep, without `true`/`whole` args
    and expecting `narrowed` once Orca is settled: `'a pick of Orca … through Orca's own settle'` (whole before the
    settle, narrowed after; its card-and-ring check is dropped here and comes back in Task 2), `'a pick answered same
    …'`, `'another worktree on screen …'` (now the new scope's, `['o2', 'o3']`), the two `'a round dial's pick of Orca
    …'` tests (one read each), `'a notice of an Orca agent holds nothing'`, and `'with a window open'` (`'picked off the
    window's tab'` → narrowed; the `it.each` → narrowed throughout). The `list` and `picked()` helpers lose `whole` and
    `true`. Delete the tests whose subject is the pick's hold, which no longer exists: `'another app settled (%s),
    then Orca by hand'`, `'the page turned … by a notice'`, `'a pick the dial ignored ends nothing'`, `"a round dial's
    read is scoped through all of it"`, `"a Pro's pick of Orca after a round dial's, same, …"`, `"a round dial's pick of
    Orca on its page leaves the Pro's …"`, `"a round dial's pick of another app ends the Pro's"`.
- [ ] **Step 4: Run the tests.** `cd cli && npx vitest run src/cable/cableSession.spec.ts src/cable/cableHost.spec.ts
  src/cable/cableFleet.spec.ts src/services/devices.spec.ts && npm run typecheck` → PASS, no type error.
- [ ] **Step 5: Commit** (the code and the test changes of step 3). The PR body lists the deleted tests and why.

Depends on: none. Effort: high.

### Task 2: Orca's app card counts the worktree on screen (decision 5)

**Files:**
- Modify: `cli/src/cable/cableHost.ts` (`appRing`, `appList` 1193-1207, `tabApps` 1210-1215)
- Test: `cli/src/cable/cableHost.spec.ts`

**Interfaces:**
- Consumes: Task 1's `appRing(agents, app)`.
- Produces (private, in `DaemonCableHost`): `narrowed(app: string): { scope: RingScope; ring: DialRing } | undefined`
  (Orca's scope while it is settled in front; `appRing` uses it), and
  `appRow(row: { id: string; count: number; waiting: number; working: number }, agents: readonly HostAgent[]): AppEntry`
  (the row's name, and its count, waiting (`state === 'needs-you'`) and working (`state === 'working'`) over the agents
  on its page that `narrowed(row.id)`'s scope holds, or the row's own counts when `narrowed` gives none). `appList` and
  `tabApps` map their rows through it.

- [ ] **Step 1: Write the failing tests** in `describe('the front app\'s ring scoped …')`:
  - the first test becomes `'… and Orca's card counts the scope'`: after `setScope('orca', without('o2'))`,
    `scoped.apps?.apps` equals `before` with Orca's row `{ id: 'orca', name: 'Orca', count: 2, waiting: 0, working: 0 }`.
  - `'Orca's card counts waiting and working over the scope'`: `mixed()` with `o1` `state: 'working'` and `o2`
    `state: 'needs-you'`, Orca settled, `without('o2')` → Orca's row `{ count: 2, waiting: 0, working: 1 }`.
  - `'the card counts every Orca agent while the scope does not apply'`: scope set, Orca not settled, then Ghostty
    settled → Orca's row `count: 3` both times.
  - `'a scope that holds nobody …'` also expects Orca's row `count: 0` and `shown` `'orca'` (decision 9; Review Focus 1).
  - `'on the window's tab, the other apps' cards count Orca's scope'`: `settling(mixed(), { sessions })`, one read,
    `onTab(host, ['h1'])`, `settle('orca')`, `setScope('orca', without('o2'))`, `pickApp('harness')` → `'tabs'`; the read's
    `apps.apps` holds Orca's row with `count: 2`.
  - In Task 1's kept `'a pick of Orca … through Orca's own settle'`: after the settle,
    `after.agents.length === after.apps!.apps.find((a) => a.id === 'orca')!.count` (the card and the ring agree).
- [ ] **Step 2: Run them and see them fail.** `cd cli && npx vitest run src/cable/cableHost.spec.ts -t "scope"` → FAIL:
  Orca's count is 3. Commit the tests alone.
- [ ] **Step 3: Implement** `narrowed` and `appRow` as above; `appRing` reads `narrowed(app)`.
- [ ] **Step 4: Run the tests.** `cd cli && npx vitest run src/cable/cableHost.spec.ts src/cable/cableSession.spec.ts
  src/services/devices.spec.ts` → PASS.
- [ ] **Step 5: Commit.**

Depends on: Task 1. Effort: high.

### Task 3: With no window, the Harness ring keeps the last tab (decision 3, #4860)

**Files:**
- Modify: `cli/src/cable/cableHost.ts` (`setSwarms` 654-675, `narrowed`, `appRing`)
- Test: `cli/src/cable/cableHost.spec.ts`

**Interfaces:**
- Consumes: Task 2's `narrowed` and `appRow`.
- Produces: private `lastTab: { id: string; ids: ReadonlySet<string>; ring: DialRing } | null`, set in `setSwarms(null)`
  from the active tab of the window state it held (`this.swarms`), kept across further `null`s, replaced at the next
  window's close. `narrowed(app: string, agents: readonly HostAgent[])`: with `app === 'harness'`, no window
  (`this.swarms === null`) and some agent of `agents` on Harness's page in `lastTab.ids`, the last tab
  (`{ scope: { inScope: (id) => lastTab.ids.has(id) }, ring: lastTab.ring }`); else Orca's case as in Task 2.
  `appRing` and `appRow` pass their agents.

- [ ] **Step 1: Write the failing tests**, a new `describe('with the window closed, the Harness ring keeps the last tab
  (#4860, decision 3)')` in `describe('the dial that shows one app at a time')`, over
  `setup(five(), { sessions: () => live })` with `let live = sessions()` (h1, h2) and one read before the window opens
  (it feeds Harness's agents):
  - `'the last tab's live agents, and its card counts them'`: `onTab(host, ['h2'])`, `host.setSwarms(null)`,
    `pickApp('harness')` → `'switched'`; the read lists `['h2']`, `total` 1, Harness's row `count: 1` (decision 7).
  - `'none of the last tab live: every Harness agent, as before'`: as above, then `live` drops h2 → `['h1']`, `total` 1.
  - `'no tab ever shown: every Harness agent, as before'` → `['h1', 'h2']`.
  - `'the tab active when the window closed'`: `setSwarms` with tabs `t1: ['h1']`, `t2: ['h2']`, active `t2`, then
    `null` → `['h2']`.
  - `'a window that opens again lists its own tab; closed, its last tab replaces the first'`: last tab `['h2']`; then
    `onTab(host, ['h1'], 't2')` → the read is the window's tab (`tab: 't2'`, agents `['h1']`); `setSwarms(null)` →
    `['h1']` (Review Focus 3).
  - `'the single ring of a dial that does not say appFilter is as before'`: `listAgentSnapshot()` ids are the same
    before the window opened and after it closed.
- [ ] **Step 2: Run them and see them fail.** `cd cli && npx vitest run src/cable/cableHost.spec.ts -t "last tab"` →
  FAIL: `['h1', 'h2']` where `['h2']` is expected. Commit the tests alone.
- [ ] **Step 3: Implement** `lastTab` and the Harness case of `narrowed`. The card count follows from `appRow`
  (decision 7: the card and the ring count the same last tab).
- [ ] **Step 4: Run the tests.** `cd cli && npx vitest run src/cable/cableHost.spec.ts src/cable/cableSession.spec.ts
  src/services/devices.spec.ts` → PASS.
- [ ] **Step 5: Commit.**

Depends on: Task 2. Effort: high.

### Task 4: The Pro places an agent in the tab that names it by id (#4860)

**Files:**
- Modify: `devices/harness-pro/firmware/main/pod/pod_model.h`, `devices/harness-pro/firmware/main/pod/pod_model.c`
- Modify: `devices/harness-pro/firmware/main/pod/pod_nav.c` (`frame_list` 88-102, `list_of` 136-145,
  `pod_nav_follow_tab` 557), `devices/harness-pro/firmware/main/pod/pod_nav.h` (comments of `pod_nav_list` and
  `pod_nav_follow`, ~112-121)
- Test: `devices/harness-pro/firmware/test/test_pod_nav.c`, `devices/harness-pro/firmware/test/test_pod_model.c`

**Interfaces:**
- Produces: `bool pod_model_tab_names(const pod_model_t *, int tab, const char *id);` in `pod_model.h`: true when `tab`
  is in `0..tab_count-1`, `id` is not empty and one of the tab's `member_hash` equals `id_hash(id)` (placed or not).
  In `pod_nav.c`: `static bool names(const pod_model_t *, int tab, const char *id)`, `index_in(m, tab, id) >= 0 ||
  pod_model_tab_names(m, tab, id)`, used by `list_of` (both tab checks) and `pod_nav_follow_tab` (its member test).
  `frame_list`: for a tab frame (`f->tab >= 0`) in an agent view whose agent is in the roster, missing from the tab's
  list and named by the tab (`pod_model_tab_names`), the agent is appended at the end when there is room.

- [ ] **Step 1: Write the failing tests** in `test_pod_nav.c`, after `nav_test_one_list_choice`, called right after
  `nav_test_one_list_choice();`. Fixture `back_tab_unplaced()`: `fresh()`, then `pod_model_swarms` with Build
  `{a1, a2, a3}` and Docs `{a4, a5}` (selected `"s1"`), then `pod_model_library_row(&M, "a5", "Echo", "claude", "mac",
  "finished", 5, 30)` with no new frame, `pod_nav_sync`. The fixture has ids for every tab and no tiles: it is also the
  frame Task 6 sends when it drops the tiles (decision 11), so no other firmware test is needed for that frame.
  - `nav_test_back_tab_named_not_placed`: `CHECK(pod_model_find(&M, "a5") && M.tabs[1].agent[1] < 0)`; a notice
    (`pod_model_unread_add` a5, `POD_A_INBOX`, `POD_A_OPEN_NOTIF`) opens a5 with `top()->tab == 1` and `tab_id` `"s2"`;
    `pod_nav_sync` keeps depth and agent; six `POD_A_NEXT` then six `POD_A_PREV` stay on `tab == 1` and never open a1,
    a2 or a3. Again from the fixture: a Working-card pet (a5 `started`, `N.stack[0].scroll = POD_HOME_WORKING`,
    `POD_A_FOLLOW` a5) and a focus (`pod_nav_follow(&N, &M, "a5", 0)`) each open on `tab_id` `"s2"`.
  - `nav_test_held_agent_placed_or_moved`: from the notice's room, a frame that now places a5 (the same `swarms` call)
    keeps the room on a5 and `pod_nav_list` returns 2 (a4, a5, no repeat); a frame with a5 in Build instead closes the
    room (`N.depth == 1`) (Review Focus 5).
  - `nav_test_selected_tab_member_with_no_tile`: `fresh()`, then Build `{a1, a2, a3}` selected with tiles a1 and a2
    only (a3 has none: the tile branch keeps only its hash) and Docs `{a4}`: a notice for a3 opens it on `tab == 0`,
    swipes never reach a4. Then Build selected with tiles `{a1, a2, a3}` and ids `{a1, a2, a3, a4}` (a4 named by id
    only) and Docs `{a4}` (placed): `pod_nav_follow(&N, &M, "a4", 0)` opens a4 on Build (the selected tab names it).
    Docs selected (its tiles `{a4}`), `pod_nav_follow_tab` → a4 stays open, `tab_id` `"s2"`; Build selected again,
    `pod_nav_follow_tab` → a4 stays open, `tab_id` `"s1"` (today it moves to a1) (Review Focus 5).
  - `nav_test_back_tab_agent_over_app_ring`: `ring()` (ChatGPT's ring shown, the window's tabs from `fresh()`; it
    already uses a5 and a6), then Docs `{a4, a7}` and a library row a7: a notice for a7 opens on `tab_id` `"s2"`, not
    `POD_TAB_APP` or `POD_TAB_RECENT` (Review Focus 4).
  - Kept as they are (today's rules): `nav_test_follow`'s `a9` (no tab: Recent), `nav_test_recent_swipe_stays_in_app`,
    `nav_test_stale_host_outside_ring`, `nav_test_recent_list`.
- [ ] **Step 2: Run them and see them fail.** `bash devices/harness-pro/firmware/test/run.sh` → `test_pod_nav` aborts on
  `top()->tab == 1` in `nav_test_back_tab_named_not_placed` (a5 opened on Recent). Commit the tests alone.
- [ ] **Step 3: Implement** `pod_model_tab_names`, `names`, the two `list_of` checks, the `frame_list` hold and the
  `pod_nav_follow_tab` member test. Update the comments of `list_of`, `frame_list`, `pod_nav_list` and `pod_nav_follow`
  ("holds" → "names, by roster index or by the swarms frame's member id"). Add `pod_model_test_tab_names` to
  `test_pod_model.c` (called last in its `main`): the ids branch (placed and unplaced), the tile branch's extra member,
  an unnamed id, an empty id and a tab out of range.
- [ ] **Step 4: Run the tests.** `bash devices/harness-pro/firmware/test/run.sh` and
  `bash devices/harness-max/firmware/test/run.sh` → both PASS.
- [ ] **Step 5: Commit.**

Depends on: none. Effort: high.

### Task 5: a Harness agent no tab names, when the frame left some tab's ids out, opens in the front tab (decisions 8, 11)

Still needed, but only for the frame that is too large with every tab's ids alone (Decision 6 of this plan: past about
134 agents over 24 tabs), which after Task 6 is the only frame with a listed tab whose ids are missing. The window closed
sends no tab at all (`has_window` false): decision 10, Recent, not this task.

**Files:**
- Modify: `devices/harness-pro/firmware/main/pod/pod_nav.c` (`list_of`, `frame_list`)
- Test: `devices/harness-pro/firmware/test/test_pod_nav.c`

**Interfaces:**
- Consumes: Task 4's `names` and `pod_model_tab_names`.
- Produces: `static bool unplaced(const pod_model_t *, const pod_agent_t *)`: `m->has_window`,
  `m->selected < m->tab_count`, the agent's `host` is `""` or `POD_APP_HARNESS`, no tab names it, and some tab has
  `!members_known` (the daemon trimmed its ids: `cableSession.ts` `swarmsMessage`). `list_of` returns `m->selected` for
  such an agent after the app-ring check and before Recent; `frame_list` also holds the open agent of a frame on
  `m->selected` while `unplaced` is true.

- [ ] **Step 1: Write the failing test** `nav_test_front_tab_when_ids_left_out`, beside Task 4's: `fresh()`, then Build
  `{a1, a2, a3}` selected and Docs with `agents` 2 and no ids; a library row a5. A notice for a5 opens it on
  `tab_id` `"s1"`, `pod_nav_sync` keeps it, swipes stay in Build. Today's rules kept: with every tab's ids known, a9 (no
  tab) opens on Recent; a5 with `host` "orca" (`pod_model_agent_app`) opens as today; with `selected == tab_count`,
  Recent. Then the frame of Task 6's last attempt that fits (`member ids dropped`: no tab has ids, the selected tab
  keeps its tiles): `fresh()`, then Build selected with tiles `{a1, a2, a3}` and no ids, Docs `agents` 2 with no ids; a
  notice for a5 opens it on `tab_id` `"s1"`, `pod_nav_sync` keeps it there and swipes stay in Build. (The draft's case
  of one tab with no ids and no tiles is dropped: with a tab listed the daemon never sends it, Decision 6.)
- [ ] **Step 2: Run it and see it fail.** `bash devices/harness-pro/firmware/test/run.sh` → `test_pod_nav` aborts on the
  `"s1"` check (Recent). Commit the test alone.
- [ ] **Step 3: Implement** `unplaced` and its two uses; the `list_of` comment names the rule.
- [ ] **Step 4: Run the tests.** `bash devices/harness-pro/firmware/test/run.sh` → PASS.
- [ ] **Step 5: Commit.**

Depends on: Task 4. Effort: high.

### Task 6: a trimmed swarms frame keeps every tab's ids before the tiles; no window logs no trim (decision 11)

**Files:**
- Modify: `cli/src/cable/cableSession.ts` (`swarmsMessage` and its comment, 3757-3798; nothing else)
- Modify: `devices/harness-pro/docs/cable.md` (the `swarms: "members-v1"` row, line 53: the shrink order)
- Test: `cli/src/cable/cableSession.spec.ts` (`describe('hello capabilities')`, right after `'keeps the swarms frame under
  the cap, shrinking members, then ids, then to the selected tab'`)

**Interfaces:**
- Produces, to a device that says `swarms: "members-v1"` (no new key; Decision 6):
  - no window (`swarms: []`): `{t:"swarms", selected:"", items:[], tiles:[]}`, as today, with no `too large` log line;
  - the shrink order, each tried at every tab count before a tab is left out: (1) every tab's `agentIds` + `members`,
    with `tiles`; (2) every tab's `agentIds`, with `tiles`; **(3, new) every tab's `agentIds`, `tiles: []`**: `{t:"swarms",
    selected, items:[{id, name, agents, agentIds, panes}, …every tab], tiles:[]}`; (4) the selected tab's `agentIds`, with
    `tiles`; (5) no `agentIds`, with `tiles`. Then fewer tabs, as today. Bound: `fitsFrame` (7936 B, 480 tokens).
  - the log: `cable: swarms too large for one frame — <parts>`, parts joined by `, `: `<label> dropped` for attempt
    2-5 (`member names`, `tiles`, `ids of the other tabs`, `member ids`) and `<k> tab(s) left out` when tabs were left
    out. The fall-through after the loop stays as a guard with its line (`tiles dropped, selected tab only`); its
    comment says a listed tab never reaches it under the window's ceilings.
- Unchanged: a device that does not say `members-v1` (the round): `build(swarms, () => false)`, its tiles, no budget.

- [ ] **Step 1: Write the failing tests.**
  - `it('a Pro with no window gets an empty swarms frame and logs no trim')`: `const lines: string[] = []`;
    `connect(makeHost({ log: (l) => lines.push(l) }))` (the default `listSwarms` is empty); `port.say(PRO_HELLO)`; wait
    for one `swarms`; it `toMatchObject({ selected: '', items: [], tiles: [] })`;
    `expect(lines.filter((l) => l.includes('too large'))).toEqual([])`.
  - `it("drops the tiles before the other tabs' ids, so a Pro places every tab's agents (decision 11)")`: `tabs` = 8
    tabs of 20 `uuid(t * 100 + i)`; `tiles` = 24 tiles of a 6 × 4 grid (`x1: (k % 6) * 166`, `y1: Math.floor(k / 6) *
    250`, `x2: x1 + 166`, `y2: y1 + 250`), `agentId` `tabs[0][k]` for `k < 20` and `''` after;
    `listSwarms: () => ({ ...swarmsOf(tabs), tiles })` (selected `t1`); log lines kept as above; `PRO_HELLO`. The frame:
    `items.map((i) => i.agentIds)` equals `tabs`, `tiles` equals `[]`, `jsonTokens(frame) <= 480`, and the same frame
    with the tiles put back (`flat` as `swarmsMessage` writes them: `{x1, y1, x2, y2, a}`) has `jsonTokens > 480` (the
    test reaches the trim); one log line contains `swarms too large for one frame — tiles dropped` and none contains
    `ids of the other tabs`. Then a plain hello (`{ t: 'hello', product: 'harness', mac: 'aa:bb' }`) on a new session
    over the same host: no item has `agentIds`, `tiles` has 24 rows (the round unchanged).
  - Kept as they are: `'keeps the swarms frame under the cap, shrinking members, then ids, then to the selected tab'`
    (24 × 24 ids do not fit even without tiles: t6's ids only), `'drops member names before ids …'`,
    `'pro hello sends every tab its ids, and a plain hello none'`.
- [ ] **Step 2: Run them and see them fail.** `cd cli && npx vitest run src/cable/cableSession.spec.ts -t "empty swarms frame|decision 11"`
  → FAIL: the no-window test finds `cable: swarms too large for one frame — tiles dropped, selected tab only`; the
  decision 11 test finds `agentIds` only on `t1` (attempt 4 fit first). Commit the tests alone.
- [ ] **Step 3: Implement.** In `swarmsMessage`, after the `!this.swarmMembers` return: `if (!swarms.length) return
  build([], () => false)`. Insert `build(list, () => true, false, false)` as the third attempt and build the log as the
  Interfaces say. The cable.md row's shrink order: "ids + members for all tabs, then ids for all tabs, then ids for all
  tabs without tiles, then ids for the selected tab only, then none; then fewer tabs. No window sends an empty list,
  which is not a trim."
- [ ] **Step 4: Run the tests.** `cd cli && npx vitest run src/cable/cableSession.spec.ts && npm run typecheck` → PASS.
- [ ] **Step 5: Commit** (code, the cable.md row).

Depends on: none (it shares `cableSession.ts` and its spec with Task 1, in other functions and another `describe`).
Effort: high.

## Order

Tasks 1, 4 and 6 start at once (Task 6 shares two files with Task 1 in hunks of their own). Longest chain: Task 1 →
Task 2 → Task 3. Task 5 after Task 4.

## Verification

- **PR CI** (runs by itself on the ready PR): the CLI's Linux unit checks for `cli/`; `firmware-checks`
  (`devices/harness-pro/firmware/test/run.sh`), `pro-firmware-build`, `pro-golden` (`test/golden.sh --check`, expected
  unchanged: no drawing changes); `max-host-checks` (`devices/harness-max/firmware/test/run.sh`), the Max builds
  `pod_model.c`; `windows-e2e` x64 (`cli/src/cable/`).
- **Pro and Max host suites, locally, on the final head** (also in CI): `bash devices/harness-pro/firmware/test/run.sh`
  (needs `IDF_PATH`'s cJSON, default `~/esp/esp-idf-5.5.4`) and `bash devices/harness-max/firmware/test/run.sh`, both
  PASS.
- **CLI specs touched**, on the final head: `cd cli && npx vitest run src/cable/cableHost.spec.ts
  src/cable/cableSession.spec.ts src/cable/cableFleet.spec.ts src/services/devices.spec.ts && npm run typecheck`.
- **Local gates:** `python3 scripts/local-checks.py --list cli/src/cable/cableHost.ts cli/src/cable/cableSession.ts
  cli/src/cable/cableFleet.ts cli/src/services/devices.ts devices/harness-pro/firmware/main/pod/pod_nav.c
  devices/harness-pro/firmware/main/pod/pod_model.c devices/harness-pro/docs/cable.md` names `cli-core` (`npm run test:core` in `cli/`, for
  `src/services/`). A tester runs `python3 scripts/local-checks.py --run` from a clean tree at the final commit; its
  output goes in the PR body before the push.
- **Dial app eval, tier A**, on this Mac once the PM grants it (no other suite meanwhile):
  `cd cli && npm run eval:dial-apps -- --tier a` → no drop from `src/testing/dialAppEval/baseline.json`. Its Pro
  scenarios run the Pro sim built from this branch (`test_pro_sim.sh`'s firmware); Orca's scenarios check the ring and
  the Pro card's count against the `apps` frame, which Task 2 keeps equal.
- **What PR CI does not run, by area:** `test:core` (above). None of the rest applies: no serial or PTY code in
  `src/cable/`, no CLI flow beyond the dial hosts PR CI runs, no Desktop, Device app or OS change.
- **On a device: none by the team.** The PM builds the Pro with ESP-IDF; Diego benches by OTA after the merge (a check
  only the user does): Orca with two worktrees (the Pro's Orca ring and card are the worktree on screen, and follow a
  switch); Harness with two tabs and a notice from the back tab (it opens in that tab, swipes stay there); the window
  closed (the round's and the Pro's Harness ring is the last tab, its card the same count); the Pro's dial
  log (its `[daemon]` lines) shows no `swarms too large for one frame` line at a window close or a
  Pro reconnect with the window closed (Task 6). The frame past the ids' bound (about 134 agents over 24 tabs) is not a
  bench check: Task 5's and Task 6's host tests cover it.

## Questions answered (PM, 2026-12-08)

The draft's questions are answered in the spec's decisions:
1. Q1, the Harness card with no window: the last tab's live agents (decision 7). Task 3 as drafted.
2. Q2, an agent no tab names while the frame is trimmed: the front tab's room (decision 8). Decision 11 (P2 update)
   adds Task 6 and narrows Task 5 to the frame past the ids' bound: the nine `tiles dropped, selected tab only` lines
   of Diego's log are the empty no-window frame, not a trim (Decision 6 of this plan).
6. Open (P2 update): carry members past the ids' bound with a compact new field (a hex string of 32-bit id hashes per
   tab, which the firmware's `member_hash` already uses)? Not planned: no evidence of a frame that large, and a protocol
   change for older firmware to ignore. Ask if the PM wants it.
3. Q3, Orca's card at 0: accepted; the Pro hides it as today (decision 9). Task 2 as drafted.
4. Q4, no window, an agent outside the last tab: Recent as today, no task (decision 10).
5. Q5, evidence for #4860: the notice's agent id was not checked; not blocking.
