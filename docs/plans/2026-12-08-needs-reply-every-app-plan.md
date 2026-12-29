# Needs you: Reply | Clarify for agents in every app (#4829) Implementation Plan

> **For agentic workers:** execute this plan as [docs/joining.md](../joining.md) phase 3 says: one implementer a task,
> test first (red commit, then green), tasks that share a file never at the same time. Steps use checkbox (`- [ ]`)
> syntax for tracking.

> **Changed during implementation (2026-12-08).** Where the tasks below say otherwise, this holds:
> - Codex works like Claude Code (Diego): a Codex card is typed where its hook named a pane that pins its session, as
>   Claude Code's is (`cardTyper`).
> - A Codex queue that was tried is its card's only way, never followed by typing into the pane: a failed one answers the
>   queue's own sentence, one that timed out `<name> did not answer.` (it may have queued the words). The test "a Codex
>   card whose queue refused it is typed into its pane" is replaced by this.
> - Clarify is Claude Code's and Codex's (`clarifies`), where its turn can be told: a Harness pane, or outside with a hook
>   heard and Harness's plugin reporting its stops. The Global Constraint "Clarify stays Claude Code's alone" is replaced.
> - `paneSpoken` is removed (review): plain words that reached a Harness pane by the delivery are told to the notices as
>   they reach it (`paneSend`), and a `turn.send` frame's `spoke` keeps nothing for a later one.
> - A card's press on a Claude Code no route reaches yet waits up to 5 s for its mod's poll before it answers
>   `voiceRefusal`'s sentence (`ObservedSource.routeSoon`, `ReplySends.route`), as "Routes" in the prior design waits for
>   words: after the devices restart a press before the mod polled again was told to enable a plugin that was on (the
>   e2e). No wait while Harness's plugin is off in the session's home, where no mod polls.

**Goal:** A Needs you card of a live agent in any app, and in a Harness tab, has Reply (and Clarify for Claude Code) on
the round dial and the Pro; a card whose session is gone leaves the Needs you rows until it is listed again.

**Architecture:** The core lets the devices process deliver turns (`TURN_DELIVERERS` gains `devices`), and that process
wires `turns.deliver`/`cancelDelivery`/`onDelivery` through `services/turnsLink.ts` as Agent Messages and the agent
browser do. In the devices, a new `cable/paneDelivery.ts` sends a Harness agent's card words (and plain words to a
Harness agent with a card on the dials) by delivery with the 20 s / 65 s rule; `cardAct` loses P6 and `once`; the
observed source types a card's words for any engine whose hook named its caller; Claude Code with no route gets Reply
that answers `voiceRefusal`'s sentence; the Needs you rows leave out a card whose agent is not listed or has ended.

**Tech Stack:** TypeScript (Node), vitest; the daemon's devices process (`cli/src/cable/`, `cli/src/services/devices*.ts`),
one line of `cli/src/core/api.ts`; the e2e harness (`cli/e2e/`).

