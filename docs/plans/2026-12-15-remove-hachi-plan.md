# Remove Hachi (#5466) Implementation Plan

> **For agentic workers:** execute with docs/joining/phases.md phase 3. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hachi leaves the product whole (Desktop, CLI and core, backend), and a Hachi harness that exists becomes an
ordinary harness, with no cleanup code and no production write.

**Architecture:** Three parts, one pull request each, in order, each released before the next part starts: Part 1
Desktop (`feat/5466-remove-hachi-desktop`), Part 2 CLI (`feat/5466-remove-hachi-cli`, branched from `main` after Part 1's
Desktop release), Part 3 backend (`feat/5466-remove-hachi-backend`, branched from `main` after Part 2's CLI release).
Every behavior change is pinned by a test that fails first; code that leaves with its own tests leaves in one commit.

**Tech Stack:** Flutter/Dart and AppKit Swift (Desktop), TypeScript on Node 24 with vitest (CLI, backend), Prisma
(backend schema, comment only).

**Spec:** `docs/plans/2026-12-15-remove-hachi-design.md` (approved; Q1 = B; issue #5466 holds the PM's and leader's
decisions).

## Global Constraints

- Three PRs in this order, each released before the next starts; a part's tasks depend only on tasks of the same part.
- No new setting, no cleanup code (nothing closes, renames, moves or uninstalls an existing Hachi harness, package or
  data), no production write, no migration.
- The core PR (Part 2) removes code and adds nothing to the core: no new rule, list or record; the start and tell gates
  keep exactly their normal checks; `cli/src/architecture.coreFiles.txt`, `cli/src/architecture.coreSpecs.txt` and
  `docs/design/2026-11-12-core-audit/files.tsv` only lose lines (a changed note is not a new line).
- Only code that exists for Hachi alone goes. `harness watch`, `ps --machines`, the relay's
  tool connection rule (`backend/src/lib/registry.ts`), the ledger, the agent cleanup, the Store and the quiet delivery
  stay, with Hachi taken out of their comments. The push watch of another machine's harnesses (`gateway/harnessWatch.ts`)
  goes too: review found Hachi its only user (leader's decision in P4, task C11 below).
- `'builtin:hachi'` stays as a plain source string in `isHiddenBuiltin`, beside `'builtin:pair'`. The prisma `hachi`
  column stays, unread, with a comment. `docs/design/2026-11-12-hachi.md` is deleted in Part 3.
- Unmaintained areas (`desktop/lib/screens/swarm_screen.dart`'s Swarm parts, `desktop/lib/web/`, `cli/evals/dial-skill`)
  change only to lose their Hachi parts.
- Anti-goals: an old Desktop or CLI that breaks against the new other side; an error logged on every launch; an older
  client's whole usage report refused because it names a Hachi counter.
- Platforms: macOS, Windows and Linux for the Desktop and the CLI.
- Every commit ends with `Harness-Agent: Builder08 (builder, Claude Code, tab openharness-01)` and
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never push, open a PR, merge or release from a task.
- CLI checks run on a Node inside `cli/package.json`'s `engines.node` (24), its `bin` first on PATH.
- Tests use throwaway homes and data folders, test accounts only, never the developer's daemon (port 18473) or tmux.

## What the code says (the spec's "Left to the planner")

1. **The quiet delivery stays.** Its other user is the agent browser's ready and stopped lines
   (`cli/src/services/agentBrowser/notices.ts:136`, `{ quiet: true }`). Only the Hachi words in its comments go
   (`core/turns/funnel.ts:50,153-155`, `lib/sessionInput.ts:1375`) and the messages service stops passing `quiet` for
   the `hachi` tab (`messages/service.ts:530-532`).
2. **`EssentialHarness.builtinEngine` goes.** Its one user is `hachiEssential` (`desktop/lib/state/hachi.dart:19`).
   The four `@protected` hooks of `EssentialHarnessController` (`searched`, `openTab`, `created`, `inTab`) were added
   for Hachi in #4235 and only `HachiController` overrides them; they return to private code, with the
   `INVALID_DSH` "still being set up" branch and the `builtin == null` guard around probe and install.
3. **The backend's unknown-counter rule is kept as it is.** `withoutUnknownCounters` (`backend/src/routes/productUsage.ts:90`)
   drops unknown names when at least one known counter is left, and the report then carries
   `health_<surface>_report_unknown_metric: 1`; the CLI's app proxy does the same (`cli/src/lib/appProductUsageReport.ts`).
   Once the Hachi names leave the contracts, a report that names one beside any other counter is kept minus that name.
   A report made of Hachi names alone is refused as any all-unknown report is (400); it loses nothing but Hachi counts,
   and the Desktop counts it once as `reportFailureInvalid`. No new list of retired names.
4. **The backend forwards `hachi_goal_done` generically.** The backend names no event type for it (`git grep
   hachi_goal_done -- backend` finds only the counter name); the frame is sealed by the CLI (`SEALED_FOR_WEB`,
   `cli/src/lib/e2ee/manager.ts:39`) and sent by the core (`core/main.ts:1026`). Part 2 removes both; Part 3 has nothing
   to remove for the relay.
5. **An old `hachi` mailbox entry.** Today `verdict` refuses it with `HACHI_OFF_REASON` while Hachi is off
   (`messages/service.ts:633`). With that branch gone it would fall through to `carried` and could be typed into the
   former Hachi harness. The path chosen: `'hachi'` joins `OUTSIDE_ANY_TAB` (`messages/directory.ts:42`, beside
   `'started'` and `'relayed'`, "an older release's words, no longer written"), so `forbidden` refuses it at the first
   look with `it was sent outside any tab`; its status is stored `failed`, so no later start says anything. It stays in
   `KEPT_TABS` through that set, so no desk tab can take the id. This is in the messages service (the edge host), not
   the core, and moves an id between two existing sets.
6. **The app usage vocabulary does not change.** `APP_USAGE_VOCABULARY` stays 11 (`cli/src/core/api.ts:1971`): it is
   raised only for names the gateway starts to take. The Desktop's `HachiMeasure.vocabulary = 10` leaves with the enum;
   every other measure keeps its number. The "10:" entry of the vocabulary's history comment says the names left (#5466).
7. **`checkHandedOver` stays.** It is the shared tab's check of a message another account handed over
   (`messages/tabDelivery.ts`, called at `messages/service.ts:2453,2639`), not Hachi's hand-over.
8. **The tool watch's `subagent` mark goes.** `core/toolWatches.ts:67-69` marks a watched turn end `subagent` for Hachi
   to count its person's turns apart from its wakes (#4216); its one reader is `services/hachi.ts:136`. `harness watch`
   and `wait` do not read it, so what they print does not change.
9. **The agent cleanup's daemon address goes.** `DAEMON_ASKERS` lists `'agentCleanup'` only for the hand-over
   (`core/experimentQueries.ts:56-59`); `core.daemon` is read in `services/agentCleanup.ts` only by the hand-over
   (`:124-125`), and `agentCleanupProcess.ts:55-65` asks for it only for that.

**Spec corrections (no question: the spec's own rule decides them).**
- `lib/goalCommand.ts` and its spec stay. They are the device's `/goal` and `/loop` adapter for every message
  (`core/input.ts:17`, `core/wifiAgents.ts`, `lib/sessionInput.ts:7`), not `harness goal`; removing them breaks the core.
- The spec's `canStart`/`canTell` are `startsOn`/`tellsOn` in `agentClient/commands.ts:2313-2321`.

## Review Focus

1. **An account whose stored `hachi` is still true** (27 accounts; the backend answers it until Part 3, and
   `agent-settings.json` keeps it): the new Desktop shows no switch and binds no ⇧⌘H (D1), the new CLI lets no harness
   through the gates (C1), generates no package (C6) and reads the key as absent (C7).
2. **A harness record or package left by Hachi** (`dsh: 'autonomous/hachi'`, an installed `builtin:hachi` index row):
   it resumes as a plain harness and stays out of New Harness (C6's upgrade script, Part 2 Verification 3).
3. **Lines older CLIs wrote:** a ledger `Started` line with `by.hachi: true`, a `Handed` line, a queued `hachi` mailbox
   entry (C5, C4).
4. **A desk that still has a tab under `8ac10000000000000000000000000000`**, written by a Desktop with Hachi on, possibly
   one still running: the new Desktop keeps the desk's order, numbers it, and lets it be closed and renamed (D1).
5. **A usage report from an older client naming Hachi counters beside others**: kept minus those names, at the CLI's
   proxy (C8) and at the backend (B2).

---

## Part 1 — PR 1, Desktop (`feat/5466-remove-hachi-desktop`)

| Task | Effort | Depends on |
|---|---|---|
| D1 The workspace without Hachi | xhigh | — |
| D2 No fixed tab: widget, gallery, design doc | medium | D1 |
| D3 Hachi's window counters | medium | D1 |
| D4 Hachi's command and keys | medium | D1 |
| D5 The essential harness controller, back to one shape | medium | D1 |
| D6 The native tab's fixed flag | medium | D1 |
| D7 Keyboard, naming and measurement docs | medium | — |

### Task D1: The workspace without Hachi

**Files:**
- Delete: `desktop/lib/state/hachi.dart`, `desktop/test/hachi_test.dart`, `desktop/test/hachi_workspace_test.dart`,
  `desktop/test/support/hachi.dart`
- Create: `desktop/test/hachi_removed_test.dart`
- Modify: `desktop/lib/state/app_state.dart`, `desktop/lib/state/swarm.dart`, `desktop/lib/state/desk_sync.dart`,
  `desktop/lib/settings/experimental_features.dart`, `desktop/lib/screens/swarm_screen.dart`,
  `desktop/lib/widgets/workspace_welcome.dart`, `desktop/lib/widgets/pane_name.dart`, `desktop/lib/widgets/pane_grid.dart`,
  `desktop/lib/web/tabs/web_tab_menu.dart`
- Test: `desktop/test/hachi_removed_test.dart`, `desktop/test/desk_sync_test.dart`, `desktop/test/experimental_features_test.dart`

**Interfaces:**
- Produces (for D2-D6): no `HachiController`, `hachiEssential`, `HachiOpening`, `AppNotifier.hachi`, `openHachiTab`,
  `closeHachiTab`, `numberedSwarms`, `Swarm.isHachi`, `hachiTabId`, `ExperimentalFeature.hachi`,
  `ExperimentalFeaturesStore.onTurned`, `closeSwarm`'s `remember`, `_raiseAlert`'s `title`, `WorkspaceWelcome.hachi`,
  `paneHomeAsleep`. `swarm_screen.dart` passes no `fixed:` to `DesktopWorkspaceTab` and no `'fixed'` key to the native
  tab rows, and no longer reads or sets `hachiCommandsActive` or handles `'hachi.open'`. Left for later tasks, unused:
  `HachiMeasure`/`hachiCounted` (D3), `CommandGate.hachi`/`hachiCommandsActive`/`hachi.open` (D4),
  `EssentialHarness.builtinEngine` and the hooks (D5), `DesktopWorkspaceTab.fixed` (D2), Swift `fixed` (D6).

- [ ] **Step 1: Write the failing tests**

`desktop/test/hachi_removed_test.dart`, its own small fixture in the file: `_Window extends AppNotifier`, built as the
deleted `HachiTestApp` was (`AppConfig.dev`, a connected local machine `m` whose fake `WsConn` records every
`request` type and payload and answers `agent_create` with `{state: 'created', agent: {...}}`, `currentUser` `u1`),
with `experimentalSettingsTransport: _OldServer()`: a transport whose `read()` answers what the backend answers until
Part 3, every `ExperimentalFeature.values` id `false` **plus `'hachi': true`**, and `available` the same keys `true`.
Mount `SwarmScreen(notifier: app, nativeTabs: false, projectStore: SwarmProjectStore())` at 1280×800, as
`hachi_workspace_test.dart`'s `mount` did; `chord` from `swarm_interactions_test.dart`.

```dart
testWidgets('Settings ▸ Experimental shows no Hachi, though the account still says it is on', (tester) async {
  // ⌘, ; type "experimental" in settings-search-field; Enter; pumpAndSettle
  expect(find.byKey(const ValueKey('experimental-share_button')), findsOneWidget); // the section is open
  expect(find.byKey(const ValueKey('experimental-hachi')), findsNothing);
  expect(find.text('Hachi'), findsNothing);
});

testWidgets('⇧⌘H opens nothing and creates nothing', (tester) async {
  final tabs = app.swarms.map((s) => s.id).toList(), active = app.activeSwarmId;
  await chord(tester, LogicalKeyboardKey.keyH, shift: true);
  // five pumps of 100 ms
  expect(connection.requests.where((r) => r.type == 'agent_create'), isEmpty);
  expect(app.swarms.map((s) => s.id), tabs);
  expect(app.activeSwarmId, active);
});

testWidgets('a desk tab under Hachi\'s old id is an ordinary tab: where the desk put it, numbered, closed by its ×', (tester) async {
  // app.api = DeskApi()..doc = DeskDoc(revision: 1, tabs: [work 'd1' (agent a1), hachi '8ac10000000000000000000000000000'
  //   name 'Hachi' nameIsCustom, agent h1]); await app.deskStartForTest(); then mount
  expect(app.swarms.map((s) => s.id), ['d1', hachiId]);
  // ⌘2 selects it
  expect(app.activeSwarmId, hachiId);
  // hover its tab: ValueKey('tab-close:$hachiId') findsOneWidget; tap it; settle
  expect(app.swarms.map((s) => s.id), ['d1']);
});

testWidgets('hachi_goal_done from an older CLI raises no notice', (tester) async {
  // machine m has Agent(id: 'h1', name: 'Hachi', engine: 'claude', dsh: 'autonomous/hachi'), not in view
  await app.handleMachineEventForTest('m', {'type': 'hachi_goal_done',
      'payload': {'agentId': 'h1', 'goalId': 'g1', 'title': 'flaky login test'}});
  await tester.pump();
  expect(find.text('Hachi: flaky login test is done'), findsNothing);
  expect(app.agentAlerts.alerts, isEmpty);
  expect(app.agentUnread.kindFor('m', 'h1'), isNull);
});
```

`desktop/test/desk_sync_test.dart` (its `_DeskApi`, `createApp`, `tab` helpers):

```dart
test('a tab under Hachi\'s old id is placed, renamed, moved, numbered and closed as any tab', () async {
  // doc: [tab('d1', name: 'Work', custom: true, agents: ['a1']),
  //       tab('8ac10000000000000000000000000000', name: 'Hachi', custom: true, agents: ['h1'])]
  await app.deskStartForTest();
  expect(app.swarms.map((s) => s.id), ['d1', hachiId]);
  app.selectSwarmByIndex(1);
  expect(app.activeSwarmId, hachiId);
  app.renameSwarm(hachiId, 'Mine');
  expect(app.swarms.last.name, 'Mine');
  app.reorderSwarm('d1', 1);
  expect(app.swarms.map((s) => s.id), [hachiId, 'd1']);
  await app.requestCloseSwarm(hachiId);
  expect(app.swarms.map((s) => s.id), ['d1']);
  expect(app.canReopenLastClosed, isTrue);
});

test('the panes of a tab under Hachi\'s old id carry their index on the desk', () {
  final ops = deskDiff(const [], [DeskTab(id: '8ac10000000000000000000000000000', name: 'Hachi', nameIsCustom: true,
      panes: const [DeskPaneRef(machineId: 'm', agentId: 'h1')])]);
  expect(ops.where((op) => op['op'] == 'pane.add').map((op) => op['index']), [0]);
});
```

`desktop/test/experimental_features_test.dart`: the test `Hachi is a switch in Experimental…` (`:139`) is deleted.

- [ ] **Step 2: Run them and see them fail**

Run: `cd desktop && flutter test test/hachi_removed_test.dart test/desk_sync_test.dart`
Expected: FAIL: the Hachi switch is found; ⇧⌘H sends `agent_create`; the old id's tab is moved first, has no ×, is not
renamed or closed; `hachi_goal_done` raises an alert; the pane op has no `index`.

- [ ] **Step 3: Remove Hachi from the workspace**

- `state/hachi.dart` deleted. `app_state.dart`: the `hachi.dart` import, `late final hachi`, the
  `..onTurned`/`..addListener(() => hachi.settle())` on `experimentalFeatures`, `_experimentTurned`, `openHachiTab`,
  `closeHachiTab`, `numberedSwarms` (its callers use `profileSwarms`), every `isHachi` branch (`renameSwarm`,
  `reorderSwarm` and its `first` clamp, `requestCloseSwarm`, `requestClosePane`), the desk load's "Hachi's tab stands
  first" lines and its trailing `hachi.settle()`, the `hachi_goal_done` case (the frame then reaches `default`, which
  returns), `closeSwarm`'s `remember` parameter (always remembered, as before #4235), `_raiseAlert`'s `title`
  parameter and its doc line.
- `swarm.dart`: `isHachi` and the `desk_sync.dart` import. `desk_sync.dart`: `hachiTabId` and its comment; both
  `if (tab.id != hachiTabId)` guards become an unconditional `'index': j`.
- `experimental_features.dart`: the `hachi` value, its `visibleInSettings` and `available` cases, `onTurned` and its call.
- `swarm_screen.dart`: the `desk_sync.dart`/`hachi.dart` imports, the welcome's `hachi.open` special case and `hachi:`
  argument, `_syncHachi`/`_hachiCommandsOn`/`_sentHachiCommands`, the palette's and the shortcut map's `hachi.open`
  entries, `_openHachi`, `_tabShortcut`'s Hachi branch (keeps the `swarm.select_N` hint over `profileSwarms`),
  `_selectTab`'s Hachi branch (a plain `app.selectSwarm`), `_rename`'s guard, the native row's `'fixed'` key and the
  `!swarm.isHachi` invite guards, the `swarm.close`/`swarm.rename`/split guards, the tab's `fixed:` argument and
  `onRename`/`onClose`'s Hachi conditions.
- `workspace_welcome.dart`: the `hachi` field and its row. `pane_name.dart`: `paneHomeAsleep` and its use.
  `pane_grid.dart`: `hachiAsleep` and its two branches, the `hachi.dart` import. `web_tab_menu.dart`: the Hachi row
  branch (every tab `closable`, numbered by `app.swarms.indexOf(tab) + 1` as before #4235).

- [ ] **Step 4: Run the tests and the analyzer**

Run: `cd desktop && flutter analyze && flutter test test/hachi_removed_test.dart test/desk_sync_test.dart test/experimental_features_test.dart test/workspace_welcome_test.dart test/pane_named_state_test.dart test/viewer_pane_name_test.dart test/swarm_interactions_test.dart`
Expected: PASS, no analyzer issue.

- [ ] **Step 5: Commit**

```bash
git add -A desktop/lib desktop/test
git commit -m "Desktop: no Hachi in Settings, tabs, keys or notices; its old tab is an ordinary tab (#5466)"
```

### Task D2: No fixed tab: widget, gallery, design doc

**Files:**
- Modify: `desktop/lib/widgets/desktop_workspace_tab.dart`, `desktop/test/desktop_workspace_tab_test.dart`,
  `desktop/test/elements_gallery_test.dart`, `desktop/design/desktop-design-system.md`
- Delete: `desktop/test/goldens/elements/hachi-tab-light.png`, `desktop/test/goldens/elements/hachi-tab-dark.png`

**Interfaces:** Consumes D1 (no caller passes `fixed:`). Produces `DesktopWorkspaceTab` without `fixed`.

No failing test: the flag has no caller after D1; its test and gallery section leave with it (one commit).

- [ ] **Step 1:** Remove `fixed` (`:54-58`) and its two uses (`revealed: revealed && !widget.fixed`, `if (!widget.fixed)`);
  delete the test `Hachi's fixed tab…` (`desktop_workspace_tab_test.dart:442`); delete the gallery section `hachi-tab`
  (`elements_gallery_test.dart:829-853`) and its two PNGs; in the design doc delete the `## Hachi` section (`:1050-1062`)
  and `hachi-tab` from the gallery list (`:300`).
- [ ] **Step 2:** Run `cd desktop && flutter analyze && flutter test test/desktop_workspace_tab_test.dart test/elements_gallery_test.dart`.
  Expected: PASS; "the images are exactly the sections' images" holds; no other golden changes.
- [ ] **Step 3:** Commit `Desktop: no fixed tab, its gallery section and design rows (#5466)`.

### Task D3: Hachi's window counters

**Files:** Modify `desktop/lib/measurement/product_measurement.dart`, `desktop/test/product_batch_test.dart`,
`desktop/test/product_health_test.dart`.

No failing test: the counters have no caller after D1 and leave with their tests (one commit).

- [ ] **Step 1:** Remove `HachiMeasure` (`:135-152`), `hachiCounted` (`:716-717`), `_vocabularyOf`'s Hachi branch and
  the "Hachi's 10" words of its comment (`:866-870`); the loop over `HachiMeasure.values` in `product_batch_test.dart:530`
  and the test `Hachi's counters are their names alone…` (`product_health_test.dart:639`). `proxyVocabulary` and every
  other measure's vocabulary stay as they are.
- [ ] **Step 2:** Run `cd desktop && flutter analyze && flutter test test/product_batch_test.dart test/product_health_test.dart`. Expected: PASS.
- [ ] **Step 3:** Commit `Desktop: Hachi's window counters go; the vocabulary stays 11 (#5466)`.

### Task D4: Hachi's command and keys

**Files:** Modify `desktop/lib/shortcuts/keymap_commands.dart`, `desktop/lib/shortcuts/app_shortcuts.dart`,
`desktop/test/keymap_host_test.dart`, `desktop/test/keymap_native_test.dart`.

**Interfaces:** `CommandGate` keeps `daemons` alone.

- [ ] **Step 1: Failing test.** In `keymap_host_test.dart:391-392` replace the Hachi lines with ⇧⌘H among the retired chords:

```dart
for (final retired in ['cmd+u', 'cmd+y', 'cmd+shift+h']) {
  expect(command(retired), isNull, reason: retired);
}
```

- [ ] **Step 2:** Run `cd desktop && flutter test test/keymap_host_test.dart`. Expected: FAIL (`hachi.open`).
- [ ] **Step 3:** Remove `CommandGate.hachi` and its `active` case, `hachiCommandsActive`, the `hachi.open` command
  (`keymap_commands.dart:673-681`), `'hachi.open': ['alt+shift+h']` (`app_shortcuts.dart:581`), and the test
  `⇧⌘H is Hachi's only while Hachi is on…` (`keymap_native_test.dart:68`).
- [ ] **Step 4:** Run `cd desktop && flutter analyze && flutter test test/keymap_host_test.dart test/keymap_native_test.dart`. Expected: PASS.
- [ ] **Step 5:** Commit `Desktop: ⇧⌘H and Alt+Shift+H are no one's again (#5466)`.

### Task D5: The essential harness controller, back to one shape

**Files:** Modify `desktop/lib/state/essential_harness_controller.dart`.

No failing test: Memories and Harness Monitor open exactly as before (one commit).

- [ ] **Step 1:** Remove `EssentialHarness.builtinEngine`; `inTab` becomes private `_inTab`; `openTab` and `created` go
  (their calls become `app.newSwarm(name: essential.name)` and nothing); `searched` and `_found` go, `exists` and `_open`
  reading `app.ownedActionMachine` as before #4235; `builtin` goes from `_open` (probe and install always; the engine is
  the preference, else the catalog's, else `defaultHarnessEngine`; no `INVALID_DSH` branch); the
  `package:flutter/foundation.dart` import goes if nothing else uses it.
- [ ] **Step 2:** Run `cd desktop && flutter analyze && flutter test test/essential_harness_test.dart test/harness_monitor_test.dart test/store_discover_test.dart test/desktop_welcome_composer_test.dart test/workspace_status_test.dart test/native_toolbar_sync_test.dart`. Expected: PASS.
- [ ] **Step 3:** Commit `Desktop: the essential harness controller loses Hachi's hooks (#5466)`.

### Task D6: The native tab's fixed flag

**Files:** Modify `desktop/macos/Runner/SwarmTitlebar.swift`.

No failing test: after D1 no row says `fixed` (one commit).

- [ ] **Step 1:** Remove `tab.fixed = row["fixed"]…` (`:2606`), `var fixed` and its comment (`:3046-3049`), `fixedItems`
  (`:3050`, `:3216`, `:3229`; the items stay in the menu, always shown), `|| fixed` (`:3269`), the `fixedItems` loop
  (`:3287`), and `!fixed` in the double-click, middle-click and drag guards (`:3454`, `:3476`, `:3481`).
- [ ] **Step 2:** Run `bash desktop/tool/check_native_window.sh` on a Mac. Expected: PASS.
- [ ] **Step 3:** Commit `Desktop (macOS): the native tab has no fixed flag (#5466)`.

### Task D7: Keyboard, naming and measurement docs

**Files:** Modify `docs/keyboard.md` (`:19`), `docs/naming-system.md` (`:71`, `:105`), `docs/product-measurement.md`
(`:55`: the App's counters leave the Hachi row; the daemon's stay until Part 2).

No failing test (copy only; one commit).

- [ ] **Step 1:** Edit the rows. **Step 2:** Commit `Docs: Hachi leaves the keyboard, naming and the App's measures (#5466)`.

### Verification (Part 1)

1. **Tests and gates.** `python3 scripts/local-checks.py --list $(git diff --name-only origin/main...HEAD)` names
   `desktop-macos` (`make desktop-test`) and `desktop-macos-native` (`bash desktop/tool/check_native_window.sh`), from
   `desktop/macos/Runner/SwarmTitlebar.swift`. Run `python3 scripts/local-checks.py --run` from a clean tree at the final
   commit on the Mac Studio and paste its receipt into the PR body before pushing. PR CI runs the Linux Desktop suite.
2. **The red-then-green evidence** in the PR body: D1's and D4's failing runs and their passing runs.
3. **New Desktop, old CLI** (macOS, Mac Studio, isolated per
   [isolated end-to-end testing](../development.md#isolated-end-to-end-testing)): a worktree of the last CLI release tag
   (`npm ci` in its `cli/`), then from this branch's `desktop/`:
   `HARNESS_STACK_CLI_ROOT=<tag worktree>/cli HARNESS_E2E_DOCKER_CONTEXT=podman flutter test --no-pub test/local_stack_e2e_test.dart --reporter expanded`
   (`podman machine start` first). Expected: passes as on `main`. The Hachi-specific frames of an old CLI
   (`hachi_goal_done`) and the backend's `hachi: true` are covered by D1's tests.
4. **Platforms.** macOS: gates above. Linux: PR CI's Desktop suite, and `flutter build linux` plus D1's and D4's test
   files on the UTM Ubuntu VM (asked through the tab's leader). Windows: `flutter build windows` plus D1's and D4's test
   files on the Dell Windows machine over SSH (scratch folder, no account); D4 changes the Windows key table.
5. **Not run by PR CI and not touched:** no CLI gate (no `cli/` path), no Harness Device path.
6. **Found, not done:** no workflow runs an old CLI against a new Desktop (or the reverse) on GitHub; Verification 3
   is local only.

---

## Part 2 — PR 2, CLI (`feat/5466-remove-hachi-cli`, from `main` after Part 1's Desktop release)

| Task | Effort | Depends on |
|---|---|---|
| C1 The start and tell gates, back to the switches | xhigh | — |
| C2 `harness goal`, `--goal` and the Hachi launch mark | high | C1 |
| C3 Hachi's and the goals' services, and the core's Hachi paths | xhigh | — |
| C4 Hachi's mailbox, wake and hand-over requests | high | C1 |
| C5 The hand-over, whole | xhigh | C4 |
| C6 The package and the Store | high | C1, C3, C4 |
| C7 The `hachi` setting | high | C1, C3, C4, C6 |
| C8 Hachi's counters | high | C3, C5 |
| C9 Docs and the comments of general features | medium | — |

### Task C1: The start and tell gates, back to the switches

**Files:**
- Modify: `cli/src/agentClient/commands.ts` (`startsOn`, `tellsOn` and their doc comment `:2307-2321`; the `by` and
  origin `hachi` spreads `:2351-2353`), `cli/src/agentClient/model.ts` (`AgentCaller.hachi` `:64-66`, the spread `:191`,
  the `HACHI_ID` import), `cli/src/messages/tell.ts` (`TellCheck.hachi`, the clause in `tellRefusal` `:62`),
  `cli/src/messages/service.ts` (the two `tellRefusal({ …, hachi: hachiOn(), … })` calls `:626`, `:1176` only)
- Test: `cli/src/agentClient/commands.spec.ts` (`:1621`, `:2579`), `cli/src/messages/service.spec.ts` (`:713`, `:2057`)

**Interfaces:** Produces `interface TellCheck { on: boolean; lineage: Pick<Ledger, 'parentOf'>; self: string; live: (agentId: string) => boolean }`;
`AgentCaller` and the origin `agentOrigin` returns carry no `hachi`. `hachiOn` stays in `service.ts` for C4.

- [ ] **Step 1: Write the failing tests** (replacing the three "lets Hachi…" tests). The stored settings are written as
  an older CLI's sync left them: `setAgentSettingsForTest(dir, { agentsStartAgents: false, hachi: true } as Partial<AgentSettings>)`.

```ts
it('refuses the Hachi harness a start while agents-start-agents is off, whatever the account\'s old hachi says', async () => {
  d.frames = [frame('hachi', { engine: 'claude', dsh: 'autonomous/hachi' })]
  // stored: agentsStartAgents false, hachi true
  const origin = (await agentOrigin(harness(d, { pane: '%hachi' }).deps))!
  await expect(origin.check()).rejects.toMatchObject({ code: 'TURNED_OFF' })
  expect(origin).not.toHaveProperty('hachi')
  // agents-start-agents on: its start is any agent's, recorded with no hachi mark
  // pending + created 'kid' → ledger.parentOf({ machineId: 'm', agentId: 'kid' })?.by
  //   toEqual({ machineId: 'm', agentId: 'hachi', name: 'hachi', engine: 'claude' })
})

it('refuses the Hachi harness a tell while agents-tell-agents is off, whatever the account\'s old hachi says', async () => {
  // frames hachi (dsh 'autonomous/hachi') and kid; started(ledger, 'hachi', 'kid'); stored agentsTellAgents false, hachi true
  expect(await tellCommand(['kid', '--', 'Add a test.'], h.deps)).toBe(EXIT.refused)
  expect(h.err.join('\n')).toContain('agents-tell-agents')
  expect(r.calls).toEqual([])
})
```

`service.spec.ts:713`, rewritten: the same two ledger lines (`by.hachi: true`, as older CLIs wrote), stored
`agentsTellAgents: false, hachi: true`: the tell from `m1/lead` and the one handed over from `m2/phone` are both refused
`TELL_OFF` with the `TELL_OFF` line; with `agentsTellAgents: true` both are taken. `:2057`: `check` loses `hachi`, and
one more assertion: with `on: false` and a lineage whose parent is `{ machineId: 'm1', agentId: 'lead', name: 'Hachi', engine: 'claude', hachi: true }`,
`tellRefusal({ ...check, on: false, hachi: true } as TellCheck, lead, 'web')` is `{ code: 'TELL_OFF', kind: 'TELL_OFF' }`.

- [ ] **Step 2:** Run `cd cli && npx vitest run src/agentClient/commands.spec.ts src/messages/service.spec.ts -t "Hachi"`.
  Expected: FAIL (the start resolves, the tells are taken, the starter line carries `hachi: true`).
- [ ] **Step 3:** `startsOn` returns `readAgentSettings(dataDir).agentsStartAgents`, `tellsOn` `.agentsTellAgents`
  (their `caller` parameter goes); the doc comment loses the Hachi sentence; `by` and the origin lose their spreads;
  `AgentCaller.hachi` and its spread go; `tellRefusal`'s first line is `if (!check.on) return { code: 'TELL_OFF', kind: 'TELL_OFF' }`.
  The specs name the package by its literal `'autonomous/hachi'` and drop their `HACHI_ID` import (C6 removes it).
- [ ] **Step 4:** Run `cd cli && npx vitest run src/agentClient src/messages && npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `CLI: the start and tell gates check the switches alone; Hachi's exception goes (#5466)`.

### Task C2: `harness goal`, `--goal` and the Hachi launch mark

**Files:** Modify `cli/src/agentClient/commands.ts` (`GOAL_USAGE`, `askGoals`, `GoalRow`, `goalCommand`; `NOT_HACHI`,
`GOAL_EMPTY`, `GOAL_LIMIT`, `GOAL_DONE`, `GOAL_FULL` and their comment `:134-138`; the origin's `goal` member
`:2445-2460`; the Hachi words of the comments at `:177`, `:856`, `:1890`, `:1940` and their design link),
`cli/src/cli.ts` (help line `:237`, the verb `:2994-2996`, the import), `cli/src/lib/newCommand.ts` (`--goal` in usage
and parsing, `NewOrigin.goal` and `.hachi` `:422-425`, the goal check `:654-657`, `startedByHachi` `:711-715`),
`cli/src/agentClient/commands.spec.ts` (describe `harness goal` `:3616` and the goal check `:3722-3724`),
`cli/src/lib/newCommand.spec.ts`, `cli/evals/dial-skill/lib/stage.ts` (`:688`, its copy of the usage).

No failing test: the verb and the flag leave with their tests (one commit). `harness goal` is then an unknown command.

- [ ] **Step 1:** Remove the above. **Step 2:** Run `cd cli && npx vitest run src/agentClient/commands.spec.ts src/lib/newCommand.spec.ts && npm run typecheck`.
  Expected: PASS. **Step 3:** Commit `CLI: harness goal and new --goal go (#5466)`.

### Task C3: Hachi's and the goals' services, and the core's Hachi paths

**Files:**
- Delete: `cli/src/services/{hachi,hachiProcess,hachiWakes,goals,goalsProcess}.ts` and their `.spec.ts`,
  `cli/e2e/hachiVerbs.e2e.ts`, `cli/e2e/hachiWake.e2e.ts`
- Modify: `cli/src/services/inline.ts` (+`inline.spec.ts`), `cli/src/serviceProcess.ts` (`:43-44`),
  `cli/src/harnessd/services.ts` (+`services.spec.ts`: `goals`, `hachi` out of `edge`), `cli/src/services/processCoreApi.ts`
  (+spec: `hachiGoalDone` `:197-199`, the counters comment `:216`), `cli/src/core/main.ts` (the `goals` and `hachi`
  serve lines `:1890-1893`, `hachiGoalDone` `:1025-1026`, `hachiOn` `:2297-2298`), `cli/src/core/api.ts` (+`api.spec.ts`:
  `HACHI_ID` import, `HachiGoalDone`, `HACHI_GOAL_TITLE_MAX`, `clients.hachiGoalDone`, `GOALS_REQUESTS`,
  `CoreApiDeps.hachiGoalDone`, `goalText`/`goalDone` and their spread in `createCoreApi`), `cli/src/core/agentQueries.ts`
  (+spec: the `hachi_goal_done` query and doc line), `cli/src/core/agentBrowserLink.spec.ts` (`:186` list),
  `cli/src/core/experiments.ts` (+spec: `hachiOn`, its call, the Hachi sentence at `:184-185`), `cli/src/core/toolWatches.ts`
  (+spec: `toldOf`'s `quiet` and the `subagent` spread, the comment's design link), `cli/src/core/turns/funnel.ts`
  (+`funnel.spec.ts` test name `:202`: comments say the agent browser's lines), `cli/src/lib/sessionInput.ts`
  (+`sessionInput.spec.ts` `:2897`: comments), `cli/src/lib/e2ee/manager.ts` (+`manager.test.ts`: `SEALED_FOR_WEB` keeps
  `commander_question`), `cli/ci-e2e-durations.json` (`:92-93`), `cli/src/architecture.coreSpecs.txt` (regenerated),
  `docs/design/2026-11-12-core-audit/files.tsv` (row `lib/hachiMetrics.ts`, a file already gone, deleted; the notes of `core/agentQueries.ts`
  and `lib/productUsageContract.ts` lose Hachi)

**Interfaces:** Produces a `CoreApi` with no `clients.hachiGoalDone`, no `GOALS_REQUESTS`; `createToolWatches().tell`
sends a watched `turn_ended` as `{ agentId, state }`; `createAgentSettingsSync` deps have no `hachiOn`.

No failing test: services and paths that exist for Hachi alone leave with their tests (one commit). Nothing is added
to the core; if `src/architecture.spec.ts` reports a listed file no longer loaded, its line is deleted.

- [ ] **Step 1:** Remove the above. **Step 2:** `cd cli && npx tsx scripts/gen-core-specs.ts` and check
  `git diff --numstat -- src/architecture.coreFiles.txt src/architecture.coreSpecs.txt ../docs/design/2026-11-12-core-audit/files.tsv`
  shows 0 added lines. **Step 3:** Run `cd cli && npm run typecheck && npx vitest run src/core src/services src/harnessd src/lib/e2ee src/architecture.spec.ts && npm run test:core && npm run test:harnessd`.
  Expected: PASS at 100 % per file (or the baseline). **Step 4:** Commit
  `CLI: Hachi's wakes, goals and their core paths go (#5466)`.

### Task C4: Hachi's mailbox, wake and hand-over requests

**Files:**
- Delete: `cli/src/lib/hachiWake.ts`, `cli/src/lib/hachiWake.spec.ts`
- Modify: `cli/src/messages/service.ts` (imports of `HACHI_TAB`, `HACHI_ID`, `wakeItems`/`wakeLine`, `parseHanded`;
  `hachiOn`; the mailbox `deliver`, now `core.turns.deliver(agentId, text, deliveryId)`; the `text` and `verdict`
  `HACHI_TAB` branches; `HACHI_OFF_REASON`; `handed` and `wakeHachi`, their routing (`'wake'` and `'handed'` in the
  action lists `:3190-3191`, their cases `:3213`, `:3222-3223`); `handedTab`'s comment), `cli/src/messages/directory.ts`
  (`HACHI_TAB` goes; `OUTSIDE_ANY_TAB` is `new Set(['started', 'relayed', 'hachi'])`, its comment adding "`hachi`,
  Hachi's wakes, no longer written (#5466)"), `cli/src/messages/messageLines.ts` (`not_hachis`, `HACHI_OFF`,
  `NOT_HACHI`, `wake_usage`), `cli/src/messages/command.ts` (`HACHI_OFF`, `NOT_HACHI` codes),
  `cli/evals/dial-skill/scenarios.needs-{parish-records-ocr,photo-archive-reindex,tide-gauge-backfill}.spec.ts` (each
  `wakeLine([...])!` becomes the literal it made, e.g. `'[harness] backfill @gauge-pi: done.'`),
  `cli/evals/dial-skill/lib/scenarios.ts` (`:88-97` comments), `cli/evals/dial-skill/testing/scan.ts` (`hachiWake` out of
  `OUTSIDE`)
- Test: `cli/src/messages/service.spec.ts` (`:542`, `:590-660`, `:825-870`), `cli/src/messages/service.account.spec.ts`
  (`:1548-1560`)

**Interfaces:** Consumes C1's `TellCheck`. Produces `OUTSIDE_ANY_TAB` with `'hachi'`; no `HACHI_TAB`, `wake` or
`handed` action.

- [ ] **Step 1: Write the failing tests.** `service.spec.ts:542` becomes
  `it.each(['started', 'relayed', 'hachi'])(…)`, unchanged otherwise. One more case beside it:

```ts
it('a wake an older CLI left for Hachi is never typed, and fails once, whatever the account\'s old hachi says', async () => {
  // the store file holds { id: 'm00000dd', tabId: 'hachi', text: '[harness] api-fix @studio: done.', at: 5,
  //   from: { machineId: 'm1', agentId: PERSON_AGENT_ID, name: 'Harness', engine: '', machine: 'studio' },
  //   to: [{ machineId: 'm1', agentId: 'hachi', name: 'Hachi' }] } queued for 'hachi' (a live session, dsh 'autonomous/hachi');
  //   stored hachi: true; the service starts and the mailbox looks
  expect(t.delivered).toEqual([])
  // history: [expect.objectContaining({ machineId: 'm1', agentId: 'hachi', state: 'failed', reason: 'it was sent outside any tab' })]
  // a second service start on the same data folder: no status change, no log line
})
```

The `wake` describe (`:825-870`), the two `handed` tests (`:590`, `:636`) and `service.account.spec.ts`'s
`handedRow` test go, with `service.spec.ts`'s `HACHI_ID` import. `directory.spec.ts:35` passes unchanged: `'hachi'`
is still an id no desk tab can take, now through `OUTSIDE_ANY_TAB`.

- [ ] **Step 2:** Run `cd cli && npx vitest run src/messages/service.spec.ts -t "older"`. Expected: FAIL (refused
  `Hachi was turned off`, or typed while the old switch says on).
- [ ] **Step 3:** Remove the above.
- [ ] **Step 4:** Run `cd cli && npx vitest run src/messages evals/dial-skill/testing && npm run typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit `CLI: Hachi's mailbox goes; a wake left there fails as sent outside any tab (#5466)`.

### Task C5: The hand-over, whole

**Files:**
- Delete: `cli/src/services/hachiHandOver.ts`, `cli/src/services/hachiHandOver.spec.ts`
- Modify: `cli/src/services/agentCleanup.ts` (`createHachiHandOver`, `hachi.over`, `hachi.handed`, the `tell` dep,
  `createMessagesRpc` and `rpc`, the "Never what Hachi started" bullet), `cli/src/services/agentCleanupProcess.ts`
  (`daemon`, its ask in `refresh`, `agentCleanupCoreApi`'s daemon getter, `daemonIn` import),
  `cli/src/core/experimentQueries.ts` (`DAEMON_ASKERS` is `new Set(['machineAddons'])`, its comment),
  `cli/src/agentClient/ledger.ts` (`Handed`, `parseHanded`, `handedAt`, `handedSince` and its uses in `parentOf` and
  `childrenOf`, `handed` in `read()` and the cache, `Handed` in `append`'s union; `Starter.hachi` and `parseStarted`'s
  spread `:105`; the doc comments `:20-34`)
- Test: `cli/src/services/agentCleanup.spec.ts` (describe `:178`), `cli/src/services/agentCleanupProcess.spec.ts`,
  `cli/src/core/experimentQueries.spec.ts` (`:296`), `cli/src/agentClient/ledger.spec.ts`

**Interfaces:** Consumes C4 (no `handed` action reads `parseHanded`/`handedAt`). Produces `type Starter = LedgerMember & { name: string; engine: string }`;
`Ledger` without `handedAt`.

- [ ] **Step 1: Write the failing tests** (the describe at `agentCleanup.spec.ts:178` is replaced):

```ts
// ledger.spec.ts
it('reads a Handed line an older CLI wrote as nothing: the harness is still its starter\'s', () => {
  // append Started(by lead → kid, at 1) and { at: 2, from: lead, handed: kid }
  expect(ledger.parentOf(kid)?.by).toMatchObject({ agentId: 'lead' })
  expect(ledger.childrenOf(lead).map((row) => row.child.agentId)).toEqual(['kid'])
})
it('reads a starter an older CLI marked hachi as an ordinary starter', () => {
  expect(parseStarted(JSON.stringify({ at: 1, depth: 1, by: { machineId: 'm', agentId: 'h', name: 'Hachi', engine: 'claude', hachi: true },
    child: { machineId: 'm', agentId: 'k', name: 'k' } }))?.by).toEqual({ machineId: 'm', agentId: 'h', name: 'Hachi', engine: 'claude' })
})
// agentCleanup.spec.ts
it('closes what the former Hachi harness started when it stops, as any starter\'s', async () => {
  // parent 'hachi' (dsh 'autonomous/hachi') stops; children startedBy 'agent', parentAgentId 'hachi'
  // → each closed with STARTER_CLOSED; no tell sent to any machine
})
it('closes a harness an older CLI handed to the person once it has sat idle', async () => {
  // ledger: Started(hachi → kid) and Handed(kid); kid idle IDLE_CLOSE_MS after its last answer → closed with its one line
})
```

`experimentQueries.spec.ts:296`: `answerDaemonQuery(core, 'agentCleanup', 'daemon')` and `(core, 'hachi', 'daemon')`
are `null`; `'machineAddons'` still gets the address.

- [ ] **Step 2:** Run `cd cli && npx vitest run src/agentClient/ledger.spec.ts src/services/agentCleanup.spec.ts src/core/experimentQueries.spec.ts`.
  Expected: FAIL (parentOf null after Handed; `hachi: true` kept; children handed; idle kid kept; addresses given).
- [ ] **Step 3:** Remove the above.
- [ ] **Step 4:** Run `cd cli && npm run typecheck && npx vitest run src/agentClient src/services/agentCleanup* src/core/experimentQueries.spec.ts && npm run test:core`. Expected: PASS.
- [ ] **Step 5:** Commit `CLI: the hand-over goes whole; old Handed lines get no reader (#5466)`.

### Task C6: The package and the Store

**Files:**
- Delete: `store/agents/hachi/` (`AGENTS.md`, `harness.json`, `LICENSE`, `README.md`, `store.json`, `template/`)
- Modify: `cli/src/dsh/builtinIds.ts` (`HACHI_ID`, `HACHI_BUILTIN_SOURCE`, the `BUNDLED_HARNESSES` entry, the comments;
  `isHiddenBuiltin` reads `record.source === 'builtin:pair' || record.source === DEVICES_BUILTIN_SOURCE || record.source === 'builtin:hachi'`
  with "an installed Hachi stays hidden: nothing uninstalls it (#5466)"), `cli/src/dsh/builtins.ts` (+`builtins.spec.ts`:
  `ensureBundledHachi`; `ensureBundledCoreHarnesses(log?)` with no options), `cli/src/dsh/bundledFiles.ts`
  (`__HACHI_BUNDLE__`, `'hachi'`), `cli/src/dsh/check.ts` (`:96-97` comment), `cli/src/dsh/command.ts` (`:42-43`),
  `cli/src/services/store.ts` (+`store.spec.ts`: `hachiOn`, the switch watch, `StoreDeps.watch`, `prepare()` with no
  argument), `cli/src/core/viewersWake.ts` (+`viewersWake.spec.ts`: the `hachi` pending state, the `HACHI_ID` skip,
  `readAgentSettings` there), `cli/build.mjs`, `cli/build-bundle.mjs`, `cli/scripts/lib/modelManagerBundle.mjs`
  (`readHachiBundle`), `cli/scripts/test-core-harness-upgrade.mjs`, `cli/e2e/viewersOnDemand.e2e.ts` (`:20-37`)

**Interfaces:** Consumes C1, C3, C4 (no `HACHI_ID` user left). Produces `ensureBundledCoreHarnesses(log?: (line: string) => void): boolean`, `StoreDeps` without `watch`.

- [ ] **Step 1: Write the failing check.** In `scripts/test-core-harness-upgrade.mjs`, the Hachi block (`:64-79`) becomes:
  with `agent-settings.json` saying `hachi: true` for the signed-in test machine, `run('builtins')` generates no
  `autonomous/hachi`; then an index row `{ id: 'autonomous/hachi', source: 'builtin:hachi', … }` and its folder, written
  by hand as the script already writes its `previous` records, are unchanged after `run('builtins')`. Print
  `PASS release bundle generates no Hachi and leaves an installed one in place`. In `src/dsh/builtins.spec.ts` the two
  Hachi tests (`:299`, `:319`) become one guard (it passes before and after): a record with source `'builtin:hachi'`
  is `isHiddenBuiltin` and `dshListRows([record], [])` is `[]`; `ensureBundledCoreHarnesses()` with every bundle stubbed
  leaves it as it was. (`dsh list` is not used: it reads the Store catalog over the network.)
- [ ] **Step 2:** Run `cd cli && BUNDLE_OUT_DIR=<scratch>/bundle node build-bundle.mjs && node scripts/test-core-harness-upgrade.mjs <scratch>/bundle/cli.js`.
  Expected: FAIL (Hachi generated).
- [ ] **Step 3:** Remove the above; `store/agents/hachi` deleted.
- [ ] **Step 4:** Run the bundle and the script again, then `cd cli && npm run typecheck && npx vitest run src/dsh src/services/store.spec.ts src/core/viewersWake.spec.ts && npm run test:e2e -- viewersOnDemand && npm run test:core && npm run test:portability && npm run test:local-models`.
  Expected: PASS.
- [ ] **Step 5:** Commit `CLI: the Hachi package is no longer bundled; an installed one stays hidden (#5466)`.

### Task C7: The `hachi` setting

**Files:** Modify `cli/src/lib/agentSettings.ts` (+`agentSettings.spec.ts`: `AgentSettings.hachi`, its default, its
experiment name, `GrantableSetting` deleted, its uses typed `keyof AgentSettings`), `cli/src/agentClient/settings.ts`
(`GrantableSetting` uses).

**Interfaces:** Consumes C1, C3, C4, C6 (no reader of `.hachi` left). Produces `AgentSettings` with six keys:
`agentsStartAgents`, `pullRequestLine`, `agentMessages`, `agentMessagesHideSummary`, `agentsTellAgents`, `programsReply`.

- [ ] **Step 1: Write the failing test.**

```ts
it('reads a kept copy and a backend answer that still say hachi, and keeps no hachi', () => {
  // write agent-settings.json { version: 2, accountId, machineId, ...OFF, hachi: true } for the signed-in owner
  expect(readAgentSettings(dir, session)).toEqual(OFF)
  expect(agentSettingsFromAnswer({ status: 200, body: { success: true, data: { accountId: 'a',
    features: { agents_start_agents: false, hachi: true } } } })?.settings).toEqual(OFF)
})
```

with `OFF` (`:23`) and `AGENT_SETTING_EXPERIMENTS` (`:34`) losing `hachi`.
- [ ] **Step 2:** Run `cd cli && npx vitest run src/lib/agentSettings.spec.ts`. Expected: FAIL (`hachi: true` read).
- [ ] **Step 3:** Remove the above.
- [ ] **Step 4:** Run `cd cli && npm run typecheck && npx vitest run src/lib/agentSettings.spec.ts src/agentClient src/core/experiments.spec.ts && npm run test:core`. Expected: PASS.
- [ ] **Step 5:** Commit `CLI: the hachi setting is no longer read; a stored one is ignored (#5466)`.

### Task C8: Hachi's counters

**Files:** Modify `cli/src/lib/serviceMetrics.ts` (`HACHI_DAEMON_METRICS`,
`HachiDaemonMetric`, the comment; `SERVICE_METRICS` keeps the rest), `cli/src/gateway/productUsage.ts` (+spec: `hachiEngine`, `HachiLaunchEngine`,
`hachiPersonDay` in `State`, `fresh` and both field lists, `hachi_person_turn_days`, the launch twins),
`cli/src/gateway/usageEvents.ts` (+spec), `cli/src/lib/productUsageSignals.ts` (+spec: `hachiStarted`),
`cli/src/core/usageOutcomes.ts` (+spec: `startedByHachi`), `cli/src/core/api.ts` (`UsageRequest.hachiStarted` and its
doc words `:1710-1714`; the vocabulary history's "10:" entry says the names left in #5466, the number stays),
`cli/src/backendSocket.spec.ts` (`:2120-2129`), `cli/src/core/messagesLink.spec.ts` (`:148`: `'hachi_person_turn_days'`
leaves the list; `'not_a_metric'` covers an unknown name). `cli/src/lib/productUsageContract.ts` and
`APP_HACHI_METRICS` in `cli/src/lib/appProductUsageReport.ts` stay until Part 3 (B2, the leader's decision of
2026-12-15), with the older-Desktop-report test below.

**Interfaces:** Consumes C3 (`api.ts`; the goals' and wakes' counts gone) and C5 (the hand-over's count gone).
`APP_USAGE_VOCABULARY` stays 11.

- [ ] **Step 1: Write the failing tests.**

```ts
// appProductUsageReport.spec.ts (moved to Part 3, B2)
it('forwards an older Desktop\'s report without its Hachi names, and says so once', () => {
  // `native` (the spec's fixture report, with its context) with counters
  //   { ui_desktop_hachi_switch_on: 1, ui_desktop_sign_in_ok: 1 }
  // → forwarded counters { ui_desktop_sign_in_ok: 1, health_desktop_report_unknown_metric: 1 }
})
// gateway/productUsage.spec.ts
it('loads a saved state an older CLI wrote with hachiPersonDay, its counts kept', () => { /* state file with hachiPersonDay; counts read back */ })
```

`appProductUsageReport.spec.ts:147`'s daemon-name loop loses its Hachi names (or takes non-Hachi daemon names) in
Part 3 (B2).
- [ ] **Step 2:** Run `cd cli && npx vitest run src/lib/appProductUsageReport.spec.ts`. Expected: FAIL (forwarded whole). Moved to Part 3 (B2).
- [ ] **Step 3:** Remove the above.
- [ ] **Step 4:** Run `cd cli && npm run typecheck && npx vitest run src/lib src/gateway src/core/usageOutcomes.spec.ts src/core/messagesLink.spec.ts src/backendSocket.spec.ts && npm run test:core`. Expected: PASS.
- [ ] **Step 5:** Commit `CLI: Hachi's counters go; older reports are kept minus their names (#5466)`.

### Task C9: Docs and the comments of general features

**Files:** Modify `cli/AGENTS.md` (`:77`, the edge row), `cli/src/services/AGENTS.md` (`:72`), `docs/cli.md`
(`:268-273` go, `:365` reworded), `docs/product-measurement.md` (the Hachi row goes), `docs/design/2026-10-11-agent-client.md`
(`:409`), `docs/design/2026-11-12-core-audit.md` (`:203`, `:206`), `docs/design/2026-11-15-core-plan/browser.md` (`:96`),
`docs/design/2026-11-15-core-plan/routes.md` (`:115`), `docs/design/2026-11-16-core-secret-custody.md` (`:101`),
`cli/src/cable/voiceLevel.ts` (`:6`), `cli/src/cable/cableSession.spec.ts`
(`:2607-2639`: the same test about a hidden built-in harness, its names not Hachi's), `cli/e2e/agentClient.e2e.ts`
(`:203`), `cli/src/lib/remoteRelay.spec.ts` (`:1310`). (`gateway/harnessWatch.ts` and `e2e/harnessWatch.e2e.ts`
were here too; C11 deletes them.)

No failing test (words only; one commit). Comments keep their reason ("push, not poll"; "across machines") without the
Hachi design's link.

- [ ] **Step 1:** Edit. **Step 2:** `git grep -n -i hachi -- <this task's files>` is empty (the design doc itself goes
  in Part 3). **Step 3:** Commit `Docs: the CLI's docs and comments lose Hachi (#5466)`.

### Task C10: An edge host skips the services its build does not know (added in P3 by the leader)

An older harnessd master can start the edge host from the new `cli.js` during an update while still asking for its
old list `…,goals,hachi`; exit 2 on any unknown name would park the whole edge host (workspaces, usage, Agent Messages,
agent cleanup). **Files:** `cli/src/serviceProcess.ts` (+spec). Red spec first: a known service plus an unknown name
runs the known one, logs one line naming only the skipped names, and does not exit; only unknown names still exit 2.
Commits `a633c52521` (red), `b70dde2348`. Not a core file.

### Task C11: The push watch of another machine's harnesses (added in P4 by the leader)

Review found Hachi the watch's only user (#4197; `harness watch`/`wait` poll another machine, no app sends
`harness_watch`). **Files:** delete `cli/src/gateway/harnessWatch.ts` (+spec) and `cli/e2e/harnessWatch.e2e.ts` (+its
`ci-e2e-durations.json` line); `cli/src/gateway/gateway.ts`, `cli/src/lib/e2ee/applicationFrames.ts`,
`cli/src/lib/remoteRelay.ts`, `cli/src/agentClient/daemon.ts` (+specs), `cli/e2e/harness/*`, `docs/joining.md` (the cap
of 4 watchers), the spec's Non-goals. Red spec first (`gateway.spec.ts`): an older machine's sealed `harness_watch` is
answered `UNSUPPORTED` by the core's default branch, with no log, and no watch is kept. Commits `ea051386b3` (red),
`61da7aa279`, `0df500a836`. The backend's relay rule stays (every daemon background relay uses it); B3 rewords its test.

### Verification (Part 2)

1. **Gates and receipts.** `python3 scripts/local-checks.py --list $(git diff --name-only origin/main...HEAD)` names
   `cli-core` (`npm run test:core`, macOS), `cli-harnessd`, `cli-portability` and `cli-local-models` (from
   `src/harnessd/services.ts`, `src/dsh/*`). Run `--run` from a clean tree at the final commit on the Mac Studio and
   paste its receipt at the top level of the PR body before pushing. The **core audit receipt**:
   `cd cli && npx vitest run src/architecture.spec.ts src/architecture.environment.spec.ts` passing, and
   `git diff --numstat origin/main -- cli/src/architecture.coreFiles.txt cli/src/architecture.coreSpecs.txt docs/design/2026-11-12-core-audit/files.tsv`
   with 0 added lines on each, pasted.
2. **The gate specs**, red then green: C1's three failing runs and their passing runs, in the body.
3. **Upgrade of an existing Hachi harness** (macOS, Mac Studio; a throwaway home; a loopback backend, never production),
   a script in the scratchpad built on `cli/e2e/harness` (`IsolatedDaemon` with `scriptPath`, `FakeBackend`,
   `LocalClient`, as `e2e/compat.e2e.ts` and `main`'s `e2e/hachiWake.e2e.ts` use them): the last released CLI bundle
   (`node build-bundle.mjs` in a worktree of its tag) with `FakeBackend` answering `hachi: true` creates the Hachi
   harness (`agent_create { dsh: 'autonomous/hachi', engine: 'claude' }`, fake engine) and takes a turn; the daemon
   stops; this branch's bundle starts on the same root. Expected: the harness is listed with its `dsh`, `agent_resume`
   resumes the same conversation, `dsh_list` does not name Hachi, the installed package folder is untouched, and the
   daemon's log at its start and at a second start names no Hachi, goal or wake and no error. A second fresh root on
   this branch: `agent_create { dsh: 'autonomous/hachi' }` is refused `INVALID_DSH` once and nothing is logged at start
   (an old Desktop's ⇧⌘H). Paste the script's output.
4. **What the apps see** (macOS): `COMPAT_FROM=<last release>/dist/cli.js npm run test:e2e -- compat` in `cli/`. Expected:
   no difference but those this part makes on purpose (none of the apps' requests change; list any it reports).
5. **Old Desktop, new CLI** (macOS, Mac Studio, isolated): from a worktree of the Desktop release tag before Part 1,
   `HARNESS_STACK_CLI_ROOT=<this branch>/cli HARNESS_E2E_DOCKER_CONTEXT=podman flutter test --no-pub test/local_stack_e2e_test.dart --reporter expanded`.
   Expected: passes as against `main`'s CLI.
6. **End to end on GitHub.** PR CI runs this PR's changed e2e files (`viewersOnDemand`, `agentClient`);
   one **Actions → CLI end to end → Run workflow** on the branch for the full suite (deleted e2e files and changed
   user-facing verbs).
7. **Platforms.** macOS: above. Linux: PR CI's CLI unit suite and `linux-e2e`. Windows: `npx vitest run` of the specs
   C1, C4, C5, C7 and C8 changed, on the Dell Windows machine over SSH (scratch clone, throwaway data folder).
8. **PR body** names the accepted effects of Q1-B with no code for them: (a) harnesses an older CLI handed to the
   person fall back under the idle cleanup and idle ones close about 30 minutes after the new CLI starts, their
   conversations kept; (b) closing the former Hachi harness closes, by the usual cascade, every still-running harness
   it started, handed or not, their conversations kept; (c) once resumed, the former Hachi harness is again the starter
   of the harnesses it handed: `ps` lists them as its own, they count towards its limits, it may close or delete them
   with no switch, and tell them only while `agents-tell-agents` is on. Also: `lib/goalCommand.ts` stays (the device's `/goal`); the interims of the spec's Compatibility section.
9. **Not touched:** serial/PTY specs, process images, Codex hook trust, guest specs, VS Code extension, Harness Device.

---

## Part 3 — PR 3, backend (`feat/5466-remove-hachi-backend`, from `main` after Part 2's CLI release)

| Task | Effort | Depends on |
|---|---|---|
| B1 The `hachi` setting | high | — |
| B2 Hachi's counters | high | — |
| B3 The last comments and the Hachi design doc | medium | B1, B2 |

### Task B1: The `hachi` setting

**Files:** Modify `backend/src/lib/experimentalSettings.ts` (`'hachi'` out of `experimentalFeatures` and `FIELDS`,
its doc sentence), `backend/src/routes/experimentalSettings.ts` (`hachi: true` out of `available`),
`backend/prisma/schema.prisma` (`:1050-1052`: the field stays, its comment "Hachi's switch, read by nothing since #5466;
kept so no migration drops the column"), `backend/src/routes/experimentalSettings.test.ts`.

- [ ] **Step 1: Write the failing tests** (the test at `:99` is replaced; `COLUMNS`, `OFF` and the row type keep their
  `hachi` only where a stored row needs it):

```ts
it('refuses the hachi switch and answers no hachi, though a row still holds it', async () => {
  // rows.set(id, { ...row, hachi: true, revision: 2 })
  expect((await read()).json().data.features).not.toHaveProperty('hachi')
  expect((await read()).json().data.available).not.toHaveProperty('hachi')
  expect((await write('hachi', true)).statusCode).toBe(400)
  expect(rows.get(id)).toMatchObject({ hachi: true, revision: 2 }) // nothing written
})
```

- [ ] **Step 2:** Run `cd backend && npm test -- src/routes/experimentalSettings.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Remove the above. A new row's `create` no longer writes `hachi`; the column's `@default(false)` fills it.
- [ ] **Step 4:** Run `cd backend && npm run typecheck && npm test -- src/routes/experimentalSettings.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `Backend: the hachi experiment goes; its column stays, unread (#5466)`.

### Task B2: Hachi's counters

**Files:** Modify `backend/src/types/productUsage.ts` (`PRODUCT_USAGE_HACHI_LAUNCH_ENGINES`,
`PRODUCT_USAGE_HACHI_METRICS`, its spread `:319`), `backend/src/lib/productUsage.test.ts` (the test `names Hachi's
counters…` `:129-145` goes), `backend/src/routes/productUsage.test.ts`; and, by the leader's decision during Part 2
(2026-12-15, option A), the CLI's copy of the shared contract `cli/src/lib/productUsageContract.ts` (the same names,
byte-identical to the backend's: `backend/src/lib/productUsage.test.ts` "keeps the client and server vocabulary
identical") and the app usage proxy's `APP_HACHI_METRICS` in `cli/src/lib/appProductUsageReport.ts` (+spec). Both
contract copies change in this one PR; Part 2 (C8) kept them, since changing one copy alone fails CI, and dropping
`APP_HACHI_METRICS` while the contract still names them would refuse an older Desktop's whole report.

- [ ] **Step 1: Write the failing test** in `routes/productUsage.test.ts`, beside the unknown-counter tests (`:44`, `:433`):

```ts
it('keeps an older client\'s report minus its Hachi counters', async () => {
  // a Desktop report with context, counters { ui_desktop_hachi_switch_on: 1, ui_desktop_sign_in_ok: 1 }, and a CLI
  // report with context, counters { hachi_turns_person: 2, turns_started: 3 }
  // → 200 each; stored { ui_desktop_sign_in_ok: 1, health_desktop_report_unknown_metric: 1 } and
  //   { turns_started: 3, health_cli_report_unknown_metric: 1 }
})
```

- [ ] **Step 2:** Run `cd backend && npm test -- src/routes/productUsage.test.ts`. Expected: FAIL (Hachi names stored).
- [ ] **Step 3:** Remove the above. Old rows in `product_usage_totals` expire as every row does; no code.
- [ ] **Step 4:** Run `cd backend && npm run typecheck && npm test -- src/routes/productUsage.test.ts src/lib/productUsage.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit `Backend: Hachi's counters go; older reports are kept minus their names (#5466)`.

### Task B3: The last comments and the Hachi design doc

**Files:** Modify `backend/src/lib/registry.ts` (`:40`: the rule stays, "(Hachi, docs/design/…)" goes),
`backend/src/lib/webWsHarnessWatch.test.ts` (`:4`; it is the backend's only test of the tool connection rule, which
every daemon background relay uses: rename and reword it around that rule, its sample frame no longer `harness_event`,
which no CLI sends since C11). Delete `docs/design/2026-11-12-hachi.md`.

No failing test (words, and a doc no code links to; one commit).

- [ ] **Step 1:** Edit and delete. **Step 2:** `git grep -n "2026-11-12-hachi" -- ':!docs/plans'` is empty.
- [ ] **Step 3:** Run `cd backend && npm run typecheck && npm test -- src/lib/webWsHarnessWatch.test.ts`. Expected: PASS.
- [ ] **Step 4:** Commit `Docs: the Hachi design doc goes; the relay rule's comment loses Hachi (#5466)`.

### Verification (Part 3)

1. **Tests.** B1's and B2's red and green runs; `cd backend && npm run typecheck && npm test`. PR CI runs the backend
   suite. `python3 scripts/local-checks.py --list` names `cli-core` (`npm run test:core`, macOS): B2 changes the core file
   `cli/src/lib/productUsageContract.ts` and the core spec `lib/appProductUsageReport.spec.ts`. Its receipt goes in the body.
2. **The relay:** nothing to remove (generic forward; "What the code says" 4), said in the body.
3. **Backend AGENTS.md rule 5** (measure on the read-only database before and after) does not apply: no collection,
   index or query changes, and the column stays.
4. **PR body:** the Desktop and CLI versions Part 3 waits for (Part 1's and Part 2's releases) and the share of
   installs already on them: see Open question 1. Old rows expiring by TTL, no migration, no write.
5. **Release order:** the backend release waits for both client releases; its body says when they shipped.

---

## Dependencies

- Part 1: D1 → {D2, D3, D4, D5, D6}; D7 free. Longest chain: D1 → D2 (2).
- Part 2: C1 → C2; C1 → C4 → C5 → C8 (C8 also after C3); C1, C3, C4 → C6 → C7; C3 free; C9 free.
  Longest chain: C1 → C4 → C5 → C8 (4), the same length as C1 → C4 → C6 → C7.
- Part 3: {B1, B2} → B3. Longest chain: B1 → B3 (2).
- Across parts (each released before the next): D1 → D2 ⇒ release ⇒ C1 → C4 → C5 → C8 ⇒ release ⇒ B1 → B3.

## Open questions

None. Answered by the leader on 2026-12-15, with the go on this plan:
- **Q1, Part 3's install share: option 1.**
  - The builder takes it from the read-only production database on the Mac Studio.
  - The database address is loaded from `/Users/macken/.env` in the same command and never printed.
  - Counts only, over the last 7 days.
- **Shared machines** are asked for at P4:
  - the Dell over SSH;
  - the UTM Ubuntu VM on the MacbookPro, booked by the leader, one VM at a time.
