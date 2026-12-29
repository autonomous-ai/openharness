# Account add, sign-in and remove counts (#5944) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: hn-crew phase 3 runs this plan task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** The daemon counts every account add, sign-in and removal by engine and by how it ended, as 24 fixed product
usage names, on the path #5661's switch counts already use.

**Architecture:** The 24 names are written out in the contract (`PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS`, CLI and
byte-identical backend copy) and allowed by `SERVICE_METRICS`. The folders part (`accounts/folders.ts`) and the sign-in
jobs (`lib/engineSignIn.ts`) say how each attempt ended through a callback; the accounts and engineProbe services turn
that into `core.count`, as `switcher`'s `ended` does today. The core gains no file, rule or record.

**Tech Stack:** TypeScript, vitest (cli and backend).

**Spec:** `docs/plans/2026-12-22-account-counts-design.md` (read it first: it is the source of truth for every end).

## Global Constraints

- Names: `account_add_<claude|codex>_<ok|too_many|failed>`, `account_sign_in_<claude|codex>_<done|failed|refused|expired|cancelled|not_started>`,
  `account_remove_<claude|codex>_<ok|in_use|failed>`: 24, written out, no name built from outside input.
- `cli/src/lib/productUsageContract.ts` and `backend/src/types/productUsage.ts` stay byte-identical
  (`backend/src/lib/productUsage.test.ts:119`).
- A count is a name and nothing else: no id, email, folder, computer, error text or time.
- Counted once per real attempt. Not counted: add `INVALID_REQUEST`, `FOLDER_REFUSED`, `OWNER_REQUIRED`, a repeat of a
  `creationId`; sign-in polls, a repeat after `done`, `{account}` reads, `firstRun`, refusals before a job
  (`SIGN_IN_BUSY`, `OWNER_REQUIRED`, `ACCOUNT_NOT_FOUND`, `INVALID_REQUEST`, `SIGN_IN_EXPIRED` for a job no longer
  here, `SHELL_NOT_READ`, `NOT_ANSWERING`), a job ended by `endAll`; remove `NOT_FOUND`.
- An account's sign-in and System default's are counted alike, under the same names.
- `cli/src/architecture.coreFiles.txt` gains no file.
- Tests run only the touched spec files: `npx vitest run <files>` in `cli/`, `npm test -- <files>` in `backend/`. Never
  `npm run test:core`, an e2e or anything that starts codex on this machine.
- One PR. Its body says the backend (its contract copy) is released before the CLI that sends the names.

## Review Focus

1. The same add (`creationId`) or the same remove asked twice at once: one count, since `once` merges them; the count
   is made inside the merged run, never by each caller (Task 2).
2. A Claude sign-in cancelled inside its 60 s renew window that then exits 0: counted `done`, once (Task 3).
3. A login whose spawn fails with no pid (`error`, no `close`): `not_started`, once, even if a `close` follows (Task 3).
4. Try again while the old job is kept beside (being taken): the old one counts once (`cancelled`, or `done` if it
   still signs in), the new one counts on its own end (Task 3).
5. An account removed while its sign-in runs (`endAll`): the sign-in counts nothing, the remove counts its own end
   (Task 3 for the sign-in; Task 2 for the remove).

---

## Task 1: The 24 names, in both contract copies and the service allow list

**Files:**
- Modify: `cli/src/lib/productUsageContract.ts` (beside `PRODUCT_USAGE_ACCOUNT_METRICS`, ~:279; spread at ~:339)
- Modify: `backend/src/types/productUsage.ts` (byte-identical copy of the above)
- Modify: `cli/src/lib/serviceMetrics.ts` (import and spread)
- Test: `backend/src/lib/productUsage.test.ts` (new case; the switch case at ~:177 narrowed)
- Test: `backend/src/routes/productUsage.test.ts` (new case beside ~:55)
- Test: `cli/src/lib/serviceMetrics.spec.ts` (new case beside ~:19)

**Depends on:** none. **Effort:** medium.

