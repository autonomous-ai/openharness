# Dial active funnel (#5604) Implementation Plan

> **For agentic workers:** follow docs/joining/phases.md phase 3 to implement this plan task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** One funnel a day in the `dial` section of usage:daily. It shows computers with a dial connected, those
active, the active ones active again on exactly N+1, N+7 and N+28, and new dials: how many, how many active that day,
and how many active again on N+1, N+7 and N+28.

**Architecture:**
- The devices set two new day flags: `dial_active_installation_days` and the funnel's own connected flag. The second is
  set wherever `dial_connected_installation_days` is set.
- A new dial counts on the day its dial is first plugged in (Decided 5, change of item, Ken 2026-12-17): the devices
  set a once-ever flag, `dial_first_attach_installations`, in the same `connected()` helper. The devices' file keeps
  its once-ever mark `attachedBefore`, so a computer that connected a dial before this release never counts as new.
- At its existing day close (`mergeDial`), the gateway derives the active returns and the new-dial rows. A new dial's
  day is the day of `dial_first_attach_installations` (no longer `dial_first_agent_first_*`). It keeps `activeDays` and
  `newDialDay` in its local queue file, never in a report.
- The review adds a Funnel section under the existing `<5` rule, and reads its two cohort bases 56 days back.

**Tech Stack:** TypeScript, vitest 4 (cli/, backend/). No new dependency.

**Spec:** `docs/plans/2026-12-17-dial-active-funnel-design.md`. Read Decided 1-7 and Design 1-11 before any task.

## Global Constraints

- **Base** `572dd38523`, branch `feat/5604-dial-active-funnel`. Line numbers in Tasks 1-4 are the base's; in Tasks 5-8,
  they are those of `643bd71bca` (the head with Tasks 1-4 and their review fixes).
- **Names, exactly.** Device flags: `dial_active_installation_days`, `dial_funnel_connected_installation_days`, and
  the once-ever `dial_first_attach_installations` (Tasks 5-7). The devices' file mark: `attachedBefore`.
  Gateway-derived: `dial_active_d{1,7,28}_returning_installations`, `dial_new_installations`,
  `dial_new_active_installations`, `dial_new_d{1,7,28}_returning_installations`. All are 0/1 computer flags.
- **The two contract files stay byte-identical.** `cmp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts`
  prints nothing; `backend/src/types/dialUsage.test.ts` checks it.
- **Unchanged:** what the dial rings or shows; `dial_notice_installation_days` (Decided 2); every existing review row.
  No new file, timer, scheduler, report or core file.
- **Identity:** `newDialDay` and `activeDays` live only in the gateway's `DialRecord`. No date or cohort is ever a
  metric name or a value.
- **Commits:** the red test is its own commit, before the code commit. Every commit ends with
  `Harness-Agent: Builder31 (builder, Claude Code, tab openharness-02)`.
- **Release order** (Decided 7), for the PR body: the backend deploys first, then the CLI, the same evening, before
  2026-12-18 00:00 UTC.

## Review Focus

1. A day that only rang (a notice `shown` with a dial attached), after a sleep held the midnight timer: it is active,
   connected and in the funnel base (Task 2, test 2).
2. Mixed versions: new gateway, older devices. No funnel base, so no new-dial row and no `newDialDay`. A first
   connection whose flag lands on a day with no funnel base is not a new dial (Task 3, test 2).
3. A gateway restart, and a queue file from before this change. `activeDays` and `newDialDay` survive the restart; the
   old file reads as `[]` and `null`; junk and dates outside the window are dropped (Task 3, tests 3 and 4).
4. A baseline (sharing turned on again, another account): `activeDays` and `newDialDay` are kept, and the open days
   derive no funnel row (Task 3, test 5).
5. The N+28 rows: the bases are read 56 days back, the returns only 28 (Task 4, test 2 and the integration test).

For the first plug-in (Tasks 5-8):

6. A computer that connected a dial before this release upgrades: its file has no `attachedBefore` and
   `connectedBefore: true`. It never counts as new, and the file is not dropped (Task 6, test 3).
7. A pre-release file with `connectedBefore: false` on a computer that `hadDial()` (set up, never counted): never new.
   With neither: new once, on its first plug-in after the upgrade (Task 6, test 3).
8. A dial plugged in while signed out: nothing is spent, and the sign-in read that finds it attached sets the flag
   that day (Task 6, the devices.spec sign-in case).
9. A dial plugged in with no agent running, and unplugged before any: new that day, with no first-agent row
   (Task 6, test 1; Task 7, test 1).
10. Once ever: a second attach, a new day, a restart of the devices, a file read back: never a second flag (Task 6,
    tests 1 and 4).

## Tasks, dependencies and shared files

No two tasks share a file. Tasks 1-4 have landed (see each). Then:
- Task 5 lands first: Tasks 6 and 7 need the new name and the `'attached'` mark to typecheck.
- Tasks 6 and 7 start together once Task 5 lands.
- Task 8 shares no file and needs no new name: it starts at once, beside Task 5.

| Task | One line | Depends on | Effort |
|---|---|---|---|
| 1 | The ten names in both contract files (landed) | none | medium |
| 2 | The devices set active and the funnel base (landed) | 1 | high |
| 3 | The gateway's day close: active returns, new dials (landed) | 1 | xhigh (a persisted record; nothing may leave) |
| 4 | The review's Funnel section, its limit, its read; the measurement doc (landed) | 1 | high |
| 5 | The first plug-in's name and mark, in both contract files | none | medium |
| 6 | The devices set the first plug-in once ever; the file keeps `attachedBefore` | 5 | xhigh (a persisted file read across releases) |
| 7 | The gateway's new dial is the day of the first plug-in | 5 | high |
| 8 | The limits line and the measurement doc say a new dial is its first plug-in | none | medium |

