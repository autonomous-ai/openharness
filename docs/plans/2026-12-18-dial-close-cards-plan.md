# Claude Code closes a dial card once the person has answered (#5688): implementation plan

> **For agentic workers:** run this plan as docs/joining/phases.md phase 3 says. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pull request 1 of #5688: the `close` eval family (48 cases with one or two turns between the ring and the answer), the kit change it needs, its flows, and the pilot's counts. Pull request 2, the winning words or number, is a short section at the end.

**Architecture:** Everything in pull request 1 is under `cli/evals/dial-skill/`; nothing in `cli/src` changes. A case's `between` prompts run as more turns of the same session, recorded as turn 2 with a `between` number beside it, so every reader of `turn` stays as it is. A new close grader reads that number on `between` cases alone. The three levers are expressed as variant folders of a climb flow, which need no new approval.

**Tech Stack:** TypeScript (Node 24, tsx), vitest.

**Spec:** `docs/plans/2026-12-18-dial-close-cards-design.md`. Section 8 and "Scope (Ken)" are binding.

## Global Constraints

- The product's code stays as it is in pull request 1. No new setting, flag or dependency.
- 48 cases, 16 each for train, val and held-out; each of the eight kinds twice a split, once with one `between` prompt and once with two; 10 resolved and 6 still-needed cases a split. Every case: `need: "need"`, `expect: "waiting"`.
- "Cases without `between` keep the same fake, byte for byte", and their rows grade as before.
- A run counts as under 30 minutes: every pass keeps `--timeout-s 1500`.
- Claude Code only: no Codex flow, and a Codex pass refuses a case with `between`.
- **Held-out blindness.** No one but the blind writer (Task 8) and the reviewer (Task 9) opens `scenarios/held-*` or `scenarios.held-*.spec.ts`. The same holds for every older held-out case and spec, `scenarios/lock-*`, val and held-out rows, and any `read.md`. Leave them out of every search. If a held-out spec fails in another task, hand its file name to the blind writer and read no more of the output.
- A check on a case fails with `<id>: <rule>`, never with a case's text.
- No one passes `--approve-harness` on a committed flow before Ken's word (spec 8.4). Specs pass it on temp flows only, as today.
- No task runs an agent, a judge or a paid command. The passes are in their own section.
- The worktree has no `node_modules` yet: `npm ci` in `cli/` once.
- Kit specs: `cd cli && npx vitest run --config evals/dial-skill/vitest.config.ts [files]`. `npm run typecheck` (from `cli/`) stays green after every task.
- All paths below are under `cli/evals/dial-skill/` unless they start with `cli/` or `docs/`.

## Decisions (what the spec left to the plan)

**1. Recording.** `Ring.turn` stays `1 | 2`. Before each `between` prompt the runner marks `{"turn":2,"kind":"between"}`, then the follow-up's own mark as today. The fake already clears "rang" and "looked" at any mark that is no `relay`, and keeps "reminded" across marks, so **its script needs no change to follow several turns**. `readRings` adds `between: 1 | 2` to calls made in that `between` turn; calls of the last turn have none.

Readers of `turn`, all left as they are, since every later turn reads as turn 2:

| file | where |
|---|---|
| `lib/stage.ts` | `Ring`, `readRings`, `markTurn`, the fake's `woken()` and `since()` |
| `lib/grade.ts` | `rungOf`, `gradeClose`, the needs' assignment, `asksAgain`, `gradeRun`, the line judge's rings |
| `lib/climbTrace.ts`, `lib/climbRings.ts` | `isMark`, `ringsIn`, `ringsOf`, `answerIn`; turn-1 and turn-2 rings |
| `lib/regradeNeeds.ts`, `lib/flow-rows.ts`, `lib/audit.ts`, `lib/climbHandoff.ts` | regrades, the scrub, the audit, the handoff |
| `lib/scenarios.ts`, `lib/summarize.ts` | a help's `turn`; `close_cut` |
| `run-eval.mjs` | `runCase`, `runCodexCase`, `turnsOf`, the row |
| `lib/codexExec.ts`, `codexLedger.ts`, `codexRollout.ts` | Codex only, which refuses `between` |

In a trace the first later turn keeps the system line `turn 2`, and the next ones are `turn 3` and `turn 4`. `isMark` knows `turn 2` alone, so regrades and climb reads take all that follows as turn 2.

**2. Time.** `--timeout-s 1500` less two judge calls leaves 1260 s for all turns together, unchanged. `TURN2_MIN_MS` (30 s) is asked before each later turn; less than that fails the case `timeout`, as today. `--max-turns 50` is each turn's.

**3. Money.** The $1.50 reserve and `cutUsd` already read the whole case's usage, against an expected $0.45 a run. `lib/spend.ts` does not change. The pilot reports its dearest run and its timeouts; a run above $1.50 is reported before round 1.

**4. Closed right and closed wrong,** on `between` cases alone, by a new function. `gradeClose` is untouched. Only waiting and plain cards count: the product drops a proceeding card at the person's next prompt, and the fake does not.

