# The dial keeps a Needs you row until the core closes its question (#5687) Implementation Plan

> **For agentic workers:** run this plan with docs/joining/phases.md phase 3. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** At a turn's start, the devices drop a question's row only when the core no longer has that question open.

**Architecture:** `CoreApi.questions.open(agentId)` reads the core's map of open questions. The devices process asks it
once, over the link it already has, at the start of a turn whose agent has a question open. The marks that guessed
(`askedStopped`, `noteAsked`, `turnsRunning`, the error card's, `queuedOpen`'s) go.

**Changed after the review (2026-12-19):** Tasks 3 and 4 are dropped, and the core's `sayHeld` stays. The phone lets go
of a question at its turn's end and needs it said again (design, decision 2). What this plan says below of `sayHeld`
going, and that no other client needs it, is wrong.

**Tech Stack:** TypeScript, Node 24.22.3, Vitest with fake timers, the CLI end-to-end harness (`IsolatedDaemon`,
`FakeBackend`, `FakeDial`, `startFleet`).

**Spec:** `docs/plans/2026-12-18-open-question-read-design.md`. It and this plan are written on #5710's head
(`88e16042d0`). Once #5710 merges, rebase onto `main` before the final gates.

## Global Constraints

- The core grows by one read of what it holds: no new state, timer or pane read, and no word of a dial or the devices.
- The answer is the request id or null. No question words, no kind.
- One ask per start of a turn whose agent has a question open. None without one. No polling.
- A core that does not know the query, or has gone, reads as null: the row goes at that start, as today.
- Unchanged: when a ring sounds, the quota row, `failedAhead`, how the core reads a pane and when it closes a question.
- Nothing new is sent between computers.
- Code and docs lines are at most 120 columns where the file's own lines are.
- Every `rm` writes each variable as `"${VAR:?}"` or is a literal path, for example
  `rm -f "${S:?}/${n:?}/cli/src/services/devices.spec.ts.headspec"`.
- Never a bare `tmux kill-server`: always `env -u TMUX -u TMUX_PANE tmux -S "${SOCK:?}" kill-server`. Kill a process
  only by its exact pid. Fakes and throwaway homes only.

## Review Focus

1. **The core goes, restarts or is older than the devices as they ask:** the row goes at that start, with nothing
   thrown. Task 1 (`devicesProcess.spec.ts`).
2. **The same dialog drawn again while the answer waits in a busy devices process,** under the same id, as a dialog's
   id is its kind's: the new row stays. Task 2.
3. **The agent deleted between the ask and the answer:** no row comes back, and its wait is counted once, as gone.
   Task 2.
4. **The dial unplugged with the menu up and no window open:** the core reads no pane, so the menu stays through the
   next start, unseen, and goes at the core's close with no ring. Task 2.
5. **A queued question's next on the person's other computer:** it takes the first's place and does not ring that
   computer's dial a second time. The core's `sayHeld` covers it, as before this change.

## What the code settles

**A dial on another computer already counts.** No presence change and no added read.
- That computer's devices open a full lane as its dial attaches (`cable/cableHost.ts` `onDialAttached` to
  `fleet.online()`), and release it as the dial goes (`onDialGone`). The lane follows the plug, not the screen, so a
  dial that sleeps still counts.
- The backend attaches a commander to every machine of the account for that lane (`backend/src/lib/deviceWs.ts`
  `watchMachines`). Send-only lanes do not count (`backend/src/lib/registry.ts` `clientCounts`).
- Here, `hasCommander()` is `commanderCount > 0` (`backendSocket.ts:355`), not the machine the dial follows. It feeds
  `deviceIsWatching` (`core/main.ts:1237`), `someoneCanAnswer` (`:1240`) and the watcher's `hasDevice`
  (`core/questions.ts:114`).
- So the watcher reads the pane every 1.5 s from a start and closes a menu that has gone after two reads, about 3 s in.
- Unplugged, or its computer off: the count is 0, and no dial shows anything. As a dial comes back the core reads again.
- **Pane reads added with 128 agents: 0.** Added queries: at most one a turn start with a question open, so 128 for 128
  such starts at once. Each is one map lookup and one small frame each way on the local socket.