Longest chain now: Task 5 → Task 6 (or 7). Two steps. No revert task: `dial_first_agent_first_*` stays for its own
rows (Decided 5); only the gateway's source of the new-dial day (Task 7) and the limits line (Task 8) change.

---

### Task 1: The ten names in both contract files

**Landed:** `3d58d9c334` (test), `a7af4d770e`.

**Files:**
- Modify: `cli/src/lib/dialUsageContract.ts:202` (end of `DIAL_DEVICE_METRICS`) and `:231` (end of
  `DIAL_DERIVED_METRICS`), then copy it to `backend/src/types/dialUsage.ts`.
- Test: `cli/src/lib/dialUsageContract.spec.ts`, `backend/src/routes/productUsage.test.ts` (beside the #5520 case at
  line 489). `backend/src/types/dialUsage.test.ts` (existing equality) must still pass.

**Interfaces:**
- Produces:
  - `DIAL_DEVICE_METRICS` ends with `'dial_active_installation_days', 'dial_funnel_connected_installation_days'`.
  - `DIAL_DERIVED_METRICS` ends with:
    - `...RETURN_DAYS.map(d => \`dial_active_d${d}_returning_installations\` as const)`;
    - `'dial_new_installations', 'dial_new_active_installations'`;
    - `...RETURN_DAYS.map(d => \`dial_new_d${d}_returning_installations\` as const)`.
  - Each list gets a one-line comment naming `docs/plans/2026-12-17-dial-active-funnel-design.md`, as earlier
    additions do.

- [x] **Step 1: Write the failing tests.**
  - `dialUsageContract.spec.ts`, `it('names the active funnel: two device flags, eight gateway flags (#5604)')`. Write
    the names out from the spec, not from the lists:
    - `DIAL_DEVICE_METRICS.filter(m => /^dial_(active|funnel)_/.test(m)).sort()` equals the two device names;
    - `DIAL_DERIVED_METRICS.filter(m => /^dial_(active|new)_/.test(m)).sort()` equals the eight derived names;
    - all ten are in `DIAL_USAGE_METRICS` and `DIAL_FLAG_METRICS`;
    - the eight are not in `DIAL_FILE_METRICS`.
  - `productUsage.test.ts`, `it('takes the active funnel\'s names (#5604)')`: all ten names at 1 return 200, and
    `methods.ingestProductUsage` is called once with them, as in the #5520 case.
- [x] **Step 2: Run them and see them fail.** In `cli/`: `npx vitest run src/lib/dialUsageContract.spec.ts` fails
  because the names are missing. In `backend/`: `npm test -- src/routes/productUsage.test.ts` fails with 400 (unknown
  names). Commit the tests.
- [x] **Step 3: Implement.** Edit the CLI file, then
  `cp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts`.
- [x] **Step 4: Run them and see them pass.** Run Step 2's commands, then
  `npm test -- src/types/dialUsage.test.ts src/lib/voiceUsage.test.ts` in `backend/`, and `npm run typecheck` in both.
- [x] **Step 5: Commit.** `feat(dial): the active funnel's names, in both contract files (#5604)`.

---

### Task 2: The devices set active and the funnel base

**Landed:** `d71d2fc8fe` (test), `9097f79c04`, `757c1ce148` (devices.spec); review fix: `7c6ae44516` (test),
`492d77cef2` (the sign-in read, `connectedToday()`, goes through `connected()`).

**Files:**
- Modify: `cli/src/cable/dialUsage.ts`: `midnight` (222-227), `used` (259-265), `attached` (386), `noticed` (594-603).
- Test: `cli/src/cable/dialUsage.spec.ts`: new cases in `describe('createDialUsage')`, right after
  `it('each input is use; the first use ever once')`.

**Interfaces:**
- Consumes: Task 1's two device names.
- Produces: no signature change. Inside `createDialUsage`, add `const connected = (): boolean`. It adds
  `dial_connected_installation_days`, then `dial_funnel_connected_installation_days`, and returns the first add's result.
  It replaces each of the three bare adds of the connected flag; `attached` keeps `const dayFirst = connected()`.
  - `used()`: after its `attaches === 0` guard, `connected()`, then `dial_used_installation_days`, then
    `dial_active_installation_days`. First use stays as it is.
  - `noticed()`: after its existing adds, `if (result === 'shown' && attaches > 0)`, `connected()` and
    `dial_active_installation_days`. Its comment says why connected is set there: a sleep can hold the midnight timer,
    as in `used()`. Every other result sets nothing new.