**Spec:** [2026-12-08-needs-reply-every-app-design.md](2026-12-08-needs-reply-every-app-design.md). Prior design:
[2026-11-30-notice-reply-design.md](2026-11-30-notice-reply-design.md) ("Routes", "A Harness pane", "Ends", "Clarify's
turn"). Issue autonomous-ai/openharness#4829. Branch `fix/4829-needs-reply-every-app` from `main` 9dcc3d278b.

## Global Constraints

- No firmware change. The round dial and the Pro already draw `act` `v`/`vc` (`devices/harness-pro/firmware/main/cable/pro_cable.c:894`).
- No new visible copy. Only these existing sentences, verbatim: `<name> is busy. Say it when it is done.`,
  `Not sent. Try again.`, `<name> did not answer.`, and `voiceRefusal`'s own (`For voice, run: harness device claude
  enable`, `Restart Claude Code for voice.`, an adapter's). A sentence still needed goes to the PM as a draft first.
- The core: `TURN_DELIVERERS` gains `'devices'` and its comment says why; nothing else under `cli/src/core/` changes, and
  `src/architecture.coreFiles.txt` gains no line ([cli/AGENTS.md](../../cli/AGENTS.md#protect-the-core), core rule 7).
- `PANE_QUEUED_MS = 20_000` (still `queued`: taken back); `PANE_WAIT_MS = 65_000` from the press (being written: waited
  for, no longer).
- A pane delivery's id is `dial:` + `randomUUID()`, a new one each press. Never `team:` or `program:`: the core treats
  those prefixes as Agent Messages' and acknowledged input's (`lib/sessionInput.ts`, `core/deliveries.ts`).
- Only a Harness agent with an open card (a card on the dials, `notices.shown(agentId)`) takes plain words by delivery;
  every other dial voice keeps `turns.send` (spec, Design).
- Clarify stays Claude Code's alone (`card.engine === 'claude'`, `ReplySends.clarify`).
- A card whose session is gone is left out of the Needs you rows only: not closed, no ring, no `notice.close`, its
  drawer row and question frame for the other dials unchanged; back as it was when listed again.
- Log lines say fixed words only: never a card's line, its id, the words, or a session id (`e2e/dialNeeds.e2e.ts`
  `logHolds`).
- 100% per-file coverage for `src/core/` and `src/services/` (`npm run test:core`). Comments say why (cli/AGENTS.md rule 7).
- Never open, read or grep `cli/src/testing/dialAppEval/heldOut.ts`, `cli/src/testing/dialAppEval/baseline.json`,
  `cli/e2e/dialAppEvalHeldOut.e2e.ts`, `docs/plans/*holdout*`/`*heldout*`, or anything under `cli/evals` (`grep -l`
  only). A recursive grep over `cli/src` or `cli/e2e` passes `--exclude=heldOut.ts --exclude=baseline.json
  --exclude=dialAppEvalHeldOut.e2e.ts`. Never run `harness device` commands.

## Review Focus

1. **The cancel at 20 s races a write already under way.** The core's `cancelDelivery` takes back nothing, then
   `delivered` comes at 30 s: the press reads reached, never busy. Test in Task 7.
2. **Devices inside the core's process** (`HARNESSD_SERVICES=none`, Harness OS): `onDelivery` hears every service's
   deliveries. Another id (an Agent Messages `team:` one) settles no press. Test in Task 7.
3. **No core, or the link gone mid-press.** A delivery with no core never left: `rejected` `no_core`, `Not sent. Try
   again.`; one whose answer was lost is `unknown`, `<name> did not answer.`; the card stays both times. Tests in Tasks 2
   and 7.
4. **A Codex session its daemon serves** (0.167+, `codexServed.ts`): its hook's caller is the daemon, not the process in
   the pane, so nothing says which thread the pane holds. Without a queue it gets no card typing and no button (the
   spec's own reason: the caller is what makes the pane known to hold that conversation). Test in Task 5.
5. **A gone card coming back** returns with no ring and no screen on a dial that already rang it; a `who` card (never on
   a list) keeps its row as today. Tests in Tasks 3 and 9.

---

## Files

| File | Change | Task |
|---|---|---|
| `cli/src/core/api.ts`, `api.spec.ts` | `TURN_DELIVERERS` gains `'devices'` | 1 |
| `cli/src/core/AGENTS.md`, `cli/src/services/AGENTS.md` | name the dials among the deliverers | 1 |
| `cli/src/services/devicesProcess.ts`, `.spec.ts` | `turnsLink` in place of `DELIVERIES_OFF`; `delivery` events | 2 |
| `cli/src/cable/needs.ts`, `.spec.ts` | P6 and `once` go; `NeedsDeps.listed` | 3 |
| `cli/src/cable/notices.ts`, `.spec.ts` | `pin` takes a Harness pane's card | 4 |
| `cli/src/cable/hosts/observed.ts`, `.spec.ts` | `cardTyper` any hooked engine; Reply where `voiceRefusal` speaks | 5 |
| `cli/src/cable/replySends.ts`, `.spec.ts` | `refusal` answers a press no route reaches | 6 |
| `cli/src/cable/paneDelivery.ts`, `.spec.ts` (new) | the delivery with 20 s / 65 s; `paneAgent` | 7 |
| `cli/src/cable/cableHost.ts`, `.spec.ts` | `wiring.paneSend` ahead of the router | 8 |
| `cli/src/services/devices.ts`, `.spec.ts` | rows: Harness buttons, gone cards out | 9 |
| `cli/src/services/devices.ts`, `.spec.ts` | sends: Reply, Clarify, plain voice by delivery; `spoke`; `refusal` | 10 |
| `cli/src/cable/hosts/cardTyping.spec.ts` (new) | pins each typing adapter's hold on a card's session | 11 |
| `cli/e2e/dialNeeds.e2e.ts` | the flows end to end | 12 |

Dependencies: Tasks 1-8 and 11 depend on nothing and run in parallel. Task 9 needs 3 and 7. Task 10 needs 4, 6, 7, 8 and
runs after 9 (same files). Task 12 needs 1-10. Longest chain: 3 (or 7) → 9 → 10 → 12.

---

### Task 1: The core lets the devices deliver turns

**Effort:** high (one word, but it lends the authority to type into every pane: the reviewer reads `core/deliveries.ts`
`answer()` and `core/main.ts` 1730, where `deliveries.answer` comes before `devicesLink.answer`).
**Depends on:** none.

**Files:**
- Modify: `cli/src/core/api.ts:963-967` (`TURN_DELIVERERS` and its comment)
- Modify: `cli/src/core/AGENTS.md:62` (`deliveries.ts`: "the Wi-Fi device's, Agent Messages', the orchestrator's and the dials'")
- Modify: `cli/src/services/AGENTS.md:177-182` (the list `TURN_DELIVERERS` names: add the devices, for a Needs you card's words)
- Test: `cli/src/core/api.spec.ts` (beside `lets the agent browser write turns into agents from its own process`, line 97)

**Interfaces:**
- Produces: `TURN_DELIVERERS` contains `'devices'`, so `deliveries.answer('devices', 'deliver' | 'cancel_delivery', …)`
  is accepted and `tell('devices', event)` sends `service_event` `{ kind: 'delivery', event }` to the devices' process.

- [ ] **Step 1: Write the failing test**

```ts
// A Needs you card's words to a Harness pane go by delivery, so the dial is told whether they reached it (#4829).
it('lets the devices write turns into agents from their own process', () => {
  expect(TURN_DELIVERERS).toContain('devices')
})
```

- [ ] **Step 2: Run it to see it fail** — `cd cli && npx vitest run src/core/api.spec.ts -t "devices write turns"`: FAIL.
- [ ] **Step 3: Add `'devices'` to `TURN_DELIVERERS`;** its comment says the devices type a Needs you card's words, and plain
  words to an agent with a card, into a Harness pane and need to hear whether they reached it. Update the two AGENTS.md lines.
- [ ] **Step 4: Run it to see it pass** — same command: PASS.
- [ ] **Step 5: Commit** — `git add cli/src/core/api.ts cli/src/core/api.spec.ts cli/src/core/AGENTS.md cli/src/services/AGENTS.md`.

---

### Task 2: The devices process delivers through its link

**Effort:** high. **Depends on:** none (`services/turnsLink.ts` exists; Task 1 is needed only end to end).

**Files:**
- Modify: `cli/src/services/devicesProcess.ts:24` (imports), `:170-177` (`turns`), `:238-272` (`heard`)
- Test: `cli/src/services/devicesProcess.spec.ts`

**Interfaces:**
- Consumes: `turnsLink(ask)` (`services/turnsLink.ts`): `turns`, `heard(payload)`.
- Produces: the devices' `CoreApi.turns.deliver/cancelDelivery/onDelivery` work in their own process. With no core
  connected, `deliver` is heard `{ state: 'rejected', reason: 'no_core' }` on a microtask and asks nothing (as
  `agentBrowserProcess.ts:118-123`: words that never left are not `unknown`). `cancelDelivery` says false and asks
  `cancel_delivery`; whether it took the delivery back is heard as `rejected` `cancelled`.

- [ ] **Step 1: Write the failing tests** (through the spec's fake `start` that captures the `api`, and its fake `run`):
  - `delivers a turn by asking the core, and hears what became of it`: `api.turns.deliver('a1', 'yes', 'dial:1')` →
    the connection's `query('deliver', { agentId: 'a1', text: 'yes', deliveryId: 'dial:1' })`; then
    `onEvent({ kind: 'delivery', event: { deliveryId: 'dial:1', sessionId: 'a1', state: 'started' } })` → a listener from
    `api.turns.onDelivery` hears `{ deliveryId: 'dial:1', sessionId: 'a1', state: 'started' }`.
  - `a delivery with no core is heard rejected (no_core), and nothing is asked`.
  - `takes a delivery back by asking the core, and says false at once`: `cancelDelivery('dial:1') === false`, query
    `cancel_delivery` `{ deliveryId: 'dial:1' }`.
- [ ] **Step 2: Run them to see them fail** — `cd cli && npx vitest run src/services/devicesProcess.spec.ts`: FAIL.
- [ ] **Step 3: Implement.** `const link = turnsLink(ask)` wrapped as `agentBrowserProcess.ts` wraps it; `turns:
  { …, ...deliveries.turns }` replaces `...DELIVERIES_OFF` (and its import); `heard.delivery = (payload) => { deliveries.heard(payload) }`.
  The comment at `:175` goes: the devices now deliver a card's words under ids of their own.
- [ ] **Step 4: Run them to see them pass,** then `npx vitest run --coverage --config vitest.core.config.ts src/services/devicesProcess.spec.ts`
  shows `devicesProcess.ts` at 100%.
- [ ] **Step 5: Commit.**

---

### Task 3: Needs you rows: buttons for a Harness pane, no `once`, gone cards out

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `cli/src/cable/needs.ts:12-36` (`NeedRow`: `once` goes), `:38-53` (`NeedsDeps.listed`), `:59-65` (`cardAct`),
  `:122-147` (`rows`, `cardRow`), `:188` (`ONCE_MAX` goes), `:243` (`once` in the frame goes)
- Test: `cli/src/cable/needs.spec.ts` (the P6 row at `:151`, the `once` tests at `:111-120`, `:300`, `:474`, `:586-597`)

**Interfaces:**
- Produces:
  - `NeedsDeps.listed(card: NeedCard): boolean` — whether that card's agent is on a list now and its session has not
    ended. Asked of cards alone (waits and pane questions keep their own rules). `rows()` maps
    `deps.cards().filter((card) => deps.listed(card))`.
  - `cardAct(card, deps)`: `''` for a proceeding card (P3), a caller with no session (P5) and where `deps.voice` says no
    (P20); `'vc'` where `rules.clarify && card.engine === 'claude' && deps.clarify(agentId)`; else `'v'`. No host test.
  - `NeedRow` has no `once`; no frame item carries `once`.

- [ ] **Step 1: Write the failing tests**
  - `a Harness pane's card has Voice, and Clarify for Claude Code where its turn can be told`:
    `desk([card({ host: 'harness', engine: 'claude', session: 'claude:s1' })])` with `voice`/`clarify` true and
    `rules.clarify` on → `row().act === 'vc'`; with `clarify` false → `'v'`. Move the P6 line out of the no-button table.
  - `no row says once, a Harness pane's waiting or plain card neither` (replaces `:111-120`): `row()` has no `once`
    property; `dial().items([...])` items have no `once`.
  - `a card whose agent is not listed leaves the rows, and comes back as it was`: with `listed` false the card has no row
    and `waits`/`panes` of the same agent still do; with it true again the row has the same `id`, `at` and `newAt`.
  - `a card back on the list neither rings nor takes the screen on a dial that rang it`: `NeedsDial.frame` rings it
    (`ring: true, take: true`); `listed` false → a frame without it; `listed` true → its item has neither `ring` nor `take`.
- [ ] **Step 2: Run them to see them fail** — `cd cli && npx vitest run src/cable/needs.spec.ts`: FAIL.
- [ ] **Step 3: Implement** the three changes. The comment over `cardAct` drops P6 and says a Harness pane's words now go by
  the core's delivery, which tells whether they reached it.
- [ ] **Step 4: Run them to see them pass** — same command: PASS.
- [ ] **Step 5: Commit.**

---

### Task 4: A Harness pane's card can be pinned

**Effort:** medium. **Depends on:** none.

**Files:**
- Modify: `cli/src/cable/notices.ts:339-353` (`pin`), `:526-530` (`heardHere` goes)
- Test: `cli/src/cable/notices.spec.ts:1983` (`no pin of a Harness pane's %s card` flips)

**Interfaces:**
- Produces: `notices.pin(id, agentId)` answers `{ ok: true, pin }` for a Harness pane's waiting or plain card that names
  its session, as for an outside one (P6 gone). P3, P5 and `sending` are unchanged.

- [ ] **Step 1: Write the failing test** — `it.each([['waiting', W(1)], ['plain', VPN]])('pins a Harness pane\'s %s card that names its session, as an outside one', …)`:
  `rig.notices.pin(cid(1), 'h')` `toStrictEqual` `{ ok: true, pin: { id: cid(1), agentId: 'h', engine: 'claude', session: 'claude:H1', line, at } }`.
- [ ] **Step 2: Run it to see it fail** — `cd cli && npx vitest run src/cable/notices.spec.ts -t "Harness pane"`: FAIL.
- [ ] **Step 3: Drop `heardHere` and its use;** the `pin` comment no longer names P6.
- [ ] **Step 4: Run the file to see it pass.**
- [ ] **Step 5: Commit.**

---

### Task 5: The observed source: a card's words for any hooked engine; Reply where `voiceRefusal` speaks

**Effort:** xhigh (words typed into the wrong conversation is the design's first anti-goal). **Depends on:** none.

**Files:**
- Modify: `cli/src/cable/hosts/observed.ts:545-557` (`takesCard`, `takesClarify`), `:641-649` (`cardTyper`), `:840-842`
  (the Codex card line in `deliver`)
- Test: `cli/src/cable/hosts/observed.spec.ts` (`ObservedSource and a card's words typed into a terminal`, `:8924`; the
  Codex queue tests; `takesClarify`, `:11418`)

**Interfaces:**
- Produces (same signatures as today):
  - `cardTyper(e)`: the first pane whose app types (`first(e, words)`), when its adapter `pins` there, the entry's hook
    named its caller (`e.caller !== undefined`) and it is not a session its Codex daemon serves (`!this.servedBy(e)`).
    No engine test.
  - private `reaches(e, actions)`: Codex's queue home (`queueHome`), or `modReady`, or `cardTyper(e) !== undefined`.
  - `takesCard(agent)`: live, and `reaches`, or Claude Code with no route at all (`engine === 'claude' &&
    !this.routed(e, actions)`): exactly where `voiceRefusal` names a sentence. No file is read (types.ts: asked each second).
  - `takesClarify(agent)`: `tellsTurn && live && reaches`. Never the no-route case.
  - `deliver()`: `if (what !== 'plain' && e.agent.engine === 'codex' && !typer) return notQueued()` — a Codex card's words
    are typed where `cardTyper` gives a pane, after a queue that failed or with none.

- [ ] **Step 1: Write the failing tests**
  - Replace `are for Claude Code's terminal alone` with `are typed for another engine whose hook named its caller`:
    `cursor` hooks in HANDLE's pane → `takesCard` true; `send(agent, 'yes', 'card')` → `{ ok: true }`, calls
    `[[pane, 'yes', 'cursor', fn, 's1']]`; `takesClarify` false.
  - `a Codex session with no queue, hooked in a pane that pins: Reply types its words there, no Clarify`.
  - `a Codex session its daemon serves gets no typed card words: no queue, no button` (`served.is` true): `takesCard`
    false; a card send answers `Codex could not take it. Try again.` and types nothing.
  - `a Codex card whose queue refused it is typed into its pane`.
  - `an engine whose hook was never heard there takes no card's words` (scan-found Codex in a pinning pane): false.
  - `Claude Code no route reaches takes a card's press, for voiceRefusal to answer`: live, no mod, no pane that types →
    `takesCard` true, `takesClarify` false, `voiceRefusal` is `CLAUDE_PLUGIN_OFF`; `capabilities(...).voice` unchanged.
  - Pin as unchanged: a scan-found Claude Code in a pane that types, no hook → `takesCard` false.
- [ ] **Step 2: Run them to see them fail** — `cd cli && npx vitest run src/cable/hosts/observed.spec.ts -t "card"`: FAIL.
- [ ] **Step 3: Implement.** Comments say why: the hook's caller is what ties the pane to the conversation that rang
  (spec); a served Codex's caller is its daemon, whose environment is the first TUI's (codexServed.ts).
- [ ] **Step 4: Run the whole file to see it pass.**
- [ ] **Step 5: Commit.**

---

### Task 6: A press on a card no route reaches answers its source's sentence

**Effort:** medium. **Depends on:** none.

**Files:**
- Modify: `cli/src/cable/replySends.ts:9-24` (deps), `:79-85` (`route`)
- Test: `cli/src/cable/replySends.spec.ts`

**Interfaces:**
- Produces: `ReplySendsDeps.refusal(agentId: string): string | undefined` — the source's `voiceRefusal` for that agent.
  `route()` asks it after the session check and before the Clarify check; a sentence answers
  `{ ok: false, message: sentence }`, nothing is sent, the card stays. (A dial with no window is refused this way already
  at `voice.begin`, `cableSession.ts:2232`; with a window on its tab, `onMachine` names no entry and the press reaches here.)

- [ ] **Step 1: Write the failing tests**
  - `a Voice on a card no route reaches answers that sentence, sends nothing and keeps the card`: `refusal` →
    `'For voice, run: harness device claude enable'`; `voice(pin, 'yes')` → `{ ok: false, message: that }`; `send` and
    `replied` not called; the claim released.
  - `a Clarify there answers the same`.
- [ ] **Step 2: Run them to see them fail** — `cd cli && npx vitest run src/cable/replySends.spec.ts`: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to see them pass.**
- [ ] **Step 5: Commit.**

---

### Task 7: `PaneDelivery`: a card's words to a Harness pane by the core's delivery

**Effort:** xhigh (timed, two clocks, a cancel that races a write). **Depends on:** none.

**Files:**
- Create: `cli/src/cable/paneDelivery.ts`
- Test: `cli/src/cable/paneDelivery.spec.ts` (fake `turns`, fake `after` driven by `vi.useFakeTimers` or a manual clock)

**Interfaces:**
- Consumes: `CoreApi['turns']` delivery members, `TurnDelivery`, `AgentView` (types from `core/api.ts`);
  `SendOutcome` (`cable/cableSession.ts`).
- Produces:

```ts
export const PANE_QUEUED_MS = 20_000
export const PANE_WAIT_MS = 65_000
export interface PaneDeliveryDeps {
  turns: Pick<CoreApi['turns'], 'deliver' | 'cancelDelivery' | 'onDelivery'>
  uuid(): string
  /** A timer; its return cancels it (devices.ts `timerIn`). */
  after(ms: number, run: () => void): () => void
  log(line: string): void
}
/** A Harness agent the core can deliver to: listed, its engine running (`active`), in a pane (a cloud agent has none). */
export function paneAgent(agents: Pick<CoreApi['agents'], 'byAgent'>, agentId: string): AgentView | undefined
export class PaneDelivery {
  constructor(deps: PaneDeliveryDeps)          // one onDelivery listener for every send
  send(agentId: string, text: string, name: string): Promise<SendOutcome>
  stop(): void                                 // the listener goes; pending sends answer `${name} did not answer.`
}
```

`send` delivers under `dial:${uuid()}` and answers at the first of:

| Heard for that id, or time from the press | Answer |
|---|---|
| `delivered` or `started` | `{ ok: true }` |
| `rejected` `cancelled` after its own cancel | `{ ok: false, message: `${name} is busy. Say it when it is done.` }` |
| `rejected`, any other | `{ ok: false, message: 'Not sent. Try again.' }` |
| `unknown` | `{ ok: false, message: `${name} did not answer.` }` |
| `PANE_QUEUED_MS`, nothing settled | `cancelDelivery(id)`, its return not read (false from another process); go on waiting |
| `PANE_WAIT_MS` | `${name} did not answer.`; nothing more is taken back |

`queued` changes nothing. Events of another id are ignored. After an answer the id is forgotten, its timers cancelled,
and a late event for it changes nothing. One log line an answer, fixed words: `[device] pane words · reached|busy|refused|unknown`.

- [ ] **Step 1: Write the failing tests**
  - `delivered is reached`, `started is reached`.
  - `still queued at 20 s is taken back, and the core's taking back answers busy`: `cancelDelivery` called with the id at
    20 000 ms and not before; `rejected` `cancelled` → busy sentence.
  - `taken back at 20 s but already being written: delivered at 30 s is reached` (Review Focus 1).
  - `nothing settled by 65 s did not answer, and a late delivered changes nothing`.
  - `rejected for another reason is not sent` (`queue_full`, `no_core`), `unknown did not answer`.
  - `each press a new dial: id, and another delivery's events settle none` (a `team:` id `started`; Review Focus 2).
  - `stop answers what is pending and hears nothing more`.
  - `paneAgent`: listed, `active`, `runtimes` non-empty → the view; `active` false, `runtimes` `[]` (a cloud agent) or
    not listed → undefined.
