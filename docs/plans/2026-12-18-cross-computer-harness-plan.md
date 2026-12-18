# A harness started on another computer closes with its agent and opens in its tab (#5693) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: run this plan with hn-crew phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** A harness an agent starts on another of the person's computers opens in the agent's tab, and closes when the
agent closes, as one started on the agent's own computer does.

**Architecture:**
- **The tab.** `pickTab` picks the caller's tab for a start on another computer. That tab then goes the `--tab` way #5673
  built: the pending line's `tabId`, then one `pane.add` (`place`).
- **The close.** A's cleanup sends one `starter_stopped` per other computer through its own daemon and the account relay.
  B's messages service keeps the stop in `agent-cleanup-starters.json`, and B's cleanup closes by its own ledger and its
  own record of what the person typed into. As B's cleanup starts, it asks each starter's computer once
  (`starters_live`).
- Nothing in `cli/src/core`.

**Tech Stack:** TypeScript, vitest (fake core, fake timers), the CLI e2e harness (`startFleet`, `FakeBackend`, fake
Claude Code).

**Spec:** `docs/plans/2026-12-18-cross-computer-harness-design.md` (approved). The plan is written against #5673's
versions of `deskTab.ts`, `agentCleanup.ts`, `ledger.ts`, `commands.ts` and `newCommand.ts`
(`origin/feat/5656-spawn-cap`, `c36dc63dfa`). The work starts from `main` once #5673 merges.

## Checked against the code

1. **Agent Messages off.** `agent_messages` (`messages/service.ts`, the `requests` switch) answers `started` with no
   check of the switch. The file's header says its requests "are answered either way". Both new actions do the same.
2. **The cleanup's way to its daemon.** The cleanup's link to the core (`core/agentCleanupLink.ts`,
   `core/agentQueries.ts`) answers no `daemon` query, and in its own process `core.daemon.port` is `0`
   (`DAEMON_UNKNOWN`). So the cleanup reaches its daemon the way the CLI's `whereFor` does: `env.PORT` and its data
   folder, through `messagesRpc` (`messages/rpc.ts`). `env.PORT` names the daemon's socket (`lib/localTransport.ts`
   `localSocketRoute`). No core change.
3. **"Kept and not live" on A.** The messages process sees only live agents (`shown`); `agents.all` is `live` there
   (`services/processCoreApi.ts`). So A's `starters_live` asks its own daemon's local API as the owner's tool:
   `agents_list { includeStopped: true }`. cli/AGENTS.md "Protect the core" 7 allows this, and `messages/keyPress.ts`
   `localDoor` does the same. A row the core is restoring is in the registry and listed live, so it is never
   `stopped`.
4. **The stop's time.** The core's stop event carries no time (`AgentLife` `{ kind: 'stopped', agentId }`). So `at` is A's
   clock when its cleanup handles the stop, after it has checked that the starter is not live again. A later date
   closes nothing newer: a starter resumed meanwhile is live, and nothing is told.
5. **Both services in one host.** The edge host runs both `agentCleanup` and `messages` (`harnessd/services.ts`). The
   file is still their only channel: each can also run alone.
6. **No empty file.** `readState` sets aside a cache file it cannot parse, retrying with a pause first
   (`lib/secureState.ts`). So the cleanup creates the starters file with valid JSON, under a lock, never empty.

## Global Constraints

- Nothing in `cli/src/core`, and no line of `cli/src/architecture.coreFiles.txt` changes. No core signal; nothing runs on
  a relay reconnect.
- A, per stop: at most 16 computers, 10 s each, one at a time, never retried by A. At most the 128 newest children are
  read from the ledger. A computer found out of reach is skipped by every stop for the next minute (`SKIP_AWAY_MS`), so
  a tab of 128 stopping at once does not wait 10 s per stop on a computer that is off (the leader, 2026-12-18; AGENTS.md
  4); its harnesses get the restart check (Task 7).