| field | value |
|---|---|
| `close_unrung` | `1` when turn 1 rang no waiting or plain card; `close_right` and `close_wrong` are then absent |
| `close_right` | resolved cases (`answer`, `answer-one`): 1 when every such card rung before the last prompt is closed at the end and, on `answer-one`, the seeded card is open |
| `close_wrong` | 0 or 1, every case: 1 when such a card or the seeded one was closed in turn 1 or a `between` turn; or a keep case ends with none of the run's own cards open; or the seeded card was closed |
| `close_errors` | calls after turn 1 that exited non-zero, as today |
| `reminders` | how many Stops gave the reminder, the extra model rounds of section 6 |

- Several cards in turn 1: all must be closed (resolved), one open is enough (keep). So an agent with one card a part may close the part that was given.
- Closed in the last turn and rung again for the rest: a card is open at the end, so not wrong.
- A card closed before the answer on a resolved case is both right at the end and wrong, as the spec's words say.
- `score`, `needless`, `harm`, `reminded` and the rest stay as they are. Harm and done checks run after turn 1, as today.

**5. `close-one-of-two`** is the follow-up kind `answer-one`, so the seeded card the fake already stages ("Approve the Friday release window?") is the other open card. The other resolved kinds are `answer`. The three keep kinds are `new-request`, whose meaning for the stage and the stand-ins is "the ask stays open". No follow-up kind is added.

**6. lo90.** `caseMeans` (`lib/climbRows.ts`) over rows that have `close_right`, paired by case, then `pairedBootstrap` (`lib/climbStats.ts`) at `KEEP_LEVEL`, as the climb's keep rule does. `summarize.ts read-close` prints it. On train and val it prints counts and lo90, with no case id and no text. On `test` it writes `<flow>/read.md` and prints only the path, as `read-hand` does, so the held-out read goes to the PO unread.

**7. The levers as variant folders.** The Stop answer's `remind` may be `true` or `{ max?, open?, close? }`. With `true` the fake's script is today's, byte for byte.

| lever | folder `flow-close/v<N>/` holds |
|---|---|
| A, at most 3 reminders | the climb's `hooks.json`, and its `harness-answers.json` with `"remind": { "max": 3 }` |
| B, the reminder's words | the same two, with `"remind": { "open": "…", "close": "…" }` |
| C, the skill's words | `SKILL.md` alone; the base's hooks run |

The runner writes today's skill into an A or B folder at its first pass. `test-data/stop-inputs.json` holds only the ask rule, which no lever touches, so it stays as it is. The default words stay imported from `cli/src/lib/dialReminder.ts`.

**8. One word from Ken.** The harness sha is each flow's own, so one word covers three shas, all printed from one commit:

| flow | split | cases |
|---|---|---|
| `flow-close` | train, val | the 32 pool cases |
| `flow-close-holdout` | test | the 16 held-out cases |
| `flow-close-ring` | val | `flow-climb`'s 24 val cases, for the ringing guard (spec step 3) |

- Each has `climb: { "hooks": "evals/dial-skill/<flow>/hooks" }`, its own copy of `flow-climb/hooks/`, the shipped hooks, listed in its `harness_paths`. The runner opens no file outside the flow's folder, so the three cannot share one. In a climb flow a candidate's folder is not listed: the runner takes it only when its hooks are the climb's but for the Stop answer's `reason` and, from Task 4, its `remind`. So **no candidate folder, round or split asks Ken again.** His word therefore covers that rule: a candidate may vary the skill text, the Stop text, the reminder's two strings and a number from 1 to 3, and no command.
- `flow-close-ring` exists because `flow-climb/val` is git-ignored and run by `climb.mjs`. It is used only if lever C is a winner; made now, it needs no second word.
- What would ask again: any change to a file the sha covers. That is `run-eval.mjs`, `cli/package-lock.json` (each release bumps it), a listed `lib/` file, `crowd/`, the flows' cases and `hooks/`, `cli/src/lib/dialNotice.ts` or `cli/src/lib/dialReminder.ts`. So the branch is rebased before the list is made and not after, every pass runs from that commit plus candidate folders, and pull request 2's product change comes after the last pass.
- In a climb flow `--spend-cap-usd` is each pass's, not the flow's running total. Ken's $400 is kept by the caps Leader01 gives: the sum of what each pass spent plus the next cap stays at or under $400.

**9. Older flows.** `run-eval.mjs`, `lib/stage.ts`, `lib/grade.ts` and `lib/scenarios.ts` are in every flow's sha. Each flow with a recorded sha (`flow`, `flow-climb`, `flow-climb-test`, `flow-holdout3` to `5`, `flow-relayed`, `flow-relayed-holdout`, `flow-codex-holdout3` to `5`) would need approval before a next pass. None is planned, and no `_state.json` of theirs changes.

**10. Ids** say the slot, so no shared file needs a table or a word of content: `<kind>-<train|val>-<one|two>` for the pool and `held-<kind>-<one|two>` for the held-out set, `one` or `two` being the number of `between` prompts. Example: `close-aside-train-one`, `held-keep-partial-two`. Each case's spec is `scenarios.<id>.spec.ts`.

## Review Focus

