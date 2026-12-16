# Presence never quiets a need (#5489) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Nothing that needs the person reads presence (a notice, a Needs you row, the Stop hook's second look); presence stays for an outside agent's ordinary turn end alone (`rule:present`), and the counts that only meant something with presence are retired on both sides.

**Architecture:** Two readers of presence go from `services/devices.ts`: `askedYes` (the Stop nudge) and `NeedsDeps.present` (the needs list's `takes` for wait, pane and quota rows). What then has no reader goes with them (`presentAtStop`, `lastBegan`, `noteEnded`, `presentIn`, `harnessPresent`). The kept rule keeps its condition tests, moved to the one reader left. Four names move to `DIAL_RETIRED_METRICS` in both byte-identical contract copies; the daily review drops their lines.

**Tech Stack:** TypeScript, vitest (CLI unit, `test:core`, e2e on the real daemon; backend unit and integration with `mongodb-memory-server-core`).

**Spec:** `docs/plans/2026-12-15-presence-never-quiets-a-need-design.md`. Base `e0a1b36c84`, branch `feat/5489-relayed-agent-messages`.

## Global Constraints

- Nothing in `cli/src/core/`; none of the files below is in `cli/src/architecture.coreFiles.txt` (checked).
- No hook code (`cli/hook/notify.mjs`), no firmware, no skill text, no eval. D is the builder's own review, not a task here.
- Each behaviour task: its failing tests in one commit, then the code in the next. A test-only or removal-only change with no behaviour change is one commit.
- No fixed sleeps: unit tests move fake timers; e2e waits on `until` / `dial.next`.
- A wrong match may only ring more, never less (PM). `rule:present` keeps a test for each condition it reads (Task 1).
- `backend/src/types/dialUsage.ts` stays byte-identical to `cli/src/lib/dialUsageContract.ts` (`backend/src/types/dialUsage.test.ts`): edit the CLI file, then `cp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts`.
- `cli/src/services/devices.ts` is under `test:core`'s 100% per-file coverage (no baseline entry).
- Overlap with #5479 (Builder07, `devices.ts` needs rows and dial path): touch only the lines this plan names. Whoever merges second rebases.
- Comments say why and name the decision: `(Ken, 2026-12-15, #5489)`.
- Deps: `npm ci` in `cli/` and `backend/` when `node_modules` is missing. Run each command from the worktree, `/Users/macken/harnesses/openharness-wt/5489-relayed`.
- Line numbers below are at the base commit; they move as tasks land.

## Review Focus

1. A `dial-usage.json` the previous CLI left today with `dial_stop_<e>_no_nudge_present` or `dial_notice_present(_roused)`: it loads without them, keeps the rest, and never sends them. Tests: Task 2 Step 1 (f), Task 4 Step 1 (b).
2. An older CLI's report naming a retired name, alone or beside kept names: accepted whole, no `health_cli_report_unknown_metric`. Tests: Task 2 Step 1 (h), Task 4 Step 1 (d).
3. The person chatting with an agent that asks every turn: one yes, then the once rule holds as when away (no second block before their next prompt). Test: Task 2 Step 1 (a), the once-rule case.
4. A present agent's question-ending stop where presence was the only no: the ask is now counted `dial_nudge_<e>`, and yeses plus no-nudge reasons still add up to the asks. Test: Task 2 Step 1 (b) (`stops()` checks the sum).
5. The kept rule at its edges: an outside agent's prompt exactly `PRESENT_MS` old at its turn's end is silent, 1 ms more rings; a relayed start, another app, another agent on the dial, an unknown or pending app all ring. Tests: Task 1.

## Decisions this plan makes (within "Left to the builder")

- **The presence probe moves to `rule:present` (Task 1).** `devices.spec.ts` "a notice rings with the person there" proves each case's presence through the nudge (`isWith`). Once the nudge reads none, those cases would test nothing, and `outsidePresent`'s conditions would lose their tests while `rule:present` still reads them, where a wrong match rings less. Task 1 swaps the probe to the outside agent's turn end, green before and after, so every condition stays tested.
- **Harness presence has no reader after Task 3,** so tests whose only subject is a Harness agent read as there or away go (listed per task).
- **Retired list order:** Task 2 appends the two stop names, Task 4 the two notice names.

## Tasks and order

| Task | What | Depends on | Shares files with |
|---|---|---|---|
| 1 | `rule:present`'s conditions probed at the outside turn end (tests only) | none | 2, 3 (`devices.spec.ts`) |
| 2 | The Stop nudge reads no presence; `no_nudge_present` retired | 1 | 1, 3 (`devices.ts`, `devices.spec.ts`); 4 (contract, review, `productUsage.test.ts`, `dialUsageFile.spec.ts`, `dialUsageContract.spec.ts`) |
| 3 | Needs rows read no presence; Harness presence goes | 2 | 1, 2 |
| 4 | `dial_notice_present(_roused)` retired; the review's Quiet lines go | 2 | 2 |
| 5 | Docs | none (words follow 2-4) | none |

Run order: 1 → 2 → (3 ∥ 4); 5 at any time.

---

### Task 1: `rule:present`'s conditions are probed at the outside turn end

Tests only, green on the base and after every later task. One commit.

**Files:** Modify `cli/src/services/devices.spec.ts`, describe "a notice rings with the person there" (L10457-10759).

**Interfaces:** Produces `endsQuiet` (local to that describe). Task 2 deletes `isWith`.

- [ ] **Step 1: Add the probe** beside `isWith` (L10476-10482; `isWith` stays for the two Harness tests until Task 2):

```ts
/** Whether the person is with an outside agent, read by the one rule left that reads it: its ordinary turn end ends
 *  silent under rule:present (Ken, 2026-12-15, #5489). Its turn ends here, before its notice, which would end it under
 *  rule:notice. */
const endsQuiet = async (port: DevicesPort, present: boolean, over: Partial<ObservedHookEvent> = {}, agentId = ID): Promise<void> => {
  readers.answer.mockResolvedValue('Built.')
  const told = calls('summary').length
  const quiet = logs.filter((line) => line.includes('rule:present')).length
  port.observed(hook('turn-stop', over))
  await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
  await eventually(() => expect(calls('summary').slice(told).map(([id, , , tier]) => [id, tier]))
    .toEqual([[agentId, present ? 'silent' : 'alert']]))
  expect(logs.filter((line) => line.includes('rule:present'))).toHaveLength(quiet + (present ? 1 : 0))
}
```

- [ ] **Step 2: Swap every OUTSIDE probe.** `isWith(listener, OUTSIDE, x)` becomes `await endsQuiet(port, x)` in: the "there" `it.each` (L10487), "a card rung with the person there is held…" (L10507), the "away" `it.each` (L10519), "64 other agents prompted since" (L10574), "its app still to be told…" (L10594, before `answer()`). Edge cases, as the probe's end comes `STOP_HOOK_GRACE_MS` after the setup:
  - "a prompt exactly 120 000 ms old" → advance `PRESENT_MS - STOP_HOOK_GRACE_MS`, named "a prompt 120 000 ms old at its turn's end";
  - "a prompt 120 001 ms old" → advance `PRESENT_MS - STOP_HOOK_GRACE_MS + 1`, named "a prompt 120 001 ms old at its turn's end";
  - "its time gone as it left": if a stop with no turn under way tells no summary, this case goes (any later turn of that session needs a start, and a relayed one deletes `prompted` itself, so no turn end can read it). Say so in the commit message. Any other case that cannot be probed: stop and report, do not drop it.
- [ ] **Step 3: The Pro swipe test** (L10672): replace its nudge lines (L10745-10747) with `await endsQuiet(port, true, <sess-t's hook fields>, swipedTo)` then `await endsQuiet(port, false, <sess-p's hook fields>, before)`; the fields are the ones `prompted(...)` used (`sessionId`, `callerPid`, `hostHints`, `transcriptPath`). Its comment: "Who the person is with still reads the swipe: the turn of the one swiped to ends silent under rule:present, the one before's rings." Title unchanged.
- [ ] **Step 4: Run; prove it bites.**
  Run: `cd cli && npx vitest run src/services/devices.spec.ts -t "a notice rings with the person there"`. Expected: PASS.
  Then, not committed: make `outsidePresent` return `false`; the same run must FAIL in every "there" case; revert.
- [ ] **Step 5: Commit** `test(devices): presence's conditions are read at an outside agent's turn end, rule:present's one reader (#5489)`.

---

### Task 2: The Stop nudge reads no presence; its `present` count is retired

**Files:**
- Modify: `cli/src/services/devices.ts`, `cli/src/lib/dialUsageContract.ts`, `backend/src/types/dialUsage.ts` (copy), `backend/src/analytics/dailyDialReview.ts`
- Test: `cli/src/services/devices.spec.ts`, `cli/src/lib/dialUsageContract.spec.ts`, `cli/src/cable/dialUsageFile.spec.ts`, `cli/e2e/deviceStopLook.e2e.ts`, `backend/src/analytics/dailyDialReview.test.ts`, `backend/src/routes/productUsage.test.ts`, `backend/integration/dialUsageReview.test.ts`

**Interfaces:** Produces `DIAL_NO_NUDGE_REASONS = ['no_dial', 'rang', 'clarify', 'cooldown']`; `DIAL_RETIRED_METRICS` = the base two + `'dial_stop_claude_no_nudge_present', 'dial_stop_codex_no_nudge_present'`. Task 3 relies on `presentAtStop`, `lastBegan`, `noteEnded` being gone.

- [ ] **Step 1: Write the failing tests** (and drop the tests of the old rule, same commit).

(a) `devices.spec.ts`, describe "a second look when a turn stops (Part 5)" (L11144). Add, with `codexThere` beside the describe's helpers:

```ts
// Presence never quiets a need (Ken, 2026-12-15, #5489): the person with it, a stop that asks gets its second look.
const THR = { engine: 'codex', sessionId: 'thr-1', callerPid: 4343, transcriptPath: '/t/thr-1.jsonl', hostHints: { ORCA_AGENT_SESSION_ID: 'orca-2' } }
const codexThere = (port: DevicesPort) => {
  host().front('orca')
  host().dialShows(DIAL, { name: 'api', app: 'Orca' }, observedAgentId('codex', 'thr-1'))
  port.observed(hook('turn-start', THR))
}
it.each<[string, string, string, (port: DevicesPort) => void | Promise<void>]>([
  ['an outside Claude Code agent: their prompt, Orca in front, the dial on it', 'claude', 'sess-1', (port) => there(port)],
  ['an outside Codex agent: their prompt, Orca in front, the dial on it', 'codex', 'thr-1', codexThere],
  ['a Harness agent whose turn began a moment ago, its tile on the window in front', 'claude', 's-h1', (port) => { processing(port); port.desk(['h1'], true) }],
  ['a Harness agent whose turn began 30 s ago, its tile on screen, its done just before the report', 'claude', 's-h1', async (port) => {
    processing(port); port.desk(['h1'], true); await vi.advanceTimersByTimeAsync(30_000)
    port.card({ type: 'commander_event', agentId: 'h1', payload: { kind: 'done', text: 'done' } }); await vi.advanceTimersByTimeAsync(1_400)
  }],
])('yes with the person there: %s (#5489)', async (_, engine, sessionId, setup) => {
  const { port, listener } = devices({ core: bound(), now: () => Date.now() })
  await setup(port)
  expect(nudge(listener, sessionId, true, engine)).toEqual({ nudge: true })
  expect(logs).toContain(`[device] nudge · ${engine} · yes`)
  expect(logs.filter((line) => line.startsWith('[device] nudge') && line.endsWith('· present'))).toEqual([])
})
it('with the person there, the once rule holds as when away: no second yes before their next prompt (#5489)', () => {
  const { port, listener } = devices({ now: () => Date.now() })
  there(port)
  expect(nudge(listener, 'sess-1', true)).toEqual({ nudge: true })
  expect(nudge(listener, 'sess-1', true)).toEqual({ nudge: false })
  expect(logs).toContain('[device] nudge · claude · nudged')
  port.observed(hook('turn-start'))
  expect(nudge(listener, 'sess-1', true)).toEqual({ nudge: true })
})
```

(b) `devices.spec.ts`, describe "the stops heard" (L26209), beside "counts one stop":

```ts
it('counts a stop that asks with the person there as a yes, for Claude Code and Codex (#5489)', async () => {
  const { port, listener } = withNotices()
  present(port)
  stop(listener, 'sess-1', true, true)
  host().dialShows({}, { name: 'api', app: 'Orca' }, observedAgentId('codex', 'thr-1'))
  port.observed(hook('turn-start', { engine: 'codex', sessionId: 'thr-1', callerPid: 4343, transcriptPath: '/t/thr-1.jsonl', hostHints: { ORCA_AGENT_SESSION_ID: 'orca-2' } }))
  stop(listener, 'thr-1', true, true, 'codex')
  // stops() holds dial_nudge_<e> + the no-nudge reasons to the asks.
  expect(await stops(port)).toEqual({ ...claude(1, 1), codex_installation_days: 1, codex: 1, codex_ask: 1 })
})
```

(c) `dialUsageContract.spec.ts`: "names why an ask got no nudge: ten counts" (L126) → "eight counts", the two `_no_nudge_present` names out; "two names are retired" (L97) → "four names are retired", `toEqual([...the base two, 'dial_stop_claude_no_nudge_present', 'dial_stop_codex_no_nudge_present'])`.

(d) `dailyDialReview.test.ts`: "names each reason an ask got no nudge" (L396): keep the five input rows (the `present` one as an older CLI sends it), expect the four labels `'no dial attached', 'rang in that turn', 'a Clarify turn', 'a yes within the once rule'`. "never reads a retired name" (L249): add the two stop names to `retired`. "states the stops heard's limit" (L372): the limit's words per Q1 (pick: "…stops that ask with no ring before them include those with no dial attached.").

(e) `backend/integration/dialUsageReview.test.ts`: `labels` (L104) loses `'the person with the agent'`; the report's counters (L49) gain `dial_stop_claude_no_nudge_present: 1, dial_stop_codex_no_nudge_present: 1` ("as an older CLI sends them"); assert no `outsideTeam` row name contains `the person with the agent`.

(f) `dialUsageFile.spec.ts`, "a file with a retired name loads without it…" (L354): add `dial_stop_claude_no_nudge_present: 2` to `[TODAY]`; the expected save is unchanged.

(g) `cli/e2e/deviceStopLook.e2e.ts`:
  - "the person there: no block" (L385) becomes "the person there: one block, as when away (#5489)": after `withFront` and the asking `turn`, `look()` equals `blocked('claude')`; then the continuation (`a.answer(continued)`, `a.stop({ stop_hook_active: true, … })`, `look()` equals `quiet`), `summaryOf(dial, a, since)` `toMatchObject({ tier: 'silent' })` (its end is still `rule:present`'s), `reported(d, before, ['yes', 'no ask'])`, `clean(d, a, b)`. Model: the second half of "a notice rung in this turn…" (L401).
  - The Harness case (L666): `['yes', 'present']` → `['yes', 'nudged']` (a Harness agent's once rule is not ended by a prompt, only by its leaving or `NUDGE_ONCE_MS`; `look()` stays `reminded('claude', …)` with no yes; if the log says `yes` instead, stop and report); title "a Harness agent's yes: its continuation's notice rings with its tile on screen, and its next stop, inside the once rule, gets no second yes and is reminded of its card"; the comment "finds them there, so no yes" → "is inside the once rule, so no yes".
  - The file's header: drop "the person there," from the no-block bullet; the Harness bullet ends "…and its next stop, inside the once rule, is still reminded of its open card".
  - `nudges`' doc (L274) drops `present`.

(h) `productUsage.test.ts` (guards, green before and after): the retired `it.each` (L488) gains the two stop names; "takes the Codex plugin's states and why an ask got no nudge" (L516) drops `present`, length 16.

Tests of the old rule, dropped in this commit:
- notice describe: `isWith` and its doc; the Harness "there" test (L10612) keeps its case, drops its `isWith` line; the Harness "away" `it.each` (L10621-10648) goes (it probes the nudge's Harness presence, gone here, and Task 3 removes the rest).
- Part 5: case `['the person there', 'present', …]` of "no for an outside agent" (L11244); "no for a Harness agent whose turn began 30 s ago…" (L11261, now case 4 of (a)); "the 65th Harness agent's ended turn pushes out the first's" (L11273, `lastBegan`'s bound); case "a Harness agent past 120 s, its tile on screen" of "yes: %s" (L11369, subsumed by (a)); the describe's `PRESENT_MS` (L11145, no reader left).
- Clarify: "reads nobody as away from a Harness pane that took its session up" (L11793): its subject, a Harness agent read as there at a stop, is gone. `AWAY` (L15388): its filter loses `|22\. a yes` and its comment (L15386-15387) the words "and a stop they are at gets no yes": such a stop now gets its yes, so case 22's "a yes since" runs with the person there too. It must pass; if it does not, stop and report.
- "a yes counts dial_nudge_claude; a no of every word counts nothing" (L25874): drop the four lines that make sess-1 present and its no, and `'present'` from the words.
- "counts one stop: %s" (L26239): the `'present'` case goes (the `present` helper stays for (b)).

- [ ] **Step 2: Run, see them fail**
  - `cd cli && npx vitest run src/services/devices.spec.ts -t "second look"` → FAIL in (a): `{ nudge: false }`, and the log holds `[device] nudge · <engine> · present` for each case (a case not `present` today proves nothing: fix its setup).
  - `cd cli && npx vitest run src/services/devices.spec.ts -t "stops heard"` → FAIL in (b).
  - `cd cli && npx vitest run src/lib/dialUsageContract.spec.ts src/cable/dialUsageFile.spec.ts` → FAIL in (c), (f).
  - `cd backend && npm test -- src/analytics/dailyDialReview.test.ts src/routes/productUsage.test.ts` → FAIL in (d) only.
  - `cd backend && npx vitest run --config vitest.integration.config.ts integration/dialUsageReview.test.ts` → FAIL on the `the person with the agent` row.
  - `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/deviceStopLook.e2e.ts` → FAIL in both changed cases.
- [ ] **Step 3: Commit the failing tests** `test(devices): a stop that asks gets its second look whoever is with its agent (#5489, red)`.
- [ ] **Step 4: Code**
  - `dialUsageContract.ts`: `DIAL_NO_NUDGE_REASONS` loses `'present'`; `DIAL_RETIRED_METRICS` appends the two stop names. `cp` to the backend copy.
  - `devices.ts` `askedYes` (L2657): the reasons, in order, `no_dial`, `rang`, `clarify`, `cooldown`. `nudgeTally`'s words (L2648) and `NUDGE_WORDS` (L2650) lose `present`. The section comment (L2643-2644): "…when the spec's three conditions hold: a dial attached, the skill on, no notice rung in this turn; whoever is with the agent (Ken, 2026-12-15, #5489)."
  - `devices.ts` removes `lastBegan`, `noteEnded`, `presentAtStop` (L2051-2062), `lastBegan.delete` at a turn's first card (L2088) and at `agent_deleted` (L4150), and the done's `noteEnded` with its comment (L2102-2103). The once block's last sentence (L1999-2001, "Whether the person is with a Harness agent at its stop … (lastBegan).") goes.
  - `dailyDialReview.ts`: `NO_NUDGE_LABELS` (L38) loses `present`; the "Stops heard" limit (L297) per Q1.
- [ ] **Step 5: Run, see them pass:** the six commands of Step 2 → PASS; then `cd cli && npx vitest run src/services/devices.spec.ts` and `npm run typecheck` in `cli/` and `backend/` → PASS.
- [ ] **Step 6: Commit** `fix(devices): the Stop nudge reads no presence; its present count is retired (#5489)`.

---

### Task 3: The needs list's rows read no presence

**Files:**
- Modify: `cli/src/cable/needs.ts`, `cli/src/services/devices.ts`
- Test: `cli/src/cable/needs.spec.ts`, `cli/src/services/devices.spec.ts`

**Interfaces:** Consumes Task 2's `devices.ts` (no `presentAtStop`). Produces `NeedsDeps` with no `present`; `NeedRow.takes` is `false` for a proceeding card alone.

- [ ] **Step 1: Write the failing tests**

`needs.spec.ts`, each replacing the test named, the presence still set (the desk loses it in Step 4):

```ts
// describe("a wait's row"), in place of 'may not take the screen while the person is with its agent' (L395)
it('takes the screen whoever is with its agent, as a card does (#5489)', () => {
  const { wait, state, needs, row } = desk()
  state.present.add('a1')
  wait('Run it?')
  expect(row()).toMatchObject({ takes: true, newAt: 1_000 })
  expect(dial().marks(needs.rows())).toEqual(['weeeeeee1 r t'])
})
// describe("a pane question's row"), in place of the same name (L562): plugged(); needs.pane('a1', 'req-1', 'Which scope?');
//   row() toMatchObject { takes: true, newAt: 1_000 }; marks → [`${id('req-1')} r t`]
// describe("a quota stop's row (#5343)"), new, same name: plugged(); needs.quota('a1', ask());
//   row() toMatchObject { kind: 'pane', takes: true, newAt: 1_000 }; marks → [`${row().id} r t`]
```

`devices.spec.ts`, "the Needs you rows" (L11904):
- "a wait may not take the screen while the person is with its agent…" (L12196) → "a wait takes the screen whoever is with its agent, as an outside agent's card does (#5489)": every `takes()` is `[['wait', true]]` once the wait is asked (the `false` at `host().front('orca')` goes); its comment (L12194-12195) says so.
- "a pane question may not take the screen…" (L12214) → "a pane question takes the screen whoever is with its agent, as a Harness agent's card does (#5489)": `[['pane', false]]` → `[['pane', true]]`.
- "a wait is one row from its hook…" (L12260): `takes: false` (L12289) → `takes: true`.
- New, after the guard "a pane question rings with its tile on screen and its turn just begun" (L12319), the spec's test 3, the case a delivery makes:

```ts
it('a pane question with its tile on screen and its turn just begun takes the Needs you screen (#5489)', async () => {
  const { port } = devices({ core: bound() })
  port.swarms(null)
  await plugged([NEEDS], async ([needs]) => {
    await vi.advanceTimersByTimeAsync(PANE_SETTLE_MS)
    port.card(processing())
    port.desk(['h1'], true)
    needs.heard.length = 0
    port.card(question())
    await vi.advanceTimersByTimeAsync(0)
    expect(rows()).toEqual([expect.objectContaining({ agentId: 'h1', kind: 'pane', takes: true })])
    expect(rang(needs)).toEqual([`${rows()[0].id} take`])
  })
})
```

- "a Pro's swipe decides whom the person is with, beside a round dial that says needs" (L12231) goes, with its comment (L12228-12230): its probe is `takes`, which no longer reads presence; the swipe's hold on `rule:present` is Task 1's Pro test. Its line "A take alone waits for the session's next second" goes with it: a row's `takes` is now fixed by its kind, so no take changes alone.
- "a wait asked with no dial there neither rings nor takes the screen as one is plugged in…" (L12293): the advance of `PRESENT_MS + 1` (L12304) and its comment "The person left it: …" go, and the describe's `PRESENT_MS` (L11905) with them. The test must still pass (P8 alone keeps that row from ringing); if it does not, stop and report.

- [ ] **Step 2: Run, see them fail**
  `cd cli && npx vitest run src/cable/needs.spec.ts` → FAIL in the three new ones (`takes: false`).
  `cd cli && npx vitest run src/services/devices.spec.ts -t "Needs you rows"` → FAIL in the four (`takes: false`; a new test already `true` is not present: fix its setup).
- [ ] **Step 3: Commit the failing tests** `test(needs): a wait, a pane question and a quota stop take the screen whoever is with their agent (#5489, red)`.
- [ ] **Step 4: Code, and the presence plumbing of the specs**
  - `needs.ts`: `prompt()` (L262) gives `takes: true`; `NeedsDeps.present` (L39-40) goes; `NeedRow.takes`' doc (L25-26): "Whether it may take the screen: false only for a card whose agent proceeds. A card, a wait, a pane question and a quota stop take it whoever is with their agent (D1; Ken, 2026-12-15, #5489)."
  - `devices.ts`: the `present:` wiring (L2432) goes; `presentIn` and `harnessPresent` with their docs (L1910-1919) go. Comments: `PRESENT_MS` (L343-344) "The person is with an outside agent whose own prompt came at most this long ago: read for its ordinary turn end alone (rule:present), never for a need (Ken, 2026-12-15, #5489)."; the section head (L1899-1901) says the same; `began` (L1872) "…for the summary's duration."; `rowEntries` (L2415-2416) "…and each row asks where its agent is and its engine."; the once block (L1993-1996) "A Harness agent's continuation is told by phase, for its rang count (rangInContinuation): …" in place of "reads as away from the yes…"; `nudgeHolds` (L2027) "From a yes until its Harness continuation ends: a notice it rings then is that yes's ring."; `nudgeOver` (L2037) "Its continuation's end: a notice from here is no longer that yes's ring. …".
  - `needs.spec.ts`: `present` goes from `desk()`'s state and deps, and every `state.present.add/delete` line with it. These go too: "may take the screen while the person is with its agent" (L103; "holds what the dial draws of it" asserts `takes: true`), "never takes the screen when its agent proceeds, the person with it or not" (L109; L115 covers it), "gives a card shown while the person is away both ring and take" (L1032; the `it.each` above it covers it), "nor with a wait the person was with, once a tab covered it" (L1137; only presence made a wait shown with no take, and the rule under it stays tested by "nor with one that left before a take was said" at L1122). The `it.each` at L1020 loses its presence line and is named "gives %s a ring, and a take but for a proceeding card".
  - `devices.spec.ts` "a Harness agent nudged with its tile on screen…" (L11430): its comment's "which alone would read the person as there again (decision 13)" → "its notice there is that yes's ring, counted once (rangInContinuation)"; the 130 s advance (L11435), there only so the stop read the person as away, goes. The test must still pass; if it does not, stop and report.
- [ ] **Step 5: Run, see them pass:** both Step 2 commands, then `cd cli && npx vitest run src/services/devices.spec.ts src/cable/needs.spec.ts` and `npm run typecheck` → PASS. `grep -n "presentIn\|harnessPresent\|presentAtStop\|lastBegan" cli/src` → nothing.
- [ ] **Step 6: Commit** `fix(needs): no row reads presence; a wait, a pane question and a quota stop take the screen as a card does (#5489)`.

---

### Task 4: `dial_notice_present` and `dial_notice_present_roused` are retired

**Files:**
- Modify: `cli/src/lib/dialUsageContract.ts`, `backend/src/types/dialUsage.ts` (copy), `backend/src/analytics/dailyDialReview.ts`
- Test: `cli/src/lib/dialUsageContract.spec.ts`, `cli/src/cable/dialUsageFile.spec.ts`, `backend/src/analytics/dailyDialReview.test.ts`, `backend/src/routes/productUsage.test.ts`

**Interfaces:** Consumes Task 2's contract. Produces `DIAL_RETIRED_METRICS` = Task 2's four + `'dial_notice_present', 'dial_notice_present_roused'`.

- [ ] **Step 1: Write the failing tests**
  (a) `dialUsageContract.spec.ts`: "names the dial skill's use: twenty-four names" (L66) → "twenty-two names", the two out; "four names are retired" → "six names are retired" with the full list.
  (b) `dialUsageFile.spec.ts` (L354): add `dial_notice_present_roused: 2` to `[TODAY]`; the expected save becomes `{ ...GOOD, days: { [TODAY]: { dial_open_ok: 3 } } }`.
  (c) `dailyDialReview.test.ts`: the two Quiet tests (L228, L238) become one:

```ts
// Retired (#5489): an older CLI's held-quiet counts have no line.
it('shows no Quiet line: its names are retired', () => {
  const review = dailyDialReview([row(1, 'dial_notice_installation_days', 6), row(1, 'dial_notice_shown', 9),
    row(1, 'dial_notice_plain', 4), row(1, 'dial_notice_present', 5), row(1, 'dial_notice_present_roused', 3)], [], now)
  const names = review.outsideTeam.find(s => s.name === 'Dial skill')!.rows.map(r => r.name)
  expect(names.filter(n => n.startsWith('Quiet'))).toEqual([])
  expect(names.at(-1)).toBe('Rule: plain')
  expect(DIAL_REVIEW_METRICS.filter(m => /dial_notice_present(_roused)?$/.test(m))).toEqual([])
})
```

  "never reads a retired name" (L249): the two join `retired`, and leave `kept`. "shows the second look per engine…" (L302) and "shows the stops heard per engine…" (L329): input `dial_notice_present_roused` 3 → `dial_notice_plain` 3, anchor `roused` → `'Rule: plain'`.
  (d) `productUsage.test.ts` (guards): "takes the dial skill's names" (L457) drops the two; the retired `it.each` gains them.
- [ ] **Step 2: Run, see them fail:** `cd cli && npx vitest run src/lib/dialUsageContract.spec.ts src/cable/dialUsageFile.spec.ts` → FAIL (a), (b); `cd backend && npm test -- src/analytics/dailyDialReview.test.ts src/routes/productUsage.test.ts` → FAIL (c).
- [ ] **Step 3: Commit the failing tests** `test(dial usage): the held-quiet notice counts are retired (#5489, red)`.
- [ ] **Step 4: Code:** `dialUsageContract.ts` drops `'dial_notice_present', 'dial_notice_present_roused',` from `DIAL_DEVICE_METRICS` (L127) and appends them to `DIAL_RETIRED_METRICS`; `cp` to the backend copy. `dailyDialReview.ts`: the two Quiet lines (L147-148) go.
- [ ] **Step 5: Run, see them pass:** Step 2's commands, `cd backend && npm test -- src/types/dialUsage.test.ts`, `npm run typecheck` in both → PASS.
- [ ] **Step 6: Commit** `fix(dial usage): retire dial_notice_present and _roused; the daily review loses its Quiet lines (#5489)`.

---

### Task 5: Docs

One commit, docs only. No shared file with Tasks 1-4.

**Files:** `docs/plans/2026-11-26-needs-you-right-design.md`, `docs/plans/2026-12-14-dial-quota-needs-you-design.md`, `cli/AGENTS.md`, `docs/product-measurement.md`; per Q2 also `docs/cli.md`, `plugins/harness-device/README.md`.

- [ ] **Step 1: The design of record** (`2026-11-26-needs-you-right-design.md`):
  - Under "## Part 2" (L220) and "## Part 2b" (L293), a first line each: `> **2026-12-15 (Ken, #5489): presence quiets no need.** A notice, a Needs you row and the Stop hook's second look ring whoever is with their agent. Presence is read for one thing: an outside agent's ordinary turn end, with no need in it, ends silent under \`rule:present\`. Why: [the design](2026-12-15-presence-never-quiets-a-need-design.md).` (Part 2b's adds: "No card is held quiet, so nothing is left for a turn's end to look at again.")
  - "Where it applies" (L248): item 1 becomes `1. **A notice.** No presence is read: every notice rings as it comes, whoever is with its agent (2026-12-07; Ken, 2026-12-15, #5489).`, its sub-bullets gone. Item 2 kept.
  - "The dial's own rule" (L241-246) becomes: "The round dial's face rule is gone from its released firmware, `commander` 0.1.16 (#4654, every alert rings, even for the agent on the face). The Harness Pro still has `looking` (`harness-pro` 0.1.38, `pod_glue.c`): while its awake glass shows an agent, that agent's `turn.error` and a question with no `needs` make no sound. Found, not done: the Pro is not ours to change (#5489)."
  - "What the person sees" (L283), After column: "The person chats with an agent, and it asks back within a minute" → "the dial rings when the agent rings (its notice), or when the Stop nudge makes it ring (dial skill on); with no notice, the turn end keeps its tier (`onScreen` for a Harness agent, `rule:present` for an outside one), as a turn end's tier has no notion of a question (`lib/notifyTier.ts`)". "An agent in Orca finishes an ordinary turn the person is watching (All)": its tile alone, kept.
  - Part 5 item 3 (L544-547): "…that agent rang no notice in this turn (…), and the person is not present (Part 2's rule)." → "…and that agent rang no notice in this turn (…), whoever is with it (Ken, 2026-12-15, #5489)." Per Q2 and Q3: item 4's "and they are not at this session" goes, and the "Cost" bullet drops "the person away" and adds "with the person there too: one more model round and a held turn end while they chat (#5489)".
- [ ] **Step 2: The quota design** (`2026-12-14-dial-quota-needs-you-design.md`), after the D2 bullet ending "`takes` while the person is not with the agent." (L89): `  > 2026-12-15 (#5489): a quota row takes the screen whoever is with its agent, as every need does.`
- [ ] **Step 3: `cli/AGENTS.md`, the devices row**, three phrases:
  - "…and the dial that moved last shows it, and with a Harness agent when its turn began within 120 s and its tile is on the window in front, the time of the person's last prompt to each outside agent, at most 64, kept in memory and gone when the agent leaves, an outside agent's ordinary turn end silent while the person is with it (`rule:present`)" → "…and the dial that moved last shows it, read for that agent's ordinary turn end alone, which ends silent while the person is with it (`rule:present`), never for a need (#5489), the time of the person's last prompt to each outside agent, at most 64, kept in memory and gone when the agent leaves"
  - "…an earlier turn), the person is not with it, and it had no yes…" → "…an earlier turn), whoever is with it, and it had no yes…"
  - "a Harness agent read as away from its yes until its continuation ends" → "a Harness agent's continuation followed from its yes until it ends, for its rang count"
- [ ] **Step 4: `docs/product-measurement.md`:**
  - Row 155's end: "…end with the CLI that brings that change. Older CLIs still send them, and the backend keeps them." → "…end with the CLI that brings that change, and are retired from the CLI that brings 2026-12-15's (#5489): the backend still takes them, their rows stay until their 396-day TTL, and no review reads them."
  - Row 162: "…in its turn, the person away from it, and no yes…" → "…in its turn, whoever is with it (from the CLI that brings 2026-12-15's change, #5489), and no yes…"
  - Row 163: the names `<no_dial|rang|clarify|cooldown>`; "the person with the agent (`present`);" goes; add "`dial_stop_<claude|codex>_no_nudge_present`, the person with the agent, ended with the CLI that brings 2026-12-15's change (#5489): older CLIs still send it, its rows stay until their 396-day TTL, and no review reads it." Per Q4, "they add up to `dial_stop_<e>_ask`" gains "for computers on that CLI or later".
- [ ] **Step 5 (per Q2):** `docs/cli.md` L34 and L35, "When a turn ends on a question while the person is away and the dial would ring" → "When a turn ends on a question and the dial would ring". `plugins/harness-device/README.md` L118 "all five hold" → "all four hold", L125 "- the person is not with that agent;" goes.
- [ ] **Step 6: Commit** `docs: presence quiets no need; the design of record, the quota design, the devices row and the measures say so (#5489)`.

---

## Gates for the pull request

Local, from a clean tree at the final commit:
- `python3 scripts/local-checks.py --run` → `cli-core` (`npm run test:core`, macOS; `devices.ts` at 100%). `--list` for this plan's paths names that one alone. Paste its receipt in the PR body before the push.
- `npm run typecheck` in `cli/` and `backend/`.
- `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/deviceStopLook.e2e.ts` (the file this PR changes).

PR CI selects (not run again locally): `cli` unit shards; `backend-desk`; `backend-integration`; `linux-e2e` with `deviceStopLook`, `deviceNotify`, `dialNeeds`, `dialUsage`, `hardwareWatch` and the dial app eval's six (`devices.ts`, `needs.ts`); `windows-e2e` x64 (`cli/src/cable/`).

Platforms: macOS, Windows, Linux. The devices service, the needs list, the contract and the review are the same code on each; no hook, firmware or platform branch changes.

## Size

About 65 changed lines of code, tests not counted: `devices.ts` ≈ 48 (about 30 of them removed), `needs.ts` ≈ 6, the contract ≈ 4 in each copy, `dailyDialReview.ts` ≈ 4. Docs ≈ 45 lines.

## Questions (the spec leaves these open; each with options and the pick this plan applies)

- **Q1. The review's "Stops heard" limit** says stops that ask with no ring "include those with the person at that agent and those with no dial attached". (a) Drop "those with the person at that agent and" (pick: presence no longer excuses an unrung ask); (b) keep it.
- **Q2. Docs outside the spec's list state the removed rule:** `docs/cli.md` (claude and codex rows: "while the person is away"), `plugins/harness-device/README.md` ("all five hold", "the person is not with that agent"), and the design of record's Part 5 item 4 ("they are not at this session") and Cost bullet. (a) Change them in Task 5 (pick); (b) leave them. The README ships in the plugin folder, so each Codex home takes one plugin update when no Codex runs, as #5381's README change did.
- **Q3. What the person sees beyond the ring:** a yes while they chat shows the Stop text (Claude Code's additional context, Codex's block reason), costs one more model round, and holds the turn's end on the dial for the continuation (10 s quiet, 120 s at most). (a) Within Ken's decision; Part 5's Cost bullet says so (pick); (b) ask Ken first.
- **Q4. Mixed CLIs on one day:** an older CLI's `no_nudge_present` is no longer read, so yeses plus reasons fall short of the asks until it updates. (a) Say so in `product-measurement.md`'s row 163 (pick); (b) also a review limit line; (c) nothing.
- **Q5. An outside agent's turn end with an open card from an earlier turn, the person there:** silent under `rule:present` today, before the card's alert re-ring and `cardBack`. (a) Keep: the card rang when shown and stays on the list, and Goal 2 keeps that end (pick); (b) let an earlier open card skip `rule:present` (rings more).