**Interfaces:**
- Produces: `export const PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS` (`as const`), in this order: for `add`, `sign_in`,
  `remove`; within each, `claude` then `codex`; within each, the ends in the spec's order (`ok, too_many, failed` /
  `done, failed, refused, expired, cancelled, not_started` / `ok, in_use, failed`). Spread into `PRODUCT_USAGE_METRICS`
  right after `...PRODUCT_USAGE_ACCOUNT_METRICS`, and into `SERVICE_METRICS`. Because `core.count` takes a
  `ProductUsageMetric`, Tasks 2 and 3 type-check `` `account_add_${engine}_${end}` `` against it.

- [ ] **Step 1: Write the failing tests**
  - `backend/src/lib/productUsage.test.ts`: `it('keeps a report naming account add, sign-in and remove counters (#5944)')`:
    build the 24 names with `flatMap` over actions × engines × ends (spec order), `expect(names).toHaveLength(24)`,
    `expect([...PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS]).toEqual(names)`, ingest a report with each at 1 →
    `{ accepted: true }`, and after `flushRelayUsage()` the update metrics equal `names` (as the switch case does).
    Narrow the switch case's filter at ~:177 to the switch names (`/^account_(switch|offered|all_limited)_/`) so it
    still asserts the 34.
  - `backend/src/routes/productUsage.test.ts`: `it('takes account add, sign-in and remove counters, and drops an end it does not know')`:
    counters `account_add_claude_ok: 1, account_sign_in_codex_expired: 2, account_remove_claude_in_use: 1` plus
    `account_add_claude_other: 1` → 200, and `ingestProductUsage` called with the three plus
    `health_cli_report_unknown_metric: 1`.
  - `cli/src/lib/serviceMetrics.spec.ts`: `it('lets the accounts and engine probe services count adds, sign-ins and removals (#5944)')`:
    every name of `PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS` is in `SERVICE_METRICS`, the list has 24, and
    `account_sign_in_claude_other` is not.

- [ ] **Step 2: Run them to see them fail**
  Run: `cd backend && npm test -- src/lib/productUsage.test.ts src/routes/productUsage.test.ts` and
  `cd cli && npx vitest run src/lib/serviceMetrics.spec.ts`.
  Expected: FAIL (the constant is not exported; the names are unknown to the route).

- [ ] **Step 3: Add the constant to the CLI contract, copy the file to the backend byte for byte, spread it into
  `SERVICE_METRICS`.** A one-paragraph doc comment above it says what each end means (from the spec) and "never an
  id, a name, an email or a path", as the switch constant's does. Update the comment at the top of `serviceMetrics.ts`
  that lists who counts what.

- [ ] **Step 4: Run them again, and the vocabulary checks**
  Run the Step 2 commands plus `cd cli && npx vitest run src/gateway/productUsage.spec.ts src/lib/productUsageSignals.spec.ts src/lib/dialUsageContract.spec.ts`.
  Expected: PASS (the gateway case "batches the complete vocabulary below the wire bound" covers the 24 by itself).

- [ ] **Step 5: Commit** (red commit with the tests, then the code commit, as hn-crew phase 3 does).

---

## Task 2: Add and remove counts

**Files:**
- Modify: `cli/src/accounts/folders.ts` (`FoldersDeps` ~:31, `makeOne` ~:105-125, `removeOne` ~:208-220)
- Modify: `cli/src/services/accounts.ts` (`createFolders` call ~:116, `remove` ~:653-666)
- Test: `cli/src/accounts/folders.spec.ts` (the `folders(over)` helper ~:131 and new cases)
- Test: `cli/src/services/accounts.spec.ts` (`describe('an account')` ~:854; the switch-count check ~:1933)

**Depends on:** Task 1. **Effort:** high.