- [ ] **Step 2: Run them to see them fail** — `cd cli && npx vitest run src/cable/paneDelivery.spec.ts`: FAIL (no module).
- [ ] **Step 3: Implement.** The header comment names the spec and why: `turns.send` answers nothing, so a Harness pane's
  card could not close on "reached" (prior design, "A Harness pane"); a delivery waits for a running turn, hence the 20 s.
- [ ] **Step 4: Run them to see them pass.**
- [ ] **Step 5: Commit.**

---

### Task 8: The cable host hands a Harness agent's words to the pane's delivery

**Effort:** medium. **Depends on:** none.

**Files:**
- Modify: `cli/src/cable/cableHost.ts:95-200` (`CableHostWiring.paneSend`), `:866-872` (`takesVoice` comment: P6 goes),
  `:1418-1431` (`sendTurn`)
- Test: `cli/src/cable/cableHost.spec.ts`

**Interfaces:**
- Produces: `CableHostWiring.paneSend?: (agentId: string, text: string, what: SendKind) => Promise<SendOutcome> | undefined`.
  `sendTurn(agentId, text, what)`: after its two outside branches, `const pane = this.wiring.paneSend?.(agentId, text,
  what ?? 'plain'); if (pane) return pane`; else `viaFleet` as today. The router's `lastRouted` is not told of words that
  went by the pane's delivery, as it is not told of an outside agent's.

