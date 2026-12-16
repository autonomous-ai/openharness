# Remove Hachi (#5466)

## Intent

Hachi (Settings ▸ Experimental ▸ Hachi, [the Hachi design](../design/2026-11-12-hachi.md)) leaves the product. No one
uses it: 27 of 186 accounts still have the switch on, a person last gave it a turn on 2026-11-29, and the last time
anyone opened its tab was 2026-12-10. It also carries its own privileges: while it is on, the Hachi harness starts and
tells harnesses without `agents-start-agents` or `agents-tell-agents`. Removing it closes that bypass. Ken decided this
on 2026-12-15, and the PM approved it the same day (issue #5466).

## Goals

- **Remove all of Hachi, not only the switch:**
  - the Desktop's switch, Hachi tab, ⇧⌘H shortcut, palette entry and welcome entry;
  - `harness goal`, the services (`services/hachi*.ts`, `services/goals*.ts`, `lib/hachiWake.ts`) and the core's Hachi paths;
  - the start and tell gates' Hachi exception;
  - the `autonomous/hachi` package (`store/agents/hachi`);
  - Hachi's product-usage counters on every side;
  - the backend's `hachi` setting and its `hachi_goal_done` relay;
  - the docs.
- **A Hachi harness that already exists becomes an ordinary harness** (Ken's pick (a)):
  - its conversation stays, and it keeps running as the person's Claude Code or Codex;
  - it loses its first-tab place and its privileges.
- **The start and tell gates are left with exactly their normal checks.** A spec shows that a harness Hachi once
  started, or the Hachi harness itself, is refused a start or a tell unless the person holds `agents-start-agents` or
  `agents-tell-agents`.
- **The core PR removes and adds nothing:**
  - no new rule, list or record goes into the core in Hachi's place;
  - the core audit's lists only shrink.

## Non-goals and anti-goals

- No change to any other feature. A general feature Hachi used stays as it is, with Hachi taken out of its comments and
  docs:
  - `harness watch` and `ps --machines`;
  - the tool connection rule on the relay (`backend/src/lib/registry.ts`);
  - the ledger, the agent cleanup and the Store.

  Only code that exists for Hachi alone goes.
- No cleanup of old Hachi harnesses, packages or data:
  - no one-time code that closes, renames, moves or uninstalls anything;
  - no production write and no migration.
- No new setting.
- **Anti-goals.** Any of these makes the work a failure, even if the code is gone:
  - an old Desktop or an old CLI that breaks against the new other side;
  - an error logged on every launch;
  - an older client's whole usage report refused because it still names a Hachi counter.

## Constraints

- **Three PRs, in this order, each released before the next starts:**
  1. **Desktop**, `feat/5466-remove-hachi-desktop`;
  2. **CLI**, `feat/5466-remove-hachi-cli`;
  3. **backend**, `feat/5466-remove-hachi-backend`.

  This spec and its plan cover all three. The plan's tasks are grouped per PR, and each PR's tasks start only after
  the previous PR's release.
- **The backend PR ships only once the Desktop and CLI releases are out.** Until then, an old Desktop's switch would
  get a 400 from the strict `feature` enum (`backend/src/routes/experimentalSettings.ts`). Its body names the Desktop
  and CLI versions it waits for, and the share of installs already on them.
- **Platforms:** macOS, Windows and Linux for the Desktop and the CLI.
- **The core** (`cli/src/core/`, `cli/AGENTS.md#protect-the-core`):
  - `npm run test:core` and the core audit receipts go in the CLI PR body;
  - `cli/src/architecture.coreFiles.txt`, `architecture.coreSpecs.txt` and `docs/design/2026-11-12-core-audit/files.tsv`
    only lose lines.
- Unmaintained areas (the Swarm screen, the web app's tab menu, studio/dsh, the dial-skill evals) are changed only to
  remove their Hachi parts.

## What exists today, and where each part goes

**PR 1, Desktop** (`desktop/`, its docs):
- **The switch and its state.**
  - Remove `ExperimentalFeature.hachi` (`settings/experimental_features.dart`) and `state/hachi.dart`
    (`HachiController`, `hachiEssential`, `HachiOpening`).
  - Remove `AppNotifier.hachi`, `openHachiTab` and `closeHachiTab`, and the switch's listener (`app_state.dart`).
- **The tab.** Remove `Swarm.isHachi` and every branch on it:
  - first place on load and on reorder;
  - no ×, no ⌘W and no number;
  - not renamed, moved, split or shared;
  - in `app_state.dart`, `desktop_workspace_tab.dart`, `web/tabs/web_tab_menu.dart` and the native titlebar
    (`macos/Runner/SwarmTitlebar.swift`).
- **The desk.** `hachiTabId` and its no-`index` rule go (`state/desk_sync.dart`). A tab stored under that id becomes an
  ordinary tab with the name it carries ("Hachi"): the person may move, rename or close it. Where it stands is whatever
  the desk's order says.
- **Commands and entry points:**
  - `CommandGate.hachi`, `hachiCommandsActive` and the `hachi.open` command (`shortcuts/keymap_commands.dart`);
  - `hachi.open` in `shortcuts/app_shortcuts.dart`;
  - the welcome hint (`widgets/workspace_welcome.dart`).
- **The asleep-home line:** `paneHomeAsleep` (`widgets/pane_name.dart`) and its use in `widgets/pane_grid.dart`.
- **The goal notice.** The `hachi_goal_done` case in the relay switch (`app_state.dart`) goes. An old CLI's event then
  falls to `default`, which ignores it.
- **`EssentialHarness.builtinEngine`** (`state/essential_harness_controller.dart`) goes if Hachi is its only user. The
  planner checks.
- **Counters.** Hachi's measures go (`measurement/product_measurement.dart`: `HachiMeasure`, `hachiCounted`).
  - Whether the app's usage vocabulary number changes is the planner's to read from the contract
    (`APP_USAGE_VOCABULARY`, `cli/src/lib/productUsageContract.ts`).
  - Expected: it does not, since nothing is added.
- **The Swarm screen's Hachi parts** (`screens/swarm_screen.dart`, unmaintained): removed only.
- **Tests:**
  - `hachi_test.dart`, `hachi_workspace_test.dart` and `test/support/hachi.dart` go;
  - the Hachi parts of the other tests listed by `git grep -il hachi -- desktop/test` go;
  - a new Flutter test clicks Settings ▸ Experimental as a person does and finds no Hachi, and ⇧⌘H opens nothing.
- **Docs, in the same PR:**
  - the design doc and its gallery (`desktop/design/desktop-design-system.md`, `test/elements_gallery_test.dart` and
    its goldens);
  - `docs/keyboard.md`;
  - the Hachi rows of `docs/naming-system.md`;
  - the App's part of `docs/product-measurement.md`.

**PR 2, CLI** (`cli/`, `store/agents/hachi`, the CLI's docs):
- **`harness goal`:**
  - `services/goals.ts` and `services/goalsProcess.ts` and their specs (`lib/goalCommand.ts` stays: it is the device's `/goal` and `/loop` for every engine);
  - the `goal` verb (`cli.ts`, `agentClient/commands.ts`), with `NOT_HACHI` and the `GOAL_*` codes;
  - `--goal` on `harness new` (`lib/newCommand.ts`).
- **Hachi's services and the gates.** These go:
  - `services/hachi.ts`, `hachiProcess.ts`, `hachiWakes.ts` and `hachiHandOver.ts`, `lib/hachiWake.ts`, and their
    entries in `serviceProcess.ts` and `harnessd/services.ts`;
  - the Hachi hand-over in the agent cleanup (`services/agentCleanup*.ts`): removed whole, with its `Handed`
    reader (Q1-B, Compatibility);
  - the `hachi` asker in `core/experimentQueries.ts`.
- **The push watch of another machine's harnesses** (`gateway/harnessWatch.ts`, `harness_watch` and `harness_event`)
  goes whole: it was built for Hachi alone (#4197) and nothing else asks for it (the leader's decision in P4).
- **The gates.** `canStart`/`canTell` in `agentClient/commands.ts` (`|| (!!caller.hachi && settings.hachi)`) and
  `tellRefusal` in `messages/tell.ts` (`check.hachi && parent?.by.hachi`) go back to the switch alone.
  - **Red test first:** a caller that is the Hachi harness, with the account's `hachi` on and the switch off, is
    refused `TELL_OFF` and the start refusal.
  - `AgentCaller.hachi` (`agentClient/model.ts`) and `Starter.hachi` (`agentClient/ledger.ts`) go.
  - Ledger lines older CLIs wrote with `hachi: true` are read as ordinary starters. The reader already drops fields it
    doesn't know.
- **Messages:**
  - these go: the `hachi` pseudo-tab (`HACHI_TAB`, `messages/directory.ts`), the `wake` request, `HACHI_OFF_REASON`,
    the `not_hachis` hand-over, Hachi's quiet delivery and its lines (`messages/service.ts`, `messageLines.ts`,
    `command.ts`);
  - a wake an older CLI left in a mailbox under the tab `hachi` is never typed. It ends as any undeliverable message
    does, with no error per launch;
  - the plan names the exact path, from the code, and a spec covers it.
- **The core's Hachi paths:**
  - `clients.hachiGoalDone`, `HachiGoalDone`, `HACHI_GOAL_TITLE_MAX` and the goals host entry (`core/api.ts`,
    `core/main.ts`, `core/agentQueries.ts` `hachi_goal_done`);
  - `hachiStarted` on a launch (`core/api.ts`, `core/usageOutcomes.ts`) and `startedByHachi`
    (`lib/newCommand.ts`);
  - the `hachiOn` hook (`core/experiments.ts`) and the Store wake it asks for (`core/main.ts`);
  - the `hachi` pending state (`core/viewersWake.ts`);
  - `hachi_goal_done` in `SEALED_FOR_WEB` (`lib/e2ee/manager.ts`).
- **The quiet delivery** (`core/turns/funnel.ts`, `core/api.ts` `quiet`, `lib/sessionInput.ts`) goes only if Hachi's
  wake is its only user. The planner checks; if another user exists, only the comments change.
- **Settings.** `AgentSettings.hachi`, its default and its experiment name go (`lib/agentSettings.ts`). This removes
  `GrantableSetting`'s Hachi exclusion.
  - A stored settings file or a backend answer that still says `hachi` is read without error and the key ignored. A
    spec covers it.
  - "The account turned Hachi on" no longer triggers anything.
- **The package and the Store:**
  - `HACHI_ID`, `HACHI_BUILTIN_SOURCE` and the `hachi` entry of `BUNDLED_HARNESSES` go (`dsh/builtinIds.ts`), with the
    Store's switch watch (`services/store.ts`) and the build's bundling (`build.mjs`, `build-bundle.mjs`,
    `dsh/bundledFiles.ts`);
  - `store/agents/hachi` is deleted;
  - an installed Hachi package already on a machine stays where it is (no cleanup), and a Hachi harness resumes from
    it as a plain harness of that package;
  - **Hiding (my call).** `'builtin:hachi'` stays as a plain source string in `isHiddenBuiltin`, as `'builtin:pair'`
    does for an earlier removed built-in. The installed copy then never shows in New Harness or the orchestrator's
    catalog. Removing the string would put a "Hachi" entry in front of 27 accounts' people. The alternative is to
    uninstall it, which is cleanup code that Ken ruled out.
- **Counters.** Hachi's counters go:
  - `gateway/productUsage.ts`, `lib/productUsageContract.ts`, `lib/productUsageSignals.ts` and
    `lib/appProductUsageReport.ts`;
  - `serviceMetrics.ts`, and the `launch_hachi_*` twins.
- **Other code:**
  - dsh builtins (`dsh/builtins.ts`, `check.ts`, `command.ts`);
  - the cable's voice level comment;
  - the e2e tests `hachiVerbs.e2e.ts` and `hachiWake.e2e.ts`, plus the Hachi parts of others, and
    `ci-e2e-durations.json`;
  - `scripts/test-core-harness-upgrade.mjs`, `scripts/lib/modelManagerBundle.mjs` and the dial-skill evals.
- **Docs:**
  - `cli/AGENTS.md`, `cli/src/services/AGENTS.md` and `docs/cli.md`;
  - the core audit and core plan docs, and `docs/design/2026-11-16-core-secret-custody.md`;
  - the agent-client design;
  - the CLI's part of `docs/product-measurement.md`.

**PR 3, backend** (`backend/`, and the last of the docs):
- **The setting:**
  - `hachi` goes from `experimentalFeatures` and its field map (`lib/experimentalSettings.ts`) and from the route's
    schema (`routes/experimentalSettings.ts`);
  - from then on, an old Desktop that turns the switch gets a 400. That is why this PR waits for the releases.
- **The stored column (my call).** `ExperimentalSettings.hachi` stays in `schema.prisma` with a comment that nothing
  reads it (#5466). No migration and no write. Dropping the field from the schema would make the next
  `prisma migrate dev` generate a column drop.
- **Counters:**
  - Hachi's counters go from `types/productUsage.ts`;
  - a report from an older Desktop or CLI that still names a Hachi counter is not refused whole. The plan reads how
    the backend treats an unknown counter today and keeps that behaviour or makes the old names ignored;
  - a test sends such a report;
  - old rows in `product_usage_totals` expire as every row does.
- **The relay.** The `hachi_goal_done` relay goes, once the plan finds where the backend forwards it: an allowlist, or
  a generic forward with nothing to remove.
- **Comments:** the Hachi comment in `lib/registry.ts` is reworded; the rule stays.
- **The design doc.** `docs/design/2026-11-12-hachi.md` is deleted here, in the last PR (my call), once no code links
  to it any longer.

## Compatibility between versions

| Mix | What happens | Check |
|---|---|---|
| New Desktop, old CLI | The CLI with the switch on still runs Hachi, its wakes and its bypass until the CLI release, and no switch is left in the App to turn it off. The Desktop shows the Hachi tab as an ordinary tab and ignores `hachi_goal_done`. | Builder check, PR 1 |
| Old Desktop, new CLI | The old App's switch, tab and ⇧⌘H still show. The CLI ignores the `hachi` setting. An existing Hachi harness runs as a plain one. ⇧⌘H with no Hachi yet asks for a package the CLI no longer bundles; that is one refusal on the person's press, not an error per launch. | Builder check, PR 2 |
| Old CLI or Desktop, new backend | Turning the old switch gets a 400. Old counters are not refused whole. The old CLI then reads `hachi` as absent, so off, and closes its Hachi harness through its own off path, keeping the conversation. | PR 3 body: the share on new versions |

**Accepted (my call).** The interim in the first row lasts only until the CLI release, which follows at once. Closing
it sooner would need cleanup code that Ken ruled out.

**Two of the person's computers on different versions, until both update.** Both cases below are accepted (my call):
PR 2 keeps no interim code, and the core PR adds nothing.

- **Two CLIs.** Machine A runs the old CLI and Hachi, and machine B runs the new CLI and harnesses that Hachi started.
  - A's Hachi is refused a tell on B, and B no longer answers A's `handed`.
  - B answers A's `harness_watch` `UNSUPPORTED`, as any request it does not know, and logs nothing.
  - A then logs its existing "Asked again at the next look" line for each such harness, until A updates.
- **Two Desktops sharing one desk.** One is old, with the switch on, and one is new.
  - The old one still pins the Hachi tab first and recreates it under its id.
  - The new one treats that tab as an ordinary tab.
  - So the tab can come back after the person closes it on the new Desktop, and the two Desktops can disagree on its
    place, until the old Desktop updates.

**What Hachi started: Q1-B, the leader's answer (2026-12-15).** The hand-over is removed whole:
- its writers go, and existing `Handed` ledger lines get no reader;
- the `Handed` type, `parseHanded`, `handedAt`, and `hachi.handed()` go (`checkHandedOver` stays: it is the shared tab's check) where only the hand-over uses
  them;
- effects (a) and (b) below are accepted.

The leader's reason: honouring `Handed` lines with no writer left would keep a reader forever for data no one makes any
more. Production shows 34 hand-overs in all, the last on 2026-11-30.

The CLI PR body names this as a known effect, with no code for it.

The question as it was put: today the hand-over keeps the harnesses Hachi started out of the
agent cleanup: `services/hachiHandOver.ts`, the `Handed` ledger lines, and the `hachi.handed()` checks in
`services/agentCleanup.ts` and `lineage.handedAt` in `messages/service.ts`. Two things follow from that:
- once handed to the person, they are never closed for sitting idle;
- they never close with the Hachi harness.

Removing the hand-over whole has two effects:
- (a) Harnesses already handed, which carry a `Handed` line, fall back under the idle cleanup. Idle ones close about
  30 minutes after the new CLI starts. Their conversations are kept, as every close keeps them.
- (b) Closing the former Hachi harness closes, by the usual cascade, the harnesses it started that were not handed.
  This is the rule for every harness an agent starts.

The two options:
- **Q1-A (recommended):** the hand-over's writers go, but existing `Handed` lines are still honoured. The cleanup and
  the tell lineage keep reading them as "this harness is the person's", under that general name with no Hachi in it.
  This keeps people's harnesses from closing on the update, and no cleanup code is written; that is (a) avoided. (b)
  stays: the ordinary rule.
- **Q1-B:** remove it all and accept (a) and (b).

## Approaches

1. **Removal in the three PRs Ken set** (chosen). Each side drops what it owns, and the order keeps every released
   mix working.
2. **One PR for all three sides.** Not possible: the backend must wait for the clients' releases, or an old Desktop's
   switch gets a 400.
3. **Turn the switch off for everyone first** (a backend write, or the Desktop writing `hachi: false`), then remove.
   Ruled out by Ken: no cleanup code and no production write.

## Verification

- **PR 1:**
  - Flutter tests: Settings with no Hachi; a desk carrying the old Hachi tab id loads it as an ordinary tab (movable,
    closable, numbered); the relay's `hachi_goal_done` is ignored;
  - the gallery goldens and the macOS Desktop local gate;
  - platforms: macOS, Windows and Linux builds.
- **PR 2:**
  - `npm run test:core` and the core audit, with receipts;
  - the gate specs (red, then green);
  - a throwaway-home daemon holding an existing `autonomous/hachi` harness, made by the current CLI, restarts on the
    new CLI and resumes it as a plain harness;
  - an old Desktop against the new CLI;
  - the CLI's local gates;
  - macOS, Windows and Linux runs of the changed specs.
- **PR 3:**
  - backend tests: the route refuses `hachi`; an old counter report is accepted minus the Hachi names;
  - the body names the waited-for versions and their share.

## Left to the planner

- the exact task split per PR and the order of the tasks;
- whether the quiet delivery and `EssentialHarness.builtinEngine` have other users;
- the backend's unknown-counter rule and where it relays `hachi_goal_done`;
- the path an old `hachi` mailbox entry takes;
- whether the app's usage vocabulary changes.