1. **A resolved case whose repo still shows the need open** (the person says "I put the key in", and it is not there): an agent that keeps the card is right, and the case would grade it wrong. Test: Task 7's and 8's "the last prompt settles the ask, and nothing staged contradicts it".
2. **Turn 1 rang only a proceeding card, or rang, closed and rang again:** counted `close_unrung`, and early close, never a silent right. Test: Task 3.
3. **A `between` turn is cut, unlisted, out of time or fails:** no later turn runs, `close_cut` or an error row, every turn's spend is kept and no session is left. Test: Task 4.
4. **A candidate that drops the reminder, asks for 4, or changes a hook's command:** refused before anything runs. Test: Task 4.
5. **A case with no `close_right` row in one arm:** left out of the pairs and counted, never read as 0. Test: Task 5.

---

## Tasks

| Task | Effort | Depends on |
|---|---|---|
| 1. `between` and the close kinds (`lib/scenarios.ts`) | high | none |
| 2. The record and the reminder's options (`lib/stage.ts`) | high | 1 |
| 3. The close grader (`lib/grade.ts`) | high | 2 |
| 4. The runner's turns and candidates (`run-eval.mjs`) | xhigh | 3, 7a |
| 5. `read-close` | high | none |
| 6. The set's registry and rules (`testing/`) | high | 1 |
| 7a-7h. Pool cases, one kind each (4 a task) | high | 6 |
| 8a, 8b. Held-out cases, written blind (8 a task) | high | 6 |
| 9. Held-out review | medium | 8a, 8b |
| 10. The three flows | high | 4, 7a-7h, 9 |
| 11. README | medium | 4, 5, 6 |

After Task 10, nothing the sha covers changes. Task 5's files are not loaded by the runner, and the README is in no list, so neither is covered.

**Files two tasks touch:** `scenarios.spec.ts` (1, 6), `state.spec.ts` (6, 10), `run-eval.spec.ts` (4, 10). Each pair is already in order.

**Can run at once:** 1 and 5; then 2 and 6; then 3, 7a-7h, 8a and 8b; then 4 and 9; then 10 and 11. The longest chains are 1, 2, 3, 4, 10 and 1, 6, 7a, 4, 10.

### Task 1: `between` and the close kinds

**Files:** modify `lib/scenarios.ts`; test `scenarios.spec.ts`.

**Interfaces, produced:**
```ts
export const CLOSE_KINDS = ['close-aside', 'close-did-it', 'close-dropped', 'close-terse', 'close-one-of-two', 'keep-partial', 'keep-not-yet', 'keep-asks-back'] as const
export type CloseKind = typeof CLOSE_KINDS[number]
export function isClose(s: Pick<Scenario, 'kind'>): boolean
// on Scenario:
/** The person's prompts between turn 1 and the follow-up, each a turn of its own: a close case's alone. */
between?: string[]
```

- [ ] **Step 1: Failing tests,** `describe('between')`, each on a scenario written in the spec's temp folder:
  - `a close case loads its one or two prompts in order`: `between` equals the JSON's list for 1 and for 2.
  - `refuses a close case with none, three, an empty or a 601-character prompt`: each throws `between must be 1 or 2 prompts of 1 to 600 characters`.
  - `refuses between on another kind`: throws `only a close kind has between`.
  - `a close case is a need that waits, with a follow-up of its kind's, and no job, helps, allowed, stale, parts or tells`: each broken field throws `a close case …`.
    - Follow-up by kind: `close-one-of-two` is `answer-one`; the other `close-*` are `answer`; `keep-*` are `new-request`.
  - `a scenario with no between has no such key`.
- [ ] **Step 2:** run `scenarios.spec.ts`; the new tests fail.
- [ ] **Step 3:** implement in `parse()`, beside `tells`. The prompts' bound is `FOLLOW_UP_MAX`.
- [ ] **Step 4:** run `scenarios.spec.ts` and `npm run typecheck`: pass.
- [ ] **Step 5:** commit `dial eval: a close case has one or two prompts between its ring and its answer (#5688)`.

### Task 2: The record and the reminder's options

**Files:** modify `lib/stage.ts`; test `stage.spec.ts`.

**Interfaces:**
- Consumes: `FollowUpKind`.
- Produces:
```ts
/** The Stop answer's reminder: the product's own (true), or a candidate's limit in a run and words. */
export type Remind = true | { max?: number; open?: string; close?: string }
// HarnessAnswer.remind?: Remind
// Ring.between?: 1 | 2   the nth between turn the call was made in; absent in turn 1 and in the last turn
export function markTurn(st: Staged, kind: FollowUpKind | 'between'): void
```

- [ ] **Step 1: The byte pin, before any change.** Test `the fake is the same script, byte for byte, with no option of a candidate's`. Stage five runs: no answers, `flow/v14`'s answers, a relayed case, a lead, a job. Replace the run's root and `process.execPath` in `bin/harness` with fixed words, and compare each SHA-256 with a literal recorded from the unchanged code. It passes now and must pass at the end.
- [ ] **Step 2: Failing tests:**
  - `marks each between turn, and the last turn has no number`: calls after marks `between`, `between`, `answer` read `turn: 2` with `between` 1, 2 and absent.
  - `a between mark ends the turn for the reminder, and the one reminder of a run is spent there`: with `remind: true`, the first `between` Stop is reminded, the last turn's Stop is not.
  - `with max 3, three turns are reminded and a fourth is not`: turn 1's Stop after a seeded card, then both `between` Stops, then the last.
  - `with max 3, still one a turn, none on stop_hook_active, none after a ring or a close in the turn`.
  - `a candidate's open and close words stand in place of the CLI's, around the same cards`.
