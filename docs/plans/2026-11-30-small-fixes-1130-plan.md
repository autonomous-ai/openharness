# Small fixes, 2026-11-30: a spoken answer is a dial answer. Implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task: a red commit (the failing tests alone),
> then the code commit. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A wait on the person answered by words from the dial (a voice, or a reviewed draft) counts
`dial_wait_dial_*`, whichever comes first of the wait's end, its turn's start and the send's return.

**Architecture:** `cli/src/cable/dialUsage.ts` marks the waits where it already decides that words reached the agent
(`deliver`, the queued branch of `noTurn`), and holds a wait that ended `answered` for 10 s before it counts
`elsewhere`. `cableSession.ts` tells one more voice end, `draft_sent`, once a draft's send succeeded. `cableHost.ts` and
`services/devices.ts` already pass every end on: no code of theirs changes. Nothing of the core's process changes.

**Tech Stack:** TypeScript, Vitest with fake timers.

**Spec:** [2026-11-30-small-fixes-1130-design.md](2026-11-30-small-fixes-1130-design.md) (the rule, 1 to 7).
Line numbers are on aa9e2aea23.

## Global Constraints

- No new metric name; no voice count, value count or bucket edge changes. A draft adds `used()` and nothing else.
- Held: at most 64 (`WAITS_MAX`), 10 s (`DELIVERED_MS`), one timer each. `stop()` counts every held one `elsewhere`; a
  detach leaves them. Past 64 the oldest counts `elsewhere` at once.
- Words mark only their own agent's waits, opened at or before `spoken` (for a draft, its `since`) and not ended before
  `since`; queued words, only notice waits. A draft follows this rule alone: it is never a tap mark (`tapped`) nor
  `answeredOnDial`.
- Agent ids stay in memory: never in a name or a log line. No new log line.
- The coverage gate is untouched. `src/cable` is outside `test:core`'s 100%; `services/devices.ts` is inside it and does
  not change.
- `cli/src/lib/dialUsageContract.ts` and `backend/src/types/dialUsage.ts` are the same bytes, held by
  `backend/src/types/dialUsage.test.ts`: the new `DialVoiceEnd` line is copied with `cp`. It is a type the backend does
  not use: no backend behavior changes and no release of it is needed.
- The pull request says: numbers from this version on do not compare with earlier days; platforms macOS, Windows, Linux.
- Comments say why. Docs in English.

## Review Focus

Each has its test in Task 1.

1. A key opened again while its earlier wait is held (a plain notice's or an outside agent's key is the same each time):
   two waits, each counted once by its own times.
2. A draft and a voice on their way to one agent: the voice keeps every count it has today, before and after the turn.
3. Words that reach the agent more than 10 s after the wait ended (a slow send): `elsewhere` once, never `dial` as well.
   The approved limit.
4. The dial unplugged while a wait is held: it still counts, `dial` or `elsewhere`.
5. A count that throws as a draft is sent: the dial is still told `sent`, and the carried text is still cleared.

---

### Task 1: words from the dial answer a wait

