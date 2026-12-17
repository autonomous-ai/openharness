# Phone: Find keeps the picked tab, one choice with Home's, in the desktop's order (#5593) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Find's tab chip and Home's tab become one kept pick (a tab id, or nothing for All) that survives restarts,
and within a tab Find lists, and opens with, the tab's harnesses in the desktop's order.

**Architecture:** `PhoneDesk`'s `activeTabId` becomes the pick and hands every change to a new `onPicked` callback,
which `AppNotifier` wires to `phone_last_tab_v1` (All deletes the key). `AppNotifier` owns the rules: an id the
settled desk does not show reads as All, and `noteDeskTab` moves the pick only when an agent is opened outside the
picked tab. Home calls it once per agent opened, not on every build. Find drops `_tabId` and its per-tab sort and
reads and writes the pick; a tab's order comes from `DeskTab.panes` through `DeskTabFilter`. A harness made here goes
to the tab its caller hands in (Find's chip, or on All the tab holding the agent on screen; a fork, its source's tab),
else the pick, and making one moves no pick.

**Tech Stack:** Flutter 3.47.2 (Dart), `mobile/` only. `flutter_test` widget and unit tests.

**Spec:** [docs/plans/2026-12-17-find-keeps-tab-design.md](2026-12-17-find-keeps-tab-design.md). Read it before any task.

## Global Constraints

- Flutter is `/Users/macken/harnesses/flutter/bin/flutter` (3.47.2, the pinned version). `flutter pub get` has run
  once in the worktree's `mobile/` (2026-12-17, for the render check); run it again only if `.dart_tool` is gone.
- Tests run from `mobile/` as `env -u TMUX flutter test <files>`.
- Storage: only the existing `phone_last_tab_v1` key, in the phone's state file. A tab id, or no value for All.
  Writing All deletes the key. Nothing else is stored, synced or sent.
- An unknown id reads as All only once the desk's first read has settled (`AppNotifier.deskSettled`). Reading never
  writes.
- Who moves the pick: a chip picked in Find (a tab or All), Close Tab on the picked tab (All), a tab made here (the
  `+` New Tab, `PhoneDesk.createTabFor`, as today), an agent opened outside the picked tab (that agent's tab, or
  All), and sign-out (All, and the key is removed). Nothing else: a harness made here (`PhoneDesk.adopt`) moves no
  pick, and neither does closing Find.
- On All, opening an agent moves nothing.
- On All, a harness made here joins the tab of the agent on screen, as today: Find's New Harness and Fork hand that tab
  in. In a tab, it joins the picked tab.
- All, and any typed query, stay exactly as today: All's sections (`needs you` / `recent` / current / paused) and the
  opened-order freeze; the matches' order when typed.
- No copy, chip or layout change. The design doc is not touched (it has no phone Find chip section).
- No new dependency, no log line with a tab id or name.
- New tests use no real-time waits (`Future.delayed`); use `tester.pump(Duration)` and `pumpEventQueue()`.
- Comments say why, in the files' own style. Remove comments the change makes untrue.
- Every changed `.dart` file passes `dart format` with the pinned Flutter (`mobile-checks` checks it).
- Platforms: iOS and Android, shared Dart code only.

## Decisions this plan makes (spec: "Left to the planner")

Q1-Q4 below are the leader's answers of 2026-12-17 to the draft's open questions (spec: "Decided").

1. **The pick lives in `PhoneDesk._activeTabId`** (raw, null = All). `PhoneDesk` hands every change to `onPicked`;
   `AppNotifier` wires it to `LastOpenedAgent.rememberTab`. So every path that moves the pick keeps it, with one
   wire: `select`, `note`, `createTabFor`, `closeTab`, `reset`. The launch's read-back goes through
   `PhoneDesk.restore`, which does not hand it on: the value is already stored.
2. **`select` vs `note`:** `select` is a pick by hand and notifies. `note` is silent (it is called from Home's build).
   The pick rule lives in `AppNotifier.noteDeskTab`, which needs the tabs this phone shows (`profileDeskTabs`).
   `PhoneDesk.note` stays a plain silent setter.
3. **Home applies the rule once per agent opened, not on every build.** Home rebuilds on every notify, Find's chip
   included. Judged on every build, a chip picked over an agent that tab does not hold would be moved straight back.
   Home records the agent it last judged (`_pickFollowedFor`). It judges only once the agent is in the group Home
   worked out for it: an agent whose terminal is still being verified is in no group yet.
4. **`DeskTabFilter` carries each agent's place in the tab** (`places`, pane key → index), replacing its key set. The
   desk already de-duplicates panes (`DeskTab.fromJson`).
5. **The spec's "Find on All" example** reads as Find showing every harness while a tab is picked (a project or
   machine walked into, where no chips are drawn). Opening from there follows the rule like any other open. With
   Find's chip on All, the pick is All and nothing moves.
6. **A harness made here (Q1 (b)): the caller hands in its tab, and `adopt` moves no pick.** Today `adopt` makes a tab
   handed in the phone's tab. Every tab handed in today is a chip's (Find's, or the pick-up screen's), which after Task 4
   is already the pick, so that move does nothing any more. Under (b), Find on All and Fork hand in the tab of the agent on screen; moving the pick
   there would take the phone off All. So `adopt`'s move goes (Task 1), and one helper,
   `AppNotifier.deskTabHolding(agent)`, names the tab (Task 7): of the shown tabs holding the agent, the pick, else the
   first; null when none does. `adopt` still falls back to the pick when nothing is handed in (the empty Home's `+`,
   the pick-up screen on All). A fork whose source is in no tab therefore joins the pick, which is All unless a chip
   was picked and Find closed without an open (Q3); today it joins no tab. Accepted: that tab is the one the person
   picked.
7. **Sign-out clears the kept pick (Q2):** `PhoneDesk.reset` hands All on, which removes `phone_last_tab_v1`.
   `phone_last_agent_v1` is unchanged.
8. **A chip picked, then Find closed without an open, stays picked (Q3).** Nothing on Find's close moves the pick, and
   Home judges only an agent opened (decision 3).
9. **Renders, not phone shots (Q4).** The render suite (`test/render/phone_screens_render_test.dart`) already draws the
   phone's screens to PNGs in the Mac's SF faces, so Find in a tab is drawn there, at an iPhone 14 size and an Android
   (Pixel 7) size, beside the click-through test rather than in it: the click-through test runs in every suite run and
   must write nothing. The suite today only works where the SF Pro and SF Mono files are installed in
   `/Library/Fonts`; this Mac Studio has only `Arial Unicode.ttf` there, and on 2026-12-17 the `'find'` renders
   failed with `PathNotFoundException` on `/Library/Fonts/SF-Mono-Regular.otf` and drew grey boxes. Task 6 falls back
   to the faces every Mac has (`/System/Library/Fonts/SFNS.ttf`, `SFNSMono.ttf`), as
   `test/phone_edge/account_profile_shots_test.dart` loads them.

## Review Focus

1. **Launch before the desk answers.** The pick read back from storage must not be dropped or judged against an
   empty desk. Once the desk answers, the agent on screen is judged. Tests: Task 2 `before the desk has answered is
   not judged yet`, Task 3 `at launch the pick waits for the desk, then follows the agent reopened`.
