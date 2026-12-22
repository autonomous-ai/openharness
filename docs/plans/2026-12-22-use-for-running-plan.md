# Plan: Use an account for the running agents too (#5820)

The spec is [2026-12-22-use-for-running-design.md](2026-12-22-use-for-running-design.md). This plan is Builder12's
(#5820, issuecomment-7902226772), taken over by Builder08 from `main` after #5892. Each task starts with a test that
fails, at the layer where the behaviour lives. The core does not change.

## 1. One queue for both (`cli/src/accounts/automatic.ts`)

- Add `moveAll({ engine, to, moveId, agentIds })`, `stopAll(engine)` and `batch(engine)` (the progress).
- Hand-asked agents wait in the same `waiting` map, ahead of the automatic ones, and are followed for their turn ends in
  the same way. Each one goes through `switcher.ask({ row, stop: null, to, by: 'tap', mayEnd: 0 })`, and its outcome is
  its switch's end with its state's `why`.
- A batch agent is moved whatever the automatic setting says: the person asked for it. The automatic setting still
  governs only the automatic ones (`stillOn` is not asked for a batch agent).
- Red tests (`automatic.spec.ts`):
  - each agent moves once, also when the request arrives twice with the same `moveId`;
  - an agent already on `to`, a guest's, one on an API key, and a Codex agent are left out and not counted;
  - an agent that stays has the switch's own reason (`draft`, `commands`, `busy`/`waited`, `no_room`), and none is forced;
  - with `to` at its limit midway, the rest stay with `no_room` and are not asked for;
  - `stopAll` drops what hasn't begun, and the agent under way finishes;
  - a batch agent goes before an automatic one;
  - the batch is bounded by `QUEUE_MAX`.

## 2. The service and the store (`cli/src/services/accounts.ts`, `cli/src/accounts/store.ts`)

- `accounts_update {action: 'use', id, move: true, moveId}` uses the account, then counts the agents and starts the
  batch. `{action: 'stop', engine}` stops it.
- The list's account rows carry `agents`; the engine's entry carries `moving`. The `{left: true}` answer counts batch
  agents too.
- The store keeps the batch (`moves` in `accounts-state.json`): `{ engine, moveId, to, at, waiting: agentId[],
  asked: agentId | null, moved: agentId[], stayed: [{ agentId, why }] }`, one batch an engine, at most 256 agents,
  dropped when done or a day old. Written whole through the store's one writer.
- At start the service gives the queue what the store kept: what was not asked for waits again, and the one asked for is
  looked at again.
- Red tests (`services/accounts.spec.ts`, `accounts/store.spec.ts`): twice with one `moveId` is once; a restart midway goes
  on; a day-old batch is dropped; the store's bounds; owner only; the list's `agents` and `moving`.
- Coverage: 100 % of `src/services/` and of the core's files, as the receipt checks.

## 3. The Desktop (`desktop/lib/accounts/`, `desktop/lib/settings/sections/accounts/`, `desktop/lib/state/swarm_search.dart`)

- `EngineAccount.agents`, and `EngineAccounts.moving` read from the list (absent: an older Harness).
- `AccountsController.use(machineId, account, {move})` sends `move` and a `moveId`; `stop(machineId, engine)`.
- The popup, by Ken's mockup, from both places `Use` is offered. Return is `New only`; Esc or a click outside is
  `Cancel`.
- Progress under the account in the menu and on Settings ▸ Accounts: `Moving · 7 left` with `Stop`, then
  `10 moved · 1 stayed` and its tooltip.
- Flutter click-through tests: none to move, New only, Move all, Cancel, Stop, one that stays with its reason, the limit
  midway, another computer, an older Harness.
- The Desktop design doc and the gallery: the popup and the progress row, with goldens.

## 4. End to end (`cli/e2e/accountMoveAll.e2e.ts`)

- When idle: each agent goes in its own pane and conversation, a working one once its turn ended; new agents start
  where they did.
- Now: a working one's turn is stopped and it goes at once.
- A hand pick for one agent meanwhile wins over the batch.
- The daemon restarts midway, and the batch goes on.
- Another computer: the window asks that computer's daemon with the same `accounts_update`, as it does for `Use`, so
  the Desktop's click-through test for another computer covers it; no fleet run (scope addition, 2026-12-22).

## 5. The cost

- Measure a long conversation's size in tokens on the fake engine's transcript, and on a real test conversation once
  the leader frees an account. Put the numbers in the pull request. If the cost is much, propose plainer popup words to
  the leader for Ken.

## 3b. The phone (`mobile/lib/phone/accounts_page.dart`, `mobile/lib/accounts/`)

- The account's sheet: `Move all agents here`, dimmed at its limit; `Use` asks first; the progress under the account.
  A tap-through test first (scope addition, 2026-12-22).

## 6. Docs

- The switch's design doc: its non-goal becomes the popup's choice, with a pointer to this spec.
- The CLI's `AGENTS.md` table row for `accounts` names the batch, if its stored state changes.

Effort: task 1 xhigh, tasks 2 to 4 high, task 5 medium.
