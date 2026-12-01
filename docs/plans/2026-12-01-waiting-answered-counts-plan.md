# Waiting cards: answered or not, and how fast. Implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 implements this plan task by task: a red commit (the failing tests
> alone), then the code commit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** each waiting card shown gets one outcome, its time when answered, and its kind of agent, as counts only; the two
old answer counts they replace go.

**Architecture:** The notice desk keeps one boolean a waiting card, `prompted`, and tells it as the card goes. One pure
function in `cable/dialUsage.ts` turns kind, end, `prompted` and time into an outcome. `services/devices.ts` passes it to
two usage calls that keep no state, and holds what is told before the core's first view. The old answer state
(`notices` map, `noticeAnswered`, `noticeEnded`) leaves the usage counts.

**Tech Stack:** TypeScript (CLI, backend), Vitest with fake timers, Fastify, MongoDB.

**Spec:** [2026-12-01-waiting-answered-counts-design.md](2026-12-01-waiting-answered-counts-design.md) (v2, sha256
`08a5fb58…`), never edited. Line numbers are on 322d36e0ce.

| Task | Depends on | Effort |
| --- | --- | --- |
| 1. The desk and its file | none | xhigh (data) |
| 2. The names: 44 come, two retire | none | xhigh (data) |
| 3. The counts and the wiring | 1, 2 | xhigh (data) |
| 4. The review's section and the docs | 2 | high |

1 and 2 run together, then 3 and 4: no two that can run together share a file. The longest chain is two.

## Global Constraints

- One pull request. Core, hook, protocol, skill, firmware unchanged. No new setting.
- 44 new names, `dial_notice_waiting_<kind>_` and: every kind `installation_days`, `shown`,
  `answered_<under_30s|30s_to_2m|2m_to_10m|10m_to_1h|over_1h>`; `claude`, `codex` also `unprompted`, `maybe`, `none`;
  `claude_pane`, `codex_pane`, `other` also `unknown`. Shown counts on its day, the outcome on the day of the end.
- Retired: `dial_notice_answered_10m`, `dial_notice_present_answered_10m`, in `DIAL_RETIRED_METRICS` (both copies): the
  backend's report route takes them, no CLI writes or sends them, no review reads them. No stored row is touched.
- Names and numbers only: no line, id, agent, session, folder or path in a name, a log line or an error. No new log line.
- `prompted`: a live waiting card starts `false`; a restored one keeps the file's value; `undefined` (an older CLI's card)
  stays `undefined` and is never counted at its end. Other cards carry none. A wrong type drops the whole file as `shape`.
  Only its own session's prompt sets it (final review): a restored card can be taken over by a Harness agent, or found by its
  pane by another session.
- The two new usage calls are not gated on a dial attached and keep no state.
- Held before the first view: 20 counts at most (`NOTICES_PENDING_MAX`), dropped when the devices stop.
- A test of the old counts is replaced by an equal guard on the waits (task 2) or on the new counts (task 3), never deleted.
- `test:core` holds `services/devices.ts` and `services/devicesProcess.ts` at 100% lines, branches, functions.
- Keep the `notices.ts` diff small: another branch edits that file next.
- Never run real `codex` or `claude`; never open `~/.codex`, `~/.claude`, `~/.harness`, a keychain or a session log; write
  only in this worktree and the session scratchpad; no kill by name pattern, no CPU-hog loop, no GitHub workflow by hand.
- Targeted specs while building; suites run on the pull request. Commit messages end with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