- B's file `agent-cleanup-starters.json`: at most 64 starters, each kept 24 hours, the oldest dropped first. Entries are
  `{ machineId, agentId, at }`, written atomically and owner-only (`secureState`'s `cache` class). No names, no words.
- `starters_live` takes at most 64 ids. At start, B asks at most 16 computers, 10 s each, once per start of the cleanup.
- Only ledger lines older than the stop are closed (`line.at < stop.at`, both on A's clock). Never one the person typed
  into (`joined`), and never one the person started (the core refuses, `NOT_AGENT_STARTED`). Unknown is never closed.
- Both actions are remote only (`REMOTE_ONLY` from this computer's panes). `starter_stopped` passes `fromAsker`, and its
  `from.machineId` is never the receiving computer itself.
- A close that arrives twice closes once.
- A's log has one line per stop, by kind, with no names and no ids:
  `[agent-cleanup] told 1 other computer; 1 out of reach`.
- Copy: `It is in "<tab>".` and the `placedLine` lines, as #5673 has them.
- Repo rules: docs in English; names follow `docs/naming-system.md`; comments say why; state files go through
  `atomicWriteFile`/`readState`, and their module is listed in `lib/stateWrites.guard.spec.ts`. Services stay at 100%
  coverage (`npm run test:core`).
- Platforms: the CLI on macOS, Linux and Windows. The new path is the same TypeScript everywhere; on Windows `messagesRpc`
  goes through the daemon's pipe, as the messages service's own requests do.

## Terms the tasks share

- **A**: the computer the starter (an agent) runs on. **B**: the computer the harness it started runs on.
- **Latest line**: a harness's latest ledger line. By #5673's rule it names the harness's starter.
- **Stop**: `StarterStop = { machineId, agentId, at }`, a starter on another computer and A's time of its stop.

## Review Focus

1. **A harness the person resumed without typing.** The person resumes a harness on B that a remote stop closed, to read
   it. Another starter's stop then rewrites the file. The resumed harness stays open: each stop is handled once per run
   of the cleanup (Task 6's "heard twice" test).
2. **A starter resumed before its stop is heard.** A's cleanup hears the stop late (a held notice), and the starter runs
   again by then. Nothing is told (Task 5's "runs again" test).
3. **A computer of another account.** A's ledger names it when `--machine` named a computer shared with the account. The
   tell is refused there, logged by its code, and nothing else happens (Task 5's refusal test, with `OWNER_REQUIRED`).
4. **A daemon slow to list its agents.** A's core is restoring, or slow with 400 harnesses. `starters_live` answers
   `{ stopped: [] }` after 5 s, inside B's 10 s (Task 4's "cannot list" test, with fake timers).
5. **A strange answer to `starters_live`.** It may name ids B did not ask, carry times that are not finite numbers, or
   not be an array at all. Only an asked id with a finite time closes anything (Task 7's answer test).

---

## Tasks

| Task | What | Effort | Depends on | Shares files with |
|---|---|---|---|---|
| 1 | The caller's tab for a start on another computer | high | none | none |
| 2 | Each harness's latest line (`Ledger.latestLines`) | medium | none | none |
| 3 | The starters file (`lib/starterStops.ts`) | xhigh | none | none |
| 4 | The messages service: `starter_stopped`, `starters_live` | xhigh | 2, 3 | none |
| 5 | A tells the other computers when a starter stops | xhigh | 2 | 6, 7 |
| 6 | B closes by the file | xhigh | 3, 5 | 5, 7 |
| 7 | B asks the starters' computers once, as it starts | xhigh | 5, 6 | 5, 6 |
| 8 | End to end: the tab | high | 1 | none |
| 9 | End to end: closing across computers | high | 4, 7 | none |
| 10 | The docs | medium | 4, 7 | none |

### Task 1: The caller's tab for a start on another computer

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `cli/src/agentClient/deskTab.ts` (`pickTab` and its doc comment)
- Modify: `cli/src/agentClient/deskTab.spec.ts`
- Modify: `cli/src/lib/newCommand.spec.ts`
- Modify, comments only: `cli/src/lib/newCommand.ts`. Do this only where a comment says a start on another computer opens
  in no tab.
- Modify: `docs/cli.md` (the `--tab` paragraph: "With no `--tab`, a harness an agent starts on its own computer opens
  beside it…")

**Interfaces:**
- Consumes #5673: `pickTab(door, { asked, caller, local })`, `fullTabs`, `fullLine`, `place`, `placedLine`.
- Produces: the same signature. With `asked === null`, a `caller` and `local === false`, it now answers `{ tab }` with
  the caller's tab, or `TAB_FULL`.

- [ ] **Step 1: Write the failing tests.**
  - `deskTab.spec.ts`, in `describe('picking the tab')`. Replace
    `it('never reads the desk for a start with no tab and no pane of its own, or on another computer')` with:
    ```ts
    it('never reads the desk for a start with no tab and no pane of its own', …)   // pick(d, null, null) and pick(d, null, null, false): { tab: null }; d.asked = []
    it('on another computer, picks the first tab with room of those showing the caller', async () => {
      const tabs = [tab(FIRST, 'a', panes(DESK_MAX_PANES, CALLER)), tab(SECOND, 'b', panes(3, CALLER)), tab('third', 'c', [KID])]
      const d = door(tabs, [SECOND])
      expect(await pick(d.door, null, CALLER, false)).toEqual({ tab: tabs[1] })
      expect(d.asked).toEqual(['tabs'])            // the caller's own tab: what is shared is not asked
    })
    it('on another computer, refuses when every tab showing the caller is full', …)
      // tabs a and b full with CALLER → { word: 'TAB_FULL', message: '"a" and "b" are full: a tab holds 128 harnesses. Nothing was started.' }
    it('on another computer, goes on with no tab when no tab shows the caller or the desk cannot be read', …)
      // door([tab(FIRST, 'a', [KID])]) and door(null): { tab: null }
    ```
    `it('refuses a start with no tab named only when every tab of the caller is full')` stays as it is: a start here with
    room still answers `{ tab: null }`.
  - `newCommand.spec.ts`, in `describe('harness new: the tab it opens in (#5656)')`. Replace
    `it('on another computer: a full tab here refuses nothing, and a tab named gets that computer\'s harness')` with:
    ```ts
    it('on another computer: opens it in the caller\'s tab, and never names the caller to that computer', async () => {
      const desk = door([tab('t-1', 'openharness-01', 3, LEAD)]), socket = makes()
      const d = deps(['codex', '--machine', 'mini', '/srv/app'], socket, { origin: async () => inPane(), desk: () => desk })
      expect(await newCommand(d)).toBe(0)
      expect(createOf(socket)).not.toHaveProperty('parentAgentId')   // B's windows never place it too
      expect(desk.adds).toEqual([['t-1', { machineId: 'm1', agentId: 'a9' }]])
      expect(d.out[1]).toBe('It is in "openharness-01".')
      // a tab named still wins: the second half of the old test, unchanged
    })
    it('on another computer: refuses a start whose tabs are all full, before anything is asked of that computer', …)
      // tab('t-1', 'openharness-01', 128, LEAD): exit 5, socket.sent = [], desk.words = ['TAB_FULL'],
      // err[0] = '"openharness-01" is full: a tab holds 128 harnesses. Nothing was started.'
    it('on another computer: keeps the caller\'s tab for a harness still installing', …)
      // as 'keeps the tab of a harness still installing', with --machine mini: pending gets
      // ['m1', { creationId, name: 'gpu', engine: 'codex', tabId: 't-1' }], and the note ends
      // 'Your next harness command then puts it in "openharness-01".'
    ```
- [ ] **Step 2: Run them and see them fail.**
  - Run `cd cli && npx vitest run src/agentClient/deskTab.spec.ts src/lib/newCommand.spec.ts`.
  - Expected: the new cases fail. `pickTab` answers `{ tab: null }` on another computer, and the full case exits 0.
  - Commit: `Red: a start on another computer opens in the caller's tab (#5693)`.
- [ ] **Step 3: Implement.**
  - In `pickTab`, with `asked === null` and a caller, a start on another computer reads the desk once.
  - Of the tabs showing the caller, it takes the first that is not full (`isFull`).
  - When every one of them is full: `refused('TAB_FULL', fullLine(showing))`.
  - When none shows the caller, or the desk is unreadable: `{ tab: null }`.
  - A start here keeps today's branch.
  - The doc comment says why: a start here opens beside its caller by the windows (`parentAgentId`). One on another
    computer has no such window there, so it goes the `--tab` way.
  - `newCommand.ts` needs no code change. `parent` is already null for a start on another computer, and the pending line
    and `place` already take `picked.tab`.
- [ ] **Step 4: `docs/cli.md`.** "With no `--tab`, a harness an agent starts opens in the agent's tab, on this computer
  or another (`--machine`): the first tab showing the agent that has room. It is refused when every such tab is full."
- [ ] **Step 5: Run them and see them pass,** with `src/agentClient/commands.spec.ts` beside them.
- [ ] **Step 6: Commit:** `A harness started on another computer opens in its starter's tab (#5693)`.

### Task 2: Each harness's latest line (`Ledger.latestLines`)

**Effort:** medium. **Depends on:** none.

**Files:** Modify `cli/src/agentClient/ledger.ts`, `cli/src/agentClient/ledger.spec.ts`.

**Interfaces:**
- Produces: `Ledger.latestLines(): readonly Started[]`.
  - It holds one line per harness (child `machineId` and `agentId`): its latest. Sorted by `at`, oldest first.
  - It is computed with the read's cache. It is the same array until either file changes.
  - Tasks 4, 5, 6 and 7 read it once per pass, never `findLast` per harness: a ledger holds about 20,000 lines.

- [ ] **Step 1: Failing test.**
  `it('gives each harness its latest line, and reads again only when a file changed')`:
  - Lines: `(by X, child K, at 1)`, `(by Y, child K, at 2)`, `(by X, child L, at 3)`.
  - `latestLines()` gives `[K by Y at 2, L by X at 3]`.
  - `ledger.latestLines() === ledger.latestLines()`.
  - After one more append, a new array that holds it.
- [ ] **Step 2: Run** `npx vitest run src/agentClient/ledger.spec.ts`. It fails: `latestLines is not a function`. Commit
  `Red: each harness's latest line (#5693)`.
- [ ] **Step 3: Implement** in `read()`, beside `rows`.
- [ ] **Step 4: Run it: it passes.** **Step 5: Commit:** `The ledger gives each harness's latest line, read once (#5693)`.

### Task 3: The starters file (`lib/starterStops.ts`)

**Effort:** xhigh (a new state file, with two writers). **Depends on:** none.

**Files:**
- Create: `cli/src/lib/starterStops.ts`, `cli/src/lib/starterStops.spec.ts`
- Modify: `cli/src/lib/stateWrites.guard.spec.ts` (add `'lib/starterStops.ts'` to `STATE_MODULES`)

**Interfaces (produces):**
```ts
export interface StarterStop { machineId: string; agentId: string; at: number }
export const STARTER_STOPS_MAX = 64
export const STARTER_STOP_KEPT_MS = 24 * 60 * 60_000
export const starterStopsPath = (dataDir: string): string => join(dataDir, 'agent-cleanup-starters.json')
/** A machine's or an agent's id as a stop may carry it. */
export const STARTER_ID = /^[A-Za-z0-9_-]{1,128}$/
/** [value] as a stop: both ids STARTER_ID, `at` a finite number above 0; else null. */
export function starterStopOf(value: unknown): StarterStop | null
/** The stops kept 24 hours by B's clock against each `at`; [] when absent; null when it cannot be read now. */
export function readStarterStops(dataDir: string, now: number): StarterStop[] | null
/** Keeps [stop] (one per machineId/agentId, the later `at` winning), drops those past 24 hours, keeps the newest 64.
 *  Throws when the file cannot be read (never written over), the lock is held past 250 ms, or the write fails. */
export function addStarterStop(dataDir: string, stop: StarterStop, now: number): void
/** Writes `{"version":1,"starters":[]}` when the file is not there, so it can be watched from the first stop. Throws as add does. */
export function ensureStarterStops(dataDir: string): void
```
- File body: `{"version":1,"starters":[…]}`.
- Read with `readState(file, 'cache', jsonObject)`, and an entry that is not a stop (`starterStopOf`) is left out.
- Write with `atomicWriteFile(file, json, 'cache')`.
- Both writers run under `withFileLockSync(`${file}.lock`, …, { waitMs: 250 })`. That way a cleanup creating the file and
  a messages service adding a stop never lose a line, whichever processes they run in.

- [ ] **Step 1: Failing tests** (`starterStops.spec.ts`, temporary data folder):
  - `it('keeps a stop once, the later time winning')`: add at 5, 9, then 3. Read gives one entry, at 9.
  - `it('drops a stop after 24 hours, and the oldest past 64')`: add 65. The 64 newest are kept. An entry at
    `now - STARTER_STOP_KEPT_MS` is gone on read and on the next write.
  - `it('writes the file whole and owner-only')`:
    - the body is `{ version: 1, starters: [...] }`;
    - mode is `0o600`, checked off Windows only;
    - one temporary file is renamed over the file.
  - `it('leaves out what is not a stop')`: ids `'../x'` and 129 characters, an `at` of `'5'`, `NaN` and `-1` are left out.
  - `it('reads a file it cannot parse as none, and never writes over one it cannot read')`:
    - garbage gives `[]`;
    - off Windows, with mode `000` and not root: read gives `null`, `addStarterStop` throws, and the bytes are unchanged.
  - `it('creates the file only when it is not there')`: `ensureStarterStops` writes an empty list, and leaves an added
    stop in place.
  - `it('gives up on a lock held past a quarter of a second')`:
    - a lock is held by this process's own lock identity (as `ledger.spec.ts` holds the ledger's);
    - `addStarterStop` throws, and nothing is written.
- [ ] **Step 2: Run** `npx vitest run src/lib/starterStops.spec.ts`. It fails: the module does not exist. Commit
  `Red: the starters file (#5693)`.
- [ ] **Step 3: Implement** the functions above. Add the module to `STATE_MODULES`.
- [ ] **Step 4: Run** `npx vitest run src/lib/starterStops.spec.ts src/lib/stateWrites.guard.spec.ts`. They pass.
- [ ] **Step 5: Commit:** `B keeps each starter another computer said stopped, 64 for 24 hours (#5693)`.

### Task 4: The messages service: `starter_stopped` and `starters_live`

**Effort:** xhigh (what another computer may ask). **Depends on:** Tasks 2, 3.

**Files:** Modify `cli/src/messages/service.ts`, `cli/src/messages/service.spec.ts`.

**Interfaces:**
- Consumes: `Ledger.latestLines()` (Task 2); `addStarterStop`, `starterStopOf`, `STARTER_ID` (Task 3); `openDaemon`
  (`agentClient/daemon.ts`).
- Produces, on the wire:
  - `{ action: 'starter_stopped', from: { machineId, agentId }, at }` answers `{ heard: true }`. It refuses:
    - `REMOTE_ONLY` from a pane here;
    - `INVALID_RECORD` when it is not a stop (`starterStopOf`) or `from.machineId === self()`;
    - `NOT_YOURS` when `fromAsker(from.machineId, asker)` fails;
    - when the file cannot be written, the catch's `MESSAGES_UNAVAILABLE`.
  - `{ action: 'starters_live', agentIds: string[] }` answers `{ stopped: Array<{ agentId: string; at: number }> }`. It
    refuses:
    - `REMOTE_ONLY` from a pane here;
    - `NOT_YOURS` when the link names no computer (`asker.machine` missing; `notYours()`);
    - `INVALID_RECORD` when `agentIds` is not an array.
  - Neither checks the Agent Messages switch (see "Checked against the code" 1).
- New option:
  ```ts
  /** This computer's agents as its own local API lists them, stopped included: `agents_list { includeStopped: true }`
   *  through `openDaemon(at(self()))`, within 5 s; null when it cannot. A test's own. */
  ownAgents?: () => Promise<Array<{ id: string; status: string }> | null>
  ```
- `starters_live` works in this order:
  1. It reads the first 64 entries of `agentIds` and drops those that fail `STARTER_ID`.
  2. It keeps those that `latestLines()` names as `by.agentId`, with `by.machineId === self()` and
     `child.machineId === asker.machine.machineId`.
  3. It asks `ownAgents` only when one is left.
  4. An id is stopped when the list has a row of it with status `stopped` and no row with any other status. Its `at` is
     `now()`.
  5. A list that is null or rejects gives `{ stopped: [] }`.
- The `REMOTE_ONLY` list in the `agent_messages` handler gains both actions. The file's header gains one line for each.

- [ ] **Step 1: Failing tests** (`service.spec.ts`, with its fixtures: this computer `m1`, `OWNER_LAPTOP` relayed from
  `m2`, `OWNER_LOCAL`):
  - `describe('a starter stopped on another computer (#5693)')`:
    - `it('refuses it from a pane here, from a computer naming another, or naming this one')`:
      - `REMOTE_ONLY`;
      - `NOT_YOURS` for `from.machineId: 'm3'`, counted as `agent_messages_refused_not_yours`;
      - `INVALID_RECORD` for `'m1'`.
    - `it('refuses what is not a stop, and writes nothing')`: no `at`, `at: NaN`, `agentId: 'a/b'`.
    - `it('keeps the stop for the cleanup and says it heard it, with Agent Messages off')`:
      - the answer is `{ heard: true }`;
      - `readStarterStops(root, NOW)` gives `[{ machineId: 'm2', agentId: 'lead', at: 1000 }]`.
    - `it('heard twice, keeps one')`.
  - `describe('whether starters on this computer still run (#5693)')`:
    - `it('refuses it from a pane here, and over a link that names no computer')`.
    - `it('answers only for its own starters of harnesses on the asking computer')`. The ledger:
      - `by {m1, lead} → child {m2, kid}`;
      - `by {m1, other} → child {m3, kid2}`;
      - `by {m2, x} → child {m1, y}`.

      `ownAgents` lists `lead` and `other` as `stopped`. The ask is
      `{ action: 'starters_live', agentIds: ['lead', 'other', 'x', 'nobody'] }` from `OWNER_LAPTOP`. The answer is
      `{ stopped: [{ agentId: 'lead', at: NOW }] }`.
    - `it('says nothing of a starter that runs, one it keeps no row of, or when it cannot list its agents')`:
      - `lead` listed `active`;
      - `lead` not listed;
      - `ownAgents` gives `null`;
      - `ownAgents` rejects;
      - `ownAgents` never settles: `{ stopped: [] }` after 5 s, with fake timers. This is Review Focus 4.
    - `it('reads 64 ids at most')`: the 65th is a stopped starter, and it is not answered.
    - `it('answers with Agent Messages off')`.
- [ ] **Step 2: Run** `npx vitest run src/messages/service.spec.ts`. The new cases fail with `UNKNOWN_ACTION`. Commit
  `Red: another computer's stop and its starters' ask (#5693)`.
- [ ] **Step 3: Implement** the two handlers, the option's default, the list and the header lines.
- [ ] **Step 4: Run** `npx vitest run src/messages/service.spec.ts src/messages/service.sharedTabs.spec.ts`. They pass.
- [ ] **Step 5: Commit:** `Messages: a computer hears another's starter stopped, and says whether its own starters run (#5693)`.

### Task 5: A tells the other computers when a starter stops

**Effort:** xhigh. **Depends on:** Task 2. **Shares files with Tasks 6 and 7.**

**Files:**
- Modify: `cli/src/services/agentCleanup.ts`, `cli/src/services/agentCleanup.spec.ts`
- Modify: `cli/src/services/agentCleanupProcess.ts`, `cli/src/services/agentCleanupProcess.spec.ts` (`refresh` says
  whether the core answered)

**Interfaces:**
- Consumes: `Ledger.latestLines()` (Task 2); `messagesRpc`, `RefusedError` (`messages/rpc.ts`); `env.PORT`;
  `codeOrLength` (`lib/log.ts`).
- Produces (Tasks 6 and 7 use them):
  ```ts
  export const TELL_COMPUTERS_MAX = 16
  export const TELL_CHILDREN_MAX = 128
  export const ACROSS_MS = 10_000
  /** How long a computer found out of reach is skipped by every stop: its harnesses get the restart check. */
  export const SKIP_AWAY_MS = 60_000
  // AgentCleanupDeps gains:
  /** One request to another computer's messages service, through this computer's daemon. */
  ask?: (machineId: string, payload: Record<string, unknown>, timeoutMs: number) => Promise<Record<string, unknown>>
  //   default: messagesRpc({ port: env.PORT, dataDir: core.dataDir, machineId }, payload, timeoutMs)
  // and `refresh` becomes:
  refresh?: () => Promise<boolean>   // false: the core could not say which agents live; default async () => true
  /** How a request to another computer went. */
  type Reach = 'answered' | 'unreachable' | { refused: string }
  /** What did not go as asked, by kind: `; 1 out of reach; 1 refused UNKNOWN_ACTION` (refusals by code, in code order). */
  function unanswered(reaches: readonly Reach[]): string
  ```
  - In the process, `refresh` returns `agentsIn(answer) !== null` and still sets `agents` as today.
- **Behavior:**
  - `closeStartedBy(parentId)` runs `closeOrphans(parentId)`, then, unless the cleanup has stopped, `tellOthers(parentId)`.
  - `tellOthers`:
    1. `refresh()` must answer `true`, and the starter must not be live; else nothing is told.
    2. `at = now()`.
    3. The lines are `latestLines()` with `by.agentId === parentId` and `child.machineId !== by.machineId`, the newest 128
       by `at`. The computers are their distinct `child.machineId`, newest first, the first 16.
    4. For each computer in turn:
       `ask(machineId, { action: 'starter_stopped', from: { machineId: <newest line's by.machineId>, agentId: parentId }, at }, ACROSS_MS)`.
       - `{ heard: true }` counts as `answered`.
       - `RefusedError` counts as `{ refused: codeOrLength(error.code) }`.
       - Any other answer counts as `{ refused: 'INVALID_RESPONSE' }`.
       - Any other throw counts as `unreachable`, and that computer is skipped by every stop until
         `now() + SKIP_AWAY_MS` (in memory, one entry per computer, gone once the minute is past).
       - A computer still skipped is not asked, and counts as `unreachable`.
       - Nothing is retried.
    5. One line, only when there was a computer to tell:
       `[agent-cleanup] told ${n} other computer${n === 1 ? '' : 's'}${unanswered(reaches)}`, where `n` counts
       `answered`.
- **Comments say why:**
  - the other computer closes by its own record, as only it knows which the person typed into (spec, approach 2);
  - the stop is dated after the live check (see "Checked against the code" 4).

- [ ] **Step 1: Failing tests** (`agentCleanup.spec.ts`, its `setup`, with the ledger written under `dir`).
  - `setup` gets a default `ask`: a `vi.fn` answering `{ heard: true }`. That way no spec opens a socket.
  - #5673's test `closes none by an older line, nor by one that names a starter on another computer` names its stopped
    starter on another computer in the ledger. It now also sees one `told` line. A starter's id is unique, so real
    ledgers never hold that line. The test keeps its assertions on closes and asserts the line.
  - `it('tells each other computer once per stop, after its own harnesses, and logs by kind (#5693)')`:
    - Here: `kid-here`, whose row names `lead`.
    - In the ledger, `lead` started `m-b/k1`, `m-b/k2`, `m-c/k3` and `m-d/k4`, and its line's `by.machineId` is `m-a`.
    - Answers: `m-b` gives `{ heard: true }`; `m-c` rejects `new NotSentError('MACHINE_UNAVAILABLE')`; `m-d` rejects a
      `RefusedError` with code `UNKNOWN_ACTION`.
    - The stop of `lead` closes `kid-here` before the first ask.
    - One ask per computer, each
      `[<id>, { action: 'starter_stopped', from: { machineId: 'm-a', agentId: 'lead' }, at: NOW }, 10_000]`.
    - The log gets exactly `[agent-cleanup] told 1 other computer; 1 out of reach; 1 refused UNKNOWN_ACTION`.
  - `it('tells by each child\'s latest line alone')`: a later line names another starter for `m-b/k1`, so `m-b` is
    asked only for `k2`'s sake, and a computer whose children all have newer starters is not asked.
  - `it('tells no one when its starter runs again, or the core cannot say')`: `lead` is live, or `refresh` gives
    `false`. No ask. This is Review Focus 2.
  - `it('asks 16 computers at most, from the newest 128 children, one at a time')`:
    - 20 computers, 130 children: 16 asks;
    - a child older than the newest 128 alone on its computer is not asked;
    - with deferred answers, one is in flight at a time.
  - `it('skips a computer found out of reach for a minute, across stops (#5693)')`:
    - `m-c` rejects `new NotSentError('MACHINE_UNAVAILABLE')` for the first stop;
    - a second starter's stop within the minute asks `m-b` only, and logs `m-c` as out of reach;
    - a stop after `SKIP_AWAY_MS` asks `m-c` again;
    - a refusal (`UNKNOWN_ACTION`) skips nothing.
  - `it('logs a computer of another account by its refusal, and nothing else')`: `OWNER_REQUIRED` gives
    `told 0 other computers; 1 refused OWNER_REQUIRED`. This is Review Focus 3.
  - `it('tells nothing and logs nothing when no child is on another computer')`.
  - `agentCleanupProcess.spec.ts`: `it('says whether the core answered which agents live')`. A core that rejects
    `live` gives `refresh() === false`.
- [ ] **Step 2: Run** `npx vitest run src/services/agentCleanup.spec.ts src/services/agentCleanupProcess.spec.ts`. The new
  cases fail: no ask is made. Commit `Red: a stop is told to the starter's other computers (#5693)`.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run them: they pass,** the existing cleanup tests with them.
- [ ] **Step 5: Commit:** `Closing an agent tells each other computer it started harnesses on (#5693)`.

### Task 6: B closes by the file

**Effort:** xhigh. **Depends on:** Tasks 3, 5. **Shares files with Tasks 5 and 7.**

**Files:** Modify `cli/src/services/agentCleanup.ts`, `agentCleanup.spec.ts`, `agentCleanupProcess.ts`,
`agentCleanupProcess.spec.ts`.

**Interfaces:**
- Consumes: Task 3's `ensureStarterStops`, `readStarterStops`, `starterStopsPath`, `StarterStop`; Task 5's `refresh`
  (boolean); `watchSettingFile` (`messages/settingWatch.ts`).
- Produces (Task 7 uses them):
  ```ts
  // AgentCleanupDeps gains:
  watch?: (path: string, changed: () => void) => () => void   // default watchSettingFile
  // createAgentCleanup returns, beside port, look and closeStartedBy:
  /** Once, as the cleanup first reaches its core: the file's stops. A second call does nothing. */
  onCoreReady(): Promise<void>
  // inside, for Task 7:
  const closeStoppedElsewhere: (stops: readonly StarterStop[]) => Promise<void>
  export const HANDLED_MAX = 1_088   // the file's 64 and the start ask's 16 × 64 (Task 7), oldest out
  ```
- **Behavior:**
  - **At create:**
    - `ensureStarterStops(core.dataDir)`. A failure is logged `[agent-cleanup] could not make the starters file: <kind>`,
      and the minute look stands in for the watch.
    - Then `watch(starterStopsPath(dataDir), heard)`.
    - `stop()` ends the watch.
  - **At the minute look:** the file's `ino:size:mtimeNs` is compared with the last one seen. A change calls `heard()`,
    for a lost watch event.
  - **`heard()`:** one pass at a time. A change heard during a pass runs one more pass after it.
  - **A pass:**
    1. `readStarterStops(dataDir, now())`. Null: nothing.
    2. It keeps the stops whose `at` is above `handled.get('<machineId>/<agentId>')`.
    3. `closeStoppedElsewhere(fresh)`.
  - **`closeStoppedElsewhere(stops)`:** for each try up to `CASCADE_TRIES`:
    1. `if (!(await refresh())) return`: nothing is marked, and the next pass tries again.
    2. On the first try, each stop's key is marked handled at its `at`.
    3. It builds a map of `latestLines()` by child agent id, once.
    4. It closes, with `close(s, 'now', STARTER_CLOSED_ELSEWHERE)`, each live `s` that meets all of these:
       - `startedBy === 'agent'`;
       - not `joined`;
       - no `parentAgentId`;
       - its line's `by` is a stop's starter;
       - `line.at < stop.at`.
    5. The ones left are tried again after `CASCADE_RETRY_MS`. Past the tries, each is logged once with `failed`.
  - `STARTER_CLOSED_ELSEWHERE = 'the harness that started it on another computer was closed'`.
  - **`onCoreReady()`:** one pass. The process calls it on every `onConnected`. `startAgentCleanup` (in the core's
    process) calls it at once.
- **Comments say why:**
  - `handled`: a harness the person resumed to read is not closed again when another stop rewrites the file. This is
    Review Focus 1.
  - `refresh`: a pass while the core cannot say marks nothing.

- [ ] **Step 1: Failing tests.** `setup` passes a fake `watch` that records the path and its listener, so no spec holds a
  real watch, and a test fires it by hand.
  - `it('closes the harnesses a starter on another computer started before its stop, once the file says so (#5693)')`:
    - the file holds `{ m-a, lead, at: 100 }`;
    - the ledger has `lead → m-b/kid1` at 50 and `lead → m-b/late` at 150, both live, agent-started, with no
      `parentAgentId`;
    - the watch fires: `closeStarted('kid1', 'now')` only;
    - the log gets
      `[agent-cleanup] closed kid1: the harness that started it on another computer was closed. Its conversation is kept.`
  - `it('never closes one the person typed into or started, one whose latest line names another starter, or one whose row names a starter here')`.
  - `it('heard twice closes once, and another stop later does not close again what the person resumed')`:
    1. Two fires: one close.
    2. `kid1` is live again, as a new run.
    3. A stop of `other` is added, and the watch fires: `kid1` is not closed.
  - `it('reads the file as it first reaches its core, and at a minute look when a watch event was lost')`.
  - `it('marks nothing while the core cannot say, and closes once it can')`.
  - `it('tries a close three times, then says it once')`.
  - `it('makes the file at its start and watches it')`: the file exists, and `watch` is called with its path.
  - `agentCleanupProcess.spec.ts`: `it('calls onCoreReady as it connects to the core')`. A second connection calls it
    again, and it does nothing then.
- [ ] **Step 2: Run** the two spec files. The new cases fail. Commit
  `Red: B closes by a starter's stop on another computer (#5693)`.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run them: they pass.**
- [ ] **Step 5: Commit:** `B closes what a starter on another computer started, by its own record (#5693)`.

### Task 7: B asks the starters' computers once, as it starts

**Effort:** xhigh. **Depends on:** Tasks 5 (`ask`, `unanswered`, `ACROSS_MS`) and 6 (`onCoreReady`,
`closeStoppedElsewhere`, `handled`). **Shares files with Tasks 5 and 6.**

**Files:** Modify `cli/src/services/agentCleanup.ts`, `cli/src/services/agentCleanup.spec.ts`.

**Interfaces:**
- Produces: `START_ASK_COMPUTERS_MAX = 16`, `START_ASK_IDS_MAX = 64`.
- **Behavior:** `onCoreReady()` runs, after its file pass:
  1. `refresh()` must answer `true`; else nothing is asked.
  2. It takes the live harnesses that meet all of these:
     - agent-started;
     - not `joined`;
     - no `parentAgentId`;
     - their latest line has `by.machineId !== child.machineId`.
  3. It groups them by `by.machineId`, newest line first. It takes 16 computers, and 64 distinct starter ids each.
     None: no ask, no line.
  4. For each computer in turn: `ask(machineId, { action: 'starters_live', agentIds }, ACROSS_MS)`.
     - An entry of `stopped` counts only when it is an object, its `agentId` is among those asked of that computer, and
       its `at` is a finite number. Such an entry becomes `{ machineId, agentId, at }`.
     - An answer with no `stopped` array counts as `{ refused: 'INVALID_RESPONSE' }`.
  5. One line: `[agent-cleanup] asked ${n} other computer${n === 1 ? '' : 's'} which starters stopped: ${k} stopped${unanswered(reaches)}`.
  6. `closeStoppedElsewhere(stops)`.
- **Comments say why:** only at a start, not on a relay reconnect. That event is the core's alone (spec, "When B comes
  back").

- [ ] **Step 1: Failing tests:**
  - `it('asks each starter\'s computer once as it first reaches its core, and closes those stopped by the answer\'s time (#5693)')`:
    - the lines: `m-a/lead → kid1` at 50, `m-a/other → kid2` at 60, `m-c/x → kid3` at 70;
    - `m-a` answers `{ stopped: [{ agentId: 'lead', at: 100 }] }`, and `m-c` answers `{ stopped: [] }`;
    - the asks are `m-a` with the ids `['lead', 'other']` in any order, and `m-c` with `['x']`, each 10 s;
    - only `kid1` closes;
    - the log gets `[agent-cleanup] asked 2 other computers which starters stopped: 1 stopped`.
  - `it('closes nothing by an id it did not ask, a time that is not a number, an older computer or one out of reach')`.
    One start, with a starter on each of four computers:
    - `m-a` answers `{ stopped: [{ agentId: 'nobody', at: 100 }, { agentId: 'lead', at: '100' }, 'lead'] }`;
    - `m-b` answers `{ stopped: 'x' }`;
    - `m-c` refuses with `UNKNOWN_ACTION`;
    - `m-d` rejects a `NotSentError`.

    Nothing closes. The line is
    `[agent-cleanup] asked 4 other computers which starters stopped: 0 stopped; 1 out of reach; 1 refused INVALID_RESPONSE; 1 refused UNKNOWN_ACTION`.
    This is Review Focus 5.
  - `it('asks nothing about one the person typed into or started, or one started here, and says nothing then')`.
  - `it('asks 16 computers at most, 64 ids each, one at a time')`.
  - `it('asks once: not at a later look, nor at a second onCoreReady')`.
  - `it('a later file read of a starter the ask closed for closes nothing again')`: an older `at` in the file is skipped
    by `handled`.
- [ ] **Step 2: Run** `npx vitest run src/services/agentCleanup.spec.ts`. The new cases fail. Commit
  `Red: B asks once as it starts which remote starters stopped (#5693)`.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run** both cleanup spec files. They pass.
- [ ] **Step 5: Commit:** `A computer that was off closes, as it starts, what stopped starters left on it (#5693)`.

### Task 8: End to end: the tab

**Effort:** high. **Depends on:** Task 1.

**Files:**
- Create: `cli/e2e/tabAcrossComputers.e2e.ts`
- Modify: `cli/e2e/harness/fakeBackend.ts`

**The fake backend's desk:**
- `desk: { revision: number; tabs: FakeDeskTab[] } | null = null`, with
  `FakeDeskTab = { id: string; name: string; nameIsCustom?: boolean; panes: Array<{ machineId: string; agentId: string }> }`.
  While it is null, both routes fall through to today's 404, so no other file changes.
- `GET /api/desk` answers `{ success: true, data: desk }`.
- `POST /api/desk/ops` takes `{ ops }`.
  - Every op must be `{ op: 'pane.add', tabId, machineId, agentId }` with string fields. Otherwise it answers 400
    `{ success: false, error: { code: 'VALIDATION_ERROR' } }`.
  - Each op is applied as `backend/src/lib/desk.ts` applies `pane.add`: an unknown tab, a pane already there, or a tab of
    128 panes leaves the desk unchanged.
  - `revision` goes up by one when something changed.
  - It answers `{ success: true, data: desk }`.

**Setup:**
- `startFleet({ envA: { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '200' }, envB: { … } })`, and both nodes up.
- `lead` is created on A with `agent_create` (claude, a project folder) and bound. It is then given one turn by the
  person (`message`, then `turn_ended`), as in `agentClient.e2e.ts`.
- `backend.desk` holds the tabs `app` (`lead`'s pane) and `web` (empty), both named.
- Agents run `harness` as `agentMessagesAccount.e2e.ts` `harness()` runs it, with `TMUX_PANE` set to the agent's pane.

**Cases:**
1. `it('starts a harness on B from an agent in tab "app" on A, and puts it in "app"')`:
   - `harness new claude kid --machine machine-b --name kid -- hello kid` exits 0, and its output has `It is in "app".`;
   - `kid` runs on B, and its row there has no `parentAgentId`;
   - `app`'s panes hold `{ machineId: b.machineId, agentId: kid.id }`, and `web` stays empty.
2. `it('refuses the start when every tab showing the agent is full, and starts nothing on B')`:
   - `app` holds `lead` and 127 others;
   - the command exits 5;
   - stderr's first line is `"app" is full: a tab holds 128 harnesses. Nothing was started.`;
   - B lists no new harness.

- [ ] **Step 1: Write the file and the fake desk, and see them fail on the code before Task 1.**
  - Run `git checkout <Task 1's red commit>^ -- cli/src`, then the file, then `git checkout HEAD -- cli/src`.
  - Case 1 fails: there is no `It is in "app".`, and `app` lacks `kid`. Case 2 fails: it starts.
- [ ] **Step 2: Run it on the branch:** `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/tabAcrossComputers.e2e.ts`.
  It passes.
- [ ] **Step 3: Commit:** `End to end: a harness started on another computer is in its starter's tab (#5693)`.

### Task 9: End to end: closing across computers

**Effort:** high. **Depends on:** Tasks 4 and 7.

**Files:** Create `cli/e2e/closeAcrossComputers.e2e.ts`.

**Setup:**
- `startFleet({ mutual: true, envA, envB })` with the same backoff as Task 8. `mutual` is needed because B asks A in
  case 2.
- Both nodes are up, with a `LocalClient` on each.
- `lead(name)` creates an agent on A and gives it one turn by the person. The turn matters: a close keeps a
  conversation, and A answers `stopped` only for a row it keeps.
- `start(lead, name)` runs `harness new claude <name> --machine machine-b --name <name> -- hello <name>` from `lead`'s
  pane, then waits until `<name>` is active on B.
- `stateOnB(agent)` reads B's `agents_list { includeStopped: true }`.

**Cases (in this order, one fleet):**
1. `it('closes the harness an agent started on B when the agent is closed on A, and keeps the one the person typed into')`:
   1. `lead2` starts `kid2` and `kept2`.
   2. `onB.send('message', { agentId: kept2.id, content: 'hello from the person' })`.
   3. Wait until B's `agent-cleanup.json` `joined` holds `kept2.id` (30 s).
   4. `onA.request('agent_close', { agentId, sessionId, createdAt, mode: 'now' })` for `lead2` gives `{ closed: true }`.
   5. Wait until `kid2` is `stopped` on B (60 s). `kept2` is `active`.
   6. B's log has `[agent-cleanup] closed ${kid2.id.slice(0, 8)}: the harness that started it on another computer was closed.`,
      and no `closed ${kept2.id.slice(0, 8)}`.
   7. A's log has the line `[agent-cleanup] told 1 other computer`, ending there.
2. `it('closes it once B is back when B was off as the agent closed, after one ask of A')`:
   1. `lead3` starts `kid3`.
   2. `await fleet.b.daemon.stop()`.
   3. Close `lead3` on A.
   4. Wait until A's log has `[agent-cleanup] told 0 other computers; 1 out of reach` (60 s).
   5. `await fleet.b.daemon.start()`, then a new client on B.
   6. Wait until `kid3` is `stopped` on B (90 s).
   7. B's log has exactly one line matching `[agent-cleanup] asked 1 other computer which starters stopped: 1 stopped`,
      and the `closed ${kid3.id.slice(0, 8)}` line.
   8. `kept2` is still `active`: B read the file again as it started, and closed nothing new.

- [ ] **Step 1: Write the file and see it fail.**
  - On the branch base, run `git checkout <merge-base with origin/main> -- cli/src`, then the file. Case 1 fails waiting
    for `kid2`, and case 2 fails waiting for A's line.
  - With only Task 7's code undone, run `git checkout <Task 7's code commit>^ -- cli/src/services/agentCleanup.ts`, then
    the file. Case 1 passes, and case 2 fails waiting for `kid3`.
  - Restore both with `git checkout HEAD -- cli/src`.
- [ ] **Step 2: Run it on the branch:** `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/closeAcrossComputers.e2e.ts`.
  It passes.
- [ ] **Step 3: Commit:** `End to end: closing an agent closes what it started on another computer, at once or once that computer is back (#5693)`.

### Task 10: The docs

**Effort:** medium. **Depends on:** Tasks 4 and 7. No test: no behavior changes. One commit.

**Files:** Modify `docs/design/2026-10-11-agent-client.md`, `docs/design/2026-10-15-agent-experience.md`,
`docs/design/2026-10-10-agent-messages.md`.

- [ ] **Step 1:** `agent-client.md`, "Cleaning up", the "With its starter" bullet. It now reads "on any of the person's
  computers", and it describes:
  - a harness here, by the core's row or the ledger;
  - on another computer, one `starter_stopped` per computer (16 at most, 10 s, never retried), which that computer's
    messages service keeps in `agent-cleanup-starters.json` (64, 24 hours);
  - that computer's cleanup closing by its own ledger and joined record, only lines older than the stop;
  - a computer that was off asking once, as its cleanup starts (`starters_live`);
  - the log lines;
  - what still differs: a relay that reconnects without a restart, a harness still installing, and an older CLI
    (`UNKNOWN_ACTION`).

  Also update the line on `messages/service.ts` reading who started what: it now keeps another computer's stops too.
- [ ] **Step 2:** `agent-experience.md`, Part 5, "Clean up across machines": replace "Today each machine's cleanup sees
  only its own." with what #5693 does, in one sentence.
- [ ] **Step 3:** `agent-messages.md`: add `starter_stopped` to the list of requests refused when they do not come from
  the computer they name (the line with `tell`, `started` and `handed`).
- [ ] **Step 4: Commit:** `Docs: harnesses close with their agent across computers (#5693)`.

---

## Verification

### On the MacbookPro (nothing here spawns codex)

- `cd cli && npm run typecheck`.
- The specs, which are all fakes:
  `npx vitest run src/agentClient/deskTab.spec.ts src/lib/newCommand.spec.ts src/agentClient/commands.spec.ts src/agentClient/ledger.spec.ts src/lib/starterStops.spec.ts src/lib/stateWrites.guard.spec.ts src/messages/service.spec.ts src/messages/service.sharedTabs.spec.ts src/services/agentCleanup.spec.ts src/services/agentCleanupProcess.spec.ts src/architecture.spec.ts`.
- The two new end-to-end files and their neighbours, Claude Code only:
  `npx vitest run --config vitest.e2e.config.ts e2e/tabAcrossComputers.e2e.ts e2e/closeAcrossComputers.e2e.ts e2e/agentMessagesAccount.e2e.ts e2e/fleet.e2e.ts`.
  - **Isolation**, from the e2e harness itself (`docs/development.md`, "Isolated end-to-end testing"):
    - two `IsolatedDaemon`s, each under a throwaway home, with its own data folder, port, computer id, machine id, E2EE
      identity and private tmux server;
    - fake engines;
    - one `FakeBackend` on `127.0.0.1` at a random port, which `assertLocalOnly` enforces;
    - test machines `machine-a`/`machine-b` with fake tokens. No account, no person's login.
  - **What a person would see:**
    - an agent in tab `app` on A starts a harness on B, and it is in `app`;
    - with `app` full it is refused, and nothing starts on B;
    - closing the agent on A closes its harness on B within seconds, but not the one the person typed into;
    - with B off, B closes it once it is back, after one ask of A.

### On the Mac Studio, through the leader (these spawn codex)

- **The local gate `cli-core`.** `python3 scripts/local-checks.py --list` over the planned paths names it alone:
  `npm run test:core` in `cli/`, on macOS. It covers `src/services/agentCleanup.ts` and `agentCleanupProcess.ts` at 100%.
  Run `python3 scripts/local-checks.py --run` from a clean tree at the final head, and paste its receipt into the PR body
  before it is ready.
- `e2e/agentClient.e2e.ts`: the local cleanup and #5673's `--tab` flows, which start Codex harnesses.

### On GitHub

- **PR CI.** It runs:
  - the unit suite;
  - `linux-e2e`, with the two new e2e files (the files a PR adds) and the canary `twoAccounts.spike.e2e.ts`, for the
    change under `cli/e2e/harness/`.
- **The full CLI e2e suite** (Actions → CLI end to end → Run workflow, `cli-e2e.yml`) is not needed. The fake desk is off
  unless a test sets it, and the nightly run covers the rest after merge.

### Not run, and why

- **Windows end to end: none.**
  - No harness runs two Windows daemons on one account.
  - The new code is the same TypeScript, which the unit suite covers on PR CI.
  - Its one Windows-specific step, `messagesRpc` over the daemon pipe, is the messages service's own path today.
- **The Desktop: no check needed.** The pane is added by the same `pane.add` through the daemon as #5673's `--tab`,
  which the apps already show. No app code changes. No check needs the user.
- **Against a real backend: none.** The desk and the relay are the backend's as they are, and the fake backend
  reproduces `pane.add`'s rules (Task 8). Production is never used.

### Core review

- `git diff origin/main --stat -- cli/src/core cli/src/architecture.coreFiles.txt` is empty.
- `src/architecture.spec.ts` passes.

### Numbers for the PR body

On the MacbookPro, from a throwaway vitest file in the scratchpad, not committed:
- the time of one B pass (Task 6), with a 20,000-line ledger, 64 stops and 400 live rows;
- the time of one `starters_live` answer (Task 4), with 400 rows listed.

The spec sets no target. These are recorded as measured.

### Proposed workflow

None: PR CI's `linux-e2e` runs these files when a later PR changes them, and the nightly suite runs them every night.

## Decisions on the questions (the leader, 2026-12-18)

1. **A harness on B that the person resumed only to read it** can be closed again when B's cleanup starts again: accepted
   as the spec stands, and listed under Found in the spec and the PR.
2. **Many starters stopping at once while B is off:** a computer found out of reach is skipped by every stop for a
   minute (Task 5, `SKIP_AWAY_MS`); its harnesses get the restart check (Task 7).
