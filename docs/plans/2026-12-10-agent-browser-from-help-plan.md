# Agent browser from its help (#5080) Implementation Plan

> **For agentic workers:** execute this plan as [docs/joining.md](../joining.md) phase 3 says, task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** an agent gets its browser running from `harness browser --help` and the replies alone: any command starts
its own browser, `harness browser stop` stops it, every not-ready reply names its fix, and the Desktop shows Starting at
once and each refusal's own line.

**Architecture:** everything goes through the existing `agent_browser_run` request into the agent browser's own process
(`cli/src/services/agentBrowser.ts`); `cli/src/core/` does not change. Podman gains a fresh measure, the setup cause
and the machine's name (`agentBrowser/podman.ts`); the frame's `browser` carries the cause, the machine and the
platform, which the panel picks its commands by; the per-agent queue (`agentBrowser/browsers.ts`) says when a start has
measured, so a command waits for that only (at most 10 s). The person's Stop writes a `held` mark in
`agent-browser.json` that the agent's commands obey until the person's Start.

**Tech Stack:** TypeScript (CLI, daemon service, backend vocabulary), Vitest; Flutter/Dart (Desktop), flutter_test and
goldens.

**Spec:** [docs/plans/2026-12-10-agent-browser-from-help-design.md](2026-12-10-agent-browser-from-help-design.md)
(approved by Leader01, 2026-12-10). Read it with this plan; its "Decided" section rules every task.

## Global Constraints

- **No file under `cli/src/core/` changes.** No new request name: the agent's start and stop are `agent_browser_run`.
- **Own browser only.** The agent is the pane's (`core.agents.ofPane(pane, ancestors)`); an `agentId` in a `run`
  payload is never read.
- **Harness never runs `podman machine set`, `init`, `rm`, `stop` or an install from an agent's command.** On macOS a
  stopped machine is still started, as today.
- `MEASURE_WAIT_MS = 10_000`. `MIN_MEMORY_BYTES` stays 3 GiB; copy says "3 GB" minimum, "4 GB advised". The CLI's
  `DEFAULT_WAIT_MS` stays 35 s: catch-up (at most 10 s) and the measure (at most 10 s) fit in it, and the core's
  80 s for `agent_browser_run` is longer still.
- Counters: `agent_browser_agent_started`, `agent_browser_agent_stopped`. The person's `agent_browser_started` and
  `agent_browser_stopped` stay. Counters carry no id.
- Log lines are kinds only: no image tag, path, URL, page text, machine name, or id but the agent's; a client-sent id is
  logged only for an agent this service knows (live here).
- A Podman machine name reaches a reply, the frame or a printed command only when it matches
  `^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`; otherwise it is left out and the commands name no machine (the default one).
- Agent-fixable states (`AGENT_FIXABLE`): `needs_setup`, `podman_manual`, `podman_install_failed`, `podman_old`,
  `podman_memory`, `podman_down`, `browser_limit` (spec decision 15). Every other failed state waits for the person's
  Retry or Start. An agent's retry never runs setup: it installs nothing and makes no machine.
- Exit codes: `HELD` 4, `STOPPED_BY_AGENT` 4 (`Browser stopped.`, the agent's other commands its own stop ended),
  `harness browser stop` 0 (`Browser stopped.`), `harness browser start` 2 (usage), every not-ready or readying reply 1.
- The frame's `browser` carries `platform` (`darwin` | `linux`) beside `cause` and `machine`, with a failed state only,
  to the person's own Desktops only (the frame's reach today). `agent_browser_available` answers neither `machine` nor
  `platform`, and the agent's `NOT_READY` reply carries no `platform` (the CLI runs on the browser's computer).
- Ken's word, quoted wherever decision 4 of the browser-from-chat design changes: "The agent does it all, with no switch
  to turn on first: it may start and stop **its own** browser." (issue #5080, "Decided with Ken (2026-12-10)").