2. **A chip picked over an agent that tab does not hold.** Home's next rebuild must not move it back. Test: Task 3
   `a tab picked while the agent on screen is elsewhere stays picked`.
3. **An agent opened while its terminal is still being verified.** It is in no group, and Home falls back to the
   picked group. Judging then would wrongly leave the pick and never look again. Test: Task 3 `an agent still being
   verified moves the pick once it can be opened`.
4. **A picked tab closed elsewhere, then a profile change.** `_keepActiveDeskTabShown` would revive the stale id as
   the first shown tab; it must stay All. Test: Task 2 `a profile change does not turn a tab closed elsewhere into
   the first shown tab`.
5. **A query typed within a tab.** The matches keep their ranked order and the list a row opens with follows it, not
   the desk's order. Test: Task 4 `typed, a tab narrows the matches and keeps their order`.
6. **A harness made on All.** It joins the tab of the agent on screen, and the pick stays All (no key written). Tests:
   Task 7 `on All it joins the tab of the harness on screen`, `a fork made on All joins its source's tab, and the pick
   stays All`; Task 1 `a tab handed to a new harness counts on All too, and moves no pick`.
7. **Sign-out.** The kept pick is removed, not only the in-memory one. Test: Task 2 `signing out clears the kept
   pick`.

---

## Files and task map

| File | Task(s) | What changes |
| --- | --- | --- |
| `mobile/lib/core/last_opened_agent.dart` | 1 | `rememberTab(String?)`: null deletes the key |
| `mobile/lib/state/phone_desk.dart` | 1 | `onPicked`, private `_pick`, `restore`; every pick change goes through `_pick`; `adopt` moves no pick |
| `mobile/lib/state/app_state.dart` | 2, 7 | 2: wire `onPicked`; `activeDeskTabId` reads unknown as All once settled; `noteDeskTab` rule returns `bool`; `restoreDeskTab`; `_rememberDeskTab` removed; `_keepActiveDeskTabShown` skips an id the desk no longer has. 7: `deskTabHolding`; `forkAgent` hands its source's tab to `adopt`; `createAgent`'s comment |
| `mobile/lib/phone/agent_home.dart` | 2 (`_readLast` only), 3 | restore through `restoreDeskTab`; the rule once per agent opened |
| `mobile/lib/phone/desk_groups.dart` | 4 | `DeskTabFilter.places`/`placeOf`; `activeDeskGroup` doc says "the pick" |
| `mobile/lib/phone/phone_search_results.dart` | 4 | `_tabId` and the per-tab sort go; chips read and write the pick; desk order; hand-over in that order |
| `mobile/lib/phone/terminal_search.dart` | 4, 7 | 4: the comment at 266-277. 7: `_newAgent` hands in, on All, the tab holding the harness on screen; the comment's All sentence |
| `mobile/test/last_opened_agent_test.dart` | 1 | new test |
| `mobile/test/phone_desk_test.dart` | 1 | `onPicked` in `deskOver`; new tests; `adopt`'s test at 418 moves no pick |
| `mobile/test/desk_writes_test.dart` | 1, 2 | 1: the assertion at 104 (the pick stays). 2: set-up lines |
| `mobile/test/desk_pick_test.dart` (new) | 2, 7 | 2: the pick at `AppNotifier` level, sign-out included. 7: `deskTabHolding` |
| `mobile/test/desk_full_tab_test.dart`, `app_state_phone_paths_test.dart`, `find_tab_actions_test.dart` | 2 | set-up lines (see Task 2) |
| `mobile/test/find_tab_new_harness_test.dart` | 2, 7 | 2: set-up lines. 7: the All test at 103 and the header comment |
| `mobile/test/phone_launch_tab_test.dart` | 3 | new group |
| `mobile/test/desk_groups_test.dart` | 4 | new test |
| `mobile/test/find_keeps_tab_test.dart` (new) | 4, 5 | Task 4 creates it (Find in a tab); Task 5 adds the shell click-through |
| `mobile/test/render/phone_screens_render_test.dart` | 6 | the fonts' fallback, a phone size for `pumpScreen`, and two render cases |
| `mobile/test/state/fork_agent_test.dart` | 7 | new group |

**Order and parallelism:** 1 → 2 → (3 ∥ 4) → (5 ∥ 6 ∥ 7), with 5 also after 3. Shared files, each in task order:
`desk_writes_test.dart` (1, 2); `agent_home.dart` (2, 3); `app_state.dart`, `desk_pick_test.dart` (2, 7);
`find_tab_new_harness_test.dart` (2, 7); `terminal_search.dart` (4, 7); `find_keeps_tab_test.dart` (4, 5). 3 and 4
share no file, nor do any two of 5, 6 and 7.

| # | Task | Effort | Depends on | Shared files |
| --- | --- | --- | --- | --- |
| 1 | The pick is kept: `onPicked`, `restore`, All deletes the key; `adopt` moves no pick | medium | nothing | `desk_writes_test.dart` (with 2) |
| 2 | One value in `AppNotifier`: read, kept, moved by an agent opened outside it; sign-out clears it | high | 1 | `agent_home.dart` (3); `app_state.dart`, `desk_pick_test.dart`, `find_tab_new_harness_test.dart` (7); `desk_writes_test.dart` (1) |
| 3 | Home: the pick follows an agent opened outside it, once per agent | high | 2 | `agent_home.dart` (2) |
| 4 | Find reads and writes the pick, lists a tab in the desktop's order | high | 2 | `find_keeps_tab_test.dart` (5); `terminal_search.dart` (7) |
| 5 | The click-through through the phone's shell | high | 3, 4 | `find_keeps_tab_test.dart` (4) |
| 6 | Renders of Find in a tab, iPhone and Android sizes | medium | 4 | none |
| 7 | On All, a harness made here joins the tab of the agent on screen | medium | 2, 4 | `app_state.dart`, `desk_pick_test.dart`, `find_tab_new_harness_test.dart` (2); `terminal_search.dart` (4) |

---

### Task 1: The pick is kept: `onPicked`, `restore`, and All deletes the key; `adopt` moves no pick

**Effort:** medium · **Depends on:** nothing · **Shares:** `desk_writes_test.dart` with Task 2 (one assertion here,
set-up lines there)

**Files:**
- Modify: `mobile/lib/core/last_opened_agent.dart` (`rememberTab` 103-107, `_tab` 30, docs 24-27)
- Modify: `mobile/lib/state/phone_desk.dart` (ctor 33-41, `activeTabId` 129-144, `adopt` 280-318 and
  `_adoptingTab` 332-346, `createTabFor` 380, `closeTab` 421, `reset` 625, class doc 30-31)
- Test: `mobile/test/last_opened_agent_test.dart`, `mobile/test/phone_desk_test.dart`
- Modify (one assertion): `mobile/test/desk_writes_test.dart` (104)

**Interfaces:**
- Produces: `void LastOpenedAgent.rememberTab(String? tabId)`. A tab id is written to `phone_last_tab_v1`; null
  deletes the key. No de-duplication here: `PhoneDesk` hands over only changes. The `_tab` field goes.
- Produces: `PhoneDesk({..., void Function(String? tabId)? onPicked})`. Called with the new pick (null = All) each
  time `_activeTabId` changes, through one private `void _pick(String? tabId)` that returns early when unchanged.