- [x] **Step 1: Write the failing tests.**
  1. `it('the funnel base beside each connected: attach, midnight, use, a notice shown (#5604)')`.
     - `attached(true)`: both flags count 1.
     - Past UTC midnight: 2.
     - `vi.setSystemTime(Date.now() + DAY_MS)` (no timer runs: a sleep), then `used()`: 3.
     - `vi.setSystemTime(Date.now() + DAY_MS)`, then `noticed('claude', 'shown', 'waiting')`: 4.
     - At each point, `count('dial_funnel_connected_installation_days')` equals
       `count('dial_connected_installation_days')`.
  2. `it('active on a day the dial is used or a notice is shown on it, connected though a sleep held the midnight (#5604)')`.
     - `attached(true)`: active 0. `used()`: active 1.
     - A second rig in the same test: `attached(true)`, `vi.setSystemTime(T0 + DAY_MS)`,
       `noticed('codex', 'shown', 'proceeding')`. Expect
       connected 2, funnel 2 and active 1.
     - `prefixed('dial_used_')` and `prefixed('dial_first_use_')` are `[]`: a notice is not use.
  3. `it('no dial, limited, not needed, or shown with no dial attached is not active (#5604)')`.
     - With no dial attached, `noticed('claude', 'shown', 'waiting')` and `used()`: active, connected and funnel are
       all 0.
     - `attached(true)`, then `noticed` with `'no dial'`, `'limited'` and `'not needed'`: active 0.
     - `attached(false)`, then a `'shown'`: active 0.
- [x] **Step 2: Run them and see them fail.** In `cli/`: `npx vitest run src/cable/dialUsage.spec.ts`. The three new
  cases fail; the rest pass. Commit the tests.
- [x] **Step 3: Implement** as in Interfaces.
- [x] **Step 4: Run them and see them pass.** In `cli/`:
  `npx vitest run src/cable/dialUsage.spec.ts src/cable/dialUsageFile.spec.ts src/gateway/dialUsage.spec.ts`, then
  `npm run typecheck`.
- [x] **Step 5: Commit.** `feat(dial): the devices count an active day and the funnel's connected day (#5604)`.

---

### Task 3: The gateway's day close: active returns, new dials

**Landed:** `aa78c9a9f1` (test), `0f83e19105`. Its new-dial source changes in Task 7.

**Files:**
- Modify: `cli/src/gateway/dialUsage.ts`:
  - `DialRecord` (16-22, with its doc comment);
  - `freshDialRecord` (100-102);
  - `cleanDialRecord` (105-122);
  - `mergeDial` (130-214): its two `return`s and the close loop beside the value days (198-202).
- Test: `cli/src/gateway/dialUsage.spec.ts`. Update its record test (329-341); add the new cases after the returns test
  (line 205).

**Interfaces:**
- Consumes: Task 1's names, and `DIAL_FIRST_AGENT_BUCKETS` from the contract.
- Produces: `DialRecord` gains `activeDays: string[]` and `newDialDay: string | null`.
  - `freshDialRecord` gives `[]` and `null`.
  - `cleanDialRecord`:
    - `activeDays` goes through `days(value.activeDays)`;
    - `newDialDay` is kept when it is a string and `validDay` holds for it, else `null`.
    - A queue file from before has neither, so it reads as `[]` and `null`.
  - `mergeDial`:
    - At entry, `activeDays` is filtered by `at.validDay`, and `newDialDay` is dropped (`null`) when `at.validDay`
      fails.
    - Both are returned in the baseline `return` and the final `return`.
    - In the close loop, for a day that is not skipped, with `active = counts.dial_active_installation_days === 1`:

```ts
if (counts.dial_funnel_connected_installation_days === 1
    && DIAL_FIRST_AGENT_BUCKETS.some(b => counts[`dial_first_agent_first_${b}_installations`] === 1)) {
  newDialDay = day
  add('dial_new_installations', day)
  if (active) add('dial_new_active_installations', day)
}
if (active) {
  for (const lag of RETURN_LAGS) {
    const cohort = shift(day, -lag)
    if (activeDays.includes(cohort)) add(`dial_active_d${lag}_returning_installations`, day)
    if (newDialDay === cohort) add(`dial_new_d${lag}_returning_installations`, day)
  }
  activeDays.push(day)
}
```

  The comment says why the funnel base is required (Decided 3 and 5): only devices that count active set it. It also
  says the new-dial date stays in this record and is never sent.

Fixtures for the tests: `active = { dial_funnel_connected_installation_days: 1, dial_active_installation_days: 1 }` and
`first = { dial_first_agent_first_1m_to_3m_installations: 1 }`.