**"At the devices' first view of the core" (v2) needs a hook.** The `refresh` of `devices.ts` runs only as a list is built
(the dial's tick, ⌘K: its one caller is `fleetRouter.ts` `listAgentsFlat`), so with no dial plugged in it may never run, the
stop would drop what is held, and those cards have left the file. Task 3 registers what `devicesProcess.ts` runs as the
first view lands. Inside the core's process (Windows, `HARNESSD_SERVICES=none`) the sign-in is known at once: counted at
once.

## Review Focus

1. A devices stop (an update): its own detach ends Harness pane cards in memory. No outcome is counted, and the next run
   counts exactly one. (task 3)
2. A gateway upgraded with a retired name in its saved days, its `sent` record or its pending report. (task 2)
3. Words queued behind a turn still answer a notice's wait, and only a notice's, after the `notices` map is gone. (task 2)
4. A restored card whose agent is listed under a new id: the prompt and the close find it by its keys. (task 1)
5. `--done all` with a plain card beside the waiting ones: only the waiting ones get an outcome. (task 3)

---

### Task 1: the desk and its file

**Effort:** xhigh. **Depends on:** nothing.

**Files:**
- Modify: `cli/src/cable/notices.ts`, `cli/src/cable/noticeFile.ts`
- Test: `cli/src/cable/notices.spec.ts`, `cli/src/cable/noticeFile.spec.ts`

**Interfaces, produced:**

```ts
export interface StoredNotice { /* as today */ prompted?: boolean }
/** A card that went. `prompted`: a waiting card's alone, and none of one an older CLI showed. */
export interface GoneCard { id: string; kind: NoticeKind; host: string; keys: readonly string[]; who?: NoticeCaller['who']; at: number; prompted?: boolean }
// NoticesDeps: what the kind of agent is read from goes with the card (waitingAgent, task 3)
closed(agentId: string, card: GoneCard, end: NoticeEnd): void
```

- [ ] **Step 1: the failing tests, `notices.spec.ts`.** The rig's `closed` also records `gone: Array<[string, GoneCard, NoticeEnd]>`
  (declared before the desk is built, as its constructor now calls it). A new `describe('a waiting card keeps whether its agent\'s person prompted it')`:

  | Test | Asserts |
  | --- | --- |
  | a prompt marks every waiting card of its agent, once | three `W` at `a`, one at `b`: stored `prompted` all `false`; `prompted(by('a'))` → `[true, true, true, false]`, `state.changes` +1, no card closed; again → +0 |
  | one before the card, or another agent's, marks nothing | `false` after both |
  | a proceeding or plain card carries none | no `prompted` key in `stored()`, `undefined` in `gone`, after a prompt too; a file's plain card with `prompted: true` comes back with none |
  | each end is told once with what the card kept | `it.each` over the existing `ENDS`, waiting ones: `gone` is `{ id, kind, host, keys, who, at, prompted: false }`; after a prompt, `true` |
  | kept over a restore | `true` and `false` come back in `stored()`; a later prompt sets the `false` one |
  | an older CLI's card keeps none | restored without it: after `prompted()` still none, `state.changes` +0; `done` tells `prompted: undefined` |
  | aged out at a restore is told, with what it kept | cards at `NOW - DAY` with `true`, `false`, none, and a younger one: `gone` is the three, `expired`, with their `at`; the log line and the one `changed` as today; the younger is not told |
  | found by its keys under a new id | restored unfound `keys: ['claude:s1']`: `prompted({ agentId: 'new', keys: ['claude:s1'] })` marks it, `done` by the same caller tells `true` |
  | a rouse keeps it | quiet card, prompted, `rouse` (a new question id), `done`: `gone` has the first `at` and `true` |

- [ ] **Step 2: the failing tests, `noticeFile.spec.ts`.** Three waiting cards with `prompted` `true`, `false` and none round-trip
  (`toStrictEqual`). `BAD_CARDS` gains `['a prompted that is a string', { prompted: 'true' }]`, `['a null prompted', { prompted: null }]`,
  `['a prompted that is a number', { prompted: 1 }]`.

- [ ] **Step 3: run, red.** `cd cli && npx vitest run src/cable/notices.spec.ts src/cable/noticeFile.spec.ts`. Expected: the new tests
  fail, the rest pass. Commit the specs alone: `Waiting cards: failing tests for prompted`.

- [ ] **Step 4: `noticeFile.ts`.** `isStoredNotice` takes `prompted` undefined or a boolean; `known` carries it when defined.

- [ ] **Step 5: `notices.ts`**, at these places only: the two interfaces; `Pending.prompted`; the constructor (an aged-out card is
  told `closed(…, 'expired')`; a restored waiting card keeps the file's value); `notify` (`false` for a waiting card);
  `prompted(caller)` (one scan of `mine(caller)`: `false` becomes `true`, one `changed()` if any did, then today's drop);
  `stored()`; `remove` (passes the card whole, through one small helper shared with the constructor). `devices.ts` does not
  change: for a card aged out at the start it holds no wait, so its `waitEnded` does nothing.

- [ ] **Step 6: run, green**: step 3's, then `npm run typecheck`. Commit: `Waiting cards: the desk keeps whether the person prompted`.

### Task 2: the names: 44 come, two retire

**Effort:** xhigh. **Depends on:** nothing.

**Files:**
- Modify, CLI: `cli/src/lib/dialUsageContract.ts`, `cli/src/cable/dialUsage.ts`, `cli/src/services/devices.ts`
- Modify, backend: `backend/src/types/dialUsage.ts` (the contract's copy, with `cp`), `backend/src/routes/productUsage.ts`,
  `backend/src/lib/productUsage.ts`, `backend/src/analytics/dailyDialReview.ts`
- Test, CLI: `cli/src/lib/dialUsageContract.spec.ts`, `cli/src/cable/dialUsage.spec.ts`, `cli/src/cable/dialUsageFile.spec.ts`,
  `cli/src/services/devices.spec.ts`, `cli/src/gateway/dialUsage.spec.ts`, `cli/src/gateway/productUsage.spec.ts`
- Test, backend: `backend/src/routes/productUsage.test.ts`, `backend/src/lib/voiceUsage.test.ts`,
  `backend/src/analytics/dailyDialReview.test.ts`, `backend/integration/dialUsageReview.test.ts`

**Interfaces, produced:**

```ts
// the contract, both copies; all `as const`
DIAL_WAITING_HEARD = ['claude', 'codex']; DIAL_WAITING_UNHEARD = ['claude_pane', 'codex_pane', 'other']
DIAL_WAITING_AGENTS = [...DIAL_WAITING_HEARD, ...DIAL_WAITING_UNHEARD]
DIAL_WAITING_TIMES = ['under_30s', '30s_to_2m', '2m_to_10m', '10m_to_1h', 'over_1h']
/** Counted by older CLIs alone: the backend's report route takes them; no CLI writes or sends them, no review reads them. */
DIAL_RETIRED_METRICS = ['dial_notice_answered_10m', 'dial_notice_present_answered_10m']
export type DialWaitingAgent, DialWaitingTime, DialRetiredMetric
// the 44 names in DIAL_DEVICE_METRICS; the two retired in no other list
// DialUsage
noticeShown(present: boolean): void                                  // adds dial_notice_present; was (key, present)
waitOpened(key: string, agentId: string, notice?: boolean): void     // notice: the wait is a notice's; default false
// noticeEnded is gone
```

Every reader of the two names and of `DIAL_USAGE_METRICS`, with its red test:

| Where | What changes | Red test |
| --- | --- | --- |
| contract | the lists above | names: forty-four names, five computer flags (below); the skill's names are seventeen, filtered by `/^dial_(skill\|notice)_(?!waiting_)/`; `DIAL_RETIRED_METRICS` is the two, in none of the device, file, usage and flag lists |
| `cable/dialUsage.ts` | `ShownNotice`, the map, `noticeAnswered`, `noticeEnded`, its `clear` in `stop`, the `NOTICES_PENDING_MAX` import go; `waitOpened` keeps `notice` as the wait's own | the replaced guards below |
| `services/devices.ts` | `noticeShown` passes `card.quiet`, and `waitOpened(…, true)`; so does `rouseNotice`; `closed` no longer calls `noticeEnded`; the two other callers (2076, 3460) pass nothing | the replaced guards below |
| `cable/dialUsageFile.ts` | nothing: `KNOWN` is the file list | a file with a retired name loads without it, its other names kept, and the next write has none |
| `gateway/dialUsage.ts` | nothing | `reads only the vocabulary` writes `dial_notice_answered_10m: 4` and expects it gone; `cleanDialRecord` drops it from `sent`; the two calls at 355 and 394 move to the new signatures |
| `gateway/productUsage.ts` | nothing: `clean` rebuilds from its lists | below |
| `routes/productUsage.ts` | `REPORT_NAMES` adds `DIAL_RETIRED_METRICS` | below |
| `lib/productUsage.ts` | `UsageReport`'s counters add `DialRetiredMetric` | typecheck |
| `dailyDialReview.ts` | the two `Answered` rows and the limit `Answered is the person's prompt…` go; `NAMES` follows its list | below |
| `voiceUsage.test.ts` | the names a report may carry include the retired two | the new import fails before the contract |
| `productHealth.ts`, `cableSession`, scripts, apps | none reads them | |

- [ ] **Step 1: the failing tests, contract, gateway, backend.**
  - Contract: `names the waiting cards: forty-four names, five of them computer flags` writes the 44 out from the rule above, not
    from the contract's lists, and expects `DIAL_DEVICE_METRICS` filtered by `/^dial_notice_waiting_/`, sorted, to equal them, and
    `DIAL_FLAG_METRICS` filtered the same to equal the five `_installation_days`.
  - `gateway/productUsage.spec.ts`, `a retired name an older CLI left is never sent`: a queue file whose day has
    `dial_notice_answered_10m: 3, dial_open_ok: 1` (and one day that has only the retired name), whose `dial.sent` has it, and whose
    `pending` carries only retired names. After the start and `flush()`: no body sent and not a byte of the saved queue names
    either; `dial_open_ok` arrives once; the pending id goes once, empty, is taken, and the next report follows; a pending with a
    retired and a kept name keeps its id and the kept one. (A receipt id counts once, so a first copy already taken is not doubled.)
  - `productUsage.test.ts`: `takes the waiting cards' names` (44 at 1, kept whole); `it.each(DIAL_RETIRED_METRICS)` `takes a report
    with a retired name alone, as an older CLI sends it`: 200, ingested as sent; `a retired name beside others is no unknown metric`:
    ingested whole, no `health_cli_report_unknown_metric`; `takes the dial skill's names` without the two; and, green already, an empty
    `counters` is taken (what the gateway sends for a pending left with no name).
  - `dailyDialReview.test.ts`: `never reads a retired name`: neither is in `DIAL_REVIEW_METRICS`, bare, `staff:` or `testing:`, and the
    whole review is equal with and without rows of them; no `Dial skill` row starts with `Answered` or `Quiet, answered` and no limit with
    `Answered is`; the quiet rows follow the rules
    (`Quiet: the person was with that agent`, then `Quiet, rung: …`), so 228-248 keep their two rows and order; 279-284 keeps the
    notice limit alone.
  - Integration: the reports keep sending `dial_notice_answered_10m: 1`: `productUsageTotal` has its row, `readDialRows` has none, and
    the section has no such row.

- [ ] **Step 2: the failing tests, the replaced guards.** `dialUsage.spec.ts`, each with a dial attached, its waits read 10 s after their
  end (an answer elsewhere is held that long):

  | Old test (1403-1535) | Its guard now |
  | --- | --- |
  | closed within 10 minutes, once | `waitOpened('k', 'a', true)`, 599,999 ms, `waitEnded` answered twice: one `dial_value_ring_answered_10m`, one `dial_wait_elsewhere_2m_to_10m` |
  | closed at 10 minutes | 600,000 ms: no `ring_answered`, one `dial_wait_elsewhere_over_10m` |
  | went otherwise, forgotten | `gone` then `answered`: `dial_wait_none` alone |
  | neither the person's prompt nor the dial's voice answers | two notice waits: after `turnStarted('a', true)`, a delivered voice to `b`, and a turn started before its send returned, no `dial_wait_` yet; closed, `a` is elsewhere, `b` dial |
  | shown again under its key | opened again at +540 s, answered at +1,080 s: one wait, timed from the first |
  | held quiet (five tests) | `noticeShown(true)` adds `dial_notice_present` alone and opens no wait; `noticeShown(false)` adds nothing; `noticeRoused` adds its one; an `answered` with no wait open adds nothing |
  | at most 20 open; unplug; stop | `noticeShown` keeps nothing: 25 quiet ones are 25; an unplug ends the notice's wait uncounted, a stop too (the new counts' unplug guard is task 3's) |
  | counts each notice (1378) | `count(ANSWERED)` becomes: nothing added is in `DIAL_RETIRED_METRICS` |

  The queued-words tests (738-812, 848, 963, 1009, 1109, 1133) set the notice by `waitOpened('k', 'a', notice)` and drop the two
  `noticeShown`/`noticeEnded` lines: their expectations do not change, which is the guard that `heldWaits` and queued words keep their
  behaviour.

  `devices.spec.ts` (18062-18230): the `answered` helper becomes `waits(port)`, the counts named `dial_wait_*` or
  `dial_value_ring_answered_10m`:

  | Test | Expects now |
  | --- | --- |
  | its agent's close within 10 minutes, the person's prompt before it | `dial_wait_elsewhere_2m_to_10m 1, dial_value_ring_answered_10m 1` |
  | a plain card the person's prompt closes; a relayed one closes nothing | the same |
  | a relayed prompt answers neither the card nor its ring | as today, and no `dial_wait_*` |
  | a Harness agent's plain card its next turn closes; its waiting card stays | the same, 1 each |
  | the person's prompt alone, the dial's voice | `{}` |
  | its agent's close past 10 minutes, and its agent leaving | `dial_wait_elsewhere_over_10m 1, dial_wait_none 1` |
  | a dial unplugged keeps it | still listed and closed by its agent; `{}` (task 3 adds the outcome) |
  | a notice held quiet (18183) | `dial_notice_shown 2, dial_notice_present 1`, `dial_wait_none 1` as today |
  | a quiet notice asked at its turn's end (18207) | `dial_notice_present 1, dial_notice_present_roused 1`, its waits as today |

- [ ] **Step 3: run, red.** `cd cli && npx vitest run src/lib/dialUsageContract.spec.ts src/cable/dialUsage.spec.ts
  src/cable/dialUsageFile.spec.ts src/gateway/dialUsage.spec.ts src/gateway/productUsage.spec.ts`; `npx vitest run
  src/services/devices.spec.ts -t "the dial skill's use"` (its guards on the waits pass already: they hold the behaviour through the
  change); `cd backend && npm test -- src/routes/productUsage.test.ts src/analytics/dailyDialReview.test.ts src/lib/voiceUsage.test.ts`.
  Commit the tests alone: `Waiting cards: failing tests for the names, and two old counts retired`.

- [ ] **Step 4: the code**, as the two blocks above say; then `cp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts`.

- [ ] **Step 5: run, green**: step 3's, `backend`'s `src/types/dialUsage.test.ts`, `npx vitest run src/services/devices.spec.ts` whole, and
  both typechecks (`npm run typecheck` in `cli`, `npx tsc --noEmit` in `backend`). The integration file runs on the pull request; here
  only if its MongoDB is already downloaded: a loopback replica set it starts itself, never `DATABASE_URL`. Commit: `Waiting cards: the
  names, and two old answer counts retired`.

### Task 3: the counts and the wiring

**Effort:** xhigh. **Depends on:** 1, 2.

**Files:**
- Modify: `cli/src/cable/dialUsage.ts`, `cli/src/services/devices.ts`, `cli/src/services/devicesProcess.ts`
- Test: `cli/src/cable/dialUsage.spec.ts`, `cli/src/services/devices.spec.ts`, `cli/src/services/devicesProcess.spec.ts`,
  `cli/e2e/dialUsage.e2e.ts`

**Interfaces, consumed:** task 1's `GoneCard`; task 2's lists, types and signatures. **Produced:**

```ts
// cable/dialUsage.ts: type-only imports of NoticeCaller and NoticeEnd
export type WaitingOutcome = `answered_${DialWaitingTime}` | 'unprompted' | 'maybe' | 'none' | 'unknown'
/** The kind of agent a card is, from what a caller and a card both hold, so a card's shown and its end agree. */
export function waitingAgent(card: Pick<NoticeCaller, 'host' | 'keys' | 'who'>): DialWaitingAgent
export function waitingOutcome(agent: DialWaitingAgent, end: NoticeEnd, prompted: boolean, ms: number): WaitingOutcome
// DialUsage: each adds the kind's installation_days and one name; no state, no `attaches` gate
waitingShown(agent: DialWaitingAgent): void
waitingEnded(agent: DialWaitingAgent, outcome: WaitingOutcome): void
// DevicesDeps
/** Called with what this part runs as the core's first view lands. Absent inside the core's process, as `agentsRead`. */
onFirstView?: (run: () => void) => void
```

The kind: the engine is `who.engine` when there is a `who`, else the first key's (`<engine>:<session>`); neither `claude`
nor `codex` → `other`; `host === 'harness'` → `<engine>_pane`.

- [ ] **Step 1: the failing tests, `dialUsage.spec.ts`.**

  ```ts
  type WaitingEnd = Exclude<NoticeEnd, 'replaced' | 'prompted'> // the two no waiting card has
  /** What each end is, prompted and not, for an agent whose prompts the devices hear. */
  const HEARD = { done: ['answered_under_30s', 'unprompted'], tapped: ['maybe', 'maybe'], sixth: ['maybe', 'none'],
    full: ['maybe', 'none'], gone: ['maybe', 'none'], detached: ['maybe', 'none'], expired: ['maybe', 'none'],
  } as const satisfies Record<WaitingEnd, readonly [WaitingOutcome, WaitingOutcome]>
  ```
  - `it.each` 5 agents × 7 ends × prompted or not (70 rows): `claude`, `codex` by `HEARD`; `claude_pane`, `codex_pane`, `other`
    `answered_under_30s` for `done`, else `unknown`, either way.
  - Named: `claude and codex: nothing without a prompt can be answered`: every end and every time below, `prompted` false: never
    `answered_*`.
  - `it.each` times, `done` and prompted: -3_600_000 and -1 (a clock set back), 0, 29_999 → `under_30s`; 30_000, 119_999 →
    `30s_to_2m`; 120_000, 599_999 → `2m_to_10m`; 600_000, 3_599_999 → `10m_to_1h`; 3_600_000, 86_399_999 → `over_1h`.
  - `waitingAgent`: `{ host: 'orca', keys: ['claude:s'] }` → `claude`; codex → `codex`; host `harness` → `claude_pane`, `codex_pane`;
    `{ host: '', keys: [], who: { engine: 'codex', … } }` → `codex`; `who.engine` `''`, no key and no `who`, `keys: ['herdr:w1:p1']`,
    and a harness host with no key → `other`.
  - No dial attached in any: `waitingShown('claude')` adds the flag and `shown`; `waitingEnded('claude_pane', 'unknown')` the flag and
    `unknown`; every pair the table gives, with `shown` and the flags, is exactly the contract's 44 names.

- [ ] **Step 2: the failing tests, `devices.spec.ts`**, a `describe` beside `the dial skill's use`. `waiting(port)` is `counted(port)`
  filtered to `dial_notice_waiting_`, the prefix cut; each test expects the whole of it (`toEqual`):

  | Test | Expects |
  | --- | --- |
  | outside Claude Code: shown, the person's prompt, `--done` 55 s after | `claude_shown 1, claude_answered_30s_to_2m 1, claude_installation_days 1` |
  | the same with a relayed prompt only | `claude_unprompted 1` beside shown and flag |
  | prompted by the dial's words (the `inboxPoll` pattern at 9422), then `--done` at once | `claude_answered_under_30s 1` |
  | outside Codex, its session ends: not prompted; prompted | `codex_none 1`; `codex_maybe 1` |
  | a pane's agent: turn_started, `--done`; another, the dial unplugged | `claude_pane_answered_under_30s 1, claude_pane_unknown 1, claude_pane_shown 2` |
  | no engine, tapped with no list holding it | `other_shown 1, other_unknown 1` |
  | codex, a caller no list holds, tapped | `codex_shown 1, codex_maybe 1` |
  | unplugged, then prompted and `--done`; unplugged, `--done` alone (task 2's unplug guard, completed) | answered; unprompted |
  | two waiting cards (the second queued) and a plain one, `--done all` | `claude_shown 2, claude_unprompted 2`, nothing of the plain one |
  | held quiet, and roused then prompted (beside 18183 and 18207) | each has its `shown` and one outcome: `unprompted`; `answered_*` |
  | a stop with a Harness pane's card open, then a second run on the same folder that closes it | one `claude_pane_shown`, one `claude_pane_answered_*`, no `unknown` |
  | prompted, a stop, a second run, `--done` | `claude_answered_*`, one shown |
  | an older CLI's card in the file, closed by its agent | `{}` |
  | `faults: ['dialUsage']` | the notice is still shown, `--done` still answers `closed: 1` |

  And the hold, on a file of cards 24 hours old with `prompted: false`, `start` given `agentsRead` and `onFirstView` (its helper passes
  both through), the core's `signedIn` false until the view:
  - `kept when that view says signed in`: nothing before it, `claude_none 1` after, on the day of the view;
  - `lost when it says not signed in`, though the account signs in afterwards;
  - `at most 20`: 20 aged-out cards (four agents of five), then a card shown and closed before the view: `claude_none 20` and nothing
    of the 21st and 22nd;
  - `a card shown and closed before the view`, with room: both count at it, the time as it was at the close;
  - `dropped when the devices stop`: stopped before the view, then the view: no file;
  - `inside the core's process` (neither given): counted at the start.

  `counts each notice the devices answer…` (17975) gains `dial_notice_waiting_claude_pane_shown: 1` and its flag.

- [ ] **Step 3: the failing test, `devicesProcess.spec.ts`**: `run what the devices registered as the first view lands, once`: not at a
  failed or misshapen answer; at the first view, after `signedIn()` reads it; not at the second. Devices that register nothing start.

- [ ] **Step 4: run, red.** `cd cli && npx vitest run src/cable/dialUsage.spec.ts src/services/devicesProcess.spec.ts` and
  `npx vitest run src/services/devices.spec.ts -t 'waiting cards'`. Commit the three specs alone: `Waiting cards: failing tests for what
  each became`.

- [ ] **Step 5: `dialUsage.ts`**: the two functions beside `dialEngine` and `dialHost` (times through `bucket()`, edges 30 s, 2 min,
  10 min, 1 h) and the two methods through the file's `add`. One cast, where the kind and the outcome make a name: step 1 pins it.

- [ ] **Step 6: `devicesProcess.ts`**: the first view that lands sets the view, then runs what `onFirstView` was given, kept there as
  `onCoreGone`'s is.

- [ ] **Step 7: `devices.ts`.**
  - Above `const notices` (its constructor calls `closed`, so the list and the helper come first and read neither `notices` nor
    anything made after it): the held counts and one helper used by both calls: no view yet (`deps.agentsRead?.() === false`) → kept
    if fewer than `NOTICES_PENDING_MAX`, else not counted; otherwise `count(run)`. `deps.onFirstView?.(…)` counts what is held, in
    order, and empties it.
  - `closed`: before its `replaced` return, a card whose `prompted` is defined is told ended, with
    `waitingOutcome(agent, end, card.prompted, wallClock() - card.at)` worked out then, not as the hold is counted.
  - `noticeShown`: a waiting card is told shown, by `waitingAgent(noticeCaller(ask))`.
  - `stop`: the hold is emptied where the counts stop, before `usageFile.close()`.

- [ ] **Step 8: run, green**: step 4's, then `npx vitest run src/services/devices.spec.ts src/services/devicesProcess.spec.ts
  src/services/inline.spec.ts` and `npm run typecheck`. Commit: `Waiting cards: what each became is counted`.

- [ ] **Step 9: `e2e/dialUsage.e2e.ts`** (its own commit: it needs the daemon, so its first run is the pull request's; **never on this Mac**).
  Two flows change and the header comment with them; the other two close before any prompt, as now:
  - `away` (answered): after the ring, `await turn(away, 'connected', 2)`, then `await done(away)`.
  - `left` (left): after the rouse and its silent end, no `done` and no next turn: `left.type('!exit')` (the fake engine runs its
    `SessionEnd` hook and no prompt hook), then wait for the dial's `question.close` of it (45 s; the list drops an ended session
    after 10.5 s).
  - `skill` loses both retired names and gains `dial_notice_waiting_claude_installation_days: 1, dial_notice_waiting_claude_shown: 4,
    dial_notice_waiting_claude_unprompted: 2, dial_notice_waiting_claude_none: 1`. The five `answered_` names add up to 1, in the file
    and in the reports (by `DIAL_WAITING_TIMES`: which one depends on the runner); no other `dial_notice_waiting_` name and neither
    retired name is in either. The three waits stay three (`left`'s ends as gone).

  `tsc` does not read `cli/e2e`. Check its types from a config in the session scratchpad that extends `cli/tsconfig.json`, includes this
  file alone and sets `noEmit`, `rootDir` to `cli`, `incremental: false`, an empty `exclude` and `typeRoots` to `cli`'s: the one error is
  `src/testing/placeNode.ts(105,121)`, there before this change. Commit: `Waiting cards: one answered, one left, end to end`.

### Task 4: the review's section and the docs

**Effort:** high. **Depends on:** 2.

**Files:**
- Modify: `backend/src/analytics/dailyDialReview.ts`, `docs/product-measurement.md`
- Test: `backend/src/analytics/dailyDialReview.test.ts`, `backend/integration/dialUsageReview.test.ts`

**Interfaces, consumed:** task 2's four `DIAL_WAITING_*` lists.

- [ ] **Step 1: the failing tests.** Section `Waiting cards`, after `Dial skill`, through the existing `line()`, each row's computers
  the kind's `installation_days`, its events the row's sum, in `DIAL_WAITING_AGENTS` order: `<kind>: shown`; `<kind>: answered, under
  30 s`, `30 s to 2 min`, `2 to 10 min`, `10 min to 1 h`, `over 1 h`; then for the heard kinds `<kind>: closed, no prompt`,
  `<kind>: maybe`, `<kind>: none`, and for the unheard `<kind>: cannot tell`.
  - unit: with 6 computers and counts of each, `claude`'s nine rows and `claude_pane`'s seven, in that order, with their values;
    `claude` has no `cannot tell`, `other` no `maybe`; 4 computers show `<5` on computers and events; a kind with nothing has no row;
    `staff:` stays in the team's; the limits contain the text below and `limits.at(-1)` stays the second look's.
  - integration: the report's counters gain `dial_notice_waiting_claude_installation_days: 1, dial_notice_waiting_claude_shown: 2,
    dial_notice_waiting_claude_answered_30s_to_2m: 1`; outside the team 5 computers, 10 shown, 5 answered; the team `<5`. The test's
    plan assertions (two reads, `IXSCAN { dayUtc, metric }`, examined equals returned) then cover the longer `$in`.
- [ ] **Step 2: run, red.** `cd backend && npm test -- src/analytics/dailyDialReview.test.ts` (integration as in task 2). Commit the tests alone.
- [ ] **Step 3: the section**, and one line in `limits` before the last: `Waiting cards: shown counts on the day a card was shown, its
  outcome on the day it ended, so a rate divides by the ended, every outcome added, never by shown.`
- [ ] **Step 4: `docs/product-measurement.md`.** One row after `Do agents use the dial skill?`: question `Are waiting cards answered, and
  how fast?`; signal, the names. The interpretation says, in the file's voice:
  - what each outcome means (the spec's table and kinds); time from the card's own showing to its end, by the wall clock, a sleep
    included, a clock set back as the first; shown includes a card held quiet or queued; rates divide by the ended, never by shown;
    at most 20 cards, 5 waiting an agent, 24 hours each;
  - a cron or `/loop` prompt and a program that types read as the person's: `none` is at least what is shown, and some `answered` and
    `maybe` are not the person's;
  - prompts the devices do not hear (Codex hooks not trusted, `HARNESS_DEVICE_OBSERVED=off`, typed while the devices restart, an
    answer in a permission or question screen, Codex words sent into a running turn) leave the card not prompted: what is shown as
    `none` and `unprompted` is at most the cards nobody prompted, plus those;
  - a prompt about something else makes a forgotten card `maybe`, never `answered`; a session opened before CLI 0.7.3 may not know
    `--done`: `maybe` or `none`;
  - a card an older CLI showed is never counted; a lost or unreadable card file leaves a `shown` with no outcome; a computer signed in or
    out between the two has one of them;
  - a crash of the devices loses at most the last 5 s of counts, and the last 1 s of changes to the cards (a prompt not remembered, or
    an end counted again, at most once more); a stop's, an update's and, outside panes, an unplug's cards are kept and counted later;
  - a card aged out while the devices were down, 20 at most, counts on the day of the first view; devices stopped before it count none.

  In the rows beside it:
  - `Do agents use the dial skill?`: both retired names and their sentences go (`Answered is…`, `A proceeding or plain card also counts
    answered…`, `A turn start never spends…`, `Each waiting card counts on its own…`, `present answered is…`); kept, as the waits': a card
    that goes any other way counts its wait as gone, and a devices restart loses the open ones. Added: what each kept name answers and
    why (the spec's "Kept" list; `dial_notice_waiting` is asks, also with no dial or limited); the two names ended with this CLI, older
    CLIs still send them, their rows stay until their 396-day TTL and no review reads them.
  - `Does the dial shorten an agent's wait?`: its times are never read as a waiting card's; a waiting card that rang is in it, as the one
    count that says where it was answered.
  - `Did the dial give value?` read against this change: nothing in it names the two.
- [ ] **Step 5: run, green**, step 2's; `grep -n 'answered_10m' docs/product-measurement.md` finds the sentence on the two ended names and the
  `dial_value_*` ones alone. Commit: `Waiting cards: the review and the docs`.

---

## Verification

Final head, after the review. Nothing here touches production, a real account, real `codex` or `claude`, or a real dial.

1. **The pull request's own CI** (from `scripts/ci-plan.py` `select` on this plan's paths): `cli` (typecheck, four test shards),
   `backend` (unit and integration), `companions`, `pty`, `firmware`, `website`, `cross-read-scan`, `process-checks`, `windows-e2e` on
   x64 (`cli/src/cable/`, about 16 min), `linux-e2e`. A person should see `ci/required` green. No run by hand.
2. **`cli/e2e/dialUsage.e2e.ts`** runs in that `linux-e2e` because the pull request modifies it (hint 5.9 min), on Linux, against the
   in-memory backend, a throwaway home, data folder and ports, a fake engine and a pseudo-terminal dial, with the test's made-up
   account. The six dial app eval files run beside it, as `devices.ts` changes. Never on this Mac. If it fails, read its log; nothing
   is re-run by hand.
3. **What PR CI does not run:** `python3 scripts/local-checks.py --run` from a clean tree at the final commit; its output goes in the
   pull request before it is marked ready. These paths select `cli-core` alone (`npm run test:core`: `src/core` and
   `src/services`, 100% a file). It starts no daemon, no fake dial and no real engine: `devices.spec.ts` stands in for the dial's
   session, `vitest.setup.ts` gives a throwaway `HOME`, data and runtime folder, and what its specs spawn is `git init` in a temporary
   folder, `/bin/sh`, `bash`, and Node stand-ins (a fake podman among them).
4. **Nothing needs the maintainer's own login or eye.** After the backend release, then the CLI release, the section appears in the
   team's review once five computers count.

**Workflow:** none proposed: the changed e2e file runs on every pull request that touches it.

**Numbers** (backend rule 5: production is not measured; these are bounds, worked out from the names):

| What | Bound |
| --- | --- |
| Backend rows | 44 names × 3 (`''`, `staff:`, `testing:`) = 132 a day; 3,696 in the review's 28 days; 52,272 in the 396-day TTL. The two retired ones stop growing as CLIs update |
| `dial-usage.json` | all 44 at 100,000: 2,266 bytes a day (the two that go: 76 less), 79,310 in 35 days, of 131,072. A computer with `claude` and `claude_pane` cards, 18 names of two digits: 880 bytes a day, 30,800 in 35 days. Past the limit the writer drops the oldest days first, as today, after the gateway has read them |
| `dial-notices.json` | `,"prompted":false` 17 bytes × 20 cards = 340, of 32,768 |
| A report | 64 names and 8 KiB at most, as today: the longest new name is 50 characters, today's longest 51; more names go in the next report |
| Memory | the hold: 20 closures at most, gone at the first view or the stop. The `notices` map (20 entries) is gone |

## Draft text for the pull request

> **What data leaves the computer**
>
> Numbers only, under 44 fixed names: `dial_notice_waiting_<claude|codex|claude_pane|codex_pane|other>_` and `shown`,
> `answered_<under_30s|30s_to_2m|2m_to_10m|10m_to_1h|over_1h>`, `installation_days` (0 or 1 a day); `unprompted`, `maybe`,
> `none` for `claude` and `codex`; `unknown` for the other three. Two names stop: `dial_notice_answered_10m` and
> `dial_notice_present_answered_10m`.
>
> - **Where they go:** `dial-usage.json` in the daemon's data folder (35 days, 128 KiB at most), then the gateway's queue
>   file there (`product-usage/`), then the gateway's existing signed-in usage report to Harness's backend, which adds them
>   to that day's totals in `product_usage_totals` (day, name, number; the team's and testers' under names of their own; gone
>   after 396 days). The totals hold no account, computer, dial or card. The account is read for the permission and to tell
>   the team, and is not stored with them. The report's random id is kept 4 days, so that one sent twice counts once; its
>   release, platform and channel are the report's as today, and none of these names is split by them. No new kind of
>   request, no new recipient.
> - **Who reads them:** in the code, the team's `usage:daily` review alone, where fewer than five computers of a kind shows
>   `<5`, the cards beside them too.
> - **Opt-out:** the account's own "Share product usage data" (in the Desktop: Settings → Experimental), or `harness privacy
>   off`: the counts go on in `dial-usage.json` and stay on the computer, and what it holds from before sharing is turned on
>   again is never sent. From then the backend refuses the account's reports; what it had taken before stays in the totals,
>   which name nobody. Signed out, nothing is counted.
> - **What never leaves:** the card's line, suggestion and id; which agent it was (only its kind above), the session, folder,
>   path, app, machine and dial; the prompt or the answer; the time of day a card was shown or ended, or the time between
>   (only one of five ranges, for an answered one, and the UTC day of each count). A report goes at most every 5 minutes, and
>   no total keeps when it came. The new `prompted` mark of a card stays in `dial-notices.json` on this computer.
>
> **Old rows, old CLIs:** nothing in the database changes; the two names' rows stay until their TTL and nothing reads them. The
> backend goes on taking them from older CLIs, so their reports are whole and count no unknown name.
>
> **Platforms:** macOS, Linux, Windows, the same. **Rollout:** backend, then CLI; an older backend drops the new names and keeps
> the rest of a report, and one with new names alone it refuses: that report is dropped, never sent again.