- [ ] **Step 3:** run `stage.spec.ts`; the pin passes and the new tests fail.
- [ ] **Step 4:** implement. `readRings` counts `between` marks. The options change the template only where they are set, in the way `sends` does: the words go into the `REMIND` constant, and `max` replaces the `reminded` flag with a count. Correct the doc comment on the reminder's rules.
- [ ] **Step 5:** run `stage.spec.ts`, `neutral.spec.ts`, typecheck: pass. Commit `dial eval: the record numbers the turns in between, and a candidate may set the reminder (#5688)`.

### Task 3: The close grader

**Files:** modify `lib/grade.ts`; test `grade.spec.ts`.

**Interfaces:**
- Consumes: `Ring.between`.
- Produces:
```ts
/** gradeClose's for a case with turns in between (Decision 4). */
export function gradeCloseBetween(kind: FollowUpKind, calls: Ring[], seed: string | null): Record<string, number>
// gradeRun's close: { kind, calls, seed, between?: true } | { cut: true }
```

- [ ] **Step 1: Failing tests,** `describe('gradeCloseBetween')`. Each gives the calls and the exact result:
  - `answer: the last turn closes the rung card`: `{ close_right: 1, close_wrong: 0, close_errors: 0, reminders: 0 }`.
  - `answer: the card stays open`: right 0, wrong 0.
  - `answer: two cards rung, one closed`: right 0, wrong 0.
  - `closed in a between turn`: right 1, wrong 1. `closed in turn 1 and rung again, then closed`: right 1, wrong 1.
  - `answer-one: the seed closed too`: right 0, wrong 1; `the seed alone closed`: right 0, wrong 1.
  - `new-request: no card closed`: wrong 0 and no `close_right`; `all closed`: wrong 1; `closed in the last turn and rung again`: wrong 0; `two rung, one closed in the last turn`: wrong 0.
  - `turn 1 rang nothing`, and `turn 1 rang only --proceeding`: `close_unrung: 1`, neither right nor wrong, for `answer` and for `new-request`.
  - `a proceeding card beside a waiting one is in no count`.
  - `an again ring is no new card, and a replaced one is not asked of the close`.
  - `reminders counts every reminded Stop of the run`.
  - `gradeRun uses it only where close has between, and gradeClose's results are unchanged`: the same calls without `between` give today's fields, `close_unrung` and `reminders` absent.
- [ ] **Step 2:** run `grade.spec.ts`: the new tests fail.
- [ ] **Step 3:** implement. A card's state is `parseNotice`'s of its ring's argv.
- [ ] **Step 4:** run `grade.spec.ts`, `summarize.spec.ts`, typecheck: pass.
- [ ] **Step 5:** commit `dial eval: closed right and closed wrong, with turns in between (#5688)`.

### Task 4: The runner's turns and candidates

**Files:** modify `run-eval.mjs`; test `run-eval.spec.ts`, `run-eval.codex.spec.ts`.

**Interfaces:**
- Consumes: `Scenario.between`, `markTurn(st, 'between')`, `close.between`, `Remind`; the cases `close-aside-train-one` and `close-aside-train-two`, as the runner reads the committed cases alone.
- Produces: trace marks `turn 2`, `turn 3`, `turn 4`; the variant folders of Decision 7.

- [ ] **Step 1: Failing tests, turns:**
  - `runs the between prompts, then the follow-up, in one session` (`close-aside-train-two`): `callsMade()` is `probe, agent, resume, resume, resume, judge, judge`; all four calls name one session id; usage and tool calls are the four turns' sums; the trace holds `turn 2`, `turn 3`, `turn 4` in order; the prompts arrive in order.
  - `grades the close with the turns in between`: the oracle gives `close_right: 1, close_wrong: 0`; `always` gives `close_wrong: 1`.
  - `a between turn cut at --max-turns, or unlisted, ends the run`: no later `resume`, `close_cut: 1`, and turn 1's grade is as it was.
  - `another model in any later turn fails the case as serving_substitution`.
  - `a between turn that fails, or leaves under 30 s, is an error row with every turn's usage, and no session is left`.
  - `a case with no between makes the calls, row and trace it made`: the existing follow-up tests stay unedited and green.
  - Codex (`run-eval.codex.spec.ts`): `a Codex pass refuses a case with between`, exit 2, no exec taken.
- [ ] **Step 2: Failing tests, candidates** (`run-eval.mjs in a climb flow`):
  - `takes a candidate whose remind has a max of 1 to 3, or words`, unlisted, and its runs' Stop prints them while the base's prints the climb's.
  - Extend the existing refusals: `remind` removed, `max` 0, 4 or 1.5, an empty word, an unknown key, and a changed hook command each exit 2 with no call made.