- [x] **Step 1: Write the failing tests.**
  1. `it('active returns from D−1, D−7, D−28 go on D, from active days alone (#5604)')`.
     - `D = shift(TODAY, -1)`; the file has `active` on D−28, D−7, D−1 and D; `merge(…, TODAY)`.
     - `totals(adds, /^dial_active_d/)` equals `{D d1: 1, D d7: 1, D d28: 1}`.
     - `record.activeDays` equals `[D−28, D−7, D−1, D]`.
     - A second file has `{ dial_used_installation_days: 1 }` alone on D−1 and `active` on D. It adds no
       `dial_active_d` return: an older CLI's used day is not active.
  2. `it('a new dial: its first connection on a day with the funnel base (#5604)')`.
     - `{ ...active, ...first }` on D: `totals(adds, /^dial_new_/)` equals
       `{D dial_new_installations: 1, D dial_new_active_installations: 1}`, and `record.newDialDay` is D.
     - `{ dial_funnel_connected_installation_days: 1, ...first }`: `dial_new_installations` alone.
     - `{ dial_connected_installation_days: 1, dial_used_installation_days: 1, ...first }` (older devices): `{}`, and
       `newDialDay` is `null`.
     - `active` with no first-connection flag: `{}`.
  3. `it('a new dial active again on exactly N+1, N+7 and N+28, across a restart (#5604)')`.
     - `N = shift(TODAY, -29)`. Merge 1: `{ N: { ...active, ...first }, N+1: active, N+2: active }`, closed before N+3.
     - Restart: `cleanDialRecord(JSON.parse(JSON.stringify(record)), within(shift(N, 8)))`.
     - Merge 2: `{ N+7: active }`, closed before N+8. Merge 3: `{ N+28: active }`, closed before `TODAY`. Each merge
       takes the record the one before returned, and each file is series 1.
     - Across the three merges, `totals(adds, /^dial_new_d/)` equals
       `{N+1 dial_new_d1…: 1, N+7 dial_new_d7…: 1, N+28 dial_new_d28…: 1}`. There is none on N+2.
  4. Update `'a record read back keeps only what a record holds…'`.
     - The input gains `activeDays: [TODAY, TODAY, shift(TODAY, -40), 'PRIVATE_PROJECT_CANARY', 5]` and
       `newDialDay: TODAY`. The expected record gains `activeDays: [TODAY], newDialDay: TODAY`.
     - Add three expectations:
       - `cleanDialRecord({ newDialDay: shift(TODAY, -40) }, within(TODAY)).newDialDay` is `null`, and so is
         `'PRIVATE_PROJECT_CANARY'`'s;
       - `cleanDialRecord({ series: 1, usedDays: [] }, within(TODAY))` has `activeDays: []` and `newDialDay: null`;
       - `merge({ ...freshDialRecord(false), newDialDay: shift(TODAY, -40) }, fileOf({}), TODAY).record.newDialDay` is
         `null`.
  5. `it('a baseline keeps the active days and the new-dial day, and derives no funnel row (#5604)')`.
     - `base = merge({ ...record, baseline: true }, fileOf({ [TODAY]: { ...active, ...first } }), TODAY)`, with
       `record` from test 2's first case.
     - `base.record.activeDays` is `[D]` and `base.record.newDialDay` is D, as before.
     - `merge(base.record, the same file, shift(TODAY, 1)).adds` has no `/^dial_(active_d|new_)/` add: the day open at
       the baseline closes with no derivation.
- [x] **Step 2: Run them and see them fail.** In `cli/`: `npx vitest run src/gateway/dialUsage.spec.ts`. Commit the
  tests.
- [x] **Step 3: Implement** as in Interfaces.
- [x] **Step 4: Run them and see them pass.** In `cli/`:
  `npx vitest run src/gateway/dialUsage.spec.ts src/gateway/productUsage.spec.ts`, then `npm run typecheck`.
- [x] **Step 5: Commit.** `feat(dial): the gateway derives active returns and new dials at its day close (#5604)`.

---

### Task 4: The review's Funnel section, its limit, its read; the measurement doc

**Landed:** `b8f972bb3e` (test), `33e227c1d1`; review fix: `643bd71bca` (the limits line). Its new-dial wording
changes in Task 8.

**Files:**
- Modify:
  - `backend/src/analytics/dailyDialReview.ts`: `COHORT_NAMES` (48), the section list (after the Return section, line
    253), the limits (after line 312);
  - `docs/product-measurement.md`: a row after "Do they come back?" (line 168).
- Test: `backend/src/analytics/dailyDialReview.test.ts` (new cases before the last test, line 538), and
  `backend/integration/dialUsageReview.test.ts` (its `createMany` at line 62 and its old-rows check at line 84).

**Interfaces:**
- Consumes: Task 1's names (the review keeps only names in `DIAL_USAGE_METRICS`).
- Produces:
  - `COHORT_NAMES` gains `'dial_active_installation_days'` and `'dial_new_installations'`.
  - A last section, named exactly `Funnel (day, d7 and d28 are return days N+L; day N is L days earlier)`, with rows
    in this order. Each uses the existing `line` and the `<5` rule:
    - `Connected (computer-days)`: `computerDays('dial_funnel_connected_installation_days')`
    - `Active: used the dial or a notice shown (computer-days)`: `computerDays('dial_active_installation_days')`
    - for each lag of 1, 7, 28:
      - `Active on day N (N+${lag} complete)`: `computerDays('dial_active_installation_days', lag)`
      - `Again on N+${lag}`: `computerDays(\`dial_active_d${lag}_returning_installations\`)`
    - `New dials (distinct computers)`: `distinct(sum('dial_new_installations'))`
    - `New dials active that day (distinct computers)`: `distinct(sum('dial_new_active_installations'))`
    - for each lag of 1, 7, 28:
      - `New dials on day N (N+${lag} complete)`: `distinct(sum('dial_new_installations', lag))`
      - `New dials active again on N+${lag}`: `distinct(sum(\`dial_new_d${lag}_returning_installations\`))`
  - One limit, inserted right after `'day is the last complete UTC day; …'`. It stays before `Stops heard:`, so the
    existing order test holds. Exactly:
    `Funnel: only computers on a CLI that counts active (from 2026-12-18); before it, the Used and Return rows are the used-only numbers (voice, open, a press). Active is a day the dial was used or a notice was shown on it. A new dial counts on the day its first agent reached the dial (or an hour after its attach with one running), which can be a later day than its first plug-in. A return is active on exactly day N+L, not within L days, as the used returns are, so D7 is not "within a week"; D7 and D28 fill in as the days pass.`