- [ ] **Step 1: Write the failing tests**
  - `a Harness agent's words go to paneSend when it takes them, and the router never hears them`: `paneSend` returns
    `Promise.resolve({ ok: true })` → `sendTurn` answers it, `wiring.sendTurn` not called; `what` passed through (`card`,
    and `plain` when none).
  - `paneSend that takes none leaves the words to the router` (returns undefined → `wiring.sendTurn` called).
  - `an outside agent's words never ask paneSend`.
- [ ] **Step 2: Run them to see them fail** — `cd cli && npx vitest run src/cable/cableHost.spec.ts -t "paneSend"`: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the file to see it pass.**
- [ ] **Step 5: Commit.**

---

### Task 9: The devices' rows: Harness cards get buttons, gone sessions leave

**Effort:** high. **Depends on:** Task 3 (`NeedsDeps.listed`), Task 7 (`paneAgent`). Shares files with Task 10: never at
the same time.

**Files:**
- Modify: `cli/src/services/devices.ts:2219-2241` (the `Needs` deps)
- Test: `cli/src/services/devices.spec.ts` (beside `host().needRows()` at `:8962`)

**Interfaces:**
- Consumes: `paneAgent(core.agents, agentId)`; `NeedsDeps.listed`.
- Produces, in the `Needs` deps:
  - `voice: (agentId) => paneAgent(core.agents, agentId) !== undefined || cableHost.takesVoice(rowEntries.get(agentId))`
  - `clarify: (agentId) => paneAgent(core.agents, agentId)?.engine === 'claude' || cableHost.takesClarify(rowEntries.get(agentId))`
  - `listed(card)`: true for a card with `who` (it was never on a list: kept as today, P5); for `host === 'harness'`, true
    before the core's first view (`deps.agentsRead?.() === false`: the view is a stand-in) and else
    `paneAgent(core.agents, card.agentId) !== undefined`; for any other host, `rowEntries.get(card.agentId)` is there and
    its `agent.ended !== true`.