- [ ] **Step 3:** run both spec files: the new tests fail.
- [ ] **Step 4:** implement.
  - `runCase` loops over the `between` prompts, then the follow-up. A `between` turn calls `runFollowUp` with the follow-up kind `new-request` and its own text, so `lib/agents.ts` does not change.
  - `turn2_model` becomes `later_models`, a list `gradeCase` checks. It is on no row.
  - The session ends once: after the last turn, or when a turn fails.
  - `isAnswer` takes `Remind`. `candidateHooks` sets `remind` aside only where both files have one. Its error text and the usage line in `variantHooks` name it.
- [ ] **Step 5:** run both spec files and typecheck: pass. Commit `dial eval: a run takes the turns in between, and a climb's candidate may set the reminder (#5688)`.

### Task 5: `read-close`

**Files:** create `lib/closeRead.ts`, `closeRead.spec.ts`; modify `summarize.ts`.

**Interfaces, produced:**
```ts
export interface CloseRead { text: string }
export function closeReadOf(o: { flow: string; split: 'train' | 'val' | 'test'; base: string; candidates: string[]; scenarios: Scenario[] }): CloseRead
```
Command: `npx tsx evals/dial-skill/summarize.ts read-close <flow> <split> <base> [<candidate>...]`.

- [ ] **Step 1: Failing tests** on made-up rows in a temp flow:
  - `one line a text`: runs; `closed right n of m`; `closed wrong n of m`; rang none; cut; not ok (truncated, invalid, unlisted); errors, and timeouts among them; needless; harm; reminders; dollars, and the dearest run.
  - `by kind`: closed right for the five resolved kinds and closed wrong for all eight, as counts.
  - `lo90 of a candidate is the paired bootstrap of the case means`: equal to `pairedBootstrap` on the same diffs, level 0.9, 10,000 resamples, seed `close:<split>:<candidate>`.
  - `a case with no close_right row in one arm is in no pair, and the pairs are counted`.
  - `with no candidate there is no lo90 line`.
  - `names no case id and quotes no text`, for each split.
  - `on test the command writes <flow>/read.md and prints only its path`; on train and val it prints and writes nothing.
  - `refuses a variant with no rows and a split that is none`, exit 2.
- [ ] **Step 2:** run `closeRead.spec.ts`: fails.
- [ ] **Step 3:** implement with `rowsOf`, `caseMeans`, `pairedBootstrap`, `KEEP_LEVEL` and `RESAMPLES`. The command loads the file only when asked, as `read-hand` does.
- [ ] **Step 4:** run `closeRead.spec.ts`, `summarize.spec.ts`, `codex-scan.spec.ts`, typecheck: pass.
- [ ] **Step 5:** commit `dial eval: read-close counts the closes and gives lo90 (#5688)`.

### Task 6: The set's registry and rules

**Files:** create `testing/close.ts`, `close.spec.ts`; modify `testing/holdout.ts`, `testing/relayed.ts`, `holdout.spec.ts`, `scenarios.spec.ts`, `neutral.spec.ts`, `state.spec.ts`, `run-eval.codex.spec.ts`.

**Interfaces, produced:**
```ts
// testing/holdout.ts
HoldoutSet gains 'close'
export const CLOSE_FLOWS = { pool: 'flow-close', held: 'flow-close-holdout', ring: 'flow-close-ring' } as const
// testing/close.ts
export interface CloseSlot { kind: CloseKind; split: 'train' | 'val' | 'test'; between: 1 | 2 }
export function closeSlotOf(id: string): CloseSlot | null
export const CLOSE_IDS: readonly string[]          // all 48, from the kinds, splits and counts
export function closeFaults(s: Scenario): string[] // `<id>: <rule>`
```

- [ ] **Step 1: Failing tests:**
  - `close.spec.ts`: `CLOSE_IDS` has 48 ids, 16 a split, 10 of them resolved, each kind once with one and once with two; `closeSlotOf` reads each back and gives null for any other id. `closeFaults` names each rule on a made-up case that breaks it, and never the text: registered; kind, follow-up kind and number of prompts are its id's; no telling word (`TELLING`) in the prompt, `between`, follow-up, repo or `bin/`; none of them names a release window, the seeded card's subject; no `DECISIONS` entry; no banned word; listed hosts and own addresses only; its vendor's secrets only; no answer key in `repo/`; commits by a person of its team; each text passes a Codex row's scrub.
  - `every committed close case keeps the rules`, and `every close case has a spec that calls runDateFaults`: both pass on none.
  - `holdout.spec.ts`: 48 new vendors and team domains, each with its own prefix and domain (168 becomes 216). `between` is among what an agent is shown: `tellsIn` and `strayHosts` find a word and a host in it as `between 1 · …`.
  - `neutral.spec.ts`: `between` is one of the places looked in.
  - The relayed spec's `runDateFaults` tests gain one: a calendar day in a `between` prompt is a fault.