- [x] **Step 1: Write the failing tests.**
  1. `it('shows the funnel after the returns, active again on N+L against active on day N, the team apart (#5604)')`.
     - Rows: `row(2, 'dial_active_installation_days', 6)`, `row(1, 'dial_active_installation_days', 7)`,
       `row(1, 'dial_funnel_connected_installation_days', 9)`, `row(1, 'dial_active_d1_returning_installations', 5)`,
       `row(1, 'staff:dial_funnel_connected_installation_days', 2)`.
     - The outside-team Funnel section's rows are exactly `['Connected (computer-days)', 'Active: used the dial or a
       notice shown (computer-days)', 'Active on day N (N+1 complete)', 'Again on N+1']`, with `computers.day` 9, 7, 6
       and 5.
     - The team's `Connected (computer-days)` in Funnel is `{ day: '<5', d7: '<5', d28: '<5' }`.
     - With `row(2, 'dial_used_installation_days', 6)` added, `Funnel` is the section right after `Return`.
  2. `it('rates N+28 active and new-dial returns against day N 29 days back, reading only those bases that far (#5604)')`.
     - Rows: `row(29, 'dial_active_installation_days', 6)`, `row(1, 'dial_active_d28_returning_installations', 5)`,
       `row(29, 'dial_new_installations', 5)`, `row(1, 'dial_new_d28_returning_installations', 5)`,
       `row(40, 'dial_new_active_installations', 7)`.
     - `Active on day N (N+28 complete)` has day 6. `Again on N+28` is `{ day: 5, d7: 5, d28: 5 }`.
     - `New dials on day N (N+28 complete)` has day 5. `New dials active again on N+28` has day 5.
     - There is no `New dials active that day (distinct computers)` row.
  3. `it('shows new dials as distinct computers, hidden by their own sums (#5604)')`.
     - Rows: `row(1, 'dial_new_installations', 3)`, `row(3, 'dial_new_installations', 4)`,
       `row(1, 'dial_new_active_installations', 2)`, `row(3, 'dial_new_active_installations', 3)`.
     - `New dials (distinct computers)` is `{ day: '<5', d7: 7, d28: 7 }`.
     - `New dials active that day (distinct computers)` is `{ day: '<5', d7: 5, d28: 5 }`.
  4. `it('states the funnel\'s limit, after the day line (#5604)')`: `limits` holds the exact line, at the index of the
     `day is the last complete UTC day` line plus 1.
  5. Integration (`dialUsageReview.test.ts`).
     - Add `{ dayUtc: ago(29), metric: 'dial_active_installation_days', value: 6 }` and
       `{ dayUtc: ago(29), metric: 'dial_new_installations', value: 5 }` to the `createMany`.
     - The old-rows check, sorted by metric (the read's order is not fixed), becomes `[['dial_active_installation_days', 6],
       ['dial_new_installations', 5], ['dial_used_installation_days', 6]]`.
     - The Funnel's `Active on day N (N+28 complete)` has day 6, and `New dials on day N (N+28 complete)` has day 5.
     - The two-read IXSCAN checks stay as they are.
- [x] **Step 2: Run them and see them fail.** In `backend/`: `npm test -- src/analytics/dailyDialReview.test.ts`.
  Then `npm run test:integration -- integration/dialUsageReview.test.ts`. That run downloads `mongod` when no cached
  copy is there; if it cannot run here, PR CI's `backend-integration` is its evidence, and the PR says so. Commit the
  tests.
- [x] **Step 3: Implement** as in Interfaces. Add the `docs/product-measurement.md` row. Question: "Do dial owners
  stay active?" Signals: the ten names. Its text covers:
  - active is a day the dial was used (as `dial_used_installation_days`) or a notice was shown on an attached dial;
  - the devices set the funnel's connected flag beside `dial_connected_installation_days`, so the funnel counts only
    CLIs that count active (from 2026-12-18);
  - the gateway adds a return on day N+L, for a computer active on exactly that day;
  - a new dial is a computer whose first connection ever (`dial_first_agent_first_*`) fell that day. Its date stays
    in the gateway's queue file and is never sent;
  - `dial_notice_installation_days` stays every result but `not needed`, the Reach rows' base.
- [x] **Step 4: Run them and see them pass.** Run Step 2's commands, then `npm run typecheck` in `backend/`.
- [x] **Step 5: Commit.** `feat(usage): the dial's active funnel in the daily review (#5604)`.

---

### Task 5: The first plug-in's name and mark, in both contract files

**Files:**
- Modify: `cli/src/lib/dialUsageContract.ts`: the end of `DIAL_DEVICE_METRICS` (204) and `DialUsageSink`'s `firstEver`
  and `unreached` (258, 260). Then copy it to `backend/src/types/dialUsage.ts`.
- Test: `cli/src/lib/dialUsageContract.spec.ts` (the `(#5604)` names case) and `backend/src/routes/productUsage.test.ts`
  (`'takes the active funnel\'s names (#5604)'`). `backend/src/types/dialUsage.test.ts` (existing equality) must still
  pass.

**Interfaces:**
- Produces:
  - `DIAL_DEVICE_METRICS` ends with `'dial_first_attach_installations'`, after the funnel's two flags. A one-line
    comment says: a computer's first plug-in ever, the funnel's new dial (the design, Decided 5). It is a flag by
    its suffix (`DIAL_FLAG_METRICS`), so the file holds it at 1.
  - `DialUsageSink.firstEver` and `unreached` take `mark: 'connected' | 'used' | 'attached'`. `DialUsageFile` and the
    spec's fake sink still compile: a method's parameter is bivariant. Task 6 widens the file's own type.