**Files:**
- Modify: `cli/src/lib/dialUsageContract.ts` (`DialVoiceEnd`, 148), `backend/src/types/dialUsage.ts` (its copy)
- Modify: `cli/src/cable/dialUsage.ts`
- Modify: `cli/src/cable/cableSession.ts` (the draft's `submit`, 2819-2827; the comment at 517)
- Modify: `cli/src/cable/cableHost.ts` (the comment at 150 alone)
- Test: `cli/src/cable/dialUsage.spec.ts`, `cli/src/cable/cableSession.spec.ts`, `cli/src/services/devices.spec.ts`
- Docs: `docs/product-measurement.md` (the wait row, 152), `docs/plans/2026-11-23-dial-usage-counts-design.md`
  (`## Decided`)

**Depends on:** none. **Effort:** high.

**Interfaces:**
- `DialVoiceEnd` gains `| { outcome: 'draft_sent'; agentId: string; since: number }`, commented: a reviewed draft the
  person sent; its words answer a wait, with no voice outcome of their own. Its `sent` end gains `spoken: number`.
- `DialUsage` keeps its members.

**The shape of `dialUsage.ts`** (the smallest that leaves the voices alone):
- `interface Words { agentId: string; since: number; spoken: number }`;
  `interface SentWords extends Words { working: boolean; stop: () => void }`;
  `interface Voice extends SentWords { host?: DialUsageHost }`. `const drafts: SentWords[] = []` is a list of its own beside
  `voices`, with the same bound (`VOICES_WAITING_MAX`) and timer (`DELIVERED_MS`), dropped by `stop()` as `voices` is.
- `Wait` gains `notice: boolean`, read once at `waitOpened` (`notices.has(key)`): a card's end can forget its notice before
  queued words are told.
- The held waits are a `Set`, oldest first, of `{ wait, endedAt, bucket, stop }`. Not a map by key: a key comes again.
- `reached(words: Words, queued: boolean): void` is the one place words mark waits: sets `onDial` on the
  open waits of that agent with `at <= spoken` (and `notice` when queued), and counts `dial_wait_dial_<bucket>` at once for
  the held ones that match and have `endedAt >= since`, stopping their timers.
- `deliver` takes the words and calls `reached(words, false)`, for both of its callers; `noTurn` calls
  `reached(voice, true)` in its queued branch only.
- `voiceEnded`: `used()`, then `other` returns, then `draft_sent` is handled and returns **before**
  `dial_voice_installation_days`. The last `else` takes any end with an `agentId` and a `since`, so a missed branch
  compiles and counts a draft as a sent voice.
- A draft's send that returns after its turn started **reads** `unwaited` by the voice's two conditions (`at >= since`,
  within 10 s) and does not delete it: a voice may still own that start. Otherwise it waits in `drafts`.
- `turnStarted` keeps its whole voice path as it is, and beside it takes that agent's oldest waiting draft
  with `reached(…, false)`. A draft never enters the choice of `voice`, `unwaited`, `delivered`, `lastSent` or `prompted`.
- A draft's 10 s end (or the 17th's push): working at the send → `reached(…, true)`, else nothing.
- `waitEnded` with `answered`: the value counts as today, at once; `onDial` counts at once; else held. `gone` as today.

