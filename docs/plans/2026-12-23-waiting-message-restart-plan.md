# A message that waits for an agent isn't lost when Harness restarts: Implementation Plan

> **For agentic workers:** carry this plan out by docs/joining/phases.md phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** At a stop or an update, whoever sent a message that still waits hears what became of it. Words Harness left in
a Claude Code or Codex box are not joined to the next message after a restart.

**Architecture:**
- The input controller gets one step, `answerWaiting()`, called first in both teardowns. It settles every message through
  the paths a refusal takes today, then drops its state, so no loop still waiting can type.
- The mark is one optional registry field. `LeftInBox` reads it off the row when asked, so a restored mark is an ordinary
  entry whose words aren't known: no restore step, no second way to wait.
- On an update the gateway and the devices keep running, so the answers reach them in order; the gateway now sends what it
  has queued before it closes. On `harness stop` they are signalled beside the core: the devices wait for the core's
  answers to the dial's own words, and an app on the relay follows #6057's reconnect rule and says it doesn't know.

**Tech Stack:** TypeScript (Node 24, vitest), the CLI daemon only. No app changes.

**Spec:** `docs/plans/2026-12-23-waiting-message-restart-design.md`

## Global Constraints

- Both teardowns call `createInput`'s `answerWaiting()` (`core/input.ts`): the controller's, and the plain Terminals' (#6067).
- The refusal's words, exactly: `Harness restarted before this message was sent. Send it again.`
- `in_prompt` and `unknown` use today's words; a message behind a mark hears today's `messageBehindText`.
- The mark holds a process identity and a time. No text, hash or length, on disk or in a log. No `messageId` in a log.
- The mark is for the engines whose box Harness reads, and it never makes Harness press Enter.
- No timer reads a box. The mark is over after 24 hours.
- A row with no process identity isn't marked.
- The step takes at most 1 s. With nothing waiting it sets no timer and writes nothing.
- At the step, every delivery but `team:` is answered (`program:` ids are `rejected`, as the dial's are). An agent's first
  task gets no event: its row keeps it. A message #6057 already called `sent` gets no second outcome and no mark.
- `cli/src/core/` gets no new file. The mark is never on the agent's frame.
- Rebase on #6057 before Tasks 2, 3 and 4. Line numbers below are from before it and will move.
- Commits carry the `Harness-Agent` trailer.

## What this plan uses of #6057

Checked in its core part, `review/6057` at `518213f250`, which passed its core review. This branch is built on it.

| Name | Used by |
|---|---|
| `message` takes `payload.messageId`; without a UUID there, nothing is told | T7 |
| The frame `message_outcome`, `payload: { messageId, state, message? }`, sealed for the relay (`SEALED_FOR_WEB`) | T7 |
| `MessageReceipt` (`lib/sessionInput.ts`): called with `(outcome, words?)`, for the count and the app; `became(state, words?)` tells the app alone, where the outcome says less or something else; also `waits` and `id`. `take()` wraps it: the app hears the first ending only, and the unanswered ids are kept on the controller, not on an agent's state | T3 |
| `OUTCOME_STATES` (`core/input.ts`): `held` is `refused`, `withheld` is `in_prompt`, `ambiguous` is `unknown`. `refused` is only for words that were not typed; `settle` already keeps a typed message from it. This plan needs no new outcome | T3 |
| A message typed into Claude Code's or Codex's running turn says `became('sent')` at once. A later outcome reaches the count, not the app | T3 |
| A refusal is said both ways, to the receipt and through `onError`, with the same words, as `error` stays for older apps | T3 |

## Every reader of a registry row, and the mark

From a search for the row type, `registry.json`, and each place `firstTaskTyped` is handled. In `lib/` unless said.

| Reader | With the mark |
|---|---|
| `registry.ts` `strictPersistedRow` | Kept only if whole and of the row's own process (T1) |
| `registry.ts` `load`, `register` | Rebuild the row field by field: must carry it (T1) |
| `registry.ts` `openProcessAgent`, `updateProcessIdentity`, `clearProcessIdentity` | It goes when the process is another one: at once in the last two, as the row is stored in the first (T1) |
| `registry.ts` `shellEntry` | No process, so it goes as the row is stored (T1) |
| `stoppedAgents.ts` `save`, `get` | Spread the row, the mark with it: a record doesn't prove the engine stopped |
| `registry.ts` `persistedRow`, the merge at save, `beginLaunch` | Carry it, no change |
| `registry.ts` `resumePendingAgent`, `reinstateArchived` | From the archive. An engine a restore couldn't see comes back with its process, box and mark; a new process ends it (T1) |
| `cli/hook/notify.mjs` `fallbackRegister` | Spreads the row while the daemon is down: carries it |
| `core/agents/fork.ts`, `createAgentPane.ts`, `core/wifiAgents.ts` | Named fields: none |
| `core/agents/hostMove.ts`, `restoreAgents.ts` | Copy the row; the new engine's process ends it |
| `agentFrame.ts`, `core/frameParts.ts` | Named fields: never on a frame (T1 pins it) |
| `core/devicesLink.ts` `view`, `core/agentQueries.ts`, `core/experimentQueries.ts` | Hand whole rows to Harness's own services, which don't read it |
| `engines/removeHooks.ts` | Reads two home fields of the file |
| `homeMove/rewriteInside.ts` | Rewrites home paths in the file, the identity's `executable` too, as `processIdentity`'s |
| `cli.ts` (reset) | Deletes the file |
| `scripts/remote-machine.sh` | A developer's script; not read further |

## Review Focus

Not exercised by the spec's own tests, most likely first. Each has a test in the task named.

1. A message is mid-paste at the stop and the pane never answers: the stop goes on after 1 s, and the app hears
   `unknown`. (T3)
2. The person's own turn begins while Harness's words were typed but not yet drawn: the box reads empty for a moment, and
   the mark must stay. (T2)
3. The clock moves back after a mark was set: it must not hold for longer than 24 hours of the new core. (T2)
4. The dial's words are mid-paste at a `harness stop`, and are then sent: the dial must not say "Not sent". (T6)
5. The relay is down at the stop: the gateway closes at once instead of waiting to send. (T5)

---

### Task 1: The mark on the registry row

**Effort:** xhigh. **Depends on:** nothing.

**Files:**
- Modify: `cli/src/lib/registry.ts`, `cli/src/architecture.coreSpecs.txt`
  (generated: `npx tsx scripts/gen-core-specs.ts` in `cli`)
- Test: create `cli/src/lib/registry.wordsInBox.spec.ts`; extend `cli/src/lib/stoppedAgents.spec.ts`,
  `cli/src/lib/agentFrame.spec.ts`

**Interfaces:**
- Produces:
  - `export interface WordsInBox { process: ProcessIdentity; at: number }`
  - `RegisteredSession.wordsInBox?: WordsInBox`
  - `Registry.setWordsInBox(agentId: string, mark: WordsInBox | null): boolean`

- [ ] **Step 1: Write the failing tests.** Set up as `registry.firstTask.spec.ts` does. `mark` is
  `{ process: identity, at: 1_000 }`, with `identity` the row's own `processIdentity`.

```ts
it('is kept over a load')                    // new registry on the same file: byAgent(id).wordsInBox toEqual(mark)
it('is carried when a session binds')        // register(...) for the same process: toEqual(mark)
it('goes when the row has another process')  // each of openProcessAgent, updateProcessIdentity: toBeUndefined()
it('goes when the row has no process')       // clearProcessIdentity, and a load after a reboot: toBeUndefined()
it('stays when only the clock moved')        // Linux: same pid and startTicks, another startMarker: toBeDefined()
it('goes when the engine leaves its shell')  // confirmEngineExit(id, 'successor'): neither row has it
it.each([{ at: 1 }, { process: identity }, { process: identity, at: -1 }, { process: identity, at: 'x' }, 'words', null])(
  'a half-formed one is dropped, and the row kept')   // strictPersistedRow(row): not null, wordsInBox undefined
it('stores its process and time alone', () => {
  // The stored row, with a mark passed in that also has `text`:
  expect(Object.keys(stored.wordsInBox).sort()).toEqual(['at', 'process'])
})
it('is not written again when nothing changes')  // the same mark set twice, or null on none: one write, then none
it('says false for an agent that is gone')       // setWordsInBox('gone', mark) toBe(false)
it('keeps the mark in memory when the write fails, and saveUnsaved writes it')
```

  In `stoppedAgents.spec.ts`: a saved row reinstated with the same process has its mark, with another none. In `agentFrame.spec.ts`:
  `expect(JSON.stringify(agentFrame(marked))).not.toContain('wordsInBox')`.

- [ ] **Step 2: Run them and see them fail.** In `cli`:
  `npx vitest run src/lib/registry.wordsInBox.spec.ts src/lib/stoppedAgents.spec.ts src/lib/agentFrame.spec.ts`.
  Expected: FAIL, `setWordsInBox is not a function`; the frame test passes already.

- [ ] **Step 3: Implement.** One helper decides everywhere a row is read or rebuilt (`strictPersistedRow`, `load`,
  `register`) and wherever its process changes:

  `function storedWordsInBox(value: unknown, process: ProcessIdentity | null): Pick<RegisteredSession, 'wordsInBox'>`

  It returns `{}` unless `value` is whole, `at` is a finite positive number and `sameProcessIdentity(value.process,
  process)` (`lib/terminalRuntime.ts`). It copies only the known fields. `setWordsInBox` follows `setBypassPermission`:
  memory first, then `save()`. Unlike it, it leaves `touchedAt` alone, as a mark is no activity of the agent's.

- [ ] **Step 4: Run them and see them pass,** then `npx vitest run src/lib/registry*.spec.ts` and `npm run typecheck`.
  Expected: PASS.

- [ ] **Step 5: Commit:** `feat: a registry row can say Harness's words may be in its box (#6058)`

### Task 2: LeftInBox sets, reads and ends the mark

**Effort:** xhigh. **Depends on:** Task 1; #6057 (it changes `core/input.ts` and `core/main.ts`).

**Files:**
- Modify: `cli/src/core/leftInBox.ts`, `cli/src/core/input.ts`, `cli/src/core/main.ts` (the `createInput` call only)
- Test: `cli/src/core/leftInBox.spec.ts`, `cli/src/core/input.spec.ts`

**Interfaces:**
- Consumes: `WordsInBox`, `Registry.setWordsInBox` (Task 1).
- Produces:
  - `LeftInBoxDeps.mark: (agentId: string, mark: WordsInBox | null) => boolean`
  - `LeftInBox.glance(agentId: string): Promise<void>`
  - `export const MARK_MAX_MS = 24 * 60 * 60 * 1000`
  - `has`, `typed`, `keep`, `look`, `forget` keep their signatures. `has` is now true for a row's mark as well.

- [ ] **Step 1: Write the failing tests,** for both engines through the spec's `agent(engine)` rig. `restarted(a)` is a new
  `LeftInBox` over the same row, terminal and submission reader.

```ts
it('an Enter held back marks the row', () => {
  a.left.typed(a.session, 'go on')
  expect(a.row.wordsInBox).toEqual({ process: a.session.processIdentity, at: Date.now() })
})
it('an Enter never seen taken marks the row')      // keep('a1', 'go on'): the same
it('a row with no process yet is not marked')      // typed(...): wordsInBox undefined, has() true in memory
it('after a restart, whatever is in the box makes the next message wait', async () => {
  const b = restarted(a)   // box: 'go on', then 'a draft of the person\'s'
  expect(await b.left.look('a1')).toEqual({ end: 'waits', reason: LEFT_UNSURE })
  expect(b.t.keys).toEqual([])                     // never an Enter
})
it('after a restart, an empty box ends the mark')  // look: { end: 'gone' }, wordsInBox undefined, has() false
it('after a restart, another process ends the mark')   // look: { end: 'lost' }, wordsInBox undefined
it('after a restart, a box unread for PANE_WAIT_MAX_MS refuses, and the mark stays')  // { end: 'unreadable' }
it.each(['a draft', 'an open dialog', 'an unreadable box'])('%s, 24 hours on: the mark is over')
  // MARK_MAX_MS - 1 waits; at MARK_MAX_MS { end: 'gone' } and wordsInBox undefined
it('a mark from a clock since moved back is over 24 hours after it is first read')   // Review Focus 3: at = now + 1 week
it('own words that can be sent are sent, however old')  // no restart: { end: 'sent' }
it('forget drops the entry in memory and leaves the row\'s mark')   // the agent may come back with the same process

describe('glance, as a turn begins', () => {
  it('an empty box ends the mark')
  it('words in the box: the mark stays and nothing is pressed')     // for a live entry too: keys toEqual([])
  it('a box empty because the words are not drawn yet keeps it')    // Review Focus 2: < DRAWN_WITHIN_MS and never drawn
  it('words typed while it read keep their own mark')               // typed(...) during the capture: has() true
  it('with no mark nothing is read')                                // captures toBe(0)
  it('a failed read keeps it, and does not throw')
})
```

  In `input.spec.ts`: `turnStarted` with a mark reads the box once, through the pane's write lock; with none, never. After a
  restart a message behind a mark is told `messageBehindText(engine)`, and is typed once the box is empty.

- [ ] **Step 2: Run them and see them fail.** `npx vitest run src/core/leftInBox.spec.ts src/core/input.spec.ts`.
  Expected: FAIL, the row is never marked and `glance` is not a function.

- [ ] **Step 3: Implement in `leftInBox.ts`.**
  - `Left.text` becomes `string | null`: `null` for an entry read off the row. One private
    `entry(agentId): Left | undefined` gives the entry in memory, or builds and keeps one from the row's mark, with
    `session` the row as it is now and `typedAt: Math.min(mark.at, Date.now())`. `has`, `look`, `keep`, `stop` and `glance`
    go through it.
  - `look` reads the box of an unknown entry with `''`. Only `empty` and `unreadable` keep their meaning; any other answer
    is `waits(LEFT_UNSURE)`, never `theirs`.
  - The 24 hours are checked where `look` would otherwise answer `waits` or `unreadable`, for an entry read off the row, or
    with `LEFT_UNSURE`. A wait that passes by itself (a dialog, a lease) never ends words this daemon can still send.
  - Processes are compared with `sameProcessIdentity`, two absent ones counting as the same, as now.
  - `typed` sets the mark; `ended` removes it. `forget` leaves it: `retainExitedSession` forgets an agent whose engine may still run, and
    the process check or the row's own end takes the mark otherwise.
  - `glance` captures and reads as `look` does, ends the entry on `empty`, and does nothing else. It checks that the entry
    is still the same after each wait. For an entry never drawn, `empty` counts only after `DRAWN_WITHIN_MS`.
  - The file's header says the entry is no longer in memory only.
  - From Task 1's review, each with a test:
    - The mark's process comes from the row as it is now, through `launchBound`: `typed` can hold a row from before it had one.
    - `setWordsInBox` says false for a process that isn't the row's, and throws once the registry is closing. The wiring
      catches that and logs its kind: nothing in the input path fails because of a mark.
    - A home restart taken back drops the mark while the entry in memory stays: a look or a glance that finds words sets it
      again when the row has none.
    - A mark dated after now is written back with today's time, or each restart would start its 24 hours again.

- [ ] **Step 4: Wire it.** `createInput` takes `markWordsInBox: LeftInBoxDeps['mark']`; `main.ts` passes
  `registry.setWordsInBox`. In `core/input.ts`, `left.turnStarted` runs today's `turnStarted`, then, if `has`, `glance`
  under `legacyWrite`.

- [ ] **Step 5: Run them and see them pass,** with `src/lib/sessionInputLeft.spec.ts` and `npm run typecheck`.

- [ ] **Step 6: Commit:** `fix: words left in a box are known after a restart (#6058)`

### Task 3: The controller answers what waits

**Effort:** xhigh. **Depends on:** #6057. Runs beside Tasks 1 and 2: only the
generated spec list is shared.

**Files:**
- Modify: `cli/src/lib/sessionInput.ts`, `cli/src/lib/hostMove/gate.ts` (`HoldRefusal`, `HOLD_REFUSAL_TEXT`)
- Test: create `cli/src/lib/sessionInputRestart.spec.ts`, and generate `cli/src/architecture.coreSpecs.txt`
  again. Task 1 generates it too: whichever lands second runs it once more.

**Interfaces:**
- Consumes: `MessageReceipt` as #6057 leaves it; `deps.left.keep` and `deps.left.stop`, as today.
- Produces:
  - `SessionInputController.answerWaiting(): Promise<void>`
  - `export const ANSWER_WITHIN_MS = 1_000`
  - `HoldRefusal` gains `'restarting'`, with the refusal's words

- [ ] **Step 1: Write the failing tests.** `REFUSED` is the refusal's words. Every test ends by letting the turn end, the
  pane take typing and the timers run, then `expect(typed).toEqual([])` for what was never typed.

```ts
it.each(['queued behind a turn', 'behind another write', 'held by a cancel', 'held by a move', 'behind a draft', 'for its pane'])(
  'a message waiting %s is refused once, and never typed')   // receipts [['held', REFUSED]]; onError as today's refusal
it.each(['dial:1', 'program:1'])('%s, waiting: its delivery is rejected')          // { state: 'rejected', reason: 'restarting' }
it('a teammate\'s delivery not typed gets nothing; one typed, or maybe, tells its mailbox')                           // no delivery, no onError, no receipt
it('an agent\'s first task not typed goes back to its row (`untypeFirstTask`), one that comes after too')
it('typed, its Enter held back: in the prompt, at once, and no Enter follows')
  // receipts [['withheld', messageStillWaitsText(engine)]]; left.stop called; resolves though left.look never does
it('sent, its turn not seen: unknown, and kept as left in the box')                 // [['ambiguous', …]]; left.keep(agentId, text)
it('sent into a running turn, and said so: nothing more, and not kept')
it('being pasted: waits for the paste, then answers as it ended')                   // each of: taken, withheld, not started
it('being pasted for longer than ANSWER_WITHIN_MS: unknown, kept, and the step is over')   // Review Focus 1
it('three agents, each being pasted: ANSWER_WITHIN_MS in all, not each')
it('a message that comes after is refused with the same words; a teammate\'s is ignored')
it('nothing waiting: no timer, no delivery, no left call, no log line', async () => {
  await controller.answerWaiting()
  expect(vi.getTimerCount()).toBe(0)
  expect([deliveries, errors, leftCalls, logged]).toEqual([[], [], [], []])
})
it('called twice, it answers once')
it('logs how many of each, and never a word or an id', async () => {
  // one refused, one in the prompt, one unknown; text 'words nobody may log', messageId 'id-nobody-may-log'
  expect(logged.join('\n')).not.toMatch(/nobody may log|id-nobody-may-log/)
  expect(logged).toContain('[inject] stopping · refused=1 · in_prompt=1 · unknown=1')
})
```

- [ ] **Step 2: Run them and see them fail.** `npx vitest run src/lib/sessionInputRestart.spec.ts`. Expected: FAIL,
  `answerWaiting is not a function`.

- [ ] **Step 3: Implement.** In this order, since each step relies on the one before:
  1. Set a stopping flag, which `submit` and `submitFirstTask` read first.
  2. Per state, refuse `queue` and `held` through `rejectHeldMessage(…, 'restarting')`, but not `team:` or a first task.
  3. For `typedHeld`: `left.stop(agentId)`, then settle as `finishTyped` does for words that stay. A teammate's gets no
     event; its mark stays.
  4. Wait for the pastes under way together, at most `ANSWER_WITHIN_MS`. Only a paste is waited for, never a wait for a
     box, a pane or an Enter. This needs one field on `InputState`: the write whose `deps.inject` call is running, with its
     content, delivery id, receipt and promise.
  5. Settle each by how it ended. One still running, or awaiting its turn, goes through `failAmbiguousSubmission`; a
     teammate's or a first task only through `keepGivenUp`.
  6. Drop each state as `forget` does; the row's mark stays (Task 2). Every loop still waiting
     then finds its state gone and types nothing.

  From the review of this task:
  - A `team:` delivery that was typed or may have been hears what the normal path says (`queued`/`enter_withheld`,
    `delivered`, else `unknown`): with nothing said, the mailbox types it again on the new core.
  - `acquireControl` returns null while stopping: the dropped states no longer guard the pane.
  - `onDelivery` (`core/input.ts`) guards the device's listener: one that throws would leave the rest unanswered.

- [ ] **Step 4: Run them and see them pass,** with `src/lib/sessionInput*.spec.ts`, `src/lib/hostMove`,
  and `npm run typecheck`.

- [ ] **Step 5: Commit:** `feat: the input controller answers what waits before it stops (#6058)`

### Task 4: Both teardowns answer first

**Effort:** high. **Depends on:** Tasks 2 and 3.

**Files:**
- Modify: `cli/src/core/main.ts`, `cli/src/core/agents/bind.ts`, `cli/src/lib/sessionInput.ts`
- Test: `cli/e2e/messageOverRestart.e2e.ts` (committed, red), `cli/src/core/updateHandoff.spec.ts`,
  `cli/src/core/agents/bind.spec.ts`

**Interfaces:**
- Consumes: `SessionInputController.answerWaiting()`.
- Produces: in both teardowns, every answer is on its connection before anything is closed.

- [ ] **Step 1: See the end-to-end tests fail.** In `cli`: `npm run test:e2e -- e2e/messageOverRestart.e2e.ts`. Expected
  red: the Antigravity tests, the held-back Enter tests and the dial's. Expected green: "a turn open: the message is typed
  once" for both engines, and the teammate's.

- [ ] **Step 2: Pin the order.** In `updateHandoff.spec.ts`: a first step that takes 1 s is waited for before the second
  starts, and one that throws doesn't stop the rest. If the spec already holds this, add nothing.

- [ ] **Step 3: Two lines in `main.ts`.**
  - `updateTeardown`: `['the messages waiting', () => input.answerWaiting()]`, the first of the returned steps.
  - `shutdown`: after the `updateHandoff.restarting()` check and before `ports.devices?.stop()`:
    `deadline.at('the messages waiting')`, then the awaited call. A throw is logged by kind and the stop goes on.

- [ ] **Step 3b: No first task leaves its row once a stop began** (Task 3's review). `expectFirstTask` answers false while
  stopping, and `handOverFirstTask` then returns before `takeFirstTask`: given back while the registry closes, the row
  would keep "typed" and the task be lost. Test: a save slower than the rest of the stop.

- [ ] **Step 4: Run Step 1's command again.** Expected: PASS but for the dial's two tests, which may fail until Task 6.
  On a Mac those two need the screen to belong to the account that runs them; on Linux they run.

- [ ] **Step 5: Commit:** `fix: a stop and an update answer the messages that wait (#6058)`

### Task 5: The gateway sends what it has queued before it closes

`UpstreamLink` sends one frame at a time and waits for each to go. `stop()` closes the socket and forgets the rest, so an
answer behind another frame is lost.

**Effort:** high. **Depends on:** nothing.

**Files:**
- Modify: `cli/src/gateway/upstream.ts`, `cli/src/gateway/gateway.ts`
- Test: `cli/src/gateway/upstream.spec.ts`, `cli/src/gateway/gateway.spec.ts`

**Interfaces:**
- Produces: `UpstreamLink.stop(): Promise<void>` (was `void`); `export const DRAIN_WITHIN_MS = 250`

- [ ] **Step 1: Write the failing tests.**

```ts
it('stop sends what is queued, in order, then closes')      // 20 enqueued, then stop(): the server got all 20, then the close
it('stop gives up after DRAIN_WITHIN_MS on a socket that takes nothing')
it('stop closes at once with nothing queued')               // no timer set
it('stop closes at once while the link is down')            // Review Focus 5: queued frames, no open socket
it('a send that fails while stopping ends the wait')
it('nothing is redialed once stopping')
```

  In `gateway.spec.ts`: `stop()` resolves only after the link's.

- [ ] **Step 2: Run them and see them fail.** `npx vitest run src/gateway/upstream.spec.ts src/gateway/gateway.spec.ts`.
  Expected: FAIL, the server got 1 of 20.

- [ ] **Step 3: Implement.** `stop()` waits for the queue to empty only if the socket is open and something is queued,
  driven by `drainQueue`'s own callback, never by polling. `Gateway.stop` awaits it.

- [ ] **Step 4: Run them and see them pass,** with `src/gateway` and `npm run typecheck`.

- [ ] **Step 5: Commit:** `fix: the gateway sends its queued frames before it closes (#6058)`

### Task 6: On a stop, the dial hears about its words

The dial's words end as `unknown` when the devices stop, which it doesn't show. Calling words the core has only said are
`queued` "Not sent" there instead is unsafe: the core says `queued` at once and nothing more until the Enter, so a message
being pasted looks the same as one that waits. The devices wait for the core's answer instead, only while words of the
dial's are unanswered. The core gets no event and no code for it.

**Effort:** high. **Depends on:** nothing (its end-to-end proof is in Task 7).

**Files:**
- Modify: `cli/src/cable/paneDelivery.ts`, `cli/src/cable/cableSession.ts`, `cli/src/services/devices.ts` (the port's `stop`),
  `cli/src/services/devicesProcess.ts`
- Test: `cli/src/cable/paneDelivery.spec.ts`, `cli/src/cable/cableSession.spec.ts`, `cli/src/services/devices.spec.ts`,
  `cli/src/services/devicesProcess.spec.ts`

**Interfaces:**
- Produces:
  - `PaneDelivery.settle(): Promise<void>` and `export const SETTLE_WITHIN_MS = 1_100` (the core's 1 s and a little)
  - `const LAST_WRITE_MS = 250` in `cableSession.ts`

Together they fit the 1.5 s a service has to stop.

- [ ] **Step 1: Write the failing tests.**

```ts
// paneDelivery.spec.ts
it('settle: over at once, with no timer, when no words are unanswered')
it('settle: waits for the core\'s answer to each, then is over')      // two presses; rejected, delivered
it('settle: over after SETTLE_WITHIN_MS, and stop then ends the rest as unknown, telling nothing')
it('words queued, then delivered while it settles, are never "Not sent"')   // Review Focus 4: t.lines toEqual([])
it('words rejected as restarting are told "Not sent"')              // toastText(line) toMatch(/^Not sent/)
// cableSession.spec.ts
it('stop: a line being written goes out before the port closes')    // a port that takes 50 ms a write: write, then close
it('stop: a port that takes nothing is closed after LAST_WRITE_MS')
it('stop: closes at once with nothing being written')
// devices.spec.ts
it('stop: the dial is told of words refused as it stops, before its port closes')   // sendTold and a card's reply
// devicesProcess.spec.ts
it('stopped: the link to the core outlives the devices\' own stop, and closes though that stop fails')
```

- [ ] **Step 2: Run them and see them fail.** `npx vitest run src/cable/paneDelivery.spec.ts src/cable/cableSession.spec.ts
  src/services/devices.spec.ts src/services/devicesProcess.spec.ts`. Expected: FAIL, `settle is not a function`.

- [ ] **Step 3: Implement.**
  - `settle` is driven by `forget`, never by polling. After the last answer it lets one `setImmediate` pass, so a card's
    answer, which comes through promises, reaches the session too.
  - `devices.ts` `stop`: settle right after `stopped = true`, before anything is closed.
  - `devicesProcess.ts` `stop`: `port.stop()` first, then `service.stop()` in a `finally`. Today the link closes first, and
    no answer could arrive.
  - `CableSession.stop`: wait for the write `put` has under way, at most `LAST_WRITE_MS`, before `link.close`. Needed because
    `SerialLink.close` drops what isn't written yet.

- [ ] **Step 4: Run them and see them pass,** with `src/cable`, `src/services` and `npm run typecheck`.

- [ ] **Step 5: Commit:** `fix: a stop tells the dial what became of its words (#6058)`

### Task 7: End to end, the relay and what is stored

**Effort:** high. **Depends on:** Tasks 4, 5 and 6.

**Files:**
- Test: `cli/e2e/messageOverRestart.e2e.ts`

**Interfaces:**
- Consumes: the file's `agy`, `fake`, `enterHeld`, `updates` and `opened`; `e2e/harness/relayPhone.ts`.

- [ ] **Step 1: Add the tests.**

```ts
it('a phone over the relay, an update: its waiting message is refused once')
  // the phone's message_outcome frames for its messageId, `waiting` aside: [REFUSED]

it.each(FAKES)('%s, its Enter held back: the row says so without a word of it', async (engine) => {
  const rig = await fake(engine), held = await enterHeld(rig)
  await held.stop()
  const file = readFileSync(join(rig.d.dataDir, 'registry.json'), 'utf8')
  const row = JSON.parse(file).find((r: Row) => r.agentId === rig.id)
  expect(Object.keys(row.wordsInBox).sort()).toEqual(['at', 'process'])
  for (const words of ['the first ask', 'with many words', held.messageId]) expect(file).not.toContain(words)
})

it('a stop with messages waiting logs no word and no id')
  // agy with MESSAGE queued, then rig.restart(): rig.d.log() contains 'refused=1', not MESSAGE, not its messageId
```

  Use the harness's own name for the data folder if it isn't `dataDir`.

  And the committed "then Harness killed" tests wait for the row's mark in `registry.json` before the kill: the app hears
  "it waits" a moment before the mark is on disk, and a crash in that moment stays a known limit.

- [ ] **Step 2: Prove each can fail.** Undo one line at a time locally and see the test go red: Task 4's line in
  `updateTeardown` (the phone), Task 6's `settle` in `devices.ts` (the dial), Task 1's name in `load` (the committed
  "never joined" tests). Put each back, and record the results in the pull request.

- [ ] **Step 3: Run the file** on Linux, or on a Mac whose screen belongs to the account:
  `npm run test:e2e -- e2e/messageOverRestart.e2e.ts`. Expected: PASS, the dial's two included.

- [ ] **Step 4: Commit:** `test: the relay hears an update's answers, and nothing of the words is kept (#6058)`

## Dependency graph

- #6057 → T2, #6057 → T3
- T1 → T2
- T2 → T4, T3 → T4
- T4 → T7, T5 → T7, T6 → T7
- T1, T5 and T6 can start now. After #6057, T3 runs beside T1, T2, T5 and T6.
- Longest chain (4 tasks): T1 → T2 → T4 → T7.

## Verification

All against isolated daemons with stand-in engines and the fake backend. Never production, never a real account.

**End to end:**

| Where | What runs | What is seen |
|---|---|---|
| macOS, screen owned by the account | `npm run test:e2e -- e2e/messageOverRestart.e2e.ts` | All green, the dial's two included |
| Linux container | The same file | All green, the dial's two included. PR CI's `linux-e2e` runs it too, as the pull request changes it |
| Windows, the test computer or the VM | The specs of Tasks 1 to 6, then by hand: a stand-in Codex with its Enter held back and an Antigravity stand-in with a turn open; `harness stop`, start, send | The app hears `in_prompt` and `refused`, and the next message isn't joined. The stop there is a message, not a signal, and takes the same path. The file above uses tmux and Unix signals, so it doesn't run there |

- **The full CLI suite on the branch, once:** Actions → **CLI end to end** → Run workflow. It covers the stops, updates,
  gateway and dial flows beyond this file.

**Times, with nothing waiting:** the base and the branch side by side on one Mac, alternating, 20 of each: `harness stop`
until every process is gone, and an update from the old core's exit to the new one's `ready`. Report median and slowest.
The branch's median must be within the base's own run-to-run spread.

**What PR CI does not run** (docs/validation-and-release.md):
- **Coverage gates:** `npm run test:core` applies: core files and `src/services/` change. On the shared Mac, one full run at
  a time, through its lock.
- **The full end-to-end suite:** the one run above.
- **The serial specs on macOS:** `npx vitest run src/cable` in `cli`, since Task 6 changes how a port closes.
- **The rest** (Desktop on macOS, guest, Device app, VS Code, TUI, OS): none. Their areas don't change.

**Local gates:** `python3 scripts/local-checks.py --list` over these paths prints `cli-core` (`npm run test:core`, macOS) and
`cli-portability` (`npm run test:portability`, any). List again on the final head, then `--run` from a clean tree, and put
its fence in the pull request.

**Core review,** on the final head: `sessionInput.ts`, `leftInBox.ts`, `registry.ts`, `hostMove/gate.ts`,
`core/input.ts` and `main.ts`. Record the core diff's line hash beside the head, and
review again if it changes:

```bash
grep -v '^#' cli/src/architecture.coreFiles.txt | sed 's|^|cli/src/|' \
  | xargs git diff -U0 origin/main...HEAD -- | grep '^[+-]' | shasum -a 256
```

**On a real dial, once:** words spoken to an agent that is busy, then `harness stop`: "Not sent" is seen. The fake dial reads
the bytes, but can't show that the USB port hands them over as it closes, or that the screen keeps the line after. It
needs someone to look at the dial.

## Known and left out

A card's reply on the dial that the core holds for more than 3 s (`PANE_QUEUED_MS`) is answered as queued and no longer
listened for, so a refusal after that stays silent, at a stop, an update, or with no restart at all. It goes under "Found,
not done" in the pull request.
