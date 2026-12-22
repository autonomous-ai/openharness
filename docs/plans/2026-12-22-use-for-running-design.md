# Use an account for the running agents too: New only or Move all (#5820)

Part of the account switch ([design](2026-12-18-account-switch-design.md)). Ken's word, 21 December 2026: yes, by his mockup.
The PM's conditions are on #5820.

## What the person meets

`Use` in the accounts menu has new agents start on that account. Before this change, the agents already running stayed
where they were, and moving them meant switching each pane by hand. Now, when there is someone to move, `Use` asks first:

```text
Use vinkent on Mac Studio

65% used · resets in 4d 13h

11 agents are running on other accounts. Moving them keeps
their conversations, but uses some of vinkent's quota.

Cancel                                  New only   Move all
```

- **Who counts:** the person's own Claude Code agents on that computer, in every tab, running on a subscription
  account other than the one picked. With none, `Use` works as before, with no popup.
- **New only:** `Use` as before. **Move all:** `Use`, and those agents move too. **Cancel**, Esc or a click outside
  change nothing. Return is `New only`, as a move can't be taken back for free.
- **Progress,** under the account in the menu and on Settings ▸ Accounts: `Moving · 7 left` with `Stop`. Then
  `10 moved · 1 stayed`, whose tooltip names each agent that stayed and why. `Stop` ends what hasn't begun. Closing the
  menu, the window or the app doesn't stop it. A daemon that restarts goes on with it.
- **Who stays:** an agent with unsent text, background commands, an API key, open in two panes, or still working after
  the switch's own wait. None is forced. If the account reaches its limit midway, the rest stay.
- **Not here:** Codex agents (no switch yet, so not counted), agents shared by somebody else, and other computers'
  agents.

**On the person's other computers (rule 14).** "That computer's agents" means the computer named in the menu, wherever
the person sits. `Use` for another computer on Settings ▸ Accounts asks and moves the same way, there: that computer's
daemon does the move, and every window shows its progress from its list. On a computer with an older Harness, whose
list has no count, `Use` works as before, with no popup.

## Goals, non-goals

- **Goal:** one choice moves every running agent, through the switch the person already trusts.
- **Non-goals:**
  - A second way to move agents. Each move is the switch a hand pick makes (`by: 'tap'`), through the one queue.
  - Forcing an agent that the switch would leave.
  - A setting such as "always move". The popup asks each time; Ken's mockup has no such option.
- **Anti-goals:** a slip that moves a whole team without asking, and quota spent without saying so.

This changes one non-goal of the switch's design ("Moving running agents when the person picks the account for new
ones"): it becomes the person's choice in the popup. That design doc changes in the same pull request.

## Approaches

| Way | For | Against |
|---|---|---|
| **A popup on `Use` (picked by Ken)** | Can't be missed; says what it costs | One more click while agents run |
| A `Move 11 agents here` row after `Use` | No popup | Easily missed, no room for the cost |
| `Use` moves everything | Fewest clicks | A slip moves the whole team and spends quota |

## How it works

### The queue (CLI, `src/accounts/automatic.ts`)

Part 5's queue takes a hand-asked batch beside the automatic one: `moveAll({ engine, to, moveId, agentIds })` and
`stopAll(engine)`.

- It stays one queue, with one switch at a time. An idle agent goes at once; a working one goes when its turn ends,
  which the daemon tells (turns.ts).
- Each agent goes through `switcher.ask` with `by: 'tap'`, so a batch move outranks an automatic one, as a tap does.
  It is never held by `heldUntil`, as a person's switch is not.
- Not counted, and not moved: an agent already on `to`, a guest's, one on an API key or on no subscription, one the
  person picked another account for after the batch began, and every Codex agent (`switchesAgents`).
- Each agent's outcome comes from its switch's end and its state's `why`: moved, or stayed with that reason. Still
  working after the switch's own wait is the switch's `busy` or `waited`.
- When `to` reaches its limit midway, the switch refuses with `no_room`, and the rest stay with that reason.
- `stopAll` drops every agent not asked for yet. The one already asked for goes on to its end.
- The batch counts toward the queue's 256. A second `moveAll` with the same `moveId` adds nothing. A new `moveId`
  replaces the batch's remainder.

### The service (`src/services/accounts.ts`, `src/accounts/store.ts`)

- `accounts_update {action: 'use', id, move: true, moveId}` does `Use` and starts the batch, with the agents counted at
  that moment. Without `move`, it is `Use` as before.
- `accounts_update {action: 'stop', engine}` is `Stop`.
- The list's account rows say `agents`: how many of the person's own agents here run on that account and could move
  (a subscription account, owner's, the engine switches). A key shared by two rows is counted on its first row only. The
  Desktop's "11" is the sum over the rows whose key is not the picked one's.
- The engine's entry says `moving`: `{ moveId, to, left, moved, stayed: [{ agentId, name, why }] }`, kept after it ends
  until the next batch or a day, so the last outcome can be shown.
- The batch is kept in `accounts-state.json` (the store's one file, written whole): the agents not yet asked for and
  the outcomes so far, at most 256 agents. A daemon that restarts goes on with what was not asked for; one asked for when
  it stopped is looked at again. A batch is dropped when it is done, or a day old.
- Owner only, like every `accounts_*` request. The count-only answer (`{left: true}`) carries the batch's `left` too.

### The Desktop

- The popup on `Use`, in both places `Use` is offered: the accounts menu and Settings ▸ Accounts, for this computer and
  for another one. Its copy is in the design system's words, and it follows the Desktop design doc's dialog.
- `Moving · 7 left` with `Stop` under the account while a batch runs, then `10 moved · 1 stayed` with its tooltip.
- With no `agents` in the list (an older Harness), `Use` works as before.

## The cost

A moved conversation is resumed under the new account and read again in full, where no prompt cache holds it. The pull
request gives the size of a long conversation in tokens, measured on the fake engine's transcript and, once an account
is free, on a real test conversation. If that is much, the popup's line says so more plainly, and the leader takes the
wording to Ken.

## Measures

No content and no identifiers: a log line for each batch's start, stop and end, with counts only:
`[accounts] move all · <engine> · started · <n>`, `· stopped · <left>`, `· ended · <moved> moved · <stayed> stayed`.

## Done when

- Service and queue tests, red first: a request that arrives twice moves each agent once; a restart midway; the store's
  bounds; each reason an agent stays; the limit midway; `Stop`.
- Flutter click-through tests: none to move, New only, Move all, Cancel, Stop, an agent that stays with its reason, the
  limit midway, another computer, and an older Harness.
- Two computers end to end (`e2e/accountMoveAll.e2e.ts`): Move all from one computer for the other's agents; a hand pick
  meanwhile wins; the daemon restarts midway.
- The switch's design doc, the Desktop design doc and its gallery change in the same pull request.
- **The core:** nothing changes there.