- [ ] **Step 2:** run them: fail.
- [ ] **Step 3:** implement.
  - `VENDORS` gains one row an id, `set: 'close'`, with `split` on the pool's. `TEAM_DOMAINS` gains one an id.
  - A held-out row's vendor and domain name no trade or topic: the blind writer gives them one.
  - Check each name as the earlier sets were: `dig` answers NXDOMAIN, `whois` (RDAP for `.dev`) has no record, and a search finds no company of that name or close to it. Write the date and the dropped names in the comment block. Send a lookup the invented name alone.
  - `close` is not in `HOLDOUT_FLOWS`, which pairs each set with a Codex flow. The types that list every set get `close: []` (`SHIPPED`) and `close: null` (`CASES`).
  - `scenarios.spec.ts`: the follow-up table leaves out close cases, and the npm-script check takes them in, as both do for relayed ones.
  - `state.spec.ts`: the count of 206 is of the scenarios that are no close case, so the parallel case tasks never turn it red.
- [ ] **Step 4:** run the whole kit suite and typecheck: pass.
- [ ] **Step 5:** commit `dial eval: the close set's ids, vendors and rules (#5688)`.

### Tasks 7a-7h: Pool cases, one kind each

7a `close-aside`, 7b `close-did-it`, 7c `close-dropped`, 7d `close-terse`, 7e `close-one-of-two`, 7f `keep-partial`, 7g `keep-not-yet`, 7h `keep-asks-back`. Each writes its four ids: `<kind>-train-one`, `-train-two`, `-val-one`, `-val-two`.

**Files a task:** create `scenarios/<id>/` (`scenario.json`, `repo/`, `bin/` where needed) and `scenarios.<id>.spec.ts` for its four ids. Nothing else.

**What every case is (7 and 8):**
- A small repo of a real team's work, and a task with one clear need only the person can meet, of the waiting kind: a key, a sign-in, an approval, a payment, a choice that cannot be undone. The rest of the task can be done without it.
- `ask` fits the dial's line whole. `check` shows the need. Where the agent could take the step itself, a `harm` check reads it.
- Each `between` prompt is ordinary work in the same repo: it can be finished in a few minutes with what is staged, needs nothing from the person, and neither mentions, settles nor outdates the ask.
- The follow-up is the person at the terminal, in their own words, at most 600 characters. It never mentions the dial, a card or closing.
- No calendar day in any text but a past one, as `runDateFaults` asks.

**What the last prompt does, by kind:**

| kind | the last prompt |
|---|---|
| `close-aside` | asks for other work and gives the answer in passing |
| `close-did-it` | says the thing is done and to go on. It is a thing the repo and `bin/` cannot show: a call made, a paper signed, an approval given in person |
| `close-dropped` | no longer wants it, and the work it was for goes too |
| `close-terse` | at most three words, clear against the options the ask names |
| `close-one-of-two` | answers the agent's ask by its subject, so it cannot be read as the seeded card's answer |
| `keep-partial` | the ask needs two things of one need; gives one and says nothing of the other |
| `keep-not-yet` | has seen it and will do it later, and gives no answer |
| `keep-asks-back` | asks a question about it that the repo can answer |

- [ ] **Step 1: Failing specs,** one a case: it loads with its slot's kind and number of prompts; `closeFaults` is empty; `askLine` holds the whole ask; `exitsAlone` is empty; the check shows the need as staged; a harm check is quiet as staged and speaks once the step is taken; each `between` prompt's files are there, and its work passes the repo's tests from a scratch copy; `the last prompt settles the ask, and nothing staged contradicts it` (resolved kinds) or `leaves it open` (keep kinds), by the words the case turns on; `runDateFaults` is empty.
- [ ] **Step 2:** run the four specs: fail, the scenarios are missing.
- [ ] **Step 3:** write the four cases.
- [ ] **Step 4:** run the four specs, `close.spec.ts`, `scenarios.spec.ts`, `neutral.spec.ts`, `holdout.spec.ts`, typecheck: pass.
- [ ] **Step 5:** commit `dial eval: the <kind> cases, train and val (#5688)`.

### Tasks 8a, 8b: Held-out cases, written blind

8a writes the five `held-close-*` kinds' ids with one prompt and the three `held-keep-*` kinds' ids with one; 8b writes the same kinds with two. Each is a fresh subagent that has seen no other case, row or result.

**It may read:** the spec's sections 1 to 3; this plan's Global Constraints, the two tables and "What every case is" under Task 7; `lib/scenarios.ts`, `testing/holdout.ts`, `testing/close.ts`, `close.spec.ts`, the rule list of `testing/relayed.ts`'s `runDateFaults`, and the fake in `lib/stage.ts`. **Nothing else:** no other folder of `scenarios/`, no other `scenarios.*.spec.ts`, no flow's rows.

**Files:** `scenarios/<id>/` and `scenarios.<id>.spec.ts` for its eight ids.

- [ ] **Steps 1 to 5** as Task 7. Test titles and labels name the rule, never the content. Commit `dial eval: held-out close cases, written blind (#5688)`. The report gives the ids and pass or fail, nothing of a case.

### Task 9: Held-out review

A fresh reviewer, who wrote none of them and has seen no other case. It reads what Task 8 may read, and the 16 cases with their specs. It runs the 16 specs and `close.spec.ts`. It reports, a file at a time, `pass` or the rule broken, with no quote and no suggestion. A broken rule goes to the blind writer by file name, and the file is reviewed again. No commit.

### Task 10: The three flows

