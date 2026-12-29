# Dial: an agent stopped on its usage quota rings as needs-you (#5343) Implementation Plan

> **For agentic workers:** execute this plan as docs/joining.md phase 3 says, task by task, each red first. Use
> superpowers:test-driven-development in each task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When Claude Code or Codex stops on its account's usage quota, every dial that says `needs` gets one Needs you
row for that agent (`Usage limit reached · Resets 15:40`), ringing under the notify limits, with Reply where the agent's
route takes words; the next turn start clears it.

**Architecture:** A pure recognizer, `cli/src/cable/quotaStop.ts`, with its fixture table. `Needs` (`cable/needs.ts`)
keeps one quota row per agent, kind `pane`. The devices feed it from two places. Codex: the core's existing turn-error
card, read in `toCable` (the core's Codex rule in `core/cardText.ts` goes). Claude Code: the harness-device plugin's
`StopFailure` and `Stop` hook, which runs the recognizer and sends the devices' listener only `{ kind, limit, resets }`.
Reply sends the person's words as they are, through the card route (`ReplySends`), so a Harness pane's delivery and
#5331's held lines apply unchanged.

**Tech Stack:** TypeScript, vitest, Node's `Intl`.

**Spec:** `docs/plans/2026-12-14-dial-quota-needs-you-design.md`. Read both. Base: `main` at `48d67ef957`.

## Global Constraints

- The core changes only by removing the Codex rule from `cli/src/core/cardText.ts` and its spec case. No other file
  under `cli/src/core/` changes; `architecture.coreFiles.txt` and `architecture.coreSpecs.txt` do not change.
- No payload text leaves the hook: the listener gets `type`, `engine`, `sessionId`, `kind`, `limit?`, `resets?`. No
  quota text, line, session id or agent id in any log line.
- Copy, word for word: `Usage limit reached`, `<limit> limit reached`, `Out of credits`, ` · Resets <when>`.
- `cli/src/services/` files stay at 100% per-file coverage (`npm run test:core`).
- This machine: `HARNESS_TEST_WORKERS=4` for `test:core`. Tests use a throwaway home; never a real account's quota.
- No fixed sleeps in tests: fake timers and `eventually`, as the specs around them.
- Platforms: the CLI on macOS, Windows and Linux. No firmware change.

## Review Focus

1. **A burst of the same stop** (Claude Code fires `StopFailure` up to 14 times a minute for one limit,
   anthropics/claude-code#91419): one row, one ring. Pinned in Task 7.
2. **An answer that quotes the quota sentence** (an agent working on this very feature): no row. Pinned in Tasks 1
   and 5.
3. **A reset across a day, a zone in parentheses, a 12-hour computer**: the right local text. Pinned in Task 1.
4. **Reply pressed twice, or again after a reconnect**: typed once. Pinned in Task 8.
5. **A stop of a session no list holds, or of a cloud agent**: no row, no throw. Pinned in Task 7.

## Questions for the leader

1. **A Codex quota stop rings twice in one tick.** Its failed-turn card already rings (alert, "A failed turn still
   rings"), and the new row rings too. Proceeding with both unless you say otherwise. The alternative is to send that
   error card silent for a quota stop, in the devices' dispatch only.
   **Answer (leader, 2026-12-14):** a recognized quota stop is ONE entry on the cable dials. The Needs you row replaces
   the failed-turn card for that turn: no second card, silent or not. Other clients (the app, the Wi-Fi device) keep the
   core's error frame and card unchanged. Both sides are pinned in Task 7.
2. **The Wi-Fi device's card after the rule goes:** it shows Codex's own text with links dropped. Today's rule matches
   only an ASCII apostrophe, and current Codex writes `You’ve`, so most real stops already reach it unrewritten.
   Proceeding as you decided: before and after go in the PR. Making `services/wifi.ts` use `quotaLine` too would be one
   import, but it is outside the item.
3. **Texts outside the table, not recognized:** Codex's `Your workspace is out of credits…` and `You hit your spend
   cap…` (codex-rs `error.rs`), and Claude Code's `Fable 5 requires usage credits…`, `<Model> limit reached`, monthly
   and team budget. The table is the contract, so they stay out unless you add rows.

## Task graph

| Task | Depends on | Parallel with |
|---|---|---|
| 1 Recognizer and fixtures | none | 2, 3 |
| 2 The core's Codex rule removed | none | 1, 3 |
| 3 Needs' quota row, Notices.sounds | none | 1, 2 |
| 4 Reply verbatim (ReplySends, cableSession) | 3 | 5, 6 |
| 5 The hook: StopFailure and Stop | 1 | 4, 6 |
| 6 The listener's `quota` | 1 | 4, 5 |
| 7 The devices: rows from Codex and the listener, clears | 1, 3, 6 | 5 |
| 8 The devices: Reply on the row | 4, 7 | none |
| 9 Gates and evidence | all | none |

Commands run from `cli/`.

---

### Task 1: The recognizer and its fixtures

**Files:**
- Create: `cli/src/cable/quotaStop.ts`
- Create: `cli/src/cable/__fixtures__/quotaStops.ts`
- Test: `cli/src/cable/quotaStop.spec.ts`

**Interfaces:**
- Consumes: `localOffsetMin` from `cable/dialClock.ts`.
- Produces (`quotaStop.ts`, imports nothing else):
  ```ts
  export type QuotaKind = 'session' | 'weekly' | 'model' | 'usage' | 'credits' | 'spend' | 'monthly' | 'spend-limit' | 'team'
  export interface QuotaStop { kind: QuotaKind; limit?: string; resets?: number }   // resets: epoch ms
  export interface QuotaReport extends QuotaStop { type: 'quota'; engine: 'claude'; sessionId: string }
  export const QUOTA_TEXT_MAX = 400
  export const QUOTA_LIMIT = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/
  export function quotaStop(text: string, now: number, offsetMin?: (atMs: number) => number): QuotaStop | null
  export function quotaLine(stop: QuotaStop, now: number, clock: { h24: boolean; offsetMin(atMs: number): number }): string
  /** The listener's check: kind known; limit only on 'model' and matching QUOTA_LIMIT; resets a safe integer; no other key. */
  export function isQuotaStop(value: unknown): value is QuotaStop
  ```
- Produces (`__fixtures__/quotaStops.ts`, for this spec, Task 7's and #5326's):
  ```ts
  export interface QuotaCase { engine: 'claude' | 'codex'; row: string; text: string; now: number; offsetMin: number; stop: QuotaStop | null; line?: string }
  export const QUOTA_CASES: readonly QuotaCase[]
  ```

- [ ] **Step 1: Write the fixture table and the failing spec**

  `QUOTA_CASES`: every row has `offsetMin: 420`. `row` names the issue table's row. Times:
  A = `1797235200000` (2026-12-14T08:00Z, Mon 15:00 local), B = `1796346000000` (2026-12-04T01:00Z),
  C = `1797217200000` (2026-12-14T03:00Z), D = `1785891600000` (2026-08-05T01:00Z).

  | engine | text (exact; `’` where shown) | now | stop | line |
  |---|---|---|---|---|
  | claude | `You've hit your session limit · resets 3:45pm` | A | `{ kind: 'session', resets: 1797237900000 }` | `Usage limit reached · Resets 15:45` |
  | claude | `You've hit your 5-hour limit · resets 3:45pm` | A | same | same |
  | claude | `You've hit your weekly limit · resets Mon 12:00am` | A | `{ kind: 'weekly', resets: 1797786000000 }` | `Usage limit reached · Resets Mon 00:00` |
  | claude | `You've hit your weekly limit · resets Dec 17 at 3:50pm (UTC)` (#5324's capture) | A | `{ kind: 'weekly', resets: 1797522600000 }` | `Usage limit reached · Resets Thu 22:50` |
  | claude | `You've hit your session limit · resets 3pm (Europe/Paris)` | A | `{ kind: 'session', resets: 1797256800000 }` | `Usage limit reached · Resets 21:00` |
  | claude | `You've hit your Opus limit · resets 3:45pm` | A | `{ kind: 'model', limit: 'Opus', resets: 1797237900000 }` | `Opus limit reached · Resets 15:45` |
  | claude | `You're out of usage credits` | A | `{ kind: 'credits' }` | `Out of credits` |
  | claude | `You’re out of usage credits. /model to switch models.` | A | `{ kind: 'credits' }` | `Out of credits` |
  | claude | `Usage limit reached · wrapping up` | A | `null` | |
  | claude | `API Error: Rate limit reached` (a bare `rate_limit` StopFailure) | A | `null` | |
  | claude | `You've used 85% of your session limit · resets 3:45pm` | A | `null` | |
  | claude | `As the dial says: You've hit your session limit · resets 3:45pm` | A | `null` | |
  | codex | `You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 4th, 2026 11:31 AM.` | B | `{ kind: 'usage', resets: 1796358660000 }` | `Usage limit reached · Resets 11:31` |
  | codex | `You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Aug 5th, 2026 11:09 AM.` (the core spec's real rollout) | D | `{ kind: 'usage', resets: 1785902940000 }` | `Usage limit reached · Resets 11:09` |
  | codex | `You’ve hit your usage limit. Try again at 1:36 PM.` | C | `{ kind: 'usage', resets: 1797230160000 }` | `Usage limit reached · Resets 13:36` |
  | codex | `You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again later.` | A | `{ kind: 'usage' }` | `Usage limit reached` |
  | codex | `You’ve hit your usage limit. To get more access now, send a request to your admin or try again later.` | A | `{ kind: 'usage' }` | `Usage limit reached` |
  | codex | `You’ve hit your usage limit for GPT-5.3-Codex-Spark. Switch to another model now, or try again at 1:36 PM.` | C | `{ kind: 'model', limit: 'GPT-5.3-Codex-Spark', resets: 1797230160000 }` | `GPT-5.3-Codex-Spark limit reached · Resets 13:36` |
  | codex | `Selected model is at capacity. Please try a different model.` | A | `null` | |

  A comment over the table names its sources (design D1) and says the model name in the Codex model row is
  constructed from codex-rs's format string, not a real account's text.

  Tests in `quotaStop.spec.ts`:
  - `it.each(QUOTA_CASES)('$engine: $text')`: `quotaStop(text, now, () => offsetMin)` equals `stop`; when `stop`,
    `quotaLine(stop, now, { h24: true, offsetMin: () => offsetMin })` equals `line`.
  - `every Codex row reads the same with its links dropped, as the core sends it`: for each codex case,
    `quotaStop(text.replace(/\s*(?:visit\s+)?https?:\/\/\S+/gi, ''), now, () => 420)` equals `stop`.
  - `a 12-hour computer`: `quotaLine({ kind: 'session', resets: 1797237900000 }, A, { h24: false, offsetMin: () => 420 })`
    is `Usage limit reached · Resets 3:45 PM`.
  - `a week or more ahead names the date`: `quotaLine({ kind: 'weekly', resets: 1797926400000 }, A, …h24 true)` is
    `Usage limit reached · Resets Dec 22 15:00`.
  - `no reset it cannot trust`: `You’ve hit your usage limit. Try again at 1:36 PM.` at A (past today) gives
    `{ kind: 'usage' }`; `… · resets 3:45pm (Mars/Base)` gives `{ kind: 'session' }`; a Codex date 40 days ahead
    gives no `resets`.
  - `a name it cannot keep is no model`: `You've hit your <script> limit · resets 3pm` gives `{ kind: 'usage', resets }`
    (not `model`).
  - `a text over QUOTA_TEXT_MAX is none`: the session row's text padded to 401 characters gives `null`.
  - `isQuotaStop`: true for each non-null `stop` of the table; false for `{ kind: 'monthly' }`,
    `{ kind: 'session', limit: 'Opus' }`, `{ kind: 'model', limit: 'a<b' }`, `{ kind: 'usage', resets: 1.5 }`,
    `{ kind: 'usage', resets: '1' }`, `{ kind: 'usage', text: 'x' }`, `null`, `[]`.
  - `the fixtures hold every row of the issue's table`: the set of `row` values covers the issue's 11 rows (list them in
    the spec as a constant).

- [ ] **Step 2: Run it to verify it fails**

  Run: `npx vitest run src/cable/quotaStop.spec.ts`
  Expected: FAIL, `Failed to resolve import "./quotaStop.js"`.

- [ ] **Step 3: Implement `quotaStop`, `quotaLine`, `isQuotaStop` in `cli/src/cable/quotaStop.ts`**

  Rules are design D1. Codex's sentence is tried first (`You['’]ve hit your usage limit` then `.` or ` for <name>.`),
  then Claude's (`You['’]ve hit your (<name>) limit`, then optionally ` · resets <when>`), then `You['’]re out of usage
  credits`, each anchored at the start of the trimmed text. Claude's name maps `session` and `5-hour` to `session`,
  `weekly` to `weekly`, `usage` to `usage`, any other name that passes `QUOTA_LIMIT` to `model`. A zone's offset at a moment comes from
  `Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })`; a `RangeError` means no reset. A wall time
  in a zone is found by two passes of its offset (the offset at the guess, then at the result), so a daylight-saving
  change lands right. A comment on the module says it is pure and why: #5326 imports it as it is.

- [ ] **Step 4: Run it to verify it passes**

  Run: `npx vitest run src/cable/quotaStop.spec.ts` and `npm run typecheck`
  Expected: PASS.

- [ ] **Step 5: Commit**

  `git add cli/src/cable/quotaStop.ts cli/src/cable/quotaStop.spec.ts cli/src/cable/__fixtures__/quotaStops.ts`
  `git commit -m "Dial quota: the recognizer and its fixtures, one per row of #5343's table"`

---

### Task 2: The core's Codex rule removed

**Files:**
- Modify: `cli/src/core/cardText.ts` (the header comment, `CODEX_USAGE_LIMIT`, `TRY_AGAIN_AT`, their branch)
- Test: `cli/src/core/cardText.spec.ts:17-28`

**Interfaces:** `deviceErrorText(message, engine)` keeps its signature.

- [ ] **Step 1: Replace the spec case**

  `it('leaves a Codex usage limit to the devices, its links dropped as any engine error')`:
  `deviceErrorText("You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Aug 5th, 2026 11:09 AM.", 'codex')`
  is `"You've hit your usage limit. to purchase more credits or try again at Aug 5th, 2026 11:09 AM."`, and
  `deviceErrorText("You've hit your usage limit.", 'codex')` is `"You've hit your usage limit."`.

- [ ] **Step 2: Run it to verify it fails**

  Run: `npx vitest run src/core/cardText.spec.ts`
  Expected: FAIL, received `Codex usage limit reached — try again Aug 5th, 2026 11:09 AM.`

- [ ] **Step 3: Delete the rule and its comment block; the header says a quota stop is the devices' (`cable/quotaStop.ts`)**

- [ ] **Step 4: Run it to verify it passes**

  Run: `npx vitest run src/core/cardText.spec.ts src/core/turns/funnel.spec.ts src/core/input.spec.ts`
  Expected: PASS (the other two compare with `deviceErrorText` itself and need no change).

- [ ] **Step 5: Record the Wi-Fi device's card before and after for the PR**: the two outputs above, and the same for
  Task 1's first Codex row (with `’`), which today's rule does not match.

- [ ] **Step 6: Commit** `git commit -m "Core: the Codex usage-limit rule leaves cardText; the devices read the stop (#5343)"`

---

### Task 3: Needs' quota row, and Notices.sounds

**Files:**
- Modify: `cli/src/cable/needs.ts`
- Modify: `cli/src/cable/notices.ts` (`ReplyPin` gains `quota?: true`; `Notices.sounds`)
- Test: `cli/src/cable/needs.spec.ts`, `cli/src/cable/notices.spec.ts`

**Interfaces:**
- Produces (`needs.ts`):
  ```ts
  export const QUOTA_ROW_ID = /^u[0-9a-f]{8}$/
  export interface QuotaAsk { line: string; host: string; session?: string; rings(): boolean }
  // Needs:
  quota(agentId: string, ask: QuotaAsk): 'rang' | 'quiet' | 'same'   // rings() asked only for a new entry
  quotaClosed(agentId: string, id?: string): boolean                 // whether a row went
  quotaPin(id: string, agentId: string): ReplyPin | undefined        // { id, agentId, engine, session, line, at, quota: true }
  ```
  `ignore(id, 'pane')` also finds a quota row by its id and removes it.
- Produces (`notices.ts`): `Notices.sounds(agentId: string, text: string): boolean`, the desk's own
  `NoticeLimits.take`; `ReplyPin.quota?: true`.

- [ ] **Step 1: Write the failing tests**

  In `needs.spec.ts`, `describe('a quota stop\'s row (#5343)')`, with the spec's `desk()` and `needs.attached(true)`
  before each (the first dial came at `now` 0 of the desk):
  - `is a pane row with its line and its place, and no Reply with no session`: `quota('a1', { line: L, host: 'harness', rings: () => true })`
    returns `'rang'`; `rows()` is `[{ id: expect.stringMatching(QUOTA_ROW_ID), agentId: 'a1', engine: 'claude', text: L, at: CLOCK, kind: 'pane', act: '', where: 'Harness', newAt: 1_000, takes: true }]`.
  - `has Reply where a card's words reach its agent`: with `session: 'claude:S1'`, `act` is `'v'` for `a1` and `''` for
    `a3` (not in `state.voice`); never `'vc'`.
  - `the same line again is the row already open, and asks no ring`: a second `quota` with the same line returns
    `'same'`, keeps id and `newAt`, and its `rings` is never called.
  - `another line takes its place under a new id`: a new id, `at` the new clock, the old id gone.
  - `quiet past the limits, and with no dial`: `rings: () => false` gives `'quiet'` and no `newAt`; after
    `attached(false)` a new line gives no `newAt` and `rings` is not called.
  - `one row an agent, each agent its own`: `a1` and `a2` give two rows.
  - `beside a pane question of the same agent, and its close leaves it`: `pane('a1', 'r1', 'Deploy?')` and a quota row
    are two rows; `paneClosed('a1')` leaves the quota row.
  - `quotaClosed takes it; with an id, that row alone`: returns `true` then `false`; a stale id returns `false` and keeps
    the newer row.
  - `quotaPin pins its row`: equals `{ id, agentId: 'a1', engine: 'claude', session: 'claude:S1', line: L, at: CLOCK, quota: true }`;
    `undefined` for another agent, another id, or a row with no session.
  - `✕ takes it off every dial`: `ignore(id, 'pane')` is `true`, `rows()` is `[]`, again `false`.

  In `notices.spec.ts`: `sounds() takes from notify's limits`: after a card of `a1` is shown (it sounded),
  `sounds('a1', 'x')` is `false`; `sounds('a2', 'x')` is `true`, then `false` within the minute.

- [ ] **Step 2: Run them to verify they fail**

  Run: `npx vitest run src/cable/needs.spec.ts src/cable/notices.spec.ts`
  Expected: FAIL, `needs.quota is not a function` and `notices.sounds is not a function`.

- [ ] **Step 3: Implement.** A map of its own, by agent (`Quota extends Asked` with `host`, `session?`); its rows go
  out with `paneRows()` through the same `prompt('pane', …)` shape but `act` from the cached voice route
  (`this.takes(this.voices, …)`) when `session` is set. The id is `u` + the first 8 hex of a uuid. Comments say why it
  is not in `panes` (a question's close and a new question replace that map's entry).

- [ ] **Step 4: Run them to verify they pass** (same command). Expected: PASS.

- [ ] **Step 5: Commit** `git commit -m "Needs: one quota row an agent, its pin, and the notify limits shared (#5343)"`

---

### Task 4: Reply sends the person's words as they are

**Files:**
- Modify: `cli/src/cable/replySends.ts` (`voice`, `ReplySendsDeps.quotaReplied`)
- Modify: `cli/src/cable/cableSession.ts:2379` (the replyId check)
- Test: `cli/src/cable/replySends.spec.ts`, `cli/src/cable/cableSession.spec.ts` (beside `PRESS`, ~:4429)

**Interfaces:**
- Consumes: `QUOTA_ROW_ID`, `ReplyPin.quota` (Task 3).
- Produces: `ReplySendsDeps.quotaReplied(agentId: string, id: string): void`. `voice(pin, words)` with `pin.quota`
  sends `words` unchanged with `what: 'card'`, and on ok calls `quotaReplied`, not `notices.replied`.

- [ ] **Step 1: Write the failing tests**

  `replySends.spec.ts`, `describe('a Voice on a quota row')`, `QPIN = { ...PIN, id: 'u0a1b2c3d', quota: true }`:
  - `sends the words as they are, and its row goes once they reached`: `send` called with
    `(QPIN.agentId, WORDS, 'card', undefined)`; `quotaReplied` with `(QPIN.agentId, 'u0a1b2c3d')`; `notices.replied` not.
  - `one send at a time`: a second `voice(QPIN, …)` while the first waits answers `Still sending.`; `send` once.
  - `held in its pane, it keeps its row`: `send` answers `{ ok: false, message: 'Not sent. Answer on the computer.' }`;
    the outcome is that; `quotaReplied` not called.
  - `another session behind its agent takes nothing`: `listed` gives another session; `Not sent. Its session changed.`

  `cableSession.spec.ts`: `a press on a quota row pins it by its id`: `voice.begin` with
  `{ agentId: 'o9', replyId: 'u0a1b2c3d' }` calls `host.replyPin('u0a1b2c3d', 'o9')`. Add `['a quota id of 7 digits', { ...PRESS, replyId: 'u0a1b2c3' }]`
  and `['a quota id in upper case', { ...PRESS, replyId: 'U0A1B2C3D' }]` to the refused table at :4645.

- [ ] **Step 2: Run them to verify they fail**

  Run: `npx vitest run src/cable/replySends.spec.ts src/cable/cableSession.spec.ts`
  Expected: FAIL: the words arrive quoted (`My reply to your dial notice …`); `replyPin` never called for `u0a1b2c3d`.

- [ ] **Step 3: Implement.** `cableSession`: `(NOTICE_CARD_ID.test(id) || QUOTA_ROW_ID.test(id))`. `ReplySends.voice`:
  the text and the "reached" call chosen by `pin.quota`; nothing else of the route changes.

- [ ] **Step 4: Run them to verify they pass** (same command). Expected: PASS.

- [ ] **Step 5: Commit** `git commit -m "Reply on a quota row: the person's words alone, by the card's route (#5343)"`

---

### Task 5: The hook: StopFailure and Stop report a quota stop

**Files:**
- Modify: `cli/src/deviceClaude/stop.ts` (`runStop`, `StopDeps`)
- Modify: `cli/src/deviceClaude/command.ts:197-203` (wire `report`, `now`)
- Modify: `plugins/harness-device/hooks/hooks.json` (a `StopFailure` entry, the `Stop` entry's command and shape)
- Modify: `plugins/harness-device/hooks/stop` (its comment: it runs for `StopFailure` too, whose output is ignored)
- Modify: `plugins/harness-device/README.md` ("When a turn stops": the quota report, what it sends, and that it never
  sends the message)
- Test: `cli/src/deviceClaude/stop.spec.ts`, `cli/src/devices/claudePlugin.spec.ts:395-421`

**Interfaces:**
- Consumes: `quotaStop`, `QuotaReport` (Task 1).
- Produces: `StopDeps.report(message: QuotaReport): Promise<unknown>` and `StopDeps.now(): number`. command.ts:
  `report: (message) => askDevices(deps.dataDir, message, { timeoutMs: NUDGE_ANSWER_MS })`, `now: Date.now`.

- [ ] **Step 1: Write the failing tests**

  `stop.spec.ts`, `describe('a quota stop (#5343)')`, `WEEKLY = "You've hit your weekly limit · resets Dec 17 at 3:50pm (UTC)"`,
  `now: () => 1797235200000`:
  - `StopFailure with quota text reports its kind and reset alone, sends no nudge and prints nothing`: input
    `{ hook_event_name: 'StopFailure', session_id, cwd, error: 'rate_limit', last_assistant_message: WEEKLY }`;
    `report` called once with exactly `{ type: 'quota', engine: 'claude', sessionId, kind: 'weekly', resets: 1797522600000 }`;
    `ask` and `out` not called; `JSON.stringify(report.mock.calls)` contains none of `weekly limit`, `resets`, `UTC`.
  - `StopFailure with no quota text reports nothing`: `it.each` over `API Error: Rate limit reached`,
    `Usage limit reached · wrapping up`, a missing `last_assistant_message`.
  - `a Stop whose whole answer is a quota stop reports it, then its nudge as before`: `report` before `ask` (call
    order), and `ask` gets `{ type: 'nudge', … ask: false }`.
  - `a Stop answer that quotes the sentence mid-text reports nothing`.
  - `a StopFailure of a headless run, a data-folder session or a plugin that is off reports nothing`.
  - `Codex's Stop never reports a quota`: engine `codex`, `last_assistant_message` a Codex quota text: `report` not called.
  - `a report that throws still sends the nudge and returns 0`.

  `claudePlugin.spec.ts`, in the Windows test: `parsed(written).hooks.StopFailure` is defined for `hooks.json` (and
  equals the carried entry).

- [ ] **Step 2: Run them to verify they fail**

  Run: `npx vitest run src/deviceClaude/stop.spec.ts src/devices/claudePlugin.spec.ts`
  Expected: FAIL: `report` never called; `StopFailure` undefined in the written hooks file.

- [ ] **Step 3: Implement.** After the existing input checks, `hook_event_name === 'StopFailure'` (Claude Code only):
  read `last_assistant_message`, report a stop, return. On `Stop` (Claude Code only): the same report first, then the
  nudge unchanged. The `StopFailure` entry in `hooks.json` is the `Stop` entry's object under a new key (no matcher:
  the hook reads the text, not the error type). `pluginFilesOn` is unchanged, so Windows keeps it: it runs only on an API
  error. README: existing installs get it at the first dial pass after the CLI update (the folder is read in place);
  a running session keeps the hooks it loaded.

- [ ] **Step 4: Run them to verify they pass** (same command, then `npm run typecheck`). Expected: PASS.

- [ ] **Step 5: Commit** `git commit -m "harness-device: StopFailure and Stop report a quota stop's kind and reset, never its text (#5343)"`

---

### Task 6: The listener's `quota`

**Files:**
- Modify: `cli/src/services/devicesListener.ts` (beside `nudgeHandler`, ~:620-647; the header comment's list)
- Test: `cli/src/services/devicesListener.spec.ts`

**Interfaces:**
- Consumes: `isQuotaStop`, `QuotaStop` (Task 1).
- Produces:
  ```ts
  export const QUOTA_PER_SECOND = 1
  export const QUOTA_MAX_BYTES = 256
  export function quotaHandler(report: (who: { engine: 'claude' | 'codex'; sessionId: string }, stop: QuotaStop) => void): ListenerHandler
  ```

- [ ] **Step 1: Write the failing tests**
  - `quota hands on the engine, the session and the stop, and answers nothing`: `{ type: 'quota', engine: 'claude', sessionId: 'S1', kind: 'model', limit: 'Opus', resets: 1797237900000 }`
    calls `report({ engine: 'claude', sessionId: 'S1' }, { kind: 'model', limit: 'Opus', resets: 1797237900000 })`;
    `handle` returns `undefined`.
  - `it.each` refused (`REFUSED`, `report` not called): engine `gemini`; a bad session id; kind `monthly`; `limit` on
    kind `session`; `limit: 'a<b'`; `resets: 1.5`; `resets: '1'`; an extra `text` key; an extra `last_assistant_message` key.
  - `its bounds`: `maxBytes` 256, `perSecond` 1.

- [ ] **Step 2: Run them to verify they fail**

  Run: `npx vitest run src/services/devicesListener.spec.ts`
  Expected: FAIL, `quotaHandler is not exported`.

- [ ] **Step 3: Implement.** Keys checked against `type, engine, sessionId, kind, limit, resets`; the stop by
  `isQuotaStop`. A refusal is counted by the listener's own per-minute line; the handler logs nothing.

- [ ] **Step 4: Run them to verify they pass** (same command). Expected: PASS.

- [ ] **Step 5: Commit** `git commit -m "Devices' listener: quota, typed and bounded (#5343)"`

---

### Task 7: The devices: a row from Codex and from the listener, and its clears

**Files:**
- Modify: `cli/src/services/devices.ts` (`toCable` ~:3984-4045; the `turn_started` branch ~:4012; `agent_deleted`
  ~:4037; `port.observed`'s `if (caller)` block ~:4357; the listener's handlers ~:3928; `dispatch`'s error branch)
- Modify: `cli/src/services/devicesListener.ts` (`QUOTA_MAX_BYTES` 256 → 512: a valid report with a 128-character
  session id, which `NOTICE_SESSION` allows, a 32-character limit and a 13-digit reset is 258 bytes)
- Test: `cli/src/services/devices.spec.ts` (a `describe('a quota stop (#5343)')` inside `the Needs you rows`, ~:12053;
  the handlers list at ~:1115 gains `'quota'` after `'nudge'`), `cli/src/services/devicesListener.spec.ts` (its bounds),
  `cli/src/services/wifi.spec.ts` (the other clients' side)

**Interfaces:**
- Consumes: Tasks 1, 3, 6.
- Produces (inside `devices.ts`): `quotaStopped(agentId: string, stop: QuotaStop, engine: 'claude' | 'codex', host: string, session?: string): void`:
  the line by `quotaLine(stop, Date.now(), { h24: cableHost.localClock().h24, offsetMin: localOffsetMin })`; `rings`:
  a dial attached and `notices.sounds(agentId, line)`; then `needs.quota`, one log line
  `[device] quota · <engine> · <kind> · <rang|quiet|same>`, and `needsChanged()`.

- [ ] **Step 1: Write the failing tests** (the spec's `devices`, `paned`, `plugged`, `NEEDS`, `rows`, `items`,
  `framed`, `eventually` helpers; times by `vi.setSystemTime(c.now)`; each expected line computed with `quotaLine` and
  `localOffsetMin`, since the test machine's zone is not fixed; Task 1 pins the texts):
  - `each Codex yes-row of QUOTA_CASES is a ringing row of its pane agent, and no failed-turn card beside it`: the card's
    text is `deviceErrorText(c.text, 'codex')`, the core's real output (it keeps a parenthesised link such as
    `(https://chatgpt.com/explore/pro),`), and reads as `c.stop` at the fixture's offset. `port.card({ type:
    'commander_event', agentId: 'h1', payload: { kind: 'error', text } })` gives one row `{ agentId: 'h1', kind: 'pane',
    text: line, act: 'v' }` with `ring: true` on the `needs` frame. The dial gets `turn.done` and no `turn.error` or
    `summary` (the leader's answer to question 1: one entry), and the core's frame is left as it came.
  - `each Codex no-row is none, and its error card is as before`, and so is `rate limit exceeded: …`: Codex retries that
    limit and fails a turn in it only once its retries are spent (codex-rs `core/src/responses_retry.rs`), with the
    server's own words after the prefix, never the quota sentence Codex writes itself for `usage_limit_reached`.
  - `wifi.spec.ts`: a Codex quota stop's failed-turn card reaches the Wi-Fi device as the core wrote it.
  - `each Claude yes-row reported on the listener is a row of the agent its session names`: the handler's
    `{ type: 'quota', engine: 'claude', sessionId: 's-h1', ...c.stop }` gives the row for `h1` (a Harness pane), and for
    an outside agent's session its row with its place.
  - `a session no list holds gets no row`, and logs `[device] quota · claude · <kind> · unlisted`.
  - `a sub-agent's and a cloud agent's error card give no row`.
  - `the same stop told again rings once` (three `StopFailure` reports of one line: one `ring`; log `rang`, `same`, `same`).
  - `two agents each get their row and their ring; a second stop of one within the minute is quiet` (today's notify
    limits, `Notices.sounds`: one row and one ring an agent).
  - `devicesListener.spec.ts`: `its bounds` is 512, and the longest report it takes is handed on whole on a real
    listener.
  - `the next turn start clears it, as an answered question`: `turn_started` for `h1` leaves `rows()` `[]` and the next
    `needs` frame without it.
  - `an outside agent's next turn-start or its session's end clears it` (`port.observed(hook('turn-start'))`).
  - `its agent deleted clears it`.
  - `no log line holds the text, a session id or an agent id`.

- [ ] **Step 2: Run them to verify they fail**

  Run: `npx vitest run src/services/devices.spec.ts -t "quota"`
  Expected: FAIL: no `quota` handler, and no row after the Codex card.

- [ ] **Step 3: Implement** the wiring in the places listed. A Codex card is read only for this computer's Codex agent
  in a pane (`paneAgent(core.agents, agentId)`, never a `cloud_` one or a sub-agent's card); its session is
  `listedAgent(agentId, own).session`. On a stop the dial's event carries `quota: true`: `dispatch` ends the turn with
  `turn.done` alone, notes no failure for the round dial's drawer, and rings nothing of its own. A listener
  report finds its agent by `noticeCaller`; one with `who` (no list holds it) is dropped. The session for a report is
  `<engine>:<sessionId>`. Each call into `notices` goes through `part.call('notices', …)`, as around it.

- [ ] **Step 4: Run them to verify they pass**

  Run: `npx vitest run src/services/devices.spec.ts src/services/devicesListener.spec.ts`
  Expected: PASS.

- [ ] **Step 5: Commit** `git commit -m "Devices: a quota stop is a Needs you row, from Codex's card and the plugin's hook (#5343)"`

---

### Task 8: The devices: Reply on the row

**Files:**
- Modify: `cli/src/services/devices.ts` (the host's `replyPin` ~:1829; `replySends`' deps ~:2504)
- Test: `cli/src/services/devices.spec.ts` (inside `on a Harness pane's card`, ~:13283, with `paneRig`)

**Interfaces:**
- Consumes: Tasks 4 and 7. `replyPin: (id, agentId) => QUOTA_ROW_ID.test(id) ? <needs.quotaPin as a PinAnswer, else { ok: false, why: 'gone' }> : notices.pin(id, agentId)`;
  `quotaReplied: (agentId, id) => { if (needs.quotaClosed(agentId, id)) needsChanged() }`.

- [ ] **Step 1: Write the failing tests** (`paneRig(…, 'codex')`, its row made by Task 7's Codex card):
  - `Reply on a quota row delivers the words as they are, once, and the row goes once delivered`: `dial.voice({ agentId: 'h1', replyId: id })`;
    `delivered()` is `['h1', WORDS, DIAL_ID]`; `tell('delivered')`; the next `needs` frame has no row; a second
    `dial.voice` with the same `replyId` gets `voice.error` `Answered elsewhere.`; `core.turns.deliver` called once.
  - `Reply held by a question open in its pane types nothing and says where to act`: `tell('rejected', 'question_open')`;
    `voice.error` is `Not sent. Answer on the computer.` (#5331's `HELD_LINES.question`); the row stays.
  - `a row of an agent whose route takes no words has no Reply`: an outside agent whose source takes no voice: `act: ''`.
  - `the words of a Claude pane's row go the same way`: the row from Task 7's listener report, `paneRig()` (claude).

- [ ] **Step 2: Run them to verify they fail**

  Run: `npx vitest run src/services/devices.spec.ts -t "quota row"`
  Expected: FAIL: `voice.error` `Answered elsewhere.` on the first press (no pin for a `u` id).

- [ ] **Step 3: Implement** the two wirings.

- [ ] **Step 4: Run them to verify they pass**

  Run: `npx vitest run src/services/devices.spec.ts src/cable/replySends.spec.ts`
  Expected: PASS.

- [ ] **Step 5: Commit** `git commit -m "Devices: Reply on a quota row, typed once, held by its pane as #5331 says (#5343)"`

---

### Task 9: Gates and evidence

- [ ] `npm run typecheck`. Expected: no errors.
- [ ] `npx vitest run src/cable src/deviceClaude src/devices/claudePlugin.spec.ts src/core/cardText.spec.ts`. Expected: PASS.
- [ ] `HARNESS_TEST_WORKERS=4 npm run test:core`. Expected: PASS at 100% for `services/devices.ts` and
  `services/devicesListener.ts`; `core/cardText.ts` at 100%. Recorded in the PR.
- [ ] From the repository root on a clean tree: `python3 scripts/local-checks.py --run` (its `--list` for these paths
  names `cli-core`, `npm run test:core`); paste its fence into the PR body before the push.
- [ ] The PR body: the red-then-green per task; the Wi-Fi device's error card before and after (Task 2, Step 5); the
  key #5326 uses (`needs.quota` / `needs.quotaClosed`, by the devices' agent id from `callerOf(engine, sessionId)`);
  "Found, not done" from the design; platforms macOS, Windows, Linux (CLI).
- [ ] The real check, through the leader: ask before taking the MacbookPro's screen. A throwaway home; a Codex pane
  fed a recorded usage-limit error; a Claude Code pane against a stub API that answers 429 with a subscription's
  weekly-limit headers, as #5324 captured its fixtures. Both ring under Needs you with the line; running each again
  clears it. Also note whether an outside Claude Code session's auto-resume clears the row.