**Interfaces:**
- Consumes: `PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS` (Task 1), `core.count?(metric: ProductUsageMetric)`.
- Produces (in `folders.ts`): `export type AddEnd = 'ok' | 'too_many' | 'failed'`,
  `export type RemoveEnd = 'ok' | 'in_use' | 'failed'`; on `FoldersDeps`:
  `addEnded?: (engine: AccountEngine, end: AddEnd) => void`, `removeEnded?: (engine: AccountEngine, end: RemoveEnd) => void`
  (default: nothing). They are called inside the run that `once` shares, so a merged repeat counts once.

**Where each end is decided:**
- `makeOne`: `ok` only when the account is returned and this run made the folder (the local `made` is set); a found
  mark (`before`, a repeat of the `creationId`) calls nothing; `null` from `inTurn` → `too_many`; the `catch` →
  `failed`.
- `removeOne`: `NOT_FOUND` calls nothing; `agentsOn` non-empty → `in_use`; `SIGN_OUT_FAILED` → `failed`; `{ ok: true }`
  → `ok`; a throw once `find(id)` has the account → `failed`, then rethrown (the answer stays what it is today). A throw
  before the account is known has no engine to name and counts nothing.
- `accounts.ts` `remove`: its own early `IN_USE` (`switcher.goingTo`, ~:657) counts `account_remove_<engine>_in_use`,
  the engine from `all().find(({ id: its }) => its === id)`; a throw from `rows()` counts `failed` the same way and is
  rethrown. Neither counts when no account has that id. `add` counts nothing itself: `FOLDER_REFUSED` and
  `INVALID_REQUEST` are refusals, and `folders.make` never throws.
- Wiring in `createFolders({...})`: `addEnded: (engine, end) => { core.count?.(\`account_add_${engine}_${end}\`) }`,
  `removeEnded` likewise with `account_remove_`.

- [ ] **Step 1: Write the failing tests**
  - `folders.spec.ts`, `describe('is counted as it ends (#5944)')`, with `addEnded`/`removeEnded` spies passed to
    `folders(over)` that push `` `${engine} ${end}` ``:
    - `it('an add made once: ok, and the same creationId again counts nothing')` → `['claude ok']` after two
      sequential `make('claude', 'c1')`.
    - `it('the same add asked twice at once counts once')` → `Promise.all` of two `make('claude', 'c1')` → `['claude ok']`.
    - `it('an add with 32 already: too_many')` and `it('an add whose folder is not linked: failed')` (door `link`
      answering `{ error }` and, separately, throwing) → `['claude too_many']`, `['claude failed']`.
    - `it('a remove: ok; in use: in_use; a sign-out that failed: failed; one that is none: nothing')` (the sign-out
      failure as ~:687 makes it, `shellAnswers: async () => false`).
    - `it('the same remove asked twice at once counts once')`.
    - `it('a remove that throws once its account is found: failed, and it still throws')`.
  - `accounts.spec.ts`, in `describe('an account')`:
    - `it('an add and a remove are counted under their names, and nothing else (#5944)')`: add then remove as the case
      at ~:857 does → `counted` equals `['account_add_claude_ok', 'account_remove_claude_ok']`, each in
      `PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS`.
    - `it('a refused add, a remove of none, and one not the owner\'s count nothing')`: `FOLDER_REFUSED`, the
      `INVALID_REQUEST` payloads at ~:958, `NOT_FOUND` for id `'x'`, and an `OWNER_REQUIRED` asker → `counted` has no
      `account_add_`/`account_remove_` name.
    - Beside the switch case at ~:2129 (an account a switch is going to): `counted` gains `account_remove_claude_in_use`.
  - If the check at ~:1933 (every counted name in `PRODUCT_USAGE_ACCOUNT_METRICS`) now sees an add count from its
    setup, filter it to `account_switch_`/`account_offered_`/`account_all_limited_` names; do not drop the check.

- [ ] **Step 2: Run to see them fail**
  Run: `cd cli && npx vitest run src/accounts/folders.spec.ts src/services/accounts.spec.ts`.
  Expected: the new cases FAIL (nothing counted); the others pass.