- [ ] **Step 1: Write the failing tests**
  - `a Harness agent's card in its pane is a row with Voice and Clarify, and no once` (Claude Code, `active`, a runtime;
    `act: 'vc'`, `where: 'Harness'`); a Codex Harness agent's is `act: 'v'`.
  - `a Harness agent whose engine stopped has no row; started again, the row is back with no ring`.
  - `an outside agent's card whose session ended, or that no list holds, has no row and stays a card`: no `question.close`
    sent, `notices.card(id)` still there, an old dial's drawer row still there; listed again → the row is back, no ring.
  - `a card no list ever held keeps its row with no button` (`who`, `where: 'the app'`).
  - `before the core's first view a Harness agent's card keeps its row`.
- [ ] **Step 2: Run them to see them fail** — `cd cli && npx vitest run src/services/devices.spec.ts -t "<each name>"`: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to see them pass;** `npx vitest run --coverage --config vitest.core.config.ts src/services/devices.spec.ts`
  shows `devices.ts` at 100%.
- [ ] **Step 5: Commit.**

---

### Task 10: The devices' sends: Reply, Clarify and plain voice to a Harness pane by delivery

**Effort:** xhigh. **Depends on:** Tasks 4, 6, 7, 8; after Task 9 (same files).

**Files:**
- Modify: `cli/src/services/devices.ts`: the cable host's wiring (`:1553` area, `paneSend`; `:1714-1723`, `spoke`), the
  `ReplySends` deps (`:2311-2338`), the devices' stop (`PaneDelivery.stop`)