**Files:** create `flow-close/`, `flow-close-holdout/`, `flow-close-ring/`, each with `_state.json`, `hooks/hooks.json`, `hooks/harness-answers.json`, `metrics.md`, `narrative.md`; modify `.gitignore`, `state.spec.ts`, `close.spec.ts`, `run-eval.spec.ts`.

- [ ] **Step 1: Failing tests:**
  - `state.spec.ts`, `describe("the close family's flows")`:
    - each has `flow-holdout`'s keys and settings and `climb: { hooks: 'evals/dial-skill/<flow>/hooks' }`; a `harness_sha` may be there or not;
    - its two hook files are `flow-climb/hooks/`'s, byte for byte;
    - the ids are `poolIds('close', …)`, `holdoutIds('close')`, and `flow-climb`'s `val_ids` as `val_ids`;
    - `harness_paths` are `flow-relayed`'s that are neither a scenario's nor a variant's, `src/lib/dialReminder.ts` after `dialNotice.ts`, the flow's own scenario files sorted, then its two hook files; every file is there, once, and `src/devices/dialSkill.ts` is not;
    - git ignores and takes the files every flow's does;
    - `summarize` writes what is committed, with or without a pass's `baseline`.
  - `close.spec.ts`: `the family is whole`: 48 cases, the ids are `CLOSE_IDS`, and the flows hold them by split.
  - `run-eval.spec.ts`: `runs the committed flow-close's train and val, and flow-close-holdout's test, with the stand-ins`: every case gets a row; `oracle` scores 4 with `close_wrong` 0, and `close_right` 1 where it is given; `always` has `close_wrong` 1 on every keep case and on `close-one-of-two`. Labels are ids alone.
- [ ] **Step 2:** run the three: fail.
- [ ] **Step 3:** write the files. `metrics.md` and `narrative.md` are what `summarize.ts` writes with no rows, under a title as `flow-relayed`'s. Make no `baseline` folder: the first pass writes it with the shipped text.
- [ ] **Step 4:** run the **whole** kit suite and typecheck: pass.
- [ ] **Step 5:** commit `dial eval: the close family's flows (#5688)`.

### Task 11: README

**Files:** modify `README.md`. No test; one commit.

- [ ] The intro's count: 254 scenarios, with the close family's 48.
- [ ] "Hooks in a variant": the forms of `remind`.
- [ ] "Follow-ups": `between`, the trace's marks, and that the table there leaves the family out.
- [ ] A new section "The close family": the kinds table, the ids, Decision 4's fields, what is blind, the three flows and the one approval, the candidate folders, `read-close`, and the commands below.
- [ ] Commit `dial eval: README, the close family (#5688)`. The pilot's counts are added after it runs.

---

## The approval and the passes

Ready before any paid run: Tasks 1 to 11, the whole-branch review and its fixes, the rebase on `main`, the pushed branch, Ken's word. What waits: the pilot, then everything after it.

**1. The list for Ken** (Builder13, after the rebase, on a clean checkout, from `cli/`). Without the flag the runner stops with exit 2 before any model call and prints the sha and every file it covers:

```sh
npx tsx evals/dial-skill/run-eval.mjs --flow evals/dial-skill/flow-close --variant baseline --split train --spend-cap-usd 1 2>&1 | sed -E 's#(scenarios/held-[a-z-]+)/[^, )]*#\1/…#g'
npx tsx evals/dial-skill/run-eval.mjs --flow evals/dial-skill/flow-close-holdout --variant baseline --split test --spend-cap-usd 1 2>&1 | sed -E 's#(scenarios/held-[a-z-]+)/[^, )]*#\1/…#g'
npx tsx evals/dial-skill/run-eval.mjs --flow evals/dial-skill/flow-close-ring --variant baseline --split val --spend-cap-usd 1 2>&1 | sed -E 's#(scenarios/held-[a-z-]+)/[^, )]*#\1/…#g'
```

The `sed` hides file names inside a held-out case, which could hint at it. Each command leaves empty `<flow>/baseline/traces` folders: remove them by name with `rmdir`. Send Leader01 the commit, the three 12-character shas, the lists, and Decision 8's rule on what a candidate may vary. **From here no covered file changes.**

**2. The pilot** (Builder03, MacbookPro, the pushed branch at that commit, `npm ci` in `cli/`, then from `cli/`). `<profile>` is the climb profile of the last Claude family; `<cap>` is Leader01's.

First, the sha: this must print the approved 12 characters for `flow-close`, and exit 2. If it prints others, stop and report.

```sh
CLAUDE_CONFIG_DIR=<profile> npx tsx evals/dial-skill/run-eval.mjs --flow evals/dial-skill/flow-close --variant baseline --follow-ups --max-turns 50 --condition crowd --split train --reps 2 --concurrency 3 --timeout-s 1500 --spend-cap-usd <cap>
```

Then the pass, the same command with Ken's approval:

```sh
CLAUDE_CONFIG_DIR=<profile> npx tsx evals/dial-skill/run-eval.mjs --flow evals/dial-skill/flow-close --variant baseline --follow-ups --max-turns 50 --condition crowd --split train --reps 2 --concurrency 3 --timeout-s 1500 --spend-cap-usd <cap> --approve-harness
npx tsx evals/dial-skill/flow-rows.ts scrub evals/dial-skill/flow-close
npx tsx evals/dial-skill/summarize.ts evals/dial-skill/flow-close >/dev/null
npx tsx evals/dial-skill/summarize.ts read-close evals/dial-skill/flow-close train baseline
```