**What reaches a dial on another computer today** is the question's frame, not the row (`device/deviceFleet.ts` drops
the dialogs too, as answered on their own computer). It closes when the agent's core closes the question, never at a
start. #5683 will send the rows as well, and they follow the devices' row here.

**The core still holds the question when asked.** One local socket carries cards and answers in order: every card the
core sent before it answered is handled before the answer. For a queued question, the turn's end and the next start come
in one batch: `endTurn` only marks it, `start` unmarks it, and the open question stays as it was. The devices ask a
round trip later, after the recaps told the start. They get the queued id, or the next one's, whose card came first.

**Who else uses the question `sayHeld` says again:** the phone, which lets go of a question at its turn's end, and the
devices of the person's other computer (`farQueued`). Both need it, so it stays. The windows, the Wi-Fi device, the
recaps (`AgentNotifications`), the tool watches and shared chats key it by its request id and do not need it.

**During an update** the devices and the core can differ for a moment. New devices on an old core drop the row at the
start, as today, and a queued question's too, which comes back as a dial attaches. Old devices on a new core work
as before: the core still says a queued question again.

## Files

In the core's process:
- `cli/src/core/api.ts`: `questions.open` in `CoreApi`.
- `cli/src/core/questions.ts`: `openRequestId`, the lookup.
- `cli/src/core/main.ts`: wires `open`.
- `cli/src/core/devicesLink.ts`: the query `openQuestion`.
- `cli/src/lib/questionController.ts`: comments only.

Outside it:
- `cli/src/services/devices.ts`: asks at a start; the marks go.
- `cli/src/services/devicesProcess.ts`: asks the query; no answer is null.
- `cli/src/services/`: `processCoreApi.ts`, `modelsProcess.ts`, `searchProcess.ts`, `viewersProcess.ts` and
  `workspacesProcess.ts`, and `cli/src/testing/fakeCore.ts`: their `open` answers null.
- `cli/e2e/fleet.e2e.ts`: the condition, between two computers.

No line of `cli/src/architecture.coreFiles.txt` or `architecture.coreSpecs.txt` changes: all five core files and their
specs are listed already, and nothing new is imported.

## Order

| Task | Depends on | Core | Effort |
|---|---|---|---|
| 1. The core says which question is open | none | yes | high |
| 2. The devices ask at a turn's start | 1 | no | xhigh |
| 3 (dropped). A queued question from another computer | none; shares Task 2's files, so never beside it | no | high |
| 4 (dropped). The core no longer says the queued question again | 2, 3 | yes | high |
| 5. The condition, between two computers | none | no | high |

---

### Task 1: The core says which question is open

**Files:**
- Modify: `cli/src/core/api.ts`, `cli/src/core/questions.ts`, `cli/src/core/main.ts`, `cli/src/core/devicesLink.ts`
- Modify: `cli/src/services/devicesProcess.ts`, `processCoreApi.ts`, `modelsProcess.ts`, `searchProcess.ts`,
  `viewersProcess.ts`, `workspacesProcess.ts`, and `cli/src/testing/fakeCore.ts`
- Test: `cli/src/core/questions.spec.ts`, `cli/src/core/devicesLink.spec.ts`, `cli/src/core/api.spec.ts`,
  `cli/src/services/devicesProcess.spec.ts`

**Interfaces:**
- Produces: `CoreApi['questions']['open'](agentId: string): Promise<string | null>`. It never rejects in the devices
  process. `fakeCore()`'s is `vi.fn(async () => null)`.
- Produces: the link query `openQuestion`, `{ agentId }` to `{ open: string | null }`. The key is `open`, not
  `requestId`: `core/serviceLinks.ts` puts the query's own `requestId` over the answer's.

- [ ] **Step 1: Write the failing tests**

`core/questions.spec.ts`, in `describe('questions')`:

```ts
it('says which question an agent has open by its id alone, and none once it closed (#5687)', () => {
  const { asking } = setup()
  const watcher = given(asking.questionWatcher)
  expect(asking.openRequestId('a1')).toBeNull()
  watcher.onQuestion('s1', 'r1', [{ q: 'Ship it?', options: [] }])
  expect(asking.openRequestId('a1')).toBe('r1')
  watcher.onDialog('s1', 'd_1', 'account')
  expect(asking.openRequestId('a1')).toBe('d_1')
  watcher.onQuestionGone('s1', 'd_1')
  expect(asking.openRequestId('a1')).toBeNull()
})

it('says it for an agent not bound yet, and after its conversation bound (#5687)', () => {
  let session = { agentId: 'a7', engine: 'claude' } as RegisteredSession
  const { asking } = setup({ resolve: (id) => id === 'a7' || id === 's7' ? session : undefined })
  const watcher = given(asking.questionWatcher)
  watcher.onQuestion('a7', 'r7', [{ q: 'Ship it?', options: [] }])
  expect(asking.openRequestId('a7')).toBe('r7')
  session = { ...session, sessionId: 's7' } as RegisteredSession
  watcher.onRekey('a7', 's7')
  expect(asking.openRequestId('a7')).toBe('r7')
})
```

`core/devicesLink.spec.ts`, beside `answerReviewed`:

```ts
expect(await devices.answer('openQuestion', { agentId: 'a1' })).toEqual({ open: null })
vi.mocked(core.questions.open).mockResolvedValue('r1')
expect(await devices.answer('openQuestion', { agentId: 'a1' })).toEqual({ open: 'r1' })
expect(core.questions.open).toHaveBeenLastCalledWith('a1')
```

`services/devicesProcess.spec.ts`, beside `answerReviewed`:

```ts
f.answer('openQuestion', { open: 'r1' })
expect(await api.questions.open('a1')).toBe('r1')
// None open, an older core, or a core that went: each reads as none.
for (const answer of [{ open: null }, { error: 'UNKNOWN_QUERY' }, { open: 7 }, new Error('the core went away')]) {
  f.answer('openQuestion', answer)
  expect(await api.questions.open('a1')).toBeNull()
}
```

- [ ] **Step 2: Run them to see them fail.** In `cli/`:
  `npx vitest run src/core/questions.spec.ts src/core/devicesLink.spec.ts src/services/devicesProcess.spec.ts`.
  Expected: FAIL, `openRequestId` and `questions.open` are not functions, `openQuestion` is an unknown query. Commit.
- [ ] **Step 3: Implement**
  - `core/questions.ts`: `openRequestId(agentId: string): string | null`, in the returned object. One `get` on
    `openQuestions` by `resolve(agentId)?.sessionId || agentId`, then its `payload.requestId`. No second lookup: a start
    moves an open question to its new session (`start`, `watch`, `bound`, `onRekey`) before the recaps tell that start.
  - `core/api.ts`: `open` in `questions`, with the comment "The id of the question this agent has open now, or null:
    what the core already holds, with no read of the pane."
  - `core/main.ts`: `open: async (agentId) => asking.openRequestId(agentId)`.
  - `core/devicesLink.ts`: `openQuestion`, beside `answerReviewed`, the agent id through `text()`.
  - `services/devicesProcess.ts`: `open`, as `activitySnapshot` falls back: a rejection or an answer that is no string
    is null.
  - The five service stubs and `fakeCore.ts`: `open` answers null. `core/api.spec.ts:155` gains `open: vi.fn()`.