- Test: `cli/src/services/devices.spec.ts` (with the fake dial session, as the Voice-with-a-card tests near `:12091`)

**Interfaces:**
- Consumes: `PaneDelivery`, `paneAgent` (Task 7); `CableHostWiring.paneSend` (Task 8); `ReplySendsDeps.refusal` (Task 6);
  `notices.pin` for Harness cards (Task 4).
- Produces:
  - `const paneDelivery = new PaneDelivery({ turns: core.turns, uuid: randomUUID, after: timerIn('dial'), log })`,
    stopped with the devices.
  - `paneSend(agentId, text, what)`: `own = paneAgent(core.agents, agentId)`; undefined when `!own`, or `what === 'plain'`
    and `notices.shown(agentId) === undefined`; else `paneDelivery.send(agentId, text, name)` with
    `name = cableHost.describe(agentId)?.name || core.agents.displayName(own)`; a plain send answered `ok` adds `agentId`
    to `paneSpoken` (a `Set<string>`).
  - `ReplySends` deps: `listed` for a pane agent `{ session: listedAgent(agentId, own).session, live: true, name }`, else
    as today; `takesClarify: (agentId) => paneAgent(core.agents, agentId)?.engine === 'claude' || cableHost.takesClarify(outside(agentId))`;
    `refusal: (agentId) => { const on = outside(agentId); return on?.source.voiceRefusal?.(on.agent) }`.
  - `spoke(agentId)` for an agent the core lists: `if (paneSpoken.delete(agentId)) notices.prompted({ agentId, keys:
    noticeKeys(own) }, 'dial')`; words that went by `turns.send` still close nothing. Its comment says why: a delivery
    tells that they reached it.