- [ ] **Step 3: Implement the ends above.**

- [ ] **Step 4: Run to see them pass**
  Same command. Expected: PASS.

- [ ] **Step 5: Commit** (red, then code).

---

## Task 3: Sign-in counts

**Files:**
- Modify: `cli/src/lib/engineSignIn.ts` (`EngineSignIns`: constructor ~:389, `answer` ~:424, `replace` ~:492,
  `cancel` ~:507, `endAll` ~:539, `look` ~:567, `refuse` ~:589, `begin` ~:596-690; the `Job` type)
- Modify: `cli/src/services/engineProbe.ts` (`EngineProbeDeps.signIns`, `startEngineProbe`)
- Test: `cli/src/lib/engineSignIn.spec.ts` (`signInsOf` helper ~:24 and new cases)
- Test: `cli/src/services/engineProbe.spec.ts` (call sites ~:111, ~:127, ~:281 and a new case)

**Depends on:** Task 1. **Effort:** high (one job's end across `close`, `error`, timers and Try again).

**Interfaces:**
- Consumes: `PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS` (Task 1), `core.count`.
- Produces (in `engineSignIn.ts`):
  `export type SignInEnd = 'done' | 'failed' | 'refused' | 'expired' | 'cancelled' | 'not_started'`; a last
  constructor parameter `private readonly ended: (engine: SignInEngine, end: SignInEnd) => void = () => {}` (after
  `codexPorts`, so every existing `new EngineSignIns(...)` keeps working).
- Produces (in `engineProbe.ts`): `EngineProbeDeps.signIns?: (ended: (engine: SignInEngine, end: SignInEnd) => void) => Pick<EngineSignIns, 'read'>`;
  the default builds `new EngineSignIns(...)` with `ended` as its last argument; `startEngineProbe` passes
  `(engine, end) => { core.count?.(\`account_sign_in_${engine}_${end}\`) }`.

**How a job's end is decided** (a `Job` carries `end?: SignInEnd`, set with `??=` so the first reason stays, an
`uncounted` flag, and a `counted` flag so `ended` fires at most once per job):
- `refuse()` and `look()`'s "no page from BROWSER" → `refused`; `expire` → `expired`; `cancel()` (with or without
  `left`) → `cancelled`; `replace()` → `cancelled` for the job it ends or puts beside; `endAll` → `uncounted`.
- `close`: `signedIn` (as computed there today) → `done`, else `job.end ?? 'failed'` (a non-zero exit and
  `NOT_DELIVERED` are `failed`); nothing if `uncounted`.
- `error` with `child.pid === undefined` (no `close` comes) → `job.end ?? 'not_started'`, unless `uncounted`.
- `answer`'s `catch` around `begin` (`ENGINE_UNAVAILABLE`, `ENGINE_LAUNCH_REFUSED`; no job) → `ended(engine, 'not_started')`.

- [ ] **Step 1: Write the failing tests**
  - `engineSignIn.spec.ts`: `signInsOf` passes an 8th argument pushing `` `${engine} ${end}` `` into `ends: string[]`,
    cleared per test. `describe('is counted once, as it ends (#5944)')`:
    - `it('done on exit 0, and polls and a repeat after it add nothing')` → `['codex done']`.
    - `it('failed on a non-zero exit, and on a redirect not handed back')` → `['codex failed']` each.
    - `it('refused for a page not the engine\'s own, and for no page from BROWSER')` → `['codex refused']`,
      `['claude refused']`.
    - `it('expired at 15 minutes')` (fake timers as ~:873) → `['claude expired']`.
    - `it('cancelled on a cancel, with left too')` → `['codex cancelled']`.
    - `it('a Claude sign-in cancelled in its 60 s that then signs in: done, once')` → `['claude done']`.
    - `it('Try again: the old one cancelled once, the new one by its own end')`, for one ended at once and one kept
      beside → `['codex cancelled', 'codex done']`.
    - `it('not_started when the engine cannot start, and once for a spawn error even if close follows')`
      (`start` throwing a `KnownLine` and an `Error`; a child emitting `error` with no pid, then `close`).
    - `it('a sign-in ended by its account\'s removal counts nothing')` (`{ account, cancel: true }` alone).
    - `it('refusals before a job, an {account} read and firstRun count nothing')` (`SIGN_IN_BUSY`, `INVALID_REQUEST`,
      `SIGN_IN_EXPIRED` for a gone job, `firstRun: true`, `{}` on an account) → `[]`.
  - `engineProbe.spec.ts`: change the three call sites to the factory (`signIns: () => ({ read })`;
    `requestsWith` takes `(ended) => new EngineSignIns(start, replay, undefined, recorded, recorded, recorded, undefined, ended)`).
    New `it('counts a sign-in as it ends, an account\'s and System default\'s alike, by name alone (#5944)')`:
    a core with `count: vi.fn()`, one account sign-in and one with no account each closing with 0 →
    `count` called with `account_sign_in_codex_done` twice (or the engine the fake starts), each in
    `PRODUCT_USAGE_ACCOUNT_CHANGE_METRICS`, and with no other argument.