- [ ] **Step 4: Run them to see them pass,** with `src/core/api.spec.ts`, `src/architecture.spec.ts` and
  `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `The core says which question an agent has open (#5687)`.

---

### Task 2: The devices ask at a turn's start

**Files:**
- Modify: `cli/src/services/devices.ts`
- Test: `cli/src/services/devices.spec.ts`

**Interfaces:**
- Consumes: `core.questions.open(agentId): Promise<string | null>` (Task 1), as `vi.mocked(core.questions.open)`.

- [ ] **Step 1: Write the first failing test, order 1 of the spec,** in `describe('closed by its agent's next turn
  start with no dial attached (#5681)')`:

```ts
// No dial streams this computer, so no working card comes: the mark took the dialog for one read before its own turn's
// start, and its failure kept the row through the next.
it('a dialog of a running turn that then failed, its close lost, goes at the next start (#5687)', async () => {
  const { port } = withNeeds({ core: codexPane() })
  port.swarms(null)
  await host().listAgentSnapshot()
  for (const frame of [unstreamed(), dialog('d_1'), failed('Something went wrong.')]) port.card(frame)
  await vi.advanceTimersByTimeAsync(0)
  expect(rows()).toHaveLength(1)
  port.card(unstreamed())
  await vi.advanceTimersByTimeAsync(0)
  expect(rows()).toEqual([])
})
```

`dialog(id)` is the frame the neighbours write out:
`{ type: 'commander_question', agentId: 'h1', payload: { requestId: id, questions: [], dialog: 'daemon' } }`.

- [ ] **Step 2: Write the other tests,** in a `describe('a row and the core\'s open question (#5687)')` beside #5681's,
  under the parent that holds `failed` and `MENU_Q`. `dialog` and #5681's `unstreamed` move up to that parent.

Orders 2 to 4, as one table. Each tells its frames, then the late start while the core has `d_1` open: the row stays,
under its id. Then a start once the core has none: the row goes.

```ts
it.each<[string, () => Array<Record<string, unknown>>, () => Record<string, unknown>]>([
  ['of a turn that does not fail', () => [dialog('d_1')], turnStarted],
  ['after a failure, another dialog closed before it',
    () => [dialog('d_0'), closed('d_0'), failed('Something went wrong.'), dialog('d_1')], turnStarted],
  ['after a turn whose end was never told, the dial gone',
    () => [turnStarted(), processing(), dialog('d_1'), failed('Something went wrong.')], unstreamed],
])('a dialog %s keeps its row through a late start while the core has it open', async (_, frames, late) => { … })
```

The read and its races. The answer is a promise the test settles, and a dial is plugged where a count is read:
- `asks once at a start with a question open, and not at one without`. A start: no call. `question('r1')` and a start:
  calls `[['h1']]`. `closed('r1')` and a start: still that one call.
- `a question announced before the answer comes stays`. `question('r1')`, a start, `question('r2')`, the answer null:
  the row is r2's, and a notice held back stays held.
- `the same dialog said again before the answer comes stays`. `dialog('d_1')`, a start, `dialog('d_1')`, the answer
  null: one row, under its id, rung once.
- `a close before the answer lets the notice out once`. `question('r1')`, a notice held back, a start, `closed('r1')`,
  the answer null: one `shown:` ask.
- `two starts before their answers drop the row once`. `question('r1')`, a notice held back, two starts, both answers
  null: no row of r1, one `shown:` ask.
- `an agent deleted before the answer is counted gone, once`. `question('r1')`, a start, `deleted()`, the answer null:
  no row, `dial_wait_none` is 1, and no other `dial_wait_` count.
- `an older question a newer one replaced ends its wait at the start`. `question('r1')`, `question('r2')`, a start, the
  answer 'r2': one `dial_wait_elsewhere_` count, and r2's row stays.

The condition, at this layer, with no dial attached here:

```ts
it.each([['shown to a dial', turnStarted], ['shown to none', unstreamed]])(
  'the menu stays at a start %s while the core has it open, its quota row gone, and goes at the core\'s close',
  async (_, start) => {
    const core = bound()
    vi.mocked(core.questions.open).mockResolvedValue('m1')
    const { port, listener } = withNeeds({ core })
    port.swarms(null)
    await host().listAgentSnapshot()
    listener.quota({ engine: 'claude', sessionId: 's-h1', ...WEEKLY })
    port.card(question('m1', [MENU_Q]))
    port.card(start())
    await vi.advanceTimersByTimeAsync(0)
    expect(rows()).toEqual([expect.objectContaining({ agentId: 'h1', act: 'm' })])
    port.card(closed('m1'))
    expect(rows()).toEqual([])
  })
```

- [ ] **Step 3: Run them to see them fail.** `npx vitest run src/services/devices.spec.ts -t '#5687'`.
  Expected: FAIL in order 1 (one row is left), in orders 2 to 4, the condition and the older question (the row goes at
  the start), in the first read (`open` is never called), the dialog said again (rung twice) and the deleted agent
  (counted answered). The other three hold before the change too: guards. Commit, naming them in the message.
- [ ] **Step 4: Implement in `services/devices.ts`**
  - `questionsOpen` becomes `Map<string, { requestId: string; queued: boolean }>`, a new object at every announcement,
    said again or not. It takes over `queuedOpen`: `follows` is
    `!!queued && open?.queued === true && open.requestId !== requestId`.
  - In the `turn_started` block, in place of everything from `const ahead` to `reaskNotice`:

```ts
const noted = questionsOpen.get(agentId)
questionsEnded(agentId, 'answered', noted?.requestId)
if (noted) void core.questions.open(agentId).then((held) => part.call('dial', () => {
  // Announced again or replaced since the ask, under the same id too: that one is not this start's to end.
  if (held === noted.requestId || questionsOpen.get(agentId) !== noted) return
  questionsOpen.delete(agentId)
  questionsEnded(agentId, 'answered')
  needs.paneClosed(agentId, noted.requestId)
  reaskNotice(agentId)
}))
```

  - Waits of questions another one replaced still end at once: the core holds one question an agent, the newest.
  - Gone: `queuedOpen`, `askedStopped`, `turnsRunning`, `noteAsked` and its two calls, the error card's mark, the two
    lines that keep `turnsRunning`, and their deletes at `agent_deleted`. `markNewest` and `RANG_MAX` stay (`noteRang`).
  - Comments: the block's says the core is asked and why its answer is enough. Those over `questionWaits`,
    `questionsEnded` and `questionsOpen` lose "said again".
- [ ] **Step 5: Change the specs that assumed the old marks.** A start's row now goes after a flush,
  `await vi.advanceTimersByTimeAsync(0)`. `aQueue(run, open: string | null = null)` takes what the core has open.

  #5682's:
  - `%s asked before its failed turn's start was told …` and `a dialog read after its turn's failure, before that
    turn's start was told, …`: the core has the id open at the first start, none at the next.
  - Deleted, as each proved one rule of the marks and Step 2's table holds at any order:
    - `a dialog after a closed one, read before its failed turn's start, …`
    - `a dialog said again between its failure and its late start …`
    - `a dialog in a turn told started, its working card behind a done's token read, …`
    - `a dialog asked after %s keeps its row …`
    - `a kept dialog %s`
  - `a menu announced while its agent is stopped goes at the next start` gains `once the core closed it`, and the flush.
  - #5681's own table stays as it is: the core has the menu closed there.

  #5520's, where `open` answers the queued id unless said otherwise:
  - `after %s, the next rings as a new row and counts`: the case of its turn's end and the next's start is named
    `…, the core having it no more`, and `open` answers null.
  - `the next after its turn's end and the next's start, in one batch, takes the row in place`: the second `qu_1` card
    goes. `calls('question')` is `['qu_1']`, `said()` is `rang`, `kept`, and `alerts()` has 1.
  - `a row said again keeps its place through one turn's start, not the next` becomes `a queued row stays through every
    start while the core has it open, and goes at the first without`, the card told once.
  - `a stopping question that took a queued one's slot still goes at its turn's start`: `open` answers null.
  - `the dial's waits end the first as the next takes its row, …`, its case with a turn's end and start between, and
    `of a Harness pane, after its turn's end and the next's start, is the first's one ring`: the second card of the
    first question goes. The counts stay.

  The notices':
  - `a question left open by its turn holds back no notice of the next` and `a notice held back by a question its turn
    left open is asked as the next turn starts`: the flush after the start.
  - `a queued question the core says again as the next turn starts holds its notice back until its close` becomes
    `a queued question the core still has open …`, the second card gone.
  - `a queued question the core did not say again as the next turn starts lets its notice out then` becomes `a queued
    question the core has no more …`, `open` null, and the flush.
- [ ] **Step 6: Run the whole file to see it pass.** `npx vitest run src/services/devices.spec.ts` and
  `npm run typecheck`. Expected: PASS. `grep -rnE 'askedStopped|noteAsked|turnsRunning|queuedOpen' src` finds nothing.
- [ ] **Step 7: Commit** `The devices drop a question's row at a start only once the core closed it (#5687)`.

---

### Task 3 (dropped): A queued question from another computer keeps its place

The dial host of the person's other computer keeps a queued question's place through a start only if it was said again
(`farQueued.said`). Without `sayHeld`, the next one would ring there a second time. That host cannot ask the far core:
nothing new goes between computers. It keeps the place through one start with no second word, which is what a question
said again gets today. A close lost on the way still outlives one turn at most.

**Files:**
- Modify: `cli/src/services/devices.ts` (`farQueued`, the fleet's `question`)
- Test: `cli/src/services/devices.spec.ts`

**Interfaces:** none.

- [ ] **Step 1: Change the tests first**
  - `the next after its turn's end and the next's start is held in its place`: the second `tell(far('qu_1'))` goes.
    `calls('question')` is `['qu_1']`, `calls('hold')` is `[['b1', 'qu_2', [NEXT], true]]`, `alerts()` has 1.
  - `said again, its place is kept through one turn's start, not the next` is named `its place is kept through one
    turn's start, not the next` and loses the second `tell(far('qu_1'))`: `calls('question')` is `['qu_1', 'qu_2']`, no
    hold.
  - `after %s, the next rings` loses its case `its next turn's start, its computer not saying it again`: the test above
    holds it.
  - `of another computer's agent, after its turn's end and the next's start, is the first's one ring`: the second
    `far('r1')` goes, the counts as they are.
- [ ] **Step 2: Run them to see them fail.** `npx vitest run src/services/devices.spec.ts -t "another computer"`.
  Expected: FAIL in the first and the last: the next rings. Commit.
- [ ] **Step 3: Implement.** `farQueued` is set with `said: true` at every announcement, the first too. The start's two
  lines stay. The map's comment says "said since its turn last started".
- [ ] **Step 4: Run the file to see it pass.**
- [ ] **Step 5: Commit** `A queued question from another computer keeps its place with no second word (#5687)`.

---

### Task 4 (dropped): The core no longer says the queued question again

**Files:**
- Modify: `cli/src/lib/questionController.ts` (`start`, `sayHeld`)
- Test: `cli/src/lib/questionController.queued.spec.ts`

**Interfaces:** none. `sayQueued` stays, for `queuedShown`.

- [ ] **Step 1: Change the tests first**

```ts
it.each<[string, (watcher: QuestionWatcher) => void, Array<[string, string]>]>([
  ['the one held, nothing more', () => {}, [['question', A]]],
  ['the one held answered before, the next', (w) => w.queuedAnswered('s1', A), [['question', A], ['question', B]]],
])('a turn that takes the row over says nothing at once, and at the next read: %s', async (_name, before, after) => {
  const t = watching()
  t.watcher.noteQueuedQuestions('s1', 'c1', [Q1, Q2])
  await t.show(pane(LINE))
  before(t.watcher)
  t.watcher.linger('s1', 'turn')
  t.watcher.start('s1')
  expect(t.calls).toEqual([['question', A]])
  await t.show(pane(LINE))
  expect(t.calls).toEqual(after)
  t.watcher.stopAll()
})
```

  It replaces `a turn that takes the row over says it again at once: %s`.
  - `a start told again mid-turn says the row held again, under its id` becomes `a start told again mid-turn says
    nothing`: the calls stay `[['question', A]]`, after the start and after the next read.
  - `an answer that ends the turn and starts the next keeps the call's others: …`: one `['question', A]` fewer, twice.
  - `a start told again mid-turn says nothing when no queued row is held` goes: nothing is left to tell apart.
  - `a turn that takes over a row whose questions are gone says nothing and still watches` stays.
- [ ] **Step 2: Run them to see them fail.** `npx vitest run src/lib/questionController.queued.spec.ts`.
  Expected: FAIL, a second `['question', …]` at the start. Commit.
- [ ] **Step 3: Implement.** `sayHeld`, its comment, its call in `start` and the second half of the comment over
  `ending.delete` go. Nothing else in the file changes.
- [ ] **Step 4: Run them to see them pass,** with `src/lib/questionController.spec.ts` and
  `src/core/questions.spec.ts`.
- [ ] **Step 5: Commit** `The core says a queued question once (#5687)`.

---

### Task 5: The condition, between two computers

The leader's condition holds today, as "What the code settles" shows, so this test passes before the change too. It is a
guard, and its commit and the pull request say so. What is red first is Task 2's menu test: the row now waits for the
core's close, where a start dropped it.

**Files:**
- Test: `cli/e2e/fleet.e2e.ts`

**Interfaces:** the file's own `fresh`, `linked`, `row` and `routeSend`.

- [ ] **Step 1: Write the test,** after `the dial on A stops a turn, answers a question and forks an agent, each on B`:
  `a question that left B's pane goes from the dial on A within seconds, with no window on B (#5687)`.
  1. `fresh({ dialOnA: true })`, `linked(f)`, read B's `tmuxPane` from `row(onB, agentId)`, then `onB.close()`. From
     here B has no window and no dial.
  2. `routeSend(onA, agentId, '!ask')`, and wait for the dial's `question` frame of that agent.
  3. In B's pane, through `b.daemon.tmux.run('send-keys', …)`: `Escape`, wait for `(question cancelled)` in
     `b.daemon.capture(pane)`, then `-l 'go on'` and `Enter`, which starts B's next turn.
  4. `dial.next((m) => m.t === 'question.close' && m.agentId === agentId && m.id === question.id, 10_000, …, since)`.
     Print the milliseconds from `Escape`, for the pull request: the close may come before the next start.
  5. B's log from `onB.close()` on holds no `watcher paused · no device`: B's core counted the dial on A.
- [ ] **Step 2: Run it on the base and on the branch,** on Linux as in Verification, three times each. Expected: PASS.
- [ ] **Step 3: Commit** `A dial on another computer closes a question answered in the pane (#5687)`.

---

## Verification

**Local gates** (`python3 scripts/local-checks.py --list` over the changed paths answers one): `cli-core`, that is
`npm run test:core` in `cli/` on macOS, at the final head, with its receipt in the pull request. Also
`npm run typecheck`.

**End to end,** all with fake engines, fake dials, a fake backend and throwaway homes on Linux: the team's Podman
container, set up as `.github/actions/cli-e2e-setup` sets up CI. In `cli/`, one file at a time:
`npx vitest run --config vitest.e2e.ci.config.ts e2e/<file>`.

- `dialNeeds.e2e.ts`: #5682's case, a dialog's row that stays through its failed turn's late start and goes with the
  screen. The marks are gone, so it passes only on the core's answer.
- `dialStopped.e2e.ts`: #5681's case, a quota row that goes at the next turn with no dial plugged in.
- `codexQueuedQuestion.e2e.ts`: #5520's, one ring and the next question in its place.
- `fleet.e2e.ts`: Task 5, the condition, with its milliseconds. CI's `linux-e2e` runs it for this pull request.

By hand on GitHub, the first three run under **CI → Run workflow**, scope `linux-e2e`.

**What PR CI does not run:** `test:core` applies (above). The full end-to-end suite does not: the three files above are
the flows this changes, and they run locally. The serial, Desktop, Device app, VS Code, guest, TUI and OS checks do not:
none of their areas change.

**Core review:** by Builder07, asked through the leader, on the final head after the last rebase. Record the core
diff's line hash beside the head, and review again if it changes:

```bash
grep -v '^#' cli/src/architecture.coreFiles.txt | sed 's|^|cli/src/|' \
  | xargs git diff -U0 origin/main...HEAD -- | grep '^[+-]' | shasum -a 256
```

**#5683** changes `devices.ts` too and sends these rows to the person's other dials. Whichever lands second rebases and
runs `devices.spec.ts` again.

**A person is needed for:** nothing.

## For the pull request's body

**The condition:**
- Once the usage-limit menu has left the pane, its row goes within a few seconds of the next start, also when the only
  dial is on another computer and no window is open on the agent's.
- That dial already counted as somebody watching, so the core reads the pane: 0 pane reads added with 128 agents, and at
  most one lookup in the core per turn start with a question open.
- Red first: Task 2's menu test. `fleet.e2e.ts` guards the path between two computers: it passed before the change too,
  and measured `<ms>` from the question leaving the pane to its close on the other computer's dial.

**The person's other computers (AGENTS.md 14):**
- The computer the agent lives on decides its row. Its question reaches the dials of the other computers as a question
  and closes there when that computer's core closes it. The rows themselves do not cross yet (#5683).
- Nothing new is sent between computers.
- What cannot: a computer that is off cannot answer, and its cards close after a minute, as today.

**Known, and accepted:**
- With no dial anywhere and no window open, the core reads no pane, so a menu that left it stays open until the turn's
  end. Nobody sees it. A dial plugged in before then shows it for about 3 s, with no ring.
- A core that restarts as the devices ask drops the row at that start, then says a dialog still drawn again, which may
  ring again.

**Core:** `core/api.ts`, `core/questions.ts`, `core/main.ts`, `core/devicesLink.ts`, and comments in
`lib/questionController.ts`. No line of `architecture.coreFiles.txt` changes. Builder07's review: head `<sha>`, line
hash `<hash>`.