- [ ] **Step 1: Write the failing tests**
  - `Voice on a Harness pane's card delivers the words with the card quoted under a dial: id, never by turns.send, and
    the card goes once delivered` (`delivered` → the dial hears `voice.transcript`, the row gone before it).
  - `Clarify on a Harness Claude Code card delivers Clarify's text, and the card goes`.
  - `a Harness pane still busy after 20 s: taken back, the dial says it is busy, the card stays`.
  - `a delivery refused says Not sent. Try again.; one unknown says it did not answer; the card stays`.
  - `plain voice to a Harness agent with a card on the dials goes by delivery, and reached closes its plain card and not
    its waiting one`; `plain voice to one with no card goes by turns.send as before and closes nothing`.
  - `Voice on an outside Claude Code's card no route reaches answers For voice, run: harness device claude enable and keeps
    the card`, with no window (refused at its start) and with a window on its tab (refused by the route).
- [ ] **Step 2: Run them to see them fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run to see them pass;** coverage of `devices.ts` at 100% as in Task 9.
- [ ] **Step 5: Commit.**

---

### Task 11: Pin that each typing adapter holds a card's words to its session

**Effort:** high (stub deps for ten adapter factories). **Depends on:** none. Changes no behavior: one commit, no red.

**Files:**
- Create: `cli/src/cable/hosts/cardTyping.spec.ts`