- [ ] **Step 1: Write the failing tests.**
  - `dialUsageContract.spec.ts`: rename the case to `'names the active funnel: three device flags, eight gateway flags
    (#5604)'`. `device` gains `'dial_first_attach_installations'`, and the device filter becomes
    `/^dial_(active|funnel|first_attach)_/`. The other assertions stay; the new name is in `DIAL_USAGE_METRICS` and
    `DIAL_FLAG_METRICS`, as they check.
  - `productUsage.test.ts`: the `(#5604)` case's list gains `'dial_first_attach_installations'`; it still expects 200 and
    one `ingestProductUsage` with all eleven.
- [ ] **Step 2: Run them and see them fail.** In `cli/`: `npx vitest run src/lib/dialUsageContract.spec.ts` fails on
  the device list. In `backend/`: `npm test -- src/routes/productUsage.test.ts` fails with 400. Commit the tests:
  `test(dial): the first plug-in's name, in both contract files (#5604)`.
- [ ] **Step 3: Implement.** Edit the CLI file, then
  `cp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts`.
- [ ] **Step 4: Run them and see them pass.** Step 2's commands, then in `backend/`
  `npm test -- src/types/dialUsage.test.ts src/lib/voiceUsage.test.ts src/analytics/dailyDialReview.test.ts`, and
  `npm run typecheck` in both.
- [ ] **Step 5: Commit.** `feat(dial): the first plug-in's name, in both contract files (#5604)`.

---

### Task 6: The devices set the first plug-in once ever; the file keeps `attachedBefore`

**Files:**
- Modify:
  - `cli/src/cable/dialUsage.ts`: `connected()` (225-230) and its comment.
  - `cli/src/cable/dialUsageFile.ts`: `Usage` (29-36), `markField` (47), `parse` (82-91), the constructor (118),
    `firstEver` and `unreached` (134-143), `read` (164-181).
- Test:
  - `cli/src/cable/dialUsage.spec.ts`: new cases after `'no dial, limited, not needed, or shown with no dial attached
    is not active (#5604)'`.
  - `cli/src/cable/dialUsageFile.spec.ts`: the cases named below, and every whole-file `toEqual` of a saved file
    (`attachedBefore` joins it).
  - `cli/src/services/devices.spec.ts`: the whole-day `toEqual`s in `describe('the dial\'s usage counts, in
    dial-usage.json …')` (about lines 25008, 25020, 25073 and 25283). Where the run's `hadDial()` is false (a fresh
    data folder with no setup, as there `dial_first_use_installations` is 1), the day of the first attach gains
    `dial_first_attach_installations: 1`.

**Interfaces:**
- Consumes: Task 5's name and the `'attached'` mark.
- Produces: no signature change outside these files.
  - `connected()`: after its two adds, `if (sink.firstEver('attached')) add('dial_first_attach_installations')`.
    It still returns the connected add's result. The comment says why it is here: every path that says a dial is
    connected (the attach, the midnight, the sign-in read, a use, a notice shown) comes through it, so the first plug-in
    is the first of them, with or without an agent.
  - `dialUsageFile.ts`:
    - `type Mark = 'connected' | 'used' | 'attached'`; `markField` maps `attached` to `attachedBefore`.
    - `Usage` gains `attachedBefore: boolean`, written after `usedBefore`.
    - `parse` takes `attachedBefore` as a boolean, or `undefined` for a file from before this release; anything else
      is `'shape'`. It returns `attachedBefore: boolean | undefined`; `read` sets a file's missing one to
      `loaded.connectedBefore || this.deps.hadDial()`. `hadDial()` is called only for such a file.
    - A file made fresh (missing, or dropped whole) sets `attachedBefore` from `hadDial()`, as `connectedBefore`.
    - The constructor's first `usage` holds `attachedBefore: false`.

- [ ] **Step 1: Write the failing tests.**
  1. `dialUsage.spec.ts`, `it('a new dial on the day it is first plugged in, with no agent running, unplugged before any, once ever (#5604)')`.
     - `const s = fileSink()`; `const r = rig(undefined, s)`. `r.usage.attached(true)` with no `agentsPresent`:
       `r.count('dial_first_attach_installations')` is 1.
     - `r.usage.attached(false)`, then `vi.advanceTimersByTime(3_600_001)` (past the first-agent hour):
       `r.prefixed('dial_first_agent_first_')` is `[]`, and the count is still 1.
     - `r.usage.attached(true)` again; then `vi.setSystemTime(Date.now() + DAY_MS)` and `attached(false)`,
       `attached(true)`; `r.usage.used()`; `r.usage.noticed('claude', 'shown', 'waiting')`: still 1.
     - A restart: `const next = rig(undefined, s)`; `next.usage.attached(true)` and `next.usage.connectedToday()`:
       `next.count('dial_first_attach_installations')` is 0, as `s.added` holds one.
  2. `dialUsage.spec.ts`, `it('the first plug-in at the sign-in read, and never on a computer whose mark is spent (#5604)')`.
     - A fresh rig: `usage.connectedToday()` alone: the count is 1.
     - A rig whose sink spent `'attached'` first (`s.sink.firstEver('attached')` before the rig): `attached(true)`, past
       UTC midnight, `used()`, `noticed('codex', 'shown', 'proceeding')`, `connectedToday()`: the count is 0;
       `dial_connected_installation_days` still counts as before.
  3. `dialUsageFile.spec.ts`, `it('a file from before this release reads attachedBefore as its connectedBefore or hadDial (#5604)')`.
     Write the file with `GOOD`'s fields and no `attachedBefore`. For each of the three:
     - `connectedBefore: true`, `hadDial` false: `firstEver('attached')` is false; `hadDial` not called; no log line;
       the saved file has `attachedBefore: true` and its days kept.
     - `connectedBefore: false`, `hadDial` true: false; the saved file has `attachedBefore: true`.
     - `connectedBefore: false`, `hadDial` false: true, then false.
  4. `dialUsageFile.spec.ts`, existing cases:
     - `'a new file takes its marks from hadDial'`: the saved file gains `attachedBefore: true`; `firstEver('attached')`
       is false with `hadDial` true, and true with it false.
     - `'firstEver is true once, and stays false after a reload'`: add `'attached'`, true once, false after a reload.
     - `'counts nothing signed out, and firstEver stays unspent'` and `'unreached says what firstEver would, and spends
       nothing'`: add `'attached'` beside `'connected'`.
     - `'reads itself back: series, counts, marks'`, the `WHOLE` drop case and each other saved-file `toEqual`: the
       expected file gains `attachedBefore` (`false` for a new file with `hadDial` false).
     - `WHOLE` gains `['shape', 'an attachedBefore that is a string', goodWith({ attachedBefore: 'yes' })]`.
  5. `devices.spec.ts`: the expectations listed in Files. The case `'a dial attached before the sign-in was read is
     connected at the read that says signed in'` is the signed-out attach: the read sets
     `dial_first_attach_installations: 1` beside the connected flags.
