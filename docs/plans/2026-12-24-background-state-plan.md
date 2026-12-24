# Background, an agent whose turn is over while its commands still run: Implementation Plan

> **For agentic workers:** carry this plan out by docs/joining/phases.md phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** A Claude Code, Codex or Antigravity agent that ended its turn and left commands running reads
`Background · 4m` instead of `Idle · 4m`, and reads Idle again once they end.

**Architecture:**
- Each engine's own reader says how many commands its screen shows. `agent_close` `inspect` hands that on in a new field,
  `background`, from the screen it has just read; today's `backgroundCommands` and all its readers stay as they are.
- A small service in the edge host (`services/background.ts`) looks at an agent when its turn ends, then once a minute
  while it is in Background, and publishes the count on the agent's frame.
- In each app one function turns activity and count into the word. The lists, the tab overview, the preview, `ps` and
  `show` read that function.

**Tech Stack:** TypeScript (Node 24, vitest) for the daemon and the CLI, Flutter for Desktop and phone. Nothing new.

**Spec:** `docs/plans/2026-12-24-background-state-design.md`

## Questions and answers

The leader said yes to the recommended answers on 2 and 4, and to one word in the tab's people and Tab Activity for the
person's own agents (Task 21). The core reviewer said yes to 1 and 3, with a rule each: with no turn held by
the core the screen alone decides, so each engine's reader gives no count while its screen shows a turn at work (Tasks 2 to
4, held for each engine in Task 7); and turns only is a choice a watch makes, the default stays (Task 14).

1. **An Antigravity whose turn is closed while a tray row is drawn** (a daemon command after `fullyIdle: true`; any waiting
   one after a Harness restart). `inspect` says `working` there, and the wait watch holds nothing, so by the approved
   condition it gets no field and reads Idle. The spec's table and its restart proof say Background. Recommended: also
   give the field when the core holds no turn open and no question is open. No engine is named. Task 7, step 5.
2. **Nothing tells the service that an Antigravity started or stopped waiting.** Its turn stays open, so there is no
   `turn_ended` and no change of state, at the wait, at a wake or at the person's next message. Recommended: look at a
   `working` Antigravity once a minute too. The word is then up to a minute late both ways, so a woken agent can read
   Background for up to a minute. The other way is for the core to say `waits` on the activity it already sends: exact,
   but a new line in the core. Task 16, the two tests marked (Q2).
3. **Following every agent turns on the core's question reads.** `agents_watch` makes `core/questions.ts` read each followed
   agent's pane every 1.5 s in a turn, also on a computer with no window, dial or app, where it reads none today.
   Recommended: a watch may say it wants turns only, about three lines in `core/toolWatches.ts`. Task 14.
4. **How far "Switch now names Codex's commands" goes.** Recommended: as for Claude Code, so the choice card names them and
   an idle Codex picked by name is held until the person agrees to the count. Naming them on the card alone is less, and
   leaves the pick as today. Task 19.

## Global Constraints

- Engines: Claude Code, Codex, Antigravity. No other engine gets the field or the word.
- The word is `Background` (Desktop), `background` (phone, `ps`, `show`). The look of Idle: no mark, spinner, sound or notice.
- The field: `background: { count: number; waits?: true }`. `count` is a whole number; a frame carries it only from 1 up.
- `backgroundCommands`, `harness wait`, `watch`, `close`, the clean-up, the automatic switch and `agent_restart`: unchanged.
- The core loads no new file (`cli/src/architecture.coreFiles.txt` stays as it is) and names no engine in its condition.
- `inspect` captures the pane once. A screen with none of the known shapes reads none.
- Nothing is stored. No command, description or path leaves the screen reader, in a frame or in a log.
- Order in a tab: Working, Background, Idle. The age counts from `lastActivityAt`, as Idle's does.
- Timings and sizes are named constants at the top of `services/background.ts`, and nowhere else.
- No fixed sleeps in tests: fake timers or a wait on an event.
- `cli/src/architecture.coreSpecs.txt` is generated. Task 17 alone writes it; until then
  `src/testing/coreSpecs.spec.ts` may be red for a new spec file.
- Test commands run in the component's folder. Commits carry the `Harness-Agent` trailer.

## Small calls settled here