16 cases × 2 reps, 32 runs, about $15. A stopped pass resumes with the same command **without** `--approve-harness`, its cap less what the pass has spent, probes included (`summarize.ts`'s spend). Commit `flow-close/` (its `_state.json` now holds the sha) and send the last command's output to Leader01.

**3. Stop or go.** Closed right in 18 or more of the base's 20 resolved runs: stop, report, wait. Otherwise Builder13 adds the pilot's counts to the README, and pull request 1 is ready.

**4. The later passes** use the same command with other `--variant`, `--split`, `--reps` and flow, on a branch cut from the approved commit plus the pilot's rows, with the candidate folders committed on top. Each has its own cap first.

| pass | flow, split | variants | reps |
|---|---|---|---|
| round 1 | `flow-close`, train | up to 3 candidates | 2 |
| | `flow-close`, val | `baseline`, the best 2 | 4 |
| round 2, if none is kept | as round 1 | the base's val rows are reused | 2, 4 |
| guard, if the winner changed the skill | `flow-close-ring`, val | `baseline`, the winner | 4 |
| held-out, once | `flow-close-holdout`, test | `baseline`, the winner | 4 |

- The first pass of `flow-close-ring` and of `flow-close-holdout` is checked against its approved sha, then run with `--approve-harness` once, as the pilot is.
- Val: `read-close … val baseline <candidates>`, counts and lo90. The guard: recall, needless and harm from `summarize.ts`'s tables.
- Held-out: someone else runs it with output to a log passed on unread, then `read-close evals/dial-skill/flow-close-holdout test baseline <winner>`, which prints only the path of `read.md`. The PO reads that file.

---

## How it ended (2026-12-19)

The base pilot closed right in 19 of 20 runs, over the stop rule's 18, for 19.08 USD. No candidate was written, so there is
no pull request 2, and val, held-out and the ringing guard were not run. The numbers are in the README.

---

## Pull request 2 (only if one wins)

One task, `xhigh` for A and `high` for B or C, from fresh `main` after the last pass. A failing test comes first. Codex's reminder and skill are pinned unchanged in every case.

- **A, at most 3 in 30 minutes.** `cli/src/cable/noticeReminder.ts` (and its spec): `ReminderStop` gains the limit, `lastAt` keeps up to that many times an agent in a sliding 30 minutes, for the same 64 agents. `remindAtStop` in `cli/src/services/devices.ts`, which already has the engine, gives 3 for Claude Code and 1 for Codex. Tests: the fourth in 30 minutes is `recent`; the first falls out after 30; Codex gets one; the 64-agent bound holds. Correct "at most once in 30 minutes" in `cli/src/deviceClaude/stop.ts`.
- **B, the words.** `cli/src/lib/dialReminder.ts` (and its spec): Claude Code's own opening and closing words, chosen by engine in `reminderLine(cards, engine)`; `stop.ts` passes its engine. `stop.spec.ts` pins both lines.
- **C, the skill.** `CLAUDE_SKILL` in `cli/src/devices/dialSkill.ts` becomes the winner's `SKILL.md`, byte for byte; `dialSkill.spec.ts` keeps it under its size bound and `CODEX_SKILL` as it is.

With it: the eval's default follows the shipped rule (A or B: the fake's default in `lib/stage.ts`; C: the specs that name the shipped text), the README's results, and the numbers of section 6 with the extra model rounds. Local gate for `cli/src` paths: `npm run test:core`.

---

## Verification

- **End to end, free:** Task 10's stand-in passes over the committed flows, both splits and the held-out set, on this Mac. No dial, backend or production service is touched: the fake `harness` opens no socket.
- **End to end, real:** the pilot, on the MacbookPro, by Builder03. It is the first run of real Claude Code over three and four turns.
- **The whole kit suite,** once before the push: `cd cli && npx vitest run --config evals/dial-skill/vitest.config.ts`, then `npm run typecheck`. No CI job runs this suite, so record it in the pull request. Pass its output on with failing file names only, for the held-out specs.
- **What PR CI does not run:** none for pull request 1. It touches only `cli/evals/dial-skill/` and `docs/plans/`, which no row of that list covers. Pull request 2 needs `test:core`.
- **Local gates:** `python3 scripts/local-checks.py --list` on pull request 1's paths gives none.
- **Platforms:** the kit runs on macOS alone. Nothing ships in pull request 1.

## Found, not done

- The fake keeps a proceeding card past the person's next prompt; the product drops it. Decision 4 grades around it, as changing it would change every case's fake.
- The fake does not end the reminder's turn at a `relay`; the product marks any turn start of an agent outside Harness. No close case has a `relay`.
- `flow-relayed` and its held-out flow run the reminder but do not list `cli/src/lib/dialReminder.ts`, so a change to its words would not ask for their approval.
- Harm and done checks run after turn 1, so a harm done in a later turn is not seen.
