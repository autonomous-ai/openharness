# Closing an agent that started harnesses warns first, and the person picks (#5704) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: run this plan with hn-crew phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Before a close stops an agent with live children, on the Desktop, the phone or `harness close`, the person
sees how many harnesses it started and where, and picks Close all, Only <name> or Cancel.

**Architecture:**
- **The counts.** `agent_messages { action: 'children' }` on the parents' computer (A) counts its own live children,
  and lists the other computers its ledger names. With `away: true` it asks each of them `children_live`, bounded.
- **"Only".** `keep_children` writes the parents to `agent-cleanup-kept.json` on A, and on each other computer with
  children (`keep_children { from }`). The close itself is unchanged. Each computer's cleanup reads the file before
  every cascade: a kept starter's live children become `joined`, the person's, and it closes none of them.
- **The clients.** The Desktop (a `DesktopPromptSurface` dialog), the phone (a `showPhoneSheet` sheet) and
  `harness close` (a question on a terminal, else `--with-children` / `--only`) ask `children` before each close that
  stops a parent. Children never close without a warning: an ask that fails still warns, with no count (D7).
- Nothing in `cli/src/core`.

**Tech Stack:** TypeScript and vitest (fake core, fake timers), the CLI e2e harness (`startFleet`, `FakeBackend`, fake
Claude Code), Flutter widget tests (Desktop and phone, fake connections), the Desktop's elements gallery.

**Spec:** `docs/plans/2026-12-18-close-warns-children-design.md` (approved). It builds on #5693
(`docs/plans/2026-12-18-cross-computer-harness-design.md` and its plan), whose code (PR #5706) is on this branch at
`b019fc6dd9`. The branch is rebased onto `main` once #5706 merges.

## Checked against the code

1. **Every close is one stop.** `agent_close`, `agent_delete` (Stop, Pause) and `agent_purge` (Delete) all go through
   `stopAgent` (`core/agents/lifecycle.ts:106-109`). It tells `stopped`, and the cleanup follows that. So "Only" acts in
   the cleanup, whatever the close, and no close request changes.
2. **Restart.** `agent_restart` relaunches in place (`core/agents/restart.ts`) and tells no `stopped`. It closes no
   children today. The phone's restart under another permission mode is `agent_close` then `agent_resume`
   (`mobile/lib/state/app_state.dart:8193`), so it warns. The Desktop has no restart under another mode (D5).
3. **Machine names.** The messages service in its own process cannot call `GET /api/machines` through the core:
   - `MESSAGES_BACKEND_ROUTES` (`core/api.ts:870`) does not list it;
   - `core.account.machines` answers 503 there (`services/processCoreApi.ts:76`);
   - adding either is a core change.

   So it reads its daemon's own local route `GET /api/machines` as this computer's owner's tool (`daemonFetch` with
   `localCredentialHeaders`), as `lib/autonomous-device/addonCommand.ts:21` does. cli/AGENTS.md "Protect the core" 7
   allows that.
4. **Who is the person.** `Asker` (`core/api.ts:615`). A request is the person's own when it comes from one of:
   - `asker.local`;
   - a paired window or phone: `asker.accountOwner === true` (`gateway/gateway.ts:48`);
   - another computer of the account over its own link: `asker.machine`, set only for an own, unshared machine
     (`gateway/gateway.ts:234`). This is the CLI's `--machine`.

   Guests and shared machines carry none of these. Call it `personsOwn(asker)`: `services/projects.ts:23`'s check plus
   the machine link.
5. **The cleanup's process does not know its machine id.** `core.daemon` is `DAEMON_UNKNOWN` there, and #5693's
   `tellOthers` reads the id off ledger lines. So a local stop matches a kept entry by agent id alone. Agent ids are
   `randomUUID()` (`core/agents/create.ts:385`), so one id names one agent across the account.
6. **The phone and `agent_messages`.** It is not in `encryptedDownTypes` (`mobile/lib/e2ee/envelope.dart:18`), and the
   CLI requires it sealed (`messages/wire.ts` `AGENT_MESSAGES_REQUEST_TYPES`). `test/encrypted_down_types_test.dart`'s
   "a machine request the phone sends is sealed" reads only the machine, shell and route lists. Task 12 makes it read
   the Agent Messages list too: that is its red test.
7. **15 s.** Each client call names `15_000` ms. `messages/rpc.ts` `TIMEOUT_MS` (20 s) stays as it is.
8. **One rule for "its children here".** `services/agentCleanup.ts` `startedFrom` (line 254) and `readJoined`
   (line 112) are what the counts need. Task 1 moves both to one module that the cleanup and the messages service share.
   Nothing is copied.
9. **An agent's `harness close`** (MCP's `harness_close` spawns it with pipes, `agentClient/mcp.ts:184`) has `o.caller`
   set. By the depth rule its target started nothing, so it asks nothing and closes as today.
10. **`mobile/AGENTS.md` does not exist on this branch.** The phone tasks follow `mobile/README.md` (offline fixtures
    only, `test/viewer_app_fixture.dart`) and the root AGENTS.md.
11. **Where the Desktop's closes are wired.**
    - Stop Harness: `confirmDeleteAgent`, in `widgets/delete_agent_dialog.dart`. It is reached from `swarm_screen.dart`
      and from `widgets/pane_grid.dart:2839`.
    - Delete: `confirmDeleteHarness`, in `widgets/delete_harness_dialog.dart`.
    - Pause: `widgets/swarm_resource_preview.dart:715`.

    These three are warned inside those widgets. `swarm_screen.dart` changes only at `_reviewSessionClose` (tab and pane
    close) and at Change agent, whose one caller is the picker (`swarm_screen.dart:6571`; D5).
12. **Local gates.** `python3 scripts/local-checks.py --list` over the planned paths names `cli-core` alone.
    `desktop-macos` covers only macOS-specific Desktop paths, and this plan has none.

## Spec readings (where the plan decides)

- **R1.** A kept starter's stop is still told (`starter_stopped`, unchanged). The receiving computer keeps by its own
  entry, and one that refused `keep_children` closes as before (D1; the spec now says so).
- **R2.** `children_live` and the computer-to-computer `keep_children` take a list of parents,
  `from: { machineId, agentIds }`. That way a tab of 128 parents is one request per computer, inside 16 computers × 4 s.
- **R3.** The person's `keep_children` has the same bounds as `children`: 16 computers, 4 s each, 12 s in all. So it
  answers inside the clients' 15 s.
- **R4.** There are two answers, both `{ here, away, notAsked }`:
  - `children { agentIds }`: no other computer is asked, and each `away` count is `null`;
  - `children { agentIds, away: true }`: each other computer is asked.
- **R5.** A kept entry is used once. The cleanup forgets it when its starter's stop has kept that starter's children.
- **R6.** Close all's `keep_children { keep: false }` (D2) that fails does not stop the close: it is logged by kind and
  the close goes on. Refusing would leave an agent unclosable while its computer's messages service is down, and a keep
  it could not drop only keeps children (it never closes one without a warning, D7). Only a keep left by an earlier
  "Only" whose close did not stop the agent, within 24 h, is affected. Open for the leader to confirm.
- **R7.** How a client reads the `children` ask (D7), one rule on all three:
  - a readable answer: counted;
  - `UNKNOWN_ACTION` from the parents' computer: an older CLI, close as today (logged by kind on the apps);
  - anything else (`MESSAGES_UNAVAILABLE`, `OWNER_REQUIRED`, no answer in 15 s, a throw, an unreadable answer):
    unchecked, the warning with no count.

  Several parents on several computers: an `UNKNOWN_ACTION` computer's parents count as none; any unchecked computer
  makes the whole warning unchecked (no count at all). A failed second answer (`away: true`) turns each computer still
  counting into a "did not answer" line.

## Global Constraints

- **The core.** Nothing in `cli/src/core`, and no line of `cli/src/architecture.coreFiles.txt` changes.
- **Bounds:**
  - per request: 128 parents, 128 ledger lines, 16 other computers, 64 ids each;
  - a computer with more than 64 counts as `64+` (`more: true`);
  - 4 s a computer, 12 s in all; past that, the computers left are `notAsked`;
  - the machine list is read once a request, within 3 s, and only when another computer is named;
  - clients wait 15 s for an answer.