- [ ] **Step 2: Run to see them fail**
  Run: `cd cli && npx vitest run src/lib/engineSignIn.spec.ts src/services/engineProbe.spec.ts`.
  Expected: the new cases FAIL (nothing counted).

- [ ] **Step 3: Implement the ends above.**

- [ ] **Step 4: Run to see them pass**
  Same command, plus `npx vitest run src/accounts/folders.spec.ts src/lib/engineSignIn.windows.spec.ts` (they build
  `EngineSignIns` too and must not change). Do not run `*.real.spec.ts`: they start real engine logins.
  Expected: PASS.

- [ ] **Step 5: Commit** (red, then code).

---

## Task 4: Docs

**Files:**
- Modify: `docs/product-measurement.md` (a section "Account add, sign-in and remove" after "Switches between
  accounts", ~:186-197)

**Depends on:** none. **Effort:** medium. No failing test (docs only); one commit.

- [ ] **Step 1: Write the section.** The three name patterns; what each end means and what is never counted (from the
  spec's "What each end means"); that an account's sign-in and System default's share the names; that a sign-in ended
  by the account's removal and a remove answered `NOT_FOUND` count nothing; that these are counted by the daemon, so
  every app is counted alike. Plain words, no person names.
- [ ] **Step 2: Commit.**

---

## Verification

**End-to-end checks: none.** No new path: each count is one `core.count` of a fixed name into the product usage path
that is already stored, sent, capped and expired, and that path is covered end to end by existing tests that pick up
the 24 names by themselves:
- `cli/src/gateway/productUsage.spec.ts` "batches the complete vocabulary below the wire bound without losing counts"
  (every `PRODUCT_USAGE_METRICS` name stored, batched at 64, each report under 8 KiB, nothing lost);
- `cli/src/services/processCoreApi.spec.ts` and `cli/src/core/agentQueries.spec.ts` (a service's `count` reaches the
  core, which takes only `SERVICE_METRICS` names);
- `backend/src/routes/productUsage.test.ts` and `backend/src/lib/productUsage.test.ts` (the route takes the names,
  the totals are written, the two contract copies are equal).
A check against a real backend would read production totals; none is planned.

**Gates PR CI does not run** (`python3 scripts/local-checks.py --list` for the changed files names one):
- `cli-core` (`npm run test:core`, in `cli/`, macOS): `productUsageContract.ts` and `serviceMetrics.ts` are in
  `cli/src/architecture.coreFiles.txt`, and `src/services/` is its area. Run once, at the final commit, from a clean
  tree, with `python3 scripts/local-checks.py --run`, on a Mac where runs that start codex are allowed (not this
  machine); paste its receipt into the PR body.

**PR CI** selects the backend suite (contract change) and the CLI suites by itself; nothing to start by hand.

**Release:** backend first, then the CLI (noted in the PR body).