- Produces: `void PhoneDesk.restore(String tabId)`, which is `_activeTabId ??= tabId`. It does not call `onPicked`
  or `onChanged`.
- Unchanged signatures: `select(String?)` (`_pick` + `onChanged`), `note(String?)` (`_pick`, silent),
  `String? get activeTabId` (raw), `adopt(...)`, `refusalForNewAgent(...)`.
- `adopt` (decision 6): the tab handed in (`tabId`) is where the agent goes, when the desk still has it, else the pick;
  it no longer moves the pick. `if (picked) _activeTabId = tab.id;` goes, and `_adoptingTab` returns the tab alone.
  `createTabFor` (the `+` New Tab) still makes its new tab the pick.

- [ ] **Step 1: Write the failing tests**

`test/last_opened_agent_test.dart`, with `MemoryKeyValueStore` from `voice_fakes.dart`:
- `test('the tab kept is read by the next launch, and All leaves nothing to read', ...)`:
  `rememberTab('t2')`, `pumpEventQueue()`, `store.values['phone_last_tab_v1'] == 't2'`, and a new
  `LastOpenedAgent(store).readTab()` returns `'t2'`. Then `rememberTab(null)`, `pumpEventQueue()`:
  `store.values.containsKey('phone_last_tab_v1')` is false, and a new record's `readTab()` returns null.

`test/phone_desk_test.dart`: add `final picks = <String?>[]` (cleared in `setUp`) and `onPicked: picks.add` to
`deskOver`. Then add:
- `'every change of the pick is handed on to be kept, All included, and nothing else is'`: `join()`, `select('t2')`,
  `note('t1')`, `select('t1')`, `select(null)` gives `picks == ['t2', 't1', null]`.
- `'a tab made here becomes the pick'`: `createTabFor(...)` gives `picks.last == desk.activeTabId`, the new tab's
  id.
- `'closing the picked tab makes All the pick; closing another leaves it'`: `select('t1')`, then `closeTab('t2')`
  gives `picks == ['t1']`; `closeTab('t1')` gives `picks == ['t1', null]`.
- `'the pick read back at launch is taken only while nothing is picked, and is not handed on'`: `restore('t2')`
  gives `activeTabId == 't2'`, `picks` empty and `changes` unchanged. Then `select('t1')`; `restore('t2')` leaves
  `activeTabId == 't1'`.
- `'signing out makes All the pick'`: `note('t1')`, `reset()` gives `picks.last == null` (Q2: sign-out clears the
  kept pick).

Change one existing test in `phone_desk_test.dart`, `'a tab picked by hand counts with the phone in no tab too'`
(418): rename it `'a tab handed to a new harness counts on All too, and moves no pick'`. The agent still lands in `t2`
and the write still names `t2`; `desk.activeTabId` is now null, and the `adopt` adds nothing to `picks`.

In `desk_writes_test.dart`, `'an agent created for a picked tab joins it, not the tab the phone is in'`: the last
pick assertion at 104 becomes `expect(app.activeDeskTabId, 't1')` (the harness joins t2; the pick stays).

- [ ] **Step 2: Run them and see them fail**

Run: `cd mobile && env -u TMUX flutter test test/last_opened_agent_test.dart test/phone_desk_test.dart test/desk_writes_test.dart`
Expected: compile errors (`rememberTab(null)`, `onPicked`, `restore`), or failures on `picks` and on the pick after
`adopt` (`t2` where null and `t1` are expected).

- [ ] **Step 3: Implement**

Route every assignment of `_activeTabId` in `phone_desk.dart` through `_pick`, except `restore`. Remove `adopt`'s
move of the pick. The class doc and `activeTabId`'s doc say it is the tab picked, Find's chip and Home's tab alike, or
null for All. `adopt`'s doc: `tabId` is the tab the agent joins (Find's chip, or on All the tab of the agent on screen;
a fork's source tab), else the pick; making an agent moves no pick. Update the `LastOpenedAgent` docs on `_tabKey`
and `readTab` the same way.

- [ ] **Step 4: Run them and see them pass**

Same command. Expected: all pass, the existing `phone_desk_test.dart` tests included (`note` and `select` keep their
semantics; `'a picked tab closed on another computer meanwhile leaves the agent in the tab the phone is in'` still
falls back to the pick).