- [ ] **Step 2: Run them and see them fail.** In `cli/`:
  `npx vitest run src/cable/dialUsage.spec.ts src/cable/dialUsageFile.spec.ts src/services/devices.spec.ts`. The new
  and changed cases fail; the rest pass. Commit the tests:
  `test(dial): the devices set the first plug-in once ever (#5604)`.
- [ ] **Step 3: Implement** as in Interfaces.
- [ ] **Step 4: Run them and see them pass.** Step 2's command, then
  `npx vitest run src/cable src/gateway/dialUsage.spec.ts src/gateway/productUsage.spec.ts` and `npm run typecheck`.
- [ ] **Step 5: Commit.** `feat(dial): the devices set the first plug-in once ever (#5604)`.

---

### Task 7: The gateway's new dial is the day of the first plug-in

**Files:**
- Modify: `cli/src/gateway/dialUsage.ts`: the condition and comment at 212-215; the `DIAL_FIRST_AGENT_BUCKETS` import
  (line 5) goes, as nothing else there uses it.
- Test: `cli/src/gateway/dialUsage.spec.ts`: the fixture `first` (207) and the `(#5604)` new-dial cases that use it
  (224-260).

**Interfaces:**
- Consumes: Task 5's name.
- Produces: no signature change. The day is the new-dial day when
  `counts.dial_funnel_connected_installation_days === 1 && counts.dial_first_attach_installations === 1`. The rest of
  the close (the `newDialDay`, `dial_new_active_installations`, the returns) is unchanged. The comment says: a new
  dial counts on the day its dial is first plugged in (Decided 5); the funnel's base stays required, so a day from
  older devices is none.

- [ ] **Step 1: Write the failing tests.**
  - The fixture becomes `const first = { dial_first_attach_installations: 1 }`, with its comment: a computer's first
    plug-in ever. The cases that use it (`'a new dial: its first connection on a day with the funnel base (#5604)'`,
    the N+1/N+7/N+28 case, the baseline case) keep their expectations; rename the first to
    `'a new dial: its first plug-in on a day with the funnel base (#5604)'`.
  - That case gains: `close({ ...active, dial_first_agent_first_1m_to_3m_installations: 1 })` adds no `/^dial_new_/`,
    and `newDialDay` stays `null`: a first agent is no longer the new dial's day.
- [ ] **Step 2: Run them and see them fail.** In `cli/`: `npx vitest run src/gateway/dialUsage.spec.ts`. The new-dial
  cases fail. Commit the tests: `test(dial): the gateway's new dial is the day of the first plug-in (#5604)`.
- [ ] **Step 3: Implement** as in Interfaces.
- [ ] **Step 4: Run them and see them pass.** In `cli/`:
  `npx vitest run src/gateway/dialUsage.spec.ts src/gateway/productUsage.spec.ts`, then `npm run typecheck`.
- [ ] **Step 5: Commit.** `feat(dial): the gateway's new dial is the day of the first plug-in (#5604)`.

---

### Task 8: The limits line and the measurement doc say a new dial is its first plug-in

Copy only: no behavior changes, so no red test. One commit.

**Files:**
- Modify: `backend/src/analytics/dailyDialReview.ts` (the Funnel limit, line 331); `docs/product-measurement.md`
  (the "Do dial owners stay active?" row, line 169).
- Test: `backend/src/analytics/dailyDialReview.test.ts`: `'states the funnel\'s limit, after the day line (#5604)'`
  (line 573) pins the new line.

**Interfaces:**
- Produces: the limit, exactly (Decided 6):
  `Funnel: only computers on a CLI that counts active (from 2026-12-18); before it, the Used and Return rows are the used-only numbers (voice, open, a press). Active is a day the dial was used or a notice was shown on it. A new dial counts on the day its dial is first plugged in, and a computer that connected a dial before that release never counts as new. A return is active on exactly day N+L, not within L days, as the used returns are, so D7 is not "within a week"; D7 and D28 fill in as the days pass.`