What it pins, a table test, each with the least deps its factory needs: `pins` is `true` and `type` is a function for
`createOrcaAdapter`, `tabsTyping` (iTerm2, Terminal, Ghostty), `createKittyAdapter`, `createWeztermAdapter`,
`createZellijAdapter`, `createRexAdapter`, `createVscodeAdapter` (VS Code and Cursor terminals), `createCmuxAppAdapter`;
`createHerdrAdapter`'s `pins(pane)` is true where herdr names the pane's session (`deps.names`) and false where it does
not. The app sources' and Codex's queue are pinned where they are tested already (`claudeAppSource.spec.ts`,
`codexAppSource.spec.ts` `takesCard`; `observed.spec.ts`, Codex's queue): the commit message names them.

- [ ] **Step 1: Write the table test. Step 2: Run it** (`cd cli && npx vitest run src/cable/hosts/cardTyping.spec.ts`): PASS.
- [ ] **Step 3: Commit.**

---

### Task 12: End to end: the Needs you flows on the real daemon

**Effort:** high. **Depends on:** Tasks 1-10. Test only, one commit: its cases cannot pass on the base (a Harness pane's
card has `act: ''` and `once` there); the implementer shows each case failing on 9dcc3d278b (a scratch worktree, deleted
after) and passing on the branch.

**Files:**
- Modify: `cli/e2e/dialNeeds.e2e.ts` (its header list gains the new cases). A harness helper only if one is missing,
  named in the report.

Cases (fake dial on the desk, fake backend, private tmux, fake engines; the log holds none of the line, ids or words):
1. `a Harness pane's card offers Voice and Clarify, and the words spoken into it reach the pane with the card quoted`:
   a Claude Code agent made by `agent_create`; `harness device notify --waiting` run by the e2e's own CLI with that
   session's `CLAUDE_CODE_SESSION_ID`; the row `act: 'vc'`, `where: 'Harness'`, no `once`; Voice → the pane's user turn
   holds the words and the quote; the row gone before the dial's transcript; `--list` prints nothing.
2. `a Harness pane at work: Voice on its card is taken back after 20 s, the dial says it is busy, and the card stays`
   (the fake engine's `!slow` or `!hold` turn).
3. `an outside Claude Code's card leaves the rows when its session ends, with no close, and is back with no ring when it
   is listed again` (its `SessionEnd`; then `SessionStart` of the same session).
4. `Claude Code with Harness's plugin off: its card offers Voice, which answers For voice, run: harness device claude
   enable, and the card stays`.

- [ ] **Step 1: Write the cases. Step 2: Run** `cd cli && npx vitest run --config vitest.e2e.config.ts e2e/dialNeeds.e2e.ts`
  (in the background): PASS on the branch. **Step 3: Commit.**

---

## Verification

**Local gates** (`python3 scripts/local-checks.py --list cli/src/core/api.ts cli/src/services/devicesProcess.ts
cli/src/services/devices.ts cli/src/cable/needs.ts cli/src/cable/notices.ts cli/src/cable/replySends.ts
cli/src/cable/cableHost.ts cli/src/cable/hosts/observed.ts cli/src/cable/paneDelivery.ts` names `cli-core`): once per
pushed head, in the background, receipts in the PR body:
- `cd cli && npm run test:core` (the core's and services' 100% per file).
- `cd cli && npm run test:harnessd`: no file of `src/harnessd/` changes and the list does not name it; run once because
  the brief asks for it.
- `cd cli && npm run typecheck` and the changed specs: `npx vitest run src/cable/needs.spec.ts src/cable/notices.spec.ts
  src/cable/replySends.spec.ts src/cable/paneDelivery.spec.ts src/cable/cableHost.spec.ts
  src/cable/hosts/observed.spec.ts src/cable/hosts/cardTyping.spec.ts src/core/api.spec.ts
  src/services/devicesProcess.spec.ts`.

**End to end on this Mac, isolated** ([isolated end-to-end testing](../development.md#isolated-end-to-end-testing)): the e2e
harness starts its own daemon (own home, data folder, auth, computer id and port), a private tmux server, fake engines,
a fake backend and fake dials found through `HARNESSD_TEST_DIAL_PORT`. Before the first run the tester confirms in the
daemon's log that it opened only the desk's pseudo-terminals, never `/dev/cu.usbmodem*` (Diego's dial is plugged into this
Mac). Never production, never Diego's apps, terminals or sessions. Run in the background:
`cd cli && npx vitest run --config vitest.e2e.config.ts e2e/dialNeeds.e2e.ts e2e/deviceNotify.e2e.ts e2e/devicesProcess.e2e.ts e2e/dialTerminalVoice.e2e.ts e2e/deviceOrca.e2e.ts e2e/deviceCodex.e2e.ts`.
What a person would see there: on the fake round dial, a Harness pane's card with Voice and Clarify; the words in the
pane; the busy sentence after 20 s; a gone session's row leaving and coming back silent.

**What PR CI does not run, in this branch's area**
([what PR CI does not run](../validation-and-release.md#what-pr-ci-does-not-run)):
- CLI coverage gates: `test:core` above. The others (`test:resume`, `test:orchestrator`, `test:sharing`,
  `test:remote-viewers`, `test:portability`, `test:local-models`): none, no file of theirs changes.
- The full CLI end-to-end suite: **Actions → CLI end to end → Run workflow** (`.github/workflows/cli-e2e.yml`) once on
  the final head: the dial's voice and notice flows reach beyond `dialNeeds.e2e.ts`. PR CI runs `dialNeeds.e2e.ts` itself
  (`linux-e2e`) and the dial hosts (`dial-hosts`). Its run link goes in the PR.
- Serial, PTY and login-shell specs: none, no serial or shell code changes. Desktop, Harness Device, the VS Code extension,
  OS images: none, untouched.

**The dial apps eval:** Tier A full, only on the PM's go and on the Mac the PM grants:
`cd cli && TMPDIR=/tmp npm run eval:dial-apps -- --tier a` (Node 22 x64). It must not drop below its baseline. The
held-out files are never opened.

**For Diego** (his dial, his Pro, his apps; the PM sends him these as checks):
1. A Claude Code agent in a Harness tab rings: the round dial and the Pro show Reply and Clarify; Reply's words appear in
   that tab and the card goes; pressed while the agent works, after 20 s the dial says it is busy and the card stays.
2. The same in Orca, iTerm2 or Terminal or Ghostty, a VS Code or Cursor terminal, the Claude app, the ChatGPT app, herdr
   or tmux.
3. Close an Orca session that rang: its card leaves Needs you, rings nothing; reopen (resume) it: the card is back, silent.
4. A Claude Code session with Harness's plugin off: Reply answers `For voice, run: harness device claude enable`, the card stays.

**For the PR, listed for Diego:** the apps and agents still with no button — herdr's and cmux's own rows; Orca's chats;
opencode's own rows; a Claude Code or Codex the scan found with no hook heard (a pane that types, no conversation known);
a Codex its daemon serves with no queue; cards of engines whose `harness device notify` names no session (Cursor's agent,
Gemini, OpenCode, …: Open question 1); an app that only holds words (`held`); a question with choices (rule 9). And Ken:
the PR link goes to the PM for him (the `TURN_DELIVERERS` line); the merge does not wait.

## Open questions

**Answered by the PM (2026-12-08):** 1. List Cursor's agent, Gemini and OpenCode in the PR; naming their sessions in notify is a separate backlog item. 2. Accepted; noted in the PR. 3. Left as is. 4. Left as is. 5. Yes: the notice store. 6. Yes.


1. **Other engines' cards have no session.** `harness device notify` names a session only for Claude Code
   (`CLAUDE_CODE_SESSION_ID`) and Codex (`CODEX_THREAD_ID`) (`cli/src/devices/notice.ts:41-49`), so a card rung by
   Cursor's agent, Gemini or OpenCode is a no-session card (P5): no button, whatever `cardTyper` takes. The widened
   `cardTyper` (Task 5) gives Reply to a Codex with no queue alone. The plan lists those engines in the PR. Is that
   right, or should notify name their sessions (a spec of its own)?
2. **Clarify in a Harness pane is not held quiet.** Clarify's turn is told only from the observed source's hooks (prior
   design, "Clarify's turn"; C6); a Harness pane's turn is not, so a notice the agent rings in that turn still rings. The
   plan ships Clarify there as the decisions give it. Accept, or hold the turn quiet from its delivery's `started`
   (a new mechanism)?
3. **The other card at a Reply's start in a pane.** Every Harness `turn_started` closes that agent's other plain or
   proceeding card (`devices.ts:3748`, `prompted(…, 'turn')`), so a Reply that reaches a pane closes its own card and
   that one. The prior design ("Ends") has a card's start close its own card alone, "with Q5 in a pane". The plan leaves
   `turn_started` as it is. Hold the other card while a card's delivery is open?
4. **Rule 10 for a Harness card.** Clarify brings the agent's app forward (`bringAgent`), which opens outside agents
   alone: for a Harness card nothing comes forward. Leave it, or open Desktop on the agent as a tap does?
5. **"Stays in Notices".** A dial that says `needs` (the round dial and the Pro) gets no drawer row for a card
   (`noticeRows`), so a gone session's card is on none of their screens until listed again; older dials keep their
   question and drawer row. The plan filters the Needs you rows only, as the spec says. Confirm that "Notices" is the
   desk and not a screen.
6. **Claude Code with no hook.** The spec offers Reply to "a live Claude Code whose hooks were never heard and with no
   mod" and lists "a Claude Code that only the scan found with no hook and no mod" among those with no button. The plan
   reads the decision as: Reply exactly where `voiceRefusal` names a sentence (live, no route at all); a scan-found
   Claude Code in a pane that types has a route, so `voiceRefusal` names none, nothing ties the pane to its
   conversation, and it keeps no button. Confirm.