- [ ] **Step 1: Red tests in `cli/src/cable/dialUsage.spec.ts`,** in a new `describe('a wait answered by the dial\'s words')`
  with the file's `rig()`. Advance at least 1 ms between an earlier `turnStarted` and a `since`: a start in the same
  millisecond is taken as the voice's own. Each expects `prefixed('dial_wait_')`.

  ```ts
  /** The dial attached, a wait of agent a open: a notice's, or a prompt's. */
  const waiting = (notice = false) => {
    const r = rig()
    r.usage.attached(true)
    if (notice) r.usage.noticeShown('k', false)
    r.usage.waitOpened('k', 'a')
    return { ...r, waits: () => r.prefixed('dial_wait_') }
  }
  const sent = (since = Date.now(), agentId = 'a') => ({ outcome: 'sent', agentId, since }) as const
  const draft = (since = Date.now(), agentId = 'a') => ({ outcome: 'draft_sent', agentId, since }) as const
  ```

  Red today, each `['dial_wait_dial_under_30s']`:
  - `the agent closes its card in the turn the voice started`: `waiting(true)`; `voiceEnded(sent())`; `turnStarted('a', true)`;
    +5,000; `waitEnded('k', 'answered')`; asserted at once, with no hold.
  - `the wait ends before its turn's start is counted`: `voiceEnded(sent())`; `waitEnded`; expect `[]`; `turnStarted('a')`;
    asserted at once; after +20,000 still that one.
  - `the wait ends and the turn starts before the send returns`: `since = Date.now()`; +100; `waitEnded`; `turnStarted('a')`;
    +900; `voiceEnded(sent(since))`.
  - `a voice queued into a working agent that holds a card, closed later`: `working.add('a')`; `waiting(true)`;
    `voiceEnded(sent())`; +15,000; `waitEnded`.
  - `…and closed before the 10 s are over`: the same, `waitEnded` at +5,000, expect `[]`; at +10,000 that one.
  - `a draft whose turn starts after its send returned`, `…before it returned` (the second and third above with `draft`),
    and `a queued draft marks a notice's wait only` (a notice's `dial`; `waiting(false)` the same way `elsewhere`).
    Each draft test also asserts `prefixed('dial_voice_')`, `prefixed('dial_value_')` equal those of a run with
    `{ outcome: 'other' }` in the draft's place.
  - `a draft beside a voice changes none of its counts` (Review Focus 2), by `prefixed('dial_voice_')`: (i) `draft()`, then
    `sent()`, one `turnStarted('a')` → `dial_voice_delivered` 1, and after +10,000 no `queued`, no `failed`;
    (ii) `since`, `turnStarted('a')`, `draft(since)`, `sent(since)` → delivered 1 (the start was not spent by the draft);
    (iii) a draft to `b` then a voice to `a` within 30 s → no `redirected_30s`; (iv) `draft()`, `turnStarted('a')`,
    `turnAborted('a')` → no `interrupted_10s`; (v) `announce`d away, `draft()`, `turnStarted('a')` → no
    `dial_value_done_away_prompted_10m`, and with `turnStarted('a', true)` 1.
  - `at most 16 drafts wait, the oldest ended by a 17th`: `waiting(true)`, `working.add('a')`, `draft()` to a, 16 to b;
    `waitEnded('k', 'answered')` → `dial` at once.
  - `a key opened again while its earlier wait is held` (1): `waitEnded('k')`; +1; `waitOpened('k', 'a')`;
    `voiceEnded(sent())`; `turnStarted('a')`; `waitEnded('k')` → one `dial`; at +10,000 also one `elsewhere`.
  - `an unplug leaves the held ones` (4): two held, of a and b; `attached(false)`; the voice to a begun before their end is
    told and its turn starts → a's `dial`; at 10,000 b's `elsewhere`.
  - the hold: `nothing at 9,999 ms, elsewhere at 10,000`; `the 65th held counts the oldest` (65 opened and ended in turn → 1
    count at once, 65 after 10,000); `stop() counts every one held, once` (2 held → 2, `vi.getTimerCount()` 0, after
    10,000 still 2).

  Controls, all `['dial_wait_elsewhere_under_30s']` once +20,000 ran, green before and after:
  `it.each(['sent', 'draft_sent'])` for: no turn and an idle agent; words to agent `b`, whose turn starts; a wait opened
  1 ms after `since` (and one opened at `since` exactly is `dial`, which is red today); a wait ended 1 ms before `since`;
  queued words with a prompt's wait; words that reach 10,000 ms after the end (3). And for the voice alone: `failed`
  (`send_failed`), `failed` `refused` to a held agent, `cancelled`, each then `turnStarted('a')`. The red commit has no
  `draft_sent` type yet: Vitest does not check types, so no cast is written for it.

  In `every name it adds is in DIAL_FILE_METRICS`, the loop gains one `draft_sent` for its id.

- [ ] **Step 2: The tests that expect an immediate `elsewhere`,** changed only by `vi.advanceTimersByTime(10_000)`, said so
  in the commit and the pull request. The expected lists stay. In `dialUsage.spec.ts`: `an agent shown past the hour …`
  (before its `dial_wait_` expect, 222), `wait buckets …` (after the loop), `answered on the dial or after a tap …` (after
  `waitEnded('k1')` and after `waitEnded('k4')`), `past 64 open waits …` (after `m65`'s end), `a detach drops open waits`
  (after the first `waitEnded`, and before the last expect). In `devices.spec.ts` none changes: its `waits` read after
  `port.stop()`, whose `usage.stop()` counts the held ones before the file closes. They belong to the **red** commit
  (an added wait passes on today's code too).

- [ ] **Step 3: Red tests in `cli/src/cable/cableSession.spec.ts`,** in `describe('task voice draft over the cable')`, with
  `voiceEnded: vi.fn()` on the host and the file's `stillClock()`:
  - `a sent draft tells the counts when its send began, once`: `sendTurn` records `began = Date.now()`, then
    `vi.setSystemTime(began + 500)`, and answers `{ ok: true }`; record, `send`, `send` again →
    `voiceEnded.mock.calls` equals `[[{ outcome: 'other' }], [{ outcome: 'draft_sent', agentId: 'a2', since: began }]]`.
  - `a draft whose send returns nothing is told too` (`sendTurn` answers `undefined`: today that is a sent draft).
  - `it.each` refused (`{ ok: false }`), thrown, discarded, still unsent: `voiceEnded.mock.calls` is
    `[[{ outcome: 'other' }]]` (green before and after).
  - `a count that throws as a draft is sent changes nothing the dial is told` (5): a `carryId` draft as the file's carried
    quote test makes it, `voiceEnded` throws → the receipt is `{ sent: true, carryId: 'quote' }`, and that carry is gone
    (the next recording with it answers `voice.error`).

- [ ] **Step 4: Red tests in `cli/src/services/devices.spec.ts`,** in `describe('the waits on the person and the interrupt')`
  (17506), fake timers, through `seen.host.voiceEnded!({ outcome: 'sent', agentId, since: Date.now() })` and the real
  events, read by `waits(port)`. At least 1 ms between an earlier turn start and the voice. `counted` stops the port,
  which flushes what is held as `elsewhere`: the words must land first.
  - `an outside agent's wait closed by the turn its voice started is the dial's`: `hook('session-start')`, `attach`,
    `hook('turn-start')`, `asked()`, +1,000, the voice to `ID`, `hook('turn-start')` →
    `{ dial_wait_dial_under_30s: 1 }`.
  - `an other notice card closed by that turn is the dial's, an outside agent's and a Harness agent's`: `withNotices()`; a
    plain line from sess-1 (`listener.notice({ text, engine: 'claude', sessionId: 'sess-1' })`) and from h1; the voices
    to `ID` and `h1`; `hook('turn-start')` and h1's `turn_started` → `{ dial_wait_dial_under_30s: 2 }`.
  - `a waiting card its agent closes after the voice is the dial's`: h1's `Waiting · Connect the VPN`, the voice,
    `turn_started`, +5,000, `done(listener, 's-h1', …)` → `{ dial_wait_dial_under_30s: 1 }`.
  - `a Harness agent's question ended by the turn its voice started is the dial's`: `question('q1')`, the voice to `h1`,
    `turn_started` → `{ dial_wait_dial_under_30s: 1 }`.
  - control: `a voice to another agent leaves it elsewhere`: the question of h1 ended by its own turn, the voice to `ID` →
    `{ dial_wait_elsewhere_under_30s: 1 }`.

- [ ] **Step 5: Run and see them fail.**
  `cd cli && npx vitest run src/cable/dialUsage.spec.ts src/cable/cableSession.spec.ts` and
  `npx vitest run src/services/devices.spec.ts -t "the waits on the person"`. Expected: the tests called red fail, with
  `elsewhere` in place of `dial` (the hold's: a count too early), the controls and every other test pass. **Commit red.**

- [ ] **Step 6: Implement.** The contract line, then `cp cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts`;
  `dialUsage.ts` as shaped above; in `cableSession.ts` the draft's `submit` takes `const since = Date.now()` on the line
  before `sendTurn` and calls `this.voiceEnded({ outcome: 'draft_sent', agentId: recipient, since })` right after the
  refusal's return, through the method that swallows a count's throw. Comments: `waitEnded`'s hold says why (the wait ends
  before its turn's start is counted, or before the send returns); the two `voiceEnded` comments (`cableSession.ts` 517,
  `cableHost.ts` 150) add a reviewed draft's send, apart from its recording's `other`.

- [ ] **Step 7: Docs.** `docs/product-measurement.md`, the wait row: "on the dial" is an answer or a tap there, or words
  from it, spoken or a reviewed draft, that reached the agent (a turn within 10 s or while they were on their way; or
  queued behind its turn, for a notice alone); an answer elsewhere is counted 10 s after it, in case the dial's words come;
  numbers from the CLI that brings this do not compare with earlier ones. `2026-11-23-dial-usage-counts-design.md`,
  `## Decided`, one bullet (harness-pm, 2026-11-30): the same rule, with a link to the spec.

- [ ] **Step 8: Run and see them pass.** The three spec files whole, `src/cable/cableVoice.spec.ts`,
  `src/cable/cableHost.spec.ts`, `src/lib/dialUsageContract.spec.ts`; `npm run typecheck` in `cli` and in `backend`;
  `cd backend && npx vitest run src/types/dialUsage.test.ts`; `cmp cli/src/lib/dialUsageContract.ts
  backend/src/types/dialUsage.ts` prints nothing; `git diff --stat aa9e2aea23 -- cli/src/core cli/src/services/devices.ts
  cli/src/architecture.coreFiles.txt` prints nothing. **Commit code** (docs in it).

Every other consumer of `DialVoiceEnd` was read (aa9e2aea23): `cableHost.ts` 904 and `devices.ts` 1659 pass it on,
`cableSession.ts` `finishVoice`/`dropRecording` only make ends, and `cableVoice.spec.ts` asserts the recording's one end,
which stays. No exhaustive switch, e2e file or testing helper names its outcomes.

---

## Verification

1. **Unit:** Task 1's Step 8, on the final head.
2. **Local gate, from a clean tree, once, on the final head:** `python3 scripts/local-checks.py --run`. Its list for these
   paths (`--list`, run while planning) is **`cli-core`** alone (`npm run test:core` in `cli`), for
   `services/devices.spec.ts`. Its fence goes in the pull request before it is marked ready.
3. **The pull request's own CI, by path** (`scripts/ci-plan.py select`): `cli`, `backend` (it reads the contract, and its
   copy changes), `pty`, `companions`, `cross-read-scan` and `windows-e2e` (`cli/src/cable/`), which is the Windows proof.
   Seen: `ci/required` green.
4. **End to end, a spoken answer: none.** No e2e file has a voice answer a wait: `dialUsage.e2e.ts` is the only one that
   reads `dial_wait_*`, and it sends no voice. The change is timing inside one module, and `devices.spec.ts` drives it
   through the devices' real order of events. The Windows UTM VM and the Dell are not available and not needed.
5. **End to end, regression, one run of `cli/e2e/dialUsage.e2e.ts`** (its three waits now count 10 s after their end, plus
   the file's 5 s write, inside its 30 s wait; about 6 minutes). `linux-e2e` does not select it, as the file does not
   change. By hand on GitHub: **CI → Run workflow**, `scope=linux-e2e`, `e2e_files=cli/e2e/dialUsage.e2e.ts`, only if the
   orchestrator hands out the run; otherwise on this Mac:
   ```bash
   cd cli && TMPDIR=/tmp E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts e2e/dialUsage.e2e.ts
   ```
   Isolated by the harness: an `IsolatedDaemon` in a throwaway home with its own data folder, port and tmux server, the
   in-memory `FakeBackend`, a fixture sign-in, fake engines and a `FakeDial` on a pseudo-terminal. No production, no real
   account, never the person's daemon (18473), `~/.claude`, `~/.codex` or tmux. Seen: the file passes.

No check needs the user.

## Summary

1 task. Longest chain: 1.

## Open questions

None.