- Derived, not new: the CLI prints only its own platform's fix (it runs on the daemon's computer; the help's rule); every
  first start drops a cached failure and keeps a cached `ready` (the Goal "a start or retry measures Podman again");
  the Desktop's Starting ends after `BrowserStream.openTimeout` when no frame comes, as Stopping does; a failed frame
  with no `platform` (an older daemon) shows today's line and no command; the panel's Linux `podman_memory` line names
  the computer, as its other lines do, and drops "Ask your person" (the panel's reader is the person); a state with no
  command shows no "or ask the agent to do it".
- Platforms: macOS and Linux. Windows keeps `NOT_ON_WINDOWS` and the CLI's Windows line.
- Tests never run the real Podman, never touch `~/.harness`, and never use port 18473: specs use `fakePodman.ts` or the
  rigs in each spec, the e2e its own fake script. A command an e2e reads from a reply runs through the fake's absolute
  path, never `PATH`.
- Copy: short, buttons 1-2 words (AGENTS.md). Every commit ends with
  `Harness-Agent: Builder10 (builder, Claude Code, tab 8d84c1)` and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- A task with a red test commits it alone first (joining.md, Role: implementer).

## Review Focus

1. **An agent's retry of a setup failure (`podman_manual`, `podman_install_failed`, `needs_setup`) installs nothing and
   makes no machine.** The
   person's Retry may run setup; the agent's never does. Test: Task 9, "an agent's retry runs no setup".
2. **A machine name that is not a plain name never reaches a command line** the agent may paste into a shell, nor the
   frame. Tests: Task 2, "a machine name that is not a plain name is never given"; Task 14, "a machine that is not a
   plain name is dropped".
3. **The person's Stop that arrives while an agent's start waits for catch-up wins:** off, held, nothing counted. Test:
   Task 8, "the person's Stop during the agent's catch-up wins".
4. **The machine name never leaves through `agent_browser_available`,** which answers any asker. Test: Task 9,
   "available carries no machine and no platform".
5. **After a setup failure, the agent that fixed Podman sees its next fix,** not the stale setup line. Test: Task 4, "a
   fresh measure replaces a setup failure".

---

## Tasks

Effort and dependencies at a glance (a dependency marked *file* is a shared file, not shared behavior):

| # | Task | Effort | Depends on |
|---|---|---|---|
| 1 | Counters in the backend's list and its CLI copy | medium | — |
| 2 | Podman: a fresh measure, the setup cause, the machine's name, its platform | xhigh | — |
| 3 | The hold in the state file, moved with the pane, gone at a purge | xhigh | — |
| 4 | Browsers: fresh starts, `measured`, cause, machine and platform in the state | xhigh | 2, 3 (*file*) |
| 5 | The image build's log lines | medium | — |
| 6 | Notices: the agent's own stop clears the ready mark | high | — |
| 7 | Service: the person's Stop holds; the person's Start, Stop and refusals logged | xhigh | 3 |
| 8 | Service: the agent's own stop and start, `HELD`, `STOPPED_BY_AGENT`, its counters | xhigh | 1, 6, 7 |
| 9 | Service: the command waits for the measure; fixable states retry; the reply's facts | xhigh | 4, 8 |
| 10 | CLI: `stop`, `start`'s usage line, the help per platform | high | — |
| 11 | CLI: each reply's line and fix | high | 10 (*file*) |
| 12 | e2e: the fake Podman's not-ready modes and the agent's own path | xhigh | 9, 11 |
| 13 | Decision 4 of the browser-from-chat design, and the real-Podman e2e's lines | medium | 9, 11 |
| 14 | Desktop model: `cause`, `machine` and `platform` | high | — |
| 15 | Desktop panel: Starting at once, each refusal's line | high | — |
| 16 | Desktop panel: each failure's fix, by platform | high | 14, 15 (*file*) |

Longest chain: 3 → 7 → 8 → 9 → 12 (five tasks).

---

### Task 1: Counters in the backend's list and its CLI copy

The backend's list is `backend/src/types/productUsage.ts`; `cli/src/lib/productUsageContract.ts` is its byte-for-byte
copy (`backend/src/lib/productUsage.test.ts`, "keeps the client and server vocabulary identical"). An older backend
refuses a whole report with a counter it does not know, so the backend deploys before the CLI release that counts these
(docs/product-measurement.md, Rollout). Task 8 counts them, so this task goes first, in this same pull request
(Leader01); the release goes backend, then CLI.

**Files:** Modify `backend/src/types/productUsage.ts`, `cli/src/lib/productUsageContract.ts` (the same edit),
`backend/src/lib/productUsage.test.ts`. **Depends on:** none. **Effort:** medium.

**Interfaces:** Produces `'agent_browser_agent_started' | 'agent_browser_agent_stopped'` in `ProductUsageMetric`.

- [ ] **Step 1: Red test.** In `productUsage.test.ts`, beside "names the browser-from-chat counters":

```ts
it('names the agent\'s own browser start and stop (#5080)', () => {
  const metrics = new Set<string>(PRODUCT_USAGE_METRICS)
  for (const m of ['agent_browser_agent_started', 'agent_browser_agent_stopped']) expect(metrics.has(m), m).toBe(true)
})
```

Run `cd backend && npm test -- src/lib/productUsage.test.ts`: FAIL on `agent_browser_agent_started`. Commit it alone.
- [ ] **Step 2:** Append both names to `PRODUCT_USAGE_AGENT_BROWSER_METRICS` after `'agent_browser_stopped'` in both
  files, and its comment: "the agent's own start and stop (`harness browser`, #5080)".
- [ ] **Step 3:** Run the same command: PASS, the identity test included. Commit.

---

### Task 2: Podman: a fresh measure, the setup cause, the machine's name, its platform

**Files:** Modify `cli/src/services/agentBrowser/podman.ts`, `podman.spec.ts`, `setup.spec.ts` (its `satisfies Podman`
fake gains `machineName`, `platform` and `cause`). **Depends on:** none. **Effort:** xhigh (a shared promise; a name
that ends up in a shell command).

**Interfaces (Produces):**
- `export type SetupCause = 'no_podman' | 'no_machine' | 'wont_start'`
- `Availability`'s needs_setup becomes `{ state: 'needs_setup'; cause: SetupCause; ownMachine?: true }`
  (`ownMachine` set exactly when `cause` is `wont_start`, as today).
- `new PodmanError(state, message, output?, setupCause?: SetupCause)`, `readonly setupCause?: SetupCause`. Not named
  `cause`: that is `Error.cause`, which `errorKind` walks.
- `Podman.available(fresh?: 'always' | 'unlessReady'): Promise<Availability>`:
  - none: as today, any cached answer under 60 s, settled or not;
  - `'unlessReady'`: a settled cached answer other than `ready` (a failure, `stopped`, a rejection) is dropped;
  - `'always'`: any settled cached answer is dropped;
  - a measure in flight is always shared.
- `Podman.machineName(): string | null`: on darwin, the connection when Harness runs its own machine, else the
  `Name` of the `Default: true` listing (or the only listing) from the last `machine list` the measure ran; null on
  Linux, before any listing, or for a name that fails the Global Constraints pattern.
- `Podman.platform: NodeJS.Platform`: the platform it was made for (`deps.platform ?? process.platform`), so a spec's
  fake Podman and the frame agree.

- [ ] **Step 1: Red tests** in `podman.spec.ts` (the file's fake and `createPodman({ resolve, platform, now })`):

```ts
it('a fresh measure drops a settled answer, and two at once share one', async () => {
  fake.reply('info --format json', info({ memTotal: 2 * GiB }))
  const podman = found('linux')
  expect(await podman.available()).toEqual({ state: 'podman_memory' })
  fake.reply('info --format json', info({ memTotal: 8 * GiB, hangMs: 200 }))
  expect(await podman.available()).toEqual({ state: 'podman_memory' })          // cached
  const [a, b] = await Promise.all([podman.available('always'), podman.available('always')])
  expect([a, b]).toEqual([{ state: 'ready' }, { state: 'ready' }])
  expect(infoCalls()).toBe(2)                                                    // one measure for both
})
it('unlessReady keeps a cached ready and measures a cached failure again', ...)  // ready: 1 info call; podman_old then fixed: 2
it('needs_setup names its cause', ...)    // no path: no_podman; darwin, info fails, `machine list` []: no_machine;
                                          // a start that fails, then available(): { cause: 'wont_start', ownMachine: true }
it('the machine on macOS is the connection, or the default listing\'s name; podman_memory lists once; Linux has none', ...)
  // darwin, info memTotal 2 GiB, `machine list` [{Name:'other'},{Name:'podman-machine-default',Default:true}]:
  //   available() → podman_memory, machineName() === 'podman-machine-default', exactly one `machine list` call;
  // useConnection('harness') → machineName() === 'harness'; platform linux → null, and no `machine list` call
it('a machine name that is not a plain name is never given', ...)
  // listings named 'a;rm -rf ~', '-x', 'é', 'a'.repeat(65) → machineName() === null each
it('a missing podman throws needs_setup with setupCause no_podman', ...)   // run() and spawn()
it('names the platform it was made for', ...)   // found('linux').platform === 'linux'; darwin likewise
```

Run `cd cli && npx vitest run src/services/agentBrowser/podman.spec.ts`: FAIL (no `fresh`, no `cause`, no
`machineName`, no `platform`). Commit them alone.
- [ ] **Step 2: Implement** in `podman.ts`. The cache keeps `{ at, answer, settled?: Availability | 'rejected' }`, set
  when the promise settles. `measure()` on darwin records the default machine's name from each listing it reads, and
  when `info` answers `podman_memory` it lists the machines once more for the name (a failed listing leaves it null and
  the answer stands). `startMachine`'s `needs_setup` carries `'wont_start'`; `run`/`spawn` without a path carry
  `'no_podman'`. Update `setup.spec.ts`'s fake to the new `Availability`, `machineName` and `platform`.
- [ ] **Step 3:** Run `npx vitest run src/services/agentBrowser/podman.spec.ts src/services/agentBrowser/setup.spec.ts`
  and `npm run typecheck`: PASS. Commit.

---

### Task 3: The hold in the state file, moved with the pane, gone at a purge

**Files:** Modify `cli/src/services/agentBrowser/stateFile.ts`, `browsers.ts` (`move`, `remove`), `browsers.spec.ts`,
`stateFile.spec.ts`. **Depends on:** none. **Effort:** xhigh (stored data under two queues).

**Interfaces (Produces):** `BrowserStateData.held?: Record<string, true>`: "the agents whose person's Stop holds their
browser off until their Start (services/agentBrowser.ts); absent in a file from before 2026-12-10". `move(from, to)`
moves `held[from]` to `held[to]` with the entry; `remove(agentId)` deletes `held[agentId]`.

- [ ] **Step 1: Red tests** in `browsers.spec.ts` (its `rig()`; the state written as the existing move specs do):

```ts
it('a move takes the hold to the new agent and clears it from the previous one', async () => {
  // state: browsers.a1 entry, held: { a1: true }
  expect(await r.browsers.move('a1', 'b1')).toBe(true)
  expect(r.state.read().held).toEqual({ b1: true })
})
it('a move that does not happen moves no hold', ...)        // b1 has its own entry: held stays { a1: true }
it('a delete removes the agent\'s hold', ...)               // held { a1: true, a2: true }; delete a1 → { a2: true }
```

and in `stateFile.spec.ts`: a file with `held` reads back with it; a file without it reads `held` undefined. Run
`cd cli && npx vitest run src/services/agentBrowser/browsers.spec.ts src/services/agentBrowser/stateFile.spec.ts`:
FAIL. Commit alone.
- [ ] **Step 2: Implement:** the field and its comment in `stateFile.ts`; in `move`'s `state.update`, beside `on`, move
  `held` (no generation check: a destination Stop during the move sets its own hold anyway); in `remove`, delete it.
- [ ] **Step 3:** Run the same: PASS. Commit.

---

### Task 4: Browsers: fresh starts, `measured`, cause, machine and platform in the state

**Files:** Modify `cli/src/services/agentBrowser/browsers.ts`, `browsers.spec.ts`. **Depends on:** 2, 3 (file).
**Effort:** xhigh (the queue and its generations).

**Interfaces:**
- Consumes: Task 2's `available(fresh)`, `machineName()`, `platform`, `PodmanError.setupCause`, `SetupCause`.
- Produces:
  - `BrowserState = { state; step?; error?; cause?: SetupCause; machine?: string; platform?: 'darwin' | 'linux' }`:
    `cause` only with failed `needs_setup`, `machine` with any failed state while `podman.machineName()` is not null,
    `platform` with any failed state when `podman.platform` is `darwin` or `linux` (spec decision 15). The frame
    carries all three; the panel picks its commands by `platform`.
  - `start(agentId: string, options?: { fresh?: true }): Promise<void>`: fresh measures with `'always'`, else
    `'unlessReady'`.
  - `retry(agentId)`: its start (not its setup path) is fresh.
  - `measured(agentId: string): Promise<void>`: settles once the agent's newest start has measured Podman and set the
    state that follows (`starting`, or the failure), or has ended without measuring (superseded, setup running, after
    setup); at once when none is queued.

- [ ] **Step 1: Red tests** in `browsers.spec.ts`:

```ts
it('a start measures unless the cached answer was ready; a fresh start always measures', ...)
  // r.podman.available called with 'unlessReady' by start(), with 'always' by start(id, { fresh: true }) and retry()
it('measured settles after the measure, never after the image or the container', async () => {
  const image = deferred<string>(); r.image.mockReturnValue(image.promise)
  void r.browsers.start('a1')
  await r.browsers.measured('a1')
  expect(label(r.browsers.state('a1'))).toBe('starting')
  expect(r.containers.start).not.toHaveBeenCalled()
})
it('measured settles with the failure shown, cause, machine and platform with it', ...)
  // darwin, available → { state: 'needs_setup', cause: 'no_machine' }, machineName → 'podman-machine-default':
  // state === { state: 'failed', error: 'needs_setup', cause: 'no_machine', machine: 'podman-machine-default',
  //   platform: 'darwin' } and the frame (`changed`) is told once
it('platform is linux on Linux, absent on another platform and on a state that is not failed', ...)
  // linux podman_memory → { state: 'failed', error: 'podman_memory', platform: 'linux' }; win32 → no platform;
  // starting → no platform
it('measured settles at once with nothing queued, and for a start a stop superseded', ...)
it('a fresh measure replaces a setup failure', ...)                                   // Review Focus 5
  // setup.run rejects podman_manual → a1 shows failed/podman_manual; then available → needs_setup/no_machine;
  // start('a1', { fresh: true }) → failed/needs_setup with cause no_machine, and setup.run called once only
```

Run `cd cli && npx vitest run src/services/agentBrowser/browsers.spec.ts`: FAIL. Commit alone.
- [ ] **Step 2: Implement.** `launch` takes `fresh`; `podmanUp(fresh)` throws `new PodmanError(state, …, undefined,
  availability.cause)` for needs_setup; after the measure (passed or failed), a `setupShown` that is `failed` is
  dropped so the measure's outcome shows; `needsSetup(agentId, cause)`; `fail(agentId, error, kind?, cause?)` adds
  `machine` from `podman.machineName()` and `platform` from `podman.platform`; `set` compares `cause`, `machine` and
  `platform` too. `measured` keeps one deferred per agent, made in `start`, settled in `launch` right after `podmanUp`'s measure or in its `finally`, and by `forget`.
- [ ] **Step 3:** Run the same: PASS. Commit.

---

### Task 5: The image build's log lines

**Files:** Modify `cli/src/services/agentBrowser/image.ts`, `image.spec.ts`. **Depends on:** none. **Effort:** medium.

**Interfaces (Produces):** `ensureImage(podman, now: Date, log, clock: () => number = Date.now)`. Lines:
`agent browser: image build started`, `agent browser: image built in <s> s`,
`agent browser: image build failed after <s> s · <kind>` (`<s>` = `Math.round(ms / 1000)`, `<kind>` =
`errorKind(error)`), `agent browser: image prune failed · <kind>`. No tag in any line.

- [ ] **Step 1: Red tests** in `image.spec.ts`: with a clock that reads 0 then 42_000, a build that succeeds logs
  `['agent browser: image build started', 'agent browser: image built in 42 s']`; one that fails logs
  `'agent browser: image build failed after 42 s · PodmanError IMAGE_FAILED'`; no logged line contains
  `harness-browser:`. Change "a failed background build is logged" to the new lines. Run
  `cd cli && npx vitest run src/services/agentBrowser/image.spec.ts`: FAIL. Commit alone.
- [ ] **Step 2: Implement** in `buildOnce`: the start line right before `build`, the end or failure line after it,
  the prune's own failure line.
- [ ] **Step 3:** Run the same: PASS. Commit.

---

### Task 6: Notices: the agent's own stop clears the ready mark

Decision 12: the ready line is typed for every start, the agent's too. Today only the person's Stop clears `told`.

**Files:** Modify `cli/src/services/agentBrowser/notices.ts`, `notices.spec.ts`. **Depends on:** none. **Effort:** high.

**Interfaces (Produces):** `Notices.stoppedByAgent(agentId: string): void`: clears the agent's `told` mark and takes
back a ready line on its way, with no stop line after it, whether or not the core already wrote it. Types nothing.

- [ ] **Step 1: Red tests** in `notices.spec.ts`: after a ready line written (mark set), `stoppedByAgent` then `ready`
  types the ready line again; `stoppedByAgent` while a ready line waits cancels it and types no stop line, also when
  the core reports it `delivered` after the take-back; `stoppedByAgent` with no mark types nothing. Run
  `cd cli && npx vitest run src/services/agentBrowser/notices.spec.ts`: FAIL. Commit alone.
- [ ] **Step 2: Implement** with `clearMark` and `takeBack(line, 'stopped', false)`. Update the file's header: "the
  ready line once per start, the person's or the agent's".
- [ ] **Step 3:** Run the same: PASS. Commit.

---

### Task 7: Service: the person's Stop holds; the person's Start, Stop and refusals logged

**Files:** Modify `cli/src/services/agentBrowser.ts`, `agentBrowser.spec.ts`. **Depends on:** 3. **Effort:** xhigh.

**Interfaces (Produces, in `agentBrowser.ts`):**
- `setOn(agentId: string, on: boolean, by: 'person' | 'agent'): 'changed' | 'same' | 'held'`. This task: `by: 'person'`
  — on sets `on` and deletes `held`; off deletes `on` and sets `held`. Both mark `adopted`, as today. Task 8 adds the
  agent's branch.
- `isHeld(agentId: string): boolean` (false when the file cannot be read).
- `forget(agentId)` also deletes `held`.
- Log lines: `agent browser <id>: start by person`, `agent browser <id>: stop by person`,
  `agent browser <id>: start refused <CODE>` for a live agent, `agent browser: start refused <CODE>` otherwise.

- [ ] **Step 1: Red tests** in `agentBrowser.spec.ts` ("the person's Start and Stop"):

```ts
it('the person\'s Stop holds the browser; their Start lifts the hold', ...)
  // Start a1 → savedState().held undefined; Stop → held { a1: true }, on {}; Start → held {}, on { a1: true }
it('a purge of an agent with no entry drops its hold', ...)
it('the person\'s Start, Stop and refusals are logged by kind, with the id of a live agent only', ...)
  // lines: 'agent browser a1: start by person', 'agent browser a1: stop by person',
  // 'agent browser: start refused NOT_OWNER' (SHARE_GUEST asking for 'x\ny'), 'agent browser: start refused NOT_RUNNING',
  // 'agent browser kim: start refused NOT_ALLOWED'; no line contains 'x\ny'
```

Run `cd cli && npx vitest run src/services/agentBrowser.spec.ts -t "person"`: FAIL. Commit alone.
- [ ] **Step 2: Implement** `setOn`'s person branch, `isHeld`, `forget`, the log lines (each refusal of
  `agent_browser_start`, its catch-up answer included).
- [ ] **Step 3:** Run `npx vitest run src/services/agentBrowser.spec.ts`: PASS (every earlier person's spec too).
  Commit.

---

### Task 8: Service: the agent's own stop and start, `HELD`, `STOPPED_BY_AGENT`, its counters

**Files:** Modify `cli/src/services/agentBrowser.ts`, `agentBrowser.spec.ts`, `agentBrowser/toolServers.ts` (`ToolFailure`
and `end`'s `why` gain `'STOPPED_BY_AGENT'`; a type only, its answer path is today's). **Depends on:** 1, 6, 7. **Effort:**
xhigh (who may act on which browser).

**Interfaces:**
- Consumes: Task 1's counters, Task 6's `stoppedByAgent`, Task 7's `setOn`/`isHeld`.
- Produces:
  - `setOn(…, by: 'agent')`: on returns `'held'` and writes nothing while `held` is set, else sets `on`; off deletes
    `on` and leaves `held`.
  - `turnOn(agentId: string, by: 'person' | 'agent'): Promise<Reply>`: the person's Start body after its own checks,
    now shared: the `pendingStarts` intent, catch-up (`followed()`), live, not a guest's, `setOn(…, true, by)`, the
    counter on `'changed'` (`agent_browser_started` or `agent_browser_agent_started`), `start by <by>`, `startFor`.
    `{ ok: true }` or the refusal; the agent's `'held'` answers `{ error: 'HELD' }`.
  - `agent_browser_run`, in order after today's `LOCAL_ONLY`, `NO_AGENT`, `NOT_ALLOWED`:
    1. `command === 'stop'` (args an object, as every command): `pendingStarts.delete`, end the agent's running and
       waiting commands with `toolServers.end(agentId, 'STOPPED_BY_AGENT')` (each answers
       `{ error: 'STOPPED_BY_AGENT' }`, spec decision 15), `notices.stoppedByAgent`, `setOn(…, false, 'agent')`,
       `browsers.stop` as the person's Stop does, `agent_browser_agent_stopped` on `'changed'`,
       `agent browser <id>: stop by agent`; answers `{ ok: true }`, or the state file's named error after still
       stopping the browser.
    2. Off (no state, not `attached`) and held: `agent browser <id>: held`, `{ error: 'HELD' }`.
    3. Off and not held: `turnOn(agentId, 'agent')`; superseded while it waited for catch-up: `HELD` when held now,
       else `SERVICE_UNAVAILABLE` (asked again, it starts). Then `notReady(browsers.state(agentId))` (Task 9 makes it
       wait for the measure).
    4. `attached` with no state yet (its start still queued): `notReady(undefined)`, which reads `starting`.
    5. Otherwise as today. `OFF` is answered no more.
  - The file's header: the paragraph "Only the agent's person turns its Browser on and off" and "A command never starts
    or stops a browser" rewritten to: any command starts the agent's own browser, `stop` stops it, the person's Stop
    holds until their Start (#5080, Ken's word quoted).

- [ ] **Step 1: Red tests** in "the agent's commands" (`commands()`, `PANES`: `%7` a1, `%8` a2, `%9` kim the guest):

```ts
it('a command on an off browser starts the agent\'s own, counts it once, and answers starting', async () => {
  const count = vi.fn(); const c = await commands({ count })
  const [x, y] = await Promise.all([c.run('snapshot', {}, { pane: '%8' }), c.run('snapshot', {}, { pane: '%8' })])
  expect(x).toEqual({ error: 'NOT_READY', state: 'starting' }); expect(y).toEqual(x)
  expect(turnedOn()).toEqual({ a1: true, a2: true })
  expect(count.mock.calls.filter(([m]) => m === 'agent_browser_agent_started')).toHaveLength(1)
})
it('stop turns off the agent\'s own browser only, keeps its profile and holds nothing', ...)
  // a2 started; run('stop', {}, { pane: '%8' }) → { ok: true }; a1 stays ready; `rm --force --time 10 harness-browser-a2`
  // asked, no `volume rm`; held undefined; agent_browser_agent_stopped once; a second stop → { ok: true }, no count
it('an agentId in the payload is ignored: an agent cannot start or stop another agent\'s browser', ...)
  // from %8 with { agentId: 'a1' }: stop stops a2's only; snapshot starts a2's only
it('a guest\'s agent is refused before anything starts', ...)            // %9 snapshot and stop → NOT_ALLOWED, nothing asked
it('after the person\'s Stop the agent\'s commands answer HELD until the person\'s Start', ...)
  // a1 Stop → run('snapshot') → { error: 'HELD' } and no `create`; run('stop') → ok, held stays; Start → ready
it('the agent\'s own stop types no stop line, and its next start types the ready line again', ...)
it('the agent\'s own stop answers its other running and waiting commands STOPPED_BY_AGENT', ...)
  // a2 ready, a `wait` held in the tool server and a second command queued behind it; run('stop') from %8 →
  // both answer { error: 'STOPPED_BY_AGENT' }; the person's Stop still answers them STOPPED
it('the person\'s Stop during the agent\'s catch-up wins', ...)                          // Review Focus 3
  // followed held open; agent's snapshot waits; person's Stop; release → { error: 'HELD' }, on {}, no agent_started
it('the agent\'s start and stop are logged by kind', ...)
  // 'agent browser a2: start by agent', 'agent browser a2: stop by agent', 'agent browser a1: held'
```

Rewrite "off, starting, setting up and each failed state answer by name, and start nothing" and the `OFF` line of "the
pane gives the agent" to the new answers. Run `cd cli && npx vitest run src/services/agentBrowser.spec.ts`: FAIL.
Commit alone.
- [ ] **Step 2: Implement** as the Interfaces say; the person's `agent_browser_start` keeps `mayOpenBrowser` and its
  failed-browser retry, then calls `turnOn(agentId, 'person')`.
- [ ] **Step 3:** Run the same: PASS. Commit.

---

### Task 9: Service: the command waits for the measure; fixable states retry; the reply's facts

**Files:** Modify `cli/src/services/agentBrowser.ts`, `agentBrowser.spec.ts`. **Depends on:** 4, 8. **Effort:** xhigh
(a bounded wait across the queue).

**Interfaces:**
- Consumes: Task 4's `start(id, { fresh: true })`, `measured`, `BrowserState.cause`/`machine`; Task 8's run order.
- Produces:
  - `const MEASURE_WAIT_MS = 10_000`; `AgentBrowserOptions.measureWaitMs?: number` (specs only).
  - `const AGENT_FIXABLE: ReadonlySet<string>` (Global Constraints).
  - The `NOT_READY` reply: `{ error: 'NOT_READY', state: string, step?: 'installing' | 'starting_podman' | 'building' |
    'checking_podman', cause?: SetupCause, machine?: string }`, never `platform`: `state` as today (the failure's
    name, `setup`, `starting`); `step` with `setup`, and `checking_podman` with `starting` when the measure outlasts the wait.
  - After the agent's start (Task 8 step 3) and the agent's retry: wait for `browsers.measured(agentId)`, at most
    `measureWaitMs`, ended early by `closed`, its timer cleared; timed out → `{ error: 'NOT_READY', state: 'starting',
    step: 'checking_podman' }`; else `notReady(browsers.state(agentId))`. It never waits for the machine's start, the
    image or the container.
  - Failed in `AGENT_FIXABLE` (`podman_install_failed` included): `agent browser <id>: retry by agent (<state>)`, `browsers.start(agentId, { fresh: true })`
    — never `browsers.retry`, whose path for a setup failure runs setup — then the wait above. Any other failed state:
    `notReady`, no retry.
  - The person's Start on a failed browser and their Retry use `browsers.retry`, fresh since Task 4.
  - `agent_browser_available` answers `{ state }`, plus `ownMachine` for needs_setup, as today, and nothing more: no
    `machine`, no `platform`.

- [ ] **Step 1: Red tests** in "the agent's commands" (fake `info`/`machine list` replies; `measureWaitMs: 200`):

```ts
it('a start answers the measure\'s failure with its cause and machine in one call', ...)
  // darwin Podman, info 2 GiB, Default listing 'podman-machine-default':
  // → { error: 'NOT_READY', state: 'podman_memory', machine: 'podman-machine-default' }
it('a measure past the wait answers checking_podman, and the next command reads its answer', ...)
  // info hangs 1 s → { error: 'NOT_READY', state: 'starting', step: 'checking_podman' }; then → podman_memory
it('a command never waits on the image build, and answers its step', ...)
  // `images` [] and `build` hangs: first → starting; next → { error: 'NOT_READY', state: 'setup', step: 'building' }
it('each fixable state retries with a fresh measure; the others answer and build nothing', ...)
  // for each of AGENT_FIXABLE, podman_install_failed included: fixed in the fake → starting, `info` asked again,
  // 'retry by agent (<state>)' logged; image_failed: answered twice with one `build` call in all;
  // profile_unwritable: no new `create`; state_unreadable: answered, nothing measured
it('an agent\'s retry runs no setup', ...)                                              // Review Focus 1
  // for podman_manual and podman_install_failed: setup.run spied, the state shown, Podman then found with no machine
  // → needs_setup/no_machine, setup.run never called by the command, no `machine init` asked, no installer fetched
it('available carries no machine and no platform', ...)                                 // Review Focus 4
  // darwin, 2 GiB → agent_browser_available === { state: 'podman_memory' } exactly; the agent's reply has no platform
```

Run `cd cli && npx vitest run src/services/agentBrowser.spec.ts`: FAIL. Commit alone.
- [ ] **Step 2: Implement** as the Interfaces say.
- [ ] **Step 3:** Run the same and `npm run typecheck`: PASS. Commit.

---

### Task 10: CLI: `stop`, `start`'s usage line, the help per platform

**Files:** Modify `cli/src/agentClient/browserArgs.ts`, `browserArgs.spec.ts`, `browser.ts`, `browser.spec.ts`.
**Depends on:** none (a fake daemon in the spec). **Effort:** high.

**Interfaces (Produces):**
- `export const START_USAGE = 'Any command starts your browser: harness browser --help'`, replacing `START_STOP_USAGE`.
- `parseBrowserArgs`: `start` → `{ usage: START_USAGE }`; `stop` → `{ command: 'stop', args: {} }`; `stop <anything>`
  → `{ usage: 'Usage: harness browser stop' }`.
- `browserHelp(platform: NodeJS.Platform = process.platform): string`. Its preamble, macOS:

```
Your browser: a Chrome your person can also see and use. Any command starts it when it is off;
harness browser stop turns it off. If your person stopped it, ask them to start it.
Before the first start:
  Podman 4.6 or newer. Install it with `brew install podman` (or the installer from podman.io), then
  `podman machine init --memory 4096` and `podman machine start`.
  Its machine needs 3 GB of memory, 4 GB advised. To give it more, run `podman ps` first: if anything runs,
  ask your person, since stopping the machine stops it. Then
  `podman machine stop && podman machine set --memory 4096 && podman machine start`.
  The first start builds the browser's image: about 3 minutes.
```

  Linux: the same first three lines, then `  Podman 4.6 or newer. This needs an admin password: ask your person to run
  `sudo apt install podman`` / `  (or `sudo dnf install podman`) in their own terminal. Never ask for their password.` /
  `  If it gives no 4.6 or newer, ask your person.` / the image line.
  Then every tool, as today, and the 75 s line last.
- `browserCommand`: `browserHelp(deps.platform)`; a `stop` answered `{ ok: true }` prints `Browser stopped.` to
  stdout, exit 0. The file's header: "It starts its own browser with any command and stops it with `stop`".

- [ ] **Step 1: Red tests.** `browserArgs.spec.ts`: "start is the usage line that says any command starts it"
  (`START_USAGE` exact, `call('start')`), "stop is a call" (`{ command: 'stop', args: {} }`; `stop now` → its usage),
  "the help says what the first start needs, for this platform" (darwin has `brew install podman` and
  `podman machine set --memory 4096`, not `sudo apt`; linux the reverse; both have "about 3 minutes" and every tool
  once). `browser.spec.ts`: "--help prints this platform's help" (`browserHelp('darwin')`), "start exits 2 with its
  usage and opens no daemon", "stop asks the daemon and prints Browser stopped." (request
  `{ type: 'agent_browser_run', payload: { pane: '%7', ancestors: [...], command: 'stop', args: {} } }`, exit 0).
  Run `cd cli && npx vitest run src/agentClient/browserArgs.spec.ts src/agentClient/browser.spec.ts`: FAIL. Commit
  alone.
- [ ] **Step 2: Implement.** The preamble is a function of the platform; the tool lines are unchanged.
- [ ] **Step 3:** Run the same: PASS. Commit.

---

### Task 11: CLI: each reply's line and fix

**Files:** Modify `cli/src/agentClient/browser.ts`, `browser.spec.ts`. **Depends on:** 10 (file). **Effort:** high.

**Interfaces:**
- Consumes: Task 9's `NOT_READY` reply.
- Produces: `notReadyLine(reply: Record<string, unknown>, platform: NodeJS.Platform): string`. `<m>` below is
  `` ` ${machine}` `` when the reply carries `machine`, else nothing. Commands are printed between backticks, as the
  help does. A state with no line below, or a cause it does not know, prints today's `NOT_READY` line.

| Reply | macOS | Linux |
|---|---|---|
| `setup` + `starting_podman` | `Starting Podman. Run this command again.` | same |
| `setup` + `building` | `Building the image (first time, about 3 min). Run this command again.` | same |
| `setup`, `installing` or none | `Browser is being set up. Run this command again.` | same |
| `starting` + `checking_podman` | `Checking Podman. Run this command again.` | same |
| `starting` | `Browser is starting. Run this command again.` | same |
| `podman_memory` | ``Podman's machine has less than 3 GB of memory; the browser needs 3 GB (4 GB advised). Run `podman ps`: if anything runs, ask your person first. Then: `podman machine stop<m> && podman machine set --memory 4096<m> && podman machine start<m>`, and run this again.`` | `This computer has less than 3 GB for Podman; the browser can't run here. Ask your person.` (no command) |
| `needs_setup` + `no_podman` | ``Podman isn't installed. Run `brew install podman && podman machine init --memory 4096 && podman machine start`, then run this again.`` | ``Podman isn't installed. This needs an admin password: ask your person to run `sudo apt install podman` (or `sudo dnf install podman`) in their own terminal. Never ask for their password. If it gives no 4.6 or newer, ask your person. Then run this again.`` |
| `needs_setup` + `no_machine` | ``Podman has no machine. Run `podman machine init --memory 4096<m> && podman machine start<m>`, then run this again.`` | — |
| `needs_setup` + `wont_start` | ``Podman's machine won't start. Run `podman machine start<m>` and read its error; ask your person if it needs them.`` | — |
| `podman_manual`, `podman_install_failed` | ``Install Podman yourself: `brew install podman`. Then run this again.`` | ``Podman needs installing. This needs an admin password: ask your person to run `sudo apt install podman` (or `sudo dnf install podman`) in their own terminal. Never ask for their password. If it gives no 4.6 or newer, ask your person. Then run this again.`` |
| `podman_old` | ``Podman is older than 4.6. If Homebrew installed it: `brew upgrade podman`; otherwise ask your person to install the newer one from podman.io. Then run this again.`` | ``Podman is older than 4.6. This needs an admin password: ask your person to run `sudo apt install podman` (or `sudo dnf install podman`) in their own terminal. Never ask for their password. If it gives no 4.6 or newer, ask your person. Then run this again.`` |
| `podman_down` | ``Podman's machine runs but isn't answering. Restarting it stops what runs on it: run `podman ps`; if anything runs, ask your person first. Then: `podman machine stop<m> && podman machine start<m>`, and run this again.`` | ``Podman isn't answering. `podman info` shows why. Then run this again.`` |
| `browser_limit` | `Too many browsers run on this computer for its memory. Ask your person to stop one, then run this again.` | same |
| `image_failed` | `The browser's image didn't build. Ask your person to press Retry or Start in your Browser.` | same |
| `profile_unwritable`, `proxy_failed`, `device_failed`, `browser_stopped` | today's line, then `. Ask your person to press Retry or Start in your Browser.` | same |
| `state_unreadable` | `Harness can't read its browser data. Ask your person.` | same |

- `REFUSED` gains `HELD: ['Your person stopped your browser. Ask them to start it: Browser in your chat.', EXIT.stopped]`,
  `SERVICE_UNAVAILABLE: ["Browser didn't answer. Try again.", EXIT.failed]` and
  `STOPPED_BY_AGENT: ['Browser stopped.', EXIT.stopped]`; `OFF` stays for an older daemon. An error that is a not-ready state's name in upper case (the state file at the agent's start or stop) prints that
  state's line, exit 1.

- [ ] **Step 1: Red tests** in `browser.spec.ts`: `it.each` over every row (platform darwin and linux, with and
  without `machine: 'podman-machine-default'`): exact stderr and exit 1; "HELD exits 4 with the line that names the
  person"; "SERVICE_UNAVAILABLE says try again"; "STOPPED_BY_AGENT prints Browser stopped. and exits 4";
  "STATE_UNREADABLE prints the state's line"; "Linux podman_memory names no command"; "a reply with an unknown
  cause prints today's line". Run `cd cli && npx vitest run src/agentClient/browser.spec.ts`: FAIL. Commit alone.
- [ ] **Step 2: Implement** `notReadyLine` beside `NOT_READY` in `browser.ts`.
- [ ] **Step 3:** Run the same: PASS. Commit.

---

### Task 12: e2e: the fake Podman's not-ready modes and the agent's own path

**Files:** Modify `cli/e2e/agentBrowser.e2e.ts`. **Depends on:** 9, 11. **Effort:** xhigh (the person's Podman must
never run).

**Interfaces:**
- `writeFakePodman` reads `<root>/podman-mode.json` at each call: `{ memoryGiB, version, down, machines:
  Array<{ Name, Default, Running }>, image, build: 'ok' | 'fail' | 'hold', others }` (defaults: 8, `'5.8.1'`, false,
  `[{ Name: 'podman-machine-default', Default: true, Running: true }]`, true, `'ok'`, 0). `info` fails while `down`
  or no machine runs (darwin); every call but `machine *` fails while `down`; `machine set --memory <MiB> <name>` sets
  `memoryGiB`; `machine init [--memory <MiB>] [<name>]` adds a machine; `machine start` sets it running and clears
  `down`; `images` lists the tag only when `image`; `build` exits 1 (`fail`), waits for `<root>/build-release` then
  sets `image` (`hold`), or sets `image` (`ok`); `ps` lists `others` running containers with this daemon's label.
- `agentFixes(reply: string): string[][]`: each backticked command split on ` && `. The test fails on any command not
  in this list: `podman ps`, `podman info`, `podman machine stop|start [<name>]`,
  `podman machine set --memory 4096 [<name>]`, `podman machine init --memory 4096 [<name>]`, `brew install podman`,
  `brew upgrade podman`. `podman …` runs as `execFile(<root>/bin/podman, args)`; `brew upgrade podman` sets `version`
  to `'5.8.1'`; nothing runs through `PATH`. A reply whose fix is the person's or names no command that fixes it
  (`browser_limit`, Linux `podman_down`, Linux `podman_old`): the test makes the fix in the mode file, as the person
  would.

- [ ] **Step 1: Red tests** (one daemon, one agent, in order):

```ts
it('an agent readies its own browser from its help and the replies alone (#5080)', ...)
  // --help names "Before the first start"; mode: darwin memoryGiB 2 / linux version '4.3.0'; loop at most 12 times:
  // `harness browser snapshot` in its pane; exit 0 with TREE ends it; a reply with commands runs agentFixes; a
  // "Run this command again." reply runs again once the frame changed (until(), no fixed sleep)
it('stop turns it off, and the next command starts it again', ...)
  // `harness browser stop` → 'Browser stopped.\n', exit 0; `rm --force --time 10 <name>`; next snapshot → starting
it('each not-ready state names a fix that readies it', ...)
  // down; others 1 with memoryGiB 4; darwin only: machines [] (no_machine). Each: the reply's line, its fix, ready.
  // Linux only: memoryGiB 2 answers the "can't run here" line with no command, exit 1; the test then sets 8, as the
  // person would. No "no Podman" mode: off PATH the daemon would find a real Podman (spec decision 15); the service
  // and Podman specs prove it (Tasks 2, 4)
it('a failed build is answered, never built again by the agent, and the person\'s Retry builds it', ...)
  // image false, build 'fail': two commands → image_failed line, one `build`; build 'hold' and agent_browser_retry →
  // a command answers the building line while the build holds; release → ready
it('the person\'s Stop holds until their Start', ...)
  // agent_browser_stop → snapshot exits 4 with the HELD line, no new `create`; agent_browser_start → snapshot works
```

Change the first case's `OFF_LINE` after the person's Stop to the `HELD` line (exit 4). Run
`cd cli && npx vitest run --config vitest.e2e.config.ts e2e/agentBrowser.e2e.ts`: FAIL. Commit alone.
- [ ] **Step 2:** The fake's modes and `agentFixes` as above; the file's header says the agent starts and stops its own.
- [ ] **Step 3:** Run the same on macOS and on Linux (PR CI's `linux-e2e` runs it): PASS. Commit.

---

### Task 13: Decision 4 of the browser-from-chat design, and the real-Podman e2e's lines

No behavior: one commit.

**Files:** Modify `docs/superpowers/specs/2026-11-11-browser-from-chat-design.md`, `cli/e2e/agentBrowserPodman.e2e.ts`.
**Depends on:** 9, 11. **Effort:** medium.

- [ ] **Step 1: The design.** Decision 4, the Goal "Only the person starts and stops it", "There is no `start` and no
  `stop`", the help block, "The agent needs one that is off" and "Open for Ken" each say they are replaced on 2026-12-10
  by decision 1 of [the #5080 design](../../plans/2026-12-10-agent-browser-from-help-design.md), quoting Ken (Global
  Constraints).
- [ ] **Step 2: The real-Podman e2e.** `START_STOP_LINE` becomes `START_USAGE`'s text; the step "start and stop exit 2"
  becomes "start is usage; stop turns it off, and the next command starts it again" (`Browser stopped.`, exit 0, the
  container gone, then `snapshot` until ready); the step "a command while off exits 4 with the off line" reads the `HELD`
  line after the person's Stop. `OFF_LINE` goes.
- [ ] **Step 3:** `cd cli && npm run typecheck`: PASS. Commit.

---

### Task 14: Desktop model: `cause`, `machine` and `platform`

**Files:** Modify `desktop/lib/core/models.dart` (`AgentBrowser`), `desktop/test/browser/browser_model_test.dart`.
**Depends on:** none. **Effort:** high (outside text shown as a command).

**Interfaces (Produces):** `AgentBrowser({required state, step, error, cause, machine, platform})`; `static const
causes = {'no_podman', 'no_machine', 'wont_start'}`, `static const platforms = {'darwin', 'linux'}`; `cause` kept only
with `failed` + `needs_setup`; `machine` only with `failed` and a match of `^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$`;
`platform` only with `failed` and one of `platforms`; `==` and `hashCode` include all three.

- [ ] **Step 1: Red tests** in `browser_model_test.dart`: "keeps cause, machine and platform on a failed browser";
  "drops a cause or platform it does not know (`'win32'`), and a cause, machine or platform on a browser that is not
  failed"; "a machine that is not a plain name is dropped" (`'a;b'`, `'-x'`, 65 characters); "a cause, machine or
  platform change is a browser change" (`agentsEqual`). Run
  `cd desktop && flutter test --no-pub test/browser/browser_model_test.dart`: FAIL. Commit alone.
- [ ] **Step 2: Implement** in `AgentBrowser.fromJson`.
- [ ] **Step 3:** Run the same: PASS. Commit.

---

### Task 15: Desktop panel: Starting at once, each refusal's line

**Files:** Modify `desktop/lib/browser/browser_panel.dart`, `desktop/test/browser/browser_panel_test.dart`,
`desktop/design/desktop-design-system.md` (Agent Browser), `desktop/test/elements_gallery_test.dart` (`browser-pane`),
`desktop/test/goldens/elements/browser-pane-light.png`, `browser-pane-dark.png`. **Depends on:** none. **Effort:** high.

**Interfaces (Produces):** in `_BrowserPanelState`: `bool _starting`, `Timer? _startEnds`. Start sets `_starting` and
shows `Starting browser…` at once; it ends when the frame carries `browser`, the request fails, or
`BrowserStream.openTimeout` passes (logged `browser on <machine> did not start`). Refused lines (`_ask`):
`NOT_RUNNING` → `<agent name> isn't running`, `SERVICE_UNAVAILABLE` → `Browser didn't answer. Try again.`,
`NOT_ALLOWED` → `Browser isn't available for this agent`; `UNSUPPORTED`, `NOT_ON_WINDOWS`, `NOT_OWNER` and any other
code as today.

- [ ] **Step 1: Red tests**, a click-through (the test's `_App` gains `startRefused` and `startHeld`, as Stop has):

```dart
testWidgets('Start shows "Starting browser…" at once, then each step, then the screen', (tester) async {
  app.startHeld = Completer<void>();
  await show(tester, null);
  await tester.tap(key('swarm-browser-start')); await tester.pump();
  expect(app.asked, ['start a1']);
  expect(find.text('Starting browser…'), findsOneWidget);
  expect(key('swarm-browser-start'), findsNothing);
  app.browser(const AgentBrowser(state: 'setup', step: 'building')); await tester.pump();
  expect(find.text('Building browser'), findsOneWidget);
  app.browser(const AgentBrowser(state: 'starting')); await tester.pump();
  expect(find.text('Starting browser…'), findsOneWidget);
  app.browser(ready); await tester.pump(); app.answer(); await tester.pump(); await tester.pump();
  expect(key('browser-screen'), findsOneWidget);
});
testWidgets('a Start the machine refuses says why, in its own line', ...)
  // NOT_RUNNING → "Faye isn't running", SERVICE_UNAVAILABLE, NOT_ALLOWED, UNSUPPORTED, and 'SOMETHING_NEW' → "Browser
  // isn't available on Ken Mac right now"; each: no Starting, Start shown again
testWidgets('a Start taken with no frame after it goes back to off', ...)   // pump(BrowserStream.openTimeout)
```

Run `cd desktop && flutter test --no-pub test/browser/browser_panel_test.dart`: FAIL. Commit alone.
- [ ] **Step 2: Implement** in `browser_panel.dart` (`_start` mirrors `_stop`; `_body` shows the progress line while
  `_starting` and off).
- [ ] **Step 3: Doc and gallery.** The design doc's Browser tile paragraph: Start shows `Starting browser…` at once;
  the three new refused lines. The gallery's `browser-pane` gains `faye-starting` (Start pressed, held) and
  `faye-refused` (Start refused `NOT_RUNNING`), pressed as `faye-stopping`'s Stop is; its title names them. Run
  `flutter test --no-pub --update-goldens test/elements_gallery_test.dart`, look at both images.
- [ ] **Step 4:** Run `flutter test --no-pub test/browser/ test/elements_gallery_test.dart`: PASS. Commit.

---

### Task 16: Desktop panel: each failure's fix, by platform

**Files:** Modify `desktop/lib/browser/browser_panel.dart`, `browser_panel_test.dart`, the design doc (Agent Browser),
`elements_gallery_test.dart`, `browser-pane-{light,dark}.png`. **Depends on:** 14, 15 (file). **Effort:** high.

**Interfaces:**
- Consumes: Task 14's `cause`, `machine`, `platform`.
- Produces: per failed state, the person's line, `On <computer>` (metadata) when the browser is on another computer,
  its commands (each a `CommandRow`, "or" between two), then `or ask the agent to do it` (metadata) when there is a
  command and none needs `sudo`, then the button. The commands are Task
  11's, machine included, for the frame's `platform` (spec decision 15). A failed frame with no `platform` (an older
  daemon) shows today's line and no command. `<computer>` is the machine's name, as the panel's lines say today.

| Failed state | Line | Commands, `darwin` | Commands, `linux` | Button |
|---|---|---|---|---|
| `podman_memory` | macOS: `Podman needs 3 GB of memory, 4 GB advised. Stopping its machine stops what runs in it.` Linux: `<computer> has less than 3 GB for Podman; the browser can't run on it.` | `podman machine stop<m> && podman machine set --memory 4096<m> && podman machine start<m>` | — | Retry |
| `needs_setup` + `no_podman` | macOS: `Podman isn't installed`. Linux: `Podman isn't installed. Install it with your package manager. If it gives no 4.6 or newer, get one from podman.io.` | `brew install podman && podman machine init --memory 4096 && podman machine start` | `sudo apt install podman`, `sudo dnf install podman` | Install (that computer) |
| `needs_setup` + `no_machine` (macOS) | `Podman has no machine` | `podman machine init --memory 4096<m> && podman machine start<m>` | — | Install (that computer) |
| `needs_setup` + `wont_start` (macOS) | `Podman's machine won't start` | `podman machine start<m>` | — | Install (that computer) |
| `podman_manual`, `podman_install_failed` | macOS: `Install Podman yourself`. Linux: `Install Podman yourself with your package manager. If it gives no 4.6 or newer, get one from podman.io.` | `brew install podman` | `sudo apt install podman`, `sudo dnf install podman` | as today (`podman_install_failed`'s Retry runs the install on that computer) |
| `podman_old` | macOS: `Podman is older than 4.6. Upgrade it with Homebrew, or if Homebrew didn't install it, install the newer one from podman.io.` Linux: `Podman is older than 4.6. Update it with your package manager. If it gives no 4.6 or newer, get one from podman.io.` | `brew upgrade podman` | `sudo apt install podman`, `sudo dnf install podman` | Retry |
| `podman_down` | macOS: `Podman's machine runs but isn't answering. Restarting it stops what runs on it.` Linux: `Podman isn't answering` | `podman machine stop<m> && podman machine start<m>` | `podman info` | Retry |
| `browser_limit` | `Too many browsers on <computer>. Stop one, then retry.` | — | — | Retry |

  Others, `state_unreadable` included, stay as today. `needs_setup` from another computer: the line, `On <computer>`,
  the commands, no Install; with no fix to show (an older daemon), `Set up Browser on <computer> first`.

- [ ] **Step 1: Red tests:** "each failure shows its fix: line, selectable commands, 'or ask the agent to do it',
  button" (table-driven over the rows for `darwin` and for `linux`, `find.widgetWithText(SelectableText, command)`,
  Retry taps `retry a1`, Install opens the setup dialog); "the command names the machine the browser runs on"
  (`machine: 'harness'` → `podman machine start harness`); "Linux podman_memory shows no command and no 'or ask the
  agent'"; "a failed browser with no platform shows today's line and no command"; "needs_setup on another computer
  shows its fix and no Install". Run `cd desktop && flutter test --no-pub test/browser/browser_panel_test.dart`: FAIL.
  Commit alone.
- [ ] **Step 2: Implement** a `_fix(AgentBrowser) → ({String line, List<String> commands})?` table in
  `browser_panel.dart` (null with no `platform`) and `_failedLine` around it; `_failed`'s `podman_memory` copy goes with
  it.
- [ ] **Step 3: Doc and gallery.** The design doc: the failed states' lines, the monospace selectable commands by
  platform, the metadata line, Install on that computer. The gallery's `faye-failed` becomes `podman_memory` on
  `podman-machine-default`, `darwin`. Update the goldens and look at them.
- [ ] **Step 4:** Run `flutter test --no-pub test/browser/ test/elements_gallery_test.dart`: PASS. Commit.

---

## Verification

**End to end, with the fake Podman** (no backend: the service answers with it unreachable; an `IsolatedDaemon` with
its own data folder, port and `podman` first on its PATH and login shell):
- `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/agentBrowser.e2e.ts` on the Mac Studio (macOS: the
  memory and no-machine paths) and on Linux (PR CI's `linux-e2e` runs it as a changed file). What it shows: an agent
  with only the help and the replies gets a ready browser and a snapshot; its stop and start; the person's Stop holds.

**End to end, on real Podman:** **Actions → CLI end to end → Run workflow** on the branch with `agent_browser_podman`,
once (Linux, its own store; about 50 minutes). Never run it on the Mac Studio: its Podman machine is the person's.

**The fix commands on real Podman** (the spec's "Left to the builder"; verification steps, not tasks: no task waits on
them):
- Linux: on the Ubuntu UTM VM, through ken-leader01 (Builder03 runs it, one VM at a time): install podman with its
  package manager, run each Linux line's command, and see `harness browser` go from that state to ready on a
  disposable daemon there. Linux `podman_memory` names no command, so it is not run there; the specs cover it.
- macOS: only on the MacBook Pro's `harness` Podman machine, and only if Ken says yes (the user's call). Until then the
  fake e2e above is the macOS proof. If he says yes: `machine init`, `stop`, `set --memory 4096 harness`,
  `start harness` and `podman machine list --format json`'s `Default` field.
- A word that changes there changes in Task 11's and Task 16's tables and tests, in a commit of its own.

**Desktop:** the click-through and the gallery (`flutter test --no-pub test/browser/ test/elements_gallery_test.dart`);
the PR's screenshots are the `browser-pane` images. No macOS-only Desktop code changes, so no macOS Desktop run. No run
of the app by hand: it would need a Podman that is not the person's.

**What PR CI does not run:**
- `test:core` (`cli-core`, macOS): `lib/productUsageContract.ts` is a core file, and `services/agentBrowser.spec.ts`,
  `image.spec.ts` and `podman.spec.ts` are core specs. Run `python3 scripts/local-checks.py --run` from a clean tree at
  the final commit and paste its output in the PR. `python3 scripts/local-checks.py --list` for the branch's paths
  names `cli-core` only.
- `cli/src/architecture.coreSpecs.txt`: no spec file is added, moved or deleted, so `cd cli && npx tsx
  scripts/gen-core-specs.ts` leaves no diff (check it).
- The full CLI e2e suite: none; the PR's own e2e files cover its flows.
- Every other row: none, no file in their areas.

**Also:** `git diff --stat origin/main...HEAD -- cli/src/core` prints nothing. `cd backend && npm test --
src/lib/productUsage.test.ts`. Release (Leader01): the backend first, with its vocabulary from this pull request, then
the CLI that counts the new counters.

## Open questions

None. Leader01 answered the draft's five on 2026-12-10 (spec decision 15):
1. The frame's `browser` gains `platform` (`darwin` | `linux`), to the person's own Desktops only: Tasks 2, 4, 14, 16.
2. Linux `podman_memory`: "This computer has less than 3 GB for Podman; the browser can't run here. Ask your person.",
   exit 1, no command; the panel says the same: Tasks 11, 16.
3. The agent's own stop answers its other commands `STOPPED_BY_AGENT`, printed `Browser stopped.` (exit 4): Tasks 8,
   11.
4. `state_unreadable`: "Harness can't read its browser data. Ask your person."; `podman_install_failed`: `podman_manual`'s
   line, and fixable (a fresh measure, never setup): Global Constraints, Tasks 9, 11, 16.
5. "No Podman" is proved in the service and Podman specs only, never in the e2e: Tasks 2, 4, 12.
