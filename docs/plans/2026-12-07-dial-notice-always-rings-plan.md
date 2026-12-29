# Every notice, ask and failed turn rings: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: devcrew phase 3 implements this plan task by task (red commit, then code
> commit). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With the dial's Sound on, every `harness device notify` card (a second card of the same agent too), every
permission ask or question with options, and every failed turn of the agent itself rings, whoever is with the agent and
whatever is on screen.

**Architecture:** All of it is in the devices process. `Notices` (`cli/src/cable/notices.ts`) stops reading presence and
loses the quiet hold and its rouse; a second card of an agent takes that agent's place on a dial that holds one
question an agent, asked under its own question id, which both firmwares ring; the summary rule in
`services/devices.ts` lets a failed turn past the on-screen check, and a failed turn in Clarify's turn rings as an
alert. Asks already ring with no presence rule (Task 3 pins that).

**Tech Stack:** TypeScript (Node 24), vitest, the e2e harness (`cli/e2e/harness/`).

**Spec:** `docs/plans/2026-12-07-dial-notice-always-rings-design.md`, with its "Decided cases (2026-12-07)".

## Global Constraints

- Kept as they are: one ring per item; no ring again at a reconnect, redraw or restore (restored, asked and held-again
  rows stay silent); a sub-agent's own failed turn silent; ordinary finished turns' tiers (Needs you, `rule:present`,
  `onScreen`); Clarify's `not needed`; `present` and `presentAtStop` for the Stop hook's nudge (its tally word
  `present` stays); the limits (`NOTICE_AGENT_MS` 60 s an agent, `NOTICE_SAME_MS`, 20 an hour); Sound off is the
  firmware's.
- `backend/` is not touched. `cli/src/lib/dialUsageContract.ts` is not touched: it is the same bytes as the backend's
  copy and keeps `dial_notice_present` and `dial_notice_present_roused` as names older CLIs still send.
- The notice tally line stays `[device] notify · <engine> · <result> · <kind>`; only the ` · present` suffix goes.
- No dead code left (root AGENTS.md, Code standards 2): what only the quiet hold, the rouse or the queued-silent card
  used goes in the task that makes it unused.
- Tests never touch the real daemon (port 18473), `~/.harness`, `~/.claude`, `~/.codex`, the person's tmux or a
  physical dial (cli/AGENTS.md, rule 6).
- Comments say why; copy and names follow `docs/naming-system.md`.

## Review Focus

1. A dial that attaches, or a drawer redraw, after a card rang while the person was there: the card is held, never
   asked again (Task 1 test `a card rung with the person there is held, not asked, when a dial attaches`).
2. The newer of two cards goes (`--done` by its id) while the older still waits: the older comes back held, no second
   ring (Task 2 test `the newer card going brings the older back held, never asked again`).
3. Two cards arrive while a pane question of their agent is open: at its close only the newest is asked, once
   (Task 2 test `two cards behind an open question: its close asks the newest alone`).
4. The hour's twenty: a second card of an agent whose first still waits now takes one of them, and the twenty-first
   in the hour is `limited` (Task 2 test `every card takes one of the hour`).
5. A sub-agent's failed summary with its tile on screen stays silent while its lead's failed summary rings
   (Task 3 test).

---

## Files

| File | Tasks | What changes |
|---|---|---|
| `cli/src/cable/notices.ts` | 1, 2, 5 | 1: presence, quiet, rouse out. 2: the newest card is the face; `rang`, `takeHour` out. 5: `spoken` out |
| `cli/src/cable/notices.spec.ts` | 1, 2, 5 | rig loses `present`; quiet and rouse cases go; second-card cases; 5: the dial's words leave waiting cards |
| `cli/src/cable/needs.ts`, `needs.spec.ts` | 1 | `NeedRow.quiet` and the card's quiet out |
| `cli/src/lib/dialNotice.ts`, `dialNotice.spec.ts` | 2 | `NoticeLimits.take` loses `hour`; `takeHour` out |
| `cli/src/services/devices.ts` | 1, 2, 3, 5 | 1: rouse, `rousing`, `present`, suffix out. 2: `noticeShown`, `reaskNotice` simplified. 3: summary rule order. 5: `spoke` is `prompted(caller, 'dial')` |
| `cli/src/services/devices.spec.ts` | 1, 2, 3, 5 | red tests per case; quiet cases rewritten or removed |
| `cli/src/cable/dialUsage.ts`, `dialUsage.spec.ts` | 1, 5 | `noticeShown`, `noticeRoused` out. 5: `spoken` out of `PERSONS` |
| `cli/src/cable/cableSession.ts`, `cableSession.spec.ts` | 5 | the `spoke` comments |
| `cli/e2e/deviceNotify.e2e.ts` | 5 | the dial's words leave the waiting card |
| `cli/e2e/dialUsage.e2e.ts` | 1 | the person-there notices ring; counts without present and roused |
| `cli/AGENTS.md` (devices row, line 81) | 1, 2, 5 | the quiet-card sentence out; the face is the newest card |
| `docs/product-measurement.md` (lines 155-159) | 1, 4, 5 | 1: the two names end with this CLI. 4: no "held quiet" or "queued behind" card |
| `devices/harness-pro/docs/cable.md` | 1, 3 | 1 (lines 88-89): `ring`/`take` lose the quiet-card clause. 3 (line 165): Clarify's failed end |
| `docs/cli.md` (line 33, `harness device notify`) | 4, 5 | no quiet card; the newest card is the face and rings |