- [ ] **Step 5: Commit** `mobile/lib/core/last_opened_agent.dart mobile/lib/state/phone_desk.dart` and the three
  tests: "Phone desk: every change of the picked tab is handed on to be kept; All deletes it; making a harness moves
  no pick (#5593)".

---

### Task 2: One value in `AppNotifier`: the pick read, kept, and moved by an agent opened outside it; sign-out clears it

**Effort:** high · **Depends on:** Task 1 · **Shares:** `agent_home.dart` with Task 3; `app_state.dart`,
`desk_pick_test.dart` and `find_tab_new_harness_test.dart` with Task 7; `desk_writes_test.dart` with Task 1

**Files:**
- Modify: `mobile/lib/state/app_state.dart` (`_desk` 677-683; `_keepActiveDeskTabShown` 788-799; 813-836)
- Modify: `mobile/lib/phone/agent_home.dart` (`_readLast` 337-341 only)
- Create: `mobile/test/desk_pick_test.dart`
- Modify (set-up lines only): `test/desk_writes_test.dart` (68, 91, 120, 154, 188), `test/desk_full_tab_test.dart`
  (`app.noteDeskTab('full')` in "nor is one made with the phone in a full tab", and `app.noteDeskTab('t2')` in "Find
  narrowed to a full tab"), `test/app_state_phone_paths_test.dart` (141), `test/find_tab_actions_test.dart` (37),
  `test/find_tab_new_harness_test.dart` (31, 179)

**Interfaces:**
- Consumes: Task 1's `onPicked`, `restore`, `rememberTab(String?)`.
- Produces:
  - `String? get AppNotifier.activeDeskTabId`. It is the raw pick while it is null or `!deskSettled`; once settled,
    it is the pick when `profileDeskTabs` has that id, else null.
  - `void selectDeskTab(String? tabId)`, which is `_desk.select(tabId)`. Kept by `onPicked`; All included.
  - `bool noteDeskTab(String? tabId)`. Home opened an agent and put it in group `tabId` (null: no tab holds it).
    Using the raw pick `p`, in this order:
    1. `p == null`: return true, nothing moves (All).
    2. `!deskSettled || deskTabs.isEmpty`: return false, nothing moves (nothing to judge by yet; Home asks again).
    3. `profileDeskTabs` has no tab `p`: return true, nothing moves (it reads as All).
    4. Otherwise `_desk.note(tabId)` when `p != tabId`, and return true.
  - `void restoreDeskTab(String tabId)`, which is `_desk.restore(tabId)`.
- `_desk`: `onPicked: (tabId) => lastOpenedAgent.rememberTab(tabId)`. The closure reads the field lazily, as `read`
  and `write` already do.
- `_rememberDeskTab` is removed; `_keepActiveDeskTabShown` keeps the pick through `_desk.note` alone.
- `_keepActiveDeskTabShown` returns early when `_desk.tabs` has no tab with the pick's id. This replaces its
  `_desk.tabs.isEmpty` check: an id the desk no longer has reads as All and is not revived as the first shown tab.

- [ ] **Step 1: Write the failing tests** in `test/desk_pick_test.dart`

Rig: `deskApp(PagerConn(), opensTerminals: false, tabs: [deskTab('t1', 'Desktop', ['a', 'b']), deskTab('t2',
'Docker', ['c'])], storage: store)`, with `store = MemoryKeyValueStore()`. For "before the desk answers", use
`pagerApp(PagerConn(), storage: store)` with `app.api` set to a `DeskApi` subclass whose `desk()` awaits a
`Completer`. Start the read with `unawaited(app.deskSyncForTest())`, and end with `app.handleAppPaused()` so no poll
is left running.

- `'a pick is kept in phone_last_tab_v1, and All removes it'`: `selectDeskTab('t2')`, `pumpEventQueue()`, store
  `'t2'`. `selectDeskTab(null)`: the key is gone and `activeDeskTabId` is null.
- `'before the desk has answered, the pick read back stands; once it has, an id it does not have reads as All'`:
  store seeded `'gone'`, `restoreDeskTab('gone')`, read in flight: `deskSettled` false, `activeDeskTabId == 'gone'`.
  Complete the read (tabs t1 only), `pumpEventQueue()`: `activeDeskTabId` null, store still `'gone'` (reading never
  writes).
- `'a tab closed on another computer reads as All, and the kept pick is left alone'`: `selectDeskTab('t2')`, then
  `deskApiOf(app).tabs = [t1]`, `revision++`, `await syncDesk(app)`: `activeDeskTabId` null, store `'t2'`.
- `group('an agent opened', ...)`:
  - `'on All moves nothing'`: `noteDeskTab('t2')` returns true; `activeDeskTabId` null; no key in store.
  - `'inside the picked tab moves nothing'`: `selectDeskTab('t1')`, then `noteDeskTab('t1')` returns true, pick
    `'t1'`.
  - `'outside the picked tab moves the pick to its tab, or to All when no tab holds it'`: `selectDeskTab('t1')`,
    `noteDeskTab('t2')` gives pick and store `'t2'`; `noteDeskTab(null)` gives pick null and no key.
  - `'before the desk has answered is not judged yet'`: `pagerApp` with storage seeded `'t2'` and the desk never
    read, `restoreDeskTab('t2')`. `noteDeskTab(null)` returns false and the store keeps `'t2'`. After
    `syncDesk(app)`, `activeDeskTabId == 't2'`.
  - `'with the picked tab closed elsewhere moves nothing: that pick reads as All'`: pick t2, closed elsewhere (as
    above). `noteDeskTab('t1')` returns true, `activeDeskTabId` null, store `'t2'`.
- `'a profile change does not turn a tab closed elsewhere into the first shown tab'`: pick t2, closed elsewhere,
  `setMachineProfile('m')`: `activeDeskTabId` null. Without the guard it is `'t1'`.
- `'signing out clears the kept pick'` (Q2): a signed-in `viewer.viewerApp(storage: store)` (the fixture imported
  `as viewer`, as in `desk_full_tab_test.dart`) with `rig.api.deskTabs = [t1, t2]`, set up as that file's fork test
  does (`bootstrap`, `deskSyncForTest`, `handleAppPaused`). `selectDeskTab('t2')`, `pumpEventQueue()`: store `'t2'`.
  `await rig.app.logout()` (as `app_state_machines_test.dart:319` signs out), `pumpEventQueue()`:
  `phone_last_tab_v1` is gone and `activeDeskTabId` is null. Red before this task: nothing hands the reset's All to
  the store.

- [ ] **Step 2: Run and see them fail**

Run: `cd mobile && env -u TMUX flutter test test/desk_pick_test.dart`
Expected: compile error (`restoreDeskTab`, `noteDeskTab`'s return value), then failures on the stored value, the
rule and sign-out.

- [ ] **Step 3: Implement in `app_state.dart`** per the Interfaces block, with the docs saying what each now means.
  Sign-out needs no code of its own: both sign-out paths (`_signedOutAtRuntime`, `_endSession`) call `_desk.reset()`,
  which hands All to `onPicked`, which removes the key. In
  `agent_home.dart` `_readLast`, replace `if (tabId != null && widget.notifier.activeDeskTabId == null)
  widget.notifier.noteDeskTab(tabId);` with `if (tabId != null) widget.notifier.restoreDeskTab(tabId);`: the
  "nothing picked on this run" guard is now `restore`'s. Leave the Home build's `noteDeskTab(group.id)` call
  (around line 1005) for Task 3.

- [ ] **Step 4: Update the existing callers that set "the tab the phone is in"**

`noteDeskTab` no longer sets the pick from All, so these set-up lines would silently do nothing:
- `desk_writes_test.dart` (5 sites), `desk_full_tab_test.dart` (2), `app_state_phone_paths_test.dart` (1): change
  `noteDeskTab(x)` to `selectDeskTab(x)`. Their comments now say "the tab picked" instead of "what the home screen
  records".
- `find_tab_actions_test.dart:37`: delete `shown.noteDeskTab('t1')`. Find now opens on the pick, and these tests
  are about the chip menu from All. Their assertions do not change.
- `find_tab_new_harness_test.dart:31` and `:179`: use `selectDeskTab('t1')`. Find opens on Desktop, as on a phone
  whose pick is Desktop. The test at 103 and the header comment are Task 7's.

No test is deleted.

- [ ] **Step 5: Run and see them pass**

Run: `cd mobile && env -u TMUX flutter test test/desk_pick_test.dart test/phone_desk_test.dart test/desk_writes_test.dart test/desk_full_tab_test.dart test/app_state_phone_paths_test.dart test/find_tab_actions_test.dart test/find_tab_new_harness_test.dart test/phone_launch_tab_test.dart test/desk_groups_test.dart test/phone_restore_last_agent_test.dart`
Expected: all pass (`phone_launch_tab_test.dart` proves the launch still reads the kept tab through `restoreDeskTab`).

- [ ] **Step 6: Commit** the files above: "Phone: one picked tab in AppNotifier, kept across launches; an unknown id
  reads as All once the desk has answered (#5593)".

---

### Task 3: Home: the pick follows an agent opened outside it, once per agent

**Effort:** high · **Depends on:** Task 2 (shares `agent_home.dart`)

**Files:**
- Modify: `mobile/lib/phone/agent_home.dart` (state fields near 132-136; build 996-1005)
- Test: `mobile/test/phone_launch_tab_test.dart`

**Interfaces:**
- Consumes: `bool AppNotifier.noteDeskTab(String? tabId)` (Task 2).
- Produces (private): `AgentRef? _pickFollowedFor`, the agent on screen the pick was last judged for.

- [ ] **Step 1: Write the failing tests** in a new `group('the pick follows the agent opened', ...)` in
  `phone_launch_tab_test.dart`

Open agents as the shell does: `tester.widget<PhoneShellScope>(find.byType(PhoneShellScope)).onOpenAgent('m',
id)`, then pump. Tabs: `t1 Desktop ['a']`, `t2 Docker ['c', 'd']` unless stated.
- `'an agent opened outside the picked tab moves the pick to its tab'`: open `a`, `selectDeskTab('t1')`, open `c`:
  `activeDeskTabId == 't2'`.
- `'a tab picked while the agent on screen is elsewhere stays picked'`: open `a` with the pick on All, then
  `selectDeskTab('t2')` and pump twice (Home rebuilds on the notify): `activeDeskTabId == 't2'`. (Red after Task 2:
  every build's `noteDeskTab('t1')` moves it back.)
- `'an agent still being verified moves the pick once it can be opened'`: `selectDeskTab('t1')`. Replace `c` in
  `app.stateOf('m')!.agents` with the same agent at `terminalAvailable: false` (listed, not yet verified: Home's
  `_pendingEntryFor`), open `c`, pump: `activeDeskTabId == 't1'`. Flip `c` back to `terminalAvailable: true`,
  `app.notifyListeners()`, pump: `activeDeskTabId == 't2'`.
- `'at launch the pick waits for the desk, then follows the agent reopened'`: `pagerApp(PagerConn(), storage:
  store)` with `store` seeded `phone_last_tab_v1 = 't1'` and `phone_last_agent_v1 = {m, c}`, and `app.api =
  DeskApi(tabs: ...)` not yet read. Pump `AgentHome` in the same `PhoneShellScope` rig as `pumpHome`: the pager is
  on `c` and the store still holds `'t1'`. `await syncDesk(app)`, pump: `activeDeskTabId == 't2'` and the store
  holds `'t2'`.

End each test as the file's existing tests do (pump 11 s when storage is used).

- [ ] **Step 2: Run and see them fail**

Run: `cd mobile && env -u TMUX flutter test test/phone_launch_tab_test.dart`
Expected: the "stays picked" test fails (Home moves the pick back to t1 on rebuild), and the "still being verified"
test fails (judged with the fallback group, never judged again).

- [ ] **Step 3: Implement in Home's build**

Give the `isUntabbed` result a name, as `group` is computed today. Then replace `widget.notifier.noteDeskTab(group.id);`
with: judge only when `here != _pickFollowedFor` and `group.holds(here)`; set `_pickFollowedFor = here` only when
`noteDeskTab(group.id)` returns true. `untabbedGroup` holds its own agent, so one `holds` check covers both
branches. Replace the comment above the call with why: once per agent opened, so a chip picked over it stands; and
only once the agent is in its group.

- [ ] **Step 4: Run and see them pass**

Run: `cd mobile && env -u TMUX flutter test test/phone_launch_tab_test.dart test/phone_restore_last_agent_test.dart test/phone/ test/agent_pager_attach_test.dart test/desk_pick_test.dart`
Expected: all pass.

- [ ] **Step 5: Commit**: "Phone Home: the picked tab follows an agent opened outside it, once per agent (#5593)".

---

### Task 4: Find reads and writes the pick, and lists a tab in the desktop's order

**Effort:** high · **Depends on:** Task 2 (can run beside Task 3) · **Shares:** `find_keeps_tab_test.dart` with Task
5; `terminal_search.dart` with Task 7

**Files:**
- Modify: `mobile/lib/phone/desk_groups.dart` (`DeskTabFilter` 91-118, `deskTabFilters` 133-137, `activeDeskGroup` doc 279-283)
- Modify: `mobile/lib/phone/phone_search_results.dart` (`openFirst` 99-115, `_tabId` 130-133, build 234-270,
  `_holdTab` 306-308, `_tab` 331-332, `_narrowed` 339-349, `_find` 386-437 and 493, `_openAgent` 867-889)
- Modify: `mobile/lib/phone/terminal_search.dart` (comment 266-277 only)
- Create: `mobile/test/find_keeps_tab_test.dart` (group `'Find in a tab'`)
- Test: `mobile/test/desk_groups_test.dart`

**Interfaces:**
- Consumes: `activeDeskTabId`, `selectDeskTab(String?)` (Task 2).
- Produces: `DeskTabFilter({required String id, required String name, required Map<String, int> places})`. `places`
  maps each pane key to its index in `DeskTab.panes` (the desktop's order). It replaces `keys`; `isEmpty` and
  `holds` read it. New: `int? placeOf(AgentEntry entry)`.
- Produces (private, replaces `_narrowed`): `static List<PhoneDestination> _listed(List<PhoneDestination> rows,
  DeskTabFilter? tab, {required bool typed})`. With a tab and nothing typed, it returns the tab's rows sorted by
  `placeOf`. Otherwise it returns `rows` narrowed to the tab, in their ranked order (All: `rows` as is). One list,
  used three ways: drawn by `_find`, Enter's first row (`openFirst`), and the list a row opens with (`_openAgent`).

- [ ] **Step 1: Write the failing tests**

`desk_groups_test.dart`: `test("a tab's filter knows each agent's place, in the desk's order", ...)`. Tab `t1`
`['b', 'd', 'a']`: `placeOf` gives b 0, d 1, a 2, and c null.

`find_keeps_tab_test.dart`, `group('Find in a tab', ...)`. Mount `TerminalSearchOverlay` in a `MaterialApp`
**without** a shell, as `find_tab_actions_test.dart` does. A tap then pushes `AgentSwipeHost` with the list
`openAgentPager` was handed. Rig: `deskApp(PagerConn(), opensTerminals: false, tabs: [deskTab('t1', 'Desktop', ['d',
'b', 'a']), deskTab('t2', 'Docker', ['c'])])`. Give the agents distinct names (e.g. `alpha`, `bravo`, `charlie`,
`delta`) so each title matches one row. Read the lit chip as
`tester.widget<DeskTabFilterBar>(find.byType(DeskTabFilterBar)).selected`.
- `'a chip picked is still picked when Find opens again'`: tap `Docker`. `activeDeskTabId == 't2'`. Pump
  `SizedBox`, pump a new overlay: `selected == 't2'`, and only `charlie` is listed. Nothing was opened, so this is
  also Q3 at Find's layer. (Red on main: `_tabId` died with the overlay.)
- `"in a tab Find lists the desktop's order: the one asking keeps its place and its mark"`: `selectDeskTab('t1')`
  before mounting. `showing` is `d`. `b` has a `PendingQuestion` with prompt `Ship it?`, as `_markWaiting` in
  `phone_search_test.dart` builds one. `a` is stopped and resumable (`status: 'stopped'`, a `sessionId`,
  `terminalAvailable: false`). Expected: row tops are in the order delta < bravo < alpha. No `needs you` header.
  `bravo`'s row says `asking` and `"Ship it?"`, `delta`'s says `current`, `alpha`'s says `paused`. Then remove
  `b`'s question and `notifyListeners()`: same order.
- `"the list a row opens with is the tab in the desktop's order"`: pick t1, all four running, tap `alpha`.
  `tester.widget<AgentSwipeHost>(find.byType(AgentSwipeHost)).neighbours!.entries` ids are `['d', 'b', 'a']`.
- `'typed, a tab narrows the matches and keeps their order'`: on All, type a query every agent matches (their
  project, `work`) and record the row order of d, b, a. Tap `Desktop`: the same relative order, not d, b, a, unless
  the ranking happens to give it (pick names so it does not). Tap the first of them: the `neighbours` ids are in
  that ranked order.
- `'Show all tabs puts the pick back on All'`: add an empty tab `t3`, pick it, tap `Show all tabs`:
  `activeDeskTabId` null and `selected` null.

- [ ] **Step 2: Run and see them fail**

Run: `cd mobile && env -u TMUX flutter test test/find_keeps_tab_test.dart test/desk_groups_test.dart`
Expected: compile error on `placeOf`; then the chip test fails (back on All), the order test fails (bravo above
delta, with a `needs you` header), and the hand-over test fails (`search.rows` order).

- [ ] **Step 3: Implement**

- `desk_groups.dart`: `places` and `placeOf` per the Interfaces block. In `activeDeskGroup`'s doc, "the tab this
  phone was already in" becomes the tab picked.
- `phone_search_results.dart`:
  - Delete `_tabId` and its doc.
  - `_tab` reads `widget.notifier.activeDeskTabId`.
  - The chips' `onSelected` is `widget.notifier.selectDeskTab`.
  - Close Tab loses its `setState`: `closeTab` already makes All the pick.
  - `Show all tabs` calls `selectDeskTab(null)`.
  - Build, `openFirst` and `_openAgent` all use `_listed`.
  - In `_find`, the sections and the `_openedOrder` freeze run only when `!typed && plain && tab == null`. In a tab,
    every row goes in `rest` with `current` null. Each row's own words (`asking`, `current`, `paused`) come from
    `_findRow` as before.
  - `_openedOrder`'s doc says it holds All's order.
  - In `_openAgent`, delete the `selectDeskTab(tab.id)` block and its comment (the chip is already the pick Home
    prefers), and hand over `phoneSearchAgentEntries(_listed(search.rows, tab, typed: ...))`.
  - Update `deskTabId`'s doc and the `_find` doc line: in a tab, the desktop's order.
- `terminal_search.dart` 266-277: the chip is the kept pick, which Home no longer re-derives while the form is up,
  and its tab travels with the request (`NewAgentPage.deskTabId`). Drop the clause on All ("on All it is null and
  the tab the phone is in still decides"): Task 7 writes what All does.

- [ ] **Step 4: Run and see them pass**

Run: `cd mobile && env -u TMUX flutter test test/find_keeps_tab_test.dart test/desk_groups_test.dart test/find_tab_actions_test.dart test/find_tab_new_harness_test.dart test/desk_full_tab_test.dart test/phone_search_test.dart test/phone_edge/find_behavior_test.dart test/phone_edge/find_layout_test.dart test/focus_swipes_test.dart`
Expected: all pass. `phone_search_test.dart`'s `'Find holds the order it opened with'` is All's freeze, unchanged.

- [ ] **Step 5: Check nothing is left behind**

Run: `grep -n "_tabId\|_narrowed\|\.keys\b" mobile/lib/phone/phone_search_results.dart mobile/lib/phone/desk_groups.dart`
Expected: no match for `_tabId` or `_narrowed`, and no `DeskTabFilter.keys`.

- [ ] **Step 6: Commit**: "Phone Find: the chip is the kept pick; a tab lists and opens in the desktop's order;
  Find's own per-tab sort goes (#5593)".

---

### Task 5: The click-through: Find keeps the tab, through the phone's shell

**Effort:** high · **Depends on:** Tasks 3 and 4 · **Shares:** `find_keeps_tab_test.dart` with Task 4

**Files:**
- Modify: `mobile/test/find_keeps_tab_test.dart` (new `group('through the phone', ...)`)

**Interfaces:**
- Consumes: only public UI and existing fixtures (`PhoneShell`, `PhoneShellScope.onOpenAgent`, `deskApp`,
  `pagerApp`, `DeskApi`, `syncDesk`, `MemoryKeyValueStore`, `DeskTabFilterBar.selected`), so the same file compiles on
  `origin/main` for the red run.

Rig: `PhoneShell(notifier: app)` in a `MaterialApp`, over `deskApp(PagerConn(), opensTerminals: false, tabs:
[deskTab('t1', 'Desktop', ['a', 'b']), deskTab('t2', 'Docker', ['c'])], storage: store)`. Agent `d` is on no tab.
- Open an agent as a notification or Computers does: `tester.widget<PhoneShellScope>(find.byType(PhoneShellScope))
  .onOpenAgent('m', id)`, then pump (as `phone_shell_terminal_back_test.dart` does).
- Open Find as a person does: drag right on the terminal, `tester.dragFrom(tester.getCenter(find.byType(TerminalPage)
  .first) - const Offset(120, 0), const Offset(300, 0))`, then pump 400 ms (as `focus_swipes_test.dart` and the render
  test do).
- Close Find with `tester.fling(find.byType(TerminalSearchOverlay), const Offset(-300, 0), 1500)`. Tapping a row
  closes it too.
- If the page takes no drag without a terminal, give the agents live sessions with `liveAgent(app, id)`
  (`agent_pager_fixture.dart`).
- Teardown: pump `SizedBox`, pump 30 s, dispose.

- [ ] **Step 1: Write the tests**
- `'a tab picked in Find is still picked after an agent opened from it'`: open `a`, open Find, tap `Docker`, tap
  `c`'s row. Open Find again: `selected == 't2'`.
- `'a tab picked in Find, then Find closed without opening anything, stays picked'` (Q3): open `a`, open Find, tap
  `Docker`, close Find, pump twice (Home rebuilds on the notify, with `a` still on screen). Open Find again:
  `selected == 't2'`, and only `c` is listed.
- `'the pick outlives a restart while the desk answers late, All too'`, as two runs:
  - First run: app1 opens `a`, opens Find and taps `Docker`. Unmount, dispose; the store holds `'t2'`. app2 is
    `pagerApp(PagerConn(), storage: store)` with `app2.api = DeskApi(tabs: same)`, not yet read. Pump the shell: the
    store still holds `'t2'`. `await syncDesk(app2)`, open `c`, open Find: `selected == 't2'`.
  - Second run: app1 taps `Docker`, then `All`; the key is gone. app2 as above, open `a`, open Find:
    `selected == null`.
  - The opens are discriminating: a lost pick would stay All after `c`, and a wrongly kept `t2` would move to `t1`
    after `a`.
- `'a tab closed on another computer leaves Find on All'`: open `a`, Find, tap `Docker`, close Find. Then
  `deskApiOf(app).tabs = [t1]`, `revision++`, `await syncDesk(app)`. Open Find: `selected == null`, and no `Docker`
  chip.
- `'an agent opened outside the picked tab moves the chip to its tab, or to All'`: open `a`, Find, tap `Desktop`,
  close Find. Open `c`, then Find: `selected == 't2'`. Close, open `d`, then Find: `selected == null`. Close, open
  `a`, then Find: still `null` (on All nothing moves it).

- [ ] **Step 2: Red on the base.** Copy the file into a checkout of `origin/main` (`d51eb76c2f`; Task 4's group needs
  `placeOf` there, so run only this group with `--plain-name 'through the phone'`) and run it.
  Expected: the first test fails with `selected` null (Find back on All). Record the output for the PR.

- [ ] **Step 3: Green on the branch**

Run: `cd mobile && env -u TMUX flutter test test/find_keeps_tab_test.dart`
Expected: all pass.

- [ ] **Step 4: Commit**: "Phone Find: click-through for the kept tab (#5593)".

---

### Task 6: Renders of Find in a tab, at an iPhone size and an Android phone size, for the pull request

**Effort:** medium · **Depends on:** Task 4 (can run beside Tasks 5 and 7) · **Shares:** nothing

These are the PR's pictures (Q4): no dev build on Ken's phones and no new rig. The render suite is skipped unless
`PHONE_RENDER_DIR` is set and the host is macOS, so the normal suite and `mobile-checks` run none of it.

**Files:**
- Modify: `mobile/test/render/phone_screens_render_test.dart` (`_loadFonts` 144-184, `shoot` 312-325, `pumpScreen`
  327-353, a new case after `'find, commands'` at 631)

**Interfaces (test-only, private to the file):**
- `typedef _Phone = ({String name, Size pixels, double ratio, double top, double bottom})`: a screen in pixels, its
  pixels per point, and the system bars' insets in points.
- `const _iPhone = (name: 'iphone', pixels: Size(1170, 2532), ratio: 3.0, top: 47.0, bottom: 34.0)`: iPhone 14, the
  values `pumpScreen` sets today.
- `const _android = (name: 'android', pixels: Size(1080, 2400), ratio: 2.625, top: 24.0, bottom: 24.0)`: a Pixel 7,
  411 x 914 dp.
- `pumpScreen(tester, home, {brightness, _Phone phone = _iPhone})` sets the view from `phone`; every existing case
  keeps the iPhone.
- `shoot` draws at `tester.view.devicePixelRatio` instead of a fixed 3, so each PNG is the phone's own pixel size
  (iPhone unchanged at 1170 x 2532; Android 1080 x 2400).

- [ ] **Step 1: Make the suite run on a Mac without SF fonts installed.** Run today's `'find'` case (command as in
  Step 3, `--plain-name 'find'`) on the Mac Studio: it fails with `PathNotFoundException` on
  `/Library/Fonts/SF-Mono-Regular.otf` and `3-find.png` is grey boxes. In `_loadFonts`, when a family's first file is
  missing from `/Library/Fonts`, load `/System/Library/Fonts/SFNSMono.ttf` (mono) or `/System/Library/Fonts/SFNS.ttf`
  (sans) under the same family names, as `test/phone_edge/account_profile_shots_test.dart` does. A Mac with the
  static files keeps them: they carry the true weights. The doc comment at 33-40 says so. Run `'find'` again: it
  passes and shows text.
- [ ] **Step 2: Add the cases.** `for (final phone in [_iPhone, _android])`, `testWidgets('find, in a tab,
  ${phone.name}', skip: skip, ...)`, writing `3d-find-tab-${phone.name}`. Set `notifier.api = DeskApi(tabs: [...])`
  (from `../desk_fixture.dart`) with one custom-named tab, `Work`. Its panes: `DeskPaneRef(m, b)`,
  `DeskPaneRef(mini, c)` (the asking one), `DeskPaneRef(m, a)`. Then `tester.runAsync(notifier.deskSyncForTest)`,
  `notifier.handleAppPaused()`, `notifier.selectDeskTab(<id>)`. Then `pumpScreen(tester, focus(), phone: phone)`,
  `openFind(tester)` and `shoot`. The fixture's terminal is 42 columns for a 390 pt screen; on the 411 dp Android
  screen it leaves a strip on the right under Find, which covers it.
- [ ] **Step 3: Run**, from the worktree's `mobile/`:
  `PHONE_RENDER_DIR="$PWD/build/renders/5593" env -u TMUX /Users/macken/harnesses/flutter/bin/flutter test --no-pub test/render/phone_screens_render_test.dart --plain-name 'find'`
  Expected: all `find` cases pass. It writes, in `mobile/build/renders/5593/` (`mobile/.gitignore` ignores
  `/build/`): `3d-find-tab-iphone.png` and `3d-find-tab-android.png`, each with the `Work` chip lit and three rows
  in pane order (docs-rewrite, then api-fix asking in the middle with its yellow word and question, then hn), plus
  `3-find.png`, `3b-find-typed.png` and `3c-find-commands.png`: All's screens, unchanged. Open each image and check
  it before the PR. The fonts are the Mac's SF faces at both sizes. A real Android phone draws its own sans face,
  which the render cannot show.
- [ ] **Step 4: Commit**: "Phone render: Find in a tab at iPhone and Android sizes; SF from the system when not
  installed (#5593)".

---

### Task 7: On All, a harness made here joins the tab of the agent on screen

**Effort:** medium · **Depends on:** Tasks 2 and 4 (Task 1's `adopt` too; can run beside Tasks 5 and 6) ·
**Shares:** `app_state.dart`, `desk_pick_test.dart` and `find_tab_new_harness_test.dart` with Task 2;
`terminal_search.dart` with Task 4

Q1 (b), decision 6. Task 1 made `adopt` move no pick, so a tab handed in for All leaves the phone on All.

**Files:**
- Modify: `mobile/lib/state/app_state.dart` (a getter near `activeDeskTabId` 814; `forkAgent`'s `_desk.adopt` at
  9021-9026 and its comment; `createAgent`'s comment at 7559-7562; `createAgent`'s `deskTabId` doc at 6919-6921)
- Modify: `mobile/lib/phone/terminal_search.dart` (`_newAgent` 302, the comment at 266-277)
- Test: `mobile/test/desk_pick_test.dart`, `mobile/test/state/fork_agent_test.dart`,
  `mobile/test/find_tab_new_harness_test.dart` (the test at 103, the header comment at 11-17)

**Interfaces:**
- Consumes: `activeDeskTabId`, `profileDeskTabs` (Task 2); `adopt` moving no pick (Task 1); Find's `deskTabId`
  reading the pick (Task 4).
- Produces: `String? AppNotifier.deskTabHolding(AgentRef agent)`. Of `profileDeskTabs`, those whose `panes` hold
  `agent` (same `machineId` and `agentId`): the one whose id is `activeDeskTabId` when it is among them, else the
  first; null when none holds it. The same choice as Home's `activeDeskGroup`, for code that has no groups.
- `forkAgent`: `_desk.adopt(..., tabId: deskTabHolding((machineId: machineId, agentId: agentId)))`, the source's
  tab, so a fork lands beside its source, as the desktop puts it. When no tab holds the source, `adopt` falls back to
  the pick.
- `TerminalSearchOverlay._newAgent`: `final deskTabId = newTab ? null : (_results.currentState?.deskTabId ??
  (showing == null ? null : widget.notifier.deskTabHolding(showing)));`. A chip's tab wins; on All the tab of the
  harness on screen goes with the request. The pick-up screen has no harness on screen and is unchanged.

- [ ] **Step 1: Write the failing tests**

`desk_pick_test.dart`: `test('the tab holding an agent: the pick when it holds it, else the first shown, else none',
...)` on the Task 2 rig, with `a` on both tabs (`t1 ['a', 'b']`, `t2 ['c', 'a']`) and `d` on none. On All:
`deskTabHolding(a) == 't1'`. `selectDeskTab('t2')`: `'t2'`. `deskTabHolding(b)` with t2 picked: `'t1'`.
`deskTabHolding(d)`: null.

`state/fork_agent_test.dart`, `group('where a fork goes', ...)`: `rigWith([agentJson('a', sessionId: 's1')])` plus
`rig.api.deskTabs = [deskTab('t1', 'Desktop', ['b', 'a']), deskTab('t2', 'Docker', ['c'])]` (from
`../desk_fixture.dart`), set before `bootstrap` and followed by `deskSyncForTest` and `handleAppPaused`, as
`desk_full_tab_test.dart`'s fork test does.
- `"a fork made on All joins its source's tab, and the pick stays All"`: `forkAgent('m', 'a')`, settle:
  `rig.api.deskWrites` is one `pane.add` into `t1` for `f`; `activeDeskTabId` null. (Red before this task: no
  write, the pick is All.)
- `"a fork made in a tab its source is in joins that tab"`: `selectDeskTab('t1')`, fork: the write goes to `t1`, the
  pick stays `t1`. (Green before this task too; it guards the tab case.)

`find_tab_new_harness_test.dart`: the test at 103, `'on All the tab the phone is in still decides'`, becomes
`'on All it joins the tab of the harness on screen'`: Docker, then All, then New Harness, and `formTab(tester) ==
't1'` (Find is over `a`, on Desktop). Red before this task: `formTab` is null.

- [ ] **Step 2: Run and see them fail**

Run: `cd mobile && env -u TMUX flutter test test/desk_pick_test.dart test/state/fork_agent_test.dart test/find_tab_new_harness_test.dart`
Expected: compile error on `deskTabHolding`; then the All fork test (no write) and the All Find test (`formTab`
null) fail.

- [ ] **Step 3: Implement** per the Interfaces block. Comments say why:
  - `forkAgent`: beside its source, as the desktop places a fork; on All too, and the pick stays All.
  - `createAgent`'s comment and `deskTabId` doc: it joins the tab handed in (Find's chip, or on All the tab of the
    harness on screen), else the pick, else a tab of its own for `newDeskTab`.
  - `terminal_search.dart` 266-277: on All, the tab of the harness on screen goes with the request, as the phone
    did before the pick, and the pick stays All.
  - `find_tab_new_harness_test.dart`'s header: the form holds the tab, the chip's or on All the harness on screen's.

- [ ] **Step 4: Run and see them pass**

Run: `cd mobile && env -u TMUX flutter test test/desk_pick_test.dart test/state/fork_agent_test.dart test/find_tab_new_harness_test.dart test/desk_full_tab_test.dart test/desk_writes_test.dart test/phone_desk_test.dart`
Expected: all pass. `desk_full_tab_test.dart`'s `'a fork with the phone in a full tab is kept out and says why'`
still refuses: the source is in the picked full tab.

- [ ] **Step 5: Commit**: "Phone: on All, a harness made here joins the tab of the harness on screen; the pick stays
  All (#5593)".

---

## Existing tests that change, and why

| Test | Change | Why |
| --- | --- | --- |
| `phone_desk_test.dart` `deskOver` | adds `onPicked` (Task 1) | new callback |
| `phone_desk_test.dart` `'a tab picked by hand counts with the phone in no tab too'` | renamed `'a tab handed to a new harness counts on All too, and moves no pick'`; the pick stays null (Task 1) | `adopt` moves no pick (decision 6) |
| `desk_writes_test.dart` `'an agent created for a picked tab joins it, not the tab the phone is in'` | the pick stays `t1` (Task 1) | same |
| `desk_writes_test.dart` ×5, `desk_full_tab_test.dart` ×2, `app_state_phone_paths_test.dart` ×1 | `noteDeskTab(x)` → `selectDeskTab(x)` (Task 2) | `noteDeskTab` is now Home's move rule and moves nothing from All; these set up "the phone is in tab x", which is the pick |
| `find_tab_actions_test.dart` `openFind` | drop `noteDeskTab('t1')` (Task 2) | Find now opens on the pick; the menu tests start from All |
| `find_tab_new_harness_test.dart` set-ups | `noteDeskTab('t1')` → `selectDeskTab('t1')` (Task 2) | same |
| `find_tab_new_harness_test.dart` `'on All the tab the phone is in still decides'` | renamed `'on All it joins the tab of the harness on screen'`; `formTab` is `t1`, was null (Task 7) | Q1 (b): on All, the tab of the harness on screen goes with the request |

No existing test asserts Find's per-tab sections, so none is deleted. Within a tab, the sections and the freeze are
replaced by Task 4's order tests; All's freeze stays covered by `phone_search_test.dart`.

## Verification

A tester runs these on the final head, from `mobile/` in the worktree, after `flutter pub get`.

1. **The tests of what changed and around it**, at most 4 workers:
   - `env -u TMUX flutter test --concurrency=4 test/last_opened_agent_test.dart test/phone_desk_test.dart test/desk_pick_test.dart test/desk_groups_test.dart test/desk_writes_test.dart test/desk_full_tab_test.dart test/app_state_phone_paths_test.dart test/desk_reads_test.dart`
   - `env -u TMUX flutter test --concurrency=4 test/phone_launch_tab_test.dart test/phone_restore_last_agent_test.dart test/agent_pager_attach_test.dart test/phone/ test/notify/phone_on_screen_test.dart`
   - `env -u TMUX flutter test --concurrency=4 test/find_keeps_tab_test.dart test/find_tab_actions_test.dart test/find_tab_new_harness_test.dart test/desk_tab_filter_bar_test.dart test/phone_search_test.dart test/phone_edge/find_behavior_test.dart test/phone_edge/find_layout_test.dart test/focus_swipes_test.dart`
   - `env -u TMUX flutter test --concurrency=4 test/state/fork_agent_test.dart`
   - Then the whole suite as `mobile-checks` runs it: `env -u TMUX flutter test --no-pub --concurrency 4`.
2. **Red then green:** Task 5 Step 2's output on `origin/main` (red), and Step 3 on the head (green).
3. **Analyze and format:** `flutter analyze` (0 issues outside `third_party/xterm`), and `dart format --output=none
   --set-exit-if-changed` on every changed `.dart` file.
4. **Nothing left behind:** `grep -rn "_rememberDeskTab\|_tabId\b\|_narrowed" mobile/lib` finds nothing.
5. **Local gates: none.** `python3 scripts/local-checks.py --list <paths>`, over every path this plan touches (the 7
   `mobile/lib` files, the 13 `mobile/test` files, and the two `docs/plans` files), printed `{}` on 2026-12-17: no
   gate's path pattern matches `mobile/` or `docs/`. Run it once more on the final diff and paste the result.
6. **PR CI:** `mobile-checks` (the Flutter suite and the changed files' format) is the only check these paths select.
7. **Renders (Q4), on macOS, from `mobile/`:**
   `PHONE_RENDER_DIR="$PWD/build/renders/5593" env -u TMUX /Users/macken/harnesses/flutter/bin/flutter test --no-pub test/render/phone_screens_render_test.dart --plain-name 'find'`
   writes `mobile/build/renders/5593/3d-find-tab-iphone.png` (iPhone 14, 1170 x 2532) and
   `mobile/build/renders/5593/3d-find-tab-android.png` (Pixel 7, 1080 x 2400): Find in a tab, the asking row in the
   middle with its mark. It also writes `3-find.png`, `3b-find-typed.png` and `3c-find-commands.png`, All's screens,
   to show they did not change. Both `3d` images go in the PR. No phone build and no new rig: Ken looks on his phones
   after the release. Say in the PR that the renders use the Mac's SF faces, where an Android phone draws its own.
8. **Hot path:** Find's build, in a tab, now does one sort bounded by the tab's panes, instead of four sections, a
   frozen map and four sorts. Each read of the pick adds one scan of the shown tabs. No measurement is planned; say
   so in the PR.
9. **Platforms:** iOS and Android, from shared Dart code, with no platform code.