- `inspect`'s reading already carries Codex's count (`ScreenReading.background`, #6069), so the core needs neither
  `loadEngine` nor the contract for it. Antigravity and Claude Code fill the same field.
- For an idle Claude Code the new field reuses the number `backgroundCommands` has just read: no second process table.
- `background: { count: 0 }` means none runs; no field means it can't be said.
- The service is named `background`. On Windows every service runs in the core's process, so it also needs its export in
  `services/inline.ts` and one start line in `core/main.ts`.
- A watch names at most 128 agents, so the service opens a second one past that (two of the computer's 160 at most). Past
  256 agents the rest read Idle, said once in the log.
- In a list the word shows whole where word and age take at most half of the row; else the age alone, and the tooltip and
  the screen reader still say Background.
- No product counter: a failed look is a code in the log, and Task 24 holds the numbers.
- `lib/agentFrame.ts` is not changed: a service's fields are opaque there, as `accountState` is.
- In a tab's people and Tab Activity the person's own agents read `background` where they read `idle`, by the same one
  function (Task 21). Another account's agents keep today's words: they are told only working, idle or unknown.

## Review Focus

Not in the spec's own proof, most likely first. Each has its test in the task named.

1. A turn starts while a look is under way: the late answer must not put Background on a working agent. (T16)
2. The conversation in the pane changes (`/clear`, a resume, a restart) while a count is shown: it goes. (T16)
3. The edge host restarts, and the commands ended meanwhile: the old count, still kept by the core, is cleared. (T16)
4. The person leaves a draft in the box of an agent in Background: it still reads Background. (T7)
5. Another computer sends a count that is no count (`0`, `-1`, `"2"`, no object): the row reads Idle. (T18, T20, T22)

---

### Task 1: The word, in the documents

**Effort:** medium. **Depends on:** nothing. No test: words only, one commit.

**Files:** `docs/naming-system.md`, `desktop/design/desktop-design-system.md`, `desktop/design/workspace-status-bar.md`,
`desktop/design/icon-design-system.md`

- [ ] **Step 1:** In the Naming System's "Work and interface terms", after **Task**: `**Background**` | An agent whose turn is
  over while commands it started still run. It is not at work: it wakes by itself when they end. | `Background · 4m`.
- [ ] **Step 2:** In the design doc's List layout: Background takes Idle's colour and counts from the last activity. Beside
  it, the lists' rule from "Small calls" (half of the row, else the age alone). In the other two: Background, like Idle, has
  no mark.
- [ ] **Step 3:** Commit `docs: Background, an agent whose commands still run (#6127)`.

### Task 2: Antigravity's tray says how many run

**Effort:** high. **Depends on:** nothing.

**Files:** `cli/src/engines/agy/pane.ts`, `cli/src/lib/legacyScreen.ts`, `cli/src/engines/agy/pane.spec.ts`,
`cli/src/engines/agy/__fixtures__/` (four captures and `README.md`), `cli/src/engines/__fixtures__/other-screens.golden.json`

**Interfaces:** Produces `readAgyPane(...).background?: number` and `ScreenReading.background` for `agy`; absent at none.

- [ ] **Step 1: Fixtures** from the real runs, written over as the README says: `background-waiting-1.6.3-130x40`,
  `background-helper-waiting-…` (`Waiting for 1 background task`), `background-helper-working-…`,
  `background-tasks-open-…` (its `/tasks` list open).
- [ ] **Step 2: Failing tests,** through `legacyScreen('agy', …)`:

```ts
it.each([['idle-background-1.6.3-110x32', 1], ['background-focused-1.6.3-110x32', 1], ['background-waiting-1.6.3-130x40', 1],
  ['background-helper-waiting-1.6.3-130x40', 1]])('%s: %i runs', …)       // .background toBe(n), .busy toBe(true) as today
it.each(['idle-subagent-1.6.3-110x30', 'background-helper-working-1.6.3-130x40', 'background-tasks-open-1.6.3-130x40',
  'idle-after-turn-1.6.3-110x32'])('%s: says none', …)                    // 'background' in reading toBe(false)
it('adds a command, a timer and a waiting helper')  // rows made from the captures: 1 + 1 + 2 is 4
it('says none beside a helper at work, or a row of no known shape')
```

- [ ] **Step 3:** `npx vitest run src/engines/agy/pane.spec.ts`. Expected: FAIL, `undefined` for 1.
- [ ] **Step 4: Implement** over `box.tray`: a row `● [hh:mm:ss] … running` is 1; an `● Agent(` row with
  `Waiting for N background task(s)` is N; any other row makes the whole count absent. `activity` and `busy` don't change.
- [ ] **Step 5:** The same, and `npx vitest run src/engines/otherScreens.golden.spec.ts` (record the golden again as its header
  says; only agy's `background` may differ). Expected: PASS. Commit.

### Task 3: Claude Code's footer says how many run

**Effort:** high. **Depends on:** nothing. Read on Windows only, where the process table can't tell.

**Files:** `cli/src/engines/claude/activity.ts`, `cli/src/engines/claude/screen.ts`, `cli/src/engines/claude/__fixtures__/`
(four captures); create `cli/src/engines/claude/footerCommands.spec.ts`

**Interfaces:** Produces `backgroundCommands(capture: string): number` in `activity.ts`, and `ScreenReading.background` for
`claude`; absent at none.

- [ ] **Step 1: Fixtures:** `background-shell-2.1.357-130x40`, `background-shell-2.1.357-42x24`, `background-none-2.1.357-130x40`,
  `background-subagent-2.1.357-130x40`.
- [ ] **Step 2: Failing tests:** 1, 1, none, none. Made from the first capture: `2 shells` is 2, `1 monitor` is 1,
  `1 shell · 1 monitor` is 2. None for: `1 shell` in the answer above the box, in the draft, or in a status line of the
  person's; and `1 worker` in its place, a word it doesn't know.
- [ ] **Step 3:** `npx vitest run src/engines/claude/footerCommands.spec.ts`. Expected: FAIL.
- [ ] **Step 4: Implement:** only the row under the box (`claudeBoxBottom`) that starts with the mode (`⏵⏵`, `⏸`) or
  `? for shortcuts`; its parts between ` · ` that are `N shell(s)` or `N monitor(s)`, added up.
- [ ] **Step 5:** The same with `src/engines/claude src/lib/sessionInput*.spec.ts`: PASS, the Stop as today. Commit.

### Task 4: Codex's line after a turn, held by real screens

**Effort:** medium. **Depends on:** nothing. The reader is right already, so the tests pass at once.

**Files:** `cli/src/engines/codex/__fixtures__/` (four captures); create `cli/src/engines/codex/backgroundLine.spec.ts`

- [ ] **Step 1: Fixtures** of 0.180.0: `background-waiting-130x40`, `background-one-left-130x40` (one of two ended),
  `background-waiting-42x24` (the line is cut after its count), `background-waiting-24x24` (only `1 background terminal`).
- [ ] **Step 2: Tests:** `screen.inspect(…).background` is 1, 1, 1 and absent; `busy` is false in each. Absent too when the
  line's words are changed to `1 task running`.
- [ ] **Step 3:** Run it: PASS. Then break `BACKGROUND` in `activity.ts` by one letter, see it FAIL, and put it back. Commit.

### Task 5: One rule for the count

**Effort:** high. **Depends on:** nothing.

**Files:** `cli/src/lib/backgroundCommands.ts`, `cli/src/lib/backgroundCommands.spec.ts`

**Interfaces:** Produces, with `backgroundCommands()` unchanged:

```ts
export interface Background { count: number; waits?: true }
/** Claude Code's commands in a process table already read; null when its engine is not in it. */
export function claudeCommandsIn(table: readonly ProcessRow[], engine: ProcessIdentity | null | undefined): number | null
/** [counted]: what backgroundCommands said. [drawn]: ScreenReading.background. Null: not said for this engine, or not known. */
export function backgroundCount(engine: AgentEngine, read: { counted: number | null; drawn: number | undefined }, platform?: NodeJS.Platform): number | null
```

- [ ] **Step 1: Failing tests:**

```ts
it.each([['claude', 'darwin', 2, undefined, 2], ['claude', 'linux', null, 1, null], ['claude', 'win32', null, 1, 1],
  ['claude', 'win32', null, undefined, 0], ['codex', 'darwin', null, 1, 1], ['codex', 'win32', null, undefined, 0],
  ['agy', 'linux', null, 3, 3], ['hermes', 'darwin', 2, undefined, null], ['opencode', 'darwin', null, 1, null]])(…)
it('claudeCommandsIn: direct children only, null without its engine or with another start')
```

- [ ] **Step 2:** Run it: FAIL. **Step 3: Implement;** `backgroundCommands()` uses `claudeCommandsIn`.
- [ ] **Step 4:** `npx vitest run src/lib/backgroundCommands.spec.ts src/accounts/background.spec.ts`: PASS. Commit.

### Task 6: `inspect` gives the field for an idle agent

**Effort:** high. **Depends on:** T5.

**Files:** `cli/src/lib/closeAgentService.ts`, `cli/src/core/agents/close.ts`, `cli/src/lib/closeAgentService.spec.ts`,
`cli/src/core/agents/close.spec.ts`

**Interfaces:**
- Consumes `backgroundCount`, `Background` (T5).
- `IdleCheck.activity` also answers `over?: { drawn?: number; waits?: true }`, present when the field may be given.
- `AgentCloseResult.background?: Background`, set by `inspect` alone.

- [ ] **Step 1: Failing tests:**

```ts
it('codex, idle, one drawn')      // toEqual({ activity: 'idle', backgroundCommands: null, background: { count: 1 } })
it('claude, idle, two by the table')  // { …, backgroundCommands: 2, background: { count: 2 } }; the table read once
it('codex, idle, none drawn')     // background: { count: 0 }
it('hermes: no field')            // toEqual({ activity: 'idle', backgroundCommands: 2 })
it('codex in a turn, one drawn: no field')
it('reads one capture')           // captureTerminal toHaveBeenCalledTimes(1)
it('says AGENT_CHANGED when the agent changed while it was counted')  // as today
```

- [ ] **Step 2:** `npx vitest run src/lib/closeAgentService.spec.ts src/core/agents/close.spec.ts`: FAIL.
- [ ] **Step 3: Implement.** `over` is set when `activity === 'idle'`, with the reading's `background` as `drawn`. `attempt()`
  adds the field in its `inspect` branch only: the `idle`, `now` and `after_task` paths never read `over`.
- [ ] **Step 4:** The same: PASS, every older test unchanged. Commit.

### Task 7: `inspect` gives it for a turn that only waits

**Effort:** xhigh (the core). **Depends on:** T6. On its own, so it can change alone.

**Files:** `cli/src/core/agents/close.ts`, `cli/src/core/main.ts` (one line in `createAgentClosing({…})`),
`cli/src/core/agents/close.spec.ts`

**Interfaces:** `ClosingDeps.waits?: (sessionId: string) => boolean`, given `waitBackstop.waits`.

- [ ] **Step 1: Failing tests** (`setup` with an agy row, its turn open, one drawn):

```ts
it('waits: working, with the count')      // toEqual({ activity: 'working', background: { count: 1, waits: true } })
it('a turn at work: no field')            // waits false
it('waits, and asks the person: no field')
it('waits, one drawn: the clean-up skips it')  // mode 'idle', background 'refuse' → { error: 'SESSION_NOT_IDLE', activity: 'working' }
```

- [ ] **Step 2:** Run it: FAIL. **Step 3: Implement:** `over` also when `waits(s.sessionId)`, with `waits: true`. `activity` and
  what `mode: 'idle'` decides from it don't change.
- [ ] **Step 4:** PASS. Commit.
- [ ] **Step 5 (question 1), a red and a green commit of its own:**

```ts
it('its turn closed, a daemon command in its tray')  // sessionTurnState false → { activity: 'working', background: { count: 1 } }
it('idle with a draft in its box: the count stays')  // codex → { activity: 'draft', background: { count: 1 } }
it('nobody knows its turn: no field')                // sessionTurnState undefined, activity 'working' or 'unknown'
it('after a restart, a screen at work with a command row: no field')  // each engine: agy `esc to cancel` or a helper at work, Codex's working line, Claude Code's spinner
```

  `over` also when `sessionTurnState(s.sessionId) === false`, no question is open and `activity` is not `unknown`.
- [ ] **Step 6:** `npx vitest run src/core/agents src/lib/closeAgentService.spec.ts` and `npm run typecheck`: PASS.

### Tasks 8 to 13: Each reader stays as it is

**Effort:** medium each. One file and one task a reader. They hold today's behavior, so each passes at once. Prove each one:
make the reader use `background` instead of `backgroundCommands`, see it fail, put it back, and say so in the commit.

| Task | File | Depends on | Holds |
|---|---|---|---|
| **8** `harness wait` | create `cli/src/agentClient/waitBackground.spec.ts` | nothing | Codex `{ activity: 'idle', backgroundCommands: null, background: { count: 1 } }`: returns at once, exit 0. A waiting agy (`working`, `waits`): still waits. |
| **9** `harness watch` | create `cli/src/agentClient/watchBackground.spec.ts` | nothing | The same Codex: event `done`, never `background`. Claude with `backgroundCommands: 2`: `background`, as today. |
| **10** `harness close` | create `cli/src/agentClient/closeBackground.spec.ts` | nothing | The same Codex: closed, not refused, exit 0. |
| **11** the clean-up | `cli/src/services/agentCleanup.spec.ts` | T7 | Through a real `CloseAgentService`: an idle Codex with one drawn is closed (`background: 'refuse'`); a waiting agy is left. |
| **12** `agent_restart` | create `cli/src/core/agents/restartBackground.spec.ts` | T7 | Through `createAgentClosing`'s real `idle`: a Codex with two drawn restarts with no `endBackground`; a Claude with two is refused `background`. |
| **13** the automatic switch | create `cli/src/accounts/autoSwitchBackground.spec.ts` | T19 | An idle Codex with `background: { count: 2 }`: it switches without asking, and the restart asks `commandsMayEnd: 0` as today. |

- [ ] For each: write it, run it (PASS), break the reader (FAIL), restore it, commit `test: <reader> does not see background (#6127)`.

### Task 14: A watch that wants turns only (question 3)

**Effort:** high (the core). **Depends on:** nothing. Dropped if question 3 is answered with "accept the reads".

**Files:** `cli/src/core/toolWatches.ts`, `cli/src/core/toolWatches.spec.ts`, `cli/src/backendSocket.ts` (one line),
`cli/src/agentClient/daemon.ts`, `cli/src/agentClient/daemon.spec.ts`

**Interfaces:** Produces `agents_watch { agentIds, turnsOnly?: true }` and
`Daemon.watch(agentIds, heard, lost?, options?: { turnsOnly?: true })`.

- [ ] **Step 1: Failing tests:** with `turnsOnly`, `follows('a')` is false while `turn_ended` and `agent_activity` of `a` are
  still told; another watch on `a` without it makes `follows('a')` true, and
  `harness wait` and `harness watch` ask without it (held by a test); `daemon.watch(…, { turnsOnly: true })` sends the field.
- [ ] **Step 2:** FAIL. **Step 3: Implement.** **Step 4:** the two specs and `src/core/questions.spec.ts`: PASS. Commit.

### Task 15: The turn watch serves a second service

**Effort:** high. **Depends on:** T14.

**Files:** `cli/src/accounts/turns.ts`, `cli/src/accounts/turns.spec.ts`

**Interfaces:** `createTurnWatch({ name?, turnsOnly?, works?, open, ended, rests, caughtUp, log })`:
- `name = 'accounts'` stands in its log line, so the accounts' two calls don't change.
- `works?(agentId: string): void`: told on `agent_activity` with `state: 'working'`.
- `caughtUp(added: string[]): void`: those the line did not follow just before; all of them after a line that was cut.

- [ ] **Step 1: Failing tests:** each of the three, and `turnsOnly` handed to `watch`. **Step 2:** FAIL.
- [ ] **Step 3: Implement.** **Step 4:** `npx vitest run src/accounts/turns.spec.ts src/services/accounts*.spec.ts`: PASS. Commit.

### Task 16: The service that looks

**Effort:** xhigh. **Depends on:** T5, T15.

**Files:** create `cli/src/services/background.ts`, `cli/src/services/background.spec.ts`

**Interfaces:**
- Consumes `claudeCommandsIn`, `Background` (T5); `createTurnWatch` (T15); `openInTime` (`accounts/coreDoor.ts`);
  `core.agents.follow({ each: true, frames: true })`, `core.agents.publishFrame`.
- Produces `startBackground(core: CoreApi, deps?: BackgroundDeps): ServiceRequests` (always `{}`), with
  `BackgroundDeps { open?(): Promise<Daemon>; rows?(): Promise<ProcessRow[] | null>; platform?: NodeJS.Platform; connected?: Promise<void>; reconnected?(listener: () => void): void; log?(line: string): void }`.
- The constants, all here: `LOOK_AFTER_MS = 2_000` (after a turn's end; Codex draws its line in the redraw that ends the turn),
  `LOOK_EVERY_MS = 60_000`, `LOOKS_AT_ONCE = 8`, `START_GAP_MS = 250` (between the starts of two looks when many are due).
  Measured in a Linux container with stand-in engines, three rounds: `inspect` of 50 Codex spread over 25 s takes 460 to
  860 ms of the daemon's CPU for all 50, a look 10 ms at the median and 34 ms at most, and 49 ms at most with 8 at once.

**What it does.** Of the live agents of the three engines it follows the first 256, by one turn watch for each 128.
- An agent it did not know is looked at if one `agents_list` says it is idle. At work, its old count is cleared; an
  Antigravity's stays until a look 2 s later.
- **A look.** Claude Code: `claudeCommandsIn` over one table for all that are due (Windows: `inspect`). Codex, Antigravity:
  `inspect`, all of a pass over one line.
- **An answer** with `count` over 0 is published, with its `waits`, and the next look is due in a minute. `count` 0 publishes
  `{}` and ends the looks, but for a working Antigravity's (question 2).
- **A turn that starts** clears what is shown of a Claude Code or a Codex. An Antigravity keeps it and is looked at 2 s later,
  then each minute: its start is told 5 s in, when a look may have seen it wait already.
- **No field** with `working` or `needs_input` publishes `{}` now; with anything else, or an error, what is shown stays.
  Either way one more look follows a minute later, and if that has no field either, `{}` and no more looks.
- One timer, set for the next due look; none when none is due.

- [ ] **Step 1: Failing tests,** with fake timers, a fake `Daemon` and a fake `publishFrame`:

```ts
it('looks once, 2 s after the turn ended, and publishes the count')   // three ends in 2 s: one look
it('publishes {} at 0 and looks no more')                             // vi.getTimerCount() toBe(0)
it('looks again each minute in Background, and says when one of two ended')  // { count: 2 }, then { count: 1 }
it('clears at a kill in the engine\'s list, by the next look')
it('clears as a turn starts, and looks no more until its end')
it('drops the answer of a look that a turn started under')            // Review Focus 1
it('clears when the pane has another conversation')                   // Review Focus 2: `running` with another sessionId
it('clears what an earlier run of the service left')                  // Review Focus 3: idle with 0, and working: {} published
it('a look that cannot be read: kept, one more in a minute, then {}')
it('50 idle at the start: never more than 8 at once, 250 ms between starts, each once')
it('50 Claude Code in Background: one process table a minute, no inspect')
it('Claude Code on win32: by inspect')
it('codex and agy: the count and `waits` as inspect gave them')
it('an agent that ended: no look, no timer')
it('looks at a working agy each minute, and at no working claude or codex')   // (Q2)
it('a waiting agy that woke: {} at the next look')                            // (Q2): working, no field
it('follows 130 by two watches; of 260 the first 256, and says so once in the log')
it('starts over when the core is back')                               // reconnected: list, then looks
it('logs a code, never a command, a path or a name')
```

- [ ] **Step 2:** `npx vitest run src/services/background.spec.ts`: FAIL, no module.
- [ ] **Step 3: Implement.** Each agent's record has a number that goes up at a turn's start or end, another conversation and
  its end; a look's answer counts only while that number is the one it started with.
- [ ] **Step 4:** PASS, with 100% of the file's lines and branches (`src/services/` is in the core gate). Commit.

### Task 17: The service runs

**Effort:** high. **Depends on:** T7 (it shares `core/main.ts`), T16.

**Files:** create `cli/src/services/backgroundProcess.ts`, `cli/src/services/backgroundProcess.spec.ts`; modify
`cli/src/serviceProcess.ts`, `cli/src/services/inline.ts`, `cli/src/services/inline.spec.ts`, `cli/src/harnessd/services.ts`,
`cli/src/harnessd/services.spec.ts`, `cli/src/core/main.ts` (one line), `cli/src/services/AGENTS.md`,
`cli/src/architecture.coreSpecs.txt`

**Interfaces:** Produces `runBackgroundService(options): ServiceProcess`, as `runAccountsService` but with no `rows` and no
requests; `edge.services` with `'background'` last; `edge.frameParts.background = { fields: ['background'] }`.

- [ ] **Step 1: Failing tests:** the two lists in `services.spec.ts`; `backgroundProcess.spec.ts`: a published count reaches the
  connection as `frame_part` with the agent's epoch, and `reconnected` is told at the second connection, not at the first.
- [ ] **Step 2:** FAIL. **Step 3: Implement.** `main.ts`, beside the accounts' line:
  `if (!outOfProcess.has('background')) serviceHost.serve('background', inline!.startBackground, frameParts.scope('background', coreApi), [])`.
  Say in the edge host's comment what it holds: a number for each live agent, and one timer while one is in Background.
- [ ] **Step 4:** `npx tsx scripts/gen-core-specs.ts`, then `npx vitest run src/harnessd src/services src/architecture.spec.ts
  src/leanEntry.spec.ts src/testing/coreSpecs.spec.ts` and `npm run typecheck`. Expected: PASS, and
  `git diff --stat` shows no change in `architecture.coreFiles.txt`. Commit.

### Task 18: `harness ps` and `harness show`

**Effort:** high. **Depends on:** nothing (the frame's field is fixed above).

**Files:** `cli/src/agentClient/model.ts`, `cli/src/agentClient/commands.ts`, `docs/cli.md`; create
`cli/src/agentClient/backgroundShown.spec.ts`

**Interfaces:** Produces in `model.ts`:

```ts
/** The frame's count, or null when it has none or it is no whole number from 1 up. */
export function backgroundOf(frame: Frame): Background | null
/** The one place that says the word: idle with a count, or working with one that `waits`. */
export function stateShown(state: State, background: Background | null | undefined): State | 'background'
```

`inspect()` in `commands.ts` also returns `runs: Background | null`, from the reply's `background`; its `background` stays as it is.
The daemon gives that field only where the turn is over, in the same read as the state, so `runs` has `waits: true` whenever the
screen reads `working`. `ps` and `show` take `runs` where the screen was read, and the frame's count only where it was not.
`Row.background` is set only where `stateShown` says `background`, so `working` with a count always means the turn is over.

- [ ] **Step 1: Failing tests:**

```ts
it.each([['idle', { count: 1 }, 'background'], ['working', { count: 1, waits: true }, 'background'],
  ['working', { count: 1 }, 'working'], ['needs-input', { count: 1 }, 'needs-input'], ['idle', null, 'idle']])(…)
it.each([0, -1, 1.5, '2', null, undefined, {}])('a count of %s is none')   // Review Focus 5
it('ps says background, and its JSON idle with the count')                 // harnesses[0] toMatchObject({ state: 'idle', background: { count: 1 } })
it('ps says background for a waiting agy, and its JSON working with the count')
it('and for one whose turn is closed: inspect says working and { count: 1 }')   // question 1
it('ps goes by the screen it read, not by an older count in the frame')    // frame { count: 1 }, inspect idle with 0: idle
it('a row whose screen was not read goes by its frame')                    // past INSPECT_MAX, and a read that failed
it('working, with a count and no waits, in the frame alone: working, and no count in its JSON')
it('ps says it for a harness of another machine')                          // --machine and --machines
it('show says background and "1 background command running"; its next step is as today')  // codex: `close`, not `wait`
it('show --json keeps backgroundCommands as today')                        // null for codex, 2 for claude
it('a daemon without the field: every line as today')
```

- [ ] **Step 2:** FAIL. **Step 3: Implement:** `Row.background`, set in `rowsOf` and again in `inspectRows`; the word in
  `formatRows` and in `show`'s first line. `showNext` keeps today's number.
- [ ] **Step 4:** `docs/cli.md`: the field in `ps` and `show`; `working` with a count means the turn is over and only commands
  run; `wait` still returns for a Codex with commands running.
- [ ] **Step 5:** `npx vitest run src/agentClient src/mcp`: PASS. Commit.

### Task 19: The switch names Codex's commands (question 4)

**Effort:** high. **Depends on:** nothing.

**Files:** `cli/src/accounts/coreDoor.ts`, `cli/src/accounts/coreDoor.spec.ts`, `cli/src/services/accounts.ts` (`asks`' `commands`),
`cli/src/services/accounts.spec.ts`

**Interfaces:** `Look.commands` is `background.count` where the daemon gives it, else `backgroundCommands`, else 0.

- [ ] **Step 1: Failing tests:**

```ts
// coreDoor.spec.ts, beside the three rows there now
['idle, a Codex\'s', { activity: 'idle', backgroundCommands: null, background: { count: 2 } }, { state: 'idle', dialog: null, commands: 2 }]
// accounts.spec.ts
it('the choice of a Codex at its limit names its commands')   // state toMatchObject({ show: 'choice', commands: 2 })
it('a Codex picked by name with two running is held, and goes once two may end')  // REFUSED commands 2; mayEnd 2: moved
it('--now on an idle Codex ends those that run')              // not refused
```

- [ ] **Step 2:** FAIL. **Step 3: Implement** in `lookOn`. `asks`' `commands` falls back to `(await door.look(row)).commands`
  where the process table can't tell, or `--now` would refuse what it was told to stop.
- [ ] **Step 4:** `npx vitest run src/accounts src/services/accounts*.spec.ts`: PASS. Commit. A Codex at work still says
  "stops its commands", with no number: its screen shows the count only after the turn.

### Task 20: Desktop, the one function

**Effort:** high. **Depends on:** nothing.

**Files:** `desktop/lib/core/models.dart`, `desktop/lib/state/app_state.dart` (`agentsEqual`),
`desktop/lib/state/harness_activity.dart`, `desktop/lib/widgets/harness_activity_mark.dart` (`showIdle`),
`desktop/test/harness_activity_test.dart`

**Interfaces:** Produces `class AgentBackground { final int count; final bool waits; static AgentBackground? fromJson(Object?) }`,
`Agent.background` (null when absent), and `HarnessActivity.background('', 'Background')` between `unknown` and `idle`.

- [ ] **Step 1: Failing tests:**

```dart
test('a count makes an idle agent Background, and an old one Idle again once it goes')
test('working with a count is Working, and Background only with waits')
test('Finished until read, then Background')
test('needs you, failed, starting, stopped, offline and status unavailable come before Background')
test('a tab: Working, then Background, then Idle')          // tabActivity over three panes
test('a count that is no count is none')                    // 0, -1, '2', [], {}: Review Focus 5
test('agentsEqual sees a changed count and a changed waits')
test('Background has Idle\'s colour and no mark')            // activityColor equal; nativeActivityPayload mark '' and label 'Background'
```

- [ ] **Step 2:** `flutter test test/harness_activity_test.dart`: FAIL. **Step 3: Implement** in `harnessActivity` only:
  `working` returns Working unless `waits`; Background goes after `unknown`, before `idle`. `showIdle`'s `○` is Background's too.
- [ ] **Step 4:** The same and `flutter analyze`: PASS. Commit.

### Task 21: Desktop, where it shows

**Effort:** high. **Depends on:** T20.

**Files:** `desktop/lib/widgets/session_activity_label.dart`, `desktop/lib/widgets/swarm_switcher.dart`,
`desktop/lib/widgets/workspace_welcome.dart`, `desktop/lib/widgets/swarm_search_preview.dart`,
`desktop/lib/agent_messages/tab_people.dart`, `desktop/lib/agent_messages/shared_tab_people.dart`,
`desktop/lib/agent_messages/tab_activity_sidebar.dart`, `desktop/test/elements_gallery_test.dart`,
`desktop/test/goldens/elements/pane-list-{light,dark}.png`; create `desktop/test/background_activity_test.dart`

**Interfaces:** `SessionActivityLabel` gains `required double rowWidth`: the row's own width, from its list's constraints.

- [ ] **Step 1: Failing tests,** clicking through as a person does, with one agent whose frame gets `background: {'count': 1}`:

```dart
testWidgets('Cmd-P, New Tab and the start page say Background · 4m where the agent was Idle')
testWidgets('the List column says Background · 4m · <computer>, and Idle once the count goes')
testWidgets('the preview says Background; picking the row opens the agent, whose header has no mark')
testWidgets('the tooltip and the screen reader say Background')
testWidgets('at the narrowest list and the largest text the name keeps half the row, and the word is whole or not there')
testWidgets('an agent on another computer reads the same')
testWidgets('no sound and no notice as the count comes and goes')
testWidgets('the tab people and Tab Activity say background for an agent of your own, and today\'s word for another account\'s')
```

- [ ] **Step 2:** `flutter test test/background_activity_test.dart`: FAIL.
- [ ] **Step 3: Implement.** The label draws `Background · 4m`, right-aligned as the age is, where a `TextPainter` with the
  list's style and text scale measures at most half of `rowWidth`; else the age alone. Its `showMark` leaves Background out, as
  it does Idle. The preview takes its state from `harnessActivity` instead of deciding by itself. `HarnessSession.status`
  (`desktop/lib/state/harness_sessions.dart`), the word in Cmd-P's and the resource preview, does the same. A task's step
  (`shared_tab_tasks.dart`) stays: it is about the task. `ActivityMark.showIdle` has no caller, so it learns nothing new. `pane_list.dart` needs no
  change: it reads the label.
- [ ] **Step 4:** Add a Background row to the gallery's `pane-list` section and record its two images on a Mac.
- [ ] **Step 5:** `flutter test`, `flutter analyze`, `dart format --set-exit-if-changed` on the changed files: PASS. Commit.

### Task 22: The phone

**Effort:** high. **Depends on:** nothing.

**Files:** `mobile/lib/core/models.dart`, `mobile/lib/state/app_state.dart` (`agentEqual`), `mobile/lib/phone/phone_status.dart`,
`mobile/lib/phone/agent_index.dart`, `mobile/lib/phone/phone_search_results.dart`, `mobile/lib/phone/find_row.dart`; create
`mobile/test/phone_background_test.dart`

**What is there:** the phone knows a turn from `turn_started`, `turn_heartbeat` and `turn_ended` alone, never from
`agent_activity` or the frame's `activity`. They fill `processingAgentIds`, which `agentIsProcessing` (`app_state.dart`), the
list's `isWorking`, the chat, the mic and the Stop read. A waiting Antigravity goes on beating, so it is in there. None of
these changes, and no chat file is touched (#6134 works there).

**Interfaces:** Produces `AgentBackground` and `Agent.background` as Desktop's, and in `phone_status.dart` the one function
`PhoneActivity phoneActivityOf(MachineState machine, Agent agent)` with `enum PhoneActivity { working, background, idle }`,
from `processingAgentIds` and `agent.background`.

- [ ] **Step 1: Failing tests:** the rule's rows of T20 (working, `waits`, a count that is none); then, tapping through Find:
  the row says `background · 4m` in the faint colour, `done · 4m` until it is read, `asking` over both, and no word once the
  count goes; the summary says `Background`; on a 320-point phone and at the largest text the name keeps half the line and
  the word is whole or not there; an agent of another computer reads the same.
  For a waiting Antigravity, `agentIsProcessing` and `isWorking` stay true while the row says `background`.
- [ ] **Step 2:** `flutter test test/phone_background_test.dart`: FAIL.
- [ ] **Step 3: Implement:** `_stateOf` and `phoneAgentSummary` read `phoneActivityOf`. `agentIsProcessing` and `isWorking`
  stay as they are, for the order of the list, the chat, the mic and the Stop. `FindRow` leaves a state out, keeping its age,
  only for a new `stateYields: true`, which Background alone sets.
- [ ] **Step 4:** `flutter test`, `flutter analyze`, format check: PASS. Commit.

### Task 23: End to end

**Effort:** high. **Depends on:** T17, T18.

**Files:** create `cli/e2e/background.e2e.ts`; modify `cli/e2e/harness/fakeEngine.mjs`

**Interfaces:** The stand-in Codex learns `!background <command>`: it runs the command as its own child, ends the turn, and
draws `  1 background terminal running · /ps to view` over the box's rule until the command ends.

- [ ] **Step 1: Failing tests,** on the real daemon, for Claude Code and Codex. Each waits on `agent_synced`,
  90 s at most, never on a sleep:

```ts
it('its turn ends with one running: the frame says { count: 1 }, ps says background, --json says idle')
it('the command ends: the field goes, ps says idle')                    // the clock shim moves the minute on
it('one of two ends: 2, then 1')
it('a new turn with it still running: working, and no field')
it('the daemon restarts: background again, and idle after it ends')
it('the edge host is killed and comes back: a command that ended meanwhile leaves no count')
it('wait returns for the Codex and still waits for the Claude Code')
```

- [ ] **Step 2:** `npm run test:e2e -- e2e/background.e2e.ts`: before the stand-in's change, the Codex rows FAIL.
- [ ] **Step 3: Implement** the stand-in's command. **Step 4:** the same, and `e2e/backgroundCommands.e2e.ts`: PASS. Commit.

### Task 24: What it costs

**Effort:** high. **Depends on:** T17.

**Files:** create `cli/e2e/backgroundCost.e2e.ts` (runs only with `BACKGROUND_LOOK_COST=1`)

- [ ] **Step 1:** With 50 stand-ins, printed as one JSON line each: CPU of the core and the edge host, pane captures and process
  tables a minute, for (a) all idle, (b) 50 Claude Code in Background, (c) 50 Codex in Background; `inspect` of 50 Codex,
  `LOOKS_AT_ONCE` at a time; and a Close sent just after an `inspect` of the same agent began, against a Close alone, 20 of
  each. No window, dial or app is connected, and (d) is 10 agents in a turn, so question 3's reads would show.
- [ ] **Step 2:** The same file on the base, where (b) and (c) are (a). Expected for (a) and (d): no more captures than
  the base's.
- [ ] **Step 3:** If a number asks for another batch size or gap, change the constant in `services/background.ts` and its test in
  an own commit. Commit the file.

## Dependencies

- T5 → T6 → T7 → T17; T7 → T11, T12
- T14 → T15 → T16 → T17; T5 → T16
- T17 → T23, T24; T18 → T23
- T19 → T13; T20 → T21
- Ready at once: T1, T2, T3, T4, T5, T8, T9, T10, T14, T18, T19, T20, T22. None of these share a file.
- Longest chain (5 tasks): T14 → T15 → T16 → T17 → T23. T5 → T6 → T7 → T17 → T23 is as long.

## Verification

Isolated daemons, stand-in engines, stand-in model servers and the local backend of docs/development.md. Never production, never
a person's account or home.

**End to end:**

| Where | What runs | What a person sees |
|---|---|---|
| A Mac | `npm run test:e2e -- e2e/background.e2e.ts e2e/backgroundCommands.e2e.ts` | All green. PR CI's `linux-e2e` runs the new files on Linux |
| Linux containers | The three real engines (Claude Code 2.1.357, Codex 0.180.0, Antigravity 1.6.3 or newer) on stand-in model servers, under this branch's daemon. For each: nothing left; one command; two, one ending; a kill in its own list; a dev server beside a turn at work; a subagent at work, then one waiting for its command; for Antigravity a timer and a daemon command too. Then a Harness restart with a command running | `harness ps` says each row of the spec's table; after the restart the same; Idle within a minute of the end |
| A Windows computer | This branch's build in a test home, never an installed release's profile. Claude Code and Codex: one command, its end, a restart | The same words; the Claude Code count comes from its footer; no console window opens |
| A Mac, Desktop | This branch's Desktop on an isolated daemon, a second isolated daemon beside it as another computer, both on the local backend (`desktop/scripts/test-terminal-local-e2e.sh` sets one up) | `Background · 4m` in Cmd-P, New Tab, the List column and the preview, for both computers; tooltip; no mark on tab or header. Pictures of the list, a tab and the preview, light and dark |
| iOS Simulator and an Android emulator | This branch's phone app, signed in to the local backend with a test account | `background · 4m` in Find, at the default and the largest text. Pictures, light and dark |
| An older app | Desktop's last release on this daemon, and this Desktop on the last release's daemon | Idle, as today, and nothing else changed |

- **The full CLI suite on the branch, once:** Actions → **CLI end to end** → Run workflow. `ps`, `show`, the switch and the edge
  host are used far beyond the two files here.
- **Numbers:** `inspect`'s cost in a Linux container is known (Task 16). Still to measure: `BACKGROUND_LOOK_COST=1` on a real
  Mac, base and branch, on a quiet computer; the same by hand on Windows, as that file needs tmux; and on both how long a
  person's Close waits behind an `inspect` of the same agent.
- **When:** the end-to-end runs, the gates and the numbers are heavy. On the shared Mac they start on the builder's word.
- **For the user:** nothing. No check needs their account, their screen or their dial.

**What PR CI does not run** (docs/validation-and-release.md):
- **CLI coverage gates:** `npm run test:core` (macOS; core files and `src/services/` change) and `npm run test:harnessd`
  (`src/harnessd/services.ts` changes). The other gates' areas don't change.
- **The full CLI end-to-end suite:** the one run above.
- **Desktop tests on macOS:** no macOS-specific code changes, but the gallery's images are recorded there, so run
  `make desktop-test` once on a Mac.
- **None** for serial and PTY specs, Codex hook trust, a guest's harness, the native window checks, the VS Code extension, Harness
  Device, the TUI, the browser checks and OS images: no file of theirs changes.

**Local gates:** `python3 scripts/local-checks.py --list <the changed paths>` prints `cli-core` and `cli-harnessd` for this plan's
paths. List again on the final head, `--run` from a clean tree, and put the receipts in the pull request.

**Core review** on the final head: `lib/backgroundCommands.ts`, `lib/closeAgentService.ts`, `core/agents/close.ts`,
`core/toolWatches.ts`, `backendSocket.ts` and the two lines in `core/main.ts`.

## Known and left out

- The accounts service's turn watches turn the core's question reads on too. They could ask for turns only as well; left as
  they are here.

- Antigravity gets no "Finished" when it starts to wait: its turn isn't over for Harness until the commands end, so it reads
  Background at once and Finished at the real end.
- After a Harness restart the core no longer knows Claude Code's subagents. One still running a foreground command under an
  idle lead is a child in the process table, so that row can read Background where it should read Working (today: Idle).
- Codex narrower than about 40 columns cuts its line before `running`, and reads Idle.
- The dial shows what it shows today.