Tasks 1, 2 and 3 all touch `devices.ts` and `devices.spec.ts`, so they run one after another; only 2 depends on 1.
Task 4 shares `product-measurement.md` with Task 1, so it runs after it.

---

### Task 1: A card rings whoever is with its agent

**Effort:** high. **Depends on:** none. **Case:** 1 (presence part), the decided removals.

**Files:**
- Modify: `cli/src/cable/notices.ts`, `cli/src/cable/needs.ts`, `cli/src/services/devices.ts`, `cli/src/cable/dialUsage.ts`
- Modify docs: `cli/AGENTS.md`, `docs/product-measurement.md`, `devices/harness-pro/docs/cable.md`
- Test: `cli/src/cable/notices.spec.ts`, `cli/src/cable/needs.spec.ts`, `cli/src/cable/dialUsage.spec.ts`,
  `cli/src/services/devices.spec.ts`, `cli/e2e/dialUsage.e2e.ts`

**Interfaces:**
- Produces: `NoticesDeps` without `present`; `NoticesDeps.count(engine, result, kind)` (three parameters);
  `NoticeOutcome = { result; card?: { id: string; kind: NoticeKind; rang: boolean } }` (no `quiet`); `Notices` without
  `rouse`, `rouseNeeds`, `quiet`; no `RousedCard`; `NeedCard` and `NeedRow` without `quiet`; `DialUsage` without
  `noticeShown` and `noticeRoused`. `Pending.rang`, `Notices.takeHour` and `NoticeLimits.take(agent, line, hour)` stay
  for Task 2.

- [ ] **Step 1: Write the failing tests (devices.spec.ts)**