- The measurement row: its Signals gain `dial_first_attach_installations`. Its sentence on new dials becomes: a new
  dial is a computer whose first plug-in ever (`dial_first_attach_installations`, set by the devices once ever) fell
  that day, on a day with the funnel's connected flag; a computer that connected a dial before this release never
  counts as new; its date stays in the gateway's queue file and is never sent.

- [ ] **Step 1: Change the line, its test and the doc row** as in Interfaces.
- [ ] **Step 2: Run it.** In `backend/`: `npm test -- src/analytics/dailyDialReview.test.ts`, then `npm run typecheck`.
- [ ] **Step 3: Commit.** `docs(dial): a new dial counts on the day its dial is first plugged in (#5604)`.

---

## Verification

**End-to-end checks: none new.** No flow a person sees changes.
- The new device flags take the path every device flag takes: the devices' file, then the gateway, which sends device
  names as they come, then the report. The existing `cli/e2e/dialUsage.e2e.ts` covers that path. PR CI's
  `linux-e2e` runs it, selected by `cli/src/cable/dialUsage.ts`. It checks named counts only (`every`), so the new
  names do not break it.
- The new logic is tested at its own layer:
  - the devices' flags (Task 2) against a sink that keeps flags as the file does;
  - the gateway's close (Task 3) as a pure merge, across a restart and a baseline;
  - the review (Task 4) on rows, and its read on a disposable Mongo (`integration/dialUsageReview.test.ts`, made-up
    accounts);
  - the first plug-in (Task 6) against the fake sink, the real devices' file (a pre-release file, a fresh one, a
    reload) and the devices' process (`devices.spec.ts`, its real file in a temp data folder); the gateway's new-dial
    day (Task 7) as a pure merge.
- No real dial and no production check. As in the base design, backend rule 5 is a growth estimate in the PR body,
  with no production read: at most 11 names × 3 prefixes = 33 more `product_usage_totals` rows a day, under the
  existing 396-day TTL. The review reads at most 168 more rows (Design 3). Rule 3: the changed cohort read keeps its
  IXSCAN check in the integration test.

**PR CI, selected by the paths** (`scripts/ci-plan.py` `select`), nothing dispatched by hand:
- `cli` and `backend` (`backend-desk`, and `backend-integration` with `dialUsageReview.test.ts`);
- `windows-e2e` x64 (`cable/dialUsage.ts`, `cable/dialUsageFile.ts` and their specs), `linux-e2e` (`dialUsage.e2e.ts`);
- `companions`, `pty`, `cross-read-scan`, `process-checks`.

**Of what PR CI does not run,** this branch touches only `test:core`: `lib/dialUsageContract.spec.ts` is in
`cli/src/architecture.coreSpecs.txt`. It touches no CLI serial, PTY or shell code, no full-e2e flow, guest sharing,
Desktop, VS Code extension, Harness Device, TUI or OS.

### Local gates

`python3 scripts/local-checks.py --list` over the branch's paths, Tasks 5-8's included (run at `643bd71bca`), names
exactly:

```
cli-core  npm run test:core   (cli/, macOS)
```

Run `python3 scripts/local-checks.py --run` from a clean tree at the final commit. Paste its receipt into the PR body
before pushing.

### Gates on the final head

1. In `cli/`: `npm run typecheck`, then
   `npx vitest run src/lib/dialUsageContract.spec.ts src/cable/dialUsage.spec.ts src/cable/dialUsageFile.spec.ts src/cable/ringCounts.spec.ts src/gateway`.
2. In `backend/`:
   - `npm test -- src/types/dialUsage.test.ts src/routes/productUsage.test.ts src/analytics/dailyDialReview.test.ts src/lib/voiceUsage.test.ts`;
   - `npm run typecheck`;
   - `npm run test:integration -- integration/dialUsageReview.test.ts`, or PR CI's `backend-integration`.
3. `cli-core` (above).

**The PR body** has:
- the release order (backend first, then the CLI, the same evening);
- the platforms: macOS, Windows and Linux CLI, and the backend;
- each task's red-then-green test, the `cli-core` receipt, and the rule 5 growth estimate above;
- what the review shows for older CLIs: no funnel row from them (the limit line).

## Self-review

- **Spec coverage:**
  - Decided 1 and 3: Task 2.
  - Decided 2: Global Constraints (unchanged), Task 4's doc row.
  - Decided 4 and 5: Task 3.
  - Decided 6: Task 4.
  - Decided 7: Global Constraints and the PR body.
  - Design 1, 3, 5 and 8: Tasks 3 and 4, and the growth estimate (11 names, Design 1 as updated).
  - The names in both lists: Task 1.
  - The change of item (Decided 5 and 6 and Design 1 as updated, 2026-12-17): the name and mark, Task 5; the devices
    and their file, Task 6; the gateway, Task 7; the limits line and the measurement doc, Task 8. No landed work is
    reverted: `dial_first_agent_first_*` stays for its own rows.
- **Names across tasks:** `connected()` (Task 2), `activeDays`, `newDialDay`, `RETURN_LAGS`, `DIAL_FIRST_AGENT_BUCKETS`
  (Task 3), and `COHORT_NAMES` (Task 4); `dial_first_attach_installations`, the `'attached'` mark and
  `attachedBefore` (Tasks 5-8). The eleven names are spelled as in Global Constraints everywhere.
- **Left to the builder and fixed here:** the order of the names (appended at the end of each list), the row labels
  (Decided 6's words), and the Funnel's place (last, after Return).
- **Open questions:** none.
