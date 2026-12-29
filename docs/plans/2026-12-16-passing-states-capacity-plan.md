# Passing states on the dial: the counts, then Codex's failed turns (#5547) Implementation Plan

> **For agentic workers:** run this plan with docs/joining/phases.md phase 3. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal (Part 1; Part 2's is in its section):** fixed-name day counts of every wait and failed turn the devices ring,
by source and kind, and how many cleared on their own within 5 s, read by the daily dial review. Nothing that rings, or
when, changes.

**Architecture:** a new unit, `cli/src/cable/ringCounts.ts`, holds one short record per ring in memory (a wait for at
most 5 s, a failed turn for at most 30 s, at most 64 of each) and adds the fixed names to the devices' usage sink
(`dial-usage.json`) as each record settles. `services/devices.ts` calls it with one-line `rung(...)` calls where it
already decides a ring, hears a clear, or sees the person act. All calls go through the `part.call('dialUsage')` guard
`count` uses, so a count that throws never reaches the ring. The gateway and the backend's report route take the new
names with no code change. The backend's daily review gets one block.

**Tech Stack:** TypeScript, vitest (fake timers), Fastify and zod (backend route), Prisma/Mongo (review read).

**Spec:** `docs/plans/2026-12-16-passing-states-capacity-design.md` (approved). Part 1 is Tasks 1-5 (merged, #5556).
Part 2 is Tasks 6-10, in "Part 2" below, from `main` at `069ce953cc` (#5545 merged).

## Global Constraints

- Names and numbers only: no text, id, model, path or account in a name, a log line or an error. Agent ids live only in
  the unit's two bounded maps.
- `cli/src/lib/dialUsageContract.ts` and `backend/src/types/dialUsage.ts` stay byte-identical
  (`backend/src/types/dialUsage.test.ts`). New lists and names are appended, nothing reordered or renamed: #5545 edits
  both copies and `services/devices.ts` too, and the rebase must stay small.
- The backend deploys before the CLI that sends the names.
- Counting reads what the ring path already decided and never changes order, timing or what is told
  (spec, Anti-goals). No new `await`, no new `inOrder`, no change to a tier.
- Hot path: one `Map` get or set per ring, clear and act. A timer only while a record is open; none at idle.
- Windows: the devices run inside the core's process there through `services/inline.ts`, a dynamic import the
  architecture walk passes over. `cable/ringCounts.ts` is imported only by `services/devices.ts`, so it is not in the
  core's static closure: no line in `cli/src/architecture.coreFiles.txt`, no door list. Its spec imports no file the core
  loads, so `cli/src/architecture.coreSpecs.txt` should not change: run `npx tsx scripts/gen-core-specs.ts` in `cli/` to
  confirm (the core gate fails if it is stale).
- No repository text names the other product the spec was compared with: describe the behavior in our own words.
- Every commit carries `Harness-Agent: Builder08 (builder, Claude Code, tab openharness-01)`.

### Terms the tasks share

- **Ring**: the devices tell an attached dial (`cable.isConnected`) a wait or a failed turn, loud (not a quiet hook wait,
  not a quiet quota row, not a silent summary).
- **Acted**: the person did something to that agent between its ring and its clear: answered or tapped it on the dial,
  sent it words (voice, Reply, Clarify, plain words, the window's ⌘K), prompted it (a hook's prompt source `person`,
  `dial` or `clarify`; a Harness agent's turn start with its tile on the window in front, Question 1), the window came
  over its wait (`heldOnTab`), or the person was with it at the ring (`outsidePresent`; else `alreadyOnScreen`).
- **Settle**: the moment a record's names are added. A wait: its close (decided at the end of that task, see Task 2), or
  5 s after its ring, or its agent leaving. A failed turn: 30 s after its ring, its agent's next turn start, or its
  leaving. Also the devices stopping.

## Review Focus

1. **The person's prompt that ends a hook wait comes inside the same hook event.** `observed.ingest` emits
   synchronously, so `showWaits` closes the wait before `port.observed` knows the prompt source. Expected: not cleared.
   Pinned in Task 4 (the unit's end-of-task decision, Task 2, makes it work).
2. **A pane question told again** (the core tells open questions again as a dial comes). Expected: one ring. Pinned in
   Task 4 (fresh only when `questionWaits` does not hold the request).
3. **A failed turn told twice**: the error card then the quota row within 30 s, or the row first. Expected: one ring of
   kind `quota`. A quiet quota row after an error that rang: still one ring, kind `quota`. Pinned in Task 5.
4. **The failed turn's own start told after its failure** (`behindEnd(agentId, 'start')`, a Codex rollout read in one
   go). Expected: no clear; it is not the next turn. Pinned in Task 4 (the start is skipped) and Task 5 (the ring stays
   uncleared).
5. **The devices stopping with records open**. Expected: each counted once, before the usage file closes; nothing after.
   Pinned in Task 2 (unit) and Task 4 (devices).

Accepted limits, said in the review's limit line (Task 3): a permission prompt answered in the agent's own terminal ends
its wait with no signal of the person; a turn start dispatched before its failed card's queued dispatch (a card waits at
most `TOKENS_WAIT_MS` behind a done) leaves that ring uncleared; dial words to a Harness agent whose `voiceEnded` lands
after the turn started are seen through `paneSend` only.

---

### Task 1: The twenty names in the contract

**Effort:** medium. **Depends on:** none. **Shares files with:** none.

**Files:**
- Modify: `cli/src/lib/dialUsageContract.ts`, `backend/src/types/dialUsage.ts` (the same bytes)
- Modify: `docs/product-measurement.md` (one row in "The dial's counts")
- Test: `cli/src/lib/dialUsageContract.spec.ts`, `backend/src/routes/productUsage.test.ts`

**Interfaces:**
- Produces, appended after `DIAL_NEEDS_ROW_KINDS` and its types:
  `DIAL_RING_WAIT_SOURCES = ['harness', 'hook', 'remote'] as const`,
  `DIAL_RING_FAILED_SOURCES = ['harness', 'hook', 'herdr_core', 'listing', 'remote'] as const`,
  `DIAL_RING_FAILED_KINDS = ['quota', 'capacity', 'other'] as const`, and their types `DialRingWaitSource`,
  `DialRingFailedSource`, `DialRingFailedKind`.
- Appended at the end of `DIAL_DEVICE_METRICS`: `dial_ring_wait_<s>`, `dial_ring_wait_<s>_cleared_5s` for each wait
  source; `dial_ring_failed_<s>`, `dial_ring_failed_<s>_cleared_5s` for each failed source;
  `dial_ring_failed_kind_<k>`; `'dial_ring_installation_days'`. The flag needs no code: `DIAL_FLAG_METRICS` reads it by
  its name.

- [ ] **Step 1: Write the failing tests**

In `dialUsageContract.spec.ts`, written out from the spec's table, not from the lists:

```ts
it('names the rings and passing states: twenty names, one computer flag', () => {
  const twenty = [...['harness', 'hook', 'remote'].flatMap((s) => [`dial_ring_wait_${s}`, `dial_ring_wait_${s}_cleared_5s`]),
    ...['harness', 'hook', 'herdr_core', 'listing', 'remote'].flatMap((s) => [`dial_ring_failed_${s}`, `dial_ring_failed_${s}_cleared_5s`]),
    ...['quota', 'capacity', 'other'].map((k) => `dial_ring_failed_kind_${k}`), 'dial_ring_installation_days']
  expect(twenty).toHaveLength(20)
  expect(DIAL_DEVICE_METRICS.filter((m) => /^dial_ring_/.test(m)).sort()).toEqual([...twenty].sort())
  expect(DIAL_FLAG_METRICS.filter((m) => /^dial_ring_/.test(m))).toEqual(['dial_ring_installation_days'])
  const usage = new Set<string>(DIAL_USAGE_METRICS)
  for (const name of twenty) expect(usage.has(name), name).toBe(true)
})
```

In `productUsage.test.ts`, beside "takes the stops heard": `it('takes the rings and passing states')` submits the same
twenty names at 1 with `context: cli` and expects 200 and `ingestProductUsage` called once with them.

- [ ] **Step 2: Run them to see them fail**

`cd cli && npx vitest run src/lib/dialUsageContract.spec.ts` (fails: no `dial_ring_` name) and
`cd backend && npx vitest run src/routes/productUsage.test.ts -t "rings"` (400: every name is unknown).

- [ ] **Step 3: Add the lists and names to the CLI copy, then copy the file whole to the backend**

Comment the block with the spec's path and one line of what it counts. Then `cp cli/src/lib/dialUsageContract.ts
backend/src/types/dialUsage.ts`.

- [ ] **Step 4: Add the row to `docs/product-measurement.md`**

Question "Do passing states ring?"; Signal: the twenty names in the table's `<a\|b>` style; Interpretation: what a ring,
each source, each kind and "cleared on its own within 5 s" mean (the Terms above), counted as each ring settles on that
day, at most 30 s after it rang; a failed turn told twice is one ring.

- [ ] **Step 5: Run both tests, and the backend's byte check**

`npx vitest run src/lib/dialUsageContract.spec.ts` in `cli/`; `npx vitest run src/routes/productUsage.test.ts
src/types/dialUsage.test.ts` in `backend/`. All pass, the 8 KiB report test too.

- [ ] **Step 6: Commit** the five files, with the trailer.

### Task 2: The ring records (`cable/ringCounts.ts`)

**Effort:** high. **Depends on:** Task 1 (its lists and types). **Shares files with:** none.

**Files:**
- Create: `cli/src/cable/ringCounts.ts`, `cli/src/cable/ringCounts.spec.ts`
- Modify: `cli/AGENTS.md` (the devices row of "The processes": one clause on these records and their bounds)

**Interfaces:**
- Consumes: `DialUsageSink['add']`, the Task 1 lists and types, `quotaStop` and `QUOTA_TEXT_MAX` from
  `cable/quotaStop.ts`.
- Produces:
  - `RING_CLEAR_MS = 5_000`, `RING_SETTLE_MS = 30_000`, `RINGS_KEPT = 64`
  - `interface OutsideRing { source: 'hook' | 'herdr_core' | 'listing'; present: boolean }` (Part 2 adds `rollout`)
  - `interface RingCountsDeps { sink: Pick<DialUsageSink, 'add'>; now(): number /* monotonic ms */; after(ms: number,
    run: () => void): () => void }`
  - `createRingCounts(deps: RingCountsDeps): RingCounts`, where `RingCounts` is:
    - `waitRang(key: string, agentId: string, source: DialRingWaitSource, present: boolean): void`: opens a wait
      record; a key it holds is the same ring and changes nothing.
    - `waitClosed(key: string): void`: the wait's source closed it. Cleared when the close came within
      `RING_CLEAR_MS` of the ring and nothing acted on that agent before the close or in the same task as it. Decided
      by `after(0, ...)`: `ObservedSource.ingest` emits before the devices know the hook's prompt source (Review Focus 1).
    - `failedRang(agentId: string, source: DialRingFailedSource, kind: DialRingFailedKind, present: boolean): void`:
      opens a failed record; with one open for that agent it is the same ring: the stronger kind stays
      (`quota` > `capacity` > `other`), source unchanged, `present` marks it acted.
    - `failedKind(agentId: string, kind: DialRingFailedKind): void`: raises an open record's kind; opens none.
    - `turnStarted(agentId: string, byPerson: boolean): void`: `byPerson` acts on all its records; then its failed
      record, if open, is cleared when within 5 s, not acted and not yet decided, and settles.
    - `errorLeft(agentId: string): void`: its listed state left `error` without a turn start: decides the clear as
      above; the record stays until it settles (a quota report can still name its kind).
    - `acted(agentId: string): void`: marks its open records acted, none already decided.
    - `left(agentId: string): void`: its records settle at once, none cleared (Question 2).
    - `stop(): void`: every open record settles as it stands; nothing counts after.
  - `failedKindOf(text: string, now: number): DialRingFailedKind`: `quota` when `quotaStop(text, now)` reads a stop,
    `capacity` when the text starts with Codex's `Selected model is at capacity` and is at most `QUOTA_TEXT_MAX` long
    (anchored as `quotaStop` is, so an answer quoting the sentence is not one), else `other`.
  - `ringRemote(agentId: string, machineId?: string): boolean`: another computer's card (it carries `machineId`) or a
    cloud agent (`cloud_`, as `lib/cloudAgents.ts` names it).
- Settling adds, each once: a wait `dial_ring_wait_<source>`, `_cleared_5s` when cleared, `dial_ring_installation_days`;
  a failed turn `dial_ring_failed_<source>`, `_cleared_5s` when cleared, `dial_ring_failed_kind_<kind>`, the flag.
  At most `RINGS_KEPT` wait records and as many failed ones: a ring past that settles the oldest of its map first.

- [ ] **Step 1: Write the failing spec**

Fake timers; `now: () => Date.now()`; `after` on `setTimeout`; a sink that tallies names into `counts`. Tests (exact
results; `F` = `dial_ring_installation_days: 1`):

- a wait closed at 2 s: after `advanceTimersByTime(0)`, `{ dial_ring_wait_hook: 1, dial_ring_wait_hook_cleared_5s: 1, F }`
- a wait closed at 6 s: `{ dial_ring_wait_hook: 1, F }` at 5 s, and nothing more at its close
- `it.each`, each only `{ dial_ring_wait_hook: 1, F }`: `acted('a')` at 1 s then the close at 2 s; the close then
  `acted('a')` in the same task; the close then `turnStarted('a', true)` in the same task; rung with `present: true`
- `waitRang` twice for one held key, closed at 2 s: counted once
- a failed turn, `turnStarted('a', false)` at 3 s: at once
  `{ dial_ring_failed_harness: 1, dial_ring_failed_harness_cleared_5s: 1, dial_ring_failed_kind_other: 1, F }`; at 6 s
  without `_cleared_5s`; `byPerson` at 3 s without it
- `errorLeft` at 2 s, `failedKind('a', 'quota')` at 10 s: `{}` until 30 s, then
  `{ dial_ring_failed_listing: 1, dial_ring_failed_listing_cleared_5s: 1, dial_ring_failed_kind_quota: 1, F }`
- `failedRang('a', 'hook', 'other')` then `failedRang('a', 'harness', 'quota')`: at 30 s
  `{ dial_ring_failed_hook: 1, dial_ring_failed_kind_quota: 1, F }`; `failedKind` with no record: `{}` forever
- a wait and a failed turn of `a`, the wait closed and `left('a')` in the same task at 1 s:
  `{ dial_ring_wait_hook: 1, dial_ring_failed_hook: 1, dial_ring_failed_kind_other: 1, F }`, no `_cleared_5s`
- 65 agents' failed rings: right after the 65th, `{ dial_ring_failed_listing: 1, dial_ring_failed_kind_other: 1, F }`
  (the first, settled); `stop()` brings `dial_ring_failed_listing` to 65
- no ring: `vi.getTimerCount()` is 0; after a record settles, 0 again
- `stop()` with a wait and a failed record open: each counted once; a later `waitClosed`, `turnStarted` or timer adds
  nothing
- `failedKindOf`: each `QUOTA_CASES` text with a stop is `quota`; the row `'Codex selected model at capacity'`
  (`cable/__fixtures__/quotaStops.ts`) is `capacity`; `''`, `'The log says "Selected model is at capacity."'` and the
  capacity text padded past `QUOTA_TEXT_MAX` are `other`
- `ringRemote('far', 'mac-mini')` and `ringRemote('cloud_x')` true, `ringRemote('h1')` false

- [ ] **Step 2: Run it to see it fail**

`cd cli && npx vitest run src/cable/ringCounts.spec.ts`: fails, no module.

- [ ] **Step 3: Write `cable/ringCounts.ts`**

Two maps, `waits: Map<string, WaitRecord>` by key and `failed: Map<string, FailedRecord>` by agent, oldest first. A
record holds its agent, source, kind (failed), ring time, `acted`, `cleared?: boolean` once decided, and its timer's
cancel. One timer a record (`RING_CLEAR_MS` for a wait, `RING_SETTLE_MS` for a failed turn), cancelled at settle; the
close's `after(0)` is a second, cancelled the same way. No log line. Header comment: what it counts, why the clear is
decided at the end of the task, and that ids never leave the maps.

- [ ] **Step 4: Run it to see it pass**, then `npx tsx scripts/gen-core-specs.ts` in `cli/`: no change to
  `src/architecture.coreSpecs.txt`.

- [ ] **Step 5: Add the clause to `cli/AGENTS.md`'s devices row**: "each wait and failed turn that rang, in memory
  until its day counts settle, at most 64 of each, a wait 5 s and a failed turn 30 s at most (`cable/ringCounts.ts`)".

- [ ] **Step 6: Commit** the three files, with the trailer.

### Task 3: The review block

**Effort:** medium. **Depends on:** Task 1. **Shares files with:** none.

**Files:**
- Modify: `backend/src/analytics/dailyDialReview.ts`
- Test: `backend/src/analytics/dailyDialReview.test.ts`

**Interfaces:**
- Consumes: the Task 1 lists. `NAMES` already takes every `DIAL_USAGE_METRICS` name, so the read
  (`readDialRows`) needs no change.
- Produces: a section `Rings and passing states (computer-days that rang; rings)`, right after "Value from the dial".
  Every row's computers are `computerDays('dial_ring_installation_days')`, its events the name's sum, so the existing
  `line` hides an all-zero row and the "<5" rule applies. Rows, in this order, with
  `RING_SOURCE_LABELS = { harness: 'a Harness pane', hook: "an outside agent's hook", herdr_core: "Herdr Core's list",
  listing: "another app's list", remote: 'another computer or the cloud' }` (`satisfies Record<DialRingFailedSource,
  string>`) and `RING_KIND_LABELS = { quota: 'a usage limit', capacity: 'model at capacity', other: 'any other failure' }`:
  - each wait source `s`: `Waits rang, from ${label}`, then `Waits from ${label}, cleared on their own within 5 s`
  - each failed source `s`: `Failed turns rang, from ${label}`, then `Failed turns from ${label}, cleared on their own
    within 5 s`
  - each kind `k`: `Failed turns: ${kindLabel}`
- One limit line: `'Rings and passing states: each wait and failed turn counts once it settles, up to 30 s after it
  rang, on that day. Cleared within 5 s means its state ended with nothing of the person between: no answer, tap, voice
  or Reply from the dial, no prompt of theirs, no window over it, the person not with the agent. A permission prompt
  answered in the agent\'s own terminal cannot be told and reads as cleared. A failed turn told twice is one ring.'`

- [ ] **Step 1: Write the failing tests** (the file's `row`/`rowOf` helpers):
  - `row(1, 'dial_ring_installation_days', 6)`, `dial_ring_wait_hook` 10, `dial_ring_wait_hook_cleared_5s` 4,
    `dial_ring_failed_harness` 3, `dial_ring_failed_kind_capacity` 2: the section's row names are exactly
    `["Waits rang, from an outside agent's hook", "Waits from an outside agent's hook, cleared on their own within 5 s",
    'Failed turns rang, from a Harness pane', 'Failed turns: model at capacity']`, each `computers.day` 6, events 10, 4,
    3, 2
  - four computers every day for 28 days: every cell `'<5'`
  - `staff:` and `testing:` rows land in `team` alone
  - `limits` contains the line above
  - `DIAL_REVIEW_METRICS` contains the twenty names, each with `staff:` and `testing:`
- [ ] **Step 2: Run to see them fail:** `cd backend && npx vitest run src/analytics/dailyDialReview.test.ts`
- [ ] **Step 3: Add the labels, the section and the limit line**
- [ ] **Step 4: Run the file again: all pass,** "never crosses engine, host or margin" included.
- [ ] **Step 5: Commit**, with the trailer.

### Task 4: Waits, turn starts, the person's acts, leaving and stop in the devices

**Effort:** high. **Depends on:** Task 2. **Shares files with:** Task 5 (`services/devices.ts`,
`services/devices.spec.ts`): never at the same time.

**Files:**
- Modify: `cli/src/services/devices.ts`
- Test: `cli/src/services/devices.spec.ts`

**Interfaces:**
- Consumes: Task 2's `createRingCounts`, `RingCounts`, `ringRemote`.
- Produces for Task 5: `ringCounts` and `const rung = (run: (rings: RingCounts) => void): void =>
  part.call('dialUsage', () => run(ringCounts))`, made right after `dialUsage`, with `now: monotonic` and
  `after: timerIn('dialUsage')`.

Wiring, each a `rung(...)` line where the decision already is (`services/devices.ts`):
- **Hook waits** (`showWaits`), keyed `outside:<agentId>`: in the ask loop, `waitRang(key, agentId, 'hook',
  outsidePresent(entry))` when the ask is not quiet, `cable.isConnected`, and it is not a re-ask of a loud question closed in this same call (a
  changed line; the spec's "same ring"). In the close loop: an agent still in `want` is a re-ask, nothing; one gone
  because `covered`: `acted(agentId)` then `waitClosed(key)`; any other: `waitClosed(key)`.
- **Pane questions** (`toCable`): before `questionAsked`, `fresh = !questionWaits.get(agentId)?.has(requestId)`; when
  fresh and connected, `waitRang(questionWait(agentId, requestId), agentId, ringRemote(agentId) ? 'remote' : 'harness',
  alreadyOnScreen(agentId))`. The close frame: `waitClosed(questionWait(...))`. `questionsEnded(agentId, 'answered')`:
  `waitClosed` for each key (`'gone'` is the agent's leaving, below).
- **Remote questions** (`fleet.onEvent`): `question`, when connected: `waitRang(questionWait(...), agentId, 'remote',
  alreadyOnScreen(agentId))`; `questionClosed`: `waitClosed(...)`.
- **Turn starts**: `toCable` `turn_started`, only when `over` is false (the failed turn's own start, Review Focus 4),
  before `questionsEnded`: `turnStarted(agentId, alreadyOnScreen(agentId))` (Question 1). `port.observed` `turn-start`:
  `turnStarted(hooked, source === 'person' || source === 'dial' || source === 'clarify')`. `outsideTurn`, beside the
  existing non-observed `usage.turnStarted`: `turnStarted(agent.id, false)`. The fleet's first `processing`:
  `turnStarted(agentId, alreadyOnScreen(agentId))`, as a Harness agent's here.
- **Acts**: `answered`, `tapped` (`acted(agentId)`); `voiceEnded` when `outcome` is `sent` or `draft_sent`; `paneSend`
  and the wiring's `sendTurn`; ReplySends' `send` dep (Reply and Clarify); `port.routeSend` (⌘K).
- **Leaving**: `outsideTurn`'s loop over ids no longer listed, and `agent_deleted` in `toCable`: `left(id)`.
- **Stop**: in `port.stop`, `rung((rings) => rings.stop())` right after `count((usage) => usage.stop())`, so before
  `usageFile.close()`.

- [ ] **Step 1: Write the failing tests** in a new `describe('rings and passing states
  (docs/plans/2026-12-16-passing-states-capacity-design.md)')` nested in "the dial's usage counts, in dial-usage.json",
  after "the waits on the person and the interrupt" (its `start`, `attach`, `hook`, `counted`, `question`, `closed`,
  `asked` helpers; a window tab const as the Needs you rows block's `TAB`). Each reads `counted(port)` filtered to
  `dial_ring_`; `F` is `dial_ring_installation_days: 1`:
  - a hook wait (`hook('turn-start')`, `asked()`), ended at 2 s by `hook('turn-start', { relayed: true })`:
    `{ dial_ring_wait_hook: 1, dial_ring_wait_hook_cleared_5s: 1, F }`
  - the same ended at 6 s: `{ dial_ring_wait_hook: 1, F }`
  - `it.each`, each `{ dial_ring_wait_hook: 1, F }`: a tap on its agent at 1 s; `hook('turn-start')` (the person's
    prompt, same event, Review Focus 1) at 2 s; `port.swarms(TAB)` at 1 s
  - its line changed at 1 s (`asked({ summary: 'npm run build' })`), ended at 2 s on its own: counted once, cleared
  - a quiet one (asked in Clarify's turn, as the Clarify blocks do it), and one with `seen.cable.connected = false`: `{}`
  - a Harness pane question (`port.card(question('q1'))`), closed at 2 s: `{ dial_ring_wait_harness: 1,
    dial_ring_wait_harness_cleared_5s: 1, F }`; told twice, closed at 2 s: the same (Review Focus 2); answered on the
    dial (`host().answer(...)`) before its close: no `_cleared_5s`; asked with `port.desk(['h1'], true)`: no
    `_cleared_5s`
  - a remote question (`seen.fleet!.events!({ machineId: 'mac-mini', kind: 'question', ... })`), closed at 2 s by
    `questionClosed`: `{ dial_ring_wait_remote: 1, dial_ring_wait_remote_cleared_5s: 1, F }`
  - a hook wait open as the devices stop: `{ dial_ring_wait_hook: 1, F }`, once (Review Focus 5)
- [ ] **Step 2: Run to see them fail:**
  `cd cli && npx vitest run src/services/devices.spec.ts -t "rings and passing states"`
- [ ] **Step 3: Make `ringCounts` and `rung`, and add the wiring above**
- [ ] **Step 4: Run the new block, then the whole `src/services/devices.spec.ts`:** all pass; no existing assertion
  changes (counting changes nothing told).
- [ ] **Step 5: Commit**, with the trailer.

### Task 5: Failed turns in the devices

**Effort:** xhigh (order across the error card, the quota row, queued and async summaries, and starts told after
failures). **Depends on:** Task 4 (`rung`, the turn starts, acts and leaving; same files). **Shares files with:** Task 4.

**Files:**
- Modify: `cli/src/services/devices.ts`
- Test: `cli/src/services/devices.spec.ts`

**Interfaces:**
- Consumes: Task 2's `failedKindOf`, `ringRemote`, `OutsideRing`; Task 4's `rung`.
- Produces: `DialEvent` (top of `devices.ts`) gains `from?: OutsideRing`, set on outside error cards only.

Wiring (`services/devices.ts`):
- **The outside card's source**, in `outsideTurn`: the error card is told as `{ ...card, kind: 'error', from: { source:
  entry.source === observed ? 'hook' : entry.source === hcSource ? 'herdr_core' : 'listing', present:
  outsidePresent(entry) } }`. The entry is at hand, so the ring merges no registry.
- **`failedRing(event: DialEvent): void`**, a helper beside `announced`: nothing without a dial; with `event.quota`
  set, `failedKind(event.agentId, 'quota')` alone (that ring is the quota row's, counted by `quotaStopped`, so a quiet
  row rings nothing); else `failedRang(event.agentId, ringRemote(event.agentId, event.machineId) ? 'remote' :
  event.from?.source ?? 'harness', failedKindOf(event.text, Date.now()), event.from?.present ??
  alreadyOnScreen(event.agentId))`.
- **The error branch** of `dispatch`: `failedRing(event)` right after `tally('alert', 'rule:failed', ...)`.
- **A failed summary**: in both places that call `announced(agentId, tier)` (the upstream tier and `tierOf`'s), also
  `if (event.failed === true && tier !== 'silent') failedRing(event)`.
- **`quotaStopped`**, after `said`: `'rang'` gives `failedRang(agentId, host === 'harness' ? 'harness' : 'hook',
  'quota', <its row entry> ? outsidePresent(entry) : alreadyOnScreen(agentId))`, the person with it as at the error's
  ring; `'quiet'` gives `failedKind(agentId, 'quota')`; `'same'`
  nothing. The source is where the agent runs, so the order of the plugin's report and the core's card cannot change it
  (Question 4).
- **Its state left `error`**, in `outsideTurn` before `told.set`: `was?.state === 'error' && agent.state !== 'error' &&
  !busy(entry)` gives `errorLeft(agent.id)`. A busy one is a turn start: Task 4's lines (the observed source's from
  `port.observed`, which knows who prompted).

- [ ] **Step 1: Write the failing tests**, in Task 4's describe unless said; `F` as before:
  - a Harness agent's error card (`port.card` of a `commander_event` `error`, as the quota block's `failed(text)` with
    a plain text): `{ dial_ring_failed_harness: 1, dial_ring_failed_kind_other: 1, F }` at 30 s
  - the capacity fixture text: kind `capacity`
  - a Codex pane's quota text (the quota block's `codexPane()` and a `QUOTA_CASES` codex stop) with a dial that says
    `needs`: `{ dial_ring_failed_harness: 1, dial_ring_failed_kind_quota: 1, F }` (Review Focus 3)
  - the error then a `turn_started` card at 3 s: with `_cleared_5s`; at 6 s, or at 3 s with `port.desk(['h1'], true)`:
    without
  - an error told before its own start (the quota block's start-after-failure order, `behindEnd`), then that start at
    1 s: no `_cleared_5s` (Review Focus 4)
  - `hook('turn-error')`: `{ dial_ring_failed_hook: 1, dial_ring_failed_kind_other: 1, F }`; then the plugin's quota
    report (`quota({ engine: 'claude', sessionId: 'sess-1', kind: 'weekly' })`) at 10 s: one ring, kind `quota`; the
    same with the notify limits making the row quiet: one ring, kind `quota`
  - `hook('turn-error')`, then `hook('turn-start', { relayed: true })` at 3 s: cleared; `hook('turn-start')`: not
  - a remote error (`seen.fleet!.events!({ machineId: 'mac-mini', kind: 'error', agentId: 'far', text: 'x', recap: '' })`):
    `dial_ring_failed_remote`; a remote failed summary with `tier: 'alert'`: the same; with `tier: 'silent'`: `{}`
  - an outside error while a window holds the tab (`tell` drops it): `{}`; with `seen.cable.connected = false`: `{}`
  - in "Herdr's agents, through Herdr Core": `changed({ status: 'error' })`, `changed({ status: 'idle' })` 2 s later:
    `{ dial_ring_failed_herdr_core: 1, dial_ring_failed_herdr_core_cleared_5s: 1, dial_ring_failed_kind_other: 1, F }`
  - in "opencode's sessions, over its local server": a session's turn ending in error:
    `{ dial_ring_failed_listing: 1, dial_ring_failed_kind_other: 1, F }`
  The last two read `dial-usage.json` after `port.stop()`, as the usage block's `counted` does.
- [ ] **Step 2: Run to see them fail:** `npx vitest run src/services/devices.spec.ts -t "ring"` in `cli/`
- [ ] **Step 3: Add `from`, `failedRing` and the wiring above**
- [ ] **Step 4: Run the whole `src/services/devices.spec.ts`, then `npm run typecheck` in `cli/`:** all pass, no
  existing assertion changed.
- [ ] **Step 5: Commit**, with the trailer.

**Longest chain:** Task 1, Task 2, Task 4, Task 5. Task 3 runs any time after Task 1.

---

## Part 2: the outside Codex failed turn (Tasks 6-10)

**Goal:** an outside Codex turn that ends on an error (capacity, a usage limit, any other) rings as a failed turn under
Needs you, a usage limit as a quota stop, counted under the new source `rollout`. No text in any count or log.

**Architecture:** the 3 s check (`checkOnce`) ends an outside Codex turn when its owner reads idle. It now makes one read
more there: `readCodexFailure` (`cable/hosts/lastAnswer.ts`). That reader uses #5545's walk, factored out of
`readTurnOpen`, and gives the error Codex wrote on the rollout's newest task boundary.
- The observed source makes that agent `error` and keeps the text in memory (`failureOf`).
- The devices tell it as the outside error card's words, from source `rollout`; a quota stop goes through
  `quotaStopped`.
- Two names join the contract; the review's rows follow the list.

Spec: "Part 2", with its "After #5545" note. Branch `fix/5547-codex-failed-turn` from `main` at `069ce953cc`.

### Terms Part 2's tasks share

- **Failure**: the `error.message` of a `task_complete` that is the rollout's newest task boundary (`codexTaskBoundary`
  not null), trimmed and not empty (`codexTaskError`). A newer `task_started` or a `turn_aborted` means no failure.
- **Kept**: the failure as the observed source holds it. It is whole when at most `QUOTA_TEXT_MAX` (400) characters
  long. A longer one is its first 400 characters, then `…`. With the mark it stays past the bound, so `quotaStop` and
  `failedKindOf` read it as the whole would read: neither a quota stop nor capacity.
- **CAPACITY**, **USAGE**: the `QUOTA_CASES` texts of the rows 'Codex selected model at capacity' and 'Codex no time'
  (the first, with no clock in it); USAGE's dial line is 'Usage limit reached'.

### Review Focus (Part 2)

1. **A turn-start heard while the failure is read** (the read may take up to 1 s). Expected: the new turn stays
   working, no error is set, and the old failure is not kept. Pinned in Task 8.
2. **A Stop for the failed turn after its error** (no turn-start since). Expected: still error, no done told. Pinned in
   Task 8.
3. **Codex quit at its prompt after a failed turn, its shell alive.** Expected: no Stopped row (#5545); the failed turn
   rang once. Pinned in Task 8 (unit) and Task 10 (end to end).
4. **A failure over 400 characters that starts with the usage-limit or capacity sentence.** Expected: kept cut and
   marked, read as neither, as the whole would be. Pinned in Task 8.
5. **A failure that carries a key.** Expected: masked before any dial gets it, as a pane's error card is. Pinned in
   Task 9.

Accepted limits (spec, After #5545):
- A Codex that exits before the 3 s check reads its failure rings nothing, as today.
- Should Codex one day run its Stop before it writes a failed `task_complete`, that Stop would tell the turn done.
  Codex 0.175 runs none.

### Task 6: The `rollout` source in the contract, the review and the measures doc

**Effort:** medium. **Depends on:** none. **Shares files with:** none.

**Files:**
- Modify: `cli/src/lib/dialUsageContract.ts`, `backend/src/types/dialUsage.ts` (the same bytes)
- Modify: `backend/src/analytics/dailyDialReview.ts`
- Modify: `docs/product-measurement.md` (the row "Do passing states ring?")
- Test: `cli/src/lib/dialUsageContract.spec.ts`, `backend/src/routes/productUsage.test.ts`,
  `backend/src/analytics/dailyDialReview.test.ts`

**Interfaces:**
- Produces: `DIAL_RING_FAILED_SOURCES = ['harness', 'hook', 'herdr_core', 'listing', 'remote', 'rollout']`, so
  `DialRingFailedSource` takes `'rollout'` (Task 9) and `DIAL_DEVICE_METRICS` gains `dial_ring_failed_rollout` and
  `dial_ring_failed_rollout_cleared_5s` after `dial_ring_failed_remote_cleared_5s`. Nothing is renamed. The block's
  comment names Part 2.
- `RING_SOURCE_LABELS` gains `rollout: "an outside Codex's rollout"`. It is needed: the map `satisfies
  Record<DialRingFailedSource, string>`, so the backend does not typecheck without it. The rows and the limit line
  are otherwise unchanged.

- [ ] **Step 1: Write the failing tests**, the names written out from the spec, not from the lists:
  - `dialUsageContract.spec.ts`: 'names the rings and passing states: twenty names, one computer flag' becomes
    '... twenty-two names, one computer flag'. Its written-out failed sources gain `'rollout'`, and the count becomes
    `toHaveLength(22)`.
  - `productUsage.test.ts` 'takes the rings and passing states': the same 22 names, `toHaveLength(22)`.
  - `dailyDialReview.test.ts`: 'reads the twenty ring names, the team's too' becomes 'reads the twenty-two ...', with
    `rollout`.
  - `dailyDialReview.test.ts`, a new `it('shows the failed turns an outside Codex\'s rollout told')`:
    - rows `dial_ring_installation_days` 6, `dial_ring_failed_rollout` 3, `dial_ring_failed_rollout_cleared_5s` 1;
    - the section's row names are exactly `["Failed turns rang, from an outside Codex's rollout", "Failed turns from an
      outside Codex's rollout, cleared on their own within 5 s"]`;
    - `[computers, events]` are `[[all(6), all(3)], [all(6), all(1)]]`.
- [ ] **Step 2: Run them to see them fail:**
  - `cd cli && npx vitest run src/lib/dialUsageContract.spec.ts`: no `rollout` name.
  - `cd backend && npx vitest run src/routes/productUsage.test.ts src/analytics/dailyDialReview.test.ts`: 400 (two
    unknown names), and no such row.
- [ ] **Step 3: Change the lists, the label and the doc:**
  - Append `'rollout'` in the CLI copy, then `cp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts`.
  - Add the label.
  - In the doc row: `rollout` joins the failed sources' `<…>` list, with "`rollout` an outside Codex's turn whose error
    its rollout told (Codex runs no hook for such a turn)", and "`rollout` from the CLI that brings #5547 Part 2; the
    backend takes the names first".
- [ ] **Step 4: Run them again, with the byte check, the 8 KiB test and both typechecks:** the tests of Step 2 plus
  `backend/src/types/dialUsage.test.ts`; `npm run typecheck` in `cli/` and in `backend/`. All pass.
- [ ] **Step 5: Commit** the seven files, with the trailer.

### Task 7: One read of a rollout's failure (`readCodexFailure`)

**Effort:** medium. **Depends on:** none. **Shares files with:** none.

**Files:**
- Modify: `cli/src/cable/hosts/lastAnswer.ts`
- Test: `cli/src/cable/hosts/lastAnswer.spec.ts`

**Interfaces:**
- Consumes: `codexTaskBoundary` and `codexTaskError` (`engines/codex/normalizer.ts`), unchanged.
- Produces:
  - `readCodexFailure(path: string, opts: LastAnswerOptions): Promise<string | null | TurnUnread>`.
    - It gives the failure of the rollout's newest task boundary.
    - It gives `null` when that boundary has none (a clean `task_complete`, a `turn_aborted`, a `task_started`) or when
      no boundary lies within `opts.maxBytes`.
    - On any doubt it gives a `TurnUnread`, as `readTurnOpen` does.
    - It reads only inside `opts.roots`, within `opts.deadlineMs` (`judged`).
  - The walk, factored out of `readTurnOpen` once and used by both readers: `newestMark<T>(real: string, opts:
    LastAnswerOptions, late: () => boolean, mark: (line: string) => T | null): Promise<T | null | 'unread'>`. It is the
    newest record's word, read back one record at a time; `null` when there is none within the bound; `'unread'` for a
    file that shrank under the walk. `readTurnOpen` keeps its behavior exactly.

- [ ] **Step 1: Write the failing spec**, a `describe('readCodexFailure')` beside `readTurnOpen`'s, on temp rollouts in
  `root`. Records are built as `{ type: 'event_msg', payload: { type, ...extra } }` lines. A failed end is `task_complete`
  with `last_agent_message: null, error: { message, codex_error_info }`, as the probe saw it:
  - `it.each` CAPACITY (`server_overloaded`) and USAGE (`usage_limit_exceeded`): `task_started`, then the failed end, then
    a `token_count` record gives exactly the message.
  - 'a clean end, an abort, and a new turn's start after a failure: null' (three files).
  - 'an earlier turn's failure under a clean end: null' (the newest boundary is the word).
  - 'a failure past the bound: null' (`maxBytes` smaller than what follows it).
  - 'outside the roots, past the deadline, a missing file: outside, late, unread' (as `readTurnOpen`'s three).
- [ ] **Step 2: Run it to see it fail:** `cd cli && npx vitest run src/cable/hosts/lastAnswer.spec.ts -t readCodexFailure`
  (not exported).
- [ ] **Step 3: Factor `newestMark` out of `readTurnOpen`, and write `readCodexFailure` on it.** Its mark is
  `(line) => codexTaskBoundary(line) === null ? null : codexTaskError(line) ?? ''`; then `''` gives `null`. Header
  comment: why a second reader (the owner's busy read gives a yes or no alone).
- [ ] **Step 4: Run the whole `src/cable/hosts/lastAnswer.spec.ts`:** all pass, `readTurnOpen`'s unchanged.
- [ ] **Step 5: Commit** the two files, with the trailer.

### Task 8: The observed source ends a failed outside Codex turn as `error`

**Effort:** high (async order: the reads, a turn start between them, a Stop after). **Depends on:** none (its read is a
dep, faked in its spec). **Shares files with:** none.

**Files:**
- Modify: `cli/src/cable/hosts/observed.ts`
- Modify: `cli/AGENTS.md` (the devices row: one clause)
- Test: `cli/src/cable/hosts/observed.spec.ts`

**Interfaces:**
- Consumes: `QUOTA_TEXT_MAX` (`cable/quotaStop.ts`), `TurnUnread` (`./lastAnswer.js`).
- Produces:
  - `ObservedDeps.turnFailure?(path: string): Promise<string | null | TurnUnread>`: Codex's failure on its rollout's
    newest task end (`lastAnswer.ts` `readCodexFailure`), read once as its owner reads a turn over. When it is absent, no
    failure is read.
  - `ObservedSource.failureOf(agentId: string): string | undefined`: the kept failure while that agent is listed `error`
    by it; `undefined` otherwise.
  - `Entry.failure?: string`.

Behavior:
- **In `checkOnce`'s loop over `turns`:**
  - Note `begun = e.begun` before the owner's read.
  - Once `busy` says over, a Codex entry with a `transcriptPath` reads `turnFailure` (`.catch` gives `'unread'`).
  - A `TurnUnread` logs `[observed] turn failure · not read · <why>` and goes on as today.
  - After the reads: `if (!ownerEnds(e) || this.entries.get(e.agent.id) !== e || e.begun !== begun) continue`. This is
    Review Focus 1, and it covers today's idle and done too.
  - A failure: `e.failure` = kept, `e.turnUnderWay = undefined`, `setState(e, 'error', now)`, `lastActivityAt = now`,
    emit. No answer is read; `unseenDone` is untouched, as at `turn-error`.
  - No failure: as today.
- **In `ingest`:**
  - `turn-start` and `session-end` drop `failure`.
  - `turn-stop` while `failure` is kept changes nothing: a `break` before its lines, with a comment saying why (Codex
    runs no Stop for a turn that fails; one for it is no second end).
- **The text** is never logged, counted or put on `HostAgent`.

- [ ] **Step 1: Write the failing tests**
  - A new `describe('ObservedSource and an outside Codex turn that failed (#5547 Part 2)')` after 'ObservedSource codex
    and open sessions', on fake timers as #5545's describe is.
    - It uses `setup({ turnFailure })`, with `turnFailure = vi.fn(async (_path: string) => failures.get(_path) ?? null)`
      over a `failures` map.
    - The helper `ending()` sets up Codex session `c1` with transcript `/c/r.jsonl`: open in a terminal, owner pid 100, a
      `turn-start`, then `clock.t += 3_000` and `working.set('c1', false)`.
  - `it.each([['capacity', CAPACITY], ['a usage limit', USAGE]])` 'a Codex turn whose owner reads idle and whose
    rollout ends on %s is error, its failure kept, no answer read':
    - after `checkWorking()`, `list()[0]` matches `{ state: 'error', unseenDone: false }`;
    - `failureOf(id)` is the text, `turnFailure.mock.calls` is `[['/c/r.jsonl']]`, and the `lastAnswer` dep was not
      called;
    - a second `checkWorking()` reads nothing more.
  - 'a clean end is done with its answer as today, and idle once its session sent a Stop' (`null`).
  - 'a read that cannot tell ends it as today and says why in fixed words': `'late'` gives `done`; `logs` contains
    `'[observed] turn failure · not read · late'`, and no log line holds `/c/r.jsonl`.
  - 'Claude Code's turn is not read for a failure': `turnFailure` not called, `idle` as today.
  - 'a Stop for the failed turn changes nothing': after `ingest(turn-stop)`, 2 s on (past the Stop's 1.5 s grace) and a
    `checkWorking()`, it is still `error` with its failure kept and no `lastAnswer`.
  - 'its failure goes at its next turn start, and at its session's end'.
  - 'a failure past 400 characters is kept as its first 400 and …':
    - for `CAPACITY + ' ' + 'x'.repeat(500)`: `failureOf` has length 401 and ends with `…`, and `failedKindOf(kept,
      clock.t)` (`cable/ringCounts.ts`) is `'other'`;
    - for `USAGE + ' ' + 'x'.repeat(500)`: `quotaStop(kept, clock.t)` is `null`.
  - 'a turn started while its failure is read stays working, with none kept': the read is held, `ingest(turn-start)`
    comes, and then it answers CAPACITY.
  - In 'ObservedSource and a turn without end (#5545)': 'a Codex whose rollout told its turn failed, then gone with
    its place alive: no stop told, its transcript not read again (#5547)':
    - `midTurn({ engine: 'codex', deps: { turnFailure } })`, with `open`, `owners` and `working` set as above;
    - `checkWorking()` makes it `error`;
    - after `killed(s)`, `silent(s)` holds and `s.turnOpen` was not called.
- [ ] **Step 2: Run them to see them fail:** `cd cli && npx vitest run src/cable/hosts/observed.spec.ts -t "failed"`.
- [ ] **Step 3: Add the dep, `failure`, `failureOf`, the read, the `begun` check and the Stop guard**
- [ ] **Step 4: Run the whole `src/cable/hosts/observed.spec.ts`, then `npm run typecheck` in `cli/`:** all pass, no
  existing assertion changed.
- [ ] **Step 5: Add the clause to `cli/AGENTS.md`'s devices row**, after "the agents outside a pane (from their hooks,
  `cable/hosts/observed.ts`)": "with an outside Codex's failed turn's words from its rollout, one per agent, 401
  characters at most, in memory until its next turn start, its leaving or its session's end".
- [ ] **Step 6: Commit** the three files, with the trailer.

### Task 9: The devices tell it, from source `rollout`

**Effort:** high. **Depends on:** Task 6 (`'rollout'` in `DialRingFailedSource`), Task 7 (`readCodexFailure`), Task 8
(`turnFailure`, `failureOf`). **Shares files with:** none.

**Files:**
- Modify: `cli/src/services/devices.ts`, `cli/src/cable/ringCounts.ts` (one type)
- Test: `cli/src/services/devices.spec.ts`

**Interfaces:**
- Consumes: the above; `maskSecrets`, `quotaStop` (imported already).
- Produces: `OutsideRing.source` gains `'rollout'`. `quotaStopped(agentId, stop, engine, host, session, card, ring:
  DialRingFailedSource)` takes its ring's source from its caller.

Wiring (`services/devices.ts`):
- **`observedSource(...)`**, beside `turnOpen`: `turnFailure: (path) => readCodexFailure(path, { roots:
  answerRoots.codex(), maxBytes: TURN_OPEN_MAX_BYTES, deadlineMs: LAST_ANSWER_DEADLINE_MS })`, commented as `turnOpen`
  is.
- **`outsideTurn`'s error branch:**
  - `failure = entry.source === observed ? observed.failureOf(agent.id) : undefined`. With none, it is told as today.
  - With one: `text = maskSecrets(failure).text`, then `stop = quotaStop(text, Date.now())`.
  - With a stop: `quota = quotaStopped(agent.id, stop, 'codex', agent.host, \`codex:${agent.sessionId}\`, !heldOnTab(),
    'rollout')`. The card is told next, unless the tab holds the dials.
  - Told as `{ ...card, kind: 'error', text, ...(quota !== undefined && { quota }), from: { source: 'rollout', present:
    outsidePresent(entry) } }`.
- **`quotaStopped`**: `ring` in place of `host === 'harness' ? 'harness' : 'hook'`. `quotaReported` passes
  `caller.host === 'harness' ? 'harness' : 'hook'`; `codexQuota` passes `'harness'`.

- [ ] **Step 1: Write the failing tests**
  - The spec's `lastAnswer.js` mock gains `readCodexFailure: readers.failure`, with `readers.failures` (path to text)
    cleared where the other readers are. The failure reader is `vi.fn(async (path: string) => readers.failures.get(path)
    ?? null)`.
  - In 'failed turns', the helper `codexFails(failure, over = {})`:
    - session `cx-1`, rollout `R = '/codex/sessions/r-cx-1.jsonl'`;
    - `hook('session-start', { engine: 'codex', sessionId: 'cx-1', transcriptPath: R })`, attach, then `turn-start`
      likewise;
    - `readers.known`, `owners` (`{ engine: 'codex', pid: 4242 }`) and `working` (`false`) for `cx-1`;
    - `readers.failures.set(R, failure)`, then `advanceTimersByTimeAsync(3_000)`.

    `CX = observedAgentId('codex', 'cx-1')`.
  - 'an outside Codex turn its rollout says failed on capacity is a failed turn in Codex's words, of kind capacity,
    from its rollout':
    - `calls('turnError')` is `[[CX, CAPACITY]]`;
    - `rings(port)` is `{ dial_ring_failed_rollout: 1, dial_ring_failed_kind_capacity: 1, ...F }`;
    - no log line holds `'Selected model'`.
  - 'on its usage limit, a dial that says needs attached: its quota row and one ring of kind quota, from its rollout'
    (`needs = true`):
    - `logs` contains `'[device] quota · codex · usage · rang'`;
    - `calls('turnError')` is `[[CX, USAGE, 'Usage limit reached']]`;
    - `rings(port)` is `{ dial_ring_failed_rollout: 1, dial_ring_failed_kind_quota: 1, ...F }`.
  - 'another failure is told in its words, of kind other' (`'stream disconnected before completion'`).
  - 'a key in its failure reaches no dial' (Review Focus 5): ``key sk-${'F4keKey0'.repeat(4)} here`` is told as `'key
    [secret] here'`.
  - 'its next turn, started by nothing of the person's at 3 s, cleared it': a relayed `turn-start` of `cx-1` at 3 s
    gives `{ dial_ring_failed_rollout: 1, dial_ring_failed_rollout_cleared_5s: 1, dial_ring_failed_kind_capacity: 1,
    ...F }`.
- [ ] **Step 2: Run them to see them fail:** `cd cli && npx vitest run src/services/devices.spec.ts -t "rollout"`.
- [ ] **Step 3: Add the wiring above**
- [ ] **Step 4: Run the whole `src/services/devices.spec.ts` and `src/cable/ringCounts.spec.ts`, then `npm run
  typecheck` and `npx tsx scripts/gen-core-specs.ts` in `cli/`:** all pass, no existing assertion changed, the core
  spec list unchanged.
- [ ] **Step 5: Commit** the three files, with the trailer.

### Task 10: End to end: an outside Codex turn that fails, beside a stop mid-turn

**Effort:** high. **Depends on:** Task 9. **Shares files with:** none.

**Files:**
- Modify: `cli/e2e/harness/fakeEngine.mjs` (`!fail` takes `capacity` or `usage`)
- Test: `cli/e2e/dialStopped.e2e.ts` (one case, one line in its header)

The fake engine can write such a rollout: `!fail` already writes `task_complete` with `error` and runs no Stop. With
`directive[2]`:
- `capacity` writes CAPACITY with `codex_error_info: 'server_overloaded'`;
- `usage` writes USAGE with `'usage_limit_exceeded'`;
- anything else writes today's `'stream disconnected before completion'`.

The texts are written out with a comment naming their `QUOTA_CASES` rows. `hookStatus.e2e.ts`'s plain `!fail` is
unchanged.

- [ ] **Step 1: Write the case, and the fake's two texts it types.** In `describe('a turn whose engine died with no
  end')`: `it('codex outside: a turn that fails on capacity and one on its usage limit each ring once as a failed turn,
  from its rollout; quit at its prompt then, neither rings a stop; a control SIGKILLed mid-turn rings once')`. Steps,
  with the file's helpers (`fresh`, `inTab`, `keys`, `ran`, `ctrlCTwice`, `ended`, `looked`, `underWay`, `stoppedRow`,
  `stoppedIds`, `countedAs`, `logHolds`):
  1. Three Codex tabs: `fail-capacity`, `fail-usage` and `control-codex`.
  2. `keys(capacity, '!fail capacity\r')`. The needs dial and the older one each get a `turn.error` `{ agentId:
     capacity.id, message: CAPACITY }`.
  3. `keys(usage, '!fail usage\r')`.
     - The needs dial gets a `needs` frame with a row whose `id` matches `QUOTA_ROW_ID`, of `agentId: usage.id`, with
       `text: 'Usage limit reached'` and a `ring`.
     - The older dial gets a `turn.error` `{ agentId: usage.id, message: 'Usage limit reached' }`.
  4. Neither ran a Stop hook.
  5. Each is quit at its prompt (Ctrl-C twice) and ended; then a `looked`.
  6. The control is made `underWay`, its native Codex SIGKILLed as the outside case does it, and `looked`. Its
     `stoppedRow` comes, and `stoppedIds(dial)` is `[control.id]`.
  7. Counts:
     - `countedAs(d, 'dial_ring_failed_rollout', 2)`;
     - `countedAs(d, 'dial_ring_failed_kind_capacity')` and `countedAs(d, 'dial_ring_failed_kind_quota')`;
     - `countedAs(d, 'dial_stopped_codex_outside')`: the control's alone.
  8. Logs: `d.log()` contains neither `'Selected model'` nor `'hit your usage limit'`, and `logHolds(d, ...)` holds none
     of the three ids and sessions.
- [ ] **Step 2: Run it to see it fail** with Task 9's `turnFailure` line taken out of `observedSource(...)`. It fails
  at its step 2: no `turn.error` for the capacity agent.
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run --config vitest.e2e.config.ts e2e/dialStopped.e2e.ts -t "fails on
  capacity"`
- [ ] **Step 3: Put the line back** (`git diff cli/src/services/devices.ts` shows nothing), **and run the case, the
  whole file, and `e2e/hookStatus.e2e.ts -t "ends in an error"`:** all pass, on the Mac Studio. It uses fake engines
  and throwaway homes, and needs no window server: the tabs are a Python pty.
- [ ] **Step 4: Commit** the two files, with the trailer.

**Longest chain (Part 2):** Task 8, Task 9, Task 10, with Tasks 6 and 7 also before Task 9. Tasks 6, 7 and 8 run apart.

### Decided (Part 2's open points)

1. **Where the reader returns the error:** a second reader, `readCodexFailure`, on #5545's walk. `readTurnOpen` and the
   owner's busy read both give a yes or no alone.
2. **The cut:** the observed source keeps the trimmed text whole up to 400 characters, else 400 characters and `…`.
   The text is cut before it is kept, and the mark makes `quotaStop` and `failedKindOf` read it as they would read the
   whole.
3. **`rollout` versus `hook`:** `rollout` is only a failed turn its rollout told. A Codex turn that ends clean is no
   failed turn and counts nothing. An outside Codex's other failed turns keep their source.
4. **The Stop guard's key:** the kept failure. It is set only at the rollout's error and dropped at the next
   `turn-start`, which is the spec's "no `turn-start` since the error".
5. **The fake engine can write it** (`!fail`); the end-to-end check is Task 10.

## Verification

### Part 1 (Tasks 1-5, merged)

**Local gates** (`python3 scripts/local-checks.py --list cli/src/services/devices.ts cli/src/services/devices.spec.ts
cli/src/cable/ringCounts.ts cli/src/cable/ringCounts.spec.ts cli/src/lib/dialUsageContract.ts
cli/src/lib/dialUsageContract.spec.ts backend/src/types/dialUsage.ts backend/src/routes/productUsage.test.ts
backend/src/analytics/dailyDialReview.ts backend/src/analytics/dailyDialReview.test.ts`): `cli-core`, `npm run test:core`
in `cli/`, macOS, because `services/devices.spec.ts` and `lib/dialUsageContract.spec.ts` are in
`src/architecture.coreSpecs.txt`. Run `python3 scripts/local-checks.py --run` from a clean tree at the final commit, on
`cli/package.json`'s Node, and paste its receipt into the PR body. Before it: `npx tsx scripts/gen-core-specs.ts` in
`cli/` leaves the list unchanged.

**What PR CI runs and must be green:** the CLI unit suite (the new unit spec, the devices spec, the contract spec, the
gateway's `gateway/dialUsage.spec.ts` unchanged), `backend-desk` (report route, review, the contract's byte check) and
`backend-integration`, whose `backend/integration/dialUsageReview.test.ts` is the review read's plan test: with sixty
more names in its `$in`, both reads still `IXSCAN { dayUtc: 1, metric: 1 }` with `docsExamined` equal to `nreturned`.

**Measures (hot path, numbers before and after for the PR body):** a throwaway script in the scratchpad, not committed,
runs 100,000 rings through `createRingCounts` with a no-op sink and a manual `after` (a wait rung, closed and decided;
a failed turn rung and cleared by a start), median of 5 runs on Node 24 on the Mac Studio, and reports nanoseconds a
ring. Before is no work on the ring path; after is that number, with the bounds: one `Map` get or set a call, at most
64 records of each kind, one timer per open record and none at idle (the unit test asserts `vi.getTimerCount()` is 0).

**End to end:** none. No new transport, file, route or screen: the names ride the devices' file, the gateway and the
report route that `cli/e2e/dialUsage.e2e.ts` already covers for any name, and every ring decision is covered where it
lives, in `services/devices.spec.ts` with the fake cable and fleet. No check of what PR CI does not run applies beyond
`test:core`: no serial or PTY code, no Desktop, no plugin hooks.

**Platforms:** macOS, Linux and Windows run the same TypeScript in the devices service (on Windows inside the core's
process through `services/inline.ts`). No platform branch is added; `architecture.spec.ts` (PR CI) proves the core's
static closure did not grow.

**Release order:** the backend first, then the CLI (a report whose names are all new is refused whole by an older
backend, and the gateway drops that report).

### Part 2 (Tasks 6-10)

**Local gates.** `python3 scripts/local-checks.py --list` over Part 2's paths names `cli-core` alone. The paths are the
two contract copies, `dailyDialReview.ts`, `docs/product-measurement.md`, `cable/hosts/lastAnswer.ts`,
`cable/hosts/observed.ts`, `services/devices.ts`, `cable/ringCounts.ts`, `cli/AGENTS.md`, `e2e/harness/fakeEngine.mjs`
and `e2e/dialStopped.e2e.ts`.
- `npm run test:core` in `cli/`, on macOS: `services/devices.ts` is in its area, and the specs of `lastAnswer`,
  `observed`, `devices` and the contract are core specs.
- `python3 scripts/local-checks.py --run` from a clean tree at the final commit, its receipt in the PR body.
- `npx tsx scripts/gen-core-specs.ts` leaves the list unchanged.

**What PR CI runs and must be green:**
- The CLI unit suite.
- `backend-desk`: the route, the review, the byte check, the typecheck.
- `backend-integration`: `dialUsageReview.test.ts` with 22 × 3 names in its `$in`, still `IXSCAN { dayUtc: 1, metric: 1 }`
  with `docsExamined` equal to `nreturned`.
- `linux-e2e`:
  - the branch's own `dialStopped.e2e.ts`;
  - the files the plan adds for `services/devices.ts` and `cable/hosts/`: `deviceNotify`, `dialNeeds`, `dialUsage`,
    `deviceStopLook`, `hardwareWatch` and the dial app eval's six;
  - the canary, for the change under `cli/e2e/harness/`.

**End to end:**
1. **`cli/e2e/dialStopped.e2e.ts` on Linux (PR CI) and on the Mac Studio** (`HARNESS_TEST_WORKERS=4`, Task 10's
   command, then the whole file). Fake engines, throwaway homes, a fake backend, no account, no real Codex. Seen:
   - the capacity turn: one `turn.error` in Codex's words on both dials;
   - the usage limit: the needs dial's quota row that rings, and the older dial's `turn.error` "Usage limit reached";
   - no Stopped row for either once quit at its prompt, the control's one;
   - the `rollout` counts; no log line with Codex's words.
2. **The full CLI end-to-end suite, once, on the final head:** Actions → CLI end to end → Run workflow on the branch
   (`.github/workflows/cli-e2e.yml`). `checkOnce` ends every outside Claude Code and Codex turn its hooks do not, and
   the fake's `!fail` changed: flows that `hookStatus`, `deviceCodex` and `identityHoldVisible` test.
3. **Windows: no end-to-end check.** No harness runs a hooked outside agent there (`outsideAgent.ts` is a Python pty, as
   #5545's check 4 says). The reader goes through the same `judged` (roots, deadline, `platform`) as `readTurnOpen`, and
   the rest is the same TypeScript. Found, not done: as #5545's, a Windows outside-agent harness.

**Measures (idle daemon work, numbers before and after for the PR body):** a throwaway script in the scratchpad times
`readCodexFailure`, median of 5 runs, Node 24, Mac Studio. It reads a 4 MiB rollout whose failure is its last record,
and one whose newest boundary lies 4 MiB back (the bound). Before: no read. The bounds:
- one read per outside Codex turn its owner reads over, never per 3 s check;
- none while no such turn ends;
- 4 MiB and 1 s at most.

**Platforms:** macOS, Linux and Windows, the same TypeScript in the devices service. No platform branch is added.

**Release order:** the backend that takes `dial_ring_failed_rollout` and `_cleared_5s` first, then the CLI.

None of these needs the user, a real dial, a real account or production.

## Decided questions, Part 1 (the leader took each assumed answer, 2026-12-16)

1. **"A Harness agent's turn start within 120 s of the person's prompt to it."** The devices never hear the person's
   prompt to a Harness pane ("who started that turn only the core knows", `services/devices.ts`); the 120 s is
   `PRESENT_MS`, the presence rule's "its turn began lately". Assumed: a Harness agent's next turn start is the
   person's when its tile is on the window in front at that start (`alreadyOnScreen`), or when the dial or the window
   sent it words since the ring (an act); otherwise on its own.
2. **"An agent that leaves within 5 s is dropped, not cleared."** Counted as a ring with no clear, or not counted at
   all? Assumed: counted as a ring, never cleared: it did ring.
3. **The records' life.** Part 1 keeps a record "until its turn settles (30 s at most)"; Design 1 says each is "gone at
   its clear, at 5 s, or when its agent leaves". Assumed: a wait's record settles at its close or 5 s; a failed turn's
   lives up to 30 s so a late quota report still names its kind.
4. **A quiet quota row and the quota report's source.** The kind is `quota` when "a quota stop rang for that turn".
   Assumed: a quiet row after an error that rang still makes it `quota` (the kind names the cause, and the quiet row adds
   no ring); and the plugin's report for an agent in a Harness pane is `harness`, `hook` only outside a pane, so the
   order of the report and the core's card cannot change the source.
5. **The person's acts beyond the spec's list.** Assumed acted: the window's ⌘K (`routeSend`), Clarify on a card, and
   every route of dial words (`paneSend`, the wiring's `sendTurn`, ReplySends). Not acted: ✕ on a row, which ends no
   state, and the window's look at an agent (`seen`).
6. **A window that covers a hook wait and uncovers it** asks it again, and the dial rings again. Assumed: two rings, the
   first not cleared.
7. **The review block's name.** The spec's "(7 days)" sits beside day, 7- and 28-day columns on every row. Assumed:
   "Rings and passing states (computer-days that rang; rings)" with all three columns; the decision reads the 7-day one.