In `describe('the person is there (…Part 2)')` (~line 9987), rename it `a notice rings with the person there`:
- the three `quiet: %s` cases on `OUTSIDE` (prompt within 120 s with Orca in front and the dial on it; a prompt exactly
  120 000 ms old; a second dial's none) become `rings: %s`, each ending `await rings(listener, OUTSIDE)`;
- `quiet: a Harness agent whose turn began within 120 s, its tile on the window in front` becomes `rings: …` with
  `processing(port); port.desk(['h1'], true); await vi.advanceTimersByTimeAsync(PRESENT_MS); await rings(listener, HARNESS)`
  (present and on screen);
- delete the `quiet` helper; `rings` keeps its assertions (one `shown:` ask for the caller, no `hold`, the log line
  `[device] notify · claude · shown · plain`, no line ending `· present`).
- add `a card rung with the person there is held, not asked, when a dial attaches`: `there(port)`, `notify(listener,
  OUTSIDE)`, then `seen.host.watching!(true)`: `shownAsks()` still one entry, `calls('hold')` one entry with the same id.

In the describe that has `plugged`, `ROUND`, `NEEDS`, `framed`, `rang`, `ring` and `processing()` (~11280-11440), add
`with its tile on screen and its turn just begun, a card rings on a dial that says needs and is asked on the dial beside it`:
`devices({ core: bound() })`, `plugged([ROUND, NEEDS], …)`, `port.card(processing())`, `port.desk(['h1'], true)`,
`const id = ring(listener, ASK, 's-h1')`, then `expect(rang(needs)).toEqual([`${id} take`])` and
`expect(framed(round, 'question').map(({ id: q, tier }) => [String(q).slice(0, 14), tier])).toEqual([[`shown:${id}`, undefined]])`.

Replace the `it.each` `each card made new at a turn's end opens its wait, and is counted as roused: %s` (~14681) with
`a card shown with the person there opens its wait as it is shown, and counts neither present nor roused`: `attached()`,
`there(port)`, ring `LINE`, advance `NOTICE_AGENT_MS`, ring `ASK`, `done` both, then
`expect(counts).not.toHaveProperty('dial_notice_present')`, `.not.toHaveProperty('dial_notice_present_roused')`, and
two `dial_wait_*` counts in all.

- [ ] **Step 2: Update the e2e (dialUsage.e2e.ts) the same way**

Header comment: the person-there paragraph and the third session's rouse paragraph say the notice rings. First session
(`there`): its turn end stays `tier: 'silent'` with `[cable] notify · silent · rule:present · present · 0ms`; its notice
is a `question` frame (`id` `/^shown:/`) for `there.id`, the log has `[device] notify · claude · shown · waiting` and no
line ending `· present`; drop the `notif.replace` row and `question.read` checks. Third session (`left`): the notice
mid-turn is a `question` frame at once; after the release its `summary` is `tier: 'silent'` (`rule:notice`, so
`silentEnds() === 2`) and no second `question` frame for `left.id` came. Expected counts: drop
`dial_notice_present: 2, dial_notice_present_roused: 1`; assert neither name is in `counts`; waits `=== 4` (the four
rung cards). Running it red is optional (about 8 minutes); PR CI runs it.

- [ ] **Step 3: Run the unit red**

Run: `cd cli && npx vitest run src/services/devices.spec.ts -t "rings with the person there|needs and is asked|neither present nor roused"`
Expected: FAIL (calls `hold`, log ends `· present`, `quiet` row with no `ring`, `dial_notice_present` counted).

- [ ] **Step 4: Commit the red**

`git add cli/src/services/devices.spec.ts cli/e2e/dialUsage.e2e.ts && git commit -m "Dial notice: red, a card rings with the person there"`

- [ ] **Step 5: Implement**

- `notices.ts`: `notify` no longer reads presence: `rang = this.deps.needs() || reaches`; the card gets
  `...(!reaches && { silent: true })` and `...(rang && { rang: true })` only. Remove `NoticesDeps.present`, the
  fourth `count` parameter, `Pending.quiet`, `.present`, `.needQuiet`, `RousedCard`, `rousedCard`, `rouse`,
  `rouseNeeds`, `quiet()`, `NeedCard.quiet`, the `needQuiet` reads in `needCard`, `reask` (`if (!card.rang)`) and
  `renews` (`!card.restored && !this.deps.held(card.agentId)`), `delete card.quiet` in `settle`, and `card.quiet` in
  `send`. Comments that explain quiet or rouse go or are rewritten (the class doc, `cardId`, `reask`, `renew`).
- `needs.ts`: remove `NeedRow.quiet`, the card's `quiet` in `cardRow`, and `!row.quiet` in `NeedsDial.rings`.
- `devices.ts`: remove `rousing` (1891, and its deletes at 2055 and 3756), the `rouse` read in the `done` branch
  (1919-1922) and its call in `finish` (1937), `rouseNotice` (2351-2362), the `present` dep (2266), the unused
  `const present` (1792), `usage.noticeShown(card.quiet)` (2342); the tally is `noticeTally(engine, result, kind)` and
  its comment no longer speaks of a quiet card. `failedLast` stays (`newsKept`).
- `dialUsage.ts`: remove `noticeShown` and `noticeRoused` (interface and body).
- Specs: `notices.spec.ts` rig drops `present`, `presentReads` and the count's fourth slot; delete
  `describe('Notices: a present caller')`, `describe('Notices: a quiet card at its turn\'s end (Part 2b)')`, the
  needs-dial `a card shown while the person is with its agent` and `a quiet card at its turn's end` describes, and every
  `rouse`/`quiet()` line in the other cases; outcomes are `{ id, kind, rang }`. `needs.spec.ts`: delete the quiet-row
  cases. `dialUsage.spec.ts`: delete the `noticeShown`/`noticeRoused` describe (~1570-1640). `devices.spec.ts`: every
  remaining case that expects a held quiet card, a rouse, `· present` on a notify line or the two counts is deleted when
  presence was its point (the Part 2b describe ~10486-10720, the needs one ~11833-11890, the Clarify control `and
  quietly once the person's own start follows` ~13566, `the continuation over, the person there again …` ~10951, the
  other-cards `a quiet one is not asked at its end …` ~14176), else made to expect the card asked (the nudge's `a notice
  rung in this turn and held quiet` ~10741 becomes `a notice rung in this turn`).
- Docs: `cli/AGENTS.md` devices row: remove from "a notice from an agent the person is with held as such a row from
  the start" through "it stays such a row)", keeping "the person being with an agent outside a pane when …" (the
  turn-end tiers and the nudge read it). `docs/product-measurement.md` 155-156: `dial_notice_present` and
  `dial_notice_present_roused` end with this CLI, older CLIs still send them and the backend keeps them. Pro
  `cable.md` 88: drop "Not on a card shown while the person was with its agent … (D1)"; 89: drop "a card shown while
  the person was with its agent too,".

- [ ] **Step 6: Run the tests**

Run: `cd cli && npm run typecheck && npx vitest run src/cable/notices.spec.ts src/cable/needs.spec.ts src/cable/dialUsage.spec.ts src/cable/dialUsageFile.spec.ts src/lib/dialUsageContract.spec.ts src/services/devices.spec.ts`
Expected: PASS, no type errors.

- [ ] **Step 7: Commit the code**

`git add` the files above and `git commit -m "Dial notice: a card rings whoever is with its agent"`.

---

### Task 2: A second card of an agent takes its place and rings

**Effort:** high. **Depends on:** Task 1. **Case:** 1 (second card).

**Files:**
- Modify: `cli/src/cable/notices.ts`, `cli/src/lib/dialNotice.ts`, `cli/src/services/devices.ts`, `cli/AGENTS.md`
- Test: `cli/src/cable/notices.spec.ts`, `cli/src/lib/dialNotice.spec.ts`, `cli/src/services/devices.spec.ts`

**Interfaces:**
- Consumes: Task 1's `NoticeOutcome` and `NoticesDeps`.
- Produces: `NoticeOutcome = { result; card?: { id: string; kind: NoticeKind } }`; `Notices.reask(agentId): void`;
  `NoticeLimits.take(agent: string, line: string): boolean`; no `NoticeLimits.takeHour`, no `Pending.rang`.

- [ ] **Step 1: Write the failing tests (notices.spec.ts, `describe('several cards an agent')`)**

```ts
it('a second waiting card rings: it takes the dial with its place, and the first one\'s question closes', () => {
  const rig = desk(); say(rig, W(1)); clear(rig)
  expect(say(rig, W(2))).toEqual({ result: 'shown', card: { id: cid(2), kind: 'waiting' } })
  expect(rig.calls).toEqual([['close', 'a', qid(1)], ['ask', 'a', qid(2), card(`${W(2)} (1/2)`)]])
  expect(rig.state.redraws).toEqual([])
  expect(rig.notices.shown('a')).toEqual({ id: cid(2), kind: 'waiting' })
  expect(rig.notices.rows('m')).toEqual([row(`${W(2)} (1/2)`)])
})
it('a plain or proceeding card behind a waiting card rings and takes the dial', () => {
  const rig = desk(); say(rig, W(1)); clear(rig); say(rig, P(1))
  expect(rig.calls).toEqual([['close', 'a', qid(1)], ['ask', 'a', qid(2), card(`${P(1)} (1/2)`)]])
})
it('the newer card going brings the older back held, never asked again', () => {
  const rig = desk(); say(rig, W(1)); say(rig, W(2)); clear(rig)
  expect(rig.notices.done(by('a'), cid(2))).toBe(1)
  expect(rig.calls).toEqual([['close', 'a', qid(2)], ['hold', 'a', qid(1), card(W(1))]])
  clear(rig); rig.notices.attached()
  expect(rig.calls).toEqual([['hold', 'a', qid(1), card(W(1))]])
})
it('two cards behind an open question: its close asks the newest alone', () => {
  // the rig's held set holds 'a' (another question of a is open); W1, then W2; then 'a' leaves it and reask('a')
  // calls: nothing while held; at reask: [['ask', 'a', qid(2), card(`${W(2)} (1/2)`)]] and no ask of qid(1)
})
it('every card takes one of the hour', () => {
  // replaces 'a card queued behind another takes none of the hour': W1 of a, then 19 cards of o2..o20 (each ended);
  // W2 of a is 'limited', and nothing is asked for it
})
```

Rewrite, not keep: `the dial shows the oldest waiting card with its place` (the newest now), `closing the card shown
brings the next up without a ring` (close the newest), `the place never pushes the line past 239 bytes` (the cut line
is W2's), `keeps five waiting cards an agent, and a sixth drops the oldest` (the face is W6). `dialNotice.spec.ts`:
delete `a quiet take counts for its agent and never for the hour`, `quiet takes leave the hour's twenty for rings` and
the `takeHour` cases (~275-310). `devices.spec.ts`: add `a second waiting notice of an agent whose first still waits is
asked on the dial, and the first one's question closes` beside Task 1's renamed describe (`port.observed(hook('turn-start'))`,
`listener.notice` ASK, advance `NOTICE_AGENT_MS`, `listener.notice` SECOND: two `shown:` asks for `ID` with different
ids, and `calls('questionClose')` names the first).

- [ ] **Step 2: Run them to see them fail**

Run: `cd cli && npx vitest run src/cable/notices.spec.ts src/services/devices.spec.ts -t "second|newer card|newest alone|one of the hour"`
Expected: FAIL (the second card is held behind the first, `rang: false`).

- [ ] **Step 3: Commit the red**

`git commit -m "Dial notice: red, a second card of an agent rings"` with the two spec files.

- [ ] **Step 4: Implement**

- `notices.ts`: `faces()` gives each agent its newest card (the last of its cards in the Map's order), `m` its count.
  `notify` drops `reaches` and `rang`: every card is new as it is shown (`renew`), takes one of the hour, and its
  outcome is `{ id, kind }`. Remove `Pending.rang`, `takeHour`, the `!card.rang` branch of `reask` (which then returns
  nothing). `settle` already closes the card that lost the face and asks the new face; the covered card is `silent` and
  comes back held. Rewrite the comments that say "its oldest waiting card" or "queued behind its agent's waiting card".
- `dialNotice.ts`: `NoticeLimits.take(agent, line)`; `Counted` loses `hour` (every entry is kept `NOTICE_HOUR_MS`,
  the longest any check reads), `takeHour` goes; its doc comments lose the quiet card.
- `devices.ts`: `noticeShown` counts every shown card as rung (`nudgeRang` from `rangInContinuation`/`rangInHold`,
  `waitOpened` unless proceeding); `reaskNotice` keeps `notices.reask(agentId)` and `needsChanged()`, no count loop.
- `devices.spec.ts`: the cases that expected `rang: false`, a card first ringing as another question closes
  (`a card that first rings as another question of its agent closes opens %s` ~14700), or the oldest card shown are made
  to expect the newest asked and the wait opened at the showing.
- `cli/AGENTS.md` devices row: "the dial showing one an agent, its oldest waiting card else its other, with its place"
  becomes "the dial showing one an agent, its newest card, rung as it comes, with its place"; drop "counted for its
  agent's own limits and not the computer's 20 an hour" wherever Task 1 left it.
- The PR body names the known case (spec, Decided cases): an outside agent's ask does not reach a dial held on the
  Harness tab (`heldOnTab` stays).

- [ ] **Step 5: Run the tests**

Run: `cd cli && npm run typecheck && npx vitest run src/cable/notices.spec.ts src/lib/dialNotice.spec.ts src/services/devices.spec.ts`
Expected: PASS.

- [ ] **Step 6: Commit the code**

`git commit -m "Dial notice: a second card of an agent takes its place and rings"` with the files above.

---

### Task 3: A failed turn rings on screen and in Clarify's turn; asks are pinned

**Effort:** high. **Depends on:** none (shares `devices.ts` and `devices.spec.ts` with Tasks 1 and 2, and Pro
`cable.md` with Task 1, so it runs before or after them). **Cases:** 3, and 2 (no code change: a pin).

**Files:**
- Modify: `cli/src/services/devices.ts` (the `summary` branch of `dispatch`, lines 1949 and 1957; its `error` branch,
  1991-1996; the `dispatch` doc comment, 1898)
- Modify docs: `devices/harness-pro/docs/cable.md` (line 165, "The quiet turn")
- Test: `cli/src/services/devices.spec.ts`

- [ ] **Step 1: Write the failing test**

Beside `a failed turn still rings` (~10382, helpers `summary`, `tiers`, `bound`):

```ts
it('a failed turn rings with the person there and its tile on screen; a sub-agent\'s stays silent', async () => {
  const { port } = devices({ core: bound(), decideTier: null, now: () => Date.now() })
  port.card({ type: 'commander_event', agentId: 'h1', payload: { kind: 'processing', text: 'Working' } })
  port.desk(['h1'], true)
  summary(port, 'h1', { recap: 'The build broke.', failed: true, subagent: true })
  summary(port, 'h1', { recap: 'The build broke.', failed: true })
  await eventually(() => expect(tiers()).toEqual([['h1', 'silent'], ['h1', 'alert']]))
  expect(logs).toContain('[cable] notify · silent · rule:subagent · subagent · 0ms')
  expect(logs.some((line) => line.includes('rule:failed'))).toBe(true)
})
```

In `describe('its end')` of Clarify's turn (~13906, helpers `onThree`, `clarified`, `opens`, `hook`, `ENDED`), replace
`that failed is a row in the drawer, and no ring (Notifications %s)` (~13983) with
`that failed rings as an alert (Notifications %s)`: after `clarified(all)` and `opens(hook('turn-error'))(all)`,
`advance(2_000)`: the `ENDED` calls are `[['turnError', [ID, '']]]` (no `turnDone`, no `list` `summary`), each dial has
one `turn.error` frame, the notify log lines are `['[cable] notify · alert · rule:failed · turn.error · 0ms']`,
`seen.host.newsKept!(ID)` is still `true`; the next turn's failure still rings. Add beside it `a failed summary in it
rings, not silent`: after `clarified(all)`, `all.port.card({ type: 'commander_event', agentId: ID, payload: { kind:
'summary', text: 'done', recap: 'The build broke.', failed: true } })`: its tier is not `silent` and no log line has
`rule:clarify`. The ordinary end's cases (`is silent, its answer on its tile`) stay as they are.

Pins for case 2, green before and after, in the describe with `question()`, `asked()` and `processing()` (~11280), on a
dial that does not say `needs`: `a pane question rings with its tile on screen and its turn just begun`
(`port.card(processing())`, `port.desk(['h1'], true)`, `port.card(question())`: `calls('question')` is
`[['h1', 'r1', QUESTIONS]]`, `calls('hold')` is `[]`) and `an outside agent's permission ask rings with the person there`
(`there(port)`, `port.observed(asked())`: one `shown:` question for `ID`, no `hold`).

- [ ] **Step 2: Run it to see it fail**

Run: `cd cli && npx vitest run src/services/devices.spec.ts -t "failed turn rings with the person there|that failed rings as an alert|failed summary in it"`
Expected: FAIL: the on-screen tier is `silent` (`rule:onScreen`); Clarify's failure is `turnDone` and a `list`
`summary` (`rule:clarify`), its failed summary `silent`.

- [ ] **Step 3: Commit the red**

`git commit -m "Dial: red, a failed turn rings on screen"` with the spec.

- [ ] **Step 4: Implement**

- Line 1949: `if (event.subagent || (onScreen && event.failed !== true))`, the noted rule unchanged; the comment above
  it says a failed turn of the agent itself rings on screen too (Ken, 2026-12-07) and a sub-agent's stays silent.
- Line 1957: `if (clarified && event.failed !== true)`.
- Lines 1991-1996: the `if (clarified)` branch goes, so a failed turn in Clarify's turn takes the `rule:failed` alert.
  `clarified` then only silences the ordinary end; the `dispatch` doc comment (1898) says so: Clarify's turn rings
  nothing but a failure.
- Pro `cable.md` line 165: "failed, `turn.done` and a `list` one, no `turn.error`" becomes "failed, `turn.error`, as
  any failed turn". The wait's row without `ring` (line 166) stays: Clarify's ask stays silent.

- [ ] **Step 5: Run the tests**

Run: `cd cli && npm run typecheck && npx vitest run src/services/devices.spec.ts`
Expected: PASS.

- [ ] **Step 6: Commit the code**

`git commit -m "Dial: a failed turn rings on screen and in Clarify's turn"` with `devices.ts` and Pro `cable.md`.

---

### Task 4: The notify docs say every card rings

**Effort:** medium. **Depends on:** none (shares `docs/product-measurement.md` with Task 1, so it runs after it). Docs
only: no failing test, one commit.

**Files:**
- Modify: `docs/cli.md` (line 33), `docs/product-measurement.md` (lines 156-159)

- [ ] **Step 1: Edit**

- `docs/cli.md`, the `harness device notify` row: "The dial shows one an agent, its oldest waiting card else its other"
  becomes "its newest card"; a newer card rings and takes the dial, and the one it covered comes back as a row with no
  sound when it goes. Remove from "When the person is already with that agent" through "the turn's end makes no second
  sound."
- `docs/product-measurement.md`: line 156 loses "held quiet or queued behind another too"; lines 158-159 lose "held
  quiet" and "not held quiet", keeping what still holds for CLIs before this one only where the row already says so.

- [ ] **Step 2: Commit**

`git commit -m "Docs: every notify card rings"` with the two files.

---

### Task 5: The dial's words count as a typed prompt

**Effort:** high. **Depends on:** Task 3 (shares `devices.ts` and `devices.spec.ts`). Added after the plan's go (Ken,
2026-12-07): the person's words from the dial no longer close every card of their agent.

**Files:**
- Modify: `cli/src/cable/notices.ts` (`Notices.spoken()` and the `spoken` end removed; the `prompted` comment names the
  dial's words and the undone close of 2026-11-30), `cli/src/services/devices.ts` (the host's `spoke`: an outside
  agent's `notices.prompted(caller, 'dial')`, found by its entry's keys; the notice block comment),
  `cli/src/cable/dialUsage.ts` (`PERSONS` loses `spoken`), `cli/src/cable/cableSession.ts` (the `spoke` doc comment)
- Modify docs: the spec's "Decided cases", `docs/cli.md` (the notify row), `cli/AGENTS.md` (the devices row),
  `docs/product-measurement.md` (the waiting cards row)
- Test: `cli/src/cable/notices.spec.ts`, `cli/src/services/devices.spec.ts`, `cli/src/cable/dialUsage.spec.ts`,
  `cli/src/cable/cableSession.spec.ts` (comments), `cli/e2e/deviceNotify.e2e.ts`

- [x] **Red:** in `notices.spec.ts`, `the dial's words close the other card of their agent by said, and leave its
  waiting cards` (listed, shown, held again, prompted) and `every end there is is in the table of ends` (fails while
  `spoken` is an end); in `devices.spec.ts`, through the host's `spoke`: the waiting card stays listed and not closed
  on the dial, and its `--done` is answered on the dial; the proceeding card goes by voice; queued words leave it; the
  waiting counts' `plain words of the dial` cases leave the waiting cards, prompted (`maybe` when the agent leaves).
  `deviceNotify.e2e.ts`: words its mod took take the plain card and leave the waiting one on the dial and in `--list`.
- [x] **Green:** as in Files. Words held behind a turn or steered into it start none, so the host's `spoke` is where
  they count, as they arrive; the hook's `dial` start stays and finds nothing more to close. A Harness agent's are its
  next turn start, as before. A Voice on one card (`replied`) is unchanged.
- [x] **Docs:** one commit after the code.

---

### Task 6: Unplugging keeps the cards

**Effort:** high. **Depends on:** Task 5 (shares `notices.ts`, `devices.ts` and their specs). Added after the plan's go
(Ken, 2026-12-07): the last dial's unplug no longer ends a Harness agent's cards. No core change: the core tells a
Harness agent's turn start only while a dial listens (`core/main.ts`), so a plain card a prompt during the unplug would
have closed is held again on replug, with no ring.

**Files:**
- Modify: `cli/src/cable/notices.ts` (`Notices.detached()`, the `detached` end and its `NOTICE_REASON` entry removed),
  `cli/src/services/devices.ts` (`dialAttached` calls `notices.attached()` only as a dial comes; the stop's comment)
- Modify docs: the spec's "Decided cases", `docs/cli.md` (the notify row), `cli/AGENTS.md` (the devices row),
  `docs/product-measurement.md` (the waits and the waiting cards rows)
- Test: `cli/src/cable/notices.spec.ts`, `cli/src/services/devices.spec.ts`, `cli/src/cable/dialUsage.spec.ts`

- [x] **Red:** in `notices.spec.ts`, `NOTICE_REASON names each end and no other` (fails while `detached` is an end),
  and a dial that attaches holds a Harness agent's card as another's; in `devices.spec.ts`, through `dialAttached`, a
  Harness agent's plain and waiting card each stay through the last dial's unplug (nothing closed, still in `--list`)
  and are held, not asked, as a dial comes back; the waiting counts' Harness pane case makes no `unknown` at the unplug.
  No e2e asserted the old end.
- [x] **Green:** as in Files.
- [x] **Docs:** one commit after the code.

---

### Task 7: An agent's leaving keeps its waiting cards

**Effort:** xhigh. **Depends on:** Task 6 (shares `notices.ts`, `devices.ts` and their specs). Added after the plan's go
(Ken, 2026-12-07): an agent's exit or crash no longer ends its waiting cards. No core change: Harness reopens an agent
under its own id and session, and Claude Code's and Codex's plain resume keep the session id.

**Files:**
- Modify: `cli/src/cable/notices.ts` (`Notices.ended()` marks the waiting cards `unfound` and removes the others;
  `faces()`, `card()`, `tapped()` and `pin()` skip an `unfound` card; `mine()` finds one by the caller's first key, its
  session's or its pane's, as `look` does), `cli/src/services/devices.ts` (`noticeWait` keys a waiting card's wait by
  its id alone, as it may come back under another agent's id; the notice comments)
- Modify docs: the spec's "Decided cases", `docs/cli.md` (the notify row), `cli/AGENTS.md` (the devices row),
  `docs/product-measurement.md` (the notice and waiting cards rows)
- Test: `cli/src/cable/notices.spec.ts`, `cli/src/services/devices.spec.ts`, `cli/src/cable/replySends.spec.ts`,
  `cli/e2e/dialUsage.e2e.ts`

- [x] **Red:** in `notices.spec.ts`, `describe('its agent's leaving keeps its waiting cards')` (the plain card goes, the
  waiting ones stay pending with no face, row or need; neither answered nor tapped; found again by id, session, pane or
  as a reopened Harness agent, held with no ring; its session's next card rings alone; another session in the same pane
  takes none, a Harness agent back with another conversation ends them `cleared`) and `a waiting card whose agent left
  and never came back goes at its 24 hours`; in `devices.spec.ts`, `describe('its agent's leaving keeps its waiting
  card')` through the outside list's drop and `agent_deleted`, the waits (no wait ends at the leave; a card found again
  under another agent's id keeps its wait to its close) and the waiting counts (no outcome at the leave, one at the
  card's day). `dialUsage.e2e.ts`: the exited session's card leaves the dial and stays in `--list`, with no outcome and
  three waits.
- [x] **Green:** as in Files. The specs that ended a waiting card by its agent's leaving end it a day on, or use a plain
  card where the leave was the point.
- [x] **Docs:** one commit after the code.

---

## Verification

All on the developer's Mac in this worktree, or on GitHub's runners; nothing against production, the real daemon
(port 18473), `~/.harness`, `~/.claude`, `~/.codex`, the person's tmux or a physical dial.

1. **Types and the touched specs, local:** `cd cli && npm run typecheck`, then
   `npx vitest run src/cable/notices.spec.ts src/cable/needs.spec.ts src/cable/dialUsage.spec.ts src/cable/dialUsageFile.spec.ts src/lib/dialNotice.spec.ts src/lib/dialUsageContract.spec.ts src/services/devices.spec.ts`.
   PR CI's `cli` component runs the whole unit suite too.
2. **`npm run test:core`, local, required:** `src/services/devices.ts` is under it (every file in `src/services/` at
   100% statements, branches, functions and lines). PR CI does not run it (docs/validation-and-release.md); run it once
   on the final head and paste its receipt in the PR.
3. **`cli/e2e/dialUsage.e2e.ts`, on PR CI:** changed, so `linux-e2e` runs it (ubuntu-24.04). It runs the real daemon
   through `IsolatedDaemon` (a throwaway home, data folder and port), signed in to the in-memory `FakeBackend` (its
   test account), outside Claude Code sessions from the fake engine on a private tmux, and a fake dial on the desk. It
   shows: the person-there notice as a `question` frame, no `· present` in the log, the day's counts with no
   `dial_notice_present(_roused)` and four waits. Locally if wanted: `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/dialUsage.e2e.ts` (about 8 minutes).
4. **Selected by PR CI on their own:** the dial app eval's six e2e files (a change to `services/devices.ts`,
   `LINUX_E2E_APP_EVAL_FILES`), and `windows-e2e` on x64 (a change under `cli/src/cable/`), which runs the dial end to
   end on a stand-in dial on `windows-latest`.
5. **The other e2e files that drive notices and the nudge, unchanged so not selected:** `e2e/deviceNotify.e2e.ts`
   (about 4 minutes), `e2e/dialNeeds.e2e.ts` (about 2), `e2e/deviceStopLook.e2e.ts` (about 3). Run on GitHub by hand:
   Actions, CI, Run workflow on the branch, scope `linux-e2e`, e2e_files
   `e2e/deviceNotify.e2e.ts e2e/dialNeeds.e2e.ts e2e/deviceStopLook.e2e.ts`; or locally with the command of check 3.
   Isolated the same way (check 3).
6. **Ken's own ear, after release, not a gate:** his dial with Sound on, an agent he is with: a card, a second card, a
   permission ask and a failed turn each ring. A round dial on the published firmware 0.0.94 still stays quiet for the
   agent on its face (spec, Decided cases).
7. **The Pro's checks, on PR CI:** Tasks 1 and 3 change `devices/harness-pro/docs/cable.md`, which brings in the `pro`
   subcomponent's checks (`scripts/ci-plan.py` `SUBCOMPONENTS`); Max's run only if PR CI selects them for that file.

Proposal, not part of this plan: `scripts/ci-plan.py` could select `deviceNotify.e2e.ts` and `dialNeeds.e2e.ts` when
`cli/src/cable/notices.ts` or `needs.ts` changes, as it does for `hookWait.e2e.ts`.

## Decisions (2026-12-07)

1. A second card takes its agent's face and is asked under its own id; the older one's question closes and comes back
   held, silent, when the newer goes. A plain or proceeding card after a waiting one does the same (Task 2).
2. Clarify's ask stays silent; a failed turn in Clarify's turn rings as an alert (Task 3).
3. `heldOnTab` stays. The PR body names the known case: an outside agent's ask does not reach a dial held on the
   Harness tab.
4. Firmware is out of this PR, and the PR body names it: the round dial's published 0.0.94 does not ring a question or
   `turn.error` for the agent on its face; the Pro's `looking` silences them while its glass shows that agent.