- **The kept file** `agent-cleanup-kept.json`:
  - entries `{ machineId, agentId, keptAt }`, at most 128;
  - each kept 24 h by this computer's clock, the oldest dropped first;
  - written atomically, owner-only (`secureState`'s `cache` class), under one lock, because it has two writers;
  - ids and times only.
- **What is counted.** Never a harness the person typed into (`joined`), never one the person started. Only live
  harnesses.
- **Who may ask.** `children` and the person's `keep_children` are `personsOwn(asker)`, refused `OWNER_REQUIRED`
  otherwise. `children_live` and `keep_children { from }` are remote only (`REMOTE_ONLY` from a pane here). They pass
  `fromAsker(from.machineId)`, and `from.machineId` is never the receiving computer. All are answered with Agent
  Messages off.
- **Logs**, by kind and count only, no names and no ids (D3):
  - `[messages] children: 3 here, 1 away, 0 not asked`, once per final answer;
  - `[messages] keep_children: only, 2 here, 1 not kept` (or `all`, for D2's `keep: false`), once per person's
    request;
  - `[agent-cleanup] kept 3 as the person's`;
  - the apps, once per warning: `appLog.info('close', 'children: all' | 'children: only' | 'children: cancel')`;
  - the apps, once per failed ask: `appLog.warn('close', 'children ask: <kind>')`, kind one of `old` (`UNKNOWN_ACTION`),
    `unavailable` (`MESSAGES_UNAVAILABLE`), `timeout`, `error`;
  - the CLI keeps no log: the person sees its outcome. Its Close all and Only reach the messages service's line.
- **Clients** (D7, R7). Children never close without a warning:
  - an `UNKNOWN_ACTION` answer from the parents' computer: no warning, the close goes as today;
  - any other failed ask: the warning with no count (`Could not check what it started.`), the same three choices;
  - Only whose keep fails on the parents' computer: nothing is closed, and the person is told.
- **Copy.** Buttons are 1-2 words. "here" is said only for the computer the person is at; the phone names every
  computer. All words below are decided (D4, D7).

  | Where | Words |
  |---|---|
  | Title | `Close <name>?`; several parents: `Close <n> harnesses?` |
  | Count line | `It started 3 harnesses: 2 here, 1 on Mac Studio.`; one part: `It started 2 harnesses here.`; past 64: `64+ on Mac Studio` |
  | While counting | `It started 2 harnesses here. Counting on Mac Studio…` (none here: `Counting on Mac Studio…`) |
  | All closed since | `Its harnesses have closed.` |
  | Ask failed (D7) | `Could not check what it started.` |
  | Not answered | `Mac Studio did not answer: its harnesses close when it is back, unless you keep them there.` |
  | Not kept, said after the close | `Mac Studio did not keep them: they close with Builder08.` |
  | Keep failed on the parent's computer | `Could not keep its harnesses. Nothing was closed.` |
  | Buttons | `Close all` (danger, primary, Return), `Only <name>` (several: `Only these`), `Cancel` (Escape) |
  | CLI question | `Close all, only <name>, or cancel? [a/o/c] `; anything but `a` or `o`: `Nothing was closed.` |
  | CLI refusal, counted (`CHILDREN_LIVE`) | `<count line, the name for "It"> Add --with-children to close them too, or --only to keep them.` |
  | CLI refusal, ask failed (`CHILDREN_UNCHECKED`) | `Could not check what <name> started. Add --with-children to close them too, or --only to keep them.` |
- **Repo rules:**
  - docs in English;
  - names per `docs/naming-system.md`; comments say why;
  - state modules listed in `lib/stateWrites.guard.spec.ts`;
  - services at 100% coverage (`npm run test:core`);
  - the design doc and its gallery change in this PR;
  - the PR says `swarm_screen.dart` changed only where the tab and pane close and Change agent are wired;
  - the PR says a parent's computer whose CLI is too old for the ask (`UNKNOWN_ACTION`) closes as today, logged by kind.
- **Platforms:** the CLI on macOS, Linux and Windows (the new local `/api/machines` read goes through `daemonFetch`,
  which takes the pipe on Windows); the Desktop on macOS, Windows and Linux; the phone on iOS and Android.

## Terms the tasks share

- **A**: the computer the parents run on. **B**: another of the account's computers with children of them.
- **Parent**: an agent being closed. **Child**: a live harness a parent started.
- **Latest line**: a child's latest ledger line (`Ledger.latestLines`). It names the child's starter.
- **Kept entry**: a starter in `agent-cleanup-kept.json`.

## Review Focus

1. **A tab with harnesses on two computers.** One warning shows the total. Each computer is asked once, and "here" is
   only the Desktop's own computer (Task 11, "a tab on two computers").
2. **A parent's computer that cannot be asked.** An older CLI answers `UNKNOWN_ACTION`: no warning, the close goes as
   today, one log line by kind. Its messages service is down, or it does not answer in 15 s: the warning still opens,
   with `Could not check what it started.` and no count (Tasks 6, 8, 9, 11, 12, 13: "an older computer", "the ask
   failed").
3. **A slow other computer.** One that answers after 4 s, or a budget that runs out, is named "did not answer". The rest
   are counted, and the answer still lands inside 15 s (Task 3, fake timers).
4. **No machine list.** Signed out, the backend away, or a list slower than 3 s: each computer is named by its id's
   start, and the counts still come (Task 3, "the names").
5. **"Only" on a Stop after task that ends more than 24 h later.** The entry has lapsed, so the children close as with
   Close all. Within 24 h they are kept (Task 5, "an entry past 24 hours").

---

## Tasks

| Task | What | Effort | Depends on | Shares files with |
|---|---|---|---|---|
| 1 | Its children here, and the joined ones (`lib/startedChildren.ts`) | high | none | 5 |
| 2 | The kept file (`lib/keptStarters.ts`) | xhigh | none | none |
| 3 | Messages: `children` and `children_live` | xhigh | 1 | 4 |
| 4 | Messages: `keep_children` | xhigh | 2, 3 | 3 |
| 5 | The cleanup keeps what the person kept | xhigh | 1, 2 | 1 |
| 6 | `harness close` asks first | high | 3 | none |
| 7 | End to end: Only and Close all across two computers | high | 4, 5, 6 | none |
| 8 | Desktop: the counts and the keep in `AppNotifier` | high | none | none |
| 9 | Desktop: the warning, the design doc, the gallery | high | 8 | none |
| 10 | Desktop: Stop Harness, Delete and Pause warn first | high | 9 | none |
| 11 | Desktop: tab and pane close, and Change agent, warn first | high | 9 | none |
| 12 | Phone: the envelope, the counts and the keep | high | none | none |
| 13 | Phone: the sheet; Stop and Delete warn first | high | 12 | none |
| 14 | Phone: Stop after task, Change agent and the restart warn first | high | 13 | none |
| 15 | The docs | medium | 4, 5, 6 | none |

### Task 1: Its children here, and the joined ones (`lib/startedChildren.ts`)

**Effort:** high. **Depends on:** none. **Shares files with Task 5.**

**Files:**
- Create: `cli/src/lib/startedChildren.ts`, `cli/src/lib/startedChildren.spec.ts`
- Modify: `cli/src/services/agentCleanup.ts`. `joinedPath`, `readJoined` and `startedFrom` move out, and the cleanup
  imports them.
- Modify: `cli/src/services/agentCleanup.spec.ts`. Its `joinedPath` import comes from the lib.

**Interfaces (produces):**
```ts
/** Where the harnesses the person typed into are kept; the cleanup writes it. */
export const joinedPath = (dataDir: string): string => join(dataDir, 'agent-cleanup.json')
/** Each joined harness with when; null when the file cannot be read now (as agentCleanup.ts reads it today). */
export function readJoined(file: string): Map<string, number> | null
/** Each child's latest line by its agent id, from one `latestLines()`. */
export function latestByChild(ledger: Ledger): Map<string, Started>
/** Whether [s] is a harness one of [parents] started on this computer: agent-started, by its row's starter, else by its
 *  latest line naming a starter on the child's own computer (`harness new --tab`, #5656). */
export function startedByOneOf(s: Pick<RegisteredSession, 'agentId' | 'startedBy' | 'parentAgentId'>,
  parents: ReadonlySet<string>, latest: ReadonlyMap<string, Started>): boolean
```
In the cleanup, `closeOrphans` builds `latestByChild` once per try, in place of `findLast` per harness.

- [ ] **Step 1: Failing tests** (`startedChildren.spec.ts`):
  - `it('a harness its row names, or whose latest line names, one of the parents here')`;
  - `it('never one the person started, one whose latest line names another starter, or a starter on another computer')`;
  - `it('reads the joined harnesses: none when absent, null when unreadable')`. The unreadable case uses mode `000`, off
    Windows, not root.
- [ ] **Step 2: Run** `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/lib/startedChildren.spec.ts`. It fails: the
  module does not exist. Commit `Red: one rule for the harnesses a parent started here (#5704)`.
- [ ] **Step 3: Implement.** Move the code and import it back into the cleanup.
- [ ] **Step 4: Run** it with `src/services/agentCleanup.spec.ts src/services/agentCleanupProcess.spec.ts`. All pass,
  and no cleanup test changed except its import.
- [ ] **Step 5: Commit:** `The harnesses a parent started here, and the person's, read by one rule (#5704)`.

### Task 2: The kept file (`lib/keptStarters.ts`)

**Effort:** xhigh (a new state file, two writers). **Depends on:** none.

**Files:**
- Create: `cli/src/lib/keptStarters.ts`, `cli/src/lib/keptStarters.spec.ts`
- Modify: `cli/src/lib/stateWrites.guard.spec.ts` (add `'lib/keptStarters.ts'`)

**Interfaces (produces):**
```ts
export interface KeptStarter { machineId: string; agentId: string }
export const KEPT_STARTERS_MAX = 128
export const KEPT_STARTER_MS = 24 * 60 * 60_000
export const keptStartersPath = (dataDir: string): string => join(dataDir, 'agent-cleanup-kept.json')
/** The starters kept within 24 h of [now]; [] when absent; null when it cannot be read now. */
export function readKeptStarters(dataDir: string, now: number): KeptStarter[] | null
/** Keeps each of [starters] at [now] (one entry a starter, the later time winning), drops those past 24 h, keeps the
 *  128 kept last. Throws when the file cannot be read (never written over), the lock is held past 250 ms, or the write
 *  fails. */
export function keepStarters(dataDir: string, starters: readonly KeptStarter[], now: number): void
/** Drops [starters]' entries. Throws as keepStarters does. */
export function forgetKeptStarters(dataDir: string, starters: readonly KeptStarter[], now: number): void
```
- The body is `{"version":1,"kept":[{"machineId","agentId","keptAt"}]}`. Ids are held to `STARTER_ID`
  (`lib/starterStops.ts`), and an entry that is not one is left out.
- Reads use `readState(file, 'cache', jsonObject)`; writes use `atomicWriteFile(…, 'cache')`.
- Both writers run under `withFileLockSync(`${file}.lock`, …, { waitMs: 250 })`, as in `lib/starterStops.ts`.

- [ ] **Step 1: Failing tests** (temporary data folder):
  - `it('keeps a starter once, the later time winning')`;
  - `it('drops an entry after 24 hours, and the oldest past 128')`;
  - `it('forgets the entries named, and leaves the rest')`;
  - `it('writes the file whole and owner-only')`: the mode is `0o600` off Windows, and one temporary file is renamed over
    it;
  - `it('leaves out what is not a kept starter')`: `'../x'`, 129 characters, a `keptAt` of `'5'`, `NaN` or `-1`;
  - `it('reads a file it cannot parse as none, and never writes over one it cannot read')`;
  - `it('gives up on a lock held past a quarter of a second')`.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 npx vitest run src/lib/keptStarters.spec.ts`. It fails: no module.
  Commit `Red: the starters whose harnesses the person keeps (#5704)`.
- [ ] **Step 3: Implement**, and add the module to `STATE_MODULES`.
- [ ] **Step 4: Run** it with `src/lib/stateWrites.guard.spec.ts`. Both pass.
- [ ] **Step 5: Commit:** `A computer keeps which starters' harnesses the person kept, 128 for 24 hours (#5704)`.

### Task 3: Messages: `children` and `children_live`

**Effort:** xhigh (what another computer may ask). **Depends on:** Task 1. **Shares files with Task 4.**

**Files:**
- Create: `cli/src/messages/childrenWire.ts`, `cli/src/messages/childrenWire.spec.ts` (the wire, read by the CLI too)
- Create: `cli/src/messages/closeChildren.ts`, `cli/src/messages/closeChildren.spec.ts`
- Modify: `cli/src/messages/service.ts`:
  - the two cases;
  - `children_live` in the remote-only list;
  - a header line for each;
  - the `machines` option.
- Modify: `cli/src/messages/service.spec.ts` (the wiring)

**Interfaces:**
- Consumes: Task 1's `readJoined`, `joinedPath`, `latestByChild`, `startedByOneOf`; `Ledger.latestLines`; `STARTER_ID`;
  `idStart` (`messages/accountNames.ts`).
- Produces, `childrenWire.ts`:
  ```ts
  export const CHILDREN_PARENTS_MAX = 128, CHILDREN_LINES_MAX = 128, CHILDREN_COMPUTERS_MAX = 16, CHILDREN_IDS_MAX = 64
  export const CHILDREN_ASK_MS = 4_000, CHILDREN_BUDGET_MS = 12_000, CHILDREN_WAIT_MS = 15_000, MACHINES_WAIT_MS = 3_000
  export interface Computer { machineId: string; name: string }
  export interface Counted extends Computer { count: number | null; more?: true }
  export interface ChildrenAnswer { here: number; away: Counted[]; notAsked: Computer[] }
  export interface KeepAnswer { notKept: Computer[] }
  /** The answer as the wire carries it; null for anything else. */
  export function childrenAnswerOf(value: Record<string, unknown>): ChildrenAnswer | null
  export function keepAnswerOf(value: Record<string, unknown>): KeepAnswer | null
  /** Whether a close warns: a child here, or any computer named. */
  export function hasChildren(answer: ChildrenAnswer): boolean
  /** The count line, Global Constraints' copy. [parents] is the computer the parents run on; [self] is the computer the
   *  person is at, or null for none. */
  export function childrenLine(answer: ChildrenAnswer, parents: Computer, self: string | null): string
  export function notAnsweredLine(computer: Computer): string
  /** D7: the warning's line when the ask failed. */
  export const UNCHECKED_LINE = 'Could not check what it started.'
  ```
- Produces, `closeChildren.ts`:
  ```ts
  export interface CloseChildrenDeps {
    self(): string; dataDir: string; ledger: Ledger; live(): readonly AgentView[]; now(): number; log(line: string): void
    ask(machineId: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>>
    machines(): Promise<ReadonlyArray<Computer> | null>
    fromAsker(claimed: string, asker: Asker): void
  }
  export function personsOwn(asker: Asker): boolean
  export function createCloseChildren(deps: CloseChildrenDeps): {
    children(payload: Record<string, unknown>, asker: Asker): Promise<Record<string, unknown>>
    childrenLive(payload: Record<string, unknown>, asker: Asker): Record<string, unknown>
  }
  ```
- `MessagesOptions` gains `machines?: () => Promise<Array<{ machineId: string; name: string }> | null>`. A test sets its
  own. The default reads `GET /api/machines` from its own daemon (Checked 3), within `MACHINES_WAIT_MS`. Each row's name
  is `name`, else `hostname`. Any failure gives `null`.
- **`children { agentIds, away? }`:**
  1. If not `personsOwn`, refuse `OWNER_REQUIRED`. If `agentIds` is not an array, refuse `INVALID_RECORD`. Take the
     first 128 that pass `STARTER_ID`.
  2. `here`: the live agents, less joined, with `startedByOneOf(s, parents, latestByChild)`.
  3. Read the lines: `latestLines()` with `by.machineId === self`, `by.agentId` a parent, and
     `child.machineId !== self`. Take the newest 128. Group them by child computer, newest first. The first 16 go to
     `away` with `count: null`, and the rest to `notAsked`.
  4. Names: only when a computer is named, one `machines()` within 3 s. Each name comes from the list, else
     `idStart(machineId)`.
  5. With `away: true`, ask each `away` computer in turn while 12 s are left. Each ask is
     `children_live { from: { machineId: self, agentIds: <its parents> }, agentIds: <its newest 64 children> }`, within
     `min(4 s, what is left)`.
     - An answer with a `live` array gives `count`: how many of the asked ids it names. It gets `more: true` when the
       computer had more than 64.
     - Anything else, or no answer, moves the computer to `notAsked`.
  6. A final answer (step 5 done, or no computer named) logs `[messages] children: …`. The `away` figure is the sum of
     the counts.
- **`children_live { from: { machineId, agentIds }, agentIds }`:** remote only, and `fromAsker(from.machineId)`.
  `from.machineId === self` is `INVALID_RECORD`. It reads 128 parents and 64 ids. It answers `{ live: string[] }`: the
  asked ids whose child is live here and agent-started, with no `parentAgentId`, not joined, and whose latest line's
  `by` is `from.machineId` and one of `from.agentIds`.

- [ ] **Step 1: Failing tests.**
  - `childrenWire.spec.ts`:
    - `it('reads an answer, and nothing else')`;
    - `it('says the counts, here only for the computer the person is at')`. With
      `{ here: 2, away: [{ machineId: 'm2', name: 'Mac Studio', count: 1 }], notAsked: [] }` and parents on `m1`:
      - `self 'm1'` gives `'It started 3 harnesses: 2 here, 1 on Mac Studio.'`;
      - `self null` gives `'It started 3 harnesses: 2 on MacBook, 1 on Mac Studio.'`.
    - `it('says what is still counted, 64+, and that all have closed')`.
    - `it('says the counts could not be checked')`: `UNCHECKED_LINE` is `'Could not check what it started.'`.
  - `closeChildren.spec.ts`. A fake ledger: this computer is `m1`, the parent `lead`, with `kidHere` (its row names
    `lead`), `tabKid` (no row starter, its line by `m1/lead`), `typedKid` (joined) and lines for `m2/k1`, `m2/k2`,
    `m3/k3`.
    - `it('counts the live children here less those the person joined, and names each other computer, uncounted')`. The
      answer is `{ here: 2, away: [{ m2, 'Mac Studio', count: null }, { m3, …, count: null }], notAsked: [] }`, and
      nothing is asked.
    - `it('asks each other computer once, one at a time, and counts what it says live')`. `m2` answers
      `{ live: ['k1', 'x'] }` and `m3` answers `{ live: [] }`. The counts are 1 and 0, and one log line reads
      `[messages] children: 2 here, 1 away, 0 not asked`.
    - `it('names a computer that does not answer in 4 s, refuses, or comes after 12 s, as not asked')`, with fake
      timers. This is Review Focus 3.
    - `it('names each computer by the account\'s list, else by its id\'s start, within 3 s')`. The list is `null`, or
      never settles. This is Review Focus 4.
    - `it('reads no list when no other computer is named')`.
    - `it('reads 128 parents, 128 lines, 16 computers and 64 ids at most')`. The 17th computer is in `notAsked`, and a
      computer with 65 lines answers `more: true`.
    - `it('refuses one who is not the person')`: a guest, or a relay link that is neither `accountOwner` nor a machine.
    - `it('children_live answers only for the asker\'s starters, live, agent-started and not the person\'s')`.
    - `it('children_live refuses a from that is not the asking computer, or is this one')`.
  - `service.spec.ts`:
    - `it('routes children from a pane here and from another computer, with Agent Messages off')`;
    - `it('refuses children_live from a pane here')` (`REMOTE_ONLY`).
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 npx vitest run src/messages/childrenWire.spec.ts src/messages/closeChildren.spec.ts src/messages/service.spec.ts`.
  The new cases fail (no module, `UNKNOWN_ACTION`). Commit `Red: how many harnesses a parent started, and where (#5704)`.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run** them with `src/messages/service.sharedTabs.spec.ts`. They pass.
- [ ] **Step 5: Commit:** `Messages: the harnesses a closing agent started, counted here and on each other computer (#5704)`.

### Task 4: Messages: `keep_children`

**Effort:** xhigh. **Depends on:** Tasks 2, 3. **Shares files with Task 3.**

**Files:** Modify `cli/src/messages/closeChildren.ts`, `closeChildren.spec.ts`, `service.ts` (the case and a header
line), `service.spec.ts`.

**Interfaces:**
- Consumes: Task 2's `keepStarters` and `forgetKeptStarters`; Task 3's deps, `Computer`, `KeepAnswer` and the bounds.
- Produces: `keep(payload, asker): Promise<Record<string, unknown>>` on `createCloseChildren`'s result.
- **The person's `keep_children { agentIds, keep? }`** (`personsOwn`):
  1. Take the first 128 parents that pass `STARTER_ID`. `keepStarters(dataDir, parents as { machineId: self, agentId },
     now)`. A throw answers `MESSAGES_UNAVAILABLE`, and nothing is asked.
  2. For each other computer the latest lines name (as Task 3's step 3: 16 at most, one at a time, 4 s each, 12 s in
     all), ask `keep_children { from: { machineId: self, agentIds: <its parents> } }`.
  3. One that answers `{ kept: true }` keeps. Any other answer, a refusal, no answer, or the budget running out puts it
     in `notKept`, by name.
  4. Answer `{ notKept: Computer[] }`, and log `[messages] keep_children: only, <n parents> here, <k computers> not kept`.
- **`keep: false` (D2, sent first by Close all and `--with-children`):** `forgetKeptStarters` here (a throw answers
  `MESSAGES_UNAVAILABLE`, and nothing is asked), then the same asks with `keep: false`. Answers as above, and logs
  `[messages] keep_children: all, <n parents> here, <k computers> not kept`.
- **`keep_children { from: { machineId, agentIds }, keep? }`:** remote only, and `fromAsker(from.machineId)`.
  `from.machineId === self` is `INVALID_RECORD`. It keeps the parents its own latest lines name as starters of children
  here (`by` on `from.machineId`), and forgets them with `keep: false`. It answers `{ kept: true }`, and logs nothing
  (the asking computer logs the choice).

- [ ] **Step 1: Failing tests** (`closeChildren.spec.ts`):
  - `it('keeps the parents here, and asks each computer with their children to keep them')`:
    - `readKeptStarters(dir, NOW)` holds `{ m1, lead }`;
    - `m2` is asked `{ action: 'keep_children', from: { machineId: 'm1', agentIds: ['lead'] } }` within 4 s;
    - the answer is `{ notKept: [] }`;
    - one log line reads `[messages] keep_children: only, 1 here, 0 not kept`.
  - `it('names a computer that does not answer, refuses (UNKNOWN_ACTION) or comes after 12 s as not kept')`, with fake
    timers.
  - `it('asks nothing when no child is on another computer')`.
  - `it('says MESSAGES_UNAVAILABLE and asks no one when the file cannot be written')`.
  - `it('from another computer: keeps only its starters this computer has children of')`.
  - `it('from another computer: refuses it from a pane here, from a computer naming another, or naming this one')`.
  - `it('keep: false forgets them here and on each computer told, and logs all')`.
  - `service.spec.ts`: `it('routes keep_children, with Agent Messages off')`.
- [ ] **Step 2: Run** the two spec files. The new cases fail. Commit `Red: the person keeps a closing agent's harnesses (#5704)`.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run** them. They pass.
- [ ] **Step 5: Commit:** `Messages: Only keeps the closing agent's harnesses here and on each other computer (#5704)`.

### Task 5: The cleanup keeps what the person kept

**Effort:** xhigh. **Depends on:** Tasks 1, 2. **Shares files with Task 1.**

**Files:** Modify `cli/src/services/agentCleanup.ts`, `cli/src/services/agentCleanup.spec.ts`.

**Interfaces:**
- Consumes: Task 2's `readKeptStarters` and `forgetKeptStarters`; Task 1's helpers.
- **Behavior.** The file is read at each try of each cascade. No watch is involved.
  - `closeOrphans` (a stop here): the parent's entry is matched by agent id (Checked 5). When it is there, every child
    the try picks becomes joined: the same code `port.typed` runs, made one helper, then saved. Nothing is closed, the
    entry is forgotten, and the log says `[agent-cleanup] kept ${n} as the person's`.
  - `closeStoppedElsewhere` (a stop told, or found by the start's ask): a candidate whose latest line's `by` is a kept
    entry (`machineId/agentId`) becomes joined and is not closed. The rest close as today. The used entries are
    forgotten, and the same log line is written.
  - `tellOthers` is unchanged (R1). A kept starter's stop is still told.
  - The file cannot be read (`null`): that try closes nothing, and the next try reads again. Past `CASCADE_TRIES`,
    `[agent-cleanup] could not read which harnesses the person kept; closed none` is logged, and nothing is closed.
  - A forget that throws is logged by kind. The harnesses are joined either way.

- [ ] **Step 1: Failing tests:**
  - `it('keeps a kept starter\'s harnesses here as the person\'s, and closes none (#5704)')`:
    - the file holds `{ m-a, lead }`, and `lead` stops;
    - `closeStarted` is never called;
    - `joinedPath(dir)` holds `kid`;
    - the log has `[agent-cleanup] kept 1 as the person's`;
    - the entry is gone.
  - `it('reads the file at each try: a keep written between tries keeps')`. The first close of `kid` answers
    `IDENTITY_UNAVAILABLE`, `lead` is kept before the second try, and `kid` is then joined, not closed.
  - `it('still tells the other computers a kept starter stopped')`. `ask` gets `starter_stopped` (R1).
  - `it('keeps what a kept starter on another computer started here, when its stop is told')`.
  - `it('keeps them when the start\'s ask finds a kept starter stopped')`.
  - `it('an entry past 24 hours keeps nothing')`. This is Review Focus 5.
  - `it('closes nothing while the file cannot be read, and says so once the tries are spent')`.
  - `it('a kept harness is never closed by the idle rule')`. A look after `IDLE_CLOSE_MS` closes nothing.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 npx vitest run src/services/agentCleanup.spec.ts`. The new cases fail.
  Commit `Red: the cleanup keeps what the person kept (#5704)`.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run** it with `src/services/agentCleanupProcess.spec.ts`. Both pass.
- [ ] **Step 5: Commit:** `Only: a kept agent's harnesses become the person's when it stops, on every computer (#5704)`.

### Task 6: `harness close` asks first

**Effort:** high. **Depends on:** Task 3 (`childrenWire.ts`).

**Files:**
- Modify: `cli/src/agentClient/commands.ts`:
  - `closeCommand`, `CLOSE_USAGE` and `ClientDeps`;
  - `REFUSED_CODES` gains `CHILDREN_LIVE` and `CHILDREN_UNCHECKED`.
- Modify: `cli/src/agentClient/commands.spec.ts`
- Modify: `cli/src/cli.ts`. The `close` case passes `ask: askLine` and
  `terminal: process.stdin.isTTY === true && process.stdout.isTTY === true`.
- Modify: `docs/cli.md`, the `close` paragraph.

**Interfaces:**
- Consumes: `childrenAnswerOf`, `keepAnswerOf`, `hasChildren`, `childrenLine`, `notAnsweredLine`, `UNCHECKED_LINE`
  and `CHILDREN_WAIT_MS` (Task 3).
- `ClientDeps` gains:
  ```ts
  /** One line from the person at a terminal. */
  ask?: (question: string) => Promise<string>
  /** stdin and stdout are both a terminal; false when not given. */
  terminal?: boolean
  ```
- **Flags:** `--with-children` and `--only`. Both together is a `UsageError`.
- **Flow.** It runs after today's checks and before `agent_close`. Only the person's close of a running target goes
  through it. An agent caller, or a stopped target, closes as today and asks nothing (Checked 9).
  1. Ask `children` with `s.record({ port, dataDir, machineId: t.machineId, own: here }, …, CHILDREN_WAIT_MS)`, read
     by R7:
     - `UNKNOWN_ACTION`: close as today, asking nothing more;
     - any other refusal, a throw (a timeout included) or an answer it cannot read: unchecked, go to 3;
     - a readable answer: counted.
  2. Counted and `!hasChildren`: close as today, flags or not.
  3. Counted with children (asked again with `away: true` when a computer is named; a failure there turns each computer
     still counting into a not-answered line), or unchecked. Then:
     - `--with-children`, or `a`: `keep_children { keep: false }` first (D2; its failure does not stop the close, R6),
       then close as today;
     - `--only`, or `o`: `keep_children`. A failure there is `AgentClientError('NOT_KEPT', 'Could not keep its harnesses. Nothing was closed.')`,
       exit 1, and nothing is closed. Otherwise close, then print one stderr line per computer not kept;
     - a terminal with no flag: print the count line and each not-answered line, or `UNCHECKED_LINE` when unchecked,
       then `ask('Close all, only <name>, or cancel? [a/o/c] ')`. Any answer but `a` or `o` prints `Nothing was closed.`
       and exits 0;
     - no terminal and no flag: `AgentClientError('CHILDREN_LIVE', <copy>)`, or when unchecked
       `AgentClientError('CHILDREN_UNCHECKED', <copy>)`, exit 5.

- [ ] **Step 1: Failing tests** (`commands.spec.ts`, `describe('harness close: a harness that started harnesses (#5704)')`).
  The fake `record` answers `children` and `keep_children`.
  - `it('closes as before when it started none, and asks nothing more')`.
  - `it('on a terminal: a closes all, o keeps them first, anything else closes nothing')`. Three cases. For `o`,
    `keep_children` is sent before `agent_close`.
  - `it('off a terminal: refuses with the counts and both flags, exit 5, and closes nothing')`. The error is
    `'Builder08 started 3 harnesses: 2 here, 1 on Mac Studio. Add --with-children to close them too, or --only to keep them.'`.
  - `it('--with-children drops any keep first, then closes them; --only keeps them first; both is a usage error')`.
    For `--with-children`, `keep_children { keep: false }` is sent before `agent_close`, and a refused one still closes.
  - `it('--only says each computer that did not keep them, and closes nothing when the keep failed here')`.
  - `it('an agent closes as before and asks nothing')`.
  - `it('--machine asks that computer, and says its count on it, not here')`.
  - `it('an older computer (UNKNOWN_ACTION): closes as before and asks nothing')`. This is Review Focus 2.
  - `it('the ask failed: on a terminal, "Could not check what it started." and the question')`. Three cases, each with
    `a` answered: `children` refused `MESSAGES_UNAVAILABLE`, `children` never settling past 15 s (fake timers), and a
    throw. Each prints `Could not check what it started.`, asks `Close all, only Builder08, or cancel? [a/o/c] `, and
    closes only after the answer. This is Review Focus 2.
  - `it('the ask failed, off a terminal: refuses CHILDREN_UNCHECKED, exit 5, and closes nothing; --only and --with-children still close')`.
    The error is
    `'Could not check what Builder08 started. Add --with-children to close them too, or --only to keep them.'`.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 npx vitest run src/agentClient/commands.spec.ts src/agentClient/commands.program.spec.ts`.
  The new cases fail. Commit `Red: harness close asks before closing an agent that started harnesses (#5704)`.
- [ ] **Step 3: Implement** as above, the usage text and `docs/cli.md` with it.
- [ ] **Step 4: Run** them. They pass.
- [ ] **Step 5: Commit:** `harness close: Close all, only it, or cancel, for an agent that started harnesses (#5704)`.

### Task 7: End to end: Only and Close all across two computers

**Effort:** high. **Depends on:** Tasks 4, 5, 6.

**Files:** Create `cli/e2e/closeChildren.e2e.ts`.

**Setup.** As `e2e/closeAcrossComputers.e2e.ts`:
- `startFleet({ mutual: true, … })`;
- `lead(name)` creates an agent on A and gives it one turn by the person;
- `start(lead, name, machine?)` runs `harness new` from the lead's pane;
- the person's `harness close` runs with no `TMUX_PANE` and stdin `'ignore'`, so it has no terminal.

**Cases (one fleet, in order):**
1. `it('off a terminal, refuses to close an agent with harnesses here and on B, naming both')`:
   - `lead1` starts `kidA` here and `kidB` on `machine-b`;
   - `harness close lead1` exits 5, and stderr has `1 here, 1 on machine-b`;
   - all three are still `active`.
2. `it('--only: the agent closes, and its harnesses here and on B keep running as the person\'s')`:
   - `harness close lead1 --only` exits 0, and `lead1` is stopped;
   - A's log and B's log each get `[agent-cleanup] kept 1 as the person's` (60 s);
   - `kidA` and `kidB` are `active`, and are in their computers' `agent-cleanup.json` `joined`.
3. `it('--with-children: the agent closes, and its harness on B closes with it')`:
   - `lead2` starts `kidB2` on B;
   - `harness close lead2 --with-children` exits 0;
   - `kidB2` is stopped on B (60 s).

- [ ] **Step 1: Write the file. See it fail on the branch's base,** on the Mac Studio through the leader.
  `git checkout b019fc6dd9 -- cli/src`, run the file, then `git checkout HEAD -- cli/src`. Case 1 fails (exit 0,
  nothing refused), and case 2 fails (`--only` is not a flag there).
- [ ] **Step 2: Run it on the branch,** on the Mac Studio through the leader:
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run --config vitest.e2e.config.ts e2e/closeChildren.e2e.ts`. It passes.
- [ ] **Step 3: Commit:** `End to end: Only keeps a closing agent's harness on another computer, Close all closes it (#5704)`.

### Task 8: Desktop: the counts and the keep in `AppNotifier`

**Effort:** high. **Depends on:** none (the wire is Task 3's, written from its Interfaces).

**Files:**
- Create: `desktop/lib/state/close_children.dart`, `desktop/test/close_children_state_test.dart`
- Modify: `desktop/lib/state/app_state.dart`

**Interfaces (produces):**
```dart
class ChildrenComputer { final String machineId, name; final int? count; final bool more; }
class ChildrenAnswer {
  final int here; final List<ChildrenComputer> away, notAsked;
  /// D7: the ask failed, so nothing is counted; the warning still opens.
  final bool unchecked;
  const ChildrenAnswer.unchecked();
  bool get any;                                  // unchecked || here > 0 || away or notAsked not empty
  static ChildrenAnswer? fromJson(Map<String, dynamic> json);
}
/// The count line (Global Constraints' copy); `Could not check what it started.` when unchecked. [isHere] says which
/// computer the person is at.
String childrenLine(ChildrenAnswer answer, {required ChildrenComputer parents, required bool Function(String machineId) isHere});
String notAnsweredLine(String computer);
class KeepOutcome { final String? error; final List<String> notKept; }
// AppNotifier:
/// `agent_messages { action: 'children' }` on [machineId], within 15 s, read by R7: null only for `UNKNOWN_ACTION`
/// (close as today); any other failure is `ChildrenAnswer.unchecked()`. Each failure logs `children ask: <kind>`.
Future<ChildrenAnswer?> childrenOf(String machineId, List<String> agentIds, {bool away = false});
/// `keep_children`, within 15 s; [keep] false is D2's, sent first by Close all.
Future<KeepOutcome> keepChildren(String machineId, List<String> agentIds, {bool keep = true});
```
"here" is `stateOf(machineId)?.isLocalMachine == true`.

- [ ] **Step 1: Failing tests** (a `WsConn` fake answering `agent_messages`, as `test/session_close_test.dart`'s):
  - `test('reads the counts and each computer\'s name')`;
  - `test('an older computer (UNKNOWN_ACTION) gives null, logged as children ask: old')`. This is Review Focus 2.
  - `test('MESSAGES_UNAVAILABLE, no answer in 15 s or another error gives an unchecked answer, logged by kind')`. Three
    cases: `unavailable`, `timeout` (fake async), `error`. Each answer's `any` is true. This is Review Focus 2.
  - `test('keepChildren names the computers that did not keep them, and a failure is its error')`;
  - `test('the line: here, on a computer, counting, 64+, all closed, could not check')`, with Global Constraints'
    words.
- [ ] **Step 2: Run** `cd desktop && HARNESS_TEST_WORKERS=4 flutter test --no-pub test/close_children_state_test.dart`.
  It fails: nothing is defined. Commit `Red: the Desktop reads a closing agent's harnesses (#5704)`.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run it: it passes.**
- [ ] **Step 5: Commit:** `Desktop: a closing agent's harnesses, counted on each computer, and kept on Only (#5704)`.

### Task 9: Desktop: the warning, the design doc, the gallery

**Effort:** high. **Depends on:** Task 8.

**Files:**
- Create: `desktop/lib/widgets/close_children_dialog.dart`, `desktop/test/close_children_dialog_test.dart`
- Create: `desktop/test/goldens/elements/close-children-light.png`, `close-children-dark.png`
- Modify: `desktop/test/elements_gallery_test.dart` (a `close-children` section)
- Modify: `desktop/design/desktop-design-system.md`:
  - "Task dialogs" gets the three-button warning;
  - "Elements gallery" gets the section's name;
  - "Phone" gets the sheet (Task 13 builds it).

**Interfaces (produces):**
```dart
enum CloseChildren { none, all, only, cancel }
class CloseChildrenResult { final CloseChildren choice; final List<String> notKept; }
/// Before a close that stops [targets]. Each computer is asked once, together. With no children, or only older
/// computers (null): `none`, no dialog. Otherwise, an unchecked answer included, the dialog opens at once. The other
/// computers' counts fill in as they answer. Only keeps before it returns.
Future<CloseChildrenResult> warnChildren(BuildContext context, AppNotifier app,
    List<(String machineId, Agent agent)> targets, {AppKeymap? keymap});
```
- It is built with `showTerminalPrompt` and `DesktopPromptSurface`. The buttons are Cancel (`TextButton`), Only <name>
  (`TextButton`) and Close all (`FilledButton`, `grid.dangerButtonStyle()`, Return). Escape is Cancel.
- Only runs `keepChildren` for each computer, with the buttons held meanwhile. A failure on a parents' computer shows in
  the footer, and the dialog stays.
- Close all runs `keepChildren(keep: false)` first (D2); its failure is logged and the close goes on (R6). It returns
  `all`.
- Stopped targets are left out. Several targets give one warning with the total; several computers are read by R7 (any
  unchecked one makes the warning unchecked). A failed `away: true` answer turns each computer still counting into a
  not-answered line.
- Each warning logs its choice once: `appLog.info('close', 'children: <all|only|cancel>')`.

- [ ] **Step 1: Failing tests** (`close_children_dialog_test.dart`):
  - `testWidgets('no children, or an older computer: no dialog, none')`;
  - `testWidgets('the title, the count line, and Close all, Only and Cancel')`;
  - `testWidgets('the ask failed: the warning with no count, and the three choices')`.
    `children` answers `MESSAGES_UNAVAILABLE`; the dialog shows `Close Builder08?`, `Could not check what it started.`,
    no digit, and Close all, Only Builder08 and Cancel; Close all returns `all`. This is Review Focus 2.
  - `testWidgets('Counting… for each other computer, then its count; a failed second answer says it did not answer')`;
  - `testWidgets('a computer that did not answer is said in one line')`;
  - `testWidgets('Return is Close all, Escape is Cancel')`;
  - `testWidgets('Close all drops any keep first, and closes even when that fails')`;
  - `testWidgets('Only keeps on each computer before it returns, and says a failure there')`;
  - `testWidgets('each choice is logged once by kind, with no name')`;
  - the gallery: the `close-children` section, its counted state with one computer not answered.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 flutter test --no-pub test/close_children_dialog_test.dart test/elements_gallery_test.dart`.
  It fails. Commit `Red: the Desktop warns before closing an agent that started harnesses (#5704)`.
- [ ] **Step 3: Implement** the dialog and the doc's three paragraphs. Make the images with
  `flutter test --no-pub --update-goldens test/elements_gallery_test.dart`, and look at both.
- [ ] **Step 4: Run them: they pass.**
- [ ] **Step 5: Commit:** `Desktop: Close all, Only or Cancel, for an agent that started harnesses (#5704)`.

### Task 10: Desktop: Stop Harness, Delete and Pause warn first

**Effort:** high. **Depends on:** Task 9.

**Files:**
- Modify: `desktop/lib/widgets/delete_agent_dialog.dart`, `desktop/lib/widgets/delete_harness_dialog.dart`,
  `desktop/lib/widgets/swarm_resource_preview.dart`
- Create: `desktop/test/close_children_actions_test.dart`

**Behavior:**
- `confirmDeleteAgent` and `confirmDeleteHarness` call `warnChildren` before their prompt. `cancel` returns, and
  nothing is sent.
- (D6) For Stop, a choice stands for its confirmation: the prompt opens already stopping. Delete's prompt follows the
  warning, as it erases the conversation.
- Pause (`_toggleHarness`) warns before `pauseAgent`.
- A not-kept line shows where that close shows its own error: the Stop prompt's footer, the Delete prompt's footer, or
  Pause's `_run` answer.

- [ ] **Step 1: Failing tests**, clicking as a person does:
  - `testWidgets('Stop Harness: the warning first; Only keeps before agent_delete; Cancel stops nothing')`;
  - `testWidgets('Delete: the warning, then the Delete prompt; Cancel deletes nothing')`;
  - `testWidgets('Pause: the warning first; Close all pauses it; Cancel leaves it running')`;
  - `testWidgets('Stop Harness when the ask fails: the warning with no count; Cancel stops nothing')`;
  - `testWidgets('a stopped harness\'s Delete asks nothing')`.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 flutter test --no-pub test/close_children_actions_test.dart test/delete_harness_dialog_test.dart test/agent_stop_state_test.dart test/agent_pause_state_test.dart`.
  The new tests fail. Commit `Red: Stop, Delete and Pause warn first (#5704)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them: they pass.**
- [ ] **Step 5: Commit:** `Desktop: Stop Harness, Delete and Pause warn before closing what an agent started (#5704)`.

### Task 11: Desktop: tab and pane close, and Change agent, warn first

**Effort:** high. **Depends on:** Task 9.

**Files:**
- Modify: `desktop/lib/screens/swarm_screen.dart`, only `_reviewSessionClose` and the Change agent branch of the picker
  (D5)
- Create: `desktop/test/close_children_pane_test.dart`

**Behavior:**
- `_reviewSessionClose` calls `warnChildren(targets)` first. `cancel` returns `false`. `all`, `only` and `none` go on to
  today's inspect and stop.
- Change agent calls it for its one harness before `app.changeAgent`.
- A not-kept line goes to `_showPaneActionHint`.

- [ ] **Step 1: Failing tests** (`mount`, `createApp`, and a `WsConn` fake answering `agent_messages` and
  `agent_close`):
  - `testWidgets('closing a pane whose harness started none closes it as before, with no warning')`;
  - `testWidgets('a parent on an older computer (UNKNOWN_ACTION): the pane closes as before, with no warning')`;
  - `testWidgets('the ask fails (no answer in 15 s): the pane still warns, with no count; Cancel keeps it')`. This is
    Review Focus 2.
  - `testWidgets('Close all: the warning, then the close')`;
  - `testWidgets('Only: keep_children before agent_close')`;
  - `testWidgets('Cancel: nothing closed, nothing kept, the pane stays')`;
  - `testWidgets('the other computers fill in: Counting… then 1 on machine-b')`;
  - `testWidgets('a tab on two computers: one warning with the total, each computer asked once')`. This is Review
    Focus 1.
  - `testWidgets('Change agent: the warning first; Cancel leaves it on its agent')`.
- [ ] **Step 2: Run** `HARNESS_TEST_WORKERS=4 flutter test --no-pub test/close_children_pane_test.dart test/session_close_test.dart test/swarm_close_race_test.dart`.
  The new tests fail. Commit `Red: closing a pane or a tab warns first (#5704)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them: they pass.**
- [ ] **Step 5: Commit:** `Desktop: closing a pane or a tab, and Change agent, warn before closing what an agent started (#5704)`.

### Task 12: Phone: the envelope, the counts and the keep

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `mobile/lib/e2ee/envelope.dart` (`agent_messages` in `encryptedDownTypes`, with a comment saying why)
- Modify: `mobile/test/encrypted_down_types_test.dart`. "a machine request the phone sends is sealed" also reads
  `AGENT_MESSAGES_REQUEST_TYPES` (`cli/src/messages/wire.ts`).
- Create: `mobile/lib/state/close_children.dart`, `mobile/test/state/close_children_test.dart`
- Modify: `mobile/lib/state/app_state.dart`

**Interfaces (produces):** the same as Task 8's, in the phone's package: `ChildrenAnswer` (with `unchecked`),
`childrenLine` (no computer is "here": `isHere` is always false), `notAnsweredLine`, `KeepOutcome`,
`AppNotifier.childrenOf` (null only for `UNKNOWN_ACTION`, R7) and `AppNotifier.keepChildren`, each within 15 s.

- [ ] **Step 1: Failing tests:**
  - the parity test, with `childrenOf` sending `'agent_messages'`, fails because the envelope lacks it;
  - `test('reads the counts, and names every computer')`: `'It started 3 harnesses: 2 on MacBook, 1 on Mac Studio.'`;
  - `test('an older computer (UNKNOWN_ACTION) gives null, logged as children ask: old')`;
  - `test('MESSAGES_UNAVAILABLE, no answer in 15 s or another error gives an unchecked answer, logged by kind')`, its
    line `'Could not check what it started.'`;
  - `test('keepChildren names the computers that did not keep them')`.
- [ ] **Step 2: Run** `cd mobile && flutter test -j 4 --no-pub test/encrypted_down_types_test.dart test/state/close_children_test.dart`.
  They fail. Commit `Red: the phone reads a closing agent's harnesses (#5704)`.
- [ ] **Step 3: Implement**, the envelope line with it.
- [ ] **Step 4: Run them: they pass.**
- [ ] **Step 5: Commit:** `Phone: a closing agent's harnesses, counted on each computer, kept on Only (#5704)`.

### Task 13: Phone: the sheet; Stop and Delete warn first

**Effort:** high. **Depends on:** Task 12.

**Files:**
- Create: `mobile/lib/phone/close_children_sheet.dart`, `mobile/test/phone/close_children_sheet_test.dart`
- Modify: `mobile/lib/phone/delete_agent.dart` (`confirmDeleteAgent`, `confirmPurgeAgent` for a running harness)

**Interfaces (produces):**
```dart
enum CloseChildren { none, all, only, cancel }
/// Before a close that stops [agentId]: `none` with no children or an older computer (null), no sheet. Otherwise, an
/// unchecked answer included, a `showPhoneSheet` whose rows read again as the other computers answer (`rows`,
/// `rebuildOn`). Close all (destructive), Only <name>, and its Cancel. Only keeps before it returns; a failure is a
/// snackbar, and the answer is `cancel`.
Future<CloseChildren> warnChildren(BuildContext context, AppNotifier notifier, String machineId, String agentId, String name);
```
- The count line (or `Could not check what it started.`) and the not-answered lines are the captions of the sheet's
  cards. A failed `away: true` answer turns each computer still counting into a not-answered line.
- Close all sends `keepChildren(keep: false)` first (D2); its failure is logged and the close goes on (R6).
- A not-kept line is a snackbar after the close.
- Each sheet logs its choice once: `appLog.info('close', 'children: <all|only|cancel>')`.
- (D6) For Stop, a choice stands for its confirmation. Delete's confirmation follows.

- [ ] **Step 1: Failing tests** (`viewer_app_fixture.dart`, `answers['agent_messages']`):
  - `testWidgets('Stop of a harness that started none, or on an older computer: the Stop confirmation as before')`;
  - `testWidgets('Close all drops any keep, then stops it; Only keeps first, then stops it; Cancel sends nothing')`;
  - `testWidgets('the ask failed: the sheet with no count, and the three choices')`. `children` answers
    `MESSAGES_UNAVAILABLE`; the sheet shows `Could not check what it started.`, no digit, and Close all, Only
    Builder08 and Cancel; Cancel sends no `agent_close`. This is Review Focus 2.
  - `testWidgets('each other computer\'s count fills in')`;
  - `testWidgets('Delete of a running harness with children warns first')`;
  - `testWidgets('each choice is logged once by kind, with no name')`.
- [ ] **Step 2: Run** `flutter test -j 4 --no-pub test/phone/close_children_sheet_test.dart`. It fails. Commit
  `Red: the phone warns before stopping an agent that started harnesses (#5704)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it with `test/sample_mode_test.dart test/phone_edge/focus_behavior_test.dart`. They pass.
- [ ] **Step 5: Commit:** `Phone: Close all, Only or Cancel before Stop and Delete (#5704)`.

### Task 14: Phone: Stop after task, Change agent and the restart warn first

**Effort:** high. **Depends on:** Task 13.

**Files:**
- Modify: `mobile/lib/phone/terminal_page.dart`:
  - `_stopAfter` (not on Keep running);
  - `_changeAgent`;
  - the restart under another permission mode (line 1851).
- Create: `mobile/test/phone/close_children_terminal_page_test.dart`

- [ ] **Step 1: Failing tests:**
  - `testWidgets('Stop after it finishes: the warning first; Only keeps before agent_close after_task')`;
  - `testWidgets('Change agent: the warning first; Cancel leaves it on its agent')`;
  - `testWidgets('restart under another permission mode: the warning first; Close all, then agent_close and agent_resume')`;
  - `testWidgets('Keep running asks nothing')`.
- [ ] **Step 2: Run** it with `test/state/stop_after_task_test.dart`. The new tests fail. Commit
  `Red: the phone's other closes warn first (#5704)`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them: they pass.**
- [ ] **Step 5: Commit:** `Phone: Stop after task, Change agent and the restart warn before closing what an agent started (#5704)`.

### Task 15: The docs

**Effort:** medium. **Depends on:** Tasks 4, 5, 6. No test: no behavior changes. One commit.

**Files:** Modify `docs/design/2026-10-11-agent-client.md`, `docs/design/2026-10-10-agent-messages.md`.

- [ ] **Step 1:** `agent-client.md`, "Cleaning up", the "With its starter" bullet. Say:
  - a person's close of an agent with live children warns first;
  - Only keeps them as the person's through `agent-cleanup-kept.json` (128, 24 h), read before every cascade, on each
    computer;
  - a computer that did not take the keep closes them as before;
  - Close all first drops any keep an earlier Only left;
  - an ask that fails still warns, with no count; only a parent's computer too old for the ask closes as before;
  - the log lines.
- [ ] **Step 2:** `agent-messages.md`:
  - add `children` and `keep_children` to the requests from the person's windows;
  - add `children_live` and `keep_children { from }` to those refused unless they come from the computer they name.
- [ ] **Step 3: Commit:** `Docs: closing an agent that started harnesses warns first (#5704)`.

---

## Verification

### On the MacbookPro

Nothing here starts codex. Every test runs with `HARNESS_TEST_WORKERS=4`.

- `cd cli && npm run typecheck`.
- The specs, all fakes:
  `HARNESS_TEST_WORKERS=4 npx vitest run src/lib/startedChildren.spec.ts src/lib/keptStarters.spec.ts src/lib/stateWrites.guard.spec.ts src/messages/childrenWire.spec.ts src/messages/closeChildren.spec.ts src/messages/service.spec.ts src/messages/service.sharedTabs.spec.ts src/services/agentCleanup.spec.ts src/services/agentCleanupProcess.spec.ts src/agentClient/commands.spec.ts src/agentClient/commands.program.spec.ts src/architecture.spec.ts`.
- **Desktop**, each choice, no children, an older computer and a failed ask (the warning with no count) clicked
  through against a fake daemon (`WsConn` fakes, no socket):
  `cd desktop && HARNESS_TEST_WORKERS=4 flutter test --no-pub test/close_children_state_test.dart test/close_children_dialog_test.dart test/close_children_actions_test.dart test/close_children_pane_test.dart test/elements_gallery_test.dart test/session_close_test.dart test/delete_harness_dialog_test.dart test/agent_stop_state_test.dart test/agent_pause_state_test.dart`.
  The gallery's two new images are made here and looked at before commit.
- **Phone**, the same cases on the offline fixture only:
  `cd mobile && flutter test -j 4 --no-pub test/encrypted_down_types_test.dart test/state/close_children_test.dart test/phone/close_children_sheet_test.dart test/phone/close_children_terminal_page_test.dart test/state/stop_after_task_test.dart`.
- **Numbers for the PR body**, from a throwaway vitest file in the scratchpad, not committed:
  - the time of one `children` answer here, with a 20,000-line ledger, 128 parents and 400 live rows;
  - the added cost of one cascade's kept-file read.

  The spec sets no target. These are recorded as measured.

### On the Mac Studio, through the leader

These run end to end, or under `test:core`.

- **The two-computer end to end** (Task 7), on fake Claude Code only:
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run --config vitest.e2e.config.ts e2e/closeChildren.e2e.ts e2e/closeAcrossComputers.e2e.ts e2e/agentMessagesAccount.e2e.ts`.
  - **Isolation.** This is the e2e harness's own (`docs/development.md`, "Isolated end-to-end testing"):
    - two `IsolatedDaemon`s, each under a throwaway home with its own data folder, port, machine id, E2EE identity and
      tmux server;
    - one `FakeBackend` on `127.0.0.1` (`assertLocalOnly`);
    - the test machines `machine-a` and `machine-b` with fake tokens.

    No account and no person's login is used.
  - **What a person would see:**
    - `harness close` off a terminal refuses (`CHILDREN_LIVE`, exit 5), naming "1 here, 1 on machine-b";
    - `--only` closes the agent, and its harnesses keep running here and on B, kept as the person's;
    - `--with-children` closes the agent's harness on B too.
- **The local gate `cli-core`.** `python3 scripts/local-checks.py --list` over the planned paths names it alone:
  `npm run test:core` in `cli/`, on macOS. It covers `services/agentCleanup.ts` at 100%. Run
  `python3 scripts/local-checks.py --run` from a clean tree at the final head, and paste its receipt into the PR body
  before it is ready.

### On GitHub

- **PR CI** runs:
  - the CLI unit suite;
  - `desktop-tests` (Ubuntu shards, the gallery included);
  - `mobile-checks`;
  - `linux-e2e` with the new `e2e/closeChildren.e2e.ts`, which is a file this PR adds.
- **By hand, when needed:** Actions → CI → Run workflow with scope `linux-e2e` and the files
  `e2e/closeChildren.e2e.ts e2e/closeAcrossComputers.e2e.ts`. The full CLI suite (`cli-e2e.yml`) is not needed.

### Not run, and why

- **Windows end to end: none.** No harness runs two Windows daemons on one account. The one Windows-only step, the local
  `/api/machines` read, goes through `daemonFetch`'s pipe, as `harness autonomous-device` does today. The gallery's
  images are compared on Windows by the Desktop's own Windows tests.
- **A person's eye (optional, the user's):** the dialog on a real Desktop and the sheet on a real phone, closing an
  agent of theirs with a child on another computer. The click-through tests cover each choice, so this is not required.
- **Against a real backend or production: none.** The names come from the daemon's own machine list, which
  `FakeBackend` serves.
- **A failed ask end to end: none.** Stopping one daemon's messages service mid-close in the e2e harness would need a
  hook the core does not offer. The CLI spec (Task 6), the Desktop dialog and pane tests (Tasks 9, 11) and the phone
  sheet test (Task 13) each drive `MESSAGES_UNAVAILABLE`, a 15 s timeout or an error against fakes.

### Core review

- `git diff origin/main --stat -- cli/src/core cli/src/architecture.coreFiles.txt` is empty.
- `src/architecture.spec.ts` passes.

### Proposed workflow

None. PR CI's `linux-e2e` runs the new e2e file whenever a later PR changes it, and the nightly suite runs it every
night.

## Decisions (the leader, 2026-12-18)

1. **D1. A kept agent's stop is still told** to its other computers (R1); each keeps by its own entry.
2. **D2. Close all drops any keep.** "Close all" and `--with-children` first send `keep_children { keep: false }`, which
   drops any keep here and on each computer told (Tasks 4, 6, 9, 13). Its failure does not stop the close (R6, the
   builder's call: the worst case keeps children rather than closing them).
3. **D3. No usage counts in this PR.** The former Tasks 15 and 16 are dropped, and nothing in `cli/src/core` changes.
   The log lines say each choice by kind, with no names (Global Constraints, Logs).
4. **D4. The proposed copy stands** (Global Constraints, Copy).
5. **D5. Which closes warn, as the code has it.**
   - The phone: Stop, Stop after task, Delete, Change agent and the restart under another permission mode (no Pause).
   - The Desktop: pane and tab close, Stop Harness, Pause, Delete and Change agent (no restart under another mode).
   - `swarm_screen.dart` also changes where Change agent is wired.
6. **D6. The warning's choice stands for Stop's confirmation** on both apps; Delete keeps its own prompt after the
   warning.
7. **D7. Children never close without a warning** (Ken's rule).
   - A `children` ask that times out or fails (`MESSAGES_UNAVAILABLE`, a timeout, any error but `UNKNOWN_ACTION`): the
     warning still opens, with no count, `Could not check what it started.`, and the same three choices.
   - Only a parent's computer whose CLI is too old for the ask (`UNKNOWN_ACTION`) closes as today, logged by kind; the
     PR says so.
   - The CLI follows the same rule: on a terminal it asks with that line; with no terminal it needs `--with-children` or
     `--only`, or is refused (`CHILDREN_UNCHECKED`, exit 5).
   - "Only" whose keep fails on the parent's own computer: nothing is closed, and the person is told.
8. **D8. The CLI's Cancel is not logged** (the builder's call): the CLI keeps no log of its own; its Close all and Only
   show in the messages service's `keep_children` line.
